import type {
  AtlasGlyph,
  AtlasInsertResult,
  AtlasKind,
  AtlasPageUpload,
  AtlasPageIdentity,
  AtlasTextureLayout,
  GlyphBitmap,
} from './types.js'

export interface GlyphAtlasOptions {
  maxLayersPerKind?: number
  padding?: number
  pageHeight?: number
  pageWidth?: number
}

export interface GlyphAtlasMetrics {
  readonly cacheHits: number
  readonly cacheMisses: number
  readonly evictions: number
  readonly pages: number
}

interface MutableGlyphAtlasMetrics {
  cacheHits: number
  cacheMisses: number
  evictions: number
}

interface AtlasPosition {
  x: number
  y: number
}

interface DirtyRectangle {
  bottom: number
  left: number
  right: number
  top: number
}

type PagePins = Map<number, Set<string>>

interface AtlasFrame {
  readonly owner: object
  readonly pins: PagePins
  readonly pinnedPages: PagePins
}

const DEFAULT_ATLAS_PAGE_SIZE = 512
const DEFAULT_ATLAS_LAYERS_PER_KIND = 16
const defaultPadding = 1

function bitmapCacheKey(key: string, kind: AtlasKind): string {
  return kind + '\u0000' + key
}

function validatePositiveInteger(name: string, value: number): number {
  if (Number.isInteger(value) && value > 0) return value
  throw new RangeError(name + ' must be a positive integer')
}

function validateBitmap(bitmap: GlyphBitmap): void {
  validatePositiveInteger('glyph width', bitmap.width)
  validatePositiveInteger('glyph height', bitmap.height)
  const expected = bitmap.width * bitmap.height * bytesPerPixel(bitmap.kind)
  if (bitmap.pixels.length === expected) return
  throw new RangeError('glyph pixels must contain exactly ' + expected + ' bytes')
}

function bytesPerPixel(kind: AtlasKind): number {
  return kind === 'grayscale' ? 1 : 4
}

class AtlasPage {
  readonly entries = new Map<string, AtlasGlyph>()
  readonly positions = new Map<number, string>()
  generation = 1
  lastUsed = 0
  readonly pixels: Uint8Array
  readonly rows = new Set<number>()
  private dirty?: DirtyRectangle
  private stale = false
  private shelfHeight = 0
  private shelfX: number
  private shelfY: number

  constructor(
    readonly id: number,
    readonly kind: AtlasKind,
    readonly layer: number,
    readonly width: number,
    readonly height: number,
    private readonly padding: number,
  ) {
    this.pixels = new Uint8Array(width * height * bytesPerPixel(kind))
    this.shelfX = padding
    this.shelfY = padding
  }

  consumeUpload(): AtlasPageUpload | undefined {
    const dirty = this.dirty
    if (!dirty) return undefined
    this.dirty = undefined
    const pixelBytes = bytesPerPixel(this.kind)
    return {
      bytesPerRow: this.width * pixelBytes,
      dataOffset: (dirty.top * this.width + dirty.left) * pixelBytes,
      extent: {
        height: dirty.bottom - dirty.top,
        width: dirty.right - dirty.left,
      },
      kind: this.kind,
      layer: this.layer,
      origin: { x: dirty.left, y: dirty.top },
      pixels: this.pixels,
    }
  }

  insert(cacheKey: string, key: string, bitmap: GlyphBitmap): AtlasGlyph | undefined {
    const position = this.allocate(bitmap.width, bitmap.height)
    if (!position) return undefined
    const glyph: AtlasGlyph = {
      atlasHeight: this.height,
      atlasWidth: this.width,
      generation: this.generation,
      height: bitmap.height,
      key,
      kind: this.kind,
      layer: this.layer,
      offsetX: bitmap.offsetX,
      offsetY: bitmap.offsetY,
      width: bitmap.width,
      x: position.x,
      y: position.y,
    }
    if (this.stale) this.clearPadded(position, bitmap.width, bitmap.height)
    this.blit(position, bitmap)
    this.entries.set(cacheKey, glyph)
    this.positions.set(glyph.y * this.width + glyph.x, cacheKey)
    this.markDirty(position.x, position.y, bitmap.width, bitmap.height)
    return glyph
  }

  markFullDirty(): void {
    this.dirty = { bottom: this.height, left: 0, right: this.width, top: 0 }
  }

  // Unreferenced texels may keep old pixels; each later insert clears and uploads its padded box.
  reset(): void {
    this.generation += 1
    this.entries.clear()
    this.positions.clear()
    this.rows.clear()
    this.shelfHeight = 0
    this.shelfX = this.padding
    this.shelfY = this.padding
    this.stale = true
    // Pending bounds belong to the old generation; each new glyph marks its own padded box.
    this.dirty = undefined
  }

  private clearPadded(position: AtlasPosition, width: number, height: number): void {
    const pixelBytes = bytesPerPixel(this.kind)
    const left = Math.max(0, position.x - this.padding)
    const top = Math.max(0, position.y - this.padding)
    const right = Math.min(this.width, position.x + width + this.padding)
    const bottom = Math.min(this.height, position.y + height + this.padding)
    for (let row = top; row < bottom; row += 1) {
      const start = (row * this.width + left) * pixelBytes
      this.pixels.fill(0, start, start + (right - left) * pixelBytes)
    }
    this.markDirty(left, top, right - left, bottom - top)
  }

  private allocate(width: number, height: number): AtlasPosition | undefined {
    if (width + this.padding * 2 > this.width) return undefined
    if (height + this.padding * 2 > this.height) return undefined
    let x = this.shelfX
    let y = this.shelfY
    let shelfHeight = this.shelfHeight
    if (x + width + this.padding > this.width) {
      x = this.padding
      y += shelfHeight + this.padding
      shelfHeight = 0
    }
    if (y + height + this.padding > this.height) return undefined
    this.shelfX = x + width + this.padding
    this.shelfY = y
    this.shelfHeight = Math.max(shelfHeight, height)
    return { x, y }
  }

  private blit(position: AtlasPosition, bitmap: GlyphBitmap): void {
    const pixelBytes = bytesPerPixel(bitmap.kind)
    const sourceStride = bitmap.width * pixelBytes
    for (let row = 0; row < bitmap.height; row += 1) {
      const sourceStart = row * sourceStride
      const targetStart = ((position.y + row) * this.width + position.x) * pixelBytes
      this.pixels.set(bitmap.pixels.subarray(sourceStart, sourceStart + sourceStride), targetStart)
    }
  }

  private markDirty(x: number, y: number, width: number, height: number): void {
    const next = { bottom: y + height, left: x, right: x + width, top: y }
    const dirty = this.dirty
    if (!dirty) {
      this.dirty = next
      return
    }
    // One bounded union per layer avoids upload-list growth between frames.
    dirty.bottom = Math.max(dirty.bottom, next.bottom)
    dirty.left = Math.min(dirty.left, next.left)
    dirty.right = Math.max(dirty.right, next.right)
    dirty.top = Math.min(dirty.top, next.top)
  }
}

export class GlyphAtlas {
  private readonly cache = new Map<string, { glyph: AtlasGlyph; page: AtlasPage }>()
  private cacheHitCountValue = 0
  private cacheMissCountValue = 0
  private evictionCountValue = 0
  private maxLayersPerKindValue: number
  private readonly padding: number
  readonly pageHeight: number
  private readonly pages: AtlasPage[] = []
  private readonly pagesByKind: Record<AtlasKind, AtlasPage[]> = { grayscale: [], color: [] }
  readonly pageWidth: number
  private readonly rowReferences = new Map<number, Map<number, number>>()
  private tick = 0
  private readonly ownerMetrics = new Map<object, MutableGlyphAtlasMetrics>()
  private readonly ownerPages = new Map<object, Set<number>>()
  private readonly ownerPins = new Map<object, PagePins>()
  private readonly deferredOwnerPins = new Map<object, (atlas: GlyphAtlas) => void>()
  private readonly evictedPages = new Map<object, Map<number, AtlasPageIdentity>>([
    [this, new Map()],
  ])
  private frame?: AtlasFrame

  constructor(options: GlyphAtlasOptions = {}) {
    this.pageWidth = validatePositiveInteger(
      'pageWidth',
      options.pageWidth ?? DEFAULT_ATLAS_PAGE_SIZE,
    )
    this.pageHeight = validatePositiveInteger(
      'pageHeight',
      options.pageHeight ?? DEFAULT_ATLAS_PAGE_SIZE,
    )
    this.maxLayersPerKindValue = validatePositiveInteger(
      'maxLayersPerKind',
      options.maxLayersPerKind ?? DEFAULT_ATLAS_LAYERS_PER_KIND,
    )
    this.padding = options.padding ?? defaultPadding
    if (Number.isInteger(this.padding) && this.padding >= 0) return
    throw new RangeError('padding must be a non-negative integer')
  }

  private ensureOwner(owner: object): void {
    if (!this.ownerMetrics.has(owner))
      this.ownerMetrics.set(owner, { cacheHits: 0, cacheMisses: 0, evictions: 0 })
    if (!this.ownerPages.has(owner)) this.ownerPages.set(owner, new Set())
  }

  private currentOwner(): object {
    return this.frame?.owner ?? this
  }

  get cacheHitCount(): number {
    return this.cacheHitCountValue
  }

  get cacheMissCount(): number {
    return this.cacheMissCountValue
  }

  get evictionCount(): number {
    return this.evictionCountValue
  }

  get pageCount(): number {
    return this.pages.length
  }

  get maxLayersPerKind(): number {
    return this.maxLayersPerKindValue
  }

  metrics(owner: object = this): GlyphAtlasMetrics {
    this.flushOwnerPins(owner)
    this.ensureOwner(owner)
    const counts = this.ownerMetrics.get(owner)!
    return {
      cacheHits: counts.cacheHits,
      cacheMisses: counts.cacheMisses,
      evictions: counts.evictions,
      pages: this.ownerPages.get(owner)!.size,
    }
  }

  get textureLayout(): AtlasTextureLayout {
    return {
      layerCount: this.maxLayersPerKind,
      pageHeight: this.pageHeight,
      pageWidth: this.pageWidth,
    }
  }

  attachOwner(owner: object): void {
    this.ensureOwner(owner)
    this.evictedPages.set(owner, new Map())
  }

  detachOwner(owner: object): void {
    this.evictedPages.delete(owner)
    this.deferredOwnerPins.delete(owner)
    this.ownerPins.delete(owner)
    this.ownerMetrics.delete(owner)
    this.ownerPages.delete(owner)
  }

  hasEvictions(owner: object): boolean {
    return (this.evictedPages.get(owner)?.size ?? 0) > 0
  }

  growCapacity(layers: number): void {
    this.maxLayersPerKindValue = Math.max(
      this.maxLayersPerKind,
      validatePositiveInteger('maxLayersPerKind', layers),
    )
  }

  beginFrame(owner: object = this, collectPeerPins = true): void {
    this.deferredOwnerPins.delete(owner)
    if (collectPeerPins) this.flushDeferredPeers(owner)
    const frame = this.startFrame(owner)
    if (!collectPeerPins) return
    for (const [other, pins] of this.ownerPins) {
      if (other === owner) continue
      for (const [page, keys] of pins) {
        const pinned = this.keysOnPage(frame.pinnedPages, page)
        for (const key of keys) pinned.add(key)
      }
    }
  }

  deferOwnerPins(owner: object, refresh: (atlas: GlyphAtlas) => void): void {
    this.deferredOwnerPins.set(owner, refresh)
  }

  private flushDeferredPeers(excludeOwner: object): void {
    if (this.deferredOwnerPins.size === 0) return
    for (const peer of Array.from(this.deferredOwnerPins.keys())) {
      if (peer === excludeOwner) continue
      this.flushOwnerPins(peer)
      const pins = this.ownerPins.get(peer)
      if (!this.frame || !pins) continue
      for (const [page, keys] of pins) {
        const pinned = this.keysOnPage(this.frame.pinnedPages, page)
        for (const key of keys) pinned.add(key)
      }
    }
  }

  private flushOwnerPins(owner: object): void {
    const refresh = this.deferredOwnerPins.get(owner)
    if (!refresh) return
    this.deferredOwnerPins.delete(owner)
    const active = this.frame
    this.startFrame(owner)
    try {
      refresh(this)
    } finally {
      this.endFrame()
      this.frame = active
    }
  }

  private startFrame(owner: object): AtlasFrame {
    this.ensureOwner(owner)
    this.ownerPages.get(owner)!.clear()
    const frame: AtlasFrame = { owner, pins: new Map(), pinnedPages: new Map() }
    this.frame = frame
    return frame
  }

  endFrame(): void {
    const frame = this.frame
    if (frame && frame.owner !== this) this.ownerPins.set(frame.owner, frame.pins)
    this.frame = undefined
  }

  get hasReclaimableSpace(): boolean {
    const layers = new Map<AtlasKind, number>()
    for (const page of this.pages) layers.set(page.kind, (layers.get(page.kind) ?? 0) + 1)
    for (const count of layers.values()) {
      if (count < this.maxLayersPerKind) return true
    }
    this.flushDeferredPeers(this.currentOwner())
    return this.pages.some(
      (page) =>
        !this.pinnedByOtherOwner(page.id) &&
        (this.frame?.pinnedPages.get(page.id)?.size ?? 0) < page.entries.size,
    )
  }

  consumeEvictedPages(owner: object = this): readonly AtlasPageIdentity[] {
    const evicted = this.evictedPages.get(owner)
    if (!evicted || evicted.size === 0) return []
    const pages = Array.from(evicted.values())
    evicted.clear()
    return pages
  }

  beginRow(row: number): void {
    const references = this.rowReferences.get(row)
    if (!references) return
    for (const pageId of references.keys()) this.pageById(pageId)?.rows.delete(row)
    this.rowReferences.delete(row)
  }

  consumeUploads(): readonly AtlasPageUpload[] {
    const uploads: AtlasPageUpload[] = []
    for (const page of this.pages) {
      const upload = page.consumeUpload()
      if (upload) uploads.push(upload)
    }
    return uploads
  }

  getOrInsert(key: string, bitmap: GlyphBitmap, row: number): AtlasInsertResult {
    const result = this.tryGetOrInsert(key, bitmap, row)
    if (result) return result
    throw new RangeError('all atlas layers are pinned by visible glyphs')
  }

  tryGetOrInsert(key: string, bitmap: GlyphBitmap, row: number): AtlasInsertResult | undefined {
    validateBitmap(bitmap)
    if (
      bitmap.width + this.padding * 2 > this.pageWidth ||
      bitmap.height + this.padding * 2 > this.pageHeight
    )
      throw new RangeError(
        'glyph ' + bitmap.width + '×' + bitmap.height + ' does not fit an empty atlas layer',
      )
    const cacheKey = bitmapCacheKey(key, bitmap.kind)
    const cached = this.cache.get(cacheKey)
    if (cached) {
      this.cacheHitCountValue += 1
      this.ensureOwner(this.currentOwner())
      this.ownerMetrics.get(this.currentOwner())!.cacheHits += 1
      this.touch(cached.page, row, cacheKey)
      return { glyph: cached.glyph, invalidatedRows: [] }
    }
    this.cacheMissCountValue += 1
    this.ensureOwner(this.currentOwner())
    this.ownerMetrics.get(this.currentOwner())!.cacheMisses += 1
    const allocation = this.allocatePage(cacheKey, key, bitmap)
    if (!allocation) return undefined
    this.cache.set(cacheKey, {
      glyph: allocation.glyph,
      page: allocation.page,
    })
    this.touch(allocation.page, row, cacheKey)
    return {
      glyph: allocation.glyph,
      invalidatedRows: allocation.invalidatedRows,
    }
  }

  touchGlyph(
    glyph: Pick<AtlasGlyph, 'generation' | 'kind' | 'layer' | 'x' | 'y'>,
    row: number,
  ): boolean {
    const page = this.pagesByKind[glyph.kind][glyph.layer]
    if (!page || page.generation !== glyph.generation) return false
    const key = page.positions.get(Math.round(glyph.y) * page.width + Math.round(glyph.x))
    if (key === undefined) return false
    this.touch(page, row, key)
    return true
  }

  invalidateAll(): readonly number[] {
    const rows = Array.from(this.rowReferences.keys())
    rows.sort((left, right) => left - right)
    this.cache.clear()
    this.rowReferences.clear()
    for (const page of this.pages) page.reset()
    for (const page of this.pages) this.recordEviction(page)
    for (const pages of this.ownerPages.values()) pages.clear()
    return rows
  }

  markAllForUpload(): void {
    for (const page of this.pages) page.markFullDirty()
  }

  rowsWithStaleReferences(): readonly number[] {
    const stale: number[] = []
    for (const [row, references] of this.rowReferences) {
      if (!this.referencesAreCurrent(references)) stale.push(row)
    }
    stale.sort((left, right) => left - right)
    return stale
  }

  private allocatePage(
    cacheKey: string,
    key: string,
    bitmap: GlyphBitmap,
  ): { glyph: AtlasGlyph; invalidatedRows: readonly number[]; page: AtlasPage } | undefined {
    const pages = this.pagesByKind[bitmap.kind]
    for (const page of pages) {
      const glyph = page.insert(cacheKey, key, bitmap)
      if (glyph) return { glyph, invalidatedRows: [], page }
    }
    if (pages.length < this.maxLayersPerKind) {
      return this.insertIntoNewPage(cacheKey, key, bitmap, pages.length)
    }
    this.flushDeferredPeers(this.currentOwner())
    const evictable = pages.filter(
      (page) => !this.frame?.pinnedPages.has(page.id) && !this.pinnedByOtherOwner(page.id),
    )
    if (evictable.length > 0) return this.insertIntoRecycledPage(cacheKey, key, bitmap, evictable)
    for (const page of pages) {
      const compacted = this.compactPage(page, cacheKey, key, bitmap)
      if (compacted) return compacted
    }
    return undefined
  }

  private createPage(kind: AtlasKind, layer: number): AtlasPage {
    const page = new AtlasPage(
      this.pages.length + 1,
      kind,
      layer,
      this.pageWidth,
      this.pageHeight,
      this.padding,
    )
    this.pages.push(page)
    this.pagesByKind[kind].push(page)
    return page
  }

  private insertIntoNewPage(
    cacheKey: string,
    key: string,
    bitmap: GlyphBitmap,
    layer: number,
  ): {
    glyph: AtlasGlyph
    invalidatedRows: readonly number[]
    page: AtlasPage
  } {
    const page = this.createPage(bitmap.kind, layer)
    const glyph = page.insert(cacheKey, key, bitmap)
    if (glyph) return { glyph, invalidatedRows: [], page }
    throw new RangeError(
      'glyph ' + bitmap.width + '×' + bitmap.height + ' does not fit an empty atlas layer',
    )
  }

  private insertIntoRecycledPage(
    cacheKey: string,
    key: string,
    bitmap: GlyphBitmap,
    pages: readonly AtlasPage[],
  ): {
    glyph: AtlasGlyph
    invalidatedRows: readonly number[]
    page: AtlasPage
  } {
    const page = pages.reduce((oldest, candidate) =>
      candidate.lastUsed < oldest.lastUsed ? candidate : oldest,
    )
    const invalidatedRows = this.recyclePage(page)
    const glyph = page.insert(cacheKey, key, bitmap)
    if (glyph) return { glyph, invalidatedRows, page }
    throw new RangeError(
      'glyph ' + bitmap.width + '×' + bitmap.height + ' does not fit an empty atlas layer',
    )
  }

  private pageById(id: number): AtlasPage | undefined {
    return this.pages[id - 1]
  }

  private recyclePage(page: AtlasPage): readonly number[] {
    const rows = Array.from(page.rows)
    rows.sort((left, right) => left - right)
    for (const cacheKey of page.entries.keys()) this.cache.delete(cacheKey)
    for (const row of rows) this.removePageReference(row, page.id)
    page.reset()
    this.recordEviction(page)
    this.evictionCountValue += 1
    this.ensureOwner(this.currentOwner())
    this.ownerMetrics.get(this.currentOwner())!.evictions += 1
    return rows
  }

  private referencesAreCurrent(references: ReadonlyMap<number, number>): boolean {
    for (const [pageId, generation] of references) {
      if (this.pageById(pageId)?.generation !== generation) return false
    }
    return true
  }

  private removePageReference(row: number, pageId: number): void {
    const references = this.rowReferences.get(row)
    if (!references) return
    references.delete(pageId)
    if (references.size > 0) return
    this.rowReferences.delete(row)
  }

  private touch(page: AtlasPage, row: number, cacheKey: string): void {
    const owner = this.currentOwner()
    this.ensureOwner(owner)
    this.ownerPages.get(owner)!.add(page.id)
    const frame = this.frame
    if (frame) {
      this.keysOnPage(frame.pinnedPages, page.id).add(cacheKey)
      this.keysOnPage(frame.pins, page.id).add(cacheKey)
    }
    this.tick += 1
    page.lastUsed = this.tick
    page.rows.add(row)
    const references = this.rowReferences.get(row) ?? new Map<number, number>()
    references.set(page.id, page.generation)
    this.rowReferences.set(row, references)
  }

  private recordEviction(page: AtlasPage): void {
    const identity = {
      kind: page.kind,
      layer: page.layer,
      generation: page.generation,
    }
    for (const evicted of this.evictedPages.values()) evicted.set(page.id, identity)
    for (const [owner, pins] of this.ownerPins) {
      pins.delete(page.id)
      this.ownerPages.get(owner)?.delete(page.id)
    }
    this.ownerPages.get(this.currentOwner())?.delete(page.id)
  }

  private pinnedByOtherOwner(page: number): boolean {
    const active = this.currentOwner()
    for (const [owner, pins] of this.ownerPins) {
      if (owner !== active && pins.has(page)) return true
    }
    return false
  }

  private keysOnPage(target: PagePins, page: number): Set<string> {
    const pinned = target.get(page)
    if (pinned) return pinned
    const keys = new Set<string>()
    target.set(page, keys)
    return keys
  }

  private compactPage(
    page: AtlasPage,
    cacheKey: string,
    key: string,
    bitmap: GlyphBitmap,
  ): { glyph: AtlasGlyph; invalidatedRows: readonly number[]; page: AtlasPage } | undefined {
    const pinned = this.frame?.pinnedPages.get(page.id)
    if (!pinned || pinned.size === page.entries.size) return undefined
    // Moving another owner's visible glyphs would corrupt its pending or presented frame.
    if (this.pinnedByOtherOwner(page.id)) return undefined
    const next = new AtlasPage(
      page.id,
      page.kind,
      page.layer,
      page.width,
      page.height,
      this.padding,
    )
    next.generation = page.generation + 1
    for (const [entryKey, glyph] of page.entries) {
      if (!pinned.has(entryKey)) continue
      if (!next.insert(entryKey, glyph.key, this.readBitmap(page, glyph))) return undefined
    }
    const glyph = next.insert(cacheKey, key, bitmap)
    if (!glyph) return undefined
    const invalidatedRows = this.recyclePage(page)
    next.markFullDirty()
    this.pages[page.id - 1] = next
    this.pagesByKind[page.kind][page.layer] = next
    for (const [entryKey, entryGlyph] of next.entries)
      this.cache.set(entryKey, { glyph: entryGlyph, page: next })
    return { glyph, invalidatedRows, page: next }
  }

  private readBitmap(page: AtlasPage, glyph: AtlasGlyph): GlyphBitmap {
    const channels = bytesPerPixel(page.kind)
    const stride = glyph.width * channels
    const pixels = new Uint8Array(stride * glyph.height)
    for (let row = 0; row < glyph.height; row += 1) {
      const offset = ((glyph.y + row) * page.width + glyph.x) * channels
      pixels.set(page.pixels.subarray(offset, offset + stride), row * stride)
    }
    return { ...glyph, pixels }
  }
}
