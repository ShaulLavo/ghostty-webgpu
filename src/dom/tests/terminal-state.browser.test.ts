import { afterEach, expect, expectTypeOf, it, vi } from 'vitest'
import {
  fitTerminalFont,
  GhosttyError,
  SerializeStateDeferredError,
  Terminal,
  TerminalSession,
  type GhosttyWebGpuTerminalOptions,
} from '../../../dist/index.js'
import type {
  Terminal as WorkerTerminal,
  WorkerTerminalOptions,
} from '../../../dist/worker/index.js'

const cleanups: Array<() => void> = []
const grid = { columns: 22, rows: 4 }
const decoder = new TextDecoder()

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

async function create(options: GhosttyWebGpuTerminalOptions = {}) {
  const terminal = await Terminal.create({
    rendererMode: 'canvas2d-fill-text',
    autoFit: false,
    ...options,
  })
  cleanups.push(() => terminal.dispose())
  return terminal
}

async function mount(terminal: Terminal) {
  const host = document.createElement('div')
  host.style.cssText = 'width:480px;height:170px;position:relative'
  document.body.append(host)
  cleanups.push(() => host.remove())
  await terminal.open(host)
  return terminal
}

async function leader(serializable = true) {
  return mount(await create({ appearance: { grid }, serializable }))
}

function lines(terminal: Terminal) {
  return terminal.readLines(0, terminal.lineCount()).map((line) => line.text)
}

function deferral(terminal: Terminal) {
  try {
    terminal.serializeState()
  } catch (error) {
    if (error instanceof SerializeStateDeferredError) return error.reason
    throw error
  }
  throw new Error('Expected checkpoint to defer')
}

it('restores a colored alternate screen and resumes the saved main screen with its history', async () => {
  const source = await leader()
  const history = ['oldest', 'second', 'third', 'fourth', 'fifth', 'prompt']
  source.write(history.join('\r\n'))
  source.write('\x1b[?1049h\x1b[H\x1b[?1000h\x1b[?2004h\x1b[?7l\x1b[38;2;12;34;56mCPU')
  const state = source.serializeState()
  expectTypeOf(state).toEqualTypeOf<Uint8Array>()
  const view = await mount(await create({ state, appearance: { font: { size: 21 } } }))

  expect(view.geometry().cellHeight).not.toBe(source.geometry().cellHeight)
  expect(view.geometry()).toMatchObject({
    ...grid,
    autowrap: false,
    cursor: source.geometry().cursor,
  })
  expect(view.inputModes).toEqual({ alternateScreen: true, mouseReporting: true })
  expect(decoder.decode(view.paste('a'))).toBe('\x1b[200~a\x1b[201~')
  expect(lines(view)).toEqual(lines(source))
  await expect.poll(() => view.visibleLines()[0]?.trimEnd()).toBe('CPU')
  expect(view.frameSnapshot()?.rows[0]?.renderCells[0]?.foreground).toEqual({ r: 12, g: 34, b: 56 })

  for (const terminal of [source, view]) terminal.write('\x1b[?1049l!')
  expect(view.inputModes.alternateScreen).toBe(false)
  expect(lines(view)).toEqual(lines(source))
  expect(lines(view)).toEqual(history.slice(0, -1).concat('prompt!'))
  expect(view.geometry().cursor).toEqual(source.geometry().cursor)
  await expect.poll(() => view.visibleLines().at(-1)?.trimEnd()).toBe('prompt!')
})

it('resumes unfinished input once and lets one owner forward replies', async () => {
  const source = await leader()
  const forwarded: string[] = []
  source.onData(({ bytes }) => forwarded.push(decoder.decode(bytes)))
  source.write('\x1b[?1004h\x1b[5n\x1b]0;part')
  expect(forwarded).toEqual(['\x1b[0n'])
  const view = await create({ state: source.serializeState() })
  const replies: string[] = []
  const titles: string[] = []
  view.onData(({ origin, bytes }) => {
    if (origin === 'reply') replies.push(decoder.decode(bytes))
    else forwarded.push(decoder.decode(bytes))
  })
  view.on('title', (title) => titles.push(title))
  await mount(view)
  expect(replies).toEqual([])
  expect(titles).toEqual([])

  for (const terminal of [source, view]) terminal.write('ial\x07ok\x1b[5n')
  expect(titles).toEqual(['partial'])
  expect(lines(view)[0]).toBe('ok')
  view.focus()
  view.blur()
  expect(replies).toEqual(['\x1b[0n', '\x1b[I', '\x1b[O'])
  view.sendInput('x')
  expect(forwarded).toEqual(['\x1b[0n', '\x1b[0n', 'x'])
})

it('shares the session format across a split UTF-8 character', async () => {
  const source = await leader()
  source.write(Uint8Array.of(0xf0, 0x9f))
  const session = await TerminalSession.create({ state: source.serializeState() })
  cleanups.push(() => session.dispose())
  session.write(Uint8Array.of(0x98))
  const view = await mount(await create({ state: session.serializeState() }))
  view.write(Uint8Array.of(0x84))
  expect(lines(view)[0]).toBe('😄')
})

it('defers without flushing queued output, including during its reply callback', async () => {
  const source = await leader()
  const reasons: string[] = []
  source.onData(() => reasons.push(deferral(source)))
  source.write('A')
  const queued = source.writeBatched('B\x1b[5n')
  expect(deferral(source)).toBe('pending-write')
  expect(lines(source)[0]).toBe('A')
  await queued
  expect(reasons).toEqual(['pending-write'])
  const state = source.serializeState()
  source.write('C')
  const view = await mount(await create({ state }))
  expect(lines(view)[0]).toBe('AB')
  view.write('C')
  expect(lines(view)).toEqual(lines(source))
})

it('distinguishes empty writes from cancelled writes and preserves native deferrals', async () => {
  const source = await leader(false)
  const empty = source.writeBatched('')
  expect(deferral(source)).toBe('pending-write')
  await empty
  const controller = new AbortController()
  const cancelled = source.writeBatched('discard', { signal: controller.signal })
  controller.abort()
  await expect(cancelled).rejects.toBe(controller.signal.reason)
  expect(source.serializeState()).toBeInstanceOf(Uint8Array)
  source.write('\x1b]0;long')
  expect(deferral(source)).toBe('unfinished-sequence')
  source.clear()
  expect(deferral(source)).toBe('pending-clear')
  source.write('\x07kept')
  const view = await mount(await create({ state: source.serializeState() }))
  expect(lines(view)[0]).toBe('kept')
})

it('requires an open local host and rejects malformed state', async () => {
  expectTypeOf<WorkerTerminal>().not.toHaveProperty('serializeState')
  expectTypeOf<WorkerTerminalOptions>().not.toHaveProperty('state')
  expectTypeOf<WorkerTerminalOptions>().not.toHaveProperty('serializable')
  await expect(create({ state: Uint8Array.of(1, 2, 3) })).rejects.toBeInstanceOf(GhosttyError)
  const source = await create()
  expect(() => source.serializeState()).toThrow(/not open/)
  await mount(source)
  source.dispose()
  expect(() => source.serializeState()).toThrow(/not open/)
})

it('keeps a restored hold and applies local metrics after a theme change and release', async () => {
  const source = await leader()
  source.write('before')
  await expect.poll(() => source.visibleLines()[0]?.trimEnd()).toBe('before')
  source.write('\x1b[?2026h\rpartial')
  const state = source.serializeState()

  // Keep the native hold deadline from racing the mount on a busy browser.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const submitted: string[] = []
  let view: Terminal
  try {
    view = await create({
      state,
      appearance: { font: { size: 21 } },
      fitEnvironment: { getPixelRatio: () => 2 },
    })
    view.onText(({ rows }) => submitted.push(rows[0]!.text.trimEnd()))
    await mount(view)
    const replies: string[] = []
    view.onData(({ bytes }) => replies.push(decoder.decode(bytes)))
    view.write('\x1b[?2026$p')
    expect(replies).toEqual(['\x1b[?2026;1$y'])
    expect(lines(view)[0]).toBe('partial')
    expect(view.submittedFrame).toBeUndefined()
    expect(submitted).toEqual([])
    view.setTheme({ ...view.appearance.theme, background: { r: 3, g: 4, b: 5 } })
    view.write(' done\x1b[?2026l')
  } finally {
    vi.useRealTimers()
  }
  await expect.poll(() => submitted[0]).toBe('partial done')
  expect(view.appearance.grid).toMatchObject({ ...grid, pixelRatio: 2 })
  expect(view.geometry().cellHeight).not.toBe(source.geometry().cellHeight)
})

it('acknowledges and captures hidden output without an animation frame', async () => {
  const source = await leader()
  source.write('before')
  await expect.poll(() => source.visibleLines()[0]?.trimEnd()).toBe('before')
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] })
  let state: Uint8Array
  try {
    document.dispatchEvent(new Event('visibilitychange'))
    await source.writeBatched(' hidden')
    expect(source.visibleLines()[0]?.trimEnd()).toBe('before')
    state = source.serializeState()
  } finally {
    vi.useRealTimers()
    visibility.mockRestore()
    document.dispatchEvent(new Event('visibilitychange'))
  }
  const view = await mount(await create({ state }))
  await expect.poll(() => view.visibleLines()[0]?.trimEnd()).toBe('before hidden')
})

async function restoreHeld() {
  const source = await leader()
  source.write('\x1b[?2026hheld')
  const state = source.serializeState()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    return await mount(
      await create({
        state,
        appearance: { font: { size: 21 } },
        fitEnvironment: { getPixelRatio: () => 2 },
      }),
    )
  } finally {
    vi.useRealTimers()
  }
}

function measuredCells(view: Terminal) {
  const font = fitTerminalFont(document, view.appearance.font, 2)
  return { cellWidth: font.cssCellWidth, cellHeight: font.cssCellHeight, pixelRatio: 2 }
}

it.each([
  { columns: 30 },
  { columns: 30, cellWidth: 17 },
  { columns: 30, cellHeight: 41 },
  { columns: 30, cellHeight: 41, cellWidth: 17 },
])(
  'fills only omitted metrics after a grid resize releases a restored hold %j',
  async (requested) => {
    const view = await restoreHeld()
    const replies: string[] = []
    view.onData(({ bytes }) => replies.push(decoder.decode(bytes)))
    view.write('\x1b[?2026$p')
    view.setAppearance({ grid: requested })
    view.write('\x1b[?2026$p')
    expect(replies).toEqual(['\x1b[?2026;1$y', '\x1b[?2026;2$y'])
    await expect.poll(() => view.visibleLines()[0]?.trimEnd()).toBe('held')
    expect(view.appearance.grid).toMatchObject({ ...measuredCells(view), ...requested })
  },
)

it('respects explicitly repeated saved dimensions alongside a new column count', async () => {
  const view = await restoreHeld()
  const { cellWidth, cellHeight } = view.appearance.grid
  view.setAppearance({ grid: { columns: 30, cellHeight, cellWidth } })
  await expect.poll(() => view.visibleLines()[0]?.trimEnd()).toBe('held')
  expect(view.appearance.grid).toMatchObject({ columns: 30, cellWidth, cellHeight, pixelRatio: 2 })
})

it('honors a no-op cell request until release and measures the next font normally', async () => {
  const view = await restoreHeld()
  const { cellWidth, pixelRatio } = view.appearance.grid
  view.setAppearance({ grid: { cellWidth, pixelRatio } })
  expect(view.submittedFrame).toBeUndefined()
  view.write('\x1b[?2026l')
  await expect.poll(() => view.visibleLines()[0]?.trimEnd()).toBe('held')
  expect(view.appearance.grid).toMatchObject({
    cellWidth,
    cellHeight: Math.round(measuredCells(view).cellHeight),
    pixelRatio,
  })
  view.setFont({ size: 26 })
  expect(view.appearance.grid).toMatchObject(measuredCells(view))
})

it('keeps both explicit changes made before the deferred measurement runs', async () => {
  const view = await restoreHeld()
  view.setAppearance({ grid: { cellWidth: 17 } })
  view.setAppearance({ grid: { cellHeight: 41 } })
  await expect.poll(() => view.visibleLines()[0]?.trimEnd()).toBe('held')
  expect(view.appearance.grid).toMatchObject({ cellWidth: 17, cellHeight: 41, pixelRatio: 2 })
})
