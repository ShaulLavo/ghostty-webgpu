import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { cdp, server } from 'vitest/browser'
import { GhosttyRuntime } from '../../core/runtime.js'
import { checkEnding, Ending } from './composition-edits.js'
import { inputFixture } from './input-fixture.js'
import { editRandomly, type Keyboard } from './keyboard-edits.js'

const seeds = Array.from({ length: 200 }, (_, index) => index + 1)

let runtime: GhosttyRuntime

beforeAll(async () => {
  runtime = await GhosttyRuntime.create()
})
afterAll(() => runtime.dispose())

type Fixture = Awaited<ReturnType<typeof inputFixture>>

function caretToEnd({ textarea }: Fixture): void {
  textarea.setSelectionRange(textarea.value.length, textarea.value.length)
}

/** A key without a `code`, which keeps the text in the textarea. */
function softKey(input: Fixture): void {
  input.key('keydown', { key: 'Unidentified', keyCode: 229 })
}

function replace(input: Fixture, start: number, end: number, text: string): void {
  softKey(input)
  input.textarea.setSelectionRange(start, end)
  if (text.length > 0) document.execCommand('insertText', false, text)
  if (text.length === 0 && start < end) document.execCommand('delete')
  caretToEnd(input)
}

const Finish = {
  end: 'end',
  lateInput: 'lateInput',
  backspace: 'backspace',
} as const

/** Compositions made of events. Firefox sends the last `input` after `compositionend`. */
function eventKeyboard(input: Fixture, finish: (typeof Finish)[keyof typeof Finish]): Keyboard {
  const { textarea } = input
  const inputAfterEnd = finish === Finish.lateInput
  const inputEvent = (data: string, isComposing: boolean) =>
    textarea.dispatchEvent(
      new InputEvent('input', { data, inputType: 'insertCompositionText', isComposing }),
    )
  return {
    replace: (start, end, text) => replace(input, start, end, text),
    compose(start, end, texts) {
      const before = textarea.value.slice(0, start)
      const after = textarea.value.slice(end)
      const last = texts.at(-1)!
      softKey(input)
      textarea.dispatchEvent(new CompositionEvent('compositionstart'))
      for (const text of inputAfterEnd ? texts.slice(0, -1) : texts) {
        textarea.value = before + text + after
        inputEvent(text, true)
      }
      if (finish === Finish.backspace) {
        textarea.value = before + last + 'p' + after
        inputEvent(last + 'p', true)
      }
      textarea.value = before + last + after
      if (finish === Finish.backspace)
        textarea.dispatchEvent(new InputEvent('input', { inputType: 'deleteContentBackward' }))
      textarea.dispatchEvent(new CompositionEvent('compositionend', { data: last }))
      if (inputAfterEnd) inputEvent(last, false)
      caretToEnd(input)
    },
  }
}

/** Chromium's own compositions. */
function inputMethodKeyboard(input: Fixture): Keyboard {
  const session = cdp()
  return {
    replace: (start, end, text) => replace(input, start, end, text),
    async compose(start, end, texts) {
      // An empty text starts no composition. It only moves the caret, which drops the text.
      const first = texts.findIndex((text) => text.length > 0)
      if (first === -1) return
      const last = texts.at(-1)!
      const moveCaret = () => caretToEnd(input)
      input.textarea.addEventListener('compositionend', moveCaret)
      softKey(input)
      let replacement: object = { replacementStart: start, replacementEnd: end }
      for (const text of texts.slice(first)) {
        const caret = { selectionStart: text.length, selectionEnd: text.length }
        await session.send('Input.imeSetComposition', { text, ...caret, ...replacement })
        replacement = {}
      }
      // An empty composition has already ended.
      if (last.length > 0) await session.send('Input.insertText', { text: last })
      input.textarea.removeEventListener('compositionend', moveCaret)
    },
  }
}

const keyboards = [
  { name: 'composition events', create: (input: Fixture) => eventKeyboard(input, Finish.end) },
  {
    name: 'a late last input event',
    create: (input: Fixture) => eventKeyboard(input, Finish.lateInput),
  },
  {
    name: 'a plain Backspace before compositionend',
    create: (input: Fixture) => eventKeyboard(input, Finish.backspace),
  },
]
if (server.browser === 'chromium')
  keyboards.push({ name: 'a real input method', create: inputMethodKeyboard })

describe.each(keyboards)('random keyboard edits with $name', ({ create }) => {
  it('leave the program with the text in the textarea', async () => {
    let edits = 0
    for (const seed of seeds) {
      using input = await inputFixture(runtime, 'linux')
      input.textarea.focus()
      edits += await editRandomly({
        keyboard: create(input),
        output: input.output,
        seed,
        textarea: input.textarea,
        settled: () => new Promise((resolve) => setTimeout(resolve, 5)),
      })
    }
    expect(edits).toBeGreaterThan(seeds.length * 2)
  }, 120_000)
})

it.skipIf(server.browser !== 'chromium').each(Object.values(Ending))(
  'keeps the shell line after random IME edits followed by %s',
  async (ending) => {
    const errors: string[] = []
    for (let seed = 1; seed <= 500; seed++) {
      using input = await inputFixture(runtime, 'linux')
      const mismatch = await checkEnding(input, seed, ending)
      if (mismatch) errors.push(mismatch)
    }
    expect(errors).toEqual([])
  },
  300_000,
)
