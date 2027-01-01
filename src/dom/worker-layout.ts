import { canonicalPadding, canonicalScrollbarWidth } from '../term/fit-math.js'
import type { TerminalElementPadding, TerminalElements } from './elements.js'
import { terminalPixelRatio, type TerminalFitEnvironment } from './fit.js'
import type { WorkerLayout } from '../worker/protocol.js'

/** Only DOM dimensions cross this seam. The execution actor owns font measurement. */
export function workerLayout(
  elements: TerminalElements,
  identity: number,
  desiredPadding: TerminalElementPadding,
  scrollbarWidth: number,
  autoFit: boolean,
  opening: boolean,
  environment?: Partial<TerminalFitEnvironment>,
): WorkerLayout {
  const root = elements.root
  const pixelRatio = terminalPixelRatio(root, environment)
  return {
    identity,
    width: root.clientWidth,
    height: root.clientHeight,
    pixelRatio,
    padding: autoFit ? canonicalPadding(desiredPadding, pixelRatio) : desiredPadding,
    scrollbarWidth: autoFit ? canonicalScrollbarWidth(scrollbarWidth, pixelRatio) : scrollbarWidth,
    autoFit,
    opening,
  }
}

export function observeLayoutSize(elements: TerminalElements, onResize: () => void) {
  const observer = new ResizeObserver(onResize)
  const reobserve = () => {
    observer.unobserve(elements.root)
    observer.observe(elements.root)
  }
  observer.observe(elements.root)
  return { reobserve, dispose: () => observer.disconnect() }
}

export function observePixelRatio(
  elements: TerminalElements,
  onChange: () => void,
  environment?: Partial<TerminalFitEnvironment>,
): () => void {
  const subscribe = environment?.subscribePixelRatio
  if (subscribe) {
    const dispose = subscribe.call(environment, onChange)
    if (typeof dispose !== 'function')
      throw new TypeError('subscribePixelRatio must return a dispose function')
    if (elements.signal.aborted) {
      dispose()
      elements.signal.throwIfAborted()
    }
    return dispose
  }
  const view = elements.root.ownerDocument.defaultView!
  const options = { signal: elements.signal }
  view.addEventListener('resize', onChange, options)
  let media = view.matchMedia(`(resolution: ${terminalPixelRatio(elements.root, environment)}dppx)`)
  const change = () => {
    media.removeEventListener('change', change)
    media = view.matchMedia(`(resolution: ${terminalPixelRatio(elements.root, environment)}dppx)`)
    media.addEventListener('change', change, options)
    onChange()
  }
  media.addEventListener('change', change, options)
  return () => media.removeEventListener('change', change)
}

export function observeWorkerLayout(
  elements: TerminalElements,
  onLayout: () => void,
  environment?: Partial<TerminalFitEnvironment>,
) {
  const size = observeLayoutSize(elements, onLayout)
  try {
    const unsubscribe = observePixelRatio(elements, onLayout, environment)
    return {
      reobserve: size.reobserve,
      dispose: () => {
        size.dispose()
        unsubscribe()
      },
    }
  } catch (cause) {
    size.dispose()
    throw cause
  }
}
