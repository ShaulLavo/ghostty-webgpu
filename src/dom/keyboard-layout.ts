import { isUnicodeScalar, layoutCharacter, physicalCharacter } from '../term/key-text.js'
import type { TerminalKeyInput } from '../term/types.js'
import { keyLetter } from './option-as-alt.js'

type Layout = Pick<ReadonlyMap<string, string>, 'get'>
interface Keyboard {
  addEventListener?: EventTarget['addEventListener']
  getLayoutMap(): Promise<Layout>
}

/** A shifted symbol alone cannot tell us what the key types without Shift. */
export class KeyboardLayout {
  private map?: Layout
  private generation = 0

  constructor(textarea: HTMLTextAreaElement, signal: AbortSignal) {
    const keyboard = (navigator as Navigator & { keyboard?: Keyboard }).keyboard
    if (!keyboard?.getLayoutMap) return
    const refresh = () => void this.read(keyboard)
    if (keyboard.addEventListener) keyboard.addEventListener('layoutchange', refresh, { signal })
    else textarea.addEventListener('focus', refresh, { signal })
    refresh()
  }

  private async read(keyboard: Keyboard): Promise<void> {
    const generation = ++this.generation
    try {
      const map = await keyboard.getLayoutMap()
      if (generation === this.generation) this.map = map
    } catch {
      if (generation === this.generation) this.map = undefined
      // Embedded terminals may be denied keyboard-map access.
    }
  }

  character(event: KeyboardEvent, input: TerminalKeyInput): string | undefined {
    if (input.composing) return undefined
    const typed = layoutCharacter(input)
    if (typed) return typed
    if (!input.text && event.keyCode) {
      const letter = keyLetter(event)
      if (letter) return letter.toLowerCase()
    }
    const mapped = this.map?.get(event.code)
    if (mapped && isUnicodeScalar(mapped)) return mapped
    // Keep the fallback with the press even if Shift is released or the layout arrives later.
    return physicalCharacter(input.code)
  }
}
