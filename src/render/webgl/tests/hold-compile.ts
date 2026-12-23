import { vi } from 'vitest'

/** Keeps every program unfinished, whichever way the engine reports completion. */
export function holdCompile(view: Window & typeof globalThis = window) {
  const prototype = view.WebGL2RenderingContext.prototype
  const contexts = new Set<WebGL2RenderingContext>()
  const resultReads: number[] = []
  let held = true
  let polls = 0
  const program = Object.getOwnPropertyDescriptor(prototype, 'getProgramParameter')!
    .value as WebGL2RenderingContext['getProgramParameter']
  vi.spyOn(prototype, 'getProgramParameter').mockImplementation(function (
    this: WebGL2RenderingContext,
    target,
    name,
  ) {
    contexts.add(this)
    const extension = this.getExtension('KHR_parallel_shader_compile')
    if (!extension || name !== extension.COMPLETION_STATUS_KHR) {
      if (held) resultReads.push(name)
      return program.call(this, target, name)
    }
    polls += 1
    return held ? false : program.call(this, target, name)
  })
  // Firefox has no completion query, so its startup waits for a fence instead.
  const wait = Object.getOwnPropertyDescriptor(prototype, 'clientWaitSync')!
    .value as WebGL2RenderingContext['clientWaitSync']
  vi.spyOn(prototype, 'clientWaitSync').mockImplementation(function (
    this: WebGL2RenderingContext,
    ...args
  ) {
    contexts.add(this)
    polls += 1
    return held ? this.TIMEOUT_EXPIRED : wait.apply(this, args)
  })
  return {
    contexts,
    /** Reads that would have stopped the page. */
    resultReads,
    polls: () => polls,
    release: () => {
      held = false
    },
  }
}

/** Makes every shader fail to compile in the browser itself. */
export function breakShaders(): void {
  const prototype = WebGL2RenderingContext.prototype
  const source = Object.getOwnPropertyDescriptor(prototype, 'shaderSource')!
    .value as WebGL2RenderingContext['shaderSource']
  vi.spyOn(prototype, 'shaderSource').mockImplementation(function (
    this: WebGL2RenderingContext,
    shader,
  ) {
    source.call(this, shader, '#version 300 es\nbroken')
  })
}

/** Loses the context inside the first read of a link result. */
export function loseContextOnResult(): void {
  const prototype = WebGL2RenderingContext.prototype
  const program = Object.getOwnPropertyDescriptor(prototype, 'getProgramParameter')!
    .value as WebGL2RenderingContext['getProgramParameter']
  vi.spyOn(prototype, 'getProgramParameter').mockImplementation(function (
    this: WebGL2RenderingContext,
    target,
    name,
  ) {
    if (name === this.LINK_STATUS) this.getExtension('WEBGL_lose_context')?.loseContext()
    return program.call(this, target, name)
  })
}
