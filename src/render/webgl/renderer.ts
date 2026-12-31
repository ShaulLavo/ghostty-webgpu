import type { RowBidiMapper } from '../../bidi/row.js'
import { loadBidiMapper } from '../../bidi/loader.js'
import { createGhosttyError } from '../../core/error.js'
import {
  addOverlayRows,
  captureGpuFrame,
  collectRowsToRebuild,
  createConfiguredZigFrameBuilder,
  cursorEquals,
  synchronizeCursorBlink,
} from '../shared/gpu-frame.js'
import { clearBacking, prepareBacking, releaseBacking, surfaceDemand } from '../shared/surface.js'
import { FrameObserver, type PreparedFrame } from '../shared/frame-observer.js'
import { RenderStateDirty } from '../../core/abi.js'
import type { RenderCursorSnapshot, RenderRow } from '../../core/types.js'
import type { ZigFrameBuilder } from '../../core/zig-frame.js'
import { buildZigFrame } from '../shared/atlas/zig-glyphs.js'
import type { LigatureFinder } from '../shared/ligatures/finder.js'
import type { TerminalFittedFont } from '../../term/types.js'
import { GlyphAtlas } from '../shared/atlas/atlas.js'
import type { CanvasGlyphRasterizer } from '../shared/atlas/canvas-rasterizer.js'
import {
  acquireGlyphRasterizer,
  releaseGlyphRasterizer,
} from '../shared/atlas/shared-rasterizer.js'
import { fittedFontsEqual } from '../../term/fit-math.js'
import {
  browserRenderClock,
  canonicalRendererTheme,
  copyFittedFont,
  fittedFontGeometryEquals,
  mergeRendererTheme,
  normalizeRendererGrid,
} from '../shared/config.js'
import { renderCursorState, type InactiveCursorStyle, ligatureCursor } from '../shared/cursor.js'
import type { CanonicalRendererTheme, RendererTheme } from '../shared/instances/types.js'
import type {
  RendererGridSize,
  RendererMetrics,
  RenderStateSource,
  WebGpuTerminalRendererOptions,
} from '../shared/types.js'
import { RenderScheduler, seedBlinkPhase, type BlinkPhase } from '../shared/scheduler.js'
import { WebGlPrograms } from './programs.js'
import { WebGlTextPass } from './text-pass.js'
import { WebGlUnavailableError } from '../shared/webgl-unavailable.js'

/** WebGL context states. */
const WebGlState = {
  ready: 'ready',
  lost: 'lost',
  unavailable: 'unavailable',
  disposed: 'disposed',
} as const

type ContextState =
  | { readonly kind: typeof WebGlState.ready; readonly pass: WebGlTextPass }
  | { readonly kind: typeof WebGlState.lost }
  | { readonly kind: typeof WebGlState.unavailable }
  | { readonly kind: typeof WebGlState.disposed }

export interface WebGlTerminalRendererOptions extends WebGpuTerminalRendererOptions {
  onContextLost?: () => void
  /** Stops a startup that is still compiling. */
  signal?: AbortSignal
}

function viewOf(canvas: HTMLCanvasElement | OffscreenCanvas): Window {
  if (!('ownerDocument' in canvas)) return globalThis as unknown as Window
  // A background page throttles its timers, and the canvas can belong to another window.
  return canvas.ownerDocument.defaultView ?? window
}

function requireContext(
  canvas: HTMLCanvasElement | OffscreenCanvas,
  presentation: WebGpuTerminalRendererOptions['presentation'],
): WebGL2RenderingContext {
  const context = canvas.getContext('webgl2', {
    alpha: true,
    antialias: false,
    depth: false,
    desynchronized: presentation === 'immediate',
    premultipliedAlpha: true,
    // WebKit otherwise presents the previous buffer when antialiasing is disabled.
    preserveDrawingBuffer: true,
    stencil: false,
  })
  if (context) return context
  throw new WebGlUnavailableError()
}

export class WebGlTerminalRenderer {
  readonly backend = 'webgl2' as const
  /** The context reports the low-latency `desynchronized` attribute. */
  readonly desynchronized: boolean
  readonly metrics: RendererMetrics = {
    zigFrames: 0,
    atlasCacheHits: 0,
    atlasCacheMisses: 0,
    atlasEvictions: 0,
    atlasPages: 0,
    atlasUploadedBytes: 0,
    atlasUploadOperations: 0,
    deviceRestores: 0,
    draws: 0,
    instanceUploadOperations: 0,
    rebuiltRows: 0,
    submittedFrames: 0,
    uploadedBytes: 0,
  }
  private readonly bidi?: RowBidiMapper
  private zigBuilder?: ZigFrameBuilder
  private readonly ligatures?: LigatureFinder
  private readonly atlas = new GlyphAtlas()
  private atlasUploadedBytesOffset = 0
  private atlasUploadOperationsOffset = 0
  private readonly canvas: HTMLCanvasElement | OffscreenCanvas
  private readonly context: WebGL2RenderingContext
  private cursor?: RenderCursorSnapshot
  private readonly textBlinkEnabled: boolean
  private cursorBlinkPreference: boolean
  private cursorPhaseVisible = true
  private textPhaseVisible = true
  private documentVisible = true
  private focused = false
  private font: TerminalFittedFont
  private grid: RendererGridSize
  private inactiveCursorStyle?: InactiveCursorStyle
  private frameFailed = false
  private needsFullRebuild = true
  private glyphsReset = false
  private readonly onError?: (cause: unknown) => void
  private readonly onContextLost?: () => void
  private backed: boolean
  private readonly frames: FrameObserver
  private readonly overlayRows = new Set<number>()
  private rasterizer: CanvasGlyphRasterizer
  private readonly renderState: RenderStateSource
  private readonly unsubscribeRenderRequest?: () => void
  private readonly scheduler: RenderScheduler
  private state: ContextState
  private theme: CanonicalRendererTheme
  private themeInput: RendererTheme

  private constructor(
    options: WebGlTerminalRendererOptions,
    font: TerminalFittedFont,
    grid: RendererGridSize,
    context: WebGL2RenderingContext,
    programs: WebGlPrograms,
    bidi?: RowBidiMapper,
  ) {
    this.canvas = options.canvas
    this.context = context
    this.font = font
    this.grid = grid
    this.bidi = bidi
    this.renderState = options.renderState
    this.ligatures = options.ligatures
    this.onError = options.onError
    this.onContextLost = options.onContextLost
    this.frames = new FrameObserver(options)
    this.backed = this.frames.startsBacked
    this.textBlinkEnabled = options.textBlink ?? false
    this.cursorBlinkPreference = options.cursorBlink ?? false
    this.themeInput = mergeRendererTheme(options.theme)
    this.theme = canonicalRendererTheme(this.themeInput)
    this.frames.resize(this.grid.rows)
    this.resizeCanvas()
    this.state = { kind: WebGlState.ready, pass: this.createTextPass(programs) }
    this.rasterizer = acquireGlyphRasterizer(font, this.canvas)
    this.desynchronized = context.getContextAttributes()?.desynchronized === true
    this.scheduler = new RenderScheduler({
      textBlink: options.textBlink,
      clock: options.schedulerClock ?? browserRenderClock(),
      onFrame: () => this.drawReporting(),
      presentation: options.presentation,
    })
    this.setReducedMotion(options.reducedMotion ?? false)
    this.canvas.addEventListener('webglcontextlost', this.handleContextLost)
    this.canvas.addEventListener('webglcontextrestored', this.handleContextRestored)
    this.unsubscribeRenderRequest = this.renderState.subscribeRenderRequest?.(() =>
      this.scheduler.schedule(),
    )
    this.frames.activateCanvasImage()
    this.scheduler.schedule()
  }

  static async create(options: WebGlTerminalRendererOptions): Promise<WebGlTerminalRenderer> {
    const bidi = options.bidi ? await loadBidiMapper() : undefined
    const font = copyFittedFont(options.font)
    const grid = normalizeRendererGrid({
      columns: options.columns,
      rows: options.rows,
    })
    const context = requireContext(options.canvas, options.presentation)
    let programs: WebGlPrograms | undefined
    try {
      programs = new WebGlPrograms(context, options.textBlink ?? false)
      await programs.compiled(viewOf(options.canvas), options.signal)
      return new WebGlTerminalRenderer(options, font, grid, context, programs, bidi)
    } catch (cause) {
      // Losing the context would free these too, but a browser may not offer that extension.
      programs?.destroy()
      context.getExtension('WEBGL_lose_context')?.loseContext()
      // Only a terminal owns the target. Standalone renderers borrow the caller's canvas.
      if (surfaceDemand in options) clearBacking(options.canvas)
      throw cause
    }
  }

  [releaseBacking](): void {
    if (!this.backed) return
    this.backed = false
    this.frames.resize()
    clearBacking(this.canvas)
  }

  [prepareBacking](): boolean {
    if (this.state.kind === WebGlState.lost || this.state.kind === WebGlState.disposed) return false
    if (!this.backed) {
      this.backed = true
      this.needsFullRebuild = true
      this.resizeCanvas()
    }
    return this.frames.prepare(this.scheduler)
  }

  get canPaint(): boolean {
    return this.scheduler.canPaint
  }

  get hasPendingFrame(): boolean {
    return this.scheduler.hasPendingFrame
  }

  get hasPendingTimer(): boolean {
    return this.scheduler.hasPendingTimer
  }

  [seedBlinkPhase](phase: BlinkPhase): void {
    this.scheduler.seedBlinkPhase(phase)
  }

  clearTextureAtlas(): void {
    // Loaded faces may have changed, which moves this terminal to another shared rasterizer.
    this.replaceRasterizer()
    this.rasterizer.clear()
    this.resetAtlas()
  }

  private replaceRasterizer(): void {
    const next = acquireGlyphRasterizer(this.font, this.canvas)
    releaseGlyphRasterizer(this.rasterizer)
    this.rasterizer = next
  }

  private resetAtlas(): void {
    this.zigBuilder?.clearGlyphs()
    this.atlas.invalidateAll()
    // The cleared index rewrites every row; only records whose bytes changed upload.
    this.frames.invalidate()
    this.glyphsReset = true
    this.schedule()
  }

  notifySelectionChange(): void {
    this.invalidateAll()
  }

  notifyScroll(): void {
    this.refreshRows(0, this.grid.rows - 1)
  }

  notifyWrite(): void {
    this.scheduler.setCursorBlinkEnabled(false)
    this.synchronizeCursorBlink()
    if (this.state.kind === WebGlState.unavailable) {
      this.schedule()
      return
    }
    this.scheduler.scheduleWrite()
  }

  paintPending(): boolean {
    if (!this.backed && this.canPaint && !this.frames.demand?.released)
      return this[prepareBacking]()
    if (this.state.kind === WebGlState.unavailable || !this.scheduler.hasPendingFrame) return false
    this.scheduler.flush()
    return true
  }

  refreshRows(startRow: number, endRow: number): void {
    addOverlayRows(this.overlayRows, this.grid.rows, startRow, endRow)
    this.schedule()
  }

  schedule(): void {
    if (this.state.kind === WebGlState.unavailable) {
      this.scheduler.setDocumentVisible(this.documentVisible)
    }
    this.scheduler.schedule()
  }

  setCursorBlinkEnabled(enabled: boolean): void {
    if (this.cursorBlinkPreference === enabled) return
    this.cursorBlinkPreference = enabled
    this.synchronizeCursorBlink()
    this.schedule()
  }

  setReducedMotion(reduced: boolean): void {
    this.scheduler.textBlink?.setReducedMotion(reduced)
  }

  setDocumentVisible(visible: boolean): void {
    this.documentVisible = visible
    this.scheduler.setDocumentVisible(
      visible &&
        (this.state.kind === WebGlState.ready || this.state.kind === WebGlState.unavailable),
    )
  }

  setFocused(focused: boolean): void {
    if (this.focused === focused) return
    this.addCursorRow(this.cursor)
    this.focused = focused
    this.scheduler.setFocused(focused)
    this.schedule()
  }

  setInactiveCursorStyle(style: InactiveCursorStyle | undefined): void {
    if (this.inactiveCursorStyle === style) return
    this.addCursorRow(this.cursor)
    this.inactiveCursorStyle = style
    this.schedule()
  }

  setFont(font: TerminalFittedFont): void {
    const next = copyFittedFont(font)
    if (fittedFontsEqual(this.font, next)) return
    const geometryChanged = !fittedFontGeometryEquals(this.font, next)
    this.font = next
    if (geometryChanged) this.rebuildGeometry()
    this.replaceRasterizer()
    this.resetAtlas()
  }

  setTheme(theme: Partial<RendererTheme>): void {
    this.themeInput = mergeRendererTheme({ ...this.themeInput, ...theme })
    this.theme = canonicalRendererTheme(this.themeInput)
    this.invalidateAll()
  }

  resize(grid: RendererGridSize): void {
    const next = normalizeRendererGrid(grid)
    if (this.grid.columns === next.columns && this.grid.rows === next.rows) return
    for (let row = next.rows; row < this.grid.rows; row += 1) this.atlas.beginRow(row)
    this.grid = next
    this.rebuildGeometry()
    this.repaintNow()
  }

  async capturePixels(): Promise<Uint8Array> {
    if (this.state.kind !== WebGlState.ready || this.context.isContextLost()) {
      throw new Error('WebGL2 rendering context is unavailable')
    }
    return this.state.pass.capturePixels()
  }

  dispose(): void {
    if (this.state.kind === WebGlState.disposed) return
    this.frames.dispose()
    this.unsubscribeRenderRequest?.()
    this.scheduler.dispose()
    this.zigBuilder?.dispose()
    releaseGlyphRasterizer(this.rasterizer)
    this.canvas.removeEventListener('webglcontextlost', this.handleContextLost)
    this.canvas.removeEventListener('webglcontextrestored', this.handleContextRestored)
    if (this.state.kind === WebGlState.ready) this.state.pass.destroy()
    this.state = { kind: WebGlState.disposed }
    this.overlayRows.clear()
    this.context.getExtension('WEBGL_lose_context')?.loseContext()
  }

  private readonly handleContextLost = (event: Event): void => {
    event.preventDefault()
    this.suspendContext()
  }

  private readonly handleContextRestored = (): void => {
    if (this.state.kind !== WebGlState.lost) return
    this.state = { kind: WebGlState.unavailable }
    this.schedule()
    this.frames.demand?.wake()
  }

  private restoreContext(): void {
    try {
      const programs = new WebGlPrograms(this.context, this.textBlinkEnabled)
      this.state = { kind: WebGlState.ready, pass: this.createTextPass(programs) }
    } catch (cause) {
      this.scheduler.setDocumentVisible(false)
      this.frames.demand?.fail(cause)
      this.onError?.(cause)
      return
    }
    this.atlas.markAllForUpload()
    this.needsFullRebuild = true
    this.metrics.deviceRestores += 1
  }

  private suspendContext(): void {
    this.frames.invalidate()
    if (this.state.kind === WebGlState.disposed || this.state.kind === WebGlState.lost) return
    if (this.state.kind === WebGlState.ready) {
      this.atlasUploadedBytesOffset += this.state.pass.atlasUploadedBytes
      this.atlasUploadOperationsOffset += this.state.pass.atlasUploadOperations
      this.state.pass.destroy()
    }
    this.state = { kind: WebGlState.lost }
    this.scheduler.setDocumentVisible(false)
    this.onContextLost?.()
  }

  private createTextPass(programs: WebGlPrograms): WebGlTextPass {
    return new WebGlTextPass({
      atlasLayout: this.atlas.textureLayout,
      programs,
      context: this.context,
      height: this.grid.rows * this.font.deviceCellHeight,
      instanceCount: this.grid.columns * this.grid.rows,
      width: this.grid.columns * this.font.deviceCellWidth,
    })
  }

  private rebuildGeometry(): void {
    // Resizing reallocates both instance buffers empty, so byte-identical records must upload too.
    this.needsFullRebuild = true
    this.resizeCanvas()
    if (this.state.kind === WebGlState.ready) {
      this.state.pass.resize({
        height: this.grid.rows * this.font.deviceCellHeight,
        instanceCount: this.grid.columns * this.grid.rows,
        width: this.grid.columns * this.font.deviceCellWidth,
      })
    }
    this.frames.resize(this.grid.rows)
    this.overlayRows.clear()
  }

  private resizeCanvas(): void {
    if (!this.backed) return
    this.canvas.width = this.grid.columns * this.font.deviceCellWidth
    this.canvas.height = this.grid.rows * this.font.deviceCellHeight
    if (!('style' in this.canvas)) return
    this.canvas.style.width = `${this.grid.columns * this.font.cssCellWidth}px`
    this.canvas.style.height = `${this.grid.rows * this.font.cssCellHeight}px`
  }

  // A failed paint is this terminal's error; a shared frame or worker must not see it.
  private drawReporting(): void {
    if (!this.onError) return this.drawFrame()
    try {
      this.drawFrame()
    } catch (cause) {
      this.frames.demand?.fail(cause)
      this.onError(cause)
    }
  }

  private drawFrame(): void {
    if (!this.backed) return
    if (this.state.kind === WebGlState.unavailable && this.context.isContextLost()) {
      return this.suspendContext()
    }
    if (this.state.kind === WebGlState.unavailable) this.restoreContext()
    if (this.state.kind !== WebGlState.ready) return
    if (this.context.isContextLost()) return this.suspendContext()
    const pass = this.state.pass
    const damage = this.renderState.update()
    if (this.renderState.hasSnapshot === false) return
    const cursor = this.renderState.readCursor()
    this.updateCursor(cursor)
    this.synchronizeCursorBlink()
    const phaseVisible = this.frames.cursorVisible(this.scheduler)
    if (this.cursorPhaseVisible !== phaseVisible) this.addCursorRow(cursor)
    this.cursorPhaseVisible = phaseVisible
    try {
      this.drawZigFrame(pass, damage)
    } catch (cause) {
      this.needsFullRebuild = true
      this.frames.demand?.fail(cause)
      if (this.frameFailed) return
      this.frameFailed = true
      this.onError?.(cause)
    }
  }

  private drawZigFrame(pass: WebGlTextPass, damage: RenderStateDirty): void {
    const textBlink = this.scheduler.textBlink
    const phaseChanged = textBlink !== undefined && this.textPhaseVisible !== textBlink.visible
    const glyphsReset = this.glyphsReset
    const phaseOnly =
      !this.needsFullRebuild &&
      !glyphsReset &&
      damage === RenderStateDirty.False &&
      this.overlayRows.size === 0
    if (!this.renderState.createFrameBuilder)
      throw createGhosttyError('frame_builder', 'The GPU renderer requires a native frame builder')
    if (
      !this.needsFullRebuild &&
      !glyphsReset &&
      damage === RenderStateDirty.False &&
      this.overlayRows.size === 0 &&
      !phaseChanged
    ) {
      this.frames.notifyCleanUpdate(this.renderState)
      return
    }
    let builder = this.zigBuilder
    if (!builder || builder.columns !== this.grid.columns || builder.rows !== this.grid.rows) {
      this.zigBuilder = undefined
      builder?.dispose()
      builder = createConfiguredZigFrameBuilder(
        this.renderState,
        this.renderState.createFrameBuilder,
        this.grid,
        this.ligatures,
        this.bidi,
      )
      this.zigBuilder = builder
      this.needsFullRebuild = true
    }
    const options = {
      cellWidth: this.font.deviceCellWidth,
      cellHeight: this.font.deviceCellHeight,
      theme: this.theme,
      cursor: renderCursorState(
        this.cursor,
        this.cursorPhaseVisible,
        this.focused ? undefined : this.inactiveCursorStyle,
      ),
      full: this.needsFullRebuild,
      stableRows: true,
      overlayRows: this.overlayRows,
      ligatureCursor: this.ligatures
        ? ligatureCursor(this.cursor, this.focused ? undefined : this.inactiveCursorStyle)
        : undefined,
    }
    const status = phaseOnly ? 0 : buildZigFrame(builder, this.atlas, this.rasterizer, options)
    if (status !== 0) {
      throw createGhosttyError(
        'frame_builder',
        `The native frame could not be built after atlas recovery (status ${status})`,
      )
    }
    if (textBlink) {
      textBlink.setNeeded(builder.blinkingRows > 0)
      this.textPhaseVisible = textBlink.visible
    }
    const updates = phaseOnly ? [] : builder.changedRanges()
    pass.syncAtlas(this.atlas.consumeUploads())
    const operations = pass.uploadFrame(builder, updates)
    const blinkChanged = textBlink ? pass.setTextVisible(this.textPhaseVisible) : false
    // Persistent records can report terminal damage without changing either GPU buffer.
    // Reinserted glyph bitmaps can change pixels under byte-identical instance records.
    const drawn = Boolean(options.full || glyphsReset || operations > 0 || blinkChanged)
    const draws = drawn ? pass.submit() : 0
    if (this.context.isContextLost()) {
      this.suspendContext()
      return
    }
    let rows: readonly RenderRow[] | undefined
    if (this.frames.requiresFullRows) {
      rows =
        options.full || glyphsReset
          ? this.renderState.readRows({ packed: true })
          : this.rowsToRebuild(damage)
    }
    const frame = this.captureFrame(
      rows,
      updates.map((update) => update.row),
    )
    try {
      if (damage !== RenderStateDirty.False) this.renderState.acknowledge()
      if (drawn) {
        this.recordFrame(pass, phaseOnly ? 0 : builder.rowRebuilds, operations, draws)
        this.metrics.zigFrames += 1
      }
      this.needsFullRebuild = false
      this.glyphsReset = false
      this.frameFailed = false
      this.overlayRows.clear()
      frame?.accept()
    } finally {
      frame?.discard()
    }
    frame?.notify(drawn ? 'drawn' : 'retained')
  }

  private rowsToRebuild(damage: RenderStateDirty): readonly RenderRow[] {
    return collectRowsToRebuild(this.renderState, damage, this.needsFullRebuild, this.overlayRows)
  }

  private addCursorRow(cursor: RenderCursorSnapshot | undefined): void {
    const row = cursor?.viewport?.y
    if (row === undefined || row < 0 || row >= this.grid.rows) return
    this.overlayRows.add(row)
  }

  private updateCursor(cursor: RenderCursorSnapshot): void {
    if (this.cursor && cursorEquals(this.cursor, cursor)) return
    this.addCursorRow(this.cursor)
    this.addCursorRow(cursor)
    this.cursor = cursor
  }

  private synchronizeCursorBlink(): void {
    synchronizeCursorBlink(this.scheduler, this.cursor, this.cursorBlinkPreference)
  }

  private invalidateAll(): void {
    this.frames.invalidate()
    this.needsFullRebuild = true
    this.schedule()
  }

  // Assigning the canvas size wiped the backbuffer; a scheduled frame would
  // present it empty once before repainting.
  private repaintNow(): void {
    this.needsFullRebuild = true
    if (this.state.kind === WebGlState.unavailable) {
      this.scheduler.setDocumentVisible(this.documentVisible)
    }
    this.scheduler.flush()
  }

  private recordFrame(
    pass: WebGlTextPass,
    rebuiltRows: number,
    operations: number,
    draws: number,
  ): void {
    this.metrics.atlasCacheHits = this.atlas.cacheHitCount
    this.metrics.atlasCacheMisses = this.atlas.cacheMissCount
    this.metrics.atlasEvictions = this.atlas.evictionCount
    this.metrics.atlasPages = this.atlas.pageCount
    this.metrics.atlasUploadedBytes = this.atlasUploadedBytesOffset + pass.atlasUploadedBytes
    this.metrics.atlasUploadOperations =
      this.atlasUploadOperationsOffset + pass.atlasUploadOperations
    this.metrics.draws += draws
    this.metrics.instanceUploadOperations += operations
    this.metrics.rebuiltRows += rebuiltRows
    this.metrics.submittedFrames += 1
    this.metrics.uploadedBytes += pass.frameUploadedBytes
  }

  private captureFrame(
    rows: readonly RenderRow[] | undefined,
    changed = rows?.map((row) => row.y) ?? [],
  ): PreparedFrame | undefined {
    return captureGpuFrame(
      this.frames,
      this.renderState,
      this.bidi,
      this.cursor,
      this.cursorPhaseVisible,
      this.focused ? undefined : this.inactiveCursorStyle,
      rows,
      changed,
    )
  }
}
