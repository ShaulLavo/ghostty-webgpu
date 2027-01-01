import { expect, it, onTestFinished } from 'vitest'
import { TerminalSession } from '../../../dist/core-entry.js'
import { Terminal } from '../../../dist/index.js'

const decoder = new TextDecoder()
const sizeReport = '\x1b[48;'
const statusReply = '\x1b[0n'

/** A program that asked for size reports before its terminal was saved. */
async function savedProgram(): Promise<Uint8Array> {
  const session = await TerminalSession.create({ serializable: true })
  session.write('\x1b[?2048h')
  const state = session.serializeState()
  session.dispose()
  return state
}

async function openRestored(
  opened: (terminal: Terminal) => void,
  answer = (terminal: Terminal): unknown => terminal.sendInput('answer'),
) {
  const host = document.createElement('div')
  host.style.cssText = 'width:320px;height:100px'
  document.body.append(host)
  onTestFinished(() => host.remove())
  const terminal = await Terminal.create({
    state: await savedProgram(),
    rendererMode: 'canvas2d-fill-text',
    appearance: { font: { family: 'monospace', size: 20, lineHeight: 1 } },
    fitEnvironment: { getPixelRatio: () => 1 },
  })
  onTestFinished(() => terminal.dispose())
  const first: string[] = []
  const later: string[] = []
  const record = (seen: string[], bytes: Uint8Array) => {
    const text = decoder.decode(bytes)
    seen.push(text.startsWith(sizeReport) ? sizeReport : text)
  }
  terminal.onData(({ bytes }) => {
    record(first, bytes)
    if (first.at(-1) === sizeReport) answer(terminal)
  })
  terminal.onData(({ bytes }) => record(later, bytes))
  terminal.on('open', () => opened(terminal))
  await terminal.open(host)
  return { first, later }
}

it('sends bytes from an open listener after a size report queued by the first fit', async () => {
  const { first, later } = await openRestored((terminal) => {
    terminal.write('\x1b[5n')
    terminal.sendInput('typed')
  })
  const produced = [sizeReport, statusReply, 'answer', 'typed']
  expect({ first, later }).toEqual({ first: produced, later: produced })
})

it('sends bytes from a data listener after the queued report it answers', async () => {
  const { first, later } = await openRestored(() => {})
  const produced = [sizeReport, 'answer']
  expect({ first, later }).toEqual({ first: produced, later: produced })
})

it('delivers a reply to a call made inside the queued report before the call returns', async () => {
  const replies: string[] = []
  const { later } = await openRestored(
    () => {},
    (terminal) => {
      const reply = terminal.onData(({ bytes }) => replies.push(decoder.decode(bytes)))
      terminal.write('\x1b[5n')
      reply.dispose()
      terminal.dispose()
    },
  )
  expect(replies).toEqual([statusReply])
  expect(later).toEqual([sizeReport, statusReply])
})
