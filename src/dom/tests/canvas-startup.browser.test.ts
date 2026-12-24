import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { resolveStartupBackend } from '../../../packages/shaders/src/canvas-image.js'
import { createGhosttyWebGpuTerminalFromSession } from '../../../dist/dom/terminal.js'
import { Terminal, TerminalSession } from '../../../dist/index.js'
import { CanvasTerminalRenderer } from '../../../dist/render/canvas/renderer.js'
import { WebGlTerminalRenderer } from '../../../dist/render/webgl/renderer.js'
import {
  WebGpuTerminalRenderer,
  WebGpuUnavailableError,
} from '../../../dist/render/webgpu/renderer.js'
import { restoreRendererNavigator, stubRendererNavigator } from '../../render/tests/navigator.js'
import {
  breakShaders,
  holdCompile,
  loseContextOnResult,
} from '../../render/webgl/tests/hold-compile.js'

const cleanups: (() => void)[] = []
const hideCursor = '\x1b[?25l'
const holdOutput = '\x1b[?2026h'
const releaseOutput = '\x1b[?2026l'

afterEach(() => {
  for (const cleanup of cleanups.splice(0).toReversed()) cleanup()
  vi.restoreAllMocks()
})

async function open(
  rendererMode: 'auto' | 'webgl2' | 'webgpu',
  extra: {
    readonly compositorAsset?: string
    readonly renderWhenOffscreen?: boolean
    readonly activateUri?: (uri: string) => void
    readonly linkActivationModifier?: (event: MouseEvent) => boolean
    readonly place?: (host: HTMLElement) => void
  } = {},
) {
  const host = document.createElement('div')
  host.style.cssText = 'width:320px;height:100px'
  document.body.append(host)
  cleanups.push(() => host.remove())
  extra.place?.(host)

  const terminal = await Terminal.create({
    rendererMode,
    appearance: {
      cursor: { blink: false },
      font: { family: 'monospace', size: 16 },
    },
    compositorAsset: extra.compositorAsset,
    fitEnvironment: { getPixelRatio: () => 1 },
    linkActivationModifier: extra.linkActivationModifier,
    links: extra.activateUri ? { activateUri: extra.activateUri } : undefined,
    padding: { left: 5, right: 3, top: 4, bottom: 2 },
    renderWhenOffscreen: extra.renderWhenOffscreen ?? true,
    scrollbar: false,
  })
  cleanups.push(() => terminal.dispose())
  await terminal.open(host)
  const canvas = terminal.canvas
  if (!canvas) throw new Error('Expected an open terminal canvas')
  expect(terminal.diagnostics.rendererBackend).toBe('canvas2d')
  return { host, terminal, canvas }
}

function pixels(canvas: HTMLCanvasElement): number {
  return canvas.width * canvas.height
}

function image(canvas: HTMLCanvasElement): ImageData {
  const copy = document.createElement('canvas')
  copy.width = canvas.width
  copy.height = canvas.height
  const context = copy.getContext('2d', { willReadFrequently: true })
  if (!context) throw new Error('Expected a Canvas 2D context')
  context.drawImage(canvas, 0, 0)
  return context.getImageData(0, 0, copy.width, copy.height)
}

function visiblePixelDifference(
  before: ImageData,
  after: ImageData,
  background: readonly number[],
): number {
  expect([after.width, after.height]).toEqual([before.width, before.height])
  let maxDelta = 0
  for (let i = 0; i < before.data.length; i += 4) {
    const beforeAlpha = before.data[i + 3]! / 255
    const afterAlpha = after.data[i + 3]! / 255
    for (let channel = 0; channel < 3; channel += 1) {
      const bg = background[channel]!
      const first = Math.round(bg + (before.data[i + channel]! - bg) * beforeAlpha)
      const next = Math.round(bg + (after.data[i + channel]! - bg) * afterAlpha)
      maxDelta = Math.max(maxDelta, Math.abs(first - next))
    }
  }
  return maxDelta
}

function holdCanvas() {
  const gate = Promise.withResolvers<void>()
  onTestFinished(() => gate.resolve())
  const create = CanvasTerminalRenderer.create.bind(CanvasTerminalRenderer)
  return {
    release: gate.resolve,
    create: vi.spyOn(CanvasTerminalRenderer, 'create').mockImplementation(async (options) => {
      await gate.promise
      return create(options)
    }),
  }
}

function holdWebGl() {
  const gate = Promise.withResolvers<void>()
  onTestFinished(() => gate.resolve())
  const create = WebGlTerminalRenderer.create.bind(WebGlTerminalRenderer)
  return {
    release: gate.resolve,
    create: vi.spyOn(WebGlTerminalRenderer, 'create').mockImplementation(async (options) => {
      await gate.promise
      return create(options)
    }),
  }
}

function holdWebGpu() {
  const gate = Promise.withResolvers<void>()
  onTestFinished(() => gate.resolve())
  const create = WebGpuTerminalRenderer.create.bind(WebGpuTerminalRenderer)
  return {
    release: gate.resolve,
    create: vi.spyOn(WebGpuTerminalRenderer, 'create').mockImplementation(async (options) => {
      await gate.promise
      return create(options)
    }),
  }
}

it.for(['webgl2', 'webgpu'] as const)(
  'matches the last Canvas and first %s pixels',
  async (backend, context) => {
    if (backend === 'webgl2' && !document.createElement('canvas').getContext('webgl2')) {
      context.skip('WebGL2 is unavailable')
      return
    }
    if (backend === 'webgpu' && !(await navigator.gpu?.requestAdapter())) {
      context.skip('WebGPU has no adapter')
      return
    }
    const gpu = backend === 'webgl2' ? holdWebGl() : holdWebGpu()
    const { terminal, canvas } = await open(backend)
    terminal.focus()
    terminal.write(
      '\x1b[4m   \x1b[0m \x1b[38;2;255;0;0m██\x1b[0m\r\nhello Ω界\r\n' +
        '\x1b[4:2m  \x1b[4:3m  \x1b[4:4m  \x1b[4:5m  \x1b[9m  \x1b[53m  \x1b[0m',
    )
    terminal.selectRange({ x: 0, y: 1 }, { x: 2, y: 1 })
    await expect.poll(() => terminal.visibleLines()[1]?.trimEnd()).toBe('hello Ω界')
    await expect.poll(() => gpu.create.mock.calls.length).toBe(1)
    const before = image(canvas)
    expect(before.data.some((channel) => channel > 0)).toBe(true)
    let retiredPixels: number | undefined
    let firstGpuFrame: ImageData | undefined
    terminal.on('frame', () => {
      const candidate = terminal.canvas
      if (candidate && terminal.diagnostics.rendererBackend === backend) {
        retiredPixels ??= pixels(canvas)
        firstGpuFrame ??= image(candidate)
      }
    })

    const firstCell = terminal.appearance.grid
    const underline = (data: ImageData) =>
      Array.from(
        { length: firstCell.cellHeight },
        (_, y) => data.data[(y * data.width + 1) * 4 + 3],
      )
    const expectedUnderline = Array.from({ length: firstCell.cellHeight }, (_, y) =>
      y === firstCell.cellHeight - 2 ? 255 : 0,
    )
    expect(underline(before)).toEqual(expectedUnderline)
    gpu.release()
    await expect.poll(() => terminal.diagnostics.rendererBackend).toBe(backend)
    expect(firstGpuFrame).toBeDefined()
    if (!firstGpuFrame) throw new Error('Expected the first GPU frame')
    expect(canvas.isConnected).toBe(false)
    expect(retiredPixels).toBe(0)
    expect(terminal.canvas?.style.padding).toBe(canvas.style.padding)
    expect(terminal.getSelection()).toBe('hel')
    expect(document.activeElement).toBe(terminal.textarea)
    expect(underline(firstGpuFrame)).toEqual(expectedUnderline)
    // Compare what the browser displays over the terminal's background.
    const { r, g, b } = terminal.appearance.rendererTheme.background
    expect(visiblePixelDifference(before, firstGpuFrame, [r, g, b])).toBeLessThanOrEqual(4)
  },
)

it('preserves scrollback and resize during warm-up and waits for synchronized output', async () => {
  const gpu = holdWebGl()
  const { terminal, host, canvas } = await open('webgl2')
  terminal.write(
    hideCursor + Array.from({ length: 30 }, (_, line) => `old line ${line}\r\n`).join(''),
  )
  terminal.scrollToTop()
  await expect.poll(() => terminal.visibleLines()[0]?.trimEnd()).toBe('old line 0')
  const width = canvas.width
  host.style.width = '380px'
  await expect.poll(() => canvas.width).toBeGreaterThan(width)
  const resizedWidth = canvas.width
  const view = terminal.visibleLines()
  terminal.write(holdOutput + 'synchronized write')
  gpu.release()
  await expect.poll(() => gpu.create.mock.results[0]?.type).toBe('return')
  const staged = gpu.create.mock.results[0]
  if (staged?.type !== 'return') throw new Error('WebGL2 creation did not start')
  await staged.value
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
  expect(terminal.canvas).toBe(canvas)
  expect(canvas.width).toBe(resizedWidth)
  expect(terminal.visibleLines()).toEqual(view)

  terminal.write(releaseOutput)
  await expect.poll(() => terminal.diagnostics.rendererBackend).toBe('webgl2')
  expect(pixels(canvas)).toBe(0)
  expect(terminal.canvas?.width).toBe(resizedWidth)
  expect(terminal.visibleLines()).toEqual(view)
  terminal.scrollToBottom()
  await expect
    .poll(() => terminal.visibleLines().some((line) => line.includes('synchronized write')))
    .toBe(true)
})

it('restores a nonblinking cursor in silence after GPU adoption during a prompt gap', async () => {
  const gpu = holdWebGl()
  const { terminal, canvas } = await open('webgl2')
  terminal.focus()
  terminal.write('\x1b]133;A\x07$ \x1b]133;B\x07')
  const cursor = () => terminal.submittedFrame?.paintedCursor
  await expect.poll(cursor).toMatchObject({ x: 2, visible: true })
  const now = vi.spyOn(performance, 'now').mockReturnValue(0)
  terminal.key({ code: 'Enter', action: 'press', composing: false, text: '' })
  terminal.write('\r\n')
  await expect.poll(cursor).toMatchObject({ x: 0, visible: false })

  gpu.release()
  await expect.poll(() => terminal.diagnostics.rendererBackend).toBe('webgl2')
  expect(pixels(canvas)).toBe(0)
  expect(cursor()).toMatchObject({ x: 0, visible: false })
  now.mockReturnValue(50)
  await expect.poll(cursor).toMatchObject({ x: 0, visible: true })
})

it('keeps Canvas live when the GPU fails to start', async () => {
  const attempted = vi
    .spyOn(WebGlTerminalRenderer, 'create')
    .mockRejectedValue(new Error('GPU startup failed'))
  const { terminal, canvas } = await open('webgl2')
  await expect.poll(() => attempted.mock.calls.length).toBe(1)
  terminal.write('still painting')
  await expect.poll(() => terminal.visibleLines()[0]?.trimEnd()).toBe('still painting')
  expect(terminal.canvas).toBe(canvas)
  expect(terminal.diagnostics.rendererBackend).toBe('canvas2d')
  expect(pixels(canvas)).toBeGreaterThan(0)
})

it.for(['paint', 'adoption'] as const)('keeps Canvas 2D live on failed GPU %s', async (failure) => {
  const gpu = holdWebGl()
  const { terminal, canvas } = await open('webgl2')
  terminal.write(hideCursor + 'keep me')
  await expect.poll(() => terminal.visibleLines()[0]?.trimEnd()).toBe('keep me')
  const before = image(canvas)
  const attempt =
    failure === 'paint'
      ? vi.spyOn(WebGlTerminalRenderer.prototype, 'paintPending').mockReturnValue(false)
      : vi.spyOn(canvas, 'replaceWith').mockImplementationOnce(() => {
          throw new Error('Cannot adopt the replacement canvas')
        })
  gpu.release()
  await expect.poll(() => attempt.mock.calls.length).toBe(1)
  expect(terminal.canvas).toBe(canvas)
  expect(terminal.diagnostics.rendererBackend).toBe('canvas2d')
  expect(image(canvas).data).toEqual(before.data)
  terminal.write(' live')
  await expect.poll(() => terminal.visibleLines()[0]?.trimEnd()).toBe('keep me live')
})

it('retires the startup canvas if the terminal closes during the first GPU paint', async () => {
  const gpu = holdWebGl()
  const { terminal, host, canvas } = await open('webgl2')
  let beforeClose: number | undefined
  vi.spyOn(WebGlTerminalRenderer.prototype, 'paintPending').mockImplementationOnce(() => {
    beforeClose = pixels(canvas)
    terminal.dispose()
    return false
  })
  gpu.release()
  await expect.poll(() => beforeClose).toBeGreaterThan(0)
  expect(pixels(canvas)).toBe(0)
  expect(host.querySelector('canvas')).toBeNull()
  expect(terminal.hasPendingFrame).toBe(false)
})

it('starts no GPU renderer once the terminal has closed', async () => {
  const gpu = holdWebGl()
  const { terminal, host, canvas } = await open('webgl2')
  terminal.write('before closing')
  await expect.poll(() => gpu.create.mock.calls.length).toBe(1)
  const staged = gpu.create.mock.calls[0]![0].canvas
  terminal.dispose()
  expect(pixels(canvas)).toBe(0)
  gpu.release()
  const attempt = gpu.create.mock.results[0]
  if (attempt?.type !== 'return') throw new Error('WebGL2 creation did not start')
  await expect(attempt.value.then(({ backend }) => backend)).rejects.toBeDefined()
  expect((staged.getContext('webgl2') as WebGL2RenderingContext).isContextLost()).toBe(true)
  expect([staged.width, staged.height]).toEqual([0, 0])
  expect(terminal.hasPendingFrame).toBe(false)
  expect(host.querySelector('canvas')).toBeNull()
})

it('retires only the startup canvas across WebGPU, WebGL2 and Canvas 2D fallback', async () => {
  stubRendererNavigator({ platform: 'MacIntel', userAgent: '' })
  cleanups.push(restoreRendererNavigator)
  const unavailable = vi
    .spyOn(WebGpuTerminalRenderer, 'create')
    .mockRejectedValue(new WebGpuUnavailableError('adapter', 'No supported adapter'))
  const { terminal, canvas: startup } = await open('auto')
  terminal.write('before loss')
  await expect.poll(() => terminal.diagnostics.rendererBackend).toBe('webgl2')
  const canvas = terminal.canvas
  expect(unavailable).toHaveBeenCalledOnce()
  expect(pixels(startup)).toBe(0)
  const loss = canvas?.getContext('webgl2')?.getExtension('WEBGL_lose_context')
  if (!loss) throw new Error('Expected WEBGL_lose_context')
  loss.loseContext()
  await expect.poll(() => terminal.diagnostics.rendererBackend).toBe('canvas2d')
  terminal.write(' after loss')
  await expect.poll(() => terminal.visibleLines()[0]?.trimEnd()).toBe('before loss after loss')
  expect(terminal.canvas).not.toBe(canvas)
  expect(terminal.canvas).not.toBe(startup)
  expect(terminal.canvas?.width).toBeGreaterThan(0)
  expect(terminal.canvas?.height).toBeGreaterThan(0)
})

it('restores the WebGPU device after the handoff', async (context) => {
  if (!(await navigator.gpu?.requestAdapter())) {
    context.skip('WebGPU has no adapter')
    return
  }
  const create = WebGpuTerminalRenderer.create.bind(WebGpuTerminalRenderer)
  const started = Promise.withResolvers<WebGpuTerminalRenderer>()
  vi.spyOn(WebGpuTerminalRenderer, 'create').mockImplementation(async (options) => {
    const renderer = await create(options)
    started.resolve(renderer)
    return renderer
  })
  const { terminal, canvas: startup } = await open('webgpu')
  terminal.write('before loss')
  const renderer = await started.promise
  const device: unknown = Reflect.get(renderer, 'device')
  if (!(device instanceof GPUDevice)) throw new Error('Expected a WebGPU device')
  let canvas: HTMLCanvasElement | undefined
  terminal.onFrame(() => {
    if (canvas || terminal.canvas === startup) return
    canvas = terminal.canvas
    device.destroy()
  })
  await expect.poll(() => renderer.metrics.deviceRestores).toBe(1)
  expect(pixels(startup)).toBe(0)
  await expect.poll(() => renderer.metrics.submittedFrames).toBeGreaterThan(1)
  expect(terminal.visibleLines()[0]?.trimEnd()).toBe('before loss')
  terminal.write(' after loss')
  await expect.poll(() => terminal.visibleLines()[0]?.trimEnd()).toBe('before loss after loss')
  expect(terminal.canvas).toBe(canvas)
})

it('defers GPU handoff during a modified OSC 8 link click', async () => {
  const gpu = holdWebGl()
  const activated: string[] = []
  const { terminal, canvas } = await open('webgl2', {
    activateUri: (uri) => {
      activated.push(uri)
    },
    linkActivationModifier: (event) => event.ctrlKey,
  })
  terminal.write(`${hideCursor}\x1b]8;;https://example.com/click\x07click-here\x1b]8;;\x07`)
  await expect.poll(() => terminal.visibleLines()[0]?.trimEnd()).toBe('click-here')
  await expect.poll(() => gpu.create.mock.calls.length).toBe(1)

  const point = await ctrlPressLinkWhileGpuHeld(terminal, canvas, gpu)
  expect(terminal.canvas).toBe(canvas)

  ctrlReleaseLink(canvas, point)
  await expect.poll(() => activated).toEqual(['https://example.com/click'])
  await expect.poll(() => terminal.diagnostics.rendererBackend).toBe('webgl2')
  expect(terminal.canvas).not.toBe(canvas)
})

it('preserves keyboard link focus across GPU handoff and activates it with Enter', async () => {
  const gpu = holdWebGl()
  const activated: string[] = []
  const { terminal } = await open('webgl2', {
    activateUri: (uri) => {
      activated.push(uri)
    },
  })
  terminal.write(`${hideCursor}\x1b]8;;https://example.com/key\x07open-link\x1b]8;;\x07`)
  await expect.poll(() => terminal.visibleLines()[0]?.trimEnd()).toBe('open-link')
  await expect.poll(() => gpu.create.mock.calls.length).toBe(1)

  await expect(terminal.focusNextLink()).resolves.toBe(true)
  const focused = document.activeElement
  expect(focused?.classList.contains('ghostty-webgpu-link')).toBe(true)

  gpu.release()
  await expect.poll(() => terminal.diagnostics.rendererBackend).toBe('webgl2')
  expect(document.activeElement).toBe(focused)

  focused?.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
  )
  await expect.poll(() => activated).toEqual(['https://example.com/key'])
})

it('hands off to GPU when synchronized output expires by timeout', async () => {
  const gpu = holdWebGl()
  const { terminal, canvas } = await open('webgl2')
  terminal.write(`${hideCursor}before hold`)
  await expect.poll(() => terminal.visibleLines()[0]?.trimEnd()).toBe('before hold')
  await expect.poll(() => gpu.create.mock.calls.length).toBe(1)

  terminal.write(`${holdOutput}\r\ntimed out text`)
  gpu.release()
  const staged = gpu.create.mock.results[0]
  if (staged?.type !== 'return') throw new Error('WebGL2 creation did not start')
  await staged.value
  await new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  )
  expect(terminal.diagnostics.rendererBackend).toBe('canvas2d')
  expect(terminal.canvas).toBe(canvas)

  await expect.poll(() => terminal.visibleLines()[1]?.trimEnd()).toBe('timed out text')
  await expect.poll(() => terminal.diagnostics.rendererBackend).toBe('webgl2')
  expect(terminal.canvas).not.toBe(canvas)
})

it('wakes GPU handoff when the host intercepts a modified link click', async () => {
  const gpu = holdWebGl()
  const activated: string[] = []
  const { terminal, canvas } = await open('webgl2', {
    activateUri: (uri) => {
      activated.push(uri)
    },
    linkActivationModifier: (event) => event.ctrlKey,
  })
  terminal.write(`${hideCursor}\x1b]8;;https://example.com/intercept\x07intercept-me\x1b]8;;\x07`)
  await expect.poll(() => terminal.visibleLines()[0]?.trimEnd()).toBe('intercept-me')
  await expect.poll(() => gpu.create.mock.calls.length).toBe(1)

  const suppressClick = (event: MouseEvent): void => {
    event.stopPropagation()
  }
  document.addEventListener('click', suppressClick, { capture: true })
  cleanups.push(() => document.removeEventListener('click', suppressClick, { capture: true }))

  const point = await ctrlPressLinkWhileGpuHeld(terminal, canvas, gpu)

  ctrlReleaseLink(canvas, point)
  await expect.poll(() => terminal.diagnostics.rendererBackend).toBe('webgl2')
  expect(activated).toEqual([])
})

type HeldWebGl = ReturnType<typeof holdWebGl>
type LinkPoint = { readonly clientX: number; readonly clientY: number }

// Ctrl-presses the third cell of row 0, then lets the held WebGL2 creation finish while the
// press is still down; the canvas fallback must keep painting until the gesture ends.
async function ctrlPressLinkWhileGpuHeld(
  terminal: Terminal,
  canvas: HTMLCanvasElement,
  gpu: HeldWebGl,
): Promise<LinkPoint> {
  const rect = canvas.getBoundingClientRect()
  const { cellWidth, cellHeight } = terminal.appearance.grid
  const clientX = rect.left + 5 + cellWidth * 2
  const clientY = rect.top + 4 + cellHeight * 0.5
  vi.spyOn(canvas, 'setPointerCapture').mockImplementation(() => {})
  vi.spyOn(canvas, 'hasPointerCapture').mockReturnValue(true)
  vi.spyOn(canvas, 'releasePointerCapture').mockImplementation(() => {})
  canvas.dispatchEvent(
    new PointerEvent('pointerdown', {
      bubbles: true,
      button: 0,
      buttons: 1,
      cancelable: true,
      clientX,
      clientY,
      ctrlKey: true,
      pointerId: 1,
    }),
  )
  gpu.release()
  const staged = gpu.create.mock.results[0]
  if (staged?.type !== 'return') throw new Error('WebGL2 creation did not start')
  await staged.value
  await new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  )
  expect(terminal.diagnostics.rendererBackend).toBe('canvas2d')
  return { clientX, clientY }
}

function ctrlReleaseLink(canvas: HTMLCanvasElement, { clientX, clientY }: LinkPoint): void {
  canvas.dispatchEvent(
    new PointerEvent('pointerup', {
      bubbles: true,
      button: 0,
      buttons: 0,
      cancelable: true,
      clientX,
      clientY,
      ctrlKey: true,
      pointerId: 1,
    }),
  )
  canvas.dispatchEvent(
    new MouseEvent('click', {
      bubbles: true,
      button: 0,
      cancelable: true,
      clientX,
      clientY,
      ctrlKey: true,
    }),
  )
}

function nextAnimationFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()))
}

it('opens already fitted so the first frame and GPU handoff never flash an 80x24 canvas', async () => {
  const host = document.createElement('div')
  host.style.cssText = 'width:960px;height:320px'
  document.body.append(host)
  cleanups.push(() => host.remove())

  const startup = holdCanvas()
  const gpu = holdWebGl()

  const terminal = await Terminal.create({
    rendererMode: 'webgl2',
    appearance: {
      cursor: { blink: false },
      font: { family: 'monospace', size: 6, lineHeight: 0.75 },
    },
    fitEnvironment: { getPixelRatio: () => 1 },
    renderWhenOffscreen: true,
    scrollbar: false,
  })
  cleanups.push(() => terminal.dispose())

  const frameSizes: Array<{ width: number; height: number }> = []
  terminal.onFrame(() => {
    const live = terminal.canvas
    if (!live) return
    const rect = live.getBoundingClientRect()
    frameSizes.push({ width: Math.round(rect.width), height: Math.round(rect.height) })
  })

  const startupRects: Array<{ width: number; height: number }> = []
  const sampleLiveRect = (): void => {
    const live = host.querySelector<HTMLCanvasElement>('.ghostty-webgpu-canvas')
    if (!live) return
    const rect = live.getBoundingClientRect()
    startupRects.push({ width: Math.round(rect.width), height: Math.round(rect.height) })
  }

  const opening = terminal.open(host)
  await expect.poll(() => startup.create.mock.calls.length).toBe(1)
  await nextAnimationFrame()
  sampleLiveRect()
  await nextAnimationFrame()
  sampleLiveRect()

  startup.release()
  await opening

  const expected = terminal.appearance.grid
  expect(expected.columns).toBeGreaterThan(100)
  expect(expected.rows).toBeGreaterThan(30)

  const expectedWidth = Math.round(expected.columns * expected.cellWidth)
  const expectedHeight = Math.round(expected.rows * expected.cellHeight)
  expect(expectedWidth).toBeGreaterThan(900)
  expect(expectedHeight).toBeGreaterThan(300)

  terminal.write(`${hideCursor}${'#'.repeat(expected.columns)}`)
  await expect.poll(() => frameSizes.length).toBeGreaterThan(0)
  expect(terminal.diagnostics.rendererBackend).toBe('canvas2d')
  sampleLiveRect()

  gpu.release()
  await expect.poll(() => terminal.diagnostics.rendererBackend).toBe('webgl2')
  sampleLiveRect()

  expect(startupRects.length).toBeGreaterThanOrEqual(4)
  for (const rect of startupRects) {
    expect(rect).toEqual({ width: expectedWidth, height: expectedHeight })
  }
  expect(frameSizes.length).toBeGreaterThan(0)
  for (const rect of frameSizes) {
    expect(rect).toEqual({ width: expectedWidth, height: expectedHeight })
  }
})

it.for(['webgl2', 'webgpu'] as const)(
  'keeps a delayed %s startup surface empty until preparation',
  async (backend, context) => {
    if (backend === 'webgpu' && !(await navigator.gpu?.requestAdapter()))
      return context.skip('No WebGPU adapter')
    const gpu = backend === 'webgl2' ? holdWebGl() : holdWebGpu()
    const { terminal, canvas, host } = await open(backend)
    terminal.write('before')
    await expect.poll(() => gpu.create.mock.calls.length).toBe(1)
    const pending = gpu.create.mock.calls[0]![0].canvas as HTMLCanvasElement
    expect(terminal.releaseSurface()).toBe('released')
    terminal.write(' later')
    host.style.width = '400px'
    gpu.release()
    await gpu.create.mock.results[0]!.value
    expect(pixels(pending)).toBe(0)
    expect(pixels(canvas)).toBe(0)
    expect(terminal.visibleLines()[0]?.trimEnd()).toBe('before')
    expect(terminal.prepareSurface()).toBe('ready')
    expect(terminal.visibleLines()[0]?.trimEnd()).toBe('before later')
    await expect.poll(() => terminal.diagnostics.rendererBackend).toBe(backend)
    expect(terminal.canvas).toBe(pending)
    expect(pixels(pending)).toBeGreaterThan(0)
    expect(pixels(canvas)).toBe(0)
  },
)

it.for(['webgl2', 'webgpu'] as const)(
  'keeps delayed %s staging unbacked behind a prepared clipped Canvas',
  async (backend, context) => {
    if (backend === 'webgpu' && !(await navigator.gpu?.requestAdapter()))
      return context.skip('No WebGPU adapter')
    const gpu = backend === 'webgl2' ? holdWebGl() : holdWebGpu()
    const visibility = vi.spyOn(CanvasTerminalRenderer.prototype, 'setDocumentVisible')
    const { terminal, host, canvas } = await open(backend, { renderWhenOffscreen: false })
    terminal.write(hideCursor + 'before')
    await expect.poll(() => gpu.create.mock.calls.length).toBe(1)
    const staged = gpu.create.mock.calls[0]![0].canvas as HTMLCanvasElement
    host.style.position = 'fixed'
    host.style.top = '200vh'
    await expect.poll(() => visibility.mock.lastCall?.[0]).toBe(false)
    terminal.releaseSurface()
    terminal.write(' clipped')
    expect(terminal.prepareSurface()).toBe('ready')
    expect(terminal.visibleLines()[0]?.trimEnd()).toBe('before clipped')
    gpu.release()
    expect(await resolveStartupBackend(terminal, undefined)).toBe(backend)
    expect(terminal.canvas).toBe(canvas)
    expect(pixels(canvas)).toBeGreaterThan(0)
    expect([staged.width, staged.height]).toEqual([0, 0])
    if (backend === 'webgpu') expect(staged.getContext('webgpu')!.getConfiguration()).toBeNull()
    terminal.write(' later')
    host.style.top = '0'
    await expect.poll(() => terminal.canvas).toBe(staged)
    expect(terminal.visibleLines()[0]?.trimEnd()).toBe('before clipped later')
    expect(pixels(canvas)).toBe(0)
    expect(pixels(staged)).toBeGreaterThan(0)
  },
)

it('retires a claimed temporary WebGL backing on allocation failure', async () => {
  const gpu = holdWebGl()
  const { terminal, canvas } = await open('webgl2')
  terminal.write('still on Canvas')
  await expect.poll(() => gpu.create.mock.calls.length).toBe(1)
  const failed = gpu.create.mock.calls[0]![0].canvas
  const gl: { createBuffer(): WebGLBuffer | null } = WebGL2RenderingContext.prototype
  const allocation = vi.spyOn(gl, 'createBuffer').mockReturnValueOnce(null)
  gpu.release()
  expect(await resolveStartupBackend(terminal, undefined)).toBe('canvas2d')
  expect(allocation).toHaveBeenCalled()
  expect([failed.width, failed.height]).toEqual([0, 0])
  expect(terminal.canvas).toBe(canvas)
  expect(pixels(canvas)).toBeGreaterThan(0)
  expect(terminal.visibleLines()[0]?.trimEnd()).toBe('still on Canvas')
})

const hiddenPlaces = {
  'without a box': (host: HTMLElement) => {
    host.style.display = 'none'
    return () => host.style.removeProperty('display')
  },
  'outside the viewport': (host: HTMLElement) => {
    host.style.position = 'fixed'
    host.style.top = '200vh'
    return () => host.style.removeProperty('top')
  },
  'outside the document': (host: HTMLElement) => {
    host.remove()
    return () => document.body.append(host)
  },
}

/** Every request for a GPU context or device, whichever backend makes it. */
function countGpuStarts() {
  const contexts = vi.spyOn(HTMLCanvasElement.prototype, 'getContext')
  const gpu = vi.spyOn(WebGpuTerminalRenderer, 'create')
  return () =>
    contexts.mock.calls.filter(([kind]) => String(kind) === 'webgl2').length + gpu.mock.calls.length
}

async function frames(count: number): Promise<void> {
  for (let index = 0; index < count; index += 1) await nextAnimationFrame()
}

it.for(Object.keys(hiddenPlaces) as (keyof typeof hiddenPlaces)[])(
  'uses no GPU for a terminal opened %s until it is shown',
  async (place) => {
    let show = () => {}
    const starts = countGpuStarts()
    const { terminal, canvas } = await open('webgl2', {
      renderWhenOffscreen: false,
      place: (host) => {
        show = hiddenPlaces[place](host)
      },
    })
    terminal.write('first')
    await frames(10)
    terminal.write(' and later')
    await frames(10)
    expect(starts()).toBe(0)
    expect(terminal.diagnostics.rendererBackend).toBe('canvas2d')
    expect(terminal.canvas).toBe(canvas)

    const atStart: (string | undefined)[] = []
    const create = WebGlTerminalRenderer.create.bind(WebGlTerminalRenderer)
    vi.spyOn(WebGlTerminalRenderer, 'create').mockImplementation((options) => {
      atStart.push(terminal.visibleLines()[0]?.trimEnd())
      return create(options)
    })
    show()
    await expect.poll(() => terminal.diagnostics.rendererBackend).toBe('webgl2')
    expect(atStart).toEqual(['first and later'])
    expect(starts()).toBe(1)
    expect(terminal.visibleLines()[0]?.trimEnd()).toBe('first and later')
    expect(image(terminal.canvas!).data.some((channel) => channel > 0)).toBe(true)
  },
)

const unusableCompositors = {
  'is not WebAssembly': () => 'data:application/wasm;base64,AA==',
  'cannot be fetched': () => {
    const url = URL.createObjectURL(new Blob())
    URL.revokeObjectURL(url)
    return url
  },
}

it.for(Object.keys(unusableCompositors) as (keyof typeof unusableCompositors)[])(
  'uses no GPU for a hidden terminal whose pixel compositor %s until it is shown',
  async (fault) => {
    let show = () => {}
    const starts = countGpuStarts()
    const { terminal } = await open('webgl2', {
      compositorAsset: unusableCompositors[fault](),
      renderWhenOffscreen: false,
      place: (host) => {
        show = hiddenPlaces['without a box'](host)
      },
    })
    terminal.write('first')
    await frames(10)
    expect(starts()).toBe(0)
    expect(terminal.diagnostics.rendererBackend).toBe('canvas2d')

    let painted: ImageData | undefined
    const create = WebGlTerminalRenderer.create.bind(WebGlTerminalRenderer)
    vi.spyOn(WebGlTerminalRenderer, 'create').mockImplementation((options) => {
      painted = image(terminal.canvas!)
      return create(options)
    })
    show()
    await expect.poll(() => terminal.diagnostics.rendererBackend).toBe('webgl2')
    expect(painted?.data.some((channel) => channel > 0)).toBe(true)
    expect(starts()).toBe(1)
    expect(terminal.visibleLines()[0]?.trimEnd()).toBe('first')
    expect(image(terminal.canvas!).data.some((channel) => channel > 0)).toBe(true)
  },
)

it('starts the GPU only after the browser has reported where the terminal is', async () => {
  const reports: (() => void)[] = []
  const Observer = window.IntersectionObserver
  vi.spyOn(window, 'IntersectionObserver').mockImplementation(function (callback, options) {
    return new Observer((entries, observer) => {
      reports.push(() => callback(entries, observer))
    }, options)
  })
  const starts = countGpuStarts()
  const { terminal } = await open('webgl2', { renderWhenOffscreen: false })
  terminal.write('visible')
  await expect.poll(() => reports.length).toBeGreaterThan(0)
  await frames(10)
  expect(terminal.visibleLines()[0]?.trimEnd()).toBe('visible')
  expect(starts()).toBe(0)
  for (const report of reports.splice(0)) report()
  await expect.poll(() => terminal.diagnostics.rendererBackend).toBe('webgl2')
  expect(starts()).toBe(1)
})

it('drops a queued GPU start when the page hides and repeats it when the page returns', async () => {
  let state: DocumentVisibilityState = 'visible'
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => state)
  const change = (next: DocumentVisibilityState) => {
    state = next
    document.dispatchEvent(new Event('visibilitychange'))
  }
  const starts = countGpuStarts()
  const { terminal } = await open('webgl2')
  const painted = Promise.withResolvers<void>()
  terminal.on('frame', () => painted.resolve())
  terminal.write('before')
  await painted.promise
  change('hidden')
  terminal.write(' hidden')
  await frames(10)
  expect(starts()).toBe(0)
  change('visible')
  await expect.poll(() => terminal.diagnostics.rendererBackend).toBe('webgl2')
  expect(terminal.visibleLines()[0]?.trimEnd()).toBe('before hidden')
  expect(starts()).toBe(1)
})

it('uses no GPU for a surface released before its start until it is prepared', async () => {
  const starts = countGpuStarts()
  const { terminal } = await open('webgl2')
  const painted = Promise.withResolvers<void>()
  terminal.on('frame', () => painted.resolve())
  terminal.write('before')
  await painted.promise
  expect(terminal.releaseSurface()).toBe('released')
  terminal.write(' covered')
  await frames(10)
  expect(starts()).toBe(0)
  expect(await terminal.prepareSurface()).toBe('ready')
  expect(terminal.visibleLines()[0]?.trimEnd()).toBe('before covered')
  await expect.poll(() => terminal.diagnostics.rendererBackend).toBe('webgl2')
  expect(starts()).toBe(1)
})

it('shows the picture of a prepared surface before it starts the GPU', async () => {
  const { terminal } = await open('webgl2')
  terminal.write('picture')
  expect(terminal.releaseSurface()).toBe('released')
  await frames(10)

  let shownFrames = 0
  let counting = 0
  const count = () => {
    shownFrames += 1
    counting = requestAnimationFrame(count)
  }
  count()
  onTestFinished(() => cancelAnimationFrame(counting))
  const framesAtStart: number[] = []
  const create = WebGlTerminalRenderer.create.bind(WebGlTerminalRenderer)
  vi.spyOn(WebGlTerminalRenderer, 'create').mockImplementation((options) => {
    framesAtStart.push(shownFrames)
    return create(options)
  })
  shownFrames = 0
  expect(terminal.prepareSurface()).toBe('ready')
  expect(image(terminal.canvas!).data.some((channel) => channel > 0)).toBe(true)
  await expect.poll(() => framesAtStart.length).toBe(1)
  // The first frame shows the picture. A start in that frame would hold it back.
  expect(framesAtStart[0]).toBeGreaterThan(1)
})

async function openCompiling() {
  const compile = holdCompile()
  const opened = await open('webgl2')
  await expect.poll(compile.polls).toBeGreaterThan(0)
  const [context] = compile.contexts
  if (!context) throw new Error('Expected a compiling WebGL2 context')
  return { ...opened, compile, context }
}

it('draws on Canvas while shaders compile and carries every change to the first GPU frame', async () => {
  const { terminal, host, canvas, compile } = await openCompiling()
  terminal.focus()
  terminal.write('typed while compiling')
  await expect.poll(() => terminal.visibleLines()[0]?.trimEnd()).toBe('typed while compiling')
  await expect.poll(() => image(canvas).data.some((channel) => channel > 0)).toBe(true)
  const { columns } = terminal.appearance.grid
  terminal.setFont({ size: 20 })
  terminal.setTheme({
    ...terminal.appearance.theme,
    foreground: { r: 255, g: 136, b: 0 },
    background: { r: 16, g: 32, b: 48 },
  })
  host.style.width = '520px'
  await expect.poll(() => terminal.appearance.grid.columns).toBeGreaterThan(columns)
  terminal.clearTextureAtlas()
  terminal.selectRange({ x: 0, y: 0 }, { x: 4, y: 0 })
  await nextAnimationFrame()
  await nextAnimationFrame()
  expect(terminal.diagnostics.rendererBackend).toBe('canvas2d')
  expect(compile.resultReads).toEqual([])
  const before = image(canvas)

  let first: ImageData | undefined
  let blankCanvasFrames = 0
  terminal.on('frame', () => {
    if (terminal.diagnostics.rendererBackend === 'webgl2') first ??= image(terminal.canvas!)
    else if (pixels(canvas) === 0) blankCanvasFrames += 1
  })
  compile.release()
  await expect.poll(() => terminal.diagnostics.rendererBackend).toBe('webgl2')
  await expect.poll(() => first).toBeDefined()
  expect(blankCanvasFrames).toBe(0)
  expect(host.querySelectorAll('canvas')).toHaveLength(1)
  expect(terminal.getSelection()).toBe('typed')
  expect(document.activeElement).toBe(terminal.textarea)
  const { r, g, b } = terminal.appearance.rendererTheme.background
  expect([r, g, b]).toEqual([16, 32, 48])
  expect(visiblePixelDifference(before, first!, [r, g, b])).toBeLessThanOrEqual(4)
})

it('gives the context back when the terminal closes while shaders compile', async () => {
  const { terminal, host, canvas, compile, context } = await openCompiling()
  terminal.dispose()
  await expect.poll(() => context.isContextLost()).toBe(true)
  const polls = compile.polls()
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(compile.polls()).toBe(polls)
  expect([pixels(canvas), context.canvas.width, context.canvas.height]).toEqual([0, 0, 0])
  expect(host.querySelector('canvas')).toBeNull()
  expect(terminal.hasPendingFrame).toBe(false)
})

it('stays on Canvas when the context is lost while shaders compile', async () => {
  const { terminal, canvas, context } = await openCompiling()
  context.getExtension('WEBGL_lose_context')!.loseContext()
  expect(await resolveStartupBackend(terminal, undefined)).toBe('canvas2d')
  terminal.write('still painting')
  await expect.poll(() => terminal.visibleLines()[0]?.trimEnd()).toBe('still painting')
  expect(terminal.canvas).toBe(canvas)
  expect(pixels(canvas)).toBeGreaterThan(0)
})

it('stays on Canvas and reports the error when a shader does not compile', async () => {
  breakShaders()
  const { terminal, canvas } = await open('webgl2')
  const errors: string[] = []
  terminal.on('error', ({ cause }) => errors.push(String(cause)))
  expect(await resolveStartupBackend(terminal, undefined)).toBe('canvas2d')
  await expect.poll(() => errors.join()).toContain('WebGL shader compilation failed')
  terminal.write('still painting')
  await expect.poll(() => terminal.visibleLines()[0]?.trimEnd()).toBe('still painting')
  expect(terminal.canvas).toBe(canvas)
})

it('moves to another document while shaders compile', async () => {
  const { terminal, compile, context } = await openCompiling()
  terminal.write('before')
  const iframe = document.createElement('iframe')
  iframe.style.cssText = 'width:510px;height:300px'
  document.body.append(iframe)
  cleanups.push(() => iframe.remove())
  const receiving = iframe.contentDocument!
  const target = receiving.createElement('div')
  target.style.cssText = 'width:410px;height:200px'
  receiving.body.append(target)
  await terminal.moveTo(target)
  await expect.poll(() => context.isContextLost()).toBe(true)
  terminal.write(' after')
  await expect.poll(() => terminal.visibleLines()[0]?.trimEnd()).toBe('before after')
  compile.release()
  await expect.poll(() => terminal.diagnostics.rendererBackend).toBe('webgl2')
  expect(terminal.canvas?.ownerDocument).toBe(receiving)
  expect(target.querySelectorAll('canvas')).toHaveLength(1)
})

it('opens on Canvas when an immediate start loses its context as it reads the result', async () => {
  loseContextOnResult()
  const host = document.createElement('div')
  host.style.cssText = 'width:320px;height:100px'
  document.body.append(host)
  cleanups.push(() => host.remove())
  const terminal = await Terminal.create({ rendererMode: 'webgl2', presentation: 'immediate' })
  cleanups.push(() => terminal.dispose())
  await terminal.open(host)
  expect(terminal.diagnostics.rendererBackend).toBe('canvas2d')
  terminal.write('drawn')
  await expect.poll(() => terminal.visibleLines()[0]?.trimEnd()).toBe('drawn')
})

function frame() {
  const iframe = document.createElement('iframe')
  iframe.style.cssText = 'width:510px;height:300px'
  document.body.append(iframe)
  cleanups.push(() => iframe.remove())
  const view = iframe.contentWindow as Window & typeof globalThis
  // This gives the blank document the test page's address, which the library's wasm URLs need.
  view.document.open()
  view.document.write('<!doctype html><body>')
  view.document.close()
  const host = view.document.createElement('div')
  host.style.cssText = 'width:410px;height:200px'
  view.document.body.append(host)
  return { iframe, view, host }
}

async function compileInFrame(create: (view: Window & typeof globalThis) => Promise<Terminal>) {
  const { iframe, view, host } = frame()
  const compile = holdCompile(view)
  const terminal = await create(view)
  cleanups.push(() => terminal.dispose())
  const opened = terminal.open(host)
  opened.catch(() => {})
  await expect.poll(compile.polls).toBeGreaterThan(1)
  return { iframe, view, terminal, opened, compile }
}

async function expectNoMorePolls(polls: () => number): Promise<void> {
  const last = polls()
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(polls()).toBe(last)
}

it('cancels an immediate start when its document closes', async () => {
  const { iframe, terminal, opened, compile } = await compileInFrame(() =>
    Terminal.create({ rendererMode: 'webgl2', presentation: 'immediate' }),
  )
  iframe.remove()
  await expect(opened).rejects.toMatchObject({ name: 'AbortError' })
  expect(terminal.diagnostics.lifecycle).toBe('disposed')
  await expectNoMorePolls(compile.polls)
})

it('ends the GPU start of a fixed-size terminal quietly when its document closes', async () => {
  const { iframe, terminal, opened, compile } = await compileInFrame(async () =>
    createGhosttyWebGpuTerminalFromSession(await TerminalSession.create(), {
      rendererMode: 'webgl2',
      autoFit: false,
    }),
  )
  await opened
  const errors: unknown[] = []
  terminal.on('error', ({ cause }) => errors.push(cause))
  iframe.remove()
  expect(await resolveStartupBackend(terminal, undefined)).toBe('canvas2d')
  await expectNoMorePolls(compile.polls)
  expect(errors).toEqual([])
})

/** Loads the library inside the frame, so that the frame is its own page. */
async function createInside(view: Window & typeof globalThis): Promise<Terminal> {
  // Vitest routes every dynamic import through this global, which only its own page has.
  Object.assign(view, {
    __vitest_browser_runner__: { wrapDynamicImport: (load: () => unknown) => load() },
  })
  const loaded = Promise.withResolvers<typeof Terminal>()
  Object.assign(view, { loaded })
  const script = view.document.createElement('script')
  script.type = 'module'
  const library = new URL('../../../dist/index.js', import.meta.url).href
  script.textContent = `import { Terminal } from ${JSON.stringify(library)}; loaded.resolve(Terminal)`
  script.addEventListener('error', () => loaded.reject(new Error('The library did not load')))
  view.addEventListener('error', ({ message }) => loaded.reject(new Error(message)))
  view.document.head.append(script)
  const Inside = await loaded.promise
  return Inside.create({ rendererMode: 'webgl2', presentation: 'immediate' })
}

it('cancels an immediate start when the page that runs the library closes', async () => {
  const { iframe, terminal, opened, compile } = await compileInFrame(createInside)
  iframe.remove()
  await expect(opened).rejects.toMatchObject({ name: 'AbortError' })
  expect(terminal.diagnostics.lifecycle).toBe('disposed')
  await expectNoMorePolls(compile.polls)
})

it('finishes an immediate start after its own page returns from the page cache', async () => {
  const { view, terminal, opened, compile } = await compileInFrame(createInside)
  view.dispatchEvent(new view.PageTransitionEvent('pagehide', { persisted: true }))
  const polls = compile.polls()
  await expect.poll(compile.polls).toBeGreaterThan(polls)
  compile.release()
  await opened
  expect(terminal.diagnostics.rendererBackend).toBe('webgl2')
})

it('lets go of its elements when an open listener closes the document', async () => {
  const { iframe, host } = frame()
  const terminal = await Terminal.create({ rendererMode: 'canvas2d-fill-text' })
  cleanups.push(() => terminal.dispose())
  terminal.on('open', () => iframe.remove())
  await terminal.open(host)
  expect(terminal.element).toBeUndefined()
  expect(terminal.diagnostics.lifecycle).toBe('open')
})

/** Holds every adapter request and counts what WebGPU allocates once it is let through. */
async function holdAdapter() {
  const gpu = navigator.gpu
  const adapter = await gpu?.requestAdapter()
  if (!adapter) return
  const gate = Promise.withResolvers<GPUAdapter>()
  const requests = vi.spyOn(gpu, 'requestAdapter').mockImplementation(() => gate.promise)
  const devices = vi.spyOn(adapter, 'requestDevice')
  const contexts = vi.spyOn(HTMLCanvasElement.prototype, 'getContext')
  return {
    release: () => gate.resolve(adapter),
    requests: () => requests.mock.calls.length,
    allocations: () => ({
      devices: devices.mock.calls.length,
      contexts: contexts.mock.calls.filter(([kind]) => String(kind) === 'webgpu').length,
    }),
  }
}

it('allocates nothing for a terminal disposed while WebGPU waits for its adapter', async ({
  skip,
}) => {
  const adapter = await holdAdapter()
  if (!adapter) return skip('No WebGPU adapter')
  const { terminal } = await open('webgpu')
  await expect.poll(adapter.requests).toBe(1)
  const closed = terminal.dispose()
  adapter.release()
  await closed
  await frames(10)
  expect(adapter.allocations()).toEqual({ devices: 0, contexts: 0 })
})

it('starts WebGPU for one terminal when another waiting for the same device is disposed', async ({
  skip,
}) => {
  const adapter = await holdAdapter()
  if (!adapter) return skip('No WebGPU adapter')
  const { terminal } = await open('webgpu')
  const { terminal: peer } = await open('webgpu')
  peer.write('peer')
  await frames(10)
  expect(adapter.requests()).toBe(1)
  const closed = terminal.dispose()
  adapter.release()
  await closed
  await expect.poll(() => peer.diagnostics.rendererBackend).toBe('webgpu')
  expect(peer.visibleLines()[0]?.trimEnd()).toBe('peer')
  expect(adapter.allocations()).toEqual({ devices: 1, contexts: 1 })
})
