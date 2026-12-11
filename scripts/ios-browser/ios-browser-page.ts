import type { RunnerTask, RunnerTaskResultPack, SerializedConfig } from 'vitest'
import {
  getFrameworkObservation,
  getFrameworkTraceDocument,
  type FrameworkObservation,
} from '@waffle-os/runtime/testing/page-runner/framework-page'
import { errorJson, frameworkTasks, frameworkUpdates, taskUpdate } from '../ios-browser-records.ts'
import { FrameworkTraceKind } from './ios-browser-framework.ts'

// The returned promise never rejects: reporting failures are swallowed here.
function observe(
  operation: (observation: FrameworkObservation) => Promise<void> | void,
): Promise<void> | undefined {
  try {
    const observation = getFrameworkObservation()
    if (!observation || observation.signal.aborted) return
    return operation(observation)?.catch(() => {})
  } catch {
    // Reporting failure must not replace an official framework outcome.
    return
  }
}

export function collected(
  tasks: readonly RunnerTask[],
  config: SerializedConfig,
): Promise<void> | undefined {
  return observe((observation) => observation.collected(() => frameworkTasks(tasks, config)))
}

export function taskStarted(task: RunnerTask): Promise<void> | undefined {
  return observe((observation) => observation.taskStarted(() => task.id))
}

export function taskUpdated(packs: readonly RunnerTaskResultPack[]): void {
  void observe((observation) => observation.taskUpdate(() => frameworkUpdates(packs)))
}

export function caseSettled(task: RunnerTask): Promise<void> | undefined {
  return observe((observation) =>
    observation.caseSettled(() => {
      if (task.type !== 'test') return null
      const result = task.result
      if (!result) return null
      return [taskUpdate(task.id, result)]
    }),
  )
}

export function caughtError(error: unknown, source: string): void {
  void observe((observation) => observation.error(() => ({ error: errorJson(error), source })))
}

export function executionFlushed(): Promise<void> | undefined {
  return observe((observation) => observation.executionFlushed())
}

export function testerCleanupSettled(): Promise<void> | undefined {
  return observe((observation) => observation.testerCleanupSettled())
}

export function catcherInstalled(): void {
  void observe((observation) => observation.catcherInstalled())
}

export async function cleanupResponseReceived(): Promise<void> {
  await observe((observation) => observation.cleanupResponseReceived())
  const trace = getFrameworkTraceDocument()
  if (trace?.kind === FrameworkTraceKind.orchestrator) await trace.waitForTesterTrace()
  await observe((observation) => observation.waitForRetirement())
}

export async function initialViewport(): Promise<
  Awaited<ReturnType<FrameworkObservation['waitForInitialViewport']>> | undefined
> {
  return getFrameworkObservation()?.waitForInitialViewport()
}
