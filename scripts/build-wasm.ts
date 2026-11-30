import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { GHOSTTY_SOURCE_REPOSITORY, GHOSTTY_SOURCE_REVISION } from '../src/core/version.js'

import { buildBridge } from './build-bridge.js'
import { ArtifactBuildError, verifyCleanSource, verifyRevision } from './ghostty-source.js'
import { GHOSTTY_VT_EXPORTS } from './ghostty-vt-exports.js'
import { trimWasmExports } from './wasm-exports.js'
import {
  recordWasmProvenance,
  TERMINAL_BUILD_ARGS,
  WASM_OPT,
  WASM_OPT_FLAGS,
} from './wasm-provenance.js'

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

async function buildArtifacts(source: string, workspace: string, zig: string): Promise<void> {
  await run([zig].concat(TERMINAL_BUILD_ARGS), source)
  await buildBridge(source, workspace, zig)
  const terminalOutput = join(source, 'zig-out/bin/ghostty-vt.wasm')
  await validateWasm(terminalOutput)
  const trimmedTerminal = join(workspace, 'ghostty-vt.trimmed.wasm')
  const keep = new Set<string>(GHOSTTY_VT_EXPORTS)
  await writeFile(trimmedTerminal, trimWasmExports(await readFile(terminalOutput), keep))
  await optimizeWasm(trimmedTerminal, join(workspace, 'ghostty-vt.wasm'))
}

// Post-link only: the Ghostty source stays unpatched. Features match what Zig emits for wasm32.
async function optimizeWasm(input: string, output: string): Promise<void> {
  await run([WASM_OPT, input].concat(WASM_OPT_FLAGS, ['-o', output]), projectRoot)
  await validateWasm(output)
}

async function main(): Promise<void> {
  const workspace = await mkdtemp(join(tmpdir(), 'ghostty-webgpu-'))
  try {
    const zig = argument('--zig') ?? 'zig'
    const existingSource = argument('--source')
    const source = existingSource ? resolve(existingSource) : await checkoutSource(workspace)
    await verifyRevision(source)
    await verifyCleanSource(source)
    await buildArtifacts(source, workspace, zig)
    await recordWasmProvenance(source, workspace, zig)
    for (const path of ['ghostty-vt.wasm', 'bridge.wasm', 'ghostty-vt.provenance.json']) {
      await copyFile(join(workspace, path), join(projectRoot, path))
    }
    console.log(`Built libghostty-vt at ${sourceRevision}`)
  } finally {
    await rm(workspace, { force: true, recursive: true })
  }
}

await main()
