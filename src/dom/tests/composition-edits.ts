import { cdp } from 'vitest/browser'
import type { inputFixture } from './input-fixture.js'
import {
  codepointOffsets,
  editedLine,
  type Random,
  randomNumbers,
  sendable,
  someText,
} from './keyboard-edits.js'

type Fixture = Awaited<ReturnType<typeof inputFixture>>
const letters = Array.from('abco e\u0301中한하ㄴ👍🏽กี')

export const Ending = {
  commit: 'commit',
  cancel: 'cancel',
  undo: 'undo',
} as const
type Ending = (typeof Ending)[keyof typeof Ending]

const backspace = { key: 'Backspace', windowsVirtualKeyCode: 8 }
const alternatives = [
  { ...backspace, modifiers: 2 },
  { key: 'Delete', windowsVirtualKeyCode: 46 },
] as const

function correction(random: Random) {
  const value = someText(1 + random(4), letters, random)
  const points = codepointOffsets(value)
  const end = random(3) ? points.length - 1 : random(points.length)
  const start = random(5) ? end : random(end + 1)
  return { text: value, selectionStart: points[start]!, selectionEnd: points[end]! }
}

async function pressDelete(random: Random, wordOrForward: boolean): Promise<void> {
  const key = wordOrForward ? alternatives[random(alternatives.length)]! : backspace
  for (const type of ['rawKeyDown', 'keyUp'] as const) {
    await cdp().send('Input.dispatchKeyEvent', { type, code: key.key, ...key })
  }
}

async function edit(random: Random, initial: string): Promise<void> {
  const points = codepointOffsets(initial)
  const end = random(points.length)
  const start = random(end + 1)
  const count = 2 + random(5)
  await cdp().send('Input.imeSetComposition', {
    ...correction(random),
    replacementStart: points[start]!,
    replacementEnd: points[end]!,
  })
  for (let index = 1; index < count; index++) {
    if (random(3) === 0) await nextTask()
    const operation = random(5)
    if (operation < 2) await cdp().send('Input.imeSetComposition', correction(random))
    else await pressDelete(random, operation === 4)
  }
  if (random(3) === 0) await nextTask()
}

function nextTask(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve))
}

async function finish(random: Random, ending: Ending): Promise<void> {
  if (ending === Ending.undo) {
    document.execCommand('undo')
    return
  }
  if (ending === Ending.cancel) {
    await cdp().send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 })
    return
  }
  await cdp().send('Input.insertText', { text: someText(1 + random(3), letters, random) })
}

/** Compare the shell's line with the last browser edit, before the textarea is cleared. */
export async function checkEnding(
  input: Fixture,
  seed: number,
  ending: Ending,
): Promise<string | undefined> {
  const random = randomNumbers(seed)
  const initial = someText(3 + random(8), letters, random)
  const { textarea, output } = input
  let before = initial
  let value = initial
  const read = () => (value = sendable(textarea.value))
  // A cancelled composition can clear the field inside the controller's own event listener.
  textarea.addEventListener('compositionstart', () => (before = read()), true)
  textarea.addEventListener('input', read, true)
  textarea.addEventListener('compositionend', read, true)
  textarea.focus()
  input.key('keydown', { key: 'Unidentified', keyCode: 229 })
  document.execCommand('insertText', false, initial)
  await edit(random, initial)
  await finish(random, ending)
  await nextTask()
  const line = editedLine(output)
  // Undo can clear the textarea along with the composition it interrupted.
  const expected = ending === Ending.undo && value === '' ? before : value
  if (line === expected) return
  return JSON.stringify({ seed, initial, before, value, line })
}
