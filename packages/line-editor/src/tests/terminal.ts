import type {
  TerminalGeometry,
  TerminalMutationResult,
  TerminalTextMeasurement,
} from 'ghostty-webgpu'
import type { ReadlineTerminal } from '../readline.js'

const geometry: TerminalGeometry = {
  revision: 1,
  columns: 80,
  rows: 24,
  cellWidth: 8,
  cellHeight: 16,
  cursor: { pendingWrap: false, visible: true, x: 0, y: 0 },
  scrollbar: { length: 24, offset: 0, total: 24 },
  graphemeClustering: true,
  autowrap: true,
}

export function measureTexts(texts: readonly string[]): TerminalTextMeasurement {
  return {
    geometry,
    texts: texts.map((text) => ({
      cells: text.length,
      units: Array.from(text, (_, index) => ({ start: index, end: index + 1, cells: 1 })),
    })),
  }
}

export function fakeTerminal(writes: string[]): ReadlineTerminal {
  const write = (data: string | Uint8Array): TerminalMutationResult => {
    writes.push(typeof data === 'string' ? data : new TextDecoder().decode(data))
    return { revision: writes.length }
  }
  return { geometry: () => geometry, measureTexts, write } satisfies ReadlineTerminal
}

export async function settle(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0))
}

export function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (cause: unknown) => void
  const promise = new Promise<T>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}
