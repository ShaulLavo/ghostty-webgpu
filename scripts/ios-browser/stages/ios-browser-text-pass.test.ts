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

const stage = 'text-pass'
const selected = nativeStage(stage)

test('Text pass selects the complete original and both binding-budget rows', async () => {
  parseStageRun(stage)
  assert.equal(
    selected.file,
    fileURLToPath(new URL('../../../src/render/tests/text-pass.browser.test.ts', import.meta.url)),
  )
  await verifyNativeSource(stage)
  assert.deepEqual(
    selected.expected.map((row) => row.fullName),
    [
      'binds the small grid on default device limits',
      'binds the largest grid in the packed binding budg… on default device limits',
      'renders transparent defaults, opaque explicit colors, glyphs, and an outline cursor',
      'renders identical native glyph pixels across bounded storage batches',
      'renders explicit cursor text over a WebGPU block cursor',
      'renders decorations, inverse, selection, invisibility, and minimum contrast in shader',
      'selects the native color-atlas kind alongside grayscale glyphs',
      'renders identical atlas coordinates from two layers in one two-draw frame',
      'remaps physical storage rows with exact pixels after ring wrap and regional moves',
    ],
  )
  assert.deepEqual(
    selected.expected.map((row) => row.sourceKey),
    ['106:0', '106:1', '307:0', '334:0', '349:0', '380:0', '424:0', '457:0', '501:0'].map(
      (key) => `src/render/tests/text-pass.browser.test.ts:${key}`,
    ),
  )
  assert(selected.expected.every((row) => row.timeoutMs === 15000 && row.retries === 0))
  assert.notEqual(selected.file, nativeStage('displayed-frame-boundaries').file)
})

test('Text pass complete-byte identity rejects any original change', async () => {
  await assertCompleteByteIdentity(stage)
})

test('Text pass result validation rejects missing rows, duplicate IDs and changed outcomes', () => {
  const result = resultFixture(stage)
  assertCasesRejected(
    stage,
    result,
    caseOmissions(result.cases).concat(caseTamperings(result.cases)),
  )
  assert.throws(() => verifyNativeStage(stage, resultFixture('canvas-image'), receiptFixture))
})

test('Text pass appears in launcher and verifier help', async () => {
  await assertListedInHelp(stage)
})
