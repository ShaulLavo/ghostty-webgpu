import type { WasmMemory } from './memory.js'
import type { TerminalWorkingDirectory } from './types.js'

const escape = 0x1b
const bell = 0x07
const backslash = 0x5c
const osc7Prefix = [escape, 0x5d, 0x37, 0x3b]
const decoder = new TextDecoder('utf-8', { ignoreBOM: true })
const fileUri =
  /^file:\/\/(?:[a-z\d._-]+|\[[a-f\d:.]+\])?\/(?:[a-z\d._~!$&'()*+,;=:@/-]|%[a-f\d]{2})*$/i

function readDirectory(bytes: Uint8Array): TerminalWorkingDirectory | undefined {
  // Native PWD truncates at 4096 bytes without exposing a truncation flag.
  if (bytes.length >= 4096) return undefined
  const uri = decoder.decode(bytes)
  if (!fileUri.test(uri) || /%00/i.test(uri)) return undefined
  if (!URL.canParse(uri)) return undefined
  return Object.freeze({ source: 'osc7', uri })
}

function findPrefix(bytes: Uint8Array, start: number, end: number): number {
  const input = bytes.subarray(start, end)
  let index = input.indexOf(escape)
  while (index !== -1) {
    if (
      osc7Prefix.every(
        (byte, offset) => index + offset >= input.length || input[index + offset] === byte,
      )
    )
      return start + index
    index = input.indexOf(escape, index + 1)
  }
  return end
}

/** Isolates a literal OSC 7 header and its terminator so PWD_CHANGED can identify its source. */
export class Osc7Input {
  private prefixLength = 0
  private receivingPwd = false
  private awaitingSt = false
  private reported?: TerminalWorkingDirectory

  constructor(
    private readonly memory: WasmMemory,
    private readonly writeNative: (pointer: number, length: number) => void,
    private readonly nativeGround: () => boolean,
    private readonly report: (directory: TerminalWorkingDirectory | undefined) => void,
  ) {}

  get pendingTerminator(): boolean {
    return this.awaitingSt
  }

  pwdChanged(bytes: Uint8Array): void {
    if (!this.receivingPwd) {
      this.report(undefined)
      return
    }
    this.reported = readDirectory(bytes)
  }

  write(pointer: number, length: number): void {
    const end = pointer + length
    while (pointer < end) {
      pointer = this.advance(pointer, end)
    }
  }

  reset(): void {
    this.prefixLength = 0
    this.awaitingSt = false
    this.reported = undefined
  }

  private advance(pointer: number, end: number): number {
    if (this.awaitingSt) return this.finishSt(pointer)
    if (this.prefixLength === osc7Prefix.length) return this.writePayload(pointer, end)
    if (this.prefixLength > 0) return this.writePrefix(pointer, end)

    const prefix = findPrefix(this.memory.bytes, pointer, end)
    if (prefix > pointer) this.writeNative(pointer, prefix - pointer)
    if (prefix === end) return end
    if (this.nativeGround()) return this.writePrefix(prefix, end)
    this.writeNative(prefix, 1)
    return prefix + 1
  }

  private writePrefix(pointer: number, end: number): number {
    const bytes = this.memory.bytes
    let next = pointer
    while (next < end && this.prefixLength < osc7Prefix.length) {
      if (bytes[next] !== osc7Prefix[this.prefixLength]) {
        this.prefixLength = 0
        break
      }
      this.prefixLength += 1
      next += 1
    }
    if (next > pointer) this.writeNative(pointer, next - pointer)
    return next
  }

  private writePayload(pointer: number, end: number): number {
    const bytes = this.memory.bytes
    let stop = pointer
    while (stop < end && bytes[stop]! >= 0x20) stop += 1
    if (stop > pointer) this.writeNative(pointer, stop - pointer)
    if (stop === end) return end
    this.prefixLength = 0
    const terminator = this.memory.bytes[stop]
    if (terminator === escape || terminator === bell) {
      this.writeTerminator(stop, terminator)
      return stop + 1
    }
    this.report(undefined)
    return stop
  }

  private writeTerminator(pointer: number, terminator: number): void {
    this.receivingPwd = true
    try {
      this.writeNative(pointer, 1)
    } finally {
      this.receivingPwd = false
    }
    if (terminator === escape) {
      this.awaitingSt = true
      return
    }
    this.publishReport()
  }

  private finishSt(pointer: number): number {
    this.awaitingSt = false
    if (this.memory.bytes[pointer] === backslash) {
      this.writeNative(pointer, 1)
      this.publishReport()
      return pointer + 1
    }
    this.reported = undefined
    this.report(undefined)
    return pointer
  }

  private publishReport(): void {
    const directory = this.reported
    this.reported = undefined
    this.report(directory)
  }
}
