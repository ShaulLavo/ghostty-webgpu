import { afterEach, expect, it } from 'vitest'
import { Terminal } from '../../../dist/index.js'
import { Terminal as WorkerTerminal } from '../../../dist/worker/index.js'
import type { TerminalApi } from '../../../dist/dom/terminal-api.js'
import { requireWorkerWebGl } from '../../render/tests/worker-webgl-capability.js'
import { testFontUrl } from '../../tests/fonts.js'
import { deferred } from '../../tests/deferred.js'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup()
})

async function open(activateUri?: (uri: string) => void) {
  const terminal = await Terminal.create({
    appearance: { font: { family: 'monospace', size: 12 }, cursor: { blink: false } },
    fitEnvironment: { getPixelRatio: () => 2 },
    rendererMode: 'canvas2d-fill-text',
    links: { activateUri },
    linkActivationModifier: activateUri ? () => true : undefined,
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
    const event = new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      pointerId: id,
      pointerType: 'touch',
      isPrimary: id === 1,
      buttons: type === 'pointerup' ? 0 : 1,
      clientX: bounds.left + x,
      clientY: bounds.top + height / 2 + y,
    })
    Object.defineProperty(event, 'timeStamp', { value: time })
    canvas.dispatchEvent(event)
    return event
  }
  return { terminal, canvas, height, data, offsets, bottom: frame.scrollbar.offset, touch }
}

it('keeps the input large enough for Safari independently of the terminal font', async () => {
  const { terminal } = await open()
  expect(terminal.submittedFrame!.font.settings.size).toBe(12)
  expect(Number.parseFloat(getComputedStyle(terminal.textarea!).fontSize)).toBeGreaterThanOrEqual(
    16,
  )
})

it('focuses on tap release without scrolling or selecting', async () => {
  const { terminal, touch, offsets } = await open()
  touch('pointerdown', 0)
  expect(document.activeElement).not.toBe(terminal.textarea)
  touch('pointermove', 2)
  touch('pointerup', 2)
  expect(document.activeElement).toBe(terminal.textarea)
  expect(offsets).toEqual([])
  expect(terminal.getSelection()).toBeUndefined()
})

it('accumulates CSS pixels per gesture and pans in both directions', async () => {
  const { terminal, touch, height, offsets, bottom } = await open()
  touch('pointerdown', 0)
  touch('pointermove', height * 0.75)
  expect(offsets).toEqual([])
  touch('pointermove', height * 1.25)
  expect(offsets).toEqual([bottom - 1])
  expect(terminal.diagnostics.scrollbarVisible).toBe(true)
  touch('pointermove', height * 2)
  expect(offsets.at(-1)).toBe(bottom - 2)
  touch('pointermove', height)
  touch('pointerup', height)
  expect(offsets.at(-1)).toBe(bottom - 1)
  await expect.poll(() => terminal.submittedFrame?.scrollbar.offset).toBe(bottom - 1)
  expect(terminal.getSelection()).toBeUndefined()
  expect(document.activeElement).not.toBe(terminal.textarea)
})

it('pans the worker viewport and reveals its scrollbar', async () => {
  await requireWorkerWebGl()
  const family = 'WorkerTouch'
  const worker = await WorkerTerminal.create({
    appearance: { font: { family, size: 12 }, cursor: { blink: false } },
    assets: {
      wasm: new URL('../../../ghostty-vt.wasm', import.meta.url).href,
      bridge: new URL('../../../bridge.wasm', import.meta.url).href,
    },
    backend: 'webgl',
    fonts: [{ family, source: { url: testFontUrl } }],
  })
  const { touch, height, bottom, data } = await mount(worker)
  touch('pointerdown', 0)
  touch('pointermove', height * 2)
  expect(worker.diagnostics.scrollbarVisible).toBe(true)
  touch('pointerup', height * 2)
  await expect.poll(() => worker.submittedFrame?.scrollbar.offset).toBe(bottom - 2)
  expect(data).toEqual([])
})

it('leaves pinch zoom to the browser and ignores both fingers until release', async () => {
  const { canvas, terminal, touch, height, offsets } = await open()
  expect(getComputedStyle(canvas).touchAction).toContain('pinch-zoom')
  touch('pointerdown', 0)
  touch('pointermove', height / 2)
  expect(touch('pointerdown', 0, 2).defaultPrevented).toBe(false)
  expect(touch('pointermove', height * 2, 2).defaultPrevented).toBe(false)
  touch('pointerup', height * 2, 2)
  expect(touch('pointermove', height * 3).defaultPrevented).toBe(false)
  touch('pointerup', height * 3)
  expect(document.activeElement).not.toBe(terminal.textarea)
  expect(offsets).toEqual([])
  touch('pointerdown', 0)
  touch('pointermove', height * 0.75)
  touch('pointerup', height * 0.75)
  expect(offsets).toEqual([])
})

it('uses the live alternate-scroll and mouse protocols without sending a drag', async () => {
  const { terminal, touch, height, data, bottom } = await open()
  terminal.write('\x1b[?1049h\x1b[?1007h')
  touch('pointerdown', 0)
  touch('pointermove', height)
  touch('pointermove', 0)
  expect(data).toEqual(['\x1b[A', '\x1b[B'])
  terminal.write('\x1b[?1007l')
  touch('pointermove', height)
  expect(data).toHaveLength(2)
  terminal.write('\x1b[?1000h\x1b[?1006h')
  touch('pointermove', 0)
  touch('pointerup', 0)
  expect(data.slice(2)).toEqual(['\x1b[<65;2;1M', '\x1b[<65;2;1m'])
  terminal.write('\x1b[?1049lrestored')
  await expect.poll(() => terminal.visibleLines().join('')).toContain('restored')
  expect(terminal.submittedFrame?.scrollbar.offset).toBe(bottom)
})

it('allows a deliberate hold and drag to select text', async () => {
  const { terminal, touch, offsets } = await open()
  touch('pointerdown', 0, 1, 2, 100)
  touch('pointermove', 0, 1, 40, 900)
  touch('pointerup', 0, 1, 40, 910)
  expect(terminal.getSelection()).toContain('line')
  expect(offsets).toEqual([])
})

it('tracks a held selection as a mouse drag until cancellation', async () => {
  const { terminal, touch, height, data } = await open()
  touch('pointerdown', 0)
  touch('pointermove', height, 1, undefined, 900)
  terminal.write('\x1b[?1002h\x1b[?1006h')
  touch('pointermove', height * 2, 1, undefined, 910)
  touch('pointermove', height * 3, 1, undefined, 920)
  touch('pointercancel', 0, 1, undefined, 930)
  expect(data).toEqual(['\x1b[<0;2;3M', '\x1b[<32;2;4M', '\x1b[<0;2;4m'])
  expect(terminal.diagnostics.pressedButtonCount).toBe(0)
})

it('reports plain touch taps to the app and reserves OSC 8 taps for links', async () => {
  const activated: string[] = []
  const { terminal, touch, canvas, data, height } = await open((uri) => activated.push(uri))
  const uri = 'https://example.com/tap'
  terminal.write('\x1b[?1000h\x1b[?1006h\x1b[H\x1b[2K\x1b]8;;' + uri + '\x07open link\x1b]8;;\x07')
  await expect.poll(() => terminal.visibleLines()[0]?.trimEnd()).toBe('open link')
  const plain = touch('pointerdown', height)
  expect(touch('pointerup', height).defaultPrevented).toBe(false)
  canvas.dispatchEvent(new MouseEvent('click', plain))
  const click = ['\x1b[<0;2;2M', '\x1b[<0;2;2m']
  await expect.poll(() => data).toEqual(click)
  expect(activated).toEqual([])
  const link = touch('pointerdown', 0)
  touch('pointerup', 0)
  canvas.dispatchEvent(new MouseEvent('click', link))
  await expect.poll(() => activated).toEqual([uri])
  expect(data).toEqual(click)
})

it.each(['before', 'after'])(
  'reports a tap when a provider misses %s release without a click event',
  async (timing) => {
    const { terminal, touch, data } = await open(() => {})
    const gate = deferred<void>()
    terminal.registerLinkProvider({
      provideLinks: async () => {
        await gate.promise
        return []
      },
    })
    terminal.write('\x1b[?1000h\x1b[?1006h')
    await expect.poll(() => terminal.hasPendingFrame).toBe(false)
    touch('pointerdown', 0)
    expect(terminal.hasPendingLinkResolution).toBe(true)
    if (timing === 'before') {
      gate.resolve()
      await expect.poll(() => terminal.hasPendingLinkResolution).toBe(false)
    }
    expect(touch('pointerup', 0).defaultPrevented).toBe(false)
    if (timing === 'after') {
      // Let the browser's opportunity to deliver click expire before the provider finishes.
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
      expect(data).toEqual([])
      gate.resolve()
      await expect.poll(() => terminal.hasPendingLinkResolution).toBe(false)
    }
    expect(data).toEqual(['\x1b[<0;2;1M', '\x1b[<0;2;1m'])
  },
)

it('keeps configured link taps and lets pans start over a link', async () => {
  const activated: string[] = []
  const { terminal, touch, canvas, height, offsets } = await open((uri) => activated.push(uri))
  const uri = 'https://example.com/tap'
  terminal.write('\x1b[H\x1b[2K\x1b]8;;' + uri + '\x07open link\x1b]8;;\x07')
  await expect.poll(() => terminal.visibleLines()[0]?.trimEnd()).toBe('open link')
  const tap = touch('pointerdown', 0)
  touch('pointerup', 0)
  canvas.dispatchEvent(new MouseEvent('click', tap))
  await expect.poll(() => activated).toEqual([uri])
  touch('pointerdown', 0)
  touch('pointermove', height)
  touch('pointerup', 0)
  const click = new MouseEvent('click', tap)
  canvas.dispatchEvent(click)
  expect(click.defaultPrevented).toBe(false)
  expect(offsets.length).toBeGreaterThan(0)
  expect(activated).toEqual([uri])
})

it('cancels when the second finger lands on the scrollbar', async () => {
  const { terminal, touch, height, offsets } = await open()
  const track = terminal.element!.querySelector<HTMLElement>('[role="scrollbar"]')!
  expect(getComputedStyle(track).touchAction).toContain('pinch-zoom')
  touch('pointerdown', 0)
  const second = new PointerEvent('pointerdown', {
    pointerType: 'touch',
    pointerId: 2,
    bubbles: true,
    cancelable: true,
  })
  expect(track.dispatchEvent(second)).toBe(true)
  touch('pointermove', height * 2)
  touch('pointerup', height * 2)
  expect(offsets).toEqual([])
  expect(document.activeElement).not.toBe(track)
})

it('reports a tap as one click and discards cancelled or disposed touches', async () => {
  const { terminal, touch, data } = await open()
  terminal.write('\x1b[?1000h\x1b[?1006h')
  touch('pointerdown', 0)
  touch('pointercancel', 0)
  touch('pointerup', 0)
  expect(document.activeElement).not.toBe(terminal.textarea)
  touch('pointerdown', 0)
  expect(data).toEqual([])
  touch('pointerup', 0)
  expect(data).toEqual(['\x1b[<0;2;1M', '\x1b[<0;2;1m'])
  touch('pointerdown', 0)
  terminal.dispose()
  expect(touch('pointerup', 0).defaultPrevented).toBe(false)
  expect(data).toHaveLength(2)
})
