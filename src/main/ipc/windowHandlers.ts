import { BrowserWindow, ipcMain } from 'electron'
import { randomUUID } from 'node:crypto'
import { IPC_CHANNELS_EXT, WindowInfo, WindowGroup, WindowLayout, ServiceResult, WindowLayoutSnapshot, TilePreset, MonitorInfo, WindowFavoriteRecord, WindowScanResult } from '@shared/types-extended'
import { WindowManager } from '../services/WindowManager'
import { ThumbnailService } from '../services/ThumbnailService'
import { MonitorService } from '../services/MonitorService'
import { VirtualDesktopService } from '../services/VirtualDesktopService'
import { WindowLayoutPresetStore } from '../services/WindowLayoutPresetStore'
import { Win32ForegroundEventWatcher } from '../services/integrations/Win32ForegroundEventWatcher'
import { auditLogger } from '../services/AuditLogger'
import { ScannerRegistry } from '../services/runtime/ScannerRegistry'
import { validateHwnd, validateString } from '../utils/validation'
import { withRateLimit, RATE_LIMITS } from '../utils/rateLimiter'
import { z } from 'zod'
import {
  thumbnailBatchRequestSchema,
  thumbnailBatchResponseSchema,
  thumbnailGroupsResponseSchema,
  thumbnailRefreshRequestSchema,
  thumbnailViewportConfigResponseSchema,
  thumbnailWindowAliasRequestSchema,
  thumbnailWindowAliasResponseSchema,
  type ThumbnailBatchResponse,
  type ThumbnailGroupsResponse,
  type ThumbnailViewportConfigResponse,
  type ThumbnailWindowAliasResponse,
  r8MonitorsResponseSchema,
  virtualDesktopListResponseSchema,
  windowVdWatchPayloadSchema,
  windowLayoutListResponseSchema,
  windowLayoutSaveRequestSchema,
  windowLayoutSaveResponseSchema,
  windowTargetResolutionRequestSchema,
  windowTargetResolutionResultSchema,
  windowExactOperationRequestSchema,
  windowExactTargetSchema,
  windowVdInfoRequestSchema,
  windowVdInfoResponseSchema,
  type R8MonitorsResponse,
  type VirtualDesktopListResponse,
  type WindowVdWatchPayload,
  type WindowLayoutListResponse,
  type WindowLayoutSaveResponse,
  type WindowTargetResolutionRequest,
  type WindowTargetResolutionResult,
  type WindowExactOperationData,
  type WindowExactOperationRequest,
  type WindowVdInfoResponse
} from '@shared/schemas/r8-runtime'
import type { SharedMonitorRuntime } from './runtimeBundle'

// Zod schemas for window IPC input validation
const hwndSchema = z.number().int().positive()
const stringSchema = z.string().min(1).max(200)
const hwndArraySchema = z.array(z.number().int().positive()).max(100)
const tilePresetSchema = z.enum([
  'tile-2x2',
  'tile-3x3',
  'tile-3x2',
  'tile-horizontal',
  'tile-vertical',
  'tile-auto',
  'cascade',
  'stack-center'
])
const saveSnapshotSchema = z.object({
  name: stringSchema,
  description: z.string().max(1000).optional(),
  targets: z.array(windowExactTargetSchema).min(1).max(100),
  monitorId: z.number().int().optional()
}).strict()
const updateSnapshotSchema = z.object({
  id: stringSchema,
  name: stringSchema.optional(),
  description: z.string().max(1000).optional(),
})
const previewLayoutSchema = z.object({
  preset: tilePresetSchema,
  count: z.number().int().positive().max(100),
  monitorId: z.number().int().optional(),
})

let windowManager: WindowManager | null = null
let thumbnailService: ThumbnailService | null = null
let monitorService: MonitorService | null = null
let virtualDesktopService: VirtualDesktopService | null = null
let layoutPresetStore: WindowLayoutPresetStore | null = null
let monitorWatchUnsubscribe: (() => void) | null = null
let foregroundEventWatcher: Win32ForegroundEventWatcher | null = null
let foregroundDesktopId: string | null = null
let foregroundVdWatchInFlight = false
let ownsWindowManager = false
const topmostWindowState = new Map<number, number>()

interface WindowDetailIdentityResolver {
  resolveWindowDetailTarget: (
    input: WindowTargetResolutionRequest
  ) => WindowTargetResolutionResult | Promise<WindowTargetResolutionResult>
  isWindowTargetGenerationCurrent?: (input: WindowTargetResolutionRequest) => boolean
  isWindowDetailSender?: (senderId: number, target: WindowExactOperationRequest['target']) => boolean
  isWindowInventorySender?: (senderId: number) => boolean
}

function sameWindowTarget(
  left: WindowExactOperationRequest['target'],
  right: WindowExactOperationRequest['target']
): boolean {
  return left.hwnd === right.hwnd
    && left.ownerPid === right.ownerPid
    && left.ownerProcessStartedAt === right.ownerProcessStartedAt
    && left.fingerprintHash === right.fingerprintHash
    && left.windowLeaseId === right.windowLeaseId
}

function isCurrentTopmostWindow(hwnd: number): boolean {
  const leaseId = topmostWindowState.get(hwnd)
  if (leaseId === undefined) return false
  const currentLeaseId = windowManager?.getCachedWindows().find(window => window.hwnd === hwnd)?.windowLeaseId
  if (currentLeaseId === leaseId) return true
  topmostWindowState.delete(hwnd)
  return false
}

function assertWindowDetailSender(
  mainWindow: BrowserWindow,
  resolver: WindowDetailIdentityResolver | undefined,
  senderId: number,
  target: WindowExactOperationRequest['target']
): void {
  if (mainWindow.webContents.id === senderId) return
  if (resolver?.isWindowDetailSender?.(senderId, target)) return
  throw Object.assign(new Error('E_PERMISSION:sender is not authorized for this window detail target'), { code: 'E_PERMISSION' })
}

function auditServiceResult<T extends ServiceResult<unknown>>(
  action: string,
  target: Record<string, unknown>,
  result: T
): T {
  auditLogger.log(action, target, result.success ? 'success' : 'error', result.error)
  return result
}

function auditBooleanResult(action: string, target: Record<string, unknown>, result: boolean, failureReason: string): boolean {
  auditLogger.log(action, target, result ? 'success' : 'error', result ? undefined : failureReason)
  return result
}

function auditNullableResult<T>(action: string, target: Record<string, unknown>, result: T | null, failureReason: string): T | null {
  auditLogger.log(action, target, result ? 'success' : 'error', result ? undefined : failureReason)
  return result
}

function resolveMonitorIdForWindow(windowInfo: WindowInfo, monitors: R8MonitorsResponse['monitors']): number {
  const centerX = windowInfo.rect.x + windowInfo.rect.width / 2
  const centerY = windowInfo.rect.y + windowInfo.rect.height / 2
  const index = monitors.findIndex(monitor => (
    centerX >= monitor.bounds.x &&
    centerX <= monitor.bounds.x + monitor.bounds.width &&
    centerY >= monitor.bounds.y &&
    centerY <= monitor.bounds.y + monitor.bounds.height
  ))
  return index >= 0 ? monitors[index].id : 0
}

function selectRequestedWindows(windows: readonly WindowInfo[], requestedHwnds: ReadonlySet<number>): WindowInfo[] {
  return windows.filter(windowInfo => requestedHwnds.has(windowInfo.hwnd))
}

async function resolveMonitorIdByHwnd(hwnds: readonly number[], monitors: R8MonitorsResponse['monitors']): Promise<Map<number, number>> {
  if (!windowManager || hwnds.length === 0) return new Map()
  const requestedHwnds = new Set(hwnds)
  const cachedWindows = typeof windowManager.getCachedWindows === 'function'
    ? selectRequestedWindows(windowManager.getCachedWindows(), requestedHwnds)
    : []
  const windows = cachedWindows.length === requestedHwnds.size
    ? cachedWindows
    : selectRequestedWindows((await windowManager.scanWindows(false)).data ?? [], requestedHwnds)
  return new Map(windows.map(windowInfo => [windowInfo.hwnd, resolveMonitorIdForWindow(windowInfo, monitors)]))
}

function formatWatchError(error: unknown): string {
  return error instanceof Error ? `E_VD_WATCH_FAILED: ${error.message}` : 'E_VD_WATCH_FAILED'
}

function shouldStartForegroundVdWatcher(): boolean {
  return process.env.DEVHUB_R8_VD_FOREGROUND_WATCH === '1'
}

async function buildWindowVdWatchPayload(eventType: WindowVdWatchPayload['eventType']): Promise<WindowVdWatchPayload> {
  const monitors = monitorService?.list().monitors ?? []
  const desktopsResponse = virtualDesktopService
    ? virtualDesktopListResponseSchema.parse(await virtualDesktopService.listDesktops())
    : virtualDesktopListResponseSchema.parse({
      desktops: [],
      unavailableReason: 'E_NOT_READY: Virtual desktop service not initialized'
    })

  return windowVdWatchPayloadSchema.parse({
    eventType,
    monitors,
    desktops: desktopsResponse.desktops,
    unavailableReason: desktopsResponse.unavailableReason,
    emittedAt: Date.now()
  })
}

async function emitWindowVdWatch(mainWindow: BrowserWindow, eventType: WindowVdWatchPayload['eventType']): Promise<void> {
  if (mainWindow.isDestroyed()) return
  try {
    const payload = await buildWindowVdWatchPayload(eventType)
    if (!mainWindow.isDestroyed()) mainWindow.webContents.send('window:vd-watch', payload)
  } catch (error) {
    if (!mainWindow.isDestroyed()) {
      mainWindow.webContents.send('window:vd-watch', windowVdWatchPayloadSchema.parse({
        eventType,
        monitors: [],
        desktops: [],
        unavailableReason: formatWatchError(error),
        emittedAt: Date.now()
      }))
    }
  }
}

async function emitForegroundDesktopChange(mainWindow: BrowserWindow, hwnd: number): Promise<void> {
  if (!virtualDesktopService || foregroundVdWatchInFlight || mainWindow.isDestroyed()) return
  foregroundVdWatchInFlight = true
  try {
    virtualDesktopService.invalidateCaches()
    const response = await virtualDesktopService.getWindowInfo([hwnd])
    const desktopId = response.info[0]?.desktopId ?? null
    if (!desktopId || desktopId === foregroundDesktopId) return
    foregroundDesktopId = desktopId
    await emitWindowVdWatch(mainWindow, 'virtual-desktop-changed')
  } finally {
    foregroundVdWatchInFlight = false
  }
}

export function setupWindowHandlers(
  _mainWindow: BrowserWindow,
  runtime?: SharedMonitorRuntime,
  windowDetailIdentityResolver?: WindowDetailIdentityResolver
): void {
  const registeredWindowManager = ScannerRegistry.getInstance('window')

  windowManager = runtime?.windowManager ?? registeredWindowManager ?? new WindowManager()
  ownsWindowManager = !runtime?.windowManager && !registeredWindowManager
  monitorService = new MonitorService()
  virtualDesktopService = new VirtualDesktopService()
  monitorWatchUnsubscribe?.()
  monitorWatchUnsubscribe = monitorService.watch(eventType => {
    void emitWindowVdWatch(_mainWindow, eventType)
  })
  foregroundEventWatcher?.stop()
  foregroundDesktopId = null
  foregroundEventWatcher = null
  if (shouldStartForegroundVdWatcher()) {
    foregroundEventWatcher = new Win32ForegroundEventWatcher()
    void foregroundEventWatcher.start(event => {
      void emitForegroundDesktopChange(_mainWindow, event.hwnd)
    }).catch(() => undefined)
  }
  layoutPresetStore = new WindowLayoutPresetStore(windowManager, {
    moveWindowToDesktop: (hwnd, desktopId) => {
      if (!virtualDesktopService) return Promise.resolve({ success: false, error: 'E_NOT_READY: Virtual desktop service not initialized' })
      return virtualDesktopService.moveWindowToDesktop({ hwnd, desktopId, confirmedBy: 'layout-preset' })
    }
  })
  thumbnailService = new ThumbnailService(windowManager, {
    aliasManager: runtime?.aliasManager,
    virtualDesktopProvider: virtualDesktopService
  })

  const verifyExactRendererTarget = async (
    senderId: number,
    target: WindowExactOperationRequest['target']
  ) => {
    assertWindowDetailSender(_mainWindow, windowDetailIdentityResolver, senderId, target)
    const manager = windowManager
    if (!manager || !windowDetailIdentityResolver) {
      return { success: false as const, error: 'E_NOT_READY:exact window operation is unavailable' }
    }
    const exactVerification = await manager.verifyExactWindowTarget(target)
    if (!exactVerification.success || !exactVerification.data) {
      return { success: false as const, error: exactVerification.error ?? 'E_STALE:window identity changed' }
    }
    const candidate = exactVerification.data.window
    const verifiedTarget = exactVerification.data.target
    const verifyGeneration = (): boolean => {
      if (windowDetailIdentityResolver.isWindowTargetGenerationCurrent) {
        return windowDetailIdentityResolver.isWindowTargetGenerationCurrent({
          window: candidate,
          requestId: randomUUID(),
          expectedTarget: target
        })
      }
      const resolution = windowDetailIdentityResolver.resolveWindowDetailTarget({
        window: candidate,
        requestId: randomUUID(),
        expectedTarget: target
      })
      if (resolution instanceof Promise) return false
      return resolution.status === 'resolved' && sameWindowTarget(resolution.target, target)
    }
    const liveOwner = await manager.getWindowProcessId(target.hwnd)
    if (!liveOwner.success || liveOwner.data !== target.ownerPid || !verifyGeneration()) {
      return { success: false as const, error: 'E_STALE:window owner generation changed' }
    }
    return { success: true as const, data: { manager, candidate, verifiedTarget, verifyGeneration } }
  }

  ipcMain.handle(IPC_CHANNELS_EXT.WINDOW_SCAN, withRateLimit(
    IPC_CHANNELS_EXT.WINDOW_SCAN, RATE_LIMITS.SCAN,
    async (_, includeSystemWindows?: boolean): Promise<WindowScanResult> => {
      if (!windowManager) return { success: false, data: [], error: 'Window manager not initialized' }
      const result = await windowManager.scanWindows(includeSystemWindows ?? false)
      if (!result.success || !Array.isArray(result.data) || !runtime?.scannerCache) return result
      const ordinary = includeSystemWindows ? result.data.filter(row => !row.isSystemWindow) : result.data
      const { windowRevision } = runtime.scannerCache.updateWindows(ordinary, 'manual')
      return { ...result, windowRevision }
    }
  ))

  ipcMain.handle(IPC_CHANNELS_EXT.WINDOW_RESOLVE_TARGET, withRateLimit(
    IPC_CHANNELS_EXT.WINDOW_RESOLVE_TARGET, RATE_LIMITS.QUERY,
    async (event, input: unknown): Promise<WindowTargetResolutionResult> => {
      const request = windowTargetResolutionRequestSchema.parse(input)
      if (event.sender.id !== _mainWindow.webContents.id) {
        if (!request.expectedTarget) {
          if (!windowDetailIdentityResolver?.isWindowInventorySender?.(event.sender.id)) {
            throw Object.assign(new Error('E_PERMISSION:window target resolution requires the owned Window inventory surface'), { code: 'E_PERMISSION' })
          }
        } else {
          assertWindowDetailSender(_mainWindow, windowDetailIdentityResolver, event.sender.id, request.expectedTarget)
        }
      }
      return windowDetailIdentityResolver
        ? windowDetailIdentityResolver.resolveWindowDetailTarget(request)
        : windowTargetResolutionResultSchema.parse({
            requestId: request.requestId,
            observedAt: Date.now(),
            status: 'scanner-not-ready',
            target: null,
            retryable: true
          })
    }
  ))

  ipcMain.handle(IPC_CHANNELS_EXT.WINDOW_EXECUTE_EXACT, withRateLimit(
    IPC_CHANNELS_EXT.WINDOW_EXECUTE_EXACT, RATE_LIMITS.ACTION,
    async (event, input: unknown): Promise<ServiceResult<WindowExactOperationData | undefined>> => {
      let request: WindowExactOperationRequest | null = null
      try {
        request = windowExactOperationRequestSchema.parse(input)
        const result = await (async (): Promise<ServiceResult<WindowExactOperationData | undefined>> => {
          const authorization = await verifyExactRendererTarget(event.sender.id, request!.target)
          if (!authorization.success || !authorization.data) return { success: false, error: authorization.error }
          const { manager, verifiedTarget, verifyGeneration } = authorization.data

          const { hwnd, ownerPid, ownerProcessStartedAt } = request!.target
          switch (request!.operation) {
        case 'focus':
          return manager.focusWindow(hwnd, ownerPid, verifyGeneration, verifiedTarget)
        case 'minimize':
          return manager.minimizeWindow(hwnd, verifiedTarget)
        case 'maximize':
          return manager.maximizeWindow(hwnd, verifiedTarget)
        case 'restore':
          return manager.restoreWindow(hwnd, verifiedTarget)
        case 'move-resize': {
          const rect = request.rect!
          return manager.moveWindow(hwnd, rect.x, rect.y, rect.width, rect.height, verifiedTarget)
        }
        case 'toggle-always-on-top': {
          const result = await manager.setWindowTopmost(hwnd, request.topmost!, verifiedTarget)
          if (!result.success) return result
          const finalVerification = await manager.verifyExactWindowTarget(request.target)
          if (!finalVerification.success || !finalVerification.data || !verifyGeneration()) {
            return { success: false, error: finalVerification.error ?? 'E_STALE:window identity changed after topmost update' }
          }
          if (request.topmost) topmostWindowState.set(hwnd, finalVerification.data.target.windowLeaseId)
          else if (topmostWindowState.get(hwnd) === request.target.windowLeaseId) topmostWindowState.delete(hwnd)
          return { success: true, data: { hwnd, topmost: request.topmost } }
        }
        case 'set-opacity':
          return manager.setWindowOpacity(hwnd, request.opacity!, verifiedTarget)
        case 'screenshot':
          return manager.screenshotWindow(hwnd, verifiedTarget, verifyGeneration)
        case 'open-working-dir':
          return manager.openWorkingDirectory(hwnd, verifiedTarget, verifyGeneration)
        case 'toggle-favorite':
          return manager.toggleFavorite(hwnd, verifiedTarget, verifyGeneration)
        case 'set-title':
          return manager.setWindowTitle(hwnd, request.title!, verifiedTarget)
        case 'move-to-desktop':
          if (!virtualDesktopService) return { success: false, error: 'E_NOT_READY:virtual desktop service unavailable' }
          return virtualDesktopService.moveWindowToDesktop({
            hwnd,
            desktopId: request.desktopId!,
            confirmedBy: request.confirmedBy
          }, verifiedTarget)
        case 'send-safe-keys':
          return manager.sendKeysToWindow(
            hwnd,
            request.keys!,
            ownerPid,
            verifyGeneration,
            ownerProcessStartedAt,
            verifiedTarget
          )
        case 'send-text': {
          const finalVerification = await manager.verifyExactWindowTarget(request.target)
          if (!finalVerification.success || !finalVerification.data || !verifyGeneration()) {
            return { success: false, error: finalVerification.error ?? 'E_STALE:window identity changed before text injection' }
          }
          return manager.sendTextToWindow(
            hwnd,
            request.text!,
            ownerPid,
            verifyGeneration,
            ownerProcessStartedAt,
            finalVerification.data.target
          )
        }
        case 'close':
          return manager.closeWindow(hwnd, ownerPid, ownerProcessStartedAt, verifiedTarget)
        case 'kill-process': {
          const processScanner = runtime?.processScanner
          const exactOwner = processScanner?.getCachedInventorySnapshot()
            .find(process => process.pid === ownerPid && process.startTimeReal === ownerProcessStartedAt)
          if (!processScanner || !exactOwner) return { success: false, error: 'E_STALE:window owner generation changed' }
          const finalVerification = await manager.verifyExactWindowTarget(request.target)
          if (!finalVerification.success || !finalVerification.data || !verifyGeneration()) {
            return { success: false, error: finalVerification.error ?? 'E_STALE:window owner generation changed' }
          }
          try {
            const killed = await processScanner.killExactProcess(
              { pid: ownerPid, processStartedAt: ownerProcessStartedAt! },
              { force: true }
            )
            return killed ? { success: true } : { success: false, error: 'E_PROCESS_KILL_FAILED' }
          } catch (error) {
            const code = typeof error === 'object' && error !== null && 'code' in error
              ? (error as { code?: unknown }).code
              : undefined
            if (
              (error instanceof Error && (
                error.name === 'ProcessGenerationMismatchError'
                || error.name === 'ProcessGenerationMissingError'
              ))
              || code === 'PROCESS_GENERATION_MISMATCH'
              || code === 'PROCESS_GENERATION_MISSING'
            ) {
              return { success: false, error: 'E_STALE:window owner generation changed' }
            }
            throw error
          }
        }
          }
        })()
        const resultError = result.success ? null : result.error ?? 'E_WINDOW_ACTION_FAILED'
        auditLogger.log('window:execute-exact', {
          senderId: event.sender.id,
          operation: request.operation,
          confirmedBy: request.confirmedBy,
          target: request.target,
          result: { success: result.success, data: result.data ?? null },
          error: resultError
        }, result.success ? 'success' : 'error', resultError ?? undefined)
        return result
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        auditLogger.log('window:execute-exact', {
          senderId: event.sender.id,
          operation: request?.operation ?? null,
          confirmedBy: request?.confirmedBy ?? null,
          target: request?.target ?? null,
          result: null,
          error: message
        }, message.includes('E_PERMISSION') ? 'refused' : 'error', message)
        throw error
      }
    }
  ))

  ipcMain.handle(IPC_CHANNELS_EXT.WINDOW_CREATE_GROUP, withRateLimit(
    IPC_CHANNELS_EXT.WINDOW_CREATE_GROUP, RATE_LIMITS.ACTION,
    async (_, name: string, windowHwnds: number[], projectId?: string): Promise<WindowGroup | null> => {
      const groupSchema = z.object({
        name: stringSchema,
        windowHwnds: hwndArraySchema,
        projectId: stringSchema.optional(),
      })
      const parsed = groupSchema.safeParse({ name, windowHwnds, projectId })
      if (!parsed.success) {
        auditLogger.log('window:create-group', { name, memberCount: Array.isArray(windowHwnds) ? windowHwnds.length : 0, projectId }, 'refused', parsed.error.issues[0]?.message)
        return null
      }
      if (!windowManager) {
        auditLogger.log('window:create-group', { name, memberCount: windowHwnds.length, projectId }, 'error', 'Window manager not initialized')
        return null
      }
      return auditNullableResult('window:create-group', { name, memberCount: windowHwnds.length, projectId }, windowManager.createGroup(name, windowHwnds, projectId), 'create group failed')
    }
  ))

  ipcMain.handle(IPC_CHANNELS_EXT.WINDOW_GET_GROUPS, withRateLimit(
    IPC_CHANNELS_EXT.WINDOW_GET_GROUPS, RATE_LIMITS.QUERY,
    async (): Promise<WindowGroup[]> => {
      if (!windowManager) return []
      await windowManager.scanWindows()
      return windowManager.getGroups()
    }
  ))

  ipcMain.handle(IPC_CHANNELS_EXT.WINDOW_REMOVE_GROUP, withRateLimit(
    IPC_CHANNELS_EXT.WINDOW_REMOVE_GROUP, RATE_LIMITS.ACTION,
    async (_, groupId: string): Promise<boolean> => {
      validateString(groupId, 'groupId')
      if (!windowManager) return auditBooleanResult('window:remove-group', { groupId }, false, 'Window manager not initialized')
      return auditBooleanResult('window:remove-group', { groupId }, windowManager.removeGroup(groupId), 'group not found')
    }
  ))

  ipcMain.handle(IPC_CHANNELS_EXT.WINDOW_RENAME_GROUP, withRateLimit(
    IPC_CHANNELS_EXT.WINDOW_RENAME_GROUP, RATE_LIMITS.ACTION,
    async (_, groupId: string, newName: string): Promise<ServiceResult> => {
      validateString(groupId, 'groupId')
      validateString(newName, 'newName')
      if (!windowManager) {
        return auditServiceResult('window:rename-group', { groupId, newName }, { success: false, error: 'Window manager not initialized' })
      }
      return auditServiceResult('window:rename-group', { groupId, newName }, windowManager.renameGroup(groupId, newName))
    }
  ))

  ipcMain.handle(IPC_CHANNELS_EXT.WINDOW_SAVE_LAYOUT, withRateLimit(
    IPC_CHANNELS_EXT.WINDOW_SAVE_LAYOUT, RATE_LIMITS.ACTION,
    async (_, name: string, description?: string): Promise<WindowLayout | null> => {
      validateString(name, 'name')
      if (description !== undefined) {
        validateString(description, 'description', 1000)
      }
      if (!windowManager) {
        auditLogger.log('window:save-layout', { name }, 'error', 'Window manager not initialized')
        return null
      }
      return auditNullableResult('window:save-layout', { name, hasDescription: Boolean(description) }, await windowManager.saveLayout(name, description), 'save layout failed')
    }
  ))

  ipcMain.handle(IPC_CHANNELS_EXT.WINDOW_GET_LAYOUTS, withRateLimit(
    IPC_CHANNELS_EXT.WINDOW_GET_LAYOUTS, RATE_LIMITS.QUERY,
    async (): Promise<WindowLayout[]> => {
      if (!windowManager) return []
      return windowManager.getLayouts()
    }
  ))

  ipcMain.handle(IPC_CHANNELS_EXT.WINDOW_REMOVE_LAYOUT, withRateLimit(
    IPC_CHANNELS_EXT.WINDOW_REMOVE_LAYOUT, RATE_LIMITS.ACTION,
    async (_, layoutId: string): Promise<boolean> => {
      validateString(layoutId, 'layoutId')
      if (!windowManager) return auditBooleanResult('window:remove-layout', { layoutId }, false, 'Window manager not initialized')
      return auditBooleanResult('window:remove-layout', { layoutId }, windowManager.removeLayout(layoutId), 'layout not found')
    }
  ))

  ipcMain.handle(IPC_CHANNELS_EXT.WINDOW_SAVE_SNAPSHOT, withRateLimit(
    IPC_CHANNELS_EXT.WINDOW_SAVE_SNAPSHOT, RATE_LIMITS.ACTION,
    async (_, payload: unknown): Promise<ServiceResult<WindowLayoutSnapshot>> => {
      const parsed = saveSnapshotSchema.safeParse(payload)
      const rawPayload = typeof payload === 'object' && payload !== null
        ? payload as Record<string, unknown>
        : {}
      const target = {
        name: rawPayload.name,
        targetCount: Array.isArray(rawPayload.targets) ? rawPayload.targets.length : 0,
        monitorId: rawPayload.monitorId
      }
      if (!parsed.success) return auditServiceResult('window:save-snapshot', target, { success: false, error: `Validation error: ${parsed.error.issues[0]?.message}` })
      if (!windowManager) return auditServiceResult('window:save-snapshot', target, { success: false, error: 'Window manager not initialized' })
      return auditServiceResult('window:save-snapshot', target, await windowManager.saveSnapshot(parsed.data.name, parsed.data.description, parsed.data.targets, parsed.data.monitorId))
    }
  ))

  ipcMain.handle(IPC_CHANNELS_EXT.WINDOW_UPDATE_SNAPSHOT, withRateLimit(
    IPC_CHANNELS_EXT.WINDOW_UPDATE_SNAPSHOT, RATE_LIMITS.ACTION,
    async (_, payload: { id: string; name?: string; description?: string }): Promise<ServiceResult> => {
      const parsed = updateSnapshotSchema.safeParse(payload)
      const target = { snapshotId: payload?.id, hasName: typeof payload?.name === 'string', hasDescription: typeof payload?.description === 'string' }
      if (!parsed.success) return auditServiceResult('window:update-snapshot', target, { success: false, error: `Validation error: ${parsed.error.issues[0]?.message}` })
      if (!windowManager) return auditServiceResult('window:update-snapshot', target, { success: false, error: 'Window manager not initialized' })
      return auditServiceResult('window:update-snapshot', target, windowManager.updateSnapshot(parsed.data.id, { name: parsed.data.name, description: parsed.data.description }))
    }
  ))

  ipcMain.handle(IPC_CHANNELS_EXT.WINDOW_DELETE_SNAPSHOT, withRateLimit(
    IPC_CHANNELS_EXT.WINDOW_DELETE_SNAPSHOT, RATE_LIMITS.DESTRUCTIVE,
    async (_, id: string): Promise<ServiceResult> => {
      validateString(id, 'snapshotId')
      if (!windowManager) return auditServiceResult('window:delete-snapshot', { snapshotId: id }, { success: false, error: 'Window manager not initialized' })
      return auditServiceResult('window:delete-snapshot', { snapshotId: id }, windowManager.deleteSnapshot(id))
    }
  ))

  ipcMain.handle(IPC_CHANNELS_EXT.WINDOW_LIST_SNAPSHOTS, withRateLimit(
    IPC_CHANNELS_EXT.WINDOW_LIST_SNAPSHOTS, RATE_LIMITS.QUERY,
    async (): Promise<WindowLayoutSnapshot[]> => {
      if (!windowManager) return []
      return windowManager.listSnapshots()
    }
  ))

  ipcMain.handle(IPC_CHANNELS_EXT.WINDOW_PREVIEW_LAYOUT, withRateLimit(
    IPC_CHANNELS_EXT.WINDOW_PREVIEW_LAYOUT, RATE_LIMITS.QUERY,
    async (_, payload: { preset: TilePreset; count: number; monitorId?: number }): Promise<WindowInfo['rect'][]> => {
      const parsed = previewLayoutSchema.safeParse(payload)
      if (!parsed.success || !windowManager) return []
      return windowManager.previewLayout(parsed.data.preset, parsed.data.count, parsed.data.monitorId)
    }
  ))

  ipcMain.handle(IPC_CHANNELS_EXT.WINDOW_GET_MONITOR_INFO, withRateLimit(
    IPC_CHANNELS_EXT.WINDOW_GET_MONITOR_INFO, RATE_LIMITS.QUERY,
    async (): Promise<MonitorInfo[]> => {
      if (!windowManager) return []
      return windowManager.getMonitorInfo()
    }
  ))

  ipcMain.handle('window:monitors', withRateLimit(
    'window:monitors',
    'meta',
    async (): Promise<R8MonitorsResponse> => {
      if (!monitorService) return r8MonitorsResponseSchema.parse({ monitors: [] })
      return r8MonitorsResponseSchema.parse(monitorService.list())
    }
  ))

  ipcMain.handle('window:vd-list', withRateLimit(
    'window:vd-list',
    'medium_query',
    async (): Promise<VirtualDesktopListResponse> => {
      if (!virtualDesktopService) return virtualDesktopListResponseSchema.parse({ desktops: [], unavailableReason: 'E_NOT_READY: Virtual desktop service not initialized' })
      return virtualDesktopListResponseSchema.parse(await virtualDesktopService.listDesktops())
    }
  ))

  ipcMain.handle('window:vd-info', withRateLimit(
    'window:vd-info',
    'medium_query',
    async (_, input: unknown): Promise<WindowVdInfoResponse> => {
      const request = windowVdInfoRequestSchema.parse(input)
      if (!virtualDesktopService) return windowVdInfoResponseSchema.parse({ info: [], unavailableReason: 'E_NOT_READY: Virtual desktop service not initialized' })
      const monitors = monitorService?.list().monitors ?? []
      const monitorIdByHwnd = await resolveMonitorIdByHwnd(request.hwnds, monitors)
      return windowVdInfoResponseSchema.parse(await virtualDesktopService.getWindowInfo(request.hwnds, monitorIdByHwnd))
    }
  ))

  ipcMain.handle('window:layout-save', withRateLimit(
    'window:layout-save',
    'low_freq_op',
    async (_, input: unknown): Promise<WindowLayoutSaveResponse> => {
      const request = windowLayoutSaveRequestSchema.parse(input)
      if (!layoutPresetStore) throw new Error('E_NOT_READY: Window layout preset store not initialized')
      const response = windowLayoutSaveResponseSchema.parse(layoutPresetStore.save(request))
      auditLogger.log('window:layout-save', { name: request.name, windowCount: request.windows.length, confirmedBy: request.confirmedBy }, 'success')
      return response
    }
  ))

  ipcMain.handle('window:layout-list', withRateLimit(
    'window:layout-list',
    'medium_query',
    async (): Promise<WindowLayoutListResponse> => {
      if (!layoutPresetStore) return windowLayoutListResponseSchema.parse({ presets: [] })
      return windowLayoutListResponseSchema.parse(layoutPresetStore.list())
    }
  ))

  ipcMain.handle('window:filter-dev', withRateLimit(
    'window:filter-dev', RATE_LIMITS.SCAN,
    async (): Promise<ServiceResult<WindowInfo[]>> => {
      if (!windowManager) return { success: false, data: [], error: 'Window manager not initialized' }
      const scanResult = await windowManager.scanWindows()
      const allWindows = scanResult.data ?? []
      return { success: true, data: windowManager.filterDevWindows(allWindows) }
    }
  ))

  // ==================== New Window Operations ====================

  ipcMain.handle(IPC_CHANNELS_EXT.WINDOW_GET_TOPMOST, withRateLimit(
    IPC_CHANNELS_EXT.WINDOW_GET_TOPMOST, RATE_LIMITS.QUERY,
    async (_, hwnd: number): Promise<ServiceResult<{ hwnd: number; topmost: boolean }>> => {
      const parsed = hwndSchema.safeParse(hwnd)
      if (!parsed.success) return { success: false, error: `Validation error: ${parsed.error.issues[0]?.message}` }
      return { success: true, data: { hwnd, topmost: isCurrentTopmostWindow(hwnd) } }
    }
  ))

  ipcMain.handle(IPC_CHANNELS_EXT.WINDOW_LIST_TOPMOST, withRateLimit(
    IPC_CHANNELS_EXT.WINDOW_LIST_TOPMOST, RATE_LIMITS.QUERY,
    async (): Promise<ServiceResult<{ hwnds: number[]; leases: Array<{ hwnd: number; windowLeaseId: number }> }>> => {
      const hwnds = Array.from(topmostWindowState.keys()).filter(isCurrentTopmostWindow)
      return {
        success: true,
        data: {
          hwnds,
          leases: hwnds.map(hwnd => ({ hwnd, windowLeaseId: topmostWindowState.get(hwnd)! }))
        }
      }
    }
  ))

  ipcMain.handle(IPC_CHANNELS_EXT.WINDOW_ADD_TO_GROUP, withRateLimit(
    IPC_CHANNELS_EXT.WINDOW_ADD_TO_GROUP, RATE_LIMITS.ACTION,
    async (_, groupId: string, hwnd: number): Promise<ServiceResult> => {
      validateString(groupId, 'groupId')
      validateHwnd(hwnd)
      if (!windowManager) return auditServiceResult('window:add-to-group', { groupId, hwnd }, { success: false, error: 'Window manager not initialized' })
      return auditServiceResult('window:add-to-group', { groupId, hwnd }, await windowManager.addToGroup(groupId, hwnd))
    }
  ))

  ipcMain.handle(IPC_CHANNELS_EXT.WINDOW_GET_FAVORITES, withRateLimit(
    IPC_CHANNELS_EXT.WINDOW_GET_FAVORITES, RATE_LIMITS.QUERY,
    async (): Promise<WindowFavoriteRecord[]> => {
      if (!windowManager) return []
      return windowManager.getFavorites()
    }
  ))

  ipcMain.handle('window:thumbnails-batch', withRateLimit(
    'window:thumbnails-batch',
    'meta',
    async (event, input: unknown): Promise<ThumbnailBatchResponse> => {
      if (!thumbnailService) throw new Error('E_NOT_READY: Thumbnail service not initialized')
      const request = thumbnailBatchRequestSchema.parse(input)
      const verifiedTargets: typeof request.targets = []
      const verifiedWindows: WindowInfo[] = []
      const rejectedTargets: typeof request.targets = []
      let firstRejectedError = 'E_STALE:thumbnail target is unavailable'
      for (const target of request.targets) {
        const authorization = await verifyExactRendererTarget(event.sender.id, target)
        if (!authorization.success || !authorization.data) {
          rejectedTargets.push(target)
          firstRejectedError = authorization.error ?? firstRejectedError
          continue
        }
        verifiedTargets.push(target)
        verifiedWindows.push(authorization.data.candidate)
      }
      if (rejectedTargets.length > 0) thumbnailService.invalidateExactTargets(rejectedTargets)
      if (verifiedTargets.length === 0) throw new Error(firstRejectedError)
      const verifiedRequest = thumbnailBatchRequestSchema.parse({
        ...request,
        hwnds: verifiedTargets.map(target => target.hwnd),
        targets: verifiedTargets
      })
      const capturedResponse = thumbnailBatchResponseSchema.parse(
        await thumbnailService.captureBatch(verifiedRequest, verifiedWindows)
      )
      const lateRejectedTargets: typeof request.targets = []
      let firstLateError = 'E_STALE:thumbnail target changed during capture'
      for (const target of verifiedTargets) {
        const authorization = await verifyExactRendererTarget(event.sender.id, target)
        if (!authorization.success) {
          lateRejectedTargets.push(target)
          firstLateError = authorization.error ?? firstLateError
        }
      }
      if (lateRejectedTargets.length > 0) thumbnailService.invalidateExactTargets(lateRejectedTargets)
      if (verifiedTargets.length === 1 && lateRejectedTargets.length === 1) throw new Error(firstLateError)
      const lateRejectedHwnds = new Set(lateRejectedTargets.map(target => target.hwnd))
      const response = thumbnailBatchResponseSchema.parse({
        ...capturedResponse,
        entries: capturedResponse.entries.filter(entry => !lateRejectedHwnds.has(entry.hwnd)),
        failed: capturedResponse.failed + rejectedTargets.length + lateRejectedTargets.length,
        unavailableReason: lateRejectedTargets.length > 0
          ? firstLateError
          : rejectedTargets.length > 0
            ? firstRejectedError
            : capturedResponse.unavailableReason
      })
      auditLogger.log('window:thumbnails-batch', {
        hwndCount: request.hwnds.length,
        captured: response.captured,
        cacheHits: response.cacheHits,
        failed: response.failed,
        source: response.source
      }, response.entries.length > 0 ? 'success' : 'refused')
      return response
    }
  ))

  ipcMain.handle('window:thumbnail-refresh', withRateLimit(
    'window:thumbnail-refresh',
    'meta',
    async (event, input: unknown): Promise<ServiceResult<unknown>> => {
      if (!thumbnailService) throw new Error('E_NOT_READY: Thumbnail service not initialized')
      const request = thumbnailRefreshRequestSchema.parse(input)
      const before = await verifyExactRendererTarget(event.sender.id, request.target)
      if (!before.success || !before.data) return { success: false, error: before.error }
      const response = await thumbnailService.refresh(request, before.data.candidate)
      let after
      try {
        after = await verifyExactRendererTarget(event.sender.id, request.target)
      } catch (error) {
        thumbnailService.invalidateExactTargets([request.target])
        throw error
      }
      if (!after.success) {
        thumbnailService.invalidateExactTargets([request.target])
        return { success: false, error: after.error ?? 'E_STALE:thumbnail target changed during capture' }
      }
      auditLogger.log('window:thumbnail-refresh', { hwnd: request.hwnd }, response.success ? 'success' : 'error', response.error)
      return response
    }
  ))

  ipcMain.handle('window:groups', withRateLimit(
    'window:groups',
    'meta',
    async (): Promise<ThumbnailGroupsResponse> => {
      if (!thumbnailService) throw new Error('E_NOT_READY: Thumbnail service not initialized')
      return thumbnailGroupsResponseSchema.parse(await thumbnailService.listGroups())
    }
  ))

  ipcMain.handle('window:set-alias', withRateLimit(
    'window:set-alias',
    'low_freq_op',
    async (_, input: unknown): Promise<ThumbnailWindowAliasResponse> => {
      if (!thumbnailService) throw new Error('E_NOT_READY: Thumbnail service not initialized')
      const request = thumbnailWindowAliasRequestSchema.parse(input)
      const response = thumbnailWindowAliasResponseSchema.parse(await thumbnailService.setAlias(request))
      auditLogger.log('window:set-alias', {
        hwnd: request.hwnd,
        aliasLength: request.alias.length,
        confirmedBy: request.confirmedBy
      }, response.success ? 'success' : 'error', response.error)
      return response
    }
  ))

  ipcMain.handle('window:viewport-config', withRateLimit(
    'window:viewport-config',
    'meta',
    async (_, input: unknown): Promise<ThumbnailViewportConfigResponse> => {
      if (!thumbnailService) throw new Error('E_NOT_READY: Thumbnail service not initialized')
      return thumbnailViewportConfigResponseSchema.parse(thumbnailService.saveViewportConfig(input))
    }
  ))

}

export function cleanupWindowHandlers(): void {
  monitorWatchUnsubscribe?.()
  monitorWatchUnsubscribe = null
  foregroundEventWatcher?.stop()
  foregroundEventWatcher = null
  foregroundDesktopId = null
  foregroundVdWatchInFlight = false
  thumbnailService?.dispose()
  thumbnailService = null
  monitorService = null
  virtualDesktopService = null
  layoutPresetStore = null
  if (windowManager && ownsWindowManager) {
    windowManager.cleanup()
  }
  windowManager = null
  ownsWindowManager = false
  topmostWindowState.clear()

  ipcMain.removeHandler(IPC_CHANNELS_EXT.WINDOW_SCAN)
  ipcMain.removeHandler(IPC_CHANNELS_EXT.WINDOW_RESOLVE_TARGET)
  ipcMain.removeHandler(IPC_CHANNELS_EXT.WINDOW_EXECUTE_EXACT)
  ipcMain.removeHandler(IPC_CHANNELS_EXT.WINDOW_FOCUS)
  ipcMain.removeHandler(IPC_CHANNELS_EXT.WINDOW_FOCUS_GROUP)
  ipcMain.removeHandler(IPC_CHANNELS_EXT.WINDOW_MOVE)
  ipcMain.removeHandler(IPC_CHANNELS_EXT.WINDOW_MINIMIZE)
  ipcMain.removeHandler(IPC_CHANNELS_EXT.WINDOW_MAXIMIZE)
  ipcMain.removeHandler(IPC_CHANNELS_EXT.WINDOW_CREATE_GROUP)
  ipcMain.removeHandler(IPC_CHANNELS_EXT.WINDOW_GET_GROUPS)
  ipcMain.removeHandler(IPC_CHANNELS_EXT.WINDOW_REMOVE_GROUP)
  ipcMain.removeHandler(IPC_CHANNELS_EXT.WINDOW_RENAME_GROUP)
  ipcMain.removeHandler(IPC_CHANNELS_EXT.WINDOW_SAVE_LAYOUT)
  ipcMain.removeHandler(IPC_CHANNELS_EXT.WINDOW_RESTORE_LAYOUT)
  ipcMain.removeHandler(IPC_CHANNELS_EXT.WINDOW_GET_LAYOUTS)
  ipcMain.removeHandler(IPC_CHANNELS_EXT.WINDOW_REMOVE_LAYOUT)
  ipcMain.removeHandler(IPC_CHANNELS_EXT.WINDOW_APPLY_LAYOUT)
  ipcMain.removeHandler(IPC_CHANNELS_EXT.WINDOW_SAVE_SNAPSHOT)
  ipcMain.removeHandler(IPC_CHANNELS_EXT.WINDOW_UPDATE_SNAPSHOT)
  ipcMain.removeHandler(IPC_CHANNELS_EXT.WINDOW_DELETE_SNAPSHOT)
  ipcMain.removeHandler(IPC_CHANNELS_EXT.WINDOW_RESTORE_SNAPSHOT)
  ipcMain.removeHandler(IPC_CHANNELS_EXT.WINDOW_LIST_SNAPSHOTS)
  ipcMain.removeHandler(IPC_CHANNELS_EXT.WINDOW_PREVIEW_LAYOUT)
  ipcMain.removeHandler(IPC_CHANNELS_EXT.WINDOW_RESTORE_PREVIOUS)
  ipcMain.removeHandler(IPC_CHANNELS_EXT.WINDOW_GET_MONITOR_INFO)
  ipcMain.removeHandler('window:monitors')
  ipcMain.removeHandler('window:vd-list')
  ipcMain.removeHandler('window:vd-info')
  ipcMain.removeHandler('window:move-to-desktop')
  ipcMain.removeHandler('window:move-to-monitor')
  ipcMain.removeHandler('window:layout-save')
  ipcMain.removeHandler('window:layout-list')
  ipcMain.removeHandler('window:layout-apply')
  ipcMain.removeHandler(IPC_CHANNELS_EXT.WINDOW_TILE_GROUP)
  ipcMain.removeHandler('window:minimize-group')
  ipcMain.removeHandler('window:filter-dev')
  ipcMain.removeHandler(IPC_CHANNELS_EXT.WINDOW_RESTORE)
  ipcMain.removeHandler(IPC_CHANNELS_EXT.WINDOW_SET_TOPMOST)
  ipcMain.removeHandler(IPC_CHANNELS_EXT.WINDOW_ALWAYS_ON_TOP)
  ipcMain.removeHandler(IPC_CHANNELS_EXT.WINDOW_GET_TOPMOST)
  ipcMain.removeHandler(IPC_CHANNELS_EXT.WINDOW_LIST_TOPMOST)
  ipcMain.removeHandler(IPC_CHANNELS_EXT.WINDOW_SET_OPACITY)
  ipcMain.removeHandler(IPC_CHANNELS_EXT.WINDOW_SET_TITLE)
  ipcMain.removeHandler(IPC_CHANNELS_EXT.WINDOW_TILE_LAYOUT)
  ipcMain.removeHandler(IPC_CHANNELS_EXT.WINDOW_CASCADE_LAYOUT)
  ipcMain.removeHandler('window:stack-layout')
  ipcMain.removeHandler(IPC_CHANNELS_EXT.WINDOW_MINIMIZE_ALL)
  ipcMain.removeHandler(IPC_CHANNELS_EXT.WINDOW_RESTORE_ALL)
  ipcMain.removeHandler(IPC_CHANNELS_EXT.WINDOW_ADD_TO_GROUP)
  ipcMain.removeHandler(IPC_CHANNELS_EXT.WINDOW_RESTORE_GROUP)
  ipcMain.removeHandler(IPC_CHANNELS_EXT.WINDOW_SCREENSHOT)
  ipcMain.removeHandler(IPC_CHANNELS_EXT.WINDOW_TOGGLE_FAVORITE)
  ipcMain.removeHandler(IPC_CHANNELS_EXT.WINDOW_GET_FAVORITES)
  ipcMain.removeHandler(IPC_CHANNELS_EXT.WINDOW_OPEN_WORKING_DIR)
  ipcMain.removeHandler('window:thumbnails-batch')
  ipcMain.removeHandler('window:thumbnail-refresh')
  ipcMain.removeHandler('window:groups')
  ipcMain.removeHandler('window:set-alias')
  ipcMain.removeHandler('window:viewport-config')
}

export function getWindowManager(): WindowManager | null {
  return windowManager ?? ScannerRegistry.getInstance('window')
}

export function getThumbnailService(): ThumbnailService | null {
  return thumbnailService
}
