import type { TerminalFittedFont } from '../../term/types.js'
import type { RgbColor } from '../../core/types.js'

export type Canvas2dContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D

export interface CanvasPaintColor extends Readonly<RgbColor> {
  readonly css: string
  readonly rgba: number
}

export type PatternUnderline = 'wavy' | 'dotted' | 'dashed'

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
    style: PatternUnderline,
    x: number,
    y: number,
    width: number,
    color: CanvasPaintColor,
  ): void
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

export function underlineDash(style: 'dotted' | 'dashed'): number[] {
  return style === 'dotted' ? [2, 2] : [5, 3]
}

export function fillSteppedUnderline(
  target: RowDrawTarget,
  x: number,
  y: number,
  width: number,
  color: CanvasPaintColor,
): void {
  for (let offset = 0; offset < width; offset += 2) {
    target.fillRect(x + offset, y - 1 - ((offset / 2) % 2), Math.min(2, width - offset), 1, color)
  }
}
