import { createGhosttyError } from '../../core/error.js'
import type { StampStorage } from './stamp-cache.js'

import { canvasWasmAssets, loadComposeKernelBytes } from './kernel-source.js'

export { canvasWasmAssets } from './kernel-source.js'

export interface ComposeExports {
  readonly memory: WebAssembly.Memory
  compose_alloc(bytes: number): number
  compose_free(offset: number): number
  compose_clear(
    ptr: number,
    width: number,
    height: number,
    x: number,
    y: number,
    w: number,
    h: number,
  ): number
  compose_fill(
    ptr: number,
    width: number,
    height: number,
    x: number,
    y: number,
    w: number,
    h: number,
    rgba: number,
    opacity: number,
  ): number
  compose_stamp(
    ptr: number,
    width: number,
    height: number,
    source: number,
    sw: number,
    sh: number,
    stride: number,
    kind: number,
    x: number,
    y: number,
    cx: number,
    cy: number,
    cw: number,
    ch: number,
    tint: number,
    opacity: number,
  ): number
  compose_move(
    ptr: number,
    width: number,
    height: number,
    sourceY: number,
    targetY: number,
    rows: number,
  ): number
}

const sharedKernels = new Map<string, Promise<ComposeKernel>>()

/**
 * The one kernel all painters on the page draw with, kept while the page lives. Browsers limit a
 * page's WebAssembly memories and count a dropped one until it is collected.
 */
export function sharedComposeKernel(
  source: string | URL = canvasWasmAssets.canvasCompose,
): Promise<ComposeKernel> {
  const key = String(source)
  const shared = sharedKernels.get(key)
  if (shared) return shared
  const kernel = ComposeKernel.create(source).catch((cause: unknown) => {
    sharedKernels.delete(key)
    throw cause
  })
  sharedKernels.set(key, kernel)
  return kernel
}

export class ComposeKernel implements StampStorage {
  readonly memory: WebAssembly.Memory

  constructor(readonly exports: ComposeExports) {
    this.memory = exports.memory
  }

  allocate(bytes: number): number {
    if (!Number.isSafeInteger(bytes) || bytes <= 0 || bytes > 268435440)
      throw createGhosttyError(
        'canvas.allocate',
        'Canvas allocation requires a bounded positive byte count',
      )
    const offset = this.exports.compose_alloc(bytes)
    if (!offset)
      throw createGhosttyError('canvas.allocate', 'Canvas compositor exhausted its memory')
    return offset
  }

  release(offset: number): void {
    this.check(this.exports.compose_free(offset))
  }

  check(result: number): void {
    if (result === 1) return
    throw createGhosttyError(
      'canvas.compose',
      'Canvas compositor rejected an out-of-bounds operation',
    )
  }

  static async create(
    source: string | URL = canvasWasmAssets.canvasCompose,
  ): Promise<ComposeKernel> {
    try {
      const bytes = await loadComposeKernelBytes(source)
      const { instance } = await WebAssembly.instantiate(bytes)
      return new ComposeKernel(instance.exports as unknown as ComposeExports)
    } catch (cause) {
      throw createGhosttyError('canvas.load', 'Canvas pixel composition is unavailable', cause)
    }
  }
}
