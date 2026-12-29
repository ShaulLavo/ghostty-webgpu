import { dirname, resolve } from 'node:path'

export async function bundleGraph(outputs) {
  const scanner = new Bun.Transpiler({ loader: 'js' })
  const files = new Map(
    await Promise.all(outputs.map(async (output) => [resolve(output.path), await output.text()])),
  )
  const pending = [resolve(outputs[0].path)]
  const seen = new Set()
  while (pending.length) {
    const path = pending.pop()
    if (seen.has(path)) continue
    seen.add(path)
    const text = files.get(path)
    if (text === undefined) throw new Error(`Missing chunk ${path}`)
    for (const dependency of scanner.scanImports(text)) {
      if (dependency.kind !== 'import-statement') continue
      pending.push(resolve(dirname(path), dependency.path))
    }
  }
  return {
    initial: Array.from(seen, (path) => Buffer.from(files.get(path))),
    deferred: Array.from(files)
      .filter(([path]) => !seen.has(path))
      .map(([, text]) => Buffer.from(text)),
  }
}
