import { spawnSync } from 'node:child_process'

// A new user and network namespace holding only loopback; `--keep-caps` lets the shell raise it.
const enter = ['--user', '--map-current-user', '--keep-caps', '--net', '--']
const loopbackUp = ['sh', '-c', 'ip link set lo up && exec "$@"', 'sh']

// False on macOS, and where unprivileged namespaces are blocked, as inside CI's container.
export const privateNetworkAvailable =
  spawnSync('unshare', enter.concat(loopbackUp, 'true'), { stdio: 'ignore' }).status === 0

// Chromium aborts every in-flight request, loopback ones included, on any host address change.
export function privateNetworkCommand(
  executable: string,
  args: readonly string[],
): { executable: string; args: string[] } {
  if (!privateNetworkAvailable) return { executable, args: args.slice() }
  return { executable: 'unshare', args: enter.concat(loopbackUp, executable, args) }
}
