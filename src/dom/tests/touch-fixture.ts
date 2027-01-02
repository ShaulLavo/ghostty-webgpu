import { afterEach, expect } from 'vitest'
import { Terminal, type GhosttyWebGpuTerminalOptions } from '../../../dist/index.js'
import { Terminal as WorkerTerminal } from '../../../dist/worker/index.js'
import type { TerminalApi } from '../../../dist/dom/terminal-api.js'
import { requireWorkerWebGl } from '../../render/tests/worker-webgl-capability.js'
import { testFontUrl } from '../../tests/fonts.js'

export const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup()
})

export async function open(
  activateUri?: (uri: string) => void,
  options: Pick<
    GhosttyWebGpuTerminalOptions,
    'bidi' | 'scrollbar' | 'touchMenu' | 'copySelection' | 'keyboard' | 'inputHooks'
  > = {},
) {
  const terminal = await Terminal.create({
    appearance: { font: { family: 'monospace', size: 12 }, cursor: { blink: false } },
    fitEnvironment: { getPixelRatio: () => 2 },
    rendererMode: 'canvas2d-fill-text',
    links: { activateUri },
    ...options,
  })
  return mount(terminal)
}

async function mount<T extends TerminalApi>(terminal: T) {
  const host = document.createElement('div')
  host.style.cssText = 'width:320px;height:120px;font-size:12px'
  document.body.append(host)
  cleanups.push(() => host.remove())
  cleanups.push(() => terminal.dispose())
  await terminal.open(host)
  await terminal.write(Array.from({ length: 30 }, (_, i) => 'line ' + i).join('\r\n'))
  await expect.poll(() => terminal.submittedFrame?.scrollbar.offset).toBeGreaterThan(4)
  const canvas = terminal.canvas!
  const bounds = canvas.getBoundingClientRect()
  const frame = terminal.submittedFrame!
  const height = frame.grid.cellHeight
  const data: string[] = []
  const offsets: number[] = []
  terminal.onData(({ bytes }) => data.push(new TextDecoder().decode(bytes)))
  terminal.on('scroll', ({ scrollbar }) => offsets.push(scrollbar.offset))
  function touch(type: string, y: number, id = 1, x = frame.grid.cellWidth * 1.5, time = 100) {
    return dispatchPointTouch(canvas, type, bounds.left + x, bounds.top + height / 2 + y, id, time)
  }
  return { host, terminal, canvas, height, data, offsets, bottom: frame.scrollbar.offset, touch }
}

export function dispatchPointTouch(
  target: Element,
  type: string,
  clientX: number,
  clientY: number,
  id = 1,
  time = 100,
): PointerEvent {
  const event = pointTouch(type, clientX, clientY, id, time)
  target.dispatchEvent(event)
  return event
}

export function pointTouch(
  type: string,
  clientX: number,
  clientY: number,
  id: number,
  time: number,
): PointerEvent {
  const event = new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    pointerId: id,
    pointerType: 'touch',
    isPrimary: id === 1,
    buttons: type === 'pointerup' || type === 'pointercancel' ? 0 : 1,
    clientX,
    clientY,
  })
  Object.defineProperty(event, 'timeStamp', { value: time })
  return event
}

export async function openWorker(
  copySelection?: (text: string) => void,
  inputDisabled?: () => boolean,
) {
  await requireWorkerWebGl()
  const family = 'WorkerTouch'
  const worker = await WorkerTerminal.create({
    copySelection,
    inputHooks: { inputDisabled },
    appearance: { font: { family, size: 12 }, cursor: { blink: false } },
    assets: {
      wasm: new URL('../../../ghostty-vt.wasm', import.meta.url).href,
      bridge: new URL('../../../bridge.wasm', import.meta.url).href,
    },
    backend: 'webgl',
    fonts: [{ family, source: { url: testFontUrl } }],
  })
  return mount(worker)
}

type Touch = Awaited<ReturnType<typeof open>>['touch']

export async function hold(touch: Touch, x?: number, root: ParentNode = document) {
  touch('pointerdown', 0, 1, x)
  touch('pointerup', 0, 1, x, 900)
  await expect.poll(() => root.querySelector('.ghostty-webgpu-touch-menu')).toBeTruthy()
  return root.querySelector<HTMLElement>('.ghostty-webgpu-touch-menu')!
}
