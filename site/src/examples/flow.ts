export const Control = { resize: 'resize', parsed: 'parsed' } as const
export const flowError = 4000
export const windowBytes = 64 * 1024
export const headerBytes = BigUint64Array.BYTES_PER_ELEMENT

// One frame spends the whole window, even when the payload is short.
export function receiveOutput(
  socket: Pick<WebSocket, 'readyState' | 'send' | 'close'>,
  write: (bytes: Uint8Array) => Promise<unknown>,
) {
  let end = 0
  let parsing = false
  return async (frame: unknown) => {
    if (socket.readyState !== WebSocket.OPEN) return
    if (parsing || !(frame instanceof ArrayBuffer))
      return socket.close(flowError, 'Unexpected PTY frame')
    const length = frame.byteLength - headerBytes
    if (length <= 0 || length > windowBytes || new DataView(frame).getBigUint64(0) !== BigInt(end))
      return socket.close(flowError, 'Invalid PTY length or offset')

    parsing = true
    try {
      await write(new Uint8Array(frame, headerBytes))
      if (socket.readyState !== WebSocket.OPEN) return
      end += length
      parsing = false
      socket.send(JSON.stringify({ type: Control.parsed, end }))
    } catch {
      socket.close(flowError, 'PTY write or acknowledgement failed')
    }
  }
}
