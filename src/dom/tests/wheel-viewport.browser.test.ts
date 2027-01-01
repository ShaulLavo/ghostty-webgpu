import { expect, it } from 'vitest'
import { createGhosttyWebGpuTerminalFromSession } from '../terminal.js'
import { useDisplayedSessions } from './displayed-session.js'

const sessions = useDisplayedSessions()

async function open(customWheelEvent?: (event: WheelEvent) => boolean) {
  const { host, session } = await sessions.open('canvas', { columns: 16, rows: 3 })
  const terminal = createGhosttyWebGpuTerminalFromSession(session, {
    autoFit: false,
    rendererMode: 'canvas2d-fill-text',
    pointerHooks: { customWheelEvent },
  })
  sessions.cleanups.push(() => terminal.dispose())
  await terminal.open(host)
  terminal.write('0\r\n'.repeat(14))
  await expect.poll(() => terminal.submittedFrame?.scrollbar.offset).toBe(12)
  const canvas = terminal.canvas!
  const bounds = canvas.getBoundingClientRect()
  const wheel = (init: WheelEventInit) => {
    const event = new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      clientX: bounds.left + 1,
      clientY: bounds.top + 1,
      ...init,
    })
    canvas.dispatchEvent(event)
    return event.defaultPrevented
  }
  return { terminal, wheel }
}

it('keeps vertical pixel distance across sideways wheel events', async () => {
  const { terminal, wheel } = await open()
  const height = terminal.submittedFrame!.grid.cellHeight
  for (let i = 0; i < 8; i++) {
    wheel({ deltaY: -0.75 * height })
    wheel({ deltaX: 1 })
  }
  expect(terminal.geometry().scrollbar.offset).toBe(6)
})

it('leaves unused sideways wheels to the page and respects explicit consumers', async () => {
  const { terminal, wheel } = await open((event) => {
    if (!event.altKey) return true
    event.preventDefault()
    return false
  })
  expect.soft(wheel({ deltaX: 1 })).toBe(false)
  const scrollbar = terminal.element!.querySelector('[role="scrollbar"]')!
  const sideways = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaX: 1 })
  scrollbar.dispatchEvent(sideways)
  expect.soft(sideways.defaultPrevented).toBe(false)
  expect(wheel({ deltaX: 1, altKey: true })).toBe(true)
  expect(wheel({ deltaX: 1, deltaY: -1 })).toBe(true)
  terminal.write('\x1b[?1000h')
  expect(wheel({ deltaX: 1 })).toBe(true)
  expect(wheel({ deltaX: 1, shiftKey: true })).toBe(true)
})
