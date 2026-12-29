import { expect, test } from 'bun:test'
import {
  Control,
  flowError,
  headerBytes,
  receiveOutput,
  windowBytes,
} from '../src/examples/flow.js'
import { serveShell } from '../src/examples/pty-server.js'
import { pipeOutput } from '../src/examples/stream.js'

const shellTest = test.skipIf(process.platform === 'win32' || !Bun.which('bash'))
// Bun's WebSocket accepts request headers; the DOM constructor type in this project does not.
const BunWebSocket = WebSocket as unknown as new (
  url: string,
  options: Bun.WebSocketOptions,
) => WebSocket

function frame(offset: number, ...bytes: number[]) {
  const data = new ArrayBuffer(headerBytes + bytes.length)
  new DataView(data).setBigUint64(0, BigInt(offset))
  new Uint8Array(data, headerBytes).set(bytes)
  return data
}

function client() {
  const sent: unknown[] = []
  const socket = {
    readyState: WebSocket.OPEN as WebSocket['readyState'],
    send: (message: unknown) => sent.push(message),
    close(code?: number) {
      this.readyState = WebSocket.CLOSING
      sent.push(code)
    },
  }
  return { socket, sent }
}

test('the browser returns cumulative byte credit only after parsing each raw frame', async () => {
  const { socket, sent } = client()
  const parsed = Promise.withResolvers<void>()
  const writes: Uint8Array[] = []
  const receive = receiveOutput(socket, (bytes) => {
    writes.push(bytes)
    return parsed.promise
  })
  const first = receive(frame(0, 0xff, 0, 0xf0))
  await Promise.resolve()
  expect(sent).toEqual([])
  parsed.resolve()
  await first
  await receive(frame(3, 0x9f, 0x99, 0x82))
  expect(writes).toEqual([Uint8Array.of(0xff, 0, 0xf0), Uint8Array.of(0x9f, 0x99, 0x82)])
  expect(sent).toEqual(['{"type":"parsed","end":3}', '{"type":"parsed","end":6}'])
  await receive(frame(3, 0x82))
  expect(sent.at(-1)).toBe(flowError)
  expect(writes).toHaveLength(2)
})

test('invalid output closes the socket before any terminal write', async () => {
  for (const data of [
    'text',
    frame(1, 42),
    frame(0),
    new ArrayBuffer(headerBytes + windowBytes + 1),
  ]) {
    const { socket, sent } = client()
    const receive = receiveOutput(socket, () => {
      sent.push('unexpected write')
      return Promise.resolve()
    })
    await receive(data)
    expect(sent).toEqual([flowError])
  }
})

test('a second frame during parsing or a failed parse closes without returning credit', async () => {
  const { socket, sent } = client()
  const parsed = Promise.withResolvers<void>()
  const receive = receiveOutput(socket, () => parsed.promise)
  const first = receive(frame(0, 42))
  await receive(frame(1, 43))
  parsed.resolve()
  await first
  expect(sent).toEqual([flowError])

  const failed = client()
  await receiveOutput(failed.socket, () => Promise.reject(new Error('disposed')))(frame(0, 42))
  expect(failed.sent).toEqual([flowError])
})

test('pulling waits for parsing and cancels the source on failure', async () => {
  let reads = 0
  let cancelled: unknown
  const source = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        controller.enqueue(Uint8Array.of(++reads))
      },
      cancel(reason) {
        cancelled = reason
      },
    },
    { highWaterMark: 0 },
  )
  const started = Promise.withResolvers<void>()
  const parsed = Promise.withResolvers<{ revision: number }>()
  const failure = new Error('queue full')
  const result = pipeOutput(
    {
      writeBatched(bytes) {
        if (reads > 1) return Promise.reject(failure)
        expect(bytes).toEqual(Uint8Array.of(1))
        started.resolve()
        return parsed.promise
      },
    },
    source,
  )
  await started.promise
  expect(reads).toBe(1)
  parsed.resolve({ revision: 1 })
  await expect(result).rejects.toBe(failure)
  expect(reads).toBe(2)
  expect(cancelled).toBe(failure)
  expect(source.locked).toBe(false)
})

test('a completed pipe releases its stream', async () => {
  const source = new ReadableStream<Uint8Array>({ start: (controller) => controller.close() })
  await pipeOutput({ writeBatched: () => Promise.reject(new Error('unexpected write')) }, source)
  expect(source.locked).toBe(false)
})

const timeout = 30_000
const initialSize = JSON.stringify({ type: Control.resize, columns: 91, rows: 17 })
const encoder = new TextEncoder()

async function runShell(start: (socket: WebSocket) => void) {
  const server = serveShell(0)
  const socket = new BunWebSocket(`ws://127.0.0.1:${server.port}/pty`, {
    headers: { Origin: 'http://localhost:5173' },
  })
  socket.binaryType = 'arraybuffer'
  const closed = Promise.withResolvers<CloseEvent>()
  const timer = setTimeout(() => closed.reject(new Error('PTY did not close')), timeout)
  try {
    socket.onerror = closed.reject
    socket.onclose = closed.resolve
    socket.onopen = () => start(socket)
    return await closed.promise
  } finally {
    clearTimeout(timer)
    socket.close()
    await server.stop(true)
  }
}

shellTest('the local server rejects missing and non-loopback browser origins', async () => {
  const server = serveShell(0)
  try {
    for (const origin of ['https://example.org', 'invalid', '']) {
      const response = await fetch(`http://127.0.0.1:${server.port}/pty`, { headers: { origin } })
      expect(response.status).toBe(403)
    }
  } finally {
    await server.stop(true)
  }
})

shellTest(
  'Bash starts fitted, resizes before input and echoes raw bytes before exit',
  async () => {
    const output: number[] = []
    const raw = Uint8Array.of(0xff, 0, 0xfe)
    let resized = false
    function read(socket: WebSocket, bytes: Uint8Array) {
      for (const byte of bytes) output.push(byte)
      // Bash emits SOH only after stty has disabled echo and input translation.
      if (bytes.includes(0x01)) socket.send(raw)
      if (resized || !Buffer.from(output).includes('17 91')) return
      resized = true
      socket.send(JSON.stringify({ type: Control.resize, columns: 105, rows: 23 }))
      socket.send(
        encoder.encode(
          "stty size; stty raw -echo; printf '\\001'; dd bs=1 count=3 2>/dev/null; exit\n",
        ),
      )
    }
    const closed = await runShell((socket) => {
      const receive = receiveOutput(socket, (bytes) => {
        read(socket, bytes)
        return Promise.resolve()
      })
      socket.onmessage = ({ data }) => void receive(data)
      socket.send(initialSize)
      socket.send(encoder.encode('stty size\n'))
    })
    expect(closed.code).toBe(1000)
    expect(Buffer.from(output).includes('23 105')).toBe(true)
    expect(Buffer.from(output).includes(raw)).toBe(true)
  },
  timeout * 2,
)

shellTest(
  'malformed control, invalid sizes and input before resize close the socket',
  async () => {
    for (const data of ['{', '{"type":"resize","columns":0,"rows":17}', encoder.encode('exit\n')]) {
      const closed = await runShell((socket) => socket.send(data))
      expect(closed.code).toBe(1003)
    }
  },
  timeout * 2,
)

shellTest(
  'the server rejects unearned credit',
  async () => {
    const closed = await runShell((socket) => {
      socket.onmessage = () => socket.send('{"type":"parsed","end":0}')
      socket.send(initialSize)
    })
    expect(closed.code).toBe(flowError)
  },
  timeout * 2,
)

shellTest(
  'a stalled parser receives one frame before bounded PTY staging overflows',
  async () => {
    let frames = 0
    const closed = await runShell((socket) => {
      socket.onmessage = () => {
        frames++
      }
      socket.send(initialSize)
      socket.send(encoder.encode(`head -c ${windowBytes * 3} /dev/zero\n`))
    })
    expect(closed.code).toBe(flowError)
    expect(frames).toBe(1)
  },
  timeout * 2,
)
