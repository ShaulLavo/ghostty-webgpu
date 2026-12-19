import { afterAll, beforeAll, expect, it } from 'vitest'
import { GhosttyRuntime } from '../../core/runtime.js'
import { TerminalSession } from '../../term/session.js'
import type { TerminalKeyInput } from '../../term/types.js'
import { createDomInputController } from '../input.js'
import { inputFixture } from './input-fixture.js'

let runtime: GhosttyRuntime

beforeAll(async () => {
  runtime = await GhosttyRuntime.create()
})
afterAll(() => runtime.dispose())

/** Presses a key and, unless the press was handled, makes the edit the browser would make. */
function pressAndEdit(textarea: HTMLTextAreaElement, init: KeyboardEventInit): boolean {
  const press = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
  textarea.dispatchEvent(press)
  if (press.defaultPrevented) return false
  const inputType = {
    Backspace: 'deleteContentBackward',
    Delete: 'deleteContentForward',
    Enter: 'insertLineBreak',
  }[init.key!]!
  textarea.dispatchEvent(new InputEvent('beforeinput', { inputType }))
  textarea.value = init.key === 'Enter' ? '\n' : ''
  textarea.dispatchEvent(new InputEvent('input', { inputType }))
  return true
}

// Linux `caps:backspace` and Colemak make CapsLock a Backspace; `code` still names the old key.
const remaps = [
  { key: 'Backspace', code: 'CapsLock', sent: '\x7f' },
  { key: 'Backspace', code: 'KeyW', sent: '\x7f' },
  { key: 'Delete', code: 'CapsLock', sent: '\x1b[3~' },
  { key: 'Delete', code: 'KeyR', sent: '\x1b[3~' },
  { key: 'Enter', code: 'CapsLock', sent: '\r' },
  { key: 'Enter', code: 'NumpadAdd', sent: '\r' },
  // Two keys swapped with each other.
  { key: 'Backspace', code: 'Delete', sent: '\x7f' },
  { key: 'Delete', code: 'Backspace', sent: '\x1b[3~' },
]
const cases = remaps.flatMap((remap) => [
  { ...remap, screenReader: false },
  { ...remap, screenReader: true },
])

it.each(cases)(
  'sends $key from a remapped $code once, with screenReaderMode $screenReader',
  async ({ key, code, sent, screenReader }) => {
    using input = await inputFixture(runtime, 'linux', { screenReaderMode: () => screenReader })
    for (const repeat of [false, true]) {
      expect(pressAndEdit(input.textarea, { key, code, repeat })).toBe(screenReader)
    }
    input.key('keyup', { key, code })
    pressAndEdit(input.textarea, { key, code })

    expect(input.output).toEqual([sent, sent, sent])
  },
)

it.each(cases)(
  'sends $key from a remapped $code once through a worker, with screenReaderMode $screenReader',
  async ({ key, code, sent, screenReader }) => {
    const session = await TerminalSession.create({ runtime: { kind: 'borrowed', runtime } })
    const output: string[] = []
    session.on('data', ({ bytes }) => output.push(new TextDecoder().decode(bytes)))
    const textarea = document.createElement('textarea')
    const controller = createDomInputController({
      // Like the worker, this answers after the browser has made its edit.
      encoding: {
        key: async (input: TerminalKeyInput) => session.key(input),
        paste: async (data) => session.paste(data),
        sendInput: async (data) => session.sendInput(data),
      },
      hooks: { screenReaderMode: () => screenReader },
      platform: 'linux',
      textarea,
      signal: new AbortController().signal,
      onError: (cause) => {
        throw cause
      },
    })

    pressAndEdit(textarea, { key, code })
    textarea.dispatchEvent(new KeyboardEvent('keyup', { key, code }))
    await Promise.resolve()
    controller.dispose()
    session.dispose()

    expect(output).toEqual([sent])
  },
)

it('sends Escape from a remapped CapsLock', async () => {
  using input = await inputFixture(runtime, 'linux')

  input.key('keydown', { key: 'Escape', code: 'CapsLock' })

  expect(input.output).toEqual(['\x1b'])
})

it.each([
  { key: 'Backspace', keyCode: 8, sent: '\x08' },
  { key: 'Delete', keyCode: 46, sent: '\x1b[3;5~' },
])('sends Ctrl+$key from the V key instead of pasting', async ({ key, keyCode, sent }) => {
  using input = await inputFixture(runtime, 'linux')

  const press = input.key('keydown', { key, keyCode, code: 'KeyV', ctrlKey: true })

  expect(press.defaultPrevented).toBe(true)
  expect(input.output).toEqual([sent])
})
