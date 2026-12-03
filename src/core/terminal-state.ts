import { SnapshotDecoderOption, TerminalOption } from './abi.js'
import { assertGhosttyResult, createGhosttyError } from './error.js'
import type { WasmMemory } from './memory.js'
import type { GhosttyWasmExports } from './abi.js'
import type { TerminalCursorStyle } from './types.js'

// Upstream's tracker starts with a 4 KiB buffer and never grows past its cap, so this keeps one
// fixed allocation per serializable terminal. It covers titles, OSC 7/8 and every custom OSC the
// bridge captures (2 KiB); a longer unfinished sequence defers serializeState until ground.
export const continuationLimitBytes = 4096

// Snapshot format 1: an envelope (8-byte magic, u16 version) and records, each a 10-byte header
// (u16 tag, u32 payload length, u32 CRC) and payload. The terminal record comes first; its cursor
// defaults sit at payload offsets 30 and 31. The continuation record holds the raw pending bytes.
const envelopeBytes = 10
const recordHeaderBytes = 10
const terminalRecordTagOffset = envelopeBytes
const terminalRecordTag = 1
const readyRecordTag = 5
const continuationRecordTag = 7
const cursorDefaultStyleOffset = 20 + 30
const cursorDefaultBlinkOffset = 20 + 31
const cursorStyles: readonly TerminalCursorStyle[] = ['bar', 'block', 'underline', 'outline']

interface NativeState {
  readonly exports: GhosttyWasmExports
  readonly memory: WasmMemory
}

export interface CursorDefaults {
  readonly blink: boolean
  readonly style: TerminalCursorStyle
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

/** The subscribed OSC number an unfinished OSC is, or could still become. */
export function pendingCustomOsc(
  continuation: Uint8Array,
  subscribed: readonly number[],
): number | undefined {
  if (continuation[0] !== 0x1b || continuation[1] !== 0x5d) return undefined
  let digits = ''
  let index = 2
  for (; index < continuation.length; index += 1) {
    const byte = continuation[index]!
    if (byte < 0x30 || byte > 0x39) break
    digits += String.fromCharCode(byte)
  }
  if (index < continuation.length) return subscribed.find((number) => String(number) === digits)
  return subscribed.find((number) => String(number).startsWith(digits))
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
    try {
      return Uint8Array.from(memory.bytes.subarray(pointer, pointer + length))
    } finally {
      exports.ghostty_free(0, pointer, length)
    }
  } finally {
    memory.free(out, 8)
  }
}

/** Returns a new native terminal handle owned by the caller. */
export function decodeTerminalState(
  native: NativeState,
  state: Uint8Array,
  retainContinuation: boolean,
): number {
  const input = native.memory.allocateBytes(state)
  try {
    return decodeStaged(native, input.pointer, input.length, retainContinuation)
  } finally {
    native.memory.freeBytes(input)
  }
}

function decodeStaged(
  native: NativeState,
  pointer: number,
  length: number,
  retainContinuation: boolean,
): number {
  const { exports, memory } = native
  const out = memory.allocateOpaque()
  let decoder = 0
  try {
    assertGhosttyResult(
      'ghostty_snapshot_decoder_new_buf',
      exports.ghostty_snapshot_decoder_new_buf(0, out, pointer, length),
    )
    decoder = memory.takeOpaque(out, 'ghostty_snapshot_decoder_new_buf')
    // The same cap as producers: a longer continuation could never have been encoded here.
    setDecoderOption(native, decoder, SnapshotDecoderOption.MaxContinuationBytes, (value) =>
      memory.view.setUint32(value, continuationLimitBytes, true),
    )
    if (retainContinuation)
      setDecoderOption(native, decoder, SnapshotDecoderOption.RetainContinuation, (value) =>
        memory.view.setUint8(value, 1),
      )
    assertGhosttyResult(
      'ghostty_snapshot_decoder_decode',
      exports.ghostty_snapshot_decoder_decode(decoder, out),
    )
    return memory.takeOpaque(out, 'ghostty_snapshot_decoder_decode')
  } finally {
    if (decoder !== 0) exports.ghostty_snapshot_decoder_free(decoder)
    memory.freeOpaque(out)
  }
}

function setDecoderOption(
  native: NativeState,
  decoder: number,
  option: SnapshotDecoderOption,
  write: (pointer: number) => void,
): void {
  const pointer = native.memory.allocate(4)
  try {
    write(pointer)
    assertGhosttyResult(
      'ghostty_snapshot_decoder_set',
      native.exports.ghostty_snapshot_decoder_set(decoder, option, pointer),
    )
  } finally {
    native.memory.free(pointer, 4)
  }
}

/** The unfinished input a snapshot carries, read from its continuation record. */
export function snapshotContinuation(state: Uint8Array): Uint8Array {
  const view = new DataView(state.buffer, state.byteOffset, state.byteLength)
  let offset = envelopeBytes
  while (offset + recordHeaderBytes <= state.length) {
    const tag = view.getUint16(offset, true)
    const start = offset + recordHeaderBytes
    const end = start + view.getUint32(offset + 2, true)
    if (tag === continuationRecordTag) return state.subarray(start, end)
    if (tag === readyRecordTag) break
    offset = end
  }
  return new Uint8Array()
}

/** Reads the cursor defaults the C API has no getter for. Call only after a successful decode. */
export function readCursorDefaults(state: Uint8Array): CursorDefaults {
  const view = new DataView(state.buffer, state.byteOffset, state.byteLength)
  const style = cursorStyles[state[cursorDefaultStyleOffset] ?? -1]
  const tag =
    state.length > cursorDefaultBlinkOffset ? view.getUint16(terminalRecordTagOffset, true) : 0
  if (tag !== terminalRecordTag || !style) {
    throw createGhosttyError(
      'terminal.restore',
      'The snapshot terminal record has an unknown layout',
    )
  }
  return { blink: state[cursorDefaultBlinkOffset] === 2, style }
}
