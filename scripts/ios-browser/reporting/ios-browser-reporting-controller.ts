import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import type {
  CollectorObservation,
  CollectorDelivery,
  TesterTraceCapture,
  FrameworkTask,
} from '@waffle-os/runtime/testing/page-runner/framework'

export function realmAsset(
  request: IncomingMessage,
  response: ServerResponse,
  next: (error?: unknown) => void,
): void {
  if (request.url === '/__ghostty_reporting_realm.html') {
    response.setHeader('Content-Type', 'text/html')
    response.end('<!doctype html><html><head></head><body></body></html>')
    return
  }
  if (request.url !== '/__ghostty_reporting_bootstrap.js') {
    next()
    return
  }
  response.setHeader('Content-Type', 'application/javascript')
  const path = fileURLToPath(
    new URL(
      './framework-bootstrap.js',
      import.meta.resolve('@waffle-os/runtime/testing/page-runner/framework'),
    ),
  )
  void readFile(path, 'utf8').then((script) => response.end(script), next)
}

export const ReportingMode = {
  matrix: 'matrix',
  flush: 'flush',
  errors: 'errors',
  capacity: 'capacity',
  malformed: 'malformed',
} as const
export type ReportingMode = (typeof ReportingMode)[keyof typeof ReportingMode]
// Collector event kinds from the page-runner framework, plus the `suite-start` split of
// `task-started` that the fixture gates on.
export const ReportingGate = {
  collected: 'collected',
  suiteStart: 'suite-start',
  taskStarted: 'task-started',
  taskUpdate: 'task-update',
  caseSettled: 'case-settled',
  executionFlushed: 'execution-flushed',
  testerCleanupSettled: 'tester-cleanup-settled',
  cleanupResponseReceived: 'cleanup-response-received',
} as const
export type ReportingState = {
  bodies: unknown[]
  messages: string[]
  errorTrace: Record<string, unknown>[] | null
  clocks: Record<string, unknown>[]
  hooks: string[]
  flush: { rpcHeld: boolean; rpcReleased: boolean; bodyFinished: boolean; calls: number } | null
}

type Gate = {
  status: 'waiting' | 'reached' | 'cancelled'
  readonly reached: ReturnType<typeof Promise.withResolvers<void>>
  readonly release: ReturnType<typeof Promise.withResolvers<void>>
}
const matrixGates = [
  ReportingGate.collected,
  ReportingGate.suiteStart,
  ReportingGate.taskStarted,
  ReportingGate.caseSettled,
  ReportingGate.executionFlushed,
  ReportingGate.testerCleanupSettled,
  ReportingGate.cleanupResponseReceived,
]

export class ReportingFixtureController {
  readonly mode: ReportingMode
  readonly observations: CollectorObservation[] = []
  readonly reads: { gate: string; state: ReportingState }[] = []
  readonly gates = new Map<string, Gate>()
  private cancelled = false
  private readonly consumed = new Set<string>()
  private tasks: readonly FrameworkTask[] = []
  private capture: TesterTraceCapture | undefined

  constructor(mode: ReportingMode) {
    this.mode = mode
    const names = gateNames(mode)
    for (const name of names)
      this.gates.set(name, {
        status: 'waiting',
        reached: Promise.withResolvers<void>(),
        release: Promise.withResolvers<void>(),
      })
  }

  arm(capture: TesterTraceCapture): void {
    if (this.capture) throw new Error('Fixture capture already armed')
    this.capture = capture
  }

  readonly collectorResponse = async (
    observation: CollectorObservation,
    signal: AbortSignal,
  ): Promise<CollectorDelivery> => {
    if (this.observations.length === 1024)
      throw new Error('Collector recorder exceeds 1,024 entries')
    this.observations.push(observation)
    const event = observation.event
    if (event.kind === ReportingGate.collected) this.tasks = event.tasks
    let kind: string = event.kind
    if (
      event.kind === ReportingGate.taskStarted &&
      this.tasks.find((task) => task.id === event.id)?.type !== 'test'
    )
      kind = ReportingGate.suiteStart
    const gate = this.gates.get(kind)
    if (gate && !this.consumed.has(kind) && !signal.aborted) await this.holdGate(gate, signal, kind)
    return this.mode === ReportingMode.malformed && event.kind === ReportingGate.taskUpdate
      ? 'malformed-ack'
      : 'unchanged'
  }

  private async holdGate(gate: Gate, signal: AbortSignal, kind: string): Promise<void> {
    if (
      this.mode === ReportingMode.flush &&
      kind === ReportingGate.taskUpdate &&
      !(await this.state()).flush?.rpcHeld
    )
      return
    this.consumed.add(kind)
    const cancel = () => this.cancel()
    signal.addEventListener('abort', cancel, { once: true })
    if (signal.aborted) cancel()
    if (!signal.aborted) gate.status = 'reached'
    gate.reached.resolve()
    try {
      await gate.release.promise
    } finally {
      signal.removeEventListener('abort', cancel)
    }
  }

  cancel(): void {
    this.cancelled = true
    for (const gate of this.gates.values()) {
      if (gate.status === 'waiting') gate.status = 'cancelled'
      gate.reached.resolve()
      gate.release.resolve()
    }
  }

  async state(): Promise<ReportingState> {
    if (this.cancelled) throw new Error('Fixture decisions cancelled')
    if (!this.capture) throw new Error('Fixture capture is not armed')
    const checkpoint = await this.capture.checkpoint()
    return parseReportingState(checkpoint.text)
  }

  async run(): Promise<void> {
    if (this.mode === ReportingMode.flush) {
      await this.flush()
      return
    }
    if (this.mode !== ReportingMode.matrix) return
    const gates = Array.from(this.gates.entries())
    for (const [kind, gate] of gates) await this.compareGate(kind, gate)
  }

  private async compareGate(kind: string, gate: Gate): Promise<void> {
    await gate.reached.promise
    const before = await this.state()
    this.reads.push({ gate: kind, state: before })
    assertGateBarrier(kind, before)
    await delay(60)
    const after = await this.state()
    this.reads.push({ gate: kind, state: after })
    assert.deepEqual(after.bodies, before.bodies, `Held ${kind} must retain the lifecycle barrier`)
    gate.release.resolve()
  }

  private async until(check: () => Promise<boolean>): Promise<void> {
    for (let turn = 0; turn < 200; turn++) {
      if (await check()) return
      await delay(5)
    }
    throw new Error('Installed reporting boundary not reached')
  }

  private async flush(): Promise<void> {
    const update = this.gates.get(ReportingGate.taskUpdate)
    const flushed = this.gates.get(ReportingGate.executionFlushed)
    assert(update && flushed && this.capture)
    await update.reached.promise
    await this.until(async () => (await this.state()).flush?.bodyFinished === true)
    const held = await this.state()
    this.reads.push({ gate: 'independent-holds', state: held })
    assert.equal(held.flush?.rpcReleased, false)
    update.release.resolve()
    await this.until(async () =>
      this.observations.some((item) => item.event.kind === ReportingGate.caseSettled),
    )
    assert(!this.observations.some((item) => item.event.kind === ReportingGate.executionFlushed))
    assert(!(await this.state()).messages.includes('response:execute'))
    await this.capture.releaseOriginalRpc()
    await flushed.reached.promise
    this.reads.push({ gate: 'after-original-flush', state: await this.state() })
    flushed.release.resolve()
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}
export function parseReportingState(text: string): ReportingState {
  const value: unknown = JSON.parse(text)
  if (
    !record(value) ||
    !Array.isArray(value.bodies) ||
    !Array.isArray(value.messages) ||
    !value.messages.every((item) => typeof item === 'string') ||
    !Array.isArray(value.clocks) ||
    !value.clocks.every(record) ||
    !Array.isArray(value.hooks) ||
    !value.hooks.every((item) => typeof item === 'string') ||
    (value.errorTrace !== null &&
      (!Array.isArray(value.errorTrace) || !value.errorTrace.every(record)))
  )
    throw new Error('Invalid recorded tester trace')
  return {
    bodies: value.bodies,
    messages: value.messages,
    clocks: value.clocks,
    hooks: value.hooks,
    errorTrace: value.errorTrace,
    flush: parseFlush(value.flush),
  }
}
function parseFlush(value: unknown): ReportingState['flush'] {
  if (value === null) return null
  if (!record(value)) throw new Error('Invalid recorded original RPC state')
  const { rpcHeld, rpcReleased, bodyFinished, calls } = value
  if (
    typeof rpcHeld !== 'boolean' ||
    typeof rpcReleased !== 'boolean' ||
    typeof bodyFinished !== 'boolean' ||
    typeof calls !== 'number'
  )
    throw new Error('Invalid recorded original RPC state')
  return { rpcHeld, rpcReleased, bodyFinished, calls }
}

function gateNames(mode: ReportingMode): string[] {
  if (mode === ReportingMode.matrix) return matrixGates
  if (mode === ReportingMode.flush)
    return [ReportingGate.taskUpdate, ReportingGate.executionFlushed]
  return []
}

/** Asserts what a held lifecycle gate may already have recorded. */
export function assertGateBarrier(
  kind: string,
  before: Pick<ReportingState, 'bodies' | 'messages'>,
): void {
  if (
    kind === ReportingGate.collected ||
    kind === ReportingGate.suiteStart ||
    kind === ReportingGate.taskStarted
  )
    assert.equal(before.bodies.length, 0)
  if (kind === ReportingGate.caseSettled) assert.equal(before.bodies.length, 1)
  if (kind === ReportingGate.executionFlushed) assert(!before.messages.includes('response:execute'))
  if (kind === ReportingGate.testerCleanupSettled)
    assert(!before.messages.includes('response:cleanup'))
  if (kind === ReportingGate.cleanupResponseReceived)
    assert(before.messages.includes('response:cleanup'))
}
