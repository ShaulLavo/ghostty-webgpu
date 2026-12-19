import type { TerminalKeyInput } from './types.js'

const c0Maximum = 0x1f
const deleteCodepoint = 0x7f
const macosFunctionKeyMinimum = 0xf700
const macosFunctionKeyMaximum = 0xf8ff

const unshiftedCodepointByCode: Readonly<Record<string, number>> = Object.freeze({
  Backquote: 0x60,
  Backslash: 0x5c,
  BracketLeft: 0x5b,
  BracketRight: 0x5d,
  Comma: 0x2c,
  Digit0: 0x30,
  Digit1: 0x31,
  Digit2: 0x32,
  Digit3: 0x33,
  Digit4: 0x34,
  Digit5: 0x35,
  Digit6: 0x36,
  Digit7: 0x37,
  Digit8: 0x38,
  Digit9: 0x39,
  Equal: 0x3d,
  KeyA: 0x61,
  KeyB: 0x62,
  KeyC: 0x63,
  KeyD: 0x64,
  KeyE: 0x65,
  KeyF: 0x66,
  KeyG: 0x67,
  KeyH: 0x68,
  KeyI: 0x69,
  KeyJ: 0x6a,
  KeyK: 0x6b,
  KeyL: 0x6c,
  KeyM: 0x6d,
  KeyN: 0x6e,
  KeyO: 0x6f,
  KeyP: 0x70,
  KeyQ: 0x71,
  KeyR: 0x72,
  KeyS: 0x73,
  KeyT: 0x74,
  KeyU: 0x75,
  KeyV: 0x76,
  KeyW: 0x77,
  KeyX: 0x78,
  KeyY: 0x79,
  KeyZ: 0x7a,
  Minus: 0x2d,
  Period: 0x2e,
  Quote: 0x27,
  Semicolon: 0x3b,
  Slash: 0x2f,
  Space: 0x20,
})

/** The single code point `value` holds, or -1; allocation-free because it runs per keydown. */
function singleCodepoint(value: string): number {
  if (value.length === 1) return value.charCodeAt(0)
  if (value.length !== 2) return -1
  const codepoint = value.codePointAt(0)!
  return codepoint > 0xffff ? codepoint : -1
}

export function isUnicodeScalar(value: string): boolean {
  const codepoint = singleCodepoint(value)
  if (codepoint < 0) return false
  if (codepoint >= 0xd800 && codepoint <= 0xdfff) return false
  if (codepoint <= c0Maximum || codepoint === deleteCodepoint) return false
  return codepoint < macosFunctionKeyMinimum || codepoint > macosFunctionKeyMaximum
}

// Shifted punctuation cannot be inverted without the layout. Case pairs can.
export function layoutCharacter(input: TerminalKeyInput): string | undefined {
  const { text, unshiftedText, modifiers, consumedModifiers } = input
  if (unshiftedText && isUnicodeScalar(unshiftedText)) return unshiftedText
  if (!isUnicodeScalar(text) || consumedModifiers?.alt) return undefined
  if (!modifiers?.shift && !modifiers?.capsLock) return text
  const lower = text.toLowerCase()
  if (lower !== text.toUpperCase() && isUnicodeScalar(lower)) return lower
  return modifiers.shift ? undefined : text
}

export function physicalCharacter(code: string): string | undefined {
  const point = unshiftedCodepointByCode[code]
  return point === undefined ? undefined : String.fromCodePoint(point)
}

export function unshiftedCodepoint(input: TerminalKeyInput, kitty: boolean): number {
  const physical = unshiftedCodepointByCode[input.code] ?? 0
  if (kitty) return layoutCharacter(input)?.codePointAt(0) ?? physical
  // For uppercase Ctrl chords, Ghostty uses the lowercase letter for both C0 and Shift detection.
  if (input.modifiers?.control && /^[A-Z]$/.test(input.text))
    return input.text.toLowerCase().charCodeAt(0)
  return physical
}
