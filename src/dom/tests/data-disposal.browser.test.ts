import { expect, it, onTestFinished } from 'vitest'
import { server } from 'vitest/browser'
import { Terminal } from '../../../dist/index.js'
import { expectCollected } from './collected.js'

const decoder = new TextDecoder()
const statusReply = '\x1b[0n'

async function openTerminal() {
  const host = document.createElement('div')
  host.style.cssText = 'width:320px;height:100px'
  document.body.append(host)
  onTestFinished(() => host.remove())
  const terminal = await Terminal.create({ rendererMode: 'canvas2d-fill-text' })
  await terminal.open(host)
  return terminal
}

function answerAndDispose(terminal: Terminal, disposeOn: string, answer: (data: string) => void) {
  const forwarded: string[] = []
  terminal.onData(({ bytes }) => forwarded.push(decoder.decode(bytes)))
  terminal.onData(({ bytes }) => answer(decoder.decode(bytes)))
  terminal.onData(({ bytes }) => {
    if (decoder.decode(bytes) === disposeOn) terminal.dispose()
  })
  return forwarded
}

it('forwards a reply when a later listener disposes the terminal during the write', async () => {
  const terminal = await openTerminal()
  const onReturn: string[][] = []
  const forwarded = answerAndDispose(terminal, 'x', (data) => {
    if (data !== 'x') return
    terminal.write('\x1b[5n')
    onReturn.push(forwarded.slice())
  })
  terminal.sendInput('x')
  expect(onReturn).toEqual([['x', statusReply]])
  expect(forwarded).toEqual(['x', statusReply])
})

it('forwards everything in order when a listener two writes deep disposes the terminal', async () => {
  const terminal = await openTerminal()
  const forwarded = answerAndDispose(terminal, statusReply, (data) => {
    if (data === 'x') terminal.write('\x1b[5n')
    if (data === statusReply) terminal.sendInput('y')
  })
  const later: string[] = []
  terminal.onData(({ bytes }) => later.push(decoder.decode(bytes)))
  terminal.sendInput('x')
  const produced = ['x', statusReply, 'y']
  expect({ forwarded, later }).toEqual({ forwarded: produced, later: produced })
})

it('lets go of a disposed terminal whose data subscription is still held', async ({ skip }) => {
  if (server.browser !== 'chromium') skip('Forcing garbage collection requires CDP')
  const create = async () => {
    const terminal = await openTerminal()
    const subscription = terminal.onData(() => {})
    terminal.sendInput('x')
    terminal.dispose()
    return { subscription, reference: new WeakRef(terminal) }
  }
  const { subscription, reference } = await create()
  await expectCollected(reference)
  subscription.dispose()
})
