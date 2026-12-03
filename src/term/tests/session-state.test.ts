import { afterEach, describe, expect, it } from 'vitest'
import { TerminalSession } from '../session.js'
import type { TerminalSessionOptions } from '../types.js'

const sessions: TerminalSession[] = []

afterEach(() => {
  for (const session of sessions.splice(0).reverse()) session.dispose()
})

async function createSession(options: TerminalSessionOptions = {}): Promise<TerminalSession> {
  const session = await TerminalSession.create(options)
  sessions.push(session)
  return session
}

describe('TerminalSession state', () => {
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
})
