/** Counts as one taken character, so deleting it is one Backspace. */
const standIn = ' '

// Enable the browser's Copy menu without putting an unbounded selection into the edit buffer.
const copyMarker = '\u200b'

/**
 * The input textarea's text, split into what the controller already took and what is new.
 *
 * Soft keyboards read and edit the text they typed, and miss a textarea that is emptied while they
 * do. Their taken text therefore stays until something other than typing makes it stale.
 */
export class TakenText {
  private marked = false
  private taken = ''
  /** The line before the composition, even if a delete later sends part of it again. */
  private takenBefore = ''
  /** Where new text starts, and how much taken text follows it. */
  private freshStart = 0
  private takenAfter = 0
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

  showSelection(selected: boolean): boolean {
    if (!selected) {
      this.clearCopyMarker()
      return false
    }
    if (!this.textarea.matches(':focus')) return false
    if (this.textarea.value) return this.marked
    this.marked = true
    this.textarea.value = copyMarker
    this.textarea.select()
    return true
  }

  clearCopyMarker(): void {
    if (!this.marked) return
    this.marked = false
    if (this.textarea.value === copyMarker) this.textarea.value = ''
  }

  /** Finds the new text, and counts the taken characters that must be deleted before it. */
  cut(value = this.textarea.value): number {
    this.wordDeleted = false
    if (this.stale) {
      this.findTyped()
      return 0
    }
    this.takenAfter = 0
    this.freshStart = this.taken.length
    if (value.startsWith(this.taken)) return 0
    const changed = firstDifference(this.taken, value)
    const deletions = splitDeletions(this.taken)
    const kept = deletions.findLastIndex(({ index }) => index <= changed)
    this.freshStart = deletions[kept]!.index
    this.taken = this.taken.slice(0, this.freshStart)
    const removed = deletions.length - kept
    this.wordDeleted = removed > 1
    return removed
  }

  /** The program's cursor has left stale text, so only what was typed into it is new. */
  private findTyped(): void {
    const { selectionEnd, value } = this.textarea
    const after = value.slice(selectionEnd)
    this.takenAfter = this.taken.endsWith(after) ? after.length : 0
    const before = this.taken.slice(0, this.taken.length - this.takenAfter)
    this.freshStart = firstDifference(before, value.slice(0, value.length - this.takenAfter))
  }

  /** The new text that `cut` found. */
  fresh(value = this.textarea.value): string {
    return value.slice(this.freshStart, value.length - this.takenAfter)
  }

  /** A soft Enter can insert a newline before a suffix the program already has. */
  insertedLineBreak(): boolean {
    const { selectionEnd, value } = this.textarea
    if (value.length !== this.taken.length + 1 || value[selectionEnd - 1] !== '\n') return false
    return value.slice(0, selectionEnd - 1) + value.slice(selectionEnd) === this.taken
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

  /** A delete in new preedit stays local. Otherwise take what the delete left on the line. */
  takeCompositionDelete(): string | undefined {
    if (this.taken === this.takenBefore) return undefined
    const value = this.stale ? '' : this.fresh()
    this.take()
    return value
  }

  /** Chromium restores a separate edit on undo, but can clear the field for the whole composition. */
  undoValue(): string {
    return this.textarea.value || this.takenBefore
  }

  restoreDeleted(value: string): string {
    if (this.stale) return ''
    return this.fresh(value)
  }

  take(sent?: string): void {
    this.taken = this.textarea.value
    // Even after a tap, a field sent in full now stands at the program's cursor.
    if (sent === this.taken) this.stale = false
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
    this.marked = false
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
