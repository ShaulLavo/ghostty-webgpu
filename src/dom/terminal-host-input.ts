import { createGhosttyError } from '../core/error.js'
import type { RendererTextFrameSnapshot } from '../render/shared/types.js'
import type { TerminalFittedFont, TerminalInputData, TerminalRendererTheme } from '../term/types.js'
import type { WorkerTerminalExecution } from '../worker/execution.js'
import { targetCopyMenu, writeUserSelectionToClipboard } from './clipboard.js'
import { TouchMenuController } from './touch/menu.js'
import type { TerminalElements } from './elements.js'
import type { LocalTerminalExecution } from './execution-local.js'
import {
  createDomInputController,
  createDomInputLifecycleController,
  inputDisabled,
  type DomInputController,
  type DomInputLifecycleController,
} from './input.js'
import type { GhosttyWebGpuTerminalFromSessionOptions } from './types.js'

const preeditRoom = '--ghostty-preedit-room'

function rtlEnding(document: Document, value: string): HTMLSpanElement | undefined {
  if (!value || !document.defaultView?.CSS.supports('selector(:dir(rtl))')) return undefined
  // dir=auto uses the first strong character. Probe in reverse before inserting the original text.
  const text = document.createElement('span')
  text.dir = 'auto'
  const characters = Array.from(value)
  characters.reverse()
  text.textContent = characters.join('')
  if (!text.matches(':dir(rtl)')) return undefined

  // Inherit the row direction and keep the intrinsic width even when the flex container clips it.
  text.removeAttribute('dir')
  text.style.flex = 'none'
  text.textContent = value
  return text
}

function leadingCursorColumn(
  snapshot: Pick<RendererTextFrameSnapshot, 'cursor' | 'paintedCursor'>,
): number | undefined {
  // BiDi rows paint the cursor away from its logical column.
  if (snapshot.paintedCursor) return snapshot.paintedCursor.x
  const viewport = snapshot.cursor.viewport
  if (!viewport) return undefined
  if (!viewport.wideTail) return viewport.x
  return Math.max(0, viewport.x - 1)
}

function cssRgb(color: TerminalRendererTheme['foreground']): string {
  return `rgb(${color.r} ${color.g} ${color.b})`
}

function applyPreeditAppearance(
  element: HTMLElement,
  font: TerminalFittedFont,
  theme: TerminalRendererTheme,
): void {
  const style = element.style
  style.backgroundColor = cssRgb(theme.background)
  style.color = cssRgb(theme.foreground)
  style.fontFamily = font.settings.family
  style.fontSize = `${font.settings.size}px`
  style.fontWeight = `${font.settings.weight}`
  style.letterSpacing = `${font.settings.letterSpacing}px`
  style.lineHeight = `${font.cssCellHeight}px`
  style.minHeight = `${font.cssCellHeight}px`
  style.minWidth = `${font.cssCellWidth}px`
}

type HostInputOptions = Pick<
  GhosttyWebGpuTerminalFromSessionOptions,
  'copySelection' | 'inputHooks' | 'keyboard' | 'touchMenu'
>

interface InputSource {
  readonly execution: LocalTerminalExecution | WorkerTerminalExecution
  claimKey(event: KeyboardEvent): boolean
  claimText(type: 'paste' | 'text' | 'composition', data: TerminalInputData): boolean
  elements(): TerminalElements | undefined
  font(): TerminalFittedFont | undefined
  isPresent(): boolean
  lastFrame(): RendererTextFrameSnapshot | undefined
  noteInput(): void
  onError(cause: unknown, operation: string): void
  setDocumentVisible(visible: boolean): void
  setFocused(focused: boolean): void
  setReducedMotion(reduced: boolean): void
}

export class TerminalHostInput {
  private readonly options: HostInputOptions
  private input?: DomInputController
  private generation = 0
  private menu?: TouchMenuController
  private lifecycle?: DomInputLifecycleController
  private preeditActive = false
  private preeditBounds?: { view: HTMLElement; width: number; room: number }
  private rtlPreedit?: { observer: ResizeObserver; width: number }
  private inputFocused = false
  private compositionActive = false

  constructor(
    { copySelection, inputHooks, keyboard, touchMenu }: HostInputOptions,
    private readonly source: InputSource,
  ) {
    this.options = { copySelection, inputHooks, keyboard, touchMenu }
  }

  get busy(): boolean {
    return this.input?.busy ?? false
  }

  private readonly reportInputError = (cause: unknown, operation: string) =>
    this.source.onError(cause, `input.${operation}`)

  get disabled(): boolean {
    return inputDisabled(this.options.inputHooks, this.reportInputError)
  }

  /** A browser permission prompt can blur a live terminal. Only reset or retirement changes its target. */
  readonly capture = (signal?: AbortSignal): (() => boolean) => {
    const generation = this.generation
    return () => generation === this.generation && !signal?.aborted && this.source.isPresent()
  }

  interrupt(): void {
    this.input?.interrupt()
  }

  releaseText(): void {
    this.input?.releaseText()
  }

  private cancelPendingInput(): void {
    this.generation++
    this.menu?.cancel()
  }

  resetTransientState(): void {
    this.cancelPendingInput()
    this.input?.resetTransientState()
  }

  positionAtLastFrame(operation: string): void {
    const snapshot = this.source.lastFrame()
    if (!snapshot) return
    try {
      this.positionTextarea(snapshot)
    } catch (cause) {
      this.source.onError(cause, operation)
    }
  }

  attach(elements: TerminalElements, addCleanup: (cleanup: () => void) => void): void {
    addCleanup(() => this.retire())
    let input: DomInputController | undefined
    if (this.options.keyboard !== false) {
      const view = elements.root.ownerDocument.defaultView
      if (!view) throw createGhosttyError('input.install', 'Terminal input requires a window')
      elements.textarea.addEventListener('focus', this.handleTextareaFocus, {
        signal: elements.signal,
      })
      elements.textarea.addEventListener('blur', this.handleTextareaBlur, {
        signal: elements.signal,
      })
      elements.textarea.addEventListener('compositionstart', this.handleCompositionStart, {
        signal: elements.signal,
      })
      elements.textarea.addEventListener('compositionend', this.handleCompositionEnd, {
        signal: elements.signal,
      })
      input = createDomInputController({
        executionLive: this.source.isPresent,
        inputGeneration: () => this.generation,
        claimKey: this.source.claimKey,
        claimText: this.source.claimText,
        alternateScreen: () => this.source.execution.alternateScreen,
        hooks: {
          ...this.options.inputHooks,
          beforeUserInput: () => {
            this.source.noteInput()
            this.options.inputHooks?.beforeUserInput?.()
          },
        },
        onError: this.reportInputError,
        onPreedit: (value) => this.updatePreedit(value),
        selectionReadback: this.attachCopy(elements, view),
        ...(this.source.execution.kind === 'sync'
          ? { session: this.source.execution.input }
          : { encoding: this.source.execution }),
        signal: elements.signal,
        textarea: elements.textarea,
      })
      this.input = input
    }
    const motion = elements.root.ownerDocument.defaultView?.matchMedia(
      '(prefers-reduced-motion: reduce)',
    )
    const updateMotion = () => {
      const reduced = motion?.matches ?? false
      if (this.source.execution.kind === 'async') {
        void this.source.execution
          .reducedMotion(reduced)
          .catch((cause: unknown) => this.source.onError(cause, 'motion'))
        return
      }
      this.source.setReducedMotion(reduced)
    }
    motion?.addEventListener('change', updateMotion, { signal: elements.signal })
    updateMotion()
    this.lifecycle = createDomInputLifecycleController({
      onDocumentVisible: (visible) => this.source.setDocumentVisible(visible),
      onError: (cause, operation) => this.source.onError(cause, `input.${operation}`),
      onFocused: (focused) => this.source.setFocused(focused),
      input,
      session: this.source.execution.focus,
      signal: elements.signal,
      textarea: elements.textarea,
    })
    this.options.inputHooks?.inputReady?.()
  }

  get touchMenu() {
    return this.menu
  }

  retire(): void {
    this.cancelPendingInput()
    this.menu = undefined
    this.lifecycle?.dispose()
    this.lifecycle = undefined
    try {
      this.input?.dispose()
    } finally {
      this.input = undefined
      this.inputFocused = false
      this.compositionActive = false
      this.preeditActive = false
      this.preeditBounds = undefined
      this.clearPreeditMeasurement()
    }
  }

  private attachCopy(elements: TerminalElements, view: Window) {
    const { textarea, root, signal } = elements
    const { execution } = this.source
    const hasSelection = () =>
      execution.kind === 'sync'
        ? execution.input.selectionCoordinates() !== undefined
        : execution.hasSelection
    const copy = (data?: DataTransfer) => this.copyUserSelection(view, signal, data)
    if (this.options.touchMenu !== false)
      this.menu = new TouchMenuController({
        root,
        signal,
        textarea,
        view,
        hasSelection,
        copy,
        customize: this.options.touchMenu,
        capture: this.capture,
        canPaste: () => !this.disabled,
        paste: (text) => this.input?.paste(text),
        onError: this.source.onError,
      })
    const externalWrite = this.options.copySelection !== undefined || execution.kind === 'async'
    const onCopy = (event: ClipboardEvent) => {
      if (event.defaultPrevented || !event.clipboardData) return
      if (!event.isTrusted && externalWrite) return
      if (!textarea.matches(':focus') || !hasSelection()) return
      event.preventDefault()
      void copy(event.clipboardData).catch((cause: unknown) =>
        this.source.onError(cause, 'input.copy'),
      )
    }
    const onMenu = (event: MouseEvent) => {
      if (event.defaultPrevented || (event.target !== elements.canvas && event.target !== root))
        return
      if ('pointerType' in event && event.pointerType === 'touch') {
        if (this.menu) event.preventDefault()
        return
      }
      if (this.input?.showSelection(hasSelection())) targetCopyMenu(textarea, event, view)
    }
    textarea.addEventListener('copy', onCopy, { signal })
    // A native cut would copy and delete the input marker. Terminal output is read-only.
    textarea.addEventListener('cut', onCopy, { signal })
    root.addEventListener('contextmenu', onMenu, { signal })
    return { hasSelection, copy }
  }

  selectionChanged(selected: boolean): void {
    this.input?.showSelection(selected)
  }

  private async copyUserSelection(
    view: Window,
    signal: AbortSignal,
    data?: DataTransfer,
  ): Promise<void> {
    const text =
      this.source.execution.kind === 'sync'
        ? this.source.execution.input.getSelection()
        : this.source.execution.selectionSnapshot().then((snapshot) => snapshot.selection?.text)
    if (text === undefined) return
    const copy = this.options.copySelection
    // A worker read outlives the event. Start its delayed clipboard write during activation.
    if (!copy && data && typeof text === 'string') return data.setData('text/plain', text)
    if (!copy) return writeUserSelectionToClipboard(view, text, { signal })
    const value = typeof text === 'string' ? text : await text
    signal.throwIfAborted()
    if (value !== undefined) await copy(value)
  }

  private readonly handleTextareaFocus = (): void => {
    this.inputFocused = true
    this.positionAtLastFrame('focus.caret')
  }

  private readonly handleTextareaBlur = (): void => {
    this.inputFocused = false
  }

  private readonly handleCompositionStart = (): void => {
    this.compositionActive = true
    this.positionAtLastFrame('composition.caret')
  }

  private readonly handleCompositionEnd = (): void => {
    this.compositionActive = false
  }

  positionTextarea(snapshot: RendererTextFrameSnapshot): void {
    const elements = this.source.elements()
    if (!elements) return
    if (!this.inputFocused && !this.compositionActive) return
    if (!this.source.isPresent()) return
    const column = leadingCursorColumn(snapshot)
    const viewport = snapshot.cursor.viewport
    if (column === undefined || !viewport) return
    const summary = this.source.execution.submittedFrame
    if (!summary) return
    const grid = summary.grid
    elements.positionTextarea({
      x: summary.padding.left + column * grid.cellWidth,
      y: summary.padding.top + viewport.y * grid.cellHeight,
    })
  }

  private clearPreeditMeasurement(): void {
    this.rtlPreedit?.observer.disconnect()
    this.rtlPreedit = undefined
  }

  private alignPreedit(): void {
    const bounds = this.preeditBounds
    if (!bounds) return
    const direction = (this.rtlPreedit?.width ?? 0) > bounds.width ? 'rtl' : 'ltr'
    if (bounds.view.dir !== direction) bounds.view.dir = direction
  }

  private setPreeditText(view: HTMLElement, value: string): void {
    const text = rtlEnding(view.ownerDocument, value)
    if (!text) {
      view.textContent = value
      if (view.dir !== 'ltr') view.dir = 'ltr'
      return
    }
    const window = view.ownerDocument.defaultView!
    view.replaceChildren(text)
    const observer = new window.ResizeObserver(([entry]) => {
      if (!entry || this.rtlPreedit?.observer !== observer) return
      this.rtlPreedit.width = entry.contentRect.width
      this.alignPreedit()
    })
    // Resolve the first edit synchronously. Font changes arrive before paint via the observer.
    const width = Number.parseFloat(window.getComputedStyle(text).width)
    this.rtlPreedit = { observer, width }
    observer.observe(text)
    this.alignPreedit()
  }

  private updatePreedit(value: string): void {
    this.clearPreeditMeasurement()
    this.preeditActive = value.length > 0
    if (!this.preeditActive) this.preeditBounds = undefined
    const compositionView = this.source.elements()?.compositionView
    if (!compositionView) return
    if (this.preeditActive) {
      const summary = this.source.execution.submittedFrame
      const appearance = this.source.execution.appearance
      const font = summary?.font ?? this.source.font()
      this.updatePreeditAppearance(font, summary?.theme ?? appearance.rendererTheme)
    }
    this.setPreeditText(compositionView, value)
    compositionView.classList.toggle('active', this.preeditActive)
    this.updatePreeditVisibility(compositionView)
  }

  private updatePreeditVisibility(compositionView: HTMLElement): void {
    const summary = this.source.execution.submittedFrame
    // Scrolled away from the caret, the overlay would cover unrelated text.
    const offscreen = summary !== undefined && !summary.cursor.viewport
    const hidden = !this.preeditActive || offscreen
    const bounds = this.preeditBounds
    if (compositionView.hidden !== hidden || bounds?.view !== compositionView) {
      compositionView.hidden = hidden
      // An inline display would override the hidden attribute while the caret is offscreen.
      compositionView.style.display = hidden ? '' : 'flex'
    }
    if (hidden || !summary) return
    const column = leadingCursorColumn(summary)
    if (column === undefined) return
    const { columns, cellWidth } = summary.grid
    const width = columns * cellWidth
    const room = (columns - column) * cellWidth
    if (bounds?.view !== compositionView || bounds.width !== width) {
      compositionView.style.maxWidth = `${width}px`
      // Resolve the text width in CSS, including fallback fonts. Only the room changes on a move.
      compositionView.style.translate = `min(0px, var(${preeditRoom}) - 100%)`
      this.preeditBounds = { view: compositionView, width, room }
      this.alignPreedit()
    } else {
      if (bounds.room === room) return
      bounds.room = room
    }
    compositionView.style.setProperty(preeditRoom, `${room}px`)
  }

  updatePreeditAppearance(
    font: TerminalFittedFont | undefined,
    theme: TerminalRendererTheme,
  ): void {
    if (!this.preeditActive || !font) return
    const compositionView = this.source.elements()?.compositionView
    if (!compositionView) {
      this.clearPreeditMeasurement()
      this.preeditBounds = undefined
      return
    }
    applyPreeditAppearance(compositionView, font, theme)
    this.updatePreeditVisibility(compositionView)
  }
}
