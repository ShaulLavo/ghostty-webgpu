import { afterEach, expect, it } from 'vitest'
import { TerminalSession } from '../session.js'

const decoder = new TextDecoder()
const sessions: TerminalSession[] = []
const csi = '\u001b['
const title = '\u001b]0;go\u0007'
const schemeQuery = `${csi}?996n`
const dark = `${csi}?997;1n`
const light = `${csi}?997;2n`

afterEach(() => {
  for (const session of sessions.splice(0)) session.dispose()
})

async function createSession() {
  const grid = { cellHeight: 16, cellWidth: 8, columns: 20, pixelRatio: 1, rows: 4 }
  const session = await TerminalSession.create({ appearance: { colorScheme: 'light', grid } })
  sessions.push(session)
  const replies: string[] = []
  session.on('data', ({ bytes }) => replies.push(decoder.decode(bytes)))
  return { replies, session }
}

it.each([
  { type: 'title', signal: title },
  { type: 'bell', signal: '\u0007' },
] as const)('answers an older scheme query before a change from a $type listener', async (c) => {
  const { replies, session } = await createSession()
  session.write(`${csi}?2031h`)
  session.on(c.type, () => session.setColorScheme('dark'))
  session.write(c.signal + schemeQuery)
  expect(replies).toEqual([light, dark])
})

it('answers an older size query before the report of a nested resize', async () => {
  const { replies, session } = await createSession()
  session.write(`${csi}?2048h`)
  replies.length = 0
  session.on('title', () => session.resize({ columns: 30 }))
  session.on('resize', () => session.sendInput('z'))
  session.write(`${title}${csi}18t`)
  expect(replies).toEqual([`${csi}8;4;20t`, `${csi}48;4;30;64;240t`, 'z'])
})

it('publishes a nested reply before the nested write returns', async () => {
  const { replies, session } = await createSession()
  const seen: string[][] = []
  session.on('title', () => {
    session.write(`${csi}5n`)
    seen.push(replies.slice())
  })
  session.write(`${title}${csi}c${csi}6n`)
  expect(seen).toEqual([[replies[0], `${csi}1;1R`, `${csi}0n`]])
  expect(replies).toHaveLength(3)
})

it('keeps replies in order through nested listeners of different kinds', async () => {
  const { replies, session } = await createSession()
  session.on('title', () => session.write(`\u0007${csi}2;2H${csi}6n`))
  session.on('bell', () => session.write(`${csi}5n`))
  session.write(`${title}${csi}3;3H${csi}6n`)
  expect(replies).toEqual([`${csi}3;3R`, `${csi}2;2R`, `${csi}0n`])
})

it('delivers bells and titles around a reply in the order of the write', async () => {
  const { session } = await createSession()
  const events: string[] = []
  session.on('bell', () => {
    events.push('bell')
    session.write(`${csi}5n`)
  })
  session.on('title', () => events.push('title'))
  session.on('data', ({ bytes }) => events.push(decoder.decode(bytes)))
  session.write(`\u0007${csi}6n${title}\u0007`)
  expect(events).toEqual(['bell', `${csi}1;1R`, `${csi}0n`, 'title', 'bell', `${csi}0n`])
})

it('delivers every reply once when a listener answers thousands of them', async () => {
  const { replies, session } = await createSession()
  const errors: unknown[] = []
  const count = 20_000
  session.on('error', (error) => errors.push(error))
  session.on('data', ({ bytes }) => {
    if (decoder.decode(bytes) === `${csi}1;1R`) session.write(`${csi}5n`)
  })
  session.write(`${csi}6n`.repeat(count))
  expect(errors).toEqual([])
  expect(replies.filter((reply) => reply === `${csi}1;1R`)).toHaveLength(count)
  expect(replies.filter((reply) => reply === `${csi}0n`)).toHaveLength(count)
  expect(replies).toHaveLength(count * 2)
})

it('keeps delivering replies after a listener throws', async () => {
  const { replies, session } = await createSession()
  session.write(`${csi}?2031h`)
  session.on('title', () => {
    session.setColorScheme('dark')
    throw new Error('listener failed')
  })
  session.write(title + schemeQuery)
  session.write(schemeQuery)
  expect(replies).toEqual([light, dark, dark])
})
