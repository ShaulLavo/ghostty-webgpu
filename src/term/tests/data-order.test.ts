import { afterEach, expect, it } from 'vitest'
import { TerminalSession } from '../session.js'

const decoder = new TextDecoder()
const sessions: TerminalSession[] = []
const statusReply = '\x1b[0n'
const positionReply = '\x1b[1;1R'

afterEach(() => {
  for (const session of sessions.splice(0)) session.dispose()
})

async function createSession() {
  const session = await TerminalSession.create()
  sessions.push(session)
  const heard: string[][] = [[], [], []]
  const listen = (index: number, answer: (data: string) => void = () => {}) =>
    session.on('data', ({ bytes }) => {
      const data = decoder.decode(bytes)
      heard[index]!.push(data)
      answer(data)
    })
  return { session, heard, listen }
}

it('keeps replies and input in order for listeners that answer each other', async () => {
  const { session, heard, listen } = await createSession()
  const onReturn: string[][][] = []
  const record = () => onReturn.push(heard.map((events) => events.slice()))
  listen(0, (data) => {
    if (data !== statusReply) return
    session.write('\x1b[6n')
    record()
  })
  listen(1, (data) => {
    if (data !== positionReply) return
    session.sendInput('typed')
    record()
  })
  listen(2)
  session.write('\x1b[5n')
  const all = [statusReply, positionReply, 'typed']
  expect(heard).toEqual([all, all, all])
  expect(onReturn).toEqual([
    [all, all, all],
    [all, all, all],
  ])
})

it('delivers a nested reply before the session is disposed', async () => {
  const { session, heard, listen } = await createSession()
  listen(0)
  listen(1, (data) => {
    if (data !== statusReply) return
    session.write('\x1b[6n')
    session.dispose()
  })
  listen(2)
  session.write('\x1b[5n')
  const all = [statusReply, positionReply]
  expect(heard).toEqual([all, all, all])
})
