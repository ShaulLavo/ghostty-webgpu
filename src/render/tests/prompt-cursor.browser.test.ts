import { expect, it, onTestFinished, vi } from 'vitest'
import type { GhosttyWebGpuTerminalFromSessionOptions } from '../../dom/types.js'
import { Terminal } from '../../dom/terminal.js'
import { CanvasTerminalRenderer } from '../canvas/renderer.js'
import { DomTerminalRenderer } from '../dom/renderer.js'
import { WebGlTerminalRenderer } from '../webgl/renderer.js'
import { WebGpuTerminalRenderer } from '../webgpu/renderer.js'
import { RendererBackend } from '../shared/types.js'
import { FakeClock } from './fake-clock.js'
import { requireWebGpu } from './webgpu-capability.js'

const prompt = '\x1b]133;A\x07$ \x1b]133;B\x07'
const enter = { code: 'Enter', action: 'press', composing: false, text: '' } as const
const factories = {
  [RendererBackend.webgpu]: WebGpuTerminalRenderer.create,
  [RendererBackend.webgl2]: WebGlTerminalRenderer.create,
  [RendererBackend.canvas2d]: CanvasTerminalRenderer.create,
  [RendererBackend.dom]: DomTerminalRenderer.create,
}

async function setup(backend: RendererBackend) {
  if (backend === RendererBackend.webgpu) requireWebGpu()
  const clock = new FakeClock()
  const host = document.createElement('div')
  document.body.append(host)
  onTestFinished(() => host.remove())
  const settings: GhosttyWebGpuTerminalFromSessionOptions = {
    appearance: { grid: { columns: 16, rows: 3 }, cursor: { blink: false } },
    autoFit: false,
    rendererFactory: (options) =>
      factories[backend]({ ...options, schedulerClock: clock, adapterPolicy: 'any' }),
  }
  const terminal = await Terminal.create(settings)
  onTestFinished(() => terminal.dispose())
  await terminal.open(host)
  terminal.focus()
  clock.flushFrames()
  const now = vi.spyOn(performance, 'now').mockReturnValue(0)
  onTestFinished(() => {
    now.mockRestore()
  })
  const frames: boolean[] = []
  terminal.onFrame(() => frames.push(terminal.submittedFrame!.paintedCursor!.visible))
  const paint = () => {
    clock.flushFrame()
    return terminal.submittedFrame!.paintedCursor
  }
  const submit = () => {
    terminal.write(prompt)
    paint()
    frames.length = 0
    terminal.key(enter)
    terminal.write('\r\n')
  }
  return { terminal, clock, now, frames, paint, submit }
}

const backends = Object.values(RendererBackend)
it.each(backends)('%s scrolls immediately and restores the cursor in silence', async (backend) => {
  const { terminal, clock, now, frames, paint, submit } = await setup(backend)
  terminal.write('one\r\ntwo\r\n')
  submit()
  expect(paint()).toMatchObject({ visible: false, x: 0, y: 2 })
  expect(terminal.visibleLines().map((line) => line.trimEnd())).toEqual(['two', '$', ''])
  expect(terminal.submittedFrame?.cursor.visible).toBe(true)
  const replies: string[] = []
  terminal.onData(({ bytes }) => replies.push(new TextDecoder().decode(bytes)))
  terminal.write('\x1b[6n')
  expect(replies).toEqual(['\x1b[3;1R'])
  // Several refreshes on a fast display still belong to the same interval.
  for (const time of [8, 16, 25, 33, 42, 49]) {
    now.mockReturnValue(time)
    expect(paint()?.visible).toBe(false)
  }
  now.mockReturnValue(50)
  expect(paint()).toMatchObject({ visible: true, x: 0, y: 2 })
  expect(frames).toEqual([false, true])
  expect(clock.frames.size).toBe(0)
})

it.each(backends)(
  '%s paints the next prompt, typing and program output immediately',
  async (backend) => {
    const { terminal, clock, frames, paint, submit } = await setup(backend)
    submit()
    terminal.write('\x1b[?2004l\r')
    paint()
    terminal.write(prompt)
    expect(paint()).toMatchObject({ visible: true, x: 2 })
    expect(frames).toEqual([false, true])
    submit()
    paint()
    terminal.sendInput('t')
    expect(paint()?.visible).toBe(true)
    terminal.write('t')
    expect(paint()).toMatchObject({ visible: true, x: 1 })
    expect(terminal.visibleLines().at(-1)?.trim()).toBe('t')
    submit()
    paint()
    terminal.write('result\r\n')
    expect(paint()).toMatchObject({ visible: true, x: 0 })
    expect(terminal.visibleLines().at(-2)?.trim()).toBe('result')
    expect(clock.frames.size).toBe(0)
    terminal.write(prompt)
    paint()
    terminal.key(enter)
    terminal.sendInput('x')
    terminal.write('\r\n')
    expect(paint()?.visible).toBe(true)
  },
)

it.each(backends)(
  '%s respects screen modes and cancels pending work on disposal',
  async (backend) => {
    const { terminal, clock, frames, paint, submit } = await setup(backend)
    terminal.write('plain $ ')
    paint()
    terminal.key(enter)
    terminal.write('\r\n')
    expect(paint()?.visible).toBe(true)
    submit()
    terminal.write('\x1b[?1049h\x1b[H')
    expect(paint()?.visible).toBe(true)
    terminal.write('\x1b[?1049l')
    submit()
    terminal.write('\x1b[?2026hpartial')
    paint()
    expect(terminal.visibleLines().join('')).not.toContain('partial')
    terminal.write(' done\x1b[?2026l')
    expect(paint()?.visible).toBe(true)
    expect(terminal.visibleLines().join('')).toContain('partial done')
    submit()
    paint()
    expect(frames).toEqual([false])
    terminal.dispose()
    expect(clock.frames.size).toBe(0)
    expect(clock.timers.size).toBe(0)
  },
)
