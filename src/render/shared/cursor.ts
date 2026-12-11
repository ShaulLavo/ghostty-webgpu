import type { RenderCursorSnapshot } from '../../core/types.js'
import type { CursorState, CursorStyle } from './instances/types.js'

/** Inactive-cursor style that hides the cursor while the terminal is unfocused. */
const HIDDEN_INACTIVE_CURSOR = 'none'
export type InactiveCursorStyle = CursorStyle | typeof HIDDEN_INACTIVE_CURSOR

export function renderCursorState(
  cursor: RenderCursorSnapshot | undefined,
  phaseVisible: boolean,
  styleOverride?: InactiveCursorStyle,
): CursorState | undefined {
  const viewport = cursor?.viewport
  if (!cursor || !viewport) return undefined
  const style = styleOverride ?? cursor.style
  return {
    style: style === HIDDEN_INACTIVE_CURSOR ? cursor.style : style,
    visible: cursor.visible && phaseVisible && style !== HIDDEN_INACTIVE_CURSOR,
    x: viewport.wideTail ? Math.max(0, viewport.x - 1) : viewport.x,
    y: viewport.y,
  }
}

/** The cursor cell that splits joined runs; the blink phase must not join and split text. */
export function ligatureCursor(
  cursor: RenderCursorSnapshot | undefined,
  styleOverride?: InactiveCursorStyle,
): CursorState | undefined {
  const state = renderCursorState(cursor, true, styleOverride)
  return state?.visible ? state : undefined
}
