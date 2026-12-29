import { expect, it, onTestFinished, vi } from 'vitest'
import { TERMINAL_READ_LINES_MAX_ROWS } from '../grid-text.js'
import { GhosttyRuntime } from '../runtime.js'
import { SearchBoundary } from '../search-boundary.js'
import type { SearchHit } from '../search.js'
import type { GhosttyTerminal } from '../terminal.js'

const crlf = '\r\n'
// The pinned Wasm grid holds 573 rows on its first 80-column page.
const lastRow = crlf.repeat(572)
const lastCell = lastRow + ' '.repeat(79)
const toTop = crlf.repeat(9)

function* retainedRows(terminal: GhosttyTerminal) {
  const count = terminal.lineCount()
  for (let start = 0; start < count; start += TERMINAL_READ_LINES_MAX_ROWS) {
    yield* terminal.readLines(start, count, { trimRight: false })
  }
}

// The fixture alphabet is ASCII plus 界. Each string offset maps to one cell or a wide pair.
function fullScan(terminal: GhosttyTerminal, query: string): SearchHit[] {
  const { columns } = terminal.size
  const positions: number[] = []
  let text = ''
  let y = 0
  for (const line of retainedRows(terminal)) {
    let offset = y * columns
    for (const character of line.text) {
      positions.push(offset)
      offset += character === '界' ? 2 : 1
    }
    text += line.text
    y++
    if (line.wrapped) continue
    text += '\n'
    positions.push(offset)
  }
  const point = (offset: number) => ({ x: offset % columns, y: Math.floor(offset / columns) })
  const haystack = text.toLowerCase()
  const needle = query.toLowerCase()
  const hits: SearchHit[] = []
  for (let i = haystack.indexOf(needle); i >= 0; i = haystack.indexOf(needle, i + 1)) {
    const last = i + needle.length - 1
    const end = positions[last]! + (text[last] === '界' ? 1 : 0)
    hits.push({ start: point(positions[i]!), end: point(end) })
  }
  return hits
}

function advance(search: SearchBoundary, steps: number): void {
  for (let i = 0; i < steps && search.native.status !== 'complete'; i++) search.step()
}

async function fixture(query: string) {
  const runtime = await GhosttyRuntime.create()
  const terminal = runtime.createTerminal({ columns: 80, rows: 10 })
  terminal.setScrollbackByteLimit(20_000_000)
  const search = new SearchBoundary(terminal, query)
  onTestFinished(() => {
    search.dispose()
    runtime.dispose()
  })

  function write(text: string): void {
    terminal.write(text)
    search.refresh()
  }

  function check() {
    const { offset } = terminal.scrollbar
    advance(search, 1000)
    expect(search.native.status).toBe('complete')
    const hits = fullScan(terminal, query)
    expect(search.count).toBe(hits.length)
    const length = hits.length
    expect(Array.from({ length }, (_, i) => search.at(i))).toEqual(hits.toReversed())
    expect(Array.from({ length }, (_, i) => search.at(length - 1 - i))).toEqual(hits)
    expect(terminal.scrollbar.offset).toBe(offset)
    return hits
  }

  return { terminal, search, write, check }
}

it('frees the origin point when a search restart cannot allocate its handle slot', async () => {
  const { terminal, search, write, check } = await fixture('X')
  write('X')
  terminal.resize({ columns: 81 })
  const { memory } = terminal.runtime
  const allocate = vi.spyOn(memory, 'allocate')
  const free = vi.spyOn(memory, 'free')
  vi.spyOn(memory, 'allocateOpaque').mockImplementationOnce(() => {
    throw new RangeError('out of memory')
  })
  expect(() => search.refresh()).toThrow(/out of memory/)
  const allocations = allocate.mock.calls.map(([size], i) => [
    allocate.mock.results[i]!.value,
    size,
  ])
  expect(free.mock.calls).toEqual(allocations)
  vi.restoreAllMocks()
  search.refresh()
  expect(check()).toHaveLength(1)
})

it('keeps a match exactly once when output moves the active page before the next step', async () => {
  const { write, check } = await fixture('X')
  write(lastRow + 'X' + toTop)
  write(crlf)
  expect(check()).toEqual([{ start: { x: 0, y: 572 }, end: { x: 0, y: 572 } }])
})

it.each([0, 80])(
  'refreshes an editable suffix after %i intervening wrapped cells',
  async (cells) => {
    const query = 'X' + 'a'.repeat(cells) + 'Z'
    const { write, check } = await fixture(query)
    write(lastCell + query + toTop)
    const original = check()
    expect(original).toEqual([{ start: { x: 79, y: 572 }, end: { x: 0, y: 573 + cells / 80 } }])
    write('\x1b[HY')
    expect(check()).toEqual([])
    write('\x1b[HZ')
    expect(check()).toEqual(original)
  },
)

it.each([
  { before: 'Z', after: 'Y', initial: 1, final: 0 },
  { before: 'Y', after: 'Z', initial: 0, final: 1 },
])(
  'keeps the edit to $after when the suffix scrolls into history before refresh',
  async ({ before, after, initial, final }) => {
    const { write, check } = await fixture('XZ')
    write(lastCell + 'X' + before + toTop)
    expect(check()).toHaveLength(initial)
    write('\x1b[H' + after + '\x1b[10;1H' + crlf)
    expect(check()).toHaveLength(final)
  },
)

it('tracks long wrapped bursts crossing multiple pages between steps', async () => {
  const { write, search, check } = await fixture('xz')
  write('XZ' + crlf.repeat(4_000) + 'X')
  advance(search, 1)
  write('z' + 'a'.repeat(80 * 1200) + 'XZ')
  write('b'.repeat(80 * 600) + 'X')
  advance(search, 2)
  write('Z')
  expect(check()).toHaveLength(4)
})

it('counts history once when a wrapped page overlaps the active area', async () => {
  const { write, check } = await fixture('X')
  write('X' + lastRow + 'a'.repeat(81) + crlf.repeat(10))
  expect(check()).toEqual([{ start: { x: 0, y: 0 }, end: { x: 0, y: 0 } }])
})

it('counts overlapping matches on either side of a page split and with history disabled', async () => {
  const { terminal, search, write, check } = await fixture('xx')
  write(lastRow + ' '.repeat(78) + 'xXxX')
  expect(check()).toHaveLength(3)
  write(toTop)
  expect(check()).toHaveLength(3)
  terminal.setScrollbackByteLimit(0)
  search.refresh()
  expect(check()).toHaveLength(1)
  write('\x1b[HXXX')
  expect(check()).toHaveLength(2)
})

function randomNumbers(seed: number) {
  return (limit: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return (seed >>> 8) % limit
  }
}

it.each([
  { seed: 0x51caf, query: 'xz', end: 1 },
  { seed: 0x771ca, query: 'x界', end: 2 },
])(
  'agrees with a full scan through output, edits, screen switches, reflow and eviction ($query)',
  async ({ seed, query, end }) => {
    const random = randomNumbers(seed)
    const { terminal, search, write, check } = await fixture(query)
    const words = ['z', 'X', '界', 'X界', 'xz', '界XZ', 'x' + crlf + 'Z', query.toUpperCase()]
    function burst(count: number) {
      for (let i = 0; i < count; i++) {
        const prefix = 'a'.repeat(random(150)) + '界'.repeat(random(5))
        const word = words[random(words.length)]!
        write(prefix + word + crlf.repeat(random(3)))
        advance(search, random(4))
      }
    }

    write(query + crlf.repeat(3900) + query)
    burst(12)
    check()
    for (let i = 0; i < 5; i++) {
      write(crlf.repeat(510 + random(110)))
      advance(search, random(3))
      burst(5)
      write('\x1b[' + (random(10) + 1) + ';1H' + words[random(words.length)]!)
      check()
    }

    const row = random(500)
    terminal.scrollToRow(row)
    search.refresh()
    const primary = check()
    expect(terminal.scrollbar.offset).toBe(row)
    write('\x1b[?1049h\x1b[H' + query)
    expect(check()).toEqual([{ start: { x: 0, y: 0 }, end: { x: end, y: 0 } }])
    burst(8)
    check()
    write('\x1b[?1049l')
    expect(check()).toEqual(primary)

    for (const columns of [43, 112]) {
      terminal.resize({ columns })
      search.refresh()
      check()
      burst(5)
      check()
    }

    terminal.setScrollbackLimit(1200)
    search.refresh()
    const before = terminal.lineCount()
    write(crlf.repeat(3000) + query)
    expect(terminal.lineCount()).toBeLessThan(before + 3000)
    expect(check()).toHaveLength(1)
    burst(8)
    check()
  },
)
