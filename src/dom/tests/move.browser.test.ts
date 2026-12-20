import { afterAll, beforeAll, expect, it, onTestFinished, vi } from 'vitest'
import { GhosttyRuntime } from '../../core/runtime.js'
import { InputDecision, TerminalInputType } from '../../extensions/types.js'
import { ComposeKernel } from '../../render/pixels/kernel.js'
import { RendererMode } from '../../render/shared/types.js'
import { TerminalSession } from '../../term/session.js'
import type { GhosttyWebGpuTerminalFromSessionOptions } from '../types.js'
import { createGhosttyWebGpuTerminalFromSession, Terminal } from '../terminal.js'

let runtime: GhosttyRuntime
beforeAll(async () => {
  runtime = await GhosttyRuntime.create()
})
afterAll(() => runtime.dispose())

function container(doc: Document) {
  const host = doc.createElement('div')
  host.style.cssText = 'width:410px;height:200px'
  doc.body.append(host)
  return host
}

async function setup(
  options: GhosttyWebGpuTerminalFromSessionOptions = {},
  decision: InputDecision = InputDecision.pass,
) {
  const iframe = document.createElement('iframe')
  iframe.style.cssText = 'width:510px;height:300px'
  document.body.append(iframe)
  const other = iframe.contentDocument!
  const first = container(document)
  const second = container(other)
  const settings: GhosttyWebGpuTerminalFromSessionOptions = {
    rendererMode: RendererMode.canvas2dFillText,
    scrollbar: false,
    ...options,
  }
  const source = { kind: 'borrowed', runtime } as const
  const terminal = options.inputHooks
    ? createGhosttyWebGpuTerminalFromSession(
        await TerminalSession.create<Event>({ runtime: source }),
        settings,
      )
    : await Terminal.create({ runtime: source, ...settings })
  onTestFinished(() => {
    terminal.dispose()
    iframe.remove()
    first.remove()
  })
  let opens = 0
  const input: string[] = []
  const offers: string[] = []
  terminal.on('open', () => opens++)
  terminal.onData(({ bytes }) => input.push(new TextDecoder().decode(bytes)))
  terminal.connectInput((event) => {
    if (event.type === TerminalInputType.composition) offers.push(event.text)
    return decision
  })
  await terminal.open(first)
  terminal.write('\x1b[?25l\x1b[48;2;17;77;227m\x1b[2J\x1b[Hbefore')
  await terminal.prepareSurface()
  return { first, second, other, iframe, terminal, input, offers, opens: () => opens }
}

function edit(field: HTMLTextAreaElement, data: string) {
  field.value = data
  field.dispatchEvent(new InputEvent('input', { data, inputType: 'insertText' }))
}

async function checkFrame(terminal: Terminal, host: HTMLElement) {
  expect(terminal.element?.parentElement).toBe(host)
  expect(await terminal.prepareSurface()).toBe('ready')
  expect(terminal.textarea?.ownerDocument).toBe(host.ownerDocument)
  expect(terminal.visibleLines()[0]?.trimEnd()).toBe('before')
  const copy = document.createElement('canvas').getContext('2d')!
  copy.drawImage(terminal.canvas!, 0, 0)
  expect(Array.from(copy.getImageData(100, 30, 1, 1).data)).toEqual([17, 77, 227, 255])
}

it('moves a single execution and its input owner in both directions without another write', async () => {
  const { first, second, terminal, opens, input } = await setup()
  for (const host of [second, first]) {
    const old = terminal.textarea!
    await terminal.moveTo(host)
    await checkFrame(terminal, host)
    expect(old.isConnected).toBe(false)
    terminal.focus()
    edit(old, 'stale')
    edit(terminal.textarea!, 'x')
  }
  expect(input).toEqual(['x', 'x'])
  expect(opens()).toBe(1)
  terminal.write('\x1b[6n')
  expect(input).toEqual(['x', 'x', '\x1b[1;7R'])
})

it('retains the original presentation on failure, cancellation and an overlapping request', async () => {
  const { terminal, first, second } = await setup()
  second.hidden = true
  await expect(terminal.moveTo(second)).rejects.toThrow()
  second.hidden = false
  const abort = new AbortController()
  const pending = terminal.moveTo(second, { signal: abort.signal })
  const duplicate = terminal.moveTo(second)
  abort.abort()
  await expect(duplicate).rejects.toThrow()
  await expect(pending).rejects.toThrow()
  expect(second.childElementCount).toBe(0)
  await checkFrame(terminal, first)
  await terminal.moveTo(second)
  await checkFrame(terminal, second)
})

it('refuses an active composition and leaves the source edit intact', async () => {
  const { terminal, second, input } = await setup()
  const field = terminal.textarea!
  terminal.focus()
  field.dispatchEvent(new CompositionEvent('compositionstart'))
  await expect(terminal.moveTo(second)).rejects.toThrow()
  expect(terminal.textarea).toBe(field)
  field.dispatchEvent(new CompositionEvent('compositionend', { data: '文' }))
  field.blur()
  expect(input).toEqual(['文'])
})

it.each([true, false])('returns after loss during composition, finalized %s', async (finalized) => {
  const { terminal, second, first, input, offers, other } = await setup()
  await terminal.moveTo(second)
  await terminal.prepareSurface()
  terminal.focus()
  const old = terminal.textarea!
  old.dispatchEvent(new CompositionEvent('compositionstart'))
  if (finalized) old.dispatchEvent(new CompositionEvent('compositionend', { data: '文' }))
  other.defaultView!.dispatchEvent(new Event('pagehide'))
  expect(terminal.element).toBeUndefined()
  expect(input).toEqual(finalized ? ['文'] : [])
  expect(offers).toEqual(input)
  first.hidden = true
  await expect(terminal.moveTo(first)).rejects.toThrow()
  first.hidden = false
  terminal.write('\rnew')
  await terminal.moveTo(first)
  expect(await terminal.prepareSurface()).toBe('ready')
  expect(terminal.visibleLines()[0]).toContain('new')
  edit(old, 'late')
  expect(input).toEqual(offers)
})

it('paints unsolicited output after reparenting in the receiving document', async () => {
  const { terminal, second, other } = await setup()
  await terminal.moveTo(second)
  const stage = other.createElement('section')
  other.body.append(stage)
  stage.append(second)
  await checkFrame(terminal, second)
  const view = other.defaultView!
  const paint = () => new Promise<void>((resolve) => view.requestAnimationFrame(() => resolve()))
  await paint()
  await paint()
  terminal.write('\rchanged')
  await expect.poll(() => terminal.visibleLines()[0]?.trimEnd()).toBe('changed')
})

it('retiring a closing document leaves its focused subtree in place until pageshow', async () => {
  const { terminal, second, other, first } = await setup()
  await terminal.moveTo(second)
  await terminal.prepareSurface()
  terminal.focus()
  const field = terminal.textarea!
  const view = other.defaultView!
  view.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }))
  expect(field.isConnected).toBe(true)
  expect(terminal.element).toBeUndefined()
  await terminal.moveTo(first)
  await checkFrame(terminal, first)
  view.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
  expect(field.isConnected).toBe(false)
  expect(terminal.textarea?.isConnected).toBe(true)
})

it('cancels outstanding preparation on loss and retains output until a successful return', async () => {
  const { terminal, second, other, first } = await setup()
  await terminal.moveTo(second)
  await terminal.prepareSurface()
  expect(terminal.releaseSurface()).toBe('released')
  second.hidden = true
  const pending = terminal.prepareSurface()
  other.defaultView!.dispatchEvent(new Event('pagehide'))
  expect(await pending).toBe('cancelled')
  terminal.write('\rafter')
  await terminal.moveTo(first)
  expect(await terminal.prepareSurface()).toBe('ready')
  expect(terminal.visibleLines()[0]).toContain('after')
})

it('refuses a synchronized hold and accepts the final UTF-8 byte after moving', async () => {
  const { terminal, second, first } = await setup()
  terminal.write('\x1b[?2026h')
  await expect(terminal.moveTo(second)).rejects.toThrow()
  expect(terminal.element?.parentElement).toBe(first)
  terminal.write('\x1b[?2026l\r')
  const bytes = new TextEncoder().encode('界')
  terminal.write(bytes.slice(0, 1))
  await terminal.moveTo(second)
  terminal.write(bytes.slice(1))
  expect(await terminal.prepareSurface()).toBe('ready')
  expect(terminal.visibleLines()[0]).toContain('界')
})

it('leaves the closing document intact when an earlier pagehide listener starts recovery', async () => {
  const { terminal, first, second, other, input } = await setup()
  const view = other.defaultView!
  let retiredAtReturn: boolean | undefined
  let recovery: Promise<void> | undefined
  view.addEventListener(
    'pagehide',
    () => {
      recovery = terminal.moveTo(first).then(() => {
        retiredAtReturn = terminal.element?.ownerDocument === document
      })
    },
    { once: true },
  )
  await terminal.moveTo(second)
  await terminal.prepareSurface()
  terminal.focus()
  const old = terminal.textarea!
  view.dispatchEvent(new PageTransitionEvent('pagehide'))
  await recovery
  expect(retiredAtReturn).toBe(true)
  expect(old.isConnected).toBe(true)
  edit(old, 'late')
  expect(input).toEqual([])
  await checkFrame(terminal, first)
})

it('defers native sizing until the receiving host is in its final place', async () => {
  const { terminal, second } = await setup()
  const sizes: number[] = []
  terminal.onResize(({ cols }) => sizes.push(cols))
  second.style.width = '240px'
  await terminal.moveTo(second)
  expect(sizes).toEqual([])
  second.style.width = '355px'
  expect(await terminal.prepareSurface()).toBe('ready')
  expect(sizes).toEqual([terminal.geometry().columns])
  expect(terminal.submittedFrame?.grid.columns).toBe(terminal.geometry().columns)
})

it('reports focus loss only after the winner owns the matching text and elements', async () => {
  const { terminal, second } = await setup()
  const observations: unknown[] = []
  terminal.write('\x1b[?1004h')
  terminal.focus()
  terminal.onData(({ bytes }) => {
    if (new TextDecoder().decode(bytes) !== '\x1b[O') return
    observations.push([
      terminal.element?.parentElement === second,
      terminal.visibleLines()[0]?.trimEnd(),
    ])
  })
  terminal.write('\rchange')
  await terminal.moveTo(second)
  expect(observations).toEqual([[true, 'change']])
})

it.each([true, false])(
  'releases an admitted key exactly once on secondary loss, prior blur %s',
  async (blur) => {
    const { terminal, second, other, input, first } = await setup()
    await terminal.moveTo(second)
    await terminal.prepareSurface()
    terminal.write('\x1b[>11u')
    terminal.focus()
    const old = terminal.textarea!
    const event = { key: 'a', code: 'KeyA', bubbles: true, cancelable: true }
    old.dispatchEvent(new KeyboardEvent('keydown', event))
    if (blur) old.blur()
    other.defaultView!.dispatchEvent(new PageTransitionEvent('pagehide'))
    await terminal.moveTo(first)
    old.dispatchEvent(new KeyboardEvent('keyup', event))
    expect(input).toEqual(['\x1b[97u', '\x1b[97;1:3u'])
  },
)

it('retains a runtime change to accessibility across documents', async () => {
  const { terminal, first, second } = await setup()
  expect(terminal.setAccessibilityEnabled(true)).toBe(true)
  await terminal.moveTo(second)
  expect(terminal.setAccessibilityEnabled(true)).toBe(false)
  expect(terminal.setAccessibilityEnabled(false)).toBe(true)
  await terminal.moveTo(first)
  expect(terminal.setAccessibilityEnabled(false)).toBe(false)
})

it('makes a removed winner recoverable when the focus subscriber closes the target', async () => {
  const { terminal, first, second } = await setup()
  terminal.write('\x1b[?1004h')
  terminal.focus()
  const errors: unknown[] = []
  terminal.on('error', (event) => errors.push(event.cause))
  terminal.onData(({ bytes }) => {
    if (new TextDecoder().decode(bytes) === '\x1b[O') second.remove()
  })
  await terminal.moveTo(second)
  expect(terminal.element).toBeUndefined()
  expect(errors).toHaveLength(1)
  await terminal.moveTo(first)
  await checkFrame(terminal, first)
})

it.each(['press', 'release'])(
  'keeps Kitty ordering across blur during %s delivery',
  async (when) => {
    const editor = container(document)
    editor.tabIndex = 0
    onTestFinished(() => editor.remove())
    const { terminal, input } = await setup({
      inputHooks: {
        onKey(event) {
          if (when === 'press' && event.type === 'keydown') editor.focus()
        },
      },
    })
    terminal.write('\x1b[>11u')
    terminal.focus()
    terminal.onData(({ bytes }) => {
      if (when === 'release' && new TextDecoder().decode(bytes) === '\x1b[97;1:3u') editor.focus()
    })
    const field = terminal.textarea!
    for (const type of ['keydown', 'keyup', 'keyup']) {
      field.dispatchEvent(
        new KeyboardEvent(type, { key: 'a', code: 'KeyA', bubbles: true, cancelable: true }),
      )
    }
    expect(input).toEqual(['\x1b[97u', '\x1b[97;1:3u'])
  },
)

it('uses one receiving fit with a font change during resize', async () => {
  let active = 0
  const { terminal, second } = await setup({
    fitEnvironment: {
      subscribePixelRatio() {
        active++
        return () => {
          active--
        }
      },
    },
  })
  await terminal.moveTo(second)
  second.style.width = '280px'
  let again: unknown
  const first = terminal.onResize(() => {
    first.dispose()
    terminal.setFont({ size: 24 })
    again = terminal.prepareSurface()
  })
  expect(await terminal.prepareSurface()).toBe('ready')
  expect(await again).toBe('ready')
  expect(active).toBe(1)
  expect(terminal.submittedFrame?.font.settings.size).toBe(24)
  terminal.dispose()
  expect(active).toBe(0)
})

it('keeps a blocked destination inert until the final dimensions have painted', async () => {
  const { terminal, second } = await setup()
  await terminal.moveTo(second)
  second.hidden = true
  const prepared = terminal.prepareSurface()
  expect(terminal.element?.inert).toBe(true)
  second.hidden = false
  const change = terminal.onFrame(() => {
    change.dispose()
    second.style.width = '240px'
  })
  expect(await prepared).toBe('ready')
  expect(terminal.element?.inert).toBe(false)
  const columns = terminal.geometry().columns
  expect(await terminal.prepareSurface()).toBe('ready')
  expect(terminal.geometry().columns).toBe(columns)
})

it('the outgoing ratio subscription retires after the receiving view owns readable state', async () => {
  let onRelease = () => {}
  const { terminal, second } = await setup({
    fitEnvironment: { subscribePixelRatio: () => () => onRelease() },
  })
  const seen: unknown[] = []
  onRelease = () => {
    seen.push([terminal.element?.parentElement === second, terminal.visibleLines()[0]?.trimEnd()])
    terminal.write('\rnewest')
    onRelease = () => {}
  }
  terminal.write('\rchange')
  await terminal.moveTo(second)
  expect(seen).toEqual([[true, 'change']])
  expect(await terminal.prepareSurface()).toBe('ready')
  expect(terminal.visibleLines()[0]?.trimEnd()).toBe('newest')
})

it('never synthesizes a Kitty release for a key claimed by the host', async () => {
  const { terminal, input } = await setup({}, InputDecision.claim)
  terminal.write('\x1b[>11u')
  terminal.focus()
  const field = terminal.textarea!
  const key = { code: 'KeyA', key: 'a', bubbles: true }
  field.dispatchEvent(new KeyboardEvent('keydown', key))
  field.blur()
  field.dispatchEvent(new KeyboardEvent('keyup', key))
  expect(input).toEqual([])
})

it('leaves a released source empty when the request is refused before drawing', async () => {
  let measure = () => {}
  const { terminal, second, first } = await setup({
    fitEnvironment: {
      getPixelRatio() {
        measure()
        return 1
      },
    },
  })
  let count = 0
  measure = () => {
    if (second.firstChild && ++count === 2) queueMicrotask(() => terminal.releaseSurface())
  }
  await expect(terminal.moveTo(second)).rejects.toThrow('busy')
  expect(terminal.canvas!.width).toBe(0)
  expect(terminal.releaseSurface()).toBe('released')
  expect(terminal.canvas!.height).toBe(0)
  await checkFrame(terminal, first)
})

it('keeps the winner covered after a failed first allocation and permits retry', async () => {
  const { terminal, second } = await setup({ rendererMode: RendererMode.canvas2dPixels })
  await terminal.moveTo(second)
  terminal.releaseSurface()
  const failure = new Error('first allocation failed')
  const allocate = vi.spyOn(ComposeKernel.prototype, 'allocate').mockImplementationOnce(() => {
    throw failure
  })
  try {
    await expect(terminal.prepareSurface()).rejects.toBe(failure)
  } finally {
    allocate.mockRestore()
  }
  expect(terminal.element?.inert).toBe(true)
  expect(terminal.element?.style.visibility).toBe('hidden')
  await checkFrame(terminal, second)
  expect(terminal.element?.inert).toBe(false)
})

it.each(['inputReady', 'unsubscribe'])(
  'recovers a receiving host removed during %s',
  async (when) => {
    let remove = () => {}
    const { terminal, second, first } = await setup({
      inputHooks: {
        inputReady: () => {
          if (when === 'inputReady') remove()
        },
      },
      fitEnvironment: {
        subscribePixelRatio: () => () => {
          if (when === 'unsubscribe') remove()
        },
      },
    })
    remove = () => second.remove()
    const errors: unknown[] = []
    terminal.on('error', (event) => errors.push(event.cause))
    await terminal.moveTo(second)
    expect(terminal.element).toBeUndefined()
    expect(errors).toHaveLength(1)
    expect(await terminal.prepareSurface()).toBe('cancelled')
    await terminal.moveTo(first)
    await checkFrame(terminal, first)
  },
)

it('withdraws the old field before frame and fit retirement callbacks', async () => {
  let attempt = () => {}
  const { terminal, second, input } = await setup({
    fitEnvironment: { subscribePixelRatio: () => () => attempt() },
  })
  const old = terminal.textarea!
  let attempts = 0
  attempt = () => {
    attempts++
    edit(old, 'late')
  }
  const frame = terminal.onFrame(() => {
    if (terminal.element?.parentElement !== second) return
    frame.dispose()
    attempt()
  })
  await terminal.moveTo(second)
  expect(attempts).toBe(2)
  expect(input).toEqual([])
  attempt = () => {}
})

it.each(['beforeUserInput', 'onKey', 'onData'])(
  'settles the press when %s retires the document',
  async (when) => {
    let close = () => {}
    const { terminal, second, other, first, input } = await setup({
      inputHooks: {
        beforeUserInput: () => {
          if (when === 'beforeUserInput') close()
        },
        onKey: () => {
          if (when === 'onKey') close()
        },
      },
    })
    await terminal.moveTo(second)
    await terminal.prepareSurface()
    terminal.write('\x1b[>11u')
    terminal.focus()
    close = () => other.defaultView!.dispatchEvent(new PageTransitionEvent('pagehide'))
    terminal.onData(({ bytes }) => {
      if (when === 'onData' && new TextDecoder().decode(bytes) === '\x1b[97u') close()
    })
    const field = terminal.textarea!
    const key = { code: 'KeyA', key: 'a', bubbles: true }
    field.dispatchEvent(new KeyboardEvent('keydown', key))
    expect(terminal.element).toBeUndefined()
    await terminal.moveTo(first)
    field.dispatchEvent(new KeyboardEvent('keyup', key))
    expect(input).toEqual(when === 'beforeUserInput' ? [] : ['\x1b[97u', '\x1b[97;1:3u'])
  },
)

it('keeps empty pixels covered when the final measurement cancels preparation', async () => {
  let cancel = () => {}
  const { terminal, second } = await setup({
    fitEnvironment: {
      getPixelRatio() {
        cancel()
        return 1
      },
    },
  })
  await terminal.moveTo(second)
  const frame = terminal.onFrame(() => {
    frame.dispose()
    cancel = () => {
      cancel = () => {}
      terminal.releaseSurface()
    }
  })
  expect(await terminal.prepareSurface()).toBe('cancelled')
  expect(terminal.canvas!.width).toBe(0)
  expect(terminal.element!.inert).toBe(true)
  expect(terminal.element!.style.visibility).toBe('hidden')
  await checkFrame(terminal, second)
  expect(terminal.element!.inert).toBe(false)
})

it.each(['inputReady', 'subscribe', 'unsubscribe', 'retry'])(
  'installs one fit across preparation from %s',
  async (when) => {
    let count = 0
    let trigger = (_event: string) => {}
    const { terminal, second } = await setup({
      inputHooks: { inputReady: () => trigger('inputReady') },
      fitEnvironment: {
        subscribePixelRatio() {
          count++
          trigger('subscribe')
          return () => {
            count--
            trigger('unsubscribe')
          }
        },
      },
    })
    let prepared: unknown
    trigger = (event) => {
      if (event !== (when === 'retry' ? 'subscribe' : when)) return
      if (when === 'retry') terminal.releaseSurface()
      trigger = () => {}
      prepared = terminal.prepareSurface()
    }
    await terminal.moveTo(second)
    expect(await terminal.prepareSurface()).toBe(when === 'retry' ? 'cancelled' : 'ready')
    expect(await prepared).toBe('ready')
    expect(count).toBe(1)
    terminal.setFont({ size: 22 })
    second.style.width = '240px'
    expect(await terminal.prepareSurface()).toBe('ready')
    expect(terminal.submittedFrame?.font.settings.size).toBe(22)
    terminal.dispose()
    expect(count).toBe(0)
  },
)

it('releases a new ratio subscription if its document retires during setup', async () => {
  let count = 0
  let retire = () => {}
  const { terminal, first, second, other } = await setup({
    fitEnvironment: {
      subscribePixelRatio() {
        count++
        retire()
        return () => {
          count--
        }
      },
    },
  })
  await terminal.moveTo(second)
  retire = () => {
    retire = () => {}
    other.defaultView!.dispatchEvent(new PageTransitionEvent('pagehide'))
  }
  expect(await terminal.prepareSurface()).toBe('cancelled')
  expect(count).toBe(0)
  await terminal.moveTo(first)
  await checkFrame(terminal, first)
  expect(count).toBe(1)
  terminal.dispose()
  expect(count).toBe(0)
})

it('silences the old field focus reporter before publication', async () => {
  const { terminal, second, input } = await setup()
  const field = terminal.textarea!
  terminal.write('\x1b[?1004h')
  let attempted = false
  const frame = terminal.onFrame(() => {
    if (terminal.element?.parentElement !== second) return
    frame.dispose()
    attempted = true
    field.focus()
  })
  await terminal.moveTo(second)
  expect(attempted).toBe(true)
  expect(input).toEqual([])
})
