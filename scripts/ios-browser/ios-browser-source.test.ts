import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { existsSync, realpathSync, readdirSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { sourceInventory } from '../fixtures/ios-browser/source-inventory.ts'
import { test, vi } from 'vitest'
import { nativeStage } from './ios-browser-stages.ts'
import {
  nativeHelperHashes,
  nativeSourceHashes,
  nativePinnedImports,
  verifyNativeHelperBytes,
  verifyNativeHelpers,
  verifyNativeSource,
} from './ios-browser-source.ts'
import { frameworkRelease, checkFrameworkArchive } from './ios-browser-dependency.ts'
import { isNativeStage } from './ios-browser-options.ts'

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, readFile: vi.fn(actual.readFile) }
})

const root = fileURLToPath(new URL('../../', import.meta.url))
const require = createRequire(import.meta.url)

test('every native source key points at its original test registration', async () => {
  for (const stage of Object.keys(nativeSourceHashes)) {
    assert(isNativeStage(stage))
    await verifyNativeSource(stage)
    if (stage === 'synthetic') continue
    const selected = nativeStage(stage)
    const lines = (await readFile(selected.file, 'utf8')).split('\n')
    for (const row of selected.expected) {
      const [file, line] = row.sourceKey.split(':')
      assert.equal(file, relative(root, selected.file))
      assert.match(lines[Number(line) - 1] ?? '', /\b(?:it|test)(?:\.|\()/, row.sourceKey)
    }
  }
})

test('the launcher wrapper rejects changed bytes read from the selected source file', async () => {
  const selected = nativeStage('synthetic')
  const original = await readFile(selected.file)
  const reads = vi.mocked(readFile)
  reads.mockImplementationOnce(async () => Buffer.concat([original, Buffer.from('\n')]))
  try {
    await assert.rejects(verifyNativeSource('synthetic'), /Native manifest source changed/)
    assert.deepEqual(reads.mock.lastCall, [selected.file])
  } finally {
    reads.mockReset()
  }
  await verifyNativeSource('synthetic')
})

test('every test-owned file a stage original reaches is pinned, and every pin is reached', async () => {
  const entries = Object.keys(nativeSourceHashes).map((stage) => {
    assert(isNativeStage(stage))
    return nativeStage(stage).file
  })
  const reached = await nativePinnedImports(entries)
  assert.deepEqual(reached, Object.keys(nativeHelperHashes).sort())
})

test('a changed cancellation assertion inside the shared helper rejects both write-queue stages', async () => {
  const helper = 'src/tests/write-queue-cancellation.ts'
  const original = await readFile(join(root, helper), 'utf8')
  const changed = original.replace(
    "expect(text).not.toContain('cancelled')",
    "expect(text).toContain('cancelled')",
  )
  assert.notEqual(changed, original)
  assert.throws(() => verifyNativeHelperBytes(helper, changed), /Native manifest helper changed/)
  await withReplacedFiles(new Map([[join(root, helper), changed]]), async () => {
    for (const stage of ['write-queue', 'worker-write-queue'] as const)
      await assert.rejects(verifyNativeSource(stage), /Native manifest helper changed/)
  })
  await verifyNativeSource('write-queue')
  await verifyNativeSource('worker-write-queue')
})

interface ProbeCase {
  readonly name: string
  /** Repository-relative files to create; `P` is replaced by a per-case directory name. */
  readonly files: Readonly<Record<string, string>>
  readonly helper: string
}

const helperSource = 'export const probe = 1\n'
const unpinnedHelperCases: readonly ProbeCase[] = [
  {
    name: 'a relative src tests/ helper',
    files: { 'src/P/entry.ts': "import { probe } from '../tests/P/helper.js'\nexport { probe }\n" },
    helper: 'src/tests/P/helper.ts',
  },
  {
    name: 'a Vite root-relative dynamic import',
    files: { 'src/P/entry.ts': "export const load = () => import('/src/tests/P/helper.ts')\n" },
    helper: 'src/tests/P/helper.ts',
  },
  {
    name: 'a scripts/fixtures helper',
    files: { 'src/P/entry.ts': "import '../../scripts/fixtures/P/helper.ts'\n" },
    helper: 'scripts/fixtures/P/helper.ts',
  },
  {
    name: 'a workspace package tests/ helper',
    files: { 'src/P/entry.ts': "import '../../packages/shaders/src/tests/P/helper.ts'\n" },
    helper: 'packages/shaders/src/tests/P/helper.ts',
  },
  {
    name: 'a tests/ helper reached only through production src',
    files: {
      'src/P/entry.ts': "export { probe } from './bridge.js'\n",
      'src/P/bridge.ts': "export { probe } from '../tests/P/helper.js'\n",
    },
    helper: 'src/tests/P/helper.ts',
  },
  {
    name: 'a built dist tests/ helper',
    files: { 'src/P/entry.ts': "import '../../dist/tests/P/helper.js'\n" },
    helper: 'dist/tests/P/helper.js',
  },
  {
    name: 'an extensionless directory index re-exporting a helper',
    files: {
      'src/P/entry.ts': "export { probe } from './lib'\n",
      'src/P/lib/index.ts': "export { probe } from '../../tests/P/helper'\n",
    },
    helper: 'src/tests/P/helper.ts',
  },
  {
    name: 'a #imports alias',
    files: {
      'src/P/package.json': '{ "type": "module", "imports": { "#helper": "./tests/helper.ts" } }\n',
      'src/P/entry.ts': "export { probe } from '#helper'\n",
    },
    helper: 'src/P/tests/helper.ts',
  },
  {
    name: 'a wildcard export subpath of a linked package',
    files: {
      'src/P/lib/package.json':
        '{ "name": "pin-probe", "type": "module", "exports": { "./helpers/*": "./tests/*.ts" } }\n',
      'src/P/entry.ts': "export { probe } from 'pin-probe/helpers/helper'\n",
    },
    helper: 'src/P/lib/tests/helper.ts',
  },
  {
    name: 'an import.meta.glob match',
    files: { 'src/P/entry.ts': "export const helpers = import.meta.glob('../tests/P/*.ts')\n" },
    helper: 'src/tests/P/helper.ts',
  },
]

// Writes real files so Vite resolves them; the topmost directory each file needed is removed afterwards.
async function withProbe(row: ProbeCase, index: number, run: (entry: string) => Promise<void>) {
  const probe = (text: string) => text.replaceAll('/P/', `/pin-probe-${process.pid}-${index}/`)
  const name = (path: string) => join(root, probe(path))
  const files = Object.entries(row.files).concat([[row.helper, helperSource]])
  if (row.files['src/P/lib/package.json']) files.push(['src/P/node_modules/pin-probe', ''])
  const created = new Set<string>()
  try {
    for (const [path, source] of files) {
      const file = name(path)
      const missing = missingRoot(file)
      if (missing) created.add(missing)
      await mkdir(dirname(file), { recursive: true })
      if (path.endsWith('/node_modules/pin-probe')) await symlink('../lib', file)
      else await writeFile(file, probe(source))
    }
    await run(name('src/P/entry.ts'))
  } finally {
    for (const path of created) await rm(path, { force: true, recursive: true })
  }
}

/** The highest ancestor directory of `file` that does not exist yet. */
function missingRoot(file: string): string | undefined {
  let missing: string | undefined
  for (let dir = dirname(file); !existsSync(dir); dir = dirname(dir)) missing = dir
  return missing
}

test.each(unpinnedHelperCases.map((row, index) => ({ ...row, index })))(
  '$name fails the helper check as not pinned',
  async ({ index, ...row }) => {
    await withProbe(row, index, async (entry) => {
      const helper = row.helper.replace('/P/', `/pin-probe-${process.pid}-${index}/`)
      await assert.rejects(verifyNativeHelpers(entry), {
        message: `Native manifest helper is not pinned: ${helper}`,
      })
    })
  },
)

test('an unresolved import fails the helper check', async () => {
  const row = {
    name: 'unresolved',
    files: { 'src/P/entry.ts': "import './missing.js'\n" },
    helper: 'src/tests/P/helper.ts',
  }
  await withProbe(row, unpinnedHelperCases.length, async (entry) => {
    await assert.rejects(
      verifyNativeHelpers(entry),
      /Cannot resolve native manifest imports from src\/pin-probe-/,
    )
  })
})

test('the published test-tool dependency stays dev-only, locked, and singly resolved', async () => {
  const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  assert.equal(manifest.devDependencies.waffle, frameworkRelease.url)
  assert.equal(manifest.dependencies.waffle, undefined)
  assert.equal(manifest.devDependencies.undici, '6.29.1')
  assert.equal(manifest.devDependencies['@vitest/browser'], '5.0.2')
  const lock = await readFile(join(root, 'bun.lock'), 'utf8')
  assert(
    lock.includes(
      `"waffle": ["waffle@${frameworkRelease.url}", { "hasInstallScript": true }, "${frameworkRelease.integrity}"]`,
    ),
  )
  const browser = realpathSync(require.resolve('@vitest/browser/package.json'))
  for (const provider of ['@vitest/browser-webdriverio', '@vitest/browser-playwright']) {
    const consumer = createRequire(require.resolve(provider))
    assert.equal(realpathSync(consumer.resolve('@vitest/browser/package.json')), browser)
  }
  const installed = JSON.parse(
    await readFile(
      new URL('../../../package.json', import.meta.resolve('waffle/testing/page-runner/framework')),
      'utf8',
    ),
  )
  assert.equal(installed.name, 'waffle')
  assert.equal(installed.version, frameworkRelease.version)
  assert.equal(installed.waffleHostInterface, frameworkRelease.hostInterface)
  assert.equal(
    installed.exports['./testing/page-runner/framework'].node,
    './dist/tests/page-runner/framework.js',
  )
  assert.equal(
    installed.exports['./testing/page-runner/framework-page'].browser,
    './tests/page-runner/framework-page.ts',
  )
  const productFiles = readdirSync(join(root, 'src'), {
    recursive: true,
    withFileTypes: true,
  }).filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
  for (const entry of productFiles) {
    const source = await readFile(join(entry.parentPath, entry.name), 'utf8')
    assert(!source.includes('waffle/testing/page-runner'), `${entry.name} imports the test host`)
  }
  await assert.rejects(checkFrameworkArchive(fileURLToPath(import.meta.url)), /published Waffle/)
})

test('each native stage binds an independent complete manifest to unchanged source', async () => {
  for (const stage of [
    'synthetic',
    'viewport',
    'bulk-snapshot',
    'font-resources',
    'measurement',
    'write-queue',
    'presentation',
    'scrollbar-async',
    'history',
    'readline-layout',
    'module-mock',
    'font-fixture',
    'font-geometry',
    'canvas-rasterizer',
    'stamp-cache',
    'pixel-damage',
    'canvas-scroll',
    'legacy-text',
    'pointer-selection',
    'hotkeys-focus',
    'canvas-theme-cache',
    'canvas-zwj',
    'pixels',
    'glyph-constraints',
    'sprites',
    'displayed-pixels-fixture',
    'mounted-scroll',
    'dom-appearance',
    'managed-fallback',
  ] as const) {
    await verifyNativeSource(stage)
    const selected = nativeStage(stage)
    const source = await readFile(selected.file, 'utf8')
    const inventory = sourceInventory(selected.file, source)
    const names = inventory.map((row) => row.fullName)
    assert.deepEqual(
      names,
      selected.expected.map((row) => row.fullName),
    )
    assert.deepEqual(
      selected.expected.map((row) => row.timeoutMs),
      inventory.map((row) => row.timeoutMs),
    )
    assert(selected.expected.every((row) => row.retries === 0))
  }
  assert.equal(nativeStage('viewport').expected.length, 5)
  assert.equal(nativeStage('bulk-snapshot').expected.length, 1)
  assert.equal(nativeStage('font-resources').expected.length, 5)
  assert.equal(nativeStage('measurement').expected.length, 4)
})

test('hotkey focus inventory rejects omitted, malformed or changed outer and nested parameters', async () => {
  const selected = nativeStage('hotkeys-focus')
  const source = await readFile(selected.file, 'utf8')
  const expected = selected.expected.map((row) => row.fullName)
  const replacements = [
    ["['main']", "['worker']"],
    ["['main']", "['main', 'main']"],
    ["['main']", '[]'],
    ["['invalid', 'resolved', 'rejected']", "['invalid', 'resolved']"],
    ["['invalid', 'resolved', 'rejected']", "['invalid', 'resolved', null]"],
    ['public hotkeys connection', 'other connection'],
    ['reports a %s decision', 'reports a %i decision'],
    ["it('attaches after open", "it.skip('attaches after open"],
    ['    },\n  )', '    },\n    { timeout: 1 },\n  )'],
  ] as const
  for (const [before, after] of replacements) {
    const changed = source.replace(before, after)
    assert.notEqual(changed, source)
    assert.throws(() => assert.deepEqual(sourceNames(selected.file, changed), expected))
  }
})

test('font parameter inventory rejects changed tables, titles, and per-case options', async () => {
  const selected = nativeStage('font-resources')
  const source = await readFile(selected.file, 'utf8')
  const expectedNames = selected.expected.map((row) => row.fullName)
  const mutations = [
    source.replace("['dispose', 'family-change']", "['dispose', 1]"),
    source.replace('after %s', 'after %i'),
    source.replace("['dispose', 'family-change']", "['dispose', 'family-change', 'extra']"),
    source.replace('after %s', 'instead of %s'),
    source.replace('  },\n)', '  },\n  { timeout: 1 },\n)'),
  ]
  for (const changed of mutations) {
    assert.notEqual(changed, source)
    assert.throws(() => assert.deepEqual(sourceNames(selected.file, changed), expectedNames))
  }
})

test('measurement parameter parity rejects changed rows, titles, and case options', async () => {
  const selected = nativeStage('measurement')
  const source = await readFile(selected.file, 'utf8')
  const expected = selected.expected.map((row) => row.fullName)
  const mutations = [
    source.replace("['title', 'data']", "['title', 1]"),
    source.replace("['title', 'data']", "['title']"),
    source.replace('public %s observers', 'public %i observers'),
    source.replace('public %s observers', 'other %s observers'),
    source.replace('    },\n  )', '    },\n    { timeout: 1 },\n  )'),
  ]
  for (const changed of mutations) {
    assert.notEqual(changed, source)
    assert.throws(() => assert.deepEqual(sourceNames(selected.file, changed), expected))
  }
})

test('presentation parity rejects omitted, duplicate, substituted parameters and changed options', async () => {
  const selected = nativeStage('presentation')
  const source = await readFile(selected.file, 'utf8')
  const expected = selected.expected.map((row) => row.fullName)
  const mutations = [
    source.replace("[undefined, 'canvas2d-fill-text']", "['canvas2d-fill-text']"),
    source.replace("[undefined, 'canvas2d-fill-text']", '[undefined, undefined]'),
    source.replace("[undefined, 'canvas2d-fill-text']", "[null, 'canvas2d-fill-text']"),
    source.replace('next frame (%s)', 'next frame (%i)'),
    source.replace('next frame (%s)', 'another frame (%s)'),
    source.replace('  },\n)', '  },\n  { timeout: 1 },\n)'),
  ]
  for (const changed of mutations) {
    assert.notEqual(changed, source)
    assert.throws(() => assert.deepEqual(sourceNames(selected.file, changed), expected))
  }
})

test('history and multiline parity rejects omitted, duplicate, renamed and modified originals', async () => {
  for (const stage of ['history', 'readline-layout'] as const) {
    const selected = nativeStage(stage)
    const source = await readFile(selected.file, 'utf8')
    const expected = selected.expected.map((row) => row.fullName)
    const mutations = [
      source.replace("  it('reads empty rows", "  it.skip('reads empty rows"),
      source.replace("['main', 'worker']", "['main']"),
      source.replace("['main', 'worker']", "['main', 'main']"),
      source.replace('built native history API in Chromium', 'renamed suite'),
      source.replace(
        "  it('reads empty rows before opening with the same lifecycle guard as visibleLines', async () => {",
        "  it('reads empty rows before opening with the same lifecycle guard as visibleLines', { timeout: 1 }, async () => {",
      ),
      source.replace("it('renders and submits", "it.skip('renders and submits"),
      source.replace('preserves earlier output and pending wrap', 'renamed multiline case'),
      source.replace(
        "it('renders and submits logical LF and prints above an active multiline edit through the built addon', async () => {",
        "it('renders and submits logical LF and prints above an active multiline edit through the built addon', { retry: 1 }, async () => {",
      ),
      source + "\nit('substituted extra case', () => {})\n",
    ].filter((changed) => changed !== source)
    for (const changed of mutations) {
      assert.notEqual(createHash('sha256').update(changed).digest('hex'), nativeSourceHashes[stage])
      assert.throws(() => assert.deepEqual(sourceNames(selected.file, changed), expected))
    }
  }
})

test('the text batch keeps original helper clocks, cleanup, font and built imports', async () => {
  const history = await readFile(nativeStage('history').file, 'utf8')
  assert(
    history.includes(
      "import { Terminal, TERMINAL_READ_LINES_MAX_ROWS } from '../../../dist/index.js'",
    ),
  )
  assert(
    history.includes("import { Terminal as WorkerTerminal } from '../../../dist/worker/index.js'"),
  )
  assert(history.includes('Array.from({ length: 20000 }, (_, index) => `row-${index}`)'))
  assert(history.includes('start += TERMINAL_READ_LINES_MAX_ROWS'))
  assert(history.includes('for (const terminal of terminals.splice(0)) await terminal.dispose()'))
  assert(history.includes('url: testFontUrl'))
  const readline = await readFile(nativeStage('readline-layout').file, 'utf8')
  assert(
    readline.includes("import { readline } from '../../../packages/line-editor/dist/index.js'"),
  )
  assert(readline.includes('for (const cleanup of cleanups.splice(0).reverse()) cleanup()'))
  assert(readline.includes('setTimeout(resolve, 0)'))
  assert(
    readline.includes(
      "terminal.key({ action: 'press', code: 'Enter', text: '\\r', composing: false })",
    ),
  )
  assert(readline.includes('expect.soft(terminal.geometry().cursor)'))
  for (const [stage, changed] of [
    ['history', history.replace('length: 20000', 'length: 1')],
    ['readline-layout', readline.replace('setTimeout(resolve, 0)', 'setTimeout(resolve, 1)')],
  ] as const)
    assert.notEqual(createHash('sha256').update(changed).digest('hex'), nativeSourceHashes[stage])
  const font = await readFile(
    join(
      root,
      'node_modules/@fontsource/jetbrains-mono/files/jetbrains-mono-latin-400-normal.woff2',
    ),
  )
  assert.equal(font.byteLength, 21168)
  assert.equal(
    createHash('sha256').update(font).digest('hex'),
    '14425ba9c695763c1547f48a206b7aa60350a33ae23de09f0407877f3fcd89eb',
  )
})

test('the page bridge bundles without host, SDK, or Node imports', async () => {
  const { build } = await import('vite')
  const result = await build({
    configFile: false,
    logLevel: 'silent',
    build: {
      write: false,
      lib: { entry: join(root, 'scripts/ios-browser/ios-browser-page.ts'), formats: ['es'] },
    },
  })
  const builds = Array.isArray(result) ? result : [result]
  for (const built of builds) {
    assert('output' in built)
    const imports = built.output.flatMap((chunk) => (chunk.type === 'chunk' ? chunk.imports : []))
    const code = built.output.map((chunk) => (chunk.type === 'chunk' ? chunk.code : '')).join('\n')
    assert.deepEqual(imports, [])
    assert(!/node:|webdriverio|createFrameworkHost|OwnedFrameworkDispatcher/.test(code))
  }
})

function sourceNames(file: string, source: string): string[] {
  return sourceInventory(file, source).map((row) => row.fullName)
}

async function withReplacedFiles(
  files: ReadonlyMap<string, string>,
  run: () => Promise<void>,
): Promise<void> {
  const reads = vi.mocked(readFile)
  const actual = reads.getMockImplementation()!
  reads.mockImplementation(
    async (path, options) => files.get(String(path)) ?? actual(path, options),
  )
  try {
    await run()
  } finally {
    reads.mockImplementation(actual)
  }
}
