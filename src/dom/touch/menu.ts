import type { TerminalSelectionController } from '../selection.js'
import { createGhosttyError } from '../../core/error.js'

export type TouchRelease = ReturnType<TerminalSelectionController['release']>

/** Customize the supplied controls or replace them with your own click targets. */
export interface TerminalTouchMenu {
  readonly element: HTMLDivElement
  readonly signal: AbortSignal
  readonly copy?: (event: MouseEvent) => void
  readonly paste: (event: MouseEvent) => void
  readonly dismiss: () => void
}

interface MenuHost {
  readonly root: HTMLElement
  readonly signal: AbortSignal
  readonly view: Window
  readonly customize?: (menu: TerminalTouchMenu) => void
  hasSelection(): boolean
  copy(): Promise<void>
  paste(text: string): void
  onError(cause: unknown, operation: string): void
}

function position(menu: HTMLElement, event: PointerEvent, view: Window): void {
  const viewport = view.visualViewport
  const left = viewport?.offsetLeft ?? 0
  const top = viewport?.offsetTop ?? 0
  const right = left + (viewport?.width ?? view.innerWidth)
  const bottom = top + (viewport?.height ?? view.innerHeight)
  const { width, height } = menu.getBoundingClientRect()
  const margin = 6
  const gap = 24
  const above = event.clientY - gap - height
  const y = above < top + margin ? event.clientY + gap : above
  menu.style.left = `${Math.max(left + margin, Math.min(event.clientX - width / 2, right - width - margin))}px`
  menu.style.top = `${Math.max(top + margin, Math.min(y, bottom - height - margin))}px`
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

export class TouchMenuController {
  private current?: AbortController

  constructor(private readonly host: MenuHost) {
    host.signal.addEventListener('abort', () => this.dismiss(), { once: true })
  }

  dismiss(): void {
    this.current?.abort()
    this.current = undefined
  }

  async open(event: PointerEvent, release: TouchRelease): Promise<void> {
    this.dismiss()
    const { view, root, signal: lifetime } = this.host
    if (lifetime.aborted) return
    const controller = new AbortController()
    this.current = controller
    const { signal } = controller
    const dismiss = () => controller.abort()
    const element = root.ownerDocument.createElement('div')
    signal.addEventListener('abort', () => element.remove(), { once: true })
    const options = { capture: true, signal }
    view.addEventListener(
      'pointerdown',
      (e) => {
        if (!e.composedPath().includes(element)) dismiss()
      },
      options,
    )
    view.addEventListener('keydown', dismiss, options)
    view.addEventListener('blur', dismiss, { signal })
    view.addEventListener('resize', dismiss, { signal })
    view.addEventListener('scroll', dismiss, options)
    view.visualViewport?.addEventListener('resize', dismiss, { signal })
    view.visualViewport?.addEventListener('scroll', dismiss, { signal })
    try {
      // Selection reports stale worker projections itself. Paste still works after a redraw.
      await Promise.resolve(release).catch(() => {})
      if (signal.aborted || !root.isConnected) return dismiss()
      this.mount(element, event, signal, dismiss)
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
  ) {
    const { root, view, customize } = this.host
    element.className = 'ghostty-webgpu-touch-menu'
    element.popover = 'manual'
    element.style.cssText =
      'position:fixed;inset:auto;margin:0;padding:0;border:1px solid #8885;border-radius:14px;box-shadow:0 3px 16px #0003;background:Canvas;color:CanvasText;color-scheme:light dark;font:500 16px system-ui;display:flex;user-select:none;touch-action:manipulation'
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
    const menu: TerminalTouchMenu = {
      element,
      signal,
      dismiss,
      copy: this.host.hasSelection() ? action(this.host.copy, 'input.copy') : undefined,
      paste: action(() => this.readClipboard(), 'input.paste'),
    }
    if (menu.copy) button(menu, 'Copy', menu.copy)
    button(menu, 'Paste', menu.paste)
    customize?.(menu)
    if (signal.aborted) return
    root.append(element)
    element.showPopover()
    position(element, event, view)
  }

  private async readClipboard(): Promise<void> {
    const { view, signal, paste } = this.host
    const clipboard = view.navigator.clipboard
    if (!clipboard?.readText)
      throw createGhosttyError('clipboard.read', 'Text clipboard reads are unavailable')
    const text = await clipboard.readText()
    if (text && !signal.aborted) paste(text)
  }
}
