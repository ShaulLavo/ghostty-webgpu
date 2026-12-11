import { existsSync, readFileSync } from 'node:fs'
import { NodePlatform } from '../platform.ts'

// Installed only on the shared build host, where other jobs' containers change interfaces.
const runner = '/work/heavy-runner/current/run.js'

export type SuiteHost = { readonly shared: boolean; readonly interfaces: readonly string[] }

// /proc/net/dev also lists interfaces that are down or have no address.
export function interfaceNames(table: string): string[] {
  return table
    .split('\n')
    .filter((line) => line.includes(':'))
    .map((line) => line.slice(0, line.indexOf(':')).trim())
}

function currentHost(): SuiteHost {
  if (process.platform !== NodePlatform.linux || !existsSync(runner))
    return { shared: false, interfaces: [] }
  return { shared: true, interfaces: interfaceNames(readFileSync('/proc/net/dev', 'utf8')) }
}

// The caller's own command is never rebuilt: inline settings are not visible from here, and
// echoing the environment could print secrets. The runner passes the environment through.
const prefix = `bun ${runner} --host local --class browser --net loopback browser-tests -- env`

// Chromium aborts in-flight requests, loopback ones included, when any host address changes.
export function requireLoopback(suite: string, host: SuiteHost = currentHost()): void {
  if (!host.shared) return
  const outside = host.interfaces.filter((name) => name !== 'lo')
  if (outside.length === 0) return
  throw new Error(
    [
      `${suite} needs a loopback-only network on this host, but can see ${outside.join(', ')}.`,
      "Other jobs' containers change interfaces here, and Chromium then aborts its requests.",
      'Put this in front of your own command line, unchanged, inline VAR=value settings included:',
      `  ${prefix}`,
      'For example, `bun run test:browser` becomes:',
      `  ${prefix} bun run test:browser`,
    ].join('\n'),
  )
}
