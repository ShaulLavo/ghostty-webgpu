import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { releasePackages, sourceCommit, withPackDirectory } from './release-artifacts'

export interface PublishedPackageInfo {
  readonly commit: string | null
}

export interface PublishDependencies {
  readonly root?: string
  readonly headCommit?: (root: string) => string
  readonly run?: (command: string, args: readonly string[], cwd: string) => void
  readonly lookupPublished?: (spec: string) => Promise<PublishedPackageInfo | null>
  readonly tagCommit?: (tag: string, cwd: string) => string | null
  readonly remoteTagCommit?: (tag: string, cwd: string) => string | null
  readonly hasGithubRelease?: (tag: string) => Promise<boolean>
  readonly log?: (line: string) => void
}

const defaultRoot = join(import.meta.dirname, '../..')
const commitShaPattern = /^[0-9a-f]{40}$/

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function defaultRun(command: string, args: readonly string[], cwd: string): void {
  execFileSync(command, args, { cwd, stdio: 'inherit' })
}

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

function isNotFoundError(error: unknown): boolean {
  if (!isObject(error)) return false
  const stdout = typeof error.stdout === 'string' ? error.stdout : ''
  const stderr = typeof error.stderr === 'string' ? error.stderr : ''
  const parsed = parseJson(stdout)
  if (isObject(parsed) && isObject(parsed.error) && parsed.error.code === 'E404') {
    return true
  }
  return stderr.includes('E404')
}

function extractDependencyCommit(definition: unknown): string | null {
  if (!isObject(definition) || !Array.isArray(definition.resolvedDependencies)) return null
  for (const dependency of definition.resolvedDependencies) {
    if (!isObject(dependency) || !isObject(dependency.digest)) continue
    const commit = dependency.digest.gitCommit
    if (typeof commit === 'string' && commitShaPattern.test(commit)) return commit
  }
  return null
}

function extractSlsaGitCommit(bundle: unknown): string | null {
  if (!isObject(bundle) || !Array.isArray(bundle.attestations)) return null
  for (const entry of bundle.attestations) {
    if (!isObject(entry) || entry.predicateType !== 'https://slsa.dev/provenance/v1') continue
    if (!isObject(entry.bundle) || !isObject(entry.bundle.dsseEnvelope)) continue
    const encoded = entry.bundle.dsseEnvelope.payload
    if (typeof encoded !== 'string') continue
    const payload = parseJson(Buffer.from(encoded, 'base64').toString('utf8'))
    if (!isObject(payload) || !isObject(payload.predicate)) continue
    const commit = extractDependencyCommit(payload.predicate.buildDefinition)
    if (commit !== null) return commit
  }
  return null
}

async function fetchAttestationCommit(url: string): Promise<string | null> {
  const response = await fetch(url)
  if (!response.ok) {
    throw new Error(`Failed to fetch npm provenance attestation (${response.status}) from ${url}`)
  }
  return extractSlsaGitCommit(await response.json())
}

async function defaultLookupPublished(spec: string): Promise<PublishedPackageInfo | null> {
  let raw: string
  try {
    raw = execFileSync('npm', ['view', spec, '--json'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  } catch (error) {
    if (isNotFoundError(error)) return null
    throw error
  }
  const metadata = parseJson(raw)
  if (!isObject(metadata)) return { commit: null }
  if (typeof metadata.gitHead === 'string' && commitShaPattern.test(metadata.gitHead)) {
    return { commit: metadata.gitHead }
  }
  const dist = isObject(metadata.dist) ? metadata.dist : null
  const attestations = dist && isObject(dist.attestations) ? dist.attestations : null
  if (attestations && typeof attestations.url === 'string') {
    return { commit: await fetchAttestationCommit(attestations.url) }
  }
  return { commit: null }
}

function localRefExists(ref: string, cwd: string): boolean {
  try {
    execFileSync('git', ['show-ref', '--verify', '--quiet', ref], {
      cwd,
      stdio: 'ignore',
    })
    return true
  } catch {
    return false
  }
}

export function resolveLocalTagCommit(tag: string, cwd: string): string | null {
  const ref = `refs/tags/${tag}`
  if (!localRefExists(ref, cwd)) return null
  try {
    const sha = execFileSync('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
    if (commitShaPattern.test(sha)) return sha
  } catch {
    // Fall through to report the non-commit ref collision before publishing.
  }
  throw new Error(`Existing local tag ${tag} does not point to a commit`)
}

function defaultRemoteTagCommit(tag: string, cwd: string): string | null {
  const output = execFileSync(
    'git',
    ['ls-remote', '--tags', 'origin', `refs/tags/${tag}`, `refs/tags/${tag}^{}`],
    {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  ).trim()
  if (!output) return null
  let direct: string | null = null
  for (const line of output.split('\n')) {
    const [sha, ref] = line.split('\t')
    if (!sha || !commitShaPattern.test(sha)) continue
    if (ref === `refs/tags/${tag}^{}`) return sha
    if (ref === `refs/tags/${tag}`) direct = sha
  }
  return direct
}

function parseGithubRepository(root: string): string | null {
  const envRepo = process.env.GITHUB_REPOSITORY?.trim()
  if (envRepo && /^[^/\s]+\/[^/\s]+$/.test(envRepo)) return envRepo
  try {
    const url = execFileSync('git', ['remote', 'get-url', 'origin'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
    const match = /github\.com[:/]([^/\s]+\/[^/\s]+?)(?:\.git)?$/.exec(url)
    return match?.[1] ?? null
  } catch {
    return null
  }
}

async function defaultHasGithubRelease(tag: string, root: string): Promise<boolean> {
  const repository = parseGithubRepository(root)
  if (!repository) {
    throw new Error(`Cannot determine GitHub repository to check release for ${tag}`)
  }
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'ghostty-webgpu-release',
  }
  if (process.env.GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`
  }
  const url = `https://api.github.com/repos/${repository}/releases/tags/${encodeURIComponent(tag)}`
  const response = await fetch(url, { headers })
  if (response.status === 404) return false
  if (response.ok) return true
  throw new Error(`Failed to check GitHub Release for ${tag} (${response.status})`)
}

function assertTagMatchesCommit(
  spec: string,
  actual: string | null,
  expected: string,
  location: 'local' | 'remote',
): void {
  if (actual === null || actual === expected) return
  throw new Error(`Existing ${location} tag ${spec} points to ${actual}, expected ${expected}`)
}

function finalizeReleaseMetadata(options: {
  readonly spec: string
  readonly isRoot: boolean
  readonly root: string
  readonly localTagCommit: string | null
  readonly remoteTagCommit: string | null
  readonly run: (command: string, args: readonly string[], cwd: string) => void
  readonly log: (line: string) => void
}): void {
  const { spec, isRoot, root, localTagCommit, remoteTagCommit, run, log } = options
  if (localTagCommit === null) {
    run('git', ['tag', spec], root)
  }
  // changesets/action omits the workspace root from its package map, so root tags push directly.
  if (isRoot) {
    if (remoteTagCommit === null) {
      run('git', ['push', 'origin', `refs/tags/${spec}`], root)
    }
    log(`Published root release: ${spec}`)
    return
  }
  log(`New tag: ${spec}`)
}

export async function publishReleasePackages(
  dependencies: PublishDependencies = {},
): Promise<void> {
  const root = dependencies.root ?? defaultRoot
  const resolveHeadCommit = dependencies.headCommit ?? sourceCommit
  const run = dependencies.run ?? defaultRun
  const lookupPublished = dependencies.lookupPublished ?? defaultLookupPublished
  const resolveLocalTag = dependencies.tagCommit ?? resolveLocalTagCommit
  const resolveRemoteTag = dependencies.remoteTagCommit ?? defaultRemoteTagCommit
  const hasGithubRelease =
    dependencies.hasGithubRelease ?? ((tag: string) => defaultHasGithubRelease(tag, root))
  const log = dependencies.log ?? ((line: string) => console.log(line))

  const headCommit = resolveHeadCommit(root)
  const packages = await releasePackages(root)
  for (const { directory } of packages) {
    run('bun', ['run', 'build'], directory)
  }

  for (const { directory, name, version, filename } of packages) {
    const spec = `${name}@${version}`
    const isRoot = resolve(directory) === resolve(root)
    const published = await lookupPublished(spec)
    if (published !== null && published.commit !== headCommit) {
      log(`${spec} is already published on npm; skipping.`)
      continue
    }

    const localTagCommit = resolveLocalTag(spec, root)
    const remoteTagCommit = resolveRemoteTag(spec, root)
    assertTagMatchesCommit(spec, localTagCommit, headCommit, 'local')
    assertTagMatchesCommit(spec, remoteTagCommit, headCommit, 'remote')

    if (published !== null && remoteTagCommit === headCommit) {
      const expectsRelease = !isRoot && existsSync(join(directory, 'CHANGELOG.md'))
      if (!expectsRelease || (await hasGithubRelease(spec))) {
        log(`${spec} is already published and tagged at ${headCommit}; skipping.`)
        continue
      }
    }

    if (published === null) {
      const scratch = mkdtempSync(join(tmpdir(), 'ghostty-npm-pack-'))
      try {
        const tarball = join(scratch, filename)
        await withPackDirectory(root, directory, (packCwd) => {
          run('bun', ['pm', 'pack', '--ignore-scripts', '--filename', tarball], packCwd)
        })
        run('npm', ['publish', tarball, '--access', 'public', '--provenance'], root)
      } finally {
        rmSync(scratch, { recursive: true, force: true })
      }
    }
    finalizeReleaseMetadata({
      spec,
      isRoot,
      root,
      localTagCommit,
      remoteTagCommit,
      run,
      log,
    })
  }
}

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  await publishReleasePackages()
}
