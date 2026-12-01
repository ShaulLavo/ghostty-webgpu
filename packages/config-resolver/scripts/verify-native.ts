import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  copyFileSync,
  cpSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  hostSupportsCompatibility,
  selectResolverTarget,
  type NativeResolverTarget,
} from '../src/host-compat.js'
import {
  loadVerifiedResolverBundle,
  NATIVE_EXECUTABLE_PATH,
  NATIVE_RESOURCES_ROOT,
} from '../src/manifest.js'
import { parseCanonicalNativePayload } from '../src/schema.js'
import type { NativeColor, NativeProfile, NativeResolverPayload, NativeRgb } from '../src/types.js'
import { expectedNoBundleReason, packAndInspectPackage } from './package-smoke.mjs'

const OUTPUT_LIMIT = 128 * 1024
const PALETTE_SHA256 = '3924d9bb39f6716d63524fb520f2100c5e93c52708967ecf5bc7e648cab0fa65'
const SENTINELS = [
  'PLAN065_PATH_SENTINEL',
  'PLAN065_SECRET_SENTINEL',
  'PLAN065_THEME_SENTINEL',
  'PLAN065_DIAGNOSTIC_SENTINEL',
] as const
const DARWIN_SYSTEM_PREFIXES = [
  '/usr/lib/',
  '/System/Library/Frameworks/',
  '/System/Library/PrivateFrameworks/',
] as const

interface FixtureRoot {
  readonly cache: string
  readonly config: string
  readonly home: string
  readonly path: string
  readonly temporary: string
}

interface DefaultLocation {
  readonly expected: NativeRgb
  readonly fixture: string
  readonly id: 'app-current' | 'app-legacy' | 'xdg-current' | 'xdg-legacy'
  readonly path: string
}

const packageDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const fixtureDir = join(packageDir, 'native', 'fixtures')

async function main(): Promise<void> {
  const target = selectResolverTarget(process.platform, process.arch)
  if (!target) throw new Error(`Unsupported host platform: ${process.platform}-${process.arch}`)

  const distManifestUrl = pathToFileURL(join(packageDir, 'dist', 'manifest.js')).href
  const bundle = await loadVerifiedResolverBundle(target, distManifestUrl)
  assert(
    hostSupportsCompatibility(bundle.compatibility),
    'Host does not satisfy bundle compatibility',
  )

  const workRoot = mkdtempSync(join(tmpdir(), 'ghostty-config-resolver-verify-'))
  try {
    const relocated = relocateBundle(workRoot, bundle.cwd)
    assertRelocationIndependence(bundle.cwd, relocated.helper)
    const inspection = inspectBinaryAndLinkage(relocated.helper, target)
    const fixtureSummary = runBehavioralFixtures(
      workRoot,
      relocated.helper,
      relocated.resources,
      target,
    )
    await runRelocatedInstalledJsChecks(workRoot, target, bundle.cwd)
    console.log(
      JSON.stringify(
        {
          binaryBytes: statSync(bundle.executable).size,
          fixtures: fixtureSummary,
          inspection,
          installedJsRuntimes: ['node', 'bun'],
          target,
        },
        null,
        2,
      ),
    )
  } finally {
    rmSync(workRoot, { force: true, recursive: true })
  }
}

function relocateBundle(
  workRoot: string,
  sourceBundleRoot: string,
): { readonly helper: string; readonly resources: string; readonly root: string } {
  const root = join(workRoot, 'relocated', 'bundle')
  cpSync(sourceBundleRoot, root, { recursive: true })
  const helper = join(root, NATIVE_EXECUTABLE_PATH)
  chmodSync(helper, 0o755)
  return { helper, resources: join(root, NATIVE_RESOURCES_ROOT), root }
}

function assertRelocationIndependence(originalRoot: string, relocatedHelper: string): void {
  const bytes = readFileSync(relocatedHelper)
  if (bytes.includes(Buffer.from(originalRoot))) {
    throw new Error('Built helper embeds its original build directory path')
  }
}

function inspectBinaryAndLinkage(
  helper: string,
  target: NativeResolverTarget,
): Readonly<Record<string, unknown>> {
  const fileOutput = runFixed('file', ['-b', helper]).trim()
  assertFileFormat(fileOutput, target)
  const binary = readFileSync(helper)
  if (target.startsWith('linux-')) {
    return inspectLinuxBinary(helper, binary, target, fileOutput)
  }
  return inspectDarwinBinary(helper, binary, target, fileOutput)
}

function assertFileFormat(output: string, target: NativeResolverTarget): void {
  if (target === 'linux-x64' && output.includes('ELF 64-bit LSB') && output.includes('x86-64')) {
    return
  }
  if (
    target === 'linux-arm64' &&
    output.includes('ELF 64-bit LSB') &&
    output.includes('ARM aarch64')
  ) {
    return
  }
  if (target === 'darwin-arm64' && output.includes('Mach-O 64-bit') && output.includes('arm64')) {
    return
  }
  if (target === 'darwin-x64' && output.includes('Mach-O 64-bit') && output.includes('x86_64')) {
    return
  }
  throw new Error(`Unexpected file(1) output for ${target}: ${output}`)
}

function inspectLinuxBinary(
  helper: string,
  binary: Buffer,
  target: NativeResolverTarget,
  fileOutput: string,
): Readonly<Record<string, unknown>> {
  assert(binary.length >= 64, 'ELF header is truncated')
  assert(binary.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46])), 'ELF magic mismatch')
  const expectedMachine = target === 'linux-arm64' ? 183 : 62
  assert.equal(binary.readUInt16LE(18), expectedMachine, 'ELF machine mismatch')

  const programHeaders = runFixed('readelf', ['-l', helper])
  assert(!/\bINTERP\b/.test(programHeaders), 'Linux binary must not have a PT_INTERP header')
  const dynamicSection = runFixed('readelf', ['-d', helper])
  assert(!dynamicSection.includes('(NEEDED)'), 'Linux binary must not have NEEDED libraries')
  return {
    file: fileOutput,
    readelfDynamicNeeded: 0,
    readelfProgramInterp: 0,
  }
}

function inspectDarwinBinary(
  helper: string,
  binary: Buffer,
  target: NativeResolverTarget,
  fileOutput: string,
): Readonly<Record<string, unknown>> {
  assert(binary.length >= 32 && binary.readUInt32LE(0) === 0xfeedfacf, 'Mach-O header mismatch')
  const expectedCpu = target === 'darwin-arm64' ? 0x0100000c : 0x01000007
  assert.equal(binary.readUInt32LE(4), expectedCpu, 'Mach-O CPU mismatch')

  const loadCommands = runFixed('otool', ['-l', helper])
  const minosMatches = Array.from(loadCommands.matchAll(/^\s*minos\s+(\S+)\s*$/gm), (m) => m[1])
  assert(minosMatches.length >= 1, 'Mach-O binary is missing minos deployment target')
  for (const version of minosMatches) {
    assert.equal(version, '13.0', `Expected exact minos 13.0, got ${version}`)
  }

  const dependenciesOutput = runFixed('otool', ['-L', helper])
  const dependencies = dependenciesOutput
    .trim()
    .split('\n')
    .slice(1)
    .map((line) => line.trim().split(/\s+\(/, 1)[0] ?? '')
  for (const dep of dependencies) {
    assert(
      DARWIN_SYSTEM_PREFIXES.some((prefix) => dep.startsWith(prefix)),
      `Non-system macOS dynamic dependency: ${dep}`,
    )
  }
  return {
    file: fileOutput,
    minos: '13.0',
    otoolDependencies: dependencies,
  }
}

function runBehavioralFixtures(
  workRoot: string,
  helper: string,
  resources: string,
  target: NativeResolverTarget,
): Readonly<Record<string, number>> {
  testAbsent(workRoot, helper, resources)
  const precedenceCases = testPrecedence(workRoot, helper, resources, target)
  testIncludeGraph(workRoot, helper, resources)
  testDualProfile(workRoot, helper, resources)
  testVisualProjection(workRoot, helper, resources)
  testFileTheme(workRoot, helper, resources)
  testSurfaceVariants(workRoot, helper, resources)
  testFailureProtocol(workRoot, helper, resources)
  return { precedenceCases, totalSuites: 8 }
}

function testAbsent(workRoot: string, helper: string, resources: string): void {
  const root = createFixtureRoot(workRoot)
  const before = snapshotRoots(root)
  const result = spawnHelper(helper, [], resources, root)
  assert.equal(snapshotRoots(root), before, 'Absent fixture mutated disk')
  assert.equal(result.status, 20, 'Absent config must exit 20')
  assert.equal(result.stdout.length, 0)
  assert.equal(result.stderr.length, 0)
}

function testPrecedence(
  workRoot: string,
  helper: string,
  resources: string,
  target: NativeResolverTarget,
): number {
  const probeRoot = createFixtureRoot(workRoot)
  const ids = defaultLocations(probeRoot, target).map((entry) => entry.id)
  for (const id of ids) {
    const root = createFixtureRoot(workRoot)
    const location = defaultLocations(root, target).find((item) => item.id === id)
    assert(location, `Missing default location ${id}`)
    installFile(location.fixture, location.path)
    const profile = runFixtureHelper(helper, resources, root).profiles.light
    assert.deepEqual(profile.background, location.expected)
  }

  const xdgRoot = createFixtureRoot(workRoot)
  for (const loc of defaultLocations(xdgRoot, target).filter((item) =>
    item.id.startsWith('xdg-'),
  )) {
    installFile(loc.fixture, loc.path)
  }
  assert.deepEqual(
    runFixtureHelper(helper, resources, xdgRoot).profiles.light.background,
    rgb(34, 34, 34),
  )

  if (!target.startsWith('darwin-')) return ids.length + 1
  const allRoot = createFixtureRoot(workRoot)
  for (const loc of defaultLocations(allRoot, target)) installFile(loc.fixture, loc.path)
  assert.deepEqual(
    runFixtureHelper(helper, resources, allRoot).profiles.light.background,
    rgb(68, 68, 68),
  )
  return ids.length + 2
}

function testIncludeGraph(workRoot: string, helper: string, resources: string): void {
  const root = createFixtureRoot(workRoot)
  installTree(join(fixtureDir, 'include-graph'), currentXdgPath(root))
  const result = runFixtureHelper(helper, resources, root)
  assert.equal(result.diagnosticCount, 3)
  assert.deepEqual(result.profiles.light.background, rgb(85, 85, 85))
  assert.deepEqual(result.profiles.light.foreground, rgb(1, 2, 3))
}

function testDualProfile(workRoot: string, helper: string, resources: string): void {
  const root = createFixtureRoot(workRoot)
  installTree(join(fixtureDir, 'dual-profile'), currentXdgPath(root))
  const { dark, light } = runFixtureHelper(helper, resources, root).profiles
  assert.deepEqual(light.background, rgb(247, 247, 247))
  assert.deepEqual(light.foreground, rgb(74, 69, 67))
  assert.deepEqual(colorRgb(light.cursorText), rgb(247, 247, 247))
  assert.deepEqual(light.palette[0], rgb(9, 3, 0))
  assert.deepEqual(light.palette[15], rgb(247, 247, 247))
  assert.deepEqual(dark.background, rgb(33, 33, 33))
  assert.deepEqual(dark.foreground, rgb(208, 208, 208))
  assert.deepEqual(colorRgb(dark.cursorText), rgb(21, 21, 21))
  assert.deepEqual(dark.palette[0], rgb(21, 21, 21))
  assert.deepEqual(dark.palette[6], rgb(125, 214, 207))
  assertSurface(light, 0.9, false, { kind: 'radius', value: 20 })
  assertSurface(dark, 0.9, false, { kind: 'radius', value: 20 })
}

function testVisualProjection(workRoot: string, helper: string, resources: string): void {
  const root = createFixtureRoot(workRoot)
  installTree(join(fixtureDir, 'visual'), currentXdgPath(root))
  const { dark, light } = runFixtureHelper(helper, resources, root).profiles
  assert.deepEqual(light, dark)
  assert.deepEqual(light.background, rgb(16, 32, 48))
  assert.deepEqual(light.foreground, rgb(255, 215, 0))
  assert.equal(light.cursorColor.kind, 'cell-foreground')
  assert.equal(light.cursorText.kind, 'cell-background')
  assert.equal(light.selectionBackground.kind, 'cell-foreground')
  assert.equal(light.selectionForeground.kind, 'cell-background')
  assert.equal(light.minimumContrast, 4.5)
  assert.equal(light.windowColorspace, 'display-p3')
  assertSurface(light, 0.75, true, { kind: 'radius', value: 20 })
  assert.deepEqual(light.palette[1], rgb(1, 2, 3))
  assert.deepEqual(light.palette[42], rgb(18, 52, 86))
  assert.equal(paletteSha256(light.palette), PALETTE_SHA256)
}

function testFileTheme(workRoot: string, helper: string, resources: string): void {
  const root = createFixtureRoot(workRoot)
  installTree(join(fixtureDir, 'file-theme'), currentXdgPath(root))
  installFile(
    join(fixtureDir, 'file-theme', 'themes', 'PLAN065_THEME_SENTINEL'),
    join(root.config, 'ghostty', 'themes', 'PLAN065_THEME_SENTINEL'),
  )
  const profile = runFixtureHelper(helper, resources, root).profiles.light
  assert.deepEqual(profile.background, rgb(18, 58, 188))
  assert.deepEqual(profile.foreground, rgb(254, 220, 186))
  assert.equal(profile.cursorText.kind, 'cell-background')
}

function testSurfaceVariants(workRoot: string, helper: string, resources: string): void {
  const blurCases = [
    ['macos-glass-clear.ghostty', { kind: 'macos-glass', variant: 'clear' }],
    ['macos-glass-regular.ghostty', { kind: 'macos-glass', variant: 'regular' }],
    ['no-blur.ghostty', { kind: 'none' }],
  ] as const
  for (const [fixture, expected] of blurCases) {
    const root = createFixtureRoot(workRoot)
    installFile(join(fixtureDir, 'surface', fixture), currentXdgPath(root))
    const profile = runFixtureHelper(helper, resources, root).profiles.light
    assert.deepEqual(profile.surface.backgroundBlur, expected)
  }

  const floatCases = [
    ['opacity-scientific.ghostty', 0.0000001],
    ['opacity-decimal-boundary.ghostty', 0.000001],
  ] as const
  for (const [fixture, expected] of floatCases) {
    const root = createFixtureRoot(workRoot)
    installFile(join(fixtureDir, 'surface', fixture), currentXdgPath(root))
    const profile = runFixtureHelper(helper, resources, root).profiles.light
    assert.equal(profile.surface.backgroundOpacity, expected)
  }
}

function testFailureProtocol(workRoot: string, helper: string, resources: string): void {
  const root = createFixtureRoot(workRoot)
  const result = spawnHelper(helper, ['unexpected-argument'], resources, root)
  assert.equal(result.status, 21)
  assert.equal(result.stdout.length, 0)
  assert.equal(result.stderr.length, 0)
}

async function runRelocatedInstalledJsChecks(
  workRoot: string,
  target: NativeResolverTarget,
  sourceTargetBundle: string,
): Promise<void> {
  const packWork = join(workRoot, 'installed-js')
  mkdirSync(packWork, { recursive: true })
  const { extractedRoot } = await packAndInspectPackage(packageDir, packWork)
  const consumerDir = join(packWork, 'consumer')
  const installedPackageDir = join(
    consumerDir,
    'node_modules',
    '@ghostty-webgpu',
    'config-resolver',
  )
  mkdirSync(dirname(installedPackageDir), { recursive: true })
  cpSync(extractedRoot, installedPackageDir, { recursive: true })
  writeFileSync(
    join(consumerDir, 'package.json'),
    JSON.stringify({ name: 'installed-js-verify', private: true, type: 'module' }),
  )

  const probeFile = join(consumerDir, 'probe.mjs')
  writeFileSync(
    probeFile,
    [
      "import { resolveGhosttyConfigAppearance } from '@ghostty-webgpu/config-resolver'",
      'const result = await resolveGhosttyConfigAppearance()',
      'process.stdout.write(JSON.stringify(result))',
    ].join('\n'),
  )

  for (const runtime of ['node', 'bun'] as const) {
    const emptyRoot = createFixtureRoot(workRoot)
    const beforeStage = runJsProbe(runtime, probeFile, consumerDir, emptyRoot)
    assert.deepEqual(beforeStage, {
      reason: expectedNoBundleReason(process.platform, process.arch),
      status: 'unavailable',
    })
  }

  const stagedTargetDir = join(installedPackageDir, '.native', target)
  mkdirSync(dirname(stagedTargetDir), { recursive: true })
  cpSync(sourceTargetBundle, stagedTargetDir, { recursive: true })
  chmodSync(join(stagedTargetDir, NATIVE_EXECUTABLE_PATH), 0o755)
  chmodSync(join(stagedTargetDir, 'manifest.json'), 0o644)

  for (const runtime of ['node', 'bun'] as const) {
    verifyInstalledDualProfile(runtime, probeFile, consumerDir, workRoot)
    verifyInstalledMissingConfig(runtime, probeFile, consumerDir, workRoot)
    verifyInstalledDiagnosticConfig(runtime, probeFile, consumerDir, workRoot)
  }
}

function verifyInstalledDualProfile(
  runtime: 'bun' | 'node',
  probeFile: string,
  consumerDir: string,
  workRoot: string,
): void {
  const root = createFixtureRoot(workRoot)
  installFile(join(fixtureDir, 'dual-profile', 'config.ghostty'), currentXdgPath(root))
  const raw = runJsProbeRaw(runtime, probeFile, consumerDir, root)
  assertNoSentinels(raw)
  const result = JSON.parse(raw) as {
    readonly status: string
    readonly appearance?: {
      readonly profiles: {
        readonly dark: { readonly theme: { readonly background: NativeRgb } }
        readonly light: { readonly theme: { readonly background: NativeRgb } }
      }
    }
  }
  assert.equal(result.status, 'ready', `${runtime} dual-profile must resolve ready`)
  assert.deepEqual(result.appearance?.profiles.dark.theme.background, rgb(33, 33, 33))
  assert.deepEqual(result.appearance?.profiles.light.theme.background, rgb(247, 247, 247))
}

function verifyInstalledMissingConfig(
  runtime: 'bun' | 'node',
  probeFile: string,
  consumerDir: string,
  workRoot: string,
): void {
  const root = createFixtureRoot(workRoot)
  const before = snapshotRoots(root)
  const result = runJsProbe(runtime, probeFile, consumerDir, root)
  assert.equal(snapshotRoots(root), before, `${runtime} missing-config must not write to disk`)
  assert.deepEqual(result, { reason: 'config-not-found', status: 'unavailable' })
}

function verifyInstalledDiagnosticConfig(
  runtime: 'bun' | 'node',
  probeFile: string,
  consumerDir: string,
  workRoot: string,
): void {
  const root = createFixtureRoot(workRoot)
  const configPath = currentXdgPath(root)
  mkdirSync(dirname(configPath), { recursive: true })
  writeFileSync(
    configPath,
    'background = #112233\nPLAN065_DIAGNOSTIC_SENTINEL = PLAN065_SECRET_SENTINEL\n',
  )
  const raw = runJsProbeRaw(runtime, probeFile, consumerDir, root)
  assertNoSentinels(raw)
  const result = JSON.parse(raw) as {
    readonly status: string
    readonly appearance?: { readonly diagnosticCount: number }
  }
  assert.equal(result.status, 'ready')
  assert((result.appearance?.diagnosticCount ?? 0) >= 1)
}

function runJsProbe(
  runtime: 'bun' | 'node',
  probeFile: string,
  cwd: string,
  root: FixtureRoot,
): unknown {
  return JSON.parse(runJsProbeRaw(runtime, probeFile, cwd, root))
}

function runJsProbeRaw(
  runtime: 'bun' | 'node',
  probeFile: string,
  cwd: string,
  root: FixtureRoot,
): string {
  const result = spawnSync(runtime, [probeFile], {
    cwd,
    encoding: 'utf8',
    env: {
      BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0',
      CFFIXED_USER_HOME: root.home,
      HOME: root.home,
      LANG: 'C.UTF-8',
      LC_ALL: 'C.UTF-8',
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      TMPDIR: root.temporary,
      XDG_CONFIG_HOME: root.config,
    },
    maxBuffer: OUTPUT_LIMIT,
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 15_000,
  })
  assert.equal(result.status, 0, `${runtime} probe failed: ${result.stderr}`)
  assert.equal(result.stderr, '', `${runtime} probe emitted stderr`)
  return result.stdout
}

function runFixtureHelper(
  helper: string,
  resources: string,
  root: FixtureRoot,
): NativeResolverPayload {
  const before = snapshotRoots(root)
  const result = spawnHelper(helper, [], resources, root)
  assert.equal(snapshotRoots(root), before, 'Helper mutated fixture directory')
  assert.equal(result.status, 0, 'Helper exited non-zero on fixture')
  assert.equal(result.stderr.length, 0, 'Helper emitted stderr on fixture')
  assertNoSentinels(result.stdout.toString('utf8'))
  return parseCanonicalNativePayload(result.stdout)
}

function spawnHelper(
  helper: string,
  argv: readonly string[],
  resources: string,
  root: FixtureRoot,
) {
  return spawnSync(helper, argv, {
    cwd: root.path,
    encoding: 'buffer',
    env: {
      CFFIXED_USER_HOME: root.home,
      GHOSTTY_RESOURCES_DIR: resources,
      HOME: root.home,
      LANG: 'C.UTF-8',
      LC_ALL: 'C.UTF-8',
      PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
      TMPDIR: root.temporary,
      XDG_CACHE_HOME: root.cache,
      XDG_CONFIG_HOME: root.config,
    },
    maxBuffer: OUTPUT_LIMIT,
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 15_000,
  })
}

function createFixtureRoot(workRoot: string): FixtureRoot {
  const path = mkdtempSync(join(workRoot, 'fixture-'))
  const root: FixtureRoot = {
    cache: join(path, 'cache'),
    config: join(path, 'config'),
    home: join(path, 'home'),
    path,
    temporary: join(path, 'tmp'),
  }
  for (const dir of [root.home, root.config, root.cache, root.temporary]) {
    mkdirSync(dir, { recursive: true })
  }
  return root
}

function defaultLocations(
  root: FixtureRoot,
  target: NativeResolverTarget,
): readonly DefaultLocation[] {
  const locations: DefaultLocation[] = [
    {
      expected: rgb(17, 17, 17),
      fixture: join(fixtureDir, 'precedence', 'xdg-legacy.ghostty'),
      id: 'xdg-legacy',
      path: join(root.config, 'ghostty', 'config'),
    },
    {
      expected: rgb(34, 34, 34),
      fixture: join(fixtureDir, 'precedence', 'xdg-current.ghostty'),
      id: 'xdg-current',
      path: join(root.config, 'ghostty', 'config.ghostty'),
    },
  ]
  if (!target.startsWith('darwin-')) return locations
  const appSupport = join(root.home, 'Library', 'Application Support', 'com.mitchellh.ghostty')
  return locations.concat([
    {
      expected: rgb(51, 51, 51),
      fixture: join(fixtureDir, 'precedence', 'app-legacy.ghostty'),
      id: 'app-legacy',
      path: join(appSupport, 'config'),
    },
    {
      expected: rgb(68, 68, 68),
      fixture: join(fixtureDir, 'precedence', 'app-current.ghostty'),
      id: 'app-current',
      path: join(appSupport, 'config.ghostty'),
    },
  ])
}

function currentXdgPath(root: FixtureRoot): string {
  return join(root.config, 'ghostty', 'config.ghostty')
}

function installFile(source: string, destination: string): void {
  mkdirSync(dirname(destination), { recursive: true })
  copyFileSync(source, destination)
}

function installTree(source: string, configTarget: string): void {
  const targetDir = dirname(configTarget)
  mkdirSync(targetDir, { recursive: true })
  for (const entry of readdirSync(source)) {
    if (entry === 'themes') continue
    cpSync(join(source, entry), join(targetDir, entry), { recursive: true })
  }
}

function snapshotRoots(root: FixtureRoot): string {
  const entries: string[] = []
  for (const base of [root.home, root.config, root.cache, root.temporary]) {
    collectSnapshot(base, base, entries)
  }
  return entries.sort().join('\n')
}

function collectSnapshot(base: string, current: string, entries: string[]): void {
  for (const name of readdirSync(current).sort()) {
    const full = join(current, name)
    const st = lstatSync(full)
    entries.push(`${full.slice(base.length)}:${st.mode}:${st.size}`)
    if (st.isDirectory()) collectSnapshot(base, full, entries)
  }
}

function runFixed(command: string, argv: readonly string[]): string {
  const result = spawnSync(command, argv, {
    encoding: 'utf8',
    env: { LANG: 'C', LC_ALL: 'C', PATH: '/usr/bin:/bin:/usr/sbin:/sbin' },
    maxBuffer: 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  assert.equal(result.status, 0, `${command} ${argv.join(' ')} failed: ${result.stderr}`)
  return result.stdout
}

function assertNoSentinels(text: string): void {
  for (const sentinel of SENTINELS) {
    assert(!text.includes(sentinel), `Leaked privacy sentinel: ${sentinel}`)
  }
}

function colorRgb(color: NativeColor): NativeRgb {
  assert.equal(color.kind, 'rgb', 'Expected explicit RGB color')
  return color.value
}

function assertSurface(
  profile: NativeProfile,
  opacity: number,
  cells: boolean,
  blur: NativeProfile['surface']['backgroundBlur'],
): void {
  assert.equal(profile.surface.backgroundOpacity, opacity)
  assert.equal(profile.surface.backgroundOpacityCells, cells)
  assert.deepEqual(profile.surface.backgroundBlur, blur)
}

function paletteSha256(palette: readonly NativeRgb[]): string {
  const bytes = Buffer.from(palette.flatMap((color) => [color.r, color.g, color.b]))
  return createHash('sha256').update(bytes).digest('hex')
}

function rgb(r: number, g: number, b: number): NativeRgb {
  return { b, g, r }
}

await main()
