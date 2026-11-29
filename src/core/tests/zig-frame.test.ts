import { afterEach, describe, expect, it, vi } from 'vitest'
import { createGhosttyError } from '../error.js'
import { GhosttyRuntime } from '../runtime.js'
import type { ZigFrameBuilder, ZigFrameOptions } from '../zig-frame.js'
import { GlyphAtlas } from '../../render/shared/atlas/atlas.js'
import type {
  AtlasGlyph,
  GlyphRasterizationInput,
  GlyphRasterizer,
} from '../../render/shared/atlas/types.js'
import { buildZigFrame } from '../../render/shared/atlas/zig-glyphs.js'
import {
  CellFlag,
  CellOffset,
  GlyphFlag,
  GlyphOffset,
} from '../../render/shared/instances/layout.js'
import { defaultRendererTheme } from '../../render/shared/instances/types.js'
import {
  expectedGlyphs,
  fixtureGlyphs,
  inputIdentity,
  zigFrameContents,
  zigFrameCursorStyles,
  zigGlyphCollisionFixtures,
  zigUnicodeFixtures,
} from './zig-frame-fixtures.js'

let runtime: GhosttyRuntime | undefined
let builder: ZigFrameBuilder | undefined

afterEach(() => {
  builder?.dispose()
  builder = undefined
  runtime?.dispose()
  runtime = undefined
  vi.restoreAllMocks()
})

const bitmap = {
  width: 5,
  height: 9,
  offsetX: 1,
  offsetY: 2,
  kind: 'grayscale' as const,
  pixels: new Uint8Array(45),
}
const glyph: AtlasGlyph = {
  ...bitmap,
  atlasWidth: 512,
  atlasHeight: 512,
  generation: 1,
  key: 'fixture',
  layer: 0,
  x: 8,
  y: 12,
}
const options: ZigFrameOptions = {
  cellWidth: 8,
  cellHeight: 16,
  theme: { ...defaultRendererTheme, cursorText: defaultRendererTheme.background },
  full: true,
  overlayRows: new Set(),
}

function readyFrame(frameOptions = options): void {
  let status = builder!.build(frameOptions)
  if (status === 2) {
    for (const key of builder!.missingGlyphs) builder!.registerGlyph(key, glyph)
    status = builder!.build(frameOptions)
  }
  expect(status).toBe(0)
}

// Mirrors the GPU buffers: only bytes inside reported ranges reach them after a snapshot.
function uploadedRecords(frame: ZigFrameBuilder) {
  const cells = frame.cellData.slice()
  const glyphs = frame.glyphData.slice()
  return {
    apply(): void {
      for (const range of frame.changedRanges()) {
        copyRange(cells, frame.cellData, range.cell)
        copyRange(glyphs, frame.glyphData, range.glyph)
      }
    },
    expectCurrent(): void {
      expect(cells).toEqual(frame.cellData)
      expect(glyphs).toEqual(frame.glyphData)
    },
  }
}

function copyRange(
  target: Float32Array,
  source: Float32Array,
  range: { readonly byteOffset: number; readonly byteLength: number },
): void {
  const start = range.byteOffset / 4
  target.set(source.subarray(start, start + range.byteLength / 4), start)
}

function visibleGlyphs(frame: ZigFrameBuilder): number {
  let count = 0
  for (let offset = 0; offset < frame.glyphData.length; offset += 24)
    count += Number(frame.glyphData[offset + 2]! > 0)
  return count
}

function uploadedBytes(frame: ZigFrameBuilder): number {
  return frame
    .changedRanges()
    .reduce((bytes, range) => bytes + range.cell.byteLength + range.glyph.byteLength, 0)
}

function expectNativeRecords(frame: ZigFrameBuilder): void {
  expect(frame.cellData).toHaveLength(frame.columns * frame.rows * 16)
  expect(frame.glyphData).toHaveLength(frame.columns * frame.rows * 24)
  expect(frame.cellData.every(Number.isFinite) && frame.glyphData.every(Number.isFinite)).toBe(true)
  expect(frame.missingGlyphs).toEqual([])
  for (let index = 0; index < frame.columns * frame.rows; index += 1) {
    const cell = frame.cellData.subarray(index * 16, index * 16 + 16)
    const painted = cell[11]! > 0 || cell[12]! !== 0 || cell[13]! > 0
    expect([...cell.subarray(0, 4)]).toEqual(
      painted
        ? [(index % frame.columns) * 8, Math.floor(index / frame.columns) * 16, 8, 16]
        : [0, 0, 0, 0],
    )
  }
}

describe('WASM frame records', () => {
  it.each([false, true])(
    'reuses unchanged native cells after row movement with stableRows=%s',
    async (stableRows) => {
      let cellReads = 0
      const instantiate = WebAssembly.instantiate
      vi.spyOn(WebAssembly, 'instantiate').mockImplementation(async (module, imports) => {
        const read = imports?.env?.ghostty_cell_get
        if (typeof read !== 'function') return instantiate(module, imports)
        return instantiate(module, {
          ...imports,
          env: {
            ...imports?.env,
            ghostty_cell_get: (...args: number[]) => {
              cellReads += 1
              return read(...args)
            },
          },
        })
      })
      runtime = await GhosttyRuntime.create()
      const terminal = runtime.createTerminal({ columns: 8, rows: 4 })
      const state = runtime.createRenderState(terminal)
      terminal.write('\x1b[?25laaaaaaaa\r\nbbbbbbbb\r\naaaaaaaa\r\nbbbbbbbb')
      state.update()
      builder = state.createFrameBuilder(8, 4)
      readyFrame({ ...options, stableRows })
      state.acknowledge()
      terminal.write('\r\naaaaaaaa')
      state.update()
      readyFrame({ ...options, stableRows, full: false })
      expect(builder.rowOffset).toBe(stableRows ? 1 : 0)
      state.acknowledge()
      cellReads = 0
      terminal.write('\x1b[1;2Ha')
      state.update()
      readyFrame({ ...options, stableRows, full: false })
      // One rebuilt cell. Full builds skip the plain-cell cache, so only the unstable layout,
      // whose scroll frame was incremental, has 'a' cached and reads just the neighbor's width.
      expect(cellReads).toBe(stableRows ? 5 : 1)
      const cells = builder.cellData.slice()
      const glyphs = builder.glyphData.slice()
      readyFrame({ ...options, stableRows })
      expect(builder.cellData).toEqual(cells)
      expect(builder.glyphData).toEqual(glyphs)
    },
  )

  it('keeps the stock layout until actual row movement and preserves it across edits', async () => {
    runtime = await GhosttyRuntime.create()
    const terminal = runtime.createTerminal({ columns: 24, rows: 4 })
    const state = runtime.createRenderState(terminal)
    terminal.write('a0\r\na1\r\na2\r\na3')
    state.update()
    builder = state.createFrameBuilder(24, 4)
    readyFrame({ ...options, stableRows: true })
    expect(builder.stableRows).toBe(false)
    for (const scroll of [false, true]) {
      if (scroll) {
        state.acknowledge()
        terminal.write('\x1b[4;1H\r\na0')
        state.update()
        readyFrame({ ...options, stableRows: true, full: false })
        expect(builder.rowOffset).toBe(1)
      }
      state.acknowledge()
      terminal.write('\x1b[2;5Hb')
      state.update()
      readyFrame({ ...options, stableRows: true, full: false })
      expect(builder.rowChanges).toBe(0)
      expect(builder.rowOffset).toBe(scroll ? 1 : 0)
      expect(builder.stableRows).toBe(scroll)
      const cell = new Uint8Array(
        builder.cellData.buffer,
        builder.cellData.byteOffset,
        builder.cellData.byteLength,
      ).slice()
      const glyph = new Uint8Array(
        builder.glyphData.buffer,
        builder.glyphData.byteOffset,
        builder.glyphData.byteLength,
      ).slice()
      readyFrame({ ...options, stableRows: true })
      expect(
        new Uint8Array(
          builder.cellData.buffer,
          builder.cellData.byteOffset,
          builder.cellData.byteLength,
        ),
      ).toEqual(cell)
      expect(
        new Uint8Array(
          builder.glyphData.buffer,
          builder.glyphData.byteOffset,
          builder.glyphData.byteLength,
        ),
      ).toEqual(glyph)
    }
  })

  it('retains the complete layout transition through missing-glyph retries', async () => {
    runtime = await GhosttyRuntime.create()
    const terminal = runtime.createTerminal({ columns: 24, rows: 4 })
    const state = runtime.createRenderState(terminal)
    terminal.write('a0\r\na1\r\na2\r\na3')
    state.update()
    builder = state.createFrameBuilder(24, 4)
    readyFrame({ ...options, stableRows: true })
    state.acknowledge()
    terminal.write('\r\nB0')
    state.update()
    readyFrame({ ...options, stableRows: true, full: false })
    expect(builder.rowChanges).toBe(3)
    expect(builder.changedRanges().map((range) => range.row)).toEqual([0, 1, 2, 3])
    for (const range of builder.changedRanges()) {
      expect(range.cell.byteLength).toBe(24 * 64)
      expect(range.glyph.byteLength).toBe(24 * 96)
    }
    state.acknowledge()
    terminal.write('\x1b[2;1Ha')
    state.update()
    readyFrame({ ...options, stableRows: true, full: false })
    expect(builder.rowChanges).toBe(0)
  })

  it.each(['row slots', 'glyph'] as const)(
    'recovers a full frame after a native %s allocation fails during row movement',
    async (allocation) => {
      let remaining = 0
      const instantiate = WebAssembly.instantiate
      vi.spyOn(WebAssembly, 'instantiate').mockImplementation(async (module, imports) => {
        const allocate = imports?.env?.ghostty_wasm_alloc
        if (typeof allocate !== 'function') return instantiate(module, imports)
        return instantiate(module, {
          ...imports,
          env: {
            ...imports?.env,
            ghostty_wasm_alloc: (length: number) => {
              if (remaining > 0 && --remaining === 0) return 0
              return allocate(length)
            },
          },
        })
      })
      runtime = await GhosttyRuntime.create()
      const terminal = runtime.createTerminal({ columns: 24, rows: 4 })
      const state = runtime.createRenderState(terminal)
      terminal.write('\x1b[?25la0\r\na1\r\na2\r\na3')
      state.update()
      builder = state.createFrameBuilder(24, 4)
      readyFrame({ ...options, stableRows: true })
      state.acknowledge()
      terminal.write('\r\nB0')
      state.update()
      remaining = allocation === 'row slots' ? 1 : 2
      expect(() => builder!.build({ ...options, stableRows: true, full: false })).toThrow(
        'out of memory',
      )
      expect(remaining).toBe(0)
      if (allocation === 'row slots') {
        expect(builder.stableRows).toBe(false)
        terminal.scrollBy(-1)
        state.update()
      }
      readyFrame({ ...options, stableRows: true })
      expect(builder.rowChanges).not.toBe(0)
      expect(builder.changedRanges().map((range) => range.row)).toEqual([0, 1, 2, 3])
      const cells = builder.cellData.slice()
      const glyphs = builder.glyphData.slice()
      readyFrame({ ...options, stableRows: true })
      expect(builder.cellData).toEqual(cells)
      expect(builder.glyphData).toEqual(glyphs)
    },
  )

  it('reports every logical row moved by a physical instance ring', async () => {
    runtime = await GhosttyRuntime.create()
    const terminal = runtime.createTerminal({ columns: 24, rows: 4 })
    const state = runtime.createRenderState(terminal)
    terminal.write('\x1b[?25la0\r\na1\r\na2\r\na3')
    state.update()
    builder = state.createFrameBuilder(24, 4)
    readyFrame({ ...options, stableRows: true })
    state.acknowledge()
    terminal.write('\r\na0')
    state.update()
    readyFrame({ ...options, stableRows: true, full: false })
    expect(builder.rowOffset).toBe(1)
    state.acknowledge()
    terminal.write('\r\na0')
    state.update()
    readyFrame({ ...options, stableRows: true, full: false })
    expect(builder.rowOffset).toBe(2)
    expect(builder.changedRanges().map((range) => range.row)).toEqual([0, 1, 2, 3])
    expect(
      builder
        .changedRanges()
        .slice(0, 3)
        .every((range) => range.cell.byteLength === 0 && range.glyph.byteLength === 0),
    ).toBe(true)
    expect(builder.changedRanges().at(-1)?.glyph.byteOffset).toBe(24 * 96)
  })

  it('rebuilds all records when a replacement device changes the physical row layout', async () => {
    runtime = await GhosttyRuntime.create()
    const terminal = runtime.createTerminal({ columns: 24, rows: 4 })
    const state = runtime.createRenderState(terminal)
    terminal.write('\x1b[?25la0\r\na1\r\na2\r\na3')
    state.update()
    builder = state.createFrameBuilder(24, 4)
    readyFrame({ ...options, stableRows: true })
    state.acknowledge()
    terminal.write('\r\na0')
    state.update()
    readyFrame({ ...options, stableRows: true, full: false })
    expect(builder.rowOffset).toBe(1)
    readyFrame({ ...options, stableRows: false, full: false })
    expect(builder.rowOffset).toBe(0)
    const cells = builder.cellData.slice()
    const glyphs = builder.glyphData.slice()
    readyFrame(options)
    expect(builder.cellData).toEqual(cells)
    expect(builder.glyphData).toEqual(glyphs)
    readyFrame({ ...options, stableRows: true, full: false })
    const physicalCells = builder.cellData.slice()
    const physicalGlyphs = builder.glyphData.slice()
    readyFrame({ ...options, stableRows: true })
    expect(builder.cellData).toEqual(physicalCells)
    expect(builder.glyphData).toEqual(physicalGlyphs)
  })

  it('retains each cached row’s appearance across an unchanged partial build', async () => {
    runtime = await GhosttyRuntime.create()
    const terminal = runtime.createTerminal({ columns: 24, rows: 4 })
    const state = runtime.createRenderState(terminal)
    terminal.write('\x1b[?25laa\r\naa\r\naa\r\naa')
    state.update()
    builder = state.createFrameBuilder(24, 4)
    readyFrame()
    state.acknowledge()
    const changed = {
      ...options,
      full: false,
      theme: { ...options.theme, foreground: { r: 200, g: 80, b: 40 } },
    }
    readyFrame(changed)
    expect(builder.rowRebuilds).toBe(0)
    terminal.write('\r\n')
    state.update()
    readyFrame({ ...changed, overlayRows: new Set([0, 1, 2, 3]) })
    const cells = builder.cellData.slice()
    const glyphs = builder.glyphData.slice()
    readyFrame({ ...changed, full: true })
    expect(builder.cellData).toEqual(cells)
    expect(builder.glyphData).toEqual(glyphs)
  })

  it.each(['foreground', 'geometry', 'contrast'] as const)(
    'rebuilds moved rows when %s changes during scrolling',
    async (change) => {
      runtime = await GhosttyRuntime.create()
      const terminal = runtime.createTerminal({ columns: 24, rows: 4 })
      const state = runtime.createRenderState(terminal)
      terminal.write('\x1b[?25laa\r\naa\r\naa\r\naa')
      state.update()
      builder = state.createFrameBuilder(24, 4)
      readyFrame()
      state.acknowledge()
      terminal.write('\r\n')
      state.update()
      const changed = { ...options, full: false, overlayRows: new Set([0, 1, 2, 3]) }
      if (change === 'foreground')
        changed.theme = { ...options.theme, foreground: { r: 200, g: 80, b: 40 } }
      if (change === 'geometry') changed.cellWidth = 7.3
      if (change === 'contrast') changed.theme = { ...options.theme, minimumContrast: 4.5 }
      readyFrame(changed)
      const cells = builder.cellData.slice()
      const glyphs = builder.glyphData.slice()
      readyFrame({ ...changed, full: true })
      expect(builder.cellData).toEqual(cells)
      expect(builder.glyphData).toEqual(glyphs)
    },
  )

  it.each(['plain', '界é👩‍💻', '\x1b[31;44;1;3;4mstyled\x1b[0m'])(
    'rebuilds only the incoming row after scrolling %s',
    async (text) => {
      runtime = await GhosttyRuntime.create()
      const terminal = runtime.createTerminal({ columns: 24, rows: 4 })
      const state = runtime.createRenderState(terminal)
      terminal.write(`\x1b[?25l${text}0\r\n${text}1\r\n${text}2\r\n${text}3`)
      state.update()
      builder = state.createFrameBuilder(24, 4)
      readyFrame()
      state.acknowledge()
      terminal.write(`\r\n${text}0`)
      state.update()
      readyFrame({ ...options, full: false, overlayRows: new Set([0, 1, 2, 3]) })
      expect(builder.rowRebuilds).toBe(1)
      const retainedCells = builder.cellData.slice()
      const retainedGlyphs = builder.glyphData.slice()
      readyFrame({ ...options, full: true })
      expect(builder.cellData).toEqual(retainedCells)
      expect(builder.glyphData).toEqual(retainedGlyphs)
    },
  )

  it.each([
    ['forward', '\r\nrow0'],
    ['reverse', '\x1b[H\x1bMrow0'],
    ['region', '\x1b[2;4r\x1b[4;1H\nrow0'],
    ['delete', '\x1b[2;1H\x1b[M'],
    ['insert', '\x1b[2;1H\x1b[L'],
    ['edited retained row', '\r\nrow0\x1b[1;1Hrow3'],
    ['changed grapheme', '\r\nrow0\x1b[1;6Hè'],
    ['changed color', '\r\nrow0\x1b[1;1H\x1b[32mrow1\x1b[0m'],
    ['palette update', '\r\nrow0\x1b]4;1;rgb:00/ff/00\x1b\\'],
    ['link update', '\r\nrow0\x1b[1;1H\x1b]8;;https://example.org/other\x1b\\row1\x1b]8;;\x1b\\'],
  ])('keeps exact native records through %s scrolling', async (_name, input) => {
    runtime = await GhosttyRuntime.create()
    const terminal = runtime.createTerminal({ columns: 24, rows: 4 })
    const state = runtime.createRenderState(terminal)
    terminal.write('\x1b[?25l\x1b[31mrow0 é界👩‍💻\r\nrow1 é界👩‍💻\r\nrow2 é界👩‍💻\r\nrow3 é界👩‍💻\x1b[0m')
    state.update()
    builder = state.createFrameBuilder(24, 4)
    const fractional = { ...options, cellWidth: 7.3, cellHeight: 15.7 }
    readyFrame(fractional)
    state.acknowledge()
    const cells = builder.cellData.slice()
    const glyphs = builder.glyphData.slice()
    terminal.write(input!)
    state.update()
    readyFrame({ ...fractional, full: false })
    for (const range of builder.changedRanges()) {
      const cellStart = range.cell.byteOffset / 4
      const glyphStart = range.glyph.byteOffset / 4
      cells.set(
        builder.cellData.subarray(cellStart, cellStart + range.cell.byteLength / 4),
        cellStart,
      )
      glyphs.set(
        builder.glyphData.subarray(glyphStart, glyphStart + range.glyph.byteLength / 4),
        glyphStart,
      )
    }
    expect(cells).toEqual(builder.cellData)
    expect(glyphs).toEqual(builder.glyphData)
    readyFrame(fractional)
    expect(builder.cellData).toEqual(cells)
    expect(builder.glyphData).toEqual(glyphs)
  })

  it.each(zigFrameCursorStyles)(
    'rebuilds old and new %s cursor rows during scrolling',
    async (style) => {
      runtime = await GhosttyRuntime.create()
      const terminal = runtime.createTerminal({ columns: 24, rows: 4 })
      const state = runtime.createRenderState(terminal)
      terminal.write('row0\r\nrow1\r\nrow2\r\nrow3')
      state.update()
      builder = state.createFrameBuilder(24, 4)
      readyFrame({ ...options, cursor: { style, visible: true, x: 2, y: 1 } })
      state.acknowledge()
      terminal.write('\r\nrow0')
      state.update()
      const current = {
        ...options,
        cursor: { style, visible: true, x: 3, y: 2 },
        overlayRows: new Set([1, 2]),
      }
      readyFrame({ ...current, full: false })
      expect(builder.rowReuses).toBe(1)
      const cells = builder.cellData.slice()
      const glyphs = builder.glyphData.slice()
      readyFrame(current)
      expect(builder.cellData).toEqual(cells)
      expect(builder.glyphData).toEqual(glyphs)
    },
  )

  it('reuses cached plain cells across frames exactly as a fresh builder writes them', async () => {
    runtime = await GhosttyRuntime.create()
    const terminal = runtime.createTerminal({ columns: 12, rows: 4 })
    const state = runtime.createRenderState(terminal)
    builder = state.createFrameBuilder(12, 4)
    let current: ZigFrameOptions = { ...options, full: false }
    const fresh = () => {
      const reference = state.createFrameBuilder(12, 4)
      try {
        const full = { ...current, full: true }
        let status = reference.build(full)
        if (status === 2) {
          for (const key of reference.missingGlyphs) reference.registerGlyph(key, glyph)
          status = reference.build(full)
        }
        expect(status).toBe(0)
        return { cells: reference.cellData.slice(), glyphs: reference.glyphData.slice() }
      } finally {
        reference.dispose()
      }
    }
    // Each step changes what the renderer would: cursor moves repaint their rows, the rest repaint all.
    const cursor = (style: 'bar' | 'block', x: number, y: number, rows: number[]) => () => {
      current = { ...current, cursor: { style, visible: true, x, y }, overlayRows: new Set(rows) }
    }
    const repaint = (change: () => void) => () => {
      change()
      current = { ...current, full: true }
    }
    const theme = (patch: Partial<ZigFrameOptions['theme']>) =>
      repaint(() => (current = { ...current, theme: { ...current.theme, ...patch } }))
    const steps: [string, () => void][] = [
      ['plain text', () => terminal.write('\x1b[?25labc abc\r\ncab bca')],
      ['cursor over a cached cell', cursor('block', 1, 0, [0])],
      ['bar cursor', cursor('bar', 2, 1, [0, 1])],
      ['selection', repaint(() => terminal.selectAll())],
      ['cleared selection', repaint(() => terminal.clearSelection())],
      ['foreground', theme({ foreground: { r: 200, g: 80, b: 40 } })],
      ['contrast', theme({ minimumContrast: 4.5 })],
      ['cleared glyphs', repaint(() => builder!.clearGlyphs())],
      ['wide and styled', () => terminal.write('\x1b[3;1Hb界a\x1b[31;1ma\x1b[0mb\x1b[7mc\x1b[0m')],
      ['symbols beside cached cells', () => terminal.write('\x1b[4;1H→a a→ ab́')],
      ['rewritten rows', () => terminal.write('\x1b[1;1Hcba cba\r\nbca abc')],
    ]
    for (const [name, step] of steps) {
      current = { ...current, full: false, overlayRows: new Set() }
      step()
      state.update()
      readyFrame(current)
      const expected = fresh()
      state.acknowledge()
      expect({ name, cells: builder.cellData.slice() }).toEqual({ name, cells: expected.cells })
      expect({ name, glyphs: builder.glyphData.slice() }).toEqual({ name, glyphs: expected.glyphs })
    }
  })

  // Every reference cell follows a differently styled cell, so no per-row memo can serve it.
  it.each(['grayscale', 'color'] as const)(
    'writes repeated styled cells exactly as cells that follow another style (%s glyphs)',
    async (kind) => {
      runtime = await GhosttyRuntime.create()
      const terminal = runtime.createTerminal({ columns: 12, rows: 2 })
      const state = runtime.createRenderState(terminal)
      builder = state.createFrameBuilder(12, 2)
      const places = new Map<number, number>()
      const build = (frameOptions: ZigFrameOptions) => {
        let status = builder!.build(frameOptions)
        for (let attempt = 0; status === 2 && attempt < 4; attempt += 1) {
          for (const key of builder!.missingGlyphs) {
            if (!places.has(key)) places.set(key, places.size + 1)
            builder!.registerGlyph(key, { ...glyph, kind, x: 8 * places.get(key)! })
          }
          status = builder!.build(frameOptions)
        }
        expect(status).toBe(0)
      }
      const record = (y: number, x: number) => {
        const cell = Array.from(
          builder!.cellData.subarray((y * 12 + x) * 16, (y * 12 + x + 1) * 16),
        )
        const glyphs = Array.from(
          builder!.glyphData.subarray((y * 12 + x) * 24, (y * 12 + x + 1) * 24),
        )
        if (cell[2]! > 0) cell.splice(0, 2, cell[0]! - x * 8, cell[1]! - y * 16)
        if (glyphs[2]! > 0) glyphs.splice(0, 2, glyphs[0]! - x * 8, glyphs[1]! - y * 16)
        return { cell, glyphs }
      }
      const other = '\x1b[0;38;2;1;1;1;48;2;2;2;2m~'
      // Each run: [style, text]. Row 0 writes the runs as is; row 1 writes every cell after `other`.
      const cases: [string, string][][] = [
        [
          ['\x1b[0;1;38;2;10;20;30;48;2;40;50;60m', 'AAB'],
          ['\x1b[0;7;4m', 'BBA'],
        ],
        [
          ['\x1b[0;31;44m', 'xxy'],
          ['\x1b[0;3;9;48;5;200m', 'z '],
          ['\x1b[0m', 'p'],
        ],
        [
          ['\x1b[0;48;2;9;8;7m', '  '],
          ['\x1b[0;2;38;5;33m', '界界'],
        ],
        [
          ['\x1b[0;31m', 'qq'],
          ['\x1b[0;32m', 'q'],
          ['\x1b[0;31;42m', 'q'],
          ['\x1b[0m', 'q'],
        ],
      ]
      for (const runs of cases) {
        const flat = runs.flatMap(([style, text]) =>
          Array.from(text, (char) => [style, char] as const),
        )
        const width = (char: string) => (char.codePointAt(0)! > 0x2e80 ? 2 : 1)
        const row0 = runs.map(([style, text]) => style + text).join('')
        const row1 = flat.map(([style, char]) => other + style + char).join('')
        terminal.write(`\x1b[?25l\x1b[2J\x1b[1;1H${row0}\x1b[0m\x1b[2;1H${row1}\x1b[0m`)
        state.update()
        build({ ...options, full: true })
        state.acknowledge()
        let column = 0
        let reference = 1
        for (const [, char] of flat) {
          expect(reference + width(char)).toBeLessThanOrEqual(12)
          expect({ char, ...record(0, column) }).toEqual({ char, ...record(1, reference) })
          column += width(char)
          reference += width(char) + 1
        }
      }
    },
  )

  it('compares moved selection and history rows against full records', async () => {
    runtime = await GhosttyRuntime.create()
    const terminal = runtime.createTerminal({ columns: 24, rows: 4 })
    const state = runtime.createRenderState(terminal)
    terminal.write('\x1b[?25lrow0\r\nrow1\r\nrow2\r\nrow3\r\nrow0\r\nrow1')
    terminal.selectAll()
    state.update()
    builder = state.createFrameBuilder(24, 4)
    readyFrame()
    for (const delta of [-1, -1, 1, 1]) {
      state.acknowledge()
      terminal.scrollBy(delta)
      state.update()
      readyFrame({ ...options, full: false })
      const cells = builder.cellData.slice()
      const glyphs = builder.glyphData.slice()
      readyFrame()
      expect(builder.cellData).toEqual(cells)
      expect(builder.glyphData).toEqual(glyphs)
    }
    state.acknowledge()
    terminal.clearSelection()
    terminal.write('\r\nrow0')
    state.update()
    readyFrame({ ...options, full: false })
    const cells = builder.cellData.slice()
    const glyphs = builder.glyphData.slice()
    readyFrame()
    expect(builder.cellData).toEqual(cells)
    expect(builder.glyphData).toEqual(glyphs)
  })

  it('replaces row cache after resize and bypasses cleared glyph entries', async () => {
    runtime = await GhosttyRuntime.create()
    const terminal = runtime.createTerminal({ columns: 24, rows: 4 })
    const state = runtime.createRenderState(terminal)
    terminal.write('\x1b[?25lrow0\r\nrow1\r\nrow2\r\nrow3')
    state.update()
    builder = state.createFrameBuilder(24, 4)
    readyFrame()
    state.acknowledge()
    builder.clearGlyphs()
    terminal.write('\r\nrow0')
    state.update()
    readyFrame({ ...options, full: false })
    expect(builder.rowReuses).toBe(0)
    expect(builder.rowRebuilds).toBe(4)
    builder.dispose()
    terminal.resize({ columns: 20, rows: 5 })
    state.update()
    builder = state.createFrameBuilder(20, 5)
    readyFrame()
    expect(builder.rowRebuilds).toBe(5)
    expectNativeRecords(builder)
  })

  it.each([false, true])(
    'finishes a glyph clear in one build with full-build bytes and only changed uploads with stableRows=%s',
    async (stableRows) => {
      const frameOptions = { ...options, stableRows }
      runtime = await GhosttyRuntime.create()
      const terminal = runtime.createTerminal({ columns: 24, rows: 3 })
      const state = runtime.createRenderState(terminal)
      terminal.write(
        '\x1b[?25l\x1b[2mfaint\x1b[0m \x1b[5mblink\x1b[0m \x1b[7minv\x1b[0m\r\n' +
          '\x1b[1;38;2;10;20;30;48;2;200;100;50mbold\x1b[0m 界é\r\nplain text',
      )
      state.update()
      // Each glyph's bitmap height depends on its code point, so a wrong atlas entry shows in bytes.
      const rasterizer: GlyphRasterizer = {
        rasterize: (input) => ({
          ...bitmap,
          height: 1 + (input.text.codePointAt(0)! % 7),
          pixels: new Uint8Array(5 * (1 + (input.text.codePointAt(0)! % 7))),
        }),
      }
      builder = state.createFrameBuilder(24, 3)
      const atlas = new GlyphAtlas()
      expect(buildZigFrame(builder, atlas, rasterizer, frameOptions)).toBe(0)
      state.acknowledge()
      // A scroll moves the ring's physical rows, so finished records must use their physical slots.
      terminal.write('\r\n\x1b[5mscrolled\x1b[0m')
      state.update()
      expect(buildZigFrame(builder, atlas, rasterizer, { ...frameOptions, full: false })).toBe(0)
      expect(builder.stableRows).toBe(stableRows)
      state.acknowledge()
      const uploaded = uploadedRecords(builder)
      builder.clearGlyphs()
      atlas.invalidateAll()
      const builds = vi.spyOn(builder, 'build')
      expect(buildZigFrame(builder, atlas, rasterizer, { ...frameOptions, full: false })).toBe(0)
      expect(builds).toHaveBeenCalledTimes(1)
      expect(builder.rowRebuilds).toBe(3)
      const ranges = builder.changedRanges()
      expect(ranges.every((range) => range.cell.byteLength === 0)).toBe(true)
      uploaded.apply()
      uploaded.expectCurrent()
      expect(builder.missingGlyphs).toEqual([])
      expect(visibleGlyphs(builder)).toBeGreaterThan(20)
      const patched = {
        cells: builder.cellData.slice(),
        glyphs: builder.glyphData.slice(),
        blinking: builder.blinkingRows,
      }
      // The finished cells are current: rewriting the same text uploads nothing.
      terminal.write('\x1b[3;1H\x1b[5mscrolled\x1b[0m')
      state.update()
      expect(buildZigFrame(builder, atlas, rasterizer, { ...frameOptions, full: false })).toBe(0)
      expect(uploadedBytes(builder)).toBe(0)
      state.acknowledge()
      expect(buildZigFrame(builder, atlas, rasterizer, frameOptions)).toBe(0)
      expect(builder.cellData).toEqual(patched.cells)
      expect(builder.glyphData).toEqual(patched.glyphs)
      expect(builder.blinkingRows).toBe(patched.blinking)
    },
  )

  it.each(zigFrameContents)('builds native records for %j', async (content) => {
    runtime = await GhosttyRuntime.create()
    const terminal = runtime.createTerminal({ columns: 32, rows: 3 })
    const state = runtime.createRenderState(terminal)
    terminal.write(content)
    state.update()
    builder = state.createFrameBuilder(32, 3)
    readyFrame()
    expectNativeRecords(builder)
    expect(builder.changedRanges().map((range) => range.row)).toEqual([0, 1, 2])
  })

  it('encodes literal truecolor brushes, decoration bits, atlas coordinates and wide ownership', async () => {
    runtime = await GhosttyRuntime.create()
    const terminal = runtime.createTerminal({ columns: 6, rows: 1 })
    const state = runtime.createRenderState(terminal)
    terminal.write('\x1b[?25l\x1b[38;2;255;0;0m\x1b[48;2;0;255;0m\x1b[4:2;9;53mA\x1b[0m界')
    state.update()
    builder = state.createFrameBuilder(6, 1)
    readyFrame()
    expect([...builder.cellData.subarray(0, 16)]).toEqual([
      0,
      0,
      8,
      16,
      1,
      0,
      0,
      1,
      0,
      1,
      0,
      1,
      CellFlag.Overline | CellFlag.Strikethrough,
      2,
      0,
      1,
    ])
    expect([...builder.glyphData.subarray(0, 12)]).toEqual([
      1,
      2,
      5,
      9,
      1,
      0,
      0,
      1,
      8 / 512,
      12 / 512,
      13 / 512,
      21 / 512,
    ])
    expect([...builder.glyphData.subarray(20, 23)]).toEqual([0, 1, 0])
    expect(builder.glyphData[24 + GlyphOffset.Meta]).toBe(GlyphFlag.Glyph)
    expect([...builder.glyphData.subarray(48, 72)]).toEqual(Array.from({ length: 24 }, () => 0))
    expect([...builder.cellData.subarray(32, 36)]).toEqual([0, 0, 0, 0])
  })

  it.each(zigFrameCursorStyles)('encodes a %s cursor', async (style) => {
    runtime = await GhosttyRuntime.create()
    const terminal = runtime.createTerminal({ columns: 8, rows: 2 })
    const state = runtime.createRenderState(terminal)
    terminal.write('ABC')
    state.update()
    builder = state.createFrameBuilder(8, 2)
    const cursor = { style, visible: true, x: 1, y: 0 }
    readyFrame({ ...options, cursor })
    expect(builder.cellData[16 + CellOffset.Meta]! & CellFlag.Cursor).toBe(CellFlag.Cursor)
    expect(builder.cellData[16 + CellOffset.Meta + 2]).toBe(zigFrameCursorStyles.indexOf(style))
    expectNativeRecords(builder)
  })

  it('retains clean rows, reports changed ranges, and refreshes memory views after growth', async () => {
    runtime = await GhosttyRuntime.create()
    const terminal = runtime.createTerminal({ columns: 12, rows: 3 })
    const state = runtime.createRenderState(terminal)
    terminal.write('firstX\r\nsecond')
    state.update()
    builder = state.createFrameBuilder(12, 3)
    readyFrame()
    state.acknowledge()
    const before = builder.glyphData.slice()
    const reconstructedCells = builder.cellData.slice()
    const reconstructedGlyphs = builder.glyphData.slice()
    runtime.exports.memory.grow(1)
    terminal.write('\x1b[2;6H\x1b[31mX')
    state.update()
    readyFrame({ ...options, full: false })
    expect(builder.changedRanges()).toEqual([
      {
        row: 1,
        cell: { byteOffset: (12 + 5) * 64, byteLength: 64 },
        glyph: { byteOffset: (12 + 5) * 96, byteLength: 96 },
      },
    ])
    for (const update of builder.changedRanges()) {
      const cellStart = update.cell.byteOffset / 4
      const glyphStart = update.glyph.byteOffset / 4
      reconstructedCells.set(
        builder.cellData.subarray(cellStart, cellStart + update.cell.byteLength / 4),
        cellStart,
      )
      reconstructedGlyphs.set(
        builder.glyphData.subarray(glyphStart, glyphStart + update.glyph.byteLength / 4),
        glyphStart,
      )
    }
    expect(reconstructedCells).toEqual(builder.cellData)
    expect(reconstructedGlyphs).toEqual(builder.glyphData)
    expect(builder.glyphData.slice(0, 12 * 24)).toEqual(before.slice(0, 12 * 24))
    state.acknowledge()
    state.update()
    expect(builder.build({ ...options, full: false })).toBe(0)
    expect(builder.changedRanges()).toEqual([])
    readyFrame({ ...options, full: false, overlayRows: new Set([2]) })
    expect(builder.changedRanges()).toEqual([
      {
        row: 2,
        cell: { byteOffset: 2 * 12 * 64, byteLength: 0 },
        glyph: { byteOffset: 2 * 12 * 96, byteLength: 0 },
      },
    ])
  })

  it.each([0, 1])(
    'reports concealed text changes in logical row %s without GPU uploads',
    async (row) => {
      runtime = await GhosttyRuntime.create()
      const terminal = runtime.createTerminal({ columns: 8, rows: 2 })
      const state = runtime.createRenderState(terminal)
      const position = `\x1b[${row + 1};1H`
      terminal.write(`\x1b[?25l${position}\x1b[8mA${position}`)
      state.update()
      builder = state.createFrameBuilder(8, 2)
      readyFrame()
      expect(state.readTextRows({ rows: new Set([row]) })[0]!.cells[0]).toBe('A')
      const previousCells = builder.cellData.slice()
      const previousGlyphs = builder.glyphData.slice()
      state.acknowledge()

      terminal.write(`B${position}`)
      state.update()
      expect(state.readRows({ dirtyOnly: true }).map((value) => value.y)).toEqual([row])
      expect(state.readTextRows({ rows: new Set([row]) })[0]!.cells[0]).toBe('B')
      readyFrame({ ...options, full: false })
      expect(builder.cellData).toEqual(previousCells)
      expect(builder.glyphData).toEqual(previousGlyphs)
      expect(builder.changedRanges()).toEqual([
        {
          row,
          cell: { byteOffset: row * 8 * 64, byteLength: 0 },
          glyph: { byteOffset: row * 8 * 96, byteLength: 0 },
        },
      ])
    },
  )

  it('preserves changed cell bytes through a new-glyph retry', async () => {
    runtime = await GhosttyRuntime.create()
    const terminal = runtime.createTerminal({ columns: 8, rows: 2 })
    const state = runtime.createRenderState(terminal)
    terminal.write('old')
    state.update()
    builder = state.createFrameBuilder(8, 2)
    readyFrame()
    state.acknowledge()
    terminal.write('\x1b[2;1H\x1b[31mX')
    state.update()
    const uploaded = uploadedRecords(builder)
    expect(builder.build({ ...options, full: false })).toBe(2)
    expect(builder.missingGlyphs.map((key) => builder!.glyphInput(key).text)).toContain('X')
    for (const key of builder.missingGlyphs) builder.registerGlyph(key, glyph)
    expect(builder.build({ ...options, full: false })).toBe(0)
    uploaded.apply()
    uploaded.expectCurrent()
    // The retry uploads the one changed cell, not every dirty row.
    expect(uploadedBytes(builder)).toBe(64 + 96)
    expectNativeRecords(builder)
  })

  it.each([false, true])(
    'keeps unregistered glyphs pending across partial registrations with stableRows=%s',
    async (stableRows) => {
      runtime = await GhosttyRuntime.create()
      const terminal = runtime.createTerminal({ columns: 8, rows: 3 })
      const state = runtime.createRenderState(terminal)
      terminal.write('\x1b[?25la0\r\na1\r\na2')
      state.update()
      builder = state.createFrameBuilder(8, 3)
      readyFrame({ ...options, stableRows })
      state.acknowledge()
      // The first scroll switches to the row ring, which rewrites every record once.
      terminal.write('\r\na0')
      state.update()
      readyFrame({ ...options, stableRows, full: false })
      state.acknowledge()
      terminal.write('\r\nXY')
      state.update()
      const uploaded = uploadedRecords(builder)
      const frameOptions = { ...options, stableRows, full: false }
      expect(builder.build(frameOptions)).toBe(2)
      const texts = () => builder!.missingGlyphs.map((key) => builder!.glyphInput(key).text)
      expect(texts().toSorted()).toEqual(['X', 'Y'])
      const missingY = builder.missingGlyphs.find((key) => builder!.glyphInput(key).text === 'Y')
      for (const key of builder.missingGlyphs) {
        if (key !== missingY) builder.registerGlyph(key, glyph)
      }
      expect(builder.build(frameOptions)).toBe(2)
      expect(texts()).toEqual(['Y'])
      for (const key of builder.missingGlyphs) builder.registerGlyph(key, glyph)
      expect(builder.build(frameOptions)).toBe(0)
      uploaded.apply()
      uploaded.expectCurrent()
      expect(uploadedBytes(builder)).toBeLessThan(3 * 8 * (64 + 96))
      const glyphs = visibleGlyphs(builder)
      const cells = builder.cellData.slice()
      const glyphData = builder.glyphData.slice()
      const rowOffset = builder.rowOffset
      builder.dispose()
      builder = state.createFrameBuilder(8, 3)
      readyFrame()
      expect(visibleGlyphs(builder)).toBe(glyphs)
      if (stableRows && rowOffset !== 0) return
      expect(cells).toEqual(builder.cellData)
      expect(glyphData).toEqual(builder.glyphData)
    },
  )

  it('delivers ranges built before a deferred-glyph rebuild in the same frame', async () => {
    runtime = await GhosttyRuntime.create()
    const terminal = runtime.createTerminal({ columns: 8, rows: 3 })
    const state = runtime.createRenderState(terminal)
    terminal.write('\x1b[?25la0\r\nXY')
    state.update()
    builder = state.createFrameBuilder(8, 3)
    expect(builder.build(options)).toBe(2)
    for (const key of builder.missingGlyphs) {
      if (builder.glyphInput(key).text === 'Y') builder.deferGlyph(key)
      else builder.registerGlyph(key, glyph)
    }
    expect(builder.build(options)).toBe(0)
    expect(builder.hasDeferredGlyphs).toBe(true)
    state.acknowledge()
    terminal.write('\x1b[1;1H\x1b[31ma')
    state.update()
    const uploaded = uploadedRecords(builder)
    const frameOptions = { ...options, full: false }
    expect(builder.build(frameOptions)).toBe(0)
    expect(builder.retryDeferredGlyphs()).toBe(true)
    expect(builder.build(frameOptions)).toBe(2)
    for (const key of builder.missingGlyphs) builder.registerGlyph(key, glyph)
    expect(builder.build(frameOptions)).toBe(0)
    uploaded.apply()
    uploaded.expectCurrent()
    expect(builder.changedRanges().map((range) => range.row)).toEqual(
      expect.arrayContaining([0, 1]),
    )
  })

  it('uploads only the new row when a scrolled frame retries a missing glyph', async () => {
    runtime = await GhosttyRuntime.create()
    const terminal = runtime.createTerminal({ columns: 8, rows: 4 })
    const state = runtime.createRenderState(terminal)
    terminal.write('\x1b[?25la0\r\na1\r\na2\r\na3')
    state.update()
    builder = state.createFrameBuilder(8, 4)
    readyFrame({ ...options, stableRows: true })
    state.acknowledge()
    // The first scroll switches to the row ring, which rewrites every record once.
    terminal.write('\r\na0')
    state.update()
    readyFrame({ ...options, stableRows: true, full: false })
    state.acknowledge()
    for (const line of ['\r\n界Z', '\r\né', '\r\nq']) {
      terminal.write(line)
      state.update()
      const uploaded = uploadedRecords(builder)
      const frameOptions = { ...options, stableRows: true, full: false }
      expect(builder.build(frameOptions)).toBe(2)
      for (const key of builder.missingGlyphs) builder.registerGlyph(key, glyph)
      expect(builder.build(frameOptions)).toBe(0)
      uploaded.apply()
      uploaded.expectCurrent()
      expect(builder.changedRanges().map((range) => range.row)).toEqual([0, 1, 2, 3])
      expect(uploadedBytes(builder)).toBeLessThanOrEqual(8 * (64 + 96))
      expectNativeRecords(builder)
      state.acknowledge()
    }
  })

  it('retains clean wide Unicode while another row changes', async () => {
    runtime = await GhosttyRuntime.create()
    const terminal = runtime.createTerminal({ columns: 12, rows: 3 })
    const state = runtime.createRenderState(terminal)
    terminal.write('界')
    state.update()
    builder = state.createFrameBuilder(12, 3)
    readyFrame()
    const firstRow = builder.glyphData.slice(0, 12 * 24)
    state.acknowledge()
    terminal.write('\x1b[2;1HAScii')
    state.update()
    const uploaded = uploadedRecords(builder)
    readyFrame({ ...options, full: false })
    uploaded.apply()
    uploaded.expectCurrent()
    expect(builder.glyphData.slice(0, 12 * 24)).toEqual(firstRow)
    expect(
      builder
        .changedRanges()
        .filter((range) => range.cell.byteLength || range.glyph.byteLength)
        .map((range) => range.row),
    ).toEqual([1])
    expect(uploadedBytes(builder)).toBeLessThanOrEqual(5 * (64 + 96))
  })

  it('rerasterizes symbols when neighbor changes alter their available width', async () => {
    runtime = await GhosttyRuntime.create()
    const terminal = runtime.createTerminal({ columns: 4, rows: 1 })
    const state = runtime.createRenderState(terminal)
    terminal.write('\x1b[?25l')
    state.update()
    builder = state.createFrameBuilder(4, 1)
    expect(builder.build(options)).toBe(2)
    expect(
      builder.missingGlyphs
        .map((key) => builder!.glyphInput(key))
        .filter((input) => input.text === '')
        .map((input) => input.constraintWidth),
    ).toEqual([2])
    for (const key of builder.missingGlyphs) builder.registerGlyph(key, glyph)
    expect(builder.build(options)).toBe(0)
    state.acknowledge()

    terminal.write('\x1b[1;2Hz')
    state.update()
    expect(builder.build({ ...options, full: false })).toBe(2)
    expect(
      builder.missingGlyphs
        .map((key) => builder!.glyphInput(key))
        .filter((input) => input.text === '')
        .map((input) => input.constraintWidth),
    ).toEqual([1])
  })
})

function expectGlyphDescriptors(
  frame: ZigFrameBuilder,
  inputs: readonly GlyphRasterizationInput[],
) {
  const descriptors = frame.missingGlyphs.map((key) => inputIdentity(frame.glyphInput(key)))
  expect([...new Set(descriptors)]).toEqual([...new Set(inputs.map(inputIdentity))])
}

describe('WASM Unicode descriptors and native records', () => {
  it.each(['color', 'grayscale'] as const)(
    'packs cold %s brush variants in viewport order',
    async (kind) => {
      runtime = await GhosttyRuntime.create()
      const terminal = runtime.createTerminal({ columns: 4, rows: 1 })
      const state = runtime.createRenderState(terminal)
      terminal.write(
        '\x1b[?25l\x1b[38;2;255;0;0mA\x1b[38;2;0;255;0mA\x1b[38;2;255;0;0mB\x1b[38;2;0;255;0mB',
      )
      state.update()
      builder = state.createFrameBuilder(4, 1)
      const frameOptions = { ...options, theme: { ...options.theme, minimumContrast: 1 } }
      const rasterizer: GlyphRasterizer = {
        rasterize(input) {
          const height = input.text === 'A' ? 3 : 1
          const channels = kind === 'color' ? 4 : 1
          const pixels = new Uint8Array(2 * height * channels).fill(255)
          if (kind === 'color') {
            for (let offset = 0; offset < pixels.length; offset += 4)
              pixels.set([input.foreground.r, input.foreground.g, input.foreground.b, 255], offset)
          }
          return { width: 2, height, offsetX: 0, offsetY: 0, pixels, kind }
        },
      }
      const atlasOptions = { pageWidth: 4, pageHeight: 4, padding: 0, maxLayersPerKind: 1 }
      const nativeAtlas = new GlyphAtlas(atlasOptions)
      expect(builder.build(frameOptions)).toBe(2)
      expect(
        builder.missingGlyphs.map((key) => {
          const input = builder!.glyphInput(key)
          return [input.text, input.foreground]
        }),
      ).toEqual([
        ['A', { r: 255, g: 0, b: 0 }],
        ['A', { r: 0, g: 255, b: 0 }],
        ['B', { r: 255, g: 0, b: 0 }],
        ['B', { r: 0, g: 255, b: 0 }],
      ])
      const builds = vi.spyOn(builder, 'build')
      const retries = vi.spyOn(builder, 'retryMissing')
      expect(buildZigFrame(builder, nativeAtlas, rasterizer, frameOptions)).toBe(0)
      // The retry finishes the queued cells in place instead of building the frame again.
      expect(builds.mock.results.map((result) => result.value)).toEqual([2])
      expect(retries.mock.results.map((result) => result.value)).toEqual([0])
      expect(builder.missingGlyphs).toEqual([])
      expect(nativeAtlas.pageCount).toBe(1)
      expect(nativeAtlas.evictionCount).toBe(0)
      expect(nativeAtlas.cacheMissCount).toBe(kind === 'color' ? 4 : 2)
      expectNativeRecords(builder)
      state.acknowledge()
      if (kind === 'color') return
      const descriptors = builder.glyphCount
      for (let index = 0; index < 64; index += 1) {
        terminal.write(`\x1b[1;1H\x1b[38;2;${index};91;173mAABB`)
        state.update()
        expect(
          buildZigFrame(builder, nativeAtlas, rasterizer, { ...frameOptions, full: false }),
        ).toBe(0)
        expect(builder.missingGlyphs).toEqual([])
        expect(builder.glyphCount).toBe(descriptors)
        expect(builder.glyphIndexRebuilds).toBe(0)
        expect(nativeAtlas.cacheMissCount).toBe(2)
        expect(nativeAtlas.evictionCount).toBe(0)
        expectNativeRecords(builder)
        state.acknowledge()
      }
    },
  )

  it.each(
    zigUnicodeFixtures
      .concat(zigGlyphCollisionFixtures)
      .flatMap((fixture) =>
        (['grayscale', 'color'] as const).map((kind) => ({ ...fixture, kind })),
      ),
  )('matches distinct $kind atlas records for $name', async ({ content, kind }) => {
    runtime = await GhosttyRuntime.create()
    const terminal = runtime.createTerminal({ columns: 40, rows: 3 })
    const state = runtime.createRenderState(terminal)
    terminal.write(`\x1b[?25l\x1b[?2027h${content}`)
    state.update()
    builder = state.createFrameBuilder(40, 3)
    const frameOptions = { ...options, theme: { ...options.theme, minimumContrast: 4.5 } }
    const registered = fixtureGlyphs(kind)
    const expected = expectedGlyphs(state.readRows(), frameOptions.theme)
    expect(expected.length).toBeGreaterThan(0)
    expect(builder.build(frameOptions)).toBe(2)
    expectGlyphDescriptors(
      builder,
      expected.map(({ input }) => input),
    )
    let status = 2
    for (let attempt = 0; attempt < 3 && status === 2; attempt += 1) {
      const keys = [...builder.missingGlyphs]
      expect(new Set(keys).size).toBe(keys.length)
      for (const key of keys) {
        const input = builder.glyphInput(key)
        builder.registerGlyph(key, registered.resolveInput(input))
      }
      status = builder.build(frameOptions)
    }
    expect(status).toBe(0)
    expectNativeRecords(builder)
    expect(builder.missingGlyphs).toEqual([])
    expect(registered.glyphs.size).toBe(
      new Set(expected.map(({ input }) => registered.identityOf(input))).size,
    )
    for (const { x, y, input } of expected) {
      const atlasGlyph = registered.glyphs.get(registered.identityOf(input))
      expect(atlasGlyph, inputIdentity(input)).toBeDefined()
      const offset = (y * 40 + x) * 24
      const record = builder.glyphData.subarray(offset, offset + 24)
      expect(record.slice(0, 4)).toEqual(
        new Float32Array([
          x * 8 + atlasGlyph!.offsetX,
          y * 16 + atlasGlyph!.offsetY,
          atlasGlyph!.width,
          atlasGlyph!.height,
        ]),
      )
      expect(record.slice(8, 12)).toEqual(
        new Float32Array([
          atlasGlyph!.x / atlasGlyph!.atlasWidth,
          atlasGlyph!.y / atlasGlyph!.atlasHeight,
          (atlasGlyph!.x + atlasGlyph!.width) / atlasGlyph!.atlasWidth,
          (atlasGlyph!.y + atlasGlyph!.height) / atlasGlyph!.atlasHeight,
        ]),
      )
      expect(record[GlyphOffset.Meta]).toBe(GlyphFlag.Glyph)
      expect(record.slice(20, 23)).toEqual(
        new Float32Array([atlasGlyph!.layer, atlasGlyph!.generation, kind === 'color' ? 1 : 0]),
      )
      if (input.cellSpan === 2)
        expect(builder.glyphData.slice(offset + 24, offset + 48)).toEqual(new Float32Array(24))
    }
  })

  it.each(['AÁŁ', 'e é è ȩ́'])(
    'rejects aliased descriptors for %s using the independent styled reader',
    async (content) => {
      runtime = await GhosttyRuntime.create()
      const terminal = runtime.createTerminal({ columns: 12, rows: 1 })
      const state = runtime.createRenderState(terminal)
      terminal.write(`\x1b[?25l${content}`)
      state.update()
      builder = state.createFrameBuilder(12, 1)
      expect(builder.build(options)).toBe(2)
      const expected = expectedGlyphs(state.readRows(), options.theme).map(({ input }) => input)
      expectGlyphDescriptors(builder, expected)
      const glyphInput = builder.glyphInput.bind(builder)
      vi.spyOn(builder, 'glyphInput').mockImplementation((key) => {
        const input = glyphInput(key)
        return { ...input, text: String.fromCodePoint(input.text.codePointAt(0)! & 0x7f) }
      })
      expect(() => expectGlyphDescriptors(builder!, expected)).toThrow()
    },
  )

  it.each(zigFrameCursorStyles.flatMap((style) => [0, 1].map((x) => ({ style, x }))))(
    'encodes selection and $style cursor on CJK column $x',
    async ({ style, x }) => {
      runtime = await GhosttyRuntime.create()
      const terminal = runtime.createTerminal({ columns: 12, rows: 2 })
      const state = runtime.createRenderState(terminal)
      terminal.write('界é👩‍💻')
      expect(terminal.selectAll()).toBe(true)
      state.update()
      expect(state.readRows()[0]!.cells.some((cell) => cell.selected)).toBe(true)
      builder = state.createFrameBuilder(12, 2)
      const cursor = { style, visible: true, x, y: 0 }
      readyFrame({ ...options, cursor })
      expect(builder.cellData[x * 16 + CellOffset.Meta]! & CellFlag.Cursor).toBe(CellFlag.Cursor)
      expect(builder.cellData[x * 16 + CellOffset.Meta + 2]).toBe(
        zigFrameCursorStyles.indexOf(style),
      )
      expect(builder.cellData[CellOffset.Background + 3]).toBe(1)
      expect(builder.glyphData[24 + GlyphOffset.Meta]! & GlyphFlag.Glyph).toBe(0)
      expectNativeRecords(builder)
    },
  )

  it('keeps grayscale descriptor count and WASM memory flat while rotating truecolor brushes', async () => {
    runtime = await GhosttyRuntime.create()
    const terminal = runtime.createTerminal({ columns: 4, rows: 2 })
    const state = runtime.createRenderState(terminal)
    terminal.write('\x1b[?25lA')
    state.update()
    builder = state.createFrameBuilder(4, 2)
    readyFrame()
    state.acknowledge()
    let warmedBytes = 0
    for (let index = 0; index < 2048; index += 1) {
      const red = index & 255
      const green = (index >>> 8) & 255
      const blue = (index * 17) & 255
      terminal.write(`\x1b[1;1H\x1b[38;2;${red};${green};${blue}mA`)
      state.update()
      expect(builder.build({ ...options, full: false })).toBe(0)
      expect(builder.missingGlyphs).toEqual([])
      expect(builder.glyphCount).toBe(1)
      expect(builder.glyphIndexRebuilds).toBe(0)
      state.acknowledge()
      if (index === 1023) warmedBytes = runtime.memory.bytes.byteLength
    }
    expect(runtime.memory.bytes.byteLength).toBe(warmedBytes)
    expectNativeRecords(builder)
  })

  it('bounds brush-sensitive color descriptors and recovers full native bytes after rebuilding the index', async () => {
    runtime = await GhosttyRuntime.create()
    const terminal = runtime.createTerminal({ columns: 2, rows: 2 })
    const state = runtime.createRenderState(terminal)
    terminal.write('\x1b[?25lM\x1b[2;1H_')
    state.update()
    builder = state.createFrameBuilder(2, 2)
    const registered = fixtureGlyphs('color')
    for (let index = 0; index < 512; index += 1) {
      terminal.write(`\x1b[1;1H\x1b[38;2;${index & 255};${index >>> 8};91mM`)
      state.update()
      const frameOptions = { ...options, full: index === 0 }
      expect(builder.build(frameOptions)).toBe(2)
      let status = 2
      for (let attempt = 0; attempt < 3 && status === 2; attempt += 1) {
        for (const key of builder.missingGlyphs)
          builder.registerGlyph(key, registered.resolveInput(builder.glyphInput(key)))
        status = builder.build(frameOptions)
      }
      expect(status).toBe(0)
      expectNativeRecords(builder)
      expect(builder.glyphCount).toBeLessThanOrEqual(2 * 2 * 8)
      state.acknowledge()
    }
    expect(builder.glyphIndexRebuilds).toBeGreaterThan(0)
    expectNativeRecords(builder)
  })

  it('deduplicates repeated misses while growing beyond 128 Unicode keys and refreshing memory views', async () => {
    runtime = await GhosttyRuntime.create()
    const terminal = runtime.createTerminal({ columns: 40, rows: 10 })
    const state = runtime.createRenderState(terminal)
    const texts = Array.from({ length: 180 }, (_, index) => String.fromCodePoint(0x4e00 + index))
    terminal.write(`\x1b[?25l${texts.concat(texts).join('')}`)
    state.update()
    builder = state.createFrameBuilder(40, 10)
    expect(builder.build(options)).toBe(2)
    const keys = [...builder.missingGlyphs]
    expect(keys).toHaveLength(180)
    expect(new Set(keys).size).toBe(180)
    expect(keys.map((key) => builder!.glyphInput(key).text).sort()).toEqual(texts.sort())
    const registered = fixtureGlyphs('grayscale')
    for (const key of keys.slice(0, 90))
      builder.registerGlyph(key, registered.resolveInput(builder.glyphInput(key)))
    runtime.exports.memory.grow(1)
    for (const key of keys.slice(90))
      builder.registerGlyph(key, registered.resolveInput(builder.glyphInput(key)))
    expect(builder.build(options)).toBe(0)
    expectNativeRecords(builder)
    state.acknowledge()
    terminal.write('\x1b[1;1H\x1b[?2027hé👩‍💻')
    state.update()
    expect(builder.build({ ...options, full: false })).toBe(2)
    expect(builder.missingGlyphs.map((key) => builder!.glyphInput(key).text)).toEqual(
      expect.arrayContaining(['é', '👩‍💻']),
    )
    for (const key of builder.missingGlyphs)
      builder.registerGlyph(key, registered.resolveInput(builder.glyphInput(key)))
    expect(builder.build({ ...options, full: false })).toBe(0)
    expectNativeRecords(builder)
  })

  it('preserves wide and grapheme row damage through multiple missing-glyph retries', async () => {
    runtime = await GhosttyRuntime.create()
    const terminal = runtime.createTerminal({ columns: 12, rows: 3 })
    const state = runtime.createRenderState(terminal)
    terminal.write('old\r\nuntouched\r\nlast')
    state.update()
    builder = state.createFrameBuilder(12, 3)
    readyFrame()
    state.acknowledge()
    const before = builder.glyphData.slice()
    const uploaded = uploadedRecords(builder)
    terminal.write('\x1b[?2027h\x1b[1;1H\x1b[31;44m界é👩‍💻')
    state.update()
    const frameOptions = { ...options, full: false }
    expect(builder.build(frameOptions)).toBe(2)
    const keys = [...builder.missingGlyphs]
    const inputs = keys.map((key) => builder!.glyphInput(key))
    expect(inputs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ text: '界', cellSpan: 2 }),
        expect.objectContaining({ text: 'é', cellSpan: 1 }),
        expect.objectContaining({ text: '👩‍💻', cellSpan: 2 }),
      ]),
    )
    builder.registerGlyph(keys[0]!, glyph)
    expect(builder.build(frameOptions)).toBe(2)
    expect(builder.missingGlyphs).not.toContain(keys[0])
    for (const key of builder.missingGlyphs) builder.registerGlyph(key, glyph)
    expect(builder.build(frameOptions)).toBe(0)
    uploaded.apply()
    uploaded.expectCurrent()
    // Row 2 only lost the hidden cursor, so its records stay put.
    expect(
      builder
        .changedRanges()
        .filter((range) => range.cell.byteLength || range.glyph.byteLength)
        .map((range) => range.row),
    ).toEqual([0])
    expect(builder.glyphData.slice(12 * 24)).toEqual(before.slice(12 * 24))
    expectNativeRecords(builder)
  })
})

describe('WASM frame ownership and row bounds', () => {
  it.each([true, false])('ignores overlay rows outside the mask (full=%s)', async (full) => {
    runtime = await GhosttyRuntime.create()
    const terminal = runtime.createTerminal({ columns: 8, rows: 2 })
    const state = runtime.createRenderState(terminal)
    state.update()
    const memory = runtime.memory
    const allocate = memory.allocate.bind(memory)
    const free = memory.free.bind(memory)
    let maskBase = 0
    let allocations = 0
    vi.spyOn(memory, 'allocate').mockImplementation((length) => {
      allocations += 1
      if (allocations !== 6) return allocate(length)
      // Keep both mask-boundary canaries inside a test-owned allocation.
      maskBase = allocate(length + 2)
      return maskBase + 1
    })
    vi.spyOn(memory, 'free').mockImplementation((pointer, length) => {
      if (pointer === maskBase + 1) return free(maskBase, length + 2)
      free(pointer, length)
    })
    builder = state.createFrameBuilder(8, 2)
    const mask = maskBase + 1
    const canary = memory.allocate(1024)
    try {
      memory.bytes[mask - 1] = 173
      memory.bytes[mask + 2] = 173
      memory.bytes.fill(173, canary, canary + 1024)
      readyFrame({ ...options, full, overlayRows: new Set([-1, 0, 2, canary - mask + 999]) })
      expect(memory.bytes[mask - 1]).toBe(173)
      expect(memory.bytes[mask + 2]).toBe(173)
      expect(runtime.memory.bytes.slice(canary, canary + 1024)).toEqual(
        new Uint8Array(1024).fill(173),
      )
      expect(runtime.memory.bytes[mask]).toBe(1)
    } finally {
      runtime.memory.free(canary, 1024)
    }
  })

  it.each(['builder', 'state', 'runtime'] as const)(
    'rejects every operation after %s disposal',
    async (owner) => {
      runtime = await GhosttyRuntime.create()
      const terminal = runtime.createTerminal({ columns: 8, rows: 2 })
      const state = runtime.createRenderState(terminal)
      state.update()
      const allocate = vi.spyOn(runtime.memory, 'allocate')
      const createIndex = vi.spyOn(runtime.bridgeFunctions, 'bridge_create_glyph_index')
      const freeIndex = vi.spyOn(runtime.bridgeFunctions, 'bridge_destroy_glyph_index')
      builder = state.createFrameBuilder(8, 2)
      const expectedFrees = allocate.mock.calls.map(([length], index) => [
        allocate.mock.results[index]!.value as number,
        length,
      ])
      expect(expectedFrees).toHaveLength(7)
      const free = vi.spyOn(runtime.memory, 'free')
      if (owner === 'builder') builder.dispose()
      if (owner === 'state') state.dispose()
      if (owner === 'runtime') runtime.dispose()
      if (owner !== 'builder') free.mockClear()
      const operations = [
        () => builder!.cellData,
        () => builder!.glyphData,
        () => builder!.missingGlyphs,
        () => builder!.glyphCount,
        () => builder!.glyphIndexRebuilds,
        () => builder!.glyphInput(0),
        () => builder!.changedRanges(),
        () => builder!.build(options),
        () => builder!.registerGlyph(65, glyph),
        () => builder!.clearGlyphs(),
      ]
      for (const operation of operations) expect(operation).toThrow(/disposed/)
      builder.dispose()
      expect(free.mock.calls).toEqual(expectedFrees)
      expect(freeIndex.mock.calls).toEqual([[createIndex.mock.results[0]!.value]])
      free.mockClear()
      freeIndex.mockClear()
      builder.dispose()
      expect(free).not.toHaveBeenCalled()
      expect(freeIndex).not.toHaveBeenCalled()
    },
  )

  it.each([2, 3, 4, 5, 6, 7])(
    'frees partial allocations when allocation %s fails',
    async (failure) => {
      runtime = await GhosttyRuntime.create()
      const terminal = runtime.createTerminal({ columns: 8, rows: 2 })
      const state = runtime.createRenderState(terminal)
      const memory = runtime.memory
      const allocations: { pointer: number; length: number }[] = []
      const allocate = memory.allocate.bind(memory)
      const injected = createGhosttyError('ghostty_wasm_alloc', 'Injected allocation failure')
      const spy = vi.spyOn(memory, 'allocate').mockImplementation((length) => {
        if (allocations.length === failure - 1) throw injected
        const pointer = allocate(length)
        allocations.push({ pointer, length })
        return pointer
      })
      const free = vi.spyOn(memory, 'free')
      const createIndex = vi.spyOn(runtime.bridgeFunctions, 'bridge_create_glyph_index')
      const freeIndex = vi.spyOn(runtime.bridgeFunctions, 'bridge_destroy_glyph_index')
      expect(() => state.createFrameBuilder(8, 2)).toThrow(injected)
      expect(free.mock.calls).toEqual(allocations.map(({ pointer, length }) => [pointer, length]))
      expect(freeIndex.mock.calls).toEqual(createIndex.mock.results.map(({ value }) => [value]))
      spy.mockRestore()
      builder = state.createFrameBuilder(8, 2)
      state.update()
      readyFrame()
    },
  )
})

describe('atlas pressure', () => {
  const rasterizer: GlyphRasterizer = {
    rasterize: (input) =>
      input.text === ' '
        ? undefined
        : { ...bitmap, width: 4, height: 4, pixels: new Uint8Array(16).fill(255) },
  }

  it.each([
    { stableRows: false, kind: 'grayscale' },
    { stableRows: true, kind: 'grayscale' },
    { stableRows: false, kind: 'color' },
    { stableRows: true, kind: 'color' },
  ] as const)(
    'keeps a clean visible $kind glyph resident during eviction, stableRows=$stableRows',
    async ({ stableRows, kind }) => {
      const rasterizer: GlyphRasterizer = {
        rasterize: () => ({
          ...bitmap,
          kind,
          width: 4,
          height: 4,
          pixels: new Uint8Array(16 * (kind === 'color' ? 4 : 1)).fill(255),
        }),
      }
      runtime = await GhosttyRuntime.create()
      const terminal = runtime.createTerminal({ columns: 2, rows: 2 })
      const state = runtime.createRenderState(terminal)
      builder = state.createFrameBuilder(2, 2)
      const atlas = new GlyphAtlas({ pageWidth: 4, pageHeight: 4, padding: 0, maxLayersPerKind: 2 })
      const frameOptions = { ...options, stableRows }
      terminal.write('\x1b[?25l\x1b[2;1HM')
      state.update()
      expect(buildZigFrame(builder, atlas, rasterizer, frameOptions)).toBe(0)
      state.acknowledge()
      frameOptions.full = false
      terminal.write('\r\nA')
      state.update()
      expect(buildZigFrame(builder, atlas, rasterizer, frameOptions)).toBe(0)
      state.acknowledge()
      expect(builder.stableRows).toBe(stableRows)
      const retainedOffset = builder.rowOffset * builder.columns * 24
      const retained = builder.glyphData.slice(retainedOffset, retainedOffset + 24)
      const clear = vi.spyOn(builder, 'clearGlyphs')
      const invalidate = vi.spyOn(atlas, 'invalidateAll')
      const insertions = vi.spyOn(atlas, 'tryGetOrInsert')
      frameOptions.full = false
      const changes = ['B', 'C', 'A'].concat(
        Array.from({ length: 128 }, (_, index) => String.fromCodePoint(0x100 + index)),
      )
      for (const text of changes) {
        insertions.mockClear()
        terminal.write(`\x1b[2;1H${text}`)
        state.update()
        expect(buildZigFrame(builder, atlas, rasterizer, frameOptions)).toBe(0)
        expect(builder.glyphData.slice(retainedOffset, retainedOffset + 24)).toEqual(retained)
        expect(atlas.cacheMissCount).toBe(atlas.evictionCount + 2)
        expect(builder.rowRebuilds).toBe(1)
        expect(insertions).toHaveBeenCalledTimes(1)
        state.acknowledge()
      }
      expect(clear).not.toHaveBeenCalled()
      expect(invalidate).not.toHaveBeenCalled()
    },
  )

  it('bounds an over-capacity visible set and restores deferred glyphs when space opens', async () => {
    runtime = await GhosttyRuntime.create()
    const terminal = runtime.createTerminal({ columns: 3, rows: 2 })
    const state = runtime.createRenderState(terminal)
    builder = state.createFrameBuilder(3, 2)
    const atlas = new GlyphAtlas({ pageWidth: 4, pageHeight: 4, padding: 0, maxLayersPerKind: 2 })
    const frameOptions = { ...options }
    terminal.write('\x1b[?25lAB\x1b[2;1HC')
    state.update()
    expect(buildZigFrame(builder, atlas, rasterizer, frameOptions)).toBe(0)
    expect(builder.glyphData[GlyphOffset.Meta]).toBe(GlyphFlag.Glyph)
    expect(builder.glyphData[24 + GlyphOffset.Meta]).toBe(GlyphFlag.Glyph)
    expect(builder.glyphData[3 * 24 + GlyphOffset.Meta]).toBe(0)
    state.acknowledge()
    frameOptions.full = false
    const invalidate = vi.spyOn(atlas, 'invalidateAll')
    for (let iteration = 0; iteration < 8; iteration += 1) {
      terminal.write('\x1b[2;1HC')
      state.update()
      expect(buildZigFrame(builder, atlas, rasterizer, frameOptions)).toBe(0)
      expect(atlas.evictionCount).toBe(0)
      state.acknowledge()
    }
    terminal.write('\x1b[1;1H ')
    state.update()
    expect(buildZigFrame(builder, atlas, rasterizer, frameOptions)).toBe(0)
    expect(builder.glyphData[3 * 24 + GlyphOffset.Meta]).toBe(GlyphFlag.Glyph)
    expect(atlas.evictionCount).toBe(1)
    expect(invalidate).not.toHaveBeenCalled()
  })
})

it('repairs a clean row through both native passes after an external page eviction', async () => {
  runtime = await GhosttyRuntime.create()
  const terminal = runtime.createTerminal({ columns: 2, rows: 2 })
  const state = runtime.createRenderState(terminal)
  builder = state.createFrameBuilder(2, 2)
  const atlas = new GlyphAtlas({ pageWidth: 4, pageHeight: 4, padding: 0, maxLayersPerKind: 2 })
  const rasterizer: GlyphRasterizer = {
    rasterize: () => ({ ...bitmap, width: 4, height: 4, pixels: new Uint8Array(16).fill(255) }),
  }
  terminal.write('\x1b[?25lM\x1b[2;1HA')
  state.update()
  expect(buildZigFrame(builder, atlas, rasterizer, { ...options })).toBe(0)
  const other = builder.glyphData.slice(2 * 24, 3 * 24)
  state.acknowledge()
  atlas.getOrInsert(
    'foreign',
    rasterizer.rasterize({
      cellSpan: 1,
      foreground: options.theme.foreground,
      italic: false,
      text: 'foreign',
      weight: 'normal',
    })!,
    -1,
  )
  expect(buildZigFrame(builder, atlas, rasterizer, { ...options, full: false })).toBe(0)
  expect(builder.glyphData[GlyphOffset.Meta]).toBe(GlyphFlag.Glyph)
  expect(builder.glyphData[GlyphOffset.Atlas + 1]).toBe(3)
  expect(builder.glyphData.slice(2 * 24, 3 * 24)).toEqual(other)
})

it.each([false, true])(
  'tracks blinking rows through reuse, scroll and erasure with stableRows=%s',
  async (stableRows) => {
    runtime = await GhosttyRuntime.create()
    const terminal = runtime.createTerminal({ columns: 8, rows: 3 })
    const state = runtime.createRenderState(terminal)
    terminal.write('\x1b[?25l\x1b[5;4mA\x1b[0m')
    state.update()
    builder = state.createFrameBuilder(8, 3)
    readyFrame({ ...options, stableRows })
    expect(builder.blinkingRows).toBe(1)
    expect(builder.glyphData[GlyphOffset.Meta]! & GlyphFlag.Blink).toBe(GlyphFlag.Blink)
    expect(builder.cellData[CellOffset.Meta]! & CellFlag.Blink).toBe(CellFlag.Blink)
    state.acknowledge()
    terminal.write('\r\nplain')
    state.update()
    readyFrame({ ...options, stableRows, full: false })
    expect(builder.blinkingRows).toBe(1)
    state.acknowledge()
    terminal.write('\r\nplain\r\nplain')
    state.update()
    readyFrame({ ...options, stableRows, full: false })
    expect(builder.blinkingRows).toBe(0)
    state.acknowledge()
    terminal.write('\x1b[H\x1b[5;4m \x1b[0m')
    state.update()
    readyFrame({ ...options, stableRows, full: false })
    expect(builder.blinkingRows).toBe(1)
    state.acknowledge()
    terminal.write('\x1b[H\x1b[0m\x1b[2K')
    state.update()
    readyFrame({ ...options, stableRows, full: false })
    expect(builder.blinkingRows).toBe(0)
  },
)
