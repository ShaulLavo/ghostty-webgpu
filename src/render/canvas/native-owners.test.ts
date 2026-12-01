import { afterEach, describe, expect, it, vi } from 'vitest'
import { GhosttyRuntime } from '../../core/runtime.js'
import { canonicalRendererTheme, mergeRendererTheme } from '../shared/config.js'
import { CanvasRowPainter } from './painter.js'
import type { RowDrawTarget } from '../shared/row-draw-target.js'
import { fittedFont } from './tests/font.js'

let runtime: GhosttyRuntime | undefined
afterEach(() => {
  runtime?.dispose()
  runtime = undefined
})

function target() {
  return {
    stampedGlyphs: false,
    drawGlyph: vi.fn<RowDrawTarget['drawGlyph']>(),
    fillRect: vi.fn(),
    clearRect: vi.fn(),
    strokeRect: vi.fn(),
    strokeUnderline: vi.fn(),
    beginRowClip: vi.fn(),
    endRowClip: vi.fn(),
  } satisfies RowDrawTarget
}

describe('Canvas native cell ownership', () => {
  it.each([false, true])(
    'keeps mode 2027=%s native text, continuations and cursor span',
    async (enabled) => {
      runtime = await GhosttyRuntime.create()
      const terminal = runtime.createTerminal({ columns: 12, rows: 3 })
      const state = runtime.createRenderState(terminal)
      terminal.write(`\x1b[?2027${enabled ? 'h' : 'l'}\x1b[2;3H👩‍💻`)
      state.update()
      const row = state.readRows()[1]!
      expect(row.cells[2]!.text).toBe(enabled ? '👩‍💻' : '👩‍')
      expect(row.cells[3]!.continuation).toBe(true)
      expect(terminal.cursor.x).toBe(enabled ? 4 : 6)
      const context = target()
      const painter = new CanvasRowPainter(
        context,
        fittedFont(),
        canonicalRendererTheme(mergeRendererTheme({})),
      )
      painter.resetContext(fittedFont())
      painter.paint(row, undefined, 120)
      expect(context.drawGlyph.mock.calls.map(([text, x, y, span]) => [text, x, y, span])).toEqual(
        enabled
          ? [['👩‍💻', 20, 20, 2]]
          : [
              ['👩‍', 20, 20, 2],
              ['💻', 40, 20, 2],
            ],
      )
      expect(state.readRows()[1]!.cells).toEqual(row.cells)
    },
  )

  it('retains combining text, wide spans and native style/brush boundaries', async () => {
    runtime = await GhosttyRuntime.create()
    const terminal = runtime.createTerminal({ columns: 16, rows: 2 })
    const state = runtime.createRenderState(terminal)
    terminal.write('\x1b[?2027lÁ界\x1b[1;3;38;2;31;73;121m👩‍\x1b[0m💻')
    state.update()
    const row = state.readRows()[0]!
    const context = target()
    const painter = new CanvasRowPainter(
      context,
      fittedFont(),
      canonicalRendererTheme(mergeRendererTheme({})),
    )
    painter.resetContext(fittedFont())
    painter.paint(row, undefined, 160)
    expect(context.drawGlyph.mock.calls.map(([text, x, y, span]) => [text, x, y, span])).toEqual([
      ['Á', 0, 0, 1],
      ['界', 10, 0, 2],
      ['👩‍', 30, 0, 2],
      ['💻', 50, 0, 2],
    ])
    expect(row.cells[3]!.style?.bold).toBe(true)
    expect(row.cells[3]!.style?.italic).toBe(true)
    expect(row.cells[3]!.foreground).toEqual({ r: 31, g: 73, b: 121 })
  })
})
