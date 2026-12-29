import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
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
  type NativeGraphProject,
  verifyNativeHelperBytes,
  verifyNativeHelpers,
  verifyNativeSource,
  verifyNativeSourceBytes,
} from './ios-browser-source.ts'
import { frameworkRelease } from './ios-browser-dependency.ts'
import { isNativeStage } from './ios-browser-options.ts'

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, mkdtemp: vi.fn(actual.mkdtemp), readFile: vi.fn(actual.readFile) }
})

const root = fileURLToPath(new URL('../../', import.meta.url))
const require = createRequire(import.meta.url)

test('every native source key points at its original test registration', async () => {
  for (const stage of Object.keys(nativeSourceHashes)) {
    assert(isNativeStage(stage))
    const selected = nativeStage(stage)
    const source = await readFile(selected.file)
    verifyNativeSourceBytes(stage, source)
    if (stage === 'synthetic') continue
    const lines = source.toString('utf8').split('\n')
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

test('native helper pins match all reached test-owned files', { timeout: 180_000 }, async () => {
  const entries = Object.keys(nativeSourceHashes).map((stage) => {
    assert(isNativeStage(stage))
    return nativeStage(stage).file
  })
  const reached = await nativePinnedImports(entries)
  const helpers = Object.keys(nativeHelperHashes)
  helpers.sort()
  assert.deepEqual(reached, helpers)
  for (const helper of reached) verifyNativeHelperBytes(helper, await readFile(join(root, helper)))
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

test('a changed browser setup file or hang cap rejects the native stages', async () => {
  const changes = [
    [
      'src/tests/browser-setup.ts',
      'timeout: options?.timeout ??',
      'timeout: options?.timeout || 1_000 ||',
    ],
    ['src/tests/hang-caps.ts', 'wait: 30_000', 'wait: 1_000'],
  ] as const
  for (const [helper, from, to] of changes) {
    const original = await readFile(join(root, helper), 'utf8')
    const changed = original.replace(from, to)
    assert.notEqual(changed, original, helper)
    await withReplacedFiles(new Map([[join(root, helper), changed]]), async () => {
      await assert.rejects(verifyNativeSource('selector'), {
        message: `Native manifest helper changed: ${helper}`,
      })
    })
  }
  await verifyNativeSource('selector')
})

interface ProbeCase {
  readonly name: string
  /** Files to create, relative to the scratch Vite root. */
  readonly files: Readonly<Record<string, string>>
  readonly helper: string
}

const helperSource = 'export const probe = 1\n'
const unpinnedHelperCases: readonly ProbeCase[] = [
  {
    name: 'a helper reached only from a config setup file',
    files: {
      'vite.config.mjs': "export default { test: { setupFiles: ['src/tests/P/setup.ts'] } }\n",
      'src/P/entry.ts': 'export const entry = 1\n',
      'src/tests/P/setup.ts': "import './helper.js'\n",
    },
    helper: 'src/tests/P/helper.ts',
  },
  {
    name: 'a config setup file outside the test directories',
    files: {
      'vite.config.mjs': "export default { test: { setupFiles: ['browser-setup.ts'] } }\n",
      'src/P/entry.ts': 'export const entry = 1\n',
    },
    helper: 'browser-setup.ts',
  },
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
  ...(
    [
      [
        'a production ?worker',
        "import ProbeWorker from './worker.ts?worker'\nexport { ProbeWorker }\n",
      ],
      [
        'a production ?worker&inline',
        "import ProbeWorker from './worker.ts?worker&inline'\nexport { ProbeWorker }\n",
      ],
      [
        'a production ?sharedworker',
        "import ProbeWorker from './worker.ts?sharedworker'\nexport { ProbeWorker }\n",
      ],
      [
        'a production ?worker&url',
        "import url from './worker.ts?worker&url'\nexport const start = () => new Worker(url, { type: 'module' })\n",
      ],
      [
        'a production ?sharedworker&url',
        "import url from './worker.ts?sharedworker&url'\nexport const start = () => new SharedWorker(url, { type: 'module' })\n",
      ],
      [
        'a production new Worker(new URL(...))',
        "export const start = () => new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })\n",
      ],
    ] as const
  ).map(([name, entry]) => ({
    name: `${name} hiding a test helper`,
    files: {
      'src/P/entry.ts': entry,
      'src/P/worker.ts': "import { probe } from '../tests/P/helper.js'\npostMessage(probe)\n",
    },
    helper: 'src/tests/P/helper.ts',
  })),
  // The graph server serves at a root base whatever the project config sets, encoded or not.
  ...(
    [
      [
        '?worker&url',
        "import url from './worker.ts?worker&url'\nexport const start = () => new Worker(url, { type: 'module' })\n",
      ],
      [
        'new Worker(new URL(...))',
        "export const start = () => new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })\n",
      ],
    ] as const
  ).flatMap(([name, entry]) =>
    ['/preview/', '/pr%C3%A9view/'].map((base) => ({
      name: `a production ${name} under base ${base} hiding a test helper`,
      files: {
        'vite.config.mjs': `export default { base: '${base}' }\n`,
        'src/P/entry.ts': entry,
        'src/P/worker.ts': "import { probe } from '../tests/P/helper.js'\npostMessage(probe)\n",
      },
      helper: 'src/tests/P/helper.ts',
    })),
  ),
  {
    name: 'a .cjs import Vite serves as .cts',
    files: {
      'src/P/entry.ts': "export { probe } from './bridge.cjs'\n",
      'src/P/bridge.cts': "export { probe } from '../tests/P/helper.js'\n",
    },
    helper: 'src/tests/P/helper.ts',
  },
]

// Writes the case into a scratch Vite root outside the checkout, which tests must not write to.
async function withProbe(
  row: ProbeCase,
  run: (entry: string, project: NativeGraphProject) => Promise<void>,
): Promise<void> {
  // Vite reports real paths, and macOS reaches tmpdir() through a symlink.
  const root = realpathSync(await mkdtemp(join(tmpdir(), 'ghostty-pin-probe-'))) + '/'
  const config = row.files['vite.config.mjs'] === undefined ? false : root + 'vite.config.mjs'
  const project: NativeGraphProject = { root, configFile: config }
  try {
    for (const [path, source] of Object.entries(row.files).concat([[row.helper, helperSource]])) {
      await mkdir(dirname(project.root + path), { recursive: true })
      await writeFile(project.root + path, source)
    }
    if (row.files['src/P/lib/package.json']) {
      await mkdir(project.root + 'src/P/node_modules', { recursive: true })
      await symlink('../lib', project.root + 'src/P/node_modules/pin-probe')
    }
    await run(project.root + 'src/P/entry.ts', project)
  } finally {
    await rm(project.root, { force: true, recursive: true })
  }
}

test.each(unpinnedHelperCases)('$name fails the helper check as not pinned', async (row) => {
  await withProbe(row, async (entry, project) => {
    await assert.rejects(verifyNativeHelpers(entry, project), {
      message: `Native manifest helper is not pinned: ${row.helper}`,
    })
  })
})

test('a config with Vitest projects fails the helper check', async () => {
  const row = {
    name: 'projects',
    files: {
      'vite.config.mjs':
        "export default { test: { projects: [{ test: { setupFiles: ['src/P/setup.ts'] } }] } }\n",
      'src/P/entry.ts': 'export const entry = 1\n',
    },
    helper: 'src/P/setup.ts',
  }
  await withProbe(row, async (entry, project) => {
    await assert.rejects(verifyNativeHelpers(entry, project), {
      message: 'Native manifest verification does not support Vitest test.projects',
    })
  })
})

test('an unresolved import fails the helper check', async () => {
  const row = {
    name: 'unresolved',
    files: { 'src/P/entry.ts': "import './missing.js'\n" },
    helper: 'src/tests/P/helper.ts',
  }
  await withProbe(row, async (entry, project) => {
    await assert.rejects(
      verifyNativeHelpers(entry, project),
      /Cannot resolve native manifest imports from src\/P\/entry\.ts/,
    )
  })
})

test('a ?raw script is text, so its imports are not walked', async () => {
  const row = {
    name: 'raw script',
    files: {
      'src/P/entry.ts': "import source from './raw-script.ts?raw'\nexport { source }\n",
      'src/P/raw-script.ts': "import '../tests/P/helper.js'\n",
    },
    helper: 'src/tests/P/helper.ts',
  }
  await withProbe(row, async (entry, project) => {
    assert.deepEqual(await nativePinnedImports([entry], project), [])
    await verifyNativeHelpers(entry, project)
  })
})

test('worker text inside a ?raw module is data, not a worker root', async () => {
  const row = {
    name: 'raw worker text',
    files: {
      'src/P/entry.ts': "import sample from './raw.ts?raw'\nexport { sample }\n",
      'src/P/raw.ts': 'export const sample = "/src/P/worker.ts?worker_file&type=module";\n',
      'src/P/worker.ts': "import '../tests/P/helper.js'\n",
    },
    helper: 'src/tests/P/helper.ts',
  }
  await withProbe(row, async (entry, project) => {
    assert.deepEqual(await nativePinnedImports([entry], project), [])
    await verifyNativeHelpers(entry, project)
  })
})

// Stands in for a worker shape a future Vite emits that the walk does not know.
test.each([
  ['a string', 'export const url = "/src/P/worker.ts?worker_file&type=module"\n'],
  [
    'a template',
    'export const url = `${location.origin}/src/P/worker.ts?worker_file&type=module`\n',
  ],
  [
    'a bare ?worker_file',
    "export const start = () => new Worker('/src/P/worker.ts?worker_file', { type: 'module' })\n",
  ],
  [
    'a ?type=module&worker_file',
    "export const start = () => new Worker('/src/P/worker.ts?type=module&worker_file', { type: 'module' })\n",
  ],
])('an unrecognized worker URL in %s fails the helper check', async (_, entry) => {
  const row = {
    name: 'unknown worker form',
    files: { 'src/P/entry.ts': entry, 'src/P/worker.ts': "import '../tests/P/helper.js'\n" },
    helper: 'src/tests/P/helper.ts',
  }
  await withProbe(row, async (path, project) => {
    await assert.rejects(verifyNativeHelpers(path, project), {
      message: /^Unrecognized Vite worker URL in \/src\/P\/entry\.ts: /,
    })
  })
})

// Mirrors a Vite upgrade that stops recording code imports on the module graph.
const dropImportMetadata = `export default {
  plugins: [{
    name: 'drop-import-metadata',
    configureServer(server) {
      const graph = server.environments.client.moduleGraph
      const update = graph.updateModuleInfo.bind(graph)
      graph.updateModuleInfo = async (module, ...rest) => {
        const pruned = await update(module, ...rest)
        delete module.staticImportedUrls
        return pruned
      }
    },
  }],
}
`

test('missing Vite import metadata fails the helper check instead of dropping imports', async () => {
  const row = {
    name: 'missing metadata',
    files: {
      'vite.config.mjs': dropImportMetadata,
      'src/P/entry.ts': "export { probe } from './bridge.js'\n",
      'src/P/bridge.ts': "export { probe } from '../tests/P/helper.js'\n",
    },
    helper: 'src/tests/P/helper.ts',
  }
  await withProbe(row, async (entry, project) => {
    await assert.rejects(verifyNativeHelpers(entry, project), {
      message: 'Vite import metadata is missing for /src/P/entry.ts',
    })
  })
})

test('a changed worker fixture rejects the stage that starts it', async () => {
  const worker = 'src/bidi/tests/webgl-capability.worker.ts'
  const original = await readFile(join(root, worker), 'utf8')
  await withReplacedFiles(
    new Map([[join(root, worker), `${original}postMessage(false)\n`]]),
    async () => {
      await assert.rejects(verifyNativeSource('ui-declarations'), {
        message: `Native manifest helper changed: ${worker}`,
      })
    },
  )
  await verifyNativeSource('ui-declarations')
})

test('a Vite setup failure still removes the graph cache directory', async () => {
  const created = vi.mocked(mkdtemp)
  created.mockClear()
  const engine = process.env.GHOSTTY_BROWSER_ENGINE
  process.env.GHOSTTY_BROWSER_ENGINE = 'unsupported'
  try {
    await assert.rejects(
      nativePinnedImports([nativeStage('synthetic').file]),
      /Unsupported GHOSTTY_BROWSER_ENGINE/,
    )
  } finally {
    if (engine === undefined) Reflect.deleteProperty(process.env, 'GHOSTTY_BROWSER_ENGINE')
    else process.env.GHOSTTY_BROWSER_ENGINE = engine
  }
  const directory = String(await created.mock.results[0]?.value)
  assert.match(directory, /ghostty-native-graph-/)
  assert.equal(existsSync(directory), false)
})

test('the published test-tool dependency stays dev-only, locked, and singly resolved', async () => {
  const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  assert.equal(manifest.devDependencies[frameworkRelease.name], frameworkRelease.version)
  assert.equal(manifest.dependencies[frameworkRelease.name], undefined)
  assert.equal(manifest.devDependencies.undici, '6.29.1')
  assert.equal(manifest.devDependencies['@vitest/browser'], '5.0.2')
  const lock = await readFile(join(root, 'bun.lock'), 'utf8')
  assert(
    lock.includes(
      `"${frameworkRelease.name}": ["${frameworkRelease.name}@${frameworkRelease.version}", "", { "peerDependencies": { "playwright": "^1.64.1" }, "optionalPeers": ["playwright"] }, "${frameworkRelease.integrity}"]`,
    ),
  )
  const browser = realpathSync(require.resolve('@vitest/browser/package.json'))
  for (const provider of ['@vitest/browser-webdriverio', '@vitest/browser-playwright']) {
    const consumer = createRequire(require.resolve(provider))
    assert.equal(realpathSync(consumer.resolve('@vitest/browser/package.json')), browser)
  }
  const installed = JSON.parse(
    await readFile(
      new URL(
        '../../../package.json',
        import.meta.resolve('@waffle-os/runtime/testing/page-runner/framework'),
      ),
      'utf8',
    ),
  )
  assert.equal(installed.name, frameworkRelease.name)
  assert.equal(installed.version, frameworkRelease.version)
  assert.equal(installed.waffleHostInterface, frameworkRelease.hostInterface)
  assert.equal(
    installed.exports['./testing/page-runner/framework'].node,
    './dist/testing/page-runner/framework.js',
  )
  assert.equal(
    installed.exports['./testing/page-runner/framework-page'].browser,
    './testing/page-runner/framework-page.ts',
  )
  const productFiles = readdirSync(join(root, 'src'), {
    recursive: true,
    withFileTypes: true,
  }).filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
  for (const entry of productFiles) {
    const source = await readFile(join(entry.parentPath, entry.name), 'utf8')
    assert(
      !source.includes('@waffle-os/runtime/testing/page-runner'),
      `${entry.name} imports the test host`,
    )
  }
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
    const selected = nativeStage(stage)
    const source = await readFile(selected.file)
    verifyNativeSourceBytes(stage, source)
    const inventory = sourceInventory(selected.file, source.toString('utf8'))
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
  assert(readline.includes('for (const cleanup of cleanups.splice(0).toReversed()) cleanup()'))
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
    async (path, options) =>
      (typeof path === 'string' ? files.get(path) : undefined) ?? actual(path, options),
  )
  try {
    await run()
  } finally {
    reads.mockImplementation(actual)
  }
}
