import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { availableParallelism, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'

import { canonicalObjectBytes } from '../src/canonicalize.js'
import {
  selectResolverTarget,
  type NativeCompatibility,
  type NativeResolverTarget,
} from '../src/host-compat.js'
import {
  NATIVE_EXECUTABLE_PATH,
  NATIVE_RESOURCES_ROOT,
  validateNativeTargetManifest,
  type NativeArtifactFile,
  type NativeTargetManifest,
} from '../src/manifest.js'
import { GHOSTTY_CONFIG_UPSTREAM_REVISION } from '../src/types.js'

interface PinConfig {
  readonly upstream: { readonly repository: string; readonly revision: string }
  readonly zigVersion: string
  readonly themes: {
    readonly bytes: number
    readonly fileCount: number
    readonly prefix: string
    readonly sha256: string
    readonly url: string
  }
  readonly targets: Readonly<
    Record<
      NativeResolverTarget,
      {
        readonly maxBytes: number
        readonly minimumProductVersion?: string
        readonly triple: string
      }
    >
  >
}

interface BuildOptions {
  readonly jobs: number
  readonly source: string | null
  readonly themes: string | null
  readonly zig: string
}

interface ArchiveEntry {
  readonly bytes: number
  readonly name: string
  readonly kind: 'dir' | 'file'
}

const packageDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const nativeDir = join(packageDir, 'native')
const pin: PinConfig = JSON.parse(readFileSync(join(nativeDir, 'pin.json'), 'utf8'))

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2))
  const target = selectResolverTarget(process.platform, process.arch)
  if (!target) throw new Error(`Unsupported host platform: ${process.platform}-${process.arch}`)
  verifyZigVersion(options.zig)

  const workDir = mkdtempSync(join(tmpdir(), 'ghostty-config-resolver-build-'))
  try {
    const overlayDir = join(workDir, 'upstream')
    prepareUpstreamOverlay(options.source, workDir, overlayDir)
    const builtBinary = compileHelper(options.zig, target, options.jobs, workDir, overlayDir)
    stripBinary(builtBinary, target)
    const themesArchive = await resolveThemesArchive(options.themes, workDir)
    const expectedThemes = inspectThemesArchive(themesArchive)
    const bundleRoot = stageTargetBundle(
      workDir,
      target,
      builtBinary,
      themesArchive,
      expectedThemes,
    )
    const finalTargetDir = join(packageDir, '.native', target)
    mkdirSync(dirname(finalTargetDir), { recursive: true })
    rmSync(finalTargetDir, { force: true, recursive: true })
    moveDirectory(bundleRoot, finalTargetDir)
    const size = statSync(join(finalTargetDir, NATIVE_EXECUTABLE_PATH)).size
    console.log(`Built ${target} bundle at ${finalTargetDir} (binary ${size} bytes).`)
  } finally {
    rmSync(workDir, { force: true, recursive: true })
  }
}

function parseArgs(argv: readonly string[]): BuildOptions {
  let jobs = Math.min(4, availableParallelism())
  let source: string | null = null
  let themes: string | null = null
  let zig = 'zig'
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index]
    const value = argv[index + 1]
    if (flag === '--jobs' && value) {
      jobs = parsePositiveInt(value, flag)
      index += 1
      continue
    }
    if (flag === '--source' && value) {
      source = resolve(value)
      index += 1
      continue
    }
    if (flag === '--themes' && value) {
      themes = resolve(value)
      index += 1
      continue
    }
    if (flag === '--zig' && value) {
      zig = value
      index += 1
      continue
    }
    throw new Error(`Unsupported argument: ${flag ?? ''}`)
  }
  return { jobs, source, themes, zig }
}

function parsePositiveInt(value: string, flag: string): number {
  const parsed = Number.parseInt(value, 10)
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new Error(`Invalid ${flag} value: ${value}`)
  }
  return parsed
}

function verifyZigVersion(zigPath: string): void {
  const actual = execFileSync(zigPath, ['version'], { encoding: 'utf8' }).trim()
  if (actual !== pin.zigVersion) {
    throw new Error(`Expected Zig ${pin.zigVersion}, got ${actual}`)
  }
}

function prepareUpstreamOverlay(
  sourceDir: string | null,
  workDir: string,
  overlayDir: string,
): void {
  const repoDir = sourceDir ?? fetchUpstreamRepo(workDir)
  const commitType = execFileSync('git', ['-C', repoDir, 'cat-file', '-t', pin.upstream.revision], {
    encoding: 'utf8',
  }).trim()
  if (commitType !== 'commit') {
    throw new Error(`Pinned revision ${pin.upstream.revision} is not a commit in ${repoDir}`)
  }
  mkdirSync(overlayDir, { recursive: true })
  const archiveTar = join(workDir, 'upstream-tree.tar')
  execFileSync('git', ['-C', repoDir, 'archive', '--output', archiveTar, pin.upstream.revision])
  execFileSync('tar', ['-xf', archiveTar, '-C', overlayDir])
  copyFileSync(join(nativeDir, 'build.zig'), join(overlayDir, 'build.zig'))
  copyFileSync(join(nativeDir, 'main.zig'), join(overlayDir, 'main.zig'))
}

function fetchUpstreamRepo(workDir: string): string {
  const repoDir = join(workDir, 'ghostty-git')
  mkdirSync(repoDir, { recursive: true })
  execFileSync('git', ['init', '--quiet', repoDir])
  execFileSync(
    'git',
    ['-C', repoDir, 'fetch', '--depth=1', pin.upstream.repository, pin.upstream.revision],
    { stdio: 'inherit' },
  )
  return repoDir
}

function compileHelper(
  zigPath: string,
  target: NativeResolverTarget,
  jobs: number,
  workDir: string,
  overlayDir: string,
): string {
  const localCache = join(workDir, 'zig-cache')
  const globalCache = join(workDir, 'zig-global-cache')
  const prefixDir = join(workDir, 'zig-prefix')
  mkdirSync(localCache, { recursive: true })
  mkdirSync(globalCache, { recursive: true })
  mkdirSync(prefixDir, { recursive: true })
  const triple = pin.targets[target].triple
  execFileSync(
    zigPath,
    [
      'build',
      `-j${jobs}`,
      '-Doptimize=ReleaseSafe',
      `-Dtarget=${triple}`,
      '--cache-dir',
      localCache,
      '--global-cache-dir',
      globalCache,
      '--prefix',
      prefixDir,
    ],
    { cwd: overlayDir, stdio: 'inherit' },
  )
  const binary = join(prefixDir, NATIVE_EXECUTABLE_PATH)
  if (!existsSync(binary)) throw new Error(`Expected built binary at ${binary}`)
  return binary
}

function stripBinary(binaryPath: string, target: NativeResolverTarget): void {
  const args = target.startsWith('darwin-') ? ['-x', binaryPath] : ['--strip-all', binaryPath]
  execFileSync('strip', args, { stdio: 'inherit' })
  chmodSync(binaryPath, 0o755)
}

async function resolveThemesArchive(localPath: string | null, workDir: string): Promise<string> {
  const targetPath = localPath ?? join(workDir, 'ghostty-themes.tgz')
  if (!localPath) {
    const response = await fetch(pin.themes.url)
    if (!response.ok) {
      throw new Error(`Failed to fetch themes archive (${response.status}): ${pin.themes.url}`)
    }
    const downloaded = Buffer.from(await response.arrayBuffer())
    writeFileSync(targetPath, downloaded)
  }
  const bytes = readFileSync(targetPath)
  if (bytes.length !== pin.themes.bytes) {
    throw new Error(
      `Themes archive byte length mismatch: expected ${pin.themes.bytes}, got ${bytes.length}`,
    )
  }
  const digest = sha256(bytes)
  if (digest !== pin.themes.sha256) {
    throw new Error(`Themes archive SHA-256 mismatch: expected ${pin.themes.sha256}, got ${digest}`)
  }
  return targetPath
}

function inspectThemesArchive(archivePath: string): ReadonlyMap<string, number> {
  const tarBuffer = gunzipSync(readFileSync(archivePath))
  const entries = parseTarInventory(tarBuffer)
  const files = new Map<string, number>()
  let sawRootDir = false
  for (const entry of entries) {
    const normalized = entry.name.replace(/^\.\//, '')
    assertSafeArchivePath(normalized)
    if (entry.kind === 'dir') {
      if (normalized !== pin.themes.prefix && normalized !== pin.themes.prefix.slice(0, -1)) {
        throw new Error(`Unexpected directory in themes archive: ${entry.name}`)
      }
      if (sawRootDir) throw new Error(`Duplicate directory in themes archive: ${entry.name}`)
      sawRootDir = true
      continue
    }
    if (!normalized.startsWith(pin.themes.prefix)) {
      throw new Error(`Theme entry escapes ${pin.themes.prefix}: ${entry.name}`)
    }
    const leaf = normalized.slice(pin.themes.prefix.length)
    if (!leaf || leaf.includes('/')) {
      throw new Error(`Theme entry must sit directly under ${pin.themes.prefix}: ${entry.name}`)
    }
    if (files.has(leaf)) throw new Error(`Duplicate theme entry in archive: ${leaf}`)
    files.set(leaf, entry.bytes)
  }
  if (!sawRootDir) throw new Error(`Missing ${pin.themes.prefix} directory in themes archive`)
  if (files.size !== pin.themes.fileCount) {
    throw new Error(`Expected ${pin.themes.fileCount} theme files, got ${files.size}`)
  }
  return files
}

function parseTarInventory(tar: Buffer): readonly ArchiveEntry[] {
  const entries: ArchiveEntry[] = []
  let offset = 0
  let nextPath: string | null = null
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512)
    if (header.every((byte) => byte === 0)) break
    const typeFlag = String.fromCharCode(header[156]!)
    const size = parseTarSize(header.subarray(124, 136))
    const dataStart = offset + 512
    const dataEnd = dataStart + size
    if (dataEnd > tar.length) throw new Error('Truncated tar entry in themes archive')
    const rawName = nextPath ?? readTarName(header)
    nextPath = null
    if (typeFlag === 'x') {
      nextPath = parsePaxPath(tar.subarray(dataStart, dataEnd).toString('utf8'))
    } else if (typeFlag === 'L') {
      nextPath = readCString(tar.subarray(dataStart, dataEnd))
    } else if (typeFlag === '5') {
      entries.push({ bytes: size, kind: 'dir', name: rawName })
    } else if (typeFlag === '0' || typeFlag === '\0') {
      entries.push({ bytes: size, kind: 'file', name: rawName })
    } else if (typeFlag !== 'g') {
      throw new Error(`Unsupported tar entry type '${typeFlag}' for ${rawName}`)
    }
    offset = dataStart + Math.ceil(size / 512) * 512
  }
  return entries
}

function readTarName(header: Buffer): string {
  const name = readCString(header.subarray(0, 100))
  const prefix = readCString(header.subarray(345, 500))
  return prefix ? `${prefix}/${name}` : name
}

function readCString(slice: Buffer): string {
  const zero = slice.indexOf(0)
  const end = zero < 0 ? slice.length : zero
  return slice.subarray(0, end).toString('utf8')
}

function parseTarSize(slice: Buffer): number {
  if ((slice[0]! & 0x80) !== 0) throw new Error('Binary base-256 tar sizes are unsupported')
  const octal = readCString(slice).trim()
  if (!octal) return 0
  const parsed = Number.parseInt(octal, 8)
  if (!Number.isSafeInteger(parsed) || parsed < 0) throw new Error(`Invalid tar size: ${octal}`)
  return parsed
}

function parsePaxPath(text: string): string | null {
  for (const line of text.split('\n')) {
    const space = line.indexOf(' ')
    if (space < 0) continue
    const pair = line.slice(space + 1)
    if (pair.startsWith('path=')) return pair.slice(5)
  }
  return null
}

function assertSafeArchivePath(path: string): void {
  if (!path || path.startsWith('/') || path.includes('\\') || path.includes('\0')) {
    throw new Error(`Unsafe themes archive path: ${path}`)
  }
  const parts = path.split('/').filter((segment) => segment.length > 0)
  if (parts.some((segment) => segment === '.' || segment === '..')) {
    throw new Error(`Path traversal in themes archive: ${path}`)
  }
}

function stageTargetBundle(
  workDir: string,
  target: NativeResolverTarget,
  builtBinary: string,
  themesArchive: string,
  expectedThemes: ReadonlyMap<string, number>,
): string {
  const stageRoot = join(workDir, 'stage-bundle')
  const binPath = join(stageRoot, NATIVE_EXECUTABLE_PATH)
  const themesDir = join(stageRoot, NATIVE_RESOURCES_ROOT, 'themes')
  mkdirSync(dirname(binPath), { recursive: true })
  mkdirSync(themesDir, { recursive: true })
  copyFileSync(builtBinary, binPath)
  chmodSync(binPath, 0o755)
  execFileSync('tar', ['-xzf', themesArchive, '--strip-components=1', '-C', themesDir])
  const files = buildFileRecords(binPath, themesDir, expectedThemes)
  const totalBytes = files.reduce((sum, file) => sum + file.bytes, 0)
  const ceiling = pin.targets[target].maxBytes
  if (totalBytes > ceiling) {
    throw new Error(`${target} bundle size ${totalBytes} exceeds ceiling ${ceiling}`)
  }
  const manifest = buildManifest(target, files, totalBytes)
  const validated = validateNativeTargetManifest(manifest, target)
  const manifestPath = join(stageRoot, 'manifest.json')
  writeFileSync(manifestPath, canonicalObjectBytes(validated))
  chmodSync(manifestPath, 0o644)
  return stageRoot
}

function buildFileRecords(
  binPath: string,
  themesDir: string,
  expectedThemes: ReadonlyMap<string, number>,
): readonly NativeArtifactFile[] {
  const binBytes = readFileSync(binPath)
  const records: NativeArtifactFile[] = [
    {
      bytes: binBytes.length,
      mode: '0755',
      path: NATIVE_EXECUTABLE_PATH,
      role: 'executable',
      sha256: sha256(binBytes),
    },
  ]
  const extracted = readdirSync(themesDir, { withFileTypes: true })
  if (extracted.length !== expectedThemes.size) {
    throw new Error(
      `Extracted theme count ${extracted.length} differs from archive ${expectedThemes.size}`,
    )
  }
  for (const entry of extracted) {
    if (!entry.isFile() || entry.isSymbolicLink()) {
      throw new Error(`Extracted theme entry is not a regular file: ${entry.name}`)
    }
    const expectedSize = expectedThemes.get(entry.name)
    if (expectedSize === undefined) {
      throw new Error(`Extracted theme not present in archive inventory: ${entry.name}`)
    }
    const themePath = join(themesDir, entry.name)
    chmodSync(themePath, 0o644)
    const themeBytes = readFileSync(themePath)
    if (themeBytes.length !== expectedSize) {
      throw new Error(`Extracted theme byte length mismatch for ${entry.name}`)
    }
    records.push({
      bytes: themeBytes.length,
      mode: '0644',
      path: `${NATIVE_RESOURCES_ROOT}/themes/${entry.name}`,
      role: 'resource',
      sha256: sha256(themeBytes),
    })
  }
  records.sort((left, right) => Buffer.compare(Buffer.from(left.path), Buffer.from(right.path)))
  return records
}

function buildManifest(
  target: NativeResolverTarget,
  files: readonly NativeArtifactFile[],
  totalBytes: number,
): NativeTargetManifest {
  const compatibility: NativeCompatibility = target.startsWith('darwin-')
    ? { minimumProductVersion: pin.targets[target].minimumProductVersion ?? '13.0.0', os: 'darwin' }
    : { libc: 'none', os: 'linux' }
  return {
    compatibility,
    executablePath: NATIVE_EXECUTABLE_PATH,
    files,
    resourcesRoot: NATIVE_RESOURCES_ROOT,
    schemaVersion: 1,
    target,
    totalBytes,
    upstreamRevision: GHOSTTY_CONFIG_UPSTREAM_REVISION,
  }
}

function moveDirectory(source: string, destination: string): void {
  try {
    renameSync(source, destination)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error
    cpSync(source, destination, { recursive: true })
    rmSync(source, { force: true, recursive: true })
  }
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

await main()
