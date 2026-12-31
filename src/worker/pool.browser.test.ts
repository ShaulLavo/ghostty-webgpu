import { afterEach, describe, expect, it, vi } from 'vitest'
import { cdp, server } from 'vitest/browser'
import { requireWebGpu } from '../render/tests/webgpu-capability.js'
import { requireWorkerWebGl } from '../render/tests/worker-webgl-capability.js'
import { testFontUrl } from '../tests/fonts.js'
import { Terminal, TerminalWorkerPool } from '../../dist/worker/index.js'
import type { TerminalOutputReady } from './protocol.js'
import { fillShare } from '../render/tests/fill-share.js'
import { browserHangCaps } from '../tests/hang-caps.js'

const family = 'PooledWorkerTest'
const active: Terminal[] = []
const containers: HTMLElement[] = []

afterEach(async () => {
  for (const terminal of active.splice(0)) await terminal.dispose()
  for (const container of containers.splice(0)) container.remove()
  vi.restoreAllMocks()
})

async function eventually(condition: () => boolean | Promise<boolean>): Promise<void> {
  const deadline = Date.now() + browserHangCaps.wait
  while (!(await condition())) {
    if (Date.now() > deadline) expect.fail('condition did not hold')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

async function open(backend: 'webgl' | 'webgpu', pool: TerminalWorkerPool): Promise<Terminal> {
  const terminal = await Terminal.create({
    appearance: { cursor: { blink: false }, font: { family, size: 16 } },
    backend,
    pool,
    fonts: [{ family, source: { url: testFontUrl } }],
  })
  active.push(terminal)
  const root = document.createElement('div')
  root.style.cssText = 'width:480px;height:120px;position:relative'
  document.body.append(root)
  containers.push(root)
  await terminal.open(root)
  return terminal
}

function countWorkers() {
  const created: Worker[] = []
  const terminated = new Set<Worker>()
  const Original = globalThis.Worker
  vi.spyOn(globalThis, 'Worker').mockImplementation(function (
    url: string | URL,
    options?: WorkerOptions,
  ) {
    const worker = new Original(url, options)
    created.push(worker)
    const terminate = worker.terminate.bind(worker)
    worker.terminate = () => {
      terminated.add(worker)
      terminate()
    }
    return worker
  } as unknown as typeof Worker)
  return { created, terminated }
}

const shown = (terminal: Terminal, text: string) => () =>
  terminal.visibleLines().some((line) => line.includes(text))

describe.each(['webgl', 'webgpu'] as const)('%s pooled workers', (backend) => {
  async function require() {
    if (backend === 'webgpu') requireWebGpu()
    else await requireWorkerWebGl()
  }

  it('runs more terminals than workers, each with its own screen', async () => {
    await require()
    const workers = countWorkers()
    const pool = new TerminalWorkerPool({ workers: 2 })
    const terminals = [
      await open(backend, pool),
      await open(backend, pool),
      await open(backend, pool),
    ]
    expect(workers.created).toHaveLength(2)
    await Promise.all(terminals.map((terminal, index) => terminal.write(`pooled ${index}`)))
    for (const [index, terminal] of terminals.entries()) {
      await eventually(shown(terminal, `pooled ${index}`))
      expect(terminal.visibleLines().join('\n')).not.toContain(`pooled ${(index + 1) % 3}`)
      expect(terminal.diagnostics.rendererBackend).toBe(backend === 'webgl' ? 'webgl2' : 'webgpu')
    }
  })

  it('keeps siblings running when one terminal on a shared worker is disposed or fails', async () => {
    await require()
    const workers = countWorkers()
    const pool = new TerminalWorkerPool({ workers: 1 })
    const [first, second, third] = [
      await open(backend, pool),
      await open(backend, pool),
      await open(backend, pool),
    ]
    expect(workers.created).toHaveLength(1)
    await first!.dispose()
    expect(workers.terminated.size).toBe(0)

    // A producer sequence error fails only the terminal that received it.
    const channel = new MessageChannel()
    const ready = new Promise<TerminalOutputReady>((resolve) => {
      channel.port1.onmessage = ({ data }: MessageEvent<TerminalOutputReady>) => {
        if (data.type === 'ready') resolve(data)
      }
      channel.port1.start()
    })
    await second!.attachOutputPort(channel.port2)
    channel.port1.postMessage({
      ...(await ready),
      type: 'output',
      sequence: 2,
      data: new Uint8Array([1]),
    })
    await eventually(() => second!.lifecycle === 'disposed')
    channel.port1.close()
    expect(workers.terminated.size).toBe(0)

    await third!.write('still running')
    await eventually(shown(third!, 'still running'))
    await third!.dispose()
    expect(workers.terminated.size).toBe(1)
  })

  it('starts a fresh worker after the pool emptied', async () => {
    await require()
    const workers = countWorkers()
    const pool = new TerminalWorkerPool({ workers: 1 })
    await (await open(backend, pool)).dispose()
    expect(workers.terminated.size).toBe(1)
    const terminal = await open(backend, pool)
    expect(workers.created).toHaveLength(2)
    await terminal.write('fresh worker')
    await eventually(shown(terminal, 'fresh worker'))
  })
})

describe.each(['webgl', 'webgpu'] as const)('%s pooled worker pixels', (backend) => {
  it('composites every terminal sharing a worker after each write', async () => {
    if (backend === 'webgpu') requireWebGpu()
    else await requireWorkerWebGl()
    const pool = new TerminalWorkerPool({ workers: 1 })
    const terminals = [await open(backend, pool), await open(backend, pool)]
    for (const color of [
      [25, 100, 200],
      [200, 60, 30],
    ]) {
      const fill = `\x1b[?25l\x1b[48;2;${color.join(';')}m\x1b[2J`
      await Promise.all(terminals.map((terminal) => terminal.write(fill)))
      for (const terminal of terminals) {
        const canvas = terminal.canvas!
        await expect.poll(() => fillShare(canvas, color)).toBeGreaterThan(0.8)
      }
    }
  })
})

it.each(['webgl', 'webgpu'] as const)(
  '%s pooled terminals paint parsed output without waiting for an animation frame',
  async (backend) => {
    if (backend === 'webgpu') requireWebGpu()
    else await requireWorkerWebGl()
    const pool = new TerminalWorkerPool({ workers: 1 })
    const terminals = await Promise.all(
      [0, 1].map(async () => {
        const terminal = await Terminal.create({
          appearance: { cursor: { blink: false }, font: { family, size: 16 } },
          backend,
          pool,
          workerUrl: new URL('./tests/no-animation-frames.worker.ts', import.meta.url),
          fonts: [{ family, source: { url: testFontUrl } }],
        })
        active.push(terminal)
        const root = document.createElement('div')
        root.style.cssText = 'width:480px;height:120px;position:relative'
        document.body.append(root)
        containers.push(root)
        await terminal.open(root)
        return terminal
      }),
    )
    await Promise.all(terminals.map((terminal, index) => terminal.write(`settled ${index}`)))
    for (const [index, terminal] of terminals.entries()) {
      await eventually(shown(terminal, `settled ${index}`))
      expect(terminal.submittedFrame?.frame).toBeGreaterThan(0)
    }
  },
)

it('rejects a pool without workers', () => {
  expect(() => new TerminalWorkerPool({ workers: 0 })).toThrow(RangeError)
})

async function fontPair() {
  const before = new URL('../dom/tests/fixtures/font-resource/before.woff2', import.meta.url)
  const after = new URL('../dom/tests/fixtures/font-resource/replacement.woff2', import.meta.url)
  const load = async (url: URL) => new Uint8Array(await (await fetch(url)).arrayBuffer())
  return { first: await load(before), second: await load(after) }
}

async function createWithBytes(pool: TerminalWorkerPool, ...sources: Uint8Array[]) {
  const fonts = sources.map((bytes) => ({ family, source: { bytes } }))
  const terminal = await Terminal.create({ pool, backend: 'webgl', fonts })
  active.push(terminal)
  return terminal
}

it('releases caller font buffers while live and disposed worker handles are retained', async ({
  skip,
}) => {
  if (server.browser !== 'chromium') skip('Forcing garbage collection requires CDP')
  const create = async (pool?: TerminalWorkerPool, explicit = false) => {
    const bytes = new Uint8Array(await (await fetch(testFontUrl)).arrayBuffer())
    const fonts = [{ family, source: { bytes } }]
    const ligatures = explicit ? { font: bytes } : undefined
    active.push(await Terminal.create({ pool, backend: 'webgl', fonts, ligatures }))
    return new WeakRef(bytes.buffer)
  }
  const pool = new TerminalWorkerPool({ workers: 1 })
  const buffers = [await create(pool), await create(), await create(pool, true)]
  const retained = async () => {
    // A WeakRef keeps its target alive for the current job.
    await new Promise(requestAnimationFrame)
    await cdp().send('HeapProfiler.collectGarbage')
    return buffers.map((ref) => ref.deref() !== undefined)
  }
  const live = await retained()
  for (const terminal of active) await terminal.dispose()
  expect({ live, disposed: await retained() }).toEqual({
    live: [false, false, false],
    disposed: [false, false, false],
  })
})

it('isolates a pooled font after its caller overwrites the same byte array', async () => {
  const { first, second } = await fontPair()
  const workers = countWorkers()
  const pool = new TerminalWorkerPool({ workers: 1 })
  const original = first.slice()
  await createWithBytes(pool, first)
  first.set(second)
  const changed = await createWithBytes(pool, first)
  expect(workers.created).toHaveLength(2)
  await createWithBytes(pool, original)
  await changed.dispose()
  expect(workers.created).toHaveLength(2)
  expect(workers.terminated).toEqual(new Set([workers.created[1]]))
})

it('shares equal pooled font views in declaration order until the last release', async () => {
  const { first, second } = await fontPair()
  const workers = countWorkers()
  const pool = new TerminalWorkerPool({ workers: 1 })
  const padded = new Uint8Array(first.length + 2)
  padded.set(first, 1)
  const a = await createWithBytes(pool, first, second)
  const b = await createWithBytes(pool, padded.subarray(1, -1), second.slice())
  expect(workers.created).toHaveLength(1)
  await createWithBytes(pool, second, first)
  expect(workers.created).toHaveLength(2)
  await a.dispose()
  expect(workers.terminated.size).toBe(0)
  await b.dispose()
  expect(workers.terminated).toEqual(new Set([workers.created[0]]))
  await createWithBytes(pool, first, second)
  expect(workers.created).toHaveLength(3)
})

it('matches pooled font descriptors by value and keeps different weights apart', async () => {
  const workers = countWorkers()
  const pool = new TerminalWorkerPool({ workers: 1 })
  const create = async (descriptors: FontFaceDescriptors) => {
    const fonts = [{ family, source: { url: testFontUrl }, descriptors }]
    active.push(await Terminal.create({ pool, backend: 'webgl', fonts }))
  }
  const descriptors = { weight: '400', style: 'normal' }
  await create(descriptors)
  descriptors.weight = '700'
  await create(descriptors)
  expect(workers.created).toHaveLength(2)
  await create({ style: 'normal', weight: '400' })
  expect(workers.created).toHaveLength(2)
})
