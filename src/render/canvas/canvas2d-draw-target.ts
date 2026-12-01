import type { TerminalFittedFont } from '../../term/types.js'
import type { CanvasPaintColor } from './colors.js'
import type { Canvas2dContext } from './painter.js'
import { underlineDash, type PatternUnderline, type RowDrawTarget } from './row-draw-target.js'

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
      this.context.beginPath()
      this.context.rect(x, y, width, height)
      this.context.clip()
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
    style: PatternUnderline,
    x: number,
    y: number,
    width: number,
    color: CanvasPaintColor,
  ): void {
    if (style === 'wavy') {
      this.drawWave(x, y, width, color)
      return
    }
    this.context.save()
    try {
      this.context.beginPath()
      this.context.setLineDash(underlineDash(style))
      this.context.moveTo(x, y + 0.5)
      this.context.lineTo(x + width, y + 0.5)
      this.context.lineWidth = 1
      this.context.strokeStyle = color.css
      this.context.stroke()
    } finally {
      this.context.restore()
    }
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
      this.context.beginPath()
      this.context.rect(cellX, cellY, span * font.deviceCellWidth, font.deviceCellHeight)
      this.context.clip()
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

  private drawWave(x: number, y: number, width: number, color: CanvasPaintColor): void {
    this.context.beginPath()
    for (let offset = 0; offset < width; offset += 1) {
      const targetY = y - 1 + Math.sin(offset * (Math.PI / 2))
      if (offset === 0) this.context.moveTo(x, targetY)
      if (offset > 0) this.context.lineTo(x + offset, targetY)
    }
    this.context.lineWidth = 1
    this.context.strokeStyle = color.css
    this.context.stroke()
  }
}
