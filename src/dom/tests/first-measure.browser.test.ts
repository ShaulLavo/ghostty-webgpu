import { afterAll, beforeAll, expect, it, onTestFinished } from 'vitest'
import { GhosttyRuntime } from '../../core/runtime.js'
import { RendererMode } from '../../render/shared/types.js'
import { testFontUrl } from '../../tests/fonts.js'
import { Terminal } from '../terminal.js'
import { addFont, container, iframeDocument } from './font-documents.js'

const family = 'First Measure Test'
const reference = 'First Measure Reference'

let runtime: GhosttyRuntime
beforeAll(async () => {
  runtime = await GhosttyRuntime.create()
})
afterAll(() => runtime.dispose())

async function create(name: string) {
  const terminal = await Terminal.create({
    runtime: { kind: 'borrowed', runtime },
    rendererMode: RendererMode.canvas2dFillText,
    presentation: 'immediate',
    accessibility: false,
    scrollbar: false,
    appearance: { font: { family: `"${name}"`, size: 20 }, cursor: { blink: false } },
  })
  onTestFinished(() => terminal.dispose())
  return terminal
}

function nextFrame(terminal: Terminal) {
  return new Promise<void>((resolve) => {
    const subscription = terminal.on('frame', () => {
      subscription.dispose()
      resolve()
    })
    terminal.refresh(0, terminal.geometry().rows - 1)
  })
}

it('measures a loaded font added between opening and the first preparation', async () => {
  await addFont(document, reference, testFontUrl)
  const expected = await create(reference)
  await expected.open(container(document))
  expect(await expected.prepareSurface()).toBe('ready')
  const frame = iframeDocument()
  const terminal = await create(family)
  await terminal.open(container(frame))
  terminal.write('a=>b')
  await nextFrame(terminal)
  await addFont(frame, family, testFontUrl)
  await new Promise(requestAnimationFrame)
  expect(await terminal.prepareSurface()).toBe('ready')
  await nextFrame(terminal)
  expect([terminal.canvas!.width, terminal.canvas!.height]).toEqual([
    expected.canvas!.width,
    expected.canvas!.height,
  ])
})
