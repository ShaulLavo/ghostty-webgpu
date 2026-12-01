import { createGhosttyError } from '../../core/error.js'
import type { TerminalFittedFont } from '../../term/types.js'
import { CanvasGlyphRasterizer } from '../shared/atlas/canvas-rasterizer.js'
import { glyphKey } from '../shared/atlas/key.js'
import type { GlyphBitmap, GlyphRasterizationInput } from '../shared/atlas/types.js'
import { ComposeKernel } from './kernel.js'
import type { Canvas2dContext, CanvasPaintColor, RowDrawTarget } from '../shared/row-draw-target.js'
import { PixelFrame } from './pixel-frame.js'
import type { PixelMetrics, PixelTarget, PixelTargetFactory } from './pixel-target.js'
import { StampCache, type ResidentStamp } from './stamp-cache.js'

type Rect = readonly [number, number, number, number]
type Primitive = 'fill' | 'outline' | 'dash'

export class PixelDrawTarget implements PixelTarget, RowDrawTarget {
  readonly target = this
  readonly stampedGlyphs = true
  readonly cellDamage = true
  readonly cache: StampCache
  readonly frame: PixelFrame
  metrics: PixelMetrics = {
    bufferMoves: 0,
    movedRows: 0,
    rasterReadbackBytes: 0,
    rowCopyBytes: 0,
    uploadedRegions: 0,
    uploadedPixelBytes: 0,
  }
  private clipX = 0
  private clipY = 0
  private clipRight = 0
  private clipBottom = 0
  private offset = 0
  private width = 0
  private height = 0
  private rowHeight = 0
  private generation = 0
  private fitted?: TerminalFittedFont
  private rasterizer?: CanvasGlyphRasterizer
  private primitiveCanvas?: HTMLCanvasElement | OffscreenCanvas
  private primitiveContext?: Canvas2dContext
  private presenting = false
  private disposed = false

  constructor(
    private readonly kernel: ComposeKernel,
    readonly context: Canvas2dContext,
  ) {
    this.cache = new StampCache(kernel)
    this.frame = new PixelFrame(kernel.memory, context)
  }

  setFont(font: TerminalFittedFont): void {
    this.requireWritable()
    this.fitted = font
    this.rasterizer = undefined
    this.cache.clear()
  }

  invalidate(): void {
    this.requireWritable()
    this.rasterizer = undefined
    this.cache.clear()
    this.frame.invalidate()
  }

  resize(width: number, height: number, rowHeight: number): void {
    this.requireWritable()
    if (
      !Number.isSafeInteger(width) ||
      !Number.isSafeInteger(height) ||
      !Number.isSafeInteger(rowHeight) ||
      width <= 0 ||
      height <= 0 ||
      rowHeight <= 0 ||
      height % rowHeight !== 0
    )
      throw createGhosttyError('canvas.frame', 'Canvas pixels require integer device geometry')
    this.frame.dispose()
    this.cache.resize(width, height)
    if (this.offset) this.kernel.release(this.offset)
    this.offset = 0
    this.width = 0
    this.height = 0
    this.rowHeight = 0
    this.clearClip()
    this.offset = this.kernel.allocate(width * height * 4)
    this.width = width
    this.height = height
    this.rowHeight = rowHeight
    this.generation += 1
    this.kernel.check(
      this.kernel.exports.compose_clear(this.offset, width, height, 0, 0, width, height),
    )
    this.frame.bind({ offset: this.offset, width, height, generation: this.generation }, rowHeight)
  }

  beginRowClip(x: number, y: number, width: number, height: number): void {
    this.requireWritable()
    if (!(width > 0 && height > 0)) {
      this.clearClip()
      return
    }
    const left = Math.max(0, Math.min(this.width, Math.floor(x)))
    const top = Math.max(0, Math.min(this.height, Math.floor(y)))
    const right = Math.max(left, Math.min(this.width, Math.ceil(x + width)))
    const bottom = Math.max(top, Math.min(this.height, Math.ceil(y + height)))
    if (!(right > left && bottom > top)) {
      this.clearClip()
      return
    }
    this.clipX = left
    this.clipY = top
    this.clipRight = right
    this.clipBottom = bottom
  }

  endRowClip(painted: boolean): void {
    const hasClip = this.hasClip()
    const clipX = this.clipX
    const clipY = this.clipY
    const clipWidth = this.clipRight - clipX
    const clipBottom = this.clipBottom
    this.clearClip()
    if (!painted || !hasClip) return
    const firstRow = Math.floor(clipY / this.rowHeight)
    const lastRow = Math.floor((clipBottom - 1) / this.rowHeight)
    for (let row = firstRow; row <= lastRow; row += 1) {
      this.frame.markRow(row, clipX, clipWidth)
    }
  }

  copyRows(offset: number): void {
    this.requireWritable()
    const rows = this.height / this.rowHeight
    if (!Number.isSafeInteger(offset) || Math.abs(offset) >= rows)
      throw createGhosttyError('canvas.frame', 'Canvas row transport exceeds the framebuffer')
    const source = Math.max(0, -offset) * this.rowHeight
    const target = Math.max(0, offset) * this.rowHeight
    this.kernel.check(
      this.kernel.exports.compose_move(
        this.offset,
        this.width,
        this.height,
        source,
        target,
        (rows - Math.abs(offset)) * this.rowHeight,
      ),
    )
    this.frame.transportDirtyRows(offset)
    this.metrics.bufferMoves += 1
    this.metrics.movedRows += rows - Math.abs(offset)
  }

  present(): void {
    this.requireWritable()
    this.presenting = true
    const regions = this.frame.metrics.uploadedRegions
    const bytes = this.frame.metrics.uploadedPixelBytes
    try {
      this.frame.present()
    } finally {
      this.metrics.uploadedRegions += this.frame.metrics.uploadedRegions - regions
      this.metrics.uploadedPixelBytes += this.frame.metrics.uploadedPixelBytes - bytes
      this.presenting = false
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.requireWritable()
    this.rasterizer = undefined
    this.primitiveCanvas = undefined
    this.primitiveContext = undefined
    this.clearClip()
    this.frame.dispose()
    this.cache.dispose()
    if (this.offset) this.kernel.release(this.offset)
    this.offset = 0
    this.disposed = true
  }

  clearRect(x: number, y: number, width: number, height: number): void {
    this.requireWritable()
    if (!this.hasClip() || !(width > 0 && height > 0)) return
    const left = Math.max(this.clipX, x)
    const top = Math.max(this.clipY, y)
    const right = Math.min(this.clipRight, x + width)
    const bottom = Math.min(this.clipBottom, y + height)
    if (!(right > left && bottom > top)) return
    this.kernel.check(
      this.kernel.exports.compose_clear(
        this.offset,
        this.width,
        this.height,
        left,
        top,
        right - left,
        bottom - top,
      ),
    )
  }

  fillRect(
    x: number,
    y: number,
    width: number,
    height: number,
    color: CanvasPaintColor,
    alpha = 1,
  ): void {
    this.requireWritable()
    if (!this.hasClip() || !(width > 0 && height > 0)) return
    if (
      !Number.isInteger(x) ||
      !Number.isInteger(y) ||
      !Number.isInteger(width) ||
      !Number.isInteger(height)
    ) {
      this.drawPrimitive('fill', x, y, width, height, 1, color.rgba, alpha)
      return
    }
    const left = Math.max(this.clipX, x)
    const top = Math.max(this.clipY, y)
    const right = Math.min(this.clipRight, x + width)
    const bottom = Math.min(this.clipBottom, y + height)
    if (!(right > left && bottom > top)) return
    this.kernel.check(
      this.kernel.exports.compose_fill(
        this.offset,
        this.width,
        this.height,
        left,
        top,
        right - left,
        bottom - top,
        color.rgba,
        Math.round(alpha * 65535),
      ),
    )
  }

  strokeRect(
    x: number,
    y: number,
    width: number,
    height: number,
    lineWidth: number,
    color: CanvasPaintColor,
  ): void {
    this.drawPrimitive('outline', x, y, width, height, lineWidth, color.rgba, 1)
  }

  strokeUnderline(
    x: number,
    y: number,
    width: number,
    color: CanvasPaintColor,
    dash: number[],
  ): void {
    this.drawPrimitive('dash', x, y + 0.5, width, 0, 1, color.rgba, 1, dash)
  }

  drawGlyph(
    text: string,
    x: number,
    y: number,
    cellSpan: number,
    style: number,
    color: CanvasPaintColor,
    alpha: number,
  ): void {
    this.requireWritable()
    if (!this.hasClip()) return
    const font = this.fitted
    if (!font) throw createGhosttyError('canvas.glyph', 'Canvas glyph font is unavailable')
    const input: GlyphRasterizationInput = {
      cellSpan,
      foreground: color,
      italic: style >= 2,
      text,
      weight: style % 2 ? 'bold' : 'normal',
    }
    const grayscaleKey = `glyph:${glyphKey(input, 'grayscale')}`
    const stamp = this.cache.getResolved(
      grayscaleKey,
      () => `glyph:${glyphKey(input, 'color')}`,
      () => this.getRasterizer(font).rasterize(input),
      () => this.stampClip(x, y),
    )
    if (stamp) this.compose(stamp, x, y, color.rgba, alpha)
  }

  private drawPrimitive(
    kind: Primitive,
    x: number,
    y: number,
    shapeWidth: number,
    shapeHeight: number,
    lineWidth: number,
    rgba: number,
    alpha: number,
    dash?: number[],
  ): void {
    this.requireWritable()
    if (!this.hasClip()) return
    const padding = kind === 'fill' ? 0 : lineWidth / 2 + 1
    const left = Math.floor(x - padding)
    const top = Math.floor(y - padding)
    const width = Math.ceil(x + shapeWidth + padding) - left
    const height = Math.ceil(y + shapeHeight + padding) - top
    if (!(width > 0 && height > 0)) return
    if (!this.intersectsClip(left, top, left + width, top + height)) return
    const shape = [x - left, y - top, shapeWidth, shapeHeight] as const
    const key = JSON.stringify(['primitive', kind, shape, lineWidth, dash])
    const stamp = this.cache.get(
      key,
      () => this.rasterPrimitive(kind, shape, width, height, lineWidth, dash),
      this.stampClip(left, top),
    )
    if (stamp) this.compose(stamp, left, top, rgba, alpha)
  }

  private getRasterizer(font: TerminalFittedFont): CanvasGlyphRasterizer {
    // Disable the rasterizer's JS bitmap cache so stamps stay strictly viewport-bounded in Wasm.
    this.rasterizer ??= new CanvasGlyphRasterizer({ font, canCache: () => false })
    return this.rasterizer
  }

  private getPrimitiveContext(width: number, height: number): Canvas2dContext {
    if (!this.primitiveCanvas || !this.primitiveContext) {
      const canvas =
        typeof OffscreenCanvas !== 'undefined'
          ? new OffscreenCanvas(width, height)
          : document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const context = canvas.getContext('2d', {
        willReadFrequently: true,
      }) as Canvas2dContext | null
      if (!context)
        throw createGhosttyError('canvas.stamp', 'Canvas path rasterization is unavailable')
      this.primitiveCanvas = canvas
      this.primitiveContext = context
      return context
    }
    if (this.primitiveCanvas.width < width) this.primitiveCanvas.width = width
    if (this.primitiveCanvas.height < height) this.primitiveCanvas.height = height
    this.primitiveContext.clearRect(0, 0, width, height)
    return this.primitiveContext
  }

  private rasterPrimitive(
    kind: Primitive,
    shape: Rect,
    width: number,
    height: number,
    lineWidth: number,
    dash?: number[],
  ): GlyphBitmap {
    const context = this.getPrimitiveContext(width, height)
    const [x, y, w, h] = shape
    switch (kind) {
      case 'fill':
        context.fillStyle = '#ffffff'
        context.fillRect(x, y, w, h)
        break
      case 'outline':
        context.strokeStyle = '#ffffff'
        context.lineWidth = lineWidth
        context.setLineDash([])
        context.strokeRect(x, y, w, h)
        break
      case 'dash':
        context.strokeStyle = '#ffffff'
        context.lineWidth = lineWidth
        context.setLineDash(dash ?? [])
        context.beginPath()
        context.moveTo(x, y)
        context.lineTo(x + w, y)
        context.stroke()
        break
    }
    const image = context.getImageData(0, 0, width, height)
    this.metrics.rasterReadbackBytes += image.data.byteLength
    const pixels = new Uint8Array(width * height)
    for (let i = 0; i < pixels.length; i++) pixels[i] = image.data[i * 4 + 3]!
    return { width, height, offsetX: 0, offsetY: 0, kind: 'grayscale', pixels }
  }

  private clearClip(): void {
    this.clipX = 0
    this.clipY = 0
    this.clipRight = 0
    this.clipBottom = 0
  }

  private hasClip(): boolean {
    return this.clipRight > this.clipX && this.clipBottom > this.clipY
  }

  private intersectsClip(left: number, top: number, right: number, bottom: number): boolean {
    return (
      Math.min(this.clipRight, right) > Math.max(this.clipX, left) &&
      Math.min(this.clipBottom, bottom) > Math.max(this.clipY, top)
    )
  }

  private stampClip(x: number, y: number): Rect {
    return [
      this.clipX - x,
      this.clipY - y,
      this.clipRight - this.clipX,
      this.clipBottom - this.clipY,
    ]
  }

  private compose(stamp: ResidentStamp, x: number, y: number, tint: number, alpha: number): void {
    if (!this.hasClip()) return
    const dx = x + stamp.left
    const dy = y + stamp.top
    if (!this.intersectsClip(dx, dy, dx + stamp.width, dy + stamp.height)) return
    const kind = stamp.encoding === 'a8' ? 1 : 4
    this.kernel.check(
      this.kernel.exports.compose_stamp(
        this.offset,
        this.width,
        this.height,
        stamp.offset,
        stamp.width,
        stamp.height,
        stamp.width * kind,
        kind,
        dx,
        dy,
        this.clipX,
        this.clipY,
        this.clipRight - this.clipX,
        this.clipBottom - this.clipY,
        tint,
        Math.round(alpha * 65535),
      ),
    )
  }

  private requireWritable(): void {
    if (this.disposed || this.presenting)
      throw createGhosttyError(
        'canvas.frame',
        'Canvas pixels are unavailable during presentation or disposal',
      )
  }
}

export async function createPixelTargetFactory(asset?: URL | string): Promise<PixelTargetFactory> {
  const kernel = await ComposeKernel.create(asset)
  return (_canvas, context) => new PixelDrawTarget(kernel, context)
}
