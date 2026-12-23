interface DeviceEntry {
  readonly device: Promise<GPUDevice>
  /** Stops the request once every terminal waiting for it has ended. */
  readonly request: AbortController
  reservations: number
  /** Reservations whose terminal ended before the device arrived. */
  ended: number
}

export interface DeviceLease {
  readonly device: GPUDevice
  release(): Promise<void>
  retire(): void
}

export class DeviceOwner {
  private current?: DeviceEntry

  constructor(private readonly factory: (signal: AbortSignal) => Promise<GPUDevice>) {}

  /** Rejects with the signal's reason, keeping no reservation, if it aborts before the device. */
  async acquire(signal?: AbortSignal): Promise<DeviceLease> {
    signal?.throwIfAborted()
    const entry = this.current ?? this.requestEntry()
    entry.reservations += 1
    const end = () => this.endReservation(entry)
    signal?.addEventListener('abort', end, { once: true })
    let device: GPUDevice
    try {
      device = await entry.device
    } catch (cause) {
      entry.reservations -= 1
      if (signal?.aborted) entry.ended -= 1
      signal?.throwIfAborted()
      throw cause
    } finally {
      signal?.removeEventListener('abort', end)
    }
    if (signal?.aborted) {
      entry.ended -= 1
      await this.releaseEntry(entry, device)
      signal.throwIfAborted()
    }
    let released: Promise<void> | undefined
    return {
      device,
      retire: () => this.retireEntry(entry),
      release: () => (released ??= this.releaseEntry(entry, device)),
    }
  }

  private endReservation(entry: DeviceEntry): void {
    entry.ended += 1
    if (entry.ended !== entry.reservations) return
    this.retireEntry(entry)
    entry.request.abort()
  }

  private async releaseEntry(entry: DeviceEntry, device: GPUDevice): Promise<void> {
    entry.reservations -= 1
    if (entry.reservations !== 0) return
    this.retireEntry(entry)
    try {
      await device.queue.onSubmittedWorkDone()
    } catch {}
    device.destroy()
  }

  private retireEntry(entry: DeviceEntry): void {
    if (this.current === entry) this.current = undefined
  }

  private requestEntry(): DeviceEntry {
    const request = new AbortController()
    const entry = { device: this.factory(request.signal), request, reservations: 0, ended: 0 }
    this.current = entry
    void entry.device.then(
      (device) => {
        void device.lost.then(
          () => this.retireEntry(entry),
          () => {},
        )
      },
      () => this.retireEntry(entry),
    )
    return entry
  }
}
