import { mountHandles, type HandleSource } from './handles.js'
import type { TerminalSelectionController } from '../selection.js'
import { createGhosttyError } from '../../core/error.js'

type TouchRelease = ReturnType<TerminalSelectionController['release']>

/** Customize the supplied controls or replace them with your own click targets. */
export interface TerminalTouchMenu {
  readonly element: HTMLDivElement
  readonly signal: AbortSignal
  readonly copy?: (event: MouseEvent) => void
  readonly paste?: (event: MouseEvent) => void
  readonly dismiss: () => void
}

interface MenuHost {
  readonly root: HTMLElement
  readonly textarea: HTMLTextAreaElement
  readonly signal: AbortSignal
  readonly view: Window
  readonly customize?: (menu: TerminalTouchMenu) => void
  capture(signal: AbortSignal): () => boolean
  canPaste(): boolean
  hasSelection(): boolean
  copy(): Promise<void>
  paste(text: string): void
  onError(cause: unknown, operation: string): void
}

function position(menu: HTMLElement, event: PointerEvent, view: Window, gap = 24): number {
  const viewport = view.visualViewport
  const left = viewport?.offsetLeft ?? 0
  const top = viewport?.offsetTop ?? 0
  const right = left + (viewport?.width ?? view.innerWidth)
  const bottom = top + (viewport?.height ?? view.innerHeight)
  menu.style.left = '0px'
  menu.style.top = '0px'
  const origin = menu.getBoundingClientRect()
  const { width, height } = origin
  let zoom = menu.currentCSSZoom
  if (!zoom) {
    // WebKit rounds offsetWidth. A difference cancels custom margins and translations.
    const reference = 100
    menu.style.left = `${reference}px`
    zoom = (menu.getBoundingClientRect().left - origin.left) / reference || 1
  }
  const margin = 6
  const above = event.clientY - gap - height
  const y = above < top + margin ? event.clientY + gap : above
  const x = Math.max(left + margin, Math.min(event.clientX - width / 2, right - width - margin))
  const clampedY = Math.max(top + margin, Math.min(y, bottom - height - margin))
  menu.style.left = `${(x - origin.left) / zoom}px`
  menu.style.top = `${(clampedY - origin.top) / zoom}px`
  return zoom
}

function button(menu: TerminalTouchMenu, label: string, action: (event: MouseEvent) => void) {
  const item = menu.element.ownerDocument.createElement('button')
  item.type = 'button'
  item.textContent = label
  item.style.cssText =
    'appearance:none;border:0;background:transparent;color:inherit;font:inherit;min-height:44px;padding:0 18px;cursor:pointer'
  if (menu.element.firstChild) item.style.borderInlineStart = '1px solid #8886'
  item.addEventListener('click', action, { signal: menu.signal })
  menu.element.append(item)
}

function watchDismissal(
  { root, view, textarea }: MenuHost,
  element: HTMLElement,
  signal: AbortSignal,
  dismiss: () => void,
): void {
  const capture = { capture: true, signal }
  // A closed shadow root hides the inner path. Each boundary handles its own outside presses.
  function watchOutside(target: EventTarget, inside: Element) {
    const outside = (event: Event) => {
      if (event.composedPath().includes(inside)) return
      if (event.type === 'keydown' && (event as KeyboardEvent).key === 'Tab') return
      dismiss()
    }
    target.addEventListener('pointerdown', outside, capture)
    target.addEventListener('keydown', outside, capture)
  }

  root.addEventListener(
    'keydown',
    (event) => {
      if (event.key === 'Escape') dismiss()
      // Leave Tab navigation to the browser while the menu is open.
      if (event.key === 'Tab' && event.target === textarea) event.stopPropagation()
    },
    capture,
  )
  view.addEventListener('blur', dismiss, { signal })
  view.addEventListener('resize', dismiss, { signal })
  view.visualViewport?.addEventListener('resize', dismiss, { signal })
  view.visualViewport?.addEventListener('scroll', dismiss, { signal })
  // Scroll events do not bubble. Only ancestors can move the menu's anchor.
  let inside: Element = element
  let node: Node | null = root
  while (node) {
    node.addEventListener('scroll', dismiss, { signal })
    if (node instanceof ShadowRoot) {
      watchOutside(node, inside)
      inside = node.host
      node = node.host
      continue
    }
    node = node.parentNode
  }
  watchOutside(view, inside)
}

export class TouchMenuController {
  private current?: AbortController
  private element?: HTMLElement
  refresh?: () => void

  contains(event: PointerEvent): boolean {
    return this.element !== undefined && event.composedPath().includes(this.element)
  }

  constructor(private readonly host: MenuHost) {
    host.signal.addEventListener('abort', () => this.cancel(), { once: true })
  }

  cancel(): void {
    this.current?.abort()
    this.current = undefined
  }

  readonly open = async (
    event: PointerEvent,
    release: TouchRelease,
    handles?: HandleSource,
  ): Promise<void> => {
    this.cancel()
    const { root, signal: lifetime } = this.host
    if (lifetime.aborted) return
    const controller = new AbortController()
    this.current = controller
    const { signal } = controller
    const element = root.ownerDocument.createElement('div')
    const dismiss = () => {
      const restore = element.matches(':focus-within')
      controller.abort()
      if (restore && !lifetime.aborted) this.host.textarea.focus({ preventScroll: true })
    }
    this.element = element
    signal.addEventListener(
      'abort',
      () => {
        if (this.element === element) {
          this.element = undefined
          this.refresh = undefined
        }
        element.remove()
      },
      { once: true },
    )
    watchDismissal(this.host, element, signal, dismiss)
    try {
      // Selection reports stale worker projections itself. Paste still works after a redraw.
      await Promise.resolve(release).catch(() => {})
      if (signal.aborted || !root.isConnected) return dismiss()
      this.mount(element, event, signal, dismiss, handles)
    } catch (cause) {
      dismiss()
      this.host.onError(cause, 'input.touchMenu')
    }
  }

  private mount(
    element: HTMLDivElement,
    event: PointerEvent,
    signal: AbortSignal,
    dismiss: () => void,
    handles?: HandleSource,
  ) {
    const { root, view, customize } = this.host
    element.role = 'group'
    element.ariaLabel = 'Terminal clipboard'
    element.className = 'ghostty-webgpu-touch-menu'
    element.popover = 'manual'
    element.style.cssText =
      'position:fixed;inset:auto;width:max-content;margin:0;padding:0;border:1px solid #8885;border-radius:14px;box-shadow:0 3px 16px #0003;background:Canvas;color:CanvasText;color-scheme:light dark;font:500 16px system-ui;display:flex;user-select:none;touch-action:manipulation'
    // A compatibility mousedown can blur the input and close the software keyboard.
    element.addEventListener('mousedown', (e) => e.preventDefault(), { signal })
    const action = (run: () => Promise<void>, operation: string) => (click: MouseEvent) => {
      if (
        signal.aborted ||
        !click.isTrusted ||
        click.type !== 'click' ||
        !click.composedPath().includes(element)
      )
        return
      dismiss()
      void run().catch((cause: unknown) => this.host.onError(cause, operation))
    }
    const current = this.host.capture(this.host.signal)
    const menu: TerminalTouchMenu = {
      element,
      signal,
      dismiss,
      copy: this.host.hasSelection() ? action(this.host.copy, 'input.copy') : undefined,
      paste:
        current() && this.host.canPaste()
          ? action(() => this.readClipboard(current), 'input.paste')
          : undefined,
    }
    if (menu.copy) button(menu, 'Copy', menu.copy)
    if (menu.paste) button(menu, 'Paste', menu.paste)
    if (!menu.copy && !menu.paste) return dismiss()
    customize?.(menu)
    if (signal.aborted) return
    root.append(element)
    element.showPopover()
    const reposition = (point: PointerEvent) => position(element, point, view, menu.copy ? 54 : 24)
    const zoom = reposition(event)
    if (menu.copy && handles) this.refresh = mountHandles(menu, handles, reposition, zoom)
  }

  private async readClipboard(current: () => boolean): Promise<void> {
    const { view, paste } = this.host
    if (!current() || !this.host.canPaste()) return
    const clipboard = view.navigator.clipboard
    if (!clipboard?.readText)
      throw createGhosttyError('clipboard.read', 'Text clipboard reads are unavailable')
    const text = await clipboard.readText()
    if (text && current() && this.host.canPaste()) paste(text)
  }
}
