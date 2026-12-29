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

  const show = () => void open().catch(console.error)
  button.addEventListener('click', show, { signal })
  terminal.element?.addEventListener(
    'keydown',
    (event) => {
      if (event.key !== 'F3' || event.isComposing) return
      event.preventDefault()
      event.stopPropagation()
      show()
    },
    { capture: true, signal },
  )
  return () => {
    lifetime.abort()
    bar?.dispose()
  }
}
