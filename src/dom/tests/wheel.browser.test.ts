import { expect, it, onTestFinished } from 'vitest'
import { Terminal } from '../../../dist/index.js'

it('keeps history still on a sideways wheel but follows a wheel turned by Shift', async () => {
  const host = document.createElement('div')
  host.style.cssText = 'width:640px;height:200px'
  document.body.append(host)
  onTestFinished(() => host.remove())
  const terminal = await Terminal.create({
    autoFit: false,
    rendererMode: 'canvas2d-fill-text',
    appearance: { grid: { columns: 16, rows: 3 }, cursor: { blink: false } },
  })
  onTestFinished(() => terminal.dispose())
  await terminal.open(host)
  terminal.write('0\r\n1\r\n2\r\n3\r\n4\r\n5')
  await expect.poll(() => terminal.submittedFrame?.scrollbar.offset).toBe(3)
  const data: string[] = []
  terminal.onData(({ bytes }) => data.push(new TextDecoder().decode(bytes)))
  const canvas = terminal.canvas!
  const bounds = canvas.getBoundingClientRect()
  const wheel = (init: WheelEventInit) => {
    canvas.dispatchEvent(
      new WheelEvent('wheel', {
        bubbles: true,
        cancelable: true,
        clientX: bounds.left + 1,
        clientY: bounds.top + 1,
        deltaMode: WheelEvent.DOM_DELTA_LINE,
        ...init,
      }),
    )
    return terminal.geometry().scrollbar.offset
  }
  expect(wheel({ deltaX: -1 })).toBe(3)
  expect(wheel({ deltaX: -1, deltaY: -1 })).toBe(2)
  expect(wheel({ deltaX: 1 })).toBe(2)

  // Shift keeps the wheel from a program that reads the mouse, so it must still reach history.
  terminal.write('\x1b[?1000h\x1b[?1006h')
  expect(wheel({ deltaX: 1 })).toBe(2)
  expect(data.splice(0)).toEqual(['\x1b[<67;1;1M', '\x1b[<67;1;1m'])
  expect(wheel({ deltaX: 1, shiftKey: true })).toBe(3)
  expect(data).toEqual([])
})
