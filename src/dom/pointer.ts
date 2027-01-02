import type { SelectionPressEvent } from '../core/selection.js'
import type { TerminalScrollbar } from '../core/types.js'
import type { TouchMenuController } from './touch/menu.js'
import type {
  TerminalModifiers,
  TerminalMouseAction,
  TerminalMouseButton,
  TerminalMouseGeometry,
  TerminalMouseInput,
} from '../term/types.js'
import { isTouch, TouchGesture } from './touch/gesture.js'
import type { TerminalSelectionController, TerminalSelectionProjection } from './selection.js'

export interface CommittedPointerLayout {
  readonly canvas: HTMLCanvasElement
  readonly grid: {
    readonly cellHeight: number
    readonly cellWidth: number
    readonly columns: number
    readonly pixelRatio: number
    readonly rows: number
  }
  readonly physical: {
    readonly deviceCellHeight: number
    readonly deviceCellWidth: number
    readonly paddingBottom: number
    readonly paddingLeft: number
    readonly paddingRight: number
    readonly paddingTop: number
    readonly screenHeight: number
    readonly screenWidth: number
  }
}

export interface RawPhysicalPointerPosition {
  readonly x: number
  readonly y: number
}

export interface TerminalPointerProjection {
  readonly clientCellHeight: number
  readonly mouse: {
    readonly geometry: TerminalMouseGeometry
    readonly x: number
    readonly y: number
  }
  readonly raw: RawPhysicalPointerPosition
  readonly selection: TerminalSelectionProjection
}

export interface TerminalPointerSession {
  mouse(input: TerminalMouseInput): Uint8Array | PromiseLike<Uint8Array>
  mouseTracking(): boolean
  resetMouseTracking(): void | PromiseLike<void>
  scrollWheel(delta: number): unknown
}

export interface TerminalPointerControllerOptions {
  readonly allowEvent?: (event: PointerEvent | WheelEvent) => boolean
  readonly canvas: HTMLCanvasElement
  readonly getLayout: () => CommittedPointerLayout | undefined
  readonly onError?: (cause: unknown, operation: string) => void
  readonly onOwnerChange?: (owner: TerminalPointerOwner) => void
  readonly onTouchMenu?: TouchMenuController['open']
  readonly touchLinkRange?: (pointerId: number) => SelectionPressEvent['initialRange']
  readonly shouldSelectWord?: (
    projection: TerminalPointerProjection,
    layout: CommittedPointerLayout,
  ) => boolean
  readonly onTouchScroll?: () => void
  readonly touchHistory?: {
    snapshot(): Readonly<TerminalScrollbar> | undefined
    scrollBy(lines: number): unknown
  }
  /** A pending link claim delays mouse reporting until the hit test settles. */
  readonly onTouchTap?: () =>
    | { readonly pending: Promise<boolean>; readonly current: () => boolean }
    | undefined
  readonly root?: HTMLElement
  readonly selection: TerminalSelectionController
  readonly selectionModifier?: (event: MouseEvent) => boolean
  readonly session: TerminalPointerSession
  readonly signal?: AbortSignal
}

/** Which gesture owns the active pointer sequence. */
export const TerminalPointerOwner = {
  mouse: 'mouse',
  none: 'none',
  selection: 'selection',
  touch: 'touch',
} as const
export type TerminalPointerOwner = (typeof TerminalPointerOwner)[keyof typeof TerminalPointerOwner]

export interface TerminalPointerController {
  readonly owner: TerminalPointerOwner
  readonly pressedButtonCount: number
  readonly wheelResidual: number
  readonly hasMomentum: boolean
  stopMomentum(): void
  isTouchTap(event: PointerEvent): boolean
  handleRootTouchDown(event: PointerEvent): void
  handleRootTouchMove(event: PointerEvent): void
  handleRootTouchUp(event: PointerEvent): void
  cancelRootTouch(pointerId: number): void
  cancel(): void
  /** Ends only a selection drag; mouse reporting and held buttons are left alone. */
  cancelSelection(): void
  dispose(): void
}

/** Where wheel input goes: mouse reporting or viewport scrolling. */
const WheelOwner = {
  mouse: TerminalPointerOwner.mouse,
  viewport: 'viewport',
} as const
type WheelOwner = (typeof WheelOwner)[keyof typeof WheelOwner]

/** `PointerEvent.button` on a move that changes no button. */
const noChangedButton = -1

const buttonByDomButton: readonly TerminalMouseButton[] = [
  'left',
  'middle',
  'right',
  // Back and forward. From here on the order matches Ghostty's for macOS.
  'eight',
  'nine',
  'six',
  'seven',
  'four',
  'five',
  'ten',
  'eleven',
]

const heldButtonPriority: readonly TerminalMouseButton[] = [
  'left',
  'right',
  'middle',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  'eleven',
  'unknown',
]

const domButtonsMask: Readonly<Partial<Record<TerminalMouseButton, number>>> = Object.freeze({
  eight: 8,
  left: 1,
  middle: 4,
  nine: 16,
  right: 2,
})

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value))
}

function viewportCoordinate(
  position: number,
  padding: number,
  cellSize: number,
  count: number,
): number {
  return clamp(Math.floor((position - padding) / cellSize), 0, count - 1)
}

function mouseGeometry(layout: CommittedPointerLayout): TerminalMouseGeometry {
  const physical = layout.physical
  return {
    cellHeight: physical.deviceCellHeight,
    cellWidth: physical.deviceCellWidth,
    paddingBottom: physical.paddingBottom,
    paddingLeft: physical.paddingLeft,
    paddingRight: physical.paddingRight,
    paddingTop: physical.paddingTop,
    screenHeight: physical.screenHeight,
    screenWidth: physical.screenWidth,
  }
}

export function physicalPointInsideGrid(
  point: RawPhysicalPointerPosition,
  layout: CommittedPointerLayout,
): boolean {
  const physical = layout.physical
  const right = physical.paddingLeft + physical.deviceCellWidth * layout.grid.columns
  const bottom = physical.paddingTop + physical.deviceCellHeight * layout.grid.rows
  if (point.x < physical.paddingLeft || point.x >= right) return false
  return point.y >= physical.paddingTop && point.y < bottom
}

export function projectPointerPosition(
  point: Pick<MouseEvent, 'clientX' | 'clientY'>,
  layout: CommittedPointerLayout,
): TerminalPointerProjection {
  const { physical, grid } = layout
  const bounds = layout.canvas.getBoundingClientRect()
  // The rendered box includes padding and any zoom or scale applied by the host.
  const scaleX = bounds.width > 0 ? physical.screenWidth / bounds.width : grid.pixelRatio
  const scaleY = bounds.height > 0 ? physical.screenHeight / bounds.height : grid.pixelRatio
  const raw = {
    x: (point.clientX - bounds.left) * scaleX,
    y: (point.clientY - bounds.top) * scaleY,
  }
  const viewport = {
    x: viewportCoordinate(
      raw.x,
      physical.paddingLeft,
      physical.deviceCellWidth,
      layout.grid.columns,
    ),
    y: viewportCoordinate(raw.y, physical.paddingTop, physical.deviceCellHeight, layout.grid.rows),
  }
  return {
    clientCellHeight: physical.deviceCellHeight / scaleY,
    mouse: { geometry: mouseGeometry(layout), x: raw.x, y: raw.y },
    raw,
    selection: {
      client: { x: point.clientX, y: point.clientY },
      geometry: {
        cellWidth: physical.deviceCellWidth,
        columns: layout.grid.columns,
        paddingLeft: physical.paddingLeft,
        screenHeight: physical.screenHeight,
      },
      position: raw,
      viewport,
    },
  }
}

function terminalButton(button: number): TerminalMouseButton {
  return buttonByDomButton[button] ?? 'unknown'
}

function modifierState(event: MouseEvent, name: string): boolean {
  return event.getModifierState(name)
}

function terminalModifiers(event: MouseEvent): TerminalModifiers | undefined {
  const modifiers: {
    alt?: 'unknown'
    capsLock?: boolean
    control?: 'unknown'
    numLock?: boolean
    shift?: 'unknown'
    super?: 'unknown'
  } = {}
  if (event.altKey) modifiers.alt = 'unknown'
  if (event.ctrlKey) modifiers.control = 'unknown'
  if (event.shiftKey) modifiers.shift = 'unknown'
  if (event.metaKey) modifiers.super = 'unknown'
  if (modifierState(event, 'CapsLock')) modifiers.capsLock = true
  if (modifierState(event, 'NumLock')) modifiers.numLock = true
  if (Object.keys(modifiers).length === 0) return undefined
  return modifiers
}

function isMacPlatform(view: Window): boolean {
  const platform = (view.navigator.platform || view.navigator.userAgent).toLowerCase()
  return /mac|iphone|ipad|ipod/u.test(platform)
}

function defaultSelectionModifier(view: Window): (event: MouseEvent) => boolean {
  const mac = isMacPlatform(view)
  return (event) =>
    event.shiftKey || (mac && event.altKey && pressedInButtons('left', event.buttons) === true)
}

function isRectangleSelection(event: MouseEvent, view: Window, tracking: boolean): boolean {
  if (!event.altKey) return false
  // Option alone is the override during reporting. Shift+Option still selects a rectangle.
  if (isMacPlatform(view)) return !tracking || event.shiftKey
  return event.ctrlKey || event.metaKey
}

function pressedInButtons(button: TerminalMouseButton, buttons: number): boolean | undefined {
  const mask = domButtonsMask[button]
  if (mask === undefined) return undefined
  return (buttons & mask) !== 0
}

function heldButton(buttons: ReadonlySet<TerminalMouseButton>): TerminalMouseButton | null {
  for (const button of heldButtonPriority) {
    if (buttons.has(button)) return button
  }
  return null
}

function wholeWheelLines(value: number): number {
  if (value < 0) return Math.ceil(value)
  return Math.floor(value)
}

function wheelButton(lines: number, horizontal: boolean): TerminalMouseButton {
  if (horizontal) return lines < 0 ? 'six' : 'seven'
  return lines < 0 ? 'four' : 'five'
}

function wheelSteps(delta: number, mode: number, cell: number, page: number): number {
  if (mode === WheelEvent.DOM_DELTA_LINE) return delta
  if (mode === WheelEvent.DOM_DELTA_PAGE) return delta * page
  return delta / cell
}

function isSidewaysWheel(event: WheelEvent): boolean {
  // Browsers can deliver a vertical wheel held with Shift as horizontal motion.
  return event.deltaY === 0 && !event.shiftKey
}

function wheelLayoutSignature(layout: CommittedPointerLayout): string {
  const { cellHeight, cellWidth, rows, columns } = layout.grid
  return `${cellHeight}:${rows}:${cellWidth}:${columns}`
}

class PointerRoutingController implements TerminalPointerController {
  private activePointerId: number | undefined
  private readonly allowEvent?: (event: PointerEvent | WheelEvent) => boolean
  private readonly canvas: HTMLCanvasElement
  private captureTarget: Element | undefined
  private disposed = false
  private readonly getLayout: () => CommittedPointerLayout | undefined
  private lastModifiers: TerminalModifiers | undefined
  private lastProjection: TerminalPointerProjection | undefined
  private readonly onError?: (cause: unknown, operation: string) => void
  private readonly onOwnerChange?: (owner: TerminalPointerOwner) => void
  private ownerValue: TerminalPointerOwner = TerminalPointerOwner.none
  private readonly pressedButtons = new Set<TerminalMouseButton>()
  private readonly selection: TerminalSelectionController
  private readonly selectionModifier: (event: MouseEvent) => boolean
  private readonly session: TerminalPointerSession
  private readonly signal?: AbortSignal
  private readonly onTouchMenu?: TerminalPointerControllerOptions['onTouchMenu']
  private readonly touchLinkRange?: TerminalPointerControllerOptions['touchLinkRange']
  private readonly shouldSelectWord?: TerminalPointerControllerOptions['shouldSelectWord']
  private readonly onTouchScroll?: () => void
  private readonly onTouchTap?: TerminalPointerControllerOptions['onTouchTap']
  private readonly root?: HTMLElement
  private touch?: TouchGesture
  private readonly touchHistory?: TerminalPointerControllerOptions['touchHistory']
  private momentumFrame?: number
  private readonly view: Window
  private wheelLayout = ''
  private wheelOwner: WheelOwner | undefined
  private wheelResidualValue = 0
  private horizontalResidual = 0

  constructor(options: TerminalPointerControllerOptions) {
    this.allowEvent = options.allowEvent
    this.canvas = options.canvas
    const view = options.canvas.ownerDocument.defaultView
    if (!view) throw new TypeError('Terminal pointer canvas must belong to a Window')
    this.view = view
    this.selectionModifier = options.selectionModifier ?? defaultSelectionModifier(view)
    this.getLayout = options.getLayout
    this.onError = options.onError
    this.onOwnerChange = options.onOwnerChange
    this.onTouchMenu = options.onTouchMenu
    this.touchLinkRange = options.touchLinkRange
    this.shouldSelectWord = options.shouldSelectWord
    this.onTouchScroll = options.onTouchScroll
    this.touchHistory = options.touchHistory
    this.onTouchTap = options.onTouchTap
    this.root = options.root
    this.selection = options.selection
    this.session = options.session
    this.signal = options.signal
    if (options.signal?.aborted) {
      this.disposed = true
      this.disposeSelectionSafely()
      return
    }
    this.attach()
  }

  get owner(): TerminalPointerOwner {
    return this.ownerValue
  }

  get pressedButtonCount(): number {
    return this.pressedButtons.size
  }

  isTouchTap(event: PointerEvent): boolean {
    return this.touch?.isTap(event) === true
  }

  handleRootTouchDown(event: PointerEvent): void {
    if (this.disposed || !this.root) return
    const root = this.root
    this.runDomHandler('pointer.pointerdown', () => {
      if (!this.eventAllowed(event) || !isTouch(event)) return
      this.beginTouch(event, root)
    })
  }

  handleRootTouchMove(event: PointerEvent): void {
    if (this.disposed || !this.isRootTouch(event.pointerId)) return
    this.runDomHandler('pointer.pointermove', () => {
      if (!this.eventAllowed(event)) {
        this.cancel()
        return
      }
      if (isTouch(event)) this.moveTouch(event)
    })
  }

  handleRootTouchUp(event: PointerEvent): void {
    if (this.disposed || !this.isRootTouch(event.pointerId)) return
    this.runDomHandler('pointer.pointerup', () => {
      if (!this.eventAllowed(event)) {
        this.cancel()
        return
      }
      this.endTouch(event)
    })
  }

  cancelRootTouch(pointerId: number): void {
    if (this.disposed || !this.isRootTouch(pointerId)) return
    this.cancelSafely('pointer.pointercancel')
  }

  get wheelResidual(): number {
    return this.wheelResidualValue
  }

  cancel(): void {
    if (this.disposed) return
    this.cancelSafely('pointer.cancel')
  }

  cancelSelection(): void {
    if (this.disposed || this.ownerValue !== TerminalPointerOwner.selection) return
    const pointerId = this.activePointerId
    this.finishPointer(pointerId)
    try {
      this.selection.cancel()
    } catch (cause) {
      this.reportError(cause, 'pointer.cancelSelection')
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.detach()
    this.cancelSafely('pointer.dispose')
    this.disposeSelectionSafely()
    this.disposed = true
  }

  private readonly handleAbort = (): void => this.dispose()

  private readonly handleBlur = (): void => this.cancel()

  private readonly handleLostPointerCapture = (event: PointerEvent): void => {
    if (event.pointerId !== this.activePointerId || this.isRootTouch(event.pointerId)) return
    this.cancelSafely('pointer.lostpointercapture')
  }

  private readonly handlePointerCancel = (event: PointerEvent): void => {
    if (event.pointerId !== this.activePointerId || this.isRootTouch(event.pointerId)) return
    this.cancelSafely('pointer.pointercancel')
  }

  private readonly handlePointerDown = (event: PointerEvent): void =>
    this.runDomHandler('pointer.pointerdown', () => this.pointerDown(event))

  private readonly handlePointerMove = (event: PointerEvent): void =>
    this.runDomHandler('pointer.pointermove', () => this.pointerMove(event))

  private readonly handlePointerUp = (event: PointerEvent): void =>
    this.runDomHandler('pointer.pointerup', () => this.pointerUp(event))

  private readonly handleWheel = (event: WheelEvent): void =>
    this.runDomHandler('pointer.wheel', () => this.wheel(event))

  // A second finger can land outside the canvas, including on the scrollbar.
  private readonly handleAdditionalTouch = (event: PointerEvent): void => {
    if (isTouch(event) && event.pointerId !== this.activePointerId) this.cancel()
  }

  private isRootTouch(pointerId?: number): boolean {
    if (this.root === undefined || this.captureTarget !== this.root) return false
    if (this.ownerValue !== TerminalPointerOwner.touch) return false
    return pointerId === undefined || pointerId === this.activePointerId
  }

  private beginTouch(event: PointerEvent, target: Element = this.canvas): void {
    const braking = this.hasMomentum
    this.stopMomentum()
    if (!event.isPrimary || this.activePointerId !== undefined) return
    this.touch = new TouchGesture(
      event,
      this.view,
      () => this.runDomHandler('pointer.hold', () => this.holdTouch(event)),
      this.touchHistory?.snapshot() !== undefined,
      braking,
    )
    this.activePointerId = event.pointerId
    this.captureTarget = target
    this.setOwner(TerminalPointerOwner.touch)
    this.view.addEventListener('pointerdown', this.handleAdditionalTouch, {
      capture: true,
      passive: true,
    })
    this.capture(event.pointerId, target)
  }

  private holdTouch(event: PointerEvent): void {
    if (this.isRootTouch() || this.touch?.start !== event) return
    const layout = this.getLayout()
    if (!layout) return
    const projection = projectPointerPosition(event, layout)
    if (this.shouldSelectWord?.(projection, layout) === false) return
    this.setOwner(TerminalPointerOwner.selection)
    this.selection.press(projection.selection, true, this.touchLinkRange?.(event.pointerId))
  }

  private clearTouch(): void {
    if (!this.touch) return
    this.touch.dispose()
    this.touch = undefined
    this.view.removeEventListener('pointerdown', this.handleAdditionalTouch, true)
  }

  private moveTouch(event: PointerEvent): void {
    const touch = this.touch
    if (!touch || event.pointerId !== this.activePointerId) return
    touch.update(event)
    const layout = this.getLayout()
    if (!layout || touch !== this.touch) return
    const projection = projectPointerPosition(event, layout)
    if (touch.holding && !this.isRootTouch()) {
      if (!touch.dragging) return
      if (this.ownerValue === TerminalPointerOwner.touch)
        this.beginSelection(touch.start, projectPointerPosition(touch.start, layout))
      if (this.touch === touch)
        this.selection.drag(projection.selection, {
          captured: this.hasCapture(event.pointerId),
          rectangle: false,
        })
      return
    }
    if (this.touchHistory && !this.touchHistory.snapshot()) touch.stopMomentum()
    const lines = touch.takeLines(event, projection.clientCellHeight)
    if (!lines) return
    const owner = this.routesToMouse(event) ? WheelOwner.mouse : WheelOwner.viewport
    if (owner === WheelOwner.viewport) this.onTouchScroll?.()
    this.routeWheelLines(lines, owner, projection, terminalModifiers(event), false)
  }

  private endTouch(event: PointerEvent): void {
    const touch = this.touch
    touch?.update(event)
    if (!touch || touch !== this.touch) return
    const rootTouch = this.isRootTouch(event.pointerId)
    if (touch.dragging && (rootTouch || !touch.holding)) {
      this.startMomentum(touch, event)
      return this.finishPointer(event.pointerId)
    }
    if (touch.holding) {
      const release = this.selection.release(this.projectionFor(event)?.selection)
      if (touch !== this.touch) return
      this.finishPointer(event.pointerId)
      if (!this.disposed) this.observe(this.onTouchMenu?.(event, release), 'pointer.touchMenu')
      return
    }
    const tap = touch.isTap(event)
    this.finishPointer(event.pointerId)
    if (!tap || event.defaultPrevented) return
    const pendingLink = this.onTouchTap?.()
    if (rootTouch || this.disposed || !this.routesToMouse(event)) return
    const projection = this.projectionFor(event)
    if (!projection) return
    const report = (claimed: boolean) => {
      if (
        claimed ||
        this.disposed ||
        pendingLink?.current() === false ||
        !this.routesToMouse(event)
      )
        return
      const modifiers = terminalModifiers(event)
      this.emitMouse('press', 'left', projection, modifiers, true)
      this.emitMouse('release', 'left', projection, modifiers, false)
    }
    if (pendingLink) this.observe(pendingLink.pending.then(report), 'pointer.mouse')
    else report(false)
  }

  get hasMomentum(): boolean {
    return this.momentumFrame !== undefined
  }

  stopMomentum(): void {
    this.touch?.stopMomentum()
    if (this.momentumFrame === undefined) return
    this.view.cancelAnimationFrame(this.momentumFrame)
    this.momentumFrame = undefined
  }

  private availableRows(direction: number): number {
    const bar = this.touchHistory?.snapshot()
    if (!bar) return 0
    return direction < 0 ? bar.offset : bar.total - bar.length - bar.offset
  }

  private startMomentum(touch: TouchGesture, event: PointerEvent): void {
    const history = this.touchHistory
    if (!history) return
    const flick = touch.flick(event)
    if (!flick || !this.availableRows(flick.total)) return
    const start = this.view.performance.now()
    let sent = 0
    const step = async (now: number, frame: number) => {
      const remaining = this.availableRows(flick.total)
      const lines = flick.linesAt(now - start) - sent
      if (lines && remaining) {
        sent += lines
        this.onTouchScroll?.()
        await history.scrollBy(lines)
      }
      // A scroll listener or input arriving during a worker round trip can interrupt the flick.
      if (this.momentumFrame !== frame) return
      if (sent === flick.total || Math.abs(lines) >= remaining) return this.stopMomentum()
      this.momentumFrame = this.view.requestAnimationFrame(advance)
    }
    const advance = (now: number) => {
      const frame = this.momentumFrame
      if (frame === undefined) return
      void step(now, frame).catch((cause: unknown) => {
        if (this.momentumFrame === frame) this.stopMomentum()
        this.reportError(cause, 'pointer.scroll')
      })
    }
    this.momentumFrame = this.view.requestAnimationFrame(advance)
  }

  private pointerDown(event: PointerEvent): void {
    if (!this.eventAllowed(event)) return
    if (isTouch(event)) return this.beginTouch(event)
    if (!this.canUsePointer(event.pointerId)) return
    const projection = this.projectionFor(event)
    if (!projection) return
    if (this.routesToMouse(event)) {
      this.beginMousePress(event, projection)
      event.preventDefault()
      return
    }
    if (event.button !== 0) return
    this.beginSelection(event, projection)
    event.preventDefault()
  }

  private pointerMove(event: PointerEvent): void {
    if (this.isRootTouch(event.pointerId)) return
    if (!this.eventAllowed(event)) {
      if (event.pointerId === this.activePointerId) this.cancel()
      return
    }
    if (isTouch(event)) return this.moveTouch(event)
    if (!this.canUsePointer(event.pointerId)) return
    const projection = this.projectionFor(event)
    if (!projection) return
    if (this.ownerValue === TerminalPointerOwner.mouse) {
      this.moveMouseOwner(event, projection)
      event.preventDefault()
      return
    }
    if (this.ownerValue === TerminalPointerOwner.selection) {
      this.moveSelectionOwner(event, projection)
      event.preventDefault()
      return
    }
    if (!this.routesToMouse(event)) return
    this.emitMouse('motion', null, projection, terminalModifiers(event))
    event.preventDefault()
  }

  private pointerUp(event: PointerEvent): void {
    if (event.pointerId !== this.activePointerId || this.isRootTouch(event.pointerId)) return
    if (!this.eventAllowed(event)) {
      this.cancel()
      return
    }
    if (this.touch) return this.endTouch(event)
    const projection = this.projectionFor(event)
    if (!projection) {
      this.cancel()
      return
    }
    if (this.ownerValue === TerminalPointerOwner.mouse) this.releaseMouseButton(event, projection)
    if (this.ownerValue === TerminalPointerOwner.selection) this.releaseSelection(projection)
    event.preventDefault()
  }

  private wheel(event: WheelEvent): void {
    if (!this.eventAllowed(event)) return
    const layout = this.getLayout()
    if (!layout) return
    const projection = projectPointerPosition(event, layout)
    const owner: WheelOwner = this.routesToMouse(event) ? WheelOwner.mouse : WheelOwner.viewport
    this.alignActiveOwnerForWheel(owner)
    this.prepareWheelOwner(owner, layout)
    const { cellHeight, cellWidth, rows, columns } = layout.grid
    const y = isSidewaysWheel(event) ? 0 : event.deltaY || event.deltaX
    const vertical = this.wheelResidualValue + wheelSteps(y, event.deltaMode, cellHeight, rows)
    const lines = wholeWheelLines(vertical)
    this.wheelResidualValue = vertical - lines
    let across = 0
    if (owner === WheelOwner.mouse && event.deltaX !== 0) {
      const horizontal =
        this.horizontalResidual + wheelSteps(event.deltaX, event.deltaMode, cellWidth, columns)
      across = wholeWheelLines(horizontal)
      this.horizontalResidual = horizontal - across
    }
    if (lines !== 0 || across !== 0) {
      const modifiers = terminalModifiers(event)
      if (lines !== 0) this.routeWheelLines(lines, owner, projection, modifiers, false)
      if (across !== 0) this.routeWheelLines(across, owner, projection, modifiers, true)
    }
    event.preventDefault()
  }

  private attach(): void {
    this.canvas.addEventListener('pointerdown', this.handlePointerDown)
    this.canvas.addEventListener('pointermove', this.handlePointerMove)
    this.canvas.addEventListener('pointerup', this.handlePointerUp)
    this.canvas.addEventListener('pointercancel', this.handlePointerCancel)
    this.canvas.addEventListener('lostpointercapture', this.handleLostPointerCapture)
    this.canvas.addEventListener('wheel', this.handleWheel, { passive: false })
    this.view.addEventListener('blur', this.handleBlur)
    this.signal?.addEventListener('abort', this.handleAbort, { once: true })
  }

  private detach(): void {
    this.canvas.removeEventListener('pointerdown', this.handlePointerDown)
    this.canvas.removeEventListener('pointermove', this.handlePointerMove)
    this.canvas.removeEventListener('pointerup', this.handlePointerUp)
    this.canvas.removeEventListener('pointercancel', this.handlePointerCancel)
    this.canvas.removeEventListener('lostpointercapture', this.handleLostPointerCapture)
    this.canvas.removeEventListener('wheel', this.handleWheel)
    this.view.removeEventListener('blur', this.handleBlur)
    this.signal?.removeEventListener('abort', this.handleAbort)
  }

  private projectionFor(
    event: PointerEvent,
    layout = this.getLayout(),
  ): TerminalPointerProjection | undefined {
    if (layout) {
      const projection = projectPointerPosition(event, layout)
      this.lastProjection = projection
      this.lastModifiers = terminalModifiers(event)
      return projection
    }
    if (this.ownerValue !== TerminalPointerOwner.none) this.cancel()
    return undefined
  }

  private canUsePointer(pointerId: number): boolean {
    return this.activePointerId === undefined || this.activePointerId === pointerId
  }

  private eventAllowed(event: PointerEvent | WheelEvent): boolean {
    return this.allowEvent?.(event) !== false
  }

  private routesToMouse(event: MouseEvent, tracking = this.session.mouseTracking()): boolean {
    return tracking && !this.selectionModifier(event)
  }

  private beginMousePress(event: PointerEvent, projection: TerminalPointerProjection): void {
    if (this.ownerValue === TerminalPointerOwner.selection) this.endSelectionForOwnerChange()
    this.setOwner(TerminalPointerOwner.mouse)
    this.activePointerId = event.pointerId
    const button = terminalButton(event.button)
    this.pressedButtons.add(button)
    this.capture(event.pointerId)
    this.emitMouse('press', button, projection, terminalModifiers(event))
  }

  private beginSelection(event: PointerEvent, projection: TerminalPointerProjection): void {
    if (this.ownerValue === TerminalPointerOwner.mouse) {
      this.endMouseForOwnerChange(projection, terminalModifiers(event))
    }
    this.setOwner(TerminalPointerOwner.selection)
    this.activePointerId = event.pointerId
    this.capture(event.pointerId)
    this.selection.press(projection.selection)
  }

  private moveMouseOwner(event: PointerEvent, projection: TerminalPointerProjection): void {
    if (!this.routesToMouse(event)) {
      this.changeMouseToSelection(event, projection)
      return
    }
    if (this.releaseMissingMouseButtons(event, projection)) return
    if (this.pressAddedMouseButton(event, projection)) return
    const modifiers = terminalModifiers(event)
    this.emitMouse('motion', heldButton(this.pressedButtons), projection, modifiers)
  }

  private moveSelectionOwner(event: PointerEvent, projection: TerminalPointerProjection): void {
    if (!pressedInButtons('left', event.buttons)) {
      this.releaseSelection(projection)
      return
    }
    const tracking = this.session.mouseTracking()
    if (this.routesToMouse(event, tracking)) {
      this.changeSelectionToMouse(event, projection)
      return
    }
    this.selection.drag(projection.selection, {
      captured: this.hasCapture(event.pointerId),
      rectangle: isRectangleSelection(event, this.view, tracking),
    })
  }

  private changeMouseToSelection(event: PointerEvent, projection: TerminalPointerProjection): void {
    const leftPressed =
      this.pressedButtons.has('left') || pressedInButtons('left', event.buttons) === true
    this.endMouseForOwnerChange(projection, terminalModifiers(event))
    if (!leftPressed) {
      this.finishPointer(event.pointerId)
      return
    }
    this.setOwner(TerminalPointerOwner.selection)
    this.selection.press(projection.selection)
  }

  private changeSelectionToMouse(event: PointerEvent, projection: TerminalPointerProjection): void {
    this.endSelectionForOwnerChange()
    this.setOwner(TerminalPointerOwner.mouse)
    this.pressedButtons.add('left')
    this.emitMouse('press', 'left', projection, terminalModifiers(event))
  }

  private endMouseForOwnerChange(
    projection: TerminalPointerProjection,
    modifiers: TerminalModifiers | undefined,
  ): void {
    this.synthesizeMouseReleases(projection, modifiers)
    this.observe(this.session.resetMouseTracking(), 'pointer.mouseReset')
    this.setOwner(TerminalPointerOwner.none)
  }

  private endSelectionForOwnerChange(): void {
    this.selection.cancel()
    this.observe(this.session.resetMouseTracking(), 'pointer.mouseReset')
    this.setOwner(TerminalPointerOwner.none)
  }

  /** Browsers report another button pressed during a hold as a move that names it. */
  private pressAddedMouseButton(
    event: PointerEvent,
    projection: TerminalPointerProjection,
  ): boolean {
    if (event.button === noChangedButton) return false
    const button = terminalButton(event.button)
    if (this.pressedButtons.has(button) || !pressedInButtons(button, event.buttons)) return false
    this.pressedButtons.add(button)
    this.emitMouse('press', button, projection, terminalModifiers(event))
    return true
  }

  private releaseMissingMouseButtons(
    event: PointerEvent,
    projection: TerminalPointerProjection,
  ): boolean {
    const missing = [...this.pressedButtons].filter(
      (button) => pressedInButtons(button, event.buttons) === false,
    )
    if (missing.length === 0) return false
    const modifiers = terminalModifiers(event)
    for (const button of missing) this.releaseTrackedButton(button, projection, modifiers)
    // A move that names a button reports only that change, not a drag.
    if (this.pressedButtons.size > 0) return event.button !== noChangedButton
    this.finishPointer(event.pointerId)
    return true
  }

  private releaseMouseButton(event: PointerEvent, projection: TerminalPointerProjection): void {
    const button = terminalButton(event.button)
    if (this.pressedButtons.has(button)) {
      this.releaseTrackedButton(button, projection, terminalModifiers(event))
    }
    if (this.pressedButtons.size > 0) return
    this.finishPointer(event.pointerId)
  }

  private releaseTrackedButton(
    button: TerminalMouseButton,
    projection: TerminalPointerProjection,
    modifiers: TerminalModifiers | undefined,
  ): void {
    this.pressedButtons.delete(button)
    this.emitMouse('release', button, projection, modifiers)
  }

  private releaseSelection(projection: TerminalPointerProjection): void {
    const pointerId = this.activePointerId
    this.selection.release(projection.selection)
    this.finishPointer(pointerId)
  }

  private synthesizeMouseReleases(
    projection: TerminalPointerProjection | undefined,
    modifiers: TerminalModifiers | undefined,
  ): void {
    const remaining = new Set(this.pressedButtons)
    this.pressedButtons.clear()
    if (!projection) return
    for (const button of remaining) {
      remaining.delete(button)
      this.emitMouse('release', button, projection, modifiers, remaining.size > 0)
    }
  }

  private runDomHandler(operation: string, handler: () => void): void {
    try {
      handler()
    } catch (cause) {
      this.reportError(cause, operation)
      this.cancelSafely(`${operation}.cleanup`)
    }
  }

  private cancelSafely(operation: string): void {
    this.stopMomentum()
    const pointerId = this.activePointerId
    const projection = this.lastProjection
    const modifiers = this.lastModifiers
    this.clearTouch()
    this.activePointerId = undefined
    this.setOwner(TerminalPointerOwner.none)
    this.resetWheelState()
    try {
      this.synthesizeMouseReleases(projection, modifiers)
    } catch (cause) {
      this.reportError(cause, `${operation}.mouseRelease`)
    }
    try {
      this.selection.cancel()
    } catch (cause) {
      this.reportError(cause, `${operation}.selectionReset`)
    }
    try {
      this.observe(this.session.resetMouseTracking(), 'pointer.mouseReset')
    } catch (cause) {
      this.reportError(cause, `${operation}.mouseReset`)
    }
    this.releaseCapture(pointerId)
  }

  private disposeSelectionSafely(): void {
    try {
      this.selection.dispose()
    } catch (cause) {
      this.reportError(cause, 'pointer.dispose.selection')
    }
  }

  private reportError(cause: unknown, operation: string): void {
    try {
      this.onError?.(cause, operation)
    } catch {
      return
    }
  }

  private observe(result: unknown, operation: string): void {
    if (!result || typeof result !== 'object' || !('then' in result)) return
    void Promise.resolve(result).catch((cause: unknown) => this.reportError(cause, operation))
  }

  private emitMouse(
    action: TerminalMouseAction,
    button: TerminalMouseButton | null,
    projection: TerminalPointerProjection,
    modifiers: TerminalModifiers | undefined,
    anyButtonPressed = this.pressedButtons.size > 0,
  ): void {
    this.observe(
      this.session.mouse({
        event: {
          action,
          button,
          modifiers,
          x: projection.mouse.x,
          y: projection.mouse.y,
        },
        state: { anyButtonPressed, geometry: projection.mouse.geometry },
      }),
      'pointer.mouse',
    )
  }

  private prepareWheelOwner(owner: WheelOwner, layout: CommittedPointerLayout): void {
    const signature = wheelLayoutSignature(layout)
    if (this.wheelLayout === signature && this.wheelOwner === owner) return
    if (this.wheelOwner !== undefined && this.wheelOwner !== owner)
      this.observe(this.session.resetMouseTracking(), 'pointer.mouseReset')
    this.wheelOwner = owner
    this.wheelLayout = signature
    this.wheelResidualValue = 0
    this.horizontalResidual = 0
  }

  private alignActiveOwnerForWheel(owner: WheelOwner): void {
    if (owner === WheelOwner.mouse && this.ownerValue === TerminalPointerOwner.selection)
      this.cancel()
    if (owner === WheelOwner.viewport && this.ownerValue === TerminalPointerOwner.mouse)
      this.cancel()
  }

  private routeWheelLines(
    lines: number,
    owner: WheelOwner,
    projection: TerminalPointerProjection,
    modifiers: TerminalModifiers | undefined,
    horizontal: boolean,
  ): void {
    if (owner === WheelOwner.viewport) {
      this.observe(this.session.scrollWheel(lines), 'pointer.scroll')
      return
    }
    const button = wheelButton(lines, horizontal)
    for (let index = 0; index < Math.abs(lines); index += 1) {
      this.emitMouse('press', button, projection, modifiers)
      this.emitMouse('release', button, projection, modifiers)
    }
  }

  private setOwner(next: TerminalPointerOwner): void {
    if (this.ownerValue === next) return
    this.ownerValue = next
    this.onOwnerChange?.(next)
  }

  private finishPointer(pointerId: number | undefined): void {
    this.clearTouch()
    this.setOwner(TerminalPointerOwner.none)
    this.activePointerId = undefined
    this.releaseCapture(pointerId)
  }

  private resetWheelState(): void {
    this.wheelLayout = ''
    this.wheelOwner = undefined
    this.wheelResidualValue = 0
    this.horizontalResidual = 0
  }

  private capture(pointerId: number, target: Element = this.canvas): void {
    this.captureTarget = target
    try {
      target.setPointerCapture(pointerId)
    } catch {
      return
    }
  }

  private hasCapture(pointerId: number): boolean {
    const target = this.captureTarget ?? this.canvas
    try {
      return target.hasPointerCapture(pointerId)
    } catch {
      return false
    }
  }

  private releaseCapture(pointerId: number | undefined): void {
    const target = this.captureTarget ?? this.canvas
    this.captureTarget = undefined
    if (pointerId === undefined) return
    try {
      if (!target.hasPointerCapture(pointerId)) return
      target.releasePointerCapture(pointerId)
    } catch {
      return
    }
  }
}

export function createTerminalPointerController(
  options: TerminalPointerControllerOptions,
): TerminalPointerController {
  return new PointerRoutingController(options)
}
