import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { bumpVersion, changelogSection, parseChangeset, versionPackages } from './version-packages'

const changesetBin = join(import.meta.dirname, '../../node_modules/.bin/changeset')

let root: string

async function writeJson(path: string, value: unknown): Promise<void> {
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`)
}

async function readJson(path: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>
}

async function writeChangeset(id: string, source: string): Promise<void> {
  await writeFile(join(root, '.changeset', `${id}.md`), source)
}

async function changesetFiles(): Promise<string[]> {
  const files = await readdir(join(root, '.changeset'))
  return files.filter((file) => file.endsWith('.md')).toSorted()
}

function git(...args: string[]): string {
  return execFileSync(
    'git',
    ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid'].concat(args),
    { cwd: root, encoding: 'utf8' },
  )
}

function commitAll(): void {
  git('add', '-A')
  git('commit', '-q', '--allow-empty', '-m', 'fixture')
}

/** Runs the real Changesets CLI and skips the lockfile refresh, which needs a registry. */
async function version(): Promise<string[][]> {
  const calls: string[][] = []
  await versionPackages({
    root,
    run: (command, args, cwd) => {
      calls.push([command].concat(args))
      if (command !== 'bunx') return
      const [, ...rest] = args
      try {
        execFileSync(changesetBin, rest, { cwd, stdio: 'pipe' })
      } catch (error) {
        // The CLI prints its error to stdout; surface it for the assertions.
        throw new Error(String((error as { stdout?: unknown }).stdout), { cause: error })
      }
    },
  })
  return calls
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'ghostty-version-'))
  await mkdir(join(root, '.changeset'))
  await mkdir(join(root, 'packages/addon'), { recursive: true })
  await writeJson(join(root, 'package.json'), {
    name: 'ghostty-webgpu',
    version: '0.3.38',
    workspaces: { packages: ['packages/*'] },
  })
  // Changesets only treats a directory with a bun.lock as a Bun monorepo whose root is excluded.
  await writeFile(join(root, 'bun.lock'), '{}\n')
  await writeFile(join(root, 'CHANGELOG.md'), '# ghostty-webgpu\n\n## 0.3.34\n\n- Older entry.\n')
  await writeJson(join(root, 'packages/addon/package.json'), {
    name: '@ghostty-webgpu/addon',
    version: '0.0.4',
    peerDependencies: { 'ghostty-webgpu': '^0.3.32' },
  })
  await writeJson(join(root, '.changeset/config.json'), {
    changelog: false,
    commit: false,
    access: 'public',
    baseBranch: 'main',
    updateInternalDependencies: 'patch',
    ignore: [],
  })
  git('init', '-q')
  commitAll()
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

test('the real Changesets CLI rejects a root changeset, which is why the root is versioned here', async () => {
  await writeChangeset('root-fix', "---\n'ghostty-webgpu': patch\n---\n\nFix the root.\n")
  const output = (() => {
    try {
      execFileSync(changesetBin, ['version'], { cwd: root, stdio: 'pipe' })
      return ''
    } catch (error) {
      return String((error as { stdout?: unknown }).stdout)
    }
  })()
  expect(output).toContain(
    'Found changeset root-fix for package ghostty-webgpu which is not in the workspace',
  )
})

test('versions a root-only changeset without Changesets and consumes it', async () => {
  await writeChangeset(
    'root-fix',
    "---\n'ghostty-webgpu': patch\n---\n\nLet hosts replace the clear action.\nSecond line.\n",
  )

  commitAll()
  const calls = await version()

  expect(calls).toEqual([['bun', 'install', '--lockfile-only']])
  expect((await readJson(join(root, 'package.json'))).version).toBe('0.3.39')
  expect(await readFile(join(root, 'CHANGELOG.md'), 'utf8')).toBe(
    '# ghostty-webgpu\n\n## 0.3.39\n\n### Patch Changes\n\n- Let hosts replace the clear action.\n  Second line.\n\n## 0.3.34\n\n- Older entry.\n',
  )
  expect(await changesetFiles()).toEqual([])
  expect((await readJson(join(root, 'packages/addon/package.json'))).version).toBe('0.0.4')
})

test('splits a mixed changeset so Changesets versions the workspace package and the root takes the highest bump', async () => {
  await writeChangeset(
    'mixed',
    "---\n'ghostty-webgpu': patch\n'@ghostty-webgpu/addon': minor\n---\n\nShared change.\n",
  )
  await writeChangeset('root-feature', '---\n"ghostty-webgpu": minor\n---\n\nNew root API.\n')
  await writeChangeset('addon-only', "---\n'@ghostty-webgpu/addon': patch\n---\n\nAddon fix.\n")
  commitAll()

  await version()

  expect((await readJson(join(root, 'package.json'))).version).toBe('0.4.0')
  expect((await readJson(join(root, 'packages/addon/package.json'))).version).toBe('0.1.0')
  const changelog = await readFile(join(root, 'CHANGELOG.md'), 'utf8')
  expect(changelog).toContain(
    '## 0.4.0\n\n### Minor Changes\n\n- New root API.\n\n### Patch Changes\n\n- Shared change.\n\n## 0.3.34',
  )
  expect(await changesetFiles()).toEqual([])
})

test('leaves workspace-only changesets to Changesets and the root untouched', async () => {
  await writeChangeset('addon-only', "---\n'@ghostty-webgpu/addon': patch\n---\n\nAddon fix.\n")
  commitAll()

  await version()

  expect((await readJson(join(root, 'package.json'))).version).toBe('0.3.38')
  expect(await readFile(join(root, 'CHANGELOG.md'), 'utf8')).not.toContain('0.3.39')
  expect((await readJson(join(root, 'packages/addon/package.json'))).version).toBe('0.0.5')
})

test('rejects malformed changesets before touching any file', async () => {
  await writeChangeset('bad', "---\n'ghostty-webgpu': huge\n---\n\nNope.\n")
  commitAll()
  await expect(version()).rejects.toThrow(/invalid version type "huge"/)
  expect((await readJson(join(root, 'package.json'))).version).toBe('0.3.38')
  expect(await changesetFiles()).toEqual(['bad.md'])
})

test('accepts any frontmatter YAML the Changesets parser accepts', async () => {
  await writeChangeset('quoted-bump', '---\nghostty-webgpu: "patch"\n---\n\nQuoted bump.\n')
  await writeChangeset(
    'commented',
    "---\nghostty-webgpu : minor # root note\n'@ghostty-webgpu/addon': patch # addon note\n---\n\nCommented.\n",
  )
  commitAll()

  await version()

  expect((await readJson(join(root, 'package.json'))).version).toBe('0.4.0')
  expect((await readJson(join(root, 'packages/addon/package.json'))).version).toBe('0.0.5')
  expect(await changesetFiles()).toEqual([])
})

test('refuses a dirty checkout, so a run after a partial Changesets failure cannot double-bump', async () => {
  await writeChangeset(
    'mixed',
    "---\n'ghostty-webgpu': minor\n'@ghostty-webgpu/addon': patch\n---\n\nShared.\n",
  )
  commitAll()
  // A late failure: Changesets writes the addon bump, then the run dies before finishing.
  await expect(
    versionPackages({
      root,
      run: (_command, args, cwd) => {
        execFileSync(changesetBin, args.slice(1), { cwd, stdio: 'pipe' })
        throw new Error('late failure')
      },
    }),
  ).rejects.toThrow(/late failure/)
  expect((await readJson(join(root, 'packages/addon/package.json'))).version).toBe('0.0.5')

  await expect(version()).rejects.toThrow(/needs a clean checkout/)

  expect((await readJson(join(root, 'packages/addon/package.json'))).version).toBe('0.0.5')

  // The recovery the error message gives, with a staged write to prove it resets the index too.
  git('add', 'packages/addon/package.json')
  git('restore', '--source=HEAD', '--staged', '--worktree', '.')
  git('clean', '-qfd')
  await version()

  expect((await readJson(join(root, 'package.json'))).version).toBe('0.4.0')
  expect((await readJson(join(root, 'packages/addon/package.json'))).version).toBe('0.0.5')
  expect(await changesetFiles()).toEqual([])
})

test('refuses uncommitted changesets before touching any file', async () => {
  // Even when local Git config hides untracked files from plain `git status`.
  git('config', 'status.showUntrackedFiles', 'no')
  await writeChangeset('root-fix', "---\n'ghostty-webgpu': patch\n---\n\nRoot fix.\n")
  await expect(version()).rejects.toThrow(/needs a clean checkout/)
  expect(await changesetFiles()).toEqual(['root-fix.md'])
  expect((await readJson(join(root, 'package.json'))).version).toBe('0.3.38')
})

test('parses, bumps and formats like Changesets', () => {
  expect(parseChangeset('x', '---\n---\n\nEmpty.\n').releases.size).toBe(0)
  expect(() => parseChangeset('x', 'no frontmatter')).toThrow(/missing or invalid frontmatter/)
  expect(bumpVersion('0.3.38', 'major')).toBe('1.0.0')
  expect(bumpVersion('1.2.3', 'minor')).toBe('1.3.0')
  expect(() => bumpVersion('1.0.0-beta.1', 'patch')).toThrow(/non-release/)
  expect(changelogSection('1.0.0', [{ bump: 'major', summary: 'Break.' }])).toBe(
    '## 1.0.0\n\n### Major Changes\n\n- Break.',
  )
})
