import type { TerminalElements } from './elements.js'

/** A secondary document can go away while its terminal continues in the opener. */
export function observeDocumentLoss(
  { root, signal }: Pick<TerminalElements, 'root' | 'signal'>,
  retire: () => void,
): void {
  const doc = root.ownerDocument
  if (doc === globalThis.document) return
  const view = doc.defaultView
  view?.addEventListener(
    'pagehide',
    (event) => {
      if (event.persisted) view.addEventListener('pageshow', () => root.remove(), { once: true })
      retire()
    },
    { capture: true, signal, once: true },
  )
}

/** Cancels a terminal that is still opening. An open one stays as it is when its own page closes. */
export function observeOpeningLoss(
  target: Pick<TerminalElements, 'root' | 'signal'>,
  cancel: () => void,
): void {
  if (target.root.ownerDocument !== globalThis.document) return observeDocumentLoss(target, cancel)
  const hidden = (event: PageTransitionEvent) => {
    // The page can come back from the back/forward cache and finish opening.
    if (!event.persisted) cancel()
  }
  window.addEventListener('pagehide', hidden, { capture: true, signal: target.signal })
}

export function observeTerminalVisibility(
  root: HTMLElement,
  onVisible: (visible: boolean) => void,
  onResize?: () => void,
) {
  const view = root.ownerDocument.defaultView
  if (!view) throw new Error('Terminal visibility requires a live document')
  let stopped = false
  const intersection = new view.IntersectionObserver(
    (entries) => {
      const entry = entries.at(-1)
      if (stopped || !entry) return
      onVisible(
        entry.boundingClientRect.width > 0 &&
          entry.boundingClientRect.height > 0 &&
          entry.intersectionRect.width > 0 &&
          entry.intersectionRect.height > 0,
      )
    },
    { threshold: [0, Number.EPSILON] },
  )
  const resize = new view.ResizeObserver(() => {
    if (stopped) return
    // Zero-size targets can keep the same intersection ratio, so request a fresh entry.
    onResize?.()
    intersection.unobserve(root)
    intersection.observe(root)
  })
  const stop = () => {
    stopped = true
    resize.disconnect()
    intersection.disconnect()
  }
  try {
    intersection.observe(root)
    resize.observe(root, { box: 'border-box' })
  } catch (cause) {
    stop()
    throw cause
  }
  return {
    dispose: stop,
    reobserve: () => {
      resize.unobserve(root)
      resize.observe(root, { box: 'border-box' })
    },
  }
}

export function openAbortError(parent: HTMLElement): Error {
  const DomException = parent.ownerDocument.defaultView?.DOMException
  if (DomException) return new DomException('Terminal open was cancelled', 'AbortError')
  const error = new Error('Terminal open was cancelled')
  error.name = 'AbortError'
  return error
}
