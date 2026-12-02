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

const stage = 'webgpu'
const selected = nativeStage(stage)

test('WebGPU selects the complete original and its two exact case identities', async () => {
  parseStageRun(stage)
  assert.equal(
    selected.file,
    fileURLToPath(new URL('../../../src/render/tests/webgpu.browser.test.ts', import.meta.url)),
  )
  await verifyNativeSource(stage)
  assert.deepEqual(
    selected.expected.map((row) => row.fullName),
    [
      'creates a WebGPU device, submits a frame, and reads pixels back',
      'rasterizes and uploads grayscale and color atlas pages',
    ],
  )
  assert.deepEqual(
    selected.expected.map((row) => row.sourceKey),
    [75, 83].map((line) => `src/render/tests/webgpu.browser.test.ts:${line}:0`),
  )
  assert(selected.expected.every((row) => row.timeoutMs === 15000 && row.retries === 0))
  assert.notEqual(selected.file, nativeStage('displayed-frame-boundaries').file)
})

test('WebGPU complete-byte identity rejects any original change', async () => {
  await assertCompleteByteIdentity(stage)
})

test('WebGPU result validation rejects missing rows, duplicate IDs and changed outcomes', () => {
  const result = resultFixture(stage)
  assertCasesRejected(
    stage,
    result,
    caseOmissions(result.cases).concat(caseTamperings(result.cases)),
  )
  assert.throws(() => verifyNativeStage(stage, resultFixture('canvas-image'), receiptFixture))
})

test('WebGPU appears in launcher and verifier help', async () => {
  await assertListedInHelp(stage)
})
