import { afterEach, expect, it, vi } from 'vitest'
import { GhosttyResult } from '../abi.js'
import { GhosttyRuntime } from '../runtime.js'
import { NativeSearch } from '../search.js'
import { createRuntimeWithExports } from './runtime-fixture.js'

let runtime: GhosttyRuntime | undefined
let active: NativeSearch | undefined

afterEach(() => {
  active?.dispose()
  active = undefined
  runtime?.dispose()
  runtime = undefined
})

function settle(search: NativeSearch): void {
  search.feed()
  for (let steps = 0; steps < 1000; steps++) {
    const status = search.status
    if (status === 'complete') return
    if (status === 'feed-required') search.feed()
    if (status === 'running') search.tick()
  }
  throw new Error('Native search stopped making progress')
}

async function find(text: string, query: string, columns = 80, rows = 10) {
  runtime = await GhosttyRuntime.create()
  const terminal = runtime.createTerminal({ columns, rows })
  terminal.write(text)
  const search = new NativeSearch(terminal, query)
  active = search
  expect(search.status).toBe('feed-required')
  expect(search.count).toBe(0)
  settle(search)
  return { search, terminal }
}

function span(row: number, start: number, end: number, current = false) {
  return { row, start, end, current }
}

it.each([
  ['x界', '界', span(0, 1, 3)],
  ['\x1b[?2027ha👩‍💻', '👩‍💻', span(0, 1, 3)],
  ['é é', 'é', span(0, 2, 3)],
  ['É é', 'é', span(0, 2, 3)],
  ['aאבג', 'אב', span(0, 1, 3)],
  ['abc a.c', 'a.c', span(0, 4, 7)],
] as const)('reports logical cells for %s matching %s', async (text, query, expected) => {
  const { search } = await find(text, query)
  expect(search.count).toBe(1)
  expect(search.spans()).toEqual([expected])
})

it('matches soft wraps only and clips partially visible matches at both edges', async () => {
  const { search, terminal } = await find(
    '0000abcdEFGHijklMNOPqrstUVWX\r\nend',
    'abcdEFGHijklMNOPqrst',
    8,
    2,
  )
  expect(search.count).toBe(1)
  expect(search.spans()).toEqual([])
  terminal.scrollToTop()
  settle(search)
  expect(search.spans()).toEqual([span(0, 4, 8), span(1, 0, 8)])
  terminal.scrollBy(1)
  settle(search)
  expect(search.spans()).toEqual([span(0, 0, 8), span(1, 0, 8)])
  terminal.scrollBy(1)
  settle(search)
  expect(search.spans()).toEqual([span(0, 0, 8)])
})

it('does not join hard breaks and returns an empty result set', async () => {
  const { search } = await find('abcd\r\nEFGH', 'dE', 4, 2)
  settle(search)
  expect(search.count).toBe(0)
  expect(search.spans()).toEqual([])
})

it('replaces pre-reflow coordinates with the new wrapped range', async () => {
  const { search, terminal } = await find('...abcD', 'abcd', 10, 4)
  expect(search.spans()).toEqual([span(0, 3, 7)])
  terminal.resize({ columns: 5 })
  terminal.scrollToTop()
  settle(search)
  expect(search.spans()).toEqual([span(0, 3, 5), span(1, 0, 2)])
})

it('copies only visible matches from a dense page, even after Wasm memory grows', async () => {
  const { search, terminal } = await find('z'.repeat(80 * 400), 'z')
  expect(search.count).toBe(80 * 400)
  const before = search.spans()
  expect(before).toHaveLength(10)
  expect(before[0]).toEqual(span(0, 0, 80))
  expect(before.at(-1)).toEqual(span(9, 0, 80))
  terminal.runtime.exports.memory.grow(1)
  settle(search)
  expect(search.spans().at(-1)).toEqual(span(9, 0, 80))
  expect(before.at(-1)).toEqual(span(9, 0, 80))
})

it('allows either disposal order and rejects reads after disposal', async () => {
  const { search, terminal } = await find('x', 'x')
  terminal.dispose()
  expect(() => search.feed()).toThrow('disposed')
  expect(() => search.spans()).toThrow('disposed')
  search.dispose()
  search.dispose()
  expect(() => search.count).toThrow('disposed')
  expect(() => search.tick()).toThrow('disposed')
})

it('frees the native handle when setting the query fails', async () => {
  const free = vi.fn()
  runtime = await createRuntimeWithExports('ghostty_search_new', (exports) => {
    const release = exports.ghostty_search_free
    if (typeof release !== 'function') throw new Error('Missing search export')
    return {
      ...exports,
      ghostty_search_set: () => GhosttyResult.OutOfMemory,
      ghostty_search_free(handle: number) {
        free(handle)
        release(handle)
      },
    }
  })
  const terminal = runtime.createTerminal()
  expect(() => new NativeSearch(terminal, 'query')).toThrow('out of memory')
  expect(free).toHaveBeenCalledTimes(1)
})

// Pin qualification: these are observed upstream discrepancies, not desired matching semantics.
// On the pinned 80-column Wasm grid the first page holds 573 rows.
const beforeBoundary = '\r\n'.repeat(572)

it('qualifies the first alternate cell omitted by native navigation', async () => {
  const { search } = await find('\x1b[?1049h\x1b[HX', 'X')
  expect(search.spans()).toEqual([span(0, 0, 1)])
  expect(search.count).toBe(0)
})

it('qualifies reversed active page order across a page split', async () => {
  const { search } = await find(beforeBoundary + 'X\r\nX', 'X')
  expect(search.count).toBe(2)
  expect(search.withMatches(false, (_, at) => [at(0).start.y, at(1).start.y])).toEqual([572, 573])
})

it('qualifies a viewport-only match soft-wrapped between active pages', async () => {
  const { search } = await find(beforeBoundary + ' '.repeat(79) + 'XZ', 'XZ')
  expect(search.spans()).toEqual([span(8, 79, 80), span(9, 0, 1)])
  expect(search.count).toBe(0)
})

it('qualifies duplicate native history results when a wrapped page overlaps the active area', async () => {
  const { search } = await find('X' + beforeBoundary + 'a'.repeat(81) + '\r\n'.repeat(10), 'X')
  expect(search.count).toBe(2)
  expect(search.withMatches(false, (_, at) => [at(0), at(1)])).toEqual([
    { start: { x: 0, y: 0 }, end: { x: 0, y: 0 } },
    { start: { x: 0, y: 0 }, end: { x: 0, y: 0 } },
  ])
})

it('reads indexed screen coordinates lazily, including wide tails and offscreen matches', async () => {
  const { search, terminal } = await find('X界\r\n' + 'a\r\n'.repeat(700) + ' X界', 'x界')
  expect(search.withMatches(true, (length) => length)).toBe(1)
  const oldest = search.withMatches(false, (length, at) => {
    expect(length).toBe(2)
    expect(at(0)).toEqual({ start: { x: 1, y: 701 }, end: { x: 3, y: 701 } })
    expect(() => at(length)).toThrow(RangeError)
    return at(1)
  })
  terminal.write('changed')
  expect(oldest).toEqual({ start: { x: 0, y: 0 }, end: { x: 2, y: 0 } })
})

it('invalidates match readers and frees scratch on exceptional exits', async () => {
  const { search, terminal } = await find('foo', 'foo')
  const { memory } = terminal.runtime
  const scratch = memory.borrow(1)
  memory.release(scratch, 1)
  const at = search.withMatches(false, (_, read) => read)
  expect(() => at(0)).toThrow(RangeError)
  expect(() => search.withMatches(true, (_, read) => read(-1))).toThrow(RangeError)
  expect(memory.borrow(1)).toBe(scratch)
  memory.release(scratch, 1)
  expect(search.spans()).toEqual([span(0, 0, 3)])
})
