// Headless core costs that serializeState adds or depends on: sustained VT throughput with and
// without `serializable` continuation tracking, memory per terminal, and encode/restore cost.
// Usage: bun scripts/performance/terminal-state-benchmark.ts [--runs 7]
import { GhosttyRuntime } from '../../src/core/runtime.js'
import type { GhosttyTerminal } from '../../src/core/terminal.js'

const encoder = new TextEncoder()
const runsIndex = process.argv.indexOf('--runs')
const runs = runsIndex < 0 ? 7 : Number(process.argv[runsIndex + 1])
const chunkBytes = 64 * 1024

function median(values: readonly number[]): number {
  const sorted = values.toSorted((first, second) => first - second)
  return sorted[Math.floor(sorted.length / 2)] ?? 0
}

// Build-log and `ls --color` shaped output with SGR, wide text and sequences split by chunking.
function workload(lines: number, width: number): Uint8Array {
  const parts: string[] = []
  for (let index = 0; index < lines; index += 1) {
    const color = 31 + (index % 7)
    const text = `[${index}] \u001b[${color}mcompile\u001b[0m src/module-${index % 97}.ts `
    const tail = index % 11 === 0 ? '日本語 😀 ' : 'ok '
    parts.push((text + tail).padEnd(width - 2, '.').slice(0, width - 2), '\r\n')
  }
  return encoder.encode(parts.join(''))
}

function feed(terminal: GhosttyTerminal, bytes: Uint8Array): void {
  for (let offset = 0; offset < bytes.length; offset += chunkBytes) {
    terminal.write(bytes.subarray(offset, offset + chunkBytes))
  }
}

function unlimited(terminal: GhosttyTerminal): void {
  terminal.setScrollbackLimit(undefined)
  terminal.setScrollbackByteLimit(undefined)
}

async function throughput(
  serializable: boolean,
): Promise<{ mibPerSecond: number; runs: number[] }> {
  const bytes = workload(200_000, 120)
  const samples: number[] = []
  for (let run = 0; run < runs; run += 1) {
    const runtime = await GhosttyRuntime.create()
    const options = { columns: 120, rows: 40, ...(serializable ? { serializable } : {}) }
    const terminal = runtime.createTerminal(options)
    const start = performance.now()
    feed(terminal, bytes)
    const seconds = (performance.now() - start) / 1000
    samples.push(bytes.length / 1024 / 1024 / seconds)
    runtime.dispose()
  }
  return { mibPerSecond: median(samples), runs: samples.map((value) => Math.round(value)) }
}

async function memoryPerTerminal(): Promise<{ bytes: number; terminals: number }> {
  const count = 50
  const runtime = await GhosttyRuntime.create()
  const bytes = workload(2_000, 80)
  const warm = runtime.createTerminal()
  feed(warm, bytes)
  warm.dispose()
  const before = runtime.exports.memory.buffer.byteLength
  const terminals = Array.from({ length: count }, () => runtime.createTerminal())
  for (const terminal of terminals) feed(terminal, bytes)
  const after = runtime.exports.memory.buffer.byteLength
  runtime.dispose()
  return { bytes: Math.round((after - before) / count), terminals: count }
}

interface StateResult {
  readonly encodeMs: number
  readonly grid: string
  readonly restoreMs: number
  readonly scrollbackRows: number
  readonly sizeBytes: number
}

async function stateCost(columns: number, rows: number): Promise<StateResult | undefined> {
  const runtime = await GhosttyRuntime.create()
  const terminal = runtime.createTerminal({ columns, rows })
  if (!('serializeState' in terminal)) return undefined
  unlimited(terminal)
  feed(terminal, workload(10_000 + rows, columns))
  const encodes: number[] = []
  const restores: number[] = []
  let state = terminal.serializeState()
  for (let run = 0; run < runs; run += 1) {
    let start = performance.now()
    state = terminal.serializeState()
    encodes.push(performance.now() - start)
    start = performance.now()
    runtime.createTerminal({ state }).dispose()
    restores.push(performance.now() - start)
  }
  const result = {
    encodeMs: Number(median(encodes).toFixed(2)),
    grid: `${columns}x${rows}`,
    restoreMs: Number(median(restores).toFixed(2)),
    scrollbackRows: terminal.scrollbackLength,
    sizeBytes: state.length,
  }
  runtime.dispose()
  return result
}

const results = {
  memoryPerTerminal: await memoryPerTerminal(),
  serializeState: [await stateCost(80, 24), await stateCost(200, 60)],
  throughput: await throughput(false),
  throughputSerializable: await throughput(true),
}
console.log(JSON.stringify(results, null, 2))
