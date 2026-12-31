// Programming ligatures join the visible ASCII characters.
const firstCodepoint = 0x21
const lastCodepoint = 0x7e

function parseRange(range: string): readonly [first: number, last: number] {
  const [first = '', last = first] = range.trim().slice('U+'.length).split('-')
  return [Number.parseInt(first, 16), Number.parseInt(last, 16)]
}

function coveredCharacters(face: Pick<FontFace, 'unicodeRange'>): number {
  const ranges = face.unicodeRange.split(',').map(parseRange)
  let covered = 0
  for (let codepoint = firstCodepoint; codepoint <= lastCodepoint; codepoint += 1) {
    if (ranges.some(([first, last]) => first <= codepoint && codepoint <= last)) covered += 1
  }
  return covered
}

/**
 * The face whose table describes the ligatures of one family and style. A family may be split by
 * `unicode-range`, so only the face that draws ASCII counts. If several faces draw parts of it, or
 * may fall back to each other, no single table is right and none is returned.
 */
export function ligatureFace<Face extends Pick<FontFace, 'unicodeRange'>>(
  faces: readonly Face[],
): Face | undefined {
  const distinct = Array.from(new Set(faces))
  if (distinct.length < 2) return distinct[0]
  const [face, ...others] = distinct.filter((candidate) => coveredCharacters(candidate) > 0)
  if (!face || others.length > 0) return undefined
  return coveredCharacters(face) === lastCodepoint - firstCodepoint + 1 ? face : undefined
}
