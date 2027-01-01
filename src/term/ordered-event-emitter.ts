import { type EventErrorSink, EventEmitter, type EventListener } from './events.js'

/** One event and how many of its listeners have heard it. */
interface Delivery<T> {
  readonly event: T
  listeners?: readonly EventListener<T>[]
  next: number
}

/**
 * Keeps events in order for every listener and still delivers before `emit` returns. A listener
 * that causes another event first lets the others hear the earlier ones.
 */
export class OrderedEventEmitter<T> extends EventEmitter<T> {
  private unfinished: Delivery<T>[] = []

  constructor(
    errorSink?: EventErrorSink,
    private extraListeners?: () => readonly EventListener<T>[] | undefined,
  ) {
    super(errorSink)
  }

  override readonly emit = (event: T): void => {
    if (this.disposed) return
    // Finishing the earlier events can dispose this emitter, so the listeners are taken first.
    const delivery = this.begin(event, this.currentListeners())
    try {
      if (this.unfinished.length > 1) this.finishEarlier(delivery)
      this.finish(delivery)
    } finally {
      // Nested events have removed themselves, and one of them may have finished this one too.
      if (this.unfinished.at(-1) === delivery) this.unfinished.pop()
    }
  }

  /** Keeps the event back until the returned function runs, or until a later event has to follow it. */
  hold(event: T): () => void {
    const delivery = this.begin(event)
    return () => this.finishFirst(delivery)
  }

  override dispose(): void {
    if (this.disposed) return
    // Only a running emit takes its listeners up front. It still delivers the events before it.
    if (this.unfinished.at(-1)?.listeners) this.keepListeners()
    this.unfinished = this.unfinished.filter((delivery) => delivery.listeners)
    this.extraListeners = undefined
    super.dispose()
  }

  private keepListeners(): void {
    const listeners = this.currentListeners()
    for (const delivery of this.unfinished) delivery.listeners ??= listeners
  }

  private begin(event: T, listeners?: readonly EventListener<T>[]): Delivery<T> {
    const delivery: Delivery<T> = { event, listeners, next: 0 }
    this.unfinished.push(delivery)
    return delivery
  }

  private finishEarlier(last: Delivery<T>): void {
    let earlier = this.unfinished[0]
    while (earlier && earlier !== last) {
      this.finishFirst(earlier)
      earlier = this.unfinished[0]
    }
  }

  private finishFirst(delivery: Delivery<T>): void {
    this.finish(delivery)
    if (this.unfinished[0] === delivery) this.unfinished.shift()
  }

  private finish(delivery: Delivery<T>): void {
    const listeners = (delivery.listeners ??= this.currentListeners())
    while (delivery.next < listeners.length) {
      const listener = listeners[delivery.next]!
      delivery.next += 1
      this.invoke(listener, delivery.event)
    }
  }

  protected override currentListeners(): readonly EventListener<T>[] {
    const listeners = super.currentListeners()
    const extra = this.extraListeners?.()
    return extra ? listeners.concat(extra) : listeners
  }
}
