import { requireWorkerWebGl } from '../../render/tests/worker-webgl-capability.js'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { GhosttyRuntime } from '../../core/runtime.js'
import { Terminal as MainTerminal } from '../terminal.js'
import { Terminal as WorkerTerminal } from '../../../dist/worker/index.js'
import type { TerminalApi } from '../terminal-api.js'
import { createDomInputController } from '../input.js'
import { inputFixture } from './input-fixture.js'
import { testFontUrl } from '../../tests/fonts.js'
import { TerminalSession } from '../../term/session.js'

const bindings = [
  { code: 'ArrowLeft', metaKey: true, text: '\x01' },
  { code: 'ArrowRight', metaKey: true, text: '\x05' },
  { code: 'Backspace', metaKey: true, text: '\x15' },
  { code: 'ArrowLeft', altKey: true, text: '\x1bb' },
  { code: 'ArrowRight', altKey: true, text: '\x1bf' },
]
const terminals: TerminalApi[] = []
const hosts: HTMLElement[] = []
let runtime: GhosttyRuntime

beforeAll(async () => {
  runtime = await GhosttyRuntime.create()
})
afterEach(async () => {
  for (const terminal of terminals.splice(0)) await terminal.dispose()
  for (const host of hosts.splice(0)) host.remove()
  vi.restoreAllMocks()
})
afterAll(() => runtime.dispose())

it('preserves synchronous key hook ordering and screen-reader browser defaults', async () => {
  const session = await TerminalSession.create({ runtime: { kind: 'borrowed', runtime } })
  const textarea = document.createElement('textarea')
  const order: string[] = []
  session.on('data', () => order.push('data'))
  const controller = createDomInputController({
    platform: 'mac',
    textarea,
    session,
    signal: new AbortController().signal,
    hooks: {
      beforeUserInput: () => order.push('before'),
      onKey: () => order.push('key'),
      screenReaderMode: () => true,
    },
    onError: (cause) => {
      throw cause
    },
  })
  try {
    const command = key(textarea, 'keydown', bindings[0]!)
    expect(command.defaultPrevented).toBe(false)
    expect(order).toEqual(['before', 'key', 'data'])
    const option = key(textarea, 'keydown', bindings[3]!)
    expect(option.defaultPrevented).toBe(true)
  } finally {
    controller.dispose()
    session.dispose()
  }
})

function key(textarea: HTMLTextAreaElement, type: string, init: KeyboardEventInit) {
  const event = new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init })
  textarea.dispatchEvent(event)
  return event
}

async function createTerminal(mode: 'main' | 'worker') {
  if (mode === 'worker') await requireWorkerWebGl()
  const terminal =
    mode === 'main'
      ? await MainTerminal.create({
          rendererMode: 'canvas2d-fill-text',
          runtime: { kind: 'borrowed', runtime },
        })
      : await WorkerTerminal.create({
          fonts: [{ family: 'MacKeybindingTest', source: { url: testFontUrl } }],
          workerUrl: new URL('../../../dist/worker/entry.js', import.meta.url),
          assets: {
            wasm: new URL('../../../ghostty-vt.wasm', import.meta.url).href,
            bridge: new URL('../../../bridge.wasm', import.meta.url).href,
          },
        })
  terminals.push(terminal)
  const host = document.createElement('div')
  host.style.cssText = 'width:480px;height:160px;position:relative'
  document.body.append(host)
  hosts.push(host)
  await terminal.open(host)
  return { terminal, textarea: host.querySelector('textarea')! }
}

const commandShortcuts = ['c', 'v', 't', 'w', 'r', 'd', 'k']

describe.each(['main', 'worker'] as const)('%s macOS core without a keymap', (mode) => {
  async function macTerminal() {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
    const { terminal, textarea } = await createTerminal(mode)
    const output: string[] = []
    terminal.onData(({ bytes }) => output.push(new TextDecoder().decode(bytes)))
    return { terminal, textarea, output }
  }

  it.each(['legacy', 'kitty'] as const)(
    'sends the Ghostty line-editing text in %s mode',
    async (protocol) => {
      const { terminal, textarea, output } = await macTerminal()
      if (protocol === 'kitty') await terminal.write('\x1b[>11u')
      for (const binding of bindings) {
        output.length = 0
        const init = { ...binding, key: binding.code }
        expect(key(textarea, 'keydown', init).defaultPrevented).toBe(true)
        key(textarea, 'keydown', { ...init, repeat: true })
        key(textarea, 'keyup', init)
        // A later key proves the release sent nothing.
        await terminal.sendInput('|')
        await expect.poll(() => output).toEqual([binding.text, binding.text, '|'])
      }
    },
  )

  it('leaves Command+letter to the browser and types nothing', async () => {
    const { terminal, textarea, output } = await macTerminal()
    key(textarea, 'keydown', { key: 'Meta', code: 'MetaLeft', metaKey: true })
    for (const letter of commandShortcuts) {
      const init = { key: letter, code: `Key${letter.toUpperCase()}`, metaKey: true }
      expect(key(textarea, 'keydown', init).defaultPrevented).toBe(false)
    }
    key(textarea, 'keydown', { key: 'œ', code: 'KeyQ', metaKey: true, altKey: true })
    key(textarea, 'keyup', { key: 'Meta', code: 'MetaLeft' })
    await terminal.sendInput('|')
    await expect.poll(() => output).toEqual(['|'])
  })

  it('still reports Command+letter to a program that asked for modified keys', async () => {
    const { terminal, textarea, output } = await macTerminal()
    const press = { key: 's', code: 'KeyS', metaKey: true }
    await terminal.write('\x1b[>1u')
    key(textarea, 'keydown', press)
    await expect.poll(() => output).toEqual(['\x1b[115;9u'])
    output.length = 0
    await terminal.write('\x1b[<u\x1b[>4;2m')
    key(textarea, 'keydown', press)
    await expect.poll(() => output).toEqual(['\x1b[27;9;115~'])
  })
})

const held = {
  Cmd: { metaKey: true },
  'Shift+Cmd': { metaKey: true, shiftKey: true },
  'Option+Cmd': { metaKey: true, altKey: true },
  'Ctrl+Cmd': { metaKey: true, ctrlKey: true },
  'Option+Shift+Cmd': { metaKey: true, altKey: true, shiftKey: true },
  'Ctrl+Shift+Cmd': { metaKey: true, ctrlKey: true, shiftKey: true },
}

function named(...codes: string[]): KeyboardEventInit[] {
  return codes.map((code) => ({ code, key: code }))
}

/** Browsers report a letter's `keyCode` whatever Shift and Option make of its character. */
function letters(value: string, typed = value): KeyboardEventInit[] {
  return Array.from(value, (letter, index) => ({
    code: `Key${letter.toUpperCase()}`,
    key: typed[index],
    keyCode: letter.toUpperCase().charCodeAt(0),
  }))
}

const digits = Array.from('0123456789', (digit) => ({
  code: `Digit${digit}`,
  key: digit,
  keyCode: digit.charCodeAt(0),
}))

const plainSymbols = [
  { code: 'Equal', key: '=', keyCode: 187 },
  { code: 'Minus', key: '-', keyCode: 189 },
  { code: 'Comma', key: ',', keyCode: 188 },
  { code: 'BracketLeft', key: '[', keyCode: 219 },
  { code: 'BracketRight', key: ']', keyCode: 221 },
  { code: 'NumpadAdd', key: '+', keyCode: 107 },
]
const shiftedSymbols = [
  { code: 'Equal', key: '+', keyCode: 187 },
  { code: 'Comma', key: '<', keyCode: 188 },
  { code: 'BracketLeft', key: '{', keyCode: 219 },
  { code: 'BracketRight', key: '}', keyCode: 221 },
  { code: 'Slash', key: '?', keyCode: 191 },
]
const navigation = named('ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown', 'Enter')
const arrows = named('ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight')

/** The Command chords of Ghostty's macOS defaults and menu. */
const keptChords: Readonly<Record<keyof typeof held, readonly KeyboardEventInit[]>> = {
  Cmd: navigation.concat(digits, plainSymbols, letters('adfhkmnqtw')),
  'Shift+Cmd': named('ArrowUp', 'ArrowDown', 'Enter').concat(
    shiftedSymbols,
    letters('djpvw', 'DJPVW'),
  ),
  'Option+Cmd': arrows.concat(letters('hiw', '˙ˆ∑')),
  'Ctrl+Cmd': arrows.concat({ code: 'Equal', key: '=', keyCode: 187 }, letters('f')),
  'Option+Shift+Cmd': letters('jw', 'Ô„'),
  'Ctrl+Shift+Cmd': letters('j', 'J'),
}

describe.each(['main', 'worker'] as const)('%s Command keys that Ghostty keeps', (mode) => {
  it.each(['legacy', 'kitty'] as const)('sends nothing for them in %s mode', async (protocol) => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
    const { terminal, textarea } = await createTerminal(mode)
    const output: string[] = []
    terminal.onData(({ bytes }) => output.push(new TextDecoder().decode(bytes)))
    if (protocol === 'kitty') await terminal.write('\x1b[>11u')
    for (const [name, chords] of Object.entries(keptChords)) {
      for (const chord of chords) {
        const init = { ...chord, ...held[name as keyof typeof held] }
        const label = `${name}+${chord.code}`
        const press = key(textarea, 'keydown', init)
        const repeat = key(textarea, 'keydown', { ...init, repeat: true })
        key(textarea, 'keyup', init)
        // The browser keeps its shortcuts; the keys without text would scroll the page.
        expect(press.defaultPrevented, label).toBe(chord.key!.length > 1)
        expect(repeat.defaultPrevented, label).toBe(chord.key!.length > 1)
      }
    }
    await terminal.sendInput('|')
    await expect.poll(() => output).toEqual(['|'])
  })
})

it.each(['main', 'worker'] as const)('scrolls a %s terminal by prompt', async (mode) => {
  const { terminal } = await createTerminal(mode)
  const prompt = '\x1b]133;A\x07$ \x1b]133;B\x07run\r\n\x1b]133;C\x07'
  await terminal.write(`${prompt}${'one\r\n'.repeat(40)}${prompt}${'two\r\n'.repeat(40)}`)
  await terminal.scrollByPrompt(-2)
  await expect.poll(() => terminal.submittedFrame?.scrollbar.offset).toBe(0)
  await terminal.scrollByPrompt(1)
  await expect.poll(() => terminal.submittedFrame?.scrollbar.offset).toBe(41)
})

it('sends the Command keys that Ghostty passes on', async () => {
  using input = await inputFixture(runtime, 'mac')
  const passed: [KeyboardEventInit, string][] = [
    [{ code: 'Delete', key: 'Delete', ...held.Cmd }, '\x1b[3;9~'],
    [{ code: 'F5', key: 'F5', ...held.Cmd }, '\x1b[15;9~'],
    [{ code: 'Home', key: 'Home', ...held['Shift+Cmd'] }, '\x1b[1;10H'],
    [{ code: 'ArrowLeft', key: 'ArrowLeft', ...held['Shift+Cmd'] }, '\x1b[1;10D'],
    [{ code: 'Enter', key: 'Enter', ...held['Ctrl+Cmd'] }, '\x1b[27;13;13~'],
    [{ code: 'ArrowUp', key: 'ArrowUp', shiftKey: true }, '\x1b[1;2A'],
  ]
  for (const [init, sent] of passed) {
    input.output.length = 0
    expect(input.key('keydown', init).defaultPrevented, init.code).toBe(true)
    expect(input.output, init.code).toEqual([sent])
  }
})

it('sends Cmd+K on the alternate screen only, and Cmd+J and Cmd+E without a selection only', async () => {
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
  const { terminal, textarea } = await createTerminal('main')
  const output: string[] = []
  terminal.onData(({ bytes }) => output.push(new TextDecoder().decode(bytes)))
  const press = (letter: string) =>
    key(textarea, 'keydown', { code: `Key${letter.toUpperCase()}`, key: letter, metaKey: true })
  await terminal.write('some text\x1b[>1u')

  for (const letter of 'kje') press(letter)
  expect(output).toEqual(['\x1b[106;9u', '\x1b[101;9u'])

  output.length = 0
  await terminal.selectAll()
  for (const letter of 'je') press(letter)
  expect(output).toEqual([])

  await terminal.write('\x1b[?1049h\x1b[>1u')
  press('k')
  expect(output).toEqual(['\x1b[107;9u'])
})

it('follows the layout for letters and the position for digits', async () => {
  using input = await inputFixture(runtime, 'mac')
  input.session.write('\x1b[>1u')

  // Dvorak types D on the H key and S on the semicolon key; French types & on the 1 key.
  input.key('keydown', { code: 'KeyH', key: 'd', keyCode: 68, metaKey: true })
  input.key('keydown', { code: 'Digit1', key: '&', keyCode: 49, metaKey: true })
  expect(input.output).toEqual([])

  input.key('keydown', { code: 'Semicolon', key: 's', keyCode: 83, metaKey: true })
  expect(input.output).toHaveLength(1)
})

it('leaves the kept keys to the browser for a screen reader', async () => {
  using input = await inputFixture(runtime, 'mac', { screenReaderMode: () => true })
  const press = input.key('keydown', { code: 'ArrowUp', key: 'ArrowUp', metaKey: true })
  expect(press.defaultPrevented).toBe(false)
  expect(input.output).toEqual([])
})

it('keeps typing the letter for Super on Linux', async () => {
  const session = await TerminalSession.create({ runtime: { kind: 'borrowed', runtime } })
  const output: string[] = []
  session.on('data', ({ bytes }) => output.push(new TextDecoder().decode(bytes)))
  const textarea = document.createElement('textarea')
  const controller = createDomInputController({
    platform: 'linux',
    textarea,
    session,
    signal: new AbortController().signal,
    onError: (cause) => {
      throw cause
    },
  })
  try {
    key(textarea, 'keydown', { key: 'd', code: 'KeyD', metaKey: true })
    key(textarea, 'keydown', { key: 'ArrowLeft', code: 'ArrowLeft', metaKey: true })
    key(textarea, 'keydown', { key: 'ArrowUp', code: 'ArrowUp', metaKey: true })
    expect(output).toEqual(['d', '\x1b[1;9D', '\x1b[1;9A'])
  } finally {
    controller.dispose()
    session.dispose()
  }
})

it.each(['linux', 'windows'] as const)('keeps %s keys on the VT encoder path', (platform) => {
  const textarea = document.createElement('textarea')
  const encoded: string[] = []
  const sent: unknown[] = []
  const controller = createDomInputController({
    platform,
    textarea,
    signal: new AbortController().signal,
    onError: (cause) => {
      throw cause
    },
    session: {
      getSelection: () => undefined,
      selectionCoordinates: () => undefined,
      key: (input) => {
        encoded.push(input.code)
        return new Uint8Array()
      },
      paste: () => new Uint8Array(),
      sendInput: (data) => {
        sent.push(data)
        return new Uint8Array()
      },
    },
  })
  try {
    for (const binding of bindings) key(textarea, 'keydown', binding)
    expect(encoded).toEqual(bindings.map((binding) => binding.code))
    expect(sent).toEqual([])
  } finally {
    controller.dispose()
  }
})

it('honors claims, disabled input, composition, extra modifiers, and key hooks', () => {
  const textarea = document.createElement('textarea')
  const sent: unknown[] = []
  const notifications: string[] = []
  let claimed = true
  let disabled = false
  const controller = createDomInputController({
    platform: 'mac',
    textarea,
    signal: new AbortController().signal,
    claimKey: () => claimed,
    hooks: {
      inputDisabled: () => disabled,
      beforeUserInput: () => notifications.push('before'),
      onKey: (event, bytes) => notifications.push(`${event.code}:${Array.from(bytes).join(',')}`),
    },
    onError: (cause) => {
      throw cause
    },
    session: {
      getSelection: () => undefined,
      selectionCoordinates: () => undefined,
      key: () => new Uint8Array(),
      paste: () => new Uint8Array(),
      sendInput: (data) => {
        sent.push(data)
        return new TextEncoder().encode(String(data))
      },
    },
  })
  const left = bindings[0]!
  try {
    key(textarea, 'keydown', left)
    claimed = false
    controller.resetTransientState()
    disabled = true
    key(textarea, 'keydown', left)
    disabled = false
    controller.resetTransientState()
    key(textarea, 'keydown', { ...left, isComposing: true })
    controller.resetTransientState()
    key(textarea, 'keydown', { ...left, shiftKey: true })
    key(textarea, 'keydown', { ...left, ctrlKey: true })
    key(textarea, 'keydown', { ...left, altKey: true })
    expect(sent).toEqual([])
    controller.resetTransientState()
    notifications.length = 0
    key(textarea, 'keydown', left)
    key(textarea, 'keyup', left)
    expect(sent).toEqual(['\x01'])
    expect(notifications).toEqual(['before', 'ArrowLeft:1'])
  } finally {
    controller.dispose()
  }
})
