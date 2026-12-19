import { TerminalScreen } from '../core/abi.js'
import type { GhosttyTerminal } from '../core/terminal.js'
import type { TerminalInputData } from './types.js'

export const promptCursorHidden = Symbol('promptCursorHidden')
export const carriageReturn = 0x0d
export const lineFeed = 0x0a
const graceMs = 50

/** Only a prompt Enter can arm this. Neither late echoes nor continuing output renew it. */
export class PromptCursor {
  private deadline = performance.now() + graceMs
  private newline = false

  get hidden(): boolean {
    return this.newline && performance.now() < this.deadline
  }

  /** Count up to two before a clipboard callback can transfer the caller's buffer. */
  lineFeeds(data: TerminalInputData): number {
    if (performance.now() >= this.deadline) return 0
    const first = typeof data === 'string' ? data.indexOf('\n') : data.indexOf(lineFeed)
    if (first < 0) return 0
    const next =
      typeof data === 'string' ? data.indexOf('\n', first + 1) : data.indexOf(lineFeed, first + 1)
    return next < 0 ? 1 : 2
  }

  observe(terminal: GhosttyTerminal, lines: number): boolean {
    const now = performance.now()
    if (now >= this.deadline || terminal.renderHeld) return false
    if (terminal.activeScreen === TerminalScreen.Alternate) return false
    if (lines === 0) return !this.newline || terminal.cursor.x === 0
    if (lines > 1 || this.newline || terminal.cursor.x !== 0) return false
    this.newline = true
    this.deadline = now + graceMs
    return true
  }
}
