import { afterEach, describe, expect, it } from 'vitest'
import type { GhosttyWasmExports } from '../abi.js'
import { GhosttyRuntime } from '../runtime.js'
import type { TerminalOptions } from '../types.js'
import { createRuntimeWithExports } from './runtime-fixture.js'

const first = { source: 'osc', uri: 'file://Remote.Example/a%20b/%ff' }
const second = { source: 'osc', uri: 'file:///other' }
const osc7 = (uri: string) => `\x1b]7;${uri}\x07`

let runtime: GhosttyRuntime | undefined

afterEach(() => {
  runtime?.dispose()
  runtime = undefined
})

async function createTerminal(options: TerminalOptions = {}) {
  runtime = await GhosttyRuntime.create()
  return runtime.createTerminal({ columns: 16, rows: 3, ...options })
}

async function observePositionReads() {
  let reads = 0
  runtime = await createRuntimeWithExports('ghostty_tracked_grid_ref_point', (exports) => {
    const native = exports as GhosttyWasmExports
    return {
      ...native,
      ghostty_tracked_grid_ref_point(
        ...args: Parameters<GhosttyWasmExports['ghostty_tracked_grid_ref_point']>
      ) {
        reads += 1
        return native.ghostty_tracked_grid_ref_point(...args)
      },
    }
  })
  return { terminal: runtime.createTerminal({ columns: 16, rows: 2 }), reads: () => reads }
}

describe('working-directory provenance', () => {
  it('keeps the exact OSC 7 URI across split headers, payloads, and ST', async () => {
    const terminal = await createTerminal()
    expect(terminal.workingDirectory).toBeUndefined()
    const bytes = new TextEncoder().encode(`\x1b]7;${first.uri}`)
    for (const byte of bytes) terminal.write(Uint8Array.of(byte))
    expect(terminal.workingDirectory).toBeUndefined()
    terminal.write('\x1b')
    terminal.write('\\some.txt')
    expect(terminal.workingDirectory).toEqual(first)
    expect(terminal.workingDirectoryAt({ x: 0, y: 0 })).toEqual(first)
    expect(terminal.readLines(0, 1)[0]?.text).toBe('some.txt')
  })

  it.each([`\x1b]9;9;${second.uri}\x07`, `\x1b]1337;CurrentDir=${second.uri}\x1b\\`])(
    'observes compatible working-directory reports accepted by the native parser',
    async (report) => {
      const terminal = await createTerminal()
      terminal.write(`${osc7(first.uri)}one\r\n${report}two`)
      expect(terminal.workingDirectory).toEqual(second)
      expect(terminal.workingDirectoryAt({ x: 0, y: 0 })).toEqual(first)
      expect(terminal.workingDirectoryAt({ x: 0, y: 1 })).toEqual(second)
    },
  )

  it('records multiple reports in one write at exact physical-cell boundaries', async () => {
    const terminal = await createTerminal()
    terminal.write(`old ${osc7(first.uri)}one.txt ${osc7(second.uri)}two`)
    const snapshot = terminal.workingDirectoryLookup()
    expect(snapshot({ x: 3, y: 0 })).toBeUndefined()
    expect(snapshot({ x: 4, y: 0 })).toEqual(first)
    expect(snapshot({ x: 11, y: 0 })).toEqual(first)
    expect(snapshot({ x: 12, y: 0 })).toEqual(second)
    expect(snapshot({ x: 16, y: 0 })).toBeUndefined()
    expect(snapshot({ x: -1, y: 0 })).toBeUndefined()
    expect(snapshot({ x: 0.5, y: 0 })).toBeUndefined()
    expect(snapshot({ x: 0, y: 3 })).toBeUndefined()
    terminal.reset()
    expect(terminal.workingDirectory).toBeUndefined()
    expect(terminal.workingDirectoryAt({ x: 12, y: 0 })).toBeUndefined()
    expect(snapshot({ x: 12, y: 0 })).toEqual(second)
  })

  it('places a report at the next physical row when wrapping is pending', async () => {
    const terminal = await createTerminal({ columns: 5 })
    terminal.write(`${osc7(first.uri)}界abc${osc7(second.uri)}two`)
    expect(terminal.readLines(0, 2).map(({ text }) => text)).toEqual(['界abc', 'two'])
    expect(terminal.workingDirectoryAt({ x: 1, y: 0 })).toEqual(first)
    expect(terminal.workingDirectoryAt({ x: 4, y: 0 })).toEqual(first)
    expect(terminal.workingDirectoryAt({ x: 0, y: 1 })).toEqual(second)
  })

  it('keeps historical coordinates across scrolling and forgets pruned anchors', async () => {
    const terminal = await createTerminal({ rows: 2 })
    terminal.write(`pre\r\n${osc7(first.uri)}one\r\n${osc7(second.uri)}two\r\nthree`)
    expect(terminal.scrollbackLength).toBe(2)
    terminal.scrollToTop()
    expect(terminal.workingDirectoryAt({ x: 0, y: 0 })).toBeUndefined()
    expect(terminal.workingDirectoryAt({ x: 0, y: 1 })).toEqual(first)
    expect(terminal.workingDirectoryAt({ x: 0, y: 2 })).toEqual(second)
    terminal.write('\x1b[3J')
    expect(terminal.scrollbackLength).toBe(0)
    expect(terminal.workingDirectoryAt({ x: 0, y: 0 })).toEqual(second)
    terminal.write(`\r\nfour\r\n\x1b[3J`)
    expect(terminal.workingDirectoryAt({ x: 0, y: 0 })).toBeUndefined()
    expect(terminal.workingDirectory).toEqual(second)
  })

  it('keeps a repeated report after the earlier report is pruned', async () => {
    const terminal = await createTerminal({ rows: 2 })
    terminal.write(`${osc7(first.uri)}old.txt\r\n${osc7(first.uri)}new.txt\r\nlive.txt`)
    expect(terminal.readLogicalLine(0)?.workingDirectories).toEqual([
      { textStart: 0, textEnd: 7, directory: first },
    ])

    terminal.write('\x1b[3J')
    terminal.write(`\r\n${osc7(first.uri)}more.txt`)
    expect(terminal.readLogicalLine(0)).toMatchObject({
      text: 'new.txt',
      workingDirectories: [{ textStart: 0, textEnd: 7, directory: first }],
    })
  })

  it('keeps each retained report when the first of three repeated reports is pruned', async () => {
    const terminal = await createTerminal({ rows: 3 })
    const lines = ['old.txt', 'retained.txt', 'latest.txt']
    terminal.write(`${lines.map((line) => `${osc7(first.uri)}${line}\r\n`).join('')}live.txt`)
    terminal.write('\x1b[3J')
    expect(terminal.readLogicalLine(0)).toMatchObject({
      text: 'retained.txt',
      workingDirectories: [{ textStart: 0, textEnd: 12, directory: first }],
    })
    expect(terminal.readLogicalLine(1)).toMatchObject({
      text: 'latest.txt',
      workingDirectories: [{ textStart: 0, textEnd: 10, directory: first }],
    })
  })

  it('keeps the first and latest reports through a long run of the same directory', async () => {
    const { terminal, reads } = await observePositionReads()
    const reportCount = 1025
    terminal.write(
      `${osc7(first.uri)}first.txt\r\n${`${osc7(first.uri)}repeated.txt\r\n`.repeat(reportCount - 2)}${osc7(first.uri)}last.txt\r\nlive.txt`,
    )
    expect(reads()).toBeGreaterThan(0)
    expect(reads()).toBeLessThanOrEqual(reportCount * 4)
    expect(terminal.readLogicalLine(0)).toMatchObject({
      text: 'first.txt',
      workingDirectories: [{ textStart: 0, textEnd: 9, directory: first }],
    })
    terminal.write('\x1b[3J')
    expect(terminal.readLogicalLine(0)).toMatchObject({
      text: 'last.txt',
      workingDirectories: [{ textStart: 0, textEnd: 8, directory: first }],
    })
  })

  it('reclaims erased report positions before compacting history', async () => {
    const terminal = await createTerminal({ rows: 2 })
    const report = osc7(first.uri)
    terminal.write(`${`${report}history.txt\r\n`.repeat(1023)}${report}retained.txt\r\n`)
    terminal.write(`\x1b[3J${report}latest.txt`)
    expect(terminal.readLogicalLine(0)).toMatchObject({
      text: 'retained.txt',
      workingDirectories: [{ textStart: 0, textEnd: 12, directory: first }],
    })
    expect(terminal.readLogicalLine(1)).toMatchObject({
      text: 'latest.txt',
      workingDirectories: [{ textStart: 0, textEnd: 10, directory: first }],
    })
  })

  it('updates reports at the same position without rescanning earlier boundaries', async () => {
    const { terminal, reads } = await observePositionReads()
    terminal.write(
      Array.from(
        { length: 128 },
        (_, index) => `${osc7(`file:///dir-${index}`)}row${index}\r\n`,
      ).join(''),
    )
    const priorReads = reads()
    const reportCount = 1025
    terminal.write(`${osc7(first.uri).repeat(reportCount)}live.txt`)
    expect(reads() - priorReads).toBeLessThanOrEqual(reportCount * 4)
    expect(terminal.readLogicalLine(0)?.workingDirectories).toEqual([
      { textStart: 0, textEnd: 4, directory: { source: 'osc', uri: 'file:///dir-0' } },
    ])
    expect(terminal.readLogicalLine(128)?.workingDirectories).toEqual([
      { textStart: 0, textEnd: 8, directory: first },
    ])
  })

  it('keeps the current PWD and discards positions after width reflow or visual clear', async () => {
    const terminal = await createTerminal({ columns: 8 })
    terminal.write(`${osc7(first.uri)}some.txt`)
    terminal.resize({ columns: 4 })
    expect(terminal.workingDirectory).toEqual(first)
    expect(terminal.workingDirectoryAt({ x: 0, y: 0 })).toBeUndefined()
    terminal.clear()
    expect(terminal.workingDirectory).toEqual(first)
    terminal.write(`${osc7(first.uri)}new`)
    expect(terminal.workingDirectoryAt({ x: 0, y: 0 })).toEqual(first)
    terminal.clear()
    expect(terminal.workingDirectoryAt({ x: 0, y: 0 })).toBeUndefined()
    terminal.write(`\x1bc${osc7(first.uri)}fresh`)
    expect(terminal.workingDirectoryAt({ x: 0, y: 0 })).toEqual(first)
    terminal.write('\x1bc')
    expect(terminal.workingDirectory).toBeUndefined()
    expect(terminal.workingDirectoryAt({ x: 0, y: 0 })).toBeUndefined()
  })

  it.each([
    { name: 'widening', columns: 80, select: '\x1b[?40h\x1b[?3h', width: 132, text: 90 },
    { name: 'narrowing', columns: 132, select: '\x1b[?40h\x1b[?3l', width: 80, text: 70 },
  ])('records reports at the live width after DECCOLM $name', async (sample) => {
    const terminal = await createTerminal({ columns: sample.columns })
    terminal.write(sample.select)
    expect(terminal.size.columns).toBe(sample.width)
    terminal.write(`${osc7(first.uri)}${'a'.repeat(sample.text)}${osc7(second.uri)}foo.ts`)
    terminal.write(`\r\n${osc7(first.uri)}next`)
    expect(terminal.readLogicalLine(0)?.workingDirectories).toEqual([
      { textStart: 0, textEnd: sample.text, directory: first },
      { textStart: sample.text, textEnd: sample.text + 6, directory: second },
    ])
    expect(terminal.workingDirectoryAt({ x: sample.width - 1, y: 0 })).toEqual(second)
    expect(terminal.workingDirectoryAt({ x: sample.width, y: 0 })).toBeUndefined()
    expect(terminal.workingDirectoryAt({ x: 0, y: 1 })).toEqual(first)
  })

  it('discards positions only when an explicit resize reflows the DECCOLM grid', async () => {
    const terminal = await createTerminal({ columns: 80 })
    terminal.write(`\x1b[?40h\x1b[?3h${osc7(first.uri)}some.txt`)
    terminal.resize({ columns: 132 })
    expect(terminal.workingDirectoryAt({ x: 0, y: 0 })).toEqual(first)
    terminal.write('\x1b[?3l')
    terminal.write(`${osc7(first.uri)}some.txt`)
    terminal.resize({ columns: 80 })
    expect(terminal.workingDirectoryAt({ x: 0, y: 0 })).toEqual(first)
    terminal.resize({ columns: 132 })
    expect(terminal.workingDirectoryAt({ x: 0, y: 0 })).toBeUndefined()
  })

  it('reports the latest directory in the alternate screen and forgets an ambiguous primary tail', async () => {
    const terminal = await createTerminal()
    terminal.write(`${osc7(first.uri)}one\r\n${osc7(second.uri)}two\r\n`)
    terminal.write('\x1b[?1049h')
    expect(terminal.workingDirectoryAt({ x: 0, y: 0 })).toBeUndefined()
    terminal.write(`\x1b[H${osc7(first.uri)}alternate`)
    expect(terminal.workingDirectory).toEqual(first)
    expect(terminal.workingDirectoryAt({ x: 0, y: 0 })).toBeUndefined()
    terminal.write('\x1b[?1049l')
    expect(terminal.workingDirectoryAt({ x: 0, y: 0 })).toEqual(first)
    expect(terminal.workingDirectoryAt({ x: 0, y: 1 })).toBeUndefined()
    expect(terminal.workingDirectory).toEqual(first)
  })

  it('leaves existing text beyond a backward report boundary unknown', async () => {
    const terminal = await createTerminal()
    terminal.write(`${osc7(first.uri)}existing\r\nother\x1b[1;4H${osc7(second.uri)}`)
    expect(terminal.workingDirectory).toEqual(second)
    expect(terminal.workingDirectoryAt({ x: 2, y: 0 })).toEqual(first)
    expect(terminal.workingDirectoryAt({ x: 3, y: 0 })).toBeUndefined()
    expect(terminal.workingDirectoryAt({ x: 0, y: 1 })).toBeUndefined()
  })

  it.each([
    osc7(''),
    osc7('file://host/invalid%2'),
    osc7('file://host/a%00'),
    osc7('file://host/relative?query'),
    osc7('file://user@host/secret'),
    osc7('/path/without/authority'),
  ])('leaves invalid file URI reports unknown (%#)', async (report) => {
    const terminal = await createTerminal()
    terminal.write(`${osc7(first.uri)}known\r\n${report}unknown`)
    expect(terminal.workingDirectory).toBeUndefined()
    expect(terminal.workingDirectoryAt({ x: 0, y: 0 })).toEqual(first)
    expect(terminal.workingDirectoryAt({ x: 0, y: 1 })).toBeUndefined()
  })

  it('retains the last accepted report when the native parser drops an oversized sequence', async () => {
    const terminal = await createTerminal()
    terminal.write(
      `${osc7(first.uri)}known\r\n${osc7(`file://host/${'a'.repeat(4096)}`)}still known`,
    )
    expect(terminal.workingDirectory).toEqual(first)
    expect(terminal.workingDirectoryAt({ x: 0, y: 1 })).toEqual(first)
  })
})
