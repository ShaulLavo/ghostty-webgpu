import { expect, expectTypeOf, it, vi } from 'vitest'
import { cdp, server, userEvent } from 'vitest/browser'
import type { TerminalApi } from 'ghostty-webgpu'
import { EventEmitter } from '../../term/events.js'
import { SearchPhase, type TerminalSearchEvent } from '../../term/search-types.js'
import { createFindBar } from '../../../site/src/examples/find.js'

type FindTerminal = Parameters<typeof createFindBar>[0]

function fixture() {
  const slot = document.createElement('div')
  const grid = document.createElement('textarea')
  document.body.append(slot, grid)
  const events = new EventEmitter<TerminalSearchEvent>()
  const terminal = {
    element: slot,
    search: vi.fn<FindTerminal['search']>(),
    searchNext: vi.fn<FindTerminal['searchNext']>(),
    searchPrevious: vi.fn<FindTerminal['searchPrevious']>(),
    clearSearch: vi.fn<FindTerminal['clearSearch']>(),
    focus: () => grid.focus(),
    on: (type, listener) => {
      expect(type).toBe('search')
      return events.subscribe(listener)
    },
  } satisfies FindTerminal
  const bar = createFindBar(terminal, slot)
  const input = bar.element.querySelector('input')!
  const status = bar.element.querySelector('output')!
  const button = (name: string) =>
    bar.element.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!
  const emit = (values: Partial<TerminalSearchEvent> = {}) =>
    events.emit({
      query: input.value,
      phase: SearchPhase.complete,
      count: 3,
      index: 0,
      alternateScreen: false,
      revision: 1,
      spans: [],
      ...values,
    })
  const edit = (text: string, isComposing = false) => {
    input.value = text
    input.dispatchEvent(new InputEvent('input', { isComposing }))
  }
  return {
    bar,
    terminal,
    grid,
    slot,
    input,
    status,
    button,
    edit,
    emit,
    events,
    [Symbol.dispose]() {
      bar.dispose()
      grid.remove()
      slot.remove()
    },
  }
}

it('opens on demand and navigates with the keyboard without forwarding keys to the host', async () => {
  expectTypeOf<TerminalApi<'sync'>>().toExtend<FindTerminal>()
  expectTypeOf<TerminalApi<'async'>>().toExtend<FindTerminal>()
  using f = fixture()
  expect(f.bar.element.hidden).toBe(true)
  expect(f.events.hasListeners).toBe(false)
  f.grid.focus()
  f.bar.open()
  expect(document.activeElement).toBe(f.input)
  expect(f.input.getAttribute('aria-label')).toBe('Find in terminal')
  await userEvent.keyboard('log')
  expect(f.terminal.search).toHaveBeenLastCalledWith('log')
  f.emit({ index: 1 })
  expect(f.status.textContent).toBe('2 of 3')
  f.bar.open()
  expect(f.input.selectionEnd).toBe(3)
  expect(f.input.selectionStart).toBe(0)
  const leaked = vi.fn()
  f.slot.addEventListener('keydown', leaked)
  await userEvent.keyboard('{Enter}{Shift>}{Enter}{/Shift}{Escape}')
  expect(f.terminal.searchNext).toHaveBeenCalledOnce()
  expect(f.terminal.searchPrevious).toHaveBeenCalledOnce()
  expect(leaked.mock.calls.map(([event]) => event.key)).toEqual(['Shift'])
  expect(document.activeElement).toBe(f.grid)
  expect(f.bar.element.hidden).toBe(true)
  expect(f.events.hasListeners).toBe(false)
  expect(f.terminal.clearSearch).toHaveBeenCalledOnce()
  f.bar.open()
  expect(f.input.value).toBe('')
  expect(f.status.textContent).toBe('')
})

it('shows active-screen progress and keeps incomplete counts out of the total', () => {
  using f = fixture()
  f.slot.style.width = '280px'
  f.bar.open()
  const next = f.button('Next match')
  const previous = f.button('Previous match')
  f.edit('abc')
  expect(next.disabled).toBe(true)
  f.emit({ phase: SearchPhase.searching, index: null })
  expect(f.status.textContent).toBe('3 found so far')
  f.emit({ alternateScreen: true, index: null, count: 0 })
  expect(f.status.textContent).toBe('Alternate screen · No matches')
  expect(previous.disabled).toBe(true)
  f.emit()
  previous.click()
  next.click()
  expect(f.terminal.searchPrevious).toHaveBeenCalledOnce()
  expect(f.terminal.searchNext).toHaveBeenCalledOnce()
  f.emit({ phase: SearchPhase.limited, alternateScreen: true })
  expect(f.status.textContent).toBe('Alternate screen · Incomplete. Refine your search.')
  expect(f.slot.scrollWidth).toBe(f.slot.clientWidth)
  expect(f.status.getBoundingClientRect().top).toBeGreaterThan(
    f.input.getBoundingClientRect().bottom,
  )
  expect(next.disabled).toBe(true)
  f.emit({ phase: SearchPhase.error })
  expect(f.status.textContent).toBe('Search failed')
  f.edit('')
  expect(f.terminal.clearSearch).toHaveBeenCalledOnce()
  expect(f.status.textContent).toBe('')
  f.button('Close find').click()
  expect(f.terminal.clearSearch).toHaveBeenCalledOnce()
  expect(document.activeElement).toBe(f.grid)
})

it('leaves Enter and Escape to the IME and searches committed text only once', () => {
  using f = fixture()
  f.bar.open()
  f.edit('a')
  f.emit()
  f.input.dispatchEvent(new CompositionEvent('compositionstart'))
  f.edit('an', true)
  const key = (name: string, init: KeyboardEventInit = {}) =>
    f.input.dispatchEvent(
      new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...init }),
    )
  expect(key('Escape')).toBe(true)
  expect(key('Enter')).toBe(true)
  expect(f.terminal.search).toHaveBeenCalledOnce()
  f.edit('a猫', true)
  f.input.dispatchEvent(new CompositionEvent('compositionend', { data: '猫' }))
  f.edit('a猫')
  expect(f.terminal.search.mock.calls).toEqual([['a'], ['a猫']])
  f.emit()
  expect(key('Enter', { keyCode: 229 })).toBe(true)
  expect(key('Escape', { isComposing: true })).toBe(true)
  expect(f.terminal.searchNext).not.toHaveBeenCalled()
  expect(f.bar.element.hidden).toBe(false)
})

it('handles native composition and commit in Chromium', async () => {
  if (server.browser !== 'chromium') return
  using f = fixture()
  f.bar.open()
  await cdp().send('Input.imeSetComposition', { text: 'neko', selectionStart: 4, selectionEnd: 4 })
  expect(f.terminal.search).not.toHaveBeenCalled()
  await cdp().send('Input.insertText', { text: '猫' })
  expect(f.terminal.search.mock.calls).toEqual([['猫']])
})

it('ignores replaced results and command failures, including across reopen', async () => {
  using f = fixture()
  f.bar.open()
  f.terminal.search.mockRejectedValueOnce(new Error('old query'))
  f.edit('a')
  f.edit('ab')
  f.emit()
  f.emit({ query: 'a', count: 9 })
  await Promise.resolve()
  expect(f.status.textContent).toBe('1 of 3')
  f.terminal.searchNext.mockRejectedValueOnce(new Error('old request'))
  f.button('Next match').click()
  f.bar.close()
  f.bar.open()
  f.edit('ab')
  f.emit()
  await Promise.resolve()
  expect(f.status.textContent).toBe('1 of 3')
  f.terminal.search.mockRejectedValueOnce(new Error('worker'))
  f.edit('abc')
  await expect.poll(() => f.status.textContent).toBe('Search failed')
  f.terminal.search.mockImplementationOnce(() => {
    throw new Error('local')
  })
  f.edit('abcd')
  expect(f.status.textContent).toBe('Search failed')
  f.terminal.clearSearch.mockRejectedValueOnce(new Error('stale clear'))
  f.bar.close()
  f.bar.open()
  await Promise.resolve()
  expect(f.status.textContent).toBe('')
})

it('releases an active search, its subscription and controls on disposal', () => {
  using f = fixture()
  f.bar.open()
  f.edit('<b>  </b>')
  expect(f.terminal.search).toHaveBeenCalledWith('<b>  </b>')
  f.emit()
  f.bar.dispose()
  f.bar.dispose()
  f.bar.open()
  f.edit('ignored')
  expect(f.events.hasListeners).toBe(false)
  expect(f.slot.childElementCount).toBe(0)
  expect(f.terminal.search).toHaveBeenCalledOnce()
  expect(f.terminal.clearSearch).toHaveBeenCalledOnce()
})

it('drops the query and controls when the session cancels a search', () => {
  using f = fixture()
  f.bar.open()
  f.edit('build')
  f.emit({})
  f.emit({ phase: SearchPhase.idle, query: '', count: 0, index: null })
  expect(f.input.value).toBe('')
  expect(f.status.textContent).toBe('')
  expect(f.button('Next match').disabled).toBe(true)
  expect(f.button('Previous match').disabled).toBe(true)
  expect(f.terminal.clearSearch).not.toHaveBeenCalled()
})
