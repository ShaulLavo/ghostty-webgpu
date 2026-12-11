// Host and library names the comparison harness branches on. The harness ships as plain
// JavaScript that runs on Node 20 and loads under a vm sandbox in its tests, so it keeps its own
// copy of these values instead of importing scripts/platform.ts or bench/terminal-library.ts.
// comparison-counters.mjs stays self-contained and keeps its literals; its tests run it from a
// copied file.

/** `process.platform` values. */
export const NodePlatform = Object.freeze({ linux: 'linux', darwin: 'darwin', win32: 'win32' })

/** Node system error codes (`error.code`). */
export const NodeErrorCode = Object.freeze({ ENOENT: 'ENOENT', ESRCH: 'ESRCH' })

/** Playwright browser engine names. */
export const BrowserName = Object.freeze({ chromium: 'chromium' })

/** Playwright console message types. */
export const ConsoleMessageType = Object.freeze({ error: 'error' })

/** Terminal libraries the comparison drives by name. */
export const TerminalLibrary = Object.freeze({
  ghosttyWebgpu: 'ghostty-webgpu',
  ghosttyWeb: 'ghostty-web',
})
