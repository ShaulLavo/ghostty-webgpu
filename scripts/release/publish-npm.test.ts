import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { publishReleasePackages, type PublishedPackageInfo } from './publish-npm'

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

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'ghostty-publish-test-'))
  for (const entry of fixturePackages) {
    await mkdir(join(root, entry.directory), { recursive: true })
    await writeFile(
      join(root, entry.directory, 'package.json'),
      JSON.stringify({ name: entry.name, version: entry.version }),
    )
  }
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

test('publishes root and workspace packages with exact args, cwds, and Changesets-safe markers', async () => {
  const calls: Array<{ command: string; args: readonly string[]; cwd: string }> = []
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
    run: (command, args, cwd) => {
      calls.push({ command, args: Array.from(args), cwd })
    },
    log: (line) => logs.push(line),
  })

  expect(calls.slice(0, 4)).toEqual([
    { command: 'bun', args: ['run', 'build'], cwd: root },
    { command: 'bun', args: ['run', 'build'], cwd: join(root, 'packages/line-editor') },
    { command: 'bun', args: ['run', 'build'], cwd: join(root, 'packages/shader-abi') },
    { command: 'bun', args: ['run', 'build'], cwd: join(root, 'packages/shaders') },
  ])

  const publishCalls = calls.slice(4)
  expect(publishCalls.map(({ command, args, cwd }) => ({ command, head: args[0], cwd }))).toEqual([
    { command: 'bun', head: 'pm', cwd: root },
    { command: 'npm', head: 'publish', cwd: root },
    { command: 'git', head: 'tag', cwd: root },
    { command: 'git', head: 'push', cwd: root },
    { command: 'bun', head: 'pm', cwd: join(root, 'packages/shader-abi') },
    { command: 'npm', head: 'publish', cwd: root },
    { command: 'git', head: 'tag', cwd: root },
    { command: 'bun', head: 'pm', cwd: join(root, 'packages/shaders') },
    { command: 'npm', head: 'publish', cwd: root },
    { command: 'git', head: 'tag', cwd: root },
  ])
  expect(publishCalls[0]?.args.slice(0, 4)).toEqual([
    'pm',
    'pack',
    '--ignore-scripts',
    '--filename',
  ])
  expect(publishCalls[0]?.args[4]).toMatch(/ghostty-webgpu\.tgz$/)
  expect(publishCalls[1]?.args).toEqual([
    'publish',
    publishCalls[0]?.args[4],
    '--access',
    'public',
    '--provenance',
  ])
  expect(publishCalls[2]?.args).toEqual(['tag', 'ghostty-webgpu@0.3.37'])
  expect(publishCalls[3]?.args).toEqual(['push', 'origin', 'refs/tags/ghostty-webgpu@0.3.37'])
  expect(publishCalls[6]?.args).toEqual(['tag', '@ghostty-webgpu/shader-abi@0.0.1'])
  expect(publishCalls[9]?.args).toEqual(['tag', '@ghostty-webgpu/shaders@0.0.4'])

  expect(logs).toEqual([
    'Published root release: ghostty-webgpu@0.3.37',
    '@ghostty-webgpu/line-editor@0.0.4 is already published on npm; skipping.',
    'New tag: @ghostty-webgpu/shader-abi@0.0.1',
    'New tag: @ghostty-webgpu/shaders@0.0.4',
  ])
  expect(parseChangesetsActionMarkers(logs, workspacePackages)).toEqual([
    '@ghostty-webgpu/shader-abi@0.0.1',
    '@ghostty-webgpu/shaders@0.0.4',
  ])
})

test('recovers tag and marker on rerun when tagging fails after npm accepts a package', async () => {
  const published = new Map<string, PublishedPackageInfo>([
    ['ghostty-webgpu@0.3.37', { commit: olderCommit }],
    ['@ghostty-webgpu/line-editor@0.0.4', { commit: olderCommit }],
    ['@ghostty-webgpu/shaders@0.0.4', { commit: olderCommit }],
  ])
  const localTags = new Map<string, string>()
  const remoteTags = new Map<string, string>()
  let failTagOnce = true

  await expect(
    publishReleasePackages({
      root,
      headCommit: () => headCommit,
      lookupPublished: async (spec) => published.get(spec) ?? null,
      tagCommit: (tag) => localTags.get(tag) ?? null,
      remoteTagCommit: (tag) => remoteTags.get(tag) ?? null,
      run: (command, args) => {
        if (command === 'npm' && args[0] === 'publish') {
          published.set('@ghostty-webgpu/shader-abi@0.0.1', { commit: headCommit })
        }
        if (command === 'git' && args[0] === 'tag' && failTagOnce) {
          failTagOnce = false
          throw new Error('git tag lock failed')
        }
      },
      log: () => {},
    }),
  ).rejects.toThrow('git tag lock failed')

  const retryCommands: string[] = []
  const retryLogs: string[] = []
  await publishReleasePackages({
    root,
    headCommit: () => headCommit,
    lookupPublished: async (spec) => published.get(spec) ?? null,
    tagCommit: (tag) => localTags.get(tag) ?? null,
    remoteTagCommit: (tag) => remoteTags.get(tag) ?? null,
    run: (command, args) => {
      retryCommands.push(`${command} ${args.join(' ')}`)
      if (command === 'git' && args[0] === 'tag' && args[1]) {
        localTags.set(args[1], headCommit)
      }
    },
    log: (line) => retryLogs.push(line),
  })

  expect(retryCommands.some((entry) => entry.startsWith('npm publish'))).toBe(false)
  expect(retryCommands).toContain('git tag @ghostty-webgpu/shader-abi@0.0.1')
  expect(retryLogs).toContain('New tag: @ghostty-webgpu/shader-abi@0.0.1')

  remoteTags.set('@ghostty-webgpu/shader-abi@0.0.1', headCommit)
  const thirdLogs: string[] = []
  await publishReleasePackages({
    root,
    headCommit: () => headCommit,
    lookupPublished: async (spec) => published.get(spec) ?? null,
    tagCommit: (tag) => localTags.get(tag) ?? null,
    remoteTagCommit: (tag) => remoteTags.get(tag) ?? null,
    run: () => {},
    log: (line) => thirdLogs.push(line),
  })
  expect(thirdLogs).toContain(
    `@ghostty-webgpu/shader-abi@0.0.1 is already published and tagged at ${headCommit}; skipping.`,
  )
  expect(thirdLogs).not.toContain('New tag: @ghostty-webgpu/shader-abi@0.0.1')
})

test('fails before publishing when an existing tag points to another commit and reuses a matching tag', async () => {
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
