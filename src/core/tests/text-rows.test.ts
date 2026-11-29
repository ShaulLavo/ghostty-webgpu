import { afterEach, describe, expect, it, vi } from 'vitest'
import { GhosttyResult, RenderStateDirty } from '../abi.js'
import { plainRowSource } from '../plain-text-row.js'
import { GhosttyRuntime } from '../runtime.js'
import { TextRowReader } from '../text-row-reader.js'
import type { RenderRow, RenderTextRow } from '../types.js'

let runtime: GhosttyRuntime | undefined

afterEach(() => {
  vi.restoreAllMocks()
  runtime?.dispose()
  runtime = undefined
})

function equivalentTextRows(rows: readonly RenderRow[]): readonly RenderTextRow[] {
  return rows.map((row) => {
    const cells = row.cells.map((cell) => cell.text)
    const continuations = row.cells.map((cell) => cell.continuation)
    let text = ''
    for (const cell of row.cells) text += cell.continuation ? '' : cell.text || ' '
    return { y: row.y, text, cells, continuations }
  })
}

function materialize(rows: readonly RenderTextRow[]): readonly RenderTextRow[] {
  return rows.map(({ y, text, cells, continuations }) => ({ y, text, cells, continuations }))
}

function countNumericAllocations<T extends Uint8ArrayConstructor | Uint32ArrayConstructor>(
  constructor: T,
  onAllocation: () => void,
): T {
  return new Proxy(constructor, {
    construct(target, args, newTarget) {
      if (typeof args[0] === 'number') onAllocation()
      return Reflect.construct(target, args, newTarget)
    },
  })
}

function observedWords(words: Uint32Array, onRead: () => void): Uint32Array {
  return new Proxy(words, {
    get(target, property) {
      if (typeof property === 'string' && /^\d+$/.test(property)) onRead()
      const value = Reflect.get(target, property, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}

function countedWordViews(
  length: number,
  onAllocation: () => void,
  onRead: () => void,
): Uint32ArrayConstructor {
  return new Proxy(Uint32Array, {
    construct(target, args, newTarget) {
      if (typeof args[0] === 'number') onAllocation()
      const words = Reflect.construct(target, args, newTarget)
      return args[2] === length ? observedWords(words, onRead) : words
    },
  })
}

describe('text-only render rows', () => {
  it('advances snapshotVersion on damaged updates and preserves it across reads and clean updates', async () => {
    runtime = await GhosttyRuntime.create()
    const terminal = runtime.createTerminal({ columns: 10, rows: 2 })
    const state = runtime.createRenderState(terminal)
    expect(state.snapshotVersion).toBe(0)
    expect(state.update()).toBe(RenderStateDirty.Full)
    expect(state.snapshotVersion).toBe(1)
    state.readRows()
    state.readTextRows()
    state.readCursor()
    expect(state.snapshotVersion).toBe(1)
    state.acknowledge()
    expect(state.snapshotVersion).toBe(1)
    expect(state.update()).toBe(RenderStateDirty.False)
    expect(state.snapshotVersion).toBe(1)
    terminal.write('changed')
    expect(state.snapshotVersion).toBe(1)
    expect(state.update()).not.toBe(RenderStateDirty.False)
    expect(state.snapshotVersion).toBe(2)
    state.readRows({ packed: true })
    state.readTextRows({ dirtyOnly: true })
    state.acknowledge()
    expect(state.snapshotVersion).toBe(2)
    expect(state.update()).toBe(RenderStateDirty.False)
    expect(state.snapshotVersion).toBe(2)
  })

  it('reads an immutable empty snapshot before update and rejects disposed state', async () => {
    runtime = await GhosttyRuntime.create()
    const state = runtime.createRenderState(runtime.createTerminal())
    const rows = state.readTextRows()
    expect(rows).toEqual([])
    expect(Object.isFrozen(rows)).toBe(true)
    state.dispose()
    expect(() => state.readTextRows()).toThrowError(
      expect.objectContaining({ operation: 'render_state' }),
    )
  })

  it('matches full native rows for Unicode, wrapping, styles, and screen transitions', async () => {
    runtime = await GhosttyRuntime.create()
    const terminal = runtime.createTerminal({ columns: 17, rows: 5 })
    const state = runtime.createRenderState(terminal)
    const texts = [
      'plain',
      'é',
      'é',
      ' ́',
      '界',
      '👩‍💻',
      '👨‍👩‍👧‍👦',
      '𐐀',
      '🏳️‍🌈',
      '🇺🇦',
      '👍🏽',
      '❤️',
      'x' + '́'.repeat(80),
      ' ',
    ]
    let seed = 0x283
    const random = (limit: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return seed % limit
    }
    for (let screen = 0; screen < 20; screen += 1) {
      terminal.write('\x1b[?2027h\x1b[0m\x1b[2J\x1b[H')
      for (const value of texts) {
        terminal.write(
          `\x1b[${random(5) + 1};${random(17) + 1}H\x1b[1;3;4;7;38;2;10;20;30;48;5;123m${value}`,
        )
      }
      terminal.write('\x1b[5;17H界')
      if (screen % 2 === 0) terminal.selectAll()
      else terminal.clearSelection()
      state.update()
      expect(materialize(state.readTextRows())).toEqual(equivalentTextRows(state.readRows()))
      state.acknowledge()
    }
    for (const sequence of [
      '\x1b[?1049h👩‍💻界é',
      '\x1b[?1049l',
      '\x1b[0m\x1b[H\x1b[2J',
      'first\r\nsecond\r\nthird\r\nfourth\r\nfifth\r\nsixth',
    ]) {
      terminal.write(sequence)
      state.update()
      expect(materialize(state.readTextRows())).toEqual(equivalentTextRows(state.readRows()))
    }
    terminal.scrollToTop()
    state.update()
    expect(materialize(state.readTextRows())).toEqual(equivalentTextRows(state.readRows()))
    terminal.scrollToBottom()
    state.update()
    expect(materialize(state.readTextRows())).toEqual(equivalentTextRows(state.readRows()))
  })

  it('batches ASCII row text while preserving lazy cells across later native updates', async () => {
    runtime = await GhosttyRuntime.create()
    const terminal = runtime.createTerminal({ columns: 80, rows: 3 })
    const state = runtime.createRenderState(terminal)
    terminal.write('first plain row\r\nsecond plain row\r\nthird plain row')
    state.update()
    const expected = equivalentTextRows(state.readRows())
    const decode = vi.spyOn(String, 'fromCodePoint')
    const batch = vi.spyOn(TextDecoder.prototype, 'decode')
    const rows = state.readTextRows()
    const calls = decode.mock.calls.length
    const batches = batch.mock.calls.length
    decode.mockRestore()
    batch.mockRestore()
    expect(calls).toBeLessThanOrEqual(rows.length)
    expect(batches).toBeLessThanOrEqual(1)
    expect(rows.map((row) => row.text)).toEqual(expected.map((row) => row.text))
    terminal.write('\x1b[H\x1b[2Jchanged')
    state.update()
    state.readTextRows()
    runtime.exports.memory.grow(1)
    expect(materialize(rows)).toEqual(expected)
    expect(structuredClone(rows)).toEqual(expected)
  })

  it.each([
    { text: 'plain prefix then ASCII', allocations: 1 },
    { text: 'plain prefix then é', allocations: 0 },
    { text: 'plain prefix then 日本語', allocations: 0 },
  ])('allocates ASCII storage only for ASCII packets ($text)', async ({ text, allocations }) => {
    runtime = await GhosttyRuntime.create()
    const grid = { columns: 80, rows: 3 }
    const cellCount = grid.columns * grid.rows
    const terminal = runtime.createTerminal(grid)
    const state = runtime.createRenderState(terminal)
    terminal.write('é界')
    state.update()
    state.readTextRows()
    terminal.write(`\x1b[H\x1b[2J${text}`)
    state.update()
    const expected = equivalentTextRows(state.readRows())
    const extract = vi.spyOn(runtime.bridgeFunctions, 'bridge_read_text_rows')
    let scratchAllocations = 0
    let bitmapAllocations = 0
    let wordReads = 0
    vi.stubGlobal(
      'Uint8Array',
      countNumericAllocations(Uint8Array, () => (scratchAllocations += 1)),
    )
    vi.stubGlobal(
      'Uint32Array',
      countedWordViews(
        cellCount * 3,
        () => (bitmapAllocations += 1),
        () => (wordReads += 1),
      ),
    )
    let rows: readonly RenderTextRow[]
    try {
      rows = state.readTextRows()
      state.readTextRows()
    } finally {
      vi.unstubAllGlobals()
    }
    expect(runtime.memory.view.getUint32(extract.mock.calls[0]![6] + 32, true)).toBe(0)
    // The second read finds every row unchanged, so only the first builds a blank bitmap.
    expect({ scratchAllocations, bitmapAllocations }).toEqual({
      scratchAllocations: allocations,
      bitmapAllocations: allocations,
    })
    // Each read compares every borrowed cell once; nothing else reads the native view.
    expect(wordReads).toBe(cellCount * 2)
    const codepointMask = runtime.memory.view.getUint32(extract.mock.calls[0]![6] + 36, true)
    expect((codepointMask & ~0x7f) === 0).toBe(allocations === 1)
    expect(materialize(rows)).toEqual(expected)
    terminal.write('\x1b[H\x1b[2Jchanged')
    state.update()
    state.readTextRows()
    runtime.exports.memory.grow(1)
    expect(structuredClone(rows)).toEqual(expected)
  })

  it('uses native grapheme records without allocating an ASCII bitmap', async () => {
    runtime = await GhosttyRuntime.create()
    const terminal = runtime.createTerminal({ columns: 40, rows: 3 })
    const state = runtime.createRenderState(terminal)
    terminal.write('日本語 👩‍💻 é\r\n界 👨‍👩‍👧‍👦')
    state.update()
    const expected = equivalentTextRows(state.readRows())
    state.readTextRows()
    let allocations = 0
    vi.stubGlobal(
      'Uint32Array',
      countNumericAllocations(Uint32Array, () => (allocations += 1)),
    )
    let rows: readonly RenderTextRow[]
    try {
      rows = state.readTextRows()
    } finally {
      vi.unstubAllGlobals()
    }
    expect(allocations).toBe(0)
    expect(materialize(rows)).toEqual(expected)
    terminal.write('\x1b[H\x1b[2Jchanged')
    state.update()
    state.readTextRows()
    runtime.exports.memory.grow(1)
    expect(structuredClone(rows)).toEqual(expected)
  })

  it('filters requested and dirty rows without updating or acknowledging the state', async () => {
    runtime = await GhosttyRuntime.create()
    const terminal = runtime.createTerminal({ columns: 10, rows: 4 })
    const state = runtime.createRenderState(terminal)
    terminal.write('first\r\nsecond')
    state.update()
    state.acknowledge()
    terminal.write('\x1b[3;1Hthird')
    expect(state.readTextRows({ dirtyOnly: true })).toEqual([])
    expect(state.readTextRows()[2]!.text).toBe(' '.repeat(10))
    state.update()
    const dirty = state.dirty
    const dirtyRows = state.readRows({ dirtyOnly: true }).map((row) => row.y)
    const options = { dirtyOnly: true, rows: new Set([-1, 0, 2, 4, 1.5, NaN]) }
    expect(materialize(state.readTextRows(options))).toEqual(
      equivalentTextRows(state.readRows(options)),
    )
    expect(state.readTextRows(options).map((row) => row.y)).toEqual([2])
    expect(state.dirty).toBe(dirty)
    expect(state.readRows({ dirtyOnly: true }).map((row) => row.y)).toEqual(dirtyRows)
    expect(state.readTextRows({ rows: new Set() })).toEqual([])
    expect(state.readTextRows({ rows: new Set([0, 2]) }).map((row) => row.y)).toEqual([0, 2])
    expect(state.acknowledge()).toBe(dirtyRows.length)
    expect(state.readTextRows({ dirtyOnly: true })).toEqual([])
  })

  it('keeps lazy immutable cell arrays owned across growth, reader reuse, resize, and disposal', async () => {
    runtime = await GhosttyRuntime.create()
    const terminal = runtime.createTerminal({ columns: 12, rows: 3 })
    const state = runtime.createRenderState(terminal)
    terminal.write('\x1b[?2027h\x1b[1;38;2;10;20;30m👩‍💻界é')
    state.update()
    const expected = equivalentTextRows(state.readRows())
    const from = vi.spyOn(Array, 'from')
    const rows = state.readTextRows()
    const eagerArrays = from.mock.calls.length
    from.mockRestore()
    expect(eagerArrays).toBe(0)
    expect(Object.isFrozen(rows)).toBe(true)
    for (const row of rows) {
      expect(Object.isFrozen(row)).toBe(true)
      expect(typeof Object.getOwnPropertyDescriptor(row, 'cells')?.get).toBe('function')
      expect(typeof Object.getOwnPropertyDescriptor(row, 'continuations')?.get).toBe('function')
    }
    runtime.exports.memory.grow(1)
    terminal.resize({ columns: 30, rows: 5 })
    terminal.write('\x1b[Hchanged')
    state.update()
    state.readTextRows()
    terminal.resize({ columns: 4, rows: 1 })
    state.update()
    state.readTextRows()
    state.dispose()
    terminal.dispose()
    runtime.dispose()
    expect(materialize(rows)).toEqual(expected)
    for (const row of rows) {
      expect(Object.isFrozen(row.cells)).toBe(true)
      expect(Object.isFrozen(row.continuations)).toBe(true)
      expect(row.cells).toBe(row.cells)
      expect(row.continuations).toBe(row.continuations)
    }
  })

  it('uses compact text records and retries the grapheme pool once without full-row extraction', async () => {
    runtime = await GhosttyRuntime.create()
    const terminal = runtime.createTerminal({ columns: 10, rows: 3 })
    const state = runtime.createRenderState(terminal)
    terminal.write('\x1b[?2027he' + '́'.repeat(60))
    state.update()
    const full = vi.spyOn(runtime.bridgeFunctions, 'bridge_read_rows')
    const text = runtime.bridgeFunctions.bridge_read_text_rows
    let calls = 0
    let rowStride = 0
    let cellBytes = 0
    runtime.bridgeFunctions.bridge_read_text_rows = (...args) => {
      calls += 1
      const pointer = args[6]
      const view = runtime!.memory.view
      rowStride = (view.getUint32(pointer + 12, true) - view.getUint32(pointer, true)) / 3
      cellBytes = view.getUint32(pointer + 16, true) * 3 * 4
      return text(...args)
    }
    const rows = state.readTextRows()
    expect(calls).toBe(2)
    expect(full).not.toHaveBeenCalled()
    expect(rowStride).toBe(12)
    expect(cellBytes).toBe(10 * 3 * 12)
    expect(rows[0]!.cells[0]).toBe('e' + '́'.repeat(60))
    calls = 0
    expect(materialize(state.readTextRows())).toEqual(materialize(rows))
    expect(calls).toBe(1)
  })

  it.each([
    { name: 'ASCII', lines: ['plain row', 'second row'] },
    { name: 'non-ASCII', lines: ['blocks ▀▄ é', '日本語 wide'] },
  ])('keeps owned $name rows when a redraw changes only colours', async ({ lines }) => {
    runtime = await GhosttyRuntime.create()
    const terminal = runtime.createTerminal({ columns: 16, rows: 3 })
    const state = runtime.createRenderState(terminal)
    const read = () => {
      state.update()
      const rows = state.readTextRows()
      state.acknowledge()
      return rows
    }
    terminal.write(lines.join('\r\n'))
    const first = read()
    terminal.write(`\x1b[H\x1b[31m${lines[0]}\r\n\x1b[48;2;1;2;3m${lines[1]}\x1b[0m`)
    const recoloured = read()
    expect(recoloured).not.toBe(first)
    expect(recoloured.map((row) => row.y)).toEqual([0, 1, 2])
    for (const y of [0, 1, 2]) expect(recoloured[y]).toBe(first[y])
    terminal.write('\x1b[2;1Hchanged')
    const changed = read()
    expect(changed[0]).toBe(first[0])
    expect(changed[1]).not.toBe(first[1])
    expect(changed[1]!.text.startsWith('changed')).toBe(true)
    expect(materialize(changed)).toEqual(equivalentTextRows(state.readRows()))
    // Restoring the old characters builds a new row: only the latest read is retained.
    terminal.write(`\x1b[2;1H\x1b[2K${lines[1]}`)
    const restored = read()
    expect(restored[1]).not.toBe(first[1])
    expect(materialize(restored)).toEqual(materialize(first))
  })

  it('marks rows of single code units as plain and leaves wide or clustered rows unmarked', async () => {
    runtime = await GhosttyRuntime.create()
    const terminal = runtime.createTerminal({ columns: 8, rows: 4 })
    const state = runtime.createRenderState(terminal)
    terminal.write('ab d\r\n▀▄ é\r\n界\r\n\x1b[?2027h👩‍💻')
    state.update()
    const rows = state.readTextRows()
    const blanks = (row: RenderTextRow) => {
      const source = plainRowSource(row)
      return source && Array.from(row.text, (_, column) => source.blank(column))
    }
    // The space typed inside a row is a real cell; cells never written are blank.
    expect(blanks(rows[0]!)).toEqual([false, false, false, false, true, true, true, true])
    expect(blanks(rows[1]!)).toEqual([false, false, false, false, true, true, true, true])
    expect(blanks(rows[2]!)).toBeUndefined()
    expect(blanks(rows[3]!)).toBeUndefined()
    expect(materialize(rows)).toEqual(equivalentTextRows(state.readRows()))
    terminal.write('\x1b[2J\x1b[Hascii only')
    state.update()
    const ascii = state.readTextRows()
    expect(blanks(ascii[0]!)).toEqual([false, false, false, false, false, false, false, false])
    expect(blanks(ascii[3]!)).toEqual(Array.from({ length: 8 }, () => true))
    expect(materialize(ascii)).toEqual(equivalentTextRows(state.readRows()))
  })

  it.each([
    { name: 'non-ASCII', fill: '▀', edit: '▄' },
    { name: 'clustered', fill: '▀', edit: 'é' },
    { name: 'ASCII', fill: 'x', edit: 'y' },
  ])(
    'allocates one row of storage when a full read finds one changed $name row',
    async ({ fill, edit }) => {
      runtime = await GhosttyRuntime.create()
      const grid = { columns: 200, rows: 60 }
      const terminal = runtime.createTerminal(grid)
      const state = runtime.createRenderState(terminal)
      const rowsOf = (count: number) => Array.from({ length: count }, () => fill.repeat(200))
      terminal.write(`\x1b[?2027h\x1b[?7l${rowsOf(60).join('\r\n')}`)
      state.update()
      state.readTextRows()
      state.acknowledge()
      // Every buffer a kept row can pin is created here, so their sum bounds what the final
      // viewport retains. One row at a time must not cost one full packet per row.
      let allocated = 0
      const slice = Uint32Array.prototype.slice
      const sliced = vi.spyOn(Uint32Array.prototype, 'slice').mockImplementation(function (
        this: Uint32Array,
        ...args
      ) {
        const copy = slice.apply(this, args)
        allocated += copy.byteLength
        return copy
      })
      vi.stubGlobal(
        'Uint32Array',
        new Proxy(Uint32Array, {
          construct(target, args, newTarget) {
            const array = Reflect.construct(target, args, newTarget) as Uint32Array
            if (typeof args[0] === 'number') allocated += array.byteLength
            return array
          },
        }),
      )
      let rows: readonly RenderTextRow[] = []
      try {
        for (let y = 0; y < grid.rows; y += 1) {
          terminal.write(`\x1b[${y + 1};200H${edit}`)
          state.update()
          rows = state.readTextRows()
          state.acknowledge()
        }
      } finally {
        vi.unstubAllGlobals()
        sliced.mockRestore()
      }
      const viewportBytes = grid.columns * grid.rows * 3 * 4
      expect(allocated).toBeLessThanOrEqual(viewportBytes * 2)
      expect(rows.every((row) => row.text.endsWith(edit))).toBe(true)
      expect(materialize(rows)).toEqual(equivalentTextRows(state.readRows()))
    },
  )

  it('rebuilds rows after a resize and keeps recoloured grapheme clusters', async () => {
    runtime = await GhosttyRuntime.create()
    const terminal = runtime.createTerminal({ columns: 12, rows: 2 })
    const state = runtime.createRenderState(terminal)
    const read = () => {
      state.update()
      const rows = state.readTextRows()
      state.acknowledge()
      return rows
    }
    terminal.write('stable')
    const narrow = read()
    terminal.resize({ columns: 20, rows: 2 })
    const wide = read()
    expect(wide[0]).not.toBe(narrow[0])
    expect(wide[0]!.text).toBe('stable'.padEnd(20))
    expect(materialize(wide)).toEqual(equivalentTextRows(state.readRows()))
    terminal.write('\x1b[?2027h\x1b[2;1H👩‍💻 cluster')
    const clustered = read()
    terminal.write('\x1b[2;1H\x1b[32m👩‍💻 cluster\x1b[0m')
    const recoloured = read()
    expect(recoloured[1]).toBe(clustered[1])
    expect(materialize(recoloured)).toEqual(equivalentTextRows(state.readRows()))
    // A different cluster of the same length in the same cells is a different row.
    terminal.write('\x1b[2;1H👨‍💻 cluster')
    const swapped = read()
    expect(swapped[1]).not.toBe(clustered[1])
    expect(swapped[1]!.cells[0]).toBe('👨‍💻')
    expect(materialize(swapped)).toEqual(equivalentTextRows(state.readRows()))
    terminal.write('\x1b[2;1H\x1b[2Kplain again')
    expect(materialize(read())).toEqual(equivalentTextRows(state.readRows()))
  })

  it.each([
    { columns: 0, rows: 2 },
    { columns: 4, rows: 1 },
  ])('reports row/cell capacity shortfalls (%j)', async (grid) => {
    runtime = await GhosttyRuntime.create()
    const terminal = runtime.createTerminal({ columns: 4, rows: 2 })
    const state = runtime.createRenderState(terminal)
    let handles: number[] = []
    const text = runtime.bridgeFunctions.bridge_read_text_rows
    runtime.bridgeFunctions.bridge_read_text_rows = (...args) => {
      handles = args
      return text(...args)
    }
    terminal.write('test')
    state.update()
    state.readTextRows()
    const reader = new TextRowReader(runtime)
    try {
      expect(() => reader.read(handles[0]!, handles[1]!, handles[2]!, grid, {})).toThrowError(
        expect.objectContaining({
          operation: 'bridge_read_text_rows',
          result: GhosttyResult.OutOfSpace,
        }),
      )
    } finally {
      reader.dispose()
    }
  })
})
