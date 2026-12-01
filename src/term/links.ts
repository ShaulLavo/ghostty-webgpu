import type { TerminalLogicalCell, TerminalLogicalLine } from '../core/types.js'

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
  readonly line: LinkLineSnapshot
  getOsc8(column: number): { readonly range: LinkRange; readonly uri: string } | undefined
  getLogicalLine(): ProjectedLogicalLinkLine | undefined
}

export interface LinkRequest extends LinkDiscoveryCell {
  readonly line: readonly LinkCell[]
  /** Native OSC 8 URI reported at the queried cell. */
  readonly osc8Range?: LinkRange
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

interface NormalizedRequest {
  readonly column: number
  readonly line: LinkLineSnapshot
  readonly osc8Range?: LinkRange
  readonly osc8Uri?: string
  readonly row: number
  readonly logical?: ProjectedLogicalLinkLine
}

interface ProviderEntry<TEvent> {
  readonly provider: LinkProvider<TEvent>
  readonly token: symbol
}

interface ProviderMemo<TEvent> {
  readonly links?: readonly ProvidedLink<TEvent>[]
  errorReported: boolean
}

interface BuiltInUrlSpan {
  readonly range: LinkRange
  readonly uri: string
}

interface RowDiscoveryMemo<TEvent> {
  readonly source: LinkDiscoveryRow
  readonly providers: Map<symbol, ProviderMemo<TEvent>>
  logical?: ProjectedLogicalLinkLine
  builtInUrlIter?: Iterator<RegExpMatchArray, unknown> | null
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

function normalizeRequest(
  request: LinkRequest,
  logical?: ProjectedLogicalLinkLine,
): NormalizedRequest {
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
  return { column, line, osc8Range, osc8Uri: request.osc8Uri, row, logical }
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

function logicalViewportRanges(
  logical: ProjectedLogicalLinkLine,
  start: number,
  end: number,
): readonly LinkViewportRange[] {
  const { cells } = logical.line
  const ranges: Array<{ row: number; start: number; end: number }> = []
  for (let index = firstCellEndingAfter(cells, start); index < cells.length; index += 1) {
    const cell = cells[index]!
    if (cell.textStart >= end) break
    const row = cell.y - logical.viewportFirstRow
    if (row >= logical.viewportRows) break
    if (row < 0) continue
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
  const ranges = logicalViewportRanges(logical, textStart, textEnd)
  const segment = ranges.find((span) => span.row === row && containsColumn(span, column))
  if (!segment) return undefined
  return {
    range: { start: segment.start, end: segment.end },
    row,
    text: logical.line.text.slice(textStart, textEnd),
    ...(ranges.length > 1 ? { viewportRanges: ranges } : {}),
  }
}

function resolveOsc8<TEvent>(
  line: LinkLineSnapshot,
  row: number,
  range: LinkRange,
  uri: string,
): LinkHit<TEvent> {
  if (uri.length === 0) throw new TypeError('osc8Uri must be non-empty')
  return {
    range,
    row,
    source: 'osc8',
    text: linkText(line, range),
    uri: uri.slice(),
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

function unmatchedClosingDelimiter(value: string, end: number, closing: string): boolean {
  const opening = closingDelimiters[closing]
  if (!opening) return false
  let balance = 0
  for (let index = 0; index < end - 1; index += 1) {
    const character = value[index]
    if (character === opening) {
      balance += 1
      continue
    }
    if (character !== closing) continue
    if (balance > 0) balance -= 1
  }
  return balance === 0
}

function trimUrl(value: string): string {
  let end = value.length
  while (end > 0) {
    const character = value[end - 1]!
    if (sentencePunctuation.includes(character)) {
      end -= 1
      continue
    }
    if (!unmatchedClosingDelimiter(value, end, character)) break
    end -= 1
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

function builtInUrlSpan(
  line: LinkLineSnapshot,
  match: RegExpMatchArray,
): BuiltInUrlSpan | undefined {
  const uri = trimUrl(match[0])
  if (uri.length === 0 || match.index === undefined) return undefined
  const range = rangeForTextSpan(line, match.index, match.index + uri.length)
  return range && { range, uri }
}

function urlHit<TEvent>({ range, uri }: BuiltInUrlSpan, row: number): LinkHit<TEvent> {
  return { range, row, source: 'url', text: uri, uri }
}

function resolveBuiltInUrl<TEvent>(request: NormalizedRequest): LinkHit<TEvent> | undefined {
  for (const match of request.line.text.matchAll(builtInUrlPattern)) {
    const span = builtInUrlSpan(request.line, match)
    if (span && containsColumn(span.range, request.column)) return urlHit(span, request.row)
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
  { column, row }: LinkDiscoveryCell,
): LinkHit<TEvent> | undefined {
  const spans = memo.builtInUrlSpans
  let span = firstUrlEndingAtOrAfter(spans, column)
  const { line } = memo.source
  if (memo.builtInUrlIter === undefined) memo.builtInUrlIter = line.text.matchAll(builtInUrlPattern)
  while (!span && memo.builtInUrlIter) {
    const next = memo.builtInUrlIter.next()
    if (next.done) {
      memo.builtInUrlIter = null
      break
    }
    const candidate = builtInUrlSpan(line, next.value)
    if (!candidate) continue
    spans.push(candidate)
    if (candidate.range.end >= column) span = candidate
  }
  if (span && containsColumn(span.range, column)) return urlHit(span, row)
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
    logical?: ProjectedLogicalLinkLine,
  ): Promise<LinkResolution<TEvent>> {
    this.ensureActive('resolve')
    const request = normalizeRequest(requestValue, logical)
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
      if (providers.length && memo.providers.size === 0) memo.logical = memo.source.getLogicalLine()
      const request = { column, row, line, logical: memo.logical }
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
      const hit = discoverBuiltInUrl(memo, cell)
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
      const logical = request.logical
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
