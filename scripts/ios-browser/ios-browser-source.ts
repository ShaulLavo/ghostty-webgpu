import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  createServer,
  parseSync,
  Visitor,
  type DevEnvironment,
  type EnvironmentModuleNode,
  type ESTree,
  type ParseResult,
  type ViteDevServer,
} from 'vite'
import type { NativeStage } from './ios-browser-options.ts'
import { nativeStage } from './ios-browser-stages.ts'

// These source identities bind the independent manifests to the complete original files.
export const nativeSourceHashes = {
  'legacy-text': '3335534124bd8eb476e9e66c6e93028d31a33532354c009c5a54dbec10cdcf70',
  'pointer-selection': 'b478928660c9b2eaa3f850dbf71fff215070cf059885c52fe2f5aeba1956779d',
  'hotkeys-focus': '6544659f5af98b4d2d1c9273d78aa5c99100fa8b77346eec7334f5c7c2735724',
  'renderer-benchmark': 'd3e609f5a147b7dac46f2ca5531e1447626e196ddfc2361b5d994d4a79fb2b06',
  'text-pass': '2ab9b20b3237287b4055522c1121b27d88dd42638cb9f29399ed19feea8580e9',
  selector: '1671ac5fc48855b5be450a163f32da3164ea599830798c7bc235ff5c01a69b04',
  'shared-atlas': '5ff91f4821cb7a38ef48c05c7af56ad03f47515598e23788d98a41b6f6c1080e',
  webgpu: 'cf5a892d5408e08a3eb2cf9e173eb4eef6bdd16033878136c7f027200983537d',
  'atlas-registry': 'a83e3be81d52bb63d1174963720a6aec96e4adcd937f3d80c7889372d7685e67',
  'gpu-textures': '36d97f545cd9c4df0da5173519905fa0202940e3b39bd220f71fa0c60bb2db40',
  'displayed-frame-boundaries': 'd0074b0ff0bf7979b3d5a2bd1ab571565fa8e1195fd4b627cb6dffde03e6792f',
  'canvas-image': '797ee6fe91acc9202eb883de42ad786373a76ec0b7df835a67f7a32daf0ce164',
  'selection-worker-ownership': '0305246c2249ed1fc148ada53e6e8dd90c2ae9ab4b9af6a89eb6a6c736a4b635',
  'glyph-fidelity': '3ce593ef9b04763ab23567d82fd8f45affdacc7aee086d3ee87a7a7e25cf4226',
  'worker-write-queue': '2aa001b11660f19483d562436a19c3343a1efdc1d5f28e3dd4f1728d4ad812e2',
  'managed-fallback': 'd0a5cd2a23a05ecb2291731464b896ad6fc4428f8ac79dcac02a1716ea18404b',
  'ui-declarations': '57db3d23f4eddedbb0918f0db91e05360d916cc98a5f8053b4c7dc5c2812c5e6',
  'output-timing': '4b65927a6c44bbf66b6a16506ca0c955d35c5e77db505b4210c9c9fbb3cde87c',
  'mac-keybindings': 'd11432df8f9d4db1c9c91b51c08eea46cb94cb0b7bdd31a758d5f78dc9609d1f',
  'ghostty-keymap': '880467d74618ee9b5df7d0f4c7cbe9d6e57f077548bd075617a03c7c0f562ff6',
  'dom-appearance': 'bc8d780141532e4f2fbec0d78c27329d631c3e08d225b48a9376e28d51558bc2',
  'mounted-scroll': 'f35318fbe0a070112b37b635646a45c52373f25012daee717931d5e1fb657dc0',
  'canvas-theme-cache': 'e65383bd06d3b8d4c170be7f55e197edd5f10110c0c2fe11b4afa01db9a74a7a',
  'canvas-zwj': 'caa8cb07f1da9874a3e4a4e135b32016cd21c7b3914b436d60f7943f1da95111',
  pixels: '5c2b5ad34941318542a17bbb6de0d8c8bd15a3ce72a0c890f828b411c32da25d',
  'glyph-constraints': 'd363b92d75f2b4f2a9f5370ed4dbdba0a4219700fc5dd8f13605ce9f299283cd',
  sprites: '1a314820a0ecf259e14e932635c23d97dfc466652dd93af799adebbf7a0921aa',
  'displayed-pixels-fixture': 'bf1a8296342bb21c73db9bb6b360ac212e91592cb9f1667425e6fbc28c924a68',
  'canvas-scroll': 'b7deba1457dc993f73c0ba527ab890a1608f3e19652c475dba6201342cf64f33',
  'pixel-damage': 'f5fa8d44614f4446c61453ae1dd03ccc15feb07641216d848f67c9ab4be00fb2',
  'stamp-cache': '2cf8b38f0e3e96b61c49bb97e38228ae1354555362ba751e1808758b7fc3734f',
  'canvas-rasterizer': '8572318c4f8d21597e3f2bcc6839b9e4e995fdc232c861b9c7eec673712fea8a',
  'font-geometry': 'dcff759bd96b31d31502d8e4def1779cf8d2b3d205fc707bec22b2da2f867f5a',
  'font-fixture': '486c29aff0129d653623f7c2e648a3af9dff54633d5839c9cf2b8b9dc2a92086',
  'module-mock': '1c86b14a70f1e4fd5ddd9b34fb1d15e568658f7c6ad5d0af79acef4c510d1d0c',
  history: '79041b297947dd29b15db47c309c67824920e4fa4f6e4d188d0a190237b5073e',
  'readline-layout': 'b09104ac19853588c111f2b3543650a465d39eea0a4da178aed904b1a1be0d46',
  'write-queue': 'd0276b105cc6414a1f221d8017f7c55ac20b5ea5f0870d567edcff3d02ed5af6',
  presentation: 'c298b38e2c193579eefcca66bc88d56d967321c3baec1170a50388d7813ae5b8',
  'scrollbar-async': '63867dff72e6830ff35678be8748489cd57b49a9f41cec42e1d38e94802d4031',
  synthetic: '03a1e75067aa2b740cb42610398515b727410bd7f84cb3b5bb0d1f97c93cd9a3',
  viewport: 'bd48eda7aebd438be970d36a61d0683e750ec4a1e515c9c045ccb8a8950dc37b',
  'bulk-snapshot': '172d11118d4f39b977dd801d8c50c2b54449f803a0620e018bdfd1e8d8aaa7e2',
  measurement: '314c6aa438c4360fdcd1d82a703af17554d431bf7c9a826c4c36785dba68b6e3',
  'font-resources': '3797d793a8a78af81bc068d525c303f515b72f91ae962c3bca387b3cdfc20c1a',
} satisfies Record<NativeStage, string>

// Test-owned files reached from stage originals, pinned by repository path alongside them.
export const nativeHelperHashes: Readonly<Record<string, string>> = {
  'bench/comparison-fixtures.ts':
    '7ca9194efcc9f311c798c3a68f13a2cdb4f1a3bb98513354d91278d5edcb8311',
  'bench/comparison-legacy-text.ts':
    '313af5565d05a3059cef73f964c3d0f81fb4abebda82254a18457de12991e59c',
  'bench/comparison-metrics.ts': '41033e1512dc2e4127becb655ff3642085801befc73bd2753fd67bf5912cffda',
  'bench/native-state.ts': 'a1ced0882936b915b09e8a2ce52ac7f7041952a4abbdbac6351dd93a58d8118f',
  'bench/renderer-benchmark-types.ts':
    '2b831cf3e0b99ad0fc3bc63b6999f0c88312220bcb3074e6fb14e3f0b182a2a0',
  'bench/renderer-factory.ts': '3f7a2f8857add2577a5163ea44bc1c2a820b4412e82a04f46ac91419e7e17166',
  'src/bidi/tests/browser-capabilities.ts':
    '8ddced3586a9b85944ed5fff37949f734210a54d291c2a014e81a7b820825d5e',
  'src/bidi/tests/webgl-capability.worker.ts':
    'c42fe9336072b8b516ef6f854237346c5d67f2bc1f07e53af04f6167bffcc4f2',
  'src/core/tests/bulk-parity.ts':
    'efab329db7c64257ed495c704e5d175edd6d34a67a2c1d4ed792bd6f04bb38af',
  'src/core/tests/per-cell-reader.ts':
    'ebd8d484aa2c88f45548f766ec46a61105b617fafb5bb2de1b35e9f4379cfbdd',
  'src/dom/tests/displayed-session.ts':
    'cbdef9978196a057cb7a1a679c9d9f8be0f3cd701a468ffa3e7ea6a04b798ccd',
  'src/dom/tests/fixtures/font-resource/README.md':
    'a3c555703d0f4d650e35d0e3b8fa1bab4e6d65e1c6df6cc12c5191067c3f7d11',
  'src/dom/tests/fixtures/font-resource/before.woff2':
    'f61cf99b0f36cb22cb533235993c3af50f0037eac413407647743e040517606e',
  'src/dom/tests/fixtures/font-resource/changed-metrics.woff2':
    '39a9f6ef45705e1ff88b8fde68e01122efc2c5ed65d9e74738032fbc0f27b438',
  'src/dom/tests/fixtures/font-resource/replacement.woff2':
    '2dd0680725446a94aa181d59cfa4736ae3ef059dbec443982346429001a65614',
  'src/render/canvas/tests/font.ts':
    '43c4012cf46a6972b204b6c51ba898ac5aa8c7a99e948049132a968f82b20e63',
  'src/render/canvas/tests/full-repaint.ts':
    'a84faaa2ddcb4756d9364b347bfb5d7a0a85b2d6fbfaed4bd969352ef76c3699',
  'src/render/canvas/tests/reference-renderer.ts':
    '450bae25105f15a9caa06bbee98af1bf74becc2aa85657923eca69583392ee35',
  'src/render/canvas/tests/reference-target.ts':
    'f2d4d6e17a5031b7a908cd80299588fc0dafdcb972a112acb21e5c6bd1de6f0f',
  'src/render/canvas/tests/zwj-emoji.ttf':
    '0351d72344b62795cfe1410e2166f396f3a69846d23c81de0c60b79d511cce56',
  'src/render/pixels/tests/reference-stamp-cache.ts':
    'e96e50e7dce7a4f77b6bef4ece842223af9ab0335566822421ae8a2d04e5a7e3',
  'src/render/pixels/tests/stamp-storage.ts':
    '59bed01ff2d75fac7acd584350483aa749e95b2d6902dcdd74cd8491411b5a83',
  'src/render/tests/comparison-sheet.ts':
    '7d24f1734991148c399e2e65503c22b642a5851324adba55ac61a4d542ddc7c8',
  'src/render/tests/device-limits.ts':
    '73eb106c1eb787962bde7d795e0563adb36e08d986ff8be8da52004511ce82d5',
  'src/render/tests/fake-clock.ts':
    '196ebb8f7d6447612769c5ae9e94d0abee47063672eca1abaa6998fb4e681c8c',
  'src/render/tests/fixture-png.ts':
    '70532feacfc00cb0279f7ccabd48e3b6204af3e6c1657d4a45a4e9ba3dd448a5',
  'src/render/tests/native-state.ts':
    'fa1eecaf4f082fb365c5ee9efd4e01a86f3fea5ddbd255317d97ea21b46ac9fa',
  'src/render/tests/navigator.ts':
    '669d7d55665d2f72b9cc05ee840f9eb8749f0ffe09b858fffea5707b9eff32d9',
  'src/render/tests/platforms.ts':
    '9109991c7d24a32f24dfdb5e30dc0ba086dbe875c1d9daa10a9082105d703e93',
  'src/render/tests/render-fixtures.ts':
    '8d2fc77fdcf5282d3ca255c8ac12b26cf51eb054a73d4414553fb5762316ee7c',
  'src/render/tests/webgpu-capability.ts':
    'a5717c796e8e8a5c4abf2be904fcf1b508594afebabdf16f767cbbdab950b370',
  'src/render/tests/worker-webgl-capability.ts':
    '23baaf3cbd2ccd235b2085e70e3f8118c82033400d4aebb5ccf51fe483380cb3',
  'src/render/webgl/tests/fixture.ts':
    'f8cda88300bb29bcb53b0f567ede9b2b013b96ba31cfb0a3ed368ace5ab68b03',
  'src/render/webgl/tests/hold-compile.ts':
    'decc2450358825fd2cafe6629b5bba9ac48f349a2d0c62b812ffe649cbcc64f7',
  'src/tests/browser-setup.ts': '206b413d8e6854e778b72056131a9e013ded3c10e2f4fb294508557391341ac6',
  'src/tests/fonts.ts': 'bcd5349102191d841907c49920bb810b3f00d7b8dc604717be2968291ecb1f1c',
  'src/tests/hang-caps.ts': '12d8f61c2530f56816f9300c00ab22e62c714f01174d02067320f22acc23d465',
  'src/tests/write-queue-cancellation.ts':
    'fc05549c4e182dc35d02c541352d2803c7d29d43c4184378cb45e866793d0fc6',
}

const root = fileURLToPath(new URL('../../', import.meta.url))

/** A Vite root (with trailing slash) and the config the browser tests load there. */
export interface NativeGraphProject {
  readonly root: string
  readonly configFile: string | false
}

const repository: NativeGraphProject = {
  root,
  configFile: join(root, 'vitest.browser.config.ts'),
}

/** Test-owned anywhere in the repository and its workspace packages, built `dist/` included. */
function isTestOwned(path: string): boolean {
  return (
    /(?:^|\/)(?:tests|fixtures)\//.test(path) ||
    /(?:^|\/)(?:scripts|bench)\//.test(path) ||
    /\.test\.[^/]+$/.test(path)
  )
}

/**
 * Test-owned repository files the `entries` and the config's `setupFiles` reach in Vite's dev
 * module graph, setup files included, built from the browser-test config in `test` mode, so resolution, `exports`, `#imports`, `import.meta.glob`,
 * workers and `new URL(..., import.meta.url)` assets match what the browser tests load. The walk
 * transforms every executable import outside `node_modules`, production code included, and starts
 * a new root at every worker URL Vite emits. Watch-only and asset edges (`?raw` sources, CSS
 * `@import`, fonts, wasm) are recorded as files but not executed. Only test-owned files are pinned.
 * Any import Vite fails to resolve fails the walk. Non-literal dynamic imports and missing
 * `new URL` assets stay runtime concerns, as they are for Vite.
 * Threat model: the pin guards checked-in test helpers against accidental drift. Hand-placed files
 * in gitignored build output are out of scope.
 */
export async function nativePinnedImports(
  entries: readonly string[],
  project: NativeGraphProject = repository,
): Promise<string[]> {
  const cacheDir = await mkdtemp(join(tmpdir(), 'ghostty-native-graph-'))
  let server: ViteDevServer | undefined
  try {
    server = await createServer({
      appType: 'custom',
      // The walk requests modules by URL; a root base keeps worker URLs free of a prefix the dev
      // server would otherwise strip, whatever base the project config serves under.
      base: '/',
      cacheDir,
      configFile: project.configFile,
      logLevel: 'silent',
      mode: 'test',
      optimizeDeps: { include: [], noDiscovery: true },
      root: project.root,
      server: {
        hmr: false,
        middlewareMode: true,
        preTransformRequests: false,
        watch: null,
        ws: false,
      },
    })
    // The browser tests run the config's setup files before every test file, stages included.
    const setup = setupFiles(server.config)
    const reached = new Set<string>(setup)
    for (const path of setup.concat(
      Array.from(entries, (entry) => relative(project.root, entry)),
    )) {
      const files = await reachedFiles(server.environments.client, project.root, path)
      for (const file of files) reached.add(file)
    }
    // Setup files run before every stage wherever they live, so they are pinned by path.
    const pinned = Array.from(reached).filter((file) => setup.includes(file) || isTestOwned(file))
    pinned.sort()
    return pinned
  } finally {
    try {
      await server?.close()
    } finally {
      await rm(cacheDir, { force: true, recursive: true })
    }
  }
}

// The Vitest `setupFiles` of a resolved config, relative to its root.
function setupFiles(config: ViteDevServer['config']): string[] {
  const { test } = config as {
    test?: { setupFiles?: string | readonly string[]; projects?: unknown }
  }
  // Per-project setup files would run unpinned, so the stage config must declare them at the top.
  if (test?.projects !== undefined)
    throw new Error('Native manifest verification does not support Vitest test.projects')
  return Array.from([test?.setupFiles ?? []].flat(), (file) =>
    relative(config.root, resolve(config.root, file)),
  )
}

// Project files reachable from `path`, excluding it.
async function reachedFiles(
  environment: DevEnvironment,
  base: string,
  path: string,
): Promise<Set<string>> {
  const files = new Set<string>()
  const visited = new Set<string>()
  const pending = ['/' + path]
  for (let url = pending.pop(); url !== undefined; url = pending.pop()) {
    if (visited.has(url)) continue
    visited.add(url)
    if (installed(base, (await environment.moduleGraph.getModuleByUrl(url))?.file)) continue
    const module = await transformed(environment, path, url)
    if (installed(base, module.file)) continue
    for (const dependency of [module].concat(Array.from(module.importedModules))) {
      const file = dependency.file && relative(base, dependency.file)
      if (file && file !== path && !installed(base, dependency.file)) files.add(file)
    }
    for (const next of await executableUrls(environment, module)) pending.push(next)
  }
  return files
}

function installed(base: string, file: string | null | undefined): boolean {
  if (!file) return false
  return !file.startsWith(base) || file.includes('/node_modules/')
}

async function transformed(environment: DevEnvironment, entry: string, url: string) {
  try {
    await environment.transformRequest(url)
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause)
    throw new Error(`Cannot resolve native manifest imports from ${entry}: ${message}`, { cause })
  }
  const module = await environment.moduleGraph.getModuleByUrl(url)
  if (!module) throw new Error(`Cannot resolve native manifest imports from ${entry}: ${url}`)
  return module
}

// Imports Vite rewrote in the module's code, static and literal dynamic alike. Vite keeps them as
// `staticImportedUrls` (documented on `updateModuleInfo` as the code-import subset of
// `importedModules`, untyped publicly); edges plugins add with `addWatchFile` are not in it and are
// never executed. The module graph normalizes each URL the way the dev server does. Vite leaves the
// field unset only for code without imports, so a module that imports without it fails the walk.
type ViteModule = EnvironmentModuleNode & { readonly staticImportedUrls?: ReadonlySet<string> }

async function executableUrls(environment: DevEnvironment, module: ViteModule): Promise<string[]> {
  const parsed = parseSync('transformed.js', module.transformResult?.code ?? '')
  if (parsed.errors.length) throw new Error(`Cannot parse transformed native module ${module.url}`)
  const imported = module.staticImportedUrls
  if (!imported && importsModules(parsed.module))
    throw new Error(`Vite import metadata is missing for ${module.url}`)
  const imports = await Promise.all(
    Array.from(imported ?? [], (url) => environment.moduleGraph.getModuleByUrl(url)),
  )
  return imports
    .flatMap((dependency) => (dependency ? [dependency.url] : []))
    .concat(workerScripts(module, parsed.program))
}

function importsModules(record: ParseResult['module']): boolean {
  return (
    record.staticImports.length > 0 ||
    record.dynamicImports.length > 0 ||
    record.staticExports.some(({ entries }) => entries.some((entry) => entry.moduleRequest))
  )
}

// Vite's worker plugins start each worker script with no graph edge. In unbundled dev, which this
// server runs, Vite 8.3.1 emits a worker URL in exactly these shapes
// (vite/dist/node/chunks/node.js; recheck them on every Vite upgrade):
// - `vite:worker` (src/node/plugins/worker.ts) loads every id matching `workerOrSharedWorkerRE`
//   (L25921): `?worker` and `?sharedworker` with any other params, `&inline` and `&url` included.
//   It builds the URL as `"<file>?worker_file&type=module"` (L26172-26176). With `&url` the module
//   is `export default "<url>"` (L26178-26181); otherwise it is
//   `export default function WorkerWrapper(options) { return new (Shared)Worker("<url>", …) }`
//   (L26182-26189). `&inline` inlines the script only in bundled builds (L26129).
// - `vite:worker-import-meta-url` (src/node/plugins/workerImportMetaUrl.ts) rewrites
//   `new (Shared)Worker(new URL('<literal>', import.meta.url))` (`workerImportMetaUrlRE`, L33670)
//   in user code to `new URL(/* @vite-ignore */ "<url>?worker_file&type=…", '' + import.meta.url)`
//   (L33731).
// Every worker URL in a module Vite generated for a worker query is a root, whatever the wrapper
// variant. In other modules a root is the rewritten `new (Shared)Worker(new URL(<url>, …))`; any
// other worker URL there is a shape this list misses, and fails the walk. `?raw` modules are file
// text, not code, and are never scanned.
const viteWorkerModule = /(?:\?|&)(?:worker|sharedworker)(?:&|$)/
const viteRawModule = /(?:\?|&)raw(?:&|$)/
// Any URL that names `worker_file` as a query key, wherever it sits among the params.
const workerFileUrl = /[?&]worker_file(?:[&=#]|$)/

function workerScripts(module: ViteModule, program: ParseResult['program']): string[] {
  if (viteRawModule.test(module.url)) return []
  const mentions: ESTree.StringLiteral[] = []
  const constructed = new Set<ESTree.Node>()
  new Visitor({
    Literal(node) {
      if (typeof node.value === 'string' && workerFileUrl.test(node.value))
        mentions.push(node as ESTree.StringLiteral)
    },
    TemplateElement(node) {
      if (workerFileUrl.test(node.value.cooked ?? node.value.raw))
        throw new Error(`Unrecognized Vite worker URL in ${module.url}: ${node.value.raw}`)
    },
    NewExpression(node) {
      const url = constructedWorkerUrl(node)
      if (url) constructed.add(url)
    },
  }).visit(program)
  if (viteWorkerModule.test(module.url)) return mentions.map(({ value }) => value)
  const unknown = mentions.find((mention) => !constructed.has(mention))
  if (unknown) throw new Error(`Unrecognized Vite worker URL in ${module.url}: ${unknown.value}`)
  return mentions.map(({ value }) => value)
}

// The literal URL in `new (Shared)Worker(new URL(<literal>, …))`.
function constructedWorkerUrl(node: ESTree.NewExpression): ESTree.Node | undefined {
  if (node.callee.type !== 'Identifier' || !/^(?:Shared)?Worker$/.test(node.callee.name)) return
  const [target] = node.arguments
  if (target?.type !== 'NewExpression') return
  if (target.callee.type !== 'Identifier' || target.callee.name !== 'URL') return
  const [url] = target.arguments
  return url?.type === 'Literal' && typeof url.value === 'string' ? url : undefined
}

export function verifyNativeSourceBytes(stage: NativeStage, bytes: string | Uint8Array): void {
  if (createHash('sha256').update(bytes).digest('hex') === nativeSourceHashes[stage]) return
  throw new Error(`Native manifest source changed: ${nativeStage(stage).file}`)
}

export function verifyNativeHelperBytes(helper: string, bytes: string | Uint8Array): void {
  const pinned = nativeHelperHashes[helper]
  if (!pinned) throw new Error(`Native manifest helper is not pinned: ${helper}`)
  if (createHash('sha256').update(bytes).digest('hex') === pinned) return
  throw new Error(`Native manifest helper changed: ${helper}`)
}

/** Checks every test-owned file `entry` reaches against its pin. */
export async function verifyNativeHelpers(
  entry: string,
  project: NativeGraphProject = repository,
): Promise<void> {
  for (const helper of await nativePinnedImports([entry], project))
    verifyNativeHelperBytes(helper, await readFile(project.root + helper))
}

export async function verifyNativeSource(stage: NativeStage): Promise<void> {
  const { file } = nativeStage(stage)
  verifyNativeSourceBytes(stage, await readFile(file))
  await verifyNativeHelpers(file)
}
