import { Terminal, TerminalWorkerError } from 'ghostty-webgpu/worker'
import { mountTerminal } from './minimal.js'

export async function mountWorker(host: HTMLElement, fontUrl: string) {
  try {
    const terminal = await Terminal.create({
      fonts: [{ family: 'Terminal Mono', source: { url: fontUrl } }],
    })
    await terminal.open(host)
    await terminal.writeln('Hello from the worker.')
    terminal.onData(({ bytes, origin }) => {
      if (origin === 'input') void terminal.write(bytes).catch(console.error)
    })
    terminal.focus()
    return terminal
  } catch (error) {
    if (!(error instanceof TerminalWorkerError) || error.code !== 'capability') throw error
    return mountTerminal(host)
  }
}
