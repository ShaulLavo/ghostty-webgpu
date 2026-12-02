import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseSync } from 'oxc-parser'
import { expect } from 'vitest'

export const distDir = fileURLToPath(new URL('../../dist/', import.meta.url))

// Absolute paths of `entry` and every relative static import or re-export it reaches in the build.
export function staticImportClosure(entry: string): string[] {
  const pending = new Set([entry])
  for (const file of pending) {
    const { errors, module } = parseSync(file, readFileSync(file, 'utf8'))
    expect(errors, file).toEqual([])
    const imports = module.staticImports.map(({ moduleRequest }) => moduleRequest.value)
    const reexports = module.staticExports.flatMap(({ entries }) =>
      entries.map(({ moduleRequest }) => moduleRequest?.value),
    )
    for (const specifier of reexports.concat(imports)) {
      if (!specifier?.startsWith('.')) continue
      pending.add(resolve(dirname(file), specifier))
    }
  }
  return Array.from(pending)
}
