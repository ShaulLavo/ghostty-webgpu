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

const stage = 'shared-atlas'
const selected = nativeStage(stage)

test('Shared atlas selects the complete original and its sixteen exact case identities', async () => {
  parseStageRun(stage)
  assert.equal(
    selected.file,
    fileURLToPath(
      new URL('../../../src/render/tests/shared-atlas.browser.test.ts', import.meta.url),
    ),
  )
  await verifyNativeSource(stage)
  assert.deepEqual(
    selected.expected.map((row) => row.fullName),
    [
      'shares one atlas texture set between terminals with equal fonts and keeps their pixels',
      'moves only the terminal whose font changes and leaves its peers drawing the shared atlas',
      'rebuilds a sharing terminal from its own eviction queue after a peer clears the atlas',
      'restores one terminal on a replacement device while its peer keeps the original device',
      'keeps different DPR and font descriptors in different atlas sets',
      'releases textures only when the last sharing terminal is disposed',
      'keeps the previous texture alive through growth until the coordinator submits its peer',
      'keeps the previous texture alive through invalidation until the coordinator submits its peer',
      'restores all sharing terminals after real device loss with one fresh texture generation',
      'keeps the prior font and releases a new owner when font texture allocation fails',
      'releases retired textures when the invalidating sharer disposes before repaint and its peer stays idle',
      'releases idle-device textures during growth while another device has an encoded frame',
      'releases idle-device textures during invalidation while another device has an encoded frame',
      'keeps the final device lease alive until its encoded owner is submitted',
      'keeps the final device lease alive until its encoded owner is failed',
      'keeps the final device lease alive until its encoded owner is detached',
    ],
  )
  assert.deepEqual(
    selected.expected.map((row) => row.sourceKey),
    [
      'src/render/tests/shared-atlas.browser.test.ts:232:0',
      'src/render/tests/shared-atlas.browser.test.ts:246:0',
      'src/render/tests/shared-atlas.browser.test.ts:266:0',
      'src/render/tests/shared-atlas.browser.test.ts:278:0',
      'src/render/tests/shared-atlas.browser.test.ts:296:0',
      'src/render/tests/shared-atlas.browser.test.ts:306:0',
      'src/render/tests/shared-atlas.browser.test.ts:330:0',
      'src/render/tests/shared-atlas.browser.test.ts:330:1',
      'src/render/tests/shared-atlas.browser.test.ts:400:0',
      'src/render/tests/shared-atlas.browser.test.ts:417:0',
      'src/render/tests/shared-atlas.browser.test.ts:435:0',
      'src/render/tests/shared-atlas.browser.test.ts:462:0',
      'src/render/tests/shared-atlas.browser.test.ts:462:1',
      'src/render/tests/shared-atlas.browser.test.ts:514:0',
      'src/render/tests/shared-atlas.browser.test.ts:514:1',
      'src/render/tests/shared-atlas.browser.test.ts:514:2',
    ],
  )
  assert(selected.expected.every((row) => row.timeoutMs === 15000 && row.retries === 0))
  assert.notEqual(selected.file, nativeStage('displayed-frame-boundaries').file)
})

test('Shared atlas complete-byte identity rejects any original change', async () => {
  await assertCompleteByteIdentity(stage)
})

test('Shared atlas result validation rejects missing rows, duplicate IDs and changed outcomes', () => {
  const result = resultFixture(stage)
  assertCasesRejected(
    stage,
    result,
    caseOmissions(result.cases).concat(caseTamperings(result.cases)),
  )
  assert.throws(() => verifyNativeStage(stage, resultFixture('canvas-image'), receiptFixture))
})

test('Shared atlas appears in launcher and verifier help', async () => {
  await assertListedInHelp(stage)
})
