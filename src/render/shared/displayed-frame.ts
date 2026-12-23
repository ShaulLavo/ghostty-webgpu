import type { SurfaceOptions } from './surface.js'
import type { promptCursorHidden } from '../../term/prompt-cursor.js'
import type { NativeDisplayedFrame } from '../../core/displayed-frame.js'
import {
  type attachCanvasImage,
  type captureDisplayedRows,
  type displayedRows,
  type capturedSubmission,
  type captureSubmission,
  type retainDisplayedFrame,
  type DisplayedRows,
  observeDisplayedFrame,
} from '../../core/frame-observers.js'
export {
  attachCanvasImage,
  captureDisplayedRows,
  displayedRows,
  capturedSubmission,
  captureSubmission,
  captureRenderAcknowledgement,
  observeDisplayedFrame,
  retainDisplayedFrame,
} from '../../core/frame-observers.js'
import type {
  RendererTextFrameRow,
  RendererTextFrameSnapshot,
  WebGpuTerminalRendererOptions,
} from './types.js'

export interface DisplayedTextFrame extends RendererTextFrameSnapshot {
  readonly [displayedRows]?: DisplayedRows
  readonly [capturedSubmission]?: object
  readonly nativeFrame?: NativeDisplayedFrame
  readonly previousTextRows?: readonly RendererTextFrameRow[]
}

export interface DisplayedFrameSource {
  [captureDisplayedRows]?(): DisplayedRows
  [retainDisplayedFrame]?(options?: { full?: boolean }): NativeDisplayedFrame
}

export interface CanvasImagePublisher {
  notify(isCurrent: () => boolean): void
  dispose(): void
}

export const deferPublication = Symbol('deferPublication')
export const startupCanvas = Symbol('startupCanvas')
export const startupBackend = Symbol('startupBackend')
export const wakeStartupHandoff = Symbol('wakeStartupHandoff')

export interface StartupCanvas {
  adopt(canvas: HTMLCanvasElement): void
  canAdopt(): boolean
  /** Whether the terminal is known to be on screen. False until the browser has reported it. */
  isShown(): boolean
}

export interface DisplayedFrameOptions extends SurfaceOptions {
  [deferPublication]?: (publish: () => void) => boolean
  [promptCursorHidden]?: () => boolean
  [startupCanvas]?: StartupCanvas
  [captureSubmission]?: () => object
  [attachCanvasImage]?: () => CanvasImagePublisher
  [observeDisplayedFrame]?: (snapshot: DisplayedTextFrame) => void
}

export function displayedFrameListener(options: WebGpuTerminalRendererOptions) {
  return (options as DisplayedFrameOptions)[observeDisplayedFrame] ?? options.onTextFrame
}
