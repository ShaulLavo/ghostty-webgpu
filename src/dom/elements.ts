import type { TerminalAppearance } from '../term/types.js'
import { terminalTouchAction } from './touch/gesture.js'

export interface TerminalElementPadding {
  readonly bottom: number
  readonly left: number
  readonly right: number
  readonly top: number
}

export type TerminalElementPaddingInput = number | Partial<TerminalElementPadding>

interface TerminalCaretPosition {
  readonly x: number
  readonly y: number
}

export interface TerminalElementsOptions {
  readonly padding?: TerminalElementPaddingInput
}

export interface TerminalElements {
  readonly canvas: HTMLCanvasElement
  readonly compositionView?: HTMLDivElement
  readonly padding: TerminalElementPadding
  readonly root: HTMLDivElement
  readonly signal: AbortSignal
  readonly textarea: HTMLTextAreaElement

  dispose(options?: { documentClosing: boolean }): void
  adoptCanvas?(canvas: HTMLCanvasElement): void
  positionTextarea(position: TerminalCaretPosition): void
  replaceCanvas?(): HTMLCanvasElement
  setPadding(padding: TerminalElementPaddingInput): boolean
}

function replaceTerminalCanvas(canvas: HTMLCanvasElement): HTMLCanvasElement {
  const replacement = canvas.ownerDocument.createElement('canvas')
  for (const attribute of canvas.attributes) {
    replacement.setAttribute(attribute.name, attribute.value)
  }
  canvas.replaceWith(replacement)
  return replacement
}

const zeroPadding: TerminalElementPadding = Object.freeze({
  bottom: 0,
  left: 0,
  right: 0,
  top: 0,
})

function nonNegativeFinite(name: string, value: number): number {
  if (Number.isFinite(value) && value >= 0) return value === 0 ? 0 : value
  throw new RangeError(`${name} must be a finite non-negative number`)
}

export function normalizeTerminalElementPadding(
  input: TerminalElementPaddingInput | undefined,
): TerminalElementPadding {
  if (input === undefined) return zeroPadding
  if (typeof input === 'number') {
    const value = nonNegativeFinite('padding', input)
    return Object.freeze({ bottom: value, left: value, right: value, top: value })
  }
  return Object.freeze({
    bottom: nonNegativeFinite('padding.bottom', input.bottom ?? 0),
    left: nonNegativeFinite('padding.left', input.left ?? 0),
    right: nonNegativeFinite('padding.right', input.right ?? 0),
    top: nonNegativeFinite('padding.top', input.top ?? 0),
  })
}

function paddingEquals(left: TerminalElementPadding, right: TerminalElementPadding): boolean {
  return (
    left.bottom === right.bottom &&
    left.left === right.left &&
    left.right === right.right &&
    left.top === right.top
  )
}

/** The box a live or saved canvas sits in, so both keep the same place in any host. */
export function applyGridBoxStyles(box: HTMLDivElement): void {
  // Overlays are placed from the left, and canvas text takes its direction from here.
  box.style.direction = 'ltr'
  box.style.height = '100%'
  box.style.overflow = 'hidden'
  box.style.width = '100%'
}

function applyRootStyles(root: HTMLDivElement): void {
  applyGridBoxStyles(root)
  root.style.position = 'relative'
  // Keep pinch zoom native across the snapped canvas and its remainder strip.
  root.style.touchAction = terminalTouchAction
}

/** Padding goes around the cells of a live or saved canvas, whatever box sizing the page sets. */
export function applyCanvasBoxStyles(
  canvas: HTMLCanvasElement,
  padding: TerminalElementPadding,
): void {
  canvas.style.boxSizing = 'content-box'
  canvas.style.display = 'block'
  canvas.style.paddingBottom = `${padding.bottom}px`
  canvas.style.paddingLeft = `${padding.left}px`
  canvas.style.paddingRight = `${padding.right}px`
  canvas.style.paddingTop = `${padding.top}px`
}

function applyCanvasStyles(canvas: HTMLCanvasElement, padding: TerminalElementPadding): void {
  applyCanvasBoxStyles(canvas, padding)
  // Keep pinch zoom native while the terminal handles pans and held selection drags.
  canvas.style.touchAction = terminalTouchAction
  // Safari can select adjacent page text across the canvas and intercept the next tap.
  canvas.style.setProperty('-webkit-user-select', 'none')
  canvas.style.userSelect = 'none'
  canvas.style.setProperty('-webkit-touch-callout', 'none')
}

function disableTextAssistance(textarea: HTMLTextAreaElement): void {
  textarea.autocomplete = 'off'
  textarea.setAttribute('autocapitalize', 'off')
  textarea.setAttribute('autocorrect', 'off')
  textarea.spellcheck = false
  textarea.wrap = 'off'
}

function applyTextareaStyles(textarea: HTMLTextAreaElement): void {
  textarea.style.background = 'transparent'
  textarea.style.border = '0'
  textarea.style.caretColor = 'transparent'
  textarea.style.color = 'transparent'
  // Smaller editable text triggers focus zoom in iOS Safari. The grid positions the IME.
  textarea.style.fontSize = '16px'
  textarea.style.height = '1px'
  textarea.style.left = '0'
  textarea.style.margin = '0'
  textarea.style.opacity = '0'
  textarea.style.outline = 'none'
  textarea.style.overflow = 'hidden'
  textarea.style.padding = '0'
  textarea.style.pointerEvents = 'none'
  textarea.style.position = 'absolute'
  textarea.style.resize = 'none'
  textarea.style.top = '0'
  textarea.style.whiteSpace = 'pre'
  textarea.style.width = '1px'
}

function applyCompositionStyles(compositionView: HTMLDivElement): void {
  compositionView.hidden = true
  compositionView.style.boxSizing = 'content-box'
  compositionView.style.left = '0'
  compositionView.style.margin = '0'
  // Accents and marks can reach above and below a tight line height.
  compositionView.style.overflowX = 'clip'
  compositionView.style.justifyContent = 'flex-end'
  compositionView.style.width = 'max-content'
  compositionView.style.padding = '0'
  compositionView.style.pointerEvents = 'none'
  compositionView.style.position = 'absolute'
  compositionView.style.textDecoration = 'underline'
  compositionView.style.top = '0'
  compositionView.style.whiteSpace = 'pre'
  compositionView.style.zIndex = '1'
}

function finitePosition(name: string, value: number): number {
  if (Number.isFinite(value)) return Math.max(0, value)
  throw new RangeError(`${name} must be finite`)
}

class OwnedTerminalElements implements TerminalElements {
  private committedPadding: TerminalElementPadding
  private disposed = false

  constructor(
    readonly root: HTMLDivElement,
    private canvasValue: HTMLCanvasElement,
    readonly textarea: HTMLTextAreaElement,
    readonly compositionView: HTMLDivElement,
    padding: TerminalElementPadding,
    private readonly abortController: AbortController,
  ) {
    this.committedPadding = padding
  }

  get canvas(): HTMLCanvasElement {
    return this.canvasValue
  }

  get padding(): TerminalElementPadding {
    return this.committedPadding
  }

  get signal(): AbortSignal {
    return this.abortController.signal
  }

  dispose(options?: { documentClosing: boolean }): void {
    if (this.disposed) return
    this.disposed = true
    this.abortController.abort()
    // Removing a focused textarea during pagehide can crash the opener in WebKit.
    if (!options?.documentClosing) this.root.remove()
  }

  positionTextarea(position: TerminalCaretPosition): void {
    if (this.disposed) return
    const x = finitePosition('caret x', position.x)
    const y = finitePosition('caret y', position.y)
    const left = `${x}px`
    const top = `${y}px`
    const inputStyle = this.textarea.style
    const compositionStyle = this.compositionView.style
    if (inputStyle.left !== left || inputStyle.getPropertyPriority('left') !== '')
      inputStyle.left = left
    if (inputStyle.top !== top || inputStyle.getPropertyPriority('top') !== '') inputStyle.top = top
    if (compositionStyle.left !== left || compositionStyle.getPropertyPriority('left') !== '')
      compositionStyle.left = left
    if (compositionStyle.top !== top || compositionStyle.getPropertyPriority('top') !== '')
      compositionStyle.top = top
  }

  replaceCanvas(): HTMLCanvasElement {
    if (this.disposed) throw new Error('Terminal elements have been disposed')
    this.canvasValue = replaceTerminalCanvas(this.canvasValue)
    return this.canvasValue
  }

  adoptCanvas(canvas: HTMLCanvasElement): void {
    if (this.disposed) throw new Error('Terminal elements have been disposed')
    const { width, height } = canvas.style
    for (const attribute of this.canvas.attributes) {
      if (attribute.name === 'width' || attribute.name === 'height') continue
      canvas.setAttribute(attribute.name, attribute.value)
    }
    canvas.style.width = width
    canvas.style.height = height
    this.canvas.replaceWith(canvas)
    this.canvasValue = canvas
  }

  setPadding(input: TerminalElementPaddingInput): boolean {
    if (this.disposed) return false
    const padding = normalizeTerminalElementPadding(input)
    if (paddingEquals(this.committedPadding, padding)) return false
    applyCanvasStyles(this.canvas, padding)
    this.committedPadding = padding
    return true
  }
}

export function owningWindow(element: HTMLElement): Window {
  const view = element.ownerDocument.defaultView
  if (view) return view
  throw new TypeError('Terminal elements must belong to a document with a window')
}

export function createTerminalElements(
  parent: HTMLElement,
  options: TerminalElementsOptions = {},
): TerminalElements {
  const padding = normalizeTerminalElementPadding(options.padding)
  const document = parent.ownerDocument
  const root = document.createElement('div')
  const canvas = document.createElement('canvas')
  const textarea = document.createElement('textarea')
  const compositionView = document.createElement('div')
  const abortController = new AbortController()

  root.className = 'ghostty-webgpu'
  canvas.className = 'ghostty-webgpu-canvas'
  textarea.className = 'ghostty-webgpu-input'
  compositionView.className = 'ghostty-webgpu-composition'
  compositionView.setAttribute('aria-hidden', 'true')
  textarea.setAttribute('aria-label', 'Terminal input')
  textarea.tabIndex = 0

  applyRootStyles(root)
  applyCanvasStyles(canvas, padding)
  disableTextAssistance(textarea)
  applyTextareaStyles(textarea)
  applyCompositionStyles(compositionView)

  root.append(canvas, compositionView, textarea)
  parent.append(root)
  return new OwnedTerminalElements(
    root,
    canvas,
    textarea,
    compositionView,
    padding,
    abortController,
  )
}

// Renderers leave default cells transparent; the root fills the grid, padding and fit remainder.
export function applyRootBackground(root: HTMLElement, appearance: TerminalAppearance): void {
  const { r, g, b } = appearance.rendererTheme.background
  root.style.backgroundColor = `rgb(${r} ${g} ${b} / ${appearance.backgroundOpacity})`
}
