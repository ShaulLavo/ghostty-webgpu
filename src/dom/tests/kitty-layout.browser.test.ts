import { afterAll, beforeAll, expect, it, onTestFinished } from 'vitest'
import { GhosttyRuntime } from '../../core/runtime.js'
import { inputFixture } from './input-fixture.js'

let runtime: GhosttyRuntime
beforeAll(async () => {
  runtime = await GhosttyRuntime.create()
})
afterAll(() => runtime.dispose())

it.each([false, true])(
  'keeps the Dvorak key through repeat and release, worker %s',
  async (worker) => {
    using input = await inputFixture(runtime, 'linux', {}, { worker })
    input.session.write('\x1b[>15u')
    const key = { code: 'KeyI', key: 'c', keyCode: 67, ctrlKey: true }
    input.key('keydown', key)
    input.key('keydown', { ...key, repeat: true })
    input.key('keyup', { code: 'KeyI', key: 'Unidentified', ctrlKey: true })
    expect(input.output).toEqual(['\x1b[99::105;5u', '\x1b[99::105;5:2u', '\x1b[99::105;5:3u'])
  },
)

function setKeyboard(keyboard: unknown) {
  const original = Object.getOwnPropertyDescriptor(navigator, 'keyboard')
  Object.defineProperty(navigator, 'keyboard', { configurable: true, value: keyboard })
  onTestFinished(() => {
    if (original) Object.defineProperty(navigator, 'keyboard', original)
    else Reflect.deleteProperty(navigator, 'keyboard')
  })
}

it.each([false, true])(
  'keeps the AZERTY fallback after Shift is released without a layout map, worker %s',
  async (worker) => {
    setKeyboard(undefined)
    using input = await inputFixture(runtime, 'linux', {}, { worker })
    input.session.write('\x1b[>15u')
    const shift = { code: 'ShiftLeft', key: 'Shift' }
    const digit = { code: 'Digit2', key: 'é' }
    input.key('keydown', { ...shift, shiftKey: true })
    input.key('keydown', { code: 'Digit2', key: '2', shiftKey: true })
    input.key('keyup', shift)
    input.key('keydown', { ...digit, repeat: true })
    input.key('keyup', digit)
    expect(input.output).toEqual([
      '\x1b[57441;2u',
      '\x1b[50;2u',
      '\x1b[57441;1:3u',
      '\x1b[50;1:2u',
      '\x1b[50;1:3u',
    ])
  },
)

it.each([true, false])(
  'refreshes the AZERTY map with layout events available: %s',
  async (events) => {
    const map = new Map([['Digit2', 'é']])
    const target = new EventTarget()
    const keyboard = Object.assign(events ? target : {}, { getLayoutMap: async () => new Map(map) })
    setKeyboard(keyboard)
    using input = await inputFixture(runtime, 'linux')
    input.session.write('\x1b[>13u')
    input.key('keydown', { code: 'Digit2', key: '2', shiftKey: true })
    map.set('Digit2', '2')
    if (events) target.dispatchEvent(new Event('layoutchange'))
    else input.textarea.focus()
    await Promise.resolve()
    input.key('keydown', { code: 'Digit2', key: '@', shiftKey: true })
    expect(input.output).toEqual(['\x1b[233:50;2u', '\x1b[50:64;2u'])
  },
)

it('uses the shortcut letter when the browser withholds text, and ignores dead keys', async () => {
  using input = await inputFixture(runtime, 'linux')
  input.session.write('\x1b[>13u')
  input.key('keydown', { code: 'KeyE', key: 'Dead', keyCode: 229 })
  input.key('keydown', { code: 'KeyQ', key: 'Unidentified', keyCode: 65, ctrlKey: true })
  expect(input.output).toEqual(['\x1b[97::113;5u'])
})

it('uses the layout letter before Option composition when Option is Alt', async () => {
  using input = await inputFixture(runtime, 'mac', { macOptionIsMeta: () => true })
  input.session.write('\x1b[>13u')
  input.key('keydown', { code: 'KeyQ', key: 'æ', keyCode: 65, altKey: true })
  expect(input.output).toEqual(['\x1b[97::113;3u'])
})

it.each([false, true])(
  'keeps legacy Ctrl on the typed letter through Caps Lock and Shift, worker %s',
  async (worker) => {
    using input = await inputFixture(runtime, 'linux', {}, { worker })
    const azerty = { code: 'KeyQ', key: 'A', ctrlKey: true }
    const dvorak = { code: 'KeyI', key: 'C', ctrlKey: true }
    for (const key of [azerty, dvorak]) {
      input.key('keydown', { ...key, modifierCapsLock: true })
      input.key('keyup', { ...key, modifierCapsLock: true })
      input.key('keydown', { ...key, shiftKey: true })
      input.key('keyup', { ...key, shiftKey: true })
    }
    expect(input.output).toEqual(['\x01', '\x1b[97;6u', '\x03', '\x1b[99;6u'])
  },
)
