import { afterAll, beforeAll, expect, it, onTestFinished } from 'vitest'
import { GhosttyRuntime } from '../../core/runtime.js'
import { RendererMode } from '../../render/shared/types.js'
import { requireWebGpu } from '../../render/tests/webgpu-capability.js'
import type { LocalTerminalExecution } from '../execution-local.js'
import type { TerminalSubmittedText } from '../submitted-frame.js'
import { Terminal } from '../terminal.js'

const modes = [
  RendererMode.canvas2dFillText,
  RendererMode.canvas2dPixels,
  RendererMode.webgl2,
  RendererMode.webgpu,
] as const

let runtime: GhosttyRuntime
beforeAll(async () => {
  runtime = await GhosttyRuntime.create()
})
afterAll(() => runtime.dispose())

function container(doc: Document) {
  const host = doc.createElement('div')
  host.style.cssText = 'width:360px;height:160px'
  doc.body.append(host)
  onTestFinished(() => host.remove())
  return host
}

/** Counts reads of the renderer's own rows, which hold its canvas and so its document. */
function watchRendererRows(execution: LocalTerminalExecution) {
  const watched = { reads: 0 }
  const submit = execution.submit.bind(execution)
  execution.submit = (snapshot) => {
    const get = () => {
      watched.reads += 1
      return snapshot.rows
    }
    const copy = Object.defineProperties({} as typeof snapshot, {
      ...Object.getOwnPropertyDescriptors(snapshot),
      rows: { enumerable: true, get },
    })
    return submit(Object.freeze(copy))
  }
  return watched
}

function text(rows: readonly { readonly text: string }[] | undefined) {
  return rows?.map((row) => row.text.trimEnd()).filter(Boolean)
}

async function setup(mode: (typeof modes)[number]) {
  if (mode === RendererMode.webgpu) requireWebGpu()
  const iframe = document.createElement('iframe')
  iframe.style.cssText = 'width:400px;height:200px'
  document.body.append(iframe)
  onTestFinished(() => iframe.remove())
  const terminal = await Terminal.create({
    runtime: { kind: 'borrowed', runtime },
    rendererMode: mode,
    presentation: 'immediate',
    renderWhenOffscreen: true,
  })
  onTestFinished(() => terminal.dispose())
  return { iframe, terminal }
}

it.each(modes)('lets go of a closed document and shows its screen elsewhere (%s)', async (mode) => {
  const { iframe, terminal } = await setup(mode)
  const { execution } = terminal as unknown as { execution: LocalTerminalExecution }
  const watched = watchRendererRows(execution)
  await terminal.open(container(iframe.contentDocument!))
  terminal.write('before')
  expect(await terminal.prepareSurface()).toBe('ready')
  await expect.poll(() => text(execution.textFrame()?.rows)).toEqual(['before'])
  const metadata = terminal.submittedFrame!

  iframe.remove()
  await expect.poll(() => terminal.element).toBeUndefined()
  const reads = watched.reads
  expect(text(execution.textFrame()?.rows)).toEqual(['before'])
  expect(text(execution.submittedFrame?.rows)).toEqual(['before'])
  expect(terminal.frameSnapshot()?.rows[0]?.text.trimEnd()).toBe('before')
  expect(terminal.submittedFrame).toEqual(metadata)
  expect(watched.reads).toBe(reads)

  terminal.write(' after')
  await terminal.moveTo(container(document))
  await expect.poll(() => text(terminal.frameSnapshot()?.rows)).toEqual(['before after'])
  expect(terminal.submittedFrame!.frame).toBeGreaterThan(metadata.frame)
})

/** Draws `start`, then replaces it while a failing link lookup calls `onFailure` mid-frame. */
async function failLinkLookup(
  mode: (typeof modes)[number],
  onFailure: (iframe: HTMLIFrameElement, terminal: Terminal) => void,
) {
  const { iframe, terminal } = await setup(mode)
  const texts: TerminalSubmittedText[] = []
  let failing = false
  terminal.onText((text) => texts.push(text))
  terminal.registerLinkProvider({
    provideLinks: () => {
      if (failing) throw new Error('link lookup failed')
      return []
    },
  })
  terminal.on('error', ({ operation }) => {
    if (operation !== 'link.provide' || !failing) return
    failing = false
    onFailure(iframe, terminal)
  })
  await terminal.open(container(iframe.contentDocument!))
  terminal.write('start')
  expect(await terminal.prepareSurface()).toBe('ready')
  const box = terminal.canvas!.getBoundingClientRect()
  const view = iframe.contentWindow as Window & typeof globalThis
  terminal.canvas!.dispatchEvent(
    new view.PointerEvent('pointermove', {
      bubbles: true,
      clientX: box.left + 12,
      clientY: box.top + 8,
      pointerType: 'mouse',
    }),
  )
  await expect.poll(() => text(texts.at(-1)?.rows)).toEqual(['start'])
  failing = true
  terminal.write('\rdone\x1b[K')
  await expect.poll(() => failing).toBe(false)
  return { terminal, texts }
}

it.each(modes)('publishes the text of a frame whose link lookup closes it (%s)', async (mode) => {
  const { terminal, texts } = await failLinkLookup(mode, (iframe) => iframe.remove())
  await expect.poll(() => terminal.element).toBeUndefined()
  const last = texts.at(-1)!
  expect(last.rowPatches.map(({ y, text }) => [y, text.trimEnd()])).toEqual([[0, 'done']])
  expect(text(last.rows)).toEqual(['done'])
  expect(Object.keys(last.rows[0]!)).toEqual(['y', 'text'])
})

/** Changes the layout before drawing again, so the next patch covers the whole viewport. */
function drawNewerFrame(terminal: Terminal) {
  const before = terminal.submittedFrame!.frame
  terminal.element!.parentElement!.style.width = '300px'
  void terminal.prepareSurface()
  terminal.write('\r\nmore')
  void terminal.prepareSurface()
  expect(terminal.submittedFrame!.frame).toBeGreaterThan(before)
}

it.each([false, true])(
  'publishes newer text once when a link lookup draws again (closing: %s)',
  async (closing) => {
    let drew = false
    const { terminal, texts } = await failLinkLookup(RendererMode.webgpu, (iframe, terminal) => {
      drawNewerFrame(terminal)
      drew = true
      if (closing) iframe.remove()
    })
    expect(drew).toBe(true)
    if (closing) await expect.poll(() => terminal.element).toBeUndefined()
    await expect.poll(() => text(texts.at(-1)?.rows)).toEqual(['done', 'more'])
    const frames = texts.map(({ frame }) => frame)
    expect(frames).toEqual(frames.toSorted((left, right) => left - right))
    expect(new Set(frames).size).toBe(frames.length)
    expect(text(texts.at(-1)?.rowPatches)).toEqual(['done', 'more'])
    for (const row of texts.flatMap(({ rows }) => rows))
      expect(Object.keys(row)).toEqual(['y', 'text'])
  },
)

const redraws = [
  [
    'a theme',
    (terminal: Terminal) =>
      void terminal.setTheme({ ...terminal.appearance.theme, background: { r: 32, g: 48, b: 64 } }),
  ],
  ['cleared glyphs', (terminal: Terminal) => void terminal.clearTextureAtlas()],
  ['a released surface', (terminal: Terminal) => void terminal.releaseSurface()],
] as const

/** Rebuilds the screen from row patches alone, as a subscriber does. */
function replay(texts: readonly TerminalSubmittedText[]) {
  const rows = new Map<number, string>()
  for (const row of texts.flatMap(({ rowPatches }) => rowPatches)) rows.set(row.y, row.text)
  return Array.from(rows.values(), (row) => row.trimEnd()).filter(Boolean)
}

it.each(modes.flatMap((mode) => redraws.map(([name, redraw]) => [mode, name, redraw] as const)))(
  'publishes every changed row when a link lookup draws again (%s, %s)',
  async (mode, _, redraw) => {
    const { texts } = await failLinkLookup(mode, (_iframe, terminal) => {
      redraw(terminal)
      terminal.write('\r\nmore')
      void terminal.prepareSurface()
    })
    await expect.poll(() => text(texts.at(-1)?.rows)).toEqual(['done', 'more'])
    expect(replay(texts)).toEqual(['done', 'more'])
    const frames = texts.map(({ frame }) => frame)
    expect(frames).toEqual(frames.toSorted((left, right) => left - right))
    expect(new Set(frames).size).toBe(frames.length)
  },
)

it('keeps the newest caret and scroll position when onText draws again', async () => {
  const { iframe, terminal } = await setup(RendererMode.webgpu)
  await terminal.open(container(iframe.contentDocument!))
  terminal.focus()
  // Use the immediate paint so the next write is delivered by the shared frame coordinator.
  terminal.write('before')
  expect(await terminal.prepareSurface()).toBe('ready')
  const texts: TerminalSubmittedText[] = []
  let nested = false
  const first = terminal.onText(({ frame, rows }) => {
    if (rows[0]?.text.trimEnd() !== 'start') return
    first.dispose()
    terminal.clearTextureAtlas()
    terminal.write('\r\n'.repeat(rows.length) + 'more')
    void terminal.prepareSurface()
    nested = terminal.submittedFrame!.frame > frame
  })
  terminal.onText((event) => texts.push(event))
  terminal.write('\rstart\x1b[K')
  await expect.poll(() => text(texts.at(-1)?.rows)).toEqual(['more'])
  expect(nested).toBe(true)
  expect(text(texts[0]?.rows)).toEqual(['start'])
  expect(replay(texts)).toEqual(['more'])
  const { padding, grid, scrollbar } = terminal.submittedFrame!
  expect(scrollbar.offset).toBe(1)
  const track = terminal.element!.querySelector('[role="scrollbar"]')!
  expect(track.getAttribute('aria-valuenow')).toBe(String(scrollbar.offset))
  expect(parseFloat(terminal.textarea!.style.top)).toBeCloseTo(
    padding.top + (grid.rows - 1) * grid.cellHeight,
  )
})

it.each(['close', 'dispose'] as const)(
  'keeps owned text when onText triggers %s',
  async (action) => {
    const { iframe, terminal } = await setup(RendererMode.webgpu)
    await terminal.open(container(iframe.contentDocument!))
    expect(await terminal.prepareSurface()).toBe('ready')
    let received: TerminalSubmittedText | undefined
    terminal.onText((event) => {
      if (event.rows[0]?.text.trimEnd() !== 'done') return
      received = event
      if (action === 'close') iframe.remove()
      else terminal.dispose()
    })
    terminal.write('done')
    await expect.poll(() => terminal.element).toBeUndefined()
    expect(text(received?.rowPatches)).toEqual(['done'])
    if (action === 'close') expect(terminal.visibleLines()[0]?.trimEnd()).toBe('done')
  },
)
