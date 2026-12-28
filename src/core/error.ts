import { GhosttyResult } from './abi.js'

const resultNames: Readonly<Record<number, string>> = {
  [GhosttyResult.Success]: 'success',
  [GhosttyResult.OutOfMemory]: 'out of memory',
  [GhosttyResult.InvalidValue]: 'invalid value',
  [GhosttyResult.OutOfSpace]: 'out of space',
  [GhosttyResult.NoValue]: 'no value',
  [GhosttyResult.IoError]: 'I/O error',
  [GhosttyResult.LimitExceeded]: 'limit exceeded',
}

export class GhosttyError extends Error {
  readonly operation: string
  readonly result?: number

  constructor(message: string, options: { cause?: unknown; operation: string; result?: number }) {
    super(message, { cause: options.cause })
    this.name = 'GhosttyError'
    this.operation = options.operation
    this.result = options.result
  }
}

export const pendingWriteDeferral = 'pending-write'

/** Why `serializeState()` declined to cut now. Retry once the pending operation completes. */
export type SerializeStateDeferral =
  | 'custom-osc'
  | 'pending-clear'
  | typeof pendingWriteDeferral
  | 'reentrant'
  | 'unfinished-sequence'

/** `serializeState()` can't cut at this point in the stream. Every other failure is a `GhosttyError`. */
export class SerializeStateDeferredError extends GhosttyError {
  readonly reason: SerializeStateDeferral

  constructor(reason: SerializeStateDeferral, message: string, cause?: unknown) {
    super(message, { cause, operation: 'terminal.serializeState' })
    this.name = 'SerializeStateDeferredError'
    this.reason = reason
  }
}

/** The deferral for a snapshot taken while the terminal is busy; see `GhosttyTerminal.busy`. */
export function reentrantSnapshotError(): SerializeStateDeferredError {
  return new SerializeStateDeferredError(
    'reentrant',
    'serializeState() ran inside a write or terminal callback; retry after it returns',
  )
}

/** A write into a terminal from a callback its own in-progress parse fired. */
export function reentrantWriteError(): GhosttyError {
  return createGhosttyError(
    'terminal.reentry',
    'A terminal cannot be written from a callback of its own write; queue the write until that write returns',
  )
}

export function assertGhosttyResult(operation: string, result: number): void {
  if (result === GhosttyResult.Success) return
  const name = resultNames[result] ?? 'unknown result'
  throw new GhosttyError(`${operation} failed: ${name} (${result})`, { operation, result })
}

export function createGhosttyError(
  operation: string,
  message: string,
  cause?: unknown,
): GhosttyError {
  return new GhosttyError(message, { cause, operation })
}
