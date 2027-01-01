/// <reference types="vite/client" />
import tableUrl from '@fontsource/jetbrains-mono/files/jetbrains-mono-latin-400-normal.woff?url'
import plainUrl from '../../../bench/fixtures/correctness/NotoSansMono-Regular.ttf?url'
import { afterAll, beforeAll, expect, it, onTestFinished } from 'vitest'
import { GhosttyRuntime } from '../../core/runtime.js'
import type { LigatureFinder, TerminalLigatures } from '../../render/shared/ligatures/finder.js'
import { RendererMode } from '../../render/shared/types.js'
import { requireWebGpu } from '../../render/tests/webgpu-capability.js'
import { testFontUrl } from '../../tests/fonts.js'
import { Terminal } from '../terminal.js'
import { addFace, addFont, container, iframeDocument, loadFont } from './font-documents.js'

// JetBrains Mono joins `=>`; Noto Sans Mono does not.
const joining = testFontUrl
const plain = new URL(plainUrl, import.meta.url).href
// Not every browser can unpack the WOFF2 file to read its table.
const joiningTable = new URL(tableUrl, import.meta.url)
const family = 'Iframe Ligature Test'
const joiningReference = 'Iframe Ligature Joining'
const plainReference = 'Iframe Ligature Plain'

type RendererModeName = (typeof RendererMode)[keyof typeof RendererMode]

let runtime: GhosttyRuntime
beforeAll(async () => {
  runtime = await GhosttyRuntime.create()
})
afterAll(() => runtime.dispose())

/** An iframe whose font of the shared family name differs from the page's. */
async function fontDocuments(pageFont: string, frameFont: string) {
  const frame = iframeDocument()
  await addFont(document, family, pageFont)
  await addFont(frame, family, frameFont)
  await addFont(document, joiningReference, joining)
  await addFont(document, plainReference, plain)
  return frame
}

async function create(name: string, ligatures: TerminalLigatures, rendererMode: RendererModeName) {
  const terminal = await Terminal.create({
    runtime: { kind: 'borrowed', runtime },
    rendererMode,
    presentation: 'immediate',
    accessibility: false,
    scrollbar: false,
    ligatures,
    appearance: { font: { family: `"${name}"`, size: 20 }, cursor: { blink: false } },
  })
  onTestFinished(() => terminal.dispose())
  return terminal
}

async function open(
  host: HTMLElement,
  name: string,
  ligatures: TerminalLigatures,
  rendererMode: RendererModeName = RendererMode.canvas2dFillText,
) {
  const terminal = await create(name, ligatures, rendererMode)
  await terminal.open(host)
  terminal.write('\x1b[?25la=>b')
  expect(await terminal.prepareSurface()).toBe('ready')
  return terminal
}

function pixels(terminal: Terminal) {
  const source = terminal.canvas!
  const copy = new OffscreenCanvas(source.width, source.height).getContext('2d')!
  copy.drawImage(source, 0, 0)
  return copy.getImageData(0, 0, source.width, source.height).data
}

async function reference(name: string, ligatures: TerminalLigatures) {
  return pixels(await open(container(document), name, ligatures))
}

it("joins the ligatures of the iframe's own font", async () => {
  const frame = await fontDocuments(plain, joining)
  const joined = await reference(joiningReference, true)
  expect(joined).not.toEqual(await reference(joiningReference, false))
  const terminal = await open(container(frame), family, true)
  expect(pixels(terminal)).toEqual(joined)
})

it('checks ligatures again in each document it moves to', async () => {
  const frame = await fontDocuments(plain, joining)
  const joined = await reference(joiningReference, true)
  const separate = await reference(plainReference, true)
  const terminal = await open(container(document), family, true)
  expect(pixels(terminal)).toEqual(separate)
  for (const [doc, expected] of [
    [frame, joined],
    [document, separate],
    [frame, joined],
  ] as const) {
    await terminal.moveTo(container(doc))
    expect(await terminal.prepareSurface()).toBe('ready')
    expect(pixels(terminal)).toEqual(expected)
  }
})

it('moves a terminal away from a joining font', async () => {
  const frame = await fontDocuments(joining, plain)
  const separate = await reference(plainReference, true)
  const terminal = await open(container(document), family, true)
  await terminal.moveTo(container(frame))
  expect(await terminal.prepareSurface()).toBe('ready')
  expect(pixels(terminal)).toEqual(separate)
})

it('keeps the table of a named font through a move', async () => {
  const frame = await fontDocuments(plain, joining)
  const joined = await reference(joiningReference, { font: joiningTable })
  const terminal = await open(container(document), family, { font: joiningTable })
  await terminal.moveTo(container(frame))
  expect(await terminal.prepareSurface()).toBe('ready')
  expect(pixels(terminal)).toEqual(joined)
})

const lateModes = [
  RendererMode.canvas2dFillText,
  RendererMode.canvas2dPixels,
  RendererMode.webgl2,
  RendererMode.webgpu,
] as const

/** A joining font that starts to load when text first needs it and waits for `arrive`. */
async function lateFont(doc: Document) {
  const { FontFace } = doc.defaultView as Window & typeof globalThis
  const url = new URL(
    `/__ghostty_font_loading__/joining-${crypto.randomUUID()}`,
    window.location.href,
  ).href
  const release = () => fetch(`${url}?control`, { method: 'DELETE' })
  expect((await fetch(`${url}?control`, { method: 'POST' })).ok).toBe(true)
  const face = new FontFace(family, `url("${url}")`)
  doc.fonts.add(face)
  onTestFinished(async () => {
    doc.fonts.delete(face)
    await release()
  })
  return async function arrive() {
    await expect.poll(async () => (await fetch(`${url}?waiting`)).json()).toBe(true)
    expect(face.status).toBe('loading')
    await release()
    await face.loaded
    await doc.fonts.ready
  }
}

// WebGL and WebGPU only keep a canvas readable while the frame that drew it is being reported.
function framePixels(terminal: Terminal) {
  return new Promise<Uint8ClampedArray>((resolve) => {
    const subscription = terminal.on('frame', () => {
      subscription.dispose()
      resolve(pixels(terminal))
    })
    terminal.refresh(0, terminal.geometry().rows - 1)
  })
}

async function lateReference(rendererMode: RendererModeName) {
  await addFont(document, joiningReference, joining)
  const joined = await framePixels(
    await open(container(document), joiningReference, true, rendererMode),
  )
  const separate = await framePixels(
    await open(container(document), joiningReference, false, rendererMode),
  )
  expect(joined).not.toEqual(separate)
  return joined
}

it.each(lateModes)('joins once a font loads after the move (%s)', async (rendererMode) => {
  if (rendererMode === RendererMode.webgpu) requireWebGpu()
  const joined = await lateReference(rendererMode)
  const frame = iframeDocument()
  const arrive = await lateFont(frame)
  const terminal = await open(container(document), family, true, rendererMode)
  await terminal.moveTo(container(frame))
  expect(await terminal.prepareSurface()).toBe('ready')
  expect(await framePixels(terminal)).not.toEqual(joined)
  await arrive()
  await expect.poll(() => framePixels(terminal)).toEqual(joined)
})

it.each(lateModes)(
  'joins when a font loads between the move and its first preparation (%s)',
  async (rendererMode) => {
    if (rendererMode === RendererMode.webgpu) requireWebGpu()
    const joined = await lateReference(rendererMode)
    const frame = iframeDocument()
    const arrive = await lateFont(frame)
    const terminal = await open(container(document), family, true, rendererMode)
    await terminal.moveTo(container(frame))
    await arrive()
    expect(await terminal.prepareSurface()).toBe('ready')
    await expect.poll(() => framePixels(terminal)).toEqual(joined)
  },
)

it.each(lateModes.flatMap((mode) => [[mode, 'the page'] as const, [mode, 'an iframe'] as const]))(
  'joins when a terminal opens while its font loads (%s in %s)',
  async (rendererMode, place) => {
    if (rendererMode === RendererMode.webgpu) requireWebGpu()
    const joined = await lateReference(rendererMode)
    const doc = place === 'the page' ? document : iframeDocument()
    const arrive = await lateFont(doc)
    const terminal = await open(container(doc), family, true, rendererMode)
    expect(await framePixels(terminal)).not.toEqual(joined)
    await arrive()
    await expect.poll(() => framePixels(terminal)).toEqual(joined)
  },
)

it('keeps its joins when a move is aborted', async () => {
  const frame = await fontDocuments(joining, plain)
  const joined = await reference(joiningReference, true)
  const separate = await reference(plainReference, true)
  const terminal = await open(container(document), family, true)
  const abort = new AbortController()
  const destination = container(frame)
  // The move has chosen the iframe's check by the time its elements are reported.
  const observer = new MutationObserver(() => abort.abort())
  observer.observe(destination, { childList: true })
  onTestFinished(() => observer.disconnect())
  await expect(terminal.moveTo(destination, { signal: abort.signal })).rejects.toThrow()
  expect(abort.signal.aborted).toBe(true)
  terminal.clearTextureAtlas()
  expect(await terminal.prepareSurface()).toBe('ready')
  expect(pixels(terminal)).toEqual(joined)
  await terminal.moveTo(container(frame))
  expect(await terminal.prepareSurface()).toBe('ready')
  expect(pixels(terminal)).toEqual(separate)
})

/** Adds a face that finished loading beforehand, which the browser does not report. */
async function addLoadedFont(doc: Document) {
  const face = await loadFont(doc, family, joining)
  expect(face.status).toBe('loaded')
  let reported = false
  // Firefox still completes an empty list.
  doc.fonts.addEventListener('loadingdone', ({ fontfaces }) => {
    reported ||= fontfaces.includes(face)
  })
  addFace(doc, face)
  await new Promise(requestAnimationFrame)
  expect(reported).toBe(false)
}

/** The joining font as two faces, so `=>` stays apart while the cell size is the same. */
async function addSplitFont(doc: Document) {
  await addFont(doc, family, joining, { unicodeRange: 'U+3D' })
  await addFont(doc, family, joining, { unicodeRange: 'U+0-3C, U+3E-10FFFF' })
}

it.each(lateModes)(
  'joins with a loaded font added between the move and its first preparation (%s)',
  async (rendererMode) => {
    if (rendererMode === RendererMode.webgpu) requireWebGpu()
    const joined = await lateReference(rendererMode)
    await addFont(document, family, joining)
    const terminal = await open(container(document), family, true, rendererMode)
    const frame = iframeDocument()
    await terminal.moveTo(container(frame))
    await addLoadedFont(frame)
    expect(await terminal.prepareSurface()).toBe('ready')
    expect(await framePixels(terminal)).toEqual(joined)
  },
)

it('joins with a loaded font added while the first preparation waits for a size', async () => {
  const joined = await lateReference(RendererMode.canvas2dFillText)
  await addFont(document, family, joining)
  const terminal = await open(container(document), family, true)
  const frame = iframeDocument()
  const host = container(frame)
  await terminal.moveTo(host)
  host.style.display = 'none'
  const ready = terminal.prepareSurface()
  await addLoadedFont(frame)
  host.style.display = ''
  expect(await ready).toBe('ready')
  expect(await framePixels(terminal)).toEqual(joined)
})

it('joins with a loaded font added between opening and the first preparation', async () => {
  const joined = await lateReference(RendererMode.canvas2dFillText)
  await addFont(document, family, joining)
  const frame = iframeDocument()
  await addSplitFont(frame)
  const terminal = await create(family, true, RendererMode.canvas2dFillText)
  await terminal.open(container(frame))
  terminal.write('\x1b[?25la=>b')
  expect(await framePixels(terminal)).not.toEqual(joined)
  await addLoadedFont(frame)
  expect(await terminal.prepareSurface()).toBe('ready')
  expect(await framePixels(terminal)).toEqual(joined)
})

it('joins with a loaded font added before a new size', async () => {
  const size = { font: { size: 24 } }
  await addFont(document, joiningReference, joining)
  const expected = await open(container(document), joiningReference, true)
  expected.setAppearance(size)
  await addFont(document, family, joining)
  const frame = iframeDocument()
  const terminal = await open(container(document), family, true)
  await terminal.moveTo(container(frame))
  expect(await terminal.prepareSurface()).toBe('ready')
  await addLoadedFont(frame)
  terminal.setAppearance(size)
  const wanted = await framePixels(expected)
  await expect.poll(() => framePixels(terminal)).toEqual(wanted)
})

it('uses the document its host went to while the move was pending', async () => {
  const frame = await fontDocuments(joining, plain)
  const joined = await reference(joiningReference, true)
  const terminal = await open(container(document), family, true)
  const host = container(frame)
  const moving = terminal.moveTo(host)
  document.body.append(host)
  await moving
  expect(terminal.element!.ownerDocument).toBe(document)
  expect(await terminal.prepareSurface()).toBe('ready')
  expect(pixels(terminal)).toEqual(joined)
})

function check(terminal: Terminal) {
  return (terminal as unknown as { ligatures?: LigatureFinder }).ligatures
}

it('drops the check of a document that closes', async () => {
  const frame = await fontDocuments(plain, joining)
  const separate = await reference(plainReference, true)
  const terminal = await open(container(frame), family, true)
  expect(check(terminal)).toBeDefined()
  frame.defaultView!.frameElement!.remove()
  await expect.poll(() => check(terminal)).toBeUndefined()
  await terminal.moveTo(container(document))
  expect(await terminal.prepareSurface()).toBe('ready')
  expect(pixels(terminal)).toEqual(separate)
})

it('drops the check when the terminal is disposed, also while it opens', async () => {
  const terminal = await open(container(document), family, true)
  expect(check(terminal)).toBeDefined()
  terminal.dispose()
  expect(check(terminal)).toBeUndefined()
  const early = await create(family, true, RendererMode.canvas2dFillText)
  const opening = early.open(container(document))
  early.dispose()
  await expect(opening).rejects.toThrow()
  expect(check(early)).toBeUndefined()
})
