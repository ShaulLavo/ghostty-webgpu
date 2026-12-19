import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { promptCursorHidden } from '../prompt-cursor.js'
import { TerminalSession } from '../session.js'

const prompt = '\x1b]133;A;redraw=0\x07\x1b[?2004h\x1b]133;P;k=i\x07~ $ \x1b]133;B\x07'
const enter = { code: 'Enter', action: 'press', composing: false, text: '' } as const
let session: TerminalSession

beforeEach(async () => {
  session = await TerminalSession.create()
  vi.useFakeTimers()
})

afterEach(() => {
  session.dispose()
  vi.useRealTimers()
})

function accept() {
  session.write(prompt)
  session.key(enter)
}

it.each(['write', 'writeAndReadGeometry'] as const)(
  '%s publishes the complete output when a clipboard callback transfers its bytes',
  (method) => {
    accept()
    const input = new TextEncoder().encode('\r\n\x1b]52;c;QUJD\x07ABC')
    const before = session.revision
    const renders: number[] = []
    session.on('renderRequest', ({ revision }) => renders.push(revision))
    session.setClipboardWritePolicy(() => {
      structuredClone(input.buffer, { transfer: [input.buffer] })
      return 'success'
    })

    session[method](input)

    expect(input.byteLength).toBe(0)
    expect(session.revision).toBe(before + 1)
    expect(renders).toEqual([before + 1])
    expect(session.readLines(1, 2)[0]?.text).toBe('ABC')
    expect(session[promptCursorHidden]).toBe(false)
  },
)

it('accepts split writes without changing the cursor or delaying its position report', () => {
  const replies: string[] = []
  session.on('data', ({ bytes, origin }) => {
    if (origin === 'reply') replies.push(new TextDecoder().decode(bytes))
  })
  accept()
  session.write('\r')
  expect(session[promptCursorHidden]).toBe(false)
  session.write(new TextEncoder().encode('\n\x1b[?2004l\r'))
  session.writeAndReadGeometry('\x1b[6n')
  expect(replies).toEqual(['\x1b[2;1R'])
  expect(session.cursor).toMatchObject({ x: 0, y: 1, visible: true })
  expect(session[promptCursorHidden]).toBe(true)
  session.write(prompt)
  expect(session[promptCursorHidden]).toBe(false)
})

it.each(['plain $ ', prompt + '\x1b[?1049h', prompt + '\r\n\x1b]133;C\x07'])(
  'leaves unmarked, alternate and running programs alone (%j)',
  (screen) => {
    session.write(screen)
    session.key(enter)
    session.write('\r\n')
    expect(session[promptCursorHidden]).toBe(false)
  },
)

it.each(['\r\n\r\n', '\r\ntext', '\r\n\x1b[?1049h', '\r\n\x1b[?2026h'])(
  'does not hide when the same write includes further output (%j)',
  (output) => {
    accept()
    session.write(new TextEncoder().encode(output))
    expect(session[promptCursorHidden]).toBe(false)
  },
)

it('ignores late echoes and never renews the deadline on control traffic', () => {
  accept()
  vi.advanceTimersByTime(100)
  session.write('\r\n')
  expect(session[promptCursorHidden]).toBe(false)
  accept()
  session.write('\r\n')
  vi.advanceTimersByTime(49)
  session.write('\x1b[?2004l\r')
  expect(session[promptCursorHidden]).toBe(true)
  vi.advanceTimersByTime(1)
  expect(session[promptCursorHidden]).toBe(false)
})

it('does not confuse output or typeahead with a new Enter', () => {
  session.write(prompt)
  session.write('\r\n')
  expect(session[promptCursorHidden]).toBe(false)
  accept()
  session.sendInput('t')
  session.write('\r\n')
  expect(session[promptCursorHidden]).toBe(false)
})

it('drops a pending cursor on resize or reset', () => {
  accept()
  session.write('\r\n')
  session.resize({ columns: session.grid.columns + 1 })
  expect(session[promptCursorHidden]).toBe(false)
  accept()
  session.write('\r\n')
  session.reset()
  expect(session[promptCursorHidden]).toBe(false)
})
