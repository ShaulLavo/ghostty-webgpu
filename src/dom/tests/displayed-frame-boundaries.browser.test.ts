import { requireWebGpu } from '../../render/tests/webgpu-capability.js'
import { subscribeCanvasImage } from '../../../packages/shaders/src/canvas-image.js'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { retainDisplayedFrame } from '../../render/shared/displayed-frame.js'
import { GhosttyRenderState } from '../../core/render-state.js'
import { GhosttyRuntime } from '../../core/runtime.js'
import { FrameCoordinator } from '../../render/shared/frame-coordinator.js'
import { DomTerminalRenderer } from '../../render/dom/renderer.js'
import { WebGlTerminalRenderer } from '../../render/webgl/renderer.js'
import { CanvasTerminalRenderer } from '../../render/canvas/renderer.js'
import type { RendererTextFrameSnapshot } from '../../render/shared/types.js'
import { WebGpuTerminalRenderer } from '../../render/webgpu/renderer.js'
import type { RenderSchedulerClock } from '../../render/shared/scheduler.js'
import { TerminalSession } from '../../term/session.js'
import type { TerminalSubmittedText } from '../submitted-frame.js'
import { createTerminalElements } from '../elements.js'
import { createGhosttyWebGpuTerminalFromSession } from '../terminal.js'

let runtime: GhosttyRuntime
const cleanups: Array<() => void | Promise<void>> = []

class DeferredClock implements RenderSchedulerClock {
  private next = 0
  private readonly frames = new Map<number, () => void>()
  private readonly timers = new Map<number, () => void>()
  requestFrame(callback: () => void): number {
    const id = ++this.next
    this.frames.set(id, callback)
    return id
  }
  cancelFrame(id: number): void {
    this.frames.delete(id)
  }
  setTimer(callback: () => void): number {
    const id = ++this.next
    this.timers.set(id, callback)
    return id
  }
  clearTimer(id: number): void {
    this.timers.delete(id)
  }
  flushTimers(): void {
    const timers = [...this.timers.values()]
    this.timers.clear()
    for (const timer of timers) timer()
  }
  flush(): void {
    const frames = [...this.frames.values()]
    this.frames.clear()
    for (const frame of frames) frame()
  }
}

beforeAll(async () => {
  runtime = await GhosttyRuntime.create()
})
afterAll(() => runtime.dispose())
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function fixture(
  backend: 'webgl' | 'webgpu' | 'canvas' | 'dom' = 'webgl',
  coordinated = false,
  deferOpen = false,
  publicFrames?: RendererTextFrameSnapshot[],
  shared?: { clock: DeferredClock; coordinator: FrameCoordinator },
) {
  if (backend === 'webgpu') requireWebGpu()
  const host = document.createElement('div')
  host.style.cssText = 'width:400px;height:160px;position:relative'
  document.body.append(host)
  cleanups.push(() => host.remove())
  const session = await TerminalSession.create<Event>({
    appearance: {
      cursor: { blink: false },
      font: { family: 'monospace', size: 16 },
      grid: { columns: 30, rows: 4, pixelRatio: 1 },
    },
    runtime: { kind: 'borrowed', runtime },
  })
  const clock = shared?.clock ?? new DeferredClock()
  let renderer:
    | WebGlTerminalRenderer
    | WebGpuTerminalRenderer
    | CanvasTerminalRenderer
    | DomTerminalRenderer
    | undefined
  const terminal = createGhosttyWebGpuTerminalFromSession(session, {
    autoFit: false,
    elements: createTerminalElements(host),
    rendererFactory: async (options) => {
      const capturedOptions = {
        ...options,
        schedulerClock: clock,
        onTextFrame: publicFrames
          ? (snapshot: RendererTextFrameSnapshot) => publicFrames.push(snapshot)
          : undefined,
      }
      renderer = await {
        webgl: WebGlTerminalRenderer,
        webgpu: WebGpuTerminalRenderer,
        canvas: CanvasTerminalRenderer,
        dom: DomTerminalRenderer,
      }[backend].create(capturedOptions)
      if (coordinated) {
        const coordinator = shared?.coordinator ?? new FrameCoordinator(clock)
        Reflect.set(renderer, 'coordinator', coordinator)
        Reflect.set(Reflect.get(renderer, 'scheduler'), 'clock', coordinator)
      }
      if (deferOpen) clock.flush()
      return renderer
    },
  })
  cleanups.push(() => terminal.dispose())
  const errors: unknown[] = []
  terminal.on('error', (event) => errors.push(event))
  if (!deferOpen) {
    await terminal.open(host)
    clock.flush()
  }
  return {
    terminal,
    session,
    clock,
    errors,
    host,
    get renderer() {
      return renderer
    },
  }
}

describe('review failure boundaries', () => {
  it('preserves previous lazy accepted text when extraction fails after native capture', async () => {
    const { terminal, clock, errors } = await fixture('webgl')
    terminal.write('accepted')
    clock.flush()
    const accepted = terminal.visibleLines()
    terminal.onText(() => {})
    const read = mockBridgeFailure('readRetainedText')
    cleanups.push(() => read.mockRestore())
    terminal.write('\rpending')
    clock.flush()
    read.mockRestore()
    expect(errors).toHaveLength(1)
    expect(terminal.visibleLines()).toEqual(accepted)
  })

  it.each(['webgl', 'webgpu'] as const)(
    'recovers %s after acknowledgement fails with populated pending text',
    async (backend) => {
      const { terminal, session, clock, errors } = await fixture(backend)
      terminal.write('accepted 界 é')
      clock.flush()
      const accepted = terminal.visibleLines()
      const delivered: TerminalSubmittedText[] = []
      terminal.onText((text) => delivered.push(text))
      const state = session.renderState
      if (!(state instanceof GhosttyRenderState)) throw new Error('Expected native state')
      const retain = state[retainDisplayedFrame].bind(state)
      const capture = vi.spyOn(state, retainDisplayedFrame).mockImplementation((options) => {
        const pending = retain(options)
        pending.readTextRows()
        return pending
      })
      const acknowledge = vi.spyOn(state, 'acknowledge').mockImplementation(() => {
        throw new TypeError('injected acknowledgement failure after extraction')
      })
      cleanups.push(() => {
        capture.mockRestore()
        acknowledge.mockRestore()
      })
      terminal.write('\r\x1b[2Kabandoned 🧑‍💻')
      clock.flush()
      expect(errors).toHaveLength(1)
      expect(terminal.visibleLines()).toEqual(accepted)
      expect(delivered).toEqual([])
      acknowledge.mockRestore()
      terminal.write('\r\x1b[2Kretry ☕️')
      terminal.refresh(0, 3)
      clock.flushTimers()
      clock.flush()
      const expected = state.readTextRows().map((row) => row.text)
      expect(terminal.visibleLines()).toEqual(expected)
      expect(delivered.at(-1)?.rows.map((row) => row.text)).toEqual(expected)
      expect(delivered.at(-1)?.rowPatches[0]?.text).toContain('retry ☕️')
      expect(terminal.frameSnapshot()?.rows.map((row) => row.text)).toEqual(expected)
    },
  )

  it.each([
    { backend: 'webgl', coordinated: false, failure: 'acknowledge' },
    { backend: 'webgpu', coordinated: false, failure: 'acknowledge' },
    { backend: 'webgpu', coordinated: true, failure: 'acknowledge' },
    { backend: 'webgpu', coordinated: true, failure: 'acceptFrame' },
  ] as const)(
    'stages $backend coordinated=$coordinated acceptance through $failure without prior text demand',
    async ({ backend, coordinated, failure }) => {
      const { terminal, session, renderer, clock, errors } = await fixture(backend, coordinated)
      const retainedText = vi.spyOn(runtime.bridgeFunctions, 'bridge_read_retained_text')
      const capture = vi.spyOn(runtime.bridgeFunctions, 'bridge_capture_retained_frame')
      cleanups.push(() => {
        retainedText.mockRestore()
        capture.mockRestore()
      })
      terminal.write('accepted 界 é')
      clock.flush()
      const accepted = terminal.submittedFrame
      const expected = session.renderState.readTextRows!().map((row) => row.text)
      expect(retainedText).not.toHaveBeenCalled()
      const captures = capture.mock.calls.length
      const fail =
        failure === 'acknowledge'
          ? vi.spyOn(session.renderState, 'acknowledge')
          : vi.spyOn(Reflect.get(renderer!, 'textPass') as { acceptFrame(): void }, 'acceptFrame')
      fail.mockImplementation(() => {
        throw new TypeError('injected acceptance failure')
      })
      cleanups.push(() => fail.mockRestore())
      terminal.write('\rpending after failure 🧑‍💻')
      clock.flush()
      expect(capture.mock.calls.length).toBeGreaterThan(captures)
      expect(errors).toHaveLength(1)
      expect(terminal.submittedFrame).toEqual(accepted)
      expect(terminal.visibleLines()).toEqual(expected)
      expect(terminal.frameSnapshot()?.rows.map((row) => row.text)).toEqual(expected)
      fail.mockRestore()
      terminal.refresh(0, 3)
      clock.flushTimers()
      clock.flush()
      expect(terminal.visibleLines()[0]).toContain('pending after failure 🧑‍💻')
      expect(terminal.submittedFrame!.frame).toBeGreaterThan(accepted!.frame)
    },
  )

  it.each([
    { backend: 'webgl', coordinated: false },
    { backend: 'webgpu', coordinated: false },
    { backend: 'webgpu', coordinated: true },
  ] as const)(
    'keeps $backend coordinated=$coordinated accepted text through an upload failure without prior text demand',
    async ({ backend, coordinated }) => {
      const { terminal, session, renderer, clock, errors } = await fixture(backend, coordinated)
      terminal.write('accepted before upload 界')
      clock.flush()
      const accepted = terminal.submittedFrame
      const expected = session.renderState.readTextRows!().map((row) => row.text)
      const pass =
        backend === 'webgl'
          ? (Reflect.get(renderer!, 'state') as { pass: { uploadFrame(): number } }).pass
          : (Reflect.get(renderer!, 'textPass') as { uploadFrame(): number })
      const upload = vi.spyOn(pass, 'uploadFrame').mockImplementation(() => {
        throw new TypeError('injected upload failure')
      })
      cleanups.push(() => upload.mockRestore())
      terminal.write('\rpending after upload failure')
      clock.flush()
      expect(errors).toHaveLength(1)
      expect(terminal.submittedFrame).toEqual(accepted)
      expect(terminal.visibleLines()).toEqual(expected)
      expect(terminal.frameSnapshot()?.rows.map((row) => row.text)).toEqual(expected)
      upload.mockRestore()
      terminal.refresh(0, 3)
      clock.flushTimers()
      clock.flush()
      expect(terminal.visibleLines()[0]).toContain('pending after upload failure')
    },
  )

  it.each(['captureRetainedFrame', 'readRetainedText'] as const)(
    'reports and recovers %s failure through coordinated WebGPU commits',
    async (operation) => {
      const { terminal, clock, errors } = await fixture('webgpu', true)
      terminal.write('accepted')
      clock.flush()
      const accepted = terminal.visibleLines()
      terminal.onText(() => {})
      const capture = mockBridgeFailure(operation)
      const escaped: (() => void)[] = []
      const microtask = vi.spyOn(globalThis, 'queueMicrotask').mockImplementation((fn) => {
        escaped.push(fn)
      })
      cleanups.push(() => {
        capture.mockRestore()
        microtask.mockRestore()
      })
      terminal.write('\rpending')
      clock.flush()
      capture.mockRestore()
      microtask.mockRestore()
      expect(terminal.visibleLines()).toEqual(accepted)
      expect({ reported: errors.length, escaped: escaped.length }).toEqual({
        reported: 1,
        escaped: 0,
      })
      clock.flush()
      expect(terminal.visibleLines()[0]).toContain('pending')
    },
  )

  it('bounds coordinated failure retries until another render action', async () => {
    const { terminal, clock, errors } = await fixture('webgpu', true)
    terminal.write('accepted')
    clock.flush()
    const accepted = terminal.visibleLines()
    const capture = mockBridgeFailure('captureRetainedFrame')
    cleanups.push(() => capture.mockRestore())
    terminal.write('pending')
    for (let attempt = 0; attempt < 6; attempt += 1) clock.flush()
    expect(capture).toHaveBeenCalledTimes(2)
    expect(errors).toHaveLength(1)
    expect(terminal.visibleLines()).toEqual(accepted)
    capture.mockRestore()
    terminal.write(' recovered')
    clock.flush()
    expect(terminal.visibleLines()[0]).toContain('recovered')
  })

  it('defers pre-open text listeners until public operations are available', async () => {
    const { terminal, host, clock, errors } = await fixture('webgl', false, true)
    const lifecycles: string[] = []
    let first = true
    terminal.onText(() => {
      lifecycles.push(terminal.lifecycle)
      if (!first) return
      first = false
      terminal.write('from listener')
    })
    await terminal.open(host)
    clock.flush()
    expect(errors).toEqual([])
    expect(lifecycles.every((state) => state === 'open')).toBe(true)
    expect(terminal.visibleLines()[0]).toContain('from listener')
  })

  it('keeps public renderer onTextFrame snapshots owned after the next capture', async () => {
    const frames: RendererTextFrameSnapshot[] = []
    const { terminal, clock } = await fixture('webgl', false, false, frames)
    terminal.write('held')
    clock.flush()
    const held = frames.at(-1)!
    const text = held.rows.map((row) => row.text)
    terminal.write('\rnew')
    clock.flush()
    expect(held.rows.map((row) => row.text)).toEqual(text)
    terminal.dispose()
    expect(held.rows.map((row) => row.text)).toEqual(text)
  })

  it('keeps public renderer text snapshots cloneable without public native tokens', async () => {
    const frames: RendererTextFrameSnapshot[] = []
    const { terminal, session, clock } = await fixture('webgl', false, false, frames)
    terminal.write('held')
    clock.flush()
    const frame = frames.at(-1)!
    expect(() => structuredClone(frame)).not.toThrow()
    expect(frame).not.toHaveProperty('nativeFrame')
    expect(frame).not.toHaveProperty('previousTextRows')
    expect(session.renderState).not.toHaveProperty('retainDisplayedFrame')
  })
})

describe('review text publication reentrancy and device recovery', () => {
  it('keeps accessibility on the newest frame after a reentrant WebGPU layout update', async () => {
    const { terminal, clock, host, errors } = await fixture('webgpu', true)
    terminal.write('row one\r\nrow two\r\nrow three\r\nrow four')
    clock.flush()
    let once = true
    const seen: number[] = []
    const observed: {
      event: number
      current: number | undefined
      eventRows: number
      displayedRows: number
    }[] = []
    terminal.onText(() => {
      if (!once) return
      once = false
      terminal.setAppearance({ grid: { columns: 34, rows: 5 } })
      terminal.setFont({ size: 18 })
    })
    terminal.setAccessibilityEnabled(true)
    terminal.onText((text) => {
      seen.push(text.frame)
      observed.push({
        event: text.frame,
        current: terminal.submittedFrame?.frame,
        eventRows: text.rows.length,
        displayedRows: terminal.visibleLines().length,
      })
    })
    terminal.write('\x1b[Hchanged')
    clock.flush()
    clock.flush()
    expect(errors).toEqual([])
    expect(seen).toEqual(seen.toSorted((a, b) => a - b))
    expect(observed.at(-1)).toEqual({
      event: terminal.submittedFrame!.frame,
      current: terminal.submittedFrame!.frame,
      eventRows: 5,
      displayedRows: 5,
    })
    await expect
      .poll(() =>
        Array.from(host.querySelectorAll('[role="list"] [role="listitem"]'), (row) =>
          row.textContent?.trimEnd(),
        ),
      )
      .toEqual(terminal.visibleLines().map((row) => row.trimEnd()))
  })
})

it('keeps Y submitted while X notifies with both coordinated WebGPU images committed', async () => {
  const clock = new DeferredClock()
  const shared = { clock, coordinator: new FrameCoordinator(clock) }
  const x = await fixture('webgpu', true, false, undefined, shared)
  const y = await fixture('webgpu', true, false, undefined, shared)
  x.terminal.write('\x1b[?25lX old')
  y.terminal.write('\x1b[?25lY old')
  clock.flush()
  const oldFrame = y.terminal.submittedFrame!.frame
  const oldDraws = y.renderer!.metrics.submittedFrames
  const seen: string[][] = []
  cleanups.push(
    subscribeCanvasImage(x.terminal, () => {
      expect(y.renderer!.metrics.submittedFrames).toBeGreaterThan(oldDraws)
      expect(y.terminal.submittedFrame!.frame).toBe(oldFrame)
      expect(y.terminal.frameSnapshot()).toBeDefined()
      expect(y.terminal.frameSnapshot()!.rows[0]!.text.trimEnd()).toBe('Y old')
      seen.push(y.terminal.visibleLines().map((row) => row.trimEnd()))
    }),
  )
  x.terminal.write('\rX new')
  y.terminal.write('\rY new')
  clock.flush()
  expect(seen).toEqual([['Y old', '', '', '']])
  expect(x.errors).toEqual([])
  expect(y.errors).toEqual([])
  expect(y.terminal.submittedFrame!.frame).toBeGreaterThan(oldFrame)
  expect(y.terminal.visibleLines()[0]!.trimEnd()).toBe('Y new')
})

function mockBridgeFailure(operation: 'captureRetainedFrame' | 'readRetainedText') {
  const exportName =
    operation === 'captureRetainedFrame'
      ? 'bridge_capture_retained_frame'
      : 'bridge_read_retained_text'
  return vi.spyOn(runtime.bridgeFunctions, exportName).mockReturnValue(-1)
}
