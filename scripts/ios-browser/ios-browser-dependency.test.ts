import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'vitest'
import {
  frameworkBaseRelease,
  frameworkProgramsRelease,
  frameworkRelayRelease,
  frameworkRelease,
} from './ios-browser-dependency.ts'

const root = fileURLToPath(new URL('../../', import.meta.url))
const require = createRequire(import.meta.url)
const framework = '@waffle-os/runtime/testing/page-runner/framework'

test('the complete host tuple is dev-only, locked, and shares one runtime', async () => {
  const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  const lock = await readFile(join(root, 'bun.lock'), 'utf8')
  const runtime = realpathSync(require.resolve(framework))
  for (const release of [frameworkRelease, frameworkRelayRelease, frameworkBaseRelease]) {
    const { name } = release
    assert.equal(manifest.devDependencies[name], release.version)
    assert.equal(manifest.dependencies[name], undefined)
    const row = lock.split('\n').find((line) => line.startsWith(`    "${name}": ["${name}@`))
    assert(row, `${name} lock entry`)
    assert(row.includes(`["${name}@${release.version}", ""`), `${name} registry version`)
    assert(row.includes(`"${release.integrity}"`), `${name} archive integrity`)
    const packagePath = join(root, 'node_modules', name, 'package.json')
    const installed = JSON.parse(await readFile(packagePath, 'utf8'))
    assert.equal(installed.name, name)
    assert.equal(installed.version, release.version)
    assert.equal(installed.waffleHostInterface, release.hostInterface)
    assert.equal(installed.gitHead, release.source)
    const consumer = createRequire(packagePath)
    assert.equal(realpathSync(consumer.resolve(framework)), runtime)
  }
  assert.equal(lock.match(/"@waffle-os\/runtime": \["@waffle-os\/runtime@/g)?.length, 1)
  assert.equal(frameworkRelayRelease.source, frameworkRelease.source)
})

test('base resolves its complete program family at the supported host interface', async () => {
  const basePath = realpathSync(join(root, 'node_modules/@waffle-os/base/package.json'))
  const baseRequire = createRequire(basePath)
  const base = JSON.parse(await readFile(basePath, 'utf8'))
  const families = ['coreutils', 'findutils', 'grep', 'ripgrep', 'sed']
  const dependencies = Object.keys(base.dependencies)
  dependencies.sort()
  assert.deepEqual(
    dependencies,
    families.map((name) => `@waffle-os/${name}`),
  )
  const runtime = realpathSync(require.resolve(framework))
  for (const family of families) {
    const name = `@waffle-os/${family}`
    assert.equal(base.dependencies[name], frameworkProgramsRelease.version)
    const packagePath = join(dirname(baseRequire.resolve(name)), '../package.json')
    const installed = JSON.parse(await readFile(packagePath, 'utf8'))
    assert.equal(installed.name, name)
    assert.equal(installed.version, frameworkProgramsRelease.version)
    assert.equal(installed.waffleHostInterface, frameworkProgramsRelease.hostInterface)
    assert.equal(installed.gitHead, frameworkProgramsRelease.source)
    const consumer = createRequire(packagePath)
    assert.equal(realpathSync(consumer.resolve(framework)), runtime)
  }
})
