import { RendererBackend } from './types.js'

export const SurfaceRelease = { released: 'released', live: 'live' } as const
export type SurfaceRelease = (typeof SurfaceRelease)[keyof typeof SurfaceRelease]
export const SurfacePreparation = { ready: 'ready', cancelled: 'cancelled' } as const
export type SurfacePreparation = (typeof SurfacePreparation)[keyof typeof SurfacePreparation]

export const surfaceDemand = Symbol('surfaceDemand')
export const stagingCanvas = Symbol('stagingCanvas')
export const releaseBacking = Symbol('releaseBacking')
export const prepareBacking = Symbol('prepareBacking')

export interface SurfaceOptions {
  [surfaceDemand]?: TerminalSurface
  [stagingCanvas]?: () => boolean
}

interface SurfaceRenderer {
  readonly backend?: RendererBackend
  setDocumentVisible(visible: boolean): void
  [releaseBacking]?(): void
  [prepareBacking]?(): boolean
}

export function clearBacking(canvas: HTMLCanvasElement | OffscreenCanvas): void {
  canvas.width = 0
  canvas.height = 0
}

interface FirstFrame {
  readonly defer: boolean
  validate(): boolean
  tryReveal(): boolean
}

class Preparation {
  private deferred?: ReturnType<typeof Promise.withResolvers<SurfacePreparation>>
  get result() {
    return (this.deferred ??= Promise.withResolvers<SurfacePreparation>())
  }

  outcome?: SurfacePreparation

  constructor(
    readonly eligible: () => boolean,
    readonly firstFrame?: FirstFrame,
  ) {}

  finish(outcome: SurfacePreparation): void {
    this.outcome = outcome
    this.deferred?.resolve(outcome)
  }
}

/** One demand per native terminal, shared across startup, fallback and device replacement. */
export class TerminalSurface {
  released = false
  private visible = true
  private pending?: Preparation
  private drawing?: Preparation
  // Cancellation can release a demand while its fit or drawing callback is still on the stack.
  private attempting = false
  private queued = false

  constructor(private readonly renderer: () => SurfaceRenderer | undefined) {}

  setVisible(visible: boolean): void {
    this.visible = visible
    this.renderer()?.setDocumentVisible(visible && !this.released)
    this.wake()
  }

  get preparing(): boolean {
    return this.attempting || Boolean(this.pending)
  }

  detach(): void {
    this.cancel()
    this.released = false
    this.visible = true
  }

  dispose(): void {
    this.cancel()
    this.released = true
    this.renderer()?.[releaseBacking]?.()
  }

  private cancel(): void {
    this.pending?.finish(SurfacePreparation.cancelled)
    this.drawing?.finish(SurfacePreparation.cancelled)
    this.pending = undefined
    this.drawing = undefined
  }

  release(): SurfaceRelease {
    this.cancel()
    if (this.released) return SurfaceRelease.released
    const renderer = this.renderer()
    if (!renderer?.[releaseBacking] || renderer.backend === RendererBackend.dom)
      return SurfaceRelease.live
    this.released = true
    renderer.setDocumentVisible(false)
    renderer[releaseBacking]()
    return SurfaceRelease.released
  }

  prepare(
    eligible: () => boolean,
    firstFrame?: FirstFrame,
  ): SurfacePreparation | Promise<SurfacePreparation> {
    if (!this.renderer()?.[prepareBacking]) return SurfacePreparation.cancelled
    const demand = (this.pending ??= new Preparation(eligible, firstFrame))
    // Overlapping callers join the same deferred turn, even before its first draw.
    if (this.attempting || demand.firstFrame?.defer) this.wake()
    else this.attempt()
    return demand.outcome ?? demand.result.promise
  }

  // Layout, hold and recovery callbacks can fire inside a native mutation or frame notification.
  wake(): void {
    if ((!this.pending && !this.drawing) || this.queued) return
    this.queued = true
    queueMicrotask(() => {
      this.queued = false
      this.attempt()
    })
  }

  fail(cause: unknown): void {
    const demand = this.drawing ?? this.pending
    if (!demand) return
    if (this.drawing) this.drawing = undefined
    else this.pending = undefined
    demand.result.reject(cause)
  }

  private attempt(): void {
    const demand = this.pending
    const renderer = this.renderer()
    if (!demand || !renderer || this.attempting) return
    this.attempting = true
    this.pending = undefined
    this.drawing = demand
    const released = this.released
    try {
      if (!demand.eligible() || this.drawing !== demand) return
      this.released = false
      const ready = renderer[prepareBacking]?.()
      if (released && !this.released && this.renderer() === renderer)
        renderer.setDocumentVisible(this.visible)
      if (!ready || this.drawing !== demand) return
      if (demand.firstFrame && !demand.firstFrame.validate()) return
      if (this.drawing !== demand) return
      if (demand.firstFrame && !demand.firstFrame.tryReveal()) {
        this.wake()
        return
      }
      this.drawing = undefined
      demand.finish(SurfacePreparation.ready)
    } catch (cause) {
      if (this.drawing !== demand) return
      this.fail(cause)
      if (released) this.release()
    } finally {
      this.attempting = false
      if (this.drawing === demand) this.defer(demand)
    }
  }

  private defer(demand: Preparation): void {
    this.drawing = undefined
    if (this.pending) {
      void this.pending.result.promise.then(demand.result.resolve, demand.result.reject)
      return
    }
    this.pending = demand
  }
}
