import { join } from 'node:path'
import { runBuildHelper } from './build/run'
import { loadProofRecipe, PROOF_TARGET_CONTRACT, projectObservedLinkArgv } from './proof-contract'

const scriptDir = import.meta.dirname

runBuildHelper({
  kind: 'proof',
  root:
    process.platform === 'darwin'
      ? PROOF_TARGET_CONTRACT['darwin-arm64'].root
      : PROOF_TARGET_CONTRACT['linux-x64'].root,
  scriptDir,
  executable: 'ghostty-config-resolver-proof',
  targetConfig: (target) => PROOF_TARGET_CONTRACT[target],
  loadRecipe(target) {
    const recipe = loadProofRecipe(join(scriptDir, 'proof-recipe.json'))
    return { target: recipe.value.targets[target], sha256: recipe.sha256 }
  },
  projectLinkPlan: projectObservedLinkArgv,
})
