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

const stage = 'pixel-damage'
const selected = nativeStage(stage)
const file = 'src/render/pixels/damage.browser.test.ts'

test('pixel damage selects every DPR row and the inherited-filter case with original clocks', async () => {
  parseStageRun(stage)
  await verifyNativeSource(stage)
  const source = await readFile(selected.file, 'utf8')
  assert(source.includes('it.each([1, 1.25, 1.5, 2])('))
  const title = source.split('\n')[19]?.trim().slice(1, -2)
  assert.equal(title, 'uploads only warm edited pixel columns at DPR %s with exact RGBA')
  const registrations = [1, 1.25, 1.5, 2]
    .map((dpr, index) => ({
      fullName: title.replace('%s', String(dpr)),
      sourceKey: `${file}:19:${index}`,
    }))
    .concat([
      {
        fullName: source.split('\n')[149]?.split("'")[1] ?? '',
        sourceKey: `${file}:150:0`,
      },
    ])
  assert.deepEqual(
    selected.expected.map(({ fullName, sourceKey }) => ({ fullName, sourceKey })),
    registrations,
  )
  assert(selected.expected.every((row) => row.timeoutMs === 15000 && row.retries === 0))
  assert.equal(source.match(/\bexpect\(/g)?.length, 19)
  assert.equal(source.match(/\bafterEach\(/g)?.length, 1)
  assert.equal(source.match(/new TestClock\(/g)?.length, 3)
  assert(source.includes('for (const cleanup of cleanups.splice(0).toReversed()) cleanup()'))
  assert.equal(source.match(/expect\.poll\(/g), null)
  assert.equal(source.match(/\b(?:setTimeout|setInterval|requestAnimationFrame)\(/g), null)
})

test('pixel damage source gate rejects changed DPR rows, pixel oracles, loops, clocks and filter behavior', async () => {
  const source = await readFile(selected.file, 'utf8')
  const replacements: readonly (readonly [string, string])[] = [
    ['[1, 1.25, 1.5, 2]', '[1, 1.5, 2]'],
    ['[1, 1.25, 1.5, 2]', '[1, 1.25, 1.25, 2]'],
    ['[1, 1.25, 1.5, 2]', '[1, 1.25, 1.5, 3]'],
    ['expected[index]', 'actual[index]'],
    ['new TestClock()', 'browserClock()'],
    ['clock.flushFrame()', 'clock.frames.clear()'],
    ["['\\x1b[1;8HX', '\\x1b[1;9HY']", "['\\x1b[1;8HX']"],
    ['reference.clearTextureAtlas()', 'reference.notifyWrite()'],
    ['toHaveBeenCalledTimes(1)', 'toHaveBeenCalled()'],
    ['toBeLessThan(canvas.width / 2)', 'toBeLessThan(canvas.width)'],
    ["toThrow('Injected output transport failure')", 'toBeDefined()'],
    ['copy.mockImplementationOnce', 'copy.mockImplementation'],
    ['.splice(0).toReversed()', '.splice(0)'],
    ['vi.restoreAllMocks()', 'vi.clearAllMocks()'],
    ["output.filter = 'opacity(50%)'", "output.filter = 'none'"],
    ['toBe(filter)', "toBe('none')"],
    [
      'metrics.selfCopies - before.selfCopies).toBe(1)',
      'metrics.selfCopies - before.selfCopies).toBe(0)',
    ],
    ["it('preserves pixel-scroll", "it.skip('preserves pixel-scroll"],
    ['it.each(', 'it.skip.each('],
  ]
  await assertSourceChangesRejected(
    stage,
    replaceEach(source, replacements).concat([source + "\nit('extra', () => {})\n"]),
  )
})

test('pixel damage rejects incomplete, substituted, failed or retried outcomes', () => {
  const result = resultFixture(stage)
  assertResultChangesRejected(stage, result, outcomeTamperings(result))
  assert.throws(() => verifyNativeStage(stage, resultFixture('stamp-cache'), receiptFixture))
})

test('pixel damage keeps exact retirement ACKs and finite fractional cutoffs', () => {
  assertRetirementAckContract(stage)
})
