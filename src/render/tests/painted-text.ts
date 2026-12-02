import type { RenderRow } from '../../core/types.js'
import type { RendererFrameSnapshot } from '../shared/types.js'

// Records the trimmed text of every painted row. Once armed, the next paint runs `reenter` once,
// so a test can mutate native state from inside onFrame or onRowsPainted.
export function paintedTextRecorder(reenter: () => void) {
  const textByRow = new Map<number, string>()
  let armed = false
  return {
    textByRow,
    arm(): void {
      armed = true
    },
    onPaint(frame: RendererFrameSnapshot | readonly RenderRow[]): void {
      const rows = 'rows' in frame ? frame.rows : frame
      for (const row of rows) {
        const text = 'text' in row ? row.text : row.cells.map((cell) => cell.text).join('')
        textByRow.set(row.y, text.trimEnd())
      }
      if (!armed) return
      armed = false
      reenter()
    },
  }
}
