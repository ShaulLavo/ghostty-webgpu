import { afterAll, beforeAll, expect, it } from 'vitest'
import { GhosttyRuntime } from '../../core/runtime.js'
import { terminalKeyFromEvent } from '../../extensions/hotkeys/keystroke.js'
import { inputFixture } from './input-fixture.js'

let runtime: GhosttyRuntime

beforeAll(async () => {
  runtime = await GhosttyRuntime.create()
})
afterAll(() => runtime.dispose())

it.each([
  { code: 'Numpad8', key: 'ArrowUp', legacy: '\x1b[A', kitty: 57419 },
  { code: 'Numpad2', key: 'ArrowDown', legacy: '\x1b[B', kitty: 57420 },
  { code: 'Numpad6', key: 'ArrowRight', legacy: '\x1b[C', kitty: 57418 },
  { code: 'Numpad4', key: 'ArrowLeft', legacy: '\x1b[D', kitty: 57417 },
  { code: 'Numpad5', key: 'Clear', keyCode: 12, legacy: '\x1b[E', kitty: 57427 },
  // Firefox on Linux.
  { code: 'Numpad5', key: 'Unidentified', keyCode: 12, legacy: '\x1b[E', kitty: 57427 },
  { code: 'Numpad7', key: 'Home', legacy: '\x1b[H', kitty: 57423 },
  { code: 'Numpad1', key: 'End', legacy: '\x1b[F', kitty: 57424 },
  { code: 'Numpad0', key: 'Insert', legacy: '\x1b[2~', kitty: 57425 },
  { code: 'NumpadDecimal', key: 'Delete', legacy: '\x1b[3~', kitty: 57426 },
  { code: 'Numpad9', key: 'PageUp', legacy: '\x1b[5~', kitty: 57421 },
  { code: 'Numpad3', key: 'PageDown', legacy: '\x1b[6~', kitty: 57422 },
])('sends $key for $code with NumLock off', async ({ legacy, kitty, ...init }) => {
  using pad = await inputFixture(runtime, 'linux')
  expect(pad.key('keydown', init).defaultPrevented).toBe(true)
  pad.key('keydown', { ...init, repeat: true })
  pad.key('keyup', init)
  expect(pad.output).toEqual([legacy, legacy])

  pad.output.length = 0
  pad.session.write('\x1b[>11u')
  pad.key('keydown', init)
  pad.key('keyup', init)
  expect(pad.output).toEqual([`\x1b[${kitty}u`, `\x1b[${kitty};1:3u`])
})

it('follows application cursor mode and modifiers like the main keys', async () => {
  using pad = await inputFixture(runtime, 'linux')
  pad.key('keydown', { code: 'Numpad4', key: 'ArrowLeft', ctrlKey: true })
  pad.session.write('\x1b[?1h')
  pad.key('keydown', { code: 'Numpad4', key: 'ArrowLeft' })
  expect(pad.output).toEqual(['\x1b[1;5D', '\x1bOD'])
})

it('keeps typing digits with NumLock on, and leaves other keys alone', async () => {
  using pad = await inputFixture(runtime, 'linux')
  pad.key('keydown', { code: 'Numpad4', key: '4' })
  pad.key('keydown', { code: 'NumpadDecimal', key: '.' })
  pad.key('keydown', { code: 'NumpadEnter', key: 'Enter' })
  pad.key('keydown', { code: 'ArrowLeft', key: 'ArrowLeft' })
  expect(pad.output).toEqual(['4', '.', '\r', '\x1b[D'])
})

it('sends a number pad key that a host binding forwards as the key it is', async () => {
  using pad = await inputFixture(runtime, 'linux')
  const home = new KeyboardEvent('keydown', { code: 'Numpad7', key: 'Home', ctrlKey: true })
  pad.session.key(terminalKeyFromEvent(home, 'linux'))
  expect(pad.output).toEqual(['\x1b[1;5H'])
})
