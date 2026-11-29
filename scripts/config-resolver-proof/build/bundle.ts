import { createHash } from 'node:crypto'
import {
  chmodSync,
  copyFileSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import {
  PROOF_SOURCE_DATE_EPOCH,
  PROOF_UPSTREAM_REVISION,
  PROOF_ZIG_VERSION,
  type ProofInputRecord,
  type ProofTargetRecipe,
  type ProofToolRecord,
} from '../proof-contract'
import type { UpstreamAudit } from '../upstream-audit'
import {
  assertFile,
  assertIdentity,
  BuildFailure,
  fileIdentity,
  requiredEnvironment,
  run,
  sha256,
  type FileIdentity,
} from './identity'
import type { runnerRecord } from './platform'
import { verifyRecipeRecord } from './recipe'
import type { BuildArguments, BuildWorkspace, RecipeSnapshot } from './workspace'
import type { BuildResult } from './zig-build'

export const THEMES_ARCHIVE = {
  url: 'https://deps.files.ghostty.org/ghostty-themes-release-20260810-152212-0173c3c.tgz',
  bytes: 78_218,
  sha256: 'ea9878471420ee5b12e7f2ff480099c954ea50e573a1bdf83f43e105c9be63f0',
} as const

export function runtimeInput(themesArchive: string): ProofInputRecord {
  const identity = fileIdentity(themesArchive)
  return {
    role: 'runtime-resource',
    id: 'ghostty-themes',
    ...identity,
    acquisition: {
      kind: 'official-download',
      url: THEMES_ARCHIVE.url,
      archiveBytes: identity.bytes,
      archiveSha256: identity.sha256,
    },
  }
}

export function assembleBundle(
  work: BuildWorkspace,
  themesArchive: string,
  expectedStrip: FileIdentity,
  linkArgv: readonly string[],
  recipe: ProofTargetRecipe | undefined,
): readonly string[] {
  const executable = join('bin', work.dialect.executable)
  const source = join(work.prefix, executable)
  const helper = join(work.bundle, executable)
  const resources = join(work.bundle, 'resources', 'themes')
  mkdirSync(dirname(helper), { recursive: true })
  mkdirSync(resources, { recursive: true })
  copyFileSync(source, helper)
  chmodSync(helper, 0o755)

  const stripArgv = stripArguments(work, helper)
  const fullStripArgv = ['/usr/bin/strip'].concat(stripArgv)
  if (recipe) verifyRecipeRecord(work, fullStripArgv, recipe.stripArgv, 'strip argv')
  const actualStrip = fileIdentity('/usr/bin/strip')
  assertIdentity(actualStrip, expectedStrip, 'strip tool')
  run('/usr/bin/strip', stripArgv)
  const afterStrip = fileIdentity('/usr/bin/strip')
  assertIdentity(afterStrip, expectedStrip, 'strip tool')

  work.dialect.inspectBundle?.(helper, work.target, linkArgv)
  assertFile(themesArchive, THEMES_ARCHIVE.bytes, THEMES_ARCHIVE.sha256, 'themes archive')
  run('/usr/bin/tar', ['-xzf', themesArchive, '-C', resources, '--strip-components=1'])
  return fullStripArgv
}

function stripArguments(work: BuildWorkspace, helper: string): readonly string[] {
  if (!work.darwin) return ['--strip-all', helper]
  if (work.dialect.kind === 'native') return ['-x', '-no_uuid', helper]
  return ['-x', helper]
}

type BuildEvidence = {
  readonly upstream: UpstreamAudit
  readonly runner: ReturnType<typeof runnerRecord>
  readonly tools: readonly ProofToolRecord[]
  readonly inputs: readonly ProofInputRecord[]
  readonly build: BuildResult & { readonly stripArgv: readonly string[] }
  readonly linkPlan: readonly string[]
  readonly recipe: RecipeSnapshot | null
}

export function writeEvidence(
  work: BuildWorkspace,
  args: BuildArguments,
  { upstream, runner, tools, inputs, build, linkPlan, recipe }: BuildEvidence,
): void {
  const helper = join(work.bundle, 'bin', work.dialect.executable)
  const kind = work.dialect.kind
  const resource = resourceIdentity(join(work.bundle, 'resources'), kind)
  const { os, arch, image, imageVersion } = runner
  const target: ProofTargetRecipe = {
    runner: { os, arch, image, imageVersion },
    targetTriple: work.targetTriple,
    optimizationMode: 'ReleaseSafe',
    buildArgv: build.buildArgv,
    linkPlan,
    stripArgv: build.stripArgv,
    environment: build.buildEnvironment,
    tools,
    inputs,
  }
  if (recipe) verifyRecipeRecord(work, target, recipe.target, 'materialized build')
  const recipeDigestKey = kind === 'native' ? 'buildRecipeSha256' : 'proofRecipeSha256'
  const runIdPrefix = kind.toUpperCase()
  const evidence = {
    schemaVersion: 1,
    kind: args.mode === 'inventory' ? 'config-resolver-inventory' : 'config-resolver-build',
    target: args.target,
    runId: requiredEnvironment(`${runIdPrefix}_RUN_ID`),
    runAttempt: Number(requiredEnvironment(`${runIdPrefix}_RUN_ATTEMPT`)),
    ghosttyWebGpuHead: requiredEnvironment('EXPECTED_HEAD'),
    sourceDateEpoch: PROOF_SOURCE_DATE_EPOCH,
    upstreamRevision: PROOF_UPSTREAM_REVISION,
    upstreamTreeSha256: upstream.sha256,
    upstreamTreeEntries: upstream.entries,
    officialReadOnlyGraph: 'pass',
    zigVersion: PROOF_ZIG_VERSION,
    [recipeDigestKey]: recipe?.sha256 ?? null,
    runner,
    targetTriple: work.targetTriple,
    optimizationMode: target.optimizationMode,
    buildArgv: build.buildArgv,
    linkArgv: build.linkArgv,
    stripArgv: build.stripArgv,
    environment: build.buildEnvironment,
    tools,
    inputs,
    artifactSha256: sha256(readFileSync(helper)),
    artifactBytes: statSync(helper).size,
    resourceTreeSha256: resource.sha256,
    resourceBytes: resource.bytes,
    resourceEntries: resource.entries,
    fileOutput: run('/usr/bin/file', ['-b', helper]).trim(),
  } as const
  mkdirSync(dirname(args.evidence), { recursive: true })
  writeFileSync(args.evidence, `${JSON.stringify(evidence, null, 2)}\n`, { flag: 'wx' })
}

function resourceIdentity(
  root: string,
  kind: BuildWorkspace['dialect']['kind'],
): {
  readonly sha256: string
  readonly bytes: number
  readonly entries: number
} {
  const hash = createHash('sha256').update(`ghostty-${kind}-resources-v1\0`)
  const state = { bytes: 0, entries: 0 }
  walkResources(root, '', hash, state)
  return { sha256: hash.digest('hex'), ...state }
}

function walkResources(
  path: string,
  relative: string,
  hash: ReturnType<typeof createHash>,
  state: { bytes: number; entries: number },
): void {
  const stat = lstatSync(path)
  const label = relative || '.'
  if (stat.isFile()) {
    const contents = readFileSync(path)
    hash.update(`f\0${label}\0${stat.mode & 0o777}\0${contents.length}\0`)
    hash.update(createHash('sha256').update(contents).digest())
    state.bytes += contents.length
    state.entries += 1
    return
  }
  if (!stat.isDirectory()) throw new BuildFailure('resource tree has an unsupported entry')
  hash.update(`d\0${label}\0${stat.mode & 0o777}\0`)
  state.entries += 1
  for (const entry of sortedDirectory(path)) {
    const child = relative ? `${relative}/${entry}` : entry
    walkResources(join(path, entry), child, hash, state)
  }
}

function sortedDirectory(path: string): readonly string[] {
  return readdirSync(path).sort((left, right) =>
    Buffer.compare(Buffer.from(left), Buffer.from(right)),
  )
}
