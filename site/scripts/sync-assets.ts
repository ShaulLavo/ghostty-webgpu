// Copies package WASM, bash-web workers, preview1 worker, and @waffle-os/base guests into public/.
import { access, cp, mkdir, rm, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ProgramPackage } from 'waffle/programs'

const siteRoot = fileURLToPath(new URL('../', import.meta.url))
const projectRoot = fileURLToPath(new URL('../../', import.meta.url))
const baseModuleUrl = new URL('../node_modules/@waffle-os/base/src/index.ts', import.meta.url).href
const { basePackages } = (await import(baseModuleUrl)) as {
  readonly basePackages: readonly ProgramPackage[]
}

try {
  await access(`${projectRoot}dist/index.js`)
} catch {
  throw new Error('Package dist is missing. Run `bun run build` first.')
}

await mkdir(`${siteRoot}public/programs/base`, { recursive: true })
for (const name of ['ghostty-vt.wasm', 'bridge.wasm']) {
  await cp(`${projectRoot}${name}`, `${siteRoot}public/${name}`)
}

const bashWebDist = join(siteRoot, 'node_modules/bash-web/dist')
for (const worker of ['fs-worker.js', 'shell-worker.js']) {
  await cp(join(bashWebDist, worker), `${siteRoot}public/${worker}`)
}

const workerBuild = await Bun.build({
  entrypoints: [join(siteRoot, 'src/shell/preview1-worker.ts')],
  outdir: join(siteRoot, 'public'),
  naming: 'preview1-worker.js',
  target: 'browser',
  format: 'esm',
  minify: true,
})
if (!workerBuild.success) {
  const details = workerBuild.logs.map((log) => log.message).join('\n')
  throw new Error(`Failed to bundle preview1-worker.js:\n${details}`)
}

interface ManifestProgram {
  readonly path: string
  readonly aliases?: readonly string[]
  readonly argv0?: string
  readonly file: string
}

interface ManifestPackage {
  readonly name: string
  readonly programs: readonly ManifestProgram[]
}

const baseOut = join(siteRoot, 'public/programs/base')
await rm(baseOut, { recursive: true, force: true })
await mkdir(baseOut, { recursive: true })

const manifest: ManifestPackage[] = []
for (const pkg of basePackages) {
  const programs: ManifestProgram[] = []
  for (const program of pkg.programs) {
    if (!('wasm' in program) || !program.wasm) continue
    const source = fileURLToPath(program.wasm)
    const file = basename(source)
    await cp(source, join(baseOut, file))
    const argv0 =
      'argv0' in program && typeof program.argv0 === 'string' ? program.argv0 : undefined
    programs.push({
      path: program.path,
      ...(program.aliases ? { aliases: program.aliases } : {}),
      ...(argv0 ? { argv0 } : {}),
      file,
    })
  }
  manifest.push({ name: pkg.name, programs })
}

await writeFile(
  join(siteRoot, 'public/programs/base-manifest.json'),
  `${JSON.stringify(manifest)}\n`,
)
