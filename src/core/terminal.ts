import {
  GhosttyResult,
  PointTag,
  ScrollViewportTag,
  TerminalCursorStyle as NativeTerminalCursorStyle,
  TerminalData,
  TerminalMode,
  TerminalBoundary,
  TerminalOption,
  TerminalScreen,
} from './abi.js'
import type { AbiLayout, AbiLayouts, BridgeFunctions, GhosttyWasmExports } from './abi.js'
import type { CallbackBridge } from './bridge.js'
import {
  assertGhosttyResult,
  createGhosttyError,
  reentrantSnapshotError,
  reentrantWriteError,
  SerializeStateDeferredError,
} from './error.js'
import { readTerminalLines, readTerminalLogicalLine } from './grid-text.js'
import { fieldOffset, requireLayout, type WasmMemory } from './memory.js'
import { readNativeBuffer } from './native-buffer.js'
import { readSelectionText } from './native-text.js'
import type { GhosttyRuntime } from './runtime.js'
import {
  continuationLimitBytes,
  decodeTerminalState,
  encodeTerminalState,
  pendingCustomOsc,
  readContinuation,
  scalarContinuationBytes,
  type StateHeader,
  trackContinuation,
} from './terminal-state.js'
import {
  readWorkingDirectory,
  WorkingDirectoryHistory,
  type WorkingDirectoryLookup,
} from './working-directory.js'
import type {
  ReadLinesOptions,
  RgbColor,
  TerminalColors,
  TerminalLine,
  TerminalLogicalLine,
  CustomOscObservation,
  TerminalCursor,
  TerminalEffects,
  TerminalOptions,
  TerminalPoint,
  TerminalScrollbar,
  TerminalSelectionFormatOptions,
  TerminalSize,
  TerminalWorkingDirectory,
} from './types.js'
import { TerminalCursorStyle } from './types.js'

const decoder = new TextDecoder()
const encoder = new TextEncoder()
const paletteLength = 256
const uint16Max = 0xffff
const uint32Max = 0xffffffff
const int32Min = -0x80000000
const int32Max = 0x7fffffff
const visualClearSequence = '\x1b[22J\x1b[3J\x1b[H'
const nul = Uint8Array.of(0)
const emptyBytes = new Uint8Array()

function utf8ScalarLength(lead: number): number {
  if (lead >= 0xc2 && lead <= 0xdf) return 2
  if (lead >= 0xe0 && lead <= 0xef) return 3
  if (lead >= 0xf0 && lead <= 0xf4) return 4
  return 0
}

/** Escape-sequence continuations start with ESC or a complete UTF-8-encoded C1 control. */
function isUnfinishedScalar(bytes: Uint8Array): boolean {
  return bytes.length > 0 && bytes.length < utf8ScalarLength(bytes[0]!)
}

const defaultSize: TerminalSize = {
  cellHeight: 16,
  cellWidth: 8,
  columns: 80,
  rows: 24,
}

function definedGeometry(options: TerminalOptions): Partial<TerminalSize> {
  const { cellHeight, cellWidth, columns, rows } = options
  return Object.fromEntries(
    Object.entries({ cellHeight, cellWidth, columns, rows }).filter(
      ([, value]) => value !== undefined,
    ),
  )
}

function namesGeometry(options: TerminalOptions): boolean {
  return Object.keys(definedGeometry(options)).length > 0
}

function sameSize(first: TerminalSize, second: TerminalSize): boolean {
  return (
    first.columns === second.columns &&
    first.rows === second.rows &&
    first.cellWidth === second.cellWidth &&
    first.cellHeight === second.cellHeight
  )
}

function validateDimension(name: string, value: number, maximum: number): number {
  if (Number.isInteger(value) && value > 0 && value <= maximum) return value
  throw createGhosttyError('terminal.new', `${name} must be an integer between 1 and ${maximum}`)
}

function validateUnsigned(name: string, value: number, maximum: number, operation: string): number {
  if (Number.isSafeInteger(value) && value >= 0 && value <= maximum) return value
  throw createGhosttyError(operation, `${name} must be a safe integer between 0 and ${maximum}`)
}

export function normalizeScrollbackLimit(
  limit: number | undefined,
  operation: string,
): number | undefined {
  if (limit === undefined) return undefined
  const value = validateUnsigned('limit', limit, uint32Max, operation)
  return value === uint32Max ? undefined : value
}

function validateDelta(value: number): number {
  if (Number.isInteger(value) && value >= int32Min && value <= int32Max) return value
  throw createGhosttyError(
    'ghostty_terminal_scroll_viewport',
    `delta must be an integer between ${int32Min} and ${int32Max}`,
  )
}

function validateColorChannel(name: string, value: number): number {
  if (Number.isInteger(value) && value >= 0 && value <= 0xff) return value
  throw createGhosttyError(
    'ghostty_terminal_set(COLOR)',
    `${name} must be an integer from 0 to 255`,
  )
}

function validateColor(color: RgbColor): RgbColor {
  return {
    b: validateColorChannel('b', color.b),
    g: validateColorChannel('g', color.g),
    r: validateColorChannel('r', color.r),
  }
}

export function normalizeTerminalSize(options: TerminalOptions): TerminalSize {
  return {
    cellHeight: validateDimension(
      'cellHeight',
      options.cellHeight ?? defaultSize.cellHeight,
      uint32Max,
    ),
    cellWidth: validateDimension(
      'cellWidth',
      options.cellWidth ?? defaultSize.cellWidth,
      uint32Max,
    ),
    columns: validateDimension('columns', options.columns ?? defaultSize.columns, uint16Max),
    rows: validateDimension('rows', options.rows ?? defaultSize.rows, uint16Max),
  }
}

// Hot getters and scrolling resolve their ABI offsets once per terminal.
interface ScrollbarAbi {
  length: number
  offset: number
  size: number
  total: number
}

interface ScrollViewportAbi {
  delta: number
  deltaPrompt: number
  row: number
  size: number
  tag: number
}

interface ModeAbi {
  mode: number
  size: number
  value: number
}

function scrollbarAbi(layouts: AbiLayouts): ScrollbarAbi {
  const layout = requireLayout(layouts, 'GhosttyTerminalScrollbar')
  return {
    length: fieldOffset(layout, 'len'),
    offset: fieldOffset(layout, 'offset'),
    size: layout.size,
    total: fieldOffset(layout, 'total'),
  }
}

function scrollViewportAbi(layouts: AbiLayouts): ScrollViewportAbi {
  const layout = requireLayout(layouts, 'GhosttyTerminalScrollViewport')
  const union = requireLayout(layouts, 'GhosttyTerminalScrollViewportValue')
  const value = fieldOffset(layout, 'value')
  return {
    delta: value + fieldOffset(union, 'delta'),
    deltaPrompt: value + fieldOffset(union, 'delta_prompt'),
    row: value + fieldOffset(union, 'row'),
    size: layout.size,
    tag: fieldOffset(layout, 'tag'),
  }
}

function modeAbi(layouts: AbiLayouts): ModeAbi {
  const layout = requireLayout(layouts, 'GhosttyTerminalModeConfig')
  return {
    mode: fieldOffset(layout, 'mode'),
    size: layout.size,
    value: fieldOffset(layout, 'value'),
  }
}

// Shared readers keep scalar getters free of per-call closures.
const readUint8 = (view: DataView, pointer: number): number => view.getUint8(pointer)
const readUint16 = (view: DataView, pointer: number): number => view.getUint16(pointer, true)
const readUint32 = (view: DataView, pointer: number): number => view.getUint32(pointer, true)
const readInt32 = (view: DataView, pointer: number): number => view.getInt32(pointer, true)

function decodeSafeUint64(view: DataView, pointer: number, name: string): number {
  const value = view.getBigUint64(pointer, true)
  if (value <= BigInt(Number.MAX_SAFE_INTEGER)) return Number(value)
  throw createGhosttyError(
    'ghostty_terminal_get(SCROLLBAR)',
    `${name} exceeds Number.MAX_SAFE_INTEGER`,
  )
}

function nativeCursorStyle(style: TerminalCursorStyle): NativeTerminalCursorStyle {
  if (style === TerminalCursorStyle.bar) return NativeTerminalCursorStyle.Bar
  if (style === TerminalCursorStyle.block) return NativeTerminalCursorStyle.Block
  if (style === TerminalCursorStyle.underline) return NativeTerminalCursorStyle.Underline
  if (style === TerminalCursorStyle.outline) return NativeTerminalCursorStyle.BlockHollow
  throw createGhosttyError(
    'ghostty_terminal_set(DEFAULT_CURSOR_STYLE)',
    `Unknown cursor style: ${String(style)}`,
  )
}

function nativePointTag(point: TerminalPoint): PointTag {
  if (point.tag === 'active') return PointTag.Active
  if (point.tag === 'viewport') return PointTag.Viewport
  if (point.tag === 'screen') return PointTag.Screen
  if (point.tag === 'history') return PointTag.History
  throw createGhosttyError('ghostty_terminal_grid_ref', `Unknown point tag: ${String(point.tag)}`)
}

export const terminalResources = Symbol('terminalResources')

export interface TerminalResources {
  readonly bridge: CallbackBridge
  readonly bridgeFunctions: BridgeFunctions
  readonly exports: GhosttyWasmExports
  readonly layouts: AbiLayouts
  readonly memory: WasmMemory
  ensureActive(): void
  track(terminal: GhosttyTerminal): void
  untrack(terminal: GhosttyTerminal): void
}

export class GhosttyTerminal {
  readonly runtime: GhosttyRuntime
  private readonly resources: TerminalResources
  private readonly effects: TerminalEffects
  private defaultCursorBlinkValue = false
  private defaultCursorStyleValue: TerminalCursorStyle = TerminalCursorStyle.block
  private readonly renderHoldListeners = new Set<(held: boolean) => void>()
  private renderHoldTimer?: ReturnType<typeof setTimeout>
  private disposed = false
  private readonly continuationBytes: number
  private handleValue: number
  private sizeValue: TerminalSize
  private scrollbarLayout?: ScrollbarAbi
  private scrollViewportLayout?: ScrollViewportAbi
  private modeLayout?: ModeAbi
  private selectionSize?: number
  private readonly directoryHistory: WorkingDirectoryHistory
  // Entries that feed native code or run callbacks: write, resize, reset, mode changes. Upstream
  // updates the tracked continuation only once a feed returns, so a snapshot defers while busy.
  private busyDepth = 0
  private parsing = false
  private readonly writeInput = (pointer: number, length: number): void => {
    this.feed(() =>
      this.resources.exports.ghostty_terminal_vt_write(this.handleValue, pointer, length),
    )
  }

  constructor(runtime: GhosttyRuntime, options: TerminalOptions) {
    this.runtime = runtime
    const owner: { readonly [terminalResources]: TerminalResources } = runtime
    this.resources = owner[terminalResources]
    this.resources.ensureActive()
    this.effects = options.effects ?? {}
    this.sizeValue = normalizeTerminalSize(options)
    const serializable = options.serializable === true
    this.continuationBytes = serializable ? continuationLimitBytes : scalarContinuationBytes
    const restored = options.state ? decodeTerminalState(this.resources, options.state) : undefined
    const { columns, rows } = this.sizeValue
    this.handleValue =
      restored?.handle ??
      this.resources.memory.createHandle('ghostty_terminal_new', (out) =>
        this.resources.exports.ghostty_terminal_new(0, out, columns, rows),
      )
    this.directoryHistory = new WorkingDirectoryHistory(
      this.handleValue,
      this.resources.memory,
      this.resources.layouts,
      this.resources.bridgeFunctions,
    )
    try {
      // Starts tracking, or narrows a restored tracker: upstream keeps the decoded continuation when
      // it fits this cap and marks it unavailable until ground when it doesn't. A restore applies
      // size overrides before effects exist, so it can't emit a size report.
      trackContinuation(this.resources, this.handleValue, this.continuationBytes)
      if (restored) this.adoptRestoredState(options, restored.header)
      this.resources.bridge.registerTerminal(
        this.handleValue,
        this.effects,
        this.sizeValue,
        (held) => this.setRenderHeld(held),
        (bytes) => this.reportWorkingDirectory(readWorkingDirectory(bytes)),
      )
      if (restored) this.resumeRestoredState()
      else this.resize(this.sizeValue)
      this.resources.track(this)
    } catch (cause) {
      this.resources.bridge.unregisterTerminal(this.handleValue)
      this.resources.exports.ghostty_terminal_free(this.handleValue)
      throw cause
    }
  }

  /**
   * Encodes the complete terminal state: both screens with scrollback, cursor and saved cursor,
   * modes and saved modes, per-screen Kitty keyboard stacks, colors, size, and an escape sequence
   * still unfinished. Pass it as `state` to a terminal on the same wasm build to restore it;
   * restoring replays nothing, so it never answers a query again. Bytes written to this terminal
   * after the call belong after the state, and an unfinished sequence completes once, in the
   * restored one. Throws `SerializeStateDeferredError` when it can't cut here: during a write or a
   * terminal callback, while unfinished input is longer than the terminal tracks (4 bytes, or
   * 4 KiB when `serializable`), and while a subscribed custom OSC is unfinished. Retry after the
   * next write.
   */
  serializeState(): Uint8Array {
    if (this.busy) throw reentrantSnapshotError()
    this.ensureActive()
    const continuation = this.continuation()
    if (!continuation) {
      throw new SerializeStateDeferredError(
        'unfinished-sequence',
        `The parser holds more unfinished input than the ${this.continuationBytes} bytes it tracks; retry after the next write`,
      )
    }
    this.assertNoPendingCustomOsc(continuation)
    return encodeTerminalState(this.resources, this.handleValue, {
      cursor: { blink: this.defaultCursorBlinkValue, style: this.defaultCursorStyleValue },
      size: this.sizeValue,
    })
  }

  /** True while a write, resize, reset or mode change runs, including the callbacks it fires. */
  get busy(): boolean {
    return this.busyDepth > 0
  }

  private guarded<T>(operation: () => T): T {
    this.busyDepth += 1
    try {
      return operation()
    } finally {
      this.busyDepth -= 1
    }
  }

  // Every native parse runs here, one at a time: a parse started from one of its own callbacks
  // would leave the outer parse mid-sequence. A callback that throws stops the parse before the
  // continuation tracker updates, so the sequence is aborted natively and the parser is at ground.
  private feed<T>(parse: () => T): T {
    if (this.parsing) throw reentrantWriteError()
    this.parsing = true
    this.busyDepth += 1
    try {
      return parse()
    } catch (cause) {
      this.resources.bridgeFunctions.bridge_abort_sequence(this.handleValue)
      throw cause
    } finally {
      this.busyDepth -= 1
      this.parsing = false
    }
  }

  // A restored parser would rebuild the OSC before the view subscribes, losing its observation.
  private assertNoPendingCustomOsc(continuation: Uint8Array): void {
    if (continuation.length === 0) return
    const subscribed = this.resources.bridge.customOscNumbers(this.handleValue)
    const number = pendingCustomOsc(continuation, subscribed)
    if (number === undefined) return
    throw new SerializeStateDeferredError(
      'custom-osc',
      `Subscribed OSC ${number} is unfinished; retry after the next write`,
    )
  }

  get renderHeld(): boolean {
    return this.renderHoldTimer !== undefined
  }

  subscribeRenderHold(listener: (held: boolean) => void): () => void {
    this.renderHoldListeners.add(listener)
    return () => {
      this.renderHoldListeners.delete(listener)
    }
  }

  private setRenderHeld(held: boolean): void {
    if (held === this.renderHeld) return
    if (this.renderHoldTimer !== undefined) clearTimeout(this.renderHoldTimer)
    this.renderHoldTimer = undefined
    // Upstream recommends one second, also used by xterm, to bound a stuck hold.
    if (held)
      this.renderHoldTimer = setTimeout(() => {
        this.setMode(TerminalMode.SynchronizedOutput, false)
      }, 1000)
    for (const listener of this.renderHoldListeners) listener(held)
  }

  get handle(): number {
    this.ensureActive()
    return this.handleValue
  }

  subscribeCustomOsc(
    number: number,
    generation: number,
    observe: (observation: CustomOscObservation) => void,
    canCapture?: () => boolean,
  ): () => void {
    this.ensureActive()
    return this.resources.bridge.subscribeCustomOsc(
      this.handleValue,
      number,
      generation,
      observe,
      canCapture,
    )
  }

  get size(): TerminalSize {
    this.ensureActive()
    return {
      ...this.sizeValue,
      columns: this.liveColumns,
      rows: this.readUint16(TerminalData.Rows, 'ROWS'),
    }
  }

  /** DECCOLM changes the grid width without changing the configured size. */
  private get liveColumns(): number {
    return this.readUint16(TerminalData.Columns, 'COLUMNS')
  }

  get title(): string {
    return this.readString(TerminalData.Title, 'TITLE')
  }

  /** Latest native working-directory report as a file URI, independent of the selected screen. */
  get workingDirectory(): TerminalWorkingDirectory | undefined {
    this.ensureActive()
    const current = this.directoryHistory.current
    if (!current) return undefined
    if (this.readString(TerminalData.Pwd, 'PWD') !== current.uri) return undefined
    return current
  }

  /**
   * Directory at a zero-based physical cell in the current screen buffer, including history.
   * Reports grid intervals for append-oriented output. Positioned or rewritten text may
   * retain the interval's directory because the grid has no per-print provenance.
   * Alternate screens, one-column grids, discarded boundaries and width reflow are unknown.
   */
  workingDirectoryAt(
    point: Readonly<{ x: number; y: number }>,
  ): TerminalWorkingDirectory | undefined {
    return this.workingDirectoryLookup()(point)
  }

  /** @internal Capture positions once for a synchronous series of cell lookups. */
  workingDirectoryLookup(): WorkingDirectoryLookup {
    this.ensureActive()
    return this.directoryHistory.snapshot(this.activeScreen, this.liveColumns, this.totalRows)
  }

  private reportWorkingDirectory(directory: TerminalWorkingDirectory | undefined): void {
    this.directoryHistory.report(directory, {
      screen: this.activeScreen,
      columns: this.liveColumns,
      rows: this.sizeValue.rows,
      scrollbackLength: this.scrollbackLength,
      cursor: this.cursor,
    })
  }

  private adoptRestoredState(options: TerminalOptions, header: StateHeader): void {
    this.defaultCursorStyleValue = header.cursor.style
    this.defaultCursorBlinkValue = header.cursor.blink
    // Size reports answer from the configured size, which DECCOLM leaves behind the live grid.
    // Without geometry options the restore keeps both as they were. Named geometry always becomes
    // the configured size: each named dimension wins, the rest come from the live grid and cells.
    this.sizeValue = header.size
    if (!namesGeometry(options)) return
    const live: TerminalSize = {
      cellHeight: header.size.cellHeight,
      cellWidth: header.size.cellWidth,
      columns: this.readUint16(TerminalData.Columns, 'COLUMNS'),
      rows: this.readUint16(TerminalData.Rows, 'ROWS'),
    }
    const target = normalizeTerminalSize({ ...live, ...definedGeometry(options) })
    this.sizeValue = target
    if (sameSize(live, target)) return
    // Upstream's resize ends synchronized output; the snapshot's frame stays held on a new grid.
    const held = this.isModeEnabled(TerminalMode.SynchronizedOutput)
    this.resize(target)
    if (held) this.setMode(TerminalMode.SynchronizedOutput, true)
  }

  private resumeRestoredState(): void {
    this.reportWorkingDirectory(readWorkingDirectory(this.nativePwd()))
    if (this.isModeEnabled(TerminalMode.SynchronizedOutput)) this.setRenderHeld(true)
  }

  private nativePwd(): Uint8Array {
    return encoder.encode(this.readString(TerminalData.Pwd, 'PWD'))
  }

  private readString(key: TerminalData, name: string): string {
    const layout = requireLayout(this.resources.layouts, 'GhosttyString')
    return this.readRequiredData(key, layout.size, name, (pointer) => {
      const data = this.resources.memory.view.getUint32(pointer + fieldOffset(layout, 'ptr'), true)
      const length = this.resources.memory.view.getUint32(
        pointer + fieldOffset(layout, 'len'),
        true,
      )
      return decoder.decode(this.resources.memory.bytes.subarray(data, data + length))
    })
  }

  get cursor(): TerminalCursor {
    return {
      pendingWrap: this.readBoolean(TerminalData.CursorPendingWrap, 'CURSOR_PENDING_WRAP'),
      visible: this.readBoolean(TerminalData.CursorVisible, 'CURSOR_VISIBLE'),
      x: this.readUint16(TerminalData.CursorX, 'CURSOR_X'),
      y: this.readUint16(TerminalData.CursorY, 'CURSOR_Y'),
    }
  }

  get cursorAtPrompt(): boolean {
    return this.readBoolean(TerminalData.CursorAtPrompt, 'CURSOR_AT_PROMPT')
  }

  get activeScreen(): TerminalScreen {
    return this.readInt32(TerminalData.ActiveScreen, 'ACTIVE_SCREEN') as TerminalScreen
  }

  get kittyKeyboardFlags(): number {
    return this.readUint8(TerminalData.KittyKeyboardFlags, 'KITTY_KEYBOARD_FLAGS')
  }

  get mouseTracking(): boolean {
    return this.readBoolean(TerminalData.MouseTracking, 'MOUSE_TRACKING')
  }

  get scrollbar(): TerminalScrollbar {
    const abi = (this.scrollbarLayout ??= scrollbarAbi(this.resources.layouts))
    const memory = this.resources.memory
    const pointer = this.getRequired(TerminalData.Scrollbar, abi.size, 'SCROLLBAR')
    try {
      const view = memory.view
      return {
        length: decodeSafeUint64(view, pointer + abi.length, 'scrollbar length'),
        offset: decodeSafeUint64(view, pointer + abi.offset, 'scrollbar offset'),
        total: decodeSafeUint64(view, pointer + abi.total, 'scrollbar total'),
      }
    } finally {
      memory.release(pointer, abi.size)
    }
  }

  get totalRows(): number {
    return this.readUint32(TerminalData.TotalRows, 'TOTAL_ROWS')
  }

  lineCount(): number {
    return this.totalRows
  }

  readLines(start: number, end: number, options: ReadLinesOptions = {}): readonly TerminalLine[] {
    this.ensureActive()
    return readTerminalLines(this, start, end, options)
  }

  /** Reads a soft-wrapped buffer line. Invalid rows and reads beyond the snapshot budget return undefined. */
  readLogicalLine(row: number): TerminalLogicalLine | undefined {
    this.ensureActive()
    return readTerminalLogicalLine(this, row)
  }

  /** Actual retained physical rows, excluding the active screen. */
  get scrollbackLength(): number {
    return this.readUint32(TerminalData.ScrollbackRows, 'SCROLLBACK_ROWS')
  }

  /** Configured page-granular line budget. Read scrollbackLength for the retained count. */
  get scrollbackLimit(): number | undefined {
    return this.readOptionalData(
      TerminalData.ScrollbackMaxLines,
      4,
      'SCROLLBACK_MAX_LINES',
      (pointer) => this.resources.memory.view.getUint32(pointer, true),
    )
  }

  /** Configured page-granular byte budget. Undefined means unlimited; zero disables history. */
  get scrollbackByteLimit(): number | undefined {
    return this.readOptionalData(
      TerminalData.ScrollbackMaxBytes,
      4,
      'SCROLLBACK_MAX_BYTES',
      (pointer) => this.resources.memory.view.getUint32(pointer, true),
    )
  }

  get viewportActive(): boolean {
    return this.readBoolean(TerminalData.ViewportActive, 'VIEWPORT_ACTIVE')
  }

  /** True when the VT parser is between sequences, so inserted VT cannot split one. */
  get vtGround(): boolean {
    return this.readBoolean(TerminalData.VtGround, 'VT_GROUND')
  }

  get hasSelection(): boolean {
    this.ensureActive()
    const size = (this.selectionSize ??= requireLayout(
      this.resources.layouts,
      'GhosttySelection',
    ).size)
    const memory = this.resources.memory
    const pointer = memory.borrow(size)
    try {
      const result = this.resources.exports.ghostty_terminal_get(
        this.handleValue,
        TerminalData.Selection,
        pointer,
      )
      if (result === GhosttyResult.NoValue) return false
      assertGhosttyResult('ghostty_terminal_get(SELECTION)', result)
      return true
    } finally {
      memory.release(pointer, size)
    }
  }

  get foregroundColor(): RgbColor | undefined {
    return this.readColor(TerminalData.ColorForeground, 'COLOR_FOREGROUND')
  }

  get backgroundColor(): RgbColor | undefined {
    return this.readColor(TerminalData.ColorBackground, 'COLOR_BACKGROUND')
  }

  get cursorColor(): RgbColor | undefined {
    return this.readColor(TerminalData.ColorCursor, 'COLOR_CURSOR')
  }

  get palette(): readonly RgbColor[] {
    return this.readPalette(TerminalData.ColorPalette, 'COLOR_PALETTE')
  }

  get defaultForegroundColor(): RgbColor | undefined {
    return this.readColor(TerminalData.ColorForegroundDefault, 'COLOR_FOREGROUND_DEFAULT')
  }

  get defaultBackgroundColor(): RgbColor | undefined {
    return this.readColor(TerminalData.ColorBackgroundDefault, 'COLOR_BACKGROUND_DEFAULT')
  }

  get defaultCursorColor(): RgbColor | undefined {
    return this.readColor(TerminalData.ColorCursorDefault, 'COLOR_CURSOR_DEFAULT')
  }

  get defaultPalette(): readonly RgbColor[] {
    return this.readPalette(TerminalData.ColorPaletteDefault, 'COLOR_PALETTE_DEFAULT')
  }

  get colors(): TerminalColors {
    return {
      background: this.backgroundColor,
      cursor: this.cursorColor,
      foreground: this.foregroundColor,
      palette: this.palette,
    }
  }

  get defaultColors(): TerminalColors {
    return {
      background: this.defaultBackgroundColor,
      cursor: this.defaultCursorColor,
      foreground: this.defaultForegroundColor,
      palette: this.defaultPalette,
    }
  }

  get defaultCursorStyle(): TerminalCursorStyle {
    this.ensureActive()
    return this.defaultCursorStyleValue
  }

  get defaultCursorBlink(): boolean {
    this.ensureActive()
    return this.defaultCursorBlinkValue
  }

  isModeEnabled(mode: TerminalMode): boolean {
    this.ensureActive()
    const abi = (this.modeLayout ??= modeAbi(this.resources.layouts))
    const memory = this.resources.memory
    const pointer = memory.borrow(abi.size)
    try {
      memory.view.setUint16(pointer + abi.mode, mode, true)
      const result = this.resources.exports.ghostty_terminal_get(
        this.handleValue,
        TerminalData.Mode,
        pointer,
      )
      if (result !== GhosttyResult.Success)
        assertGhosttyResult('ghostty_terminal_get(MODE)', result)
      return memory.view.getUint8(pointer + abi.value) !== 0
    } finally {
      memory.release(pointer, abi.size)
    }
  }

  setMode(mode: TerminalMode, enabled: boolean): void {
    this.ensureActive()
    const abi = (this.modeLayout ??= modeAbi(this.resources.layouts))
    this.guarded(() => {
      this.setAllocatedOption(TerminalOption.Mode, abi.size, 'MODE', (pointer) => {
        this.resources.memory.view.setUint16(pointer + abi.mode, mode, true)
        this.resources.memory.view.setUint8(pointer + abi.value, Number(enabled))
      })
      if (mode === TerminalMode.SynchronizedOutput) this.setRenderHeld(enabled)
    })
  }

  /** Native pruning removes whole historical pages and permits at least one page of rows.
   * The retained count can fall below or exceed this budget. Undefined removes the line limit. */
  setScrollbackLimit(limit?: number): void {
    this.ensureActive()
    const value = normalizeScrollbackLimit(limit, 'ghostty_terminal_set(SCROLLBACK_MAX_LINES)')
    this.setAllocatedOption(
      TerminalOption.ScrollbackMaxLines,
      4,
      'SCROLLBACK_MAX_LINES',
      (pointer) => {
        this.resources.memory.view.setUint32(pointer, value ?? uint32Max, true)
      },
    )
  }

  /** Both budgets apply independently. Zero erases history and disables further scrollback. */
  setScrollbackByteLimit(limit?: number): void {
    this.ensureActive()
    const value = normalizeScrollbackLimit(limit, 'ghostty_terminal_set(SCROLLBACK_MAX_BYTES)')
    this.setAllocatedOption(
      TerminalOption.ScrollbackMaxBytes,
      4,
      'SCROLLBACK_MAX_BYTES',
      (pointer) => {
        this.resources.memory.view.setUint32(pointer, value ?? uint32Max, true)
      },
    )
  }

  scrollToTop(): void {
    this.scrollViewport(ScrollViewportTag.Top)
  }

  scrollToBottom(): void {
    this.scrollViewport(ScrollViewportTag.Bottom)
  }

  scrollBy(delta: number): void {
    this.scrollViewport(ScrollViewportTag.Delta, validateDelta(delta))
  }

  /** Moves by whole prompts, which the shell marks with OSC 133. */
  scrollByPrompt(delta: number): void {
    this.scrollViewport(ScrollViewportTag.DeltaPrompt, validateDelta(delta))
  }

  scrollToRow(row: number): void {
    const value = validateUnsigned('row', row, uint32Max, 'ghostty_terminal_scroll_viewport')
    this.scrollViewport(ScrollViewportTag.Row, value)
  }

  clearSelection(): void {
    this.ensureActive()
    this.setNullOption(TerminalOption.Selection, 'SELECTION')
  }

  selectAll(): boolean {
    this.ensureActive()
    const size = (this.selectionSize ??= requireLayout(
      this.resources.layouts,
      'GhosttySelection',
    ).size)
    const pointer = this.resources.memory.borrow(size)
    try {
      const result = this.resources.exports.ghostty_terminal_select_all(this.handleValue, pointer)
      if (result === GhosttyResult.NoValue) return false
      assertGhosttyResult('ghostty_terminal_select_all', result)
      assertGhosttyResult(
        'ghostty_terminal_set(SELECTION)',
        this.resources.exports.ghostty_terminal_set(
          this.handleValue,
          TerminalOption.Selection,
          pointer,
        ),
      )
      return true
    } finally {
      this.resources.memory.release(pointer, size)
    }
  }

  getSelection(options: TerminalSelectionFormatOptions = {}): string | undefined {
    this.ensureActive()
    return readSelectionText(this, options)
  }

  linkAt(point: TerminalPoint): string | undefined {
    this.ensureActive()
    const pointLayout = requireLayout(this.resources.layouts, 'GhosttyPoint')
    const refLayout = requireLayout(this.resources.layouts, 'GhosttyGridRef')
    const pointPointer = this.resources.memory.allocate(pointLayout.size)
    const refPointer = this.resources.memory.allocate(refLayout.size)
    try {
      this.initializePoint(pointPointer, pointLayout, point)
      const result = this.resources.exports.ghostty_terminal_grid_ref(
        this.handleValue,
        pointPointer,
        refPointer,
      )
      if (result === GhosttyResult.NoValue) return undefined
      assertGhosttyResult('ghostty_terminal_grid_ref', result)
      const bytes = readNativeBuffer(
        this.resources.memory,
        'ghostty_grid_ref_hyperlink_uri',
        (buffer, length, out) =>
          this.resources.exports.ghostty_grid_ref_hyperlink_uri(refPointer, buffer, length, out),
      )
      if (!bytes || bytes.length === 0) return undefined
      return decoder.decode(bytes)
    } finally {
      this.resources.memory.free(refPointer, refLayout.size)
      this.resources.memory.free(pointPointer, pointLayout.size)
    }
  }

  setDefaultForegroundColor(color?: RgbColor): void {
    this.setColor(TerminalOption.ColorForeground, color, 'COLOR_FOREGROUND')
  }

  setDefaultBackgroundColor(color?: RgbColor): void {
    this.setColor(TerminalOption.ColorBackground, color, 'COLOR_BACKGROUND')
  }

  setDefaultCursorColor(color?: RgbColor): void {
    this.setColor(TerminalOption.ColorCursor, color, 'COLOR_CURSOR')
  }

  setDefaultPalette(palette?: readonly RgbColor[]): void {
    this.ensureActive()
    if (palette === undefined) {
      this.setNullOption(TerminalOption.ColorPalette, 'COLOR_PALETTE')
      return
    }
    if (palette.length !== paletteLength) {
      throw createGhosttyError(
        'ghostty_terminal_set(COLOR_PALETTE)',
        `palette must contain exactly ${paletteLength} colors`,
      )
    }
    const layout = requireLayout(this.resources.layouts, 'GhosttyColorRgb')
    const size = layout.size * paletteLength
    this.setAllocatedOption(TerminalOption.ColorPalette, size, 'COLOR_PALETTE', (pointer) => {
      for (let index = 0; index < palette.length; index += 1) {
        this.writeColor(pointer + index * layout.size, layout, validateColor(palette[index]!))
      }
    })
  }

  setDefaultCursorStyle(style?: TerminalCursorStyle): void {
    this.ensureActive()
    if (style === undefined) {
      this.setNullOption(TerminalOption.DefaultCursorStyle, 'DEFAULT_CURSOR_STYLE')
      this.defaultCursorStyleValue = TerminalCursorStyle.block
      return
    }
    const value = nativeCursorStyle(style)
    this.setAllocatedOption(
      TerminalOption.DefaultCursorStyle,
      4,
      'DEFAULT_CURSOR_STYLE',
      (pointer) => {
        this.resources.memory.view.setInt32(pointer, value, true)
      },
    )
    this.defaultCursorStyleValue = style
  }

  setDefaultCursorBlink(blink?: boolean): void {
    this.ensureActive()
    if (blink === undefined) {
      this.setNullOption(TerminalOption.DefaultCursorBlink, 'DEFAULT_CURSOR_BLINK')
      this.defaultCursorBlinkValue = false
      return
    }
    this.setAllocatedOption(
      TerminalOption.DefaultCursorBlink,
      1,
      'DEFAULT_CURSOR_BLINK',
      (pointer) => {
        this.resources.memory.view.setUint8(pointer, Number(blink))
      },
    )
    this.defaultCursorBlinkValue = blink
  }

  write(value: string | Uint8Array): void {
    this.ensureActive()
    this.resources.memory.withBytes(value, this.writeInput)
  }

  /**
   * Writes `value`, calling `atGround` between the bytes the moment the parser returns to ground
   * within the first `limit` bytes. Returns whether that happened. The input is staged once before
   * parsing, so callbacks that run mid-write cannot change or detach what is left to write.
   */
  writeThroughGround(value: Uint8Array, limit: number, atGround: () => void): boolean {
    this.ensureActive()
    // A fractional limit would truncate the prefix and suffix separately in wasm and drop bytes.
    validateUnsigned('limit', limit, Number.MAX_SAFE_INTEGER, 'terminal.write_through_ground')
    let reached = false
    // One busy span over prefix, callback and suffix: a snapshot in `atGround` would miss its work.
    this.guarded(() =>
      this.resources.memory.withBytes(value, (pointer, length) => {
        const window = Math.min(length, limit)
        const consumed = this.writeRangeUntilGround(pointer, window)
        if (consumed === undefined) {
          this.writeInput(pointer + window, length - window)
          return
        }
        reached = true
        atGround()
        this.writeInput(pointer + consumed, length - consumed)
      }),
    )
    return reached
  }

  resize(size: Partial<TerminalSize>): void {
    this.ensureActive()
    const previous = this.sizeValue
    const next = normalizeTerminalSize({ ...previous, ...size })
    // Native resize commits before invoking callbacks. Only a returned error rejects the size.
    this.setConfiguredSize(next)
    try {
      const result = this.guarded(() =>
        this.resources.exports.ghostty_terminal_resize(
          this.handleValue,
          next.columns,
          next.rows,
          next.cellWidth,
          next.cellHeight,
        ),
      )
      if (result !== GhosttyResult.Success) this.setConfiguredSize(previous)
      assertGhosttyResult('ghostty_terminal_resize', result)
    } finally {
      this.directoryHistory.resized(this.sizeValue.columns)
    }
  }

  private setConfiguredSize(size: TerminalSize): void {
    this.sizeValue = size
    this.resources.bridge.updateTerminalSize(this.handleValue, size)
  }

  clear(): void {
    if (this.tryClear()) return
    throw createGhosttyError(
      'terminal.clear',
      'Cannot insert the visual clear sequence while the VT parser is mid-sequence',
    )
  }

  /**
   * Clears like `clear` and returns true at ground, or when the only unfinished input is a UTF-8
   * scalar, which is replayed after the clear. Returns false and writes nothing mid-sequence.
   */
  tryClear(): boolean {
    if (this.parsing) throw reentrantWriteError()
    this.ensureActive()
    const scalar = this.vtGround ? emptyBytes : this.pendingScalar()
    if (!scalar) return false
    // NUL ends the unfinished scalar as U+FFFD before the clear; the replay lets it finish after.
    if (scalar.length > 0) this.write(nul)
    // E3 removes the moved rows; final CUP resolves home under the preserved origin and margins.
    this.write(visualClearSequence)
    if (scalar.length > 0) this.write(scalar)
    if (this.activeScreen === TerminalScreen.Primary) this.directoryHistory.resetPositions()
    this.clearSelection()
    return true
  }

  reset(): void {
    this.ensureActive()
    this.guarded(() => this.resources.exports.ghostty_terminal_reset(this.handleValue))
    this.directoryHistory.reset()
  }

  dispose(): void {
    if (this.disposed) return
    if (this.renderHoldTimer !== undefined) clearTimeout(this.renderHoldTimer)
    this.renderHoldTimer = undefined
    this.renderHoldListeners.clear()
    this.directoryHistory.resetPositions()
    this.resources.bridge.unregisterTerminal(this.handleValue)
    this.resources.exports.ghostty_terminal_free(this.handleValue)
    this.resources.untrack(this)
    this.disposed = true
    this.handleValue = 0
  }

  /** Bytes consumed through the one that returned the parser to ground, if any did. */
  private writeRangeUntilGround(pointer: number, length: number): number | undefined {
    if (length === 0) return undefined
    const memory = this.resources.memory
    const layout = requireLayout(this.resources.layouts, 'GhosttyTerminalWriteStop')
    const out = memory.allocate(layout.size)
    try {
      memory.view.setUint32(out + fieldOffset(layout, 'size'), layout.size, true)
      const result = this.feed(() =>
        this.resources.exports.ghostty_terminal_vt_write_until(
          this.handleValue,
          pointer,
          length,
          TerminalBoundary.Ground,
          out,
        ),
      )
      if (result === GhosttyResult.NoValue) return undefined
      assertGhosttyResult('ghostty_terminal_vt_write_until', result)
      return memory.view.getUint32(out + fieldOffset(layout, 'consumed'), true)
    } finally {
      memory.free(out, layout.size)
    }
  }

  /** The bytes of an unfinished UTF-8 scalar when that is all the parser holds. */
  private pendingScalar(): Uint8Array | undefined {
    // Longer or untracked continuations are escape sequences, never a single scalar.
    const bytes = this.continuation(scalarContinuationBytes)
    return bytes && isUnfinishedScalar(bytes) ? bytes : undefined
  }

  /**
   * The parser's unfinished input from the one native tracker, read by both clear and snapshots.
   * Undefined when unavailable: longer than `capacity` or untracked.
   */
  private continuation(capacity = this.continuationBytes): Uint8Array | undefined {
    return readContinuation(this.resources, this.handleValue, capacity)
  }

  private readRequiredData<T>(
    data: TerminalData,
    size: number,
    name: string,
    read: (pointer: number) => T,
  ): T {
    const pointer = this.getRequired(data, size, name)
    try {
      return read(pointer)
    } finally {
      this.resources.memory.release(pointer, size)
    }
  }

  /** Borrows `size` bytes filled by ghostty_terminal_get; the caller releases them. */
  private getRequired(data: TerminalData, size: number, name: string): number {
    this.ensureActive()
    const memory = this.resources.memory
    const pointer = memory.borrow(size)
    let result: number = GhosttyResult.InvalidValue
    try {
      result = this.resources.exports.ghostty_terminal_get(this.handleValue, data, pointer)
    } finally {
      // A trap or failure must not leave the shared scratch region claimed.
      if (result !== GhosttyResult.Success) memory.release(pointer, size)
    }
    if (result !== GhosttyResult.Success)
      assertGhosttyResult(`ghostty_terminal_get(${name})`, result)
    return pointer
  }

  private readScalar(
    data: TerminalData,
    size: number,
    name: string,
    read: (view: DataView, pointer: number) => number,
  ): number {
    const pointer = this.getRequired(data, size, name)
    try {
      return read(this.resources.memory.view, pointer)
    } finally {
      this.resources.memory.release(pointer, size)
    }
  }

  private readOptionalData<T>(
    data: TerminalData,
    size: number,
    name: string,
    read: (pointer: number) => T,
  ): T | undefined {
    this.ensureActive()
    const pointer = this.resources.memory.borrow(size)
    try {
      const result = this.resources.exports.ghostty_terminal_get(this.handleValue, data, pointer)
      if (result === GhosttyResult.NoValue) return undefined
      assertGhosttyResult(`ghostty_terminal_get(${name})`, result)
      return read(pointer)
    } finally {
      this.resources.memory.release(pointer, size)
    }
  }

  private readBoolean(data: TerminalData, name: string): boolean {
    return this.readUint8(data, name) !== 0
  }

  private readUint8(data: TerminalData, name: string): number {
    return this.readScalar(data, 1, name, readUint8)
  }

  private readUint16(data: TerminalData, name: string): number {
    return this.readScalar(data, 2, name, readUint16)
  }

  private readUint32(data: TerminalData, name: string): number {
    return this.readScalar(data, 4, name, readUint32)
  }

  private readInt32(data: TerminalData, name: string): number {
    return this.readScalar(data, 4, name, readInt32)
  }

  private setAllocatedOption(
    option: TerminalOption,
    size: number,
    name: string,
    write: (pointer: number) => void,
  ): void {
    const pointer = this.resources.memory.borrow(size)
    try {
      write(pointer)
      assertGhosttyResult(
        `ghostty_terminal_set(${name})`,
        this.resources.exports.ghostty_terminal_set(this.handleValue, option, pointer),
      )
    } finally {
      this.resources.memory.release(pointer, size)
    }
  }

  private setNullOption(option: TerminalOption, name: string): void {
    assertGhosttyResult(
      `ghostty_terminal_set(${name})`,
      this.resources.exports.ghostty_terminal_set(this.handleValue, option, 0),
    )
  }

  private scrollViewport(tag: ScrollViewportTag, value = 0): void {
    this.ensureActive()
    const abi = (this.scrollViewportLayout ??= scrollViewportAbi(this.resources.layouts))
    const memory = this.resources.memory
    const pointer = memory.borrow(abi.size)
    try {
      const view = memory.view
      view.setInt32(pointer + abi.tag, tag, true)
      if (tag === ScrollViewportTag.Delta) view.setInt32(pointer + abi.delta, value, true)
      if (tag === ScrollViewportTag.DeltaPrompt) {
        view.setInt32(pointer + abi.deltaPrompt, value, true)
      }
      if (tag === ScrollViewportTag.Row) view.setUint32(pointer + abi.row, value, true)
      assertGhosttyResult(
        'ghostty_terminal_scroll_viewport',
        this.resources.exports.ghostty_terminal_scroll_viewport(this.handleValue, pointer),
      )
    } finally {
      memory.release(pointer, abi.size)
    }
  }

  private initializePoint(pointer: number, layout: AbiLayout, point: TerminalPoint): void {
    validateUnsigned('x', point.x, uint16Max, 'ghostty_terminal_grid_ref')
    validateUnsigned('y', point.y, uint32Max, 'ghostty_terminal_grid_ref')
    const tag = nativePointTag(point)
    const union = requireLayout(this.resources.layouts, 'GhosttyPointValue')
    const coordinate = requireLayout(this.resources.layouts, 'GhosttyPointCoordinate')
    this.resources.memory.view.setInt32(pointer + fieldOffset(layout, 'tag'), tag, true)
    const coordinatePointer =
      pointer + fieldOffset(layout, 'value') + fieldOffset(union, 'coordinate')
    this.resources.memory.view.setUint16(
      coordinatePointer + fieldOffset(coordinate, 'x'),
      point.x,
      true,
    )
    this.resources.memory.view.setUint32(
      coordinatePointer + fieldOffset(coordinate, 'y'),
      point.y,
      true,
    )
  }

  private readColor(data: TerminalData, name: string): RgbColor | undefined {
    const layout = requireLayout(this.resources.layouts, 'GhosttyColorRgb')
    return this.readOptionalData(data, layout.size, name, (pointer) =>
      this.decodeColor(pointer, layout),
    )
  }

  private readPalette(data: TerminalData, name: string): readonly RgbColor[] {
    const layout = requireLayout(this.resources.layouts, 'GhosttyColorRgb')
    const size = layout.size * paletteLength
    return this.readRequiredData(data, size, name, (pointer) => {
      const colors: RgbColor[] = []
      for (let index = 0; index < paletteLength; index += 1) {
        colors.push(this.decodeColor(pointer + index * layout.size, layout))
      }
      return colors
    })
  }

  private decodeColor(pointer: number, layout: AbiLayout): RgbColor {
    return {
      b: this.resources.memory.view.getUint8(pointer + fieldOffset(layout, 'b')),
      g: this.resources.memory.view.getUint8(pointer + fieldOffset(layout, 'g')),
      r: this.resources.memory.view.getUint8(pointer + fieldOffset(layout, 'r')),
    }
  }

  private setColor(option: TerminalOption, color: RgbColor | undefined, name: string): void {
    this.ensureActive()
    if (color === undefined) {
      this.setNullOption(option, name)
      return
    }
    const layout = requireLayout(this.resources.layouts, 'GhosttyColorRgb')
    this.setAllocatedOption(option, layout.size, name, (pointer) => {
      this.writeColor(pointer, layout, validateColor(color))
    })
  }

  private writeColor(pointer: number, layout: AbiLayout, color: RgbColor): void {
    this.resources.memory.view.setUint8(pointer + fieldOffset(layout, 'r'), color.r)
    this.resources.memory.view.setUint8(pointer + fieldOffset(layout, 'g'), color.g)
    this.resources.memory.view.setUint8(pointer + fieldOffset(layout, 'b'), color.b)
  }

  private ensureActive(): void {
    this.resources.ensureActive()
    if (!this.disposed) return
    throw createGhosttyError('terminal', 'The terminal has been disposed')
  }
}
