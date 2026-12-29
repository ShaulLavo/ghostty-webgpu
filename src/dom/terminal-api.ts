import type { SurfacePreparation, SurfaceRelease } from '../render/shared/surface.js'
import type { Extension, ExtensionHandle, TerminalInputHandler } from '../extensions/types.js'
import type { SelectionCoordinates, SelectionPoint } from '../core/selection.js'
import type {
  ReadLinesOptions,
  TerminalGeometry,
  TerminalTextMeasurement,
  TerminalLine,
  TerminalLogicalLine,
  TerminalSelectionFormatOptions,
  TerminalWorkingDirectory,
} from '../core/types.js'
import type { InactiveCursorStyle } from '../render/shared/cursor.js'
import type { RendererFrameSnapshot } from '../render/shared/types.js'
import type { LinkProvider, LinkProviderRegistration } from '../term/links.js'
import type {
  TerminalAppearance,
  TerminalAppearanceOptions,
  TerminalColorScheme,
  TerminalCursorSettings,
  TerminalFontSettings,
  TerminalInputData,
  TerminalInputResult,
  TerminalKeyInput,
  TerminalMutationResult,
  TerminalTheme,
} from '../term/types.js'
import type { TerminalSubmittedFrame, TerminalSubmittedText } from './submitted-frame.js'
import type { TerminalBatchedWriteOptions } from './write-queue.js'
import type {
  GhosttyWebGpuTerminalDiagnostics,
  GhosttyWebGpuTerminalEventType,
  GhosttyWebGpuTerminalLifecycle,
  GhosttyWebGpuTerminalListener,
  GhosttyWebGpuTerminalSubscription,
  TerminalInputModes,
  TerminalInputConnection,
  TerminalGeneratedInput,
} from './types.js'

/** Native authority is synchronous locally and acknowledged asynchronously by a worker. */
export type TerminalResult<Mode extends 'sync' | 'async', Value> = Mode extends 'async'
  ? Promise<Value>
  : Value

export type SurfaceResult<Mode extends 'sync' | 'async'> = Mode extends 'async'
  ? Promise<SurfacePreparation>
  : SurfacePreparation | Promise<SurfacePreparation>

/** Host operations keep their return convention across execution actors. */
export interface TerminalApi<Mode extends 'sync' | 'async' = 'sync' | 'async'> {
  readonly inputModes: TerminalInputModes
  readonly appearance: TerminalAppearance
  readonly canvas: HTMLCanvasElement | undefined
  readonly diagnostics: GhosttyWebGpuTerminalDiagnostics
  readonly element: HTMLDivElement | undefined
  readonly hasPendingFrame: boolean
  readonly hasPendingLinkResolution: boolean
  readonly hasPendingTimer: boolean
  readonly lifecycle: GhosttyWebGpuTerminalLifecycle
  readonly pendingWriteBytes: number
  readonly submittedFrame: TerminalSubmittedFrame | undefined
  readonly textarea: HTMLTextAreaElement | undefined

  /** Send input from an extension or input owner without offering it back to input handlers. */
  sendGeneratedInput(input: TerminalGeneratedInput): TerminalResult<Mode, TerminalInputResult>
  open(parent: HTMLElement): Promise<void>
  /** Pause painting and retire the owned backing, or report that the renderer stayed live. */
  releaseSurface(): TerminalResult<Mode, SurfaceRelease>
  /** Submit and publish a current image before revealing a covered terminal. */
  prepareSurface(): SurfaceResult<Mode>
  connectInput(handler: TerminalInputHandler): TerminalResult<Mode, TerminalInputConnection>
  use<Api = void>(extension: Extension<Api>): TerminalResult<Mode, ExtensionHandle<Api>>
  on<Type extends GhosttyWebGpuTerminalEventType>(
    type: Type,
    listener: GhosttyWebGpuTerminalListener<Type>,
  ): GhosttyWebGpuTerminalSubscription
  onData(listener: GhosttyWebGpuTerminalListener<'data'>): GhosttyWebGpuTerminalSubscription
  onResize(listener: GhosttyWebGpuTerminalListener<'resize'>): GhosttyWebGpuTerminalSubscription
  onFrame(listener: GhosttyWebGpuTerminalListener<'frame'>): GhosttyWebGpuTerminalSubscription
  focus(): void
  blur(): void
  focusNextLink(): Promise<boolean>
  registerLinkProvider(provider: LinkProvider<Event>): LinkProviderRegistration
  setAccessibilityEnabled(enabled: boolean): boolean
  /** Set the terminal input's accessible name before or after opening. */
  setAccessibleLabel(label: string): void
  onText(listener: (text: TerminalSubmittedText) => void): GhosttyWebGpuTerminalSubscription
  visibleLines(): readonly string[]

  geometry(): TerminalResult<Mode, TerminalGeometry>
  measure(text: string): TerminalResult<Mode, number>
  measureTexts(texts: readonly string[]): TerminalResult<Mode, TerminalTextMeasurement>
  writeAndReadGeometry(data: TerminalInputData): TerminalResult<Mode, TerminalGeometry>
  frameSnapshot(): TerminalResult<Mode, RendererFrameSnapshot | undefined>
  captureViewport(): TerminalResult<Mode, string | undefined>
  lineCount(): TerminalResult<Mode, number>
  readLines(
    start: number,
    end: number,
    options?: ReadLinesOptions,
  ): TerminalResult<Mode, readonly TerminalLine[]>
  /** Reads the logical line containing a physical buffer row, including scrollback. */
  readLogicalLine(row: number): TerminalResult<Mode, TerminalLogicalLine | undefined>
  /** Last working-directory report from the terminal stream, if known. */
  getWorkingDirectory(): TerminalResult<Mode, TerminalWorkingDirectory | undefined>
  write(data: TerminalInputData): TerminalResult<Mode, TerminalMutationResult>
  writeBatched(
    data: TerminalInputData,
    options?: TerminalBatchedWriteOptions,
  ): Promise<TerminalMutationResult>
  writeln(data: TerminalInputData): TerminalResult<Mode, TerminalMutationResult>
  /** Send text or bytes directly without applying paste formatting. */
  sendInput(data: TerminalInputData): TerminalResult<Mode, TerminalInputResult>
  /** Send paste input using the terminal's current bracketed paste mode. */
  paste(data: TerminalInputData): TerminalResult<Mode, TerminalInputResult>
  /** Encode a physical key in the current native keyboard mode. */
  key(input: TerminalKeyInput): TerminalResult<Mode, TerminalInputResult>
  /**
   * Clear the active screen, its scrollback and the selection and home the cursor, keeping modes,
   * title and colors. An unfinished UTF-8 character completes after the clear. An unfinished escape
   * sequence makes the clear wait for the byte that ends it, for at most 64 KiB of output; past
   * that, the clear is cancelled with an `error` event and the stream is left untouched.
   */
  clear(): TerminalResult<Mode, TerminalMutationResult>
  reset(): TerminalResult<Mode, TerminalMutationResult>
  refresh(startRow: number, endRow: number): TerminalResult<Mode, void>
  clearTextureAtlas(): TerminalResult<Mode, void>
  search(query: string): TerminalResult<Mode, void>
  searchNext(): TerminalResult<Mode, void>
  searchPrevious(): TerminalResult<Mode, void>
  clearSearch(): TerminalResult<Mode, void>
  scrollToTop(): TerminalResult<Mode, TerminalMutationResult>
  scrollToBottom(): TerminalResult<Mode, TerminalMutationResult>
  scrollBy(delta: number): TerminalResult<Mode, TerminalMutationResult>
  /**
   * Scroll by whole prompts, backwards when `delta` is negative. The shell has to mark its prompts
   * with OSC 133; without marks, nothing moves.
   */
  scrollByPrompt(delta: number): TerminalResult<Mode, TerminalMutationResult>
  scrollToRow(row: number): TerminalResult<Mode, TerminalMutationResult>
  getSelection(options?: TerminalSelectionFormatOptions): TerminalResult<Mode, string | undefined>
  selectionCoordinates(): TerminalResult<Mode, Readonly<SelectionCoordinates> | undefined>
  clearSelection(): TerminalResult<Mode, boolean>
  selectAll(): TerminalResult<Mode, boolean>
  selectRange(start: SelectionPoint, end: SelectionPoint): TerminalResult<Mode, boolean>
  selectLines(startRow: number, endRow: number): TerminalResult<Mode, boolean>
  setColorScheme(colorScheme: TerminalColorScheme): TerminalResult<Mode, TerminalMutationResult>
  setCursor(cursor: Partial<TerminalCursorSettings>): TerminalResult<Mode, TerminalMutationResult>
  setCursorInactiveStyle(style: InactiveCursorStyle | undefined): TerminalResult<Mode, boolean>
  setFont(font: Partial<TerminalFontSettings>): TerminalResult<Mode, TerminalMutationResult>
  setTheme(theme: TerminalTheme): TerminalResult<Mode, TerminalMutationResult>
  setAppearance(options: TerminalAppearanceOptions): TerminalResult<Mode, TerminalMutationResult>
  dispose(): TerminalResult<Mode, void>
}
