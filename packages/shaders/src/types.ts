import {
  SHADER_SCHEMA_VERSION,
  SHADER_UNIFORM_LAYOUT,
  type CompiledGhosttyShader,
} from '@ghostty-webgpu/shader-abi'
import type { Extension } from 'ghostty-webgpu'

type ShaderBindings = Partial<
  Pick<CompiledGhosttyShader, 'schemaVersion' | 'uniformLayout' | 'webgl'>
> & {
  readonly entryPoint?: string
}

/** Accepts full compiler output and artifacts containing only one backend. */
export type CompiledShader = ShaderBindings &
  (
    | { readonly wgsl: string; readonly glsl?: string }
    | { readonly wgsl?: string; readonly glsl: string }
  )

/** Renderer backends a terminal reports through `diagnostics.rendererBackend`. */
export const TerminalBackend = {
  canvas2d: 'canvas2d',
  dom: 'dom',
  webgl2: 'webgl2',
  webgpu: 'webgpu',
} as const

export interface ShaderAddonOptions {
  readonly backend?: 'webgpu' | 'webgl2'
  readonly paused?: boolean
  readonly onError?: (error: ShaderAddonError) => void
}

export interface ShaderAddonApi {
  /** Resolves after installation, including when installed before terminal.open(). */
  readonly ready: Promise<void>
  /** False means a newer replacement or disposal superseded this request. */
  setShader(shader: CompiledShader): Promise<boolean>
  /** Freezes effect time; terminal updates still draw. */
  setPaused(paused: boolean): void
}

export type ShaderAddon = Extension<ShaderAddonApi>

export class ShaderAddonError extends Error {
  constructor(
    readonly code: 'artifact' | 'backend' | 'capture' | 'disposed' | 'gpu' | 'worker',
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options)
    this.name = 'ShaderAddonError'
  }
}

export function validateShader(shader: CompiledShader): void {
  if (!shader || typeof shader !== 'object')
    throw new ShaderAddonError('artifact', 'Pass a compiled WGSL or GLSL shader object.')
  if (shader.schemaVersion !== undefined && shader.schemaVersion !== SHADER_SCHEMA_VERSION)
    throw new ShaderAddonError(
      'artifact',
      `Use shader artifact schema version ${SHADER_SCHEMA_VERSION}.`,
    )
  if (shader.uniformLayout !== undefined && shader.uniformLayout !== SHADER_UNIFORM_LAYOUT)
    throw new ShaderAddonError('artifact', `Use the ${SHADER_UNIFORM_LAYOUT} uniform layout.`)
  if (typeof shader.wgsl === 'string' && shader.wgsl.trim()) return
  if (typeof shader.glsl === 'string' && shader.glsl.trim()) return
  throw new ShaderAddonError('artifact', 'The compiled shader must contain WGSL or GLSL output.')
}
