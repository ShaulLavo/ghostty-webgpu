import {
  clearBacking,
  prepareBacking,
  releaseBacking,
  surfaceDemand,
  type SurfaceOptions,
} from './surface.js'
import type { DomTerminalRenderer } from '../dom/renderer.js'
import type { TerminalFittedFont } from '../../term/types.js'
import type { CanvasTerminalRenderer } from '../canvas/renderer.js'
import type { RowRendererMetrics } from './row-renderer.js'
import {
  copyFittedFont,
  mergeRendererTheme,
  normalizeRendererGrid,
  safeRendererInteger,
} from './config.js'
import type { InactiveCursorStyle } from './cursor.js'
import type { RendererTheme } from './instances/types.js'
import type { WebGpuTerminalRenderer } from '../webgpu/renderer.js'
import type { RendererGridSize, RendererMetrics, WebGpuTerminalRendererOptions } from './types.js'
import type { WebGlTerminalRenderer } from '../webgl/renderer.js'
import { seedBlinkPhase, type BlinkPhase } from './scheduler.js'
import { RendererBackend } from './types.js'
import { GpuBackend } from './backend-order.js'

type ReplacementRenderer = CanvasTerminalRenderer | DomTerminalRenderer | WebGpuTerminalRenderer

/** Fallback states that are not a settled replacement backend. */
const FallbackPhase = {
  switching: 'switching',
  failed: 'failed',
  disposed: 'disposed',
} as const

type FallbackState =
  | { kind: typeof RendererBackend.webgl2; renderer: WebGlTerminalRenderer }
  | {
      kind: typeof FallbackPhase.switching | typeof FallbackPhase.failed
      renderer: WebGlTerminalRenderer
    }
  | {
      kind:
        | typeof RendererBackend.canvas2d
        | typeof RendererBackend.dom
        | typeof RendererBackend.webgpu
      renderer: ReplacementRenderer
    }
  | {
      kind: typeof FallbackPhase.disposed
      renderer: ReplacementRenderer | WebGlTerminalRenderer
    }

export class FallbackTerminalRenderer {
  private documentVisible = true
  private focused = false
  private inactiveCursorStyle?: InactiveCursorStyle
  private readonly options: WebGpuTerminalRendererOptions & SurfaceOptions
  private state: FallbackState
  private readonly ended = new AbortController()

  private constructor(
    renderer: WebGlTerminalRenderer,
    options: WebGpuTerminalRendererOptions,
    private readonly replaceCanvas: () => HTMLCanvasElement | OffscreenCanvas,
    private readonly signal?: AbortSignal,
    private readonly remainingBackends: readonly GpuBackend[] = [],
  ) {
    this.options = options
    this.state = { kind: RendererBackend.webgl2, renderer }
    signal?.addEventListener('abort', this.handleAbort, { once: true })
  }

  static async create(
    options: WebGpuTerminalRendererOptions,
    replaceCanvas: () => HTMLCanvasElement | OffscreenCanvas,
    signal?: AbortSignal,
    remainingBackends: readonly GpuBackend[] = [],
  ): Promise<FallbackTerminalRenderer> {
    signal?.throwIfAborted()
    const prepared = {
      ...options,
      ...normalizeRendererGrid(options),
      font: copyFittedFont(options.font),
      theme: mergeRendererTheme(options.theme),
    }
    let fallback: FallbackTerminalRenderer | undefined
    let contextLost = false
    const { WebGlTerminalRenderer } = await import('../webgl/renderer.js')
    signal?.throwIfAborted()
    const renderer = await WebGlTerminalRenderer.create({
      ...prepared,
      signal,
      onContextLost: () => {
        contextLost = true
        fallback?.switchRenderer()
      },
    })
    fallback = new FallbackTerminalRenderer(
      renderer,
      prepared,
      replaceCanvas,
      signal,
      remainingBackends,
    )
    if (signal?.aborted) await fallback.dispose()
    if (contextLost) fallback.switchRenderer()
    return fallback
  }

  get backend(): RendererBackend {
    return this.state.renderer.backend
  }

  get metrics(): RowRendererMetrics | RendererMetrics {
    return this.state.renderer.metrics
  }

  get desynchronized(): boolean {
    return this.activeRenderer?.desynchronized ?? false
  }

  get canPaint(): boolean {
    return this.activeRenderer?.canPaint ?? false
  }

  get hasPendingFrame(): boolean {
    return this.activeRenderer?.hasPendingFrame ?? false
  }

  get hasPendingTimer(): boolean {
    return this.activeRenderer?.hasPendingTimer ?? false
  }

  [seedBlinkPhase](phase: BlinkPhase): void {
    this.activeRenderer?.[seedBlinkPhase](phase)
  }

  [releaseBacking](): void {
    this.activeRenderer?.[releaseBacking]()
    if (!this.activeRenderer) clearBacking(this.options.canvas)
  }

  [prepareBacking](): boolean {
    if (this.state.kind === FallbackPhase.failed) this.switchRenderer()
    return this.activeRenderer?.[prepareBacking]() ?? false
  }

  clearTextureAtlas(): void {
    this.activeRenderer?.clearTextureAtlas()
  }

  notifyScroll(): void {
    this.activeRenderer?.notifyScroll()
  }

  notifySelectionChange(): void {
    this.activeRenderer?.notifySelectionChange()
  }

  notifyWrite(): void {
    this.activeRenderer?.notifyWrite()
  }

  paintPending(): boolean {
    const renderer = this.activeRenderer
    return Boolean(renderer && 'paintPending' in renderer && renderer.paintPending())
  }

  refreshRows(startRow: number, endRow: number): void {
    const start = safeRendererInteger('startRow', startRow)
    const end = safeRendererInteger('endRow', endRow)
    if (start > end) throw new RangeError('startRow must not exceed endRow')
    if (end >= this.options.rows)
      throw new RangeError('endRow must be less than the renderer row count')
    this.activeRenderer?.refreshRows(start, end)
  }

  resize(grid: RendererGridSize): void {
    const next = normalizeRendererGrid(grid)
    this.activeRenderer?.resize(next)
    this.options.columns = next.columns
    this.options.rows = next.rows
  }

  schedule(): void {
    this.activeRenderer?.schedule()
  }

  setCursorBlinkEnabled(enabled: boolean): void {
    this.options.cursorBlink = enabled
    this.activeRenderer?.setCursorBlinkEnabled(enabled)
  }

  setDocumentVisible(visible: boolean): void {
    this.documentVisible = visible
    this.activeRenderer?.setDocumentVisible(visible)
  }

  setReducedMotion(reduced: boolean): void {
    this.options.reducedMotion = reduced
    this.activeRenderer?.setReducedMotion(reduced)
  }

  setFocused(focused: boolean): void {
    this.focused = focused
    this.activeRenderer?.setFocused(focused)
  }

  setInactiveCursorStyle(style: InactiveCursorStyle | undefined): void {
    this.inactiveCursorStyle = style
    this.activeRenderer?.setInactiveCursorStyle(style)
  }

  setFont(font: TerminalFittedFont): void {
    const next = copyFittedFont(font)
    this.activeRenderer?.setFont(next)
    this.options.font = next
  }

  setTheme(theme: Partial<RendererTheme>): void {
    this.activeRenderer?.setTheme(theme)
    this.options.theme = { ...this.options.theme, ...theme }
  }

  dispose(): void | Promise<void> {
    if (this.state.kind === FallbackPhase.disposed) return
    const renderer = this.state.renderer
    this.state = { kind: FallbackPhase.disposed, renderer }
    this.ended.abort()
    this.signal?.removeEventListener('abort', this.handleAbort)
    return renderer.dispose()
  }

  private get activeRenderer(): ReplacementRenderer | WebGlTerminalRenderer | undefined {
    if (
      this.state.kind === RendererBackend.webgl2 ||
      this.state.kind === RendererBackend.canvas2d ||
      this.state.kind === RendererBackend.dom ||
      this.state.kind === RendererBackend.webgpu
    )
      return this.state.renderer
    return undefined
  }

  private reportDisposal(result: void | Promise<void>): void {
    void Promise.resolve(result).catch((cause: unknown) => this.options.onError?.(cause))
  }

  private readonly handleAbort = (): void => {
    void this.dispose()
  }

  private switchRenderer(): void {
    if (this.state.kind !== RendererBackend.webgl2 && this.state.kind !== FallbackPhase.failed)
      return
    const renderer = this.state.renderer
    this.state = { kind: FallbackPhase.switching, renderer }
    this.reportDisposal(renderer.dispose())
    if (this.options[surfaceDemand]) clearBacking(this.options.canvas)
    void this.createReplacement().catch((cause: unknown) => {
      if (this.state.kind === FallbackPhase.disposed) return
      this.state = { kind: FallbackPhase.failed, renderer }
      this.options[surfaceDemand]?.fail(cause)
      this.options.onError?.(cause)
    })
  }

  private async createReplacement(): Promise<void> {
    this.signal?.throwIfAborted()
    const canvas = this.replaceCanvas()
    if (this.state.kind === FallbackPhase.disposed) return
    this.options.canvas = canvas
    if (this.options[surfaceDemand]?.released) clearBacking(canvas)
    const renderer = await this.createReplacementRenderer(canvas)
    if (!renderer) return
    if (this.state.kind !== FallbackPhase.switching) {
      if (this.options[surfaceDemand]) renderer[releaseBacking]()
      await renderer.dispose()
      return
    }
    try {
      if (this.options[surfaceDemand]?.released) renderer[releaseBacking]()
      this.applySettings(renderer)
    } catch (cause) {
      this.reportDisposal(renderer.dispose())
      throw cause
    }
    this.state = { kind: renderer.backend, renderer }
    this.options[surfaceDemand]?.wake()
  }

  private async createReplacementRenderer(
    canvas: HTMLCanvasElement | OffscreenCanvas,
  ): Promise<ReplacementRenderer | undefined> {
    for (const backend of this.remainingBackends) {
      if (backend !== GpuBackend.webgpu) continue
      if (!this.canReplace()) return
      const { WebGpuTerminalRenderer, WebGpuUnavailableError } =
        await import('../webgpu/renderer.js')
      if (!this.canReplace()) return
      try {
        return await WebGpuTerminalRenderer.create(
          { ...this.options, canvas, adapterPolicy: 'hardware' },
          this.ended.signal,
        )
      } catch (cause) {
        if (!(cause instanceof WebGpuUnavailableError)) throw cause
      }
    }
    if (!this.canReplace()) return
    const { CanvasTerminalRenderer, CanvasUnavailableError } = await import('../canvas/renderer.js')
    if (!this.canReplace()) return
    try {
      return await CanvasTerminalRenderer.create({ ...this.options, canvas })
    } catch (cause) {
      if (!(cause instanceof CanvasUnavailableError)) throw cause
    }
    if (!this.canReplace()) return
    const { DomTerminalRenderer } = await import('../dom/renderer.js')
    if (!this.canReplace()) return
    return DomTerminalRenderer.create({ ...this.options, canvas })
  }

  private canReplace(): boolean {
    this.signal?.throwIfAborted()
    return this.state.kind === FallbackPhase.switching
  }

  private applySettings(renderer: ReplacementRenderer): void {
    renderer.setDocumentVisible(false)
    renderer.setFont(this.options.font)
    renderer.resize(this.options)
    renderer.setTheme(this.options.theme ?? {})
    renderer.setCursorBlinkEnabled(this.options.cursorBlink ?? false)
    renderer.setReducedMotion(this.options.reducedMotion ?? false)
    renderer.setFocused(this.focused)
    renderer.setInactiveCursorStyle(this.inactiveCursorStyle)
    renderer.setDocumentVisible(this.documentVisible)
  }
}
