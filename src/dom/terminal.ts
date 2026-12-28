import { pendingWriteDeferral, SerializeStateDeferredError } from '../core/error.js'
import {
  createCompatibleTerminalRenderer,
  createStartupTerminalRenderer,
  prewarmCompatibleRenderer,
} from '../render/shared/selector.js'
import type { TerminalSession } from '../term/session.js'
import { workerError } from '../transport/worker-errors.js'
import type { WorkerTerminalExecution } from '../worker/execution.js'
import { LocalTerminalExecution } from './execution-local.js'
import { TerminalHost } from './terminal-host.js'
import type {
  GhosttyWebGpuTerminalFromSessionOptions,
  GhosttyWebGpuTerminalOptions,
  TerminalHostOptions,
} from './types.js'

const createFromSessionInternal = Symbol('createFromSessionInternal')

export class Terminal<Mode extends 'sync' | 'async' = 'sync'> extends TerminalHost<Mode> {
  // Preserve `workerTerminal instanceof Terminal` without making the worker entry import local execution.
  static [Symbol.hasInstance](value: unknown): boolean {
    return value instanceof TerminalHost
  }

  private constructor(
    execution: LocalTerminalExecution | WorkerTerminalExecution,
    options: TerminalHostOptions,
  ) {
    super(execution, options, createStartupTerminalRenderer)
  }

  /** Save the open session for Terminal.create({ state }). A queued or active batch defers capture. */
  serializeState(this: Terminal<'sync'>): Uint8Array {
    this.ensureOpen()
    if (this.execution.kind !== 'sync')
      throw workerError('capability', 'serializeState', { actor: 'worker' })
    if (this.hasPendingWrites)
      throw new SerializeStateDeferredError(
        pendingWriteDeferral,
        'Await outstanding batched writes before calling serializeState()',
      )
    return this.execution.commands.serializeState()
  }

  /** Move the live local terminal into an empty, measured host. Focus stays with the caller. */
  moveTo(parent: HTMLElement, options?: { readonly signal?: AbortSignal }): Promise<void> {
    return this.movePresentation(parent, createCompatibleTerminalRenderer, options?.signal)
  }

  static override fromWorker(
    execution: WorkerTerminalExecution,
    options: GhosttyWebGpuTerminalFromSessionOptions,
  ): Terminal<'async'> {
    return new Terminal<'async'>(execution, options)
  }

  static async create(options: GhosttyWebGpuTerminalOptions = {}): Promise<Terminal> {
    if (typeof options.autoFit === 'function' && options.rendererFactory)
      throw new TypeError('Fit proposals require built-in rendering')
    const pending = LocalTerminalExecution.create({
      appearance: options.appearance,
      links: options.links,
      runtime: options.runtime,
      serializable: options.serializable,
      state: options.state,
      bidi: options.bidi,
    })
    // Give the core wasm the connection slots it needs before preloading renderer chunks.
    if (!options.rendererFactory) prewarmCompatibleRenderer(options)
    const execution = await pending
    try {
      return new Terminal(execution, options)
    } catch (cause) {
      execution.dispose()
      throw cause
    }
  }

  static [createFromSessionInternal](
    session: TerminalSession<Event>,
    options: GhosttyWebGpuTerminalFromSessionOptions = {},
  ): Terminal {
    try {
      return new Terminal(new LocalTerminalExecution(session), options)
    } catch (cause) {
      options.elements?.dispose()
      session.dispose()
      throw cause
    }
  }
}

export function createGhosttyWebGpuTerminalFromSession(
  session: TerminalSession<Event>,
  options: GhosttyWebGpuTerminalFromSessionOptions = {},
): Terminal {
  return Terminal[createFromSessionInternal](session, options)
}
