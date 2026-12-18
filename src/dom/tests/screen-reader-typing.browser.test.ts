import { afterAll, beforeAll, expect, it } from 'vitest'
import { userEvent } from 'vitest/browser'
import { GhosttyRuntime } from '../../core/runtime.js'
import { createDomInputController } from '../input.js'
import { inputFixture } from './input-fixture.js'

let runtime: GhosttyRuntime

beforeAll(async () => {
  runtime = await GhosttyRuntime.create()
})
afterAll(() => runtime.dispose())

it('sends each typed key once while the browser also types it for a screen reader', async () => {
  using input = await inputFixture(runtime, 'linux', { screenReaderMode: () => true })
  let edits = 0
  input.textarea.addEventListener('input', () => (edits += 1))
  input.textarea.focus()

  await userEvent.keyboard('aab B1 {Enter}{Backspace}')

  expect(input.output.join('')).toBe('aab B1 \r\x7f')
  expect(edits).toBeGreaterThanOrEqual(7)
  expect(input.textarea.value).toBe('')
})

it.each([
  { key: 'Enter', code: 'NumpadEnter', inputType: 'insertLineBreak', value: '\n', sent: '\r' },
  {
    key: 'Delete',
    code: 'NumpadDecimal',
    inputType: 'deleteContentForward',
    value: '',
    sent: '\x1b[3~',
  },
])('sends number pad $key once', async ({ key, code, inputType, value, sent }) => {
  using input = await inputFixture(runtime, 'linux', { screenReaderMode: () => true })
  for (const repeat of [false, true]) {
    expect(input.key('keydown', { key, code, repeat }).defaultPrevented).toBe(false)
    // The browser then edits the textarea itself.
    input.textarea.dispatchEvent(new InputEvent('beforeinput', { inputType }))
    input.textarea.value = value
    input.textarea.dispatchEvent(new InputEvent('input', { inputType }))
  }
  input.key('keyup', { key, code })

  expect(input.output).toEqual([sent, sent])
})

it('still sends text that no key typed', async () => {
  using input = await inputFixture(runtime, 'linux', { screenReaderMode: () => true })
  input.textarea.focus()

  await userEvent.keyboard('a')
  document.execCommand('insertText', false, 'dictated')

  expect(input.output).toEqual(['a', 'dictated'])
})

it('sends each typed key once when a worker encodes it', async () => {
  const textarea = document.createElement('textarea')
  document.body.append(textarea)
  const sent: string[] = []
  const send = async (text: string) => {
    sent.push(text)
    return new TextEncoder().encode(text)
  }
  const controller = createDomInputController({
    encoding: {
      key: (input) => send(input.action === 'press' ? input.text : ''),
      paste: send,
      sendInput: (data) => send(String(data)),
    },
    hooks: { screenReaderMode: () => true },
    platform: 'linux',
    textarea,
    signal: new AbortController().signal,
    onError: (cause) => {
      throw cause
    },
  })
  textarea.focus()

  await userEvent.keyboard('ab')
  controller.dispose()
  textarea.remove()

  expect(sent.join('')).toBe('ab')
})
