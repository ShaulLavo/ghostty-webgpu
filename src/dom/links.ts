import { isTouch } from './touch/gesture.js'
import type { RowBidiMapper } from '../bidi/row.js'
import type { RendererTextFrameSnapshot, RendererTextFrameRow } from '../render/shared/types.js'
import type {
  LinkDiscoveryCell,
  LinkDiscoveryHit,
  LinkHit,
  LinkResolution,
  LinkViewportRange,
} from '../term/links.js'
import type { TerminalLinkRequest } from '../term/types.js'
import {
  linkCellsForRow,
  linkProjectionEquals,
  type LinkProjection,
} from '../term/link-snapshot.js'
import {
  projectPointerPosition,
  type CommittedPointerLayout,
  physicalPointInsideGrid,
} from './pointer.js'

export interface DomLinkSession {
  activateLink(resolution: LinkResolution<Event>, event: Event): boolean | Promise<boolean>
  canActivateLink(hit?: LinkHit<Event>): boolean
  cancelLinkResolution?(): void
  findNextLink(cells: readonly FrameLinkCell[]): Promise<LinkDiscoveryHit<Event> | undefined>
  isLinkCurrent(resolution: LinkResolution<Event>): boolean | Promise<boolean>
  resolveLink(request: TerminalLinkRequest): LinkResolution<Event> | Promise<LinkResolution<Event>>
}

export interface DomLinkControllerOptions {
  readonly bidiMapper?: RowBidiMapper
  readonly activationModifier?: (event: MouseEvent) => boolean
  readonly canvas: HTMLCanvasElement
  readonly getFrame?: () => RendererTextFrameSnapshot | undefined
  readonly getLayout: () => CommittedPointerLayout | undefined
  readonly getProjection?: () => LinkProjection | undefined
  readonly isTouchTap?: (event: PointerEvent) => boolean
  readonly onActivationChange?: (active: boolean) => void
  readonly onError?: (cause: unknown, operation: string) => void
  readonly onHitChange?: (hit: LinkHit<Event> | undefined) => void
  readonly root: HTMLElement
  readonly session: DomLinkSession
  readonly signal?: AbortSignal
}

export interface DomLinkController {
  readonly needsFrame: boolean
  readonly currentHit: LinkHit<Event> | undefined
  readonly hasActivePointerActivation: boolean
  readonly hasPendingResolution: boolean
  readonly pendingTouchLink: Promise<boolean> | undefined
  dispose(): void
  focusNextLink(): Promise<boolean>
  invalidate(): void
  rebindCanvas(canvas: HTMLCanvasElement): void
  touchHit(pointerId: number): LinkHit<Event> | undefined
  updateFrame(snapshot: RendererTextFrameSnapshot): void
}

interface PointerPoint {
  readonly clientX: number
  readonly clientY: number
}

interface CursorDeclaration {
  readonly priority: string
  readonly value: string
}

interface LinkScope {
  readonly generation: number
  readonly projection: LinkProjection | undefined
}

interface LinkQuery {
  readonly column: number
  readonly frameRevision: number
  readonly projection: LinkProjection | undefined
  readonly row: number
}

interface ResolvedCell {
  readonly column: number
  readonly row: number
}

export interface FrameLinkCell extends LinkDiscoveryCell {
  readonly frameRow: RendererTextFrameRow
}

interface PointerLinkActivation {
  readonly activationAllowed: boolean
  readonly touch: boolean
  readonly pointerId: number
  readonly sequence: number
  readonly frameRevision: number
  readonly projection: LinkProjection | undefined
  target: PointerLinkTarget | Promise<PointerLinkTarget | undefined>
}

interface PointerLinkTarget {
  readonly hit: LinkHit<Event>
  readonly resolution?: LinkResolution<Event>
}

function linkTarget(resolution: LinkResolution<Event>): PointerLinkTarget | undefined {
  return resolution.hit ? { hit: resolution.hit, resolution } : undefined
}

function isApplePlatform(view: Window): boolean {
  return /^(Mac|iPhone|iPad|iPod)/iu.test(view.navigator.platform)
}

function defaultActivationModifier(view: Window, event: MouseEvent): boolean {
  if (isApplePlatform(view)) return event.metaKey
  return event.ctrlKey
}

function queryEquals(left: LinkQuery | undefined, right: LinkQuery): boolean {
  if (!left) return false
  return (
    left.column === right.column &&
    left.frameRevision === right.frameRevision &&
    left.row === right.row &&
    (left.projection === right.projection ||
      linkProjectionEquals(left.projection, right.projection))
  )
}

function frameRow(
  snapshot: RendererTextFrameSnapshot,
  row: number,
): RendererTextFrameRow | undefined {
  return snapshot.rows.find((candidate) => candidate.y === row)
}

function ownedLinkFrame(snapshot: RendererTextFrameSnapshot): RendererTextFrameSnapshot {
  return Object.freeze({
    cursor: snapshot.cursor,
    paintedCursor: snapshot.paintedCursor,
    rows: snapshot.rows,
  })
}

function frameContentEquals(
  left: RendererTextFrameSnapshot | undefined,
  right: RendererTextFrameSnapshot,
): boolean {
  if (!left || left.rows.length !== right.rows.length) return false
  for (let rowIndex = 0; rowIndex < left.rows.length; rowIndex += 1) {
    const leftRow = left.rows[rowIndex]!
    const rightRow = right.rows[rowIndex]!
    if (leftRow === rightRow) continue
    if (leftRow.text !== rightRow.text) return false
    if (leftRow.y !== rightRow.y || leftRow.cells.length !== rightRow.cells.length) return false
    for (let column = 0; column < leftRow.cells.length; column += 1) {
      if (leftRow.cells[column] !== rightRow.cells[column]) return false
      if (leftRow.continuations[column] !== rightRow.continuations[column]) return false
    }
  }
  return true
}

function frameCells(snapshot: RendererTextFrameSnapshot): readonly FrameLinkCell[] {
  const result: FrameLinkCell[] = []
  const rows = snapshot.rows.toSorted((left, right) => left.y - right.y)
  for (const row of rows) {
    for (let column = 0; column < row.cells.length; column += 1) {
      if (row.continuations[column]) continue
      result.push({ column, frameRow: row, row: row.y })
    }
  }
  return result
}

function discoveryStart(cells: readonly FrameLinkCell[], hit: LinkHit<Event> | undefined): number {
  if (!hit) return 0
  const last = hit.viewportRanges?.at(-1) ?? { row: hit.row, end: hit.range.end }
  const index = cells.findIndex(
    (cell) => cell.row > last.row || (cell.row === last.row && cell.column > last.end),
  )
  if (index >= 0) return index
  return 0
}

function orderedDiscoveryCells(
  snapshot: RendererTextFrameSnapshot,
  currentHit: LinkHit<Event> | undefined,
): readonly FrameLinkCell[] {
  const cells = frameCells(snapshot)
  const start = discoveryStart(cells, currentHit)
  return Object.freeze(cells.slice(start).concat(cells.slice(0, start)))
}

function cellInsideHit(cell: ResolvedCell, hit: LinkHit<Event>): boolean {
  if (hit.viewportRanges)
    return hit.viewportRanges.some(
      (range) => range.row === cell.row && cell.column >= range.start && cell.column <= range.end,
    )
  if (cell.row !== hit.row) return false
  return cell.column >= hit.range.start && cell.column <= hit.range.end
}

function sameUriHit(left: LinkHit<Event> | undefined, right: LinkHit<Event> | undefined): boolean {
  if (!left || !right || left.source === 'provider' || right.source === 'provider') return false
  return (
    left.source === right.source &&
    left.row === right.row &&
    left.text === right.text &&
    left.range.start === right.range.start &&
    left.range.end === right.range.end &&
    left.uri === right.uri
  )
}

function accessibleHitLabel(hit: LinkHit<Event>): string {
  if (hit.text.length > 0) return hit.text
  if (hit.source !== 'provider') return hit.uri
  return 'Terminal link'
}

function applyOverlayStyles(overlay: HTMLElement): void {
  overlay.style.borderBottom = '1px solid currentColor'
  overlay.style.boxSizing = 'border-box'
  overlay.style.pointerEvents = 'none'
  overlay.style.position = 'absolute'
  overlay.style.zIndex = '1'
}

class BrowserLinkController implements DomLinkController {
  private activation?: PointerLinkActivation
  private activationActive = false
  private activationSequence = 0
  private touchRelease?: PointerLinkActivation
  private claimedClick?: PointerLinkActivation
  private claimedClickTimer?: number
  private pointerSequence?: number
  private readonly abortController = new AbortController()
  private canvas: HTMLCanvasElement
  private canvasAbortController = new AbortController()
  private currentResolution?: LinkResolution<Event>
  private currentScope?: LinkScope
  private disposed = false
  private displayedHit?: {
    readonly hit: LinkHit<Event>
    readonly projection: LinkProjection | undefined
  }
  private frameRevision = 0
  private frameSnapshot?: RendererTextFrameSnapshot
  private frameProjection?: LinkProjection
  private generation = 0
  private knownMiss?: LinkQuery
  private lastPoint?: PointerPoint
  private lastQuery?: LinkQuery
  private readonly overlay: HTMLDivElement
  private pendingGeneration?: number
  private readonly pointerFrameWaiters = new Set<() => void>()
  private replacedCursor?: CursorDeclaration
  private readonly view: Window

  constructor(private readonly options: DomLinkControllerOptions) {
    const view = options.canvas.ownerDocument.defaultView
    if (!view) throw new TypeError('canvas must belong to a document with a window')
    if (options.root.ownerDocument !== options.canvas.ownerDocument) {
      throw new TypeError('root and canvas must belong to the same document')
    }
    this.canvas = options.canvas
    this.view = view
    this.overlay = options.canvas.ownerDocument.createElement('div')
    this.overlay.className = 'ghostty-webgpu-link'
    this.overlay.setAttribute('role', 'link')
    this.overlay.tabIndex = 0
    applyOverlayStyles(this.overlay)
    this.attach()
  }

  get needsFrame(): boolean {
    return (
      this.lastPoint !== undefined ||
      this.pointerSequence !== undefined ||
      this.pendingGeneration !== undefined ||
      this.canvas.ownerDocument.activeElement === this.overlay
    )
  }

  get currentHit(): LinkHit<Event> | undefined {
    return this.currentResolution?.hit
  }

  get hasActivePointerActivation(): boolean {
    return (
      this.activation !== undefined ||
      this.claimedClick !== undefined ||
      this.pointerSequence !== undefined
    )
  }

  get hasPendingResolution(): boolean {
    if (this.pendingGeneration !== undefined) return true
    if (this.activation?.touch) return this.activation.target instanceof Promise
    return this.pointerSequence !== undefined
  }

  get pendingTouchLink(): Promise<boolean> | undefined {
    const claimed = this.touchRelease
    if (!claimed?.touch || !(claimed.target instanceof Promise)) return undefined
    return claimed.target.then(
      (target) => claimed.sequence !== this.activationSequence || this.canActivateTouch(target),
    )
  }

  touchHit(pointerId: number): LinkHit<Event> | undefined {
    const active = this.activation
    if (!active?.touch || active.pointerId !== pointerId) return undefined
    // Focusing may repaint the cursor between pointerdown and hold without changing any cells.
    const sameContent = this.options.getProjection
      ? linkProjectionEquals(active.projection, this.readProjection())
      : active.frameRevision === this.frameRevision
    if (!sameContent) return undefined
    const { target } = active
    if (target instanceof Promise || !target.resolution) return undefined
    const current = this.options.session.isLinkCurrent(target.resolution)
    if (current instanceof Promise) {
      void current.catch((cause: unknown) => this.pointerTargetError(cause))
      return undefined
    }
    return current ? target.hit : undefined
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.advanceGeneration()
    this.pendingGeneration = undefined
    this.clearClaimedClickTimer()
    this.finishActivationGesture()
    this.canvasAbortController.abort()
    this.abortController.abort()
    this.clearVisibleHit()
    this.lastPoint = undefined
    this.frameSnapshot = undefined
    this.displayedHit = undefined
  }

  rebindCanvas(canvas: HTMLCanvasElement): void {
    if (this.disposed || canvas === this.canvas) return
    if (canvas.ownerDocument !== this.options.root.ownerDocument) {
      throw new TypeError('root and canvas must belong to the same document')
    }
    const cursor = this.replacedCursor
    this.restoreCanvasCursor()
    this.canvasAbortController.abort()
    this.canvasAbortController = new AbortController()
    this.canvas = canvas
    this.attachCanvas()
    if (cursor) {
      const style = this.canvas.style
      if (
        style.getPropertyValue('cursor') === 'pointer' &&
        style.getPropertyPriority('cursor') === 'important'
      ) {
        style.setProperty('cursor', cursor.value, cursor.priority)
      }
    }
    if (this.currentResolution?.hit) this.applyCanvasCursor()
  }

  invalidate(): void {
    if (this.disposed) return
    this.frameRevision += 1
    this.advanceGeneration()
    this.pendingGeneration = undefined
    this.lastQuery = undefined
    this.frameSnapshot = undefined
    this.clearVisibleHit()
  }

  updateFrame(snapshot: RendererTextFrameSnapshot): void {
    if (this.disposed) return
    const frame = ownedLinkFrame(snapshot)
    this.notifyPointerFrame()
    if (this.preserveEquivalentFrame(frame)) return
    this.frameRevision += 1
    this.advanceGeneration()
    this.pendingGeneration = undefined
    this.lastQuery = undefined
    this.frameSnapshot = frame
    this.frameProjection = this.readProjection()
    this.clearVisibleHit()
    if (this.lastPoint) this.requestResolution(this.lastPoint)
  }

  async focusNextLink(): Promise<boolean> {
    this.finishActivationGesture()
    const snapshot = this.readFrame()
    if (this.disposed || !snapshot) return false
    const cells = orderedDiscoveryCells(snapshot, this.currentHit)
    if (cells.length === 0) return false
    const scope = this.beginResolution()
    this.lastPoint = undefined
    this.lastQuery = undefined
    this.clearVisibleHit()
    if (!this.isScopeCurrent(scope)) {
      this.finishResolution(scope)
      return false
    }
    try {
      const found = await this.options.session.findNextLink(cells)
      if (!this.isScopeCurrent(scope) || !found) {
        this.finishResolution(scope)
        return false
      }
      const current = await this.options.session.isLinkCurrent(found.resolution)
      if (!this.finishResolution(scope) || !current) return false
      return this.focusHit(found.cell, found.resolution, scope)
    } catch (cause) {
      if (!this.finishResolution(scope)) return false
      this.options.onError?.(cause, 'resolve')
      return false
    }
  }

  private focusHit(
    cell: ResolvedCell,
    resolution: LinkResolution<Event>,
    scope: LinkScope,
  ): boolean {
    this.commitHit(cell, resolution, scope)
    if (!this.isScopeCurrent(scope) || this.currentResolution !== resolution) return false
    this.overlay.focus({ preventScroll: true })
    return true
  }

  private attach(): void {
    const signal = this.abortController.signal
    this.attachCanvas()
    this.view.addEventListener('blur', this.handleWindowBlur, { signal })
    this.overlay.addEventListener('keydown', this.handleOverlayKeyDown, { signal })
    this.options.signal?.addEventListener('abort', this.handleAbort, { once: true, signal })
    if (this.options.signal?.aborted) this.dispose()
  }

  private attachCanvas(): void {
    const signal = this.canvasAbortController.signal
    this.canvas.addEventListener('pointerdown', this.handleActivationPointerDown, {
      capture: true,
      signal,
    })
    this.canvas.addEventListener('pointermove', this.handleActivationPointerMove, {
      capture: true,
      signal,
    })
    this.canvas.addEventListener('pointerup', this.handleActivationPointerUp, {
      capture: true,
      signal,
    })
    this.canvas.addEventListener('pointercancel', this.handleActivationPointerCancel, {
      capture: true,
      signal,
    })
    this.canvas.addEventListener('lostpointercapture', this.handleLostPointerCapture, {
      signal,
    })
    this.canvas.addEventListener('pointermove', this.handlePointerMove, { signal })
    this.canvas.addEventListener('pointerup', this.handleTouchEnd, { signal })
    this.canvas.addEventListener('pointerleave', this.handlePointerLeave, { signal })
    this.canvas.addEventListener('click', this.handleClick, { capture: true, signal })
  }

  private readonly handleAbort = (): void => {
    this.dispose()
  }

  private readonly handleActivationPointerCancel = (event: PointerEvent): void => {
    if (event.pointerId !== this.activation?.pointerId) return
    if (!isTouch(event)) this.consumeActivationEvent(event)
    this.finishActivationGesture()
  }

  private readonly handleActivationPointerDown = (event: PointerEvent): void => {
    this.claimedClick = undefined
    this.touchRelease = undefined
    this.activationSequence += 1
    this.finishActivationGesture()
    const touch = isTouch(event)
    if (event.button !== 0 || (touch && !event.isPrimary)) return
    const activationAllowed =
      this.options.activationModifier?.(event) ??
      (touch || defaultActivationModifier(this.view, event))
    if (!touch && !activationAllowed) return
    const cell = this.cellAt(event)
    const currentProjection = this.readProjection()
    const displayed = touch ? undefined : this.displayedHit
    const projection = currentProjection ?? displayed?.projection
    if (!cell || (this.options.getProjection && !projection)) return
    // Like xterm.js and native Ghostty, a modified click on plain text stays an ordinary click.
    if (this.isKnownMiss(cell)) return
    if (
      !currentProjection &&
      this.options.getProjection &&
      (!displayed || !cellInsideHit(cell, displayed.hit))
    )
      return
    const sequence = this.activationSequence
    const target = this.initialPointerTarget(cell, displayed?.hit)
    if (!target || this.disposed || sequence !== this.activationSequence) return
    if (!touch && !this.captureActivationPointer(event.pointerId)) return
    this.pointerSequence = sequence
    this.activation = {
      activationAllowed,
      touch,
      pointerId: event.pointerId,
      sequence,
      frameRevision: this.frameRevision,
      projection,
      target,
    }
    if (target instanceof Promise) {
      void target.then((resolved) => {
        if (this.activation?.sequence !== sequence) return
        if (!resolved) return this.finishActivationGesture()
        this.activation.target = resolved
      })
    }
    this.syncActivationState()
    if (!touch) this.consumeActivationEvent(event)
  }

  private readonly handleActivationPointerMove = (event: PointerEvent): void => {
    if (isTouch(event)) return
    if (event.pointerId !== this.activation?.pointerId) return
    this.lastPoint = { clientX: event.clientX, clientY: event.clientY }
    this.consumeActivationEvent(event)
  }

  private readonly handleActivationPointerUp = (event: PointerEvent): void => {
    if (event.pointerId !== this.activation?.pointerId) return
    const claimed = this.activation
    if (claimed.touch && !this.options.isTouchTap?.(event)) return
    if (claimed.touch && !this.claimsTouchTap(claimed)) return this.finishActivationGesture()
    if (claimed.touch) {
      // Safari can skip the compatibility click entirely after touch capture.
      this.lastPoint = undefined
      this.touchRelease = claimed
      if (!(claimed.target instanceof Promise)) event.preventDefault()
      this.finishActivationGesture(true)
      void this.activatePointer(claimed, event)
      return
    }
    this.lastPoint = { clientX: event.clientX, clientY: event.clientY }
    this.claimedClick = claimed
    this.consumeActivationEvent(event)
    this.finishActivationGesture(true)
    this.scheduleClaimedClickExpiry(claimed)
  }

  private claimsTouchTap(activation: PointerLinkActivation): boolean {
    if (!activation.activationAllowed) return false
    if (activation.target instanceof Promise) return this.options.session.canActivateLink()
    return this.canActivateTouch(activation.target)
  }

  private canActivateTouch(target: PointerLinkTarget | undefined): boolean {
    return target !== undefined && this.options.session.canActivateLink(target.hit)
  }

  private readonly handleTouchEnd = (event: PointerEvent): void => {
    // The pointer router can recognize an overdue hold during pointerup itself.
    if (this.activation?.touch && this.activation.pointerId === event.pointerId)
      this.finishActivationGesture()
  }

  private readonly handleLostPointerCapture = (event: PointerEvent): void => {
    if (event.pointerId !== this.activation?.pointerId) return
    this.finishActivationGesture()
  }

  private readonly handleWindowBlur = (): void => {
    this.claimedClick = undefined
    this.touchRelease = undefined
    this.activationSequence += 1
    this.finishActivationGesture()
  }

  private readonly handleClick = (event: MouseEvent): void => {
    const claimed = this.claimedClick
    this.clearClaimedClickTimer()
    this.claimedClick = undefined
    if (!claimed) {
      this.syncActivationState()
      return
    }
    this.consumeActivationEvent(event)
    void this.activatePointer(claimed, event)
  }

  private readonly handleOverlayKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'Enter' && event.key !== ' ') return
    const resolution = this.currentResolution
    if (!resolution?.hit || !this.currentScope || !this.isScopeCurrent(this.currentScope)) return
    event.preventDefault()
    this.activate(resolution, event)
  }

  private readonly handlePointerLeave = (): void => {
    if (this.activation !== undefined) return
    if (this.canvas.ownerDocument.activeElement === this.overlay) return
    // A claimed click survives leaving: touch fires pointerleave before click.
    this.displayedHit = undefined
    this.lastPoint = undefined
    this.lastQuery = undefined
    this.advanceGeneration()
    this.pendingGeneration = undefined
    this.clearVisibleHit()
  }

  private readonly handlePointerMove = (event: PointerEvent): void => {
    if (isTouch(event)) {
      if (this.activation?.pointerId === event.pointerId && !this.options.isTouchTap?.(event))
        this.finishActivationGesture()
      return
    }
    // Click follows pointerup in the same task; a later move means it never arrived.
    if (this.claimedClick) this.finishActivationGesture()
    const point = { clientX: event.clientX, clientY: event.clientY }
    this.lastPoint = point
    this.requestResolution(point)
  }

  private activate(resolution: LinkResolution<Event>, event: Event): void {
    const scope = this.currentScope
    if (!scope) return
    void this.activateCurrent(resolution, event, scope)
  }

  private async activateCurrent(
    resolution: LinkResolution<Event>,
    event: Event,
    scope: LinkScope,
  ): Promise<void> {
    try {
      const currency = this.options.session.isLinkCurrent(resolution)
      const current = currency instanceof Promise ? await currency : currency
      if (!current || !this.isScopeCurrent(scope) || this.currentResolution !== resolution) return
      await this.options.session.activateLink(resolution, event)
    } catch (cause) {
      if (!this.isScopeCurrent(scope)) return
      this.options.onError?.(cause, 'activate')
    }
  }

  private pointerTarget(cell: ResolvedCell): PointerLinkActivation['target'] | undefined {
    try {
      const snapshot = this.options.getFrame ? this.options.getFrame() : this.readFrame()
      const row = snapshot && frameRow(snapshot, cell.row)
      if (!row) return undefined
      const resolution = this.options.session.resolveLink({
        ...cell,
        line: linkCellsForRow(row),
      })
      if (resolution instanceof Promise)
        return resolution.then(linkTarget, (cause: unknown) => this.pointerTargetError(cause))
      return linkTarget(resolution)
    } catch (cause) {
      return this.pointerTargetError(cause)
    }
  }

  private pointerTargetError(cause: unknown): undefined {
    if (!this.disposed) this.options.onError?.(cause, 'resolve')
    return undefined
  }

  private pointerCurrent(
    activation: PointerLinkActivation,
    event: MouseEvent,
    hit: LinkHit<Event>,
  ): boolean {
    if (this.disposed || activation.sequence !== this.activationSequence) return false
    const cell = this.cellAt(event)
    if (!cell || !cellInsideHit(cell, hit)) return false
    if (!this.options.getProjection) return true
    const projection = this.readProjection()
    return (
      projection !== undefined &&
      projection.generation === activation.projection?.generation &&
      projection.layout === activation.projection?.layout
    )
  }

  private initialPointerTarget(
    cell: ResolvedCell,
    displayed: LinkHit<Event> | undefined,
  ): PointerLinkActivation['target'] | undefined {
    const resolution = this.currentResolution
    const scope = this.currentScope
    if (
      resolution?.hit &&
      scope &&
      this.isScopeCurrent(scope) &&
      cellInsideHit(cell, resolution.hit)
    )
      return { hit: resolution.hit, resolution }
    if (displayed && displayed.source !== 'provider' && cellInsideHit(cell, displayed))
      return { hit: displayed }
    return this.pointerTarget(cell)
  }

  private sameFrame(activation: PointerLinkActivation): boolean {
    if (activation.frameRevision !== this.frameRevision) return false
    return (
      !this.options.getProjection ||
      linkProjectionEquals(activation.projection, this.readProjection())
    )
  }

  private revalidatePointerTarget(
    activation: PointerLinkActivation,
    original: PointerLinkTarget,
    cell: ResolvedCell,
  ): LinkResolution<Event> | Promise<LinkResolution<Event> | undefined> | undefined {
    if (original.resolution && this.sameFrame(activation)) return original.resolution
    if (original.hit.source === 'provider') return undefined
    const match = (current: PointerLinkTarget | undefined) =>
      sameUriHit(original.hit, current?.hit) ? current?.resolution : undefined
    const target = this.pointerTarget(cell)
    return target instanceof Promise ? target.then(match) : match(target)
  }

  private async activatePointer(
    activation: PointerLinkActivation,
    event: MouseEvent,
  ): Promise<void> {
    try {
      const target = activation.target
      const original = target instanceof Promise ? await target : target
      if (!original || (activation.touch && !this.canActivateTouch(original))) return
      if (this.options.getProjection && !this.readProjection()) await this.waitForPointerFrame()
      if (!this.pointerCurrent(activation, event, original.hit)) return
      const projection = this.readProjection()
      const cell = this.cellAt(event)
      if (!cell) return
      const revalidated = this.revalidatePointerTarget(activation, original, cell)
      const current = revalidated instanceof Promise ? await revalidated : revalidated
      if (!current) return
      const currency = this.options.session.isLinkCurrent(current)
      const live = currency instanceof Promise ? await currency : currency
      if (!live || !this.pointerCurrent(activation, event, original.hit)) return
      if (this.options.getProjection && !linkProjectionEquals(projection, this.readProjection()))
        return
      const opened = this.options.session.activateLink(current, event)
      // The session checks currency synchronously; a slow host opener must not freeze hover.
      this.releasePointerActivation(activation)
      await opened
    } catch (cause) {
      if (!this.disposed) this.options.onError?.(cause, 'activate')
    } finally {
      this.releasePointerActivation(activation)
    }
  }

  private releasePointerActivation(activation: PointerLinkActivation): void {
    if (this.pointerSequence !== activation.sequence) return
    this.pointerSequence = undefined
    this.touchRelease = undefined
    this.syncActivationState()
    if (this.lastPoint && !this.disposed) this.requestResolution(this.lastPoint)
  }

  private syncActivationState(): void {
    const active = this.hasActivePointerActivation
    if (active === this.activationActive) return
    this.activationActive = active
    this.options.onActivationChange?.(active)
  }

  private notifyPointerFrame(): void {
    if (this.pointerFrameWaiters.size === 0 || !this.readProjection()) return
    for (const done of this.pointerFrameWaiters) done()
  }

  private waitForPointerFrame(): Promise<void> {
    const signal = this.abortController.signal
    if (signal.aborted) return Promise.resolve()
    return new Promise((resolve) => {
      let timer = 0
      const done = (): void => {
        this.pointerFrameWaiters.delete(done)
        this.view.clearTimeout(timer)
        signal.removeEventListener('abort', done)
        resolve()
      }
      this.pointerFrameWaiters.add(done)
      timer = this.view.setTimeout(done, 100)
      signal.addEventListener('abort', done, { once: true })
      this.notifyPointerFrame()
    })
  }

  private captureActivationPointer(pointerId: number): boolean {
    try {
      this.canvas.setPointerCapture(pointerId)
      return true
    } catch {
      return false
    }
  }

  private consumeActivationEvent(event: Event): void {
    event.preventDefault()
    event.stopImmediatePropagation()
  }

  private finishActivationGesture(preserveClick = false): void {
    // Touch capture belongs to the pointer router even when a link lookup misses.
    const pointerId = this.activation?.touch ? undefined : this.activation?.pointerId
    this.activation = undefined
    if (!preserveClick) this.clearClaimedClickTimer()
    if (!preserveClick && this.pointerSequence !== undefined) {
      this.pointerSequence = undefined
      this.touchRelease = undefined
      this.claimedClick = undefined
      this.activationSequence += 1
      this.pendingGeneration = undefined
      this.lastQuery = undefined
      this.advanceGeneration()
      this.clearVisibleHit()
    }
    this.syncActivationState()
    if (pointerId === undefined) return
    try {
      if (this.canvas.hasPointerCapture(pointerId)) {
        this.canvas.releasePointerCapture(pointerId)
      }
    } catch {
      return
    }
  }

  private scheduleClaimedClickExpiry(claimed: PointerLinkActivation): void {
    this.clearClaimedClickTimer()
    // Expire the claim if the embedding page suppresses click after pointerup.
    this.claimedClickTimer = this.view.setTimeout(() => {
      this.claimedClickTimer = undefined
      if (this.claimedClick === claimed) this.finishActivationGesture()
    }, 0)
  }

  private clearClaimedClickTimer(): void {
    if (this.claimedClickTimer === undefined) return
    this.view.clearTimeout(this.claimedClickTimer)
    this.claimedClickTimer = undefined
  }

  private logicalColumn(column: number, y: number): number {
    if (!this.options.bidiMapper) return column
    const snapshot = this.options.getFrame ? this.options.getFrame() : this.readFrame()
    const row = snapshot && frameRow(snapshot, y)
    if (!row) return column
    return this.options.bidiMapper.textMap(row).visualToLogical[column] ?? column
  }

  private cellAt(point: PointerPoint): ResolvedCell | undefined {
    const layout = this.options.getLayout()
    if (!layout) return undefined
    const projection = projectPointerPosition(point, layout)
    if (!physicalPointInsideGrid(projection.raw, layout)) return undefined
    return {
      column: this.logicalColumn(projection.selection.viewport.x, projection.selection.viewport.y),
      row: projection.selection.viewport.y,
    }
  }

  private clearVisibleHit(): void {
    const changed = this.currentResolution?.hit !== undefined
    this.currentResolution = undefined
    this.currentScope = undefined
    if (!changed) return
    this.overlay.remove()
    this.restoreCanvasCursor()
    this.options.onHitChange?.(undefined)
  }

  private applyCanvasCursor(): void {
    const style = this.canvas.style
    const value = style.getPropertyValue('cursor')
    const priority = style.getPropertyPriority('cursor')
    if (value !== 'pointer' || priority !== 'important') {
      this.replacedCursor = { value, priority }
      // Link hover must remain visible above important author cursor rules.
      style.setProperty('cursor', 'pointer', 'important')
    }
  }

  private restoreCanvasCursor(): void {
    const cursor = this.replacedCursor
    this.replacedCursor = undefined
    const style = this.canvas.style
    if (
      cursor &&
      style.getPropertyValue('cursor') === 'pointer' &&
      style.getPropertyPriority('cursor') === 'important'
    ) {
      style.setProperty('cursor', cursor.value, cursor.priority)
    }
  }

  private readFrame(): RendererTextFrameSnapshot | undefined {
    if (this.disposed) return undefined
    if (!this.frameSnapshot) {
      const frame = this.options.getFrame?.()
      this.frameSnapshot = frame ? ownedLinkFrame(frame) : undefined
      this.frameProjection = this.readProjection()
    }
    return this.frameSnapshot
  }

  private requestResolution(point: PointerPoint): void {
    if (this.pointerSequence !== undefined) return
    const snapshot = this.readFrame()
    const cell = this.cellAt(point)
    if (!snapshot || !cell) {
      this.lastQuery = undefined
      this.advanceGeneration()
      this.pendingGeneration = undefined
      this.clearVisibleHit()
      return
    }
    const query = { ...cell, frameRevision: this.frameRevision, projection: this.readProjection() }
    if (queryEquals(this.lastQuery, query)) return
    this.lastQuery = query
    const scope = this.beginResolution()
    this.clearVisibleHit()
    void this.resolveCell(snapshot, cell, scope)
  }

  private async resolveCell(
    snapshot: RendererTextFrameSnapshot,
    cell: ResolvedCell,
    scope: LinkScope,
  ): Promise<void> {
    const row = frameRow(snapshot, cell.row)
    if (!row) {
      this.finishResolution(scope)
      return
    }
    const resolution = await this.resolveForCell(row, cell, scope)
    if (!this.finishResolution(scope) || !resolution) return
    if (!resolution.hit || !cellInsideHit(cell, resolution.hit)) {
      this.knownMiss = { ...cell, frameRevision: this.frameRevision, projection: scope.projection }
      return
    }
    this.commitHit(cell, resolution, scope)
  }

  private isKnownMiss(cell: ResolvedCell): boolean {
    const miss = this.knownMiss
    if (!miss || miss.row !== cell.row || miss.column !== cell.column) return false
    if (miss.frameRevision !== this.frameRevision) return false
    return (
      !this.options.getProjection || linkProjectionEquals(miss.projection, this.readProjection())
    )
  }

  private async resolveForCell(
    row: RendererTextFrameRow,
    cell: ResolvedCell,
    scope: LinkScope,
  ): Promise<LinkResolution<Event> | undefined> {
    if (!this.isScopeCurrent(scope)) {
      this.finishResolution(scope)
      return undefined
    }
    try {
      const resolution = await this.options.session.resolveLink({
        column: cell.column,
        line: linkCellsForRow(row),
        row: cell.row,
      })
      if (!this.isScopeCurrent(scope)) {
        this.finishResolution(scope)
        return undefined
      }
      const current = await this.options.session.isLinkCurrent(resolution)
      if (current && this.isScopeCurrent(scope)) return resolution
      this.finishResolution(scope)
      return undefined
    } catch (cause) {
      if (!this.finishResolution(scope)) return undefined
      this.options.onError?.(cause, 'resolve')
      return undefined
    }
  }

  private preserveEquivalentFrame(snapshot: RendererTextFrameSnapshot): boolean {
    if (!frameContentEquals(this.frameSnapshot, snapshot)) return false
    if (
      this.options.getProjection &&
      !linkProjectionEquals(this.frameProjection, this.readProjection())
    )
      return false
    this.frameSnapshot = snapshot
    const resolution = this.currentResolution
    if (resolution) {
      const current = this.options.session.isLinkCurrent(resolution)
      if (current === false) return false
      if (typeof current !== 'boolean') {
        void this.validatePreservedHit(resolution, current)
        return true
      }
    }
    const hit = resolution?.hit
    const layout = this.options.getLayout()
    if (hit && layout) this.positionOverlay(hit, layout)
    return true
  }

  private async validatePreservedHit(
    resolution: LinkResolution<Event>,
    current: Promise<boolean>,
  ): Promise<void> {
    const scope = this.currentScope
    try {
      const valid = await current
      if (!scope || !this.isScopeCurrent(scope) || this.currentResolution !== resolution) return
      if (valid) {
        const layout = this.options.getLayout()
        if (resolution.hit && layout) this.positionOverlay(resolution.hit, layout)
        return
      }
      this.lastQuery = undefined
      this.clearVisibleHit()
    } catch (cause) {
      if (!scope || !this.isScopeCurrent(scope) || this.currentResolution !== resolution) return
      this.lastQuery = undefined
      this.clearVisibleHit()
      this.options.onError?.(cause, 'resolve')
    }
  }

  private readProjection(): LinkProjection | undefined {
    const projection = this.options.getProjection?.()
    return projection ? Object.freeze({ ...projection }) : undefined
  }

  private advanceGeneration(): void {
    this.generation += 1
    if (this.pointerSequence === undefined) this.options.session.cancelLinkResolution?.()
  }

  private beginResolution(): LinkScope {
    this.advanceGeneration()
    this.pendingGeneration = this.generation
    return { generation: this.generation, projection: this.readProjection() }
  }

  private isScopeCurrent(scope: LinkScope): boolean {
    if (this.disposed || scope.generation !== this.generation) return false
    if (!this.options.getProjection) return true
    return linkProjectionEquals(scope.projection, this.options.getProjection())
  }

  private finishResolution(scope: LinkScope): boolean {
    if (scope.generation === this.generation) this.pendingGeneration = undefined
    return this.isScopeCurrent(scope)
  }

  private commitHit(cell: ResolvedCell, resolution: LinkResolution<Event>, scope: LinkScope): void {
    const hit = resolution.hit
    const layout = this.options.getLayout()
    if (!hit || !layout || !cellInsideHit(cell, hit) || !this.isScopeCurrent(scope)) return
    this.currentResolution = resolution
    this.currentScope = scope
    this.displayedHit = { hit, projection: scope.projection }
    this.positionOverlay(hit, layout)
    this.applyCanvasCursor()
    this.options.onHitChange?.(hit)
  }

  private bidiLinkSpans(ranges: readonly LinkViewportRange[]): readonly LinkViewportRange[] {
    const snapshot = this.options.getFrame ? this.options.getFrame() : this.readFrame()
    const spans: LinkViewportRange[] = []
    for (const range of ranges) {
      const row = snapshot && frameRow(snapshot, range.row)
      if (!row) continue
      const map = this.options.bidiMapper!.textMap(row)
      for (let logical = range.start; logical <= range.end; logical += 1) {
        const column = map.logicalToVisual[logical]!
        spans.push({ row: range.row, start: column, end: column })
      }
    }
    return spans
  }

  private positionOverlay(hit: LinkHit<Event>, layout: CommittedPointerLayout): void {
    const ranges = hit.viewportRanges ?? [{ ...hit.range, row: hit.row }]
    const spans = this.options.bidiMapper ? this.bidiLinkSpans(ranges) : ranges
    if (spans.length === 0) return
    const firstColumn = spans.reduce((min, span) => Math.min(min, span.start), Infinity)
    const lastColumn = spans.reduce((max, span) => Math.max(max, span.end), -Infinity)
    const { cellWidth, cellHeight, pixelRatio } = layout.grid
    const firstRow = spans[0]!.row
    const lastRow = spans.at(-1)!.row
    const left = layout.physical.paddingLeft / pixelRatio + firstColumn * cellWidth
    const top = layout.physical.paddingTop / pixelRatio + firstRow * cellHeight
    this.overlay.replaceChildren()
    this.overlay.style.borderBottom = spans.length === 1 ? '1px solid currentColor' : 'none'
    if (spans.length > 1) {
      for (const { row, start, end } of spans) {
        const span = this.overlay.ownerDocument.createElement('span')
        applyOverlayStyles(span)
        span.style.left = `${(start - firstColumn) * cellWidth}px`
        span.style.top = `${(row - firstRow) * cellHeight}px`
        span.style.width = `${(end - start + 1) * cellWidth}px`
        span.style.height = `${cellHeight}px`
        this.overlay.append(span)
      }
    }
    this.overlay.style.height = `${(lastRow - firstRow + 1) * cellHeight}px`
    this.overlay.style.left = `${left}px`
    this.overlay.style.top = `${top}px`
    this.overlay.style.width = `${(lastColumn - firstColumn + 1) * cellWidth}px`
    this.overlay.setAttribute('aria-label', accessibleHitLabel(hit))
    if (this.overlay.parentElement !== this.options.root) this.options.root.append(this.overlay)
  }
}

export function createDomLinkController(options: DomLinkControllerOptions): DomLinkController {
  return new BrowserLinkController(options)
}
