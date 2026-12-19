/** Characters that share bases, marks and prefixes, so that edits often start inside a character. */
const alphabet = Array.from(
  'alo e\u0301é中か\u3099ש\u05C1' +
    'ทก\u0E35\u0E48\u0E33' +
    'कल\u0941\u0942\u0940\u093F\u094D' +
    '한하ㄴ\u1112\u1161\u11AB' +
    '👍🏽🏿👩\u200D👧🇮🇱❤\uFE0F1\u20E3',
)

/** Of those, the characters that bash 5.3 deletes together with the one before them. */
const joined = new Set(
  '\u0301\u3099\u05C1\u0E35\u0E48\u0941\u0942\u094D\u1161\u11AB\u200D\uFE0F\u20E3',
)

const backspace = '\x7f'

/** The line a program like bash has after reading `output`. */
export function editedLine(output: readonly string[]): string {
  const line: string[] = []
  for (const character of output.join('')) {
    if (character !== backspace) {
      line.push(character)
      continue
    }
    while (line.length > 1 && joined.has(line.at(-1)!)) line.pop()
    line.pop()
  }
  return line.join('')
}

/** A keyboard that edits the textarea. Offsets count UTF-16 units. */
export interface Keyboard {
  /** Types `text` over a range, or deletes the range when `text` is empty. */
  replace(start: number, end: number, text: string): unknown
  /** Reopens a range as a composition, changes it step by step and commits the last text. */
  compose(start: number, end: number, texts: readonly string[]): unknown
}

export type Random = (limit: number) => number

/** Repeatable random numbers below a limit (mulberry32). */
export function randomNumbers(seed: number): Random {
  let state = seed
  return (limit) => {
    state = (state + 0x6d2b79f5) | 0
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
    return ((mixed ^ (mixed >>> 14)) >>> 0) % limit
  }
}

export function someText(length: number, letters: readonly string[], random: Random): string {
  return Array.from({ length }, () => letters[random(letters.length)]).join('')
}

export function codepointOffsets(value: string): number[] {
  const offsets = [0]
  for (const character of value) offsets.push(offsets.at(-1)! + character.length)
  return offsets
}

/** Makes one random edit and describes it. */
async function editOnce(
  keyboard: Keyboard,
  value: string,
  letters: readonly string[],
  random: Random,
): Promise<string> {
  // Keyboards edit whole code points, but not always whole characters.
  const offsets = codepointOffsets(value)
  const end = random(2) === 0 ? offsets.length - 1 : random(offsets.length)
  const start = random(end + 1)
  const range = [offsets[start]!, offsets[end]!] as const
  if (random(2) === 0) {
    const text = someText(random(4), letters, random)
    await keyboard.replace(...range, text)
    return `replace ${range.join('-')} with ${JSON.stringify(text)}`
  }
  const before = Array.from(value.slice(...range))
  const texts = Array.from(
    { length: 1 + random(3) },
    () => before.slice(0, random(4)).join('') + someText(random(3), letters, random),
  )
  if (random(4) === 0) texts.push(before.join(''))
  await keyboard.compose(...range, texts)
  return `compose ${range.join('-')} as ${JSON.stringify(texts)}`
}

/** Text as UTF-8 carries it. Chromium's input method can leave half of an emoji behind. */
export function sendable(text: string): string {
  return new TextDecoder('utf-8', { ignoreBOM: true }).decode(new TextEncoder().encode(text))
}

export interface RandomEdits {
  readonly keyboard: Keyboard
  readonly output: readonly string[]
  readonly seed: number
  readonly textarea: HTMLTextAreaElement
  /** Lets the controller finish with the last edit. */
  readonly settled: () => Promise<unknown>
}

/** Edits until the textarea is emptied. Returns the number of edits, and throws at a wrong one. */
export async function editRandomly(options: RandomEdits): Promise<number> {
  const { keyboard, output, seed, settled, textarea } = options
  const random = randomNumbers(seed)
  // Few letters repeat often, which hides where an edit started.
  const letters = Array.from({ length: 2 + random(10) }, () => alphabet[random(alphabet.length)]!)
  const edits: string[] = []
  // The controller may empty the textarea soon after an edit, when the caret is not at the end.
  let value = ''
  const read = () => (value = sendable(textarea.value))
  let composing = false
  textarea.addEventListener('input', read)
  textarea.addEventListener('compositionstart', () => (composing = true))
  textarea.addEventListener('compositionend', () => {
    composing = false
    read()
  })
  while (edits.length < 12) {
    edits.push(await editOnce(keyboard, textarea.value, letters, random))
    if (random(2) === 0) await settled()
    // Chromium may never end a cancelled composition whose text joined the character beside it.
    if (composing) break
    const line = editedLine(output)
    if (line !== value) {
      const result = `${JSON.stringify(value)}, but the program has ${JSON.stringify(line)}`
      throw new Error(`seed ${seed}: ${edits.join(', ')} gives ${result}`)
    }
    if (value.length === 0 || sendable(textarea.value) !== value) break
  }
  return edits.length
}
