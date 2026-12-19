/** Codes for what Ghostty calls the number pad's other keys; browsers have none of their own. */
const navigationCodes: Readonly<Record<string, string>> = {
  ArrowDown: 'NumpadDown',
  ArrowLeft: 'NumpadLeft',
  ArrowRight: 'NumpadRight',
  ArrowUp: 'NumpadUp',
  Delete: 'NumpadDelete',
  End: 'NumpadEnd',
  Home: 'NumpadHome',
  Insert: 'NumpadInsert',
  PageDown: 'NumpadPageDown',
  PageUp: 'NumpadPageUp',
}

/** The middle key's `keyCode` with NumLock off. Firefox on Linux gives that key no name. */
const clearKeyCode = 12

/** Keys that Linux layouts move elsewhere, such as Backspace on Caps Lock in Colemak. */
const remappableKeys = new Set(['Backspace', 'Delete', 'Enter', 'Escape'])

/**
 * Ghostty's name for the pressed key. `code` is only the key's position: `key` tells what a number
 * pad key does with NumLock off, and what a remapped key has become.
 */
export function terminalKeyCode(event: Pick<KeyboardEvent, 'key' | 'code' | 'keyCode'>): string {
  if (event.code === 'Numpad5' && event.keyCode === clearKeyCode) return 'NumpadBegin'
  const navigation = navigationCodes[event.key]
  if (navigation !== undefined && /^Numpad(?:\d|Decimal)$/.test(event.code)) return navigation
  // Without a `code` it is a soft keyboard's key, and its edit is what gets sent.
  if (event.code === '' || !remappableKeys.has(event.key)) return event.code
  return event.code === `Numpad${event.key}` ? event.code : event.key
}
