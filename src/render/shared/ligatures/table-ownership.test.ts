import { readFile } from 'node:fs/promises'
import { expect, it } from 'vitest'
import { prepareFontTables, readFontTables } from './font-tables.js'
import { createGsubShaper } from './gsub.js'

it('keeps the joining tables without retaining their TrueType file', async () => {
  const url = new URL(
    '../atlas/constraint-fixtures/JetBrainsMonoNerdFont-Regular.ttf',
    import.meta.url,
  )
  const bytes = await readFile(url)
  const padded = new Uint8Array(bytes.byteLength + 2)
  padded.set(bytes, 1)
  const tables = await readFontTables(padded.subarray(1, -1))
  const shaper = createGsubShaper(tables)
  expect(shaper?.ranges([97, 61, 62, 98])).toEqual([[1, 3]])
  for (const table of [tables.cmap!, tables.gsub!]) {
    expect(table.buffer.byteLength).toBe(table.byteLength)
  }
  structuredClone(padded.buffer, { transfer: [padded.buffer] })
  expect(shaper?.ranges([97, 61, 62, 98])).toEqual([[1, 3]])
})

it('defers compressed inputs until selection', async () => {
  const bytes = new Uint8Array(12)
  for (const signature of ['wOFF', 'wOF2']) {
    bytes.set(new TextEncoder().encode(signature))
    const read = prepareFontTables(bytes)
    await expect(read()).rejects.toThrow(RangeError)
  }
})
