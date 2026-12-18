/**
 * The input textarea's text, split into what the controller already took and what is new.
 *
 * Android keyboards miss a textarea that is emptied while they edit it. They then delete text that
 * is no longer there, and the browser reports nothing, so taken text stays for one more task.
 */
export class TakenText {
  private taken = ''
  private timer: ReturnType<typeof setTimeout> | undefined

  constructor(
    private readonly textarea: HTMLTextAreaElement,
    /** A composition owns the textarea, and emptying it would end the composition. */
    private readonly held: () => boolean,
    private readonly keepsLast: () => boolean,
  ) {}

  /** Text added since the last `take`. Text that replaces taken text is not new. */
  fresh(): string {
    return this.added() ?? ''
  }

  /** The new part of a composition's final text, which may have reopened or replaced taken text. */
  committed(data: string, fresh: string): string {
    if (this.taken.length === 0) return data
    if (this.added() === undefined) return ''
    const reopened = fresh.length < data.length && (this.taken + fresh).endsWith(data)
    return reopened ? fresh : data
  }

  private added(): string | undefined {
    const { selectionEnd: end, value } = this.textarea
    if (value.startsWith(this.taken)) return value.slice(this.taken.length)
    const start = end - (value.length - this.taken.length)
    if (start < 0 || start >= end) return undefined
    if (value.slice(0, start) + value.slice(end) !== this.taken) return undefined
    return value.slice(start, end)
  }

  take(): void {
    clearTimeout(this.timer)
    this.timer = undefined
    this.taken = this.textarea.value
    if (this.taken.length > 0) this.timer = setTimeout(this.settle)
  }

  private readonly settle = (): void => {
    this.timer = undefined
    if (this.keepsLast() && !this.taken.endsWith('\n')) return
    this.emptyTaken()
  }

  /** Empties the textarea now, unless it holds nothing taken or a composition. */
  readonly emptyTaken = (): void => {
    if (this.taken.length > 0 && !this.held()) this.empty()
  }

  empty(): void {
    clearTimeout(this.timer)
    this.timer = undefined
    this.taken = ''
    this.textarea.value = ''
  }
}
