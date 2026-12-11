import { requireWorkerWebGl } from '../../render/tests/worker-webgl-capability.js'
import { testFontUrl } from '../../tests/fonts.js'
import { afterEach, describe, expect, it } from 'vitest'
import { Terminal as MainTerminal } from '../../../dist/index.js'
import { Terminal as WorkerTerminal } from '../../../dist/worker/index.js'
import type { TerminalApi } from '../../../dist/dom/terminal-api.js'

const cleanups: Array<() => unknown> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup()
})
const family = 'ClearConformanceTest'
const decoder = new TextDecoder()
const assets = {
  wasm: new URL('../../../ghostty-vt.wasm', import.meta.url).href,
  bridge: new URL('../../../bridge.wasm', import.meta.url).href,
}
const arrowUp = { action: 'press', code: 'ArrowUp', composing: false, text: '' } as const

async function eventually(condition: () => boolean | Promise<boolean>) {
  const deadline = performance.now() + 5000
  while (!(await condition())) {
    if (performance.now() > deadline) expect.fail('Cleared terminal frame did not settle')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

async function create(mode: 'main' | 'worker'): Promise<TerminalApi> {
  if (mode === 'worker') await requireWorkerWebGl()
  const root = document.createElement('div')
  root.style.cssText = 'width:400px;height:100px;position:relative'
  document.body.append(root)
  cleanups.push(() => root.remove())
  const appearance = { font: { family, size: 16 }, cursor: { blink: false } }
  const terminal = await createTerminal(mode, appearance)
  cleanups.push(() => terminal.dispose())
  await terminal.open(root)
  return terminal
}

async function createTerminal(
  mode: 'main' | 'worker',
  appearance: { font: { family: string; size: number }; cursor: { blink: boolean } },
): Promise<TerminalApi> {
  if (mode === 'worker') {
    return WorkerTerminal.create({
      appearance,
      assets,
      backend: 'webgl',
      fonts: [{ family, source: { url: testFontUrl } }],
    })
  }
  const face = await new FontFace(family, `url(${JSON.stringify(testFontUrl)})`).load()
  document.fonts.add(face)
  cleanups.push(() => document.fonts.delete(face))
  return MainTerminal.create({
    appearance,
    rendererMode: 'canvas2d-fill-text',
    runtime: { kind: 'owned', options: assets },
  })
}

function pointer(terminal: TerminalApi, type: string, buttons: number) {
  const canvas = terminal.canvas!
  const bounds = canvas.getBoundingClientRect()
  const summary = terminal.submittedFrame!
  canvas.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      pointerId: 1,
      pointerType: 'mouse',
      button: 0,
      buttons,
      clientX: bounds.left + summary.padding.left + summary.font.cssCellWidth * 1.2,
      clientY: bounds.top + summary.padding.top + summary.font.cssCellHeight * 0.5,
    }),
  )
}

async function texts(terminal: TerminalApi, start: number, end: number): Promise<string[]> {
  const lines = await terminal.readLines(start, end)
  return lines.map((line) => line.text)
}

describe.each(['main', 'worker'] as const)('%s Terminal.clear()', (mode) => {
  it('clears screen, scrollback and selection while the parser is idle', async () => {
    const terminal = await create(mode)
    const { rows } = await terminal.geometry()
    await terminal.write(Array.from({ length: rows + 4 }, (_, row) => `row ${row}`).join('\r\n'))
    await terminal.selectAll()
    expect(await terminal.lineCount()).toBeGreaterThan(rows)

    await terminal.clear()

    expect(await terminal.lineCount()).toBe(rows)
    expect((await texts(terminal, 0, rows)).every((line) => line === '')).toBe(true)
    expect(await terminal.getSelection()).toBeUndefined()
    expect((await terminal.geometry()).cursor).toMatchObject({ x: 0, y: 0 })
  })

  it('waits for a CSI split across writes and keeps its style on the output after it', async () => {
    const terminal = await create(mode)
    await terminal.write('old\r\nrows\u001b[3')
    await terminal.clear()
    await terminal.write(';4')
    expect(await texts(terminal, 0, 2)).toEqual(['old', 'rows'])

    await terminal.write('mred\u001b[0m plain')
    expect(await texts(terminal, 0, 2)).toEqual(['red plain', ''])
    const painted = async () => (await terminal.frameSnapshot())?.rows[0]
    await eventually(async () => (await painted())?.text.trimEnd() === 'red plain')
    const cells = (await painted())!.renderCells
    expect(cells[0]!.style).toMatchObject({ italic: true, underline: 1 })
    expect(cells[4]!.style?.italic ?? false).toBe(false)
  })

  it('clears at once around split and malformed UTF-8', async () => {
    const terminal = await create(mode)
    await terminal.write(Uint8Array.of(0x61, 0xf0))
    await terminal.clear()
    expect(await texts(terminal, 0, 1)).toEqual([''])
    await terminal.write(Uint8Array.of(0x9f, 0x98, 0x84, 0xf0))
    await terminal.clear()
    await terminal.write('ABC')
    expect(await texts(terminal, 0, 1)).toEqual(['\uFFFDABC'])
  })

  it('cancels with an error event when a sequence stays open for 64 KiB', async () => {
    const terminal = await create(mode)
    const operations: string[] = []
    terminal.on('error', ({ operation }) => operations.push(operation))
    await terminal.write('old\u001b]0;')
    await terminal.clear()
    await terminal.write('x'.repeat(64 * 1024))
    await eventually(() => operations.includes('terminal.clear'))
    await terminal.write('\u0007new')
    expect(await texts(terminal, 0, 1)).toEqual(['oldnew'])
  })

  it('leaves application mouse reporting alone', async () => {
    const terminal = await create(mode)
    const output: string[] = []
    terminal.onData(({ bytes }) => output.push(decoder.decode(bytes)))
    await terminal.write('\u001b[?1000h')
    await eventually(() => terminal.submittedFrame !== undefined)
    pointer(terminal, 'pointerdown', 1)
    await eventually(() => output.join('').includes('\u001b[M '))
    await terminal.clear()
    await terminal.geometry()
    expect(output.join('')).not.toContain('\u001b[M#')
    pointer(terminal, 'pointerup', 0)
    await eventually(() => output.join('').includes('\u001b[M#'))
    expect(output.join('').split('\u001b[M#')).toHaveLength(2)
  })

  it('waits for an OSC split across writes and keeps the output after it', async () => {
    const terminal = await create(mode)
    const titles: string[] = []
    terminal.on('title', (title) => titles.push(title))
    await terminal.write('old\u001b]0;par')
    await terminal.clear()
    await terminal.write('ser\u0007next')
    expect(await texts(terminal, 0, 1)).toEqual(['next'])
    await eventually(() => titles.includes('parser'))
  })

  it('renders output written right after a clear', async () => {
    const terminal = await create(mode)
    await terminal.write('before\r\nstale')
    await eventually(() => terminal.visibleLines()[1]?.trimEnd() === 'stale')
    await terminal.clear()
    await terminal.write('after')
    await eventually(() => terminal.visibleLines()[0]?.trimEnd() === 'after')
    expect(
      terminal
        .visibleLines()
        .slice(1)
        .every((line) => line.trim() === ''),
    ).toBe(true)
  })

  it('flushes batched output before clearing', async () => {
    const terminal = await create(mode)
    const queued = terminal.writeBatched('queued')
    await terminal.clear()
    await queued
    expect(await texts(terminal, 0, 1)).toEqual([''])
  })

  it('keeps bracketed paste and cursor-key modes', async () => {
    const terminal = await create(mode)
    await terminal.write('\u001b[?2004h\u001b[?1htext\u001b[3')
    await terminal.clear()
    await terminal.write('1m')
    expect(await texts(terminal, 0, 1)).toEqual([''])
    expect(decoder.decode(await terminal.paste('a'))).toBe('\u001b[200~a\u001b[201~')
    expect(decoder.decode(await terminal.key(arrowUp))).toBe('\u001bOA')
    await terminal.clear()
    expect(decoder.decode(await terminal.paste('b'))).toBe('\u001b[200~b\u001b[201~')
    expect(decoder.decode(await terminal.key(arrowUp))).toBe('\u001bOA')
  })
})
