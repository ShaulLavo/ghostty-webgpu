import type { TerminalApi } from '../../dom/terminal-api.js'
import type { GhosttyWebGpuTerminalSubscription } from '../../dom/types.js'
import {
  registerTerminalHotkeys,
  type TerminalHotkeyOwnership,
  type TerminalHotkeyRegistration,
} from './focus.js'
import type { TerminalClipboard, TerminalCommandId } from './commands.js'
import { TerminalLifecycle } from '../../dom/types.js'
import { InputDecision, TerminalInputType } from '../types.js'

export type TerminalHotkeysOptions = TerminalHotkeyOwnership & {
  readonly clipboard?: TerminalClipboard
  /**
   * Replaces the built-in scrollback clear for `terminal.clear`, so a host that keeps its own copy
   * of the output clears that too. Like the built-in, it is not called on the alternate screen.
   */
  readonly clear?: () => unknown
  readonly screenReaderMode?: () => boolean
  /** Pass the host's `inputHooks.macOptionIsMeta`, so a key sent on after a chord matches. */
  readonly macOptionIsMeta?: () => boolean
  readonly onError?: (cause: unknown, operation: TerminalCommandId) => void
}

export interface TerminalHotkeyConnection {
  readonly registration: TerminalHotkeyRegistration | undefined
  dispose(): void
}

export function attachTerminalHotkeys(
  terminal: TerminalApi<'sync'>,
  options: TerminalHotkeysOptions = { mode: 'standalone' },
): TerminalHotkeyConnection {
  const readState = () => {
    if (terminal.pendingWriteBytes > 0) terminal.writeAndReadGeometry('')
    return {
      ...terminal.inputModes,
      screenReader: options.screenReaderMode?.() === true,
    }
  }
  readState()
  let registration: TerminalHotkeyRegistration | undefined
  const connection = terminal.connectInput((input) => {
    if (input.type !== TerminalInputType.key || !('event' in input)) return InputDecision.pass
    return registration?.claim(input.event) ?? InputDecision.pass
  })
  let opened: GhosttyWebGpuTerminalSubscription | undefined
  connection.signal.addEventListener('abort', () => opened?.dispose(), { once: true })
  function attach(element: HTMLElement): void {
    if (registration || connection.signal.aborted) return
    try {
      const clipboard = options.clipboard ?? element.ownerDocument.defaultView?.navigator.clipboard
      registration = registerTerminalHotkeys({
        ...options,
        element,
        terminal,
        clipboard,
        hasSelection: () => terminal.getSelection() !== undefined,
        signal: connection.signal,
        capture: connection.capture,
        readState,
        onError: options.onError ?? ((cause, operation) => console.error(operation, cause)),
      })
    } catch (cause) {
      connection.dispose()
      throw cause
    }
  }
  try {
    opened = terminal.on('open', attach)
    if (connection.signal.aborted) opened.dispose()
    if (terminal.element && terminal.lifecycle === TerminalLifecycle.open) attach(terminal.element)
  } catch (cause) {
    connection.dispose()
    throw cause
  }
  return {
    get registration() {
      return registration
    },
    dispose: () => connection.dispose(),
  }
}
