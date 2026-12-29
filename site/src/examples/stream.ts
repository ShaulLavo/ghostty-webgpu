import type { TerminalApi } from 'ghostty-webgpu'

// Accepts an open Terminal from ghostty-webgpu or ghostty-webgpu/worker.
export async function pipeOutput(
  terminal: Pick<TerminalApi, 'writeBatched'>,
  source: ReadableStream<Uint8Array>,
) {
  const reader = source.getReader()
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return
      await terminal.writeBatched(value)
    }
  } catch (error) {
    await reader.cancel(error).catch(() => undefined)
    throw error
  }
}
