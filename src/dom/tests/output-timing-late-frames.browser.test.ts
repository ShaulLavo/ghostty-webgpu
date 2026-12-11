import { afterEach, expect, it } from 'vitest'
import { Terminal } from '../terminal.js'
import type { TerminalOutputTiming } from '../types.js'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup()
})

// A loaded compositor delays frames while timers keep running; each frame here lands 150 ms late,
// past several 30 ms quiet periods.
function delayFrames(delayMs: number): { readonly requested: number } {
  const requestFrame = window.requestAnimationFrame
  const cancelFrame = window.cancelAnimationFrame
  const frames = { requested: 0 }
  window.requestAnimationFrame = (callback) => {
    frames.requested += 1
    return window.setTimeout(() => requestFrame.call(window, callback), delayMs)
  }
  window.cancelAnimationFrame = (handle) => window.clearTimeout(handle)
  cleanups.push(() => {
    window.requestAnimationFrame = requestFrame
    window.cancelAnimationFrame = cancelFrame
  })
  return frames
}

it('keeps draw and presentation times when frames arrive after several quiet periods', async () => {
  const element = document.createElement('div')
  element.style.cssText = 'width:480px;height:160px;position:relative'
  document.body.append(element)
  cleanups.push(() => element.remove())
  const terminal = await Terminal.create({
    rendererMode: 'auto',
    presentation: 'frame',
    outputTiming: { quietMs: 30 },
  })
  cleanups.push(() => terminal.dispose())
  await terminal.open(element)
  await expect.poll(() => terminal.hasPendingFrame).toBe(false)
  const frames = delayFrames(150)

  const timing = new Promise<TerminalOutputTiming>((resolve) => {
    const subscription = terminal.on('outputTiming', (value) => {
      subscription.dispose()
      resolve(value)
    })
  })
  terminal.sendInput('l')
  terminal.write('late frame')
  const result = await timing

  const times = [result.inputAt, result.firstOutputAt, result.lastOutputAt, result.drawnAt]
  for (const time of times.concat(result.presentedAt)) expect(time).toEqual(expect.any(Number))
  for (let index = 1; index < times.length; index += 1)
    expect(times[index]!).toBeGreaterThanOrEqual(times[index - 1]!)
  expect(result.presentedAt!).toBeGreaterThanOrEqual(result.drawnAt!)
  // The presentation, and on backends that draw in an animation frame the draw too, waited on a
  // delayed frame.
  expect(frames.requested).toBeGreaterThan(0)
})
