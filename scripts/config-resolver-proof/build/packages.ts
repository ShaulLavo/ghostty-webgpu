import { lstatSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { hashExternalTree, type ProofInputRecord, type ProofTargetRecipe } from '../proof-contract'
import { BuildFailure, fileIdentity, lstatExists, recordOrder, type FileIdentity } from './identity'
import {
  dependencyDeclarations,
  encodedPackageId,
  packageHashFromId,
  sourceReference,
} from './package-checks'
import {
  assertMaterializedSource,
  materializeDownloadSource,
  materializeGitSource,
  parseGitDependency,
  type MaterializedSource,
} from './package-sources'
import { ZIG_LIB_INPUT_ID, zigLibInput } from './platform'
import {
  inputPlan,
  isGeneratedModule,
  isPackageSource,
  isPackageTree,
  verifyRecipeRecord,
} from './recipe'
import { runZig, zigEnvironment, type BuildWorkspace, type ZigCache } from './workspace'

export function discoverInventoryPackages(
  work: BuildWorkspace,
  zig: FileIdentity,
): readonly ProofInputRecord[] {
  fetchDependencies(work, zig, 'discovery')
  const declarations = dependencyDeclarations(work.upstream, work.overlay)
  const graph = join(work.overlay, 'zig-pkg')
  if (!lstatExists(graph)) throw new BuildFailure('Zig package graph is missing')
  const packages = readdirSync(graph)
    .sort()
    .map((hash) => {
      if (!lstatSync(join(graph, hash)).isDirectory()) {
        throw new BuildFailure('package graph entry is not a directory')
      }
      const url = declarations.get(hash)
      if (!url) throw new BuildFailure('fetched package has no pinned declaration')
      return { hash, url }
    })
  if (packages.length === 0) throw new BuildFailure('Zig package cache is empty')
  removePackageGraph(work.overlay)

  const inputs: ProofInputRecord[] = []
  for (const { hash, url } of packages) {
    const id = encodedPackageId('zs-', hash)
    const git = parseGitDependency(url)
    const source = git
      ? materializeGitSource(work, id, git.repository, git.revision)
      : materializeDownloadSource(work, id, url)
    inputs.push(source.record, fetchPackage(work, zig, hash, source))
  }
  return inputs
}

export function materializeExpectedInputs(
  work: BuildWorkspace,
  zig: FileIdentity,
  recipe: ProofTargetRecipe,
  resources: ProofInputRecord,
): readonly ProofInputRecord[] {
  const inputs: ProofInputRecord[] = []
  const sources = new Map<string, MaterializedSource>()
  for (const input of recipe.inputs.filter(isPackageSource)) {
    const source = materializeExpectedSource(work, input)
    sources.set(input.id, source)
    inputs.push(source.record)
  }
  for (const input of recipe.inputs) {
    if (isPackageSource(input) || isPackageTree(input) || isGeneratedModule(work, input)) continue
    inputs.push(materializeInput(work, zig, sources, resources, input))
  }
  return inputs.sort(recordOrder)
}

function materializeInput(
  work: BuildWorkspace,
  zig: FileIdentity,
  sources: ReadonlyMap<string, MaterializedSource>,
  resources: ProofInputRecord,
  expected: ProofInputRecord,
): ProofInputRecord {
  if (expected.role === 'runtime-resource') {
    verifyRecipeRecord(work, resources, expected, 'runtime resource')
    return resources
  }
  if (expected.role === 'generated-resource-source' && expected.id === ZIG_LIB_INPUT_ID) {
    if (!work.darwin) throw new BuildFailure('unexpected Zig lib input target')
    const actual = zigLibInput(work, work.zig)
    verifyRecipeRecord(work, actual, expected, 'Zig lib input')
    return actual
  }
  if (expected.role !== 'dependency-archive')
    throw new BuildFailure('unsupported expected input role')
  return materializeExpectedPackage(work, zig, sources, expected)
}

function materializeExpectedSource(
  work: BuildWorkspace,
  expected: ProofInputRecord,
): MaterializedSource {
  const hash = packageHashFromId(expected.id, 'zs-')
  const id = encodedPackageId('zs-', hash)
  const acquisition = expected.acquisition
  if (acquisition.kind === 'runner-component') {
    throw new BuildFailure('package source acquisition is invalid')
  }
  const source =
    acquisition.kind === 'git'
      ? materializeGitSource(work, id, acquisition.repository, acquisition.revision)
      : materializeDownloadSource(work, id, acquisition.url)
  verifyRecipeRecord(work, source.record, expected, 'package source')
  return source
}

function materializeExpectedPackage(
  work: BuildWorkspace,
  zig: FileIdentity,
  sources: ReadonlyMap<string, MaterializedSource>,
  expected: ProofInputRecord,
): ProofInputRecord {
  const hash = packageHashFromId(expected.id, 'zp-')
  const source = sources.get(sourceReference(expected))
  if (!source) throw new BuildFailure('dependency source is missing')
  const actualPlan = {
    generation: packageGeneration(work, source),
    acquisition: source.record.acquisition,
  }
  const expectedPlan = { generation: expected.generation, acquisition: expected.acquisition }
  verifyRecipeRecord(work, actualPlan, expectedPlan, 'dependency input generation')
  const actual = fetchPackage(work, zig, hash, source)
  verifyRecipeRecord(work, actual, expected, 'dependency input')
  return actual
}

function fetchPackage(
  work: BuildWorkspace,
  zig: FileIdentity,
  hash: string,
  source: MaterializedSource,
): ProofInputRecord {
  assertMaterializedSource(source)
  const generation = packageGeneration(work, source)
  const result = runZig(
    work,
    zig,
    generation.argv.slice(1),
    zigEnvironment(work, work.cache),
    1024 * 1024,
  )
  if (result.status !== 0) throw new BuildFailure('explicit Zig package fetch failed')
  if (result.stderr.length !== 0) throw new BuildFailure('explicit Zig package fetch wrote stderr')
  const actualHash = result.stdout.toString('utf8').trim()
  if (!/^[A-Za-z0-9_.+-]{1,256}$/.test(actualHash)) {
    throw new BuildFailure('explicit Zig package fetch returned an invalid hash')
  }
  assertMaterializedSource(source)
  if (actualHash !== hash) throw new BuildFailure('fetched package hash mismatch')
  const path = join(work.cache.global, 'p', `${hash}.tar.gz`)
  if (!lstatExists(path) || !statSync(path).isFile()) {
    throw new BuildFailure('explicit Zig package archive is missing')
  }
  return {
    role: 'dependency-archive',
    id: encodedPackageId('zp-', hash),
    ...fileIdentity(path),
    acquisition: source.record.acquisition,
    generation,
  }
}

function packageGeneration(work: BuildWorkspace, source: MaterializedSource) {
  return {
    sources: [`input:${source.record.id}`, 'tool:zig'],
    argv: [work.zig, 'fetch', source.fetchUrl, '--global-cache-dir', work.cache.global],
  }
}

export function removePackageGraph(overlay: string): void {
  const root = join(overlay, 'zig-pkg')
  if (!lstatExists(root) || !lstatSync(root).isDirectory()) {
    throw new BuildFailure('materialized package graph cannot be reset')
  }
  rmSync(root, { recursive: true })
  if (lstatExists(root)) throw new BuildFailure('materialized package graph reset failed')
}

export function fetchDependencies(
  work: BuildWorkspace,
  zig: FileIdentity,
  phase: 'discovery' | 'materialization',
): void {
  const cache = phase === 'discovery' ? work.discoveryCache : work.cache
  const environment = zigEnvironment(work, cache)
  const argv = dependencyFetchArgv(work, cache)
  const attempts = phase === 'discovery' ? 3 : 1
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (runZig(work, zig, argv, environment).status === 0) return
  }
  throw new BuildFailure(`${phase} Zig dependency fetch failed`)
}

function dependencyFetchArgv(work: BuildWorkspace, cache: ZigCache): string[] {
  return [
    'build',
    '-j1',
    '--seed',
    '0',
    '-fincremental',
    '--fetch=all',
    '--cache-dir',
    cache.local,
    '--global-cache-dir',
    cache.global,
    '-Doptimize=ReleaseSafe',
    `-Dtarget=${work.targetTriple}`,
  ]
}

function packageTreePlan(work: BuildWorkspace, hash: string, archive: ProofInputRecord) {
  return {
    role: 'generated-resource-source' as const,
    id: encodedPackageId('zt-', hash),
    acquisition: archive.acquisition,
    generation: {
      sources: [`input:${archive.id}`, `input:${encodedPackageId('zs-', hash)}`, 'tool:zig'],
      argv: [work.zig].concat(dependencyFetchArgv(work, work.cache)),
    },
  }
}

export function verifyPackageTreePlans(
  work: BuildWorkspace,
  inputs: readonly ProofInputRecord[],
  recipe: ProofTargetRecipe,
): void {
  const expected = recipe.inputs.filter(isPackageTree).map(inputPlan)
  const actual = inputs
    .filter((input) => input.role === 'dependency-archive')
    .map((input) => packageTreePlan(work, packageHashFromId(input.id, 'zp-'), input))
    .sort(recordOrder)
  verifyRecipeRecord(work, actual, expected, 'package tree generation plan')
}

export function packageTreeInputs(
  work: BuildWorkspace,
  inputs: readonly ProofInputRecord[],
): readonly ProofInputRecord[] {
  const expected = inputs.filter((input) => input.role === 'dependency-archive')
  const root = join(work.overlay, 'zig-pkg')
  if (!lstatExists(root)) throw new BuildFailure('materialized package graph is missing')
  const names = readdirSync(root).sort()
  if (names.length !== expected.length)
    throw new BuildFailure('materialized package count mismatch')
  return names.map((name) => packageTreeInput(work, root, name, expected)).sort(recordOrder)
}

function packageTreeInput(
  work: BuildWorkspace,
  root: string,
  hash: string,
  expected: readonly ProofInputRecord[],
): ProofInputRecord {
  const path = join(root, hash)
  if (!lstatSync(path).isDirectory())
    throw new BuildFailure('materialized package entry is not a directory')
  const id = encodedPackageId('zp-', hash)
  const archive = expected.find((input) => input.id === id)
  if (!archive) throw new BuildFailure('materialized package is not recorded')
  const { role, id: treeId, acquisition, generation } = packageTreePlan(work, hash, archive)
  const identity = hashExternalTree(path)
  return {
    role,
    id: treeId,
    bytes: identity.bytes,
    sha256: identity.sha256,
    acquisition,
    generation,
  }
}

export function packageCacheSnapshot(work: BuildWorkspace) {
  const root = join(work.cache.global, 'p')
  if (!lstatExists(root)) throw new BuildFailure('package cache is missing before use')
  return readdirSync(root)
    .sort()
    .map((name) => ({ name, ...fileIdentity(join(root, name)) }))
}
