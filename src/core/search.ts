import { CellData, CellWide, GhosttyResult, PointTag } from './abi.js'
import { assertGhosttyResult, createGhosttyError } from './error.js'
import { fieldOffset, requireLayout } from './memory.js'
import type { GhosttyTerminal } from './terminal.js'
import type { TerminalSize } from './types.js'

const SearchData = {
  Status: 1,
  TotalMatches: 3,
  SelectedIndex: 4,
  SelectedMatch: 5,
  Matches: 6,
  ViewportMatches: 7,
} as const
const needleOption = 1
const statusNames = ['running', 'feed-required', 'complete'] as const
const scalarBytes = Uint32Array.BYTES_PER_ELEMENT

/** Copied, inclusive screen coordinates, including the tail of a wide final cell. */
export type SearchHit = {
  readonly start: { x: number; y: number }
  readonly end: { x: number; y: number }
}

type MatchReader<T> = (length: number, at: (i: number) => SearchHit) => T

interface SearchSpan {
  readonly row: number
  readonly start: number
  readonly end: number
  readonly current: boolean
}

function appendSpans(
  spans: SearchSpan[],
  hit: SearchHit,
  selected: SearchHit | undefined,
  offset: number,
  size: TerminalSize,
): void {
  const first = hit.start.y - offset
  const last = hit.end.y - offset
  if (last < 0 || first >= size.rows) return
  const current =
    selected?.start.y === hit.start.y &&
    selected.start.x === hit.start.x &&
    selected.end.y === hit.end.y &&
    selected.end.x === hit.end.x
  const bottom = Math.min(last, size.rows - 1)
  for (let row = Math.max(first, 0); row <= bottom; row++) {
    const start = row === first ? hit.start.x : 0
    const end = row === last ? Math.min(hit.end.x + 1, size.columns) : size.columns
    spans.push({ row, start, end, current })
  }
}

function createSearch(terminal: GhosttyTerminal, query: string): number {
  const { memory, layouts, exports } = terminal.runtime
  const string = requireLayout(layouts, 'GhosttyString')
  const out = memory.allocate(string.size)
  let handle = 0
  try {
    assertGhosttyResult('ghostty_search_new', exports.ghostty_search_new(0, out, terminal.handle))
    handle = memory.takeOpaque(out, 'ghostty_search_new')
    memory.withBytes(query, (pointer, length) => {
      memory.view.setUint32(out + fieldOffset(string, 'ptr'), pointer, true)
      memory.view.setUint32(out + fieldOffset(string, 'len'), length, true)
      assertGhosttyResult(
        'ghostty_search_set',
        exports.ghostty_search_set(handle, needleOption, out),
      )
    })
    return handle
  } catch (error) {
    if (handle) exports.ghostty_search_free(handle)
    throw error
  } finally {
    memory.free(out, string.size)
  }
}

/** Feed after terminal changes and after navigation before reading viewport matches. */
export class NativeSearch {
  private readonly runtime
  private readonly buffer
  private readonly selection
  private readonly coordinate
  private handle: number

  constructor(
    private readonly terminal: GhosttyTerminal,
    query: string,
  ) {
    this.runtime = terminal.runtime
    const { layouts } = this.runtime
    this.buffer = requireLayout(layouts, 'GhosttySelectionBuffer')
    this.selection = requireLayout(layouts, 'GhosttySelection')
    this.coordinate = requireLayout(layouts, 'GhosttyPointCoordinate')
    this.handle = createSearch(terminal, query)
  }

  private get active(): number {
    if (!this.handle) throw createGhosttyError('search', 'The search has been disposed')
    void this.terminal.handle
    return this.handle
  }

  feed(): void {
    assertGhosttyResult(
      'ghostty_search_feed',
      this.runtime.exports.ghostty_search_feed(this.active),
    )
  }

  tick(): void {
    assertGhosttyResult(
      'ghostty_search_tick',
      this.runtime.exports.ghostty_search_tick(this.active, 0),
    )
  }

  get status(): (typeof statusNames)[number] {
    const status = statusNames[this.scalar(SearchData.Status)]
    if (!status) throw createGhosttyError('ghostty_search_get', 'Unknown search status')
    return status
  }

  get count(): number {
    return this.scalar(SearchData.TotalMatches)
  }

  get index(): number | null {
    return this.scalar(SearchData.SelectedIndex)
  }

  next(): void {
    const result = this.runtime.exports.ghostty_search_select_next(this.active)
    if (result !== GhosttyResult.NoValue) assertGhosttyResult('ghostty_search_select_next', result)
  }

  previous(): void {
    const result = this.runtime.exports.ghostty_search_select_prev(this.active)
    if (result !== GhosttyResult.NoValue) assertGhosttyResult('ghostty_search_select_prev', result)
  }

  dispose(): void {
    if (!this.handle) return
    this.runtime.exports.ghostty_search_free(this.handle)
    this.handle = 0
  }

  private scalar(data: typeof SearchData.Status | typeof SearchData.TotalMatches): number
  private scalar(data: typeof SearchData.SelectedIndex): number | null
  private scalar(data: number): number | null {
    const handle = this.active
    const { exports, memory } = this.runtime
    const out = memory.borrow(scalarBytes)
    try {
      const result = exports.ghostty_search_get(handle, data, out)
      if (data === SearchData.SelectedIndex && result === GhosttyResult.NoValue) return null
      assertGhosttyResult('ghostty_search_get', result)
      return memory.view.getUint32(out, true)
    } finally {
      memory.release(out, scalarBytes)
    }
  }

  spans(): readonly SearchSpan[] {
    const selected = this.selectedHit()
    const size = this.terminal.size
    const { offset } = this.terminal.scrollbar
    return this.withMatches(true, (length, at) => {
      const spans: SearchSpan[] = []
      for (let i = 0; i < length; i++) appendSpans(spans, at(i), selected, offset, size)
      return spans
    })
  }

  /** Read synchronously without mutating the terminal or search. Only copied hits may escape. */
  withMatches<T>(viewport: boolean, read: MatchReader<T>): T {
    const handle = this.active
    const { memory, exports } = this.runtime
    const data = viewport ? SearchData.ViewportMatches : SearchData.Matches
    const buffer = memory.borrow(this.buffer.size)
    try {
      const result = exports.ghostty_search_get(handle, data, buffer)
      if (result !== GhosttyResult.OutOfSpace) assertGhosttyResult('ghostty_search_get', result)
      const count = memory.view.getUint32(buffer + fieldOffset(this.buffer, 'len'), true)
      return this.readMatches(data, buffer, count, read)
    } finally {
      memory.release(buffer, this.buffer.size)
    }
  }

  private readMatches<T>(data: number, buffer: number, count: number, read: MatchReader<T>): T {
    const { memory, exports } = this.runtime
    const bytes = count * this.selection.size
    let matches = count ? memory.allocateRaw(bytes) : 0
    try {
      if (matches) {
        memory.view.setUint32(buffer + fieldOffset(this.buffer, 'ptr'), matches, true)
        memory.view.setUint32(buffer + fieldOffset(this.buffer, 'cap'), count, true)
        assertGhosttyResult(
          'ghostty_search_get',
          exports.ghostty_search_get(this.handle, data, buffer),
        )
      }
      // The buffer descriptor is dead now. Reuse it as scratch for coordinates and cells.
      return read(count, (i) => {
        if (!matches || !Number.isInteger(i) || i < 0 || i >= count)
          throw new RangeError('Search match is unavailable')
        return this.hit(matches + i * this.selection.size, buffer)
      })
    } finally {
      if (matches) memory.free(matches, bytes)
      matches = 0
    }
  }

  private selectedHit(): SearchHit | undefined {
    const handle = this.active
    const { exports, memory } = this.runtime
    const length = this.coordinate.size + this.selection.size
    const scratch = memory.borrow(length)
    const selected = scratch + this.coordinate.size
    try {
      const result = exports.ghostty_search_get(handle, SearchData.SelectedMatch, selected)
      if (result === GhosttyResult.NoValue) return undefined
      assertGhosttyResult('ghostty_search_get(SELECTED_MATCH)', result)
      return this.hit(selected, scratch)
    } finally {
      memory.release(scratch, length)
    }
  }

  private hit(match: number, scratch: number): SearchHit {
    const last = match + fieldOffset(this.selection, 'end')
    const start = this.point(match + fieldOffset(this.selection, 'start'), scratch)
    const end = this.point(last, scratch)
    const { exports, memory } = this.runtime
    assertGhosttyResult('ghostty_grid_ref_cell', exports.ghostty_grid_ref_cell(last, scratch))
    const cell = memory.view.getBigUint64(scratch, true)
    assertGhosttyResult(
      'ghostty_cell_get(WIDE)',
      exports.ghostty_cell_get(cell, CellData.Wide, scratch),
    )
    if (memory.view.getInt32(scratch, true) === CellWide.Wide) end.x++
    return { start, end }
  }

  private point(ref: number, out: number) {
    const { exports, memory } = this.runtime
    assertGhosttyResult(
      'ghostty_terminal_point_from_grid_ref(SCREEN)',
      exports.ghostty_terminal_point_from_grid_ref(this.terminal.handle, ref, PointTag.Screen, out),
    )
    return {
      x: memory.view.getUint16(out + fieldOffset(this.coordinate, 'x'), true),
      y: memory.view.getUint32(out + fieldOffset(this.coordinate, 'y'), true),
    }
  }
}
