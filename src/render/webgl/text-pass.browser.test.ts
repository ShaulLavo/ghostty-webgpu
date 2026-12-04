import { afterEach, expect, it, vi } from 'vitest'
import type { CellStyle, RenderCell, RenderRow } from '../../core/types.js'
import { GhosttyRuntime } from '../../core/runtime.js'
import type { ZigFrameOptions } from '../../core/zig-frame.js'
import { GlyphAtlas } from '../shared/atlas/atlas.js'
import type { GlyphBitmap, GlyphRasterizer } from '../shared/atlas/types.js'
import { canonicalRendererTheme } from '../shared/config.js'
import { createNativeTestState } from '../tests/native-state.js'
import { buildZigFrame } from '../shared/atlas/zig-glyphs.js'
import {
  defaultRendererTheme,
  type CursorState,
  type RendererTheme,
} from '../shared/instances/types.js'
import { WebGlTextPass } from './text-pass.js'

const cellSize = 16
const disposables: (() => void)[] = []

afterEach(() => {
  for (const dispose of disposables.splice(0).reverse()) dispose()
  vi.restoreAllMocks()
})

function createContext(width: number, height: number): WebGL2RenderingContext {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  document.body.append(canvas)
  const gl = canvas.getContext('webgl2', {
    alpha: true,
    antialias: false,
    depth: false,
    premultipliedAlpha: true,
    stencil: false,
  })
  if (!gl) throw new Error('WebGL2 context is unavailable')
  disposables.push(() => {
    canvas.remove()
    gl.getExtension('WEBGL_lose_context')?.loseContext()
  })
  return gl
}

function style(overrides: Partial<CellStyle>): CellStyle {
  return {
    blink: false,
    bold: false,
    faint: false,
    invisible: false,
    inverse: false,
    italic: false,
    overline: false,
    strikethrough: false,
    underline: 0,
    ...overrides,
  }
}

function cell(x: number, overrides: Partial<RenderCell> = {}): RenderCell {
  return { continuation: false, selected: false, text: '', x, ...overrides }
}

function row(y: number, cells: readonly RenderCell[]): RenderRow {
  return { cells, dirty: true, y }
}

const rasterizer: GlyphRasterizer = {
  rasterize(input) {
    if (input.text === ' ') return undefined
    const bitmap: GlyphBitmap = {
      height: cellSize,
      kind: 'grayscale',
      offsetX: 0,
      offsetY: 0,
      pixels: new Uint8Array(cellSize * cellSize).fill(255),
      width: cellSize,
    }
    if (input.text !== 'C') return bitmap
    const pixels = new Uint8Array(cellSize * cellSize * 4)
    for (let offset = 0; offset < pixels.length; offset += 4)
      pixels.set([200, 100, 50, 128], offset)
    return { ...bitmap, kind: 'color', pixels }
  },
}

async function createGrid(options: {
  atlas?: GlyphAtlas
  columns: number
  cursor?: CursorState
  renderRows: readonly RenderRow[]
  rows: number
  theme?: RendererTheme
}) {
  const width = options.columns * cellSize
  const height = options.rows * cellSize
  const gl = createContext(width, height)
  const atlas = options.atlas ?? new GlyphAtlas({ pageHeight: 128, pageWidth: 128 })
  const native = await createNativeTestState(options.columns, options.rows)
  native.writeRows(options.renderRows)
  native.state.update()
  const builder = native.state.createFrameBuilder(options.columns, options.rows)
  disposables.push(() => builder.dispose())
  const theme = canonicalRendererTheme(options.theme ?? defaultRendererTheme)
  const frameOptions = {
    cellHeight: cellSize,
    cellWidth: cellSize,
    theme,
    cursor: options.cursor,
    full: true,
    overlayRows: new Set<number>(),
  }
  expect(buildZigFrame(builder, atlas, rasterizer, frameOptions)).toBe(0)
  const updates = builder.changedRanges()
  const pass = new WebGlTextPass({
    atlasLayout: atlas.textureLayout,
    context: gl,
    height,
    instanceCount: options.columns * options.rows,
    width,
  })
  disposables.push(() => pass.destroy())
  pass.syncAtlas(atlas.consumeUploads())
  const uploadOperations = pass.uploadFrame(builder, updates)
  const pixels = pass.capturePixels()
  expect(gl.getError()).toBe(gl.NO_ERROR)
  return {
    atlas,
    gl,
    builder,
    native,
    frameOptions,
    pass,
    pixel(x: number, y: number) {
      const offset = (y * width + x) * 4
      return [...pixels.subarray(offset, offset + 4)]
    },
    pixels,
    theme,
    uploadOperations,
    width,
  }
}

function coveredPixels(
  pixels: Uint8Array,
  width: number,
  column: number,
  rowIndex: number,
): number {
  let covered = 0
  for (let y = rowIndex * cellSize; y < (rowIndex + 1) * cellSize; y += 1) {
    covered += coveredRowPixels(pixels, width, column * cellSize, y)
  }
  return covered
}

function coveredRowPixels(pixels: Uint8Array, width: number, left: number, y: number): number {
  let covered = 0
  for (let x = left; x < left + cellSize; x += 1) {
    if (pixels[(y * width + x) * 4 + 3]! > 0) covered += 1
  }
  return covered
}

it('renders transparent defaults, explicit backgrounds, inverse and selected cells', async () => {
  const grid = await createGrid({
    columns: 4,
    renderRows: [
      row(0, [cell(0), cell(1, { background: { r: 255, g: 0, b: 0 } })]),
      row(1, [
        cell(0, {
          foreground: { r: 0, g: 255, b: 0 },
          style: style({ inverse: true }),
        }),
        cell(1, { selected: true }),
        cell(2, { style: style({ invisible: true }), text: 'X' }),
      ]),
    ],
    rows: 2,
    theme: { ...defaultRendererTheme, selectionBackground: { r: 0, g: 0, b: 255 } },
  })
  expect(grid.pixel(8, 8)).toEqual([0, 0, 0, 0])
  expect(grid.pixel(24, 8)).toEqual([255, 0, 0, 255])
  expect(grid.pixel(8, 24)).toEqual([0, 255, 0, 255])
  expect(grid.pixel(24, 24)).toEqual([0, 0, 255, 255])
  expect(grid.pixel(40, 24)).toEqual([0, 0, 0, 0])
  expect(grid.uploadOperations).toBe(2)
})

it('samples grayscale and color texture arrays with premultiplied faint coverage', async () => {
  const atlas = new GlyphAtlas({ maxLayersPerKind: 2, pageHeight: 18, pageWidth: 18 })
  const grid = await createGrid({
    atlas,
    columns: 4,
    renderRows: [
      row(0, [
        cell(0, { foreground: { r: 20, g: 100, b: 200 }, text: 'X' }),
        cell(1, {
          foreground: { r: 20, g: 100, b: 200 },
          style: style({ faint: true }),
          text: 'Y',
        }),
        cell(2, { text: 'C' }),
        cell(3, { style: style({ faint: true }), text: 'C' }),
      ]),
    ],
    rows: 1,
  })
  expect(grid.atlas.pageCount).toBe(3)
  expect(grid.pixel(8, 8)).toEqual([20, 100, 200, 255])
  const faint = grid.pixel(24, 8)
  expect(faint.slice(0, 3)).toEqual([10, 50, 100])
  // Half coverage is 127.5 before unorm conversion; GL and Vulkan may round that tie either way.
  expect(faint[3]).toBeOneOf([127, 128])
  expect(grid.pixel(40, 8)).toEqual([100, 50, 25, 128])
  expect(grid.pixel(56, 8)).toEqual([50, 25, 13, 64])
  expect(grid.pass.atlasUploadOperations).toBe(3)
  expect(grid.pass.atlasUploadedBytes).toBeGreaterThan(0)
})

it('renders every underline style, other decorations, contrast and an outline cursor', async () => {
  const grid = await createGrid({
    columns: 8,
    cursor: { style: 'outline', visible: true, x: 7, y: 0 },
    renderRows: [
      row(
        0,
        [1, 2, 3, 4, 5]
          .map((underline, x) => cell(x, { style: style({ underline }) }))
          .concat([
            cell(5, { style: style({ strikethrough: true }) }),
            cell(6, { style: style({ overline: true }) }),
            cell(7),
          ]),
      ),
      row(1, [
        cell(0, {
          background: { r: 128, g: 128, b: 128 },
          foreground: { r: 128, g: 128, b: 128 },
          text: 'X',
        }),
      ]),
    ],
    rows: 2,
    theme: { ...defaultRendererTheme, minimumContrast: 7 },
  })
  const coverage = Array.from({ length: 8 }, (_, column) =>
    coveredPixels(grid.pixels, grid.width, column, 0),
  )
  expect(coverage.every((count) => count > 0)).toBe(true)
  expect(coverage[0]).toBe(cellSize)
  expect(coverage[1]).toBe(cellSize * 2)
  expect(coverage[3]).toBeLessThan(coverage[4]!)
  expect(coverage[4]).toBeLessThan(coverage[0]!)
  expect(grid.pixel(120, 8)[3]).toBe(0)
  expect(grid.pixel(112, 8)[3]).toBe(255)
  expect(grid.pixel(8, 24)).toEqual([0, 0, 0, 255])
})

it('renders explicit cursor text and updates one row without replacing the atlas on resize', async () => {
  const grid = await createGrid({
    columns: 2,
    cursor: { style: 'block', visible: true, x: 0, y: 0 },
    renderRows: [row(0, [cell(0, { text: 'X' })]), row(1, [cell(0)])],
    rows: 2,
    theme: {
      ...defaultRendererTheme,
      cursor: { r: 0, g: 255, b: 0 },
      cursorText: { r: 0, g: 0, b: 255 },
    },
  })
  expect(grid.pixel(8, 8)).toEqual([0, 0, 255, 255])
  grid.native.state.acknowledge()
  grid.native.terminal.write('\x1b[2;1H\x1b[48;2;255;0;0m ')
  grid.native.state.update()
  expect(
    buildZigFrame(grid.builder, grid.atlas, rasterizer, { ...grid.frameOptions, full: false }),
  ).toBe(0)
  expect(grid.pass.uploadFrame(grid.builder, grid.builder.changedRanges())).toBe(1)
  const updated = grid.pass.capturePixels()
  expect([...updated.subarray(8 * 4, 8 * 4 + 4)]).toEqual([0, 0, 255, 255])
  const rowOffset = (24 * grid.width + 8) * 4
  expect([...updated.subarray(rowOffset, rowOffset + 4)]).toEqual([255, 0, 0, 255])

  const atlasOperations = grid.pass.atlasUploadOperations
  grid.native.terminal.resize({ columns: 3, rows: 2 })
  grid.native.state.update()
  const resized = grid.native.state.createFrameBuilder(3, 2)
  disposables.push(() => resized.dispose())
  expect(buildZigFrame(resized, grid.atlas, rasterizer, grid.frameOptions)).toBe(0)
  const resizeUpdates = resized.changedRanges()
  grid.gl.canvas.width = cellSize * 3
  grid.pass.resize({ height: cellSize * 2, instanceCount: 6, width: cellSize * 3 })
  grid.pass.uploadFrame(resized, resizeUpdates)
  grid.gl.clearColor(0, 0, 0, 0)
  grid.gl.clear(grid.gl.COLOR_BUFFER_BIT)
  const resizedPixels = grid.pass.capturePixels()
  expect([...resizedPixels.subarray(8 * 4, 8 * 4 + 4)]).toEqual([0, 0, 255, 255])
  const resizedRowOffset = (24 * cellSize * 3 + 8) * 4
  expect([...resizedPixels.subarray(resizedRowOffset, resizedRowOffset + 4)]).toEqual([
    255, 0, 0, 255,
  ])
  expect(resizedPixels.length).toBe(cellSize * 3 * cellSize * 2 * 4)
  expect(grid.pass.atlasUploadOperations).toBe(atlasOperations)
  expect(grid.gl.getError()).toBe(grid.gl.NO_ERROR)
})

it('bounds cell and glyph draws through incremental growth, erasure and empty frames', async () => {
  const grid = await createGrid({
    columns: 4,
    renderRows: [row(0, [cell(0, { text: 'X' })])],
    rows: 2,
  })
  const draw = vi.spyOn(grid.gl, 'drawArraysInstanced')
  grid.pass.capturePixels()
  expect(draw.mock.calls.map((args) => args[3])).toEqual([1])
  grid.native.state.acknowledge()
  grid.native.terminal.write('\x1b[2;4H\x1b[48;2;255;0;0mY')
  grid.native.state.update()
  expect(
    buildZigFrame(grid.builder, grid.atlas, rasterizer, { ...grid.frameOptions, full: false }),
  ).toBe(0)
  grid.pass.syncAtlas(grid.atlas.consumeUploads())
  grid.pass.uploadFrame(grid.builder, grid.builder.changedRanges())
  draw.mockClear()
  const grown = grid.pass.capturePixels()
  expect(draw.mock.calls.map((args) => args[3])).toEqual([8, 8])
  expect(coveredPixels(grown, grid.width, 3, 1)).toBe(cellSize * cellSize)
  grid.native.state.acknowledge()
  grid.native.terminal.write('\x1b[2;1H\x1b[0m\x1b[2K')
  grid.native.state.update()
  expect(
    buildZigFrame(grid.builder, grid.atlas, rasterizer, { ...grid.frameOptions, full: false }),
  ).toBe(0)
  grid.pass.uploadFrame(grid.builder, grid.builder.changedRanges())
  draw.mockClear()
  const shrunk = grid.pass.capturePixels()
  expect(draw.mock.calls.map((args) => args[3])).toEqual([1])
  expect(shrunk).toEqual(grid.pixels)
  grid.native.state.acknowledge()
  grid.native.terminal.write('\x1b[1;1H\x1b[2K')
  grid.native.state.update()
  expect(
    buildZigFrame(grid.builder, grid.atlas, rasterizer, { ...grid.frameOptions, full: false }),
  ).toBe(0)
  grid.pass.uploadFrame(grid.builder, grid.builder.changedRanges())
  draw.mockClear()
  expect(grid.pass.capturePixels().every((byte) => byte === 0)).toBe(true)
  expect(draw).not.toHaveBeenCalled()
})

it('captures pixels without drawing to the canvas', async () => {
  const grid = await createGrid({
    columns: 2,
    renderRows: [row(0, [cell(0, { background: { r: 255, g: 0, b: 0 }, text: 'X' })])],
    rows: 1,
  })
  const gl = grid.gl
  gl.clearColor(0, 0, 1, 1)
  gl.clear(gl.COLOR_BUFFER_BIT)
  gl.clearColor(0, 0, 0, 0)
  expect(grid.pass.capturePixels()).toEqual(grid.pixels)
  const canvasPixel = new Uint8Array(4)
  gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, canvasPixel)
  expect([...canvasPixel]).toEqual([0, 0, 255, 255])
  expect(gl.getError()).toBe(gl.NO_ERROR)
})

it('resets draw extents when resizing discards the instance buffers', async () => {
  const grid = await createGrid({
    columns: 4,
    renderRows: [row(1, [cell(3, { background: { r: 255, g: 0, b: 0 }, text: 'X' })])],
    rows: 2,
  })
  const draw = vi.spyOn(grid.gl, 'drawArraysInstanced')
  grid.pass.resize({ width: grid.width, height: cellSize * 2, instanceCount: 8 })
  expect(grid.pass.capturePixels().every((byte) => byte === 0)).toBe(true)
  expect(draw).not.toHaveBeenCalled()
  grid.pass.uploadFrame(grid.builder, [
    {
      cell: { byteOffset: 7 * 64, byteLength: 64 },
      glyph: { byteOffset: 7 * 96, byteLength: 96 },
    },
  ])
  expect(grid.pass.capturePixels()).toEqual(grid.pixels)
  expect(draw.mock.calls.map((args) => args[3])).toEqual([8, 8])
})

it('leaves pixel upload state untouched when the atlas has no pending changes', async () => {
  const grid = await createGrid({
    columns: 1,
    renderRows: [row(0, [cell(0, { text: 'X' })])],
    rows: 1,
  })
  const pixelStore = vi.spyOn(grid.gl, 'pixelStorei')
  const bindBuffer = vi.spyOn(grid.gl, 'bindBuffer')
  const bindTexture = vi.spyOn(grid.gl, 'bindTexture')
  grid.pass.syncAtlas(grid.atlas.consumeUploads())
  expect(pixelStore).not.toHaveBeenCalled()
  expect(bindBuffer).not.toHaveBeenCalled()
  expect(bindTexture).not.toHaveBeenCalled()
})

it('releases partial initialization resources after an allocation failure', async () => {
  const gl = createContext(16, 16)
  const createProgram = vi.spyOn(gl, 'createProgram')
  const createShader = vi.spyOn(gl, 'createShader')
  const createBuffer = gl.createBuffer.bind(gl)
  vi.spyOn(gl, 'createBuffer')
    .mockImplementationOnce(createBuffer)
    .mockImplementationOnce(() => {
      throw new Error('WebGL resource allocation failed')
    })
  expect(
    () =>
      new WebGlTextPass({
        atlasLayout: { layerCount: 1, pageHeight: 16, pageWidth: 16 },
        context: gl,
        height: 16,
        instanceCount: 1,
        width: 16,
      }),
  ).toThrow('resource allocation failed')
  for (const result of createProgram.mock.results) {
    const program: unknown = result.value
    if (!(program instanceof WebGLProgram)) continue
    expect(gl.isProgram(program)).toBe(false)
  }
  for (const result of createShader.mock.results) {
    const shader: unknown = result.value
    if (!(shader instanceof WebGLShader)) continue
    expect(gl.isShader(shader)).toBe(false)
  }
  expect(gl.getError()).toBe(gl.NO_ERROR)
})

it('uploads native changed-range byte offsets into the matching GPU buffer regions', async () => {
  const grid = await createGrid({ columns: 4, renderRows: [], rows: 3 })
  const runtime = await GhosttyRuntime.create()
  disposables.push(() => runtime.dispose())
  const terminal = runtime.createTerminal({ columns: 4, rows: 3 })
  const state = runtime.createRenderState(terminal)
  const builder = state.createFrameBuilder(4, 3)
  disposables.push(() => builder.dispose())
  const options: ZigFrameOptions = {
    cellHeight: cellSize,
    cellWidth: cellSize,
    full: true,
    overlayRows: new Set(),
    theme: grid.theme,
  }
  terminal.write('\x1b[?25lA')
  state.update()
  expect(builder.build(options)).toBe(2)
  const bitmap = rasterizer.rasterize({
    cellSpan: 1,
    foreground: grid.theme.foreground,
    italic: false,
    text: 'A',
    weight: 'normal',
  })!
  const glyph = grid.atlas.getOrInsert('native-A', bitmap, 0).glyph
  expect(glyph).toBeDefined()
  expect(builder.missingGlyphs.map((key) => builder.glyphInput(key).text)).toEqual(['A'])
  for (const key of builder.missingGlyphs) builder.registerGlyph(key, glyph)
  expect(builder.build(options)).toBe(0)
  grid.pass.syncAtlas(grid.atlas.consumeUploads())
  expect(grid.pass.uploadFrame(builder, builder.changedRanges())).toBeGreaterThan(0)
  const before = grid.pass.capturePixels()
  state.acknowledge()
  terminal.write('\x1b[2;3H\x1b[31;44mA')
  state.update()
  expect(builder.build({ ...options, full: false })).toBe(0)
  const changes = builder.changedRanges()
  expect(changes).toEqual([
    {
      row: 0,
      cell: { byteOffset: 0, byteLength: 0 },
      glyph: { byteOffset: 0, byteLength: 0 },
    },
    {
      row: 1,
      cell: { byteOffset: 6 * 64, byteLength: 64 },
      glyph: { byteOffset: 6 * 96, byteLength: 96 },
    },
  ])
  const bindBuffer = vi.spyOn(grid.gl, 'bindBuffer')
  const bufferSubData = vi.spyOn(grid.gl, 'bufferSubData')
  expect(grid.pass.uploadFrame(builder, changes)).toBe(2)
  expect(bufferSubData.mock.calls).toEqual([
    [grid.gl.ARRAY_BUFFER, 6 * 64, builder.cellData, (6 * 64) / 4, 64 / 4],
    [grid.gl.ARRAY_BUFFER, 6 * 96, builder.glyphData, (6 * 96) / 4, 96 / 4],
  ])
  const buffers = bindBuffer.mock.calls.map(([, buffer]) => buffer)
  const cells = new Float32Array(4 * 3 * (64 / 4))
  const glyphs = new Float32Array(4 * 3 * (96 / 4))
  grid.gl.bindBuffer(grid.gl.ARRAY_BUFFER, buffers[0]!)
  grid.gl.getBufferSubData(grid.gl.ARRAY_BUFFER, 0, cells)
  grid.gl.bindBuffer(grid.gl.ARRAY_BUFFER, buffers[1]!)
  grid.gl.getBufferSubData(grid.gl.ARRAY_BUFFER, 0, glyphs)
  expect(cells).toEqual(builder.cellData)
  expect(glyphs).toEqual(builder.glyphData)
  const after = grid.pass.capturePixels()
  const rowBytes = grid.width * cellSize * 4
  expect(after.subarray(0, rowBytes)).toEqual(before.subarray(0, rowBytes))
  expect(after.subarray(rowBytes * 2)).toEqual(before.subarray(rowBytes * 2))
  expect(after).not.toEqual(before)
  expect(grid.gl.getError()).toBe(grid.gl.NO_ERROR)
})

it('skips empty native ranges and counts cell-only and glyph-only uploads separately', async () => {
  const grid = await createGrid({
    columns: 2,
    renderRows: [row(0, [cell(0, { text: 'X' }), cell(1, { text: 'X' })])],
    rows: 1,
  })
  const frame = { cellData: grid.builder.cellData, glyphData: grid.builder.glyphData }
  const bufferSubData = vi.spyOn(grid.gl, 'bufferSubData')
  const bindBuffer = vi.spyOn(grid.gl, 'bindBuffer')
  expect(grid.pass.uploadFrame(frame, [])).toBe(0)
  expect(
    grid.pass.uploadFrame(frame, [
      {
        cell: { byteOffset: 64, byteLength: 0 },
        glyph: { byteOffset: 96, byteLength: 0 },
      },
    ]),
  ).toBe(0)
  expect(bufferSubData).not.toHaveBeenCalled()
  expect(bindBuffer).not.toHaveBeenCalled()
  expect(
    grid.pass.uploadFrame(frame, [
      {
        cell: { byteOffset: 64, byteLength: 64 },
        glyph: { byteOffset: 96, byteLength: 0 },
      },
      {
        cell: { byteOffset: 64, byteLength: 0 },
        glyph: { byteOffset: 96, byteLength: 96 },
      },
    ]),
  ).toBe(2)
  expect(bufferSubData.mock.calls).toEqual([
    [grid.gl.ARRAY_BUFFER, 64, frame.cellData, 16, 16],
    [grid.gl.ARRAY_BUFFER, 96, frame.glyphData, 24, 24],
  ])
  expect(grid.gl.getError()).toBe(grid.gl.NO_ERROR)
})

it('bounding uploads preserve bit patterns, erasures and authoritative gaps after WASM memory growth', async () => {
  const grid = await createGrid({ columns: 4, renderRows: [], rows: 3 })
  const memory = new WebAssembly.Memory({ initial: 1, maximum: 2 })
  const frame = {
    get cellData() {
      return new Float32Array(memory.buffer, 0, 4 * 3 * 16)
    },
    get glyphData() {
      return new Float32Array(memory.buffer, 2048, 4 * 3 * 24)
    },
  }
  new Uint32Array(memory.buffer, 0, frame.cellData.length).fill(0x3f800000)
  new Uint32Array(memory.buffer, 2048, frame.glyphData.length).fill(0x3f800000)
  expect(
    grid.pass.uploadFrame(frame, [
      {
        cell: { byteOffset: 0, byteLength: frame.cellData.byteLength },
        glyph: { byteOffset: 0, byteLength: frame.glyphData.byteLength },
      },
    ]),
  ).toBe(2)
  memory.grow(1)
  const cellBits = new Uint32Array(memory.buffer, 0, frame.cellData.length)
  const glyphBits = new Uint32Array(memory.buffer, 2048, frame.glyphData.length)
  cellBits.fill(0x80000000, 16, 48)
  cellBits.fill(0x7fc00003, 48, 64)
  cellBits.fill(0x7fc00001, 64, 96)
  glyphBits.fill(0, 48, 72)
  glyphBits.fill(0x80000000, 72, 240)
  glyphBits.fill(0x7fc00002, 240, 264)
  const writes = vi.spyOn(grid.gl, 'bufferSubData')
  const binds = vi.spyOn(grid.gl, 'bindBuffer')
  const operations = grid.pass.uploadFrame(frame, [
    {
      cell: { byteOffset: 64, byteLength: 128 },
      glyph: { byteOffset: 192, byteLength: 96 },
    },
    {
      cell: { byteOffset: 256, byteLength: 128 },
      glyph: { byteOffset: 960, byteLength: 96 },
    },
  ])
  const expected = { bytes: 1184, operations: 2 }
  expect(operations).toBe(expected.operations)
  expect(writes).toHaveBeenCalledTimes(expected.operations)
  expect(binds).toHaveBeenCalledTimes(2)
  expect(binds.mock.calls[0]![1]).not.toBe(binds.mock.calls[1]![1])
  expect(grid.pass.frameUploadedBytes).toBe(expected.bytes)
  expect(writes.mock.calls.reduce((sum, args) => sum + Number(args[4]) * 4, 0)).toBe(expected.bytes)
  const buffers = binds.mock.calls.map(([, buffer]) => buffer)
  writes.mockRestore()
  binds.mockRestore()
  for (const [index, expectedBits] of [cellBits, glyphBits].entries()) {
    const actual = new Uint32Array(expectedBits.length)
    grid.gl.bindBuffer(grid.gl.ARRAY_BUFFER, buffers[index]!)
    grid.gl.getBufferSubData(grid.gl.ARRAY_BUFFER, 0, actual)
    expect(actual).toEqual(expectedBits)
  }
  expect(grid.gl.getError()).toBe(grid.gl.NO_ERROR)
  expect(grid.pass.uploadFrame(frame, [])).toBe(0)
  expect(grid.pass.frameUploadedBytes).toBe(0)
})

it('grows grayscale storage without reuploading or changing old grayscale and color pixels', async () => {
  const grid = await createGrid({
    atlas: new GlyphAtlas({ pageWidth: 18, pageHeight: 18, maxLayersPerKind: 4 }),
    columns: 3,
    rows: 1,
    renderRows: [row(0, [cell(0, { text: 'X' }), cell(2, { text: 'C' })])],
  })
  const before = grid.pixels
  const storage = vi.spyOn(grid.gl, 'texStorage3D')
  grid.native.state.acknowledge()
  grid.native.terminal.write('\x1b[1;2HY')
  grid.native.state.update()
  expect(
    buildZigFrame(grid.builder, grid.atlas, rasterizer, { ...grid.frameOptions, full: false }),
  ).toBe(0)
  const uploads = grid.atlas.consumeUploads()
  expect(uploads.map((upload) => [upload.kind, upload.layer])).toEqual([['grayscale', 1]])
  grid.pass.syncAtlas(uploads)
  grid.pass.uploadFrame(grid.builder, grid.builder.changedRanges())
  const after = grid.pass.capturePixels()
  const pixelOffset = (x: number) => (8 * grid.width + x) * 4
  expect(after.slice(pixelOffset(8), pixelOffset(8) + 4)).toEqual(
    before.slice(pixelOffset(8), pixelOffset(8) + 4),
  )
  expect(after.slice(pixelOffset(40), pixelOffset(40) + 4)).toEqual(
    before.slice(pixelOffset(40), pixelOffset(40) + 4),
  )
  expect(storage.mock.calls.map((call) => [call[2], call[5]])).toEqual([[grid.gl.R8, 2]])
  expect(grid.gl.getError()).toBe(grid.gl.NO_ERROR)
})

it('preserves overlapping glyph paint order through both ring draw segments and resize', async () => {
  const grid = await createGrid({
    columns: 1,
    rows: 3,
    renderRows: [
      row(0, [cell(0, { text: 'X', foreground: { r: 255, g: 0, b: 0 } })]),
      row(1, [cell(0, { text: 'X', foreground: { r: 0, g: 255, b: 0 } })]),
      row(2, [cell(0, { text: 'X', foreground: { r: 0, g: 0, b: 255 } })]),
    ],
  })
  const cellData = grid.builder.cellData.slice()
  const glyphData = grid.builder.glyphData.slice()
  for (let y = 0; y < 3; y += 1) {
    glyphData[y * 24 + 1] = y * cellSize - cellSize / 2
    glyphData[y * 24 + 3] = cellSize * 2
    glyphData[y * 24 + 7] = 0.5
  }
  const full = [
    {
      cell: { byteOffset: 0, byteLength: cellData.byteLength },
      glyph: { byteOffset: 0, byteLength: glyphData.byteLength },
    },
  ]
  grid.pass.uploadFrame({ cellData, glyphData }, full)
  const expected = grid.pass.capturePixels()
  const physicalCells = new Float32Array(cellData.length)
  const physicalGlyphs = new Float32Array(glyphData.length)
  for (const offset of [1, 2, 0]) {
    for (let y = 0; y < 3; y += 1) {
      const physical = (y + offset) % 3
      physicalCells.set(cellData.subarray(y * 16, (y + 1) * 16), physical * 16)
      physicalGlyphs.set(glyphData.subarray(y * 24, (y + 1) * 24), physical * 24)
      physicalCells[physical * 16 + 1] = 0
      physicalGlyphs[physical * 24 + 1] = -cellSize / 2
    }
    grid.pass.uploadFrame(
      {
        cellData: physicalCells,
        glyphData: physicalGlyphs,
        stableRows: true,
        columns: 1,
        rowHeight: cellSize,
        rowOffset: offset,
      },
      full,
    )
    expect(grid.pass.capturePixels()).toEqual(expected)
  }
  grid.pass.resize({ width: cellSize, height: cellSize * 3, instanceCount: 3 })
  grid.pass.uploadFrame({ cellData, glyphData }, full)
  expect(grid.pass.capturePixels()).toEqual(expected)
  expect(grid.gl.getError()).toBe(grid.gl.NO_ERROR)
})

it('submits row-offset-only movement without touching the resident instance buffers', async () => {
  const grid = await createGrid({ columns: 2, rows: 3, renderRows: [] })
  const frame = {
    cellData: grid.builder.cellData,
    glyphData: grid.builder.glyphData,
    stableRows: true,
    columns: 2,
    rowHeight: cellSize,
    rowOffset: 1,
  }
  const writes = vi.spyOn(grid.gl, 'bufferSubData')
  expect(grid.pass.uploadFrame(frame, [])).toBe(1)
  expect(grid.pass.frameUploadedBytes).toBe(32)
  expect(writes).not.toHaveBeenCalled()
  expect(grid.pass.uploadFrame(frame, [])).toBe(0)
  expect(grid.pass.frameUploadedBytes).toBe(0)
  expect(grid.pass.uploadFrame({ ...frame, rowOffset: 2 }, [])).toBe(1)
  expect(writes).not.toHaveBeenCalled()
})

it('keeps wrapped scroll uploads sparse and splits distant edit ranges at large clean gaps', async () => {
  const grid = await createGrid({ columns: 200, rows: 12, renderRows: [] })
  const frame = {
    cellData: grid.builder.cellData,
    glyphData: grid.builder.glyphData,
    stableRows: true,
    columns: 200,
    rowHeight: cellSize,
    rowOffset: 1,
  }
  const nearWrap = [0, 2399].map((index) => ({
    cell: { byteOffset: index * 64, byteLength: 64 },
    glyph: { byteOffset: index * 96, byteLength: 96 },
  }))
  const writes = vi.spyOn(grid.gl, 'bufferSubData')
  expect(grid.pass.uploadFrame(frame, nearWrap)).toBe(5)
  expect(grid.pass.frameUploadedBytes).toBe(352)
  expect(writes.mock.calls.map((args) => args[1])).toEqual([0, 2399 * 64, 0, 2399 * 96])
  writes.mockClear()
  const distantEdits = [0, 1000].map((index) => ({
    cell: { byteOffset: index * 64, byteLength: 64 },
    glyph: { byteOffset: index * 96, byteLength: 96 },
  }))
  expect(grid.pass.uploadFrame(frame, distantEdits)).toBe(4)
  expect(grid.pass.frameUploadedBytes).toBe(320)
  expect(writes.mock.calls.map((args) => args[1])).toEqual([0, 1000 * 64, 0, 1000 * 96])
  expect(grid.gl.getError()).toBe(grid.gl.NO_ERROR)
})
