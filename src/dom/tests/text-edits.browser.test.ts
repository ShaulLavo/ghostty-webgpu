import { afterAll, beforeAll, expect, it } from 'vitest'
import { cdp, server, userEvent } from 'vitest/browser'
import { GhosttyRuntime } from '../../core/runtime.js'
import { TerminalInputType } from '../../extensions/types.js'
import { editedLine } from './keyboard-edits.js'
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

type Fixture = Awaited<ReturnType<typeof inputFixture>>

function softKey(input: Fixture): void {
  input.key('keydown', { key: 'Unidentified', keyCode: 229 })
}

function compose(text: string, caret = text.length, replace?: readonly [number, number]) {
  return cdp().send('Input.imeSetComposition', {
    text,
    selectionStart: caret,
    selectionEnd: caret,
    ...(replace && { replacementStart: replace[0], replacementEnd: replace[1] }),
  })
}

async function deleteComposition(input: Fixture): Promise<void> {
  const { textarea, output } = input
  textarea.focus()
  softKey(input)
  document.execCommand('insertText', false, 'abc')
  const ends: string[] = []
  textarea.addEventListener('compositionend', (event) => ends.push(event.data))
  await compose('x', 0, [2, 3])
  await userEvent.keyboard('{Delete}')
  expect(ends).toEqual([])
  expect(output.join('')).toBe('abc\x7f')
  expect(textarea.value).toBe('ab')
}

it.skipIf(server.browser !== 'chromium').each(['physical', 'soft'])(
  'sends one Enter from a %s keyboard after Delete empties a composition without compositionend',
  async (keyboard) => {
    using input = await inputFixture(runtime, 'linux')
    const { output } = input
    await deleteComposition(input)
    if (keyboard === 'physical') {
      await userEvent.keyboard('x{Enter}')
      expect(output.join('')).toBe('abc\x7fx\r')
      return
    }
    softKey(input)
    document.execCommand('insertLineBreak')
    expect(output.join('')).toBe('abc\x7f\r')
  },
)

it.skipIf(server.browser !== 'chromium').each([
  { inputType: 'insertFromDrop', claim: true },
  { inputType: 'insertFromDrop', claim: false },
  { inputType: 'insertFromPaste', claim: true },
  { inputType: 'insertFromPaste', claim: false },
])(
  'keeps a newline from $inputType as paste after Delete (claimed: $claim)',
  async ({ inputType, claim }) => {
    const pastes: unknown[] = []
    using input = await inputFixture(
      runtime,
      'linux',
      {},
      {
        claimText(type, data) {
          if (type !== TerminalInputType.paste) return false
          pastes.push(data)
          return claim
        },
      },
    )
    input.session.write('\x1b[?2004h')
    await deleteComposition(input)
    const { textarea, output } = input
    textarea.value += '\n'
    textarea.dispatchEvent(new InputEvent('input', { inputType, data: '\n' }))
    expect(pastes).toEqual(['\n'])
    expect(output.join('')).toBe(claim ? 'abc\x7f' : 'abc\x7f\x1b[200~\n\x1b[201~')
  },
)

it.skipIf(server.browser !== 'chromium').each([
  { tap: false, reopen: true, commit: '', expected: ' ' },
  { tap: true, reopen: true, commit: ' ', expected: '  ' },
  { tap: true, reopen: false, commit: 'cㄴ', expected: 'cㄴ ' },
])(
  'keeps a trailing space when Backspace ends preedit and the next commit is "$commit"',
  async ({ tap, reopen, commit, expected }) => {
    using input = await inputFixture(runtime, 'linux')
    input.textarea.focus()
    await compose('x ', 1)
    if (tap) input.controller.releaseText()
    await userEvent.keyboard('{Backspace}{Backspace}')
    expect(input.textarea.value).toBe(' ')
    expect(editedLine(input.output)).toBe(' ')

    if (reopen) await compose('q', 0)
    if (commit) await cdp().send('Input.insertText', { text: commit })
    else await compose('')
    expect(editedLine(input.output)).toBe(expected)
  },
)

it.skipIf(server.browser !== 'chromium')(
  'keeps the remaining preedit local after a partial delete',
  async () => {
    using input = await inputFixture(runtime, 'linux')
    input.textarea.focus()
    await compose('xy', 0)
    await userEvent.keyboard('{Delete}')
    expect(input.textarea.value).toBe('y')
    expect(input.output).toEqual([])
    await cdp().send('Input.insertText', { text: 'z' })
    expect(input.output).toEqual(['z'])
  },
)

it.skipIf(server.browser !== 'chromium')(
  'follows the text Chromium restores on undo after Backspace in new preedit',
  async () => {
    using input = await inputFixture(runtime, 'linux')
    input.textarea.focus()
    softKey(input)
    document.execCommand('insertText', false, 'ab ')
    await compose('nih')
    await userEvent.keyboard('{Backspace}')
    expect(input.textarea.value).toBe('ab ni')
    expect(input.output).toEqual(['ab '])
    document.execCommand('undo')
    expect(input.textarea.value).toBe('ab nih')
    expect(input.output).toEqual(['ab ', 'nih'])
  },
)
