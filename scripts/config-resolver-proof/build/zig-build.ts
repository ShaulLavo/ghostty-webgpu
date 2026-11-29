import { lstatSync, mkdirSync, readdirSync } from 'node:fs'
import {
  hashExternalTree,
  PROOF_UPSTREAM_REPOSITORY,
  PROOF_UPSTREAM_REVISION,
  type ProofInputRecord,
  type ProofTargetRecipe,
  type ProofToolRecord,
} from '../proof-contract'
import type { UpstreamAudit } from '../upstream-audit'
import {
  assertIdentity,
  BuildFailure,
  canonicalJson,
  compareStringBytes,
  fileIdentity,
  lstatExists,
  recordOrder,
  type FileIdentity,
} from './identity'
import { assertNoGeneratedProducerCommands, observeLinkArgv } from './link-observation'
import { verifyPackageCache, verifyPackageCacheFiles } from './package-checks'
import {
  fetchDependencies,
  packageCacheSnapshot,
  packageTreeInputs,
  verifyPackageTreePlans,
} from './packages'
import { assertDarwinSdkTool, assertFixedUpstream, zigLibRoot } from './platform'
import { inputPlan, isGeneratedModule, verifyRecipeRecord } from './recipe'
import { runZig, zigEnvironment, type BuildWorkspace } from './workspace'

type PinnedBuildInputs = {
  readonly zig: FileIdentity
  readonly zigLib: FileIdentity
  readonly upstream: UpstreamAudit
  readonly sdkOrSysroot: ProofToolRecord
  readonly archives: readonly ProofInputRecord[]
}

export type BuildResult = {
  readonly buildArgv: readonly string[]
  readonly buildEnvironment: ProofTargetRecipe['environment']
  readonly linkArgv: readonly string[]
}

export function buildWithVerifiedInputs(
  work: BuildWorkspace,
  pinned: PinnedBuildInputs,
  recipe: ProofTargetRecipe | undefined,
): { readonly build: BuildResult; readonly inputs: readonly ProofInputRecord[] } {
  verifyPackageCacheFiles(work.cache.global, pinned.archives)
  const before = packageCacheSnapshot(work)
  if (recipe) verifyPackageTreePlans(work, pinned.archives, recipe)
  assertDarwinSdkTool(work, pinned.sdkOrSysroot)
  fetchDependencies(work, pinned.zig, 'materialization')
  verifyPackageCache(work.upstream, work.overlay, work.cache.global, pinned.archives)
  const materialized = packageCacheSnapshot(work)
  if (canonicalJson(before) !== canonicalJson(materialized)) {
    throw new BuildFailure('package cache changed during graph materialization')
  }

  const trees = packageTreeInputs(work, pinned.archives)
  const generationInputs = pinned.archives.concat(trees).sort(recordOrder)
  if (recipe) {
    const expected = recipe.inputs.filter((input) => !isGeneratedModule(work, input))
    verifyRecipeRecord(work, generationInputs, expected, 'generation inputs')
  }
  const generated = materializeGeneratedModules(work, pinned, generationInputs, recipe)
  const inputs = generationInputs.concat(generated).sort(recordOrder)
  assertGeneratedModules(work, generated)

  assertIdentity(fileIdentity(work.zig), pinned.zig, 'Zig tool')
  assertZigLib(work, pinned.zigLib)
  assertFixedUpstream(work.upstream, pinned.upstream)
  verifyPackageGraph(
    work,
    pinned.archives,
    trees,
    before,
    'generation changed the materialized package graph',
    'generation changed the package cache',
  )
  assertDarwinSdkTool(work, pinned.sdkOrSysroot)
  if (recipe) verifyRecipeRecord(work, inputs, recipe.inputs, 'materialized inputs')
  const build = runFinalBuild(work, pinned.zig, recipe)
  assertDarwinSdkTool(work, pinned.sdkOrSysroot)
  assertGeneratedModules(work, generated)
  verifyPackageGraph(
    work,
    pinned.archives,
    trees,
    before,
    'materialized package graph changed during the build',
    'package cache changed during the build',
  )
  return { build, inputs }
}

function verifyPackageGraph(
  work: BuildWorkspace,
  archives: readonly ProofInputRecord[],
  trees: readonly ProofInputRecord[],
  cache: ReturnType<typeof packageCacheSnapshot>,
  graphError: string,
  cacheError: string,
): void {
  verifyPackageCache(work.upstream, work.overlay, work.cache.global, archives)
  const actualTrees = packageTreeInputs(work, archives)
  if (canonicalJson(trees) !== canonicalJson(actualTrees)) throw new BuildFailure(graphError)
  if (canonicalJson(cache) !== canonicalJson(packageCacheSnapshot(work))) {
    throw new BuildFailure(cacheError)
  }
}

function assertZigLib(work: BuildWorkspace, expected: FileIdentity): void {
  const actual = hashExternalTree(zigLibRoot(work.zig))
  assertIdentity(actual, expected, 'Zig lib tree')
}

function materializeGeneratedModules(
  work: BuildWorkspace,
  pinned: PinnedBuildInputs,
  inputs: readonly ProofInputRecord[],
  recipe: ProofTargetRecipe | undefined,
): readonly ProofInputRecord[] {
  const { kind } = work.dialect
  for (const module of work.generatedModules) {
    if (lstatExists(module.path)) throw new BuildFailure(`${kind} generated input already exists`)
  }
  const environment = zigEnvironment(work, work.cache)
  const argv = [
    'build',
    `${kind}-materialize-generated`,
    '-j1',
    '--seed',
    '0',
    '-fincremental',
    '--prefix',
    work.prefix,
    '--cache-dir',
    work.cache.local,
    '--global-cache-dir',
    work.cache.global,
    '-Doptimize=ReleaseSafe',
    `-Dtarget=${work.targetTriple}`,
    `-D${kind}-preverified-generated=false`,
  ]
  const sources = inputs
    .filter((input) => input.role !== 'runtime-resource')
    .map((input) => `input:${input.id}`)
    .concat('tool:zig', 'tool:zig-integrated-linker', `tool:${pinned.sdkOrSysroot.name}`)
    .sort(compareStringBytes)
  const acquisition = {
    kind: 'git',
    repository: PROOF_UPSTREAM_REPOSITORY,
    revision: PROOF_UPSTREAM_REVISION,
    treeAlgorithm: 'ghostty-upstream-tree-v1',
    treeSha256: pinned.upstream.sha256,
  } as const
  const generation = { sources, argv: [work.zig].concat(argv) }
  if (recipe) {
    const expected = recipe.inputs.filter((input) => isGeneratedModule(work, input)).map(inputPlan)
    const actual = work.generatedModules
      .map(({ id }) => ({ role: 'generated-resource-source', id, acquisition, generation }))
      .sort(recordOrder)
    verifyRecipeRecord(work, actual, expected, `${kind} generated input plan`)
  }

  assertDarwinSdkTool(work, pinned.sdkOrSysroot)
  assertZigLib(work, pinned.zigLib)
  const result = runZig(work, pinned.zig, argv, environment)
  assertZigLib(work, pinned.zigLib)
  if (result.status !== 0) throw new BuildFailure(`${kind} generated input materialization failed`)
  assertGeneratedModuleDirectory(work)
  return work.generatedModules
    .map((module) => {
      work.dialect.normalizeGeneratedInput?.(module.path, work.target)
      return {
        role: 'generated-resource-source' as const,
        id: module.id,
        ...fileIdentity(module.path),
        acquisition,
        generation,
      }
    })
    .sort(recordOrder)
}

function assertGeneratedModules(work: BuildWorkspace, expected: readonly ProofInputRecord[]): void {
  const { kind } = work.dialect
  if (expected.length !== work.generatedModules.length) {
    throw new BuildFailure(`${kind} generated input count mismatch`)
  }
  assertGeneratedModuleDirectory(work)
  for (const module of work.generatedModules) {
    const record = expected.find((input) => input.id === module.id)
    if (!record) throw new BuildFailure(`${kind} generated input record is missing`)
    assertIdentity(fileIdentity(module.path), record, `${kind} generated input`)
  }
}

function assertGeneratedModuleDirectory(work: BuildWorkspace): void {
  const { kind } = work.dialect
  if (!lstatExists(work.generatedRoot) || !lstatSync(work.generatedRoot).isDirectory()) {
    throw new BuildFailure(`${kind} generated input directory is missing`)
  }
  const actual = readdirSync(work.generatedRoot).sort(compareStringBytes)
  const expected = work.generatedModules.map((module) => module.filename).sort(compareStringBytes)
  if (canonicalJson(actual) !== canonicalJson(expected)) {
    throw new BuildFailure(`${kind} generated input directory mismatch`)
  }
  for (const module of work.generatedModules) {
    if (!lstatSync(module.path).isFile()) {
      throw new BuildFailure(`${kind} generated input is not a regular file`)
    }
  }
}

export function recordedEnvironment(environment: Readonly<Record<string, string>>) {
  return Object.entries(environment)
    .sort(([left], [right]) => compareStringBytes(left, right))
    .map(([name, value]) => ({ name, value }))
}

function runFinalBuild(
  work: BuildWorkspace,
  zig: FileIdentity,
  recipe: ProofTargetRecipe | undefined,
): BuildResult {
  const environment = zigEnvironment(work, work.cache)
  const recorded = recordedEnvironment(environment)
  const argv = [
    'build',
    '-j1',
    '--seed',
    '0',
    '-fincremental',
    '--prefix',
    work.prefix,
    '--cache-dir',
    work.finalCache,
    '--global-cache-dir',
    work.cache.global,
    '-Doptimize=ReleaseSafe',
    `-Dtarget=${work.targetTriple}`,
    `-D${work.dialect.kind}-preverified-generated=true`,
    '--verbose',
  ]
  const buildArgv = [work.zig].concat(argv)
  if (recipe) {
    verifyRecipeRecord(work, buildArgv, recipe.buildArgv, 'build argv')
    verifyRecipeRecord(work, recorded, recipe.environment, 'build environment')
  }
  if (lstatExists(work.finalCache)) throw new BuildFailure('final build cache already exists')
  mkdirSync(work.finalCache)
  const result = runZig(work, zig, argv, environment)
  if (result.status !== 0) throw new BuildFailure('Zig build failed')
  const output = Buffer.concat([result.stdout, result.stderr]).toString('utf8')
  assertNoGeneratedProducerCommands(output)
  return { buildArgv, buildEnvironment: recorded, linkArgv: observeLinkArgv(work, output) }
}
