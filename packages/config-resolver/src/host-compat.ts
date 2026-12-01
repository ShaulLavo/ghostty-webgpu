import { spawnSync } from 'node:child_process'

export const NATIVE_RESOLVER_TARGETS = [
  'darwin-arm64',
  'darwin-x64',
  'linux-arm64',
  'linux-x64',
] as const

export type NativeResolverTarget = (typeof NATIVE_RESOLVER_TARGETS)[number]

export type NativeCompatibility =
  | { readonly minimumProductVersion: string; readonly os: 'darwin' }
  | { readonly libc: 'none'; readonly os: 'linux' }

export interface HostCompatibilityDependencies {
  readonly macosVersion: () => string | null
}

const DEFAULT_HOST_DEPENDENCIES: HostCompatibilityDependencies = {
  macosVersion: detectMacosVersion,
}

export function selectResolverTarget(
  platform: string,
  architecture: string,
): NativeResolverTarget | null {
  const target = `${platform}-${architecture}`
  if (!NATIVE_RESOLVER_TARGETS.includes(target as NativeResolverTarget)) return null
  return target as NativeResolverTarget
}

export function hostSupportsCompatibility(
  compatibility: NativeCompatibility,
  dependencies: HostCompatibilityDependencies = DEFAULT_HOST_DEPENDENCIES,
): boolean {
  if (compatibility.os === 'linux') return compatibility.libc === 'none'
  const actual = dependencies.macosVersion()
  if (!actual) return false
  return compareVersions(actual, compatibility.minimumProductVersion) >= 0
}

export function normalizeVersion(value: string): string | null {
  const match = /^(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})(?:\.(0|[1-9][0-9]{0,4}))?$/.exec(
    value.trim(),
  )
  if (!match) return null
  const parts = [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)]
  if (parts.some((part) => part > 65_535)) return null
  return parts.join('.')
}

function detectMacosVersion(): string | null {
  const result = spawnSync('/usr/bin/sw_vers', ['-productVersion'], {
    encoding: 'utf8',
    env: { LANG: 'C', LC_ALL: 'C' },
    maxBuffer: 1_024,
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: 500,
  })
  if (result.status !== 0) return null
  return normalizeVersion(result.stdout)
}

function compareVersions(left: string, right: string): number {
  const leftParts = versionParts(left)
  const rightParts = versionParts(right)
  if (!leftParts || !rightParts) return -1
  for (let index = 0; index < leftParts.length; index += 1) {
    const difference = leftParts[index]! - rightParts[index]!
    if (difference !== 0) return difference
  }
  return 0
}

function versionParts(value: string): readonly [number, number, number] | null {
  const normalized = normalizeVersion(value)
  if (!normalized) return null
  const parts = normalized.split('.').map(Number)
  return [parts[0]!, parts[1]!, parts[2]!]
}
