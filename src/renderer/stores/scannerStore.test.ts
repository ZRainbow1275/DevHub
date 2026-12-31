import { afterEach, describe, expect, it } from 'vitest'
import {
  createPortInfoIdentity,
  type AITask,
  type PortInfo,
  type ProcessInfo,
  type ScannerCacheSnapshot,
  type ScannerDiff,
  type WindowInfo
} from '@shared/types-extended'
import { useScanModeStore } from './scanModeStore'
import { useScannerStore } from './scannerStore'

function task(): AITask {
  return {
    id: 'codex-session',
    toolType: 'codex',
    pid: 100,
    startTime: 1,
    managedSessionId: '11111111-1111-4111-8111-111111111111',
    stableKey: 'codex:old-generation',
    codexSessionId: '019fa56b-4a24-7932-a83b-111111111111',
    status: { state: 'idle', lastActivity: 1 },
    monitorState: 'idle',
    metrics: {
      cpuHistory: [0],
      outputLineCount: 0,
      lastOutputTime: 1,
      idleDuration: 0
    }
  }
}

afterEach(() => {
  useScannerStore.setState({ aiTasks: [], ports: [], processes: [], processGenerations: null, windows: [] })
  useScanModeStore.getState().resetForTests()
})

function processRow(name: string): ProcessInfo {
  return {
    pid: 42,
    name,
    command: name,
    cpu: 1,
    memory: 10,
    startTime: 1_700_000_000_000,
    startTimeReal: 1_700_000_000_000,
    status: 'running',
    type: 'dev-server'
  }
}

function processScanState(scanRevision: number) {
  return {
    requestedMode: 'all' as const,
    effectiveMode: 'all' as const,
    inventoryMode: 'all' as const,
    revision: 4,
    scanRevision,
    pending: false,
    stale: false,
    retryable: false
  }
}

function snapshotWithProcess(row: ProcessInfo, scanRevision: number): ScannerCacheSnapshot {
  const entry = <T,>(data: T[]) => ({ data, lastUpdated: 1, isScanning: false, error: null })
  return {
    processes: { ...entry([row]), processScanState: processScanState(scanRevision) },
    ports: entry([]),
    windows: entry([]),
    aiTasks: entry([]),
    systemSummary: {
      processCount: 1,
      activePortCount: 0,
      windowCount: 0,
      aiToolCount: 0,
      cpuTotal: 1,
      memoryUsedPercent: 1
    }
  }
}

describe('scannerStore process mode hydration', () => {
  it('hydrates mode-only process diffs without replacing the current rows', () => {
    const row = { pid: 42, name: 'node.exe', command: 'node', cpu: 1, memory: 10 } as ProcessInfo
    useScannerStore.setState({ processes: [row] })

    useScannerStore.getState().applyProcessesDiff({
      hasChanges: false,
      added: [],
      removed: [],
      updated: [],
      processScanState: {
        requestedMode: 'all',
        effectiveMode: 'all',
        inventoryMode: 'dev',
        revision: 4,
        scanRevision: 3,
        pending: false,
        stale: true,
        retryable: true,
        code: 'E_SCAN_FAILED'
      }
    })

    expect(useScannerStore.getState().processes).toEqual([row])
    expect(useScanModeStore.getState()).toMatchObject({
      requestedMode: 'all',
      effectiveMode: 'all',
      inventoryMode: 'dev',
      revision: 4,
      failureCode: 'E_SCAN_FAILED',
      stale: true
    })
  })

  it('does not roll rows back when an older initial snapshot resolves after a newer diff', () => {
    const current = processRow('current.exe')
    useScannerStore.setState({ processes: [current] })
    useScanModeStore.getState().hydrate(processScanState(10))

    useScannerStore.getState().applySnapshot(snapshotWithProcess(processRow('stale.exe'), 9))

    expect(useScannerStore.getState().processes).toEqual([current])
    expect(useScanModeStore.getState().scanRevision).toBe(10)
  })

  it('does not apply an older process diff after a newer scan revision', () => {
    const current = processRow('current.exe')
    useScannerStore.setState({ processes: [current] })
    useScanModeStore.getState().hydrate(processScanState(10))

    useScannerStore.getState().applyProcessesDiff({
      hasChanges: true,
      added: [processRow('stale.exe')],
      removed: [current],
      updated: [],
      processScanState: processScanState(9)
    })

    expect(useScannerStore.getState().processes).toEqual([current])
    expect(useScanModeStore.getState().scanRevision).toBe(10)
  })
})

describe('scannerStore complete process identities', () => {
  it('hydrates full identities without changing the filtered display rows', () => {
    const visible = processRow('node.exe')
    const snapshot = snapshotWithProcess(visible, 10)
    snapshot.processes.processGenerations = [
      { pid: visible.pid, processStartedAt: visible.startTimeReal! },
      { pid: 99, processStartedAt: 2000 }
    ]
    useScannerStore.getState().applySnapshot(snapshot)

    expect(useScannerStore.getState().processes).toEqual([visible])
    expect(useScannerStore.getState().processGenerations).toEqual(snapshot.processes.processGenerations)
  })

  it('commits identity-only diffs and preserves the existing display array', () => {
    const visible = processRow('node.exe')
    useScannerStore.getState().applySnapshot(snapshotWithProcess(visible, 10))
    const before = useScannerStore.getState().processes
    useScannerStore.getState().applyProcessesDiff({
      hasChanges: false, added: [], removed: [], updated: [],
      processScanState: processScanState(10),
      processGenerations: [{ pid: 99, processStartedAt: 2000 }]
    })
    expect(useScannerStore.getState().processes).toBe(before)
    expect(useScannerStore.getState().processGenerations).toEqual([{ pid: 99, processStartedAt: 2000 }])

    useScannerStore.getState().applyProcessesDiff({
      hasChanges: false, added: [], removed: [], updated: [],
      processScanState: processScanState(10), processGenerations: []
    })
    expect(useScannerStore.getState().processGenerations).toEqual([])
  })

  it('does not roll identities back with a stale snapshot or diff', () => {
    const visible = processRow('node.exe')
    const current = snapshotWithProcess(visible, 10)
    current.processes.processGenerations = [{ pid: 99, processStartedAt: 2000 }]
    useScannerStore.getState().applySnapshot(current)
    const older = snapshotWithProcess(processRow('old.exe'), 9)
    older.processes.processGenerations = [{ pid: 99, processStartedAt: 1000 }]
    useScannerStore.getState().applySnapshot(older)
    useScannerStore.getState().applyProcessesDiff({
      hasChanges: false, added: [], removed: [], updated: [],
      processScanState: processScanState(9), processGenerations: []
    })
    expect(useScannerStore.getState().processes).toEqual([visible])
    expect(useScannerStore.getState().processGenerations).toEqual(current.processes.processGenerations)
  })

  it('rejects invalid identity input before changing rows or mode revision', () => {
    const visible = processRow('node.exe')
    const current = snapshotWithProcess(visible, 10)
    current.processes.processGenerations = [{ pid: 99, processStartedAt: 2000 }]
    useScannerStore.getState().applySnapshot(current)
    const invalid = snapshotWithProcess(processRow('invalid.exe'), 11)
    invalid.processes.processGenerations = [{ pid: 99, processStartedAt: 0 }]
    useScannerStore.getState().applySnapshot(invalid)
    useScannerStore.getState().applyProcessesDiff({
      hasChanges: true, added: [], removed: [visible], updated: [],
      processScanState: processScanState(11), processGenerations: [
        { pid: 99, processStartedAt: 1000 }, { pid: 99, processStartedAt: 2000 }
      ]
    })
    expect(useScannerStore.getState().processes).toEqual([visible])
    expect(useScannerStore.getState().processGenerations).toEqual(current.processes.processGenerations)
    expect(useScanModeStore.getState().scanRevision).toBe(10)
  })

  it('keeps legacy envelopes usable without retaining a newer full-inventory claim', () => {
    const visible = processRow('node.exe')
    useScannerStore.setState({ processGenerations: [{ pid: 99, processStartedAt: 2000 }] })
    useScannerStore.getState().applySnapshot(snapshotWithProcess(visible, 10))
    expect(useScannerStore.getState().processGenerations).toBeNull()
    useScannerStore.setState({ processGenerations: [{ pid: 99, processStartedAt: 2000 }] })
    useScannerStore.getState().applyProcessesDiff({
      hasChanges: true, added: [], removed: [], updated: [{ id: String(visible.pid), changes: { cpu: 2 } }],
      processScanState: processScanState(10)
    })
    expect(useScannerStore.getState().processGenerations).toBeNull()
    expect(useScannerStore.getState().processes[0]?.cpu).toBe(2)
  })
})

describe('scannerStore exact port diffs', () => {
  it('removes only the exact address tuple from same-number listeners', () => {
    const ipv4: PortInfo = {
      port: 5173,
      pid: 4242,
      processName: 'node.exe',
      state: 'LISTENING',
      protocol: 'TCP',
      localAddress: '127.0.0.1:5173',
      foreignAddress: '*:*'
    }
    const ipv6: PortInfo = { ...ipv4, localAddress: '[::1]:5173' }
    useScannerStore.setState({ ports: [ipv4, ipv6] })

    useScannerStore.getState().applyPortsDiff({
      hasChanges: true,
      added: [],
      removed: [ipv6],
      updated: []
    })

    expect(useScannerStore.getState().ports).toEqual([ipv4])
    expect(createPortInfoIdentity(ipv4)).not.toBe(createPortInfoIdentity(ipv6))
  })

  it('keeps stale rows but withdraws ready after an error, then recovers on an unchanged success', () => {
    const listener: PortInfo = {
      port: 5173,
      pid: 4242,
      processName: 'node.exe',
      state: 'LISTENING',
      protocol: 'TCP',
      localAddress: '127.0.0.1:5173',
      foreignAddress: '*:*'
    }
    const snapshot = snapshotWithProcess(processRow('node.exe'), 1)
    snapshot.ports = { data: [listener], lastUpdated: 1, isScanning: false, error: 'transient failure' }

    useScannerStore.getState().applySnapshot(snapshot)

    expect(useScannerStore.getState().ports).toEqual([listener])
    expect(useScannerStore.getState().scannerStatus.ports).toMatchObject({
      ready: false,
      error: 'transient failure'
    })

    useScannerStore.getState().applyPortsDiff({ hasChanges: false, added: [], removed: [], updated: [] })
    expect(useScannerStore.getState().scannerStatus.ports).toMatchObject({ ready: true, error: null })
  })
})

describe('scannerStore window availability', () => {
  it('keeps unchanged rows and restores ready on a successful recovery diff', () => {
    const window = {
      hwnd: 9001,
      pid: 4242,
      title: 'DevHub'
    } as WindowInfo
    useScannerStore.setState({
      windows: [window],
      scannerStatus: {
        ...useScannerStore.getState().scannerStatus,
        windows: { ready: false, count: 1, error: 'transient failure' }
      }
    })

    useScannerStore.getState().applyWindowsDiff({
      hasChanges: false,
      added: [],
      removed: [],
      updated: []
    })

    expect(useScannerStore.getState().windows).toEqual([window])
    expect(useScannerStore.getState().scannerStatus.windows).toMatchObject({ ready: true, error: null })
  })
})

describe('scannerStore process availability', () => {
  it('does not mistake a mode-only diff for recovery and restores from the atomic snapshot', () => {
    const process = processRow('node.exe')
    const snapshot = snapshotWithProcess(process, 1)
    snapshot.processes.error = 'transient failure'
    useScannerStore.getState().applySnapshot(snapshot)

    useScannerStore.getState().applyProcessesDiff({
      hasChanges: false,
      added: [],
      removed: [],
      updated: [],
      processScanState: snapshot.processes.processScanState
    })

    expect(useScannerStore.getState().processes).toEqual([process])
    expect(useScannerStore.getState().scannerStatus.processes).toMatchObject({
      ready: false,
      error: 'transient failure'
    })

    const recovered = snapshotWithProcess(process, 1)
    useScannerStore.getState().applySnapshot(recovered)
    expect(useScannerStore.getState().scannerStatus.processes).toMatchObject({ ready: true, error: null })
  })
})

describe('scannerStore AI task generation changes', () => {
  it('clears stale managed identity fields delivered by the scanner diff', () => {
    const previous = task()
    useScannerStore.setState({ aiTasks: [previous] })
    const diff: ScannerDiff<AITask> = {
      hasChanges: true,
      added: [],
      removed: [],
      updated: [{
        id: previous.id,
        changes: {
          startTime: 2,
          managedSessionId: undefined,
          stableKey: undefined,
          codexSessionId: undefined
        }
      }]
    }

    useScannerStore.getState().applyAiTasksDiff(diff)

    expect(useScannerStore.getState().aiTasks[0]).toMatchObject({ startTime: 2 })
    expect(useScannerStore.getState().aiTasks[0]?.managedSessionId).toBeUndefined()
    expect(useScannerStore.getState().aiTasks[0]?.stableKey).toBeUndefined()
    expect(useScannerStore.getState().aiTasks[0]?.codexSessionId).toBeUndefined()
  })
})
