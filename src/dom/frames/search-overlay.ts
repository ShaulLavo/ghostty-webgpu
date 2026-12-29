import type { RowBidiMapper } from '../../bidi/row.js'
import type { RendererTextFrameSnapshot } from '../../render/shared/types.js'
import type { TerminalSearchEvent } from '../../term/search-types.js'
import type { TerminalSubmittedFrame } from '../submitted-frame.js'

const matchColor = 'rgba(255, 205, 58, 0.26)'
const currentColor = 'rgba(255, 120, 45, 0.45)'

function visualColumns(mapper: RowBidiMapper, snapshot: RendererTextFrameSnapshot, row: number) {
  const line = snapshot.rows.find((candidate) => candidate.y === row)
  if (!line) return
  return mapper.getMap(
    line.cells.map((text, x) => ({
      text,
      continuation: line.continuations[x] === true,
    })),
  ).logicalToVisual
}

/** One backing pixel per grid cell. The terminal owns the glyphs and actual selection. */
export class SearchOverlay {
  private canvas?: HTMLCanvasElement
  private painted?: TerminalSearchEvent
  private layout?: number

  constructor(public result: TerminalSearchEvent) {}

  paint(
    root: HTMLElement | undefined,
    frame: TerminalSubmittedFrame | undefined,
    snapshot: RendererTextFrameSnapshot | undefined,
    mapper: RowBidiMapper | undefined,
  ): void {
    if (!root || !frame || !snapshot || snapshot.renderHeld) return
    if (
      this.result.revision > frame.nativeRevision &&
      this.painted?.revision === frame.nativeRevision
    )
      return
    if (this.result.revision !== frame.nativeRevision || !this.result.spans.length) {
      this.dispose()
      return
    }
    if (this.canvas?.parentNode !== root) this.attach(root)
    if (this.layout === frame.layout && this.painted === this.result) return
    const canvas = this.canvas!
    const { grid, font, padding } = frame
    canvas.style.left = padding.left + 'px'
    canvas.style.top = padding.top + 'px'
    canvas.style.width = grid.columns * font.cssCellWidth + 'px'
    canvas.style.height = grid.rows * font.cssCellHeight + 'px'
    if (canvas.width !== grid.columns) canvas.width = grid.columns
    if (canvas.height !== grid.rows) canvas.height = grid.rows
    const context = canvas.getContext('2d')
    if (!context) return
    context.clearRect(0, 0, grid.columns, grid.rows)
    this.draw(context, snapshot, mapper, false)
    this.draw(context, snapshot, mapper, true)
    this.layout = frame.layout
    this.painted = this.result
  }

  private draw(
    context: CanvasRenderingContext2D,
    snapshot: RendererTextFrameSnapshot,
    mapper: RowBidiMapper | undefined,
    selected: boolean,
  ): void {
    context.fillStyle = selected ? currentColor : matchColor
    let previous: number | undefined
    let columns: readonly number[] | undefined
    for (const { row, start, end, current } of this.result.spans) {
      if (current !== selected) continue
      if (mapper && previous !== row) columns = visualColumns(mapper, snapshot, row)
      previous = row
      if (!columns) {
        context.fillRect(start, row, end - start, 1)
        continue
      }
      for (let x = start; x < end; x++) context.fillRect(columns[x] ?? x, row, 1, 1)
    }
  }

  private attach(root: HTMLElement): void {
    this.dispose()
    const canvas = root.ownerDocument.createElement('canvas')
    canvas.setAttribute('aria-hidden', 'true')
    canvas.setAttribute('data-ghostty-search', '')
    canvas.style.cssText =
      'position:absolute;pointer-events:none;image-rendering:pixelated;z-index:1'
    root.append(canvas)
    this.canvas = canvas
  }

  dispose(): void {
    this.canvas?.remove()
    this.canvas = undefined
    this.painted = undefined
  }
}
