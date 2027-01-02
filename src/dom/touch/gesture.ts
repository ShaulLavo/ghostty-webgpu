export const terminalTouchAction = 'pinch-zoom'

const tapSlop = 6
const holdMilliseconds = 500
const queuedInputMilliseconds = 32
const recentMilliseconds = 100
const maximumSamples = 8
const maximumSpeed = 3 // CSS pixels per millisecond
const deceleration = 0.005 // CSS pixels per millisecond squared, as in xterm.js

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
  private samples?: PointerEvent[]
  private cellHeight = 0

  constructor(
    readonly start: PointerEvent,
    private readonly view: Window,
    private readonly hold: () => void,
    trackMomentum: boolean,
    private readonly braking: boolean,
  ) {
    // After a blocked task the deadline may run ahead of a queued move or release.
    this.timer = view.setTimeout(() => {
      this.timer = view.setTimeout(() => this.beginHold(), queuedInputMilliseconds)
    }, holdMilliseconds)
    this.anchorY = start.clientY
    if (trackMomentum) this.samples = [start]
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
    return !this.braking && !this.holding && !this.held(event) && this.withinSlop(event)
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
    if (this.samples) {
      this.cellHeight = cellHeight
      for (const sample of event.getCoalescedEvents?.() ?? []) this.sample(sample)
      this.sample(event)
    }
    const lines = Math.trunc((this.anchorY - event.clientY) / cellHeight)
    this.anchorY -= lines * cellHeight
    return lines
  }

  stopMomentum(): void {
    this.samples = undefined
  }

  private sample(event: PointerEvent): void {
    const samples = this.samples!
    const last = samples.at(-1)!
    if (event.clientY === last.clientY) return
    const previous = samples.at(-2)
    if (previous && (last.clientY - previous.clientY) * (event.clientY - last.clientY) < 0)
      samples.splice(0, samples.length - 1)
    samples.push(event)
    while (
      samples.length > maximumSamples ||
      event.timeStamp - samples[0]!.timeStamp > recentMilliseconds
    )
      samples.shift()
  }

  flick(release: PointerEvent) {
    const first = this.samples?.[0]
    const last = this.samples?.at(-1)
    if (!first || !last || this.holding || !this.cellHeight) return
    if (release.timeStamp - last.timeStamp > recentMilliseconds) return
    const elapsed = last.timeStamp - first.timeStamp
    if (elapsed <= 0) return
    const delta = first.clientY - last.clientY
    const speed = Math.min(maximumSpeed, Math.abs(delta) / elapsed)
    const duration = speed / deceleration
    const residual = this.anchorY - last.clientY
    const height = this.cellHeight
    // Integrate from lift each time so frame cadence never changes the final row.
    const linesAt = (milliseconds: number) => {
      const time = Math.min(duration, Math.max(0, milliseconds))
      const travel = time * (speed - (deceleration * time) / 2)
      return Math.trunc((residual + Math.sign(delta) * travel) / height)
    }
    const total = linesAt(duration)
    if (total) return { linesAt, total }
  }
}
