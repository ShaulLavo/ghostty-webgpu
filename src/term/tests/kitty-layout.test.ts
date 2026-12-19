import { afterAll, beforeAll, expect, it } from 'vitest'
import { GhosttyRuntime } from '../../core/runtime.js'
import { TerminalSession } from '../session.js'
import type { TerminalKeyInput } from '../types.js'

let runtime: GhosttyRuntime
beforeAll(async () => {
  runtime = await GhosttyRuntime.create()
})
afterAll(() => runtime.dispose())

const ctrl = { control: 'unknown' } as const
const shift = { shift: 'unknown' } as const
const press = { action: 'press', composing: false } as const

async function encode(mode: string, input: TerminalKeyInput) {
  const session = await TerminalSession.create({ runtime: { kind: 'borrowed', runtime } })
  try {
    session.write(mode)
    return new TextDecoder().decode(session.key(input))
  } finally {
    session.dispose()
  }
}

it.each([
  ['Dvorak', 'KeyI', 'c', 99, 105],
  ['AZERTY', 'KeyQ', 'a', 97, 113],
  ['German', 'KeyY', 'z', 122, 121],
  ['Greek', 'KeyG', 'γ', 947, 103],
  ['Hebrew', 'KeyA', 'ש', 1513, 97],
] as const)(
  'reports the %s letter and optionally its US position',
  async (_, code, text, main, base) => {
    const key = { ...press, code, text, modifiers: ctrl }
    expect(await encode('\x1b[>1u', key)).toBe(`\x1b[${main};5u`)
    expect(await encode('\x1b[>5u', key)).toBe(`\x1b[${main}::${base};5u`)
  },
)

// The Russian and Hungarian vectors in Ghostty's src/input/key_encode.zig.
it('matches native alternate and associated text fields', async () => {
  const ru = { ...press, code: 'Semicolon', text: 'ч' }
  expect(await encode('\x1b[>29u', ru)).toBe('\x1b[1095::59;;1095u')
  expect(await encode('\x1b[>29u', { ...ru, text: 'Ч', modifiers: shift })).toBe(
    '\x1b[1095:1063:59;2;1063u',
  )
  expect(await encode('\x1b[>29u', { ...ru, text: 'Ч', modifiers: { capsLock: true } })).toBe(
    '\x1b[1095::59;65;1063u',
  )
  expect(
    await encode('\x1b[>31u', {
      ...press,
      action: 'release',
      code: 'BracketLeft',
      text: '',
      unshiftedText: 'ő',
      modifiers: ctrl,
    }),
  ).toBe('\x1b[337::91;5:3u')
})

it('keeps the unshifted AZERTY symbol when Shift types a digit', async () => {
  const key = { ...press, code: 'Digit1', text: '1', unshiftedText: '&', modifiers: shift }
  expect(await encode('\x1b[>13u', key)).toBe('\x1b[38:49;2u')
  expect(await encode('', key)).toBe('1')
})

it('keeps legacy Ctrl and Alt encoding and falls back for absent text', async () => {
  const key = { ...press, code: 'KeyI', text: 'c' }
  expect(await encode('', { ...key, modifiers: ctrl })).toBe('\x03')
  expect(await encode('', { ...key, modifiers: { alt: 'unknown' } })).toBe('\x1bc')
  expect(await encode('\x1b[>5u', { ...key, text: '', modifiers: ctrl })).toBe('\x1b[105;5u')
})

it.each([
  ['AZERTY', 'KeyQ', 'A', '\x01', 97, '::113'],
  ['Dvorak', 'KeyI', 'C', '\x03', 99, '::105'],
  ['US', 'KeyA', 'A', '\x01', 97, ''],
  ['US', 'KeyC', 'C', '\x03', 99, ''],
] as const)(
  'keeps the %s Ctrl shortcut on %s with Caps Lock and Shift',
  async (_, code, text, control, point, alternate) => {
    const key = { ...press, code, text }
    const caps = { ...key, modifiers: { ...ctrl, capsLock: true } }
    const shifted = { ...key, modifiers: { ...ctrl, ...shift } }
    const both = { ...caps, text: text.toLowerCase(), modifiers: { ...caps.modifiers, ...shift } }
    expect(await encode('', caps)).toBe(control)
    expect(await encode('', shifted)).toBe(`\x1b[${point};6u`)
    expect(await encode('', both)).toBe(control)
    expect(await encode('\x1b[>5u', caps)).toBe(`\x1b[${point}${alternate};69u`)
    expect(await encode('\x1b[>5u', both)).toBe(`\x1b[${point}${alternate};70u`)
  },
)
