import { beforeAll, expect, it, onTestFinished } from 'vitest'
import { page } from 'vitest/browser'
import { Terminal, type TerminalAppearanceOptions } from '../../../dist/index.js'

const fontUrl = new URL(
  '../../render/shared/atlas/constraint-fixtures/JetBrainsMonoNerdFont-Regular.ttf',
  import.meta.url,
).href

// Use whole-pixel Latin advances and a font with an accent that reaches above the tight row.
const family = 'PreeditTest'
beforeAll(async () => {
  const face = await new FontFace(family, `url(${JSON.stringify(fontUrl)})`).load()
  document.fonts.add(face)
  return () => {
    document.fonts.delete(face)
  }
})

interface ComposeOptions {
  readonly bidi?: boolean
  readonly direction?: 'ltr' | 'rtl'
  readonly font?: TerminalAppearanceOptions['font']
  readonly line?: number
}

function updateComposition(textarea: HTMLTextAreaElement, text: string) {
  textarea.value = text
  textarea.dispatchEvent(
    new InputEvent('input', { data: text, inputType: 'insertCompositionText', isComposing: true }),
  )
}

async function compose(row: string, column: number, text: string, options: ComposeOptions = {}) {
  const { bidi = false, direction = 'ltr', font = { family, size: 15 }, line = 1 } = options
  const host = document.createElement('div')
  host.style.cssText = 'width:320px;height:160px'
  host.dir = direction
  document.body.append(host)
  onTestFinished(() => host.remove())
  const terminal = await Terminal.create({
    autoFit: false,
    bidi,
    padding: 5,
    rendererMode: 'canvas2d-fill-text',
    appearance: { font, grid: { columns: 8, rows: 3 }, cursor: { blink: false } },
  })
  onTestFinished(() => terminal.dispose())
  await terminal.open(host)
  terminal.write(`${row}\x1b[${line};${column}H`)
  await expect.poll(() => terminal.submittedFrame?.cursor.viewport?.x).toBe(column - 1)
  const textarea = terminal.textarea!
  textarea.dispatchEvent(new CompositionEvent('compositionstart'))
  updateComposition(textarea, text)
  const overlay = host.querySelector<HTMLElement>('.ghostty-webgpu-composition')!
  const { padding, grid } = terminal.submittedFrame!
  const left = terminal.canvas!.getBoundingClientRect().left + padding.left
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

const overflowing = {
  digits: '0123456789abcdef',
  Hebrew: 'באוניברסיטאות',
  'Hebrew then Latin': 'באוניברסיטאות abc',
  Latin: 'internationally',
  'Hebrew then long Latin': 'א internationally',
  'Latin then long Hebrew': 'ab באוניברסיטאות',
  punctuation: '!!!!!!!!!!!!!!!!',
}

it.each(
  Object.entries(overflowing).flatMap(([script, text]) =>
    (['ltr', 'rtl'] as const).map((direction) => ({ direction, script, text })),
  ),
)(
  'shows the last character of overflowing $script on a $direction page',
  async ({ direction, text }) => {
    expectVisibleEnd(await compose('', 8, text, { direction }))
  },
)

function expectVisibleEnd({ overlay, textarea, left, right }: Awaited<ReturnType<typeof compose>>) {
  expect(overlay.textContent).toBe(textarea.value)
  const box = overlay.getBoundingClientRect()
  expect(box.left).toBeCloseTo(left, 1)
  expect(box.right).toBeCloseTo(right, 1)
  const range = new Range()
  range.selectNodeContents(overlay)
  expect(range.getBoundingClientRect().width).toBeGreaterThan(box.width)
  range.setStart(overlay.firstChild!, textarea.value.length - 1)
  const last = range.getBoundingClientRect()
  expect(last.width).toBeGreaterThan(0)
  expect(last.left).toBeGreaterThanOrEqual(left - 0.1)
  expect(last.right).toBeLessThanOrEqual(right + 0.1)
}

it('follows the last run as one composition changes direction at the painted bidi cursor', async () => {
  const state = await compose('abcdשלום', 5, overflowing.Latin, { bidi: true })
  expectVisibleEnd(state)
  const mixed = `${overflowing.Latin} ${overflowing.Hebrew}`
  updateComposition(state.textarea, mixed)
  expectVisibleEnd(state)
  updateComposition(state.textarea, `${mixed}!`)
  expectVisibleEnd(state)
  updateComposition(state.textarea, '')
  expect(state.overlay.hidden).toBe(true)
})

it('paints accents that reach above a tight line height', async () => {
  const { terminal, overlay } = await compose('', 3, '\u1ebe', {
    font: { family, lineHeight: 0.6, size: 40 },
    line: 2,
  })
  const painted = await page.screenshot({ element: terminal.element!, save: false, scale: 'css' })
  const image = new Image()
  image.src = `data:image/png;base64,${painted}`
  await image.decode()
  const context = new OffscreenCanvas(image.width, image.height).getContext('2d')!
  context.drawImage(image, 0, 0)
  const origin = terminal.element!.getBoundingClientRect()
  const box = overlay.getBoundingClientRect()
  const top = Math.floor(box.top - origin.top)
  const above = context.getImageData(box.left - origin.left, 0, box.width, top)
  const { background } = terminal.submittedFrame!.theme
  const ink = Array.from({ length: above.width * above.height }, (_, pixel) =>
    Math.abs(above.data[pixel * 4]! - background.r),
  )
  expect(Math.max(...ink)).toBeGreaterThan(64)
})

it('fits preedit at the painted end of a bidi run and follows a moving cursor', async () => {
  const { terminal, overlay, textarea, right, left, grid } = await compose('abcdשלום', 5, 'nihao', {
    bidi: true,
    direction: 'rtl',
  })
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
