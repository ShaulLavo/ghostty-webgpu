import type { TerminalApi, TerminalMutationResult } from 'ghostty-webgpu'
import { expect, onTestFinished, test, vi } from 'vitest'
import { readline } from '../readline.js'
import { deferred, fakeTerminal, measureTexts, settle } from './terminal.js'

function editor() {
  const writes: string[] = []
  const terminal = fakeTerminal(writes)
  const onError = vi.fn()
  const controller = new AbortController()
  let dispose!: () => void
  const { api, input } = readline({ onError }).setup({
    terminal: terminal as TerminalApi,
    signal: controller.signal,
    own(cleanup) {
      dispose = cleanup
    },
  })
  onTestFinished(dispose)
  function key(code: string, ctrl = false) {
    const modifiers = ctrl ? { control: 'left' as const } : undefined
    expect(
      input?.({
        type: 'key',
        input: { action: 'press', code, text: '', composing: false, modifiers },
      }),
    ).toBe('claim')
  }
  return { api, key, terminal, writes, onError, dispose }
}

async function suspendedRead(signal?: AbortSignal) {
  const fixture = editor()
  const started = deferred<void>()
  const resume = deferred<void>()
  vi.spyOn(fixture.terminal, 'measureTexts').mockImplementationOnce(async (texts) => {
    started.resolve()
    await resume.promise
    return measureTexts(texts)
  })
  const pending = fixture.api.read({ prompt: '$ ', signal })
  await started.promise
  return { ...fixture, pending, resume: resume.resolve }
}

test('submit finishes the line before the caller writes output', async () => {
  const { key, pending, resume, terminal, writes } = await suspendedRead()
  key('KeyX')
  key('Enter')
  const caller = pending.then(async (result) => {
    await terminal.write('output\r\n')
    return result
  })
  await settle()
  resume()
  expect(await caller).toEqual({ kind: 'submit', text: 'x' })
  await settle()
  expect(writes.slice(-2)).toEqual(['\r\u001b[J$ x\r\n', 'output\r\n'])
})

test('Ctrl-C prints once and leaves the next prompt intact', async () => {
  const { api, key, pending, resume, writes } = await suspendedRead()
  key('KeyC', true)
  const caller = pending.then((result) => {
    void api.read({ prompt: 'next> ' }).catch(() => {})
    return result
  })
  await settle()
  resume()
  expect(await caller).toEqual({ kind: 'interrupt' })
  await settle()
  expect(writes).toEqual(['$ \u001b[3G', '\r\u001b[J^C\r\n', 'next> \u001b[7G'])
  key('Enter')
  await settle()
  expect(writes.at(-1)).toBe('\r\u001b[Jnext> \r\n')
})

test('abort clears the prompt before the caller clears the screen', async () => {
  const controller = new AbortController()
  const { pending, resume, terminal, writes } = await suspendedRead(controller.signal)
  const caller = pending.catch(async (error: unknown) => {
    await terminal.write('\u001b[2J\u001b[H')
    return error
  })
  controller.abort()
  await settle()
  resume()
  expect(await caller).toMatchObject({ code: 'line-editor.READ_ABORTED' })
  await settle()
  expect(writes.slice(-2)).toEqual(['\r\u001b[J', '\u001b[2J\u001b[H'])
})

test('end of input waits for the terminal to acknowledge its final write', async () => {
  const { api, key, terminal } = editor()
  const pending = api.read({ prompt: '$ ' })
  await settle()
  const mutation = deferred<TerminalMutationResult>()
  const write = vi.spyOn(terminal, 'write').mockReturnValueOnce(mutation.promise)
  const done = vi.fn()
  void pending.then(done)
  key('KeyD', true)
  await settle()
  expect(write).toHaveBeenCalledExactlyOnceWith('\r\u001b[J\r\n')
  expect(done).not.toHaveBeenCalled()
  mutation.resolve({ revision: 2 })
  expect(await pending).toEqual({ kind: 'end' })
})

test('disposal releases an interrupt waiting on a suspended measurement', async () => {
  const { api, key, pending, resume, writes, dispose } = await suspendedRead()
  key('KeyC', true)
  await settle()
  dispose()
  expect(await pending).toEqual({ kind: 'interrupt' })
  await expect(api.read({ prompt: 'closed> ' })).rejects.toMatchObject({
    code: 'line-editor.DISPOSED',
  })
  resume()
  await settle()
  expect(writes).toEqual([])
})

test('disposal releases an aborted read even when the final write is still pending', async () => {
  const { api, terminal, dispose, onError } = editor()
  const controller = new AbortController()
  const pending = api.read({ prompt: '$ ', signal: controller.signal })
  const aborted = expect(pending).rejects.toMatchObject({ code: 'line-editor.READ_ABORTED' })
  await settle()
  const mutation = deferred<TerminalMutationResult>()
  const write = vi.spyOn(terminal, 'write').mockReturnValueOnce(mutation.promise)
  controller.abort()
  await settle()
  expect(write).toHaveBeenCalledExactlyOnceWith('\r\u001b[J')
  dispose()
  await aborted
  const cause = new Error('write failed after disposal')
  mutation.reject(cause)
  await settle()
  expect(onError).toHaveBeenCalledExactlyOnceWith(cause, 'readline.render')
})

test('a failed measurement and final write leave the read result and next prompt intact', async () => {
  const { api, key, terminal, writes, onError } = editor()
  const measurement = new Error('measurement failed')
  const mutation = new Error('write failed')
  vi.spyOn(terminal, 'measureTexts').mockRejectedValueOnce(measurement)
  vi.spyOn(terminal, 'write').mockRejectedValueOnce(mutation)
  const pending = api.read({ prompt: '$ ' })
  await settle()
  key('Enter')
  expect(await pending).toEqual({ kind: 'submit', text: '' })
  expect(onError.mock.calls).toEqual([
    [measurement, 'readline.render'],
    [mutation, 'readline.render'],
  ])
  const next = api.read({ prompt: 'next> ' })
  await settle()
  expect(writes).toEqual(['next> \u001b[7G'])
  key('KeyD', true)
  await next
})

test('a second read cannot take the prompt while interrupt output is draining', async () => {
  const { api, key, pending, resume, writes } = await suspendedRead()
  key('KeyC', true)
  await expect(api.read({ prompt: 'early> ' })).rejects.toMatchObject({
    code: 'line-editor.READ_PENDING',
  })
  resume()
  await pending
  expect(writes.join('')).toContain('^C\r\n')
  expect(writes.join('')).not.toContain('early> ')
})

test('a print queued between reads cannot redraw the new prompt', async () => {
  const { api, key, writes } = editor()
  api.print('previous')
  const next = api.read({ prompt: 'next> ' })
  await settle()
  expect(writes).toEqual(['previous\r\n', 'next> \u001b[7G'])
  api.print('active')
  await settle()
  expect(writes.slice(-2)).toEqual(['\r\u001b[Jactive\r\n', 'next> \u001b[7G'])
  key('KeyD', true)
  await next
})

test('detaching during an active read rejects without waiting for measurement', async () => {
  const { pending, resume, writes, dispose } = await suspendedRead()
  dispose()
  await expect(pending).rejects.toMatchObject({ code: 'line-editor.DISPOSED' })
  resume()
  await settle()
  expect(writes).toEqual([])
})

test('a submission queued behind earlier output keeps its unrendered prompt', async () => {
  const { api, key, terminal, writes } = editor()
  const mutation = deferred<TerminalMutationResult>()
  vi.spyOn(terminal, 'write').mockReturnValueOnce(mutation.promise)
  api.print('previous')
  const pending = api.read({ prompt: 'fast> ' })
  key('KeyX')
  key('Enter')
  await settle()
  mutation.resolve({ revision: 1 })
  expect(await pending).toEqual({ kind: 'submit', text: 'x' })
  expect(writes).toEqual(['fast> x\r\n'])
})
