import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const fingerprintPattern = /^[0-9a-f]{16}$/
const baselineFile = '.jscpd-baseline.json'
const nativeArguments = [
  '--config',
  '.jscpd.json',
  '--baseline',
  baselineFile,
  '--fail-on-new-clones',
  '0',
  '--fail-on-empty',
]

type JsonObject = { readonly [key: string]: unknown }

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseFingerprintMap(value: unknown, label: string): Record<string, number> {
  if (!isObject(value)) throw new Error(`${label} must be an object`)
  const fingerprints: Record<string, number> = {}
  for (const [fingerprint, count] of Object.entries(value)) {
    if (!fingerprintPattern.test(fingerprint)) {
      throw new Error(`${label} has malformed fingerprint: ${fingerprint}`)
    }
    if (typeof count !== 'number' || !Number.isSafeInteger(count) || count <= 0) {
      throw new Error(`${label} count for ${fingerprint} must be a positive safe integer`)
    }
    fingerprints[fingerprint] = count
  }
  return fingerprints
}

function parseVersionAndFingerprints(value: unknown, label: string): Record<string, number> {
  if (!isObject(value)) throw new Error(`${label} must be an object`)
  if (value.version !== 1) throw new Error(`${label} version must be 1`)
  return parseFingerprintMap(value.fingerprints, `${label}.fingerprints`)
}

function validateReasons(value: unknown, fingerprints: Readonly<Record<string, number>>): void {
  if (!isObject(value)) throw new Error('baseline.reasons must be an object')
  for (const [fingerprint, reason] of Object.entries(value)) {
    if (!Object.hasOwn(fingerprints, fingerprint)) {
      throw new Error(`baseline.reasons has orphan fingerprint: ${fingerprint}`)
    }
    if (typeof reason !== 'string' || reason.length === 0 || reason !== reason.trim()) {
      throw new Error(`baseline reason for ${fingerprint} must be a trimmed, nonempty string`)
    }
    if (/[\r\n\u2028\u2029]/.test(reason)) {
      throw new Error(`baseline reason for ${fingerprint} must be single-line`)
    }
  }
  for (const fingerprint of Object.keys(fingerprints)) {
    if (!Object.hasOwn(value, fingerprint)) {
      throw new Error(`baseline is missing a reason for ${fingerprint}`)
    }
  }
}

function parseBaseline(value: unknown, label = 'baseline'): Record<string, number> {
  const fingerprints = parseVersionAndFingerprints(value, label)
  if (!isObject(value)) throw new Error(`${label} must be an object`)
  validateReasons(value.reasons, fingerprints)
  return fingerprints
}

function compareAllowances(
  current: Readonly<Record<string, number>>,
  base: Readonly<Record<string, number>>,
): void {
  for (const [fingerprint, count] of Object.entries(current)) {
    const baseCount = base[fingerprint]
    if (baseCount === undefined) {
      throw new Error(`duplicate baseline adds allowance ${fingerprint}`)
    }
    if (count > baseCount) {
      throw new Error(
        `duplicate baseline increases allowance ${fingerprint}: ${baseCount} -> ${count}`,
      )
    }
  }
}

function compareExactAllowances(
  committed: Readonly<Record<string, number>>,
  actual: Readonly<Record<string, number>>,
): void {
  for (const [fingerprint, count] of Object.entries(committed)) {
    const actualCount = actual[fingerprint] ?? 0
    if (actualCount < count) {
      throw new Error(
        `duplicate baseline has stale allowance ${fingerprint}: ${count} committed vs ${actualCount} observed; shrink ${baselineFile}`,
      )
    }
  }
  for (const [fingerprint, count] of Object.entries(actual)) {
    const committedCount = committed[fingerprint] ?? 0
    if (count > committedCount) {
      throw new Error(
        `duplicate scan found unbaselined clone ${fingerprint}: ${count} observed vs ${committedCount} committed`,
      )
    }
  }
}

function resolveBaseRef(cwd: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env.JSCPD_BASE_REF) return env.JSCPD_BASE_REF
  if (env.GITHUB_ACTIONS === 'true') return undefined
  try {
    return execFileSync('git', ['merge-base', 'HEAD', 'origin/main'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim()
  } catch {
    return undefined
  }
}

function readComparisonBaseline(
  cwd: string,
  ref: string,
): Readonly<Record<string, number>> | undefined {
  const present = execFileSync('git', ['ls-tree', '--name-only', ref, '--', baselineFile], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
  if (!present) return undefined
  const source = execFileSync('git', ['show', `${ref}:${baselineFile}`], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  return parseVersionAndFingerprints(JSON.parse(source), `comparison baseline at ${ref}`)
}

function runJscpd(cwd: string, args: readonly string[], stdio: 'inherit' | 'pipe'): number {
  const result = spawnSync('jscpd', args, {
    cwd,
    env: process.env,
    stdio,
  })
  if (result.error) throw result.error
  if (result.signal) throw new Error(`jscpd terminated by ${result.signal}`)
  return result.status ?? 1
}

function measureCurrentFingerprints(cwd: string): Record<string, number> {
  const scratch = mkdtempSync(join(tmpdir(), 'jscpd-fresh-'))
  const freshPath = join(scratch, 'baseline.json')
  try {
    const status = runJscpd(
      cwd,
      [
        '--config',
        '.jscpd.json',
        '--baseline',
        freshPath,
        '--update-baseline',
        '--fail-on-empty',
        '--silent',
      ],
      'pipe',
    )
    if (status !== 0) throw new Error(`jscpd fresh baseline scan failed with status ${status}`)
    return parseVersionAndFingerprints(
      JSON.parse(readFileSync(freshPath, 'utf8')),
      'fresh jscpd baseline',
    )
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

function main(): void {
  const cwd = process.cwd()
  const current = parseBaseline(JSON.parse(readFileSync(join(cwd, baselineFile), 'utf8')))
  const baseRef = resolveBaseRef(cwd)
  const comparison = baseRef ? readComparisonBaseline(cwd, baseRef) : undefined
  if (comparison) compareAllowances(current, comparison)
  const status = runJscpd(cwd, nativeArguments, 'inherit')
  if (status !== 0) {
    process.exitCode = status
    return
  }
  compareExactAllowances(current, measureCurrentFingerprints(cwd))
}

try {
  main()
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
}
