import { strict as assert } from 'node:assert'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { migrationComparison, migrationRendererOption } from '../src/examples/migration-comparison'

const root = fileURLToPath(new URL('../', import.meta.url))
const docs = join(root, 'src/content/docs')
let pages = 0
for await (const path of new Bun.Glob('**/*.{md,mdx}').scan(docs)) {
  if (/^docs\/reference\/(api|worker-api)\//.test(path)) continue
  const source = await readFile(join(docs, path), 'utf8')
  assert(
    !/^\s*```(?:ts|tsx|js|jsx|typescript|javascript)\b/m.test(source),
    `${path}: put executable samples in src/examples and display them with Code + ?raw`,
  )
  pages++
}
const snippets = join(root, '.astro/docs-snippets')
await mkdir(snippets, { recursive: true })
let fences = 0
try {
  const readme = await readFile(join(root, '../README.md'), 'utf8')
  for (const match of readme.matchAll(
    /^```(ts|tsx|js|jsx|typescript|javascript)\b[^\n]*\n([\s\S]*?)^```/gm,
  )) {
    const extension = ['tsx', 'jsx'].includes(match[1]!) ? 'tsx' : 'ts'
    await writeFile(join(snippets, `readme-${++fences}.${extension}`), match[2]! + '\nexport {}\n')
  }
  const shared = `
declare const term: Terminal
declare const host: HTMLElement
declare function send(data: Uint8Array): void
declare const cols: number, rows: number, i: number
`
  await writeFile(
    join(snippets, 'xterm.ts'),
    `import { Terminal, type ITerminalOptions } from '@xterm/xterm'
declare const opts: ITerminalOptions
declare const encoder: TextEncoder
${shared}
${migrationComparison.map(({ from }) => from).join('\n')}
`,
  )
  await writeFile(
    join(snippets, 'ghostty.ts'),
    `import { Terminal, type GhosttyWebGpuTerminalOptions } from 'ghostty-webgpu'
declare const opts: GhosttyWebGpuTerminalOptions
${shared}
${migrationComparison.map(({ to }) => to).join('\n')}
const rendererOptions = ${migrationRendererOption} satisfies GhosttyWebGpuTerminalOptions
`,
  )
  const compiler = fileURLToPath(new URL('../../node_modules/.bin/tsc', import.meta.url))
  const result = Bun.spawnSync([compiler, '--noEmit', '-p', join(root, 'tsconfig.examples.json')], {
    cwd: root,
    stdout: 'inherit',
    stderr: 'inherit',
  })
  assert.equal(result.exitCode, 0, 'Docs and README example type-check failed')
  console.log(
    `Docs samples checked. ${pages} authored pages; ${fences} README fences; ${migrationComparison.length} migration pairs; examples compile against built declarations.`,
  )
} finally {
  await rm(snippets, { recursive: true, force: true })
}
