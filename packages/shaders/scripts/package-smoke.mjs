import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const name = '@ghostty-webgpu/shaders'
const abiName = '@ghostty-webgpu/shader-abi'

async function checkPackage(root) {
  const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  assert.equal(manifest.name, name)
  assert.equal(manifest.private, undefined)
  assert.deepEqual(Object.keys(manifest.dependencies), [abiName])
  assert.deepEqual(manifest.optionalDependencies ?? {}, {})
  assert.deepEqual(Object.keys(manifest.peerDependencies), ['ghostty-webgpu'])
  for (const file of await readdir(join(root, 'dist'))) {
    if (!file.endsWith('.js')) continue
    const source = await readFile(join(root, 'dist', file), 'utf8')
    assert.doesNotMatch(source, /ghostty-web-shaderc|naga-wasm|\.wasm|\bimport\s*\(/u)
    const imports = Array.from(
      source.matchAll(/\b(?:from|import)\s*['"]([^'"]+)['"]/gu),
      (match) => match[1],
    )
    assert(imports.every((specifier) => specifier.startsWith('./') || specifier === abiName))
  }
  return manifest
}

async function checkPacked() {
  const directory = await mkdtemp(join(tmpdir(), 'ghostty-shaders-pack-'))
  try {
    const tarball = join(directory, 'package.tgz')
    execFileSync('bun', ['pm', 'pack', '--ignore-scripts', '--filename', tarball])
    execFileSync('tar', ['-xzf', tarball, '-C', directory])
    await checkPackage(join(directory, 'package'))
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

if (process.argv[2] === '--installed') {
  const modules = join(import.meta.dirname, 'node_modules')
  const manifest = await checkPackage(join(modules, name))
  const abiManifest = JSON.parse(await readFile(join(modules, abiName, 'package.json'), 'utf8'))
  assert.equal(manifest.dependencies[abiName], abiManifest.version)
  const api = await import('@ghostty-webgpu/shaders')
  const abi = await import('@ghostty-webgpu/shader-abi')
  assert.equal(api.packShaderUniforms, abi.packShaderUniforms)
  assert.equal(api.createShaderAddon({ wgsl: 'compiled artifact' }).name, name)
  console.log(`Installed shader addon uses ${abiName}@${abiManifest.version}.`)
} else {
  await checkPacked()
  console.log('Packed shader addon dependency checks passed.')
}
