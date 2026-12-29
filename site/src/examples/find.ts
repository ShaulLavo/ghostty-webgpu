import type { TerminalApi } from 'ghostty-webgpu'
import type { FindBar } from 'ghostty-webgpu/find'

export function attachFind(terminal: TerminalApi, slot: HTMLElement, button: HTMLButtonElement) {
  let bar: FindBar | undefined
  const lifetime = new AbortController()
  const { signal } = lifetime

  async function open() {
    if (!bar) {
      const { createFindBar } = await import('ghostty-webgpu/find')
      if (signal.aborted) return
      bar ??= createFindBar(terminal, slot)
    }
    bar.open()
  }

  button.addEventListener('click', () => void open().catch(console.error), { signal })
  return () => {
    lifetime.abort()
    bar?.dispose()
  }
}
