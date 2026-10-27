import { copyFile, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { GHOSTTY_SOURCE_REPOSITORY, GHOSTTY_SOURCE_REVISION } from '../src/core/version.js'

import { ArtifactBuildError, verifyCleanSource, verifyRevision } from './ghostty-source.js'
import { recordWasmProvenance } from './wasm-provenance.js'

const sourceRepository = GHOSTTY_SOURCE_REPOSITORY
const sourceRevision = GHOSTTY_SOURCE_REVISION
const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)))

async function run(command: string[], cwd: string): Promise<void> {
  const process = Bun.spawn(command, {
    cwd,
    stderr: 'inherit',
    stdout: 'inherit',
  })
  const exitCode = await process.exited
  if (exitCode === 0) return
  throw new ArtifactBuildError(`${command[0]} exited with status ${exitCode}`)
}

function argument(name: string): string | undefined {
  const index = process.argv.indexOf(name)
  if (index < 0) return undefined
  const value = process.argv[index + 1]
  if (value) return value
  throw new ArtifactBuildError(`${name} requires a value`)
}

async function verifyZigVersion(zig: string): Promise<void> {
  const process = Bun.spawn([zig, 'version'], {
    stderr: 'inherit',
    stdout: 'pipe',
  })
  const version = (await new Response(process.stdout).text()).trim()
  const exitCode = await process.exited
  if (exitCode !== 0) throw new ArtifactBuildError('Unable to read the Zig version')
  const [major, minor] = version.split('.').map(Number)
  if (major === 0 && (minor ?? 0) >= 17) return
  if ((major ?? 0) > 0) return
  throw new ArtifactBuildError(
    `Ghostty ${sourceRevision} requires Zig 0.17.0+, received ${version}`,
  )
}

async function checkoutSource(workspace: string): Promise<string> {
  const source = join(workspace, 'ghostty')
  await run(
    ['git', 'clone', '--filter=blob:none', '--no-checkout', sourceRepository, source],
    workspace,
  )
  await run(['git', 'fetch', '--depth', '1', 'origin', sourceRevision], source)
  await run(['git', 'checkout', '--detach', sourceRevision], source)
  return source
}

async function validateWasm(path: string): Promise<void> {
  const bytes = await readFile(path)
  const magic = [...bytes.subarray(0, 4)]
  if (magic.join(',') === '0,97,115,109') return
  throw new ArtifactBuildError(`Generated file is not wasm: ${path}`)
}

async function buildArtifacts(source: string, zig: string): Promise<void> {
  await run(
    [zig, 'build', '-Demit-lib-vt=true', '-Dtarget=wasm32-freestanding', '-Doptimize=ReleaseSmall'],
    source,
  )
  await run(
    ['bun', join(projectRoot, 'scripts/build-bridge.ts'), '--zig', zig, '--source', source],
    projectRoot,
  )
  const terminalOutput = join(source, 'zig-out/bin/ghostty-vt.wasm')
  await validateWasm(terminalOutput)
  await copyFile(terminalOutput, join(projectRoot, 'ghostty-vt.wasm'))
}

async function main(): Promise<void> {
  const workspace = await mkdtemp(join(tmpdir(), 'ghostty-webgpu-'))
  try {
    const zig = argument('--zig') ?? 'zig'
    await verifyZigVersion(zig)
    const existingSource = argument('--source')
    const source = existingSource ?? (await checkoutSource(workspace))
    await verifyRevision(source)
    await verifyCleanSource(source)
    await buildArtifacts(source, zig)
    await recordWasmProvenance(source, zig)
    console.log(`Built libghostty-vt at ${sourceRevision}`)
  } finally {
    await rm(workspace, { force: true, recursive: true })
  }
}

await main()
