import { createBrowserDispatcher } from '@shaulavo/hotkeys'
import { expect, it, onTestFinished, vi } from 'vitest'
import { Terminal } from '../../../../dist/index.js'
import {
  attachTerminalHotkeys,
  terminalShellKeysPack,
  type TerminalHotkeysOptions,
} from '../../../../dist/extensions/hotkeys/index.js'

async function open(options: TerminalHotkeysOptions, inputDisabled?: () => boolean) {
  const terminal = await Terminal.create({
    rendererMode: 'canvas2d-fill-text',
    inputHooks: { inputDisabled },
  })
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

const clearChord = {
  keys: 'Ctrl+B Ctrl+L',
  command: 'terminal.clear',
  context: 'Terminal',
  source: 'user',
} as const

it.each([true, false])(
  'checks input at the time of a replayed prefix (disabled=%s)',
  async (initiallyDisabled) => {
    const { key, output } = await pressPrefix(
      { mode: 'standalone', platform: 'linux', bindings: [clearChord] },
      initiallyDisabled,
    )
    key('keydown', 'x')
    expect(output).toEqual(initiallyDisabled ? ['\x18'] : ['\x02', '\x18'])
  },
)

const shellChords = terminalShellKeysPack.concat(clearChord)

function hostedChords(): TerminalHotkeysOptions {
  const dispatcher = createBrowserDispatcher({ platform: 'linux', keymap: shellChords })
  onTestFinished(() => dispatcher.dispose())
  return {
    mode: 'hosted',
    platform: 'linux',
    dispatcher: dispatcher.asHosted(),
    parent: dispatcher.createNode({ context: 'Workspace' }),
  }
}

async function pressPrefix(options: TerminalHotkeysOptions, initiallyDisabled = true) {
  let disabled = initiallyDisabled
  const { key, output } = await open(options, () => disabled)
  key('keydown', 'b')
  key('keyup', 'b')
  expect(output).toEqual([])
  disabled = false
  return { key, output }
}

it.each(['standalone', 'hosted'] as const)(
  'keeps a disabled bound prefix out of %s input after a mismatched key',
  async (mode) => {
    const { key, output } = await pressPrefix(
      mode === 'hosted' ? hostedChords() : { mode, platform: 'linux', bindings: shellChords },
    )
    key('keydown', 'x')
    expect(output).toEqual(['\x18'])
  },
)

it.each([true, false])(
  'checks the original bound prefix when a chord expires (disabled=%s)',
  async (disabled) => {
    let paused = disabled
    const { key, output } = await open(
      { mode: 'standalone', platform: 'linux', bindings: shellChords },
      () => paused,
    )
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      key('keydown', 'b')
      key('keyup', 'b')
      expect(output).toEqual([])
      paused = false
      vi.runOnlyPendingTimers()
      expect(output).toEqual(disabled ? [] : ['\x02'])
    } finally {
      vi.useRealTimers()
    }
  },
)

it('does not read the clipboard for a disabled bound prefix', async () => {
  const readText = vi.fn(async () => 'private')
  const { key, output } = await pressPrefix({
    mode: 'standalone',
    platform: 'linux',
    clipboard: { readText, writeText: async () => {} },
    bindings: [
      { keys: 'Ctrl+B', command: 'terminal.paste', context: 'Terminal', source: 'user' },
      clearChord,
    ],
  })
  key('keydown', 'x')
  expect(readText).not.toHaveBeenCalled()
  expect(output).toEqual(['\x18'])
})

it('does not send text for a disabled bound prefix', async () => {
  const { key, output } = await pressPrefix({
    mode: 'standalone',
    platform: 'linux',
    bindings: [
      {
        ...clearChord,
        keys: 'Ctrl+B',
        command: 'terminal.sendKeystroke',
        args: { text: 'private' },
      },
      clearChord,
    ],
  })
  key('keydown', 'x')
  expect(output).toEqual(['\x18'])
})

it('keeps local scrolling and clear chords active while input is off', async () => {
  const clear = vi.fn()
  const { terminal, key, output } = await open(
    {
      mode: 'standalone',
      platform: 'linux',
      clear,
      bindings: [clearChord],
    },
    () => true,
  )
  const { rows, scrollbar } = terminal.writeAndReadGeometry('line\r\n'.repeat(80))
  terminal.textarea!.dispatchEvent(
    new KeyboardEvent('keydown', {
      bubbles: true,
      cancelable: true,
      shiftKey: true,
      key: 'PageUp',
      code: 'PageUp',
    }),
  )
  expect(terminal.geometry().scrollbar.offset).toBe(scrollbar.offset - rows)
  key('keydown', 'b')
  key('keyup', 'b')
  key('keydown', 'l')
  expect(clear).toHaveBeenCalledOnce()
  expect(output).toEqual([])
})

it('skips disabled hotkey reads and does not release an unsent press', async () => {
  let disabled = true
  const readText = vi.fn(async () => 'private')
  const { terminal, key, output } = await open(
    {
      mode: 'standalone',
      platform: 'linux',
      clipboard: { readText, writeText: async () => {} },
      bindings: terminalShellKeysPack.concat([
        { keys: 'Ctrl+Shift+V', command: 'terminal.paste', context: 'Terminal', source: 'user' },
      ]),
    },
    () => disabled,
  )
  terminal.write('\x1b[>11u')
  key('keydown', 'v', true)
  key('keyup', 'v', true)
  expect(readText).not.toHaveBeenCalled()
  key('keydown', 'b')
  disabled = false
  key('keyup', 'b')
  expect(output).toEqual([])
})

it('releases a mapped key when input is switched off during the press', async () => {
  let disabled = false
  const { terminal, output, key } = await open(
    {
      mode: 'standalone',
      platform: 'linux',
      bindings: terminalShellKeysPack,
    },
    () => disabled,
  )
  terminal.write('\x1b[>11u')
  key('keydown', 'b')
  disabled = true
  key('keyup', 'b')
  expect(output).toEqual(['\x1b[98;5u', '\x1b[98;5:3u'])
})
