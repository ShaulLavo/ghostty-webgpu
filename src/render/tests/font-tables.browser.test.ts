import { describe, expect, it } from 'vitest'
import { readFontTables } from '../shared/ligatures/font-tables.js'

const tableLength = 400_000

// Random bytes do not compress, so the first half alone outgrows one write to the decoder.
function tableBytes(): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(tableLength)
  for (let start = 0; start < tableLength / 2; start += 50_000) {
    crypto.getRandomValues(bytes.subarray(start, start + 50_000))
  }
  return bytes
}

async function deflate(bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  const encoder = new CompressionStream('deflate')
  const writer = encoder.writable.getWriter()
  void writer.write(bytes)
  void writer.close()
  return new Uint8Array(await new Response(encoder.readable).arrayBuffer())
}

function woff(compressed: Uint8Array, length: number): Uint8Array {
  const bytes = new Uint8Array(64 + compressed.length)
  const view = new DataView(bytes.buffer)
  bytes.set(new TextEncoder().encode('wOFF'))
  view.setUint16(12, 1)
  bytes.set(new TextEncoder().encode('GSUB'), 44)
  view.setUint32(48, 64)
  view.setUint32(52, compressed.length)
  view.setUint32(56, length)
  bytes.set(compressed, 64)
  return bytes
}

describe('compressed font tables', () => {
  it('inflates a table that takes several writes', async () => {
    const table = tableBytes()
    const { gsub } = await readFontTables(woff(await deflate(table), tableLength))
    const inflated = new Uint8Array(gsub!.buffer, gsub!.byteOffset, gsub!.byteLength)
    expect(inflated.length).toBe(tableLength)
    expect(inflated.every((byte, index) => byte === table[index])).toBe(true)
  })

  it('stops at the declared length', async () => {
    const bomb = await deflate(new Uint8Array(10 * 1024 * 1024))
    await expect(readFontTables(woff(bomb, 20_000))).rejects.toThrow('longer than declared')
  })

  it('rejects corrupt data', async () => {
    const compressed = await deflate(tableBytes())
    compressed.fill(255, 100_000)
    await expect(readFontTables(woff(compressed, tableLength))).rejects.toThrow()
  })

  it('rejects truncated data', async () => {
    const compressed = await deflate(tableBytes())
    const half = compressed.subarray(0, compressed.length / 2)
    await expect(readFontTables(woff(half, tableLength))).rejects.toThrow()
  })
})
