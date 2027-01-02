import type { CommandHandler } from '@shaulavo/hotkeys'
import type { TerminalInputConnection } from '../../dom/types.js'
import type { TerminalApi } from '../../dom/terminal-api.js'

const commandIds = [
  'terminal.copy',
  'terminal.paste',
  'terminal.selectAll',
  'terminal.clear',
  'terminal.scrollToTop',
  'terminal.scrollToBottom',
  'terminal.scrollPageUp',
  'terminal.scrollPageDown',
  'terminal.scrollToPreviousPrompt',
  'terminal.scrollToNextPrompt',
  'terminal.fontSizeIncrease',
  'terminal.fontSizeDecrease',
  'terminal.fontSizeReset',
  'terminal.sendKeystroke',
] as const

export type TerminalCommandId = (typeof commandIds)[number]

type TerminalCommandTarget = Pick<
  TerminalApi<'sync'>,
  | 'appearance'
  | 'inputModes'
  | 'geometry'
  | 'writeAndReadGeometry'
  | 'getSelection'
  | 'selectAll'
  | 'clearSelection'
  | 'write'
  | 'setFont'
  | 'sendGeneratedInput'
  | 'scrollToTop'
  | 'scrollToBottom'
  | 'scrollBy'
  | 'scrollByPrompt'
>

export interface TerminalClipboard {
  readText(): Promise<string>
  writeText(text: string): Promise<void>
}

export interface TerminalCommandOptions {
  readonly terminal: TerminalCommandTarget
  readonly clipboard?: TerminalClipboard
  readonly hasSelection?: () => boolean
  readonly clear?: () => unknown
  readonly signal: AbortSignal
  readonly connection: Pick<TerminalInputConnection, 'capture' | 'disabled'>
  readonly onError: (cause: unknown, operation: TerminalCommandId) => void
  readonly blockedKeys: WeakSet<KeyboardEvent>
  readonly sendKeystroke: CommandHandler<KeyboardEvent>
}

export function createTerminalCommands(
  options: TerminalCommandOptions,
): Readonly<Record<TerminalCommandId, CommandHandler<KeyboardEvent>>> {
  const terminal = options.terminal
  const initialFontSize = terminal.appearance.font.size
  let fontQueue = Promise.resolve()
  function fontSize(size: () => number): Promise<void> {
    const next = fontQueue.then(async () => {
      if (!options.signal.aborted) await terminal.setFont({ size: size() })
    })
    fontQueue = next.catch(() => {})
    return next
  }
  function action(id: TerminalCommandId, run: () => unknown): CommandHandler<KeyboardEvent> {
    return () => {
      if (options.signal.aborted) return false
      try {
        void Promise.resolve(run()).catch((cause: unknown) => options.onError(cause, id))
      } catch (cause) {
        options.onError(cause, id)
      }
      return true
    }
  }
  function once(id: TerminalCommandId, run: () => unknown): CommandHandler<KeyboardEvent> {
    const handler = action(id, run)
    return (event) => (event.source?.repeat ? !options.signal.aborted : handler(event))
  }
  function inputCommand(handler: CommandHandler<KeyboardEvent>): CommandHandler<KeyboardEvent> {
    return (event) => {
      if (event.source && options.blockedKeys.has(event.source)) return true
      return handler(event)
    }
  }
  async function copy(): Promise<void> {
    const text = await terminal.getSelection()
    if (options.signal.aborted || text === undefined) return
    await options.clipboard?.writeText(text)
  }
  async function paste(): Promise<void> {
    const current = options.connection.capture()
    if (!current() || options.connection.disabled) return
    const text = await options.clipboard?.readText()
    if (options.signal.aborted || !current() || text === undefined) return
    await terminal.sendGeneratedInput({ type: 'paste', data: text })
  }
  function clear(): unknown {
    const { cursor } = terminal.writeAndReadGeometry('')
    if (terminal.inputModes.alternateScreen) return undefined
    if (options.clear) return options.clear()
    const row = cursor.y
    terminal.clearSelection()
    const move = row > 0 ? `\x1b[${row}S\x1b[${row}A` : ''
    terminal.write(`${move}\x1b[3J`)
    return undefined
  }
  const copyAction = once('terminal.copy', copy)
  return {
    'terminal.copy': (event) => {
      if (!options.clipboard || options.hasSelection?.() === false) return false
      return copyAction(event)
    },
    'terminal.paste': options.clipboard ? inputCommand(once('terminal.paste', paste)) : () => false,
    'terminal.selectAll': action('terminal.selectAll', () => terminal.selectAll()),
    'terminal.clear': action('terminal.clear', clear),
    'terminal.scrollToTop': action('terminal.scrollToTop', () => terminal.scrollToTop()),
    'terminal.scrollToBottom': action('terminal.scrollToBottom', () => terminal.scrollToBottom()),
    'terminal.scrollPageUp': action('terminal.scrollPageUp', () =>
      terminal.scrollBy(-terminal.geometry().rows),
    ),
    'terminal.scrollPageDown': action('terminal.scrollPageDown', () =>
      terminal.scrollBy(terminal.geometry().rows),
    ),
    'terminal.scrollToPreviousPrompt': action('terminal.scrollToPreviousPrompt', () =>
      terminal.scrollByPrompt(-1),
    ),
    'terminal.scrollToNextPrompt': action('terminal.scrollToNextPrompt', () =>
      terminal.scrollByPrompt(1),
    ),
    'terminal.fontSizeIncrease': action('terminal.fontSizeIncrease', () =>
      fontSize(() => terminal.appearance.font.size + 1),
    ),
    'terminal.fontSizeDecrease': action('terminal.fontSizeDecrease', () =>
      fontSize(() => Math.max(1, terminal.appearance.font.size - 1)),
    ),
    'terminal.fontSizeReset': action('terminal.fontSizeReset', () =>
      fontSize(() => initialFontSize),
    ),
    'terminal.sendKeystroke': inputCommand(options.sendKeystroke),
  }
}
