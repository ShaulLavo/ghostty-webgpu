import type { RowBidiMapper } from '../../bidi/row.js'
import { paintedBidiCursor } from '../../bidi/loader.js'
import { rowNeedsTextBlink } from './text-blink.js'
import { prepareBacking, releaseBacking } from './surface.js'
import { FrameObserver } from './frame-observer.js'
import { RenderStateDirty } from '../../core/abi.js'
import type { ReadRowsOptions, RenderCursorSnapshot, RenderRow } from '../../core/types.js'
import type { TerminalFittedFont } from '../../term/types.js'
import { fittedFontsEqual } from '../../term/fit-math.js'
import {
  browserRenderClock,
  canonicalRendererTheme,
  copyFittedFont,
  mergeRendererTheme,
  normalizeRendererGrid,
} from './config.js'
import { addOverlayRows, cursorEquals } from './gpu-frame.js'
import { ligatureCursor, renderCursorState, type InactiveCursorStyle } from './cursor.js'
import type { CanonicalRendererTheme, CursorState, RendererTheme } from './instances/types.js'
import type { RendererGridSize, RenderStateSource, WebGpuTerminalRendererOptions } from './types.js'
import { captureBlinkPhase, RenderScheduler, seedBlinkPhase, type BlinkPhase } from './scheduler.js'
export interface RowRendererMetrics {
  paintedCells: number
  paintedRows: number
  submittedFrames: number
}

export type RowThemeInvalidation = 'all' | 'cursor'

export interface RowRendererSurface {
  readonly paintsCanvas: boolean
  beginFrame?(): void
  release?(): void
  dispose(): void
  paint(
    row: RenderRow,
    cursor: CursorState | undefined,
    textVisible: boolean,
    blinking: boolean,
    joinCursor?: CursorState,
  ): void
  resize(font: TerminalFittedFont, grid: RendererGridSize): void
  setTheme(theme: CanonicalRendererTheme): RowThemeInvalidation
}

export class RowTerminalRenderer {
  private readonly bidi?: RowBidiMapper
  private cursor?: RenderCursorSnapshot
  private cursorBlinkPreference: boolean
  private cursorPhaseVisible = true
  private textPhaseVisible = true
  private readonly blinkingRows = new Set<number>()
  private disposed = false
  private focused = false
  private font: TerminalFittedFont
  private grid: RendererGridSize
  private inactiveCursorStyle?: InactiveCursorStyle
  readonly metrics: RowRendererMetrics = {
    paintedCells: 0,
    paintedRows: 0,
    submittedFrames: 0,
  }
  private needsFullRebuild = true
  private backed = true
  protected readonly frames: FrameObserver
  private readonly overlayRows = new Set<number>()
  private readonly renderState: RenderStateSource
  private readonly unsubscribeRenderRequest?: () => void
  private readonly scheduler: RenderScheduler
  private theme: CanonicalRendererTheme
  private themeInput: RendererTheme

  constructor(
    options: WebGpuTerminalRendererOptions,
    private readonly surface: RowRendererSurface,
    bidi?: RowBidiMapper,
  ) {
    this.bidi = bidi
    this.cursorBlinkPreference = options.cursorBlink ?? false
    this.font = copyFittedFont(options.font)
    this.grid = normalizeRendererGrid({
      columns: options.columns,
      rows: options.rows,
    })
    this.frames = new FrameObserver(
      options.retainDisplayedText
        ? { ...options, retainDisplayedText: false, needsFrameRows: () => true }
        : options,
    )
    this.backed = this.frames.startsBacked
    this.renderState = options.renderState
    this.themeInput = mergeRendererTheme(options.theme)
    this.theme = canonicalRendererTheme(this.themeInput)
    this.surface.setTheme(this.theme)
    this.frames.resize(this.grid.rows)
    this.resizeCanvas()
    this.scheduler = new RenderScheduler({
      textBlink: options.textBlink,
      clock: options.schedulerClock ?? browserRenderClock(),
      onFrame: () => this.drawFrame(),
      presentation: options.presentation,
    })
    this.setReducedMotion(options.reducedMotion ?? false)
    this.unsubscribeRenderRequest = this.renderState.subscribeRenderRequest?.(() =>
      this.scheduler.schedule(),
    )
    if (surface.paintsCanvas) this.frames.activateCanvasImage()
    this.scheduler.schedule()
  }

  [releaseBacking](): void {
    if (!this.backed) return
    this.frames.resize()
    this.needsFullRebuild = true
    if (!this.surface.paintsCanvas) return
    this.backed = false
    this.surface.release?.()
  }

  [prepareBacking](): boolean {
    if (this.disposed) return false
    if (!this.backed) {
      try {
        this.surface.resize(this.font, this.grid)
        this.backed = true
      } catch (cause) {
        // The canvas may already be sized when the pixel compositor runs out of memory.
        this.surface.release?.()
        throw cause
      }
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

  [captureBlinkPhase](): BlinkPhase {
    return { cursorVisible: this.scheduler.cursorVisible, textVisible: this.textPhaseVisible }
  }

  [seedBlinkPhase](phase: BlinkPhase): void {
    this.scheduler.seedBlinkPhase(phase)
  }

  clearTextureAtlas(): void {
    this.invalidateAll()
  }

  notifyScroll(): void {
    this.invalidateAll()
  }

  notifySelectionChange(): void {
    this.invalidateAll()
  }

  notifyWrite(): void {
    this.resetCursorBlink()
    this.scheduler.scheduleWrite()
  }

  refreshRows(startRow: number, endRow: number): void {
    addOverlayRows(this.overlayRows, this.grid.rows, startRow, endRow)
    this.scheduler.schedule()
  }

  /** The context reports the low-latency `desynchronized` attribute. */
  get desynchronized(): boolean {
    return false
  }

  schedule(): void {
    this.scheduler.schedule()
  }

  setCursorBlinkEnabled(enabled: boolean): void {
    if (this.cursorBlinkPreference === enabled) return
    this.cursorBlinkPreference = enabled
    this.synchronizeCursorBlink()
  }

  setReducedMotion(reduced: boolean): void {
    this.scheduler.textBlink?.setReducedMotion(reduced)
  }

  setDocumentVisible(visible: boolean): void {
    this.scheduler.setDocumentVisible(visible)
  }

  setFocused(focused: boolean): void {
    if (this.focused === focused) return
    this.addCursorRow(this.cursor)
    this.focused = focused
    this.scheduler.setFocused(focused)
  }

  setInactiveCursorStyle(style: InactiveCursorStyle | undefined): void {
    if (this.inactiveCursorStyle === style) return
    this.addCursorRow(this.cursor)
    this.inactiveCursorStyle = style
    this.scheduler.schedule()
  }

  setFont(font: TerminalFittedFont): void {
    const next = copyFittedFont(font)
    if (fittedFontsEqual(this.font, next)) return
    if (this.backed) this.surface.resize(next, this.grid)
    this.font = next
    this.frames.resize(this.grid.rows)
    this.invalidateAll()
  }

  setTheme(theme: Partial<RendererTheme>): void {
    this.themeInput = mergeRendererTheme({ ...this.themeInput, ...theme })
    this.theme = canonicalRendererTheme(this.themeInput)
    if (this.surface.setTheme(this.theme) === 'cursor') {
      const y = Math.max(0, Math.min(this.grid.rows - 1, this.cursor?.viewport?.y ?? 0))
      this.refreshRows(y, y)
      return
    }
    this.invalidateAll()
  }

  resize(grid: RendererGridSize): void {
    const next = normalizeRendererGrid(grid)
    if (this.gridEquals(next)) return
    this.grid = next
    this.resizeCanvas()
    this.frames.resize(this.grid.rows)
    this.overlayRows.clear()
    this.repaintNow()
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.frames.dispose()
    this.unsubscribeRenderRequest?.()
    this.scheduler.dispose()
    this.surface.dispose()
    this.overlayRows.clear()
  }

  private addCursorRow(cursor: RenderCursorSnapshot | undefined): void {
    const row = cursor?.viewport?.y
    if (row === undefined) return
    if (row < 0 || row >= this.grid.rows) return
    this.overlayRows.add(row)
  }

  private drawFrame(): void {
    if (this.disposed || !this.backed) return
    const damage = this.renderState.update()
    if (this.renderState.hasSnapshot === false) return
    const cursor = this.renderState.readCursor()
    this.updateCursor(cursor)
    this.synchronizeCursorBlink()
    const phaseVisible = this.frames.cursorVisible(this.scheduler)
    if (this.cursorPhaseVisible !== phaseVisible) this.addCursorRow(cursor)
    this.cursorPhaseVisible = phaseVisible
    if (this.scheduler.textBlink) this.updateTextBlinkPhase(this.scheduler.textBlink.visible)
    if (this.needsFullRebuild) this.blinkingRows.clear()
    const rows = this.rowsToPaint(damage)
    if (rows.length === 0) {
      if (damage === RenderStateDirty.False && !this.needsFullRebuild)
        this.frames.notifyCleanUpdate(this.renderState)
      return
    }
    const style = this.focused ? undefined : this.inactiveCursorStyle
    const cursorState = paintedBidiCursor(
      this.bidi,
      this.renderState,
      renderCursorState(this.cursor, this.cursorPhaseVisible, style),
    )
    const joinCursor = paintedBidiCursor(
      this.bidi,
      this.renderState,
      ligatureCursor(this.cursor, style),
    )
    this.surface.beginFrame?.()
    for (const row of rows) this.paintRow(row, cursorState, joinCursor)
    this.scheduler.textBlink?.setNeeded(this.blinkingRows.size > 0)
    if (damage !== RenderStateDirty.False) this.renderState.acknowledge()
    this.metrics.paintedRows += rows.length
    this.metrics.submittedFrames += 1
    this.needsFullRebuild = false
    this.overlayRows.clear()
    this.emitFrame(rows)
  }

  private emitFrame(
    rows: readonly RenderRow[] | undefined,
    changed = rows?.map((row) => row.y) ?? [],
  ): void {
    if (!this.cursor) return
    this.frames.emit(
      this.renderState,
      this.cursor,
      paintedBidiCursor(
        this.bidi,
        this.renderState,
        renderCursorState(
          this.cursor,
          this.cursorPhaseVisible,
          this.focused ? undefined : this.inactiveCursorStyle,
        ),
      ),
      changed,
      rows,
      this.surface.paintsCanvas ? 'drawn' : 'retained',
    )
  }

  private gridEquals(grid: RendererGridSize): boolean {
    return this.grid.columns === grid.columns && this.grid.rows === grid.rows
  }

  private invalidateAll(): void {
    this.frames.invalidate()
    this.needsFullRebuild = true
    this.scheduler.schedule()
  }

  // Assigning the canvas size wiped the backbuffer; a scheduled frame would
  // present it empty once before repainting.
  private repaintNow(): void {
    this.needsFullRebuild = true
    this.scheduler.flush()
  }

  private paintRow(
    row: RenderRow,
    cursor: CursorState | undefined,
    joinCursor: CursorState | undefined,
  ): void {
    if (row.y < 0 || row.y >= this.grid.rows) return
    let blinking = false
    if (this.scheduler.textBlink) {
      blinking = rowNeedsTextBlink(row)
      if (blinking) this.blinkingRows.add(row.y)
      else this.blinkingRows.delete(row.y)
    }
    const painted = this.bidi ? this.bidi.paint(row) : row
    this.surface.paint(painted, cursor, this.textPhaseVisible, blinking, joinCursor)
    this.metrics.paintedCells += row.packed?.length ?? row.cells.length
  }

  private updateTextBlinkPhase(visible: boolean): void {
    if (this.textPhaseVisible === visible) return
    for (const row of this.blinkingRows) this.overlayRows.add(row)
    this.textPhaseVisible = visible
  }

  private resetCursorBlink(): void {
    this.scheduler.setCursorBlinkEnabled(false)
    this.synchronizeCursorBlink()
  }

  private resizeCanvas(): void {
    if (this.backed) this.surface.resize(this.font, this.grid)
  }

  protected readRows(options: ReadRowsOptions = {}): readonly RenderRow[] {
    return this.renderState.readRows(options)
  }

  private rowsToPaint(damage: RenderStateDirty): readonly RenderRow[] {
    if (this.needsFullRebuild) return this.readRows()
    const rows = new Map<number, RenderRow>()
    if (damage !== RenderStateDirty.False) {
      for (const row of this.readRows({ dirtyOnly: true })) rows.set(row.y, row)
    }
    if (this.overlayRows.size === 0) return [...rows.values()]
    const missing = new Set([...this.overlayRows].filter((row) => !rows.has(row)))
    if (missing.size === 0) return [...rows.values()]
    for (const row of this.readRows({ rows: missing })) {
      if (missing.has(row.y)) rows.set(row.y, row)
    }
    const sorted = Array.from(rows.values())
    sorted.sort((left, right) => left.y - right.y)
    return sorted
  }

  private synchronizeCursorBlink(): void {
    const cursor = this.cursor
    const enabled =
      this.cursorBlinkPreference &&
      (cursor?.blinking ?? false) &&
      (cursor?.visible ?? false) &&
      cursor?.viewport !== undefined
    this.scheduler.setCursorBlinkEnabled(enabled)
  }

  private updateCursor(cursor: RenderCursorSnapshot): void {
    const previous = this.cursor
    if (previous && cursorEquals(previous, cursor)) return
    this.addCursorRow(previous)
    this.addCursorRow(cursor)
    this.cursor = cursor
  }
}
