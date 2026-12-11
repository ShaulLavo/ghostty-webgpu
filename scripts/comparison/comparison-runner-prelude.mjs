import { readFileSync } from 'node:fs'

// Tests evaluate slices of comparison-runner.mjs with `new Function`; this declares the
// constants those slices read from comparison-constants.mjs.
export const runnerConstants = readFileSync(
  new URL('./comparison-constants.mjs', import.meta.url),
  'utf8',
).replaceAll('export const ', 'const ')
