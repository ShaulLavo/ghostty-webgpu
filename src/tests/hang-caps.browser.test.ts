import { expect, it, vi } from 'vitest'

it('gives vi.waitFor and vi.waitUntil the shared hang cap instead of their 1 s default', async () => {
  const shown = performance.now() + 1_500
  await vi.waitFor(() => expect(performance.now()).toBeGreaterThanOrEqual(shown))
  const drawn = performance.now() + 1_500
  await vi.waitUntil(() => performance.now() >= drawn)
})

it('gives an undefined vi.waitFor timeout the shared hang cap', async () => {
  const shown = performance.now() + 1_500
  await vi.waitFor(() => expect(performance.now()).toBeGreaterThanOrEqual(shown), {
    timeout: undefined,
  })
  const drawn = performance.now() + 1_500
  await vi.waitUntil(() => performance.now() >= drawn, { timeout: undefined, interval: 50 })
})
