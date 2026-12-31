import { expect, it, onTestFinished } from 'vitest'
import { Terminal } from '../../dist/index.js'
import { Terminal as WorkerTerminal, type WorkerTerminalOptions } from '../../dist/worker/index.js'
import { requireWorkerWebGl } from '../render/tests/worker-webgl-capability.js'
import { testFontUrl } from '../tests/fonts.js'

const family = 'FitTestMono'

async function mount(
  mode: 'page' | 'worker',
  width: number,
  options: Pick<WorkerTerminalOptions, 'autoFit' | 'padding' | 'scrollbar' | 'fitEnvironment'> = {},
) {
  if (mode === 'worker') await requireWorkerWebGl()
  const host = document.createElement('div')
  host.style.cssText = `width:${width}px;height:100px`
  document.body.append(host)
  onTestFinished(() => host.remove())
  const common = {
    appearance: { font: { family, size: 14 }, grid: { columns: 7, rows: 3 } },
    padding: 0.4,
    scrollbar: false as const,
    fitEnvironment: { getPixelRatio: () => 1 },
    ...options,
  }
  const terminal =
    mode === 'worker'
      ? await WorkerTerminal.create({
          ...common,
          backend: 'webgl',
          fonts: [{ family, source: { url: testFontUrl } }],
        })
      : await createPage(common)
  onTestFinished(() => terminal.dispose())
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
