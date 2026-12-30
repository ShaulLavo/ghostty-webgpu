import { afterEach, expect, it, vi } from 'vitest'
import { leasePooledWorker, TerminalWorkerPool } from './pool.js'

afterEach(() => {
  vi.unstubAllGlobals()
})

it('keeps one owned font snapshot across workers and drops it from retained leases', () => {
  vi.stubGlobal(
    'Worker',
    class {
      terminate = vi.fn()
    },
  )
  const pool = new TerminalWorkerPool({ workers: 2 })
  const lease = (bytes: Uint8Array) =>
    leasePooledWorker(pool, undefined, [{ family: 'Mono', source: { bytes } }], {
      error: vi.fn(),
      messageError: vi.fn(),
    })
  const view = new Uint8Array([0, 1, 2, 3, 4, 5, 0]).subarray(1, -1)
  const a = lease(view)
  const b = lease(view.slice())
  expect(a.worker).not.toBe(b.worker)
  expect(a.faces).toBe(b.faces)
  a.release()
  view.set([6], view.length - 1)
  const changed = lease(view)
  expect(changed.faces).not.toBe(b.faces)
  expect(b.faces).toEqual([{ family: 'Mono', source: { bytes: new Uint8Array([1, 2, 3, 4, 5]) } }])
  b.release()
  expect(a.faces).toHaveLength(0)
  expect(b.faces).toHaveLength(0)
  expect(changed.faces).toHaveLength(1)
  changed.release()
  expect(changed.faces).toHaveLength(0)
})

it('terminates the new worker if the font snapshot fails', () => {
  const terminate = vi.fn()
  vi.stubGlobal(
    'Worker',
    class {
      terminate = terminate
    },
  )
  const pool = new TerminalWorkerPool({ workers: 1 })
  const bytes = new Uint8Array([1])
  structuredClone(bytes, { transfer: [bytes.buffer] })
  const faces = [{ family: 'Mono', source: { bytes } }]
  const listeners = { error: vi.fn(), messageError: vi.fn() }
  expect(() => leasePooledWorker(pool, undefined, faces, listeners)).toThrow(TypeError)
  expect(terminate).toHaveBeenCalledOnce()
})
