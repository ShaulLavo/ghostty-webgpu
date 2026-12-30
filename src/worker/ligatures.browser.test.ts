import { testFontUrl } from '../tests/fonts.js'
import { afterEach, expect, it } from 'vitest'
import { requireWorkerWebGl } from '../render/tests/worker-webgl-capability.js'
import { Terminal as WorkerTerminal, TerminalWorkerPool } from '../../dist/worker/index.js'
import { WorkerTerminalExecution } from '../../dist/worker/execution.js'
import { TerminalHost } from '../../dist/dom/terminal-host.js'
import { terminalWasmAssets } from '../../dist/core/assets.js'
import type { TerminalApi } from '../../dist/dom/terminal-api.js'
import { displayedPixels } from '../render/webgl/tests/fixture.js'
import { browserHangCaps } from '../tests/hang-caps.js'

const family = 'WorkerLigatureTest'
const active: TerminalApi[] = []
const containers: HTMLElement[] = []

afterEach(async () => {
  for (const terminal of active.splice(0)) await terminal.dispose()
  for (const container of containers.splice(0)) container.remove()
})

async function switchedTerminal(pool: TerminalWorkerPool, ligatures: boolean) {
  const plain = new URL(
    '../../bench/fixtures/correctness/NotoSansMono-Regular.ttf',
    import.meta.url,
  )
  const joined = new URL(
    '../render/shared/atlas/constraint-fixtures/JetBrainsMonoNerdFont-Regular.ttf',
    import.meta.url,
  )
  const load = async (url: URL) => new Uint8Array(await (await fetch(url)).arrayBuffer())
  const execution = await WorkerTerminalExecution.create({
    assets: { wasm: terminalWasmAssets.native.href, bridge: terminalWasmAssets.bridge.href },
    pool,
    backend: 'webgl',
    appearance: { font: { family: 'Noto', size: 16 }, cursor: { blink: false } },
    faces: [
      { family: 'Noto', source: { bytes: await load(plain) } },
      { family, source: { bytes: await load(joined) } },
    ],
    ligatures,
  })
  try {
    await execution.setAppearance({ font: { family } })
    return TerminalHost.fromWorker(execution, { accessibility: false })
  } catch (cause) {
    await execution.dispose()
    throw cause
  }
}

async function rowPixels(
  ligatures: boolean,
  pool?: TerminalWorkerPool,
): Promise<{ pixels: Uint8Array; width: number; cell: number }> {
  const container = document.createElement('div')
  container.style.cssText = 'width:480px;height:120px;position:relative'
  document.body.append(container)
  containers.push(container)
  const terminal = pool
    ? await switchedTerminal(pool, ligatures)
    : await WorkerTerminal.create({
        accessibility: false,
        appearance: { font: { family, size: 16 }, cursor: { blink: false } },
        backend: 'webgl',
        fonts: [{ family, source: { url: testFontUrl } }],
        ligatures,
      })
  active.push(terminal)
  await terminal.open(container)
  await terminal.write('\x1b[?25la=>b')
  const canvas = container.querySelector('canvas')!
  const geometry = await terminal.geometry()
  const deadline = Date.now() + browserHangCaps.wait
  for (;;) {
    const pixels = await displayedPixels(canvas)
    const lines = terminal.visibleLines?.() ?? []
    if (pixels.some((value, index) => index % 4 !== 3 && value > 128) && lines.length !== 0)
      return { pixels, width: canvas.width, cell: canvas.width / geometry.columns }
    if (Date.now() > deadline) expect.fail('The worker frame did not arrive')
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

function pixelDiffers(a: Uint8Array, b: Uint8Array, index: number): boolean {
  for (let channel = 0; channel < 3; channel += 1) {
    if (Math.abs(a[index + channel]! - b[index + channel]!) > 2) return true
  }
  return false
}

function cellsDiffer(
  a: Uint8Array,
  b: Uint8Array,
  width: number,
  cell: number,
  first: number,
  last: number,
): boolean {
  const height = a.length / 4 / width
  for (let y = 0; y < height; y += 1) {
    for (let x = Math.round(first * cell); x < Math.round(last * cell); x += 1) {
      if (pixelDiffers(a, b, (y * width + x) * 4)) return true
    }
  }
  return false
}

it.each([false, true])('joins runs with the face selected at open (pool %s)', async (pooled) => {
  const pool = pooled ? new TerminalWorkerPool({ workers: 1 }) : undefined
  await requireWorkerWebGl()
  const off = await rowPixels(false, pool)
  const on = await rowPixels(true, pool)
  expect(on.width).toBe(off.width)
  expect(cellsDiffer(on.pixels, off.pixels, on.width, on.cell, 1, 3), 'the => run joins').toBe(true)
  expect(cellsDiffer(on.pixels, off.pixels, on.width, on.cell, 0, 1), 'a stays per-cell').toBe(
    false,
  )
  expect(cellsDiffer(on.pixels, off.pixels, on.width, on.cell, 3, 4), 'b stays per-cell').toBe(
    false,
  )
})
