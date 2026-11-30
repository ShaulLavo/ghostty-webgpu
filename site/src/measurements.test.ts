import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, test } from 'vitest'
import snapshot from '../../docs/benchmarks/mac-m1-2026-10-10/scores.json'
import { benchTabs, measurementRows, measurements, rowNote } from './measurements'
import results from '../../docs/correctness-results.json'
import { correctness, correctnessScores } from './correctness'

test('uses all nine reviewed scores, including the near-even workloads', () => {
  expect(measurements).toHaveLength(9)
  expect(measurements).toEqual(measurementRows(snapshot.scores))
  expect(measurements).toContainEqual({
    renderer: 'WebGL',
    workload: 'One Unicode line per tick',
    history: 'Equal by construction',
    energy: 0.9861,
    instructions: 1.0016,
    energyPairs: [0.9889, 0.9832],
    instructionPairs: [1.0002, 1.003],
    verdict: 'even',
  })
  expect(measurements).toContainEqual({
    renderer: 'DOM',
    workload: 'Typing-like edits',
    history: 'Equal by construction',
    energy: 1.0078,
    instructions: 0.9982,
    energyPairs: [0.9974, 1.0181],
    instructionPairs: [0.9843, 1.0122],
    verdict: 'even',
  })
  expect(measurements).toContainEqual({
    renderer: 'WebGL',
    workload: 'Heavy Unicode output',
    history: '9,572 final rows',
    energy: 0.6107,
    instructions: 0.6146,
    energyPairs: [0.6024, 0.6191],
    instructionPairs: [0.6073, 0.6218],
    verdict: 'win',
  })
})

test('charts every reviewed row under its renderer tab and names the unavailable cell', () => {
  const charted = benchTabs.flatMap((tab) => (tab.kind === 'measured' ? tab.rows : []))
  expect(charted).toHaveLength(measurements.length)
  expect(charted.filter((row) => row.verdict === 'loss')).toEqual([])
  const even = charted.filter((row) => row.verdict === 'even')
  expect(even.map((row) => row.workload)).toEqual([
    'One Unicode line per tick',
    'Typing-like edits',
  ])
  expect(even.map(rowNote)).toEqual([
    'Roughly even. Energy is lower and instructions are higher in both pairs.',
    'Roughly even. The two pairs disagree on energy and instructions.',
  ])
  const dom = benchTabs.find((tab) => tab.id === 'dom')
  expect(dom?.method).toContain('One Unicode line per tick is unavailable')
})

test('counts correctness results from the saved run', () => {
  expect(correctness.scores).toEqual(correctnessScores(results.results, results.versions))
  expect(correctness.scores).toEqual([
    { terminal: 'ghostty-webgpu', version: '0.3.20', pass: 167, fail: 2 },
    { terminal: 'xterm.js', version: '6.0.0', pass: 126, fail: 43 },
    { terminal: 'ghostty-web', version: '0.4.0', pass: 161, fail: 8 },
  ])
  expect(correctness.upstreamCases).toBe(132)
  expect(correctness.localCases).toBe(37)
  expect(correctness.ourFailures).toEqual(['test_CHA_RespectsOriginMode', 'test_TBC_Default'])
})

test('recomputes the evidence and checks the generated public tables', () => {
  const root = new URL('../../docs/benchmarks/mac-m1-2026-10-10/', import.meta.url)
  const earlier = new URL('../../docs/benchmarks/mac-m1-2026-10-08/', import.meta.url)
  const verify = execFileSync(process.execPath, [fileURLToPath(new URL('verify.mjs', root))], {
    encoding: 'utf8',
  })
  const report = execFileSync(
    process.execPath,
    [fileURLToPath(new URL('report.mjs', root)), '--check'],
    { encoding: 'utf8' },
  )
  const history = execFileSync(process.execPath, [fileURLToPath(new URL('verify.mjs', earlier))], {
    encoding: 'utf8',
  })
  expect(verify).toContain('9 reviewed rows reproduce')
  expect(report).toContain('overview match reviewed data')
  expect(history).toContain('9 reviewed rows reproduce')
})

test('omits experimental rows and preserves reviewed losses', () => {
  const reviewed = { ...snapshot.scores[0]!, energy: 2, instructions: 3 }
  const experiment = { ...reviewed, renderer: 'ghostty Canvas', status: 'descriptive only' }
  expect(measurementRows([experiment, reviewed])).toEqual([
    {
      renderer: 'WebGL',
      workload: 'Heavy log output',
      history: '8,841 final rows',
      energy: 2,
      instructions: 3,
      energyPairs: [0.6228, 0.6015],
      instructionPairs: [0.6126, 0.6135],
      verdict: 'loss',
    },
  ])
})

test('refreshes the overview November table without replacing product copy', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'ghostty-report-'))
  const reportDirectory = path.join(directory, 'docs/benchmarks/mac-m1-2026-10-10')
  const source = new URL('../../docs/benchmarks/mac-m1-2026-10-10/', import.meta.url)
  const before =
    '# Ghostty browser terminal\n\n## Performance\n\nKeep the reviewed method and limits.\n\n'
  const after =
    '\nKeep the workload qualifications.\n\n### Correctness\n\nKeep the correctness results.\n\n## Quick start\n\nKeep the source setup.\n'
  try {
    mkdirSync(reportDirectory, { recursive: true })
    for (const file of ['report.mjs', 'scores.json'])
      copyFileSync(fileURLToPath(new URL(file, source)), path.join(reportDirectory, file))
    for (const file of [
      'docs/benchmarks/2026-11-24/results.json',
      'scripts/performance/benchmark-report-2026-11.ts',
    ]) {
      mkdirSync(path.dirname(path.join(directory, file)), { recursive: true })
      copyFileSync(
        fileURLToPath(new URL(`../../${file}`, import.meta.url)),
        path.join(directory, file),
      )
    }
    writeFileSync(
      path.join(directory, 'docs/overview.md'),
      `${before}| Metric | ghostty-webgpu | vs. xterm.js 6.0 |\n| --- | --- | --- |\n| Stale metric | 999 | 999 |\n${after}`,
    )
    const script = path.join(reportDirectory, 'report.mjs')
    execFileSync(process.execPath, [script])
    const updated = readFileSync(path.join(directory, 'docs/overview.md'), 'utf8')
    expect(updated.startsWith(before)).toBe(true)
    expect(updated.endsWith(after)).toBe(true)
    expect(updated).toContain('Linux PC CPU (34 cells)')
    expect(updated).toContain('26 wins, 5 even, 3 losses')
    expect(updated).toContain('269.2 KiB (main, auto backend)')
    expect(updated).not.toContain('Stale metric')
    expect(updated.split('\n').filter((line) => line.startsWith('|'))).toHaveLength(7)
    expect(execFileSync(process.execPath, [script, '--check'], { encoding: 'utf8' })).toContain(
      'overview match reviewed data',
    )
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
