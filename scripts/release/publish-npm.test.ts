import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { publishReleasePackages } from './publish-npm'

let root: string

const fixturePackages = [
  { directory: '.', name: 'ghostty-webgpu', version: '0.3.36' },
  { directory: 'packages/line-editor', name: '@ghostty-webgpu/line-editor', version: '0.0.4' },
  { directory: 'packages/shader-abi', name: '@ghostty-webgpu/shader-abi', version: '0.0.1' },
  { directory: 'packages/shaders', name: '@ghostty-webgpu/shaders', version: '0.0.4' },
]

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

test('tags and reports each unpublished package in order immediately after npm publish', async () => {
  const events: string[] = []
  const logs: string[] = []
  const alreadyPublished = new Set(['ghostty-webgpu@0.3.36', '@ghostty-webgpu/line-editor@0.0.4'])

  const published = await publishReleasePackages({
    root,
    isPublished: (spec) => alreadyPublished.has(spec),
    hasTag: () => false,
    run: (command, args) => {
      events.push(`${command} ${args[0]} ${args[1] ?? ''}`.trim())
    },
    log: (line) => {
      logs.push(line)
      events.push(`log:${line}`)
    },
  })

  expect(published).toEqual(['@ghostty-webgpu/shader-abi@0.0.1', '@ghostty-webgpu/shaders@0.0.4'])
  expect(logs).toEqual([
    'ghostty-webgpu@0.3.36 is already published on npm; skipping.',
    '@ghostty-webgpu/line-editor@0.0.4 is already published on npm; skipping.',
    'New tag: @ghostty-webgpu/shader-abi@0.0.1',
    'New tag: @ghostty-webgpu/shaders@0.0.4',
  ])

  const abiPublish = events.findIndex(
    (entry) => entry.startsWith('npm publish') && entry.includes('shader-abi'),
  )
  const abiTag = events.indexOf('git tag @ghostty-webgpu/shader-abi@0.0.1')
  const abiLog = events.indexOf('log:New tag: @ghostty-webgpu/shader-abi@0.0.1')
  const shadersPublish = events.findIndex(
    (entry) => entry.startsWith('npm publish') && entry.includes('ghostty-webgpu-shaders.tgz'),
  )
  expect(abiPublish).toBeGreaterThan(-1)
  expect(abiTag).toBe(abiPublish + 1)
  expect(abiLog).toBe(abiTag + 1)
  expect(shadersPublish).toBeGreaterThan(abiLog)
})

test('keeps earlier tag and Changesets marker when a later publish fails', async () => {
  const tagged: string[] = []
  const logs: string[] = []
  const alreadyPublished = new Set(['ghostty-webgpu@0.3.36', '@ghostty-webgpu/line-editor@0.0.4'])

  await expect(
    publishReleasePackages({
      root,
      isPublished: (spec) => alreadyPublished.has(spec),
      hasTag: () => false,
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

test('does not recreate an existing git tag while still emitting the Changesets marker', async () => {
  const gitCalls: string[] = []
  const logs: string[] = []
  const alreadyPublished = new Set([
    'ghostty-webgpu@0.3.36',
    '@ghostty-webgpu/line-editor@0.0.4',
    '@ghostty-webgpu/shaders@0.0.4',
  ])

  await publishReleasePackages({
    root,
    isPublished: (spec) => alreadyPublished.has(spec),
    hasTag: (tag) => tag === '@ghostty-webgpu/shader-abi@0.0.1',
    run: (command, args) => {
      if (command === 'git') gitCalls.push(args.join(' '))
    },
    log: (line) => logs.push(line),
  })

  expect(gitCalls).toEqual([])
  expect(logs).toContain('New tag: @ghostty-webgpu/shader-abi@0.0.1')
})
