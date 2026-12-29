import assert from 'node:assert/strict'
import { copyFile, mkdir, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { TerminalPane } from '../src/examples/react-terminal.js'

const site = join(import.meta.dirname, '..')
export const base = '/projects/terminal/'

async function build(root: string, cmd: string[]) {
  const child = Bun.spawn(cmd, { cwd: root, stdout: 'inherit', stderr: 'inherit' })
  assert.equal(await child.exited, 0, cmd.join(' '))
}

export async function buildExamples(root: string) {
  // Resolve Ghostty only from the relocated npm install. React belongs to the example.
  for (const name of ['react', 'react-dom']) {
    await symlink(join(site, 'node_modules', name), join(root, 'node_modules', name), 'dir')
  }
  await mkdir(join(root, 'src/examples'), { recursive: true })
  await mkdir(join(root, 'scripts'))
  for (const name of ['minimal', 'worker', 'react-terminal', 'hosted', 'start', 'start-worker']) {
    const path = 'src/examples/' + name + '.ts'
    await copyFile(join(site, path), join(root, path))
  }
  await copyFile(import.meta.dirname + '/setup-client.ts', join(root, 'scripts/setup-client.ts'))
  const font = join(
    site,
    '../node_modules/@fontsource/jetbrains-mono/files/jetbrains-mono-latin-400-normal.woff2',
  )
  await mkdir(join(root, 'public'))
  await copyFile(font, join(root, 'public/mono.woff2'))
  const pane = renderToString(createElement(TerminalPane))
  await writeFile(
    join(root, 'index.html'),
    `<!doctype html><main id="terminal" style="height:320px">${pane}</main><script type="module" src="./scripts/setup-client.ts"></script>`,
  )
  const vite = join(site, '../node_modules/vite/bin/vite.js')
  await build(root, ['node', vite, 'build', '--base', base, '--outDir', 'vite'])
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
