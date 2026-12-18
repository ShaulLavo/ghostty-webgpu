import { unshiftedText } from './option-as-alt.js'

interface CommandKeys {
  /** `KeyboardEvent.code` of the keys Ghostty binds by position. */
  readonly codes: readonly string[]
  /** The keys it binds by what they type, without Shift and Option. */
  readonly characters: string
}

export interface MacCommandState {
  readonly alternateScreen: () => boolean
  readonly hasSelection: () => boolean
}

const arrows = ['ArrowDown', 'ArrowLeft', 'ArrowRight', 'ArrowUp']
const digits = Array.from({ length: 9 }, (_, index) => `Digit${index + 1}`)

/**
 * What Ghostty's default macOS bindings and menu take, by the modifiers held beside Command.
 * Clipboard keys and the editing keys that send text are handled before these. Undo and search
 * navigation are absent because Ghostty passes them on when there is nothing to undo or search.
 */
const keptKeys: Readonly<Record<string, CommandKeys>> = {
  '': {
    codes: ['ArrowDown', 'ArrowUp', 'End', 'Enter', 'Home', 'PageDown', 'PageUp'].concat(digits),
    characters: '0123456789=+-,[]adfhmnqtw',
  },
  Shift: { codes: ['ArrowDown', 'ArrowUp', 'Enter'], characters: '=,[]/djpvw' },
  Alt: { codes: arrows, characters: 'hiw' },
  Ctrl: { codes: arrows, characters: '=f' },
  'Alt+Shift': { codes: [], characters: 'jw' },
  'Ctrl+Shift': { codes: [], characters: 'j' },
}

function otherModifiers(event: KeyboardEvent): string {
  const held: string[] = []
  if (event.ctrlKey) held.push('Ctrl')
  if (event.altKey) held.push('Alt')
  if (event.shiftKey) held.push('Shift')
  return held.join('+')
}

function typedCharacters(event: KeyboardEvent): readonly string[] {
  const typed = event.key.toLowerCase()
  const unshifted = unshiftedText(event)
  if (unshifted === undefined || unshifted === typed) return [typed]
  return [typed, unshifted]
}

/** Whether Ghostty on macOS acts on this Command chord itself, so the program never sees it. */
export function isMacCommandKept(event: KeyboardEvent, state: MacCommandState): boolean {
  if (!event.metaKey) return false
  const modifiers = otherModifiers(event)
  const kept = keptKeys[modifiers]
  if (kept?.codes.includes(event.code)) return true
  const characters = typedCharacters(event).filter((character) => character.length === 1)
  if (characters.some((character) => kept?.characters.includes(character))) return true
  if (modifiers !== '') return false
  if (characters.includes('k')) return !state.alternateScreen()
  if (characters.includes('e') || characters.includes('j')) return state.hasSelection()
  return false
}
