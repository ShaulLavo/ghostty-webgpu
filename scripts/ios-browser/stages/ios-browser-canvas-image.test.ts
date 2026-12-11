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

const stage = 'canvas-image'
const selected = nativeStage(stage)
const gpu = ['webgl2', 'webgpu-direct', 'webgpu-coordinated']
const published = gpu.concat(['canvas2d'])
const booleans = ['false', 'true']

function expectedNames(): string[] {
  return gpu
    .concat(['canvas2d', 'pixels'])
    .map(
      (backend) =>
        `copies an accepted complete image synchronously on ${backend}, including transparent erasure`,
    )
    .concat(
      gpu.map((backend) => `keeps the image for source no-submit publications on ${backend}`),
      ['webgpu-direct', 'webgpu-coordinated'].map(
        (backend) => `does not publish a failed ${backend} submit and captures recovery`,
      ),
      ['never acknowledges DOM as a canvas-image publisher'],
      booleans.map(
        (listen) => `preserves expected public rows and observer order, image subscriber=${listen}`,
      ),
      [
        'notifies a clear-only full WebGL rebuild even when no instances draw',
        'stops image and public delivery immediately when an image listener disposes the terminal',
      ],
      booleans.map(
        (listen) => `preserves deterministic blink publications, image subscriber=${listen}`,
      ),
      ['reports a foreign-realm listener rejection once without an unhandled rejection'],
      published.flatMap((backend) => previousImageNames(backend)),
      published.map(
        (backend) => `records metadata before listener writes through built dist on ${backend}`,
      ),
    )
}

function previousImageNames(backend: string): string[] {
  return booleans.flatMap((damaged) =>
    booleans.map(
      (cached) =>
        `reads the previous published image on ${backend}, damaged ${damaged}, cached ${cached}`,
    ),
  )
}

test('canvas-image selects the complete original and all 38 backend and parameter rows', async () => {
  parseStageRun(stage)
  assert.equal(
    selected.file,
    fileURLToPath(new URL('../../../src/dom/tests/canvas-image.browser.test.ts', import.meta.url)),
  )
  await verifyNativeSource(stage)
  assert.equal(selected.expected.length, 38)
  assert.deepEqual(
    selected.expected.map((row) => row.fullName),
    expectedNames(),
  )
  const groups = [
    [111, 5],
    [155, 3],
    [180, 2],
    [210, 1],
    [218, 2],
    [253, 1],
    [272, 1],
    [286, 2],
    [306, 1],
    [345, 16],
    [398, 4],
  ]
  const keys = groups.flatMap(([line, count]) =>
    Array.from(
      { length: count! },
      (_, index) => `src/dom/tests/canvas-image.browser.test.ts:${line}:${index}`,
    ),
  )
  assert.deepEqual(
    selected.expected.map((row) => row.sourceKey),
    keys,
  )
  assert(selected.expected.every((row) => row.timeoutMs === 15000 && row.retries === 0))
  assert.notEqual(selected.file, nativeStage('selection-worker-ownership').file)
})

test('canvas-image source identity preserves GPU paths, pixel oracles, clocks and cleanup', async () => {
  const source = await readFile(selected.file, 'utf8')
  const replacements: readonly (readonly [string, string])[] = [
    ["'pixels',", ''],
    ["adapterPolicy: 'any'", "adapterPolicy: 'hardware'"],
    ["backend === 'webgpu-coordinated' && !controlled", "backend === 'webgpu-coordinated'"],
    ['new TestClock()', 'undefined'],
    ['clock.flushFrame()', 'Promise.resolve()'],
    ['requestAnimationFrame(() => resolve())', 'setTimeout(resolve, 0)'],
    ['context.drawImage(source, 0, 0)', 'context.clearRect(0, 0, 1, 1)'],
    ['context.getImageData(0, 0, copy.width, copy.height)', 'new ImageData(1, 1)'],
    [
      "vi.spyOn(WebGpuTextPass.prototype, 'submit')",
      "vi.spyOn(WebGpuTextPass.prototype, 'encode')",
    ],
    ["vi.spyOn(device.queue, 'submit')", "vi.spyOn(device.queue, 'writeBuffer')"],
    ['expect(image).not.toHaveBeenCalled()', 'expect(image).toHaveBeenCalled()'],
    ["expect(order).toEqual(['image', 'public'])", "expect(order).toEqual(['public', 'image'])"],
    ['blink()', 'Promise.resolve()'],
    ['Promise.reject("foreign capture")', 'Promise.resolve("foreign capture")'],
    ['setTimeout(resolve, 0)', 'setTimeout(resolve, 1)'],
    ['expect(seen[0]!.snapshot).toBe(first)', 'expect(seen[0]!.snapshot).not.toBe(first)'],
    [
      'expect(f.terminal.submittedFrame!.nativeRevision).toBe(captured)',
      'expect(captured).toBeGreaterThan(0)',
    ],
    ['cleanups.splice(0).toReversed()', 'cleanups.splice(0)'],
    ['afterAll(() => runtime.dispose())', 'afterAll(() => {})'],
  ]
  await assertSourceChangesRejected(stage, replaceEach(source, replacements))
})

test('canvas-image result validation rejects each omitted row, duplicate IDs and changed options', () => {
  const result = resultFixture(stage)
  assertCasesRejected(
    stage,
    result,
    caseOmissions(result.cases).concat(caseTamperings(result.cases)),
  )
  assert.throws(() =>
    verifyNativeStage(stage, resultFixture('selection-worker-ownership'), receiptFixture),
  )
})

test('canvas-image appears in launcher and verifier help', async () => {
  await assertListedInHelp(stage)
})
