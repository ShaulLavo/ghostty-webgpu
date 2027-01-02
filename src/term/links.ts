import type { TerminalLogicalCell, TerminalLogicalLine } from '../core/types.js'
import type { Osc8Range } from './osc8.js'

const builtInUrlPattern = /\bhttps?:\/\/[^\s<>"'`]+/giu
const sentencePunctuation = '.,;:!?'
const closingDelimiters: Readonly<Record<string, string>> = {
  ')': '(',
  ']': '[',
  '}': '{',
}

export interface LinkCell {
  readonly continuation?: boolean
  readonly text: string
}

export interface LinkLineSnapshot {
  readonly cells: readonly LinkCell[]
  /** Cell containing text immediately before each exclusive UTF-16 boundary. */
  readonly endCellByTextBoundary: readonly (number | undefined)[]
  /** Cell containing text immediately after each inclusive UTF-16 boundary. */
  readonly startCellByTextBoundary: readonly (number | undefined)[]
  readonly text: string
  readonly textEndByCell: readonly number[]
  readonly textStartByCell: readonly number[]
}

export interface LinkRange {
  /** Inclusive, 0-based cell column. */
  readonly end: number
  /** Inclusive, 0-based cell column. */
  readonly start: number
}

export interface LogicalLinkRange {
  /** Half-open UTF-16 offsets in the provider context's logical line. */
  readonly textStart: number
  readonly textEnd: number
}

export interface LinkProviderContext {
  readonly logicalLine: TerminalLogicalLine
  /** The queried physical row, numbered from the start of retained scrollback. */
  readonly bufferRow: number
}

export interface LinkViewportRange extends LinkRange {
  readonly row: number
}

export interface ProjectedLogicalLinkLine {
  readonly line: TerminalLogicalLine
  readonly viewportFirstRow: number
  readonly viewportRows: number
}

export type LinkActivation<TEvent = unknown> = (event: TEvent) => Promise<void> | void

export interface ProvidedLink<TEvent = unknown> {
  readonly activate: LinkActivation<TEvent>
  /** Cell columns in the queried row or text offsets in the wrapped logical line. */
  readonly range: LinkRange | LogicalLinkRange
  readonly text?: string
}

export interface LinkProvider<TEvent = unknown> {
  /** The context is available when a native logical-line read fits the snapshot budget. */
  provideLinks(
    line: LinkLineSnapshot,
    row: number,
    context?: LinkProviderContext,
  ):
    | Promise<readonly ProvidedLink<TEvent>[] | undefined>
    | readonly ProvidedLink<TEvent>[]
    | undefined
}

export interface LinkProviderRegistration {
  readonly token: symbol
  dispose(): void
}

export interface LinkDiscoveryCell {
  /** 0-based logical cell column. */
  readonly column: number
  /** 0-based visible row. */
  readonly row: number
}

export interface LinkDiscoveryHit<TEvent> {
  readonly cell: LinkDiscoveryCell
  readonly resolution: LinkResolution<TEvent>
}

export interface LinkDiscoveryRow {
  readonly urls?: readonly BuiltInUrlSpan[]
  readonly line: LinkLineSnapshot
  getOsc8(column: number): { readonly range: Osc8Range; readonly uri: string } | undefined
  getLogicalLine(): ProjectedLogicalLinkLine | null | undefined
}

export interface LinkRequest extends LinkDiscoveryCell {
  readonly line: readonly LinkCell[]
  /** Native OSC 8 URI reported at the queried cell. */
  readonly osc8Range?: Osc8Range
  readonly osc8Uri?: string
}

interface LinkHitBase {
  readonly range: LinkRange
  readonly row: number
  readonly text: string
  /** Visible portions of a link that spans multiple viewport rows. */
  readonly viewportRanges?: readonly LinkViewportRange[]
}

export type LinkHit<TEvent = unknown> =
  | (LinkHitBase & {
      readonly activate: LinkActivation<TEvent>
      readonly providerToken: symbol
      readonly source: 'provider'
    })
  | (LinkHitBase & {
      readonly source: 'osc8' | 'url'
      readonly uri: string
    })

export interface LinkResolution<TEvent = unknown> {
  readonly generation: number
  readonly hit?: LinkHit<TEvent>
}

export interface LinkResolverError {
  readonly cause: unknown
  readonly operation: 'activate' | 'provide'
  readonly providerToken?: symbol
  readonly source?: LinkHit['source']
}

export interface LinkResolverOptions<TEvent = unknown> {
  readonly activateUri?: (uri: string, event: TEvent) => Promise<void> | void
  readonly onError?: (error: LinkResolverError) => Promise<void> | void
}

export interface LinkContext {
  readonly logical?: ProjectedLogicalLinkLine | null
  readonly urls?: readonly BuiltInUrlSpan[]
}

interface NormalizedRequest extends LinkContext {
  readonly column: number
  readonly line: LinkLineSnapshot
  readonly osc8Range?: Osc8Range
  readonly osc8Uri?: string
  readonly row: number
}

interface ProviderEntry<TEvent> {
  readonly provider: LinkProvider<TEvent>
  readonly token: symbol
}

interface ProviderMemo<TEvent> {
  readonly links?: readonly ProvidedLink<TEvent>[]
  errorReported: boolean
}

interface BuiltInUrlSpan extends LinkHitBase {
  readonly uri: string
}

interface RowDiscoveryMemo<TEvent> {
  readonly source: LinkDiscoveryRow
  readonly providers: Map<symbol, ProviderMemo<TEvent>>
  logical?: ProjectedLogicalLinkLine | null
  builtInUrlIter?: Iterator<BuiltInUrlSpan, unknown> | null
  readonly builtInUrlSpans: BuiltInUrlSpan[]
}

function validateIndex(name: string, value: number): number {
  if (Number.isSafeInteger(value) && value >= 0) return value
  throw new RangeError(`${name} must be a non-negative safe integer`)
}

function copyCell(cell: LinkCell, column: number): LinkCell {
  if (typeof cell.text !== 'string') throw new TypeError(`line[${column}].text must be a string`)
  const continuation = cell.continuation === true
  if (continuation && cell.text.length > 0) {
    throw new TypeError(`line[${column}] continuation cells must have empty text`)
  }
  return Object.freeze({ continuation, text: cell.text.slice() })
}

function cellText(cell: LinkCell): string {
  if (cell.continuation) return ''
  if (cell.text.length > 0) return cell.text
  return ' '
}

export function createLinkLineSnapshot(line: readonly LinkCell[]): LinkLineSnapshot {
  if (!Array.isArray(line)) throw new TypeError('line must be an array of terminal cells')
  const cells = line.map(copyCell)
  const textStartByCell: number[] = []
  const textEndByCell: number[] = []
  const textParts: string[] = []
  let textLength = 0
  for (const cell of cells) {
    textStartByCell.push(textLength)
    const part = cellText(cell)
    textParts.push(part)
    textLength += part.length
    textEndByCell.push(textLength)
  }
  const text = textParts.join('')
  const startCellByTextBoundary: (number | undefined)[] = Array.from(
    { length: textLength + 1 },
    () => undefined,
  )
  const endCellByTextBoundary: (number | undefined)[] = Array.from(
    { length: textLength + 1 },
    () => undefined,
  )
  for (let column = 0; column < cells.length; column += 1) {
    if (cells[column]!.continuation) continue
    let end = column
    while (cells[end + 1]?.continuation) {
      end += 1
    }
    for (
      let boundary = textStartByCell[column]!;
      boundary < textEndByCell[column]!;
      boundary += 1
    ) {
      startCellByTextBoundary[boundary] = column
      endCellByTextBoundary[boundary + 1] = end
    }
  }
  return Object.freeze({
    cells: Object.freeze(cells),
    endCellByTextBoundary: Object.freeze(endCellByTextBoundary),
    startCellByTextBoundary: Object.freeze(startCellByTextBoundary),
    text,
    textEndByCell: Object.freeze(textEndByCell),
    textStartByCell: Object.freeze(textStartByCell),
  })
}

function normalizeRequest(request: LinkRequest, context?: LinkContext): NormalizedRequest {
  const row = validateIndex('row', request.row)
  const column = validateIndex('column', request.column)
  const line = createLinkLineSnapshot(request.line)
  if (column >= line.cells.length) {
    throw new RangeError(`column ${column} is outside a ${line.cells.length}-cell line`)
  }
  if (request.osc8Uri !== undefined && typeof request.osc8Uri !== 'string') {
    throw new TypeError('osc8Uri must be a string')
  }
  if (request.osc8Range !== undefined && request.osc8Uri === undefined) {
    throw new TypeError('osc8Range requires osc8Uri')
  }
  const osc8Range = request.osc8Range ? copyRange(request.osc8Range, line.cells.length) : undefined
  if (osc8Range && !containsColumn(osc8Range, column)) {
    throw new RangeError('osc8Range must contain the queried column')
  }
  return {
    column,
    line,
    osc8Range: osc8Range && { ...osc8Range, wrapped: request.osc8Range?.wrapped },
    osc8Uri: request.osc8Uri,
    row,
    ...context,
  }
}

function copyRange(range: LinkRange, cellCount: number): LinkRange {
  const start = validateIndex('range.start', range.start)
  const end = validateIndex('range.end', range.end)
  if (start > end) throw new RangeError('range.start must not exceed range.end')
  if (end >= cellCount) {
    throw new RangeError(`range.end ${end} is outside a ${cellCount}-cell line`)
  }
  return { end, start }
}

function containsColumn(range: LinkRange, column: number): boolean {
  return column >= range.start && column <= range.end
}

function linkText(line: LinkLineSnapshot, range: LinkRange): string {
  const start = line.textStartByCell[range.start]!
  const end = line.textEndByCell[range.end]!
  return line.text.slice(start, end)
}

export function cellIndex(cells: readonly TerminalLogicalCell[], y: number, column: number) {
  let low = 0
  let high = cells.length
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    const cell = cells[mid]!
    if (cell.y < y || (cell.y === y && cell.x + cell.width <= column)) low = mid + 1
    else high = mid
  }
  return low
}

function firstCellEndingAfter(cells: readonly TerminalLogicalCell[], offset: number): number {
  let low = 0
  let high = cells.length
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    if (cells[mid]!.textEnd <= offset) low = mid + 1
    else high = mid
  }
  return low
}

export function logicalViewportRanges(
  logical: ProjectedLogicalLinkLine,
  start: number,
  end: number,
): readonly LinkViewportRange[] {
  const { cells } = logical.line
  const ranges: Array<{ row: number; start: number; end: number }> = []
  const first = Math.max(
    firstCellEndingAfter(cells, start),
    cellIndex(cells, logical.viewportFirstRow, 0),
  )
  for (let index = first; index < cells.length; index += 1) {
    const cell = cells[index]!
    if (cell.textStart >= end) break
    const row = cell.y - logical.viewportFirstRow
    if (row >= logical.viewportRows) break
    const last = ranges.at(-1)
    const endColumn = cell.x + cell.width - 1
    if (last?.row === row) {
      last.end = endColumn
      continue
    }
    ranges.push({ row, start: cell.x, end: endColumn })
  }
  for (const range of ranges) Object.freeze(range)
  return Object.freeze(ranges)
}

function logicalLocation(
  logical: ProjectedLogicalLinkLine,
  row: number,
  textStart: number,
  textEnd: number,
) {
  const ranges = logicalViewportRanges(logical, textStart, textEnd)
  const segment = ranges.find((span) => span.row === row)
  if (!segment) return undefined
  return {
    range: { start: segment.start, end: segment.end },
    row,
    text: logical.line.text.slice(textStart, textEnd),
    ...(ranges.length > 1 ? { viewportRanges: ranges } : {}),
  }
}

// Custom renderers can submit a different row while providers still need native context.
function matchesWrappedRow(logical: ProjectedLogicalLinkLine, row: number, line: LinkLineSnapshot) {
  const { cells, firstRow, lastRow, text } = logical.line
  if (firstRow === lastRow) return false
  const y = logical.viewportFirstRow + row
  const first = cellIndex(cells, y, 0)
  const last = cellIndex(cells, y + 1, 0) - 1
  if (first > last) return false
  const native = text.slice(cells[first]!.textStart, cells[last]!.textEnd)
  return native.trimEnd() === line.text.trimEnd()
}

function providedLocation(
  range: ProvidedLink['range'],
  request: NormalizedRequest,
): LinkHitBase | undefined {
  const { column, row, logical } = request
  if (!('textStart' in range)) {
    const cells = copyRange(range, request.line.cells.length)
    if (!containsColumn(cells, column)) return undefined
    return { row, range: cells, text: linkText(request.line, cells) }
  }
  const textStart = validateIndex('range.textStart', range.textStart)
  const textEnd = validateIndex('range.textEnd', range.textEnd)
  if (!logical || textEnd > logical.line.text.length || textStart >= textEnd)
    throw new RangeError('Logical link range must name a nonempty span of the logical line')
  const location = logicalLocation(logical, row, textStart, textEnd)
  return location && containsColumn(location.range, column) ? location : undefined
}

function resolveOsc8<TEvent>(
  line: LinkLineSnapshot,
  row: number,
  range: Osc8Range,
  uri: string,
): LinkHit<TEvent> {
  if (uri.length === 0) throw new TypeError('osc8Uri must be non-empty')
  const { start, end, wrapped } = range
  return {
    range: { start, end },
    row,
    ...(wrapped ?? { text: linkText(line, range) }),
    source: 'osc8',
    uri,
  }
}

function resolveProvidedLink<TEvent>(
  links: readonly ProvidedLink<TEvent>[] | undefined,
  request: NormalizedRequest,
  providerToken: symbol,
): LinkHit<TEvent> | undefined {
  if (!links) return undefined
  for (const link of links) {
    const location = providedLocation(link.range, request)
    if (!location) continue
    if (typeof link.activate !== 'function') throw new TypeError('link activate must be a function')
    if (link.text !== undefined && typeof link.text !== 'string')
      throw new TypeError('link text must be a string')
    return {
      ...location,
      activate: link.activate,
      providerToken,
      source: 'provider',
      text: link.text ?? location.text,
    }
  }
  return undefined
}

function lastBalancedEnd(value: string, closing: string): number {
  const opening = closingDelimiters[closing]
  let balance = 0
  let end = 0
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index]
    if (character === opening) balance += 1
    if (character !== closing || balance === 0) continue
    balance -= 1
    end = index + 1
  }
  return end
}

function trimUrl(value: string): string {
  let end = value.length
  while (end > 0) {
    const character = value[end - 1]!
    if (!sentencePunctuation.includes(character) && !closingDelimiters[character]) break
    end -= 1
  }
  if (end === value.length) return value
  // A wrapped URL can have a long suffix. Scan at most once per delimiter kind.
  for (const closing of Object.keys(closingDelimiters)) {
    if (value.includes(closing, end)) end = Math.max(end, lastBalancedEnd(value, closing))
  }
  return value.slice(0, end)
}

function rangeForTextSpan(
  line: LinkLineSnapshot,
  startBoundary: number,
  endBoundary: number,
): LinkRange | undefined {
  const start = line.startCellByTextBoundary[startBoundary]
  const end = line.endCellByTextBoundary[endBoundary]
  if (start === undefined || end === undefined) return undefined
  return { end, start }
}

function* urlMatches(text: string) {
  for (const match of text.matchAll(builtInUrlPattern)) {
    const uri = trimUrl(match[0])
    if (uri.length === 0 || match.index === undefined) continue
    yield { uri, start: match.index, end: match.index + uri.length }
  }
}

export function* wrappedUrlSpans(
  logical: ProjectedLogicalLinkLine,
  row: number,
  column?: number,
): Generator<BuiltInUrlSpan> {
  for (const { uri, start, end } of urlMatches(logical.line.text)) {
    const location = logicalLocation(logical, row, start, end)
    if (!location || (column !== undefined && !containsColumn(location.range, column))) continue
    yield { ...location, uri }
    if (column !== undefined) return
  }
}

function* builtInUrlSpans({
  logical,
  line,
  row,
  urls,
}: NormalizedRequest): Generator<BuiltInUrlSpan> {
  // A rejected native snapshot cannot prove where a URL ends. Standalone row readers omit it.
  if (logical === null) return
  if (urls) return yield* urls
  if (logical && matchesWrappedRow(logical, row, line)) return yield* wrappedUrlSpans(logical, row)
  for (const { uri, start, end } of urlMatches(line.text)) {
    const range = rangeForTextSpan(line, start, end)
    if (range) yield { range, row, text: uri, uri }
  }
}

function resolveBuiltInUrl<TEvent>(request: NormalizedRequest): LinkHit<TEvent> | undefined {
  for (const span of builtInUrlSpans(request)) {
    if (containsColumn(span.range, request.column)) return { ...span, source: 'url' }
  }
  return undefined
}

function firstUrlEndingAtOrAfter(
  spans: readonly BuiltInUrlSpan[],
  column: number,
): BuiltInUrlSpan | undefined {
  let low = 0
  let high = spans.length
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    if (spans[mid]!.range.end < column) low = mid + 1
    else high = mid
  }
  return spans[low]
}

function discoverBuiltInUrl<TEvent>(
  memo: RowDiscoveryMemo<TEvent>,
  request: NormalizedRequest,
): LinkHit<TEvent> | undefined {
  const { column } = request
  const spans = memo.builtInUrlSpans
  let span = firstUrlEndingAtOrAfter(spans, column)
  if (memo.builtInUrlIter === undefined) memo.builtInUrlIter = builtInUrlSpans(request)
  while (!span && memo.builtInUrlIter) {
    const next = memo.builtInUrlIter.next()
    if (next.done) {
      memo.builtInUrlIter = null
      break
    }
    const candidate = next.value
    spans.push(candidate)
    if (candidate.range.end >= column) span = candidate
  }
  if (span && containsColumn(span.range, column)) return { ...span, source: 'url' }
  return undefined
}

export class LinkResolver<TEvent = unknown> {
  private readonly activateUri?: (uri: string, event: TEvent) => Promise<void> | void
  private disposed = false
  private generationValue = 0
  private readonly onError?: (error: LinkResolverError) => Promise<void> | void
  private readonly providers: ProviderEntry<TEvent>[] = []

  constructor(options: LinkResolverOptions<TEvent> = {}) {
    this.activateUri = options.activateUri
    this.onError = options.onError
  }

  get generation(): number {
    return this.generationValue
  }

  get hasProviders(): boolean {
    return this.providers.length > 0
  }

  canActivateLink(hit?: LinkHit<TEvent>): boolean {
    if (this.disposed) return false
    if (this.activateUri) return true
    return hit ? hit.source === 'provider' : this.hasProviders
  }

  invalidate(): number {
    this.generationValue += 1
    return this.generationValue
  }

  isCurrent(resolution: LinkResolution<TEvent>): boolean {
    return !this.disposed && resolution.generation === this.generationValue
  }

  registerProvider(provider: LinkProvider<TEvent>): LinkProviderRegistration {
    this.ensureActive('registerProvider')
    if (typeof provider.provideLinks !== 'function') {
      throw new TypeError('provider.provideLinks must be a function')
    }
    this.ensureActive('registerProvider')
    const token = Symbol('link-provider')
    this.providers.push({ provider, token })
    this.invalidate()
    return Object.freeze({
      dispose: () => this.removeProvider(token),
      token,
    })
  }

  async resolve(
    requestValue: LinkRequest,
    isRequestCurrent?: () => boolean,
    context?: LinkContext,
  ): Promise<LinkResolution<TEvent>> {
    this.ensureActive('resolve')
    const request = normalizeRequest(requestValue, context)
    const generation = this.invalidate()
    if (!this.canContinue(generation, isRequestCurrent)) return { generation }
    const { column, line, osc8Range, osc8Uri, row } = request
    if (osc8Uri !== undefined) {
      const range = osc8Range ?? { end: column, start: column }
      return { generation, hit: resolveOsc8(line, row, range, osc8Uri) }
    }
    const providers = this.providers.slice()
    const provided = await this.resolveProviders(providers, request, generation, isRequestCurrent)
    if (!this.canContinue(generation, isRequestCurrent)) return { generation }
    if (provided) return { generation, hit: provided }
    return { generation, hit: resolveBuiltInUrl<TEvent>(request) }
  }

  async findNext<TCell extends LinkDiscoveryCell>(
    cells: readonly TCell[],
    readRow: (cell: TCell) => LinkDiscoveryRow | undefined,
    isRequestCurrent: () => boolean,
  ): Promise<LinkDiscoveryHit<TEvent> | undefined> {
    this.ensureActive('findNext')
    const generation = this.invalidate()
    const isCurrent = () => this.canContinue(generation, isRequestCurrent)
    const providers = this.providers.slice()
    const rows = new Map<number, RowDiscoveryMemo<TEvent>>()
    for (const cell of cells) {
      if (!isCurrent()) return undefined
      const { column, row } = cell
      let memo = rows.get(row)
      if (!memo) {
        const source = readRow(cell)
        if (!source) continue
        if (!isCurrent()) return undefined
        memo = { source, providers: new Map(), builtInUrlSpans: [] }
        rows.set(row, memo)
      }
      const { line } = memo.source
      if (column < 0 || column >= line.cells.length) continue
      const osc8 = memo.source.getOsc8(column)
      if (osc8) {
        const hit = resolveOsc8<TEvent>(line, row, osc8.range, osc8.uri)
        return { cell, resolution: { generation, hit } }
      }
      if (!('logical' in memo)) memo.logical = memo.source.getLogicalLine()
      const request = { column, row, line, logical: memo.logical, urls: memo.source.urls }
      for (const entry of providers) {
        if (!isCurrent()) return undefined
        const cached = memo.providers.get(entry.token)
        const result = cached ?? (await this.readProvider(entry, request, isCurrent))
        if (!result || !isCurrent()) return undefined
        if (!cached) memo.providers.set(entry.token, result)
        const hit = this.matchProvider(entry, result, request, isCurrent)
        if (hit && isCurrent()) return { cell, resolution: { generation, hit } }
      }
      if (!isCurrent()) return undefined
      const hit = discoverBuiltInUrl(memo, request)
      if (hit) return { cell, resolution: { generation, hit } }
    }
    return undefined
  }

  async activate(resolution: LinkResolution<TEvent>, event: TEvent): Promise<boolean> {
    if (!this.isCurrent(resolution)) return false
    const hit = resolution.hit
    if (!hit) return false
    try {
      return await this.invokeActivation(hit, event)
    } catch (cause) {
      this.reportError({
        cause,
        operation: 'activate',
        providerToken: hit.source === 'provider' ? hit.providerToken : undefined,
        source: hit.source,
      })
      return false
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.providers.length = 0
    this.invalidate()
  }

  private ensureActive(operation: string): void {
    if (!this.disposed) return
    throw new Error(`LinkResolver.${operation} called after disposal`)
  }

  private async invokeActivation(hit: LinkHit<TEvent>, event: TEvent): Promise<boolean> {
    if (hit.source === 'provider') {
      await hit.activate(event)
      return true
    }
    if (!this.activateUri) return false
    await this.activateUri(hit.uri, event)
    return true
  }

  private removeProvider(token: symbol): void {
    if (this.disposed) return
    const index = this.providers.findIndex((entry) => entry.token === token)
    if (index < 0) return
    this.providers.splice(index, 1)
    this.invalidate()
  }

  private async readProvider(
    entry: ProviderEntry<TEvent>,
    request: NormalizedRequest,
    isCurrent: () => boolean,
  ): Promise<ProviderMemo<TEvent> | undefined> {
    try {
      const logical = request.logical ?? undefined
      const context = logical && {
        logicalLine: logical.line,
        bufferRow: logical.viewportFirstRow + request.row,
      }
      const links = await entry.provider.provideLinks(request.line, request.row, context)
      if (!isCurrent()) return undefined
      if (links !== undefined && !Array.isArray(links)) {
        throw new TypeError('provider.provideLinks must return an array or undefined')
      }
      return { links, errorReported: false }
    } catch (cause) {
      if (!isCurrent()) return undefined
      this.reportProviderError(entry.token, cause)
      return { errorReported: true }
    }
  }

  private matchProvider(
    entry: ProviderEntry<TEvent>,
    memo: ProviderMemo<TEvent>,
    request: NormalizedRequest,
    isCurrent: () => boolean,
  ): LinkHit<TEvent> | undefined {
    try {
      return resolveProvidedLink(memo.links, request, entry.token)
    } catch (cause) {
      if (!isCurrent() || memo.errorReported) return undefined
      memo.errorReported = true
      this.reportProviderError(entry.token, cause)
      return undefined
    }
  }

  private async resolveProviders(
    providers: readonly ProviderEntry<TEvent>[],
    request: NormalizedRequest,
    generation: number,
    isRequestCurrent?: () => boolean,
  ): Promise<LinkHit<TEvent> | undefined> {
    const isCurrent = () => this.canContinue(generation, isRequestCurrent)
    for (const entry of providers) {
      if (!isCurrent()) return undefined
      const memo = await this.readProvider(entry, request, isCurrent)
      if (!memo || !isCurrent()) return undefined
      const hit = this.matchProvider(entry, memo, request, isCurrent)
      if (hit) return hit
    }
    return undefined
  }

  private canContinue(generation: number, isRequestCurrent?: () => boolean): boolean {
    return !this.disposed && generation === this.generationValue && (isRequestCurrent?.() ?? true)
  }

  private reportProviderError(providerToken: symbol, cause: unknown): void {
    this.reportError({ cause, operation: 'provide', providerToken, source: 'provider' })
  }

  private reportError(error: LinkResolverError): void {
    try {
      const result = this.onError?.(error)
      void Promise.resolve(result).catch(() => {})
    } catch {
      return
    }
  }
}
