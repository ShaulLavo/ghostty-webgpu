import { afterAll, beforeAll, expect, it, onTestFinished } from 'vitest'
import { GhosttyRuntime } from '../../core/runtime.js'
import { InputDecision, TerminalInputType } from '../../extensions/types.js'
import { RendererMode } from '../../render/shared/types.js'
import { Terminal } from '../terminal.js'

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

async function setup() {
  const iframe = document.createElement('iframe')
  iframe.style.cssText = 'width:510px;height:300px'
  document.body.append(iframe)
  const other = iframe.contentDocument!
  const first = container(document)
  const second = container(other)
  const terminal = await Terminal.create({
    runtime: { kind: 'borrowed', runtime },
    rendererMode: RendererMode.canvas2dFillText,
    scrollbar: false,
  })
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
    return InputDecision.pass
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

it('retires the outgoing field before an earlier pagehide listener starts recovery', async () => {
  const { terminal, first, second, other, input } = await setup()
  const view = other.defaultView!
  let attached: boolean | undefined
  let recovery: Promise<void> | undefined
  view.addEventListener(
    'pagehide',
    () => {
      attached = Boolean(terminal.element)
      recovery = terminal.moveTo(first)
    },
    { once: true },
  )
  await terminal.moveTo(second)
  terminal.focus()
  const old = terminal.textarea!
  view.dispatchEvent(new PageTransitionEvent('pagehide'))
  await recovery
  expect(attached).toBe(false)
  expect(old.isConnected).toBe(true)
  edit(old, 'late')
  expect(input).toEqual([])
  await checkFrame(terminal, first)
})
