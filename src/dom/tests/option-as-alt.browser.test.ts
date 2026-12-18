import { afterAll, beforeAll, expect, it } from 'vitest'
import { GhosttyRuntime } from '../../core/runtime.js'
import { attachTerminalHotkeys } from '../../extensions/hotkeys/connection.js'
import { terminalKeyFromEvent } from '../../extensions/hotkeys/keystroke.js'
import { Terminal } from '../terminal.js'
import { inputFixture } from './input-fixture.js'

let runtime: GhosttyRuntime

beforeAll(async () => {
  runtime = await GhosttyRuntime.create()
})
afterAll(() => runtime.dispose())

it.each([
  { name: 'a letter', init: { code: 'KeyD', key: '∂', keyCode: 68 }, text: 'd' },
  {
    name: 'a shifted letter',
    init: { code: 'KeyD', key: 'Î', keyCode: 68, shiftKey: true },
    text: 'D',
  },
  { name: 'punctuation', init: { code: 'Period', key: '≥', keyCode: 190 }, text: '.' },
  {
    name: 'shifted punctuation',
    init: { code: 'Period', key: '˘', keyCode: 190, shiftKey: true },
    text: '>',
  },
  // Firefox.
  {
    name: 'a letter Firefox reports with AltGraph',
    init: { code: 'KeyB', key: '∫', keyCode: 66, modifierAltGraph: true },
    text: 'b',
  },
  { name: '-', init: { code: 'Minus', key: '–', keyCode: 173 }, text: '-' },
  { name: '_', init: { code: 'Minus', key: '—', keyCode: 173, shiftKey: true }, text: '_' },
  { name: '=', init: { code: 'Equal', key: '≠', keyCode: 61 }, text: '=' },
  { name: '+', init: { code: 'Equal', key: '±', keyCode: 61, shiftKey: true }, text: '+' },
  { name: ';', init: { code: 'Semicolon', key: '…', keyCode: 59 }, text: ';' },
  { name: ':', init: { code: 'Semicolon', key: 'Ú', keyCode: 59, shiftKey: true }, text: ':' },
  { name: 'Space', init: { code: 'Space', key: '\xa0', keyCode: 32 }, text: ' ' },
  { name: 'a dead key', init: { code: 'KeyE', key: 'Dead', keyCode: 229 }, text: 'e' },
  {
    name: 'the letter of an AZERTY layout',
    init: { code: 'KeyQ', key: 'æ', keyCode: 65 },
    text: 'a',
  },
])('sends ESC and $name when Option is Alt', async ({ init, text }) => {
  using input = await inputFixture(runtime, 'mac', { macOptionIsMeta: () => true })

  const press = input.key('keydown', { altKey: true, ...init })

  expect(press.defaultPrevented).toBe(true)
  expect(input.output).toEqual([`\x1b${text}`])
})

it('sends nothing for Option and the mute key', async () => {
  using input = await inputFixture(runtime, 'mac', { macOptionIsMeta: () => true })

  input.key('keydown', {
    altKey: true,
    code: 'AudioVolumeMute',
    key: 'AudioVolumeMute',
    keyCode: 173,
  })

  expect(input.output).toEqual([])
})

it.each([false, true])(
  'types the composed character when Option is not Alt, with AltGraph %s',
  async (modifierAltGraph) => {
    using input = await inputFixture(runtime, 'mac')

    input.key('keydown', { altKey: true, modifierAltGraph, code: 'KeyD', key: '∂', keyCode: 68 })

    expect(input.output).toEqual(['∂'])
  },
)

it.each(['windows', 'linux'] as const)(
  'types an AltGr character that started no chord on %s',
  (platform) => {
    const event = new KeyboardEvent('keydown', {
      altKey: true,
      code: 'KeyQ',
      ctrlKey: true,
      key: '@',
      modifierAltGraph: true,
    })

    expect(terminalKeyFromEvent(event, platform)).toMatchObject({
      consumedModifiers: { alt: 'unknown', control: 'unknown' },
      text: '@',
    })
  },
)

it.each([
  { optionIsMeta: true, modifierAltGraph: false, sent: '\x1bd' },
  { optionIsMeta: true, modifierAltGraph: true, sent: '\x1bd' },
  { optionIsMeta: false, modifierAltGraph: false, sent: '∂' },
  { optionIsMeta: false, modifierAltGraph: true, sent: '∂' },
])(
  'sends on an Option+D that started no chord, with macOptionIsMeta $optionIsMeta and AltGraph $modifierAltGraph',
  async ({ optionIsMeta, modifierAltGraph, sent }) => {
    const macOptionIsMeta = () => optionIsMeta
    const terminal = await Terminal.create({
      rendererMode: 'canvas2d-fill-text',
      runtime: { kind: 'borrowed', runtime },
    })
    const host = document.createElement('div')
    document.body.append(host)
    const output: string[] = []
    terminal.onData(({ bytes }) => output.push(new TextDecoder().decode(bytes)))
    const hotkeys = attachTerminalHotkeys(terminal, {
      mode: 'standalone',
      macOptionIsMeta,
      platform: 'mac',
      keymap: [{ keys: 'Alt+D X', command: 'terminal.selectAll', context: 'Terminal' }],
    })
    const press = (init: KeyboardEventInit) =>
      terminal.textarea!.dispatchEvent(
        new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }),
      )
    try {
      await terminal.open(host)
      press({ altKey: true, modifierAltGraph, code: 'KeyD', key: '∂', keyCode: 68 })
      expect(output).toEqual([])
      press({ code: 'KeyQ', key: 'q', keyCode: 81 })
      await expect.poll(() => output.join('')).toBe(`${sent}q`)
    } finally {
      hotkeys.dispose()
      await terminal.dispose()
      host.remove()
    }
  },
)

it.each([
  { name: 'Option+Shift+D', init: { altKey: true, key: 'Î' }, keys: 'Alt+Shift+D X', sent: 'Î' },
  { name: 'Shift+D', init: { key: 'D' }, keys: 'Shift+D X', sent: 'D' },
])(
  'types $name that started no chord in a program using the Kitty keyboard protocol',
  async ({ init, keys, sent }) => {
    const terminal = await Terminal.create({
      rendererMode: 'canvas2d-fill-text',
      runtime: { kind: 'borrowed', runtime },
    })
    const host = document.createElement('div')
    document.body.append(host)
    const output: string[] = []
    const hotkeys = attachTerminalHotkeys(terminal, {
      mode: 'standalone',
      platform: 'mac',
      keymap: [{ keys, command: 'terminal.selectAll', context: 'Terminal' }],
    })
    const press = (key: KeyboardEventInit) =>
      terminal.textarea!.dispatchEvent(
        new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...key }),
      )
    try {
      await terminal.open(host)
      await terminal.write('\x1b[>1u')
      terminal.onData(({ bytes }) => output.push(new TextDecoder().decode(bytes)))
      press({ code: 'KeyD', keyCode: 68, shiftKey: true, ...init })
      expect(output).toEqual([])
      press({ code: 'KeyQ', key: 'q', keyCode: 81 })
      await expect.poll(() => output.join('')).toBe(`${sent}q`)
    } finally {
      hotkeys.dispose()
      await terminal.dispose()
      host.remove()
    }
  },
)
