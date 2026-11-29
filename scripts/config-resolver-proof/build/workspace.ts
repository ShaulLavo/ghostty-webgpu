import { spawnSync } from 'node:child_process'
import { lstatSync, mkdirSync, readlinkSync, realpathSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import {
  PROOF_SOURCE_DATE_EPOCH,
  PROOF_TARGETS,
  type OfficialDownloadAcquisition,
  type ProofTarget,
  type ProofTargetRecipe,
} from '../proof-contract'
import {
  assertIdentity,
  BuildFailure,
  fileIdentity,
  lstatExists,
  type FileIdentity,
} from './identity'

export type RecipeSnapshot = {
  readonly target: ProofTargetRecipe
  readonly sha256: string
}

export type BuildDialect = {
  readonly kind: 'native' | 'proof'
  readonly root: string
  readonly scriptDir: string
  readonly executable: string
  readonly targetConfig: (target: ProofTarget) => BuildTarget
  readonly loadRecipe: (target: ProofTarget) => RecipeSnapshot
  readonly projectLinkPlan: (argv: readonly string[], target: ProofTarget) => readonly string[]
  readonly normalizeGeneratedInput?: (path: string, target: ProofTarget) => void
  readonly inspectBundle?: (
    helper: string,
    target: ProofTarget,
    linkArgv: readonly string[],
  ) => void
}

type BuildTarget = {
  readonly targetTriple: string
  readonly zigArchive: OfficialDownloadAcquisition
}

export type BuildArguments = {
  readonly mode: 'build' | 'inventory'
  readonly target: ProofTarget
  readonly upstream: string
  readonly zig: string
  readonly zigArchive: string
  readonly themesArchive: string
  readonly output: string
  readonly evidence: string
}

export type ZigCache = {
  readonly local: string
  readonly global: string
}

type OverlayBinding = {
  readonly name: string
  readonly path: string
  readonly type: 'dir' | 'file'
}

export function createWorkspace(dialect: BuildDialect, target: ProofTarget) {
  const { kind, root, scriptDir } = dialect
  const upstream = join(root, 'upstream')
  const prefix = join(root, 'prefix')
  const generatedRoot = join(prefix, `${kind}-generated`)
  const bindings: OverlayBinding[] = ['dist', 'images', 'pkg', 'src', 'vendor'].map((name) => ({
    name,
    path: join(upstream, name),
    type: 'dir',
  }))
  bindings.push(
    { name: 'build.zig.zon', path: join(upstream, 'build.zig.zon'), type: 'file' },
    { name: 'build.zig', path: join(scriptDir, 'build.zig'), type: 'file' },
    { name: 'main.zig', path: join(scriptDir, 'main.zig'), type: 'file' },
  )
  if (kind === 'native') {
    bindings.push({
      name: 'native-protocol-golden.json',
      path: join(scriptDir, 'fixtures/native-protocol/canonical-ready.json'),
      type: 'file',
    })
  }
  const modules = ['help_strings', 'hb_c', 'wuffs_c'].map((name) => ({
    id: `${kind}-generated-${name.replaceAll('_', '-')}`,
    name,
    filename: `${name}.zig`,
    path: join(generatedRoot, `${name}.zig`),
  }))
  const darwin = target.startsWith('darwin-')
  const { targetTriple, zigArchive } = dialect.targetConfig(target)
  return {
    dialect,
    target,
    darwin,
    targetTriple,
    zigArchive,
    zig: join(root, 'toolchain', 'zig'),
    overlay: join(root, 'overlay'),
    upstream,
    prefix,
    finalCache: join(root, 'final-cache'),
    bundle: join(root, 'bundle'),
    cache: { local: join(root, 'cache'), global: join(root, 'global-cache') },
    discoveryCache: {
      local: join(root, 'discovery-cache'),
      global: join(root, 'discovery-global-cache'),
    },
    bindings,
    generatedRoot,
    generatedModules: modules.filter((module) => !darwin || module.name !== 'hb_c'),
    excludedGeneratedModules: modules.filter((module) => darwin && module.name === 'hb_c'),
  } as const
}

export type BuildWorkspace = ReturnType<typeof createWorkspace>

export function parseBuildArguments(
  argv: readonly string[],
  kind: BuildDialect['kind'],
): BuildArguments {
  const allowed = new Set([
    '--evidence',
    '--mode',
    '--output',
    '--target',
    '--themes-archive',
    '--upstream',
    '--zig',
    '--zig-archive',
  ])
  if (kind === 'native' && argv.length !== allowed.size * 2) {
    throw new BuildFailure('invalid argument count')
  }
  const values = new Map<string, string>()
  for (let index = 0; index < argv.length; index += 2) {
    const name = argv[index]
    const value = argv[index + 1]
    if (!name?.startsWith('--') || !value) throw new BuildFailure('invalid arguments')
    if (kind === 'native' && (!allowed.has(name) || values.has(name))) {
      throw new BuildFailure('unsupported or duplicate argument')
    }
    values.set(name, value)
  }

  const target = PROOF_TARGETS.find((candidate) => candidate === values.get('--target'))
  const mode = values.get('--mode')
  if (!target) throw new BuildFailure('unsupported target')
  if (mode !== 'build' && mode !== 'inventory') throw new BuildFailure('unsupported mode')
  return {
    mode,
    upstream: requiredPath(values, '--upstream'),
    zig: requiredPath(values, '--zig'),
    zigArchive: requiredPath(values, '--zig-archive'),
    themesArchive: requiredPath(values, '--themes-archive'),
    target,
    output: requiredNewPath(values, '--output'),
    evidence: requiredNewPath(values, '--evidence'),
  }
}

function requiredPath(values: ReadonlyMap<string, string>, name: string): string {
  const value = values.get(name)
  if (!value) throw new BuildFailure('missing path argument')
  return realpathSync(value)
}

function requiredNewPath(values: ReadonlyMap<string, string>, name: string): string {
  const value = values.get(name)
  if (!value) throw new BuildFailure('missing output argument')
  if (lstatExists(value)) throw new BuildFailure('output already exists')
  return value
}

export function createOverlay(work: BuildWorkspace): void {
  mkdirSync(work.overlay, { recursive: true })
  for (const binding of work.bindings) {
    symlinkSync(binding.path, join(work.overlay, binding.name), binding.type)
  }
  assertOverlayBindings(work)
}

function assertOverlayBindings(work: BuildWorkspace): void {
  for (const binding of work.bindings) {
    const path = join(work.overlay, binding.name)
    if (!lstatExists(path) || !lstatSync(path).isSymbolicLink()) {
      throw new BuildFailure(`${work.dialect.kind} overlay binding is not a symlink`)
    }
    if (readlinkSync(path) !== binding.path || realpathSync(path) !== realpathSync(binding.path)) {
      throw new BuildFailure(`${work.dialect.kind} overlay binding target mismatch`)
    }
  }
}

export function zigEnvironment(
  work: BuildWorkspace,
  cache: ZigCache,
): Readonly<Record<string, string>> {
  mkdirSync(cache.local, { recursive: true })
  mkdirSync(cache.global, { recursive: true })
  const home = join(cache.local, 'home')
  const temporary = join(cache.local, 'tmp')
  mkdirSync(home, { recursive: true })
  mkdirSync(temporary, { recursive: true })
  return {
    HOME: home,
    LANG: 'C.UTF-8',
    LC_ALL: 'C.UTF-8',
    PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
    SOURCE_DATE_EPOCH: String(PROOF_SOURCE_DATE_EPOCH),
    TMPDIR: temporary,
    UMASK: '0022',
    XDG_CACHE_HOME: cache.global,
    ZIG_EXE: work.zig,
  }
}

export function runZig(
  work: BuildWorkspace,
  identity: FileIdentity,
  argv: readonly string[],
  environment: NodeJS.ProcessEnv,
  maxBuffer = 1024 * 1024 * 1024,
) {
  assertOverlayBindings(work)
  assertIdentity(fileIdentity(work.zig), identity, 'Zig tool')
  const result = spawnSync(work.zig, argv, {
    cwd: work.overlay,
    encoding: 'buffer',
    env: environment,
    maxBuffer,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  assertOverlayBindings(work)
  assertIdentity(fileIdentity(work.zig), identity, 'Zig tool')
  return result
}
