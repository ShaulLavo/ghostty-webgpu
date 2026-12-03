import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test } from 'vitest'
import { checkoutStatus, checkoutWrites } from './checkout-writes.ts'

const roots: string[] = []
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function checkout(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'checkout-writes-'))
  roots.push(root)
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root })
  git('init', '-q')
  await writeFile(join(root, '.gitignore'), '.artifacts/\n')
  await mkdir(join(root, 'tests'))
  await writeFile(join(root, 'tests/tracked.png'), 'original')
  git('add', '.')
  git('-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'init')
  return root
}

test('reports new untracked and changed tracked files, not ignored artifacts', async () => {
  const root = await checkout()
  const before = checkoutStatus(root)
  expect(before).toEqual([])
  await mkdir(join(root, 'tests/.artifacts'))
  await writeFile(join(root, 'tests/.artifacts/ignored.png'), 'png')
  await writeFile(join(root, 'tests/beside-test.png'), 'png')
  await writeFile(join(root, 'tests/tracked.png'), 'overwritten')
  expect(checkoutWrites(before, checkoutStatus(root)).toSorted()).toEqual([
    ' M tests/tracked.png',
    '?? tests/beside-test.png',
  ])
})

test('ignores changes that were already in the checkout before the run', async () => {
  const root = await checkout()
  await writeFile(join(root, 'notes.txt'), 'local work')
  const before = checkoutStatus(root)
  expect(checkoutWrites(before, checkoutStatus(root))).toEqual([])
})
