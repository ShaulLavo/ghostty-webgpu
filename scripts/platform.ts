// Host values from Node and Playwright that the build, benchmark and test scripts branch on.

/** `process.platform` values. */
export const NodePlatform = {
  linux: 'linux',
  darwin: 'darwin',
  win32: 'win32',
} as const

/** Node system error codes (`error.code`). */
export const NodeErrorCode = {
  ENOENT: 'ENOENT',
  ESRCH: 'ESRCH',
} as const

/** Playwright browser engine names. */
export const BrowserName = {
  chromium: 'chromium',
  firefox: 'firefox',
  webkit: 'webkit',
} as const

/** Playwright console message types. */
export const ConsoleMessageType = {
  error: 'error',
} as const
