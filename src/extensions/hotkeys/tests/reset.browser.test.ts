import { expect, it, onTestFinished, vi } from 'vitest'
import { Terminal } from '../../../../dist/index.js'
import {
  attachTerminalHotkeys,
  terminalShellKeysPack,
  type TerminalHotkeysOptions,
} from '../../../../dist/extensions/hotkeys/index.js'

async function open(options: TerminalHotkeysOptions) {
  const terminal = await Terminal.create({ rendererMode: 'canvas2d-fill-text' })
  const host = document.createElement('div')
  host.style.cssText = 'width:360px;height:130px'
  document.body.append(host)
  onTestFinished(() => {
    terminal.dispose()
    host.remove()
  })
  attachTerminalHotkeys(terminal, options)
  await terminal.open(host)
  terminal.focus()
  const output: string[] = []
  terminal.onData(({ bytes }) => output.push(new TextDecoder().decode(bytes)))
  function key(type: string, letter: string, shiftKey = false) {
    terminal.textarea!.dispatchEvent(
      new KeyboardEvent(type, {
        bubbles: true,
        cancelable: true,
        ctrlKey: true,
        shiftKey,
        key: letter,
        code: 'Key' + letter.toUpperCase(),
      }),
    )
  }
  return { terminal, output, key }
}

it('drops a pending hotkey paste on reset without detaching the hotkeys', async () => {
  const pending = Promise.withResolvers<string>()
  const readText = vi.fn(async () => 'fresh').mockImplementationOnce(() => pending.promise)
  const { terminal, output, key } = await open({
    mode: 'standalone',
    platform: 'linux',
    clipboard: { readText, writeText: async () => {} },
    bindings: [
      { keys: 'Ctrl+Shift+V', command: 'terminal.paste', context: 'Terminal', source: 'user' },
    ],
  })
  key('keydown', 'v', true)
  key('keyup', 'v', true)
  expect(readText).toHaveBeenCalledOnce()
  terminal.reset()
  pending.resolve('private')
  await pending.promise
  key('keydown', 'v', true)
  key('keyup', 'v', true)
  await expect.poll(() => output).toEqual(['fresh'])
})

it('drops a mapped key release from the previous program', async () => {
  const { terminal, output, key } = await open({
    mode: 'standalone',
    platform: 'linux',
    bindings: terminalShellKeysPack,
  })
  terminal.write('\x1b[>11u')
  key('keydown', 'b')
  expect(output).toHaveLength(1)
  terminal.reset()
  terminal.write('\x1b[>11u')
  key('keyup', 'b')
  expect(output).toHaveLength(1)
})

it('keeps an unfinished standalone chord from reaching the next program', async () => {
  const { terminal, output, key } = await open({
    mode: 'standalone',
    platform: 'linux',
    bindings: [
      {
        keys: 'Ctrl+B Ctrl+L',
        context: 'Terminal',
        command: 'terminal.sendKeystroke',
        args: { text: 'private' },
        source: 'user',
      },
    ],
  })
  key('keydown', 'b')
  key('keyup', 'b')
  expect(output).toEqual([])
  terminal.reset()
  key('keydown', 'l')
  expect(output).toEqual(['\x0c'])
})
