import type { SurfacePreparation, SurfaceRelease } from '../render/shared/surface.js'
import type { LocalTerminalExecution } from '../dom/execution-local.js'
import type { TerminalElementPadding } from '../dom/elements.js'
import type { TerminalSubmittedSnapshot } from '../dom/submitted-frame.js'
import type { RendererTextFrameSnapshot } from '../render/shared/types.js'
import type { InactiveCursorStyle } from '../render/shared/cursor.js'
import type {
  TerminalAppearance,
  TerminalAppearanceOptions,
  TerminalFittedFont,
  TerminalSessionEventMap,
} from '../term/types.js'
import type { WorkerFailure } from '../transport/worker-errors.js'

/** How long the page waits for a worker reply before treating the worker as hung. */
export const workerOperationTimeout = 15_000
export const workerSurfacePrepared = 'prepared'
/**
 * The same hang guard for every request sent to a worker that still owes some terminal an `open`
 * reply. Opening creates the renderer's WebGL context, and in Firefox 124 to 161, 153 ESR included,
 * `getContext('webgl2')` can block for 10 s or 20 s after another worker canvas closed. The worker
 * thread can't reply to any terminal it serves until that call returns.
 */
export const workerOpenTimeout = 60_000

export const WorkerBackend = { auto: 'auto', webgpu: 'webgpu', webgl: 'webgl' } as const
export type WorkerBackend = (typeof WorkerBackend)[keyof typeof WorkerBackend]
export interface WorkerFontFace {
  readonly family: string
  readonly source: { readonly url: string } | { readonly bytes: Uint8Array }
  readonly descriptors?: Readonly<FontFaceDescriptors>
}
export interface WorkerAssets {
  readonly wasm: string
  readonly bridge: string
}
export interface WorkerLayout {
  readonly identity: number
  readonly width: number
  readonly height: number
  readonly pixelRatio: number
  readonly padding: TerminalElementPadding
  readonly scrollbarWidth: number
  readonly autoFit: boolean
  /** Measured before the page finished opening, so cells given at creation still apply. */
  readonly opening: boolean
}
interface WorkerIdentity {
  readonly terminal: string
  readonly generation: number
}
interface WorkerWatermarks extends WorkerIdentity {
  readonly control: number
  readonly output: number
}
export interface WorkerState {
  readonly renderHeld: boolean
  readonly appearance: TerminalAppearance
  readonly scrollbar: LocalTerminalExecution['scrollbar']
  readonly revision: number
  readonly alternateScreen: boolean
  readonly mouseTracking: boolean
  readonly backend?: 'webgpu' | 'webgl2'
}
/** Wire state: the appearance travels only when its identity changed since the last message. */
type WorkerStateUpdate = Omit<WorkerState, 'appearance'> & {
  readonly appearance?: TerminalAppearance
}
export interface WorkerSubmission extends WorkerWatermarks {
  readonly type: 'frame'
  readonly alternateScreen: boolean
  readonly mouseTracking: boolean
  readonly base: number
  readonly summary: TerminalSubmittedSnapshot
  readonly snapshot: RendererTextFrameSnapshot
}

export interface WorkerFrameDelta extends Omit<WorkerSubmission, 'snapshot' | 'summary'> {
  readonly snapshot: Omit<RendererTextFrameSnapshot, 'rows'>
  // Font and theme travel only when their identity changed since the previous frame.
  readonly summary: Omit<TerminalSubmittedSnapshot, 'rows' | 'rowPatches' | 'font' | 'theme'> &
    Partial<Pick<TerminalSubmittedSnapshot, 'font' | 'theme'>>
  readonly order: readonly number[]
  readonly patches: readonly number[]
  readonly buffer: ArrayBuffer
}

type SessionCommands = LocalTerminalExecution['commands']
type WorkerSessionInput = {
  [Command in 'sendInput' | 'paste' | 'key']: (
    input: Parameters<SessionCommands[Command]>[0],
  ) => ReturnType<SessionCommands[Command]>
}
type NativeCommands = Pick<
  SessionCommands,
  | 'lineCount'
  | 'readLines'
  | 'readLogicalLine'
  | 'getWorkingDirectory'
  | 'geometry'
  | 'measure'
  | 'measureTexts'
  | 'writeAndReadGeometry'
  | 'write'
  | 'writeln'
  | 'clear'
  | 'reset'
  | 'search'
  | 'searchNext'
  | 'searchPrevious'
  | 'clearSearch'
  | 'scrollToTop'
  | 'scrollToBottom'
  | 'scrollBy'
  | 'scrollByPrompt'
  | 'scrollToRow'
  | 'getSelection'
  | 'selectionCoordinates'
  | 'clearSelection'
  | 'selectAll'
  | 'selectRange'
  | 'selectLines'
  | 'setAppearance'
> &
  Pick<
    LocalTerminalExecution,
    | 'selectionSnapshot'
    | 'mouse'
    | 'frameSnapshot'
    | 'resolveLinkSnapshot'
    | 'resolveLinkDiscovery'
    | 'captureViewport'
  > &
  LocalTerminalExecution['selectionGesture'] &
  WorkerSessionInput

export interface WorkerCommands extends NativeCommands {
  scrollWheel(delta: number): ReturnType<LocalTerminalExecution['pointer']['scrollWheel']>
  resetMouseTracking(): void
  open(canvas: OffscreenCanvas, layout: WorkerLayout): TerminalFittedFont
  layout(layout: WorkerLayout): void
  focused(focused: boolean): void
  visible(visible: boolean, foreground: boolean): void
  releaseSurface(): SurfaceRelease
  prepareSurface(layout: WorkerLayout, foreground: boolean): void
  reducedMotion(reduced: boolean): void
  inactiveCursor(style: InactiveCursorStyle | undefined): boolean
  refresh(start: number, end: number): void
  clearTextureAtlas(): void
  attachOutput(port: MessagePort): void
  fence(): void
  dispose(): void
}
export type WorkerCommand = keyof WorkerCommands
export type WorkerRequest = {
  [K in WorkerCommand]: WorkerWatermarks & {
    readonly type: 'request'
    readonly id: number
    readonly command: K
    readonly args: Parameters<WorkerCommands[K]>
  }
}[WorkerCommand]
interface WorkerReply extends WorkerWatermarks {
  readonly type: 'reply'
  readonly id: number
  readonly state: WorkerStateUpdate
  readonly result?: unknown
  readonly failure?: WorkerFailure
}
type WorkerEventName = Exclude<keyof TerminalSessionEventMap, 'renderRequest'>
// An appearance event carries no payload: the host emits the appearance its state confirmed.
type WorkerEvent = {
  [K in WorkerEventName]: WorkerWatermarks & {
    readonly type: 'event'
    readonly event: K
    readonly value: K extends 'appearance' ? undefined : TerminalSessionEventMap[K]
    readonly state: WorkerStateUpdate
  }
}[WorkerEventName]
export interface WorkerCanvasReplacement extends WorkerIdentity {
  readonly type: 'canvas'
  readonly canvas: OffscreenCanvas
}
/** Wasm the page compiled while the worker script downloaded; absent modules mean fetch `assets`. */
export interface WorkerModules extends WorkerIdentity {
  readonly type: 'modules'
  readonly wasm?: WebAssembly.Module
  readonly bridge?: WebAssembly.Module
}

export type WorkerMessage<Frame extends WorkerSubmission | WorkerFrameDelta = WorkerSubmission> =
  | WorkerReply
  | WorkerEvent
  | Frame
  | (WorkerWatermarks & { readonly type: 'replaceCanvas' })
  | (WorkerWatermarks & {
      readonly type: typeof workerSurfacePrepared
      readonly id: number
      readonly frame: number
      readonly result: SurfacePreparation
    })
  | (WorkerWatermarks & {
      readonly type: 'fatal'
      readonly failure: WorkerFailure
    })
export interface WorkerInitialize extends WorkerIdentity {
  readonly type: 'initialize'
  readonly port: MessagePort
  readonly assets: WorkerAssets
  /** The page posts a `WorkerModules` message on `port` before the worker may load wasm. */
  readonly modules?: true
  readonly faces: readonly WorkerFontFace[]
  readonly appearance?: TerminalAppearanceOptions
  readonly backend: WorkerBackend
  /** The page owns a pooled worker's lifetime; a dedicated worker closes itself on stop. */
  readonly pooled?: boolean
  readonly bidi?: boolean
  readonly textBlink?: boolean
  readonly ligatures?: boolean | { readonly font: string | ArrayBuffer | ArrayBufferView }
}

/** The page stopped talking to a pooled terminal; the worker tears it down. */
export interface WorkerCancel extends WorkerIdentity {
  readonly type: 'cancel'
}
/** Every write the page posted before this one has been answered on the same port. */
export interface WorkerDrained extends WorkerIdentity {
  readonly type: 'drained'
  /** Producer output the answered write's reply covered; anything newer paints at vsync. */
  readonly output: number
}

/** A producer transfers only buffers it owns. Its sequence starts at one per attached port. */
export interface TerminalOutputMessage extends WorkerIdentity {
  readonly type: 'output'
  readonly sequence: number
  readonly data: Uint8Array
}
export interface TerminalOutputReady extends WorkerIdentity {
  readonly type: 'ready'
}
export interface TerminalOutputAck extends WorkerIdentity {
  readonly type: 'output-ack'
  readonly sequence: number
}

/** Every command the worker accepts, keyed by its own name. */
export const WorkerCommand = {
  geometry: 'geometry',
  measure: 'measure',
  measureTexts: 'measureTexts',
  writeAndReadGeometry: 'writeAndReadGeometry',
  write: 'write',
  writeln: 'writeln',
  sendInput: 'sendInput',
  paste: 'paste',
  key: 'key',
  clear: 'clear',
  reset: 'reset',
  lineCount: 'lineCount',
  readLines: 'readLines',
  readLogicalLine: 'readLogicalLine',
  getWorkingDirectory: 'getWorkingDirectory',
  search: 'search',
  searchNext: 'searchNext',
  searchPrevious: 'searchPrevious',
  clearSearch: 'clearSearch',
  scrollToTop: 'scrollToTop',
  scrollToBottom: 'scrollToBottom',
  scrollBy: 'scrollBy',
  scrollByPrompt: 'scrollByPrompt',
  scrollWheel: 'scrollWheel',
  scrollToRow: 'scrollToRow',
  getSelection: 'getSelection',
  selectionCoordinates: 'selectionCoordinates',
  selectionSnapshot: 'selectionSnapshot',
  selectionAdjust: 'selectionAdjust',
  selectionPress: 'selectionPress',
  selectionDrag: 'selectionDrag',
  selectionAutoscrollTick: 'selectionAutoscrollTick',
  selectionRelease: 'selectionRelease',
  resetSelectionGesture: 'resetSelectionGesture',
  mouse: 'mouse',
  resetMouseTracking: 'resetMouseTracking',
  clearSelection: 'clearSelection',
  selectAll: 'selectAll',
  selectRange: 'selectRange',
  selectLines: 'selectLines',
  frameSnapshot: 'frameSnapshot',
  resolveLinkSnapshot: 'resolveLinkSnapshot',
  resolveLinkDiscovery: 'resolveLinkDiscovery',
  captureViewport: 'captureViewport',
  setAppearance: 'setAppearance',
  open: 'open',
  layout: 'layout',
  focused: 'focused',
  visible: 'visible',
  releaseSurface: 'releaseSurface',
  prepareSurface: 'prepareSurface',
  reducedMotion: 'reducedMotion',
  inactiveCursor: 'inactiveCursor',
  refresh: 'refresh',
  clearTextureAtlas: 'clearTextureAtlas',
  attachOutput: 'attachOutput',
  fence: 'fence',
  dispose: 'dispose',
} as const satisfies { readonly [K in keyof WorkerCommands]: K }

export const workerCommandNames: ReadonlySet<string> = new Set(Object.values(WorkerCommand))
