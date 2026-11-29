import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import type { GhosttyWasmExports } from '../abi.js'
import { createRuntimeWithExports } from './runtime-fixture.js'
const compact = (text: string) => text.replace(/[\s;]/g, '')
const methodBody = (file: string) => {
  const source = readFileSync(new URL(file, import.meta.url), 'utf8')
  return (
    source.match(/getSelection\(options:[\s\S]*?\): string \| undefined \{([\s\S]*?)\n  \}/)?.[1] ??
    ''
  )
}

describe('native selection copy path', () => {
  it('delegates gesture copy directly to the uncapped native terminal path', () => {
    expect(compact(methodBody('../selection.ts'))).toBe(
      'this.ensureActive()returnthis.terminal.getSelection(options)',
    )
    expect(compact(methodBody('../terminal.ts'))).toBe(
      'this.ensureActive()returnreadSelectionText(this,options)',
    )
  })

  it('formats selection and physical history without per-cell reads', async () => {
    const format = vi.fn<GhosttyWasmExports['ghostty_terminal_selection_format_buf']>()
    const cell = vi.fn<GhosttyWasmExports['ghostty_grid_ref_cell']>()
    const runtime = await createRuntimeWithExports(
      'ghostty_terminal_selection_format_buf',
      (exports) => {
        const native = exports as GhosttyWasmExports
        return {
          ...native,
          ghostty_grid_ref_cell: cell.mockImplementation(native.ghostty_grid_ref_cell),
          ghostty_terminal_selection_format_buf: format.mockImplementation(
            native.ghostty_terminal_selection_format_buf,
          ),
        }
      },
    )
    try {
      const terminal = runtime.createTerminal({ columns: 4, rows: 2 })
      terminal.write('abc界z')
      terminal.selectAll()
      expect(terminal.getSelection()).toBe('abc界z')
      expect(format).toHaveBeenCalled()
      format.mockClear()

      expect(terminal.readLines(0, 2)).toEqual([
        { text: 'abc', wrapped: true },
        { text: '界z', wrapped: false },
      ])
      expect(format).toHaveBeenCalled()
      expect(cell).not.toHaveBeenCalled()

      expect(terminal.readLogicalLine(0)?.text).toBe('abc界z')
      expect(cell).toHaveBeenCalled()
    } finally {
      runtime.dispose()
    }
  })
})
