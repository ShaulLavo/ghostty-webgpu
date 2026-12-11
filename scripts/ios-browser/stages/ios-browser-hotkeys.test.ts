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
} from '../../fixtures/ios-browser/stage-contract.ts'

const stage = 'ghostty-keymap'
const selected = nativeStage(stage)

test('keymap selects all 15 original cases, parameter rows, events, hooks and clocks', async () => {
  parseStageRun(stage)
  await verifyNativeSource(stage)
  assert(selected.file.endsWith('/src/extensions/hotkeys/tests/ghostty-keymap.browser.test.ts'))
  assert.deepEqual(
    selected.expected.map((row) => row.fullName),
    [
      'legacy Ghostty Mac keymap > sends five text actions with repeats and consumes releases',
      'kitty Ghostty Mac keymap > sends five text actions with repeats and consumes releases',
      'passes composition and extra modifiers to native encoding',
      'reads the screen-reader flag before each event and preserves browser defaults',
      'allows an empty replacement keymap and keeps appended bindings',
      'clears history and rows above the cursor while preserving the prompt and modes',
      'routes the clear key to a host clear instead of the built-in one',
      'does not call the host clear on the alternate screen',
      'leaves alternate-screen content and selection intact even with an unconditional clear binding',
      'scrolls by pages and to history edges on mac',
      'scrolls by pages and to history edges on linux',
      'scrolls by pages and to history edges on windows',
      'flushes queued output before placing the prompt at the top',
      'preserves an alternate screen entered by queued output before clear',
      'matches the default clear binding after a queued alternate-screen exit',
    ],
  )
  assert.equal(new Set(selected.expected.map((row) => row.sourceKey)).size, 15)
  assert(selected.expected.every((row) => row.timeoutMs === 15000 && row.retries === 0))
  const source = await readFile(selected.file, 'utf8')
  assert(source.includes("describe.each(['legacy', 'kitty'] as const)"))
  assert(source.includes("it.each(['mac', 'linux', 'windows'] as const)"))
  assert(source.includes("vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')"))
  assert(source.includes('terminal.textarea!.dispatchEvent(event)'))
  assert(source.includes('for (const cleanup of cleanups.splice(0).toReversed()) cleanup()'))
  assert(source.includes('vi.restoreAllMocks()'))
  assert(source.includes('afterAll(() => runtime.dispose())'))
  assert.equal(source.match(/\bexpect\(/g)?.length, 39)
  assert.equal(source.match(/page\.|userEvent\.|expect\.poll\(/g), null)
})

test('keymap source identity rejects altered bodies, helpers, modifiers, rows and cleanup', async () => {
  const source = await readFile(selected.file, 'utf8')
  const replacements: readonly (readonly [string, string])[] = [
    ["['legacy', 'kitty']", "['legacy']"],
    ["['mac', 'linux', 'windows']", "['mac']"],
    ['length: 40', 'length: 4'],
    ['length: 60', 'length: 6'],
    ['repeat: true', 'repeat: false'],
    ['isComposing: true', 'isComposing: false'],
    ['dispatchEvent(event)', 'dispatchEvent(new Event(type))'],
    ["mockReturnValue('MacIntel')", "mockReturnValue('Linux')"],
    ['cleanups.splice(0).toReversed()', 'cleanups'],
    ['vi.restoreAllMocks()', 'vi.resetAllMocks()'],
    ['runtime.dispose()', 'runtime.createTerminal()'],
    ['terminal.dispose()', 'terminal.clear()'],
    ['await queued', 'await Promise.resolve()'],
    ["it('passes composition", "it.skip('passes composition"],
    ['.toBe(bottom - rows)', '.toBe(bottom)'],
  ]
  await assertSourceChangesRejected(stage, replaceEach(source, replacements))
})

test('keymap rejects missing parameter rows, wrong identities, failed outcomes and retries', () => {
  const result = resultFixture(stage)
  assertResultChangesRejected(stage, result, outcomeTamperings(result))
  assert.throws(() => verifyNativeStage(stage, resultFixture('dom-appearance'), receiptFixture))
})
