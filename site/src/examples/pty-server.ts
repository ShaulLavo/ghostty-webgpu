import { Control, flowError, headerBytes, windowBytes } from './flow.js'

interface ShellConnection {
  process?: ReturnType<typeof Bun.spawn>
  output?: ShellOutput
}

type Socket = Bun.ServerWebSocket<ShellConnection>
const invalidControl = 1003
const dropped = 0

class ShellOutput {
  private readonly frame = new Uint8Array(headerBytes + windowBytes)
  private queued = 0
  private end = 0
  private waiting = false
  private eof = false

  constructor(private readonly socket: Socket) {}

  push(bytes: Uint8Array) {
    if (this.queued + bytes.length > windowBytes)
      return this.socket.close(flowError, 'PTY output overflow')
    this.frame.set(bytes, headerBytes + this.queued)
    this.queued += bytes.length
    this.flush()
  }

  parsed(end: unknown) {
    if (!this.waiting || end !== this.end)
      return this.socket.close(flowError, 'Unexpected PTY acknowledgement')
    this.waiting = false
    this.flush()
  }

  finish() {
    this.eof = true
    this.flush()
  }

  private flush() {
    if (this.waiting || this.socket.readyState !== WebSocket.OPEN) return
    if (this.queued === 0) {
      if (this.eof) this.socket.close()
      return
    }
    new DataView(this.frame.buffer).setBigUint64(0, BigInt(this.end))
    const frame = this.frame.subarray(0, headerBytes + this.queued)
    this.end += this.queued
    this.queued = 0
    this.waiting = true
    if (this.socket.send(frame) === dropped) this.socket.close(flowError, 'Dropped PTY output')
  }
}

function resize(socket: Socket, columns: number, rows: number) {
  if (
    !Number.isInteger(columns) ||
    columns < 1 ||
    columns > 500 ||
    !Number.isInteger(rows) ||
    rows < 1 ||
    rows > 200
  )
    return socket.close(invalidControl, 'Invalid PTY size')
  const terminal = socket.data.process?.terminal
  if (terminal) return terminal.resize(columns, rows)

  const output = new ShellOutput(socket)
  socket.data.output = output
  socket.data.process = Bun.spawn(['bash', '--noprofile', '--norc'], {
    env: { ...process.env, TERM: 'xterm-256color' },
    terminal: {
      cols: columns,
      rows,
      data: (_terminal, bytes) => output.push(bytes),
      exit: () => output.finish(),
    },
  })
}

function control(socket: Socket, message: string) {
  let value: unknown
  try {
    value = JSON.parse(message)
  } catch {
    return socket.close(invalidControl, 'Expected JSON')
  }
  if (!value || typeof value !== 'object' || !('type' in value))
    return socket.close(invalidControl, 'Missing control type')
  if (value.type === Control.parsed && 'end' in value && socket.data.output)
    return socket.data.output.parsed(value.end)
  if (
    value.type !== Control.resize ||
    !('columns' in value) ||
    !('rows' in value) ||
    typeof value.columns !== 'number' ||
    typeof value.rows !== 'number'
  )
    return socket.close(invalidControl, 'Expected PTY size')
  resize(socket, value.columns, value.rows)
}

export function serveShell(port = 8080) {
  return Bun.serve<ShellConnection>({
    hostname: '127.0.0.1',
    port,
    fetch(request, server) {
      if (new URL(request.url).pathname !== '/pty')
        return new Response('Missing route', { status: 404 })
      const origin = URL.parse(request.headers.get('origin') ?? '')
      if (origin?.protocol !== 'http:' || !['localhost', '127.0.0.1'].includes(origin.hostname))
        return new Response('Loopback browser origin required', { status: 403 })
      if (server.upgrade(request, { data: {} })) return
      return new Response('WebSocket required', { status: 400 })
    },
    websocket: {
      message(socket, message) {
        if (typeof message === 'string') return control(socket, message)
        const terminal = socket.data.process?.terminal
        if (!terminal) return socket.close(invalidControl, 'Send the initial PTY size first')
        terminal.write(message)
      },
      close(socket) {
        socket.data.process?.kill()
        socket.data.process?.terminal?.close()
      },
    },
  })
}

if (import.meta.main) {
  serveShell()
  console.log('Shell WebSocket listening at ws://127.0.0.1:8080/pty')
}
