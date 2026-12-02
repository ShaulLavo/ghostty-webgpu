import { execFileSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'
import { isNativeStage } from '../ios-browser/ios-browser-options.ts'
import { nativeSourceHashes } from '../ios-browser/ios-browser-source.ts'
import { nativeStage } from '../ios-browser/ios-browser-stages.ts'
import { screenshotHelperFile, screenshotViolations } from './screenshot-paths.ts'

const root = fileURLToPath(new URL('../..', import.meta.url))
const pinned = new Set(
  Object.keys(nativeSourceHashes)
    .filter(isNativeStage)
    .map((stage) => relative(root, nativeStage(stage).file)),
)

test('every saving browser-test screenshot goes through saveScreenshot', async () => {
  const files = execFileSync('git', ['ls-files', 'src', 'bench', 'packages/shaders/src'], {
    cwd: root,
    encoding: 'utf8',
  })
    .split('\n')
    .filter((file) => file.endsWith('.ts') && file !== screenshotHelperFile)
  expect(files.length).toBeGreaterThan(0)
  const violations: string[] = []
  for (const file of files) {
    const source = await readFile(resolve(root, file), 'utf8')
    if (!source.includes('.screenshot(')) continue
    violations.push(...screenshotViolations(file, source, pinned.has(file)))
  }
  expect(violations).toEqual([])
})

const rejected = {
  'a literal path beside the test': "await page.screenshot({ path: 'beside-test.png' })",
  'a path held in a variable': "const path = 'beside-test.png'\nawait page.screenshot({ path })",
  'a renamed path variable': "const out = 'x.png'\nawait page.screenshot({ path: out })",
  'spread options': 'await page.screenshot({ ...options })',
  'the default __screenshots__ destination': 'await page.screenshot()',
  'an options object held in a variable': 'await page.screenshot(options)',
  'a locator screenshot': "await page.getByRole('img').screenshot({ path: '.artifacts/x.png' })",
}

for (const [name, source] of Object.entries(rejected))
  test(`rejects ${name}`, () => {
    expect(screenshotViolations('case.browser.test.ts', source, false)).toHaveLength(1)
  })

test('pinned originals keep only literal .artifacts paths', () => {
  const keeps = [
    "await page.screenshot({ element, path: '../../.artifacts/x.png', scale: 'css' })",
    'await page.screenshot({ element, path: `.artifacts/case-${index}.png` })',
  ]
  for (const source of keeps) expect(screenshotViolations('pinned.ts', source, true)).toEqual([])
  const drops = [
    "const path = '.artifacts/x.png'\nawait page.screenshot({ path })",
    "await page.screenshot({ path: 'beside-test.png' })",
    "await page.screenshot({ path: '.artifacts/../tracked.png' })",
  ]
  for (const source of drops)
    expect(screenshotViolations('pinned.ts', source, true)).toHaveLength(1)
})

test('accepts the helper and unsaved captures', () => {
  const source = [
    "await saveScreenshot('x.png', { element })",
    'await page.screenshot({ element, save: false })',
    "await page.screenshot({ element, save: false, base64: true, scale: 'css' })",
  ].join('\n')
  expect(screenshotViolations('case.browser.test.ts', source, false)).toEqual([])
})
