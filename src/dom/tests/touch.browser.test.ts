import { afterEach, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { Terminal, type GhosttyWebGpuTerminalOptions } from '../../../dist/index.js'
import { Terminal as WorkerTerminal } from '../../../dist/worker/index.js'
import type { TerminalApi } from '../../../dist/dom/terminal-api.js'
import { requireWorkerWebGl } from '../../render/tests/worker-webgl-capability.js'
import { testFontUrl } from '../../tests/fonts.js'
import { deferred } from '../../tests/deferred.js'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup()
})

async function open(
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

function dispatchPointTouch(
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

function pointTouch(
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

async function exposeBottomStrip(host: HTMLDivElement, terminal: TerminalApi) {
  const frame = terminal.submittedFrame!
  const cellHeight = frame.grid.cellHeight
  const remainder = Math.max(6, Math.floor(cellHeight * 0.6))
  host.style.height = `${Math.ceil(frame.grid.rows * cellHeight + remainder)}px`
  await expect
    .poll(() => {
      const rootRect = terminal.element!.getBoundingClientRect()
      const canvasRect = terminal.canvas!.getBoundingClientRect()
      return rootRect.bottom - canvasRect.bottom
    })
    .toBeGreaterThanOrEqual(4)
  const rootRect = terminal.element!.getBoundingClientRect()
  const canvasRect = terminal.canvas!.getBoundingClientRect()
  const x = canvasRect.left + Math.min(24, canvasRect.width / 2)
  const y = canvasRect.bottom + (rootRect.bottom - canvasRect.bottom) / 2
  const hit = document.elementFromPoint(x, y)
  expect(hit).toBe(terminal.element)
  return { rootRect, x, y, hit: hit! }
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

it('scrolls by displayed rows after the terminal is scaled vertically', async () => {
  const { canvas, host, offsets, bottom, height } = await open()
  host.style.transformOrigin = 'top left'
  host.style.transform = 'scaleY(2)'
  const bounds = canvas.getBoundingClientRect()
  const x = bounds.left + 10
  const y = bounds.top + 10
  const delta = 2.25 * height * 2
  dispatchPointTouch(canvas, 'pointerdown', x, y)
  dispatchPointTouch(canvas, 'pointermove', x, y + delta)
  dispatchPointTouch(canvas, 'pointerup', x, y + delta)
  expect(offsets).toEqual([bottom - 2])
})

async function openWorker(copySelection?: (text: string) => void, inputDisabled?: () => boolean) {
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

it('pans the worker viewport and reveals its scrollbar', async () => {
  const { terminal: worker, touch, height, bottom, data } = await openWorker()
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
  expect(
    getComputedStyle(canvas).getPropertyValue('-webkit-user-select') ||
      getComputedStyle(canvas).userSelect,
  ).toBe('none')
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

it('keeps a held selection local when mouse reporting starts before cancellation', async () => {
  const { terminal, touch, height, data } = await open()
  touch('pointerdown', 0)
  touch('pointermove', height, 1, undefined, 900)
  terminal.write('\x1b[?1002h\x1b[?1006h')
  touch('pointermove', height * 2, 1, undefined, 910)
  touch('pointermove', height * 3, 1, undefined, 920)
  touch('pointercancel', 0, 1, undefined, 930)
  expect(data).toEqual([])
  expect(terminal.getSelection()).toContain('line')
  expect(terminal.element!.querySelector('button')).toBeNull()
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

it('focuses on mouse clicks and touch taps in the exposed root strip without blurring on mousedown', async () => {
  const { host, terminal, data } = await open()
  const strip = await exposeBottomStrip(host, terminal)
  expect(getComputedStyle(terminal.element!).touchAction).toContain('pinch-zoom')

  expect(document.activeElement).not.toBe(terminal.textarea)
  await userEvent.click(terminal.element!, {
    position: { x: strip.x - strip.rootRect.left, y: strip.y - strip.rootRect.top },
  })
  expect(document.activeElement).toBe(terminal.textarea)

  await userEvent.click(terminal.element!, {
    position: { x: strip.x - strip.rootRect.left, y: strip.y - strip.rootRect.top },
  })
  expect(document.activeElement).toBe(terminal.textarea)

  const compatMouseDown = new MouseEvent('mousedown', {
    bubbles: true,
    cancelable: true,
    clientX: strip.x,
    clientY: strip.y,
  })
  expect(strip.hit.dispatchEvent(compatMouseDown)).toBe(false)
  expect(compatMouseDown.defaultPrevented).toBe(true)
  expect(document.activeElement).toBe(terminal.textarea)

  terminal.blur()
  expect(document.activeElement).not.toBe(terminal.textarea)
  dispatchPointTouch(strip.hit, 'pointerdown', strip.x, strip.y)
  expect(document.activeElement).not.toBe(terminal.textarea)
  dispatchPointTouch(strip.hit, 'pointermove', strip.x, strip.y + 2)
  expect(document.activeElement).not.toBe(terminal.textarea)
  dispatchPointTouch(strip.hit, 'pointerup', strip.x, strip.y + 2)
  expect(document.activeElement).toBe(terminal.textarea)

  const postTapMouseDown = new MouseEvent('mousedown', {
    bubbles: true,
    cancelable: true,
    clientX: strip.x,
    clientY: strip.y + 2,
  })
  expect(strip.hit.dispatchEvent(postTapMouseDown)).toBe(false)
  expect(postTapMouseDown.defaultPrevented).toBe(true)
  expect(document.activeElement).toBe(terminal.textarea)

  terminal.write('\x1b[?1000h\x1b[?1006h')
  terminal.blur()
  dispatchPointTouch(strip.hit, 'pointerdown', strip.x, strip.y)
  dispatchPointTouch(strip.hit, 'pointerup', strip.x, strip.y)
  expect(document.activeElement).toBe(terminal.textarea)
  expect(data).toEqual([])
})

it('does not focus on touch pans, cancellations, or multi-touch in the exposed root strip', async () => {
  const { host, terminal, height, offsets } = await open()
  const strip = await exposeBottomStrip(host, terminal)

  dispatchPointTouch(strip.hit, 'pointerdown', strip.x, strip.y)
  expect(document.activeElement).not.toBe(terminal.textarea)
  dispatchPointTouch(strip.hit, 'pointermove', strip.x, strip.y + height * 1.5)
  expect(document.activeElement).not.toBe(terminal.textarea)
  dispatchPointTouch(strip.hit, 'pointerup', strip.x, strip.y + height * 1.5)
  expect(document.activeElement).not.toBe(terminal.textarea)
  expect(offsets.length).toBeGreaterThan(0)
  expect(terminal.getSelection()).toBeUndefined()

  dispatchPointTouch(strip.hit, 'pointerdown', strip.x, strip.y)
  dispatchPointTouch(strip.hit, 'pointermove', strip.x + 20, strip.y)
  dispatchPointTouch(strip.hit, 'pointermove', strip.x, strip.y)
  dispatchPointTouch(strip.hit, 'pointerup', strip.x, strip.y)
  expect(document.activeElement).not.toBe(terminal.textarea)

  dispatchPointTouch(strip.hit, 'pointerdown', strip.x, strip.y)
  dispatchPointTouch(strip.hit, 'pointercancel', strip.x, strip.y)
  dispatchPointTouch(strip.hit, 'pointerup', strip.x, strip.y)
  expect(document.activeElement).not.toBe(terminal.textarea)

  dispatchPointTouch(strip.hit, 'pointerdown', strip.x, strip.y, 1)
  dispatchPointTouch(strip.hit, 'pointerdown', strip.x + 12, strip.y, 2)
  dispatchPointTouch(strip.hit, 'pointerup', strip.x + 12, strip.y, 2)
  dispatchPointTouch(strip.hit, 'pointerup', strip.x, strip.y, 1)
  expect(document.activeElement).not.toBe(terminal.textarea)

  dispatchPointTouch(strip.hit, 'pointerdown', strip.x, strip.y, 1, 100)
  dispatchPointTouch(strip.hit, 'pointermove', strip.x + 40, strip.y, 1, 900)
  dispatchPointTouch(strip.hit, 'pointerup', strip.x + 40, strip.y, 1, 910)
  expect(terminal.getSelection()).toBeUndefined()
  expect(document.activeElement).not.toBe(terminal.textarea)
})

it('keeps scrollbar controls and interactive root children working beside the root strip', async () => {
  const { host, terminal } = await open(undefined, { scrollbar: false })
  const frame = terminal.submittedFrame!
  const extraWidth = Math.max(6, Math.floor(frame.grid.cellWidth * 0.6))
  host.style.width = `${Math.ceil(frame.grid.columns * frame.grid.cellWidth + extraWidth)}px`
  await expect
    .poll(() => {
      const rootRect = terminal.element!.getBoundingClientRect()
      const canvasRect = terminal.canvas!.getBoundingClientRect()
      return rootRect.right - canvasRect.right
    })
    .toBeGreaterThanOrEqual(4)
  const rootRect = terminal.element!.getBoundingClientRect()
  const canvasRect = terminal.canvas!.getBoundingClientRect()
  const rightX = canvasRect.right + (rootRect.right - canvasRect.right) / 2
  const rightY = canvasRect.top + Math.min(20, canvasRect.height / 2)
  const rightHit = document.elementFromPoint(rightX, rightY)
  expect(rightHit).toBe(terminal.element)

  dispatchPointTouch(rightHit!, 'pointerdown', rightX, rightY)
  expect(document.activeElement).not.toBe(terminal.textarea)
  dispatchPointTouch(rightHit!, 'pointerup', rightX, rightY)
  expect(document.activeElement).toBe(terminal.textarea)

  const button = document.createElement('button')
  button.type = 'button'
  button.textContent = 'Action'
  button.style.cssText = 'position:absolute;left:4px;top:4px;z-index:5'
  terminal.element!.append(button)
  const buttonRect = button.getBoundingClientRect()
  const buttonX = buttonRect.left + buttonRect.width / 2
  const buttonY = buttonRect.top + buttonRect.height / 2
  expect(document.elementFromPoint(buttonX, buttonY)).toBe(button)

  terminal.blur()
  const buttonMouseDown = new MouseEvent('mousedown', {
    bubbles: true,
    cancelable: true,
    clientX: buttonX,
    clientY: buttonY,
  })
  expect(button.dispatchEvent(buttonMouseDown)).toBe(true)
  expect(buttonMouseDown.defaultPrevented).toBe(false)
  dispatchPointTouch(button, 'pointerdown', buttonX, buttonY)
  dispatchPointTouch(button, 'pointerup', buttonX, buttonY)
  expect(document.activeElement).not.toBe(terminal.textarea)

  const withScrollbar = await open()
  const track = withScrollbar.terminal.element!.querySelector<HTMLElement>('[role="scrollbar"]')!
  const trackRect = track.getBoundingClientRect()
  const trackX = trackRect.left + trackRect.width / 2
  const trackY = trackRect.top + 4
  const trackHit = document.elementFromPoint(trackX, trackY)
  expect(trackHit && track.contains(trackHit)).toBe(true)
  withScrollbar.terminal.focus()
  dispatchPointTouch(trackHit!, 'pointerdown', trackX, trackY)
  dispatchPointTouch(trackHit!, 'pointerup', trackX, trackY)
  expect(document.activeElement).toBe(track)
})

function stubClipboard(readText: () => Promise<string>) {
  const descriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { readText } })
  cleanups.push(() => {
    if (descriptor) Object.defineProperty(navigator, 'clipboard', descriptor)
    else Reflect.deleteProperty(navigator, 'clipboard')
  })
}

type Touch = Awaited<ReturnType<typeof open>>['touch']

async function hold(touch: Touch, x?: number, root: ParentNode = document) {
  touch('pointerdown', 0, 1, x)
  touch('pointerup', 0, 1, x, 900)
  await expect.poll(() => root.querySelector('.ghostty-webgpu-touch-menu')).toBeTruthy()
  return root.querySelector<HTMLElement>('.ghostty-webgpu-touch-menu')!
}

it.each(['main', 'worker'])(
  'selects and copies a word, then pastes into a mouse app on %s',
  async (mode) => {
    const copySelection = vi.fn()
    const read = vi.fn(async () => 'first\nsecond')
    stubClipboard(read)
    const { terminal, touch, data } =
      mode === 'main' ? await open(undefined, { copySelection }) : await openWorker(copySelection)
    await terminal.write('\x1b[?1049h\x1b[?1002h\x1b[?1006h\x1b[?2004h\x1b[Halpha beta')
    await expect.poll(() => terminal.visibleLines()[0]?.trimEnd()).toBe('alpha beta')
    const menu = await hold(touch)
    expect(await terminal.getSelection()).toBe('alpha')
    expect(menu.textContent).toBe('CopyPaste')
    expect(document.activeElement).not.toBe(terminal.textarea)
    await userEvent.click(menu.querySelector('button')!)
    await expect.poll(() => copySelection.mock.calls).toEqual([['alpha']])
    expect(menu.isConnected).toBe(false)
    expect(data).toEqual([])
    terminal.focus()
    const again = await hold(touch, 200)
    const paste = again.querySelectorAll('button')[1]!
    paste.click()
    expect(read).not.toHaveBeenCalled()
    await userEvent.click(paste)
    await expect.poll(() => data).toEqual(['\x1b[200~first\nsecond\x1b[201~'])
    expect(read).toHaveBeenCalledTimes(1)
    expect(document.activeElement).toBe(terminal.textarea)
  },
)

it('selects before lift, extends by word and keeps a held range for Copy', async () => {
  const { terminal, touch, offsets } = await open()
  touch('pointerdown', 0)
  await expect.poll(() => terminal.getSelection()).toBe('line')
  touch('pointermove', 0, 1, 44, 900)
  touch('pointerup', 0, 1, 44, 910)
  const text = terminal.getSelection()
  expect(text).toMatch(/^line \d+$/u)
  await expect.poll(() => terminal.submittedFrame?.selection).toBeDefined()
  const menu = await hold(touch)
  expect(terminal.getSelection()).toBe(text)
  expect(offsets).toEqual([])
  touch('pointerdown', 0)
  expect(menu.isConnected).toBe(false)
  touch('pointercancel', 0)
})

it('uses the ordinary paste encoder on blank space and offers the original to input owners', async () => {
  const { terminal, touch, data } = await open()
  const value = 'a\nb\0\x1b[31m\x7f'
  stubClipboard(async () => value)
  const menu = await hold(touch, 200)
  expect(menu.textContent).toBe('Paste')
  await userEvent.click(menu.querySelector('button')!)
  await expect.poll(() => data).toEqual(['a\rb  [31m '])
  const claim = vi.fn(() => 'claim' as const)
  terminal.connectInput(claim)
  await userEvent.click((await hold(touch, 200)).querySelector('button')!)
  await expect.poll(() => claim.mock.calls).toEqual([[{ type: 'paste', data: value }]])
  expect(data).toHaveLength(1)
})

it('lets a page replace the actions and ignores pending paste after disposal', async () => {
  const pending = deferred<string>()
  const read = vi.fn(() => pending.promise)
  stubClipboard(read)
  const { terminal, touch, data } = await open(undefined, {
    touchMenu({ element, paste, signal }) {
      const button = document.createElement('button')
      button.textContent = 'Insert'
      if (paste) button.addEventListener('click', paste, { signal })
      element.replaceChildren(button)
    },
  })
  const menu = await hold(touch)
  expect(menu.textContent).toBe('Insert')
  await userEvent.click(menu.querySelector('button')!)
  expect(read).toHaveBeenCalledOnce()
  terminal.dispose()
  pending.resolve('late')
  await pending.promise
  expect(data).toEqual([])
  expect(menu.isConnected).toBe(false)
})

it.each([{ touchMenu: false }, { keyboard: false }] as const)(
  'allows disabling the touch menu with %j',
  async (options) => {
    const { terminal, touch } = await open(undefined, options)
    touch('pointerdown', 0)
    touch('pointerup', 0, 1, undefined, 900)
    await Promise.resolve()
    expect(terminal.getSelection()).toBe('line')
    expect(terminal.element!.querySelector('button')).toBeNull()
  },
)

it('retains focus on a held link without activating it or reporting a mouse click', async () => {
  const activate = vi.fn()
  const { terminal, canvas, touch, data } = await open(activate)
  terminal.write(
    '\x1b[?1000h\x1b[?1006h\x1b[H\x1b[2K\x1b]8;;https://example.com/\x07open link\x1b]8;;\x07',
  )
  await expect.poll(() => terminal.visibleLines()[0]?.trimEnd()).toBe('open link')
  terminal.focus()
  const down = touch('pointerdown', 0)
  expect(down.defaultPrevented).toBe(true)
  await expect.poll(() => terminal.getSelection()).toBe('open link')
  const context = new PointerEvent('contextmenu', {
    pointerType: 'touch',
    bubbles: true,
    cancelable: true,
  })
  canvas.dispatchEvent(context)
  expect(context.defaultPrevented).toBe(true)
  touch('pointerup', 0, 1, undefined, 900)
  canvas.dispatchEvent(new MouseEvent('click', down))
  await expect.poll(() => terminal.hasPendingLinkResolution).toBe(false)
  expect(terminal.getSelection()).toBe('open link')
  expect(activate).not.toHaveBeenCalled()
  expect(data).toEqual([])
  expect(document.activeElement).toBe(terminal.textarea)
})

it('reports denied clipboard access without sending input', async () => {
  const { terminal, touch, data } = await open()
  const errors: string[] = []
  terminal.on('error', ({ operation }) => errors.push(operation))
  stubClipboard(() => Promise.reject(new DOMException('Denied', 'NotAllowedError')))
  const menu = await hold(touch, 200)
  await userEvent.click(menu.querySelector('button')!)
  await expect.poll(() => errors).toEqual(['input.paste'])
  expect(data).toEqual([])
  expect(menu.isConnected).toBe(false)
})

it('distinguishes a visual word from blank space in a bidirectional row', async () => {
  const { terminal, touch } = await open(undefined, { bidi: true })
  terminal.write('\x1b[H\x1b[2Kאבג דה')
  await expect.poll(() => terminal.visibleLines()[0]?.trimEnd()).toBe('אבג דה')
  const width = terminal.submittedFrame!.grid.cellWidth
  expect((await hold(touch, 2.5 * width)).textContent).toBe('Paste')
  await hold(touch, 3.5 * width)
  expect(terminal.getSelection()).toBe('אבג')
})

it('honors a short tap queued behind a blocked page and an overdue hold timer', async () => {
  const { terminal, touch, data } = await open()
  terminal.write('\x1b[?1000h\x1b[?1006h')
  touch('pointerdown', 0)
  // Queue the 120 ms tap behind the hold deadline, then block until both tasks are ready.
  const release = new Promise<void>((resolve) => {
    setTimeout(() => {
      touch('pointerup', 0, 1, undefined, 220)
      resolve()
    }, 510)
  })
  const until = performance.now() + 650
  while (performance.now() < until) {
    /* Keep the main thread in the pointerdown task. */
  }
  await release
  expect(document.activeElement).toBe(terminal.textarea)
  expect(data).toEqual(['\x1b[<0;2;1M', '\x1b[<0;2;1m'])
  expect(terminal.getSelection()).toBeUndefined()
  expect(terminal.element!.querySelector('button')).toBeNull()
})

it('lets a keyboard navigate and activate the named touch controls', async () => {
  const { touch, data, terminal } = await open(undefined, { scrollbar: false })
  const read = vi.fn(async () => 'insert')
  stubClipboard(read)
  terminal.focus()
  const menu = await hold(touch)
  expect(menu.getAttribute('role')).toBe('group')
  expect(menu.getAttribute('aria-label')).toBeTruthy()
  const [copy, paste] = menu.querySelectorAll('button')
  await userEvent.keyboard('{Tab}')
  expect(document.activeElement).toBe(copy)
  await userEvent.keyboard('{Tab}')
  expect(document.activeElement).toBe(paste)
  terminal.write('\x1b[>11u')
  await userEvent.keyboard('{Enter}')
  terminal.write('\x1b[<u')
  expect(read).toHaveBeenCalledOnce()
  expect(data).toEqual(['insert'])
  expect(menu.isConnected).toBe(false)
  expect(document.activeElement).toBe(terminal.textarea)
  await userEvent.keyboard('x')
  expect(data).toEqual(['insert', 'x'])
})

it('keeps custom keyboard interactions inside the menu until Escape', async () => {
  const { touch, terminal } = await open(undefined, {
    scrollbar: false,
    touchMenu({ element }) {
      element.replaceChildren(document.createElement('input'))
    },
  })
  terminal.focus()
  const menu = await hold(touch)
  const input = menu.querySelector('input')!
  await userEvent.keyboard('{Tab}')
  expect(document.activeElement).toBe(input)
  await userEvent.keyboard('x')
  expect(input.value).toBe('x')
  expect(menu.isConnected).toBe(true)
  await userEvent.keyboard('{Escape}')
  expect(menu.isConnected).toBe(false)
  expect(document.activeElement).toBe(terminal.textarea)
})

it('keeps Copy alone when input is disabled and checks again before a read', async () => {
  let disabled = false
  const read = vi.fn(async () => 'ignored')
  stubClipboard(read)
  const { touch, terminal } = await open(undefined, {
    inputHooks: { inputDisabled: () => disabled },
  })
  const first = await hold(touch, 200)
  disabled = true
  await userEvent.click(first.querySelector('button')!)
  expect(read).not.toHaveBeenCalled()
  const second = await hold(touch)
  expect(second.textContent).toBe('Copy')
  terminal.clearSelection()
  touch('pointerdown', 0, 1, 200)
  touch('pointerup', 0, 1, 200, 900)
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(terminal.element!.querySelector('.ghostty-webgpu-touch-menu')).toBeNull()
})

it.each([0.5, 2])('places the menu at the finger near the right edge at zoom %s', async (zoom) => {
  const { host, canvas, terminal } = await open()
  host.style.zoom = String(zoom)
  const bounds = canvas.getBoundingClientRect()
  const x = Math.min(bounds.right, window.innerWidth) - 12
  const y = bounds.top + bounds.height / 2
  dispatchPointTouch(canvas, 'pointerdown', x, y)
  dispatchPointTouch(canvas, 'pointerup', x, y, 1, 900)
  await expect.poll(() => terminal.element!.querySelector('button')).toBeTruthy()
  const rect = terminal
    .element!.querySelector('.ghostty-webgpu-touch-menu')!
    .getBoundingClientRect()
  expect(rect.left).toBeLessThan(x)
  expect(rect.right).toBeGreaterThan(x)
  expect(rect.right).toBeLessThanOrEqual(window.innerWidth)
  expect(rect.top).toBeGreaterThanOrEqual(0)
  expect(Math.min(Math.abs(rect.bottom - y), Math.abs(rect.top - y))).toBeCloseTo(24, 0)
})

it('scrolls without showing a menu after holding the exposed strip', async () => {
  const { host, terminal, height, offsets } = await open()
  const { hit, x, y } = await exposeBottomStrip(host, terminal)
  dispatchPointTouch(hit, 'pointerdown', x, y)
  dispatchPointTouch(hit, 'pointermove', x, y + height * 2, 1, 800)
  dispatchPointTouch(hit, 'pointerup', x, y + height * 2, 1, 900)
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(offsets.length).toBeGreaterThan(0)
  expect(terminal.element!.querySelector('button')).toBeNull()
})

it('dismisses for an ancestor scroll but ignores an unrelated scrolling log', async () => {
  const { host, touch } = await open()
  const log = document.createElement('div')
  document.body.append(log)
  cleanups.push(() => log.remove())
  const menu = await hold(touch)
  log.dispatchEvent(new Event('scroll'))
  expect(menu.isConnected).toBe(true)
  host.dispatchEvent(new Event('scroll'))
  expect(menu.isConnected).toBe(false)
})

it('leaves touch context menus to the page when disabled', async () => {
  const { canvas, terminal, touch } = await open(undefined, { touchMenu: false })
  terminal.focus()
  expect(touch('pointerdown', 0).defaultPrevented).toBe(false)
  expect(canvas.style.getPropertyValue('-webkit-touch-callout')).toBe('')
  const event = new PointerEvent('contextmenu', {
    pointerType: 'touch',
    bubbles: true,
    cancelable: true,
  })
  canvas.dispatchEvent(event)
  expect(event.defaultPrevented).toBe(false)
})

it('keeps Paste clickable inside a closed shadow root', async () => {
  const wrapper = document.createElement('div')
  wrapper.style.cssText = 'width:360px;height:240px'
  document.body.append(wrapper)
  cleanups.push(() => wrapper.remove())
  const shadow = wrapper.attachShadow({ mode: 'closed' })
  const { host, touch, data } = await open()
  shadow.append(host)
  stubClipboard(async () => 'shadow')
  const menu = await hold(touch, 200, shadow)
  const rect = menu.querySelector('button')!.getBoundingClientRect()
  const box = wrapper.getBoundingClientRect()
  await userEvent.click(wrapper, {
    position: { x: rect.left + rect.width / 2 - box.left, y: rect.top + rect.height / 2 - box.top },
  })
  expect(data).toEqual(['shadow'])
})

it.each([false, true])(
  'scrolls a merged swipe that started before the hold deadline, mouse reporting %s',
  async (tracking) => {
    const { terminal, canvas, touch, height, data, bottom } = await open()
    if (tracking) terminal.write('\x1b[?1000h\x1b[?1006h')
    const down = touch('pointerdown', 0)
    const sample = (y: number, time: number) =>
      pointTouch('pointermove', down.clientX, down.clientY + y, down.pointerId, time)
    const distance = height * 3.25
    const merged = sample(distance, 900)
    Object.defineProperty(merged, 'getCoalescedEvents', {
      value: () => [sample(1, 150), sample(height, 200), sample(distance, 900)],
    })
    canvas.dispatchEvent(merged)
    touch('pointerup', distance, 1, undefined, 920)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(terminal.getSelection()).toBeUndefined()
    expect(terminal.element!.querySelector('button')).toBeNull()
    if (tracking) {
      expect(data.join('')).toBe('\x1b[<64;2;4M\x1b[<64;2;4m'.repeat(3))
      return
    }
    await expect.poll(() => terminal.submittedFrame?.scrollbar.offset).toBe(bottom - 3)
  },
)

it('does not refocus a retiring terminal when a menu control has focus', async () => {
  const { terminal, touch } = await open(undefined, { scrollbar: false })
  terminal.focus()
  const menu = await hold(touch, 200)
  await userEvent.keyboard('{Tab}')
  expect(document.activeElement).toBe(menu.querySelector('button'))
  const focus = vi.spyOn(terminal.textarea!, 'focus')
  terminal.dispose()
  expect(focus).not.toHaveBeenCalled()
  expect(menu.isConnected).toBe(false)
})

it('dismisses the touch controls before the scrollbar consumes a press', async () => {
  const { terminal, touch } = await open()
  const menu = await hold(touch)
  const track = terminal.element!.querySelector<HTMLElement>('[role="scrollbar"]')!
  const { left, top, width } = track.getBoundingClientRect()
  const x = left + width / 2
  dispatchPointTouch(track, 'pointerdown', x, top + 4)
  dispatchPointTouch(track, 'pointerup', x, top + 4)
  expect(document.activeElement).toBe(track)
  expect(menu.isConnected).toBe(false)
})

it.each(['pointerdown', 'keydown'])(
  'dismisses before a sibling stops %s in a closed shadow tree',
  async (type) => {
    const { host, touch } = await open()
    const wrapper = document.createElement('div')
    document.body.append(wrapper)
    cleanups.push(() => wrapper.remove())
    const shadow = wrapper.attachShadow({ mode: 'closed' })
    const button = document.createElement('button')
    shadow.append(host, button)
    button.addEventListener(type, (event) => event.stopPropagation())
    const menu = await hold(touch, 200, shadow)
    const options = { bubbles: true, composed: true }
    const event =
      type === 'keydown'
        ? new KeyboardEvent(type, { ...options, key: 'x' })
        : new PointerEvent(type, options)
    button.dispatchEvent(event)
    expect(menu.isConnected).toBe(false)
  },
)

it.each([1, 1.5])('positions a menu with a custom margin at zoom %s', async (zoom) => {
  const { host, canvas, terminal } = await open(undefined, {
    touchMenu({ element }) {
      element.style.margin = '12px'
      element.style.transform = 'translateX(3px)'
    },
  })
  host.style.zoom = String(zoom)
  const bounds = canvas.getBoundingClientRect()
  const x = bounds.left + 210
  const y = bounds.top + 106
  dispatchPointTouch(canvas, 'pointerdown', x, y)
  dispatchPointTouch(canvas, 'pointerup', x, y, 1, 900)
  await expect.poll(() => terminal.element!.querySelector('button')).toBeTruthy()
  const rect = terminal
    .element!.querySelector('.ghostty-webgpu-touch-menu')!
    .getBoundingClientRect()
  expect(rect.left + rect.width / 2).toBeCloseTo(x, 0)
  expect(rect.bottom).toBeCloseTo(y - 24, 0)
})

it.each(['main', 'worker'])(
  'drops a clipboard read across reset and accepts a fresh paste on %s',
  async (mode) => {
    const pending = deferred<string>()
    const read = vi.fn(async () => 'fresh').mockImplementationOnce(() => pending.promise)
    stubClipboard(read)
    const { terminal, touch, data } = mode === 'main' ? await open() : await openWorker()
    const menu = await hold(touch, 200)
    await userEvent.click(menu.querySelector('button')!)
    expect(read).toHaveBeenCalledOnce()
    await terminal.reset()
    await terminal.write('\x1b[?2004hnew prompt')
    pending.resolve('private')
    await pending.promise
    await terminal.lineCount()
    expect(data).toEqual([])
    await userEvent.click((await hold(touch, 200)).querySelector('button')!)
    await expect.poll(() => data).toEqual(['\x1b[200~fresh\x1b[201~'])
  },
)

it('drops a tap awaiting a link lookup when reset replaces the program', async () => {
  const { terminal, touch, data } = await open(() => {})
  const pending = deferred<void>()
  terminal.registerLinkProvider({
    provideLinks: async () => {
      await pending.promise
      return []
    },
  })
  const reporting = '\x1b[?1000h\x1b[?1006h'
  terminal.write(reporting)
  await expect.poll(() => terminal.hasPendingFrame).toBe(false)
  touch('pointerdown', 0)
  expect(terminal.hasPendingLinkResolution).toBe(true)
  touch('pointerup', 0)
  terminal.reset()
  terminal.write(reporting)
  pending.resolve()
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(data).toEqual([])
})

it.each(['main', 'worker'])(
  'keeps selection and Copy local while input is disabled on %s',
  async (mode) => {
    let disabled = true
    const inputDisabled = () => disabled
    const copySelection = vi.fn()
    const read = vi.fn(async () => 'hidden')
    stubClipboard(read)
    const { terminal, canvas, touch, data, height } =
      mode === 'main'
        ? await open(undefined, { copySelection, inputHooks: { inputDisabled } })
        : await openWorker(copySelection, inputDisabled)
    const textarea = terminal.textarea!
    terminal.focus()
    await terminal.write('\x1b[?1000h\x1b[?1006h')
    await userEvent.keyboard('x')
    textarea.dispatchEvent(new CompositionEvent('compositionstart'))
    textarea.value = '猫'
    textarea.dispatchEvent(
      new InputEvent('input', {
        data: '猫',
        inputType: 'insertCompositionText',
        isComposing: true,
      }),
    )
    textarea.dispatchEvent(new CompositionEvent('compositionend', { data: '猫' }))
    const getData = vi.fn(() => 'hidden')
    const paste = new ClipboardEvent('paste', { cancelable: true })
    Object.defineProperty(paste, 'clipboardData', { value: { getData } })
    textarea.dispatchEvent(paste)
    expect(getData).not.toHaveBeenCalled()
    expect(await terminal.paste('private')).toHaveLength(0)
    expect(await terminal.sendInput('private')).toHaveLength(0)
    touch('pointerdown', 0)
    touch('pointerup', 0)
    canvas.dispatchEvent(
      new WheelEvent('wheel', { deltaY: height, bubbles: true, cancelable: true }),
    )
    await terminal.lineCount()
    expect(data).toEqual([])
    const menu = await hold(touch)
    expect(menu.textContent).toBe('Copy')
    await userEvent.click(menu.querySelector('button')!)
    await expect.poll(() => copySelection.mock.calls).toEqual([['line']])
    expect(read).not.toHaveBeenCalled()
    await terminal.write('\x1b[?1000l\x1b[?1049h\x1b[?1007h')
    touch('pointerdown', 0)
    touch('pointermove', height)
    touch('pointerup', height)
    await terminal.lineCount()
    expect(data).toEqual([])
    disabled = false
    await userEvent.keyboard('y')
    await expect.poll(() => data).toEqual(['y'])
  },
)

it('keeps the input gate when the page handles the keyboard itself', async () => {
  let disabled = true
  const { terminal, data, touch } = await open(undefined, {
    keyboard: false,
    inputHooks: { inputDisabled: () => disabled },
  })
  terminal.write('\x1b[?1000h\x1b[?1006h')
  touch('pointerdown', 0)
  touch('pointerup', 0)
  terminal.sendGeneratedInput({ type: 'text', data: 'private' })
  expect(data).toEqual([])
  disabled = false
  terminal.sendGeneratedInput({ type: 'text', data: 'fresh' })
  expect(data).toEqual(['fresh'])
})

it('keeps the same input target and lets a programmatic key up while disabled', async () => {
  let disabled = false
  const { terminal, data } = await open(undefined, {
    inputHooks: { inputDisabled: () => disabled },
  })
  const connection = terminal.connectInput(() => 'pass')
  const current = connection.capture()
  const key = { code: 'KeyB', composing: false, text: 'b' }
  terminal.write('\x1b[>11u')
  terminal.key({ ...key, action: 'press' })
  disabled = true
  expect(current()).toBe(true)
  expect(connection.disabled).toBe(true)
  expect(terminal.key({ ...key, action: 'repeat' })).toHaveLength(0)
  terminal.key({ ...key, action: 'release' })
  expect(data).toEqual(['\x1b[98u', '\x1b[98;1:3u'])
  terminal.reset()
  expect(current()).toBe(false)
  const next = connection.capture()
  expect(next()).toBe(true)
  connection.dispose()
  expect(next()).toBe(false)
})

it('does not carry an unfinished disabled composition into enabled input', async () => {
  let disabled = true
  const { terminal, data } = await open(undefined, {
    inputHooks: { inputDisabled: () => disabled },
  })
  terminal.focus()
  const field = terminal.textarea!
  field.dispatchEvent(new CompositionEvent('compositionstart'))
  field.value = '私'
  field.dispatchEvent(new CompositionEvent('compositionend', { data: '私' }))
  disabled = false
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(data).toEqual([])
  await userEvent.keyboard('a')
  expect(data).toEqual(['a'])
})

it.each(['reset', 'blur'] as const)(
  'forwards a browser paste only to the original program when the owner calls %s',
  async (action) => {
    const { terminal, data } = await open()
    terminal.focus()
    terminal.connectInput(() => {
      terminal[action]()
      return 'pass'
    })
    const paste = new ClipboardEvent('paste', { cancelable: true })
    Object.defineProperty(paste, 'clipboardData', { value: { getData: () => 'private' } })
    terminal.textarea!.dispatchEvent(paste)
    expect(data).toEqual(action === 'blur' ? ['private'] : [])
  },
)

it('keeps the mouse local and the copy shortcut active in read-only mode', async () => {
  const copy = vi.fn()
  const { terminal, canvas, data } = await open(undefined, {
    copySelection: copy,
    inputHooks: { inputDisabled: () => true },
  })
  terminal.write('\x1b[?1003h\x1b[?1006h')
  const frame = terminal.submittedFrame!
  const bounds = canvas.getBoundingClientRect()
  function pointer(type: string, column: number) {
    canvas.dispatchEvent(
      new PointerEvent(type, {
        pointerType: 'mouse',
        pointerId: 1,
        bubbles: true,
        cancelable: true,
        button: 0,
        buttons: type === 'pointerup' ? 0 : 1,
        clientX: bounds.left + (column + 0.2) * frame.grid.cellWidth,
        clientY: bounds.top + frame.grid.cellHeight / 2,
      }),
    )
  }
  pointer('pointerdown', 0)
  expect(terminal.diagnostics.pointerOwner).toBe('selection')
  pointer('pointermove', 4)
  pointer('pointerup', 4)
  expect(terminal.getSelection()).toContain('line')
  const mac = /mac|iphone|ipad|ipod/iu.test(navigator.platform || navigator.userAgent)
  terminal.textarea!.dispatchEvent(
    new KeyboardEvent('keydown', {
      key: 'c',
      code: 'KeyC',
      ctrlKey: !mac,
      shiftKey: !mac,
      metaKey: mac,
    }),
  )
  await expect.poll(() => copy.mock.calls).toEqual([[terminal.getSelection()]])
  expect(data).toEqual([])
})

it('invalidates a menu action before a dismissal callback can reset into a new program', async () => {
  const read = vi.fn(async () => 'private')
  stubClipboard(read)
  const { terminal, touch, data } = await open(undefined, {
    touchMenu({ signal }) {
      signal.addEventListener('abort', () => terminal.reset(), { once: true })
    },
  })
  const menu = await hold(touch, 200)
  await userEvent.click(menu.querySelector('button')!)
  expect(read).not.toHaveBeenCalled()
  expect(data).toEqual([])
})

it.each(['main', 'worker'])(
  'adjusts both ends of a held sign-in code in a mouse app on %s',
  async (mode) => {
    const copySelection = vi.fn()
    const { terminal, touch, data } =
      mode === 'main' ? await open(undefined, { copySelection }) : await openWorker(copySelection)
    await terminal.write('\x1b[?1049h\x1b[?1000h\x1b[?1006h\x1b[HCode: AB12-CD34 now')
    await expect.poll(() => terminal.visibleLines()[0]?.trimEnd()).toBe('Code: AB12-CD34 now')
    const width = terminal.submittedFrame!.grid.cellWidth
    const menu = await hold(touch, width * 10.5)
    expect(await terminal.getSelection()).toBe('AB12-CD34')
    const grips = () => menu.querySelectorAll<HTMLElement>('.ghostty-webgpu-selection-handle')
    await expect.poll(() => grips().length).toBe(2)
    function adjust(index: number, columns: number) {
      const grip = grips()[index]!
      const box = grip.getBoundingClientRect()
      const x = box.left + box.width / 2
      const y = box.top + box.height / 2
      dispatchPointTouch(grip, 'pointerdown', x, y)
      dispatchPointTouch(grip, 'pointermove', x + width * columns, y)
      dispatchPointTouch(grip, 'pointerup', x + width * columns, y)
    }
    adjust(0, 5)
    await expect.poll(() => terminal.getSelection()).toBe('CD34')
    await expect.poll(() => terminal.submittedFrame?.selection?.start.x).toBe(11)
    adjust(1, 4)
    await expect.poll(() => terminal.getSelection()).toBe('CD34 now')
    await userEvent.click(menu.querySelector('button')!)
    await expect.poll(() => copySelection.mock.calls).toEqual([['CD34 now']])
    expect(data).toEqual([])
    expect(menu.isConnected).toBe(false)
  },
)
