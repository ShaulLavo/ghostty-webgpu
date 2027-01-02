import type { RowBidiMapper } from '../../bidi/row.js'
import type { SelectionPoint } from '../../core/selection.js'
import { staleSelection, type SelectionIdentity } from '../../term/selection-history.js'
import type { LocalTerminalExecution } from '../execution-local.js'
import type { WorkerTerminalExecution } from '../../worker/execution.js'
import { projectPointerPosition, type CommittedPointerLayout } from '../pointer.js'
import type { TerminalTouchMenu } from './menu.js'

type HandleExecution = 'submittedFrame' | 'textFrame' | 'selectionIdentity' | 'selectionGesture'
export interface HandleSource {
  readonly execution:
    | Pick<LocalTerminalExecution, HandleExecution>
    | Pick<WorkerTerminalExecution, HandleExecution>
  readonly bidi?: RowBidiMapper
  layout(): CommittedPointerLayout | undefined
  onError(cause: unknown, operation: string): void
}

const End = { start: 'start', end: 'end' } as const
type End = (typeof End)[keyof typeof End]
const opposite = { start: End.end, end: End.start } as const
const radius = 22

function geometry(source: HandleSource) {
  const { submittedFrame: frame, selectionIdentity: identity } = source.execution
  const layout = source.layout()
  if (!frame?.selection || !layout || !identity || frame.selection.rectangle) return
  const { selection, grid } = frame
  const { physical, canvas } = layout
  const bounds = canvas.getBoundingClientRect()
  if (!bounds.width || !bounds.height) return
  const sx = bounds.width / physical.screenWidth
  const sy = bounds.height / physical.screenHeight
  const offset = frame.scrollbar.offset
  const committed = layout
  const rowAt = (y: number) => source.execution.textFrame()?.rows.find((row) => row.y === y)
  function endpoint(end: End) {
    const cell = selection[end]
    const y = cell.y - offset
    if (y < 0 || y >= grid.rows) return
    const row = rowAt(y)
    const map = row && source.bidi?.textMap(row)
    let x = cell.x
    if (end === End.end && row?.continuations[x + 1]) x++
    if (end === End.start && row?.continuations[x]) x--
    x = map?.logicalToVisual[x] ?? x
    const width = physical.deviceCellWidth * sx
    const height = physical.deviceCellHeight * sy
    const left = bounds.left + physical.paddingLeft * sx + x * width
    const top = bounds.top + physical.paddingTop * sy + y * height
    return { left, top, width, height }
  }
  function point(clientX: number, clientY: number) {
    const { x, y } = projectPointerPosition({ clientX, clientY }, committed).selection.viewport
    const row = rowAt(y)
    const logical = row && source.bidi?.textMap(row).visualToLogical[x]
    return { x: logical ?? x, y: y + offset }
  }
  return { endpoint, point, identity, selection: frame.selection }
}

type Geometry = NonNullable<ReturnType<typeof geometry>>
type Cell = NonNullable<ReturnType<Geometry['endpoint']>>

function grip(menu: TerminalTouchMenu, end: End) {
  const target = menu.element.ownerDocument.createElement('div')
  target.className = 'ghostty-webgpu-selection-handle'
  target.setAttribute('aria-hidden', 'true')
  target.style.cssText =
    'position:absolute;touch-action:none;visibility:visible;cursor:grab;color:Highlight;display:none'
  const stem = target.ownerDocument.createElement('div')
  stem.style.cssText =
    'position:absolute;left:50%;width:2px;transform:translateX(-50%);background:currentColor;pointer-events:none'
  const dot = target.ownerDocument.createElement('div')
  dot.style.cssText =
    'position:absolute;left:50%;transform:translateX(-50%);width:12px;height:12px;border-radius:50%;background:currentColor'
  const start = end === End.start
  dot.style.top = start ? '-11px' : 'calc(100% - 1px)'
  stem.append(dot)
  target.append(stem)
  menu.element.append(target)
  function place(cell: Cell | undefined, origin: DOMRect, zoom: number) {
    target.style.display = cell ? 'block' : 'none'
    if (!cell) return
    const x = cell.left + (start ? 0 : cell.width)
    const top = target.ownerDocument.defaultView?.visualViewport?.offsetTop ?? 0
    const y = Math.max(top + radius, cell.top + (start ? -radius : cell.height + radius))
    const size = (radius * 2) / zoom
    target.style.width = target.style.height = size + 'px'
    target.style.left = (x - origin.left - radius) / zoom - menu.element.clientLeft + 'px'
    target.style.top = (y - origin.top - radius) / zoom - menu.element.clientTop + 'px'
    stem.style.top = (cell.top - y + radius) / zoom + 'px'
    stem.style.height = cell.height / zoom + 'px'
  }
  return { target, place }
}

function isStale(cause: unknown) {
  if (!(cause instanceof Error)) return false
  if ('operation' in cause && cause.operation === staleSelection) return true
  if (!('internal' in cause)) return false
  const { internal } = cause
  return (
    internal &&
    typeof internal === 'object' &&
    'causeOperation' in internal &&
    internal.causeOperation === staleSelection
  )
}

interface Drag {
  readonly pointerId: number
  identity: SelectionIdentity
  readonly dx: number
  readonly dy: number
  fixed: End
  anchor: SelectionPoint
  last: SelectionPoint
  event: PointerEvent
  pending: boolean
  retry?: number
  lifted: boolean
}

export function mountHandles(
  menu: TerminalTouchMenu,
  source: HandleSource,
  reposition: (event: PointerEvent) => number,
  initialZoom: number,
) {
  const { element, signal, dismiss } = menu
  const grips = { start: grip(menu, End.start), end: grip(menu, End.end) }
  let zoom = initialZoom
  let drag: Drag | undefined
  let shown = false
  element.style.overflow = 'visible'

  function refresh() {
    const grid = geometry(source)
    if (!grid) {
      if (shown) dismiss()
      return
    }
    shown = true
    const bounds = element.getBoundingClientRect()
    grips.start.place(grid.endpoint(End.start), bounds, zoom)
    grips.end.place(grid.endpoint(End.end), bounds, zoom)
    if (drag?.retry !== undefined && drag.retry !== grid.identity.revision) move(drag.event)
  }

  function begin(event: PointerEvent, end: End) {
    if (!event.isPrimary || drag) return
    const grid = geometry(source)
    const cell = grid?.endpoint(end)
    if (!grid || !cell) return dismiss()
    event.preventDefault()
    const target = grips[end].target
    try {
      target.setPointerCapture(event.pointerId)
    } catch {
      // Untrusted PointerEvents have no active capture in browser tests.
      if (event.isTrusted) return dismiss()
    }
    element.style.visibility = 'hidden'
    drag = {
      pointerId: event.pointerId,
      identity: grid.identity,
      event,
      pending: false,
      lifted: false,
      dx: cell.left + cell.width / 2 - event.clientX,
      dy: cell.top + cell.height / 2 - event.clientY,
      anchor: grid.selection[opposite[end]],
      fixed: opposite[end],
      last: grid.selection[end],
    }
  }

  function settle(current: Drag) {
    if (
      drag !== current ||
      current.pending ||
      !current.lifted ||
      current.retry !== undefined ||
      signal.aborted
    )
      return
    drag = undefined
    element.style.visibility = ''
    zoom = reposition(current.event)
    refresh()
  }

  function move(event: PointerEvent) {
    const current = drag
    if (!current || current.pointerId !== event.pointerId || signal.aborted) return
    current.event = event
    current.lifted = event.type === 'pointerup'
    if (current.pending) return
    const grid = geometry(source)
    if (
      !grid ||
      grid.identity.layout !== current.identity.layout ||
      grid.identity.generation !== current.identity.generation
    )
      return dismiss()
    const cell = grid.point(event.clientX + current.dx, event.clientY + current.dy)
    if (current.retry === grid.identity.revision) return
    // A submitted selection can move with output, including when history is pruned.
    if (current.retry !== undefined || grid.identity.revision !== current.identity.revision) {
      current.anchor = grid.selection[current.fixed]
      current.identity = grid.identity
    }
    if (current.retry === undefined && cell.x === current.last.x && cell.y === current.last.y)
      return settle(current)
    current.retry = undefined
    current.last = cell
    const { anchor } = current
    const before = (cell.y - anchor.y || cell.x - anchor.x) < 0
    void apply(current, before ? End.end : End.start)
  }

  async function apply(current: Drag, fixed: End) {
    const { anchor, last, identity, event } = current
    current.pending = true
    try {
      const start = fixed === End.start ? anchor : last
      const end = fixed === End.end ? anchor : last
      await source.execution.selectionGesture.selectRange(start, end, identity)
      if (signal.aborted || drag !== current) return
      // Ordered endpoints swap only when the crossing actually reached the session.
      current.fixed = fixed
      current.pending = false
      if (current.event !== event) return move(current.event)
      settle(current)
    } catch (cause) {
      if (signal.aborted || drag !== current) return
      current.pending = false
      if (isStale(cause)) {
        current.retry = identity.revision
        refresh()
        return
      }
      dismiss()
      source.onError(cause, 'selection.adjust')
    }
  }

  function cancel(event: PointerEvent) {
    if (drag?.pointerId === event.pointerId && !drag.lifted) dismiss()
  }
  for (const end of Object.values(End)) {
    const { target } = grips[end]
    target.addEventListener('pointerdown', (event) => begin(event, end), { signal })
    target.addEventListener('pointermove', move, { signal })
    target.addEventListener('pointerup', move, { signal })
    target.addEventListener('pointercancel', cancel, { signal })
    target.addEventListener('lostpointercapture', cancel, { signal })
  }
  refresh()
  return refresh
}
