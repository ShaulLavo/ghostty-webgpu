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
  expect(search.index).toBeNull()
  settle(search)
  return { search, terminal }
}

function span(row: number, start: number, end: number, current = false) {
  return { row, start, end, current }
}

it('wraps in both directions, preserving the terminal selection and copied spans', async () => {
  const { search, terminal } = await find('FOO foo\r\nfOo', 'foo')
  terminal.selectAll()
  const selection = terminal.getSelection()
  expect(selection).toBe('FOO foo\nfOo')
  const before = search.spans()
  expect(search.count).toBe(3)
  search.next()
  settle(search)
  expect(search.index).toBe(0)
  expect(search.spans()).toEqual([span(0, 0, 3), span(0, 4, 7), span(1, 0, 3, true)])
  search.previous()
  settle(search)
  expect(search.index).toBe(2)
  expect(search.spans()[0]).toEqual(span(0, 0, 3, true))
  search.next()
  settle(search)
  expect(search.index).toBe(0)
  expect(terminal.getSelection()).toBe(selection)
  search.dispose()
  terminal.dispose()
  expect(before).toEqual([span(0, 0, 3), span(0, 4, 7), span(1, 0, 3)])
})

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
  search.next()
  settle(search)
  expect(search.spans()).toEqual([span(0, 4, 8, true), span(1, 0, 8, true)])
  terminal.scrollBy(1)
  settle(search)
  expect(search.spans()).toEqual([span(0, 0, 8, true), span(1, 0, 8, true)])
  terminal.scrollBy(1)
  settle(search)
  expect(search.spans()).toEqual([span(0, 0, 8, true)])
})

it('does not join hard breaks and navigates an empty result set safely', async () => {
  const { search } = await find('abcd\r\nEFGH', 'dE', 4, 2)
  search.next()
  search.previous()
  settle(search)
  expect(search.count).toBe(0)
  expect(search.index).toBeNull()
  expect(search.spans()).toEqual([])
})

it('resumes primary selection after switching screens and reflects rewrites', async () => {
  const { search, terminal } = await find('X X', 'X')
  search.next()
  terminal.write('\x1b[?1049h\x1b[H X')
  settle(search)
  expect(search.count).toBe(1)
  expect(search.index).toBeNull()
  expect(search.spans()).toEqual([span(0, 1, 2)])
  terminal.write('\x1b[?1049l')
  settle(search)
  expect(search.count).toBe(2)
  expect(search.index).toBe(0)
  expect(search.spans()).toEqual([span(0, 0, 1), span(0, 2, 3, true)])
  terminal.write('\r   ')
  settle(search)
  expect(search.count).toBe(0)
  expect(search.index).toBeNull()
  expect(search.spans()).toEqual([])
})

it('replaces pre-reflow coordinates with the new wrapped range', async () => {
  const { search, terminal } = await find('...abcD', 'abcd', 10, 4)
  expect(search.spans()).toEqual([span(0, 3, 7)])
  search.next()
  terminal.resize({ columns: 5 })
  terminal.scrollToTop()
  settle(search)
  expect(search.index).toBeNull()
  expect(search.spans()).toEqual([span(0, 3, 5), span(1, 0, 2)])
})

it('reveals a history hit and releases it on eviction', async () => {
  const { search, terminal } = await find('find\r\n' + 'z\r\n'.repeat(700), 'find')
  expect(search.count).toBe(1)
  expect(search.spans()).toEqual([])
  search.next()
  settle(search)
  expect(terminal.scrollbar.offset).toBe(0)
  expect(search.spans()).toEqual([span(0, 0, 4, true)])
  terminal.scrollToBottom()
  terminal.setScrollbackLimit(10)
  terminal.write('y\r\n'.repeat(2100))
  settle(search)
  expect(search.count).toBe(0)
  expect(search.index).toBeNull()
  expect(search.spans()).toEqual([])
})

it('copies only visible matches from a dense page, even after Wasm memory grows', async () => {
  const { search, terminal } = await find('z'.repeat(80 * 400), 'z')
  expect(search.count).toBe(80 * 400)
  const before = search.spans()
  expect(before).toHaveLength(800)
  expect(before[0]).toEqual(span(0, 0, 1))
  expect(before.at(-1)).toEqual(span(9, 79, 80))
  terminal.runtime.exports.memory.grow(1)
  search.next()
  settle(search)
  expect(search.spans().at(-1)).toEqual(span(9, 79, 80, true))
  expect(before.at(-1)).toEqual(span(9, 79, 80))
})

it('allows either disposal order and rejects reads after disposal', async () => {
  const { search, terminal } = await find('x', 'x')
  search.next()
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
  search.next()
  expect(search.index).toBeNull()
})

it('qualifies reversed active page order across a page split', async () => {
  const { search } = await find(beforeBoundary + 'X\r\nX', 'X')
  expect(search.count).toBe(2)
  search.next()
  settle(search)
  expect(search.index).toBe(0)
  expect(search.spans()).toEqual([span(8, 0, 1, true), span(9, 0, 1)])
  search.next()
  settle(search)
  expect(search.index).toBe(1)
  expect(search.spans()).toEqual([span(8, 0, 1), span(9, 0, 1, true)])
})

it('qualifies a viewport-only match soft-wrapped between active pages', async () => {
  const { search } = await find(beforeBoundary + ' '.repeat(79) + 'XZ', 'XZ')
  expect(search.spans()).toEqual([span(8, 79, 80), span(9, 0, 1)])
  expect(search.count).toBe(0)
  search.next()
  expect(search.index).toBeNull()
})

it('qualifies duplicate native history results when a wrapped page overlaps the active area', async () => {
  const { search } = await find('X' + beforeBoundary + 'a'.repeat(81) + '\r\n'.repeat(10), 'X')
  expect(search.count).toBe(2)
  for (const index of [0, 1]) {
    search.next()
    settle(search)
    expect(search.index).toBe(index)
    expect(search.spans()).toEqual([span(0, 0, 1, true)])
  }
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
