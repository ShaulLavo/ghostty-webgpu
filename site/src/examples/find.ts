import {
  SearchPhase,
  type TerminalApi,
  type TerminalSearchEvent,
  type GhosttyWebGpuTerminalSubscription,
} from 'ghostty-webgpu'
import { failed, findControls, searching, statusLabel } from './find-utils.js'

// Some browsers send Enter during IME composition with only this legacy key code.
const composingKeyCode = 229
const searchEvent = 'search'
const Key = { enter: 'Enter', escape: 'Escape', find: 'F3' } as const

type FindTerminal = Pick<
  TerminalApi,
  'search' | 'searchNext' | 'searchPrevious' | 'clearSearch' | 'focus' | 'element'
> & {
  on(
    type: typeof searchEvent,
    listener: (event: TerminalSearchEvent) => void,
  ): GhosttyWebGpuTerminalSubscription
}

export interface FindBar {
  readonly element: HTMLDivElement
  open(): void
  close(): void
  dispose(): void
}

/** Mount a hidden bar outside the grid. The app decides when to open it. */
export function createFindBar(terminal: FindTerminal, container: HTMLElement): FindBar {
  const { element, input, status, previous, next, dismiss } = findControls(container.ownerDocument)
  const listeners = new AbortController()
  const { signal } = listeners
  let subscription: GhosttyWebGpuTerminalSubscription | undefined
  let composing = false
  let query = ''
  let command = 0

  function show(label: string, canNavigate = false): void {
    if (status.textContent !== label) status.textContent = label
    const disabled = !canNavigate
    if (next.disabled === disabled) return
    previous.disabled = disabled
    next.disabled = disabled
  }

  function update(event: TerminalSearchEvent): void {
    if (!subscription) return
    if (event.phase === SearchPhase.idle) {
      command++
      query = ''
      input.value = ''
      show('')
      return
    }
    if (!query || event.query !== query) return
    const active = event.phase === SearchPhase.complete || event.phase === SearchPhase.searching
    show(statusLabel(event), active && event.count > 0)
  }

  async function run(action: () => void | Promise<void>): Promise<void> {
    const owner = subscription
    const current = ++command
    try {
      await action()
    } catch {
      if (owner && owner === subscription && current === command) show(failed)
    }
  }

  function submit(): void {
    if (!subscription || composing || input.value === query) return
    query = input.value
    show(query ? searching : '')
    void run(() => (query ? terminal.search(query) : terminal.clearSearch()))
  }

  function navigate(backward: boolean): void {
    if (composing || next.disabled) return
    void run(() => (backward ? terminal.searchPrevious() : terminal.searchNext()))
  }

  function open(): void {
    if (signal.aborted) return
    subscription ??= terminal.on(searchEvent, update)
    element.hidden = false
    input.focus()
    if (!composing) input.select()
  }

  function close(): void {
    if (!subscription) return
    subscription.dispose()
    subscription = undefined
    element.hidden = true
    composing = false
    input.value = ''
    show('')
    if (!query) return
    query = ''
    void run(() => terminal.clearSearch())
  }

  function dismissBar(): void {
    close()
    terminal.focus()
  }

  function keydown(event: KeyboardEvent): void {
    if (composing || event.isComposing || event.keyCode === composingKeyCode) return
    const enter = event.key === Key.enter && event.target === input
    if (!enter && event.key !== Key.escape) return
    event.preventDefault()
    event.stopPropagation()
    if (enter) return navigate(event.shiftKey)
    dismissBar()
  }

  input.addEventListener(
    'compositionstart',
    () => {
      composing = true
    },
    { signal },
  )
  input.addEventListener(
    'compositionend',
    () => {
      composing = false
      submit()
    },
    { signal },
  )
  input.addEventListener(
    'input',
    (event) => {
      if (!event.isComposing) submit()
    },
    { signal },
  )
  terminal.element?.addEventListener(
    'keydown',
    (event) => {
      if (event.key !== Key.find || event.isComposing || event.keyCode === composingKeyCode) return
      event.preventDefault()
      event.stopPropagation()
      open()
    },
    { capture: true, signal },
  )
  element.addEventListener('keydown', keydown, { signal })
  previous.addEventListener('click', () => navigate(true), { signal })
  next.addEventListener('click', () => navigate(false), { signal })
  dismiss.addEventListener('click', dismissBar, { signal })
  show('')
  container.append(element)
  return {
    element,
    open,
    close,
    dispose() {
      listeners.abort()
      close()
      element.remove()
    },
  }
}
