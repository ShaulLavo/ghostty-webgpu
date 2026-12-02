import { TerminalSession } from '../../term/session.js'
import { LocalTerminalExecution } from '../execution-local.js'
import { calculateTerminalFittedFont } from '../fit.js'

// A 20x4 local execution with an 8x13 cell layout already committed; disposal joins `cleanups`.
export async function createCommittedExecution(
  bidi: boolean,
  cleanups: Array<() => void>,
): Promise<{ session: TerminalSession<Event>; execution: LocalTerminalExecution }> {
  const session = await TerminalSession.create<Event>({
    bidi,
    appearance: { grid: { columns: 20, rows: 4 } },
  })
  const execution = new LocalTerminalExecution(session)
  cleanups.push(() => execution.dispose())
  execution.commitLayout(
    calculateTerminalFittedFont(
      session.appearance.font,
      { advanceWidth: 8, fontAscent: 10, fontDescent: 3 },
      1,
    ),
    { top: 0, right: 0, bottom: 0, left: 0 },
  )
  return { session, execution }
}
