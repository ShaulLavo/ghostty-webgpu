import { GhosttyResult } from './abi.js'
import { assertGhosttyResult, createGhosttyError } from './error.js'
import type { WasmMemory } from './memory.js'

type NativeBufferReader = (buffer: number, length: number, outWritten: number) => number

export function readNativeBuffer(
  memory: WasmMemory,
  operation: string,
  read: NativeBufferReader,
): Uint8Array | undefined {
  const outWritten = memory.allocate(4)
  try {
    const result = read(0, 0, outWritten)
    if (result === GhosttyResult.NoValue) return undefined
    if (result === GhosttyResult.Success) return new Uint8Array()
    if (result !== GhosttyResult.OutOfSpace) assertGhosttyResult(operation, result)
    const required = memory.view.getUint32(outWritten, true)
    return readAllocatedBuffer(memory, operation, required, outWritten, read)
  } finally {
    memory.free(outWritten, 4)
  }
}

function readAllocatedBuffer(
  memory: WasmMemory,
  operation: string,
  required: number,
  outWritten: number,
  read: NativeBufferReader,
): Uint8Array {
  if (required === 0) return new Uint8Array()
  const buffer = memory.allocate(required)
  try {
    assertGhosttyResult(operation, read(buffer, required, outWritten))
    const written = memory.view.getUint32(outWritten, true)
    if (written <= required) return Uint8Array.from(memory.bytes.subarray(buffer, buffer + written))
    throw createGhosttyError(operation, `Native call wrote ${written} bytes into ${required}`)
  } finally {
    memory.free(buffer, required)
  }
}
