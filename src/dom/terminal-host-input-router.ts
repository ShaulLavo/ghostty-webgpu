import { createGhosttyError } from '../core/error.js'
import type { ExtensionDispatch } from '../extensions/manager.js'
import {
  InputDecision,
  TerminalInputType,
  type TerminalInputEvent,
  type TerminalInputHandler,
  type TerminalTextInputType,
} from '../extensions/types.js'
import type { TerminalInputData } from '../term/types.js'
import type { TerminalHostInput } from './terminal-host-input.js'
import type { TerminalInputConnection } from './types.js'

interface TerminalInputRouterSource {
  readonly dispatch: ExtensionDispatch
  isOpen(): boolean
  reportError(cause: unknown, operation: string): void
}

type InputOwner = TerminalInputConnection & { readonly handler: TerminalInputHandler }

/** Offers terminal input to the connected input owner, then to extensions, before the session sees it. */
export class TerminalInputRouter {
  private owner?: InputOwner

  constructor(private readonly source: TerminalInputRouterSource) {}

  /** Whether any owner or extension could claim input. */
  get claiming(): boolean {
    return this.owner !== undefined || this.source.dispatch.input !== undefined
  }

  connect(
    handler: TerminalInputHandler,
    input: Pick<TerminalHostInput, 'capture' | 'disabled'>,
  ): TerminalInputConnection {
    if (typeof handler !== 'function')
      throw createGhosttyError('input.connect', 'Input owner must be a function')
    if (this.owner)
      throw createGhosttyError('input.connect', 'Terminal original input already has an owner')
    const controller = new AbortController()
    const connection: InputOwner = {
      handler,
      capture: () => input.capture(controller.signal),
      get disabled() {
        return input.disabled
      },
      signal: controller.signal,
      dispose: () => {
        if (this.owner === connection) this.owner = undefined
        controller.abort()
      },
    }
    this.owner = connection
    return connection
  }

  claim(input: TerminalInputEvent): boolean {
    const owner = this.owner
    if (owner && (this.ownerClaims(owner, input) || owner.signal.aborted || !this.source.isOpen()))
      return true
    return (this.source.dispatch.input?.(input) ?? false) || !this.source.isOpen()
  }

  readonly claimKey = (event: KeyboardEvent): boolean => {
    if (!this.claiming) return false
    return this.claim({ type: TerminalInputType.key, event })
  }

  readonly claimText = (type: TerminalTextInputType, data: TerminalInputData): boolean => {
    if (!this.claiming) return false
    if (type === TerminalInputType.composition) return this.claim({ type, text: data as string })
    return this.claim({ type, data })
  }

  dispose(): void {
    this.owner?.dispose()
  }

  private ownerClaims(owner: InputOwner, input: TerminalInputEvent): boolean {
    try {
      const decision: unknown = owner.handler(input)
      if (decision === InputDecision.claim || decision === InputDecision.pass)
        return decision === InputDecision.claim
      void Promise.resolve(decision).catch((cause: unknown) =>
        this.source.reportError(cause, 'input.owner'),
      )
      throw createGhosttyError('input.owner', 'Input owner must return claim or pass synchronously')
    } catch (cause) {
      this.source.reportError(cause, 'input.owner')
      return false
    }
  }
}
