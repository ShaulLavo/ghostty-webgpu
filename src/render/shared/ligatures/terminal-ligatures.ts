import type { TerminalFittedFont } from '../../../term/types.js'
import type { LigatureFinder, TerminalLigatures } from './finder.js'

/** Chooses the finder for the renderer that draws inside `root`. */
export type LigatureSource = (
  font: TerminalFittedFont,
  root: HTMLElement,
) => LigatureFinder | undefined

/**
 * A named font is read once and its table serves every document. With `true` each presentation
 * gets its own check, because its answers come from the fonts of the document it is in.
 */
export function ligatureLoader(option: TerminalLigatures | undefined) {
  let source: Promise<LigatureSource> | undefined
  return () => (source ??= loadSource(option))
}

async function loadSource(option: TerminalLigatures | undefined): Promise<LigatureSource> {
  if (!option) return () => undefined
  // The font reader loads only when ligatures are on.
  const module = await import('./finder.js')
  if (option === true) return module.createProbeLigatureFinder
  const table = await module.loadGsubLigatureFinder(option.font)
  return () => table
}
