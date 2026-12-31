import { useCallback, useEffect, useRef, useState } from 'react'
import type { VirtualDesktop } from '@shared/schemas/r8-runtime'
import { executeExactWindowOperationForInfo } from './useWindows'
import { useWindowStore } from '../stores/windowStore'

export function useVirtualDesktop() {
  const [desktops, setDesktops] = useState<VirtualDesktop[]>([])
  const [unavailableReason, setUnavailableReason] = useState<string | null>(null)
  const refreshRevision = useRef(0)

  const refresh = useCallback(async () => {
    const revision = ++refreshRevision.current
    const bridge = window.devhub?.windowManager?.listVirtualDesktops
    if (!bridge) {
      if (refreshRevision.current === revision) setUnavailableReason('E_BRIDGE_UNAVAILABLE')
      return
    }
    try {
      const response = await bridge()
      if (refreshRevision.current !== revision) return
      if (response.desktops.length > 0 || !response.unavailableReason) {
        setDesktops(response.desktops)
      }
      setUnavailableReason(response.unavailableReason ?? null)
    } catch (caught) {
      if (refreshRevision.current !== revision) return
      setUnavailableReason(caught instanceof Error ? caught.message : 'E_VIRTUAL_DESKTOP_QUERY_FAILED')
    }
  }, [])

  const moveToDesktop = useCallback(async (hwnd: number, desktopId: string, confirmedBy = 'renderer') => {
    const windowInfo = useWindowStore.getState().windows.find(candidate => candidate.hwnd === hwnd)
    if (!windowInfo) return { success: false, error: 'E_STALE:window is not in the current inventory' }
    return executeExactWindowOperationForInfo(windowInfo, {
      operation: 'move-to-desktop',
      desktopId,
      confirmedBy
    })
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  return { desktops, unavailableReason, refresh, moveToDesktop }
}
