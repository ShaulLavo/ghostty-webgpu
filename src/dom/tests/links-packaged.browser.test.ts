import { requireWorkerWebGl } from '../../render/tests/worker-webgl-capability.js'
import { testFontUrl } from '../../tests/fonts.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LinkLineSnapshot, ProvidedLink } from '../../term/links.js'
import type {
  WorkerInitialize,
  WorkerMessage,
  WorkerRequest,
  TerminalOutputReady,
} from '../../worker/protocol.js'
import type { NativeLinkSnapshot } from '../../term/link-snapshot.js'
import { page, userEvent } from 'vitest/browser'
import { GhosttyTerminal, Terminal as MainTerminal } from '../../../dist/index.js'
import { Terminal as WorkerTerminal } from '../../../dist/worker/index.js'
import type { TerminalApi } from '../../../dist/dom/terminal-api.js'
import { WebGlTerminalRenderer } from '../../../dist/render/webgl/renderer.js'

const family = 'PackagedLinksTest'
const fontUrl = testFontUrl
const assets = {
  wasm: new URL('../../../ghostty-vt.wasm', import.meta.url).href,
  bridge: new URL('../../../bridge.wasm', import.meta.url).href,
}
const terminals: TerminalApi[] = []
const roots: HTMLElement[] = []
const faces: FontFace[] = []

afterEach(async () => {
  for (const terminal of terminals.splice(0)) await terminal.dispose()
  for (const root of roots.splice(0)) root.remove()
  for (const face of faces.splice(0)) document.fonts.delete(face)
  vi.restoreAllMocks()
})

async function create(mode: 'main' | 'worker', activateUri: (uri: string, event: Event) => void) {
  if (mode === 'worker') await requireWorkerWebGl()
  const options = {
    appearance: { font: { family, size: 16 }, cursor: { blink: false } },
    links: { activateUri },
  }
  if (mode === 'worker') {
    const terminal = await WorkerTerminal.create({
      ...options,
      assets,
      backend: 'webgl',
      fonts: [{ family, source: { url: fontUrl } }],
    })
    terminals.push(terminal)
    return terminal
  }
  const face = await new FontFace(family, `url(${JSON.stringify(fontUrl)})`).load()
  document.fonts.add(face)
  faces.push(face)
  const terminal = await MainTerminal.create({
    ...options,
    runtime: { kind: 'owned', options: assets },
    rendererFactory: (input) => WebGlTerminalRenderer.create(input),
  })
  terminals.push(terminal)
  return terminal
}

async function open(
  mode: 'main' | 'worker',
  activateUri: (uri: string, event: Event) => void,
  width = 480,
) {
  const terminal = await create(mode, activateUri)
  const root = document.createElement('div')
  root.style.cssText = `width:${width}px;height:120px;position:relative;background:#151515`
  document.body.append(root)
  roots.push(root)
  await terminal.open(root)
  return { root, terminal }
}

describe.each(['main', 'worker'] as const)('packaged links %s', (mode) => {
  it('delivers a native OSC8 URI absent from rendered text to the host', async () => {
    const activations: string[] = []
    const { root, terminal } = await open(mode, (uri) => activations.push(uri))
    const provideLinks = vi.fn(() => [])
    terminal.registerLinkProvider({ provideLinks })
    await terminal.write('\x1b]8;;https://native-only.test/owned\x07Native label\x1b]8;;\x07')
    await expect.poll(() => terminal.visibleLines()[0]?.trimEnd()).toBe('Native label')
    const readLogicalLine = vi.spyOn(GhosttyTerminal.prototype, 'readLogicalLine')
    const freeze = vi.spyOn(Object, 'freeze')
    await expect(terminal.focusNextLink()).resolves.toBe(true)
    const logicalFreezes = freeze.mock.calls.filter(
      ([value]) =>
        value && typeof value === 'object' && 'firstRow' in value && 'workingDirectories' in value,
    )
    freeze.mockRestore()
    expect(provideLinks).not.toHaveBeenCalled()
    expect(logicalFreezes).toHaveLength(0)
    if (mode === 'main') expect(readLogicalLine).not.toHaveBeenCalled()
    const overlay = root.querySelector<HTMLElement>('[role="link"]')!
    expect(overlay.getAttribute('aria-label')).toBe('Native label')
    overlay.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await expect.poll(() => activations).toEqual(['https://native-only.test/owned'])
    await page.screenshot({ element: root, path: `.artifacts/packaged-links-${mode}.png` })
  }, 20_000)

  it.each(['blank', 'populated'] as const)(
    'calls a provider once per visited row on a wide %s viewport and refreshes on rediscovery',
    async (content) => {
      const { root, terminal } = await open(mode, () => {}, 1600)
      const { columns, rows } = await terminal.geometry()
      expect(columns).toBeGreaterThan(120)
      expect(rows).toBeGreaterThan(2)
      if (content === 'populated') {
        const lines = Array.from({ length: rows }, (_, row) => `${row}`.padEnd(columns - 1, 'x'))
        await terminal.write(lines.join('\r\n'))
        await expect.poll(() => terminal.visibleLines().at(-1)?.trimEnd()).toBe(lines.at(-1))
      } else {
        await writeLabel(terminal, 'frame seed')
        await terminal.write('\x1b[2J\x1b[H')
        await expect
          .poll(() => terminal.visibleLines().map((line) => line.trimEnd()))
          .toEqual(Array.from({ length: rows }, () => ''))
      }
      const seen: LinkLineSnapshot[] = []
      let winningRow: number | undefined
      const provideLinks = vi.fn((line: LinkLineSnapshot, row: number) => {
        seen.push(line)
        if (row !== winningRow) return []
        return [
          { range: { start: columns - 2, end: columns - 2 }, text: 'fresh', activate: () => {} },
        ]
      })
      terminal.registerLinkProvider({ provideLinks })
      await expect(terminal.focusNextLink()).resolves.toBe(false)
      expect(provideLinks.mock.calls.map(([, row]) => row)).toEqual(
        Array.from({ length: rows }, (_, row) => row),
      )

      winningRow = 1
      provideLinks.mockClear()
      await expect(terminal.focusNextLink()).resolves.toBe(true)
      expect(root.querySelector('[role="link"]')?.getAttribute('aria-label')).toBe('fresh')
      expect(provideLinks.mock.calls.map(([, row]) => row)).toEqual([0, 1])
      expect(seen[0]).not.toBe(seen[rows])
      expect(seen[1]).not.toBe(seen[rows + 1])
    },
    20_000,
  )

  it('registers, discovers and activates a provider closure held on the host', async () => {
    const { root, terminal } = await open(mode, () => {})
    let activated = 0
    const registration = terminal.registerLinkProvider({
      provideLinks: (line, row) =>
        row === 0 && line.cells[0]?.text === 'H'
          ? [
              {
                range: { start: 0, end: 9 },
                activate: () => {
                  activated += 1
                },
              },
            ]
          : [],
    })
    expect(typeof registration.token).toBe('symbol')
    await terminal.write('Host label')
    await expect.poll(() => terminal.visibleLines()[0]?.trimEnd()).toBe('Host label')
    await expect(terminal.focusNextLink()).resolves.toBe(true)
    const overlay = root.querySelector<HTMLElement>('[role="link"]')!
    overlay.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await expect.poll(() => activated).toBe(1)
    registration.dispose()
    await expect(terminal.focusNextLink()).resolves.toBe(false)
  }, 20_000)

  it('resolves a wrapped provider link using the directory of historical output', async () => {
    const { root, terminal } = await open(mode, () => {})
    const { columns, rows } = await terminal.geometry()
    const prefix = 'x'.repeat(columns - 4)
    const path = './界/relative.ts'
    const oldUri = 'file://terminal-host/old%20directory'
    const currentUri = 'file://terminal-host/current'
    const activated: string[] = []
    let frozenLogical = false
    terminal.registerLinkProvider({
      provideLinks: (_line, _row, context) => {
        const logical = context?.logicalLine
        if (!logical?.text.endsWith(path)) return []
        const textStart = logical.text.indexOf(path)
        const textEnd = textStart + path.length
        const directory = logical.workingDirectories.find(
          (span) => span.textStart <= textStart && span.textEnd >= textEnd,
        )?.directory
        if (!directory) return []
        frozenLogical = [
          logical,
          logical.cells,
          logical.cells[0],
          logical.workingDirectories,
          logical.workingDirectories[0],
          directory,
        ].every(Object.isFrozen)
        return [
          {
            range: { textStart, textEnd },
            activate: () => {
              activated.push(directory.uri)
            },
          },
        ]
      },
    })
    await terminal.write(`\x1b]7;${oldUri}\x07${prefix}${path}\r\n`)
    await terminal.write('https://next.test\r\n')
    await terminal.write(`\x1b]7;${currentUri}\x07${'later\r\n'.repeat(rows + 2)}`)
    expect(await terminal.getWorkingDirectory()).toEqual({ source: 'osc', uri: currentUri })
    expect(await terminal.readLogicalLine(1)).toMatchObject({
      text: prefix + path,
      firstRow: 0,
      lastRow: 1,
      workingDirectories: [
        {
          textStart: 0,
          textEnd: prefix.length + path.length,
          directory: { source: 'osc', uri: oldUri },
        },
      ],
    })

    await terminal.scrollToTop()
    await expect.poll(() => terminal.visibleLines()[1]?.trimEnd()).toBe('/relative.ts')
    move(terminal, columns - 1)
    const link = () => root.querySelector<HTMLElement>('[role="link"]')
    await expect.poll(() => link()?.getAttribute('aria-label')).toBe(path)
    expect(link()?.children).toHaveLength(2)
    await expect(terminal.focusNextLink()).resolves.toBe(true)
    expect(link()?.getAttribute('aria-label')).toBe('https://next.test')
    await expect(terminal.focusNextLink()).resolves.toBe(true)
    expect(link()?.getAttribute('aria-label')).toBe(path)
    expect(link()?.children).toHaveLength(2)
    expect(frozenLogical).toBe(true)

    await terminal.scrollToRow(1)
    await expect.poll(() => terminal.visibleLines()[0]?.trimEnd()).toBe('/relative.ts')
    await expect(terminal.focusNextLink()).resolves.toBe(true)
    expect(link()?.getAttribute('aria-label')).toBe(path)
    await userEvent.keyboard('{Enter}')
    await expect.poll(() => activated).toEqual([oldUri])
  }, 20_000)

  it('passes no logical context when the wrapped line exceeds the native read budget', async () => {
    const { terminal } = await open(mode, () => {})
    const { columns } = await terminal.geometry()
    await terminal.write('x'.repeat(65_536 + columns))
    await expect.poll(() => terminal.visibleLines()[0]?.trimEnd()).toBe('x'.repeat(columns))
    const provideLinks = vi.fn(() => [{ range: { start: 0, end: 0 }, activate: () => {} }])
    terminal.registerLinkProvider({ provideLinks })
    await expect(terminal.focusNextLink()).resolves.toBe(true)
    expect(provideLinks).toHaveBeenCalledExactlyOnceWith(expect.any(Object), 0, undefined)
  }, 20_000)
})

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((complete) => {
    resolve = complete
  })
  return { promise, resolve }
}

function move(terminal: TerminalApi, column = 0) {
  const canvas = terminal.canvas!
  const summary = terminal.submittedFrame!
  const bounds = canvas.getBoundingClientRect()
  canvas.dispatchEvent(
    new PointerEvent('pointermove', {
      bubbles: true,
      clientX: bounds.left + summary.padding.left + (column + 0.5) * summary.grid.cellWidth,
      clientY: bounds.top + summary.padding.top + 0.5 * summary.grid.cellHeight,
    }),
  )
}

async function writeLabel(terminal: TerminalApi, text = 'Host label') {
  await terminal.write(`\r${text}`)
  await expect.poll(() => terminal.visibleLines()[0]?.trimEnd()).toBe(text)
}

function linkRequests(calls: readonly (readonly unknown[])[]) {
  return calls
    .map(([message]) => message as WorkerRequest)
    .filter(
      (message) =>
        message.type === 'request' &&
        (message.command === 'resolveLinkDiscovery' || message.command === 'resolveLinkSnapshot'),
    )
}

describe.each(['main', 'worker'] as const)('packaged links lifecycle %s', (mode) => {
  it('hovers and activates a built-in URL through the shared DOM host', async () => {
    const uris: string[] = []
    const { root, terminal } = await open(mode, (uri) => uris.push(uri))
    await writeLabel(terminal, 'https://built-in.test/path')
    move(terminal, 2)
    await expect
      .poll(() => root.querySelector('[role="link"]')?.getAttribute('aria-label'))
      .toBe('https://built-in.test/path')
    const overlay = root.querySelector<HTMLElement>('[role="link"]')!
    overlay.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await expect.poll(() => uris).toEqual(['https://built-in.test/path'])
  }, 20_000)

  it('keeps extension contribution callbacks on the host through disposal', async () => {
    const { root, terminal } = await open(mode, () => {})
    let activations = 0
    const extension = await terminal.use({
      name: 'packaged-host-link',
      setup: () => ({
        links: {
          provideLinks: (_line, row) =>
            row === 0
              ? [
                  {
                    range: { start: 0, end: 9 },
                    activate: () => {
                      activations += 1
                    },
                  },
                ]
              : [],
        },
      }),
    })
    await writeLabel(terminal)
    await expect(terminal.focusNextLink()).resolves.toBe(true)
    root
      .querySelector<HTMLElement>('[role="link"]')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await expect.poll(() => activations).toBe(1)
    extension.dispose()
    await expect(terminal.focusNextLink()).resolves.toBe(false)
  }, 20_000)

  it.each(['revision', 'layout'] as const)(
    'stops before provider B after provider A awaits across a submitted %s change',
    async (field) => {
      const { root, terminal } = await open(mode, () => {})
      const pending = deferred<readonly ProvidedLink<Event>[]>()
      let callsA = 0
      let callsB = 0
      terminal.registerLinkProvider({
        provideLinks: () => {
          callsA += 1
          return pending.promise
        },
      })
      terminal.registerLinkProvider({
        provideLinks: () => {
          callsB += 1
          return []
        },
      })
      await writeLabel(terminal)
      const discovery = terminal.focusNextLink()
      await expect.poll(() => callsA).toBe(1)
      const old = terminal.submittedFrame!
      if (field === 'revision') await writeLabel(terminal, 'Next label')
      if (field === 'layout') {
        root.style.width = '560px'
        await expect.poll(() => terminal.submittedFrame?.layout).not.toBe(old.layout)
      }
      pending.resolve([])
      await expect(discovery).resolves.toBe(false)
      expect(callsB).toBe(0)
      expect(root.querySelector('[role="link"]')).toBeNull()
      expect(terminal.hasPendingLinkResolution).toBe(false)
    },
    20_000,
  )

  it('cancels pending hover before later providers or activation', async () => {
    const { root, terminal } = await open(mode, () => {})
    const pending = deferred<readonly ProvidedLink<Event>[]>()
    let callsA = 0
    let callsB = 0
    let activations = 0
    terminal.registerLinkProvider({
      provideLinks: () => {
        callsA += 1
        return pending.promise
      },
    })
    terminal.registerLinkProvider({
      provideLinks: () => {
        callsB += 1
        return []
      },
    })
    await writeLabel(terminal)
    move(terminal)
    await expect.poll(() => callsA).toBe(1)
    terminal.canvas!.dispatchEvent(new PointerEvent('pointerleave'))
    pending.resolve([
      {
        range: { start: 0, end: 9 },
        activate: () => {
          activations += 1
        },
      },
    ])
    await expect.poll(() => terminal.hasPendingLinkResolution).toBe(false)
    await Promise.resolve()
    expect(callsB).toBe(0)
    expect(activations).toBe(0)
    expect(root.querySelector('[role="link"]')).toBeNull()
  }, 20_000)

  it.each(['dispose', 'unregister'] as const)(
    'drops pending discovery after %s before later providers',
    async (change) => {
      const { root, terminal } = await open(mode, () => {})
      const pending = deferred<readonly ProvidedLink<Event>[]>()
      let callsA = 0
      let callsB = 0
      const registration = terminal.registerLinkProvider({
        provideLinks: () => {
          callsA += 1
          return pending.promise
        },
      })
      terminal.registerLinkProvider({
        provideLinks: () => {
          callsB += 1
          return []
        },
      })
      await writeLabel(terminal)
      const discovery = terminal.focusNextLink()
      await expect.poll(() => callsA).toBe(1)
      if (change === 'dispose') await terminal.dispose()
      else registration.dispose()
      pending.resolve([])
      await expect(discovery).resolves.toBe(false)
      expect(callsB).toBe(0)
      expect(root.querySelector('[role="link"]')).toBeNull()
    },
    20_000,
  )

  it('keeps a newer discovery current when an obsolete provider finishes', async () => {
    const { root, terminal } = await open(mode, () => {})
    const pending = deferred<readonly ProvidedLink<Event>[]>()
    let callsA = 0
    let callsB = 0
    terminal.registerLinkProvider({
      provideLinks: () => {
        callsA += 1
        return callsA === 1 ? pending.promise : []
      },
    })
    terminal.registerLinkProvider({
      provideLinks: (_line, row) => {
        callsB += 1
        return row === 0 ? [{ range: { start: 0, end: 9 }, activate: () => {} }] : []
      },
    })
    await writeLabel(terminal)
    const layout = terminal.submittedFrame!.layout
    if (mode === 'worker') window.dispatchEvent(new Event('resize'))
    const obsolete = terminal.focusNextLink()
    await expect.poll(() => callsA).toBe(1)
    expect(terminal.submittedFrame!.layout).toBe(layout)
    await writeLabel(terminal, 'Next label')
    await expect(terminal.focusNextLink()).resolves.toBe(true)
    expect(callsB).toBe(1)
    pending.resolve([])
    await expect(obsolete).resolves.toBe(false)
    expect(callsB).toBe(1)
    expect(root.querySelector('[role="link"]')?.getAttribute('aria-label')).toBe('Next label')
  }, 20_000)
})

describe('packaged worker link authority transport', () => {
  it('rejects discovery from the old viewport when host dimensions change', async () => {
    const { root, terminal } = await open('worker', () => {})
    let calls = 0
    const errors: string[] = []
    terminal.on('error', ({ operation }) => errors.push(operation))
    terminal.registerLinkProvider({
      provideLinks: (_line, row) => {
        calls += 1
        return row === 0 ? [{ range: { start: 0, end: 9 }, activate: () => {} }] : []
      },
    })
    await writeLabel(terminal)
    const before = terminal.submittedFrame!
    root.style.width = '560px'
    const reply = deferred<Extract<WorkerMessage, { type: 'reply' }>>()
    const original = MessagePort.prototype.postMessage
    const transport = vi.spyOn(MessagePort.prototype, 'postMessage').mockImplementation(function (
      this: MessagePort,
      message: unknown,
      options?: StructuredSerializeOptions,
    ) {
      const request = message as WorkerRequest
      if (request.type === 'request' && request.command === 'resolveLinkDiscovery') {
        const observe = ({ data }: MessageEvent<WorkerMessage>) => {
          if (data.type !== 'reply' || data.id !== request.id) return
          this.removeEventListener('message', observe)
          reply.resolve(data)
        }
        this.addEventListener('message', observe)
      }
      original.call(this, message, options)
    })
    window.dispatchEvent(new Event('resize'))
    await expect(terminal.focusNextLink()).resolves.toBe(false)
    expect(calls).toBe(0)
    expect(errors).toEqual([])
    const native = await reply.promise
    expect(native.failure).toBeUndefined()
    expect(native.result).toBeUndefined()
    expect(native.state.revision).toBeGreaterThan(before.nativeRevision)
    const requests = linkRequests(transport.mock.calls)
    expect(requests).toHaveLength(1)
    const request = requests.find((request) => request.command === 'resolveLinkDiscovery')
    expect(request?.args[0].projection.layout).toBe(before.layout)
    await expect.poll(() => terminal.submittedFrame?.layout).not.toBe(before.layout)
    expect(terminal.submittedFrame!.grid.columns).toBeGreaterThan(before.grid.columns)
    expect(terminal.submittedFrame!.nativeRevision).toBeGreaterThan(before.nativeRevision)
    expect(root.querySelector('[role="link"]')).toBeNull()
    transport.mockRestore()
    await expect(terminal.focusNextLink()).resolves.toBe(true)
    expect(calls).toBe(1)
    expect(root.querySelector('[role="link"]')?.getAttribute('aria-label')).toBe('Host label')
  }, 20_000)

  it('sends one discovery batch and excludes host callbacks from initialization', async () => {
    const initialize = vi.spyOn(Worker.prototype, 'postMessage')
    const transport = vi.spyOn(MessagePort.prototype, 'postMessage')
    const { terminal } = await open('worker', () => {})
    terminal.registerLinkProvider({ provideLinks: () => [] })
    await writeLabel(terminal, 'No matching links in this entire visible grid')
    transport.mockClear()
    await expect(terminal.focusNextLink()).resolves.toBe(false)
    const requests = linkRequests(transport.mock.calls)
    expect(requests).toHaveLength(1)
    expect(requests[0]?.command).toBe('resolveLinkDiscovery')
    const payload = initialize.mock.calls
      .map(([message]) => message as WorkerInitialize)
      .find((message) => message.type === 'initialize')!
    expect(Object.keys(payload).sort()).toEqual([
      'appearance',
      'assets',
      'backend',
      'faces',
      'generation',
      'ligatures',
      'modules',
      'port',
      'terminal',
      'textBlink',
      'type',
    ])
    expect(payload.textBlink).toBeUndefined()
    expect(payload.ligatures).toBeUndefined()
  }, 20_000)

  it.each(['generation', 'layout', 'revision'] as const)(
    'rejects a stale %s in the actual native actor',
    async (field) => {
      const { root, terminal } = await open('worker', () => {})
      let calls = 0
      terminal.registerLinkProvider({
        provideLinks: () => {
          calls += 1
          return []
        },
      })
      await writeLabel(terminal)
      const original = MessagePort.prototype.postMessage
      let altered = false
      const transport = vi.spyOn(MessagePort.prototype, 'postMessage').mockImplementation(function (
        this: MessagePort,
        message: unknown,
        options?: StructuredSerializeOptions,
      ) {
        const request = message as WorkerRequest
        if (request.type === 'request' && request.command === 'resolveLinkDiscovery') {
          altered = true
          const input = request.args[0]
          message = {
            ...request,
            args: [
              {
                ...input,
                projection: {
                  ...input.projection,
                  [field]: input.projection[field] + 1,
                },
              },
            ],
          }
        }
        original.call(this, message, options)
      })
      await expect(terminal.focusNextLink()).resolves.toBe(false)
      expect(altered).toBe(true)
      expect(calls).toBe(0)
      expect(root.querySelector('[role="link"]')).toBeNull()
      transport.mockRestore()
      await expect(terminal.focusNextLink()).resolves.toBe(false)
      expect(calls).toBeGreaterThan(0)
    },
    20_000,
  )

  it('discovers native OSC8 metadata in direct producer output', async () => {
    const uris: string[] = []
    const { root, terminal } = await open('worker', (uri) => uris.push(uri))
    const channel = new MessageChannel()
    const ready = deferred<TerminalOutputReady>()
    channel.port1.onmessage = ({ data }: MessageEvent<TerminalOutputReady>) => {
      if (data.type === 'ready') ready.resolve(data)
    }
    try {
      await terminal.attachOutputPort(channel.port2)
      const identity = await ready.promise
      const data = new TextEncoder().encode(
        '\x1b]8;;https://producer-native.test/owned\x07Producer label\x1b]8;;\x07',
      )
      channel.port1.postMessage({ ...identity, type: 'output', sequence: 1, data }, [data.buffer])
      await expect.poll(() => terminal.visibleLines()[0]?.trimEnd()).toBe('Producer label')
      await expect(terminal.focusNextLink()).resolves.toBe(true)
      root
        .querySelector<HTMLElement>('[role="link"]')!
        .dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      await expect.poll(() => uris).toEqual(['https://producer-native.test/owned'])
    } finally {
      channel.port1.close()
    }
  }, 20_000)
})

describe.each(['main', 'worker'] as const)('packaged provider failures %s', (mode) => {
  it('delivers current provider errors through terminal diagnostics while continuing discovery', async () => {
    const { terminal } = await open(mode, () => {})
    const operations: string[] = []
    terminal.on('error', ({ operation }) => operations.push(operation))
    terminal.registerLinkProvider({
      provideLinks: () => Promise.reject(new DOMException('Fixture rejection', 'AbortError')),
    })
    terminal.registerLinkProvider({
      provideLinks: () => [{ range: { start: 0, end: 9 }, activate: () => {} }],
    })
    await writeLabel(terminal)
    await expect(terminal.focusNextLink()).resolves.toBe(true)
    expect(operations).toEqual(['link.provide'])
  }, 20_000)
})

it('captures owned native OSC8 cell metadata for one packaged worker hover', async () => {
  const { root, terminal } = await open('worker', () => {})
  await terminal.write('\x1b]8;;https://snapshot-native.test/owned\x07Host label\x1b]8;;\x07')
  await expect.poll(() => terminal.visibleLines()[0]?.trimEnd()).toBe('Host label')
  const original = MessagePort.prototype.postMessage
  const captured = deferred<NativeLinkSnapshot>()
  const transport = vi.spyOn(MessagePort.prototype, 'postMessage').mockImplementation(function (
    this: MessagePort,
    message: unknown,
    options?: StructuredSerializeOptions,
  ) {
    const request = message as WorkerRequest
    if (request.type === 'request' && request.command === 'resolveLinkSnapshot') {
      const observe = ({ data }: MessageEvent<WorkerMessage>) => {
        if (data.type !== 'reply' || data.id !== request.id) return
        this.removeEventListener('message', observe)
        captured.resolve(data.result as NativeLinkSnapshot)
      }
      this.addEventListener('message', observe)
    }
    original.call(this, message, options)
  })
  move(terminal, 3)
  await expect
    .poll(() => root.querySelector('[role="link"]')?.getAttribute('aria-label'))
    .toBe('Host label')
  const snapshot = await captured.promise
  expect(snapshot.osc8Uri).toBe('https://snapshot-native.test/owned')
  expect(snapshot.osc8Range).toEqual({ start: 0, end: 9 })
  expect(
    snapshot.line
      .slice(0, 10)
      .map((cell) => cell.text)
      .join(''),
  ).toBe('Host label')
  const requests = linkRequests(transport.mock.calls)
  expect(requests).toHaveLength(1)
  expect(requests[0]?.command).toBe('resolveLinkSnapshot')
  expect(snapshot.projection.revision).toBe(terminal.submittedFrame!.nativeRevision)
  transport.mockRestore()
  terminal.canvas!.dispatchEvent(new PointerEvent('pointerleave'))
  await writeLabel(terminal, 'Next label')
  expect(
    snapshot.line
      .slice(0, 10)
      .map((cell) => cell.text)
      .join(''),
  ).toBe('Host label')
  expect(snapshot.osc8Uri).toBe('https://snapshot-native.test/owned')
}, 20_000)

it('disposes while native keyboard authority is pending without running providers', async () => {
  const { root, terminal } = await open('worker', () => {})
  let providers = 0
  terminal.registerLinkProvider({
    provideLinks: () => {
      providers += 1
      return []
    },
  })
  await writeLabel(terminal)
  const transport = vi.spyOn(MessagePort.prototype, 'postMessage')
  const discovery = terminal.focusNextLink()
  expect(linkRequests(transport.mock.calls).map((request) => request.command)).toEqual([
    'resolveLinkDiscovery',
  ])
  await terminal.dispose()
  await expect(discovery).resolves.toBe(false)
  expect(providers).toBe(0)
  expect(root.querySelector('[role="link"]')).toBeNull()
}, 20_000)

describe.each(['main', 'worker'] as const)('packaged old activation %s', (mode) => {
  it('rejects activation of a saved overlay after native revision changes', async () => {
    const { root, terminal } = await open(mode, () => {})
    let activations = 0
    terminal.registerLinkProvider({
      provideLinks: () => [
        {
          range: { start: 0, end: 9 },
          activate: () => {
            activations += 1
          },
        },
      ],
    })
    await writeLabel(terminal)
    await expect(terminal.focusNextLink()).resolves.toBe(true)
    const old = root.querySelector<HTMLElement>('[role="link"]')!
    await writeLabel(terminal, 'Next label')
    old.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await Promise.resolve()
    expect(activations).toBe(0)
    await expect(terminal.focusNextLink()).resolves.toBe(true)
    root
      .querySelector<HTMLElement>('[role="link"]')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await expect.poll(() => activations).toBe(1)
  }, 20_000)
})

function linkPosition(terminal: TerminalApi) {
  const frame = terminal.submittedFrame!
  return {
    x: frame.padding.left + 2.5 * frame.grid.cellWidth,
    y: frame.padding.top + 0.5 * frame.grid.cellHeight,
  }
}

async function clickLink(terminal: TerminalApi, delay = 0) {
  const apple = /^(Mac|iPhone|iPad|iPod)/iu.test(navigator.platform)
  await page.elementLocator(terminal.canvas!).click({
    delay,
    modifiers: [apple ? 'Meta' : 'Control'],
    position: linkPosition(terminal),
  })
}

async function heldLinkClick(
  root: HTMLElement,
  terminal: TerminalApi,
  action: (event: PointerEvent) => void | Promise<void>,
) {
  const controller = new AbortController()
  const options = { capture: true, signal: controller.signal }
  let released = false
  let changedBeforeRelease = false
  let failure: unknown
  let change: Promise<void> | undefined
  window.addEventListener(
    'pointerup',
    () => {
      released = true
    },
    options,
  )
  root.addEventListener(
    'pointerdown',
    (event) => {
      change = new Promise<void>((resolve) => setTimeout(resolve, 0))
        .then(() => action(event))
        .then(
          () => {
            changedBeforeRelease = !released
          },
          (cause: unknown) => {
            failure = cause
          },
        )
    },
    { ...options, once: true },
  )
  try {
    await clickLink(terminal, 300)
    await change
    if (failure) throw failure
    return changedBeforeRelease
  } finally {
    controller.abort()
  }
}

function osc8Label(uri = 'https://native-click.test/one') {
  return `\x1b]8;;${uri}\x07Native label\x1b]8;;\x07`
}

async function preparePointerLink(root: HTMLElement, terminal: TerminalApi, text: string) {
  await terminal.write(`\x1b[H${text}\x1b[2;1Hidle`)
  await expect.poll(() => terminal.visibleLines()[1]?.trimEnd()).toBe('idle')
  root.tabIndex = 0
  root.focus()
}

function repeatedOutput(terminal: TerminalApi, text: (tick: number) => string) {
  const ready = deferred<void>()
  const pending: Promise<unknown>[] = []
  let animation = 0
  let ticks = 0
  const write = () => {
    ticks += 1
    pending.push(Promise.resolve(terminal.write(text(ticks))))
    if (ticks === 3) ready.resolve()
    animation = requestAnimationFrame(write)
  }
  return {
    ready: ready.promise,
    start: write,
    stop: async () => {
      cancelAnimationFrame(animation)
      await Promise.all(pending)
    },
  }
}

describe.each(['main', 'worker'] as const)('packaged pointer links %s', (mode) => {
  it.each(['painted', 'clean'] as const)(
    'checks frame authority while %s output repeats every animation frame',
    async (kind) => {
      const uris: string[] = []
      const errors: string[] = []
      const { root, terminal } = await open(mode, (uri) => uris.push(uri))
      terminal.on('error', ({ operation }) => errors.push(operation))
      await preparePointerLink(root, terminal, osc8Label())
      await page.elementLocator(terminal.canvas!).hover({ position: linkPosition(terminal) })
      await expect.poll(() => root.querySelector('[role="link"]') !== null).toBe(true)
      const output = repeatedOutput(terminal, (tick) =>
        kind === 'painted' ? `\x1b[2;1Htick ${tick}` : '\x1b[0m',
      )
      try {
        const changed = await heldLinkClick(root, terminal, async () => {
          output.start()
          await output.ready
        })
        expect(changed).toBe(true)
        if (mode === 'main')
          await expect.poll(() => uris).toEqual(['https://native-click.test/one'])
        if (mode === 'worker') {
          await expect.poll(() => terminal.hasPendingLinkResolution).toBe(false)
          expect(uris.length).toBeLessThanOrEqual(1)
          expect(uris.every((uri) => uri === 'https://native-click.test/one')).toBe(true)
        }
        expect(errors).toEqual([])
      } finally {
        await output.stop()
      }
      if (mode !== 'worker') return
      await expect.poll(() => terminal.hasPendingFrame).toBe(false)
      uris.length = 0
      await clickLink(terminal)
      await expect.poll(() => uris).toEqual(['https://native-click.test/one'])
    },
    20_000,
  )

  it.each(['url', 'osc8'] as const)(
    'activates a %s without a primed hover and focuses the terminal',
    async (kind) => {
      const uris: string[] = []
      const trusted: boolean[] = []
      const input: unknown[] = []
      const { root, terminal } = await open(mode, (uri, event) => {
        uris.push(uri)
        trusted.push(event.isTrusted)
      })
      terminal.onData((event) => input.push(event))
      const uri = kind === 'url' ? 'https://plain-click.test/path' : 'https://native-click.test/one'
      await preparePointerLink(root, terminal, kind === 'url' ? uri : osc8Label(uri))
      await clickLink(terminal)
      await expect.poll(() => uris).toEqual([uri])
      expect(trusted).toEqual([true])
      expect(input).toEqual([])
      expect(document.activeElement).toBe(root.querySelector('textarea'))
    },
    20_000,
  )

  it.each(['url', 'osc8'] as const)(
    'keeps a held %s click across unrelated output',
    async (kind) => {
      const uris: string[] = []
      const errors: string[] = []
      const input: unknown[] = []
      const { root, terminal } = await open(mode, (uri) => uris.push(uri))
      terminal.on('error', ({ operation }) => errors.push(operation))
      terminal.onData((event) => input.push(event))
      const uri = kind === 'url' ? 'https://plain-click.test/path' : 'https://native-click.test/one'
      await preparePointerLink(root, terminal, kind === 'url' ? uri : osc8Label(uri))
      await page.elementLocator(terminal.canvas!).hover({ position: linkPosition(terminal) })
      await expect.poll(() => root.querySelector('[role="link"]') !== null).toBe(true)
      const changed = await heldLinkClick(root, terminal, async () => {
        const before = terminal.submittedFrame!.nativeRevision
        await terminal.write('\x1b[2;1Hnext')
        await expect.poll(() => terminal.submittedFrame!.nativeRevision).toBeGreaterThan(before)
      })
      expect(changed).toBe(true)
      await expect.poll(() => uris).toEqual([uri])
      expect(input).toEqual([])
      expect(errors).toEqual([])
    },
    20_000,
  )

  it('activates a provider that creates a fresh callback on each lookup', async () => {
    const { root, terminal } = await open(mode, () => {})
    let activations = 0
    terminal.registerLinkProvider({
      provideLinks: (_line, row) =>
        row === 0
          ? [
              {
                range: { start: 0, end: 9 },
                activate: () => {
                  activations += 1
                },
              },
            ]
          : [],
    })
    await preparePointerLink(root, terminal, 'Host label')
    await page.elementLocator(terminal.canvas!).hover({ position: linkPosition(terminal) })
    await expect.poll(() => root.querySelector('[role="link"]') !== null).toBe(true)
    await clickLink(terminal)
    await expect.poll(() => activations).toBe(1)
  }, 20_000)

  it('keeps a pending provider click current while hover moves', async () => {
    const { root, terminal } = await open(mode, () => {})
    const gate = deferred<void>()
    let started = false
    let activations = 0
    terminal.registerLinkProvider({
      provideLinks: async (_line, row) => {
        if (row !== 0) return []
        started = true
        await gate.promise
        return [
          {
            range: { start: 0, end: 9 },
            activate: () => {
              activations += 1
            },
          },
        ]
      },
    })
    await preparePointerLink(root, terminal, 'Host label')
    const changed = await heldLinkClick(root, terminal, async () => {
      await expect.poll(() => started).toBe(true)
      move(terminal, 5)
      gate.resolve()
    })
    expect(changed).toBe(true)
    await expect.poll(() => activations).toBe(1)
  }, 20_000)

  it.each(['blur', 'dispose'] as const)(
    'cancels a delayed provider after release and %s',
    async (change) => {
      const { root, terminal } = await open(mode, () => {})
      const gate = deferred<readonly ProvidedLink<Event>[]>()
      let started = false
      let laterProviderCalls = 0
      let activations = 0
      terminal.registerLinkProvider({
        provideLinks: () => {
          started = true
          return gate.promise
        },
      })
      terminal.registerLinkProvider({
        provideLinks: () => {
          laterProviderCalls += 1
          return [
            {
              range: { start: 0, end: 9 },
              activate: () => {
                activations += 1
              },
            },
          ]
        },
      })
      await preparePointerLink(root, terminal, 'Host label')
      await clickLink(terminal)
      await expect.poll(() => started).toBe(true)
      expect(terminal.hasPendingLinkResolution).toBe(true)
      if (change === 'blur') window.dispatchEvent(new Event('blur'))
      if (change === 'dispose') await terminal.dispose()
      gate.resolve([])
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
      expect(terminal.hasPendingLinkResolution).toBe(false)
      expect(laterProviderCalls).toBe(0)
      expect(activations).toBe(0)
    },
    20_000,
  )

  it('keeps a released provider click when the pointer leaves', async () => {
    const { root, terminal } = await open(mode, () => {})
    const gate = deferred<void>()
    let started = false
    let activations = 0
    terminal.registerLinkProvider({
      provideLinks: async (_line, row) => {
        if (row !== 0) return []
        started = true
        await gate.promise
        return [
          {
            range: { start: 0, end: 9 },
            activate: () => {
              activations += 1
            },
          },
        ]
      },
    })
    await preparePointerLink(root, terminal, 'Host label')
    await clickLink(terminal)
    await expect.poll(() => started).toBe(true)
    terminal.canvas!.dispatchEvent(new PointerEvent('pointerleave'))
    gate.resolve()
    await expect.poll(() => activations).toBe(1)
    await expect.poll(() => terminal.hasPendingLinkResolution).toBe(false)
  }, 20_000)

  it('resumes hover while the host opener is still running', async () => {
    const opener = deferred<void>()
    const uris: string[] = []
    const { root, terminal } = await open(mode, (uri) => {
      uris.push(uri)
      return opener.promise
    })
    await preparePointerLink(root, terminal, osc8Label())
    await page.elementLocator(terminal.canvas!).hover({ position: linkPosition(terminal) })
    await expect.poll(() => root.querySelector('[role="link"]') !== null).toBe(true)
    await clickLink(terminal)
    await expect.poll(() => uris).toEqual(['https://native-click.test/one'])
    await expect.poll(() => terminal.hasPendingLinkResolution).toBe(false)
    move(terminal, 3)
    await expect.poll(() => root.querySelector('[role="link"]') !== null).toBe(true)
    opener.resolve()
  }, 20_000)

  it('releases a claimed press whose click never arrives', async () => {
    const uris: string[] = []
    const { root, terminal } = await open(mode, (uri) => uris.push(uri))
    await preparePointerLink(root, terminal, osc8Label())
    window.addEventListener('click', (event) => event.stopImmediatePropagation(), {
      capture: true,
      once: true,
    })
    await clickLink(terminal)
    await expect.poll(() => terminal.hasPendingLinkResolution).toBe(false)
    move(terminal, 3)
    await expect.poll(() => root.querySelector('[role="link"]') !== null).toBe(true)
    expect(uris).toEqual([])
  }, 20_000)

  it('passes a modified click on plain text to application mouse reporting', async () => {
    const uris: string[] = []
    const input: string[] = []
    const { root, terminal } = await open(mode, (uri) => uris.push(uri))
    terminal.onData(({ bytes }) => input.push(new TextDecoder().decode(bytes)))
    await preparePointerLink(root, terminal, osc8Label())
    await terminal.write('\x1b[?1000h\x1b[?1006h')
    const frame = terminal.submittedFrame!
    const position = {
      x: frame.padding.left + 1.5 * frame.grid.cellWidth,
      y: frame.padding.top + 1.5 * frame.grid.cellHeight,
    }
    const locator = page.elementLocator(terminal.canvas!)
    await locator.hover({ position })
    await expect.poll(() => terminal.hasPendingLinkResolution).toBe(false)
    const apple = /^(Mac|iPhone|iPad|iPod)/iu.test(navigator.platform)
    await locator.click({ modifiers: [apple ? 'Meta' : 'Control'], position })
    await expect.poll(() => input.join('')).toMatch(/^\x1b\[<\d+;2;2M\x1b\[<\d+;2;2m$/u)
    expect(uris).toEqual([])
    expect(document.activeElement).toBe(root.querySelector('textarea'))
  }, 20_000)

  it('preserves ordinary primary clicks in application mouse reporting', async () => {
    const uris: string[] = []
    const input: string[] = []
    const { root, terminal } = await open(mode, (uri) => uris.push(uri))
    terminal.onData(({ bytes }) => input.push(new TextDecoder().decode(bytes)))
    await preparePointerLink(root, terminal, osc8Label())
    await terminal.write('\x1b[?1000h\x1b[?1006h')
    await page.elementLocator(terminal.canvas!).click({ position: linkPosition(terminal) })
    await expect.poll(() => input.join('')).toBe('\x1b[<0;3;1M\x1b[<0;3;1m')
    expect(uris).toEqual([])
  }, 20_000)

  it.skipIf(!/^(Mac|iPhone|iPad|iPod)/iu.test(navigator.platform))(
    'preserves the native macOS Ctrl-click context menu',
    async () => {
      const uris: string[] = []
      const contextMenus: boolean[] = []
      const { root, terminal } = await open(mode, (uri) => uris.push(uri))
      root.addEventListener(
        'contextmenu',
        (event) => {
          event.preventDefault()
          contextMenus.push(event.isTrusted)
        },
        { once: true },
      )
      await preparePointerLink(root, terminal, osc8Label())
      await page.elementLocator(terminal.canvas!).click({
        modifiers: ['Control'],
        position: linkPosition(terminal),
      })
      expect(contextMenus).toEqual([true])
      expect(uris).toEqual([])
    },
    20_000,
  )

  it.each(['revision', 'unregister'] as const)(
    'cancels a provider click after %s changes',
    async (change) => {
      const { root, terminal } = await open(mode, () => {})
      let activations = 0
      const registration = terminal.registerLinkProvider({
        provideLinks: (_line, row) =>
          row === 0
            ? [
                {
                  range: { start: 0, end: 9 },
                  activate: () => {
                    activations += 1
                  },
                },
              ]
            : [],
      })
      await preparePointerLink(root, terminal, 'Host label')
      const changed = await heldLinkClick(root, terminal, async () => {
        if (change === 'unregister') {
          registration.dispose()
          return
        }
        const before = terminal.submittedFrame!.nativeRevision
        await terminal.write('\x1b[2;1Hnext')
        await expect.poll(() => terminal.submittedFrame!.nativeRevision).toBeGreaterThan(before)
      })
      expect(changed).toBe(true)
      await expect.poll(() => terminal.hasPendingLinkResolution).toBe(false)
      expect(activations).toBe(0)
    },
    20_000,
  )

  it.each(['uri', 'remove', 'layout', 'blur', 'cancel', 'capture', 'dispose'] as const)(
    'cancels a held native link after %s changes',
    async (change) => {
      const uris: string[] = []
      const { root, terminal } = await open(mode, (uri) => uris.push(uri))
      await preparePointerLink(root, terminal, osc8Label())
      const changed = await heldLinkClick(root, terminal, async (event) => {
        if (change === 'uri') {
          await terminal.write(`\x1b[H${osc8Label('https://native-click.test/two')}`)
          return
        }
        if (change === 'remove') {
          await terminal.write('\x1b[H\x1b[2KNative label')
          return
        }
        if (change === 'layout') {
          const before = terminal.submittedFrame!.layout
          root.style.width = '560px'
          await expect.poll(() => terminal.submittedFrame!.layout).not.toBe(before)
          return
        }
        if (change === 'blur') {
          window.dispatchEvent(new Event('blur'))
          return
        }
        if (change === 'dispose') {
          await terminal.dispose()
          return
        }
        const type = change === 'cancel' ? 'pointercancel' : 'lostpointercapture'
        terminal.canvas!.dispatchEvent(new PointerEvent(type, { pointerId: event.pointerId }))
      })
      expect(changed).toBe(true)
      await expect.poll(() => terminal.hasPendingLinkResolution).toBe(false)
      expect(uris).toEqual([])
    },
    20_000,
  )
})
