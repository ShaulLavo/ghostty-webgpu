import { expect, it, onTestFinished } from 'vitest'
import { paintTerminalViewport, Terminal } from '../../../dist/index.js'

function container() {
  const host = document.createElement('div')
  host.style.cssText = 'width:417px;height:160px'
  document.body.append(host)
  onTestFinished(() => host.remove())
  return host
}

/** Canvas bounds in CSS pixels from the top left corner of its host. */
function bounds(host: HTMLElement) {
  const origin = host.getBoundingClientRect()
  const box = host.querySelector('canvas')!.getBoundingClientRect()
  return {
    height: box.height,
    left: box.left - origin.left,
    top: box.top - origin.top,
    width: box.width,
  }
}

it('paints a saved canvas at the live size on a page that sets border-box', async () => {
  const sheet = document.createElement('style')
  sheet.textContent = '* { box-sizing: border-box }'
  document.head.append(sheet)
  onTestFinished(() => sheet.remove())

  const live = container()
  const terminal = await Terminal.create({
    autoFit: false,
    padding: { bottom: 3, left: 7, right: 11, top: 5 },
    rendererMode: 'canvas2d-fill-text',
    appearance: { cursor: { blink: false }, grid: { columns: 20, rows: 4 } },
  })
  onTestFinished(() => terminal.dispose())
  await terminal.open(live)
  terminal.write('saved')
  await expect.poll(() => terminal.visibleLines()[0]?.trimEnd()).toBe('saved')

  const host = container()
  expect(getComputedStyle(host).boxSizing).toBe('border-box')
  expect(paintTerminalViewport(host, terminal.captureViewport()!)).toBeDefined()
  expect(bounds(host)).toEqual(bounds(live))
})
