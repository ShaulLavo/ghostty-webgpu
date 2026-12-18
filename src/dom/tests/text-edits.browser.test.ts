import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { cdp, server, userEvent } from 'vitest/browser'
import { GhosttyRuntime } from '../../core/runtime.js'
import { inputFixture } from './input-fixture.js'

type Input = Awaited<ReturnType<typeof inputFixture>>

let runtime: GhosttyRuntime

beforeAll(async () => {
  runtime = await GhosttyRuntime.create()
})
afterAll(() => runtime.dispose())

const sentChunks = ({ output }: Input) => output.filter((chunk) => chunk.length > 0)

function edit(input: Input, inputType: string, value: string, init: InputEventInit = {}) {
  input.textarea.dispatchEvent(new InputEvent('beforeinput', { inputType, ...init }))
  input.textarea.value = value
  input.textarea.dispatchEvent(new InputEvent('input', { inputType, ...init }))
}

function compose(input: Input, text: string) {
  input.textarea.dispatchEvent(new CompositionEvent('compositionstart'))
  edit(input, 'insertCompositionText', text, { data: text, isComposing: true })
}

describe('an edit the browser makes during a composition', () => {
  it.each([
    { name: 'Ctrl+Z', init: { key: 'z', code: 'KeyZ', keyCode: 90, ctrlKey: true }, key: '\x1a' },
    { name: 'Alt+B', init: { key: 'b', code: 'KeyB', keyCode: 66, altKey: true }, key: '\x1bb' },
    { name: 'Backspace', init: { key: 'Backspace', code: 'Backspace', keyCode: 8 }, key: '\x7f' },
    { name: 'Left', init: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 }, key: '\x1b[D' },
  ])('sends the text, then $name that the input method left alone', async ({ init, key }) => {
    using input = await inputFixture(runtime, 'linux')
    compose(input, '하나')
    expect(input.preedit).toBe('하나')

    const press = input.key('keydown', { isComposing: true, ...init })

    expect(press.defaultPrevented).toBe(true)
    expect(sentChunks(input)).toEqual(['하나', key])
    expect(input.preedit).toBe('')
    expect(input.textarea.value).toBe('')

    // The input method may still finish the composition it lost.
    input.textarea.dispatchEvent(new CompositionEvent('compositionend', { data: '하나' }))
    compose(input, '둘')
    input.textarea.dispatchEvent(new CompositionEvent('compositionend', { data: '둘' }))
    expect(sentChunks(input)).toEqual(['하나', key, '둘'])
  })

  it.each([
    { name: 'a key the input method takes', init: { key: 'Backspace', keyCode: 229 } },
    { name: 'Shift', init: { key: 'Shift', code: 'ShiftLeft', keyCode: 16, shiftKey: true } },
    { name: 'Control', init: { key: 'Control', code: 'ControlLeft', keyCode: 17, ctrlKey: true } },
    { name: 'Command+C', init: { key: 'c', code: 'KeyC', keyCode: 67, metaKey: true } },
    { name: 'a letter', init: { key: 'a', code: 'KeyA', keyCode: 65 } },
  ])('keeps composing after $name', async ({ init }) => {
    using input = await inputFixture(runtime, 'linux')
    compose(input, '하나')

    const press = input.key('keydown', { isComposing: true, ...init })

    expect(press.defaultPrevented).toBe(false)
    expect(sentChunks(input)).toEqual([])
    expect(input.preedit).toBe('하나')
  })

  it.each([
    { name: 'an undo', inputType: 'historyUndo', value: '한', sent: ['한'] },
    { name: 'a delete', inputType: 'deleteContentBackward', value: '하', sent: ['하'] },
    { name: 'an undo of everything', inputType: 'historyUndo', value: '', sent: [] },
  ])('sends what $name without a key leaves', async ({ inputType, value, sent }) => {
    using input = await inputFixture(runtime, 'linux')
    compose(input, '하나')

    edit(input, inputType, value)

    expect(sentChunks(input)).toEqual(sent)
    expect(input.preedit).toBe('')
    input.key('keydown', { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 })
    expect(sentChunks(input)).toEqual([...sent, '\x1b[D'])
  })

  it('handles a real composition and real keys', async ({ skip }) => {
    if (server.browser !== 'chromium') skip('Only Chromium lets a test compose text')
    using input = await inputFixture(runtime, 'linux')
    input.textarea.focus()
    const composeReal = (text: string) =>
      cdp().send('Input.imeSetComposition', {
        text,
        selectionStart: text.length,
        selectionEnd: text.length,
      })

    await composeReal('하')
    await composeReal('하나')
    expect(input.preedit).toBe('하나')
    await userEvent.keyboard('{Control>}z{/Control}')
    await composeReal('ab')
    await userEvent.keyboard('{Backspace}')

    expect(sentChunks(input)).toEqual(['하나', '\x1a', 'ab', '\x7f'])
    expect(input.preedit).toBe('')
    expect(input.textarea.value).toBe('')
  })
})

describe("a soft keyboard's delete that the empty textarea hides", () => {
  const softKey = { key: 'Unidentified', code: '', keyCode: 229 }
  const type = (input: Input, text: string) => {
    input.key('keydown', softKey)
    edit(input, 'insertText', text, { data: text })
    input.key('keyup', softKey)
  }
  const pressSoftKey = (input: Input) => {
    input.key('keydown', softKey)
    input.key('keyup', softKey)
  }

  it.each(['hello', ' hello'])('takes back the swiped word %j', async (word) => {
    using input = await inputFixture(runtime, 'linux')
    type(input, word)

    pressSoftKey(input)
    expect(sentChunks(input)).toEqual([word, '\x7f', '\x7f', '\x7f', '\x7f', '\x7f'])

    // Google's keyboard follows its own undo with an edit that changes nothing.
    pressSoftKey(input)
    expect(sentChunks(input)).toHaveLength(6)
  })

  it('sends one Backspace once another key has moved the cursor', async () => {
    using input = await inputFixture(runtime, 'linux')
    type(input, 'hello')
    input.key('keydown', { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 })

    pressSoftKey(input)

    expect(sentChunks(input)).toEqual(['hello', '\x1b[D', '\x7f'])
  })

  it('still deletes when the release of a hardware Backspace was lost', async () => {
    using input = await inputFixture(runtime, 'linux')
    input.key('keydown', { key: 'Backspace', code: 'Backspace', keyCode: 8 })
    type(input, 'a')

    pressSoftKey(input)

    expect(sentChunks(input)).toEqual(['\x7f', 'a', '\x7f'])
  })

  it('sends nothing for the empty edit that follows a composition', async () => {
    using input = await inputFixture(runtime, 'linux')
    compose(input, '하나')
    input.key('keydown', softKey)
    input.textarea.dispatchEvent(new CompositionEvent('compositionend', { data: '하나' }))
    input.key('keyup', softKey)

    pressSoftKey(input)

    expect(sentChunks(input)).toEqual(['하나'])
  })
})

describe('a word delete in the empty textarea', () => {
  it.each([
    { platform: 'linux', inputType: 'deleteWordBackward', sent: '\x08' },
    { platform: 'linux', inputType: 'deleteWordForward', sent: '\x1b[3;5~' },
    { platform: 'mac', inputType: 'deleteWordBackward', sent: '\x1b\x7f' },
    { platform: 'mac', inputType: 'deleteWordForward', sent: '\x1b[3;3~' },
  ] as const)('sends $inputType once on $platform', async ({ platform, inputType, sent }) => {
    using input = await inputFixture(runtime, platform)

    // Chromium stops after `beforeinput`; others also report the edit.
    input.textarea.dispatchEvent(new InputEvent('beforeinput', { inputType }))
    expect(sentChunks(input)).toEqual([sent])
    input.textarea.dispatchEvent(new InputEvent('input', { inputType }))
    expect(sentChunks(input)).toEqual([sent])
  })
})
