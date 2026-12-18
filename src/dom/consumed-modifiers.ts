import type { TerminalModifiers, TerminalModifierSide } from '../term/types.js'

const numLockTextCodes = new Set([
  'Numpad0',
  'Numpad1',
  'Numpad2',
  'Numpad3',
  'Numpad4',
  'Numpad5',
  'Numpad6',
  'Numpad7',
  'Numpad8',
  'Numpad9',
  'NumpadComma',
  'NumpadDecimal',
])

/** The modifiers that went into composing `text`, so they do not modify the key as well. */
export function consumedModifiers(
  event: KeyboardEvent,
  modifiers: TerminalModifiers,
  text: string,
  mac: boolean,
  macOptionIsMeta: boolean,
): TerminalModifiers | undefined {
  if (text.length === 0) return undefined
  const result: {
    alt?: TerminalModifierSide
    capsLock?: boolean
    control?: TerminalModifierSide
    numLock?: boolean
    shift?: TerminalModifierSide
  } = {}
  if (modifiers.shift) result.shift = modifiers.shift
  if (modifiers.capsLock && /^Key[A-Z]$/.test(event.code)) result.capsLock = true
  if (modifiers.numLock && numLockTextCodes.has(event.code)) result.numLock = true
  // Firefox on a Mac reports AltGraph for every Option press, also when Option is Alt.
  const altGraph = !mac && event.getModifierState('AltGraph')
  if (altGraph && modifiers.control) result.control = modifiers.control
  const composed = altGraph || (mac && !macOptionIsMeta)
  if (composed && modifiers.alt) result.alt = modifiers.alt
  if (Object.keys(result).length === 0) return undefined
  return result
}
