import { createHash } from 'node:crypto'
import { constants, type Stats } from 'node:fs'
import { lstat, open, readdir, realpath } from 'node:fs/promises'
import { isAbsolute, join, posix, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'

import { canonicalObjectBytes } from './canonicalize.js'
import {
  NATIVE_RESOLVER_TARGETS,
  normalizeVersion,
  type NativeCompatibility,
  type NativeResolverTarget,
} from './host-compat.js'
import { GHOSTTY_CONFIG_UPSTREAM_REVISION } from './types.js'

export const APPROVED_TARGET_CEILINGS = {
  'darwin-arm64': 2_097_152,
  'darwin-x64': 2_097_152,
  'linux-arm64': 8_388_608,
  'linux-x64': 9_437_184,
} as const satisfies Readonly<Record<NativeResolverTarget, number>>

export const NATIVE_EXECUTABLE_PATH = 'bin/ghostty-config-resolver' as const
export const NATIVE_RESOURCES_ROOT = 'resources' as const
export const PINNED_THEME_FILE_COUNT = 602 as const

const MANIFEST_FILENAME = 'manifest.json'
const MAXIMUM_MANIFEST_BYTES = 2 * 1024 * 1024
const MAXIMUM_FILES = 4_096
const MAXIMUM_PATH_BYTES = 240
const HASH_PATTERN = /^[0-9a-f]{64}$/

export interface NativeArtifactFile {
  readonly bytes: number
  readonly mode: '0644' | '0755'
  readonly path: string
  readonly role: 'executable' | 'resource'
  readonly sha256: string
}

export interface NativeTargetManifest {
  readonly compatibility: NativeCompatibility
  readonly executablePath: typeof NATIVE_EXECUTABLE_PATH
  readonly files: readonly NativeArtifactFile[]
  readonly resourcesRoot: typeof NATIVE_RESOURCES_ROOT
  readonly schemaVersion: 1
  readonly target: NativeResolverTarget
  readonly totalBytes: number
  readonly upstreamRevision: typeof GHOSTTY_CONFIG_UPSTREAM_REVISION
}

export interface VerifiedResolverBundle {
  readonly compatibility: NativeCompatibility
  readonly cwd: string
  readonly executable: string
  readonly resources: string
  readonly target: NativeResolverTarget
}

type JsonObject = Record<string, unknown>

export class ResolverManifestError extends Error {}

export async function loadVerifiedResolverBundle(
  target: NativeResolverTarget,
  moduleUrl: string = import.meta.url,
): Promise<VerifiedResolverBundle> {
  const packageRoot = await realpath(fileURLToPath(new URL('..', moduleUrl)))
  const nativeRoot = await requireRealSubdirectory(packageRoot, '.native')
  const targetRoot = await requireRealSubdirectory(nativeRoot, target)
  const manifestPath = join(targetRoot, MANIFEST_FILENAME)
  const manifestIdentity = await stableFileIdentity(manifestPath, MAXIMUM_MANIFEST_BYTES)
  if (manifestIdentity.bytes < 1) fail('native manifest is empty')
  if (octalMode(manifestIdentity.stats) !== '0644') fail('native manifest mode does not match')
  const manifest = validateNativeTargetManifest(
    parseJson(manifestIdentity.content, 'native manifest'),
    target,
  )
  if (!manifestIdentity.content.equals(canonicalObjectBytes(manifest))) {
    fail('native manifest is not canonical')
  }
  await verifyTargetFiles(targetRoot, target, manifest)
  return {
    compatibility: manifest.compatibility,
    cwd: targetRoot,
    executable: join(targetRoot, ...manifest.executablePath.split('/')),
    resources: join(targetRoot, ...manifest.resourcesRoot.split('/')),
    target,
  }
}

export function validateNativeTargetManifest(
  value: unknown,
  expectedTarget?: NativeResolverTarget,
): NativeTargetManifest {
  const manifest = objectValue(value, 'native manifest')
  exactKeys(
    manifest,
    [
      'compatibility',
      'executablePath',
      'files',
      'resourcesRoot',
      'schemaVersion',
      'target',
      'totalBytes',
      'upstreamRevision',
    ],
    'native manifest',
  )
  if (manifest.schemaVersion !== 1) fail('native manifest schema version does not match')
  if (manifest.upstreamRevision !== GHOSTTY_CONFIG_UPSTREAM_REVISION) {
    fail('native manifest upstream revision does not match')
  }
  const target = parseTarget(manifest.target, expectedTarget)
  if (manifest.executablePath !== NATIVE_EXECUTABLE_PATH) {
    fail(`${target} executablePath does not match`)
  }
  if (manifest.resourcesRoot !== NATIVE_RESOURCES_ROOT) {
    fail(`${target} resourcesRoot does not match`)
  }
  validateCompatibility(manifest.compatibility, target)
  const files = validateArtifactFiles(manifest.files, target)
  validateTargetFileRoles(files, target)
  integerValue(manifest.totalBytes, 0, APPROVED_TARGET_CEILINGS[target], `${target} totalBytes`)
  const total = files.reduce((sum, file) => safeSum(sum, file.bytes, `${target} file total`), 0)
  if (manifest.totalBytes !== total) fail(`${target} totalBytes does not match its files`)
  return manifest as unknown as NativeTargetManifest
}

function parseTarget(value: unknown, expected?: NativeResolverTarget): NativeResolverTarget {
  if (
    typeof value !== 'string' ||
    !NATIVE_RESOLVER_TARGETS.includes(value as NativeResolverTarget)
  ) {
    fail('native manifest target is unsupported')
  }
  const target = value as NativeResolverTarget
  if (expected && target !== expected) fail('native manifest target differs from requested target')
  return target
}

function validateCompatibility(value: unknown, target: NativeResolverTarget): NativeCompatibility {
  const compatibility = objectValue(value, `${target} compatibility`)
  if (compatibility.os === 'darwin') {
    exactKeys(compatibility, ['minimumProductVersion', 'os'], `${target} compatibility`)
    if (!target.startsWith('darwin-')) fail(`${target} compatibility OS does not match`)
    if (
      typeof compatibility.minimumProductVersion !== 'string' ||
      normalizeVersion(compatibility.minimumProductVersion) === null
    ) {
      fail(`${target} minimumProductVersion is not a canonical version`)
    }
    return compatibility as unknown as NativeCompatibility
  }
  if (compatibility.os !== 'linux' || !target.startsWith('linux-')) {
    fail(`${target} compatibility OS does not match`)
  }
  exactKeys(compatibility, ['libc', 'os'], `${target} compatibility`)
  if (compatibility.libc !== 'none') fail(`${target} compatibility libc must be none`)
  return compatibility as unknown as NativeCompatibility
}

function validateArtifactFiles(
  value: unknown,
  target: NativeResolverTarget,
): readonly NativeArtifactFile[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAXIMUM_FILES) {
    fail(`${target} files length is invalid`)
  }
  const paths = new Set<string>()
  let previous: string | null = null
  for (const [index, entry] of value.entries()) {
    const file = validateArtifactFileEntry(entry, `${target} files[${index}]`, target)
    if (paths.has(file.path) || (previous !== null && compareUtf8(previous, file.path) >= 0)) {
      fail(`${target} files are not sorted and unique`)
    }
    paths.add(file.path)
    previous = file.path
  }
  return value as unknown as readonly NativeArtifactFile[]
}

function validateArtifactFileEntry(
  value: unknown,
  label: string,
  target: NativeResolverTarget,
): NativeArtifactFile {
  const file = objectValue(value, label)
  exactKeys(file, ['bytes', 'mode', 'path', 'role', 'sha256'], label)
  enumValue(file.role, ['executable', 'resource'], `${label} role`)
  enumValue(file.mode, ['0644', '0755'], `${label} mode`)
  if (file.role === 'executable' && file.mode !== '0755') fail(`${target} executable mode differs`)
  if (file.role === 'resource' && file.mode !== '0644') fail(`${target} resource mode differs`)
  relativePathValue(file.path, `${label} path`)
  if (file.path === MANIFEST_FILENAME) fail(`${target} files must not list ${MANIFEST_FILENAME}`)
  integerValue(file.bytes, 0, APPROVED_TARGET_CEILINGS[target], `${label} bytes`)
  patternValue(file.sha256, HASH_PATTERN, `${label} sha256`)
  return file as unknown as NativeArtifactFile
}

function validateTargetFileRoles(
  files: readonly NativeArtifactFile[],
  target: NativeResolverTarget,
): void {
  const executables = files.filter((file) => file.role === 'executable')
  if (executables.length !== 1 || executables[0]?.path !== NATIVE_EXECUTABLE_PATH) {
    fail(`${target} executable record does not match`)
  }
  const themesPrefix = `${NATIVE_RESOURCES_ROOT}/themes/`
  let resourceCount = 0
  for (const file of files) {
    if (file.role !== 'resource') continue
    resourceCount += 1
    if (!file.path.startsWith(themesPrefix)) fail(`${target} resource escapes themes root`)
    const leaf = file.path.slice(themesPrefix.length)
    if (!leaf || leaf.includes('/')) fail(`${target} resource must sit directly under themes`)
  }
  if (resourceCount !== PINNED_THEME_FILE_COUNT) {
    fail(`${target} resource count does not match pinned theme inventory`)
  }
}

async function requireRealSubdirectory(parent: string, name: string): Promise<string> {
  const candidate = join(parent, name)
  const stats = await lstat(candidate)
  if (!stats.isDirectory() || stats.isSymbolicLink()) {
    fail(`${name} is not a regular directory`)
  }
  const resolved = await realpath(candidate)
  if (resolved !== candidate || !isContained(parent, resolved)) {
    fail(`${name} escapes its parent directory`)
  }
  return resolved
}

async function verifyTargetFiles(
  targetRoot: string,
  target: NativeResolverTarget,
  manifest: NativeTargetManifest,
): Promise<void> {
  const actual = await collectRegularFiles(targetRoot)
  const expected = new Map(manifest.files.map((file) => [file.path, file]))
  if (actual.length !== expected.size + 1) fail(`${target} packaged file count does not match`)
  let sawManifest = false
  for (const path of actual) {
    if (path === MANIFEST_FILENAME) {
      sawManifest = true
      continue
    }
    const file = expected.get(path)
    if (!file) fail(`${target} has an unexpected packaged file`)
    await verifyPackagedFile(targetRoot, path, file, target)
  }
  if (!sawManifest) fail(`${target} root manifest is missing`)
}

async function collectRegularFiles(root: string): Promise<readonly string[]> {
  const files: string[] = []
  await walkDirectory(root, '', files)
  return files.sort(compareUtf8)
}

async function walkDirectory(root: string, parent: string, files: string[]): Promise<void> {
  const directory = parent ? join(root, ...parent.split('/')) : root
  const entries = await readdir(directory, { withFileTypes: true })
  entries.sort((left, right) => compareUtf8(left.name, right.name))
  for (const entry of entries) {
    const path = parent ? `${parent}/${entry.name}` : entry.name
    if (entry.isSymbolicLink()) fail('native package contains a symlink')
    if (entry.isFile()) {
      files.push(path)
      continue
    }
    if (!entry.isDirectory()) fail('native package contains a special file')
    await walkDirectory(root, path, files)
  }
}

async function verifyPackagedFile(
  root: string,
  path: string,
  expected: NativeArtifactFile,
  target: NativeResolverTarget,
): Promise<void> {
  const absolute = join(root, ...path.split('/'))
  const resolved = await realpath(absolute)
  if (!isContained(root, resolved)) fail(`${target} packaged file escapes its root`)
  const identity = await stableFileIdentity(absolute, APPROVED_TARGET_CEILINGS[target])
  if (octalMode(identity.stats) !== expected.mode) {
    fail(`${target} packaged file mode does not match`)
  }
  if (identity.bytes !== expected.bytes || identity.sha256 !== expected.sha256) {
    fail(`${target} packaged file identity does not match`)
  }
}

async function stableFileIdentity(
  path: string,
  maximum: number,
): Promise<{
  readonly bytes: number
  readonly content: Buffer
  readonly sha256: string
  readonly stats: Stats
}> {
  const beforeLink = await lstat(path)
  if (!beforeLink.isFile() || beforeLink.isSymbolicLink()) fail('stable path is not a regular file')
  const noFollow = 'O_NOFOLLOW' in constants ? constants.O_NOFOLLOW : 0
  const handle = await open(path, constants.O_RDONLY | noFollow)
  try {
    const before = await handle.stat()
    if (!before.isFile() || before.size < 0 || before.size > maximum) {
      fail('stable file size is invalid')
    }
    const content = await handle.readFile()
    const after = await handle.stat()
    assertStableStats(before, after, content.length)
    return {
      bytes: content.length,
      content,
      sha256: createHash('sha256').update(content).digest('hex'),
      stats: after,
    }
  } finally {
    await handle.close()
  }
}

function assertStableStats(before: Stats, after: Stats, bytes: number): void {
  if (before.size !== bytes || after.size !== bytes) fail('stable file changed while reading')
  if (before.dev !== after.dev || before.ino !== after.ino) fail('stable file identity changed')
  if (before.mode !== after.mode || before.mtimeMs !== after.mtimeMs) {
    fail('stable file metadata changed')
  }
}

function octalMode(stats: Stats): string {
  // Include setuid/setgid/sticky bits so elevated modes like 04755 are rejected.
  return (stats.mode & 0o7777).toString(8).padStart(4, '0')
}

function relativePathValue(value: unknown, label: string): void {
  if (typeof value !== 'string') fail(`${label} is not a string`)
  if (Buffer.byteLength(value) < 1 || Buffer.byteLength(value) > MAXIMUM_PATH_BYTES) {
    fail(`${label} length is invalid`)
  }
  if (value.includes('\\') || isAbsolute(value) || posix.normalize(value) !== value) {
    fail(`${label} is not a normalized relative POSIX path`)
  }
  if (value.includes('\0')) fail(`${label} contains NUL`)
  const components = value.split('/')
  if (components.some((component) => !component || component === '.' || component === '..')) {
    fail(`${label} has an invalid component`)
  }
}

function objectValue(value: unknown, label: string): JsonObject {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`${label} is not an object`)
  const prototype = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) fail(`${label} is not a JSON object`)
  return value as JsonObject
}

function exactKeys(value: JsonObject, expected: readonly string[], label: string): void {
  const actual = Object.keys(value).sort()
  const sortedExpected = expected.toSorted()
  if (!isDeepStrictEqual(actual, sortedExpected)) fail(`${label} keys do not match`)
}

function integerValue(value: unknown, minimum: number, maximum: number, label: string): void {
  if (!Number.isSafeInteger(value) || (value as number) < minimum || (value as number) > maximum) {
    fail(`${label} is outside its bound`)
  }
}

function enumValue(value: unknown, allowed: readonly string[], label: string): void {
  if (typeof value !== 'string' || !allowed.includes(value)) fail(`${label} is unsupported`)
}

function patternValue(value: unknown, pattern: RegExp, label: string): void {
  if (typeof value !== 'string' || !pattern.test(value)) fail(`${label} does not match`)
}

function parseJson(bytes: Buffer, label: string): unknown {
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    fail(`${label} is not UTF-8`)
  }
  try {
    return JSON.parse(text)
  } catch {
    fail(`${label} is not JSON`)
  }
}

function safeSum(left: number, right: number, label: string): number {
  const total = left + right
  if (!Number.isSafeInteger(total)) fail(`${label} is outside its bound`)
  return total
}

function isContained(root: string, path: string): boolean {
  const child = relative(resolve(root), resolve(path))
  if (!child) return true
  return child !== '..' && !child.startsWith(`..${sep}`) && !isAbsolute(child)
}

function compareUtf8(left: string, right: string): number {
  return Buffer.compare(Buffer.from(left), Buffer.from(right))
}

function fail(message: string): never {
  throw new ResolverManifestError(message)
}
