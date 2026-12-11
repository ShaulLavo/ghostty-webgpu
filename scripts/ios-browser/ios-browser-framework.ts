// Values of the @waffle-os/runtime page-runner protocol that this harness reads and writes.

/** Ordinary Vitest end status, as the framework and the host summary report it. */
export const FrameworkStatus = {
  passed: 'passed',
  failed: 'failed',
  interrupted: 'interrupted',
} as const
export type FrameworkStatus = (typeof FrameworkStatus)[keyof typeof FrameworkStatus]

/** Whether a host cleanup step or a trace document was confirmed. */
export const ConfirmationStatus = {
  confirmed: 'confirmed',
  notCreated: 'not-created',
  unconfirmed: 'unconfirmed',
} as const
export type ConfirmationStatus = (typeof ConfirmationStatus)[keyof typeof ConfirmationStatus]

/** Which realm a framework trace document belongs to. */
export const FrameworkTraceKind = {
  orchestrator: 'orchestrator',
  tester: 'tester',
} as const

/** Vitest task result states, which the framework forwards in its task updates. */
export const VitestTaskState = {
  run: 'run',
  pass: 'pass',
  fail: 'fail',
  skip: 'skip',
  todo: 'todo',
  only: 'only',
  queued: 'queued',
} as const

/** Host exit codes; see docs/ios-framework-runner.md. */
export const HostExit = {
  testFailure: 1,
  infrastructure: 2,
  precondition: 3,
  selectedFileComplete: 4,
} as const
export type HostExit = (typeof HostExit)[keyof typeof HostExit]
