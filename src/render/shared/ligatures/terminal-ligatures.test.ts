import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { TerminalFittedFont } from '../../../term/types.js'
import { createProbeLigatureFinder } from './finder.js'
import { ligatureLoader } from './terminal-ligatures.js'

const font = { settings: { family: 'Test', size: 20, weight: 400 } } as TerminalFittedFont
const arrow = Array.from('=>', (character) => character.codePointAt(0)!)

/** A document whose fonts either join `=>` or draw it like two separate characters. */
function fakeDocument(joining: () => boolean) {
  let canvases = 0
  const createElement = () => {
    canvases += 1
    let joined = false
    const context = {
      canvas: { width: 0, height: 0 },
      clearRect: () => {
        joined = false
      },
      fillText: (text: string) => {
        if (text.length > 1) joined = joining()
      },
      measureText: () => ({ width: 1 }),
      getImageData: () => ({ data: new Uint8ClampedArray([0, 0, 0, joined ? 255 : 0]) }),
    }
    return { getContext: () => context }
  }
  return {
    document: { createElement } as unknown as Document,
    get canvases() {
      return canvases
    },
  }
}

it('gives each presentation its own check', async () => {
  const select = await ligatureLoader(true)()
  const root = { ownerDocument: fakeDocument(() => true).document } as HTMLElement
  expect(select(font, root)?.find(arrow)).toEqual([[0, 2]])
  expect(select(font, root)).not.toBe(select(font, root))
})

it('reads a named font once and shares its table', async () => {
  const file = '@fontsource/jetbrains-mono/files/jetbrains-mono-latin-400-normal.woff'
  const bytes = await readFile(join(import.meta.dirname, '../../../../node_modules', file))
  const load = ligatureLoader({ font: bytes })
  const select = await load()
  expect(await load()).toBe(select)
  const table = select(font, {} as HTMLElement)!
  expect(select(font, {} as HTMLElement)).toBe(table)
  table.reset?.()
  expect(table.find(arrow)).toEqual([[0, 2]])
})

it('selects nothing with ligatures off', async () => {
  const select = await ligatureLoader(undefined)()
  expect(select(font, {} as HTMLElement)).toBeUndefined()
})

it('asks the document it is in when it first needs an answer', () => {
  let loaded = false
  const first = fakeDocument(() => false)
  const second = fakeDocument(() => loaded)
  const root = { ownerDocument: first.document }
  const finder = createProbeLigatureFinder(font, root as HTMLElement)
  root.ownerDocument = second.document
  expect(finder.find(arrow)).toEqual([])
  expect(first.canvases).toBe(0)
  loaded = true
  expect(finder.find(arrow)).toEqual([])
  finder.reset!()
  expect(finder.find(arrow)).toEqual([[0, 2]])
  expect(finder.find(arrow.concat(97))).toEqual([[0, 2]])
  expect(second.canvases).toBe(2)
})
