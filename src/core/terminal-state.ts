import { GhosttyResult, SnapshotDecoderOption, TerminalOption } from './abi.js'
import { assertGhosttyResult, createGhosttyError } from './error.js'
import type { WasmMemory } from './memory.js'
import type { GhosttyWasmExports } from './abi.js'
import type { TerminalCursorStyle, TerminalSize } from './types.js'

// Every terminal tracks its unfinished input in upstream's continuation buffer, the one record
// that `clear()` and `serializeState()` both read. An unfinished UTF-8 scalar holds at most 3
// bytes, so 4 bytes is enough to replay one after a clear.
export const scalarContinuationBytes = 4
// Serializable terminals also keep unfinished escape sequences. Upstream allocates
// min(cap, 4 KiB) up front and never grows past the cap, so this is one fixed buffer. It covers
// titles, OSC 7/8 and every custom OSC the bridge captures (2 KiB).
export const continuationLimitBytes = 4096

// Our state header carries what the JS side answers for and upstream's snapshot does not: the
// configured size that size reports use (DECCOLM changes the grid but not the cells) and the
// default cursor, which has no native getter, and the continuation length, which picks the
// restore's tracker before decoding. Layout: "GWTS", u16 version, u16 columns, u16 rows, u32 cell
// width, u32 cell height, u8 cursor style, u8 blink, u16 continuation bytes; upstream's snapshot
// follows.
const stateMagic = 'GWTS'
const stateVersion = 1
export const stateHeaderBytes = 22
const cursorStyles: readonly TerminalCursorStyle[] = ['bar', 'block', 'underline', 'outline']

interface NativeState {
  readonly exports: GhosttyWasmExports
  readonly memory: WasmMemory
}

interface CursorDefaults {
  readonly blink: boolean
  readonly style: TerminalCursorStyle
}

export interface StateHeader {
  readonly continuationBytes: number
  readonly cursor: CursorDefaults
  readonly size: TerminalSize
}

export interface DecodedState {
  readonly handle: number
  readonly header: StateHeader
  /** The decoder kept the snapshot's continuation in a tracker with the requested cap. */
  readonly retained: boolean
}

/** Keeps up to `maxBytes` of unfinished input in the native continuation buffer. */
export function trackContinuation(native: NativeState, terminal: number, maxBytes: number): void {
  // Not the shared scratch: creating a terminal must leave its cold allocation to the first write.
  const pointer = native.memory.allocate(4)
  try {
    native.memory.view.setUint32(pointer, maxBytes, true)
    assertGhosttyResult(
      'ghostty_terminal_set(CONTINUATION_MAX_BYTES)',
      native.exports.ghostty_terminal_set(terminal, TerminalOption.ContinuationMaxBytes, pointer),
    )
  } finally {
    native.memory.free(pointer, 4)
  }
}

/**
 * The unfinished input the parser holds, empty at ground. Undefined when it isn't available:
 * longer than `capacity`, past the tracking cap, or begun before tracking.
 */
export function readContinuation(
  native: NativeState,
  terminal: number,
  capacity: number,
): Uint8Array | undefined {
  const { exports, memory } = native
  const out = memory.allocate(capacity + 4)
  try {
    const result = exports.ghostty_terminal_continuation_buf(
      terminal,
      out,
      capacity,
      out + capacity,
    )
    if (result !== GhosttyResult.Success) return undefined
    const length = memory.view.getUint32(out + capacity, true)
    return memory.bytes.slice(out, out + length)
  } finally {
    memory.free(out, capacity + 4)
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

export function encodeTerminalState(
  native: NativeState,
  terminal: number,
  header: StateHeader,
): Uint8Array {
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
      const state = new Uint8Array(stateHeaderBytes + length)
      state.set(memory.bytes.subarray(pointer, pointer + length), stateHeaderBytes)
      writeHeader(state, header)
      return state
    } finally {
      exports.ghostty_free(0, pointer, length)
    }
  } finally {
    memory.free(out, 8)
  }
}

/**
 * Returns the header and a new native terminal handle owned by the caller. The decoder replays the
 * continuation itself, so when it fits `trackingBytes` it lands in a tracker with that cap, set up
 * before the replay; a longer one restores untracked until the parser reaches ground.
 */
export function decodeTerminalState(
  native: NativeState,
  state: Uint8Array,
  trackingBytes: number,
): DecodedState {
  const header = readHeader(state)
  const retained = header.continuationBytes <= trackingBytes
  const input = native.memory.allocateBytes(state.subarray(stateHeaderBytes))
  try {
    const limit = retained ? trackingBytes : continuationLimitBytes
    const handle = decodeStaged(native, input.pointer, input.length, limit, retained)
    return { handle, header, retained }
  } finally {
    native.memory.freeBytes(input)
  }
}

function writeHeader(state: Uint8Array, header: StateHeader): void {
  const view = new DataView(state.buffer, state.byteOffset, state.byteLength)
  for (let index = 0; index < stateMagic.length; index += 1)
    view.setUint8(index, stateMagic.charCodeAt(index))
  view.setUint16(4, stateVersion, true)
  view.setUint16(6, header.size.columns, true)
  view.setUint16(8, header.size.rows, true)
  view.setUint32(10, header.size.cellWidth, true)
  view.setUint32(14, header.size.cellHeight, true)
  view.setUint8(18, cursorStyles.indexOf(header.cursor.style))
  view.setUint8(19, Number(header.cursor.blink))
  view.setUint16(20, header.continuationBytes, true)
}

function readHeader(state: Uint8Array): StateHeader {
  const magic = String.fromCharCode(...state.subarray(0, stateMagic.length))
  const view = new DataView(state.buffer, state.byteOffset, state.byteLength)
  const version = state.length >= stateHeaderBytes ? view.getUint16(4, true) : 0
  if (magic !== stateMagic || version !== stateVersion) {
    throw createGhosttyError(
      'terminal.restore',
      `Not a terminal state from this build (state format ${stateVersion} expected)`,
    )
  }
  const size = {
    cellHeight: view.getUint32(14, true),
    cellWidth: view.getUint32(10, true),
    columns: view.getUint16(6, true),
    rows: view.getUint16(8, true),
  }
  const style = cursorStyles[view.getUint8(18)]
  const blink = view.getUint8(19)
  const continuationBytes = view.getUint16(20, true)
  const sizeValid = Object.values(size).every((value) => value > 0)
  const valid = sizeValid && style && blink <= 1 && continuationBytes <= continuationLimitBytes
  // Checked before native decoding, so a corrupt header never leaves JS and native disagreeing.
  if (!valid) throw createGhosttyError('terminal.restore', 'The terminal state header is corrupt')
  return { continuationBytes, cursor: { blink: blink === 1, style }, size }
}

function decodeStaged(
  native: NativeState,
  pointer: number,
  length: number,
  continuationLimit: number,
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
    setDecoderOption(native, decoder, SnapshotDecoderOption.MaxContinuationBytes, (value) =>
      memory.view.setUint32(value, continuationLimit, true),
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
