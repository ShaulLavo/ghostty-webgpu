import { fontMetricsEqual, normalizeFontMetrics } from './font-metrics.js'
import type { TerminalFittedFont, TerminalFontSettings } from './types.js'

export type TerminalFitFont = TerminalFontSettings

export interface TerminalFontMeasurement {
  readonly advanceWidth: number
  readonly fontAscent: number
  readonly fontDescent: number
}

export interface TerminalFitGrid {
  readonly cellHeight: number
  readonly cellWidth: number
  readonly columns: number
  readonly pixelRatio: number
  readonly rows: number
}

export interface TerminalFitPadding {
  readonly bottom: number
  readonly left: number
  readonly right: number
  readonly top: number
}

function canonicalCssLength(name: string, value: number, pixelRatio: number): number {
  const devicePixels = Math.round(value * pixelRatio)
  if (Number.isSafeInteger(devicePixels) && devicePixels >= 0) {
    return devicePixels / pixelRatio
  }
  throw new RangeError(`${name} must map to a non-negative safe device-pixel value`)
}

export function canonicalPadding(
  padding: TerminalFitPadding,
  pixelRatio: number,
): TerminalFitPadding {
  return Object.freeze({
    bottom: canonicalCssLength('padding.bottom', padding.bottom, pixelRatio),
    left: canonicalCssLength('padding.left', padding.left, pixelRatio),
    right: canonicalCssLength('padding.right', padding.right, pixelRatio),
    top: canonicalCssLength('padding.top', padding.top, pixelRatio),
  })
}

export function canonicalScrollbarWidth(value: number, pixelRatio: number): number {
  if (value === 0) return 0
  const positive = positiveFinite('scrollbar width', value)
  const canonical = canonicalCssLength('scrollbar width', positive, pixelRatio)
  if (canonical > 0) return canonical
  return 1 / pixelRatio
}

interface TerminalContentSize {
  readonly width: number
  readonly height: number
  readonly horizontalInsets: number
  readonly verticalInsets: number
}

export function terminalContentSize(
  width: number,
  height: number,
  padding: TerminalFitPadding,
  scrollbarWidth: number,
): TerminalContentSize | undefined {
  const horizontalInsets = padding.left + padding.right + scrollbarWidth
  const verticalInsets = padding.bottom + padding.top
  // Fractional CSS insets can leave a rounding residue even when they fill the host.
  if (width - horizontalInsets <= width * Number.EPSILON) return undefined
  if (height - verticalInsets <= height * Number.EPSILON) return undefined
  return { width, height, horizontalInsets, verticalInsets }
}

function capacity(length: number, insets: number, pixelRatio: number, deviceCell: number): number {
  // Only the insets and cells are snapped to device pixels. Keep subpixel host sizes.
  const pixels = length * pixelRatio
  const available = pixels - Math.round(insets * pixelRatio)
  return Math.floor((available + pixels * Number.EPSILON) / deviceCell)
}

export function calculateTerminalFitGrid(
  font: TerminalFittedFont,
  size: TerminalContentSize | Pick<TerminalFitGrid, 'columns' | 'rows'>,
): TerminalFitGrid {
  const cellHeight = font.cssCellHeight
  const cellWidth = font.cssCellWidth
  const fixed = 'columns' in size
  return Object.freeze({
    cellHeight,
    cellWidth,
    columns: fixed
      ? size.columns
      : Math.max(
          2,
          capacity(size.width, size.horizontalInsets, font.pixelRatio, font.deviceCellWidth),
        ),
    pixelRatio: font.pixelRatio,
    rows: fixed
      ? size.rows
      : Math.max(
          1,
          capacity(size.height, size.verticalInsets, font.pixelRatio, font.deviceCellHeight),
        ),
  })
}

function positiveFinite(name: string, value: number): number {
  if (Number.isFinite(value) && value > 0) return value
  throw new RangeError(`${name} must be a finite positive number`)
}

function finite(name: string, value: number): number {
  if (Number.isFinite(value)) return value
  throw new RangeError(`${name} must be finite`)
}

function fontWeight(name: string, value: number): number {
  if (Number.isInteger(value) && value >= 1 && value <= 1000) return value
  throw new RangeError(`${name} must be an integer from 1 to 1000`)
}

function lineHeight(value: number): number {
  if (Number.isFinite(value) && value >= 0.5) return value
  throw new RangeError('font.lineHeight must be finite and at least 0.5')
}

function nonEmptyString(name: string, value: string): string {
  if (typeof value === 'string' && value.trim().length > 0) return value.slice()
  throw new TypeError(`${name} must be a non-empty string`)
}

export function normalizeFont(font: TerminalFitFont): TerminalFitFont {
  const metrics = normalizeFontMetrics(font.metrics)
  return Object.freeze({
    ...(metrics ? { metrics } : {}),
    boldWeight: fontWeight('font.boldWeight', font.boldWeight),
    family: nonEmptyString('font.family', font.family),
    letterSpacing: finite('font.letterSpacing', font.letterSpacing),
    lineHeight: lineHeight(font.lineHeight),
    size: positiveFinite('font.size', font.size),
    weight: fontWeight('font.weight', font.weight),
  })
}

function positiveSafeInteger(name: string, value: number): number {
  if (Number.isSafeInteger(value) && value > 0) return value
  throw new RangeError(`${name} must be a positive safe integer`)
}

function nonNegativeFinite(name: string, value: number): number {
  if (Number.isFinite(value) && value >= 0) return value
  throw new RangeError(`${name} must be a finite non-negative number`)
}

export function canonicalPixelRatio(value: number): number {
  return positiveFinite('pixelRatio', value)
}

export function calculateTerminalFittedFont(
  rawFont: TerminalFitFont,
  measurement: TerminalFontMeasurement,
  rawPixelRatio: number,
): TerminalFittedFont {
  const settings = normalizeFont(rawFont)
  const pixelRatio = canonicalPixelRatio(rawPixelRatio)
  const advanceWidth = positiveFinite('font advance width', measurement.advanceWidth)
  const ascent = nonNegativeFinite('font ascent', measurement.fontAscent)
  const descent = nonNegativeFinite('font descent', measurement.fontDescent)
  const measuredHeight = positiveFinite('font height', ascent + descent)
  const deviceCharWidth = positiveSafeInteger(
    'device character width',
    Math.floor(advanceWidth * pixelRatio),
  )
  const deviceCharHeight = positiveSafeInteger(
    'device character height',
    Math.ceil(measuredHeight * pixelRatio),
  )
  const deviceSpacing = Math.round(settings.letterSpacing * pixelRatio)
  const deviceCellWidth = positiveSafeInteger('device cell width', deviceCharWidth + deviceSpacing)
  const deviceCellHeight = positiveSafeInteger(
    'device cell height',
    Math.floor(deviceCharHeight * settings.lineHeight),
  )
  const charLeft = Math.floor(deviceSpacing / 2)
  const charTop =
    settings.lineHeight === 1 ? 0 : Math.round((deviceCellHeight - deviceCharHeight) / 2)
  const deviceBaseline = positiveSafeInteger(
    'device baseline',
    charTop + Math.ceil(ascent * pixelRatio),
  )
  return Object.freeze({
    charLeft,
    charTop,
    cssCellHeight: deviceCellHeight / pixelRatio,
    cssCellWidth: deviceCellWidth / pixelRatio,
    deviceBaseline,
    deviceCellHeight,
    deviceCellWidth,
    deviceCharHeight,
    deviceCharWidth,
    pixelRatio,
    settings,
  })
}

export function fontEquals(left: TerminalFitFont, right: TerminalFitFont): boolean {
  return (
    fontMetricsEqual(left.metrics, right.metrics) &&
    left.boldWeight === right.boldWeight &&
    left.family === right.family &&
    left.letterSpacing === right.letterSpacing &&
    left.lineHeight === right.lineHeight &&
    left.size === right.size &&
    left.weight === right.weight
  )
}

export function fittedFontsEqual(left: TerminalFittedFont, right: TerminalFittedFont): boolean {
  if (!fontEquals(left.settings, right.settings)) return false
  return (
    left.charLeft === right.charLeft &&
    left.charTop === right.charTop &&
    left.cssCellHeight === right.cssCellHeight &&
    left.cssCellWidth === right.cssCellWidth &&
    left.deviceBaseline === right.deviceBaseline &&
    left.deviceCellHeight === right.deviceCellHeight &&
    left.deviceCellWidth === right.deviceCellWidth &&
    left.deviceCharHeight === right.deviceCharHeight &&
    left.deviceCharWidth === right.deviceCharWidth &&
    left.pixelRatio === right.pixelRatio
  )
}

export function paddingEquals(left: TerminalFitPadding, right: TerminalFitPadding): boolean {
  return (
    left.bottom === right.bottom &&
    left.left === right.left &&
    left.right === right.right &&
    left.top === right.top
  )
}

export function gridEquals(left: TerminalFitGrid, right: TerminalFitGrid): boolean {
  return (
    left.cellHeight === right.cellHeight &&
    left.cellWidth === right.cellWidth &&
    left.columns === right.columns &&
    left.pixelRatio === right.pixelRatio &&
    left.rows === right.rows
  )
}
