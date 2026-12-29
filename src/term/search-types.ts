export const SearchPhase = {
  idle: 'idle',
  searching: 'searching',
  complete: 'complete',
  limited: 'limited',
  error: 'error',
} as const

export type SearchPhase = (typeof SearchPhase)[keyof typeof SearchPhase]

/** A highlighted run of cells. Adjacent matches may share one run. */
export type TerminalSearchSpan = import('../core/search-utils.js').SearchSpan

export interface TerminalSearchEvent {
  readonly query: string
  readonly phase: SearchPhase
  readonly alternateScreen: boolean
  readonly count: number
  /** Zero-based index in Ghostty's navigation order. */
  readonly index: number | null
  readonly revision: number
  readonly spans: readonly TerminalSearchSpan[]
}
