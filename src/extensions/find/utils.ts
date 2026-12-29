import { SearchPhase, type TerminalSearchEvent } from '../../term/search-types.js'

export const searching = 'Searching…'
export const failed = 'Search failed'

function resultLabel({ phase, count, index }: TerminalSearchEvent): string {
  if (phase === SearchPhase.limited) return 'Incomplete. Refine your search.'
  if (phase === SearchPhase.error) return failed
  if (phase === SearchPhase.idle) return ''
  if (phase === SearchPhase.searching) return count ? `${count} found so far` : searching
  if (!count) return 'No matches'
  if (index === null) return count === 1 ? '1 match' : `${count} matches`
  return `${index + 1} of ${count}`
}

export function statusLabel(event: TerminalSearchEvent): string {
  const label = resultLabel(event)
  return event.alternateScreen && label ? `Alternate screen · ${label}` : label
}

const styles = `
:where(.ghostty-find:not([hidden])) {
  display: grid;
  container-type: inline-size;
  grid-template-columns: minmax(0, 1fr) fit-content(40%) repeat(3, auto);
  align-items: center;
  gap: 4px;
  box-sizing: border-box;
  inline-size: 100%;
  max-inline-size: 32rem;
  padding: 6px;
  background: Canvas;
  color: CanvasText;
  border: 1px solid color-mix(in srgb, currentColor 20%, transparent);
  border-radius: 8px;
  font: 14px/1.4 system-ui, sans-serif;
}
:where(.ghostty-find) input, :where(.ghostty-find) button {
  box-sizing: border-box;
  min-inline-size: 0;
  min-block-size: 32px;
  border: 1px solid transparent;
  border-radius: 4px;
  background: transparent;
  color: inherit;
  font: inherit;
}
:where(.ghostty-find) input {
  padding-inline: 8px;
  border-color: color-mix(in srgb, currentColor 35%, transparent);
}
:where(.ghostty-find) output {
  padding-inline: 4px;
  font-size: 0.9em;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
:where(.ghostty-find) button {
  inline-size: 32px;
  padding: 0;
  font-size: 18px;
  cursor: pointer;
}
:where(.ghostty-find) button:disabled { opacity: 0.4; cursor: default; }
:where(.ghostty-find) :focus-visible { outline: 2px solid Highlight; }
@media (hover: hover) and (pointer: fine) {
  :where(.ghostty-find) button:enabled:hover {
    background: color-mix(in srgb, currentColor 10%, transparent);
  }
}
:where(.ghostty-find) button:enabled:active { transform: scale(0.97); }
@container (max-width: 23rem) {
  :where(.ghostty-find) input { grid-column: span 2; }
  :where(.ghostty-find) output { grid-column: 1 / -1; grid-row: 2; }
  :where(.ghostty-find) output:empty { display: none; }
}
@media (pointer: coarse) {
  :where(.ghostty-find) button { inline-size: 44px; min-block-size: 44px; }
  :where(.ghostty-find) input { font-size: 16px; min-block-size: 44px; }
}
`

export function findControls(doc: Document) {
  const element = doc.createElement('div')
  element.className = 'ghostty-find'
  element.hidden = true
  element.setAttribute('role', 'search')
  element.setAttribute('aria-label', 'Terminal')
  const style = doc.createElement('style')
  style.textContent = styles

  const input = doc.createElement('input')
  input.type = 'search'
  input.placeholder = 'Find'
  input.setAttribute('aria-label', 'Find in terminal')
  input.autocomplete = 'off'
  input.autocapitalize = 'off'
  input.setAttribute('autocorrect', 'off')
  input.spellcheck = false

  const status = doc.createElement('output')
  status.setAttribute('aria-live', 'polite')
  const button = (glyph: string, label: string, shortcut: string) => {
    const control = doc.createElement('button')
    control.type = 'button'
    control.textContent = glyph
    control.setAttribute('aria-label', label)
    control.title = `${label} (${shortcut})`
    return control
  }
  const previous = button('↑', 'Previous match', 'Shift+Enter')
  const next = button('↓', 'Next match', 'Enter')
  const dismiss = button('×', 'Close find', 'Escape')
  element.append(style, input, status, previous, next, dismiss)
  return { element, input, status, previous, next, dismiss }
}
