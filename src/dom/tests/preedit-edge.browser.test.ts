import { expect, it, onTestFinished } from 'vitest'
import { Terminal } from '../../../dist/index.js'

async function compose(row: string, column: number, text: string, bidi = false) {
  const host = document.createElement('div')
  host.style.cssText = 'width:320px;height:160px'
  document.body.append(host)
  onTestFinished(() => host.remove())
  const terminal = await Terminal.create({
    autoFit: false,
    bidi,
    padding: 5,
    rendererMode: 'canvas2d-fill-text',
    appearance: { grid: { columns: 8, rows: 3 }, cursor: { blink: false } },
  })
  onTestFinished(() => terminal.dispose())
  await terminal.open(host)
  terminal.write(`${row}\x1b[1;${column}H`)
  await expect.poll(() => terminal.submittedFrame?.cursor.viewport?.x).toBe(column - 1)
  const textarea = terminal.textarea!
  textarea.dispatchEvent(new CompositionEvent('compositionstart'))
  textarea.value = text
  textarea.dispatchEvent(
    new InputEvent('input', { data: text, inputType: 'insertCompositionText', isComposing: true }),
  )
  const overlay = host.querySelector<HTMLElement>('.ghostty-webgpu-composition')!
  const { padding, grid } = terminal.submittedFrame!
  const left = terminal.element!.getBoundingClientRect().left + padding.left
  const right = left + grid.columns * grid.cellWidth
  return { terminal, overlay, textarea, left, right, grid }
}

it.each(['nihao', '你好', '0123456789abcdef'])('fits %s at the last column', async (text) => {
  const { overlay, textarea, left, right, grid } = await compose('', 8, text)
  expect(overlay.hidden).toBe(false)
  expect(textarea.value).toBe(text)
  expect(textarea.getBoundingClientRect().left).toBeCloseTo(right - grid.cellWidth, 1)
  const box = overlay.getBoundingClientRect()
  expect(box.width).toBeGreaterThan(grid.cellWidth)
  expect(box.right).toBeCloseTo(right, 1)
  expect(box.left).toBeGreaterThanOrEqual(left - 0.1)
  const range = new Range()
  range.selectNodeContents(overlay)
  expect(range.getBoundingClientRect().right).toBeCloseTo(right, 1)
})

it('fits preedit at the painted end of a bidi run and follows a moving cursor', async () => {
  const { terminal, overlay, textarea, right, left, grid } = await compose(
    'abcdשלום',
    5,
    'nihao',
    true,
  )
  expect(textarea.getBoundingClientRect().left).toBeCloseTo(right - grid.cellWidth, 1)
  expect(overlay.getBoundingClientRect().right).toBeCloseTo(right, 1)
  terminal.write('\x1b[1;2H')
  await expect.poll(() => terminal.submittedFrame?.cursor.viewport?.x).toBe(1)
  expect(overlay.getBoundingClientRect().left).toBeCloseTo(left + grid.cellWidth, 1)
  terminal.write('\r\n'.repeat(grid.rows + 1))
  await expect.poll(() => terminal.submittedFrame?.scrollbar.offset).toBeGreaterThan(0)
  terminal.scrollToTop()
  await expect.poll(() => overlay.getClientRects().length).toBe(0)
  terminal.scrollToBottom()
  await expect.poll(() => overlay.getClientRects().length).toBe(1)
})
