import { createHash } from 'node:crypto'
import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { afterEach, describe, expect, it } from 'vitest'

import { canonicalObjectBytes } from '../canonicalize.js'
import type { NativeCompatibility, NativeResolverTarget } from '../host-compat.js'
import {
  APPROVED_TARGET_CEILINGS,
  NATIVE_EXECUTABLE_PATH,
  NATIVE_RESOURCES_ROOT,
  PINNED_THEME_FILE_COUNT,
  ResolverManifestError,
  loadVerifiedResolverBundle,
  validateNativeTargetManifest,
  type NativeArtifactFile,
  type NativeTargetManifest,
} from '../manifest.js'
import { GHOSTTY_CONFIG_UPSTREAM_REVISION } from '../types.js'

const roots: string[] = []
const THEME_BYTES = Buffer.from('background = #212121\n')
const THEME_SHA256 = createHash('sha256').update(THEME_BYTES).digest('hex')

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })))
})

function compatibility(target: NativeResolverTarget): NativeCompatibility {
  if (target.startsWith('darwin-')) {
    return { minimumProductVersion: '13.0.0', os: 'darwin' }
  }
  return { libc: 'none', os: 'linux' }
}

function identity(
  path: string,
  bytes: Buffer,
  mode: NativeArtifactFile['mode'],
  role: NativeArtifactFile['role'],
): NativeArtifactFile {
  return {
    bytes: bytes.length,
    mode,
    path,
    role,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  }
}

function themeName(index: number): string {
  return `Theme-${String(index).padStart(3, '0')}`
}

function pinnedThemeRecords(count: number = PINNED_THEME_FILE_COUNT): NativeArtifactFile[] {
  return Array.from({ length: count }, (_, index) => ({
    bytes: THEME_BYTES.length,
    mode: '0644' as const,
    path: `${NATIVE_RESOURCES_ROOT}/themes/${themeName(index)}`,
    role: 'resource' as const,
    sha256: THEME_SHA256,
  }))
}

function targetManifest(
  target: NativeResolverTarget,
  files: readonly NativeArtifactFile[],
): NativeTargetManifest {
  return {
    compatibility: compatibility(target),
    executablePath: NATIVE_EXECUTABLE_PATH,
    files,
    resourcesRoot: NATIVE_RESOURCES_ROOT,
    schemaVersion: 1,
    target,
    totalBytes: files.reduce((sum, file) => sum + file.bytes, 0),
    upstreamRevision: GHOSTTY_CONFIG_UPSTREAM_REVISION,
  }
}

async function createValidBundle(target: NativeResolverTarget = 'linux-x64'): Promise<{
  readonly moduleUrl: string
  readonly root: string
  readonly targetRoot: string
}> {
  const rawRoot = await mkdtemp(join(tmpdir(), 'ghostty-resolver-manifest-'))
  const root = await realpath(rawRoot)
  roots.push(root)
  const targetRoot = join(root, '.native', target)
  const executable = Buffer.from('verified executable')
  const themesDir = join(targetRoot, 'resources', 'themes')
  await mkdir(join(targetRoot, 'bin'), { recursive: true })
  await mkdir(themesDir, { recursive: true })
  await writeFile(join(targetRoot, NATIVE_EXECUTABLE_PATH), executable)
  await chmod(join(targetRoot, NATIVE_EXECUTABLE_PATH), 0o755)
  const themes = pinnedThemeRecords()
  await Promise.all(
    themes.map(async (entry) => {
      const fullPath = join(targetRoot, ...entry.path.split('/'))
      await writeFile(fullPath, THEME_BYTES)
      await chmod(fullPath, 0o644)
    }),
  )
  const files = [identity(NATIVE_EXECUTABLE_PATH, executable, '0755', 'executable')].concat(themes)
  const manifestPath = join(targetRoot, 'manifest.json')
  await writeFile(manifestPath, canonicalObjectBytes(targetManifest(target, files)))
  await chmod(manifestPath, 0o644)
  return {
    moduleUrl: pathToFileURL(join(root, 'dist/manifest.js')).href,
    root,
    targetRoot,
  }
}

describe('per-target native manifest schema', () => {
  it('accepts a valid per-target manifest with resourcesRoot parent and full pinned theme inventory', () => {
    const bin = identity(NATIVE_EXECUTABLE_PATH, Buffer.from('bin'), '0755', 'executable')
    const files = [bin].concat(pinnedThemeRecords())
    const parsed = validateNativeTargetManifest(targetManifest('linux-x64', files), 'linux-x64')
    expect(parsed.resourcesRoot).toBe('resources')
    expect(parsed.target).toBe('linux-x64')
  })

  it('rejects missing or incomplete theme inventories, manifest.json in files, nested ghostty/ themes, and bad resourcesRoot', () => {
    const bin = identity(NATIVE_EXECUTABLE_PATH, Buffer.from('bin'), '0755', 'executable')
    const fullThemes = pinnedThemeRecords()

    expect(() =>
      validateNativeTargetManifest(targetManifest('linux-x64', [bin]), 'linux-x64'),
    ).toThrow(ResolverManifestError)

    const shortThemes = [bin].concat(pinnedThemeRecords(PINNED_THEME_FILE_COUNT - 1))
    expect(() =>
      validateNativeTargetManifest(targetManifest('linux-x64', shortThemes), 'linux-x64'),
    ).toThrow(ResolverManifestError)

    const withManifest = targetManifest(
      'linux-x64',
      [bin, identity('manifest.json', Buffer.from('{}'), '0644', 'resource')].concat(fullThemes),
    )
    expect(() => validateNativeTargetManifest(withManifest, 'linux-x64')).toThrow(
      ResolverManifestError,
    )

    const nestedGhostty = targetManifest(
      'linux-x64',
      [bin]
        .concat(fullThemes.slice(0, PINNED_THEME_FILE_COUNT - 1))
        .concat([identity('resources/themes/ghostty/Afterglow', THEME_BYTES, '0644', 'resource')]),
    )
    expect(() => validateNativeTargetManifest(nestedGhostty, 'linux-x64')).toThrow(
      ResolverManifestError,
    )

    const wrongRoot = {
      ...targetManifest('linux-x64', [bin].concat(fullThemes)),
      resourcesRoot: 'resources/themes',
    }
    expect(() => validateNativeTargetManifest(wrongRoot, 'linux-x64')).toThrow(
      ResolverManifestError,
    )
  })

  it('enforces exact historical per-target ceilings and sorted unique files', () => {
    const overCeiling: NativeArtifactFile = {
      bytes: APPROVED_TARGET_CEILINGS['darwin-arm64'] + 1,
      mode: '0755',
      path: NATIVE_EXECUTABLE_PATH,
      role: 'executable',
      sha256: 'a'.repeat(64),
    }
    expect(() =>
      validateNativeTargetManifest(
        targetManifest('darwin-arm64', [overCeiling].concat(pinnedThemeRecords())),
        'darwin-arm64',
      ),
    ).toThrow(ResolverManifestError)

    const unsorted = targetManifest(
      'linux-x64',
      pinnedThemeRecords().concat([
        identity(NATIVE_EXECUTABLE_PATH, Buffer.from('b'), '0755', 'executable'),
      ]),
    )
    expect(() => validateNativeTargetManifest(unsorted, 'linux-x64')).toThrow(ResolverManifestError)
  })
})

describe('native bundle loading', () => {
  it('resolves ../native/<target> relative to dist/manifest.js and returns the resources parent', async () => {
    const bundle = await createValidBundle('linux-x64')
    await expect(loadVerifiedResolverBundle('linux-x64', bundle.moduleUrl)).resolves.toEqual({
      compatibility: compatibility('linux-x64'),
      cwd: bundle.targetRoot,
      executable: join(bundle.targetRoot, NATIVE_EXECUTABLE_PATH),
      resources: join(bundle.targetRoot, 'resources'),
      target: 'linux-x64',
    })

    await writeFile(join(bundle.targetRoot, 'resources/themes/Theme-000'), 'tampered')
    await expect(loadVerifiedResolverBundle('linux-x64', bundle.moduleUrl)).rejects.toThrow(
      ResolverManifestError,
    )
  })

  it('rejects extra files, wrong modes including setuid bits, and symlinks inside the bundle', async () => {
    const extra = await createValidBundle('linux-x64')
    await writeFile(join(extra.targetRoot, 'resources/themes/Unexpected'), 'extra')
    await chmod(join(extra.targetRoot, 'resources/themes/Unexpected'), 0o644)
    await expect(loadVerifiedResolverBundle('linux-x64', extra.moduleUrl)).rejects.toThrow(
      ResolverManifestError,
    )

    const badMode = await createValidBundle('linux-x64')
    await chmod(join(badMode.targetRoot, 'manifest.json'), 0o600)
    await expect(loadVerifiedResolverBundle('linux-x64', badMode.moduleUrl)).rejects.toThrow(
      ResolverManifestError,
    )

    const setuidExec = await createValidBundle('linux-x64')
    await chmod(join(setuidExec.targetRoot, NATIVE_EXECUTABLE_PATH), 0o4755)
    await expect(loadVerifiedResolverBundle('linux-x64', setuidExec.moduleUrl)).rejects.toThrow(
      ResolverManifestError,
    )

    const withSymlink = await createValidBundle('linux-x64')
    await symlink('Theme-000', join(withSymlink.targetRoot, 'resources/themes/Alias'))
    await expect(loadVerifiedResolverBundle('linux-x64', withSymlink.moduleUrl)).rejects.toThrow(
      ResolverManifestError,
    )
  })

  it('rejects symlinked .native and symlinked target directories', async () => {
    const source = await createValidBundle('linux-x64')
    const rawHost = await mkdtemp(join(tmpdir(), 'ghostty-resolver-symlink-native-'))
    const host = await realpath(rawHost)
    roots.push(host)
    await symlink(join(source.root, '.native'), join(host, '.native'))
    const hostModuleUrl = pathToFileURL(join(host, 'dist/manifest.js')).href
    await expect(loadVerifiedResolverBundle('linux-x64', hostModuleUrl)).rejects.toThrow(
      ResolverManifestError,
    )

    const rawTargetHost = await mkdtemp(join(tmpdir(), 'ghostty-resolver-symlink-target-'))
    const targetHost = await realpath(rawTargetHost)
    roots.push(targetHost)
    await mkdir(join(targetHost, '.native'), { recursive: true })
    await symlink(source.targetRoot, join(targetHost, '.native', 'linux-x64'))
    const targetHostModuleUrl = pathToFileURL(join(targetHost, 'dist/manifest.js')).href
    await expect(loadVerifiedResolverBundle('linux-x64', targetHostModuleUrl)).rejects.toThrow(
      ResolverManifestError,
    )
  })
})
