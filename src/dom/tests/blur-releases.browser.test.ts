import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { GhosttyRuntime } from '../../core/runtime.js'
import { inputFixture } from './input-fixture.js'

let runtime: GhosttyRuntime
beforeAll(async () => {
  runtime = await GhosttyRuntime.create()
})
afterAll(() => runtime.dispose())

const control = { code: 'ControlLeft', key: 'Control' }
const rightControl = { code: 'ControlRight', key: 'Control' }
const shift = { code: 'ShiftLeft', key: 'Shift' }
const a = { code: 'KeyA', key: 'a' }

type KeyStep = readonly ['keydown' | 'keyup', KeyboardEventInit]
const cases: readonly {
  readonly name: string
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
]

describe.each([false, true])('worker %s', (worker) => {
  it.each(cases)('releases $name on blur', async ({ steps, released }) => {
    using input = await inputFixture(runtime, 'linux', {}, { worker })
    input.session.write('\x1b[>11u')
    for (const [type, init] of steps) input.key(type, init)
    input.output.length = 0
    input.controller.interrupt()
    expect(input.output).toEqual(released)
  })
})
