import { vi } from 'vitest'
import { GhosttyRuntime } from '../runtime.js'
import type { RuntimeOptions } from '../types.js'

export async function createRuntimeWithExports(
  identify: string,
  override: (exports: WebAssembly.Exports) => WebAssembly.Exports,
  options?: RuntimeOptions,
): Promise<GhosttyRuntime> {
  const instantiate = WebAssembly.instantiate
  const probe = vi.spyOn(WebAssembly, 'instantiate').mockImplementation(async (module, imports) => {
    const instance = await instantiate(module, imports)
    if (!(identify in instance.exports)) return instance
    const exports = override(instance.exports)
    return new Proxy(instance, {
      get: (target, name) => (name === 'exports' ? exports : Reflect.get(target, name, target)),
    })
  })
  try {
    return await GhosttyRuntime.create(options)
  } finally {
    probe.mockRestore()
  }
}
