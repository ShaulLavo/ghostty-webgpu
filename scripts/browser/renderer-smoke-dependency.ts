import assert from 'node:assert/strict'
import { join, resolve } from 'node:path'

export async function rendererSmokeHotkeys(packageRoot: string): Promise<string> {
  const entrypoint = join(resolve(packageRoot), '__renderer-smoke-hotkeys__.mjs')
  // Bundle from an in-memory ESM entry in packageRoot so Bun cannot auto-install from its global cache.
  const build = await Bun.build({
    entrypoints: [entrypoint],
    files: { [entrypoint]: "export * from '@shaulavo/hotkeys'\n" },
    target: 'browser',
    format: 'esm',
    throw: false,
  })
  assert(build.success, build.logs.map(String).join('\n'))
  assert.equal(build.outputs.length, 1, 'The smoke dependency must be one browser module.')
  const [module] = build.outputs
  assert(module, 'The smoke dependency must contain its compiled entry.')
  return module.text()
}
