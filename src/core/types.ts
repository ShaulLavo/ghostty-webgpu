import type { PackedCells } from './packed-cells.js'
import type {
  ClipboardLocation,
  ClipboardWriteResult,
  ColorScheme,
  RenderStateDirty,
} from './abi.js'

export type WasmSource =
  | ArrayBuffer
  | ArrayBufferView<ArrayBufferLike>
  | WebAssembly.Module
  | URL
  | string

export interface DeviceAttributes {
  primary: {
    conformanceLevel: number
    features: readonly number[]
  }
  secondary: {
    deviceType: number
    firmwareVersion: number
    romCartridge: number
  }
  tertiary: {
    unitId: number
  }
}

/** Owned bytes captured from an unsupported native OSC callback. */
export interface CustomOscObservation {
  readonly number: number
  readonly generation: number
  readonly payload: Uint8Array
  readonly terminator: 'bel' | 'st'
  readonly truncated: boolean
}

export interface TerminalSize {
  columns: number
  rows: number
  cellWidth: number
  cellHeight: number
}

export interface CellGeometryInput {
  readonly cellHeight: number
  readonly cellWidth: number
  readonly pixelRatio: number
}

export interface NormalizedCellGeometry extends CellGeometryInput {
  readonly deviceCellHeight: number
  readonly deviceCellWidth: number
}

function positiveFinite(name: string, value: number): number {
  if (Number.isFinite(value) && value > 0) return value
  throw new RangeError(`${name} must be a finite positive number`)
}

function deviceDimension(name: string, value: number, pixelRatio: number): number {
  const scaled = Math.round(value * pixelRatio)
  if (Number.isSafeInteger(scaled) && scaled > 0) return scaled
  throw new RangeError(`${name} multiplied by pixelRatio must produce a positive safe integer`)
}

export function normalizeCellGeometry(input: CellGeometryInput): NormalizedCellGeometry {
  const pixelRatio = positiveFinite('pixelRatio', input.pixelRatio)
  const cellHeight = positiveFinite('cellHeight', input.cellHeight)
  const cellWidth = positiveFinite('cellWidth', input.cellWidth)
  const deviceCellHeight = deviceDimension('cellHeight', cellHeight, pixelRatio)
  const deviceCellWidth = deviceDimension('cellWidth', cellWidth, pixelRatio)
  return Object.freeze({
    cellHeight: deviceCellHeight / pixelRatio,
    cellWidth: deviceCellWidth / pixelRatio,
    deviceCellHeight,
    deviceCellWidth,
    pixelRatio,
  })
}

export interface DecodedPng {
  width: number
  height: number
  pixels: Uint8Array
}

export interface ClipboardRepresentation {
  data: Uint8Array
  mime: string
}

export interface ClipboardWrite {
  contents: readonly ClipboardRepresentation[]
  location: ClipboardLocation
}

export interface TerminalEffects {
  bell?: () => void
  clipboardWrite?: (write: ClipboardWrite) => ClipboardWriteResult
  colorScheme?: ColorScheme
  deviceAttributes?: DeviceAttributes
  titleChanged?: () => void
  writePty?: (bytes: Uint8Array) => void
  xtversion?: string
}

export interface RuntimeOptions {
  bridge?: WasmSource
  decodePng?: (bytes: Uint8Array) => DecodedPng | undefined
  log?: (message: string) => void
  wasm?: WasmSource
}

export interface TerminalLine {
  text: string
  /** This row soft-wraps into the next row. */
  wrapped: boolean
}

/** A directory reported by the terminal stream, with its original URI authority and escapes. */
export interface TerminalWorkingDirectory {
  readonly source: 'osc'
  readonly uri: string
}

export interface TerminalLogicalCell {
  /** Zero-based grid column and buffer row, including scrollback. */
  readonly x: number
  readonly y: number
  readonly width: 1 | 2
  /** Half-open UTF-16 offsets in the logical line. */
  readonly textStart: number
  readonly textEnd: number
}

export interface TerminalWorkingDirectorySpan {
  /** Half-open UTF-16 offsets with the same observed directory. Gaps have unknown provenance. */
  readonly textStart: number
  readonly textEnd: number
  readonly directory: TerminalWorkingDirectory
}

export interface TerminalLogicalLine {
  readonly text: string
  /** One entry per grapheme or interior blank. A wide grapheme owns both of its columns. */
  readonly cells: readonly TerminalLogicalCell[]
  /** Inclusive zero-based buffer rows, including scrollback. */
  readonly firstRow: number
  readonly lastRow: number
  /** False if the start of the logical line precedes retained history. */
  readonly complete: boolean
  readonly workingDirectories: readonly TerminalWorkingDirectorySpan[]
}

export interface ReadLinesOptions {
  /** Drop trailing U+0020 spaces. Native text omits empty grid padding. Defaults to true. */
  trimRight?: boolean
}

export interface TerminalOptions {
  cellHeight?: number
  cellWidth?: number
  /** Size fields default to the restored state's when `state` is set. */
  columns?: number
  effects?: TerminalEffects
  rows?: number
  /** Track up to 4 KiB of unfinished input so `serializeState()` can cut mid-sequence. */
  serializable?: boolean
  /** Bytes from `serializeState()` on the same wasm build. Other bytes throw instead of restoring. */
  state?: Uint8Array
}

export interface RgbColor {
  b: number
  g: number
  r: number
}

export interface TerminalCursor {
  pendingWrap: boolean
  visible: boolean
  x: number
  y: number
}

export interface TerminalScrollbar {
  length: number
  offset: number
  total: number
}

export interface TerminalColors {
  background?: RgbColor
  cursor?: RgbColor
  foreground?: RgbColor
  palette: readonly RgbColor[]
}

export const TerminalCursorStyle = {
  bar: 'bar',
  block: 'block',
  outline: 'outline',
  underline: 'underline',
} as const
export type TerminalCursorStyle = (typeof TerminalCursorStyle)[keyof typeof TerminalCursorStyle]

export type TerminalPointTag = 'active' | 'history' | 'screen' | 'viewport'

export interface TerminalPoint {
  tag: TerminalPointTag
  x: number
  y: number
}

/** Text formats a selection can be copied as. */
export const TerminalSelectionFormat = { html: 'html', plain: 'plain', vt: 'vt' } as const
export type TerminalSelectionFormat =
  (typeof TerminalSelectionFormat)[keyof typeof TerminalSelectionFormat]

export interface TerminalSelectionFormatOptions {
  format?: TerminalSelectionFormat
  trim?: boolean
  unwrap?: boolean
}

export interface CellStyle {
  blink: boolean
  bold: boolean
  faint: boolean
  invisible: boolean
  inverse: boolean
  italic: boolean
  overline: boolean
  strikethrough: boolean
  underline: number
}

export interface RenderCell {
  background?: RgbColor
  continuation: boolean
  foreground?: RgbColor
  selected: boolean
  style?: CellStyle
  text: string
  x: number
}

export interface RenderRow {
  packed?: PackedCells
  cells: readonly RenderCell[]
  dirty: boolean
  /** BiDi visual rows: each cell's logical column, or -1 for a mirrored character. */
  logicalColumns?: readonly number[]
  y: number
}

/** Owned immutable text; per-cell arrays decode lazily on access. */
export interface RenderTextRow {
  readonly y: number
  readonly text: string
  readonly cells: readonly string[]
  readonly continuations: readonly boolean[]
}

export interface ReadTextRowsOptions {
  dirtyOnly?: boolean
  rows?: ReadonlySet<number>
}

export interface ReadRowsOptions {
  /** Keep packed records for direct renderer consumption. Cells materialize on access. */
  packed?: boolean
  dirtyOnly?: boolean
  rows?: ReadonlySet<number>
}

export interface DamageSnapshot {
  dirty: RenderStateDirty
  rows: readonly RenderRow[]
}

export interface RenderCursorViewport {
  wideTail: boolean
  x: number
  y: number
}

export interface RenderCursorSnapshot {
  blinking: boolean
  passwordInput: boolean
  style: TerminalCursorStyle
  viewport?: RenderCursorViewport
  visible: boolean
}

/** A live native sample; revision belongs to the execution owner, not a submitted frame. */
export interface TerminalGeometry {
  readonly revision: number
  readonly columns: number
  readonly rows: number
  readonly cellWidth: number
  readonly cellHeight: number
  readonly cursor: Readonly<TerminalCursor>
  readonly scrollbar: Readonly<TerminalScrollbar>
  readonly graphemeClustering: boolean
  readonly autowrap: boolean
}

/** Half-open UTF16 source range measured using the native printing mode. */
export interface TerminalPrintingUnit {
  readonly start: number
  readonly end: number
  readonly cells: number
}

export interface TerminalMeasuredText {
  readonly cells: number
  readonly units: readonly TerminalPrintingUnit[]
}

export interface TerminalTextMeasurement {
  readonly geometry: TerminalGeometry
  readonly texts: readonly TerminalMeasuredText[]
}
