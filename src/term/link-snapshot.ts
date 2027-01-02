import type { RendererTextFrameRow, RenderStateSource } from '../render/shared/types.js'
import {
  LinkResolver,
  createLinkLineSnapshot,
  wrappedUrlSpans,
  type LinkContext,
  type LinkCell,
  type LinkDiscoveryCell,
  type LinkDiscoveryHit,
  type LinkProvider,
  type LinkProviderRegistration,
  type LinkHit,
  type LinkResolution,
  type LinkResolverOptions,
  type ProjectedLogicalLinkLine,
} from './links.js'
import { readOsc8Range, type Osc8Range } from './osc8.js'
import type { TerminalLinkRequest } from './types.js'

export interface LinkProjection {
  readonly generation: number
  readonly layout: number
  readonly revision: number
}

export interface NativeLinkRequest {
  readonly projection: LinkProjection
  readonly column: number
  readonly row: number
  readonly includeLogicalLine?: boolean
}

export interface NativeLinkSnapshot extends NativeLinkRequest, LinkContext {
  readonly line: readonly LinkCell[]
  readonly osc8Uri?: string
  readonly osc8Range?: Osc8Range
}

export interface NativeLinkSnapshotSource {
  readonly revision: number
  readonly grid: { readonly columns: number; readonly rows: number }
  readonly renderState: Pick<RenderStateSource, 'readTextRows'>
  linkAt(column: number, row: number): string | undefined
  logicalLineAt?(row: number): ProjectedLogicalLinkLine | null | undefined
}

export function linkProjectionEquals(
  left: LinkProjection | undefined,
  right: LinkProjection | undefined,
): boolean {
  return (
    left !== undefined &&
    right !== undefined &&
    left.generation === right.generation &&
    left.layout === right.layout &&
    left.revision === right.revision
  )
}

export function linkCellsForRow(row: RendererTextFrameRow): readonly LinkCell[] {
  return Object.freeze(
    row.cells.map((text, column) =>
      Object.freeze({
        text,
        continuation: row.continuations[column] === true,
      }),
    ),
  )
}

function snapshotLinkContext(
  source: NativeLinkSnapshotSource,
  row: number,
  include?: boolean,
  column?: number,
): LinkContext | undefined {
  const logical = source.logicalLineAt?.(row)
  if (include || logical === null) return { logical }
  if (!logical || logical.line.firstRow === logical.line.lastRow) return undefined
  return { urls: Object.freeze(Array.from(wrappedUrlSpans(logical, row, column))) }
}

/** Reads the existing session's committed render state without updating or acknowledging it. */
export function captureNativeLinkSnapshot(
  source: NativeLinkSnapshotSource,
  request: NativeLinkRequest,
  getProjection: () => LinkProjection | undefined,
): NativeLinkSnapshot | undefined {
  const { column, row } = request
  const projection = Object.freeze({ ...request.projection })
  if (!linkProjectionEquals(projection, getProjection())) return undefined
  if (source.revision !== projection.revision) return undefined
  if (!Number.isSafeInteger(column) || column < 0 || column >= source.grid.columns) return undefined
  if (!Number.isSafeInteger(row) || row < 0 || row >= source.grid.rows) return undefined
  const nativeRow = source.renderState
    .readTextRows?.({ dirtyOnly: false, rows: new Set([row]) })
    .find((candidate) => candidate.y === row)
  if (!nativeRow || column >= nativeRow.cells.length) return undefined
  const line = linkCellsForRow(nativeRow)
  const osc8Uri = source.linkAt(column, row)
  const osc8Range =
    osc8Uri === undefined ? undefined : readOsc8Range(source, row, column, line.length, osc8Uri)
  const context = osc8Range
    ? undefined
    : snapshotLinkContext(source, row, request.includeLogicalLine, column)
  if (source.revision !== projection.revision) return undefined
  if (!linkProjectionEquals(projection, getProjection())) return undefined
  return Object.freeze({
    column,
    row,
    projection,
    line,
    osc8Uri: osc8Range && osc8Uri,
    osc8Range,
    ...context,
  })
}

export interface NativeLinkDiscoveryRequest {
  readonly projection: LinkProjection
  readonly rows: readonly number[]
  /** The first candidate wins immediately if it has a native OSC 8 link. */
  readonly firstColumn?: number
  readonly includeLogicalLine?: boolean
}

interface NativeLinkDiscoveryRow extends LinkContext {
  readonly row: number
  readonly line: readonly LinkCell[]
  readonly osc8Links: readonly { readonly range: Osc8Range; readonly uri: string }[]
}

export interface NativeLinkDiscoverySnapshot {
  readonly projection: LinkProjection
  readonly rows: readonly NativeLinkDiscoveryRow[]
}

/** A keyboard discovery owns requested rows once; candidate scanning stays on the host. */
export function captureNativeLinkDiscovery(
  source: NativeLinkSnapshotSource,
  request: NativeLinkDiscoveryRequest,
  getProjection: () => LinkProjection | undefined,
): NativeLinkDiscoverySnapshot | undefined {
  const projection = Object.freeze({ ...request.projection })
  if (!linkProjectionEquals(projection, getProjection())) return undefined
  if (source.revision !== projection.revision) return undefined
  const requestedRows = new Set(request.rows)
  for (const row of requestedRows) {
    if (!Number.isSafeInteger(row) || row < 0 || row >= source.grid.rows) return undefined
  }
  const nativeRows = source.renderState.readTextRows?.({ dirtyOnly: false, rows: requestedRows })
  if (!nativeRows) return undefined
  const rows: NativeLinkDiscoveryRow[] = []
  const continuations = new Map<number, Osc8Range>()
  const { firstColumn } = request
  for (const row of requestedRows) {
    const nativeRow = nativeRows.find((candidate) => candidate.y === row)
    if (!nativeRow) return undefined
    const line = linkCellsForRow(nativeRow)
    const osc8Links: Array<{ readonly range: Osc8Range; readonly uri: string }> = []
    for (let column = 0; column < line.length; column += 1) {
      const uri = source.linkAt(column, row)
      if (uri === undefined) continue
      const range = readOsc8Range(source, row, column, line.length, uri, continuations)
      if (!range) continue
      osc8Links.push(Object.freeze({ uri, range }))
      column = range.end
    }
    const nativeHit =
      rows.length === 0 &&
      firstColumn !== undefined &&
      osc8Links.some(({ range }) => firstColumn >= range.start && firstColumn <= range.end)
    const context = nativeHit
      ? undefined
      : snapshotLinkContext(source, row, request.includeLogicalLine)
    rows.push(Object.freeze({ row, line, osc8Links: Object.freeze(osc8Links), ...context }))
    if (nativeHit) break
  }
  if (source.revision !== projection.revision) return undefined
  if (!linkProjectionEquals(projection, getProjection())) return undefined
  return Object.freeze({ projection, rows: Object.freeze(rows) })
}

function ownedLogicalProjection(projection: ProjectedLogicalLinkLine | null | undefined) {
  if (!projection || Object.isFrozen(projection.line)) return projection
  const { line } = projection
  for (const cell of line.cells) Object.freeze(cell)
  for (const span of line.workingDirectories) {
    Object.freeze(span.directory)
    Object.freeze(span)
  }
  Object.freeze(line.cells)
  Object.freeze(line.workingDirectories)
  Object.freeze(line)
  return Object.freeze(projection)
}

export interface ProjectedLinkSessionOptions<TEvent> extends LinkResolverOptions<TEvent> {
  readonly getProjection: () => LinkProjection | undefined
  readonly resolveLinkDiscovery: (
    request: NativeLinkDiscoveryRequest,
  ) => NativeLinkDiscoverySnapshot | undefined | Promise<NativeLinkDiscoverySnapshot | undefined>
  readonly resolveLinkSnapshot: (
    request: NativeLinkRequest,
  ) => NativeLinkSnapshot | undefined | Promise<NativeLinkSnapshot | undefined>
}

export interface ProjectedLinkSession<TEvent> {
  canActivateLink(hit?: LinkHit<TEvent>): boolean
  activateLink(resolution: LinkResolution<TEvent>, event: TEvent): Promise<boolean>
  cancelLinkResolution(): void
  dispose(): void
  findNextLink(cells: readonly LinkDiscoveryCell[]): Promise<LinkDiscoveryHit<TEvent> | undefined>
  isLinkCurrent(resolution: LinkResolution<TEvent>): boolean
  registerLinkProvider(provider: LinkProvider<TEvent>): LinkProviderRegistration
  resolveLink(request: TerminalLinkRequest): Promise<LinkResolution<TEvent>>
}

class HostLinkSession<TEvent> implements ProjectedLinkSession<TEvent> {
  private disposed = false
  private epoch = 0
  private readonly resolvedRequests = new WeakMap<
    LinkResolution<TEvent>,
    { readonly epoch: number; readonly projection: LinkProjection }
  >()
  private readonly resolver: LinkResolver<TEvent>

  constructor(private readonly options: ProjectedLinkSessionOptions<TEvent>) {
    this.resolver = new LinkResolver(options)
  }

  cancelLinkResolution(): void {
    this.epoch += 1
    this.resolver.invalidate()
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.epoch += 1
    this.resolver.dispose()
  }

  registerLinkProvider(provider: LinkProvider<TEvent>): LinkProviderRegistration {
    this.epoch += 1
    const registration = this.resolver.registerProvider(provider)
    return Object.freeze({
      token: registration.token,
      dispose: () => {
        this.epoch += 1
        registration.dispose()
      },
    })
  }

  async resolveLink(request: TerminalLinkRequest): Promise<LinkResolution<TEvent>> {
    this.cancelLinkResolution()
    const epoch = this.epoch
    const current = this.options.getProjection()
    if (this.disposed || !current) return { generation: this.resolver.generation }
    const projection = Object.freeze({ ...current })
    const snapshot = await this.options.resolveLinkSnapshot({
      column: request.column,
      row: request.row,
      projection,
      includeLogicalLine: this.resolver.hasProviders,
    })
    if (!snapshot || !this.isCurrentRequest(epoch, projection))
      return { generation: this.resolver.generation }
    if (!linkProjectionEquals(snapshot.projection, projection))
      return { generation: this.resolver.generation }
    if (snapshot.column !== request.column || snapshot.row !== request.row)
      return { generation: this.resolver.generation }
    const resolution = await this.resolver.resolve(
      {
        column: snapshot.column,
        row: snapshot.row,
        line: snapshot.line,
        osc8Uri: snapshot.osc8Uri,
        osc8Range: snapshot.osc8Range,
      },
      () => this.isCurrentRequest(epoch, projection),
      { logical: ownedLogicalProjection(snapshot.logical), urls: snapshot.urls },
    )
    if (this.isCurrentRequest(epoch, projection))
      this.resolvedRequests.set(resolution, { epoch, projection })
    return resolution
  }

  async findNextLink(
    candidates: readonly LinkDiscoveryCell[],
  ): Promise<LinkDiscoveryHit<TEvent> | undefined> {
    const epoch = ++this.epoch
    const current = this.options.getProjection()
    if (this.disposed || !current || candidates.length === 0) return undefined
    const projection = Object.freeze({ ...current })
    const cells = candidates.map(({ column, row }) => ({ column, row }))
    const snapshot = await this.options.resolveLinkDiscovery({
      projection,
      rows: Object.freeze(Array.from(new Set(cells.map((cell) => cell.row)))),
      firstColumn: cells[0]!.column,
      includeLogicalLine: this.resolver.hasProviders,
    })
    if (!snapshot || !this.isCurrentRequest(epoch, projection)) return undefined
    if (!linkProjectionEquals(snapshot.projection, projection)) return undefined
    const rows = new Map(snapshot.rows.map((row) => [row.row, row]))
    const isRequestCurrent = () => this.isCurrentRequest(epoch, projection)
    const found = await this.resolver.findNext(
      cells,
      (cell) => {
        const row = rows.get(cell.row)
        if (!row) return undefined
        return {
          line: createLinkLineSnapshot(row.line),
          urls: row.urls,
          getOsc8: (column) =>
            row.osc8Links.find(({ range }) => column >= range.start && column <= range.end),
          getLogicalLine: () => ownedLogicalProjection(row.logical),
        }
      },
      isRequestCurrent,
    )
    if (!found || !isRequestCurrent() || !this.resolver.isCurrent(found.resolution))
      return undefined
    this.resolvedRequests.set(found.resolution, { epoch, projection })
    return found
  }

  isLinkCurrent(resolution: LinkResolution<TEvent>): boolean {
    if (this.disposed || !this.resolver.isCurrent(resolution)) return false
    const request = this.resolvedRequests.get(resolution)
    return request !== undefined && this.isCurrentRequest(request.epoch, request.projection)
  }

  canActivateLink(hit?: LinkHit<TEvent>): boolean {
    return this.resolver.canActivateLink(hit)
  }

  async activateLink(resolution: LinkResolution<TEvent>, event: TEvent): Promise<boolean> {
    if (!this.isLinkCurrent(resolution)) return false
    return this.resolver.activate(resolution, event)
  }

  private isCurrentRequest(epoch: number, projection: LinkProjection): boolean {
    return (
      !this.disposed &&
      epoch === this.epoch &&
      linkProjectionEquals(projection, this.options.getProjection())
    )
  }
}

export function createProjectedLinkSession<TEvent = Event>(
  options: ProjectedLinkSessionOptions<TEvent>,
): ProjectedLinkSession<TEvent> {
  return new HostLinkSession(options)
}
