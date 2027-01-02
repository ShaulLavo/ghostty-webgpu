import { afterEach, expect, it, vi } from 'vitest'
import { Terminal } from '../../../dist/index.js'
import { Terminal as WorkerTerminal } from '../../../dist/worker/index.js'
import { WorkerTerminalExecution } from '../../../dist/worker/execution.js'
import { deferred } from '../../tests/deferred.js'
import { requireWorkerWebGl } from '../../render/tests/worker-webgl-capability.js'
import { testFontUrl } from '../../tests/fonts.js'
import { TouchGesture } from '../touch/gesture.js'

const cleanups: Array<() => unknown> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function point(type: string, clientY: number, time: number, clientX = 0, pointerId = 1) {
  const event = new PointerEvent(type, {
    clientX,
    clientY,
    pointerId,
    pointerType: 'touch',
    isPrimary: pointerId === 1,
    bubbles: true,
    cancelable: true,
  })
  Object.defineProperty(event, 'timeStamp', { value: time })
  return event
}

function pan() {
  const gesture = new TouchGesture(point('pointerdown', 0, 0), window, vi.fn(), true, false)
  cleanups.push(() => gesture.dispose())
  function move(y: number, time: number, x = 0) {
    const event = point('pointermove', y, time, x)
    gesture.update(event)
    return gesture.takeLines(event, 20)
  }
  return { gesture, move }
}

it('uses the last direction and carries unspent distance through an elapsed-time decay', () => {
  const { gesture, move } = pan()
  expect(move(100, 40)).toBe(-5)
  expect(move(65, 75)).toBe(1)
  const flick = gesture.flick(point('pointerup', 65, 80))!
  // 1 px/ms decays to rest after 100 px. The pan still has 15 px to spend.
  expect(flick.linesAt(0)).toBe(0)
  expect(flick.linesAt(50)).toBe(2)
  expect(flick.linesAt(100)).toBe(4)
  expect(flick.linesAt(200)).toBe(5)
  expect(flick.linesAt(1000)).toBe(flick.total)
  expect(flick.total).toBe(5)
})

it('discards old movement, stationary samples, horizontal pans and holds', () => {
  const { gesture, move } = pan()
  move(100, 20)
  move(101, 200)
  expect(gesture.flick(point('pointerup', 101, 210))).toBeUndefined()
  move(140, 220)
  move(140, 400)
  expect(gesture.flick(point('pointerup', 140, 410))).toBeUndefined()
  const sideways = pan()
  sideways.move(20, 20, 50)
  expect(sideways.gesture.flick(point('pointerup', 20, 22, 50))).toBeUndefined()
  const held = pan()
  held.move(10, 700)
  held.move(50, 720)
  expect(held.gesture.flick(point('pointerup', 50, 730))).toBeUndefined()
})

const uri = 'https://example.org/flick'
async function open({ worker = false, enabled = true, links = false } = {}) {
  const activated: string[] = []
  function activateUri(value: string) {
    activated.push(value)
  }
  const family = worker ? 'Momentum' : 'monospace'
  const options = {
    appearance: { cursor: { blink: false }, font: { family, size: 14 } },
    touchMomentum: enabled || undefined,
  }
  if (worker) await requireWorkerWebGl()
  const linkOptions = links ? { activateUri } : undefined
  const terminal = worker
    ? await WorkerTerminal.create({
        ...options,
        backend: 'webgl',
        fonts: [{ family, source: { url: testFontUrl } }],
        assets: {
          bridge: new URL('../../../bridge.wasm', import.meta.url).href,
          wasm: new URL('../../../ghostty-vt.wasm', import.meta.url).href,
        },
      })
    : await Terminal.create({
        ...options,
        rendererMode: 'canvas2d-fill-text',
        links: linkOptions,
        linkActivationModifier: () => true,
      })
  const host = document.createElement('div')
  host.style.cssText = 'width:360px;height:160px'
  document.body.append(host)
  cleanups.push(
    () => host.remove(),
    () => terminal.dispose(),
  )
  await terminal.open(host)
  const row = links ? '\x1b]8;;' + uri + '\x07example\x1b]8;;\x07' : 'line'
  await terminal.write((row + '\r\n').repeat(160))
  const offset = () => terminal.submittedFrame?.scrollbar.offset
  await expect.poll(offset).toBeGreaterThan(100)
  await expect.poll(() => terminal.hasPendingFrame).toBe(false)
  const canvas = terminal.canvas!
  const bounds = canvas.getBoundingClientRect()
  const height = terminal.submittedFrame!.grid.cellHeight
  const data: string[] = []
  const offsets: number[] = []
  terminal.onData(({ bytes }) => data.push(new TextDecoder().decode(bytes)))
  terminal.on('scroll', ({ scrollbar }) => offsets.push(scrollbar.offset))
  function touch(type: string, rows: number, time: number, id = 1) {
    const event = point(type, bounds.top + height * (rows + 0.5), time, bounds.left + 8, id)
    canvas.dispatchEvent(event)
    return event
  }
  function flick(release = 42) {
    touch('pointerdown', 0, 0)
    touch('pointermove', 3, 40)
    touch('pointerup', 3, release)
  }
  return {
    activated,
    terminal,
    canvas,
    bottom: offset()!,
    offset,
    offsets,
    data,
    touch,
    flick,
  }
}

function controlFrames() {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] })
}

it.each([false, true])(
  'continues a flick in whole rows and retires the animation (worker=%s)',
  async (worker) => {
    const { terminal, bottom, flick, offsets, offset, data } = await open({ worker })
    flick()
    expect(terminal.hasPendingFrame).toBe(true)
    await expect.poll(offset).toBeLessThan(bottom - 3)
    await expect.poll(() => terminal.hasPendingFrame).toBe(false)
    await expect.poll(offset).toBe(offsets.at(-1))
    expect(offsets[0]).toBe(bottom - 3)
    expect(offsets.every(Number.isInteger)).toBe(true)
    expect(data).toEqual([])
  },
)

it('leaves idle and ordinary input without a momentum frame', async () => {
  const { terminal, data } = await open()
  controlFrames()
  await terminal.sendInput('a')
  expect(data).toEqual(['a'])
  expect(vi.getTimerCount()).toBe(0)
})

it('waits for a worker scroll and ignores its completion after a jump', async () => {
  const { terminal, flick, offset } = await open({ worker: true })
  const gate = deferred<void>()
  cleanups.push(() => gate.resolve())
  const original = WorkerTerminalExecution.prototype.scrollBy
  const scroll = vi.spyOn(WorkerTerminalExecution.prototype, 'scrollBy')
  scroll.mockImplementationOnce(async function (this: WorkerTerminalExecution, lines) {
    const result = await original.call(this, lines)
    await gate.promise
    return result
  })
  flick()
  await expect.poll(() => scroll.mock.calls.length).toBe(1)
  await new Promise(requestAnimationFrame)
  await new Promise(requestAnimationFrame)
  expect(scroll).toHaveBeenCalledTimes(1)
  await terminal.scrollToRow(70)
  gate.resolve()
  await expect.poll(offset).toBe(70)
  await expect.poll(() => terminal.hasPendingFrame).toBe(false)
  expect(scroll).toHaveBeenCalledTimes(1)
})

it('stops at lift by default, after pausing and on a second finger', async () => {
  const plain = await open({ enabled: false })
  const active = await open()
  controlFrames()
  plain.flick()
  active.flick(400)
  active.touch('pointerdown', 0, 0)
  active.touch('pointermove', 3, 40)
  active.touch('pointerdown', 1, 41, 2)
  active.touch('pointerup', 3, 42)
  await vi.advanceTimersByTimeAsync(1000)
  expect(plain.offsets).toEqual([plain.bottom - 3])
  expect(active.offsets).toEqual([active.bottom - 3, active.bottom - 6])
})

it('stops at either history boundary without scheduling more frames', async () => {
  const { terminal, touch, flick, offsets, bottom } = await open()
  controlFrames()
  await terminal.scrollToRow(4)
  flick()
  await vi.advanceTimersByTimeAsync(64)
  expect(offsets.at(-1)).toBe(0)
  expect(terminal.hasPendingFrame).toBe(false)
  await terminal.scrollToRow(bottom - 4)
  touch('pointerdown', 3, 0)
  touch('pointermove', 0, 40)
  touch('pointerup', 0, 41)
  await vi.advanceTimersByTimeAsync(64)
  expect(offsets.at(-1)).toBe(bottom)
  expect(terminal.hasPendingFrame).toBe(false)
})

it('uses a stop tap on a configured link only to stop, then accepts a fresh tap', async () => {
  const { activated, terminal, canvas, touch, offset, bottom } = await open({ links: true })
  touch('pointerdown', 0, 0)
  touch('pointermove', 3, 40)
  await expect.poll(offset).toBe(bottom - 3)
  touch('pointerup', 3, 42)
  function tapLink() {
    const down = touch('pointerdown', 0, 50)
    touch('pointerup', 0, 60)
    canvas.dispatchEvent(new MouseEvent('click', down))
  }
  tapLink()
  await expect.poll(() => terminal.hasPendingLinkResolution).toBe(false)
  expect(document.activeElement).not.toBe(terminal.textarea)
  expect(activated).toEqual([])
  expect(offset()).toBe(bottom - 3)
  tapLink()
  await expect.poll(() => activated).toEqual([uri])
  expect(document.activeElement).toBe(terminal.textarea)
})

it('lets the stopping finger start another pan and stops on the scrollbar', async () => {
  const { terminal, touch, flick, bottom, offsets } = await open()
  controlFrames()
  flick()
  touch('pointerdown', 0, 44)
  touch('pointermove', 2, 64)
  touch('pointerup', 2, 66)
  expect(offsets.at(-1)).toBe(bottom - 5)
  const track = terminal.element!.querySelector('[role="scrollbar"]')!
  const box = track.getBoundingClientRect()
  track.dispatchEvent(point('pointerdown', box.bottom - 2, 70, box.left + 1))
  const stopped = offsets.at(-1)
  await vi.advanceTimersByTimeAsync(1000)
  expect(offsets.at(-1)).toBe(stopped)
})

it('cancels on wheel, input, jumps, loss of focus and teardown', async () => {
  const { terminal, canvas, flick, offsets } = await open()
  controlFrames()
  const actions = [
    () => canvas.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -20 })),
    () => terminal.sendInput('a'),
    () => terminal.scrollToRow(90),
    () => terminal.blur(),
  ]
  for (const action of actions) {
    terminal.focus()
    flick()
    action()
    const stopped = offsets.at(-1)
    await vi.advanceTimersByTimeAsync(1000)
    expect(offsets.at(-1)).toBe(stopped)
    expect(terminal.hasPendingFrame).toBe(false)
  }
  flick()
  await terminal.dispose()
  expect(vi.getTimerCount()).toBe(0)
})

it('stops a running flick when the application takes the mouse', async () => {
  const { terminal, flick, offsets, data, bottom } = await open()
  controlFrames()
  flick()
  await terminal.write('\x1b[?1000h\x1b[?1006h')
  await vi.advanceTimersByTimeAsync(1000)
  expect(offsets).toEqual([bottom - 3])
  expect(data).toEqual([])
  flick()
  await vi.advanceTimersByTimeAsync(1000)
  expect(data).toHaveLength(6)
})

it.each([false, true])(
  'does not feed momentum to mouse or alternate-screen input (worker=%s)',
  async (worker) => {
    const { terminal, flick, touch, data, bottom, offset } = await open({ worker })
    flick()
    const tracking = terminal.write('\x1b[?1000h\x1b[?1006h')
    touch('pointerdown', 0, 50)
    await tracking
    touch('pointerup', 0, 60)
    await expect.poll(() => terminal.hasPendingFrame).toBe(false)
    expect(data).toEqual([])
    expect(document.activeElement).not.toBe(terminal.textarea)
    await terminal.write('\x1b[?1000l')
    flick()
    await terminal.write('\x1b[?1049h\x1b[?1007h')
    await expect.poll(() => terminal.hasPendingFrame).toBe(false)
    expect(data).toEqual([])
    flick()
    await expect.poll(() => data.join('')).toBe('\x1b[A'.repeat(3))
    await terminal.write('\x1b[?1049l')
    await expect.poll(offset).toBe(bottom - 6)
  },
)
