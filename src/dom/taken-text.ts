/** Counts as one taken character, so deleting it is one Backspace. */
const standIn = ' '

/**
 * The input textarea's text, split into what the controller already took and what is new.
 *
 * Soft keyboards read and edit the text they typed, and miss a textarea that is emptied while they
 * do. Their taken text therefore stays until something other than typing makes it stale.
 */
export class TakenText {
  private taken = ''
  /** What was taken when the current composition started. */
  private takenBefore = ''
  private wordDeleted = false
  private stale = false
  private timer: ReturnType<typeof setTimeout> | undefined

  constructor(
    private readonly textarea: HTMLTextAreaElement,
    /** A composition owns the textarea, and emptying it would end the composition. */
    private readonly held: () => boolean,
    /** Whether the keyboard still needs the text it typed. */
    private readonly needed: () => boolean,
  ) {}

  /** Forgets taken text from the first edited character on, and counts what must be deleted. */
  cut(): number {
    const { value } = this.textarea
    this.wordDeleted = false
    if (value.startsWith(this.taken)) return 0
    const changed = firstDifference(this.taken, value)
    // Stale text is not what the program would delete.
    if (this.stale) {
      this.taken = this.taken.slice(0, changed)
      return 0
    }
    const deletions = splitDeletions(this.taken)
    const kept = deletions.findLastIndex(({ index }) => index <= changed)
    this.taken = this.taken.slice(0, deletions[kept]!.index)
    const removed = deletions.length - kept
    this.wordDeleted = removed > 1
    return removed
  }

  /** Text after what was taken. */
  fresh(): string {
    return this.textarea.value.slice(this.taken.length)
  }

  beginComposition(): void {
    this.takenBefore = this.taken
  }

  /** What a composition that ends with `data` adds. It may have edited taken text anywhere. */
  committed(data: string): string {
    const { taken, takenBefore, textarea } = this
    if (taken !== takenBefore) return this.fresh()
    const beside = taken.length === 0 || textarea.value.startsWith(taken + data)
    return beside ? data : this.fresh()
  }

  take(): void {
    this.taken = this.textarea.value
    this.settleSoon()
  }

  /** Marks taken text as no longer what stands before the program's cursor. */
  release(): void {
    this.stale = true
    this.settleSoon()
  }

  /** Runs after the current edit, because a keyboard misses a change made inside it. */
  private settleSoon(): void {
    clearTimeout(this.timer)
    this.timer = setTimeout(this.settle)
  }

  private readonly settle = (): void => {
    this.timer = undefined
    if (this.stale || !this.needed() || this.taken.includes('\n')) {
      this.emptyTaken()
      return
    }
    if (this.wordDeleted) this.keepDeletable()
  }

  /** Google's keyboard stops sending Backspace once it has deleted a word and nothing is left. */
  private keepDeletable(): void {
    if (this.held() || this.textarea.value.length > 0) return
    this.textarea.value = standIn
    this.taken = standIn
  }

  /** Empties the textarea now, unless a composition holds it. */
  emptyTaken(): void {
    if (this.held()) return
    if (this.taken.length > 0) this.empty()
    this.stale = false
  }

  /** Empties a textarea that holds text nobody took, such as a cancelled composition's. */
  discardFresh(): void {
    if (this.textarea.value !== this.taken) this.empty()
  }

  empty(): void {
    clearTimeout(this.timer)
    this.timer = undefined
    this.taken = ''
    this.takenBefore = ''
    this.stale = false
    this.textarea.value = ''
  }
}

function firstDifference(before: string, after: string): number {
  let index = 0
  while (index < before.length && before[index] === after[index]) index += 1
  const splitsPair = index > 0 && before.codePointAt(index - 1)! > 0xffff
  return splitsPair ? index - 1 : index
}

/**
 * Splits text into what one Backspace deletes: a character and the zero-width ones after it.
 *
 * That is what bash does. It is less than a whole grapheme for skin tones, flags, joined emoji,
 * Thai's sara am and the vowels of Indian scripts that take their own column.
 */
function splitDeletions(text: string): RegExpExecArray[] {
  return Array.from(
    text.matchAll(
      /.(?:(?![\u00AD\u0600-\u0605\u06DD])[\p{Mn}\p{Me}\p{Cf}\u1160-\u11FF\uD7B0-\uD7FF])*/gsu,
    ),
  )
}
