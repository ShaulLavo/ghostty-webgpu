import {
  calculateTerminalFittedFont,
  canonicalPixelRatio,
  fittedFontEquals,
  fontEquals,
  gridEquals,
  normalizeFont,
  paddingEquals,
  positiveFinite,
  type TerminalFitFont,
  type TerminalFitGrid,
  type TerminalFontMeasurement,
} from '../term/fit-math.js'
import { fontMetricsEqual } from '../term/font-metrics.js'
import type { TerminalFittedFont, TerminalFontSettings } from '../term/types.js'
import {
  normalizeTerminalElementPadding,
  type TerminalElementPadding,
  type TerminalElementPaddingInput,
  type TerminalElements,
} from './elements.js'

export { calculateTerminalFittedFont, fittedFontEquals, gridEquals }
export type { TerminalFitFont, TerminalFitGrid, TerminalFontMeasurement }

export interface TerminalFitResult {
  readonly font: TerminalFittedFont
  readonly grid: TerminalFitGrid
  readonly padding: TerminalElementPadding
  readonly scrollbarWidth: number
}

export interface TerminalFitResizeObserver {
  disconnect(): void
  observe(target: Element): void
}

export interface TerminalFitEnvironment {
  cancelFrame(handle: number): void
  createResizeObserver(callback: () => void): TerminalFitResizeObserver
  getPixelRatio(): number
  requestFrame(callback: FrameRequestCallback): number
  subscribePixelRatio(callback: () => void): () => void
}

interface TerminalFitMeasurementOptions {
  readonly container: HTMLElement
  readonly environment?: Partial<TerminalFitEnvironment>
  readonly font: TerminalFitFont
  readonly getScrollbarWidth?: () => number
  readonly padding?: TerminalElementPaddingInput
  readonly paddingElement: HTMLElement
}

export interface TerminalFitMeasurementResult {
  readonly desiredPadding: TerminalElementPadding
  readonly result: TerminalFitResult
}

export interface TerminalFitControllerOptions extends TerminalFitMeasurementOptions {
  readonly initialResult?: TerminalFitResult
  readonly deferFirstFit?: boolean
  readonly onFit: (result: TerminalFitResult) => void
  readonly onMeasure?: () => void
  readonly signal?: AbortSignal
}

interface ElementSize {
  readonly height: number
  readonly width: number
}

function fontDescriptor(font: TerminalFitFont): string {
  return `${font.weight} ${font.size}px ${font.family}`
}

function measureFont(
  context: CanvasRenderingContext2D,
  font: TerminalFitFont,
  fontResourcesChanged = false,
): TerminalFontMeasurement {
  // WebKit keeps a resolved face when the same font string is assigned after a font load.
  if (fontResourcesChanged) context.font = '10px sans-serif'
  context.font = fontDescriptor(font)
  const advanceWidth = context.measureText('M').width
  const metrics = context.measureText('Mg')
  const fontAscent =
    metrics.fontBoundingBoxAscent || metrics.actualBoundingBoxAscent || font.size * 0.8
  const fontDescent =
    metrics.fontBoundingBoxDescent || metrics.actualBoundingBoxDescent || font.size * 0.2
  return { advanceWidth, fontAscent, fontDescent }
}

function fittedFontWithContext(
  context: CanvasRenderingContext2D,
  font: TerminalFitFont,
  pixelRatio: number,
  fontResourcesChanged = false,
): TerminalFittedFont {
  return calculateTerminalFittedFont(
    font,
    measureFont(context, font, fontResourcesChanged),
    pixelRatio,
  )
}

function measureDomFont(document: Document, font: TerminalFitFont): TerminalFontMeasurement {
  const probe = document.createElement('span')
  const baseline = document.createElement('span')
  probe.style.cssText =
    'position:absolute;visibility:hidden;white-space:pre;padding:0;border:0;line-height:normal;'
  probe.style.font = fontDescriptor(font)
  probe.textContent = 'M'
  baseline.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline;'
  probe.append(baseline)
  document.body.append(probe)
  try {
    const bounds = probe.getBoundingClientRect()
    const baselineY = baseline.getBoundingClientRect().top
    return {
      advanceWidth: bounds.width,
      fontAscent: baselineY - bounds.top,
      fontDescent: bounds.bottom - baselineY,
    }
  } finally {
    probe.remove()
  }
}

export function fitTerminalFont(
  document: Document,
  font: TerminalFitFont,
  pixelRatio: number,
): TerminalFittedFont {
  const context = document.createElement('canvas').getContext('2d')
  if (context) return fittedFontWithContext(context, font, pixelRatio)
  return calculateTerminalFittedFont(
    font,
    measureDomFont(document, normalizeFont(font)),
    pixelRatio,
  )
}

function cssPixels(value: string): number {
  const parsed = Number.parseFloat(value)
  if (Number.isFinite(parsed) && parsed > 0) return parsed
  return 0
}

function computedPadding(view: Window, element: HTMLElement): TerminalElementPadding {
  const style = view.getComputedStyle(element)
  return normalizeTerminalElementPadding({
    bottom: cssPixels(style.paddingBottom),
    left: cssPixels(style.paddingLeft),
    right: cssPixels(style.paddingRight),
    top: cssPixels(style.paddingTop),
  })
}

function contentBoxSize(view: Window, element: HTMLElement): ElementSize | undefined {
  if (!Number.isFinite(element.clientWidth) || !Number.isFinite(element.clientHeight)) {
    return undefined
  }
  const style = view.getComputedStyle(element)
  const horizontalInsets = cssPixels(style.paddingLeft) + cssPixels(style.paddingRight)
  const verticalInsets = cssPixels(style.paddingBottom) + cssPixels(style.paddingTop)
  const width = Math.max(0, element.clientWidth - horizontalInsets)
  const height = Math.max(0, element.clientHeight - verticalInsets)
  if (width === 0 || height === 0) return undefined
  return { height, width }
}

export function terminalPixelRatio(
  element: HTMLElement,
  environment: Partial<TerminalFitEnvironment> | undefined,
): number {
  const injected = environment?.getPixelRatio
  const value = injected
    ? injected.call(environment)
    : element.ownerDocument.defaultView?.devicePixelRatio
  return canonicalPixelRatio(value ?? Number.NaN)
}

function canonicalCssLength(name: string, value: number, pixelRatio: number): number {
  const devicePixels = Math.round(value * pixelRatio)
  if (Number.isSafeInteger(devicePixels) && devicePixels >= 0) {
    return devicePixels / pixelRatio
  }
  throw new RangeError(`${name} must map to a non-negative safe device-pixel value`)
}

function canonicalPadding(
  padding: TerminalElementPadding,
  pixelRatio: number,
): TerminalElementPadding {
  return Object.freeze({
    bottom: canonicalCssLength('padding.bottom', padding.bottom, pixelRatio),
    left: canonicalCssLength('padding.left', padding.left, pixelRatio),
    right: canonicalCssLength('padding.right', padding.right, pixelRatio),
    top: canonicalCssLength('padding.top', padding.top, pixelRatio),
  })
}

function canonicalScrollbarWidth(value: number, pixelRatio: number): number {
  if (value === 0) return 0
  const positive = positiveFinite('scrollbar width', value)
  const canonical = canonicalCssLength('scrollbar width', positive, pixelRatio)
  if (canonical > 0) return canonical
  return 1 / pixelRatio
}

function calculateFitResult(
  view: Window,
  container: HTMLElement,
  desiredPadding: TerminalElementPadding,
  fontSettings: TerminalFitFont,
  pixelRatio: number,
  requestedScrollbarWidth: number,
  measureContext: CanvasRenderingContext2D | null,
  fontResourcesChanged = false,
): TerminalFitResult | undefined {
  const size = contentBoxSize(view, container)
  if (!size) return undefined
  const padding = canonicalPadding(desiredPadding, pixelRatio)
  const scrollbarWidth = canonicalScrollbarWidth(requestedScrollbarWidth, pixelRatio)
  const availableWidth = size.width - padding.left - padding.right - scrollbarWidth
  const availableHeight = size.height - padding.bottom - padding.top
  if (availableWidth <= 0 || availableHeight <= 0) return undefined
  const font = measureContext
    ? fittedFontWithContext(measureContext, fontSettings, pixelRatio, fontResourcesChanged)
    : calculateTerminalFittedFont(
        fontSettings,
        measureDomFont(container.ownerDocument, fontSettings),
        pixelRatio,
      )
  const grid: TerminalFitGrid = Object.freeze({
    cellHeight: font.cssCellHeight,
    cellWidth: font.cssCellWidth,
    columns: Math.max(2, Math.floor(availableWidth / font.cssCellWidth)),
    pixelRatio,
    rows: Math.max(1, Math.floor(availableHeight / font.cssCellHeight)),
  })
  return Object.freeze({ font, grid, padding, scrollbarWidth })
}

function measureTerminalFit(
  options: TerminalFitMeasurementOptions,
): TerminalFitMeasurementResult | undefined {
  const document = options.container.ownerDocument
  const view = document.defaultView
  if (!view) throw new TypeError('container must belong to a document with a window')
  const desiredPadding =
    options.padding === undefined
      ? computedPadding(view, options.paddingElement)
      : normalizeTerminalElementPadding(options.padding)
  const pixelRatio = terminalPixelRatio(options.container, options.environment)
  const measureContext = document.createElement('canvas').getContext('2d')
  const result = calculateFitResult(
    view,
    options.container,
    desiredPadding,
    normalizeFont(options.font),
    pixelRatio,
    options.getScrollbarWidth?.() ?? 0,
    measureContext,
  )
  if (!result) return undefined
  return Object.freeze({ desiredPadding, result })
}

export function fitResultEquals(left: TerminalFitResult, right: TerminalFitResult): boolean {
  if (!fittedFontEquals(left.font, right.font)) return false
  if (!gridEquals(left.grid, right.grid)) return false
  if (!paddingEquals(left.padding, right.padding)) return false
  return left.scrollbarWidth === right.scrollbarWidth
}

export class TerminalFitController {
  private readonly cancelFrame: (handle: number) => void
  private readonly createResizeObserver: (callback: () => void) => TerminalFitResizeObserver
  private desiredPadding: TerminalElementPadding
  private disposePixelRatioSubscription?: () => void
  private disposed = false
  private readonly document: Document
  private readonly externalSignal?: AbortSignal
  private font: TerminalFitFont
  private fontResourcesChanged = false
  private frameHandle?: number
  private readonly getPixelRatio: () => number
  private lastResult?: TerminalFitResult
  private readonly lifecycle = new AbortController()
  private readonly measureContext: CanvasRenderingContext2D | null
  private pixelRatioQuery?: MediaQueryList
  private readonly requestFrame: (callback: FrameRequestCallback) => number
  private resizeObserver?: TerminalFitResizeObserver
  private watchedPixelRatio: number
  private readonly view: Window

  private constructor(private readonly options: TerminalFitControllerOptions) {
    this.document = options.container.ownerDocument
    const view = this.document.defaultView
    if (!view) throw new TypeError('container must belong to a document with a window')
    this.view = view
    const environment = options.environment
    const injectedCancelFrame = environment?.cancelFrame
    const injectedObserverFactory = environment?.createResizeObserver
    const injectedPixelRatio = environment?.getPixelRatio
    const injectedRequestFrame = environment?.requestFrame
    this.cancelFrame = injectedCancelFrame
      ? (handle) => injectedCancelFrame.call(environment, handle)
      : (handle) => view.cancelAnimationFrame(handle)
    this.createResizeObserver = injectedObserverFactory
      ? (callback) => injectedObserverFactory.call(environment, callback)
      : (callback) => new view.ResizeObserver(callback)
    this.getPixelRatio = injectedPixelRatio
      ? () => injectedPixelRatio.call(environment)
      : () => view.devicePixelRatio
    this.requestFrame = injectedRequestFrame
      ? (callback) => injectedRequestFrame.call(environment, callback)
      : (callback) => view.requestAnimationFrame(callback)
    this.font = normalizeFont(options.font)
    this.desiredPadding =
      options.padding === undefined
        ? computedPadding(view, options.paddingElement)
        : normalizeTerminalElementPadding(options.padding)
    const context = this.document.createElement('canvas').getContext('2d')
    this.measureContext = context
    this.watchedPixelRatio = this.readPixelRatio()
    this.lastResult = options.initialResult
    this.externalSignal = options.signal
  }

  static create(options: TerminalFitControllerOptions): TerminalFitController {
    const controller = new TerminalFitController(options)
    try {
      controller.start()
      return controller
    } catch (cause) {
      controller.dispose()
      throw cause
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    if (this.frameHandle !== undefined) this.cancelFrame(this.frameHandle)
    this.frameHandle = undefined
    this.resizeObserver?.disconnect()
    this.resizeObserver = undefined
    this.unbindPixelRatioQuery()
    this.externalSignal?.removeEventListener('abort', this.handleExternalAbort)
    this.lifecycle.abort()
    this.disposePixelRatioSubscription?.()
    this.disposePixelRatioSubscription = undefined
  }

  get measuredGrid(): TerminalFitGrid | undefined {
    return this.lastResult?.grid
  }

  get hasPendingFrame(): boolean {
    return this.frameHandle !== undefined
  }

  reobserve(): void {
    const observer = this.resizeObserver
    if (!observer) return
    observer.disconnect()
    observer.observe(this.options.container)
  }

  requestFit(): void {
    if (this.disposed || this.frameHandle !== undefined) return
    this.frameHandle = this.requestFrame(this.runFit)
  }

  refreshFontResources(): void {
    if (this.disposed) return
    this.fontResourcesChanged = true
    this.requestFit()
  }

  setFont(font: TerminalFitFont): void {
    if (this.disposed) return
    const next = normalizeFont(font)
    if (fontEquals(this.font, next)) return
    this.font = next
    this.lastResult = undefined
    this.trackFontLoad()
    this.requestFit()
  }

  setPadding(padding: TerminalElementPaddingInput): void {
    if (this.disposed) return
    const next = normalizeTerminalElementPadding(padding)
    if (paddingEquals(this.desiredPadding, next)) return
    this.desiredPadding = next
    this.requestFit()
  }

  private bindPixelRatioQuery(): void {
    this.unbindPixelRatioQuery()
    this.watchedPixelRatio = this.readPixelRatio()
    if (typeof this.view.matchMedia !== 'function') return
    const query = this.view.matchMedia(`(resolution: ${this.watchedPixelRatio}dppx)`)
    query.addEventListener('change', this.handlePixelRatioChange)
    this.pixelRatioQuery = query
  }

  private calculateFit(): TerminalFitResult | undefined {
    const result = calculateFitResult(
      this.view,
      this.options.container,
      this.desiredPadding,
      this.font,
      this.readPixelRatio(),
      this.options.getScrollbarWidth?.() ?? 0,
      this.measureContext,
      this.fontResourcesChanged,
    )
    if (result) this.fontResourcesChanged = false
    return result
  }

  private readonly handleExternalAbort = (): void => {
    this.dispose()
  }

  private readonly handleFontEvent = (): void => {
    this.refreshFontResources()
  }

  private readonly handlePixelRatioChange = (): void => {
    if (this.disposed) return
    if (!this.options.environment?.subscribePixelRatio) this.bindPixelRatioQuery()
    this.requestFit()
  }

  // The observer runs after layout and before paint. Deferring to a frame
  // paints one frame with the stale grid before the resize lands.
  private readonly handleResize = (): void => {
    if (this.frameHandle !== undefined) this.cancelFrame(this.frameHandle)
    this.runFit()
  }

  private readonly handleWindowResize = (): void => {
    const pixelRatio = this.readPixelRatio()
    if (pixelRatio !== this.watchedPixelRatio) this.bindPixelRatioQuery()
    this.requestFit()
  }

  private readonly runFit = (): void => {
    this.frameHandle = undefined
    if (this.fitNow()) this.options.onMeasure?.()
  }

  fitNow(): boolean {
    if (this.disposed) return false
    const result = this.calculateFit()
    if (!result) return false
    if (this.lastResult && fitResultEquals(this.lastResult, result)) return true
    this.options.onFit(result)
    this.lastResult = result
    return true
  }

  private start(): void {
    this.externalSignal?.throwIfAborted()
    this.externalSignal?.addEventListener('abort', this.handleExternalAbort, { once: true })
    const observer = this.createResizeObserver(this.handleResize)
    this.resizeObserver = observer
    observer.observe(this.options.container)
    const signal = this.lifecycle.signal
    this.startPixelRatioSubscription(signal)
    this.document.fonts.addEventListener('loadingdone', this.handleFontEvent, { signal })
    this.document.fonts.addEventListener('loadingerror', this.handleFontEvent, { signal })
    this.trackFontLoad()
    void this.document.fonts.ready.then(this.handleFontEvent, this.handleFontEvent)
    if (!this.options.deferFirstFit) this.handleResize()
  }

  private trackFontLoad(): void {
    const descriptor = fontDescriptor(this.font)
    let loading: Promise<FontFace[]>
    try {
      loading = this.document.fonts.load(descriptor, 'M')
    } catch {
      return
    }
    void loading.then(this.handleFontEvent, this.handleFontEvent)
  }

  private readPixelRatio(): number {
    return canonicalPixelRatio(this.getPixelRatio())
  }

  private startPixelRatioSubscription(signal: AbortSignal): void {
    const subscribe = this.options.environment?.subscribePixelRatio
    if (subscribe) {
      const dispose = subscribe.call(this.options.environment, this.handlePixelRatioChange)
      if (typeof dispose !== 'function') {
        throw new TypeError('subscribePixelRatio must return a dispose function')
      }
      if (signal.aborted) return dispose()
      this.disposePixelRatioSubscription = dispose
      return
    }
    this.view.addEventListener('resize', this.handleWindowResize, { signal })
    this.bindPixelRatioQuery()
  }

  private unbindPixelRatioQuery(): void {
    this.pixelRatioQuery?.removeEventListener('change', this.handlePixelRatioChange)
    this.pixelRatioQuery = undefined
  }
}

export function createTerminalFitController(
  options: TerminalFitControllerOptions,
): TerminalFitController {
  return TerminalFitController.create(options)
}

export function fittedFontSettingsEqual(
  fitted: TerminalFittedFont | undefined,
  settings: TerminalFontSettings,
): boolean {
  if (!fitted) return false
  const current = fitted.settings
  return (
    fontMetricsEqual(current.metrics, settings.metrics) &&
    current.boldWeight === settings.boldWeight &&
    current.family === settings.family &&
    current.letterSpacing === settings.letterSpacing &&
    current.lineHeight === settings.lineHeight &&
    current.size === settings.size &&
    current.weight === settings.weight
  )
}

export function measurePresentation(
  elements: TerminalElements,
  font: TerminalFontSettings,
  environment: Partial<TerminalFitEnvironment> | undefined,
  padding: TerminalElementPaddingInput | undefined,
  getScrollbarWidth: () => number,
): TerminalFitMeasurementResult | undefined {
  // Keep an uninitialized <canvas> (default 300x150) from inflating a height:auto host during open.
  const previousPosition = elements.canvas.style.getPropertyValue('position')
  const previousPositionPriority = elements.canvas.style.getPropertyPriority('position')
  elements.canvas.style.setProperty('position', 'absolute', 'important')
  let measured: TerminalFitMeasurementResult | undefined
  try {
    measured = measureTerminalFit({
      container: elements.root,
      environment: environment,
      font: font,
      getScrollbarWidth: getScrollbarWidth,
      padding: padding,
      paddingElement: elements.canvas,
    })
  } finally {
    if (previousPosition) {
      elements.canvas.style.setProperty('position', previousPosition, previousPositionPriority)
    } else {
      elements.canvas.style.removeProperty('position')
    }
  }
  return measured
}
