import type { TerminalApi } from 'ghostty-webgpu'

// Accepts an open Terminal from ghostty-webgpu or ghostty-webgpu/worker.
export function pipeOutput(
  terminal: Pick<TerminalApi, 'writeBatched'>,
  source: ReadableStream<Uint8Array>,
) {
  return source.pipeTo(
    new WritableStream<Uint8Array>({
      async write(bytes) {
        await terminal.writeBatched(bytes)
      },
    }),
  )
}
