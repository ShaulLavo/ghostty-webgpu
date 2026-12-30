import { sameFace, snapshotFace } from './owned.js'
import type { WorkerFontFace } from './protocol.js'

export interface TerminalWorkerPoolOptions {
  /** Most workers per worker URL and font set. Further terminals share the least loaded worker. */
  readonly workers?: number
}

export interface WorkerLease {
  readonly worker: Worker
  readonly faces?: readonly WorkerFontFace[]
  /** Tells the worker to tear this terminal down; the page no longer talks to it. */
  cancel(terminal: string, generation: number): void
  release(): void
}

export interface WorkerLeaseListeners {
  error(event: ErrorEvent): void
  messageError(): void
}

interface PooledWorker {
  readonly worker: Worker
  readonly listeners: Set<WorkerLeaseListeners>
  failed: boolean
}

interface WorkerGroup {
  readonly url?: string
  readonly faces: WorkerFontFace[]
  readonly running: PooledWorker[]
}

const pools = new WeakMap<TerminalWorkerPool, Set<WorkerGroup>>()

function createTerminalWorker(url: string | URL | undefined): Worker {
  if (url !== undefined) return new Worker(url, { type: 'module' })
  return new Worker(new URL('./entry.js', import.meta.url), { type: 'module' })
}

/** Runs many terminals on a few workers. A worker stops when its last terminal is disposed. */
export class TerminalWorkerPool {
  readonly workers: number

  constructor(options: TerminalWorkerPoolOptions = {}) {
    const workers = options.workers ?? defaultPoolWorkers()
    if (!Number.isSafeInteger(workers) || workers < 1)
      throw new RangeError('workers must be a positive integer')
    this.workers = workers
    pools.set(this, new Set())
  }
}

// Font matching is worker-wide. All workers in a group use the same ordered snapshot.
function workerGroup(
  groups: Set<WorkerGroup>,
  url: string | undefined,
  faces: readonly WorkerFontFace[],
): WorkerGroup {
  for (const group of groups) {
    if (group.url !== url || group.faces.length !== faces.length) continue
    if (group.faces.every((face, index) => sameFace(face, faces[index]!))) return group
  }
  return { url, faces: [], running: [] }
}

export function leasePooledWorker(
  pool: TerminalWorkerPool,
  url: string | URL | undefined,
  faces: readonly WorkerFontFace[],
  listeners: WorkerLeaseListeners,
): WorkerLease {
  const groups = pools.get(pool)!
  const group = workerGroup(groups, url?.toString(), faces)
  const entry = selectWorker(group, pool.workers) ?? startWorker(group, url)
  if (!groups.has(group)) {
    // Start the worker script download before copying large font files.
    try {
      for (const face of faces) group.faces.push(snapshotFace(face))
    } catch (cause) {
      entry.worker.terminate()
      throw cause
    }
    groups.add(group)
  }
  entry.listeners.add(listeners)
  let released = false
  return {
    worker: entry.worker,
    faces: group.faces,
    cancel: (terminal, generation) => {
      if (released || entry.failed) return
      entry.worker.postMessage({ type: 'cancel', terminal, generation })
    },
    release: () => {
      if (released) return
      released = true
      entry.listeners.delete(listeners)
      if (entry.listeners.size === 0) stopWorker(groups, group, entry)
    },
  }
}

function selectWorker(group: WorkerGroup, limit: number): PooledWorker | undefined {
  const candidates = group.running.filter((entry) => !entry.failed)
  if (candidates.length < limit) return undefined
  let best = candidates[0]
  for (const entry of candidates) {
    if (entry.listeners.size < best!.listeners.size) best = entry
  }
  return best
}

function startWorker(group: WorkerGroup, url: string | URL | undefined): PooledWorker {
  const worker = createTerminalWorker(url)
  const entry: PooledWorker = { worker, listeners: new Set(), failed: false }
  worker.onerror = (event) => {
    event.preventDefault()
    entry.failed = true
    // Each failing terminal releases itself; deleting the visited Set entry is safe.
    for (const listener of entry.listeners) listener.error(event)
  }
  worker.onmessageerror = () => {
    for (const listener of entry.listeners) listener.messageError()
  }
  group.running.push(entry)
  return entry
}

function stopWorker(groups: Set<WorkerGroup>, group: WorkerGroup, entry: PooledWorker): void {
  group.running.splice(group.running.indexOf(entry), 1)
  if (group.running.length === 0) {
    groups.delete(group)
    // A disposed terminal may still hold its lease.
    group.faces.length = 0
  }
  entry.worker.terminate()
}

// Four workers used the least CPU for 16 dense terminals on both an M1 and a 28-thread desktop;
// half the logical cores leaves smaller machines room for the page and GPU process.
function defaultPoolWorkers(): number {
  const cores = globalThis.navigator?.hardwareConcurrency ?? 4
  return Math.max(1, Math.min(4, Math.floor(cores / 2)))
}

/** One worker per terminal, the entry's behavior without a pool. */
export function dedicatedWorkerLease(
  url: string | URL | undefined,
  listeners: WorkerLeaseListeners,
): WorkerLease {
  const worker = createTerminalWorker(url)
  worker.onerror = (event) => {
    event.preventDefault()
    listeners.error(event)
  }
  worker.onmessageerror = () => listeners.messageError()
  // Terminating the worker tears its only terminal down.
  return { worker, cancel: () => {}, release: () => worker.terminate() }
}
