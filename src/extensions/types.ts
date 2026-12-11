import type { TerminalApi } from '../dom/terminal-api.js'
import type { GhosttyWebGpuTerminalEventMap } from '../dom/types.js'
import type { LinkProvider } from '../term/links.js'
import type { TerminalInputData, TerminalKeyInput } from '../term/types.js'

/** Kinds of input a terminal input handler can claim. */
export const TerminalInputType = {
  key: 'key',
  paste: 'paste',
  text: 'text',
  composition: 'composition',
} as const

/** Text input kinds: everything but keys. */
export type TerminalTextInputType =
  | typeof TerminalInputType.paste
  | typeof TerminalInputType.text
  | typeof TerminalInputType.composition

export type TerminalInputEvent =
  | { readonly type: typeof TerminalInputType.key; readonly event: KeyboardEvent }
  | { readonly type: typeof TerminalInputType.key; readonly input: TerminalKeyInput }
  | {
      readonly type: typeof TerminalInputType.paste | typeof TerminalInputType.text
      readonly data: TerminalInputData
    }
  | { readonly type: typeof TerminalInputType.composition; readonly text: string }

/** What a terminal input handler decides about an event. */
export const InputDecision = { claim: 'claim', pass: 'pass' } as const
export type InputDecision = (typeof InputDecision)[keyof typeof InputDecision]
export type TerminalInputHandler = (event: TerminalInputEvent) => InputDecision

// Output timing is recorded only for host listeners (`terminal.on('outputTiming')`).
// A handler may return a promise; the manager reports its rejection as an extension event error.
type TerminalEventHandlers = {
  readonly [Event in Exclude<keyof GhosttyWebGpuTerminalEventMap, 'outputTiming'>]?: (
    event: GhosttyWebGpuTerminalEventMap[Event],
  ) => unknown
}

export interface OscEvent {
  readonly number: number
  readonly payload: string
  readonly terminator: 'bel' | 'st'
  readonly truncated: boolean
}

export type OscObserver = (event: OscEvent) => void
export type TerminalCommand = () => void | Promise<void>

export interface ExtensionScope {
  readonly terminal: TerminalApi
  readonly signal: AbortSignal
  own(cleanup: () => void): void
}

interface Hooks {
  readonly input?: TerminalInputHandler
  readonly events?: TerminalEventHandlers
  readonly osc?: Readonly<Record<number, OscObserver>>
  readonly links?: LinkProvider<Event>
  readonly commands?: Readonly<Record<string, TerminalCommand>>
}

export type Contributions<Api = void> = Hooks &
  ([Api] extends [void] ? { readonly api?: Api } : { readonly api: Api })

export interface Extension<Api = void> {
  readonly name: string
  setup(scope: ExtensionScope): Contributions<Api>
}

export type ExtensionValue = Extension<void> | Extension<unknown>
export type ExtensionInput = ExtensionValue | readonly ExtensionInput[]

export interface ExtensionHandle<Api = void> {
  readonly api: Api
  dispose(): void
}
