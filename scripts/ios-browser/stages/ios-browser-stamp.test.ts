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

const stage = 'stamp-cache'
const selected = nativeStage(stage)
const file = 'src/render/pixels/stamp-cache.browser.test.ts'

test('stamp cache selects all six original callbacks, source locations and clocks', async () => {
  parseStageRun(stage)
  await verifyNativeSource(stage)
  const source = await readFile(selected.file, 'utf8')
  assert.equal(selected.expected.length, 6)
  const registrations = source.split('\n').flatMap((line, index) =>
    line.startsWith('  it(')
      ? [
          {
            fullName: 'Canvas resident stamp cache > ' + line.split("'")[1],
            sourceKey: `${file}:${index + 1}:2`,
          },
        ]
      : [],
  )
  assert.deepEqual(
    selected.expected.map(({ fullName, sourceKey }) => ({ fullName, sourceKey })),
    registrations,
  )
  assert(selected.expected.every((row) => row.timeoutMs === 15000 && row.retries === 0))
  assert.equal(source.match(/\bexpect\(/g)?.length, 28)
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

test('stamp cache source gate rejects changed raster inputs, memory, mocks, assertions and registrations', async () => {
  const source = await readFile(selected.file, 'utf8')
  const changed = [
    source.replace("font: '20px monospace'", "font: '20px replacement'"),
    source.replace('navigator.userAgent', "'substituted-browser'"),
    source.replace("shape: ['glyph', '👩‍💻', 1.5, 24]", "shape: ['glyph', 'Ag', 1.5, 24]"),
    source.replace('identity({ alpha: 0.5 }),', 'identity({ alpha: 1 }),'),
    source.replace('getImageData(0, 0, 64, 32)', 'getImageData(0, 0, 1, 1)'),
    source.replace('storage.memory.grow(1)', 'storage.memory.grow(0)'),
    source.replace('toHaveBeenCalledOnce()', 'toHaveBeenCalled()'),
    source.replace('toEqual([...source.image.data])', 'toBeDefined()'),
    source.replace(
      'mockReturnValueOnce(storage.memory.buffer.byteLength + 1)',
      'mockReturnValueOnce(0)',
    ),
    source.replace('toHaveLength(1)', 'toHaveLength(0)'),
    source.replace("it('does zero", "it.skip('does zero"),
    source + "\nit('extra case', () => {})\n",
  ]
  for (const item of changed) assert.notEqual(item, source)
  await assertSourceChangesRejected(stage, changed)
})

test('stamp cache rejects incomplete, substituted, failed or retried outcomes', () => {
  const result = resultFixture(stage)
  assertResultChangesRejected(stage, result, outcomeTamperings(result))
  assert.throws(() => verifyNativeStage(stage, resultFixture('font-geometry'), receiptFixture))
})

test('stamp cache keeps exact retirement ACKs and finite fractional cutoffs', () => {
  assertRetirementAckContract(stage)
})
