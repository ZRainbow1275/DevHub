import { useEffect, useRef, useState } from 'react'
import type { StartupProcessActivation } from '@shared/schemas/system-monitor'

export function useStartupProcessActivation(ready: boolean): boolean {
  // Retain the request through StrictMode's effect cleanup/restart. Main consumes it only once.
  const request = useRef<Promise<StartupProcessActivation> | null | undefined>(undefined)
  const [restoredProcessStartup, setRestoredProcessStartup] = useState(false)

  useEffect(() => {
    if (!ready || request.current === null) return
    const pending = request.current ??= window.devhub?.window?.takeStartupProcess?.()
    if (!pending) return

    let active = true
    void pending.then(result => {
      if (!active) return
      request.current = null
      if (!result) return
      setRestoredProcessStartup(true)
      window.dispatchEvent(new CustomEvent('devhub:open-monitor', {
        detail: { tab: 'process', ...result.target }
      }))
    }, () => {
      if (active) request.current = null
    })
    return () => { active = false }
  }, [ready])

  return restoredProcessStartup
}
