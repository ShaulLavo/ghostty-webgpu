import { WasmAssetError, WasmFile, WasmOperation } from '../../core/asset-error.js'
import { runtimeWasmAssets } from '../../core/assets.js'

export const canvasWasmAssets = {
  canvasCompose: runtimeWasmAssets.canvasCompose,
  canvasComposeScalar: runtimeWasmAssets.canvasComposeScalar,
}

interface ComposeAsset {
  readonly source: string | URL
  readonly bytes: ArrayBuffer
}

/** Kept after its first use: painters share one kernel, so a second download would go unused. */
let prefetch: { source: string | URL; asset: Promise<ComposeAsset> } | undefined

export function prefetchComposeKernel(source: string | URL = canvasWasmAssets.canvasCompose): void {
  if (prefetch?.source === source) return
  const asset = compositorAsset(source)
  prefetch = { source, asset }
  void asset.catch(() => {
    if (prefetch?.asset === asset) prefetch = undefined
  })
}

export function loadComposeAsset(source: string | URL): Promise<ComposeAsset> {
  if (prefetch?.source !== source) return compositorAsset(source)
  return prefetch.asset.catch(() => compositorAsset(source))
}

export function composeError(source: string | URL, cause?: unknown, status?: number) {
  const file = source === canvasWasmAssets.canvasComposeScalar ? WasmFile.scalar : WasmFile.canvas
  return new WasmAssetError(WasmOperation.canvas, file, source, cause, status)
}

async function compositorAsset(source: string | URL): Promise<ComposeAsset> {
  const asset = await download(source)
  if (WebAssembly.validate(asset.bytes)) return asset
  if (source === canvasWasmAssets.canvasCompose)
    return download(canvasWasmAssets.canvasComposeScalar)
  throw composeError(source, new WebAssembly.CompileError('Invalid Canvas compositor WebAssembly'))
}

async function download(source: string | URL): Promise<ComposeAsset> {
  try {
    const response = await fetch(source)
    if (!response.ok) throw composeError(source, undefined, response.status)
    return { source, bytes: await response.arrayBuffer() }
  } catch (cause) {
    if (cause instanceof WasmAssetError) throw cause
    throw composeError(source, cause)
  }
}
