import { paintedBidiCursor } from '../../bidi/loader.js'
import type { RowBidiMapper } from '../../bidi/row.js'
import { RenderStateDirty } from '../../core/abi.js'
import type { RenderCursorSnapshot, RenderRow } from '../../core/types.js'
import type { ZigFrameBuilder } from '../../core/zig-frame.js'
import { safeRendererInteger } from './config.js'
import { renderCursorState, type InactiveCursorStyle } from './cursor.js'
import type { FrameObserver, PreparedFrame } from './frame-observer.js'
import type { LigatureFinder } from './ligatures/finder.js'
import type { RenderScheduler } from './scheduler.js'
import type { RendererGridSize, RenderStateSource } from './types.js'

export function addOverlayRows(
  overlayRows: Set<number>,
  rowCount: number,
  startRow: number,
  endRow: number,
): void {
  const start = safeRendererInteger('startRow', startRow)
  const end = safeRendererInteger('endRow', endRow)
  if (start > end) throw new RangeError('startRow must not exceed endRow')
  if (end >= rowCount) throw new RangeError('endRow must be less than the renderer row count')
  for (let row = start; row <= end; row += 1) overlayRows.add(row)
}

export function replaceZigFrameBuilder(
  previous: ZigFrameBuilder | undefined,
  renderState: RenderStateSource,
  createFrameBuilder: NonNullable<RenderStateSource['createFrameBuilder']>,
  grid: RendererGridSize,
  ligatures: LigatureFinder | undefined,
  bidi: RowBidiMapper | undefined,
): ZigFrameBuilder {
  previous?.dispose()
  return createConfiguredZigFrameBuilder(renderState, createFrameBuilder, grid, ligatures, bidi)
}

export function cursorEquals(left: RenderCursorSnapshot, right: RenderCursorSnapshot): boolean {
  if (left.blinking !== right.blinking) return false
  if (left.passwordInput !== right.passwordInput) return false
  if (left.style !== right.style) return false
  if (left.visible !== right.visible) return false
  if (!left.viewport || !right.viewport) return left.viewport === right.viewport
  return (
    left.viewport.wideTail === right.viewport.wideTail &&
    left.viewport.x === right.viewport.x &&
    left.viewport.y === right.viewport.y
  )
}

export function collectRowsToRebuild(
  renderState: RenderStateSource,
  damage: RenderStateDirty,
  needsFullRebuild: boolean,
  overlayRows: ReadonlySet<number>,
): readonly RenderRow[] {
  if (needsFullRebuild) return renderState.readRows({ packed: true })
  const rows = new Map<number, RenderRow>()
  if (damage !== RenderStateDirty.False) {
    for (const row of renderState.readRows({
      packed: true,
      dirtyOnly: true,
    }))
      rows.set(row.y, row)
  }
  if (overlayRows.size === 0) return Array.from(rows.values())
  const missingRows = new Set<number>()
  for (const row of overlayRows) {
    if (!rows.has(row)) missingRows.add(row)
  }
  if (missingRows.size === 0) return Array.from(rows.values())
  for (const row of renderState.readRows({
    packed: true,
    rows: missingRows,
  })) {
    if (missingRows.has(row.y)) rows.set(row.y, row)
  }
  return Array.from(rows.values()).sort((left, right) => left.y - right.y)
}

export function synchronizeCursorBlink(
  scheduler: RenderScheduler,
  cursor: RenderCursorSnapshot | undefined,
  preference: boolean,
): void {
  const enabled =
    preference &&
    (cursor?.blinking ?? false) &&
    (cursor?.visible ?? false) &&
    cursor?.viewport !== undefined
  scheduler.setCursorBlinkEnabled(enabled)
}

export function captureGpuFrame(
  frames: FrameObserver,
  renderState: RenderStateSource,
  bidi: RowBidiMapper | undefined,
  cursor: RenderCursorSnapshot | undefined,
  cursorPhaseVisible: boolean,
  inactiveCursorStyle: InactiveCursorStyle | undefined,
  rows: readonly RenderRow[] | undefined,
  changed: readonly number[],
): PreparedFrame | undefined {
  if (!cursor) return
  return frames.capture(
    renderState,
    cursor,
    paintedBidiCursor(
      bidi,
      renderState,
      renderCursorState(cursor, cursorPhaseVisible, inactiveCursorStyle),
    ),
    changed,
    rows,
  )
}

function createConfiguredZigFrameBuilder(
  renderState: RenderStateSource,
  createFrameBuilder: NonNullable<RenderStateSource['createFrameBuilder']>,
  grid: RendererGridSize,
  ligatures: LigatureFinder | undefined,
  bidi: RowBidiMapper | undefined,
): ZigFrameBuilder {
  const builder = createFrameBuilder.call(renderState, grid.columns, grid.rows)
  if (ligatures) builder.setLigatures(ligatures)
  if (bidi) {
    builder.setBidiProjection(({ full, overlayRows, target }) => {
      const rows = full ? renderState.readRows() : renderState.readRows({ dirtyOnly: true })
      const overlays =
        full || overlayRows.size === 0 ? [] : renderState.readRows({ rows: overlayRows })
      bidi.writeProjection(rows.concat(overlays), target(), grid.columns)
    })
  }
  return builder
}
