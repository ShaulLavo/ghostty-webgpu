import { execFileSync } from 'node:child_process'

// Browser tests may write only to gitignored paths such as .artifacts/. A run that leaves a new
// untracked file or a changed tracked file in the checkout fails, whatever API wrote it.
export function checkoutStatus(root: string): string[] {
  return execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], {
    cwd: root,
    encoding: 'utf8',
  })
    .split('\n')
    .filter((line) => line !== '')
}

export function checkoutWrites(before: readonly string[], after: readonly string[]): string[] {
  const existing = new Set(before)
  return after.filter((line) => !existing.has(line))
}

export function reportCheckoutWrites(writes: readonly string[]): boolean {
  if (writes.length === 0) return true
  console.error(
    `Browser tests wrote into the checkout outside gitignored paths (save under .artifacts/ with saveScreenshot):\n${writes.join('\n')}`,
  )
  return false
}
