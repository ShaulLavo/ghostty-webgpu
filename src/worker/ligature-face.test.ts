import { expect, it } from 'vitest'
import { ligatureFace } from './ligature-face.js'

const face = (unicodeRange: string) => ({ unicodeRange })
const cyrillic = face('U+400-4FF')
const latin = face('U+0-FF, U+131, U+152-153')
const everything = face('U+0-10FFFF')

it('keeps the only face, whatever it covers', () => {
  expect(ligatureFace([])).toBeUndefined()
  expect(ligatureFace([cyrillic])).toBe(cyrillic)
  expect(ligatureFace([everything, everything])).toBe(everything)
})

it('takes the face that draws ASCII in either declaration order', () => {
  expect(ligatureFace([cyrillic, latin])).toBe(latin)
  expect(ligatureFace([latin, cyrillic])).toBe(latin)
})

it('joins adjacent ranges into full ASCII coverage', () => {
  const split = face('U+21-2F, U+30-7E')
  expect(ligatureFace([cyrillic, split])).toBe(split)
})

it.each([
  ['no face draws ASCII', [cyrillic, face('U+370-3FF')]],
  ['one character comes from another face', [latin, face('U+3D')]],
  ['two faces may both draw it', [latin, everything]],
  ['the family leaves part of it out', [cyrillic, face('U+30-39')]],
])('returns no face when %s', (_name, faces) => {
  expect(ligatureFace(faces)).toBeUndefined()
})
