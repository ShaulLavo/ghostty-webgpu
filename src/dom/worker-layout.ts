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
  }
}

export function observeWorkerLayout(
  elements: TerminalElements,
  onLayout: () => void,
  environment?: Partial<TerminalFitEnvironment>,
) {
  const view = elements.root.ownerDocument.defaultView!
  const observer = new ResizeObserver(onLayout)
  const reobserve = () => {
    observer.unobserve(elements.root)
    observer.observe(elements.root)
  }
  observer.observe(elements.root)
  const subscribe = environment?.subscribePixelRatio
  if (subscribe) {
    let dispose: unknown
    try {
      dispose = subscribe.call(environment, onLayout)
    } catch (cause) {
      observer.disconnect()
      throw cause
    }
    if (typeof dispose !== 'function') {
      observer.disconnect()
      throw new TypeError('subscribePixelRatio must return a dispose function')
    }
    return {
      reobserve,
      dispose: () => {
        observer.disconnect()
        dispose()
      },
    }
  }
  view.addEventListener('resize', onLayout, { signal: elements.signal })
  let media = view.matchMedia(`(resolution: ${terminalPixelRatio(elements.root, environment)}dppx)`)
  const change = () => {
    media.removeEventListener('change', change)
    media = view.matchMedia(`(resolution: ${terminalPixelRatio(elements.root, environment)}dppx)`)
    media.addEventListener('change', change)
    onLayout()
  }
  media.addEventListener('change', change)
  return {
    reobserve,
    dispose: () => {
      observer.disconnect()
      media.removeEventListener('change', change)
    },
  }
}
