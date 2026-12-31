import { expect, it } from 'vitest'
import { testFontUrl } from '../../../../tests/fonts.js'
import { fittedFont } from '../../../webgl/tests/fixture.js'
import { acquireGlyphRasterizer, releaseGlyphRasterizer } from '../shared-rasterizer.js'

it('shares a rasterizer only while the fitted font and the loaded faces match', async ({
  onTestFinished,
}) => {
  const font = fittedFont()
  const canvas = document.createElement('canvas')
  const first = acquireGlyphRasterizer(font, canvas)
  const second = acquireGlyphRasterizer(font, canvas)
  const larger = acquireGlyphRasterizer(
    { ...font, settings: { ...font.settings, size: 30 } },
    canvas,
  )
  onTestFinished(() => {
    for (const rasterizer of [first, second, larger]) releaseGlyphRasterizer(rasterizer)
  })
  expect(second).toBe(first)
  expect(larger).not.toBe(first)

  const face = new FontFace(font.settings.family, `url(${testFontUrl})`)
  await face.load()
  document.fonts.add(face)
  onTestFinished(() => {
    document.fonts.delete(face)
  })
  const afterLoad = acquireGlyphRasterizer(font, canvas)
  onTestFinished(() => releaseGlyphRasterizer(afterLoad))
  expect(afterLoad).not.toBe(first)
})

it('keeps documents without web fonts apart, since each draws with its own window', ({
  onTestFinished,
}) => {
  const iframe = document.createElement('iframe')
  document.body.append(iframe)
  const font = fittedFont()
  const here = acquireGlyphRasterizer(font, document.createElement('canvas'))
  const canvas = iframe.contentDocument!.createElement('canvas')
  const there = acquireGlyphRasterizer(font, canvas)
  const peer = acquireGlyphRasterizer(font, canvas)
  onTestFinished(() => {
    for (const rasterizer of [here, there, peer]) releaseGlyphRasterizer(rasterizer)
    iframe.remove()
  })
  expect(there).not.toBe(here)
  expect(peer).toBe(there)
})
