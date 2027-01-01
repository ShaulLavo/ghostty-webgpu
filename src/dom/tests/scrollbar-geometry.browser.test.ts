import { expect, it } from 'vitest'
import { Terminal } from '../../../dist/index.js'
import { createTerminalScrollbar } from '../scrollbar.js'

it('aligns fractional thumb heights with the track ends through parent resizes', () => {
  const root = document.createElement('div')
  root.style.cssText = 'position:relative;width:48px;height:264px'
  document.body.append(root)
  const scrollbar = createTerminalScrollbar({
    root,
    snapshot: { length: 8, offset: 92, total: 100 },
    actions: { scrollBy() {}, scrollToBottom() {}, scrollToRow() {}, scrollToTop() {} },
  })
  try {
    scrollbar.notifyActivity()
    for (const height of [264, 265, 300, 123.5]) {
      root.style.height = `${height}px`
      scrollbar.update({ length: 8, offset: 92, total: 100 })
      const track = scrollbar.element.getBoundingClientRect()
      expect(scrollbar.thumb.getBoundingClientRect().bottom).toBeCloseTo(track.bottom, 1)
      scrollbar.update({ length: 8, offset: 0, total: 100 })
      expect(scrollbar.thumb.getBoundingClientRect().top).toBeCloseTo(track.top, 1)
    }
  } finally {
    scrollbar.dispose()
    root.remove()
  }
})

it('leaves the last column to the program until there is history to scroll', async () => {
  const host = document.createElement('div')
  host.style.cssText = 'width:640px;height:200px'
  document.body.append(host)
  const terminal = await Terminal.create({
    autoFit: false,
    rendererMode: 'canvas2d-fill-text',
    appearance: { grid: { columns: 16, rows: 4 }, cursor: { blink: false } },
  })
  try {
    await terminal.open(host)
    await expect.poll(() => terminal.submittedFrame).toBeDefined()
    const data: string[] = []
    terminal.onData(({ bytes }) => data.push(new TextDecoder().decode(bytes)))
    const bounds = terminal.canvas!.getBoundingClientRect()
    const { cellWidth, cellHeight } = terminal.submittedFrame!.grid
    const clientY = bounds.top + cellHeight / 2
    const press = (clientX: number) => {
      const target = document.elementFromPoint(clientX, clientY)!
      for (const type of ['pointerdown', 'pointerup'])
        target.dispatchEvent(
          new PointerEvent(type, {
            bubbles: true,
            cancelable: true,
            pointerId: 1,
            pointerType: 'mouse',
            button: 0,
            buttons: type === 'pointerdown' ? 1 : 0,
            clientX,
            clientY,
          }),
        )
    }
    const lastColumn = bounds.left + 15.5 * cellWidth
    const report = ['\x1b[<0;16;1M', '\x1b[<0;16;1m']
    const gutter = bounds.right + 6
    terminal.write('\x1b[?1000h\x1b[?1006h')

    host.style.width = `${bounds.width + 12}px`
    press(gutter)
    expect(data).toEqual([])
    host.style.width = `${bounds.width}px`
    press(lastColumn)
    expect(data.splice(0)).toEqual(report)

    terminal.write('1\r\n2\r\n3\r\n4\r\n5')
    await expect.poll(() => terminal.submittedFrame?.scrollbar.total).toBe(5)
    press(lastColumn)
    expect(data).toEqual([])

    terminal.write('\x1b[?1049h')
    await expect.poll(() => terminal.submittedFrame?.scrollbar.total).toBe(4)
    press(lastColumn)
    expect(data).toEqual(report)
  } finally {
    terminal.dispose()
    host.remove()
  }
})
