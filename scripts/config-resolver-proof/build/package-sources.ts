import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { ProofAcquisition, ProofInputRecord } from '../proof-contract'
import { computeGitTreeSha256 } from '../upstream-audit'
import { assertIdentity, BuildFailure, fileIdentity, lstatExists, run } from './identity'
import type { BuildWorkspace } from './workspace'

export type MaterializedSource = {
  readonly record: ProofInputRecord
  readonly fetchUrl: string
}

export function materializeDownloadSource(
  work: BuildWorkspace,
  id: string,
  url: string,
): MaterializedSource {
  const identity = downloadArchive(work, id, url)
  const acquisition = {
    kind: 'official-download' as const,
    url,
    archiveBytes: identity.bytes,
    archiveSha256: identity.sha256,
  }
  return {
    record: {
      role: 'generated-resource-source',
      id,
      ...identity,
      acquisition,
    },
    fetchUrl: sourceArchivePath(work, id, url),
  }
}

export function materializeGitSource(
  work: BuildWorkspace,
  id: string,
  repository: string,
  revision: string,
): MaterializedSource {
  const tree = acquireGitRepository(work, id, repository, revision)
  return {
    record: {
      role: 'generated-resource-source',
      id,
      bytes: tree.bytes,
      sha256: tree.sha256,
      acquisition: tree.acquisition,
    },
    fetchUrl: tree.sourcePath,
  }
}

function downloadArchive(
  work: BuildWorkspace,
  id: string,
  url: string,
): { readonly bytes: number; readonly sha256: string } {
  const root = join(work.dialect.root, 'source-archives')
  mkdirSync(root, { recursive: true })
  const path = sourceArchivePath(work, id, url)
  if (lstatExists(path)) throw new BuildFailure('source archive path already exists')
  const effectiveUrl = run('/usr/bin/curl', [
    '--disable',
    '--fail',
    '--location',
    '--connect-timeout',
    '30',
    '--max-filesize',
    '1073741824',
    '--max-time',
    '600',
    '--proto',
    '=https',
    '--proto-redir',
    '=https',
    '--retry',
    '3',
    '--retry-all-errors',
    '--silent',
    '--show-error',
    '--output',
    path,
    '--write-out',
    '%{url_effective}',
    url,
  ]).trim()
  assertEffectiveHttpsUrl(effectiveUrl)
  return fileIdentity(path)
}

function sourceArchivePath(work: BuildWorkspace, id: string, url: string): string {
  return join(work.dialect.root, 'source-archives', `${id}${archiveSuffix(url)}`)
}

function archiveSuffix(value: string): string {
  const pathname = new URL(value).pathname
  for (const suffix of ['.tar.gz', '.tar.xz', '.tar.zst', '.tgz', '.zip']) {
    if (pathname.endsWith(suffix)) return suffix
  }
  throw new BuildFailure('download source has an unsupported archive suffix')
}

function assertEffectiveHttpsUrl(value: string): void {
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    throw new BuildFailure('download effective URL is invalid')
  }
  if (parsed.protocol !== 'https:' || !parsed.hostname || parsed.username || parsed.password) {
    throw new BuildFailure('download redirect policy was violated')
  }
}

export function parseGitDependency(
  value: string,
): { readonly repository: string; readonly revision: string } | null {
  if (!value.startsWith('git+https://')) return null
  let parsed: URL
  try {
    parsed = new URL(value.slice(4))
  } catch {
    throw new BuildFailure('invalid Git dependency URL')
  }
  const revision = parsed.hash.slice(1)
  if (!/^[0-9a-f]{40}$/.test(revision)) throw new BuildFailure('unpinned Git dependency URL')
  if (parsed.protocol !== 'https:' || parsed.search || parsed.username || parsed.password) {
    throw new BuildFailure('mutable Git dependency URL')
  }
  parsed.hash = ''
  parsed.pathname = parsed.pathname.replace(/\/$/, '')
  if (!parsed.pathname.endsWith('.git')) parsed.pathname += '.git'
  const repository = parsed.toString()
  return { repository, revision }
}

function acquireGitRepository(
  work: BuildWorkspace,
  id: string,
  repository: string,
  revision: string,
): {
  readonly acquisition: ProofAcquisition
  readonly bytes: number
  readonly sha256: string
  readonly sourcePath: string
} {
  const checkout = join(work.dialect.root, 'git-acquisitions', id)
  mkdirSync(checkout, { recursive: true })
  run('git', ['init', '--bare', '--quiet', checkout])
  run('git', ['-C', checkout, 'remote', 'add', 'origin', repository])
  run('git', [
    '-C',
    checkout,
    '-c',
    'protocol.version=2',
    'fetch',
    '--quiet',
    '--no-tags',
    '--depth=1',
    'origin',
    revision,
  ])
  run('git', ['-C', checkout, 'update-ref', `refs/heads/${work.dialect.kind}-source`, revision])
  assertGitRepository(work, checkout, revision)
  const tree = computeGitTreeSha256(checkout, revision)
  if (tree.gitlinks !== 0) throw new BuildFailure('Git dependency has an unresolved gitlink')
  const sourcePath = join(work.dialect.root, 'git-source-trees', id)
  mkdirSync(dirname(sourcePath), { recursive: true })
  run('git', ['clone', '--quiet', '--no-checkout', '--no-hardlinks', checkout, sourcePath])
  run('git', ['-C', sourcePath, 'checkout', '--quiet', '--detach', revision])
  assertGitSourceCheckout(sourcePath, revision, tree)
  return {
    bytes: tree.bytes,
    sha256: tree.sha256,
    sourcePath,
    acquisition: {
      kind: 'git',
      repository,
      revision,
      treeAlgorithm: 'ghostty-upstream-tree-v1',
      treeSha256: tree.sha256,
    },
  }
}

function assertGitRepository(work: BuildWorkspace, checkout: string, revision: string): void {
  if (run('git', ['-C', checkout, 'rev-parse', 'FETCH_HEAD']).trim() !== revision) {
    throw new BuildFailure('Git dependency revision mismatch')
  }
  if (run('git', ['-C', checkout, 'rev-parse', '--show-object-format']).trim() !== 'sha1') {
    throw new BuildFailure('Git dependency object format mismatch')
  }
  if (run('git', ['-C', checkout, 'rev-parse', '--is-bare-repository']).trim() !== 'true') {
    throw new BuildFailure('Git dependency repository is not bare')
  }
  if (
    run('git', ['-C', checkout, 'rev-parse', `refs/heads/${work.dialect.kind}-source`]).trim() !==
    revision
  ) {
    throw new BuildFailure('Git dependency source ref mismatch')
  }
}

function assertGitSourceCheckout(
  checkout: string,
  revision: string,
  expected: { readonly bytes: number; readonly sha256: string },
): void {
  if (run('git', ['-C', checkout, 'rev-parse', 'HEAD']).trim() !== revision) {
    throw new BuildFailure('Git dependency source revision mismatch')
  }
  if (run('git', ['-C', checkout, 'rev-parse', '--show-object-format']).trim() !== 'sha1') {
    throw new BuildFailure('Git dependency source object format mismatch')
  }
  if (run('git', ['-C', checkout, 'rev-parse', '--is-bare-repository']).trim() !== 'false') {
    throw new BuildFailure('Git dependency source checkout is bare')
  }
  if (run('git', ['-C', checkout, 'status', '--short']).trim()) {
    throw new BuildFailure('Git dependency source checkout is dirty')
  }
  const actual = computeGitTreeSha256(checkout, revision)
  assertIdentity(actual, expected, 'Git dependency source')
}

export function assertMaterializedSource(source: MaterializedSource): void {
  if (source.record.acquisition.kind === 'official-download') {
    const actual = fileIdentity(source.fetchUrl)
    assertIdentity(actual, source.record, 'download source')
    return
  }
  if (source.record.acquisition.kind !== 'git') {
    throw new BuildFailure('materialized source acquisition is invalid')
  }
  assertGitSourceCheckout(source.fetchUrl, source.record.acquisition.revision, source.record)
}
