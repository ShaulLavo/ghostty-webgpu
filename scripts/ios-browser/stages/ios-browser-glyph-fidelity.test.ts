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

const stage = 'glyph-fidelity'
const selected = nativeStage(stage)

test('glyph fidelity selects the complete source original and all four cases', async () => {
  parseStageRun(stage)
  assert.equal(
    selected.file,
    fileURLToPath(
      new URL('../../../src/render/tests/glyph-fidelity.browser.test.ts', import.meta.url),
    ),
  )
  await verifyNativeSource(stage)
  assert.deepEqual(
    selected.expected.map((row) => row.fullName),
    [
      'keeps alphabetic glyphs and digits on a stable baseline while preserving punctuation and descenders',
      'covers combining text, CJK, and emoji without changing their requested cell span',
      'keeps native wide continuation ownership and transparent cell semantics',
      'fits fractional DPR inputs to one drift-free character and cell grid',
    ],
  )
  assert.deepEqual(
    selected.expected.map((row) => row.sourceKey),
    [82, 97, 110, 135].map((line) => `src/render/tests/glyph-fidelity.browser.test.ts:${line}:0`),
  )
  assert(selected.expected.every((row) => row.timeoutMs === 15000 && row.retries === 0))
  assert.notEqual(selected.file, nativeStage('canvas-rasterizer').file)
})

test('glyph fidelity source identity preserves pixel coverage, native ownership and fractional grid', async () => {
  const source = await readFile(selected.file, 'utf8')
  const replacements: readonly (readonly [string, string])[] = [
    [
      'CanvasGlyphRasterizer({ font: fittedFont(20, 40, 30) })',
      'CanvasGlyphRasterizer({ font: fittedFont(20, 40, 29) })',
    ],
    ['.toBeLessThanOrEqual(1)', '.toBeLessThanOrEqual(2)'],
    ["input('e\\u0301')", "input('e')"],
    ["input('\u754c', 2)", "input('\u754c', 1)"],
    ["input('\ud83e\uddea', 2)", "input('\ud83e\uddea', 1)"],
    ['createNativeTestState(3, 1)', 'createNativeTestState(4, 1)'],
    ['GLYPH_INSTANCE_FLOATS + GlyphOffset.Meta', 'GlyphOffset.Meta'],
    ['builder.cellData[CellOffset.Background + 3]', 'builder.cellData[CellOffset.Background + 2]'],
    ['builder.dispose()', 'void builder'],
    ['[1, 1.25, 1.5, 2, 2.2]', '[1, 2]'],
    ['.toBeCloseTo(font.deviceCellWidth * 200, 10)', '.toBeCloseTo(font.deviceCellWidth * 200, 1)'],
  ]
  await assertSourceChangesRejected(stage, replaceEach(source, replacements))
})

test('glyph fidelity saved-result validation rejects missing cases, duplicates and changed options', () => {
  const result = resultFixture(stage)
  assertCasesRejected(
    stage,
    result,
    caseOmissions(result.cases).concat(caseTamperings(result.cases)),
  )
  assert.throws(() => verifyNativeStage(stage, resultFixture('canvas-rasterizer'), receiptFixture))
})

test('glyph fidelity appears in launcher and saved-result verifier help', async () => {
  await assertListedInHelp(stage)
})
