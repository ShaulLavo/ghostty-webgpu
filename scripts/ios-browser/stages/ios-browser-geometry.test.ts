import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'vitest'
import type { FrameworkHost } from '@waffle-os/runtime/testing/page-runner/framework'
import { parseNativeArguments } from '../ios-browser-options.ts'
import { nativeSourceHashes, verifyNativeSource } from '../ios-browser-source.ts'
import { nativeStage } from '../ios-browser-stages.ts'
import { verifyNativeStage } from '../ios-browser-verify.ts'
import { resultFixture, receiptFixture } from '../../fixtures/ios-browser/result-fixture.ts'
import {
  assertResultChangesRejected,
  outcomeTamperings,
  assertRetirementAckContract,
} from '../../fixtures/ios-browser/stage-contract.ts'

const stage = 'font-geometry'
const selected = nativeStage(stage)
const databaseOperation: 'allocateDatabase' extends keyof FrameworkHost ? true : false = false

function digest(source: string | Uint8Array): string {
  return createHash('sha256').update(source).digest('hex')
}

test('font geometry selects every unchanged original with its exact source location and clock', async () => {
  const request = parseNativeArguments([
    '--stage',
    stage,
    '--udid',
    '00000000-0000-0000-0000-000000000000',
    '--result',
    '/not-executed/font-geometry.json',
  ])
  assert.equal(request.kind, 'run')
  if (request.kind !== 'run') throw new Error('Expected the explicit run request')
  assert.equal(request.options.stage, stage)
  await verifyNativeSource(stage)
  const source = await readFile(selected.file, 'utf8')
  assert.equal(selected.expected.length, 3)
  const registrations = source
    .split('\n')
    .flatMap((line, index) =>
      line.startsWith('it(') ? [`src/dom/tests/font-geometry.browser.test.ts:${index + 1}:0`] : [],
    )
  assert.deepEqual(
    selected.expected.map((row) => row.sourceKey),
    registrations,
  )
  assert(selected.expected.every((row) => row.timeoutMs === 15000 && row.retries === 0))
  assert.equal(source.match(/^beforeAll\(/gm)?.length, 1)
  assert.equal(source.match(/^afterAll\(/gm)?.length, 1)
  assert.equal(source.match(/onTestFinished\(\(\) =>/g)?.length, 4)
  assert.equal(source.match(/expect\.poll\(/g)?.length, 2)
  assert.equal(databaseOperation, false)
  const helper = await readFile(new URL('../../../src/tests/fonts.ts', import.meta.url))
  assert.equal(digest(helper), 'bcd5349102191d841907c49920bb810b3f00d7b8dc604717be2968291ecb1f1c')
  const mutations = [
    source.replace('[1, 1.25, 2]', '[1, 2]'),
    source.replace('[0.5, 0.6, 1, 1.2]', '[1, 1.2]'),
    source.replace('[1.2, 1]', '[1]'),
    source.replace('getPixelRatio: () => 2', 'getPixelRatio: () => 1'),
    source.replace('getImageData(0, fitted.deviceCellHeight - 1', 'getImageData(0, 0'),
    source.replace('await face.load()', 'face'),
    source.replace('document.fonts.delete(face)', 'undefined'),
    source.replace('onTestFinished(() => terminal.dispose())', 'onTestFinished(() => {})'),
    source.replace("from 'ghostty-web'", "from '../replacement.js'"),
    source.replace("it('fits", "it.skip('fits"),
    source.replace('expect.poll(() => terminal.hasPendingFrame)', 'expect.poll(() => false)'),
    source + "\nit('extra case', () => {})\n",
  ]
  for (const changed of mutations) {
    assert.notEqual(changed, source)
    assert.notEqual(digest(changed), nativeSourceHashes[stage])
  }
})

test('font geometry requires all three original passes and rejects altered identities and partial results', () => {
  const result = resultFixture(stage)
  assertResultChangesRejected(stage, result, outcomeTamperings(result))
  assert.throws(() => verifyNativeStage(stage, resultFixture('font-fixture'), receiptFixture))
})

test('font geometry preserves safe equal ACKs, zero pending, and finite fractional cutoffs', () => {
  assertRetirementAckContract(stage)
})
