import { afterAll, beforeAll, expect, it, onTestFinished, vi } from 'vitest'
import { GhosttyRuntime } from '../../core/runtime.js'
import { Terminal } from '../terminal.js'
import { inputFixture } from './input-fixture.js'

let runtime: GhosttyRuntime

beforeAll(async () => {
  runtime = await GhosttyRuntime.create()
})
afterAll(() => runtime.dispose())

// Browsers number a key by the letter it types, or by its US position on a non-Latin layout.
const pasteKeys = [
  { layout: 'US', code: 'KeyV', key: 'v' },
  { layout: 'Dvorak', code: 'Period', key: 'v' },
  { layout: 'Russian', code: 'KeyV', key: 'м' },
  { layout: 'Hebrew', code: 'KeyV', key: 'ה' },
]

it.each([
  { platform: 'linux', held: { ctrlKey: true } },
  { platform: 'windows', held: { ctrlKey: true } },
  { platform: 'linux', held: { ctrlKey: true, shiftKey: true } },
  { platform: 'mac', held: { metaKey: true } },
] as const)('leaves the V key of each layout to the browser on $platform', async (shortcut) => {
  using input = await inputFixture(runtime, shortcut.platform)
  for (const { layout, code, key } of pasteKeys) {
    const init = { code, key, keyCode: 86, ...shortcut.held }
    expect(input.key('keydown', init).defaultPrevented, layout).toBe(false)
    expect(input.key('keydown', { ...init, repeat: true }).defaultPrevented, layout).toBe(true)
    input.key('keyup', init)
  }
  expect(input.output).toEqual([])
})

it.each(['linux', 'windows'] as const)(
  'sends Dvorak Ctrl+K from the V position on %s',
  async (p) => {
    using input = await inputFixture(runtime, p)
    const press = input.key('keydown', { code: 'KeyV', key: 'k', keyCode: 75, ctrlKey: true })
    expect(press.defaultPrevented).toBe(true)
    expect(input.output).toEqual(['\x0b'])
  },
)

it('copies on a press, not on the repeats of a key held before the modifiers', async () => {
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
  const copySelection = vi.fn()
  const host = document.createElement('div')
  host.style.cssText = 'width:480px;height:160px'
  document.body.append(host)
  const terminal = await Terminal.create({
    copySelection,
    rendererMode: 'canvas2d-fill-text',
    runtime: { kind: 'borrowed', runtime },
  })
  onTestFinished(() => {
    terminal.dispose()
    host.remove()
    vi.restoreAllMocks()
  })
  await terminal.open(host)
  await terminal.write('some text')
  await terminal.selectAll()
  const key = (type: string, init: KeyboardEventInit) =>
    terminal.textarea!.dispatchEvent(new KeyboardEvent(type, { code: 'KeyC', key: 'c', ...init }))

  key('keydown', {})
  for (let repeat = 0; repeat < 3; repeat += 1) key('keydown', { metaKey: true, repeat: true })
  key('keyup', {})
  expect(copySelection).not.toHaveBeenCalled()

  await terminal.selectAll()
  key('keydown', { metaKey: true })
  key('keydown', { metaKey: true, repeat: true })
  await expect.poll(() => copySelection.mock.calls.length).toBe(1)
})

it('copies with the whole Ctrl+Shift+C chord while a program reads every key', async () => {
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Linux x86_64')
  const copySelection = vi.fn()
  const host = document.createElement('div')
  host.style.cssText = 'width:480px;height:60px'
  document.body.append(host)
  const terminal = await Terminal.create({
    copySelection,
    rendererMode: 'canvas2d-fill-text',
    runtime: { kind: 'borrowed', runtime },
  })
  onTestFinished(() => {
    terminal.dispose()
    host.remove()
    vi.restoreAllMocks()
  })
  await terminal.open(host)
  await terminal.write(`copied${'\r\nmore'.repeat(20)}\x1b[>11u`)
  terminal.scrollToTop()
  terminal.selectRange({ x: 0, y: 0 }, { x: 5, y: 0 })
  const scrolled = vi.fn()
  terminal.on('scroll', scrolled)
  const output: string[] = []
  terminal.onData(({ bytes }) => output.push(new TextDecoder().decode(bytes)))
  const key = (type: string, init: KeyboardEventInit) =>
    terminal.textarea!.dispatchEvent(new KeyboardEvent(type, init))

  const control = { code: 'ControlLeft', key: 'Control' }
  const shift = { code: 'ShiftLeft', key: 'Shift' }
  const c = { code: 'KeyC', key: 'C', ctrlKey: true, shiftKey: true }
  key('keydown', { ...control, ctrlKey: true })
  key('keydown', { ...shift, ctrlKey: true, shiftKey: true })
  key('keydown', c)
  key('keyup', c)
  key('keyup', { ...shift, ctrlKey: true })
  key('keyup', control)

  await expect.poll(() => copySelection.mock.calls).toEqual([['copied']])
  expect(output).toEqual(['\x1b[57442;5u', '\x1b[57441;6u', '\x1b[57441;5:3u', '\x1b[57442;1:3u'])
  expect(terminal.getSelection()).toBe('copied')
  expect(scrolled).not.toHaveBeenCalled()
})

it.each(['d', 'v'])('releases a held %s whose release Command hid', async (letter) => {
  using input = await inputFixture(runtime, 'mac')
  input.session.write('\x1b[>11u')
  const init = {
    code: `Key${letter.toUpperCase()}`,
    key: letter,
    keyCode: letter.toUpperCase().charCodeAt(0),
  }
  const number = letter.charCodeAt(0)
  input.key('keydown', init)
  input.key('keydown', { code: 'MetaLeft', key: 'Meta', metaKey: true })
  // The user lets go of the key here, and macOS reports nothing.
  input.key('keydown', { ...init, metaKey: true })
  input.key('keyup', { code: 'MetaLeft', key: 'Meta' })
  input.key('keyup', init)
  expect(input.output.at(0)).toBe(`\x1b[${number}u`)
  expect(input.output.at(-1)).toBe(`\x1b[${number};1:3u`)

  input.output.length = 0
  input.key('keydown', { ...init, metaKey: true })
  input.key('keyup', init)
  expect(input.output.join('')).not.toContain(';1:3u')
})
