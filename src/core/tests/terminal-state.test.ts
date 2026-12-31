import { afterEach, describe, expect, it, vi } from 'vitest'
import { GhosttyResult, type GhosttyWasmExports } from '../abi.js'
import { GhosttyError, SerializeStateDeferredError } from '../error.js'
import type { SerializeStateDeferral } from '../error.js'
import { GhosttyRuntime } from '../runtime.js'
import { stateHeaderBytes } from '../terminal-state.js'
import { createRuntimeWithExports } from './runtime-fixture.js'
import type { GhosttyTerminal } from '../terminal.js'
import type { TerminalOptions } from '../types.js'

const decoder = new TextDecoder()
let runtime: GhosttyRuntime | undefined

afterEach(() => {
  runtime?.dispose()
  runtime = undefined
})

interface Probed {
  readonly replies: string[]
  readonly terminal: GhosttyTerminal
}

const decModes = [
  1, 3, 5, 6, 7, 12, 25, 45, 47, 66, 69, 1000, 1002, 1003, 1004, 1005, 1006, 1007, 1015, 1016, 1047,
  1048, 1049, 2004, 2026, 2027, 2031,
]
// DECRQM for every mode, CPR, the Kitty flags, and DECRQSS for the style and scrolling region.
const stateQueries = decModes
  .map((mode) => `\u001b[?${mode}$p`)
  .concat(['\u001b[4$p', '\u001b[20$p', '\u001b[6n', '\u001b[?u', '\u001bP$qm\u001b\\'])
  .concat(['\u001bP$qr\u001b\\'])
  .join('')

async function ensureRuntime(): Promise<GhosttyRuntime> {
  runtime ??= await GhosttyRuntime.create()
  return runtime
}

async function probed(options: TerminalOptions = {}): Promise<Probed> {
  const native = await ensureRuntime()
  const replies: string[] = []
  const terminal = native.createTerminal({
    serializable: true,
    ...options,
    effects: { writePty: (bytes) => replies.push(decoder.decode(bytes)) },
  })
  return { replies, terminal }
}

async function restore(source: Probed, options: TerminalOptions = {}): Promise<Probed> {
  return probed({ ...options, state: source.terminal.serializeState() })
}

function deferral(serialize: () => unknown): SerializeStateDeferral | undefined {
  try {
    serialize()
  } catch (error) {
    if (error instanceof SerializeStateDeferredError) return error.reason
    throw error
  }
  return undefined
}

function failingEffect(): never {
  throw new Error('effect failed')
}

async function bellThrows() {
  const native = await ensureRuntime()
  return native.createTerminal({
    effects: {
      bell: () => {
        throw new Error('bell handler')
      },
    },
    serializable: true,
  })
}

function answer(probe: Probed, query: string): string {
  const start = probe.replies.length
  probe.terminal.write(query)
  return probe.replies.slice(start).join('')
}

function styledText(terminal: GhosttyTerminal): string | undefined {
  if (!terminal.selectAll()) return undefined
  const text = terminal.getSelection({ format: 'vt', trim: false, unwrap: false })
  terminal.clearSelection()
  return text
}

function observe(probe: Probed): unknown {
  const { terminal } = probe
  const { columns, rows } = terminal.size
  return {
    cursor: terminal.cursor,
    grid: { columns, rows },
    kitty: terminal.kittyKeyboardFlags,
    lines: terminal.readLines(0, terminal.totalRows),
    mouseTracking: terminal.mouseTracking,
    pwd: terminal.workingDirectory,
    reports: answer(probe, stateQueries),
    screen: terminal.activeScreen,
    scrollback: terminal.scrollbackLength,
    styled: styledText(terminal),
    title: terminal.title,
  }
}

// Hidden state shows up only after later input: popping a stack, leaving the alternate screen,
// restoring saved modes or the saved cursor, printing in a designated charset, tabbing.
const probes = [
  '',
  '\u001b[<u',
  '\u001b[<u',
  '\u001b8',
  '\u001b[?1000;1002;1003;1006;2004;1;7;25r',
  '\u001b[?1049l',
  '\u001b[<u',
  '\u001b[<u',
  '\u001b[?1049l\u001b8',
  '\r\tA\tB\u000eq\u000fq\u001b(Bq',
  '\u001b[1;1H\u001b[99B\n\n\nend',
]

async function expectRoundTrip(stream: string, options: TerminalOptions = {}): Promise<void> {
  const source = await probed(options)
  source.terminal.write(stream)
  const restored = await restore(source)
  expect(restored.replies).toEqual([])
  for (const probe of probes) {
    source.terminal.write(probe)
    restored.terminal.write(probe)
    expect(observe(restored), JSON.stringify(probe)).toEqual(observe(source))
  }
}

describe('serializeState', () => {
  it('restores the alternate screen over a saved main screen with per-screen Kitty stacks', async () => {
    await expectRoundTrip(
      [
        'main \u001b[1;31mred\u001b[0m line\r\nsecond\r\n',
        '\u001b[3;5H\u001b7\u001b[>1u\u001b[>3u\u001b[>5u\u001b[<u',
        '\u001b[?1049h\u001b[>4u\u001b[>8u\u001b[>9u\u001b[<1u',
        'alt \u001b[4mscreen\u001b[0m\u001b[2;2H',
      ].join(''),
      { columns: 20, rows: 6 },
    )
  })

  it('restores modes saved with CSI ? s for a later CSI ? r', async () => {
    await expectRoundTrip(
      [
        '\u001b[?1000h\u001b[?1006h\u001b[?2004h\u001b[?1h\u001b[?7l',
        '\u001b[?1000;1006;2004;1;7s',
        '\u001b[?1000l\u001b[?1006l\u001b[?2004l\u001b[?1l\u001b[?7h\u001b[?25l',
      ].join(''),
    )
  })

  it('restores mouse tracking and encoding as the last operation left them', async () => {
    await expectRoundTrip('\u001b[?1002h\u001b[?1003h\u001b[?1006h\u001b[?1015h\u001b[?1003l')
    await expectRoundTrip('\u001b[?1000h\u001b[?1002h\u001b[?1005h\u001b[?1004h\u001b[?1007l')
  })

  it('restores what a DECSTR soft reset kept and what it reset', async () => {
    await expectRoundTrip(
      [
        '\u001b[?1049h\u001b[?2004h\u001b[?1004h\u001b[?1h\u001b[?6h\u001b[2;4r',
        '\u001b[1;7m\u001b7\u001b(0\u001b[>2u',
        '\u001b[!p',
        'after',
      ].join(''),
      { columns: 12, rows: 6 },
    )
  })

  it('restores wide characters, wrapped lines, and scrollback', async () => {
    const history = Array.from({ length: 40 }, (_, index) => `line ${index}\r\n`).join('')
    await expectRoundTrip(
      `${history}日本語のテキストです 😀👍🏽 é a long line that wraps around twice\r\nx`,
      { columns: 10, rows: 4 },
    )
  })

  it('restores the scrolling region, tabstops, charsets, style, title, and directory', async () => {
    await expectRoundTrip(
      [
        '\u001b]0;state title\u0007\u001b]7;file://host/tmp/work\u0007',
        '\u001b[3g\u001b[5G\u001bH\u001b[9G\u001bH\u001b[2;5r\u001b[?69h\u001b[2;9s',
        '\u001b)0\u001b(B\u001b[38;5;202;48;2;1;2;3;3m\u001b[5;3H',
      ].join(''),
      { columns: 16, rows: 6 },
    )
  })

  it('restores the grid size and resizes when asked', async () => {
    const source = await probed({ columns: 30, rows: 5 })
    source.terminal.write('a wrapped line that reflows when the grid narrows')
    const same = await restore(source)
    expect(same.terminal.size).toMatchObject({ columns: 30, rows: 5 })
    const narrow = await restore(source, { columns: 12, rows: 5 })
    const reference = await probed({ columns: 30, rows: 5 })
    reference.terminal.write('a wrapped line that reflows when the grid narrows')
    reference.terminal.resize({ columns: 12 })
    expect(observe(narrow)).toEqual(observe(reference))
  })

  it('keeps the resized geometry when the in-band report throws', async () => {
    const native = await ensureRuntime()
    const replies: string[] = []
    const writePty = (bytes: Uint8Array): void => {
      const reply = decoder.decode(bytes)
      if (reply === '\u001b[48;5;14;100;140t') throw new Error('resize report')
      replies.push(reply)
    }
    const terminal = native.createTerminal({ columns: 12, rows: 3, effects: { writePty } })
    terminal.write('\u001b[?2048h')
    const next = { columns: 14, rows: 5, cellWidth: 10, cellHeight: 20 }
    expect(() => terminal.resize(next)).toThrow('resize report')

    const source = { replies, terminal }
    const restored = await restore(source)
    expect(restored.replies).toEqual([])
    for (const probe of [source, restored]) {
      expect(probe.terminal.size).toEqual(next)
      expect(answer(probe, '\u001b[18t\u001b[16t')).toBe('\u001b[8;5;14t\u001b[6;20;10t')
      probe.terminal.resize({ cellWidth: 9 })
      expect(probe.terminal.size).toEqual({ ...next, cellWidth: 9 })
    }
  })

  it('keeps the previous geometry when native resize fails', async () => {
    runtime = await createRuntimeWithExports('ghostty_terminal_resize', (exports) => {
      const native = exports as GhosttyWasmExports
      return { ...native, ghostty_terminal_resize: vi.fn(native.ghostty_terminal_resize) }
    })
    const source = await probed({ columns: 12, rows: 3 })
    const previous = source.terminal.size
    vi.mocked(runtime.exports.ghostty_terminal_resize).mockReturnValueOnce(
      GhosttyResult.OutOfMemory,
    )
    expect(() => source.terminal.resize({ columns: 14, cellWidth: 10 })).toThrow('out of memory')
    expect(source.terminal.size).toEqual(previous)
    expect(answer(source, '\u001b[18t\u001b[16t')).toBe('\u001b[8;3;12t\u001b[6;16;8t')
  })

  it('rejects a snapshot from another format version instead of restoring it', async () => {
    const source = await probed()
    source.terminal.write('text')
    const state = source.terminal.serializeState()
    expect(decoder.decode(state.subarray(0, 4))).toBe('GWTS')
    expect(decoder.decode(state.subarray(stateHeaderBytes, stateHeaderBytes + 8))).toBe('GHOSTSNP')
    const header = Uint8Array.from(state)
    header[4] = 0xff
    const upstream = Uint8Array.from(state)
    upstream[stateHeaderBytes + 8] = 0xff
    const garbage = new TextEncoder().encode('\u001b[2Jnot a snapshot')
    const native = await ensureRuntime()
    for (const bad of [header, garbage]) {
      expect(() => native.createTerminal({ state: bad })).toThrow(/Not a terminal state/)
    }
    for (const bad of [upstream, state.subarray(0, state.length - 1)]) {
      expect(() => native.createTerminal({ state: bad })).toThrow(/ghostty_snapshot_decoder_decode/)
    }
    // Every header field is checked before native decoding touches any state.
    const corruptions: [number, number][] = [
      [6, 0], // columns
      [8, 0], // rows
      [10, 0], // cell width
      [14, 0], // cell height
      [18, 9], // cursor style
      [19, 2], // cursor blink
    ]
    for (const [offset, value] of corruptions) {
      const corrupt = Uint8Array.from(state)
      corrupt.fill(0, offset, offset === 10 || offset === 14 ? offset + 4 : offset + 1)
      corrupt[offset] = value
      expect(() => native.createTerminal({ state: corrupt }), `byte ${offset}`).toThrow(
        /header is corrupt/,
      )
    }
    // A failed restore leaves the runtime usable.
    expect(observe(await restore(source))).toEqual(observe(source))
  })
})

describe('restoring leaves the snapshot state alone', () => {
  it('emits no in-band size report, with or without a new grid', async () => {
    const source = await probed({ columns: 20, rows: 4 })
    source.terminal.write('\u001b[?2048h')
    source.replies.length = 0
    const same = await restore(source)
    const resized = await restore(source, { columns: 30 })
    expect(same.replies).toEqual([])
    expect(resized.replies).toEqual([])
    expect(answer(resized, '\u001b[?2048$p')).toBe('\u001b[?2048;1$y')
    // The mode is live: the next resize after creation reports.
    resized.replies.length = 0
    resized.terminal.resize({ columns: 31 })
    expect(resized.replies.join('').startsWith('\u001b[48;4;31;')).toBe(true)
  })

  it('keeps synchronized output held', async () => {
    const source = await probed()
    source.terminal.write('\u001b[?2026hframe')
    const restored = await restore(source)
    expect(restored.terminal.renderHeld).toBe(true)
    expect(answer(restored, '\u001b[?2026$p')).toBe('\u001b[?2026;1$y')
    restored.terminal.write('\u001b[?2026l')
    expect(restored.terminal.renderHeld).toBe(false)
  })

  it('keeps the cell size the source had', async () => {
    const source = await probed({ cellHeight: 18, cellWidth: 9, columns: 20, rows: 4 })
    const same = await restore(source)
    const narrow = await restore(source, { columns: 10 })
    expect(same.terminal.size).toMatchObject({ cellHeight: 18, cellWidth: 9, columns: 20 })
    expect(narrow.terminal.size).toMatchObject({ cellHeight: 18, cellWidth: 9, columns: 10 })
    expect(answer(same, '\u001b[16t')).toBe(answer(source, '\u001b[16t'))
  })

  it('keeps synchronized output held when restoring onto a new grid', async () => {
    const source = await probed({ columns: 20, rows: 4 })
    source.terminal.write('\u001b[?2026hframe')
    const restored = await restore(source, { columns: 30 })
    expect(restored.replies).toEqual([])
    expect(restored.terminal.renderHeld).toBe(true)
    expect(answer(restored, '\u001b[?2026$p')).toBe('\u001b[?2026;1$y')
  })

  it('keeps the configured cell size after DECCOLM changed the grid', async () => {
    const source = await probed({ cellHeight: 18, cellWidth: 9, columns: 80, rows: 24 })
    source.terminal.write('\u001b[?40h\u001b[?3h')
    expect(source.terminal.size.columns).toBe(132)
    const restored = await restore(source)
    const reports = '\u001b[14t\u001b[16t\u001b[18t'
    expect(answer(restored, reports)).toBe(answer(source, reports))
    expect(answer(source, '\u001b[16t')).toBe('\u001b[6;18;9t')
    expect(observe(restored)).toEqual(observe(source))
  })

  it('lets each explicit dimension win after DECCOLM and keeps the rest live', async () => {
    const source = await probed({ cellHeight: 18, cellWidth: 9, columns: 80, rows: 24 })
    source.terminal.write('\u001b[?40h\u001b[?3h')
    const cases: [TerminalOptions, { columns: number; rows: number }][] = [
      [{ columns: 80 }, { columns: 80, rows: 24 }],
      [{ rows: 25 }, { columns: 132, rows: 25 }],
      [
        { columns: 100, rows: 30 },
        { columns: 100, rows: 30 },
      ],
    ]
    for (const [override, grid] of cases) {
      const restored = await restore(source, override)
      const label = JSON.stringify(override)
      expect(restored.terminal.size, label).toMatchObject({ ...grid, cellHeight: 18, cellWidth: 9 })
      expect(answer(restored, '\u001b[18t'), label).toBe(`\u001b[8;${grid.rows};${grid.columns}t`)
      expect(restored.replies, label).toEqual([`\u001b[8;${grid.rows};${grid.columns}t`])
    }
  })

  it('reports an explicit DECCOLM width that matches the live grid', async () => {
    const source = await probed({ cellHeight: 18, cellWidth: 9, columns: 80, rows: 24 })
    source.terminal.write('\u001b[?40h\u001b[?3h')
    const restored = await restore(source, { columns: 132 })
    expect(restored.terminal.size).toMatchObject({ columns: 132, rows: 24 })
    expect(answer(restored, '\u001b[18t')).toBe('\u001b[8;24;132t')
  })

  it('keeps a split UTF-8 scalar in the default tracker so clear() works after a restore', async () => {
    const source = await probed({ columns: 10, rows: 3, serializable: false })
    source.terminal.write(Uint8Array.of(0x6f, 0x6c, 0x64, 0xe6))
    const restored = await restore(source, { serializable: false })
    for (const probe of [source, restored]) {
      expect(probe.terminal.tryClear()).toBe(true)
      expect(probe.terminal.readLines(0, 1)[0]?.text).toBe('')
      probe.terminal.write('kept')
    }
    expect(restored.terminal.readLines(0, 3)).toEqual(source.terminal.readLines(0, 3))
  })

  it('lets no state header value disable the tracker clear() needs', async () => {
    const source = await probed({ columns: 10, rows: 3, serializable: false })
    source.terminal.write(Uint8Array.of(0x6f, 0x6c, 0x64, 0xe6))
    const state = source.terminal.serializeState()
    const native = await ensureRuntime()
    // The native snapshot owns the pending bytes; the header may only add size and cursor.
    for (let offset = 0; offset < stateHeaderBytes; offset += 1) {
      for (const value of [0x05, 0xff]) {
        const tampered = Uint8Array.from(state)
        tampered[offset] = value
        let restored: GhosttyTerminal
        try {
          restored = native.createTerminal({ state: tampered })
        } catch (error) {
          expect(error, `byte ${offset}`).toBeInstanceOf(GhosttyError)
          continue
        }
        expect(restored.tryClear(), `byte ${offset} = ${value}`).toBe(true)
        restored.dispose()
      }
    }
  })

  it('keeps the default cursor style and blink', async () => {
    const source = await probed()
    source.terminal.setDefaultCursorStyle('underline')
    source.terminal.setDefaultCursorBlink(true)
    const restored = await restore(source)
    expect(restored.terminal.defaultCursorStyle).toBe('underline')
    expect(restored.terminal.defaultCursorBlink).toBe(true)
    expect(answer(restored, '\u001b[0 q\u001bP$q q\u001b\\')).toBe(
      answer(source, '\u001b[0 q\u001bP$q q\u001b\\'),
    )
  })
})

describe('serializeState input tracking', () => {
  it('tracks only 4 bytes of unfinished input on a terminal that is not serializable', async () => {
    const source = await probed({ serializable: false })
    source.terminal.write('\u001b]0;ti')
    expect(deferral(() => source.terminal.serializeState())).toBe('unfinished-sequence')
    source.terminal.write('tle\u0007')
    const restored = await restore(source)
    expect(restored.terminal.title).toBe('title')
    // A short CSI and a split UTF-8 scalar fit the same tracker that clear() reads.
    source.terminal.write('\u001b[3')
    const csi = await restore(source, { serializable: false })
    csi.terminal.write('1m')
    source.terminal.write('1m')
    expect(observe(csi)).toEqual(observe(source))
    const bytes = new TextEncoder().encode('\u65e5')
    source.terminal.write(bytes.subarray(0, 2))
    const scalar = await restore(source, { serializable: false })
    scalar.terminal.write(bytes.subarray(2))
    source.terminal.write(bytes.subarray(2))
    expect(observe(scalar)).toEqual(observe(source))
  })

  it('tracks up to 4 KiB of unfinished input and recovers once the parser reaches ground', async () => {
    const source = await probed()
    source.terminal.write(`\u001b]0;${'x'.repeat(4096)}`)
    expect(deferral(() => source.terminal.serializeState())).toBe('unfinished-sequence')
    source.terminal.write('\u0007')
    expect(observe(await restore(source))).toEqual(observe(source))
    source.terminal.write(`\u001b]0;${'y'.repeat(4000)}`)
    const restored = await restore(source)
    source.terminal.write('\u0007')
    restored.terminal.write('\u0007')
    expect(restored.terminal.title).toBe(source.terminal.title)
  })
})

describe('serializeState deferrals', () => {
  it('defers inside a write, from any terminal callback', async () => {
    const native = await ensureRuntime()
    const reasons: (SerializeStateDeferral | undefined)[] = []
    const snapshot = (): void => {
      reasons.push(deferral(() => terminal.serializeState()))
    }
    const terminal: GhosttyTerminal = native.createTerminal({
      effects: { bell: snapshot, titleChanged: snapshot, writePty: snapshot },
      serializable: true,
    })
    terminal.write('\u001b[3')
    terminal.write('1\u0007\u001b]0;t\u0007\u001b[c')
    expect(reasons).toEqual(['reentrant', 'reentrant', 'reentrant'])
    // A callback outside a write defers too: the size report a resize sends.
    terminal.write('m\u001b[?2048h')
    reasons.length = 0
    terminal.resize({ columns: 100 })
    expect(reasons).toEqual(['reentrant'])
  })

  it('cuts a sequence completed inside the write that rang the bell, after the write', async () => {
    const source = await probed()
    let inBell: SerializeStateDeferral | undefined
    const native = await ensureRuntime()
    const terminal = native.createTerminal({
      effects: { bell: () => (inBell = deferral(() => terminal.serializeState())) },
      serializable: true,
    })
    terminal.write('\u001b[3')
    terminal.write('1\u0007')
    expect(inBell).toBe('reentrant')
    const restored = await probed({ state: terminal.serializeState() })
    source.terminal.write('\u001b[31\u0007m')
    restored.terminal.write('m')
    expect(answer(restored, '\u001bP$qm\u001b\\')).toBe(answer(source, '\u001bP$qm\u001b\\'))
  })

  it('defers a snapshot taken between the prefix and suffix of writeThroughGround', async () => {
    const source = await probed()
    source.terminal.write('old\u001b[3')
    let inside: SerializeStateDeferral | undefined
    const bytes = new TextEncoder().encode('1mnext')
    source.terminal.writeThroughGround(bytes, bytes.length, () => {
      inside = deferral(() => source.terminal.serializeState())
      source.terminal.write('\u001b[2J\u001b[H')
    })
    expect(inside).toBe('reentrant')
    expect(observe(await restore(source))).toEqual(observe(source))
  })

  it('aborts the sequence a throwing callback interrupted, so the next write starts at ground', async () => {
    const terminal = await bellThrows()
    terminal.write('\u001b[3')
    // BEL runs inside the CSI, so the parser is still mid-sequence when the handler throws.
    expect(() => terminal.write('1;\u0007')).toThrow(/bell handler/)
    expect(terminal.vtGround).toBe(true)
    const restored = await probed({ state: terminal.serializeState() })
    for (const probe of [terminal, restored.terminal]) {
      probe.write('kept')
      expect(probe.readLines(0, 1)[0]?.text).toBe('kept')
    }
  })

  it('drops a CSI the throwing write completed before a reset and snapshot', async () => {
    const terminal = await bellThrows()
    terminal.write('\u001b[3')
    // The CSI ends and BEL throws before the tracker learns the parser left the sequence.
    expect(() => terminal.write('1m\u0007')).toThrow(/bell handler/)
    terminal.reset()
    const restored = await probed({ state: terminal.serializeState() })
    restored.terminal.write('kept')
    expect(restored.terminal.readLines(0, 1)[0]?.text).toBe('kept')
  })

  it('drops the interrupted CSI while another terminal holds the shared write scratch', async () => {
    const native = await ensureRuntime()
    const terminal = await bellThrows()
    let thrown: unknown
    // The host's bell runs mid-write, so the host still holds the scratch the writes would stage in.
    const host = native.createTerminal({
      effects: {
        bell: () => {
          terminal.write('\u001b[3')
          try {
            terminal.write('1m\u0007')
          } catch (error) {
            thrown = error
          }
          terminal.reset()
        },
      },
    })
    host.write('\u0007')
    expect(thrown).toEqual(new Error('bell handler'))
    const restored = await probed({ state: terminal.serializeState() })
    restored.terminal.write('kept')
    expect(restored.terminal.readLines(0, 1)[0]?.text).toBe('kept')
  })

  it.each([
    ['OSC', { titleChanged: failingEffect }, '\u001b]2;title\u001b\\'],
    ['DCS', { writePty: failingEffect }, '\u001bP$qm\u001b\\'],
  ] as const)(
    'swallows nothing after a %s whose ESC terminator ran a throwing callback',
    async (_kind, effects, sequence) => {
      const native = await ensureRuntime()
      const terminal = native.createTerminal({ effects, serializable: true })
      // The callback runs on ESC, so the backslash after it is never parsed.
      expect(() => terminal.write(sequence)).toThrow(/effect failed/)
      const restored = await probed({ state: terminal.serializeState() })
      for (const probe of [terminal, restored.terminal]) {
        probe.write('kept')
        expect(probe.readLines(0, 1)[0]?.text).toBe('kept')
      }
    },
  )

  it('refuses a DCS a bell callback writes into its own terminal before throwing', async () => {
    const native = await ensureRuntime()
    const replies: string[] = []
    const terminal = native.createTerminal({
      effects: {
        bell: () => {
          terminal.write('\u001bP$qm')
          throw new Error('bell handler')
        },
        writePty: (bytes) => {
          replies.push(decoder.decode(bytes))
          throw new Error('reply failed')
        },
      },
      serializable: true,
    })
    expect(() => terminal.write('\u0007')).toThrow(/callback of its own write/)
    expect(replies).toEqual([])
    const restored = await probed({ state: terminal.serializeState() })
    for (const probe of [terminal, restored.terminal]) {
      probe.write('kept')
      expect(probe.readLines(0, 1)[0]?.text).toBe('kept')
    }
  })

  it('refuses half a UTF-8 character a bell callback writes into its own terminal', async () => {
    const native = await ensureRuntime()
    const terminal = native.createTerminal({
      effects: {
        bell: () => {
          terminal.write(Uint8Array.of(0xe6))
          throw new Error('bell handler')
        },
      },
    })
    expect(() => terminal.write('\u0007')).toThrow(/callback of its own write/)
    terminal.write('日')
    expect(terminal.readLines(0, 1)[0]?.text).toBe('日')
  })

  it.each(['clear', 'tryClear'] as const)(
    'rejects %s in a title callback without changing the terminal',
    async (method) => {
      const native = await ensureRuntime()
      let caught: unknown
      const terminal = native.createTerminal({
        effects: {
          titleChanged: () => {
            try {
              terminal[method]()
            } catch (error) {
              caught = error
            }
          },
        },
      })
      terminal.write('before')
      terminal.write('\u001b]2;title\u0007')
      expect(caught).toBeInstanceOf(GhosttyError)
      expect(caught).toMatchObject({ operation: 'terminal.reentry' })
      expect(terminal.title).toBe('title')
      terminal.write(' after')
      expect(terminal.readLines(0, 1)[0]?.text).toBe('before after')
    },
  )

  it('never replays a stale UTF-8 prefix in clear() after a callback interrupted a write', async () => {
    const native = await ensureRuntime()
    const terminal = native.createTerminal({ effects: { bell: failingEffect } })
    terminal.write(Uint8Array.of(0x6f, 0x6c, 0x64, 0xe6))
    // The scalar breaks, a CSI starts, and BEL throws before the tracker records any of it.
    expect(() => terminal.write(Uint8Array.of(0x97, 0x1b, 0x5b, 0x07))).toThrow(/effect failed/)
    expect(terminal.tryClear()).toBe(true)
    terminal.write('kept')
    expect(terminal.readLines(0, 1)[0]?.text).toBe('kept')
  })

  it('passes encoder failures through instead of calling them deferrals', async () => {
    const source = await probed()
    source.terminal.write('\u001b[31')
    const failure = new RangeError('output slot')
    const memory = runtime!.memory
    const allocate = memory.allocate.bind(memory)
    // The encoder's output slot is the only 8-byte allocation on this path.
    vi.spyOn(memory, 'allocate').mockImplementation((length) => {
      if (length === 8) throw failure
      return allocate(length)
    })
    expect(() => source.terminal.serializeState()).toThrow(failure)
    vi.restoreAllMocks()
    expect(deferral(() => source.terminal.serializeState())).toBeUndefined()
  })

  it('gives every deferral a typed reason that is a GhosttyError', async () => {
    const plain = await probed({ serializable: false })
    plain.terminal.write('\u001b]0;longer than four bytes')
    let caught: unknown
    try {
      plain.terminal.serializeState()
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(SerializeStateDeferredError)
    expect(caught).toBeInstanceOf(GhosttyError)
    expect(caught).toMatchObject({
      operation: 'terminal.serializeState',
      reason: 'unfinished-sequence',
    })
  })
})

describe('serializeState and custom OSC subscriptions', () => {
  it('refuses a cut inside a subscribed OSC until it finishes', async () => {
    const source = await probed()
    const seen: string[] = []
    source.terminal.subscribeCustomOsc(7400, 1, ({ payload }) => seen.push(decoder.decode(payload)))
    for (const pending of ['\u001b]7', '\u001b]740', '0;status=bu']) {
      source.terminal.write(pending)
      expect(deferral(() => source.terminal.serializeState())).toBe('custom-osc')
    }
    source.terminal.write('sy\u0007')
    expect(seen).toEqual(['status=busy'])
    expect(source.terminal.serializeState().length).toBeGreaterThan(0)
  })

  it('still cuts inside an OSC nobody subscribed to', async () => {
    const source = await probed()
    source.terminal.subscribeCustomOsc(7400, 1, () => {})
    source.terminal.write('\u001b]7401;x')
    const restored = await restore(source)
    restored.terminal.write('\u0007after')
    expect(restored.terminal.readLines(0, 1)[0]?.text).toBe('after')
  })
})

describe('serializeState native buffers', () => {
  it('frees the encoded snapshot when copying it out fails', async () => {
    const freed: number[] = []
    let failNextCopy = false
    runtime = await createRuntimeWithExports('ghostty_snapshot_encode_alloc', (exports) => {
      const encode = exports.ghostty_snapshot_encode_alloc as (...args: number[]) => number
      const free = exports.ghostty_free as (...args: number[]) => void
      return {
        ...exports,
        ghostty_free(allocator: number, pointer: number, length: number) {
          freed.push(length)
          free(allocator, pointer, length)
        },
        ghostty_snapshot_encode_alloc(...args: number[]) {
          failNextCopy = true
          return encode(...args)
        },
      }
    })
    const memory = runtime.memory
    const bytes = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(memory), 'bytes')!.get!
    vi.spyOn(memory, 'bytes', 'get').mockImplementation(() => {
      if (!failNextCopy) return bytes.call(memory) as Uint8Array
      failNextCopy = false
      throw new RangeError('out of memory')
    })
    const source = await probed()
    source.terminal.write('text')
    expect(() => source.terminal.serializeState()).toThrow(/out of memory/)
    vi.restoreAllMocks()
    const size = source.terminal.serializeState().length - stateHeaderBytes
    expect(freed.filter((length) => length === size)).toHaveLength(2)
  })

  it('frees the staged snapshot when decoding cannot allocate', async () => {
    const source = await probed()
    const state = source.terminal.serializeState()
    const memory = runtime!.memory
    const freeBytes = vi.spyOn(memory, 'freeBytes')
    vi.spyOn(memory, 'allocateOpaque').mockImplementationOnce(() => {
      throw new RangeError('out of memory')
    })
    expect(() => runtime!.createTerminal({ state })).toThrow(/out of memory/)
    expect(freeBytes).toHaveBeenCalledWith(
      expect.objectContaining({ length: state.length - stateHeaderBytes }),
    )
    vi.restoreAllMocks()
    expect(observe(await restore(source))).toEqual(observe(source))
  })
})

describe('serializeState while output is in flight', () => {
  const stream = [
    'prompt$ \u001b[1;32mok\u001b[0m\r\n',
    '\u001b]0;split title\u0007\u001b]8;;https://example.com\u001b\\link\u001b]8;;\u001b\\',
    '\u001b[?1049h\u001b[>5u\u001b[2;3Hä日😀\u001b[?2004h\u001b[?1049l',
    '\u001bP1;1|17/ab\u001b\\',
    'tail\u001b[38;2;10;20;30mcolor\u001b[m',
  ].join('')

  it('restores the snapshot plus later bytes to the same state as the whole stream', async () => {
    const reference = await probed({ columns: 24, rows: 5 })
    reference.terminal.write(stream)
    const expected = observe(reference)
    const bytes = new TextEncoder().encode(stream)
    for (let cut = 0; cut <= bytes.length; cut += 1) {
      const source = await probed({ columns: 24, rows: 5 })
      source.terminal.write(bytes.subarray(0, cut))
      const restored = await restore(source)
      restored.terminal.write(bytes.subarray(cut))
      expect(observe(restored), `cut at byte ${cut}`).toEqual(expected)
      source.terminal.dispose()
      restored.terminal.dispose()
    }
  })

  it('carries a CSI split across writes into the restored terminal exactly once', async () => {
    const source = await probed({ columns: 20, rows: 3 })
    source.terminal.write('abc\u001b[3')
    const restored = await restore(source)
    source.terminal.write('1mred\u001b[0m')
    restored.terminal.write('1mred\u001b[0m')
    expect(restored.terminal.readLines(0, 1)[0]?.text).toBe('abcred')
    expect(observe(restored)).toEqual(observe(source))
  })

  it('carries an OSC split across writes into the restored terminal exactly once', async () => {
    const source = await probed()
    source.terminal.write('\u001b]0;hel')
    const restored = await restore(source)
    expect(restored.terminal.title).toBe('')
    restored.terminal.write('lo\u0007after')
    expect(restored.terminal.title).toBe('hello')
    expect(restored.terminal.readLines(0, 1)[0]?.text).toBe('after')
  })

  it('serializes again from a restored terminal that is still mid-sequence', async () => {
    const source = await probed()
    source.terminal.write('\u001b]0;ab')
    const first = await restore(source)
    first.terminal.write('cd')
    const second = await restore(first)
    second.terminal.write('ef\u0007')
    expect(second.terminal.title).toBe('abcdef')
  })

  it('keeps tracking unfinished input after reset', async () => {
    const source = await probed()
    source.terminal.write('x')
    source.terminal.reset()
    source.terminal.write('\u001b]0;re')
    const restored = await restore(source)
    restored.terminal.write('set\u0007')
    expect(restored.terminal.title).toBe('reset')
  })
})

describe('serializeState and replies', () => {
  it('never answers a query the source already answered', async () => {
    const source = await probed()
    source.terminal.write('\u001b[c\u001b[6n\u001b[?996n\u001b[>c')
    expect(source.replies.join('')).toContain('\u001b[?62;')
    const restored = await restore(source)
    restored.terminal.write('more output\r\n')
    expect(restored.replies).toEqual([])
  })

  it('leaves a split query to whichever terminal receives its final byte', async () => {
    const source = await probed()
    source.terminal.write('\u001b[')
    const restored = await restore(source)
    expect(restored.replies).toEqual([])
    source.terminal.write('c')
    expect(source.replies).toHaveLength(1)
    expect(source.replies[0]?.startsWith('\u001b[?62;')).toBe(true)
    // A view restored with no writePty effect answers nothing; this one shows the parser state.
    restored.terminal.write('c')
    expect(restored.replies).toEqual(source.replies)
  })

  it('leaves the source as the only replier when the view has no writePty', async () => {
    const source = await probed()
    source.terminal.write('\u001b[?1049h\u001b[')
    const native = await ensureRuntime()
    const view = native.createTerminal({ state: source.terminal.serializeState() })
    view.write('6n\u001b[c')
    source.terminal.write('6n\u001b[c')
    expect(source.replies).toHaveLength(2)
    expect(source.replies[0]?.endsWith('R')).toBe(true)
    expect(source.replies[1]?.endsWith('c')).toBe(true)
    expect(view.cursor).toEqual(source.terminal.cursor)
  })
})
