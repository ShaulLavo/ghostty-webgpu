import { TerminalSession } from '../../term/session.js'
import { createTerminalPointerController } from '../pointer.js'
import { createTerminalSelectionController } from '../selection.js'

const grid = { cellHeight: 20, cellWidth: 10, columns: 8, pixelRatio: 1, rows: 3 }
const canvasWidth = grid.columns * grid.cellWidth
const canvasHeight = grid.rows * grid.cellHeight

/** The real pointer controller and session on an unpadded canvas, without a renderer. */
export async function pointerFixture() {
  const session = await TerminalSession.create({ appearance: { grid } })
  const canvas = document.createElement('canvas')
  canvas.width = canvasWidth
  canvas.height = canvasHeight
  canvas.style.cssText = `display:block;width:${canvasWidth}px;height:${canvasHeight}px`
  document.body.append(canvas)
  const layout = {
    canvas,
    grid,
    physical: {
      deviceCellHeight: grid.cellHeight,
      deviceCellWidth: grid.cellWidth,
      paddingBottom: 0,
      paddingLeft: 0,
      paddingRight: 0,
      paddingTop: 0,
      screenHeight: canvasHeight,
      screenWidth: canvasWidth,
    },
  }
  const pointer = createTerminalPointerController({
    canvas,
    getLayout: () => layout,
    onError: (cause) => {
      throw cause
    },
    selection: createTerminalSelectionController({ session, view: window }),
    session: {
      mouse: (input) => session.mouse(input),
      mouseTracking: () => session.mouseTracking,
      resetMouseTracking: () => session.resetMouseTracking(),
      scrollWheel: (delta, horizontal) => session.scrollWheel(delta, horizontal),
    },
  })
  /** One string per report, with one character per byte. */
  const output: string[] = []
  session.on('data', ({ bytes }) => output.push(String.fromCharCode(...bytes)))
  return {
    canvas,
    output,
    pointer,
    session,
    /** Sends an event one pixel inside the cell at `column` and `row`. */
    send(type: string, [column, row]: readonly [number, number], button: number, buttons: number) {
      const bounds = canvas.getBoundingClientRect()
      canvas.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          button,
          buttons,
          cancelable: true,
          clientX: bounds.left + column * grid.cellWidth + 1,
          clientY: bounds.top + row * grid.cellHeight + 1,
          pointerId: 1,
        }),
      )
    },
    [Symbol.dispose]() {
      pointer.dispose()
      session.dispose()
      canvas.remove()
    },
  }
}
