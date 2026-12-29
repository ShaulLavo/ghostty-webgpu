import { Terminal } from 'ghostty-webgpu'
import { Control, receiveOutput } from './flow.js'

export async function connectShell(host: HTMLElement, url: string) {
  const terminal = await Terminal.create()
  let socket: WebSocket
  try {
    await terminal.open(host)
    socket = new WebSocket(url)
  } catch (error) {
    terminal.dispose()
    throw error
  }

  socket.binaryType = 'arraybuffer'
  const receive = receiveOutput(socket, (bytes) => terminal.writeBatched(bytes))
  socket.addEventListener('message', ({ data }) => void receive(data))
  const sendSize = () => {
    if (socket.readyState !== WebSocket.OPEN) return
    const { columns, rows } = terminal.geometry()
    socket.send(JSON.stringify({ type: Control.resize, columns, rows }))
  }
  socket.addEventListener('open', () => {
    sendSize()
    terminal.onResize(sendSize)
    terminal.onData(({ bytes }) => {
      if (socket.readyState === WebSocket.OPEN) socket.send(new Uint8Array(bytes))
    })
    terminal.focus()
  })
  socket.addEventListener('close', () => terminal.dispose())
  return () => {
    socket.close()
    terminal.dispose()
  }
}
