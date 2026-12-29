import { GhosttyError } from './error.js'

export const WasmFile = {
  native: 'ghostty-vt.wasm',
  bridge: 'bridge.wasm',
  canvas: 'canvas-compose.wasm',
  scalar: 'canvas-compose-scalar.wasm',
} as const
export type WasmFile = (typeof WasmFile)[keyof typeof WasmFile]

export const WasmOperation = {
  read: 'wasm.read',
  fetch: 'wasm.fetch',
  compile: 'wasm.compile',
  instantiate: 'wasm.instantiate',
  link: 'bridge.instantiate',
  canvas: 'canvas.load',
} as const
type WasmOperation = (typeof WasmOperation)[keyof typeof WasmOperation]

const descriptions = {
  [WasmOperation.read]: 'Unable to read wasm artifact',
  [WasmOperation.fetch]: 'Unable to fetch wasm artifact',
  [WasmOperation.compile]: 'Unable to compile WebAssembly from',
  [WasmOperation.instantiate]: 'Unable to initialize',
  [WasmOperation.link]: 'Unable to link',
  [WasmOperation.canvas]: 'Canvas pixel composition is unavailable with',
}

// Strip credentials, queries and fragments. Opaque URLs can contain the entire response body.
export function assetName(file: string, source: unknown): string {
  if (typeof source !== 'string' && !(source instanceof URL)) return file
  if (!URL.canParse(source, import.meta.url)) return file
  const url = new URL(source, import.meta.url)
  if (URL.canParse(source) && (url.protocol === 'https:' || url.protocol === 'http:'))
    return `${file} (${url.origin}${url.pathname})`
  if (!['http:', 'https:', 'file:'].includes(url.protocol)) return file
  const name = url.pathname.split('/').at(-1)
  return name && name !== file ? `${file} (${name})` : file
}

export function wasmFailureMessage(operation: WasmOperation, name: string, httpStatus?: number) {
  const status = httpStatus === undefined ? '' : ` (HTTP ${httpStatus})`
  return `${descriptions[operation]} ${name}${status}`
}

export class WasmAssetError extends GhosttyError {
  declare readonly operation: WasmOperation

  constructor(
    operation: WasmOperation,
    readonly file: WasmFile,
    source: unknown,
    cause?: unknown,
    readonly httpStatus?: number,
  ) {
    super(wasmFailureMessage(operation, assetName(file, source), httpStatus), { operation, cause })
  }
}
