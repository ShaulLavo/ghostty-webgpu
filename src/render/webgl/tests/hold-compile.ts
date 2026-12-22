import { vi } from 'vitest'

/** Keeps every program unfinished, whichever way the engine reports completion. */
export function holdCompile() {
  const prototype = WebGL2RenderingContext.prototype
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
  const sync = Object.getOwnPropertyDescriptor(prototype, 'getSyncParameter')!
    .value as WebGL2RenderingContext['getSyncParameter']
  vi.spyOn(prototype, 'getSyncParameter').mockImplementation(function (
    this: WebGL2RenderingContext,
    fence,
    name,
  ) {
    contexts.add(this)
    polls += 1
    return held ? this.UNSIGNALED : sync.call(this, fence, name)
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
