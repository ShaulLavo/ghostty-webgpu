import type { TerminalLogicalCell } from '../core/types.js'
import type { LinkRange, LogicalLinkRange, ProjectedLogicalLinkLine } from './links.js'

export interface Osc8Range extends LinkRange {
  readonly wrapped?: LogicalLinkRange
}

type LinkAt = (column: number, row: number) => string | undefined

function cellIndex(cells: readonly TerminalLogicalCell[], y: number, column: number) {
  let low = 0
  let high = cells.length
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    const cell = cells[mid]!
    if (cell.y < y || (cell.y === y && cell.x + cell.width <= column)) low = mid + 1
    else high = mid
  }
  return low
}

export function readOsc8Range(
  linkAt: LinkAt,
  row: number,
  column: number,
  columns: number,
  uri: string,
  logical: ProjectedLogicalLinkLine | null | undefined,
  continuations?: Map<number, Osc8Range>,
): Osc8Range {
  const cached = column === 0 && continuations?.get(row)
  if (cached) return cached
  let start = column
  while (start > 0 && linkAt(start - 1, row) === uri) start -= 1
  let end = column
  while (end + 1 < columns && linkAt(end + 1, row) === uri) end += 1
  const range = Object.freeze({ start, end })
  if (!logical || logical.line.firstRow === logical.line.lastRow) return range
  // A wide glyph may leave a spacer at the right margin, absent from the logical line.
  if (start > 0 && end < columns - 2) return range
  const { cells } = logical.line
  const y = logical.viewportFirstRow + row
  let first = cellIndex(cells, y, start)
  let last = cellIndex(cells, y, end)
  if (cells[first]?.y !== y || cells[last]?.y !== y) return range
  const matches = (cell: TerminalLogicalCell | undefined) => {
    if (!cell) return false
    const relative = cell.y - logical.viewportFirstRow
    return relative >= 0 && relative < logical.viewportRows && linkAt(cell.x, relative) === uri
  }
  while (matches(cells[first - 1])) first -= 1
  while (matches(cells[last + 1])) last += 1
  if (cells[first]!.y === cells[last]!.y) return range
  const wrapped = Object.freeze({
    textStart: cells[first]!.textStart,
    textEnd: cells[last]!.textEnd,
  })
  if (continuations) {
    for (let index = first; index <= last; index += 1) {
      const cell = cells[index]!
      if (cells[index + 1]?.y === cell.y && index !== last) continue
      if (cell.y === cells[first]!.y && cells[first]!.x !== 0) continue
      continuations.set(
        cell.y - logical.viewportFirstRow,
        Object.freeze({ start: 0, end: cell.x + cell.width - 1, wrapped }),
      )
    }
  }
  return Object.freeze({ start, end, wrapped })
}
