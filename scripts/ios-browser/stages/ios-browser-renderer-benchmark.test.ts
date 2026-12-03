import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { test } from 'vitest'
import { verifyNativeSource } from '../ios-browser-source.ts'
import { nativeStage } from '../ios-browser-stages.ts'
import { verifyNativeStage } from '../ios-browser-verify.ts'
import { resultFixture, receiptFixture } from '../../fixtures/ios-browser/result-fixture.ts'
import {
  parseStageRun,
  assertCompleteByteIdentity,
  assertCasesRejected,
  caseOmissions,
  caseTamperings,
  assertListedInHelp,
} from '../../fixtures/ios-browser/stage-contract.ts'

const stage = 'renderer-benchmark'
const selected = nativeStage(stage)

test('Renderer benchmark selects both complete native and canvas tables', async () => {
  parseStageRun(stage)
  assert.equal(
    selected.file,
    fileURLToPath(new URL('../../../bench/renderer-benchmark.browser.test.ts', import.meta.url)),
  )
  await verifyNativeSource(stage)
  assert.deepEqual(
    selected.expected.map((row) => row.fullName),
    [
      'benchmarks webgl2 with native frames and no idle work',
      'benchmarks webgpu with native frames and no idle work',
      'selects and paints canvas2d in the benchmark factory',
      'selects and paints canvas2d-pixels in the benchmark factory',
    ],
  )
  assert.deepEqual(
    selected.expected.map((row) => row.sourceKey),
    ['14:0', '14:1', '46:0', '46:1'].map(
      (key) => `bench/renderer-benchmark.browser.test.ts:${key}`,
    ),
  )
  assert(selected.expected.every((row) => row.timeoutMs === 15000 && row.retries === 0))
  assert.notEqual(selected.file, nativeStage('displayed-frame-boundaries').file)
})

test('Renderer benchmark complete-byte identity rejects any original change', async () => {
  await assertCompleteByteIdentity(stage)
})

test('Renderer benchmark result validation rejects missing rows, duplicate IDs and changed outcomes', () => {
  const result = resultFixture(stage)
  assertCasesRejected(
    stage,
    result,
    caseOmissions(result.cases).concat(caseTamperings(result.cases)),
  )
  assert.throws(() => verifyNativeStage(stage, resultFixture('canvas-image'), receiptFixture))
})

test('Renderer benchmark appears in launcher and verifier help', async () => {
  await assertListedInHelp(stage)
})
