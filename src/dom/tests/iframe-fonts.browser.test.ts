import { afterAll, beforeAll, expect, it, onTestFinished } from 'vitest'
import { GhosttyRuntime } from '../../core/runtime.js'
import { RendererMode } from '../../render/shared/types.js'
import { requireWebGpu } from '../../render/tests/webgpu-capability.js'
import { Terminal } from '../terminal.js'

const triangle = new URL('./fixtures/font-resource/before.woff2', import.meta.url).href
const rectangle = new URL('./fixtures/font-resource/replacement.woff2', import.meta.url).href
const family = 'IframeFontTest'
const rectangleFamily = 'IframeFontReference'

const glyphRendererModes = [
  RendererMode.canvas2dPixels,
  RendererMode.webgl2,
  RendererMode.webgpu,
] as const
type GlyphRendererMode = (typeof glyphRendererModes)[number]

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

function iframeDocument() {
  const iframe = document.createElement('iframe')
  iframe.style.cssText = 'width:400px;height:200px'
  document.body.append(iframe)
  onTestFinished(() => iframe.remove())
  return iframe.contentDocument!
}

async function open(host: HTMLElement, rendererMode: GlyphRendererMode, name = family) {
  const terminal = await Terminal.create({
    runtime: { kind: 'borrowed', runtime },
    rendererMode,
    presentation: 'immediate',
    accessibility: false,
    scrollbar: false,
    appearance: { font: { family: name, size: 20, lineHeight: 1 }, cursor: { blink: false } },
  })
  onTestFinished(() => terminal.dispose())
  await terminal.open(host)
  terminal.write('\x1b[?25lAAAA')
  expect(await terminal.prepareSurface()).toBe('ready')
  return terminal
}

// WebGL and WebGPU only keep a canvas readable while the frame that drew it is being reported.
function pixels(terminal: Terminal) {
  return new Promise<Uint8ClampedArray>((resolve) => {
    const subscription = terminal.on('frame', () => {
      subscription.dispose()
      const source = terminal.canvas!
      const copy = new OffscreenCanvas(source.width, source.height).getContext('2d')!
      copy.drawImage(source, 0, 0)
      resolve(copy.getImageData(0, 0, source.width, source.height).data)
    })
    terminal.refresh(0, terminal.geometry().rows - 1)
  })
}

it.each(glyphRendererModes)(
  "draws a terminal in an iframe with the iframe's own font (%s)",
  async (rendererMode) => {
    if (rendererMode === RendererMode.webgpu) requireWebGpu()
    const other = iframeDocument()
    await addFont(document, family, triangle)
    await addFont(document, rectangleFamily, rectangle)
    await addFont(other, family, rectangle)
    const parentFont = await open(container(document), rendererMode)
    const iframeFont = await open(container(document), rendererMode, rectangleFamily)
    const expected = await pixels(iframeFont)
    expect(await pixels(parentFont)).not.toEqual(expected)

    const opened = await open(container(other), rendererMode)
    expect(opened.canvas!.width).toBe(iframeFont.canvas!.width)
    expect(await pixels(opened)).toEqual(expected)

    await parentFont.moveTo(container(other))
    expect(await parentFont.prepareSurface()).toBe('ready')
    expect(await pixels(parentFont)).toEqual(expected)
  },
)
