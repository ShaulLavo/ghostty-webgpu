import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { releasePackages } from './release-artifacts'

const root = join(import.meta.dirname, '../..')

function run(command: string, args: string[], cwd = root): void {
  execFileSync(command, args, { cwd, stdio: 'inherit' })
}

function isPublished(spec: string): boolean {
  try {
    execFileSync('npm', ['view', spec, 'version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

const packages = await releasePackages(root)
for (const { directory } of packages) {
  run('bun', ['run', 'build'], directory)
}

for (const { directory, name, version, filename } of packages) {
  const spec = `${name}@${version}`
  if (isPublished(spec)) {
    console.log(`${spec} is already published on npm; skipping.`)
    continue
  }
  const scratch = mkdtempSync(join(tmpdir(), 'ghostty-npm-pack-'))
  try {
    const tarball = join(scratch, filename)
    run('bun', ['pm', 'pack', '--ignore-scripts', '--filename', tarball], directory)
    run('npm', ['publish', tarball, '--access', 'public', '--provenance'])
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

run('bunx', ['changeset', 'tag'])
