import { afterEach, expect, it, vi } from 'vitest'
import { GhosttyRuntime } from '../runtime.js'
import { serializeWorkerFailure } from '../../transport/worker-errors.js'

afterEach(() => {
  vi.unstubAllGlobals()
})

const bridge = 'https://user:password@assets.test/private/custom.wasm?token=secret#fragment'

it('names a mis-served bridge and preserves the final compile error after streaming fails', async () => {
  const fetch = vi.fn(async () => new Response('<html>private response</html>'))
  vi.stubGlobal('fetch', fetch)
  const failure = GhosttyRuntime.create({ bridge })
  await expect(failure).rejects.toMatchObject({
    operation: 'wasm.compile',
    message:
      'Unable to compile WebAssembly from bridge.wasm (https://assets.test/private/custom.wasm)',
    cause: expect.any(WebAssembly.CompileError),
  })
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(fetch).toHaveBeenCalledWith(new URL(bridge))
})

it('keeps network exceptions local and sends only the package name to the worker host', async () => {
  const cause = new TypeError('private exception')
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(cause))
  const failure = GhosttyRuntime.create({ bridge })
  await expect(failure).rejects.toMatchObject({
    operation: 'wasm.fetch',
    message: 'Unable to fetch wasm artifact bridge.wasm (https://assets.test/private/custom.wasm)',
    cause,
  })
  const wire = await failure.catch((error: unknown) => serializeWorkerFailure(error, 'worker'))
  expect(JSON.stringify(wire)).not.toMatch(
    /private|password|user|secret|fragment|custom|assets.test/,
  )
  expect(wire).toMatchObject({
    why: 'Unable to fetch wasm artifact bridge.wasm',
    internal: { asset: 'bridge.wasm', causeOperation: 'wasm.fetch', causeType: 'TypeError' },
  })
})

it('reports HTTP status without copying response text or data URLs to a worker reply', async () => {
  const response = new Response('private body', { status: 404, statusText: 'private reason' })
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response))
  const failure = GhosttyRuntime.create({ wasm: 'data:application/wasm,private' })
  await expect(failure).rejects.toThrow('ghostty-vt.wasm (HTTP 404)')
  const wire = await failure.catch((error: unknown) => serializeWorkerFailure(error, 'worker'))
  expect(wire).toMatchObject({
    why: 'Unable to fetch wasm artifact ghostty-vt.wasm (HTTP 404)',
    internal: { asset: 'ghostty-vt.wasm', httpStatus: 404 },
  })
  expect(JSON.stringify(wire)).not.toContain('private')
})

it('names a missing local Wasm file without discarding the filesystem error', async () => {
  const wasm = new URL('./missing-terminal.wasm', import.meta.url)
  await expect(GhosttyRuntime.create({ wasm })).rejects.toMatchObject({
    operation: 'wasm.read',
    message: expect.stringContaining('missing-terminal.wasm'),
    cause: { code: 'ENOENT' },
  })
})

it.each([
  ['wasm', 'ghostty-vt.wasm', 'wasm.instantiate'],
  ['bridge', 'bridge.wasm', 'bridge.instantiate'],
])('identifies a valid but unrelated precompiled %s module', async (key, file, operation) => {
  const empty = await WebAssembly.compile(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]))
  const failure = GhosttyRuntime.create({ [key]: empty })
  await expect(failure).rejects.toMatchObject({
    message: expect.stringContaining(file),
    operation,
    cause: { operation },
  })
  const wire = await failure.catch((error: unknown) => serializeWorkerFailure(error, 'worker'))
  expect(wire).toMatchObject({ internal: { asset: file, causeOperation: operation } })
})
