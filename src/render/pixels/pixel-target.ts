import type { TerminalFittedFont } from '../../term/types.js'
import type { RowDrawTarget } from '../canvas/row-draw-target.js'
import type { Canvas2dContext } from '../canvas/painter.js'

export interface PixelMetrics {
  bufferMoves: number
  movedRows: number
  rasterReadbackBytes: number
  rowCopyBytes: number
  uploadedRegions: number
  uploadedPixelBytes: number
}

export interface PixelTarget {
  readonly target: RowDrawTarget
  /** Row-scratch targets cannot preserve unchanged cells across alternating row paints. */
  readonly cellDamage?: boolean
  metrics: PixelMetrics
  setFont?(font: TerminalFittedFont): void
  invalidate?(): void
  resize(width: number, height: number, rowHeight: number): void
  /** Moves framebuffer rows after the output canvas has copied the same rows. */
  copyRows(offset: number): void
  present(): void
  dispose(): void
}

export type PixelTargetFactory = (
  canvas: HTMLCanvasElement | OffscreenCanvas,
  output: Canvas2dContext,
) => PixelTarget
