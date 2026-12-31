import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { ipcMainMock, notifyTaskCompleteMock, notifyTaskErrorMock } = vi.hoisted(() => ({
  ipcMainMock: {
    handle: vi.fn(),
    removeHandler: vi.fn()
  },
  notifyTaskCompleteMock: vi.fn().mockResolvedValue(undefined),
  notifyTaskErrorMock: vi.fn().mockResolvedValue(undefined)
}))

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => process.cwd()) },
  BrowserWindow: { getAllWindows: vi.fn(() => []) },
  ipcMain: ipcMainMock
}))

vi.mock('../services/NotificationService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/NotificationService')>()
  return {
    ...actual,
    getNotificationService: () => ({
      notifyTaskComplete: notifyTaskCompleteMock,
      notifyTaskError: notifyTaskErrorMock
    })
  }
})

import { AITaskTracker } from '../services/AITaskTracker'
import { notificationEventId } from '../services/NotificationService'
import { cleanupAITaskHandlers, setupAITaskHandlers } from './aiTaskHandlers'

describe('AI task notification ownership', () => {
  const mainWindow = {
    isDestroyed: vi.fn(() => false),
    webContents: {
      id: 1,
      isDestroyed: vi.fn(() => false),
      send: vi.fn()
    }
  }
  const processScanner = {
    getAll: vi.fn().mockResolvedValue([]),
    getInventorySnapshot: vi.fn().mockResolvedValue([]),
    getRawProcessEnumerationSnapshot: vi.fn(() => ({ capturedAt: Date.now() }))
  }
  let tracker: AITaskTracker

  beforeEach(() => {
    cleanupAITaskHandlers()
    vi.clearAllMocks()
    tracker = new AITaskTracker(processScanner as never)
  })

  afterEach(() => {
    cleanupAITaskHandlers()
    tracker.cleanup()
  })

  it('refreshes AI resources from one exact process generation and publishes it to the scanner cache', async () => {
    const observedAt = Date.now()
    const processFixture = {
      pid: 43_101,
      ppid: 0,
      name: 'codex-native-resume-state-db-only-0.145.0.exe',
      command: 'codex-native-resume-state-db-only-0.145.0.exe',
      cpu: 2,
      memory: 256,
      startTime: observedAt - 30_000,
      status: 'running',
      type: 'ai-tool',
      workingDir: 'D:/work/manual-refresh'
    }
    processScanner.getInventorySnapshot.mockResolvedValueOnce([processFixture] as never)
    processScanner.getRawProcessEnumerationSnapshot.mockReturnValueOnce({ capturedAt: observedAt })
    const updateAITasks = vi.fn()
    setupAITaskHandlers(mainWindow as never, {
      processScanner,
      aiTaskTracker: tracker,
      aliasManager: tracker.getAliasManager(),
      scannerCache: { updateAITasks },
      windowManager: {
        scanWindows: vi.fn().mockResolvedValue({ data: [] }),
        scanWindowsForExplicitRecall: vi.fn().mockResolvedValue({ data: [] })
      }
    } as never)
    const scanHandler = ipcMainMock.handle.mock.calls
      .find(([registered]) => registered === 'ai-task:scan')?.[1]

    const tasks = await scanHandler?.({})

    expect(processScanner.getInventorySnapshot).toHaveBeenCalledWith({ refresh: true })
    expect(tasks).toHaveLength(1)
    expect(tasks[0]?.metrics).toMatchObject({
      currentCpu: 2,
      currentMemoryMB: 256,
      processCount: 1,
      resourceUpdatedAt: observedAt
    })
    expect(updateAITasks).toHaveBeenCalledWith(tasks)
  })

  it('keeps replay identity stable, advances real same-generation completions, and detaches on cleanup', async () => {
    setupAITaskHandlers(mainWindow as never, {
      processScanner,
      aiTaskTracker: tracker,
      aliasManager: tracker.getAliasManager(),
      windowManager: {
        scanWindows: vi.fn().mockResolvedValue({ data: [] }),
        scanWindowsForExplicitRecall: vi.fn().mockResolvedValue({ data: [] })
      }
    } as never)

    const startTime = Date.now() - 30_000
    const processFixture = {
      pid: 43_001,
      ppid: 0,
      name: 'codex-native-resume-state-db-only-0.145.0.exe',
      command: 'codex-native-resume-state-db-only-0.145.0.exe',
      cpu: 1,
      memory: 128,
      startTime,
      status: 'running',
      type: 'ai-tool',
      workingDir: 'D:/work/notification-owner'
    }
    const [task] = await tracker.scanForAITasks([processFixture] as never)
    expect(task).toBeDefined()

    tracker.ingestCliOutputEvent({
      tool: 'codex',
      stream: 'stdout',
      line: 'Working',
      progress: null,
      confidence: 1,
      phase: 'working',
      observedAt: Date.now(),
      eventType: 'phase_marker',
      rawSource: 'line',
      instanceId: task.id
    })
    expect(tracker.getTaskById(task.id)?.everActive).toBe(true)

    tracker.applyProgressProbeStateForTests({
      taskId: task.id,
      monitorState: 'completed',
      finalizeAfterMs: 0
    })

    await vi.waitFor(() => expect(notifyTaskCompleteMock).toHaveBeenCalledTimes(1))
    expect(notifyTaskCompleteMock).toHaveBeenCalledWith(
      'Codex CLI',
      expect.any(Number),
      expect.any(String),
      task.id,
      undefined,
      undefined,
      expect.objectContaining({
        taskStartedAt: task.startTime,
        toolType: 'codex',
        transitionId: expect.any(String)
      })
    )

    const firstHistory = tracker.getHistory()[0]!
    const firstIdentity = notifyTaskCompleteMock.mock.calls[0]![6]
    expect(firstHistory.completionEventId).toMatch(/^[0-9a-f-]{36}$/i)
    expect(firstHistory.notificationEventId).toBe(notificationEventId(firstHistory.completionEventId!))
    expect(firstIdentity.transitionId).toBe(firstHistory.completionEventId)
    tracker.emit('task-completed', firstHistory)
    await vi.waitFor(() => expect(notifyTaskCompleteMock).toHaveBeenCalledTimes(2))
    expect(notifyTaskCompleteMock.mock.calls[1]![6]).toEqual(firstIdentity)

    const [resumedTask] = await tracker.scanForAITasks([processFixture] as never)
    expect(resumedTask).toMatchObject({ id: task.id, startTime: task.startTime })
    tracker.ingestCliOutputEvent({
      tool: 'codex',
      stream: 'stdout',
      line: 'Working again',
      progress: null,
      confidence: 1,
      phase: 'working',
      observedAt: Date.now() + 1,
      eventType: 'phase_marker',
      rawSource: 'line',
      instanceId: resumedTask.id
    })
    tracker.applyProgressProbeStateForTests({
      taskId: resumedTask.id,
      monitorState: 'completed',
      finalizeAfterMs: 0
    })
    await vi.waitFor(() => expect(notifyTaskCompleteMock).toHaveBeenCalledTimes(3))
    const secondHistory = tracker.getHistory().find(entry => entry !== firstHistory)!
    const secondIdentity = notifyTaskCompleteMock.mock.calls[2]![6]
    expect(secondIdentity).toEqual(expect.objectContaining({
      taskStartedAt: task.startTime,
      toolType: 'codex',
      transitionId: secondHistory.completionEventId
    }))
    expect(secondIdentity).not.toEqual(firstIdentity)

    const truncatedHistory = vi.spyOn(tracker, 'getHistory').mockReturnValue([secondHistory])
    tracker.emit('task-completed', secondHistory)
    await vi.waitFor(() => expect(notifyTaskCompleteMock).toHaveBeenCalledTimes(4))
    expect(notifyTaskCompleteMock.mock.calls[3]![6]).toEqual(secondIdentity)
    truncatedHistory.mockRestore()

    cleanupAITaskHandlers()
    expect(tracker.listenerCount('task-completed')).toBe(0)
    tracker.emit('task-completed', {
      id: 'late-generation',
      toolType: 'codex',
      startTime,
      endTime: Date.now(),
      duration: 1,
      status: 'completed'
    })
    await Promise.resolve()
    expect(notifyTaskCompleteMock).toHaveBeenCalledTimes(4)
  })

  it('keeps manager-owned compatibility start and stop calls read-only', async () => {
    const startTracking = vi.spyOn(tracker, 'startTracking')
    const stopTracking = vi.spyOn(tracker, 'stopTracking')
    const stopTask = vi.spyOn(tracker, 'stopTask')
    const scanForAITasks = vi.spyOn(tracker, 'scanForAITasks')
    setupAITaskHandlers(mainWindow as never, {
      processScanner,
      aiTaskTracker: tracker,
      aliasManager: tracker.getAliasManager(),
      windowManager: {
        scanWindows: vi.fn().mockResolvedValue({ data: [] }),
        scanWindowsForExplicitRecall: vi.fn().mockResolvedValue({ data: [] })
      }
    } as never)
    const handlerFor = (channel: string) => ipcMainMock.handle.mock.calls
      .find(([registered]) => registered === channel)?.[1]
    const start = handlerFor('ai-task:start-tracking')
    const stop = handlerFor('ai-task:stop-tracking')

    await Promise.all([start?.({}, 43_001), start?.({}, 43_001)])
    await stop?.({}, 43_001)
    await stop?.({}, 0)

    expect(startTracking).not.toHaveBeenCalled()
    expect(scanForAITasks).not.toHaveBeenCalled()
    expect(stopTask).not.toHaveBeenCalled()
    expect(stopTracking).not.toHaveBeenCalled()
  })
})
