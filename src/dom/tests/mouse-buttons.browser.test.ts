import { expect, it } from 'vitest'
import { pointerFixture } from './pointer-fixture.js'

const start = [0, 0] as const
const end = [1, 0] as const

// `PointerEvent.button` 3 is back and 4 is forward. Ghostty calls them buttons 8 and 9.
const sideButtons = [
  { name: 'back', button: 3, buttons: 8, code: 128 },
  { name: 'forward', button: 4, buttons: 16, code: 129 },
]

it.each(sideButtons)('reports $name as itself in SGR', async ({ button, buttons, code }) => {
  using mouse = await pointerFixture()
  mouse.session.write('\x1b[?1002h\x1b[?1006h')
  mouse.send('pointerdown', start, button, buttons)
  mouse.send('pointermove', end, -1, buttons)
  // The release happened where the page could not see it.
  mouse.send('pointermove', end, -1, 0)
  expect(mouse.output).toEqual([
    `\x1b[<${code};1;1M`,
    `\x1b[<${code + 32};2;1M`,
    `\x1b[<${code};2;1m`,
  ])
  expect(mouse.pointer.owner).toBe('none')
})

it.each(sideButtons)('reports $name as itself in X10', async ({ button, buttons, code }) => {
  using mouse = await pointerFixture()
  mouse.session.write('\x1b[?1000h')
  mouse.send('pointerdown', start, button, buttons)
  mouse.send('pointerup', start, button, 0)
  expect(mouse.output).toEqual([`\x1b[M${String.fromCharCode(32 + code)}!!`, '\x1b[M#!!'])
})
