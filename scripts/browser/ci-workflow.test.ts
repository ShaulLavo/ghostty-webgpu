import { expect, test } from 'bun:test'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { releasePackages } from '../release/release-artifacts'
import {
  BROWSER_ENGINES,
  discoverBrowserTestFiles,
  engineInvocation,
  partitionSlices,
  runBrowserShard,
} from './browser-shard.ts'

const root = fileURLToPath(new URL('../..', import.meta.url))
const source = readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8')
const workflow = record(Bun.YAML.parse(source))
const jobs = record(workflow.jobs)
const verify = record(jobs.verify)
const codeChanged = "github.event_name != 'pull_request' || steps.paths.outputs.code == 'true'"

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Expected a workflow mapping')
  return value as Record<string, unknown>
}

function steps(job: Record<string, unknown>): Record<string, unknown>[] {
  if (!Array.isArray(job.steps)) throw new Error('Expected workflow steps')
  return job.steps.map(record)
}

function step(job: Record<string, unknown>, name: string): Record<string, unknown> {
  const found = steps(job).find((entry) => entry.name === name)
  if (!found) throw new Error(`Missing step: ${name}`)
  return found
}

test('CI runs every required check in one verify job with no error suppression', () => {
  const jobNames = Object.keys(jobs)
  jobNames.sort()
  expect(jobNames).toEqual(['release', 'verify'])
  expect(verify['continue-on-error']).toBeUndefined()
  const run = step(verify, 'Browser tests')
  expect(run.if).toBe(codeChanged)
  expect(run.run).toBe(
    '.github/scripts/record-gate.sh test:browser "browser tests passed" -- bun scripts/browser/browser-shard.ts --shard=1/1 --slices=6 --workers=3',
  )
  expect(step(verify, 'Verify the docs, examples and search').run).toBe(
    '.github/scripts/record-gate.sh sites:verify "docs, examples, and search verified" -- bun run sites:verify "$PWD/.artifacts/docs-browser" 4327',
  )
  const advisorySteps = new Set(['Code quality', 'Upload code quality report', 'Publish CI report'])
  for (const entry of steps(verify)) {
    const name = typeof entry.name === 'string' ? entry.name : ''
    if (advisorySteps.has(name)) {
      expect(entry['continue-on-error']).toBe(true)
      expect(entry['timeout-minutes']).toBe(5)
      continue
    }
    expect(entry['continue-on-error']).toBeUndefined()
  }
  expect(step(verify, 'Upload code quality report').if).toBe(
    "always() && steps.codequality.outcome == 'success'",
  )
  expect(record(verify.permissions)).toEqual({
    contents: 'read',
    'pull-requests': 'write',
    'id-token': 'write',
  })
  const publishReport = step(verify, 'Publish CI report')
  expect(record(publishReport.env)).toMatchObject({
    STANDARDS_INGEST_URL: '${{ vars.STANDARDS_INGEST_URL }}',
    STANDARDS_REPORT_SOURCE: 'workflow-rollup',
  })
  expect(String(publishReport.run)).toContain(
    'if ! timeout 240 node_modules/.bin/standards "${args[@]}"; then',
  )
})

test('browser runner covers every engine and propagates failures across all slices', async () => {
  expect(BROWSER_ENGINES).toEqual(['chromium', 'firefox', 'webkit'])
  const all = await discoverBrowserTestFiles(root)
  expect(all.length).toBeGreaterThan(0)
  const slices = partitionSlices(all, 6)
  const combined = slices.reduce<string[]>((acc, slice) => acc.concat(slice), [])
  expect(combined.toSorted()).toEqual(all)
  for (const engine of BROWSER_ENGINES) {
    const invocation = engineInvocation(engine, all)
    expect(invocation.env.GHOSTTY_BROWSER_ENGINE).toBe(engine)
    expect(invocation.command[0] === 'xvfb-run').toBe(engine === 'firefox')
    expect(invocation.command.slice(-all.length)).toEqual(all)
  }
  const executed = new Set<string>()
  const outcome = await runBrowserShard({
    cwd: root,
    index: 1,
    total: 1,
    slices: 6,
    workers: 3,
    files: all,
    cacheRoot: '/tmp/ci-workflow-browser-check',
    log: () => {},
    runner: async (invocation, meta) => {
      executed.add(`${invocation.engine}:${meta.sliceIndex}`)
      return {
        exitCode: invocation.engine === 'webkit' && meta.sliceIndex === 0 ? 1 : 0,
        output: '',
      }
    },
  })
  expect(outcome.exitCode).toBe(1)
  expect(executed.size).toBe(slices.length * BROWSER_ENGINES.length)
})

test('verify builds packages before the site and runs workflow self-checks', () => {
  const entries = steps(verify)
  const build = entries.indexOf(step(verify, 'Build and check all packages'))
  const sitesBuild = entries.indexOf(
    step(verify, 'Build the site and dry-run the Worker from the verified packages'),
  )
  const sitesVerify = entries.indexOf(step(verify, 'Verify the docs, examples and search'))
  const browserRun = entries.indexOf(step(verify, 'Browser tests'))
  expect(build).toBeGreaterThanOrEqual(0)
  expect(sitesBuild).toBeGreaterThan(build)
  expect(sitesVerify).toBeGreaterThan(sitesBuild)
  expect(browserRun).toBeGreaterThan(build)
  const sitesBuildScript = String(entries[sitesBuild]?.run)
  expect(entries[sitesBuild]?.shell).toBe('bash')
  expect(sitesBuildScript).toContain('set -euo pipefail')
  expect(sitesBuildScript).toContain('bunx astro build --base /')
  expect(sitesBuildScript).toContain('bun run site:worker:dry-run')
  expect(sitesBuildScript.match(/astro build/g)).toHaveLength(1)
  expect(step(verify, 'Check browser CI coverage and required gates').run).toBe(
    '.github/scripts/record-gate.sh ci-workflow "browser CI coverage and required gates verified" -- bun test scripts/browser/ci-workflow.test.ts',
  )
})

test('CI lint runs Oxlint and the structure gate', () => {
  const manifest = record(
    JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')),
  )
  const scripts = record(manifest.scripts)
  const buildAndCheck = String(step(verify, 'Build and check all packages').run)
  expect(buildAndCheck).toContain('bun run lint:oxlint')
  expect(buildAndCheck).toContain('bun run lint:structure')
  expect(scripts.lint).toBe('bun run lint:oxlint && bun run lint:structure')
  expect(scripts['lint:oxlint']).toBe('standards oxlint .')
  expect(scripts['lint:structure']).toBe('standards structure .')
})

test('all browser engines use the pinned Playwright image with init and 2g /dev/shm', () => {
  const container = record(verify.container)
  expect(container.image).toMatch(/^mcr\.microsoft\.com\/playwright@sha256:[a-f0-9]{64}$/)
  expect(container.options).toContain('--init')
  expect(container.options).toContain('--shm-size=2g')
  const manifest = record(
    JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')),
  )
  expect(source).toContain(`# v${record(manifest.devDependencies).playwright}-noble, amd64`)
  const playwrightDepsRun = String(step(verify, 'Validate Playwright system dependencies').run)
  expect(playwrightDepsRun).toContain(
    '.github/scripts/record-gate.sh playwright-deps "Playwright image dependencies valid" --',
  )
  expect(playwrightDepsRun).toContain('playwright install-deps --dry-run chromium firefox webkit')
  expect(step(verify, 'Install Playwright browsers').run).toContain(
    'playwright install chromium firefox webkit',
  )
})

test('record-gate.sh records a failed row and preserves nonzero exit on command failure', () => {
  const reportDir = mkdtempSync(join(tmpdir(), 'ghostty-record-gate-'))
  try {
    const result = Bun.spawnSync(
      [
        '.github/scripts/record-gate.sh',
        'playwright-deps',
        'Playwright image dependencies valid',
        '--',
        'bash',
        '-euo',
        'pipefail',
        '-c',
        'echo "Playwright system dependency validation failed" >&2; exit 1',
      ],
      {
        cwd: root,
        env: { ...process.env, STANDARDS_REPORT_DIR: reportDir },
        stdout: 'pipe',
        stderr: 'pipe',
      },
    )
    expect(result.exitCode).toBe(1)
    const files = readdirSync(reportDir).filter((name) => name.endsWith('.json'))
    expect(files).toHaveLength(1)
    const [rowFile] = files
    if (!rowFile) throw new Error('Expected a recorded gate row')
    const row = record(JSON.parse(readFileSync(join(reportDir, rowFile), 'utf8')))
    expect(row.gate).toBe('playwright-deps')
    expect(row.status).toBe('failed')
    expect(row.exitCode).toBe(1)
    expect(String(row.excerpt)).toContain('Playwright system dependency validation failed')
  } finally {
    rmSync(reportDir, { recursive: true, force: true })
  }
})

test('tag releases still wait on verify', () => {
  const release = record(jobs.release)
  expect(release.needs).toEqual(['verify'])
  expect(release.if).toBe("startsWith(github.ref, 'refs/tags/v')")
  expect(step(release, 'Publish tested packages as a GitHub release').run).toContain('--draft')
})

test('uploads every package tarball and the release manifest for tag verification', async () => {
  const upload = steps(verify).find((entry) => entry.with && record(entry.with).name === 'packages')
  const expected = (await releasePackages(root))
    .map(({ filename }) => `.artifacts/${filename}`)
    .concat('.artifacts/release.json')
  expect(String(record(upload?.with).path).trim().split('\n')).toEqual(expected)
})

test('release workflow invokes changesets version and publish through single package scripts', () => {
  const releaseSource = readFileSync(
    new URL('../../.github/workflows/release.yml', import.meta.url),
    'utf8',
  )
  const releaseJobs = record(record(Bun.YAML.parse(releaseSource)).jobs)
  const action = step(record(releaseJobs.release), 'Create Release Pull Request or Publish to npm')
  const inputs = record(action.with)
  const manifest = record(
    JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')),
  )
  const scripts = record(manifest.scripts)
  expect(inputs.version).toBe('bun run release:version')
  expect(inputs.publish).toBe('bun run release:publish')
  // Changesets cannot version the monorepo root, so the root release goes through this script.
  expect(scripts['release:version']).toBe('bun scripts/release/version-packages.ts')
  expect(typeof scripts['release:publish']).toBe('string')
})
