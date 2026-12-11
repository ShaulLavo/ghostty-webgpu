import { History, type HistoryOptions } from './history.js'
import { Action, type EditCommand } from './keymap.js'
import { EditModel, Kill, type EditSnapshot } from './model.js'
import { createLineEditorError } from './structured-errors.js'

/** How a read finished. */
export const ReadResultKind = {
  submit: 'submit',
  interrupt: 'interrupt',
  end: 'end',
} as const
export type ReadResultKind = (typeof ReadResultKind)[keyof typeof ReadResultKind]
export type ReadResult =
  | { readonly kind: typeof ReadResultKind.submit; readonly text: string }
  | { readonly kind: typeof ReadResultKind.interrupt }
  | { readonly kind: typeof ReadResultKind.end }
export interface ReadOptions {
  readonly prompt: string
  readonly secondaryPrompt?: string
  readonly signal?: AbortSignal
}
export interface SessionOptions {
  readonly history?: History | HistoryOptions
  readonly complete?: (
    line: string,
    cursor: number,
    signal: AbortSignal,
  ) => readonly string[] | Promise<readonly string[]>
  readonly isComplete?: (text: string, signal: AbortSignal) => boolean | Promise<boolean>
}
/** Events a read session emits to its renderer. */
export const SessionEventKind = {
  change: 'change',
  clear: 'clear',
  finish: 'finish',
  output: 'output',
  candidates: 'candidates',
} as const
export type SessionEventKind = (typeof SessionEventKind)[keyof typeof SessionEventKind]
export type SessionEvent =
  | {
      readonly kind:
        | typeof SessionEventKind.change
        | typeof SessionEventKind.clear
        | typeof SessionEventKind.finish
    }
  | { readonly kind: typeof SessionEventKind.output; readonly text: string }
  | { readonly kind: typeof SessionEventKind.candidates; readonly values: readonly string[] }

interface Reading {
  readonly options: ReadOptions
  readonly resolve: (result: ReadResult) => void
  readonly reject: (error: unknown) => void
  readonly detach: () => void
}
type State = { kind: 'idle' } | { kind: 'reading'; read: Reading } | { kind: 'disposed' }
interface Candidates {
  revision: number
  values: readonly string[]
}

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

function commonPrefix(values: readonly string[]): string {
  const candidates = values.map((value) =>
    Array.from(segmenter.segment(value), ({ segment }) => segment),
  )
  let prefix = ''
  for (const [index, segment] of (candidates[0] ?? []).entries()) {
    if (!candidates.every((candidate) => candidate[index] === segment)) break
    prefix += segment
  }
  return prefix
}

export class ReadSession {
  readonly model: EditModel
  private state: State = { kind: 'idle' }
  private candidates: Candidates | undefined
  private work: AbortController | undefined
  private action = 0
  private readonly options: SessionOptions
  private readonly emit: (event: SessionEvent) => void

  constructor(options: SessionOptions = {}, emit: (event: SessionEvent) => void = () => {}) {
    this.options = options
    this.model = new EditModel(
      options.history instanceof History ? options.history : new History(options.history),
    )
    this.emit = emit
  }

  get active(): boolean {
    return this.state.kind === 'reading'
  }

  get prompt(): { primary: string; secondary: string } | undefined {
    if (this.state.kind !== 'reading') return undefined
    const { options } = this.state.read
    return { primary: options.prompt, secondary: options.secondaryPrompt ?? '> ' }
  }

  read(options: ReadOptions): Promise<ReadResult> {
    if (this.state.kind === 'disposed')
      return Promise.reject(createLineEditorError('DISPOSED', { state: this.state.kind }))
    if (this.active)
      return Promise.reject(createLineEditorError('READ_PENDING', { state: this.state.kind }))
    if (options.signal?.aborted)
      return Promise.reject(createLineEditorError('READ_ABORTED', { aborted: true }))
    this.model.reset()
    this.action++
    return new Promise((resolve, reject) => {
      const abort = () => this.abort(read)
      const detach = () => options.signal?.removeEventListener('abort', abort)
      const read: Reading = { options, resolve, reject, detach }
      this.state = { kind: 'reading', read }
      options.signal?.addEventListener('abort', abort, { once: true })
      try {
        this.emit({ kind: SessionEventKind.change })
      } catch (cause) {
        detach()
        reject(cause)
        if (!this.isReading(read)) return
        this.state = { kind: 'idle' }
        this.cancelWork()
      }
    })
  }

  async dispatch(command: EditCommand): Promise<void> {
    if (this.state.kind !== 'reading') return
    const read = this.state.read
    if (command.kind === Action.clear) {
      this.emit({ kind: SessionEventKind.clear })
      return
    }
    const action = ++this.action
    if (command.kind === Action.complete) return this.complete(read, action)
    this.cancelWork()
    if (!this.currentAction(read, action)) return
    if (command.kind === Action.submit) return this.submit(read, action)
    if (command.kind === Action.interrupt) {
      this.model.reset()
      try {
        this.emit({ kind: SessionEventKind.output, text: '^C\r\n' })
      } finally {
        this.finish(read, { kind: ReadResultKind.interrupt })
      }
      return
    }
    if (command.kind === Action.eof && this.model.snapshot.text === '') {
      this.finish(read, { kind: ReadResultKind.end })
      return
    }
    this.edit(command)
    this.emit({ kind: SessionEventKind.change })
  }

  dispose(): void {
    if (this.state.kind === 'disposed') return
    const read = this.state.kind === 'reading' ? this.state.read : undefined
    this.state = { kind: 'disposed' }
    this.model.reset()
    read?.detach()
    read?.reject(createLineEditorError('DISPOSED', { state: 'reading' }))
    this.cancelWork()
    if (read) this.emit({ kind: SessionEventKind.finish })
  }

  private edit(command: EditCommand): void {
    switch (command.kind) {
      case 'insert':
        this.model.insert(command.text)
        return
      case Action.newline:
        this.model.insert('\n')
        return
      case Action.left:
      case Action.right:
      case Action.start:
      case Action.end:
      case Action.wordLeft:
      case Action.wordRight:
        this.model.move(command.kind)
        return
      case Action.backspace:
        this.model.delete('backward')
        return
      case Action.delete:
      case Action.eof:
        this.model.delete('forward')
        return
      case Action.killWord:
        this.model.kill(Kill.word)
        return
      case Action.killStart:
        this.model.kill(Kill.start)
        return
      case Action.killEnd:
        this.model.kill(Kill.end)
        return
      case Action.yank:
        this.model.yank()
        return
      case Action.previous:
      case Action.next:
        this.model.recall(command.kind)
        return
      case Action.search:
        this.model.search()
        return
      case Action.cancelSearch:
        this.model.cancelSearch()
        return
      case Action.clear:
      case Action.complete:
      case Action.interrupt:
      case Action.submit:
        // dispatch() handles these before the buffer is edited.
        return
    }
  }

  private async complete(read: Reading, action: number): Promise<void> {
    if (this.candidates?.revision === this.model.snapshot.revision) {
      this.emit({ kind: SessionEventKind.candidates, values: this.candidates.values })
      return
    }
    this.cancelWork()
    if (!this.currentAction(read, action)) return
    const snapshot = this.acceptSearch(read, action)
    const complete = this.options.complete
    if (!snapshot || !complete) return
    const work = new AbortController()
    this.work = work
    let values: readonly string[]
    try {
      values = await complete(snapshot.text, snapshot.cursor, work.signal)
    } catch (cause) {
      if (!this.current(read, snapshot.revision, work)) return
      this.work = undefined
      throw cause
    }
    if (!this.current(read, snapshot.revision, work)) return
    this.work = undefined
    const candidates = Array.from(new Set(values))
    if (candidates.length === 0) return
    const prefix = commonPrefix(candidates)
    const before = snapshot.text.slice(0, snapshot.cursor)
    const from = before.search(/[^\s]*$/u)
    const typed = before.slice(from)
    const replace =
      candidates.length === 1 || (prefix.length > typed.length && prefix.startsWith(typed))
    if (replace) this.model.replace(from, snapshot.cursor, prefix)
    if (candidates.length > 1)
      this.candidates = {
        revision: this.model.snapshot.revision,
        values: Object.freeze(candidates),
      }
    if (replace) this.emit({ kind: SessionEventKind.change })
  }

  private async submit(read: Reading, action: number): Promise<void> {
    const snapshot = this.acceptSearch(read, action)
    if (!snapshot) return
    const work = new AbortController()
    this.work = work
    let complete: boolean
    try {
      complete = await (this.options.isComplete?.(snapshot.text, work.signal) ?? true)
    } catch (cause) {
      if (!this.current(read, snapshot.revision, work)) return
      this.work = undefined
      throw cause
    }
    if (!this.current(read, snapshot.revision, work)) return
    this.work = undefined
    if (!complete) {
      this.model.replace(snapshot.text.length, snapshot.text.length, '\n')
      this.emit({ kind: SessionEventKind.change })
      return
    }
    this.model.history.add(snapshot.text)
    this.finish(read, { kind: ReadResultKind.submit, text: snapshot.text })
  }

  private acceptSearch(read: Reading, action: number): EditSnapshot | undefined {
    const searching = this.model.snapshot.search !== undefined
    this.model.acceptSearch()
    const snapshot = this.model.snapshot
    if (searching) this.emit({ kind: SessionEventKind.change })
    if (!this.currentAction(read, action) || this.model.snapshot.revision !== snapshot.revision)
      return undefined
    return snapshot
  }

  private isReading(read: Reading): boolean {
    return this.state.kind === 'reading' && this.state.read === read
  }

  private currentAction(read: Reading, action: number): boolean {
    return this.isReading(read) && this.action === action
  }

  private current(read: Reading, revision: number, work: AbortController): boolean {
    return (
      this.isReading(read) &&
      !work.signal.aborted &&
      this.work === work &&
      this.model.snapshot.revision === revision
    )
  }

  private finish(read: Reading, result: ReadResult): void {
    if (!this.isReading(read)) return
    const action = this.action
    this.state = { kind: 'idle' }
    read.detach()
    read.resolve(result)
    this.cancelWork()
    if (this.state.kind === 'idle' && this.action === action)
      this.emit({ kind: SessionEventKind.finish })
  }

  private abort(read: Reading): void {
    if (!this.isReading(read)) return
    const action = this.action
    this.state = { kind: 'idle' }
    this.model.reset()
    read.detach()
    read.reject(createLineEditorError('READ_ABORTED', { state: 'reading' }))
    this.cancelWork()
    if (this.state.kind === 'idle' && this.action === action)
      this.emit({ kind: SessionEventKind.finish })
  }

  private cancelWork(): void {
    const work = this.work
    this.work = undefined
    this.candidates = undefined
    // Abort listeners may synchronously start another read or completion.
    work?.abort()
  }
}
