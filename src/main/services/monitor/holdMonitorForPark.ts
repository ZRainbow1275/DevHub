import { setTimeout as delay } from 'node:timers/promises'
import type { BackgroundScannerManager } from '../BackgroundScannerManager'
import type { UnifiedNotificationService } from '../notification/NotificationService'
import type { PowerShellGateway } from '../runtime/PowerShellGateway'

const PARK_DRAIN_TIMEOUT_MS = 3_500

export async function holdMonitorForPark(
  manager: Pick<BackgroundScannerManager, 'getCache' | 'holdDrainedScans'>,
  notifications: Pick<UnifiedNotificationService, 'captureSettledDeliveryCheck'>,
  gateway: Pick<PowerShellGateway, 'getStats'>,
) {
  const modeChangePending = () => manager.getCache().getProcessScanState().pending
  if (modeChangePending()) return null
  const until = performance.now() + PARK_DRAIN_TIMEOUT_MS
  const releaseScans = await manager.holdDrainedScans(PARK_DRAIN_TIMEOUT_MS)
  if (!releaseScans) return null

  let accepted = false
  try {
    const nativeWorkSettled = () => {
      const { activeCount, queuedCount, runningPids } = gateway.getStats()
      return activeCount === 0 && queuedCount === 0 && runningPids.length === 0 && !modeChangePending()
    }
    while (performance.now() < until) {
      const checkDelivery = notifications.captureSettledDeliveryCheck()
      if (checkDelivery && nativeWorkSettled()) {
        let released = false
        accepted = true
        return {
          isCurrent: () => !released && checkDelivery() && nativeWorkSettled(),
          release: () => {
            if (released) return
            released = true
            releaseScans()
          }
        }
      }
      await delay(Math.min(50, Math.max(0, until - performance.now())))
    }
    return null
  } finally {
    if (!accepted) releaseScans()
  }
}
