import { vi } from 'vitest'
import { browserHangCaps } from './hang-caps.js'

type WaitOptions = Exclude<Parameters<typeof vi.waitFor>[1], undefined>

// `vi.waitFor` and `vi.waitUntil` default to 1 s and ignore the `expect.poll` config, so give them
// the same hang cap. An explicit timeout still wins.
function withHangCap(options?: WaitOptions): WaitOptions {
  if (typeof options === 'number') return options
  return { timeout: browserHangCaps.wait, ...options }
}

const { waitFor, waitUntil } = vi
vi.waitFor = ((callback, options) => waitFor(callback, withHangCap(options))) as typeof vi.waitFor
vi.waitUntil = ((callback, options) =>
  waitUntil(callback, withHangCap(options))) as typeof vi.waitUntil
