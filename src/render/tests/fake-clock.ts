import type { RenderSchedulerClock } from '../shared/scheduler.js'

/** Scheduler clock whose frames and timers run only when a test flushes them, oldest first. */
export class FakeClock implements RenderSchedulerClock {
  private nextHandle = 1
  readonly frames = new Map<number, () => void>()
  readonly timers = new Map<number, () => void>()

  cancelFrame(handle: number): void {
    this.frames.delete(handle)
  }

  clearTimer(handle: number): void {
    this.timers.delete(handle)
  }

  requestFrame(callback: () => void): number {
    const handle = this.nextHandle
    this.nextHandle += 1
    this.frames.set(handle, callback)
    return handle
  }

  setTimer(callback: () => void): number {
    const handle = this.nextHandle
    this.nextHandle += 1
    this.timers.set(handle, callback)
    return handle
  }

  /** Removes the oldest pending frame without running it. */
  takeFrame(): () => void {
    return take(this.frames, 'frame')
  }

  /** Removes the oldest pending timer without running it. */
  takeTimer(): () => void {
    return take(this.timers, 'timer')
  }

  flushFrame(): void {
    this.takeFrame()()
  }

  flushTimer(): void {
    this.takeTimer()()
  }

  /** Runs every frame pending now; frames they request wait for the next flush. */
  flushFrames(): void {
    runPending(this.frames)
  }

  /** Runs every timer pending now; timers they set wait for the next flush. */
  flushTimers(): void {
    runPending(this.timers)
  }
}

function take(callbacks: Map<number, () => void>, kind: string): () => void {
  const entry = callbacks.entries().next().value
  if (!entry) throw new Error(`No pending ${kind}`)
  callbacks.delete(entry[0])
  return entry[1]
}

function runPending(callbacks: Map<number, () => void>): void {
  const pending = Array.from(callbacks.values())
  callbacks.clear()
  for (const callback of pending) callback()
}
