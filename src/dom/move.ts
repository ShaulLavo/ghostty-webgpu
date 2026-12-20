import { browserRenderClock } from '../render/shared/config.js'
import {
  attachCanvasImage,
  captureSubmission,
  deferPublication,
  type CanvasImagePublisher,
  type DisplayedFrameOptions,
} from '../render/shared/displayed-frame.js'
import { prepareBacking, stagingCanvas } from '../render/shared/surface.js'
import type { WebGpuTerminalRendererOptions } from '../render/shared/types.js'
import {
  createTerminalElements,
  type TerminalElements,
  type TerminalElementPaddingInput,
} from './elements.js'
import {
  fitResultEquals,
  measurePresentation,
  type TerminalFitResult,
  type TerminalFitEnvironment,
} from './fit.js'
import type { TerminalAppearance, TerminalFittedFont } from '../term/types.js'
import type { LocalTerminalExecution } from './execution-local.js'
import type { GhosttyWebGpuRenderer, GhosttyWebGpuRendererFactory } from './types.js'
import type { SubmittedLayout } from './submitted-frame.js'

type RendererOptions = Omit<WebGpuTerminalRendererOptions, 'renderState'> & DisplayedFrameOptions

export function liveDocument(doc: Document): boolean {
  try {
    const view = doc.defaultView
    return Boolean(view && !view.closed && view.document === doc)
  } catch {
    return false
  }
}

function checkDestination(parent: HTMLElement, doc: Document): void {
  if (
    !liveDocument(doc) ||
    parent.ownerDocument !== doc ||
    !parent.isConnected ||
    doc.visibilityState === 'hidden' ||
    !parent.clientWidth ||
    !parent.clientHeight
  )
    throw new Error('Terminal destination must be visible, connected and measurable')
}

/** The new backing can draw once. Until commit, it cannot replace the previous readable frame. */
export class StagedRenderer {
  private publish?: () => void
  private image?: () => void
  private committing = false
  private pending = true
  private renderer?: GhosttyWebGpuRenderer
  private layout?: SubmittedLayout

  constructor(private readonly execution: LocalTerminalExecution) {}

  async allocate(
    factory: GhosttyWebGpuRendererFactory,
    elements: TerminalElements,
    options: RendererOptions,
  ): Promise<void> {
    const view = elements.root.ownerDocument.defaultView!
    const attach = options[attachCanvasImage]
    this.renderer = await this.execution.allocateRenderer(
      factory,
      {
        ...options,
        schedulerClock: view === globalThis.window ? undefined : browserRenderClock(view),
        [stagingCanvas]: () => this.pending,
        [captureSubmission]: () => {
          const sample = this.execution.sampleSubmission()
          return this.pending && this.layout ? sample.withLayout(this.layout) : sample
        },
        [deferPublication]: (publish) => {
          if (!this.pending) return false
          this.publish = publish
          return true
        },
        [attachCanvasImage]: () => {
          let publisher: CanvasImagePublisher | undefined
          return {
            notify: (current) => {
              const notify = () => (publisher ??= attach?.())?.notify(current)
              if (this.committing) this.image = notify
              else if (!this.pending) notify()
            },
            dispose: () => publisher?.dispose(),
          }
        },
      },
      elements.signal,
    )
    this.renderer.setDocumentVisible(false)
  }

  draw(layout: SubmittedLayout): void {
    this.layout = layout
    const renderer = this.renderer!
    if (!(prepareBacking in renderer) || typeof renderer[prepareBacking] !== 'function')
      throw new Error('Renderer cannot stage a terminal presentation')
    renderer[prepareBacking]()
    if (!this.publish) throw new Error('Destination did not produce a complete frame')
  }

  commit(): void {
    const publish = this.publish!
    this.publish = undefined
    this.pending = false
    this.execution.installRenderer(this.renderer!)
    this.renderer = undefined
    this.layout = undefined
    this.committing = true
    try {
      publish()
    } finally {
      this.committing = false
    }
    const image = this.image
    this.image = undefined
    image?.()
  }

  discard(): void {
    this.renderer?.dispose()
    this.renderer = undefined
    this.publish = undefined
  }
}

interface MoveHost {
  readonly source?: TerminalElements
  readonly environment?: Partial<TerminalFitEnvironment>
  readonly padding?: TerminalElementPaddingInput
  getScrollbarWidth(): number
  check(): void
  flush(): void
  options(
    elements: TerminalElements,
    appearance: TerminalAppearance,
    font: TerminalFittedFont,
  ): RendererOptions
  rollback(): void
  commit(elements: TerminalElements, staged: StagedRenderer, fit: TerminalFitResult): void
}

export async function moveLocal(
  parent: HTMLElement,
  execution: LocalTerminalExecution,
  factory: GhosttyWebGpuRendererFactory,
  signal: AbortSignal,
  host: MoveHost,
): Promise<void> {
  host.check()
  const doc = parent.ownerDocument
  checkDestination(parent, doc)
  if (parent.hasChildNodes() || host.source?.root.contains(parent))
    throw new Error('Expected a separate empty terminal host')
  const elements = createTerminalElements(parent, { padding: host.padding })
  const staged = new StagedRenderer(execution)
  let committed = false
  try {
    const fit = await allocateTarget(parent, elements, execution, factory, staged, host, signal)
    const revision = execution.revision
    const identity = (execution.sampleSubmission().layout?.identity ?? 0) + 1
    try {
      host.check()
      staged.draw({ identity, font: fit.font, padding: fit.padding })
      host.check()
      checkDestination(parent, doc)
      if (execution.revision !== revision || elements.root.parentElement !== parent)
        throw new Error('Terminal changed during move')
    } catch (cause) {
      staged.discard()
      host.rollback()
      throw cause
    }
    host.commit(elements, staged, fit)
    committed = true
  } finally {
    if (!committed) {
      staged.discard()
      elements.dispose()
    }
  }
}

async function allocateTarget(
  parent: HTMLElement,
  elements: TerminalElements,
  execution: LocalTerminalExecution,
  factory: GhosttyWebGpuRendererFactory,
  staged: StagedRenderer,
  host: MoveHost,
  signal: AbortSignal,
): Promise<TerminalFitResult> {
  const doc = parent.ownerDocument
  const appearance = execution.appearance
  const measure = () =>
    measurePresentation(
      elements,
      appearance.font,
      host.environment,
      host.padding,
      host.getScrollbarWidth,
    )?.result
  elements.root.inert = true
  elements.root.style.visibility = 'hidden'
  const fit = measure()
  if (!fit) throw new Error('Terminal destination does not fit')
  elements.setPadding(fit.padding)
  const options = host.options(elements, appearance, fit.font)
  const cancelled = Promise.withResolvers<never>()
  const cancel = () => {
    elements.dispose()
    cancelled.reject(signal.reason ?? new DOMException('Destination closed', 'AbortError'))
  }
  signal.throwIfAborted()
  signal.addEventListener('abort', cancel, { once: true })
  const view = doc.defaultView!
  view.addEventListener('pagehide', cancel, { once: true, signal: elements.signal })
  try {
    await Promise.race([staged.allocate(factory, elements, options), cancelled.promise])
    host.flush()
    host.check()
    checkDestination(parent, doc)
    const current = measure()
    if (
      execution.appearance !== appearance ||
      elements.root.parentElement !== parent ||
      !current ||
      !fitResultEquals(current, fit)
    )
      throw new Error('Terminal layout changed during move')
    return fit
  } finally {
    signal.removeEventListener('abort', cancel)
    view.removeEventListener('pagehide', cancel)
  }
}
