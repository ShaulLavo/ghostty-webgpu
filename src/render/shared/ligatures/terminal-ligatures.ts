import type { LigatureFinder, TerminalLigatures } from './finder.js'
import type { TerminalFittedFont } from '../../../term/types.js'

interface DocumentFinder {
  readonly document: Document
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
 * holds only for the fonts of one document. The table of a named font moves along.
 */
export class TerminalLigatureOwner {
  private current?: Promise<DocumentFinder>

  constructor(private readonly option: TerminalLigatures | undefined) {}

  async open(document: Document, font: TerminalFittedFont): Promise<LigatureFinder | undefined> {
    this.current ??= this.create(document, font)
    return (await this.current).finder
  }

  async prepareMove(document: Document): Promise<LigatureMove> {
    const current = await this.current
    if (this.option !== true || current?.document === document)
      return { select: () => current?.finder, commit: () => {} }
    const { createProbeLigatureFinder } = await import('./finder.js')
    let finder: LigatureFinder | undefined
    return {
      select: (font) => (finder = createProbeLigatureFinder(font, document)),
      commit: () => {
        this.current = Promise.resolve({ document, finder })
      },
    }
  }

  // The font reader loads only when ligatures are on.
  private async create(document: Document, font: TerminalFittedFont): Promise<DocumentFinder> {
    if (!this.option) return { document }
    const module = await import('./finder.js')
    if (this.option === true)
      return { document, finder: module.createProbeLigatureFinder(font, document) }
    return { document, finder: await module.loadGsubLigatureFinder(this.option.font) }
  }
}
