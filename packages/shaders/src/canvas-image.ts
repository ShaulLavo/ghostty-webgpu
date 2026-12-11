import type { TerminalApi } from 'ghostty-webgpu'
import { ShaderAddonError, TerminalBackend } from './types.js'

const observeCanvasImage = Symbol.for('ghostty-webgpu.observeCanvasImage')
const observeStartupBackend = Symbol.for('ghostty-webgpu.resolveStartupBackend')

type RendererBackendName = TerminalApi['diagnostics']['rendererBackend']

function isTerminalBackend(value: unknown): value is RendererBackendName {
  return (
    value === undefined ||
    value === TerminalBackend.canvas2d ||
    value === TerminalBackend.dom ||
    value === TerminalBackend.webgl2 ||
    value === TerminalBackend.webgpu
  )
}

export async function resolveStartupBackend(
  terminal: object,
  fallback: RendererBackendName,
): Promise<RendererBackendName> {
  const binding: unknown = Reflect.get(terminal, observeStartupBackend)
  if (typeof binding !== 'function') return fallback
  const result: unknown = await binding.call(terminal)
  return isTerminalBackend(result) ? result : fallback
}

export function subscribeCanvasImage(terminal: object, listener: () => void): () => void {
  try {
    const binding: unknown = Reflect.get(terminal, observeCanvasImage)
    if (typeof binding !== 'function')
      throw new ShaderAddonError('capture', 'The terminal has no canvas-image subscription.')
    const subscription: unknown = binding.call(terminal, listener)
    if (typeof subscription !== 'object' || subscription === null || !('kind' in subscription))
      throw new ShaderAddonError('capture', 'The canvas-image subscription is invalid.')
    if (subscription.kind === 'unsupported')
      throw new ShaderAddonError('backend', 'The terminal renderer does not publish canvas images.')
    if (
      subscription.kind !== 'subscription' ||
      !('dispose' in subscription) ||
      typeof subscription.dispose !== 'function'
    )
      throw new ShaderAddonError('capture', 'The canvas-image subscription is invalid.')
    const dispose = subscription.dispose
    return () => dispose.call(subscription)
  } catch (cause) {
    if (cause instanceof ShaderAddonError) throw cause
    throw new ShaderAddonError('capture', 'The terminal canvas-image subscription failed.', {
      cause,
    })
  }
}
