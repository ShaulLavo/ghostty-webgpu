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

const stage = 'dom-appearance'
const selected = nativeStage(stage)
const file = 'src/render/dom/appearance-retention.browser.test.ts'

test('DOM appearance selects the whole original with its real font, geometry, callbacks and clocks', async () => {
  parseStageRun(stage)
  await verifyNativeSource(stage)
  const source = await readFile(selected.file, 'utf8')
  const registration = source.split('\n')[16]
  assert.equal(registration, `it('${selected.expected[0]?.fullName}', async () => {`)
  assert.deepEqual(
    selected.expected.map(({ fullName, sourceKey }) => ({ fullName, sourceKey })),
    [
      {
        fullName:
          'retains cursor appearance rows while publishing frames and observing current geometry',
        sourceKey: `${file}:17:0`,
      },
    ],
  )
  assert(selected.expected.every((row) => row.timeoutMs === 15000 && row.retries === 0))
  assert.equal(source.match(/\bexpect\(/g)?.length, 17)
  assert.equal(source.match(/await settle\(\)/g)?.length, 10)
  assert.equal(source.match(/cleanups.push\(/g)?.length, 4)
  assert(source.includes('await new FontFace(family, `url(${JSON.stringify(url)})`).load()'))
  assert(source.includes('for (let index = 0; index < 3; index += 1)'))
  assert(source.includes('requestAnimationFrame(() => resolve())'))
  assert(source.includes('for (const cleanup of cleanups.toReversed()) cleanup()'))
  assert.equal(source.match(/expect\.poll\(/g), null)
  assert.equal(source.match(/vi\.|page\.|userEvent\./g), null)
  const helper = await readFile(new URL('../../../src/tests/fonts.ts', import.meta.url), 'utf8')
  assert(
    helper.includes('@fontsource/jetbrains-mono/files/jetbrains-mono-latin-400-normal.woff2?url'),
  )
  assert(helper.includes('new URL(fontUrl, import.meta.url).href'))
})

test('DOM appearance source gate rejects changed font, assertions, geometry, reentrancy, clocks and cleanup', async () => {
  const source = await readFile(selected.file, 'utf8')
  const replacements: readonly (readonly [string, string])[] = [
    ['new FontFace(family,', 'new FontFace("substituted",'],
    ['document.fonts.add(face)', 'document.fonts.clear()'],
    ['document.fonts.delete(face)', 'document.fonts.clear()'],
    ['await GhosttyRuntime.create()', 'await Promise.resolve(undefined)'],
    ['DomTerminalRenderer.create(options)', 'Promise.resolve(undefined)'],
    ['index < 3', 'index < 1'],
    ['requestAnimationFrame(() => resolve())', 'queueMicrotask(() => resolve())'],
    ['await settle()', 'await Promise.resolve()'],
    ['paintedRows - before).toBe(1)', 'paintedRows - before).toBe(12)'],
    ["{ style: 'bar', visible: false }", "{ style: 'block', visible: false }"],
    ['canvas.offsetLeft + parseFloat(getComputedStyle(canvas).paddingLeft)', '0'],
    [".toBe('rgb(18, 52, 86)')", ".toBe('rgb(0, 0, 0)')"],
    ['.toBe(originalPalette)', '.toBe(undefined)'],
    ['runtime.exports.memory.grow(1)', 'runtime.exports.memory.grow(0)'],
    ['if (reentered) return', 'if (!reentered) return'],
    ['frames).toBe(reentrantFrames + 2)', 'frames).toBe(reentrantFrames + 1)'],
    ['.toBe(retained)', '.toBe(undefined)'],
    ['subscription.dispose()', 'terminal.clear()'],
    ['cleanups.toReversed()', 'cleanups'],
    ['cleanups.length = 0', 'cleanups.length = 1'],
    ['terminal.dispose()', 'terminal.clear()'],
    ['runtime.dispose()', 'runtime.createTerminal()'],
    ['host.remove()', 'host.replaceChildren()'],
    ["it('retains", "it.skip('retains"],
  ]
  await assertSourceChangesRejected(
    stage,
    replaceEach(source, replacements).concat([source + "\nit('extra', () => {})\n"]),
  )
})

test('DOM appearance rejects incomplete, substituted, failed or retried outcomes', () => {
  const result = resultFixture(stage)
  assertResultChangesRejected(stage, result, outcomeTamperings(result))
  assert.throws(() => verifyNativeStage(stage, resultFixture('mounted-scroll'), receiptFixture))
})

test('DOM appearance keeps exact retirement ACKs and finite fractional cutoffs', () => {
  assertRetirementAckContract(stage)
})
