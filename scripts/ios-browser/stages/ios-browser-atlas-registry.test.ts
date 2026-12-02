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

const stage = 'atlas-registry'
const selected = nativeStage(stage)

test('Atlas registry selects the complete original and its eleven exact case identities', async () => {
  parseStageRun(stage)
  assert.equal(
    selected.file,
    fileURLToPath(
      new URL('../../../src/render/webgpu/atlas-registry.browser.test.ts', import.meta.url),
    ),
  )
  await verifyNativeSource(stage)
  assert.deepEqual(
    selected.expected.map((row) => row.fullName),
    [
      'reuses equal descriptors, keeps peers alive and removes listeners on the last release',
      'isolates all fitted font fields and DPR while ignoring property insertion order',
      'retires acquisitions on loading without mutating a live peer atlas',
      'retires acquisitions on loadingdone without mutating a live peer atlas',
      'retires acquisitions on loadingerror without mutating a live peer atlas',
      'detects preloaded same-metric resource replacement before a new owner joins',
      'isolates acquisition after a FontFace ascentOverride mutation',
      'isolates acquisition after a FontFace descentOverride mutation',
      'isolates acquisition after a FontFace lineGapOverride mutation',
      'isolates acquisition after a FontFace display mutation',
      'isolates acquisition after a FontFace sizeAdjust mutation',
    ],
  )
  assert.deepEqual(
    selected.expected.map((row) => row.sourceKey),
    [
      'src/render/webgpu/atlas-registry.browser.test.ts:43:0',
      'src/render/webgpu/atlas-registry.browser.test.ts:63:0',
      'src/render/webgpu/atlas-registry.browser.test.ts:90:0',
      'src/render/webgpu/atlas-registry.browser.test.ts:90:1',
      'src/render/webgpu/atlas-registry.browser.test.ts:90:2',
      'src/render/webgpu/atlas-registry.browser.test.ts:103:0',
      'src/render/webgpu/atlas-registry.browser.test.ts:119:0',
      'src/render/webgpu/atlas-registry.browser.test.ts:119:1',
      'src/render/webgpu/atlas-registry.browser.test.ts:119:2',
      'src/render/webgpu/atlas-registry.browser.test.ts:119:3',
      'src/render/webgpu/atlas-registry.browser.test.ts:119:4',
    ],
  )
  assert(selected.expected.every((row) => row.timeoutMs === 15000 && row.retries === 0))
  assert.notEqual(selected.file, nativeStage('displayed-frame-boundaries').file)
})

test('Atlas registry complete-byte identity rejects any original change', async () => {
  await assertCompleteByteIdentity(stage)
})

test('Atlas registry result validation rejects missing rows, duplicate IDs and changed outcomes', () => {
  const result = resultFixture(stage)
  assertCasesRejected(
    stage,
    result,
    caseOmissions(result.cases).concat(caseTamperings(result.cases)),
  )
  assert.throws(() => verifyNativeStage(stage, resultFixture('canvas-image'), receiptFixture))
})

test('Atlas registry appears in launcher and verifier help', async () => {
  await assertListedInHelp(stage)
})
