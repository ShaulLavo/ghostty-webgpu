import assert from 'node:assert/strict'
import { test, vi } from 'vitest'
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

const shared = { shared: true, interfaces: interfaceNames(table) }
const prefix =
  'bun /work/heavy-runner/current/run.js --host local --class browser ' +
  '--net loopback browser-tests -- env'

test('refuses a shared host, with a prefix for the command of the caller', () => {
  assert.throws(() => requireLoopback('suite-name', shared), {
    message: [
      'suite-name needs a loopback-only network on this host, but can see docker0.',
      "Other jobs' containers change interfaces here, and Chromium then aborts its requests.",
      'Put this in front of your own command line, unchanged, inline VAR=value settings included:',
      `  ${prefix}`,
      'For example, `bun run test:browser` becomes:',
      `  ${prefix} bun run test:browser`,
    ].join('\n'),
  })
})

test('prints no environment values in the refusal', () => {
  vi.stubEnv('GHOSTTY_TOKEN', 'secret')
  vi.stubEnv('PLAYWRIGHT_TOKEN', 'secret')
  vi.stubEnv('WAYLAND_DISPLAY', 'secret')
  try {
    assert.throws(
      () => requireLoopback('suite-name', shared),
      (error: Error) => {
        assert.ok(error.message.includes(prefix))
        assert.doesNotMatch(error.message, /secret|GHOSTTY_|PLAYWRIGHT_|WAYLAND_/)
        return true
      },
    )
  } finally {
    vi.unstubAllEnvs()
  }
})

test('runs in a loopback-only network, and on hosts that are not shared', () => {
  requireLoopback('suite-name', { shared: true, interfaces: ['lo'] })
  requireLoopback('suite-name', { shared: false, interfaces: ['lo', 'eth0'] })
})
