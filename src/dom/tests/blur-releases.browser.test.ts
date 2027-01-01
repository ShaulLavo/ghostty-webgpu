import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { GhosttyRuntime } from '../../core/runtime.js'
import type { InputPlatform } from '../input.js'
import { inputFixture } from './input-fixture.js'

let runtime: GhosttyRuntime
beforeAll(async () => {
  runtime = await GhosttyRuntime.create()
})
afterAll(() => runtime.dispose())

const control = { code: 'ControlLeft', key: 'Control' }
const rightControl = { code: 'ControlRight', key: 'Control' }
const shift = { code: 'ShiftLeft', key: 'Shift' }
const capsLock = { code: 'CapsLock', key: 'CapsLock' }
const a = { code: 'KeyA', key: 'a' }
const altGraph = { ctrlKey: true, altKey: true, modifierAltGraph: true }

type KeyStep = readonly ['keydown' | 'keyup', KeyboardEventInit]
const cases: readonly {
  readonly name: string
  readonly platform?: InputPlatform
  readonly steps: readonly KeyStep[]
  readonly released: readonly string[]
}[] = [
  {
    name: 'a key whose modifier is already up',
    steps: [
      ['keydown', { ...control, ctrlKey: true }],
      ['keydown', { ...a, ctrlKey: true }],
      ['keyup', control],
    ],
    released: ['\x1b[97;1:3u'],
  },
  {
    name: 'a key pressed before its modifier',
    steps: [
      ['keydown', a],
      ['keydown', { ...control, ctrlKey: true }],
    ],
    released: ['\x1b[97;5:3u', '\x1b[57442;1:3u'],
  },
  {
    name: 'a modifier alone',
    steps: [['keydown', { ...control, ctrlKey: true }]],
    released: ['\x1b[57442;1:3u'],
  },
  {
    name: 'a chord, key first',
    steps: [
      ['keydown', { ...control, ctrlKey: true }],
      ['keydown', { ...shift, ctrlKey: true, shiftKey: true }],
      ['keydown', { ...a, key: 'A', ctrlKey: true, shiftKey: true }],
    ],
    released: ['\x1b[97;6:3u', '\x1b[57442;2:3u', '\x1b[57441;1:3u'],
  },
  {
    name: 'both sides of one modifier',
    steps: [
      ['keydown', { ...control, ctrlKey: true }],
      ['keydown', { ...rightControl, ctrlKey: true }],
    ],
    released: ['\x1b[57442;5:3u', '\x1b[57448;1:3u'],
  },
  {
    name: 'a modifier under one held since before focus',
    steps: [['keydown', { ...shift, ctrlKey: true, shiftKey: true }]],
    released: ['\x1b[57441;5:3u'],
  },
  {
    name: 'a key under a modifier that went up unseen',
    steps: [
      ['keydown', { ...control, ctrlKey: true }],
      ['keydown', { ...a, ctrlKey: true }],
      ['keydown', { code: 'KeyB', key: 'b' }],
    ],
    released: ['\x1b[97;1:3u', '\x1b[98;1:3u', '\x1b[57442;1:3u'],
  },
  {
    name: 'a key under a modifier held since before focus that went up unseen',
    steps: [
      ['keydown', { ...a, ctrlKey: true }],
      ['keydown', { code: 'KeyB', key: 'b' }],
    ],
    released: ['\x1b[97;1:3u', '\x1b[98;1:3u'],
  },
  {
    name: 'a key under a modifier that went down unseen',
    steps: [
      ['keydown', a],
      ['keydown', { code: 'KeyB', key: 'b', ctrlKey: true }],
    ],
    released: ['\x1b[97;5:3u', '\x1b[98;5:3u'],
  },
  {
    name: 'a key held while Caps Lock was switched on unseen',
    steps: [
      ['keydown', a],
      ['keydown', { code: 'KeyB', key: 'B', modifierCapsLock: true }],
    ],
    released: ['\x1b[97;65:3u', '\x1b[98;65:3u'],
  },
  {
    name: 'a key held while Caps Lock was switched on',
    steps: [
      ['keydown', a],
      ['keydown', { ...capsLock, modifierCapsLock: true }],
      ['keyup', { ...capsLock, modifierCapsLock: true }],
    ],
    released: ['\x1b[97;65:3u'],
  },
  {
    name: 'AltGr text with Shift added',
    platform: 'windows',
    steps: [
      ['keydown', { ...control, ctrlKey: true }],
      ['keydown', { code: 'AltRight', key: 'AltGraph', ...altGraph }],
      ['keydown', { code: 'KeyQ', key: '@', ...altGraph }],
      ['keydown', { ...shift, ...altGraph, shiftKey: true }],
    ],
    released: ['\x1b[64;2:3u', '\x1b[57442;4:3u', '\x1b[57449;2:3u', '\x1b[57441;1:3u'],
  },
]

describe.each([false, true])('worker %s', (worker) => {
  it.each(cases)('releases $name on blur', async ({ platform = 'linux', steps, released }) => {
    using input = await inputFixture(runtime, platform, {}, { worker })
    input.session.write('\x1b[>11u')
    for (const [type, init] of steps) input.key(type, init)
    input.output.length = 0
    input.controller.interrupt()
    expect(input.output).toEqual(released)
  })
})
