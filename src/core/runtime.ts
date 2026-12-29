import type { AbiLayouts, BridgeFunctions, GhosttyWasmExports } from './abi.js'
import { WasmAssetError, WasmFile, WasmOperation } from './asset-error.js'
import { terminalWasmAssets } from './assets.js'
import { CallbackBridge } from './bridge.js'
import { createGhosttyError } from './error.js'
import { readNodeFileUrl } from './file-url.js'
import { parseAbiLayouts, WasmMemory } from './memory.js'
import { GhosttyRenderState } from './render-state.js'
import { GhosttyTerminal, terminalResources, type TerminalResources } from './terminal.js'
import type { DecodedPng, RuntimeOptions, TerminalOptions, WasmSource } from './types.js'

async function readFileUrl(url: URL, file: WasmFile): Promise<ArrayBuffer> {
  try {
    return await readNodeFileUrl(url)
  } catch (cause) {
    throw new WasmAssetError(WasmOperation.read, file, url, cause)
  }
}

async function fetchResponse(url: URL, file: WasmFile): Promise<Response> {
  let response: Response
  try {
    response = await fetch(url)
  } catch (cause) {
    throw new WasmAssetError(WasmOperation.fetch, file, url, cause)
  }
  if (response.ok) return response
  throw new WasmAssetError(WasmOperation.fetch, file, url, undefined, response.status)
}

async function compileRemote(url: URL, file: WasmFile): Promise<WebAssembly.Module> {
  const response = await fetchResponse(url, file)
  if (typeof WebAssembly.compileStreaming !== 'function') {
    return WebAssembly.compile(await response.arrayBuffer())
  }
  const fallback = response.clone()
  try {
    return await WebAssembly.compileStreaming(response)
  } catch {
    return WebAssembly.compile(await fallback.arrayBuffer())
  }
}

function resolveUrl(source: URL | string): URL {
  if (source instanceof URL) return source
  return new URL(source, import.meta.url)
}

async function compileSource(source: WasmSource, file: WasmFile): Promise<WebAssembly.Module> {
  if (source instanceof WebAssembly.Module) return source
  if (source instanceof ArrayBuffer) return WebAssembly.compile(source)
  if (ArrayBuffer.isView(source)) {
    // slice() is a native copy into a plain ArrayBuffer; compile rejects shared buffers.
    const view = new Uint8Array(source.buffer, source.byteOffset, source.byteLength)
    return WebAssembly.compile(view.slice())
  }
  try {
    const url = resolveUrl(source)
    if (url.protocol === 'file:') return await WebAssembly.compile(await readFileUrl(url, file))
    return await compileRemote(url, file)
  } catch (cause) {
    if (cause instanceof WasmAssetError) throw cause
    throw new WasmAssetError(WasmOperation.compile, file, source, cause)
  }
}

function validateExports(exports: WebAssembly.Exports): GhosttyWasmExports {
  const required = [
    'memory',
    '__indirect_function_table',
    'ghostty_cell_get',
    'ghostty_terminal_get',
    'ghostty_unicode_codepoint_width',
    'ghostty_unicode_grapheme_width',
    'ghostty_terminal_new',
    'ghostty_terminal_vt_write',
    'ghostty_render_state_update',
    'ghostty_sys_set',
  ]
  for (const name of required) {
    if (name in exports) continue
    throw createGhosttyError(WasmOperation.instantiate, `libghostty-vt export is missing: ${name}`)
  }
  // V8 gives raw exports instance-specific shapes; a plain record shares the callout shape.
  return Object.freeze({ ...exports }) as GhosttyWasmExports
}

export class GhosttyRuntime {
  readonly bridge: CallbackBridge
  readonly bridgeFunctions: BridgeFunctions
  readonly exports: GhosttyWasmExports
  readonly layouts: AbiLayouts
  readonly memory: WasmMemory
  readonly [terminalResources]: TerminalResources
  private readonly renderStates = new Set<GhosttyRenderState>()
  private readonly terminals = new Set<GhosttyTerminal>()
  private disposed = false

  private constructor(
    memory: WasmMemory,
    bridge: Awaited<ReturnType<typeof CallbackBridge.link>>,
    layouts: AbiLayouts,
  ) {
    this.exports = memory.exports
    this.bridge = bridge.callbacks
    this.bridgeFunctions = bridge.functions
    this.layouts = layouts
    this.memory = memory
    this[terminalResources] = {
      bridge: this.bridge,
      bridgeFunctions: this.bridgeFunctions,
      exports: this.exports,
      layouts,
      memory,
      ensureActive: () => this.ensureActive(),
      track: (terminal) => {
        this.terminals.add(terminal)
      },
      untrack: (terminal) => {
        this.terminals.delete(terminal)
      },
    }
  }

  static async create(options: RuntimeOptions = {}): Promise<GhosttyRuntime> {
    const wasm = options.wasm ?? terminalWasmAssets.native
    const bridgeSource = options.bridge ?? terminalWasmAssets.bridge
    const [wasmModule, bridgeModule] = await Promise.all([
      compileSource(wasm, WasmFile.native),
      compileSource(bridgeSource, WasmFile.bridge),
    ])
    let wasmExports: GhosttyWasmExports | undefined
    try {
      const wasmInstance = await WebAssembly.instantiate(wasmModule, {
        env: {
          log: (pointer: number, length: number) => {
            if (!wasmExports || !options.log) return
            const bytes = new Uint8Array(wasmExports.memory.buffer, pointer, length)
            options.log(new TextDecoder().decode(bytes))
          },
        },
      })
      wasmExports = validateExports(wasmInstance.exports)
    } catch (cause) {
      if (ArrayBuffer.isView(wasm) || wasm instanceof ArrayBuffer) throw cause
      throw new WasmAssetError(WasmOperation.instantiate, WasmFile.native, wasm, cause)
    }
    const memory = new WasmMemory(wasmExports)
    const layouts = parseAbiLayouts(memory)
    let bridge: Awaited<ReturnType<typeof CallbackBridge.link>>
    try {
      bridge = await CallbackBridge.link(bridgeModule, memory, layouts)
    } catch (cause) {
      if (ArrayBuffer.isView(bridgeSource) || bridgeSource instanceof ArrayBuffer) throw cause
      throw new WasmAssetError(WasmOperation.link, WasmFile.bridge, bridgeSource, cause)
    }
    const runtime = new GhosttyRuntime(memory, bridge, layouts)
    try {
      if (options.decodePng) runtime.configurePngDecoder(options.decodePng)
      return runtime
    } catch (cause) {
      bridge.callbacks.dispose()
      throw cause
    }
  }

  createTerminal(options: TerminalOptions = {}): GhosttyTerminal {
    return new GhosttyTerminal(this, options)
  }

  createRenderState(terminal: GhosttyTerminal): GhosttyRenderState {
    this.ensureActive()
    if (terminal.runtime !== this) {
      throw createGhosttyError('render_state.new', 'The terminal belongs to a different runtime')
    }
    const renderState = new GhosttyRenderState(this, terminal)
    this.renderStates.add(renderState)
    return renderState
  }

  configurePngDecoder(decoder?: (bytes: Uint8Array) => DecodedPng | undefined): void {
    this.ensureActive()
    if (this.bridge.terminalCount > 0) {
      throw createGhosttyError(
        'ghostty_sys_set(DECODE_PNG)',
        'PNG decoding must be configured before the first terminal is created',
      )
    }
    this.bridge.configurePngDecoder(decoder)
  }

  dispose(): void {
    if (this.disposed) return
    for (const renderState of this.renderStates) renderState.dispose()
    for (const terminal of this.terminals) terminal.dispose()
    this.bridge.configurePngDecoder(undefined)
    this.bridge.dispose()
    this.memory.dispose()
    this.disposed = true
  }

  releaseRenderState(renderState: GhosttyRenderState): void {
    this.renderStates.delete(renderState)
  }

  ensureActive(): void {
    if (!this.disposed) return
    throw createGhosttyError('runtime', 'The Ghostty runtime has been disposed')
  }
}
