import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, posix, resolve } from 'node:path'

const packages = [
  { directory: '.', name: 'ghostty-webgpu' },
  { directory: 'packages/line-editor', name: '@ghostty-webgpu/line-editor' },
  { directory: 'packages/shader-abi', name: '@ghostty-webgpu/shader-abi' },
  { directory: 'packages/shaders', name: '@ghostty-webgpu/shaders' },
]

export class ReleaseError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ReleaseError'
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function packageIdentity(value: unknown): { name: string; version: string } {
  if (!isObject(value) || typeof value.name !== 'string' || typeof value.version !== 'string') {
    throw new ReleaseError('Package identity must contain a name and version')
  }
  return { name: value.name, version: value.version }
}

export async function releasePackages(root: string) {
  return Promise.all(
    packages.map(async (entry) => {
      const directory = join(root, entry.directory)
      const identity = packageIdentity(
        JSON.parse(await readFile(join(directory, 'package.json'), 'utf8')),
      )
      if (identity.name !== entry.name) throw new ReleaseError('Source package name differs')
      return {
        ...identity,
        directory,
        filename: `${entry.name.replace(/^@/, '').replaceAll('/', '-')}.tgz`,
      }
    }),
  )
}

export function sourceCommit(root: string): string {
  return execFileSync('git', ['rev-parse', 'HEAD^{commit}'], { cwd: root, encoding: 'utf8' }).trim()
}

function normalizedRootPackPath(entry: unknown): string {
  if (typeof entry !== 'string') {
    throw new ReleaseError('Root package.json files entries must be strings')
  }
  const clean = entry.replace(/\/+$/, '')
  if (
    !clean ||
    clean === '.' ||
    isAbsolute(clean) ||
    clean.includes('\\') ||
    /[*?[\]{}!]/.test(clean) ||
    posix.normalize(clean) !== clean ||
    clean === '..' ||
    clean.startsWith('../')
  ) {
    throw new ReleaseError(`Unsupported root files entry for isolated packing: ${entry}`)
  }
  return clean
}

// Stage only the root package's declared files so packing never walks sibling packages/.
export async function withPackDirectory<T>(
  root: string,
  directory: string,
  action: (packCwd: string) => Promise<T> | T,
): Promise<T> {
  if (resolve(directory) !== resolve(root)) {
    return action(directory)
  }
  const manifest: unknown = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  if (!isObject(manifest)) throw new ReleaseError('Root package.json must be an object')
  if (!Array.isArray(manifest.files) || manifest.files.length === 0) {
    throw new ReleaseError('Root package.json must declare a non-empty files array')
  }
  const declared = manifest.files.map(normalizedRootPackPath)
  const stage = await mkdtemp(join(tmpdir(), 'ghostty-root-stage-'))
  try {
    await cp(join(root, 'package.json'), join(stage, 'package.json'))
    for (const entry of new Set(declared)) {
      const destination = join(stage, ...entry.split('/'))
      await mkdir(dirname(destination), { recursive: true })
      await cp(join(root, ...entry.split('/')), destination, { recursive: true })
    }
    return await action(stage)
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}

async function artifactIdentity(
  artifacts: string,
  entry: Awaited<ReturnType<typeof releasePackages>>[number],
) {
  const tarball = join(artifacts, entry.filename)
  const packed = packageIdentity(
    JSON.parse(
      execFileSync('tar', ['-xOzf', tarball, 'package/package.json'], { encoding: 'utf8' }),
    ),
  )
  if (packed.name !== entry.name || packed.version !== entry.version) {
    throw new ReleaseError(`Packed identity differs for ${entry.filename}`)
  }
  const sha256 = createHash('sha256')
    .update(await readFile(tarball))
    .digest('hex')
  return { ...packed, filename: entry.filename, sha256 }
}

async function artifactIdentities(root: string, artifacts: string) {
  const entries = await releasePackages(root)
  const filenames = (await readdir(artifacts)).filter((name) => name.endsWith('.tgz')).sort()
  const expected = entries.map((entry) => entry.filename).sort()
  if (JSON.stringify(filenames) !== JSON.stringify(expected)) {
    throw new ReleaseError('Release tarball set differs from the source package inventory')
  }
  return Promise.all(entries.map((entry) => artifactIdentity(artifacts, entry)))
}

export async function writeReleaseManifest(root: string, artifacts: string): Promise<void> {
  const manifest = {
    commit: sourceCommit(root),
    packages: await artifactIdentities(root, artifacts),
  }
  await writeFile(join(artifacts, 'release.json'), JSON.stringify(manifest, null, 2) + '\n')
}

export async function validateReleaseArtifacts(options: {
  root: string
  artifacts: string
  commit: string
  tag?: string
}): Promise<void> {
  const { root, artifacts, commit, tag } = options
  if (!/^[0-9a-f]{40}$/.test(commit) || commit !== sourceCommit(root)) {
    throw new ReleaseError('Expected release commit differs from the checkout')
  }
  const manifest: unknown = JSON.parse(await readFile(join(artifacts, 'release.json'), 'utf8'))
  if (!isObject(manifest) || manifest.commit !== commit || !Array.isArray(manifest.packages)) {
    throw new ReleaseError('Release manifest commit or package set is invalid')
  }
  const identities = await artifactIdentities(root, artifacts)
  if (manifest.packages.length !== identities.length)
    throw new ReleaseError('Release manifest package count differs')
  const recordedPackages = manifest.packages
  identities.forEach((identity, index) => {
    const recorded: unknown = recordedPackages[index]
    if (
      !isObject(recorded) ||
      Object.entries(identity).some(([key, value]) => recorded[key] !== value)
    ) {
      throw new ReleaseError(
        `Release manifest identity or checksum differs for ${identity.filename}`,
      )
    }
  })
  if (tag === undefined) return
  const terminal = identities.find((entry) => entry.name === 'ghostty-webgpu')
  if (!terminal) throw new ReleaseError('Terminal release identity is missing')
  const prefix = `v${terminal.version}-`
  const suffix = tag.slice(prefix.length)
  if (!tag.startsWith(prefix) || !/^[0-9a-f]{7,40}$/.test(suffix) || !commit.startsWith(suffix)) {
    throw new ReleaseError('Release tag must match the terminal version and commit prefix')
  }
  const taggedCommit = execFileSync('git', ['rev-parse', '--verify', `refs/tags/${tag}^{commit}`], {
    cwd: root,
    encoding: 'utf8',
  }).trim()
  if (taggedCommit !== commit) throw new ReleaseError('Release tag points to a different commit')
}
