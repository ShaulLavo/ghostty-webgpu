import { afterEach, expect, it } from 'vitest'
import { Terminal } from '../../../dist/index.js'
import { WebGpuTerminalRenderer } from '../../../dist/render/webgpu/renderer.js'
import type { TerminalApi } from '../../../dist/dom/terminal-api.js'
import { testFontUrl } from '../../tests/fonts.js'
import { requireWebGpu } from './webgpu-capability.js'
import { fillShare } from './fill-share.js'

const family = 'OversizedCanvasTest'
const assets = {
  wasm: new URL('../../../ghostty-vt.wasm', import.meta.url).href,
  bridge: new URL('../../../bridge.wasm', import.meta.url).href,
}
const active: TerminalApi[] = []
const roots: HTMLElement[] = []
afterEach(async () => {
  for (const terminal of active.splice(0)) await terminal.dispose()
  for (const root of roots.splice(0)) root.remove()
})

// The grid is sized up front; a container at least as wide keeps a refit from shrinking it.
async function open(columns: number, width: number): Promise<TerminalApi> {
  const terminal = await Terminal.create({
    appearance: {
      font: { family, size: 16 },
      cursor: { blink: false },
      grid: { columns, rows: 3 },
    },
    runtime: { kind: 'owned', options: assets },
    rendererFactory: (options) => WebGpuTerminalRenderer.create(options),
  })
  active.push(terminal)
  const root = document.createElement('div')
  root.style.cssText = `width:${width}px;height:60px;position:relative`
  document.body.append(root)
  roots.push(root)
  await terminal.open(root)
  return terminal
}

// Terminals on one device share a queue submit; one invalid canvas texture would void them all.
it('keeps painting a WebGPU sibling when another terminal outgrows the texture limit', async () => {
  requireWebGpu()
  document.fonts.add(await new FontFace(family, `url(${JSON.stringify(testFontUrl)})`).load())
  const limit = (await navigator.gpu.requestAdapter())!.limits.maxTextureDimension2D
  const sibling = await open(30, 320)
  // Every cell is at least 8 device pixels wide, so this grid exceeds the limit.
  const oversized = await open(Math.ceil(limit / 8) + 1, limit / devicePixelRatio + 256)
  const errors: unknown[] = []
  oversized.on('error', (event) => errors.push(event.cause))
  expect(oversized.canvas!.width).toBeGreaterThan(limit)
  const color = [200, 60, 30]
  const fill = `\x1b[?25l\x1b[48;2;${color.join(';')}m\x1b[2J`
  // Synchronous main-entry writes land both terminals in one animation frame and one submit.
  sibling.write(fill)
  oversized.write(fill)
  await expect
    .poll(() => fillShare(sibling.canvas!, color), { timeout: 5_000 })
    .toBeGreaterThan(0.5)
  await expect.poll(() => errors.length).toBeGreaterThan(0)
  expect(String(errors[0])).toContain('texture limit')
})
