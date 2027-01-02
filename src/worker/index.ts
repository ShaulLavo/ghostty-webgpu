export {
  SearchPhase,
  type TerminalSearchEvent,
  type TerminalSearchSpan,
} from '../term/search-types.js'
import { terminalWasmAssets } from '../core/assets.js'
import { TerminalHost } from '../dom/terminal-host.js'
import type { GhosttyWebGpuTerminalFromSessionOptions } from '../dom/types.js'
import { WorkerTerminalExecution } from './execution.js'
import type { TerminalWorkerPool } from './pool.js'
import type { WorkerAssets, WorkerBackend, WorkerFontFace, WorkerInitialize } from './protocol.js'

export interface WorkerTerminalOptions extends Omit<
  GhosttyWebGpuTerminalFromSessionOptions,
  'elements' | 'compositorAsset' | 'rendererFactory' | 'rendererMode' | 'runtime'
> {
  readonly rendererMode?: 'auto' | 'canvas2d-fill-text' | 'canvas2d-pixels'
  readonly assets?: WorkerAssets
  readonly backend?: WorkerBackend
  readonly fonts: readonly WorkerFontFace[]
  readonly workerUrl?: string | URL
  /** Shares a few workers between terminals; without it each terminal gets its own worker. */
  readonly pool?: TerminalWorkerPool
}
export type Terminal = TerminalHost<'async'>

// URL objects do not survive structured cloning.
function workerLigatures(
  option: WorkerTerminalOptions['ligatures'],
): WorkerInitialize['ligatures'] {
  if (typeof option !== 'object') return option
  const font = option.font
  return { font: font instanceof URL ? font.href : font }
}

/** The same DOM host, with asynchronous native authority in one dedicated execution actor. */
export const Terminal = Object.freeze({
  async create(options: WorkerTerminalOptions): Promise<Terminal> {
    const appearance = {
      ...options.appearance,
      font: {
        ...options.appearance?.font,
        family: options.appearance?.font?.family ?? options.fonts[0]?.family,
      },
    }
    const execution = await WorkerTerminalExecution.create({
      assets: options.assets ?? {
        wasm: terminalWasmAssets.native.href,
        bridge: terminalWasmAssets.bridge.href,
      },
      backend: options.backend ?? 'auto',
      textBlink: options.textBlink,
      ligatures: workerLigatures(options.ligatures),
      bidi: options.bidi,
      faces: options.fonts,
      appearance,
      links: options.links,
      workerUrl: options.workerUrl,
      pool: options.pool,
    })
    try {
      return TerminalHost.fromWorker(execution, options)
    } catch (cause) {
      await execution.dispose()
      throw cause
    }
  },
})
export { TerminalWorkerError } from '../transport/worker-errors.js'
export { TerminalWorkerPool, type TerminalWorkerPoolOptions } from './pool.js'
export type { SurfacePreparation, SurfaceRelease } from '../render/shared/surface.js'
export type { SurfaceResult, TerminalApi, TerminalResult } from '../dom/terminal-api.js'
export type {
  TerminalLogicalCell,
  TerminalLogicalLine,
  TerminalWorkingDirectory,
  TerminalWorkingDirectorySpan,
} from '../core/types.js'
export type { LinkProviderContext, LogicalLinkRange } from '../term/links.js'
export type { TerminalBatchedWriteOptions, TerminalWriteQueueOptions } from '../dom/write-queue.js'
export type {
  TerminalSubmittedFrame,
  TerminalSubmittedRow,
  TerminalSubmittedText,
} from '../dom/submitted-frame.js'
export type {
  TerminalOutputMessage,
  TerminalOutputReady,
  TerminalOutputAck,
  WorkerAssets,
  WorkerBackend,
  WorkerFontFace,
} from './protocol.js'
export type { TerminalTouchMenu } from '../dom/touch/menu.js'
