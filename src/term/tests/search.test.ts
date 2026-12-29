import { afterEach, expect, it, vi } from 'vitest'
import { TerminalSession } from '../session.js'
import { SearchPhase, type TerminalSearchEvent } from '../search-types.js'

const sessions: TerminalSession[] = []
afterEach(() => {
  for (const session of sessions.splice(0)) session.dispose()
})

async function create() {
  const session = await TerminalSession.create({
    appearance: { grid: { columns: 80, rows: 10 }, scrollbackByteLimit: 64_000_000 },
  })
  sessions.push(session)
  return session
}

function result(session: TerminalSession, action: () => void) {
  return new Promise<TerminalSearchEvent>((resolve, reject) => {
    const errors = session.on('error', ({ cause }) => reject(cause))
    const listener = session.on('search', (event) => {
      if (event.phase === SearchPhase.searching) return
      listener.dispose()
      errors.dispose()
      resolve(event)
    })
    action()
  })
}

it('navigates both ways through history without replacing the selection', async () => {
  const session = await create()
  session.write('Hit\r\n' + 'a\r\n'.repeat(572) + 'hit\r\n' + 'b\r\n'.repeat(800) + 'HIT')
  session.selectRange({ x: 0, y: 0 }, { x: 2, y: 0 })
  const selected = session.getSelection()
  expect(selected).toBe('Hit')
  const first = await result(session, () => session.search('hit'))
  expect(first).toMatchObject({
    phase: 'complete',
    count: 3,
    index: 0,
    spans: [{ row: 9, start: 0, end: 3, current: true }],
  })
  for (const index of [1, 2, 0]) {
    const next = await result(session, () => session.searchNext())
    expect(next.index).toBe(index)
    expect(next.spans.some((span) => span.current)).toBe(true)
  }
  for (const index of [2, 1, 0]) {
    const previous = await result(session, () => session.searchPrevious())
    expect(previous.index).toBe(index)
    expect(previous.spans.some((span) => span.current)).toBe(true)
  }
  expect(await result(session, () => session.clearSearch())).toMatchObject({
    phase: 'idle',
    count: 0,
    spans: [],
  })
  expect(session.getSelection()).toBe(selected)
})

it('coalesces replacement and follows reflow and alternate-screen transitions', async () => {
  const session = await create()
  session.write(' '.repeat(79) + 'XY')
  const events: TerminalSearchEvent[] = []
  session.on('search', (event) => events.push(event))
  const first = await result(session, () => {
    session.search('old')
    session.search('xy')
  })
  // A slice can yield a progress event before the replacement finishes.
  expect(events.every((event) => event.query === 'xy')).toBe(true)
  expect(events.filter((event) => event.phase !== SearchPhase.searching)).toEqual([first])
  expect(first.phase).toBe(SearchPhase.complete)
  expect(first.spans.map((span) => span.row)).toEqual([0, 1])
  const resized = await result(session, () => session.resize({ ...session.grid, columns: 90 }))
  expect(resized.spans).toEqual([{ row: 0, start: 79, end: 81, current: true }])
  const alt = await result(session, () => session.write('\x1b[?1049h\x1b[Hxy xy'))
  expect(alt).toMatchObject({ alternateScreen: true, count: 2 })
  const primary = await result(session, () => session.write('\x1b[?1049l'))
  expect(primary).toMatchObject({ alternateScreen: false, count: 1 })
  expect((await result(session, () => session.reset())).phase).toBe('idle')
})

it('resumes on the native synchronized-output timeout with no subsequent write', async () => {
  const session = await create()
  session.write('x')
  await result(session, () => session.search('x'))
  const events: TerminalSearchEvent[] = []
  session.on('search', (event) => events.push(event))
  session.write('\x1b[?2026hx')
  session.searchNext()
  await vi.waitFor(() => expect(events.length).toBeGreaterThan(0), { timeout: 10000 })
  expect(session.renderState.renderHeld).toBe(false)
  expect(events[0]).toMatchObject({ count: 2, index: 1 })
})

it('limits oversized queries explicitly and releases a live scan on dispose', async () => {
  const session = await create()
  const limited = await result(session, () => session.search('界'.repeat(1500)))
  expect(limited).toMatchObject({ phase: 'limited', count: 0, index: null, spans: [] })
  session.search('other')
  session.dispose()
  expect(() => session.searchNext()).toThrow('disposed')
})

it('keeps sessions independent and settles on the exact count after streaming long wraps', async () => {
  const a = await create()
  const b = await create()
  a.write(('abc'.repeat(500) + 'target').repeat(1500))
  b.write('target')
  const settled = result(a, () => a.search('target'))
  const other = result(b, () => b.search('target'))
  for (let i = 0; i < 8; i++) {
    a.write('z'.repeat(50000) + 'target')
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  expect((await other).count).toBe(1)
  await settled
  const final = await result(a, () => a.write('target'))
  expect(final.count).toBe(1509)
  expect(final.spans.some((span) => span.current)).toBe(true)
})

it('bounds highlight transfer for overlapping matches and keeps the current hit distinct', async () => {
  const session = await create()
  session.write('a'.repeat(800))
  const first = await result(session, () => session.search('a'.repeat(161)))
  expect(first.count).toBe(640)
  expect(first.spans.filter((span) => span.current)).toEqual([
    { row: 7, start: 79, end: 80, current: true },
    { row: 8, start: 0, end: 80, current: true },
    { row: 9, start: 0, end: 80, current: true },
  ])
  expect(first.spans.length).toBeLessThanOrEqual(13)
})

it('keeps the requested history index through a partial refresh after navigation', async () => {
  const session = await create()
  const crlf = '\r\n'
  session.write(
    'XZ' + crlf.repeat(100) + 'XZ' + crlf.repeat(19954) + ' '.repeat(79) + 'XZ' + crlf.repeat(9),
  )
  const first = await result(session, () => session.search('XZ'))
  expect(first).toMatchObject({ count: 3, index: 0 })
  // Advance the slice clock deterministically so the next refresh yields before row 100.
  let clock = 0
  const now = vi.spyOn(performance, 'now').mockImplementation(() => (clock += 0.6))
  try {
    const next = await result(session, () => session.searchNext())
    expect(session.scrollbar.offset).toBe(100)
    expect(next).toMatchObject({ count: 3, index: 1 })
    expect(next.spans).toContainEqual({ row: 0, start: 0, end: 2, current: true })
    const oldest = await result(session, () => session.searchNext())
    expect(oldest.index).toBe(2)
    expect(session.scrollbar.offset).toBe(0)
    const previous = await result(session, () => session.searchPrevious())
    expect(previous.index).toBe(1)
    expect(previous.spans).toContainEqual({ row: 0, start: 0, end: 2, current: true })
  } finally {
    now.mockRestore()
  }
})
