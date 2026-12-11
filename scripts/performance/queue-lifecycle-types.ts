export const LifecycleCase = {
  submittedWork: 'submitted-work',
  replacement: 'replacement',
  lateReplacement: 'late-replacement',
  generationChange: 'generation-change',
  constructionFailure: 'construction-failure',
  replacementFailure: 'replacement-failure',
  externalDestroy: 'external-destroy',
  realmRemoval: 'realm-removal',
} as const
export type LifecycleCase = (typeof LifecycleCase)[keyof typeof LifecycleCase]
export const lifecycleCases: readonly LifecycleCase[] = Object.values(LifecycleCase)

export interface LifecycleEvent {
  device: string
  event: string
  pending: number
  sequence: number
  submits: number
  writes: number
}

export interface LifecycleResult {
  events: LifecycleEvent[]
  frames: number
  restores: number
}

interface LifecycleHarness {
  run(name: LifecycleCase): Promise<LifecycleResult>
}

declare global {
  interface Window {
    queueLifecycle: LifecycleHarness
    queueLifecycleEvent?: (event: LifecycleEvent) => void
    queueLifecycleRemove?: () => void
    queueLifecycleRealmEvents?: LifecycleEvent[]
  }
}
