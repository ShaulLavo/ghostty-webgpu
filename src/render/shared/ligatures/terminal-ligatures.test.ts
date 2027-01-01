import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { TerminalFittedFont } from '../../../term/types.js'
import type { LigatureFontSource } from './finder.js'
import { TerminalLigatureOwner } from './terminal-ligatures.js'

const font = { settings: { family: 'Test', size: 20, weight: 400 } } as TerminalFittedFont

function fakeDocument(): Document {
  const canvas = { getContext: () => null }
  return { createElement: () => canvas } as unknown as Document
}

async function namedFont(): Promise<LigatureFontSource> {
  const root = join(import.meta.dirname, '../../../..')
  return readFile(
    join(
      root,
      'node_modules/@fontsource/jetbrains-mono/files/jetbrains-mono-latin-400-normal.woff',
    ),
  )
}

async function kept(owner: TerminalLigatureOwner, document: Document) {
  return (await owner.prepareMove(document)).select(font)
}

it('keeps the check of a document until its presentation is gone', async () => {
  const owner = new TerminalLigatureOwner(true)
  const document = fakeDocument()
  const opened = await owner.open(document, font)
  expect(opened).toBeDefined()
  expect(await kept(owner, document)).toBe(opened)
  owner.retire()
  const next = await kept(owner, document)
  expect(next).toBeDefined()
  expect(next).not.toBe(opened)
})

it('keeps the table of a named font after its presentation is gone', async () => {
  const owner = new TerminalLigatureOwner({ font: await namedFont() })
  const opened = await owner.open(fakeDocument(), font)
  owner.retire()
  const document = fakeDocument()
  expect(await kept(owner, document)).toBe(opened)
  owner.fontsChanged()
  expect(opened!.find([61, 62])).toEqual([[0, 2]])
})

it('changes documents only when a move commits', async () => {
  const owner = new TerminalLigatureOwner(true)
  const first = fakeDocument()
  const second = fakeDocument()
  const opened = await owner.open(first, font)
  const aborted = await owner.prepareMove(second)
  expect(aborted.select(font)).not.toBe(opened)
  expect(await kept(owner, first)).toBe(opened)
  const move = await owner.prepareMove(second)
  const moved = move.select(font)
  move.commit()
  expect(await kept(owner, second)).toBe(moved)
})

it('keeps nothing when an open finishes after disposal', async () => {
  const owner = new TerminalLigatureOwner(true)
  const document = fakeDocument()
  const opening = owner.open(document, font)
  owner.dispose()
  const opened = await opening
  expect(await kept(owner, document)).not.toBe(opened)
})
