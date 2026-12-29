import type { GhosttyRuntime } from '../core/runtime.js'
import type {
  SelectionCoordinates,
  SelectionDragEvent,
  SelectionPoint,
  SelectionPressEvent,
} from '../core/selection.js'
import type {
  CustomOscObservation,
  RgbColor,
  RuntimeOptions,
  TerminalCursor,
  TerminalCursorStyle,
  TerminalScrollbar,
} from '../core/types.js'
import type { RendererTheme } from '../render/shared/instances/types.js'
import type { RenderStateSource } from '../render/shared/types.js'
import type { LinkRequest, LinkResolverOptions } from './links.js'

type RendererColorKey =
  | 'background'
  | 'cursor'
  | 'cursorText'
  | 'foreground'
  | 'selectionBackground'
  | 'selectionForeground'

type RequiredRendererColorKey = Exclude<RendererColorKey, 'cursorText'>

export type TerminalColor = Readonly<RgbColor>

export const TerminalColorScheme = { dark: 'dark', light: 'light' } as const
export type TerminalColorScheme = (typeof TerminalColorScheme)[keyof typeof TerminalColorScheme]

export type TerminalRendererTheme = Readonly<
  Omit<RendererTheme, RendererColorKey> &
    Record<RequiredRendererColorKey, TerminalColor> & {
      readonly cursorText?: TerminalColor
    }
>

export interface TerminalGrid {
  readonly cellHeight: number
  readonly cellWidth: number
  readonly columns: number
  readonly pixelRatio: number
  readonly rows: number
}

export interface TerminalFontMetrics {
  readonly unitsPerEm: number
  readonly underlineThickness: number
}

export interface TerminalFontSettings {
  /** Positive head.unitsPerEm and post.underlineThickness from this font face. */
  readonly metrics?: TerminalFontMetrics
  readonly boldWeight: number
  readonly family: string
  readonly letterSpacing: number
  /** Measured font-box multiplier, at least 0.5. Values below 1 clip glyphs to their cells. */
  readonly lineHeight: number
  readonly size: number
  readonly weight: number
}

export interface TerminalFittedFont {
  readonly charLeft: number
  /** Signed device-pixel offset that centres the natural font box inside its cell. */
  readonly charTop: number
  readonly cssCellHeight: number
  readonly cssCellWidth: number
  readonly deviceBaseline: number
  readonly deviceCellHeight: number
  readonly deviceCellWidth: number
  readonly deviceCharHeight: number
  readonly deviceCharWidth: number
  readonly pixelRatio: number
  readonly settings: TerminalFontSettings
}

export interface TerminalCursorSettings {
  readonly blink: boolean
  readonly style: TerminalCursorStyle
}

export type TerminalTheme = TerminalRendererTheme & {
  /** The session validates and copies exactly 256 entries. */
  readonly palette: readonly TerminalColor[]
}

export interface TerminalAppearance {
  /** Alpha of the default background, from 0 to 1. Explicit cell backgrounds stay opaque. */
  readonly backgroundOpacity: number
  readonly colorScheme: TerminalColorScheme
  readonly cursor: TerminalCursorSettings
  readonly font: TerminalFontSettings
  readonly grid: TerminalGrid
  readonly rendererTheme: TerminalRendererTheme
  /** Page-granular byte budget. Zero disables history; undefined removes the byte limit. */
  readonly scrollbackByteLimit: number | undefined
  /** Page-granular physical row budget. Retention varies above or below this value. */
  readonly scrollbackLimit: number | undefined
  readonly theme: TerminalTheme
}

export interface TerminalAppearanceOptions {
  /** Defaults to 1. Lower values let the host page show through, like Ghostty's background-opacity. */
  readonly backgroundOpacity?: number
  readonly colorScheme?: TerminalColorScheme
  readonly cursor?: Partial<TerminalCursorSettings>
  readonly font?: Partial<TerminalFontSettings>
  readonly grid?: Partial<TerminalGrid>
  /** Page-granular byte budget. Creation preserves the native default when omitted. Zero disables history. */
  readonly scrollbackByteLimit?: number
  /** Native whole-page pruning can undershoot this row budget; the minimum is one page of rows. */
  readonly scrollbackLimit?: number
  readonly theme?: TerminalTheme
}

export type TerminalSessionRuntime =
  | {
      readonly kind: 'borrowed'
      /** Pass the pending runtime so the renderer downloads while it loads. */
      readonly runtime: GhosttyRuntime | PromiseLike<GhosttyRuntime>
    }
  | {
      readonly kind: 'owned'
      readonly options?: RuntimeOptions
    }

export type TerminalClipboardLocation = 'primary' | 'selection' | 'standard'

export interface TerminalClipboardRepresentation {
  readonly data: Uint8Array
  readonly mime: string
}

export interface TerminalClipboardWrite {
  readonly contents: readonly TerminalClipboardRepresentation[]
  readonly location: TerminalClipboardLocation
}

export type TerminalClipboardWriteResult =
  | 'busy'
  | 'denied'
  | 'invalid-data'
  | 'io-error'
  | 'success'
  | 'unsupported'

export type TerminalClipboardWritePolicy = (
  write: TerminalClipboardWrite,
) => TerminalClipboardWriteResult

export interface TerminalSessionOptions<TEvent = unknown> {
  /** Reorder cells with Unicode 13.0 BiDi tables. Defaults to false. */
  readonly bidi?: boolean
  readonly appearance?: TerminalAppearanceOptions
  readonly clipboardWrite?: TerminalClipboardWritePolicy
  readonly links?: LinkResolverOptions<TEvent>
  readonly runtime?: TerminalSessionRuntime
  /** Track up to 4 KiB of unfinished input so `serializeState()` can cut mid-sequence. */
  readonly serializable?: boolean
  /** Bytes from `serializeState()` to restore. Grid, theme, cursor and scrollback default to the restored terminal's. */
  readonly state?: Uint8Array
}

export type TerminalInputData = string | Uint8Array

export type TerminalKeyAction = 'press' | 'release' | 'repeat'

export type TerminalModifierSide = 'left' | 'right' | 'unknown'

export interface TerminalModifiers {
  readonly alt?: TerminalModifierSide
  readonly capsLock?: boolean
  readonly control?: TerminalModifierSide
  readonly numLock?: boolean
  readonly shift?: TerminalModifierSide
  readonly super?: TerminalModifierSide
}

export interface TerminalKeyInput {
  readonly action: TerminalKeyAction
  /** One unmodified layout character when text alone is ambiguous, e.g. '&' for French Shift+1. */
  readonly unshiftedText?: string
  /** W3C physical-key `code`; unsupported values map to `Unidentified`. */
  readonly code: string
  readonly composing: boolean
  readonly consumedModifiers?: TerminalModifiers
  /** Encode as Ghostty does on macOS, where a key held with Command types no text. */
  readonly macos?: boolean
  readonly modifiers?: TerminalModifiers
  readonly text: string
}

export type TerminalMouseAction = 'motion' | 'press' | 'release'

export type TerminalMouseButton =
  | 'eight'
  | 'eleven'
  | 'five'
  | 'four'
  | 'left'
  | 'middle'
  | 'nine'
  | 'right'
  | 'seven'
  | 'six'
  | 'ten'
  | 'unknown'

export interface TerminalMouseGeometry {
  readonly cellHeight: number
  readonly cellWidth: number
  readonly paddingBottom: number
  readonly paddingLeft: number
  readonly paddingRight: number
  readonly paddingTop: number
  readonly screenHeight: number
  readonly screenWidth: number
}

export interface TerminalMouseEvent {
  readonly action: TerminalMouseAction
  readonly button: TerminalMouseButton | null
  readonly modifiers?: TerminalModifiers
  readonly x: number
  readonly y: number
}

export interface TerminalMouseState {
  readonly anyButtonPressed: boolean
  readonly geometry: TerminalMouseGeometry
}

export interface TerminalMouseInput {
  readonly event: TerminalMouseEvent
  readonly state: TerminalMouseState
}

export type TerminalSelectionPressInput = Readonly<SelectionPressEvent>

export type TerminalSelectionDragInput = Readonly<SelectionDragEvent>

export type TerminalSelectionReleaseInput = Readonly<SelectionPoint>

export type TerminalLinkRequest = Readonly<Omit<LinkRequest, 'osc8Range' | 'osc8Uri'>>

export type TerminalInputResult = Uint8Array

export interface TerminalMutationResult {
  readonly revision: number
}

export type TerminalCursorSnapshot = Readonly<TerminalCursor>

export interface TerminalDataEvent {
  readonly bytes: Uint8Array
  /** `input` comes from typing, pasting, mouse reports or `sendInput`; `reply` is the terminal answering a query or reporting focus. */
  readonly origin: 'input' | 'reply'
}

export interface TerminalTitleEvent {
  readonly title: string
}

export type TerminalBellEvent = void

export interface TerminalResizeEvent {
  readonly grid: TerminalGrid
}

export interface TerminalSelectionEvent {
  readonly coordinates?: Readonly<SelectionCoordinates>
  readonly hasSelection: boolean
}

export interface TerminalScrollEvent {
  readonly scrollbackLength: number
  readonly scrollbar: Readonly<TerminalScrollbar>
  readonly viewportActive: boolean
}

export interface TerminalRenderRequestEvent extends TerminalMutationResult {
  readonly state: RenderStateSource
}

export interface TerminalErrorEvent {
  readonly cause: unknown
  readonly operation: string
}

export interface TerminalAppearanceEvent {
  readonly appearance: TerminalAppearance
}

export interface TerminalCustomOscSubscription extends TerminalSessionSubscription {
  readonly generation: number
}

export interface TerminalSessionEventMap {
  readonly customOSC: CustomOscObservation
  readonly appearance: TerminalAppearanceEvent
  readonly bell: TerminalBellEvent
  readonly data: TerminalDataEvent
  readonly error: TerminalErrorEvent
  readonly renderRequest: TerminalRenderRequestEvent
  readonly resize: TerminalResizeEvent
  readonly scroll: TerminalScrollEvent
  readonly search: import('./search-types.js').TerminalSearchEvent
  readonly selection: TerminalSelectionEvent
  readonly title: TerminalTitleEvent
}

export type TerminalSessionEventType = keyof TerminalSessionEventMap

export type TerminalSessionListener<TType extends TerminalSessionEventType> = (
  event: TerminalSessionEventMap[TType],
) => void

export interface TerminalSessionSubscription {
  dispose(): void
}
