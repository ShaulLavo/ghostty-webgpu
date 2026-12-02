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

const stage = 'gpu-textures'
const selected = nativeStage(stage)

test('GPU textures select the complete original and its three exact case identities', async () => {
  parseStageRun(stage)
  assert.equal(
    selected.file,
    fileURLToPath(
      new URL('../../../src/render/webgpu/gpu-textures.browser.test.ts', import.meta.url),
    ),
  )
  await verifyNativeSource(stage)
  assert.deepEqual(
    selected.expected.map((row) => row.fullName),
    [
      'uploads odd-stride dirty rectangles to two layers of each growing texture array',
      'rejects a layer capacity above the adapter limit before allocating textures',
      'starts each kind at one layer and preserves existing pixels when only grayscale grows',
    ],
  )
  assert.deepEqual(
    selected.expected.map((row) => row.sourceKey),
    [64, 93, 101].map((line) => `src/render/webgpu/gpu-textures.browser.test.ts:${line}:0`),
  )
  assert(selected.expected.every((row) => row.timeoutMs === 15000 && row.retries === 0))
  assert.notEqual(selected.file, nativeStage('displayed-frame-boundaries').file)
})

test('GPU texture complete-byte identity rejects any original change', async () => {
  await assertCompleteByteIdentity(stage)
})

test('GPU texture result validation rejects missing rows, duplicate IDs and changed outcomes', () => {
  const result = resultFixture(stage)
  assertCasesRejected(
    stage,
    result,
    caseOmissions(result.cases).concat(caseTamperings(result.cases)),
  )
  assert.throws(() => verifyNativeStage(stage, resultFixture('canvas-image'), receiptFixture))
})

test('GPU textures appear in launcher and verifier help', async () => {
  await assertListedInHelp(stage)
})
