import results from '../../docs/benchmarks/2026-11-24/results.json'

type CellValue = number | string
type Host = 'pc' | 'mac'
type Metric = 'cpu' | 'energy'
export type Verdict = 'win' | 'even' | 'loss'

interface RawSpeedRow {
  readonly workload: string
  readonly terminals: number
  readonly values: Readonly<Record<string, CellValue>>
}

interface RawSizeRow {
  readonly app: string
  readonly backend: string
  readonly raw: number
  readonly gzip: number
  readonly brotli: number
  readonly font: { readonly file: string; readonly kib: number } | null
  readonly brotliWithFont: number
}

interface RawLoadRow {
  readonly app: string
  readonly backend: string
  readonly median: number
  readonly p95: number
}

interface Pick {
  readonly arm: string
  readonly value: number
}

export interface StandingSummary {
  readonly wins: number
  readonly even: number
  readonly losses: number
  readonly total: number
  readonly median: number
}

export interface FiveWayRow {
  readonly workload: string
  readonly label: string
  readonly terminals: number
  readonly oursValue: number
  readonly oursBackend: string
  readonly xterm: string
  readonly ghosttyWeb: string
  readonly wraith: string
  readonly restty: string
  readonly bestCompetitorValue: number
  readonly bestCompetitorName: string
  readonly ratio: number
  readonly verdict: Verdict
}

export interface BundleLoadRow {
  readonly app: string
  readonly label: string
  readonly ours: boolean
  readonly brotliWithFont: number
  readonly brotliRatio: number
  readonly pcUnthrottled: number
  readonly pcFast4g: number
  readonly macUnthrottled: number
  readonly macFast4g: number
}

export interface FiveWayTab {
  readonly kind: 'five-way'
  readonly id: string
  readonly label: string
  readonly title: string
  readonly unit: 's' | 'J'
  readonly standing: StandingSummary
  readonly summary: string
  readonly rows: readonly FiveWayRow[]
}

export interface BundleTab {
  readonly kind: 'bundle'
  readonly id: 'bundle'
  readonly label: string
  readonly title: string
  readonly summary: string
  readonly rows: readonly BundleLoadRow[]
}

export type NovemberTab = FiveWayTab | BundleTab

// Repetition-to-repetition CPU spread was 4% median and 8% p75, so a gap under 10% counts as even.
const WIN_THRESHOLD = 0.9
const LOSS_THRESHOLD = 1.1

const OUR_ARMS: Readonly<Record<string, string>> = {
  'ours-main-webgpu': 'WebGPU',
  'ours-main-webgl2': 'WebGL2',
  'ours-main-canvas2d': 'Canvas 2D',
  'ours-main-dom': 'DOM',
  'ours-worker-webgpu': 'Worker WebGPU',
  'ours-worker-webgl2': 'Worker WebGL2',
  'ours-pool-webgpu': 'Pool WebGPU',
  'ours-pool-webgl2': 'Pool WebGL2',
}

const COMPETITOR_ARMS: Readonly<Record<string, string>> = {
  'xterm-webgl': 'xterm.js',
  'xterm-dom': 'xterm.js',
  'ghostty-web-canvas2d': 'ghostty-web',
  'wraith-webgpu': 'Wraith',
  'restty-webgpu': 'Restty',
  'restty-webgl2': 'Restty',
}

const STATUS_LABELS: Readonly<Record<string, string>> = {
  unsupported: 'n/a',
  'text-mismatch': 'differs',
  crash: 'crashed',
}

const WORKLOAD_LABELS: Readonly<Record<string, string>> = {
  'rolling-logs': 'Rolling logs',
  'rolling-unicode-logs': 'Unicode logs',
  'ntcharts-heatmap': 'NTCharts heatmap',
  'opentui-plasma': 'OpenTUI plasma',
  'synchronized-frames': 'Sync frames (2026)',
  'sparse-edits': 'Sparse edits',
  'glyph-churn': 'Glyph churn',
  'repeated-ascii': 'Repeated screen',
  'write-queue-overload': 'Queue overload',
}

const CPU_SHOWCASE = [
  'rolling-logs',
  'rolling-unicode-logs',
  'opentui-plasma',
  'synchronized-frames',
  'sparse-edits',
  'glyph-churn',
  'repeated-ascii',
  'write-queue-overload',
] as const

const ENERGY_SHOWCASE = [
  'rolling-unicode-logs',
  'sparse-edits',
  'repeated-ascii',
  'write-queue-overload',
  'glyph-churn',
  'synchronized-frames',
  'ntcharts-heatmap',
  'opentui-plasma',
] as const

const BUNDLE_APPS: readonly {
  readonly app: string
  readonly label: string
  readonly ours: boolean
}[] = [
  { app: 'ghostty-webgpu main, auto backend', label: 'ghostty-webgpu (main)', ours: true },
  { app: 'ghostty-webgpu worker, auto backend', label: 'ghostty-webgpu (worker)', ours: true },
  { app: 'xterm.js 6 + WebGL addon', label: 'xterm.js 6.0', ours: false },
  { app: 'ghostty-web 0.4.0 (Canvas 2D)', label: 'ghostty-web 0.4', ours: false },
  { app: 'Restty 0.3.0 (WebGPU, WebGL2 fallback)', label: 'Restty 0.3', ours: false },
  { app: 'Wraith 0.6.1 native (worker, WebGPU)', label: 'Wraith 0.6.1', ours: false },
]

function bestArm(
  values: Readonly<Record<string, CellValue>>,
  arms: readonly string[],
): Pick | undefined {
  let found: Pick | undefined
  for (const arm of arms) {
    const value = values[arm]
    if (typeof value !== 'number') continue
    if (!found || value < found.value) found = { arm, value }
  }
  return found
}

function medianOf(values: readonly number[]): number {
  const sorted = values.toSorted((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  if (sorted.length % 2 === 1) return sorted[mid]!
  return (sorted[mid - 1]! + sorted[mid]!) / 2
}

function verdictFor(ratio: number): Verdict {
  if (ratio < WIN_THRESHOLD) return 'win'
  if (ratio > LOSS_THRESHOLD) return 'loss'
  return 'even'
}

function computeStanding(rows: readonly RawSpeedRow[]): StandingSummary {
  const ourKeys = Object.keys(OUR_ARMS)
  const otherKeys = Object.keys(COMPETITOR_ARMS)
  const ratios: number[] = []
  let wins = 0
  let even = 0
  let losses = 0

  for (const row of rows) {
    const ours = bestArm(row.values, ourKeys)
    const theirs = bestArm(row.values, otherKeys)
    if (!ours || !theirs) continue
    const ratio = ours.value / theirs.value
    ratios.push(ratio)
    const verdict = verdictFor(ratio)
    if (verdict === 'win') wins += 1
    else if (verdict === 'loss') losses += 1
    else even += 1
  }

  return { wins, even, losses, total: ratios.length, median: medianOf(ratios) }
}

function formatLibraryCell(
  values: Readonly<Record<string, CellValue>>,
  arms: readonly string[],
  unit: 's' | 'J',
): string {
  const pick = bestArm(values, arms)
  if (pick) return `${pick.value.toFixed(3)} ${unit}`
  const raw = values[arms[0]!]
  return typeof raw === 'string' ? (STATUS_LABELS[raw] ?? raw) : 'n/a'
}

function buildFiveWayRows(
  rows: readonly RawSpeedRow[],
  workloads: readonly string[],
  terminals: number,
  unit: 's' | 'J',
): FiveWayRow[] {
  const ourKeys = Object.keys(OUR_ARMS)
  const otherKeys = Object.keys(COMPETITOR_ARMS)
  const byWorkload = new Map(
    rows.filter((row) => row.terminals === terminals).map((row) => [row.workload, row]),
  )

  return workloads.map((workload) => {
    const row = byWorkload.get(workload)
    if (!row) throw new Error(`Missing benchmark row: ${workload} @ ${terminals}`)
    const ours = bestArm(row.values, ourKeys)
    const theirs = bestArm(row.values, otherKeys)
    if (!ours || !theirs) throw new Error(`Incomplete benchmark row: ${workload} @ ${terminals}`)
    const ratio = ours.value / theirs.value
    return {
      workload,
      label: WORKLOAD_LABELS[workload] ?? workload,
      terminals,
      oursValue: ours.value,
      oursBackend: OUR_ARMS[ours.arm]!,
      xterm: formatLibraryCell(row.values, ['xterm-webgl', 'xterm-dom'], unit),
      ghosttyWeb: formatLibraryCell(row.values, ['ghostty-web-canvas2d'], unit),
      wraith: formatLibraryCell(row.values, ['wraith-webgpu'], unit),
      restty: formatLibraryCell(row.values, ['restty-webgpu', 'restty-webgl2'], unit),
      bestCompetitorValue: theirs.value,
      bestCompetitorName: COMPETITOR_ARMS[theirs.arm]!,
      ratio,
      verdict: verdictFor(ratio),
    }
  })
}

function findLoad(rows: readonly RawLoadRow[], app: string): RawLoadRow {
  const row = rows.find((entry) => entry.app === app)
  if (!row) throw new Error(`Missing cold-load row: ${app}`)
  return row
}

function findSize(rows: readonly RawSizeRow[], app: string): RawSizeRow {
  const row = rows.find((entry) => entry.app === app)
  if (!row) throw new Error(`Missing size row: ${app}`)
  return row
}

function buildBundleRows(): BundleLoadRow[] {
  const sizes = results.size as readonly RawSizeRow[]
  const baseline = findSize(sizes, 'ghostty-webgpu main, auto backend').brotliWithFont
  return BUNDLE_APPS.map(({ app, label, ours }) => {
    const size = findSize(sizes, app)
    return {
      app,
      label,
      ours,
      brotliWithFont: size.brotliWithFont,
      brotliRatio: size.brotliWithFont / baseline,
      pcUnthrottled: findLoad(results.coldLoad.pc.unthrottled, app).median,
      pcFast4g: findLoad(results.coldLoad.pc.fast4g, app).median,
      macUnthrottled: findLoad(results.coldLoad.mac.unthrottled, app).median,
      macFast4g: findLoad(results.coldLoad.mac.fast4g, app).median,
    }
  })
}

function speedRows(host: Host, metric: Metric): readonly RawSpeedRow[] {
  if (host === 'mac' && metric === 'energy')
    return results.speed.mac.energy as readonly RawSpeedRow[]
  return results.speed[host].cpu as readonly RawSpeedRow[]
}

const pcCpuStanding = computeStanding(speedRows('pc', 'cpu'))
const macCpuStanding = computeStanding(speedRows('mac', 'cpu'))
const macEnergyStanding = computeStanding(speedRows('mac', 'energy'))
const bundleRows = buildBundleRows()

const mainBundle = bundleRows[0]!
const wraithBundle = bundleRows.find((row) => row.label === 'Wraith 0.6.1')!
const resttyBundle = bundleRows.find((row) => row.label === 'Restty 0.3')!
const ghosttyWebBundle = bundleRows.find((row) => row.label === 'ghostty-web 0.4')!
const xtermBundle = bundleRows.find((row) => row.label === 'xterm.js 6.0')!

export const novemberReceipts = {
  measured: results.measured,
  version: results.version,
  libraries: results.libraries,
  pcCpu: pcCpuStanding,
  macCpu: macCpuStanding,
  macEnergy: macEnergyStanding,
  bundle: {
    oursKiB: mainBundle.brotliWithFont,
    wraithKiB: wraithBundle.brotliWithFont,
    wraithFactor: wraithBundle.brotliWithFont / mainBundle.brotliWithFont,
    resttyKiB: resttyBundle.brotliWithFont,
    resttyFactor: resttyBundle.brotliWithFont / mainBundle.brotliWithFont,
    ghosttyWebKiB: ghosttyWebBundle.brotliWithFont,
    xtermKiB: xtermBundle.brotliWithFont,
  },
  coldLoad: {
    pcUnthrottled: Math.min(
      ...results.coldLoad.pc.unthrottled
        .filter((row) => row.app.startsWith('ghostty-webgpu'))
        .map((row) => row.median),
    ),
    macUnthrottled: Math.min(
      ...results.coldLoad.mac.unthrottled
        .filter((row) => row.app.startsWith('ghostty-webgpu'))
        .map((row) => row.median),
    ),
    pcFast4g: Math.min(
      ...results.coldLoad.pc.fast4g
        .filter((row) => row.app.startsWith('ghostty-webgpu'))
        .map((row) => row.median),
    ),
    macFast4g: Math.min(
      ...results.coldLoad.mac.fast4g
        .filter((row) => row.app.startsWith('ghostty-webgpu'))
        .map((row) => row.median),
    ),
  },
  reportUrl: 'https://github.com/ShaulLavo/ghostty-webgpu/blob/main/docs/benchmarks.md',
  dataUrl:
    'https://github.com/ShaulLavo/ghostty-webgpu/blob/main/docs/benchmarks/2026-11-24/results.json',
  methodUrl:
    'https://github.com/ShaulLavo/ghostty-webgpu/blob/main/docs/benchmarks/2026-11-24/README.md',
} as const

export const novemberTabs: readonly NovemberTab[] = [
  {
    kind: 'five-way',
    id: 'pc-cpu',
    label: 'Linux CPU',
    title: 'Whole-browser CPU on Linux PC (16 terminals)',
    unit: 's',
    standing: pcCpuStanding,
    summary: `Beats the best of xterm.js 6.0, ghostty-web 0.4, Wraith 0.6.1, and Restty 0.3 by more than 10% in ${pcCpuStanding.wins} of ${pcCpuStanding.total} cells (median ${pcCpuStanding.median.toFixed(2)}x, ${pcCpuStanding.even} even, ${pcCpuStanding.losses} losses). Lower is better.`,
    rows: buildFiveWayRows(speedRows('pc', 'cpu'), CPU_SHOWCASE, 16, 's'),
  },
  {
    kind: 'five-way',
    id: 'mac-cpu',
    label: 'M1 Mac CPU',
    title: 'Whole-browser CPU on Apple M1 Mac (16 terminals)',
    unit: 's',
    standing: macCpuStanding,
    summary: `Beats the best competitor by more than 10% in ${macCpuStanding.wins} of ${macCpuStanding.total} cells (median ${macCpuStanding.median.toFixed(2)}x, ${macCpuStanding.even} even, ${macCpuStanding.losses} loss). Measured across the full Chromium process family on AC power.`,
    rows: buildFiveWayRows(speedRows('mac', 'cpu'), CPU_SHOWCASE, 16, 's'),
  },
  {
    kind: 'five-way',
    id: 'mac-energy',
    label: 'M1 Mac energy',
    title: 'Mac kernel CPU energy (16 terminals)',
    unit: 'J',
    standing: macEnergyStanding,
    summary: `Wins ${macEnergyStanding.wins} of ${macEnergyStanding.total} cells (${macEnergyStanding.even} even, ${macEnergyStanding.losses} losses, median ${macEnergyStanding.median.toFixed(2)}x). Wraith WebGPU uses less energy on full-screen redraws like plasma and heatmap; both wins and losses stay on the chart.`,
    rows: buildFiveWayRows(speedRows('mac', 'energy'), ENERGY_SHOWCASE, 16, 'J'),
  },
  {
    kind: 'bundle',
    id: 'bundle',
    label: 'Bundle & load',
    title: 'Brotli wire size and cold paint',
    summary: `${mainBundle.brotliWithFont.toFixed(1)} KiB Brotli for main auto-backend (${novemberReceipts.bundle.wraithFactor.toFixed(1)}x smaller than Wraith, ${novemberReceipts.bundle.resttyFactor.toFixed(1)}x smaller than Restty). Canvas-first startup paints in ${novemberReceipts.coldLoad.pcUnthrottled} ms PC / ${novemberReceipts.coldLoad.macUnthrottled} ms Mac unthrottled; JS-only xterm.js and ghostty-web ship smaller downloads.`,
    rows: bundleRows,
  },
]
