import assert from 'node:assert/strict'
import { test } from 'vitest'
import { interfaceNames, requireLoopback } from './require-loopback.ts'

const table = [
  'Inter-|   Receive                |  Transmit',
  ' face |bytes    packets errs drop|bytes    packets errs drop',
  '    lo:  100       2    0    0      100       2    0    0',
  'docker0:    0       0    0    0        0       0    0    0',
  '',
].join('\n')

test('reads every interface, including ones that carry no traffic', () => {
  assert.deepEqual(interfaceNames(table), ['lo', 'docker0'])
})

test('refuses a shared host whose network other jobs can change', () => {
  assert.throws(
    () => requireLoopback('suite-name', { shared: true, interfaces: interfaceNames(table) }),
    /suite-name needs a loopback-only network.*can see docker0\.\nRun it as: .*--net loopback/,
  )
})

test('runs in a loopback-only network, and on hosts that are not shared', () => {
  requireLoopback('suite-name', { shared: true, interfaces: ['lo'] })
  requireLoopback('suite-name', { shared: false, interfaces: ['lo', 'eth0'] })
})
