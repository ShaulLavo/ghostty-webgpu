import { join } from 'node:path'
import { BuildFailure } from '../config-resolver-proof/build/identity'
import { runBuildHelper } from '../config-resolver-proof/build/run'
import { PROOF_TARGET_CONTRACT } from '../config-resolver-proof/proof-contract'
import { assertNoEmbeddedFontPayloads } from './artifacts'
import { NATIVE_BUILD_ROOT, NATIVE_TARGET_CONFIG } from './constants'
import { loadBuildRecipe, type NativeTargetRecipe } from './contract'
import { normalizeGeneratedModule } from './generated-diagnostics'
import { expandNativeToken, projectObservedLinkArgv } from './link-plan'

const scriptDir = import.meta.dirname
const root = NATIVE_BUILD_ROOT[process.platform === 'darwin' ? 'darwin' : 'linux']
const excludedFontModules = [
  'jetbrains_mono_regular',
  'jetbrains_mono_bold',
  'jetbrains_mono_italic',
  'jetbrains_mono_bold_italic',
  'jetbrains_mono_variable',
  'jetbrains_mono_variable_italic',
  'nerd_fonts_symbols_only',
] as const

runBuildHelper({
  kind: 'native',
  root,
  scriptDir,
  executable: 'ghostty-config-resolver',
  targetConfig(target) {
    const config = NATIVE_TARGET_CONFIG[target]
    return {
      targetTriple: config.targetTriple,
      zigArchive: {
        kind: 'official-download',
        url: config.zigArchiveUrl,
        archiveBytes: config.zigArchiveBytes,
        archiveSha256: config.zigArchiveSha256,
      },
    }
  },
  loadRecipe(target) {
    const recipe = loadBuildRecipe(join(scriptDir, 'build-recipe.json'))
    return { target: expandRecipeTarget(recipe.value.targets[target]), sha256: recipe.sha256 }
  },
  projectLinkPlan: projectObservedLinkArgv,
  normalizeGeneratedInput(path, target) {
    // The recipe pins translate-c diagnostics under the proof work root.
    normalizeGeneratedModule(path, root, PROOF_TARGET_CONTRACT[target].root)
  },
  inspectBundle(helper, target, linkArgv) {
    assertNoEmbeddedFontPayloads(
      helper,
      target,
      excludedFontModules.map((name) => fontModulePath(linkArgv, name)),
    )
  },
})

function expandRecipeTarget(target: NativeTargetRecipe): NativeTargetRecipe {
  const sdk = target.tools.find((tool) => tool.role === 'sdk-or-sysroot')
  const sdkPath = sdk?.acquisition.kind === 'runner-component' ? sdk.acquisition.path : root
  const tokens = {
    $WORK: root,
    $UPSTREAM: join(root, 'upstream'),
    $OUTPUT: join(root, 'bundle'),
    $SDK: sdkPath,
    $SYSROOT: sdkPath,
    $RESOURCES: join(root, 'bundle', 'resources'),
  }
  return expandRecipeValue(target, tokens) as NativeTargetRecipe
}

function expandRecipeValue(value: unknown, tokens: Readonly<Record<string, string>>): unknown {
  if (typeof value === 'string') return expandNativeToken(value, tokens)
  if (Array.isArray(value)) return value.map((item) => expandRecipeValue(item, tokens))
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, expandRecipeValue(item, tokens)]),
  )
}

function fontModulePath(linkArgv: readonly string[], name: string): string {
  const prefix = `-M${name}=`
  const matches = linkArgv.filter((argument) => argument.startsWith(prefix))
  const [match] = matches
  if (matches.length !== 1 || !match) {
    throw new BuildFailure('native font module is not unique in observed link argv')
  }
  const path = match.slice(prefix.length)
  const packageRoot = join(root, 'overlay', 'zig-pkg')
  if (!path.startsWith(`${packageRoot}/`)) {
    throw new BuildFailure('native font module escapes the verified package root')
  }
  return path
}
