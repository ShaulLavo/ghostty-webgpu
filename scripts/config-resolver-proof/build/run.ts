import { cpSync, mkdirSync, rmSync } from 'node:fs'
import { dirname } from 'node:path'
import { hashExternalTree, type ProofTargetRecipe } from '../proof-contract'
import { assertPinnedUpstream, UpstreamAuditFailure, type UpstreamAudit } from '../upstream-audit'
import { assembleBundle, runtimeInput, THEMES_ARCHIVE, writeEvidence } from './bundle'
import { assertFile, BuildFailure, fileIdentity, lstatExists, recordOrder } from './identity'
import {
  discoverInventoryPackages,
  materializeExpectedInputs,
  removePackageGraph,
} from './packages'
import {
  assertFixedUpstream,
  assertFixedZig,
  assertUpstreamClean,
  assertZigVersion,
  materializeFixedUpstream,
  materializeFixedZig,
  requiredToolRecord,
  runnerRecord,
  toolRecords,
  zigLibInput,
  zigLibRoot,
} from './platform'
import {
  isGeneratedModule,
  isPackageTree,
  recipeMismatch,
  verifyPreUseToolIdentities,
  verifyRecipeRecord,
  verifyRunner,
} from './recipe'
import {
  createOverlay,
  createWorkspace,
  parseBuildArguments,
  zigEnvironment,
  type BuildArguments,
  type BuildDialect,
  type BuildWorkspace,
} from './workspace'
import { buildWithVerifiedInputs, recordedEnvironment } from './zig-build'

export function runBuildHelper(dialect: BuildDialect): void {
  try {
    const args = parseBuildArguments(process.argv.slice(2), dialect.kind)
    const work = createWorkspace(dialect, args.target)
    process.umask(0o022)
    const upstream = assertPinnedUpstream(args.upstream)
    const { archiveBytes, archiveSha256 } = work.zigArchive
    assertFile(args.zigArchive, archiveBytes, archiveSha256, 'Zig archive')
    assertFile(args.themesArchive, THEMES_ARCHIVE.bytes, THEMES_ARCHIVE.sha256, 'themes archive')
    if (lstatExists(dialect.root)) throw new BuildFailure('fixed build root already exists')
    mkdirSync(dialect.root)
    try {
      buildBundle(work, args, upstream)
    } finally {
      rmSync(dialect.root, { recursive: true, force: true })
    }
    process.stdout.write(`${JSON.stringify({ target: args.target, result: args.mode })}\n`)
  } catch (error) {
    const reason =
      error instanceof BuildFailure || error instanceof UpstreamAuditFailure
        ? error.message
        : `unexpected ${dialect.kind} failure`
    process.stdout.write(`${JSON.stringify({ result: 'fail', reason })}\n`)
    process.exitCode = 1
  }
}

function buildBundle(work: BuildWorkspace, args: BuildArguments, upstream: UpstreamAudit): void {
  const runner = runnerRecord(work)
  const snapshot = args.mode === 'build' ? work.dialect.loadRecipe(work.target) : null
  const recipe = snapshot?.target
  if (recipe) verifyRunner(work, runner, recipe)
  const zig = fileIdentity(args.zig)
  const strip = fileIdentity('/usr/bin/strip')
  const zigLib = hashExternalTree(zigLibRoot(args.zig))
  if (recipe) verifyPreUseToolIdentities(work, recipe, zig, strip, zigLib)

  mkdirSync(dirname(work.zig), { recursive: true })
  materializeFixedZig(args.zig, work.zig)
  assertFixedZig(args.zig, work.zig, zig, zigLib)
  materializeFixedUpstream(args.upstream, work.upstream, upstream)
  createOverlay(work)
  const tools = toolRecords(work, strip)
  const sdkOrSysroot = requiredToolRecord(tools, 'sdk-or-sysroot', work.dialect.kind)
  if (recipe) verifyRecipeRecord(work, tools, recipe.tools, 'tool identities')
  assertZigVersion(work.zig, zig)
  const environment = recordedEnvironment(zigEnvironment(work, work.cache))
  if (recipe) verifyRecipeRecord(work, environment, recipe.environment, 'build environment')

  const resource = runtimeInput(args.themesArchive)
  const archives = recipe
    ? materializeExpectedInputs(work, zig, recipe, resource)
    : discoverInventoryPackages(work, zig)
        .concat(work.darwin ? [zigLibInput(work, work.zig), resource] : [resource])
        .sort(recordOrder)
  removePackageGraph(work.overlay)
  if (recipe) {
    const expected = recipe.inputs.filter(
      (input) => !isPackageTree(input) && !isGeneratedModule(work, input),
    )
    verifyRecipeRecord(work, archives, expected, 'input identities')
  }

  const { build, inputs } = buildWithVerifiedInputs(
    work,
    { zig, zigLib, upstream, sdkOrSysroot, archives },
    recipe,
  )
  const linkPlan = projectLinkPlan(work, build.linkArgv, recipe)
  const stripArgv = assembleBundle(work, args.themesArchive, strip, build.linkArgv, recipe)
  assertFixedZig(args.zig, work.zig, zig, zigLib)
  assertFixedUpstream(work.upstream, upstream)
  assertUpstreamClean(args.upstream)
  writeEvidence(work, args, {
    upstream,
    runner,
    tools,
    inputs,
    build: { ...build, stripArgv },
    linkPlan,
    recipe: snapshot,
  })
  cpSync(work.bundle, args.output, { recursive: true, errorOnExist: true })
}

function projectLinkPlan(
  work: BuildWorkspace,
  argv: readonly string[],
  recipe: ProofTargetRecipe | undefined,
): readonly string[] {
  let actual: readonly string[]
  try {
    actual = work.dialect.projectLinkPlan(argv, work.target)
  } catch (error) {
    if (!recipe) throw error
    throw recipeMismatch(work, 'observed link argv')
  }
  if (recipe) verifyRecipeRecord(work, actual, recipe.linkPlan, 'observed link argv')
  return actual
}
