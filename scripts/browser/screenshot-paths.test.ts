import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'
import { discoverBrowserTestFiles } from './browser-shard.ts'

const root = fileURLToPath(new URL('../..', import.meta.url))
const screenshotPath = /\.screenshot\(\{[^}]*?\bpath:\s*([`'"])(.*?)\1/gs

// A screenshot written beside its test overwrites a tracked file on every run; .artifacts/ is ignored.
test('browser test screenshots are written under an ignored .artifacts directory', async () => {
  const files = await discoverBrowserTestFiles(root)
  expect(files.length).toBeGreaterThan(0)
  const outside: string[] = []
  for (const file of files) {
    const source = await readFile(resolve(root, file), 'utf8')
    for (const [, , path] of source.matchAll(screenshotPath))
      if (!/^(?:\.\.\/)*\.artifacts\//.test(path!)) outside.push(`${file}: ${path}`)
  }
  expect(outside).toEqual([])
})
