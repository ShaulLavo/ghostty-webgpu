import { CanvasColorCache } from '../canvas/colors.js'
import { Terminal } from '../../index.js'
import { afterEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { GhosttyRuntime } from '../../core/runtime.js'
import { fitTerminalFont } from '../../dom/fit.js'
import { canonicalRendererTheme, mergeRendererTheme } from '../shared/config.js'
import { TestClock } from '../webgl/tests/fixture.js'
import { CanvasTerminalRenderer } from '../canvas/renderer.js'
import { ComposeKernel } from './kernel.js'
import { CanvasRowPainter } from '../canvas/painter.js'
import { PixelDrawTarget } from './pixel-draw-target.js'
import { fittedFont } from '../canvas/tests/font.js'

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup()
  vi.restoreAllMocks()
})

async function native(content: string, columns = 24, rows = 4) {
  const runtime = await GhosttyRuntime.create()
  cleanups.push(() => runtime.dispose())
  const terminal = runtime.createTerminal({ columns, rows })
  const state = runtime.createRenderState(terminal)
  terminal.write(content)
  state.update()
  return { terminal, state }
}

it.each([1, 2])(
  'composes real native owners at DPR %s with warm zero browser raster work',
  async (dpr) => {
    const { state } = await native(
      '\x1b[?25l\x1b[?2027lÁ界👩‍💻\r\n\x1b[?2027h👩‍💻\x1b[1;3;2m faint\x1b[0m\r\n\x1b[4:3mwave\x1b[4:4mdots\x1b[4:5mdash\x1b[0m',
    )
    const font = fittedFont(dpr)
    const canvas = document.createElement('canvas')
    canvas.width = 24 * font.deviceCellWidth
    canvas.height = 4 * font.deviceCellHeight
    const output = canvas.getContext('2d')!
    const kernel = await ComposeKernel.create()
    const target = new PixelDrawTarget(kernel, output)
    cleanups.push(() => target.dispose())
    target.resize(canvas.width, canvas.height, font.deviceCellHeight)
    target.setFont(font)
    const painter = new CanvasRowPainter(
      target,
      font,
      canonicalRendererTheme(mergeRendererTheme({ minimumContrast: 1 })),
    )
    painter.resetContext(font)
    const draw = () => {
      for (const row of state.readRows()) {
        painter.paint(row, undefined, canvas.width)
      }
      target.present()
    }
    const rasterText = vi.spyOn(OffscreenCanvasRenderingContext2D.prototype, 'fillText')
    const readback = vi.spyOn(OffscreenCanvasRenderingContext2D.prototype, 'getImageData')
    const submit = vi.spyOn(output, 'putImageData')
    const glyphs = vi.spyOn(target, 'drawGlyph')
    draw()
    expect(
      glyphs.mock.calls
        .filter(([text]) => text.includes('👩') || text === '💻')
        .map(([text, x, y, span]) => [text, span, x, y]),
    ).toEqual([
      ['👩‍', 2, 30 * dpr, 0],
      ['💻', 2, 50 * dpr, 0],
      ['👩‍💻', 2, 0, 20 * dpr],
    ])
    expect(rasterText.mock.calls.length).toBeGreaterThan(0)
    expect(readback.mock.calls.length).toBeGreaterThan(0)
    const first = target.frame.getImage()
    expect(first.data.buffer).toBe(kernel.memory.buffer)
    const exact = first.data.slice()
    const cache = { ...target.cache.metrics }
    rasterText.mockClear()
    readback.mockClear()
    submit.mockClear()
    draw()
    expect(rasterText).not.toHaveBeenCalled()
    expect(readback).not.toHaveBeenCalled()
    expect(target.cache.metrics.stampCopies).toBe(cache.stampCopies)
    expect(target.cache.metrics.stampCopiedBytes).toBe(cache.stampCopiedBytes)
    expect(target.frame.getImage().data).toEqual(exact)
    expect(submit).toHaveBeenCalledTimes(1)
    expect(submit.mock.calls[0]![0].data.buffer).toBe(kernel.memory.buffer)
    expect(target.frame.metrics.copiedFrameBytes).toBe(0)
    expect(target.metrics.rowCopyBytes).toBe(0)
    document.body.append(canvas)
    cleanups.push(() => canvas.remove())
    await page.screenshot({
      element: canvas,
      path: `../../../.artifacts/canvas-packed-dpr-${dpr}.png`,
      scale: 'css',
    })
  },
)

it('keeps default fillText free of compose downloads and explicit pixels on the same native state', async () => {
  const { state } = await native('\x1b[?25lhello 界')
  const options = { columns: 24, rows: 4, font: fittedFont(), renderState: state }
  const fetches = vi.spyOn(globalThis, 'fetch')
  const plainClock = new TestClock()
  const plain = await CanvasTerminalRenderer.create({
    ...options,
    canvas: document.createElement('canvas'),
    schedulerClock: plainClock,
  })
  cleanups.push(() => plain.dispose())
  plainClock.flushFrame()
  expect(plain.canvasPaintMode).toBe('fill-text')
  expect(fetches.mock.calls.some(([url]) => String(url).includes('canvas-compose'))).toBe(false)
  const pixelClock = new TestClock()
  const pixels = await CanvasTerminalRenderer.create({
    ...options,
    canvas: document.createElement('canvas'),
    schedulerClock: pixelClock,
    rendererMode: 'canvas2d-pixels',
  })
  cleanups.push(() => pixels.dispose())
  pixelClock.flushFrame()
  expect(pixels.canvasPaintMode).toBe('pixels')
  expect(fetches.mock.calls.filter(([url]) => String(url).includes('canvas-compose'))).toHaveLength(
    1,
  )
})

it('loads the compositor from the renderer asset override', async () => {
  const { state } = await native('override')
  const asset = new URL('../../../canvas-compose.wasm', import.meta.url)
  asset.searchParams.set('override', 'renderer')
  const fetches = vi.spyOn(globalThis, 'fetch')
  const renderer = await CanvasTerminalRenderer.create({
    canvas: document.createElement('canvas'),
    columns: 24,
    rows: 4,
    font: fittedFont(),
    renderState: state,
    rendererMode: 'canvas2d-pixels',
    compositorAsset: asset,
  })
  cleanups.push(() => renderer.dispose())
  expect(fetches).toHaveBeenCalledWith(asset)
})

it('forwards the public terminal compositor asset and renders through it', async () => {
  const asset = new URL('../../../canvas-compose.wasm', import.meta.url)
  asset.searchParams.set('override', 'public-terminal')
  const fetches = vi.spyOn(globalThis, 'fetch')
  const terminal = await Terminal.create({
    appearance: { cursor: { blink: false }, font: { family: 'monospace', size: 16 } },
    compositorAsset: asset,
    rendererMode: 'canvas2d-pixels',
  })
  cleanups.push(() => terminal.dispose())
  const host = document.createElement('div')
  host.style.cssText = 'width:320px;height:120px'
  document.body.append(host)
  cleanups.push(() => host.remove())
  await terminal.open(host)
  await terminal.write('public override')
  await vi.waitFor(() => expect(terminal.visibleLines().join('\n')).toContain('public override'))
  expect(fetches).toHaveBeenCalledWith(asset)
})

it('loads the scalar compositor in Chromium when SIMD validation fails', async () => {
  vi.spyOn(WebAssembly, 'validate').mockImplementationOnce(() => false)
  const fetches = vi.spyOn(globalThis, 'fetch')
  const kernel = await ComposeKernel.create()
  const requests = fetches.mock.calls.map(([url]) => String(url))
  expect(requests).toHaveLength(2)
  expect(requests[0]).toContain('canvas-compose.wasm')
  expect(requests[1]).toContain('canvas-compose-scalar.wasm')
  expect(kernel.memory.buffer.byteLength).toBe(131072)
})

it('matches a fresh packed repaint after scroll, cursor, theme, DPR and atlas invalidation', async () => {
  const { state, terminal } = await native('\x1b[?25lone 界\r\ntwo é\r\nthree 😀\r\nfour')
  const font = fittedFont()
  const clock = new TestClock()
  const canvas = document.createElement('canvas')
  const renderer = await CanvasTerminalRenderer.create({
    canvas,
    columns: 24,
    rows: 4,
    font,
    renderState: state,
    schedulerClock: clock,
    rendererMode: 'canvas2d-pixels',
    theme: { minimumContrast: 1 },
  })
  cleanups.push(() => renderer.dispose())
  clock.flushFrame()
  const check = async (currentFont = font, theme = { minimumContrast: 1 }) => {
    const referenceCanvas = document.createElement('canvas')
    const referenceClock = new TestClock()
    const reference = await CanvasTerminalRenderer.create({
      canvas: referenceCanvas,
      columns: 24,
      rows: 4,
      font: currentFont,
      renderState: state,
      schedulerClock: referenceClock,
      rendererMode: 'canvas2d-pixels',
      theme,
    })
    try {
      referenceClock.flushFrame()
      expect(canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data).toEqual(
        referenceCanvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data,
      )
    } finally {
      reference.dispose()
    }
  }
  terminal.write('\r\nfive 👩‍💻')
  renderer.notifyWrite()
  clock.flushFrame()
  expect(renderer.pixelMetrics.bufferMoves).toBeGreaterThan(0)
  await check()
  terminal.write('\x1b[2;3H\x1b[?25h')
  renderer.notifyWrite()
  clock.flushFrame()
  await check()
  renderer.clearTextureAtlas()
  clock.flushFrame()
  await check()
  const theme = { minimumContrast: 1, foreground: { r: 19, g: 70, b: 200 } }
  renderer.setTheme(theme)
  clock.flushFrame()
  await check(font, theme)
  renderer.setFont(fittedFont(2))
  clock.flushFrame()
  await check(fittedFont(2), theme)
  expect(renderer.hasPendingFrame).toBe(false)
  expect(renderer.hasPendingTimer).toBe(false)
})

it('retains native scheduled damage when a pixel submission fails', async () => {
  const { state, terminal } = await native('\x1b[?25lhello')
  const clock = new TestClock()
  const canvas = document.createElement('canvas')
  const renderer = await CanvasTerminalRenderer.create({
    canvas,
    columns: 24,
    rows: 4,
    font: fittedFont(),
    renderState: state,
    schedulerClock: clock,
    rendererMode: 'canvas2d-pixels',
  })
  cleanups.push(() => renderer.dispose())
  clock.flushFrame()
  terminal.write('\x1b[2;1Hnew text')
  renderer.notifyWrite()
  const output = canvas.getContext('2d')!
  const failure = vi.spyOn(output, 'putImageData').mockImplementationOnce(() => {
    throw new TypeError('external canvas upload failure')
  })
  expect(() => clock.flushFrame()).toThrow('external canvas upload failure')
  failure.mockRestore()
  renderer.schedule()
  clock.flushFrame()
  expect(renderer.hasPendingFrame).toBe(false)
  expect(renderer.pixelMetrics.uploadedRegions).toBeGreaterThan(1)
})

it('rebuilds pixels and native font state after Canvas restoration events', async () => {
  const { state } = await native('\x1b[?25lrestore 界')
  const clock = new TestClock()
  const canvas = document.createElement('canvas')
  const renderer = await CanvasTerminalRenderer.create({
    canvas,
    columns: 24,
    rows: 4,
    font: fittedFont(),
    renderState: state,
    schedulerClock: clock,
    rendererMode: 'canvas2d-pixels',
  })
  cleanups.push(() => renderer.dispose())
  clock.flushFrame()
  const output = canvas.getContext('2d')!
  const expected = output.getImageData(0, 0, canvas.width, canvas.height).data
  canvas.dispatchEvent(new Event('contextlost', { cancelable: true }))
  renderer.refreshRows(0, 3)
  expect(() => clock.flushFrame()).toThrow('awaiting restoration')
  output.reset()
  canvas.dispatchEvent(new Event('contextrestored'))
  clock.flushFrame()
  expect(output.getImageData(0, 0, canvas.width, canvas.height).data).toEqual(expected)
})

it('rejects framebuffer reallocation during synchronous presentation and disposes its alias', async () => {
  const canvas = document.createElement('canvas')
  const output = canvas.getContext('2d')!
  const kernel = await ComposeKernel.create()
  const target = new PixelDrawTarget(kernel, output)
  cleanups.push(() => target.dispose())
  target.resize(24, 20, 20)
  const submit = output.putImageData.bind(output)
  vi.spyOn(output, 'putImageData').mockImplementation((...args) => {
    expect(() => target.resize(48, 20, 20)).toThrow('presentation')
    expect(() => target.dispose()).toThrow('presentation')
    submit(...args)
  })
  target.present()
  expect(target.frame.getImage().data.buffer).toBe(kernel.memory.buffer)
  target.dispose()
  expect(() => target.frame.getImage()).toThrow('unavailable')
})

it.each([
  ['canvas2d-fill-text', 0],
  ['canvas2d-fill-text', -1],
  ['canvas2d-pixels', 0],
  ['canvas2d-pixels', -1],
] as const)(
  'settles a clipped family owner in a tiny %s viewport with letter spacing %s',
  async (rendererMode, letterSpacing) => {
    // Keep the cursor on the glyph's row so reflow leaves that row in view.
    const { state, terminal } = await native('\x1b[?25l\x1b[?2027h👨‍👩‍👧‍👦\x1b[H', 2, 1)
    const font = fitTerminalFont(
      document,
      {
        family: 'monospace',
        size: 16,
        weight: 400,
        boldWeight: 700,
        lineHeight: 1,
        letterSpacing,
      },
      1,
    )
    const canvas = document.createElement('canvas')
    const clock = new TestClock()
    let frames = 0
    const renderer = await CanvasTerminalRenderer.create({
      canvas,
      columns: 2,
      rows: 1,
      font,
      renderState: state,
      schedulerClock: clock,
      rendererMode,
      theme: {
        background: { r: 0, g: 0, b: 0 },
        foreground: { r: 255, g: 255, b: 255 },
        minimumContrast: 1,
      },
      onFrame: () => {
        frames += 1
      },
    })
    cleanups.push(() => renderer.dispose())
    expect(() => clock.flushFrame()).not.toThrow()
    expect(frames).toBe(1)
    expect(renderer.hasPendingFrame).toBe(false)
    const output = canvas.getContext('2d')!
    const first = output.getImageData(0, 0, canvas.width, canvas.height).data
    expect(first.some((channel, index) => index % 4 !== 3 && channel > 0)).toBe(true)
    const readback = vi.spyOn(OffscreenCanvasRenderingContext2D.prototype, 'getImageData')
    renderer.refreshRows(0, 0)
    clock.flushFrame()
    expect(frames).toBe(2)
    expect(renderer.hasPendingFrame).toBe(false)
    expect(output.getImageData(0, 0, canvas.width, canvas.height).data).toEqual(first)
    expect(readback).not.toHaveBeenCalled()
    readback.mockRestore()
    for (const columns of [8, 2]) {
      terminal.resize({ columns, rows: 1 })
      expect(() => renderer.resize({ columns, rows: 1 })).not.toThrow()
      expect(renderer.hasPendingFrame).toBe(false)
    }
    expect(frames).toBe(4)
    expect(output.getImageData(0, 0, canvas.width, canvas.height).data).toEqual(first)
    document.body.append(canvas)
    cleanups.push(() => canvas.remove())
    await page.screenshot({
      element: canvas,
      path: `../../../.artifacts/canvas-clipped-${rendererMode}-${letterSpacing}.png`,
      scale: 'css',
    })
  },
)

it('clips sparse pixel rows and commits damage only after a successful paint', async () => {
  const canvas = document.createElement('canvas')
  canvas.width = 12
  canvas.height = 20
  const output = canvas.getContext('2d')!
  const kernel = await ComposeKernel.create()
  const target = new PixelDrawTarget(kernel, output)
  cleanups.push(() => target.dispose())
  target.resize(12, 20, 20)
  target.present()
  const upload = vi.spyOn(output, 'putImageData')
  const color = new CanvasColorCache(1).paint({ r: 60, g: 90, b: 120 })

  target.beginRowClip(4, 0, 3, 20)
  target.fillRect(0, 0, 12, 20, color)
  target.endRowClip(false)
  target.present()
  expect(upload).not.toHaveBeenCalled()

  target.beginRowClip(4, 0, 3, 20)
  target.fillRect(0, 0, 12, 20, color)
  target.endRowClip(true)
  target.present()
  expect(upload.mock.calls.map(([, , , x, y, width, height]) => [x, y, width, height])).toEqual([
    [4, 0, 3, 20],
  ])
  expect(Array.from(output.getImageData(3, 0, 5, 1).data)).toEqual([
    0, 0, 0, 0, 60, 90, 120, 255, 60, 90, 120, 255, 60, 90, 120, 255, 0, 0, 0, 0,
  ])
})

it('keeps packed paint colors independent of draw opacity', async () => {
  const canvas = document.createElement('canvas')
  canvas.width = 40
  canvas.height = 20
  const output = canvas.getContext('2d')!
  const kernel = await ComposeKernel.create()
  const target = new PixelDrawTarget(kernel, output)
  cleanups.push(() => target.dispose())
  target.resize(40, 20, 20)
  const colors = new CanvasColorCache(1)
  const original = colors.paint({ r: 18.4, g: 100.5, b: 230.6 })
  const alternate = colors.paint({ r: 200, g: 19, b: 80 })
  target.beginRowClip(0, 0, 40, 20)
  target.fillRect(0, 0, 1, 1, original)
  target.fillRect(1, 0, 1, 1, original, 0.5)
  target.fillRect(2, 0, 1, 1, alternate)
  target.fillRect(3, 0, 1, 1, original)
  target.endRowClip(true)
  expect(target.frame.getImage().data.slice(0, 16)).toEqual(
    new Uint8ClampedArray([
      18, 101, 231, 255, 18, 101, 231, 128, 200, 19, 80, 255, 18, 101, 231, 255,
    ]),
  )
  const paint = () => {
    target.beginRowClip(0, 0, 40, 20)
    target.clearRect(0, 0, 40, 20)
    target.fillRect(1.5, 1.5, 5, 5, original)
    target.strokeRect(10.5, 2.5, 5, 5, 1, alternate)
    target.fillRect(20.5, 1.5, 5, 5, original)
    target.endRowClip(true)
  }
  paint()
  const cold = target.frame.getImage().data.slice()
  paint()
  expect(target.frame.getImage().data).toEqual(cold)
  target.invalidate()
  target.setFont(fittedFont())
  paint()
  expect(target.frame.getImage().data).toEqual(cold)
})

it('keeps packed glyph variants distinct and clears font-scoped stamps across memory growth', async () => {
  const canvas = document.createElement('canvas')
  canvas.width = 240
  canvas.height = 40
  const kernel = await ComposeKernel.create()
  const target = new PixelDrawTarget(kernel, canvas.getContext('2d')!)
  cleanups.push(() => target.dispose())
  target.resize(canvas.width, canvas.height, 20)
  target.setFont(fittedFont())
  const colors = new CanvasColorCache(1)
  target.beginRowClip(0, 0, canvas.width, 20)
  const common = {
    cellSpan: 1,
    foreground: { r: 220, g: 220, b: 220 },
    italic: false,
    text: 'W',
    weight: 'normal',
  } as const
  const variants = [
    common,
    { ...common, cellSpan: 2 },
    { ...common, italic: true },
    { ...common, weight: 'bold' as const },
    { ...common, text: 'M' },
    { ...common, text: '👩‍💻' },
    { ...common, text: '👩‍💻', foreground: { r: 19, g: 70, b: 200 } },
    { ...common, text: 'é' },
    { ...common, text: '["W",1]' },
  ]
  const drawGlyph = (input: (typeof variants)[number], x: number) => {
    const style = Number(input.weight === 'bold') + Number(input.italic) * 2
    target.drawGlyph(input.text, x, 0, input.cellSpan, style, colors.paint(input.foreground), 1)
  }
  for (const input of variants) drawGlyph(input, 0)
  const cold = { ...target.cache.metrics }
  expect(cold.rasterCalls).toBe(variants.length)
  expect(cold.residentEntries).toBe(variants.length)
  // Grayscale stamps reuse the resident alpha mask across distinct foreground colors.
  drawGlyph({ ...common, foreground: { r: 19, g: 70, b: 200 } }, 20)
  expect(target.cache.metrics.rasterCalls).toBe(cold.rasterCalls)
  expect(target.cache.metrics.residentEntries).toBe(cold.residentEntries)
  expect(target.cache.metrics.hits).toBe(cold.hits + 1)
  const afterTinted = { ...target.cache.metrics }
  const first = target.frame.getImage()
  const owned = first.data.slice()
  const memory = first.data.buffer
  kernel.memory.grow(1)
  expect(memory.byteLength).toBe(0)
  expect(owned.some((channel) => channel !== 0)).toBe(true)
  for (const input of variants) drawGlyph(input, 0)
  expect(target.cache.metrics.rasterCalls).toBe(cold.rasterCalls)
  expect(target.cache.metrics.stampCopies).toBe(cold.stampCopies)
  expect(target.cache.metrics.hits - afterTinted.hits).toBe(variants.length)
  expect(target.frame.getImage().data.buffer).toBe(kernel.memory.buffer)
  const nextFont = { ...fittedFont(), settings: { ...fittedFont().settings, size: 18 } }
  target.setFont(nextFont)
  expect(target.cache.metrics.residentEntries).toBe(0)
  for (const input of variants) drawGlyph(input, 0)
  expect(target.cache.metrics.rasterCalls - cold.rasterCalls).toBe(variants.length)
  expect(target.cache.metrics.residentEntries).toBe(variants.length)
})

it('treats empty, out-of-frame and post-resize row clips as no-ops without stamp work', async () => {
  const canvas = document.createElement('canvas')
  canvas.width = 24
  canvas.height = 40
  const output = canvas.getContext('2d')!
  const kernel = await ComposeKernel.create()
  const target = new PixelDrawTarget(kernel, output)
  cleanups.push(() => target.dispose())
  target.resize(12, 20, 20)
  target.setFont(fittedFont())
  target.present()
  const upload = vi.spyOn(output, 'putImageData')
  const color = new CanvasColorCache(1).paint({ r: 60, g: 90, b: 120 })

  const emptyClips = [
    [4, 20, 3, 20],
    [4, 40, 3, 20],
    [4, 0, 3, 0],
    [4, -20, 3, 10],
    [20, 0, 4, 20],
    [-10, 0, 4, 20],
    [4, 0, -2, 20],
  ] as const
  for (const [x, y, width, height] of emptyClips) {
    target.beginRowClip(x, y, width, height)
    target.clearRect(0, 0, 12, 20)
    target.fillRect(0, 0, 12, 20, color)
    target.fillRect(1.5, 1.5, 4, 4, color)
    target.strokeRect(1.5, 1.5, 4, 4, 1, color)
    target.strokeUnderline(0, 10, 8, color, [2, 2])
    target.drawGlyph('W', 0, 0, 1, 0, color, 1)
    target.endRowClip(true)
  }
  target.present()
  expect(upload).not.toHaveBeenCalled()
  expect(target.cache.metrics.rasterCalls).toBe(0)
  expect(target.cache.metrics.residentEntries).toBe(0)

  target.beginRowClip(4, 0, 3, 20)
  target.clearRect(20, 0, 4, 20)
  target.clearRect(0, 40, 12, 20)
  target.fillRect(20, 0, 4, 20, color)
  target.fillRect(0, 40, 12, 20, color)
  target.fillRect(8.5, 1.5, 3, 3, color)
  target.strokeRect(10.5, 1.5, 3, 3, 1, color)
  target.strokeUnderline(10, 10, 4, color, [2, 2])
  target.endRowClip(false)
  target.present()
  expect(upload).not.toHaveBeenCalled()
  expect(target.cache.metrics.rasterCalls).toBe(0)
  expect(target.cache.metrics.residentEntries).toBe(0)

  target.resize(24, 40, 20)
  target.beginRowClip(12, 20, 12, 20)
  target.resize(12, 20, 20)
  target.present()
  upload.mockClear()
  target.clearRect(0, 0, 12, 20)
  target.fillRect(0, 0, 12, 20, color)
  target.drawGlyph('W', 0, 0, 1, 0, color, 1)
  target.endRowClip(true)
  target.present()
  expect(upload).not.toHaveBeenCalled()
  expect(target.cache.metrics.rasterCalls).toBe(0)

  target.beginRowClip(-2, 0, 5, 20)
  target.fillRect(0, 0, 12, 20, color)
  target.endRowClip(true)
  target.endRowClip(true)
  target.present()
  expect(upload.mock.calls.map(([, , , x, y, width, height]) => [x, y, width, height])).toEqual([
    [0, 0, 3, 20],
  ])
  expect(Array.from(output.getImageData(0, 0, 4, 1).data)).toEqual([
    60, 90, 120, 255, 60, 90, 120, 255, 60, 90, 120, 255, 0, 0, 0, 0,
  ])
})
