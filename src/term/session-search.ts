import type { SearchHit } from '../core/search.js'
import { SearchBoundary } from '../core/search-boundary.js'
import type { GhosttyTerminal } from '../core/terminal.js'
import { SearchPhase, type TerminalSearchEvent, type TerminalSearchSpan } from './search-types.js'
import type { TerminalSessionSubscription } from './types.js'

const maxQueryBytes = 4096
const maxHits = 100_000
const maxGrowth = 32 * 1024 * 1024
const sliceMs = 1
const continuationDelayMs = 4
const maxSteps = 1_000_000
const emptySpans: readonly TerminalSearchSpan[] = Object.freeze([])

interface SearchOwner {
  readonly session: { readonly revision: number; readonly alternateScreen: boolean }
  readonly terminal: GhosttyTerminal
  subscribe(listener: () => void): TerminalSessionSubscription
  reveal(row: number): void
  publish(event: TerminalSearchEvent): void
  error(cause: unknown): void
}

export class SessionSearch {
  private results?: SearchBoundary
  private timer?: ReturnType<typeof setTimeout>
  private readonly mutation: TerminalSessionSubscription
  private readonly releaseHold: () => void
  private readonly initialBytes: number
  private dirty = true
  private disposed = false
  private steps = 0
  private moves = 0
  private index: number | null = null
  private selected?: SearchHit
  private spans: readonly TerminalSearchSpan[] = emptySpans
  private alternate = false

  constructor(
    private readonly owner: SearchOwner,
    private readonly query: string,
  ) {
    this.initialBytes = this.bytes
    this.mutation = owner.subscribe(this.invalidate)
    this.releaseHold = owner.terminal.subscribeRenderHold(this.invalidate)
    this.schedule()
  }

  private get bytes(): number {
    return this.owner.terminal.runtime.memory.bytes.byteLength
  }

  move(delta: number): void {
    this.moves += delta
    this.schedule()
  }

  private readonly invalidate = (): void => {
    this.dirty = true
    this.schedule()
  }

  private schedule(): void {
    if (this.disposed || this.timer !== undefined || this.owner.terminal.renderHeld) return
    this.timer = setTimeout(this.run, this.dirty || this.moves ? 0 : continuationDelayMs)
  }

  private readonly run = (): void => {
    this.timer = undefined
    if (this.disposed || this.owner.terminal.renderHeld) return
    try {
      if (!this.results && !this.start()) return
      this.scan(this.results!)
    } catch (cause) {
      if (this.disposed) return
      this.stop(SearchPhase.error)
      this.owner.error(cause)
    }
  }

  private start(): boolean {
    if (
      this.query.length > maxQueryBytes ||
      new TextEncoder().encode(this.query).length > maxQueryBytes
    ) {
      this.stop(SearchPhase.limited)
      return false
    }
    const terminal = this.owner.terminal
    this.results = new SearchBoundary(terminal, this.query)
    return true
  }

  private scan(results: SearchBoundary): void {
    const deadline = performance.now() + sliceMs
    const changed = this.dirty
    if (changed) {
      this.dirty = false
      this.steps = 0
      results.refresh()
    }
    const search = results.native
    while (search.status !== SearchPhase.complete && performance.now() < deadline) {
      if (this.exhausted(results)) return this.stop(SearchPhase.limited)
      this.steps++
      results.step()
    }
    if (this.exhausted(results)) return this.stop(SearchPhase.limited)
    const complete = search.status === SearchPhase.complete
    const moved = this.select(results, changed, complete)
    if (this.disposed || this.dirty) return
    if (changed || moved) this.spans = search.spans(this.selected)
    if (!complete) {
      this.schedule()
      // Keep intermediate history ticks local until the viewport or the selected hit changes.
      if (!changed && !moved) return
    }
    this.publish(complete ? SearchPhase.complete : SearchPhase.searching, results.count)
  }

  private exhausted(results: SearchBoundary): boolean {
    return (
      results.count > maxHits ||
      this.bytes - this.initialBytes > maxGrowth ||
      this.steps >= maxSteps
    )
  }

  private select(results: SearchBoundary, changed: boolean, complete: boolean): boolean {
    if (this.alternate !== this.owner.session.alternateScreen || (complete && !results.count)) {
      this.index = null
      this.selected = undefined
      this.alternate = this.owner.session.alternateScreen
    }
    if (!results.count) {
      this.selected = undefined
      if (complete) this.moves = 0
      return false
    }
    const reveal = this.index === null || this.moves !== 0
    if (!changed && !reveal && this.selected) return false
    const count = results.count
    const next = (this.index ?? 0) + this.moves
    // A refresh may initially cover only the newest page. Never wrap against a partial count.
    if (!complete && (next < 0 || next >= count)) {
      this.selected = undefined
      return false
    }
    this.index = ((next % count) + count) % count
    this.moves = 0
    this.selected = results.at(this.index)
    const { offset, length } = this.owner.terminal.scrollbar
    if (reveal && (this.selected.end.y < offset || this.selected.start.y >= offset + length))
      this.owner.reveal(this.selected.start.y)
    return true
  }

  private publish(phase: SearchPhase, count: number): void {
    this.owner.publish(
      Object.freeze({
        phase,
        count,
        index: this.selected ? this.index : null,
        alternateScreen: this.owner.session.alternateScreen,
        revision: this.owner.session.revision,
        query: phase === SearchPhase.idle ? '' : this.query,
        spans: this.spans,
      }),
    )
  }

  stop(phase: SearchPhase = SearchPhase.idle): void {
    this.dispose()
    this.publish(phase, 0)
  }

  dispose(): void {
    this.disposed = true
    clearTimeout(this.timer)
    this.mutation.dispose()
    this.releaseHold()
    this.results?.dispose()
    this.results = undefined
    this.index = null
    this.selected = undefined
    this.spans = emptySpans
  }
}
