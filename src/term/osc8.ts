import type { TerminalLogicalCell } from '../core/types.js'
import {
  cellIndex,
  logicalViewportRanges,
  type LinkRange,
  type LinkViewportRange,
} from './links.js'
import type { NativeLinkSnapshotSource } from './link-snapshot.js'

export interface Osc8Range extends LinkRange {
  readonly wrapped?: {
    readonly text: string
    readonly viewportRanges: readonly LinkViewportRange[]
  }
}

export function readOsc8Range(
  source: Pick<NativeLinkSnapshotSource, 'linkAt' | 'logicalLineAt' | 'grid'>,
  row: number,
  column: number,
  columns: number,
  uri: string,
  continuations?: Map<number, Osc8Range>,
): Osc8Range | undefined {
  const cached = column === 0 && continuations?.get(row)
  if (cached) return cached
  const { linkAt, grid } = source
  let start = column
  while (start > 0 && linkAt(start - 1, row) === uri) start -= 1
  let end = column
  while (end + 1 < columns && linkAt(end + 1, row) === uri) end += 1
  const range = Object.freeze({ start, end })
  // A wide glyph may leave a spacer at the right margin, absent from the logical line.
  const previous =
    start === 0 &&
    row > 0 &&
    (linkAt(grid.columns - 1, row - 1) === uri ||
      (grid.columns > 1 && linkAt(grid.columns - 2, row - 1) === uri))
  const next = end >= grid.columns - 2 && row + 1 < grid.rows && linkAt(0, row + 1) === uri
  if (!previous && !next) return range
  const logical = source.logicalLineAt?.(row)
  if (!logical || logical.line.firstRow === logical.line.lastRow) return range
  const { cells } = logical.line
  const y = logical.viewportFirstRow + row
  let first = cellIndex(cells, y, start)
  let last = cellIndex(cells, y, end)
  // Ghostty can attach the URI to the spacer itself. Only real cells belong to the label.
  if (cells[last]?.y !== y) {
    if (column === end) return undefined
    last -= 1
    end -= 1
  }
  if (cells[first]?.y !== y || cells[last]?.y !== y) return range
  const matches = (cell: TerminalLogicalCell | undefined) => {
    if (!cell) return false
    const relative = cell.y - logical.viewportFirstRow
    return relative >= 0 && relative < logical.viewportRows && linkAt(cell.x, relative) === uri
  }
  while (matches(cells[first - 1])) first -= 1
  while (matches(cells[last + 1])) last += 1
  if (cells[first]!.y === cells[last]!.y) return Object.freeze({ start, end })
  const textStart = cells[first]!.textStart
  const textEnd = cells[last]!.textEnd
  const wrapped = Object.freeze({
    text: logical.line.text.slice(textStart, textEnd),
    viewportRanges: logicalViewportRanges(logical, textStart, textEnd),
  })
  if (continuations) {
    for (const segment of wrapped.viewportRanges) {
      if (segment.start !== 0) continue
      continuations.set(segment.row, Object.freeze({ start: 0, end: segment.end, wrapped }))
    }
  }
  return Object.freeze({ start, end, wrapped })
}
