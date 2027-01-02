import { requireWorkerWebGl } from '../../render/tests/worker-webgl-capability.js'
import { stubRendererNavigator, restoreRendererNavigator } from '../../render/tests/navigator.js'
import { testFontUrl } from '../../tests/fonts.js'
import { afterEach, describe, expect, it } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { Terminal as MainTerminal } from '../../../dist/index.js'
import { Terminal as WorkerTerminal } from '../../../dist/worker/index.js'
import type { TerminalApi } from '../../../dist/dom/terminal-api.js'
import type { GhosttyWebGpuTerminalCopy } from '../types.js'
import { saveScreenshot } from '../../tests/artifacts.js'
import { browserHangCaps } from '../../tests/hang-caps.js'

const cleanups: Array<() => unknown> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup()
})
const family = 'PackagedSelectionTest'
const fontUrl = testFontUrl
const assets = {
  wasm: new URL('../../../ghostty-vt.wasm', import.meta.url).href,
  bridge: new URL('../../../bridge.wasm', import.meta.url).href,
}

async function eventually(condition: () => boolean | Promise<boolean>) {
  const deadline = performance.now() + browserHangCaps.wait
  while (!(await condition())) {
    if (performance.now() > deadline) expect.fail('Packaged selection did not settle')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

async function create(
  mode: 'main' | 'worker',
  copySelection?: GhosttyWebGpuTerminalCopy,
  selectionModifier?: (event: MouseEvent) => boolean,
) {
  if (mode === 'worker') await requireWorkerWebGl()
  const root = document.createElement('div')
  root.style.cssText = 'width:400px;height:100px;position:relative'
  document.body.append(root)
  cleanups.push(() => root.remove())
  const appearance = { font: { family, size: 16 }, cursor: { blink: false } }
  if (mode === 'main') {
    const face = await new FontFace(family, `url(${JSON.stringify(fontUrl)})`).load()
    document.fonts.add(face)
    cleanups.push(() => document.fonts.delete(face))
    const terminal = await MainTerminal.create({
      appearance,
      copySelection,
      selectionModifier,
      rendererMode: 'canvas2d-fill-text',
      runtime: { kind: 'owned', options: assets },
    })
    cleanups.push(() => terminal.dispose())
    await terminal.open(root)
    return terminal
  }
  const terminal = await WorkerTerminal.create({
    appearance,
    copySelection,
    selectionModifier,
    assets,
    backend: 'webgl',
    fonts: [{ family, source: { url: fontUrl } }],
  })
  cleanups.push(() => terminal.dispose())
  await terminal.open(root)
  return terminal
}

function pointer(
  terminal: TerminalApi,
  type: string,
  column: number,
  buttons: number,
  modifiers: MouseEventInit = {},
) {
  const canvas = terminal.canvas!
  const bounds = canvas.getBoundingClientRect()
  const summary = terminal.submittedFrame!
  const event = new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    ...modifiers,
    pointerId: 1,
    pointerType: 'mouse',
    button: 0,
    buttons,
    clientX: bounds.left + summary.padding.left + summary.font.cssCellWidth * (column + 0.2),
    clientY: bounds.top + summary.padding.top + summary.font.cssCellHeight * 0.5,
  })
  canvas.dispatchEvent(event)
  return event
}

describe.each(['main', 'worker'] as const)('%s packaged native selection', (mode) => {
  it('keeps selection made by an external menu action until the terminal is clicked', async () => {
    const terminal = await create(mode)
    await terminal.write('menu selection\r\nsecond line')
    await eventually(() => terminal.visibleLines()[0]?.startsWith('menu selection') === true)
    const action = document.createElement('button')
    action.textContent = 'Select all'
    document.body.append(action)
    cleanups.push(() => action.remove())
    let selection: ReturnType<TerminalApi['selectAll']> | undefined
    action.addEventListener('click', () => {
      selection = terminal.selectAll()
    })

    terminal.focus()
    await userEvent.click(action)
    expect(await selection).toBe(true)
    expect((await terminal.getSelection())?.trimEnd()).toBe('menu selection\nsecond line')
    await eventually(() => terminal.submittedFrame?.selection !== undefined)

    const canvas = terminal.canvas!
    const summary = terminal.submittedFrame!
    await page.elementLocator(canvas).click({
      position: {
        x: summary.padding.left + summary.font.cssCellWidth / 2,
        y: summary.padding.top + summary.font.cssCellHeight / 2,
      },
    })
    await eventually(async () => (await terminal.getSelection()) === undefined)
  })

  it('owns pointer selection synchronously and reads history through the public entry', async () => {
    const terminal = await create(mode)
    const errors: unknown[] = []
    terminal.on('error', (error) => errors.push(error))
    await terminal.write('selected text\r\nsecond line')
    await eventually(() => terminal.visibleLines()[0]?.startsWith('selected text') === true)
    await eventually(async () => (await terminal.captureViewport()) !== undefined)
    pointer(terminal, 'pointerdown', 0, 1)
    expect(terminal.diagnostics.pointerOwner).toBe('selection')
    pointer(terminal, 'pointermove', 7, 1)
    pointer(terminal, 'pointermove', 9, 1)
    pointer(terminal, 'pointerup', 9, 0)
    expect(terminal.diagnostics.pointerOwner).toBe('none')
    await eventually(
      async () =>
        errors.length > 0 || (await terminal.getSelection())?.startsWith('selected') === true,
    )
    expect(errors).toEqual([])
    expect(terminal.diagnostics.pointerOwner).toBe('none')
    const selection = terminal.getSelection()
    expect(selection instanceof Promise).toBe(mode === 'worker')
    expect(await selection).toContain('select')
    await eventually(() => terminal.submittedFrame?.selection !== undefined)
    await saveScreenshot(`packaged-${mode}-pointer-selection.png`, {
      element: terminal.element!,
    })
    expect(await terminal.selectionCoordinates()).toBeDefined()
    expect((await terminal.readLines(0, await terminal.lineCount()))[0]?.text).toContain(
      'selected text',
    )
    await terminal.clearSelection()
    expect(await terminal.getSelection()).toBeUndefined()
    await terminal.write('\x1b[?1000h\x1b[?1006h')
    const output: string[] = []
    terminal.onData(({ bytes: data }) => output.push(new TextDecoder().decode(data)))
    const down = pointer(terminal, 'pointerdown', 1, 1)
    expect(down.defaultPrevented).toBe(true)
    expect(terminal.diagnostics.pointerOwner).toBe('mouse')
    pointer(terminal, 'pointerup', 1, 0)
    await eventually(() => output.some((value) => value.startsWith('\x1b[<0;')))
    expect(terminal.diagnostics.pointerOwner).toBe('none')
  })
})

it.each(['main', 'worker'] as const)(
  'starts the packaged %s default copy during activation',
  async (mode) => {
    const platform = Object.getOwnPropertyDescriptor(navigator, 'platform')
    Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
    cleanups.push(() => {
      if (platform) Object.defineProperty(navigator, 'platform', platform)
      else Reflect.deleteProperty(navigator, 'platform')
    })
    const terminal = await create(mode)
    const errors: unknown[] = []
    terminal.on('error', (error) => errors.push(error))
    await terminal.write('activated selection')
    await terminal.selectRange({ x: 0, y: 0 }, { x: 8, y: 0 })
    await eventually(() => terminal.submittedFrame?.selection !== undefined)
    const descriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
    let active = false
    let pendingAtWrite = false
    let started = false
    let duringDispatch = false
    let trusted = false
    let copied: string | undefined
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: (value: string) => {
          started = true
          active = navigator.userActivation.isActive
          copied = value
          return Promise.resolve()
        },
        write: async (items: ClipboardItem[]) => {
          started = true
          active = navigator.userActivation.isActive
          pendingAtWrite = copied === undefined
          copied = await (await items[0]!.getType('text/plain')).text()
        },
      },
    })
    cleanups.push(() => {
      if (descriptor) Object.defineProperty(navigator, 'clipboard', descriptor)
      else Reflect.deleteProperty(navigator, 'clipboard')
    })
    terminal.textarea!.addEventListener('keydown', (event) => {
      if (event.code !== 'KeyC' || !event.metaKey) return
      trusted = event.isTrusted
      duringDispatch = started
    })
    terminal.focus()
    await userEvent.keyboard('{Meta>}c{/Meta}')
    await eventually(() => copied !== undefined || errors.length > 0)
    expect(errors).toEqual([])
    expect(active).toBe(true)
    expect(pendingAtWrite).toBe(mode === 'worker')
    expect(trusted).toBe(true)
    expect(duringDispatch).toBe(true)
    expect(copied).toBe('activated')
    await saveScreenshot(`packaged-${mode}-selection-copy.png`, {
      element: terminal.element!,
    })
  },
)

it.for(['main', 'worker'] as const)(
  'copies a %s selection through the real browser clipboard',
  async (mode, { skip }) => {
    const clipboard = navigator.clipboard
    const chromium = /Chrom(e|ium)/.test(navigator.userAgent)
    if (chromium) expect(clipboard?.write).toBeTypeOf('function')
    if (!clipboard?.write || typeof ClipboardItem === 'undefined') {
      skip('Browser clipboard writes are unavailable')
      return
    }
    const button = document.createElement('button')
    button.textContent = 'Clipboard baseline'
    document.body.append(button)
    cleanups.push(() => button.remove())
    let baseline: Promise<void> | undefined
    button.addEventListener('click', () => {
      baseline = clipboard.write([
        new ClipboardItem({ 'text/plain': new Blob(['baseline'], { type: 'text/plain' }) }),
      ])
      void baseline.catch(() => {})
    })
    await userEvent.click(button)
    expect(baseline).toBeDefined()
    try {
      await baseline
    } catch (cause) {
      if (chromium || !(cause instanceof DOMException) || cause.name !== 'NotAllowedError')
        throw cause
      skip('Browser denies ordinary activated clipboard writes')
      return
    }
    const platform = Object.getOwnPropertyDescriptor(navigator, 'platform')
    Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
    cleanups.push(() => {
      if (platform) Object.defineProperty(navigator, 'platform', platform)
      else Reflect.deleteProperty(navigator, 'platform')
    })
    const terminal = await create(mode)
    await terminal.write('browser copy')
    await terminal.selectRange({ x: 0, y: 0 }, { x: 6, y: 0 })
    await eventually(() => terminal.submittedFrame?.selection !== undefined)
    const descriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
    let active = false
    let completed = false
    let text: string | undefined
    const errors: unknown[] = []
    terminal.on('error', (error) => errors.push(error))
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: (value: string) => {
          active = navigator.userActivation.isActive
          return clipboard.writeText(value).then(() => {
            text = value
            completed = true
          })
        },
        write: (items: ClipboardItem[]) => {
          active = navigator.userActivation.isActive
          const result = clipboard.write(items)
          return result.then(async () => {
            text = await (await items[0]!.getType('text/plain')).text()
            completed = true
          })
        },
      },
    })
    cleanups.push(() => {
      if (descriptor) Object.defineProperty(navigator, 'clipboard', descriptor)
      else Reflect.deleteProperty(navigator, 'clipboard')
    })
    terminal.focus()
    await userEvent.keyboard('{Meta>}c{/Meta}')
    await eventually(() => completed || errors.length > 0)
    expect(errors).toEqual([])
    expect(active).toBe(true)
    expect(text).toBe('browser')
    if (chromium) expect(await clipboard.readText()).toBe('browser')

    const output: string[] = []
    terminal.onData(({ bytes }) => output.push(new TextDecoder().decode(bytes)))
    for (const [command, start, expected] of [
      ['copy', 8, 'copy'],
      ['cut', 0, 'browser copy'],
    ] as const) {
      await terminal.selectRange({ x: start, y: 0 }, { x: 11, y: 0 })
      const event = await browserClipboardCommand(terminal, command)
      expect(event.handled).toBe(true)
      if (mode === 'main') expect(event.text).toBe(expected)
      if (mode === 'worker') await expect.poll(() => text).toBe(expected)
      if (chromium) await expect.poll(() => clipboard.readText()).toBe(expected)
      expect(await terminal.getSelection()).toBe(expected)
      expect(output).toEqual([])
    }
    expect(errors).toEqual([])
  },
)

const copyPlatforms = [
  { name: 'Mac', platform: 'MacIntel', modifiers: { metaKey: true } },
  { name: 'Linux', platform: 'Linux x86_64', modifiers: { ctrlKey: true, shiftKey: true } },
  { name: 'Windows', platform: 'Win32', modifiers: { ctrlKey: true, shiftKey: true } },
]

function stubPlatform(value: string): void {
  stubRendererNavigator({ platform: value, userAgent: '' })
  cleanups.push(restoreRendererNavigator)
}

function copyKey(terminal: TerminalApi, modifiers: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    bubbles: true,
    cancelable: true,
    code: 'KeyC',
    key: 'c',
    ...modifiers,
  })
  terminal.textarea!.dispatchEvent(event)
  terminal.textarea!.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyC', ...modifiers }))
  return event
}

describe.each(['main', 'worker'] as const)('%s copy callback', (mode) => {
  it('copies a selection made while the terminal is released', async () => {
    stubPlatform('Linux x86_64')
    const modifiers = { key: 'C', ctrlKey: true, shiftKey: true }
    const copied: string[] = []
    const terminal = await create(mode, (text) => {
      copied.push(text)
    })
    const output: string[] = []
    terminal.onData(({ bytes: data }) => output.push(new TextDecoder().decode(data)))
    await terminal.write('abcdef')
    expect(await terminal.releaseSurface()).toBe('released')
    await terminal.selectRange({ x: 0, y: 0 }, { x: 3, y: 0 })
    expect(terminal.submittedFrame?.selection).toBeUndefined()
    expect(copyKey(terminal, modifiers).defaultPrevented).toBe(true)
    await expect.poll(() => copied).toEqual(['abcd'])
    expect(output).toEqual([])

    await terminal.clearSelection()
    copyKey(terminal, modifiers)
    await expect.poll(() => output).toEqual(['\x1b[99;6u'])
    expect(copied).toEqual(['abcd'])
  })

  it.each(copyPlatforms)(
    'copies on $name and preserves plain Ctrl+C',
    async ({ platform, modifiers }) => {
      stubPlatform(platform)
      const copied: string[] = []
      const terminal = await create(mode, (text) => {
        copied.push(text)
      })
      const output: string[] = []
      const errors: unknown[] = []
      terminal.onData(({ bytes: data }) => output.push(new TextDecoder().decode(data)))
      terminal.on('error', (error) => errors.push(error))
      await terminal.write('copy callback')
      await terminal.selectRange({ x: 0, y: 0 }, { x: 3, y: 0 })
      await eventually(() => terminal.submittedFrame?.selection !== undefined)
      expect(copyKey(terminal, modifiers).defaultPrevented).toBe(true)
      await expect.poll(() => copied).toEqual(['copy'])
      expect(output).toEqual([])
      expect(errors).toEqual([])

      copyKey(terminal, { ctrlKey: true })
      await expect.poll(() => output).toEqual(['\u0003'])
      expect(copied).toEqual(['copy'])
      await terminal.clearSelection()
      await eventually(() => terminal.submittedFrame?.selection === undefined)
      copyKey(terminal, modifiers)
      copyKey(terminal, { ctrlKey: true })
      await expect.poll(() => output.filter((text) => text === '\u0003').length).toBeGreaterThan(1)
      expect(copied).toEqual(['copy'])
    },
  )
})

describe.each(['main', 'worker'] as const)('%s mouse override and browser Copy', (mode) => {
  it.each([
    { platform: 'MacIntel', altKey: true, shiftKey: false, owner: 'selection' },
    { platform: 'MacIntel', altKey: false, shiftKey: true, owner: 'selection' },
    { platform: 'Linux x86_64', altKey: true, shiftKey: false, owner: 'mouse' },
    { platform: 'Linux x86_64', altKey: false, shiftKey: true, owner: 'selection' },
    { platform: 'Win32', altKey: true, shiftKey: false, owner: 'mouse' },
    { platform: 'Win32', altKey: false, shiftKey: true, owner: 'selection' },
  ])(
    '$platform alt=$altKey shift=$shiftKey routes to $owner',
    async ({ platform, altKey, shiftKey, owner }) => {
      stubPlatform(platform)
      const terminal = await create(mode)
      await terminal.write('\x1b[?1049h\x1b[?1002h\x1b[?1006hselected text')
      await eventually(() => terminal.visibleLines()[0]?.startsWith('selected text') === true)
      const output: string[] = []
      terminal.onData(({ bytes }) => output.push(new TextDecoder().decode(bytes)))
      const modifiers = { altKey, shiftKey }
      pointer(terminal, 'pointerdown', 0, 1, modifiers)
      expect(terminal.diagnostics.pointerOwner).toBe(owner)
      pointer(terminal, 'pointermove', 8, 1, modifiers)
      pointer(terminal, 'pointerup', 8, 0, modifiers)
      if (owner === 'mouse') {
        await eventually(() => output.length > 1)
        expect(await terminal.getSelection()).toBeUndefined()
        return
      }
      await expect.poll(() => terminal.getSelection()).toBe('selected')
      expect((await terminal.selectionCoordinates())?.rectangle).toBe(false)
      expect(output).toEqual([])
    },
  )

  it('lets a program receive both Shift and Option and reserves a custom chord', async () => {
    stubPlatform('MacIntel')
    const terminal = await create(mode, undefined, (event) => event.shiftKey && event.altKey)
    await terminal.write('\x1b[?1002h\x1b[?1006hselected text')
    await eventually(() => terminal.visibleLines()[0]?.startsWith('selected text') === true)
    const output: string[] = []
    terminal.onData(({ bytes }) => output.push(new TextDecoder().decode(bytes)))
    pointer(terminal, 'pointerdown', 0, 1, { altKey: true })
    pointer(terminal, 'pointerup', 0, 0, { altKey: true })
    pointer(terminal, 'pointerdown', 0, 1, { shiftKey: true })
    pointer(terminal, 'pointerup', 0, 0, { shiftKey: true })
    await expect
      .poll(() => output)
      .toEqual(['\x1b[<8;1;1M', '\x1b[<8;1;1m', '\x1b[<4;1;1M', '\x1b[<4;1;1m'])
    const chord = { altKey: true, shiftKey: true }
    pointer(terminal, 'pointerdown', 0, 1, chord)
    pointer(terminal, 'pointermove', 8, 1, chord)
    pointer(terminal, 'pointerup', 8, 0, chord)
    await expect.poll(async () => (await terminal.selectionCoordinates())?.rectangle).toBe(true)
    expect(output).toHaveLength(4)
  })

  it.each(['copy', 'cut'] as const)(
    'keeps browser %s local to the focused selection and honors the custom writer',
    async (command) => {
      const copied: string[] = []
      const terminal = await create(mode, (text) => {
        copied.push(text)
      })
      await terminal.write('menu text')
      await terminal.selectRange({ x: 0, y: 0 }, { x: 3, y: 0 })
      const event = await browserClipboardCommand(terminal, command)
      expect(event.handled).toBe(true)
      expect(event.text).toBe('')
      await expect.poll(() => copied).toEqual(['menu'])
      const textarea = terminal.textarea!
      expect(textarea.selectionEnd).toBeGreaterThan(textarea.selectionStart)
      terminal.blur()
      expect(textarea.value).toBe('')
      await terminal.clearSelection()
      expect((await browserClipboardCommand(terminal, command)).handled).toBe(false)
      expect(copied).toEqual(['menu'])
    },
  )
})

async function browserClipboardCommand(terminal: TerminalApi, command: 'copy' | 'cut' = 'copy') {
  const button = document.createElement('button')
  button.textContent = command
  document.body.append(button)
  cleanups.push(() => button.remove())
  const result = { handled: false, text: '' }
  terminal.textarea!.addEventListener(
    command,
    (event) => {
      result.handled = event.defaultPrevented
      result.text = event.clipboardData?.getData('text/plain') ?? ''
    },
    { once: true },
  )
  button.onclick = () => {
    terminal.focus()
    document.execCommand(command)
  }
  await userEvent.click(button)
  return result
}

it('writes current plain text to browser Copy without the asynchronous clipboard API', async () => {
  const terminal = await create('main')
  await terminal.write('before')
  await terminal.selectRange({ x: 0, y: 0 }, { x: 5, y: 0 })
  await terminal.write('\rafter!')
  expect(await browserClipboardCommand(terminal)).toEqual({ handled: true, text: 'after!' })
  const textarea = terminal.textarea!
  const data = new DataTransfer()
  const event = new ClipboardEvent('copy', { bubbles: true, cancelable: true, clipboardData: data })
  Object.defineProperty(event, 'clipboardData', { value: data })
  data.setData('text/plain', 'other')
  terminal.blur()
  textarea.dispatchEvent(event)
  expect(event.defaultPrevented).toBe(false)
  terminal.focus()
  event.preventDefault()
  textarea.dispatchEvent(event)
  expect(data.getData('text/plain')).toBe('other')
})

it('offers Copy at the right-click point and keeps the menu selection out of typed text', async () => {
  stubPlatform('MacIntel')
  const terminal = await create('main')
  await terminal.write('right click')
  await eventually(() => terminal.visibleLines()[0]?.startsWith('right click') === true)
  pointer(terminal, 'pointerdown', 0, 1, { altKey: true })
  pointer(terminal, 'pointermove', 6, 1, { altKey: true })
  pointer(terminal, 'pointerup', 6, 0, { altKey: true })
  expect((await terminal.selectionCoordinates())?.rectangle).toBe(true)
  const textarea = terminal.textarea!
  const canvas = terminal.canvas!
  let menuTarget: Element | null = null
  terminal.element!.addEventListener(
    'contextmenu',
    (event) => {
      menuTarget = document.elementFromPoint(event.clientX, event.clientY)
    },
    { once: true },
  )
  await page.elementLocator(canvas).click({ button: 'right', position: { x: 28, y: 10 } })
  expect(menuTarget).toBe(textarea)
  expect(textarea.selectionEnd).toBeGreaterThan(textarea.selectionStart)
  await expect.poll(() => textarea.style.pointerEvents).toBe('none')
  const output: string[] = []
  terminal.onData(({ bytes }) => output.push(new TextDecoder().decode(bytes)))
  await userEvent.keyboard('x')
  expect(output).toEqual(['x'])
})
