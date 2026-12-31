import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { aiTaskWindowRequestSchema } from '@shared/schemas/r8-runtime'
import { IPC_CHANNELS_EXT, type AIRenameAndApplyRequest, type WindowInfo } from '@shared/types-extended'

const electronMock = vi.hoisted(() => {
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  return {
    handlers,
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => handlers.set(channel, handler)),
    removeHandler: vi.fn((channel: string) => handlers.delete(channel))
  }
})

vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: vi.fn(() => []) },
  ipcMain: {
    handle: electronMock.handle,
    removeHandler: electronMock.removeHandler
  }
}))

vi.mock('../utils/rateLimiter', () => ({
  RATE_LIMITS: new Proxy({}, { get: () => 1 }),
  withRateLimit: (_channel: string, _limit: number, handler: (...args: unknown[]) => unknown) => handler
}))

vi.mock('../services/runtime/ScannerRegistry', () => ({
  ScannerRegistry: { getInstance: vi.fn(() => null) }
}))

vi.mock('./processHandlers', () => ({ getProcessScanner: vi.fn(() => null) }))
vi.mock('./windowHandlers', () => ({ getWindowManager: vi.fn(() => null) }))
vi.mock('../services/NotificationService', () => ({
  getNotificationService: vi.fn(() => ({})),
  notificationEventId: vi.fn((id: string) => id)
}))

import { cleanupAITaskHandlers, setupAITaskHandlers } from './aiTaskHandlers'

const aiTaskHandlers = readFileSync(resolve(process.cwd(), 'src/main/ipc/aiTaskHandlers.ts'), 'utf8')
const windowHandlers = readFileSync(resolve(process.cwd(), 'src/main/ipc/windowHandlers.ts'), 'utf8')
const extendedPreload = readFileSync(resolve(process.cwd(), 'src/preload/extended.ts'), 'utf8')
const rendererGlobals = readFileSync(resolve(process.cwd(), 'src/renderer/types/global.d.ts'), 'utf8')

describe('AI task native window recall trust boundary', () => {
  it('does not expose any renderer-callable terminal capture bridge', () => {
    expect(windowHandlers).not.toContain("ipcMain.handle('window:stream-source'")
    expect(extendedPreload).not.toContain("ipcRenderer.invoke('window:stream-source'")
    expect(extendedPreload).not.toContain('getStreamSource')
    expect(extendedPreload).not.toContain("action: 'stream-source'")
    expect(rendererGlobals).not.toContain('getStreamSource')
    expect(aiTaskHandlers).not.toContain('resolveStreamSource')
    expect(aiTaskHandlers).not.toContain("request.action === 'stream-source'")
  })

  it('rejects the removed stream-source action at the runtime schema boundary', () => {
    expect(aiTaskWindowRequestSchema.safeParse({
      taskId: 'task-1',
      taskStartedAt: 1,
      action: 'stream-source'
    }).success).toBe(false)
    expect(aiTaskWindowRequestSchema.safeParse({
      taskId: 'task-1',
      taskStartedAt: 1,
      action: 'focus'
    }).success).toBe(true)
  })

  it('guards task generation before and during the native focus side effect', () => {
    const focus = aiTaskHandlers.indexOf('await wm.focusWindow')
    const preFocusGuard = aiTaskHandlers.lastIndexOf('if (!isCurrentTaskGeneration())', focus)
    const postFocusGuard = aiTaskHandlers.indexOf('const taskAfterFocus', focus)
    const response = aiTaskHandlers.indexOf('return aiTaskWindowResponseSchema.parse', postFocusGuard)
    const guardedBlock = aiTaskHandlers.slice(postFocusGuard, response)

    expect(focus).toBeGreaterThan(-1)
    expect(preFocusGuard).toBeGreaterThan(-1)
    expect(preFocusGuard).toBeLessThan(focus)
    expect(postFocusGuard).toBeGreaterThan(focus)
    expect(response).toBeGreaterThan(postFocusGuard)
    expect(aiTaskHandlers.slice(focus, postFocusGuard)).toContain('isCurrentTaskGeneration')
    expect(guardedBlock).toContain('taskAfterFocus.startTime !== request.taskStartedAt')
    expect(guardedBlock).toContain("taskAfterFocus.identitySource === 'managed-terminal'")
  })

  it('passes a live fingerprint-verified Window identity into AI task focus', async () => {
    electronMock.handlers.clear()
    const task = {
      id: 'task-focus-1',
      pid: 4242,
      startTime: 1_000,
      identitySource: 'process'
    }
    const liveWindow: WindowInfo = {
      hwnd: 9001,
      title: 'AI terminal',
      processName: 'tool.exe',
      pid: task.pid,
      className: 'ConsoleWindowClass',
      rect: { x: 10, y: 20, width: 800, height: 600 },
      isVisible: true,
      isMinimized: false,
      isSystemWindow: false,
      ownerProcessStartedAt: task.startTime,
      fingerprintHash: '0123456789abcdef',
      windowLeaseId: 7
    }
    const exactTarget = {
      kind: 'window' as const,
      hwnd: liveWindow.hwnd,
      ownerPid: liveWindow.pid,
      ownerProcessStartedAt: task.startTime,
      fingerprintHash: '0123456789abcdef',
      windowLeaseId: 7
    }
    const verifiedTarget = {
      ...exactTarget,
      expectedTitle: liveWindow.title,
      expectedClassName: liveWindow.className,
      expectedProcessName: liveWindow.processName,
      rect: liveWindow.rect
    }
    const focusWindow = vi.fn().mockResolvedValue({ success: true })
    const verifyExactWindowTarget = vi.fn().mockResolvedValue({
      success: true,
      data: { target: verifiedTarget, window: liveWindow }
    })
    const tracker = {
      setWindowScanner: vi.fn(),
      setRecallWindowScanner: vi.fn(),
      on: vi.fn(),
      off: vi.fn(),
      getAllTasks: vi.fn(() => [task]),
      getTaskById: vi.fn(() => task),
      resolveTaskWindow: vi.fn().mockResolvedValue(liveWindow)
    }
    setupAITaskHandlers({
      isDestroyed: () => false,
      webContents: { id: 1, isDestroyed: () => false, send: vi.fn() }
    } as never, {
      processScanner: { scan: vi.fn().mockResolvedValue({ success: true, data: [] }) },
      aiTaskTracker: tracker,
      aliasManager: { getAll: vi.fn(() => []) },
      windowManager: {
        getWindowFingerprintHash: vi.fn(() => exactTarget.fingerprintHash),
        verifyExactWindowTarget,
        focusWindow
      }
    } as never, {
      assertAiTaskGenerationSender: vi.fn()
    } as never)
    const handler = electronMock.handlers.get(IPC_CHANNELS_EXT.AI_TASK_FOCUS)
    if (!handler) throw new Error('AI focus handler was not registered')

    await expect(handler({ sender: { id: 1 } }, {
      taskId: task.id,
      taskStartedAt: task.startTime,
      action: 'focus'
    })).resolves.toMatchObject({ success: true, hwnd: liveWindow.hwnd })
    expect(verifyExactWindowTarget).toHaveBeenCalledExactlyOnceWith(exactTarget)
    expect(focusWindow).toHaveBeenCalledExactlyOnceWith(
      liveWindow.hwnd,
      liveWindow.pid,
      expect.any(Function),
      verifiedTarget
    )
    cleanupAITaskHandlers()
  })
})

describe('AI rename exact window boundary', () => {
  const target = {
    kind: 'window' as const,
    hwnd: 9001,
    ownerPid: 4242,
    ownerProcessStartedAt: 1_700_000_000_000,
    fingerprintHash: '0123456789abcdef',
    windowLeaseId: 7
  }
  const liveWindow: WindowInfo = {
    hwnd: target.hwnd,
    title: 'Original title',
    processName: 'tool.exe',
    pid: target.ownerPid,
    className: 'ConsoleWindowClass',
    rect: { x: 10, y: 20, width: 800, height: 600 },
    isVisible: true,
    isMinimized: false,
    isSystemWindow: false
  }
  const verifiedTarget = {
    ...target,
    expectedTitle: liveWindow.title,
    expectedClassName: liveWindow.className,
    expectedProcessName: liveWindow.processName,
    rect: liveWindow.rect
  }
  const payload: AIRenameAndApplyRequest = {
    alias: {
      id: 'alias-1',
      alias: 'old-name',
      matchCriteria: { toolType: 'other', pid: target.ownerPid },
      createdAt: 1,
      lastMatchedAt: 1,
      autoGenerated: false
    },
    newName: 'new-name',
    hwnd: target.hwnd,
    pid: target.ownerPid,
    toolType: 'other',
    toolDisplayName: 'AI Tool',
    originalTitle: liveWindow.title,
    target,
    confirmedBy: 'window-alias-rename',
    applyToExternalWindow: true,
    requestedAt: 1
  }

  beforeEach(() => {
    electronMock.handlers.clear()
    electronMock.handle.mockClear()
    electronMock.removeHandler.mockClear()
  })

  afterEach(() => cleanupAITaskHandlers())

  function setupRename(options: {
    authorize?: boolean
    generationCurrent?: boolean
    verifications?: Array<{ success: boolean; data?: { target: typeof verifiedTarget; window: WindowInfo }; error?: string }>
  } = {}) {
    const aliasSet = vi.fn(() => true)
    const aliasRemove = vi.fn(() => true)
    const verifyExactWindowTarget = vi.fn()
    for (const result of options.verifications ?? [
      { success: true, data: { target: verifiedTarget, window: liveWindow } },
      { success: true, data: { target: verifiedTarget, window: liveWindow } }
    ]) verifyExactWindowTarget.mockResolvedValueOnce(result)
    const setWindowTitle = vi.fn().mockResolvedValue({ success: true })
    const tracker = {
      setWindowScanner: vi.fn(),
      setRecallWindowScanner: vi.fn(),
      on: vi.fn(),
      off: vi.fn(),
      getAllTasks: vi.fn(() => [])
    }
    const runtimeService = {
      assertAiTaskGenerationSender: vi.fn(),
      isWindowDetailSender: vi.fn(() => options.authorize ?? false),
      isWindowTargetGenerationCurrent: vi.fn(() => options.generationCurrent ?? true)
    }
    setupAITaskHandlers({
      isDestroyed: () => false,
      webContents: { id: 1, isDestroyed: () => false, send: vi.fn() }
    } as never, {
      processScanner: {
        getBasicInfo: vi.fn(() => ({
          pid: target.ownerPid,
          name: liveWindow.processName,
          command: liveWindow.processName,
          startTime: target.ownerProcessStartedAt,
          startTimeReal: target.ownerProcessStartedAt,
          workingDir: 'D:/repo'
        })),
        scan: vi.fn().mockResolvedValue({ success: true, data: [] })
      },
      aiTaskTracker: tracker,
      aliasManager: {
        getAll: vi.fn(() => []),
        set: aliasSet,
        remove: aliasRemove
      },
      windowManager: { verifyExactWindowTarget, setWindowTitle }
    } as never, runtimeService as never)
    const handler = electronMock.handlers.get(IPC_CHANNELS_EXT.AI_ALIAS_RENAME_AND_APPLY)
    if (!handler) throw new Error('AI rename handler was not registered')
    return { aliasRemove, aliasSet, handler, runtimeService, setWindowTitle, verifyExactWindowTarget }
  }

  it('revalidates sender, generation, and fingerprint before persistence and SetWindowText', async () => {
    const runtime = setupRename()

    await expect(runtime.handler({ sender: { id: 1 } }, payload)).resolves.toMatchObject({
      success: true,
      titleApplied: true
    })
    expect(runtime.verifyExactWindowTarget).toHaveBeenCalledTimes(2)
    expect(runtime.runtimeService.isWindowTargetGenerationCurrent).toHaveBeenCalledTimes(2)
    expect(runtime.aliasSet).toHaveBeenCalledOnce()
    expect(runtime.setWindowTitle).toHaveBeenCalledExactlyOnceWith(
      target.hwnd,
      expect.stringContaining('new-name'),
      verifiedTarget
    )
  })

  it('rejects a sibling renderer before target verification or persistence', async () => {
    const runtime = setupRename({ authorize: false })

    await expect(runtime.handler({ sender: { id: 2 } }, payload)).rejects.toThrow(/E_PERMISSION/)
    expect(runtime.verifyExactWindowTarget).not.toHaveBeenCalled()
    expect(runtime.aliasSet).not.toHaveBeenCalled()
    expect(runtime.setWindowTitle).not.toHaveBeenCalled()
  })

  it('still verifies the exact target for alias-only persistence', async () => {
    const runtime = setupRename({
      verifications: [{ success: true, data: { target: verifiedTarget, window: liveWindow } }]
    })

    await expect(runtime.handler({ sender: { id: 1 } }, {
      ...payload,
      applyToExternalWindow: false
    })).resolves.toMatchObject({ success: true, titleApplied: false })
    expect(runtime.verifyExactWindowTarget).toHaveBeenCalledExactlyOnceWith(target)
    expect(runtime.aliasSet).toHaveBeenCalledOnce()
    expect(runtime.setWindowTitle).not.toHaveBeenCalled()
  })

  it('rejects a stale generation before persistence', async () => {
    const runtime = setupRename({ generationCurrent: false })

    await expect(runtime.handler({ sender: { id: 1 } }, payload)).resolves.toMatchObject({
      success: false,
      code: 'WINDOW_TARGET_INVALID'
    })
    expect(runtime.aliasSet).not.toHaveBeenCalled()
    expect(runtime.setWindowTitle).not.toHaveBeenCalled()
  })

  it('rolls persistence back when the exact window changes immediately before SetWindowText', async () => {
    const runtime = setupRename({
      verifications: [
        { success: true, data: { target: verifiedTarget, window: liveWindow } },
        { success: false, error: 'E_STALE:window fingerprint changed' }
      ]
    })

    await expect(runtime.handler({ sender: { id: 1 } }, payload)).resolves.toMatchObject({
      success: false,
      code: 'WINDOW_TARGET_INVALID'
    })
    expect(runtime.aliasSet).toHaveBeenCalledOnce()
    expect(runtime.aliasRemove).toHaveBeenCalledWith(payload.alias.id)
    expect(runtime.setWindowTitle).not.toHaveBeenCalled()
  })
})
