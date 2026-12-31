import { describe, expect, it } from 'vitest'
import {
  calculateTerminalFitGrid,
  canonicalPadding,
  canonicalScrollbarWidth,
  terminalContentSize,
} from '../../term/fit-math.js'
import type { TerminalFontSettings } from '../../term/types.js'
import {
  calculateTerminalFittedFont,
  fittedFontsEqual,
  type TerminalFontMeasurement,
} from '../fit.js'
import { projectPointerPosition, type CommittedPointerLayout } from '../pointer.js'

const measurement: TerminalFontMeasurement = {
  advanceWidth: 8.4,
  fontAscent: 10.25,
  fontDescent: 3.75,
}

function font(overrides: Partial<TerminalFontSettings> = {}): TerminalFontSettings {
  return {
    boldWeight: 700,
    family: 'monospace',
    letterSpacing: 0,
    lineHeight: 1.2,
    size: 14,
    weight: 400,
    ...overrides,
  }
}

function pointerLayout(
  fitted: ReturnType<typeof calculateTerminalFittedFont>,
  columns: number,
  rows: number,
): CommittedPointerLayout {
  const canvas = {
    getBoundingClientRect: () => ({ left: 0, top: 0 }),
  } as unknown as HTMLCanvasElement
  return {
    canvas,
    grid: {
      cellHeight: fitted.cssCellHeight,
      cellWidth: fitted.cssCellWidth,
      columns,
      pixelRatio: fitted.pixelRatio,
      rows,
    },
    physical: {
      deviceCellHeight: fitted.deviceCellHeight,
      deviceCellWidth: fitted.deviceCellWidth,
      paddingBottom: 0,
      paddingLeft: 0,
      paddingRight: 0,
      paddingTop: 0,
      screenHeight: fitted.deviceCellHeight * rows,
      screenWidth: fitted.deviceCellWidth * columns,
    },
  }
}

describe('calculateTerminalFittedFont', () => {
  it('derives one integer device grid without cumulative CSS drift at target DPRs', () => {
    for (const pixelRatio of [1, 1.25, 1.5, 2, 2.2]) {
      for (const settings of [
        font(),
        font({ letterSpacing: 0.75, lineHeight: 1 }),
        font({ letterSpacing: -0.5, lineHeight: 1.5, size: 17 }),
      ]) {
        const fitted = calculateTerminalFittedFont(settings, measurement, pixelRatio)
        expect(Number.isSafeInteger(fitted.deviceCharWidth)).toBe(true)
        expect(Number.isSafeInteger(fitted.deviceCharHeight)).toBe(true)
        expect(Number.isSafeInteger(fitted.deviceCellWidth)).toBe(true)
        expect(Number.isSafeInteger(fitted.deviceCellHeight)).toBe(true)
        expect(fitted.cssCellWidth * pixelRatio).toBeCloseTo(fitted.deviceCellWidth, 12)
        expect(fitted.cssCellHeight * pixelRatio).toBeCloseTo(fitted.deviceCellHeight, 12)
        expect(fitted.cssCellWidth * pixelRatio * 200).toBeCloseTo(fitted.deviceCellWidth * 200, 10)
        expect(fitted.cssCellHeight * pixelRatio * 100).toBeCloseTo(
          fitted.deviceCellHeight * 100,
          10,
        )
        expect(calculateTerminalFittedFont(settings, measurement, pixelRatio)).toEqual(fitted)
        expect(Object.isFrozen(fitted)).toBe(true)
        expect(Object.isFrozen(fitted.settings)).toBe(true)
      }
    }
  })

  it('keeps character geometry distinct from spacing and line-height placement', () => {
    const regular = calculateTerminalFittedFont(font(), measurement, 2)
    const spaced = calculateTerminalFittedFont(
      font({ letterSpacing: 1.25, lineHeight: 1.5 }),
      measurement,
      2,
    )

    expect(spaced.deviceCharWidth).toBe(regular.deviceCharWidth)
    expect(spaced.deviceCharHeight).toBe(regular.deviceCharHeight)
    expect(spaced.deviceCellWidth).toBe(regular.deviceCellWidth + 3)
    expect(spaced.deviceCellHeight).toBe(Math.floor(spaced.deviceCharHeight * 1.5))
    expect(spaced.charLeft).toBe(1)
    expect(spaced.charTop).toBe(Math.round((spaced.deviceCellHeight - spaced.deviceCharHeight) / 2))
    expect(calculateTerminalFittedFont(font({ lineHeight: 1 }), measurement, 2).charTop).toBe(0)
  })

  it.each([0.5, 0.6, 0.99])(
    'centres the natural font in a shorter cell at line height %s',
    (lineHeight) => {
      const fitted = calculateTerminalFittedFont(font({ lineHeight }), measurement, 2)
      expect(fitted.deviceCellHeight).toBe(Math.floor(28 * lineHeight))
      expect(fitted.charTop).toBe(Math.round((fitted.deviceCellHeight - 28) / 2))
      expect(fitted.deviceBaseline).toBe(fitted.charTop + 21)
      expect(fitted.cssCellHeight).toBe(fitted.deviceCellHeight / 2)
    },
  )

  it.each([0.49, 0, -1, NaN, Infinity])('rejects an unsupported line height %s', (lineHeight) => {
    expect(() => calculateTerminalFittedFont(font({ lineHeight }), measurement, 1)).toThrow(
      /at least 0.5/u,
    )
  })

  it('rejects negative spacing only when it collapses the fitted device cell', () => {
    expect(
      calculateTerminalFittedFont(font({ letterSpacing: -1 }), measurement, 1).deviceCellWidth,
    ).toBe(7)
    expect(() => calculateTerminalFittedFont(font({ letterSpacing: -9 }), measurement, 1)).toThrow(
      /device cell width/u,
    )
  })

  it('projects the first and last CSS pixels through the same device grid', () => {
    const fitted = calculateTerminalFittedFont(font({ letterSpacing: 0.5 }), measurement, 1.5)
    const layout = pointerLayout(fitted, 80, 24)
    const first = projectPointerPosition({ clientX: 0, clientY: 0 } as MouseEvent, layout)
    const last = projectPointerPosition(
      {
        clientX: fitted.cssCellWidth * 80 - Number.EPSILON,
        clientY: fitted.cssCellHeight * 24 - Number.EPSILON,
      } as MouseEvent,
      layout,
    )

    expect(first.selection.viewport).toEqual({ x: 0, y: 0 })
    expect(last.selection.viewport).toEqual({ x: 79, y: 23 })
  })
})

it('treats a font post metric change as a new fitted font', () => {
  const first = calculateTerminalFittedFont(
    font({ metrics: { unitsPerEm: 1000, underlineThickness: 50 } }),
    measurement,
    1,
  )
  const next = calculateTerminalFittedFont(
    font({ metrics: { unitsPerEm: 1000, underlineThickness: 80 } }),
    measurement,
    1,
  )
  expect(first.settings.metrics).toEqual({ unitsPerEm: 1000, underlineThickness: 50 })
  expect(fittedFontsEqual(first, next)).toBe(false)
})

it('fits exact device-pixel multiples on both axes without rounding up a short host', () => {
  const fitted = calculateTerminalFittedFont(font(), measurement, 3)
  expect(fitted).toMatchObject({ deviceCellWidth: 25, deviceCellHeight: 50 })
  const padding = { left: 0, right: 0, top: 0, bottom: 0 }
  const fit = (edge: number) => {
    const size = terminalContentSize(edge, edge, padding, 0, fitted.pixelRatio)!
    const { columns, rows } = calculateTerminalFitGrid(fitted, size)
    return [columns, rows]
  }
  expect(fit(249)).toEqual([29, 14])
  expect(fit(249.99)).toEqual([29, 14])
  expect(fit(250)).toEqual([30, 15])
  expect(fit(251)).toEqual([30, 15])
})

it('reports no content when rounded padding and scrollbar occupy the entire host', () => {
  const ratio = 1.5
  const padding = canonicalPadding({ left: 5, right: 5, top: 0, bottom: 0 }, ratio)
  const scrollbar = canonicalScrollbarWidth(5, ratio)
  expect(terminalContentSize(16, 100, padding, scrollbar, ratio)).toBeUndefined()
  expect(terminalContentSize(16.01, 100, padding, scrollbar, ratio)).toBeDefined()
})

it.each([
  [0.9, 9],
  [Math.fround(0.9), 9],
  [0.8999999999999999, 8],
  [Math.fround(0.8999999), 8],
])('preserves short hosts and precise scale inputs at DPR %s', (ratio, count) => {
  const fitted = calculateTerminalFittedFont(
    font({ lineHeight: 1 }),
    { advanceWidth: 28, fontAscent: 20, fontDescent: 7 },
    ratio,
  )
  expect(fitted).toMatchObject({ deviceCellWidth: 25, deviceCellHeight: 25 })
  const padding = canonicalPadding({ left: 3, right: 3, top: 3, bottom: 7 }, ratio)
  const scrollbar = canonicalScrollbarWidth(3, ratio)
  const fit = (edge: number) => {
    const size = terminalContentSize(edge, edge, padding, scrollbar, ratio)!
    const { columns, rows } = calculateTerminalFitGrid(fitted, size)
    return [columns, rows]
  }
  // At 90%, 234 device pixels leave 225 after nine pixels of insets.
  expect(fit(259.99999999999994)).toEqual([8, 8])
  expect(fit(260)).toEqual([count, count])
  expect(fit(261)).toEqual([9, 9])
})

it.each([
  [1.1, 30, 12, 1, 17],
  [Math.fround(1.1), 30, 12, 1, 17],
  [2.2, 15, 1, 13, 1],
  [Math.fround(2.2), 15, 1, 13, 1],
])('requires space beyond the last device pixel at DPR %s', (ratio, edge, left, right, bar) => {
  const padding = canonicalPadding({ left, right, top: left, bottom: right + bar }, ratio)
  const scrollbar = canonicalScrollbarWidth(bar, ratio)
  const size = (width: number, height: number) =>
    terminalContentSize(width, height, padding, scrollbar, ratio)
  expect(size(edge, 100)).toBeUndefined()
  expect(size(100, edge)).toBeUndefined()
  expect(size(edge + 0.0000001, edge + 0.0000001)).toBeDefined()
})

it('keeps positive content at a precise ratio slightly above the boundary', () => {
  const ratio = 1.1000000000000003
  const padding = canonicalPadding({ left: 12, right: 1, top: 12, bottom: 18 }, ratio)
  const scrollbar = canonicalScrollbarWidth(17, ratio)
  expect(terminalContentSize(30, 30, padding, scrollbar, ratio)).toBeDefined()
})

it('keeps unsnapped CSS insets for fixed-grid visibility', () => {
  const padding = { left: 9.6, right: 9.6, top: 0, bottom: 0 }
  expect(terminalContentSize(20, 100, padding, 0.7, undefined)).toBeDefined()
  expect(terminalContentSize(20, 100, padding, 0.8, undefined)).toBeUndefined()
})

it('restores an exact non-integer CSS length without snapping its neighbors', () => {
  const ratio = 1.1
  const edge = 29 / ratio
  const padding = canonicalPadding({ left: 0, right: edge, top: 0, bottom: 0 }, ratio)
  expect(terminalContentSize(edge, 100, padding, 0, ratio)).toBeUndefined()
  expect(terminalContentSize(edge + 0.0000001, 100, padding, 0, ratio)).toBeDefined()
})
