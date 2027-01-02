import { KeyboardLayout } from './keyboard-layout.js'
import { isUnicodeScalar } from '../term/key-text.js'
import { isSupportedTerminalKeyCode } from '../term/key-codes.js'
import type { TerminalSession } from '../term/session.js'
import type {
  TerminalInputData,
  TerminalInputResult,
  TerminalKeyInput,
  TerminalModifierSide,
  TerminalModifiers,
} from '../term/types.js'
import type { GhosttyWebGpuTerminalInputHooks } from './types.js'
import { TerminalInputType, type TerminalTextInputType } from '../extensions/types.js'
import { isMacCommandKept } from './mac-command-keys.js'
import { macEditingText } from './mac-editing-keys.js'
import { terminalKeyCode } from './numpad-codes.js'
import { consumedModifiers } from './consumed-modifiers.js'
import { composingKeyCode, keyLetter, textWithoutOption } from './option-as-alt.js'
import { TakenText } from './taken-text.js'

type InputSession = Pick<
  TerminalSession<unknown>,
  'getSelection' | 'key' | 'paste' | 'selectionCoordinates' | 'sendInput'
>

interface LifecycleSession {
  setFocused(focused: boolean): unknown
}

interface DomInputControllerBaseOptions {
  readonly executionLive?: () => boolean
  readonly inputGeneration?: () => number
  readonly claimKey?: (event: KeyboardEvent) => boolean
  readonly claimText?: (type: TerminalTextInputType, data: TerminalInputData) => boolean
  readonly alternateScreen?: () => boolean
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
  readonly busy: boolean
  dispose(): void
  /** Tells the controller that input from elsewhere reached the program. */
  releaseText(): void
  showSelection(selected: boolean): boolean
  paste(value: string): void
  interrupt(): void
  resume(): void
  resetTransientState(): void
}

export interface DomInputLifecycleControllerOptions {
  readonly onDocumentVisible?: (visible: boolean) => void
  readonly onError: (cause: unknown, operation: string) => void
  readonly onFocused?: (focused: boolean) => void
  readonly input?: Pick<DomInputController, 'interrupt' | 'resume'>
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

const modifierCodes: ReadonlySet<string> = new Set(
  modifierDefinitions.flatMap(({ left, right }) => [left, right]),
)

/** The modifier keys and the two locks key reports carry. Ghostty reports these while composing. */
const modifierAndLockCodes: ReadonlySet<string> = new Set(
  Array.from(modifierCodes).concat('CapsLock', 'NumLock'),
)

export type InputPlatform = 'mac' | 'linux' | 'windows'

export function inputDisabled(
  hooks: GhosttyWebGpuTerminalInputHooks | undefined,
  onError: DomInputControllerBaseOptions['onError'],
  event?: KeyboardEvent,
): boolean {
  const predicate = hooks?.inputDisabled
  if (!predicate) return false
  try {
    return predicate()
  } catch (cause) {
    onError(cause, 'inputDisabled')
    return event?.type !== 'keyup'
  }
}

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

function withoutModifiers(
  modifiers: TerminalModifiers | undefined,
  names: ReadonlySet<ModifierName>,
): TerminalModifiers {
  const rest: { -readonly [K in keyof TerminalModifiers]: TerminalModifiers[K] } = { ...modifiers }
  for (const name of names) delete rest[name]
  return rest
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
  layout: KeyboardLayout,
  held?: string,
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
  const input: TerminalKeyInput = {
    action: event.repeat ? 'repeat' : 'press',
    code: terminalKeyCode(event),
    composing,
    consumedModifiers: consumedModifiers(event, modifiers, text, isApplePlatform, macOptionIsMeta),
    macos: isApplePlatform,
    modifiers,
    text,
  }
  return { ...input, unshiftedText: held ?? layout.character(event, input) }
}

function isDeleteKey(key: string): boolean {
  return key === 'Backspace' || key === 'Delete'
}

function isPasteInput(inputType: string): boolean {
  return inputType === 'insertFromPaste' || inputType === 'insertFromDrop'
}

function isLineBreakInput(inputType: string): boolean {
  return inputType === 'insertLineBreak' || inputType === 'insertParagraph'
}

/** Undo and redo only bring back old text, and the program has no formatting. */
function isIgnoredEdit(inputType: string): boolean {
  return /^(?:history|format)/.test(inputType)
}

type SoftControlKeyCode = 'Backspace' | 'Delete' | 'Enter'

interface SoftControlKey {
  readonly code: SoftControlKeyCode
  /** Word deletes hold the platform's word modifier. */
  readonly word: boolean
}

const enterKey: SoftControlKey = { code: 'Enter', word: false }
const backspaceKey: SoftControlKey = { code: 'Backspace', word: false }
const softDeleteKeys: ReadonlyMap<string, SoftControlKey> = new Map([
  ['deleteContentBackward', backspaceKey],
  ['deleteContentForward', { code: 'Delete', word: false }],
  ['deleteWordBackward', { code: 'Backspace', word: true }],
  ['deleteWordForward', { code: 'Delete', word: true }],
])

// Mobile virtual keyboards often emit Unidentified keydown and deliver delete/enter via inputType.
function softKeyboardControlKey(inputType: string, value: string): SoftControlKey | undefined {
  if (value.length === 0) return softDeleteKeys.get(inputType)
  if (isLineBreakInput(inputType) && value === '\n') return enterKey
  return undefined
}

/** A delete at the edge of the textarea's text changes nothing there. */
function hasNothingToDelete(textarea: HTMLTextAreaElement, code: SoftControlKeyCode): boolean {
  const { selectionEnd, selectionStart, value } = textarea
  if (selectionStart !== selectionEnd) return false
  return selectionEnd === (code === 'Delete' ? value.length : 0)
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
const KeyCode = {
  tab: 'Tab',
  space: 'Space',
  /** The iPhone keyboard's keys for characters outside ASCII, such as Korean letters. */
  unidentified: 'Unidentified',
} as const

const PendingDelete = {
  none: 'none',
  sent: 'sent',
  composing: 'composing',
} as const

/** IME composition phases. */
const CompositionPhase = {
  idle: 'idle',
  active: 'active',
  /** Chromium ended preedit on Delete but still edits the text around it. */
  deleted: 'deleted',
  awaiting: 'awaiting',
  ended: 'ended',
  cancelled: 'cancelled',
  interrupted: 'interrupted',
} as const

type CompositionState =
  | { readonly phase: typeof CompositionPhase.idle }
  | { readonly phase: typeof CompositionPhase.cancelled | typeof CompositionPhase.interrupted }
  | { readonly phase: typeof CompositionPhase.deleted }
  | {
      readonly phase: typeof CompositionPhase.active
      readonly value: string
      readonly committed: boolean
    }
  | {
      readonly phase: typeof CompositionPhase.awaiting | typeof CompositionPhase.ended
      readonly value: string
    }

interface HeldPress {
  readonly event: KeyboardEvent
  readonly input: TerminalKeyInput
  /** A repeat of a press that sent nothing, so it may send nothing either. */
  readonly afterSilence: boolean
  /** The press is known to have sent bytes. A worker terminal only learns this later. */
  sent: boolean
}

function owesRelease(held: HeldPress): boolean {
  return held.sent || !held.afterSilence
}

class BrowserInputController implements DomInputController {
  private readonly abortController = new AbortController()
  private claimedSoftInput = false
  /** The last key came without a physical `code`, as soft keyboards send them. */
  private softKeyboard = false
  private composition: CompositionState = { phase: CompositionPhase.idle }
  private pendingDelete: (typeof PendingDelete)[keyof typeof PendingDelete] = PendingDelete.none
  /** The key just sent may also type into the textarea, for a screen reader to announce. */
  private keyEchoes = false

  private get editingComposition(): boolean {
    const { phase } = this.composition
    return phase === CompositionPhase.active || phase === CompositionPhase.deleted
  }

  get busy(): boolean {
    return (
      this.compositionHoldsText ||
      this.forwardedKeyPresses.size > 0 ||
      this.pressedModifierCodes.size > 0 ||
      this.composingKeyPresses.size > 0 ||
      this.deferredMacCommandPresses.size > 0 ||
      this.forwardedMacCommandPresses.size > 0
    )
  }

  private get compositionHoldsText(): boolean {
    return this.editingComposition || this.composition.phase === CompositionPhase.awaiting
  }
  private encodingGeneration = 0
  private publishing = 0
  private readonly pendingReleases: TerminalKeyInput[] = []
  private readonly composingKeyPresses = new Map<string, boolean>()
  private readonly deferredMacCommandPresses = new Map<string, KeyboardEvent>()
  private disposed = false
  private readonly forwardedMacCommandPresses = new Set<string>()
  private readonly platform: InputPlatform
  private readonly layout: KeyboardLayout
  private readonly forwardedKeyPresses = new Map<string, HeldPress>()
  private readonly pressedModifierCodes = new Set<string>()
  /** A release on blur has no event of its own to read the modifiers from. */
  private latestKeyEvent: KeyboardEvent | undefined
  private readonly suppressedShortcuts = new Map<string, SuppressedShortcutPolicy>()
  private readonly text: TakenText

  constructor(private readonly options: DomInputControllerOptions) {
    this.text = new TakenText(
      options.textarea,
      () => this.compositionHoldsText,
      () => this.softKeyboard,
    )
    this.platform = options.platform ?? inputPlatform()
    this.layout = new KeyboardLayout(options.textarea, this.abortController.signal)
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
    textarea.addEventListener('focus', this.refreshSelection, listenerOptions)
    textarea.addEventListener('keydown', this.handleKey, listenerOptions)
    textarea.addEventListener('keyup', this.handleKey, listenerOptions)
    textarea.addEventListener('beforeinput', this.handleBeforeInput, listenerOptions)
    textarea.addEventListener('compositionstart', this.handleCompositionStart, listenerOptions)
    textarea.addEventListener('compositionend', this.handleCompositionEnd, listenerOptions)
    textarea.addEventListener('input', this.handleInput, listenerOptions)
    textarea.addEventListener('paste', this.handlePaste, listenerOptions)
    textarea.addEventListener('selectionchange', this.handleSelectionChange, listenerOptions)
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

  private readonly refreshSelection = (): void => {
    this.showSelection(this.options.selectionReadback?.hasSelection() === true)
  }

  showSelection(selected: boolean): boolean {
    if (this.disposed || this.compositionHoldsText) return false
    return this.text.showSelection(selected)
  }

  private readonly handleBeforeInput = (input: InputEvent): void => {
    if (this.disposed) return
    this.text.clearCopyMarker()
    this.pendingDelete = PendingDelete.none
    if (input.defaultPrevented) {
      this.claimedSoftInput = false
      return
    }
    const inputType = input.inputType ?? ''
    if (input.isComposing || inputType.includes('Composition')) return
    if (this.editingComposition) {
      // Chromium can announce Delete here but report its result as insertCompositionText.
      if (inputType.startsWith('delete')) this.pendingDelete = PendingDelete.composing
      return
    }
    if (
      this.composition.phase === CompositionPhase.ended ||
      this.composition.phase === CompositionPhase.cancelled
    ) {
      this.composition = { phase: CompositionPhase.idle }
    }
    // A delete that changes nothing emits beforeinput without a follow-up input event in Chromium.
    if (this.composition.phase !== CompositionPhase.idle) return
    const deleteKey = softDeleteKeys.get(inputType)
    if (!deleteKey || !hasNothingToDelete(this.options.textarea, deleteKey.code)) return
    this.pendingDelete = PendingDelete.sent
    this.encodeSoftControlKey(deleteKey)
  }

  private readonly handleCompositionStart = (): void => {
    if (this.disposed || this.composition.phase === CompositionPhase.interrupted) return
    this.commitAwaited()
    this.pendingDelete = PendingDelete.none
    this.keyEchoes = false
    this.text.clearCopyMarker()
    this.text.beginComposition()
    this.composition = { phase: CompositionPhase.active, value: '', committed: false }
    this.setCompositionValue('')
  }

  private readonly handleCompositionEnd = (event: CompositionEvent): void => {
    if (this.disposed) return
    this.claimedSoftInput = false
    if (this.composition.phase === CompositionPhase.cancelled) return
    if (this.composition.phase !== CompositionPhase.active) return
    if (this.isInputDisabled()) {
      this.composition = { phase: CompositionPhase.cancelled }
      this.setCompositionValue('')
      this.text.empty()
      return
    }
    this.deleteTaken(this.text.cut())
    const { committed, value } = this.composition
    const composed = event.data ?? ''
    const data = this.text.committed(composed)
    this.composition = { phase: CompositionPhase.idle }
    this.setCompositionValue('')
    const nothingNew = composed.length > 0 && data.length === 0
    if (committed || nothingNew) {
      if (committed) this.composition = { phase: CompositionPhase.ended, value: composed }
      this.text.take()
      return
    }
    if (data.length === 0) {
      this.composition = { phase: CompositionPhase.cancelled }
      this.text.discardFresh()
      return
    }
    if (value.length === 0 || value !== data) {
      const pending = { phase: CompositionPhase.awaiting, value: data } as const
      this.composition = pending
      // Browsers that deliver the final input do so in this task.
      setTimeout(() => {
        if (this.composition === pending) this.commitAwaited()
      })
      return
    }
    this.text.take()
    this.commitComposition(value)
  }

  /** Sends a composition whose final input never came, before anything that follows it. */
  private commitAwaited(): void {
    if (this.composition.phase !== CompositionPhase.awaiting) return
    const { value } = this.composition
    this.text.take()
    this.commitComposition(value)
  }

  private commitComposition(value: string): void {
    // Take ownership before a claim or data callback can reenter the controller.
    this.composition = { phase: CompositionPhase.ended, value }
    this.invokeSession(TerminalInputType.composition, value)
  }

  private undoComposition(): void {
    this.composition = { phase: CompositionPhase.idle }
    this.setCompositionValue('')
    const restored = this.text.undoValue()
    this.deleteTaken(this.text.cut(restored))
    const value = this.text.restoreDeleted(restored)
    this.text.take()
    this.text.release()
    if (value.length > 0) this.invokeSession(TerminalInputType.text, value)
  }

  private readonly handleInput = (event: Event): void => {
    if (this.disposed) return
    const input = event as InputEvent
    const inputType = input.inputType ?? ''
    const compositionInput = input.isComposing || inputType.includes('Composition')
    const pendingDelete = this.pendingDelete
    this.pendingDelete = PendingDelete.none
    // A late edit can reach the old field without a composition label. Focus resumes input.
    if (this.composition.phase === CompositionPhase.interrupted) {
      this.text.empty()
      return
    }
    // Chromium ends a composition for an undo without a `compositionend`.
    if (this.editingComposition && !compositionInput && inputType.startsWith('history')) {
      this.undoComposition()
      return
    }
    if (
      !compositionInput &&
      (this.composition.phase === CompositionPhase.ended ||
        this.composition.phase === CompositionPhase.cancelled)
    ) {
      this.composition = { phase: CompositionPhase.idle }
    }
    if (this.composition.phase === CompositionPhase.cancelled) {
      this.text.discardFresh()
      return
    }
    // Chromium can label the next soft Enter as another composing edit.
    if (
      this.composition.phase === CompositionPhase.deleted &&
      (isLineBreakInput(inputType) ||
        (input.isComposing && inputType === 'insertCompositionText')) &&
      this.text.insertedLineBreak()
    ) {
      this.composition = { phase: CompositionPhase.idle }
      this.text.take()
      this.encodeSoftControlKey(enterKey)
      return
    }
    const removed = this.text.cut()
    // Deleting the entire composition can leave no compositionend to send the suffix.
    const deleting =
      this.editingComposition &&
      (pendingDelete === PendingDelete.composing ||
        (!compositionInput && inputType.startsWith('delete')))
    if (input.isComposing || deleting) {
      this.deleteTaken(removed)
      const value = deleting ? this.text.takeCompositionDelete() : undefined
      if (value === undefined) {
        this.setCompositionValue(this.text.fresh())
        return
      }
      this.setCompositionValue('')
      if (value.length > 0) this.invokeSession(TerminalInputType.text, value)
      return
    }
    const echoed = this.keyEchoes
    this.keyEchoes = false
    // A multi-line edit fires one event per line, and the first already took the whole text.
    const value = this.text.fresh()
    this.text.take()
    if (this.composition.phase === CompositionPhase.idle && pendingDelete !== PendingDelete.sent) {
      const controlKey = softKeyboardControlKey(inputType, value)
      if (controlKey) {
        this.sendSoftControlKey(controlKey, removed)
        return
      }
    }
    this.claimedSoftInput = false
    if (echoed || isIgnoredEdit(inputType)) {
      this.text.release()
      return
    }
    this.deleteTaken(removed)
    // A delete that removed nothing the program has can only leave old text behind.
    const leavesOldText = removed === 0 && inputType.startsWith('delete')
    if (value.length === 0 || leavesOldText) return
    if (this.composition.phase === CompositionPhase.ended) {
      const duplicate = value === this.composition.value
      this.composition = { phase: CompositionPhase.idle }
      if (duplicate) return
    }
    if (this.composition.phase === CompositionPhase.awaiting) {
      const commit = value === this.composition.value || input.data === this.composition.value
      if (commit) return this.commitComposition(value)
      this.composition = { phase: CompositionPhase.idle }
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

  /** A keyboard can move the textarea's caret, which the program's cursor does not follow. */
  private readonly handleSelectionChange = (): void => {
    if (this.editingComposition) return
    const { selectionStart, value } = this.options.textarea
    if (selectionStart < value.length) this.text.release()
  }

  private readonly handlePaste = (event: ClipboardEvent): void => {
    if (this.disposed) return
    if (!event.clipboardData) return
    event.preventDefault()
    if (!this.isInputDisabled()) this.paste(event.clipboardData.getData('text/plain'))
  }

  paste(value: string): void {
    if (this.disposed) return
    this.pendingDelete = PendingDelete.none
    this.commitAwaited()
    // Clearing the field can end Chromium's composition without a compositionend event.
    if (this.editingComposition) {
      this.composition = { phase: CompositionPhase.cancelled }
      this.setCompositionValue('')
    }
    this.text.empty()
    this.invokeSession(TerminalInputType.paste, value)
  }

  private readonly handleKey = (event: KeyboardEvent): void => {
    if (this.disposed) return
    if (event.type === 'keydown') this.text.clearCopyMarker()
    this.updateModifierTracking(event)
    this.keyEchoes = false
    const unidentified = event.code === KeyCode.unidentified
    if (event.type === 'keydown') this.softKeyboard = event.code === '' || unidentified
    if (this.composition.phase === CompositionPhase.deleted && event.type === 'keydown') {
      const typesText =
        !event.ctrlKey && !event.metaKey && !event.altKey && isUnicodeScalar(event.key)
      const editsText = typesText || isDeleteKey(event.key)
      if (!editsText && !isComposingKey(event, false))
        this.composition = { phase: CompositionPhase.idle }
    }
    // A soft keyboard's edit follows its key and still counts on the text being there.
    if (event.type === 'keydown' && !isComposingKey(event, this.editingComposition)) {
      this.commitAwaited()
      if (!unidentified) this.text.emptyTaken()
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
      this.text.release()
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
    if (this.arbitrateShortcut(event) || this.blockDisabledKey(event)) {
      this.deferredMacCommandPresses.clear()
      return
    }
    if (!isSupportedTerminalKeyCode(event.code)) {
      this.deferredMacCommandPresses.clear()
      return
    }
    if (this.sendMacEditingKey(event)) return
    if (this.keepMacCommandKey(event)) return
    if (this.deferMacCommandPress(event)) return
    if (event.type === 'keyup') {
      this.releaseKey(event)
      return
    }
    this.forwardDeferredMacCommandPresses()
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
    const generation = this.options.inputGeneration?.()
    if (this.isInputDisabled() || this.options.claimText?.(operation, value)) {
      this.text.release()
      return new Uint8Array()
    }
    if (operation === TerminalInputType.paste) this.text.release()
    if (!this.beforeUserInput() || generation !== this.options.inputGeneration?.())
      return new Uint8Array()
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
    return this.disposed || inputDisabled(this.options.hooks, this.options.onError, event)
  }

  private suppressInitialKey(event: KeyboardEvent): void {
    if (event.type !== 'keydown' || event.repeat) return
    this.suppressedShortcuts.set(event.code, refusedKeyPolicy)
  }

  private beforeUserInput(): boolean {
    if (this.disposed) return false
    try {
      this.options.hooks?.beforeUserInput?.()
    } catch (cause) {
      this.options.onError(cause, 'beforeUserInput')
    }
    return !this.disposed
  }

  private updateModifierTracking(event: KeyboardEvent): void {
    this.latestKeyEvent = event
    if (modifierCodes.has(event.code)) this.trackModifierKey(event)
    if (this.pressedModifierCodes.size > 0) this.dropReleasedModifiers(event)
  }

  private trackModifierKey(event: KeyboardEvent): void {
    if (event.type === 'keydown') this.pressedModifierCodes.add(event.code)
    if (event.type === 'keyup') this.pressedModifierCodes.delete(event.code)
  }

  /** Forgets modifiers this event no longer has, whose own release the browser never sent. */
  private dropReleasedModifiers(event: KeyboardEvent): void {
    for (const { left, right, state } of modifierDefinitions) {
      if (event.getModifierState(state)) continue
      this.pressedModifierCodes.delete(left)
      this.pressedModifierCodes.delete(right)
    }
  }

  private consumeSuppressedShortcut(event: KeyboardEvent): boolean {
    const policy = this.suppressedShortcuts.get(event.code)
    if (!policy) return false
    if (event.type === 'keyup') {
      this.suppressedShortcuts.delete(event.code)
      // macOS hides a release under Command, so the program may still wait for an earlier press's.
      return !this.forwardedKeyPresses.has(event.code)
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
    if (isComposingKey(event, this.editingComposition)) return false
    if (event.getModifierState('AltGraph')) return false
    // ClipboardEvent/input carries browser paste; its key must not also encode.
    const modifier = this.platform === 'mac' ? event.metaKey : event.ctrlKey
    const pasteModifiers =
      this.platform === 'mac' ? !event.ctrlKey && !event.shiftKey : !event.metaKey
    if (modifier && !event.altKey && pasteModifiers && keyLetter(event) === 'V') {
      this.claimShortcut(event, pastePressPolicy, pasteRepeatPolicy)
      return true
    }
    const readback = this.options.selectionReadback
    if (!readback || !isCopyShortcut(event, this.platform) || !readback.hasSelection()) return false
    // A repeat gets here only from a key that was held before the modifiers.
    const result = event.repeat ? undefined : readback.copy()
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
    // The program has this press, so it still needs the later repeats and the release.
    if (event.repeat && this.forwardedKeyPresses.has(event.code)) {
      applyShortcutPolicy(event, repeatPolicy)
      return
    }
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

  private forwardDeferredMacCommandPresses(): void {
    // macOS hides host-owned chord keys, so publish Command only with a terminal-owned key.
    for (const [code, press] of this.deferredMacCommandPresses) {
      this.deferredMacCommandPresses.delete(code)
      this.forwardedMacCommandPresses.add(code)
      this.encodeKey(press)
    }
  }

  private suppressComposingKeyLifecycle(event: KeyboardEvent): boolean {
    const wasComposing = this.composingKeyPresses.get(event.code)
    if (wasComposing === undefined) return false
    if (event.type !== 'keyup') return event.repeat
    this.composingKeyPresses.delete(event.code)
    if (wasComposing && !event.isComposing && isDeleteKey(event.key)) {
      this.finishDeletedComposition()
    }
    return true
  }

  /** An emptied composition can lose its composing flag at keyup without a compositionend. */
  private finishDeletedComposition(): void {
    if (this.composition.phase !== CompositionPhase.active) return
    const { value } = this.composition
    this.composition = { phase: CompositionPhase.deleted }
    this.setCompositionValue('')
    if (value.length === 0) return
    this.text.take(value)
    this.invokeSession(TerminalInputType.composition, value)
  }

  private sendMacEditingKey(event: KeyboardEvent): boolean {
    if (this.platform !== 'mac' || event.type !== 'keydown') return false
    if (isComposingKey(event, this.editingComposition)) return false
    const text = macEditingText(event)
    if (text === undefined) return false
    this.deferredMacCommandPresses.clear()
    if (!this.screenReaderUsesBrowserDefault(event)) event.preventDefault()
    if (!this.beforeUserInput()) return true
    this.notifyKey(event, new TextEncoder().encode(text))
    this.sendEditingText(text)
    return true
  }

  /** Text keys are left to the browser's shortcuts; the others would scroll or edit the page. */
  private keepMacCommandKey(event: KeyboardEvent): boolean {
    if (this.platform !== 'mac' || event.type !== 'keydown') return false
    const optionIsMeta = event.altKey && this.options.hooks?.macOptionIsMeta?.() === true
    if (!optionIsMeta && isComposingKey(event, this.editingComposition)) return false
    const kept = isMacCommandKept(event, {
      alternateScreen: () => this.options.alternateScreen?.() === true,
      hasSelection: () => this.options.selectionReadback?.hasSelection() === true,
    })
    if (!kept) return false
    this.deferredMacCommandPresses.clear()
    const browserDefault = event.key.length === 1 || this.screenReaderUsesBrowserDefault(event)
    const policy = { preventDefault: !browserDefault, stopPropagation: false }
    this.claimShortcut(event, policy, policy)
    this.notifyKey(event, new Uint8Array())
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
    for (const press of this.forwardedKeyPresses.values()) if (press.event.key === code) return true
    return false
  }

  /** Deletes what a keyboard removed or replaced in text the program already has. */
  private deleteTaken(removed: number): void {
    if (removed === 0) return
    this.claimedSoftInput = false
    this.encodeSoftControlKey(backspaceKey, removed)
  }

  private sendSoftControlKey(key: SoftControlKey, removed: number): void {
    if (removed === 0 || key.word || this.claimedSoftInput) {
      this.encodeSoftControlKey(key)
      return
    }
    // The program's cursor is after the text, wherever the keyboard deleted in it.
    this.encodeSoftControlKey(backspaceKey, removed)
    if (key.code === 'Enter') this.encodeSoftControlKey(key)
  }

  private encodeSoftControlKey(key: SoftControlKey, presses = 1): void {
    const claimed = this.claimedSoftInput
    this.claimedSoftInput = false
    if (claimed || this.isControlKeyForwarded(key.code) || this.isInputDisabled()) {
      this.text.release()
      return
    }
    // Programs disagree on what a word is.
    if (key.word) this.text.release()
    for (let press = 0; press < presses && !this.disposed; press += 1) {
      this.pressSoftControlKey(key)
    }
  }

  private pressSoftControlKey({ code, word }: SoftControlKey): void {
    const view = this.options.textarea.ownerDocument.defaultView
    const KeyboardEventCtor = view?.KeyboardEvent ?? KeyboardEvent
    const altKey = word && this.platform === 'mac'
    const ctrlKey = word && !altKey
    const event = new KeyboardEventCtor('keydown', { altKey, code, ctrlKey, key: code })
    if (this.options.claimKey?.(event)) {
      this.text.release()
      return
    }
    if (!this.beforeUserInput()) return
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
    const admission = this.encodingGeneration
    if (!this.beforeUserInput()) return
    try {
      const held = this.forwardedKeyPresses.get(event.code)
      // macOS hides the release of a key under Command, so a second press is the first sign of it.
      if (held && !event.repeat && this.platform === 'mac') this.releaseHeld(held, event)
      const input = normalizedKeyInput(
        event,
        this.pressedModifierCodes,
        this.editingComposition,
        this.platform,
        this.options.hooks?.macOptionIsMeta?.() === true,
        this.layout,
        event.repeat ? held?.input.unshiftedText : undefined,
      )
      // Shift turns a held keypad arrow into a digit, and its repeats are then another key's.
      const changed = held && !input.composing && input.code !== held.input.code
      if (changed) this.releaseHeld(held, event)
      if (admission !== this.encodingGeneration) return
      const replaces = (!event.repeat || changed) && !held?.sent
      if (replaces || !this.forwardedKeyPresses.has(event.code))
        this.recordPress(event, input, event.repeat && !held)
      const encoding = this.options.encoding
      if (encoding) {
        if (!input.composing && !this.leavesBrowserDefault(event, input)) event.preventDefault()
        this.keyEchoes = this.echoesForScreenReader(event, input)
        // An older acknowledgement cannot clear a newer press.
        const generation = this.encodingGeneration
        void encoding
          .key(input)
          .then((bytes) => {
            if (this.disposed || generation !== this.encodingGeneration) return
            this.notifyKey(event, bytes)
            this.settlePress(event, bytes)
          })
          .catch((cause: unknown) => this.options.onError(cause, 'key'))
        return
      }
      const bytes = this.publishKey(event, input)
      this.settlePress(event, bytes)
      if (bytes.length === 0) return
      this.keyEchoes = this.echoesForScreenReader(event, input)
      if (this.screenReaderUsesBrowserDefault(event)) return
      event.preventDefault()
    } catch (cause) {
      this.options.onError(cause, 'key')
    }
  }

  /** Remembers what the program was sent, for the release that has to follow. */
  private recordPress(event: KeyboardEvent, input: TerminalKeyInput, afterSilence: boolean): void {
    // What is reported while composing needs its release too. A remap can change the key.
    if (!input.composing || modifierAndLockCodes.has(input.code)) {
      this.composingKeyPresses.delete(event.code)
      this.forwardedKeyPresses.set(event.code, { event, input, afterSilence, sent: false })
      return
    }
    if (!event.repeat) this.composingKeyPresses.set(event.code, event.isComposing)
  }

  /** A press that sent nothing owes no release, even if the program starts asking for them. */
  private settlePress(event: KeyboardEvent, bytes: TerminalInputResult): void {
    const held = this.forwardedKeyPresses.get(event.code)
    if (held?.event !== event) return
    if (bytes.length === 0) this.forwardedKeyPresses.delete(event.code)
    else held.sent = true
  }

  /** Adds a release the browser did not report, unless the press may have sent nothing. */
  private releaseHeld(held: HeldPress, event: KeyboardEvent): void {
    if (!held.sent || !this.forwardedKeyPresses.delete(event.code)) return
    this.sendRelease(this.heldRelease(held.input, event))
  }

  /** Releases belong to presses this input owner forwarded. */
  private releaseKey(event: KeyboardEvent): void {
    if (!this.forwardedKeyPresses.has(event.code) || !this.beforeUserInput()) return
    const held = this.forwardedKeyPresses.get(event.code)
    if (!held) return
    this.forwardedKeyPresses.delete(event.code)
    if (!owesRelease(held)) return
    const typed = this.typedOnRelease(held.input, event)
    const release = this.heldRelease(held.input, event, typed)
    if (this.options.encoding) {
      event.preventDefault()
      this.sendRelease(release)
      return
    }
    try {
      if (this.publishKey(event, release).length > 0) event.preventDefault()
    } catch (cause) {
      this.options.onError(cause, 'key')
    }
  }

  /** Shift can change what a key types while it is down. Ghostty on Linux reports that on release. */
  private typedOnRelease(press: TerminalKeyInput, event: KeyboardEvent): string {
    if (press.text.length === 0) return press.text
    if (event.key === press.text && !event.altKey) return press.text
    // The text is part of which key a keypad key is, and a remap makes it another key's.
    if (event.code.startsWith('Numpad') || terminalKeyCode(event) !== press.code) return press.text
    const optionActsAsMeta =
      this.platform === 'mac' && event.altKey && this.options.hooks?.macOptionIsMeta?.() === true
    const optionText = optionActsAsMeta ? textWithoutOption(event) : undefined
    return optionText ?? (browserKeyText(event, false) || press.text)
  }

  /** A key goes up as what it went down as. By then its event can name another key or none. */
  private heldRelease(
    press: TerminalKeyInput,
    latest: KeyboardEvent,
    text = press.text,
  ): TerminalKeyInput {
    const active = activeModifiers(latest, this.pressedModifierCodes)
    const altGraphText =
      this.platform === 'windows' && press.text.length > 0 && latest.getModifierState('AltGraph')
    const modifiers = altGraphText ? withoutAltGraph(active) : active
    return { ...press, action: 'release', composing: false, modifiers, text }
  }

  private publishKey(event: KeyboardEvent, input: TerminalKeyInput) {
    this.publishing++
    try {
      return this.options.session!.key(input, { onEncoded: (data) => this.notifyKey(event, data) })
    } finally {
      this.publishing--
      if (!this.publishing && this.pendingReleases.length) this.finishReleases()
    }
  }

  private finishReleases(): void {
    const pending = this.pendingReleases.splice(0)
    for (const input of pending) {
      // An admitted press belongs to the execution even after its field retires.
      if (!this.canFinishPress()) break
      this.sendRelease(input)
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

  private notifyKey(event: KeyboardEvent, bytes: TerminalInputResult): void {
    if (event.type !== 'keydown') return
    try {
      // The constructor copies without consulting Symbol.species on session-supplied bytes.
      this.options.hooks?.onKey?.(event, new Uint8Array(bytes))
    } catch (cause) {
      this.options.onError(cause, 'onKey')
    }
  }

  releaseText(): void {
    this.text.release()
  }

  /** Clear the outgoing edit before its claim can synchronously start another one. */
  interrupt(): void {
    const outgoing = this.composition
    const releases = this.forwardedKeyPresses.size ? this.heldKeyReleases() : undefined
    this.resetTransientState()
    if (outgoing.phase !== CompositionPhase.idle)
      this.composition = { phase: CompositionPhase.interrupted }
    if (releases)
      for (const release of releases) {
        if (!this.canFinishPress()) return
        if (this.publishing) this.pendingReleases.push(release)
        else this.sendRelease(release)
      }
    if (!this.disposed && outgoing.phase === CompositionPhase.awaiting)
      this.invokeSession(TerminalInputType.composition, outgoing.value)
  }

  private canFinishPress(): boolean {
    return !this.disposed || this.options.executionLive?.() === true
  }

  /** Releases held keys before their modifiers, as Ghostty does when it loses focus. */
  private heldKeyReleases(): TerminalKeyInput[] {
    const keys: TerminalKeyInput[] = []
    const modifiers: TerminalKeyInput[] = []
    const heldCodes = new Set(this.pressedModifierCodes)
    const released = new Set<ModifierName>()
    for (const [code, held] of this.forwardedKeyPresses) {
      if (!owesRelease(held)) continue
      const { event, input } = held
      // A focus change inside the press's own handling forgets the latest event.
      const release = this.heldRelease(input, this.latestKeyEvent ?? event)
      const definition = modifierDefinition(code)
      if (!definition) {
        keys.push(release)
        continue
      }
      heldCodes.delete(code)
      if (!heldCodes.has(definition.left) && !heldCodes.has(definition.right))
        released.add(definition.name)
      modifiers.push({ ...release, modifiers: withoutModifiers(release.modifiers, released) })
    }
    return keys.concat(modifiers)
  }

  private sendRelease(release: TerminalKeyInput): void {
    try {
      if (this.options.encoding) {
        void this.options.encoding.key(release).catch((cause) => this.options.onError(cause, 'key'))
        return
      }
      this.options.session!.key(release)
    } catch (cause) {
      this.options.onError(cause, 'key')
    }
  }

  resume(): void {
    if (this.composition.phase === CompositionPhase.interrupted)
      this.composition = { phase: CompositionPhase.cancelled }
  }

  resetTransientState(): void {
    this.encodingGeneration += 1
    this.claimedSoftInput = false
    this.pendingDelete = PendingDelete.none
    this.keyEchoes = false
    if (
      this.composition.phase !== CompositionPhase.idle &&
      this.composition.phase !== CompositionPhase.interrupted
    )
      this.composition = { phase: CompositionPhase.cancelled }
    this.setCompositionValue('')
    this.composingKeyPresses.clear()
    this.deferredMacCommandPresses.clear()
    this.forwardedMacCommandPresses.clear()
    this.pressedModifierCodes.clear()
    this.latestKeyEvent = undefined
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
    this.setFocused(false)
  }

  private readonly handleWindowFocus = (): void => {
    if (this.disposed || !this.textareaOwnsFocus()) return
    this.setFocused(true)
  }

  private readonly handleWindowBlur = (): void => {
    if (this.disposed || !this.textareaOwnsFocus()) return
    this.setFocused(false)
  }

  private get visible(): boolean {
    return this.options.textarea.ownerDocument.visibilityState !== 'hidden'
  }

  private readonly handleVisibilityChange = (): void => {
    if (this.disposed) return
    if (!this.visible) this.options.input?.interrupt()
    else if (this.focused) this.options.input?.resume()
    if (!this.disposed) this.options.onDocumentVisible?.(this.visible)
  }

  private setFocused(focused: boolean): void {
    if (focused === this.focused) return
    // A composition claim can focus the field again before we report focus loss.
    this.focused = focused
    if (!focused) this.options.input?.interrupt()
    else if (this.visible) this.options.input?.resume()
    if (this.disposed || this.focused !== focused) return
    try {
      this.options.session.setFocused(focused)
      if (!this.disposed && this.focused === focused) this.options.onFocused?.(focused)
    } catch (cause) {
      this.options.onError(cause, 'focus')
    }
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
