import type { FontTables } from './font-tables.js'

/** Half-open code point offsets that must be drawn as one shaped string. */
export type LigatureRange = readonly [start: number, end: number]

interface Glyph {
  id: number
  start: number
  end: number
}

interface Application {
  /** Glyphs consumed at the matched position after substitution. */
  advance: number
  changed: boolean
  contextStart: number
  contextEnd: number
}

type Subtable = (glyphs: Glyph[], index: number, depth: number) => Application | undefined

interface Lookup {
  readonly reverse: boolean
  /** Glyphs at which any subtable can match; other positions skip the lookup. */
  readonly starts: ReadonlySet<number>
  readonly subtables: readonly Subtable[]
}

// Features a browser applies by default to horizontal Latin text and that can join glyphs.
const joiningFeatures = new Set(['calt', 'clig', 'liga', 'rlig'])
const maxNestedDepth = 8
// Bounds for hostile or broken fonts: parsed coverage entries per font, subtable calls per segment.
const maxExpandedEntries = 1_000_000
const maxSegmentWork = 100_000

class ExpansionBudget {
  private remaining = maxExpandedEntries

  spend(entries: number): void {
    this.remaining -= entries
    if (this.remaining < 0) throw new RangeError('GSUB tables exceed the ligature parsing budget')
  }
}

const workExhausted = new Error('GSUB segment work budget exhausted')

type Coverage = ReadonlyMap<number, number>
type ClassDef = (glyph: number) => number

function readCoverage(view: DataView, offset: number, budget: ExpansionBudget): Coverage {
  const map = new Map<number, number>()
  const format = view.getUint16(offset)
  const count = view.getUint16(offset + 2)
  if (format === 1) {
    budget.spend(count)
    for (let index = 0; index < count; index += 1)
      map.set(view.getUint16(offset + 4 + index * 2), index)
    return map
  }
  if (format !== 2) throw new RangeError(`unsupported GSUB coverage format ${format}`)
  for (let range = 0; range < count; range += 1) {
    const record = offset + 4 + range * 6
    const first = view.getUint16(record)
    const last = view.getUint16(record + 2)
    const base = view.getUint16(record + 4)
    if (last < first) throw new RangeError('GSUB coverage range ends before it starts')
    budget.spend(last - first + 1)
    for (let glyph = first; glyph <= last; glyph += 1) map.set(glyph, base + glyph - first)
  }
  return map
}

function readClassDef(view: DataView, offset: number, budget: ExpansionBudget): ClassDef {
  const map = new Map<number, number>()
  const format = view.getUint16(offset)
  if (format === 1) {
    const first = view.getUint16(offset + 2)
    const count = view.getUint16(offset + 4)
    budget.spend(count)
    for (let index = 0; index < count; index += 1)
      map.set(first + index, view.getUint16(offset + 6 + index * 2))
    return (glyph) => map.get(glyph) ?? 0
  }
  if (format !== 2) throw new RangeError(`unsupported GSUB class definition format ${format}`)
  const count = view.getUint16(offset + 2)
  for (let range = 0; range < count; range += 1) {
    const record = offset + 4 + range * 6
    const first = view.getUint16(record)
    const last = view.getUint16(record + 2)
    const value = view.getUint16(record + 4)
    if (last < first) throw new RangeError('GSUB class range ends before it starts')
    budget.spend(last - first + 1)
    for (let glyph = first; glyph <= last; glyph += 1) map.set(glyph, value)
  }
  return (glyph) => map.get(glyph) ?? 0
}

function readUint16s(view: DataView, offset: number, count: number): number[] {
  return Array.from({ length: count }, (_, index) => view.getUint16(offset + index * 2))
}

interface SequenceRecord {
  readonly sequence: number
  readonly lookup: number
}

function readRecords(view: DataView, offset: number, count: number): SequenceRecord[] {
  return Array.from({ length: count }, (_, index) => ({
    sequence: view.getUint16(offset + index * 4),
    lookup: view.getUint16(offset + index * 4 + 2),
  }))
}

type Matcher = (glyph: number) => boolean
// The first input glyph already matched the subtable coverage.
const coveredGlyph: Matcher = () => true

interface ContextRule {
  readonly backtrack: readonly Matcher[]
  readonly input: readonly Matcher[]
  readonly lookahead: readonly Matcher[]
  readonly records: readonly SequenceRecord[]
}

const noRules: readonly ContextRule[] = []

class GsubTable {
  private readonly lookups: (Lookup | undefined)[] = []
  private readonly lookupOffsets: number[]
  private readonly budget = new ExpansionBudget()
  private readonly referenced = new Set<number>()
  private readonly lookupsByStarter = new Map<number, number[]>()
  private readonly seenStarters = new Set<number>()
  private scheduled = new Uint8Array(0)
  private work = 0
  readonly active: readonly number[]

  constructor(private readonly view: DataView) {
    const lookupList = view.getUint16(8)
    const count = view.getUint16(lookupList)
    this.lookupOffsets = readUint16s(view, lookupList + 2, count).map((value) => lookupList + value)
    this.active = this.activeLookups()
  }

  private activeLookups(): number[] {
    const view = this.view
    const scripts = view.getUint16(4)
    const features = view.getUint16(6)
    const langSys = this.defaultLangSys(scripts)
    if (langSys === undefined) return []
    const required = view.getUint16(langSys + 2)
    const featureCount = view.getUint16(langSys + 4)
    const indices = readUint16s(view, langSys + 6, featureCount)
    if (required !== 0xffff) indices.push(required)
    const lookups = new Set<number>()
    for (const featureIndex of indices) {
      const record = features + 2 + featureIndex * 6
      const name = String.fromCharCode(...readBytes(view, record, 4))
      if (!joiningFeatures.has(name)) continue
      const feature = features + view.getUint16(record + 4)
      const lookupCount = view.getUint16(feature + 2)
      for (const lookup of readUint16s(view, feature + 4, lookupCount)) lookups.add(lookup)
    }
    const sorted = Array.from(lookups)
    sorted.sort((left, right) => left - right)
    return sorted
  }

  private defaultLangSys(scripts: number): number | undefined {
    const view = this.view
    const count = view.getUint16(scripts)
    const records = Array.from({ length: count }, (_, index) => ({
      name: String.fromCharCode(...readBytes(view, scripts + 2 + index * 6, 4)),
      offset: scripts + view.getUint16(scripts + 2 + index * 6 + 4),
    }))
    const script =
      records.find((record) => record.name === 'DFLT') ??
      records.find((record) => record.name === 'latn') ??
      records[0]
    if (!script) return undefined
    const offset = view.getUint16(script.offset)
    return offset === 0 ? undefined : script.offset + offset
  }

  /** Parses every lookup reachable from the active features, so bad data fails at load time. */
  validate(): void {
    const pending = Array.from(this.active)
    const seen = new Set<number>()
    for (let index = pending.pop(); index !== undefined; index = pending.pop()) {
      if (seen.has(index)) continue
      seen.add(index)
      this.lookup(index)
      for (const nested of this.referenced) if (!seen.has(nested)) pending.push(nested)
    }
  }

  indexLookups(lookups: readonly Lookup[]): void {
    this.scheduled = new Uint8Array(lookups.length)
    for (let index = 0; index < lookups.length; index += 1) {
      for (const glyph of lookups[index]!.starts) {
        const indices = this.lookupsByStarter.get(glyph)
        if (indices) indices.push(index)
        else this.lookupsByStarter.set(glyph, [index])
      }
    }
  }

  startSegment(glyphIds: readonly number[]): Uint8Array | undefined {
    this.work = maxSegmentWork
    this.scheduled.fill(0)
    this.seenStarters.clear()
    for (let index = 0; index < glyphIds.length; index += 1) this.scheduleGlyph(glyphIds[index]!)
    if (this.seenStarters.size > 0) return this.scheduled
    return undefined
  }

  private scheduleGlyph(glyph: number): void {
    const indices = this.lookupsByStarter.get(glyph)
    if (indices === undefined || this.seenStarters.has(glyph)) return
    this.seenStarters.add(glyph)
    for (let index = 0; index < indices.length; index += 1) this.scheduled[indices[index]!] = 1
  }

  private coverage(offset: number): Coverage {
    return readCoverage(this.view, offset, this.budget)
  }

  private classDef(offset: number): ClassDef {
    return readClassDef(this.view, offset, this.budget)
  }

  private records(offset: number, count: number): SequenceRecord[] {
    const records = readRecords(this.view, offset, count)
    for (const record of records) this.referenced.add(record.lookup)
    return records
  }

  lookup(index: number): Lookup | undefined {
    if (index in this.lookups) return this.lookups[index]
    const offset = this.lookupOffsets[index]
    const lookup = offset === undefined ? undefined : this.readLookup(offset)
    this.lookups[index] = lookup
    return lookup
  }

  private readLookup(offset: number): Lookup {
    const view = this.view
    const lookupType = view.getUint16(offset)
    const count = view.getUint16(offset + 4)
    const subtables: Subtable[] = []
    const starts = new Set<number>()
    let type = lookupType
    for (const relative of readUint16s(view, offset + 6, count)) {
      let subtable = offset + relative
      if (lookupType === 7) {
        type = view.getUint16(subtable + 2)
        subtable += view.getUint32(subtable + 4)
      }
      const parsed = this.readSubtable(type, subtable)
      if (!parsed) continue
      subtables.push((glyphs, position, depth) => {
        this.work -= 1
        if (this.work < 0) throw workExhausted
        return parsed(glyphs, position, depth)
      })
      for (const glyph of this.firstCoverage(type, subtable).keys()) starts.add(glyph)
    }
    return { reverse: type === 8, starts, subtables }
  }

  private firstCoverage(type: number, offset: number): Coverage {
    const view = this.view
    const format = view.getUint16(offset)
    if (type === 5 && format === 3) return this.coverage(offset + view.getUint16(offset + 6))
    if (type !== 6 || format !== 3) return this.coverage(offset + view.getUint16(offset + 2))
    const backtrack = view.getUint16(offset + 2)
    return this.coverage(offset + view.getUint16(offset + 6 + backtrack * 2))
  }

  private readSubtable(type: number, offset: number): Subtable | undefined {
    const format = this.view.getUint16(offset)
    if (type === 1) return this.single(offset, format)
    if (type === 2) return this.multiple(offset)
    if (type === 4) return this.ligature(offset)
    if (type === 5 || type === 6) return this.context(type === 6, offset, format)
    if (type === 8) return this.reverseChain(offset)
    return undefined
  }

  private single(offset: number, format: number): Subtable {
    const view = this.view
    const coverage = this.coverage(offset + view.getUint16(offset + 2))
    const delta = format === 1 ? view.getInt16(offset + 4) : 0
    const substitutes =
      format === 2 ? readUint16s(view, offset + 6, view.getUint16(offset + 4)) : []
    return (glyphs, index) => {
      const glyph = glyphs[index]!
      const covered = coverage.get(glyph.id)
      if (covered === undefined) return undefined
      const next = format === 1 ? (glyph.id + delta) & 0xffff : substitutes[covered]
      if (next === undefined) return undefined
      const changed = next !== glyph.id
      glyph.id = next
      if (changed) this.scheduleGlyph(next)
      return { advance: 1, changed, contextStart: glyph.start, contextEnd: glyph.end }
    }
  }

  private multiple(offset: number): Subtable {
    const view = this.view
    const coverage = this.coverage(offset + view.getUint16(offset + 2))
    const sequences = readUint16s(view, offset + 6, view.getUint16(offset + 4)).map((relative) =>
      readUint16s(view, offset + relative + 2, view.getUint16(offset + relative)),
    )
    return (glyphs, index) => {
      const glyph = glyphs[index]!
      const covered = coverage.get(glyph.id)
      const sequence = covered === undefined ? undefined : sequences[covered]
      if (!sequence || sequence.length === 0) return undefined
      for (let position = 0; position < sequence.length; position += 1)
        this.scheduleGlyph(sequence[position]!)
      const replacement = sequence.map((id) => ({ id, start: glyph.start, end: glyph.end }))
      glyphs.splice(index, 1, ...replacement)
      return {
        advance: replacement.length,
        changed: true,
        contextStart: glyph.start,
        contextEnd: glyph.end,
      }
    }
  }

  private ligature(offset: number): Subtable {
    const view = this.view
    const coverage = this.coverage(offset + view.getUint16(offset + 2))
    const sets = readUint16s(view, offset + 6, view.getUint16(offset + 4)).map((relative) => {
      const set = offset + relative
      return readUint16s(view, set + 2, view.getUint16(set)).map((ligature) => {
        const record = set + ligature
        const components = view.getUint16(record + 2)
        return {
          glyph: view.getUint16(record),
          components: readUint16s(view, record + 4, components - 1),
        }
      })
    })
    return (glyphs, index) => {
      const covered = coverage.get(glyphs[index]!.id)
      const set = covered === undefined ? undefined : sets[covered]
      if (!set) return undefined
      for (const candidate of set) {
        const length = candidate.components.length + 1
        if (index + length > glyphs.length) continue
        if (!matchComponents(glyphs, index + 1, candidate.components)) continue
        const start = glyphs[index]!.start
        const end = glyphs[index + length - 1]!.end
        glyphs.splice(index, length, { id: candidate.glyph, start, end })
        this.scheduleGlyph(candidate.glyph)
        return { advance: 1, changed: true, contextStart: start, contextEnd: end }
      }
      return undefined
    }
  }

  private context(chained: boolean, offset: number, format: number): Subtable | undefined {
    const rules = chained ? this.chainedRules(offset, format) : this.contextRules(offset, format)
    if (!rules) return undefined
    return (glyphs, index, depth) => {
      const candidates = rules.candidates(glyphs[index]!.id)
      for (const rule of candidates) {
        const applied = this.applyRule(rule, glyphs, index, depth)
        if (applied) return applied
      }
      return undefined
    }
  }

  private applyRule(
    rule: ContextRule,
    glyphs: Glyph[],
    index: number,
    depth: number,
  ): Application | undefined {
    const first = index - rule.backtrack.length
    const last = index + rule.input.length + rule.lookahead.length
    if (first < 0 || last > glyphs.length) return undefined
    for (let position = 0; position < rule.backtrack.length; position += 1) {
      if (!rule.backtrack[position]!(glyphs[index - 1 - position]!.id)) return undefined
    }
    for (let position = 0; position < rule.input.length; position += 1) {
      if (!rule.input[position]!(glyphs[index + position]!.id)) return undefined
    }
    const lookaheadStart = index + rule.input.length
    for (let position = 0; position < rule.lookahead.length; position += 1) {
      if (!rule.lookahead[position]!(glyphs[lookaheadStart + position]!.id)) return undefined
    }
    const contextStart = glyphs[first]!.start
    const contextEnd = glyphs[last - 1]!.end
    const before = glyphs.length
    let changed = false
    for (const record of rule.records) {
      const position = index + record.sequence
      if (position >= glyphs.length) continue
      const nested = this.applyNested(record.lookup, glyphs, position, depth + 1)
      changed = changed || nested
    }
    const advance = Math.max(1, rule.input.length + glyphs.length - before)
    return { advance, changed, contextStart, contextEnd }
  }

  applyNested(lookupIndex: number, glyphs: Glyph[], position: number, depth: number): boolean {
    if (depth > maxNestedDepth) return false
    const lookup = this.lookup(lookupIndex)
    if (!lookup) return false
    for (const subtable of lookup.subtables) {
      const applied = subtable(glyphs, position, depth)
      if (applied) return applied.changed
    }
    return false
  }

  private contextRules(offset: number, format: number): RuleIndex | undefined {
    const view = this.view
    if (format === 3) {
      const count = view.getUint16(offset + 2)
      const records = view.getUint16(offset + 4)
      const coverages = readUint16s(view, offset + 6, count).map((value) =>
        this.coverage(offset + value),
      )
      const rule: ContextRule = {
        backtrack: [],
        input: coverages.map((coverage) => (glyph: number) => coverage.has(glyph)),
        lookahead: [],
        records: this.records(offset + 6 + count * 2, records),
      }
      const firstCoverage = coverages[0]
      const candidates = [rule]
      return { candidates: (glyph) => (firstCoverage?.has(glyph) ? candidates : noRules) }
    }
    const coverage = this.coverage(offset + view.getUint16(offset + 2))
    const classDef = format === 2 ? this.classDef(offset + view.getUint16(offset + 4)) : undefined
    const setsOffset = offset + (format === 2 ? 6 : 4)
    const sets = readUint16s(view, setsOffset + 2, view.getUint16(setsOffset)).map((relative) =>
      relative === 0 ? [] : this.contextRuleSet(offset + relative, classDef),
    )
    return {
      candidates: (glyph) => {
        const covered = coverage.get(glyph)
        if (covered === undefined) return noRules
        return sets[classDef ? classDef(glyph) : covered] ?? noRules
      },
    }
  }

  private contextRuleSet(offset: number, classDef: ClassDef | undefined): ContextRule[] {
    const view = this.view
    return readUint16s(view, offset + 2, view.getUint16(offset)).map((relative) => {
      const rule = offset + relative
      const glyphCount = view.getUint16(rule)
      const recordCount = view.getUint16(rule + 2)
      const values = readUint16s(view, rule + 4, glyphCount - 1)
      return {
        backtrack: [],
        input: [coveredGlyph].concat(values.map((value) => valueMatcher(value, classDef))),
        lookahead: [],
        records: this.records(rule + 4 + (glyphCount - 1) * 2, recordCount),
      }
    })
  }

  private chainedRules(offset: number, format: number): RuleIndex | undefined {
    const view = this.view
    if (format === 3) return this.chainedCoverageRule(offset)
    const coverage = this.coverage(offset + view.getUint16(offset + 2))
    const classes =
      format === 2
        ? [4, 6, 8].map((field) => this.classDef(offset + view.getUint16(offset + field)))
        : undefined
    const setsOffset = offset + (format === 2 ? 10 : 4)
    const sets = readUint16s(view, setsOffset + 2, view.getUint16(setsOffset)).map((relative) =>
      relative === 0 ? [] : this.chainedRuleSet(offset + relative, classes),
    )
    return {
      candidates: (glyph) => {
        const covered = coverage.get(glyph)
        if (covered === undefined) return noRules
        return sets[classes ? classes[1]!(glyph) : covered] ?? noRules
      },
    }
  }

  private chainedRuleSet(offset: number, classes: ClassDef[] | undefined): ContextRule[] {
    const view = this.view
    return readUint16s(view, offset + 2, view.getUint16(offset)).map((relative) => {
      let cursor = offset + relative
      const backtrackCount = view.getUint16(cursor)
      const backtrack = readUint16s(view, cursor + 2, backtrackCount)
      cursor += 2 + backtrackCount * 2
      const inputCount = view.getUint16(cursor)
      const input = readUint16s(view, cursor + 2, inputCount - 1)
      cursor += 2 + (inputCount - 1) * 2
      const lookaheadCount = view.getUint16(cursor)
      const lookahead = readUint16s(view, cursor + 2, lookaheadCount)
      cursor += 2 + lookaheadCount * 2
      return {
        backtrack: backtrack.map((value) => valueMatcher(value, classes?.[0])),
        input: [coveredGlyph].concat(input.map((value) => valueMatcher(value, classes?.[1]))),
        lookahead: lookahead.map((value) => valueMatcher(value, classes?.[2])),
        records: this.records(cursor + 2, view.getUint16(cursor)),
      }
    })
  }

  private chainedCoverageRule(offset: number): RuleIndex {
    const view = this.view
    let cursor = offset + 2
    const lists: Coverage[][] = []
    for (let list = 0; list < 3; list += 1) {
      const count = view.getUint16(cursor)
      lists.push(readUint16s(view, cursor + 2, count).map((value) => this.coverage(offset + value)))
      cursor += 2 + count * 2
    }
    const [backtrack, input, lookahead] = lists as [Coverage[], Coverage[], Coverage[]]
    const matcher = (coverage: Coverage) => (glyph: number) => coverage.has(glyph)
    const rule: ContextRule = {
      backtrack: backtrack.map(matcher),
      input: input.map(matcher),
      lookahead: lookahead.map(matcher),
      records: this.records(cursor + 2, view.getUint16(cursor)),
    }
    const first = input[0]
    const candidates = [rule]
    return { candidates: (glyph) => (first?.has(glyph) ? candidates : noRules) }
  }

  private reverseChain(offset: number): Subtable {
    const view = this.view
    const coverage = this.coverage(offset + view.getUint16(offset + 2))
    let cursor = offset + 4
    const lists: Coverage[][] = []
    for (let list = 0; list < 2; list += 1) {
      const count = view.getUint16(cursor)
      lists.push(readUint16s(view, cursor + 2, count).map((value) => this.coverage(offset + value)))
      cursor += 2 + count * 2
    }
    const [backtrack, lookahead] = lists as [Coverage[], Coverage[]]
    const substitutes = readUint16s(view, cursor + 2, view.getUint16(cursor))
    return (glyphs, index) => {
      const glyph = glyphs[index]!
      const covered = coverage.get(glyph.id)
      if (covered === undefined) return undefined
      const first = index - backtrack.length
      const last = index + 1 + lookahead.length
      if (first < 0 || last > glyphs.length) return undefined
      for (let position = 0; position < backtrack.length; position += 1) {
        if (!backtrack[position]!.has(glyphs[index - 1 - position]!.id)) return undefined
      }
      for (let position = 0; position < lookahead.length; position += 1) {
        if (!lookahead[position]!.has(glyphs[index + 1 + position]!.id)) return undefined
      }
      const next = substitutes[covered]
      if (next === undefined) return undefined
      const changed = next !== glyph.id
      glyph.id = next
      if (changed) this.scheduleGlyph(next)
      return {
        advance: 1,
        changed,
        contextStart: glyphs[first]!.start,
        contextEnd: glyphs[last - 1]!.end,
      }
    }
  }
}

function matchComponents(
  glyphs: readonly Glyph[],
  start: number,
  components: readonly number[],
): boolean {
  for (let position = 0; position < components.length; position += 1) {
    if (glyphs[start + position]!.id !== components[position]) return false
  }
  return true
}

interface RuleIndex {
  candidates(glyph: number): readonly ContextRule[]
}

function valueMatcher(value: number, classDef: ClassDef | undefined): Matcher {
  if (classDef) return (glyph) => classDef(glyph) === value
  return (glyph) => glyph === value
}

function readBytes(view: DataView, offset: number, length: number): number[] {
  return Array.from({ length }, (_, index) => view.getUint8(offset + index))
}

function readCmap(view: DataView): (codepoint: number) => number {
  const count = view.getUint16(2)
  const subtables = Array.from({ length: count }, (_, index) => ({
    platform: view.getUint16(4 + index * 8),
    encoding: view.getUint16(6 + index * 8),
    offset: view.getUint32(8 + index * 8),
  }))
  const formatOf = (offset: number) => view.getUint16(offset)
  const full = subtables.find((table) => formatOf(table.offset) === 12)
  if (full) return cacheAsciiCmap(cmapFormat12(view, full.offset))
  const unicode = subtables.find(
    (table) => formatOf(table.offset) === 4 && (table.platform === 0 || table.platform === 3),
  )
  if (unicode) return cacheAsciiCmap(cmapFormat4(view, unicode.offset))
  return () => 0
}

function cacheAsciiCmap(glyphOf: (codepoint: number) => number): (codepoint: number) => number {
  const ascii = new Uint16Array(128)
  for (let code = 0; code < ascii.length; code += 1) {
    const glyph = glyphOf(code)
    if (glyph > 0xffff) return glyphOf
    ascii[code] = glyph
  }
  return (codepoint) =>
    codepoint < 128 && codepoint >>> 0 === codepoint ? ascii[codepoint]! : glyphOf(codepoint)
}

function cmapFormat12(view: DataView, offset: number): (codepoint: number) => number {
  const groups = view.getUint32(offset + 12)
  return (codepoint) => {
    let low = 0
    let high = groups - 1
    while (low <= high) {
      const middle = (low + high) >> 1
      const record = offset + 16 + middle * 12
      if (codepoint < view.getUint32(record)) high = middle - 1
      else if (codepoint > view.getUint32(record + 4)) low = middle + 1
      else return view.getUint32(record + 8) + codepoint - view.getUint32(record)
    }
    return 0
  }
}

function cmapFormat4(view: DataView, offset: number): (codepoint: number) => number {
  const segments = view.getUint16(offset + 6) / 2
  const ends = offset + 14
  const starts = ends + segments * 2 + 2
  const deltas = starts + segments * 2
  const rangeOffsets = deltas + segments * 2
  return (codepoint) => {
    if (codepoint > 0xffff) return 0
    for (let segment = 0; segment < segments; segment += 1) {
      if (codepoint > view.getUint16(ends + segment * 2)) continue
      const start = view.getUint16(starts + segment * 2)
      if (codepoint < start) return 0
      const delta = view.getInt16(deltas + segment * 2)
      const rangeOffset = view.getUint16(rangeOffsets + segment * 2)
      if (rangeOffset === 0) return (codepoint + delta) & 0xffff
      const glyphOffset = rangeOffsets + segment * 2 + rangeOffset + (codepoint - start) * 2
      const glyph = view.getUint16(glyphOffset)
      return glyph === 0 ? 0 : (glyph + delta) & 0xffff
    }
    return 0
  }
}

function mergeRange(ranges: [number, number][], start: number, end: number): void {
  for (let index = 0; index < ranges.length; index += 1) {
    const range = ranges[index]!
    if (end <= range[0] || start >= range[1]) continue
    ranges.splice(index, 1)
    mergeRange(ranges, Math.min(start, range[0]), Math.max(end, range[1]))
    return
  }
  ranges.push([start, end])
}

export interface GsubShaper {
  /** Ranges of at least two code points that the font's joining features substitute together. */
  ranges(codepoints: readonly number[]): LigatureRange[]
}

/** Parses every reachable lookup up front; malformed or oversized tables throw here, not later. */
export function createGsubShaper(tables: FontTables): GsubShaper | undefined {
  if (!tables.cmap || !tables.gsub) return undefined
  const glyphOf = readCmap(tables.cmap)
  const gsub = new GsubTable(tables.gsub)
  if (gsub.active.length === 0) return undefined
  gsub.validate()
  const lookups = gsub.active.flatMap((index) => gsub.lookup(index) ?? [])
  gsub.indexLookups(lookups)
  return {
    ranges(codepoints) {
      return shapeSegment(codepoints.map(glyphOf), gsub, lookups)
    },
  }
}

function shapeSegment(
  glyphIds: readonly number[],
  gsub: GsubTable,
  lookups: readonly Lookup[],
): LigatureRange[] {
  const scheduled = gsub.startSegment(glyphIds)
  if (!scheduled) return []
  const glyphs = glyphIds.map((id, start) => ({ id, start, end: start + 1 }))
  const ranges: [number, number][] = []
  try {
    // Substitutions may schedule later lookups, so read the flags in font order.
    for (let index = 0; index < scheduled.length; index += 1) {
      if (scheduled[index]) applyLookup(lookups[index]!, glyphs, ranges)
    }
  } catch (cause) {
    if (cause === workExhausted) return []
    throw cause
  }
  const ligatures = ranges.filter(([start, end]) => end - start > 1)
  ligatures.sort((left, right) => left[0] - right[0])
  return ligatures
}

function applyLookup(lookup: Lookup, glyphs: Glyph[], ranges: [number, number][]): void {
  if (lookup.reverse) {
    for (let index = glyphs.length - 1; index >= 0; index -= 1) {
      if (!lookup.starts.has(glyphs[index]!.id)) continue
      const applied = firstApplication(lookup, glyphs, index)
      if (applied?.changed) mergeRange(ranges, applied.contextStart, applied.contextEnd)
    }
    return
  }
  for (let index = 0; index < glyphs.length;) {
    if (!lookup.starts.has(glyphs[index]!.id)) {
      index += 1
      continue
    }
    const applied = firstApplication(lookup, glyphs, index)
    if (applied?.changed) mergeRange(ranges, applied.contextStart, applied.contextEnd)
    index += applied ? applied.advance : 1
  }
}

function firstApplication(lookup: Lookup, glyphs: Glyph[], index: number): Application | undefined {
  for (const subtable of lookup.subtables) {
    const applied = subtable(glyphs, index, 0)
    if (applied) return applied
  }
  return undefined
}
