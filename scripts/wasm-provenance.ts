import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { GHOSTTY_SOURCE_REPOSITORY, GHOSTTY_SOURCE_REVISION } from '../src/core/version.js'
import { ArtifactBuildError } from './ghostty-source.js'

export const WASM_BUILD_INPUTS = [
  'scripts/build-wasm.ts',
  'scripts/build-bridge.ts',
  'scripts/bridge.zig',
  'scripts/row-index.zig',
  'scripts/snapshot.zig',
  'scripts/retained-frame.zig',
  'scripts/render-cell.zig',
  'scripts/glyph-index.zig',
  'scripts/unknown-osc.zig',
  'scripts/ghostty-source.ts',
  'scripts/ghostty-vt-exports.ts',
  'scripts/wasm-exports.ts',
  'scripts/wasm-provenance.ts',
  'src/core/version.ts',
] as const

// Upstream's own feature gates: only the C APIs our bindings call. Each gate drops exports, and
// glyph_protocol also drops the custom-glyph APC handler (we never draw registered glyphs).
export const GHOSTTY_VT_FEATURES = [
  '-all',
  '+render_state',
  '+input_encode',
  '+selection',
  '+search',
  '+formatter',
  '+grid_introspection',
  '+snapshot',
] as const

export const TERMINAL_BUILD_ARGS = [
  'build',
  '-Demit-lib-vt=true',
  '-Dtarget=wasm32-freestanding',
  '-Doptimize=ReleaseSmall',
  `-Dvt-features=${GHOSTTY_VT_FEATURES.join(',')}`,
] as const

const WASM_TARGET = 'wasm32-freestanding'

export function bridgeTranslateArgs(include: string): string[] {
  return ['translate-c', '-target', WASM_TARGET, '-I', include, join(include, 'ghostty/vt.h')]
}

export function bridgeBuildArgs(bindings: string): string[] {
  return [
    'build-exe',
    '-fno-entry',
    '-rdynamic',
    '--import-memory',
    '--export=__stack_pointer',
    '--stack',
    '65536',
    '-target',
    WASM_TARGET,
    '-O',
    'ReleaseSmall',
    '--dep',
    'ghostty-c',
    '-Mroot=scripts/bridge.zig',
    '-target',
    WASM_TARGET,
    `-Mghostty-c=${bindings}`,
  ]
}

export const WASM_OPT = join(
  dirname(dirname(fileURLToPath(import.meta.url))),
  'node_modules/.bin/wasm-opt',
)
// Dead-code removal only: every -O level measured 1.5-3% slower VT writes than Zig's own code.
export const WASM_OPT_FLAGS = [
  '--mvp-features',
  '--enable-bulk-memory',
  '--enable-mutable-globals',
  '--enable-nontrapping-float-to-int',
  '--enable-sign-ext',
  '--enable-simd',
  '--remove-unused-module-elements',
] as const

export function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

async function output(command: string[], cwd: string): Promise<Uint8Array> {
  const process = Bun.spawn(command, { cwd, stdout: 'pipe', stderr: 'inherit' })
  const bytes = new Uint8Array(await new Response(process.stdout).arrayBuffer())
  if ((await process.exited) === 0) return bytes
  throw new ArtifactBuildError(`Unable to record ${command[0]} build provenance`)
}

export async function recordWasmProvenance(
  source: string,
  artifactsDir: string,
  zig: string,
): Promise<void> {
  const root = dirname(dirname(fileURLToPath(import.meta.url)))
  const decoder = new TextDecoder()
  const version = decoder.decode(await output([zig, 'version'], root)).trim()
  const environment = decoder.decode(await output([zig, 'env'], root))
  const executable = environment.match(/\.zig_exe\s*=\s*("(?:[^"\\]|\\.)*")/)
  if (!executable?.[1]) throw new ArtifactBuildError('Zig environment is missing zig_exe')
  const tree = decoder.decode(await output(['git', 'rev-parse', 'HEAD^{tree}'], source)).trim()
  const gitArchive = await output(['git', 'archive', '--format=tar', 'HEAD'], source)
  const url = `https://codeload.github.com/ghostty-org/ghostty/tar.gz/${GHOSTTY_SOURCE_REVISION}`
  const response = await fetch(url)
  if (!response.ok)
    throw new ArtifactBuildError(`Official source archive returned ${response.status}`)
  const archive = new Uint8Array(await response.arrayBuffer())
  const inputs = Object.fromEntries(
    await Promise.all(
      WASM_BUILD_INPUTS.map(async (path) => [path, sha256(await readFile(join(root, path)))]),
    ),
  )
  const artifacts = Object.fromEntries(
    await Promise.all(
      ['ghostty-vt.wasm', 'bridge.wasm'].map(async (path) => {
        const bytes = await readFile(join(artifactsDir, path))
        const module = await WebAssembly.compile(bytes)
        const names = WebAssembly.Module.customSections(module, 'name')
        return [
          path,
          {
            bytes: bytes.length,
            sha256: sha256(bytes),
            nameSectionSha256: names.map((section) => sha256(new Uint8Array(section))),
          },
        ]
      }),
    ),
  )
  await writeFile(
    join(artifactsDir, 'ghostty-vt.provenance.json'),
    JSON.stringify(
      {
        schema: 1,
        source: {
          repository: GHOSTTY_SOURCE_REPOSITORY,
          revision: GHOSTTY_SOURCE_REVISION,
          tree,
          gitArchiveSha256: sha256(gitArchive),
          officialArchive: { url, bytes: archive.length, sha256: sha256(archive) },
          patched: false,
        },
        compiler: {
          version,
          executableSha256: sha256(await readFile(JSON.parse(executable[1]) as string)),
        },
        recipe: {
          terminal: ['zig'].concat(TERMINAL_BUILD_ARGS),
          bridgeTranslate: ['zig'].concat(bridgeTranslateArgs('<official-source>/include')),
          bridge: ['zig'].concat(bridgeBuildArgs('<workspace>/ghostty-c.zig')),
          postLink: {
            exports: 'scripts/ghostty-vt-exports.ts',
            wasmOpt: {
              version: decoder.decode(await output([WASM_OPT, '--version'], root)).trim(),
              flags: WASM_OPT_FLAGS,
            },
          },
          inputs,
        },
        artifacts,
      },
      null,
      2,
    ) + '\n',
  )
}
