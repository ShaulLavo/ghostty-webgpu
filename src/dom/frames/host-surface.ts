import { EventEmitter } from '../../term/events.js'
import type { GhosttyWebGpuTerminalResizeEvent, TerminalFitProposal } from '../types.js'
import { canonicalScrollbarWidth, terminalContentSize } from '../../term/fit-math.js'
import type { LocalTerminalExecution } from '../execution-local.js'
import type { WorkerTerminalExecution } from '../../worker/execution.js'
import type {
  TerminalElements,
  TerminalElementPadding,
  TerminalElementPaddingInput,
} from '../elements.js'
import type { TerminalScrollbarController } from '../scrollbar.js'
import type { TerminalSubmittedSnapshot } from '../submitted-frame.js'
import { liveDocument } from '../move.js'
import { observeFontResources } from '../font-resources.js'
import {
  createTerminalFitController,
  gridEquals,
  measurePresentation,
  terminalPixelRatio,
  type TerminalFitResult,
  type TerminalFitController,
  type TerminalFitEnvironment,
} from '../fit.js'
import {
  observeLayoutSize,
  observePixelRatio,
  observeWorkerLayout,
  workerLayout,
} from '../worker-layout.js'
import { observeTerminalVisibility } from '../terminal-visibility.js'
import type { SurfacePreparation } from '../../render/shared/surface.js'

interface SurfaceHost {
  readonly autoFit: boolean
  readonly propose?: TerminalFitProposal
  readonly renderWhenOffscreen: boolean
  readonly environment?: Partial<TerminalFitEnvironment>
  readonly scrollbarWidth: number
  opening(): boolean
  elements(): TerminalElements | undefined
  readonly padding?: TerminalElementPaddingInput
  applyFit(result: TerminalFitResult): void
  clearAtlas(): void
  /** Fonts added already loaded since the first draw fire no event. */
  firstPreparation(moved: boolean): void
  syncFixedRatio(): void
  measureFixedFont(): void
  flush(): void
  visibilityChanged(visible: boolean): void
  visibilityConfirmed(): void
  report(cause: unknown, operation: string): void
}

/** The page supplies visibility and current dimensions. Only the execution owner draws. */
export class TerminalHostSurface {
  foreground = true
  fit?: TerminalFitController
  private proposals?: EventEmitter<GhosttyWebGpuTerminalResizeEvent>
  private offered?: GhosttyWebGpuTerminalResizeEvent
  private covered?: TerminalElements
  private installReceived?: () => void
  private unprepared = true
  private intersecting = true
  /** The browser reports the position a frame late. Until then `intersecting` is assumed. */
  private located = false
  private layoutIdentity = 0
  private workerPadding?: TerminalElementPadding
  private workerRatio?: number
  private workerInsetRatio?: number
  private reobserve?: () => void

  constructor(
    private readonly execution: LocalTerminalExecution | WorkerTerminalExecution,
    private readonly host: SurfaceHost,
  ) {}

  get controlled(): boolean {
    return this.host.propose !== undefined
  }

  measureInitialFit(elements: TerminalElements) {
    const { host, execution } = this
    if (!host.autoFit || host.propose || execution.kind !== 'sync') return undefined
    return measurePresentation(
      elements,
      execution.appearance.font,
      host.environment,
      host.padding,
      () => host.scrollbarWidth,
    )
  }

  commitGrid(result: TerminalFitResult, insetsChanged: boolean): void {
    const { execution, host } = this
    if (execution.kind !== 'sync') return
    const previous = execution.grid
    if (host.propose) {
      execution.renderer.refreshRows?.(0, previous.rows - 1)
      return
    }
    host.flush()
    execution.commands.resize(result.grid)
    // Insets and cell metrics can change without a native row or column resize.
    if (
      insetsChanged ||
      (previous.rows === result.grid.rows &&
        previous.columns === result.grid.columns &&
        !gridEquals(previous, result.grid))
    )
      execution.renderer.refreshRows?.(0, result.grid.rows - 1)
  }

  fitNow(): boolean {
    // A face added already loaded fires no event, and WebKit keeps measuring with the fallback.
    if (!this.fit?.fitNow(this.unprepared)) return false
    if (this.controlled) this.publishFit()
    return true
  }

  private publishFit(destination?: TerminalElements): boolean {
    const grid = this.fit?.measuredGrid
    if (!this.proposals || !grid || this.covered !== destination) return false
    if (this.offered?.cols === grid.columns && this.offered.rows === grid.rows) return false
    this.offered = Object.freeze({ cols: grid.columns, rows: grid.rows })
    this.proposals.emit(this.offered)
    return true
  }

  get visible(): boolean {
    return this.foreground && this.intersecting
  }

  get shown(): boolean {
    return this.visible && this.located
  }

  attach(elements: TerminalElements): () => void {
    this.unprepared = true
    this.intersecting = true
    this.located = this.host.renderWhenOffscreen
    this.setForeground(elements.root.ownerDocument.visibilityState !== 'hidden')
    const execution = this.execution
    const fixed = !this.host.autoFit && execution.kind === 'sync'
    const wake = fixed ? () => execution.surface.wake() : undefined
    if (this.host.renderWhenOffscreen) {
      if (wake) return this.trackSize(observeLayoutSize(elements, wake))
      return () => {}
    }
    const observation = observeTerminalVisibility(
      elements.root,
      (visible) => {
        if (elements.signal.aborted) return
        const confirmed = !this.located && visible
        this.located = true
        if (visible !== this.intersecting) {
          this.intersecting = visible
          this.synchronize()
        }
        if (confirmed) this.host.visibilityConfirmed()
      },
      wake,
    )
    if (fixed) return this.trackSize(observation)
    return observation.dispose
  }

  get concealed(): boolean {
    return Boolean(this.covered)
  }

  cover(elements: TerminalElements): void {
    this.covered = elements
    this.installReceived = undefined
    elements.signal.addEventListener(
      'abort',
      () => {
        if (this.covered !== elements) return
        this.covered = undefined
        this.installReceived = undefined
      },
      { once: true },
    )
  }

  received(elements: TerminalElements, install: () => void): void {
    if (this.covered !== elements || this.execution.kind !== 'sync') return
    this.installReceived = install
    this.execution.surface.wake()
  }

  private validate(execution: LocalTerminalExecution, elements: TerminalElements): boolean {
    if (elements.signal.aborted || this.host.elements() !== elements) return false
    if (!elements.root.isConnected) throw new Error('Terminal destination was removed')
    if (!this.prepareLayout() || !execution.currentImage) return false
    return !elements.signal.aborted && this.host.elements() === elements
  }

  private tryReveal(elements: TerminalElements): boolean {
    // After validation the draw still owns the backing. Acceptance may require another draw.
    if (this.controlled && this.publishFit(elements)) return false
    this.covered = undefined
    this.installReceived = undefined
    elements.root.style.removeProperty('visibility')
    elements.root.inert = false
    return true
  }

  installFit(
    elements: TerminalElements,
    initialResult?: TerminalFitResult,
    initialPadding?: TerminalElementPaddingInput,
  ): () => void {
    const { execution, host } = this
    if (execution.kind === 'async') return this.observeLayout(elements, execution)
    observeFontResources({
      fonts: elements.root.ownerDocument.fonts,
      family: () => execution.appearance.font.family,
      refresh: () => {
        if (elements.signal.aborted) return
        try {
          if (host.autoFit) this.fit?.refreshFontResources()
          else host.measureFixedFont()
          host.clearAtlas()
        } catch (cause) {
          host.report(cause, 'appearance.font-resources')
        }
      },
      signal: elements.signal,
    })
    if (!host.autoFit) {
      host.syncFixedRatio()
      const change = () => {
        if (elements.signal.aborted) return
        host.syncFixedRatio()
        execution.surface.wake()
      }
      return observePixelRatio(elements, change, host.environment)
    }
    const fit = createTerminalFitController({
      container: elements.root,
      environment: host.environment,
      font: execution.appearance.font,
      getScrollbarWidth: () => host.scrollbarWidth,
      initialResult,
      deferFirstFit: this.controlled || this.covered === elements,
      onFit: host.applyFit,
      onMeasure: () => {
        execution.surface.wake()
        if (host.propose) this.publishFit()
      },
      padding: host.padding ?? initialPadding,
      paddingElement: elements.canvas,
      signal: elements.signal,
    })
    this.fit = fit
    if (host.propose) {
      this.proposals = new EventEmitter((cause) => host.report(cause, 'autoFit'))
      this.proposals.subscribe(host.propose)
    }
    return () => {
      if (this.fit === fit) {
        this.fit = undefined
        this.proposals?.dispose()
        this.proposals = undefined
        this.offered = undefined
      }
      fit.dispose()
    }
  }

  private trackSize(observation: { reobserve(): void; dispose(): void }): () => void {
    this.reobserve = observation.reobserve
    return () => {
      this.reobserve = undefined
      observation.dispose()
    }
  }

  setForeground(visible: boolean): void {
    this.foreground = visible
    this.synchronize()
  }

  private synchronize(): void {
    this.host.visibilityChanged(this.visible)
    if (this.execution.kind === 'sync') {
      this.execution.surface.setVisible(this.visible)
      return
    }
    void this.execution
      .visible(this.visible, this.foreground)
      .catch((cause: unknown) => this.host.report(cause, 'visibility'))
  }

  applyWorkerInsets(summary: TerminalSubmittedSnapshot, scrollbar?: TerminalScrollbarController) {
    const ratio = summary.font.pixelRatio
    if (!this.host.autoFit || this.workerInsetRatio === ratio) return
    this.host.elements()?.setPadding(summary.padding)
    scrollbar?.setWidth(canonicalScrollbarWidth(this.host.scrollbarWidth, ratio))
    // A frame can arrive before attachPresentation installs the scrollbar and replays it.
    if (scrollbar || this.host.scrollbarWidth === 0) this.workerInsetRatio = ratio
  }

  measure(elements: TerminalElements) {
    // A new pixel ratio must round the requested padding, not the last submitted padding.
    this.workerPadding ??= elements.padding
    const layout = workerLayout(
      elements,
      ++this.layoutIdentity,
      this.workerPadding,
      this.host.scrollbarWidth,
      this.host.autoFit,
      this.host.opening(),
      this.host.environment,
    )
    this.workerRatio = layout.pixelRatio
    return layout
  }

  private observeLayout(elements: TerminalElements, worker: WorkerTerminalExecution) {
    const { autoFit, environment } = this.host
    const update = () => {
      const layout = this.measure(elements)
      this.host.flush()
      void worker.layout(layout).catch((cause: unknown) => this.host.report(cause, 'layout'))
    }
    const dispose = this.trackSize(observeWorkerLayout(elements, update, environment))
    // The display can change while the worker opens, before the subscription exists.
    if (!autoFit && terminalPixelRatio(elements.root, environment) !== this.workerRatio) update()
    return dispose
  }

  prepare(): SurfacePreparation | Promise<SurfacePreparation> {
    const execution = this.execution
    if (execution.kind === 'sync') {
      const covered = this.covered
      const firstFrame = covered
        ? {
            defer: this.controlled,
            validate: () => this.validate(execution, covered),
            tryReveal: () => this.tryReveal(covered),
          }
        : undefined
      return execution.surface.prepare(this.layoutCheck(), firstFrame)
    }
    this.host.flush()
    const layout = this.measure(this.host.elements()!)
    const { width, height, padding, scrollbarWidth } = layout
    const ratio = layout.autoFit ? layout.pixelRatio : undefined
    if (!terminalContentSize(width, height, padding, scrollbarWidth, ratio)) this.reobserve?.()
    return execution.prepareSurface(layout, this.foreground)
  }

  private layoutCheck(): () => boolean {
    let waitingForSize = false
    return () => {
      const ready = this.prepareLayout()
      if (ready && (this.covered || this.unprepared)) {
        this.unprepared = false
        this.host.firstPreparation(this.concealed)
      }
      const blocked = this.foreground && !ready
      // A request can first run after a frame callback. Rearm once on entry to a
      // blocked size so returning to the last observed dimensions still wakes it.
      if (blocked && !waitingForSize) {
        this.fit?.reobserve()
        this.reobserve?.()
      }
      waitingForSize = blocked
      return ready
    }
  }

  private prepareLayout(): boolean {
    // Installation belongs to the active preparation. Nested requests join its
    // demand even from the incoming controller's subscription callbacks.
    if (this.covered) {
      const { root } = this.covered
      if (this.controlled && (!root.isConnected || !liveDocument(root.ownerDocument)))
        throw new Error('Terminal destination was removed')
      if (!this.installReceived) return false
      if (!this.fit) this.installReceived()
    }
    this.host.flush()
    const elements = this.host.elements()
    if (!this.foreground || !elements) return false
    if (this.fit) return this.fitNow()
    const { root } = elements
    if (
      !terminalContentSize(
        root.clientWidth,
        root.clientHeight,
        elements.padding,
        this.host.scrollbarWidth,
        undefined,
      )
    )
      return false
    this.host.syncFixedRatio()
    return true
  }
}
