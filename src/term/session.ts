import { captureDisplayedRows } from '../core/frame-observers.js'
import type { DisplayedFrameSource } from '../render/shared/displayed-frame.js'
import type { BidiSelectionGesture } from '../bidi/selection.js'
import {
  ClipboardLocation,
  ClipboardWriteResult,
  ColorScheme,
  KeyAction,
  KeyModifier,
  MouseAction,
  MouseButton,
  TerminalMode,
  TerminalScreen,
} from '../core/abi.js'
import {
  createGhosttyError,
  reentrantSnapshotError,
  SerializeStateDeferredError,
} from '../core/error.js'
import {
  GhosttyKeyEncoder,
  GhosttyMouseEncoder,
  encodeFocus,
  encodePaste,
  isPasteSafe,
} from '../core/input.js'
import type { MouseEncoderState, NormalizedKeyEvent, NormalizedMouseEvent } from '../core/input.js'
import { measurePrintingText, printingText } from '../core/measurement.js'
import type { GhosttyRenderState } from '../core/render-state.js'
import { GhosttyRuntime } from '../core/runtime.js'
import {
  GhosttySelectionGesture,
  type SelectionCoordinates,
  type SelectionGestureRelease,
  type SelectionGestureUpdate,
  type SelectionPoint,
} from '../core/selection.js'
import type { GhosttyTerminal } from '../core/terminal.js'
import type {
  CustomOscObservation,
  ClipboardWrite,
  ReadLinesOptions,
  TerminalEffects,
  TerminalGeometry,
  TerminalTextMeasurement,
  TerminalLine,
  TerminalLogicalLine,
  TerminalOptions,
  TerminalScrollbar,
  TerminalSelectionFormatOptions,
  TerminalWorkingDirectory,
} from '../core/types.js'
import type { RenderStateSource } from '../render/shared/types.js'
import { EventEmitter } from './events.js'
import {
  appearancesEqual,
  createAppearance,
  cursorsEqual,
  defaultGrid,
  freezeAppearance,
  gridsEqual,
  mergeAppearance,
  nativeGrid,
  normalizeColorScheme,
  normalizeGrid,
  sessionGrid,
  themesEqual,
  withScrollbackLimit,
} from './session-appearance.js'
import { physicalKeyFromInput } from './key-codes.js'
import {
  captureNativeLinkSnapshot,
  captureNativeLinkDiscovery,
  type LinkProjection,
  type NativeLinkRequest,
  type NativeLinkDiscoveryRequest,
} from './link-snapshot.js'
import {
  LinkResolver,
  type LinkDiscoveryCell,
  type LinkDiscoveryHit,
  type LinkProvider,
  type LinkProviderRegistration,
  type LinkRange,
  type LinkLineSnapshot,
  type LinkResolution,
  type LinkResolverError,
  type LinkResolverOptions,
  type ProjectedLogicalLinkLine,
} from './links.js'
import type {
  TerminalCustomOscSubscription,
  TerminalAppearance,
  TerminalAppearanceOptions,
  TerminalClipboardLocation,
  TerminalClipboardWrite,
  TerminalClipboardWritePolicy,
  TerminalClipboardWriteResult,
  TerminalCursorSettings,
  TerminalCursorSnapshot,
  TerminalDataEvent,
  TerminalErrorEvent,
  TerminalFontSettings,
  TerminalGrid,
  TerminalInputData,
  TerminalInputResult,
  TerminalKeyAction,
  TerminalKeyInput,
  TerminalLinkRequest,
  TerminalMouseInput,
  TerminalMutationResult,
  TerminalModifierSide,
  TerminalModifiers,
  TerminalMouseAction,
  TerminalMouseButton,
  TerminalScrollEvent,
  TerminalSelectionDragInput,
  TerminalSelectionPressInput,
  TerminalSelectionReleaseInput,
  TerminalSessionEventMap,
  TerminalSessionEventType,
  TerminalSessionListener,
  TerminalSessionOptions,
  TerminalSessionRuntime,
  TerminalSessionSubscription,
  TerminalTheme,
} from './types.js'
import { TerminalColorScheme } from './types.js'

const encoder = new TextEncoder()
// One native write retains at most 2 MiB of custom OSC payloads before publication.
const customOscObservationLimit = 1024
const pendingClearLimitBytes = 64 * 1024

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

function unshiftedCodepoint(code: string): number {
  return unshiftedCodepointByCode[code] ?? 0
}

export function normalizeTerminalKeyInput(input: TerminalKeyInput): NormalizedKeyEvent {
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
    unshiftedCodepoint: unshiftedCodepoint(input.code),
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

const EffectType = {
  customOSC: 'customOSC',
  data: 'data',
  error: 'error',
  bell: 'bell',
  title: 'title',
} as const

type PendingEffect =
  | { readonly observation: CustomOscObservation; readonly type: typeof EffectType.customOSC }
  | { readonly bytes: Uint8Array; readonly type: typeof EffectType.data }
  | { readonly cause: unknown; readonly operation: string; readonly type: typeof EffectType.error }
  | { readonly type: typeof EffectType.bell }
  | { readonly type: typeof EffectType.title }

type ReadyEffect =
  | Exclude<PendingEffect, { readonly type: typeof EffectType.title }>
  | { readonly title: string; readonly type: typeof EffectType.title }

interface EffectState {
  readonly effects: TerminalEffects
  readonly pending: PendingEffect[]
  clipboardWrite?: TerminalClipboardWritePolicy
  vtWriteActive: boolean
}

interface RuntimeLease {
  readonly owned: boolean
  readonly runtime: GhosttyRuntime
}

interface NativeResources {
  readonly key: GhosttyKeyEncoder
  readonly mouse: GhosttyMouseEncoder
  readonly renderState: GhosttyRenderState
  readonly bidiSelection?: BidiSelectionGesture
  readonly selection: GhosttySelectionGesture
  readonly terminal: GhosttyTerminal
}

interface Osc8RangeCache {
  readonly cellCount: number
  readonly range: LinkRange
  readonly row: number
  readonly uri: string
}

interface PartialResources {
  key?: GhosttyKeyEncoder
  links?: LinkResolver<unknown>
  mouse?: GhosttyMouseEncoder
  renderState?: GhosttyRenderState
  runtime?: GhosttyRuntime
  selection?: GhosttySelectionGesture
  terminal?: GhosttyTerminal
}

type SessionEmitters = {
  -readonly [TType in TerminalSessionEventType]: EventEmitter<TerminalSessionEventMap[TType]>
}

function nativeColorScheme(value: TerminalColorScheme): ColorScheme {
  return value === TerminalColorScheme.dark ? ColorScheme.Dark : ColorScheme.Light
}

function publicClipboardLocation(value: ClipboardLocation): TerminalClipboardLocation {
  if (value === ClipboardLocation.Standard) return 'standard'
  if (value === ClipboardLocation.Selection) return 'selection'
  if (value === ClipboardLocation.Primary) return 'primary'
  throw new TypeError(`Unknown clipboard location: ${value}`)
}

function nativeClipboardResult(value: TerminalClipboardWriteResult): ClipboardWriteResult {
  if (value === 'success') return ClipboardWriteResult.Success
  if (value === 'denied') return ClipboardWriteResult.Denied
  if (value === 'unsupported') return ClipboardWriteResult.Unsupported
  if (value === 'busy') return ClipboardWriteResult.Busy
  if (value === 'invalid-data') return ClipboardWriteResult.InvalidData
  if (value === 'io-error') return ClipboardWriteResult.IoError
  throw new TypeError(`Unknown clipboard write result: ${String(value)}`)
}

function copyClipboardWrite(write: ClipboardWrite): TerminalClipboardWrite {
  const contents = write.contents.map((content) =>
    Object.freeze({ data: Uint8Array.from(content.data), mime: content.mime.slice() }),
  )
  return Object.freeze({
    contents: Object.freeze(contents),
    location: publicClipboardLocation(write.location),
  })
}

function handleClipboardWrite(state: EffectState, write: ClipboardWrite): ClipboardWriteResult {
  const policy = state.clipboardWrite
  if (!policy) return ClipboardWriteResult.Denied
  try {
    return nativeClipboardResult(policy(copyClipboardWrite(write)))
  } catch (cause) {
    state.pending.push({ cause, operation: 'clipboardWrite', type: EffectType.error })
    return ClipboardWriteResult.IoError
  }
}

function createEffectState(
  colorScheme: TerminalColorScheme,
  clipboardWrite?: TerminalClipboardWritePolicy,
): EffectState {
  const state = {
    clipboardWrite,
    effects: {} as TerminalEffects,
    pending: [] as PendingEffect[],
    vtWriteActive: false,
  }
  state.effects.bell = () => state.pending.push({ type: EffectType.bell })
  state.effects.clipboardWrite = (write) => handleClipboardWrite(state, write)
  state.effects.colorScheme = nativeColorScheme(colorScheme)
  state.effects.titleChanged = () => state.pending.push({ type: EffectType.title })
  state.effects.writePty = (bytes) => {
    state.pending.push({ bytes: Uint8Array.from(bytes), type: EffectType.data })
  }
  return state
}

function createEventSink(
  errors: EventEmitter<TerminalErrorEvent>,
  operation: string,
): (cause: unknown) => void {
  return (cause) => errors.emit({ cause, operation })
}

function createEmitters(): SessionEmitters {
  const error = new EventEmitter<TerminalErrorEvent>()
  return {
    appearance: new EventEmitter(createEventSink(error, 'event.appearance')),
    bell: new EventEmitter(createEventSink(error, 'event.bell')),
    customOSC: new EventEmitter(createEventSink(error, 'event.customOSC')),
    data: new EventEmitter(createEventSink(error, 'event.data')),
    error,
    renderRequest: new EventEmitter(createEventSink(error, 'event.renderRequest')),
    resize: new EventEmitter(createEventSink(error, 'event.resize')),
    scroll: new EventEmitter(createEventSink(error, 'event.scroll')),
    selection: new EventEmitter(createEventSink(error, 'event.selection')),
    title: new EventEmitter(createEventSink(error, 'event.title')),
  }
}

function disposeEmitters(emitters: SessionEmitters): void {
  emitters.appearance.dispose()
  emitters.bell.dispose()
  emitters.customOSC.dispose()
  emitters.data.dispose()
  emitters.renderRequest.dispose()
  emitters.resize.dispose()
  emitters.scroll.dispose()
  emitters.selection.dispose()
  emitters.title.dispose()
  emitters.error.dispose()
}

async function acquireRuntime(source?: TerminalSessionRuntime): Promise<RuntimeLease> {
  if (source?.kind === 'borrowed') {
    source.runtime.ensureActive()
    return { owned: false, runtime: source.runtime }
  }
  if (!source || source.kind === 'owned') {
    return { owned: true, runtime: await GhosttyRuntime.create(source?.options) }
  }
  throw new TypeError(
    `Unknown terminal runtime source: ${String((source as { kind?: unknown }).kind)}`,
  )
}

function ignoreDisposal(dispose: (() => void) | undefined): void {
  if (!dispose) return
  try {
    dispose()
  } catch {
    return
  }
}

function disposePartial(resources: PartialResources, ownedRuntime: boolean): void {
  ignoreDisposal(resources.links ? () => resources.links?.dispose() : undefined)
  ignoreDisposal(resources.selection ? () => resources.selection?.dispose() : undefined)
  ignoreDisposal(resources.mouse ? () => resources.mouse?.dispose() : undefined)
  ignoreDisposal(resources.key ? () => resources.key?.dispose() : undefined)
  ignoreDisposal(resources.renderState ? () => resources.renderState?.dispose() : undefined)
  ignoreDisposal(resources.terminal ? () => resources.terminal?.dispose() : undefined)
  if (ownedRuntime)
    ignoreDisposal(resources.runtime ? () => resources.runtime?.dispose() : undefined)
}

function applyTheme(terminal: GhosttyTerminal, theme: TerminalTheme): void {
  terminal.setDefaultForegroundColor(theme.foreground)
  terminal.setDefaultBackgroundColor(theme.background)
  terminal.setDefaultCursorColor(theme.cursor)
  terminal.setDefaultPalette(theme.palette)
}

type CreationOptions = Pick<TerminalSessionOptions, 'appearance' | 'serializable' | 'state'>

// A restored session keeps the snapshot's grid unless the caller names one.
function nativeTerminalOptions(
  options: CreationOptions,
  effects: TerminalEffects,
): TerminalOptions {
  const requested = options.appearance?.grid
  const size = nativeGrid(normalizeGrid(defaultGrid, requested))
  const serializable = options.serializable
  if (!options.state) return { ...size, effects, serializable }
  return {
    cellHeight: requested?.cellHeight === undefined ? undefined : size.cellHeight,
    cellWidth: requested?.cellWidth === undefined ? undefined : size.cellWidth,
    columns: requested?.columns,
    effects,
    rows: requested?.rows,
    serializable,
    state: options.state,
  }
}

// A restored terminal already holds its colors, cursor defaults and scrollback budgets.
function applyInitialAppearance(
  terminal: GhosttyTerminal,
  appearance: TerminalAppearance,
  options: CreationOptions,
): void {
  const requested = options.appearance ?? {}
  const restored = options.state !== undefined
  if (!restored || requested.theme) applyTheme(terminal, appearance.theme)
  if (!restored || requested.cursor) {
    terminal.setDefaultCursorStyle(appearance.cursor.style)
    terminal.setDefaultCursorBlink(appearance.cursor.blink)
  }
  if (!restored || requested.scrollbackLimit !== undefined)
    terminal.setScrollbackLimit(appearance.scrollbackLimit)
  if (!restored || requested.scrollbackByteLimit !== undefined)
    terminal.setScrollbackByteLimit(appearance.scrollbackByteLimit)
}

function readScrollSnapshot(terminal: GhosttyTerminal): TerminalScrollEvent {
  return Object.freeze({
    scrollbackLength: terminal.scrollbackLength,
    scrollbar: Object.freeze({ ...terminal.scrollbar }),
    viewportActive: terminal.viewportActive,
  })
}

function scrollSnapshotsEqual(first: TerminalScrollEvent, second: TerminalScrollEvent): boolean {
  return (
    first.scrollbackLength === second.scrollbackLength &&
    first.viewportActive === second.viewportActive &&
    first.scrollbar.length === second.scrollbar.length &&
    first.scrollbar.offset === second.scrollbar.offset &&
    first.scrollbar.total === second.scrollbar.total
  )
}

interface ObservedSelection {
  readonly coordinates: SelectionCoordinates | undefined
  readonly text: string | undefined
}

interface ObservedOutputSelection extends ObservedSelection {
  readonly activeRange: SelectionCoordinates | undefined
}

function selectionCoordinatesEqual(
  first: SelectionCoordinates | undefined,
  second: SelectionCoordinates | undefined,
): boolean {
  if (first === second) return true
  if (!first || !second) return false
  return (
    first.rectangle === second.rectangle &&
    first.start.x === second.start.x &&
    first.start.y === second.start.y &&
    first.end.x === second.end.x &&
    first.end.y === second.end.y
  )
}

function selectionsEqual(first: ObservedSelection, second: ObservedSelection): boolean {
  return (
    first.text === second.text && selectionCoordinatesEqual(first.coordinates, second.coordinates)
  )
}

function activeSelectionRange(
  coordinates: SelectionCoordinates,
  scrollbackLength: number,
): SelectionCoordinates | undefined {
  if (coordinates.end.y < scrollbackLength) return undefined
  if (coordinates.start.y >= scrollbackLength) return coordinates
  return {
    ...coordinates,
    start: { x: coordinates.rectangle ? coordinates.start.x : 0, y: scrollbackLength },
  }
}

function copyInput(data: TerminalInputData): Uint8Array {
  if (typeof data === 'string') return encoder.encode(data)
  return Uint8Array.from(data)
}

function appendLineEnding(data: TerminalInputData): TerminalInputData {
  if (typeof data === 'string') return `${data}\r\n`
  const result = new Uint8Array(data.length + 2)
  result.set(data)
  result.set([0x0d, 0x0a], data.length)
  return result
}

function coalesceTitleEffects(effects: readonly PendingEffect[]): readonly PendingEffect[] {
  let lastTitle = -1
  for (let index = 0; index < effects.length; index += 1) {
    if (effects[index]!.type === EffectType.title) lastTitle = index
  }
  if (lastTitle < 0) return effects
  return effects.filter((effect, index) => effect.type !== EffectType.title || index === lastTitle)
}

function reportLinkError<TEvent>(
  emitters: SessionEmitters,
  configured: LinkResolverOptions<TEvent>['onError'],
  error: LinkResolverError,
): void {
  emitters.error.emit({ cause: error.cause, operation: `link.${error.operation}` })
  if (!configured) return
  try {
    const result = configured(error)
    void Promise.resolve(result).catch((cause: unknown) => {
      emitters.error.emit({ cause, operation: 'link.onError' })
    })
  } catch (cause) {
    emitters.error.emit({ cause, operation: 'link.onError' })
  }
}

function createLinkResolver<TEvent>(
  options: LinkResolverOptions<TEvent> | undefined,
  emitters: SessionEmitters,
): LinkResolver<TEvent> {
  return new LinkResolver({
    activateUri: options?.activateUri,
    onError: (error) => reportLinkError(emitters, options?.onError, error),
  })
}

export interface TerminalSessionSendInputOptions {
  readonly preserveSelection?: boolean
}

export interface TerminalSessionPasteOptions {
  readonly bracketed?: boolean
}

export interface TerminalSessionKeyOptions {
  readonly onEncoded?: (data: Uint8Array) => void
}

export class TerminalSession<TEvent = unknown> {
  private activeOperations = 0
  // Output bytes a waiting clear may still see; serializing state must refuse while set.
  private pendingClearBytes?: number
  private customOscGeneration = 0
  private customOscRemaining = customOscObservationLimit
  private customOscDropped = 0
  private readonly customOscSubscriptions = new Map<number, number>()
  private appearanceValue: TerminalAppearance
  private disposalRequested = false
  private disposed = false
  private readonly effectState: EffectState
  private readonly emitters: SessionEmitters
  private focusedValue = false
  private readonly keyEncoder: GhosttyKeyEncoder
  private readonly links: LinkResolver<TEvent>
  private logicalLineCache?: TerminalLogicalLine
  private readonly mouseEncoder: GhosttyMouseEncoder
  private readonly nativeRenderState: GhosttyRenderState
  private osc8RangeCache?: Osc8RangeCache
  private readonly ownsRuntime: boolean
  private revisionValue = 0
  private readonly runtimeValue: GhosttyRuntime
  private readonly bidiSelection?: BidiSelectionGesture
  private readonly selection: GhosttySelectionGesture
  private scrollValue: TerminalScrollEvent
  private readonly terminal: GhosttyTerminal

  private constructor(
    lease: RuntimeLease,
    resources: NativeResources,
    appearance: TerminalAppearance,
    effectState: EffectState,
    emitters: SessionEmitters,
    links: LinkResolver<TEvent>,
  ) {
    this.runtimeValue = lease.runtime
    this.ownsRuntime = lease.owned
    this.terminal = resources.terminal
    this.nativeRenderState = resources.renderState
    this.keyEncoder = resources.key
    this.mouseEncoder = resources.mouse
    this.bidiSelection = resources.bidiSelection
    this.selection = resources.selection
    this.appearanceValue = appearance
    this.effectState = effectState
    this.emitters = emitters
    this.links = links
    this.scrollValue = readScrollSnapshot(resources.terminal)
  }

  static async create<TEvent = unknown>(
    options: TerminalSessionOptions<TEvent> = {},
  ): Promise<TerminalSession<TEvent>> {
    const emitters = createEmitters()
    const partial: PartialResources = {}
    let ownedRuntime = false
    try {
      const lease = await acquireRuntime(options.runtime)
      partial.runtime = lease.runtime
      ownedRuntime = lease.owned
      const colorScheme = normalizeColorScheme(
        options.appearance?.colorScheme ?? TerminalColorScheme.dark,
      )
      const effectState = createEffectState(colorScheme, options.clipboardWrite)
      const terminal = lease.runtime.createTerminal(
        nativeTerminalOptions(options, effectState.effects),
      )
      partial.terminal = terminal
      const grid = sessionGrid(terminal, options.appearance?.grid)
      const appearance = createAppearance(terminal, grid, options.appearance)
      applyInitialAppearance(terminal, appearance, options)
      const renderState = lease.runtime.createRenderState(terminal)
      partial.renderState = renderState
      const key = new GhosttyKeyEncoder(terminal)
      partial.key = key
      const mouse = new GhosttyMouseEncoder(terminal)
      partial.mouse = mouse
      const bidiModule = options.bidi ? await import('../bidi/selection.js') : undefined
      const bidiSelection = bidiModule
        ? new bidiModule.BidiSelectionGesture(terminal, renderState)
        : undefined
      const selection = bidiSelection ?? new GhosttySelectionGesture(terminal)
      partial.selection = selection
      const links = createLinkResolver(options.links, emitters)
      partial.links = links as LinkResolver<unknown>
      effectState.pending.length = 0
      return new TerminalSession(
        lease,
        { key, mouse, renderState, selection, bidiSelection, terminal },
        appearance,
        effectState,
        emitters,
        links,
      )
    } catch (cause) {
      disposePartial(partial, ownedRuntime)
      disposeEmitters(emitters)
      throw cause
    }
  }

  get appearance(): TerminalAppearance {
    this.ensureActive()
    return this.appearanceValue
  }

  get runtime(): GhosttyRuntime {
    this.ensureActive()
    return this.runtimeValue
  }

  get cursor(): TerminalCursorSnapshot {
    this.ensureActive()
    return Object.freeze({ ...this.terminal.cursor })
  }

  get focused(): boolean {
    this.ensureActive()
    return this.focusedValue
  }

  get focusReportingEnabled(): boolean {
    this.ensureActive()
    return this.terminal.isModeEnabled(TerminalMode.FocusEvent)
  }

  get grid(): TerminalGrid {
    this.ensureActive()
    return this.appearanceValue.grid
  }

  get alternateScreen(): boolean {
    this.ensureActive()
    return this.terminal.activeScreen === TerminalScreen.Alternate
  }

  get mouseTracking(): boolean {
    this.ensureActive()
    return this.terminal.mouseTracking
  }

  get renderState(): RenderStateSource {
    this.ensureActive()
    if (!this.bidiSelection) return this.nativeRenderState
    const source = this.nativeRenderState
    const selection = this.bidiSelection
    const wrapped: RenderStateSource & DisplayedFrameSource = {
      get snapshotVersion() {
        return source.snapshotVersion
      },
      get hasSnapshot() {
        return source.hasSnapshot
      },
      get renderHeld() {
        return source.renderHeld
      },
      subscribeRenderRequest: source.subscribeRenderRequest.bind(source),
      createFrameBuilder: source.createFrameBuilder.bind(source),
      acknowledge: source.acknowledge.bind(source),
      readCursor: source.readCursor.bind(source),
      [captureDisplayedRows]: () => selection.captureDisplayedRows(),
      readRows: (options) => selection.selectedRows(source.readRows(options)),
      readTextRows: source.readTextRows.bind(source),
      update: source.update.bind(source),
    }
    return wrapped
  }

  get bidi(): boolean {
    return this.bidiSelection !== undefined
  }

  get revision(): number {
    this.ensureActive()
    return this.revisionValue
  }

  get scrollbackLength(): number {
    this.ensureActive()
    return this.scrollValue.scrollbackLength
  }

  get scrollbar(): Readonly<TerminalScrollbar> {
    this.ensureActive()
    return this.scrollValue.scrollbar
  }

  lineCount(): number {
    this.ensureActive()
    return this.terminal.lineCount()
  }

  /**
   * Complete terminal state for `TerminalSession.create({ state })`; see
   * `GhosttyTerminal.serializeState`. Also defers with reason `'pending-clear'` while a clear waits
   * for an escape sequence to end, so a snapshot never misses that clear.
   */
  serializeState(): Uint8Array {
    // The core's busy state owns reentrancy; check it before the session's generic write guard.
    if (this.terminal.busy) throw reentrantSnapshotError()
    this.ensureActive()
    if (this.pendingClearBytes !== undefined) {
      throw new SerializeStateDeferredError(
        'pending-clear',
        'A clear is waiting for an unfinished escape sequence; retry after the next write',
      )
    }
    return this.terminal.serializeState()
  }

  readLines(start: number, end: number, options: ReadLinesOptions = {}): readonly TerminalLine[] {
    this.ensureActive()
    return this.terminal.readLines(start, end, options)
  }

  readLogicalLine(row: number): TerminalLogicalLine | undefined {
    this.ensureActive()
    const cached = this.logicalLineCache
    if (cached && row >= cached.firstRow && row <= cached.lastRow && Number.isInteger(row))
      return cached
    return (this.logicalLineCache = this.terminal.readLogicalLine(row))
  }

  getWorkingDirectory(): TerminalWorkingDirectory | undefined {
    this.ensureActive()
    return this.terminal.workingDirectory
  }

  geometry(): TerminalGeometry {
    this.ensureActive()
    const size = this.terminal.size
    return Object.freeze({
      ...size,
      cellWidth: this.appearanceValue.grid.cellWidth,
      cellHeight: this.appearanceValue.grid.cellHeight,
      revision: this.revisionValue,
      cursor: Object.freeze(this.terminal.cursor),
      scrollbar: Object.freeze(this.terminal.scrollbar),
      graphemeClustering: this.terminal.isModeEnabled(TerminalMode.GraphemeClustering),
      autowrap: this.terminal.isModeEnabled(TerminalMode.Autowrap),
    })
  }

  measure(text: string): number {
    return this.measureTexts([text]).texts[0]!.cells
  }

  /** Plain printing text only; VT controls go through writeAndReadGeometry. */
  measureTexts(texts: readonly string[]): TerminalTextMeasurement {
    this.ensureActive()
    const prepared = texts.map(printingText)
    return this.runOperation(() => {
      const geometry = this.geometry()
      const measured = prepared.map((text) =>
        measurePrintingText(this.runtimeValue, text, geometry.graphemeClustering),
      )
      return Object.freeze({ geometry, texts: Object.freeze(measured) })
    })
  }

  writeAndReadGeometry(data: TerminalInputData): TerminalGeometry {
    return this.runOperation(() => {
      const selectionBefore = this.readObservedOutputSelection()
      const clearMovedContent = this.writeOutput(data)
      this.mouseEncoder.syncFromTerminal()
      this.invalidateLinks()
      this.revisionValue += 1
      // Effects can reenter the owner; capture this write before publishing any of them.
      const scroll = this.commitScrollChange(clearMovedContent)
      const selectionChanged = this.outputSelectionChanged(selectionBefore)
      const geometry = this.geometry()
      this.flushEffects()
      if (selectionChanged) this.emitSelection()
      if (scroll) this.emitState(this.emitters.scroll, () => this.scrollValue)
      this.emitRenderRequest()
      return geometry
    })
  }

  get viewportActive(): boolean {
    this.ensureActive()
    return this.scrollValue.viewportActive
  }

  on<TType extends TerminalSessionEventType>(
    type: TType,
    listener: TerminalSessionListener<TType>,
  ): TerminalSessionSubscription {
    this.ensureActive()
    const emitter = this.emitters[type] as EventEmitter<TerminalSessionEventMap[TType]>
    return emitter.subscribe(listener)
  }

  subscribeCustomOsc(number: number): TerminalCustomOscSubscription {
    this.ensureActive()
    const generation = this.customOscGeneration + 1
    const unsubscribe = this.terminal.subscribeCustomOsc(
      number,
      generation,
      (observation) => this.effectState.pending.push({ observation, type: EffectType.customOSC }),
      () => this.reserveCustomOscObservation(),
    )
    this.customOscGeneration = generation
    this.customOscSubscriptions.set(number, generation)
    return {
      generation,
      dispose: () => {
        if (this.customOscSubscriptions.get(number) !== generation) return
        this.customOscSubscriptions.delete(number)
        unsubscribe()
      },
    }
  }

  write(data: TerminalInputData): TerminalMutationResult {
    return this.runOperation(() => this.writeNow(data))
  }

  writeln(data: TerminalInputData): TerminalMutationResult {
    return this.write(appendLineEnding(data))
  }

  sendInput(
    data: TerminalInputData,
    options: TerminalSessionSendInputOptions = {},
  ): TerminalInputResult {
    return this.runOperation(() =>
      this.publishUserInput(copyInput(data), options.preserveSelection !== true),
    )
  }

  key(input: TerminalKeyInput, options: TerminalSessionKeyOptions = {}): TerminalInputResult {
    return this.runOperation(() => {
      const event = normalizeTerminalKeyInput(input)
      const bytes = this.keyEncoder.encode(event)
      if (bytes.length > 0) options.onEncoded?.(Uint8Array.from(bytes))
      return this.publishUserInput(bytes, true)
    })
  }

  mouse(input: TerminalMouseInput): TerminalInputResult {
    return this.runOperation(() => {
      if (this.bidiSelection !== undefined) input = this.bidiMouse(input)
      const normalized = normalizeTerminalMouseInput(input)
      return this.publishInput(this.mouseEncoder.encode(normalized.event, normalized.state), false)
    })
  }

  private bidiMouse(input: TerminalMouseInput): TerminalMouseInput {
    if (!this.bidiSelection) return input
    const { geometry } = input.state
    const x = Math.max(
      0,
      Math.min(
        this.grid.columns - 1,
        Math.floor((input.event.x - geometry.paddingLeft) / geometry.cellWidth),
      ),
    )
    const y = Math.max(
      0,
      Math.min(
        this.grid.rows - 1,
        Math.floor((input.event.y - geometry.paddingTop) / geometry.cellHeight),
      ),
    )
    const logical = this.bidiSelection.logical({ x, y })
    return {
      ...input,
      event: { ...input.event, x: input.event.x + (logical.x - x) * geometry.cellWidth },
    }
  }

  resetMouseTracking(): void {
    this.runOperation(() => this.mouseEncoder.reset())
  }

  paste(data: TerminalInputData, options: TerminalSessionPasteOptions = {}): TerminalInputResult {
    return this.runOperation(() =>
      this.publishUserInput(
        encodePaste(this.terminal, data, { bracketed: options.bracketed }),
        true,
      ),
    )
  }

  isPasteSafe(data: TerminalInputData): boolean {
    this.ensureActive()
    return isPasteSafe(this.runtimeValue, data)
  }

  setFocused(focused: boolean): TerminalInputResult {
    return this.runOperation(() => this.setFocusedNow(focused))
  }

  reportFocus(): TerminalInputResult {
    return this.runOperation(() =>
      this.publishInput(encodeFocus(this.terminal, this.focusedValue), false, 'reply'),
    )
  }

  /**
   * Clears the active screen, its scrollback and the selection and homes the cursor; modes, title
   * and colors stay. An unfinished UTF-8 character completes after the clear. An unfinished escape
   * sequence makes the clear wait for the byte that ends it, for at most 64 KiB of output; past
   * that, the clear is cancelled with an `error` event and the stream is left untouched.
   */
  clear(): TerminalMutationResult {
    return this.runOperation(() => {
      const cleared = this.clearNow()
      if (cleared) return cleared
      this.pendingClearBytes ??= pendingClearLimitBytes
      return this.mutationResult()
    })
  }

  reset(): TerminalMutationResult {
    return this.runOperation(() => this.resetNow())
  }

  setAppearance(options: TerminalAppearanceOptions): TerminalMutationResult {
    return this.runOperation(() =>
      this.commitAppearance(mergeAppearance(this.appearanceValue, options)),
    )
  }

  resize(grid: Partial<TerminalGrid>): TerminalMutationResult {
    return this.runOperation(() => {
      const nextGrid = normalizeGrid(this.appearanceValue.grid, grid)
      return this.commitAppearance(freezeAppearance({ ...this.appearanceValue, grid: nextGrid }))
    })
  }

  setFont(font: Partial<TerminalFontSettings>): TerminalMutationResult {
    return this.setAppearance({ font })
  }

  setCursor(cursor: Partial<TerminalCursorSettings>): TerminalMutationResult {
    return this.setAppearance({ cursor })
  }

  setColorScheme(colorScheme: TerminalColorScheme): TerminalMutationResult {
    return this.setAppearance({ colorScheme })
  }

  setTheme(theme: TerminalTheme): TerminalMutationResult {
    return this.setAppearance({ theme })
  }

  /** Sets the native page-granular row budget. Read scrollbackLength for actual retention. */
  setScrollbackLimit(scrollbackLimit?: number): TerminalMutationResult {
    return this.runOperation(() =>
      this.commitAppearance(withScrollbackLimit(this.appearanceValue, scrollbackLimit)),
    )
  }

  /** Undefined removes the byte budget. Zero erases history and disables further scrollback. */
  setScrollbackByteLimit(scrollbackByteLimit?: number): TerminalMutationResult {
    return this.runOperation(() =>
      this.commitAppearance(freezeAppearance({ ...this.appearanceValue, scrollbackByteLimit })),
    )
  }

  setClipboardWritePolicy(policy?: TerminalClipboardWritePolicy): void {
    this.ensureActive()
    if (policy !== undefined && typeof policy !== 'function') {
      throw new TypeError('clipboard write policy must be a function')
    }
    this.effectState.clipboardWrite = policy
  }

  scrollToTop(): TerminalMutationResult {
    return this.runOperation(() => this.scroll(() => this.terminal.scrollToTop()))
  }

  scrollToBottom(): TerminalMutationResult {
    return this.runOperation(() => this.scroll(() => this.terminal.scrollToBottom()))
  }

  scrollBy(delta: number): TerminalMutationResult {
    return this.runOperation(() => this.scroll(() => this.terminal.scrollBy(delta)))
  }

  scrollByPrompt(delta: number): TerminalMutationResult {
    return this.runOperation(() => this.scroll(() => this.terminal.scrollByPrompt(delta)))
  }

  scrollWheel(delta: number, horizontal = false): TerminalMutationResult | TerminalInputResult {
    return this.runOperation(() => {
      const alternateScroll =
        this.alternateScreen &&
        !this.mouseTracking &&
        this.terminal.isModeEnabled(TerminalMode.MouseAlternateScroll)
      if (!alternateScroll) return this.scroll(() => this.terminal.scrollBy(delta))
      if (horizontal || delta === 0) return this.mutationResult()
      const prefix = this.terminal.isModeEnabled(TerminalMode.CursorKeys) ? '\u001bO' : '\u001b['
      const direction = delta < 0 ? 'A' : 'B'
      return this.publishInput(
        encoder.encode(`${prefix}${direction}`.repeat(Math.abs(delta))),
        true,
      )
    })
  }

  scrollToRow(row: number): TerminalMutationResult {
    return this.runOperation(() => this.scroll(() => this.terminal.scrollToRow(row)))
  }

  selectionPress(input: TerminalSelectionPressInput): SelectionGestureUpdate {
    return this.runOperation(() => {
      const update = this.selection.press(input)
      this.publishSelectionUpdate(update)
      return update
    })
  }

  selectionDrag(input: TerminalSelectionDragInput): SelectionGestureUpdate {
    return this.runOperation(() => {
      const update = this.selection.drag(input)
      this.publishSelectionUpdate(update)
      return update
    })
  }

  selectionAutoscrollTick(input: TerminalSelectionDragInput): SelectionGestureUpdate {
    return this.runOperation(() => this.selectionAutoscrollTickNow(input))
  }

  selectionRelease(input?: TerminalSelectionReleaseInput): SelectionGestureRelease {
    this.ensureActive()
    return this.selection.release(input)
  }

  resetSelectionGesture(): void {
    this.runOperation(() => this.selection.reset())
  }

  cancelSelection(): boolean {
    return this.runOperation(() => {
      this.selection.reset()
      return this.clearSelectionNow()
    })
  }

  clearSelection(): boolean {
    return this.runOperation(() => this.clearSelectionNow())
  }

  selectAll(): SelectionGestureUpdate {
    return this.runOperation(() => {
      const update = this.selection.selectAll()
      this.publishSelectionUpdate(update)
      return update
    })
  }

  selectRange(start: SelectionPoint, end: SelectionPoint): SelectionGestureUpdate {
    return this.runOperation(() => {
      const update = this.selection.selectRange(start, end)
      this.publishSelectionUpdate(update)
      return update
    })
  }

  selectLines(startRow: number, endRow: number): SelectionGestureUpdate {
    return this.runOperation(() => {
      const update = this.selection.selectLines(startRow, endRow)
      this.publishSelectionUpdate(update)
      return update
    })
  }

  setSelectionWordBoundaryCodepoints(value: string): boolean {
    return this.runOperation(() => this.selection.setWordBoundaryCodepoints(value))
  }

  getSelection(options: TerminalSelectionFormatOptions = {}): string | undefined {
    this.ensureActive()
    return this.selection.getSelection(options)
  }

  selectionCoordinates(): SelectionCoordinates | undefined {
    this.ensureActive()
    return this.selection.coordinates()
  }

  registerLinkProvider(provider: LinkProvider<TEvent>): LinkProviderRegistration {
    this.ensureActive()
    return this.links.registerProvider(provider)
  }

  resolveLinkSnapshot(request: NativeLinkRequest, getProjection: () => LinkProjection | undefined) {
    this.ensureActive()
    return captureNativeLinkSnapshot(this.nativeLinkSource(), request, getProjection)
  }

  resolveLinkDiscovery(
    request: NativeLinkDiscoveryRequest,
    getProjection: () => LinkProjection | undefined,
  ) {
    this.ensureActive()
    return captureNativeLinkDiscovery(this.nativeLinkSource(), request, getProjection)
  }

  private nativeLinkSource() {
    return {
      revision: this.revision,
      grid: this.grid,
      renderState: this.nativeRenderState,
      linkAt: (column: number, row: number) => this.selection.linkAt({ x: column, y: row }),
      logicalLineAt: (row: number) => this.projectedLogicalLine(row),
    }
  }

  private projectedLogicalLine(row: number): ProjectedLogicalLinkLine | undefined {
    const { offset, length } = this.scrollbar
    const line = this.readLogicalLine(offset + row)
    if (!line) return undefined
    return { line, viewportFirstRow: offset, viewportRows: length }
  }

  resolveLink(
    request: TerminalLinkRequest,
    isRequestCurrent?: () => boolean,
  ): Promise<LinkResolution<TEvent>> {
    return this.runOperation(() => {
      const osc8 = this.osc8At(request, request.line.length)
      const logical =
        !osc8 && this.links.hasProviders ? this.projectedLogicalLine(request.row) : undefined
      return this.links.resolve(
        { ...request, osc8Range: osc8?.range, osc8Uri: osc8?.uri },
        isRequestCurrent,
        logical,
      )
    })
  }

  findNextLink<TCell extends LinkDiscoveryCell>(
    cells: readonly TCell[],
    readLine: (cell: TCell) => LinkLineSnapshot,
    isRequestCurrent: () => boolean,
  ): Promise<LinkDiscoveryHit<TEvent> | undefined> {
    return this.runOperation(() =>
      this.links.findNext(
        cells,
        (cell) => {
          const line = readLine(cell)
          return {
            line,
            getOsc8: (column) => this.osc8At({ row: cell.row, column }, line.cells.length),
            getLogicalLine: () => this.projectedLogicalLine(cell.row),
          }
        },
        isRequestCurrent,
      ),
    )
  }

  private osc8At(cell: LinkDiscoveryCell, cellCount: number) {
    const uri = this.selection.linkAt({ x: cell.column, y: cell.row })
    if (uri === undefined) return undefined
    return { uri, range: this.osc8Range(cell, cellCount, uri) }
  }

  private osc8Range(request: LinkDiscoveryCell, cellCount: number, uri: string): LinkRange {
    const cached = this.osc8RangeCache
    if (
      cached &&
      cached.cellCount === cellCount &&
      cached.row === request.row &&
      cached.uri === uri &&
      request.column >= cached.range.start &&
      request.column <= cached.range.end
    ) {
      return cached.range
    }

    let start = request.column
    while (start > 0) {
      const adjacent = this.selection.linkAt({ x: start - 1, y: request.row })
      if (adjacent !== uri) break
      start -= 1
    }
    let end = request.column
    while (end + 1 < cellCount) {
      const adjacent = this.selection.linkAt({ x: end + 1, y: request.row })
      if (adjacent !== uri) break
      end += 1
    }
    const range = Object.freeze({ end, start })
    this.osc8RangeCache = Object.freeze({
      cellCount,
      range,
      row: request.row,
      uri,
    })
    return range
  }

  isLinkCurrent(resolution: LinkResolution<TEvent>): boolean {
    this.ensureActive()
    return this.links.isCurrent(resolution)
  }

  activateLink(resolution: LinkResolution<TEvent>, event: TEvent): Promise<boolean> {
    return this.runOperation(() => this.links.activate(resolution, event))
  }

  dispose(): void {
    if (this.disposed || this.disposalRequested) return
    this.disposalRequested = true
    if (this.activeOperations > 0) return
    this.finalizeDispose()
  }

  private finalizeDispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.disposeResource('links.dispose', () => this.links.dispose())
    this.disposeResource('selection.dispose', () => this.selection.dispose())
    this.disposeResource('mouse.dispose', () => this.mouseEncoder.dispose())
    this.disposeResource('key.dispose', () => this.keyEncoder.dispose())
    this.disposeResource('renderState.dispose', () => this.nativeRenderState.dispose())
    this.disposeResource('terminal.dispose', () => this.terminal.dispose())
    if (this.ownsRuntime) this.disposeResource('runtime.dispose', () => this.runtimeValue.dispose())
    this.customOscSubscriptions.clear()
    this.effectState.pending.length = 0
    this.effectState.clipboardWrite = undefined
    this.osc8RangeCache = undefined
    this.logicalLineCache = undefined
    disposeEmitters(this.emitters)
  }

  private invalidateLinks(): void {
    this.osc8RangeCache = undefined
    this.logicalLineCache = undefined
    this.links.invalidate()
  }

  private writeNow(data: TerminalInputData): TerminalMutationResult {
    const selectionBefore = this.readObservedOutputSelection()
    const clearMovedContent = this.writeOutput(data)
    this.mouseEncoder.syncFromTerminal()
    this.invalidateLinks()
    // Observers can read geometry or reenter; publish the committed native revision first.
    this.revisionValue += 1
    const scroll = this.commitScrollChange(clearMovedContent)
    const selectionChanged = this.outputSelectionChanged(selectionBefore)
    this.flushEffects()
    if (selectionChanged) this.emitSelection()
    if (scroll) this.emitState(this.emitters.scroll, () => this.scrollValue)
    return this.emitRenderRequest()
  }

  private reserveCustomOscObservation(): boolean {
    if (this.customOscRemaining > 0) {
      this.customOscRemaining -= 1
      return true
    }
    this.customOscDropped += 1
    return false
  }

  private runVtWrite(write: () => void): void {
    this.customOscRemaining = customOscObservationLimit
    this.customOscDropped = 0
    this.effectState.vtWriteActive = true
    try {
      write()
    } catch (cause) {
      this.effectState.pending.length = 0
      throw cause
    } finally {
      this.effectState.vtWriteActive = false
    }
    if (this.customOscDropped === 0) return
    this.effectState.pending.push({
      cause: createGhosttyError('custom_osc.capture', 'Custom OSC observation limit reached', {
        dropped: this.customOscDropped,
        limit: customOscObservationLimit,
      }),
      operation: 'customOSC.capture',
      type: EffectType.error,
    })
  }

  private setFocusedNow(focused: boolean): TerminalInputResult {
    if (typeof focused !== 'boolean') throw new TypeError('focused must be a boolean')
    if (focused === this.focusedValue) return new Uint8Array()
    const bytes = encodeFocus(this.terminal, focused)
    this.focusedValue = focused
    return this.publishInput(bytes, false, 'reply')
  }

  /** Returns whether a waiting clear ran and moved content, which forces a scroll event. */
  private writeOutput(data: TerminalInputData): boolean {
    const budget = this.pendingClearBytes
    if (budget === undefined) {
      this.runVtWrite(() => this.terminal.write(data))
      return false
    }
    const bytes = typeof data === 'string' ? encoder.encode(data) : data
    // Read before writing: a callback during the write may detach the caller's buffer.
    const length = bytes.length
    let movedContent = false
    let cleared = false
    this.runVtWrite(() => {
      cleared = this.terminal.writeThroughGround(bytes, budget, () => {
        this.pendingClearBytes = undefined
        movedContent = this.clearTerminal() === true
      })
      if (!cleared) this.spendPendingClear(Math.min(budget, length))
    })
    if (!cleared) return false
    this.selection.reset()
    return movedContent
  }

  private spendPendingClear(bytes: number): void {
    const remaining = this.pendingClearBytes! - bytes
    if (remaining > 0) {
      this.pendingClearBytes = remaining
      return
    }
    this.pendingClearBytes = undefined
    this.effectState.pending.push({
      cause: createGhosttyError(
        'terminal.clear',
        'Clear cancelled: an escape sequence stayed open for the whole wait limit',
        { limit: pendingClearLimitBytes },
      ),
      operation: 'terminal.clear',
      type: EffectType.error,
    })
  }

  /** Whether the clear moved content, or undefined when the parser is mid-sequence. */
  private clearTerminal(): boolean | undefined {
    const movedContent = this.terminal.scrollbackLength > 0 || this.terminal.cursor.y > 0
    return this.terminal.tryClear() ? movedContent : undefined
  }

  private clearNow(): TerminalMutationResult | undefined {
    const hadSelection = this.selection.hasSelection
    let forceScroll: boolean | undefined
    this.runVtWrite(() => {
      forceScroll = this.clearTerminal()
    })
    if (forceScroll === undefined) return undefined
    this.selection.reset()
    this.invalidateLinks()
    this.revisionValue += 1
    const scroll = this.commitScrollChange(forceScroll)
    this.flushEffects()
    if (hadSelection) this.emitSelection()
    if (scroll) this.emitState(this.emitters.scroll, () => this.scrollValue)
    return this.emitRenderRequest()
  }

  private resetNow(): TerminalMutationResult {
    // Reset already erases everything; a waiting clear would also move a cursor set after it.
    this.pendingClearBytes = undefined
    const hadSelection = this.selection.hasSelection
    this.terminal.reset()
    this.selection.reset()
    this.selection.clear()
    this.mouseEncoder.syncFromTerminal()
    this.invalidateLinks()
    this.revisionValue += 1
    const scroll = this.commitScrollChange()
    this.flushEffects()
    if (hadSelection) this.emitSelection()
    if (scroll) this.emitState(this.emitters.scroll, () => this.scrollValue)
    return this.emitRenderRequest()
  }

  private selectionAutoscrollTickNow(input: TerminalSelectionDragInput): SelectionGestureUpdate {
    const update = this.selection.autoscrollTick(input)
    this.invalidateLinks()
    const scroll = this.commitScrollChange()
    if (!update.selectionChanged && !scroll) return update
    this.revisionValue += 1
    if (scroll) this.emitState(this.emitters.scroll, () => this.scrollValue)
    if (update.selectionChanged) this.emitSelection()
    this.emitRenderRequest()
    return update
  }

  private clearSelectionNow(): boolean {
    const changed = this.selection.clear()
    if (!changed) return false
    this.emitSelection()
    this.requestRender()
    return true
  }

  private commitAppearance(next: TerminalAppearance): TerminalMutationResult {
    const current = this.appearanceValue
    if (appearancesEqual(current, next)) return this.mutationResult()
    const gridChanged = !gridsEqual(current.grid, next.grid)
    const cursorChanged = !cursorsEqual(current.cursor, next.cursor)
    const themeChanged = !themesEqual(current.theme, next.theme)
    const linesChanged = current.scrollbackLimit !== next.scrollbackLimit
    const bytesChanged = current.scrollbackByteLimit !== next.scrollbackByteLimit
    const scrollbackChanged = linesChanged || bytesChanged
    const selectionBefore =
      gridChanged || scrollbackChanged ? this.readObservedSelection() : undefined
    const colorSchemeChanged = current.colorScheme !== next.colorScheme

    if (themeChanged) applyTheme(this.terminal, next.theme)
    if (cursorChanged) this.applyCursor(next.cursor)
    if (linesChanged) this.terminal.setScrollbackLimit(next.scrollbackLimit)
    if (bytesChanged) this.terminal.setScrollbackByteLimit(next.scrollbackByteLimit)
    if (gridChanged) this.terminal.resize(nativeGrid(next.grid))
    if (colorSchemeChanged)
      this.effectState.effects.colorScheme = nativeColorScheme(next.colorScheme)

    this.appearanceValue = next
    if (gridChanged || scrollbackChanged) this.invalidateLinks()
    const nextScroll =
      gridChanged || scrollbackChanged ? readScrollSnapshot(this.terminal) : this.scrollValue
    const scrollChanged = !scrollSnapshotsEqual(this.scrollValue, nextScroll)
    const selectionChanged = this.selectionChanged(selectionBefore)
    // Resize listeners can paint synchronously; commit viewport and revision before notifying.
    if (scrollChanged) this.scrollValue = nextScroll
    this.revisionValue += 1
    if (gridChanged)
      this.emitState(this.emitters.resize, () => ({ grid: this.appearanceValue.grid }))
    if (selectionChanged) this.emitSelection()
    if (scrollChanged) this.emitState(this.emitters.scroll, () => this.scrollValue)
    this.emitState(this.emitters.appearance, () => ({ appearance: this.appearanceValue }))
    return this.emitRenderRequest()
  }

  private applyCursor(cursor: TerminalCursorSettings): void {
    this.terminal.setDefaultCursorStyle(cursor.style)
    this.terminal.setDefaultCursorBlink(cursor.blink)
  }

  private scroll(action: () => void): TerminalMutationResult {
    action()
    this.invalidateLinks()
    const scroll = this.commitScrollChange()
    if (!scroll) return this.mutationResult()
    this.revisionValue += 1
    this.emitState(this.emitters.scroll, () => this.scrollValue)
    return this.emitRenderRequest()
  }

  private publishUserInput(bytes: Uint8Array, clearSelection: boolean): TerminalInputResult {
    if (bytes.length > 0) this.scroll(() => this.terminal.scrollToBottom())
    return this.publishInput(bytes, clearSelection)
  }

  private publishInput(
    bytes: Uint8Array,
    clearSelection: boolean,
    origin: TerminalDataEvent['origin'] = 'input',
  ): TerminalInputResult {
    const result = Uint8Array.from(bytes)
    if (result.length === 0) return result
    const selectionChanged = clearSelection && this.selection.clear()
    if (selectionChanged) {
      this.emitSelection()
      this.requestRender()
    }
    const event: TerminalDataEvent = { bytes: Uint8Array.from(result), origin }
    this.emitters.data.emit(event)
    return result
  }

  private publishSelectionUpdate(update: SelectionGestureUpdate): void {
    if (!update.selectionChanged) return
    this.emitSelection()
    this.requestRender()
  }

  private readObservedOutputSelection(): ObservedOutputSelection | undefined {
    if (!this.emitters.selection.hasListeners) return undefined
    const coordinates = this.selection.coordinates()
    if (!coordinates) return { coordinates, activeRange: undefined, text: undefined }
    // A tracked active top detects pruning even when a large write grows the retained count.
    this.selection.trackHistoryBoundary(this.scrollValue.scrollbackLength)
    const activeRange = activeSelectionRange(coordinates, this.scrollValue.scrollbackLength)
    return {
      coordinates,
      activeRange,
      text: activeRange ? this.selection.readRangeText(activeRange) : undefined,
    }
  }

  private outputSelectionChanged(before: ObservedOutputSelection | undefined): boolean {
    if (!before || !this.emitters.selection.hasListeners) return false
    if (before.coordinates && this.selection.historyWasPruned) return true
    if (!selectionCoordinatesEqual(before.coordinates, this.selection.coordinates())) return true
    if (!before.activeRange) return false
    // Only the previously active selected rows can change text while their pins survive.
    return before.text !== this.selection.readRangeText(before.activeRange)
  }

  private readObservedSelection(): ObservedSelection | undefined {
    if (!this.emitters.selection.hasListeners) return undefined
    const coordinates = this.selection.coordinates()
    return { coordinates, text: coordinates ? this.selection.getSelection() : undefined }
  }

  private selectionChanged(before: ObservedSelection | undefined): boolean {
    if (!before) return false
    const next = this.readObservedSelection()
    return next !== undefined && !selectionsEqual(before, next)
  }

  private emitSelection(): void {
    this.emitState(this.emitters.selection, () => ({
      coordinates: this.selection.coordinates(),
      hasSelection: this.selection.hasSelection,
    }))
  }

  private emitState<T>(emitter: EventEmitter<T>, readCurrent: () => T): void {
    if (!emitter.hasListeners) return
    // Reentrant observers can commit new state before the next listener receives it.
    emitter.emit(readCurrent(), readCurrent)
  }

  private commitScrollChange(force = false): TerminalScrollEvent | undefined {
    const next = readScrollSnapshot(this.terminal)
    if (!force && scrollSnapshotsEqual(this.scrollValue, next)) return undefined
    this.scrollValue = next
    return next
  }

  private flushEffects(): void {
    const effects = this.effectState.pending.splice(0)
    const coalesced = coalesceTitleEffects(effects)
    const ready = coalesced.map((effect) => this.materializeEffect(effect))
    for (const effect of ready) this.flushEffect(effect)
  }

  private materializeEffect(effect: PendingEffect): ReadyEffect {
    if (effect.type !== EffectType.title) return effect
    try {
      return { title: this.terminal.title.slice(), type: EffectType.title }
    } catch (cause) {
      return { cause, operation: 'title.read', type: EffectType.error }
    }
  }

  private flushEffect(effect: ReadyEffect): void {
    if (effect.type === EffectType.customOSC) {
      if (this.disposed || this.disposalRequested) return
      if (
        this.customOscSubscriptions.get(effect.observation.number) !== effect.observation.generation
      )
        return
      this.emitters.customOSC.emit(effect.observation)
      return
    }
    if (effect.type === EffectType.data) {
      this.emitters.data.emit({ bytes: effect.bytes, origin: 'reply' })
      return
    }
    if (effect.type === EffectType.bell) {
      this.emitters.bell.emit()
      return
    }
    if (effect.type === EffectType.error) {
      this.emitters.error.emit({ cause: effect.cause, operation: effect.operation })
      return
    }
    this.emitters.title.emit({ title: effect.title })
  }

  private requestRender(): TerminalMutationResult {
    this.revisionValue += 1
    return this.emitRenderRequest()
  }

  private emitRenderRequest(): TerminalMutationResult {
    const result = this.mutationResult()
    this.emitState(this.emitters.renderRequest, () => ({
      ...this.mutationResult(),
      state: this.nativeRenderState,
    }))
    return result
  }

  private mutationResult(): TerminalMutationResult {
    return Object.freeze({ revision: this.revisionValue })
  }

  private runOperation<T>(operation: () => T): T {
    this.ensureActive()
    this.activeOperations += 1
    try {
      return operation()
    } finally {
      this.activeOperations -= 1
      if (this.activeOperations === 0 && this.disposalRequested) this.finalizeDispose()
    }
  }

  private disposeResource(operation: string, dispose: () => void): void {
    try {
      dispose()
    } catch (cause) {
      this.emitters.error.emit({ cause, operation })
    }
  }

  private ensureActive(): void {
    if (this.effectState.vtWriteActive) {
      throw createGhosttyError(
        'terminal_session.reentry',
        'Terminal session operations cannot run during a terminal VT write',
      )
    }
    if (!this.disposed && !this.disposalRequested) return
    throw createGhosttyError('terminal_session', 'The terminal session has been disposed')
  }
}
