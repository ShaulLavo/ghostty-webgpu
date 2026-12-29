import assert from 'node:assert/strict'
import { copyFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
const site = join(import.meta.dirname, '..')
export const base = '/projects/terminal/'

async function build(root: string, cmd: string[]) {
  const child = Bun.spawn(cmd, { cwd: root, stdout: 'inherit', stderr: 'inherit' })
  assert.equal(await child.exited, 0, cmd.join(' '))
}

export async function buildExamples(root: string) {
  await mkdir(join(root, 'src/examples'), { recursive: true })
  await mkdir(join(root, 'scripts'))
  for (const name of ['minimal', 'worker', 'react-terminal', 'hosted', 'start', 'start-worker']) {
    const path = 'src/examples/' + name + '.ts'
    await copyFile(join(site, path), join(root, path))
  }
  for (const name of ['setup-client.ts', 'setup-server.ts']) {
    await copyFile(join(import.meta.dirname, name), join(root, 'scripts', name))
  }
  const font = join(
    site,
    '../node_modules/@fontsource/jetbrains-mono/files/jetbrains-mono-latin-400-normal.woff2',
  )
  await mkdir(join(root, 'public'))
  await copyFile(font, join(root, 'public/mono.woff2'))
  await build(root, ['bun', 'scripts/setup-server.ts'])
  const vite = join(site, '../node_modules/vite/bin/vite.js')
  await build(root, ['node', vite, 'build', '--base', base, '--outDir', 'vite'])
  const guide = await Bun.file(join(site, '../docs/use-in-your-app.md')).text()
  const config = guide.match(/^```ts title="vite\.config\.ts"\n([\s\S]*?)^```/m)?.[1]
  assert(config, 'Missing Vite preload example')
  await Bun.write(join(root, 'vite.config.ts'), config)
  await build(root, ['node', vite, 'build', '--base', base, '--outDir', 'preload'])
  await build(root, [
    'bun',
    'build',
    './index.html',
    '--outdir',
    'bun',
    '--minify',
    '--public-path',
    base,
    '--chunk-naming',
    'assets/js/[name]-[hash].[ext]',
  ])
  await copyFile(font, join(root, 'bun/mono.woff2'))
  const pkg = join(root, 'node_modules/ghostty-webgpu')
  for (const name of new Bun.Glob('*.wasm').scanSync(pkg)) {
    await copyFile(join(pkg, name), join(root, 'bun', name))
  }
  const worker = join(pkg, 'dist/worker')
  await mkdir(join(root, 'bun/assets/js'), { recursive: true })
  for (const name of new Bun.Glob('{entry,chunk-*}.js').scanSync(worker)) {
    await copyFile(join(worker, name), join(root, 'bun/assets/js', name))
  }
}
