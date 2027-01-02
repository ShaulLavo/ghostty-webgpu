import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { GhosttyRuntime } from '../../core/runtime.js'
import type { GhosttyTerminal } from '../../core/terminal.js'
import { DomTerminalRenderer } from '../../render/dom/renderer.js'
import {
  captureNativeLinkSnapshot,
  captureNativeLinkDiscovery,
  createProjectedLinkSession,
  linkCellsForRow,
  linkProjectionEquals,
  type LinkProjection,
  type NativeLinkSnapshotSource,
} from '../../term/link-snapshot.js'
import {
  createLinkLineSnapshot,
  type LinkLineSnapshot,
  type ProvidedLink,
} from '../../term/links.js'
import { TerminalSession } from '../../term/session.js'
import { createDomLinkController, type DomLinkSession } from '../links.js'
import type { CommittedPointerLayout } from '../pointer.js'
import { Terminal } from '../terminal.js'
import { deferred } from '../../tests/deferred.js'
import { saveScreenshot } from '../../tests/artifacts.js'

let runtime: GhosttyRuntime
const cleanups: Array<() => void> = []

beforeAll(async () => {
  runtime = await GhosttyRuntime.create()
})

afterEach(() => {
  for (const cleanup of cleanups.splice(0).toReversed()) cleanup()
})

afterAll(() => runtime.dispose())

function localLinks(
  session: TerminalSession<Event>,
  getProjection: () => LinkProjection,
): DomLinkSession {
  return {
    activateLink: (resolution, event) => session.activateLink(resolution, event),
    canActivateLink: (hit) => session.canActivateLink(hit),
    findNextLink: (cells) => {
      const projection = getProjection()
      return session.findNextLink(
        cells,
        (cell) => createLinkLineSnapshot(linkCellsForRow(cell.frameRow)),
        () => linkProjectionEquals(projection, getProjection()),
      )
    },
    isLinkCurrent: (resolution) => session.isLinkCurrent(resolution),
    resolveLink: (request) => session.resolveLink(request),
  }
}

interface TouchLinkOptions {
  readonly activationModifier?: (event: MouseEvent) => boolean
  readonly activateUri?: (uri: string, event: Event) => void
  readonly isTouchTap?: () => boolean
  readonly text?: string
}

async function harness(
  adapt?: (session: TerminalSession<Event>, getProjection: () => LinkProjection) => DomLinkSession,
  cursor = '',
  priority = '',
  touch?: TouchLinkOptions,
) {
  const session = await TerminalSession.create<Event>({
    runtime: { kind: 'borrowed', runtime },
    appearance: { grid: { columns: 30, rows: 2 } },
    links: { activateUri: touch?.activateUri },
  })
  cleanups.push(() => session.dispose())
  session.write(touch?.text ?? 'link label')
  session.renderState.update()
  const snapshot = {
    cursor: session.renderState.readCursor(),
    rows: session.renderState.readTextRows!({ dirtyOnly: false }),
  }
  const root = document.createElement('div')
  root.style.cssText = 'position:relative;width:300px;height:40px'
  const canvas = document.createElement('canvas')
  canvas.width = 300
  canvas.height = 40
  canvas.style.cssText = 'display:block;width:300px;height:40px'
  canvas.style.setProperty('cursor', cursor, priority)
  root.append(canvas)
  document.body.append(root)
  cleanups.push(() => root.remove())
  const layout: CommittedPointerLayout = {
    canvas,
    grid: { cellHeight: 20, cellWidth: 10, columns: 30, pixelRatio: 1, rows: 2 },
    physical: {
      deviceCellHeight: 20,
      deviceCellWidth: 10,
      paddingBottom: 0,
      paddingLeft: 0,
      paddingRight: 0,
      paddingTop: 0,
      screenHeight: 40,
      screenWidth: 300,
    },
  }
  let projection = { generation: 1, layout: 1, revision: session.revision }
  const getProjection = () => projection
  const options = {
    activationModifier: touch?.activationModifier,
    canvas,
    getLayout: () => layout,
    getProjection,
    isTouchTap: touch?.isTouchTap,
    root,
    session: adapt ? adapt(session, getProjection) : localLinks(session, getProjection),
  }
  const controller = createDomLinkController(options)
  cleanups.push(() => controller.dispose())
  controller.updateFrame(snapshot)
  return {
    canvas,
    controller,
    root,
    session,
    projection: () => projection,
    setProjection: (value: typeof projection) => {
      projection = value
    },
    move: (column = 0, row = 0) => {
      const bounds = canvas.getBoundingClientRect()
      canvas.dispatchEvent(
        new PointerEvent('pointermove', {
          bubbles: true,
          clientX: bounds.left + (column + 0.5) * 10,
          clientY: bounds.top + (row + 0.5) * 20,
        }),
      )
    },
  }
}

function touchHarness(options: TouchLinkOptions = {}) {
  return harness(undefined, '', '', { isTouchTap: () => true, ...options })
}

function sendTouch(canvas: HTMLCanvasElement, type: string, pointerId = 1) {
  const bounds = canvas.getBoundingClientRect()
  const event = new PointerEvent(type, {
    pointerType: 'touch',
    pointerId,
    isPrimary: true,
    clientX: bounds.left + 5,
    clientY: bounds.top + 10,
    bubbles: true,
    cancelable: true,
  })
  canvas.dispatchEvent(event)
  return event
}

describe('touch links', () => {
  const uri = 'https://native.test'
  const text = `\x1b]8;;${uri}\x07link label\x1b]8;;\x07`

  it('opens on touch release even without a click and ignores compatibility clicks', async () => {
    const activateUri = vi.fn()
    const { canvas, controller } = await touchHarness({ activateUri, text })
    sendTouch(canvas, 'pointerdown')
    const release = sendTouch(canvas, 'pointerup')
    const pending = controller.pendingTouchLink
    sendTouch(canvas, 'pointerleave')
    await expect(pending).resolves.toBe(true)
    expect(activateUri.mock.calls).toEqual([[uri, release]])
    sendTouch(canvas, 'click')
    expect(activateUri).toHaveBeenCalledTimes(1)
  })

  it('allows a hold when an explicit modifier rejects taps', async () => {
    const activateUri = vi.fn()
    const { canvas, controller } = await touchHarness({
      activationModifier: (event) => event.shiftKey,
      activateUri,
      text,
    })
    sendTouch(canvas, 'pointerdown')
    await expect.poll(() => controller.touchHit(1)?.text).toBe('link label')
    expect(sendTouch(canvas, 'pointerup').defaultPrevented).toBe(false)
    expect(controller.pendingTouchLink).toBeUndefined()
    expect(sendTouch(canvas, 'click').defaultPrevented).toBe(false)
    expect(activateUri).not.toHaveBeenCalled()
  })

  it.each(['pending', 'resolved'])(
    'returns a %s URI tap to the app without an opener',
    async (timing) => {
      const { canvas, controller } = await touchHarness({ text })
      sendTouch(canvas, 'pointerdown')
      if (timing === 'resolved')
        await expect.poll(() => controller.touchHit(1)?.text).toBe('link label')
      expect(sendTouch(canvas, 'pointerup').defaultPrevented).toBe(false)
      expect(controller.pendingTouchLink).toBeUndefined()
      expect(controller.touchHit(1)).toBeUndefined()
      expect(sendTouch(canvas, 'click').defaultPrevented).toBe(false)
    },
  )

  it('returns an unresolved URI tap to the app when only providers are registered', async () => {
    const { canvas, controller, session } = await touchHarness({ text })
    session.registerLinkProvider({ provideLinks: () => [] })
    sendTouch(canvas, 'pointerdown')
    sendTouch(canvas, 'pointerup')
    const pending = controller.pendingTouchLink
    sendTouch(canvas, 'click')
    await expect(pending).resolves.toBe(false)
  })

  it('ignores a late provider from a previous tap with the same pointer ID', async () => {
    const { canvas, controller, session } = await touchHarness()
    const first = deferred<readonly ProvidedLink<Event>[]>()
    const stale = vi.fn()
    const activate = vi.fn()
    const range = { start: 0, end: 9 }
    session.registerLinkProvider({
      provideLinks: vi
        .fn((): Promise<readonly ProvidedLink<Event>[]> => Promise.resolve([{ activate, range }]))
        .mockReturnValueOnce(first.promise),
    })
    sendTouch(canvas, 'pointerdown')
    sendTouch(canvas, 'pointerup')
    const pending = controller.pendingTouchLink
    sendTouch(canvas, 'click')
    sendTouch(canvas, 'pointerdown')
    await expect.poll(() => controller.touchHit(1)?.source).toBe('provider')
    first.resolve([{ activate: stale, range }])
    await expect(pending).resolves.toBe(true)
    const release = sendTouch(canvas, 'pointerup')
    sendTouch(canvas, 'click')
    await expect.poll(() => activate.mock.calls.length).toBe(1)
    expect(activate.mock.calls[0]![0]).toBe(release)
    expect(stale).not.toHaveBeenCalled()
  })

  it('only exposes the live resolved hit to a hold and never opens it on release', async () => {
    const { canvas, controller, session } = await touchHarness({ isTouchTap: () => false })
    const gate = deferred<readonly ProvidedLink<Event>[]>()
    const activate = vi.fn()
    const provideLinks = vi.fn(() => gate.promise)
    session.registerLinkProvider({ provideLinks })
    sendTouch(canvas, 'pointerdown')
    expect(controller.hasPendingResolution).toBe(true)
    expect(controller.touchHit(1)).toBeUndefined()
    gate.resolve([{ activate, range: { start: 0, end: 9 } }])
    await expect.poll(() => controller.hasPendingResolution).toBe(false)
    expect(controller.touchHit(1)?.text).toBe('link label')
    expect(controller.touchHit(2)).toBeUndefined()
    expect(provideLinks).toHaveBeenCalledTimes(1)
    sendTouch(canvas, 'pointerup')
    expect(controller.touchHit(1)).toBeUndefined()
    expect(sendTouch(canvas, 'click').defaultPrevented).toBe(false)
    expect(activate).not.toHaveBeenCalled()
  })

  it.each(['generation', 'layout', 'revision'] as const)(
    'rejects a held provider hit after a %s change',
    async (field) => {
      const view = await touchHarness()
      const activate = vi.fn()
      view.session.registerLinkProvider({
        provideLinks: () => [{ activate, range: { start: 0, end: 9 } }],
      })
      sendTouch(view.canvas, 'pointerdown')
      await expect.poll(() => view.controller.touchHit(1)?.source).toBe('provider')
      const old = view.projection()
      view.setProjection({ ...old, [field]: old[field] + 1 })
      expect(view.controller.touchHit(1)).toBeUndefined()
      sendTouch(view.canvas, 'pointerup')
      sendTouch(view.canvas, 'click')
      await expect.poll(() => view.controller.hasActivePointerActivation).toBe(false)
      expect(activate).not.toHaveBeenCalled()
    },
  )
})

function observeCursorWrites(canvas: HTMLCanvasElement) {
  const style = canvas.style
  const original = Object.getOwnPropertyDescriptor(style, 'cursor')
  const setProperty = style.setProperty.bind(style)
  const writes = vi.fn((value: string | null, priority: string) =>
    setProperty('cursor', value, priority),
  )
  const properties = vi
    .spyOn(style, 'setProperty')
    .mockImplementation((property, value, priority) => {
      if (property === 'cursor') return writes(value, priority ?? '')
      setProperty(property, value, priority)
    })
  Object.defineProperty(style, 'cursor', {
    configurable: true,
    get: () => style.getPropertyValue('cursor'),
    set: (value: string) => {
      writes(value, '')
    },
  })
  cleanups.push(() => {
    properties.mockRestore()
    if (original) Object.defineProperty(style, 'cursor', original)
    else Reflect.deleteProperty(style, 'cursor')
  })
  return writes
}

describe('link cursor writes', () => {
  it('makes no cursor writes on link-free terminal edit frames', async () => {
    const root = document.createElement('div')
    root.style.cssText = 'width:300px;height:80px'
    document.body.append(root)
    cleanups.push(() => root.remove())
    const terminal = await Terminal.create({
      appearance: { grid: { columns: 30, rows: 4 }, cursor: { blink: false } },
      rendererFactory: DomTerminalRenderer.create,
      runtime: { kind: 'borrowed', runtime },
    })
    cleanups.push(() => terminal.dispose())
    await terminal.open(root)
    expect(terminal.diagnostics.rendererBackend).toBe('dom')
    terminal.write('ready')
    await expect.poll(() => terminal.visibleLines()[0]?.startsWith('ready')).toBe(true)
    const writes = observeCursorWrites(terminal.canvas!)
    const counts: number[] = []
    for (let tick = 0; tick < 8; tick += 1) {
      const before = writes.mock.calls.length
      const text = `edit ${tick}`
      terminal.write(`\u001b[H${text}`)
      await expect.poll(() => terminal.visibleLines()[0]?.startsWith(text)).toBe(true)
      counts.push(writes.mock.calls.length - before)
    }
    expect(counts).toEqual(Array<number>(8).fill(0))
  })

  it('preserves host and author cursors while no link is visible', async () => {
    const view = await harness()
    view.root.style.cursor = 'crosshair'
    const writes = observeCursorWrites(view.canvas)
    view.controller.invalidate()
    expect(writes).not.toHaveBeenCalled()
    expect(getComputedStyle(view.canvas).cursor).toBe('crosshair')
    view.canvas.style.cursor = 'wait'
    writes.mockClear()
    view.move()
    view.canvas.dispatchEvent(new PointerEvent('pointerleave'))
    view.controller.invalidate()
    expect(writes).not.toHaveBeenCalled()
    expect(view.canvas.style.cursor).toBe('wait')
    view.controller.dispose()
    expect(writes).not.toHaveBeenCalled()
  })

  it.each([
    { cursor: '', priority: '' },
    { cursor: 'text', priority: '' },
    { cursor: 'pointer', priority: '' },
    { cursor: 'pointer', priority: 'important' },
  ])(
    'writes only changed declarations on hover and leave with $cursor $priority',
    async ({ cursor, priority }) => {
      const view = await harness(undefined, cursor, priority)
      view.session.registerLinkProvider({
        provideLinks: () => [{ range: { start: 0, end: 9 }, activate: () => {} }],
      })
      const writes = observeCursorWrites(view.canvas)
      view.move()
      await expect.poll(() => view.controller.currentHit !== undefined).toBe(true)
      expect(view.canvas.style.cursor).toBe('pointer')
      view.move(1)
      await expect.poll(() => view.controller.hasPendingResolution).toBe(false)
      view.canvas.dispatchEvent(new PointerEvent('pointerleave'))
      expect(view.controller.currentHit).toBeUndefined()
      expect(view.root.querySelector('[role="link"]')).toBeNull()
      expect(view.canvas.style.cursor).toBe(cursor)
      view.canvas.dispatchEvent(new PointerEvent('pointerleave'))
      view.controller.invalidate()
      expect(view.canvas.style.getPropertyPriority('cursor')).toBe(priority)
      const expected = [
        ['pointer', 'important'],
        [cursor, priority],
        ['pointer', 'important'],
        [cursor, priority],
      ]
      expect(writes.mock.calls).toEqual(
        cursor === 'pointer' && priority === 'important' ? [] : expected,
      )
    },
  )

  it('restores the host cursor set while idle after controller construction', async () => {
    const view = await harness(undefined, 'text')
    view.session.registerLinkProvider({
      provideLinks: () => [{ range: { start: 0, end: 9 }, activate: () => {} }],
    })
    view.canvas.style.cursor = 'crosshair'
    view.move()
    await expect.poll(() => view.controller.currentHit !== undefined).toBe(true)
    expect(view.canvas.style.cursor).toBe('pointer')
    view.canvas.dispatchEvent(new PointerEvent('pointerleave'))
    expect(view.canvas.style.cursor).toBe('crosshair')
  })

  it.each(['leave', 'invalidate', 'dispose'] as const)(
    'preserves a host cursor takeover during hover on %s',
    async (change) => {
      const view = await harness(undefined, 'text')
      view.session.registerLinkProvider({
        provideLinks: () => [{ range: { start: 0, end: 9 }, activate: () => {} }],
      })
      view.move()
      await expect.poll(() => view.controller.currentHit !== undefined).toBe(true)
      const writes = observeCursorWrites(view.canvas)
      view.canvas.style.setProperty('cursor', 'wait', 'important')
      writes.mockClear()
      if (change === 'leave') view.canvas.dispatchEvent(new PointerEvent('pointerleave'))
      if (change === 'invalidate') view.controller.invalidate()
      if (change === 'dispose') view.controller.dispose()
      expect(view.controller.currentHit).toBeUndefined()
      expect(view.root.querySelector('[role="link"]')).toBeNull()
      expect(view.canvas.style.cursor).toBe('wait')
      expect(view.canvas.style.getPropertyPriority('cursor')).toBe('important')
      expect(writes).not.toHaveBeenCalled()
    },
  )

  it.each([
    { name: 'matching', cursors: ['pointer'] },
    { name: 'wait-to-pointer', cursors: ['wait', 'pointer'] },
  ])(
    'restores the saved declaration on leave after a $name host cursor write',
    async ({ cursors }) => {
      const view = await harness(undefined, 'text')
      view.session.registerLinkProvider({
        provideLinks: () => [{ range: { start: 0, end: 9 }, activate: () => {} }],
      })
      view.move()
      await expect.poll(() => view.controller.currentHit !== undefined).toBe(true)
      const writes = observeCursorWrites(view.canvas)
      for (const cursor of cursors) view.canvas.style.setProperty('cursor', cursor, 'important')
      expect(view.canvas.style.cursor).toBe('pointer')
      expect(view.canvas.style.getPropertyPriority('cursor')).toBe('important')
      writes.mockClear()
      view.canvas.dispatchEvent(new PointerEvent('pointerleave'))
      expect(view.controller.currentHit).toBeUndefined()
      expect(view.root.querySelector('[role="link"]')).toBeNull()
      expect(view.canvas.style.cursor).toBe('text')
      expect(view.canvas.style.getPropertyPriority('cursor')).toBe('')
      expect(writes.mock.calls).toEqual([['text', '']])
    },
  )

  it('preserves a host priority-only cursor takeover during hover', async () => {
    const view = await harness(undefined, 'text')
    view.session.registerLinkProvider({
      provideLinks: () => [{ range: { start: 0, end: 9 }, activate: () => {} }],
    })
    view.move()
    await expect.poll(() => view.controller.currentHit !== undefined).toBe(true)
    const writes = observeCursorWrites(view.canvas)
    view.canvas.style.setProperty('cursor', 'pointer')
    writes.mockClear()
    view.canvas.dispatchEvent(new PointerEvent('pointerleave'))
    expect(view.canvas.style.cursor).toBe('pointer')
    expect(view.canvas.style.getPropertyPriority('cursor')).toBe('')
    expect(writes).not.toHaveBeenCalled()
  })

  it.each(['', 'important'])(
    'shows pointer above author styles and restores the inline cursor priority %j',
    async (priority) => {
      const view = await harness(undefined, 'text', priority)
      const stylesheet = document.createElement('style')
      stylesheet.textContent = '.ghostty-link-priority-test { cursor: crosshair !important }'
      view.canvas.classList.add('ghostty-link-priority-test')
      view.root.append(stylesheet)
      const before = getComputedStyle(view.canvas).cursor
      view.session.registerLinkProvider({
        provideLinks: () => [{ range: { start: 0, end: 9 }, activate: () => {} }],
      })
      const writes = observeCursorWrites(view.canvas)
      view.move()
      await expect.poll(() => view.controller.currentHit !== undefined).toBe(true)
      expect(view.canvas.style.cursor).toBe('pointer')
      expect(view.canvas.style.getPropertyPriority('cursor')).toBe('important')
      expect(getComputedStyle(view.canvas).cursor).toBe('pointer')
      view.canvas.dispatchEvent(new PointerEvent('pointerleave'))
      expect(view.canvas.style.cursor).toBe('text')
      expect(view.canvas.style.getPropertyPriority('cursor')).toBe(priority)
      expect(getComputedStyle(view.canvas).cursor).toBe(before)
      expect(writes.mock.calls).toEqual([
        ['pointer', 'important'],
        ['text', priority],
      ])
    },
  )

  it('reads the actual inline cursor after host changes during hover', async () => {
    const view = await harness(undefined, 'text')
    view.session.registerLinkProvider({
      provideLinks: () => [{ range: { start: 0, end: 9 }, activate: () => {} }],
    })
    view.move()
    await expect.poll(() => view.controller.currentHit !== undefined).toBe(true)
    const writes = observeCursorWrites(view.canvas)
    view.canvas.style.cursor = 'text'
    writes.mockClear()
    view.canvas.dispatchEvent(new PointerEvent('pointerleave'))
    expect(writes).not.toHaveBeenCalled()
    view.move()
    await expect.poll(() => view.controller.currentHit !== undefined).toBe(true)
    expect(view.canvas.style.cursor).toBe('pointer')
    view.canvas.style.cursor = 'wait'
    writes.mockClear()
    view.canvas.dispatchEvent(new PointerEvent('pointerleave'))
    expect(view.canvas.style.cursor).toBe('wait')
    expect(writes).not.toHaveBeenCalled()
  })

  it('keeps hover and modifier-key activation after a host cursor change', async () => {
    const view = await harness(undefined, 'text')
    let activations = 0
    view.session.registerLinkProvider({
      provideLinks: () => [
        {
          range: { start: 0, end: 9 },
          activate: () => {
            activations += 1
          },
        },
      ],
    })
    view.canvas.style.cursor = 'crosshair'
    view.move()
    await expect.poll(() => view.controller.currentHit !== undefined).toBe(true)
    expect(view.canvas.style.cursor).toBe('pointer')
    await page.elementLocator(view.canvas).click({ position: { x: 5, y: 10 } })
    expect(activations).toBe(0)
    const apple = /^(Mac|iPhone|iPad|iPod)/iu.test(navigator.platform)
    await page.elementLocator(view.canvas).click({
      modifiers: [apple ? 'Meta' : 'Control'],
      position: { x: 5, y: 10 },
    })
    await expect.poll(() => activations).toBe(1)
    view.canvas.dispatchEvent(new PointerEvent('pointerleave'))
    expect(view.canvas.style.cursor).toBe('crosshair')
  })
})

it('keeps accepted link text readable after its frame reader retires', async () => {
  const view = await harness()
  view.session.registerLinkProvider({
    provideLinks: () => [{ range: { start: 0, end: 9 }, activate: () => {} }],
  })
  const rows = view.session.renderState.readTextRows!({ dirtyOnly: false })
  let retired = false
  view.controller.updateFrame({
    cursor: view.session.renderState.readCursor(),
    get rows() {
      if (retired) throw new DOMException('Frame reader retired', 'InvalidStateError')
      return rows
    },
  })
  retired = true
  await expect(view.controller.focusNextLink()).resolves.toBe(true)
  expect(view.root.querySelector('[role="link"]')?.getAttribute('aria-label')).toBe('link label')
})

describe('committed link projection', () => {
  it('discovers and activates a real session provider link', async () => {
    const view = await harness()
    let activated = 0
    view.session.registerLinkProvider({
      provideLinks: () => [
        {
          activate: () => {
            activated += 1
          },
          range: { start: 0, end: 9 },
          text: 'link label',
        },
      ],
    })
    await expect(view.controller.focusNextLink()).resolves.toBe(true)
    const overlay = view.root.querySelector<HTMLElement>('[role="link"]')!
    overlay.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await expect.poll(() => activated).toBe(1)
  })

  it.each(['generation', 'layout', 'revision'] as const)(
    'rejects a provider completion after committed %s changes',
    async (field) => {
      const view = await harness()
      const pending = deferred<readonly ProvidedLink<Event>[]>()
      let requests = 0
      view.session.registerLinkProvider({
        provideLinks: () => {
          requests += 1
          return pending.promise
        },
      })
      const discovery = view.controller.focusNextLink()
      await expect.poll(() => requests).toBe(1)
      const old = view.projection()
      view.setProjection({ ...old, [field]: old[field] + 1 })
      pending.resolve([{ activate: () => {}, range: { start: 0, end: 9 } }])
      await expect(discovery).resolves.toBe(false)
      expect(view.root.querySelector('[role="link"]')).toBeNull()
      expect(view.controller.hasPendingResolution).toBe(false)
      expect(requests).toBe(1)
    },
  )
})

describe('async link currency and lifecycle', () => {
  it('awaits actual session currency before showing a hover', async () => {
    const gate = deferred<void>()
    let currencyChecks = 0
    const view = await harness((session, getProjection) => ({
      ...localLinks(session, getProjection),
      isLinkCurrent: async (resolution) => {
        currencyChecks += 1
        await gate.promise
        return session.isLinkCurrent(resolution)
      },
    }))
    view.session.registerLinkProvider({
      provideLinks: () => [
        {
          range: { start: 0, end: 9 },
          activate: () => {},
        },
      ],
    })
    view.move()
    await expect.poll(() => currencyChecks).toBe(1)
    expect(view.root.querySelector('[role="link"]')).toBeNull()
    expect(view.controller.hasPendingResolution).toBe(true)
    view.session.write('\u001b[2J\u001b[Hchanged')
    gate.resolve()
    await expect.poll(() => view.controller.hasPendingResolution).toBe(false)
    expect(view.root.querySelector('[role="link"]')).toBeNull()
  })

  it.each(['projection', 'leave', 'invalidate', 'dispose'] as const)(
    'does not activate after %s while currency validation awaits',
    async (change) => {
      const gate = deferred<void>()
      let currencyChecks = 0
      let activations = 0
      const view = await harness((session, getProjection) => ({
        ...localLinks(session, getProjection),
        isLinkCurrent: async (resolution) => {
          currencyChecks += 1
          if (currencyChecks > 1) await gate.promise
          return session.isLinkCurrent(resolution)
        },
      }))
      view.session.registerLinkProvider({
        provideLinks: () => [
          {
            range: { start: 0, end: 9 },
            activate: () => {
              activations += 1
            },
          },
        ],
      })
      view.move()
      await expect.poll(() => view.root.querySelector('[role="link"]') !== null).toBe(true)
      view.root
        .querySelector<HTMLElement>('[role="link"]')!
        .dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      await expect.poll(() => currencyChecks).toBe(2)
      if (change === 'projection') view.setProjection({ ...view.projection(), layout: 2 })
      if (change === 'leave') view.canvas.dispatchEvent(new PointerEvent('pointerleave'))
      if (change === 'invalidate') view.controller.invalidate()
      if (change === 'dispose') view.controller.dispose()
      gate.resolve()
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
      expect(activations).toBe(0)
    },
  )

  it.each(['leave', 'invalidate', 'dispose'] as const)(
    'does not restore a pending hover or resume discovery after %s',
    async (change) => {
      const pending = deferred<readonly ProvidedLink<Event>[]>()
      let providerCalls = 0
      const view = await harness()
      view.session.registerLinkProvider({
        provideLinks: () => {
          providerCalls += 1
          return pending.promise
        },
      })
      view.move()
      await expect.poll(() => providerCalls).toBe(1)
      if (change === 'leave') view.canvas.dispatchEvent(new PointerEvent('pointerleave'))
      if (change === 'invalidate') view.controller.invalidate()
      if (change === 'dispose') view.controller.dispose()
      pending.resolve([{ range: { start: 0, end: 9 }, activate: () => {} }])
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
      expect(view.root.querySelector('[role="link"]')).toBeNull()
      expect(view.controller.hasPendingResolution).toBe(false)
      expect(providerCalls).toBe(1)
    },
  )
})

it('renders and activates a real native OSC link in the main terminal', async () => {
  const root = document.createElement('div')
  root.style.cssText = 'width:480px;height:120px;background:#151515;color:#eee'
  document.body.append(root)
  cleanups.push(() => root.remove())
  const activations: string[] = []
  const terminal = await Terminal.create({
    appearance: { grid: { columns: 40, rows: 4 }, cursor: { blink: false } },
    links: {
      activateUri: (uri) => {
        activations.push(uri)
      },
    },
    runtime: { kind: 'borrowed', runtime },
  })
  cleanups.push(() => terminal.dispose())
  await terminal.open(root)
  terminal.write(
    'OSC 8: \u001b]8;;https://native.test\u0007Native link label\u001b]8;;\u0007\r\nBuilt-in URL: https://text.test',
  )
  await expect.poll(() => terminal.visibleLines()[0]?.startsWith('OSC 8:')).toBe(true)
  await expect(terminal.focusNextLink()).resolves.toBe(true)
  const overlay = root.querySelector<HTMLElement>('[role="link"]')!
  expect(overlay.getAttribute('aria-label')).toBe('Native link label')
  overlay.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  await expect.poll(() => activations).toEqual(['https://native.test'])
  await saveScreenshot('links-real-terminal.png')
})

it.each(['link-free', 'late-link'] as const)(
  'uses one projected discovery batch from the DOM controller for %s',
  async (kind) => {
    let batches = 0
    let hoverRequests = 0
    const view = await harness((session, getProjection) => {
      const terminal = Reflect.get(session, 'terminal') as GhosttyTerminal
      const source: NativeLinkSnapshotSource = {
        get revision() {
          return session.revision
        },
        get grid() {
          return session.grid
        },
        renderState: session.renderState,
        linkAt: (column, row) => terminal.linkAt({ x: column, y: row, tag: 'viewport' }),
      }
      const host = createProjectedLinkSession({
        getProjection,
        resolveLinkSnapshot: async (request) => {
          hoverRequests += 1
          return captureNativeLinkSnapshot(source, request, getProjection)
        },
        resolveLinkDiscovery: async (request) => {
          batches += 1
          return captureNativeLinkDiscovery(source, request, getProjection)
        },
      })
      cleanups.push(() => host.dispose())
      if (kind === 'late-link')
        host.registerLinkProvider({
          provideLinks: (_line, row) => {
            if (row !== 1) return []
            return [{ range: { start: 29, end: 29 }, text: 'last cell', activate: () => {} }]
          },
        })
      return host
    })
    await expect(view.controller.focusNextLink()).resolves.toBe(kind === 'late-link')
    expect(batches).toBe(1)
    expect(hoverRequests).toBe(0)
    if (kind === 'late-link')
      expect(view.root.querySelector('[role="link"]')?.getAttribute('aria-label')).toBe('last cell')
  },
)

it('normalizes each main-entry discovery row once and retires it after the operation', async () => {
  const view = await harness()
  const seen = new Map<number, Set<LinkLineSnapshot>>()
  let calls = 0
  view.session.registerLinkProvider({
    provideLinks: (line, row) => {
      calls += 1
      const snapshots = seen.get(row) ?? new Set<LinkLineSnapshot>()
      snapshots.add(line)
      seen.set(row, snapshots)
      return []
    },
  })
  await expect(view.controller.focusNextLink()).resolves.toBe(false)
  expect(calls).toBe(2)
  expect(Array.from(seen.values(), (snapshots) => snapshots.size)).toEqual([1, 1])
  await expect(view.controller.focusNextLink()).resolves.toBe(false)
  expect(calls).toBe(4)
  expect(Array.from(seen.values(), (snapshots) => snapshots.size)).toEqual([2, 2])
})
