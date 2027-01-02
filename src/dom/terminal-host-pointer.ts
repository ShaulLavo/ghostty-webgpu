import type { TerminalHostInput } from './terminal-host-input.js'
import { isTouch } from './touch/gesture.js'
import {
  createTerminalScrollbar,
  scrollbarWidth,
  type TerminalScrollbarController,
} from './scrollbar.js'
import type { RowBidiMapper } from '../bidi/row.js'
import type { RendererTextFrameSnapshot } from '../render/shared/types.js'
import type { WorkerTerminalExecution } from '../worker/execution.js'
import { invokeCleanup } from './cleanup.js'
import { owningWindow, type TerminalElements } from './elements.js'
import type { LocalTerminalExecution } from './execution-local.js'
import { createDomLinkController, type DomLinkController } from './links.js'
import {
  type CommittedPointerLayout,
  type TerminalPointerController,
  type TerminalPointerControllerOptions,
  type TerminalPointerSession,
  TerminalPointerOwner,
  createTerminalPointerController,
  projectPointerPosition,
  physicalPointInsideGrid,
  type TerminalPointerProjection,
} from './pointer.js'
import {
  createTerminalSelectionController,
  type TerminalSelectionController,
  type TerminalSelectionProjection,
} from './selection.js'
import type { TerminalSubmittedSnapshot } from './submitted-frame.js'
import type {
  GhosttyWebGpuTerminalFromSessionOptions,
  GhosttyWebGpuTerminalPointerHooks,
} from './types.js'

function physicalPadding(value: number, pixelRatio: number): number {
  const result = Math.round(value * pixelRatio)
  if (Number.isSafeInteger(result) && result >= 0) return result
  throw new RangeError('Terminal padding must map to a non-negative safe device-pixel value')
}

interface PointerSource {
  readonly hooks?: GhosttyWebGpuTerminalPointerHooks
  readonly selectionModifier?: GhosttyWebGpuTerminalFromSessionOptions['selectionModifier']
  readonly touchMomentum?: boolean
  readonly scrollbarOptions?: GhosttyWebGpuTerminalFromSessionOptions['scrollbar']
  scrollBy(lines: number): unknown
  readonly pointer: TerminalPointerSession
  scrollbar(): TerminalScrollbarController | undefined
  readonly input: Pick<TerminalHostInput, 'releaseText' | 'touchMenu' | 'disabled' | 'capture'>
  readonly execution:
    | Pick<LocalTerminalExecution, PointerIntent>
    | Pick<WorkerTerminalExecution, PointerIntent>
  elements(): TerminalElements | undefined
  layoutCommitted(): boolean
  onError(cause: unknown, operation: string): void
  wakeHandoff(): void
}

type PointerIntent =
  | 'kind'
  | 'alternateScreen'
  | 'scrollbar'
  | 'linkProjection'
  | 'links'
  | 'scroll'
  | 'selectionGesture'
  | 'selectionIdentity'
  | 'submittedFrame'
  | 'textFrame'

export class TerminalHostPointer {
  readonly scrollbarWidth: number
  private readonly touchHistory?: TerminalPointerControllerOptions['touchHistory']
  private bidiMapper?: RowBidiMapper
  private links?: DomLinkController
  private pointer?: TerminalPointerController
  private selection?: TerminalSelectionController
  private cachedPointerLayout?: {
    readonly canvas: HTMLCanvasElement
    readonly summary: TerminalSubmittedSnapshot
    readonly layout: CommittedPointerLayout
  }

  constructor(
    private readonly source: PointerSource,
    private readonly linkActivationModifier: GhosttyWebGpuTerminalFromSessionOptions['linkActivationModifier'],
  ) {
    const { scrollbarOptions, execution, pointer } = source
    this.scrollbarWidth = scrollbarOptions === false ? 0 : scrollbarWidth(scrollbarOptions?.width)
    if (source.touchMomentum)
      this.touchHistory = {
        snapshot: () => {
          if (execution.alternateScreen || pointer.mouseTracking()) return
          return execution.scrollbar
        },
        scrollBy: source.scrollBy,
      }
  }

  createScrollbar(
    elements: TerminalElements,
    initialWidth?: number,
  ): TerminalScrollbarController | undefined {
    const options = this.source.scrollbarOptions
    if (options === false) return
    return createTerminalScrollbar({
      actions: this.source.execution.scroll,
      clock: options?.clock,
      fadeDelayMs: options?.fadeDelayMs,
      minThumbSize: options?.minThumbSize,
      onError: (cause, operation) => this.source.onError(cause, `scrollbar.${operation}`),
      root: elements.root,
      signal: elements.signal,
      snapshot: this.source.execution.scrollbar,
      width: initialWidth ?? this.scrollbarWidth,
    })
  }

  // Surface focus and touch gestures use these capture listeners even without a scrollbar.
  listen(elements: TerminalElements): void {
    const options = { capture: true, signal: elements.signal }
    elements.root.addEventListener('pointerdown', this.handleScrollbarPointerDown, options)
    elements.root.addEventListener('mousedown', this.handleCanvasMouseDown, options)
    elements.root.addEventListener('pointermove', this.handleScrollbarPointerMove, options)
    elements.root.addEventListener('pointerup', this.handleScrollbarPointerUp, options)
    elements.root.addEventListener('pointercancel', this.handleScrollbarPointerUp, options)
    elements.root.addEventListener('lostpointercapture', this.handleRootLostPointerCapture, {
      signal: elements.signal,
    })
    elements.root.addEventListener('wheel', this.handleScrollbarWheel, {
      ...options,
      passive: false,
    })
  }

  private isSurfaceTarget(target: EventTarget | null): boolean {
    const elements = this.source.elements()
    return elements !== undefined && (target === elements.canvas || target === elements.root)
  }

  private readonly handleCanvasMouseDown = (event: MouseEvent): void => {
    if (!this.isSurfaceTarget(event.target)) return
    // iOS sends compatibility mousedown after a cancelled touch pointerdown; its default blurs input.
    event.preventDefault()
  }

  private readonly handleScrollbarPointerDown = (event: PointerEvent): void => {
    if (this.blockRejectedPointerEvent(event)) return this.stopMomentum()
    if (this.source.input.touchMenu?.contains(event)) return this.stopMomentum()
    if (this.source.scrollbar()?.consumePointerDown(event)) return this.stopMomentum()
    if (!isTouch(event) || !this.isSurfaceTarget(event.target)) this.stopMomentum()
    // Programs that read the mouse may move their cursor.
    this.source.input.releaseText()
    const elements = this.source.elements()
    if (!elements) return
    if (isTouch(event)) {
      // Android Chrome blurs the textarea before dispatching a touch contextmenu.
      if (
        this.source.input.touchMenu &&
        event.isPrimary &&
        this.isSurfaceTarget(event.target) &&
        elements.textarea.matches(':focus')
      )
        event.preventDefault()
      if (event.target === elements.root) this.pointer?.handleRootTouchDown(event)
      return
    }
    if (!this.isSurfaceTarget(event.target)) return
    elements.textarea.focus({ preventScroll: true })
  }

  private readonly handleScrollbarPointerMove = (event: PointerEvent): void => {
    if (this.blockRejectedPointerEvent(event)) {
      this.pointer?.cancelRootTouch(event.pointerId)
      return
    }
    if (this.source.scrollbar()?.consumePointerMove(event)) return
    this.pointer?.handleRootTouchMove(event)
  }

  private readonly handleScrollbarPointerUp = (event: PointerEvent): void => {
    if (this.blockRejectedPointerEvent(event)) {
      this.pointer?.cancelRootTouch(event.pointerId)
      return
    }
    if (this.source.scrollbar()?.consumePointerUp(event)) return
    if (event.type === 'pointercancel') {
      this.pointer?.cancelRootTouch(event.pointerId)
      return
    }
    this.pointer?.handleRootTouchUp(event)
  }

  private readonly handleRootLostPointerCapture = (event: PointerEvent): void => {
    if (event.target !== this.source.elements()?.root) return
    this.pointer?.cancelRootTouch(event.pointerId)
  }

  private readonly handleScrollbarWheel = (event: WheelEvent): void => {
    this.stopMomentum()
    if (this.blockRejectedPointerEvent(event)) return
    const scrollbar = this.source.scrollbar()
    if (!scrollbar || scrollbar.consumeWheel(event)) return
    if (event.target !== this.source.elements()?.canvas) return
    scrollbar.notifyActivity()
  }

  private blockRejectedPointerEvent(event: PointerEvent | WheelEvent): boolean {
    if (this.evaluatePointerEvent(event)) return false
    event.stopPropagation()
    return true
  }

  private evaluatePointerEvent(event: PointerEvent | WheelEvent): boolean {
    if (event.type === 'wheel' && !this.invokeCustomWheelEvent(event as WheelEvent)) return false
    return this.invokeAllowPointerEvent(event)
  }

  private invokeCustomWheelEvent(event: WheelEvent): boolean {
    const predicate = this.source.hooks?.customWheelEvent
    if (!predicate) return true
    try {
      return predicate(event) !== false
    } catch (cause) {
      event.stopPropagation()
      throw cause
    }
  }

  private invokeAllowPointerEvent(event: PointerEvent | WheelEvent): boolean {
    const predicate = this.source.hooks?.allowPointerEvent
    if (!predicate) return true
    try {
      return predicate(event) !== false
    } catch (cause) {
      this.source.onError(cause, 'pointer.allowPointerEvent')
      return false
    }
  }

  get owner() {
    return this.pointer?.owner ?? TerminalPointerOwner.none
  }

  get pressedButtonCount(): number {
    return this.pointer?.pressedButtonCount ?? 0
  }

  get hasPendingResolution(): boolean {
    return this.links?.hasPendingResolution === true
  }

  get hasMomentum(): boolean {
    return this.pointer?.hasMomentum === true
  }

  stopMomentum(): void {
    this.pointer?.stopMomentum()
  }

  get hasPendingAutoscroll(): boolean {
    return this.selection?.hasPendingAutoscroll === true
  }

  get needsFrame(): boolean {
    return this.links?.needsFrame ?? false
  }

  get canAdoptCanvas(): boolean {
    return this.owner === TerminalPointerOwner.none && !this.links?.hasActivePointerActivation
  }

  attach(elements: TerminalElements, bidiMapper: RowBidiMapper | undefined): void {
    this.bidiMapper = bidiMapper
    this.installPointer(elements)
    this.installLinks(elements)
  }

  cancel(): void {
    this.pointer?.cancel()
  }

  cancelSelection(): void {
    this.pointer?.cancelSelection()
  }

  focusNextLink(): Promise<boolean> {
    return this.links?.focusNextLink() ?? Promise.resolve(false)
  }

  acceptFrame(snapshot: RendererTextFrameSnapshot): void {
    this.source.input.touchMenu?.refresh?.()
    if (this.needsFrame && snapshot.rows.length > 0) {
      this.updateLinkFrame(snapshot)
      return
    }
    this.invalidateLinks()
  }

  private refreshSelectionProjection(
    previous: TerminalSelectionProjection,
  ): TerminalSelectionProjection | undefined {
    const layout = this.committedPointerLayout()
    if (!layout || !previous.client) return undefined
    return projectPointerPosition(
      { clientX: previous.client.x, clientY: previous.client.y },
      layout,
    ).selection
  }

  private installPointer(elements: TerminalElements): void {
    const { input, pointer: session, execution } = this.source
    const menu = input.touchMenu
    if (menu) {
      // Safari can select adjacent page text across the canvas and intercept the next tap.
      elements.canvas.style.setProperty('-webkit-user-select', 'none')
      elements.canvas.style.userSelect = 'none'
      elements.canvas.style.setProperty('-webkit-touch-callout', 'none')
    }
    const selection = createTerminalSelectionController({
      getIdentity:
        this.source.execution.kind === 'async'
          ? () => this.source.execution.selectionIdentity
          : undefined,
      getProjection: (previous) => this.refreshSelectionProjection(previous),
      onError: (cause, operation) => this.source.onError(cause, operation),
      session: this.source.execution.selectionGesture,
      view: owningWindow(elements.canvas),
    })
    let pointer: TerminalPointerController
    try {
      pointer = createTerminalPointerController({
        canvas: elements.canvas,
        getLayout: () => this.committedPointerLayout(),
        onError: (cause, operation) => this.source.onError(cause, operation),
        onTouchScroll: () => this.source.scrollbar()?.notifyActivity(),
        touchHistory: this.touchHistory,
        onTouchMenu:
          menu &&
          ((event, release) =>
            menu.open(event, release, {
              execution,
              bidi: this.bidiMapper,
              layout: () => this.committedPointerLayout(),
              onError: (cause, operation) => this.source.onError(cause, operation),
            })),
        touchLinkRange: (pointerId) => {
          const hit = this.links?.touchHit(pointerId)
          const frame = execution.submittedFrame
          if (!hit || !frame) return undefined
          const first = hit.viewportRanges?.[0]
          const last = hit.viewportRanges?.at(-1)
          const offset = frame.scrollbar.offset
          return {
            start: { x: first?.start ?? hit.range.start, y: offset + (first?.row ?? hit.row) },
            end: { x: last?.end ?? hit.range.end, y: offset + (last?.row ?? hit.row) },
          }
        },
        shouldSelectWord: (point, layout) => this.shouldSelectWord(point, layout),
        onTouchTap: () => {
          const pending = this.links?.pendingTouchLink
          const link = pending && { pending, current: input.capture() }
          elements.textarea.focus({ preventScroll: true })
          return link
        },
        onOwnerChange: (owner) => {
          if (owner === TerminalPointerOwner.none) this.source.wakeHandoff()
        },
        root: elements.root,
        selection,
        session: {
          ...session,
          mouseTracking: () => session.mouseTracking() && !input.disabled,
          // Alternate scrolling encodes arrows. Scroll history directly when input is off.
          scrollWheel: (delta) =>
            input.disabled ? execution.scroll.scrollBy(delta) : session.scrollWheel(delta),
        },
        selectionModifier: this.source.selectionModifier,
        signal: elements.signal,
      })
    } catch (cause) {
      selection.dispose()
      throw cause
    }
    this.selection = selection
    this.pointer = pointer
  }

  private shouldSelectWord(
    point: TerminalPointerProjection,
    layout: CommittedPointerLayout,
  ): boolean {
    if (!physicalPointInsideGrid(point.raw, layout)) return false
    const { x: column, y } = point.selection.viewport
    const row = this.source.execution.textFrame()?.rows.find((line) => line.y === y)
    if (!row) return false
    const x = this.bidiMapper?.textMap(row).visualToLogical[column] ?? column
    if (!row.continuations[x] && !row.cells[x]?.trim()) return false
    const frame = this.source.execution.submittedFrame
    if (!frame?.selection) return true
    const { start, end, rectangle } = frame.selection
    const line = frame.scrollbar.offset + y
    if (line < start.y || line > end.y) return true
    if ((rectangle || line === start.y) && x < start.x) return true
    return (rectangle || line === end.y) && x > end.x
  }

  private installLinks(elements: TerminalElements): void {
    const links = createDomLinkController({
      bidiMapper: this.bidiMapper,
      getFrame: () =>
        this.source.execution.linkProjection ? this.source.execution.textFrame() : undefined,
      getProjection: () => this.source.execution.linkProjection,
      activationModifier: this.linkActivationModifier,
      isTouchTap: (event) => this.pointer?.isTouchTap(event) === true,
      canvas: elements.canvas,
      getLayout: () => this.committedPointerLayout(),
      onActivationChange: (active) => {
        if (!active) this.source.wakeHandoff()
      },
      onError: (cause, operation) => this.source.onError(cause, `link.${operation}`),
      root: elements.root,
      session: this.source.execution.links,
      signal: elements.signal,
    })
    this.links = links
  }

  private disposePointerController(): void {
    const pointer = this.pointer
    this.pointer = undefined
    this.selection = undefined
    invokeCleanup(
      () => pointer?.dispose(),
      (cause) => this.source.onError(cause, 'pointer.dispose'),
    )
  }

  dispose(): void {
    const links = this.links
    this.links = undefined
    invokeCleanup(
      () => links?.dispose(),
      (cause) => this.source.onError(cause, 'link.dispose'),
    )
    this.disposePointerController()
    this.cachedPointerLayout = undefined
  }

  replaceCanvas(elements: TerminalElements, replacement?: HTMLCanvasElement): HTMLCanvasElement {
    elements.signal.throwIfAborted()
    if (!elements.replaceCanvas) throw new Error('Terminal elements cannot replace their canvas')
    const active = elements.root.ownerDocument.activeElement
    const preserveLinks = replacement !== undefined && this.links !== undefined
    const restoreFocus =
      active === elements.canvas ||
      (!preserveLinks &&
        active?.classList.contains('ghostty-webgpu-link') === true &&
        elements.root.contains(active))
    const rebindPointer = this.pointer !== undefined
    const rebindLinks = this.links !== undefined
    if (preserveLinks) this.disposePointerController()
    else this.dispose()
    if (replacement) elements.adoptCanvas?.(replacement)
    else elements.replaceCanvas()
    const canvas = elements.canvas
    if (this.source.execution.kind === 'sync') {
      if (rebindPointer) this.installPointer(elements)
      if (preserveLinks) this.links?.rebindCanvas(canvas)
      else if (rebindLinks) this.installLinks(elements)
    }
    if (restoreFocus) elements.textarea.focus({ preventScroll: true })
    return canvas
  }

  invalidateLinks(): void {
    this.links?.invalidate()
  }

  refreshLinks(): void {
    this.invalidateLinks()
    if (!(this.links?.needsFrame ?? false)) return
    const snapshot = this.source.execution.textFrame()
    if (!snapshot) return
    this.updateLinkFrame(snapshot)
  }

  updateLinkFrame(snapshot: RendererTextFrameSnapshot): void {
    const links = this.links
    const layout = this.committedPointerLayout()
    if (!links || !layout) return
    links.updateFrame(snapshot)
  }

  private committedPointerLayout(): CommittedPointerLayout | undefined {
    const elements = this.source.elements()
    if (!elements || !this.source.layoutCommitted()) return undefined
    const summary = this.source.execution.submittedFrame
    if (!summary) return undefined
    const cached = this.cachedPointerLayout
    if (cached && cached.canvas === elements.canvas && cached.summary === summary) {
      return cached.layout
    }
    const grid = summary.grid
    const font = summary.font
    const ratio = font.pixelRatio
    const padding = summary.padding
    const paddingBottom = physicalPadding(padding.bottom, ratio)
    const paddingLeft = physicalPadding(padding.left, ratio)
    const paddingRight = physicalPadding(padding.right, ratio)
    const paddingTop = physicalPadding(padding.top, ratio)
    const dimensions = Object.freeze({
      deviceCellHeight: font.deviceCellHeight,
      deviceCellWidth: font.deviceCellWidth,
      paddingBottom,
      paddingLeft,
      paddingRight,
      paddingTop,
      screenHeight: paddingTop + font.deviceCellHeight * grid.rows + paddingBottom,
      screenWidth: paddingLeft + font.deviceCellWidth * grid.columns + paddingRight,
    })
    const layout = Object.freeze({
      canvas: elements.canvas,
      grid: Object.freeze({ ...grid }),
      physical: dimensions,
    })
    this.cachedPointerLayout = { canvas: elements.canvas, layout, summary }
    return layout
  }
}
