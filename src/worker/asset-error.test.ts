import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Terminal } from './index.js'
import type { WorkerInitialize } from './protocol.js'
import { serializeWorkerFailure } from '../transport/worker-errors.js'
import { WasmAssetError, WasmFile, WasmOperation } from '../core/asset-error.js'

const workerUrl = 'https://user:password@assets.test/private/custom.js?token=secret#fragment'
const assets = { wasm: './ghostty-vt.wasm', bridge: './renamed.wasm?token=secret' }
const options = { fonts: [], assets }

beforeEach(() => {
  vi.stubGlobal('OffscreenCanvas', class {})
  vi.stubGlobal('HTMLCanvasElement', { prototype: { transferControlToOffscreen: vi.fn() } })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

it('keeps the original Worker constructor error and reports the default entry', async () => {
  const cause = new Error('private constructor exception')
  vi.stubGlobal(
    'Worker',
    class {
      constructor() {
        throw cause
      }
    },
  )
  await expect(Terminal.create(options)).rejects.toMatchObject({
    code: 'startup',
    operation: 'worker.create',
    message: 'The terminal worker could not start from entry.js.',
    cause,
  })
})

it('identifies the local worker script without copying URL secrets or event text', async () => {
  const cause = new Error('private worker exception')
  const event = {
    error: cause,
    message: 'private text',
    lineno: 1,
    colno: 2,
    preventDefault: vi.fn(),
  }
  vi.stubGlobal(
    'Worker',
    class {
      onerror?: (value: typeof event) => void
      postMessage({ port }: WorkerInitialize) {
        port.close()
        queueMicrotask(() => this.onerror?.(event))
      }
      terminate = vi.fn()
    },
  )
  const failure = Terminal.create({ ...options, workerUrl })
  await expect(failure).rejects.toMatchObject({
    code: 'startup',
    operation: 'worker.error',
    message:
      'The terminal worker could not start from entry.js (https://assets.test/private/custom.js).',
    internal: { line: 1, column: 2 },
    cause,
  })
  expect(event.preventDefault).toHaveBeenCalledOnce()
})

it('adds the locally configured asset filename after the worker failure crosses the port', async () => {
  const cause = new WasmAssetError(
    WasmOperation.fetch,
    WasmFile.bridge,
    'private.wasm',
    undefined,
    404,
  )
  const failure = serializeWorkerFailure(cause, 'worker')
  expect(JSON.stringify(failure)).not.toContain('private')
  vi.stubGlobal(
    'Worker',
    class {
      postMessage({ port, terminal, generation }: WorkerInitialize) {
        port.postMessage({ type: 'fatal', terminal, generation, failure })
        port.close()
      }
      terminate = vi.fn()
    },
  )
  await expect(Terminal.create(options)).rejects.toMatchObject({
    message: 'Unable to fetch wasm artifact bridge.wasm (renamed.wasm) (HTTP 404)',
    internal: { asset: 'bridge.wasm', httpStatus: 404 },
  })
})
