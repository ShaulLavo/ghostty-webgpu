export type EventListener<T> = (event: T) => unknown

export type EventErrorSink = (cause: unknown) => unknown

export interface EventSubscription {
  dispose(): void
}

function observeRejection(result: unknown, onRejected: (cause: unknown) => void): void {
  if (result === null) return
  if (typeof result !== 'function' && typeof result !== 'object') return
  const then: unknown = Reflect.get(result, 'then')
  if (typeof then !== 'function') return
  if (result instanceof Promise && result.constructor === Promise) {
    void Reflect.apply(then, result, [undefined, onRejected])
    return
  }
  void Promise.resolve({
    then: (resolve: (value: unknown) => void, reject: (cause: unknown) => void) =>
      Reflect.apply(then, result, [resolve, reject]),
  }).catch(onRejected)
}

function ignoreError(): void {}

/** Shared with every subscription, so it must not lead back to the emitter or its owner. */
interface Registry<T> {
  readonly listeners: Map<symbol, EventListener<T>>
  snapshot?: readonly EventListener<T>[]
}

export class EventEmitter<T> {
  protected disposed = false
  private errorSink?: EventErrorSink
  private readonly registry: Registry<T> = { listeners: new Map(), snapshot: undefined }

  constructor(errorSink?: EventErrorSink) {
    if (errorSink !== undefined && typeof errorSink !== 'function') {
      throw new TypeError('EventEmitter error sink must be a function')
    }
    this.errorSink = errorSink
  }

  get hasListeners(): boolean {
    return !this.disposed && this.registry.listeners.size > 0
  }

  readonly emit = (event: T, readCurrent?: () => T): void => {
    if (this.disposed) return
    const listeners = this.currentListeners()
    let first = true
    for (const listener of listeners) {
      const current = first || !readCurrent ? event : readCurrent()
      first = false
      this.invoke(listener, current)
    }
  }

  subscribe(listener: EventListener<T>): EventSubscription {
    this.ensureActive('subscribe')
    if (typeof listener !== 'function') {
      throw new TypeError('EventEmitter listener must be a function')
    }
    const token = Symbol('event-listener')
    const registry = this.registry
    registry.listeners.set(token, listener)
    registry.snapshot = undefined
    let subscribed = true
    return Object.freeze({
      dispose: () => {
        if (!subscribed) return
        subscribed = false
        registry.listeners.delete(token)
        registry.snapshot = undefined
      },
    })
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.registry.listeners.clear()
    this.registry.snapshot = undefined
    this.errorSink = undefined
  }

  private ensureActive(operation: string): void {
    if (!this.disposed) return
    throw new Error(`EventEmitter.${operation} called after disposal`)
  }

  /** Listeners as of now. A delivery keeps its array when the subscriptions change. */
  protected currentListeners(): readonly EventListener<T>[] {
    return (this.registry.snapshot ??= Array.from(this.registry.listeners.values()))
  }

  protected invoke(listener: EventListener<T>, event: T): void {
    try {
      const result = listener(event)
      observeRejection(result, this.reportError)
    } catch (cause) {
      this.reportError(cause)
    }
  }

  private readonly reportError = (cause: unknown): void => {
    const sink = this.errorSink
    if (!sink) return
    try {
      observeRejection(sink(cause), ignoreError)
    } catch {
      return
    }
  }
}
