import { expect, it } from 'vitest'
import { page } from 'vitest/browser'

// Temporary: proves the CI browser step fails when a test writes beside itself. Reverted next.
it('saves a screenshot beside the test file', async () => {
  document.body.textContent = 'demo'
  expect(await page.screenshot({ path: 'beside-test.png' })).toContain('beside-test.png')
})
