import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const PACKAGE_NAME = '@ghostty-webgpu/config-resolver'
const SUPPORTED_TARGETS = new Set(['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64'])
const FORBIDDEN_EXTENSIONS = ['.wasm', '.node', '.exe', '.dylib', '.so']
const REQUIRED_ENTRIES = [
  'package/LICENSE',
  'package/README.md',
  'package/THIRD_PARTY_NOTICES.md',
  'package/dist/index.d.ts',
  'package/dist/index.js',
  'package/package.json',
]

export function expectedNoBundleReason(platform = process.platform, arch = process.arch) {
  return SUPPORTED_TARGETS.has(`${platform}-${arch}`) ? 'resolver-failed' : 'unsupported-platform'
}

export async function packAndInspectPackage(packageDir, workDir) {
  const tarball = join(workDir, 'config-resolver.tgz')
  execFileSync('bun', ['pm', 'pack', '--ignore-scripts', '--filename', tarball], {
    cwd: packageDir,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const entries = execFileSync('tar', ['-tzf', tarball], { encoding: 'utf8' })
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
  assertTarballEntries(entries)
  execFileSync('tar', ['-xzf', tarball, '-C', workDir])
  const extractedRoot = join(workDir, 'package')
  await assertPackageContents(extractedRoot)
  return { entries, extractedRoot, tarball }
}

function assertTarballEntries(entries) {
  for (const required of REQUIRED_ENTRIES) {
    assert(entries.includes(required), `Missing required tarball entry: ${required}`)
  }
  for (const entry of entries) {
    assert(!entry.includes('.native/'), `Tarball must not include .native/: ${entry}`)
    assert(!entry.includes('ghostty-config-resolver'), `Tarball must not include binary: ${entry}`)
    assert(
      !FORBIDDEN_EXTENSIONS.some((ext) => entry.endsWith(ext)),
      `Tarball must not include binary extension: ${entry}`,
    )
  }
}

async function assertPackageContents(root) {
  const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  assert.equal(manifest.name, PACKAGE_NAME)
  assert.equal(manifest.private, true)
  assert.deepEqual(manifest.dependencies ?? {}, {})
  assert.deepEqual(manifest.optionalDependencies ?? {}, {})
  assert.deepEqual(manifest.peerDependencies ?? {}, {})
  assert.equal(manifest.scripts?.postinstall, undefined)
  const rootExport = manifest.exports?.['.']
  assert(rootExport && typeof rootExport === 'object', 'Missing root export')
  assert.deepEqual(Object.keys(rootExport).toSorted(), ['bun', 'node', 'types'])
  assert.equal(rootExport.browser, undefined)
  assert.equal(rootExport.default, undefined)
  await assertJavaScriptImports(root)
}

async function assertJavaScriptImports(root) {
  const files = await readdir(root, { recursive: true })
  for (const file of files) {
    if (!file.endsWith('.js')) continue
    const source = await readFile(join(root, file), 'utf8')
    assert.doesNotMatch(source, /ghostty-webgpu/u)
    const specifiers = Array.from(
      source.matchAll(/\b(?:from|import)\s*['"]([^'"]+)['"]/gu),
      (match) => match[1],
    )
    for (const specifier of specifiers) {
      assert(
        specifier.startsWith('./') || specifier.startsWith('node:'),
        `Unexpected external import in ${file}: ${specifier}`,
      )
    }
  }
}

async function runSmoke() {
  const packageDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const workDir = await mkdtemp(join(tmpdir(), 'ghostty-config-resolver-pack-'))
  try {
    const { extractedRoot } = await packAndInspectPackage(packageDir, workDir)
    const consumerDir = join(workDir, 'consumer')
    const installedDir = join(consumerDir, 'node_modules', '@ghostty-webgpu', 'config-resolver')
    await mkdir(dirname(installedDir), { recursive: true })
    await cp(extractedRoot, installedDir, { recursive: true })
    await writeFile(
      join(consumerDir, 'package.json'),
      JSON.stringify({ name: 'consumer-smoke', private: true, type: 'module' }),
    )
    const probe = join(consumerDir, 'probe.mjs')
    await writeFile(
      probe,
      [
        "import assert from 'node:assert/strict'",
        "import * as mod from '@ghostty-webgpu/config-resolver'",
        "assert.deepEqual(Object.keys(mod), ['resolveGhosttyConfigAppearance'])",
        'assert.equal(mod.resolveGhosttyConfigAppearance.length, 0)',
        'const result = await mod.resolveGhosttyConfigAppearance()',
        `assert.deepEqual(result, { status: 'unavailable', reason: ${JSON.stringify(expectedNoBundleReason())} })`,
      ].join('\n'),
    )
    execFileSync(process.execPath, [probe], { cwd: consumerDir, stdio: 'inherit' })
    console.log('Packed @ghostty-webgpu/config-resolver JS smoke passed.')
  } finally {
    await rm(workDir, { force: true, recursive: true })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await runSmoke()
}
