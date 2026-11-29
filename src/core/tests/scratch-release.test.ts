import { afterEach, expect, it, vi } from 'vitest'
import { GhosttyResult } from '../abi.js'
import type { GhosttyRuntime } from '../runtime.js'
import type { GhosttyTerminal } from '../terminal.js'
import { createRuntimeWithExports } from './runtime-fixture.js'

let runtime: GhosttyRuntime | undefined
afterEach(() => {
  runtime?.dispose()
  runtime = undefined
})

async function scratchFixture(get: (view: DataView, pointer: number) => number) {
  const free = vi.fn()
  runtime = await createRuntimeWithExports('ghostty_terminal_get', (exports) => {
    const originalGet = exports.ghostty_terminal_get
    const originalFree = exports.ghostty_wasm_free
    if (typeof originalGet !== 'function' || typeof originalFree !== 'function') {
      throw new TypeError('Missing native scratch fixture exports')
    }
    return {
      ...exports,
      ghostty_wasm_free(pointer: number, length: number) {
        free(pointer, length)
        originalFree(pointer, length)
      },
      ghostty_terminal_get(terminal: number, data: number, pointer: number) {
        if (!runtime) return originalGet(terminal, data, pointer)
        return get(runtime.memory.view, pointer)
      },
    }
  })
  const terminal = runtime.createTerminal()
  const { memory } = runtime
  const scratch = memory.borrow(1)
  memory.release(scratch, 1)
  free.mockClear()
  return { free, memory, scratch, terminal }
}

const getters: readonly [string, (terminal: GhosttyTerminal) => unknown][] = [
  ['totalRows', (terminal) => terminal.totalRows],
  ['cursor', (terminal) => terminal.cursor],
  ['size', (terminal) => terminal.size],
  ['activeScreen', (terminal) => terminal.activeScreen],
  ['scrollbar', (terminal) => terminal.scrollbar],
]

it.each(getters)('releases scratch when the native %s call traps', async (_name, read) => {
  const { memory, scratch, terminal } = await scratchFixture(() => {
    throw new Error('trap')
  })
  expect(() => read(terminal)).toThrow('trap')
  expect(memory.borrow(1)).toBe(scratch)
})

it.each(getters)('releases scratch when the native %s call fails', async (_name, read) => {
  const { memory, scratch, terminal } = await scratchFixture(() => GhosttyResult.InvalidValue)
  expect(() => read(terminal)).toThrow('invalid value')
  expect(memory.borrow(1)).toBe(scratch)
})

it('releases scratch when decoding a scrollbar value throws', async () => {
  const { memory, scratch, terminal } = await scratchFixture((view, pointer) => {
    view.setBigUint64(pointer, BigInt(Number.MAX_SAFE_INTEGER) + 1n, true)
    return GhosttyResult.Success
  })
  expect(() => terminal.scrollbar).toThrow('exceeds Number.MAX_SAFE_INTEGER')
  expect(memory.borrow(1)).toBe(scratch)
})

it('frees the fallback allocation when a getter throws while scratch is busy', async () => {
  const { free, memory, scratch, terminal } = await scratchFixture(() => {
    throw new Error('trap')
  })
  expect(memory.borrow(1)).toBe(scratch)
  expect(() => terminal.totalRows).toThrow('trap')
  expect(free).toHaveBeenCalledTimes(1)
  expect(free.mock.calls[0]![0]).not.toBe(scratch)
  memory.release(scratch, 1)
  expect(memory.borrow(1)).toBe(scratch)
})

it('releases scratch when the consumer of staged input throws', async () => {
  const { memory, scratch } = await scratchFixture(() => GhosttyResult.Success)
  expect(() =>
    memory.withBytes('input', () => {
      throw new Error('boom')
    }),
  ).toThrow('boom')
  expect(memory.borrow(1)).toBe(scratch)
})
