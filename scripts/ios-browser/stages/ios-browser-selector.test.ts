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

const stage = 'selector'
const selected = nativeStage(stage)

test('Selector selects the complete original with all platform and parameter rows', async () => {
  parseStageRun(stage)
  assert.equal(
    selected.file,
    fileURLToPath(new URL('../../../src/render/tests/selector.browser.test.ts', import.meta.url)),
  )
  await verifyNativeSource(stage)
  assert.equal(selected.expected.length, 50)
  assert.equal(new Set(selected.expected.map((row) => row.fullName)).size, 50)
  assert.equal(new Set(selected.expected.map((row) => row.sourceKey)).size, 50)
  assert.equal(
    selected.expected[0]?.fullName,
    'compatible renderer selection > selects the real fallback without WebGPU globals',
  )
  assert.equal(selected.expected[0]?.sourceKey, 'src/render/tests/selector.browser.test.ts:156:0')
  assert(
    selected.expected.every(
      (row) => row.file === selected.file && row.timeoutMs === 15000 && row.retries === 0,
    ),
  )
  assert.deepEqual(
    selected.expected.slice(1, 11).map((row) => row.fullName),
    [
      'Linux client hints',
      'Linux legacy platform',
      'macOS',
      'Windows',
      'Android client hints',
      'Android legacy platform',
      'ChromeOS client hints',
      'ChromeOS legacy platform',
      'client hints precedence',
      'unknown platform',
    ].map((name) => `compatible renderer selection > selects the automatic renderer for ${name}`),
  )
  assert.deepEqual(
    selected.expected.slice(24, 26).map((row) => row.fullName),
    ['abort', 'dispose'].map(
      (action) =>
        `compatible renderer selection > disposes WebGPU recovery that finishes after ${action} and preserves settings while acquiring it`,
    ),
  )
  assert.deepEqual(
    selected.expected.slice(31, 35).map((row) => row.sourceKey),
    [
      'src/render/tests/selector.browser.test.ts:443:0',
      'src/render/tests/selector.browser.test.ts:443:1',
      'src/render/tests/selector.browser.test.ts:443:2',
      'src/render/tests/selector.browser.test.ts:443:3',
    ],
  )
  assert.notEqual(selected.file, nativeStage('managed-fallback').file)
})

test('Selector complete-byte identity rejects any original change', async () => {
  await assertCompleteByteIdentity(stage)
})

test('Selector result validation rejects missing rows, duplicate IDs and changed outcomes', () => {
  const result = resultFixture(stage)
  assertCasesRejected(
    stage,
    result,
    caseOmissions(result.cases).concat(caseTamperings(result.cases)),
  )
  assert.throws(() => verifyNativeStage(stage, resultFixture('managed-fallback'), receiptFixture))
})

test('Selector appears in launcher and verifier help', async () => {
  await assertListedInHelp(stage)
})
