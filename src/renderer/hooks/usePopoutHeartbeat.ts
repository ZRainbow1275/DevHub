import { useEffect } from 'react'

export function usePopoutHeartbeat(windowId: string | null): void {
  useEffect(() => {
    const bridgeMessage = window.devhub?.r8?.popout?.bridgeMessage
    if (!windowId || !bridgeMessage) return

    const sendHeartbeat = () => {
      void bridgeMessage({ windowId, type: 'heartbeat', at: Date.now() }).catch(() => undefined)
    }
    const timer = window.setInterval(sendHeartbeat, 5_000)
    sendHeartbeat()

    return () => {
      window.clearInterval(timer)
    }
  }, [windowId])
}
