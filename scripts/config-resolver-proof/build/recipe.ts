import type {
  ProofInputRecord,
  ProofRunner,
  ProofTargetRecipe,
  ProofToolRecord,
} from '../proof-contract'
import { assertIdentity, BuildFailure, canonicalJson, type FileIdentity } from './identity'
import { ZIG_LIB_INPUT_ID } from './platform'
import type { BuildWorkspace } from './workspace'

export function verifyRecipeRecord(
  work: BuildWorkspace,
  actual: unknown,
  expected: unknown,
  label: string,
): void {
  if (canonicalJson(actual) !== canonicalJson(expected)) throw recipeMismatch(work, label)
}

export function recipeMismatch(work: BuildWorkspace, label: string): BuildFailure {
  const recipe = work.dialect.kind === 'native' ? 'native build recipe' : 'proof recipe'
  return new BuildFailure(`${label} does not match the ${recipe}`)
}

export function verifyRunner(
  work: BuildWorkspace,
  runner: ProofRunner,
  recipe: ProofTargetRecipe,
): void {
  const { os, arch, image, imageVersion } = runner
  verifyRecipeRecord(work, { os, arch, image, imageVersion }, recipe.runner, 'runner identity')
}

export function verifyPreUseToolIdentities(
  work: BuildWorkspace,
  recipe: ProofTargetRecipe,
  zig: FileIdentity,
  strip: FileIdentity,
  zigLib: FileIdentity,
): void {
  assertToolIdentity(recipe, 'zig', zig, 'Zig tool')
  assertToolIdentity(recipe, 'linker', zig, 'linker tool')
  assertToolIdentity(recipe, 'strip', strip, 'strip tool')
  if (!work.darwin) {
    assertToolIdentity(recipe, 'sdk-or-sysroot', zigLib, 'Zig lib tree')
    return
  }
  const lib = recipe.inputs.find(
    (input) => input.role === 'generated-resource-source' && input.id === ZIG_LIB_INPUT_ID,
  )
  if (!lib) {
    const name = work.dialect.kind === 'native' ? 'native build recipe' : 'proof recipe'
    throw new BuildFailure(`${name} Zig lib input is missing`)
  }
  assertIdentity(zigLib, lib, 'Zig lib tree')
}

function assertToolIdentity(
  recipe: ProofTargetRecipe,
  role: ProofToolRecord['role'],
  identity: FileIdentity,
  label: string,
): void {
  const tool = recipe.tools.find((candidate) => candidate.role === role)
  if (!tool) throw new BuildFailure('recipe tool is missing')
  assertIdentity(identity, tool, label)
}

export function isPackageSource(input: ProofInputRecord): boolean {
  return input.role === 'generated-resource-source' && input.id.startsWith('zs-')
}

export function isPackageTree(input: ProofInputRecord): boolean {
  return input.role === 'generated-resource-source' && input.id.startsWith('zt-')
}

export function isGeneratedModule(work: BuildWorkspace, input: ProofInputRecord): boolean {
  return (
    input.role === 'generated-resource-source' &&
    work.generatedModules.some((module) => module.id === input.id)
  )
}

export function inputPlan({ role, id, acquisition, generation }: ProofInputRecord) {
  return { role, id, acquisition, generation }
}
