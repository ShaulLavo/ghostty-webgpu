import { expect, it, onTestFinished } from 'vitest'
import { Terminal } from '../../dist/index.js'
import { Terminal as WorkerTerminal, TerminalWorkerPool } from '../../dist/worker/index.js'
import { requireWorkerWebGl } from '../render/tests/worker-webgl-capability.js'
import { testFontUrl } from '../tests/fonts.js'

const family = 'ReplyOrderMono'
const decoder = new TextDecoder()

async function create(mode: 'page' | 'worker' | 'pooled') {
  const common = {
    appearance: {
      colorScheme: 'light',
      font: { family, size: 14 },
      grid: { columns: 20, rows: 4, cellWidth: 8, cellHeight: 16, pixelRatio: 1 },
    },
    autoFit: false,
  } as const
  if (mode === 'page') return Terminal.create({ ...common, rendererMode: 'canvas2d-fill-text' })
  await requireWorkerWebGl()
  const pool = mode === 'pooled' ? new TerminalWorkerPool({ workers: 1 }) : undefined
  const fonts = [{ family, source: { url: testFontUrl } }]
  return WorkerTerminal.create({ ...common, backend: 'webgl', fonts, pool })
}

it.each(['page', 'worker', 'pooled'] as const)(
  '%s answers older queries before reports caused by a title listener',
  async (mode) => {
    const host = document.createElement('div')
    host.style.cssText = 'width:200px;height:100px'
    document.body.append(host)
    onTestFinished(() => host.remove())
    const terminal = await create(mode)
    onTestFinished(() => terminal.dispose())
    await terminal.open(host)
    await terminal.write('\x1b[?2031h\x1b[?2048h')

    const replies: string[] = []
    const changes: unknown[] = []
    terminal.onData(({ bytes }) => replies.push(decoder.decode(bytes)))
    terminal.on('title', () => {
      changes.push(terminal.setAppearance({ colorScheme: 'dark', grid: { columns: 30 } }))
    })
    await terminal.write('\x1b]0;go\x07\x1b[?996n\x1b[18t')
    await expect.poll(() => replies).toHaveLength(4)
    // Replies can arrive before the worker confirms the change, and disposing rejects an open call.
    await Promise.all(changes)
    expect(changes).toHaveLength(1)
    expect(replies).toEqual([
      '\x1b[?997;2n',
      '\x1b[8;4;20t',
      '\x1b[48;4;30;64;240t',
      '\x1b[?997;1n',
    ])
  },
)

it.each(['page', 'worker', 'pooled'] as const)(
  '%s lets every listener hear a reply before the bytes another one sends in answer',
  async (mode) => {
    const host = document.createElement('div')
    host.style.cssText = 'width:200px;height:100px'
    document.body.append(host)
    onTestFinished(() => host.remove())
    const terminal = await create(mode)
    onTestFinished(() => terminal.dispose())
    await terminal.open(host)

    const heard = {
      first: [] as string[],
      later: [] as string[],
      extensions: [[], []] as string[][],
    }
    terminal.onData(({ bytes }) => {
      const data = decoder.decode(bytes)
      heard.first.push(data)
      if (data === '\x1b[0n') void terminal.write('\x1b[6n')
    })
    terminal.onData(({ bytes }) => heard.later.push(decoder.decode(bytes)))
    for (const [index, seen] of heard.extensions.entries())
      await terminal.use({
        name: `answer-${index}`,
        setup: () => ({
          events: {
            data: ({ bytes }) => {
              const data = decoder.decode(bytes)
              seen.push(data)
              if (index === 0 && data === '\x1b[0n') void terminal.sendInput('typed')
            },
          },
        }),
      })
    await terminal.write('\x1b[5n')
    await expect.poll(() => heard.extensions[1]).toHaveLength(3)
    const order = heard.first
    expect(order[0]).toBe('\x1b[0n')
    expect(order.toSorted()).toEqual(['\x1b[0n', '\x1b[1;1R', 'typed'])
    expect(heard).toEqual({ first: order, later: order, extensions: [order, order] })
  },
)
