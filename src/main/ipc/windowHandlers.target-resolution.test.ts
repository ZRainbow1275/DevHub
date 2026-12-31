import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IPC_CHANNELS_EXT } from '@shared/types-extended'
import type {
  WindowExactOperationRequest,
  WindowTargetResolutionRequest,
  WindowTargetResolutionResult
} from '@shared/schemas/r8-runtime'
import { cleanupWindowHandlers, setupWindowHandlers } from './windowHandlers'
import { ScannerCache } from '../services/ScannerCache'

const electronMock = vi.hoisted(() => {
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  return {
    handlers,
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      handlers.set(channel, handler)
    }),
    removeHandler: vi.fn((channel: string) => {
      handlers.delete(channel)
    })
  }
})

const thumbnailMock = vi.hoisted(() => ({
  captureBatch: vi.fn(async (_request: unknown) => ({
    entries: [{
      hwnd: 9001,
      fingerprintHash: '0123456789abcdef',
      thumbnailDataUrl: 'data:image/png;base64,c2FmZQ==',
      capturedAt: 1_234,
      isStale: false,
      groupId: null,
      alias: null,
      pid: 4242,
      title: 'DevHub',
      exe: 'devhub.exe',
      processName: 'devhub.exe',
      rect: { x: 10, y: 20, width: 1280, height: 720 },
      isVisible: true,
      isMinimized: false,
      virtualDesktopId: null,
      monitorId: 0,
      desktopId: null
    }],
    captured: 1,
    cacheHits: 0,
    failed: 0,
    generatedAt: 1_234,
    source: 'electron-desktop-capturer'
  })),
  refresh: vi.fn(),
  invalidateExactTargets: vi.fn()
}))

const auditMock = vi.hoisted(() => ({ log: vi.fn() }))

vi.mock('electron', () => ({
  BrowserWindow: class BrowserWindow {},
  ipcMain: {
    handle: electronMock.handle,
    removeHandler: electronMock.removeHandler
  }
}))

vi.mock('../utils/rateLimiter', () => ({
  RATE_LIMITS: { SCAN: 1, QUERY: 1, ACTION: 1 },
  withRateLimit: (_channel: string, _limit: number, handler: (...args: unknown[]) => unknown) => handler
}))

vi.mock('../services/runtime/ScannerRegistry', () => ({
  ScannerRegistry: { getInstance: vi.fn(() => null) }
}))

vi.mock('../services/WindowManager', () => ({
  WindowManager: class WindowManager {}
}))

vi.mock('../services/WindowBatchExecutor', () => ({
  WindowBatchExecutor: class WindowBatchExecutor {
    dispose(): void {}
  }
}))

vi.mock('../services/ThumbnailService', () => ({
  ThumbnailService: class ThumbnailService {
    captureBatch = thumbnailMock.captureBatch
    refresh = thumbnailMock.refresh
    invalidateExactTargets = thumbnailMock.invalidateExactTargets
    dispose(): void {}
  }
}))

vi.mock('../services/MonitorService', () => ({
  MonitorService: class MonitorService {
    watch(): () => void {
      return () => undefined
    }
  }
}))

vi.mock('../services/VirtualDesktopService', () => ({
  VirtualDesktopService: class VirtualDesktopService {}
}))

vi.mock('../services/WindowLayoutPresetStore', () => ({
  WindowLayoutPresetStore: class WindowLayoutPresetStore {}
}))

vi.mock('../services/integrations/Win32ForegroundEventWatcher', () => ({
  Win32ForegroundEventWatcher: class Win32ForegroundEventWatcher {}
}))

vi.mock('../services/AuditLogger', () => ({
  auditLogger: auditMock
}))

const REQUEST_ID = '11111111-1111-4111-8111-111111111111'

function resolutionHandler() {
  const handler = electronMock.handlers.get(IPC_CHANNELS_EXT.WINDOW_RESOLVE_TARGET)
  if (!handler) throw new Error('window target resolution handler was not registered')
  return handler as (_event: unknown, request: WindowTargetResolutionRequest) => Promise<WindowTargetResolutionResult>
}

function exactOperationHandler() {
  const handler = electronMock.handlers.get(IPC_CHANNELS_EXT.WINDOW_EXECUTE_EXACT)
  if (!handler) throw new Error('exact window operation handler was not registered')
  return handler as (_event: unknown, request: WindowExactOperationRequest) => Promise<{ success: boolean; error?: string }>
}

function thumbnailBatchHandler() {
  const handler = electronMock.handlers.get('window:thumbnails-batch')
  if (!handler) throw new Error('thumbnail batch handler was not registered')
  return handler as (_event: unknown, request: unknown) => Promise<unknown>
}

function saveSnapshotHandler() {
  const handler = electronMock.handlers.get(IPC_CHANNELS_EXT.WINDOW_SAVE_SNAPSHOT)
  if (!handler) throw new Error('window snapshot handler was not registered')
  return handler as (_event: unknown, request: unknown) => Promise<unknown>
}

function request(): WindowTargetResolutionRequest {
  return {
    window: {
      hwnd: 9001,
      title: 'DevHub',
      processName: 'devhub.exe',
      pid: 4242,
      className: 'Chrome_WidgetWin_1',
      rect: { x: 10, y: 20, width: 1280, height: 720 },
      isVisible: true,
      isMinimized: false,
      isSystemWindow: false
    },
    requestId: REQUEST_ID,
    expectedTarget: {
      kind: 'window',
      hwnd: 9001,
      ownerPid: 4242,
      ownerProcessStartedAt: 1_000,
      fingerprintHash: '0123456789abcdef',
      windowLeaseId: 7
    }
  }
}

function setup(resolveWindowDetailTarget?: (input: WindowTargetResolutionRequest) => WindowTargetResolutionResult): void {
  setupWindowHandlers(
    { isDestroyed: () => false, webContents: { id: 1, send: vi.fn() } } as never,
    { windowManager: {} } as never,
    resolveWindowDetailTarget ? { resolveWindowDetailTarget } : undefined
  )
}

function setupExact(options: {
  resolve?: (input: WindowTargetResolutionRequest) => WindowTargetResolutionResult
  authorize?: (senderId: number, target: WindowExactOperationRequest['target']) => boolean
  processScanner?: {
    getCachedInventorySnapshot: () => Array<{ pid: number; startTimeReal: number }>
    killExactProcess: ReturnType<typeof vi.fn>
  }
} = {}) {
  const input = request()
  const closeWindow = vi.fn().mockResolvedValue({ success: true })
  const moveWindow = vi.fn().mockResolvedValue({ success: true })
  const screenshotWindow = vi.fn().mockResolvedValue({ success: true, data: { path: 'safe.png' } })
  const openWorkingDirectory = vi.fn().mockResolvedValue({ success: true, data: { directory: 'D:/repo' } })
  const toggleFavorite = vi.fn().mockResolvedValue({ success: true, data: { favorite: true } })
  const setWindowTopmost = vi.fn().mockResolvedValue({ success: true })
  const sendTextToWindow = vi.fn().mockResolvedValue({
    success: true,
    data: { characters: 10, mode: 'sendinput' }
  })
  const getWindowProcessId = vi.fn().mockResolvedValue({ success: true, data: input.window.pid })
  const verifiedTarget = {
    ...input.expectedTarget!,
    expectedTitle: input.window.title,
    expectedClassName: input.window.className,
    expectedProcessName: input.window.processName,
    rect: input.window.rect
  }
  const verifyExactWindowTarget = vi.fn().mockResolvedValue({
    success: true,
    data: { target: verifiedTarget, window: input.window }
  })
  const windowManager = {
    getCachedWindows: vi.fn(() => [{
      ...input.window,
      ownerProcessStartedAt: input.expectedTarget!.ownerProcessStartedAt,
      fingerprintHash: input.expectedTarget!.fingerprintHash,
      windowLeaseId: input.expectedTarget!.windowLeaseId
    }]),
    getWindowProcessId,
    verifyExactWindowTarget,
    closeWindow,
    moveWindow,
    screenshotWindow,
    openWorkingDirectory,
    setWindowTopmost,
    toggleFavorite,
    focusWindow: vi.fn().mockResolvedValue({ success: true }),
    sendKeysToWindow: vi.fn().mockResolvedValue({ success: true }),
    sendTextToWindow
  }
  const resolveWindowDetailTarget = vi.fn(options.resolve ?? ((resolvedRequest: WindowTargetResolutionRequest): WindowTargetResolutionResult => ({
    requestId: resolvedRequest.requestId,
    observedAt: 1_234,
    status: 'resolved',
    target: resolvedRequest.expectedTarget!,
    retryable: false
  })))
  setupWindowHandlers(
    { isDestroyed: () => false, webContents: { id: 1, send: vi.fn() } } as never,
    { windowManager, processScanner: options.processScanner } as never,
    {
      resolveWindowDetailTarget,
      isWindowDetailSender: options.authorize ?? (() => false)
    }
  )
  return {
    closeWindow,
    getWindowProcessId,
    moveWindow,
    openWorkingDirectory,
    resolveWindowDetailTarget,
    screenshotWindow,
    setWindowTopmost,
    sendTextToWindow,
    toggleFavorite,
    verifiedTarget,
    verifyExactWindowTarget,
    windowManager
  }
}

describe('window exact-target resolution handler', () => {
  beforeEach(() => {
    electronMock.handlers.clear()
    electronMock.handle.mockClear()
    electronMock.removeHandler.mockClear()
    thumbnailMock.captureBatch.mockClear()
    thumbnailMock.refresh.mockClear()
    thumbnailMock.invalidateExactTargets.mockClear()
    auditMock.log.mockClear()
  })

  afterEach(() => {
    cleanupWindowHandlers()
  })

  it('publishes the same window revision to manual callers and the cache without sharing system rows', async () => {
    const scannerCache = new ScannerCache()
    const updated = vi.fn()
    scannerCache.on('windows:updated', updated)
    const ordinary = request().window
    const system = { ...ordinary, hwnd: 9002, isSystemWindow: true }
    const scanWindows = vi.fn()
      .mockResolvedValueOnce({ success: true, data: [ordinary, system] })
      .mockResolvedValueOnce({ success: true, data: [] })
      .mockResolvedValueOnce({ success: false, error: 'E_TIMEOUT' })
    setupWindowHandlers({ webContents: { id: 1 } } as never, { scannerCache, windowManager: { scanWindows } as never })
    const scan = electronMock.handlers.get(IPC_CHANNELS_EXT.WINDOW_SCAN)!
    scannerCache.updateWindows([ordinary])
    await expect(scan({}, true)).resolves.toMatchObject({ windowRevision: 2, data: [ordinary, system] })
    expect(scannerCache.getSnapshot().windows).toMatchObject({ windowRevision: 2, data: [ordinary] })
    expect(updated).toHaveBeenLastCalledWith(expect.objectContaining({ windowRevision: 2, hasChanges: false }))
    await expect(scan({}, false)).resolves.toMatchObject({ windowRevision: 3, data: [] })
    expect(scannerCache.getSnapshot().windows).toMatchObject({ windowRevision: 3, data: [] })
    await expect(scan({}, false)).resolves.toEqual({ success: false, error: 'E_TIMEOUT' })
    expect(scannerCache.getSnapshot().windows.windowRevision).toBe(3)
    scannerCache.setError('windows', 'E_NOT_READY')
    expect(scannerCache.updateWindows([])).toMatchObject({ windowRevision: 4, hasChanges: false })
    scannerCache.cleanup()
    expect(scannerCache.updateWindows([ordinary]).windowRevision).toBeGreaterThan(4)
  })

  it('forwards the complete typed window snapshot and expected identity to the main resolver', async () => {
    const input = request()
    const resolveWindowDetailTarget = vi.fn((resolvedRequest: WindowTargetResolutionRequest): WindowTargetResolutionResult => ({
      requestId: resolvedRequest.requestId,
      observedAt: 1_234,
      status: 'resolved',
      target: resolvedRequest.expectedTarget!,
      retryable: false
    }))
    setup(resolveWindowDetailTarget)

    await expect(resolutionHandler()({ sender: { id: 1 } }, input)).resolves.toEqual({
      requestId: REQUEST_ID,
      observedAt: 1_234,
      status: 'resolved',
      target: input.expectedTarget,
      retryable: false
    })
    expect(resolveWindowDetailTarget).toHaveBeenCalledExactlyOnceWith(input)
  })

  it('rejects hwnd/pid-only identity before invoking the main resolver', async () => {
    const resolveWindowDetailTarget = vi.fn()
    setup(resolveWindowDetailTarget)

    await expect(resolutionHandler()({ sender: { id: 1 } }, {
      hwnd: 9001,
      pid: 4242,
      requestId: REQUEST_ID
    } as never)).rejects.toThrow()
    expect(resolveWindowDetailTarget).not.toHaveBeenCalled()
  })

  it('reports scanner-not-ready when no main resolver is available', async () => {
    setup()

    await expect(resolutionHandler()({ sender: { id: 1 } }, request())).resolves.toMatchObject({
      requestId: REQUEST_ID,
      status: 'scanner-not-ready',
      target: null,
      retryable: true
    })
  })

  it('requires exact targets before persisting a window restore point', async () => {
    const input = request()
    const saveSnapshot = vi.fn().mockResolvedValue({ success: true, data: { id: 'restore-1' } })
    setupWindowHandlers(
      { isDestroyed: () => false, webContents: { id: 1, send: vi.fn() } } as never,
      { windowManager: { saveSnapshot } } as never
    )

    await expect(saveSnapshotHandler()({ sender: { id: 1 } }, {
      name: 'restore point',
      hwnds: [input.window.hwnd]
    })).resolves.toMatchObject({ success: false, error: expect.stringContaining('Validation error') })
    expect(saveSnapshot).not.toHaveBeenCalled()

    await expect(saveSnapshotHandler()({ sender: { id: 1 } }, {
      name: 'restore point',
      targets: [input.expectedTarget]
    })).resolves.toMatchObject({ success: true })
    expect(saveSnapshot).toHaveBeenCalledExactlyOnceWith(
      'restore point',
      undefined,
      [input.expectedTarget],
      undefined
    )
  })

  it('rejects unrelated popout senders before target resolution', async () => {
    const input = request()
    const resolveWindowDetailTarget = vi.fn()
    setupWindowHandlers(
      { isDestroyed: () => false, webContents: { id: 1, send: vi.fn() } } as never,
      { windowManager: {} } as never,
      { resolveWindowDetailTarget, isWindowDetailSender: () => false }
    )

    await expect(resolutionHandler()({ sender: { id: 2 } }, input)).rejects.toThrow(/E_PERMISSION/)
    expect(resolveWindowDetailTarget).not.toHaveBeenCalled()
  })

  it('lets only the owned whole Window surface resolve a selected inventory row', async () => {
    const input = request()
    const inventoryRequest = { ...input, expectedTarget: undefined }
    const resolveWindowDetailTarget = vi.fn((resolvedRequest: WindowTargetResolutionRequest): WindowTargetResolutionResult => ({
      requestId: resolvedRequest.requestId,
      observedAt: 1_234,
      status: 'resolved',
      target: input.expectedTarget!,
      retryable: false
    }))
    setupWindowHandlers(
      { isDestroyed: () => false, webContents: { id: 1, send: vi.fn() } } as never,
      { windowManager: {} } as never,
      {
        resolveWindowDetailTarget,
        isWindowInventorySender: senderId => senderId === 2,
        isWindowDetailSender: () => false
      }
    )

    await expect(resolutionHandler()({ sender: { id: 2 } }, inventoryRequest)).resolves.toMatchObject({
      status: 'resolved',
      target: input.expectedTarget
    })
    await expect(resolutionHandler()({ sender: { id: 3 } }, inventoryRequest)).rejects.toThrow(/E_PERMISSION/)
    expect(resolveWindowDetailTarget).toHaveBeenCalledTimes(1)
  })

  it('revalidates the exact owner generation in main before closing a window', async () => {
    const input = request()
    const { closeWindow, getWindowProcessId } = setupExact()

    await expect(exactOperationHandler()({ sender: { id: 1 } }, {
      target: input.expectedTarget!,
      operation: 'close',
      confirmedBy: 'window-detail'
    })).resolves.toEqual({ success: true })
    expect(getWindowProcessId).toHaveBeenCalledWith(input.window.hwnd)
    expect(closeWindow).toHaveBeenCalledExactlyOnceWith(
      input.window.hwnd,
      input.window.pid,
      1_000,
      expect.objectContaining(input.expectedTarget!)
    )
    expect(auditMock.log).toHaveBeenCalledExactlyOnceWith(
      'window:execute-exact',
      {
        senderId: 1,
        operation: 'close',
        confirmedBy: 'window-detail',
        target: input.expectedTarget,
        result: { success: true, data: null },
        error: null
      },
      'success',
      undefined
    )
  })

  it('passes the exact identity into the helper that performs a mutating window action', async () => {
    const input = request()
    const { moveWindow } = setupExact()

    await expect(exactOperationHandler()({ sender: { id: 1 } }, {
      target: input.expectedTarget!,
      operation: 'move-resize',
      rect: { x: 30, y: 40, width: 900, height: 600 },
      confirmedBy: 'window-detail'
    })).resolves.toEqual({ success: true })

    expect(moveWindow).toHaveBeenCalledExactlyOnceWith(
      input.window.hwnd,
      30,
      40,
      900,
      600,
      expect.objectContaining(input.expectedTarget!)
    )
  })

  it('does not carry topmost metadata across an HWND incarnation change', async () => {
    const input = request()
    const runtime = setupExact()

    await expect(exactOperationHandler()({ sender: { id: 1 } }, {
      target: input.expectedTarget!,
      operation: 'toggle-always-on-top',
      topmost: true,
      confirmedBy: 'window-detail'
    })).resolves.toMatchObject({ success: true })
    expect(runtime.setWindowTopmost).toHaveBeenCalledOnce()

    const getTopmost = electronMock.handlers.get(IPC_CHANNELS_EXT.WINDOW_GET_TOPMOST)
    const listTopmost = electronMock.handlers.get(IPC_CHANNELS_EXT.WINDOW_LIST_TOPMOST)
    if (!getTopmost || !listTopmost) throw new Error('topmost handlers were not registered')
    await expect(listTopmost({ sender: { id: 1 } })).resolves.toEqual({
      success: true,
      data: { hwnds: [input.window.hwnd], leases: [{ hwnd: input.window.hwnd, windowLeaseId: 7 }] }
    })

    runtime.windowManager.getCachedWindows.mockReturnValue([{
      ...input.window,
      ownerProcessStartedAt: 2_000,
      fingerprintHash: input.expectedTarget!.fingerprintHash,
      windowLeaseId: 8
    }])

    await expect(getTopmost({ sender: { id: 1 } }, input.window.hwnd)).resolves.toEqual({
      success: true,
      data: { hwnd: input.window.hwnd, topmost: false }
    })
    await expect(listTopmost({ sender: { id: 1 } })).resolves.toEqual({
      success: true,
      data: { hwnds: [], leases: [] }
    })
  })

  it('does not register renderer-reachable hwnd-only mutation handlers', () => {
    setupExact()

    for (const channel of [
      IPC_CHANNELS_EXT.WINDOW_FOCUS,
      IPC_CHANNELS_EXT.WINDOW_FOCUS_GROUP,
      IPC_CHANNELS_EXT.WINDOW_MOVE,
      IPC_CHANNELS_EXT.WINDOW_MINIMIZE,
      IPC_CHANNELS_EXT.WINDOW_MAXIMIZE,
      IPC_CHANNELS_EXT.WINDOW_RESTORE,
      IPC_CHANNELS_EXT.WINDOW_RESTORE_LAYOUT,
      IPC_CHANNELS_EXT.WINDOW_APPLY_LAYOUT,
      IPC_CHANNELS_EXT.WINDOW_RESTORE_SNAPSHOT,
      IPC_CHANNELS_EXT.WINDOW_RESTORE_PREVIOUS,
      IPC_CHANNELS_EXT.WINDOW_TILE_GROUP,
      IPC_CHANNELS_EXT.WINDOW_SET_TOPMOST,
      IPC_CHANNELS_EXT.WINDOW_ALWAYS_ON_TOP,
      IPC_CHANNELS_EXT.WINDOW_SET_OPACITY,
      IPC_CHANNELS_EXT.WINDOW_SET_TITLE,
      IPC_CHANNELS_EXT.WINDOW_TILE_LAYOUT,
      IPC_CHANNELS_EXT.WINDOW_CASCADE_LAYOUT,
      IPC_CHANNELS_EXT.WINDOW_MINIMIZE_ALL,
      IPC_CHANNELS_EXT.WINDOW_RESTORE_ALL,
      IPC_CHANNELS_EXT.WINDOW_RESTORE_GROUP,
      IPC_CHANNELS_EXT.WINDOW_SCREENSHOT,
      IPC_CHANNELS_EXT.WINDOW_TOGGLE_FAVORITE,
      IPC_CHANNELS_EXT.WINDOW_OPEN_WORKING_DIR,
      'window:layout-apply',
      'window:move-to-desktop',
      'window:move-to-monitor',
      'window:stack-layout',
      'window:minimize-group'
    ]) expect(electronMock.handlers.has(channel)).toBe(false)
  })

  it('rejects an hwnd-only thumbnail capture before the privacy boundary', async () => {
    const input = request()
    setupExact()

    await expect(thumbnailBatchHandler()({ sender: { id: 1 } }, {
      hwnds: [input.window.hwnd],
      maxAgeMs: 0
    })).rejects.toThrow()
    expect(thumbnailMock.captureBatch).not.toHaveBeenCalled()
  })

  it('revalidates the complete exact target before and after returning thumbnail bytes', async () => {
    const input = request()
    const runtime = setupExact()

    await expect(thumbnailBatchHandler()({ sender: { id: 1 } }, {
      hwnds: [input.window.hwnd],
      targets: [input.expectedTarget],
      maxAgeMs: 0
    })).resolves.toMatchObject({ captured: 1 })

    expect(runtime.verifyExactWindowTarget).toHaveBeenCalledTimes(2)
    expect(thumbnailMock.captureBatch).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        hwnds: [input.window.hwnd],
        targets: [input.expectedTarget]
      }),
      [input.window]
    )
  })

  it('keeps a verified thumbnail when a stale sibling target cannot be captured', async () => {
    const input = request()
    const runtime = setupExact()
    const siblingTarget = {
      kind: 'window' as const,
      hwnd: 9002,
      ownerPid: 4243,
      ownerProcessStartedAt: 2_000,
      fingerprintHash: 'fedcba9876543210',
      windowLeaseId: 8
    }
    runtime.verifyExactWindowTarget
      .mockResolvedValueOnce({ success: true, data: { target: runtime.verifiedTarget, window: input.window } })
      .mockResolvedValueOnce({ success: false, error: 'E_STALE:window owner changed' })
      .mockResolvedValueOnce({ success: true, data: { target: runtime.verifiedTarget, window: input.window } })

    await expect(thumbnailBatchHandler()({ sender: { id: 1 } }, {
      hwnds: [input.window.hwnd, siblingTarget.hwnd],
      targets: [input.expectedTarget, siblingTarget],
      maxAgeMs: 0
    })).resolves.toMatchObject({
      entries: [expect.objectContaining({ hwnd: input.window.hwnd })],
      failed: 1,
      unavailableReason: 'E_STALE:window owner changed'
    })

    expect(thumbnailMock.captureBatch).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        hwnds: [input.window.hwnd],
        targets: [input.expectedTarget]
      }),
      [input.window]
    )
    expect(thumbnailMock.invalidateExactTargets).toHaveBeenCalledExactlyOnceWith([siblingTarget])
  })

  it('keeps a verified thumbnail and reports a typed reason when a sibling changes after capture', async () => {
    const input = request()
    const runtime = setupExact()
    const siblingTarget = {
      kind: 'window' as const,
      hwnd: 9002,
      ownerPid: 4243,
      ownerProcessStartedAt: 2_000,
      fingerprintHash: 'fedcba9876543210',
      windowLeaseId: 8
    }
    const siblingWindow = {
      ...input.window,
      hwnd: siblingTarget.hwnd,
      pid: siblingTarget.ownerPid,
      ownerProcessStartedAt: siblingTarget.ownerProcessStartedAt,
      fingerprintHash: siblingTarget.fingerprintHash,
      windowLeaseId: siblingTarget.windowLeaseId
    }
    runtime.windowManager.getCachedWindows.mockReturnValue([
      {
        ...input.window,
        ownerProcessStartedAt: input.expectedTarget!.ownerProcessStartedAt,
        fingerprintHash: input.expectedTarget!.fingerprintHash,
        windowLeaseId: input.expectedTarget!.windowLeaseId
      },
      siblingWindow
    ])
    runtime.getWindowProcessId.mockImplementation(async (hwnd: number) => ({
      success: true,
      data: hwnd === siblingTarget.hwnd ? siblingTarget.ownerPid : input.window.pid
    }))
    runtime.verifyExactWindowTarget
      .mockResolvedValueOnce({ success: true, data: { target: runtime.verifiedTarget, window: input.window } })
      .mockResolvedValueOnce({ success: true, data: { target: siblingTarget, window: siblingWindow } })
      .mockResolvedValueOnce({ success: true, data: { target: runtime.verifiedTarget, window: input.window } })
      .mockResolvedValueOnce({ success: false, error: 'E_STALE:window lease changed after capture' })

    await expect(thumbnailBatchHandler()({ sender: { id: 1 } }, {
      hwnds: [input.window.hwnd, siblingTarget.hwnd],
      targets: [input.expectedTarget, siblingTarget],
      maxAgeMs: 0
    })).resolves.toMatchObject({
      entries: [expect.objectContaining({ hwnd: input.window.hwnd })],
      failed: 1,
      unavailableReason: 'E_STALE:window lease changed after capture'
    })

    expect(thumbnailMock.invalidateExactTargets).toHaveBeenCalledExactlyOnceWith([siblingTarget])
  })

  it('does not return captured thumbnail bytes after a late fingerprint mismatch', async () => {
    const input = request()
    const runtime = setupExact()
    runtime.verifyExactWindowTarget
      .mockResolvedValueOnce({ success: true, data: { target: runtime.verifiedTarget, window: input.window } })
      .mockResolvedValueOnce({ success: false, error: 'E_STALE:window fingerprint changed' })

    await expect(thumbnailBatchHandler()({ sender: { id: 1 } }, {
      hwnds: [input.window.hwnd],
      targets: [input.expectedTarget],
      maxAgeMs: 0
    })).rejects.toThrow(/E_STALE/)
    expect(thumbnailMock.captureBatch).toHaveBeenCalledOnce()
    expect(thumbnailMock.invalidateExactTargets).toHaveBeenCalledExactlyOnceWith([input.expectedTarget])
  })

  it('rejects a sibling thumbnail sender before capture', async () => {
    const input = request()
    const runtime = setupExact({ authorize: () => false })

    await expect(thumbnailBatchHandler()({ sender: { id: 2 } }, {
      hwnds: [input.window.hwnd],
      targets: [input.expectedTarget],
      maxAgeMs: 0
    })).rejects.toThrow(/E_PERMISSION/)
    expect(runtime.verifyExactWindowTarget).not.toHaveBeenCalled()
    expect(thumbnailMock.captureBatch).not.toHaveBeenCalled()
  })

  it.each([
    ['screenshot', 'screenshotWindow'],
    ['open-working-dir', 'openWorkingDirectory'],
    ['toggle-favorite', 'toggleFavorite']
  ] as const)('retains the complete verified target through exact %s', async (operation, method) => {
    const input = request()
    const runtime = setupExact()

    await expect(exactOperationHandler()({ sender: { id: 1 } }, {
      target: input.expectedTarget!,
      operation,
      confirmedBy: 'window-detail'
    })).resolves.toMatchObject({ success: true })

    expect(runtime.verifyExactWindowTarget).toHaveBeenCalledExactlyOnceWith(input.expectedTarget)
    expect(runtime[method]).toHaveBeenCalledExactlyOnceWith(
      input.window.hwnd,
      expect.objectContaining(input.expectedTarget!),
      expect.any(Function)
    )
    expect(runtime[method].mock.calls[0]?.[2]()).toBe(true)
  })

  it('rejects a sibling screenshot sender before reading or capturing the target', async () => {
    const input = request()
    const runtime = setupExact({ authorize: () => false })

    await expect(exactOperationHandler()({ sender: { id: 2 } }, {
      target: input.expectedTarget!,
      operation: 'screenshot',
      confirmedBy: 'window-detail'
    })).rejects.toThrow(/E_PERMISSION/)
    expect(runtime.verifyExactWindowTarget).not.toHaveBeenCalled()
    expect(runtime.screenshotWindow).not.toHaveBeenCalled()
    expect(auditMock.log).toHaveBeenCalledExactlyOnceWith(
      'window:execute-exact',
      {
        senderId: 2,
        operation: 'screenshot',
        confirmedBy: 'window-detail',
        target: input.expectedTarget,
        result: null,
        error: expect.stringContaining('E_PERMISSION')
      },
      'refused',
      expect.stringContaining('E_PERMISSION')
    )
  })

  it('audits a dispatcher rejection with the complete action-bound target and result', async () => {
    const input = request()
    const runtime = setupExact()
    runtime.screenshotWindow.mockResolvedValueOnce({ success: false, error: 'E_STALE:window changed during capture' })

    await expect(exactOperationHandler()({ sender: { id: 1 } }, {
      target: input.expectedTarget!,
      operation: 'screenshot',
      confirmedBy: 'window-detail'
    })).resolves.toEqual({ success: false, error: 'E_STALE:window changed during capture' })
    expect(auditMock.log).toHaveBeenCalledExactlyOnceWith(
      'window:execute-exact',
      {
        senderId: 1,
        operation: 'screenshot',
        confirmedBy: 'window-detail',
        target: input.expectedTarget,
        result: { success: false, data: null },
        error: 'E_STALE:window changed during capture'
      },
      'error',
      'E_STALE:window changed during capture'
    )
  })

  it('audits a dispatcher exception before propagating it to the caller', async () => {
    const input = request()
    const runtime = setupExact()
    runtime.screenshotWindow.mockRejectedValueOnce(new Error('native capture exploded'))

    await expect(exactOperationHandler()({ sender: { id: 1 } }, {
      target: input.expectedTarget!,
      operation: 'screenshot',
      confirmedBy: 'window-detail'
    })).rejects.toThrow('native capture exploded')
    expect(auditMock.log).toHaveBeenCalledExactlyOnceWith(
      'window:execute-exact',
      {
        senderId: 1,
        operation: 'screenshot',
        confirmedBy: 'window-detail',
        target: input.expectedTarget,
        result: null,
        error: 'native capture exploded'
      },
      'error',
      'native capture exploded'
    )
  })

  it('fails closed before an exact action when the live fingerprint no longer matches', async () => {
    const input = request()
    const runtime = setupExact()
    runtime.verifyExactWindowTarget.mockResolvedValueOnce({
      success: false,
      error: 'E_STALE:window fingerprint changed'
    })

    await expect(exactOperationHandler()({ sender: { id: 1 } }, {
      target: input.expectedTarget!,
      operation: 'screenshot',
      confirmedBy: 'window-detail'
    })).resolves.toEqual({ success: false, error: 'E_STALE:window fingerprint changed' })
    expect(runtime.screenshotWindow).not.toHaveBeenCalled()
  })

  it('does not execute after the exact owner generation is reused', async () => {
    const input = request()
    const { closeWindow } = setupExact({
      resolve: resolvedRequest => ({
        requestId: resolvedRequest.requestId,
        observedAt: 1_234,
        status: 'pid-reused',
        target: null,
        retryable: false
      })
    })

    await expect(exactOperationHandler()({ sender: { id: 1 } }, {
      target: input.expectedTarget!,
      operation: 'close',
      confirmedBy: 'window-detail'
    })).resolves.toEqual({ success: false, error: 'E_STALE:window owner generation changed' })
    expect(closeWindow).not.toHaveBeenCalled()
  })

  it('passes the exact owner and final generation guard into safe-key emission', async () => {
    const input = request()
    const { windowManager } = setupExact()

    await expect(exactOperationHandler()({ sender: { id: 1 } }, {
      target: input.expectedTarget!,
      operation: 'send-safe-keys',
      keys: 'Escape',
      confirmedBy: 'window-detail'
    })).resolves.toEqual({ success: true })

    expect(windowManager.sendKeysToWindow).toHaveBeenCalledOnce()
    const [hwnd, keys, ownerPid, verifyGeneration, ownerStartedAt] = windowManager.sendKeysToWindow.mock.calls[0]
    expect({ hwnd, keys, ownerPid, ownerStartedAt }).toEqual({
      hwnd: 9001,
      keys: 'Escape',
      ownerPid: 4242,
      ownerStartedAt: 1_000
    })
    expect(verifyGeneration()).toBe(true)
  })

  it('dispatches exact text with the owner generation guard and action-bound audit', async () => {
    const input = request()
    const { sendTextToWindow, verifyExactWindowTarget } = setupExact()

    await expect(exactOperationHandler()({ sender: { id: 1 } }, {
      target: input.expectedTarget!,
      operation: 'send-text',
      text: 'exact text',
      confirmedBy: 'process-batch-confirm-dialog'
    })).resolves.toEqual({
      success: true,
      data: { characters: 10, mode: 'sendinput' }
    })

    expect(sendTextToWindow).toHaveBeenCalledOnce()
    expect(verifyExactWindowTarget).toHaveBeenCalledTimes(2)
    const [hwnd, text, ownerPid, verifyGeneration, ownerStartedAt, exactTarget] = sendTextToWindow.mock.calls[0]
    expect({ hwnd, text, ownerPid, ownerStartedAt }).toEqual({
      hwnd: 9001,
      text: 'exact text',
      ownerPid: 4242,
      ownerStartedAt: 1_000
    })
    expect(verifyGeneration()).toBe(true)
    expect(exactTarget).toMatchObject(input.expectedTarget!)
    expect(auditMock.log).toHaveBeenCalledExactlyOnceWith(
      'window:execute-exact',
      {
        senderId: 1,
        operation: 'send-text',
        confirmedBy: 'process-batch-confirm-dialog',
        target: input.expectedTarget,
        result: { success: true, data: { characters: 10, mode: 'sendinput' } },
        error: null
      },
      'success',
      undefined
    )
  })

  it('does not let a late stale topmost result erase replacement lease state', async () => {
    const input = request()
    const firstTarget = input.expectedTarget!
    const replacementTarget = { ...firstTarget, windowLeaseId: 8 }
    let currentLease = firstTarget.windowLeaseId
    let finishFirst!: (result: { success: boolean }) => void
    const runtime = setupExact()
    runtime.setWindowTopmost
      .mockImplementationOnce(() => new Promise(resolve => { finishFirst = resolve }))
      .mockResolvedValueOnce({ success: true })
    runtime.verifyExactWindowTarget.mockImplementation(async target => {
      if (target.windowLeaseId !== currentLease) {
        return { success: false, error: 'E_STALE:window incarnation changed' }
      }
      return {
        success: true,
        data: {
          target: { ...runtime.verifiedTarget, ...target },
          window: {
            ...input.window,
            ownerProcessStartedAt: target.ownerProcessStartedAt,
            fingerprintHash: target.fingerprintHash,
            windowLeaseId: target.windowLeaseId
          }
        }
      }
    })
    runtime.windowManager.getCachedWindows.mockImplementation(() => [{
      ...input.window,
      ownerProcessStartedAt: replacementTarget.ownerProcessStartedAt,
      fingerprintHash: replacementTarget.fingerprintHash,
      windowLeaseId: currentLease
    }])

    const stalePending = exactOperationHandler()({ sender: { id: 1 } }, {
      target: firstTarget,
      operation: 'toggle-always-on-top',
      topmost: false,
      confirmedBy: 'window-detail'
    })
    await vi.waitFor(() => expect(runtime.setWindowTopmost).toHaveBeenCalledTimes(1))

    currentLease = replacementTarget.windowLeaseId
    await expect(exactOperationHandler()({ sender: { id: 1 } }, {
      target: replacementTarget,
      operation: 'toggle-always-on-top',
      topmost: true,
      confirmedBy: 'window-detail'
    })).resolves.toMatchObject({ success: true })

    finishFirst({ success: true })
    await expect(stalePending).resolves.toEqual({
      success: false,
      error: 'E_STALE:window incarnation changed'
    })
    const listTopmost = electronMock.handlers.get(IPC_CHANNELS_EXT.WINDOW_LIST_TOPMOST)!
    await expect(listTopmost({ sender: { id: 1 } })).resolves.toMatchObject({
      success: true,
      data: { leases: [{ hwnd: firstTarget.hwnd, windowLeaseId: replacementTarget.windowLeaseId }] }
    })
  })

  it('terminates the verified process generation instead of issuing a later raw PID kill', async () => {
    const input = request()
    const killExactProcess = vi.fn().mockResolvedValue(true)
    setupExact({
      processScanner: {
        getCachedInventorySnapshot: () => [{ pid: 4242, startTimeReal: 1_000 }],
        killExactProcess
      }
    })

    await expect(exactOperationHandler()({ sender: { id: 1 } }, {
      target: input.expectedTarget!,
      operation: 'kill-process',
      confirmedBy: 'window-detail'
    })).resolves.toEqual({ success: true })
    expect(killExactProcess).toHaveBeenCalledExactlyOnceWith(
      { pid: 4242, processStartedAt: 1_000 },
      { force: true }
    )
  })

  it('revalidates the exact window lease immediately before terminating its owner', async () => {
    const input = request()
    const killExactProcess = vi.fn().mockResolvedValue(true)
    const runtime = setupExact({
      processScanner: {
        getCachedInventorySnapshot: () => [{ pid: 4242, startTimeReal: 1_000 }],
        killExactProcess
      }
    })
    runtime.verifyExactWindowTarget
      .mockResolvedValueOnce({ success: true, data: { target: runtime.verifiedTarget, window: input.window } })
      .mockResolvedValueOnce({ success: false, error: 'E_STALE:window incarnation changed' })

    await expect(exactOperationHandler()({ sender: { id: 1 } }, {
      target: input.expectedTarget!,
      operation: 'kill-process',
      confirmedBy: 'window-detail'
    })).resolves.toEqual({ success: false, error: 'E_STALE:window incarnation changed' })
    expect(runtime.verifyExactWindowTarget).toHaveBeenCalledTimes(2)
    expect(killExactProcess).not.toHaveBeenCalled()
  })

  it('maps an owner exit during exact termination to a typed stale result', async () => {
    const input = request()
    const killExactProcess = vi.fn().mockRejectedValue(Object.assign(
      new Error('Process generation ended before termination'),
      { name: 'ProcessGenerationMissingError' }
    ))
    setupExact({
      processScanner: {
        getCachedInventorySnapshot: () => [{ pid: 4242, startTimeReal: 1_000 }],
        killExactProcess
      }
    })

    await expect(exactOperationHandler()({ sender: { id: 1 } }, {
      target: input.expectedTarget!,
      operation: 'kill-process',
      confirmedBy: 'window-detail'
    })).resolves.toEqual({ success: false, error: 'E_STALE:window owner generation changed' })
  })
})
