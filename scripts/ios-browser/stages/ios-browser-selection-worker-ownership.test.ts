import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { test } from 'vitest'
import { verifyNativeSource } from '../ios-browser-source.ts'
import { nativeStage } from '../ios-browser-stages.ts'
import { verifyNativeStage } from '../ios-browser-verify.ts'
import { resultFixture, receiptFixture } from '../../fixtures/ios-browser/result-fixture.ts'
import {
  parseStageRun,
  replaceEach,
  assertSourceChangesRejected,
  assertCasesRejected,
  caseOmissions,
  caseTamperings,
  assertListedInHelp,
} from '../../fixtures/ios-browser/stage-contract.ts'

const stage = 'selection-worker-ownership'
const selected = nativeStage(stage)

test('worker selection ownership selects all three complete interruption rows', async () => {
  parseStageRun(stage)
  assert.equal(
    selected.file,
    fileURLToPath(
      new URL('../../../src/dom/tests/selection-worker-ownership.browser.test.ts', import.meta.url),
    ),
  )
  await verifyNativeSource(stage)
  assert.deepEqual(
    selected.expected.map((row) => row.fullName),
    ['cancel', 'dispose', 'new press'].map(
      (interruption) =>
        `keeps real packaged native ownership when ${interruption} interrupts a stale pending release`,
    ),
  )
  assert.deepEqual(
    selected.expected.map((row) => row.sourceKey),
    [0, 1, 2].map(
      (index) => `src/dom/tests/selection-worker-ownership.browser.test.ts:13:${index}`,
    ),
  )
  assert(selected.expected.every((row) => row.timeoutMs === 60000 && row.retries === 0))
  assert.notEqual(selected.file, nativeStage('worker-write-queue').file)
})

test('worker selection source identity preserves native authority, clocks and cleanup', async () => {
  const source = await readFile(selected.file, 'utf8')
  const replacements: readonly (readonly [string, string])[] = [
    ["['cancel', 'dispose', 'new press']", "['cancel', 'dispose']"],
    ["backend: 'webgl'", "backend: 'auto'"],
    ['url: testFontUrl', "url: 'substitute.woff2'"],
    ["await execution.request('refresh', [0, 1])", 'await Promise.resolve()'],
    ['performance.now() + 30_000', 'performance.now() + 10000'],
    ['setTimeout(resolve, 10)', 'setTimeout(resolve, 1)'],
    ["operation: 'selectionRelease'", "operation: 'selectionPress'"],
    ['expect(afterResize).toEqual(current)', 'expect(afterResize.layout).toEqual(current.layout)'],
    ['{ ...identity, generation: 0 }', '{ ...identity, generation: 1 }'],
    ["root.style.width = '440px'", "root.style.width = '400px'"],
    [
      'expect(changed.revision).toBeGreaterThan(identity.revision)',
      'expect(changed.revision).toBeGreaterThanOrEqual(identity.revision)',
    ],
    ['execution.dispose()', 'Promise.resolve()'],
    ['60_000,', '20000,'],
  ]
  await assertSourceChangesRejected(stage, replaceEach(source, replacements))
})

test('worker selection saved-result validation rejects missing rows and changed options', () => {
  const result = resultFixture(stage)
  assertCasesRejected(
    stage,
    result,
    caseOmissions(result.cases).concat(caseTamperings(result.cases)),
  )
  assert.throws(() => verifyNativeStage(stage, resultFixture('worker-write-queue'), receiptFixture))
})

test('worker selection ownership appears in launcher and verifier help', async () => {
  await assertListedInHelp(stage)
})
