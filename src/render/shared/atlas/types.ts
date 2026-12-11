import type { RgbColor } from '../../../core/types.js'

export type AtlasKind = 'color' | 'grayscale'

export interface GlyphBitmap {
  height: number
  kind: AtlasKind
  offsetX: number
  offsetY: number
  pixels: Uint8Array
  width: number
}

export interface AtlasGlyph {
  atlasHeight: number
  atlasWidth: number
  generation: number
  height: number
  key: string
  kind: AtlasKind
  layer: number
  offsetX: number
  offsetY: number
  width: number
  x: number
  y: number
}

export interface AtlasInsertResult {
  glyph: AtlasGlyph
  invalidatedRows: readonly number[]
}

export type AtlasPageIdentity = Pick<AtlasGlyph, 'generation' | 'kind' | 'layer'>

export interface AtlasPageUpload {
  bytesPerRow: number
  dataOffset: number
  extent: { height: number; width: number }
  kind: AtlasKind
  layer: number
  origin: { x: number; y: number }
  pixels: Uint8Array
}

export interface AtlasTextureLayout {
  layerCount: number
  pageHeight: number
  pageWidth: number
}

export interface GlyphRasterizer {
  rasterize(input: GlyphRasterizationInput): GlyphBitmap | undefined
}

/** Glyph weights the atlas rasterizes. */
export const GlyphWeight = { normal: 'normal', bold: 'bold' } as const
export type GlyphWeight = (typeof GlyphWeight)[keyof typeof GlyphWeight]

/** Bytes in one RGBA8 pixel. */
export const RGBA_BYTES_PER_PIXEL = 4

export interface GlyphRasterizationInput {
  cellSpan: number
  constraintWidth?: 1 | 2
  foreground: RgbColor
  italic: boolean
  text: string
  weight: GlyphWeight
}
