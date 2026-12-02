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

const stage = 'worker-write-queue'
const selected = nativeStage(stage)

test('worker write queue selects the complete dist-worker original and all four cases', async () => {
  parseStageRun(stage)
  assert.equal(
    selected.file,
    fileURLToPath(new URL('../../../src/worker/write-queue.browser.test.ts', import.meta.url)),
  )
  await verifyNativeSource(stage)
  assert.deepEqual(
    selected.expected.map((row) => row.fullName),
    [
      'transfers owned batched buffers and acknowledges native parsing',
      'keeps batched output ahead of later write and appearance controls',
      'cancels a queued worker write without cancelling its neighbors',
      'rejects queued worker writes before disposal finishes',
    ],
  )
  assert.deepEqual(
    selected.expected.map((row) => row.sourceKey),
    [32, 54, 71, 89].map((line) => `src/worker/write-queue.browser.test.ts:${line}:0`),
  )
  assert(selected.expected.every((row) => row.timeoutMs === 15000 && row.retries === 0))
  assert.notEqual(selected.file, nativeStage('write-queue').file)
})

test('worker queue source identity preserves real worker, font, transfer, cancellation and disposal', async () => {
  const source = await readFile(selected.file, 'utf8')
  const replacements: readonly (readonly [string, string])[] = [
    ["'../../dist/worker/index.js'", "'../worker/index.js'"],
    ["backend: 'webgl'", "backend: 'auto'"],
    ['source: { url: testFontUrl }', 'source: { bytes: new Uint8Array() }'],
    ['timeBudgetMs: 12', 'timeBudgetMs: 120'],
    ["vi.spyOn(MessagePort.prototype, 'postMessage')", "vi.spyOn(Worker.prototype, 'postMessage')"],
    ['transfer.length === 1', 'transfer.length === 0'],
    ['postMessage.mockRestore()', 'postMessage.mockClear()'],
    ['controller.abort()', 'void controller'],
    ["expect(text).not.toContain('cancelled')", "expect(text).toContain('cancelled')"],
    ['Array.from({ length: 8 }', 'Array.from({ length: 7 }'],
    ['await disposal', 'void disposal'],
    ['for (const terminal of active.splice(0)) await terminal.dispose()', 'active.length = 0'],
    ['for (const container of containers.splice(0)) container.remove()', 'containers.length = 0'],
  ]
  await assertSourceChangesRejected(stage, replaceEach(source, replacements))
})

test('worker queue saved-result validation rejects missing cases, duplicates and changed options', () => {
  const result = resultFixture(stage)
  assertCasesRejected(
    stage,
    result,
    caseOmissions(result.cases).concat(caseTamperings(result.cases)),
  )
  assert.throws(() => verifyNativeStage(stage, resultFixture('write-queue'), receiptFixture))
})

test('worker queue appears in launcher and saved-result verifier help', async () => {
  await assertListedInHelp(stage)
})
