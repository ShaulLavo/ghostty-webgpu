/**
 * Browser test hang caps: how long a test waits for an outcome before it fails, not how fast the
 * outcome should arrive. A wait outlasts the worker's 15 s reply guard, so a hung worker reports its
 * own error first. The longest passing tests take 18 s in CI.
 */
export const browserHangCaps = { wait: 30_000, test: 60_000 } as const
