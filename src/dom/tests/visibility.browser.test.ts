import { requireWorkerWebGl } from '../../render/tests/worker-webgl-capability.js'
import { requireWebGpu } from '../../render/tests/webgpu-capability.js'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { Terminal as WorkerTerminal, TerminalWorkerPool } from '../../../dist/worker/index.js'
import { GhosttyRuntime } from '../../core/runtime.js'
import { CanvasTerminalRenderer } from '../../render/canvas/renderer.js'
import { DomTerminalRenderer } from '../../render/dom/renderer.js'
import { WebGlTerminalRenderer } from '../../render/webgl/renderer.js'
import { WebGpuTerminalRenderer } from '../../render/webgpu/renderer.js'
import { testFontUrl } from '../../tests/fonts.js'
import { Terminal } from '../terminal.js'
import type { TerminalApi } from '../terminal-api.js'
import { saveScreenshot } from '../../tests/artifacts.js'

const cleanups: Array<() => void | Promise<void>> = []
let runtime: GhosttyRuntime
beforeAll(async () => {
  runtime = await GhosttyRuntime.create()
})
afterAll(() => runtime.dispose())
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup()
})

const backends = [
  'webgpu',
  'webgl2',
  'canvas2d',
  'pixels',
  'dom',
  'worker-webgpu',
  'worker-webgl2',
] as const
type Backend = (typeof backends)[number]

async function frames(count = 3): Promise<void> {
  for (let index = 0; index < count; index += 1)
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
}

async function intersection(element: Element, visible: boolean): Promise<void> {
  await new Promise<void>((resolve) => {
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting !== visible) return
      observer.disconnect()
      resolve()
    })
    cleanups.push(() => observer.disconnect())
    observer.observe(element)
  })
  await frames()
}

async function fixture(
  backend: Backend,
  options: {
    autoFit?: boolean
    padding?: number
    scrollbar?: false
    renderWhenOffscreen?: boolean
    presentation?: 'immediate'
    pool?: TerminalWorkerPool
  } = {},
) {
  if (backend === 'webgpu' || backend === 'worker-webgpu') requireWebGpu()
  if (backend === 'worker-webgl2') await requireWorkerWebGl()
  const host = document.createElement('div')
  host.style.cssText = 'position:fixed;top:0;left:0;width:480px;height:160px'
  document.body.append(host)
  cleanups.push(() => host.remove())
  let requestedFrames = 0
  let terminal: TerminalApi
  if (backend === 'worker-webgpu' || backend === 'worker-webgl2') {
    terminal = await WorkerTerminal.create({
      pool: options.pool,
      autoFit: options.autoFit,
      padding: options.padding,
      scrollbar: options.scrollbar,
      renderWhenOffscreen: options.renderWhenOffscreen,
      accessibility: {},
      backend: backend === 'worker-webgpu' ? 'webgpu' : 'webgl',
      appearance: { cursor: { blink: false } },
      fonts: [{ family: 'VisibilityTest', source: { url: testFontUrl } }],
      workerUrl: new URL('../../../dist/worker/entry.js', import.meta.url),
      assets: {
        wasm: new URL('../../../ghostty-vt.wasm', import.meta.url).href,
        bridge: new URL('../../../bridge.wasm', import.meta.url).href,
      },
    })
  } else {
    terminal = await Terminal.create({
      ...options,
      accessibility: {},
      appearance: { cursor: { blink: false }, font: { family: 'monospace', size: 16 } },
      runtime: { kind: 'borrowed', runtime },
      rendererFactory: (options) =>
        ({
          webgpu: WebGpuTerminalRenderer,
          webgl2: WebGlTerminalRenderer,
          canvas2d: CanvasTerminalRenderer,
          pixels: CanvasTerminalRenderer,
          dom: DomTerminalRenderer,
        })[backend].create({
          ...options,
          rendererMode: backend === 'pixels' ? 'canvas2d-pixels' : 'auto',
          schedulerClock: {
            requestFrame: (callback) => {
              requestedFrames += 1
              return window.requestAnimationFrame(callback)
            },
            cancelFrame: (handle) => window.cancelAnimationFrame(handle),
            setTimer: (callback, delay) => window.setTimeout(callback, delay),
            clearTimer: (handle) => window.clearTimeout(handle),
          },
        }),
    })
  }
  cleanups.push(() => terminal.dispose())
  await terminal.open(host)
  await intersection(terminal.element!, true)
  await terminal.write('before')
  await expect.poll(() => terminal.visibleLines()[0]?.trimEnd()).toBe('before')
  await expect
    .poll(() => terminal.element!.querySelector('[role="list"]')?.textContent)
    .toBe('before')
  await frames()
  return { terminal, host, scheduled: () => requestedFrames }
}

it.for(backends)(
  'pauses offscreen %s and submits current layout and text once on return',
  async (backend) => {
    const { terminal, host, scheduled } = await fixture(backend)
    const before = terminal.visibleLines()
    const mirror = terminal.element!.querySelector('[role="list"]')
    expect(mirror).not.toBeNull()
    const accessibleBefore = mirror?.textContent
    host.style.top = '200vh'
    await intersection(terminal.element!, false)
    const scheduledBefore = scheduled()
    let painted = 0
    terminal.onFrame(() => painted++)
    await terminal.write('\x1b[H\x1b[2Jhidden 界 é 🧑‍💻')
    await frames()
    expect(painted).toBe(0)
    expect((await terminal.readLines(0, 1))[0]?.text).toContain('hidden 界 é')
    expect(terminal.visibleLines()).toEqual(before)
    await terminal.setFont({ size: 19 })
    await terminal.setTheme({
      ...terminal.appearance.theme,
      background: { r: 18, g: 52, b: 86 },
      foreground: { r: 255, g: 0, b: 0 },
    })
    host.style.width = '560px'
    await frames(5)
    await terminal.write('\r\nlatest')
    await frames()
    expect(painted).toBe(0)
    expect(terminal.visibleLines()).toEqual(before)
    expect(mirror?.textContent).toBe(accessibleBefore)
    expect(terminal.hasPendingFrame).toBe(false)
    expect(scheduled()).toBe(scheduledBefore)
    host.style.top = '0'
    await intersection(terminal.element!, true)
    await expect.poll(() => terminal.visibleLines()[1]?.trimEnd()).toBe('latest')
    expect(terminal.visibleLines()[0]).toContain('hidden 界 é')
    await frames()
    expect(painted).toBe(1)
    await expect.poll(() => mirror?.textContent).toContain('latest')
    await saveScreenshot(`visibility-${backend}.png`, {
      element: terminal.element!,
    })
  },
)

it.for(['canvas2d', 'worker-webgl2'] as const)(
  'can keep painting offscreen %s',
  async (backend) => {
    const { terminal, host } = await fixture(backend, { renderWhenOffscreen: true })
    host.style.top = '200vh'
    await intersection(terminal.element!, false)
    await terminal.write(' offscreen')
    await expect.poll(() => terminal.visibleLines()[0]?.trimEnd()).toBe('before offscreen')
  },
)

it('pauses immediate writes and cursor timers when clipped by a scrolling parent', async () => {
  const { terminal, host } = await fixture('canvas2d', { presentation: 'immediate' })
  const clip = document.createElement('div')
  clip.style.cssText = 'position:fixed;top:0;left:0;width:500px;height:180px;overflow:auto'
  document.body.append(clip)
  cleanups.push(() => clip.remove())
  host.style.position = 'relative'
  clip.append(host)
  await terminal.setCursor({ blink: true })
  terminal.focus()
  host.style.marginTop = '1000px'
  await intersection(terminal.element!, false)
  let painted = 0
  terminal.onFrame(() => painted++)
  await terminal.write(' clipped')
  await frames()
  expect(terminal.hasPendingTimer).toBe(false)
  expect(terminal.hasPendingFrame).toBe(false)
  expect(painted).toBe(0)
  await terminal.setCursor({ blink: false })
  clip.scrollTop = 1000
  await intersection(terminal.element!, true)
  await expect.poll(() => terminal.visibleLines()[0]?.trimEnd()).toBe('before clipped')
  expect(painted).toBe(1)
})

it.for(['canvas2d', 'worker-webgl2'] as const)(
  'keeps document visibility authoritative when %s reenters the viewport',
  async (backend) => {
    const { terminal, host } = await fixture(backend)
    host.style.top = '200vh'
    await intersection(terminal.element!, false)
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    cleanups.push(() => {
      visibility.mockRestore()
      document.dispatchEvent(new Event('visibilitychange'))
    })
    document.dispatchEvent(new Event('visibilitychange'))
    await terminal.write(' pending')
    host.style.top = '0'
    await intersection(terminal.element!, true)
    expect(terminal.visibleLines()[0]?.trimEnd()).toBe('before')
    visibility.mockReturnValue('visible')
    document.dispatchEvent(new Event('visibilitychange'))
    await expect.poll(() => terminal.visibleLines()[0]?.trimEnd()).toBe('before pending')
  },
)

it.for(['canvas2d', 'worker-webgl2'] as const)(
  'waits for the returning %s paint before publishing output timing',
  async (backend) => {
    const { terminal, host } = await fixture(backend)
    host.style.top = '200vh'
    await intersection(terminal.element!, false)
    let delivered = 0
    terminal.on('outputTiming', () => delivered++)
    await terminal.write(' timed')
    await new Promise((resolve) => setTimeout(resolve, 400))
    expect(delivered).toBe(0)
    host.style.top = '0'
    await intersection(terminal.element!, true)
    await expect.poll(() => delivered).toBe(1)
    expect(terminal.visibleLines()[0]?.trimEnd()).toBe('before timed')
  },
)

const areaCases = [
  { name: 'zero size', width: '0px', height: '0px', top: '0' },
  { name: 'zero width', width: '0px', height: '160px', top: '0' },
  { name: 'zero height', width: '480px', height: '0px', top: '0' },
  { name: 'viewport edge', width: '480px', height: '160px', top: '-160px' },
]
const areaBackends = backends.flatMap((backend) => areaCases.map((area) => ({ backend, area })))

it.for(areaBackends)(
  'pauses $backend with $area.name and repaints once when it has visible area',
  async ({ backend, area }) => {
    const { terminal, host, scheduled } = await fixture(backend)
    const displayed = terminal.visibleLines()
    Object.assign(host.style, { width: area.width, height: area.height, top: area.top })
    await frames(5)
    const bounds = terminal.element!.getBoundingClientRect()
    expect(bounds.width).toBe(Number.parseFloat(area.width))
    expect(bounds.height).toBe(Number.parseFloat(area.height))
    if (area.name === 'viewport edge') expect(bounds.bottom).toBe(0)
    let painted = 0
    let published = 0
    terminal.onFrame(() => painted++)
    terminal.onText(() => published++)
    published = 0
    const requestedBefore = scheduled()
    await terminal.write('\r\x1b[2Kpending area 界 é')
    await frames(5)
    expect(painted).toBe(0)
    expect(published).toBe(0)
    expect(scheduled()).toBe(requestedBefore)
    expect(terminal.visibleLines()).toEqual(displayed)
    expect((await terminal.readLines(0, 1))[0]?.text).toContain('pending area 界 é')
    Object.assign(host.style, {
      width: '480px',
      height: '160px',
      top: area.name === 'viewport edge' ? '-159px' : '0',
    })
    await frames(5)
    await expect.poll(() => terminal.visibleLines()[0]?.trimEnd()).toBe('pending area 界 é')
    expect(painted).toBe(1)
    expect(published).toBe(1)
  },
)

const areaOptOuts = (['canvas2d', 'worker-webgl2'] as const).flatMap((backend) =>
  areaCases
    .filter((area) => area.name === 'zero size' || area.name === 'viewport edge')
    .map((area) => ({ backend, area })),
)

it.for(areaOptOuts)(
  'keeps painting $backend with $area.name when opted out',
  async ({ backend, area }) => {
    const { terminal, host } = await fixture(backend, { renderWhenOffscreen: true })
    Object.assign(host.style, { width: area.width, height: area.height, top: area.top })
    await frames(5)
    await terminal.write(' opted out')
    await expect.poll(() => terminal.visibleLines()[0]?.trimEnd()).toBe('before opted out')
  },
)

const surfaceCases = backends
  .filter((name) => name !== 'dom')
  .map((backend) => ({ backend, pooled: false }))
const workerCases = (['worker-webgpu', 'worker-webgl2'] as const).map((backend) => ({
  backend,
  pooled: true,
}))
const surfaceBackends = surfaceCases.concat(workerCases)

it.for(surfaceBackends)(
  'prepares $backend (pooled $pooled) once with current clipped output, then resumes visibility',
  async ({ backend, pooled }) => {
    const pool = pooled ? new TerminalWorkerPool({ workers: 1 }) : undefined
    const { terminal, host } = await fixture(backend, { pool })
    const canvas = terminal.canvas!
    const first = terminal.submittedFrame!
    const output: string[] = []
    terminal.onFrame(() => output.push(terminal.visibleLines()[0]!.trimEnd()))
    expect(await terminal.releaseSurface()).toBe('released')
    expect(await terminal.releaseSurface()).toBe('released')
    const input: string[] = []
    terminal.onData(({ bytes }) => {
      input.push(new TextDecoder().decode(bytes))
    })
    await terminal.sendInput('typed')
    expect(input).toEqual(['typed'])
    await terminal.selectRange({ x: 0, y: 0 }, { x: 2, y: 0 })
    expect(await terminal.getSelection()).toBe('bef')
    await terminal.clearSelection()
    await terminal.setFont({ size: 19 })
    host.style.top = '200vh'
    await intersection(terminal.element!, false)
    host.style.top = '0'
    await intersection(terminal.element!, true)
    host.style.top = '200vh'
    await intersection(terminal.element!, false)
    expect(output).toEqual([])
    expect(terminal.visibleLines()[0]?.trimEnd()).toBe('before')
    if (!backend.startsWith('worker')) expect([canvas.width, canvas.height]).toEqual([0, 0])
    const bytes = new TextEncoder().encode('\r\x1b[2Khidden 界')
    const a = terminal.writeBatched(bytes.subarray(0, bytes.length - 1))
    const b = terminal.writeBatched(bytes.subarray(bytes.length - 1))
    host.style.width = '720px'
    expect(await terminal.prepareSurface()).toBe('ready')
    await Promise.all([a, b])
    expect(output).toEqual(['hidden 界'])
    expect(terminal.submittedFrame!.grid.columns).toBeGreaterThan(first.grid.columns)
    expect(terminal.submittedFrame!.font.settings.size).toBe(19)
    expect(terminal.canvas).toBe(canvas)
    expect(await terminal.prepareSurface()).toBe('ready')
    expect(output).toHaveLength(1)
    await terminal.write(' next')
    await frames()
    expect(output).toHaveLength(1)
    expect(await terminal.prepareSurface()).toBe('ready')
    expect(terminal.visibleLines()[0]?.trimEnd()).toBe('hidden 界 next')
    await terminal.releaseSurface()
    expect(await terminal.prepareSurface()).toBe('ready')
    expect(output.at(-1)).toBe('hidden 界 next')
    expect(output).toHaveLength(3)
  },
)

it.for(surfaceBackends)(
  'cancels $backend (pooled $pooled) at zero area and waits for a usable fit',
  async ({ backend, pooled }) => {
    const pool = pooled ? new TerminalWorkerPool({ workers: 1 }) : undefined
    const { terminal, host } = await fixture(backend, { pool })
    await terminal.releaseSurface()
    const initial = terminal.appearance.grid
    host.style.width = '0'
    const pending = terminal.prepareSurface()
    await terminal.write(' hidden')
    expect(terminal.appearance.grid).toEqual(initial)
    expect(terminal.visibleLines()[0]?.trimEnd()).toBe('before')
    await terminal.releaseSurface()
    expect(await pending).toBe('cancelled')
    const first = terminal.prepareSurface()
    const second = terminal.prepareSurface()
    await terminal.write(' later')
    host.style.width = '640px'
    expect(await Promise.all([first, second])).toEqual(['ready', 'ready'])
    expect(terminal.visibleLines()[0]?.trimEnd()).toBe('before hidden later')
    expect(terminal.submittedFrame!.grid.columns).toBeGreaterThan(initial.columns)
    await terminal.releaseSurface()
    host.style.height = '0'
    const cancelled = terminal.prepareSurface()
    await terminal.dispose()
    expect(await cancelled).toBe('cancelled')
  },
)

it.for(['canvas2d', 'worker-webgpu'] as const)(
  'waits for foreground while the %s surface stays clipped',
  async (backend) => {
    const { terminal, host } = await fixture(backend)
    host.style.top = '200vh'
    await intersection(terminal.element!, false)
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    cleanups.push(() => {
      visibility.mockRestore()
      document.dispatchEvent(new Event('visibilitychange'))
    })
    document.dispatchEvent(new Event('visibilitychange'))
    await terminal.releaseSurface()
    await terminal.write(' pending')
    const ready = terminal.prepareSurface()
    await terminal.write(' later')
    expect(terminal.visibleLines()[0]?.trimEnd()).toBe('before')
    visibility.mockReturnValue('visible')
    document.dispatchEvent(new Event('visibilitychange'))
    expect(await ready).toBe('ready')
    expect(terminal.visibleLines()[0]?.trimEnd()).toBe('before pending later')
  },
)

it.for(workerCases)(
  'decodes a cancelled $backend surface without publishing it or stalling a sibling',
  async ({ backend }) => {
    const pool = new TerminalWorkerPool({ workers: 1 })
    const { terminal } = await fixture(backend, { pool })
    const { terminal: peer } = await fixture(backend, { pool })
    await terminal.releaseSurface()
    const styled = await terminal.frameSnapshot()
    await terminal.write(' cancelled')
    const frames: string[] = []
    terminal.onFrame(() => frames.push(terminal.visibleLines()[0]!.trimEnd()))
    const prepare = terminal.prepareSurface()
    const release = terminal.releaseSurface()
    await peer.write(' peer')
    expect(await prepare).toBe('cancelled')
    expect(await release).toBe('released')
    expect(terminal.visibleLines()[0]?.trimEnd()).toBe('before')
    expect(frames).toEqual([])
    expect(await terminal.frameSnapshot()).toEqual(styled)
    expect(await terminal.captureViewport()).toBeUndefined()
    await expect.poll(() => peer.visibleLines()[0]?.trimEnd()).toBe('before peer')
    await terminal.write('\r\nnext')
    expect(await terminal.prepareSurface()).toBe('ready')
    expect(terminal.visibleLines()[1]?.trimEnd()).toBe('next')
    expect(frames).toEqual(['before cancelled'])
  },
)

it.for(surfaceBackends)(
  'requires positive fixed-grid content for $backend (pooled $pooled)',
  async ({ backend, pooled }) => {
    const pool = pooled ? new TerminalWorkerPool({ workers: 1 }) : undefined
    const { terminal, host } = await fixture(backend, {
      pool,
      autoFit: false,
      renderWhenOffscreen: true,
      padding: 10,
      scrollbar: false,
    })
    const initial = terminal.appearance.grid
    await terminal.releaseSurface()
    host.style.width = '20px'
    await terminal.write(' held')
    const ready = terminal.prepareSurface()
    await terminal.geometry()
    expect(terminal.visibleLines()[0]?.trimEnd()).toBe('before')
    host.style.width = '480px'
    expect(await ready).toBe('ready')
    expect(terminal.visibleLines()[0]?.trimEnd()).toBe('before held')
    expect(terminal.appearance.grid).toEqual(initial)
    // Leave the resize delivery turn before teardown removes the observed box.
    await frames(1)
  },
)

it('wakes a pending surface on a DPR-only fit without a resize notification', async () => {
  const host = document.createElement('div')
  host.style.cssText = 'position:fixed;top:0;left:0;width:20px;height:80px'
  document.body.append(host)
  cleanups.push(() => host.remove())
  let ratio = 1
  let notify = () => {}
  const terminal = await Terminal.create({
    runtime: { kind: 'borrowed', runtime },
    rendererMode: 'canvas2d-fill-text',
    renderWhenOffscreen: true,
    padding: { left: 9.6, right: 9.6 },
    scrollbar: false,
    fitEnvironment: {
      getPixelRatio: () => ratio,
      createResizeObserver: () => ({ observe() {}, disconnect() {} }),
      subscribePixelRatio: (listener) => {
        notify = listener
        return () => {
          notify = () => {}
        }
      },
    },
  })
  cleanups.push(() => terminal.dispose())
  await terminal.open(host)
  terminal.releaseSurface()
  terminal.write('X')
  const ready = terminal.prepareSurface()
  expect(ready).toBeInstanceOf(Promise)
  await frames(2)
  expect(terminal.canvas!.width).toBe(0)
  ratio = 2
  notify()
  await expect.poll(() => terminal.appearance.grid.pixelRatio).toBe(2)
  expect(terminal.visibleLines()[0]?.trimEnd()).toBe('X')
  expect(await ready).toBe('ready')
  expect(terminal.submittedFrame?.grid.pixelRatio).toBe(2)
})

it.for([false, true])(
  'recovers auto-fit when a later frame restores the last observed width (cancel %s)',
  async (cancel) => {
    const { terminal, host } = await fixture('canvas2d', { renderWhenOffscreen: true })
    const resized = vi.fn()
    terminal.onResize(resized)
    const width = host.style.width
    let pending: ReturnType<TerminalApi['prepareSurface']> | undefined
    host.onclick = () => {
      void terminal.releaseSurface()
      host.style.width = '0'
      void terminal.write(' hidden')
      pending = terminal.prepareSurface()
      requestAnimationFrame(() => {
        if (cancel) void terminal.releaseSurface()
        host.style.width = width
      })
    }
    // Start outside the rendering turn so the next animation frame precedes resize delivery.
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    host.click()
    expect(pending).toBeInstanceOf(Promise)
    expect(await pending).toBe(cancel ? 'cancelled' : 'ready')
    await frames(2)
    expect(terminal.visibleLines()[0]?.trimEnd()).toBe(cancel ? 'before' : 'before hidden')
    expect(terminal.canvas!.width === 0).toBe(cancel)
    expect(resized).not.toHaveBeenCalled()
  },
)

it.for([false, true])(
  'recovers a reentrant fixed-grid request after a same-width microtask restore (cancel %s)',
  async (cancel) => {
    const { terminal, host } = await fixture('canvas2d', {
      autoFit: false,
      renderWhenOffscreen: true,
    })
    const width = host.style.width
    let pending: ReturnType<TerminalApi['prepareSurface']> | undefined
    const sub = terminal.onFrame(() => {
      sub.dispose()
      host.style.width = '0'
      pending = terminal.prepareSurface()
      // The nested request checks the box in the microtask ahead of this one.
      queueMicrotask(() => {
        if (cancel) void terminal.releaseSurface()
        host.style.width = width
      })
    })
    await terminal.releaseSurface()
    await terminal.write(' current')
    expect(terminal.prepareSurface()).toBe('ready')
    expect(pending).toBeInstanceOf(Promise)
    expect(await pending).toBe(cancel ? 'cancelled' : 'ready')
    await frames(2)
    expect(terminal.visibleLines()[0]?.trimEnd()).toBe('before current')
    expect(terminal.canvas!.width === 0).toBe(cancel)
  },
)

it.for([false, true])(
  'parks one blocked request without polling an unusable nonzero box (autoFit %s)',
  async (autoFit) => {
    const { terminal, host } = await fixture('canvas2d', {
      autoFit,
      renderWhenOffscreen: true,
      padding: 10,
      scrollbar: false,
    })
    const root = terminal.element!
    const resized = vi.fn()
    terminal.onResize(resized)
    const observe = vi.spyOn(ResizeObserver.prototype, 'observe')
    cleanups.push(() => {
      observe.mockRestore()
    })
    await terminal.releaseSurface()
    host.style.width = '20px'
    const pending = terminal.prepareSurface()
    expect(terminal.prepareSurface()).toBe(pending)
    await frames(4)
    expect(observe.mock.calls.filter(([target]) => target === root)).toHaveLength(1)
    expect(terminal.canvas!.width).toBe(0)
    expect(terminal.hasPendingFrame).toBe(false)
    expect(resized).not.toHaveBeenCalled()
    await terminal.dispose()
    expect(await pending).toBe('cancelled')
  },
)
