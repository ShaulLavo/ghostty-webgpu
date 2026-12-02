import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'vitest'
import { verifyNativeSource } from '../ios-browser-source.ts'
import { nativeStage } from '../ios-browser-stages.ts'
import { verifyNativeStage } from '../ios-browser-verify.ts'
import { resultFixture, receiptFixture } from '../../fixtures/ios-browser/result-fixture.ts'
import {
  parseStageRun,
  assertSourceChangesRejected,
  assertResultChangesRejected,
  outcomeTamperings,
  assertRetirementAckContract,
} from '../../fixtures/ios-browser/stage-contract.ts'

const stage = 'canvas-rasterizer'
const selected = nativeStage(stage)
const file = 'src/render/shared/atlas/canvas-rasterizer.browser.test.ts'

test('canvas rasterizer selects all eight original callbacks, source locations and clocks', async () => {
  parseStageRun(stage)
  await verifyNativeSource(stage)
  const source = await readFile(selected.file, 'utf8')
  assert.equal(selected.expected.length, 8)
  const registrations = source
    .split('\n')
    .flatMap((line, index) =>
      line.startsWith('it(')
        ? [{ fullName: line.split("'")[1], sourceKey: `${file}:${index + 1}:0` }]
        : [],
    )
  assert.deepEqual(
    selected.expected.map(({ fullName, sourceKey }) => ({ fullName, sourceKey })),
    registrations,
  )
  assert(selected.expected.every((row) => row.timeoutMs === 15000 && row.retries === 0))
  assert.equal(source.match(/\bexpect\(/g)?.length, 27)
  assert.equal(
    source.match(/\b(?:beforeAll|beforeEach|afterAll|afterEach|onTestFinished)\(/g),
    null,
  )
  assert.equal(
    source.match(
      /\b(?:setTimeout|setInterval|requestAnimationFrame|Date\.now|performance\.now)\(/g,
    ),
    null,
  )
  assert.equal(source.match(/expect\.poll\(/g), null)
})

test('canvas rasterizer source gate rejects changed loops, assertions, fonts and registrations', async () => {
  const source = await readFile(selected.file, 'utf8')
  const changed = [
    source.replace('index < 4_096', 'index < 4'),
    source.replace('pixels <= 4 * 1_024 * 1_024', 'pixels <= 1_024'),
    source.replace('[1, 1.25, 1.5, 2, 2.2]', '[1]'),
    source.replace("family: 'monospace'", "family: 'replacement'"),
    source.replace('boldWeight: 900, weight: 300', 'boldWeight: 700, weight: 400'),
    source.replace('toBeLessThanOrEqual(1)', 'toBeLessThanOrEqual(2)'),
    source.replace("expect(emoji.kind).toBe('color')", "expect(emoji.kind).toBe('grayscale')"),
    source.replace('toEqual(first)', 'toBeDefined()'),
    source.replace("it('keeps", "it.skip('keeps"),
    source + "\nit('extra case', () => {})\n",
  ]
  for (const item of changed) assert.notEqual(item, source)
  await assertSourceChangesRejected(stage, changed)
})

test('canvas rasterizer rejects incomplete, substituted, failed or retried outcomes', () => {
  const result = resultFixture(stage)
  assertResultChangesRejected(stage, result, outcomeTamperings(result))
  assert.throws(() => verifyNativeStage(stage, resultFixture('font-geometry'), receiptFixture))
})

test('canvas rasterizer keeps exact retirement ACKs and finite fractional cutoffs', () => {
  assertRetirementAckContract(stage)
})
