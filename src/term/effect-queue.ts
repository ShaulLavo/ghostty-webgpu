/**
 * Delivers the effects of one parse in order. When a listener causes another reply, older replies
 * go first, so a program never ends on a stale answer. Without one, nothing is queued.
 */
export class EffectQueue<T> {
  private batch?: readonly T[]
  private next = 0
  private claimed = false
  private sending = false
  private readonly replies: T[] = []
  private sent = 0

  constructor(
    private readonly isReply: (effect: T) => boolean,
    private readonly deliver: (effect: T) => void,
  ) {}

  flush(effects: readonly T[]): void {
    if (this.batch) {
      this.flushNested(effects)
      return
    }
    this.batch = effects
    try {
      for (let index = 0; index < effects.length; index += 1) {
        this.next = index + 1
        this.deliverOuter(effects[index]!)
        if (this.replies.length > 0) this.sendRest()
      }
    } finally {
      this.batch = undefined
      this.claimed = false
      this.sending = false
    }
  }

  private deliverOuter(effect: T): void {
    if (!this.isReply(effect)) {
      this.deliver(effect)
      return
    }
    if (this.claimed) return
    this.sending = true
    this.deliver(effect)
    this.sending = false
  }

  private flushNested(effects: readonly T[]): void {
    if (!effects.some(this.isReply)) {
      for (const effect of effects) this.deliver(effect)
      return
    }
    this.claimWaiting()
    const first = this.replies.length
    for (const effect of effects) if (this.isReply(effect)) this.replies.push(effect)
    let count = first
    for (const effect of effects) {
      if (this.isReply(effect)) this.send(first, (count += 1))
      else this.deliver(effect)
    }
  }

  /** Moves the replies the outer batch has not reached yet ahead of the nested ones. */
  private claimWaiting(): void {
    if (this.claimed) return
    this.claimed = true
    for (const effect of this.batch!.slice(this.next))
      if (this.isReply(effect)) this.replies.push(effect)
  }

  private send(first: number, count: number): void {
    const nested = this.sending
    // Sending older replies from inside a reply listener would nest once per waiting reply.
    if (nested && this.sent < first) return
    this.sending = true
    try {
      while (this.sent < count) {
        this.sent += 1
        this.deliver(this.replies[this.sent - 1]!)
      }
    } finally {
      this.sending = nested
    }
  }

  private sendRest(): void {
    while (this.sent < this.replies.length) this.send(0, this.replies.length)
    this.replies.length = 0
    this.sent = 0
  }
}
