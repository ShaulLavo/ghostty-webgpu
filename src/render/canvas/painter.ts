import { contrastAdjustedColor } from '../shared/contrast.js'
import type { PaintTarget } from './paint-target.js'
import type { RenderCell, RenderRow } from '../../core/types.js'
import { emptyRenderCell } from '../../core/packed-cells.js'
import type { TerminalFittedFont } from '../../term/types.js'
import type { CanonicalRendererTheme, CursorState } from '../shared/instances/types.js'
import { CanvasColorCache, resolveCanvasCellColors, type CanvasCellColors } from './colors.js'
import type { LigatureFinder } from '../shared/ligatures/finder.js'
import { ligatureRuns } from '../shared/ligatures/runs.js'
import { TerminalCursorStyle } from '../../core/types.js'
import { FontFaceStatus } from '../shared/font-face-status.js'
import { GlyphWeight } from '../shared/atlas/types.js'

// Module-level bindings keep the per-cell cursor checks plain string comparisons.
const { block: CURSOR_BLOCK, bar: CURSOR_BAR, underline: CURSOR_UNDERLINE } = TerminalCursorStyle

export type Canvas2dContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D

function fontString(font: TerminalFittedFont, bold: boolean, italic: boolean): string {
  const prefix = italic ? 'italic ' : ''
  const weight = bold ? font.settings.boldWeight : font.settings.weight
  return `${prefix}${weight} ${font.settings.size * font.pixelRatio}px ${font.settings.family}`
}

function cellSpan(cells: readonly RenderCell[], index: number): number {
  let span = 1
  while (cells[index + span]?.continuation) span += 1
  return span
}

function cursorForCell(
  cursor: CursorState | undefined,
  cell: RenderCell,
  row: number,
): CursorState | undefined {
  if (!cursor?.visible) return undefined
  if (cursor.x !== cell.x || cursor.y !== row) return undefined
  return cursor
}

interface PlainRowImage {
  readonly text: string
  readonly cursor: string
}

interface GlyphMetrics {
  readonly key: string
  readonly overhangLeft: number
  readonly overhangRight: number
  blankSpaces: number
  measuredSpaces: number
}

const nonPrintableAscii = /[^\x20-\x7e]/
const maxSharedGlyphMetrics = 32
const sharedGlyphMetricsByDocument = new WeakMap<Document, Map<string, GlyphMetrics>>()
const fontFaceIds = new WeakMap<FontFace, number>()
let nextFontFaceId = 1

function shareableMeasureDocument(context: PaintTarget): Document | undefined {
  if (Object.prototype.hasOwnProperty.call(context, 'measureText')) return undefined
  if (context.measureDocument) return context.measureDocument
  if (
    typeof CanvasRenderingContext2D === 'undefined' ||
    !(context instanceof CanvasRenderingContext2D)
  ) {
    return undefined
  }
  return context.canvas.isConnected ? context.canvas.ownerDocument : undefined
}

function fontSetSignature(ownerDocument: Document): string {
  const fonts = ownerDocument.fonts
  if (!fonts) return ''
  let signature = `${fonts.size}:`
  for (const face of fonts) {
    if (face.status !== FontFaceStatus.loaded) continue
    let id = fontFaceIds.get(face)
    if (id === undefined) {
      id = nextFontFaceId++
      fontFaceIds.set(face, id)
    }
    signature += `${id},`
  }
  return signature
}

function cacheSharedGlyphMetrics(
  ownerDocument: Document,
  key: string,
  metrics: GlyphMetrics,
): void {
  let cache = sharedGlyphMetricsByDocument.get(ownerDocument)
  if (!cache) {
    cache = new Map()
    sharedGlyphMetricsByDocument.set(ownerDocument, cache)
  }
  if (cache.size >= maxSharedGlyphMetrics) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
  cache.set(key, metrics)
}

function plainCellText(cells: readonly RenderCell[]): string | undefined {
  let text = ''
  for (let index = 0; index < cells.length; index += 1) {
    const cell = cells[index]!
    if (
      cell.x !== index ||
      cell.continuation ||
      cell.selected ||
      cell.background ||
      cell.foreground
    )
      return undefined
    const style = cell.style
    if (
      style &&
      (style.blink ||
        style.bold ||
        style.italic ||
        style.faint ||
        style.invisible ||
        style.inverse ||
        style.overline ||
        style.strikethrough ||
        style.underline > 0)
    )
      return undefined
    if (cell.text.length > 1) return undefined
    const code = cell.text.charCodeAt(0)
    if (cell.text && (code < 32 || code > 126)) return undefined
    text += cell.text || '\u0000'
  }
  return text
}

function hasNoInk(metrics: TextMetrics): boolean {
  return (
    metrics.actualBoundingBoxAscent + metrics.actualBoundingBoxDescent === 0 ||
    metrics.actualBoundingBoxLeft + metrics.actualBoundingBoxRight === 0
  )
}

export class CanvasRowPainter {
  private backgroundColor?: string
  private backgroundStart = 0
  private backgroundEnd = 0
  private readonly cellColors: CanvasCellColors[] = []
  private readonly cells: RenderCell[] = []
  private colors: CanvasColorCache
  private textVisible = true
  private currentAlpha = 1
  private currentFill?: string
  private currentFont?: string
  private fonts: readonly string[] = []
  private readonly plainRows = new Map<number, PlainRowImage>()
  private glyphMetrics?: GlyphMetrics

  constructor(
    private readonly context: PaintTarget,
    private font: TerminalFittedFont,
    private theme: CanonicalRendererTheme,
    private readonly ligatures?: LigatureFinder,
    private readonly pixelDecorations = false,
  ) {
    this.colors = new CanvasColorCache(theme.minimumContrast)
  }

  resetContext(font: TerminalFittedFont, fontResourcesChanged = false): void {
    this.font = font
    this.fonts = [
      fontString(font, false, false),
      fontString(font, true, false),
      fontString(font, false, true),
      fontString(font, true, true),
    ]
    // WebKit keeps a resolved face when the same font string is assigned after a font load.
    if (fontResourcesChanged) this.context.font = '10px sans-serif'
    this.context.font = this.fonts[0]!
    this.context.textAlign = 'center'
    this.context.textBaseline = 'alphabetic'
    this.invalidate()
    const measureDocument = shareableMeasureDocument(this.context)
    if (fontResourcesChanged) {
      this.glyphMetrics = undefined
      if (measureDocument) sharedGlyphMetricsByDocument.delete(measureDocument)
    }
    if (!this.context.measureText) return
    const key = `${this.fonts[0]}\0${this.fonts[1]}\0${font.deviceCellWidth}\0${font.charLeft}\0${font.deviceCharWidth}`
    if (key === this.glyphMetrics?.key) return
    const sharedKey = measureDocument ? `${key}\0${fontSetSignature(measureDocument)}` : undefined
    if (measureDocument && sharedKey !== undefined) {
      const cached = sharedGlyphMetricsByDocument.get(measureDocument)?.get(sharedKey)
      if (cached) {
        this.glyphMetrics = cached
        return
      }
    }
    const center = font.charLeft + font.deviceCharWidth / 2
    let overhangLeft = 0
    let overhangRight = 0
    let blankSpaces = 0
    for (let code = 32; code <= 126; code += 1) {
      const ink = this.context.measureText(String.fromCharCode(code))
      if (code === 32 && hasNoInk(ink)) blankSpaces = 1
      overhangLeft = Math.max(overhangLeft, Math.ceil(ink.actualBoundingBoxLeft - center))
      overhangRight = Math.max(
        overhangRight,
        Math.ceil(center + ink.actualBoundingBoxRight - font.deviceCellWidth),
      )
    }
    this.glyphMetrics = { key, overhangLeft, overhangRight, blankSpaces, measuredSpaces: 1 }
    if (measureDocument && sharedKey !== undefined) {
      cacheSharedGlyphMetrics(measureDocument, sharedKey, this.glyphMetrics)
    }
  }

  plainRowText(row: RenderRow): string | undefined {
    if (!row.packed) return plainCellText(row.cells)
    // Packed default text represents empty cells as spaces. Require a blank space glyph.
    if (((this.glyphMetrics?.blankSpaces ?? 0) & 1) === 0) return undefined
    const packed = row.packed
    const text = packed.defaultRunText(true)
    return text?.length === packed.length && !nonPrintableAscii.test(text) ? text : undefined
  }

  invalidate(): void {
    this.cells.length = 0
    this.cellColors.length = 0
    this.backgroundColor = undefined
    this.plainRows.clear()
  }

  setTheme(theme: CanonicalRendererTheme): void {
    this.theme = theme
    this.colors = new CanvasColorCache(theme.minimumContrast)
    this.invalidate()
  }

  paint(
    row: RenderRow,
    cursor: CursorState | undefined,
    width: number,
    allowCellDamage = true,
    capturedPlainText?: string | null,
    clearRow = true,
    textVisible = true,
    joinCursor?: CursorState,
  ): void {
    this.textVisible = textVisible
    // A changed cell can join or split its neighbors' runs.
    if (this.ligatures) allowCellDamage = false
    const damage = allowCellDamage
      ? this.plainDamage(row, cursor, width, capturedPlainText)
      : undefined
    const text =
      this.ligatures || this.context.glyph ? undefined : (damage?.text ?? capturedPlainText)
    const plain = typeof text === 'string'
    if (!allowCellDamage) this.plainRows.delete(row.y)
    if (damage && damage.width === 0) return
    const x = damage?.x ?? 0
    const paintWidth = damage?.width ?? width
    if (damage && !plain) {
      const packed = row.packed
      const cells = packed
        ? Array.from({ length: damage.end - damage.first }, (_, index) =>
            packed.read(damage.first + index, emptyRenderCell()),
          )
        : row.cells.slice(damage.first, damage.end)
      // Spreading the source row would invoke its complete-cell getter.
      row = { y: row.y, dirty: row.dirty, cells }
    }
    if (!plain && row.packed) {
      const cells = row.packed.readInto(this.cells)
      row = { y: row.y, dirty: row.dirty, cells, logicalColumns: row.logicalColumns }
    }
    const y = row.y * this.font.deviceCellHeight
    this.currentFill = undefined
    this.currentFont = this.fonts[0]
    this.currentAlpha = 1
    this.context.save()
    try {
      this.context.beginPath()
      this.context.rect(x, y, paintWidth, this.font.deviceCellHeight)
      this.context.clip()
      if (clearRow) this.context.clearRect(x, y, paintWidth, this.font.deviceCellHeight)
      if (plain) {
        this.paintPlain(text, cursor, row.y, damage?.first ?? 0, damage?.end ?? text.length)
        return
      }
      this.paintBackgrounds(row, cursor, y)
      if (this.ligatures) {
        this.paintJoinedGlyphs(row, joinCursor, this.ligatures)
        return
      }
      for (let index = 0; index < row.cells.length;) index += this.paintGlyph(row, index)
    } catch (cause) {
      this.invalidate()
      throw cause
    } finally {
      this.context.restore()
    }
  }

  private plainDamage(
    row: RenderRow,
    cursor: CursorState | undefined,
    width: number,
    capturedPlainText?: string | null,
  ): { x: number; width: number; first: number; end: number; text: string } | undefined {
    const metrics = this.glyphMetrics
    if (!metrics || !Number.isInteger(this.font.deviceCellWidth)) return undefined
    // null records a rejected capture; undefined leaves direct painter callers unchecked.
    const text = capturedPlainText === undefined ? this.plainRowText(row) : capturedPlainText
    if (text === undefined || text === null) {
      this.plainRows.delete(row.y)
      return undefined
    }
    const cellWidth = this.font.deviceCellWidth
    const currentCursor = cursor?.visible && cursor.y === row.y ? `${cursor.x}:${cursor.style}` : ''
    const previous = this.plainRows.get(row.y)
    this.plainRows.set(row.y, { text, cursor: currentCursor })
    if (!previous || previous.text.length !== text.length) return undefined
    let first = 0
    let end = text.length
    while (first < end && previous.text[first] === text[first]) first += 1
    while (end > first && previous.text[end - 1] === text[end - 1]) end -= 1
    if (first === end) end = 0
    if (previous.cursor !== currentCursor) {
      for (const value of [previous.cursor, currentCursor]) {
        if (!value) continue
        const column = Number(value.split(':')[0])
        first = Math.min(first, column)
        end = Math.max(end, column + 1)
      }
    }
    if (end <= first) return { x: 0, width: 0, first: 0, end: 0, text }
    const left = Math.max(0, first * cellWidth - metrics.overhangLeft)
    const right = Math.min(width, end * cellWidth + metrics.overhangRight)
    // Unchanged neighboring ink can cross the clear region and must be restored too.
    const glyphFirst = Math.max(0, Math.floor((left - metrics.overhangRight) / cellWidth))
    const glyphEnd = Math.min(text.length, Math.ceil((right + metrics.overhangLeft) / cellWidth))
    return { x: left, width: right - left, first: glyphFirst, end: glyphEnd, text }
  }

  private paintPlain(
    text: string,
    cursor: CursorState | undefined,
    row: number,
    first: number,
    end: number,
  ): void {
    const cell = emptyRenderCell()
    const colors = resolveCanvasCellColors(cell, this.theme, false)
    const activeCursor =
      cursor?.visible && cursor.y === row && cursor.x >= first && cursor.x < end
        ? cursor
        : undefined
    const cursorColors = activeCursor
      ? resolveCanvasCellColors(cell, this.theme, activeCursor.style === CURSOR_BLOCK)
      : colors
    const y = row * this.font.deviceCellHeight
    if (activeCursor) {
      const x = activeCursor.x * this.font.deviceCellWidth
      this.appendBackground(cursorColors, x, y)
      this.paintCursor(activeCursor, cursorColors, x, y)
    }
    this.flushBackground(y)
    const foreground = this.colors.foreground(colors)
    const cursorForeground = this.colors.foreground(cursorColors)
    const deviceSpacing = this.font.deviceCellWidth - this.font.deviceCharWidth
    const characterWidth = this.font.deviceCellWidth - deviceSpacing
    const skipSpace = ((this.glyphMetrics?.blankSpaces ?? 0) & 1) !== 0
    for (let column = first; column < end; column += 1) {
      const glyph = text[column]!
      if (glyph === '\u0000' || (skipSpace && glyph === ' ')) continue
      this.setFill(column === activeCursor?.x ? cursorForeground : foreground)
      const x = column * this.font.deviceCellWidth + this.font.charLeft + characterWidth / 2
      this.fillCellText(glyph, x, y + this.font.deviceBaseline, column, row, 1)
    }
  }

  private paintBackgrounds(row: RenderRow, cursor: CursorState | undefined, y: number): void {
    this.cellColors.length = row.cells.length
    for (let index = 0; index < row.cells.length; index += 1) {
      const cell = row.cells[index]!
      const cellCursor = cursorForCell(cursor, cell, row.y)
      const colors = resolveCanvasCellColors(
        cell,
        this.theme,
        cellCursor?.style === CURSOR_BLOCK,
        this.cellColors[index],
      )
      this.cellColors[index] = colors
      const x = cell.x * this.font.deviceCellWidth
      this.appendBackground(colors, x, y)
      this.paintDecorations(cell, colors, x, y)
      this.paintCursor(cellCursor, colors, x, y)
    }
    this.flushBackground(y)
  }

  private appendBackground(colors: CanvasCellColors, x: number, y: number): void {
    if (!colors.drawBackground) {
      this.flushBackground(y)
      return
    }
    const color = this.colors.css(colors.background)
    if (this.backgroundColor !== color || this.backgroundEnd !== x) {
      this.flushBackground(y)
      this.backgroundColor = color
      this.backgroundStart = x
    }
    this.backgroundEnd = x + this.font.deviceCellWidth
  }

  private flushBackground(y: number): void {
    if (this.backgroundColor === undefined) return
    this.setFill(this.backgroundColor)
    this.context.fillRect(
      this.backgroundStart,
      y,
      this.backgroundEnd - this.backgroundStart,
      this.font.deviceCellHeight,
    )
    this.backgroundColor = undefined
  }

  private paintDecorations(cell: RenderCell, colors: CanvasCellColors, x: number, y: number): void {
    const style = cell.style
    if (!this.textVisible && style?.blink) return
    if (!style || (!style.overline && !style.strikethrough && style.underline <= 0)) return
    this.flushBackground(y)
    this.setFill(this.colors.foreground(colors))
    if (style.overline) this.context.fillRect(x, y + 1, this.font.deviceCellWidth, 1)
    if (style.strikethrough) {
      const offset = Math.floor(this.font.deviceCellHeight * 0.52)
      this.context.fillRect(x, y + offset, this.font.deviceCellWidth, 1)
    }
    drawUnderline(this.context, style.underline, x, y, this.font, this.pixelDecorations)
  }

  private paintCursor(
    cursor: CursorState | undefined,
    colors: CanvasCellColors,
    x: number,
    y: number,
  ): void {
    if (!cursor || cursor.style === CURSOR_BLOCK) return
    this.flushBackground(y)
    this.setFill(this.colors.foreground(colors))
    if (cursor.style === CURSOR_BAR) {
      const width = Math.max(1, Math.floor(this.font.deviceCellWidth * 0.15))
      this.context.fillRect(x, y, width, this.font.deviceCellHeight)
      return
    }
    if (cursor.style === CURSOR_UNDERLINE) {
      const height = Math.max(1, Math.floor(this.font.deviceCellHeight * 0.16))
      const lower = y + this.font.deviceCellHeight - height
      this.context.fillRect(x, lower, this.font.deviceCellWidth, height)
      return
    }
    drawOutlineCursor(this.context, x, y, this.font)
  }

  private paintJoinedGlyphs(
    row: RenderRow,
    cursor: CursorState | undefined,
    ligatures: LigatureFinder,
  ): void {
    const cursorColumn = cursor?.visible && cursor.y === row.y ? cursor.x : undefined
    const runs = ligatureRuns(
      row.cells,
      ligatures,
      cursorColumn,
      this.theme.minimumContrast > 1,
      row.logicalColumns,
    )
    let run = 0
    for (let index = 0; index < row.cells.length;) {
      const range = runs[run]
      if (range?.[0] !== index) {
        index += this.paintGlyph(row, index)
        continue
      }
      const text = row.cells
        .slice(range[0], range[1])
        .map((cell) => cell.text)
        .join('')
      index += this.paintGlyph(row, index, text, range[1] - range[0])
      run += 1
    }
  }

  private paintGlyph(row: RenderRow, index: number, joined?: string, joinedSpan?: number): number {
    const cell = row.cells[index]!
    if (cell.continuation || !cell.text || cell.style?.invisible) return 1
    const span = joinedSpan ?? cellSpan(row.cells, index)
    if (!this.textVisible && cell.style?.blink) return span
    const style = Number(cell.style?.bold ?? false) + Number(cell.style?.italic ?? false) * 2
    if (joined === undefined && span === 1 && cell.text === ' ' && this.spaceIsBlank(style))
      return span
    const text = joined ?? cell.text
    const deviceSpacing = this.font.deviceCellWidth - this.font.deviceCharWidth
    const characterWidth = this.font.deviceCellWidth * span - deviceSpacing
    const x = cell.x * this.font.deviceCellWidth + this.font.charLeft + characterWidth / 2
    const y = row.y * this.font.deviceCellHeight + this.font.deviceBaseline
    this.setFont(this.fonts[style]!)
    this.setFill(this.colors.foreground(this.cellColors[index]!))
    this.setAlpha(cell.style?.faint ? 0.5 : 1)
    if (this.context.glyph) {
      const colors = this.cellColors[index]!
      const foreground =
        this.theme.minimumContrast > 1
          ? contrastAdjustedColor(colors.foreground, colors.background, this.theme.minimumContrast)
          : colors.foreground
      this.context.glyph(
        {
          cellSpan: span,
          foreground,
          italic: cell.style?.italic ?? false,
          text,
          weight: cell.style?.bold ? GlyphWeight.bold : GlyphWeight.normal,
        },
        cell.x * this.font.deviceCellWidth,
        row.y * this.font.deviceCellHeight,
      )
    } else {
      this.fillCellText(text, x, y, cell.x, row.y, span)
    }
    return span
  }

  private spaceIsBlank(style: number): boolean {
    const metrics = this.glyphMetrics
    if (!metrics || !this.context.measureText) return false
    const mask = 1 << style
    if ((metrics.measuredSpaces & mask) === 0) {
      this.setFont(this.fonts[style]!)
      if (hasNoInk(this.context.measureText(' '))) metrics.blankSpaces |= mask
      metrics.measuredSpaces |= mask
    }
    return (metrics.blankSpaces & mask) !== 0
  }

  private fillCellText(
    text: string,
    x: number,
    y: number,
    column: number,
    row: number,
    span: number,
  ): void {
    if (this.font.settings.lineHeight >= 1) {
      this.context.fillText(text, x, y)
      return
    }
    this.context.save()
    try {
      this.context.beginPath()
      this.context.rect(
        column * this.font.deviceCellWidth,
        row * this.font.deviceCellHeight,
        span * this.font.deviceCellWidth,
        this.font.deviceCellHeight,
      )
      this.context.clip()
      this.context.fillText(text, x, y)
    } finally {
      this.context.restore()
    }
  }

  private setAlpha(value: number): void {
    if (this.currentAlpha === value) return
    this.context.globalAlpha = value
    this.currentAlpha = value
  }

  private setFill(value: string): void {
    if (this.currentFill === value) return
    this.context.fillStyle = value
    this.currentFill = value
  }

  private setFont(value: string): void {
    if (this.currentFont === value) return
    this.context.font = value
    this.currentFont = value
  }
}

function drawUnderline(
  context: PaintTarget,
  style: number,
  x: number,
  y: number,
  font: TerminalFittedFont,
  pixelDecorations: boolean,
): void {
  if (style <= 0) return
  const lower = y + font.deviceCellHeight - 2
  if (style === 1) {
    context.fillRect(x, lower, font.deviceCellWidth, 1)
    return
  }
  if (style === 2) {
    context.fillRect(x, lower, font.deviceCellWidth, 1)
    context.fillRect(x, lower - 3, font.deviceCellWidth, 1)
    return
  }
  if (style === 3 && pixelDecorations) {
    const width = font.deviceCellWidth
    for (let offset = 0; offset < width; offset += 2) {
      context.fillRect(x + offset, lower - 1 - ((offset / 2) % 2), Math.min(2, width - offset), 1)
    }
    return
  }
  if (style === 3) {
    drawWavyUnderline(context, x, lower, font.deviceCellWidth)
    return
  }
  drawPatternUnderline(context, x, lower, font.deviceCellWidth, style === 4)
}

function drawWavyUnderline(context: PaintTarget, x: number, y: number, width: number): void {
  context.beginPath()
  for (let offset = 0; offset < width; offset += 1) {
    const targetY = y - 1 + Math.sin(offset * (Math.PI / 2))
    if (offset === 0) context.moveTo(x, targetY)
    if (offset > 0) context.lineTo(x + offset, targetY)
  }
  context.lineWidth = 1
  context.strokeStyle = context.fillStyle
  context.stroke()
}

function drawPatternUnderline(
  context: PaintTarget,
  x: number,
  y: number,
  width: number,
  dotted: boolean,
): void {
  context.save()
  try {
    context.beginPath()
    context.setLineDash(dotted ? [2, 2] : [5, 3])
    context.moveTo(x, y + 0.5)
    context.lineTo(x + width, y + 0.5)
    context.lineWidth = 1
    context.strokeStyle = context.fillStyle
    context.stroke()
  } finally {
    context.restore()
  }
}

function drawOutlineCursor(
  context: PaintTarget,
  x: number,
  y: number,
  font: TerminalFittedFont,
): void {
  const thickness = Math.max(
    1,
    Math.floor(Math.min(font.deviceCellWidth, font.deviceCellHeight) * 0.08),
  )
  context.strokeStyle = context.fillStyle
  context.lineWidth = thickness
  const inset = thickness / 2
  context.strokeRect(
    x + inset,
    y + inset,
    font.deviceCellWidth - thickness,
    font.deviceCellHeight - thickness,
  )
}
