import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { cdp, server } from 'vitest/browser'
import { GhosttyRuntime } from '../../core/runtime.js'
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

function softBackspace(input: Fixture): void {
  input.key('keydown', { key: 'Unidentified', keyCode: 229 })
  document.execCommand('delete')
}

function compose(input: Fixture, kept: string, data: string): void {
  input.textarea.value = kept + data
  input.textarea.dispatchEvent(
    new InputEvent('input', { data, inputType: 'insertCompositionText', isComposing: true }),
  )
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

  it('is not sent again when the caret has moved', async () => {
    using input = await create()
    input.textarea.focus()

    type('ab')
    input.textarea.setSelectionRange(1, 1)
    type('x')
    await emptied(input.textarea)

    expect(input.output).toEqual(['ab', 'x'])
  })

  it('takes one Backspace per pressed Backspace', async () => {
    using input = await create()
    input.textarea.focus()

    type('ab')
    softBackspace(input)
    type('c')
    softBackspace(input)
    await emptied(input.textarea)

    expect(input.output).toEqual(['ab', '\x7f', 'c', '\x7f'])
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

  it('stays for a soft key, whose edit still follows', async () => {
    using input = await create()
    input.textarea.focus()

    type('ls')
    input.key('keydown', { key: 'Unidentified', keyCode: 229 })
    expect(input.textarea.value).toBe('ls')
    await emptied(input.textarea)

    expect(input.output).toEqual(['ls'])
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
    { name: 'unchanged', text: 'hello' },
    { name: 'changed', text: 'help' },
  ])('is not sent again when a composition leaves it $name', async ({ text }) => {
    using input = await create()
    input.textarea.focus()

    type('hello')
    input.textarea.dispatchEvent(new CompositionEvent('compositionstart'))
    compose(input, '', text)
    endComposition(input, text)
    await emptied(input.textarea)
    type('x')
    await emptied(input.textarea)

    expect(input.output).toEqual(['hello', 'x'])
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

describe('compositions from a real input method', () => {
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
    },
  )
})
