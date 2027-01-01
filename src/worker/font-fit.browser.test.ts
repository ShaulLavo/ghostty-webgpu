import { expect, it, onTestFinished } from 'vitest'
import { Terminal, type TerminalGrid } from '../../dist/index.js'
import {
  Terminal as WorkerTerminal,
  TerminalWorkerPool,
  type WorkerTerminalOptions,
} from '../../dist/worker/index.js'
import { requireWorkerWebGl } from '../render/tests/worker-webgl-capability.js'
import { testFontUrl } from '../tests/fonts.js'

const family = 'FitTestMono'

async function mount(
  mode: 'page' | 'worker' | 'pooled',
  width: number,
  options: Pick<WorkerTerminalOptions, 'autoFit' | 'padding' | 'scrollbar' | 'fitEnvironment'> = {},
  grid: Partial<TerminalGrid> = { columns: 7, rows: 3 },
  opened: (terminal: Terminal | WorkerTerminal) => void = () => {},
) {
  if (mode !== 'page') await requireWorkerWebGl()
  const host = document.createElement('div')
  host.style.cssText = `width:${width}px;height:100px`
  document.body.append(host)
  onTestFinished(() => host.remove())
  const common = {
    appearance: { font: { family, size: 14 }, grid },
    padding: 0.4,
    scrollbar: false as const,
    fitEnvironment: { getPixelRatio: () => 1 },
    ...options,
  }
  const pool = mode === 'pooled' ? new TerminalWorkerPool({ workers: 1 }) : undefined
  const terminal =
    mode === 'page'
      ? await createPage(common)
      : await WorkerTerminal.create({
          ...common,
          backend: 'webgl',
          fonts: [{ family, source: { url: testFontUrl } }],
          pool,
        })
  onTestFinished(() => terminal.dispose())
  terminal.on('open', () => opened(terminal))
  await terminal.open(host)
  await expect.poll(() => terminal.submittedFrame).toBeDefined()
  return { host, terminal }
}

async function createPage(options: Parameters<typeof Terminal.create>[0]) {
  const face = await new FontFace(family, `url(${JSON.stringify(testFontUrl)})`).load()
  document.fonts.add(face)
  onTestFinished(() => {
    document.fonts.delete(face)
  })
  return Terminal.create({ ...options, rendererMode: 'canvas2d-fill-text' })
}

for (const mode of ['page', 'worker'] as const) {
  it(`${mode} fits whole cells after rounding each inset and refits from requested padding`, async () => {
    let ratio = 1
    let notify = () => {}
    const { terminal, host } = await mount(mode, 80, {
      fitEnvironment: {
        getPixelRatio: () => ratio,
        subscribePixelRatio(callback) {
          notify = callback
          return () => {}
        },
      },
    })
    const frame = terminal.submittedFrame!
    expect(frame.grid).toMatchObject({ cellWidth: 8, columns: 10 })
    expect(frame.padding).toEqual({ bottom: 0, left: 0, right: 0, top: 0 })
    expect(terminal.canvas!.style.paddingLeft).toBe('0px')
    host.style.height = `${frame.grid.cellHeight * 2}px`
    await expect.poll(() => terminal.submittedFrame?.grid.rows).toBe(2)
    expect(await terminal.geometry()).toMatchObject({ columns: 10, rows: 2 })
    ratio = 2
    notify()
    await expect.poll(() => terminal.submittedFrame?.grid.pixelRatio).toBe(2)
    expect(terminal.submittedFrame!.padding).toEqual({
      bottom: 0.5,
      left: 0.5,
      right: 0.5,
      top: 0.5,
    })
    expect(terminal.canvas!.style.paddingLeft).toBe('0.5px')
    expect(terminal.submittedFrame!.grid.columns).toBe(9)
  })

  it.each([
    [3, 30],
    [Math.fround(0.9), 9],
  ])(`${mode} fits the last column at DPR %s`, async (ratio, columns) => {
    const { terminal } = await mount(mode, 250, {
      padding: 0,
      fitEnvironment: { getPixelRatio: () => ratio },
    })
    const { deviceCharWidth, pixelRatio } = terminal.submittedFrame!.font
    await terminal.setFont({ letterSpacing: (25 - deviceCharWidth) / pixelRatio })
    // The page schedules its font fit for the next frame. Write into the fitted grid.
    await terminal.prepareSurface()
    expect(terminal.submittedFrame?.font.deviceCellWidth).toBe(25)
    expect(terminal.submittedFrame?.grid).toMatchObject({ columns, pixelRatio: ratio })
    await terminal.write('A'.repeat(columns))
    expect((await terminal.geometry()).cursor.y).toBe(0)
  })

  it(`${mode} waits when rounded padding and scrollbar fill the host at 110%`, async () => {
    const { terminal, host } = await mount(mode, 200, {
      padding: { left: 12, right: 1 },
      scrollbar: { width: 17 },
      fitEnvironment: { getPixelRatio: () => Math.fround(1.1) },
    })
    await terminal.releaseSurface()
    const initial = await terminal.geometry()
    host.style.width = '30px'
    const pending = terminal.prepareSurface()
    const measured = await terminal.geometry()
    await terminal.releaseSurface()
    expect(measured.columns).toBe(initial.columns)
    expect(await pending).toBe('cancelled')
    host.style.width = '31px'
    expect(await terminal.prepareSurface()).toBe('ready')
    expect((await terminal.geometry()).columns).toBe(2)
  })

  it(`${mode} keeps at least two columns for a narrow auto-fit host`, async () => {
    const { terminal } = await mount(mode, 10)
    expect(terminal.submittedFrame!.grid.columns).toBe(2)
  })

  it(`${mode} reserves a device pixel for a positive scrollbar`, async () => {
    const { terminal, host } = await mount(mode, 81, { scrollbar: { width: 0.2 } })
    expect(terminal.submittedFrame!.grid.columns).toBe(10)
    expect(host.querySelector<HTMLElement>('.ghostty-webgpu-scrollbar')!.style.width).toBe('1px')
  })

  it(`${mode} submits changed font metrics on a fixed grid`, async () => {
    const { terminal } = await mount(mode, 80, { autoFit: false })
    const metrics = { unitsPerEm: 1000, underlineThickness: 50 }
    await terminal.setFont({ metrics })
    expect(terminal.appearance.font.metrics).toEqual(metrics)
    await expect.poll(() => terminal.submittedFrame?.font.settings.metrics).toEqual(metrics)
    expect(terminal.submittedFrame!.grid).toMatchObject({ columns: 7, rows: 3 })
    expect(terminal.submittedFrame!.padding.left).toBe(0.4)
  })
}

const fixedModes = ['page', 'worker', 'pooled'] as const
const fixedGrid = { columns: 20, rows: 4 }
const decoder = new TextDecoder()

it.each(fixedModes)('%s keeps synchronized output held through fixed-grid zoom', async (mode) => {
  const { terminal } = await mount(mode, 420, { autoFit: false }, fixedGrid)
  const replies: string[] = []
  const shown: string[] = []
  terminal.onData(({ bytes }) => replies.push(decoder.decode(bytes)))
  terminal.onText(({ rows }) => shown.push(rows[0]!.text.trimEnd()))
  await terminal.write('safe')
  expect(await terminal.prepareSurface()).toBe('ready')
  const before = terminal.appearance.grid

  await terminal.write('\x1b[?2026h\rhalf\x1b[?2026$p')
  await terminal.setFont({ size: 22 })
  await terminal.write('\x1b[?2026$p')
  expect(await terminal.prepareSurface()).toBe('ready')
  expect({
    replies,
    grid: terminal.appearance.grid,
    visible: terminal.visibleLines()[0]?.trimEnd(),
  }).toEqual({ replies: ['\x1b[?2026;1$y', '\x1b[?2026;1$y'], grid: before, visible: 'safe' })
  expect((await terminal.readLines(0, 1))[0]?.text).toBe('half')

  await terminal.write('\rfull\x1b[?2026l')
  await expect.poll(() => terminal.appearance.grid.cellWidth).toBeGreaterThan(before.cellWidth)
  expect(await terminal.prepareSurface()).toBe('ready')
  expect(terminal.visibleLines()[0]?.trimEnd()).toBe('full')
  expect(shown).toContain('full')
  expect(shown).not.toContain('half')
  const { font, grid } = terminal.submittedFrame!
  expect(font.settings.size).toBe(22)
  expect(terminal.appearance.grid).toEqual(grid)
  expect(grid).toEqual({
    ...fixedGrid,
    cellWidth: font.cssCellWidth,
    cellHeight: font.cssCellHeight,
    pixelRatio: 1,
  })
})

it.each(fixedModes)('%s releases synchronized output on an explicit grid resize', async (mode) => {
  const { terminal } = await mount(mode, 420, { autoFit: false }, fixedGrid)
  const replies: string[] = []
  terminal.onData(({ bytes }) => replies.push(decoder.decode(bytes)))
  await terminal.write('\x1b[?2026hresize\x1b[?2026$p')
  await terminal.setCursor({ blink: !terminal.appearance.cursor.blink })
  await terminal.write('\x1b[?2026$p')
  await terminal.setAppearance({ grid: { columns: 24 } })
  await terminal.write('\x1b[?2026$p')
  expect(await terminal.prepareSurface()).toBe('ready')
  expect(replies).toEqual(['\x1b[?2026;1$y', '\x1b[?2026;1$y', '\x1b[?2026;2$y'])
  expect(terminal.submittedFrame?.grid).toMatchObject({ columns: 24, rows: 4 })
  expect(terminal.visibleLines()[0]?.trimEnd()).toBe('resize')
})

const fixedAtDoubleScale = { autoFit: false, fitEnvironment: { getPixelRatio: () => 2 } }

it.each(fixedModes)('%s preserves explicit fixed cells on open and preparation', async (mode) => {
  const grid = { ...fixedGrid, cellWidth: 18, cellHeight: 31, pixelRatio: 1 }
  const { terminal, host } = await mount(mode, 420, fixedAtDoubleScale, grid)
  expect(terminal.appearance.grid).toEqual(grid)
  host.style.width = '440px'
  expect(await terminal.prepareSurface()).toBe('ready')
  expect(terminal.appearance.grid).toEqual(grid)
  // The renderer still uses the local display's measurements.
  expect(terminal.submittedFrame?.grid.pixelRatio).toBe(2)

  await terminal.setFont({ size: 22 })
  expect(await terminal.prepareSurface()).toBe('ready')
  const { font } = terminal.submittedFrame!
  expect(terminal.appearance.grid).toEqual({
    ...fixedGrid,
    cellWidth: font.cssCellWidth,
    cellHeight: font.cssCellHeight,
    pixelRatio: 2,
  })
})

const openingChanges = fixedModes.flatMap((mode) =>
  (['open', 'subscribe'] as const).map((when) => ({ mode, when })),
)

it.each(openingChanges)(
  '$mode keeps explicit fixed cells when DPR changes during $when',
  async ({ mode, when }) => {
    let ratio = 1
    let reads = 0
    let notify = () => {}
    const cells = { cellWidth: 18, cellHeight: 31, pixelRatio: 1 }
    const { terminal } = await mount(
      mode,
      420,
      {
        autoFit: false,
        fitEnvironment: {
          getPixelRatio() {
            reads += 1
            // The opening measurement sees 1. Every later read sees the new display.
            if (when === 'open' && reads === 2) ratio = 2
            return ratio
          },
          subscribePixelRatio(callback) {
            notify = callback
            if (when === 'subscribe') {
              ratio = 2
              callback()
            }
            return () => {}
          },
        },
      },
      { ...fixedGrid, ...cells },
    )
    await expect.poll(() => terminal.submittedFrame?.grid.pixelRatio).toBe(2)
    expect(await terminal.prepareSurface()).toBe('ready')
    expect(terminal.appearance.grid).toEqual({ ...fixedGrid, ...cells })

    // Moving to another display after opening still measures the cells afresh.
    ratio = 3
    notify()
    await expect.poll(() => terminal.submittedFrame?.grid.pixelRatio).toBe(3)
    const { font } = terminal.submittedFrame!
    expect(terminal.appearance.grid).toEqual({
      ...fixedGrid,
      cellWidth: font.cssCellWidth,
      cellHeight: font.cssCellHeight,
      pixelRatio: 3,
    })
  },
)

it.each(fixedModes)('%s measures cells for a font set as soon as it opens', async (mode) => {
  const grid = { ...fixedGrid, cellWidth: 18, cellHeight: 31, pixelRatio: 1 }
  const { terminal } = await mount(mode, 420, fixedAtDoubleScale, grid, (view) => {
    void view.setFont({ size: 22 })
  })
  await expect.poll(() => terminal.submittedFrame?.font.settings.size).toBe(22)
  const { font } = terminal.submittedFrame!
  expect(terminal.appearance.grid).toEqual({
    ...fixedGrid,
    cellWidth: font.cssCellWidth,
    cellHeight: font.cssCellHeight,
    pixelRatio: 2,
  })
})

it.each(fixedModes)(
  '%s measures only omitted fixed cells when DPR changes on open',
  async (mode) => {
    let ratio = 1
    const { terminal } = await mount(
      mode,
      420,
      {
        autoFit: false,
        fitEnvironment: {
          getPixelRatio: () => ratio,
          subscribePixelRatio(callback) {
            ratio = 2
            callback()
            return () => {}
          },
        },
      },
      { ...fixedGrid, cellWidth: 18 },
    )
    await expect.poll(() => terminal.submittedFrame?.grid.pixelRatio).toBe(2)
    const { font } = terminal.submittedFrame!
    expect(terminal.appearance.grid).toEqual({
      ...fixedGrid,
      cellWidth: 18,
      cellHeight: font.cssCellHeight,
      pixelRatio: 2,
    })
  },
)

it.each(fixedModes)('%s reports a fixed width in device pixels after zoom', async (mode) => {
  const { terminal } = await mount(mode, 420, fixedAtDoubleScale, fixedGrid)
  const replies: string[] = []
  terminal.onData(({ bytes }) => replies.push(decoder.decode(bytes)))
  await terminal.setFont({ size: 22 })
  const { cellHeight } = terminal.appearance.grid
  await terminal.setAppearance({ grid: { cellWidth: 21 } })
  expect(await terminal.prepareSurface()).toBe('ready')
  await terminal.write('\x1b[16t')
  expect({ grid: terminal.appearance.grid, replies }).toEqual({
    grid: { ...fixedGrid, cellWidth: 21, cellHeight, pixelRatio: 2 },
    replies: [`\x1b[6;${cellHeight * 2};42t`],
  })
})

it.each(fixedModes)('%s merges fixed cell overrides with a new font', async (mode) => {
  const { terminal } = await mount(mode, 420, fixedAtDoubleScale, fixedGrid)
  await terminal.setAppearance({ font: { size: 16 }, grid: { cellWidth: 19, pixelRatio: 1 } })
  expect(await terminal.prepareSurface()).toBe('ready')
  const { font } = terminal.submittedFrame!
  expect(terminal.appearance.grid).toEqual({
    ...fixedGrid,
    cellWidth: 19,
    cellHeight: Math.round(font.cssCellHeight),
    pixelRatio: 1,
  })
})

it.each(fixedModes)('%s keeps repeated fixed cell values until zoom can commit', async (mode) => {
  const { terminal } = await mount(mode, 420, fixedAtDoubleScale, fixedGrid)
  const { cellWidth, cellHeight } = terminal.appearance.grid
  await terminal.write('\x1b[?2026h')
  await terminal.setFont({ size: 22 })
  await terminal.setAppearance({ grid: { cellWidth } })
  await terminal.write('done\x1b[?2026l')
  expect(await terminal.prepareSurface()).toBe('ready')
  const { font } = terminal.submittedFrame!
  expect(font.cssCellHeight).toBeGreaterThan(cellHeight)
  expect(terminal.appearance.grid).toEqual({
    ...fixedGrid,
    cellWidth,
    cellHeight: font.cssCellHeight,
    pixelRatio: 2,
  })
})

function clickCanvas(canvas: HTMLCanvasElement, x: number, y: number): void {
  const bounds = canvas.getBoundingClientRect()
  for (const type of ['pointerdown', 'pointerup'])
    canvas.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        pointerId: 1,
        pointerType: 'mouse',
        button: 0,
        buttons: type === 'pointerdown' ? 1 : 0,
        clientX: bounds.left + x,
        clientY: bounds.top + y,
      }),
    )
}

it.each(fixedModes)('%s keeps pixel mouse reports inside explicit fixed cells', async (mode) => {
  const cells = { ...fixedGrid, cellWidth: 7, cellHeight: 15, pixelRatio: 1 }
  const { terminal } = await mount(mode, 420, { ...fixedAtDoubleScale, padding: 0 }, cells)
  const data: string[] = []
  terminal.onData(({ bytes }) => data.push(decoder.decode(bytes)))
  await terminal.write('\x1b[?1000h\x1b[?1016h\x1b[14t\x1b[16t')
  expect(await terminal.prepareSurface()).toBe('ready')
  await expect.poll(() => data).toEqual(['\x1b[4;60;140t', '\x1b[6;15;7t'])
  data.length = 0
  const click = (column: number, row: number) => {
    const { cellWidth, cellHeight } = terminal.submittedFrame!.grid
    clickCanvas(terminal.canvas!, column * cellWidth, row * cellHeight)
  }
  click(19.25, 3.5)
  await expect.poll(() => data).toEqual(['\x1b[<0;134;52M', '\x1b[<0;134;52m'])
  data.length = 0
  await terminal.write('\x1b[?1006h')
  click(19.25, 3.5)
  await expect.poll(() => data).toEqual(['\x1b[<0;20;4M', '\x1b[<0;20;4m'])
})

const paddedCells = [
  { size: 'larger', cellWidth: 40, cellHeight: 70 },
  { size: 'smaller', cellWidth: 7, cellHeight: 15 },
]

it.each(fixedModes.flatMap((mode) => paddedCells.map((cells) => ({ mode, ...cells }))))(
  '$mode reports padding clicks when explicit cells are $size than drawn',
  async ({ mode, size, cellWidth, cellHeight }) => {
    const grid = { ...fixedGrid, cellWidth, cellHeight, pixelRatio: 1 }
    const { terminal } = await mount(mode, 420, { ...fixedAtDoubleScale, padding: 10 }, grid)
    const data: string[] = []
    terminal.onData(({ bytes }) => data.push(decoder.decode(bytes)))
    await terminal.write('\x1b[?1000h\x1b[?1006h')
    expect(await terminal.prepareSurface()).toBe('ready')
    const { deviceCellWidth, deviceCellHeight } = terminal.submittedFrame!.font
    expect(cellWidth > deviceCellWidth).toBe(size === 'larger')
    expect(cellHeight > deviceCellHeight).toBe(size === 'larger')
    const canvas = terminal.canvas!
    const { width, height } = canvas.getBoundingClientRect()
    clickCanvas(canvas, 2, 2)
    clickCanvas(canvas, width - 2, height - 2)
    const topLeft = ['\x1b[<0;1;1M', '\x1b[<0;1;1m']
    const bottomRight = ['\x1b[<0;20;4M', '\x1b[<0;20;4m']
    await expect.poll(() => data).toEqual(topLeft.concat(bottomRight))
  },
)
