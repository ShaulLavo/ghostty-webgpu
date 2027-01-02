import {
  surfaceDemand,
  prepareBacking,
  releaseBacking,
  TerminalSurface,
} from '../render/shared/surface.js'
import { captureSubmission, capturedSubmission, displayedRows } from '../core/frame-observers.js'
import { createGhosttyError } from '../core/error.js'
import {
  startupBackend,
  wakeStartupHandoff,
  type DisplayedTextFrame,
  type DisplayedFrameOptions,
} from '../render/shared/displayed-frame.js'
import { copiedFrameRow } from '../render/shared/frame-row.js'
import type { TerminalSelectionFormatOptions } from '../core/types.js'
import type {
  RendererFrameSnapshot,
  RendererTextFrameSnapshot,
  WebGpuTerminalRendererOptions,
} from '../render/shared/types.js'
import { createLinkLineSnapshot, type LinkHit, type LinkResolution } from '../term/links.js'
import {
  linkCellsForRow,
  linkProjectionEquals,
  type LinkProjection,
  type NativeLinkRequest,
  type NativeLinkDiscoveryRequest,
} from '../term/link-snapshot.js'
import { promptCursorHidden } from '../term/prompt-cursor.js'
import { nativeGrid } from '../term/session-appearance.js'
import { scrollState, TerminalSession, type TerminalSessionKeyOptions } from '../term/session.js'
import {
  NativeSelectionHistory,
  assertSelectionIdentity,
  type SelectionIdentity,
} from '../term/selection-history.js'
import type {
  TerminalAppearanceOptions,
  TerminalFittedFont,
  TerminalGrid,
  TerminalInputData,
  TerminalKeyInput,
  TerminalLinkRequest,
  TerminalMouseInput,
  TerminalMutationResult,
  TerminalSessionOptions,
} from '../term/types.js'
import type { TerminalElementPadding } from './elements.js'
import type { FrameLinkCell } from './links.js'
import type { GhosttyWebGpuRenderer, GhosttyWebGpuRendererFactory } from './types.js'
import {
  CapturedSubmission,
  submittedFrame,
  type SubmittedLayout,
  type TerminalSubmittedSnapshot,
} from './submitted-frame.js'
import { encodeTerminalViewport } from './viewport-encode.js'

type SessionCommands = Pick<
  TerminalSession<Event>,
  | 'on'
  | 'setClipboardWritePolicy'
  | 'lineCount'
  | 'serializeState'
  | 'readLines'
  | 'readLogicalLine'
  | 'getWorkingDirectory'
  | 'registerLinkProvider'
  | 'geometry'
  | 'measure'
  | 'measureTexts'
  | 'writeAndReadGeometry'
  | 'write'
  | 'writeln'
  | 'sendInput'
  | 'paste'
  | 'key'
  | 'clear'
  | 'reset'
  | 'search'
  | 'searchNext'
  | 'searchPrevious'
  | 'clearSearch'
  | 'scrollToTop'
  | 'scrollToBottom'
  | 'scrollBy'
  | 'scrollByPrompt'
  | 'scrollToRow'
  | 'getSelection'
  | 'selectionCoordinates'
  | 'clearSelection'
  | 'selectAll'
  | 'selectRange'
  | 'selectLines'
  | 'setAppearance'
  | 'resize'
>

interface FixedCellUpdate {
  keepHeight?: boolean
  keepWidth?: boolean
  keepRatio?: boolean
  report?: (cause: unknown) => void
}

// The padding keeps its drawn size, so only the part of a position inside the grid is scaled.
function protocolPosition(
  position: number,
  padding: number,
  drawnCell: number,
  nativeCell: number,
  count: number,
): number {
  const inside = position - padding
  if (inside < 0) return position
  if (inside >= drawnCell * count) return position + (nativeCell - drawnCell) * count
  return padding + Math.floor((inside * nativeCell) / drawnCell)
}

// Only reports cross into native pixels. Selection, links and gestures use the displayed layout.
function protocolMouse(input: TerminalMouseInput, grid: TerminalGrid): TerminalMouseInput {
  const { event, state } = input
  const local = state.geometry
  const { cellWidth, cellHeight } = nativeGrid(grid)
  if (cellWidth === local.cellWidth && cellHeight === local.cellHeight) return input
  const geometry = {
    ...local,
    cellWidth,
    cellHeight,
    screenWidth: local.paddingLeft + grid.columns * cellWidth + local.paddingRight,
    screenHeight: local.paddingTop + grid.rows * cellHeight + local.paddingBottom,
  }
  return {
    event: {
      ...event,
      x: protocolPosition(event.x, local.paddingLeft, local.cellWidth, cellWidth, grid.columns),
      y: protocolPosition(event.y, local.paddingTop, local.cellHeight, cellHeight, grid.rows),
    },
    state: { ...state, geometry },
  }
}

function keepExplicitCells(update: FixedCellUpdate, grid: Partial<TerminalGrid>): void {
  if (grid.cellHeight !== undefined) update.keepHeight = true
  if (grid.cellWidth !== undefined) update.keepWidth = true
  if (grid.pixelRatio !== undefined) update.keepRatio = true
}

type SelectionGesture = Pick<
  NativeSelectionHistory,
  | 'selectionAdjust'
  | 'resetSelectionGesture'
  | 'selectionAutoscrollTick'
  | 'selectionDrag'
  | 'selectionPress'
  | 'selectionRelease'
>

type SubmittedTextFrame = DisplayedTextFrame & {
  readonly [capturedSubmission]: CapturedSubmission
}

function refreshedFrame(
  frame: SubmittedTextFrame,
  renderHeld: boolean,
  submission: CapturedSubmission,
): SubmittedTextFrame {
  const copy: SubmittedTextFrame = {
    [capturedSubmission]: submission,
    cursor: frame.cursor,
    get rows() {
      return frame.rows
    },
  }
  return Object.freeze(
    Object.defineProperties(copy, {
      ...Object.getOwnPropertyDescriptors(frame),
      renderHeld: { enumerable: true, value: renderHeld },
      [capturedSubmission]: { enumerable: true, value: submission },
    }),
  )
}

/**
 * The same image without the renderer's canvas and document, which its rows hold. Even a copy made
 * by spreading holds them in V8, through the hidden class it shares with the renderer's frame.
 */
function detachedFrame(frame: SubmittedTextFrame): SubmittedTextFrame {
  const native = frame.nativeFrame
  const image = {
    [capturedSubmission]: frame[capturedSubmission],
    [displayedRows]: frame[displayedRows],
    renderHeld: frame.renderHeld,
    cursor: frame.cursor,
    paintedCursor: frame.paintedCursor,
    nativeFrame: native,
  }
  if (!native) return Object.freeze({ ...image, rows: frame.rows })
  return Object.freeze({
    ...image,
    get rows() {
      return native.readTextRows()
    },
  })
}

function detachedSummary(summary: TerminalSubmittedSnapshot, frame: SubmittedTextFrame) {
  const detached: TerminalSubmittedSnapshot = Object.defineProperties(
    {} as TerminalSubmittedSnapshot,
    {
      ...Object.getOwnPropertyDescriptors(summary),
      rows: { enumerable: true, get: () => frame.rows },
      rowPatches: { enumerable: true, value: Object.freeze([]) },
    },
  )
  return Object.freeze(detached)
}

function copiedFrame(snapshot: RendererFrameSnapshot): RendererFrameSnapshot {
  const viewport = snapshot.cursor.viewport
  return Object.freeze({
    renderHeld: snapshot.renderHeld,
    cursor: Object.freeze({
      ...snapshot.cursor,
      viewport: viewport ? Object.freeze({ ...viewport }) : undefined,
    }),
    rows: Object.freeze(
      snapshot.rows.map((row) =>
        copiedFrameRow({ cells: row.renderCells, dirty: false, y: row.y }),
      ),
    ),
    paintedCursor: snapshot.paintedCursor
      ? Object.freeze({ ...snapshot.paintedCursor })
      : undefined,
  })
}

/** The local native actor. Its synchronous operations are private to the main-thread entry. */
export class LocalTerminalExecution {
  readonly kind = 'sync' as const
  private disposed = false
  private layout?: SubmittedLayout
  private pendingFixedCells?: FixedCellUpdate
  private lastFrame?: SubmittedTextFrame
  private lastFullFrame?: RendererFrameSnapshot
  readonly surface = new TerminalSurface(() => this.rendererValue)
  private rendererValue?: GhosttyWebGpuRenderer
  private unsubscribeSurface?: () => void
  private summaryValue?: TerminalSubmittedSnapshot
  private linkEpoch = 0

  readonly commands: Readonly<SessionCommands>
  readonly selectionGesture: SelectionGesture
  private readonly selectionHistory: NativeSelectionHistory

  constructor(
    private readonly session: TerminalSession<Event>,
    private readonly generation = 1,
  ) {
    this.commands = session
    this.selectionHistory = new NativeSelectionHistory(session, () => ({
      generation: this.generation,
      layout: this.layout?.identity ?? 0,
    }))
    this.selectionGesture = this.selectionHistory
    // oxlint-disable-next-line typescript/no-this-alias -- capability getters run with the intent object as their receiver
    const execution = this
    this.renderer = {
      get canPaint() {
        return execution.rendererValue?.canPaint
      },
      get backend() {
        return execution.rendererValue?.backend
      },
      get desynchronized() {
        return execution.rendererValue?.desynchronized
      },
      get hasPendingFrame() {
        return execution.rendererValue?.hasPendingFrame
      },
      get hasPendingTimer() {
        return execution.rendererValue?.hasPendingTimer
      },
      clearTextureAtlas: () => this.rendererValue?.clearTextureAtlas?.(),
      dispose: () => this.disposeRenderer(),
      notifyScroll: () => this.rendererValue?.notifyScroll(),
      notifySelectionChange: () => this.rendererValue?.notifySelectionChange(),
      notifyWrite: () => this.rendererValue?.notifyWrite(),
      paintPending: () => this.rendererValue?.paintPending?.() ?? false,
      refreshRows: (start, end) => this.rendererValue?.refreshRows?.(start, end),
      resize: (grid) => this.rendererValue?.resize(grid),
      schedule: () => this.rendererValue?.schedule(),
      setCursorBlinkEnabled: (enabled) => this.rendererValue?.setCursorBlinkEnabled(enabled),
      setDocumentVisible: (visible) => this.surface.setVisible(visible),
      setReducedMotion: (reduced) => this.rendererValue?.setReducedMotion?.(reduced),
      setFocused: (focused) => this.rendererValue?.setFocused(focused),
      setInactiveCursorStyle: (style) => this.rendererValue?.setInactiveCursorStyle?.(style),
      setFont: (font) => this.rendererValue?.setFont(font),
      setTheme: (theme) => this.rendererValue?.setTheme(theme),
      [startupBackend]: () => {
        const current = this.rendererValue
        if (current && startupBackend in current) {
          return (
            current as {
              [startupBackend](): Promise<'canvas2d' | 'dom' | 'webgl2' | 'webgpu' | undefined>
            }
          )[startupBackend]()
        }
        return Promise.resolve(current?.backend)
      },
      [wakeStartupHandoff]: () => {
        const current = this.rendererValue
        if (current && wakeStartupHandoff in current) {
          ;(current as { [wakeStartupHandoff](): void })[wakeStartupHandoff]()
        }
      },
    }
  }

  static async create(
    options: TerminalSessionOptions<Event>,
    generation = 1,
  ): Promise<LocalTerminalExecution> {
    return new LocalTerminalExecution(await TerminalSession.create<Event>(options), generation)
  }

  get selectionIdentity(): SelectionIdentity | undefined {
    const summary = this.summaryValue
    if (!summary) return undefined
    return { generation: this.generation, layout: summary.layout, revision: summary.nativeRevision }
  }

  get linkProjection(): LinkProjection | undefined {
    const summary = this.summaryValue
    if (
      this.disposed ||
      !summary ||
      !this.canReadSubmittedState ||
      summary.layout !== this.layout?.identity ||
      summary.nativeRevision !== this.session.revision
    )
      return undefined
    return { generation: this.generation, layout: summary.layout, revision: summary.nativeRevision }
  }

  resolveLinkSnapshot(request: NativeLinkRequest) {
    return this.session.resolveLinkSnapshot(request, () => this.linkProjection)
  }

  resolveLinkDiscovery(request: NativeLinkDiscoveryRequest) {
    return this.session.resolveLinkDiscovery(request, () => this.linkProjection)
  }

  get mouseTracking(): boolean {
    return this.session.mouseTracking
  }

  mouse(input: TerminalMouseInput, expected?: Omit<SelectionIdentity, 'revision'>) {
    if (
      expected &&
      (expected.generation !== this.generation || expected.layout !== (this.layout?.identity ?? 0))
    )
      throw createGhosttyError('mouse.identity', 'Mouse layout identity changed')
    return this.pointer.mouse(input)
  }

  selectionSnapshot(options?: TerminalSelectionFormatOptions, expected?: SelectionIdentity) {
    const snapshot = this.selectionHistory.selectionSnapshot(options)
    if (expected) assertSelectionIdentity(expected, snapshot)
    return snapshot
  }

  get appearance() {
    return this.session.appearance
  }
  get grid() {
    return this.session.grid
  }
  get scrollbar() {
    return this.session.scrollbar
  }
  get alternateScreen() {
    return this.session.alternateScreen
  }
  get revision() {
    return this.session.revision
  }
  get submittedFrame(): TerminalSubmittedSnapshot | undefined {
    return this.summaryValue
  }

  readonly input = {
    getSelection: (options?: TerminalSelectionFormatOptions) => this.session.getSelection(options),
    selectionCoordinates: () => this.session.selectionCoordinates(),
    key: (input: TerminalKeyInput, options?: TerminalSessionKeyOptions) =>
      this.session.key(input, options),
    paste: (data: TerminalInputData) => this.session.paste(data),
    sendInput: (data: TerminalInputData) => this.session.sendInput(data),
  }
  /** Shared by every scroll event, so output that scrolls allocates nothing for it. */
  readonly readScroll = () => this.session[scrollState]
  readonly focus = { setFocused: (focused: boolean) => this.session.setFocused(focused) }
  readonly pointer = {
    mouse: (input: TerminalMouseInput) => this.session.mouse(protocolMouse(input, this.grid)),
    mouseTracking: () => this.session.mouseTracking,
    resetMouseTracking: () => this.session.resetMouseTracking(),
    scrollWheel: (delta: number) => this.session.scrollWheel(delta),
  }
  readonly scroll = {
    scrollBy: (delta: number) => this.session.scrollBy(delta),
    scrollToRow: (row: number) => this.session.scrollToRow(row),
    scrollToTop: () => this.session.scrollToTop(),
    scrollToBottom: () => this.session.scrollToBottom(),
  }
  readonly links = {
    activateLink: (resolution: LinkResolution<Event>, event: Event) =>
      this.session.activateLink(resolution, event),
    canActivateLink: (hit?: LinkHit<Event>) => this.session.canActivateLink(hit),
    cancelLinkResolution: () => {
      this.linkEpoch += 1
    },
    findNextLink: async (cells: readonly FrameLinkCell[]) => {
      const projection = this.linkProjection
      const epoch = ++this.linkEpoch
      const isRequestCurrent = () =>
        epoch === this.linkEpoch && linkProjectionEquals(projection, this.linkProjection)
      const found = await this.session.findNextLink(
        cells,
        (cell) => createLinkLineSnapshot(linkCellsForRow(cell.frameRow)),
        isRequestCurrent,
      )
      if (!found || !isRequestCurrent() || !this.session.isLinkCurrent(found.resolution))
        return undefined
      return found
    },
    isLinkCurrent: (resolution: LinkResolution<Event>) => this.session.isLinkCurrent(resolution),
    resolveLink: (request: TerminalLinkRequest) => {
      const projection = this.linkProjection
      const epoch = ++this.linkEpoch
      return this.session.resolveLink(
        request,
        () => epoch === this.linkEpoch && linkProjectionEquals(projection, this.linkProjection),
      )
    },
  }

  get renderHeld(): boolean {
    return this.session.renderState.renderHeld ?? false
  }

  private get canReadSubmittedState(): boolean {
    return (
      this.lastFrame?.[capturedSubmission].snapshotVersion ===
      this.session.renderState.snapshotVersion
    )
  }

  textFrame(): RendererTextFrameSnapshot | undefined {
    return this.lastFrame
  }

  frameSnapshot(): RendererFrameSnapshot | undefined {
    if (!this.lastFrame) return undefined
    if (!this.canReadSubmittedState && this.lastFullFrame) return this.lastFullFrame
    if (this.lastFrame.nativeFrame) {
      const rows = Object.freeze(
        this.lastFrame.nativeFrame.readRows({ packed: true }).map(copiedFrameRow),
      )
      this.lastFullFrame = copiedFrame({
        renderHeld: this.lastFrame.renderHeld,
        cursor: this.lastFrame.cursor,
        paintedCursor: this.lastFrame.paintedCursor,
        rows,
      })
      return this.lastFullFrame
    }
    if (!this.canReadSubmittedState) return this.lastFullFrame
    const source = this.lastFrame[displayedRows] ?? this.session.renderState
    const rows = Object.freeze(source.readRows({ packed: true }).map(copiedFrameRow))
    this.lastFullFrame = copiedFrame(Object.freeze({ ...this.lastFrame, rows }))
    return this.lastFullFrame
  }

  captureViewport(width: number, height: number): string | undefined {
    const summary = this.summaryValue
    if (
      !summary ||
      summary.nativeRevision !== this.session.revision ||
      summary.layout !== this.layout?.identity ||
      !this.canReadSubmittedState
    )
      return undefined
    const painted = summary.paintedCursor
    const cursor = painted
      ? {
          ...summary.cursor,
          visible: painted.visible,
          style: painted.style,
          viewport: { x: painted.x, y: painted.y, wideTail: false },
        }
      : summary.cursor
    return encodeTerminalViewport({
      width,
      height,
      columns: summary.grid.columns,
      rows: this.session.renderState.readRows(),
      cursor,
      scrollbar: summary.scrollbar,
      font: summary.font,
      theme: summary.theme,
      padding: summary.padding,
    })
  }

  commitLayout(font: TerminalFittedFont, padding: TerminalElementPadding): void {
    this.layout = Object.freeze({
      identity: (this.layout?.identity ?? 0) + 1,
      font,
      padding: Object.freeze({ ...padding }),
    })
  }

  setAppearance(options: TerminalAppearanceOptions) {
    if (!options.grid) return this.session.setAppearance(options)
    const { cellHeight, cellWidth, pixelRatio } = options.grid
    // Font and resize listeners can remeasure or set appearance again before this call returns.
    const parent = this.pendingFixedCells
    const update = (this.pendingFixedCells ??= {})
    let result: TerminalMutationResult
    try {
      result = this.session.setAppearance(options)
    } finally {
      if (!parent) this.pendingFixedCells = undefined
    }
    keepExplicitCells(update, { cellHeight, cellWidth, pixelRatio })
    if (parent) return result
    return this.applyFixedCellSize(update) ?? result
  }

  syncFixedCellSize(report: (cause: unknown) => void, initial?: Partial<TerminalGrid>): void {
    const update: FixedCellUpdate = this.pendingFixedCells ?? {}
    update.report = report
    if (initial) keepExplicitCells(update, initial)
    if (!this.pendingFixedCells) this.applyFixedCellSize(update)
  }

  private applyFixedCellSize(update: FixedCellUpdate) {
    const font = this.layout?.font
    if (!font || !update.report) return
    const state = this.session.renderState
    // Even a cell-only native resize releases synchronized output.
    if (!state.renderHeld || !state.subscribeRenderRequest) {
      if (update.keepHeight && update.keepWidth && update.keepRatio) return
      return this.session.resize({
        cellHeight: update.keepHeight ? undefined : font.cssCellHeight,
        cellWidth: update.keepWidth ? undefined : font.cssCellWidth,
        pixelRatio: update.keepRatio ? undefined : font.pixelRatio,
      })
    }

    this.pendingFixedCells = update
    const retry = () => {
      if (this.pendingFixedCells !== update) return
      this.pendingFixedCells = undefined
      this.applyFixedCellSize(update)
    }
    const unsubscribe = state.subscribeRenderRequest(() => {
      if (state.renderHeld) return
      unsubscribe()
      // Render requests can run inside the native parser.
      void Promise.resolve().then(retry).catch(update.report)
    })
  }

  submit(snapshot: DisplayedTextFrame): RendererTextFrameSnapshot {
    const captured = snapshot[capturedSubmission]
    let submission = captured instanceof CapturedSubmission ? captured : this.sampleSubmission()
    let layout = submission.layout
    const previous = this.summaryValue
    const grid = submission.grid
    const gridChanged =
      previous && (previous.grid.columns !== grid.columns || previous.grid.rows !== grid.rows)
    if (layout && layout === this.layout && gridChanged && previous.layout === layout.identity) {
      layout = Object.freeze({ ...layout, identity: layout.identity + 1 })
      this.layout = layout
      submission = submission.withLayout(layout)
    }
    this.lastFullFrame = undefined
    const nativeFrame = snapshot.nativeFrame
    if (nativeFrame) {
      this.lastFrame = Object.freeze({
        [capturedSubmission]: submission,
        renderHeld: snapshot.renderHeld,
        cursor: snapshot.cursor,
        paintedCursor: snapshot.paintedCursor,
        nativeFrame,
        get rows() {
          return snapshot.rows
        },
      })
    } else {
      const rows =
        snapshot.rows.length > 0
          ? snapshot.rows
          : Object.freeze(
              this.session.renderState.readTextRows
                ? this.session.renderState.readTextRows()
                : this.session.renderState.readRows({ packed: true }).map(copiedFrameRow),
            )
      this.lastFrame = Object.freeze({ ...snapshot, rows, [capturedSubmission]: submission })
    }
    if (!layout) return this.lastFrame
    this.summaryValue = submittedFrame(previous, {
      nativeRevision: submission.nativeRevision,
      snapshotVersion: submission.snapshotVersion,
      layout: layout.identity,
      grid: {
        ...grid,
        cellHeight: layout.font.cssCellHeight,
        cellWidth: layout.font.cssCellWidth,
        pixelRatio: layout.font.pixelRatio,
      },
      font: layout.font,
      padding: layout.padding,
      theme: submission.theme,
      selection: submission.selection,
      scrollbar: submission.scrollbar,
      snapshot: this.lastFrame,
      previousTextRows: nativeFrame
        ? () =>
            (snapshot.previousTextRows ?? nativeFrame.readPreviousTextRows()).map((row) =>
              Object.freeze({ y: row.y, text: row.text }),
            )
        : undefined,
    })
    return this.lastFrame
  }

  confirmCleanUpdate(): void {
    const summary = this.summaryValue
    if (
      !summary ||
      summary.layout !== this.layout?.identity ||
      !this.canReadSubmittedState ||
      this.rendererValue?.canPaint !== true ||
      this.rendererValue.hasPendingFrame
    )
      return
    const frame = this.lastFrame
    if (!frame) return
    const submitted = frame[capturedSubmission]
    const refreshed = submitted.withRevision(this.session.revision)
    if (refreshed !== submitted || frame.renderHeld !== this.renderHeld)
      this.lastFrame = refreshedFrame(frame, this.renderHeld, refreshed)
    if (!this.lastFrame?.nativeFrame) {
      this.summaryValue = Object.freeze({ ...summary, nativeRevision: refreshed.nativeRevision })
      return
    }
    this.summaryValue = Object.freeze(
      Object.defineProperties(
        {},
        {
          ...Object.getOwnPropertyDescriptors(summary),
          nativeRevision: { enumerable: true, value: refreshed.nativeRevision },
        },
      ),
    ) as TerminalSubmittedSnapshot
  }

  sampleSubmission(): CapturedSubmission {
    return new CapturedSubmission({
      snapshotVersion: this.session.renderState.snapshotVersion,
      nativeRevision: this.session.revision,
      layout: this.layout,
      grid: this.session.grid,
      theme: this.session.appearance.rendererTheme,
      selection: this.session.selectionCoordinates(),
      scrollbar: this.session.scrollbar,
    })
  }

  get currentImage(): boolean {
    const frame = this.summaryValue
    return Boolean(
      frame &&
      frame.layout === this.layout?.identity &&
      frame.nativeRevision === this.session.revision &&
      this.canReadSubmittedState,
    )
  }

  restoreBacking(): void {
    if (this.surface.released) return
    const renderer = this.rendererValue
    if (!renderer) return
    if (releaseBacking in renderer && typeof renderer[releaseBacking] === 'function')
      renderer[releaseBacking]()
    renderer.refreshRows?.(0, this.grid.rows - 1)
    if (prepareBacking in renderer && typeof renderer[prepareBacking] === 'function')
      renderer[prepareBacking]()
  }

  /** The document may be closing. The last image stays readable without holding on to it. */
  retireRenderer(): void {
    if (this.lastFrame) {
      this.lastFrame = detachedFrame(this.lastFrame)
      if (this.summaryValue) this.summaryValue = detachedSummary(this.summaryValue, this.lastFrame)
    }
    this.detachRenderer()?.dispose()
  }

  detachRenderer(): GhosttyWebGpuRenderer | undefined {
    const old = this.rendererValue
    this.rendererValue = undefined
    this.surface.detach()
    return old
  }

  async createRenderer(
    factory: GhosttyWebGpuRendererFactory,
    options: Omit<WebGpuTerminalRendererOptions, 'renderState'> & DisplayedFrameOptions,
    signal: AbortSignal,
  ): Promise<GhosttyWebGpuRenderer> {
    const renderer = await this.allocateRenderer(factory, options, signal)
    if (this.disposed || signal.aborted) {
      renderer.dispose()
      throw signal.reason ?? new Error('Terminal closed during renderer setup')
    }
    this.installRenderer(renderer)
    return this.renderer
  }

  async allocateRenderer(
    factory: GhosttyWebGpuRendererFactory,
    options: Omit<WebGpuTerminalRendererOptions, 'renderState'> & DisplayedFrameOptions,
    signal: AbortSignal,
  ): Promise<GhosttyWebGpuRenderer> {
    signal.throwIfAborted()
    const rendererOptions: WebGpuTerminalRendererOptions & DisplayedFrameOptions = {
      ...options,
      bidi: this.session.bidi,
      renderState: this.session.renderState,
      [surfaceDemand]: this.surface,
      [captureSubmission]: options[captureSubmission] ?? (() => this.sampleSubmission()),
      [promptCursorHidden]: () => this.session[promptCursorHidden],
    }
    const renderer = await factory(rendererOptions, signal)
    if (this.disposed || signal.aborted) {
      renderer.dispose()
      signal.throwIfAborted()
      throw createGhosttyError(
        'terminal_execution.create_renderer',
        'Terminal execution has been disposed',
      )
    }
    return renderer
  }

  installRenderer(renderer: GhosttyWebGpuRenderer): void {
    this.rendererValue = renderer
    this.unsubscribeSurface ??= this.session.renderState.subscribeRenderRequest?.(() =>
      this.surface.wake(),
    )
  }

  readonly renderer: GhosttyWebGpuRenderer & {
    [startupBackend](): Promise<'canvas2d' | 'dom' | 'webgl2' | 'webgpu' | undefined>
    [wakeStartupHandoff](): void
  }

  private disposeRenderer(): void {
    this.surface.dispose()
    this.unsubscribeSurface?.()
    this.unsubscribeSurface = undefined
    const renderer = this.rendererValue
    this.rendererValue = undefined
    renderer?.dispose()
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.layout = undefined
    this.pendingFixedCells = undefined
    this.lastFrame = undefined
    this.lastFullFrame = undefined
    this.summaryValue = undefined
    try {
      this.disposeRenderer()
    } finally {
      this.session.dispose()
    }
  }
}
