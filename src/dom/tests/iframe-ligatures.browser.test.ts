/// <reference types="vite/client" />
import tableUrl from '@fontsource/jetbrains-mono/files/jetbrains-mono-latin-400-normal.woff?url'
import plainUrl from '../../../bench/fixtures/correctness/NotoSansMono-Regular.ttf?url'
import { afterAll, beforeAll, expect, it, onTestFinished } from 'vitest'
import { GhosttyRuntime } from '../../core/runtime.js'
import type { TerminalLigatures } from '../../render/shared/ligatures/finder.js'
import { RendererMode } from '../../render/shared/types.js'
import { testFontUrl } from '../../tests/fonts.js'
import { Terminal } from '../terminal.js'

// JetBrains Mono joins `=>`; Noto Sans Mono does not.
const joining = testFontUrl
const plain = new URL(plainUrl, import.meta.url).href
// Not every browser can unpack the WOFF2 file to read its table.
const joiningTable = new URL(tableUrl, import.meta.url)
const family = 'Iframe Ligature Test'
const joiningReference = 'Iframe Ligature Joining'
const plainReference = 'Iframe Ligature Plain'

let runtime: GhosttyRuntime
beforeAll(async () => {
  runtime = await GhosttyRuntime.create()
})
afterAll(() => runtime.dispose())

async function addFont(doc: Document, name: string, url: string) {
  const { FontFace } = doc.defaultView as Window & typeof globalThis
  const face = new FontFace(name, `url(${url})`)
  doc.fonts.add(await face.load())
  onTestFinished(() => void doc.fonts.delete(face))
}

function container(doc: Document) {
  const host = doc.createElement('div')
  host.style.cssText = 'width:360px;height:160px'
  doc.body.append(host)
  onTestFinished(() => host.remove())
  return host
}

/** An iframe whose font of the shared family name differs from the page's. */
async function fontDocuments(pageFont: string, frameFont: string) {
  const iframe = document.createElement('iframe')
  iframe.style.cssText = 'width:400px;height:200px'
  document.body.append(iframe)
  onTestFinished(() => iframe.remove())
  const frame = iframe.contentDocument!
  await addFont(document, family, pageFont)
  await addFont(frame, family, frameFont)
  await addFont(document, joiningReference, joining)
  await addFont(document, plainReference, plain)
  return frame
}

async function open(host: HTMLElement, name: string, ligatures: TerminalLigatures) {
  const terminal = await Terminal.create({
    runtime: { kind: 'borrowed', runtime },
    rendererMode: RendererMode.canvas2dFillText,
    presentation: 'immediate',
    accessibility: false,
    scrollbar: false,
    ligatures,
    appearance: { font: { family: `"${name}"`, size: 20 }, cursor: { blink: false } },
  })
  onTestFinished(() => terminal.dispose())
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
