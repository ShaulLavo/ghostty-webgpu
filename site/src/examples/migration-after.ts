import { Terminal, type TerminalSearchEvent } from 'ghostty-webgpu'

export async function mountGhostty(
  host: HTMLElement,
  send: (bytes: Uint8Array) => void,
  report: (result: TerminalSearchEvent) => void,
) {
  const terminal = await Terminal.create()
  try {
    terminal.onData(({ bytes }) => send(bytes))
    terminal.on('search', report)
    await terminal.open(host)
    terminal.writeln('Build error in main.ts')
    terminal.search('error')
    terminal.focus()
    return terminal
  } catch (cause) {
    terminal.dispose()
    throw cause
  }
}
