import { assetName, WasmFile } from '../core/asset-error.js'
import { SurfacePreparation, type SurfaceRelease } from '../render/shared/surface.js'
import type { LocalTerminalExecution } from '../dom/execution-local.js'
import type { TerminalElements } from '../dom/elements.js'
import type { TerminalSubmittedSnapshot } from '../dom/submitted-frame.js'
import type { RendererFrameSnapshot, RendererTextFrameSnapshot } from '../render/shared/types.js'
import { EventEmitter } from '../term/events.js'
import {
  createProjectedLinkSession,
  type ProjectedLinkSession,
  type LinkProjection,
} from '../term/link-snapshot.js'
import type { LinkProvider, LinkResolverOptions } from '../term/links.js'
import type {
  TerminalFittedFont,
  TerminalSessionEventType,
  TerminalSessionListener,
} from '../term/types.js'
import type {
  WorkerInitialize,
  WorkerCommands,
  WorkerRequest,
  WorkerMessage,
  WorkerFrameDelta,
  WorkerSubmission,
  WorkerState,
  WorkerLayout,
  WorkerCanvasReplacement,
  WorkerModules,
} from './protocol.js'
import { compileWorkerModules, type CompiledWorkerModules } from './page-modules.js'
import { TerminalWorkerError, workerError, workerScriptError } from '../transport/worker-errors.js'
import { RowDeltaDecoder } from './frame-codec.js'
import { freezeWorkerValue, transferFace } from './owned.js'
import { readOpeningFont } from './opening-font.js'
import {
  WorkerBackend,
  WorkerCommand,
  workerOpenTimeout,
  workerOperationTimeout,
  workerSurfacePrepared,
} from './protocol.js'
import {
  dedicatedWorkerLease,
  leasePooledWorker,
  type TerminalWorkerPool,
  type WorkerLease,
  type WorkerLeaseListeners,
} from './pool.js'

const writeOperations: ReadonlySet<string> = new Set([
  WorkerCommand.write,
  WorkerCommand.writeln,
  WorkerCommand.writeAndReadGeometry,
])

interface Pending {
  readonly operation: string
  readonly resolve: (value: unknown) => void
  readonly reject: (cause: unknown) => void
  readonly timer: ReturnType<typeof setTimeout>
}
export type WorkerExecutionOptions = Omit<
  WorkerInitialize,
  'type' | 'port' | 'terminal' | 'generation' | 'pooled'
> & {
  readonly workerUrl?: string | URL
  readonly links?: LinkResolverOptions<Event>
  readonly pool?: TerminalWorkerPool
}

/** Per worker, the terminals still owed an `open` reply. A pooled worker serves several. */
const openingTerminals = new WeakMap<Worker, Set<WorkerTerminalExecution>>()

/** Host mirror contains acknowledged metadata and owned submitted text, never a native session. */
export class WorkerTerminalExecution {
  readonly kind = 'async' as const
  readonly links: ProjectedLinkSession<Event>
  private readonly worker: WorkerLease
  private readonly port: MessagePort
  private readonly pending = new Map<number, Pending>()
  /** The `open` request the worker hasn't replied to, even if this side stopped waiting for it. */
  private openRequest?: number
  private searchControl = 0
  private readonly emitters = new Map<TerminalSessionEventType, EventEmitter<unknown>>()
  private readonly terminal: string
  private readonly generation = 1
  private readonly pooled: boolean
  private control = 0
  private output = 0
  private readonly outputControls = new Set<number>()
  private submittedOutputValue = false
  private submittedControlValue = 0
  private submittedProducerOutput = 0
  private nextId = 0
  private state?: WorkerState
  private hasSelectionValue = false
  private readonly preparations = new Map<
    number,
    ReturnType<typeof Promise.withResolvers<SurfacePreparation>>
  >()
  private releasedAt = 0
  private decodedFrame = 0
  private styledFrame?: RendererFrameSnapshot
  private readonly frameDecoder = new RowDeltaDecoder()
  private summary?: TerminalSubmittedSnapshot
  private projection?: RendererTextFrameSnapshot
  private disposed = false
  private disposePromise?: Promise<void>
  private failure?: TerminalWorkerError
  private elements?: TerminalElements
  private frameListener?: (snapshot: RendererTextFrameSnapshot) => void

  private constructor(options: WorkerExecutionOptions) {
    if (
      options.backend !== WorkerBackend.auto &&
      options.backend !== WorkerBackend.webgpu &&
      options.backend !== WorkerBackend.webgl
    )
      throw workerError('capability', 'backend', {
        requestedType: typeof options.backend,
        supported: 'auto|webgpu|webgl',
      })
    if (
      typeof Worker === 'undefined' ||
      typeof MessageChannel === 'undefined' ||
      typeof OffscreenCanvas === 'undefined' ||
      typeof HTMLCanvasElement === 'undefined' ||
      !HTMLCanvasElement.prototype.transferControlToOffscreen ||
      typeof crypto === 'undefined' ||
      typeof crypto.randomUUID !== 'function'
    )
      throw workerError('capability', 'create', {
        worker: typeof Worker,
        offscreen: typeof OffscreenCanvas,
      })
    const { links, workerUrl } = options
    this.links = createProjectedLinkSession({
      activateUri: links?.activateUri,
      onError: (error) => {
        this.emitters
          .get('error')
          ?.emit({ cause: error.cause, operation: `link.${error.operation}` })
        this.observe(
          Promise.resolve().then(() => links?.onError?.(error)),
          'link.onError',
        )
      },
      getProjection: () => this.linkProjection,
      resolveLinkSnapshot: (request) => this.request(WorkerCommand.resolveLinkSnapshot, [request]),
      resolveLinkDiscovery: (request) =>
        this.request(WorkerCommand.resolveLinkDiscovery, [request]),
    })
    this.terminal = crypto.randomUUID()
    this.pooled = options.pool !== undefined
    const listeners: WorkerLeaseListeners = {
      error: (event) => {
        const location = { line: event.lineno, column: event.colno }
        this.fail(
          workerScriptError(
            event.filename || workerUrl,
            'worker.error',
            location,
            event.error ?? event,
          ),
        )
      },
      messageError: () =>
        this.fail(workerError('protocol', 'worker.messageerror', { control: this.control })),
    }
    try {
      this.worker = options.pool
        ? leasePooledWorker(options.pool, workerUrl, options.faces, listeners)
        : dedicatedWorkerLease(workerUrl, listeners)
    } catch (cause) {
      const causeType = cause instanceof Error ? cause.name : typeof cause
      throw workerScriptError(workerUrl, 'worker.create', { causeType }, cause)
    }
    const channel = new MessageChannel()
    this.port = channel.port1
    this.port.onmessage = ({ data }: MessageEvent<WorkerMessage<WorkerFrameDelta>>) =>
      this.receive(data)
    this.port.onmessageerror = () =>
      this.fail(workerError('protocol', 'messageerror', { control: this.control }))
    this.port.start()
    const modules = compileWorkerModules(options.assets)
    // Settled before the first post, so a failed initialize send leaves no unhandled rejection.
    const delivery = modules?.then(
      (compiled) => compiled,
      () => undefined,
    )
    try {
      const transfer: Transferable[] = [channel.port2]
      const faces = this.worker.faces?.map((face) => transferFace(face, transfer)) ?? options.faces
      const initialize: WorkerInitialize = {
        type: 'initialize',
        terminal: this.terminal,
        generation: this.generation,
        port: channel.port2,
        assets: options.assets,
        ...(modules ? { modules: true as const } : {}),
        faces,
        appearance: options.appearance,
        backend: options.backend,
        textBlink: options.textBlink,
        ligatures: options.ligatures,
        ...(options.bidi ? { bidi: true } : {}),
        ...(options.pool ? { pooled: true } : {}),
      }
      this.worker.worker.postMessage(initialize, transfer)
    } catch {
      this.stop()
      channel.port2.close()
      throw workerError('protocol', 'initialize', { initialized: false })
    }
    // A failed page compile hands the download back to the worker, which reports the real error.
    void delivery?.then((compiled) => this.postModules(compiled))
  }

  private postModules(compiled: CompiledWorkerModules | undefined): void {
    if (this.disposed || this.failure) return
    const empty: WorkerModules = {
      type: 'modules',
      terminal: this.terminal,
      generation: this.generation,
    }
    try {
      this.port.postMessage(compiled ? { ...empty, ...compiled } : empty)
      return
    } catch {}
    // Modules the port cannot clone fall back to the worker's own download.
    try {
      this.port.postMessage(empty)
    } catch {
      this.fail(workerError('protocol', 'modules', { compiled: Boolean(compiled) }))
    }
  }

  static async create(options: WorkerExecutionOptions): Promise<WorkerTerminalExecution> {
    const execution = new WorkerTerminalExecution(options)
    try {
      await execution.wait(0, 'startup')
      return execution
    } catch (cause) {
      execution.stop()
      if (!(cause instanceof TerminalWorkerError)) throw cause
      const file = cause.internal.asset
      if (file !== WasmFile.native && file !== WasmFile.bridge) throw cause
      const source = file === WasmFile.native ? options.assets.wasm : options.assets.bridge
      const name = assetName(file, source)
      if (name === file) throw cause
      const why = cause.why.replace(file, () => name)
      throw new TerminalWorkerError({ ...cause, why }, cause)
    }
  }

  get appearance() {
    return this.confirmed().appearance
  }
  get grid() {
    return this.appearance.grid
  }
  get scrollbar() {
    return this.confirmed().scrollbar
  }
  get alternateScreen() {
    return this.confirmed().alternateScreen
  }
  get revision() {
    return this.confirmed().revision
  }
  get submittedFrame(): TerminalSubmittedSnapshot | undefined {
    return this.summary
  }
  get linkProjection(): LinkProjection | undefined {
    const summary = this.summary
    if (this.disposed || this.failure || !summary) return undefined
    if (this.state && this.state.revision > summary.nativeRevision) return undefined
    return { generation: this.generation, layout: summary.layout, revision: summary.nativeRevision }
  }

  registerLinkProvider(provider: LinkProvider<Event>) {
    return this.links.registerLinkProvider(provider)
  }

  /** Follows the worker's own selection, which can change while nothing is painted. */
  get hasSelection(): boolean {
    return this.hasSelectionValue
  }
  get selectionIdentity(): LocalTerminalExecution['selectionIdentity'] {
    const summary = this.summary
    if (!summary) return undefined
    return { generation: this.generation, layout: summary.layout, revision: summary.nativeRevision }
  }
  get submittedOutput(): boolean {
    return this.submittedOutputValue
  }
  /** The newest request sent to the worker. */
  get requestedControl(): number {
    return this.control
  }
  /** The newest request the last submitted frame includes. */
  get submittedControl(): number {
    return this.submittedControlValue
  }
  get backend() {
    return this.state?.backend
  }
  get failed() {
    return Boolean(this.failure)
  }
  get hasPendingRequest() {
    return this.pending.size > 0
  }
  private confirmed(): WorkerState {
    if (this.state) return this.state
    throw workerError('startup', 'state', { initialized: false })
  }

  private wait(id: number, operation: string): Promise<unknown> {
    if (operation === WorkerCommand.open) this.openStarted(id)
    // A worker that owes any terminal an `open` reply may be blocked creating that renderer, so
    // every request sent to it meanwhile, from any terminal it serves, gets the open hang guard.
    const timeout = openingTerminals.get(this.worker.worker)?.size
      ? workerOpenTimeout
      : workerOperationTimeout
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () =>
          this.fail(
            workerError('timeout', operation, { id, control: this.control, output: this.output }),
          ),
        timeout,
      )
      this.pending.set(id, { operation, resolve, reject, timer })
    })
  }

  request<K extends WorkerCommand>(
    command: K,
    args: Parameters<WorkerCommands[K]>,
    transfer: Transferable[] = [],
  ): Promise<ReturnType<WorkerCommands[K]>> {
    if (this.failure) return Promise.reject(this.failure)
    if (this.disposed && command !== WorkerCommand.dispose)
      return Promise.reject(workerError('disposed', command, { control: this.control }))
    const id = ++this.nextId
    const reply = this.wait(id, command)
    const request = {
      type: 'request',
      terminal: this.terminal,
      generation: this.generation,
      id,
      control: ++this.control,
      output: this.output,
      command,
      args,
    } as WorkerRequest
    if (writeOperations.has(command)) this.outputControls.add(request.control)
    try {
      this.port.postMessage(request, transfer)
    } catch {
      this.fail(workerError('protocol', command, { id, control: this.control }))
    }
    return reply as Promise<ReturnType<WorkerCommands[K]>>
  }

  private receive(message: WorkerMessage<WorkerFrameDelta>): void {
    if (message?.terminal !== this.terminal || message.generation !== this.generation) return
    if (message.type === workerSurfacePrepared) {
      const demand = this.preparations.get(message.id)
      if (!demand) return
      if (message.result === SurfacePreparation.ready && this.summary?.frame !== message.frame) {
        this.fail(workerError('protocol', WorkerCommand.prepareSurface, { frame: message.frame }))
        return
      }
      this.preparations.delete(message.id)
      demand.resolve(message.result)
      return
    }
    if (message.type === 'replaceCanvas') {
      this.replaceCanvas()
      return
    }
    if (message.type === 'fatal') {
      this.fail(new TerminalWorkerError(message.failure))
      return
    }
    if (message.type === 'frame') {
      this.receiveFrame(message)
      return
    }
    // FIFO delivery has already handled frames preceding this acknowledgement.
    let retained = false
    for (const control of this.outputControls) {
      if (control > message.control) break
      if (retained) this.outputControls.delete(control)
      retained = true
    }
    // An omitted appearance means the one already confirmed still applies.
    const appearance = message.state.appearance ?? this.state?.appearance
    if (!appearance) {
      this.fail(workerError('protocol', 'state', { control: message.control }))
      return
    }
    this.state = freezeWorkerValue({ ...message.state, appearance })
    if (message.type === 'event') {
      if (this.disposed) return
      if (message.event === 'search' && message.control < this.searchControl) return
      if (message.event === 'selection') this.hasSelectionValue = message.value.hasSelection
      // Subscribers get the frozen appearance the terminal itself reports, not another clone.
      const value =
        message.event === 'appearance'
          ? Object.freeze({ appearance: this.state.appearance })
          : message.value
      this.emitters.get(message.event)?.emit(value)
      return
    }
    const openReply = message.id === this.openRequest
    if (openReply) this.openSettled()
    const pending = this.pending.get(message.id)
    if (!pending) {
      // `dispose` stops waiting on `open`, but a failed open still tears this terminal down in the
      // worker, which then never answers the `dispose` queued behind it. That teardown is the
      // disposal, as it is when `dispose` follows a failed open, and its own failure is the
      // disposal's failure.
      if (openReply && message.failure && this.disposed)
        this.settleDispose(
          message.failure.operation === 'cleanup'
            ? new TerminalWorkerError(message.failure)
            : undefined,
        )
      return
    }
    clearTimeout(pending.timer)
    this.pending.delete(message.id)
    if (message.failure) {
      const failure = new TerminalWorkerError(message.failure)
      pending.reject(failure)
      if (pending.operation === WorkerCommand.open) this.fail(failure)
      return
    }
    // Discovery owns the cloned rows as it visits them and freezes logical lines before providers see them.
    const result =
      pending.operation === WorkerCommand.resolveLinkDiscovery
        ? message.result
        : freezeWorkerValue(message.result)
    pending.resolve(result)
    if (this.pooled && writeOperations.has(pending.operation)) this.postDrained(message.output)
  }

  // Sent on the request port, so it reaches the worker after every write posted before it; the
  // worker paints this terminal early only then, never between two writes it already holds, and
  // only if it parsed no producer output after the answered write.
  private postDrained(output: number): void {
    if (this.disposed || this.failure) return
    try {
      this.port.postMessage({
        type: 'drained',
        terminal: this.terminal,
        generation: this.generation,
        output,
      })
    } catch {}
  }

  private receiveFrame(message: WorkerFrameDelta): void {
    if (this.disposed) return
    const frame = this.decodedFrame
    const nextFrame = message.summary?.frame
    if (message.base !== frame || !Number.isSafeInteger(nextFrame) || nextFrame <= frame) {
      this.fail(workerError('protocol', 'frame.base', { base: message.base, frame, nextFrame }))
      return
    }
    let decoded: WorkerSubmission
    try {
      decoded = this.frameDecoder.decode(message)
    } catch (cause) {
      this.fail(
        workerError('protocol', 'frame.decode', {
          frame: nextFrame,
          reason: cause instanceof Error ? cause.message : undefined,
        }),
      )
      return
    }
    // Consume cancelled deltas to keep the wire base, but leave displayed state untouched.
    this.decodedFrame = nextFrame
    if (message.control < this.releasedAt) return
    if (message.base !== (this.summary?.frame ?? 0))
      decoded = {
        ...decoded,
        summary: Object.freeze({ ...decoded.summary, rowPatches: decoded.summary.rows }),
      }
    this.recordSubmittedOutput(decoded)
    if (this.state)
      this.state = freezeWorkerValue({
        ...this.state,
        alternateScreen: decoded.alternateScreen,
        mouseTracking: decoded.mouseTracking,
        renderHeld: decoded.snapshot.renderHeld ?? false,
      })
    this.styledFrame = undefined
    this.summary = decoded.summary
    this.projection = decoded.snapshot
    this.frameListener?.(decoded.snapshot)
  }

  private recordSubmittedOutput(message: WorkerSubmission): void {
    this.submittedOutputValue = false
    if (message.snapshot.renderHeld) return
    this.submittedOutputValue = message.output > this.submittedProducerOutput
    this.submittedProducerOutput = message.output
    this.submittedControlValue = message.control
    for (const control of this.outputControls) {
      if (control > message.control) break
      this.submittedOutputValue = true
      this.outputControls.delete(control)
    }
  }

  on<K extends TerminalSessionEventType>(type: K, listener: TerminalSessionListener<K>) {
    let emitter = this.emitters.get(type)
    if (!emitter) {
      emitter = new EventEmitter()
      this.emitters.set(type, emitter)
    }
    return emitter.subscribe(listener as (value: unknown) => unknown)
  }

  get renderHeld(): boolean {
    return this.state?.renderHeld ?? false
  }

  textFrame(): RendererTextFrameSnapshot | undefined {
    return this.projection
  }
  setFrameListener(listener: (snapshot: RendererTextFrameSnapshot) => void): void {
    this.frameListener = listener
  }

  open(elements: TerminalElements, layout: WorkerLayout): Promise<TerminalFittedFont> {
    this.elements = elements
    const canvas = elements.canvas.transferControlToOffscreen()
    return this.request(WorkerCommand.open, [canvas, layout], [canvas]).then(readOpeningFont)
  }
  private replaceCanvas(): void {
    if (this.disposed) return
    const elements = this.elements
    if (!elements?.replaceCanvas) {
      this.fail(workerError('capability', 'renderer.canvas', { replaceCanvas: false }))
      return
    }
    try {
      elements.signal.throwIfAborted()
      const canvas = elements.replaceCanvas().transferControlToOffscreen()
      const message: WorkerCanvasReplacement = {
        type: 'canvas',
        terminal: this.terminal,
        generation: this.generation,
        canvas,
      }
      // Canvas ownership replies bypass the native command queue awaiting this replacement.
      this.port.postMessage(message, [canvas])
    } catch (cause) {
      this.fail(
        workerError('capability', 'renderer.canvas', {
          causeType: cause instanceof Error ? cause.name : typeof cause,
        }),
      )
    }
  }

  releaseSurface(): Promise<SurfaceRelease> {
    this.cancelPreparations()
    this.releasedAt = this.control + 1
    return this.request(WorkerCommand.releaseSurface, [])
  }

  prepareSurface(layout: WorkerLayout, foreground: boolean): Promise<SurfacePreparation> {
    const id = this.nextId + 1
    const demand = Promise.withResolvers<SurfacePreparation>()
    this.preparations.set(id, demand)
    // Keep the normal timeout on command admission. A hidden document may wait indefinitely.
    void this.request(WorkerCommand.prepareSurface, [layout, foreground]).catch(
      (cause: unknown) => {
        this.preparations.delete(id)
        demand.reject(cause)
      },
    )
    return demand.promise
  }

  private cancelPreparations(): void {
    for (const demand of this.preparations.values()) demand.resolve(SurfacePreparation.cancelled)
    this.preparations.clear()
  }

  layout(layout: WorkerLayout): Promise<void> {
    return this.request(WorkerCommand.layout, [layout])
  }
  attachOutputPort(port: MessagePort): Promise<void> {
    return this.request(WorkerCommand.attachOutput, [port], [port])
  }
  fenceOutput(sequence: number): Promise<void> {
    if (!Number.isSafeInteger(sequence) || sequence < this.output)
      return Promise.reject(
        workerError('protocol', 'fence', { expected: sequence, output: this.output }),
      )
    this.output = sequence
    return this.request(WorkerCommand.fence, [])
  }

  geometry() {
    return this.request(WorkerCommand.geometry, [])
  }
  measure(...args: Parameters<WorkerCommands['measure']>) {
    return this.request(WorkerCommand.measure, args)
  }
  measureTexts(...args: Parameters<WorkerCommands['measureTexts']>) {
    return this.request(WorkerCommand.measureTexts, args)
  }
  writeAndReadGeometry(...args: Parameters<WorkerCommands['writeAndReadGeometry']>) {
    return this.request(WorkerCommand.writeAndReadGeometry, args)
  }
  write(data: Parameters<WorkerCommands['write']>[0]) {
    if (!(data instanceof Uint8Array)) return this.request(WorkerCommand.write, [data])
    // Cloning a view copies its whole backing buffer twice; copy the bytes once and transfer.
    // A subclass's slice() may return a view of the caller's buffer, so construct the copy.
    return this.writeOwned(new Uint8Array(data))
  }
  writeOwned(data: Uint8Array) {
    return this.request(WorkerCommand.write, [data], [data.buffer as ArrayBuffer])
  }
  writeln(...args: Parameters<WorkerCommands['writeln']>) {
    return this.request(WorkerCommand.writeln, args)
  }
  sendInput(...args: Parameters<WorkerCommands['sendInput']>) {
    return this.request(WorkerCommand.sendInput, args)
  }
  paste(...args: Parameters<WorkerCommands['paste']>) {
    return this.request(WorkerCommand.paste, args)
  }
  key(...args: Parameters<WorkerCommands['key']>) {
    return this.request(WorkerCommand.key, args)
  }
  clear() {
    return this.request(WorkerCommand.clear, [])
  }
  refresh(...args: Parameters<WorkerCommands['refresh']>) {
    return this.request(WorkerCommand.refresh, args)
  }
  clearTextureAtlas() {
    return this.request(WorkerCommand.clearTextureAtlas, [])
  }
  inactiveCursor(...args: Parameters<WorkerCommands['inactiveCursor']>) {
    return this.request(WorkerCommand.inactiveCursor, args)
  }
  visible(...args: Parameters<WorkerCommands['visible']>) {
    return this.request(WorkerCommand.visible, args)
  }
  reducedMotion(...args: Parameters<WorkerCommands['reducedMotion']>) {
    return this.request(WorkerCommand.reducedMotion, args)
  }
  reset() {
    return this.request(WorkerCommand.reset, [])
  }
  lineCount() {
    return this.request(WorkerCommand.lineCount, [])
  }
  readLines(...args: Parameters<WorkerCommands['readLines']>) {
    return this.request(WorkerCommand.readLines, args)
  }
  readLogicalLine(...args: Parameters<WorkerCommands['readLogicalLine']>) {
    return this.request(WorkerCommand.readLogicalLine, args)
  }
  getWorkingDirectory() {
    return this.request(WorkerCommand.getWorkingDirectory, [])
  }
  search(query: string) {
    this.searchControl = this.control + 1
    return this.request(WorkerCommand.search, [query])
  }
  searchNext() {
    return this.request(WorkerCommand.searchNext, [])
  }
  searchPrevious() {
    return this.request(WorkerCommand.searchPrevious, [])
  }
  clearSearch() {
    this.searchControl = this.control + 1
    return this.request(WorkerCommand.clearSearch, [])
  }
  scrollToTop() {
    return this.request(WorkerCommand.scrollToTop, [])
  }
  scrollToBottom() {
    return this.request(WorkerCommand.scrollToBottom, [])
  }
  scrollBy(...args: Parameters<WorkerCommands['scrollBy']>) {
    return this.request(WorkerCommand.scrollBy, args)
  }
  scrollByPrompt(...args: Parameters<WorkerCommands['scrollByPrompt']>) {
    return this.request(WorkerCommand.scrollByPrompt, args)
  }
  scrollToRow(...args: Parameters<WorkerCommands['scrollToRow']>) {
    return this.request(WorkerCommand.scrollToRow, args)
  }
  getSelection(...args: Parameters<WorkerCommands['getSelection']>) {
    return this.request(WorkerCommand.getSelection, args)
  }
  selectionCoordinates() {
    return this.request(WorkerCommand.selectionCoordinates, [])
  }
  clearSelection() {
    return this.request(WorkerCommand.clearSelection, [])
  }
  selectAll() {
    return this.request(WorkerCommand.selectAll, [])
  }
  selectRange(...args: Parameters<WorkerCommands['selectRange']>) {
    return this.request(WorkerCommand.selectRange, args)
  }
  selectLines(...args: Parameters<WorkerCommands['selectLines']>) {
    return this.request(WorkerCommand.selectLines, args)
  }
  setAppearance(...args: Parameters<WorkerCommands['setAppearance']>) {
    return this.request(WorkerCommand.setAppearance, args)
  }
  async frameSnapshot() {
    const snapshot = await this.request(WorkerCommand.frameSnapshot, [])
    // A cancelled capture may still be the worker's most recent native snapshot.
    if (this.decodedFrame !== this.summary?.frame) return this.styledFrame
    this.styledFrame = snapshot
    return snapshot
  }
  async captureViewport(...args: Parameters<WorkerCommands['captureViewport']>) {
    const viewport = await this.request(WorkerCommand.captureViewport, args)
    if (this.decodedFrame === this.summary?.frame) return viewport
    return undefined
  }

  selectionSnapshot(...args: Parameters<WorkerCommands['selectionSnapshot']>) {
    return this.request(WorkerCommand.selectionSnapshot, args)
  }

  readonly selectionGesture = {
    selectionAdjust: (...args: Parameters<WorkerCommands['selectionAdjust']>) =>
      this.request(WorkerCommand.selectionAdjust, args),
    resetSelectionGesture: () => this.request(WorkerCommand.resetSelectionGesture, []),
    selectionPress: (...args: Parameters<WorkerCommands['selectionPress']>) =>
      this.request(WorkerCommand.selectionPress, args),
    selectionDrag: (...args: Parameters<WorkerCommands['selectionDrag']>) =>
      this.request(WorkerCommand.selectionDrag, args),
    selectionAutoscrollTick: (...args: Parameters<WorkerCommands['selectionAutoscrollTick']>) =>
      this.request(WorkerCommand.selectionAutoscrollTick, args),
    selectionRelease: (...args: Parameters<WorkerCommands['selectionRelease']>) =>
      this.request(WorkerCommand.selectionRelease, args),
  }
  readonly pointer = {
    mouse: (input: Parameters<WorkerCommands['mouse']>[0]) =>
      this.request(WorkerCommand.mouse, [input, this.selectionIdentity]),
    mouseTracking: () => this.confirmed().mouseTracking,
    resetMouseTracking: () => this.request(WorkerCommand.resetMouseTracking, []),
    scrollWheel: (delta: number) => this.request(WorkerCommand.scrollWheel, [delta]),
  }

  readonly focus = {
    setFocused: (focused: boolean) =>
      this.observe(this.request(WorkerCommand.focused, [focused]), 'focus'),
  }
  readonly scroll = {
    scrollBy: (delta: number) => this.observe(this.scrollBy(delta), 'scroll'),
    scrollToRow: (row: number) => this.observe(this.scrollToRow(row), 'scroll'),
    scrollToTop: () => this.observe(this.scrollToTop(), 'scroll'),
    scrollToBottom: () => this.observe(this.scrollToBottom(), 'scroll'),
  }

  private observe(promise: Promise<unknown>, operation: string): void {
    void promise.catch((cause: unknown) => this.emitters.get('error')?.emit({ cause, operation }))
  }
  dispose(): Promise<void> {
    if (this.disposePromise) return this.disposePromise
    this.disposed = true
    this.cancelPreparations()
    this.links.dispose()
    this.rejectPending(workerError('disposed', 'dispose', { control: this.control }))
    this.disposePromise = this.failure
      ? Promise.resolve()
      : this.request(WorkerCommand.dispose, []).finally(() => this.stop())
    return this.disposePromise
  }
  private settleDispose(failure?: TerminalWorkerError): void {
    // Requests other than `dispose` are rejected once disposal starts, so only it can be pending.
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      if (failure) pending.reject(failure)
      else pending.resolve(undefined)
    }
    this.pending.clear()
  }
  private rejectPending(cause: unknown): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(cause)
    }
    this.pending.clear()
  }
  private fail(cause: TerminalWorkerError): void {
    if (this.failure) return
    this.failure = cause
    for (const demand of this.preparations.values()) demand.reject(cause)
    this.preparations.clear()
    // Error listeners may call sibling terminals on this worker; this open no longer holds it.
    this.openSettled()
    this.rejectPending(cause)
    this.emitters.get('error')?.emit({ cause, operation: cause.operation })
    this.stop()
  }
  private openStarted(id: number): void {
    this.openRequest = id
    const opening = openingTerminals.get(this.worker.worker) ?? new Set()
    opening.add(this)
    openingTerminals.set(this.worker.worker, opening)
  }
  private openSettled(): void {
    this.openRequest = undefined
    openingTerminals.get(this.worker.worker)?.delete(this)
  }
  private stop(): void {
    this.openSettled()
    this.links.dispose()
    // A pooled worker outlives this terminal, so it must tear the terminal down itself.
    this.worker.cancel(this.terminal, this.generation)
    this.worker.release()
    this.port.close()
    for (const emitter of this.emitters.values()) emitter.dispose()
    this.frameListener = undefined
    this.elements = undefined
    this.outputControls.clear()
    this.frameDecoder.reset()
    this.styledFrame = undefined
    this.summary = undefined
    this.projection = undefined
  }
}
