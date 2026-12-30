import { testFontUrl } from '../tests/fonts.js'
import { requireWebGpu } from '../render/tests/webgpu-capability.js'
import { requireWorkerWebGl } from '../render/tests/worker-webgl-capability.js'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { page } from 'vitest/browser'
import { Terminal as MainTerminal, type GhosttyWebGpuRendererFactory } from '../../dist/index.js'
import { attachTerminalHotkeys } from '../../dist/extensions/hotkeys/index.js'
import {
  Terminal as WorkerTerminal,
  TerminalWorkerError,
  TerminalWorkerPool,
} from '../../dist/worker/index.js'
import { workerOpenTimeout, workerOperationTimeout } from '../../dist/worker/protocol.js'
import { WorkerTerminalExecution } from '../../dist/worker/execution.js'
import { Terminal as SessionTerminal } from '../../dist/dom/terminal.js'
import type { TerminalApi } from '../../dist/dom/terminal-api.js'
import { WebGlTerminalRenderer } from '../../dist/render/webgl/renderer.js'
import { WebGpuTerminalRenderer } from '../../dist/render/webgpu/renderer.js'
import { createDomInputController } from '../../dist/dom/input.js'
import type {
  TerminalOutputReady,
  TerminalOutputMessage,
  TerminalOutputAck,
  WorkerMessage,
} from './protocol.js'
import type { DeviceObservation } from './tests/device-loss.worker.js'
import type { DeviceLifecycleObservation } from './tests/device-lifecycle.worker.js'
import { observeDevice, type DeviceLifecycleCounts } from './tests/device-lifecycle.js'
import { rendererPlatforms } from '../render/tests/platforms.js'
import { stubRendererNavigator, restoreRendererNavigator } from '../render/tests/navigator.js'
import { saveScreenshot } from '../tests/artifacts.js'
import { browserHangCaps } from '../tests/hang-caps.js'

const family = 'PackagedWorkerTest'
const fontUrl = testFontUrl
const workerUrl = new URL('../../dist/worker/entry.js', import.meta.url)
const assets = {
  wasm: new URL('../../ghostty-vt.wasm', import.meta.url).href,
  bridge: new URL('../../bridge.wasm', import.meta.url).href,
}
const active: TerminalApi[] = []
const containers: HTMLElement[] = []
afterEach(async () => {
  for (const terminal of active.splice(0)) await terminal.dispose()
  for (const container of containers.splice(0)) container.remove()
  restoreRendererNavigator()
})
function container(): HTMLDivElement {
  const value = document.createElement('div')
  value.style.cssText = 'width:480px;height:160px;position:relative'
  document.body.append(value)
  containers.push(value)
  return value
}
async function eventually(condition: () => boolean | Promise<boolean>): Promise<void> {
  const deadline = Date.now() + browserHangCaps.wait
  while (!(await condition())) {
    if (Date.now() > deadline) expect.fail('Submitted worker frame did not arrive')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}
async function create(
  mode: 'main' | 'webgpu' | 'webgl',
  enableAccessibility = false,
  textBlink?: boolean,
  rendererRequired = true,
) {
  if (mode === 'webgpu') requireWebGpu()
  if (mode === 'webgl' && rendererRequired) await requireWorkerWebGl()
  const appearance = { font: { family, size: 16 }, cursor: { blink: false } }
  if (mode === 'main') {
    const face = await new FontFace(family, `url(${JSON.stringify(fontUrl)})`).load()
    document.fonts.add(face)
    const terminal = await MainTerminal.create({
      accessibility: enableAccessibility ? {} : false,
      appearance,
      textBlink,
      runtime: { kind: 'owned', options: assets },
      rendererFactory: (options) => WebGlTerminalRenderer.create(options),
    })
    active.push(terminal)
    return terminal
  }
  const terminal = await WorkerTerminal.create({
    accessibility: enableAccessibility ? {} : false,
    appearance,
    textBlink,
    backend: mode,
    fonts: [{ family, source: { url: fontUrl } }],
  })
  active.push(terminal)
  return terminal
}

interface WorkerPlatformCase {
  name: string
  platform: string
  backend: 'auto' | 'webgpu'
  expected: 'webgl2' | 'webgpu'
  unavailableWebGl: boolean
}

it.each(['main', 'webgl'] as const)(
  '%s routes alternate-screen wheel through live core modes',
  async (mode) => {
    const terminal = await create(mode)
    const host = container()
    await terminal.open(host)
    await eventually(() => terminal.submittedFrame !== undefined)
    const canvas = host.querySelector('canvas')
    if (!canvas) throw new Error('Terminal canvas is missing')
    const output: string[] = []
    terminal.onData(({ bytes }) => output.push(new TextDecoder().decode(bytes)))
    await terminal.write('\x1b[?1049h')
    canvas.dispatchEvent(new WheelEvent('wheel', { cancelable: true, deltaMode: 1, deltaY: -1 }))
    await eventually(() => output.length === 1)
    await terminal.write('\x1b[?1h')
    canvas.dispatchEvent(new WheelEvent('wheel', { cancelable: true, deltaMode: 1, deltaY: 1 }))
    await eventually(() => output.length === 2)
    await terminal.write('\x1b[?1007l')
    canvas.dispatchEvent(new WheelEvent('wheel', { cancelable: true, deltaMode: 1, deltaY: -1 }))
    await terminal.readLines(0, 1)
    expect(output).toEqual(['\x1b[A', '\x1bOB'])
  },
)

it.each(
  rendererPlatforms
    .map<WorkerPlatformCase>((platform) => ({
      name: platform.name,
      platform: platform.name,
      backend: 'auto',
      expected: platform.backend,
      unavailableWebGl: false,
    }))
    .concat([
      {
        name: 'Linux without WebGL',
        platform: 'Linux legacy platform',
        backend: 'auto',
        expected: 'webgpu',
        unavailableWebGl: true,
      },
      {
        name: 'explicit WebGPU on Linux',
        platform: 'Linux legacy platform',
        backend: 'webgpu',
        expected: 'webgpu',
        unavailableWebGl: false,
      },
    ]),
)('selects the worker renderer for $name', async (test) => {
  const channel = new BroadcastChannel(`platform-capability-${test.name}`)
  onTestFinished(() => channel.close())
  let adapterAvailable: boolean | undefined
  channel.onmessage = ({ data }: MessageEvent<unknown>) => {
    if (typeof data === 'boolean') adapterAvailable = data
  }
  const url = new URL('./tests/platform-backend.worker.ts', import.meta.url)
  url.searchParams.set('capabilityChannel', channel.name)
  url.searchParams.set('platform', test.platform)
  if (test.unavailableWebGl) url.searchParams.set('unavailableWebGl', '1')
  if (!navigator.gpu && test.backend !== 'webgpu' && !test.unavailableWebGl)
    await requireWorkerWebGl()
  const terminal = await WorkerTerminal.create({
    assets,
    appearance: { font: { family, size: 16 }, cursor: { blink: false } },
    backend: test.backend,
    workerUrl: url,
    fonts: [{ family, source: { url: fontUrl } }],
  })
  active.push(terminal)
  let failure: unknown
  try {
    await terminal.open(container())
  } catch (cause) {
    failure = cause
  }
  let expected = test.expected
  if (expected === 'webgpu') {
    await expect.poll(() => adapterAvailable).toBeTypeOf('boolean')
    if (!adapterAvailable) expected = 'webgl2'
  }
  if (expected !== test.expected && (test.backend === 'webgpu' || test.unavailableWebGl)) {
    expect(failure).toMatchObject({ code: 'capability', operation: 'renderer.webgpu' })
    expect(terminal.diagnostics.rendererBackend).toBeUndefined()
    return
  }
  expect(failure).toBeUndefined()
  await terminal.write('platform renderer selection')
  await eventually(
    () => terminal.visibleLines()[0]?.includes('platform renderer selection') === true,
  )
  expect(terminal.diagnostics.rendererBackend).toBe(expected)
})

it.each(['createShader', 'createProgram', 'createBuffer', 'createVertexArray', 'createTexture'])(
  'replaces the transferred Linux canvas after %s fails and presents WebGPU output',
  async (allocation) => {
    requireWebGpu()
    const url = new URL('./tests/platform-backend.worker.ts', import.meta.url)
    url.searchParams.set('platform', 'Linux legacy platform')
    url.searchParams.set('allocationFailure', allocation)
    const retired = new BroadcastChannel(crypto.randomUUID())
    onTestFinished(() => retired.close())
    url.searchParams.set('capabilityChannel', retired.name)
    await requireWorkerWebGl()
    const terminal = await WorkerTerminal.create({
      assets,
      appearance: { font: { family, size: 16 }, cursor: { blink: false } },
      backend: 'auto',
      workerUrl: url,
      fonts: [{ family, source: { url: fontUrl } }],
    })
    active.push(terminal)
    const host = container()
    await terminal.open(host)
    await terminal.write('allocation recovery')
    await eventually(() => terminal.visibleLines()[0]?.includes('allocation recovery') === true)
    expect(terminal.diagnostics.rendererBackend).toBe('webgpu')
    expect(host.querySelector('canvas')?.isConnected).toBe(true)
    expect(JSON.parse((await terminal.captureViewport())!).version).toBe(1)
    const dimensions = Promise.withResolvers<number[]>()
    retired.onmessage = ({ data }: MessageEvent<unknown>) => {
      if (Array.isArray(data)) dimensions.resolve(data)
    }
    retired.postMessage('read retired canvas')
    expect(await dimensions.promise).toEqual([0, 0])
  },
)

it('compiles absolute wasm assets on the page while the worker script loads', async () => {
  await requireWorkerWebGl()
  const query = `?page-compile=${crypto.randomUUID()}`
  const pageAssets = { wasm: assets.wasm + query, bridge: assets.bridge + query }
  const fetched: string[] = []
  const observer = new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) fetched.push(entry.name)
  })
  observer.observe({ type: 'resource' })
  onTestFinished(() => observer.disconnect())
  const terminal = await WorkerTerminal.create({
    assets: pageAssets,
    appearance: { font: { family, size: 16 }, cursor: { blink: false } },
    backend: 'webgl',
    workerUrl,
    fonts: [{ family, source: { url: fontUrl } }],
  })
  active.push(terminal)
  await terminal.open(container())
  await terminal.write('page compiled wasm')
  await eventually(() => terminal.visibleLines()[0]?.includes('page compiled wasm') === true)
  expect(fetched).toEqual(expect.arrayContaining([pageAssets.wasm, pageAssets.bridge]))
})

it('propagates Linux worker shader programming failures', async () => {
  const url = new URL('./tests/platform-backend.worker.ts', import.meta.url)
  url.searchParams.set('platform', 'Linux legacy platform')
  url.searchParams.set('shaderFailure', '1')
  await requireWorkerWebGl()
  const terminal = await WorkerTerminal.create({
    assets,
    backend: 'auto',
    workerUrl: url,
    appearance: { font: { family, size: 16 } },
    fonts: [{ family, source: { url: fontUrl } }],
  })
  active.push(terminal)
  await expect(terminal.open(container())).rejects.toBeInstanceOf(TerminalWorkerError)
  expect(terminal.diagnostics.rendererBackend).toBeUndefined()
})

it.each(['auto', 'webgpu'] as const)(
  'selects the requested worker backend with a software adapter (%s)',
  async (backend) => {
    requireWebGpu()
    const channel = new BroadcastChannel(`software-adapter-${backend}`)
    const observations: string[] = []
    channel.onmessage = ({ data }) => observations.push(data)
    try {
      const url = new URL('./tests/software-adapter.worker.ts', import.meta.url)
      url.searchParams.set('channel', channel.name)
      const terminal = await WorkerTerminal.create({
        assets,
        appearance: { font: { family, size: 16 }, cursor: { blink: false } },
        backend,
        workerUrl: url,
        fonts: [{ family, source: { url: fontUrl } }],
      })
      active.push(terminal)
      await terminal.open(container())
      await terminal.write('software adapter selection')
      await eventually(
        () => terminal.visibleLines()[0]?.includes('software adapter selection') === true,
      )
      expect(terminal.diagnostics.rendererBackend).toBe(backend === 'auto' ? 'webgl2' : 'webgpu')
      await expect.poll(() => observations.filter((value) => value === 'adapter').length).toBe(1)
      expect(observations.filter((value) => value === 'device')).toHaveLength(
        backend === 'auto' ? 0 : 1,
      )
    } finally {
      channel.close()
    }
  },
)

it.each([
  ['auto', 'software'],
  ['webgpu', 'software'],
  ['auto', 'missing'],
] as const)(
  'handles main hardware device loss (%s, replacement: %s)',
  async (backend, replacement) => {
    requireWebGpu()
    stubRendererNavigator({ platform: 'MacIntel', userAgent: '' })
    const requestAdapter = navigator.gpu.requestAdapter.bind(navigator.gpu)
    const devices: GPUDevice[] = []
    let adapterRequests = 0
    const acquisition = vi
      .spyOn(navigator.gpu, 'requestAdapter')
      .mockImplementation(async (options) => {
        const request = ++adapterRequests
        if (request > 1 && replacement === 'missing') return null
        const adapter = await requestAdapter(options)
        if (!adapter) return null
        return {
          isFallbackAdapter: request > 1,
          info: { description: request > 1 ? 'SwiftShader' : 'Apple M1' },
          requestDevice: async () => {
            const device = await adapter.requestDevice()
            devices.push(device)
            return device
          },
        } as unknown as GPUAdapter
      })
    try {
      const explicitFactory: GhosttyWebGpuRendererFactory = WebGpuTerminalRenderer.create
      const terminal = await MainTerminal.create({
        appearance: { cursor: { blink: false } },
        runtime: { kind: 'owned', options: assets },
        rendererFactory: backend === 'webgpu' ? explicitFactory : undefined,
      })
      active.push(terminal)
      const errors: unknown[] = []
      terminal.on('error', (event) => errors.push(event))
      await terminal.open(container())
      await expect.poll(() => terminal.diagnostics.rendererBackend).toBe('webgpu')
      await terminal.write('BEFORE-LOSS')
      await eventually(() => terminal.visibleLines()[0]?.includes('BEFORE-LOSS') === true)
      expect(errors).toHaveLength(0)
      expect(devices).toHaveLength(1)
      const beforeLoss = terminal.submittedFrame!.frame
      devices[0]!.destroy()
      await devices[0]!.lost
      await eventually(() => adapterRequests >= 2)
      if (replacement === 'missing') {
        await expect.poll(() => errors.length).toBe(1)
        expect(errors[0]).toMatchObject({
          operation: 'renderer.restore',
          cause: { name: 'WebGpuUnavailableError', reason: 'adapter' },
        })
        expect(devices).toHaveLength(1)
        await terminal.dispose()
        return
      }
      await expect.poll(() => devices.length).toBe(2)
      await terminal.write('\r\nAFTER-LOSS')
      await eventually(() => terminal.visibleLines().join('\n').includes('AFTER-LOSS'))
      expect(errors).toHaveLength(0)
      expect(terminal.diagnostics.rendererBackend).toBe('webgpu')
      expect(terminal.submittedFrame!.frame).toBeGreaterThan(beforeLoss)
      expect(terminal.lifecycle).toBe('open')
      if (backend === 'auto') {
        const fresh = await MainTerminal.create({
          appearance: { cursor: { blink: false } },
          runtime: { kind: 'owned', options: assets },
        })
        active.push(fresh)
        await fresh.open(container())
        await expect.poll(() => fresh.diagnostics.rendererBackend).toBe('webgl2')
        expect(devices).toHaveLength(2)
        await fresh.write('SOFTWARE AT CREATION')
        await eventually(() => fresh.visibleLines().join('\n').includes('SOFTWARE AT CREATION'))
        await terminal.write('\r\nRESTORED TERMINAL STILL PAINTS')
        await eventually(() =>
          terminal.visibleLines().join('\n').includes('RESTORED TERMINAL STILL PAINTS'),
        )
        expect(errors).toHaveLength(0)
      }
      await terminal.dispose()
    } finally {
      acquisition.mockRestore()
    }
  },
)

it.each([
  ['auto', 'software'],
  ['webgpu', 'software'],
  ['auto', 'missing'],
] as const)(
  'handles worker hardware device loss (%s, replacement: %s)',
  async (backend, replacement) => {
    requireWebGpu()
    const channelName = `packaged-hardware-to-software-${backend}-${replacement}`
    const channel = new BroadcastChannel(channelName)
    const observations: Array<{ type: string; request: number }> = []
    channel.onmessage = ({ data }) => observations.push(data)
    try {
      const url = new URL('./tests/hardware-to-software.worker.ts', import.meta.url)
      url.searchParams.set('channel', channelName)
      url.searchParams.set('replacement', replacement)
      const terminal = await WorkerTerminal.create({
        assets,
        appearance: { font: { family, size: 16 }, cursor: { blink: false } },
        backend,
        workerUrl: url,
        fonts: [{ family, source: { url: fontUrl } }],
      })
      active.push(terminal)
      const errors: unknown[] = []
      terminal.on('error', (event) => errors.push(event))
      await terminal.open(container())
      expect(terminal.diagnostics.rendererBackend).toBe('webgpu')
      await terminal.write('BEFORE-LOSS')
      await eventually(() => terminal.visibleLines()[0]?.includes('BEFORE-LOSS') === true)
      expect(errors).toHaveLength(0)
      const beforeLoss = terminal.submittedFrame!.frame
      channel.postMessage('destroy')
      await eventually(() =>
        observations.some((value) => value.type === 'adapter' && value.request === 2),
      )
      if (replacement === 'missing') {
        await expect.poll(() => errors.length).toBe(1)
        expect(errors[0]).toMatchObject({
          cause: { name: 'TerminalWorkerError', code: 'capability', operation: 'renderer.webgpu' },
        })
        expect(observations.filter((value) => value.type === 'device')).toHaveLength(1)
        await expect.poll(() => terminal.lifecycle).toBe('disposed')
        return
      }
      await expect
        .poll(() => observations.some((value) => value.type === 'device' && value.request === 2))
        .toBe(true)
      await terminal.write('\r\nAFTER-LOSS')
      await eventually(() => terminal.visibleLines().join('\n').includes('AFTER-LOSS'))
      expect(errors).toHaveLength(0)
      expect(terminal.diagnostics.rendererBackend).toBe('webgpu')
      expect(terminal.submittedFrame!.frame).toBeGreaterThan(beforeLoss)
      expect(terminal.lifecycle).toBe('open')
      await terminal.dispose()
    } finally {
      channel.close()
    }
  },
)

it('rejects an opening reply without font metrics before inputReady', async () => {
  const inputReady = vi.fn()
  await requireWorkerWebGl()
  const terminal = await WorkerTerminal.create({
    assets,
    appearance: { font: { family, size: 16 }, cursor: { blink: false } },
    backend: 'webgl',
    workerUrl: new URL('./tests/opening-reply.worker.ts', import.meta.url),
    fonts: [{ family, source: { url: fontUrl } }],
    inputHooks: { inputReady },
  })
  active.push(terminal)
  const root = container()
  await expect(terminal.open(root)).rejects.toMatchObject({
    name: 'TerminalWorkerError',
    code: 'protocol',
    operation: 'open.font',
    status: 500,
    why: 'The terminal worker received an invalid message.',
    fix: 'Create a new terminal with matching package assets.',
  })
  expect(inputReady).not.toHaveBeenCalled()
  expect(terminal.lifecycle).toBe('disposed')
  expect(root.childElementCount).toBe(0)
})

it('waits and destroys each public Window device once', async () => {
  requireWebGpu()
  const devices: DeviceLifecycleCounts[] = []
  const request = GPUAdapter.prototype.requestDevice
  const acquisition = vi
    .spyOn(GPUAdapter.prototype, 'requestDevice')
    .mockImplementation(async function (this: GPUAdapter, descriptor) {
      const device = await request.call(this, descriptor)
      devices.push(observeDevice(device, devices.length))
      return device
    })
  try {
    const face = await new FontFace(family, `url(${JSON.stringify(fontUrl)})`).load()
    document.fonts.add(face)
    const terminal = await MainTerminal.create({
      appearance: { font: { family, size: 16 }, cursor: { blink: false } },
      runtime: { kind: 'owned', options: assets },
      rendererFactory: (options) => WebGpuTerminalRenderer.create(options),
    })
    active.push(terminal)
    await terminal.open(container())
    expect(terminal.diagnostics.rendererBackend).toBe('webgpu')
    await terminal.write('known-good lifecycle')
    await eventually(() => terminal.visibleLines()[0]?.includes('known-good lifecycle') === true)
    await terminal.dispose()
    await eventually(() => devices.some((value) => value.destroys > 0))
    console.info('Packaged Window device lifecycle', JSON.stringify(devices))
    expect(devices).toEqual([{ device: 0, waits: 1, destroys: 1 }])
  } finally {
    acquisition.mockRestore()
  }
})

it.each([
  'normal',
  'recovered',
  'held',
  'rejected-held',
  'retired-held',
  'replacement-held',
  'rejected',
  'setup-failed',
] as const)(
  'waits and destroys each public worker device once before closing (%s)',
  async (mode) => {
    requireWebGpu()
    const channel = new BroadcastChannel('packaged-worker-device-lifecycle')
    const observations: DeviceLifecycleObservation[] = []
    channel.onmessage = ({ data }: MessageEvent<DeviceLifecycleObservation>) =>
      observations.push(data)
    try {
      const url = new URL('./tests/device-lifecycle.worker.ts', import.meta.url)
      url.searchParams.set('lifecycle', mode)
      const terminal = await WorkerTerminal.create({
        assets,
        appearance: { font: { family, size: 16 }, cursor: { blink: false } },
        backend: 'webgpu',
        workerUrl: url,
        fonts: [{ family, source: { url: fontUrl } }],
      })
      active.push(terminal)
      if (mode === 'setup-failed') {
        await expect(terminal.open(container())).rejects.toBeInstanceOf(TerminalWorkerError)
      } else {
        await terminal.open(container())
        await terminal.write('known-good lifecycle')
        await eventually(
          () => terminal.visibleLines()[0]?.includes('known-good lifecycle') === true,
        )
      }
      const recovering =
        mode === 'recovered' || mode === 'retired-held' || mode === 'replacement-held'
      if (recovering) {
        const frame = terminal.submittedFrame!.frame
        channel.postMessage('lose')
        await eventually(() =>
          observations.some((value) => value.type === 'acquired' && value.device === 1),
        )
        if (mode !== 'replacement-held') {
          await eventually(() => terminal.submittedFrame!.frame > frame)
          await terminal.write('\r recovered lifecycle')
          await eventually(
            () => terminal.visibleLines()[0]?.includes('recovered lifecycle') === true,
          )
        }
      }
      const disposal = terminal.dispose()
      if (mode === 'replacement-held') {
        await eventually(() =>
          observations.some((value) => value.type === 'destroyed' && value.device === 0),
        )
        channel.postMessage('inspect')
        await eventually(() =>
          observations.some((value) => value.type === 'inspected' || value.type === 'completed'),
        )
        expect(observations.some((value) => value.type === 'completed')).toBe(false)
        expect(observations.find((value) => value.type === 'inspected')).toEqual({
          type: 'inspected',
          devices: [
            { device: 0, waits: 1, destroys: 1 },
            { device: 1, waits: 0, destroys: 0 },
          ],
        })
        channel.postMessage('acquire')
      }
      if (mode === 'retired-held') {
        await eventually(() =>
          observations.some((value) => value.type === 'destroyed' && value.device === 1),
        )
        channel.postMessage('inspect')
        await eventually(() =>
          observations.some((value) => value.type === 'inspected' || value.type === 'completed'),
        )
        console.info('Packaged worker pending retired device', JSON.stringify(observations))
        expect(observations.some((value) => value.type === 'completed')).toBe(false)
        expect(observations.find((value) => value.type === 'inspected')).toEqual({
          type: 'inspected',
          devices: [
            { device: 0, waits: 1, destroys: 0 },
            { device: 1, waits: 1, destroys: 1 },
          ],
        })
      }
      if (mode === 'held' || mode === 'rejected-held') {
        await eventually(() => observations.some((value) => value.type === 'waiting'))
        channel.postMessage('inspect')
        await eventually(() =>
          observations.some((value) => value.type === 'inspected' || value.type === 'completed'),
        )
        console.info('Packaged worker pending queue fence', JSON.stringify(observations))
        expect(observations.some((value) => value.type === 'completed')).toBe(false)
        expect(observations.find((value) => value.type === 'inspected')).toEqual({
          type: 'inspected',
          devices: [{ device: 0, waits: 1, destroys: 0 }],
        })
      }
      if (mode === 'held' || mode === 'rejected-held' || mode === 'retired-held')
        channel.postMessage('release')
      await disposal
      await terminal.dispose()
      await eventually(() => observations.some((value) => value.type === 'completed'))
      const completed = observations.find((value) => value.type === 'completed')!
      console.info('Packaged worker device lifecycle', mode, JSON.stringify(observations))
      const count = recovering ? 2 : 1
      expect(observations.filter((value) => value.type === 'acquired')).toHaveLength(count)
      expect(completed).toEqual({
        type: 'completed',
        devices: Array.from({ length: count }, (_, device) => ({ device, waits: 1, destroys: 1 })),
      })
    } finally {
      channel.postMessage('acquire')
      channel.postMessage('release')
      channel.close()
    }
  },
)

it.each(['normal', 'held', 'retired-held', 'replacement-held'] as const)(
  'bounds idle fatal worker shutdown (%s)',
  async (mode) => {
    requireWebGpu()
    const channel = new BroadcastChannel('packaged-worker-device-lifecycle')
    const observations: DeviceLifecycleObservation[] = []
    channel.onmessage = ({ data }: MessageEvent<DeviceLifecycleObservation>) =>
      observations.push(data)
    const url = new URL('./tests/device-lifecycle.worker.ts', import.meta.url)
    url.searchParams.set('lifecycle', mode)
    url.searchParams.set('clock', 'manual')
    const terminal = await WorkerTerminal.create({
      assets,
      appearance: { font: { family, size: 16 }, cursor: { blink: false } },
      backend: 'webgpu',
      workerUrl: url,
      fonts: [{ family, source: { url: fontUrl } }],
    })
    const errors: unknown[] = []
    terminal.on('error', ({ cause }) => errors.push(cause))
    const terminate = vi.spyOn(Worker.prototype, 'terminate')
    const producer = new MessageChannel()
    const ready = new Promise<TerminalOutputReady>((resolve) => {
      producer.port1.onmessage = ({ data }: MessageEvent<TerminalOutputReady>) => {
        if (data.type === 'ready') resolve(data)
      }
      producer.port1.start()
    })
    try {
      await terminal.open(container())
      await terminal.attachOutputPort(producer.port2)
      const identity = await ready
      await terminal.write('known-good idle lifecycle')
      await eventually(() => terminal.visibleLines()[0]?.includes('known-good idle') === true)
      const recovering = mode === 'retired-held' || mode === 'replacement-held'
      if (recovering) {
        const frame = terminal.submittedFrame!.frame
        channel.postMessage('lose')
        await eventually(() =>
          observations.some((value) => value.type === 'acquired' && value.device === 1),
        )
        if (mode === 'retired-held') {
          await eventually(() => terminal.submittedFrame!.frame > frame)
          await terminal.write('\r recovered idle lifecycle')
        }
      }
      channel.postMessage('hold-layout')
      await eventually(() => observations.some((value) => value.type === 'layout-armed'))
      window.dispatchEvent(new Event('resize'))
      await eventually(() => observations.some((value) => value.type === 'layout-held'))
      expect(terminal.hasPendingFrame).toBe(true)
      channel.postMessage('release-layout')
      await eventually(() => !terminal.hasPendingFrame)
      expect(terminal.hasPendingFrame).toBe(false)
      expect(errors).toEqual([])
      terminate.mockClear()
      const bytes = new TextEncoder().encode('invalid producer sequence')
      producer.port1.postMessage({ ...identity, type: 'output', sequence: 2, data: bytes }, [
        bytes.buffer,
      ])
      if (mode === 'normal') {
        await eventually(() => errors.length > 0)
        await eventually(() => observations.some((value) => value.type === 'completed'))
        expect(errors).toHaveLength(1)
        expect(errors[0]).toMatchObject({ code: 'protocol', operation: 'output' })
        expect(observations.find((value) => value.type === 'completed')).toEqual({
          type: 'completed',
          devices: [{ device: 0, waits: 1, destroys: 1 }],
        })
        expect(observations.filter((value) => value.type === 'warning')).toEqual([])
        expect(observations.filter((value) => value.type === 'deadline-armed')).toEqual([
          { type: 'deadline-armed', delay: 15_000 },
        ])
        expect(observations.filter((value) => value.type === 'deadline-cleared')).toEqual([
          { type: 'deadline-cleared', delay: 15_000 },
        ])
        expect(terminate).toHaveBeenCalled()
        return
      }
      const destroyedDevice = mode === 'retired-held' ? 1 : 0
      await eventually(() =>
        observations.some((value) =>
          mode === 'held'
            ? value.type === 'waiting'
            : value.type === 'destroyed' && value.device === destroyedDevice,
        ),
      )
      channel.postMessage('inspect')
      await eventually(() => observations.some((value) => value.type === 'inspected'))
      const devices = [{ device: 0, waits: 1, destroys: mode === 'replacement-held' ? 1 : 0 }]
      if (recovering)
        devices.push({
          device: 1,
          waits: mode === 'retired-held' ? 1 : 0,
          destroys: mode === 'retired-held' ? 1 : 0,
        })
      console.info('Packaged worker idle shutdown pending', mode, JSON.stringify(observations))
      expect(observations.find((value) => value.type === 'inspected')).toEqual({
        type: 'inspected',
        devices,
      })
      expect(terminal.hasPendingFrame).toBe(false)
      expect(errors).toEqual([])
      expect(terminate).not.toHaveBeenCalled()
      await eventually(() => observations.some((value) => value.type === 'deadline-armed'))
      expect(observations.filter((value) => value.type === 'deadline-armed')).toEqual([
        { type: 'deadline-armed', delay: 15_000 },
      ])
      channel.postMessage('deadline')
      await eventually(() => errors.length > 0)
      await eventually(() => observations.some((value) => value.type === 'abandoned'))
      console.info('Packaged worker idle shutdown expired', mode, JSON.stringify(observations))
      const internal = {
        deviceCount: recovering ? 2 : 1,
        reason: 'shutdown-deadline',
        timeoutMs: 15_000,
      }
      expect(errors).toHaveLength(1)
      expect(errors[0]).toMatchObject({ code: 'timeout', operation: 'cleanup', internal })
      expect(observations.filter((value) => value.type === 'warning')).toEqual([
        {
          type: 'warning',
          value: expect.objectContaining({ level: 'warn', area: 'worker.shutdown', ...internal }),
        },
      ])
      expect(observations.find((value) => value.type === 'abandoned')).toEqual({
        type: 'abandoned',
        devices,
      })
      expect(observations.some((value) => value.type === 'completed')).toBe(false)
      expect(terminate).toHaveBeenCalled()
    } finally {
      channel.postMessage('acquire')
      channel.postMessage('release')
      channel.postMessage('release-layout')
      await terminal.dispose().catch(() => {})
      producer.port1.close()
      producer.port2.close()
      channel.close()
      terminate.mockRestore()
    }
  },
)

it.each(['release', 'deadline'] as const)(
  'joins initial device acquisition during fatal public worker shutdown (%s)',
  async (outcome) => {
    requireWebGpu()
    const channel = new BroadcastChannel('packaged-worker-device-lifecycle')
    const observations: DeviceLifecycleObservation[] = []
    channel.onmessage = ({ data }: MessageEvent<DeviceLifecycleObservation>) =>
      observations.push(data)
    const url = new URL('./tests/device-lifecycle.worker.ts', import.meta.url)
    url.searchParams.set('lifecycle', 'initial-held')
    if (outcome === 'deadline') url.searchParams.set('clock', 'manual')
    const worker = new Worker(url, { type: 'module' })
    const control = new MessageChannel()
    const messages: WorkerMessage[] = []
    control.port1.onmessage = ({ data }: MessageEvent<WorkerMessage>) => messages.push(data)
    control.port1.start()
    try {
      worker.postMessage(
        {
          type: 'initialize',
          terminal: 'acquisition-test',
          generation: 1,
          port: control.port2,
          assets,
          backend: 'webgpu',
          faces: [{ family, source: { url: fontUrl } }],
          appearance: { font: { family, size: 16 }, cursor: { blink: false } },
        },
        [control.port2],
      )
      await eventually(() => messages.some((value) => value.type === 'reply' && value.id === 0))
      const canvas = new OffscreenCanvas(480, 160)
      const barrier = new OffscreenCanvas(1, 1)
      control.port1.postMessage(
        {
          type: 'request',
          terminal: 'acquisition-test',
          generation: 1,
          id: 1,
          control: 1,
          output: 0,
          command: 'open',
          args: [
            canvas,
            {
              identity: 1,
              width: 480,
              height: 160,
              pixelRatio: 1,
              padding: { left: 0, right: 0, top: 0, bottom: 0 },
              scrollbarWidth: 0,
              autoFit: true,
            },
            barrier,
          ],
        },
        [canvas, barrier],
      )
      await eventually(() => observations.some((value) => value.type === 'acquired'))
      control.port1.postMessage({
        type: 'request',
        terminal: 'acquisition-test',
        generation: 2,
        id: 2,
        control: 2,
        output: 0,
        command: 'geometry',
        args: [],
      })
      await eventually(() => observations.some((value) => value.type === 'interrupted'))
      channel.postMessage('inspect')
      await eventually(() =>
        observations.some((value) => value.type === 'inspected' || value.type === 'completed'),
      )
      console.info('Packaged worker pending initial acquisition', JSON.stringify(observations))
      expect(observations.some((value) => value.type === 'completed')).toBe(false)
      expect(observations.find((value) => value.type === 'inspected')).toEqual({
        type: 'inspected',
        devices: [{ device: 0, waits: 0, destroys: 0 }],
      })
      if (outcome === 'deadline') {
        await eventually(() => observations.some((value) => value.type === 'deadline-armed'))
        channel.postMessage('deadline')
        await eventually(() => messages.some((value) => value.type === 'fatal'))
        await eventually(() => observations.some((value) => value.type === 'closed'))
        const internal = { deviceCount: 1, reason: 'shutdown-deadline', timeoutMs: 15_000 }
        expect(messages.filter((value) => value.type === 'fatal')).toHaveLength(1)
        expect(messages.find((value) => value.type === 'fatal')).toMatchObject({
          failure: { code: 'timeout', operation: 'cleanup', internal },
        })
        expect(observations.filter((value) => value.type === 'warning')).toEqual([
          {
            type: 'warning',
            value: expect.objectContaining({ level: 'warn', area: 'worker.shutdown', ...internal }),
          },
        ])
        expect(observations.find((value) => value.type === 'abandoned')).toEqual({
          type: 'abandoned',
          devices: [{ device: 0, waits: 0, destroys: 0 }],
        })
        expect(observations.some((value) => value.type === 'completed')).toBe(false)
        return
      }
      channel.postMessage('acquire')
      await eventually(() => messages.some((value) => value.type === 'fatal'))
      await eventually(() => observations.some((value) => value.type === 'completed'))
      console.info('Packaged worker fatal acquisition lifecycle', JSON.stringify(observations))
      expect(messages.find((value) => value.type === 'fatal')).toMatchObject({
        failure: { code: 'protocol', operation: 'request' },
      })
      expect(observations.find((value) => value.type === 'completed')).toEqual({
        type: 'completed',
        devices: [{ device: 0, waits: 1, destroys: 1 }],
      })
    } finally {
      channel.postMessage('acquire')
      channel.postMessage('release')
      worker.terminate()
      control.port1.close()
      control.port2.close()
      channel.close()
    }
  },
)

it('rejects unfinished worker cleanup at the shared shutdown deadline', async () => {
  requireWebGpu()
  const channel = new BroadcastChannel('packaged-worker-device-lifecycle')
  const observations: DeviceLifecycleObservation[] = []
  channel.onmessage = ({ data }: MessageEvent<DeviceLifecycleObservation>) =>
    observations.push(data)
  const url = new URL('./tests/device-lifecycle.worker.ts', import.meta.url)
  url.searchParams.set('lifecycle', 'held')
  url.searchParams.set('clock', 'manual')
  const terminal = await WorkerTerminal.create({
    assets,
    appearance: { font: { family, size: 16 }, cursor: { blink: false } },
    backend: 'webgpu',
    workerUrl: url,
    fonts: [{ family, source: { url: fontUrl } }],
  })
  const terminate = vi.spyOn(Worker.prototype, 'terminate')
  const timeout = vi.spyOn(globalThis, 'setTimeout')
  try {
    await terminal.open(container())
    await terminal.write('known-good lifecycle')
    await eventually(() => terminal.visibleLines()[0]?.includes('known-good lifecycle') === true)
    timeout.mockClear()
    const disposal = terminal.dispose().then(
      () => undefined,
      (cause: unknown) => cause,
    )
    const hostDeadline = timeout.mock.calls.at(-1)
    expect(hostDeadline?.[1]).toBe(15_000)
    await eventually(() => observations.some((value) => value.type === 'waiting'))
    channel.postMessage('inspect')
    await eventually(() => observations.some((value) => value.type === 'inspected'))
    expect(observations.find((value) => value.type === 'inspected')).toEqual({
      type: 'inspected',
      devices: [{ device: 0, waits: 1, destroys: 0 }],
    })
    await eventually(() => observations.some((value) => value.type === 'deadline-armed'))
    expect(observations.filter((value) => value.type === 'deadline-armed')).toEqual([
      { type: 'deadline-armed', delay: 15_000 },
    ])
    expect(terminate).not.toHaveBeenCalled()
    const callback = hostDeadline?.[0]
    if (typeof callback !== 'function') throw new Error('Host disposal deadline is missing')
    callback()
    expect(await disposal).toMatchObject({
      code: 'timeout',
      operation: expect.stringMatching(/^(dispose|cleanup)$/),
    })
    expect(terminate).toHaveBeenCalled()
    expect(observations.some((value) => value.type === 'completed')).toBe(false)
  } finally {
    channel.postMessage('release')
    await terminal.dispose().catch(() => {})
    channel.close()
    terminate.mockRestore()
    timeout.mockRestore()
  }
})

it('reacquires a live device and repaints after public worker device loss', async () => {
  requireWebGpu()
  const channel = new BroadcastChannel('packaged-worker-device-loss')
  const observations: DeviceObservation[] = []
  channel.onmessage = ({ data }: MessageEvent<DeviceObservation>) => observations.push(data)
  try {
    const terminal = await WorkerTerminal.create({
      assets,
      appearance: { font: { family, size: 16 }, cursor: { blink: false } },
      backend: 'webgpu',
      workerUrl: new URL('./tests/device-loss.worker.ts', import.meta.url),
      fonts: [{ family, source: { url: fontUrl } }],
    })
    active.push(terminal)
    await terminal.open(container())
    await eventually(() => observations.some((value) => value.type === 'acquired'))
    await terminal.write('\x1b[?25l\x1b[41m known-good worker \x1b[0m')
    await eventually(() => terminal.visibleLines()[0]?.includes('known-good worker') === true)
    channel.postMessage('capture')
    await eventually(() => observations.some((value) => value.type === 'armed'))
    await terminal.refresh(0, terminal.submittedFrame!.grid.rows - 1)
    await eventually(() => observations.some((value) => value.type === 'pixels'))
    const before = observations.find((value) => value.type === 'pixels')!
    expect(before.type).toBe('pixels')
    if (before.type !== 'pixels') return
    expect(before.pixels.some((value, index) => index % 4 !== 3 && value > 0)).toBe(true)
    expect(new Set(before.pixels.slice(0, 3)).size).toBeGreaterThan(1)
    const frame = terminal.submittedFrame!.frame
    channel.postMessage('destroy')
    await eventually(() => observations.some((value) => value.type === 'lost'))
    await eventually(() =>
      observations.some((value) => value.type === 'acquired' && value.device === 1),
    )
    await eventually(() =>
      observations.some((value) => value.type === 'pixels' && value.device === 1),
    )
    const after = observations.find((value) => value.type === 'pixels' && value.device === 1)!
    if (after.type !== 'pixels') return
    expect(after.pixels).toEqual(before.pixels)
    await eventually(() => terminal.submittedFrame!.frame > frame)
    await terminal.write('\r recovered worker')
    await eventually(() => terminal.visibleLines()[0]?.includes('recovered worker') === true)
    expect(observations.filter((value) => value.type === 'acquired')).toHaveLength(2)
    await saveScreenshot('packaged-worker-device-recovered.png', {
      element: terminal.element!,
      scale: 'css',
    })
  } finally {
    console.info(
      'Packaged worker device recovery',
      JSON.stringify({
        browser: navigator.userAgent,
        observations: observations.map((value) =>
          value.type === 'pixels'
            ? { type: value.type, device: value.device, pixelBytes: value.pixels.length }
            : value,
        ),
      }),
    )
    channel.close()
  }
})

async function expectBottom(terminal: TerminalApi): Promise<void> {
  await eventually(() => {
    const scrollbar = terminal.submittedFrame?.scrollbar
    return scrollbar !== undefined && scrollbar.offset === scrollbar.total - scrollbar.length
  })
}

async function wheelUp(terminal: TerminalApi): Promise<number> {
  const previous = terminal.submittedFrame!.scrollbar.offset
  terminal.canvas!.dispatchEvent(
    new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaMode: 1, deltaY: -6 }),
  )
  await eventually(() => terminal.submittedFrame!.scrollbar.offset < previous)
  return terminal.submittedFrame!.scrollbar.offset
}

it.each(['main', 'webgl', 'webgpu'] as const)(
  '%s returns to the bottom for terminal-owned input only',
  async (mode) => {
    const terminal = await create(mode)
    await terminal.open(container())
    const history = Array.from({ length: 60 }, (_, index) => `history ${index}`).join('\r\n')
    await terminal.write(history)
    await eventually(() => terminal.visibleLines().some((line) => line.includes('history 59')))
    const scrolled = await wheelUp(terminal)

    const output = await terminal.write('\r\noutput while scrolled')
    await eventually(() => terminal.submittedFrame!.nativeRevision >= output.revision)
    expect(terminal.submittedFrame!.scrollbar.offset).toBe(scrolled)
    await terminal.selectAll()
    const modifier = /^(Mac|iPhone|iPad|iPod)/iu.test(navigator.platform)
      ? { metaKey: true }
      : { ctrlKey: true, shiftKey: true }
    terminal.textarea!.dispatchEvent(
      new KeyboardEvent('keydown', {
        ...modifier,
        bubbles: true,
        cancelable: true,
        code: 'KeyC',
        key: 'c',
      }),
    )
    expect(terminal.submittedFrame!.scrollbar.offset).toBe(scrolled)

    terminal.textarea!.dispatchEvent(
      new KeyboardEvent('keydown', {
        bubbles: true,
        cancelable: true,
        code: 'KeyA',
        key: 'a',
      }),
    )
    await expectBottom(terminal)

    await wheelUp(terminal)
    terminal.textarea!.value = 'text input'
    terminal.textarea!.dispatchEvent(
      new InputEvent('input', { bubbles: true, data: 'text input', inputType: 'insertText' }),
    )
    await expectBottom(terminal)

    await wheelUp(terminal)
    const clipboard = new DataTransfer()
    clipboard.setData('text/plain', 'pasted input')
    const paste = new ClipboardEvent('paste', {
      bubbles: true,
      cancelable: true,
      clipboardData: clipboard,
    })
    Object.defineProperty(paste, 'clipboardData', { value: clipboard })
    expect(paste.clipboardData?.getData('text/plain')).toBe('pasted input')
    terminal.textarea!.dispatchEvent(paste)
    await expectBottom(terminal)
  },
)

describe.each(['main', 'webgl', 'webgpu'] as const)('%s shared await-style terminal', (mode) => {
  it('runs real native output, fitted layout, input, reset and captures through the packaged entry', async () => {
    const terminal = await create(mode)
    const root = container()
    const events: string[] = []
    terminal.on('title', (title) => events.push(title))
    await terminal.open(root)
    const bytes = new TextEncoder().encode('packaged worker\r\n\x1b]2;ordered-title\x07')
    const result = terminal.write(bytes)
    expect(result instanceof Promise).toBe(mode !== 'main')
    bytes.fill(0)
    await result
    expect(bytes.buffer.byteLength).toBeGreaterThan(0)
    expect(events).toEqual(['ordered-title'])
    await eventually(() => terminal.visibleLines()[0]?.trimEnd() === 'packaged worker')
    const summary = terminal.submittedFrame!
    expect(Object.isFrozen(summary)).toBe(true)
    expect(Object.isFrozen(summary.grid)).toBe(true)
    expect(summary).not.toHaveProperty('rows')
    expect(Object.isFrozen(terminal.visibleLines())).toBe(true)
    expect(summary.font.settings.family).toBe(family)
    expect(summary.grid.cellWidth).toBe(summary.font.cssCellWidth)
    expect(summary.grid.cellHeight).toBe(summary.font.cssCellHeight)
    expect(summary.grid.columns).toBeGreaterThan(1)
    await eventually(async () => (await terminal.frameSnapshot()) !== undefined)
    let capture: string | undefined
    await eventually(async () => {
      capture = await terminal.captureViewport()
      return capture !== undefined
    })
    expect(JSON.parse(capture!).version).toBe(1)
    expect((await terminal.readLines(0, 1))[0]?.text).toContain('packaged worker')
    expect(
      Array.from(
        await terminal.key({ action: 'press', code: 'KeyA', composing: false, text: 'a' }),
      ),
    ).toEqual([97])
    await terminal.write('\x1b[?2004h\x1b[?1004h')
    expect(new TextDecoder().decode(await terminal.paste('paste'))).toBe('\x1b[200~paste\x1b[201~')
    const output: string[] = []
    terminal.onData(({ bytes: data }) => output.push(new TextDecoder().decode(data)))
    terminal.focus()
    await eventually(() => output.includes('\x1b[I'))
    terminal.blur()
    await eventually(() => output.includes('\x1b[O'))
    terminal.textarea!.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'b', code: 'KeyB', bubbles: true, cancelable: true }),
    )
    await eventually(() => output.includes('b'))
    terminal.textarea!.value = 'text input'
    terminal.textarea!.dispatchEvent(
      new InputEvent('input', { data: 'text input', inputType: 'insertText', bubbles: true }),
    )
    await eventually(() => output.includes('text input'))
    const oldLayout = terminal.submittedFrame!.layout
    root.style.width = '320px'
    await eventually(
      () =>
        terminal.submittedFrame!.layout > oldLayout &&
        terminal.submittedFrame!.grid.columns < summary.grid.columns,
    )
    await terminal.setFont({ size: 18 })
    await eventually(() => terminal.submittedFrame!.font.settings.size === 18)
    const fitted = terminal.submittedFrame!
    expect(fitted.grid.cellWidth).toBe(fitted.font.cssCellWidth)
    expect(fitted.grid.cellHeight).toBe(fitted.font.cssCellHeight)
    await saveScreenshot(`packaged-worker-${mode}.png`, {
      element: terminal.element!,
      scale: 'css',
    })
    await terminal.reset()
    await eventually(() => terminal.visibleLines().every((line) => line.trim() === ''))
  })
})

it.each(['webgl', 'webgpu'] as const)(
  '%s settles authority while page animation frames are suspended',
  async (backend) => {
    const terminal = await create(backend)
    await terminal.open(container())
    const request = window.requestAnimationFrame
    window.requestAnimationFrame = () => 0
    try {
      await terminal.write('message-driven')
      expect((await terminal.readLines(0, 1))[0]?.text).toContain('message-driven')
      expect(await terminal.sendInput('x')).toEqual(new Uint8Array([120]))
      await terminal.setFont({ size: 20 })
      expect(terminal.appearance.font.size).toBe(20)
      const disposal = terminal.dispose()
      expect(terminal.lifecycle).toBe('disposed')
      expect(terminal.element).toBeUndefined()
      await disposal
    } finally {
      window.requestAnimationFrame = request
    }
  },
)

it.each(['webgl', 'webgpu'] as const)(
  '%s keeps the confirmed appearance across writes and leaves the caller’s bytes attached',
  async (backend) => {
    const terminal = await create(backend)
    await terminal.open(container())
    const appearance = terminal.appearance
    // Buffer-style subclasses return a view of the caller's storage from slice().
    class ViewSlice extends Uint8Array {
      override slice(start?: number, end?: number) {
        return this.subarray(start, end) as unknown as Uint8Array<ArrayBuffer>
      }
    }
    const padded = new TextEncoder().encode('....view bytes....')
    const view = new ViewSlice(padded.buffer, 4, 10)
    const sibling = new Uint8Array(padded.buffer, 0, 4)
    await terminal.write(view)
    await terminal.write(view)
    // Replies omit an unchanged appearance, so the host keeps the same frozen object.
    expect(terminal.appearance).toBe(appearance)
    expect(padded.buffer.byteLength).toBe(18)
    expect(view.byteLength).toBe(10)
    expect(new TextDecoder().decode(padded)).toBe('....view bytes....')
    expect(new TextDecoder().decode(sibling)).toBe('....')
    expect((await terminal.readLines(0, 1))[0]?.text.trimEnd()).toBe('view bytesview bytes')
    await terminal.write('\r\x1b[2Kview bytes')
    const background = { r: 1, g: 2, b: 3 }
    await terminal.setTheme({ ...terminal.appearance.theme, background })
    const themed = terminal.appearance
    expect(themed).not.toBe(appearance)
    expect(themed.theme.background).toEqual(background)
    await terminal.write(' more')
    expect(terminal.appearance).toBe(themed)
    await eventually(
      () =>
        terminal.visibleLines()[0]?.trimEnd() === 'view bytes more' &&
        terminal.submittedFrame?.theme.background.b === 3,
    )
    expect(Object.isFrozen(terminal.submittedFrame!.theme)).toBe(true)
    expect(terminal.submittedFrame!.font.settings.family).toBe(family)
  },
)

it.each(['webgl', 'webgpu'] as const)(
  '%s emits the confirmed frozen appearance on a fitted resize and mirrors both screens',
  async (backend) => {
    const terminal = await create(backend)
    const root = container()
    await terminal.open(root)
    const firstRow = () => terminal.visibleLines()[0]?.trimEnd()
    await terminal.write('primary row')
    await eventually(() => firstRow() === 'primary row')
    await terminal.write('\x1b[?1049h\x1b[Halternate row')
    await eventually(() => firstRow() === 'alternate row')
    await terminal.write('\x1b[?1049l')
    await eventually(() => firstRow() === 'primary row')
    const columns = terminal.appearance.grid.columns
    const seen: { same: boolean; frozen: boolean; columns: number }[] = []
    terminal.on('appearance', (appearance) =>
      seen.push({
        same: appearance === terminal.appearance,
        frozen:
          Object.isFrozen(appearance) &&
          Object.isFrozen(appearance.grid) &&
          Object.isFrozen(appearance.theme.palette),
        columns: appearance.grid.columns,
      }),
    )
    root.style.width = '320px'
    await eventually(() => seen.some((event) => event.columns < columns))
    expect(seen.every((event) => event.same && event.frozen)).toBe(true)
    const fitted = terminal.appearance.grid.columns
    expect(fitted).toBe(seen.at(-1)!.columns)
    await eventually(
      () => terminal.submittedFrame?.grid.columns === fitted && firstRow() === 'primary row',
    )
    expect(terminal.visibleLines()[0]).toHaveLength(fitted)
  },
)

it('processes transferred producer output before an explicit control fence and actor disposal', async () => {
  await requireWorkerWebGl()
  const terminal = await WorkerTerminal.create({
    assets,
    backend: 'webgl',
    workerUrl,
    fonts: [{ family, source: { url: fontUrl } }],
  })
  active.push(terminal)
  await terminal.open(container())
  const channel = new MessageChannel()
  const ready = new Promise<TerminalOutputReady>((resolve) => {
    channel.port1.onmessage = ({ data }: MessageEvent<TerminalOutputReady>) => {
      if (data.type === 'ready') resolve(data)
    }
    channel.port1.start()
  })
  await terminal.attachOutputPort(channel.port2)
  const identity = await ready
  const buffer = new TextEncoder().encode('direct producer')
  const message: TerminalOutputMessage = { ...identity, type: 'output', sequence: 1, data: buffer }
  const fence = terminal.fenceOutput(1)
  const layout = terminal.setFont({ size: 18 })
  const read = terminal.readLines(0, 1)
  channel.port1.postMessage(message, [buffer.buffer])
  expect(buffer.byteLength).toBe(0)
  await fence
  await layout
  expect((await read)[0]?.text).toContain('direct producer')
  expect(terminal.appearance.font.size).toBe(18)
  const secondFence = terminal.fenceOutput(2)
  const rejection = expect(secondFence).rejects.toMatchObject({ code: 'disposed' })
  const disposal = terminal.dispose()
  await rejection
  const tail = new TextEncoder().encode(' disposal fence')
  channel.port1.postMessage({ ...identity, type: 'output', sequence: 2, data: tail }, [tail.buffer])
  await disposal
  channel.port1.close()
})

it('rejects pending authority at host disposal and awaits worker cleanup', async () => {
  await requireWorkerWebGl()
  const terminal = await WorkerTerminal.create({
    assets,
    backend: 'webgl',
    workerUrl,
    fonts: [{ family, source: { url: fontUrl } }],
  })
  active.push(terminal)
  await terminal.open(container())
  const pending = terminal.write('pending')
  const rejection = expect(pending).rejects.toMatchObject({ code: 'disposed' })
  const disposal = terminal.dispose()
  expect(terminal.lifecycle).toBe('disposed')
  await rejection
  await disposal
})

it('fails missing explicit fonts with a structured startup error', async () => {
  await expect(
    WorkerTerminal.create({ assets, backend: 'webgl', workerUrl, fonts: [] }),
  ).rejects.toBeInstanceOf(TerminalWorkerError)
})

it('fails an explicit unavailable worker backend without falling back to the page', async () => {
  const terminal = await WorkerTerminal.create({
    assets,
    backend: 'webgpu',
    fonts: [{ family, source: { url: fontUrl } }],
    workerUrl: new URL('./tests/capability.worker.ts', import.meta.url),
  })
  active.push(terminal)
  await expect(terminal.open(container())).rejects.toMatchObject({
    code: 'capability',
    operation: 'renderer.webgpu',
  })
  expect(terminal.lifecycle).toBe('disposed')
})

it.each(['generation', 'control'] as const)(
  'rejects a stale %s envelope in the real packaged actor',
  async (field) => {
    const worker = new Worker(workerUrl, { type: 'module' })
    const channel = new MessageChannel()
    const next = () =>
      new Promise<import('./protocol.js').WorkerMessage>((resolve, reject) => {
        const timeout = setTimeout(
          () => reject(new DOMException('Actor reply timed out', 'TimeoutError')),
          browserHangCaps.wait,
        )
        channel.port1.onmessage = ({ data }) => {
          clearTimeout(timeout)
          resolve(data)
        }
        channel.port1.onmessageerror = () => {
          clearTimeout(timeout)
          reject(new DOMException('Actor reply cannot be decoded', 'DataCloneError'))
        }
      })
    try {
      const startup = next()
      channel.port1.start()
      worker.postMessage(
        {
          type: 'initialize',
          terminal: 'protocol-test',
          generation: 1,
          port: channel.port2,
          assets,
          backend: 'webgl',
          faces: [{ family, source: { url: fontUrl } }],
          appearance: { font: { family } },
        },
        [channel.port2],
      )
      expect((await startup).type).toBe('reply')
      const fatal = next()
      channel.port1.postMessage({
        type: 'request',
        terminal: 'protocol-test',
        generation: field === 'generation' ? 0 : 1,
        id: 1,
        control: field === 'control' ? 2 : 1,
        output: 0,
        command: 'readLines',
        args: [0, 1],
      })
      expect(await fatal).toMatchObject({
        type: 'fatal',
        failure: { code: 'protocol', operation: 'request' },
      })
    } finally {
      worker.terminate()
      channel.port1.close()
      channel.port2.close()
    }
  },
)

it.each(['webgl', 'webgpu'] as const)(
  '%s cancels opening authority explicitly',
  async (backend) => {
    const terminal = await create(backend)
    const root = container()
    const opening = terminal.open(root)
    expect(terminal.lifecycle).toBe('opening')
    const cancelled = expect(opening).rejects.toMatchObject({ name: 'AbortError' })
    const disposal = terminal.dispose()
    await cancelled
    await disposal
    expect(terminal.lifecycle).toBe('disposed')
    expect(terminal.element).toBeUndefined()
    expect(root.children).toHaveLength(0)
    expect(() => terminal.geometry()).toThrow('disposed')
  },
)

type HeldRequest = { port: MessagePort; args: Parameters<MessagePort['postMessage']> }

/**
 * Holds every request a terminal sends from its `open` onward, as a worker blocked creating that
 * renderer would. Requests from other terminals still go through.
 */
function holdOpenRequests() {
  const post = MessagePort.prototype.postMessage
  const held: HeldRequest[] = []
  const send = vi.spyOn(MessagePort.prototype, 'postMessage').mockImplementation(function (
    this: MessagePort,
    ...args
  ) {
    const message = args[0] as { type?: string; command?: string } | undefined
    const request = message?.type === 'request'
    if (request && (message.command === 'open' || held[0]?.port === this))
      held.push({ port: this, args })
    else post.apply(this, args)
  })
  return {
    held,
    release() {
      send.mockRestore()
      for (const { port, args } of held) post.apply(port, args)
    },
    restore: () => send.mockRestore(),
  }
}

/** The page's worker reply guards, ignoring the short timers the page and test also use. */
function watchHangGuards() {
  const timeout = vi.spyOn(globalThis, 'setTimeout')
  return {
    guards: () =>
      timeout.mock.calls
        .map(([, delay]) => delay ?? 0)
        .filter((delay) => delay >= workerOperationTimeout),
    clear: () => timeout.mockClear(),
    restore: () => timeout.mockRestore(),
  }
}

it('gives open and the requests queued behind it the open hang guard', async () => {
  const terminal = await create('webgl')
  const requests = holdOpenRequests()
  const timers = watchHangGuards()
  try {
    const opening = terminal.open(container()).then(
      () => undefined,
      (cause: unknown) => cause,
    )
    await eventually(() => requests.held.length === 1)
    expect(timers.guards()).toEqual([workerOpenTimeout])
    timers.clear()
    const disposal = terminal.dispose()
    await eventually(() => requests.held.length === 2)
    expect(timers.guards()).toEqual([workerOpenTimeout])
    requests.release()
    await disposal
    await opening
    expect(terminal.lifecycle).toBe('disposed')
  } finally {
    requests.restore()
    timers.restore()
  }
})

it('completes a dispose queued behind an open that fails', async () => {
  const terminal = await create('webgl')
  const requests = holdOpenRequests()
  try {
    const opening = terminal.open(container()).then(
      () => undefined,
      (cause: unknown) => cause,
    )
    await eventually(() => requests.held.length === 1)
    const disposal = terminal.dispose()
    await eventually(() => requests.held.length === 2)
    // A canvas the worker can't draw on fails its open, which then cleans up and stops this
    // terminal without answering the dispose behind it.
    const [request] = requests.held[0]!.args as [{ args: unknown[] }]
    requests.held[0]!.args = [
      { ...request, args: [{}].concat(request.args.slice(1)) },
      [request.args[2]],
    ] as unknown as HeldRequest['args']
    requests.release()
    await disposal
    expect(await opening).toMatchObject({ name: 'AbortError' })
    expect(terminal.lifecycle).toBe('disposed')
  } finally {
    requests.restore()
  }
})

/** A worker whose `open` fails and whose cleanup after it throws a native `GhosttyError`. */
async function cleanupFailureTerminal() {
  await requireWorkerWebGl()
  const terminal = await WorkerTerminal.create({
    assets,
    appearance: { font: { family, size: 16 }, cursor: { blink: false } },
    backend: 'webgl',
    fonts: [{ family, source: { url: fontUrl } }],
    workerUrl: new URL('./tests/cleanup-failure.worker.ts', import.meta.url),
  })
  active.push(terminal)
  return terminal
}
const cleanupFailure = {
  code: 'execution',
  operation: 'cleanup',
  internal: { causeType: 'GhosttyError', causeOperation: 'cleanup.probe', causeResult: -3 },
}

it('reports a failed cleanup after a failed open with its native diagnostics', async () => {
  const terminal = await cleanupFailureTerminal()
  const opening = terminal.open(container()).then(
    () => undefined,
    (cause: unknown) => cause,
  )
  expect(await opening).toMatchObject(cleanupFailure)
})

it('rejects a dispose queued behind an open whose cleanup fails', async () => {
  const terminal = await cleanupFailureTerminal()
  const requests = holdOpenRequests()
  try {
    const opening = terminal.open(container()).then(
      () => undefined,
      (cause: unknown) => cause,
    )
    await eventually(() => requests.held.length === 1)
    const disposal = terminal.dispose()!.then(
      () => undefined,
      (cause: unknown) => cause,
    )
    await eventually(() => requests.held.length === 2)
    requests.release()
    expect(await disposal).toMatchObject(cleanupFailure)
    // Its disposal already settled, with that failure.
    active.splice(active.indexOf(terminal), 1)
    expect(await opening).toMatchObject({ name: 'AbortError' })
  } finally {
    requests.restore()
  }
})

it('gives siblings the operation guard when an open fails, even inside its error listeners', async () => {
  await requireWorkerWebGl()
  const pool = new TerminalWorkerPool({ workers: 1 })
  const pooled = async () => {
    const execution = await WorkerTerminalExecution.create({
      assets,
      appearance: { font: { family, size: 16 }, cursor: { blink: false } },
      backend: 'webgl',
      faces: [{ family, source: { url: fontUrl } }],
      pool,
    })
    const terminal = SessionTerminal.fromWorker(execution, {})
    active.push(terminal)
    return { execution, terminal }
  }
  const first = await pooled()
  await first.terminal.open(container())
  const second = await pooled()
  const requests = holdOpenRequests()
  const timers = vi.spyOn(globalThis, 'setTimeout')
  try {
    const opening = second.terminal.open(container()).then(
      () => undefined,
      (cause: unknown) => cause,
    )
    await eventually(() => requests.held.length === 1)
    const guard = timers.mock.calls.find(([, delay]) => delay === workerOpenTimeout)
    if (!guard) throw new Error('The open hang guard was not armed')
    let sibling: Promise<unknown> | undefined
    let siblingGuards: unknown[] = []
    second.execution.on('error', () => {
      timers.mockClear()
      sibling = first.execution.frameSnapshot()
      siblingGuards = timers.mock.calls
        .map(([, delay]) => delay ?? 0)
        .filter((delay) => delay >= workerOperationTimeout)
    })
    // The open's guard fires as if the worker stayed blocked past it.
    ;(guard[0] as () => void)()
    expect(siblingGuards).toEqual([workerOperationTimeout])
    await sibling
    expect(await opening).toMatchObject({ code: 'timeout', operation: 'open' })
  } finally {
    requests.restore()
    timers.mockRestore()
  }
})

it('gives every terminal on a worker the open hang guard while one of them opens', async () => {
  await requireWorkerWebGl()
  const pool = new TerminalWorkerPool({ workers: 1 })
  const pooled = async () => {
    const terminal = await WorkerTerminal.create({
      appearance: { font: { family, size: 16 }, cursor: { blink: false } },
      backend: 'webgl',
      fonts: [{ family, source: { url: fontUrl } }],
      pool,
    })
    active.push(terminal)
    return terminal
  }
  const first = await pooled()
  await first.open(container())
  const second = await pooled()
  const requests = holdOpenRequests()
  const timers = watchHangGuards()
  try {
    const opening = second.open(container())
    await eventually(() => requests.held.length === 1)
    timers.clear()
    const blocked = first.setFont({ size: 18 })
    await eventually(() => timers.guards().length > 0)
    expect(new Set(timers.guards())).toEqual(new Set([workerOpenTimeout]))
    requests.release()
    await opening
    await blocked
    timers.clear()
    await first.setFont({ size: 16 })
    expect(new Set(timers.guards())).toEqual(new Set([workerOperationTimeout]))
  } finally {
    requests.restore()
    timers.restore()
  }
})

it('invalidates the host after a producer sequence error', async () => {
  const terminal = await create('webgl')
  await terminal.open(container())
  const errors: unknown[] = []
  terminal.on('error', (error) => errors.push(error.cause))
  const channel = new MessageChannel()
  try {
    const ready = new Promise<TerminalOutputReady>((resolve) => {
      channel.port1.onmessage = ({ data }: MessageEvent<TerminalOutputReady>) => {
        if (data.type === 'ready') resolve(data)
      }
      channel.port1.start()
    })
    await terminal.attachOutputPort(channel.port2)
    const identity = await ready
    channel.port1.postMessage({
      ...identity,
      type: 'output',
      sequence: 2,
      data: new Uint8Array([120]),
    })
    await eventually(() => terminal.lifecycle === 'disposed')
    expect(errors).toContainEqual(
      expect.objectContaining({ code: 'protocol', operation: 'output' }),
    )
    await terminal.dispose()
  } finally {
    channel.port1.close()
  }
})

it('owns explicit font bytes and selects supported WebGL when auto has no WebGPU', async () => {
  const bytes = new Uint8Array(await (await fetch(fontUrl)).arrayBuffer())
  const byteFamily = 'WorkerByteFont'
  if (!navigator.gpu) await requireWorkerWebGl()
  const terminal = await WorkerTerminal.create({
    assets,
    fonts: [{ family: byteFamily, source: { bytes }, descriptors: { weight: '400' } }],
    workerUrl: new URL('./tests/capability.worker.ts', import.meta.url),
  })
  active.push(terminal)
  expect(bytes.byteLength).toBeGreaterThan(0)
  bytes.fill(0)
  await terminal.open(container())
  await terminal.write('owned font bytes')
  await eventually(() => terminal.visibleLines()[0]?.trimEnd() === 'owned font bytes')
  expect(terminal.diagnostics.rendererBackend).toBe('webgl2')
  expect(terminal.submittedFrame?.font.settings.family).toBe(byteFamily)
  expect(Array.from(document.fonts).some((face) => face.family === byteFamily)).toBe(false)
})

// Worker WebGL terminal in kitty keyboard mode 11 whose host input can be disabled mid-gesture.
async function kittyTerminalWithInputGate() {
  const input = { disabled: false }
  await requireWorkerWebGl()
  const terminal = await WorkerTerminal.create({
    backend: 'webgl',
    fonts: [{ family, source: { url: fontUrl } }],
    inputHooks: { inputDisabled: () => input.disabled },
  })
  active.push(terminal)
  await terminal.open(container())
  await terminal.write('\x1b[>11u')
  const output: string[] = []
  terminal.onData(({ bytes: data }) => output.push(new TextDecoder().decode(data)))
  return { terminal, input, output }
}

it('forwards release after a pending press when host input becomes disabled', async () => {
  const { terminal, input, output } = await kittyTerminalWithInputGate()
  terminal.textarea!.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'a', code: 'KeyA', bubbles: true, cancelable: true }),
  )
  input.disabled = true
  terminal.textarea!.dispatchEvent(
    new KeyboardEvent('keyup', { key: 'a', code: 'KeyA', bubbles: true, cancelable: true }),
  )
  await terminal.readLines(0, 1)
  expect(output).toEqual(['\x1b[97u', '\x1b[97;1:3u'])
})

describe.each(['main', 'webgl', 'webgpu'] as const)('%s review correction parity', (mode) => {
  it('delivers the initial fitted resize to pre-open subscribers after opening', async () => {
    const terminal = await create(mode)
    const initial = terminal.appearance.grid
    const events: { cols: number; rows: number; lifecycle: string }[] = []
    terminal.onResize((grid) => events.push({ ...grid, lifecycle: terminal.lifecycle }))
    await terminal.open(container())
    await eventually(
      () =>
        Boolean(terminal.submittedFrame) && terminal.appearance.grid.columns !== initial.columns,
    )
    const grid = terminal.appearance.grid
    expect(events[0]).toEqual({ cols: grid.columns, rows: grid.rows, lifecycle: 'open' })
    expect(events).toHaveLength(1)
  })

  it('retains the pre-open inactive cursor choice in the real submitted renderer', async () => {
    const terminal = await create(mode)
    await terminal.setCursorInactiveStyle('none')
    await terminal.open(container())
    await terminal.setTheme({
      ...terminal.appearance.theme,
      background: { r: 0, g: 0, b: 0 },
      foreground: { r: 255, g: 255, b: 255 },
      cursor: { r: 255, g: 0, b: 0 },
    })
    await eventually(() => terminal.submittedFrame?.theme.cursor.r === 255)
    expect(terminal.submittedFrame?.cursor.visible).toBe(true)
    expect(terminal.submittedFrame?.paintedCursor?.visible).toBe(false)
    expect(await terminal.setCursorInactiveStyle('block')).toBe(true)
    await eventually(() => terminal.submittedFrame?.paintedCursor?.visible === true)
    await saveScreenshot(`review-cursor-${mode}.png`, {
      element: terminal.element!,
      scale: 'css',
    })
  })

  it('reports only changes to retained inactive cursor settings before and after open', async () => {
    const terminal = await create(mode)
    expect(await terminal.setCursorInactiveStyle(undefined)).toBe(false)
    expect(await terminal.setCursorInactiveStyle('none')).toBe(true)
    expect(await terminal.setCursorInactiveStyle('none')).toBe(false)
    await terminal.open(container())
    expect(await terminal.setCursorInactiveStyle('none')).toBe(false)
    expect(await terminal.setCursorInactiveStyle('block')).toBe(true)
    expect(await terminal.setCursorInactiveStyle('block')).toBe(false)
    expect(await terminal.setCursorInactiveStyle(undefined)).toBe(true)
  })

  it.each(['display', 'width', 'height'] as const)(
    'retains native grid and content while %s is unmeasurable',
    async (dimension) => {
      const terminal = await create(mode)
      const root = container()
      await terminal.open(root)
      await terminal.write('preserved native content')
      await eventually(() => terminal.visibleLines()[0]?.trimEnd() === 'preserved native content')
      const grid = terminal.appearance.grid
      const resized: { cols: number; rows: number }[] = []
      terminal.onResize((value) => resized.push(value))
      const hidden = new Promise<void>((resolve) => {
        const observer = new ResizeObserver(() => {
          if (terminal.element!.clientWidth > 0 && terminal.element!.clientHeight > 0) return
          observer.disconnect()
          resolve()
        })
        observer.observe(terminal.element!)
      })
      if (dimension === 'display') root.style.display = 'none'
      if (dimension === 'width') root.style.width = '0px'
      if (dimension === 'height') root.style.height = '0px'
      await hidden
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      )
      await terminal.readLines(0, 1)
      expect(terminal.appearance.grid).toEqual(grid)
      expect(resized).toEqual([])
      await terminal.setFont({ size: 20 })
      expect(terminal.appearance.grid).toEqual(grid)
      expect(resized).toEqual([])
      expect((await terminal.readLines(0, 1))[0]?.text).toContain('preserved native content')
      root.style.display = ''
      root.style.width = '320px'
      root.style.height = '120px'
      await eventually(
        () =>
          terminal.appearance.grid.columns < grid.columns &&
          terminal.appearance.grid.rows < grid.rows,
      )
      await eventually(() => terminal.visibleLines()[0]?.trimEnd() === 'preserved native content')
      expect(resized).toEqual([
        { cols: terminal.appearance.grid.columns, rows: terminal.appearance.grid.rows },
      ])
    },
  )

  it('opens an initially hidden host without resizing native state and fits on reveal', async () => {
    const terminal = await create(mode)
    const root = container()
    root.style.display = 'none'
    const grid = terminal.appearance.grid
    const resized: { cols: number; rows: number }[] = []
    terminal.onResize((value) => resized.push(value))
    await terminal.open(root)
    await terminal.readLines(0, 1)
    expect(terminal.appearance.grid.columns).toBe(grid.columns)
    expect(terminal.appearance.grid.rows).toBe(grid.rows)
    expect(resized).toEqual([])
    root.style.display = ''
    await eventually(() => terminal.appearance.grid.columns < grid.columns)
    await eventually(() => Boolean(terminal.submittedFrame))
    expect(resized).toEqual([
      { cols: terminal.appearance.grid.columns, rows: terminal.appearance.grid.rows },
    ])
  })
})

it.each(['pending', 'current', 'older'] as const)(
  'review correction preserves release ownership with %s key ACKs',
  async (ack) => {
    const { terminal, input, output } = await kittyTerminalWithInputGate()
    const send = (type: 'keydown' | 'keyup') =>
      terminal.textarea!.dispatchEvent(
        new KeyboardEvent(type, { key: 'a', code: 'KeyA', bubbles: true, cancelable: true }),
      )
    if (ack !== 'older') {
      send('keydown')
      if (ack === 'current') await terminal.readLines(0, 1)
      input.disabled = true
      send('keyup')
      await terminal.readLines(0, 1)
      expect(output).toEqual(['\x1b[97u', '\x1b[97;1:3u'])
      return
    }
    const channel = new MessageChannel()
    try {
      const ready = new Promise<TerminalOutputReady>((resolve) => {
        channel.port1.onmessage = ({ data }) => {
          if (data.type === 'ready') resolve(data)
        }
        channel.port1.start()
      })
      await terminal.attachOutputPort(channel.port2)
      const identity = await ready
      const firstFence = terminal.fenceOutput(1)
      send('keydown')
      send('keyup')
      const olderAck = terminal.readLines(0, 1)
      const secondFence = terminal.fenceOutput(2)
      send('keydown')
      channel.port1.postMessage({
        ...identity,
        type: 'output',
        sequence: 1,
        data: new Uint8Array(),
      })
      await firstFence
      await olderAck
      input.disabled = true
      send('keyup')
      channel.port1.postMessage({
        ...identity,
        type: 'output',
        sequence: 2,
        data: new Uint8Array(),
      })
      await secondFence
      await terminal.readLines(0, 1)
      expect(output).toEqual(['\x1b[97u', '\x1b[97;1:3u', '\x1b[97u', '\x1b[97;1:3u'])
    } finally {
      channel.port1.close()
    }
  },
)

it.each(['older-empty', 'current-empty', 'released', 'reset', 'dispose'] as const)(
  'review correction ignores obsolete asynchronous press ACK ownership: %s',
  async (lifecycle) => {
    let disabled = false
    const actions: string[] = []
    const errors: unknown[] = []
    const pending: ((bytes: Uint8Array) => void)[] = []
    const textarea = document.createElement('textarea')
    container().append(textarea)
    const controller = createDomInputController({
      textarea,
      platform: 'linux',
      signal: new AbortController().signal,
      hooks: { inputDisabled: () => disabled },
      onError: (cause) => errors.push(cause),
      encoding: {
        key: (input) => {
          actions.push(input.action)
          return new Promise((resolve) => pending.push(resolve))
        },
        paste: async () => new Uint8Array(),
        sendInput: async () => new Uint8Array(),
      },
    })
    const send = (type: 'keydown' | 'keyup') =>
      textarea.dispatchEvent(
        new KeyboardEvent(type, { key: 'a', code: 'KeyA', bubbles: true, cancelable: true }),
      )
    try {
      send('keydown')
      if (lifecycle === 'older-empty') {
        send('keyup')
        send('keydown')
      }
      if (lifecycle === 'released') send('keyup')
      if (lifecycle === 'reset') controller.resetTransientState()
      if (lifecycle === 'dispose') controller.dispose()
      const empty = lifecycle === 'older-empty' || lifecycle === 'current-empty'
      pending[0]!(empty ? new Uint8Array() : new Uint8Array([97]))
      await Promise.resolve()
      disabled = true
      send('keyup')
      let expected = ['press']
      if (lifecycle === 'older-empty') expected = ['press', 'release', 'press', 'release']
      if (lifecycle === 'released') expected = ['press', 'release']
      expect(actions).toEqual(expected)
      expect(errors).toEqual([])
    } finally {
      controller.dispose()
    }
  },
)

describe.each(['main', 'webgl', 'webgpu'] as const)('%s actual-owner integration', (mode) => {
  it('measures readonly text with atomic live geometry through the packaged entry', async () => {
    const terminal = await create(mode)
    await terminal.open(container())
    await terminal.write('\x1b[?2027h')
    const initial = terminal.geometry()
    expect(initial instanceof Promise).toBe(mode !== 'main')
    expect((await initial).cursor).toMatchObject({ x: 0, y: 0 })
    const texts = Object.freeze(['abc', '中', '\u2764\ufe0f', 'e\u0301'])
    const measured = terminal.measureTexts(texts)
    expect(measured instanceof Promise).toBe(mode !== 'main')
    const batch = await measured
    expect(batch.texts.map((text) => text.cells)).toEqual([3, 2, 2, 1])
    expect(batch.geometry).toEqual(await terminal.geometry())
    expect(Object.isFrozen(batch)).toBe(true)
    expect(Object.isFrozen(batch.texts)).toBe(true)
    expect(Object.isFrozen(batch.geometry.cursor)).toBe(true)
    expect(await terminal.measure('中')).toBe(2)
    await terminal.write('\x1b[?2027l')
    const legacy = await terminal.measureTexts(texts)
    expect(legacy.geometry.graphemeClustering).toBe(false)
    expect(legacy.texts[2]?.cells).toBe(1)
    await terminal.write('\x1b[?2027h')
    expect(await terminal.measure('\u2764\ufe0f')).toBe(2)
    expect(Array.isArray(terminal.visibleLines())).toBe(true)
  })

  it('captures atomic prompt geometry before public observer reentry', async () => {
    const terminal = await create(mode)
    await terminal.open(container())
    const order: string[] = []
    let reentry: ReturnType<TerminalApi['write']> | undefined
    let observed: ReturnType<TerminalApi['geometry']> | undefined
    terminal.on('title', () => {
      order.push('observer')
      observed = terminal.geometry()
      reentry = terminal.write('later')
    })
    const bytes = new TextEncoder().encode('\x1b[32m中> \x1b[0m\x1b]0;prompt\x07')
    const operation = terminal.writeAndReadGeometry(bytes)
    expect(operation instanceof Promise).toBe(mode !== 'main')
    bytes.fill(0)
    const origin = await operation
    order.push('return')
    expect(order).toEqual(['observer', 'return'])
    expect(bytes.buffer.byteLength).toBeGreaterThan(0)
    expect(origin.cursor).toMatchObject({ x: 4, y: 0, pendingWrap: false })
    expect((await observed)?.cursor.x).toBe(4)
    await reentry
    const later = await terminal.geometry()
    expect(later.cursor.x).toBe(9)
    expect(origin.revision).toBeLessThan(later.revision)
    expect(Object.isFrozen(origin)).toBe(true)
    expect(Object.isFrozen(origin.cursor)).toBe(true)
  })
})

describe.each(['main', 'webgl', 'webgpu'] as const)('%s review atomic host', (mode) => {
  it.each(['created', 'opening'] as const)('rejects atomic output while %s', async (lifecycle) => {
    const terminal = await create(mode)
    const initial = await terminal.geometry()
    const opening = lifecycle === 'opening' ? terminal.open(container()) : undefined
    expect(terminal.lifecycle).toBe(lifecycle)
    expect(() => terminal.write('ordinary')).toThrow(`lifecycle is ${lifecycle}`)
    let failure: unknown
    try {
      await terminal.writeAndReadGeometry('x')
    } catch (cause) {
      failure = cause
    }
    await opening
    expect(failure).toBeInstanceOf(Error)
    expect((failure as Error).message).toContain(`lifecycle is ${lifecycle}`)
    const after = await terminal.geometry()
    expect(after.cursor).toMatchObject({ x: 0, y: 0 })
    if (lifecycle === 'created') expect(after).toEqual(initial)
  })

  it('announces atomic output through the enabled accessibility live region', async () => {
    const terminal = await create(mode, true)
    const root = container()
    await terminal.open(root)
    const mirror = root.querySelector('[role="list"][aria-label="Terminal screen"]')!
    const live = root.querySelector('[aria-live="polite"]')!
    expect(mirror).toBeInstanceOf(HTMLElement)
    expect(live).toBeInstanceOf(HTMLElement)
    await eventually(() => mirror.children.length > 0)
    // Establish the opening resize boundary before testing independent output intervals.
    const initial = await terminal.geometry()
    await eventually(() => (terminal.submittedFrame?.nativeRevision ?? -1) >= initial.revision)
    terminal.textarea!.focus()
    expect(live.textContent).toBe('')
    await terminal.write('ordinary ')
    await eventually(() => live.textContent === 'ordinary')
    expect(live.children).toHaveLength(1)
    const operation = terminal.writeAndReadGeometry('atomic prompt')
    expect(operation instanceof Promise).toBe(mode !== 'main')
    expect((await operation).cursor).toMatchObject({ x: 22, y: 0 })
    await eventually(() => mirror.textContent?.includes('ordinary atomic prompt'))
    expect(live.children).toHaveLength(2)
    expect(live.children[1]?.textContent).toBe(' atomic prompt')
    await saveScreenshot(`review-atomic-host-${mode}.png`, {
      element: terminal.element!,
      scale: 'css',
    })
  })

  it('honors disposal reentry before atomic completion and tears down host output', async () => {
    const terminal = await create(mode)
    const root = container()
    await terminal.open(root)
    const errors: unknown[] = []
    const events: string[] = []
    let disposal: ReturnType<TerminalApi['dispose']> | undefined
    terminal.on('error', (error) => errors.push(error))
    terminal.on('title', (title) => {
      events.push(title)
      disposal = terminal.dispose()
    })
    const operation = terminal.writeAndReadGeometry('中> \x1b]0;disposed-prompt\x07')
    expect(operation instanceof Promise).toBe(mode !== 'main')
    if (mode === 'main') {
      expect((await operation).cursor).toMatchObject({ x: 4, y: 0 })
    } else {
      await expect(operation).rejects.toMatchObject({ code: 'disposed' })
    }
    await disposal
    expect(events).toEqual(['disposed-prompt'])
    expect(errors).toEqual([])
    expect(terminal.lifecycle).toBe('disposed')
    expect(terminal.element).toBeUndefined()
    expect(root.children).toHaveLength(0)
    expect(() => terminal.geometry()).toThrow('disposed')
    expect(() => terminal.writeAndReadGeometry('late')).toThrow('disposed')
  })
})

it('preserves default worker browser paste keys and native clipboard encoding', async () => {
  const terminal = await create('webgl')
  await terminal.open(container())
  await terminal.write('\x1b[?2004h')
  const output: string[] = []
  terminal.onData(({ bytes }) => output.push(new TextDecoder().decode(bytes)))
  const textarea = terminal.textarea!
  const modifier = /^(Mac|iPhone|iPad|iPod)/iu.test(navigator.platform)
    ? { metaKey: true }
    : { ctrlKey: true }
  const send = (type: 'keydown' | 'keyup', repeat = false) => {
    const event = new KeyboardEvent(type, {
      code: 'KeyV',
      key: 'v',
      repeat,
      ...modifier,
      bubbles: true,
      cancelable: true,
    })
    textarea.dispatchEvent(event)
    return event
  }
  expect(send('keydown').defaultPrevented).toBe(false)
  expect(send('keydown', true).defaultPrevented).toBe(true)
  expect(send('keyup').defaultPrevented).toBe(false)
  await terminal.readLines(0, 1)
  expect(output).toEqual([])
  const clipboardData = new DataTransfer()
  clipboardData.setData('text/plain', 'worker clip')
  const event = new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', { value: clipboardData })
  expect(event.clipboardData?.getData('text/plain')).toBe('worker clip')
  textarea.dispatchEvent(event)
  expect(event.defaultPrevented).toBe(true)
  await eventually(() => output.length === 1)
  expect(output).toEqual(['\x1b[200~worker clip\x1b[201~'])
})

it('rejects JavaScript worker hotkeys attachment before starting an asynchronous lease', async () => {
  const terminal = await create('webgl', false, undefined, false)
  let failure: unknown
  try {
    Reflect.apply(attachTerminalHotkeys, undefined, [terminal])
  } catch (cause) {
    failure = cause
  }
  expect(failure).toMatchObject({ code: 'capability', operation: 'inputModes' })
  let callbacks = 0
  const connection = terminal.connectInput(() => {
    callbacks++
    return 'pass'
  })
  expect(connection instanceof Promise).toBe(true)
  await expect(connection).rejects.toMatchObject({ code: 'capability', operation: 'connectInput' })
  expect(callbacks).toBe(0)
  let setup = 0
  const general = terminal.use({
    name: 'worker general API observation control',
    setup: () => {
      setup++
      return {}
    },
  })
  expect(general instanceof Promise).toBe(true)
  const handle = await general
  expect(setup).toBe(1)
  handle.dispose()
})

it('keeps finite input ownership and immediate native mode access on the synchronous host', async () => {
  const terminal = await create('webgl')
  let setup = 0
  const registration = terminal.connectInput(() => {
    setup++
    return 'pass'
  })
  expect(registration instanceof Promise).toBe(true)
  await expect(registration).rejects.toMatchObject({
    code: 'capability',
    operation: 'connectInput',
  })
  expect(setup).toBe(0)
  try {
    void terminal.inputModes
    expect.fail('Worker modes require native authority')
  } catch (cause) {
    expect(cause).toMatchObject({ code: 'capability', operation: 'inputModes' })
  }
  await terminal.open(container())
  await terminal.write('worker authority retained')
  expect((await terminal.readLines(0, 1))[0]?.text).toContain('worker authority retained')
  await terminal.dispose()
  const disposed = terminal.connectInput(() => {
    setup++
    return 'pass'
  })
  expect(disposed instanceof Promise).toBe(true)
  await expect(disposed).rejects.toThrow('disposed')
  expect(setup).toBe(0)
})

it('rejects an unsupported Canvas worker backend with a structured capability failure', async () => {
  // JavaScript callers can supply a backend outside the declaration union.
  await expect(
    WorkerTerminal.create({
      assets,
      backend: 'canvas' as 'webgl',
      workerUrl,
      fonts: [{ family, source: { url: fontUrl } }],
    }),
  ).rejects.toMatchObject({ code: 'capability', operation: 'backend' })
})

describe.each(['webgl', 'webgpu'] as const)('%s ordered output accessibility', (backend) => {
  it.each(
    (['write', 'writeln', 'writeAndReadGeometry'] as const).flatMap((operation) => [
      { operation, following: false, label: 'single output' },
      { operation, following: true, label: 'queued outputs' },
    ]),
  )(
    '$operation retains displayed output across a pre-output refresh submission for $label',
    async ({ operation, following }) => {
      if (backend === 'webgpu') requireWebGpu()
      if (backend === 'webgl') await requireWorkerWebGl()
      const terminal = await WorkerTerminal.create({
        accessibility: {},
        appearance: { font: { family, size: 16 }, cursor: { blink: false } },
        backend,
        fonts: [{ family, source: { url: fontUrl } }],
        workerUrl: new URL('./tests/output-frame-order.worker.ts', import.meta.url),
      })
      active.push(terminal)
      const root = container()
      await terminal.open(root)
      const mirror = root.querySelector('[role="list"][aria-label="Terminal screen"]')!
      const live = root.querySelector('[aria-live="polite"]')!
      await eventually(() => mirror.children.length > 0)
      const before = terminal.submittedFrame!
      const frames: { frame: number; revision: number; text: string; live: string }[] = []
      terminal.onFrame(() => {
        const summary = terminal.submittedFrame!
        frames.push({
          frame: summary.frame,
          revision: summary.nativeRevision,
          text: mirror.textContent ?? '',
          live: live.textContent ?? '',
        })
      })
      const refresh = terminal.refresh(0, before.grid.rows - 1)
      const write = terminal[operation]('ordered output')
      const next = following ? terminal.write(' tail') : undefined
      await Promise.all([refresh, write, next])
      const native = await terminal.readLines(0, 1)
      const geometry = await terminal.geometry()
      const expected = following ? 'ordered output tail' : 'ordered output'
      await eventually(() => mirror.textContent === expected)
      expect(native[0]?.text).toContain('ordered output')
      expect(geometry.revision).toBeGreaterThan(before.nativeRevision)
      expect(frames).toContainEqual({
        frame: expect.any(Number),
        revision: before.nativeRevision,
        text: '',
        live: '',
      })
      const combined = operation === 'writeln' && following ? 'ordered output\n tail' : expected
      const announcements = following
        ? [[combined], ['ordered output', ' tail']]
        : [['ordered output']]
      expect(announcements, JSON.stringify({ native, geometry, frames })).toContainEqual(
        Array.from(live.children, (entry) => entry.textContent),
      )
    },
  )
})

describe.each(['webgl', 'webgpu'] as const)('%s producer output accessibility', (backend) => {
  it.each(['mixed', 'fenced', 'unfenced'] as const)(
    'announces %s producer output once across coalesced displayed advances',
    async (ordering) => {
      if (backend === 'webgpu') requireWebGpu()
      if (backend === 'webgl') await requireWorkerWebGl()
      const terminal = await WorkerTerminal.create({
        accessibility: {},
        appearance: { font: { family, size: 16 }, cursor: { blink: false } },
        backend,
        fonts: [{ family, source: { url: fontUrl } }],
        workerUrl:
          ordering === 'unfenced'
            ? workerUrl
            : new URL('./tests/output-frame-order.worker.ts', import.meta.url),
      })
      active.push(terminal)
      const root = container()
      await terminal.open(root)
      const mirror = root.querySelector('[role="list"][aria-label="Terminal screen"]')!
      const live = root.querySelector('[aria-live="polite"]')!
      await eventually(() => mirror.children.length > 0)
      const frames: { frame: number; text: string; live: string }[] = []
      terminal.onFrame(() => {
        frames.push({
          frame: terminal.submittedFrame!.frame,
          text: mirror.textContent ?? '',
          live: live.textContent ?? '',
        })
      })
      const channel = new MessageChannel()
      let acknowledge: () => void = () => {}
      const acknowledged = new Promise<void>((resolve) => {
        acknowledge = resolve
      })
      const ready = new Promise<TerminalOutputReady>((resolve) => {
        channel.port1.onmessage = ({
          data,
        }: MessageEvent<TerminalOutputReady | TerminalOutputAck>) => {
          if (data.type === 'ready') resolve(data)
          if (data.type === 'output-ack' && data.sequence === 1) acknowledge()
        }
        channel.port1.start()
      })
      try {
        await terminal.attachOutputPort(channel.port2)
        const identity = await ready
        const bytes = new TextEncoder().encode('producer')
        const output: TerminalOutputMessage = {
          ...identity,
          type: 'output',
          sequence: 1,
          data: bytes,
        }
        channel.port1.postMessage(output, [bytes.buffer])
        await acknowledged
        if (ordering === 'mixed') await terminal.write(' tail')
        if (ordering === 'fenced') await terminal.fenceOutput(1)
        const expected = ordering === 'mixed' ? 'producer tail' : 'producer'
        await eventually(() => mirror.textContent === expected)
        const native = await terminal.readLines(0, 1)
        expect(native[0]?.text).toContain(expected)
        expect(live.textContent, JSON.stringify({ ordering, native, frames })).toBe(expected)
        const initialAnnouncements = Array.from(live.children, (entry) => entry.textContent)
        const announcements =
          ordering === 'mixed' ? [[expected], ['producer', ' tail']] : [['producer']]
        expect(announcements).toContainEqual(initialAnnouncements)
        expect(frames.map(({ frame }) => frame)).toContain(terminal.submittedFrame!.frame)
        const before = terminal.submittedFrame!.frame
        const refresh = terminal.refresh(0, terminal.submittedFrame!.grid.rows - 1)
        await Promise.all([refresh, terminal.fenceOutput(1)])
        await eventually(() => terminal.submittedFrame!.frame > before)
        expect(live.textContent, JSON.stringify(frames)).toBe(expected)
        expect(Array.from(live.children, (entry) => entry.textContent)).toEqual(
          initialAnnouncements,
        )
        const next = new TextEncoder().encode(' next')
        channel.port1.postMessage({ ...identity, type: 'output', sequence: 2, data: next }, [
          next.buffer,
        ])
        await eventually(() => mirror.textContent === `${expected} next`)
        expect(live.children).toHaveLength(initialAnnouncements.length + 1)
        expect(live.lastElementChild?.textContent).toBe(' next')
        if (ordering === 'mixed')
          await saveScreenshot(`review-producer-output-${backend}.png`, {
            element: terminal.element!,
            scale: 'css',
          })
      } finally {
        channel.port1.close()
      }
    },
  )
})

it('uses host-selected worker DPR and reapplies it when the subscription changes', async () => {
  vi.stubGlobal('devicePixelRatio', 2)
  let ratio = 1
  let notify = () => {}
  let subscribed = true
  try {
    await requireWorkerWebGl()
    const terminal = await WorkerTerminal.create({
      assets,
      appearance: { font: { family, size: 16 } },
      backend: 'webgl',
      fitEnvironment: {
        getPixelRatio: () => ratio,
        subscribePixelRatio: (callback) => {
          notify = callback
          return () => {
            subscribed = false
          }
        },
      },
      fonts: [{ family, source: { url: fontUrl } }],
    })
    active.push(terminal)
    await terminal.open(container())
    await eventually(() => terminal.submittedFrame?.font.pixelRatio === 1)
    ratio = 1.5
    notify()
    await eventually(() => terminal.submittedFrame?.font.pixelRatio === 1.5)
    await terminal.dispose()
    expect(subscribed).toBe(false)
  } finally {
    vi.unstubAllGlobals()
  }
})

it('disconnects the worker resize observer when the DPR subscription throws', async () => {
  const states: { observed: boolean; disconnected: boolean }[] = []
  class TrackedResizeObserver extends ResizeObserver {
    private readonly state = { observed: false, disconnected: false }
    constructor(callback: ResizeObserverCallback) {
      super(callback)
      states.push(this.state)
    }
    override observe(target: Element, options?: ResizeObserverOptions): void {
      this.state.observed = true
      super.observe(target, options)
    }
    override disconnect(): void {
      this.state.disconnected = true
      super.disconnect()
    }
  }
  vi.stubGlobal('ResizeObserver', TrackedResizeObserver)
  try {
    await requireWorkerWebGl()
    const terminal = await WorkerTerminal.create({
      assets,
      appearance: { font: { family, size: 16 } },
      backend: 'webgl',
      fitEnvironment: {
        subscribePixelRatio: () => {
          throw new Error('subscription failed')
        },
      },
      fonts: [{ family, source: { url: fontUrl } }],
    })
    active.push(terminal)
    await expect(terminal.open(container())).rejects.toThrow('subscription failed')
    expect(states.length).toBeGreaterThan(0)
    expect(states.filter((state) => state.observed && !state.disconnected)).toEqual([])
  } finally {
    vi.unstubAllGlobals()
  }
})

it.each([1, 2])('commits worker canvas CSS geometry at pixel ratio %s', async (ratio) => {
  vi.stubGlobal('devicePixelRatio', ratio)
  try {
    const terminal = await create('webgl')
    await terminal.open(container())
    await terminal.write('geometry')
    await eventually(() => Boolean(terminal.submittedFrame))
    const summary = terminal.submittedFrame!
    expect(summary.font.pixelRatio).toBe(ratio)
    const canvas = terminal.canvas!
    const rect = canvas.getBoundingClientRect()
    expect(rect.width).toBeCloseTo(
      summary.grid.columns * summary.font.cssCellWidth +
        summary.padding.left +
        summary.padding.right,
    )
    expect(rect.height).toBeCloseTo(
      summary.grid.rows * summary.font.cssCellHeight + summary.padding.top + summary.padding.bottom,
    )
  } finally {
    vi.unstubAllGlobals()
  }
})

function spyOnStyleSetter(style: CSSStyleDeclaration, property: 'width' | 'height') {
  const setter = vi.spyOn(style, property, 'set')
  // CSS named properties need their native CSSOM reads and writes preserved by the observer.
  Object.defineProperty(style, property, {
    configurable: true,
    get: () => style.getPropertyValue(property),
    set: setter.mockImplementation((value: string) => style.setProperty(property, value)),
  })
  return setter
}

it.each([1.5, 2.25])(
  'keeps repeated fractional geometry quiet and commits real layout changes at ratio %s',
  async (ratio) => {
    vi.stubGlobal('devicePixelRatio', ratio)
    let widthSetter: ReturnType<typeof vi.spyOn> | undefined
    let heightSetter: ReturnType<typeof vi.spyOn> | undefined
    try {
      const terminal = await create('webgl')
      const host = container()
      await terminal.open(host)
      await terminal.setFont({ size: 18 })
      await terminal.write('fractional geometry')
      await eventually(() => terminal.submittedFrame?.font.settings.size === 18)
      const canvas = terminal.canvas!
      const initial = terminal.submittedFrame!
      expect(
        canvas.style.width !== `${initial.grid.columns * initial.font.cssCellWidth}px` ||
          canvas.style.height !== `${initial.grid.rows * initial.font.cssCellHeight}px`,
      ).toBe(true)
      widthSetter = spyOnStyleSetter(canvas.style, 'width')
      heightSetter = spyOnStyleSetter(canvas.style, 'height')
      const before = terminal.submittedFrame!.frame
      await terminal.refresh(0, terminal.submittedFrame!.grid.rows - 1)
      await eventually(() => terminal.submittedFrame!.frame > before)
      expect(widthSetter).not.toHaveBeenCalled()
      expect(heightSetter).not.toHaveBeenCalled()
      await terminal.setFont({ size: 20 })
      await eventually(() => terminal.submittedFrame!.font.settings.size === 20)
      expect(widthSetter.mock.calls.length + heightSetter.mock.calls.length).toBeGreaterThan(0)
      widthSetter.mockClear()
      heightSetter.mockClear()
      const columns = terminal.submittedFrame!.grid.columns
      host.style.width = '400px'
      host.style.height = '220px'
      await eventually(() => {
        const frame = terminal.submittedFrame!
        const bounds = canvas.getBoundingClientRect()
        const width =
          frame.grid.columns * frame.font.cssCellWidth + frame.padding.left + frame.padding.right
        const height =
          frame.grid.rows * frame.font.cssCellHeight + frame.padding.top + frame.padding.bottom
        return (
          frame.grid.columns !== columns &&
          Math.abs(bounds.width - width) < 0.05 &&
          Math.abs(bounds.height - height) < 0.05
        )
      })
      expect(widthSetter.mock.calls.length + heightSetter.mock.calls.length).toBeGreaterThan(0)
      const summary = terminal.submittedFrame!
      const rect = canvas.getBoundingClientRect()
      expect(rect.width).toBeCloseTo(
        summary.grid.columns * summary.font.cssCellWidth +
          summary.padding.left +
          summary.padding.right,
        1,
      )
      expect(rect.height).toBeCloseTo(
        summary.grid.rows * summary.font.cssCellHeight +
          summary.padding.top +
          summary.padding.bottom,
        1,
      )
    } finally {
      widthSetter?.mockRestore()
      heightSetter?.mockRestore()
      vi.unstubAllGlobals()
    }
  },
)

it('derives procedural sprite metrics from an owned TrueType font', async () => {
  const url = new URL(
    '../render/shared/atlas/sprite-fixtures/JetBrainsMono-Regular.ttf',
    import.meta.url,
  ).href
  const bytes = new Uint8Array(await (await fetch(url)).arrayBuffer())
  await requireWorkerWebGl()
  const terminal = await WorkerTerminal.create({
    backend: 'webgl',
    assets,
    fonts: [{ family: 'WorkerPostFont', source: { bytes }, descriptors: { weight: '400' } }],
    appearance: { font: { size: 14 } },
  })
  active.push(terminal)
  await terminal.open(container())
  await terminal.write('║─┼')
  await eventually(() => terminal.visibleLines()[0]?.trimEnd() === '║─┼')
  expect(terminal.submittedFrame?.font.settings.metrics).toEqual({
    unitsPerEm: 1000,
    underlineThickness: 50,
  })
})

it.each(['main', 'webgpu', 'webgl'] as const)(
  '%s entry renders both text blink phases and stays idle after erasure',
  async (backend) => {
    onTestFinished(() => {
      vi.restoreAllMocks()
    })
    let reduced = false
    const motionQueries: MediaQueryList[] = []
    const matchMedia = window.matchMedia.bind(window)
    vi.spyOn(window, 'matchMedia').mockImplementation((query) => {
      const media = matchMedia(query)
      if (query !== '(prefers-reduced-motion: reduce)') return media
      Object.defineProperty(media, 'matches', { get: () => reduced })
      motionQueries.push(media)
      return media
    })
    const terminal = await create(backend, false, true)
    const host = container()
    await terminal.open(host)
    terminal.focus()
    let frames = 0
    terminal.onFrame(() => {
      frames += 1
    })
    await terminal.write('\x1b[?25l\x1b[5;41mBLINK\x1b[0m plain')
    await eventually(() => frames > 0)
    const canvas = terminal.canvas!
    const visible = await page.screenshot({ element: canvas, save: false, scale: 'css' })
    await eventually(
      async () =>
        (await page.screenshot({ element: canvas, save: false, scale: 'css' })) !== visible,
    )
    await eventually(
      async () =>
        (await page.screenshot({ element: canvas, save: false, scale: 'css' })) === visible,
    )
    reduced = true
    for (const media of motionQueries) media.dispatchEvent(new Event('change'))
    await new Promise((resolve) => setTimeout(resolve, 100))
    const paused = await page.screenshot({ element: canvas, save: false, scale: 'css' })
    await new Promise((resolve) => setTimeout(resolve, 700))
    expect(await page.screenshot({ element: canvas, save: false, scale: 'css' })).toBe(paused)
    reduced = false
    for (const media of motionQueries) media.dispatchEvent(new Event('change'))
    await eventually(
      async () =>
        (await page.screenshot({ element: canvas, save: false, scale: 'css' })) !== paused,
    )
    await terminal.write('\x1b[H\x1b[0m\x1b[2Jplain')
    await new Promise((resolve) => setTimeout(resolve, 100))
    const settled = frames
    await new Promise((resolve) => setTimeout(resolve, 1300))
    expect(frames).toBe(settled)
  },
)

it.each(['main', 'webgpu', 'webgl'] as const)(
  '%s entry renders SGR 5/6 steadily without opt-in',
  async (backend) => {
    const terminal = await create(backend)
    const host = container()
    await terminal.open(host)
    terminal.focus()
    let frames = 0
    terminal.onFrame(() => {
      frames += 1
    })
    await terminal.write('\x1b[?25l\x1b[5;41mFIVE\x1b[6mSIX\x1b[0m')
    await eventually(() => frames > 0)
    await new Promise((resolve) => setTimeout(resolve, 100))
    const before = await page.screenshot({ element: terminal.canvas!, save: false, scale: 'css' })
    const settled = frames
    await new Promise((resolve) => setTimeout(resolve, 1300))
    expect(await page.screenshot({ element: terminal.canvas!, save: false, scale: 'css' })).toBe(
      before,
    )
    expect(frames).toBe(settled)
  },
)

it.each([false, true])(
  'submits current first worker surface pixels after loss (pool %s)',
  async (pooled) => {
    requireWebGpu()
    const channel = new BroadcastChannel('packaged-worker-device-loss')
    const observations: DeviceObservation[] = []
    channel.onmessage = ({ data }: MessageEvent<DeviceObservation>) => observations.push(data)
    try {
      const terminal = await WorkerTerminal.create({
        backend: 'webgpu',
        pool: pooled ? new TerminalWorkerPool({ workers: 1 }) : undefined,
        workerUrl: new URL('./tests/device-loss.worker.ts', import.meta.url),
        fonts: [{ family, source: { url: fontUrl } }],
      })
      active.push(terminal)
      await terminal.open(container())
      await terminal.write('\x1b[?25lold')
      await eventually(() => terminal.visibleLines()[0]?.trimEnd() === 'old')
      await terminal.releaseSurface()
      channel.postMessage('destroy')
      await eventually(() =>
        observations.some((event) => event.type === 'acquired' && event.device === 1),
      )
      await terminal.write('\r\x1b[48;2;7;123;7m current')
      expect(terminal.visibleLines()[0]?.trimEnd()).toBe('old')
      expect(await terminal.prepareSurface()).toBe('ready')
      expect(terminal.visibleLines()[0]?.trimEnd()).toBe(' current')
      await eventually(() => observations.some((event) => event.type === 'pixels'))
      const first = observations.find((event) => event.type === 'pixels')!
      expect(first.device).toBe(1)
      expect(first.pixels.slice(0, 4)).toEqual([7, 123, 7, 255])
    } finally {
      channel.close()
    }
  },
)
