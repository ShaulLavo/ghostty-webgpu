import assert from 'node:assert/strict'
import { readFile, mkdir, rmdir, readdir, access } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveScreenshotPath } from '@vitest/browser'
import { isFileLoadingAllowed } from 'vite'
import { test } from 'vitest'
import { nativeSourceHashes, verifyNativeSource } from '../ios-browser-source.ts'
import { nativeStage } from '../ios-browser-stages.ts'
import { resultFixture } from '../../fixtures/ios-browser/result-fixture.ts'
import { rasterCaptures } from '../../fixtures/ios-browser/raster-captures.ts'
import {
  withOfficialScreenshot,
  type CaptureOptions,
  type OfficialScreenshotContext,
} from '../../fixtures/ios-browser/official-screenshot.ts'
import {
  parseStageRun,
  replaceEach,
  assertSourceChangesRejected,
  assertListedInHelp,
  assertCasesRejected,
  assertResultChangesRejected,
  caseOmissions,
  caseTamperings,
  outcomeTamperings,
} from '../../fixtures/ios-browser/stage-contract.ts'

const stage = 'canvas-scroll'
const selected = nativeStage(stage)
const root = fileURLToPath(new URL('../../../', import.meta.url))
function originalCaptures(source: string): CaptureOptions[] {
  const sites = Array.from(source.matchAll(/await page\.screenshot\((\{[\s\S]*?\n\s*\})\)/g))
  assert.deepEqual(
    sites.map((site) => source.slice(0, site.index).split('\n').length),
    [244, 517, 540],
  )
  const canvas = { selector: '#original-candidate-canvas', locator: 'canvas' }
  const evaluate = (site: (typeof sites)[number] | undefined, unicode: boolean) => {
    assert(site)
    const options: unknown = new Function(
      'f',
      'unicode',
      'candidateGlyphs',
      'fullGlyphs',
      `return (${site[1]})`,
    )({ canvas }, unicode, 7, 42)
    assert(options && typeof options === 'object' && 'path' in options)
    assert(typeof options.path === 'string')
    assert.deepEqual(Object.keys(options), ['element', 'path'])
    assert('element' in options && options.element === canvas)
    return { element: canvas, path: options.path }
  }
  return [evaluate(sites[0], false), evaluate(sites[0], true)].concat([
    evaluate(sites[1], false),
    evaluate(sites[2], false),
  ])
}

async function checkOfficialCapture(
  { project, commandContext, screenshot, lookupReached }: OfficialScreenshotContext,
  file: string,
  options: CaptureOptions,
  directory: string,
): Promise<void> {
  const path = resolveScreenshotPath(file, 'original-capture', project.config, options.path)
  assert.equal(dirname(path), directory)
  assert(isFileLoadingAllowed(project.vite.config, path))
  assert(isFileLoadingAllowed(project.vitest.vite.config, path))
  assert.equal(project.config.api.allowWrite, true)
  assert.equal(project.vitest.config.api.allowWrite, true)
  assert(!('save' in options))
  const keys = Object.keys(options)
  const scale = options.scale
  const element = options.element
  const customPath = options.path
  await assert.rejects(
    async () => {
      await screenshot(commandContext(file), 'original-capture', options)
    },
    (reason) => reason === lookupReached,
  )
  assert.equal(options.save, true)
  assert.equal(options.element, element)
  assert.equal(options.path, customPath)
  assert.equal(options.scale, scale)
  assert.deepEqual(Object.keys(options), keys.concat('save'))
}

test('canvas scroll selects all 15 unchanged rows with the original source identities and clocks', async () => {
  parseStageRun(stage)
  assert.equal(selected.file, join(root, 'src/render/canvas/scroll.browser.test.ts'))
  await verifyNativeSource(stage)
  assert.equal(
    nativeSourceHashes[stage],
    'b7deba1457dc993f73c0ba527ab890a1608f3e19652c475dba6201342cf64f33',
  )
  const sites = [
    '214:0',
    '214:1',
    '251:0',
    '274:0',
    '297:0',
    '323:0',
    '366:0',
    '366:1',
    '404:0',
    '425:0',
    '425:1',
    '477:0',
    '496:0',
    '546:0',
    '592:0',
  ]
  assert.deepEqual(
    selected.expected.map((row) => row.sourceKey),
    sites.map((site) => `src/render/canvas/scroll.browser.test.ts:${site}`),
  )
  assert(
    selected.expected.every(
      (row) => row.file === selected.file && row.timeoutMs === 15000 && row.retries === 0,
    ),
  )
  const source = await readFile(selected.file, 'utf8')
  assert.equal(source.split('\n').length - 1, 611)
  assert.equal(source.match(/\bit(?:\.each)?\(/g)?.length, 12)
  assert(!source.includes('page.viewport'))
  const runner = await readFile(new URL('../ios-browser-run.ts', import.meta.url), 'utf8')
  assert(runner.includes('testTimeout: 15000,\n      hookTimeout: 30000,\n      retry: 0,'))
})

test('canvas scroll identity rejects table, capture, clock, oracle and cleanup changes', async () => {
  const source = await readFile(selected.file, 'utf8')
  const replacements: readonly (readonly [string, string])[] = [
    ['[false, true]', '[false]'],
    ["['copy', 'paint']", "['copy']"],
    ["['fill-text', 'pixels']", "['fill-text']"],
    ['await page.screenshot({', 'void page.screenshot({'],
    ['element: f.canvas,', 'element: f.control,'],
    ['element: f.canvas,', 'element: f.canvas, save: false,'],
    ['element: f.canvas,', "element: f.canvas, scale: 'css',"],
    ['canvas-scroll-${unicode', 'other-scroll-${unicode'],
    ['canvas-pixels-styled-zwj-parity0.png', 'other-styled.png'],
    ['canvas-pixels-native-parity0.png', 'other-native.png'],
    ['if (index === 5)', 'if (index === 500)'],
    ['expect(different, label).toBe(0)', 'expect(different, label).toBeLessThan(10)'],
    ['new FrameClock()', 'new DifferentClock()'],
    ['.splice(0).toReversed()', '.splice(0)'],
    ['beforeAll(async () => {', 'beforeAll(async () => { /* changed hook */'],
    ["it('handles multi-row", "it.skip('handles multi-row"],
  ]
  await assertSourceChangesRejected(
    stage,
    replaceEach(source, replacements).concat([source + '\n']),
  )
})

test('six original Canvas scroll, legacy text and hotkey captures reach official permission checks', async () => {
  const source = await readFile(selected.file, 'utf8')
  const captures = originalCaptures(source)
  assert.deepEqual(
    captures.map((options) => options.path),
    [
      '../../../.artifacts/canvas-scroll-ascii-copied5-painted1-glyphs7-full42-parity0.png',
      '../../../.artifacts/canvas-scroll-unicode-copied5-painted1-glyphs7-full42-parity0.png',
      '../../../.artifacts/canvas-pixels-styled-zwj-parity0.png',
      '../../../.artifacts/canvas-pixels-native-parity0.png',
    ],
  )
  const originals = [{ file: selected.file, captures }]
  for (const stage of ['legacy-text', 'hotkeys-focus'] as const) {
    const { file } = nativeStage(stage)
    const source = await readFile(file, 'utf8')
    const sites = Array.from(source.matchAll(/await page\.screenshot\((\{[\s\S]*?\})\)/g))
    assert.equal(sites.length, 1)
    const expression = sites[0]?.[1]
    assert(expression)
    const element = { selector: '#original-element', locator: 'original' }
    const observed: unknown = new Function(
      'host',
      'f',
      'entry',
      `return (${expression.replace('element!', 'element')})`,
    )(element, { terminal: { element } }, 'main')
    const options: CaptureOptions =
      stage === 'legacy-text'
        ? { element, path: '../.artifacts/bench-legacy-graphemes.png' }
        : { element, path: '../../../../.artifacts/terminal205-main.png', scale: 'css' }
    assert.deepEqual(observed, options)
    originals.push({ file, captures: [options] })
  }
  const directory = join(root, '.artifacts')
  let created: string | undefined
  try {
    created = await mkdir(directory, { recursive: true })
    const before = await readdir(directory)
    await withOfficialScreenshot(async (official) => {
      for (const original of originals)
        for (const options of original.captures)
          await checkOfficialCapture(official, original.file, options, directory)
    })
    assert.deepEqual(await readdir(directory), before)
  } finally {
    if (created) await rmdir(directory)
  }
})

test('canvas scroll rejects any missing row, altered identity, failure, retry or incomplete cleanup', () => {
  const result = resultFixture(stage)
  assertCasesRejected(
    stage,
    result,
    caseOmissions(result.cases).concat(caseTamperings(result.cases)),
  )
  assertResultChangesRejected(stage, result, outcomeTamperings(result).concat([{ cleanup: {} }]))
})

test('canvas scroll appears in launcher and saved-result verifier help', async () => {
  await assertListedInHelp(stage)
})

test('all 36 raster CSS-scale saved paths and the device-scale temporary oracle reach the official callback', async () => {
  const directories = [join(root, '.artifacts'), join(root, 'src/render/shared/atlas/.artifacts')]
  const created: string[] = []
  try {
    for (const path of directories) await createCaptureDirectory(path, created)
    const before = await Promise.all(directories.map((path) => readdir(path)))
    const temporary = await withOfficialScreenshot(checkRasterCaptureBatch)
    assert.deepEqual(await Promise.all(directories.map((path) => readdir(path))), before)
    await assert.rejects(access(temporary), { code: 'ENOENT' })
  } finally {
    for (const path of created.toReversed()) await rmdir(path)
  }
})

async function checkRasterCaptureBatch({
  project,
  commandContext,
  screenshot,
  lookupReached,
}: OfficialScreenshotContext): Promise<string> {
  const captures = await rasterCaptures()
  assert.equal(captures.length, 37)
  assert.equal(captures.filter(({ options }) => options.save !== false).length, 36)
  assert.equal(project.config.api.allowWrite, true)
  assert.equal(project.vitest.config.api.allowWrite, true)
  const paths: string[] = []
  for (const { file, options } of captures) {
    const path = resolveScreenshotPath(
      file,
      'original-raster-capture',
      project.config,
      options.path,
    )
    assert(isFileLoadingAllowed(project.vite.config, path))
    assert(isFileLoadingAllowed(project.vitest.vite.config, path))
    if (options.save !== false) paths.push(path)
    const original = { ...options }
    await assert.rejects(
      () => screenshot(commandContext(file), 'original-raster-capture', options),
      (reason) => reason === lookupReached,
    )
    assert.equal(options.element, original.element)
    assert.equal(options.path, original.path)
    assert.equal(options.scale, original.scale)
    assert.equal(options.save, original.save ?? true)
    assert.equal(Reflect.get(options, 'base64'), original.save === false ? true : undefined)
  }
  assertCapturePaths(paths)
  return project.tmpDir
}

function assertCapturePaths(paths: string[]): void {
  assert.equal(new Set(paths).size, 36)
  assert.deepEqual(
    paths.map((path) => relative(root, path)),
    [
      '.artifacts/canvas-zwj-technologist.png',
      '.artifacts/canvas-zwj-family.png',
      '.artifacts/canvas-packed-dpr-1.png',
      '.artifacts/canvas-packed-dpr-2.png',
      '.artifacts/canvas-clipped-canvas2d-fill-text-0.png',
      '.artifacts/canvas-clipped-canvas2d-fill-text--1.png',
      '.artifacts/canvas-clipped-canvas2d-pixels-0.png',
      '.artifacts/canvas-clipped-canvas2d-pixels--1.png',
    ].concat(
      Array.from(
        { length: 18 },
        (_, index) => `src/render/shared/atlas/.artifacts/glyph-constraints-case-${index}.png`,
      ),
      Array.from(
        { length: 10 },
        (_, index) => `src/render/shared/atlas/.artifacts/sprites-case-${index}.png`,
      ),
    ),
  )
}

async function createCaptureDirectory(path: string, created: string[]): Promise<void> {
  const first = await mkdir(path, { recursive: true })
  if (first) created.push(first)
}
