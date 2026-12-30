import { requireWorkerWebGl } from '../render/tests/worker-webgl-capability.js'
import { testFontUrl } from '../tests/fonts.js'
import { browserHangCaps } from '../tests/hang-caps.js'
import { afterEach, expect, it, onTestFinished } from 'vitest'
import { Terminal, TerminalWorkerPool } from '../../dist/worker/index.js'

const family = 'WorkerTeardownTest'
const containers: HTMLElement[] = []

afterEach(() => {
  for (const container of containers.splice(0)) container.remove()
})

async function open(options: { workerUrl?: URL; pool?: TerminalWorkerPool } = {}) {
  await requireWorkerWebGl()
  const host = document.createElement('div')
  host.style.cssText = 'width:480px;height:160px;position:relative'
  document.body.append(host)
  containers.push(host)
  const terminal = await Terminal.create({
    accessibility: false,
    appearance: { font: { family, size: 16 }, cursor: { blink: false } },
    backend: 'webgl',
    fonts: [{ family, source: { url: testFontUrl } }],
    ...options,
  })
  onTestFinished(() => terminal.dispose())
  await terminal.open(host)
  return terminal
}

it.each(['dedicated', 'pooled'] as const)(
  'hands a %s worker’s frames over before it ends their context',
  async (kind) => {
    const name = crypto.randomUUID()
    const channel = new BroadcastChannel(name)
    onTestFinished(() => channel.close())
    const order: string[] = []
    channel.onmessage = ({ data }: MessageEvent<string>) => order.push(data)
    const workerUrl = new URL('./tests/teardown-order.worker.ts', import.meta.url)
    workerUrl.searchParams.set('channel', name)
    const pool = kind === 'pooled' ? new TerminalWorkerPool({ workers: 1 }) : undefined
    const terminal = await open({ workerUrl, pool })
    // A second terminal keeps the pooled worker alive while the first one ends.
    if (pool) await open({ workerUrl, pool })
    expect(order).toEqual([])
    await terminal.dispose()
    await expect.poll(() => order).toEqual(['barrier', 'end'])
  },
)

/** Resolves false when the page draws nothing for `limit` ms, although its timers run. */
function draws(limit: number): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), limit)
    requestAnimationFrame(() => {
      clearTimeout(timer)
      resolve(true)
    })
  })
}

// Firefox before 162 stopped drawing every window for 10 s per frame that arrived too late.
const compositorTimeout = 10_000

it('keeps the page drawing after terminals close while output streams', async () => {
  for (let cycle = 0; cycle < 12; cycle++) {
    const terminal = await open()
    let streaming = true
    async function stream() {
      for (let line = 0; streaming; line++) await terminal.write(`line ${line}\r\n`)
    }
    const streamed = stream().catch(() => {})
    await expect.poll(() => terminal.submittedFrame, { timeout: browserHangCaps.wait }).toBeDefined()
    await terminal.dispose()
    streaming = false
    await streamed
    for (let frame = 0; frame < 3; frame++) expect(await draws(compositorTimeout - 1000)).toBe(true)
  }
})
