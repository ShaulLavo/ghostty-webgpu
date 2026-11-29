import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync } from 'node:fs'

export class BuildFailure extends Error {}

export type FileIdentity = {
  readonly bytes: number
  readonly sha256: string
}

export function fileIdentity(path: string): FileIdentity {
  const value = readFileSync(path)
  return { bytes: value.length, sha256: sha256(value) }
}

export function sha256(value: Buffer): string {
  return createHash('sha256').update(value).digest('hex')
}

export function assertIdentity(actual: FileIdentity, expected: FileIdentity, label: string): void {
  if (actual.bytes !== expected.bytes || actual.sha256 !== expected.sha256) {
    throw new BuildFailure(`${label} identity mismatch`)
  }
}

export function assertFile(path: string, bytes: number, digest: string, label: string): void {
  const actual = fileIdentity(path)
  if (actual.bytes !== bytes) throw new BuildFailure(`${label} length mismatch`)
  if (actual.sha256 !== digest) throw new BuildFailure(`${label} digest mismatch`)
}

export function canonicalJson(value: unknown): string {
  if (!value || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  const record = value as Readonly<Record<string, unknown>>
  const entries = Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
  return `{${entries.join(',')}}`
}

export function compareStringBytes(left: string, right: string): number {
  return Buffer.compare(Buffer.from(left), Buffer.from(right))
}

type NamedRecord = { readonly role: string; readonly name: string }
type IdentifiedRecord = { readonly role: string; readonly id: string }

export function recordOrder(
  left: NamedRecord | IdentifiedRecord,
  right: NamedRecord | IdentifiedRecord,
): number {
  const leftKey = `${left.role}\0${'id' in left ? left.id : left.name}`
  const rightKey = `${right.role}\0${'id' in right ? right.id : right.name}`
  return compareStringBytes(leftKey, rightKey)
}

export function run(command: string, argv: readonly string[]): string {
  const result = spawnSync(command, argv, {
    encoding: 'utf8',
    env: {
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_TERMINAL_PROMPT: '0',
      LANG: 'C',
      LC_ALL: 'C',
      PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
    },
    maxBuffer: 1024 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  if (result.status !== 0) throw new BuildFailure(subprocessFailure(command))
  return result.stdout
}

function subprocessFailure(command: string): string {
  if (command === 'git') return 'Git subprocess failed'
  if (command.endsWith('/zig')) return 'Zig version subprocess failed'
  return `${command.split('/').at(-1)} subprocess failed`
}

export function requiredEnvironment(name: string): string {
  const value = process.env[name]
  if (!value) throw new BuildFailure(`missing ${name} environment identity`)
  return value
}

export function lstatExists(path: string): boolean {
  try {
    lstatSync(path)
    return true
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')
      return false
    throw error
  }
}
