import { GhosttyRuntime } from '../core/runtime.js'
import type { TerminalSessionRuntime } from './types.js'

export interface RuntimeLease {
  readonly owned: boolean
  readonly runtime: GhosttyRuntime
}

export async function acquireRuntime(source?: TerminalSessionRuntime): Promise<RuntimeLease> {
  if (source?.kind === 'borrowed') {
    const runtime = await source.runtime
    runtime.ensureActive()
    return { owned: false, runtime }
  }
  if (!source || source.kind === 'owned') {
    return { owned: true, runtime: await GhosttyRuntime.create(source?.options) }
  }
  throw new TypeError(
    `Unknown terminal runtime source: ${String((source as { kind?: unknown }).kind)}`,
  )
}
