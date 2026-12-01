import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { releasePackages } from './release-artifacts'

export interface PublishDependencies {
  readonly root?: string
  readonly run?: (command: string, args: readonly string[], cwd: string) => void
  readonly isPublished?: (spec: string) => boolean
  readonly hasTag?: (tag: string, cwd: string) => boolean
  readonly log?: (line: string) => void
}

const defaultRoot = join(import.meta.dirname, '../..')

function defaultRun(command: string, args: readonly string[], cwd: string): void {
  execFileSync(command, args, { cwd, stdio: 'inherit' })
}

function defaultIsPublished(spec: string): boolean {
  try {
    execFileSync('npm', ['view', spec, 'version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

function defaultHasTag(tag: string, cwd: string): boolean {
  try {
    execFileSync('git', ['rev-parse', '--verify', '--quiet', `refs/tags/${tag}`], {
      cwd,
      stdio: 'ignore',
    })
    return true
  } catch {
    return false
  }
}

export async function publishReleasePackages(
  dependencies: PublishDependencies = {},
): Promise<string[]> {
  const root = dependencies.root ?? defaultRoot
  const run = dependencies.run ?? defaultRun
  const isPublished = dependencies.isPublished ?? defaultIsPublished
  const hasTag = dependencies.hasTag ?? defaultHasTag
  const log = dependencies.log ?? ((line: string) => console.log(line))

  const packages = await releasePackages(root)
  for (const { directory } of packages) {
    run('bun', ['run', 'build'], directory)
  }

  const published: string[] = []
  for (const { directory, name, version, filename } of packages) {
    const spec = `${name}@${version}`
    if (isPublished(spec)) {
      log(`${spec} is already published on npm; skipping.`)
      continue
    }
    const scratch = mkdtempSync(join(tmpdir(), 'ghostty-npm-pack-'))
    try {
      const tarball = join(scratch, filename)
      run('bun', ['pm', 'pack', '--ignore-scripts', '--filename', tarball], directory)
      run('npm', ['publish', tarball, '--access', 'public', '--provenance'], root)
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
    // Emit the tag and Changesets Action marker right after each publish so partial runs stay tracked.
    if (!hasTag(spec, root)) {
      run('git', ['tag', spec], root)
    }
    log(`New tag: ${spec}`)
    published.push(spec)
  }
  return published
}

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  await publishReleasePackages()
}
