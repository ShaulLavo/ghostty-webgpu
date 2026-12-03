import { expect, it, vi } from 'vitest'

it('gives vi.waitFor and vi.waitUntil the shared hang cap instead of their 1 s default', async () => {
  const shown = performance.now() + 1_500
  await vi.waitFor(() => expect(performance.now()).toBeGreaterThanOrEqual(shown))
  const drawn = performance.now() + 1_500
  await vi.waitUntil(() => performance.now() >= drawn)
})
