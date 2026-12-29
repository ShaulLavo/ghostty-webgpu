import { Terminal } from 'ghostty-webgpu'

export async function mountTerminal(host: HTMLElement, signal?: AbortSignal) {
  const terminal = await Terminal.create()
  if (signal?.aborted) {
    terminal.dispose()
    signal.throwIfAborted()
  }
  signal?.addEventListener('abort', () => terminal.dispose(), { once: true })
  await terminal.open(host)
  terminal.writeln('Hello from Ghostty.')
  terminal.onData(({ bytes, origin }) => {
    if (origin === 'input') terminal.write(bytes)
  })
  terminal.focus()
  return terminal
}
