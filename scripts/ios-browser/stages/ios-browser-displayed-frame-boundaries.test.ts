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

const stage = 'displayed-frame-boundaries'
const selected = nativeStage(stage)
const failurePrefix = 'review failure boundaries > '
const gpuRows = [
  { backend: 'webgl', coordinated: false },
  { backend: 'webgpu', coordinated: false },
  { backend: 'webgpu', coordinated: true },
]

function expectedNames(): string[] {
  const failures = [
    'preserves previous lazy accepted text when extraction fails after native capture',
  ].concat(
    ['webgl', 'webgpu'].map(
      (backend) => `recovers ${backend} after acknowledgement fails with populated pending text`,
    ),
    gpuRows
      .map((row) => ({ ...row, failure: 'acknowledge' }))
      .concat([{ backend: 'webgpu', coordinated: true, failure: 'acceptFrame' }])
      .map(
        ({ backend, coordinated, failure }) =>
          `stages ${backend} coordinated=${coordinated} acceptance through ${failure} without prior text demand`,
      ),
    gpuRows.map(
      ({ backend, coordinated }) =>
        `keeps ${backend} coordinated=${coordinated} accepted text through an upload failure without prior text demand`,
    ),
    ['captureRetainedFrame', 'readRetainedText'].map(
      (operation) => `reports and recovers ${operation} failure through coordinated WebGPU commits`,
    ),
    [
      'bounds coordinated failure retries until another render action',
      'defers pre-open text listeners until public operations are available',
      'keeps public renderer onTextFrame snapshots owned after the next capture',
      'keeps public renderer text snapshots cloneable without public native tokens',
    ],
  )
  return failures
    .map((name) => failurePrefix + name)
    .concat([
      'review text publication reentrancy and device recovery > keeps accessibility on the newest frame after a reentrant WebGPU layout update',
      'keeps Y submitted while X notifies with both coordinated WebGPU images committed',
    ])
}

test('displayed-frame boundaries select all 18 current cases with their exact parameter order', async () => {
  parseStageRun(stage)
  assert.equal(
    selected.file,
    fileURLToPath(
      new URL('../../../src/dom/tests/displayed-frame-boundaries.browser.test.ts', import.meta.url),
    ),
  )
  await verifyNativeSource(stage)
  assert.equal(selected.expected.length, 18)
  assert.deepEqual(
    selected.expected.map((row) => row.fullName),
    expectedNames(),
  )
  const groups = [
    [135, 1],
    [150, 2],
    [192, 4],
    [237, 3],
    [271, 2],
    [302, 1],
    [320, 1],
    [337, 1],
    [351, 1],
    [365, 1],
    [414, 1],
  ]
  const keys = groups.flatMap(([line, count]) =>
    Array.from(
      { length: count! },
      (_, index) => `src/dom/tests/displayed-frame-boundaries.browser.test.ts:${line}:${index}`,
    ),
  )
  assert.deepEqual(
    selected.expected.map((row) => row.sourceKey),
    keys,
  )
  assert(selected.expected.every((row) => row.timeoutMs === 15000 && row.retries === 0))
  assert.notEqual(selected.file, nativeStage('canvas-image').file)
})

test('displayed-frame source hashing protects native failures, clocks, callbacks and old/new image oracles', async () => {
  const source = await readFile(selected.file, 'utf8')
  const replacements: readonly (readonly [string, string])[] = [
    ['runtime = await GhosttyRuntime.create()', 'runtime = undefined'],
    ['await TerminalSession.create<Event>', 'await Object.create'],
    ['new DeferredClock()', 'undefined'],
    ['const timers = [...this.timers.values()]', 'const timers = []'],
    ['const frames = [...this.frames.values()]', 'const frames = []'],
    ['this.timers.clear()', 'this.frames.clear()'],
    ["Reflect.set(Reflect.get(renderer, 'scheduler'), 'clock', coordinator)", 'clock.flush()'],
    ["mockBridgeFailure('readRetainedText')", "mockBridgeFailure('captureRetainedFrame')"],
    [
      'vi.spyOn(runtime.bridgeFunctions, exportName).mockReturnValue(-1)',
      'vi.spyOn(runtime.bridgeFunctions, exportName).mockReturnValue(0)',
    ],
    ['pending.readTextRows()', 'pending.accept()'],
    ["vi.spyOn(state, 'acknowledge')", "vi.spyOn(state, 'readTextRows')"],
    ["failure: 'acceptFrame'", "failure: 'acknowledge'"],
    ["vi.spyOn(pass, 'uploadFrame')", "vi.spyOn(pass, 'acceptFrame')"],
    ["vi.spyOn(globalThis, 'queueMicrotask')", "vi.spyOn(globalThis, 'setTimeout')"],
    ['microtask.mockRestore()', 'capture.mockRestore()'],
    ['clock.flushTimers()', 'clock.flush()'],
    ['attempt < 6', 'attempt < 1'],
    ['expect(capture).toHaveBeenCalledTimes(2)', 'expect(capture).toHaveBeenCalledTimes(1)'],
    ["terminal.write('from listener')", "terminal.write('different')"],
    ['structuredClone(frame)', 'frame'],
    ['.poll(() =>', '.poll(() => [], { timeout: 20000 })\n      .poll(() =>'],
    [
      'const shared = { clock, coordinator: new FrameCoordinator(clock) }',
      'const shared = undefined',
    ],
    ['subscribeCanvasImage(x.terminal, () => {', 'subscribeCanvasImage(y.terminal, () => {'],
    [".toBe('Y old')", ".toBe('Y new')"],
    ["expect(seen).toEqual([['Y old', '', '', '']])", 'expect(seen).toEqual([])'],
    ['cleanups.splice(0).reverse()', 'cleanups.splice(0)'],
    ['afterAll(() => runtime.dispose())', 'afterAll(() => {})'],
  ]
  await assertSourceChangesRejected(stage, replaceEach(source, replacements))
})

test('displayed-frame validation rejects every omitted row, duplicate identity, failure and changed clock', () => {
  const result = resultFixture(stage)
  assertCasesRejected(
    stage,
    result,
    caseOmissions(result.cases).concat(caseTamperings(result.cases)),
  )
  assert.throws(() => verifyNativeStage(stage, resultFixture('canvas-image'), receiptFixture))
})

test('displayed-frame stage appears in both supported-host help strings', async () => {
  await assertListedInHelp(stage)
})
