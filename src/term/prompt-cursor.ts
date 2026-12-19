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

  observe(terminal: GhosttyTerminal, data: TerminalInputData): boolean {
    const now = performance.now()
    if (now >= this.deadline || terminal.renderHeld) return false
    if (terminal.activeScreen === TerminalScreen.Alternate) return false
    const first = typeof data === 'string' ? data.indexOf('\n') : data.indexOf(lineFeed)
    if (first < 0) return !this.newline || terminal.cursor.x === 0
    if (this.newline || terminal.cursor.x !== 0) return false
    const last = typeof data === 'string' ? data.lastIndexOf('\n') : data.lastIndexOf(lineFeed)
    if (last !== first) return false
    this.newline = true
    this.deadline = now + graceMs
    return true
  }
}
