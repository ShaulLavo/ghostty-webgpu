/** Codes for what Ghostty calls the number pad's other keys; browsers have none of their own. */
const navigationCodes: Readonly<Record<string, string>> = {
  ArrowDown: 'NumpadDown',
  ArrowLeft: 'NumpadLeft',
  ArrowRight: 'NumpadRight',
  ArrowUp: 'NumpadUp',
  Clear: 'NumpadBegin',
  Delete: 'NumpadDelete',
  End: 'NumpadEnd',
  Home: 'NumpadHome',
  Insert: 'NumpadInsert',
  PageDown: 'NumpadPageDown',
  PageUp: 'NumpadPageUp',
}

/** With NumLock off a number pad key keeps its digit's `code`, so only `key` tells what it does. */
export function terminalKeyCode(event: KeyboardEvent): string {
  const code = navigationCodes[event.key]
  if (code === undefined || !/^Numpad(?:\d|Decimal)$/.test(event.code)) return event.code
  return code
}
