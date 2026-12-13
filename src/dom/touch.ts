export const terminalTouchAction = 'pinch-zoom'

const tapSlop = 6
const holdMilliseconds = 500

export function isTouch(event: PointerEvent): boolean {
  return event.pointerType === 'touch'
}

/** Keep the unspent distance in CSS pixels, independent of the wheel and other gestures. */
export class TouchGesture {
  private anchorY: number
  private dragging = false
  private vertical = false

  constructor(readonly start: PointerEvent) {
    this.anchorY = start.clientY
  }

  isTap(event: PointerEvent): boolean {
    if (this.dragging || this.start.pointerId !== event.pointerId) return false
    return (
      Math.hypot(event.clientX - this.start.clientX, event.clientY - this.start.clientY) < tapSlop
    )
  }

  beginDrag(event: PointerEvent): boolean {
    if (this.dragging || this.isTap(event)) return false
    this.dragging = true
    this.vertical =
      Math.abs(event.clientY - this.start.clientY) > Math.abs(event.clientX - this.start.clientX)
    return true
  }

  held(event: PointerEvent): boolean {
    return event.timeStamp - this.start.timeStamp >= holdMilliseconds
  }

  takeLines(event: PointerEvent, cellHeight: number): number {
    if (!this.vertical) return 0
    const lines = Math.trunc((this.anchorY - event.clientY) / cellHeight)
    this.anchorY -= lines * cellHeight
    return lines
  }
}
