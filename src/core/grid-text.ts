import { CellData, CellWide, GhosttyResult, PointTag, RowData } from './abi.js'
import { assertGhosttyResult, createGhosttyError } from './error.js'
import { requireLayout } from './memory.js'
import { readSelectionText } from './native-text.js'
import type { GhosttyTerminal } from './terminal.js'
import type {
  ReadLinesOptions,
  TerminalLine,
  TerminalLogicalCell,
  TerminalLogicalLine,
  TerminalWorkingDirectorySpan,
} from './types.js'

// Bound synchronous row-metadata lookups and decoded text allocations.
export const TERMINAL_READ_LINES_MAX_ROWS = 1024
const logicalLineMaxCells = 64 * 1024
const logicalLineMaxText = 256 * 1024
const inlineGraphemeLength = 8

class RowRange {
  private readonly runtime
  private readonly pointLayout
  private readonly coordinateLayout
  private readonly refLayout
  private readonly selectionLayout
  private readonly storage: number
  private readonly storageSize: number
  private readonly point: number
  private readonly ref: number
  private readonly scalar: number
  private readonly coordinate: number
  readonly selection: number

  constructor(private readonly terminal: GhosttyTerminal) {
    this.runtime = terminal.runtime
    this.pointLayout = requireLayout(this.runtime.layouts, 'GhosttyPoint')
    this.coordinateLayout = requireLayout(this.runtime.layouts, 'GhosttyPointCoordinate')
    this.refLayout = requireLayout(this.runtime.layouts, 'GhosttyGridRef')
    this.selectionLayout = requireLayout(this.runtime.layouts, 'GhosttySelection')
    const union = requireLayout(this.runtime.layouts, 'GhosttyPointValue')
    const refOffset = Math.ceil(this.pointLayout.size / 8) * 8
    const selectionOffset = Math.ceil((refOffset + this.refLayout.size) / 8) * 8
    const scalarOffset = Math.ceil((selectionOffset + this.selectionLayout.size) / 8) * 8
    this.storageSize = scalarOffset + 8 + inlineGraphemeLength * 4
    this.storage = this.runtime.memory.allocate(this.storageSize)
    this.point = this.storage
    this.ref = this.storage + refOffset
    this.selection = this.storage + selectionOffset
    this.scalar = this.storage + scalarOffset
    this.coordinate =
      this.point + this.pointLayout.fields.value!.offset + union.fields.coordinate!.offset
    this.runtime.memory.view.setInt32(
      this.point + this.pointLayout.fields.tag!.offset,
      PointTag.Screen,
      true,
    )
    this.runtime.memory.view.setUint32(
      this.selection + this.selectionLayout.fields.size!.offset,
      this.selectionLayout.size,
      true,
    )
  }

  dispose(): void {
    this.runtime.memory.free(this.storage, this.storageSize)
  }

  set(start: number, end: number): void {
    this.resolve(start, 0, this.selection + this.selectionLayout.fields.start!.offset)
    this.resolve(
      end - 1,
      this.terminal.size.columns - 1,
      this.selection + this.selectionLayout.fields.end!.offset,
    )
  }

  rowFlag(row: number, flag: RowData): boolean {
    this.resolve(row, 0, this.ref)
    assertGhosttyResult(
      'ghostty_grid_ref_row',
      this.runtime.exports.ghostty_grid_ref_row(this.ref, this.scalar),
    )
    const raw = this.runtime.memory.view.getBigUint64(this.scalar, true)
    assertGhosttyResult(
      'ghostty_row_get',
      this.runtime.exports.ghostty_row_get(raw, flag, this.scalar),
    )
    return this.runtime.memory.view.getUint8(this.scalar) !== 0
  }

  cell(row: number, column: number): { wide: CellWide; text: string } {
    this.resolve(row, column, this.ref)
    const { exports, memory } = this.runtime
    assertGhosttyResult(
      'ghostty_grid_ref_cell',
      exports.ghostty_grid_ref_cell(this.ref, this.scalar),
    )
    const raw = memory.view.getBigUint64(this.scalar, true)
    assertGhosttyResult(
      'ghostty_cell_get(WIDE)',
      exports.ghostty_cell_get(raw, CellData.Wide, this.scalar),
    )
    const wide = memory.view.getInt32(this.scalar, true) as CellWide
    const text = wide < CellWide.SpacerTail ? this.grapheme() : ''
    return { wide, text }
  }

  private grapheme(): string {
    const { exports, memory } = this.runtime
    const inline = this.scalar + 8
    const result = exports.ghostty_grid_ref_graphemes(
      this.ref,
      inline,
      inlineGraphemeLength,
      this.scalar,
    )
    const length = memory.view.getUint32(this.scalar, true)
    if (result === GhosttyResult.OutOfSpace) return this.longGrapheme(length)
    assertGhosttyResult('ghostty_grid_ref_graphemes', result)
    return this.decodeGrapheme(inline, length)
  }

  private longGrapheme(length: number): string {
    const { exports, memory } = this.runtime
    const buffer = memory.allocate(length * 4)
    try {
      assertGhosttyResult(
        'ghostty_grid_ref_graphemes',
        exports.ghostty_grid_ref_graphemes(this.ref, buffer, length, this.scalar),
      )
      return this.decodeGrapheme(buffer, memory.view.getUint32(this.scalar, true))
    } finally {
      memory.free(buffer, length * 4)
    }
  }

  private decodeGrapheme(buffer: number, length: number): string {
    const view = this.runtime.memory.view
    let text = ''
    for (let index = 0; index < length; index += 1)
      text += String.fromCodePoint(view.getUint32(buffer + index * 4, true))
    return text
  }

  private resolve(row: number, column: number, ref: number): void {
    this.runtime.memory.view.setUint16(
      this.coordinate + this.coordinateLayout.fields.x!.offset,
      column,
      true,
    )
    this.runtime.memory.view.setUint32(
      this.coordinate + this.coordinateLayout.fields.y!.offset,
      row,
      true,
    )
    this.runtime.memory.view.setUint32(
      ref + this.refLayout.fields.size!.offset,
      this.refLayout.size,
      true,
    )
    assertGhosttyResult(
      'ghostty_terminal_grid_ref(SCREEN)',
      this.runtime.exports.ghostty_terminal_grid_ref(this.terminal.handle, this.point, ref),
    )
  }
}

function clampIndex(value: number, count: number): number {
  if (typeof value !== 'number' || Number.isNaN(value))
    throw createGhosttyError('terminal.readLines', 'Row index must be a number')
  return Math.max(0, Math.min(count, Math.trunc(value)))
}

export function readTerminalLines(
  terminal: GhosttyTerminal,
  start: number,
  end: number,
  options: ReadLinesOptions,
): readonly TerminalLine[] {
  const count = terminal.totalRows
  const first = clampIndex(start, count)
  const last = Math.min(clampIndex(end, count), first + TERMINAL_READ_LINES_MAX_ROWS)
  if (last <= first) return []
  const range = new RowRange(terminal)
  try {
    range.set(first, last)
    // Native trim:false preserves written space-plus-combining graphemes; trim U+0020 per row.
    const rows = (
      readSelectionText(terminal, { unwrap: false, trim: false }, range.selection) ?? ''
    ).split('\n')
    const lines: TerminalLine[] = []
    for (let index = first; index < last; index += 1) {
      const text = rows[index - first] ?? ''
      lines.push({
        text: (options.trimRight ?? true) ? text.replace(/ +$/, '') : text,
        wrapped: range.rowFlag(index, RowData.Wrap),
      })
    }
    return lines
  } finally {
    range.dispose()
  }
}

interface LogicalRows {
  readonly firstRow: number
  readonly lastRow: number
  readonly complete: boolean
}

function logicalRows(
  range: RowRange,
  row: number,
  count: number,
  budget: number,
): LogicalRows | undefined {
  let firstRow = row
  while (firstRow > 0 && range.rowFlag(firstRow, RowData.WrapContinuation)) {
    if (row - firstRow + 1 >= budget) return undefined
    firstRow -= 1
  }
  let lastRow = row
  while (lastRow + 1 < count && range.rowFlag(lastRow + 1, RowData.WrapContinuation)) {
    if (lastRow - firstRow + 1 >= budget) return undefined
    lastRow += 1
  }
  return { firstRow, lastRow, complete: !range.rowFlag(firstRow, RowData.WrapContinuation) }
}

function logicalText(range: RowRange, rows: LogicalRows, columns: number) {
  let text = ''
  let keep = 0
  const cells: TerminalLogicalCell[] = []
  for (let y = rows.firstRow; y <= rows.lastRow; y += 1) {
    for (let x = 0; x < columns; x += 1) {
      const cell = range.cell(y, x)
      if (cell.wide >= CellWide.SpacerTail) continue
      const textStart = text.length
      text += cell.text || ' '
      if (text.length > logicalLineMaxText) return undefined
      cells.push(
        Object.freeze({
          x,
          y,
          width: cell.wide === CellWide.Wide ? 2 : 1,
          textStart,
          textEnd: text.length,
        }),
      )
      if (y < rows.lastRow || cell.text) keep = cells.length
    }
  }
  cells.length = keep
  return { text: text.slice(0, cells.at(-1)?.textEnd ?? 0), cells: Object.freeze(cells) }
}

function logicalDirectories(terminal: GhosttyTerminal, cells: readonly TerminalLogicalCell[]) {
  const lookup = terminal.workingDirectoryLookup()
  const directories: Array<{
    directory: TerminalWorkingDirectorySpan['directory']
    textStart: number
    textEnd: number
  }> = []
  for (const cell of cells) {
    const directory = lookup(cell)
    if (!directory) continue
    const { textStart, textEnd } = cell
    const last = directories.at(-1)
    if (last?.textEnd === textStart && last.directory.uri === directory.uri) {
      last.textEnd = textEnd
      continue
    }
    directories.push({ directory, textStart, textEnd })
  }
  for (const span of directories) Object.freeze(span)
  return Object.freeze(directories)
}

export function readTerminalLogicalLine(
  terminal: GhosttyTerminal,
  row: number,
): TerminalLogicalLine | undefined {
  const count = terminal.totalRows
  if (!Number.isSafeInteger(row) || row < 0 || row >= count) return undefined
  const columns = terminal.size.columns
  const budget = Math.min(TERMINAL_READ_LINES_MAX_ROWS, Math.floor(logicalLineMaxCells / columns))
  const range = new RowRange(terminal)
  try {
    const rows = logicalRows(range, row, count, budget)
    if (!rows) return undefined
    const line = logicalText(range, rows, columns)
    if (!line) return undefined
    return Object.freeze({
      ...rows,
      ...line,
      workingDirectories: logicalDirectories(terminal, line.cells),
    })
  } finally {
    range.dispose()
  }
}
