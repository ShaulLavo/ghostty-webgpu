import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { WebGlUnavailableError } from '../shared/webgl-unavailable.js'
import { attachNativeTestBuilder } from '../tests/native-state.js'
import { WebGlTerminalRenderer } from './renderer.js'
import { TestClock, TestRenderState, cell, fittedFont, row } from './tests/fixture.js'
import { breakShaders, holdCompile, loseContextOnResult } from './tests/hold-compile.js'

const renderers = new Set<WebGlTerminalRenderer>()

afterEach(() => {
  for (const renderer of renderers) renderer.dispose()
  renderers.clear()
  vi.restoreAllMocks()
})

async function start(signal?: AbortSignal, canvas = document.createElement('canvas')) {
  const source = new TestRenderState([row(0, [cell(0, { text: 'A' }), cell(1)])])
  await attachNativeTestBuilder(source, 2, 1)
  const context = canvas.getContext('webgl2')
  if (!context) throw new Error('These browser tests require real WebGL2')
  const created = WebGlTerminalRenderer.create({
    canvas,
    columns: 2,
    font: fittedFont(),
    renderState: source,
    rows: 1,
    schedulerClock: new TestClock(),
    signal,
  }).then((renderer) => {
    renderers.add(renderer)
    // A failed assertion prints this value, and a whole renderer is too large to report.
    return renderer.backend
  })
  created.catch(() => {})
  return { context, created }
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()))
}

it('hands every shader and program to the browser before it reads a result', async () => {
  const calls: string[] = []
  const prototype = WebGL2RenderingContext.prototype
  for (const name of ['compileShader', 'linkProgram'] as const) {
    const original = Object.getOwnPropertyDescriptor(prototype, name)!.value as (
      this: WebGL2RenderingContext,
      target: WebGLShader | WebGLProgram,
    ) => void
    vi.spyOn(prototype, name).mockImplementation(function (this: WebGL2RenderingContext, target) {
      calls.push(name)
      original.call(this, target)
    })
  }
  const shader = vi.spyOn(prototype, 'getShaderParameter')
  const compile = holdCompile()
  const extension = vi.spyOn(prototype, 'getExtension')
  const link = vi.mocked(prototype.linkProgram)
  const { created } = await start()
  await vi.waitFor(() => expect(calls).toHaveLength(6))
  await nextFrame()
  expect(calls.filter((name) => name === 'compileShader')).toHaveLength(4)
  expect(shader).not.toHaveBeenCalled()
  expect(compile.resultReads).toEqual([])
  // Chromium stops the page for each completion query on a program linked before this call.
  const enabled = extension.mock.calls.findIndex(([name]) => String(name).includes('parallel'))
  expect(extension.mock.invocationCallOrder[enabled]).toBeLessThan(
    link.mock.invocationCallOrder[0]!,
  )
  compile.release()
  await created
})

it('leaves the page running until the browser has compiled everything', async () => {
  const compile = holdCompile()
  let settled = false
  const { created } = await start()
  void created.finally(() => (settled = true))
  await vi.waitFor(() => expect(compile.polls()).toBeGreaterThan(2))
  await nextFrame()
  await nextFrame()
  expect(settled).toBe(false)
  expect(compile.resultReads).toEqual([])
  compile.release()
  expect(await created).toBe('webgl2')
})

function withoutExtension(missing: string): void {
  const prototype = WebGL2RenderingContext.prototype
  const original = Object.getOwnPropertyDescriptor(prototype, 'getExtension')!.value as (
    this: WebGL2RenderingContext,
    name: string,
  ) => null
  vi.spyOn(prototype, 'getExtension').mockImplementation(function (
    this: WebGL2RenderingContext,
    name: string,
  ) {
    return name === missing ? null : original.call(this, name)
  })
}

it('starts without the parallel compile extension', async () => {
  withoutExtension('KHR_parallel_shader_compile')
  const { created } = await start()
  expect(await created).toBe('webgl2')
})

it('asks for the result directly when the browser never reports that it is done', async () => {
  const compile = holdCompile()
  const { created } = await start()
  await vi.waitFor(() => expect(compile.polls()).toBeGreaterThan(1))
  expect(compile.resultReads).toEqual([])
  vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 60_000)
  expect(await created).toBe('webgl2')
})

it('asks for the result directly when the fence has failed', async () => {
  withoutExtension('KHR_parallel_shader_compile')
  const prototype = WebGL2RenderingContext.prototype
  // A failed fence looks unsignalled for ever. Only a wait reports the failure.
  vi.spyOn(prototype, 'getSyncParameter').mockReturnValue(WebGL2RenderingContext.UNSIGNALED)
  const wait = vi
    .spyOn(prototype, 'clientWaitSync')
    .mockReturnValue(WebGL2RenderingContext.WAIT_FAILED)
  const { created } = await start()
  expect(await created).toBe('webgl2')
  expect(wait).toHaveBeenCalledOnce()
})

it('stops polling and gives the context back when startup is cancelled', async () => {
  const compile = holdCompile()
  const abort = new AbortController()
  const { context, created } = await start(abort.signal)
  await vi.waitFor(() => expect(compile.polls()).toBeGreaterThan(1))
  const reason = new Error('closed')
  abort.abort(reason)
  await expect(created).rejects.toBe(reason)
  await expect.poll(() => context.isContextLost()).toBe(true)
  const polls = compile.polls()
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(compile.polls()).toBe(polls)
})

it('reports a context lost while compiling as unavailable, so the next backend is tried', async () => {
  const compile = holdCompile()
  const { context, created } = await start()
  await vi.waitFor(() => expect(compile.polls()).toBeGreaterThan(1))
  context.getExtension('WEBGL_lose_context')!.loseContext()
  await expect(created).rejects.toBeInstanceOf(WebGlUnavailableError)
})

it('names the shader error and gives the context back', async () => {
  breakShaders()
  const { context, created } = await start()
  await expect(created).rejects.toThrow('WebGL shader compilation failed')
  await expect.poll(() => context.isContextLost()).toBe(true)
})

it('reports a context lost during the first result read as unavailable', async () => {
  loseContextOnResult()
  const { created } = await start()
  await expect(created).rejects.toBeInstanceOf(WebGlUnavailableError)
})

it('frees every object of a cancelled startup without the context loss extension', async () => {
  withoutExtension('WEBGL_lose_context')
  const prototype = WebGL2RenderingContext.prototype
  const programs = vi.spyOn(prototype, 'createProgram')
  const shaders = vi.spyOn(prototype, 'createShader')
  const fences = vi.spyOn(prototype, 'fenceSync')
  const compile = holdCompile()
  const abort = new AbortController()
  const { context, created } = await start(abort.signal)
  await vi.waitFor(() => expect(compile.polls()).toBeGreaterThan(1))
  abort.abort(new Error('closed'))
  await expect(created).rejects.toThrow('closed')
  const made = <T>(calls: { mock: { results: { value: T }[] } }) =>
    calls.mock.results.map(({ value }) => value)
  expect(context.isContextLost()).toBe(false)
  expect(made(programs).map((program) => context.isProgram(program))).toEqual([false, false])
  expect(made(shaders).map((shader) => context.isShader(shader))).toEqual(Array(4).fill(false))
  expect(made(fences).some((fence) => context.isSync(fence))).toBe(false)
})

it('cancels when the document of its canvas closes', async () => {
  const iframe = document.createElement('iframe')
  document.body.append(iframe)
  onTestFinished(() => iframe.remove())
  const compile = holdCompile(iframe.contentWindow as Window & typeof globalThis)
  const { created } = await start(undefined, iframe.contentDocument!.createElement('canvas'))
  await vi.waitFor(() => expect(compile.polls()).toBeGreaterThan(1))
  iframe.remove()
  await expect(created).rejects.toMatchObject({ name: 'AbortError' })
  const polls = compile.polls()
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(compile.polls()).toBe(polls)
})
