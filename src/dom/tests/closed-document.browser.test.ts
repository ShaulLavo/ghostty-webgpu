import { afterAll, beforeAll, expect, it, onTestFinished } from 'vitest'
import { GhosttyRuntime } from '../../core/runtime.js'
import { RendererMode } from '../../render/shared/types.js'
import { requireWebGpu } from '../../render/tests/webgpu-capability.js'
import type { LocalTerminalExecution } from '../execution-local.js'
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

it.each(modes)('lets go of a closed document and shows its screen elsewhere (%s)', async (mode) => {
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
