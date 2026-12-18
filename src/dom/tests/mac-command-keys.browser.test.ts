import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { Terminal as WorkerTerminal } from '../../../dist/worker/index.js'
import { GhosttyRuntime } from '../../core/runtime.js'
import { requireWorkerWebGl } from '../../render/tests/worker-webgl-capability.js'
import { testFontUrl } from '../../tests/fonts.js'
import type { TerminalApi } from '../terminal-api.js'
import { Terminal as MainTerminal } from '../terminal.js'
import { inputFixture } from './input-fixture.js'

const cleanups: (() => unknown)[] = []
let runtime: GhosttyRuntime

beforeAll(async () => {
  runtime = await GhosttyRuntime.create()
})
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup()
  vi.restoreAllMocks()
})
afterAll(() => runtime.dispose())

async function workerTerminal() {
  await requireWorkerWebGl()
  return WorkerTerminal.create({
    assets: {
      bridge: new URL('../../../bridge.wasm', import.meta.url).href,
      wasm: new URL('../../../ghostty-vt.wasm', import.meta.url).href,
    },
    fonts: [{ family: 'MacCommandTest', source: { url: testFontUrl } }],
    workerUrl: new URL('../../../dist/worker/entry.js', import.meta.url),
  })
}

async function macTerminal(mode: 'main' | 'worker') {
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
  const terminal: TerminalApi =
    mode === 'worker'
      ? await workerTerminal()
      : await MainTerminal.create({
          rendererMode: 'canvas2d-fill-text',
          runtime: { kind: 'borrowed', runtime },
        })
  const host = document.createElement('div')
  host.style.cssText = 'width:480px;height:160px'
  document.body.append(host)
  cleanups.push(
    () => host.remove(),
    () => terminal.dispose(),
  )
  await terminal.open(host)
  const output: string[] = []
  terminal.onData(({ bytes }) => output.push(new TextDecoder().decode(bytes)))
  const textarea = host.querySelector('textarea')!
  function key(type: string, init: KeyboardEventInit) {
    const event = new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init })
    textarea.dispatchEvent(event)
    return event
  }
  return { terminal, output, key }
}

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
    const { terminal, output, key } = await macTerminal(mode)
    if (protocol === 'kitty') await terminal.write('\x1b[>11u')
    for (const [name, chords] of Object.entries(keptChords)) {
      for (const chord of chords) {
        const init = { ...chord, ...held[name as keyof typeof held] }
        const label = `${name}+${chord.code}`
        const press = key('keydown', init)
        const repeat = key('keydown', { ...init, repeat: true })
        key('keyup', init)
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
  const { terminal } = await macTerminal(mode)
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
  const { terminal, output, key } = await macTerminal('main')
  const press = (letter: string) =>
    key('keydown', { code: `Key${letter.toUpperCase()}`, key: letter, metaKey: true })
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

/** Keys of macOS's own layouts, with the `keyCode` that Chromium and Safari report for them. */
const layoutChords: readonly (KeyboardEventInit & { name: string; kept: boolean })[] = [
  { name: 'Dvorak D', code: 'KeyH', key: 'd', keyCode: 68, kept: true },
  { name: 'Dvorak S', code: 'Semicolon', key: 's', keyCode: 83, kept: false },
  { name: 'French 1', code: 'Digit1', key: '&', keyCode: 49, kept: true },
  { name: 'French 9', code: 'Digit9', key: 'ç', keyCode: 57, kept: false },
  { name: 'French 0', code: 'Digit0', key: 'à', keyCode: 48, kept: false },
  { name: 'French $', code: 'BracketRight', key: '$', keyCode: 221, kept: false },
  { name: 'German ü', code: 'BracketLeft', key: 'ü', keyCode: 219, kept: false },
  { name: 'German ß', code: 'Minus', key: 'ß', keyCode: 189, kept: false },
  { name: 'German +', code: 'BracketRight', key: '+', keyCode: 187, kept: true },
  { name: 'German <', code: 'Backquote', key: '<', keyCode: 188, kept: false },
  { name: 'Russian W', code: 'KeyW', key: 'w', keyCode: 87, kept: true },
  { name: 'French ?', code: 'KeyM', key: '?', keyCode: 191, shiftKey: true, kept: true },
  { name: 'German ;', code: 'Comma', key: ';', keyCode: 186, shiftKey: true, kept: true },
  { name: 'German ?', code: 'Minus', key: '?', keyCode: 191, shiftKey: true, kept: false },
  { name: 'Swedish Å', code: 'BracketLeft', key: 'Å', keyCode: 219, shiftKey: true, kept: false },
  { name: 'Brazilian {', code: 'BracketRight', key: '{', keyCode: 219, shiftKey: true, kept: true },
  { name: 'Danish I', code: 'KeyI', key: '|', keyCode: 220, altKey: true, kept: true },
  { name: 'Dvorak I', code: 'KeyG', key: 'Dead', keyCode: 73, altKey: true, kept: true },
  { name: 'Swedish +', code: 'Minus', key: '+', keyCode: 187, ctrlKey: true, kept: false },
  { name: 'Arabic F', code: 'KeyF', key: 'ب', keyCode: 70, ctrlKey: true, kept: true },
]

it('matches the character a key types on its layout, as Ghostty does', async () => {
  using input = await inputFixture(runtime, 'mac')
  input.session.write('\x1b[>1u')
  for (const { name, kept, ...init } of layoutChords) {
    input.output.length = 0
    input.key('keydown', { ...init, metaKey: true })
    input.key('keyup', { ...init, metaKey: true })
    expect(input.output.length, name).toBe(kept ? 0 : 1)
  }
})

it.each([true, false])('keeps a dead Option+Cmd+I when Option as Meta is %s', async (meta) => {
  using input = await inputFixture(runtime, 'mac', { macOptionIsMeta: () => meta })
  input.session.write('\x1b[>1u')
  input.key('keydown', { code: 'KeyI', key: 'Dead', keyCode: 73, ...held['Option+Cmd'] })
  expect(input.output).toEqual([])
})

it.each([
  { code: 'ArrowUp', key: 'ArrowUp', sent: ['1;1:1A', '1;1:2A', '1;1:3A'] },
  { code: 'KeyD', key: 'd', sent: ['100u', '100;1:2u', '100;1:3u'] },
  // Copy and paste take their keys the same way.
  { code: 'KeyV', key: 'v', sent: ['118u', '118;1:2u', '118;1:3u'] },
])('lets go of a held $key after Command joined it', async ({ sent, ...init }) => {
  using input = await inputFixture(runtime, 'mac')
  input.session.write('\x1b[>11u')
  input.key('keydown', init)
  input.key('keydown', { code: 'MetaLeft', key: 'Meta', metaKey: true })
  input.key('keydown', { ...init, metaKey: true, repeat: true })
  input.key('keyup', { code: 'MetaLeft', key: 'Meta' })
  input.key('keydown', { ...init, repeat: true })
  input.key('keyup', init)
  expect(input.output).toEqual(sent.map((event) => `\x1b[${event}`))

  input.output.length = 0
  input.key('keydown', { ...init, metaKey: true })
  input.key('keydown', { ...init, repeat: true })
  input.key('keyup', init)
  expect(input.output).toEqual([])
})

it('leaves the kept keys to the browser for a screen reader', async () => {
  using input = await inputFixture(runtime, 'mac', { screenReaderMode: () => true })
  const press = input.key('keydown', { code: 'ArrowUp', key: 'ArrowUp', metaKey: true })
  expect(press.defaultPrevented).toBe(false)
  expect(input.output).toEqual([])
})

it('keeps sending them for Super on Linux', async () => {
  using input = await inputFixture(runtime, 'linux')
  input.key('keydown', { code: 'ArrowUp', key: 'ArrowUp', metaKey: true })
  expect(input.output).toEqual(['\x1b[1;9A'])
})
