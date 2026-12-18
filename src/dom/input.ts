import { isSupportedTerminalKeyCode } from '../term/key-codes.js'
import type { TerminalSession } from '../term/session.js'
import type {
  TerminalInputData,
  TerminalInputResult,
  TerminalKeyAction,
  TerminalKeyInput,
  TerminalModifierSide,
  TerminalModifiers,
} from '../term/types.js'
import type { GhosttyWebGpuTerminalInputHooks } from './types.js'
import { TerminalInputType, type TerminalTextInputType } from '../extensions/types.js'
import { macEditingText } from './mac-editing-keys.js'
import { terminalKeyCode } from './numpad-codes.js'
import { composingKeyCode, textWithoutOption } from './option-as-alt.js'
import { TakenText } from './taken-text.js'

type InputSession = Pick<
  TerminalSession<unknown>,
  'getSelection' | 'key' | 'paste' | 'selectionCoordinates' | 'sendInput'
>

interface LifecycleSession {
  setFocused(focused: boolean): unknown
}

interface DomInputControllerBaseOptions {
  readonly claimKey?: (event: KeyboardEvent) => boolean
  readonly claimText?: (type: TerminalTextInputType, data: TerminalInputData) => boolean
  readonly selectionReadback?: {
    readonly hasSelection: () => boolean
    readonly copy: () => PromiseLike<void> | void
  }
  readonly hooks?: GhosttyWebGpuTerminalInputHooks
  readonly onError: (cause: unknown, operation: string) => void
  readonly onPreedit?: (value: string) => void
  readonly platform?: InputPlatform
  readonly signal: AbortSignal
  readonly textarea: HTMLTextAreaElement
}

export type DomInputControllerOptions = DomInputControllerBaseOptions &
  (
    | { readonly session: InputSession; readonly encoding?: never }
    | {
        readonly session?: never
        readonly encoding: {
          key(input: TerminalKeyInput): Promise<TerminalInputResult>
          paste(data: TerminalInputData): Promise<TerminalInputResult>
          sendInput(data: TerminalInputData): Promise<TerminalInputResult>
        }
      }
  )

export interface DomInputController {
  dispose(): void
  resetTransientState(): void
}

export interface DomInputLifecycleControllerOptions {
  readonly onDocumentVisible?: (visible: boolean) => void
  readonly onError: (cause: unknown, operation: string) => void
  readonly onFocused?: (focused: boolean) => void
  readonly onResetTransientState?: () => void
  readonly session: LifecycleSession
  readonly signal: AbortSignal
  readonly textarea: HTMLTextAreaElement
}

export interface DomInputLifecycleController {
  dispose(): void
}

type ModifierName = 'alt' | 'control' | 'shift' | 'super'
type ModifierState = 'Alt' | 'Control' | 'Meta' | 'Shift'

interface ModifierDefinition {
  readonly left: string
  readonly name: ModifierName
  readonly right: string
  readonly state: ModifierState
}

interface SuppressedShortcutPolicy {
  readonly preventDefault: boolean
  readonly stopPropagation: boolean
}

const modifierDefinitions: readonly ModifierDefinition[] = Object.freeze([
  { left: 'AltLeft', name: 'alt', right: 'AltRight', state: 'Alt' },
  { left: 'ControlLeft', name: 'control', right: 'ControlRight', state: 'Control' },
  { left: 'ShiftLeft', name: 'shift', right: 'ShiftRight', state: 'Shift' },
  { left: 'MetaLeft', name: 'super', right: 'MetaRight', state: 'Meta' },
])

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

const c0Maximum = 0x1f
const deleteCodepoint = 0x7f
const macosFunctionKeyMinimum = 0xf700
const macosFunctionKeyMaximum = 0xf8ff

export type InputPlatform = 'mac' | 'linux' | 'windows'

function inputPlatform(): InputPlatform {
  if (typeof navigator === 'undefined') return 'linux'
  const platform = (navigator.platform || navigator.userAgent).toLowerCase()
  if (/mac|iphone|ipad|ipod/u.test(platform)) return 'mac'
  if (platform.includes('win')) return 'windows'
  return 'linux'
}

function isCopyShortcut(event: KeyboardEvent, platform: InputPlatform): boolean {
  if (event.key.toLowerCase() !== 'c' || event.altKey) return false
  if (platform === 'mac') return event.metaKey && !event.ctrlKey && !event.shiftKey
  return event.ctrlKey && event.shiftKey && !event.metaKey
}

function modifierDefinition(code: string): ModifierDefinition | undefined {
  return modifierDefinitions.find(
    (definition) => code === definition.left || code === definition.right,
  )
}

function modifierSide(
  event: KeyboardEvent,
  pressedCodes: ReadonlySet<string>,
  definition: ModifierDefinition,
): TerminalModifierSide | undefined {
  if (!event.getModifierState(definition.state)) return undefined
  const left = pressedCodes.has(definition.left)
  const right = pressedCodes.has(definition.right)
  if (left !== right) return left ? 'left' : 'right'
  return 'unknown'
}

function activeModifiers(
  event: KeyboardEvent,
  pressedCodes: ReadonlySet<string>,
): TerminalModifiers {
  const result: {
    alt?: TerminalModifierSide
    capsLock?: boolean
    control?: TerminalModifierSide
    numLock?: boolean
    shift?: TerminalModifierSide
    super?: TerminalModifierSide
  } = {
    capsLock: event.getModifierState('CapsLock'),
    numLock: event.getModifierState('NumLock'),
  }
  for (const definition of modifierDefinitions) {
    const side = modifierSide(event, pressedCodes, definition)
    if (side === undefined) continue
    result[definition.name] = side
  }
  return result
}

/** The single code point `value` holds, or -1; allocation-free because it runs per keydown. */
function singleCodepoint(value: string): number {
  if (value.length === 1) return value.charCodeAt(0)
  if (value.length !== 2) return -1
  const codepoint = value.codePointAt(0)!
  return codepoint > 0xffff ? codepoint : -1
}

function isUnicodeScalar(value: string): boolean {
  const codepoint = singleCodepoint(value)
  if (codepoint < 0) return false
  if (codepoint >= 0xd800 && codepoint <= 0xdfff) return false
  if (codepoint <= c0Maximum || codepoint === deleteCodepoint) return false
  return codepoint < macosFunctionKeyMinimum || codepoint > macosFunctionKeyMaximum
}

function browserKeyText(event: KeyboardEvent, composing: boolean): string {
  if (composing || !isUnicodeScalar(event.key)) return ''
  return event.key
}

function isComposingKey(event: KeyboardEvent, locallyComposing: boolean): boolean {
  if (locallyComposing || event.isComposing) return true
  if (event.key === 'Dead' || event.key === 'Process') return true
  return event.keyCode === composingKeyCode
}

function keyAction(event: KeyboardEvent): TerminalKeyAction {
  if (event.type === 'keyup') return 'release'
  if (event.repeat) return 'repeat'
  return 'press'
}

function consumedModifiers(
  event: KeyboardEvent,
  modifiers: TerminalModifiers,
  text: string,
  isApplePlatform: boolean,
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
  if (event.getModifierState('AltGraph')) {
    if (modifiers.control) result.control = modifiers.control
    if (modifiers.alt) result.alt = modifiers.alt
  }
  if (isApplePlatform && modifiers.alt) result.alt = modifiers.alt
  if (Object.keys(result).length === 0) return undefined
  return result
}

/** Windows holds Control and Alt for AltGr, so beside AltGr text they are not the user's. */
function withoutAltGraph(modifiers: TerminalModifiers): TerminalModifiers {
  const { alt: _alt, control: _control, ...rest } = modifiers
  return rest
}

function normalizedKeyInput(
  event: KeyboardEvent,
  pressedCodes: ReadonlySet<string>,
  locallyComposing: boolean,
  platform: InputPlatform,
  macOptionIsMeta: boolean,
): TerminalKeyInput {
  const isApplePlatform = platform === 'mac'
  const optionActsAsMeta = isApplePlatform && macOptionIsMeta && event.altKey
  const composing = !optionActsAsMeta && isComposingKey(event, locallyComposing)
  const optionText = optionActsAsMeta ? textWithoutOption(event) : undefined
  const text = optionText ?? browserKeyText(event, composing)
  const altGraphText =
    platform === 'windows' && text.length > 0 && event.getModifierState('AltGraph')
  const active = activeModifiers(event, pressedCodes)
  const modifiers = altGraphText ? withoutAltGraph(active) : active
  return {
    action: keyAction(event),
    code: terminalKeyCode(event),
    composing,
    consumedModifiers: consumedModifiers(
      event,
      modifiers,
      text,
      isApplePlatform && !macOptionIsMeta,
    ),
    macos: isApplePlatform,
    modifiers,
    text,
  }
}

function isPasteInput(inputType: string): boolean {
  return inputType === 'insertFromPaste' || inputType === 'insertFromDrop'
}

/** Taken text leaves the textarea, so undo, redo and deletes only bring back old text. */
function restoresOldText(inputType: string): boolean {
  return /^(?:history|delete|format)/.test(inputType)
}

type SoftControlKeyCode = 'Backspace' | 'Delete' | 'Enter'

// Mobile virtual keyboards often emit Unidentified keydown and deliver delete/enter via inputType.
function softKeyboardControlCode(inputType: string, value: string): SoftControlKeyCode | undefined {
  if (inputType === 'deleteContentBackward' && value.length === 0) return 'Backspace'
  if (inputType === 'deleteContentForward' && value.length === 0) return 'Delete'
  if ((inputType === 'insertLineBreak' || inputType === 'insertParagraph') && value === '\n') {
    return 'Enter'
  }
  return undefined
}

function inputWindow(textarea: HTMLTextAreaElement): Window {
  const view = textarea.ownerDocument.defaultView
  if (view) return view
  throw new TypeError('Terminal input requires a textarea owned by a window')
}

function applyShortcutPolicy(event: KeyboardEvent, policy: SuppressedShortcutPolicy): void {
  if (policy.preventDefault) event.preventDefault()
  if (policy.stopPropagation) event.stopPropagation()
}

const pastePressPolicy = Object.freeze({ preventDefault: false, stopPropagation: false })
const pasteRepeatPolicy = Object.freeze({ preventDefault: true, stopPropagation: false })
const refusedKeyPolicy = Object.freeze({ preventDefault: false, stopPropagation: false })

/** `KeyboardEvent.code` values the controller treats specially. */
const KeyCode = { tab: 'Tab', space: 'Space' } as const

/** IME composition phases. */
const CompositionPhase = {
  idle: 'idle',
  active: 'active',
  awaiting: 'awaiting',
  ended: 'ended',
  cancelled: 'cancelled',
} as const

type CompositionState =
  | { readonly phase: typeof CompositionPhase.idle }
  | { readonly phase: typeof CompositionPhase.cancelled }
  | {
      readonly phase: typeof CompositionPhase.active
      readonly value: string
      readonly committed: boolean
    }
  | {
      readonly phase: typeof CompositionPhase.awaiting | typeof CompositionPhase.ended
      readonly value: string
    }

class BrowserInputController implements DomInputController {
  private readonly abortController = new AbortController()
  private claimedSoftInput = false
  private softKeyboard = false
  private composition: CompositionState = { phase: CompositionPhase.idle }
  /** The current edit's `beforeinput` already sent a delete, so its `input` must not repeat it. */
  private deleteSent = false
  /** The key just sent may also type into the textarea, for a screen reader to announce. */
  private keyEchoes = false

  private get composing(): boolean {
    return this.composition.phase === CompositionPhase.active
  }

  private get compositionHoldsText(): boolean {
    return this.composing || this.composition.phase === CompositionPhase.awaiting
  }
  private encodingGeneration = 0
  private readonly composingKeyPresses = new Set<string>()
  private readonly deferredMacCommandPresses = new Map<string, KeyboardEvent>()
  private disposed = false
  private readonly forwardedMacCommandPresses = new Set<string>()
  private readonly platform: InputPlatform
  private readonly forwardedKeyPresses = new Map<string, KeyboardEvent>()
  private readonly pressedModifierCodes = new Set<string>()
  private readonly suppressedShortcuts = new Map<string, SuppressedShortcutPolicy>()
  private readonly text: TakenText

  constructor(private readonly options: DomInputControllerOptions) {
    this.text = new TakenText(
      options.textarea,
      () => this.compositionHoldsText,
      () => this.softKeyboard,
    )
    this.platform = options.platform ?? inputPlatform()
    try {
      this.installListeners()
    } catch (cause) {
      this.disposed = true
      this.abortController.abort()
      throw cause
    }
  }

  private installListeners(): void {
    const options = this.options
    const textarea = options.textarea
    const listenerOptions = { signal: this.abortController.signal }
    textarea.addEventListener('keydown', this.handleKey, listenerOptions)
    textarea.addEventListener('keyup', this.handleKey, listenerOptions)
    textarea.addEventListener('beforeinput', this.handleBeforeInput, listenerOptions)
    textarea.addEventListener('compositionstart', this.handleCompositionStart, listenerOptions)
    textarea.addEventListener('compositionend', this.handleCompositionEnd, listenerOptions)
    textarea.addEventListener('input', this.handleInput, listenerOptions)
    textarea.addEventListener('paste', this.handlePaste, listenerOptions)
    options.signal.addEventListener('abort', this.dispose, {
      once: true,
      signal: this.abortController.signal,
    })
  }

  readonly dispose = (): void => {
    if (this.disposed) return
    this.disposed = true
    this.abortController.abort()
    this.resetTransientState()
  }

  private readonly handleBeforeInput = (input: InputEvent): void => {
    if (this.disposed) return
    this.deleteSent = false
    if (input.defaultPrevented) {
      this.claimedSoftInput = false
      return
    }
    const inputType = input.inputType ?? ''
    if (this.composing || input.isComposing || inputType.includes('Composition')) return
    if (
      this.composition.phase === CompositionPhase.ended ||
      this.composition.phase === CompositionPhase.cancelled
    ) {
      this.composition = { phase: CompositionPhase.idle }
    }
    // Empty-textarea delete emits beforeinput without a follow-up input event in Chromium.
    if (
      this.composition.phase === CompositionPhase.idle &&
      this.options.textarea.value.length === 0 &&
      (inputType === 'deleteContentBackward' || inputType === 'deleteContentForward')
    ) {
      this.deleteSent = true
      this.encodeSoftControlKey(inputType === 'deleteContentBackward' ? 'Backspace' : 'Delete')
    }
  }

  private readonly handleCompositionStart = (): void => {
    if (this.disposed) return
    this.commitAwaited()
    this.deleteSent = false
    this.keyEchoes = false
    this.composition = { phase: CompositionPhase.active, value: '', committed: false }
    this.setCompositionValue('')
  }

  private readonly handleCompositionEnd = (event: CompositionEvent): void => {
    if (this.disposed) return
    this.claimedSoftInput = false
    if (this.composition.phase === CompositionPhase.cancelled) return
    if (this.composition.phase !== CompositionPhase.active) return
    const { committed, value } = this.composition
    const composed = event.data ?? ''
    const data = this.text.committed(composed, value)
    this.composition = { phase: CompositionPhase.idle }
    this.setCompositionValue('')
    const nothingNew = composed.length > 0 && data.length === 0
    if (committed || nothingNew) {
      this.text.take()
      return
    }
    if (data.length === 0) {
      this.composition = { phase: CompositionPhase.cancelled }
      this.text.empty()
      return
    }
    if (value.length === 0 || value !== data) {
      this.composition = { phase: CompositionPhase.awaiting, value: data }
      // Browsers that deliver the final input do so in this task.
      setTimeout(this.commitAwaited)
      return
    }
    // Browsers may deliver the same final input after compositionend.
    this.composition = { phase: CompositionPhase.ended, value }
    this.text.take()
    this.invokeSession(TerminalInputType.composition, value)
  }

  /** Sends a composition whose final input never came, before anything that follows it. */
  private readonly commitAwaited = (): void => {
    if (this.composition.phase !== CompositionPhase.awaiting) return
    const { value } = this.composition
    this.composition = { phase: CompositionPhase.idle }
    this.text.take()
    this.invokeSession(TerminalInputType.composition, value)
  }

  private readonly handleInput = (event: Event): void => {
    if (this.disposed) return
    const input = event as InputEvent
    const inputType = input.inputType ?? ''
    const compositionInput = input.isComposing || inputType.includes('Composition')
    // Chromium ends a composition for an undo without a `compositionend`.
    if (this.composing && !compositionInput && inputType.startsWith('history')) {
      this.setCompositionValue('')
      this.composition = { phase: CompositionPhase.idle }
    }
    if (
      !compositionInput &&
      (this.composition.phase === CompositionPhase.ended ||
        this.composition.phase === CompositionPhase.cancelled)
    ) {
      this.composition = { phase: CompositionPhase.idle }
    }
    if (this.composition.phase === CompositionPhase.cancelled) {
      this.text.empty()
      return
    }
    if (input.isComposing) {
      this.setCompositionValue(this.text.fresh())
      return
    }
    const deleteSent = this.deleteSent
    this.deleteSent = false
    const echoed = this.keyEchoes
    this.keyEchoes = false
    // A multi-line edit fires one event per line, and the first already took the whole text.
    const value = this.text.fresh()
    this.text.take()
    if (this.composition.phase === CompositionPhase.idle && !deleteSent) {
      const controlKey = softKeyboardControlCode(inputType, value)
      if (controlKey) {
        this.encodeSoftControlKey(controlKey)
        return
      }
    }
    this.claimedSoftInput = false
    if (value.length === 0 || echoed || restoresOldText(inputType)) return
    if (this.composition.phase === CompositionPhase.ended) {
      const duplicate = value === this.composition.value
      this.composition = { phase: CompositionPhase.idle }
      if (duplicate) return
    }
    if (this.composition.phase === CompositionPhase.awaiting) {
      const commit = value === this.composition.value || input.data === this.composition.value
      this.composition = { phase: CompositionPhase.idle }
      if (commit) {
        this.invokeSession(TerminalInputType.composition, value)
        return
      }
    }
    if (this.composition.phase === CompositionPhase.active) {
      this.composition = { phase: CompositionPhase.active, value: '', committed: true }
      this.setCompositionValue('')
      this.invokeSession(TerminalInputType.composition, value)
      return
    }
    const operation = isPasteInput(inputType) ? TerminalInputType.paste : TerminalInputType.text
    this.invokeSession(operation, value)
  }

  private readonly handlePaste = (event: ClipboardEvent): void => {
    if (this.disposed) return
    this.deleteSent = false
    if (!event.clipboardData) return
    const value = event.clipboardData.getData('text/plain')
    event.preventDefault()
    this.commitAwaited()
    this.text.empty()
    this.invokeSession(TerminalInputType.paste, value)
  }

  private readonly handleKey = (event: KeyboardEvent): void => {
    if (this.disposed) return
    this.updateModifierTracking(event)
    this.keyEchoes = false
    if (event.type === 'keydown') this.softKeyboard = event.code === ''
    // A soft keyboard's edit follows its key and still counts on the text being there.
    if (event.type === 'keydown' && !isComposingKey(event, this.composing)) {
      this.commitAwaited()
      this.text.emptyTaken()
    }
    if (event.type === 'keyup') this.claimedSoftInput = false
    if (this.options.claimKey?.(event)) {
      // Only unsupported keydowns (e.g. mobile Unidentified) need suppression of follow-up soft edits.
      if (event.type === 'keydown') this.claimedSoftInput = !isSupportedTerminalKeyCode(event.code)
      if (event.type === 'keydown' && !event.repeat) {
        this.suppressedShortcuts.set(event.code, pasteRepeatPolicy)
      }
      if (event.type === 'keyup') this.suppressedShortcuts.delete(event.code)
      this.deferredMacCommandPresses.clear()
      event.preventDefault()
      return
    }
    if (event.type === 'keydown') this.claimedSoftInput = false
    if (this.consumeSuppressedShortcut(event)) {
      this.deferredMacCommandPresses.clear()
      return
    }
    if (this.suppressMacHostShortcut(event)) return
    if (this.suppressComposingKeyLifecycle(event)) {
      this.deferredMacCommandPresses.clear()
      return
    }
    if (this.blockDisabledKey(event)) {
      this.deferredMacCommandPresses.clear()
      return
    }
    if (this.arbitrateShortcut(event)) {
      this.deferredMacCommandPresses.clear()
      return
    }
    if (!isSupportedTerminalKeyCode(event.code)) {
      this.deferredMacCommandPresses.clear()
      return
    }
    if (this.sendMacEditingKey(event)) return
    if (this.deferMacCommandPress(event)) return
    // Releases belong to physical presses this native input owner previously forwarded.
    if (event.type === 'keyup' && !this.forwardedKeyPresses.has(event.code)) return
    this.forwardDeferredMacCommandPresses(event)
    this.encodeKey(event)
  }

  private setCompositionValue(value: string): void {
    if (this.composition.phase === CompositionPhase.active) {
      this.composition = { ...this.composition, value }
    }
    try {
      this.options.onPreedit?.(value)
    } catch (cause) {
      this.options.onError(cause, 'preedit')
    }
  }

  private invokeSession(
    operation: TerminalTextInputType,
    value: TerminalInputData,
  ): TerminalInputResult {
    if (this.isInputDisabled()) return new Uint8Array()
    if (this.options.claimText?.(operation, value)) return new Uint8Array()
    this.beforeUserInput()
    try {
      const encoding = this.options.encoding
      if (encoding) {
        const result =
          operation === TerminalInputType.paste ? encoding.paste(value) : encoding.sendInput(value)
        void result.catch((cause: unknown) => this.options.onError(cause, operation))
        return new Uint8Array()
      }
      if (operation === TerminalInputType.paste) return this.options.session!.paste(value)
      return this.options.session!.sendInput(value)
    } catch (cause) {
      this.options.onError(cause, operation)
      return new Uint8Array()
    }
  }

  private blockDisabledKey(event: KeyboardEvent): boolean {
    if (!this.isInputDisabled(event)) return false
    if (event.type === 'keyup' && this.forwardedKeyPresses.has(event.code)) return false
    this.suppressInitialKey(event)
    return true
  }

  private isInputDisabled(event?: KeyboardEvent): boolean {
    const predicate = this.options.hooks?.inputDisabled
    if (!predicate) return false
    try {
      return predicate()
    } catch (cause) {
      this.options.onError(cause, 'inputDisabled')
      return event?.type !== 'keyup'
    }
  }

  private suppressInitialKey(event: KeyboardEvent): void {
    if (event.type !== 'keydown' || event.repeat) return
    this.suppressedShortcuts.set(event.code, refusedKeyPolicy)
  }

  private beforeUserInput(): void {
    try {
      this.options.hooks?.beforeUserInput?.()
    } catch (cause) {
      this.options.onError(cause, 'beforeUserInput')
    }
  }

  private updateModifierTracking(event: KeyboardEvent): void {
    const definition = modifierDefinition(event.code)
    if (definition && event.type === 'keydown') this.pressedModifierCodes.add(event.code)
    if (definition && event.type === 'keyup') this.pressedModifierCodes.delete(event.code)
    for (const candidate of modifierDefinitions) {
      if (event.getModifierState(candidate.state)) continue
      this.pressedModifierCodes.delete(candidate.left)
      this.pressedModifierCodes.delete(candidate.right)
    }
  }

  private consumeSuppressedShortcut(event: KeyboardEvent): boolean {
    const policy = this.suppressedShortcuts.get(event.code)
    if (!policy) return false
    if (event.type === 'keyup') {
      this.suppressedShortcuts.delete(event.code)
      return true
    }
    if (!event.repeat) {
      this.suppressedShortcuts.delete(event.code)
      return false
    }
    applyShortcutPolicy(event, policy)
    return true
  }

  private arbitrateShortcut(event: KeyboardEvent): boolean {
    if (event.type !== 'keydown') return false
    if (isComposingKey(event, this.composing)) return false
    if (event.getModifierState('AltGraph')) return false
    // ClipboardEvent/input carries browser paste; its physical key must not also encode.
    const modifier = this.platform === 'mac' ? event.metaKey : event.ctrlKey
    const pasteModifiers =
      this.platform === 'mac' ? !event.ctrlKey && !event.shiftKey : !event.metaKey
    if (modifier && !event.altKey && pasteModifiers && event.code === 'KeyV') {
      this.claimShortcut(event, pastePressPolicy, pasteRepeatPolicy)
      return true
    }
    const readback = this.options.selectionReadback
    if (!readback || !isCopyShortcut(event, this.platform) || !readback.hasSelection()) return false
    const result = readback.copy()
    if (result)
      void Promise.resolve(result).catch((cause: unknown) => this.options.onError(cause, 'copy'))
    this.claimShortcut(
      event,
      { preventDefault: true, stopPropagation: false },
      { preventDefault: true, stopPropagation: false },
    )
    return true
  }

  private claimShortcut(
    event: KeyboardEvent,
    pressPolicy: SuppressedShortcutPolicy,
    repeatPolicy: SuppressedShortcutPolicy,
  ): void {
    this.suppressedShortcuts.set(event.code, repeatPolicy)
    applyShortcutPolicy(event, pressPolicy)
  }

  private deferMacCommandPress(event: KeyboardEvent): boolean {
    if (this.platform !== 'mac') return false
    if (modifierDefinition(event.code)?.name !== 'super') return false
    if (event.type === 'keydown') {
      if (!event.repeat) this.deferredMacCommandPresses.set(event.code, event)
      return this.deferredMacCommandPresses.has(event.code)
    }
    if (this.deferredMacCommandPresses.delete(event.code)) return true
    if (!this.forwardedMacCommandPresses.delete(event.code)) return true
    return false
  }

  private forwardDeferredMacCommandPresses(event: KeyboardEvent): void {
    if (event.type !== 'keydown') return
    // macOS hides host-owned chord keys, so publish Command only with a terminal-owned key.
    for (const [code, press] of this.deferredMacCommandPresses) {
      this.deferredMacCommandPresses.delete(code)
      this.forwardedMacCommandPresses.add(code)
      this.encodeKey(press)
    }
  }

  private suppressComposingKeyLifecycle(event: KeyboardEvent): boolean {
    if (!this.composingKeyPresses.has(event.code)) return false
    if (event.type === 'keyup') this.composingKeyPresses.delete(event.code)
    return event.type === 'keyup' || event.repeat
  }

  private sendMacEditingKey(event: KeyboardEvent): boolean {
    if (this.platform !== 'mac' || event.type !== 'keydown') return false
    if (isComposingKey(event, this.composing)) return false
    const text = macEditingText(event)
    if (text === undefined) return false
    this.deferredMacCommandPresses.clear()
    if (!this.screenReaderUsesBrowserDefault(event)) event.preventDefault()
    this.beforeUserInput()
    this.notifyKey(event, new TextEncoder().encode(text))
    this.sendEditingText(text)
    return true
  }

  private sendEditingText(text: string): void {
    try {
      const encoding = this.options.encoding
      if (!encoding) {
        this.options.session!.sendInput(text)
        return
      }
      void encoding
        .sendInput(text)
        .catch((cause: unknown) => this.options.onError(cause, TerminalInputType.key))
    } catch (cause) {
      this.options.onError(cause, TerminalInputType.key)
    }
  }

  private suppressMacHostShortcut(event: KeyboardEvent): boolean {
    if (this.platform !== 'mac' || event.type !== 'keydown' || !event.metaKey) return false
    if (event.code !== KeyCode.tab && event.code !== KeyCode.space) return false
    this.suppressInitialKey(event)
    this.deferredMacCommandPresses.clear()
    return true
  }

  private isControlKeyForwarded(code: SoftControlKeyCode): boolean {
    // `terminalKeyCode` encodes these keys by `key`, so a press with this name has sent it.
    for (const press of this.forwardedKeyPresses.values()) if (press.key === code) return true
    return false
  }

  private encodeSoftControlKey(code: SoftControlKeyCode): void {
    const claimed = this.claimedSoftInput
    this.claimedSoftInput = false
    if (claimed || this.isControlKeyForwarded(code) || this.isInputDisabled()) return
    const view = this.options.textarea.ownerDocument.defaultView
    const KeyboardEventCtor = view?.KeyboardEvent ?? KeyboardEvent
    if (this.options.claimKey?.(new KeyboardEventCtor('keydown', { code, key: code }))) return
    this.beforeUserInput()
    const input: TerminalKeyInput = { action: 'press', code, composing: false, text: '' }
    try {
      const encoding = this.options.encoding
      if (encoding) {
        void encoding.key(input).catch((cause: unknown) => this.options.onError(cause, 'key'))
        return
      }
      this.options.session!.key(input)
    } catch (cause) {
      this.options.onError(cause, 'key')
    }
  }

  private encodeKey(event: KeyboardEvent): void {
    this.beforeUserInput()
    try {
      const input = normalizedKeyInput(
        event,
        this.pressedModifierCodes,
        this.composing,
        this.platform,
        this.options.hooks?.macOptionIsMeta?.() === true,
      )
      if (event.type === 'keydown' && !event.repeat) {
        if (input.composing) this.composingKeyPresses.add(event.code)
        if (!input.composing) {
          this.composingKeyPresses.delete(event.code)
          this.forwardedKeyPresses.set(event.code, event)
        }
      }
      const encoding = this.options.encoding
      if (encoding) {
        if (!input.composing && !this.leavesBrowserDefault(event, input)) event.preventDefault()
        this.keyEchoes = this.echoesForScreenReader(event, input)
        // Ownership follows forwarding; an older acknowledgement cannot clear a newer press.
        if (event.type === 'keyup') this.forwardedKeyPresses.delete(event.code)
        const generation = this.encodingGeneration
        void encoding
          .key(input)
          .then((bytes) => {
            if (this.disposed || generation !== this.encodingGeneration) return
            this.notifyKey(event, bytes)
            if (bytes.length === 0 && this.forwardedKeyPresses.get(event.code) === event)
              this.forwardedKeyPresses.delete(event.code)
          })
          .catch((cause: unknown) => this.options.onError(cause, 'key'))
        return
      }
      const bytes = this.options.session!.key(input, {
        onEncoded: (data) => this.notifyKey(event, data),
      })
      this.updateForwardedKeyPresses(event, bytes)
      if (bytes.length === 0) return
      this.keyEchoes = this.echoesForScreenReader(event, input)
      if (this.screenReaderUsesBrowserDefault(event)) return
      event.preventDefault()
    } catch (cause) {
      if (event.type === 'keyup') this.forwardedKeyPresses.delete(event.code)
      this.options.onError(cause, 'key')
    }
  }

  /** A worker encodes too late to ask whether the key sent anything, so browser shortcuts win. */
  private leavesBrowserDefault(event: KeyboardEvent, input: TerminalKeyInput): boolean {
    if (this.screenReaderUsesBrowserDefault(event)) return true
    return this.platform === 'mac' && event.metaKey && !event.ctrlKey && input.text.length > 0
  }

  private echoesForScreenReader(event: KeyboardEvent, input: TerminalKeyInput): boolean {
    return input.text.length > 0 && this.screenReaderUsesBrowserDefault(event)
  }

  private screenReaderUsesBrowserDefault(event: KeyboardEvent): boolean {
    if (event.type !== 'keydown') return false
    if (this.options.hooks?.screenReaderMode?.() !== true) return false
    return !event.altKey && !event.ctrlKey
  }

  private updateForwardedKeyPresses(event: KeyboardEvent, bytes: TerminalInputResult): void {
    if (event.type === 'keyup') {
      this.forwardedKeyPresses.delete(event.code)
      return
    }
    if (!event.repeat && bytes.length > 0) this.forwardedKeyPresses.set(event.code, event)
  }

  private notifyKey(event: KeyboardEvent, bytes: TerminalInputResult): void {
    if (event.type !== 'keydown') return
    try {
      // The constructor copies without consulting Symbol.species on session-supplied bytes.
      this.options.hooks?.onKey?.(event, new Uint8Array(bytes))
    } catch (cause) {
      this.options.onError(cause, 'onKey')
    }
  }

  resetTransientState(): void {
    this.encodingGeneration += 1
    this.claimedSoftInput = false
    this.deleteSent = false
    this.keyEchoes = false
    if (this.composition.phase !== CompositionPhase.idle) {
      this.composition = { phase: CompositionPhase.cancelled }
    }
    this.setCompositionValue('')
    this.composingKeyPresses.clear()
    this.deferredMacCommandPresses.clear()
    this.forwardedMacCommandPresses.clear()
    this.pressedModifierCodes.clear()
    this.forwardedKeyPresses.clear()
    this.suppressedShortcuts.clear()
    this.text.empty()
  }
}

class BrowserInputLifecycleController implements DomInputLifecycleController {
  private readonly abortController = new AbortController()
  private disposed = false
  private focused = false

  constructor(private readonly options: DomInputLifecycleControllerOptions) {
    try {
      this.installListeners()
    } catch (cause) {
      this.disposed = true
      this.abortController.abort()
      throw cause
    }
  }

  private installListeners(): void {
    const options = this.options
    const listenerOptions = { signal: this.abortController.signal }
    const view = inputWindow(options.textarea)
    options.textarea.addEventListener('focus', this.handleFocus, listenerOptions)
    options.textarea.addEventListener('blur', this.handleBlur, listenerOptions)
    view.addEventListener('focus', this.handleWindowFocus, listenerOptions)
    view.addEventListener('blur', this.handleWindowBlur, listenerOptions)
    options.textarea.ownerDocument.addEventListener(
      'visibilitychange',
      this.handleVisibilityChange,
      listenerOptions,
    )
    options.signal.addEventListener('abort', this.dispose, {
      once: true,
      signal: this.abortController.signal,
    })
    const document = options.textarea.ownerDocument
    if (document.hasFocus() && document.activeElement === options.textarea) this.setFocused(true)
  }

  readonly dispose = (): void => {
    if (this.disposed) return
    this.disposed = true
    this.abortController.abort()
  }

  private readonly handleFocus = (): void => {
    if (this.disposed) return
    this.setFocused(true)
  }

  private readonly handleBlur = (): void => {
    if (this.disposed) return
    this.handleFocusLoss()
  }

  private readonly handleWindowFocus = (): void => {
    if (this.disposed || !this.textareaOwnsFocus()) return
    this.setFocused(true)
  }

  private readonly handleWindowBlur = (): void => {
    if (this.disposed || !this.textareaOwnsFocus()) return
    this.handleFocusLoss()
  }

  private readonly handleVisibilityChange = (): void => {
    if (this.disposed) return
    const visible = this.options.textarea.ownerDocument.visibilityState !== 'hidden'
    if (!visible) this.options.onResetTransientState?.()
    this.options.onDocumentVisible?.(visible)
  }

  private setFocused(focused: boolean): void {
    if (focused === this.focused) return
    try {
      this.options.session.setFocused(focused)
      this.focused = focused
      this.options.onFocused?.(focused)
    } catch (cause) {
      this.options.onError(cause, 'focus')
    }
  }

  private handleFocusLoss(): void {
    if (!this.focused) return
    this.options.onResetTransientState?.()
    this.setFocused(false)
  }

  private textareaOwnsFocus(): boolean {
    return this.options.textarea.ownerDocument.activeElement === this.options.textarea
  }
}

export function createDomInputController(options: DomInputControllerOptions): DomInputController {
  return new BrowserInputController(options)
}

export function createDomInputLifecycleController(
  options: DomInputLifecycleControllerOptions,
): DomInputLifecycleController {
  return new BrowserInputLifecycleController(options)
}
