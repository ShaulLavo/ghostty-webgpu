export {
  SearchPhase,
  type TerminalSearchEvent,
  type TerminalSearchSpan,
} from './term/search-types.js'
export * from './core-entry.js'
export { calculateTerminalFittedFont, fitTerminalFont } from './dom/fit.js'
export { terminalKeyCode } from './dom/numpad-codes.js'
export { keyLetter } from './dom/option-as-alt.js'
export { Terminal } from './dom/terminal.js'
export { WebGpuTerminalRenderer } from './render/webgpu/renderer.js'
export type { DomClipboardWriteDecision, DomClipboardWritePolicy } from './dom/clipboard.js'
export type { TerminalElementPadding, TerminalElementPaddingInput } from './dom/elements.js'
export type {
  TerminalFitEnvironment,
  TerminalFitFont,
  TerminalFitGrid,
  TerminalFitResizeObserver,
  TerminalFitResult,
  TerminalFontMeasurement,
} from './dom/fit.js'
export type { TerminalPointerOwner } from './dom/pointer.js'
export type { SurfacePreparation, SurfaceRelease } from './render/shared/surface.js'
export type { SurfaceResult, TerminalApi, TerminalResult } from './dom/terminal-api.js'
export type { TerminalBatchedWriteOptions, TerminalWriteQueueOptions } from './dom/write-queue.js'
export type {
  Contributions,
  Extension,
  ExtensionHandle,
  ExtensionInput,
  ExtensionScope,
  ExtensionValue,
  TerminalInputEvent,
  TerminalInputHandler,
} from './extensions/types.js'
export type { TerminalScrollbarClock } from './dom/scrollbar.js'
export type {
  GhosttyWebGpuFrameHandler,
  GhosttyWebGpuRenderer,
  GhosttyWebGpuRendererFactory,
  GhosttyWebGpuTerminalAccessibilityOptions,
  GhosttyWebGpuTerminalCopy,
  GhosttyWebGpuTerminalAppearanceApi,
  GhosttyWebGpuTerminalDiagnostics,
  GhosttyWebGpuTerminalEventMap,
  GhosttyWebGpuTerminalEventType,
  GhosttyWebGpuTerminalLifecycle,
  GhosttyWebGpuTerminalListener,
  GhosttyWebGpuTerminalOptions,
  GhosttyWebGpuTerminalOutputTimingOptions,
  GhosttyWebGpuTerminalResizeEvent,
  GhosttyWebGpuTerminalScrollbarOptions,
  GhosttyWebGpuTerminalSubscription,
  GhosttyWebGpuThemeProjection,
} from './dom/types.js'
export type {
  RendererFrameCell,
  RendererFrameRow,
  RendererFrameSnapshot,
  RendererTextFrameRow,
  RendererTextFrameSnapshot,
  RendererGridSize,
  RendererMetrics,
  RenderStateSource,
  WebGpuTerminalRendererOptions,
} from './render/shared/types.js'
export type { CursorState, CursorStyle, RendererTheme } from './render/shared/instances/types.js'

export { paintTerminalViewport, TERMINAL_VIEWPORT_MAX_BYTES } from './dom/viewport.js'
export type { TerminalViewportOptions, TerminalViewportPaint } from './dom/viewport.js'

export { DomTerminalRenderer, renderFrameToHtml } from './render/dom/renderer.js'
export type { RenderFrameHtmlOptions } from './render/dom/renderer.js'
export { snapshotRenderState } from './render/shared/frame.js'

export type {
  TerminalGeneratedInput,
  TerminalInputModes,
  TerminalInputConnection,
  TerminalOutputTiming,
} from './dom/types.js'
export type {
  TerminalSubmittedFrame,
  TerminalSubmittedRow,
  TerminalSubmittedText,
} from './dom/submitted-frame.js'
export type { TerminalTouchMenu } from './dom/touch/menu.js'
