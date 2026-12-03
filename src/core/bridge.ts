import {
  type AbiLayout,
  type AbiLayouts,
  type BridgeFunctions,
  ClipboardWriteResult,
  SystemOption,
  TerminalOption,
} from './abi.js'
import { assertGhosttyResult, createGhosttyError } from './error.js'
import { type WasmAllocation, type WasmMemory, fieldOffset, requireLayout } from './memory.js'
import type {
  CustomOscObservation,
  ClipboardRepresentation,
  ClipboardWrite,
  DecodedPng,
  DeviceAttributes,
  TerminalEffects,
  TerminalSize,
} from './types.js'
import type { LigatureFinder } from '../render/shared/ligatures/finder.js'

const callbackNames = [
  'bridge_write_pty',
  'bridge_bell',
  'bridge_render_hold',
  'bridge_color_scheme',
  'bridge_clipboard_write',
  'bridge_device_attributes',
  'bridge_size',
  'bridge_xtversion',
  'bridge_title_changed',
  'bridge_pwd_changed',
  'bridge_decode_png',
  'bridge_unknown_sequence',
] as const

const nativeFunctions = {
  bridge_acknowledge: true,
  bridge_build_bidi_frame: true,
  bridge_build_frame: true,
  bridge_capture_retained_frame: true,
  bridge_clear_glyphs: true,
  bridge_create_glyph_index: true,
  bridge_create_retained_frame: true,
  bridge_destroy_frame_cache: true,
  bridge_destroy_glyph_index: true,
  bridge_destroy_retained_frame: true,
  bridge_invalidate_glyph_page: true,
  bridge_patch_frame: true,
  bridge_pwd_suffix_is_empty: true,
  bridge_read_retained_revisions: true,
  bridge_read_retained_rows: true,
  bridge_read_retained_text: true,
  bridge_read_rows: true,
  bridge_read_text_rows: true,
  bridge_register_glyph: true,
  bridge_retry_deferred_glyphs: true,
} satisfies Record<keyof BridgeFunctions, true>

const stackBytes = 65536
const decoder = new TextDecoder()

const defaultDeviceAttributes: DeviceAttributes = {
  primary: {
    conformanceLevel: 62,
    features: [1, 6, 22],
  },
  secondary: {
    deviceType: 1,
    firmwareVersion: 1,
    romCartridge: 0,
  },
  tertiary: {
    unitId: 0,
  },
}

type BridgeIndexes = Record<(typeof callbackNames)[number], number>

interface CustomOscRegistration {
  readonly canCapture?: () => boolean
  readonly generation: number
  readonly observe: (observation: CustomOscObservation) => void
}

interface TerminalTarget {
  readonly renderHold: (held: boolean) => void
  readonly pwdChanged: (bytes: Uint8Array) => void
  readonly customOsc: Map<number, CustomOscRegistration>
  effects: TerminalEffects
  size: TerminalSize
  version: WasmAllocation
}

function bridgeFunction(exports: WebAssembly.Exports, name: string): Function {
  const callable = exports[name]
  if (typeof callable === 'function') return callable
  throw createGhosttyError('bridge.instantiate', `Bridge export is not callable: ${name}`)
}

function readNativeFunctions(exports: WebAssembly.Exports): BridgeFunctions {
  const functions: WebAssembly.Exports = {}
  for (const name of Object.keys(nativeFunctions)) {
    functions[name] = bridgeFunction(exports, name)
  }
  return functions as WebAssembly.Exports & BridgeFunctions
}

function installCallbacks(table: WebAssembly.Table, exports: WebAssembly.Exports): BridgeIndexes {
  const callbacks = callbackNames.map((name) => [name, bridgeFunction(exports, name)] as const)
  const first = table.grow(callbackNames.length)
  const entries = callbacks.map(([name, callback], offset) => {
    const index = first + offset
    table.set(index, callback)
    return [name, index] as const
  })
  return Object.fromEntries(entries) as BridgeIndexes
}

export class CallbackBridge {
  readonly imports: WebAssembly.Imports
  private readonly clipboardContentLayout: AbiLayout
  private readonly clipboardWriteReplyLayout: AbiLayout
  private readonly clipboardWriteLayout: AbiLayout
  private readonly layouts: AbiLayouts
  private readonly memory: WasmMemory
  private readonly stringLayout: AbiLayout
  private readonly sysImageLayout: AbiLayout
  private readonly targets = new Map<number, TerminalTarget>()
  private dispatchDepth = 0
  private readonly ligatureFinders = new Map<number, LigatureFinder>()
  private nextLigatureFinder = 1
  private indexes?: BridgeIndexes
  private stackPointer = 0
  private pngDecoder?: (bytes: Uint8Array) => DecodedPng | undefined

  private constructor(memory: WasmMemory, layouts: AbiLayouts) {
    this.layouts = layouts
    this.memory = memory
    this.clipboardContentLayout = requireLayout(layouts, 'GhosttyClipboardContent')
    this.clipboardWriteReplyLayout = requireLayout(layouts, 'GhosttyClipboardWriteReply')
    this.clipboardWriteLayout = requireLayout(layouts, 'GhosttyClipboardWrite')
    this.stringLayout = requireLayout(layouts, 'GhosttyString')
    this.sysImageLayout = requireLayout(layouts, 'GhosttySysImage')
    const terminalCallbacks: Record<string, (...args: number[]) => unknown> = {
      bell: (...args: number[]) => this.bell(...args),
      render_hold: (terminal: number, _userdata: number, held: number) =>
        this.targets.get(terminal)?.renderHold(held !== 0),
      clipboard_write: (...args: number[]) => this.clipboardWrite(...args),
      color_scheme: (...args: number[]) => this.colorScheme(...args),
      custom_osc: (
        terminal: number,
        _userdata: number,
        number: number,
        pointer: number,
        length: number,
        terminator: number,
        truncated: number,
      ) => this.customOsc(terminal, number, pointer, length, terminator, truncated),
      device_attributes: (...args: number[]) => this.deviceAttributes(...args),
      pwd_changed: (terminal: number, pointer: number, length: number) =>
        this.targets
          .get(terminal)
          ?.pwdChanged(this.memory.bytes.subarray(pointer, pointer + length)),
      size: (...args: number[]) => this.size(...args),
      title_changed: (...args: number[]) => this.titleChanged(...args),
      write_pty: (...args: number[]) => this.writePty(...args),
      xtversion: (...args: number[]) => this.xtversion(...args),
    }
    this.imports = {
      env: {
        ...memory.exports,
        ...Object.fromEntries(
          Object.entries(terminalCallbacks).map(([name, callback]) => [
            name,
            (...args: number[]) => this.dispatch(callback, args),
          ]),
        ),
        decode_png: (...args: number[]) => this.decodePng(...args),
        ligature_ranges: (finder: number, codepoints: number, length: number, out: number) =>
          this.ligatureRanges(finder, codepoints, length, out),
      },
    }
  }

  /** True while native code is calling back into a terminal effect. */
  get dispatching(): boolean {
    return this.dispatchDepth > 0
  }

  private dispatch(callback: (...args: number[]) => unknown, args: readonly number[]): unknown {
    this.dispatchDepth += 1
    try {
      return callback(...args)
    } finally {
      this.dispatchDepth -= 1
    }
  }

  static async link(module: WebAssembly.Module, memory: WasmMemory, layouts: AbiLayouts) {
    const callbacks = new CallbackBridge(memory, layouts)
    const { exports } = await WebAssembly.instantiate(module, callbacks.imports)
    const functions = readNativeFunctions(exports)
    callbacks.install(exports)
    return { callbacks, functions }
  }

  registerLigatureFinder(finder: LigatureFinder): number {
    const handle = this.nextLigatureFinder
    this.nextLigatureFinder += 1
    this.ligatureFinders.set(handle, finder)
    return handle
  }

  unregisterLigatureFinder(handle: number): void {
    this.ligatureFinders.delete(handle)
  }

  // Runs inside bridge_build_frame, so it must not allocate wasm memory.
  private ligatureRanges(handle: number, codepoints: number, length: number, out: number): number {
    const finder = this.ligatureFinders.get(handle)
    if (!finder) return 0
    const view = this.memory.view
    const points = Array.from({ length }, (_, index) =>
      view.getUint32(codepoints + index * 4, true),
    )
    const ranges = finder.find(points)
    const count = Math.min(ranges.length, Math.floor(length / 2))
    for (let index = 0; index < count; index += 1) {
      view.setUint32(out + index * 8, ranges[index]![0], true)
      view.setUint32(out + index * 8 + 4, ranges[index]![1], true)
    }
    return count
  }

  get terminalCount(): number {
    return this.targets.size
  }

  private install(exports: WebAssembly.Exports): void {
    const stack = exports.__stack_pointer
    if (!(stack instanceof WebAssembly.Global)) {
      throw createGhosttyError('bridge.instantiate', 'Bridge export is missing: __stack_pointer')
    }
    const pointer = this.memory.allocate(stackBytes)
    try {
      stack.value = Math.floor((pointer + stackBytes) / 16) * 16
      this.indexes = installCallbacks(this.memory.exports.__indirect_function_table, exports)
    } catch (cause) {
      this.memory.free(pointer, stackBytes)
      throw cause
    }
    this.stackPointer = pointer
  }

  dispose(): void {
    if (this.stackPointer === 0) return
    this.memory.free(this.stackPointer, stackBytes)
    this.stackPointer = 0
  }

  configurePngDecoder(decoder?: (bytes: Uint8Array) => DecodedPng | undefined): void {
    const indexes = this.requireIndexes()
    this.pngDecoder = decoder
    const callback = decoder ? indexes.bridge_decode_png : 0
    assertGhosttyResult(
      'ghostty_sys_set(DECODE_PNG)',
      this.memory.exports.ghostty_sys_set(SystemOption.DecodePng, callback),
    )
  }

  registerTerminal(
    terminal: number,
    effects: TerminalEffects,
    size: TerminalSize,
    renderHold: (held: boolean) => void,
    pwdChanged: (bytes: Uint8Array) => void,
  ): void {
    const version = this.memory.allocateBytes(effects.xtversion ?? 'ghostty-webgpu')
    this.targets.set(terminal, {
      customOsc: new Map(),
      effects,
      size,
      version,
      renderHold,
      pwdChanged,
    })
    this.installTerminalCallbacks(terminal)
  }

  subscribeCustomOsc(
    terminal: number,
    number: number,
    generation: number,
    observe: (observation: CustomOscObservation) => void,
    canCapture?: () => boolean,
  ): () => void {
    if (
      !Number.isSafeInteger(number) ||
      number < 0 ||
      !Number.isSafeInteger(generation) ||
      generation < 1
    ) {
      throw createGhosttyError(
        'custom_osc.subscribe',
        'OSC number and subscription generation must be safe integers',
      )
    }
    const target = this.targets.get(terminal)
    if (!target) throw createGhosttyError('custom_osc.subscribe', 'The terminal has been disposed')
    if (target.customOsc.size === 0) this.configureCustomOsc(terminal, true)
    const registration = { canCapture, generation, observe }
    target.customOsc.set(number, registration)
    return () => {
      if (this.targets.get(terminal) !== target || target.customOsc.get(number) !== registration)
        return
      target.customOsc.delete(number)
      if (target.customOsc.size === 0) this.configureCustomOsc(terminal, false)
    }
  }

  customOscNumbers(terminal: number): readonly number[] {
    return Array.from(this.targets.get(terminal)?.customOsc.keys() ?? [])
  }

  private configureCustomOsc(terminal: number, enabled: boolean): void {
    const limit = this.memory.allocate(4)
    try {
      // The native fixed OSC buffer is 2048 bytes, including the numeric header.
      this.memory.view.setUint32(limit, enabled ? 2048 : 0, true)
      assertGhosttyResult(
        'ghostty_terminal_set(UNKNOWN_MAX_BYTES)',
        this.memory.exports.ghostty_terminal_set(terminal, TerminalOption.UnknownMaxBytes, limit),
      )
      assertGhosttyResult(
        'ghostty_terminal_set(UNKNOWN_SEQUENCE)',
        this.memory.exports.ghostty_terminal_set(
          terminal,
          TerminalOption.UnknownSequence,
          enabled ? this.requireIndexes().bridge_unknown_sequence : 0,
        ),
      )
    } finally {
      this.memory.free(limit, 4)
    }
  }

  private customOsc(
    terminal: number,
    number: number,
    pointer: number,
    length: number,
    terminator: number,
    truncated: number,
  ): void {
    const registration = this.targets.get(terminal)?.customOsc.get(number)
    if (!registration) return
    const observation = this.captureCustomOsc(
      number,
      registration.generation,
      pointer,
      length,
      terminator,
      truncated,
    )
    // The predicate can reenter native parsing and overwrite the borrowed payload.
    if (registration.canCapture?.() === false) return
    registration.observe(observation)
  }

  private captureCustomOsc(
    number: number,
    generation: number,
    pointer: number,
    length: number,
    terminator: number,
    truncated: number,
  ): CustomOscObservation {
    // The native buffer and sequence are borrowed only until this callback returns.
    return {
      number,
      generation,
      payload: this.memory.bytes.slice(pointer, pointer + length),
      terminator: terminator === 1 ? 'bel' : 'st',
      truncated: truncated !== 0,
    }
  }

  updateTerminalSize(terminal: number, size: TerminalSize): void {
    const target = this.targets.get(terminal)
    if (!target) return
    target.size = size
  }

  unregisterTerminal(terminal: number): void {
    const target = this.targets.get(terminal)
    if (!target) return
    this.targets.delete(terminal)
    target.customOsc.clear()
    this.memory.freeBytes(target.version)
  }

  private requireIndexes(): BridgeIndexes {
    if (this.indexes) return this.indexes
    throw createGhosttyError('bridge.install', 'The callback bridge has not been installed')
  }

  private installTerminalCallbacks(terminal: number): void {
    const indexes = this.requireIndexes()
    const callbacks: readonly [number, number][] = [
      [TerminalOption.WritePty, indexes.bridge_write_pty],
      [TerminalOption.Bell, indexes.bridge_bell],
      [TerminalOption.RenderHold, indexes.bridge_render_hold],
      [TerminalOption.Xtversion, indexes.bridge_xtversion],
      [TerminalOption.TitleChanged, indexes.bridge_title_changed],
      [TerminalOption.PwdChanged, indexes.bridge_pwd_changed],
      [TerminalOption.Size, indexes.bridge_size],
      [TerminalOption.ColorScheme, indexes.bridge_color_scheme],
      [TerminalOption.DeviceAttributes, indexes.bridge_device_attributes],
      [TerminalOption.ClipboardWrite, indexes.bridge_clipboard_write],
    ]
    for (const [option, callback] of callbacks) {
      assertGhosttyResult(
        `ghostty_terminal_set(${option})`,
        this.memory.exports.ghostty_terminal_set(terminal, option, callback),
      )
    }
  }

  private writePty(terminal = 0, _userdata = 0, pointer = 0, length = 0): void {
    const target = this.targets.get(terminal)
    if (!target?.effects.writePty) return
    const bytes = Uint8Array.from(this.memory.bytes.subarray(pointer, pointer + length))
    target.effects.writePty(bytes)
  }

  private bell(terminal = 0): void {
    this.targets.get(terminal)?.effects.bell?.()
  }

  private colorScheme(terminal = 0, _userdata = 0, out = 0): number {
    const colorScheme = this.targets.get(terminal)?.effects.colorScheme
    if (colorScheme === undefined || out === 0) return 0
    this.memory.view.setInt32(out, colorScheme, true)
    return 1
  }

  private clipboardWrite(terminal = 0, _userdata = 0, pointer = 0): void {
    const effect = this.targets.get(terminal)?.effects.clipboardWrite
    const write = this.readClipboardWrite(pointer)
    if (!write) {
      this.replyClipboardWrite(pointer, ClipboardWriteResult.InvalidData)
      return
    }
    const result = effect?.(write) ?? ClipboardWriteResult.Denied
    this.replyClipboardWrite(pointer, result)
  }

  private deviceAttributes(terminal = 0, _userdata = 0, out = 0): number {
    const target = this.targets.get(terminal)
    if (!target) return 0
    this.writeDeviceAttributes(out, target.effects.deviceAttributes ?? defaultDeviceAttributes)
    return 1
  }

  private size(terminal = 0, _userdata = 0, out = 0): number {
    const target = this.targets.get(terminal)
    if (!target) return 0
    this.writeSize(out, target.size)
    return 1
  }

  private xtversion(out = 0, terminal = 0): void {
    const target = this.targets.get(terminal)
    if (!target) return
    this.memory.view.setUint32(
      out + fieldOffset(this.stringLayout, 'ptr'),
      target.version.pointer,
      true,
    )
    this.memory.view.setUint32(
      out + fieldOffset(this.stringLayout, 'len'),
      target.version.length,
      true,
    )
  }

  private titleChanged(terminal = 0): void {
    this.targets.get(terminal)?.effects.titleChanged?.()
  }

  private decodePng(_userdata = 0, allocator = 0, data = 0, length = 0, out = 0): number {
    if (!this.pngDecoder) return 0
    const input = Uint8Array.from(this.memory.bytes.subarray(data, data + length))
    const decoded = this.pngDecoder(input)
    if (!decoded) return 0
    if (!this.isValidImage(decoded)) return 0
    return this.writeDecodedImage(allocator, out, decoded)
  }

  private isValidImage(image: DecodedPng): boolean {
    if (!Number.isInteger(image.width) || image.width <= 0) return false
    if (!Number.isInteger(image.height) || image.height <= 0) return false
    return image.pixels.length === image.width * image.height * 4
  }

  private writeDecodedImage(allocator: number, out: number, image: DecodedPng): number {
    const pixels = this.memory.exports.ghostty_alloc(allocator, image.pixels.length)
    if (pixels === 0) return 0
    this.memory.bytes.set(image.pixels, pixels)
    this.memory.view.setUint32(out + fieldOffset(this.sysImageLayout, 'width'), image.width, true)
    this.memory.view.setUint32(out + fieldOffset(this.sysImageLayout, 'height'), image.height, true)
    this.memory.view.setUint32(out + fieldOffset(this.sysImageLayout, 'data'), pixels, true)
    this.memory.view.setUint32(
      out + fieldOffset(this.sysImageLayout, 'data_len'),
      image.pixels.length,
      true,
    )
    return 1
  }

  private readClipboardWrite(pointer: number): ClipboardWrite | undefined {
    if (!this.isReadable(pointer, this.clipboardWriteLayout.size)) return undefined
    const contentsPointer = this.memory.view.getUint32(
      pointer + fieldOffset(this.clipboardWriteLayout, 'contents'),
      true,
    )
    const contentsLength = this.memory.view.getUint32(
      pointer + fieldOffset(this.clipboardWriteLayout, 'contents_len'),
      true,
    )
    const contents = this.readClipboardContents(contentsPointer, contentsLength)
    if (!contents) return undefined
    return {
      contents,
      location: this.memory.view.getInt32(
        pointer + fieldOffset(this.clipboardWriteLayout, 'location'),
        true,
      ) as ClipboardWrite['location'],
    }
  }

  private replyClipboardWrite(pointer: number, result: ClipboardWriteResult): void {
    if (!this.isReadable(pointer, this.clipboardWriteLayout.size)) return
    const replyIndex = this.memory.view.getUint32(
      pointer + fieldOffset(this.clipboardWriteLayout, 'reply'),
      true,
    )
    const reply = this.memory.exports.__indirect_function_table.get(replyIndex)
    if (typeof reply !== 'function') return
    const response = this.memory.allocate(this.clipboardWriteReplyLayout.size)
    try {
      this.memory.view.setUint32(
        response + fieldOffset(this.clipboardWriteReplyLayout, 'size'),
        this.clipboardWriteReplyLayout.size,
        true,
      )
      this.memory.view.setInt32(
        response + fieldOffset(this.clipboardWriteReplyLayout, 'result'),
        result,
        true,
      )
      reply(pointer, response)
    } finally {
      this.memory.free(response, this.clipboardWriteReplyLayout.size)
    }
  }

  private readClipboardContents(
    pointer: number,
    length: number,
  ): readonly ClipboardRepresentation[] | undefined {
    if (length === 0) return []
    if (!this.isReadable(pointer, length * this.clipboardContentLayout.size)) return undefined
    const contents: ClipboardRepresentation[] = []
    for (let index = 0; index < length; index += 1) {
      const contentPointer = pointer + index * this.clipboardContentLayout.size
      const content = this.readClipboardContent(contentPointer)
      if (!content) return undefined
      contents.push(content)
    }
    return contents
  }

  private readClipboardContent(pointer: number): ClipboardRepresentation | undefined {
    const mimePointer = pointer + fieldOffset(this.clipboardContentLayout, 'mime')
    const dataPointer = pointer + fieldOffset(this.clipboardContentLayout, 'data')
    const mime = this.copyBorrowedString(mimePointer)
    if (!mime) return undefined
    const data = this.copyBorrowedString(dataPointer)
    if (!data) return undefined
    return { data, mime: decoder.decode(mime) }
  }

  private copyBorrowedString(pointer: number): Uint8Array | undefined {
    if (!this.isReadable(pointer, this.stringLayout.size)) return undefined
    const data = this.memory.view.getUint32(pointer + fieldOffset(this.stringLayout, 'ptr'), true)
    const length = this.memory.view.getUint32(pointer + fieldOffset(this.stringLayout, 'len'), true)
    if (length === 0) return new Uint8Array()
    if (!this.isReadable(data, length)) return undefined
    return Uint8Array.from(this.memory.bytes.subarray(data, data + length))
  }

  private isReadable(pointer: number, length: number): boolean {
    if (!Number.isSafeInteger(length) || length < 0) return false
    if (!Number.isSafeInteger(pointer) || pointer <= 0) return false
    return pointer + length <= this.memory.bytes.length
  }

  private writeSize(pointer: number, size: TerminalSize): void {
    const layout = requireLayout(this.layouts, 'GhosttySizeReportSize')
    this.memory.view.setUint16(pointer + fieldOffset(layout, 'rows'), size.rows, true)
    this.memory.view.setUint16(pointer + fieldOffset(layout, 'columns'), size.columns, true)
    this.memory.view.setUint32(pointer + fieldOffset(layout, 'cell_width'), size.cellWidth, true)
    this.memory.view.setUint32(pointer + fieldOffset(layout, 'cell_height'), size.cellHeight, true)
  }

  private writeDeviceAttributes(pointer: number, attributes: DeviceAttributes): void {
    const root = requireLayout(this.layouts, 'GhosttyDeviceAttributes')
    const primaryLayout = requireLayout(this.layouts, 'GhosttyDeviceAttributesPrimary')
    const secondaryLayout = requireLayout(this.layouts, 'GhosttyDeviceAttributesSecondary')
    const tertiaryLayout = requireLayout(this.layouts, 'GhosttyDeviceAttributesTertiary')
    const primary = pointer + fieldOffset(root, 'primary')
    const secondary = pointer + fieldOffset(root, 'secondary')
    const tertiary = pointer + fieldOffset(root, 'tertiary')
    const features = attributes.primary.features.slice(0, 64)

    this.memory.view.setUint16(
      primary + fieldOffset(primaryLayout, 'conformance_level'),
      attributes.primary.conformanceLevel,
      true,
    )
    const featurePointer = primary + fieldOffset(primaryLayout, 'features')
    for (const [index, feature] of features.entries()) {
      this.memory.view.setUint16(featurePointer + index * 2, feature, true)
    }
    this.memory.view.setUint32(
      primary + fieldOffset(primaryLayout, 'num_features'),
      features.length,
      true,
    )
    this.memory.view.setUint16(
      secondary + fieldOffset(secondaryLayout, 'device_type'),
      attributes.secondary.deviceType,
      true,
    )
    this.memory.view.setUint16(
      secondary + fieldOffset(secondaryLayout, 'firmware_version'),
      attributes.secondary.firmwareVersion,
      true,
    )
    this.memory.view.setUint16(
      secondary + fieldOffset(secondaryLayout, 'rom_cartridge'),
      attributes.secondary.romCartridge,
      true,
    )
    this.memory.view.setUint32(
      tertiary + fieldOffset(tertiaryLayout, 'unit_id'),
      attributes.tertiary.unitId,
      true,
    )
  }
}
