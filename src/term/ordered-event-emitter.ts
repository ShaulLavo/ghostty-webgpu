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
  private readonly unfinished: Delivery<T>[] = []

  constructor(
    errorSink?: EventErrorSink,
    private readonly extraListeners?: () => readonly EventListener<T>[] | undefined,
  ) {
    super(errorSink)
  }

  override readonly emit = (event: T): void => {
    if (this.disposed) return
    const delivery = this.begin(event)
    try {
      if (this.unfinished.length > 1) this.finishEarlier(delivery)
      this.finish(delivery)
    } finally {
      // Nested events have removed themselves, so this one is last again.
      this.unfinished.pop()
    }
  }

  /** Keeps the event back until the returned function runs, or until a later event has to follow it. */
  hold(event: T): () => void {
    const delivery = this.begin(event)
    return () => {
      this.finish(delivery)
      // Held events are released in the order they were held.
      this.unfinished.shift()
    }
  }

  private begin(event: T): Delivery<T> {
    const delivery: Delivery<T> = { event, listeners: undefined, next: 0 }
    this.unfinished.push(delivery)
    return delivery
  }

  private finishEarlier(last: Delivery<T>): void {
    for (const earlier of this.unfinished) {
      if (earlier === last) return
      this.finish(earlier)
    }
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
