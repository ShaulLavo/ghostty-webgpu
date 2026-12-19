import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest'
import { cdp, server } from 'vitest/browser'
import { GhosttyRuntime } from '../../core/runtime.js'
import { Terminal } from '../terminal.js'
import { emptied, inputFixture } from './input-fixture.js'

let runtime: GhosttyRuntime

beforeAll(async () => {
  runtime = await GhosttyRuntime.create()
})
afterAll(() => runtime.dispose())
afterEach(() => vi.useRealTimers())

type Fixture = Awaited<ReturnType<typeof inputFixture>>

const modes = [
  { name: 'main thread', hooks: {}, options: {} },
  { name: 'worker', hooks: {}, options: { worker: true } },
  { name: 'screen reader', hooks: { screenReaderMode: () => true }, options: {} },
]

// Edits made without awaiting in between all reach the textarea before it is emptied.
function type(text: string): void {
  document.execCommand('insertText', false, text)
}

/** Typing from a keyboard that sends no `code`, whose text stays in the textarea. */
function softType(input: Fixture, text: string): void {
  input.key('keydown', { key: 'Unidentified', keyCode: 229 })
  type(text)
}

/** What a keyboard does with text it can still see, such as a tapped suggestion. */
function replaceEnd(input: Fixture, length: number, text: string): void {
  const end = input.textarea.value.length
  input.textarea.setSelectionRange(end - length, end)
  type(text)
}

/** Lets the controller act on the last edit, which it does one task later. */
function settled(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 20))
}

function softBackspace(input: Fixture): void {
  input.key('keydown', { key: 'Unidentified', keyCode: 229 })
  document.execCommand('delete')
}

/** The iPhone's Korean keyboard, which sends each letter by replacing the syllable before it. */
function iphoneKorean(input: Fixture, letter: string, syllable: string, replaced: boolean): void {
  input.key('keydown', { key: letter, code: 'Unidentified', keyCode: 0 })
  if (replaced) document.execCommand('delete')
  type(syllable)
}

function compose(input: Fixture, kept: string, data: string): void {
  input.textarea.value = kept + data
  input.textarea.dispatchEvent(
    new InputEvent('input', { data, inputType: 'insertCompositionText', isComposing: true }),
  )
}

function plainBackspace(textarea: HTMLTextAreaElement, value: string, caret: number): void {
  textarea.value = value
  textarea.setSelectionRange(caret, caret)
  textarea.dispatchEvent(new InputEvent('input', { inputType: 'deleteContentBackward' }))
}

function endComposition(input: Fixture, data: string): void {
  input.textarea.dispatchEvent(new CompositionEvent('compositionend', { data }))
}

describe.each(modes)('text the $name terminal already took', ({ hooks, options }) => {
  const create = () => inputFixture(runtime, 'linux', hooks, options)

  it('leaves the textarea one task after the edit, where a keyboard notices', async () => {
    using input = await create()
    input.textarea.focus()

    type('hello')

    expect(input.textarea.value).toBe('hello')
    await emptied(input.textarea)
    expect(input.output).toEqual(['hello'])
  })

  it('is not sent again with the next edits', async () => {
    using input = await create()
    input.textarea.focus()

    for (const text of ['l', 'l', 'hello', ' ', 'hello', '中🙂']) type(text)
    await emptied(input.textarea)
    type('x')
    await emptied(input.textarea)

    expect(input.output).toEqual(['l', 'l', 'hello', ' ', 'hello', '中🙂', 'x'])
  })

  it('is forgotten when a keyboard moves the caret in it', async () => {
    using input = await create()
    input.textarea.focus()

    softType(input, 'ab')
    input.textarea.setSelectionRange(1, 1)
    await emptied(input.textarea)
    type('x')

    expect(input.output).toEqual(['ab', 'x'])
  })

  it('takes one Backspace per pressed Backspace', async () => {
    using input = await create()
    input.textarea.focus()

    type('ab')
    softBackspace(input)
    type('c')
    softBackspace(input)
    softBackspace(input)

    expect(input.output).toEqual(['ab', '\x7f', 'c', '\x7f', '\x7f'])
  })

  it('leaves at once for a key the terminal sends itself', async () => {
    using input = await create()
    input.textarea.focus()

    type('ls')
    input.key('keydown', { key: 'Enter', code: 'Enter', keyCode: 13 })
    expect(input.textarea.value).toBe('')
    type('x')
    await emptied(input.textarea)

    expect(input.output).toEqual(['ls', '\r', 'x'])
  })

  it('stays for a soft keyboard, which edits it later', async () => {
    using input = await create()
    input.textarea.focus()

    softType(input, 'hello')
    await settled()
    expect(input.textarea.value).toBe('hello')
    softType(input, ' hello')
    await settled()
    softBackspace(input)

    expect(input.output).toEqual(['hello', ' hello', '\x7f'])
  })

  it('joins into syllables with the Korean keyboard of an iPhone', async () => {
    using input = await create()
    input.textarea.focus()

    iphoneKorean(input, 'ㅎ', 'ㅎ', false)
    await settled()
    iphoneKorean(input, 'ㅏ', '하', true)
    await settled()
    iphoneKorean(input, 'ㄴ', '한', true)
    await settled()
    expect(input.textarea.value).toBe('한')
    input.key('keydown', { key: ' ', code: 'Space', keyCode: 32 })

    expect(input.output).toEqual(['ㅎ', '\x7f', '하', '\x7f', '한', ' '])
    expect(input.textarea.value).toBe('')
  })

  it('is deleted character by character when a keyboard deletes a word at once', async () => {
    using input = await create()
    input.textarea.focus()

    softType(input, 'ls né🙂')
    await settled()
    input.textarea.setSelectionRange(3, input.textarea.value.length)
    softBackspace(input)

    expect(input.output).toEqual(['ls né🙂', '\x7f', '\x7f', '\x7f'])
    expect(input.textarea.value).toBe('ls ')
  })

  it('leaves something to delete after a keyboard deleted all of it at once', async () => {
    using input = await create()
    input.textarea.focus()

    softType(input, 'hi')
    await settled()
    input.textarea.select()
    softBackspace(input)
    await expect.poll(() => input.textarea.value).toBe(' ')
    softBackspace(input)
    softType(input, 'x')

    expect(input.output).toEqual(['hi', '\x7f', '\x7f', '\x7f', 'x'])
  })

  it('changes in the program when a keyboard replaces it', async () => {
    using input = await create()
    input.textarea.focus()

    softType(input, 'say hello')
    await settled()
    replaceEnd(input, 5, 'help ')

    expect(input.output).toEqual(['say hello', '\x7f', '\x7f', 'p '])
  })

  // As in bash, one Backspace deletes a character and the zero-width marks after it.
  it.each([
    { name: 'a Thai vowel', from: 'ที่', to: 'ทำ', deletes: 1, sent: 'ทำ' },
    { name: 'a Hindi vowel', from: 'कुल', to: 'कूल', deletes: 2, sent: 'कूल' },
    {
      name: 'a Hindi vowel with its own column',
      from: 'यह दिन',
      to: 'यह दीन',
      deletes: 2,
      sent: 'ीन',
    },
    { name: 'a skin tone', from: '👍🏽', to: '👍🏿', deletes: 1, sent: '🏿' },
    { name: 'an accent', from: 'cafe\u0301', to: 'cafe\u0300', deletes: 1, sent: 'e\u0300' },
  ])('keeps its letter when a keyboard replaces $name', async ({ from, to, deletes, sent }) => {
    using input = await create()
    input.textarea.focus()

    softType(input, from)
    await settled()
    replaceEnd(input, from.length, to)

    expect(input.output.slice(1).join('')).toBe('\x7f'.repeat(deletes) + sent)
  })

  it('keeps its letter when a keyboard adds or deletes only a mark', async () => {
    using input = await create()
    input.textarea.focus()

    softType(input, 'กี')
    softType(input, '\u0E48')
    input.textarea.dispatchEvent(new CompositionEvent('compositionstart'))
    compose(input, '', 'กี')
    compose(input, '', 'กี่')
    endComposition(input, 'กี่')

    expect(input.output).toEqual(['กี', '\u0E48', '\x7f', 'กี่'])
  })

  it.each([
    { name: 'a line break', act: (input: Fixture) => softType(input, '\n') },
    { name: 'input from elsewhere', act: (input: Fixture) => input.controller.releaseText() },
    {
      name: 'an undo',
      act: (input: Fixture) =>
        input.textarea.dispatchEvent(new InputEvent('input', { inputType: 'historyUndo' })),
    },
    {
      name: 'a word delete',
      act: (input: Fixture) => {
        input.textarea.value = 'l'
        input.textarea.dispatchEvent(new InputEvent('input', { inputType: 'deleteWordBackward' }))
      },
    },
  ])('is forgotten after $name', async ({ act }) => {
    using input = await create()
    input.textarea.focus()

    softType(input, 'ls')
    await settled()
    expect(input.textarea.value).toBe('ls')
    act(input)
    await emptied(input.textarea)
  })

  it.each([
    { name: 'typed', typed: 'ab', edit: () => type('ab') },
    {
      name: 'composed',
      typed: '하나',
      edit: ({ textarea }: Fixture) => {
        textarea.dispatchEvent(new CompositionEvent('compositionstart'))
        for (const data of ['하', '하나']) {
          textarea.value = `x${data}a RIGHT`
          textarea.setSelectionRange(1 + data.length, 1 + data.length)
          const inputType = 'insertCompositionText'
          textarea.dispatchEvent(new InputEvent('input', { data, inputType, isComposing: true }))
        }
        textarea.dispatchEvent(new CompositionEvent('compositionend', { data: '하나' }))
      },
    },
  ])('is not sent again when text is $name into it after the caret moved', async (test) => {
    using input = await create()
    input.textarea.focus()

    softType(input, 'xa RIGHT')
    input.textarea.setSelectionRange(1, 1)
    input.textarea.dispatchEvent(new Event('selectionchange'))
    test.edit(input)
    await emptied(input.textarea)

    expect(input.output).toEqual(['xa RIGHT', test.typed])
  })

  it.each([
    { released: false, suffix: ' world' },
    { released: true, suffix: '' },
  ])(
    'sends the suffix once on plain Backspace unless released ($released)',
    async ({ released, suffix }) => {
      using input = await create()
      const { textarea, output } = input
      textarea.focus()
      softType(input, 'hello world')
      textarea.dispatchEvent(new CompositionEvent('compositionstart'))
      compose(input, '', 'help world')
      const cut = `hello world${'\x7f'.repeat(8)}`
      expect(output.join('')).toBe(cut)
      if (released) input.controller.releaseText()

      plainBackspace(textarea, 'hel world', 3)
      expect(output.join('')).toBe(cut + suffix)
      endComposition(input, 'hel')
      expect(output.join('')).toBe(cut + suffix)
      if (released) await emptied(textarea)
      textarea.setSelectionRange(textarea.value.length, textarea.value.length)
      softType(input, '!')
      expect(output.join('')).toBe(cut + suffix + '!')
    },
  )

  it('commits new text once after a tap and Backspace', async () => {
    using input = await create()
    const { textarea, output } = input
    textarea.focus()
    textarea.dispatchEvent(new CompositionEvent('compositionstart'))
    compose(input, '', 'nih')
    input.controller.releaseText()
    plainBackspace(textarea, 'ni', 2)
    expect(output).toEqual([])
    endComposition(input, 'ni')
    await emptied(textarea)
    expect(output).toEqual(['ni'])
  })

  it('keeps the suffix when Delete empties a composition without ending it', async () => {
    using input = await create()
    const { textarea, output } = input
    textarea.focus()
    softType(input, 'c한 ')
    textarea.dispatchEvent(new CompositionEvent('compositionstart'))
    compose(input, '', 'x한 ')
    textarea.dispatchEvent(new InputEvent('beforeinput', { inputType: 'deleteContentForward' }))
    textarea.value = '한 '
    textarea.setSelectionRange(0, 0)
    textarea.dispatchEvent(
      new InputEvent('input', { inputType: 'insertCompositionText', isComposing: true }),
    )
    const deleted = `c한 ${'\x7f'.repeat(3)}한 `
    expect(output.join('')).toBe(deleted)

    textarea.dispatchEvent(new CompositionEvent('compositionstart'))
    compose(input, '', 'a한 ')
    endComposition(input, 'a')
    expect(output.join('')).toBe(deleted + '\x7f\x7fa한 ')
  })

  it('keeps a plain delete in new preedit local until commit', async () => {
    using input = await create()
    const { textarea, output } = input
    textarea.focus()
    textarea.dispatchEvent(new CompositionEvent('compositionstart'))
    compose(input, '', 'nih')
    plainBackspace(textarea, 'ni', 2)
    expect(output).toEqual([])
    compose(input, '', '你')
    endComposition(input, '你')
    expect(output).toEqual(['你'])
  })

  it('restores the original line when undo clears the field after Delete', async () => {
    using input = await create()
    const { textarea, output } = input
    textarea.focus()
    softType(input, 'hello world')
    textarea.dispatchEvent(new CompositionEvent('compositionstart'))
    compose(input, '', 'help world')
    textarea.dispatchEvent(new InputEvent('beforeinput', { inputType: 'deleteContentForward' }))
    compose(input, '', 'hel world')
    textarea.value = ''
    textarea.dispatchEvent(new InputEvent('input', { inputType: 'historyUndo' }))
    expect(output.join('')).toBe(`hello world${'\x7f'.repeat(8)} world${'\x7f'.repeat(6)}lo world`)
  })

  it('comes back when an undo interrupts a composition that changed it', async () => {
    using input = await create()
    input.textarea.focus()

    softType(input, 'hello world')
    input.textarea.dispatchEvent(new CompositionEvent('compositionstart'))
    compose(input, '', 'help world')
    input.textarea.value = 'hello world'
    input.textarea.dispatchEvent(new InputEvent('input', { inputType: 'historyUndo' }))
    await emptied(input.textarea)
    type('!')

    expect(input.output.join('')).toBe(`hello world${'\x7f'.repeat(8)}lo world!`)
  })

  it('is not sent again with a paste', async () => {
    using input = await create()
    input.textarea.focus()
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', 'pasted')
    const paste = new ClipboardEvent('paste', { clipboardData, cancelable: true })
    Object.defineProperty(paste, 'clipboardData', { value: clipboardData })

    type('ab')
    input.textarea.dispatchEvent(paste)
    type('c')
    await emptied(input.textarea)

    expect(input.output).toEqual(['ab', 'pasted', 'c'])
  })

  it('stays in the textarea until a composition that started beside it ends', async () => {
    using input = await create()
    input.textarea.focus()

    type('ab')
    input.textarea.dispatchEvent(new CompositionEvent('compositionstart'))
    compose(input, 'ab', '하')
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(input.textarea.value).toBe('ab하')
    compose(input, 'ab', '하나')
    endComposition(input, '하나')
    await emptied(input.textarea)

    expect(input.output).toEqual(['ab', '하나'])
  })

  it('is not sent again when a composition reopens it', async () => {
    using input = await create()
    input.textarea.focus()

    type('ab cd')
    input.textarea.dispatchEvent(new CompositionEvent('compositionstart'))
    compose(input, 'ab ', 'cde')
    endComposition(input, 'cde')
    await emptied(input.textarea)

    expect(input.output).toEqual(['ab cd', 'e'])
  })

  it.each([
    { name: 'unchanged', text: 'hello', sent: [] },
    { name: 'shorter', text: 'hel', sent: ['\x7f', '\x7f'] },
    { name: 'changed', text: 'help', sent: ['\x7f', '\x7f', 'p'] },
  ])('follows a composition that leaves it $name', async ({ text, sent }) => {
    using input = await create()
    input.textarea.focus()

    type('hello')
    input.textarea.dispatchEvent(new CompositionEvent('compositionstart'))
    compose(input, '', text)
    endComposition(input, text)
    await emptied(input.textarea)
    type('x')
    await emptied(input.textarea)

    expect(input.output).toEqual(['hello', ...sent, 'x'])
  })

  it.each([
    { from: 'helo ', word: 'hello', after: ' ', deletes: 2, sent: 'lo ' },
    { from: 'teh ', word: 'the', after: ' ', deletes: 3, sent: 'he ' },
    { from: 'hello world', word: 'help', after: ' world', deletes: 8, sent: 'p world' },
    { from: 'hello world', word: 'hello', after: ' world', deletes: 0, sent: '' },
    { from: 'hello world', word: '', after: ' world', deletes: 11, sent: ' world' },
  ])(
    'follows a composition that turns "$from" into "$word$after"',
    async ({ from, word, after, deletes, sent }) => {
      using input = await create()
      input.textarea.focus()

      softType(input, from)
      input.textarea.dispatchEvent(new CompositionEvent('compositionstart'))
      compose(input, '', word + after)
      endComposition(input, word)
      await settled()

      expect(input.output.slice(1).join('')).toBe('\x7f'.repeat(deletes) + sent)
    },
  )

  it('is not deleted by a composition that reopens it after input from elsewhere', async () => {
    using input = await create()
    input.textarea.focus()

    softType(input, 'hello')
    input.textarea.dispatchEvent(new CompositionEvent('compositionstart'))
    input.controller.releaseText()
    compose(input, '', 'help')
    endComposition(input, 'help')
    await emptied(input.textarea)

    expect(input.output).toEqual(['hello', 'p'])
  })

  it.each(['reset', 'dispose'] as const)('is gone after a %s, with its timer', async (action) => {
    using input = await create()
    input.textarea.focus()

    type('ab')
    if (action === 'reset') input.controller.resetTransientState()
    if (action === 'dispose') input.controller.dispose()
    expect(input.textarea.value).toBe('')
    input.textarea.value = 'page text'
    await new Promise((resolve) => setTimeout(resolve, 20))

    expect(input.textarea.value).toBe('page text')
    expect(input.output).toEqual(['ab'])
  })

  it('leaves only the next letter for a claim', async () => {
    // A touch toolbar's Ctrl takes the next typed letter.
    let armed = false
    const claimed: unknown[] = []
    const claimText = (_type: unknown, data: unknown) => {
      if (!armed) return false
      armed = false
      claimed.push(data)
      return true
    }
    using input = await inputFixture(runtime, 'linux', hooks, { ...options, claimText })
    input.textarea.focus()

    type('ls')
    armed = true
    type('c')
    type('d')
    await emptied(input.textarea)

    expect(claimed).toEqual(['c'])
    expect(input.output).toEqual(['ls', 'd'])
  })
})

describe.each(modes)('a composition the $name terminal is reading', ({ hooks, options }) => {
  const create = () => inputFixture(runtime, 'linux', hooks, options)

  it('is sent when a line break got into the textarea during it', async () => {
    using input = await create()
    input.textarea.focus()

    input.textarea.dispatchEvent(new CompositionEvent('compositionstart'))
    compose(input, '', 'か')
    input.textarea.value = 'か\n'
    input.textarea.dispatchEvent(
      new InputEvent('input', { inputType: 'insertCompositionText', isComposing: true }),
    )
    endComposition(input, 'か')
    await emptied(input.textarea)

    expect(input.output).toEqual(['か'])
  })

  it('is sent before a key that follows it at once', async () => {
    using input = await create()
    input.textarea.focus()

    input.textarea.dispatchEvent(new CompositionEvent('compositionstart'))
    compose(input, '', 'か')
    input.textarea.value = 'か\n'
    endComposition(input, 'か!')
    input.key('keydown', { key: 'Enter', code: 'Enter', keyCode: 13 })
    await emptied(input.textarea)

    expect(input.output).toEqual(['か!', '\r'])
  })

  it('is over after an undo, so the next keys work', async () => {
    using input = await create()
    input.textarea.focus()

    input.textarea.dispatchEvent(new CompositionEvent('compositionstart'))
    compose(input, '', '하')
    input.textarea.value = ''
    for (const type of ['beforeinput', 'input'])
      input.textarea.dispatchEvent(new InputEvent(type, { inputType: 'historyUndo' }))
    input.key('keydown', { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 })
    input.textarea.dispatchEvent(
      new InputEvent('beforeinput', { inputType: 'deleteContentBackward' }),
    )
    input.textarea.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertLineBreak' }))
    input.textarea.value = '\n'
    input.textarea.dispatchEvent(new InputEvent('input', { inputType: 'insertLineBreak' }))
    await emptied(input.textarea)

    expect(input.output).toEqual(['\x1b[D', '\x7f', '\r'])
  })
})

it.each([
  { name: 'text sent from code', act: (terminal: Terminal) => terminal.sendInput('x') },
  {
    name: 'a toolbar key',
    act: (terminal: Terminal) =>
      terminal.key({
        code: 'ArrowLeft',
        action: 'press',
        composing: false,
        modifiers: {},
        text: '',
      }),
  },
  {
    name: 'a tap on the terminal',
    act: (terminal: Terminal) =>
      terminal.element!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })),
  },
])('a soft keyboard cannot edit its text after $name', async ({ act }) => {
  const host = document.createElement('div')
  host.style.cssText = 'width:480px;height:160px'
  document.body.append(host)
  const terminal = await Terminal.create({
    rendererMode: 'canvas2d-fill-text',
    runtime: { kind: 'borrowed', runtime },
  })
  onTestFinished(() => {
    terminal.dispose()
    host.remove()
  })
  await terminal.open(host)
  const textarea = terminal.textarea!
  textarea.focus()
  textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Unidentified', keyCode: 229 }))
  type('ls')
  await settled()
  expect(textarea.value).toBe('ls')
  act(terminal)
  await emptied(textarea)
})

describe('compositions from a real input method', () => {
  it.skipIf(server.browser !== 'chromium').each(['commit', 'correct', 'undo'])(
    'keeps the rest of the line after Backspace in a reopened word and a subsequent %s',
    async (action) => {
      using input = await inputFixture(runtime, 'linux')
      const { textarea, output } = input
      textarea.focus()
      softType(input, 'hello world')
      const session = cdp()
      await session.send('Input.imeSetComposition', {
        text: 'help',
        selectionStart: 4,
        selectionEnd: 4,
        replacementStart: 0,
        replacementEnd: 5,
      })
      expect(textarea.value).toBe('help world')
      const edits: string[] = []
      textarea.addEventListener('input', (event) => {
        const edit = event as InputEvent
        if (!edit.isComposing) edits.push(edit.inputType)
      })
      const key = { key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 }
      await session.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...key })
      await session.send('Input.dispatchKeyEvent', { type: 'keyUp', ...key })

      expect(edits).toEqual(['deleteContentBackward'])
      expect(textarea.value).toBe('hel world')
      const deleted = `hello world${'\x7f'.repeat(8)} world`
      expect(output.join('')).toBe(deleted)

      if (action === 'commit') {
        await session.send('Input.insertText', { text: 'hel' })
        expect(output.join('')).toBe(deleted)
        return
      }
      if (action === 'undo') {
        document.execCommand('undo')
        expect(textarea.value).toBe('help world')
        expect(output.join('')).toBe(deleted + '\x7f'.repeat(6) + 'p world')
        return
      }
      await session.send('Input.imeSetComposition', {
        text: 'held',
        selectionStart: 4,
        selectionEnd: 4,
      })
      await session.send('Input.insertText', { text: 'held' })
      expect(output.join('')).toBe(deleted + '\x7f'.repeat(6) + 'd world')
    },
  )

  it.skipIf(server.browser !== 'chromium')(
    'sends only what is new beside or over text that is still in the textarea',
    async () => {
      using input = await inputFixture(runtime, 'linux')
      input.textarea.focus()
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const session = cdp()
      const setComposition = (text: string, replace?: readonly [number, number]) =>
        session.send('Input.imeSetComposition', {
          text,
          selectionStart: text.length,
          selectionEnd: text.length,
          ...(replace && { replacementStart: replace[0], replacementEnd: replace[1] }),
        })

      await session.send('Input.insertText', { text: 'ab' })
      await setComposition('하')
      vi.runAllTimers()
      expect(input.textarea.value).toBe('ab하')
      await setComposition('하나')
      await session.send('Input.insertText', { text: '하나' })
      expect(input.output).toEqual(['ab', '하나'])

      await setComposition('나비', [3, 4])
      await session.send('Input.insertText', { text: '나비' })
      expect(input.output).toEqual(['ab', '하나', '비'])

      vi.runAllTimers()
      expect(input.textarea.value).toBe('')

      softType(input, 'helo ')
      await setComposition('hello', [0, 4])
      await session.send('Input.insertText', { text: 'hello' })
      expect(input.output.slice(3).join('')).toBe('helo \x7f\x7flo ')

      vi.runAllTimers()
      input.output.length = 0
      input.controller.resetTransientState()
      softType(input, 'hello world')
      await setComposition('help', [0, 5])
      document.execCommand('undo')
      expect(input.output.join('')).toBe(`hello world${'\x7f'.repeat(8)}lo world`)
    },
  )
})
