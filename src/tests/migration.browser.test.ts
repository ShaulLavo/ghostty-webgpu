import { expect, it } from 'vitest'
import { userEvent } from 'vitest/browser'
import { SearchPhase, type TerminalSearchEvent } from 'ghostty-webgpu'
import { mountXterm } from '../../site/src/examples/migration-before.js'
import { mountGhostty } from '../../site/src/examples/migration-after.js'

function mountPoint() {
  const host = document.createElement('div')
  host.style.cssText = 'width:800px;height:480px'
  document.body.append(host)
  const input: Uint8Array[] = []
  const send = (bytes: Uint8Array) => input.push(bytes)
  return { host, send, input, [Symbol.dispose]: () => host.remove() }
}

const interceptedKey = 'ArrowUp'
const encoder = new TextEncoder()
const expectedInput = ['x', '界', '\x1b[0n'].map((text) => encoder.encode(text))

it('runs the xterm.js 6 example and forwards typing, paste and a query reply', async () => {
  using view = mountPoint()
  const terminal = mountXterm(view.host, view.send)
  try {
    await expect
      .poll(() => terminal.buffer.active.getLine(0)?.translateToString(true))
      .toBe('Build error in main.ts')
    terminal.attachCustomKeyEventHandler((event) => event.key !== interceptedKey)
    await userEvent.keyboard(`{${interceptedKey}}x`)
    terminal.paste('界')
    await new Promise<void>((done) => terminal.write('\x1b[5n', done))
    expect(view.input).toEqual(expectedInput)
  } finally {
    terminal.dispose()
  }
  expect(view.host.childElementCount).toBe(0)
})

it('finds the native example output and preserves the same input and reply bytes', async () => {
  using view = mountPoint()
  let result: TerminalSearchEvent | undefined
  const terminal = await mountGhostty(view.host, view.send, (event) => {
    result = event
  })
  try {
    await expect
      .poll(() => result)
      .toMatchObject({
        query: 'error',
        phase: SearchPhase.complete,
        count: 1,
        index: 0,
      })
    expect(terminal.readLines(0, 1, { trimRight: true })[0]?.text).toBe('Build error in main.ts')
    terminal.connectInput((input) =>
      'event' in input && input.event.key === interceptedKey ? 'claim' : 'pass',
    )
    await userEvent.keyboard(`{${interceptedKey}}x`)
    terminal.paste('界')
    terminal.write('\x1b[5n')
    expect(view.input).toEqual(expectedInput)
  } finally {
    terminal.dispose()
  }
  expect(view.host.childElementCount).toBe(0)
})
