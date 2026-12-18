import {
  keyInputFromKeyboardEvent,
  parseHotkey,
  parseShortcut,
  type Platform,
  type ValidatedStroke,
} from '@shaulavo/hotkeys'
import { terminalKeyCode } from '../../dom/numpad-codes.js'
import { textWithoutOption } from '../../dom/option-as-alt.js'
import { isSupportedTerminalKeyCode } from '../../term/key-codes.js'
import type { TerminalKeyInput } from '../../term/types.js'

const punctuationCodes: Readonly<Record<string, string>> = {
  ' ': 'Space',
  '`': 'Backquote',
  '~': 'Backquote',
  '-': 'Minus',
  _: 'Minus',
  '=': 'Equal',
  '+': 'Equal',
  '[': 'BracketLeft',
  '{': 'BracketLeft',
  ']': 'BracketRight',
  '}': 'BracketRight',
  '\\': 'Backslash',
  '|': 'Backslash',
  ';': 'Semicolon',
  ':': 'Semicolon',
  "'": 'Quote',
  '"': 'Quote',
  ',': 'Comma',
  '<': 'Comma',
  '.': 'Period',
  '>': 'Period',
  '/': 'Slash',
  '?': 'Slash',
  '!': 'Digit1',
  '@': 'Digit2',
  '#': 'Digit3',
  $: 'Digit4',
  '%': 'Digit5',
  '^': 'Digit6',
  '&': 'Digit7',
  '*': 'Digit8',
  '(': 'Digit9',
  ')': 'Digit0',
}

export function parseTerminalKeystroke(keys: string): ValidatedStroke | null {
  const parsed = parseShortcut(normalizeTerminalKeystroke(keys))
  if (!parsed.ok || parsed.value.length !== 1) return null
  return parsed.value[0]
}

export function terminalKeystroke(
  stroke: ValidatedStroke,
  platform: Platform,
): TerminalKeyInput | null {
  const parsed = parseHotkey(stroke, platform)
  const key = parsed.key ?? ''
  let code = parsed.code ?? punctuationCodes[key] ?? key
  if (/^[A-Z]$/i.test(key)) code = `Key${key.toUpperCase()}`
  if (/^[0-9]$/.test(key)) code = `Digit${key}`
  if (!isSupportedTerminalKeyCode(code)) return null
  let text = ''
  if (Array.from(key).length === 1) text = parsed.shift ? key.toUpperCase() : key.toLowerCase()
  if (key === 'Space') text = ' '
  return {
    action: 'press',
    composing: false,
    code,
    ...(platform === 'mac' && { macos: true }),
    text,
    modifiers: {
      ...(parsed.ctrl && { control: 'unknown' }),
      ...(parsed.alt && { alt: 'unknown' }),
      ...(parsed.shift && { shift: 'unknown' }),
      ...(parsed.meta && { super: 'unknown' }),
    },
  }
}

export type TerminalSendKeystrokeArgs = { readonly keystroke: string } | { readonly text: string }

export function readSendKeystrokeArgs(value: unknown): TerminalSendKeystrokeArgs | null {
  if (!value || typeof value !== 'object' || Object.keys(value).length !== 1) return null
  if (
    Object.keys(value)[0] === 'keystroke' &&
    'keystroke' in value &&
    typeof value.keystroke === 'string'
  )
    return { keystroke: value.keystroke }
  if (Object.keys(value)[0] === 'text' && 'text' in value && typeof value.text === 'string')
    return { text: value.text }
  return null
}

function normalizeTerminalKeystroke(keys: string): string {
  if (keys.includes('+')) return keys
  return keys.replace(/^(?:(?:ctrl|control|alt|shift|cmd|super|meta|fn)-)+/i, (modifiers) =>
    modifiers.replace(/-/g, '+').replace(/cmd|super/gi, 'Meta'),
  )
}

/** What the key types; `consumed` says that Option went into composing it, so it is not Alt. */
function eventText(event: KeyboardEvent, platform: Platform, macOptionIsMeta: boolean) {
  const option = platform === 'mac' && event.altKey
  const plain = option && macOptionIsMeta ? textWithoutOption(event) : undefined
  if (plain !== undefined) return { text: plain, consumed: false }
  const text = Array.from(event.key).length === 1 ? event.key : ''
  return { text, consumed: option && !macOptionIsMeta && text.length > 0 }
}

export function terminalKeyFromEvent(
  event: KeyboardEvent,
  platform: Platform,
  macOptionIsMeta = false,
): TerminalKeyInput {
  const input = keyInputFromKeyboardEvent(event, platform)
  let action: TerminalKeyInput['action'] = 'press'
  if (input.repeat) action = 'repeat'
  if (input.type === 'keyup') action = 'release'
  const { text, consumed } = eventText(event, platform, macOptionIsMeta)
  return {
    action,
    code: terminalKeyCode(event),
    composing: input.composing,
    ...(platform === 'mac' && { macos: true }),
    text,
    ...(consumed && { consumedModifiers: { alt: 'unknown' } }),
    modifiers: {
      capsLock: event.getModifierState('CapsLock'),
      numLock: event.getModifierState('NumLock'),
      ...(input.modifiers.ctrl && { control: 'unknown' }),
      ...(input.modifiers.alt && { alt: 'unknown' }),
      ...(input.modifiers.shift && { shift: 'unknown' }),
      ...(input.modifiers.meta && { super: 'unknown' }),
    },
  }
}
