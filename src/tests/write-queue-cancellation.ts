import { expect } from 'vitest'

interface BatchedWriteTerminal {
  writeBatched(data: string, options?: { readonly signal?: AbortSignal }): Promise<unknown>
  readLines(
    start: number,
    end: number,
  ): readonly { readonly text: string }[] | PromiseLike<readonly { readonly text: string }[]>
}

/** Aborts the middle of three batched writes and checks only it rejects and stays unparsed. */
export async function expectAbortSkipsOnlyCancelledWrite(
  terminal: BatchedWriteTerminal,
): Promise<void> {
  const controller = new AbortController()
  const first = terminal.writeBatched('first\r\n')
  const cancelled = terminal.writeBatched('cancelled\r\n', { signal: controller.signal })
  const last = terminal.writeBatched('last')
  const rejection = cancelled.catch((cause: unknown) => cause)

  controller.abort()
  await first
  await last
  expect(await rejection).toMatchObject({ name: 'AbortError' })
  const text = (await terminal.readLines(0, 3)).map((line) => line.text).join('\n')
  expect(text).toContain('first')
  expect(text).toContain('last')
  expect(text).not.toContain('cancelled')
}
