import { execFileSync } from 'node:child_process'
import { readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// Changesets leaves the monorepo root out of its package map, so `changeset version` rejects any
// changeset that names the published root package. This script versions the root itself and hands
// every other release to Changesets.

type Bump = 'major' | 'minor' | 'patch' | 'none'

export interface Changeset {
  readonly releases: ReadonlyMap<string, Bump>
  readonly summary: string
}

interface RootChange {
  readonly bump: Exclude<Bump, 'none'>
  readonly summary: string
}

export interface VersionDependencies {
  readonly root?: string
  readonly run?: (command: string, args: readonly string[], cwd: string) => void
}

const defaultRoot = join(import.meta.dirname, '../..')
// Changeset frontmatter is one `'package-name': bump` entry per line; quotes are optional.
const releaseLine = /^\s*(['"]?)([^'"\s][^'"]*)\1\s*:\s*(\S+)\s*$/
const bumpRank: Readonly<Record<Bump, number>> = { none: 0, patch: 1, minor: 2, major: 3 }
const sectionTitles = [
  ['major', 'Major Changes'],
  ['minor', 'Minor Changes'],
  ['patch', 'Patch Changes'],
] as const

function isBump(value: unknown): value is Bump {
  return typeof value === 'string' && Object.hasOwn(bumpRank, value)
}

function defaultRun(command: string, args: readonly string[], cwd: string): void {
  execFileSync(command, args, { cwd, stdio: 'inherit' })
}

export function parseChangeset(id: string, source: string): Changeset {
  const lines = source.replace(/\r\n/g, '\n').split('\n')
  const end = lines.indexOf('---', 1)
  if (lines[0] !== '---' || end === -1) throw new Error(`Changeset ${id} has no frontmatter`)
  const releases = new Map<string, Bump>()
  for (const line of lines.slice(1, end)) {
    if (line.trim() === '') continue
    const match = releaseLine.exec(line)
    if (!match) throw new Error(`Changeset ${id} has an unreadable release line: ${line}`)
    const [, , name = '', bump] = match
    if (!isBump(bump)) throw new Error(`Changeset ${id} has invalid bump ${bump} for ${name}`)
    releases.set(name, bump)
  }
  return {
    releases,
    summary: lines
      .slice(end + 1)
      .join('\n')
      .trim(),
  }
}

export function formatChangeset(changeset: Changeset): string {
  const releases = Array.from(changeset.releases, ([name, bump]) => `'${name}': ${bump}`)
  return ['---'].concat(releases, ['---', '', changeset.summary, '']).join('\n')
}

export function bumpVersion(version: string, bump: Exclude<Bump, 'none'>): string {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version)
  if (!match) throw new Error(`Cannot bump non-release version ${version}`)
  const major = Number(match[1])
  const minor = Number(match[2])
  const patch = Number(match[3])
  if (bump === 'major') return `${major + 1}.0.0`
  if (bump === 'minor') return `${major}.${minor + 1}.0`
  return `${major}.${minor}.${patch + 1}`
}

function changelogEntry(summary: string): string {
  const [first = '', ...rest] = summary.split('\n')
  return [`- ${first}`].concat(rest.map((line) => (line ? `  ${line}` : line))).join('\n')
}

export function changelogSection(version: string, changes: readonly RootChange[]): string {
  const sections = sectionTitles.flatMap(([bump, title]) => {
    const entries = changes.filter((change) => change.bump === bump)
    if (entries.length === 0) return []
    return [`### ${title}`, entries.map((change) => changelogEntry(change.summary)).join('\n')]
  })
  return [`## ${version}`].concat(sections).join('\n\n')
}

interface RootSplit {
  readonly changes: readonly RootChange[]
  /** Changesets still naming workspace packages, which `changeset version` must consume. */
  readonly remaining: number
}

/** Removes the root package from every changeset and returns the root changes it carried. */
async function takeRootChanges(root: string, rootName: string): Promise<RootSplit> {
  const directory = join(root, '.changeset')
  const files = (await readdir(directory)).filter(
    (file) => file.endsWith('.md') && file !== 'README.md',
  )
  files.sort()
  // Parse every changeset before rewriting any, so a malformed one leaves the directory untouched.
  const changesets = await Promise.all(
    files.map(async (file) => {
      const path = join(directory, file)
      return { path, changeset: parseChangeset(file, await readFile(path, 'utf8')) }
    }),
  )
  const changes: RootChange[] = []
  let remaining = 0
  for (const { path, changeset } of changesets) {
    const bump = changeset.releases.get(rootName)
    if (bump === undefined) {
      remaining += 1
      continue
    }
    if (bump !== 'none') changes.push({ bump, summary: changeset.summary })
    const releases = new Map(changeset.releases)
    releases.delete(rootName)
    if (releases.size === 0) {
      await rm(path)
      continue
    }
    remaining += 1
    await writeFile(path, formatChangeset({ releases, summary: changeset.summary }))
  }
  return { changes, remaining }
}

async function releaseRoot(root: string, changes: readonly RootChange[]): Promise<void> {
  if (changes.length === 0) return
  const bump = changes.reduce<Exclude<Bump, 'none'>>(
    (highest, change) => (bumpRank[change.bump] > bumpRank[highest] ? change.bump : highest),
    'patch',
  )
  const manifestPath = join(root, 'package.json')
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as { version: string }
  manifest.version = bumpVersion(manifest.version, bump)
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)

  const changelogPath = join(root, 'CHANGELOG.md')
  const changelog = await readFile(changelogPath, 'utf8')
  const heading = changelog.indexOf('\n## ')
  const section = changelogSection(manifest.version, changes)
  const next =
    heading === -1
      ? `${changelog.trimEnd()}\n\n${section}\n`
      : `${changelog.slice(0, heading + 1)}${section}\n\n${changelog.slice(heading + 1)}`
  await writeFile(changelogPath, next)
}

export async function versionPackages(dependencies: VersionDependencies = {}): Promise<void> {
  const root = dependencies.root ?? defaultRoot
  const run = dependencies.run ?? defaultRun
  const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')) as {
    name: string
  }
  const { changes, remaining } = await takeRootChanges(root, manifest.name)
  // `changeset version` exits 1 when no changesets are left, as after a root-only release.
  if (remaining > 0) run('bunx', ['changeset', 'version'], root)
  // Changesets may rewrite root dependency ranges, so the root bump reads package.json afterwards.
  await releaseRoot(root, changes)
  run('bun', ['install', '--lockfile-only'], root)
}

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  await versionPackages()
}
