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
import { consumedModifiers } from './consumed-modifiers.js'
import { composingKeyCode, textWithoutOption } from './option-as-alt.js'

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
  if (event.key === 'Dead' || event.key === 'Process') return true
  if (event.keyCode === composingKeyCode) return true
  return (locallyComposing || event.isComposing) && !isLeftByInputMethod(event)
}

const editingKeys = /^(?:Arrow\w+|Backspace|Delete|End|Enter|Escape|F\d+|Home|Insert|Page\w+|Tab)$/u

/** An input method reports the keys it takes as 229, so a composing key with its own code is ours. */
function isLeftByInputMethod(event: KeyboardEvent): boolean {
  if (event.keyCode === 0 || event.keyCode === composingKeyCode || event.metaKey) return false
  if (editingKeys.test(event.key)) return true
  if (event.getModifierState('AltGraph')) return false
  return (event.ctrlKey || event.altKey) && singleCodepoint(event.key) >= 0
}

function keyAction(event: KeyboardEvent): TerminalKeyAction {
  if (event.type === 'keyup') return 'release'
  if (event.repeat) return 'repeat'
  return 'press'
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

/** The textarea is emptied after each edit, so undo, redo and deletes only bring back old text. */
function restoresOldText(inputType: string): boolean {
  return /^(?:history|delete|format)/.test(inputType)
}

type SoftControlKeyCode = 'Backspace' | 'Delete' | 'Enter'

interface SoftControlKey {
  readonly code: SoftControlKeyCode
  /** Word deletes hold the platform's word modifier. */
  readonly word: boolean
}

const softDeleteKeys: ReadonlyMap<string, SoftControlKey> = new Map([
  ['deleteContentBackward', { code: 'Backspace', word: false }],
  ['deleteContentForward', { code: 'Delete', word: false }],
  ['deleteWordBackward', { code: 'Backspace', word: true }],
  ['deleteWordForward', { code: 'Delete', word: true }],
])

// Mobile virtual keyboards often emit Unidentified keydown and deliver delete/enter via inputType.
function softKeyboardControlKey(inputType: string, value: string): SoftControlKey | undefined {
  if (value.length === 0) return softDeleteKeys.get(inputType)
  if ((inputType === 'insertLineBreak' || inputType === 'insertParagraph') && value === '\n') {
    return { code: 'Enter', word: false }
  }
  return undefined
}

/** A keyboard takes back the word it wrote, but not the space it put before it. */
function softDeleteCount(operation: TerminalTextInputType, value: string): number {
  if (operation !== TerminalInputType.text) return 0
  return Math.max(1, Array.from(value.trimStart()).length)
}

/** Android keyboards report every edit they make as a 229 key without a `code`. */
function isSoftKeyboardKey(event: KeyboardEvent, platform: InputPlatform): boolean {
  return platform !== 'mac' && event.keyCode === composingKeyCode && event.code === ''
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
  private composition: CompositionState = { phase: CompositionPhase.idle }
  /** The current edit's `beforeinput` already sent a delete, so its `input` must not repeat it. */
  private deleteSent = false
  /** The key just sent may also type into the textarea, for a screen reader to announce. */
  private keyEchoes = false
  /** How many characters a soft keyboard deletes when it takes back the last text it sent. */
  private softDeletes = 0
  /** A soft keyboard key is down and has not edited anything. */
  private softKeyIdle = false

  private get composing(): boolean {
    return this.composition.phase === CompositionPhase.active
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

  constructor(private readonly options: DomInputControllerOptions) {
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
    this.softKeyIdle = false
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
    if (this.composition.phase !== CompositionPhase.idle) return
    if (this.options.textarea.value.length > 0) return
    const deleteKey = softDeleteKeys.get(inputType)
    if (!deleteKey) return
    this.deleteSent = true
    this.encodeSoftControlKey(deleteKey)
  }

  private readonly handleCompositionStart = (): void => {
    if (this.disposed) return
    this.deleteSent = false
    this.keyEchoes = false
    this.softKeyIdle = false
    this.composition = { phase: CompositionPhase.active, value: '', committed: false }
    this.setCompositionValue('')
  }

  private readonly handleCompositionEnd = (event: CompositionEvent): void => {
    if (this.disposed) return
    this.claimedSoftInput = false
    if (this.composition.phase === CompositionPhase.cancelled) return
    if (this.composition.phase !== CompositionPhase.active) return
    const { committed, value } = this.composition
    const data = event.data ?? ''
    this.composition = { phase: CompositionPhase.idle }
    this.setCompositionValue('')
    if (committed) return
    if (data.length === 0) {
      this.composition = { phase: CompositionPhase.cancelled }
      this.options.textarea.value = ''
      return
    }
    if (value.length === 0 || value !== data) {
      this.composition = { phase: CompositionPhase.awaiting, value: data }
      return
    }
    // Browsers may deliver the same final input after compositionend.
    this.composition = { phase: CompositionPhase.ended, value }
    this.options.textarea.value = ''
    this.invokeSession(TerminalInputType.composition, value)
  }

  private readonly handleInput = (event: Event): void => {
    if (this.disposed) return
    const input = event as InputEvent
    const inputType = input.inputType ?? ''
    const compositionInput = input.isComposing || inputType.includes('Composition')
    if (
      !compositionInput &&
      (this.composition.phase === CompositionPhase.ended ||
        this.composition.phase === CompositionPhase.cancelled)
    ) {
      this.composition = { phase: CompositionPhase.idle }
    }
    if (this.composition.phase === CompositionPhase.cancelled) {
      this.options.textarea.value = ''
      return
    }
    if (input.isComposing) {
      this.setCompositionValue(this.options.textarea.value)
      return
    }
    const deleteSent = this.deleteSent
    this.deleteSent = false
    const echoed = this.keyEchoes
    this.keyEchoes = false
    this.softKeyIdle = false
    // A multi-line edit fires one event per line, and the first already took the whole text.
    const value = this.options.textarea.value
    this.options.textarea.value = ''
    if (this.composition.phase === CompositionPhase.idle && !deleteSent) {
      const controlKey = softKeyboardControlKey(inputType, value)
      if (controlKey) {
        this.encodeSoftControlKey(controlKey)
        return
      }
    }
    this.claimedSoftInput = false
    if (this.composing && restoresOldText(inputType)) {
      this.commitComposition(value)
      return
    }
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
    this.options.textarea.value = ''
    this.invokeSession(TerminalInputType.paste, value)
  }

  private readonly handleKey = (event: KeyboardEvent): void => {
    if (this.disposed) return
    this.updateModifierTracking(event)
    this.keyEchoes = false
    if (event.type === 'keydown') this.softKeyIdle = false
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
    this.commitBeforeKey(event)
    this.sendHiddenSoftDelete(event)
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

  /** Sends composed text now; the input method's later events for it are ignored. */
  private commitComposition(value: string): void {
    this.composition = { phase: CompositionPhase.cancelled }
    this.options.textarea.value = ''
    this.setCompositionValue('')
    if (value.length > 0) this.invokeSession(TerminalInputType.composition, value)
  }

  private commitBeforeKey(event: KeyboardEvent): void {
    if (event.type !== 'keydown' || !isLeftByInputMethod(event)) return
    if (this.composition.phase !== CompositionPhase.active) return
    this.commitComposition(this.composition.committed ? '' : this.composition.value)
  }

  /** The emptied textarea hides a soft delete: its key goes down and up without any edit. */
  private sendHiddenSoftDelete(event: KeyboardEvent): void {
    if (!isSoftKeyboardKey(event, this.platform)) return
    if (event.type === 'keydown') {
      this.softKeyIdle = this.composition.phase !== CompositionPhase.active
      return
    }
    const deletes = this.softKeyIdle ? this.softDeletes : 0
    this.softKeyIdle = false
    if (deletes === 0) return
    this.softDeletes = 0
    // This is a key of its own, and Android may never report the release of an earlier Backspace.
    this.forwardedKeyPresses.delete('Backspace')
    for (let index = 0; index < deletes; index += 1) {
      this.encodeSoftControlKey({ code: 'Backspace', word: false })
    }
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

  private invokeSession(operation: TerminalTextInputType, value: string): TerminalInputResult {
    if (this.isInputDisabled()) return new Uint8Array()
    this.softDeletes = softDeleteCount(operation, value)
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

  private encodeSoftControlKey({ code, word }: SoftControlKey): void {
    const claimed = this.claimedSoftInput
    this.claimedSoftInput = false
    if (claimed || this.isControlKeyForwarded(code) || this.isInputDisabled()) return
    const view = this.options.textarea.ownerDocument.defaultView
    const KeyboardEventCtor = view?.KeyboardEvent ?? KeyboardEvent
    const altKey = word && this.platform === 'mac'
    const ctrlKey = word && !altKey
    const event = new KeyboardEventCtor('keydown', { altKey, code, ctrlKey, key: code })
    if (this.options.claimKey?.(event)) return
    this.beforeUserInput()
    const modifiers = activeModifiers(event, this.pressedModifierCodes)
    const input: TerminalKeyInput = {
      action: 'press',
      code,
      composing: false,
      modifiers,
      text: '',
    }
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
    // The cursor may have left the last text, so a later soft delete is worth one Backspace.
    this.softDeletes = Math.min(this.softDeletes, 1)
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
    this.softDeletes = 0
    this.softKeyIdle = false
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
    this.options.textarea.value = ''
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
