import { expect } from 'vitest'
import { cdp } from 'vitest/browser'

/** Chromium only. Waits until forced garbage collection has reclaimed the target. */
export async function expectCollected(target: WeakRef<object>): Promise<void> {
  await expect
    .poll(async () => {
      // A WeakRef keeps its target alive for the current job.
      await new Promise(requestAnimationFrame)
      await cdp().send('HeapProfiler.collectGarbage')
      return target.deref() === undefined
    })
    .toBe(true)
}
