import { expect } from 'vitest'
import type { GhosttyRuntime } from '../../core/runtime.js'
import { TerminalSession } from '../../term/session.js'
import {
  createDomInputController,
  type DomInputControllerOptions,
  type InputPlatform,
} from '../input.js'
import type { TerminalInputData, TerminalKeyInput } from '../../term/types.js'
import type { GhosttyWebGpuTerminalInputHooks } from '../types.js'

/** Text the controller took leaves the textarea one task after the edit. */
export async function emptied(textarea: HTMLTextAreaElement): Promise<void> {
  await expect.poll(() => textarea.value).toBe('')
}

function workerEncoding(session: TerminalSession) {
  return {
    key: async (input: TerminalKeyInput) => session.key(input),
    paste: async (data: TerminalInputData) => session.paste(data),
    sendInput: async (data: TerminalInputData) => session.sendInput(data),
  }
}

interface InputFixtureOptions extends Pick<DomInputControllerOptions, 'claimKey' | 'claimText'> {
  /** Encodes asynchronously, as a worker terminal does. */
  readonly worker?: boolean
}

/** The real input controller and session on an attached textarea, without a renderer. */
export async function inputFixture(
  runtime: GhosttyRuntime,
  platform: InputPlatform,
  hooks: GhosttyWebGpuTerminalInputHooks = {},
  { worker = false, claimKey, claimText }: InputFixtureOptions = {},
) {
  const session = await TerminalSession.create({ runtime: { kind: 'borrowed', runtime } })
  const textarea = document.createElement('textarea')
  document.body.append(textarea)
  const output: string[] = []
  session.on('data', ({ bytes }) => output.push(new TextDecoder().decode(bytes)))
  const controller = createDomInputController({
    ...(worker ? { encoding: workerEncoding(session) } : { session }),
    claimKey,
    claimText,
    hooks,
    platform,
    textarea,
    signal: new AbortController().signal,
    onError: (cause) => {
      throw cause
    },
  })
  return {
    session,
    controller,
    textarea,
    output,
    key(type: string, init: KeyboardEventInit) {
      const event = new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init })
      textarea.dispatchEvent(event)
      return event
    },
    [Symbol.dispose]() {
      controller.dispose()
      session.dispose()
      textarea.remove()
    },
  }
}
