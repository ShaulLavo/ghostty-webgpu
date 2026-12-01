import type { TerminalFittedFont } from '../../term/types.js'
import type { Canvas2dContext, CanvasPaintColor, RowDrawTarget } from '../shared/row-draw-target.js'

export class Canvas2dDrawTarget implements RowDrawTarget {
  readonly stampedGlyphs = false
  private fill?: string
  private alpha = 1

  constructor(readonly context: Canvas2dContext) {}

  beginRowClip(x: number, y: number, width: number, height: number): void {
    this.fill = undefined
    this.alpha = 1
    this.context.save()
    try {
      this.clipRect(x, y, width, height)
    } catch (cause) {
      this.context.restore()
      throw cause
    }
  }

  endRowClip(_painted: boolean): void {
    this.context.restore()
  }

  clearRect(x: number, y: number, width: number, height: number): void {
    this.context.clearRect(x, y, width, height)
  }

  fillRect(
    x: number,
    y: number,
    width: number,
    height: number,
    color: CanvasPaintColor,
    alpha = 1,
  ): void {
    this.setFill(color.css)
    this.setAlpha(alpha)
    this.context.fillRect(x, y, width, height)
  }

  strokeRect(
    x: number,
    y: number,
    width: number,
    height: number,
    lineWidth: number,
    color: CanvasPaintColor,
  ): void {
    this.context.strokeStyle = color.css
    this.context.lineWidth = lineWidth
    this.context.strokeRect(x, y, width, height)
  }

  strokeUnderline(
    x: number,
    y: number,
    width: number,
    color: CanvasPaintColor,
    dash?: number[],
  ): void {
    const context = this.context
    if (dash) context.save()
    try {
      context.beginPath()
      if (dash) {
        context.setLineDash(dash)
        context.moveTo(x, y + 0.5)
        context.lineTo(x + width, y + 0.5)
      } else {
        this.traceWave(x, y, width)
      }
      context.lineWidth = 1
      context.strokeStyle = color.css
      context.stroke()
    } finally {
      if (dash) context.restore()
    }
  }

  strokeWavyUnderline(x: number, y: number, width: number, color: CanvasPaintColor): void {
    this.strokeUnderline(x, y, width, color)
  }

  drawGlyph(
    text: string,
    cellX: number,
    cellY: number,
    span: number,
    _style: number,
    color: CanvasPaintColor,
    alpha: number,
    font: TerminalFittedFont,
    characterWidth: number,
  ): void {
    this.setFill(color.css)
    this.setAlpha(alpha)
    const x = cellX + font.charLeft + characterWidth / 2
    const y = cellY + font.deviceBaseline
    if (font.settings.lineHeight >= 1) {
      this.context.fillText(text, x, y)
      return
    }
    this.context.save()
    try {
      this.clipRect(cellX, cellY, span * font.deviceCellWidth, font.deviceCellHeight)
      this.context.fillText(text, x, y)
    } finally {
      this.context.restore()
    }
  }

  private setAlpha(value: number): void {
    if (this.alpha === value) return
    this.context.globalAlpha = value
    this.alpha = value
  }

  private setFill(value: string): void {
    if (this.fill === value) return
    this.context.fillStyle = value
    this.fill = value
  }

  private clipRect(x: number, y: number, width: number, height: number): void {
    const context = this.context
    context.beginPath()
    context.rect(x, y, width, height)
    context.clip()
  }

  private traceWave(x: number, y: number, width: number): void {
    const context = this.context
    context.moveTo(x, y - 1)
    for (let offset = 1; offset < width; offset += 1) {
      context.lineTo(x + offset, y - 1 + Math.sin(offset * (Math.PI / 2)))
    }
  }
}
