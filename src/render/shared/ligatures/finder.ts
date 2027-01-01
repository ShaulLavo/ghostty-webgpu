import type { TerminalFittedFont } from '../../../term/types.js'
import { type FontTableReader, maxFontBytes, readFontTables } from './font-tables.js'
import { createGsubShaper, type LigatureRange } from './gsub.js'

export type { LigatureRange } from './gsub.js'

/** Finds joined ranges in one style-uniform segment of single-code-point cells. */
export interface LigatureFinder {
  find(codepoints: readonly number[]): readonly LigatureRange[]
  /** Forgets answers found by drawing. A font's own table never changes. */
  reset?(): void
}

export type LigatureFontSource = string | URL | ArrayBuffer | ArrayBufferView

const noRanges: readonly LigatureRange[] = Object.freeze([])
const maxCachedSegments = 4_096
const keyChunkSize = 1_024

function segmentKey(codepoints: readonly number[]): string {
  if (codepoints.length <= keyChunkSize) return String.fromCodePoint(...codepoints)
  let key = ''
  for (let start = 0; start < codepoints.length; start += keyChunkSize)
    key += String.fromCodePoint(...codepoints.slice(start, start + keyChunkSize))
  return key
}

class CachedFinder implements LigatureFinder {
  private readonly cache = new Map<string, readonly LigatureRange[]>()

  constructor(
    private readonly compute: (codepoints: readonly number[]) => LigatureRange[],
    private readonly forget?: () => void,
  ) {}

  reset(): void {
    if (!this.forget) return
    this.cache.clear()
    this.forget()
  }

  find(codepoints: readonly number[]): readonly LigatureRange[] {
    if (codepoints.length < 2) return noRanges
    const key = segmentKey(codepoints)
    const cached = this.cache.get(key)
    if (cached) return cached
    if (this.cache.size >= maxCachedSegments) this.cache.clear()
    const ranges = this.compute(codepoints)
    const result = ranges.length === 0 ? noRanges : ranges
    this.cache.set(key, result)
    return result
  }
}

async function readFontStream(
  reader: ReadableStreamDefaultReader<Uint8Array>,
): Promise<Uint8Array> {
  let output = new Uint8Array(0)
  let written = 0
  for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
    const required = written + chunk.value.byteLength
    if (required > maxFontBytes) throw new RangeError('font file exceeds the size limit')
    if (required > output.byteLength) {
      const grown = new Uint8Array(
        Math.min(maxFontBytes, Math.max(required, output.byteLength * 2)),
      )
      grown.set(output.subarray(0, written))
      output = grown
    }
    output.set(chunk.value, written)
    written = required
  }
  return output.subarray(0, written)
}

async function sourceBytes(source: LigatureFontSource): Promise<Uint8Array> {
  if (source instanceof ArrayBuffer) return new Uint8Array(source)
  if (ArrayBuffer.isView(source))
    return new Uint8Array(source.buffer, source.byteOffset, source.byteLength)
  const response = await fetch(source)
  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    throw new Error(`Unable to load the ligature font: HTTP ${response.status}`)
  }
  const length = response.headers.get('Content-Length')
  if (length !== null && /^\d+$/.test(length) && Number(length) > maxFontBytes) {
    await response.body?.cancel().catch(() => {})
    throw new RangeError('font file exceeds the size limit')
  }
  if (!response.body) throw new Error('Unable to load the ligature font: missing response body')
  const reader = response.body.getReader()
  try {
    return await readFontStream(reader)
  } catch (error) {
    await reader.cancel().catch(() => {})
    throw error
  }
}

/** Reads the primary font's GSUB joining features; a font without them finds no ranges. */
export async function loadGsubLigatureFinder(
  source: LigatureFontSource | FontTableReader,
): Promise<LigatureFinder> {
  const tables =
    typeof source === 'function' ? await source() : await readFontTables(await sourceBytes(source))
  const shaper = createGsubShaper(tables)
  if (!shaper) return new CachedFinder(() => [])
  return new CachedFinder((codepoints) => shaper.ranges(codepoints))
}

// Common programming ligatures; each is confirmed against the browser's own shaping before use.
const probeTokens = Array.from(
  new Set(
    (
      '<!-- <==> <=> <== ==> === !== =/= <-> --> <-- >>= <<= >>> <<< ||= ::= ... ..< ' +
      '-> <- => <= >= == != >> << && || |> <| :: := =: .. ?. ?? ?: !! ++ -- ** */ /* // ' +
      '/= /> </ <> ~> <~ ~~ -< >- |= &= ^= ## #{ #[ #( %% <$ $> <* *> <+ +> =~ !~ ;; __'
    ).split(' '),
  ),
)
probeTokens.sort((left, right) => right.length - left.length)

type ProbeContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D

// A page canvas draws with the fonts of its document, an offscreen one with those of its realm.
function probeCanvas(owner?: Document): OffscreenCanvas | HTMLCanvasElement | undefined {
  if (owner) return owner.createElement('canvas')
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(1, 1)
  if (typeof document === 'undefined') return undefined
  return document.createElement('canvas')
}

function probeContext(
  font: TerminalFittedFont,
  size: number,
  root?: HTMLElement,
): ProbeContext | undefined {
  const canvas = probeCanvas(root?.ownerDocument)
  const context = canvas?.getContext('2d', { willReadFrequently: true }) as ProbeContext | null
  if (!canvas || !context) return undefined
  canvas.width = size * 8
  canvas.height = size * 3
  context.font = `${font.settings.weight} ${size}px ${font.settings.family}`
  context.textAlign = 'left'
  context.textBaseline = 'alphabetic'
  context.fillStyle = '#ffffff'
  return context
}

function drawProbe(
  context: ProbeContext,
  token: string,
  joined: boolean,
  size: number,
): Uint8ClampedArray {
  const { width, height } = context.canvas
  context.clearRect(0, 0, width, height)
  const baseline = Math.ceil(size * 1.5)
  if (joined) {
    context.fillText(token, size, baseline)
    return context.getImageData(0, 0, width, height).data
  }
  let x = size
  for (const character of token) {
    context.fillText(character, x, baseline)
    x += context.measureText(character).width
  }
  return context.getImageData(0, 0, width, height).data
}

function shapesTogether(context: ProbeContext, token: string, size: number): boolean {
  const joined = drawProbe(context, token, true, size)
  const separate = drawProbe(context, token, false, size)
  for (let index = 3; index < joined.length; index += 4) {
    if (Math.abs(joined[index]! - separate[index]!) > 64) return true
  }
  return false
}

/**
 * Fallback without font bytes: a fixed list of programming ligatures, each kept only when the
 * browser draws it differently from its separate characters in the regular face. They are drawn
 * with the fonts of the document `root` is in at that time; a worker omits it.
 */
export function createProbeLigatureFinder(
  font: TerminalFittedFont,
  root?: HTMLElement,
): LigatureFinder {
  const size = Math.max(8, Math.round(font.settings.size * 2))
  let context: ProbeContext | undefined
  const verdicts = new Map<string, boolean>()
  const joins = (token: string) => {
    let verdict = verdicts.get(token)
    if (verdict === undefined) {
      context ??= probeContext(font, size, root)
      verdict = context !== undefined && shapesTogether(context, token, size)
      verdicts.set(token, verdict)
    }
    return verdict
  }
  const compute = (codepoints: readonly number[]) => {
    // One code unit per code point keeps string offsets equal to cell offsets.
    const text = codepoints
      .map((point) => (point < 128 ? String.fromCharCode(point) : '\u0000'))
      .join('')
    const ranges: [number, number][] = []
    for (let index = 0; index < text.length;) {
      const token = probeTokens.find(
        (candidate) => text.startsWith(candidate, index) && joins(candidate),
      )
      if (!token) {
        index += 1
        continue
      }
      ranges.push([index, index + token.length])
      index += token.length
    }
    return ranges
  }
  // A new canvas sees the document the root is in now, and WebKit resolves the font again.
  const forget = () => {
    context = undefined
    verdicts.clear()
  }
  return new CachedFinder(compute, forget)
}

/** `true` joins with the font's own tables when the host knows its bytes, else the probe list. */
export type TerminalLigatures = boolean | { readonly font: LigatureFontSource }

export async function resolveLigatureFinder(
  option: TerminalLigatures | undefined,
  font: TerminalFittedFont,
  knownSource?: LigatureFontSource | FontTableReader,
): Promise<LigatureFinder | undefined> {
  if (!option) return undefined
  if (option !== true) return loadGsubLigatureFinder(option.font)
  if (knownSource === undefined) return createProbeLigatureFinder(font)
  // An engine without WOFF2 decompression still joins through the probe list.
  return loadGsubLigatureFinder(knownSource).catch(() => createProbeLigatureFinder(font))
}
