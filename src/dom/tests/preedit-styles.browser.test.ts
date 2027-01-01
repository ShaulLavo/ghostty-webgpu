import { expect, it, onTestFinished, vi } from 'vitest'
import { Terminal, type GhosttyWebGpuTerminalOptions } from '../../../dist/index.js'

const appearanceNames = new Set([
  'backgroundColor',
  'color',
  'fontFamily',
  'fontSize',
  'fontWeight',
  'letterSpacing',
  'lineHeight',
  'minHeight',
  'minWidth',
])

function container(target: Document) {
  const host = target.createElement('div')
  host.style.cssText = 'width:410px;height:200px'
  target.body.append(host)
  onTestFinished(() => host.remove())
  return host
}

async function setup(options: GhosttyWebGpuTerminalOptions = {}) {
  const host = container(document)
  const terminal = await Terminal.create({
    autoFit: false,
    rendererMode: 'canvas2d-fill-text',
    scrollbar: false,
    appearance: {
      cursor: { blink: false },
      font: { family: 'monospace', size: 15 },
      grid: { columns: 20, rows: 5 },
    },
    ...options,
  })
  onTestFinished(() => terminal.dispose())
  await terminal.open(host)
  terminal.focus()
  return { host, terminal }
}

function compose(terminal: Terminal): HTMLElement {
  const textarea = terminal.textarea!
  textarea.dispatchEvent(new CompositionEvent('compositionstart'))
  textarea.value = 'ni'
  textarea.dispatchEvent(
    new InputEvent('input', { data: 'ni', inputType: 'insertCompositionText', isComposing: true }),
  )
  const overlay = terminal.element!.querySelector<HTMLElement>('.ghostty-webgpu-composition')!
  expect(overlay.hidden).toBe(false)
  return overlay
}

/** Records each appearance property assigned through the overlay's `style`. */
function recordWrites(overlay: HTMLElement): string[] {
  const written: string[] = []
  const declaration = overlay.style
  const recording = new Proxy(declaration, {
    get(target, name) {
      const value: unknown = Reflect.get(target, name, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
    set(target, name, value) {
      if (appearanceNames.has(String(name))) written.push(String(name))
      return Reflect.set(target, name, value, target)
    },
  })
  vi.spyOn(overlay, 'style', 'get').mockReturnValue(recording)
  return written
}

async function frame(terminal: Terminal, output: string): Promise<void> {
  const before = terminal.submittedFrame?.frame ?? 0
  terminal.write(output)
  await expect.poll(() => terminal.submittedFrame?.frame).toBeGreaterThan(before)
}

function expectAppearance(terminal: Terminal, overlay: HTMLElement): void {
  const { font, theme } = terminal.submittedFrame!
  const { background, foreground } = theme
  const style = getComputedStyle(overlay)
  expect(overlay.style.fontFamily).toBe(font.settings.family)
  expect(style.fontSize).toBe(`${font.settings.size}px`)
  expect(Number.parseFloat(style.minWidth)).toBeCloseTo(font.cssCellWidth, 2)
  expect(Number.parseFloat(style.lineHeight)).toBeCloseTo(font.cssCellHeight, 2)
  expect(style.color).toBe(`rgb(${foreground.r}, ${foreground.g}, ${foreground.b})`)
  expect(style.backgroundColor).toBe(`rgb(${background.r}, ${background.g}, ${background.b})`)
}

it('writes font and colors again only when the font or the theme changes', async () => {
  const { terminal } = await setup()
  await frame(terminal, 'ready')
  const overlay = compose(terminal)
  const written = recordWrites(overlay)
  await frame(terminal, '\x1b7\x1b[3;1Hother row\x1b8')
  const left = overlay.style.left
  await frame(terminal, '\x1b[2;9H')
  await frame(terminal, '\x1b[2;12H')
  expect(overlay.style.left).not.toBe(left)
  expect(written).toEqual([])
  expectAppearance(terminal, overlay)

  terminal.setFont({ family: 'serif', letterSpacing: 1, lineHeight: 1.2, size: 19 })
  await expect.poll(() => terminal.submittedFrame?.font.settings.size).toBe(19)
  expect(new Set(written)).toEqual(appearanceNames)
  expectAppearance(terminal, overlay)

  written.splice(0)
  const theme = terminal.appearance.theme
  terminal.setTheme({
    ...theme,
    background: { r: 4, g: 5, b: 6 },
    foreground: { r: 7, g: 8, b: 9 },
  })
  await expect.poll(() => terminal.submittedFrame?.theme.background.r).toBe(4)
  expect(written).toContain('color')
  expectAppearance(terminal, overlay)
})

it('keeps repairing styles the page edits while the cursor moves', async () => {
  const { terminal } = await setup()
  await frame(terminal, 'ready')
  const overlay = compose(terminal)
  for (const column of [4, 9]) {
    overlay.style.fontSize = '31px'
    await frame(terminal, `\x1b[2;${column}H`)
    expectAppearance(terminal, overlay)
  }
  overlay.style.fontSize = '31px'
  terminal.textarea!.dispatchEvent(new FocusEvent('focus'))
  await frame(terminal, '\x1b[3;2H')
  expectAppearance(terminal, overlay)
})

it('follows cells that change size when the page zooms', async () => {
  let ratio = 1
  const { host, terminal } = await setup({
    autoFit: true,
    fitEnvironment: { getPixelRatio: () => ratio },
  })
  await frame(terminal, 'ready')
  const overlay = compose(terminal)
  const width = terminal.submittedFrame!.font.cssCellWidth
  ratio = 1.25
  host.style.width = '380px'
  await expect.poll(() => terminal.submittedFrame?.font.pixelRatio).toBe(1.25)
  expect(terminal.submittedFrame?.font.cssCellWidth).not.toBe(width)
  expectAppearance(terminal, overlay)
})

it('styles the overlay of the next document after a move during composition is refused', async () => {
  const { host, terminal } = await setup({ autoFit: true })
  await frame(terminal, 'ready')
  const iframe = document.createElement('iframe')
  iframe.style.cssText = 'width:510px;height:300px'
  document.body.append(iframe)
  onTestFinished(() => iframe.remove())
  const other = container(iframe.contentDocument!)
  const first = compose(terminal)
  await expect(terminal.moveTo(other)).rejects.toThrow()
  await frame(terminal, '\x1b[2;3H')
  expectAppearance(terminal, first)
  terminal.textarea!.dispatchEvent(new CompositionEvent('compositionend', { data: 'ni' }))
  expect(first.hidden).toBe(true)

  for (const [target, column] of [
    [other, 5],
    [host, 9],
  ] as const) {
    await terminal.moveTo(target)
    terminal.focus()
    const overlay = compose(terminal)
    expect(overlay.ownerDocument).toBe(target.ownerDocument)
    expectAppearance(terminal, overlay)
    await frame(terminal, `\x1b[3;${column}H`)
    expectAppearance(terminal, overlay)
    terminal.textarea!.dispatchEvent(new CompositionEvent('compositionend', { data: 'ni' }))
  }
})
