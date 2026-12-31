import type { DisplayedRows } from '../core/frame-observers.js'
import { GhosttySelectionGesture } from '../core/selection.js'
import type {
  SelectionPoint,
  SelectionPressEvent,
  SelectionDragEvent,
  SelectionGestureUpdate,
} from '../core/selection.js'
import type { GhosttyTerminal } from '../core/terminal.js'
import type { GhosttyRenderState } from '../core/render-state.js'
import type { RenderRow, TerminalSelectionFormatOptions } from '../core/types.js'
import { RowBidiMapper } from './row.js'
import { CellPin } from '../core/cell-pin.js'
import { TerminalSelectionFormat } from '../core/types.js'

function order(a: SelectionPoint, b: SelectionPoint): number {
  return a.y - b.y || a.x - b.x
}

export function selectedRowsFrom(
  rows: readonly RenderRow[],
  selected: ReadonlySet<string>,
): readonly RenderRow[] {
  return rows.map((row) => ({
    ...row,
    packed: undefined,
    cells: row.cells.map((cell) => ({
      ...cell,
      selected:
        selected.has(`${row.y}:${cell.x}`) ||
        (cell.continuation && selected.has(`${row.y}:${cell.x - 1}`)),
    })),
  }))
}

export function capturedRowsReader(
  source: DisplayedRows,
  selected: ReadonlySet<string> | undefined,
  nativeRows: DisplayedRows,
): DisplayedRows {
  if (selected === undefined) return nativeRows
  return Object.freeze<DisplayedRows>({
    readRows: (options) => selectedRowsFrom(source.readRows(options), selected),
  })
}

export class BidiSelectionGesture extends GhosttySelectionGesture {
  private readonly nativeRows: DisplayedRows
  private readonly mapper = new RowBidiMapper()
  private readonly unsubscribeRenderHold: () => void
  private heldSelection?: {
    readonly version: number
    readonly selected: ReadonlySet<string> | undefined
  }
  private mask?: { readonly pins: CellPin[]; readonly rectangle: boolean }
  private gesture?: {
    readonly anchor: SelectionPoint
    readonly pin: CellPin
    readonly kind: 'cells' | 'native'
  }

  constructor(
    private readonly vt: GhosttyTerminal,
    private readonly source: GhosttyRenderState,
  ) {
    super(vt)
    this.nativeRows = Object.freeze<DisplayedRows>({
      readRows: (options) => source.readRows(options),
    })
    this.unsubscribeRenderHold = vt.subscribeRenderHold((held) => {
      if (!held) return
      this.heldSelection = {
        version: source.snapshotVersion,
        selected: this.selectedCells(),
      }
    })
  }

  logical(point: SelectionPoint): SelectionPoint {
    this.source.update()
    const row = this.source.readRows({ rows: new Set([point.y]) }).find((row) => row.y === point.y)
    if (!row) return point
    return { x: this.mapper.getMap(row.cells).visualToLogical[point.x] ?? point.x, y: point.y }
  }

  override press(input: SelectionPressEvent): SelectionGestureUpdate {
    this.clearPins()
    const point = this.logical(input.viewport)
    const update = super.press({ ...input, viewport: point })
    this.clearGesture()
    this.gesture = {
      anchor: { ...input.viewport },
      pin: new CellPin(this.vt, point),
      kind: update.selectionInstalled ? 'native' : 'cells',
    }
    return update
  }

  override drag(input: SelectionDragEvent): SelectionGestureUpdate {
    const update = super.drag({ ...input, viewport: this.logical(input.viewport) })
    return this.updateVisualSelection(input, update)
  }

  override autoscrollTick(input: SelectionDragEvent): SelectionGestureUpdate {
    const update = super.autoscrollTick({ ...input, viewport: this.logical(input.viewport) })
    return this.updateVisualSelection(input, update)
  }

  private updateVisualSelection(
    input: SelectionDragEvent,
    update: SelectionGestureUpdate,
  ): SelectionGestureUpdate {
    const gesture = this.gesture
    if (!gesture || gesture.kind === 'native') return update
    const anchor = gesture.anchor
    const offset = this.vt.scrollbar.offset
    const pinned = gesture.pin.point()
    const projected = { x: anchor.x, y: pinned ? pinned.y - offset : anchor.y }
    const points = this.visualRange(projected, input.viewport, input.rectangle === true)
    const first = Math.min(projected.y, input.viewport.y) + offset
    const last = Math.max(projected.y, input.viewport.y) + offset
    const retained = this.retainHiddenPins(first, last)
    for (const pin of this.mask?.pins ?? []) {
      if (!retained.includes(pin)) pin.dispose()
    }
    const rectangle = input.rectangle === true
    this.mask = {
      pins: retained.concat(points.map((point) => new CellPin(this.vt, point))),
      rectangle,
    }
    const selected = this.points()
    if (selected.length === 0) return update
    const start = { ...selected[0]! }
    const end = { ...selected.at(-1)! }
    if (rectangle) {
      start.x = Math.min(...selected.map((point) => point.x))
      end.x = Math.max(...selected.map((point) => point.x))
    }
    const range = this.installRange(start, end, rectangle)
    return { ...range, autoscroll: update.autoscroll, selectionChanged: true }
  }

  private retainHiddenPins(first: number, last: number): CellPin[] {
    const offset = this.vt.scrollbar.offset
    return (this.mask?.pins ?? []).filter((pin) => {
      const point = pin.point()
      if (!point || point.y < first || point.y > last) return false
      return point.y < offset || point.y >= offset + this.vt.size.rows
    })
  }

  override release(input?: SelectionPoint) {
    const dragged = this.mask !== undefined
    this.clearGesture()
    const update = super.release(input ? this.logical(input) : input)
    return { ...update, dragged: update.dragged || dragged }
  }

  override reset(): void {
    this.clearGesture()
    super.reset()
  }

  override clear(): boolean {
    this.clearPins()
    return super.clear()
  }

  override selectRange(start: SelectionPoint, end: SelectionPoint): SelectionGestureUpdate {
    this.clearPins()
    return super.selectRange(start, end)
  }

  override selectAll(): SelectionGestureUpdate {
    this.clearPins()
    return super.selectAll()
  }

  private selectedCells(): ReadonlySet<string> | undefined {
    if (!this.mask) return undefined
    if (!this.hasSelection) {
      this.clearPins()
      return undefined
    }
    const offset = this.vt.scrollbar.offset
    const selected = new Set<string>()
    for (const pin of this.mask.pins) {
      const point = pin.point()
      if (point) selected.add(`${point.y - offset}:${point.x}`)
    }
    return selected
  }

  private displayedCells(): ReadonlySet<string> | undefined {
    if (this.heldSelection?.version !== this.source.snapshotVersion) this.heldSelection = undefined
    // A released hold still owns these coordinates until the native snapshot advances.
    return this.heldSelection ? this.heldSelection.selected : this.selectedCells()
  }

  selectedRows(rows: readonly RenderRow[]): readonly RenderRow[] {
    const selected = this.displayedCells()
    return selected ? selectedRowsFrom(rows, selected) : rows
  }

  captureDisplayedRows(): DisplayedRows {
    return capturedRowsReader(this.source, this.displayedCells(), this.nativeRows)
  }

  override getSelection(options: TerminalSelectionFormatOptions = {}): string | undefined {
    if (!this.hasSelection) this.clearPins()
    if (!this.mask) return super.getSelection(options)
    const points = this.points()
    if (options.format && options.format !== TerminalSelectionFormat.plain)
      return this.formattedSelection(points, options)
    let text = ''
    let pendingSpaces = 0
    let pendingBreaks = 0
    let previous: SelectionPoint | undefined
    const last = points.at(-1)
    const lastColumn = this.vt.size.columns - 1
    for (const pin of points) {
      // Reflow can leave several pins on the same cell.
      if (previous && order(pin, previous) <= 0) continue
      const range = { start: pin, end: pin, rectangle: this.mask.rectangle }
      let point = pin
      let cell = super.readRangeText(range, {
        trim: false,
        unwrap: pin === last && options.unwrap !== false,
      })
      if (!cell && !range.rectangle && pin.x === lastColumn && pin !== last) {
        // A wide glyph's pin can stay on its wrap spacer. A real gap unwraps to nothing.
        cell = super.readRangeText(range, { trim: false, unwrap: true })
        if (cell) point = { x: 0, y: pin.y + 1 }
      }
      if (previous && this.lineBreak(previous, point, options)) {
        pendingSpaces = 0
        pendingBreaks += 1
      }
      previous = point
      if (!cell) {
        pendingSpaces += 1
        continue
      }
      // Native copy omits trailing grid padding, but written spaces still mark a row.
      text += '\n'.repeat(pendingBreaks)
      pendingBreaks = 0
      if (options.trim !== false && cell.startsWith(' ')) {
        pendingSpaces += 1
        continue
      }
      text += ' '.repeat(pendingSpaces) + cell
      pendingSpaces = 0
    }
    return text
  }

  private formattedSelection(
    points: readonly SelectionPoint[],
    options: TerminalSelectionFormatOptions,
  ): string | undefined {
    const scratch = this.vt.runtime.createTerminal(this.vt.size)
    let selection: GhosttySelectionGesture | undefined
    try {
      selection = new GhosttySelectionGesture(scratch)
      scratch.setScrollbackLimit(undefined)
      scratch.write('\x1b[?2027h')
      this.writeFormattedRuns(scratch, points, options)
      const cursor = scratch.cursor
      const end = {
        x: Math.max(0, cursor.x - Number(!cursor.pendingWrap)),
        y: scratch.scrollbar.offset + cursor.y,
      }
      selection.selectRange({ x: 0, y: 0 }, end)
      return selection.getSelection(options)
    } finally {
      selection?.dispose()
      scratch.dispose()
    }
  }

  private writeFormattedRuns(
    scratch: GhosttyTerminal,
    points: readonly SelectionPoint[],
    options: TerminalSelectionFormatOptions,
  ): void {
    let previous: SelectionPoint | undefined
    for (const run of this.runs(points)) {
      if (previous && this.lineBreak(previous, run.start, options)) scratch.write('\r\n')
      scratch.write(
        super.readRangeText(
          { ...run, rectangle: false },
          { format: TerminalSelectionFormat.vt, trim: false },
        ) ?? '',
      )
      previous = run.end
    }
  }

  private runs(
    points: readonly SelectionPoint[],
  ): { start: SelectionPoint; end: SelectionPoint }[] {
    const runs: { start: SelectionPoint; end: SelectionPoint }[] = []
    for (const point of points) {
      const previous = runs.at(-1)
      if (previous && previous.end.y === point.y && previous.end.x + 1 === point.x) {
        previous.end = point
        continue
      }
      runs.push({ start: point, end: point })
    }
    return runs
  }

  override dispose(): void {
    this.unsubscribeRenderHold()
    this.heldSelection = undefined
    this.clearPins()
    this.clearGesture()
    super.dispose()
  }

  private lineBreak(
    previous: SelectionPoint,
    point: SelectionPoint,
    options: TerminalSelectionFormatOptions,
  ): boolean {
    if (previous.y === point.y) return false
    if (options.unwrap === false || this.mask?.rectangle) return true
    return this.vt.readLines(previous.y, point.y).some((line) => !line.wrapped)
  }

  private clearGesture(): void {
    this.gesture?.pin.dispose()
    this.gesture = undefined
  }

  private points(): SelectionPoint[] {
    const points =
      this.mask?.pins.flatMap((pin) => {
        const point = pin.point()
        return point ? [point] : []
      }) ?? []
    points.sort(order)
    return points
  }

  private clearPins(): void {
    for (const pin of this.mask?.pins ?? []) pin.dispose()
    this.mask = undefined
  }

  private visualRange(
    anchor: SelectionPoint,
    end: SelectionPoint,
    rectangle: boolean,
  ): SelectionPoint[] {
    const first = order(anchor, end) <= 0 ? anchor : end
    const last = first === anchor ? end : anchor
    this.source.update()
    const rows = this.source.readRows()
    const points = rows.flatMap((row) => {
      if (row.y < first.y || row.y > last.y) return []
      const start = row.y === first.y ? first.x : 0
      const finish = row.y === last.y ? last.x : row.cells.length - 1
      const left = rectangle ? Math.min(anchor.x, end.x) : start
      const right = rectangle ? Math.max(anchor.x, end.x) : finish
      return this.mapper
        .getMap(row.cells)
        .visualToLogical.slice(left, right + 1)
        .map((x) => (row.cells[x]!.continuation ? Math.max(0, x - 1) : x))
        .filter((x, index, columns) => columns.indexOf(x) === index)
        .map((x) => ({ x, y: row.y }))
    })
    points.sort(order)
    return points
  }
}
