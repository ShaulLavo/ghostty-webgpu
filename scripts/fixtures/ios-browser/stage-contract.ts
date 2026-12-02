import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import {
  nativeUsage,
  parseNativeArguments,
  type NativeStage,
} from '../../ios-browser/ios-browser-options.ts'
import {
  verifyNativeSource,
  verifyNativeSourceBytes,
} from '../../ios-browser/ios-browser-source.ts'
import { nativeStage } from '../../ios-browser/ios-browser-stages.ts'
import { verifyNativeStage } from '../../ios-browser/ios-browser-verify.ts'
import { receiptFixture, resultFixture } from './result-fixture.ts'

// Shared assertions for the per-stage manifest tests. Unit records only; nothing here runs a device.

type StageResult = ReturnType<typeof resultFixture>
type StageCases = StageResult['cases']
type SourceReplacement = readonly [before: string, after: string]

const sourceChanged = /Native manifest source changed/

export function parseStageRun(stage: NativeStage) {
  const request = parseNativeArguments([
    '--stage',
    stage,
    '--udid',
    '00000000-0000-0000-0000-000000000000',
    '--result',
    `/not-executed/${stage}.json`,
  ])
  assert.equal(request.kind, 'run')
  if (request.kind !== 'run') throw new Error('Expected an explicit run request')
  assert.equal(request.options.stage, stage)
  return request.options
}

function readStageSource(stage: NativeStage): Promise<string> {
  return readFile(nativeStage(stage).file, 'utf8')
}

// Each replacement must actually change the source, so a stale pattern fails loudly.
export function replaceEach(source: string, replacements: readonly SourceReplacement[]): string[] {
  return replacements.map(([before, after]) => {
    const changed = source.replace(before, after)
    assert.notEqual(changed, source, before)
    return changed
  })
}

export async function assertSourceChangesRejected(
  stage: NativeStage,
  changedSources: readonly string[],
): Promise<void> {
  for (const changed of changedSources)
    assert.throws(() => verifyNativeSourceBytes(stage, changed), sourceChanged)
  await verifyNativeSource(stage)
}

export async function assertCompleteByteIdentity(stage: NativeStage): Promise<void> {
  await assertSourceChangesRejected(stage, [(await readStageSource(stage)) + '\n'])
}

export function assertResultChangesRejected(
  stage: NativeStage,
  result: StageResult,
  changes: readonly object[],
): void {
  verifyNativeStage(stage, result, receiptFixture)
  for (const change of changes)
    assert.throws(() => verifyNativeStage(stage, { ...result, ...change }, receiptFixture))
}

export function assertCasesRejected(
  stage: NativeStage,
  result: StageResult,
  caseLists: readonly unknown[],
): void {
  assertResultChangesRejected(
    stage,
    result,
    caseLists.map((cases) => ({ cases })),
  )
}

export function caseOmissions(cases: StageCases): unknown[] {
  return Array.from(cases, (_row, index) => cases.filter((_item, at) => at !== index))
}

// Duplicate identity, changed clock, retry and failure on otherwise complete case lists.
export function caseTamperings(cases: StageCases): unknown[] {
  return [
    cases.concat(cases.slice(0, 1)),
    cases.map((row) => ({ ...row, expected: { ...row.expected, timeoutMs: 20000 } })),
    cases.map((row) => ({ ...row, outcome: { ...row.outcome, retryCount: 1 } })),
    cases.map((row) => ({
      ...row,
      actualId: 'repeated',
      outcome: { ...row.outcome, id: 'repeated' },
    })),
    cases.map((row) => ({ ...row, outcome: { ...row.outcome, state: 'fail' } })),
  ]
}

// Incomplete, substituted, failed, skipped or retried outcomes for whole-file stages.
export function outcomeTamperings({ cases }: StageResult): object[] {
  return [
    { exit: 0 },
    { rootBrowserSuiteComplete: true },
    { cases: [] },
    { cases: cases.slice(1) },
    { cases: cases.concat(cases.slice(0, 1)) },
    { cases: cases.map((row) => ({ ...row, started: false })) },
    { cases: cases.map((row) => ({ ...row, expected: { ...row.expected, sourceKey: 'other' } })) },
    { cases: cases.map((row) => ({ ...row, expected: { ...row.expected, fullName: 'other' } })) },
    { cases: cases.map((row) => ({ ...row, expected: { ...row.expected, timeoutMs: 1 } })) },
    { cases: cases.map((row) => ({ ...row, outcome: { ...row.outcome, retryCount: 1 } })) },
    { cases: cases.map((row) => ({ ...row, outcome: { ...row.outcome, state: 'fail' } })) },
    { cases: cases.map((row) => ({ ...row, outcome: { ...row.outcome, state: 'skip' } })) },
  ]
}

// Retirement needs safe, equal ACKs with nothing pending; cutoffs may be fractional but finite.
export function assertRetirementAckContract(stage: NativeStage): void {
  const result = resultFixture(stage)
  const documents = result.documents.map((row) => ({
    ...row,
    acceptedThrough: 0,
    ackedThrough: 0,
    cutoff: 0.25,
  }))
  verifyNativeStage(stage, { ...result, documents }, receiptFixture)
  for (const changes of [
    { acceptedThrough: 1 },
    { pending: 1 },
    { acceptedThrough: -1, ackedThrough: -1 },
    { acceptedThrough: 0.5, ackedThrough: 0.5 },
    { acceptedThrough: Number.MAX_SAFE_INTEGER + 1, ackedThrough: Number.MAX_SAFE_INTEGER + 1 },
    { cutoff: -1 },
    { cutoff: Infinity },
    { cutoff: NaN },
  ]) {
    const changed = documents.map((row) => ({ ...row, ...changes }))
    assert.throws(() => verifyNativeStage(stage, { ...result, documents: changed }, receiptFixture))
  }
  assert.throws(() => verifyNativeStage(stage, result, { ...receiptFixture, exit: 0 }))
}

export async function verifierUsageStages(): Promise<string[]> {
  const verifier = await readFile(
    new URL('../../ios-browser/ios-browser-verify.ts', import.meta.url),
    'utf8',
  )
  const usage = verifier.match(
    /Usage: node scripts\/ios-browser\/ios-browser-verify\.ts ([^ ]+) /,
  )?.[1]
  assert(usage)
  assert.equal(usage, nativeUsage.split('--stage ')[1]?.split(' --udid')[0])
  return usage.split('|')
}

export async function assertListedInHelp(stage: NativeStage): Promise<void> {
  assert((await verifierUsageStages()).includes(stage))
}
