/** The `keyCode` of a key taken by an input method or starting a dead key. */
export const composingKeyCode = 229

/**
 * Plain and shifted characters of the keys whose `keyCode` is not a letter, on a US layout.
 * Firefox has its own codes, 59, 61 and 173, for the keys others number 186, 187 and 189.
 */
const charactersByKeyCode: Readonly<Record<number, readonly [plain: string, shifted: string]>> = {
  32: [' ', ' '],
  48: ['0', ')'],
  49: ['1', '!'],
  50: ['2', '@'],
  51: ['3', '#'],
  52: ['4', '$'],
  53: ['5', '%'],
  54: ['6', '^'],
  55: ['7', '&'],
  56: ['8', '*'],
  57: ['9', '('],
  59: [';', ':'],
  61: ['=', '+'],
  173: ['-', '_'],
  186: [';', ':'],
  187: ['=', '+'],
  188: [',', '<'],
  189: ['-', '_'],
  190: ['.', '>'],
  191: ['/', '?'],
  192: ['`', '~'],
  219: ['[', '{'],
  220: ['\\', '|'],
  221: [']', '}'],
  222: ["'", '"'],
}

/** The letter a key types, following the layout; a dead key has only its position to go by. */
function keyLetter(event: KeyboardEvent): string | undefined {
  const letter = String.fromCharCode(event.keyCode)
  if (/^[A-Z]$/.test(letter)) return letter
  if (event.keyCode !== 0 && event.keyCode !== composingKeyCode) return undefined
  return /^Key([A-Z])$/.exec(event.code)?.[1]
}

/** What the key types without any modifier. */
export function unshiftedText(event: KeyboardEvent): string | undefined {
  return keyLetter(event)?.toLowerCase() ?? charactersByKeyCode[event.keyCode]?.[0]
}

/**
 * What the key types without Option, as Ghostty asks macOS when Option is Alt. Browsers report only
 * the character Option composed, but `keyCode` still names the key.
 */
export function textWithoutOption(event: KeyboardEvent): string | undefined {
  // Chromium's mute key shares 173 with Firefox's minus.
  if (event.key === 'AudioVolumeMute') return undefined
  const letter = keyLetter(event)
  if (letter === undefined) return charactersByKeyCode[event.keyCode]?.[event.shiftKey ? 1 : 0]
  if (event.shiftKey || event.getModifierState('CapsLock')) return letter
  return letter.toLowerCase()
}
