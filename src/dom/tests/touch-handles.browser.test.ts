import { expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { open, openWorker, dispatchPointTouch, hold } from './touch-fixture.js'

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
    await expect.poll(() => grips()[0]?.getBoundingClientRect().width).toBeGreaterThan(0)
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

it('lets the right handle capture the gutter and cancels without changing scrollback', async () => {
  const { terminal, touch, bottom, offsets } = await open()
  const { cellWidth, columns } = terminal.submittedFrame!.grid
  const label = 'Code'.padStart(columns)
  terminal.write('\x1b[H' + label)
  await expect.poll(() => terminal.visibleLines()[0]).toBe(label)
  const menu = await hold(touch, (columns - 1.5) * cellWidth)
  const end = () => menu.querySelectorAll<HTMLElement>('.ghostty-webgpu-selection-handle')[1]
  await expect.poll(() => end()?.getBoundingClientRect().width).toBeGreaterThan(0)
  const track = terminal.element!.querySelector<HTMLElement>('[role="scrollbar"]')!
  const x = track.getBoundingClientRect().left + 1
  const grip = end()!
  const y = grip.getBoundingClientRect().top + 6
  expect(document.elementFromPoint(x, y)).toBe(grip)
  dispatchPointTouch(grip, 'pointerdown', x, y)
  expect(menu.style.visibility).toBe('hidden')
  dispatchPointTouch(grip, 'pointercancel', x, y)
  expect(menu.isConnected).toBe(false)
  expect(terminal.submittedFrame?.scrollbar.offset).toBe(bottom)
  expect(offsets).toEqual([])
})

it.each([
  { mode: 'main', column: 1, travel: 6, expected: 'hello world' },
  { mode: 'worker', column: 1, travel: 6, expected: 'hello world' },
  { mode: 'main', column: 7, travel: -8, expected: 'llo w' },
  { mode: 'worker', column: 7, travel: -8, expected: 'llo w' },
])(
  'preserves the anchor during output on $mode when dragging $travel cells',
  async ({ mode, column, travel, expected }) => {
    const { terminal, touch } = mode === 'main' ? await open() : await openWorker()
    const text = 'hello world'
    await terminal.write('\x1b[H\x1b[2K' + text)
    await expect.poll(() => terminal.visibleLines()[0]?.trimEnd()).toBe(text)
    const width = terminal.submittedFrame!.grid.cellWidth
    const menu = await hold(touch, (column + 0.5) * width)
    const grip = () => menu.querySelectorAll<HTMLElement>('.ghostty-webgpu-selection-handle')[1]
    await expect.poll(() => grip()?.getBoundingClientRect().width).toBeGreaterThan(0)
    const target = grip()!
    const { left, top } = target.getBoundingClientRect()
    dispatchPointTouch(target, 'pointerdown', left + 22, top + 10)
    const write = terminal.write('\x1b[2;1Hprogress')
    dispatchPointTouch(target, 'pointermove', left + 22 + (travel - 1) * width, top + 10)
    dispatchPointTouch(target, 'pointerup', left + 22 + travel * width, top + 10)
    await write
    await expect.poll(() => terminal.getSelection()).toBe(expected)
    await expect.poll(() => getComputedStyle(menu).visibility).toBe('visible')
  },
)

it('keeps the fixed cell across successive worker frames when dragging through it', async () => {
  const { terminal, touch } = await openWorker()
  await terminal.write('\x1b[H\x1b[2Khello world')
  await expect.poll(() => terminal.visibleLines()[0]?.trimEnd()).toBe('hello world')
  const width = terminal.submittedFrame!.grid.cellWidth
  const menu = await hold(touch, 7.5 * width)
  const end = () => menu.querySelectorAll<HTMLElement>('.ghostty-webgpu-selection-handle')[1]
  await expect.poll(() => end()?.getBoundingClientRect().width).toBeGreaterThan(0)
  const target = end()!
  const { left, top } = target.getBoundingClientRect()
  dispatchPointTouch(target, 'pointerdown', left + 22, top + 10)
  for (const delta of [-2, -7, -9]) {
    await new Promise(requestAnimationFrame)
    dispatchPointTouch(target, 'pointermove', left + 22 + delta * width, top + 10)
  }
  dispatchPointTouch(target, 'pointerup', left + 22 - 8 * width, top + 10)
  await expect.poll(() => getComputedStyle(menu).visibility).toBe('visible')
  expect(await terminal.getSelection()).toBe('llo w')
})
