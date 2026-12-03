import { relative, resolve, sep } from 'node:path'
import { expect, it, vi } from 'vitest'
import { Terminal } from '../dom/terminal.js'
import { distDir, staticImportClosure } from '../tests/dist-graph.js'
import { WorkerTerminalExecution } from './execution.js'
import { Terminal as WorkerTerminal } from './index.js'

function staticDependencies(entry: string): string[] {
  return Array.from(staticImportClosure(resolve(distDir, entry)), (file) =>
    relative(distDir, file).split(sep).join('/'),
  )
}

it('keeps the built worker host independent of local execution and renderer backends', () => {
  const blocked = [
    /^(?:bidi\/(?:row|selection)|core\/(?:runtime|terminal)|dom\/execution-local|term\/session)\.js$/,
    /^render\/(?:canvas|dom|pixels|webgl|webgpu)\//,
    /^render\/shared\/(?:atlas[./-]|selector\.js$)/,
  ]
  const dependencies = staticDependencies('worker/index.js')
  expect(dependencies.filter((file) => blocked.some((pattern) => pattern.test(file)))).toEqual([])
})

it('preserves instanceof Terminal across root and worker entries', async () => {
  const local = await Terminal.create()
  const execution = {
    kind: 'async',
    dispose: vi.fn().mockResolvedValue(undefined),
    links: { registerLinkProvider: vi.fn() },
    on: vi.fn(() => ({ dispose: vi.fn() })),
    setFrameListener: vi.fn(),
  } as unknown as WorkerTerminalExecution
  const createSpy = vi.spyOn(WorkerTerminalExecution, 'create').mockResolvedValue(execution)
  try {
    const worker = await WorkerTerminal.create({
      fonts: [{ family: 'monospace', source: { url: 'https://example.invalid/font.woff2' } }],
    })
    try {
      expect(local instanceof Terminal).toBe(true)
      expect(worker instanceof Terminal).toBe(true)
      expect({} instanceof Terminal).toBe(false)
      expect((null as unknown) instanceof Terminal).toBe(false)
    } finally {
      await worker.dispose()
    }
  } finally {
    createSpy.mockRestore()
    local.dispose()
  }
})
