import { afterAll, beforeAll, expect, it } from 'vitest'
import { GhosttyRuntime } from '../../core/runtime.js'
import { inputFixture } from './input-fixture.js'

let runtime: GhosttyRuntime
beforeAll(async () => {
  runtime = await GhosttyRuntime.create()
})
afterAll(() => runtime.dispose())

const control = { code: 'ControlLeft', key: 'Control' }
const hidden = { key: 'Process', keyCode: 229 }
const letter = { code: 'KeyN', key: 'n', isComposing: true }

it.each([
  { worker: false, release: 'during' },
  { worker: false, release: 'after' },
  { worker: true, release: 'during' },
  { worker: true, release: 'after' },
] as const)(
  'releases a modifier pressed while composing, $release the composition, worker $worker',
  async ({ worker, release }) => {
    using input = await inputFixture(runtime, 'linux', {}, { worker })
    input.session.write('\x1b[>11u')
    input.textarea.dispatchEvent(new CompositionEvent('compositionstart'))
    input.key('keydown', letter)
    input.key('keydown', { ...control, ctrlKey: true, isComposing: true })
    input.key('keyup', { ...letter, ctrlKey: true })
    if (release === 'after')
      input.textarea.dispatchEvent(new CompositionEvent('compositionend', { data: '' }))
    input.key('keyup', { ...control, isComposing: release === 'during' })
    expect(input.output).toEqual(['\x1b[57442;5u', '\x1b[57442;1:3u'])
  },
)

it.each([
  { code: 'CapsLock', number: 57358, worker: false },
  { code: 'CapsLock', number: 57358, worker: true },
  { code: 'NumLock', number: 57360, worker: false },
  { code: 'NumLock', number: 57360, worker: true },
])('releases $code pressed while composing, worker $worker', async ({ code, number, worker }) => {
  using input = await inputFixture(runtime, 'linux', {}, { worker })
  input.session.write('\x1b[>11u')
  input.textarea.dispatchEvent(new CompositionEvent('compositionstart'))
  input.key('keydown', { code, key: code, isComposing: true })
  input.key('keyup', { code, key: code, isComposing: true })
  expect(input.output).toEqual([`\x1b[${number}u`, `\x1b[${number};1:3u`])
})

it.each([false, true])(
  'sends nothing for a Control key remapped to Escape while composing, worker %s',
  async (worker) => {
    using input = await inputFixture(runtime, 'linux', {}, { worker })
    input.session.write('\x1b[>11u')
    input.textarea.dispatchEvent(new CompositionEvent('compositionstart'))
    const escape = { code: 'ControlRight', key: 'Escape' }
    input.key('keydown', { ...escape, isComposing: true })
    input.textarea.dispatchEvent(new CompositionEvent('compositionend', { data: '' }))
    input.key('keyup', escape)
    expect(input.output).toEqual([])
  },
)

it.each([
  { name: 'a letter', press: { code: 'KeyA', key: 'a' }, up: {}, worker: false },
  { name: 'a letter', press: { code: 'KeyA', key: 'a' }, up: {}, worker: true },
  // Firefox hides the key from the page while an input method is active.
  { name: 'a hidden letter', press: { code: 'KeyA', key: 'a' }, up: hidden, worker: false },
  { name: 'a hidden letter', press: { code: 'KeyA', key: 'a' }, up: hidden, worker: true },
])('releases $name held since before composing, worker $worker', async ({ press, up, worker }) => {
  using input = await inputFixture(runtime, 'linux', {}, { worker })
  input.session.write('\x1b[>11u')
  input.key('keydown', press)
  input.textarea.dispatchEvent(new CompositionEvent('compositionstart'))
  input.key('keydown', letter)
  input.key('keydown', { ...press, repeat: true, isComposing: true })
  input.key('keyup', { ...press, ...up, isComposing: true })
  input.key('keyup', letter)
  expect(input.output).toEqual(['\x1b[97u', '\x1b[97;1:3u'])
})

it('sends nothing for a modifier while composing without Kitty flags', async () => {
  using input = await inputFixture(runtime, 'linux')
  input.textarea.dispatchEvent(new CompositionEvent('compositionstart'))
  input.key('keydown', { ...control, ctrlKey: true, isComposing: true })
  input.key('keyup', { ...control, isComposing: true })
  expect(input.output).toEqual([])
})
