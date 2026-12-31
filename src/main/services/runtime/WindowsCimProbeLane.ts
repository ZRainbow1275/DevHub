/** Serialize heavy Windows CIM reads without serializing the PowerShell gateway. */
export class WindowsCimProbeLane {
  private held = false
  private readonly waiters: Array<() => void> = []

  tryAcquire(): (() => void) | null {
    if (this.held) return null
    this.held = true
    return this.releaseOnce()
  }

  acquire(cancellation?: AbortSignal): Promise<() => void> {
    if (cancellation?.aborted) return Promise.reject(cancellation.reason)
    const ready = this.tryAcquire()
    if (ready) return Promise.resolve(ready)

    const deadline = AbortSignal.timeout(5_000)
    const signal = cancellation ? AbortSignal.any([deadline, cancellation]) : deadline
    return new Promise((resolve, reject) => {
      const abort = () => {
        const index = this.waiters.indexOf(admit)
        if (index !== -1) this.waiters.splice(index, 1)
        reject(signal.reason)
      }
      const admit = () => {
        signal.removeEventListener('abort', abort)
        resolve(this.releaseOnce())
      }
      signal.addEventListener('abort', abort, { once: true })
      this.waiters.push(admit)
    })
  }

  private releaseOnce(): () => void {
    let owned = true
    return () => {
      if (!owned) return
      owned = false
      const next = this.waiters.shift()
      if (next) next()
      else this.held = false
    }
  }
}

export const windowsCimProbeLane = new WindowsCimProbeLane()

// Optional owner lookups and SI child processes share memory, not the foreground inventory queue.
export const windowsSupplementalProbeLane = new WindowsCimProbeLane()
