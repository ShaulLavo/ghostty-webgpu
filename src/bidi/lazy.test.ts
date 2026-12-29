import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

it.each(['src/index.ts', 'src/core-entry.ts', 'src/worker/index.ts', 'src/worker/entry.ts'])(
  'keeps BiDi implementation outside the initial %s bundle',
  (entry) => {
    const result = JSON.parse(
      execFileSync(
        'bun',
        [fileURLToPath(new URL('./tests/bundle-probe.mjs', import.meta.url)), entry],
        { encoding: 'utf8' },
      ),
    )
    expect(result.initialContainsBidi).toBe(false)
    expect(result.chunks).toBeGreaterThan(1)
  },
)

it('follows static imports and re-exports without treating prose or dynamic imports as chunks', () => {
  const script = `
    import { bundleGraph } from './scripts/build/bundle-graph.mjs'
    const chunks = {
      'main.js': 'import "./a.js";console.log("Unable to compile WebAssembly from","x");import("./lazy.js")',
      'a.js': 'export * from "./b.js"',
      'b.js': 'export const eager = true',
      'lazy.js': 'export const lazy = true',
    }
    const graph = await bundleGraph(Object.entries(chunks).map(([path, text]) => ({ path, text: () => text })))
    console.log(JSON.stringify(graph.deferred.map(String)))
  `
  const deferred = JSON.parse(execFileSync('bun', ['--eval', script], { encoding: 'utf8' }))
  expect(deferred).toEqual(['export const lazy = true'])
})
