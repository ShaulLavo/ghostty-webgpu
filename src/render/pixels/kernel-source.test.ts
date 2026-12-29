import { afterEach, expect, it, vi } from 'vitest'
import { canvasWasmAssets, ComposeKernel } from './kernel.js'

afterEach(() => {
  vi.unstubAllGlobals()
})

it('names the unavailable SIMD file and does not request the scalar file on HTTP failure', async () => {
  const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 404 }))
  vi.stubGlobal('fetch', fetch)
  await expect(ComposeKernel.create()).rejects.toThrow('canvas-compose.wasm (HTTP 404)')
  expect(fetch).toHaveBeenCalledExactlyOnceWith(canvasWasmAssets.canvasCompose)
})

it('keeps the network error and the custom filename when the compositor download fails', async () => {
  const cause = new TypeError('private network error')
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(cause))
  await expect(ComposeKernel.create('/custom.wasm?token=private')).rejects.toMatchObject({
    operation: 'canvas.load',
    message: 'Canvas pixel composition is unavailable with canvas-compose.wasm (custom.wasm)',
    cause,
  })
})

it('does not replace an invalid custom compositor with the scalar file', async () => {
  const source = '/invalid.wasm'
  const fetch = vi.fn().mockResolvedValue(new Response('wrong file'))
  vi.stubGlobal('fetch', fetch)
  await expect(ComposeKernel.create(source)).rejects.toThrow('invalid.wasm')
  expect(fetch).toHaveBeenCalledExactlyOnceWith(source)
})

it('names a missing scalar file after SIMD validation fails', async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(new Response('invalid SIMD'))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
  vi.stubGlobal('fetch', fetch)
  await expect(ComposeKernel.create()).rejects.toThrow('canvas-compose-scalar.wasm (HTTP 503)')
  expect(fetch.mock.calls).toEqual([
    [canvasWasmAssets.canvasCompose],
    [canvasWasmAssets.canvasComposeScalar],
  ])
})

it('retains the scalar filename through prefetch and instantiation', async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(new Response('invalid SIMD'))
    .mockResolvedValueOnce(new Response('<html>wrong scalar</html>'))
  vi.stubGlobal('fetch', fetch)
  // The page retains a successful prefetch, even when those bytes later fail to instantiate.
  vi.resetModules()
  const { prefetchComposeKernel } = await import('./kernel-source.js')
  const { sharedComposeKernel } = await import('./kernel.js')
  prefetchComposeKernel()
  await expect(sharedComposeKernel()).rejects.toMatchObject({
    operation: 'canvas.load',
    message: expect.stringContaining('canvas-compose-scalar.wasm'),
    cause: expect.any(WebAssembly.CompileError),
  })
  expect(fetch).toHaveBeenCalledTimes(2)
})
