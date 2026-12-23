import {
  cellFragmentShader,
  cellVertexShader,
  glyphFragmentShader,
  glyphVertexShader,
} from '../shaders/webgl.js'
import { WebGlUnavailableError } from '../shared/webgl-unavailable.js'

const compilePollMs = 4
/** A browser that has not answered by now gets asked directly, which may stop the page. */
const compileWaitMs = 5000

/** Rejects when startup is cancelled or `view` closes, since a closed window drops its timers. */
function nextPoll(view: Window, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const listeners = new AbortController()
    const end = (settle: () => void) => {
      view.clearTimeout(timer)
      listeners.abort()
      settle()
    }
    const timer = view.setTimeout(() => end(resolve), compilePollMs)
    const options = { once: true, signal: listeners.signal }
    signal?.addEventListener('abort', () => end(() => reject(signal.reason)), options)
    const closed = () => reject(new DOMException('The canvas document closed', 'AbortError'))
    const hidden = (event: PageTransitionEvent) => {
      // This code's own page can come back from the back/forward cache and carry on.
      if (event.persisted && Object.is(view, globalThis)) return
      end(closed)
    }
    view.addEventListener('pagehide', hidden, { signal: listeners.signal })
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

  /** Waits without stopping the page. `assertLinked()` then has the result, or waits for the rest. */
  async compiled(view: Window, signal?: AbortSignal): Promise<void> {
    const gl = this.context
    // Firefox has no completion query. Its commands run in order, so a fence behind the last link
    // signals once the programs are done.
    const fence = this.parallel ? null : gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)
    if (fence) gl.flush()
    const deadline = performance.now() + compileWaitMs
    try {
      signal?.throwIfAborted()
      while (this.compiling(fence) && performance.now() < deadline) await nextPoll(view, signal)
      this.assertContext()
    } finally {
      gl.deleteSync(fence)
    }
  }

  /** Reads the results. Without a finished `compiled()`, this stops the page until they exist. */
  assertLinked(): void {
    const gl = this.context
    for (const [program, shaders] of this.shaders) {
      if (gl.getProgramParameter(program, gl.LINK_STATUS)) continue
      const failure = this.failure(program, shaders)
      // A lost context fails every query, whatever the shaders are like.
      this.assertContext()
      throw failure
    }
  }

  destroy(): void {
    for (const [program, shaders] of this.shaders) {
      this.context.deleteProgram(program)
      for (const shader of shaders) this.context.deleteShader(shader)
    }
    this.shaders.clear()
  }

  private compiling(fence: WebGLSync | null): boolean {
    const gl = this.context
    if (gl.isContextLost()) return false
    const { parallel } = this
    if (parallel)
      return [this.cells, this.glyphs].some(
        (program) => !gl.getProgramParameter(program, parallel.COMPLETION_STATUS_KHR),
      )
    // A failed fence never signals. Only this call tells it apart from one that is still waiting.
    return fence !== null && gl.clientWaitSync(fence, 0, 0) === gl.TIMEOUT_EXPIRED
  }

  private assertContext(): void {
    if (!this.context.isContextLost()) return
    throw new WebGlUnavailableError('allocation', 'WebGL context was lost while compiling')
  }

  private failure(program: WebGLProgram, shaders: readonly WebGLShader[]): Error {
    const gl = this.context
    const failed = shaders.find((shader) => !gl.getShaderParameter(shader, gl.COMPILE_STATUS))
    if (failed)
      return new Error(`WebGL shader compilation failed: ${gl.getShaderInfoLog(failed) ?? ''}`)
    return new Error(`WebGL program linking failed: ${gl.getProgramInfoLog(program) ?? ''}`)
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
