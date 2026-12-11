import { afterAll, afterEach, beforeAll } from 'vitest'
import { GhosttyRuntime } from '../../core/runtime.js'
import { CanvasTerminalRenderer } from '../../render/canvas/renderer.js'
import { DomTerminalRenderer } from '../../render/dom/renderer.js'
import { requireWebGpu } from '../../render/tests/webgpu-capability.js'
import { WebGlTerminalRenderer } from '../../render/webgl/renderer.js'
import { WebGpuTerminalRenderer } from '../../render/webgpu/renderer.js'
import { TerminalSession } from '../../term/session.js'
import type { TerminalGrid } from '../../term/types.js'

export const displayedRenderers = {
  webgl: WebGlTerminalRenderer,
  webgpu: WebGpuTerminalRenderer,
  canvas: CanvasTerminalRenderer,
  dom: DomTerminalRenderer,
} as const

export type DisplayedBackend = keyof typeof displayedRenderers

export interface DisplayedSessions {
  readonly runtime: GhosttyRuntime
  /** Runs newest first after each test. */
  readonly cleanups: Array<() => void | Promise<void>>
  /** Mounts a 400x160 host and a session on the shared runtime, both released after the test. */
  open(
    backend: DisplayedBackend,
    grid?: Partial<TerminalGrid>,
  ): Promise<{ host: HTMLDivElement; session: TerminalSession<Event> }>
}

/** Registers one runtime for the test file and the per-test cleanup stack its sessions use. */
export function useDisplayedSessions(): DisplayedSessions {
  let runtime: GhosttyRuntime | undefined
  const cleanups: Array<() => void | Promise<void>> = []
  beforeAll(async () => {
    runtime = await GhosttyRuntime.create()
  })
  afterAll(() => runtime?.dispose())
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).toReversed()) await cleanup()
  })
  const sessions: DisplayedSessions = {
    get runtime() {
      if (!runtime) throw new Error('Displayed-session runtime is not open')
      return runtime
    },
    cleanups,
    async open(backend, grid = { columns: 30, rows: 4, pixelRatio: 1 }) {
      if (backend === 'webgpu') requireWebGpu()
      const host = document.createElement('div')
      host.style.cssText = 'width:400px;height:160px;position:relative'
      document.body.append(host)
      cleanups.push(() => host.remove())
      const session = await TerminalSession.create<Event>({
        appearance: {
          cursor: { blink: false },
          font: { family: 'monospace', size: 16 },
          grid,
        },
        runtime: { kind: 'borrowed', runtime: sessions.runtime },
      })
      return { host, session }
    },
  }
  return sessions
}
