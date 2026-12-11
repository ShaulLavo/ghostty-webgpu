import { readFile } from 'node:fs/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ClipboardLocation,
  ClipboardWriteResult,
  ColorScheme,
  RenderStateDirty,
  TerminalMode,
} from '../abi.js'
import { GhosttyRuntime } from '../runtime.js'
import { GhosttyTerminal } from '../terminal.js'
import type { ClipboardWrite, RenderRow } from '../types.js'
import { requestUrl } from '../../tests/request-url.js'

const decoder = new TextDecoder()
let runtime: GhosttyRuntime | undefined

afterEach(() => {
  runtime?.dispose()
  runtime = undefined
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function rowText(row: RenderRow): string {
  return row.cells.map((cell) => cell.text || ' ').join('')
}

async function wasmWithRenamedExport(name: string, file = 'ghostty-vt.wasm'): Promise<Uint8Array> {
  const bytes = await readFile(new URL(`../../../${file}`, import.meta.url))
  const exportedName = Buffer.from(`${name}\0`)
  const offset = bytes.indexOf(exportedName)
  if (offset < 0) throw new TypeError(`Wasm export is missing from the test artifact: ${name}`)
  bytes[offset + name.length - 1] = 'x'.charCodeAt(0)
  return bytes
}

async function stubWasmUrls() {
  const [wasm, bridge] = await Promise.all([
    readFile(new URL('../../../ghostty-vt.wasm', import.meta.url)),
    readFile(new URL('../../../bridge.wasm', import.meta.url)),
  ])
  const assets = {
    wasm: new URL('https://assets.test/ghostty-vt.wasm'),
    bridge: new URL('https://assets.test/bridge.wasm'),
  }
  const fetchMock = vi.fn(async (input: URL | RequestInfo) => {
    const bytes = requestUrl(input).includes('bridge') ? bridge : wasm
    return new Response(bytes, { headers: { 'Content-Type': 'application/wasm' } })
  })
  vi.stubGlobal('fetch', fetchMock)
  return { assets, fetchMock }
}

describe('runtime export validation', () => {
  it('publishes a frozen plain native-export record shared by runtime and memory', async () => {
    runtime = await GhosttyRuntime.create()
    expect(Object.getPrototypeOf(runtime.exports)).toBe(Object.prototype)
    expect(Object.isFrozen(runtime.exports)).toBe(true)
    expect(runtime.memory.exports).toBe(runtime.exports)
    expect(runtime.exports.memory).toBeInstanceOf(WebAssembly.Memory)
    expect(runtime.exports.__indirect_function_table).toBeInstanceOf(WebAssembly.Table)
    expect(typeof runtime.exports.ghostty_wasm_alloc).toBe('function')
  })

  it('keeps native callouts, memory and callbacks isolated across wrapped runtime instances', async () => {
    runtime = await GhosttyRuntime.create()
    const second = await GhosttyRuntime.create()
    try {
      expect(second.exports).not.toBe(runtime.exports)
      expect(second.exports.memory).not.toBe(runtime.exports.memory)
      expect(second.exports.ghostty_wasm_alloc).not.toBe(runtime.exports.ghostty_wasm_alloc)
      const firstBytes = runtime.memory.allocateBytes('first')
      const secondBytes = second.memory.allocateBytes('second')
      expect(runtime.memory.decode(firstBytes.pointer, firstBytes.length)).toBe('first')
      expect(second.memory.decode(secondBytes.pointer, secondBytes.length)).toBe('second')
      runtime.memory.freeBytes(firstBytes)
      second.memory.freeBytes(secondBytes)
      let firstTitleChanges = 0
      let secondTitleChanges = 0
      const firstTerminal = runtime.createTerminal({
        effects: {
          titleChanged: () => {
            firstTitleChanges++
          },
        },
      })
      const secondTerminal = second.createTerminal({
        effects: {
          titleChanged: () => {
            secondTitleChanges++
          },
        },
      })
      firstTerminal.write('\u001b]0;first\u0007')
      secondTerminal.write('\u001b]0;second\u0007')
      expect(firstTitleChanges).toBe(1)
      expect(secondTitleChanges).toBe(1)
      expect(firstTerminal.title).toBe('first')
      expect(secondTerminal.title).toBe('second')
      runtime.dispose()
      secondTerminal.write('\u001b]0;still-active\u0007')
      expect(firstTitleChanges).toBe(1)
      expect(secondTitleChanges).toBe(2)
      expect(secondTerminal.title).toBe('still-active')
    } finally {
      second.dispose()
    }
  })

  it('reuses compiled native and bridge modules with isolated runtime memories', async () => {
    const [wasm, bridge] = await Promise.all([
      readFile(new URL('../../../ghostty-vt.wasm', import.meta.url)).then((bytes) =>
        WebAssembly.compile(bytes),
      ),
      readFile(new URL('../../../bridge.wasm', import.meta.url)).then((bytes) =>
        WebAssembly.compile(bytes),
      ),
    ])
    runtime = await GhosttyRuntime.create({ wasm, bridge })
    const second = await GhosttyRuntime.create({ wasm, bridge })
    try {
      expect(second.exports.memory).not.toBe(runtime.exports.memory)
      const first = runtime.createTerminal()
      const secondTerminal = second.createTerminal()
      first.write('first')
      secondTerminal.write('second')
      expect(first.readLines(0, 1)[0]?.text).toContain('first')
      expect(secondTerminal.readLines(0, 1)[0]?.text).toContain('second')
    } finally {
      second.dispose()
    }
  })

  it('rejects a wasm module without the required cell accessor', async () => {
    const wasm = await wasmWithRenamedExport('ghostty_cell_get')

    await expect(GhosttyRuntime.create({ wasm })).rejects.toThrow(
      'libghostty-vt export is missing: ghostty_cell_get',
    )
  })

  it.each(['ghostty_unicode_codepoint_width', 'ghostty_unicode_grapheme_width'])(
    'rejects a wasm module without native Unicode measurement export %s',
    async (name) => {
      const wasm = await wasmWithRenamedExport(name)
      await expect(GhosttyRuntime.create({ wasm })).rejects.toThrow(
        `libghostty-vt export is missing: ${name}`,
      )
    },
  )

  it('rejects a wasm module without terminal state queries', async () => {
    const wasm = await wasmWithRenamedExport('ghostty_terminal_get')

    await expect(GhosttyRuntime.create({ wasm })).rejects.toThrow(
      'libghostty-vt export is missing: ghostty_terminal_get',
    )
  })

  it('rejects a bridge module without a frame reader during runtime creation', async () => {
    const bridge = await wasmWithRenamedExport('bridge_read_rows', 'bridge.wasm')
    const initialize = GhosttyRuntime.create({ bridge }).then((unexpected) => unexpected.dispose())
    await expect(initialize).rejects.toMatchObject({
      operation: 'bridge.instantiate',
      message: 'Bridge export is not callable: bridge_read_rows',
    })
  })
})

describe('runtime terminal ownership', () => {
  it('disposes a directly constructed terminal alongside terminals created by the runtime', async () => {
    runtime = await GhosttyRuntime.create()
    const constructed = new GhosttyTerminal(runtime, {})
    const created = runtime.createTerminal()
    constructed.write('direct terminal')
    expect(constructed.readLines(0, 1)[0]?.text).toContain('direct terminal')
    expect(constructed.runtime).toBe(runtime)
    expect(runtime.bridge.terminalCount).toBe(2)

    runtime.dispose()

    expect(runtime.bridge.terminalCount).toBe(0)
    expect(() => constructed.write('closed')).toThrow('runtime has been disposed')
    expect(() => created.write('closed')).toThrow('runtime has been disposed')
    expect(() => new GhosttyTerminal(runtime!, {})).toThrow('runtime has been disposed')
  })
})

describe('runtime URL compilation', () => {
  it('uses streaming compilation for native and bridge URLs', async () => {
    const { assets } = await stubWasmUrls()
    const streaming = vi.spyOn(WebAssembly, 'compileStreaming')
    runtime = await GhosttyRuntime.create(assets)
    expect(streaming).toHaveBeenCalledTimes(2)
  })

  it('falls back to byte compilation when streaming rejects a response', async () => {
    const { assets } = await stubWasmUrls()
    const streaming = vi
      .spyOn(WebAssembly, 'compileStreaming')
      .mockRejectedValue(new TypeError('MIME type is not application/wasm'))
    runtime = await GhosttyRuntime.create(assets)
    expect(streaming).toHaveBeenCalledTimes(2)
    expect(runtime.exports.memory.buffer.byteLength).toBeGreaterThan(0)
  })
})

describe('libghostty-vt callback bridge', () => {
  it('handles pointer, out-struct, and sret callback shapes', async () => {
    runtime = await GhosttyRuntime.create()
    const writes: Uint8Array[] = []
    let titleChanges = 0
    const terminal = runtime.createTerminal({
      columns: 80,
      rows: 24,
      effects: {
        titleChanged: () => {
          titleChanges += 1
        },
        writePty: (bytes) => writes.push(bytes),
        xtversion: 'ghostty-webgpu-test',
      },
    })

    terminal.write('\u001b[c')
    terminal.write('\u001b[>q')
    terminal.write('\u001b[18t')
    terminal.write('\u001b]0;bridge-title\u0007')

    const output = decoder.decode(Buffer.concat(writes))
    expect(output).toContain('\u001b[?62;1;6;22c')
    expect(output).toContain('ghostty-webgpu-test')
    expect(output).toContain('\u001b[8;24;80t')
    expect(titleChanges).toBe(1)
    expect(terminal.title).toBe('bridge-title')
    terminal.dispose()
  })

  it('dispatches bell and reports the configured color scheme', async () => {
    runtime = await GhosttyRuntime.create()
    const writes: Uint8Array[] = []
    let bellCount = 0
    const terminal = runtime.createTerminal({
      effects: {
        bell: () => {
          bellCount += 1
        },
        colorScheme: ColorScheme.Dark,
        writePty: (bytes) => writes.push(bytes),
      },
    })

    terminal.write('\u0007\u001b[?996n')

    expect(bellCount).toBe(1)
    expect(decoder.decode(Buffer.concat(writes))).toBe('\u001b[?997;1n')
    terminal.dispose()
  })

  // build:wasm leaves out Ghostty's glyph protocol: we never draw registered glyphs.
  it('does not advertise the glyph protocol but still parses OSC color names', async () => {
    runtime = await GhosttyRuntime.create()
    const writes: Uint8Array[] = []
    const terminal = runtime.createTerminal({
      effects: { writePty: (bytes) => writes.push(bytes) },
    })

    terminal.write('\u001b_25a1;s\u001b\\\u001b_25a1;q;cp=e0b0\u001b\\')
    terminal.write('\u001b]11;LightGoldenrodYellow\u0007\u001b]11;?\u0007')

    expect(decoder.decode(Buffer.concat(writes))).toBe('\u001b]11;rgb:fafa/fafa/d2d2\u0007')
    expect(terminal.colors.background).toEqual({ r: 250, g: 250, b: 210 })
    terminal.dispose()
  })

  it('copies OSC 52 clipboard content before the callback returns', async () => {
    runtime = await GhosttyRuntime.create()
    const clipboardWrites: ClipboardWrite[] = []
    const terminal = runtime.createTerminal({
      effects: {
        clipboardWrite: (write) => {
          clipboardWrites.push(write)
          return ClipboardWriteResult.Success
        },
      },
    })

    terminal.write('\u001b]52;c;Y29waWVkIGNvbnRlbnQ=\u0007')

    const first = clipboardWrites[0]!
    const firstContent = first.contents[0]!
    expect(first.location).toBe(ClipboardLocation.Standard)
    expect(firstContent.mime).toBe('text/plain')
    expect(decoder.decode(firstContent.data)).toBe('copied content')
    expect(firstContent.data.buffer).not.toBe(runtime.exports.memory.buffer)

    terminal.write('\u001b]52;c;cmVwbGFjZW1lbnQ=\u0007')

    expect(clipboardWrites).toHaveLength(2)
    expect(decoder.decode(firstContent.data)).toBe('copied content')
    terminal.dispose()
  })

  it('ignores an invalid clipboard request when no effect is configured', async () => {
    runtime = await GhosttyRuntime.create()
    const terminal = runtime.createTerminal()
    const callback = runtime.bridge.imports.env?.clipboard_write

    expect(callback).toBeTypeOf('function')
    if (typeof callback !== 'function') return
    expect(callback(terminal.handle, 0, 0)).toBeUndefined()
    terminal.dispose()
  })

  it('enforces process-global PNG setup before terminals exist', async () => {
    runtime = await GhosttyRuntime.create({
      decodePng: () => ({
        height: 1,
        pixels: new Uint8Array([12, 34, 56, 255]),
        width: 1,
      }),
    })
    const terminal = runtime.createTerminal()

    expect(() => runtime?.configurePngDecoder(undefined)).toThrow(
      'PNG decoding must be configured before the first terminal is created',
    )
    terminal.dispose()
    expect(() => runtime?.configurePngDecoder(undefined)).not.toThrow()
  })
})

describe('VT corpus rendering', () => {
  it.each([
    {
      input: 'first\r\nsecond',
      name: 'line controls',
      verify(rows: readonly RenderRow[]) {
        expect(rowText(rows[0]!)).toBe('first   ')
        expect(rowText(rows[1]!)).toBe('second  ')
      },
    },
    {
      input: 'e\u0301界',
      name: 'combining and wide graphemes',
      verify(rows: readonly RenderRow[]) {
        expect(rows[0]?.cells[0]?.text).toBe('e\u0301')
        expect(rows[0]?.cells[1]?.text).toBe('界')
        expect(rows[0]?.cells[2]?.text).toBe('')
        expect(rows[0]?.cells[0]?.continuation).toBe(false)
        expect(rows[0]?.cells[1]?.continuation).toBe(false)
        expect(rows[0]?.cells[2]?.continuation).toBe(true)
        expect(rows[0]?.cells[3]?.continuation).toBe(false)
      },
    },
    {
      input: '\u001b[2;3HX',
      name: 'cursor positioning',
      verify(rows: readonly RenderRow[]) {
        expect(rows[1]?.cells[2]?.text).toBe('X')
      },
    },
    {
      input: '\u001b[31;1;4mR\u001b[0m',
      name: 'SGR color and decorations',
      verify(rows: readonly RenderRow[]) {
        const cell = rows[0]?.cells[0]
        expect(cell?.text).toBe('R')
        expect(cell?.foreground).toEqual({ b: 102, g: 102, r: 204 })
        expect(cell?.style?.bold).toBe(true)
        expect(cell?.style?.underline).toBe(1)
      },
    },
  ])('maps $name into render-state cells', async ({ input, verify }) => {
    runtime = await GhosttyRuntime.create()
    const terminal = runtime.createTerminal({ columns: 8, rows: 3 })
    const renderState = runtime.createRenderState(terminal)
    terminal.write(input)

    const snapshot = renderState.snapshot()

    expect(snapshot.dirty).toBe(RenderStateDirty.Full)
    verify(snapshot.rows)
    renderState.dispose()
    terminal.dispose()
  })

  it('distinguishes a wrapped wide spacer head from its continuation tail', async () => {
    runtime = await GhosttyRuntime.create()
    const terminal = runtime.createTerminal({ columns: 2, rows: 2 })
    const renderState = runtime.createRenderState(terminal)
    terminal.write('A界')

    const rows = renderState.snapshot().rows

    expect(rows[0]?.cells[1]).toMatchObject({ continuation: false, text: '' })
    expect(rows[1]?.cells[0]).toMatchObject({ continuation: false, text: '界' })
    expect(rows[1]?.cells[1]).toMatchObject({ continuation: true, text: '' })
    renderState.dispose()
    terminal.dispose()
  })

  it('performs a guarded visual clear without resetting terminal state', async () => {
    runtime = await GhosttyRuntime.create()
    const terminal = runtime.createTerminal({ columns: 5, rows: 3 })
    const renderState = runtime.createRenderState(terminal)
    terminal.write('\u001b]0;kept-title\u0007\u001b[?2004hone\r\ntwo\r\nthree\r\nlast!')
    expect(terminal.selectAll()).toBe(true)

    terminal.clear()

    const snapshot = renderState.snapshot()
    expect(snapshot.rows.map(rowText)).toEqual(['     ', '     ', '     '])
    expect(terminal.cursor).toMatchObject({ pendingWrap: false, x: 0, y: 0 })
    expect(terminal.scrollbackLength).toBe(0)
    expect(terminal.title).toBe('kept-title')
    expect(terminal.isModeEnabled(TerminalMode.BracketedPaste)).toBe(true)
    expect(terminal.hasSelection).toBe(false)

    terminal.write('next')
    expect(renderState.snapshot().rows.map(rowText)).toEqual(['next ', '     ', '     '])

    terminal.write('\u001b[?69h\u001b[2;4s\u001b[2;3r\u001b[?6h')
    expect(terminal.isModeEnabled(TerminalMode.Origin)).toBe(true)
    expect(terminal.isModeEnabled(TerminalMode.LeftRightMargin)).toBe(true)
    expect(terminal.cursor).toMatchObject({ x: 1, y: 1 })
    terminal.clear()
    expect(terminal.isModeEnabled(TerminalMode.Origin)).toBe(true)
    expect(terminal.isModeEnabled(TerminalMode.LeftRightMargin)).toBe(true)
    expect(terminal.cursor).toMatchObject({ x: 1, y: 1 })
    terminal.clear()
    expect(terminal.cursor).toMatchObject({ x: 1, y: 1 })
    renderState.dispose()
    terminal.dispose()
  })

  it('removes ISO-protected cells through Ghostty scroll-and-clear semantics', async () => {
    runtime = await GhosttyRuntime.create()
    const terminal = runtime.createTerminal({ columns: 9, rows: 2 })
    const renderState = runtime.createRenderState(terminal)
    terminal.write('\u001bVprotected\u001bW')

    terminal.clear()

    expect(renderState.snapshot().rows.map(rowText)).toEqual(['         ', '         '])
    expect(terminal.scrollbackLength).toBe(0)
    renderState.dispose()
    terminal.dispose()
  })

  it('rejects visual clear without mutating an unfinished VT sequence', async () => {
    runtime = await GhosttyRuntime.create()
    const terminal = runtime.createTerminal({ columns: 5, rows: 2 })
    const renderState = runtime.createRenderState(terminal)
    terminal.write('safe')
    expect(terminal.selectAll()).toBe(true)
    terminal.write('\u001b]0;par')
    const rows = renderState.snapshot().rows.map(rowText)
    const cursor = terminal.cursor

    expect(() => terminal.clear()).toThrow(
      'Cannot insert the visual clear sequence while the VT parser is mid-sequence',
    )
    expect(renderState.snapshot().rows.map(rowText)).toEqual(rows)
    expect(terminal.cursor).toEqual(cursor)
    expect(terminal.hasSelection).toBe(true)

    terminal.write('ser\u0007')
    expect(terminal.title).toBe('parser')
    terminal.write(Uint8Array.of(0xf0))
    expect(terminal.tryClear()).toBe(true)
    expect(renderState.snapshot().rows.map(rowText)).toEqual(['     ', '     '])
    terminal.write(Uint8Array.of(0x9f, 0x98, 0x84))
    expect(renderState.snapshot().rows[0]!.cells[0]!.text).toBe('\u{1F604}')
    terminal.write('\u001b[3')
    expect(terminal.tryClear()).toBe(false)
    expect(() => terminal.clear()).toThrow(
      'Cannot insert the visual clear sequence while the VT parser is mid-sequence',
    )
    renderState.dispose()
    terminal.dispose()
  })

  it('runs a callback where the native stream returns to ground', async () => {
    runtime = await GhosttyRuntime.create()
    const terminal = runtime.createTerminal({ columns: 8, rows: 2 })
    const renderState = runtime.createRenderState(terminal)
    const bytes = (value: string) => new TextEncoder().encode(value)
    const marks: string[] = []
    const mark = () => marks.push(rowText(renderState.snapshot().rows[0]!).trimEnd())

    expect(terminal.writeThroughGround(bytes('abc'), 8, mark)).toBe(true)
    expect(marks).toEqual([''])
    terminal.write('\u001b[31')
    expect(terminal.writeThroughGround(bytes('mABC'), 8, mark)).toBe(true)
    expect(marks).toEqual(['', 'abc'])
    expect(rowText(renderState.snapshot().rows[0]!).trimEnd()).toBe('abcABC')
    terminal.write('\u001b[')
    expect(terminal.writeThroughGround(bytes('12;'), 8, mark)).toBe(false)
    expect(terminal.vtGround).toBe(false)
    expect(terminal.writeThroughGround(new Uint8Array(), 8, mark)).toBe(false)
    // Past the limit the rest is written without a callback, even where it reaches ground.
    expect(terminal.writeThroughGround(bytes('1mD'), 1, mark)).toBe(false)
    expect(terminal.vtGround).toBe(true)
    expect(marks).toHaveLength(2)

    terminal.reset()
    terminal.write('H')
    terminal.write(Uint8Array.of(0xe2, 0x82))
    expect(terminal.tryClear()).toBe(true)
    renderState.dispose()
    terminal.dispose()
  })

  it('rejects a write-through limit that is not a nonnegative safe integer', async () => {
    runtime = await GhosttyRuntime.create()
    const terminal = runtime.createTerminal({ columns: 8, rows: 2 })
    const renderState = runtime.createRenderState(terminal)
    terminal.write('old\u001b]0;')
    const input = new TextEncoder().encode('A\u0007B')
    for (const limit of [1.5, -1, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53]) {
      expect(() => terminal.writeThroughGround(input, limit, () => undefined)).toThrow(
        'limit must be a safe integer',
      )
    }
    expect(terminal.vtGround).toBe(false)
    expect(rowText(renderState.snapshot().rows[0]!).trimEnd()).toBe('old')
    expect(terminal.writeThroughGround(input, 2, () => undefined)).toBe(true)
    expect(terminal.title).toBe('A')
    expect(rowText(renderState.snapshot().rows[0]!).trimEnd()).toBe('oldB')
    renderState.dispose()
    terminal.dispose()
  })

  it('stages a view of linear memory before allocating the write stop', async () => {
    runtime = await GhosttyRuntime.create()
    const memory = runtime.memory
    const terminal = runtime.createTerminal({ columns: 8, rows: 2 })
    terminal.write('\u001b]0;')
    const pointer = memory.allocate(4)
    memory.bytes.set(new TextEncoder().encode('\u0007abc'), pointer)
    const input = memory.bytes.subarray(pointer, pointer + 4)
    const allocateRaw = memory.allocateRaw.bind(memory)
    const wasm = runtime.exports.memory
    const allocate = vi.spyOn(memory, 'allocateRaw').mockImplementation((length) => {
      // Force the growth that detaches every existing view of linear memory.
      wasm.grow(1)
      return allocateRaw(length)
    })
    const reached = terminal.writeThroughGround(input, 4, () => undefined)
    allocate.mockRestore()
    memory.free(pointer, 4)
    expect(reached).toBe(true)
    const renderState = runtime.createRenderState(terminal)
    expect(rowText(renderState.snapshot().rows[0]!).trimEnd()).toBe('abc')
    renderState.dispose()
    terminal.dispose()
  })

  it('reads terminal-driven cursor state as one render snapshot', async () => {
    runtime = await GhosttyRuntime.create()
    const terminal = runtime.createTerminal({ columns: 4, rows: 2 })
    const renderState = runtime.createRenderState(terminal)

    const cursorStyles = [
      { blinking: true, sequence: 1, style: 'block' },
      { blinking: false, sequence: 2, style: 'block' },
      { blinking: true, sequence: 3, style: 'underline' },
      { blinking: false, sequence: 4, style: 'underline' },
      { blinking: true, sequence: 5, style: 'bar' },
      { blinking: false, sequence: 6, style: 'bar' },
    ] as const
    for (const expected of cursorStyles) {
      terminal.write(`\u001b[${expected.sequence} q`)
      renderState.update()
      expect(renderState.readCursor()).toMatchObject({
        blinking: expected.blinking,
        style: expected.style,
      })
    }

    terminal.write('\u001b[3 q\u001b[2;3H')
    renderState.update()
    expect(renderState.readCursor()).toEqual({
      blinking: true,
      passwordInput: false,
      style: 'underline',
      viewport: { wideTail: false, x: 2, y: 1 },
      visible: true,
    })

    terminal.write('\u001b[5 q\u001b[?25l')
    renderState.update()
    expect(renderState.readCursor()).toMatchObject({
      blinking: true,
      style: 'bar',
      visible: false,
    })

    terminal.setDefaultCursorStyle('outline')
    terminal.reset()
    renderState.update()
    expect(renderState.readCursor().style).toBe('outline')

    terminal.write('a\r\nb\r\nc')
    terminal.scrollToTop()
    renderState.update()
    expect(renderState.readCursor().viewport).toBeUndefined()
    renderState.dispose()
    terminal.dispose()
  })
})

describe('damage acknowledgement', () => {
  it('clears global and row damage and preserves targeted re-damage', async () => {
    runtime = await GhosttyRuntime.create()
    const terminal = runtime.createTerminal({ columns: 10, rows: 3 })
    const renderState = runtime.createRenderState(terminal)

    expect(renderState.update()).toBe(RenderStateDirty.Full)
    expect(renderState.readRows({ dirtyOnly: true })).toHaveLength(3)
    expect(renderState.acknowledge()).toBe(3)
    expect(renderState.update()).toBe(RenderStateDirty.False)

    terminal.write('X')

    expect(renderState.update()).toBe(RenderStateDirty.Partial)
    const changedRows = renderState.readRows({ dirtyOnly: true })
    expect(changedRows).toHaveLength(1)
    expect(changedRows[0]?.y).toBe(0)
    expect(changedRows[0]?.cells[0]?.text).toBe('X')
    expect(renderState.acknowledge()).toBe(1)
    expect(renderState.update()).toBe(RenderStateDirty.False)
    renderState.dispose()
    terminal.dispose()
  })
})
