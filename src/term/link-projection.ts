import type { TerminalLogicalCell } from '../core/types.js'
import type { LinkLineSnapshot, LinkViewportRange, ProjectedLogicalLinkLine } from './links.js'

export function cellIndex(cells: readonly TerminalLogicalCell[], y: number, column: number) {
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

function firstCellEndingAfter(cells: readonly TerminalLogicalCell[], offset: number): number {
  let low = 0
  let high = cells.length
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    if (cells[mid]!.textEnd <= offset) low = mid + 1
    else high = mid
  }
  return low
}

export function logicalViewportRanges(
  logical: ProjectedLogicalLinkLine,
  start: number,
  end: number,
): readonly LinkViewportRange[] {
  const { cells } = logical.line
  const ranges: Array<{ row: number; start: number; end: number }> = []
  const first = Math.max(
    firstCellEndingAfter(cells, start),
    cellIndex(cells, logical.viewportFirstRow, 0),
  )
  for (let index = first; index < cells.length; index += 1) {
    const cell = cells[index]!
    if (cell.textStart >= end) break
    const row = cell.y - logical.viewportFirstRow
    if (row >= logical.viewportRows) break
    const last = ranges.at(-1)
    const endColumn = cell.x + cell.width - 1
    if (last?.row === row) {
      last.end = endColumn
      continue
    }
    ranges.push({ row, start: cell.x, end: endColumn })
  }
  for (const range of ranges) Object.freeze(range)
  return Object.freeze(ranges)
}

export function logicalLocation(
  logical: ProjectedLogicalLinkLine,
  row: number,
  textStart: number,
  textEnd: number,
) {
  const ranges = logicalViewportRanges(logical, textStart, textEnd)
  const segment = ranges.find((span) => span.row === row)
  if (!segment) return undefined
  return {
    range: { start: segment.start, end: segment.end },
    row,
    text: logical.line.text.slice(textStart, textEnd),
    ...(ranges.length > 1 ? { viewportRanges: ranges } : {}),
  }
}

// Custom renderers can submit a different row while providers still need native context.
export function matchesWrappedRow(
  logical: ProjectedLogicalLinkLine,
  row: number,
  line: LinkLineSnapshot,
) {
  const { cells, firstRow, lastRow, text } = logical.line
  if (firstRow === lastRow) return false
  const y = logical.viewportFirstRow + row
  const first = cellIndex(cells, y, 0)
  const last = cellIndex(cells, y + 1, 0) - 1
  if (first > last) return false
  const native = text.slice(cells[first]!.textStart, cells[last]!.textEnd)
  return native.trimEnd() === line.text.trimEnd()
}
