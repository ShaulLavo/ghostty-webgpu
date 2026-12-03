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

type Env = Readonly<Record<string, string | undefined>>

// Engine and selection settings may have been set inline, so a copied command has to repeat them.
function withSettings(command: readonly string[], env: Env): readonly string[] {
  const settings = Object.entries(env)
    .filter(([name]) => /^(GHOSTTY|PLAYWRIGHT)_/.test(name))
    .map(([name, value]) => `${name}=${value}`)
  if (settings.length === 0) return command
  return ['env'].concat(settings.toSorted(), command)
}

// Chromium aborts in-flight requests, loopback ones included, when any host address changes.
export function requireLoopback(
  suite: string,
  command: readonly string[],
  host: SuiteHost = currentHost(),
  env: Env = process.env,
): void {
  if (!host.shared) return
  const outside = host.interfaces.filter((name) => name !== 'lo')
  if (outside.length === 0) return
  throw new Error(
    `${suite} needs a loopback-only network on this host, but can see ${outside.join(', ')}.\n` +
      `Run it as: bun ${runner} --host local --class browser --net loopback ${suite} -- ` +
      withSettings(command, env).map(shellWord).join(' '),
  )
}
