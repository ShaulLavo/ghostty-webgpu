import { RenderStateDirty } from '../../core/abi.js'
import type {
  ReadRowsOptions,
  RenderCell,
  RenderCursorSnapshot,
  RenderRow,
} from '../../core/types.js'
import type { TerminalFittedFont, TerminalFontSettings } from '../../term/types.js'
import type { RenderStateSource } from '../shared/types.js'

/** Render state over a fixed grid: cell (0,0) has a background and column 1 holds 'A'. */
export class FakeRenderState implements RenderStateSource {
  acknowledgements = 0
  private cursor: RenderCursorSnapshot = {
    blinking: true,
    passwordInput: false,
    style: 'block',
    viewport: { wideTail: false, x: 0, y: 0 },
    visible: true,
  }
  private damage = RenderStateDirty.Full
  private readonly rows: RenderRow[]

  constructor(columns: number, rows: number) {
    this.rows = Array.from({ length: rows }, (_, y) => ({
      cells: Array.from({ length: columns }, (_, x) => fakeCell(x, y)),
      dirty: true,
      y,
    }))
  }

  acknowledge(): number {
    const dirty = this.rows.filter((row) => row.dirty).length
    for (const row of this.rows) row.dirty = false
    this.damage = RenderStateDirty.False
    this.acknowledgements += 1
    return dirty
  }

  readRows(options: ReadRowsOptions = {}): readonly RenderRow[] {
    return this.rows.filter(
      (row) => (!options.dirtyOnly || row.dirty) && (!options.rows || options.rows.has(row.y)),
    )
  }

  readCursor(): RenderCursorSnapshot {
    return {
      ...this.cursor,
      viewport: this.cursor.viewport ? { ...this.cursor.viewport } : undefined,
    }
  }

  update(): RenderStateDirty {
    return this.damage
  }

  dirtyRow(row: number): void {
    const target = this.rows[row]
    if (!target) throw new RangeError(`Unknown row ${row}`)
    target.dirty = true
    this.damage = RenderStateDirty.Partial
  }

  setCursor(cursor: RenderCursorSnapshot): void {
    this.cursor = cursor
  }
}

function fakeCell(x: number, y: number): RenderCell {
  const background = x === 0 && y === 0 ? { b: 30, g: 20, r: 10 } : undefined
  return {
    background,
    continuation: false,
    selected: false,
    text: x === 1 ? 'A' : '',
    x,
  }
}

export function createCanvas(): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  document.body.append(canvas)
  return canvas
}

/** Monospace fitted font whose glyph box is centred in the device-rounded cell. */
export function fittedFont(
  cellWidth = 8,
  cellHeight = 16,
  pixelRatio = 1,
  settings: Partial<TerminalFontSettings> = {},
): TerminalFittedFont {
  const deviceCellWidth = Math.round(cellWidth * pixelRatio)
  const deviceCellHeight = Math.round(cellHeight * pixelRatio)
  const size = settings.size ?? 14
  const deviceCharHeight = Math.min(deviceCellHeight, Math.ceil(size * pixelRatio))
  const charTop = Math.round((deviceCellHeight - deviceCharHeight) / 2)
  return Object.freeze({
    charLeft: 0,
    charTop,
    cssCellHeight: deviceCellHeight / pixelRatio,
    cssCellWidth: deviceCellWidth / pixelRatio,
    deviceBaseline: charTop + Math.ceil(deviceCharHeight * 0.8),
    deviceCellHeight,
    deviceCellWidth,
    deviceCharHeight,
    deviceCharWidth: deviceCellWidth,
    pixelRatio,
    settings: Object.freeze({
      boldWeight: 700,
      family: 'monospace',
      letterSpacing: 0,
      lineHeight: deviceCellHeight / deviceCharHeight,
      size,
      weight: 400,
      ...settings,
    }),
  })
}
