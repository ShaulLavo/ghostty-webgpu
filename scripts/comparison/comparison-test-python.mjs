import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { missingPython, pythonFor } from './comparison-counters.mjs'

/**
 * Runs Python for a test and returns the result. Without Python it skips the test and returns
 * nothing, but in CI it fails the test: CI has to run them all.
 */
export function runPython(
  context,
  args,
  {
    ci = Boolean(process.env.CI),
    executable = pythonFor(process.platform),
    timeout,
    warn = console.warn,
  } = {},
) {
  const result = spawnSync(executable, args, { encoding: 'utf8', timeout })
  if (result.error?.code !== 'ENOENT') return result
  const message = missingPython(process.platform)
  assert(!ci, `${message} CI must run this test.`)
  // Bun does not print the reason of a skipped test.
  warn(message)
  context.skip(message)
}
