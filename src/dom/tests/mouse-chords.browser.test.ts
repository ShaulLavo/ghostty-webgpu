import { expect, it } from 'vitest'
import { pointerFixture } from './pointer-fixture.js'

const start = [1, 1] as const
const end = [2, 1] as const

// Chromium's events for left down, right down, a drag, then right up and left up.
it.each([
  {
    name: 'cells',
    mode: 1006,
    expected: ['<0;2;2M', '<2;2;2M', '<32;3;2M', '<2;3;2m', '<0;3;2m'],
  },
  {
    name: 'pixels',
    mode: 1016,
    expected: ['<0;11;21M', '<2;11;21M', '<32;21;21M', '<2;21;21m', '<0;21;21m'],
  },
])('reports a second button pressed during a hold in $name', async ({ mode, expected }) => {
  using mouse = await pointerFixture()
  mouse.session.write(`\x1b[?1002h\x1b[?${mode}h`)

  mouse.send('pointerdown', start, 0, 1)
  mouse.send('pointermove', start, 2, 3)
  expect(mouse.pointer.pressedButtonCount).toBe(2)
  mouse.send('pointermove', end, -1, 3)
  mouse.send('pointermove', end, 2, 1)
  mouse.send('pointerup', end, 0, 0)

  expect(mouse.output).toEqual(expected.map((report) => `\x1b[${report}`))
  expect(mouse.pointer.owner).toBe('none')
})

it('releases both buttons when a chord loses its capture', async () => {
  using mouse = await pointerFixture()
  mouse.session.write('\x1b[?1000h\x1b[?1006h')
  mouse.send('pointerdown', start, 0, 1)
  mouse.send('pointermove', start, 2, 3)
  mouse.send('lostpointercapture', start, -1, 3)
  expect(mouse.output.slice(2)).toEqual(['\x1b[<0;2;2m', '\x1b[<2;2;2m'])
})
