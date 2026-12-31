import { afterEach, expect, expectTypeOf, it, vi } from 'vitest'
import {
  Terminal,
  fitTerminalFont,
  type GhosttyWebGpuTerminalOptions,
  type GhosttyWebGpuTerminalResizeEvent as Size,
} from '../../../dist/index.js'
import type { WorkerTerminalOptions } from '../../../dist/worker/index.js'

const cleanup: Array<() => void> = []
const grid = { columns: 20, rows: 4, cellWidth: 7, cellHeight: 15 }
const decoder = new TextDecoder()

afterEach(() => {
  vi.useRealTimers()
  while (cleanup.length) cleanup.pop()!()
})

function host(doc = document, width = 410) {
  const root = doc.createElement('div')
  root.style.cssText = 'width:' + width + 'px;height:200px;position:relative'
  doc.body.append(root)
  cleanup.push(() => root.remove())
  return root
}

function destination() {
  const iframe = document.createElement('iframe')
  iframe.style.cssText = 'width:640px;height:320px'
  document.body.append(iframe)
  cleanup.push(() => iframe.remove())
  return host(iframe.contentDocument!, 510)
}

async function create(options: GhosttyWebGpuTerminalOptions) {
  const terminal = await Terminal.create({
    rendererMode: 'canvas2d-fill-text',
    appearance: { grid, cursor: { blink: false } },
    scrollbar: false,
    ...options,
  })
  cleanup.push(() => terminal.dispose())
  return terminal
}

function capacity(view: Terminal, root: HTMLElement, ratio = 1) {
  const font = fitTerminalFont(root.ownerDocument, view.appearance.font, ratio)
  return {
    cols: Math.floor(root.clientWidth / font.cssCellWidth),
    rows: Math.floor(root.clientHeight / font.cssCellHeight),
  }
}

function reports(view: Terminal) {
  const data: string[] = []
  view.onData(({ bytes, origin }) => data.push(origin + ' ' + decoder.decode(bytes)))
  return data
}

it('proposes once when open, accepts synchronously, and never echoes an applied grid', async () => {
  expectTypeOf<WorkerTerminalOptions['autoFit']>().toEqualTypeOf<boolean | undefined>()
  const root = host()
  const offered: Size[] = []
  const accepted: Size[] = []
  let nested: ReturnType<Terminal['prepareSurface']> | undefined
  const view: Terminal = await create({
    fitEnvironment: { getPixelRatio: () => 1 },
    autoFit(size) {
      offered.push(size)
      if (offered.length > 1) return
      view.setAppearance({ grid: { columns: size.cols, rows: size.rows } })
      nested = view.prepareSurface()
    },
  })
  view.onResize((size) => accepted.push(size))
  await view.open(root)
  const first = capacity(view, root)
  expect(offered).toEqual([first])
  expect(accepted).toEqual([first])
  expect(await nested).toBe('ready')
  view.setAppearance({ grid })
  root.style.width = '290px'
  await expect.poll(() => offered.length).toBe(2)
  expect(await view.prepareSurface()).toBe('ready')
  expect(offered).toEqual([first, capacity(view, root)])
  expect(accepted).toEqual([first, { cols: grid.columns, rows: grid.rows }])
  expect(view.geometry()).toMatchObject(grid)
  expect(view.submittedFrame?.grid).toMatchObject({ columns: grid.columns, rows: grid.rows })
})

it('preserves held native state and size reports through declined fits until explicit acceptance', async () => {
  const source = await create({ autoFit: false })
  await source.open(host())
  source.write('\x1b[?2048h\x1b[?2026hpartial')
  const state = source.serializeState()
  const offered: Size[] = []
  let ratio = 1
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const view = await create({
    state,
    appearance: { font: { size: 21 } },
    autoFit: (size) => offered.push(size),
    fitEnvironment: { getPixelRatio: () => ratio },
  })
  const output = reports(view)
  const root = host()
  const before = view.geometry()
  await view.open(root)
  expect(offered).toEqual([capacity(view, root)])
  expect(view.geometry()).toEqual(before)
  expect(view.submittedFrame).toBeUndefined()
  view.write('\x1b[?2026$p\x1b[?2048$p\x1b[16t')
  expect(output).toEqual(['reply \x1b[?2026;1$y', 'reply \x1b[?2048;1$y', 'reply \x1b[6;15;7t'])
  output.length = 0
  root.style.width = '520px'
  ratio = 2
  view.setFont({ size: 23 })
  const prepared = view.prepareSurface()
  expect(offered.at(-1)).toEqual(capacity(view, root, ratio))
  expect(view.geometry()).toMatchObject(grid)
  expect(view.submittedFrame).toBeUndefined()
  expect(output).toEqual([])
  view.write(' done\x1b[?2026l')
  vi.useRealTimers()
  expect(await prepared).toBe('ready')
  expect(view.visibleLines()[0]?.trimEnd()).toBe('partial done')
  expect(view.submittedFrame?.grid).toMatchObject({ columns: 20, rows: 4, pixelRatio: 2 })
  expect(view.canvas!.width).toBe(grid.columns * view.submittedFrame!.font.deviceCellWidth)
  expect(output).toEqual([])
  const { cols, rows } = offered.at(-1)!
  view.setAppearance({ grid: { columns: cols, rows } })
  expect(view.geometry()).toMatchObject({ ...grid, columns: cols, rows })
  view.write('\x1b[18t')
  expect(output).toEqual([
    'reply \x1b[48;' + rows + ';' + cols + ';' + rows * 15 + ';' + cols * 7 + 't',
    'reply \x1b[8;' + rows + ';' + cols + 't',
  ])
})

it('moves one session, skips staging dimensions, and offers the final size for each binding', async () => {
  const first = host()
  const second = destination()
  const offered: Size[] = []
  const ratio = 2
  Object.defineProperty(second.ownerDocument.defaultView!, 'devicePixelRatio', { value: ratio })
  let subscriptions = 0
  const view = await create({
    autoFit: (size) => offered.push(size),
    fitEnvironment: {
      subscribePixelRatio() {
        subscriptions++
        return () => {
          subscriptions--
        }
      },
    },
  })
  const output = reports(view)
  await view.open(first)
  const original = capacity(view, first, window.devicePixelRatio)
  view.write('\x1b[?2048h\x1b[?1049h\x1b[Hlive')
  view.write(Uint8Array.of(0xe7, 0x95))
  output.length = 0
  const before = view.geometry()
  const oldField = view.textarea
  await view.moveTo(second)
  expect(offered).toEqual([original])
  expect(view.element?.inert).toBe(true)
  expect(view.geometry()).toEqual(before)
  second.style.width = '297px'
  expect(await view.prepareSurface()).toBe('ready')
  expect(await view.prepareSurface()).toBe('ready')
  const final = capacity(view, second, ratio)
  expect(offered).toEqual([original, final])
  expect(subscriptions).toBe(1)
  expect(view.submittedFrame?.grid).toMatchObject({ columns: 20, rows: 4, pixelRatio: 2 })
  expect(view.canvas!.height).toBe(grid.rows * view.submittedFrame!.font.deviceCellHeight)
  expect(oldField!.isConnected).toBe(false)
  expect(view.geometry()).toEqual(before)
  expect(view.inputModes.alternateScreen).toBe(true)
  view.write(Uint8Array.of(0x8c))
  expect(view.readLines(0, 1)[0]?.text).toBe('live界')
  const font = fitTerminalFont(document, view.appearance.font, window.devicePixelRatio)
  first.style.width = Math.ceil(final.cols * font.cssCellWidth) + 'px'
  first.style.height = Math.ceil(final.rows * font.cssCellHeight) + 'px'
  await view.moveTo(first)
  expect(await view.prepareSurface()).toBe('ready')
  expect(offered).toEqual([original, final, final])
  expect(output).toEqual([])
  view.dispose()
  expect(subscriptions).toBe(0)
})

it('keeps the original controller after cancellation, a held move and allocation rollback', async () => {
  const first = host()
  const second = destination()
  const offered: Size[] = []
  let fail = false
  const view = await create({
    autoFit: (size) => offered.push(size),
    fitEnvironment: {
      getPixelRatio() {
        if (fail && second.firstChild) throw new Error('destination measurement failed')
        return 1
      },
    },
  })
  await view.open(first)
  const original = capacity(view, first)
  const abort = new AbortController()
  const move = view.moveTo(second, { signal: abort.signal })
  abort.abort()
  await expect(move).rejects.toThrow()
  view.write('\x1b[?2026h')
  await expect(view.moveTo(second)).rejects.toThrow('busy')
  view.write('\x1b[?2026l')
  fail = true
  await expect(view.moveTo(second)).rejects.toThrow('destination measurement failed')
  expect(second.childElementCount).toBe(0)
  expect(view.element?.parentElement).toBe(first)
  expect(offered).toEqual([original])
  first.style.width = '230px'
  expect(await view.prepareSurface()).toBe('ready')
  expect(offered).toEqual([original, capacity(view, first)])
  expect(view.geometry()).toMatchObject(grid)
})

it('delays a zero-area offer and leaves queued output untouched when only the fit changes', async () => {
  const root = host(document, 0)
  const offered: Size[] = []
  let measure!: () => void
  const view = await create({
    autoFit: (size) => offered.push(size),
    fitEnvironment: {
      getPixelRatio: () => 1,
      createResizeObserver(callback) {
        measure = callback
        return { observe() {}, disconnect() {} }
      },
    },
  })
  await view.open(root)
  expect(offered).toEqual([])
  const before = view.geometry()
  const write = view.writeBatched('queued')
  root.style.width = '310px'
  measure()
  measure()
  expect(view.pendingWriteBytes).toBe(6)
  expect(view.geometry()).toEqual(before)
  expect(offered).toEqual([capacity(view, root)])
  await write
  expect(view.readLines(0, 1)[0]?.text).toBe('queued')
  view.dispose()
  root.style.width = '240px'
  measure()
  expect(offered).toHaveLength(1)
})

it('offers only a successfully prepared destination and accepts from that callback', async () => {
  const first = host()
  const second = destination()
  const sizes: Size[] = []
  const view: Terminal = await create({
    fitEnvironment: { getPixelRatio: () => 1 },
    autoFit(size) {
      sizes.push(size)
      if (sizes.length === 2) view.setAppearance({ grid: { columns: size.cols, rows: size.rows } })
    },
  })
  await view.open(first)
  await view.moveTo(second)
  second.hidden = true
  const cancelled = view.prepareSurface()
  view.releaseSurface()
  expect(await cancelled).toBe('cancelled')
  expect(sizes).toHaveLength(1)
  second.hidden = false
  second.style.width = '255px'
  expect(await view.prepareSurface()).toBe('ready')
  expect(sizes).toEqual([capacity(view, first), capacity(view, second)])
  expect(view.geometry()).toMatchObject({ ...grid, columns: sizes[1]!.cols, rows: sizes[1]!.rows })
  expect(view.submittedFrame?.grid.columns).toBe(sizes[1]!.cols)
  expect(sizes).toHaveLength(2)
})

it('rolls back a staged draw when the receiving host disappears', async () => {
  const first = host()
  const second = destination()
  let samples = 0
  const offered: Size[] = []
  const view = await create({
    autoFit: (size) => offered.push(size),
    fitEnvironment: {
      getPixelRatio() {
        if (second.firstChild && ++samples === 2) queueMicrotask(() => second.remove())
        return 1
      },
    },
  })
  await view.open(first)
  view.write('source')
  expect(await view.prepareSurface()).toBe('ready')
  const original = view.element
  const before = view.geometry()
  await expect(view.moveTo(second)).rejects.toThrow()
  expect(view.element).toBe(original)
  expect(view.geometry()).toEqual(before)
  expect(await view.prepareSurface()).toBe('ready')
  expect(view.visibleLines()[0]?.trimEnd()).toBe('source')
  expect(offered).toEqual([capacity(view, first)])
})

it('reports callback failure, deduplicates denied fits and uses the last open layout', async () => {
  const root = host()
  const failure = new Error('declined')
  const errors: unknown[] = []
  const sizes: Size[] = []
  const view = await create({
    autoFit(size) {
      sizes.push(size)
      if (sizes.length === 1) throw failure
    },
    fitEnvironment: { getPixelRatio: () => 1 },
  })
  view.on('error', ({ cause }) => errors.push(cause))
  view.on('open', () => {
    root.style.width = '225px'
  })
  await view.open(root)
  expect(errors).toEqual([failure])
  expect(sizes).toEqual([capacity(view, root)])
  expect(await view.prepareSurface()).toBe('ready')
  expect(sizes).toHaveLength(1)
  root.style.width = '325px'
  expect(await view.prepareSurface()).toBe('ready')
  expect(sizes).toHaveLength(2)
  expect(view.geometry()).toMatchObject(grid)
})

it.each([false, true])(
  'tracks live DPR on a fixed grid with renderWhenOffscreen %s',
  async (renderWhenOffscreen) => {
    const listeners = new Set<() => void>()
    const environment = {
      ratio: 1,
      getPixelRatio() {
        return this.ratio
      },
      subscribePixelRatio(notify: () => void) {
        listeners.add(notify)
        return () => listeners.delete(notify)
      },
    }
    const view = await create({ autoFit: false, renderWhenOffscreen, fitEnvironment: environment })
    await view.open(host())
    await expect.poll(() => view.submittedFrame?.grid.pixelRatio).toBe(1)
    for (const notify of listeners) notify()
    expect(view.geometry()).toMatchObject(grid)

    environment.ratio = 2
    for (const notify of listeners) notify()
    view.write('done')
    await expect.poll(() => view.visibleLines()[0]?.trimEnd()).toBe('done')
    const font = fitTerminalFont(document, view.appearance.font, environment.ratio)
    const expected = {
      columns: grid.columns,
      rows: grid.rows,
      cellWidth: font.cssCellWidth,
      cellHeight: font.cssCellHeight,
      pixelRatio: environment.ratio,
    }
    expect(view.appearance.grid).toMatchObject(expected)
    expect(view.submittedFrame?.grid).toMatchObject(expected)
    expect(view.canvas!.width).toBe(grid.columns * font.deviceCellWidth)
    expect(view.canvas!.height).toBe(grid.rows * font.deviceCellHeight)
    expect(listeners.size).toBe(1)
    view.dispose()
    expect(listeners.size).toBe(0)
  },
)

it.each(['open', 'subscribe'])(
  'rechecks fixed-grid DPR during %s without replacing explicit cells',
  async (when) => {
    let ratio = 1
    const view = await create({
      autoFit: false,
      fitEnvironment: {
        getPixelRatio: () => ratio,
        subscribePixelRatio(notify) {
          if (when === 'open') return () => {}
          ratio = 2
          notify()
          return () => {}
        },
      },
    })
    const opened = view.open(host())
    if (when === 'open') ratio = 2
    await opened
    expect(view.appearance.grid).toMatchObject({ ...grid, pixelRatio: 2 })
    await expect.poll(() => view.submittedFrame?.grid.pixelRatio).toBe(2)
  },
)

it('releases a fixed-grid DPR subscription if setup disposes the terminal', async () => {
  const unsubscribe = vi.fn()
  const view: Terminal = await create({
    autoFit: false,
    fitEnvironment: {
      subscribePixelRatio() {
        view.dispose()
        return unsubscribe
      },
    },
  })
  await expect(view.open(host())).rejects.toMatchObject({ name: 'AbortError' })
  expect(unsubscribe).toHaveBeenCalledTimes(1)
})

it('tracks fixed-grid DPR changes in the window that owns the canvas', async () => {
  const parent = destination()
  const owner = parent.ownerDocument.defaultView!
  let ratio = 1
  Object.defineProperty(owner, 'devicePixelRatio', { get: () => ratio })
  const view = await create({ autoFit: false })
  await view.open(parent)
  await expect.poll(() => view.submittedFrame?.grid.pixelRatio).toBe(1)
  ratio = 2
  owner.dispatchEvent(new Event('resize'))
  view.write('done')
  await expect.poll(() => view.visibleLines()[0]?.trimEnd()).toBe('done')
  expect(view.submittedFrame?.grid.pixelRatio).toBe(2)
})

it('keeps fixed grids immovable and rejects proposals with a custom factory', async () => {
  const fixed = await create({ autoFit: false })
  await fixed.open(host())
  await expect(fixed.moveTo(destination())).rejects.toThrow('auto-fit')
  await expect(
    create({
      autoFit: () => {},
      rendererFactory: async () => {
        throw new Error('unreachable')
      },
    }),
  ).rejects.toThrow('built-in')
})

it('accounts for local padding and scrollbar and permits disposal from the first offer', async () => {
  const root = host()
  const sizes: Size[] = []
  const view: Terminal = await create({
    padding: 4,
    scrollbar: { width: 10 },
    fitEnvironment: { getPixelRatio: () => 1 },
    autoFit(size) {
      sizes.push(size)
      view.dispose()
    },
  })
  const font = fitTerminalFont(document, view.appearance.font, 1)
  await view.open(root)
  expect(sizes).toEqual([
    {
      cols: Math.floor((root.clientWidth - 18) / font.cssCellWidth),
      rows: Math.floor((root.clientHeight - 8) / font.cssCellHeight),
    },
  ])
  expect(view.lifecycle).toBe('disposed')
  expect(root.childElementCount).toBe(0)
})

const destinationChanges = ['detached', 'hidden', 'resized'].flatMap((change) =>
  [false, true].map((overlap) => ({ change, overlap })),
)

it.each(destinationChanges)(
  'rechecks a $change destination before delivering its first offer, overlap $overlap',
  async ({ change, overlap }) => {
    const first = host()
    const second = destination()
    const sizes: Size[] = []
    const view = await create({
      autoFit: (size) => sizes.push(size),
      fitEnvironment: { getPixelRatio: () => 1 },
    })
    await view.open(first)
    await view.moveTo(second)
    const ready = Promise.resolve(view.prepareSurface())
    if (overlap) expect(view.prepareSurface()).toBe(ready)
    if (change === 'detached') {
      second.remove()
      await expect(ready).rejects.toThrow('removed')
      expect(sizes).toEqual([capacity(view, first)])
      return
    }
    if (change === 'hidden') {
      second.hidden = true
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
      expect(sizes).toEqual([capacity(view, first)])
      second.hidden = false
    }
    second.style.width = '259px'
    expect(await ready).toBe('ready')
    expect(sizes).toEqual([capacity(view, first), capacity(view, second)])
  },
)

it.each([false, true])(
  'cancels before a destination offer when validation releases the backing, overlap %s',
  async (overlap) => {
    const first = host()
    const second = destination()
    const sizes: Size[] = []
    let cancel = () => {}
    const view = await create({
      autoFit: (size) => sizes.push(size),
      fitEnvironment: {
        getPixelRatio() {
          cancel()
          return 1
        },
      },
    })
    await view.open(first)
    await view.moveTo(second)
    const frame = view.onFrame(() => {
      frame.dispose()
      cancel = () => {
        cancel = () => {}
        view.releaseSurface()
      }
    })

    const prepared = view.prepareSurface()
    if (overlap) expect(view.prepareSurface()).toBe(prepared)
    expect(await prepared).toBe('cancelled')
    expect(view.canvas!.width).toBe(0)
    expect(view.element!.inert).toBe(true)
    expect(sizes).toEqual([capacity(view, first)])

    expect(await view.prepareSurface()).toBe('ready')
    expect(sizes).toEqual([capacity(view, first), capacity(view, second)])
    expect(view.canvas!.width).toBeGreaterThan(0)
    expect(view.element!.inert).toBe(false)
  },
)

async function waitForClipping(root: HTMLElement) {
  await new Promise<void>((resolve) => {
    const win = root.ownerDocument.defaultView!
    const observer = new win.IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting === false) win.requestAnimationFrame(() => resolve())
    })
    cleanup.push(() => observer.disconnect())
    observer.observe(root)
  })
}

it.each([false, true])(
  'paints the accepted grid before the first clipped destination preparation completes, nested %s',
  async (nested) => {
    const first = host()
    const second = destination()
    second.style.position = 'absolute'
    second.style.top = '1200px'
    let again: ReturnType<Terminal['prepareSurface']> | undefined
    const offers: Size[] = []
    const view: Terminal = await create({
      fitEnvironment: { getPixelRatio: () => 1 },
      autoFit(size) {
        offers.push(size)
        if (offers.length !== 2) return
        view.setAppearance({ grid: { columns: size.cols, rows: size.rows } })
        if (nested) again = view.prepareSurface()
      },
    })
    await view.open(first)
    view.write('\x1b[?25l\x1b[48;2;17;77;227m\x1b[2J\x1b[Hbefore')
    await view.moveTo(second)
    await waitForClipping(view.element!)
    view.write(' clipped')
    expect(view.hasPendingFrame).toBe(false)
    const target = capacity(view, second)
    expect(await view.prepareSurface()).toBe('ready')
    expect(offers).toEqual([capacity(view, first), target])
    const canvas = view.canvas!
    const copy = document.createElement('canvas')
    const ctx = copy.getContext('2d')!
    ctx.drawImage(canvas, 0, 0)
    expect(Array.from(ctx.getImageData(110, 45, 1, 1).data)).toEqual([17, 77, 227, 255])
    expect(view.submittedFrame?.grid).toMatchObject({ columns: target.cols, rows: target.rows })
    expect(view.submittedFrame?.nativeRevision).toBe(view.geometry().revision)
    expect(view.element?.inert).toBe(false)
    if (nested) expect(await again).toBe('ready')
    expect(offers).toHaveLength(2)
  },
)

function pointer(view: Terminal, type: string, x: number, y: number, shiftKey = false) {
  const canvas = view.canvas!
  const bounds = canvas.getBoundingClientRect()
  const { grid: local, padding } = view.submittedFrame!
  canvas.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      pointerId: 1,
      pointerType: 'mouse',
      button: type === 'pointermove' ? -1 : 0,
      buttons: type === 'pointerup' ? 0 : 1,
      clientX: bounds.left + padding.left + x * local.cellWidth,
      clientY: bounds.top + padding.top + y * local.cellHeight,
      shiftKey,
    }),
  )
}

it('maps pixel reports into the queried native dimensions without changing cell reports or selection', async () => {
  const view = await create({
    autoFit: () => {},
    padding: 4,
    fitEnvironment: { getPixelRatio: () => 2 },
  })
  const output = reports(view)
  await view.open(host())
  view.write('0123456789abcdefghij\x1b[?1000h\x1b[?1016h\x1b[14t\x1b[16t')
  expect(await view.prepareSurface()).toBe('ready')
  expect(output).toEqual(['reply \x1b[4;60;140t', 'reply \x1b[6;15;7t'])
  output.length = 0
  pointer(view, 'pointerdown', 15, 3)
  pointer(view, 'pointerup', 15, 3)
  expect(output).toEqual(['input \x1b[<0;105;45M', 'input \x1b[<0;105;45m'])
  output.length = 0
  view.setAppearance({ grid: { pixelRatio: 2 } })
  view.write('\x1b[14t\x1b[16t')
  expect(await view.prepareSurface()).toBe('ready')
  expect(output).toEqual(['reply \x1b[4;120;280t', 'reply \x1b[6;30;14t'])
  output.length = 0
  pointer(view, 'pointerdown', 15, 3)
  pointer(view, 'pointerup', 15, 3)
  expect(output).toEqual(['input \x1b[<0;210;90M', 'input \x1b[<0;210;90m'])
  output.length = 0
  view.write('\x1b[?1006h')
  pointer(view, 'pointerdown', 15.25, 3.25)
  pointer(view, 'pointerup', 15.25, 3.25)
  expect(output).toEqual(['input \x1b[<0;16;4M', 'input \x1b[<0;16;4m'])
  pointer(view, 'pointerdown', 10.1, 0.5, true)
  pointer(view, 'pointermove', 13.9, 0.5, true)
  pointer(view, 'pointerup', 13.9, 0.5, true)
  expect(view.getSelection()).toBe('abcd')
})
