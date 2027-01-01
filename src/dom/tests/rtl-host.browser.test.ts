import { expect, it, onTestFinished, vi } from 'vitest'
import { paintTerminalViewport, Terminal } from '../../../dist/index.js'
import { DomTerminalRenderer } from '../../../dist/render/dom/renderer.js'
import type { GhosttyWebGpuTerminalOptions } from '../../../dist/index.js'

type Direction = 'ltr' | 'rtl'

const grid = { columns: 20, rows: 4 }
const padding = { bottom: 3, left: 7, right: 11, top: 5 }
const text = '(a[1] < b) link!'

function container(direction: Direction) {
  const host = document.createElement('div')
  host.style.cssText = `width:417px;height:160px;direction:${direction}`
  document.body.append(host)
  onTestFinished(() => host.remove())
  return host
}

async function open(host: HTMLElement, options: GhosttyWebGpuTerminalOptions = {}) {
  const terminal = await Terminal.create({
    autoFit: false,
    padding,
    rendererMode: 'canvas2d-fill-text',
    appearance: { cursor: { blink: false }, grid },
    ...options,
  })
  onTestFinished(() => terminal.dispose())
  await terminal.open(host)
  terminal.write(`\x1b[?25l${text}`)
  await expect.poll(() => terminal.visibleLines()[0]?.trimEnd()).toBe(text)
  return terminal
}

/** Left and right edges in cells from the grid's first column. */
function columns(terminal: Terminal, element: Element) {
  const bounds = terminal.canvas!.getBoundingClientRect()
  const { grid: cells, padding: inset } = terminal.submittedFrame!
  const box = element.getBoundingClientRect()
  const column = (x: number) => (x - bounds.left - inset.left) / cells.cellWidth
  return { left: column(box.left), right: column(box.right) }
}

function pointer(terminal: Terminal, type: string, column: number, buttons = 0) {
  const canvas = terminal.canvas!
  const bounds = canvas.getBoundingClientRect()
  const { grid: cells, padding: inset } = terminal.submittedFrame!
  canvas.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      buttons,
      clientX: bounds.left + inset.left + (column + 0.5) * cells.cellWidth,
      clientY: bounds.top + inset.top + 0.5 * cells.cellHeight,
      pointerId: 1,
    }),
  )
}

function pixels(canvas: HTMLCanvasElement) {
  const copy = new OffscreenCanvas(canvas.width, canvas.height).getContext('2d')!
  copy.drawImage(canvas, 0, 0)
  return copy.getImageData(0, 0, canvas.width, canvas.height).data
}

it.each(['ltr', 'rtl'] as const)(
  'places input and overlays on the cells in a %s host',
  async (direction) => {
    const host = container(direction)
    const terminal = await open(host)
    const root = terminal.element!
    expect(terminal.canvas!.getBoundingClientRect().left).toBe(host.getBoundingClientRect().left)

    terminal.focus()
    terminal.write('\x1b[2;4H')
    await expect.poll(() => terminal.submittedFrame?.cursor.viewport?.x).toBe(3)
    const textarea = terminal.textarea!
    expect(columns(terminal, textarea).left).toBeCloseTo(3, 1)
    textarea.dispatchEvent(new CompositionEvent('compositionstart'))
    textarea.value = 'ni'
    textarea.dispatchEvent(
      new InputEvent('input', {
        data: 'ni',
        inputType: 'insertCompositionText',
        isComposing: true,
      }),
    )
    const overlay = root.querySelector('.ghostty-webgpu-composition')!
    expect(columns(terminal, overlay).left).toBeCloseTo(3, 1)
    textarea.dispatchEvent(new CompositionEvent('compositionend', { data: 'ni' }))

    terminal.registerLinkProvider({
      provideLinks: (_line, row) =>
        row === 0 ? [{ range: { start: 11, end: 14 }, activate() {} }] : [],
    })
    expect(await terminal.focusNextLink()).toBe(true)
    const link = columns(terminal, root.querySelector('[role="link"]')!)
    expect(link.left).toBeCloseTo(11, 1)
    expect(link.right).toBeCloseTo(15, 1)

    terminal.search('link')
    await expect.poll(() => root.querySelector('[data-ghostty-search]')).not.toBeNull()
    const marks = columns(terminal, root.querySelector('[data-ghostty-search]')!)
    expect(marks.left).toBeCloseTo(0, 1)
    expect(marks.right).toBeCloseTo(grid.columns, 1)

    pointer(terminal, 'pointerdown', 11, 1)
    pointer(terminal, 'pointermove', 14, 1)
    pointer(terminal, 'pointerup', 14)
    expect(terminal.getSelection()).toMatch(/^link?$/)
  },
)

it('keeps the fitted grid and the scrollbar apart in a right-to-left host', async () => {
  const host = container('rtl')
  const terminal = await open(host, { autoFit: true, scrollbar: { width: 14 } })
  const bounds = host.getBoundingClientRect()
  const canvas = terminal.canvas!.getBoundingClientRect()
  const bar = terminal.element!.querySelector('.ghostty-webgpu-scrollbar')!.getBoundingClientRect()
  expect(canvas.left).toBe(bounds.left)
  expect(bar.right).toBe(bounds.right)
  expect(canvas.right).toBeLessThanOrEqual(bar.left)
})

it('places DOM rows on the cells in a right-to-left host', async () => {
  const host = container('rtl')
  const terminal = await open(host, {
    rendererMode: undefined,
    rendererFactory: (options) => DomTerminalRenderer.create(options),
  })
  expect(terminal.canvas!.getBoundingClientRect().left).toBe(host.getBoundingClientRect().left)
  const frame = columns(terminal, terminal.element!.querySelector('.ghostty-webgpu-frame')!)
  expect(frame.left).toBeCloseTo(0, 1)
  expect(frame.right).toBeCloseTo(grid.columns, 1)
})

it('draws the same text in both host directions', async () => {
  const drawn = []
  for (const direction of ['ltr', 'rtl'] as const) {
    const terminal = await open(container(direction))
    drawn.push(pixels(terminal.canvas!))
  }
  expect(drawn[1]).toEqual(drawn[0])
})

it('paints a saved viewport where the grid will be in both host directions', async () => {
  const source = container('ltr')
  const terminal = await open(source)
  const saved = terminal.captureViewport()!
  const drawn = []
  for (const direction of ['ltr', 'rtl'] as const) {
    const host = container(direction)
    expect(paintTerminalViewport(host, saved)).toBeDefined()
    const canvas = host.querySelector('canvas')!
    expect(canvas.getBoundingClientRect().left).toBe(host.getBoundingClientRect().left)
    drawn.push(pixels(canvas))
  }
  expect(drawn[1]).toEqual(drawn[0])
})

/** Canvas edges in CSS pixels from the left edge of its host. */
function edges(host: HTMLElement) {
  const origin = host.getBoundingClientRect().left
  const box = host.querySelector('canvas')!.getBoundingClientRect()
  return { left: box.left - origin, right: box.right - origin }
}

it.each(['ltr', 'rtl'] as const)(
  'keeps a saved canvas on the live one when padding overflows a %s host',
  async (direction) => {
    const live = container(direction)
    live.style.overflow = 'hidden'
    const terminal = await open(live)
    const width = terminal.canvas!.getBoundingClientRect().width
    // Room for the cells, but not for all of the padding beside them.
    live.style.width = `${width - 10}px`
    expect(edges(live)).toEqual({ left: 0, right: width })
    const host = container(direction)
    host.style.overflow = 'hidden'
    host.style.width = live.style.width
    expect(paintTerminalViewport(host, terminal.captureViewport()!)).toBeDefined()
    expect(edges(host)).toEqual(edges(live))
  },
)

it('keeps a saved canvas on the live one when the host turns right-to-left', async () => {
  const live = container('ltr')
  const terminal = await open(live)
  const host = container('ltr')
  expect(paintTerminalViewport(host, terminal.captureViewport()!)).toBeDefined()
  const before = edges(live)
  expect(edges(host)).toEqual(before)
  for (const element of [live, host]) {
    element.style.direction = 'rtl'
    // WebKit moves the blocks inside only when it lays the host out again.
    element.style.display = 'none'
    expect(element.offsetWidth).toBe(0)
    element.style.display = ''
  }
  expect(edges(live)).toEqual(before)
  expect(edges(host)).toEqual(before)
})

it('leaves nothing of a saved viewport in the host after disposal or a failed paint', async () => {
  const terminal = await open(container('ltr'))
  const saved = terminal.captureViewport()!
  const host = container('rtl')
  const view = paintTerminalViewport(host, saved)
  expect(host.childNodes).toHaveLength(1)
  view!.dispose()
  expect(host.childNodes).toHaveLength(0)

  let attached = 0
  const draw = vi.spyOn(CanvasRenderingContext2D.prototype, 'fillText').mockImplementation(() => {
    attached = host.childNodes.length
    throw new Error('paint failed')
  })
  onTestFinished(() => draw.mockRestore())
  expect(() => paintTerminalViewport(host, saved)).toThrow('paint failed')
  expect(attached).toBe(1)
  expect(host.childNodes).toHaveLength(0)
})
