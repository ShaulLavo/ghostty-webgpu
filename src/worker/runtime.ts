import type {
  TerminalFontMetrics,
  TerminalFontSettings,
  TerminalFittedFont,
  TerminalGrid,
  TerminalSessionEventType,
  TerminalSessionSubscription,
} from '../term/types.js'
import type { FontTableReader } from '../render/shared/ligatures/font-tables.js'
import type { RuntimeOptions } from '../core/types.js'
import { GpuBackend, automaticGpuBackends } from '../render/shared/backend-order.js'
import type { DeviceLease, DeviceOwner } from '../render/webgpu/device-owner.js'
import { LocalTerminalExecution } from '../dom/execution-local.js'
import {
  calculateTerminalFittedFont,
  calculateTerminalFitGrid,
  fittedFontsEqual,
  gridEquals,
  paddingEquals,
  terminalContentSize,
} from '../term/fit-math.js'
import type { GhosttyWebGpuRenderer } from '../dom/types.js'
import type { InactiveCursorStyle } from '../render/shared/cursor.js'
import { workerShared, type SharedFontFace, type WorkerShared } from './worker-shared.js'
import { RendererBackend, type WebGpuTerminalRendererOptions } from '../render/shared/types.js'
import type { WebGpuTerminalRenderer } from '../render/webgpu/renderer.js'
import { WebGpuUnavailableError } from '../render/webgpu/unavailable.js'
import type { WebGlTerminalRenderer } from '../render/webgl/renderer.js'
import { WebGlUnavailableError } from '../render/shared/webgl-unavailable.js'
import type {
  WorkerInitialize,
  WorkerLayout,
  WorkerMessage,
  WorkerFrameDelta,
  WorkerRequest,
  WorkerCanvasReplacement,
  WorkerDrained,
  WorkerModules,
  WorkerState,
  TerminalOutputMessage,
} from './protocol.js'
import {
  WorkerBackend,
  WorkerCommand,
  workerCommandNames,
  workerOperationTimeout,
  workerSurfacePrepared,
} from './protocol.js'
import { ligatureFace } from './ligature-face.js'
import { RowDeltaEncoder } from './frame-codec.js'
import {
  serializeWorkerFailure,
  TerminalWorkerError,
  workerError,
  type WorkerFailure,
} from '../transport/worker-errors.js'

type LigatureSource = string | FontTableReader | undefined

interface WorkerScope {
  readonly fonts: FontFaceSet
  setTimeout(callback: () => void, delay: number): number
  clearTimeout(handle: number): void
  close(): void
}
const scope = globalThis as unknown as WorkerScope

async function prepareLigatures(sources: WorkerInitialize['faces']): Promise<LigatureSource[]> {
  const reader = sources.some(({ source }) => 'bytes' in source)
    ? await import('../render/shared/ligatures/font-tables.js').catch(() => undefined)
    : undefined
  // Appearance may change before open. Keep the sources in declaration order.
  return sources.map(({ source }) => {
    if ('url' in source) return source.url
    try {
      return reader?.prepareFontTables(source.bytes)
    } catch {
      return undefined
    }
  })
}

function isSoftwareAdapterRejection(cause: unknown): boolean {
  return cause instanceof TerminalWorkerError && cause.internal?.softwareAdapter === true
}

function layoutEquals(left: WorkerLayout, right: WorkerLayout): boolean {
  return (
    left.width === right.width &&
    left.height === right.height &&
    left.pixelRatio === right.pixelRatio &&
    left.scrollbarWidth === right.scrollbarWidth &&
    left.autoFit === right.autoFit &&
    paddingEquals(left.padding, right.padding)
  )
}

/**
 * A cleanup failure keeps the `cleanup` operation, so the page can tell it apart from the open
 * failure that started the cleanup. The cause's own diagnostics stay, including the operation a
 * worker error from inside cleanup reported.
 */
function cleanupFailure(cause: unknown): WorkerFailure {
  const failure = serializeWorkerFailure(cause, 'cleanup')
  if (failure.operation === 'cleanup') return failure
  return {
    ...failure,
    operation: 'cleanup',
    internal: { ...failure.internal, causeOperation: failure.operation },
  }
}

export class TerminalWorkerRuntime {
  private startupExecution?: Promise<LocalTerminalExecution>
  private execution?: LocalTerminalExecution
  private renderer?: GhosttyWebGpuRenderer
  private inactiveCursorStyle?: InactiveCursorStyle
  private readonly initialize: Omit<WorkerInitialize, 'faces'>
  private faceSources: WorkerInitialize['faces']
  private ligatureSources?: Promise<readonly LigatureSource[]>
  private faces: FontFace[] = []
  private sharedFaces: SharedFontFace[] = []
  private readonly settleTarget = {
    paintPending: () => this.renderer?.paintPending?.() ?? false,
    fail: (cause: unknown) => this.fail(cause),
  }
  private readonly faceMetrics = new Map<FontFace, TerminalFontMetrics>()
  private readonly frameEncoder = new RowDeltaEncoder()
  private readonly subscriptions: TerminalSessionSubscription[] = []
  private readonly abort = new AbortController()
  private outputPort?: MessagePort
  private pageVisible = true
  private foreground = true
  private deferredLayout?: {
    readonly font: TerminalFittedFont
    readonly columns: number
    readonly rows: number
  }
  private output = 0
  private control = 0
  private acceptedControl = 0
  private postedAppearance?: WorkerState['appearance']
  private prefetchedLease?: Promise<DeviceLease>
  private gpuRenderer?: Promise<WebGpuTerminalRenderer>
  private cleanupPromise?: Promise<void>
  private closed = false
  private layout?: WorkerLayout
  private layoutFont?: TerminalFittedFont
  private disposed = false
  private chain = Promise.resolve()
  private outputWaiter?: {
    readonly sequence: number
    readonly resolve: () => void
    readonly reject: (cause: unknown) => void
  }
  private canvasReplacement?: ReturnType<typeof Promise.withResolvers<OffscreenCanvas>>
  private readonly pageModules = Promise.withResolvers<Pick<WorkerModules, 'wasm' | 'bridge'>>()
  private modulesSettled = false
  private speculativeLease?: Promise<DeviceLease>
  private readonly onMessage = (
    event: MessageEvent<WorkerRequest | WorkerCanvasReplacement | WorkerModules | WorkerDrained>,
  ) => {
    const request = event.data
    if (request?.type === 'drained') {
      this.receiveDrained(request)
      return
    }
    if (request?.type === 'modules') {
      if (
        request.terminal !== this.initialize.terminal ||
        request.generation !== this.initialize.generation
      )
        return
      this.settleModules(request)
      return
    }
    if (request?.type === 'canvas') {
      if (
        request.terminal !== this.initialize.terminal ||
        request.generation !== this.initialize.generation
      )
        return
      if (!this.canvasReplacement || !(request.canvas instanceof OffscreenCanvas)) {
        this.fail(
          workerError('protocol', 'renderer.canvas', { pending: Boolean(this.canvasReplacement) }),
        )
        return
      }
      this.canvasReplacement.resolve(request.canvas)
      this.canvasReplacement = undefined
      return
    }
    if (!this.validRequest(request)) {
      this.fail(workerError('protocol', 'request', { control: this.control }))
      return
    }
    this.acceptedControl = request.control
    this.chain = this.chain
      .then(() => this.execute(request))
      .catch((cause: unknown) => this.fail(cause))
  }

  constructor(
    { faces, ...initialize }: WorkerInitialize,
    private readonly shared: WorkerShared = workerShared(),
    private readonly onStopped?: () => void,
  ) {
    this.initialize = initialize
    this.faceSources = faces
  }

  get generation(): number {
    return this.initialize.generation
  }

  /** The page has dropped this terminal; release it without replying. */
  cancel(): void {
    if (this.closed) return
    void this.cleanup().then(
      () => this.stop(),
      () => this.stop(),
    )
  }

  // Queued behind earlier requests, so every write the page sent before it is parsed.
  private receiveDrained(message: WorkerDrained): void {
    if (
      !this.initialize.pooled ||
      message.terminal !== this.initialize.terminal ||
      message.generation !== this.initialize.generation
    )
      return
    const covered = message.output
    if (!Number.isSafeInteger(covered) || covered < 0) {
      this.fail(workerError('protocol', 'drained', { control: this.control }))
      return
    }
    this.chain = this.chain.then(() => this.settle(covered))
  }

  // Every page write before the signal is parsed and none after it, so the page's part is whole.
  private settle(covered: number): void {
    if (this.disposed) return
    this.applyDeferredLayout()
    this.execution?.surface.wake()
    // Producer output parsed after the answered write is not ordered with this signal.
    if (this.output > covered) {
      this.shared.settled.release(this.settleTarget)
      return
    }
    this.shared.settled.noteWrite(this.settleTarget)
  }

  // A resize repaints at once, so a pooled terminal holding part of a page task resizes its
  // canvas, and paints at all, only at its next signal. The native grid resizes in order.
  private deferRendererLayout(font: TerminalFittedFont, columns: number, rows: number): boolean {
    const renderer = this.renderer
    if (!renderer || !this.initialize.pooled || !this.shared.settled.holds(this.settleTarget))
      return false
    if (!this.deferredLayout) renderer.setDocumentVisible(false)
    this.deferredLayout = { font, columns, rows }
    return true
  }

  private applyDeferredLayout(): void {
    const layout = this.deferredLayout
    const renderer = this.renderer
    if (!layout || !renderer) return
    this.deferredLayout = undefined
    renderer.setDocumentVisible(this.pageVisible)
    renderer.setFont(layout.font)
    renderer.resize({ columns: layout.columns, rows: layout.rows })
    renderer.refreshRows?.(0, layout.rows - 1)
  }

  async start(): Promise<void> {
    const port = this.initialize.port
    port.onmessageerror = () => {
      // Only the page's module handoff is in flight before startup; it falls back to the URLs.
      if (this.initialize.modules && !this.modulesSettled) {
        this.settleModules({})
        return
      }
      this.fail(workerError('protocol', 'messageerror', { control: this.control }))
    }
    port.onmessage = this.onMessage
    port.start()
    try {
      const faces = this.prepareFonts()
      // Only open needs the reader. Its download can overlap the rest of startup.
      if (this.initialize.ligatures === true)
        this.ligatureSources = prepareLigatures(this.faceSources)
      this.faceSources = []
      this.prewarmRenderer()
      const startupExecution = this.runtimeOptions().then((options) =>
        LocalTerminalExecution.create(
          {
            appearance: this.initialize.appearance,
            bidi: this.initialize.bidi,
            runtime: { kind: 'owned', options },
          },
          this.initialize.generation,
        ),
      )
      this.startupExecution = startupExecution
      const [execution] = await Promise.all([startupExecution, this.loadFonts(faces)])
      if (this.disposed) {
        execution.dispose()
        return
      }
      this.startupExecution = undefined
      this.execution = execution
      this.subscribe()
      this.post({ ...this.watermarks(), type: 'reply', id: 0, state: this.state() })
    } catch (cause) {
      this.fail(cause)
    }
  }

  private settleModules(modules: Pick<WorkerModules, 'wasm' | 'bridge'>): void {
    if (this.modulesSettled) return
    this.modulesSettled = true
    this.pageModules.resolve(modules)
  }

  private async runtimeOptions(): Promise<RuntimeOptions> {
    if (!this.initialize.modules) return this.initialize.assets
    const { wasm, bridge } = await this.pageModules.promise
    return {
      wasm: wasm ?? this.initialize.assets.wasm,
      bridge: bridge ?? this.initialize.assets.bridge,
    }
  }

  // The GPU device starts while the wasm core compiles, not after `open`. Renderer chunks
  // wait for `open`: a failed early import would stay failed in the module map.
  private prewarmRenderer(): void {
    if (this.plannedBackends()[0] !== GpuBackend.webgpu) return
    this.speculativeLease = this.webGpuOwner().acquire(this.abort.signal)
    // `open` retries a failed speculative request on its own acquisition path.
    this.speculativeLease.catch(() => undefined)
  }

  // A speculative request that failed is retried at open, which then decides fallback. A
  // software adapter is not retried: it is the same adapter at open.
  private takeLease(): Promise<DeviceLease> {
    const speculative = this.speculativeLease
    this.speculativeLease = undefined
    if (!speculative) return this.webGpuOwner().acquire(this.abort.signal)
    return speculative.catch((cause: unknown) => {
      if (isSoftwareAdapterRejection(cause)) throw cause
      return this.webGpuOwner().acquire(this.abort.signal)
    })
  }

  // Terminals in one worker share a device; automatic selection takes only hardware at first.
  private webGpuOwner(): DeviceOwner {
    return this.shared.deviceOwner(
      this.initialize.backend === WorkerBackend.auto ? 'hardware' : 'any',
    )
  }

  private prepareFonts(): SharedFontFace[] {
    if (typeof FontFace === 'undefined' || !scope.fonts)
      throw workerError('capability', 'fonts', {
        fontFace: typeof FontFace,
        fontSet: Boolean(scope.fonts),
      })
    if (this.faceSources.length === 0) throw workerError('capability', 'fonts', { faceCount: 0 })
    for (const source of this.faceSources)
      this.sharedFaces.push(this.shared.acquireFace(source, this.faceSources))
    for (const shared of this.sharedFaces)
      if (shared.metrics) this.faceMetrics.set(shared.face, shared.metrics)
    return this.sharedFaces
  }

  private async loadFonts(faces: readonly SharedFontFace[]): Promise<void> {
    const loaded = await Promise.all(faces.map((shared) => shared.loaded))
    if (this.disposed) return
    this.faces = loaded
    this.shared.addFaces(faces)
  }

  private matchingFaces(settings: TerminalFontSettings): FontFace[] {
    return this.faces.filter(
      (face) =>
        face.family === settings.family &&
        face.style === 'normal' &&
        (face.weight === String(settings.weight) ||
          (face.weight === 'normal' && settings.weight === 400)),
    )
  }

  private measuredFontSettings(settings: TerminalFontSettings): TerminalFontSettings {
    const [face, ...others] = this.matchingFaces(settings)
    if (!face || others.length > 0) return settings
    const metrics = this.faceMetrics.get(face)
    return metrics ? { ...settings, metrics } : settings
  }

  private async regularFaceSource(settings: TerminalFontSettings): Promise<LigatureSource> {
    const sources = await this.ligatureSources
    const face = ligatureFace(this.matchingFaces(settings))
    return face && sources?.[this.faces.indexOf(face)]
  }

  private native(): LocalTerminalExecution {
    if (this.execution && !this.disposed) return this.execution
    throw workerError('disposed', 'native', { disposed: this.disposed })
  }

  private fit(layout: WorkerLayout): TerminalFittedFont {
    const settings = this.measuredFontSettings(this.native().appearance.font)
    if (!this.sharedFaces.some((face) => face.family === settings.family))
      throw workerError('capability', 'font.family', { faceCount: this.faces.length })
    const context = new OffscreenCanvas(1, 1).getContext('2d')
    if (!context) throw workerError('capability', 'font.measure', { context: '2d' })
    context.font = `${settings.weight} ${settings.size}px ${JSON.stringify(settings.family)}`
    const metrics = context.measureText('M')
    return calculateTerminalFittedFont(
      settings,
      {
        advanceWidth: metrics.width,
        fontAscent: metrics.fontBoundingBoxAscent || metrics.actualBoundingBoxAscent,
        fontDescent: metrics.fontBoundingBoxDescent || metrics.actualBoundingBoxDescent,
      },
      layout.pixelRatio,
    )
  }

  private applyLayout(
    layout: WorkerLayout,
    gridChanged = false,
    explicit?: Partial<TerminalGrid>,
  ): void {
    if (this.layout && layout.identity < this.layout.identity) return
    const execution = this.native()
    const previous = this.layout
    const initial = previous === undefined
    this.layout = layout
    execution.surface.wake()
    const { padding, width, height, scrollbarWidth } = layout
    const size = layout.autoFit
      ? terminalContentSize(width, height, padding, scrollbarWidth, layout.pixelRatio)
      : execution.grid
    if (!size) {
      // A hidden initial host still needs submission metadata, without a native resize.
      if (initial) execution.commitLayout(this.fit(layout), padding)
      return
    }
    const font = this.fit(layout)
    const grid = calculateTerminalFitGrid(font, size)
    const { columns, rows } = grid
    const fontChanged = !this.layoutFont || !fittedFontsEqual(this.layoutFont, font)
    if (
      !gridChanged &&
      previous &&
      !fontChanged &&
      layoutEquals(previous, layout) &&
      (!layout.autoFit || gridEquals(execution.grid, grid))
    )
      return
    // Fixed native cells can lag behind the displayed font until synchronized output ends.
    this.layoutFont = font
    execution.commitLayout(font, padding)
    const deferred = this.deferRendererLayout(font, columns, rows)
    if (!deferred) this.renderer?.setFont(font)
    if (layout.autoFit) execution.commands.resize(grid)
    else if (fontChanged) execution.syncFixedCellSize((cause) => this.fail(cause), explicit)
    if (deferred) return
    this.renderer?.resize({ columns, rows })
    this.renderer?.refreshRows?.(0, rows - 1)
  }

  private applyPageLayout(layout: WorkerLayout): void {
    // The display can change while opening. Cells given at creation survive until it is done.
    this.applyLayout(layout, false, layout.opening ? this.initialize.appearance?.grid : undefined)
  }

  private async open(canvas: OffscreenCanvas, layout: WorkerLayout): Promise<TerminalFittedFont> {
    if (this.renderer) throw workerError('protocol', 'open', { opened: true })
    this.applyPageLayout(layout)
    const execution = this.native()
    const font = this.fit(layout)
    const option = this.initialize.ligatures
    // The font reader loads only when ligatures are on.
    const ligatures = option
      ? await (
          await import('../render/shared/ligatures/finder.js')
        ).resolveLigatureFinder(option, font, await this.regularFaceSource(font.settings))
      : undefined
    this.ligatureSources = undefined
    if (this.disposed) throw workerError('disposed', 'open', { disposed: true })
    const options = {
      canvas,
      ligatures,
      columns: execution.grid.columns,
      rows: execution.grid.rows,
      font,
      schedulerClock: this.shared.frameCoordinator,
      cursorBlink: execution.appearance.cursor.blink,
      textBlink: this.initialize.textBlink,
      theme: execution.appearance.rendererTheme,
      needsFrameRows: () => true,
      onTextFrame: (snapshot: Parameters<LocalTerminalExecution['submit']>[0]) =>
        this.submitFrame(snapshot),
      onRowsChanged: () => {},
      onCleanUpdate: () => {
        const before = execution.submittedFrame?.nativeRevision
        const held = execution.textFrame()?.renderHeld
        execution.confirmCleanUpdate()
        if (
          before !== execution.submittedFrame?.nativeRevision ||
          held !== execution.textFrame()?.renderHeld
        )
          this.submitFrame(execution.textFrame()!)
      },
      onError: (cause: unknown) => this.fail(cause),
    }
    const renderer = await execution.createRenderer(
      (input) => this.createRenderer(input),
      options,
      this.abort.signal,
    )
    this.renderer = renderer
    this.renderer.setInactiveCursorStyle?.(this.inactiveCursorStyle)
    this.renderer.schedule()
    return font
  }

  private plannedBackends(): readonly GpuBackend[] {
    return this.initialize.backend === WorkerBackend.auto
      ? automaticGpuBackends()
      : [this.initialize.backend]
  }

  private async createRenderer(
    options: WebGpuTerminalRendererOptions,
  ): Promise<WebGpuTerminalRenderer | WebGlTerminalRenderer> {
    const backends = this.plannedBackends()
    options = { ...options }
    let unavailable: unknown
    for (const backend of backends) {
      this.native()
      try {
        if (backend === GpuBackend.webgl) return await this.createWebGlRenderer(options)
        return await this.createWebGpuRenderer(options)
      } catch (cause) {
        const capabilityFailure =
          cause instanceof TerminalWorkerError &&
          cause.code === 'capability' &&
          (cause.operation === 'renderer.webgpu' || cause.operation === 'renderer.webgl')
        if (!(
          cause instanceof WebGpuUnavailableError ||
          cause instanceof WebGlUnavailableError ||
          capabilityFailure
        ))
          throw cause
        unavailable = cause
        if (
          cause instanceof WebGlUnavailableError &&
          cause.canvasClaimed &&
          backend !== backends.at(-1)
        )
          options.canvas = await this.replaceCanvas()
      }
    }
    if (unavailable instanceof WebGpuUnavailableError)
      throw workerError('capability', 'renderer.webgpu', { reason: unavailable.reason })
    if (unavailable instanceof WebGlUnavailableError)
      throw workerError('capability', 'renderer.webgl', { backend: this.initialize.backend })
    throw unavailable
  }

  private async createWebGlRenderer(
    options: WebGpuTerminalRendererOptions,
  ): Promise<WebGlTerminalRenderer> {
    let WebGlTerminalRenderer: typeof import('../render/webgl/renderer.js').WebGlTerminalRenderer
    try {
      ;({ WebGlTerminalRenderer } = await import('../render/webgl/renderer.js'))
    } catch (cause) {
      throw workerError('capability', 'renderer.webgl', {
        causeType: cause instanceof Error ? cause.name : typeof cause,
        module: false,
      })
    }
    this.native()
    return await WebGlTerminalRenderer.create({ ...options, signal: this.abort.signal })
  }

  private replaceCanvas(): Promise<OffscreenCanvas> {
    this.native()
    this.canvasReplacement = Promise.withResolvers<OffscreenCanvas>()
    this.post({ ...this.watermarks(), type: 'replaceCanvas' })
    return this.canvasReplacement.promise
  }

  private async createWebGpuRenderer(
    options: WebGpuTerminalRendererOptions,
  ): Promise<WebGpuTerminalRenderer> {
    // This lease keeps the shared device alive until the renderer holds its own.
    const acquisition = (this.prefetchedLease ??= this.takeLease())
    let lease: DeviceLease
    try {
      lease = await acquisition
    } catch (cause) {
      this.prefetchedLease = undefined
      throw workerError('capability', 'renderer.webgpu', {
        causeType: cause instanceof Error ? cause.name : typeof cause,
      })
    }
    try {
      this.native()
      let WebGpuTerminalRenderer: typeof import('../render/webgpu/renderer.js').WebGpuTerminalRenderer
      try {
        ;({ WebGpuTerminalRenderer } = await import('../render/webgpu/renderer.js'))
      } catch (cause) {
        throw workerError('capability', 'renderer.webgpu', {
          causeType: cause instanceof Error ? cause.name : typeof cause,
          module: false,
        })
      }
      this.native()
      const { schedulerClock: _clock, ...rest } = options
      this.gpuRenderer = WebGpuTerminalRenderer.create(
        {
          ...rest,
          deviceOwner: this.webGpuOwner(),
          // Replacements after a device loss accept any adapter, as the main entry's do.
          replacementDeviceOwner: this.shared.deviceOwner('any'),
          frameCoordinator: this.shared.frameCoordinator,
        },
        this.abort.signal,
      )
      return await this.gpuRenderer
    } finally {
      // Releasing the last reservation destroys an unused device before fallback or open failure.
      this.prefetchedLease = undefined
      await lease.release()
    }
  }

  private submitFrame(snapshot: Parameters<LocalTerminalExecution['submit']>[0]): void {
    const execution = this.native()
    execution.submit(snapshot)
    const summary = execution.submittedFrame
    if (!summary || this.disposed) return
    const message = this.frameEncoder.encode({
      ...this.watermarks(),
      type: 'frame',
      base: summary.frame - 1,
      alternateScreen: execution.alternateScreen,
      mouseTracking: execution.mouseTracking,
      summary,
      snapshot: execution.textFrame()!,
    })
    this.post(message, [message.buffer])
  }

  private subscribe(): void {
    const native = this.native()
    const events: readonly TerminalSessionEventType[] = [
      'appearance',
      'bell',
      'data',
      'error',
      'renderRequest',
      'resize',
      'scroll',
      'search',
      'selection',
      'title',
    ]
    for (const event of events) {
      this.subscriptions.push(
        native.commands.on(event, (value) => {
          if (event === 'renderRequest') this.renderer?.schedule()
          if (event === 'scroll') this.renderer?.notifyScroll()
          if (event === 'selection') this.renderer?.notifySelectionChange()
          if (event === 'renderRequest') return
          this.post({
            ...this.watermarks(),
            type: 'event',
            event,
            // A second clone of the appearance would reach subscribers unfrozen and unshared.
            value: event === 'appearance' ? undefined : value,
            state: this.state(),
          } as WorkerMessage<WorkerFrameDelta>)
        }),
      )
    }
  }

  private validRequest(request: WorkerRequest): boolean {
    if (
      !request ||
      request.type !== 'request' ||
      request.terminal !== this.initialize.terminal ||
      request.generation !== this.initialize.generation
    )
      return false
    return (
      Number.isSafeInteger(request.id) &&
      request.id > 0 &&
      Number.isSafeInteger(request.control) &&
      request.control === this.acceptedControl + 1 &&
      Number.isSafeInteger(request.output) &&
      request.output >= 0 &&
      workerCommandNames.has(request.command) &&
      Array.isArray(request.args)
    )
  }

  private async execute(request: WorkerRequest): Promise<void> {
    try {
      await this.awaitOutput(request.output)
      this.control = request.control
      const beforeDispose = request.command === WorkerCommand.dispose ? this.state() : undefined
      const result = await this.dispatch(request)
      this.post({
        ...this.watermarks(),
        type: 'reply',
        id: request.id,
        result,
        state: beforeDispose ?? this.state(),
      })
      if (request.command === WorkerCommand.dispose) this.stop()
    } catch (cause) {
      const state = this.state()
      const failure =
        request.command === WorkerCommand.open
          ? await this.cleanup().then(
              () => serializeWorkerFailure(cause, WorkerCommand.open),
              cleanupFailure,
            )
          : serializeWorkerFailure(cause, request.command)
      this.post({
        ...this.watermarks(),
        type: 'reply',
        id: request.id,
        failure,
        state,
      })
      if (request.command === WorkerCommand.open || request.command === WorkerCommand.dispose)
        this.stop()
    }
  }

  private dispatch(request: WorkerRequest): unknown {
    const native = this.native()
    switch (request.command) {
      case WorkerCommand.open:
        return this.open(...request.args)
      case WorkerCommand.layout:
        return this.applyPageLayout(...request.args)
      case WorkerCommand.setAppearance: {
        const family = request.args[0].font?.family
        if (family && !this.sharedFaces.some((face) => face.family === family))
          throw workerError('capability', 'font.family', { faceCount: this.faces.length })
        // A fixed grid can already have its new size while the renderer still has the old one.
        const previousGrid = native.grid
        const result = native.setAppearance(...request.args)
        if (this.layout)
          this.applyLayout(
            this.layout,
            !gridEquals(previousGrid, native.grid),
            request.args[0].grid,
          )
        this.renderer?.setTheme(native.appearance.rendererTheme)
        this.renderer?.setCursorBlinkEnabled(native.appearance.cursor.blink)
        return result
      }
      case WorkerCommand.geometry:
        return native.commands.geometry()
      case WorkerCommand.measure:
        return native.commands.measure(...request.args)
      case WorkerCommand.measureTexts:
        return native.commands.measureTexts(...request.args)
      case WorkerCommand.writeAndReadGeometry: {
        const geometry = native.commands.writeAndReadGeometry(...request.args)
        this.noteWrite()
        return geometry
      }
      case WorkerCommand.write: {
        const result = native.commands.write(...request.args)
        this.noteWrite()
        return result
      }
      case WorkerCommand.writeln: {
        const result = native.commands.writeln(...request.args)
        this.noteWrite()
        return result
      }
      case WorkerCommand.sendInput:
        return native.commands.sendInput(request.args[0])
      case WorkerCommand.paste:
        return native.commands.paste(request.args[0])
      case WorkerCommand.key:
        return native.commands.key(request.args[0])
      case WorkerCommand.clear:
        return native.commands.clear()
      case WorkerCommand.reset:
        return native.commands.reset()
      case WorkerCommand.lineCount:
        return native.commands.lineCount()
      case WorkerCommand.readLines:
        return native.commands.readLines(...request.args)
      case WorkerCommand.readLogicalLine:
        return native.commands.readLogicalLine(...request.args)
      case WorkerCommand.getWorkingDirectory:
        return native.commands.getWorkingDirectory()
      case WorkerCommand.search:
        return native.commands.search(...request.args)
      case WorkerCommand.searchNext:
        return native.commands.searchNext()
      case WorkerCommand.searchPrevious:
        return native.commands.searchPrevious()
      case WorkerCommand.clearSearch:
        return native.commands.clearSearch()
      case WorkerCommand.scrollToTop:
        return native.commands.scrollToTop()
      case WorkerCommand.scrollToBottom:
        return native.commands.scrollToBottom()
      case WorkerCommand.scrollBy:
        return native.commands.scrollBy(...request.args)
      case WorkerCommand.scrollByPrompt:
        return native.commands.scrollByPrompt(...request.args)
      case WorkerCommand.scrollWheel:
        return native.pointer.scrollWheel(...request.args)
      case WorkerCommand.scrollToRow:
        return native.commands.scrollToRow(...request.args)
      case WorkerCommand.getSelection:
        return native.commands.getSelection(...request.args)
      case WorkerCommand.selectionSnapshot:
        return native.selectionSnapshot(...request.args)
      case WorkerCommand.selectionAdjust:
        return native.selectionGesture.selectionAdjust(...request.args)
      case WorkerCommand.selectionPress:
        return native.selectionGesture.selectionPress(...request.args)
      case WorkerCommand.selectionDrag:
        return native.selectionGesture.selectionDrag(...request.args)
      case WorkerCommand.selectionAutoscrollTick:
        return native.selectionGesture.selectionAutoscrollTick(...request.args)
      case WorkerCommand.selectionRelease:
        return native.selectionGesture.selectionRelease(...request.args)
      case WorkerCommand.resetSelectionGesture:
        return native.selectionGesture.resetSelectionGesture(...request.args)
      case WorkerCommand.mouse:
        return native.mouse(...request.args)
      case WorkerCommand.resetMouseTracking:
        return native.pointer.resetMouseTracking()
      case WorkerCommand.selectionCoordinates:
        return native.commands.selectionCoordinates()
      case WorkerCommand.clearSelection:
        return native.commands.clearSelection()
      case WorkerCommand.selectAll:
        return native.commands.selectAll()
      case WorkerCommand.selectRange:
        return native.commands.selectRange(...request.args)
      case WorkerCommand.selectLines:
        return native.commands.selectLines(...request.args)
      case WorkerCommand.resolveLinkSnapshot:
        return native.resolveLinkSnapshot(...request.args)
      case WorkerCommand.resolveLinkDiscovery:
        return native.resolveLinkDiscovery(...request.args)
      case WorkerCommand.frameSnapshot:
        return native.frameSnapshot()
      case WorkerCommand.captureViewport:
        return native.captureViewport(...request.args)
      case WorkerCommand.focused:
        native.focus.setFocused(...request.args)
        return this.renderer?.setFocused(...request.args)
      case WorkerCommand.reducedMotion:
        return this.renderer?.setReducedMotion?.(...request.args)
      case WorkerCommand.releaseSurface:
        return native.surface.release()
      case WorkerCommand.prepareSurface:
        return this.prepareSurface(request.id, ...request.args)
      case WorkerCommand.visible:
        this.pageVisible = request.args[0]
        this.foreground = request.args[1]
        native.surface.wake()
        // A deferred layout restores the page's visibility when it applies.
        if (this.deferredLayout) return undefined
        return this.renderer?.setDocumentVisible(this.pageVisible)
      case WorkerCommand.inactiveCursor: {
        const [style] = request.args
        if (this.inactiveCursorStyle === style) return false
        this.inactiveCursorStyle = style
        this.renderer?.setInactiveCursorStyle?.(style)
        return true
      }
      case WorkerCommand.refresh:
        return this.renderer?.refreshRows?.(...request.args)
      case WorkerCommand.clearTextureAtlas:
        return this.renderer?.clearTextureAtlas?.()
      case WorkerCommand.attachOutput:
        return this.attachOutput(...request.args)
      case WorkerCommand.fence:
        return undefined
      case WorkerCommand.dispose:
        return this.cleanup()
    }
  }

  private prepareSurface(id: number, layout: WorkerLayout, foreground: boolean): void {
    const execution = this.native()
    this.foreground = foreground
    this.applyPageLayout(layout)
    const prepared = execution.surface.prepare(() => this.canPrepare())
    // A later drain, layout, foreground transition or write may be needed to finish the draw.
    void Promise.resolve(prepared)
      .then((result) => {
        if (this.disposed) return
        const frame = execution.submittedFrame?.frame ?? 0
        this.post({ ...this.watermarks(), type: workerSurfacePrepared, id, result, frame })
      })
      .catch((cause: unknown) => this.fail(cause))
  }

  private canPrepare(): boolean {
    if (!this.foreground || !this.layout || this.deferredLayout) return false
    if (this.shared.settled.holds(this.settleTarget)) return false
    const { width, height, padding, scrollbarWidth } = this.layout
    const ratio = this.layout.autoFit ? this.layout.pixelRatio : undefined
    return terminalContentSize(width, height, padding, scrollbarWidth, ratio) !== undefined
  }

  // A page write; producer output is checked against each signal's watermark instead.
  private noteWrite(): void {
    if (this.initialize.pooled) this.shared.settled.hold(this.settleTarget)
    this.renderer?.notifyWrite()
  }

  private attachOutput(port: MessagePort): void {
    if (this.outputPort) throw workerError('protocol', 'attachOutput', { attached: true })
    this.outputPort = port
    port.onmessageerror = () =>
      this.fail(workerError('protocol', 'output.messageerror', { output: this.output }))
    port.onmessage = ({ data }: MessageEvent<TerminalOutputMessage>) => {
      if (this.disposed) return
      if (
        data?.type !== 'output' ||
        data.terminal !== this.initialize.terminal ||
        data.generation !== this.initialize.generation ||
        data.sequence !== this.output + 1 ||
        !(data.data instanceof Uint8Array)
      ) {
        this.fail(workerError('protocol', 'output', { output: this.output }))
        return
      }
      try {
        this.output = data.sequence
        this.native().commands.write(data.data)
        this.renderer?.notifyWrite()
        port.postMessage({ ...this.identity(), type: 'output-ack', sequence: this.output })
        if (this.outputWaiter && this.output >= this.outputWaiter.sequence)
          this.outputWaiter.resolve()
      } catch (cause) {
        this.fail(cause)
      }
    }
    port.start()
    port.postMessage({ ...this.identity(), type: 'ready' })
  }

  private async awaitOutput(sequence: number): Promise<void> {
    if (sequence <= this.output) return
    if (!this.outputPort)
      throw workerError('protocol', 'fence', { expected: sequence, output: this.output })
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await new Promise<void>((resolve, reject) => {
        this.outputWaiter = { sequence, resolve, reject }
        timer = setTimeout(
          () =>
            reject(workerError('timeout', 'fence', { expected: sequence, output: this.output })),
          workerOperationTimeout,
        )
      })
    } finally {
      clearTimeout(timer)
      this.outputWaiter = undefined
    }
  }

  private state(): WorkerState {
    const execution = this.execution
    if (!execution) throw workerError('startup', 'state', { initialized: false })
    const backend = this.renderer?.backend
    return {
      appearance: execution.appearance,
      renderHeld: execution.renderHeld,
      scrollbar: execution.scrollbar,
      revision: execution.revision,
      alternateScreen: execution.alternateScreen,
      mouseTracking: execution.mouseTracking,
      backend:
        backend === RendererBackend.webgpu || backend === RendererBackend.webgl2
          ? backend
          : undefined,
    }
  }
  private identity() {
    return { terminal: this.initialize.terminal, generation: this.initialize.generation }
  }
  private watermarks() {
    return { ...this.identity(), control: this.control, output: this.output }
  }
  private post(message: WorkerMessage<WorkerFrameDelta>, transfer?: Transferable[]): void {
    if (this.closed) return
    const outgoing = this.withoutPostedAppearance(message)
    if (transfer) {
      this.initialize.port.postMessage(outgoing, transfer)
      return
    }
    this.initialize.port.postMessage(outgoing)
  }

  // Cloning the 256-colour theme into every reply dominated host message time.
  private withoutPostedAppearance(
    message: WorkerMessage<WorkerFrameDelta>,
  ): WorkerMessage<WorkerFrameDelta> {
    if (!('state' in message) || !message.state.appearance) return message
    const { appearance, ...state } = message.state
    if (appearance !== this.postedAppearance) {
      this.postedAppearance = appearance
      return message
    }
    return { ...message, state } as WorkerMessage<WorkerFrameDelta>
  }

  private stop(): void {
    if (this.closed) return
    this.closed = true
    this.initialize.port.close()
    this.onStopped?.()
    if (!this.initialize.pooled) scope.close()
  }

  private cleanup(): Promise<void> {
    return (this.cleanupPromise ??= this.cleanupWithinDeadline())
  }

  private async cleanupWithinDeadline(): Promise<void> {
    const deadline = Promise.withResolvers<never>()
    const timer = scope.setTimeout(() => {
      const internal = {
        deviceCount: this.shared.acquiredDevices + this.shared.pendingAcquisitions,
        pendingAcquisitions: this.shared.pendingAcquisitions,
        reason: 'shutdown-deadline',
        timeoutMs: workerOperationTimeout,
      }
      console.warn({ level: 'warn', area: 'worker.shutdown', ...internal })
      deadline.reject(workerError('timeout', 'cleanup', internal))
    }, workerOperationTimeout)
    try {
      await Promise.race([this.performCleanup(), deadline.promise])
    } finally {
      scope.clearTimeout(timer)
    }
  }

  private async performCleanup(): Promise<void> {
    this.disposed = true
    this.abort.abort()
    this.canvasReplacement?.reject(workerError('disposed', 'renderer.canvas', { disposed: true }))
    this.canvasReplacement = undefined
    this.outputWaiter?.reject(workerError('disposed', 'fence', { output: this.output }))
    this.outputPort?.close()
    for (const subscription of this.subscriptions) subscription.dispose()
    this.execution?.dispose()
    this.shared.settled.forget(this.settleTarget)
    for (const shared of this.sharedFaces) this.shared.releaseFace(shared)
    this.sharedFaces = []
    this.faceSources = []
    this.ligatureSources = undefined
    this.faces.length = 0
    this.faceMetrics.clear()
    const startupExecution = this.startupExecution
    this.startupExecution = undefined
    // Dispose late-settling Wasm startup asynchronously so a known font failure reports immediately.
    void startupExecution?.then(
      (execution) => execution.dispose(),
      () => {},
    )
    // A speculative request never holds up cleanup or a startup failure; its reservation is
    // released whenever it settles.
    const speculative = this.speculativeLease
    this.speculativeLease = undefined
    void speculative?.then(
      (lease) => lease.release(),
      () => {},
    )
    await this.prefetchedLease?.then(
      (lease) => lease.release(),
      () => {},
    )
    await this.gpuRenderer?.then(
      (renderer) => renderer.dispose(),
      () => {},
    )
  }

  private fail(cause: unknown): void {
    if (this.disposed) return
    void this.cleanup().then(
      () => this.finishFailure(cause),
      (cleanupCause: unknown) => this.finishFailure(cleanupCause),
    )
  }

  private finishFailure(cause: unknown): void {
    if (this.closed) return
    this.post({
      ...this.watermarks(),
      type: 'fatal',
      failure: serializeWorkerFailure(cause, 'worker'),
    })
    this.stop()
  }
}
