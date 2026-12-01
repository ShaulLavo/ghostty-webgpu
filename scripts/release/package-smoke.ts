import { createHash } from 'node:crypto'
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  openSync,
  readSync,
  type BigIntStats,
} from 'node:fs'
import { access, cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { installedBytes, transferBytes } from './package-measurements'

const projectRoot = join(import.meta.dirname, '../..')
const maximumTarballBytes = 22 * 1024 * 1024

class PackageSmokeError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PackageSmokeError'
  }
}

interface RunOptions {
  readonly env?: NodeJS.ProcessEnv
}

interface FileState {
  readonly ctimeNs: bigint
  readonly dev: bigint
  readonly ino: bigint
  readonly mode: bigint
  readonly mtimeNs: bigint
  readonly size: bigint
}

interface OpenFileSnapshot {
  readonly descriptor: number
  readonly path: string
  readonly sha256: string
  readonly state: FileState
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

function openFileSnapshot(path: string, maximumBytes: number): OpenFileSnapshot {
  let descriptor: number
  try {
    descriptor = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  } catch {
    throw new PackageSmokeError('tarball must name a readable regular file')
  }
  try {
    const before = fstatSync(descriptor, { bigint: true })
    validateSnapshotFile(before, maximumBytes)
    const bytes = readDescriptor(descriptor, Number(before.size))
    const after = fstatSync(descriptor, { bigint: true })
    if (!sameStats(before, after) || BigInt(bytes.length) !== after.size) {
      throw new PackageSmokeError('tarball changed while its identity was recorded')
    }
    return {
      descriptor,
      path,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      state: fileState(after),
    }
  } catch (error) {
    closeSync(descriptor)
    throw error
  }
}

function assertOpenFileUnchanged(snapshot: OpenFileSnapshot, maximumBytes: number): void {
  const heldBefore = fstatSync(snapshot.descriptor, { bigint: true })
  validateSnapshotFile(heldBefore, maximumBytes)
  const heldBytes = readDescriptor(snapshot.descriptor, Number(heldBefore.size))
  const heldAfter = fstatSync(snapshot.descriptor, { bigint: true })
  const heldHash = createHash('sha256').update(heldBytes).digest('hex')
  if (!sameStats(heldBefore, heldAfter) || !sameState(snapshot.state, fileState(heldAfter))) {
    throw new PackageSmokeError('supplied tarball metadata changed during verification')
  }
  if (heldHash !== snapshot.sha256) {
    throw new PackageSmokeError('supplied tarball bytes changed during verification')
  }

  const current = openFileSnapshot(snapshot.path, maximumBytes)
  try {
    if (!sameState(snapshot.state, current.state) || snapshot.sha256 !== current.sha256) {
      throw new PackageSmokeError('supplied tarball path changed during verification')
    }
  } finally {
    closeSync(current.descriptor)
  }
}

function readDescriptor(descriptor: number, bytes: number): Buffer {
  const result = Buffer.alloc(bytes)
  let offset = 0
  while (offset < bytes) {
    const count = readSync(descriptor, result, offset, bytes - offset, offset)
    if (count === 0) throw new PackageSmokeError('tarball was truncated while it was read')
    offset += count
  }
  const overflow = Buffer.alloc(1)
  if (readSync(descriptor, overflow, 0, 1, bytes) !== 0) {
    throw new PackageSmokeError('tarball grew while it was read')
  }
  return result
}

function validateSnapshotFile(stats: BigIntStats, maximumBytes: number): void {
  if (!stats.isFile()) throw new PackageSmokeError('tarball is not a regular file')
  if (stats.size < 1n || stats.size > BigInt(maximumBytes)) {
    throw new PackageSmokeError('tarball exceeds its byte bound')
  }
}

function fileState(stats: BigIntStats): FileState {
  return {
    ctimeNs: stats.ctimeNs,
    dev: stats.dev,
    ino: stats.ino,
    mode: stats.mode,
    mtimeNs: stats.mtimeNs,
    size: stats.size,
  }
}

function sameStats(left: BigIntStats, right: BigIntStats): boolean {
  return sameState(fileState(left), fileState(right))
}

function sameState(left: FileState, right: FileState): boolean {
  return (
    left.ctimeNs === right.ctimeNs &&
    left.dev === right.dev &&
    left.ino === right.ino &&
    left.mode === right.mode &&
    left.mtimeNs === right.mtimeNs &&
    left.size === right.size
  )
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
    'ghostty-vt.wasm',
    'bridge.wasm',
    'canvas-compose.wasm',
    'canvas-compose-scalar.wasm',
  ]) {
    await requirePath(join(packageRoot, path))
  }
}

async function verifyTypes(root: string): Promise<void> {
  const compilerRoot = join(dirname(root), 'legacy-compiler')
  await mkdir(compilerRoot)
  await writeFile(
    join(compilerRoot, 'package.json'),
    JSON.stringify({
      private: true,
      devDependencies: { '@types/node': '26.6.3', typescript: '5.9.3' },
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
    compilerRoot,
  )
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

async function verifyInstalledPackage(root: string, tarball: string): Promise<void> {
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
  tarball: string,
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
    tarball: {
      bytes: Bun.file(tarball).size,
      sha256: createHash('sha256')
        .update(new Uint8Array(await Bun.file(tarball).arrayBuffer()))
        .digest('hex'),
    },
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

async function suppliedTarball(argv: readonly string[]): Promise<string | undefined> {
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
    if (!existsSync(source)) continue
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
  const input = await suppliedTarball(process.argv.slice(2))
  const snapshot = input ? openFileSnapshot(input, maximumTarballBytes) : undefined
  let workspace: string | undefined
  let failure: unknown
  let verified = ''
  try {
    workspace = await mkdtemp(join(tmpdir(), 'ghostty-webgpu-package-'))
    const consumerRoot = join(workspace, 'consumer')
    await mkdir(consumerRoot)
    await writeConsumerFiles(consumerRoot)
    const tarball = input ?? (await createTarball(workspace, projectRoot))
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
    await verifyInstalledPackage(consumerRoot, tarball)
    verified = input ? snapshot!.sha256 : (tarball.split('/').at(-1) ?? '')
  } catch (error) {
    failure = error
  } finally {
    if (snapshot) {
      try {
        assertOpenFileUnchanged(snapshot, maximumTarballBytes)
      } catch (error) {
        failure = error
      } finally {
        closeSync(snapshot.descriptor)
      }
    }
    if (workspace) await rm(workspace, { force: true, recursive: true })
  }
  if (failure) throw failure
  console.log(`Verified packed consumer ${verified}`)
}

if (import.meta.main) await main()
