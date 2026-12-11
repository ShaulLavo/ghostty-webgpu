import { createGhosttyError } from '../../core/error.js'
import type { Canvas2dContext } from '../canvas/painter.js'
import { RGBA_BYTES_PER_PIXEL } from '../shared/atlas/types.js'

export interface FrameOutput {
  readonly offset: number
  readonly width: number
  readonly height: number
  readonly generation: number
}

interface FrameView extends FrameOutput {
  readonly buffer: ArrayBuffer
  readonly image: ImageData
}

export class PixelFrame {
  readonly metrics = {
    handoffGets: 0,
    handoffReuses: 0,
    imageAllocations: 0,
    bufferChanges: 0,
    offsetChanges: 0,
    shapeChanges: 0,
    generationChanges: 0,
    uploadedRegions: 0,
    uploadedPixelBytes: 0,
    copiedFrameBytes: 0,
  }
  private readonly dirty = new Set<number>()
  private dirtyLeft = Infinity
  private dirtyRight = 0
  private view?: FrameView
  private rowHeight = 0
  private output?: FrameOutput

  constructor(
    private readonly memory: WebAssembly.Memory,
    private readonly context: Canvas2dContext,
  ) {}

  bind(output: FrameOutput, rowHeight: number): void {
    this.validate(output)
    if (!Number.isSafeInteger(rowHeight) || rowHeight <= 0 || output.height % rowHeight !== 0)
      throw createGhosttyError('canvas.frame', 'Canvas pixel rows require integer device geometry')
    const old = this.output
    const oldRowHeight = this.rowHeight
    this.output = { ...output }
    this.rowHeight = rowHeight
    if (old && this.sameOutput(old, output) && oldRowHeight === rowHeight) return
    this.dirty.clear()
    this.dirtyLeft = 0
    this.dirtyRight = output.width
    for (let y = 0; y < output.height / rowHeight; y++) this.dirty.add(y)
  }

  markRow(y: number, x = 0, width = this.requireOutput().width): void {
    const output = this.requireOutput()
    if (!Number.isSafeInteger(y) || y < 0 || y >= output.height / this.rowHeight)
      throw createGhosttyError('canvas.frame', 'Canvas dirty row exceeds the framebuffer')
    if (
      !Number.isSafeInteger(x) ||
      !Number.isSafeInteger(width) ||
      x < 0 ||
      width < 0 ||
      x + width > output.width
    )
      throw createGhosttyError('canvas.frame', 'Canvas dirty columns exceed the framebuffer')
    if (width === 0) return
    this.dirtyLeft = Math.min(this.dirtyLeft, x)
    this.dirtyRight = Math.max(this.dirtyRight, x + width)
    this.dirty.add(y)
  }

  /** Moves pending damage after the output canvas has transported the same rows. */
  transportDirtyRows(offset: number): void {
    const output = this.requireOutput()
    if (!Number.isSafeInteger(offset))
      throw createGhosttyError('canvas.frame', 'Canvas row transport requires an integer offset')
    if (this.dirty.size === 0) return
    const first = Math.max(0, offset)
    const last = output.height / this.rowHeight + Math.min(0, offset)
    const moved = new Set<number>()
    for (const y of this.dirty) {
      const target = y + offset
      if (target >= first && target < last) moved.add(target)
      // Pixels outside the destination band stay at their existing screen coordinates.
      if (y < first || y >= last) moved.add(y)
    }
    this.dirty.clear()
    for (const y of moved) this.dirty.add(y)
    if (this.dirty.size !== 0) return
    this.dirtyLeft = Infinity
    this.dirtyRight = 0
  }

  present(): void {
    if (this.dirty.size === 0) return
    const image = this.getImage()
    const rows = Array.from(this.dirty)
    rows.sort((left, right) => left - right)
    let first = rows[0]!
    let last = first
    for (const row of rows.slice(1)) {
      if (row === last + 1) {
        last = row
        continue
      }
      this.presentRows(image, first, last)
      first = row
      last = row
    }
    this.presentRows(image, first, last)
    this.dirty.clear()
    this.dirtyLeft = Infinity
    this.dirtyRight = 0
  }

  invalidate(): void {
    this.view = undefined
    const output = this.output
    if (!output) return
    this.dirtyLeft = 0
    this.dirtyRight = output.width
    for (let y = 0; y < output.height / this.rowHeight; y++) this.dirty.add(y)
  }

  dispose(): void {
    this.dirty.clear()
    this.output = undefined
    this.view = undefined
  }

  getImage(): ImageData {
    const output = this.requireOutput()
    const buffer = this.validate(output)
    this.metrics.handoffGets += 1
    const old = this.view
    if (old && old.buffer === buffer && this.sameOutput(old, output)) {
      this.metrics.handoffReuses += 1
      return old.image
    }
    if (old) {
      this.metrics.bufferChanges += Number(old.buffer !== buffer)
      this.metrics.offsetChanges += Number(old.offset !== output.offset)
      this.metrics.shapeChanges += Number(
        old.width !== output.width || old.height !== output.height,
      )
      this.metrics.generationChanges += Number(old.generation !== output.generation)
    }
    const image = new ImageData(
      new Uint8ClampedArray(
        buffer,
        output.offset,
        output.width * output.height * RGBA_BYTES_PER_PIXEL,
      ),
      output.width,
      output.height,
    )
    this.metrics.imageAllocations += 1
    this.view = { ...output, buffer, image }
    return image
  }

  private presentRows(image: ImageData, first: number, last: number): void {
    if (image.data.buffer !== this.memory.buffer)
      throw createGhosttyError('canvas.frame', 'Canvas pixel memory changed during presentation')
    const top = first * this.rowHeight
    const height = (last - first + 1) * this.rowHeight
    const width = this.dirtyRight - this.dirtyLeft
    this.context.putImageData(image, 0, 0, this.dirtyLeft, top, width, height)
    this.metrics.uploadedRegions += 1
    this.metrics.uploadedPixelBytes += width * height * 4
  }

  private sameOutput(left: FrameOutput, right: FrameOutput): boolean {
    return (
      left.offset === right.offset &&
      left.width === right.width &&
      left.height === right.height &&
      left.generation === right.generation
    )
  }

  private validate(output: FrameOutput): ArrayBuffer {
    const buffer = this.memory.buffer
    const length = output.width * output.height * 4
    if (!(buffer instanceof ArrayBuffer))
      throw createGhosttyError('canvas.frame', 'Canvas pixels require ordinary WASM memory')
    if (!Number.isSafeInteger(output.offset) || output.offset < 0)
      throw createGhosttyError(
        'canvas.frame',
        'Canvas framebuffer requires a nonnegative integer offset',
      )
    if (
      !Number.isSafeInteger(output.width) ||
      !Number.isSafeInteger(output.height) ||
      output.width <= 0 ||
      output.height <= 0
    )
      throw createGhosttyError(
        'canvas.frame',
        'Canvas framebuffer requires positive integer dimensions',
      )
    if (!Number.isSafeInteger(output.generation) || output.generation < 0)
      throw createGhosttyError(
        'canvas.frame',
        'Canvas framebuffer requires a valid memory generation',
      )
    if (!Number.isSafeInteger(length) || output.offset > buffer.byteLength - length)
      throw createGhosttyError('canvas.frame', 'Canvas framebuffer exceeds current memory')
    return buffer
  }

  private requireOutput(): FrameOutput {
    if (this.output) return this.output
    throw createGhosttyError('canvas.frame', 'Canvas framebuffer is unavailable')
  }
}
