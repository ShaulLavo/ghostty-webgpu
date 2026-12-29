import type { SearchHit } from './search.js'
import type { TerminalSize } from './types.js'

export interface SearchSpan {
  readonly row: number
  readonly start: number
  readonly end: number
  readonly current: boolean
}

function firstVisible(length: number, at: (i: number) => SearchHit, offset: number): number {
  let first = 0
  let last = length
  while (first < last) {
    const mid = Math.floor((first + last) / 2)
    if (at(mid).end.y < offset) first = mid + 1
    else last = mid
  }
  return first
}

function sameHit(hit: SearchHit, selected: SearchHit | undefined): boolean {
  return (
    selected?.start.y === hit.start.y &&
    selected.start.x === hit.start.x &&
    selected.end.y === hit.end.y &&
    selected.end.x === hit.end.x
  )
}

export function viewportSpans(
  length: number,
  at: (i: number) => SearchHit,
  selected: SearchHit | undefined,
  offset: number,
  size: TerminalSize,
): readonly SearchSpan[] {
  const spans: SearchSpan[] = []
  const { columns, rows } = size
  const limit = columns * rows
  let start = 0
  let end = 0
  let current = false
  function flush(): void {
    while (start < end) {
      const row = Math.floor(start / columns)
      const edge = Math.min(end, (row + 1) * columns)
      spans.push(Object.freeze({ row, start: start % columns, end: edge - row * columns, current }))
      start = edge
    }
  }

  // Union touching ranges before splitting at row boundaries. Long overlapping
  // needles can otherwise emit thousands of copies of the same visible row.
  for (let i = firstVisible(length, at, offset); i < length; i++) {
    const hit = at(i)
    const left = Math.max(0, (hit.start.y - offset) * columns + hit.start.x)
    if (left >= limit) break
    const right = Math.min(limit, (hit.end.y - offset) * columns + hit.end.x + 1)
    const active = sameHit(hit, selected)
    if (left > end || current !== active) {
      flush()
      start = left
      current = active
    }
    end = right
  }
  flush()
  return Object.freeze(spans)
}
