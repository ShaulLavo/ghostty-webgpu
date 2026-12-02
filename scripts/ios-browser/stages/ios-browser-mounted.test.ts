import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'vitest'
import { verifyNativeSource } from '../ios-browser-source.ts'
import { nativeStage } from '../ios-browser-stages.ts'
import { verifyNativeStage } from '../ios-browser-verify.ts'
import { resultFixture, receiptFixture } from '../../fixtures/ios-browser/result-fixture.ts'
import {
  parseStageRun,
  replaceEach,
  assertSourceChangesRejected,
  assertResultChangesRejected,
  outcomeTamperings,
  assertRetirementAckContract,
} from '../../fixtures/ios-browser/stage-contract.ts'

const stage = 'mounted-scroll'
const selected = nativeStage(stage)
const file = 'src/render/canvas/mounted-scroll.browser.test.ts'

test('mounted scroll selects both renderer modes with original metrics, full RGBA and clocks', async () => {
  parseStageRun(stage)
  await verifyNativeSource(stage)
  const source = await readFile(selected.file, 'utf8')
  assert(source.includes("it.each(['canvas2d-fill-text', 'canvas2d-pixels'] as const)("))
  const title = source.split('\n')[53]?.trim().slice(1, -2)
  assert.equal(title, 'reuses rows after mounted public Terminal output scroll (%s)')
  const registrations = ['canvas2d-fill-text', 'canvas2d-pixels'].map((mode, index) => ({
    fullName: title.replace('%s', mode),
    sourceKey: `${file}:53:${index}`,
  }))
  assert.deepEqual(
    selected.expected.map(({ fullName, sourceKey }) => ({ fullName, sourceKey })),
    registrations,
  )
  assert(selected.expected.every((row) => row.timeoutMs === 15000 && row.retries === 0))
  assert.equal(source.match(/\bexpect\(/g)?.length, 12)
  assert.equal(source.match(/new TestClock\(/g)?.length, 2)
  assert.equal(source.match(/clock.flushFrame\(/g)?.length, 3)
  assert.equal(source.match(/getImageData\(/g)?.length, 2)
  assert(source.includes('for (let row = 6; row < 10; row += 1)'))
  assert(source.includes('schedulerClock: clock'))
  assert(source.includes('new Promise(requestAnimationFrame)'))
  assert.equal(source.match(/expect\.poll\(/g), null)
})

test('mounted scroll source gate rejects changed modes, oracle, metrics, callbacks, clocks and cleanup', async () => {
  const source = await readFile(selected.file, 'utf8')
  const replacements: readonly (readonly [string, string])[] = [
    ["['canvas2d-fill-text', 'canvas2d-pixels']", "['canvas2d-fill-text']"],
    ["['canvas2d-fill-text', 'canvas2d-pixels']", "['canvas2d-pixels', 'canvas2d-fill-text']"],
    ['expectedBytes[index]', 'actualBytes[index]'],
    ['actualBytes.length).toBe(expectedBytes.length)', 'actualBytes.length).toBe(0)'],
    ['new TestClock()', 'browserClock()'],
    ['clock.flushFrame()', 'clock.frames.clear()'],
    ['schedulerClock: clock', 'schedulerClock: undefined'],
    ['row < 10', 'row < 7'],
    ['toHaveBeenCalledOnce()', 'toHaveBeenCalled()'],
    [
      'metrics.repaintedRows - before.repaintedRows).toBe(1)',
      'metrics.repaintedRows - before.repaintedRows).toBe(6)',
    ],
    [
      'metrics.movedRows - before.movedRows).toBe(5)',
      'metrics.movedRows - before.movedRows).toBe(0)',
    ],
    ['reference?.dispose()', 'reference?.notifyWrite()'],
    ['terminal.dispose()', 'terminal.clear()'],
    ['runtime.dispose()', 'runtime.createTerminal()'],
    ['host.remove()', 'host.replaceChildren()'],
    ['vi.restoreAllMocks()', 'vi.clearAllMocks()'],
    ['new Promise(requestAnimationFrame)', 'Promise.resolve()'],
    ['it.each(', 'it.skip.each('],
  ]
  await assertSourceChangesRejected(
    stage,
    replaceEach(source, replacements).concat([source + "\nit('extra', () => {})\n"]),
  )
})

test('mounted scroll rejects incomplete, substituted, failed or retried outcomes', () => {
  const result = resultFixture(stage)
  assertResultChangesRejected(stage, result, outcomeTamperings(result))
  assert.throws(() => verifyNativeStage(stage, resultFixture('stamp-cache'), receiptFixture))
})

test('mounted scroll keeps exact retirement ACKs and finite fractional cutoffs', () => {
  assertRetirementAckContract(stage)
})
