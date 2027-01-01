import { afterEach, describe, expect, it } from 'vitest'
import { SerializeStateDeferredError } from '../../core/error.js'
import { TerminalSession } from '../session.js'
import type { TerminalSessionOptions } from '../types.js'

const decoder = new TextDecoder()

const sessions: TerminalSession[] = []

afterEach(() => {
  for (const session of sessions.splice(0).toReversed()) session.dispose()
})

async function createSession(options: TerminalSessionOptions = {}): Promise<TerminalSession> {
  const session = await TerminalSession.create(options)
  sessions.push(session)
  return session
}

describe('TerminalSession state', () => {
  it.each(['immediate', 'deferred'])(
    'keeps primary file directories through alternate-screen clear (%s)',
    async (timing) => {
      const session = await createSession({ appearance: { grid: { columns: 12, rows: 3 } } })
      session.write('\x1b]7;file:///a\x07a.ts\r\n\x1b]7;file:///b\x07b.ts\r\n3\r\n4')
      const original = [session.readLogicalLine(0), session.readLogicalLine(1)]
      expect(original[0]?.workingDirectories[0]?.directory.uri).toBe('file:///a')
      expect(original[1]?.workingDirectories[0]?.directory.uri).toBe('file:///b')
      session.write('\x1b[?1049h\x1b[Halt')
      if (timing === 'deferred') session.write('\x1b[3')
      session.clear()
      if (timing === 'deferred') session.write('1m')
      expect(session.readLines(0, 1)[0]?.text).toBe('')
      session.write('\x1b[?1049l')
      expect([session.readLogicalLine(0), session.readLogicalLine(1)]).toEqual(original)
    },
  )

  it('keeps the state it relays for scroll events off its public members', async () => {
    const session = await createSession()
    expect('scrollState' in session).toBe(false)
  })

  it('restores a serialized session with its grid and stays silent', async () => {
    const source = await createSession({ appearance: { grid: { columns: 30, rows: 5 } } })
    source.write('history\r\n\u001b[c\u001b[?1049h\u001b[>3ualternate')
    const replies: Uint8Array[] = []
    const view = await createSession({ state: source.serializeState() })
    view.on('data', ({ bytes }) => replies.push(bytes))
    view.write(' more')
    source.write(' more')

    expect(view.grid).toMatchObject({ columns: 30, rows: 5 })
    expect(view.alternateScreen).toBe(true)
    expect(view.readLines(0, 5)).toEqual(source.readLines(0, 5))
    expect(view.cursor).toEqual(source.cursor)
    expect(replies).toEqual([])
  })

  it('resizes a restored session to a requested grid', async () => {
    const source = await createSession({ appearance: { grid: { columns: 30, rows: 5 } } })
    source.write('a line long enough to reflow when the grid narrows')
    const view = await createSession({
      appearance: { grid: { columns: 12 } },
      state: source.serializeState(),
    })

    expect(view.grid).toMatchObject({ columns: 12, rows: 5 })
    expect(view.readLines(0, 5).map((line) => line.text)).toEqual([
      'a line long',
      'enough to re',
      'flow when th',
      'e grid narro',
      'ws',
    ])
  })

  it('honors a requested column count after DECCOLM widened the source', async () => {
    const source = await createSession({ appearance: { grid: { columns: 80, rows: 24 } } })
    source.write('\u001b[?40h\u001b[?3h')
    expect(source.geometry().columns).toBe(132)
    const view = await createSession({
      appearance: { grid: { columns: 80 } },
      state: source.serializeState(),
    })

    expect(view.geometry()).toMatchObject({ columns: 80, rows: 24 })
    expect(view.grid).toMatchObject({ columns: 80, rows: 24 })
  })

  it('defers while a clear waits, then restores the cleared screen like the full stream', async () => {
    const grid = { columns: 20, rows: 4 }
    const source = await createSession({ appearance: { grid }, serializable: true })
    source.write('old\u001b[3')
    source.clear()
    let reason: unknown
    try {
      source.serializeState()
    } catch (error) {
      reason = error instanceof SerializeStateDeferredError ? error.reason : error
    }
    expect(reason).toBe('pending-clear')
    source.write('1mnext')
    const view = await createSession({ state: source.serializeState() })
    const reference = await createSession({ appearance: { grid } })
    reference.write('old\u001b[3')
    reference.clear()
    reference.write('1mnext')
    const replies = (session: TerminalSession): string[] => {
      const seen: string[] = []
      session.on('data', ({ bytes }) => seen.push(decoder.decode(bytes)))
      session.write('\u001bP$qm\u001b\\\u001b[6n')
      return seen
    }

    expect(view.readLines(0, 4)).toEqual(reference.readLines(0, 4))
    expect(view.readLines(0, 1)[0]?.text).toBe('next')
    expect(view.cursor).toEqual(reference.cursor)
    expect(replies(view)).toEqual(replies(reference))
  })

  it('defers a snapshot from a synchronous clipboard policy as reentrant', async () => {
    const reasons: unknown[] = []
    const session: TerminalSession = await createSession({
      clipboardWrite: () => {
        try {
          session.serializeState()
        } catch (error) {
          reasons.push(error instanceof SerializeStateDeferredError ? error.reason : error)
        }
        return 'success'
      },
    })
    session.write('\u001b]52;c;eA==\u0007')

    expect(reasons).toEqual(['reentrant'])
  })

  it('keeps the restored colors, cursor defaults and scrollback budget', async () => {
    const base = await createSession()
    const theme = { ...base.appearance.theme, foreground: { b: 0x38, g: 0x22, r: 0x0c } }
    const source = await createSession({
      appearance: { cursor: { blink: true, style: 'bar' }, scrollbackLimit: 15, theme },
    })
    const view = await createSession({ state: source.serializeState() })
    const replies: string[] = []
    view.on('data', ({ bytes }) => replies.push(decoder.decode(bytes)))
    view.write('\u001b]10;?\u0007')

    expect(replies.join('')).toContain('rgb:0c0c/2222/3838')
    expect(view.appearance.theme.foreground).toEqual(theme.foreground)
    expect(view.appearance.cursor).toEqual({ blink: true, style: 'bar' })
    expect(view.appearance.scrollbackLimit).toBe(source.appearance.scrollbackLimit)
    expect(view.appearance.scrollbackLimit).not.toBeUndefined()
  })

  it('lets explicit appearance options override the restored state', async () => {
    const source = await createSession({ appearance: { cursor: { style: 'bar' } } })
    const view = await createSession({
      appearance: { cursor: { style: 'underline' }, scrollbackLimit: 40 },
      state: source.serializeState(),
    })

    expect(view.appearance.cursor.style).toBe('underline')
    expect(view.appearance.scrollbackLimit).toBe(40)
  })

  it('delivers a custom OSC split across a snapshot attempt exactly once', async () => {
    const source = await createSession({ serializable: true })
    source.subscribeCustomOsc(7400)
    const payloads: string[] = []
    source.on('customOSC', ({ payload }) => payloads.push(decoder.decode(payload)))
    source.write('\u001b]7400;status=bu')
    expect(() => source.serializeState()).toThrow(SerializeStateDeferredError)
    source.write('sy\u0007')
    const view = await createSession({ serializable: true, state: source.serializeState() })
    view.subscribeCustomOsc(7400)
    const restored: string[] = []
    view.on('customOSC', ({ payload }) => restored.push(decoder.decode(payload)))
    view.write('more')

    expect(payloads).toEqual(['status=busy'])
    expect(restored).toEqual([])
  })
})
