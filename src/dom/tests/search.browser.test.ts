import { afterEach, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { saveScreenshot } from '../../tests/artifacts.js'
import { Terminal as WorkerTerminal, TerminalWorkerPool } from '../../../dist/worker/index.js'
import { Terminal } from '../terminal.js'
import type { TerminalApi } from '../terminal-api.js'
import { DomTerminalRenderer } from '../../render/dom/renderer.js'
import { requireWebGpu } from '../../render/tests/webgpu-capability.js'
import { requireWorkerWebGl } from '../../render/tests/worker-webgl-capability.js'
import { testFontUrl } from '../../tests/fonts.js'
import { browserHangCaps } from '../../tests/hang-caps.js'
import type { TerminalSearchEvent } from '../../term/search-types.js'

const terminals: TerminalApi[] = []
const parents: HTMLElement[] = []
const modes = [
  'dom',
  'canvas2d-fill-text',
  'canvas2d-pixels',
  'webgl2',
  'webgpu',
  'worker-gl',
  'worker-gpu',
] as const
const wait = { timeout: browserHangCaps.wait }

afterEach(async () => {
  for (const terminal of terminals.splice(0)) await terminal.dispose()
  for (const parent of parents.splice(0)) parent.remove()
})

function container() {
  const parent = document.createElement('div')
  parent.style.cssText = 'width:540px;height:230px'
  document.body.append(parent)
  parents.push(parent)
  return parent
}

async function open(mode: (typeof modes)[number], pool?: TerminalWorkerPool) {
  const options = {
    appearance: {
      grid: { columns: 40, rows: 8 },
      font: { size: 15 },
      cursor: { blink: false },
      scrollbackByteLimit: 20_000_000,
    },
    autoFit: false,
    padding: 7,
    bidi: true,
  }
  if (mode === 'webgpu' || mode === 'worker-gpu') requireWebGpu()
  if (mode === 'worker-gl') await requireWorkerWebGl()
  let terminal: TerminalApi
  if (mode === 'worker-gl' || mode === 'worker-gpu') {
    terminal = await WorkerTerminal.create({
      ...options,
      pool,
      backend: mode === 'worker-gl' ? 'webgl' : 'webgpu',
      fonts: [{ family: 'SearchTest', source: { url: testFontUrl } }],
    })
  } else if (mode === 'dom') {
    terminal = await Terminal.create({
      ...options,
      rendererFactory: (input) => DomTerminalRenderer.create(input),
    })
  } else {
    terminal = await Terminal.create({ ...options, rendererMode: mode, presentation: 'immediate' })
  }
  terminals.push(terminal)
  const errors: unknown[] = []
  terminal.on('error', (event) => errors.push(event))
  await terminal.open(container())
  let state: TerminalSearchEvent | undefined
  terminal.on('search', (event) => {
    state = event
  })
  return { terminal, errors, state: () => state }
}

function marks(terminal: TerminalApi) {
  return terminal.element?.querySelector<HTMLCanvasElement>('[data-ghostty-search]')
}

function alpha(terminal: TerminalApi, x: number, y: number) {
  return marks(terminal)?.getContext('2d')?.getImageData(x, y, 1, 1).data[3] ?? 0
}

it.each(modes)('projects history matches through %s and keeps selection intact', async (mode) => {
  const { terminal, state, errors } = await open(mode)
  await terminal.write('first FIND\r\n' + 'log\r\n'.repeat(2400) + 'find 界 👩‍💻')
  await terminal.selectRange({ x: 0, y: 0 }, { x: 4, y: 0 })
  expect(await terminal.getSelection()).toBe('first')
  await terminal.search('find')
  await vi.waitFor(() => {
    expect(state()).toMatchObject({ phase: 'complete', count: 2, index: 0 })
    expect(alpha(terminal, 0, 7)).toBeGreaterThan(0)
  }, wait)
  await terminal.searchNext()
  await vi.waitFor(() => {
    expect(terminal.visibleLines()[0]).toContain('first FIND')
    expect(state()?.index).toBe(1)
    expect(alpha(terminal, 6, 0)).toBeGreaterThan(0)
  }, wait)
  expect(marks(terminal)?.style.pointerEvents).toBe('none')
  await terminal.searchPrevious()
  await vi.waitFor(() => expect(alpha(terminal, 0, 7)).toBeGreaterThan(0), wait)
  await terminal.search('界')
  await vi.waitFor(() => {
    expect(alpha(terminal, 5, 7)).toBeGreaterThan(0)
    expect(alpha(terminal, 6, 7)).toBeGreaterThan(0)
    expect(alpha(terminal, 7, 7)).toBe(0)
  }, wait)
  await terminal.clearSearch()
  expect(marks(terminal)).toBeNull()
  expect(await terminal.getSelection()).toBe('first')
  expect(errors).toEqual([])
})

it('keeps the displayed marks until synchronized output is released and maps RTL columns', async () => {
  const { terminal, state } = await open('dom')
  await terminal.write('aאבג')
  await terminal.search('א')
  await vi.waitFor(() => expect(alpha(terminal, 3, 0)).toBeGreaterThan(0), wait)
  expect(alpha(terminal, 1, 0)).toBe(0)
  await terminal.write('\x1b[?2026h\rnew text')
  await terminal.searchNext()
  expect(alpha(terminal, 3, 0)).toBeGreaterThan(0)
  await terminal.write('\x1b[?2026l')
  await vi.waitFor(() => {
    expect(state()?.count).toBe(0)
    expect(marks(terminal)).toBeNull()
  }, wait)
})

it('isolates two terminals on one worker during output, reflow and screen switches', async () => {
  const pool = new TerminalWorkerPool({ workers: 1 })
  const a = await open('worker-gl', pool)
  const b = await open('worker-gl', pool)
  await a.terminal.write(' '.repeat(39) + 'ab')
  await b.terminal.write('test')
  await a.terminal.search('ab')
  await b.terminal.search('test')
  await vi.waitFor(() => expect(a.state()?.spans).toHaveLength(2), wait)
  await a.terminal.setAppearance({ grid: { columns: 45 } })
  await vi.waitFor(() => expect(a.state()?.spans).toHaveLength(1), wait)
  await a.terminal.write('\x1b[?1049h\x1b[Hab')
  await vi.waitFor(() => expect(a.state()).toMatchObject({ alternateScreen: true, count: 1 }), wait)
  await a.terminal.write('\x1b[?1049l')
  for (let i = 0; i < 6; i++) await a.terminal.write('log ab\r\n'.repeat(500))
  await vi.waitFor(
    () =>
      expect(a.state()).toMatchObject({ alternateScreen: false, count: 3001, phase: 'complete' }),
    wait,
  )
  expect(b.state()?.count).toBe(1)
  expect(alpha(b.terminal, 0, 0)).toBeGreaterThan(0)
  expect(a.errors.concat(b.errors)).toEqual([])
})

it.each(['canvas2d-fill-text', 'worker-gl'] as const)(
  'uses the app shortcut, navigates and restores focus on %s',
  async (mode) => {
    const { terminal, errors } = await open(mode)
    await terminal.write('first build\r\n' + 'output\r\n'.repeat(1000) + 'last build')
    const input = vi.fn()
    terminal.onData(input)
    const slot = container()
    slot.style.height = 'auto'
    slot.style.maxWidth = '100%'
    terminal.element!.parentElement!.before(slot)
    const { createFindBar } = await import('../../../site/src/examples/find.js')
    const bar = createFindBar(terminal, slot)
    try {
      terminal.focus()
      await userEvent.keyboard('{F3}build')
      const label = bar.element.querySelector('output')!
      await vi.waitFor(() => expect(label.textContent).toBe('1 of 2'), wait)
      await userEvent.keyboard('{Enter}')
      await vi.waitFor(() => {
        expect(label.textContent).toBe('2 of 2')
        expect(alpha(terminal, 6, 0)).toBeGreaterThan(0)
      }, wait)
      expect(bar.element.getBoundingClientRect().bottom).toBeLessThanOrEqual(
        terminal.element!.getBoundingClientRect().top,
      )
      if (mode === 'canvas2d-fill-text') await saveScreenshot('find-bar.png')
      await userEvent.keyboard('{Shift>}{Enter}{/Shift}')
      await vi.waitFor(() => expect(label.textContent).toBe('1 of 2'), wait)
      await userEvent.keyboard('{Escape}')
      expect(marks(terminal)).toBeNull()
      expect(document.activeElement).toBe(terminal.textarea)
      await userEvent.keyboard('{F3}build')
      await vi.waitFor(() => expect(label.textContent).toBe('1 of 2'), wait)
      await terminal.reset()
      await vi.waitFor(() => expect(label.textContent).toBe(''), wait)
      expect(bar.element.querySelector('input')!.value).toBe('')
      expect(bar.element.querySelector('button')!.disabled).toBe(true)
      await userEvent.keyboard('{Escape}')
      expect(marks(terminal)).toBeNull()
      expect(document.activeElement).toBe(terminal.textarea)
      expect(input).not.toHaveBeenCalled()
      expect(errors).toEqual([])
    } finally {
      bar.dispose()
    }
  },
)

it('reprojects onto a replacement surface after hidden output and a move', async () => {
  const terminal = await Terminal.create({ rendererMode: 'canvas2d-fill-text', padding: 9 })
  terminals.push(terminal)
  const first = container()
  await terminal.open(first)
  terminal.write('build')
  terminal.search('build')
  await vi.waitFor(() => expect(alpha(terminal, 0, 0)).toBeGreaterThan(0), wait)
  expect(await terminal.releaseSurface()).toBe('released')
  terminal.write('\r\x1b[2K    build')
  await terminal.prepareSurface()
  await vi.waitFor(() => expect(alpha(terminal, 4, 0)).toBeGreaterThan(0), wait)
  await terminal.moveTo(container())
  await terminal.prepareSurface()
  await vi.waitFor(() => {
    expect(alpha(terminal, 0, 0)).toBe(0)
    expect(alpha(terminal, 4, 0)).toBeGreaterThan(0)
  }, wait)
  expect(first.querySelector('[data-ghostty-search]')).toBeNull()
})
