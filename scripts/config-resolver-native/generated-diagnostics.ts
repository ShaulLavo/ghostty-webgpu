import { readFileSync, renameSync, writeFileSync } from 'node:fs'

export function normalizeGeneratedDiagnostics(
  source: string,
  nativeRoot: string,
  proofRoot: string,
): string {
  const nativePrefix = `// ${nativeRoot}/`
  const proofPrefix = `// ${proofRoot}/`
  return source
    .split('\n')
    .map((line) => {
      if (!line.startsWith(nativePrefix)) return line
      return proofPrefix + line.slice(nativePrefix.length)
    })
    .join('\n')
}

export function normalizeGeneratedModule(
  path: string,
  nativeRoot: string,
  proofRoot: string,
): void {
  const source = readFileSync(path, 'utf8')
  const normalized = normalizeGeneratedDiagnostics(source, nativeRoot, proofRoot)
  if (normalized === source) return

  const temporary = `${path}.normalized`
  writeFileSync(temporary, normalized, { flag: 'wx' })
  renameSync(temporary, path)
}
