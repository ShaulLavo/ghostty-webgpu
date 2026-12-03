/**
 * Browser test hang caps: how long a test waits for an outcome before it fails, not how fast the
 * outcome should arrive. Firefox can stop every refresh-driver tick, `requestAnimationFrame`
 * included, for 10 or 20 s while a compositor transaction stays pending ("entering wait mode"), and
 * blocks a worker's WebGL context creation for as long. Frame waits sit well above that.
 */
export const browserHangCaps = { wait: 30_000, test: 60_000 } as const
