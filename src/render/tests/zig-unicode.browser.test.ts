import { readSfntFontMetrics } from '../../term/font-metrics.js'
import type { TerminalFontMetrics } from '../../term/types.js'
import { testFontUrl } from '../../tests/fonts.js'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { requireWebGpu } from './webgpu-capability.js'
import { GhosttyRuntime } from '../../core/runtime.js'
import {
  expectedGlyphs,
  zigFrameCursorStyles,
  zigGlyphCollisionFixtures,
  zigUnicodeFixtures,
} from '../../core/tests/zig-frame-fixtures.js'
import type { RenderRow, RgbColor } from '../../core/types.js'
import type { TerminalFittedFont } from '../../term/types.js'
import { ZigFrameBuilder } from '../../core/zig-frame.js'
import { CanvasGlyphRasterizer } from '../shared/atlas/canvas-rasterizer.js'
import { glyphConstraint, isEmojiPresentationText } from '../shared/atlas/glyph-constraints.js'
import type { GlyphRasterizationInput } from '../shared/atlas/types.js'
import { drawSprite, spriteCodepoint } from '../shared/atlas/sprites.js'
import { defaultRendererTheme, type CanonicalRendererTheme } from '../shared/instances/types.js'
import { CELL_INSTANCE_BYTES, GLYPH_INSTANCE_BYTES } from '../shared/instances/layout.js'
import { type WebGpuTerminalRendererOptions } from '../shared/types.js'
import { WebGpuTerminalRenderer } from '../webgpu/renderer.js'
import { WebGlTerminalRenderer } from '../webgl/renderer.js'
import { displayedPixels, fittedFont, TestClock } from '../webgl/tests/fixture.js'
import { saveScreenshot } from '../../tests/artifacts.js'

const disposables: (() => void)[] = []
const devices: GPUDevice[] = []
const devicePool: GPUDevice[] = []
const resourceChecks: (() => void)[] = []
let fontMetrics: TerminalFontMetrics
let sentinel: GPUDevice
const viewport = { width: window.innerWidth, height: window.innerHeight }
const unicodeFont = new FontFace('Zig Unicode Test', `url(${testFontUrl})`)
const intrinsicFont = new FontFace(
  'Zig Intrinsic Colors',
  `url(${new URL('./fixtures/intrinsic-colors.ttf', import.meta.url).href})`,
)

beforeAll(async () => {
  const bytes = await (
    await fetch(
      new URL('../shared/atlas/sprite-fixtures/JetBrainsMono-Regular.ttf', import.meta.url),
    )
  ).arrayBuffer()
  const metrics = readSfntFontMetrics(new Uint8Array(bytes))
  if (!metrics) throw new Error('Native fixture font has no post metric')
  fontMetrics = metrics
  await page.viewport(900, 650)
  document.fonts.add(await intrinsicFont.load())
  document.fonts.add(await unicodeFont.load())
  if (!navigator.gpu) return
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' })
  expect(adapter).not.toBeNull()
  // Keep Dawn's instance alive between independently owned renderer devices.
  sentinel = await adapter!.requestDevice()
})

afterEach(async () => {
  for (const dispose of disposables.splice(0).reverse()) dispose()
  for (const check of resourceChecks.splice(0)) check()
  await Promise.all(devices.splice(0).map((device) => device.queue.onSubmittedWorkDone()))
  vi.restoreAllMocks()
})

afterAll(async () => {
  document.fonts.delete(intrinsicFont)
  document.fonts.delete(unicodeFont)
  const losses = devicePool.map((device) => device.lost)
  for (const device of devicePool) device.destroy()
  await Promise.all(losses)
  if (sentinel) {
    const lost = sentinel.lost
    sentinel.destroy()
    await lost
  }
  await page.viewport(viewport.width, viewport.height)
})

async function createDevice(): Promise<GPUDevice> {
  let device = devicePool[devices.length]
  if (!device) {
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' })
    expect(adapter).not.toBeNull()
    device = await adapter!.requestDevice()
    devicePool.push(device)
  }
  // The injected factory owns the pooled devices; renderer buffers and contexts still tear down.
  vi.spyOn(device, 'destroy').mockImplementation(() => {})
  const createBuffer = device.createBuffer.bind(device)
  vi.spyOn(device, 'createBuffer').mockImplementation((descriptor) => {
    const buffer = createBuffer(descriptor)
    const destroy = vi.spyOn(buffer, 'destroy')
    resourceChecks.push(() => expect(destroy).toHaveBeenCalledOnce())
    return buffer
  })
  const createTexture = device.createTexture.bind(device)
  vi.spyOn(device, 'createTexture').mockImplementation((descriptor) => {
    const texture = createTexture(descriptor)
    const destroy = vi.spyOn(texture, 'destroy')
    resourceChecks.push(() => expect(destroy).toHaveBeenCalledOnce())
    return texture
  })
  devices.push(device)
  return device
}

async function sourceFixture(content: string) {
  const runtime = await GhosttyRuntime.create()
  disposables.push(() => runtime.dispose())
  const terminal = runtime.createTerminal({ columns: 40, rows: 3 })
  const state = runtime.createRenderState(terminal)
  terminal.write(`\x1b[?25l\x1b[?2027h${content}`)
  return { runtime, state, terminal }
}

async function nativeFixture(
  backend: 'webgpu' | 'webgl2',
  content: string,
  options: Partial<WebGpuTerminalRendererOptions> = {},
) {
  if (backend === 'webgpu') requireWebGpu()
  const fixture = document.createElement('div')
  document.body.append(fixture)
  disposables.push(() => fixture.remove())
  const Renderer = backend === 'webgpu' ? WebGpuTerminalRenderer : WebGlTerminalRenderer
  const create = async () => {
    const source = await sourceFixture(content)
    const label = document.createElement('p')
    label.textContent = `${backend} / Zig`
    label.style.lineHeight = '20px'
    const canvas = document.createElement('canvas')
    const background = options.theme?.background ?? defaultRendererTheme.background
    canvas.style.backgroundColor = `rgb(${background.r}, ${background.g}, ${background.b})`
    fixture.append(label, canvas)
    const clock = new TestClock()
    const unconfigure =
      backend === 'webgpu' ? vi.spyOn(canvas.getContext('webgpu')!, 'unconfigure') : undefined
    const fitted = fittedFont()
    const font = {
      ...fitted,
      settings: {
        ...fitted.settings,
        family: '"Zig Unicode Test", monospace',
        metrics: fontMetrics,
      },
    }
    const renderer = await Renderer.create({
      canvas,
      columns: 40,
      rows: 3,
      renderState: source.state,
      font,
      schedulerClock: clock,
      deviceFactory: createDevice,
      ...options,
    })
    disposables.push(() => {
      renderer.dispose()
      expect(clock.frames.size).toBe(0)
      expect(clock.timers.size).toBe(0)
      if (unconfigure) expect(unconfigure).toHaveBeenCalledOnce()
      if (backend === 'webgl2')
        canvas.getContext('webgl2')?.getExtension('WEBGL_lose_context')?.loseContext()
    })
    return { ...source, canvas, clock, renderer, font: options.font ?? font }
  }
  const native = await create()
  const readRows = vi.spyOn(native.state, 'readRows')
  const builds = vi.spyOn(ZigFrameBuilder.prototype, 'build')
  const retries = vi.spyOn(ZigFrameBuilder.prototype, 'retryMissing')
  return { fixture, native, readRows, builds, retries }
}

// A missing-glyph build is finished by a retry that patches the queued cells in place.
function frameStatus(pair: Fixture): number | undefined {
  const built = pair.builds.mock.results.at(-1)?.value
  return built === 2 ? pair.retries.mock.results.at(-1)?.value : built
}

type Fixture = Awaited<ReturnType<typeof nativeFixture>>

function flushFrame(pair: Fixture): void {
  for (let attempt = 0; attempt < 8 && pair.native.clock.frames.size > 0; attempt += 1)
    pair.native.clock.flushFrame()
  expect(pair.native.clock.frames.size).toBe(0)
  expect(pair.native.clock.timers.size).toBe(0)
}

function writeFrame(pair: Fixture, content: string): void {
  pair.native.terminal.write(content)
  pair.native.renderer.notifyWrite()

  flushFrame(pair)
}

async function expectPainted(pair: Fixture, submitted: number): Promise<Uint8Array> {
  expect(pair.native.renderer.metrics.submittedFrames).toBe(submitted)
  expect(pair.native.renderer.metrics.zigFrames).toBe(submitted)
  expect(pair.readRows).not.toHaveBeenCalled()
  const native = await displayedPixels(pair.native.canvas)
  expect(native.some((value, index) => index % 4 !== 3 && value > 0)).toBe(true)
  expect(pair.native.renderer.hasPendingFrame).toBe(false)
  return native
}

function drawConstraintOracle(
  context: CanvasRenderingContext2D,
  font: TerminalFittedFont,
  input: GlyphRasterizationInput,
  x: number,
  y: number,
): boolean {
  if (spriteCodepoint(input.text, font) !== undefined || isEmojiPresentationText(input.text)) {
    return false
  }
  if (!glyphConstraint(input.text.codePointAt(0) ?? 0)) return false
  const bitmap = new CanvasGlyphRasterizer({ font }).rasterize(input)
  if (!bitmap) return true
  const image = new ImageData(bitmap.width, bitmap.height)
  if (bitmap.kind === 'color') {
    image.data.set(bitmap.pixels)
  } else {
    for (let index = 0; index < bitmap.pixels.length; index += 1) {
      image.data[index * 4 + 3] = bitmap.pixels[index] ?? 0
    }
    tintImage(image, input.foreground)
  }
  const canvas = document.createElement('canvas')
  canvas.width = bitmap.width
  canvas.height = bitmap.height
  canvas.getContext('2d')!.putImageData(image, 0, 0)
  context.drawImage(
    canvas,
    x * font.deviceCellWidth + bitmap.offsetX,
    y * font.deviceCellHeight + bitmap.offsetY,
  )
  return true
}

function expectGlyphInk(
  pixels: Uint8Array,
  canvas: HTMLCanvasElement,
  rows: readonly RenderRow[],
  font: TerminalFittedFont,
): void {
  const theme: CanonicalRendererTheme = {
    ...defaultRendererTheme,
    cursorText: defaultRendererTheme.background,
  }
  const reference = document.createElement('canvas')
  reference.width = canvas.width
  reference.height = canvas.height
  const context = reference.getContext('2d')!
  for (const row of rows) {
    for (const cell of row.cells) {
      const background = cell.background ?? theme.background
      const foreground = cell.foreground ?? theme.foreground
      const brush = cell.style?.inverse ? foreground : background
      context.fillStyle = `rgb(${brush.r}, ${brush.g}, ${brush.b})`
      context.fillRect(
        cell.x * font.deviceCellWidth,
        row.y * font.deviceCellHeight,
        font.deviceCellWidth,
        font.deviceCellHeight,
      )
    }
  }
  // Match the atlas's software rasterization and defer viewport clipping until composition.
  const padding = Math.ceil(Math.max(font.deviceCellHeight, font.settings.size * font.pixelRatio))
  const ink = document.createElement('canvas')
  ink.width = canvas.width + padding * 2
  ink.height = canvas.height + padding * 2
  const inkContext = ink.getContext('2d', { willReadFrequently: true })!
  inkContext.textAlign = 'center'
  inkContext.textBaseline = 'alphabetic'
  for (const { x, y, input } of expectedGlyphs(rows, theme)) {
    inkContext.clearRect(0, 0, ink.width, ink.height)
    const weight = input.weight === 'bold' ? font.settings.boldWeight : font.settings.weight
    const italic = input.italic ? 'italic ' : ''
    inkContext.font = `${italic}${weight} ${font.settings.size * font.pixelRatio}px ${font.settings.family}`
    inkContext.fillStyle = '#fff'
    const spacing = font.deviceCellWidth - font.deviceCharWidth
    const center = font.charLeft + (font.deviceCellWidth * input.cellSpan - spacing) / 2
    const drawX = padding + x * font.deviceCellWidth + center
    const drawY = padding + y * font.deviceCellHeight + font.deviceBaseline
    const cp = spriteCodepoint(input.text, font)
    if (drawConstraintOracle(context, font, input, x, y)) continue
    if (cp === undefined) inkContext.fillText(input.text, drawX, drawY)
    if (cp !== undefined) {
      inkContext.save()
      inkContext.strokeStyle = '#fff'
      inkContext.translate(padding + x * font.deviceCellWidth, padding + y * font.deviceCellHeight)
      drawSprite(inkContext, cp, font, input.cellSpan)
      inkContext.restore()
    }
    const image = inkContext.getImageData(0, 0, ink.width, ink.height)
    const color = image.data.some(
      (value, index) => index % 4 !== 3 && image.data[index - (index % 4) + 3]! > 0 && value < 253,
    )
    const brush = input.foreground
    if (color) {
      inkContext.clearRect(0, 0, ink.width, ink.height)
      inkContext.fillStyle = `rgb(${brush.r}, ${brush.g}, ${brush.b})`
      inkContext.fillText(input.text, drawX, drawY)
    } else {
      tintImage(image, brush)
      inkContext.putImageData(image, 0, 0)
    }
    context.drawImage(ink, -padding, -padding)
  }
  const expected = context.getImageData(0, 0, canvas.width, canvas.height).data
  const differences = pixels.reduce(
    (count, value, index) => count + (Math.abs(value - expected[index]!) > 2 ? 1 : 0),
    0,
  )
  expect(differences, 'GPU glyph ink matches the Canvas2D text and sprite oracle').toBe(0)
}

function tintImage(image: ImageData, brush: RgbColor): void {
  for (let index = 0; index < image.data.length; index += 4) {
    image.data[index] = brush.r
    image.data[index + 1] = brush.g
    image.data[index + 2] = brush.b
  }
}

function cleanRowRecords(builder: ZigFrameBuilder) {
  const cells = builder.cellData
  const glyphs = builder.glyphData
  return [0, 2].map((row) => ({
    cells: new Uint8Array(cells.buffer, cells.byteOffset + row * 40 * 64, 40 * 64).slice(),
    glyphs: new Uint8Array(glyphs.buffer, glyphs.byteOffset + row * 40 * 96, 40 * 96).slice(),
  }))
}

for (const backend of ['webgpu', 'webgl2'] as const) {
  describe(`${backend} Zig Unicode compositor`, () => {
    it.each(zigUnicodeFixtures.concat(zigGlyphCollisionFixtures))(
      'submits $name entirely through Zig',
      async ({ content }) => {
        const pair = await nativeFixture(backend, content)
        flushFrame(pair)
        const pixels = await expectPainted(pair, 1)
        expect(frameStatus(pair)).toBe(0)
        expectGlyphInk(pixels, pair.native.canvas, pair.native.state.readRows(), pair.native.font)
      },
    )

    it.each(['absent ink', 'aliased grapheme'] as const)(
      'rejects $0 with the bundled-font ink oracle',
      async (mutation) => {
        if (mutation === 'absent ink') {
          vi.spyOn(CanvasGlyphRasterizer.prototype, 'rasterize').mockReturnValue(undefined)
        } else {
          const glyphInput = ZigFrameBuilder.prototype.glyphInput
          vi.spyOn(ZigFrameBuilder.prototype, 'glyphInput').mockImplementation(function (
            this: ZigFrameBuilder,
            key,
          ) {
            return { ...glyphInput.call(this, key), text: 'A' }
          })
        }
        const pair = await nativeFixture(backend, 'AÁ')
        flushFrame(pair)
        const pixels = await expectPainted(pair, 1)
        expect(() =>
          expectGlyphInk(
            pixels,
            pair.native.canvas,
            pair.native.state.readRows(),
            pair.native.font,
          ),
        ).toThrow('GPU glyph ink matches the Canvas2D text and sprite oracle')
      },
    )

    it.each(zigFrameCursorStyles)('matches a %s cursor on a wide head and tail', async (style) => {
      const pair = await nativeFixture(backend, '\x1b[?25h界é👩‍💻\x1b[1;1H')
      pair.native.renderer.setInactiveCursorStyle(style)
      flushFrame(pair)
      const head = await expectPainted(pair, 1)
      writeFrame(pair, '\x1b[1;2H')
      expect(pair.native.state.readCursor().viewport).toMatchObject({ x: 1, wideTail: true })
      const tailSubmissions = backend === 'webgpu' ? 2 : 1
      const tail = await expectPainted(pair, tailSubmissions)
      expect(tail).toEqual(head)
      writeFrame(pair, '\x1b[2;1H')
      const away = await expectPainted(pair, tailSubmissions + 1)
      expect(away).not.toEqual(tail)
    })

    it('matches selecting and clearing wide, combining and ZWJ glyphs without terminal writes', async () => {
      const pair = await nativeFixture(backend, '界é👩‍💻\r\nsecond')
      flushFrame(pair)
      const before = await expectPainted(pair, 1)

      expect(pair.native.terminal.selectAll()).toBe(true)
      pair.native.renderer.refreshRows(0, 2)

      flushFrame(pair)
      const selected = await expectPainted(pair, 2)
      expect(selected).not.toEqual(before)
      expect(pair.native.terminal.getSelection()).toContain('界é👩‍💻')

      pair.native.terminal.clearSelection()
      pair.native.renderer.refreshRows(0, 2)

      flushFrame(pair)
      expect(await expectPainted(pair, 3)).toEqual(before)
    })

    it.each([0, -1])(
      'keeps clean rows intact through wide missing-glyph retry and continuation erasure at baseline offset %i',
      async (baselineOffset) => {
        const font = fittedFont()
        const pair = await nativeFixture(backend, 'first\r\nsecond\r\nlast', {
          font: { ...font, deviceBaseline: font.deviceBaseline + baselineOffset },
        })
        flushFrame(pair)
        const before = await expectPainted(pair, 1)
        const builder = pair.builds.mock.contexts.at(-1) as ZigFrameBuilder
        const cleanRecords = cleanRowRecords(builder)
        pair.builds.mockClear()
        pair.retries.mockClear()
        const uploaded = pair.native.renderer.metrics.uploadedBytes
        writeFrame(pair, '\x1b[2;1H\x1b[31;44m界é👩‍💻\x1b[0m')
        expect(pair.builds.mock.results.map((result) => result.value)).toEqual([2])
        expect(pair.retries.mock.results.map((result) => result.value)).toEqual([0])
        // The retry uploads the five changed cells, not every dirty row.
        expect(pair.native.renderer.metrics.uploadedBytes - uploaded).toBe(
          5 * (CELL_INSTANCE_BYTES + GLYPH_INSTANCE_BYTES),
        )
        const changed = await expectPainted(pair, 2)
        expect(changed).not.toEqual(before)
        // Glyph ink can cross screen-row edges; clean logical rows retain their exact records.
        expect(cleanRowRecords(builder)).toEqual(cleanRecords)
        writeFrame(pair, '\x1b[2;2H\x1b[33mX\x1b[0m')
        const erased = await expectPainted(pair, 3)
        expect(erased).not.toEqual(changed)
        expect(cleanRowRecords(builder)).toEqual(cleanRecords)
      },
    )

    it('matches intrinsic color glyph brush identity, selection and cursor recoloring', async () => {
      const fitted = fittedFont(24, 48, 32)
      const font = { ...fitted, settings: { ...fitted.settings, family: '"Zig Intrinsic Colors"' } }
      const rasterizer = new CanvasGlyphRasterizer({ font })
      expect(
        rasterizer.rasterize({
          cellSpan: 1,
          foreground: { r: 0, g: 255, b: 255 },
          italic: false,
          text: 'X',
          weight: 'normal',
        })?.kind,
      ).toBe('color')
      const pair = await nativeFixture(backend, '\x1b[36mXWBG\x1b[35mX\x1b[0m', { font })
      flushFrame(pair)
      const before = await expectPainted(pair, 1)

      pair.native.terminal.selectAll()
      pair.native.renderer.refreshRows(0, 2)

      flushFrame(pair)
      expect(await expectPainted(pair, 2)).not.toEqual(before)

      pair.native.terminal.clearSelection()
      pair.native.renderer.setInactiveCursorStyle('block')

      writeFrame(pair, '\x1b[?25h\x1b[1;1H')
      expect(await expectPainted(pair, 3)).not.toEqual(before)
    })

    it('keeps one grayscale descriptor through 1024 truecolor brushes with native records', async () => {
      const pair = await nativeFixture(backend, 'A')
      flushFrame(pair)
      for (let index = 0; index < 1024; index += 1) {
        writeFrame(pair, `\x1b[1;1H\x1b[38;2;${index & 255};${index >>> 8};91mA`)
        const builder = pair.builds.mock.contexts.at(-1) as ZigFrameBuilder
        expect(builder.glyphCount).toBe(1)
        expect(builder.glyphIndexRebuilds).toBe(0)
      }
      await expectPainted(pair, 1025)
    })

    it('records a visible Unicode specimen', async () => {
      const pair = await nativeFixture(backend, 'ASCII café ┌─┬─┐ \r\n界漢字 é ä́\r\n👩‍💻 👨‍👩‍👧‍👦 ❤️ 🏳️‍🌈')
      flushFrame(pair)
      await expectPainted(pair, 1)
      await saveScreenshot(`zig-unicode-${backend}.png`, {
        element: pair.fixture,
        scale: 'css',
      })
    })
  })
}
