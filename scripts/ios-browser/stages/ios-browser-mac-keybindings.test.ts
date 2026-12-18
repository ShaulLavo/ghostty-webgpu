import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'vitest'
import { nativeUsage, parseNativeArguments } from '../ios-browser-options.ts'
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
  verifierUsageStages,
} from '../../fixtures/ios-browser/stage-contract.ts'

const stage = 'mac-keybindings'
const selected = nativeStage(stage)

test('mac keybindings selects all 13 cases including both worker protocol rows', async () => {
  parseStageRun(stage)
  await verifyNativeSource(stage)
  assert(selected.file.endsWith('/src/dom/tests/mac-keybindings.browser.test.ts'))
  assert.deepEqual(
    selected.expected.map((row) => row.fullName),
    [
      'preserves synchronous key hook ordering and screen-reader browser defaults',
      'main macOS core without a keymap > sends the Ghostty line-editing text in legacy mode',
      'main macOS core without a keymap > sends the Ghostty line-editing text in kitty mode',
      'main macOS core without a keymap > leaves Command+letter to the browser and types nothing',
      'main macOS core without a keymap > still reports Command+letter to a program that asked for modified keys',
      'worker macOS core without a keymap > sends the Ghostty line-editing text in legacy mode',
      'worker macOS core without a keymap > sends the Ghostty line-editing text in kitty mode',
      'worker macOS core without a keymap > leaves Command+letter to the browser and types nothing',
      'worker macOS core without a keymap > still reports Command+letter to a program that asked for modified keys',
      'keeps typing the letter for Super on Linux',
      'keeps linux keys on the VT encoder path',
      'keeps windows keys on the VT encoder path',
      'honors claims, disabled input, composition, extra modifiers, and key hooks',
    ],
  )
  assert.equal(new Set(selected.expected.map((row) => row.sourceKey)).size, 13)
  assert(selected.expected.every((row) => row.timeoutMs === 15000 && row.retries === 0))
  const source = await readFile(selected.file, 'utf8')
  for (const literal of [
    "describe.each(['main', 'worker'] as const)",
    "it.each(['legacy', 'kitty'] as const)",
    "it.each(['linux', 'windows'] as const)",
    "'../../../dist/worker/index.js'",
    "new URL('../../../dist/worker/entry.js', import.meta.url)",
    "fonts: [{ family: 'MacKeybindingTest', source: { url: testFontUrl } }]",
    "vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')",
    "await expect.poll(() => output).toEqual([binding.text, binding.text, '|'])",
    'for (const terminal of terminals.splice(0)) await terminal.dispose()',
    'for (const host of hosts.splice(0)) host.remove()',
    'afterAll(() => runtime.dispose())',
  ])
    assert(source.includes(literal), literal)
  assert.equal(source.match(/page\.|userEvent\.|useFakeTimers|setSystemTime/g), null)
})

test('mac keybindings identity rejects changes to workers, assets, hooks, assertions and cleanup', async () => {
  const source = await readFile(selected.file, 'utf8')
  const replacements: readonly (readonly [string, string])[] = [
    ["['main', 'worker']", "['main']"],
    ["['legacy', 'kitty']", "['legacy']"],
    ["['linux', 'windows']", "['linux']"],
    ['dist/worker/entry.js', 'dist/worker/other.js'],
    ['ghostty-vt.wasm', 'other.wasm'],
    ['bridge.wasm', 'other-bridge.wasm'],
    ['source: { url: testFontUrl }', 'source: { url: "other.woff2" }'],
    ['screenReaderMode: () => true', 'screenReaderMode: () => false'],
    ["mockReturnValue('MacIntel')", "mockReturnValue('Linux')"],
    ['expect.poll(() => output)', 'expect.poll(() => [])'],
    ["toEqual(['\\x01'])", "not.toEqual(['\\x01'])"],
    ['isComposing: true', 'isComposing: false'],
    ['await terminal.dispose()', 'await terminal.reset()'],
    ['vi.restoreAllMocks()', 'vi.resetAllMocks()'],
    ['runtime.dispose()', 'runtime.createTerminal()'],
    ["it('honors claims", "it.skip('honors claims"],
  ]
  await assertSourceChangesRejected(stage, replaceEach(source, replacements))
})

test('mac keybindings rejects missing worker rows, altered identities and malformed results', () => {
  const result = resultFixture(stage)
  const workerRowsMissing = result.cases.filter(
    (row) => !row.expected.fullName.startsWith('worker '),
  )
  assertResultChangesRejected(
    stage,
    result,
    outcomeTamperings(result).concat([{ cases: workerRowsMissing }]),
  )
  assert.throws(() => verifyNativeStage(stage, resultFixture('ghostty-keymap'), receiptFixture))
})

test('launcher and verifier usage list every accepted stage including both keybinding suites', async () => {
  const usage = await verifierUsageStages()
  for (const name of usage) {
    assert(nativeUsage.includes(name))
    assert.equal(
      parseNativeArguments([
        '--stage',
        name,
        '--udid',
        '00000000-0000-0000-0000-000000000000',
        '--result',
        '/not-executed/result.json',
      ]).kind,
      'run',
    )
  }
  assert(usage.includes('ghostty-keymap'))
  assert(usage.includes(stage))
})
