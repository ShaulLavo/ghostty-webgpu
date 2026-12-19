import { afterEach, expect, it, vi } from 'vitest'
import { GhosttyRuntime } from '../../core/runtime.js'
import { CanvasTerminalRenderer } from '../canvas/renderer.js'
import { fittedFont } from '../canvas/tests/font.js'
import { TestClock } from '../webgl/tests/fixture.js'
import { sharedComposeKernel } from './kernel.js'

const runtimes: GhosttyRuntime[] = []
afterEach(() => {
  for (const runtime of runtimes.splice(0)) runtime.dispose()
  vi.restoreAllMocks()
})

async function printed(content: string, columns: number, rows: number) {
  const runtime = await GhosttyRuntime.create()
  runtimes.push(runtime)
  const terminal = runtime.createTerminal({ columns, rows })
  terminal.write(content)
  return { terminal, state: runtime.createRenderState(terminal) }
}

it('paints every canvas terminal from one memory without one affecting another', async () => {
  const asset = new URL('../../../canvas-compose.wasm', import.meta.url)
  asset.searchParams.set('override', 'shared')
  const kernel = await sharedComposeKernel(asset)
  const empty = kernel.allocate(16)
  kernel.release(empty)
  const instantiate = vi.spyOn(WebAssembly, 'instantiate')
  const open = async (content: string, columns: number, rows: number) => {
    const { state, terminal } = await printed(content, columns, rows)
    instantiate.mockClear()
    const canvas = document.createElement('canvas')
    const clock = new TestClock()
    const renderer = await CanvasTerminalRenderer.create({
      canvas,
      columns,
      rows,
      font: fittedFont(),
      renderState: state,
      schedulerClock: clock,
      rendererMode: 'canvas2d-pixels',
      compositorAsset: asset,
    })
    expect(instantiate).not.toHaveBeenCalled()
    const output = canvas.getContext('2d')!
    const submit = vi.spyOn(output, 'putImageData')
    clock.flushFrame()
    return {
      pixels: () => output.getImageData(0, 0, canvas.width, canvas.height).data,
      renderer,
      submit,
      write(text: string) {
        terminal.write(text)
        renderer.notifyWrite()
        clock.flushFrame()
      },
    }
  }
  const first = await open('\x1b[?25lfirst 界', 24, 4)
  const before = first.pixels()
  const capacity = kernel.memory.buffer.byteLength
  const second = await open('\x1b[?25l\x1b[41msecond\x1b[K', 120, 40)
  expect(kernel.memory.buffer.byteLength).toBeGreaterThan(capacity)
  expect(first.pixels()).toEqual(before)

  first.write('\r\nmore')
  const expected = await open('\x1b[?25lfirst 界\r\nmore', 24, 4)
  expect(first.pixels()).toEqual(expected.pixels())

  second.renderer.dispose()
  first.write('\r\nlast')
  expected.write('\r\nlast')
  expect(first.pixels()).toEqual(expected.pixels())
  expect(first.submit.mock.lastCall![0].data.buffer).toBe(kernel.memory.buffer)

  first.renderer.dispose()
  expected.renderer.dispose()
  expect(kernel.allocate(16)).toBe(empty)
  kernel.release(empty)
})

it('gives its part of the shared memory back when a painter cannot start', async () => {
  const { state } = await printed('never shown', 24, 4)
  const kernel = await sharedComposeKernel()
  const empty = kernel.allocate(16)
  kernel.release(empty)
  const failing = Object.create(state, {
    subscribeRenderRequest: {
      value: () => {
        throw new TypeError('external subscription failure')
      },
    },
  }) as typeof state
  await expect(
    CanvasTerminalRenderer.create({
      canvas: document.createElement('canvas'),
      columns: 24,
      rows: 4,
      font: fittedFont(),
      renderState: failing,
      rendererMode: 'canvas2d-pixels',
    }),
  ).rejects.toThrow('external subscription failure')
  expect(kernel.allocate(16)).toBe(empty)
  kernel.release(empty)
})
