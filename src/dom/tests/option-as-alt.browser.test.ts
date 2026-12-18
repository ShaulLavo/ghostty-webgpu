import { afterAll, beforeAll, expect, it } from 'vitest'
import { GhosttyRuntime } from '../../core/runtime.js'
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

it('types the composed character when Option is not Alt', async () => {
  using input = await inputFixture(runtime, 'mac')

  input.key('keydown', { altKey: true, code: 'KeyD', key: '∂', keyCode: 68 })

  expect(input.output).toEqual(['∂'])
})
