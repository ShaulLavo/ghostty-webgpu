import { SnapshotDecoderOption, TerminalOption } from './abi.js'
import { assertGhosttyResult } from './error.js'
import type { WasmMemory } from './memory.js'
import type { GhosttyWasmExports } from './abi.js'

// Upstream's snapshot decoder default: the largest APC buffer. Tracking up to the same size means
// every state a terminal can encode is one a decoder accepts.
const continuationLimitBytes = 65 * 1024 * 1024

interface NativeState {
  readonly exports: GhosttyWasmExports
  readonly memory: WasmMemory
}

/** Keeps the bytes of an unfinished sequence so a snapshot can carry the parser mid-sequence. */
export function trackContinuation(native: NativeState, terminal: number): void {
  // Not the shared scratch: creating a terminal must leave its cold allocation to the first write.
  const pointer = native.memory.allocate(4)
  try {
    native.memory.view.setUint32(pointer, continuationLimitBytes, true)
    assertGhosttyResult(
      'ghostty_terminal_set(CONTINUATION_MAX_BYTES)',
      native.exports.ghostty_terminal_set(terminal, TerminalOption.ContinuationMaxBytes, pointer),
    )
  } finally {
    native.memory.free(pointer, 4)
  }
}

export function encodeTerminalState(native: NativeState, terminal: number): Uint8Array {
  const { exports, memory } = native
  const out = memory.allocate(8)
  try {
    assertGhosttyResult(
      'ghostty_snapshot_encode_alloc',
      exports.ghostty_snapshot_encode_alloc(terminal, 0, out, out + 4),
    )
    const pointer = memory.view.getUint32(out, true)
    const length = memory.view.getUint32(out + 4, true)
    const bytes = Uint8Array.from(memory.bytes.subarray(pointer, pointer + length))
    exports.ghostty_free(0, pointer, length)
    return bytes
  } finally {
    memory.free(out, 8)
  }
}

/** Returns a new native terminal handle owned by the caller. */
export function decodeTerminalState(native: NativeState, state: Uint8Array): number {
  const { exports, memory } = native
  const input = memory.allocateBytes(state)
  const out = memory.allocateOpaque()
  let decoder = 0
  try {
    assertGhosttyResult(
      'ghostty_snapshot_decoder_new_buf',
      exports.ghostty_snapshot_decoder_new_buf(0, out, input.pointer, input.length),
    )
    decoder = memory.takeOpaque(out, 'ghostty_snapshot_decoder_new_buf')
    setDecoderFlag(native, decoder, SnapshotDecoderOption.RetainContinuation)
    assertGhosttyResult(
      'ghostty_snapshot_decoder_decode',
      exports.ghostty_snapshot_decoder_decode(decoder, out),
    )
    return memory.takeOpaque(out, 'ghostty_snapshot_decoder_decode')
  } finally {
    if (decoder !== 0) exports.ghostty_snapshot_decoder_free(decoder)
    memory.freeOpaque(out)
    memory.freeBytes(input)
  }
}

function setDecoderFlag(native: NativeState, decoder: number, option: SnapshotDecoderOption): void {
  const pointer = native.memory.borrow(1)
  try {
    native.memory.view.setUint8(pointer, 1)
    assertGhosttyResult(
      'ghostty_snapshot_decoder_set',
      native.exports.ghostty_snapshot_decoder_set(decoder, option, pointer),
    )
  } finally {
    native.memory.release(pointer, 1)
  }
}
