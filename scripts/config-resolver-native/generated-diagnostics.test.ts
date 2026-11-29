import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { PROOF_TARGET_CONTRACT, PROOF_TARGETS } from '../config-resolver-proof/proof-contract'
import { NATIVE_BUILD_ROOT } from './constants'
import { normalizeGeneratedDiagnostics, normalizeGeneratedModule } from './generated-diagnostics'

test.each(PROOF_TARGETS)('normalizes only generated diagnostic prefixes on %s', (target) => {
  const native = NATIVE_BUILD_ROOT[target.startsWith('darwin-') ? 'darwin' : 'linux']
  const proof = PROOF_TARGET_CONTRACT[target].root
  const diagnostics = `// ${native}/overlay/hb.h:88:1: warning: é`
  const untouched = [
    `pub const filename = "${native}/overlay/hb.h";`,
    `// include from ${native}/overlay/hb.h`,
    `// ${native}-other/overlay/hb.h:1:1: warning`,
    `const value = 1; // ${native}/overlay/hb.h`,
    '',
  ]
  const input = [diagnostics].concat(untouched).join('\n')
  const expected = [`// ${proof}/overlay/hb.h:88:1: warning: é`].concat(untouched).join('\n')
  expect(normalizeGeneratedDiagnostics(input, native, proof)).toBe(expected)
  expect(normalizeGeneratedDiagnostics(expected, native, proof)).toBe(expected)
})

test('the generated module at the link path contains the normalized bytes', () => {
  const directory = mkdtempSync(join(tmpdir(), 'ghostty-generated-diagnostics-'))
  try {
    const path = join(directory, 'hb_c.zig')
    const input = '// /native-root/overlay/hb.h:1:1: warning\npub const value = 1;\n'
    const expected = Buffer.from('// /proof-root/overlay/hb.h:1:1: warning\npub const value = 1;\n')
    writeFileSync(path, input)
    normalizeGeneratedModule(path, '/native-root', '/proof-root')
    expect(readFileSync(path)).toEqual(expected)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
