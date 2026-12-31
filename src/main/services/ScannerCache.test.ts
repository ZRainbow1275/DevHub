import { describe, expect, it, vi } from 'vitest'
import type { AITask, PortInfo, ProcessInfo, WindowInfo } from '@shared/types-extended'
import { ScannerCache } from './ScannerCache'

function createTask(): AITask {
  return {
    id: 'codex-session',
    toolType: 'codex',
    pid: 100,
    startTime: 1,
    status: { state: 'running', lastActivity: 1 },
    monitorState: 'initializing',
    metrics: {
      cpuHistory: [0],
      outputLineCount: 0,
      lastOutputTime: 1,
      idleDuration: 0
    }
  }
}

describe('ScannerCache AI task snapshots', () => {
  it('records scanner failures without throwing EventEmitter reserved error events', () => {
    const cache = new ScannerCache()
    const failed = vi.fn()
    cache.on('scanner:error', failed)

    expect(() => cache.setError('aiTasks', 'transient failure')).not.toThrow()
    expect(failed).toHaveBeenCalledWith({ type: 'aiTasks', error: 'transient failure' })
    expect(cache.getScanStatus().aiTasks.error).toBe('transient failure')
  })

  it('emits a diff after the tracker mutates a previously cached task in place', () => {
    const cache = new ScannerCache()
    const updated = vi.fn()
    const task = createTask()
    cache.on('aiTasks:updated', updated)

    cache.updateAITasks([task])
    updated.mockClear()
    task.pid = 200
    task.status.state = 'idle'
    task.monitorState = 'idle'

    const diff = cache.updateAITasks([task])

    expect(diff.updated).toEqual([{
      id: task.id,
      changes: expect.objectContaining({
        pid: 200,
        status: expect.objectContaining({ state: 'idle' }),
        monitorState: 'idle'
      })
    }])
    expect(updated).toHaveBeenCalledTimes(1)
    expect(cache.getAITasks()[0]).not.toBe(task)
  })

  it('emits explicit undefined changes when a new task generation drops stale terminal identity', () => {
    const cache = new ScannerCache()
    const task: AITask = {
      ...createTask(),
      managedSessionId: '11111111-1111-4111-8111-111111111111',
      stableKey: 'codex:old-generation',
      codexSessionId: '019fa56b-4a24-7932-a83b-111111111111'
    }
    cache.updateAITasks([task])

    const next: AITask = { ...task, startTime: 2 }
    delete next.managedSessionId
    delete next.stableKey
    delete next.codexSessionId
    const diff = cache.updateAITasks([next])

    expect(diff.updated[0]?.changes).toHaveProperty('managedSessionId', undefined)
    expect(diff.updated[0]?.changes).toHaveProperty('stableKey', undefined)
    expect(diff.updated[0]?.changes).toHaveProperty('codexSessionId', undefined)
  })
})

describe('ScannerCache port identity', () => {
  const port = (localAddress: string, foreignAddress: string): PortInfo => ({
    port: 5173,
    pid: 4242,
    processName: 'node.exe',
    state: 'LISTENING',
    protocol: 'TCP',
    localAddress,
    foreignAddress
  })

  it('does not collapse same-number listeners or connections with different addresses', () => {
    const cache = new ScannerCache()
    const ipv4 = port('127.0.0.1:5173', '*:*')
    const ipv6 = port('[::1]:5173', '*:*')
    const peer = { ...ipv4, state: 'ESTABLISHED' as const, foreignAddress: '127.0.0.1:55000' }

    cache.updatePorts([ipv4, ipv6, peer])
    expect(cache.updatePorts([ipv4, ipv6, peer]).hasChanges).toBe(false)

    const removed = cache.updatePorts([ipv4, peer])
    expect(removed.removed).toEqual([ipv6])
    expect(removed.updated).toEqual([])
  })

  it('publishes availability recovery even when the recovered port rows are unchanged', () => {
    const cache = new ScannerCache()
    const updated = vi.fn()
    const listener = port('127.0.0.1:5173', '*:*')
    cache.updatePorts([listener])
    cache.setError('ports', 'transient failure')
    cache.on('ports:updated', updated)

    const diff = cache.updatePorts([listener])

    expect(diff.hasChanges).toBe(false)
    expect(updated).toHaveBeenCalledWith(diff)
    expect(cache.getScanStatus().ports.error).toBeNull()
  })
})

describe('ScannerCache window structural sharing', () => {
  it('does not publish a diff when a fresh scan is semantically identical', () => {
    const cache = new ScannerCache()
    const window: WindowInfo = {
      hwnd: 9001,
      title: 'DevHub',
      processName: 'devhub.exe',
      pid: 4242,
      className: 'Chrome_WidgetWin_1',
      rect: { x: 10, y: 20, width: 900, height: 700 },
      isVisible: true,
      isMinimized: false,
      isSystemWindow: false
    }
    const updated = vi.fn()
    cache.on('windows:updated', updated)
    cache.updateWindows([window])
    updated.mockClear()

    const diff = cache.updateWindows([{ ...window, rect: { ...window.rect } }])

    expect(diff.hasChanges).toBe(false)
    expect(diff.updated).toEqual([])
    expect(updated).not.toHaveBeenCalled()
  })

  it('publishes availability recovery when the recovered window rows are unchanged', () => {
    const cache = new ScannerCache()
    const updated = vi.fn()
    const window = {
      hwnd: 9001,
      title: 'DevHub',
      processName: 'devhub.exe',
      pid: 4242,
      className: 'Chrome_WidgetWin_1',
      rect: { x: 10, y: 20, width: 900, height: 700 },
      isVisible: true,
      isMinimized: false,
      isSystemWindow: false
    } as WindowInfo
    cache.updateWindows([window])
    cache.setError('windows', 'transient failure')
    cache.on('windows:updated', updated)

    const diff = cache.updateWindows([{ ...window, rect: { ...window.rect } }])

    expect(diff.hasChanges).toBe(false)
    expect(updated).toHaveBeenCalledWith(diff)
    expect(cache.getScanStatus().windows.error).toBeNull()
  })
})

describe('ScannerCache process scan state', () => {
  const row = { pid: 42, name: 'node.exe', command: 'node', cpu: 1, memory: 10 } as ProcessInfo

  it('publishes availability recovery when process rows and mode state are unchanged', () => {
    const cache = new ScannerCache()
    const updated = vi.fn()
    cache.updateProcesses([row])
    cache.setError('processes', 'transient failure')
    cache.on('processes:updated', updated)

    const diff = cache.updateProcesses([row])

    expect(diff.hasChanges).toBe(false)
    expect(updated).toHaveBeenCalledWith(diff)
    expect(cache.getScanStatus().processes.error).toBeNull()
  })

  it('publishes validated mode-only state even when process rows are byte-identical', () => {
    const cache = new ScannerCache()
    const updated = vi.fn()
    const modeUpdated = vi.fn()
    cache.on('processes:updated', updated)
    cache.on('processScanState:updated', modeUpdated)
    cache.updateProcesses([row], { inventoryMode: 'dev', scanRevision: 1 })
    updated.mockClear()
    modeUpdated.mockClear()

    cache.updateProcessScanState({
      requestedMode: 'all',
      effectiveMode: 'all',
      inventoryMode: 'dev',
      revision: 2,
      scanRevision: 1,
      pending: true,
      pendingMode: 'all',
      stale: true,
      retryable: false
    })

    expect(cache.getProcesses()).toEqual([row])
    expect(cache.getProcessScanState()).toMatchObject({
      requestedMode: 'all',
      effectiveMode: 'all',
      inventoryMode: 'dev',
      revision: 2,
      scanRevision: 1,
      pending: true
    })
    expect(updated).toHaveBeenCalledWith(expect.objectContaining({
      hasChanges: false,
      processScanState: expect.objectContaining({ revision: 2, inventoryMode: 'dev' })
    }))
    expect(modeUpdated).toHaveBeenCalledWith(expect.objectContaining({ revision: 2, inventoryMode: 'dev' }))
    expect(cache.getSnapshot().processes.processScanState).toMatchObject({ revision: 2 })
  })

  it('rejects unvalidated scan metadata instead of publishing an impossible revision', () => {
    const cache = new ScannerCache()
    expect(() => cache.updateProcessScanState({
      requestedMode: 'all',
      effectiveMode: 'all',
      inventoryMode: 'dev',
      revision: -1,
      scanRevision: 2,
      pending: false,
      stale: true,
      retryable: true
    })).toThrow()
  })

  it('does not make a feature-disabled intent retryable after a successful effective-mode refresh', () => {
    const cache = new ScannerCache()
    cache.updateProcessScanState({
      requestedMode: 'all',
      effectiveMode: 'dev',
      inventoryMode: 'dev',
      revision: 1,
      scanRevision: 0,
      pending: false,
      stale: true,
      retryable: false,
      code: 'E_FEATURE_DISABLED',
      reason: 'All-process mode is disabled'
    })

    cache.updateProcesses([row], { inventoryMode: 'dev', scanRevision: 1 })

    expect(cache.getProcessScanState()).toMatchObject({
      requestedMode: 'all',
      effectiveMode: 'dev',
      inventoryMode: 'dev',
      stale: true,
      retryable: false,
      code: 'E_FEATURE_DISABLED'
    })
  })

  it('rejects a lower inventory scan revision even when the mode revision is current', () => {
    const cache = new ScannerCache()
    cache.updateProcesses([row], { inventoryMode: 'dev', scanRevision: 4 })
    cache.updateProcessScanState({
      requestedMode: 'dev',
      effectiveMode: 'dev',
      inventoryMode: 'dev',
      revision: 4,
      scanRevision: 4,
      pending: false,
      stale: false,
      retryable: false
    })

    const modeBefore = cache.getProcessScanState()
    const stateAfter = cache.updateProcessScanState({
      ...modeBefore,
      scanRevision: 3
    })

    expect(stateAfter).toEqual(modeBefore)
    expect(cache.updateProcesses([], { inventoryMode: 'dev', scanRevision: 3 })).toMatchObject({
      hasChanges: false,
      processScanState: modeBefore
    })
    expect(cache.getProcesses()).toEqual([row])
  })
})

describe('ScannerCache complete process identities', () => {
  const hidden = { pid: 42, name: 'DevHub.exe', startTime: 500, startTimeReal: 1000 } as ProcessInfo

  it('publishes hidden exact identities without adding them to the display rows', () => {
    const cache = new ScannerCache()
    cache.updateProcesses([], undefined, [hidden, { ...hidden, pid: 43, startTimeReal: undefined }])

    expect(cache.getProcesses()).toEqual([])
    expect(cache.getSnapshot().processes.processGenerations).toEqual([{ pid: 42, processStartedAt: 1000 }])
  })

  it('publishes identity-only PID reuse and exit while displayed rows remain unchanged', () => {
    const cache = new ScannerCache()
    const updated = vi.fn()
    cache.updateProcesses([], undefined, [hidden])
    cache.on('processes:updated', updated)

    const reused = cache.updateProcesses([], undefined, [{ ...hidden, startTimeReal: 2000 }])
    expect(reused).toMatchObject({ hasChanges: false, processGenerations: [{ pid: 42, processStartedAt: 2000 }] })
    expect(updated).toHaveBeenCalledWith(reused)
    updated.mockClear()
    const exited = cache.updateProcesses([], undefined, [])
    expect(exited).toMatchObject({ hasChanges: false, processGenerations: [] })
    expect(updated).toHaveBeenCalledWith(exited)
    updated.mockClear()
    cache.updateProcesses([], undefined, [])
    expect(updated).not.toHaveBeenCalled()
  })

  it('keeps legacy caller identities and refuses stale inventory commits atomically', () => {
    const cache = new ScannerCache()
    cache.updateProcesses([hidden], { inventoryMode: 'dev', scanRevision: 2 })
    const current = cache.getSnapshot().processes
    expect(current.processGenerations).toEqual([{ pid: 42, processStartedAt: 1000 }])

    cache.updateProcesses([], { inventoryMode: 'dev', scanRevision: 1 }, [])
    expect(cache.getSnapshot().processes).toEqual(current)
    expect(() => cache.updateProcesses([], undefined, [hidden, { ...hidden, startTimeReal: 2000 }])).toThrow()
    expect(cache.getSnapshot().processes).toEqual(current)
  })
})
