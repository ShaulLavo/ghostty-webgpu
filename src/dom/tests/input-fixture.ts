import type { GhosttyRuntime } from '../../core/runtime.js'
import { TerminalSession } from '../../term/session.js'
import { createDomInputController, type InputPlatform } from '../input.js'
import type { GhosttyWebGpuTerminalInputHooks } from '../types.js'

/** The real input controller and session on an attached textarea, without a renderer. */
export async function inputFixture(
  runtime: GhosttyRuntime,
  platform: InputPlatform,
  hooks: GhosttyWebGpuTerminalInputHooks = {},
) {
  const session = await TerminalSession.create({ runtime: { kind: 'borrowed', runtime } })
  const textarea = document.createElement('textarea')
  document.body.append(textarea)
  const output: string[] = []
  session.on('data', ({ bytes }) => output.push(new TextDecoder().decode(bytes)))
  const controller = createDomInputController({
    hooks,
    platform,
    textarea,
    session,
    signal: new AbortController().signal,
    onError: (cause) => {
      throw cause
    },
  })
  return {
    session,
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
