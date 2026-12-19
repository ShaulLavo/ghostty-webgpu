import type { LocalTerminalExecution } from './execution-local.js'
import type { WorkerTerminalExecution } from '../worker/execution.js'
import type { TerminalElements } from './elements.js'
import {
  terminalPixelRatio,
  type TerminalFitController,
  type TerminalFitEnvironment,
} from './fit.js'
import { observeWorkerLayout, workerLayout } from './worker-layout.js'
import { observeTerminalVisibility } from './terminal-visibility.js'
import type { SurfacePreparation } from '../render/shared/surface.js'

interface SurfaceHost {
  readonly autoFit: boolean
  readonly renderWhenOffscreen: boolean
  readonly environment?: Partial<TerminalFitEnvironment>
  readonly scrollbarWidth: number
  elements(): TerminalElements | undefined
  fit(): TerminalFitController | undefined
  fixedRatio(): number | undefined
  measureFixedFont(): void
  flush(): void
  visibilityChanged(visible: boolean): void
  report(cause: unknown, operation: string): void
}

/** The page supplies visibility and current dimensions. Only the execution owner draws. */
export class TerminalHostSurface {
  foreground = true
  private intersecting = true
  private layoutIdentity = 0

  constructor(
    private readonly execution: LocalTerminalExecution | WorkerTerminalExecution,
    private readonly host: SurfaceHost,
  ) {}

  get visible(): boolean {
    return this.foreground && this.intersecting
  }

  attach(elements: TerminalElements): () => void {
    this.setForeground(elements.root.ownerDocument.visibilityState !== 'hidden')
    const execution = this.execution
    const fixed = !this.host.autoFit && execution.kind === 'sync'
    const wake = fixed ? () => execution.surface.wake() : undefined
    if (this.host.renderWhenOffscreen) {
      if (wake) return observeWorkerLayout(elements, wake, this.host.environment)
      return () => {}
    }
    return observeTerminalVisibility(
      elements.root,
      (visible) => {
        if (visible === this.intersecting) return
        this.intersecting = visible
        this.synchronize()
      },
      wake,
    )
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

  measure(elements: TerminalElements) {
    return workerLayout(
      elements,
      ++this.layoutIdentity,
      this.host.scrollbarWidth,
      this.host.autoFit,
      this.host.environment,
    )
  }

  observeLayout(elements: TerminalElements, worker: WorkerTerminalExecution) {
    return observeWorkerLayout(
      elements,
      () => {
        const layout = this.measure(elements)
        this.host.flush()
        void worker.layout(layout).catch((cause: unknown) => this.host.report(cause, 'layout'))
      },
      this.host.environment,
    )
  }

  prepare(): SurfacePreparation | Promise<SurfacePreparation> {
    if (this.execution.kind === 'sync')
      return this.execution.surface.prepare(() => this.prepareLayout())
    this.host.flush()
    return this.execution.prepareSurface(this.measure(this.host.elements()!), this.foreground)
  }

  private prepareLayout(): boolean {
    this.host.flush()
    const elements = this.host.elements()
    if (!this.foreground || !elements) return false
    const fit = this.host.fit()
    if (fit) return fit.fitNow()
    const { root, canvas } = elements
    if (root.clientWidth <= 0 || root.clientHeight <= 0) return false
    if (this.host.fixedRatio() !== terminalPixelRatio(canvas, this.host.environment))
      this.host.measureFixedFont()
    return true
  }
}
