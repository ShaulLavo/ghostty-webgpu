import { keyLetter } from './option-as-alt.js'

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
const digits = Array.from({ length: 8 }, (_, index) => `Digit${index + 1}`)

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

/**
 * What a key types on its own, by its position and what it types with Shift or Option. Browsers
 * don't tell the layout, so this lists what macOS's own layouts have on keys with a bound character.
 */
const plainCharacters: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  Equal: { '+': '=' },
  Comma: { '<': ',', ';': ',', '?': ',', "'": ',', '¿': ',' },
  KeyM: { '?': ',' },
  Slash: { '?': '/', '+': '=' },
  BracketLeft: { '{': '[' },
  BracketRight: { '}': ']', '{': '[' },
  Backslash: { '}': ']', ';': ',' },
  KeyH: { '|': 'h' },
  KeyI: { '|': 'i' },
  KeyW: { ',': 'w' },
}

/** Shift keeps a letter in `key`, but Option and Control can hide it. */
function plainCharacter(event: KeyboardEvent): string | undefined {
  const listed = plainCharacters[event.code]?.[event.key]
  if (listed && (event.altKey || event.shiftKey)) return listed
  return event.altKey || event.ctrlKey ? keyLetter(event)?.toLowerCase() : undefined
}

/** Named keys, such as `Dead`, are not characters. */
function isBound(kept: CommandKeys, character: string): boolean {
  return character.length === 1 && kept.characters.includes(character)
}

/** Whether Ghostty on macOS acts on this Command chord itself, so the program never sees it. */
export function isMacCommandKept(event: KeyboardEvent, state: MacCommandState): boolean {
  if (!event.metaKey) return false
  const modifiers = otherModifiers(event)
  const kept = keptKeys[modifiers]
  if (kept?.codes.includes(event.code)) return true
  // Ghostty matches what the key types with the held modifiers, and what it types on its own.
  const typed = event.key.toLowerCase()
  const plain = plainCharacter(event)
  const characters = plain === undefined ? [typed] : [typed, plain]
  if (kept && characters.some((character) => isBound(kept, character))) return true
  if (modifiers !== '') return false
  if (characters.includes('k')) return !state.alternateScreen()
  if (characters.includes('e') || characters.includes('j')) return state.hasSelection()
  return false
}
