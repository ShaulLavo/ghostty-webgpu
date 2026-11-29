import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'
import { observeLinkArgv } from '../config-resolver-proof/build/link-observation'
import {
  createWorkspace,
  parseBuildArguments,
  type BuildDialect,
} from '../config-resolver-proof/build/workspace'
import {
  loadProofRecipe,
  PROOF_TARGET_CONTRACT,
  PROOF_TARGETS,
  projectObservedLinkArgv,
} from '../config-resolver-proof/proof-contract'

describe('resolver build helper', () => {
  test.each(['native', 'proof'] as const)('rejects inherited target names in %s', (kind) => {
    const argv = [
      '--mode',
      'inventory',
      '--target',
      'constructor',
      '--upstream',
      '.',
      '--zig',
      '.',
      '--zig-archive',
      '.',
      '--themes-archive',
      '.',
      '--output',
      '.',
      '--evidence',
      '.',
    ]
    expect(() => parseBuildArguments(argv, kind)).toThrow('unsupported target')
  })

  test.each(PROOF_TARGETS)('observes the pinned proof link driver on %s', (target) => {
    const directory = new URL('../config-resolver-proof/', import.meta.url)
    const loaded = loadProofRecipe(fileURLToPath(new URL('proof-recipe.json', directory)))
    const dialect: BuildDialect = {
      kind: 'proof',
      root: PROOF_TARGET_CONTRACT[target].root,
      scriptDir: fileURLToPath(directory),
      executable: 'ghostty-config-resolver-proof',
      targetConfig: (key) => PROOF_TARGET_CONTRACT[key],
      loadRecipe: (key) => ({ target: loaded.value.targets[key], sha256: loaded.sha256 }),
      projectLinkPlan: projectObservedLinkArgv,
    }
    const work = createWorkspace(dialect, target)
    const argv = loaded.value.targets[target].linkPlan
    const command = argv.map((item) => (item.includes(' ') ? `"${item}"` : item)).join(' ')
    expect(observeLinkArgv(work, `note: unrelated output\n${command}\n`)).toEqual(argv)
    expect(() => observeLinkArgv(work, `${command}\n${command}\n`)).toThrow('exact link driver')
    const name = `--name ${dialect.executable}`
    const unrelated = command.replace(name, `${name}-other 'invalid'`)
    expect(observeLinkArgv(work, `${unrelated}\n${command}\n`)).toEqual(argv)
  })
})
