import type { LigatureFinder, TerminalLigatures } from './finder.js'
import type { TerminalFittedFont } from '../../../term/types.js'

interface KeptFinder {
  /** Only a check by drawing belongs to a document, and it keeps that document in memory. */
  readonly document?: Document
  readonly finder?: LigatureFinder
}

export interface LigatureMove {
  /** Chooses the finder for a staged renderer. */
  select(font: TerminalFittedFont): LigatureFinder | undefined
  /** Keeps the chosen finder once the move can no longer fail. */
  commit(): void
}

/**
 * One finder survives renderer restores and fallbacks. With `true` it is checked by drawing, so it
 * holds only for the loaded fonts of one document. The table of a named font moves along.
 */
export class TerminalLigatureOwner {
  private current?: KeptFinder
  private disposed = false

  constructor(private readonly option: TerminalLigatures | undefined) {}

  async open(document: Document, font: TerminalFittedFont): Promise<LigatureFinder | undefined> {
    const opened = await this.create(document, font)
    if (!this.disposed) this.current = opened
    return opened.finder
  }

  async prepareMove(document: Document): Promise<LigatureMove> {
    let next = this.current
    const commit = () => {
      this.current = next
    }
    if (this.option !== true || next?.document === document)
      return { select: () => next?.finder, commit }
    const { createProbeLigatureFinder } = await import('./finder.js')
    const select = (font: TerminalFittedFont) => {
      next = { document, finder: createProbeLigatureFinder(font, document) }
      return next.finder
    }
    return { select, commit }
  }

  /** Checks again after a font loaded. The caller repaints. */
  fontsChanged(): void {
    this.current?.finder?.reset?.()
  }

  /** The presentation is gone, so its document may close. */
  retire(): void {
    if (this.option === true) this.current = undefined
  }

  dispose(): void {
    this.disposed = true
    this.current = undefined
  }

  // The font reader loads only when ligatures are on.
  private async create(document: Document, font: TerminalFittedFont): Promise<KeptFinder> {
    if (!this.option) return {}
    const module = await import('./finder.js')
    if (this.option === true)
      return { document, finder: module.createProbeLigatureFinder(font, document) }
    return { finder: await module.loadGsubLigatureFinder(this.option.font) }
  }
}
