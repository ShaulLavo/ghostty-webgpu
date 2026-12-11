import { assertGhosttyResult, createGhosttyError } from './error.js'
import type { GhosttyRuntime } from './runtime.js'
import type { RgbColor } from './types.js'
import type {
  AtlasGlyph,
  AtlasPageIdentity,
  GlyphRasterizationInput,
} from '../render/shared/atlas/types.js'
import { contrastAdjustedColor } from './contrast.js'
import type {
  CanonicalRendererTheme,
  CursorState,
  RowInstanceUpdate,
} from '../render/shared/instances/types.js'
import type { LigatureFinder } from '../render/shared/ligatures/finder.js'

const frameBytes = 168

function packedColor(color: RgbColor): number {
  return color.r | (color.g << 8) | (color.b << 16)
}

function unpackedColor(color: number): RgbColor {
  return { r: color & 255, g: (color >>> 8) & 255, b: (color >>> 16) & 255 }
}

export interface ZigFrameOptions {
  cellWidth: number
  cellHeight: number
  theme: CanonicalRendererTheme
  cursor?: CursorState
  full: boolean
  overlayRows: ReadonlySet<number>
  stableRows?: boolean
  /** Cursor cell that splits joined runs, independent of the blink phase. */
  ligatureCursor?: { readonly x: number; readonly y: number }
}

export interface BidiProjectionOptions {
  readonly full: boolean
  readonly overlayRows: ReadonlySet<number>
  target(): Uint32Array
}

// The bridge owns instance construction; views are recreated after calls that may grow memory.
export class ZigFrameBuilder {
  private readonly allocations: { pointer: number; length: number }[] = []
  private readonly frame: number
  private readonly cellPointer: number
  private readonly glyphPointer: number
  private index = 0
  private readonly ranges: number
  private readonly missing: number
  private readonly mask: number
  private readonly entry: number
  private disposed = false
  private deferredGlyphs = false
  private ligatureHandle = 0
  private ligatureScratch = 0

  get hasDeferredGlyphs(): boolean {
    return this.deferredGlyphs
  }

  get isDisposed(): boolean {
    return this.disposed
  }

  get isActive(): boolean {
    if (this.disposed) return false
    try {
      this.ensureOwnerActive()
      return true
    } catch {
      return false
    }
  }

  constructor(
    private readonly runtime: GhosttyRuntime,
    private readonly state: number,
    private readonly iterator: number,
    private readonly cells: number,
    readonly columns: number,
    readonly rows: number,
    private readonly ensureOwnerActive: () => void,
    private readonly prepareSnapshot: () => void = () => {},
  ) {
    try {
      this.frame = this.allocate(frameBytes)
      this.setUint(112, 0)
      this.setUint(124, 0)
      this.setUint(128, 0)
      this.setUint(132, 0)
      this.setUint(136, 0)
      for (let offset = 140; offset <= 160; offset += 4) this.setUint(offset, 0)
      this.cellPointer = this.allocate(columns * rows * 64)
      this.glyphPointer = this.allocate(columns * rows * 96)
      this.index = this.runtime.bridgeFunctions.bridge_create_glyph_index()
      if (!this.index)
        throw createGhosttyError('frame_builder', 'Unable to allocate the glyph index')
      this.ranges = this.allocate(rows * 16)
      this.missing = this.allocate(columns * rows * 4)
      this.mask = this.allocate(rows)
      this.entry = this.allocate(48)
      const values = [
        columns,
        rows,
        this.cellPointer,
        this.glyphPointer,
        this.index,
        this.ranges,
        rows,
        0,
        this.missing,
        columns * rows,
        0,
        0,
      ]
      for (const [offset, value] of values.entries()) this.setUint(offset * 4, value)
      this.setUint(100, 0)
    } catch (cause) {
      this.dispose()
      throw cause
    }
  }

  get cellData(): Float32Array {
    this.ensureActive()
    return new Float32Array(
      this.runtime.memory.bytes.buffer,
      this.cellPointer,
      this.columns * this.rows * 16,
    )
  }

  get glyphData(): Float32Array {
    this.ensureActive()
    return new Float32Array(
      this.runtime.memory.bytes.buffer,
      this.glyphPointer,
      this.columns * this.rows * 24,
    )
  }

  private physicalToLogicalRows?: number[]

  get blinkingRows(): number {
    this.ensureActive()
    return this.runtime.memory.view.getUint32(this.frame + 140, true)
  }

  get rowChanges(): number {
    this.ensureActive()
    return this.runtime.memory.view.getUint32(this.frame + 136, true)
  }

  get rowOffset(): number {
    this.ensureActive()
    return this.runtime.memory.view.getUint32(this.frame + 124, true)
  }

  get rowHeight(): number {
    this.ensureActive()
    return this.runtime.memory.view.getFloat32(this.frame + 52, true)
  }

  get stableRows(): boolean {
    this.ensureActive()
    return this.runtime.memory.view.getUint32(this.frame + 128, true) !== 0
  }

  get rowRebuilds(): number {
    this.ensureActive()
    return this.runtime.memory.view.getUint32(this.frame + 116, true)
  }

  get rowReuses(): number {
    this.ensureActive()
    return this.runtime.memory.view.getUint32(this.frame + 120, true)
  }

  get glyphCount(): number {
    this.ensureActive()
    return this.runtime.memory.view.getUint32(this.index + 8, true)
  }

  get glyphIndexRebuilds(): number {
    this.ensureActive()
    return this.runtime.memory.view.getUint32(this.frame + 100, true)
  }

  get missingGlyphs(): readonly number[] {
    this.ensureActive()
    const count = this.runtime.memory.view.getUint32(this.frame + 40, true)
    return Array.from(new Uint32Array(this.runtime.memory.bytes.buffer, this.missing, count))
  }

  private bidiRows?: (options: BidiProjectionOptions) => void
  private bidiPointer = 0

  setBidiProjection(rows: (options: BidiProjectionOptions) => void): void {
    this.ensureActive()
    this.bidiRows = rows
    if (!this.bidiPointer) this.bidiPointer = this.allocate(this.columns * this.rows * 12)
  }

  build(options: ZigFrameOptions): number {
    this.ensureActive()
    this.prepareSnapshot()
    const full = options.full
    this.setUint(132, options.stableRows ? 1 : 0)
    const { memory } = this.runtime
    memory.bytes.fill(0, this.mask, this.mask + this.rows)
    for (const row of options.overlayRows) {
      if (!Number.isInteger(row) || row < 0 || row >= this.rows) continue
      memory.bytes[this.mask + row] = 1
    }
    const view = memory.view
    view.setFloat32(this.frame + 48, options.cellWidth, true)
    view.setFloat32(this.frame + 52, options.cellHeight, true)
    view.setFloat32(this.frame + 56, options.theme.minimumContrast, true)
    view.setFloat64(this.frame + 104, options.theme.minimumContrast, true)
    const colors = [
      options.theme.foreground,
      options.theme.background,
      options.theme.cursor,
      options.theme.cursorText,
    ]
    for (const [index, color] of colors.entries()) this.setUint(60 + index * 4, packedColor(color))
    const ligatureCursor = options.ligatureCursor
    this.setUint(152, ligatureCursor?.x ?? 0)
    this.setUint(156, ligatureCursor?.y ?? 0)
    this.setUint(160, ligatureCursor ? 1 : 0)
    const cursor = options.cursor
    this.setUint(76, cursor?.x ?? 0)
    this.setUint(80, cursor?.y ?? 0)
    this.setUint(84, cursor?.visible ? 1 : 0)
    const styles = ['block', 'bar', 'underline', 'outline']
    this.setUint(88, cursor ? styles.indexOf(cursor.style) : 0)
    this.setUint(92, packedColor(options.theme.selectionForeground))
    this.setUint(96, packedColor(options.theme.selectionBackground))
    if (this.bidiRows) {
      this.bidiRows({
        full,
        overlayRows: options.overlayRows,
        target: () =>
          new Uint32Array(memory.bytes.buffer, this.bidiPointer, this.columns * this.rows * 3),
      })
      assertGhosttyResult(
        'bridge_build_bidi_frame',
        this.runtime.bridgeFunctions.bridge_build_bidi_frame(
          this.state,
          this.iterator,
          this.cells,
          this.frame,
          this.bidiPointer,
        ),
      )
    } else {
      assertGhosttyResult(
        'bridge_build_frame',
        this.runtime.bridgeFunctions.bridge_build_frame(
          this.state,
          this.iterator,
          this.cells,
          full ? 0 : this.mask,
          this.rows,
          full ? 0 : 1,
          this.frame,
        ),
      )
    }
    if (this.rowChanges !== 0) {
      const offset = this.rowOffset
      if (offset === 0) this.physicalToLogicalRows = undefined
      if (offset !== 0) {
        this.physicalToLogicalRows ??= Array.from({ length: this.rows }, () => 0)
        for (let row = 0; row < this.rows; row += 1)
          this.physicalToLogicalRows[row] = (row + this.rows - offset) % this.rows
      }
    }
    return this.runtime.memory.view.getUint32(this.frame + 44, true)
  }

  /** Retries a build that reported missing glyphs, rewriting only the cells that waited on them. */
  retryMissing(options: ZigFrameOptions): number {
    this.ensureActive()
    const patched = this.runtime.bridgeFunctions.bridge_patch_frame(this.frame)
    if (patched === 0) return this.build(options)
    if (patched === 2)
      throw createGhosttyError('frame_builder', 'The native frame could not finish missing glyphs')
    return this.runtime.memory.view.getUint32(this.frame + 44, true)
  }

  changedRanges(): readonly RowInstanceUpdate[] {
    this.ensureActive()
    const view = this.runtime.memory.view
    const count = view.getUint32(this.frame + 28, true)
    const result: RowInstanceUpdate[] = []
    for (let index = 0; index < count; index += 1) {
      const pointer = this.ranges + index * 16
      const byteOffset = view.getUint32(pointer, true)
      result.push({
        cell: { byteOffset, byteLength: view.getUint32(pointer + 4, true) },
        glyph: {
          byteOffset: view.getUint32(pointer + 8, true),
          byteLength: view.getUint32(pointer + 12, true),
        },
        row: this.physicalToLogicalRows
          ? this.physicalToLogicalRows[Math.floor(byteOffset / (this.columns * 64))]!
          : Math.floor(byteOffset / (this.columns * 64)),
      })
    }
    return result
  }

  glyphInput(key: number): GlyphRasterizationInput {
    this.ensureActive()
    const view = this.runtime.memory.view
    const pointer = view.getUint32(key, true)
    const length = view.getUint32(key + 4, true)
    let text = ''
    for (let index = 0; index < length; index += 1)
      text += String.fromCodePoint(view.getUint32(pointer + index * 4, true))
    const style = view.getUint32(key + 12, true)
    const foreground = unpackedColor(view.getUint32(key + 16, true))
    const background = unpackedColor(view.getUint32(key + 20, true))
    return {
      text,
      cellSpan: view.getUint32(key + 8, true),
      constraintWidth: view.getUint32(key + 32, true) as 1 | 2,
      italic: (style & 2) !== 0,
      weight: (style & 1) !== 0 ? 'bold' : 'normal',
      foreground: contrastAdjustedColor(foreground, background, view.getFloat64(key + 24, true)),
    }
  }

  registerGlyph(key: number, glyph: AtlasGlyph | undefined): void {
    this.ensureActive()
    const data = new Float32Array(this.runtime.memory.bytes.buffer, this.entry, 12)
    data.fill(0)
    if (glyph)
      data.set([
        glyph.offsetX,
        glyph.offsetY,
        glyph.width,
        glyph.height,
        glyph.x / glyph.atlasWidth,
        glyph.y / glyph.atlasHeight,
        (glyph.x + glyph.width) / glyph.atlasWidth,
        (glyph.y + glyph.height) / glyph.atlasHeight,
        glyph.layer,
        glyph.generation,
        glyph.kind === 'color' ? 1 : 0,
        1,
      ])
    if (!glyph) data[11] = 1
    this.runtime.bridgeFunctions.bridge_register_glyph(key, this.entry)
  }

  /** Joined runs need a full rebuild because cell reuse ignores neighboring cells. */
  setLigatures(finder: LigatureFinder | undefined): void {
    this.ensureActive()
    if (this.ligatureHandle) this.runtime.bridge.unregisterLigatureFinder(this.ligatureHandle)
    this.ligatureHandle = finder ? this.runtime.bridge.registerLigatureFinder(finder) : 0
    if (finder && !this.ligatureScratch) this.ligatureScratch = this.allocate(this.columns * 12)
    this.setUint(144, this.ligatureHandle)
    this.setUint(148, this.ligatureScratch)
  }

  clearGlyphs(): void {
    this.ensureActive()
    this.runtime.bridgeFunctions.bridge_clear_glyphs(this.index)
    this.deferredGlyphs = false
  }

  invalidateGlyphPage(page: AtlasPageIdentity): void {
    this.ensureActive()
    this.runtime.bridgeFunctions.bridge_invalidate_glyph_page(
      this.index,
      page.kind === 'color' ? 1 : 0,
      page.layer,
      page.generation,
    )
  }

  deferGlyph(key: number): void {
    this.ensureActive()
    const data = new Float32Array(this.runtime.memory.bytes.buffer, this.entry, 12)
    data.fill(0)
    data[11] = 2
    this.runtime.bridgeFunctions.bridge_register_glyph(key, this.entry)
    this.deferredGlyphs = true
  }

  retryDeferredGlyphs(): boolean {
    this.ensureActive()
    this.deferredGlyphs = false
    const changed = this.runtime.bridgeFunctions.bridge_retry_deferred_glyphs(this.index) !== 0
    // The rebuild that follows retries this frame, so it keeps the ranges already built.
    if (changed) this.setUint(44, 2)
    return changed
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    if (this.frame) {
      const cache = this.runtime.memory.view.getUint32(this.frame + 112, true)
      if (cache) this.runtime.bridgeFunctions.bridge_destroy_frame_cache(cache)
    }
    if (this.ligatureHandle) this.runtime.bridge.unregisterLigatureFinder(this.ligatureHandle)
    this.ligatureHandle = 0
    if (this.index) this.runtime.bridgeFunctions.bridge_destroy_glyph_index(this.index)
    this.index = 0
    for (const allocation of this.allocations)
      this.runtime.memory.free(allocation.pointer, allocation.length)
    this.allocations.length = 0
  }

  private ensureActive(): void {
    this.ensureOwnerActive()
    if (!this.disposed) return
    throw createGhosttyError('frame_builder', 'The frame builder has been disposed')
  }

  private allocate(length: number): number {
    const pointer = this.runtime.memory.allocate(length)
    this.allocations.push({ pointer, length })
    return pointer
  }

  private setUint(offset: number, value: number): void {
    this.runtime.memory.view.setUint32(this.frame + offset, value, true)
  }
}
