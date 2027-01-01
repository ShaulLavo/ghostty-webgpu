import { displayedFrameListener } from '../../render/shared/displayed-frame.js'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { commands, userEvent } from 'vitest/browser'
import {
  DomTerminalRenderer as PackagedDomRenderer,
  Terminal as PackagedTerminal,
  type TerminalApi,
} from '../../../dist/index.js'
import { Terminal as PackagedWorkerTerminal } from '../../../dist/worker/index.js'
import { GhosttyRuntime } from '../../core/runtime.js'
import type { RendererTheme } from '../../render/shared/instances/types.js'
import type {
  RendererFrameSnapshot,
  RendererGridSize,
  WebGpuTerminalRendererOptions,
} from '../../render/shared/types.js'
import { TerminalSession } from '../../term/session.js'
import { restoreRendererNavigator, stubRendererNavigator } from '../../render/tests/navigator.js'
import { requireWorkerWebGl } from '../../render/tests/worker-webgl-capability.js'
import type { TerminalFittedFont, TerminalKeyInput } from '../../term/types.js'
import { testFontUrl } from '../../tests/fonts.js'
import { createTerminalElements } from '../elements.js'
import { createDomInputController } from '../input.js'
import {
  createTerminalPointerController,
  type CommittedPointerLayout,
  type TerminalPointerSession,
} from '../pointer.js'
import { createTerminalSelectionController } from '../selection.js'
import { createGhosttyWebGpuTerminalFromSession, Terminal } from '../terminal.js'
import type {
  GhosttyWebGpuRenderer,
  GhosttyWebGpuRendererFactory,
  GhosttyWebGpuTerminalOptions,
} from '../types.js'
import { deferred } from '../../tests/deferred.js'
import { emptied } from './input-fixture.js'

declare module 'vitest/internal/browser' {
  interface BrowserCommands {
    insertText: (text: string) => Promise<void>
  }
}

const decoder = new TextDecoder()

async function afterBatchedOutput<T>(
  terminal: TerminalApi,
  data: string,
  input: () => T | Promise<T>,
): Promise<T> {
  // Consume the eager first write after input so the mode change takes the queued path.
  const first = terminal.writeBatched('')
  const queued = terminal.writeBatched(data)
  const [result] = await Promise.all([input(), first, queued])
  return result
}

class RecordingRenderer implements GhosttyWebGpuRenderer {
  atlasClearCount = 0
  cursorBlink: boolean[] = []
  disposeCount = 0
  documentVisible: boolean[] = []
  focused: boolean[] = []
  fonts: TerminalFittedFont[] = []
  readonly hasPendingFrame = false
  readonly hasPendingTimer = false
  notifications: string[] = []
  onResize?: () => void
  resizes: RendererGridSize[] = []
  themes: Partial<RendererTheme>[] = []

  clearTextureAtlas(): void {
    this.atlasClearCount += 1
  }

  dispose(): void {
    this.disposeCount += 1
  }

  notifyScroll(): void {
    this.notifications.push('scroll')
  }

  notifySelectionChange(): void {
    this.notifications.push('selection')
  }

  notifyWrite(): void {
    this.notifications.push('write')
  }

  refreshRows(startRow: number, endRow: number): void {
    this.notifications.push(`refresh:${startRow}:${endRow}`)
  }

  resize(grid: RendererGridSize): void {
    this.onResize?.()
    this.resizes.push({ ...grid })
    this.notifications.push('resize')
  }

  schedule(): void {
    this.notifications.push('schedule')
  }

  setCursorBlinkEnabled(enabled: boolean): void {
    this.cursorBlink.push(enabled)
  }

  setDocumentVisible(visible: boolean): void {
    this.documentVisible.push(visible)
  }

  setFocused(focused: boolean): void {
    this.focused.push(focused)
  }

  setFont(font: TerminalFittedFont): void {
    this.fonts.push(font)
  }

  setTheme(theme: Partial<RendererTheme>): void {
    this.themes.push(theme)
  }
}

interface RendererRecording {
  options?: WebGpuTerminalRendererOptions
  renderer?: RecordingRenderer
}

function recordingRendererFactory(recording: RendererRecording): GhosttyWebGpuRendererFactory {
  return async (options) => {
    const renderer = new RecordingRenderer()
    recording.options = options
    recording.renderer = renderer
    return renderer
  }
}

function createHost(width = 360, height = 180): HTMLDivElement {
  const host = document.createElement('div')
  host.style.height = `${height}px`
  host.style.width = `${width}px`
  document.body.append(host)
  return host
}

function keyboardEvent(
  type: 'keydown' | 'keyup',
  init: KeyboardEventInit,
  states?: Readonly<Record<string, boolean>>,
): KeyboardEvent {
  const event = new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init })
  if (!states) return event
  const fallback = event.getModifierState.bind(event)
  Object.defineProperty(event, 'getModifierState', {
    value: (key: string) => (key in states ? states[key] : fallback(key)),
  })
  return event
}

function dispatchKey(
  target: HTMLTextAreaElement,
  type: 'keydown' | 'keyup',
  init: KeyboardEventInit,
  states?: Readonly<Record<string, boolean>>,
): KeyboardEvent {
  const event = keyboardEvent(type, init, states)
  target.dispatchEvent(event)
  return event
}

function dispatchInput(
  target: HTMLTextAreaElement,
  value: string,
  init: InputEventInit,
): InputEvent {
  target.value = value
  const event = new InputEvent('input', { bubbles: true, ...init })
  target.dispatchEvent(event)
  return event
}

function dispatchComposition(target: HTMLTextAreaElement, type: string, data = ''): void {
  target.dispatchEvent(new CompositionEvent(type, { bubbles: true, data }))
}

async function animationFrames(count = 2): Promise<void> {
  for (let index = 0; index < count; index += 1) {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
  }
}

async function settleRenderer(terminal: Terminal): Promise<void> {
  for (let attempt = 0; attempt < 12; attempt += 1) {
    await animationFrames(1)
    if (!terminal.hasPendingFrame && !terminal.hasPendingTimer) return
  }
  throw new Error('Renderer did not settle')
}

function decodedOutput(output: readonly Uint8Array[]): string[] {
  return output.map((bytes) => decoder.decode(bytes))
}

function cursorFrame(x: number, y: number): RendererFrameSnapshot {
  return Object.freeze({
    cursor: Object.freeze({
      blinking: false,
      passwordInput: false,
      style: 'block' as const,
      viewport: Object.freeze({ wideTail: false, x, y }),
      visible: true,
    }),
    rows: Object.freeze([]),
  })
}

describe('Terminal DOM host', () => {
  let runtime: GhosttyRuntime
  const hosts: HTMLElement[] = []
  const terminals: Terminal[] = []

  beforeAll(async () => {
    runtime = await GhosttyRuntime.create()
  })

  afterEach(() => {
    for (const terminal of terminals.splice(0)) terminal.dispose()
    for (const host of hosts.splice(0)) host.remove()
    restoreRendererNavigator()
  })

  afterAll(() => {
    runtime.dispose()
  })

  function trackedHost(width = 360, height = 180): HTMLDivElement {
    const host = createHost(width, height)
    hosts.push(host)
    return host
  }

  async function withPackagedInput(
    mode: 'main' | 'worker',
    run: (terminal: TerminalApi) => Promise<void>,
  ): Promise<void> {
    if (mode === 'worker') await requireWorkerWebGl()
    const terminal =
      mode === 'main'
        ? await PackagedTerminal.create({
            keyboard: false,
            rendererFactory: PackagedDomRenderer.create,
          })
        : await PackagedWorkerTerminal.create({
            backend: 'webgl',
            fonts: [{ family: 'InputTest', source: { url: testFontUrl } }],
            keyboard: false,
          })
    try {
      await terminal.open(trackedHost())
      await run(terminal)
    } finally {
      await terminal.dispose()
    }
  }

  async function trackedTerminal(options: GhosttyWebGpuTerminalOptions = {}): Promise<Terminal> {
    const terminal = await Terminal.create({
      ...options,
      runtime: { kind: 'borrowed', runtime },
    })
    terminals.push(terminal)
    return terminal
  }

  it('keeps an unsupported custom renderer live without clearing its surface', async () => {
    const recording: RendererRecording = {}
    const terminal = await trackedTerminal({ rendererFactory: recordingRendererFactory(recording) })
    await terminal.open(trackedHost())
    const canvas = terminal.canvas!
    const dimensions = [canvas.width, canvas.height]
    expect(terminal.releaseSurface()).toBe('live')
    expect(terminal.prepareSurface()).toBe('cancelled')
    terminal.write('still live')
    expect(recording.renderer?.notifications).toContain('write')
    expect(recording.renderer?.documentVisible.at(-1)).toBe(true)
    expect([canvas.width, canvas.height]).toEqual(dimensions)
  })

  it('projects constructor cursor text before the first renderer opens', async () => {
    const seed = await TerminalSession.create<Event>({ runtime: { kind: 'borrowed', runtime } })
    const cursorText = { b: 30, g: 20, r: 10 }
    const theme = { ...seed.appearance.theme, cursorText }
    seed.dispose()
    const recording: RendererRecording = {}
    const terminal = await trackedTerminal({
      appearance: {
        cursor: { blink: true, style: 'block' },
        font: { boldWeight: 800 },
        theme,
      },
      rendererFactory: recordingRendererFactory(recording),
    })

    expect(terminal.appearance.rendererTheme.cursorText).toEqual(cursorText)
    await terminal.open(trackedHost())

    expect(recording.options?.cursorBlink).toBe(true)
    expect(recording.options?.font.settings.boldWeight).toBe(800)
    expect(recording.options?.theme?.cursorText).toEqual(cursorText)
  })

  it('commits one public appearance mutation without recreating owned layers', async () => {
    const session = await TerminalSession.create<Event>({ runtime: { kind: 'borrowed', runtime } })
    const runtimeIdentity = session.runtime
    const renderStateIdentity = session.renderState
    const recording: RendererRecording = {}
    let rendererCreations = 0
    const terminal = createGhosttyWebGpuTerminalFromSession(session, {
      autoFit: false,
      rendererFactory: async (options, signal) => {
        rendererCreations += 1
        return recordingRendererFactory(recording)(options, signal)
      },
    })
    terminals.push(terminal)
    await terminal.open(trackedHost())
    const revision = session.revision
    const appearances: unknown[] = []
    terminal.on('appearance', (appearance) => appearances.push(appearance))
    const cursorText = { b: 60, g: 50, r: 40 }
    const theme = {
      ...terminal.appearance.theme,
      cursorText,
      foreground: { b: 90, g: 80, r: 70 },
    }

    expect(
      terminal.setAppearance({
        colorScheme: 'light',
        cursor: { blink: true, style: 'bar' },
        font: { boldWeight: 800 },
        theme,
      }),
    ).toEqual({ revision: revision + 1 })

    expect(appearances).toHaveLength(1)
    expect(session.revision).toBe(revision + 1)
    expect(session.runtime).toBe(runtimeIdentity)
    expect(session.renderState).toBe(renderStateIdentity)
    expect(rendererCreations).toBe(1)
    expect(recording.renderer?.cursorBlink.at(-1)).toBe(true)
    expect(recording.renderer?.fonts.at(-1)?.settings.boldWeight).toBe(800)
    expect(recording.renderer?.themes.at(-1)?.cursorText).toEqual(cursorText)
  })

  it('opens a real WebGPU renderer, preserves the host, and leaves idle cleanup empty', async () => {
    const host = trackedHost()
    host.dataset.owner = 'caller'
    host.style.border = '1px solid transparent'
    const existing = document.createElement('span')
    existing.textContent = 'keep'
    host.append(existing)
    const terminal = await trackedTerminal({ appearance: { cursor: { blink: false } } })

    await terminal.open(host)
    await settleRenderer(terminal)

    expect(terminal.lifecycle).toBe('open')
    expect(terminal.canvas?.width).toBeGreaterThan(0)
    expect(terminal.canvas?.height).toBeGreaterThan(0)
    expect(terminal.hasPendingFrame).toBe(false)
    expect(terminal.hasPendingTimer).toBe(false)
    expect(host.dataset.owner).toBe('caller')
    expect(host.style.border).toContain('1px')

    terminal.dispose()
    expect(terminal.lifecycle).toBe('disposed')
    expect(Array.from(host.children)).toEqual([existing])
    expect(() => runtime.ensureActive()).not.toThrow()
    await expect(terminal.open(host)).rejects.toThrow('cannot open')
  })

  it('unwinds renderer failures and disposes a renderer that resolves after cancellation', async () => {
    const failedHost = trackedHost()
    const failed = await trackedTerminal({
      rendererFactory: async () => {
        throw new Error('renderer failed')
      },
    })

    await expect(failed.open(failedHost)).rejects.toThrow('renderer failed')
    expect(failed.lifecycle).toBe('disposed')
    expect(failedHost.querySelector('.ghostty-webgpu')).toBeNull()

    const pendingHost = trackedHost()
    const pendingRenderer = new RecordingRenderer()
    const creation = deferred<GhosttyWebGpuRenderer>()
    const pending = await trackedTerminal({ rendererFactory: () => creation.promise })
    const opening = pending.open(pendingHost)
    await Promise.resolve()
    pending.dispose()
    creation.resolve(pendingRenderer)

    await expect(opening).rejects.toMatchObject({ name: 'AbortError' })
    expect(pendingRenderer.disposeCount).toBe(1)
    expect(pendingHost.querySelector('.ghostty-webgpu')).toBeNull()
    expect(() => runtime.ensureActive()).not.toThrow()
  })

  it('reconciles appearance and grid changes made while renderer creation is pending', async () => {
    const host = trackedHost(320, 140)
    const elements = createTerminalElements(host)
    const session = await TerminalSession.create<Event>({
      appearance: { grid: { columns: 17, rows: 6 } },
      runtime: { kind: 'borrowed', runtime },
    })
    const creation = deferred<GhosttyWebGpuRenderer>()
    let initialOptions: WebGpuTerminalRendererOptions | undefined
    const terminal = createGhosttyWebGpuTerminalFromSession(session, {
      autoFit: false,
      elements,
      rendererFactory: (options) => {
        initialOptions = options
        return creation.promise
      },
    })
    terminals.push(terminal)

    const opening = terminal.open(host)
    await Promise.resolve()
    const theme = session.appearance.theme
    session.setFont({ family: 'serif', lineHeight: 1.2, size: 19 })
    session.setCursor({ blink: true })
    session.setTheme({ ...theme, background: { b: 3, g: 2, r: 1 } })
    session.resize({ columns: 23, rows: 7 })

    const renderer = new RecordingRenderer()
    creation.resolve(renderer)
    await opening

    expect(initialOptions?.font.settings.size).not.toBe(19)
    expect(renderer.fonts.at(-1)?.settings).toMatchObject({
      family: 'serif',
      lineHeight: 1.2,
      size: 19,
    })
    expect(renderer.cursorBlink.at(-1)).toBe(true)
    expect(renderer.themes.at(-1)?.background).toEqual({ b: 3, g: 2, r: 1 })
    expect(renderer.resizes.at(-1)).toEqual({ columns: 23, rows: 7 })
    expect(session.grid).toMatchObject({ columns: 23, rows: 7 })
  })

  it('only follows the cursor for input positioning while focused or composing', async () => {
    const recording: RendererRecording = {}
    const terminal = await trackedTerminal({
      rendererFactory: recordingRendererFactory(recording),
    })
    await terminal.open(trackedHost())
    await settleRenderer(terminal)
    const textarea = terminal.textarea!
    const composition = terminal.element!.querySelector<HTMLDivElement>(
      '.ghostty-webgpu-composition',
    )!
    const mutations: MutationRecord[] = []
    const observer = new MutationObserver((records) => mutations.push(...records))
    observer.observe(textarea, { attributes: true, attributeFilter: ['style'] })
    observer.observe(composition, { attributes: true, attributeFilter: ['style'] })

    const initialPosition = { left: textarea.style.left, top: textarea.style.top }
    const frame = displayedFrameListener(recording.options!)!
    for (let index = 1; index <= 12; index += 1) frame(cursorFrame(index, index))
    await animationFrames(1)
    expect({ left: textarea.style.left, top: textarea.style.top }).toEqual(initialPosition)
    expect(mutations).toHaveLength(0)

    terminal.focus()
    frame(cursorFrame(4, 2))
    await animationFrames(1)
    expect(textarea.style.left).not.toBe(initialPosition.left)
    expect(textarea.style.top).not.toBe(initialPosition.top)

    terminal.blur()
    textarea.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    frame(cursorFrame(8, 3))
    await animationFrames(1)
    expect(composition.style.left).toBe(textarea.style.left)
    expect(composition.style.top).toBe(textarea.style.top)
    textarea.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
    observer.disconnect()
  })

  it('cancels compatibility mouse focus changes on the terminal surface only', async () => {
    const terminal = await trackedTerminal({
      rendererFactory: recordingRendererFactory({}),
    })
    await terminal.open(trackedHost())
    terminal.focus()
    const canvas = terminal.canvas!
    const root = terminal.element!
    const mouseDown = () => new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    const compatibilityMouse = mouseDown()

    expect(canvas.dispatchEvent(compatibilityMouse)).toBe(false)
    expect(compatibilityMouse.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(terminal.textarea)

    const rootMouse = mouseDown()
    expect(root.dispatchEvent(rootMouse)).toBe(false)
    expect(rootMouse.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(terminal.textarea)

    const inputMouse = mouseDown()
    expect(terminal.textarea!.dispatchEvent(inputMouse)).toBe(true)
    expect(inputMouse.defaultPrevented).toBe(false)

    const childButton = document.createElement('button')
    root.append(childButton)
    const childMouse = mouseDown()
    expect(childButton.dispatchEvent(childMouse)).toBe(true)
    expect(childMouse.defaultPrevented).toBe(false)

    terminal.dispose()
    expect(canvas.dispatchEvent(mouseDown())).toBe(true)
    expect(root.dispatchEvent(mouseDown())).toBe(true)
  })

  it('gates root-strip focus and touch taps through allowPointerEvent and capture loss', async () => {
    const host = trackedHost(320, 140)
    const session = await TerminalSession.create<Event>({
      appearance: { grid: { columns: 17, rows: 4 } },
      runtime: { kind: 'borrowed', runtime },
    })
    let allowPointer = false
    const terminal = createGhosttyWebGpuTerminalFromSession(session, {
      autoFit: false,
      pointerHooks: { allowPointerEvent: () => allowPointer },
      rendererFactory: recordingRendererFactory({}),
    })
    terminals.push(terminal)
    await terminal.open(host)

    const root = terminal.element!
    const point = {
      bubbles: true,
      cancelable: true,
      clientX: root.getBoundingClientRect().left + 12,
      clientY: root.getBoundingClientRect().bottom - 4,
      pointerId: 1,
    }
    const dispatchRootPointer = (
      type: string,
      pointerType: 'mouse' | 'pen' | 'touch',
      extra: PointerEventInit = {},
    ) => {
      const event = new PointerEvent(type, {
        ...point,
        pointerType,
        isPrimary: true,
        buttons: type === 'pointerup' || type === 'pointercancel' ? 0 : 1,
        ...extra,
      })
      root.dispatchEvent(event)
      return event
    }

    dispatchRootPointer('pointerdown', 'mouse')
    expect(document.activeElement).not.toBe(terminal.textarea)
    dispatchRootPointer('pointerdown', 'touch')
    dispatchRootPointer('pointerup', 'touch')
    expect(document.activeElement).not.toBe(terminal.textarea)

    allowPointer = true
    dispatchRootPointer('pointerdown', 'pen')
    expect(document.activeElement).toBe(terminal.textarea)

    terminal.blur()
    dispatchRootPointer('pointerdown', 'touch')
    expect(document.activeElement).not.toBe(terminal.textarea)
    allowPointer = false
    dispatchRootPointer('pointerup', 'touch')
    expect(document.activeElement).not.toBe(terminal.textarea)

    allowPointer = true
    dispatchRootPointer('pointerdown', 'touch')
    root.dispatchEvent(new PointerEvent('lostpointercapture', { pointerId: 1 }))
    dispatchRootPointer('pointerup', 'touch')
    expect(document.activeElement).not.toBe(terminal.textarea)

    dispatchRootPointer('pointerdown', 'touch')
    dispatchRootPointer('pointerup', 'touch')
    expect(document.activeElement).toBe(terminal.textarea)
  })

  it('routes root touch gestures through pointer capture on root without mouse reporting', async () => {
    const host = trackedHost(320, 140)
    const canvas = document.createElement('canvas')
    canvas.style.cssText = 'display:block;width:160px;height:60px'
    host.append(canvas)
    const captured = new Set<number>()
    Object.defineProperties(host, {
      hasPointerCapture: { configurable: true, value: (id: number) => captured.has(id) },
      releasePointerCapture: { configurable: true, value: (id: number) => captured.delete(id) },
      setPointerCapture: { configurable: true, value: (id: number) => captured.add(id) },
    })
    const layout: CommittedPointerLayout = Object.freeze({
      canvas,
      grid: Object.freeze({ cellHeight: 20, cellWidth: 10, columns: 16, pixelRatio: 1, rows: 3 }),
      physical: Object.freeze({
        deviceCellHeight: 20,
        deviceCellWidth: 10,
        paddingBottom: 0,
        paddingLeft: 0,
        paddingRight: 0,
        paddingTop: 0,
        screenHeight: 60,
        screenWidth: 160,
      }),
    })
    const session = await TerminalSession.create<Event>({
      appearance: { grid: layout.grid },
      runtime: { kind: 'borrowed', runtime },
    })
    const data: string[] = []
    session.on('data', ({ bytes }) => data.push(decoder.decode(bytes)))
    session.write('\u001b[?1000h\u001b[?1006h')
    const selection = createTerminalSelectionController({ session, view: window })
    let taps = 0
    let allowed = true
    const pointer = createTerminalPointerController({
      allowEvent: () => allowed,
      canvas,
      getLayout: () => layout,
      onTouchTap: () => {
        taps += 1
        return undefined
      },
      root: host,
      selection,
      session: {
        mouse: (input) => session.mouse(input),
        mouseTracking: () => session.mouseTracking,
        resetMouseTracking: () => session.resetMouseTracking(),
        scrollWheel: (delta) => session.scrollWheel(delta),
      } satisfies TerminalPointerSession,
    })
    try {
      const touchEvent = (type: string, x: number, y: number) =>
        new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          pointerId: 1,
          pointerType: 'touch',
          isPrimary: true,
          buttons: type === 'pointerup' || type === 'pointercancel' ? 0 : 1,
          clientX: x,
          clientY: y,
        })

      pointer.handleRootTouchDown(touchEvent('pointerdown', 10, 80))
      expect(pointer.owner).toBe('touch')
      expect(captured.has(1)).toBe(true)
      expect(taps).toBe(0)

      pointer.handleRootTouchUp(touchEvent('pointerup', 12, 81))
      expect(pointer.owner).toBe('none')
      expect(captured.size).toBe(0)
      expect(taps).toBe(1)
      expect(data).toEqual([])

      pointer.handleRootTouchDown(touchEvent('pointerdown', 10, 80))
      pointer.handleRootTouchMove(touchEvent('pointermove', 30, 80))
      pointer.handleRootTouchUp(touchEvent('pointerup', 10, 80))
      expect(taps).toBe(1)

      pointer.handleRootTouchDown(touchEvent('pointerdown', 10, 80))
      pointer.cancelRootTouch(1)
      expect(pointer.owner).toBe('none')
      expect(captured.size).toBe(0)
      pointer.handleRootTouchUp(touchEvent('pointerup', 10, 80))
      expect(taps).toBe(1)

      pointer.handleRootTouchDown(touchEvent('pointerdown', 10, 80))
      allowed = false
      pointer.handleRootTouchUp(touchEvent('pointerup', 10, 80))
      expect(pointer.owner).toBe('none')
      expect(taps).toBe(1)
    } finally {
      pointer.dispose()
      session.dispose()
    }
  })

  it('adopts a synchronous DOM shell and keeps fixed-grid geometry current without auto-fit', async () => {
    const host = trackedHost(320, 140)
    const elements = createTerminalElements(host)
    elements.textarea.focus({ preventScroll: true })
    const session = await TerminalSession.create<Event>({
      appearance: { grid: { columns: 17, rows: 6 } },
      runtime: { kind: 'borrowed', runtime },
    })
    const recording: RendererRecording = {}
    const inputOrder: string[] = []
    let wheelAllowed = false
    let wheelCalls = 0
    let wheelFailure: Error | undefined
    const terminal = createGhosttyWebGpuTerminalFromSession(session, {
      autoFit: false,
      elements,
      inputHooks: {
        beforeUserInput: () => inputOrder.push('before'),
        onKey: (_event, data) => inputOrder.push(`key:${decoder.decode(data)}`),
      },
      pointerHooks: {
        customWheelEvent: () => {
          wheelCalls += 1
          if (wheelFailure) throw wheelFailure
          return wheelAllowed
        },
      },
      rendererFactory: recordingRendererFactory(recording),
    })
    terminals.push(terminal)

    expect(terminal.element).toBe(elements.root)
    expect(terminal.canvas).toBe(elements.canvas)
    expect(terminal.textarea).toBe(elements.textarea)
    await terminal.open(host)
    expect(terminal.element).toBe(elements.root)
    expect(host.querySelectorAll('.ghostty-webgpu')).toHaveLength(1)
    elements.textarea.dispatchEvent(new FocusEvent('focus'))
    expect(recording.renderer!.focused).toEqual([true])
    expect(session.grid).toMatchObject({ columns: 17, rows: 6 })
    expect(session.grid.cellWidth).toBe(recording.options?.font.cssCellWidth)
    expect(session.grid.cellHeight).toBe(recording.options?.font.cssCellHeight)

    terminal.onData(({ bytes: data }) => inputOrder.push(`data:${decoder.decode(data)}`))
    dispatchKey(elements.textarea, 'keydown', { code: 'KeyA', key: 'a' })
    expect(inputOrder).toEqual(['before', 'key:a', 'data:a'])

    const resizeCount = recording.renderer!.resizes.length
    host.style.width = '640px'
    await animationFrames(2)
    expect(session.grid).toMatchObject({ columns: 17, rows: 6 })
    expect(recording.renderer!.resizes).toHaveLength(resizeCount)

    terminal.setFont({ family: 'serif', lineHeight: 1.2, size: 19 })
    expect(session.grid).toMatchObject({ columns: 17, rows: 6 })
    expect(recording.renderer!.fonts.at(-1)?.settings).toMatchObject({
      family: 'serif',
      lineHeight: 1.2,
      size: 19,
    })
    expect(session.grid.cellWidth).toBe(recording.renderer!.fonts.at(-1)?.cssCellWidth)

    terminal.refresh(1, 3)
    terminal.clearTextureAtlas()
    expect(recording.renderer!.notifications).toContain('refresh:1:3')
    expect(recording.renderer!.atlasClearCount).toBe(1)

    const refusedWheel = new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      deltaY: session.grid.cellHeight,
    })
    elements.canvas.dispatchEvent(refusedWheel)
    expect(refusedWheel.defaultPrevented).toBe(false)
    expect(wheelCalls).toBe(1)

    displayedFrameListener(recording.options!)?.(cursorFrame(0, 0))
    wheelAllowed = true
    elements.canvas.dispatchEvent(refusedWheel)
    expect(refusedWheel.defaultPrevented).toBe(true)
    expect(wheelCalls).toBe(2)
    wheelAllowed = false

    session.write('one\r\ntwo\r\nthree\r\nfour\r\nfive\r\nsix\r\nseven\r\neight')
    const scrollbar = elements.root.querySelector<HTMLElement>('[role="scrollbar"]')
    const initialOffset = session.scrollbar.offset
    expect(scrollbar).not.toBeNull()
    expect(initialOffset).toBeGreaterThan(0)
    const refusedScrollbarWheel = new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      deltaY: -session.grid.cellHeight,
    })
    scrollbar!.dispatchEvent(refusedScrollbarWheel)
    expect(refusedScrollbarWheel.defaultPrevented).toBe(false)
    expect(session.scrollbar.offset).toBe(initialOffset)
    expect(wheelCalls).toBe(3)

    wheelAllowed = true
    const acceptedWheel = new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      deltaY: session.grid.cellHeight,
    })
    elements.canvas.dispatchEvent(acceptedWheel)
    expect(acceptedWheel.defaultPrevented).toBe(true)
    expect(wheelCalls).toBe(4)

    const wheelErrors: unknown[] = []
    const terminalErrors: unknown[] = []
    const handleWheelError = (event: ErrorEvent): void => {
      wheelErrors.push(event.error)
      event.preventDefault()
    }
    terminal.on('error', (event) => terminalErrors.push(event))
    wheelFailure = new Error('custom wheel failed')
    const thrownWheel = new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      deltaY: session.grid.cellHeight,
    })
    window.addEventListener('error', handleWheelError)
    elements.canvas.dispatchEvent(thrownWheel)
    window.removeEventListener('error', handleWheelError)
    expect(wheelErrors).toEqual([wheelFailure])
    expect(terminalErrors).toEqual([])
    expect(thrownWheel.defaultPrevented).toBe(false)
    expect(wheelCalls).toBe(5)

    wheelFailure = undefined
    elements.canvas.dispatchEvent(thrownWheel)
    expect(thrownWheel.defaultPrevented).toBe(true)
    expect(wheelCalls).toBe(6)

    terminal.dispose()
    expect(elements.root.isConnected).toBe(false)
    expect(() => session.grid).toThrow('disposed')
  })

  it('routes printable and Kitty press, repeat, and release keys through real wasm', async () => {
    const recording: RendererRecording = {}
    const terminal = await trackedTerminal({ rendererFactory: recordingRendererFactory(recording) })
    const manualPress: TerminalKeyInput = Object.freeze({
      action: 'press',
      code: 'KeyA',
      composing: false,
      text: 'a',
    })
    expect(() => terminal.key(manualPress)).toThrow('not open')
    await terminal.open(trackedHost())
    const textarea = terminal.textarea!
    const output: Uint8Array[] = []
    terminal.onData(({ bytes }) => output.push(bytes))

    const plain = dispatchKey(textarea, 'keydown', { code: 'KeyA', key: 'a' })
    expect(plain.defaultPrevented).toBe(true)
    expect(decodedOutput(output)).toEqual(['a'])

    output.length = 0
    terminal.write('\u001b[>11u')
    const press = dispatchKey(textarea, 'keydown', { code: 'KeyA', key: 'a' })
    const repeat = dispatchKey(textarea, 'keydown', { code: 'KeyA', key: 'a', repeat: true })
    const release = dispatchKey(textarea, 'keyup', { code: 'KeyA', key: 'a' })

    expect([press.defaultPrevented, repeat.defaultPrevented, release.defaultPrevented]).toEqual([
      true,
      true,
      true,
    ])
    expect(decodedOutput(output)).toEqual(['\u001b[97u', '\u001b[97;1:2u', '\u001b[97;1:3u'])
    expect(recording.renderer?.notifications).toContain('write')

    const expected = output.map((bytes) => bytes.slice())
    output.length = 0
    const manualInputs: readonly TerminalKeyInput[] = Object.freeze([
      manualPress,
      Object.freeze({ ...manualPress, action: 'repeat' }),
      Object.freeze({ ...manualPress, action: 'release' }),
    ])
    const returned = manualInputs.map((input) => terminal.key(input))
    expect(returned).toEqual(expected)
    expect(output).toEqual(expected)

    terminal.dispose()
    expect(() => terminal.key(manualPress)).toThrow('disposed')
  })

  it('tracks modifier sides, locks, AltGraph consumption, and unknown-code fallback', () => {
    const textarea = document.createElement('textarea')
    document.body.append(textarea)
    hosts.push(textarea)
    const keys: TerminalKeyInput[] = []
    const abort = new AbortController()
    const session = {
      getSelection: () => undefined,
      key: (input: TerminalKeyInput) => {
        keys.push(input)
        return new Uint8Array()
      },
      paste: () => new Uint8Array(),
      selectionCoordinates: () => undefined,
      sendInput: () => new Uint8Array(),
      setFocused: () => new Uint8Array(),
    }
    const controller = createDomInputController({
      onError: (cause) => {
        throw cause
      },
      platform: 'linux',
      session,
      signal: abort.signal,
      textarea,
    })

    dispatchKey(textarea, 'keydown', { code: 'ControlRight', ctrlKey: true, key: 'Control' })
    dispatchKey(textarea, 'keydown', { code: 'KeyC', ctrlKey: true, key: 'c' })
    expect(keys.at(-1)?.modifiers?.control).toBe('right')

    dispatchKey(textarea, 'keydown', { code: 'ControlLeft', ctrlKey: true, key: 'Control' })
    dispatchKey(textarea, 'keydown', { code: 'KeyC', ctrlKey: true, key: 'c' })
    expect(keys.at(-1)?.modifiers?.control).toBe('unknown')

    controller.resetTransientState()
    dispatchKey(textarea, 'keydown', { code: 'ControlLeft', ctrlKey: true, key: 'Control' })
    dispatchKey(textarea, 'keydown', { altKey: true, code: 'AltRight', ctrlKey: true, key: 'Alt' })
    dispatchKey(
      textarea,
      'keydown',
      { altKey: true, code: 'KeyQ', ctrlKey: true, key: '@' },
      { Alt: true, AltGraph: true, Control: true },
    )
    expect(keys.at(-1)?.consumedModifiers).toMatchObject({ alt: 'right', control: 'left' })

    dispatchKey(textarea, 'keydown', { code: 'KeyA', key: 'A' }, { CapsLock: true })
    expect(keys.at(-1)).toMatchObject({
      code: 'KeyA',
      consumedModifiers: { capsLock: true },
      modifiers: { capsLock: true },
    })
    dispatchKey(textarea, 'keydown', { code: 'Numpad1', key: '1' }, { NumLock: true })
    expect(keys.at(-1)?.consumedModifiers).toMatchObject({ numLock: true })

    for (const code of ['IntlYen', 'F24', 'NumpadMemorySubtract', 'AudioVolumeUp']) {
      dispatchKey(textarea, 'keydown', { code, key: code })
    }
    expect(keys.slice(-4).map((key) => key.code)).toEqual([
      'IntlYen',
      'F24',
      'NumpadMemorySubtract',
      'AudioVolumeUp',
    ])

    const beforeUnknown = keys.length
    const unknown = dispatchKey(textarea, 'keydown', { code: 'FutureVendorKey', key: 'x' })
    expect(keys).toHaveLength(beforeUnknown)
    expect(unknown.defaultPrevented).toBe(false)
    controller.dispose()
  })

  it('drops hidden macOS host chords without breaking terminal-owned Command lifecycles', () => {
    const host = document.createElement('div')
    const textarea = document.createElement('textarea')
    host.append(textarea)
    document.body.append(host)
    hosts.push(host)
    const bubbled: string[] = []
    host.addEventListener('keydown', (event) => bubbled.push(event.code))
    const keys: TerminalKeyInput[] = []
    const controller = createDomInputController({
      onError: (cause) => {
        throw cause
      },
      platform: 'mac',
      session: {
        getSelection: () => undefined,
        key: (input) => {
          keys.push(input)
          // A key that sends nothing gets no release.
          return new Uint8Array(1)
        },
        paste: () => new Uint8Array(),
        selectionCoordinates: () => undefined,
        sendInput: () => new Uint8Array(),
      },
      signal: new AbortController().signal,
      textarea,
    })

    dispatchKey(textarea, 'keydown', { code: 'MetaLeft', key: 'Meta', metaKey: true })
    expect(keys).toEqual([])
    dispatchKey(textarea, 'keyup', { code: 'MetaLeft', key: 'Meta' })
    expect(keys).toEqual([])

    for (const [code, key] of [
      ['Tab', 'Tab'],
      ['Space', ' '],
    ] as const) {
      bubbled.length = 0
      dispatchKey(textarea, 'keydown', { code: 'MetaLeft', key: 'Meta', metaKey: true })
      const press = dispatchKey(textarea, 'keydown', { code, key, metaKey: true })
      const repeat = dispatchKey(textarea, 'keydown', { code, key, metaKey: true, repeat: true })
      const release = dispatchKey(textarea, 'keyup', { code, key, metaKey: true })
      dispatchKey(textarea, 'keyup', { code: 'MetaLeft', key: 'Meta' })

      expect(keys).toEqual([])
      expect([press.defaultPrevented, repeat.defaultPrevented, release.defaultPrevented]).toEqual([
        false,
        false,
        false,
      ])
      expect(bubbled).toEqual(['MetaLeft', code, code])
    }

    dispatchKey(textarea, 'keydown', { code: 'MetaLeft', key: 'Meta', metaKey: true })
    controller.resetTransientState()
    dispatchKey(textarea, 'keyup', { code: 'MetaLeft', key: 'Meta' })
    expect(keys).toEqual([])

    dispatchKey(textarea, 'keydown', { code: 'MetaLeft', key: 'Meta', metaKey: true })
    dispatchKey(textarea, 'keydown', { code: 'KeyS', key: 's', metaKey: true })
    dispatchKey(textarea, 'keyup', { code: 'KeyS', key: 's', metaKey: true })
    dispatchKey(textarea, 'keyup', { code: 'MetaLeft', key: 'Meta' })

    expect(keys.map((input) => [input.code, input.action])).toEqual([
      ['MetaLeft', 'press'],
      ['KeyS', 'press'],
      ['KeyS', 'release'],
      ['MetaLeft', 'release'],
    ])
    controller.dispose()
  })

  it('arbitrates synchronous claims before encoding while retaining input-disabled and onKey hooks', () => {
    const textarea = document.createElement('textarea')
    document.body.append(textarea)
    hosts.push(textarea)
    const calls: string[] = []
    const keys: TerminalKeyInput[] = []
    let disabled = false
    let claimed = true
    const controller = createDomInputController({
      claimKey: (event) => {
        calls.push(`claim:${event.type}`)
        return claimed
      },
      hooks: {
        beforeUserInput: () => calls.push('before'),
        inputDisabled: () => disabled,
        onKey: () => calls.push('onKey'),
      },
      onError: (cause) => {
        throw cause
      },
      session: {
        getSelection: () => undefined,
        selectionCoordinates: () => undefined,
        key: (input, options) => {
          keys.push(input)
          const bytes = new TextEncoder().encode(input.text)
          options?.onEncoded?.(bytes)
          return bytes
        },
        paste: () => new Uint8Array(),
        sendInput: () => new Uint8Array(),
      },
      signal: new AbortController().signal,
      textarea,
    })
    dispatchKey(textarea, 'keydown', { code: 'KeyA', key: 'a' })
    dispatchKey(textarea, 'keyup', { code: 'KeyA', key: 'a' })
    expect(keys).toEqual([])
    claimed = false
    calls.length = 0
    dispatchKey(textarea, 'keydown', { code: 'KeyB', key: 'b' })
    expect(calls).toEqual(['claim:keydown', 'before', 'onKey'])
    expect(keys).toHaveLength(1)
    disabled = true
    dispatchKey(textarea, 'keydown', { code: 'KeyC', key: 'c' })
    expect(keys).toHaveLength(1)
    controller.dispose()
  })

  it('commits CJK, emoji, dead-key, replacement, and identical IME input exactly once', async () => {
    const terminal = await trackedTerminal({ rendererFactory: recordingRendererFactory({}) })
    await terminal.open(trackedHost())
    const textarea = terminal.textarea!
    const output: Uint8Array[] = []
    terminal.onData(({ bytes }) => output.push(bytes))

    dispatchComposition(textarea, 'compositionstart')
    dispatchInput(textarea, 'に', {
      data: 'に',
      inputType: 'insertCompositionText',
      isComposing: true,
    })
    dispatchInput(textarea, '日本', {
      data: '日本',
      inputType: 'insertCompositionText',
      isComposing: true,
    })
    // Chromium emits no later non-composing input when this value is final.
    dispatchComposition(textarea, 'compositionend', '日本')
    expect(decodedOutput(output)).toEqual(['日本'])
    await emptied(textarea)

    dispatchComposition(textarea, 'compositionstart')
    dispatchInput(textarea, 'nihao', {
      data: 'nihao',
      inputType: 'insertCompositionText',
      isComposing: true,
    })
    dispatchComposition(textarea, 'compositionend', '你好')
    dispatchInput(textarea, '你好', { data: '你好', inputType: 'insertText', isComposing: false })
    await emptied(textarea)

    dispatchComposition(textarea, 'compositionstart')
    dispatchInput(textarea, '😀', { data: '😀', inputType: 'insertText', isComposing: false })
    dispatchComposition(textarea, 'compositionend', '😀')
    await emptied(textarea)

    const dead = dispatchKey(textarea, 'keydown', { code: 'Quote', key: 'Dead' })
    dispatchComposition(textarea, 'compositionstart')
    dispatchComposition(textarea, 'compositionend', 'é')
    dispatchInput(textarea, 'é', { data: 'é', inputType: 'insertText', isComposing: false })
    await emptied(textarea)

    dispatchComposition(textarea, 'compositionstart')
    dispatchInput(textarea, 'cancel', {
      data: 'cancel',
      inputType: 'insertCompositionText',
      isComposing: true,
    })
    dispatchInput(textarea, '', {
      data: null,
      inputType: 'deleteCompositionText',
      isComposing: true,
    })
    dispatchComposition(textarea, 'compositionend')
    expect(decodedOutput(output)).toEqual(['日本', '你好', '😀', 'é'])

    dispatchInput(textarea, 'replacement', {
      data: null,
      inputType: 'insertReplacementText',
      isComposing: false,
    })
    await emptied(textarea)
    dispatchInput(textarea, 'same', { data: 'same', inputType: 'insertText' })
    await emptied(textarea)
    dispatchInput(textarea, 'same', { data: 'same', inputType: 'insertText' })

    expect(dead.defaultPrevented).toBe(false)
    expect(decodedOutput(output)).toEqual([
      '日本',
      '你好',
      '😀',
      'é',
      'replacement',
      'same',
      'same',
    ])
    await emptied(textarea)
  })

  it.each([
    { name: 'no preedit input', preedit: '' },
    { name: 'changed preedit input', preedit: 'old' },
  ])('retains surrounding text until final composition input ($name)', async ({ preedit }) => {
    const terminal = await trackedTerminal({ rendererFactory: recordingRendererFactory({}) })
    await terminal.open(trackedHost())
    const textarea = terminal.textarea!
    const output: Uint8Array[] = []
    const compositions: string[] = []
    terminal.onData(({ bytes }) => output.push(bytes))
    terminal.connectInput((input) => {
      if (input.type === 'composition') compositions.push(input.text)
      return 'pass'
    })
    textarea.value = 'leftRIGHT'
    textarea.setSelectionRange(4, 4)
    dispatchComposition(textarea, 'compositionstart')
    if (preedit)
      dispatchInput(textarea, `left${preedit}RIGHT`, {
        data: preedit,
        inputType: 'insertCompositionText',
        isComposing: true,
      })
    const text = 'Ω世界🙂\nsecond'
    const expected = `left${text}RIGHT`
    textarea.dispatchEvent(
      new InputEvent('beforeinput', {
        data: text,
        inputType: 'insertCompositionText',
        isComposing: true,
      }),
    )
    textarea.value = expected
    dispatchComposition(textarea, 'compositionend', text)
    expect(output).toEqual([])
    expect(textarea.value).toBe(expected)

    textarea.dispatchEvent(
      new InputEvent('input', { data: text, inputType: 'insertCompositionText' }),
    )

    expect(compositions).toEqual([expected])
    expect(output).toEqual([new TextEncoder().encode(expected)])
    await emptied(textarea)
  })

  it.each([
    { name: 'empty', initial: '', start: 0, end: 0, expected: 'A Ω世界🙂\nsecond' },
    { name: 'selected', initial: 'replace-me', start: 0, end: 10, expected: 'A Ω世界🙂\nsecond' },
    {
      name: 'middle',
      initial: 'leftRIGHT',
      start: 4,
      end: 4,
      expected: 'leftA Ω世界🙂\nsecondRIGHT',
    },
  ])('publishes Playwright insertText once for multiline Unicode input ($name)', async (test) => {
    const terminal = await trackedTerminal({ rendererFactory: recordingRendererFactory({}) })
    await terminal.open(trackedHost())
    const textarea = terminal.textarea!
    const output: Uint8Array[] = []
    terminal.onData(({ bytes }) => output.push(bytes))
    textarea.value = test.initial
    textarea.setSelectionRange(test.start, test.end)
    textarea.focus()

    await commands.insertText('A Ω世界🙂\nsecond')

    expect(output).toEqual([new TextEncoder().encode(test.expected)])
    await emptied(textarea)
  })

  it('sends multi-line text once when the browser announces no beforeinput', async () => {
    const terminal = await trackedTerminal({ rendererFactory: recordingRendererFactory({}) })
    await terminal.open(trackedHost())
    const output: Uint8Array[] = []
    terminal.onData(({ bytes }) => output.push(bytes))
    terminal.focus()

    // Chromium fires no beforeinput for execCommand, then one input event per line and break.
    document.execCommand('insertText', false, 'one\ntwo\nthree')
    document.execCommand('insertText', false, 'four')

    expect(decodedOutput(output)).toEqual(['one\ntwo\nthree', 'four'])
    await emptied(terminal.textarea!)
  })

  it.each([null, 'one\ntwo'])(
    'sends a multi-line composition once when its commit arrives line by line (%j)',
    async (preedit) => {
      const terminal = await trackedTerminal({ rendererFactory: recordingRendererFactory({}) })
      await terminal.open(trackedHost())
      const textarea = terminal.textarea!
      const output: Uint8Array[] = []
      terminal.onData(({ bytes }) => output.push(bytes))
      const inputType = 'insertFromComposition'
      const text = 'one\ntwo'

      dispatchComposition(textarea, 'compositionstart')
      if (preedit !== null)
        dispatchInput(textarea, preedit, {
          data: preedit,
          inputType: 'insertCompositionText',
          isComposing: true,
        })
      textarea.dispatchEvent(new InputEvent('beforeinput', { data: text, inputType }))
      dispatchInput(textarea, text, { data: 'one', inputType })
      for (const fragment of [
        { data: null, inputType: 'insertParagraph' },
        { data: 'two', inputType },
      ])
        textarea.dispatchEvent(new InputEvent('input', fragment))
      dispatchComposition(textarea, 'compositionend', text)

      expect(decodedOutput(output)).toEqual([text])
      await emptied(textarea)
    },
  )

  it('types nothing when the browser undoes and redoes earlier edits', async () => {
    const terminal = await trackedTerminal({ rendererFactory: recordingRendererFactory({}) })
    await terminal.open(trackedHost())
    const textarea = terminal.textarea!
    const output: Uint8Array[] = []
    terminal.onData(({ bytes }) => output.push(bytes))
    textarea.focus()
    for (const text of ['foo', 'bar']) document.execCommand('insertText', false, text)
    for (const command of ['undo', 'undo', 'undo', 'redo', 'redo', 'redo'])
      document.execCommand(command)
    document.execCommand('insertText', false, 'new')

    expect(decodedOutput(output)).toEqual(['foo', 'bar', 'new'])
    await emptied(textarea)
  })

  it.each([
    { inputType: 'historyUndo', value: 'foofoo', expected: [] },
    { inputType: 'historyRedo', value: 'foofoo', expected: [] },
    { inputType: 'deleteByCut', value: 'left', expected: [] },
    { inputType: 'deleteByDrag', value: 'left', expected: [] },
    { inputType: 'deleteSoftLineBackward', value: 'left', expected: [] },
    { inputType: 'deleteWordBackward', value: 'left', expected: [] },
    { inputType: 'deleteContentBackward', value: 'left', expected: [] },
    { inputType: 'formatSetBlockTextDirection', value: 'left', expected: [] },
    { inputType: 'insertReplacementText', value: 'the', expected: ['the'] },
    { inputType: 'insertFromDrop', value: 'dropped', expected: ['dropped'] },
    { inputType: 'insertFromYank', value: 'yanked', expected: ['yanked'] },
  ])('sends only new text from a $inputType edit', async ({ inputType, value, expected }) => {
    const terminal = await trackedTerminal({ rendererFactory: recordingRendererFactory({}) })
    await terminal.open(trackedHost())
    const textarea = terminal.textarea!
    const output: Uint8Array[] = []
    terminal.onData(({ bytes }) => output.push(bytes))

    textarea.value = value
    textarea.dispatchEvent(new InputEvent('beforeinput', { inputType }))
    textarea.dispatchEvent(new InputEvent('input', { inputType }))

    expect(decodedOutput(output)).toEqual(expected)
    await emptied(textarea)
  })

  it.each([
    { platform: 'linux', key: ',', legacy: ',', kitty: '\x1b[57416u' },
    { platform: 'windows', key: ',', legacy: ',', kitty: '\x1b[57416u' },
    { platform: 'linux', key: '.', legacy: '.', kitty: '\x1b[57409u' },
    // Ghostty on macOS looks only at the key's position.
    { platform: 'mac', key: ',', legacy: '.', kitty: '\x1b[57409u' },
  ] as const)(
    'sends $legacy for a number pad decimal key typing $key on $platform',
    async ({ platform, key, legacy, kitty }) => {
      const session = await TerminalSession.create({ runtime: { kind: 'borrowed', runtime } })
      const textarea = document.createElement('textarea')
      const output: Uint8Array[] = []
      session.on('data', ({ bytes }) => output.push(bytes))
      const controller = createDomInputController({
        onError: (cause) => {
          throw cause
        },
        platform,
        session,
        signal: new AbortController().signal,
        textarea,
      })

      dispatchKey(textarea, 'keydown', { code: 'NumpadDecimal', key })
      dispatchKey(textarea, 'keyup', { code: 'NumpadDecimal', key })
      session.write('\x1b[>11u')
      dispatchKey(textarea, 'keydown', { code: 'NumpadDecimal', key })

      expect(decodedOutput(output)).toEqual([legacy, kitty])
      controller.dispose()
      session.dispose()
    },
  )

  it.each([
    { key: '@', code: 'KeyQ' },
    { key: '\\', code: 'Minus' },
    { key: '{', code: 'Digit7' },
    { key: '€', code: 'KeyE' },
  ])('types $key with a Windows AltGr layout', async ({ key, code }) => {
    const session = await TerminalSession.create({ runtime: { kind: 'borrowed', runtime } })
    const textarea = document.createElement('textarea')
    const output: Uint8Array[] = []
    session.on('data', ({ bytes }) => output.push(bytes))
    const controller = createDomInputController({
      onError: (cause) => {
        throw cause
      },
      platform: 'windows',
      session,
      signal: new AbortController().signal,
      textarea,
    })
    const held = { altKey: true, ctrlKey: true }

    dispatchKey(textarea, 'keydown', { ...held, code, key }, { AltGraph: true })
    // Without AltGr both modifiers are the user's own.
    dispatchKey(textarea, 'keydown', { ...held, code: 'KeyC', key: 'c' })

    expect(decodedOutput(output)).toEqual([key, '\x1b\x03'])
    controller.dispose()
    session.dispose()
  })

  it.each([
    {
      text: "printf 'fresh-worker\\n'",
      initial: '',
      start: 0,
      expected: "printf 'fresh-worker\\n'",
    },
    { text: 'Ω🙂', initial: 'leftRIGHT', start: 4, expected: 'leftΩ🙂RIGHT' },
  ])('preserves the single-line insertText control $text', async (test) => {
    const terminal = await trackedTerminal({ rendererFactory: recordingRendererFactory({}) })
    await terminal.open(trackedHost())
    const textarea = terminal.textarea!
    const output: Uint8Array[] = []
    terminal.onData(({ bytes }) => output.push(bytes))
    textarea.value = test.initial
    textarea.setSelectionRange(test.start, test.start)
    textarea.focus()

    await commands.insertText(test.text)

    expect(output).toEqual([new TextEncoder().encode(test.expected)])
    await emptied(textarea)
  })

  it.each([
    { initial: '', start: 0, end: 0, prefix: '', suffix: '' },
    { initial: 'replace-me', start: 0, end: 10, prefix: '', suffix: '' },
    { initial: 'leftRIGHT', start: 4, end: 4, prefix: 'left', suffix: 'RIGHT' },
  ])(
    'publishes packaged multiline Unicode bytes once from $initial',
    async ({ initial, start, end, prefix, suffix }) => {
      const terminal = await PackagedTerminal.create({
        rendererFactory: PackagedDomRenderer.create,
      })
      try {
        await terminal.open(trackedHost())
        const textarea = terminal.textarea!
        const output: Uint8Array[] = []
        terminal.onData(({ bytes }) => output.push(bytes))
        textarea.value = initial
        textarea.setSelectionRange(start, end)
        textarea.focus()

        const text = 'A Ω世界🙂\nsecond'
        await commands.insertText(text)
        await emptied(textarea)
        await commands.insertText(text)

        expect(output).toEqual([
          new TextEncoder().encode(`${prefix}${text}${suffix}`),
          new TextEncoder().encode(text),
        ])
        await emptied(textarea)
      } finally {
        terminal.dispose()
      }
    },
  )

  it.each(['main', 'worker'] as const)(
    'encodes packaged %s typed input in stream order with the latest native modes',
    async (mode) => {
      await withPackagedInput(mode, async (terminal) => {
        const output: string[] = []
        terminal.onData(({ bytes, origin }) => output.push(`${origin}:${decoder.decode(bytes)}`))
        const arrow = { action: 'press', code: 'ArrowUp', composing: false, text: '' } as const
        const enable = terminal.writeBatched('\x1b[?1h')
        const pressed = terminal.key(arrow)
        const [applicationArrow] = await Promise.all([pressed, enable])
        expect(pressed instanceof Promise).toBe(mode === 'worker')
        expect(decoder.decode(applicationArrow)).toBe('\x1bOA')

        const normal = await afterBatchedOutput(terminal, '\x1b[?1l', () =>
          terminal.sendGeneratedInput({ type: 'key', input: arrow }),
        )
        expect(decoder.decode(normal)).toBe('\x1b[A')
        const pasted = await afterBatchedOutput(terminal, '\x1b[?2004h', () =>
          terminal.sendGeneratedInput({ type: 'paste', data: 'paste' }),
        )
        expect(decoder.decode(pasted)).toBe('\x1b[200~paste\x1b[201~')
        const sent = await afterBatchedOutput(terminal, '\x1b[5n', () => terminal.sendInput('|~界'))
        expect(decoder.decode(sent)).toBe('|~界')
        const plainPaste = await afterBatchedOutput(terminal, '\x1b[?2004l', () =>
          terminal.paste('plain paste'),
        )
        expect(decoder.decode(plainPaste)).toBe('plain paste')

        const controlC = {
          ...arrow,
          code: 'KeyC',
          modifiers: { control: 'unknown' },
          text: 'c',
        } as const
        expect(decoder.decode(await terminal.key(controlC))).toBe('\x03')
        expect(await terminal.key({ ...controlC, action: 'release' })).toHaveLength(0)
        expect(output).toEqual([
          'input:\x1bOA',
          'input:\x1b[A',
          'input:\x1b[200~paste\x1b[201~',
          'reply:\x1b[0n',
          'input:|~界',
          'input:plain paste',
          'input:\x03',
        ])
      })
    },
  )

  it('preserves new text, key and composition boundaries after a consumed browser edit', async () => {
    const terminal = await trackedTerminal({ rendererFactory: recordingRendererFactory({}) })
    await terminal.open(trackedHost())
    const textarea = terminal.textarea!
    const output: Uint8Array[] = []
    terminal.onData(({ bytes }) => output.push(bytes))
    textarea.focus()

    await commands.insertText('same')
    await commands.insertText('same')
    await userEvent.keyboard('a')
    dispatchComposition(textarea, 'compositionstart')
    dispatchInput(textarea, '中', {
      data: '中',
      inputType: 'insertCompositionText',
      isComposing: true,
    })
    dispatchComposition(textarea, 'compositionend', '中')
    dispatchInput(textarea, '中', { data: '中', inputType: 'insertCompositionText' })
    await commands.insertText('中')
    await emptied(textarea)
    dispatchInput(textarea, 'replacement', { data: null, inputType: 'insertReplacementText' })

    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', 'paste\ntext')
    const paste = new ClipboardEvent('paste', { clipboardData, cancelable: true })
    Object.defineProperty(paste, 'clipboardData', { value: clipboardData })
    textarea.dispatchEvent(paste)
    terminal.reset()
    dispatchInput(textarea, 'after reset', { data: 'after reset', inputType: 'insertText' })

    expect(decodedOutput(output)).toEqual([
      'same',
      'same',
      'a',
      '中',
      '中',
      'replacement',
      'paste\rtext',
      'after reset',
    ])
    expect(paste.defaultPrevented).toBe(true)
    await emptied(textarea)
  })

  it('claims one browser edit and leaves the next identical edit available to its new owner', async () => {
    const terminal = await trackedTerminal({ rendererFactory: recordingRendererFactory({}) })
    await terminal.open(trackedHost())
    const textarea = terminal.textarea!
    const output: Uint8Array[] = []
    const claimed: string[] = []
    terminal.onData(({ bytes }) => output.push(bytes))
    const connection = terminal.connectInput((input) => {
      if (input.type !== 'text' && input.type !== 'composition') return 'pass'
      const text = input.type === 'composition' ? input.text : input.data
      if (typeof text !== 'string') return 'pass'
      claimed.push(text)
      return 'claim'
    })
    textarea.focus()
    const text = 'A Ω世界🙂\nsecond'
    await commands.insertText(text)
    expect(claimed).toEqual([text])
    expect(output).toEqual([])
    connection.dispose()

    await commands.insertText(text)
    expect(output).toEqual([new TextEncoder().encode(text)])
    await emptied(textarea)
  })

  it('shows renderer-aligned IME preedit and clears it without scheduling terminal work', async () => {
    const recording: RendererRecording = {}
    const terminal = await trackedTerminal({ rendererFactory: recordingRendererFactory(recording) })
    await terminal.open(trackedHost())
    const root = terminal.element!
    const textarea = terminal.textarea!
    const preedit = root.querySelector<HTMLElement>('.ghostty-webgpu-composition')!
    const output: Uint8Array[] = []
    terminal.onData(({ bytes }) => output.push(bytes))
    terminal.focus()

    const font = recording.renderer!.fonts.at(-1) ?? recording.options!.font
    displayedFrameListener(recording.options!)?.(cursorFrame(3, 2))
    expect(terminal.submittedFrame!.grid.cellWidth).toBe(font.cssCellWidth)
    expect(terminal.submittedFrame!.grid.cellHeight).toBe(font.cssCellHeight)
    expect(Number.parseFloat(preedit.style.left)).toBeCloseTo(font.cssCellWidth * 3, 5)
    expect(Number.parseFloat(preedit.style.top)).toBeCloseTo(font.cssCellHeight * 2, 5)
    expect(preedit.style.left).toBe(textarea.style.left)
    expect(preedit.style.top).toBe(textarea.style.top)
    expect(preedit.getAttribute('aria-hidden')).toBe('true')
    expect(preedit.hidden).toBe(true)

    const notifications = recording.renderer!.notifications.length
    dispatchComposition(textarea, 'compositionstart')
    dispatchInput(textarea, 'ni', {
      data: 'ni',
      inputType: 'insertCompositionText',
      isComposing: true,
    })
    expect(preedit.hidden).toBe(false)
    expect(preedit.classList.contains('active')).toBe(true)
    expect(preedit.textContent).toBe('ni')
    expect(textarea.value).toBe('ni')
    expect(output).toEqual([])

    dispatchInput(textarea, 'ni hao', {
      data: 'ni hao',
      inputType: 'insertCompositionText',
      isComposing: true,
    })
    dispatchInput(textarea, '你好', {
      data: '你好',
      inputType: 'insertCompositionText',
      isComposing: true,
    })
    expect(preedit.textContent).toBe('你好')
    expect(preedit.getBoundingClientRect().width).toBeGreaterThan(font.cssCellWidth)
    expect(recording.renderer!.notifications).toHaveLength(notifications)
    expect(terminal.hasPendingTimer).toBe(false)

    const theme = terminal.appearance.theme
    terminal.setTheme({
      ...theme,
      background: { b: 6, g: 5, r: 4 },
      foreground: { b: 9, g: 8, r: 7 },
    })
    expect(getComputedStyle(preedit).backgroundColor).toBe(
      `rgb(${theme.background.r}, ${theme.background.g}, ${theme.background.b})`,
    )
    displayedFrameListener(recording.options!)?.(cursorFrame(3, 2))
    expect(getComputedStyle(preedit).backgroundColor).toBe('rgb(4, 5, 6)')
    expect(getComputedStyle(preedit).color).toBe('rgb(7, 8, 9)')

    const previousFontFamily = preedit.style.fontFamily
    terminal.setFont({ family: 'serif', letterSpacing: 1, lineHeight: 1.2, size: 19 })
    await animationFrames(3)
    expect(preedit.style.fontFamily).toBe(previousFontFamily)
    displayedFrameListener(recording.options!)?.(cursorFrame(3, 2))
    expect(preedit.style.fontFamily).toBe('serif')
    expect(preedit.style.fontSize).toBe('19px')
    expect(preedit.style.letterSpacing).toBe('1px')
    expect(Number.parseFloat(preedit.style.lineHeight)).toBeCloseTo(
      recording.renderer!.fonts.at(-1)!.cssCellHeight,
      5,
    )

    dispatchComposition(textarea, 'compositionend', '你好')
    expect(decodedOutput(output)).toEqual(['你好'])
    expect(preedit.hidden).toBe(true)
    expect(preedit.textContent).toBe('')

    dispatchComposition(textarea, 'compositionstart')
    dispatchInput(textarea, 'cancel', {
      data: 'cancel',
      inputType: 'insertCompositionText',
      isComposing: true,
    })
    terminal.reset()
    expect(preedit.hidden).toBe(true)
    expect(preedit.textContent).toBe('')

    dispatchComposition(textarea, 'compositionstart')
    dispatchInput(textarea, 'blur', {
      data: 'blur',
      inputType: 'insertCompositionText',
      isComposing: true,
    })
    terminal.blur()
    expect(preedit.hidden).toBe(true)
    expect(preedit.textContent).toBe('')

    terminal.focus()
    dispatchComposition(textarea, 'compositionstart')
    dispatchInput(textarea, 'dispose', {
      data: 'dispose',
      inputType: 'insertCompositionText',
      isComposing: true,
    })
    terminal.dispose()
    expect(preedit.hidden).toBe(true)
    expect(preedit.textContent).toBe('')
    expect(root.isConnected).toBe(false)
  })

  it('suppresses a post-composition Kitty release without suppressing later keys', async () => {
    const terminal = await trackedTerminal({ rendererFactory: recordingRendererFactory({}) })
    await terminal.open(trackedHost())
    const textarea = terminal.textarea!
    const output: Uint8Array[] = []
    terminal.onData(({ bytes }) => output.push(bytes))
    terminal.write('\u001b[>11u')

    dispatchComposition(textarea, 'compositionstart')
    dispatchKey(textarea, 'keydown', {
      code: 'KeyA',
      isComposing: true,
      key: 'a',
    })
    dispatchComposition(textarea, 'compositionend', '你')
    dispatchInput(textarea, '你', { data: '你', inputType: 'insertText', isComposing: false })
    dispatchKey(textarea, 'keydown', { code: 'KeyA', key: 'a', repeat: true })
    dispatchKey(textarea, 'keyup', { code: 'KeyA', key: 'a' })

    expect(decodedOutput(output)).toEqual(['你'])

    dispatchKey(textarea, 'keydown', { code: 'KeyB', key: 'b' })
    dispatchKey(textarea, 'keyup', { code: 'KeyB', key: 'b' })
    expect(decodedOutput(output)).toEqual(['你', '\u001b[98u', '\u001b[98;1:3u'])
  })

  it.each([
    { platform: 'Linux x86_64', modifier: { ctrlKey: true } },
    { platform: 'MacIntel', modifier: { metaKey: true } },
    { platform: 'iPhone', modifier: { metaKey: true } },
  ])(
    'routes paste fallbacks and focus reports without duplicate shortcut keys on $platform',
    async ({ platform, modifier }) => {
      stubRendererNavigator({ platform, userAgent: 'Macintosh' })
      const terminal = await trackedTerminal({ rendererFactory: recordingRendererFactory({}) })
      await terminal.open(trackedHost())
      const textarea = terminal.textarea!
      const output: Uint8Array[] = []
      terminal.onData(({ bytes }) => output.push(bytes))

      terminal.write('\u001b[?1004h')
      terminal.focus()
      terminal.blur()
      expect(decodedOutput(output)).toEqual(['\u001b[I', '\u001b[O'])

      output.length = 0
      const pasteKey = dispatchKey(textarea, 'keydown', {
        code: 'KeyV',
        key: 'v',
        ...modifier,
      })
      const pasteRepeat = dispatchKey(textarea, 'keydown', {
        code: 'KeyV',
        key: 'v',
        repeat: true,
        ...modifier,
      })
      const pasteRelease = dispatchKey(textarea, 'keyup', {
        code: 'KeyV',
        key: 'v',
        ...modifier,
      })
      expect(pasteKey.defaultPrevented).toBe(false)
      expect(pasteRepeat.defaultPrevented).toBe(true)
      expect(pasteRelease.defaultPrevented).toBe(false)
      expect(output).toHaveLength(0)

      const clipboard = new DataTransfer()
      clipboard.setData('text/plain', 'first\nsecond')
      const paste = new ClipboardEvent('paste', {
        bubbles: true,
        cancelable: true,
        clipboardData: clipboard,
      })
      Object.defineProperty(paste, 'clipboardData', { value: clipboard })
      textarea.dispatchEvent(paste)
      const unavailablePaste = new ClipboardEvent('paste', { bubbles: true, cancelable: true })
      Object.defineProperty(unavailablePaste, 'clipboardData', { value: null })
      textarea.dispatchEvent(unavailablePaste)
      dispatchInput(textarea, 'fallback\nvalue', {
        data: null,
        inputType: 'insertFromPaste',
      })

      expect(paste.defaultPrevented).toBe(true)
      expect(unavailablePaste.defaultPrevented).toBe(false)
      expect(decodedOutput(output)).toEqual(['first\rsecond', 'fallback\rvalue'])
    },
  )

  it('keeps focus and visibility lifecycle active when keyboard transport is manual', async () => {
    const recording: RendererRecording = {}
    const terminal = await trackedTerminal({
      keyboard: false,
      rendererFactory: recordingRendererFactory(recording),
    })
    await terminal.open(trackedHost())
    const textarea = terminal.textarea!
    const output: Uint8Array[] = []
    terminal.onData(({ bytes }) => output.push(bytes))

    terminal.write('\u001b[?1004h')
    terminal.focus()
    terminal.blur()
    expect(decodedOutput(output)).toEqual(['\u001b[I', '\u001b[O'])
    expect(recording.renderer?.focused).toEqual([true, false])

    output.length = 0
    terminal.focus()
    window.dispatchEvent(new Event('blur'))
    textarea.dispatchEvent(new FocusEvent('blur'))
    window.dispatchEvent(new Event('focus'))
    textarea.dispatchEvent(new FocusEvent('focus'))
    expect(decodedOutput(output)).toEqual(['\u001b[I', '\u001b[O', '\u001b[I'])
    expect(recording.renderer?.focused.slice(-3)).toEqual([true, false, true])

    output.length = 0
    const key = dispatchKey(textarea, 'keydown', { code: 'KeyA', key: 'a' })
    dispatchKey(textarea, 'keyup', { code: 'KeyA', key: 'a' })
    dispatchComposition(textarea, 'compositionstart')
    dispatchComposition(textarea, 'compositionend', '日本')
    dispatchInput(textarea, '日本', { data: '日本', inputType: 'insertText' })
    const clipboard = new DataTransfer()
    clipboard.setData('text/plain', 'paste')
    const paste = new ClipboardEvent('paste', {
      bubbles: true,
      cancelable: true,
      clipboardData: clipboard,
    })
    textarea.dispatchEvent(paste)

    expect(key.defaultPrevented).toBe(false)
    expect(paste.defaultPrevented).toBe(false)
    expect(output).toEqual([])

    const visibilityCount = recording.renderer!.documentVisible.length
    textarea.ownerDocument.dispatchEvent(new Event('visibilitychange'))
    expect(recording.renderer!.documentVisible).toHaveLength(visibilityCount + 1)

    const manual = terminal.key({ action: 'press', code: 'KeyA', composing: false, text: 'a' })
    expect(decoder.decode(manual)).toBe('a')
    expect(decodedOutput(output)).toEqual(['a'])

    const visibleAfterManual = recording.renderer!.documentVisible.length
    const focusedAfterManual = recording.renderer!.focused.length
    terminal.dispose()
    terminal.dispose()
    dispatchKey(textarea, 'keydown', { code: 'KeyB', key: 'b' })
    textarea.ownerDocument.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event('blur'))
    expect(decodedOutput(output)).toEqual(['a'])
    expect(recording.renderer!.documentVisible).toHaveLength(visibleAfterManual)
    expect(recording.renderer!.focused).toHaveLength(focusedAfterManual)
  })

  it('switches macOS Option between text consumption and native meta encoding dynamically', () => {
    const textarea = document.createElement('textarea')
    document.body.append(textarea)
    hosts.push(textarea)
    const keys: TerminalKeyInput[] = []
    let optionIsMeta = false
    const controller = createDomInputController({
      hooks: { macOptionIsMeta: () => optionIsMeta },
      onError: (cause) => {
        throw cause
      },
      platform: 'mac',
      session: {
        getSelection: () => undefined,
        key: (input) => {
          keys.push(input)
          return new Uint8Array()
        },
        paste: () => new Uint8Array(),
        selectionCoordinates: () => undefined,
        sendInput: () => new Uint8Array(),
      },
      signal: new AbortController().signal,
      textarea,
    })

    dispatchKey(textarea, 'keydown', { altKey: true, code: 'AltLeft', key: 'Alt' })
    dispatchKey(textarea, 'keydown', { altKey: true, code: 'KeyE', key: 'é' })
    expect(keys.at(-1)?.consumedModifiers).toMatchObject({ alt: 'left' })

    optionIsMeta = true
    dispatchKey(textarea, 'keydown', {
      altKey: true,
      code: 'KeyE',
      isComposing: true,
      key: 'e',
    })
    expect(keys.at(-1)).toMatchObject({ composing: false, text: 'e' })
    expect(keys.at(-1)?.consumedModifiers?.alt).toBeUndefined()

    controller.dispose()
  })

  it('leaves printable key defaults available to screen readers while retaining control ownership', () => {
    const textarea = document.createElement('textarea')
    document.body.append(textarea)
    hosts.push(textarea)
    let screenReaderMode = false
    const controller = createDomInputController({
      hooks: { screenReaderMode: () => screenReaderMode },
      onError: (cause) => {
        throw cause
      },
      platform: 'linux',
      session: {
        getSelection: () => undefined,
        key: () => new TextEncoder().encode('x'),
        paste: () => new Uint8Array(),
        selectionCoordinates: () => undefined,
        sendInput: () => new Uint8Array(),
      },
      signal: new AbortController().signal,
      textarea,
    })

    const ordinary = dispatchKey(textarea, 'keydown', { code: 'KeyX', key: 'x' })
    screenReaderMode = true
    const accessible = dispatchKey(textarea, 'keydown', { code: 'KeyX', key: 'x' })
    const controlled = dispatchKey(textarea, 'keydown', {
      code: 'KeyX',
      ctrlKey: true,
      key: 'x',
    })

    expect(ordinary.defaultPrevented).toBe(true)
    expect(accessible.defaultPrevented).toBe(false)
    expect(controlled.defaultPrevented).toBe(true)
    controller.dispose()
  })

  it('coalesces fit and DPR changes and emits resize only after renderer resize', async () => {
    const recording: RendererRecording = {}
    let pixelRatio = 1
    let notifyPixelRatio = (): void => {}
    const terminal = await trackedTerminal({
      fitEnvironment: {
        getPixelRatio: () => pixelRatio,
        subscribePixelRatio: (notify) => {
          notifyPixelRatio = notify
          return () => {
            notifyPixelRatio = (): void => {}
          }
        },
      },
      padding: { bottom: 3.1, left: 4.2, right: 5.3, top: 6.4 },
      rendererFactory: recordingRendererFactory(recording),
      scrollbar: { width: 0.1 },
    })
    const host = trackedHost(320, 140)
    const order: string[] = []
    const sizes: { cols: number; rows: number }[] = []
    terminal.onResize((size) => {
      order.push('event')
      sizes.push(size)
    })

    await terminal.open(host)
    const renderer = recording.renderer!
    renderer.onResize = () => order.push('renderer')
    expect(sizes).toHaveLength(1)
    expect(renderer.resizes).toHaveLength(0)
    expect(recording.options).toMatchObject({
      columns: sizes[0]!.cols,
      rows: sizes[0]!.rows,
    })
    const scrollbar = host.querySelector<HTMLElement>('[role="scrollbar"]')
    expect(scrollbar?.style.width).toBe('1px')
    const root = host.querySelector<HTMLElement>('.ghostty-webgpu')
    const fitted = renderer.fonts.at(-1) ?? recording.options!.font
    const reservedColumns = Math.max(
      2,
      Math.floor((root!.clientWidth - 4 - 5 - 1) / fitted.cssCellWidth),
    )
    expect(recording.options!.columns).toBe(reservedColumns)
    await animationFrames(3)
    expect(sizes).toHaveLength(1)
    expect(renderer.resizes).toHaveLength(0)

    const previousResizeCount = sizes.length
    const previousRendererResizes = renderer.resizes.length
    order.length = 0
    host.style.width = '330px'
    host.style.width = '340px'
    host.style.width = '350px'
    await animationFrames(3)
    expect(sizes).toHaveLength(previousResizeCount + 1)
    expect(renderer.resizes).toHaveLength(previousRendererResizes + 1)
    expect(renderer.notifications.indexOf('resize')).toBeLessThan(
      renderer.notifications.indexOf('schedule'),
    )

    const unchangedCount = sizes.length
    window.dispatchEvent(new Event('resize'))
    await animationFrames(2)
    expect(sizes).toHaveLength(unchangedCount)

    pixelRatio = 2
    notifyPixelRatio()
    await animationFrames(3)
    expect(terminal.appearance.grid.pixelRatio).toBe(2)
    expect(scrollbar?.style.width).toBe('0.5px')
    expect(sizes).toHaveLength(unchangedCount + 1)
    expect(order).toEqual(['renderer', 'event', 'renderer', 'event'])

    const disposedResizeCount = sizes.length
    terminal.dispose()
    pixelRatio = 3
    notifyPixelRatio()
    await animationFrames(2)
    expect(sizes).toHaveLength(disposedResizeCount)
  })

  it('fits inside the resize observer callback instead of one frame later', async () => {
    const recording: RendererRecording = {}
    const terminal = await trackedTerminal({ rendererFactory: recordingRendererFactory(recording) })
    const host = trackedHost(320, 140)
    await terminal.open(host)
    await animationFrames(3)
    const renderer = recording.renderer!
    const resized = renderer.resizes.length

    // Set during the frame-callback phase, so this frame's observer sees it.
    host.style.width = '400px'
    // A fit deferred to its own frame would still be pending at the next callback.
    await animationFrames(1)
    expect(renderer.resizes).toHaveLength(resized + 1)
    expect(terminal.hasPendingFrame).toBe(false)
  })

  it('keeps zero-sized hosts idle until a real resize source and updates appearance atomically', async () => {
    const recording: RendererRecording = {}
    const terminal = await trackedTerminal({ rendererFactory: recordingRendererFactory(recording) })
    const host = trackedHost(0, 0)
    const sizes: { cols: number; rows: number }[] = []
    terminal.onResize((size) => sizes.push(size))
    await terminal.open(host)
    await animationFrames(3)

    expect(sizes).toHaveLength(0)
    expect(recording.renderer?.resizes).toHaveLength(0)

    host.style.height = '120px'
    host.style.width = '300px'
    await animationFrames(3)
    expect(sizes).toHaveLength(1)
    expect(sizes[0]!.cols).toBeGreaterThanOrEqual(2)
    expect(sizes[0]!.rows).toBeGreaterThanOrEqual(1)

    const appearanceOrder: string[] = []
    terminal.on('appearance', () => appearanceOrder.push('event'))
    terminal.setFont({ family: 'serif', lineHeight: 1.1, size: 18 })
    terminal.setCursor({ blink: true, style: 'bar' })
    const current = terminal.appearance.theme
    terminal.setTheme({ ...current, background: { b: 3, g: 2, r: 1 } })

    expect(recording.renderer?.fonts.at(-1)?.settings.family).not.toBe('serif')
    expect(recording.renderer?.cursorBlink.at(-1)).toBe(true)
    expect(recording.renderer?.themes.at(-1)?.background).toEqual({ b: 3, g: 2, r: 1 })
    expect(appearanceOrder).toHaveLength(3)
    await animationFrames(3)
    expect(recording.renderer?.fonts.at(-1)?.settings).toMatchObject({
      family: 'serif',
      lineHeight: 1.1,
      size: 18,
    })
    expect(sizes).toHaveLength(2)
  })

  it('survives listener-triggered disposal after native write effects return', async () => {
    const terminal = await trackedTerminal({ rendererFactory: recordingRendererFactory({}) })
    const host = trackedHost()
    await terminal.open(host)
    terminal.on('title', () => terminal.dispose())

    expect(() => terminal.write('\u001b]0;dispose now\u0007')).not.toThrow()
    expect(terminal.lifecycle).toBe('disposed')
    expect(host.querySelector('.ghostty-webgpu')).toBeNull()
  })

  it('suppresses queued startup resize and appearance when an open listener resizes the session', async () => {
    const session = await TerminalSession.create<Event>({ runtime: { kind: 'borrowed', runtime } })
    const terminal = createGhosttyWebGpuTerminalFromSession(session, {
      fitEnvironment: { getPixelRatio: () => 1 },
      rendererFactory: recordingRendererFactory({}),
      scrollbar: false,
    })
    terminals.push(terminal)
    const host = trackedHost(420, 180)
    const sizes: { cols: number; rows: number }[] = []
    const appearanceGrids: { cols: number; rows: number }[] = []
    terminal.onResize((size) => sizes.push(size))
    terminal.on('appearance', (appearance) =>
      appearanceGrids.push({ cols: appearance.grid.columns, rows: appearance.grid.rows }),
    )
    terminal.on('open', () => {
      const current = terminal.appearance.grid
      session.resize({ ...current, columns: 19, rows: 7 })
    })

    await terminal.open(host)
    expect(sizes).toEqual([{ cols: 19, rows: 7 }])
    expect(appearanceGrids).toEqual([{ cols: 19, rows: 7 }])
  })

  it('replays queued startup scroll and selection with the state an open listener left', async () => {
    const session = await TerminalSession.create<Event>({ runtime: { kind: 'borrowed', runtime } })
    session.write('selected')
    const terminal = createGhosttyWebGpuTerminalFromSession(session, {
      fitEnvironment: { getPixelRatio: () => 1 },
      inputHooks: { inputReady: () => session.selectRange({ x: 0, y: 0 }, { x: 3, y: 0 }) },
      rendererFactory: recordingRendererFactory({}),
      scrollbar: false,
    })
    terminals.push(terminal)
    const offsets: number[] = []
    const selections: boolean[] = []
    terminal.on('scroll', ({ scrollbar }) => offsets.push(scrollbar.offset))
    terminal.on('selection', ({ hasSelection }) => selections.push(hasSelection))
    let replayed = { scroll: 0, selection: 0 }
    terminal.on('open', () => {
      terminal.write('line\r\n'.repeat(60))
      terminal.clearSelection()
      replayed = { scroll: offsets.length, selection: selections.length }
    })

    await terminal.open(trackedHost(320, 120))
    expect(offsets.length).toBeGreaterThan(replayed.scroll)
    expect(selections.length).toBeGreaterThan(replayed.selection)
    expect(session.scrollbar.offset).toBeGreaterThan(0)
    expect({ offset: offsets.at(-1), hasSelection: selections.at(-1) }).toEqual({
      offset: session.scrollbar.offset,
      hasSelection: false,
    })
  })

  it('keeps queued startup data in its place among other events', async () => {
    const session = await TerminalSession.create<Event>({ runtime: { kind: 'borrowed', runtime } })
    session.write('\u001b[?2048h')
    const terminal = createGhosttyWebGpuTerminalFromSession(session, {
      fitEnvironment: { getPixelRatio: () => 1 },
      inputHooks: { inputReady: () => session.write('\u001b]2;name\u0007\u001b[5n') },
      rendererFactory: recordingRendererFactory({}),
      scrollbar: false,
    })
    terminals.push(terminal)
    const events: string[] = []
    terminal.on('open', () => events.push('open'))
    terminal.on('resize', () => events.push('resize'))
    terminal.on('title', () => events.push('title'))
    terminal.onData(({ bytes }) => events.push(bytes.length > 4 ? 'size' : 'status'))

    await terminal.open(trackedHost(320, 120))
    expect(events).toEqual(['open', 'size', 'resize', 'title', 'status'])
  })

  it('restores the fitted grid when inputReady resizes a caller-supplied session', async () => {
    const session = await TerminalSession.create<Event>({ runtime: { kind: 'borrowed', runtime } })
    let fittedColumns = 0
    let fittedRows = 0
    const terminal = createGhosttyWebGpuTerminalFromSession(session, {
      fitEnvironment: { getPixelRatio: () => 1 },
      inputHooks: {
        inputReady: () => {
          fittedColumns = session.grid.columns
          fittedRows = session.grid.rows
          session.resize({ ...session.grid, columns: 17, rows: 5 })
        },
      },
      rendererFactory: recordingRendererFactory({}),
      scrollbar: false,
    })
    terminals.push(terminal)
    const host = trackedHost(420, 180)
    const sizes: { cols: number; rows: number }[] = []
    terminal.onResize((size) => sizes.push(size))

    await terminal.open(host)
    expect(fittedColumns).toBeGreaterThan(17)
    expect(fittedRows).toBeGreaterThan(5)
    expect(terminal.appearance.grid.columns).toBe(fittedColumns)
    expect(terminal.appearance.grid.rows).toBe(fittedRows)
    expect(sizes).toEqual([{ cols: fittedColumns, rows: fittedRows }])
  })

  it('preserves unrounded CSS padding from precreated elements across DPR changes', async () => {
    const host = trackedHost(360, 180)
    const elements = createTerminalElements(host)
    elements.canvas.style.padding = '4.4px'
    const session = await TerminalSession.create<Event>({ runtime: { kind: 'borrowed', runtime } })
    let pixelRatio = 1
    let notifyPixelRatio = () => {}
    const terminal = createGhosttyWebGpuTerminalFromSession(session, {
      elements,
      fitEnvironment: {
        getPixelRatio: () => pixelRatio,
        subscribePixelRatio: (callback) => {
          notifyPixelRatio = callback
          return () => {
            notifyPixelRatio = () => {}
          }
        },
      },
      rendererFactory: recordingRendererFactory({}),
      scrollbar: false,
    })
    terminals.push(terminal)

    await terminal.open(host)
    expect(elements.padding).toEqual({ bottom: 4, left: 4, right: 4, top: 4 })

    pixelRatio = 2
    notifyPixelRatio()
    await animationFrames(2)
    expect(elements.padding).toEqual({ bottom: 4.5, left: 4.5, right: 4.5, top: 4.5 })
  })

  it('cancels a frame enqueued synchronously by subscribePixelRatio during startup', async () => {
    const scheduledHandles: number[] = []
    const cancelledHandles: number[] = []
    let openObservation:
      | {
          readonly cancelled: readonly number[]
          readonly hasPendingFrame: boolean
          readonly scheduled: readonly number[]
        }
      | undefined
    const terminal = await trackedTerminal({
      fitEnvironment: {
        cancelFrame: (handle) => {
          cancelledHandles.push(handle)
          cancelAnimationFrame(handle)
        },
        getPixelRatio: () => 1,
        requestFrame: (callback) => {
          const handle = requestAnimationFrame(callback)
          scheduledHandles.push(handle)
          return handle
        },
        subscribePixelRatio: (callback) => {
          callback()
          return () => {}
        },
      },
      rendererFactory: recordingRendererFactory({}),
      scrollbar: false,
    })
    // Sample synchronously during `open` before `document.fonts.ready` microtasks can schedule a follow-up fit.
    terminal.on('open', () => {
      openObservation = {
        cancelled: cancelledHandles.slice(),
        hasPendingFrame: terminal.hasPendingFrame,
        scheduled: scheduledHandles.slice(),
      }
    })
    const host = trackedHost(320, 140)

    await terminal.open(host)
    expect(openObservation).toBeDefined()
    expect(openObservation!.scheduled).toHaveLength(1)
    expect(openObservation!.cancelled).toEqual(openObservation!.scheduled)
    expect(openObservation!.hasPendingFrame).toBe(false)
  })

  it('does not fit a height:auto host against the browser default 300x150 canvas size', async () => {
    const recording: RendererRecording = {}
    const terminal = await trackedTerminal({
      appearance: {
        grid: { columns: 32, rows: 6 },
        font: { family: 'monospace', size: 12 },
      },
      fitEnvironment: { getPixelRatio: () => 1 },
      rendererFactory: recordingRendererFactory(recording),
      scrollbar: false,
    })
    const host = document.createElement('div')
    host.style.width = '400px'
    document.body.append(host)
    hosts.push(host)

    await terminal.open(host)
    // With 12px font (~14px row height), measuring the default 150px canvas height would yield ~10 rows.
    expect(recording.options?.rows).toBe(6)
    expect(recording.options?.columns).toBe(32)
  })

  it('encodes mobile virtual keyboard delete/enter inputs and tolerates nullish event fields', async () => {
    const terminal = await trackedTerminal({ rendererFactory: recordingRendererFactory({}) })
    await terminal.open(trackedHost())
    const textarea = terminal.textarea!
    const output: Uint8Array[] = []
    terminal.onData(({ bytes }) => output.push(bytes))

    // Chromium emits beforeinput without a follow-up input for delete on an empty textarea.
    dispatchKey(textarea, 'keydown', { code: '', key: 'Unidentified', keyCode: 229 })
    textarea.dispatchEvent(
      new InputEvent('beforeinput', { bubbles: true, inputType: 'deleteContentBackward' }),
    )

    // When a browser also dispatches input after beforeinput, it must encode only once.
    dispatchKey(textarea, 'keydown', { code: '', key: 'Unidentified', keyCode: 229 })
    textarea.dispatchEvent(
      new InputEvent('beforeinput', { bubbles: true, inputType: 'deleteContentForward' }),
    )
    dispatchInput(textarea, '', { data: null, inputType: 'deleteContentForward' })

    dispatchKey(textarea, 'keydown', { code: '', key: 'Unidentified', keyCode: 229 })
    textarea.dispatchEvent(
      new InputEvent('beforeinput', { bubbles: true, inputType: 'insertLineBreak' }),
    )
    dispatchInput(textarea, '\n', { data: null, inputType: 'insertLineBreak' })
    await emptied(textarea)

    dispatchKey(textarea, 'keydown', { code: '', key: 'Unidentified', keyCode: 229 })
    textarea.dispatchEvent(
      new InputEvent('beforeinput', { bubbles: true, inputType: 'insertParagraph' }),
    )
    dispatchInput(textarea, '\n', { data: null, inputType: 'insertParagraph' })
    await emptied(textarea)

    expect(decodedOutput(output)).toEqual(['\x7f', '\x1b[3~', '\r', '\r'])

    // Claiming an Unidentified keydown suppresses the follow-up soft control edit.
    output.length = 0
    const claimer = terminal.connectInput((input) => (input.type === 'key' ? 'claim' : 'pass'))
    dispatchKey(textarea, 'keydown', { code: '', key: 'Unidentified', keyCode: 229 })
    textarea.dispatchEvent(
      new InputEvent('beforeinput', { bubbles: true, inputType: 'insertLineBreak' }),
    )
    dispatchInput(textarea, '\n', { data: null, inputType: 'insertLineBreak' })
    await emptied(textarea)
    textarea.dispatchEvent(
      new InputEvent('beforeinput', { bubbles: true, inputType: 'deleteContentBackward' }),
    )
    expect(output).toEqual([])
    claimer.dispose()

    // Cancelled composition must not block subsequent soft Backspace on an empty textarea.
    output.length = 0
    dispatchComposition(textarea, 'compositionstart')
    dispatchComposition(textarea, 'compositionend', '')
    textarea.dispatchEvent(
      new InputEvent('beforeinput', {
        bubbles: true,
        cancelable: true,
        inputType: 'deleteContentBackward',
      }),
    )
    expect(decodedOutput(output)).toEqual(['\x7f'])

    // A cancelled beforeinput event must not send soft Backspace.
    output.length = 0
    const cancelBeforeInput = (event: Event) => event.preventDefault()
    textarea.addEventListener('beforeinput', cancelBeforeInput, { capture: true })
    textarea.dispatchEvent(
      new InputEvent('beforeinput', {
        bubbles: true,
        cancelable: true,
        inputType: 'deleteContentBackward',
      }),
    )
    textarea.removeEventListener('beforeinput', cancelBeforeInput, { capture: true })
    expect(output).toEqual([])

    // A claimed Unidentified keydown followed by a cancelled composing beforeinput must not drop later soft Backspace.
    output.length = 0
    const claimUnidentified = terminal.connectInput((input) =>
      input.type === 'key' && 'event' in input && input.event.key === 'Unidentified'
        ? 'claim'
        : 'pass',
    )
    dispatchComposition(textarea, 'compositionstart')
    dispatchKey(textarea, 'keydown', { code: '', key: 'Unidentified', keyCode: 229 })
    textarea.addEventListener('beforeinput', cancelBeforeInput, { capture: true })
    textarea.dispatchEvent(
      new InputEvent('beforeinput', {
        bubbles: true,
        cancelable: true,
        data: 'a',
        inputType: 'insertCompositionText',
        isComposing: true,
      }),
    )
    textarea.removeEventListener('beforeinput', cancelBeforeInput, { capture: true })
    dispatchComposition(textarea, 'compositionend', '')
    claimUnidentified.dispose()
    textarea.dispatchEvent(
      new InputEvent('beforeinput', {
        bubbles: true,
        cancelable: true,
        inputType: 'deleteContentBackward',
      }),
    )
    expect(decodedOutput(output)).toEqual(['\x7f'])

    // Claiming a supported shortcut (F2) whose keyup never arrives must not swallow a later soft delete.
    output.length = 0
    const claimF2 = terminal.connectInput((input) =>
      input.type === 'key' && 'event' in input && input.event.code === 'F2' ? 'claim' : 'pass',
    )
    dispatchKey(textarea, 'keydown', { code: 'F2', key: 'F2' })
    textarea.dispatchEvent(
      new InputEvent('beforeinput', {
        bubbles: true,
        cancelable: true,
        inputType: 'deleteContentBackward',
      }),
    )
    expect(decodedOutput(output)).toEqual(['\x7f'])
    claimF2.dispose()

    // Synthetic plain Event('input') without inputType or null CompositionEvent.data must not throw.
    output.length = 0
    textarea.value = 'ok'
    expect(() => textarea.dispatchEvent(new Event('input', { bubbles: true }))).not.toThrow()
    expect(decodedOutput(output)).toEqual(['ok'])

    dispatchComposition(textarea, 'compositionstart')
    const emptyEnd = new CompositionEvent('compositionend', { bubbles: true })
    Object.defineProperty(emptyEnd, 'data', { value: null })
    expect(() => textarea.dispatchEvent(emptyEnd)).not.toThrow()
  })

  it('deduplicates screen-reader NumpadEnter and keeps worker composing backspace fallback active', () => {
    const textarea = document.createElement('textarea')
    document.body.append(textarea)
    hosts.push(textarea)
    const syncKeys: TerminalKeyInput[] = []
    const syncController = createDomInputController({
      hooks: { screenReaderMode: () => true },
      onError: (cause) => {
        throw cause
      },
      platform: 'linux',
      session: {
        getSelection: () => undefined,
        key: (input) => {
          syncKeys.push(input)
          return new TextEncoder().encode('\r')
        },
        paste: () => new Uint8Array(),
        selectionCoordinates: () => undefined,
        sendInput: () => new Uint8Array(),
      },
      signal: new AbortController().signal,
      textarea,
    })

    dispatchKey(textarea, 'keydown', { code: 'NumpadEnter', key: 'Enter' })
    textarea.dispatchEvent(
      new InputEvent('beforeinput', { bubbles: true, inputType: 'insertLineBreak' }),
    )
    dispatchInput(textarea, '\n', { data: null, inputType: 'insertLineBreak' })
    dispatchKey(textarea, 'keyup', { code: 'NumpadEnter', key: 'Enter' })
    expect(syncKeys.map((entry) => entry.code)).toEqual(['NumpadEnter', 'NumpadEnter'])
    syncController.dispose()

    const workerKeys: TerminalKeyInput[] = []
    const workerController = createDomInputController({
      encoding: {
        key: async (input) => {
          workerKeys.push(input)
          return input.composing ? new Uint8Array() : new Uint8Array([0x7f])
        },
        paste: async () => new Uint8Array(),
        sendInput: async () => new Uint8Array(),
      },
      onError: (cause) => {
        throw cause
      },
      platform: 'linux',
      signal: new AbortController().signal,
      textarea,
    })

    const composingDelete = dispatchKey(textarea, 'keydown', {
      code: 'Backspace',
      key: 'Process',
      keyCode: 229,
    })
    expect(composingDelete.defaultPrevented).toBe(false)
    textarea.dispatchEvent(
      new InputEvent('beforeinput', { bubbles: true, inputType: 'deleteContentBackward' }),
    )
    expect(workerKeys.map((entry) => [entry.code, entry.composing])).toEqual([
      ['Backspace', true],
      ['Backspace', false],
    ])
    workerController.dispose()
  })

  it('detects Apple platforms from userAgent when navigator.platform is empty', async () => {
    stubRendererNavigator({
      platform: '',
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)',
    })
    const terminal = await trackedTerminal({ rendererFactory: recordingRendererFactory({}) })
    await terminal.open(trackedHost())
    const textarea = terminal.textarea!
    const pasteKey = dispatchKey(textarea, 'keydown', {
      code: 'KeyV',
      key: 'v',
      metaKey: true,
    })
    expect(pasteKey.defaultPrevented).toBe(false)
  })

  it('preserves a pending font refresh across hidden layout until the host becomes measurable', async () => {
    const family = `HiddenRefresh-${crypto.randomUUID()}`
    const beforeUrl = new URL('./fixtures/font-resource/before.woff2', import.meta.url).href
    const changedUrl = new URL('./fixtures/font-resource/changed-metrics.woff2', import.meta.url)
      .href
    const beforeFace = new FontFace(family, `url(${beforeUrl})`)
    await beforeFace.load()
    document.fonts.add(beforeFace)
    let changedFace: FontFace | undefined
    let restoreFontSpy: (() => void) | undefined
    try {
      const host = trackedHost(360, 160)
      const terminal = await trackedTerminal({
        appearance: { font: { family, size: 20 } },
        rendererFactory: recordingRendererFactory({}),
        scrollbar: false,
      })
      await terminal.open(host)
      const beforeCellWidth = terminal.appearance.grid.cellWidth

      host.style.display = 'none'
      await animationFrames(2)
      document.fonts.delete(beforeFace)
      changedFace = new FontFace(family, `url(${changedUrl})`)
      await changedFace.load()
      document.fonts.add(changedFace)
      await document.fonts.ready
      await animationFrames(2)

      const fontSpy = spyCanvasFontAssignments()
      restoreFontSpy = fontSpy.restore
      host.style.display = ''
      await expect.poll(() => terminal.appearance.grid.cellWidth).not.toBe(beforeCellWidth)
      const resetIndex = fontSpy.assigned.indexOf('10px sans-serif')
      const fixtureIndex = fontSpy.assigned.findIndex((value) => value.includes(family))
      expect(resetIndex).toBeGreaterThanOrEqual(0)
      expect(fixtureIndex).toBeGreaterThan(resetIndex)
    } finally {
      restoreFontSpy?.()
      document.fonts.delete(beforeFace)
      if (changedFace) document.fonts.delete(changedFace)
    }
  })
})

function spyCanvasFontAssignments(): {
  readonly assigned: string[]
  readonly restore: () => void
} {
  const descriptor = Object.getOwnPropertyDescriptor(CanvasRenderingContext2D.prototype, 'font')!
  const assigned: string[] = []
  Object.defineProperty(CanvasRenderingContext2D.prototype, 'font', {
    configurable: true,
    get() {
      return descriptor.get!.call(this)
    },
    set(value: string) {
      assigned.push(value)
      descriptor.set!.call(this, value)
    },
  })
  return {
    assigned,
    restore: () => {
      Object.defineProperty(CanvasRenderingContext2D.prototype, 'font', descriptor)
    },
  }
}
