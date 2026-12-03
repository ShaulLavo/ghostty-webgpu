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

test('refuses a shared host whose network other jobs can change, with a command to copy', () => {
  const host = { shared: true, interfaces: interfaceNames(table) }
  assert.throws(() => requireLoopback('suite-name', ['bun', 'a file.ts', "-t=it's"], host, {}), {
    message:
      'suite-name needs a loopback-only network on this host, but can see docker0.\n' +
      'Run it as: bun /work/heavy-runner/current/run.js --host local --class browser ' +
      "--net loopback suite-name -- bun 'a file.ts' '-t=it'\\''s'",
  })
})

test('keeps inline engine and selection settings in the command to copy', () => {
  const host = { shared: true, interfaces: interfaceNames(table) }
  vi.stubEnv('GHOSTTY_BROWSER_ENGINE', 'webkit')
  vi.stubEnv('PLAYWRIGHT_BROWSERS_PATH', '/tmp/some browsers')
  try {
    assert.throws(
      () => requireLoopback('test:browser', ['bun', 'run', 'test:browser'], host),
      (error: Error) => {
        const copied = error.message.slice(error.message.indexOf('--net loopback'))
        assert.match(copied, / -- env .*GHOSTTY_BROWSER_ENGINE=webkit .*bun run test:browser$/)
        assert.match(copied, /'PLAYWRIGHT_BROWSERS_PATH=\/tmp\/some browsers'/)
        return true
      },
    )
  } finally {
    vi.unstubAllEnvs()
  }
})

test('runs in a loopback-only network, and on hosts that are not shared', () => {
  requireLoopback('suite-name', ['true'], { shared: true, interfaces: ['lo'] })
  requireLoopback('suite-name', ['true'], { shared: false, interfaces: ['lo', 'eth0'] })
})
