import type { WindowInfo } from '@shared/types-extended'
import type {
  WindowExactTarget,
  WindowTargetResolutionRequest
} from '@shared/schemas/r8-runtime'

export function windowInfoMatchesExactTarget(windowInfo: WindowInfo, target: WindowExactTarget): boolean {
  return windowInfo.hwnd === target.hwnd
    && windowInfo.pid === target.ownerPid
    && windowInfo.ownerProcessStartedAt === target.ownerProcessStartedAt
    && windowInfo.fingerprintHash === target.fingerprintHash
    && windowInfo.windowLeaseId === target.windowLeaseId
}

export function getWindowExactTargetLease(windowInfo: WindowInfo): WindowExactTarget | null {
  const ownerProcessStartedAt = windowInfo.ownerProcessStartedAt
  const fingerprintHash = windowInfo.fingerprintHash
  const windowLeaseId = windowInfo.windowLeaseId
  if (
    !Number.isSafeInteger(ownerProcessStartedAt)
    || Number(ownerProcessStartedAt) <= 0
    || typeof fingerprintHash !== 'string'
    || fingerprintHash.length < 8
    || !Number.isSafeInteger(windowLeaseId)
    || Number(windowLeaseId) <= 0
  ) return null
  return {
    kind: 'window',
    hwnd: windowInfo.hwnd,
    ownerPid: windowInfo.pid,
    ownerProcessStartedAt: Number(ownerProcessStartedAt),
    fingerprintHash,
    windowLeaseId: Number(windowLeaseId)
  }
}

export function createWindowTargetResolutionRequest(
  windowInfo: WindowInfo,
  requestId: string,
  expectedTarget: WindowExactTarget | null = getWindowExactTargetLease(windowInfo)
): WindowTargetResolutionRequest {
  return {
    window: {
      hwnd: windowInfo.hwnd,
      title: windowInfo.title,
      processName: windowInfo.processName,
      pid: windowInfo.pid,
      className: windowInfo.className,
      rect: windowInfo.rect,
      isVisible: windowInfo.isVisible,
      isMinimized: windowInfo.isMinimized,
      isSystemWindow: windowInfo.isSystemWindow
    },
    requestId,
    ...(expectedTarget ? { expectedTarget } : {})
  }
}

export function createExactWindowTargetResolutionRequest(
  windowInfo: WindowInfo,
  requestId: string
): WindowTargetResolutionRequest | null {
  const expectedTarget = getWindowExactTargetLease(windowInfo)
  return expectedTarget
    ? createWindowTargetResolutionRequest(windowInfo, requestId, expectedTarget)
    : null
}
