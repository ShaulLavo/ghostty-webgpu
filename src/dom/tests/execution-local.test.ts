import { afterEach, describe, expect, it } from 'vitest'
import { TerminalSession } from '../../term/session.js'
import type { TerminalClipboardWrite } from '../../term/types.js'
import { LocalTerminalExecution } from '../execution-local.js'
import { calculateTerminalFittedFont } from '../fit.js'
import { createCommittedExecution } from './committed-execution.js'

const cleanups: Array<() => void> = []
const decoder = new TextDecoder()

afterEach(() => {
  for (const cleanup of cleanups.splice(0).toReversed()) cleanup()
})

describe('local terminal execution owner', () => {
  it('preserves native encoding notification before ordered data delivery and return', async () => {
    const execution = await LocalTerminalExecution.create({})
    cleanups.push(() => execution.dispose())
    const order: string[] = []
    execution.commands.on('data', ({ bytes }) => order.push(`data:${decoder.decode(bytes)}`))
    const bytes = execution.input.key(
      { action: 'press', code: 'KeyA', composing: false, text: 'a' },
      { onEncoded: (encoded) => order.push(`encoded:${decoder.decode(encoded)}`) },
    )
    order.push(`return:${decoder.decode(bytes)}`)
    expect(order).toEqual(['encoded:a', 'data:a', 'return:a'])

    execution.commands.write('\u001b[5n')
    expect(order.at(-1)).toBe('data:\u001b[0n')
  })

  it('preserves the native write-only OSC52 read-query output before and after extraction', async () => {
    const native = await TerminalSession.create<Event>()
    const execution = await LocalTerminalExecution.create({})
    cleanups.push(
      () => native.dispose(),
      () => execution.dispose(),
    )
    const before: number[][] = []
    const after: number[][] = []
    native.on('data', ({ bytes }) => before.push(Array.from(bytes)))
    execution.commands.on('data', ({ bytes }) => after.push(Array.from(bytes)))
    // A native status query proves both byte observers are attached before testing no read reply.
    native.write('\u001b[5n')
    execution.commands.write('\u001b[5n')
    expect(after).toEqual(before)
    expect(after).toEqual([[27, 91, 48, 110]])
    before.length = 0
    after.length = 0

    native.write('\u001b]52;c;?\u0007')
    execution.commands.write('\u001b]52;c;?\u0007')
    expect(after).toEqual(before)
    expect(after).toEqual([])
    const writes: TerminalClipboardWrite[] = []
    execution.commands.setClipboardWritePolicy((write) => {
      writes.push(write)
      return 'success'
    })
    execution.commands.write('\u001b]52;c;?\u0007')
    expect(writes).toEqual([])
    expect(after).toEqual([])
  })

  it('keeps default denial, copied clipboard payloads and policy errors with the owner', async () => {
    const execution = await LocalTerminalExecution.create({})
    cleanups.push(() => execution.dispose())
    const errors: Array<{ cause: unknown; operation: string }> = []
    const writes: TerminalClipboardWrite[] = []
    execution.commands.on('error', (error) => errors.push(error))
    execution.commands.write('\u001b]52;c;ZGVuaWVk\u0007')
    expect(errors).toEqual([])
    execution.commands.setClipboardWritePolicy((write) => {
      writes.push(write)
      return 'success'
    })
    execution.commands.write('\u001b]52;c;Y29waWVk\u0007')
    execution.commands.write('\u001b]52;c;cmVwbGFjZWQ=\u0007')
    expect(decoder.decode(writes[0]!.contents[0]!.data)).toBe('copied')
    expect(decoder.decode(writes[1]!.contents[0]!.data)).toBe('replaced')
    execution.commands.write('\u001b]52;c;%%%\u0007')
    expect(writes).toHaveLength(2)
    const failure = new TypeError('Policy rejected the write')
    execution.commands.setClipboardWritePolicy(() => {
      throw failure
    })
    execution.commands.write('\u001b]52;c;ZmFpbA==\u0007')
    expect(errors).toEqual([{ cause: failure, operation: 'clipboardWrite' }])
  })

  it('submits renderer cell metrics before the first native fit and owns the visible text', async () => {
    const session = await TerminalSession.create<Event>()
    const execution = new LocalTerminalExecution(session)
    cleanups.push(() => execution.dispose())
    const font = calculateTerminalFittedFont(
      session.appearance.font,
      { advanceWidth: 10, fontAscent: 16, fontDescent: 4 },
      2,
    )
    expect(session.grid.cellWidth).not.toBe(font.cssCellWidth)
    execution.commitLayout(font, { bottom: 0, left: 3, right: 0, top: 4 })
    execution.commands.write('initial')
    session.renderState.update()
    execution.submit({ cursor: session.renderState.readCursor(), rows: [] })
    const summary = execution.submittedFrame!
    expect(summary.grid).toMatchObject({
      cellHeight: font.cssCellHeight,
      cellWidth: font.cssCellWidth,
      columns: session.grid.columns,
      pixelRatio: font.pixelRatio,
      rows: session.grid.rows,
    })
    expect(summary.rows[0]?.text.trimEnd()).toBe('initial')
    execution.commands.write('\rchanged')
    session.renderState.update()
    expect(execution.submittedFrame).toBe(summary)
    expect(execution.textFrame()?.rows[0]?.text.trimEnd()).toBe('initial')
    expect(execution.captureViewport(800, 400)).toBeUndefined()
    execution.commands.resize({ columns: session.grid.columns + 1, rows: session.grid.rows - 1 })
    session.renderState.update()
    execution.submit({ cursor: session.renderState.readCursor(), rows: [] })
    const resized = execution.submittedFrame!
    expect(resized.layout).toBeGreaterThan(summary.layout)
    expect(resized.rowPatches).toHaveLength(resized.grid.rows)
    expect(resized.grid.columns).toBe(summary.grid.columns + 1)
    expect(resized.grid.rows).toBe(summary.grid.rows - 1)
    expect(resized.font).toBe(font)
  })

  it('keeps live native measurements and atomic prompt geometry with the submitted owner', async () => {
    const session = await TerminalSession.create<Event>({
      appearance: { grid: { columns: 6, rows: 3, cellWidth: 10, cellHeight: 20 } },
    })
    const execution = new LocalTerminalExecution(session)
    cleanups.push(() => execution.dispose())
    const font = calculateTerminalFittedFont(
      session.appearance.font,
      { advanceWidth: 10, fontAscent: 16, fontDescent: 4 },
      1,
    )
    execution.commitLayout(font, { bottom: 0, left: 0, right: 0, top: 0 })
    session.renderState.update()
    execution.submit({ cursor: session.renderState.readCursor(), rows: [] })
    const displayed = execution.submittedFrame

    execution.commands.write('\x1b[?2027h')
    const texts: readonly string[] = ['👩‍💻中é✈️', '']
    const measured = execution.commands.measureTexts(texts)
    expect(measured.texts.map((text) => text.cells)).toEqual([7, 0])
    expect(execution.commands.measure(texts[0]!)).toBe(7)
    expect(measured.geometry).toEqual(session.geometry())
    expect(execution.commands.geometry()).toEqual(session.geometry())

    execution.commands.on('title', () => execution.commands.write('later'))
    const origin = execution.commands.writeAndReadGeometry('\x1b[32m中> \x1b[0m\x1b]0;prompt\x07')
    expect(origin.cursor).toMatchObject({ x: 4, y: 0, pendingWrap: false })
    expect(origin.revision).toBeLessThan(execution.revision)
    expect(execution.commands.geometry()).toEqual(session.geometry())
    expect(execution.commands.geometry().cursor).not.toEqual(origin.cursor)
    expect(execution.submittedFrame).toBe(displayed)
    expect(execution.captureViewport(60, 60)).toBeUndefined()

    execution.dispose()
    expect(() => execution.commands.geometry()).toThrow('disposed')
    expect(() => execution.commands.measure('late')).toThrow('disposed')
    expect(() => execution.commands.measureTexts(texts)).toThrow('disposed')
    expect(() => execution.commands.writeAndReadGeometry('late')).toThrow('disposed')
  })

  it('keeps atomic selection and projected gesture identity with the native owner', async () => {
    const session = await TerminalSession.create<Event>()
    const execution = new LocalTerminalExecution(session, 7)
    cleanups.push(() => execution.dispose())
    const font = calculateTerminalFittedFont(
      session.appearance.font,
      { advanceWidth: 10, fontAscent: 16, fontDescent: 4 },
      1,
    )
    execution.commitLayout(font, { bottom: 0, left: 0, right: 0, top: 0 })
    execution.commands.write('owned selection')
    session.renderState.update()
    execution.submit({ cursor: session.renderState.readCursor(), rows: [] })
    execution.commands.selectRange({ x: 0, y: 0 }, { x: 4, y: 0 })
    const snapshot = execution.selectionSnapshot()
    expect(snapshot instanceof Promise).toBe(false)
    expect(snapshot.generation).toBe(7)
    expect(snapshot.selection?.text).toBe('owned')
    expect(Object.isFrozen(snapshot.selection?.coordinates.start)).toBe(true)
    expect(() => execution.selectionSnapshot(undefined, { ...snapshot, generation: 6 })).toThrow(
      'identity changed',
    )
    expect(() =>
      execution.selectionSnapshot(undefined, { ...snapshot, layout: snapshot.layout + 1 }),
    ).toThrow('identity changed')
    const press = {
      position: { x: 0, y: 0 },
      viewport: { x: 0, y: 0 },
      repeatDistance: 10,
      repeatIntervalNanoseconds: 500_000_000n,
      timeNanoseconds: 1n,
    }
    execution.selectionGesture.selectionPress(press, snapshot)
    execution.commands.write('new revision')
    expect(() => execution.selectionGesture.selectionRelease(press.viewport, snapshot)).toThrow(
      'identity changed',
    )
    execution.selectionGesture.resetSelectionGesture()
    expect(
      execution.selectionGesture.selectionDrag({
        geometry: {
          cellWidth: 10,
          columns: session.grid.columns,
          paddingLeft: 0,
          screenHeight: 100,
        },
        position: { x: 20, y: 10 },
        viewport: { x: 2, y: 0 },
      }).selectionInstalled,
    ).toBe(false)
  })

  it('drops deferred cell measurements when disposed during release', async () => {
    const { execution, session } = await createCommittedExecution(false, cleanups)
    const errors: unknown[] = []
    session.write('\x1b[?2026h')
    execution.syncFixedCellSize((cause) => errors.push(cause))
    session.write('\x1b[?2026l')
    execution.dispose()
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(errors).toEqual([])
  })

  it('invalidates native actions synchronously and disposes idempotently', async () => {
    const execution = await LocalTerminalExecution.create({})
    execution.dispose()
    execution.dispose()
    expect(execution.submittedFrame).toBeUndefined()
    expect(() => execution.commands.write('late')).toThrow()
    expect(() => execution.input.paste('late')).toThrow()
    expect(() => execution.pointer.resetMouseTracking()).toThrow()
    expect(() => execution.commands.lineCount()).toThrow()
  })
})
