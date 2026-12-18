import { afterEach, describe, expect, it } from 'vitest'
import { GhosttyResult, TerminalData, TerminalMode, TerminalScreen } from '../abi.js'
import { fieldOffset, requireLayout } from '../memory.js'
import { GhosttyRuntime } from '../runtime.js'
import { createRuntimeWithExports } from './runtime-fixture.js'

let runtime: GhosttyRuntime | undefined

afterEach(() => {
  runtime?.dispose()
  runtime = undefined
})

async function createScrollbarTerminal(values: { length: bigint; offset: bigint; total: bigint }) {
  runtime = await createRuntimeWithExports('ghostty_terminal_get', (exports) => {
    const original = exports.ghostty_terminal_get
    if (typeof original !== 'function') throw new TypeError('Missing terminal getter')
    return {
      ...exports,
      ghostty_terminal_get(terminal: number, data: number, pointer: number) {
        if (data !== TerminalData.Scrollbar || !runtime) return original(terminal, data, pointer)
        const layout = requireLayout(runtime.layouts, 'GhosttyTerminalScrollbar')
        const view = runtime.memory.view
        view.setBigUint64(pointer + fieldOffset(layout, 'total'), values.total, true)
        view.setBigUint64(pointer + fieldOffset(layout, 'offset'), values.offset, true)
        view.setBigUint64(pointer + fieldOffset(layout, 'len'), values.length, true)
        return GhosttyResult.Success
      },
    }
  })
  return runtime.createTerminal()
}

describe('terminal state', () => {
  it('reads cursor, screen, and live terminal modes', async () => {
    runtime = await GhosttyRuntime.create()
    const terminal = runtime.createTerminal({ columns: 8, rows: 3 })

    expect(terminal.activeScreen).toBe(TerminalScreen.Primary)
    expect(terminal.isModeEnabled(TerminalMode.BracketedPaste)).toBe(false)

    terminal.setMode(TerminalMode.FocusEvent, true)
    terminal.write('\u001b[2;3H\u001b[?25l\u001b[?2004h')

    expect(terminal.cursor).toEqual({ pendingWrap: false, visible: false, x: 2, y: 1 })
    expect(terminal.isModeEnabled(TerminalMode.FocusEvent)).toBe(true)
    expect(terminal.isModeEnabled(TerminalMode.BracketedPaste)).toBe(true)

    terminal.write('\u001b[?1049h')

    expect(terminal.activeScreen).toBe(TerminalScreen.Alternate)
  })

  it('sets the scrollback limit and moves the native viewport', async () => {
    runtime = await GhosttyRuntime.create()
    const terminal = runtime.createTerminal({ columns: 8, rows: 3 })

    expect(terminal.scrollbackLimit).toBeUndefined()
    terminal.setScrollbackLimit(0xffffffff)
    // Upstream reserves maxInt(usize) as its unlimited sentinel.
    expect(terminal.scrollbackLimit).toBeUndefined()
    expect(() => terminal.setScrollbackLimit(0x100000000)).toThrow('safe integer between 0 and')
    expect(() => terminal.setScrollbackLimit(Number.MAX_SAFE_INTEGER + 1)).toThrow(
      'safe integer between 0 and',
    )

    terminal.setScrollbackLimit(123)
    expect(terminal.scrollbackLimit).toBe(123)
    terminal.setScrollbackLimit(undefined)
    expect(terminal.scrollbackLimit).toBeUndefined()
    terminal.write('0\r\n1\r\n2\r\n3\r\n4\r\n5')

    expect(terminal.scrollbackLength).toBe(3)
    expect(terminal.scrollbar).toEqual({ length: 3, offset: 3, total: 6 })
    expect(terminal.viewportActive).toBe(true)

    terminal.scrollToTop()
    expect(terminal.scrollbar.offset).toBe(0)
    expect(terminal.viewportActive).toBe(false)

    terminal.scrollToRow(2)
    expect(terminal.scrollbar.offset).toBe(2)
    terminal.scrollBy(-1)
    expect(terminal.scrollbar.offset).toBe(1)
    expect(() => terminal.scrollToRow(0x100000000)).toThrow('safe integer between 0 and')

    terminal.scrollToBottom()
    expect(terminal.scrollbar.offset).toBe(3)
    expect(terminal.viewportActive).toBe(true)
  })

  it('scrolls by the prompts that OSC 133 marks', async () => {
    runtime = await GhosttyRuntime.create()
    const terminal = runtime.createTerminal({ columns: 12, rows: 3 })
    terminal.setScrollbackLimit(undefined)
    for (let index = 0; index < 3; index += 1) {
      terminal.write('\u001b]133;A\u0007$ \u001b]133;B\u0007run\r\n\u001b]133;C\u0007')
      terminal.write('out\r\n'.repeat(9))
    }
    const offsets = [-1, -1, 1, -5, 2].map((delta) => {
      terminal.scrollByPrompt(delta)
      return terminal.scrollbar.offset
    })

    expect(offsets).toEqual([20, 10, 20, 0, 20])
    expect(() => terminal.scrollByPrompt(0.5)).toThrow('delta must be an integer')
  })

  it('formats terminal-owned selection and resolves an OSC 8 grid reference', async () => {
    runtime = await GhosttyRuntime.create()
    const terminal = runtime.createTerminal({ columns: 24, rows: 3 })
    terminal.write('\u001b]8;;https://example.com/path\u0007e\u0301界\u001b]8;;\u0007')

    expect(terminal.hasSelection).toBe(false)
    expect(terminal.getSelection()).toBeUndefined()
    expect(terminal.selectAll()).toBe(true)
    expect(terminal.hasSelection).toBe(true)
    expect(terminal.getSelection()).toBe('e\u0301界')
    expect(terminal.linkAt({ tag: 'viewport', x: 0, y: 0 })).toBe('https://example.com/path')
    expect(terminal.linkAt({ tag: 'viewport', x: 10, y: 0 })).toBeUndefined()

    terminal.clearSelection()

    expect(terminal.hasSelection).toBe(false)
    expect(terminal.getSelection()).toBeUndefined()
  })

  it('keeps semantic defaults separate from effective OSC color overrides', async () => {
    runtime = await GhosttyRuntime.create()
    const terminal = runtime.createTerminal()

    expect(terminal.defaultForegroundColor).toBeUndefined()
    expect(terminal.defaultBackgroundColor).toBeUndefined()
    expect(terminal.defaultCursorColor).toBeUndefined()

    terminal.setDefaultForegroundColor({ b: 3, g: 2, r: 1 })
    terminal.setDefaultBackgroundColor({ b: 6, g: 5, r: 4 })
    terminal.setDefaultCursorColor({ b: 9, g: 8, r: 7 })
    const palette = terminal.defaultPalette.map((color) => ({ ...color }))
    palette[42] = { b: 12, g: 11, r: 10 }
    terminal.setDefaultPalette(palette)

    expect(terminal.defaultColors.foreground).toEqual({ b: 3, g: 2, r: 1 })
    expect(terminal.defaultColors.background).toEqual({ b: 6, g: 5, r: 4 })
    expect(terminal.defaultColors.cursor).toEqual({ b: 9, g: 8, r: 7 })
    expect(terminal.defaultColors.palette[42]).toEqual({ b: 12, g: 11, r: 10 })
    expect(terminal.colors).toEqual(terminal.defaultColors)

    terminal.write('\u001b]10;rgb:ffff/0000/0000\u0007')
    terminal.write('\u001b]4;42;rgb:0101/0202/0303\u0007')

    expect(terminal.foregroundColor).toEqual({ b: 0, g: 0, r: 255 })
    expect(terminal.defaultForegroundColor).toEqual({ b: 3, g: 2, r: 1 })
    expect(terminal.palette[42]).toEqual({ b: 3, g: 2, r: 1 })
    expect(terminal.defaultPalette[42]).toEqual({ b: 12, g: 11, r: 10 })

    terminal.setDefaultCursorStyle('bar')
    terminal.setDefaultCursorBlink(true)
    expect(terminal.defaultCursorStyle).toBe('bar')
    expect(terminal.defaultCursorBlink).toBe(true)

    terminal.setDefaultCursorStyle(undefined)
    terminal.setDefaultCursorBlink(undefined)
    expect(terminal.defaultCursorStyle).toBe('block')
    expect(terminal.defaultCursorBlink).toBe(false)
  })

  it('is safe to dispose twice and rejects later state access', async () => {
    runtime = await GhosttyRuntime.create()
    const terminal = runtime.createTerminal()

    terminal.dispose()

    expect(() => terminal.dispose()).not.toThrow()
    expect(() => terminal.cursor).toThrow('The terminal has been disposed')
  })
})

describe('scrollbar uint64 decoding', () => {
  it('preserves values above uint32 without truncation', async () => {
    const terminal = await createScrollbarTerminal({
      length: 0x100000001n,
      offset: 0x100000002n,
      total: 0x100000003n,
    })

    expect(terminal.scrollbar).toEqual({
      length: 0x100000001,
      offset: 0x100000002,
      total: 0x100000003,
    })
  })

  it('accepts exactly Number.MAX_SAFE_INTEGER', async () => {
    const maximum = BigInt(Number.MAX_SAFE_INTEGER)
    const terminal = await createScrollbarTerminal({
      length: maximum,
      offset: maximum,
      total: maximum,
    })

    expect(terminal.scrollbar).toEqual({
      length: Number.MAX_SAFE_INTEGER,
      offset: Number.MAX_SAFE_INTEGER,
      total: Number.MAX_SAFE_INTEGER,
    })
  })

  it('rejects Number.MAX_SAFE_INTEGER + 1 before numeric conversion', async () => {
    const unsafe = BigInt(Number.MAX_SAFE_INTEGER) + 1n
    const terminal = await createScrollbarTerminal({ length: 1n, offset: 1n, total: unsafe })

    expect(() => terminal.scrollbar).toThrow('scrollbar total exceeds Number.MAX_SAFE_INTEGER')
  })
})
