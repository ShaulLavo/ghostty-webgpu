export const SearchPhase = {
  idle: 'idle',
  searching: 'searching',
  complete: 'complete',
  limited: 'limited',
  error: 'error',
} as const

export type SearchPhase = (typeof SearchPhase)[keyof typeof SearchPhase]

/** A logical viewport row and half-open range of columns, all zero-based. */
export interface TerminalSearchSpan {
  readonly row: number
  readonly start: number
  readonly end: number
  readonly current: boolean
}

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
