import { existsSync, readFileSync } from 'node:fs'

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
  if (process.platform !== 'linux' || !existsSync(runner)) return { shared: false, interfaces: [] }
  return { shared: true, interfaces: interfaceNames(readFileSync('/proc/net/dev', 'utf8')) }
}

function shellWord(word: string): string {
  if (/^[\w./:=@-]+$/.test(word)) return word
  return `'${word.replaceAll("'", `'\\''`)}'`
}

// Chromium aborts in-flight requests, loopback ones included, when any host address changes.
export function requireLoopback(
  suite: string,
  command: readonly string[],
  host: SuiteHost = currentHost(),
): void {
  if (!host.shared) return
  const outside = host.interfaces.filter((name) => name !== 'lo')
  if (outside.length === 0) return
  throw new Error(
    `${suite} needs a loopback-only network on this host, but can see ${outside.join(', ')}.\n` +
      `Run it as: bun ${runner} --host local --class browser --net loopback ${suite} -- ` +
      command.map(shellWord).join(' '),
  )
}
