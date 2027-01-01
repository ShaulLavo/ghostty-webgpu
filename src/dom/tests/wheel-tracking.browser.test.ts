import { expect, it } from 'vitest'
import { pointerFixture } from './pointer-fixture.js'

it('reports vertical steps before horizontal steps on a diagonal wheel', async () => {
  using fixture = await pointerFixture()
  const { session, canvas, output } = fixture
  session.write('\x1b[?1000h\x1b[?1006h')
  const bounds = canvas.getBoundingClientRect()
  const wheel = (deltaX: number, deltaY: number, deltaMode: number = WheelEvent.DOM_DELTA_PIXEL) =>
    canvas.dispatchEvent(
      new WheelEvent('wheel', {
        clientX: bounds.left + 1,
        clientY: bounds.top + 1,
        deltaMode,
        deltaX,
        deltaY,
      }),
    )
  wheel(1, -2, WheelEvent.DOM_DELTA_LINE)
  const up = ['\x1b[<64;1;1M', '\x1b[<64;1;1m']
  const right = ['\x1b[<67;1;1M', '\x1b[<67;1;1m']
  expect.soft(output.splice(0)).toEqual(up.concat(up, right))

  const { cellHeight, cellWidth } = session.grid
  wheel(cellWidth / 2, 0)
  wheel(0, -cellHeight / 2)
  expect(output).toEqual([])
  wheel(cellWidth / 2, -cellHeight / 2)
  expect(output).toEqual(up.concat(right))
})
