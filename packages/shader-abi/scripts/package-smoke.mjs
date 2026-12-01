import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const name = '@ghostty-webgpu/shader-abi'

async function checkPackage(root) {
  const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  assert.equal(manifest.name, name)
  assert.equal(manifest.private, undefined)
  assert.deepEqual(manifest.dependencies ?? {}, {})
  assert.deepEqual(manifest.optionalDependencies ?? {}, {})
  assert.deepEqual(manifest.peerDependencies ?? {}, {})
  const files = await readdir(root, { recursive: true })
  assert(!files.some((file) => file.endsWith('.wasm')))
  for (const file of files) {
    if (!file.endsWith('.js')) continue
    const source = await readFile(join(root, file), 'utf8')
    assert.doesNotMatch(source, /naga-wasm|\.wasm|\bWebAssembly\b|\bimport\s*\(/u)
    const imports = Array.from(
      source.matchAll(/\b(?:from|import)\s*['"]([^'"]+)['"]/gu),
      (match) => match[1],
    )
    assert(imports.every((specifier) => specifier.startsWith('./')))
  }
}

function checkRoundTrip({
  packShaderUniforms,
  SHADER_SCHEMA_VERSION,
  SHADER_UNIFORM_BYTE_LENGTH,
  SHADER_UNIFORM_LAYOUT,
}) {
  assert.equal(SHADER_SCHEMA_VERSION, 1)
  assert.equal(SHADER_UNIFORM_LAYOUT, 'ghostty-v1')
  assert.equal(SHADER_UNIFORM_BYTE_LENGTH, 4496)
  const output = new ArrayBuffer(SHADER_UNIFORM_BYTE_LENGTH)
  assert.equal(packShaderUniforms({ iTime: 3.5, iFrame: -2 }, output), output)
  const view = new DataView(output)
  assert.equal(view.getFloat32(12, true), 3.5)
  assert.equal(view.getInt32(24, true), -2)
  packShaderUniforms({}, output)
  assert.equal(view.getFloat32(8, true), 1)
  assert.equal(view.getInt32(24, true), 0)
}

async function checkPacked() {
  const directory = await mkdtemp(join(tmpdir(), 'ghostty-shader-abi-pack-'))
  try {
    const tarball = join(directory, 'package.tgz')
    execFileSync('bun', ['pm', 'pack', '--ignore-scripts', '--filename', tarball])
    execFileSync('tar', ['-xzf', tarball, '-C', directory])
    const root = join(directory, 'package')
    await checkPackage(root)
    checkRoundTrip(await import(pathToFileURL(join(root, 'dist/index.js')).href))
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

if (process.argv[2] === '--installed') {
  await checkPackage(join(import.meta.dirname, 'node_modules', name))
  checkRoundTrip(await import('@ghostty-webgpu/shader-abi'))
} else {
  await checkPacked()
}
console.log('Packed shader ABI dependencies and uniform round-trip passed.')
