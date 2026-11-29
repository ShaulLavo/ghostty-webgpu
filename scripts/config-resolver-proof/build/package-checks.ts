import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ProofAcquisition, ProofInputRecord } from '../proof-contract'
import { assertIdentity, BuildFailure, fileIdentity, lstatExists } from './identity'
import { parseGitDependency } from './package-sources'

type PackageIdPrefix = 'zp-' | 'zs-' | 'zt-'

export function encodedPackageId(prefix: PackageIdPrefix, hash: string): string {
  const encoded = Buffer.from(hash, 'utf8').toString('hex')
  const id = `${prefix}${encoded}`
  if (id.length > 128) throw new BuildFailure('Zig package hash is too long for a recipe ID')
  return id
}

export function packageHashFromId(id: string, prefix: PackageIdPrefix): string {
  if (!id.startsWith(prefix)) throw new BuildFailure('Zig package recipe ID prefix is invalid')
  const encoded = id.slice(prefix.length)
  if (!encoded || encoded.length % 2 !== 0 || !/^[0-9a-f]+$/.test(encoded)) {
    throw new BuildFailure('Zig package recipe ID encoding is invalid')
  }
  const hash = Buffer.from(encoded, 'hex').toString('utf8')
  if (encodedPackageId(prefix, hash) !== id)
    throw new BuildFailure('Zig package recipe ID is invalid')
  return hash
}

export function sourceReference(expected: ProofInputRecord): string {
  const sources = expected.generation?.sources
  if (!sources || sources.length !== 2 || !sources.includes('tool:zig')) {
    throw new BuildFailure('dependency generation sources are invalid')
  }
  const source = sources.find((value) => value.startsWith('input:'))
  if (!source) throw new BuildFailure('dependency generation source is missing')
  return source.slice('input:'.length)
}

export function dependencyDeclarations(
  upstream: string,
  overlay: string,
): ReadonlyMap<string, string> {
  const paths: string[] = []
  collectNamedFiles(upstream, 'build.zig.zon', paths)
  collectNamedFiles(join(overlay, 'zig-pkg'), 'build.zig.zon', paths)
  const declarations = new Map<string, string>()
  const pattern = /\.url\s*=\s*"([^"]+)"\s*,[\s\S]{0,512}?\.hash\s*=\s*"([^"]+)"/g
  for (const path of paths) {
    const source = readFileSync(path, 'utf8')
    recordDependencyDeclarations(source, pattern, declarations)
  }
  return declarations
}

function recordDependencyDeclarations(
  source: string,
  pattern: RegExp,
  declarations: Map<string, string>,
): void {
  for (const match of source.matchAll(pattern)) {
    recordDependencyDeclaration(match, declarations)
  }
}

function recordDependencyDeclaration(
  match: RegExpMatchArray,
  declarations: Map<string, string>,
): void {
  const url = match[1]
  const hash = match[2]
  if (!url || !hash) throw new BuildFailure('invalid dependency declaration')
  const previous = declarations.get(hash)
  if (!previous || previous === url) {
    declarations.set(hash, url)
    return
  }
  const preferred = preferredDependencyUrl(previous, url)
  if (!preferred) throw new BuildFailure('dependency hash has multiple URLs')
  declarations.set(hash, preferred)
}

function preferredDependencyUrl(first: string, second: string): string | null {
  const mirror = [first, second].find((url) => mirrorRevision(url))
  const git = [first, second].find((url) => gitRevision(url))
  if (!mirror || !git) return null
  if (mirrorRevision(mirror) !== gitRevision(git)) return null
  return mirror
}

function mirrorRevision(url: string): string | null {
  if (!url.startsWith('https://deps.files.ghostty.org/')) return null
  return url.match(/([0-9a-f]{40})\.(?:tar\.gz|tgz)$/)?.[1] ?? null
}

function gitRevision(url: string): string | null {
  if (!url.startsWith('git+https://')) return null
  return url.match(/#([0-9a-f]{40})$/)?.[1] ?? null
}

function collectNamedFiles(root: string, name: string, paths: string[]): void {
  if (!lstatExists(root)) return
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.name === '.git') continue
    const path = join(root, entry.name)
    if (entry.isDirectory()) {
      collectNamedFiles(path, name, paths)
      continue
    }
    if (entry.isFile() && entry.name === name) paths.push(path)
  }
}

export function verifyPackageCache(
  upstream: string,
  overlay: string,
  globalCache: string,
  inputs: readonly ProofInputRecord[],
): void {
  verifyPackageCacheFiles(globalCache, inputs)
  const expected = inputs.filter((input) => input.role === 'dependency-archive')
  const declarations = dependencyDeclarations(upstream, overlay)
  for (const input of expected) verifyPackageDeclaration(input, declarations)
}

export function verifyPackageCacheFiles(
  globalCache: string,
  inputs: readonly ProofInputRecord[],
): void {
  const expected = inputs.filter((input) => input.role === 'dependency-archive')
  const root = join(globalCache, 'p')
  if (!lstatExists(root)) throw new BuildFailure('verified package cache is missing')
  const names = readdirSync(root).sort()
  if (names.length !== expected.length) throw new BuildFailure('verified package count mismatch')
  for (const name of names) verifyPackageCacheEntry(root, name, expected)
}

function verifyPackageCacheEntry(
  root: string,
  name: string,
  expected: readonly ProofInputRecord[],
): void {
  if (!name.endsWith('.tar.gz')) throw new BuildFailure('verified package name is invalid')
  const hash = name.slice(0, -'.tar.gz'.length)
  const input = expected.find((candidate) => candidate.id === encodedPackageId('zp-', hash))
  if (!input) throw new BuildFailure('verified package is not recorded')
  const path = join(root, name)
  if (!lstatSync(path).isFile()) throw new BuildFailure('verified package is not a regular file')
  const actual = fileIdentity(path)
  assertIdentity(actual, input, 'verified package')
}

function verifyPackageDeclaration(
  input: ProofInputRecord,
  declarations: ReadonlyMap<string, string>,
): void {
  const hash = packageHashFromId(input.id, 'zp-')
  const declaration = declarations.get(hash)
  if (!declaration) throw new BuildFailure('verified package declaration is missing')
  assertDeclaredAcquisition(input.acquisition, declaration)
}

function assertDeclaredAcquisition(acquisition: ProofAcquisition, declaration: string): void {
  if (acquisition.kind === 'official-download') {
    if (acquisition.url !== declaration) throw new BuildFailure('download declaration mismatch')
    return
  }
  if (acquisition.kind !== 'git') throw new BuildFailure('package acquisition kind is invalid')
  const git = parseGitDependency(declaration)
  if (!git) throw new BuildFailure('Git package declaration is invalid')
  if (git.repository !== acquisition.repository || git.revision !== acquisition.revision) {
    throw new BuildFailure('Git package declaration mismatch')
  }
}
