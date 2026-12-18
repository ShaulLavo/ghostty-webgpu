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

/** With NumLock off a number pad key keeps its digit's `code`, so only `key` tells what it does. */
export function terminalKeyCode(event: KeyboardEvent): string {
  if (event.code === 'Numpad5' && event.keyCode === clearKeyCode) return 'NumpadBegin'
  const code = navigationCodes[event.key]
  if (code === undefined || !/^Numpad(?:\d|Decimal)$/.test(event.code)) return event.code
  return code
}
