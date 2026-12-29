/// <reference types="vite/client" />
import { Terminal } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'

export function mountXterm(host: HTMLElement, send: (bytes: Uint8Array) => void) {
  const terminal = new Terminal()
  const encoder = new TextEncoder()
  terminal.onData((text) => send(encoder.encode(text)))
  terminal.onBinary((data) => send(Uint8Array.from(data, (char) => char.charCodeAt(0))))
  terminal.open(host)
  terminal.writeln('Build error in main.ts')
  terminal.focus()
  return terminal
}
