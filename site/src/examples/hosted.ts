const base = new URL('./ghostty/', document.baseURI)
const wasm = new URL('ghostty-vt.wasm', base)
const bridge = new URL('bridge.wasm', base)

export const mainAssets = {
  runtime: { kind: 'owned', options: { wasm, bridge } },
  compositorAsset: new URL('canvas-compose.wasm', base),
} as const

export const workerAssets = {
  assets: { wasm: wasm.href, bridge: bridge.href },
  workerUrl: new URL('worker/entry.js', base),
}
