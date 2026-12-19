import { KeyAction, KeyModifier, MouseAction, MouseButton } from '../core/abi.js'
import type { MouseEncoderState, NormalizedKeyEvent, NormalizedMouseEvent } from '../core/input.js'
import { physicalKeyFromInput } from './key-codes.js'
import { unshiftedCodepoint } from './key-text.js'
import type {
  TerminalKeyAction,
  TerminalKeyInput,
  TerminalModifierSide,
  TerminalModifiers,
  TerminalMouseAction,
  TerminalMouseButton,
  TerminalMouseInput,
} from './types.js'

const mouseButtonByName = Object.freeze({
  eight: MouseButton.Eight,
  eleven: MouseButton.Eleven,
  five: MouseButton.Five,
  four: MouseButton.Four,
  left: MouseButton.Left,
  middle: MouseButton.Middle,
  nine: MouseButton.Nine,
  right: MouseButton.Right,
  seven: MouseButton.Seven,
  six: MouseButton.Six,
  ten: MouseButton.Ten,
  unknown: MouseButton.Unknown,
}) satisfies Readonly<Record<TerminalMouseButton, MouseButton>>

function nativeKeyAction(action: TerminalKeyAction): KeyAction {
  if (action === 'press') return KeyAction.Press
  if (action === 'repeat') return KeyAction.Repeat
  if (action === 'release') return KeyAction.Release
  throw new TypeError(`Unknown key action: ${String(action)}`)
}

function nativeMouseAction(action: TerminalMouseAction): MouseAction {
  if (action === 'press') return MouseAction.Press
  if (action === 'release') return MouseAction.Release
  if (action === 'motion') return MouseAction.Motion
  throw new TypeError(`Unknown mouse action: ${String(action)}`)
}

function nativeMouseButton(button: TerminalMouseButton | null): MouseButton | null {
  if (button === null) return null
  const result = mouseButtonByName[button]
  if (result !== undefined) return result
  throw new TypeError(`Unknown mouse button: ${String(button)}`)
}

function nativeModifier(
  name: string,
  side: TerminalModifierSide | undefined,
  modifier: KeyModifier,
  rightSide: KeyModifier,
): number {
  if (side === undefined) return 0
  if (side === 'left' || side === 'unknown') return modifier
  if (side === 'right') return modifier | rightSide
  throw new TypeError(`Unknown ${name} modifier side: ${String(side)}`)
}

function nativeLock(name: string, active: boolean | undefined, modifier: KeyModifier): number {
  if (active === undefined) return 0
  if (typeof active !== 'boolean') throw new TypeError(`${name} modifier must be a boolean`)
  return active ? modifier : 0
}

function nativeModifiers(modifiers: TerminalModifiers | undefined): number {
  if (!modifiers) return 0
  return (
    nativeModifier('shift', modifiers.shift, KeyModifier.Shift, KeyModifier.ShiftSide) |
    nativeModifier('control', modifiers.control, KeyModifier.Control, KeyModifier.ControlSide) |
    nativeModifier('alt', modifiers.alt, KeyModifier.Alt, KeyModifier.AltSide) |
    nativeModifier('super', modifiers.super, KeyModifier.Super, KeyModifier.SuperSide) |
    nativeLock('capsLock', modifiers.capsLock, KeyModifier.CapsLock) |
    nativeLock('numLock', modifiers.numLock, KeyModifier.NumLock)
  )
}

export function normalizeTerminalKeyInput(
  input: TerminalKeyInput,
  kitty = false,
): NormalizedKeyEvent {
  if (typeof input.composing !== 'boolean') throw new TypeError('key.composing must be a boolean')
  if (typeof input.text !== 'string') throw new TypeError('key.text must be a string')
  return {
    action: nativeKeyAction(input.action),
    composing: input.composing,
    consumedModifiers: nativeModifiers(input.consumedModifiers),
    key: physicalKeyFromInput(input),
    macos: input.macos === true,
    modifiers: nativeModifiers(input.modifiers),
    text: input.text,
    unshiftedCodepoint: unshiftedCodepoint(input, kitty),
  }
}

export function normalizeTerminalMouseInput(input: TerminalMouseInput): {
  event: NormalizedMouseEvent
  state: MouseEncoderState
} {
  return {
    event: {
      action: nativeMouseAction(input.event.action),
      button: nativeMouseButton(input.event.button),
      modifiers: nativeModifiers(input.event.modifiers),
      x: input.event.x,
      y: input.event.y,
    },
    state: {
      anyButtonPressed: input.state.anyButtonPressed,
      geometry: { ...input.state.geometry },
    },
  }
}
