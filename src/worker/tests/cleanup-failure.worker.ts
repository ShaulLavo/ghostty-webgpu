import { GhosttyError } from '../../../dist/core/error.js'
import { LocalTerminalExecution } from '../../../dist/dom/execution-local.js'
import { TerminalWorkerRuntime } from '../../../dist/worker/runtime.js'
import type { WorkerInitialize } from '../protocol.js'

// The open fails because WebGL2 is unavailable, then the cleanup after it fails natively.
const getContext = OffscreenCanvas.prototype.getContext
OffscreenCanvas.prototype.getContext = function (
  this: OffscreenCanvas,
  contextId: string,
  attributes?: unknown,
) {
  if (contextId === 'webgl2') return null
  return Reflect.apply(getContext, this, [contextId, attributes])
} as typeof getContext
const dispose = LocalTerminalExecution.prototype.dispose
let failed = false
LocalTerminalExecution.prototype.dispose = function (this: LocalTerminalExecution) {
  if (failed) return Reflect.apply(dispose, this, [])
  failed = true
  throw new GhosttyError('Injected cleanup failure', { operation: 'cleanup.probe', result: -3 })
}

const scope = globalThis as unknown as {
  onmessage: ((event: MessageEvent<WorkerInitialize>) => void) | null
}
scope.onmessage = ({ data }) => {
  scope.onmessage = null
  void new TerminalWorkerRuntime(data).start()
}
