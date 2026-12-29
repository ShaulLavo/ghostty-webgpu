import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import {
  access,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { installedBytes, transferBytes } from './package-measurements'

const projectRoot = join(import.meta.dirname, '../..')
// CI repeats the install with production dependencies only. Build the examples once.
const checkExamples = process.env.NODE_ENV !== 'production' && process.env.npm_config_omit !== 'dev'

class PackageSmokeError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PackageSmokeError'
  }
}

interface RunOptions {
  readonly env?: NodeJS.ProcessEnv
}

interface TarballMeasurement {
  readonly bytes: number
  readonly sha256: string
}

async function run(
  command: readonly string[],
  cwd: string,
  options: RunOptions = {},
): Promise<string> {
  const child = Bun.spawn(Array.from(command), {
    cwd,
    env: options.env,
    stderr: 'pipe',
    stdout: 'pipe',
  })
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  if (exitCode === 0) return stdout.trim()
  throw new PackageSmokeError(
    `package smoke subprocess exited with status ${exitCode}: ${stderr.trim()}\n${stdout.trim()}`,
  )
}

function readPackFilename(output: string): string {
  if (!output.startsWith('[')) return output

  let result: unknown
  try {
    result = JSON.parse(output)
  } catch {
    throw new PackageSmokeError('npm pack returned invalid JSON')
  }
  if (!Array.isArray(result) || result.length !== 1) {
    throw new PackageSmokeError('npm pack returned an unexpected result')
  }

  const entry: unknown = result[0]
  if (typeof entry !== 'object' || entry === null) {
    throw new PackageSmokeError('npm pack result is missing package metadata')
  }

  const filename = (entry as { filename?: unknown }).filename
  if (typeof filename !== 'string' || filename.length === 0) {
    throw new PackageSmokeError('npm pack result is missing a filename')
  }
  return filename
}

async function requirePath(path: string): Promise<void> {
  try {
    await access(path)
  } catch {
    throw new PackageSmokeError(`packed package is missing ${path}`)
  }
}

async function rejectPath(path: string): Promise<void> {
  try {
    await access(path)
  } catch {
    return
  }
  throw new PackageSmokeError(`packed package contains stale output ${path}`)
}

async function measureTarball(path: string): Promise<TarballMeasurement> {
  const file = await lstat(path)
  if (!file.isFile() || file.size === 0) {
    throw new PackageSmokeError('tarball must name a nonempty regular file')
  }
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return { bytes: file.size, sha256: hash.digest('hex') }
}

async function writeConsumerFiles(root: string): Promise<void> {
  const manifest = manifestRecord(
    JSON.parse(await readFile(join(projectRoot, 'package.json'), 'utf8')),
  )
  const hotkeys = manifestRecord(manifest.devDependencies)['@shaulavo/hotkeys']
  await writeFile(
    join(root, 'package.json'),
    `${JSON.stringify({ name: 'ghostty-webgpu-package-smoke', private: true, type: 'module', dependencies: { '@shaulavo/hotkeys': hotkeys } }, null, 2)}\n`,
  )
  await writeFile(
    join(root, 'tsconfig.json'),
    `${JSON.stringify(
      {
        compilerOptions: {
          lib: ['ES2023', 'DOM'],
          module: 'ESNext',
          moduleResolution: 'Bundler',
          noEmit: true,
          skipLibCheck: false,
          strict: true,
          target: 'ES2023',
        },
        include: ['index.ts'],
      },
      null,
      2,
    )}\n`,
  )
  await writeFile(
    join(root, 'index.ts'),
    `import {
  Terminal,
  WebGpuTerminalRenderer,
  type GhosttyWebGpuRendererFactory,
  type GhosttyWebGpuTerminalAppearanceApi,
  type RendererTheme,
  type TerminalAppearance,
  type TerminalAppearanceOptions,
  type TerminalRendererTheme,
  type TerminalTheme,
} from 'ghostty-webgpu'
import { GhosttyRuntime, GhosttyTerminal, TerminalSession } from 'ghostty-webgpu/core'
import { attachTerminalHotkeys, ghosttyKeymap, terminalShellKeysPack } from 'ghostty-webgpu/hotkeys'
import { createBrowserDispatcher } from '@shaulavo/hotkeys'
// @ts-expect-error The package has no facade entry point.
import type * as RemovedFacade from 'ghostty-webgpu/xterm'
// @ts-expect-error The package has no stylesheet entry point.
import type * as RemovedStylesheet from 'ghostty-webgpu/xterm.css'

const rendererFactory: GhosttyWebGpuRendererFactory = WebGpuTerminalRenderer.create
void Terminal.create({ rendererFactory })

function attachHostedHotkeys(terminal: Awaited<ReturnType<typeof Terminal.create>>, root: Document) {
  const platform = 'linux'
  const dispatcher = createBrowserDispatcher<{ 'workspace.toggle': void }>({ root, platform })
  const parent = dispatcher.createNode({ context: 'Workspace' })
  return attachTerminalHotkeys(terminal, { mode: 'hosted', dispatcher: dispatcher.asHosted(), parent, platform })
}
void attachHostedHotkeys

const color = { b: 3, g: 2, r: 1 }
const rendererTheme: RendererTheme = {
  background: color,
  cursor: color,
  foreground: color,
  minimumContrast: 1,
  selectionBackground: color,
  selectionForeground: color,
}
const terminalRendererTheme: TerminalRendererTheme = rendererTheme
const terminalTheme: TerminalTheme = {
  ...terminalRendererTheme,
  palette: Array.from({ length: 256 }, () => color),
}
const terminalAppearance: TerminalAppearance = {
  backgroundOpacity: 1,
  colorScheme: 'dark',
  cursor: { blink: false, style: 'block' },
  font: {
    boldWeight: 700,
    family: 'monospace',
    letterSpacing: 0,
    lineHeight: 1.2,
    size: 14,
    weight: 400,
  },
  grid: { cellHeight: 20, cellWidth: 10, columns: 80, pixelRatio: 1, rows: 24 },
  rendererTheme: terminalRendererTheme,
  scrollbackByteLimit: undefined,
  scrollbackLimit: undefined,
  theme: terminalTheme,
}
const appearanceOptions: TerminalAppearanceOptions = { theme: terminalTheme }
const legacyAppearanceApi: GhosttyWebGpuTerminalAppearanceApi = {
  setColorScheme() {},
  setCursor() {},
  setFont() {},
  setTheme() {},
}
void Terminal
void GhosttyRuntime
void GhosttyTerminal
void TerminalSession
void attachTerminalHotkeys
void ghosttyKeymap
void terminalShellKeysPack
void appearanceOptions
void legacyAppearanceApi
void rendererTheme
void terminalAppearance
void terminalRendererTheme
void terminalTheme
`,
  )
}

async function verifyBrowserFiles(packageRoot: string): Promise<void> {
  for (const path of [
    'dist/index.js',
    'dist/index.d.ts',
    'dist/core-entry.js',
    'dist/core-entry.d.ts',
    'dist/extensions/hotkeys/index.js',
    'dist/extensions/hotkeys/index.d.ts',
    'types/legacy/core.d.ts',
    'types/legacy/hotkeys.d.ts',
    'types/legacy/index.d.ts',
    'README.md',
    'LICENSE',
    'THIRD_PARTY_NOTICES.md',
    'ghostty-vt.provenance.json',
    'ghostty-vt.wasm',
    'bridge.wasm',
    'canvas-compose.wasm',
    'canvas-compose-scalar.wasm',
  ]) {
    await requirePath(join(packageRoot, path))
  }
}

// Keep the example framework and old compiler outside the measured node_modules tree.
async function installTestTools(toolsRoot: string): Promise<void> {
  const framework = checkExamples ? { react: '19.3.1', 'react-dom': '19.3.1' } : {}
  await writeFile(
    join(toolsRoot, 'package.json'),
    JSON.stringify({
      private: true,
      devDependencies: { '@types/node': '26.6.3', typescript: '5.9.3', ...framework },
    }),
  )
  await run(
    [
      'npm',
      'install',
      '--dry-run=false',
      '--include=dev',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      '--prefer-offline',
    ],
    toolsRoot,
  )
}

async function verifyTypes(root: string): Promise<void> {
  const compilerRoot = dirname(root)
  for (const [compiler, version, resolution] of [
    [projectRoot, '7', 'Bundler'],
    [compilerRoot, '5', 'Bundler'],
    [compilerRoot, '5', 'Node10'],
  ] as const) {
    await run(
      [
        'node',
        join(compiler, 'node_modules/typescript/bin/tsc'),
        '--project',
        'tsconfig.json',
        '--moduleResolution',
        resolution,
        '--typeRoots',
        join(compilerRoot, 'node_modules/@types'),
        '--types',
        'node',
      ],
      root,
    )
    console.log(
      `Packed TypeScript ${version} ${resolution} declarations and removed-subpath rejection verified`,
    )
  }
}

async function verifyCoreModuleGraph(packageRoot: string): Promise<void> {
  const pending = [join(packageRoot, 'dist/core-entry.js')]
  const visited = new Set<string>()
  while (pending.length > 0) {
    const current = pending.pop()!
    if (visited.has(current)) continue
    visited.add(current)
    if (/\/(dom|render)\//.test(current)) {
      throw new PackageSmokeError(`core entry contains renderer or DOM module ${current}`)
    }
    const source = await readFile(current, 'utf8')
    const imports = source.matchAll(
      /\b(?:import|export)\s+(?:[^;]*?\s+from\s+)?['"](\.[^'"]+)['"]/g,
    )
    for (const match of imports) pending.push(resolve(dirname(current), match[1]!))
  }
}

async function verifyHotkeysIsolation(packageRoot: string): Promise<void> {
  const pending = [join(packageRoot, 'dist/index.js')]
  const visited = new Set<string>()
  while (pending.length > 0) {
    const current = pending.pop()!
    if (visited.has(current)) continue
    visited.add(current)
    const source = await readFile(current, 'utf8')
    if (source.includes('@shaulavo/hotkeys') || current.includes('/extensions/hotkeys/'))
      throw new PackageSmokeError(`main entry contains a hotkeys dependency: ${current}`)
    const imports = source.matchAll(
      /\b(?:import|export)\s+(?:[^;]*?\s+from\s+)?['"](\.[^'"]+)['"]/g,
    )
    for (const match of imports) pending.push(resolve(dirname(current), match[1]!))
  }
  const manifest = manifestRecord(
    JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8')),
  )
  if (manifestRecord(manifest.dependencies)['@shaulavo/hotkeys'])
    throw new PackageSmokeError('hotkeys must not be a required dependency')
  const peer = manifestRecord(manifestRecord(manifest.peerDependenciesMeta)['@shaulavo/hotkeys'])
  if (!manifestRecord(manifest.peerDependencies)['@shaulavo/hotkeys'] || peer.optional !== true)
    throw new PackageSmokeError('hotkeys must be an optional peer dependency')
}

async function verifyRootIsolation(root: string, packageRoot: string): Promise<void> {
  await verifyCoreModuleGraph(packageRoot)
  await verifyHotkeysIsolation(packageRoot)
  await run(
    [
      'node',
      '--input-type=module',
      '--eval',
      `import { rejects } from 'node:assert/strict'
import * as Native from 'ghostty-webgpu'
import * as Core from 'ghostty-webgpu/core'
import * as Hotkeys from 'ghostty-webgpu/hotkeys'
if (typeof Hotkeys.attachTerminalHotkeys !== 'function' || !Hotkeys.ghosttyKeymap.mac.length) throw new Error('hotkeys subpath is unavailable')
if ('attachTerminalHotkeys' in Native || 'ghosttyKeymap' in Native || 'terminalShellKeysPack' in Native) throw new Error('main entry exports a keymap add-on')
const { Terminal } = Native
if (typeof Terminal.create !== 'function') throw new Error('root Terminal is not the native API')
if ('Terminal' in Core) throw new Error('core entry exports the DOM Terminal')
const runtime = await Core.GhosttyRuntime.create()
const terminal = runtime.createTerminal()
terminal.write('core')
terminal.dispose()
runtime.dispose()
if ('GhosttyWebGpuTerminal' in Native) throw new Error('root still exports the removed terminal name')
for (const specifier of ['ghostty-webgpu/xterm', 'ghostty-webgpu/xterm.css']) {
  await rejects(() => import(specifier), { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' })
}`,
    ],
    root,
  )
}

async function verifyBrowserConditions(root: string): Promise<ReturnType<typeof transferBytes>> {
  const browserRoot = join(root, 'browser-root.ts')
  await writeFile(browserRoot, "import { Terminal } from 'ghostty-webgpu'\nconsole.log(Terminal)\n")

  const rootBuild = await Bun.build({
    entrypoints: [browserRoot],
    format: 'esm',
    target: 'browser',
  })
  if (!rootBuild.success || rootBuild.outputs.length !== 1) {
    throw new PackageSmokeError('browser-safe root did not bundle for a browser target')
  }
  const bundle = await rootBuild.outputs[0]!.text()
  if (bundle.includes('node:')) {
    throw new PackageSmokeError('browser-safe root bundle contains a host-only dependency')
  }
  return transferBytes(new TextEncoder().encode(bundle))
}

async function verifyRelocatedInstall(packageRoot: string): Promise<void> {
  const [installed, source] = await Promise.all([realpath(packageRoot), realpath(projectRoot)])
  if (installed === source || installed.startsWith(`${source}/`)) {
    throw new PackageSmokeError('package smoke did not use its relocated install')
  }
}

async function verifyInstalledPackage(root: string, tarball: TarballMeasurement): Promise<void> {
  const packageRoot = join(root, 'node_modules/ghostty-webgpu')
  await verifyBrowserFiles(packageRoot)
  await verifyRelocatedInstall(packageRoot)
  await verifyTypes(root)
  await verifyRootIsolation(root, packageRoot)
  const javascript = await verifyBrowserConditions(root)
  await rejectPath(join(packageRoot, 'native'))
  await rejectPath(join(packageRoot, 'dist/render/shaders/background.wgsl.js'))
  await rejectPath(join(root, 'node_modules/ghostty-web'))
  await recordBrowserMeasurements(root, packageRoot, tarball, javascript)
  if (checkExamples) {
    const output = await run(['bun', join(projectRoot, 'site/scripts/setup-smoke.ts'), root], root)
    console.log(output)
  }
  await run(
    [
      'bun',
      join(projectRoot, 'scripts/browser/renderer-fallback-smoke.ts'),
      'canvas2d',
      'canvas2d-pixels',
    ],
    root,
    { env: { ...process.env, GHOSTTY_PACKAGE_ROOT: packageRoot } },
  )
  console.log(
    'Packed browser imports, types, bundling, all four WASM assets and both Canvas2D paint modes verified',
  )
}

async function recordBrowserMeasurements(
  root: string,
  packageRoot: string,
  tarball: TarballMeasurement,
  javascript: ReturnType<typeof transferBytes>,
): Promise<void> {
  const wasm = []
  for (const file of [
    'ghostty-vt.wasm',
    'bridge.wasm',
    'canvas-compose.wasm',
    'canvas-compose-scalar.wasm',
  ]) {
    wasm.push({
      file,
      ...transferBytes(new Uint8Array(await Bun.file(join(packageRoot, file)).arrayBuffer())),
    })
  }
  const evidence = {
    tarball,
    installed: {
      packageBytes: await installedBytes(packageRoot),
      includingDependenciesBytes: await installedBytes(join(root, 'node_modules')),
    },
    transfer: {
      javascript,
      wasm,
      method:
        'Unminified Bun browser bundle of the native constructor; each WASM asset compressed separately. HTTP overhead excluded.',
    },
  }
  const output = join(projectRoot, '.artifacts/package-browser.json')
  await mkdir(dirname(output), { recursive: true })
  await writeFile(output, JSON.stringify(evidence, null, 2) + '\n')
  console.log(`Package measurements: ${output}`)
}

function suppliedTarball(argv: readonly string[]): string | undefined {
  if (argv.length === 0) return undefined
  if (argv.length !== 2 || argv[0] !== '--tarball' || !argv[1]) {
    throw new PackageSmokeError(
      'usage: bun scripts/release/package-smoke.ts [--tarball /absolute/file.tgz]',
    )
  }
  if (!isAbsolute(argv[1])) throw new PackageSmokeError('--tarball must be an absolute path')
  return argv[1]
}

function manifestRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new PackageSmokeError('package manifest fields must be objects')
  }
  return Object.fromEntries(Object.entries(value))
}

function catalogRange(manifest: Record<string, unknown>, name: string, range: unknown): unknown {
  if (typeof range !== 'string' || !range.startsWith('catalog:')) return range
  const workspaces = manifestRecord(manifest.workspaces)
  const alias = range.slice('catalog:'.length)
  const catalog = manifestRecord(
    alias ? manifestRecord(workspaces.catalogs)[alias] : workspaces.catalog,
  )
  const resolved = catalog[name]
  if (typeof resolved !== 'string') {
    throw new PackageSmokeError(`family catalog dependency is missing: ${name}`)
  }
  return resolved
}

function packedManifest(value: unknown): Record<string, unknown> {
  const manifest = manifestRecord(value)
  for (const section of [
    'dependencies',
    'optionalDependencies',
    'peerDependencies',
    'devDependencies',
  ]) {
    if (!(section in manifest)) continue
    manifest[section] = Object.fromEntries(
      Object.entries(manifestRecord(manifest[section])).map(([name, range]) => [
        name,
        catalogRange(manifest, name, range),
      ]),
    )
  }
  return manifest
}

export async function createTarball(workspace: string, sourceRoot: string): Promise<string> {
  await run(['bun', 'run', 'prepack'], sourceRoot)
  const manifest = packedManifest(
    JSON.parse(await readFile(join(sourceRoot, 'package.json'), 'utf8')),
  )
  const files = manifest.files
  if (!Array.isArray(files))
    throw new PackageSmokeError('package manifest must declare its published files')
  const stage = join(workspace, 'package')
  const packRoot = join(workspace, 'pack')
  await mkdir(stage)
  await mkdir(packRoot)
  for (const file of files) {
    if (typeof file !== 'string' || isAbsolute(file) || file.split('/').includes('..')) {
      throw new PackageSmokeError('published file must name a path inside the package')
    }
    const source = join(sourceRoot, file)
    await requirePath(source)
    await cp(source, join(stage, file), { recursive: true, preserveTimestamps: true })
  }
  await writeFile(join(stage, 'package.json'), JSON.stringify(manifest, null, 2) + '\n')
  const packOutput = await run(
    [
      'npm',
      'pack',
      '--silent',
      '--dry-run=false',
      '--ignore-scripts',
      '--pack-destination',
      packRoot,
    ],
    stage,
  )
  return join(packRoot, readPackFilename(packOutput))
}

async function main(): Promise<void> {
  const input = suppliedTarball(process.argv.slice(2))
  const workspace = await mkdtemp(join(tmpdir(), 'ghostty-webgpu-package-'))
  try {
    const consumerRoot = join(workspace, 'consumer')
    await mkdir(consumerRoot)
    await writeConsumerFiles(consumerRoot)
    const tarball = input ?? (await createTarball(workspace, projectRoot))
    const measurement = await measureTarball(tarball)
    await run(
      [
        'npm',
        'install',
        '--dry-run=false',
        '--ignore-scripts',
        '--no-audit',
        '--no-fund',
        '--prefer-offline',
        tarball,
      ],
      consumerRoot,
    )
    await installTestTools(workspace)
    await verifyInstalledPackage(consumerRoot, measurement)
    if (input && (await measureTarball(input)).sha256 !== measurement.sha256) {
      throw new PackageSmokeError('supplied tarball changed during verification')
    }
    console.log(`Verified packed consumer ${measurement.sha256}`)
  } finally {
    await rm(workspace, { force: true, recursive: true })
  }
}

if (import.meta.main) await main()
