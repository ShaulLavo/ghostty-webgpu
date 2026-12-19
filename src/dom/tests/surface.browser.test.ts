import { CanvasTerminalRenderer } from '../../render/canvas/renderer.js'
import { ComposeKernel } from '../../render/pixels/kernel.js'
import { expect, it, vi } from 'vitest'
import { subscribeCanvasImage } from '../../../packages/shaders/src/canvas-image.js'
import { FrameCoordinator } from '../../render/shared/frame-coordinator.js'
import { FakeClock } from '../../render/tests/fake-clock.js'
import { WebGpuTerminalRenderer } from '../../render/webgpu/renderer.js'
import { createGhosttyWebGpuTerminalFromSession } from '../terminal.js'
import type { GhosttyWebGpuRendererFactory } from '../types.js'
import {
  displayedRenderers,
  useDisplayedSessions,
  type DisplayedBackend,
} from './displayed-session.js'

const sessions = useDisplayedSessions()

async function open(backend: DisplayedBackend, factory?: GhosttyWebGpuRendererFactory) {
  const { host, session } = await sessions.open(backend)
  const terminal = createGhosttyWebGpuTerminalFromSession(session, {
    rendererFactory: factory ?? ((options) => displayedRenderers[backend].create(options)),
    renderWhenOffscreen: true,
    scrollbar: false,
  })
  sessions.cleanups.push(() => terminal.dispose())
  await terminal.open(host)
  terminal.write('\x1b[?25lbefore')
  expect(terminal.prepareSurface()).toBe('ready')
  return terminal
}

function pixel(canvas: HTMLCanvasElement) {
  const copy = document.createElement('canvas')
  const context = copy.getContext('2d')!
  context.drawImage(canvas, 0, 0)
  return Array.from(context.getImageData(1, 1, 1, 1).data)
}

it.each(['webgpu', 'webgl', 'canvas'] as const)(
  'draws the first %s surface with current pixels even on a clean snapshot',
  async (backend) => {
    const terminal = await open(backend)
    const canvas = terminal.canvas!
    const images: number[][] = []
    const subscription = subscribeCanvasImage(terminal, () => {
      images.push(pixel(canvas))
    })
    terminal.releaseSurface()
    terminal.write('\r\x1b[48;2;17;77;227m current')
    expect(terminal.prepareSurface()).toBe('ready')
    expect(terminal.visibleLines()[0]?.trimEnd()).toBe(' current')
    expect(images).toEqual([[17, 77, 227, 255]])
    expect(terminal.prepareSurface()).toBe('ready')
    expect(images).toHaveLength(1)
    terminal.releaseSurface()
    expect(terminal.prepareSurface()).toBe('ready')
    expect(images).toEqual([
      [17, 77, 227, 255],
      [17, 77, 227, 255],
    ])
    subscription()
  },
)

it('cancels a surface from the image callback before publishing, then restores the dropped rows', async () => {
  const terminal = await open('webgpu')
  terminal.releaseSurface()
  terminal.write(' new')
  const subscription = subscribeCanvasImage(terminal, () => terminal.releaseSurface())
  expect(terminal.prepareSurface()).toBe('cancelled')
  expect(terminal.visibleLines()[0]?.trimEnd()).toBe('before')
  expect(terminal.canvas!.width).toBe(0)
  subscription()
  expect(terminal.prepareSurface()).toBe('ready')
  expect(terminal.visibleLines()[0]?.trimEnd()).toBe('before new')
})

it('captures a reentrant surface request after the callback write', async () => {
  const terminal = await open('webgl')
  terminal.releaseSurface()
  terminal.write(' one')
  let next: ReturnType<typeof terminal.prepareSurface> | undefined
  const sub = terminal.onFrame(() => {
    sub.dispose()
    terminal.write(' two')
    next = terminal.prepareSurface()
  })
  expect(terminal.prepareSurface()).toBe('ready')
  expect(terminal.visibleLines()[0]?.trimEnd()).toBe('before one')
  expect(await next).toBe('ready')
  expect(terminal.visibleLines()[0]?.trimEnd()).toBe('before one two')
})

it('keeps a surface on its pre-hold snapshot and publishes the held bytes after release', async () => {
  const terminal = await open('webgpu')
  terminal.releaseSurface()
  terminal.write(' safe\x1b[?2026hpartial')
  expect(await terminal.prepareSurface()).toBe('ready')
  expect(terminal.visibleLines()[0]?.trimEnd()).toBe('before safe')
  terminal.write(' finish\x1b[?2026l')
  expect(await terminal.prepareSurface()).toBe('ready')
  expect(terminal.visibleLines()[0]?.trimEnd()).toBe('before safepartial finish')
})

it('drains a surface in an active group without publishing it or sacrificing its peer', async () => {
  const clock = new FakeClock()
  const coordinator = new FrameCoordinator(clock)
  const factory: GhosttyWebGpuRendererFactory = (options) =>
    WebGpuTerminalRenderer.create({ ...options, frameCoordinator: coordinator })
  const first = await open('webgpu', factory)
  const second = await open('webgpu', factory)
  first.write(' A')
  second.write(' B')
  coordinator.requestFrame(() => first.releaseSurface())
  clock.flushFrames()
  expect(first.canvas!.width).toBe(0)
  expect(first.visibleLines()[0]?.trimEnd()).toBe('before')
  expect(second.visibleLines()[0]?.trimEnd()).toBe('before B')
  expect(first.prepareSurface()).toBe('ready')
  expect(first.visibleLines()[0]?.trimEnd()).toBe('before A')
})

async function device() {
  const adapter = await navigator.gpu.requestAdapter()
  return adapter!.requestDevice()
}

async function delayed() {
  const gate = Promise.withResolvers<GPUDevice>()
  const factory = vi
    .fn(device)
    .mockImplementationOnce(device)
    .mockImplementationOnce(() => gate.promise)
  let renderer!: WebGpuTerminalRenderer
  const terminal = await open('webgpu', async (options) => {
    renderer = await WebGpuTerminalRenderer.create({ ...options, deviceFactory: factory })
    return renderer
  })
  const errors: unknown[] = []
  terminal.on('error', ({ cause }) => {
    errors.push(cause)
  })
  const restore = renderer.simulateDeviceLoss()
  terminal.releaseSurface()
  const ready = terminal.prepareSurface()
  terminal.write(' during')
  return { terminal, ready, restore, errors, gate }
}

it('waits for a current surface across replacement and reports acquisition failure before retry', async () => {
  const { terminal, ready, restore, errors, gate } = await delayed()
  const failure = new Error('replacement failed')
  const retry = Promise.resolve(ready).catch((cause: unknown) => {
    expect(cause).toBe(failure)
    expect(terminal.visibleLines()[0]?.trimEnd()).toBe('before')
    return terminal.prepareSurface()
  })
  gate.reject(failure)
  await restore
  expect(errors).toEqual([failure])
  expect(await retry).toBe('ready')
  expect(terminal.visibleLines()[0]?.trimEnd()).toBe('before during')
})

it('cancels delayed surface recovery without configuring the retired backing', async () => {
  const { terminal, ready, restore, gate } = await delayed()
  const second = terminal.prepareSurface()
  terminal.releaseSurface()
  expect(await ready).toBe('cancelled')
  expect(await second).toBe('cancelled')
  gate.resolve(await device())
  await restore
  expect(terminal.canvas!.width).toBe(0)
  expect(terminal.canvas!.getContext('webgpu')!.getConfiguration()).toBeNull()
  expect(terminal.visibleLines()[0]?.trimEnd()).toBe('before')
  expect(terminal.prepareSurface()).toBe('ready')
  expect(terminal.visibleLines()[0]?.trimEnd()).toBe('before during')
})

it('waits for the replacement surface and includes writes parsed during acquisition', async () => {
  const { terminal, ready, restore, gate } = await delayed()
  const again = terminal.prepareSurface()
  expect(again).toBe(ready)
  terminal.write(' later')
  gate.resolve(await device())
  await restore
  expect(await again).toBe('ready')
  expect(terminal.visibleLines()[0]?.trimEnd()).toBe('before during later')
})

it('leaves a DOM surface live', async () => {
  const terminal = await open('dom')
  expect(terminal.releaseSurface()).toBe('live')
  terminal.write(' DOM')
  await expect.poll(() => terminal.visibleLines()[0]?.trimEnd()).toBe('before DOM')
})

it.each([false, true])(
  'waits for batch publication before surface readiness (release %s)',
  async (release) => {
    const clock = new FakeClock()
    const coordinator = new FrameCoordinator(clock)
    const factory: GhosttyWebGpuRendererFactory = (options) =>
      WebGpuTerminalRenderer.create({ ...options, frameCoordinator: coordinator })
    const first = await open('webgpu', factory)
    const second = await open('webgpu', factory)
    const events: string[] = []
    let result: ReturnType<typeof second.prepareSurface> | undefined
    first.onFrame(() => {
      events.push(second.visibleLines()[0]!.trimEnd())
      result = second.prepareSurface()
      if (release) second.releaseSurface()
    })
    second.onFrame(() => events.push(second.visibleLines()[0]!.trimEnd()))
    first.write(' A')
    second.write(' B')
    clock.flushFrames()
    expect(first.visibleLines()[0]?.trimEnd()).toBe('before A')
    expect(result).toBeInstanceOf(Promise)
    if (release) {
      expect(await result).toBe('cancelled')
      expect(events).toEqual(['before'])
      expect(second.canvas!.width).toBe(0)
      expect(second.visibleLines()[0]?.trimEnd()).toBe('before')
      expect(second.prepareSurface()).toBe('ready')
    } else {
      expect(await result).toBe('ready')
    }
    expect(events).toEqual(['before', 'before B'])
    expect(second.visibleLines()[0]?.trimEnd()).toBe('before B')
    expect(second.prepareSurface()).toBe('ready')
  },
)

async function failedPixelRestore() {
  const clock = new FakeClock()
  const terminal = await open('canvas', (options) =>
    CanvasTerminalRenderer.create({
      ...options,
      rendererMode: 'canvas2d-pixels',
      schedulerClock: clock,
    }),
  )
  const canvas = terminal.canvas!
  terminal.releaseSurface()
  terminal.write(' hidden')
  const failure = new Error('allocation failed')
  const allocate = vi.spyOn(ComposeKernel.prototype, 'allocate').mockImplementationOnce(() => {
    throw failure
  })
  try {
    await expect(terminal.prepareSurface()).rejects.toBe(failure)
  } finally {
    allocate.mockRestore()
  }
  expect(terminal.visibleLines()[0]?.trimEnd()).toBe('before')
  expect(clock.frames.size).toBe(0)
  return { terminal, clock, canvas }
}

it('rolls back a failed Canvas surface allocation and keeps repeated release empty', async () => {
  const { terminal, canvas } = await failedPixelRestore()
  const failed = [canvas.width, canvas.height]
  expect(terminal.releaseSurface()).toBe('released')
  expect([failed, [canvas.width, canvas.height]]).toEqual([
    [0, 0],
    [0, 0],
  ])
  expect(terminal.prepareSurface()).toBe('ready')
  expect(terminal.visibleLines()[0]?.trimEnd()).toBe('before hidden')
})

it('resumes ordinary Canvas writes after an immediate surface allocation retry', async () => {
  const { terminal, clock } = await failedPixelRestore()
  expect(terminal.prepareSurface()).toBe('ready')
  expect(terminal.visibleLines()[0]?.trimEnd()).toBe('before hidden')
  terminal.write(' live')
  clock.flushFrames()
  expect(terminal.visibleLines()[0]?.trimEnd()).toBe('before hidden live')
})
