import { afterAll, beforeAll, expect, it } from 'vitest'
import { cdp, server, userEvent } from 'vitest/browser'
import { GhosttyRuntime } from '../../core/runtime.js'
import { inputFixture } from './input-fixture.js'

let runtime: GhosttyRuntime

beforeAll(async () => {
  runtime = await GhosttyRuntime.create()
})
afterAll(() => runtime.dispose())

const sentChunks = (output: readonly string[]) => output.filter((chunk) => chunk.length > 0)

// fcitx5 passes these keys on but keeps composing, and commits the text later.
it.each([
  { name: 'Alt+B', keys: '{Alt>}b{/Alt}', text: 'ni hao', commit: '你好' },
  { name: 'Ctrl+A', keys: '{Control>}a{/Control}', text: 'ni hao', commit: '你好' },
  { name: 'Ctrl+C', keys: '{Control>}c{/Control}', text: 'ni hao', commit: '你好' },
  { name: 'Ctrl+Z', keys: '{Control>}z{/Control}', text: 'ni hao', commit: '你好' },
  { name: 'Ctrl+Z', keys: '{Control>}z{/Control}', text: '하나', commit: '하나' },
])('sends $text once when $name interrupts composing it', async ({ keys, text, commit }) => {
  // Only Chromium lets a test compose text.
  if (server.browser !== 'chromium') return
  using input = await inputFixture(runtime, 'linux')
  input.textarea.focus()

  await cdp().send('Input.imeSetComposition', {
    text,
    selectionStart: text.length,
    selectionEnd: text.length,
  })
  expect(input.textarea.value).toBe(text)
  await userEvent.keyboard(keys)
  expect(sentChunks(input.output)).toEqual([])
  await cdp().send('Input.insertText', { text: commit })

  expect(sentChunks(input.output)).toEqual([commit])
  expect(input.textarea.value).toBe('')
})

it('sends nothing for a soft keyboard key that edits nothing', async () => {
  using input = await inputFixture(runtime, 'linux')
  const softKey = { key: 'Unidentified', code: '', keyCode: 229 }
  input.key('keydown', softKey)
  input.textarea.value = 'ls'
  input.textarea.dispatchEvent(new InputEvent('input', { inputType: 'insertText', data: 'ls' }))
  input.key('keyup', softKey)

  // Some Android keyboards send such a key before Enter.
  input.key('keydown', softKey)
  input.key('keyup', softKey)

  expect(input.output).toEqual(['ls'])
})

it.each([
  { platform: 'linux', inputType: 'deleteWordBackward', sent: '\x08' },
  { platform: 'linux', inputType: 'deleteWordForward', sent: '\x1b[3;5~' },
  { platform: 'mac', inputType: 'deleteWordBackward', sent: '\x1b\x7f' },
  { platform: 'mac', inputType: 'deleteWordForward', sent: '\x1b[3;3~' },
] as const)(
  'sends $inputType in the empty textarea once on $platform',
  async ({ platform, inputType, sent }) => {
    using input = await inputFixture(runtime, platform)

    // Chromium stops after `beforeinput`; others also report the edit.
    input.textarea.dispatchEvent(new InputEvent('beforeinput', { inputType }))
    expect(input.output).toEqual([sent])
    input.textarea.dispatchEvent(new InputEvent('input', { inputType }))
    expect(input.output).toEqual([sent])
  },
)
