import type {
  Extension,
  TerminalApi,
  TerminalKeyInput,
  TerminalInputEvent,
  TerminalMeasuredText,
} from 'ghostty-webgpu'
import type { History } from './history.js'
import { keyCommand, type EditCommand, type KeyStroke } from './keymap.js'
import {
  ReadResultKind,
  ReadSession,
  SessionEventKind,
  type ReadOptions,
  type ReadResult,
  type SessionEvent,
  type SessionOptions,
} from './session.js'
import { createLineEditorError } from './structured-errors.js'

const ansiEscape = /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007]*(?:\u0007|\u001b\\))/g
const textDecoder = new TextDecoder()

export type ReadlineTerminal = Pick<TerminalApi, 'geometry' | 'measureTexts' | 'write'>

export interface ReadlineOptions extends SessionOptions {
  readonly onError?: (cause: unknown, operation: string) => void
}

export interface ReadlineApi {
  readonly active: boolean
  readonly history: History
  read(options: ReadOptions): Promise<ReadResult>
  print(text: string): void
}

interface DisplayText {
  readonly content: string
  readonly visible: string
  readonly cursor: number
}

interface Position {
  readonly row: number
  readonly column: number
  readonly pendingWrap: boolean
}

interface RenderedLine {
  readonly cursorRow: number
}

interface Prompt {
  readonly primary: string
  readonly secondary: string
}

interface RenderLayout {
  readonly cursor: Position
  readonly end: Position
}

function stripAnsi(text: string): string {
  return text.replace(ansiEscape, '')
}

function normalizedPrint(text: string): string {
  const normalized = text.replace(/\r\n?/g, '\n').replace(/\n/g, '\r\n')
  return normalized.endsWith('\r\n') ? normalized : `${normalized}\r\n`
}

function displayText(prompt: Prompt, text: string, cursor: number): DisplayText {
  const primary = prompt.primary
  const secondary = prompt.secondary
  let content = primary
  let visible = stripAnsi(primary)
  let cursorOffset = visible.length

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]
    if (character === '\n') {
      content += `\r\n${secondary}`
      visible += `\n${stripAnsi(secondary)}`
    } else {
      content += character
      visible += character
    }
    if (index + 1 === cursor) cursorOffset = visible.length
  }

  if (cursor === text.length) cursorOffset = visible.length
  return { content, visible, cursor: cursorOffset }
}

function advance(position: Position, cells: number, columns: number): Position {
  if (cells === 0) return position
  const width = Math.min(cells, columns)
  const wrap = position.pendingWrap || position.column + width > columns
  const row = position.row + Number(wrap)
  const column = (wrap ? 0 : position.column) + width
  return {
    row,
    column: Math.min(column, columns - 1),
    pendingWrap: column >= columns,
  }
}

function positionForLines(
  measurements: readonly TerminalMeasuredText[],
  columns: number,
): Position {
  let position: Position = { row: 0, column: 0, pendingWrap: false }
  for (const [index, measurement] of measurements.entries()) {
    if (index > 0) position = { row: position.row + 1, column: 0, pendingWrap: false }
    for (const unit of measurement.units) position = advance(position, unit.cells, columns)
  }
  return position
}

function layout(
  measurements: readonly TerminalMeasuredText[],
  lineCount: number,
  columns: number,
): RenderLayout {
  return {
    cursor: positionForLines(measurements.slice(lineCount), columns),
    end: positionForLines(measurements.slice(0, lineCount), columns),
  }
}

function keyFromCode(code: string, text: string): string {
  const names: Readonly<Record<string, string>> = {
    ArrowDown: 'ArrowDown',
    ArrowLeft: 'ArrowLeft',
    ArrowRight: 'ArrowRight',
    ArrowUp: 'ArrowUp',
    Backspace: 'Backspace',
    Delete: 'Delete',
    End: 'End',
    Enter: 'Enter',
    Escape: 'Escape',
    Home: 'Home',
    NumpadEnter: 'Enter',
    Tab: 'Tab',
  }
  const named = names[code]
  if (named) return named
  if (code.startsWith('Key') && code.length === 4) return code.slice(3).toLowerCase()
  return text || code
}

function modifiers(input: TerminalKeyInput) {
  const active = input.modifiers
  return {
    ctrl: active?.control !== undefined,
    alt: active?.alt !== undefined,
    shift: active?.shift !== undefined,
    meta: active?.super !== undefined,
  }
}

function commandFromInput(event: TerminalInputEvent): EditCommand | undefined {
  if (event.type === 'key' && 'event' in event) {
    if (event.event.type === 'keyup') return undefined
    const stroke: KeyStroke = {
      key: event.event.key,
      ctrl: event.event.ctrlKey,
      alt: event.event.altKey,
      shift: event.event.shiftKey,
      meta: event.event.metaKey,
    }
    return keyCommand(stroke)
  }
  if (event.type === 'key') {
    if (event.input.action === 'release') return undefined
    return keyCommand({
      key: keyFromCode(event.input.code, event.input.text),
      ...modifiers(event.input),
    })
  }
  if (event.type === 'composition') return { kind: 'insert', text: event.text }
  return {
    kind: 'insert',
    text: typeof event.data === 'string' ? event.data : textDecoder.decode(event.data),
  }
}

function movement(end: Position, cursor: Position): string {
  // A horizontal cursor command would cancel native delayed wrap at the printed end.
  if (
    end.pendingWrap &&
    cursor.pendingWrap &&
    end.row === cursor.row &&
    end.column === cursor.column
  )
    return ''
  const up = end.row - cursor.row
  const moveUp = up > 0 ? `\u001b[${up}A` : ''
  return `${moveUp}\u001b[${cursor.column + 1}G`
}

export class ReadlineRenderer {
  private queue = Promise.resolve()
  private rendered: RenderedLine | undefined
  private prompt: Prompt | undefined
  private disposed = false
  private releaseRead: (() => void) | undefined

  constructor(
    private readonly terminal: ReadlineTerminal,
    private readonly session: ReadSession,
    private readonly onError: ReadlineOptions['onError'],
  ) {}

  async read(options: ReadOptions): Promise<ReadResult> {
    // The session stops taking input before the terminal has finished with its prompt.
    if (this.releaseRead && !this.disposed)
      throw createLineEditorError('READ_PENDING', { state: 'reading' })
    const pending = this.session.read(options)
    if (!this.session.active) return pending

    const disposed = new Promise<void>((resolve) => {
      this.releaseRead = resolve
    })
    let result: ReadResult = { kind: ReadResultKind.interrupt }
    try {
      result = await pending
      return result
    } finally {
      try {
        await Promise.race([this.finish(result), disposed])
      } finally {
        this.releaseRead = undefined
      }
    }
  }

  handle(event: SessionEvent): void {
    if (this.disposed) return
    if (event.kind === SessionEventKind.change) {
      this.prompt ??= this.session.prompt
      this.enqueue(() => this.render())
      return
    }
    if (event.kind === SessionEventKind.clear) {
      this.enqueue(() => this.clearScreen())
      return
    }
    if (event.kind === SessionEventKind.output) {
      this.enqueue(() => this.printNow(event.text))
      return
    }
    if (event.kind === SessionEventKind.candidates) {
      this.enqueue(() => this.printNow(`${event.values.join('\r\n')}\r\n`))
    }
  }

  finish(result: ReadResult): Promise<void> {
    if (this.disposed) return Promise.resolve()
    this.enqueue(async () => {
      let text = this.clearPrefix()
      if (result.kind === ReadResultKind.submit && this.prompt) {
        const display = displayText(this.prompt, result.text, result.text.length)
        text += `${display.content}\r\n`
      }
      if (result.kind === ReadResultKind.end) text += '\r\n'
      this.rendered = undefined
      this.prompt = undefined
      if (text) await this.write(text)
    })
    return this.queue
  }

  print(text: string): void {
    if (this.disposed) return
    const redraw = this.session.active
    this.enqueue(() => this.printNow(text, redraw))
  }

  dispose(): void {
    this.disposed = true
    this.releaseRead?.()
    this.rendered = undefined
    this.prompt = undefined
  }

  private enqueue(task: () => Promise<void>): void {
    const next = this.queue.then(() => {
      if (this.disposed) return
      return task()
    })
    this.queue = next.catch((cause: unknown) => this.onError?.(cause, 'readline.render'))
  }

  private async render(): Promise<void> {
    const prompt = this.prompt
    if (!prompt || !this.session.active) return
    const snapshot = this.session.model.snapshot
    const display = displayText(prompt, snapshot.text, snapshot.cursor)
    const lines = display.visible.split('\n')
    const cursorLines = display.visible.slice(0, display.cursor).split('\n')
    let measurements: Awaited<ReturnType<ReadlineTerminal['measureTexts']>>
    try {
      measurements = await this.terminal.measureTexts(lines.concat(cursorLines))
    } catch (cause) {
      if (this.disposed) return
      throw cause
    }
    if (this.disposed) return
    const columns = Math.max(1, measurements.geometry.columns)
    const layoutValue = layout(measurements.texts, lines.length, columns)
    await this.write(
      `${this.clearPrefix()}${display.content}${movement(layoutValue.end, layoutValue.cursor)}`,
    )
    if (this.disposed) return
    this.rendered = { cursorRow: layoutValue.cursor.row }
  }

  private async clearScreen(): Promise<void> {
    await this.write(`${this.clearPrefix()}\u001b[2J\u001b[H`)
    if (this.disposed) return
    this.rendered = undefined
    await this.render()
  }

  private async printNow(text: string, redraw = true): Promise<void> {
    await this.write(`${this.clearPrefix()}${normalizedPrint(text)}`)
    if (this.disposed) return
    this.rendered = undefined
    if (redraw) await this.render()
  }

  private clearPrefix(): string {
    const rendered = this.rendered
    if (!rendered) return ''
    const up = rendered.cursorRow > 0 ? `\u001b[${rendered.cursorRow}A` : ''
    return `${up}\r\u001b[J`
  }

  private async write(text: string): Promise<void> {
    if (this.disposed) return
    await Promise.resolve(this.terminal.write(text))
  }
}

export function readline(options: ReadlineOptions = {}): Extension<ReadlineApi> {
  return {
    name: 'readline',
    setup(scope) {
      const session = new ReadSession(options, (event) => renderer.handle(event))
      const renderer = new ReadlineRenderer(scope.terminal, session, options.onError)
      scope.own(() => {
        renderer.dispose()
        session.dispose()
      })

      const api: ReadlineApi = {
        get active() {
          return session.active
        },
        get history() {
          return session.model.history
        },
        read(readOptions) {
          return renderer.read(readOptions)
        },
        print(text) {
          renderer.print(text)
        },
      }

      return {
        api,
        input: (event) => {
          if (!session.active) return 'pass'
          const command = commandFromInput(event)
          if (!command) return 'pass'
          void session
            .dispatch(command)
            .catch((cause: unknown) => options.onError?.(cause, 'readline.input'))
          return 'claim'
        },
      }
    },
  }
}
