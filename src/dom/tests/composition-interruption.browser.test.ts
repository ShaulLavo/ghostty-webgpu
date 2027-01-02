import { afterAll, beforeAll, expect, it, onTestFinished, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { GhosttyRuntime } from '../../core/runtime.js'
import { InputDecision, TerminalInputType } from '../../extensions/types.js'
import { RendererMode } from '../../render/shared/types.js'
import { Terminal } from '../terminal.js'

let runtime: GhosttyRuntime
const final = '你好'
beforeAll(async () => {
  runtime = await GhosttyRuntime.create()
})
afterAll(() => runtime.dispose())

async function open(
  decision: InputDecision = InputDecision.pass,
  onCommit?: (terminal: Terminal) => void,
) {
  const host = document.createElement('div')
  host.style.cssText = 'width:360px;height:180px'
  document.body.append(host)
  const terminal = await Terminal.create({
    runtime: { kind: 'borrowed', runtime },
    rendererMode: RendererMode.canvas2dFillText,
  })
  onTestFinished(() => {
    terminal.dispose()
    host.remove()
  })
  await terminal.open(host)
  const offers: string[] = []
  const output: string[] = []
  const errors: unknown[] = []
  terminal.on('error', (event) => errors.push(event.cause))
  terminal.onData(({ bytes }) => output.push(new TextDecoder().decode(bytes)))
  terminal.connectInput((event) => {
    if (event.type !== TerminalInputType.composition) return InputDecision.pass
    offers.push(event.text)
    onCommit?.(terminal)
    return decision
  })
  terminal.focus()
  const field = terminal.textarea!
  expect(document.activeElement).toBe(field)
  return { terminal, field, offers, output, errors }
}

function edit(field: HTMLTextAreaElement, text: string, inputType = 'insertText') {
  field.value = text
  field.dispatchEvent(
    new InputEvent('input', {
      inputType,
      data: text,
      isComposing: inputType === 'insertCompositionText',
    }),
  )
}

function compose(field: HTMLTextAreaElement, preedit = 'nihao') {
  field.dispatchEvent(new CompositionEvent('compositionstart'))
  edit(field, preedit, 'insertCompositionText')
}

function finish(field: HTMLTextAreaElement) {
  field.value = final
  field.dispatchEvent(new CompositionEvent('compositionend', { data: final }))
}

function hide() {
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  document.dispatchEvent(new Event('visibilitychange'))
  return () => {
    visibility.mockRestore()
    document.dispatchEvent(new Event('visibilitychange'))
  }
}

const nextTurn = () => new Promise<void>((resolve) => setTimeout(resolve))

it.each([
  { blur: true, hidden: false, decision: InputDecision.pass },
  { blur: false, hidden: true, decision: InputDecision.pass },
  { blur: true, hidden: true, decision: InputDecision.claim },
  { blur: false, hidden: true, decision: InputDecision.claim },
])(
  'settles a finalized composition on blur=$blur hidden=$hidden before $decision',
  async ({ blur, hidden, decision }) => {
    const { terminal, field, offers, output, errors } = await open(decision)
    compose(field)
    finish(field)
    if (blur) terminal.blur()
    const show = hidden ? hide() : undefined
    try {
      expect(offers).toEqual([final])
      edit(field, final)
      await nextTurn()
      expect(offers).toEqual([final])
      expect(output).toEqual(decision === InputDecision.pass ? [final] : [])
      expect(errors).toEqual([])
    } finally {
      show?.()
    }
    terminal.focus()
    field.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertText', data: final }))
    edit(field, final)
    expect(output).toEqual(decision === InputDecision.pass ? [final, final] : [final])
  },
)

it.each(['matching preedit', 'input before end', 'final input', 'deferred commit'])(
  'ignores a late edit on the previous terminal after %s',
  async (order) => {
    const second = await open()
    const first = await open()
    compose(first.field, order === 'matching preedit' ? final : 'nihao')
    if (order === 'input before end') edit(first.field, final)
    finish(first.field)
    if (order === 'final input') edit(first.field, final)
    if (order === 'deferred commit') await nextTurn()
    expect(first.output).toEqual([final])
    second.terminal.focus()
    expect(document.activeElement).toBe(second.field)
    first.field.dispatchEvent(
      new InputEvent('beforeinput', { inputType: 'insertText', data: final }),
    )
    edit(first.field, final)
    edit(second.field, final)
    await nextTurn()
    expect(first.offers).toEqual([final])
    expect(first.output).toEqual([final])
    expect(second.offers).toEqual([])
    expect(second.output).toEqual([final])
  },
)

it.each(['dispose', 'reset'] as const)(
  'allows an input owner to %s during blur',
  async (action) => {
    const { terminal, field, offers, output, errors } = await open(InputDecision.claim, (t) =>
      t[action](),
    )
    compose(field)
    finish(field)
    terminal.blur()
    await nextTurn()
    expect(offers).toEqual([final])
    expect(output).toEqual([])
    expect(errors).toEqual([])
  },
)

it('restores editing keys when paste clears a preedit without compositionend', async () => {
  const { terminal, field, offers, output } = await open()
  terminal.write('\x1b[?2004h')
  const preedit = terminal.element!.querySelector<HTMLElement>('.ghostty-webgpu-composition')!
  compose(field)
  expect(preedit.hidden).toBe(false)

  const clipboardData = new DataTransfer()
  clipboardData.setData('text/plain', 'X\nY')
  const paste = new ClipboardEvent('paste', { clipboardData, cancelable: true })
  Object.defineProperty(paste, 'clipboardData', { value: clipboardData })
  field.dispatchEvent(paste)
  expect(paste.defaultPrevented).toBe(true)
  expect(field.value).toBe('')
  expect.soft(preedit.hidden).toBe(true)

  await userEvent.keyboard('{ArrowLeft}{Backspace}{Enter}')
  expect(output.join('')).toBe('\x1b[200~X\nY\x1b[201~\x1b[D\x7f\r')
  expect(offers).toEqual([])
})

it('cancels an unfinished preedit and accepts the next identical composition', async () => {
  const { terminal, field, offers, output } = await open()
  compose(field, final)
  terminal.blur()
  finish(field)
  edit(field, final)
  await nextTurn()
  expect(offers).toEqual([])
  expect(output).toEqual([])
  terminal.focus()
  compose(field, final)
  finish(field)
  expect(output).toEqual([final])
})

it.each(['dispose', 'reset'] as const)(
  'does not submit pending input on explicit %s',
  async (action) => {
    const { terminal, field, offers, output } = await open()
    compose(field)
    finish(field)
    terminal[action]()
    await nextTurn()
    expect(offers).toEqual([])
    expect(output).toEqual([])
  },
)

it('does not let a trailing input reenter the pending claim during blur', async () => {
  const { terminal, field, offers, output } = await open(InputDecision.claim, (current) => {
    edit(current.textarea!, final)
  })
  compose(field)
  finish(field)
  terminal.blur()
  await nextTurn()
  expect(offers).toEqual([final])
  expect(output).toEqual([])
  terminal.focus()
  edit(field, final)
  expect(output).toEqual([final])
})

it.each([
  { windowBlur: true, decision: InputDecision.pass },
  { windowBlur: true, decision: InputDecision.claim },
  { windowBlur: false, decision: InputDecision.pass },
  { windowBlur: false, decision: InputDecision.claim },
])(
  'keeps the old input route retired with windowBlur=$windowBlur and $decision',
  async ({ windowBlur, decision }) => {
    const { terminal, field, offers, output } = await open(decision)
    compose(field)
    finish(field)
    if (windowBlur) window.dispatchEvent(new Event('blur'))
    else terminal.blur()
    const undo = new InputEvent('beforeinput', { inputType: 'historyUndo', cancelable: true })
    undo.preventDefault()
    field.dispatchEvent(undo)
    edit(field, final)
    const first = decision === InputDecision.pass ? [final] : []
    expect(offers).toEqual([final])
    expect(output).toEqual(first)
    if (windowBlur) window.dispatchEvent(new Event('focus'))
    else terminal.focus()
    edit(field, final)
    expect(output).toEqual(first.concat(final))
  },
)

it('keeps a new composition started by a claimant that regains focus', async () => {
  let first = true
  const { field, offers, output, errors } = await open(InputDecision.claim, (current) => {
    if (!first) return
    first = false
    window.dispatchEvent(new Event('focus'))
    compose(current.textarea!)
    finish(current.textarea!)
  })
  compose(field)
  finish(field)
  window.dispatchEvent(new Event('blur'))
  await nextTurn()
  expect(offers).toEqual([final, final])
  compose(field)
  window.dispatchEvent(new Event('blur'))
  finish(field)
  await nextTurn()
  expect(offers).toEqual([final, final])
  expect(errors).toEqual([])
  expect(output).toEqual([])
  window.dispatchEvent(new Event('focus'))
})

it.each([InputDecision.claim, InputDecision.pass])(
  'keeps a labelled composition tail separate from a fresh edit after refocus (%s)',
  async (decision) => {
    const { terminal, field, offers, output } = await open(decision)
    compose(field)
    finish(field)
    terminal.blur()
    terminal.focus()
    field.value = final
    field.dispatchEvent(
      new InputEvent('input', { inputType: 'insertCompositionText', data: final }),
    )
    const accepted = decision === InputDecision.pass ? [final] : []
    expect(offers).toEqual([final])
    expect(output).toEqual(accepted)
    edit(field, final)
    expect(output).toEqual(accepted.concat(final))
  },
)

it.each(['', 'insertReplacementText', 'insertFromComposition'])(
  'drops a late %j edit after a composition loses focus and accepts a fresh edit',
  async (inputType) => {
    const { terminal, field, output } = await open()
    compose(field)
    finish(field)
    terminal.blur()
    edit(field, final, inputType)
    expect(output).toEqual([final])
    expect(field.value).toBe('')
    terminal.focus()
    edit(field, final)
    expect(output).toEqual([final, final])
  },
)

it('sends a committed composition when its owner moves focus and passes', async () => {
  const other = await open()
  const { field, output } = await open(InputDecision.pass, () => other.terminal.focus())
  compose(field)
  finish(field)
  await nextTurn()
  expect(document.activeElement).toBe(other.field)
  expect(output).toEqual([final])
  expect(other.output).toEqual([])
})

it.each([
  { name: 'RIS', sequence: '\x1bc' },
  { name: 'DECSTR', sequence: '\x1b[!p' },
])('keeps a composition across $name from the program', async ({ sequence }) => {
  const { terminal, field, output } = await open()
  compose(field)
  terminal.writeAndReadGeometry(sequence)
  finish(field)
  await nextTurn()
  expect(output).toEqual([final])
})

it('drops a composition when the page calls reset', async () => {
  const { terminal, field, output } = await open()
  compose(field)
  terminal.reset()
  finish(field)
  await nextTurn()
  expect(output).toEqual([])
})
