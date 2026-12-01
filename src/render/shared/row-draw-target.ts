import type { TerminalFittedFont } from '../../term/types.js'
import type { RgbColor } from '../../core/types.js'

export type Canvas2dContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D

export interface CanvasPaintColor extends Readonly<RgbColor> {
  readonly css: string
  readonly rgba: number
}

export interface RowDrawTarget {
  readonly stampedGlyphs: boolean
  readonly context?: Canvas2dContext
  beginRowClip(x: number, y: number, width: number, height: number): void
  endRowClip(painted: boolean): void
  clearRect(x: number, y: number, width: number, height: number): void
  fillRect(
    x: number,
    y: number,
    width: number,
    height: number,
    color: CanvasPaintColor,
    alpha?: number,
  ): void
  strokeRect(
    x: number,
    y: number,
    width: number,
    height: number,
    lineWidth: number,
    color: CanvasPaintColor,
  ): void
  strokeUnderline(
    x: number,
    y: number,
    width: number,
    color: CanvasPaintColor,
    dash: number[],
  ): void
  strokeWavyUnderline?(x: number, y: number, width: number, color: CanvasPaintColor): void
  drawGlyph(
    text: string,
    cellX: number,
    cellY: number,
    span: number,
    style: number,
    color: CanvasPaintColor,
    alpha: number,
    font: TerminalFittedFont,
    characterWidth: number,
  ): void
}
