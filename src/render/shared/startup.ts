import type { TerminalFittedFont } from '../../term/types.js'
import type { CanvasTerminalRenderer } from '../canvas/renderer.js'
import type { FallbackTerminalRenderer } from './fallback.js'
import type { WebGlTerminalRenderer } from '../webgl/renderer.js'
import type { WebGpuTerminalRenderer } from '../webgpu/renderer.js'
import { clearBacking, prepareBacking, releaseBacking, stagingCanvas } from './surface.js'
import { copyFittedFont, normalizeRendererGrid } from './config.js'
import type { InactiveCursorStyle } from './cursor.js'
import {
  attachCanvasImage,
  startupBackend,
  wakeStartupHandoff,
  type CanvasImagePublisher,
  type DisplayedFrameOptions,
  type StartupCanvas,
} from './displayed-frame.js'
import type { RendererTheme } from './instances/types.js'
import { captureBlinkPhase, seedBlinkPhase, type BlinkPhase } from './scheduler.js'
import {
  RendererBackend,
  RendererMode,
  type RendererGridSize,
  type WebGpuTerminalRendererOptions,
} from './types.js'

type RendererOptions = WebGpuTerminalRendererOptions & DisplayedFrameOptions
type GpuRenderer = WebGlTerminalRenderer | WebGpuTerminalRenderer | FallbackTerminalRenderer
/** Startup handoff states, from the first canvas paint to the GPU renderer. */
const StartupState = {
  canvas: 'canvas',
  ready: 'ready',
  painting: 'painting',
  gpu: 'gpu',
  disposed: 'disposed',
} as const

type RendererState =
  | { kind: typeof StartupState.canvas; renderer: CanvasTerminalRenderer }
  | { kind: typeof StartupState.ready; renderer: CanvasTerminalRenderer; gpu: GpuRenderer }
  | { kind: typeof StartupState.painting; renderer: GpuRenderer; previous: CanvasTerminalRenderer }
  | { kind: typeof StartupState.gpu; renderer: GpuRenderer }
  | { kind: typeof StartupState.disposed }

/** Whether the GPU renderer has been requested or is starting. It stays queued while hidden. */
const GpuStart = {
  idle: 'idle',
  queued: 'queued',
  running: 'running',
} as const

interface StartupRendererOptions {
  canvas: HTMLCanvasElement
  createGpu(options: RendererOptions): Promise<GpuRenderer | undefined>
  host: StartupCanvas
  options: RendererOptions
  signal: AbortSignal
}

type StartupBackend = RendererBackend | undefined

const startupCanvasModes = [RendererMode.canvas2dPixels, RendererMode.canvas2dFillText] as const

/**
 * Without the pixel compositor the first frames come from `fillText`, so a hidden terminal still
 * needs no GPU. Only a missing 2D context leaves nothing to start on.
 */
async function createStartupCanvas(
  options: WebGpuTerminalRendererOptions,
  signal: AbortSignal,
  onRowsChanged: WebGpuTerminalRendererOptions['onRowsChanged'],
): Promise<CanvasTerminalRenderer | undefined> {
  const canvas = await import('../canvas/renderer.js').catch(() => undefined)
  if (!canvas) return
  for (const rendererMode of startupCanvasModes) {
    signal.throwIfAborted()
    try {
      return await canvas.CanvasTerminalRenderer.create({ ...options, rendererMode, onRowsChanged })
    } catch (cause) {
      signal.throwIfAborted()
      if (options.replaceCanvas) options.canvas = options.replaceCanvas()
      if (cause instanceof canvas.CanvasUnavailableError) return
    }
  }
}

export class StartupTerminalRenderer {
  private state: RendererState
  private pendingFrame?: number
  private gpuStart: (typeof GpuStart)[keyof typeof GpuStart] = GpuStart.idle
  private backendSettled = false
  private readonly backendWaiters: Array<(backend: StartupBackend) => void> = []
  private documentVisible = true
  private focused = false
  private inactiveCursorStyle?: InactiveCursorStyle
  private unsubscribeRenderRequest?: () => void
  private readonly options: Omit<RendererOptions, 'canvas'>
  private readonly host: StartupCanvas
  private readonly signal: AbortSignal
  private readonly createGpu: StartupRendererOptions['createGpu']

  private constructor(
    renderer: CanvasTerminalRenderer,
    config: StartupRendererOptions,
    private readonly view: Window,
  ) {
    this.host = config.host
    this.signal = config.signal
    this.createGpu = config.createGpu
    this.state = { kind: StartupState.canvas, renderer }
    const { canvas: _canvas, ...options } = config.options
    this.options = {
      ...options,
      ...normalizeRendererGrid(options),
      font: copyFittedFont(options.font),
    }
    this.unsubscribeRenderRequest = options.renderState.subscribeRenderRequest?.(() => {
      if (this.state.kind === StartupState.ready) this.scheduleHandoff()
    })
  }

  static async create(
    config: StartupRendererOptions,
  ): Promise<StartupTerminalRenderer | undefined> {
    const view = config.canvas.ownerDocument.defaultView
    if (!view) return
    const { options, signal } = config
    let startup: StartupTerminalRenderer | undefined
    const renderer = await createStartupCanvas(options, signal, (rows) => {
      options.onRowsChanged?.(rows)
      startup?.afterCanvasFrame()
    })
    if (!renderer) return
    startup = new StartupTerminalRenderer(renderer, config, view)
    if (!signal.aborted) return startup
    startup.dispose()
    signal.throwIfAborted()
  }

  private get active() {
    return this.state.kind === StartupState.disposed ? undefined : this.state.renderer
  }

  get backend() {
    return this.active?.backend
  }

  get canPaint(): boolean {
    return this.active?.canPaint ?? false
  }

  get desynchronized(): boolean {
    return this.active?.desynchronized ?? false
  }

  get hasPendingFrame(): boolean {
    return this.active?.hasPendingFrame ?? false
  }

  get hasPendingTimer(): boolean {
    return this.active?.hasPendingTimer ?? false
  }

  [startupBackend](): Promise<StartupBackend> {
    if (this.backendSettled) return Promise.resolve(this.backend)
    if (!this.documentVisible) {
      if (this.state.kind === StartupState.ready) return Promise.resolve(this.state.gpu.backend)
      this.beginGpuStartup()
    }
    return new Promise((resolve) => {
      this.backendWaiters.push(resolve)
    })
  }

  [wakeStartupHandoff](): void {
    if (this.state.kind === StartupState.ready) this.scheduleHandoff()
    this.resumeGpuStartup()
  }

  [releaseBacking](): void {
    const state = this.state
    if (state.kind === StartupState.ready) state.gpu[releaseBacking]()
    if (state.kind === StartupState.painting) state.previous[releaseBacking]()
    this.active?.[releaseBacking]()
  }

  [prepareBacking](): boolean {
    return this.active?.[prepareBacking]() ?? false
  }

  clearTextureAtlas(): void {
    this.active?.clearTextureAtlas()
    // The waiting renderer took its rasterizer before the fonts changed.
    if (this.state.kind === StartupState.ready) this.state.gpu.clearTextureAtlas()
  }

  notifyScroll(): void {
    this.active?.notifyScroll()
    if (this.state.kind === StartupState.ready) this.scheduleHandoff()
  }

  notifySelectionChange(): void {
    this.active?.notifySelectionChange()
    if (this.state.kind === StartupState.ready) this.scheduleHandoff()
  }

  notifyWrite(): void {
    this.active?.notifyWrite()
    if (this.state.kind === StartupState.ready) this.scheduleHandoff()
  }

  paintPending(): boolean {
    const renderer = this.active
    return Boolean(renderer && 'paintPending' in renderer && renderer.paintPending())
  }

  refreshRows(startRow: number, endRow: number): void {
    this.active?.refreshRows(startRow, endRow)
    if (this.state.kind === StartupState.ready) this.scheduleHandoff()
  }

  resize(grid: RendererGridSize): void {
    const next = normalizeRendererGrid(grid)
    this.active?.resize(next)
    this.options.columns = next.columns
    this.options.rows = next.rows
  }

  schedule(): void {
    this.active?.schedule()
    if (this.state.kind === StartupState.ready) this.scheduleHandoff()
  }

  setCursorBlinkEnabled(enabled: boolean): void {
    this.options.cursorBlink = enabled
    this.active?.setCursorBlinkEnabled(enabled)
  }

  setDocumentVisible(visible: boolean): void {
    this.documentVisible = visible
    this.active?.setDocumentVisible(visible)
    if (visible) {
      this[wakeStartupHandoff]()
      return
    }
    if (this.gpuStart === GpuStart.queued) this.cancelFrame()
    if (this.backendWaiters.length > 0) this.resolveHiddenStartupBackend()
  }

  setReducedMotion(reduced: boolean): void {
    this.options.reducedMotion = reduced
    this.active?.setReducedMotion(reduced)
  }

  setFocused(focused: boolean): void {
    this.focused = focused
    this.active?.setFocused(focused)
  }

  setInactiveCursorStyle(style: InactiveCursorStyle | undefined): void {
    this.inactiveCursorStyle = style
    this.active?.setInactiveCursorStyle(style)
  }

  setFont(font: TerminalFittedFont): void {
    const next = copyFittedFont(font)
    this.active?.setFont(next)
    this.options.font = next
  }

  setTheme(theme: Partial<RendererTheme>): void {
    this.active?.setTheme(theme)
    this.options.theme = { ...this.options.theme, ...theme }
  }

  dispose(): void {
    const state = this.state
    if (state.kind === StartupState.disposed) return
    this.state = { kind: StartupState.disposed }
    this.unsubscribeRenderRequest?.()
    this.unsubscribeRenderRequest = undefined
    this.settleStartupBackend(undefined)
    this.cancelFrame()
    if (state.kind === StartupState.ready) {
      state.gpu[releaseBacking]()
      this.reportDisposal(state.gpu.dispose())
    }
    if (state.kind === StartupState.canvas || state.kind === StartupState.ready) {
      state.renderer.retire()
      return
    }
    if (state.kind === StartupState.painting) state.previous.retire()
    this.reportDisposal(state.renderer.dispose())
  }

  private reportDisposal(result: void | Promise<void>): void {
    void Promise.resolve(result).catch(this.handleGpuError)
  }

  private resolveHiddenStartupBackend(): void {
    if (this.state.kind === StartupState.ready) {
      this.resolveBackendWaiters(this.state.gpu.backend)
      return
    }
    this.beginGpuStartup()
  }

  private beginGpuStartup(): void {
    if (this.gpuStart === GpuStart.running || this.state.kind !== StartupState.canvas) return
    if (this.gpuStart === GpuStart.queued) this.cancelFrame()
    this.gpuStart = GpuStart.running
    void this.startGpu()
  }

  private afterCanvasFrame(): void {
    if (this.gpuStart !== GpuStart.idle || this.state.kind !== StartupState.canvas) return
    this.gpuStart = GpuStart.queued
    this.startGpuAfterPicture()
  }

  /**
   * Canvas can paint outside a frame, or only in the next one. In both cases a second frame begins
   * after the browser has shown the picture, and only then may creating a context stop the page.
   */
  private startGpuAfterPicture(): void {
    this.requestFrame(() => this.requestFrame(() => this.beginShownGpuStartup()))
  }

  /** A terminal nobody sees keeps its start queued, because creating a context stops the page. */
  private beginShownGpuStartup(): void {
    if (this.documentVisible && this.host.isShown()) this.beginGpuStartup()
  }

  private resumeGpuStartup(): void {
    if (this.gpuStart === GpuStart.queued && this.documentVisible) this.startGpuAfterPicture()
  }

  private cancelFrame(): void {
    if (this.pendingFrame === undefined) return
    this.view.cancelAnimationFrame(this.pendingFrame)
    this.pendingFrame = undefined
  }

  private requestFrame(callback: () => void): void {
    if (this.pendingFrame !== undefined) return
    this.pendingFrame = this.view.requestAnimationFrame(() => {
      this.pendingFrame = undefined
      callback()
    })
  }

  private async startGpu(): Promise<void> {
    const { signal } = this
    const makeCanvas = () => {
      const target = this.view.document.createElement('canvas')
      clearBacking(target)
      return target
    }
    let canvas: HTMLCanvasElement | undefined = makeCanvas()
    try {
      const gpu = await this.createGpu({
        ...this.options,
        canvas,
        // Fallback keeps these options after adoption, when replacements should start live.
        [stagingCanvas]: () => this.state.kind !== StartupState.gpu,
        replaceCanvas: () => {
          signal.throwIfAborted()
          if (this.state.kind === StartupState.gpu && this.options.replaceCanvas)
            return this.options.replaceCanvas()
          canvas = makeCanvas()
          return canvas
        },
        [attachCanvasImage]: () =>
          this.attachGpuImage(() => {
            const painted = canvas
            canvas = undefined
            return painted
          }),
        onError: this.handleGpuError,
      })
      if (!gpu) {
        if (canvas) clearBacking(canvas)
        this.settleStartupBackend(
          this.state.kind === StartupState.disposed || signal.aborted
            ? undefined
            : RendererBackend.canvas2d,
        )
        return
      }
      if (this.state.kind !== StartupState.canvas || signal.aborted) {
        this.settleStartupBackend(undefined)
        gpu[releaseBacking]()
        await gpu.dispose()
        return
      }
      gpu.setDocumentVisible(false)
      this.state = { kind: StartupState.ready, renderer: this.state.renderer, gpu }
      if (!this.documentVisible) this.resolveBackendWaiters(gpu.backend)
      this.scheduleHandoff()
    } catch (cause) {
      this.settleStartupBackend(
        this.state.kind === StartupState.disposed || signal.aborted
          ? undefined
          : RendererBackend.canvas2d,
      )
      if (canvas) clearBacking(canvas)
      // The document closed, which cancels the start and is no fault of the renderer.
      if (cause instanceof DOMException && cause.name === 'AbortError') return
      this.handleGpuError(cause)
    }
  }

  private scheduleHandoff(): void {
    if (!this.documentVisible) return
    this.requestFrame(() => this.paintGpu())
  }

  private paintGpu(): void {
    const state = this.state
    if (state.kind !== StartupState.ready || !this.documentVisible) return
    if (!this.host.canAdopt() || this.options.renderState.renderHeld) return
    const { renderer: previous, gpu } = state
    // Hiding the canvas resets the scheduler's blink phase. Preserve it before the handoff.
    const phase = previous[captureBlinkPhase]()
    previous.setDocumentVisible(false)
    this.state = { kind: StartupState.painting, renderer: gpu, previous }
    try {
      this.applySettings(gpu)
      gpu[seedBlinkPhase](phase)
      gpu.paintPending()
    } catch (cause) {
      this.handleGpuError(cause)
    }
    this.keepCanvasIfUnpainted(phase)
  }

  private attachGpuImage(takeCanvas: () => HTMLCanvasElement | undefined): CanvasImagePublisher {
    let publisher: CanvasImagePublisher | undefined
    return {
      notify: (isCurrent: () => boolean) => {
        const state = this.state
        if (state.kind === StartupState.painting) {
          const canvas = takeCanvas()
          if (!canvas) return
          this.host.adopt(canvas)
          // Restoring focus during adoption can close the terminal.
          if (this.state !== state) return
          this.state = { kind: StartupState.gpu, renderer: state.renderer }
          this.unsubscribeRenderRequest?.()
          this.unsubscribeRenderRequest = undefined
          this.settleStartupBackend(state.renderer.backend)
          state.previous.retire()
        }
        if (this.state.kind !== StartupState.gpu) return
        publisher ??= this.options[attachCanvasImage]?.()
        publisher?.notify(isCurrent)
      },
      dispose: () => publisher?.dispose(),
    }
  }

  private readonly handleGpuError = (cause: unknown): void => {
    if (this.state.kind === StartupState.disposed || this.signal.aborted) return
    this.options.onError?.(cause)
  }

  private keepCanvasIfUnpainted(phase: BlinkPhase): void {
    const state = this.state
    if (state.kind !== StartupState.painting) return
    this.state = { kind: StartupState.canvas, renderer: state.previous }
    this.settleStartupBackend(RendererBackend.canvas2d)
    state.renderer[releaseBacking]()
    this.reportDisposal(state.renderer.dispose())
    state.previous.setDocumentVisible(this.documentVisible)
    state.previous[seedBlinkPhase](phase)
    state.previous.refreshRows(0, this.options.rows - 1)
  }

  private resolveBackendWaiters(backend: StartupBackend): void {
    for (const resolve of this.backendWaiters.splice(0)) resolve(backend)
  }

  private settleStartupBackend(backend: StartupBackend): void {
    if (this.backendSettled) return
    this.backendSettled = true
    this.resolveBackendWaiters(backend)
  }

  private applySettings(renderer: GpuRenderer): void {
    renderer.setFont(this.options.font)
    renderer.resize(this.options)
    renderer.setTheme(this.options.theme ?? {})
    renderer.setCursorBlinkEnabled(this.options.cursorBlink ?? false)
    renderer.setReducedMotion(this.options.reducedMotion ?? false)
    renderer.setFocused(this.focused)
    renderer.setInactiveCursorStyle(this.inactiveCursorStyle)
    renderer.setDocumentVisible(this.documentVisible)
  }
}
