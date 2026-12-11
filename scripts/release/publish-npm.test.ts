import { execFileSync } from 'node:child_process'
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import {
  publishReleasePackages,
  resolveLocalTagCommit,
  type PublishedPackageInfo,
} from './publish-npm'

const headCommit = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const olderCommit = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
// Matches changesets/action/src/run.ts workspace-mode tag parsing where @manypkg/get-packages omits root.
const changesetsActionTagRegex = /New tag:\s+(@[^/]+\/[^@]+|[^/]+)@([^\s]+)/

let root: string

const fixturePackages = [
  { directory: '.', name: 'ghostty-webgpu', version: '0.3.37' },
  { directory: 'packages/line-editor', name: '@ghostty-webgpu/line-editor', version: '0.0.4' },
  { directory: 'packages/shader-abi', name: '@ghostty-webgpu/shader-abi', version: '0.0.1' },
  { directory: 'packages/shaders', name: '@ghostty-webgpu/shaders', version: '0.0.4' },
]

function parseChangesetsActionMarkers(
  lines: readonly string[],
  workspacePackageNames: ReadonlySet<string>,
): string[] {
  const matched: string[] = []
  for (const line of lines) {
    const match = changesetsActionTagRegex.exec(line)
    if (!match) continue
    const [, name, version] = match
    if (!name || !version || !workspacePackageNames.has(name)) {
      throw new Error(`Package "${name ?? ''}" not found.`)
    }
    matched.push(`${name}@${version}`)
  }
  return matched
}

type Event =
  | {
      readonly kind: 'run'
      readonly command: string
      readonly args: string[]
      readonly cwd: string
    }
  | { readonly kind: 'log'; readonly line: string }

function normalizeTempPath(value: string): string {
  return value
    .replace(/ghostty-npm-pack-[^/]+/, 'ghostty-npm-pack-TMP')
    .replace(/ghostty-pack-stage-[^/]+/, 'ghostty-pack-stage-TMP')
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'ghostty-publish-test-'))
  for (const entry of fixturePackages) {
    const dir = join(root, entry.directory)
    await mkdir(join(dir, 'dist'), { recursive: true })
    await writeFile(join(dir, 'dist/index.js'), 'export const ok = true\n')
    const manifest: Record<string, unknown> = {
      name: entry.name,
      version: entry.version,
      files: ['dist'],
    }
    if (entry.name === '@ghostty-webgpu/shaders') {
      manifest.dependencies = { '@ghostty-webgpu/shader-abi': 'workspace:*' }
    }
    await writeFile(join(dir, 'package.json'), JSON.stringify(manifest))
  }
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

test('publishes root and workspace packages with exact args, cwds, and ordered markers', async () => {
  const events: Event[] = []
  const logs: string[] = []
  const workspacePackages = new Set([
    '@ghostty-webgpu/line-editor',
    '@ghostty-webgpu/shader-abi',
    '@ghostty-webgpu/shaders',
  ])

  await publishReleasePackages({
    root,
    headCommit: () => headCommit,
    lookupPublished: async (spec) =>
      spec === '@ghostty-webgpu/line-editor@0.0.4' ? { commit: olderCommit } : null,
    tagCommit: () => null,
    remoteTagCommit: () => null,
    hasGithubRelease: async () => false,
    run: (command, args, cwd) => {
      events.push({
        kind: 'run',
        command,
        args: Array.from(args, normalizeTempPath),
        cwd: normalizeTempPath(cwd),
      })
    },
    log: (line) => {
      logs.push(line)
      events.push({ kind: 'log', line })
    },
  })

  const packTmp = join(tmpdir(), 'ghostty-npm-pack-TMP')
  const stageTmp = join(tmpdir(), 'ghostty-pack-stage-TMP')
  expect(events).toEqual([
    { kind: 'run', command: 'bun', args: ['run', 'build'], cwd: root },
    {
      kind: 'run',
      command: 'bun',
      args: ['run', 'build'],
      cwd: join(root, 'packages/line-editor'),
    },
    { kind: 'run', command: 'bun', args: ['run', 'build'], cwd: join(root, 'packages/shader-abi') },
    { kind: 'run', command: 'bun', args: ['run', 'build'], cwd: join(root, 'packages/shaders') },
    {
      kind: 'run',
      command: 'bun',
      args: ['pm', 'pack', '--ignore-scripts', '--filename', join(packTmp, 'ghostty-webgpu.tgz')],
      cwd: stageTmp,
    },
    {
      kind: 'run',
      command: 'npm',
      args: ['publish', join(packTmp, 'ghostty-webgpu.tgz'), '--access', 'public', '--provenance'],
      cwd: root,
    },
    { kind: 'run', command: 'git', args: ['tag', 'ghostty-webgpu@0.3.37'], cwd: root },
    {
      kind: 'run',
      command: 'git',
      args: ['push', 'origin', 'refs/tags/ghostty-webgpu@0.3.37'],
      cwd: root,
    },
    { kind: 'log', line: 'Published root release: ghostty-webgpu@0.3.37' },
    {
      kind: 'log',
      line: '@ghostty-webgpu/line-editor@0.0.4 is already published on npm; skipping.',
    },
    {
      kind: 'run',
      command: 'bun',
      args: [
        'pm',
        'pack',
        '--ignore-scripts',
        '--filename',
        join(packTmp, 'ghostty-webgpu-shader-abi.tgz'),
      ],
      cwd: join(stageTmp, 'packages/shader-abi'),
    },
    {
      kind: 'run',
      command: 'npm',
      args: [
        'publish',
        join(packTmp, 'ghostty-webgpu-shader-abi.tgz'),
        '--access',
        'public',
        '--provenance',
      ],
      cwd: root,
    },
    { kind: 'run', command: 'git', args: ['tag', '@ghostty-webgpu/shader-abi@0.0.1'], cwd: root },
    { kind: 'log', line: 'New tag: @ghostty-webgpu/shader-abi@0.0.1' },
    {
      kind: 'run',
      command: 'bun',
      args: [
        'pm',
        'pack',
        '--ignore-scripts',
        '--filename',
        join(packTmp, 'ghostty-webgpu-shaders.tgz'),
      ],
      cwd: join(stageTmp, 'packages/shaders'),
    },
    {
      kind: 'run',
      command: 'npm',
      args: [
        'publish',
        join(packTmp, 'ghostty-webgpu-shaders.tgz'),
        '--access',
        'public',
        '--provenance',
      ],
      cwd: root,
    },
    { kind: 'run', command: 'git', args: ['tag', '@ghostty-webgpu/shaders@0.0.4'], cwd: root },
    { kind: 'log', line: 'New tag: @ghostty-webgpu/shaders@0.0.4' },
  ])

  expect(parseChangesetsActionMarkers(logs, workspacePackages)).toEqual([
    '@ghostty-webgpu/shader-abi@0.0.1',
    '@ghostty-webgpu/shaders@0.0.4',
  ])
})

test('recovers tag and missing GitHub Release on rerun after npm accepts a package', async () => {
  await writeFile(
    join(root, 'packages/shaders/CHANGELOG.md'),
    '# @ghostty-webgpu/shaders\n\n## 0.0.4\n',
  )
  const published = new Map<string, PublishedPackageInfo>([
    ['ghostty-webgpu@0.3.37', { commit: olderCommit }],
    ['@ghostty-webgpu/line-editor@0.0.4', { commit: olderCommit }],
    ['@ghostty-webgpu/shader-abi@0.0.1', { commit: olderCommit }],
  ])
  const localTags = new Map<string, string>()
  const remoteTags = new Map<string, string>()
  const githubReleases = new Set<string>()
  let failTagOnce = true

  await expect(
    publishReleasePackages({
      root,
      headCommit: () => headCommit,
      lookupPublished: async (spec) => published.get(spec) ?? null,
      tagCommit: (tag) => localTags.get(tag) ?? null,
      remoteTagCommit: (tag) => remoteTags.get(tag) ?? null,
      hasGithubRelease: async (tag) => githubReleases.has(tag),
      run: (command, args) => {
        if (command === 'npm' && args[0] === 'publish') {
          published.set('@ghostty-webgpu/shaders@0.0.4', { commit: headCommit })
        }
        if (command === 'git' && args[0] === 'tag' && failTagOnce) {
          failTagOnce = false
          throw new Error('git tag lock failed')
        }
      },
      log: () => {},
    }),
  ).rejects.toThrow('git tag lock failed')

  // First rerun: remote tag is missing -> creates local tag and emits New tag marker without republishing.
  const tagRecoveryCommands: string[] = []
  const tagRecoveryLogs: string[] = []
  await publishReleasePackages({
    root,
    headCommit: () => headCommit,
    lookupPublished: async (spec) => published.get(spec) ?? null,
    tagCommit: (tag) => localTags.get(tag) ?? null,
    remoteTagCommit: (tag) => remoteTags.get(tag) ?? null,
    hasGithubRelease: async (tag) => githubReleases.has(tag),
    run: (command, args) => {
      tagRecoveryCommands.push(`${command} ${args.join(' ')}`)
      if (command === 'git' && args[0] === 'tag' && args[1]) {
        localTags.set(args[1], headCommit)
      }
    },
    log: (line) => tagRecoveryLogs.push(line),
  })
  expect(tagRecoveryCommands.some((entry) => entry.startsWith('npm publish'))).toBe(false)
  expect(tagRecoveryCommands).toContain('git tag @ghostty-webgpu/shaders@0.0.4')
  expect(tagRecoveryLogs).toContain('New tag: @ghostty-webgpu/shaders@0.0.4')

  // Second rerun: remote tag exists at headCommit, but GitHub Release creation failed -> still re-emits marker.
  remoteTags.set('@ghostty-webgpu/shaders@0.0.4', headCommit)
  const releaseRecoveryLogs: string[] = []
  await publishReleasePackages({
    root,
    headCommit: () => headCommit,
    lookupPublished: async (spec) => published.get(spec) ?? null,
    tagCommit: (tag) => localTags.get(tag) ?? null,
    remoteTagCommit: (tag) => remoteTags.get(tag) ?? null,
    hasGithubRelease: async (tag) => githubReleases.has(tag),
    run: () => {},
    log: (line) => releaseRecoveryLogs.push(line),
  })
  expect(releaseRecoveryLogs).toContain('New tag: @ghostty-webgpu/shaders@0.0.4')

  // Third rerun: GitHub Release also exists -> skips cleanly.
  githubReleases.add('@ghostty-webgpu/shaders@0.0.4')
  const finalLogs: string[] = []
  await publishReleasePackages({
    root,
    headCommit: () => headCommit,
    lookupPublished: async (spec) => published.get(spec) ?? null,
    tagCommit: (tag) => localTags.get(tag) ?? null,
    remoteTagCommit: (tag) => remoteTags.get(tag) ?? null,
    hasGithubRelease: async (tag) => githubReleases.has(tag),
    run: () => {},
    log: (line) => finalLogs.push(line),
  })
  expect(finalLogs).toContain(
    `@ghostty-webgpu/shaders@0.0.4 is already published and tagged at ${headCommit}; skipping.`,
  )
  expect(finalLogs).not.toContain('New tag: @ghostty-webgpu/shaders@0.0.4')
})

test('fails before publishing on tag commit mismatch or non-commit tag collision, and reuses matching tag', async () => {
  const mismatchCalls: string[] = []
  await expect(
    publishReleasePackages({
      root,
      headCommit: () => headCommit,
      lookupPublished: async (spec) =>
        spec === '@ghostty-webgpu/shader-abi@0.0.1' ? null : { commit: olderCommit },
      tagCommit: (tag) => (tag === '@ghostty-webgpu/shader-abi@0.0.1' ? olderCommit : null),
      remoteTagCommit: () => null,
      run: (command, args) => mismatchCalls.push(`${command} ${args[0]}`),
      log: () => {},
    }),
  ).rejects.toThrow(`Existing local tag @ghostty-webgpu/shader-abi@0.0.1 points to ${olderCommit}`)
  expect(mismatchCalls.some((entry) => entry.startsWith('npm publish'))).toBe(false)

  const remoteMismatchCalls: string[] = []
  await expect(
    publishReleasePackages({
      root,
      headCommit: () => headCommit,
      lookupPublished: async (spec) =>
        spec === '@ghostty-webgpu/shader-abi@0.0.1' ? null : { commit: olderCommit },
      tagCommit: () => null,
      remoteTagCommit: (tag) => (tag === '@ghostty-webgpu/shader-abi@0.0.1' ? olderCommit : null),
      run: (command, args) => remoteMismatchCalls.push(`${command} ${args[0]}`),
      log: () => {},
    }),
  ).rejects.toThrow(`Existing remote tag @ghostty-webgpu/shader-abi@0.0.1 points to ${olderCommit}`)
  expect(remoteMismatchCalls.some((entry) => entry.startsWith('npm publish'))).toBe(false)

  // Real git repo test: a local tag pointing to a blob must fail before npm publish instead of returning null.
  execFileSync('git', ['init', '-q'], { cwd: root })
  execFileSync('git', ['add', 'package.json', 'packages'], { cwd: root })
  execFileSync(
    'git',
    ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'init'],
    { cwd: root },
  )
  const blobSha = execFileSync('git', ['hash-object', '-w', 'package.json'], {
    cwd: root,
    encoding: 'utf8',
  }).trim()
  execFileSync('git', ['update-ref', 'refs/tags/@ghostty-webgpu/shader-abi@0.0.1', blobSha], {
    cwd: root,
  })
  expect(resolveLocalTagCommit('@ghostty-webgpu/shaders@0.0.4', root)).toBeNull()

  const blobCalls: string[] = []
  await expect(
    publishReleasePackages({
      root,
      lookupPublished: async (spec) =>
        spec === '@ghostty-webgpu/shader-abi@0.0.1' ? null : { commit: olderCommit },
      remoteTagCommit: () => null,
      run: (command, args) => blobCalls.push(`${command} ${args[0]}`),
      log: () => {},
    }),
  ).rejects.toThrow(
    'Existing local tag @ghostty-webgpu/shader-abi@0.0.1 does not point to a commit',
  )
  expect(blobCalls.some((entry) => entry.startsWith('npm publish'))).toBe(false)

  const matchingCalls: string[] = []
  const matchingLogs: string[] = []
  await publishReleasePackages({
    root,
    headCommit: () => headCommit,
    lookupPublished: async (spec) =>
      spec === '@ghostty-webgpu/shader-abi@0.0.1' ? null : { commit: olderCommit },
    tagCommit: (tag) => (tag === '@ghostty-webgpu/shader-abi@0.0.1' ? headCommit : null),
    remoteTagCommit: () => null,
    run: (command, args) => matchingCalls.push(`${command} ${args[0]}`),
    log: (line) => matchingLogs.push(line),
  })
  expect(matchingCalls).toContain('npm publish')
  expect(matchingCalls.some((entry) => entry.startsWith('git tag'))).toBe(false)
  expect(matchingLogs).toContain('New tag: @ghostty-webgpu/shader-abi@0.0.1')
})

test('keeps earlier tag and marker when a later workspace publish fails', async () => {
  const tagged: string[] = []
  const logs: string[] = []
  const alreadyPublished = new Set(['ghostty-webgpu@0.3.37', '@ghostty-webgpu/line-editor@0.0.4'])

  await expect(
    publishReleasePackages({
      root,
      headCommit: () => headCommit,
      lookupPublished: async (spec) =>
        alreadyPublished.has(spec) ? { commit: olderCommit } : null,
      tagCommit: () => null,
      remoteTagCommit: () => null,
      run: (command, args) => {
        if (command === 'npm' && args[0] === 'publish' && args[1]?.includes('shaders.tgz')) {
          throw new Error('registry failure')
        }
        if (command === 'git' && args[0] === 'tag' && args[1]) {
          tagged.push(args[1])
        }
      },
      log: (line) => logs.push(line),
    }),
  ).rejects.toThrow('registry failure')

  expect(tagged).toEqual(['@ghostty-webgpu/shader-abi@0.0.1'])
  expect(logs).toContain('New tag: @ghostty-webgpu/shader-abi@0.0.1')
  expect(logs).not.toContain('New tag: @ghostty-webgpu/shaders@0.0.4')
})

test('packs all four release packages from an isolated stage when a sibling package is unreadable', async () => {
  await writeFile(
    join(root, 'package.json'),
    JSON.stringify({
      name: 'ghostty-webgpu',
      version: '0.3.37',
      files: ['dist'],
      workspaces: { packages: ['packages/*'] },
    }),
  )
  const resolverDir = join(root, 'packages/config-resolver')
  const unreadableDir = join(resolverDir, 'control-unreadable')
  await mkdir(unreadableDir, { recursive: true })
  await writeFile(join(resolverDir, 'package.json'), '{"name":"@ghostty-webgpu/config-resolver"}')
  await chmod(join(resolverDir, 'package.json'), 0o000)
  await chmod(unreadableDir, 0o000)

  const packed: Record<string, string[]> = {}
  let packedShadersDep: string | undefined
  const packAndRecord = (command: string, args: readonly string[], cwd: string) => {
    if (command !== 'bun' || args[0] !== 'pm' || args[1] !== 'pack') return
    execFileSync(command, Array.from(args), { cwd, stdio: 'pipe' })
    const tarball = args[4]
    if (!tarball) return
    const filename = tarball.split('/').pop() ?? tarball
    packed[filename] = execFileSync('tar', ['-tzf', tarball], { encoding: 'utf8' })
      .trim()
      .split('\n')
      .toSorted()
    if (filename === 'ghostty-webgpu-shaders.tgz') {
      const manifest = JSON.parse(
        execFileSync('tar', ['-xOzf', tarball, 'package/package.json'], { encoding: 'utf8' }),
      ) as { dependencies?: Record<string, string> }
      packedShadersDep = manifest.dependencies?.['@ghostty-webgpu/shader-abi']
    }
  }

  try {
    await publishReleasePackages({
      root,
      headCommit: () => headCommit,
      lookupPublished: async () => null,
      tagCommit: () => null,
      remoteTagCommit: () => null,
      run: packAndRecord,
      log: () => {},
    })
  } finally {
    await chmod(unreadableDir, 0o755)
    await chmod(join(resolverDir, 'package.json'), 0o644)
  }

  const expectedEntries = ['package/dist/index.js', 'package/package.json']
  expect(packed).toEqual({
    'ghostty-webgpu.tgz': expectedEntries,
    'ghostty-webgpu-line-editor.tgz': expectedEntries,
    'ghostty-webgpu-shader-abi.tgz': expectedEntries,
    'ghostty-webgpu-shaders.tgz': expectedEntries,
  })
  expect(packedShadersDep).toBe('0.0.1')
})
