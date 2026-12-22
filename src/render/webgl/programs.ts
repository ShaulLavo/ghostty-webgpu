import {
  cellFragmentShader,
  cellVertexShader,
  glyphFragmentShader,
  glyphVertexShader,
} from '../shaders/webgl.js'
import { WebGlUnavailableError } from '../shared/webgl-unavailable.js'

const compilePollMs = 4

type Timers = Pick<Window, 'setTimeout' | 'clearTimeout'>

function nextPoll(timers: Timers, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    // A closing window drops its timers, so an abort has to settle the wait itself.
    const cancel = () => {
      timers.clearTimeout(timer)
      reject(signal?.reason)
    }
    const timer = timers.setTimeout(() => {
      signal?.removeEventListener('abort', cancel)
      resolve()
    }, compilePollMs)
    signal?.addEventListener('abort', cancel, { once: true })
  })
}

/**
 * The text pass's programs. All of them are handed to the browser before any result is read, because
 * reading one stops the page until the browser has compiled it.
 */
export class WebGlPrograms {
  readonly cells: WebGLProgram
  readonly glyphs: WebGLProgram
  private readonly parallel: KHR_parallel_shader_compile | null
  private readonly shaders = new Map<WebGLProgram, WebGLShader[]>()

  constructor(
    private readonly context: WebGL2RenderingContext,
    readonly textBlink: boolean,
  ) {
    // Chromium answers a completion query without a round trip only for programs linked after this.
    this.parallel = context.getExtension('KHR_parallel_shader_compile')
    try {
      this.cells = this.submit(cellVertexShader, cellFragmentShader)
      this.glyphs = this.submit(glyphVertexShader, glyphFragmentShader)
    } catch (cause) {
      this.destroy()
      throw cause
    }
  }

  /** Waits without stopping the page. */
  async compiled(timers: Timers, signal?: AbortSignal): Promise<void> {
    const complete = this.completion()
    while (true) {
      signal?.throwIfAborted()
      if (this.context.isContextLost())
        throw new WebGlUnavailableError('allocation', 'WebGL context was lost while compiling')
      if (complete()) return
      await nextPoll(timers, signal)
    }
  }

  /** Reads the results. Without a finished `compiled()`, this stops the page until they exist. */
  assertLinked(): void {
    const gl = this.context
    for (const [program, shaders] of this.shaders) {
      if (gl.getProgramParameter(program, gl.LINK_STATUS)) continue
      const failed = shaders.find((shader) => !gl.getShaderParameter(shader, gl.COMPILE_STATUS))
      if (failed)
        throw new Error(`WebGL shader compilation failed: ${gl.getShaderInfoLog(failed) ?? ''}`)
      throw new Error(`WebGL program linking failed: ${gl.getProgramInfoLog(program) ?? ''}`)
    }
  }

  destroy(): void {
    for (const [program, shaders] of this.shaders) {
      this.context.deleteProgram(program)
      for (const shader of shaders) this.context.deleteShader(shader)
    }
    this.shaders.clear()
  }

  private completion(): () => boolean {
    const gl = this.context
    const { parallel } = this
    if (parallel) {
      const programs = [this.cells, this.glyphs]
      return () =>
        programs.every((program) =>
          Boolean(gl.getProgramParameter(program, parallel.COMPLETION_STATUS_KHR)),
        )
    }
    // Firefox has no completion query. Its commands run in order, so a fence behind the last link
    // signals once the programs are done.
    const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)
    gl.flush()
    if (!fence) return () => true
    return () => {
      if (gl.getSyncParameter(fence, gl.SYNC_STATUS) !== gl.SIGNALED) return false
      gl.deleteSync(fence)
      return true
    }
  }

  private submit(vertexSource: string, fragmentSource: string): WebGLProgram {
    const gl = this.context
    const program = this.allocated(gl.createProgram())
    const shaders: WebGLShader[] = []
    this.shaders.set(program, shaders)
    for (const [type, source] of [
      [gl.VERTEX_SHADER, vertexSource],
      [gl.FRAGMENT_SHADER, fragmentSource],
    ] as const) {
      const shader = this.allocated(gl.createShader(type))
      shaders.push(shader)
      gl.shaderSource(shader, this.configured(source))
      gl.compileShader(shader)
      gl.attachShader(program, shader)
    }
    gl.linkProgram(program)
    return program
  }

  private configured(source: string): string {
    if (!this.textBlink) return source
    return source.replace(
      'const bool ENABLE_TEXT_BLINK = false;',
      'const bool ENABLE_TEXT_BLINK = true;',
    )
  }

  private allocated<T>(resource: T | null): T {
    if (resource) return resource
    throw new WebGlUnavailableError('allocation', 'WebGL resource allocation failed')
  }
}
