export const terminalTouchAction = 'pinch-zoom'

const tapSlop = 6
const holdMilliseconds = 500
const queuedInputMilliseconds = 32

export function isTouch(event: PointerEvent): boolean {
  return event.pointerType === 'touch'
}

/** Keep the unspent distance in CSS pixels, independent of the wheel and other gestures. */
export class TouchGesture {
  private anchorY: number
  private timer?: number
  dragging = false
  holding = false
  private vertical = false

  constructor(
    readonly start: PointerEvent,
    private readonly view: Window,
    private readonly hold: () => void,
  ) {
    // After a blocked task the deadline may run ahead of a queued move or release.
    this.timer = view.setTimeout(() => {
      this.timer = view.setTimeout(() => this.beginHold(), queuedInputMilliseconds)
    }, holdMilliseconds)
    this.anchorY = start.clientY
  }

  dispose(): void {
    this.view.clearTimeout(this.timer)
  }

  private beginHold(): void {
    if (this.dragging || this.holding) return
    this.holding = true
    this.hold()
  }

  isTap(event: PointerEvent): boolean {
    return !this.holding && !this.held(event) && this.withinSlop(event)
  }

  private withinSlop(event: PointerEvent): boolean {
    if (this.dragging || this.start.pointerId !== event.pointerId) return false
    return (
      Math.hypot(event.clientX - this.start.clientX, event.clientY - this.start.clientY) < tapSlop
    )
  }

  update(event: PointerEvent): void {
    if (this.dragging) return
    // A busy page can receive an entire swipe in one late pointermove.
    const first = event.getCoalescedEvents?.().find((sample) => !this.withinSlop(sample)) ?? event
    if (this.held(first)) this.beginHold()
    if (this.withinSlop(first)) return
    this.dispose()
    this.dragging = true
    this.vertical =
      Math.abs(first.clientY - this.start.clientY) > Math.abs(first.clientX - this.start.clientX)
  }

  private held(event: PointerEvent): boolean {
    return event.timeStamp - this.start.timeStamp >= holdMilliseconds
  }

  takeLines(event: PointerEvent, cellHeight: number): number {
    if (!this.vertical) return 0
    const lines = Math.trunc((this.anchorY - event.clientY) / cellHeight)
    this.anchorY -= lines * cellHeight
    return lines
  }
}
