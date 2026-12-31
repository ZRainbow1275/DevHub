import { beforeEach, describe, expect, it } from 'vitest'
import type { ProcessInfo } from '@shared/types-extended'
import { useProcessStore, type ProcessDeepFields } from './processStore'

// source: 02-spec §3.4/§5.4 — mergeDeepFields is the additive visible-row deep-load merge. It must
// patch matching PIDs WITHOUT replacing the base scan path: base identity/metric fields stay, only
// defined deep/rate fields are merged, and an undefined field never clobbers an existing value. Rows
// are realistic ProcessInfo shapes (R7-NO-MOCK style: plain data, not fabricated through a parser).

function row(overrides: Partial<ProcessInfo>): ProcessInfo {
  return {
    pid: overrides.pid ?? 1,
    name: overrides.name ?? `p-${overrides.pid ?? 1}.exe`,
    command: '',
    cpu: 0,
    memory: 0,
    status: 'running',
    startTime: 1,
    startTimeReal: 100,
    type: 'other',
    ...overrides
  }
}

describe('processStore mergeDeepFields (visible-row deep-load merge)', () => {
  beforeEach(() => {
    useProcessStore.setState({
      processes: [],
      processByPid: new Map(),
      childPidsByParentPid: new Map(),
      zombies: [],
      selectedPid: null,
      sortConfigs: [],
      searchQuery: '',
      statusFilters: new Set(),
      typeFilters: new Set()
    })
  })

  it('merges deep fields/rates into the matching row by PID while preserving base scan fields', () => {
    useProcessStore.getState().setProcesses([
      row({ pid: 10, name: 'vite.exe', cpu: 12.5, memory: 256 }),
      row({ pid: 20, name: 'node.exe', cpu: 3, memory: 64 })
    ])

    const byPid = new Map<number, ProcessDeepFields>([
      [10, { startTimeReal: 100, threadCount: 24, handleCount: 512, priority: 8, userName: 'alice', diskReadRate: 100, diskWriteRate: 50, gpuPercent: 0 }]
    ])
    useProcessStore.getState().mergeDeepFields(byPid)

    const merged = useProcessStore.getState().getProcessByPid(10)!
    // deep/rate fields populated
    expect(merged.threadCount).toBe(24)
    expect(merged.handleCount).toBe(512)
    expect(merged.priority).toBe(8)
    expect(merged.userName).toBe('alice')
    expect(merged.diskReadRate).toBe(100)
    expect(merged.diskWriteRate).toBe(50)
    // a genuine 0 (gpu present, value 0) is merged, not treated as absent
    expect(merged.gpuPercent).toBe(0)
    // base scan fields preserved
    expect(merged.name).toBe('vite.exe')
    expect(merged.cpu).toBe(12.5)
    expect(merged.memory).toBe(256)

    // untouched row keeps its base fields and gains nothing
    const other = useProcessStore.getState().getProcessByPid(20)!
    expect(other.threadCount).toBeUndefined()
    expect(other.name).toBe('node.exe')
  })

  it('does not clobber an existing deep value with an undefined one (keeps last-known)', () => {
    useProcessStore.getState().setProcesses([row({ pid: 10, threadCount: 24, gpuPercent: 40 })])

    useProcessStore.getState().mergeDeepFields(new Map([[10, { startTimeReal: 100, threadCount: undefined, gpuPercent: undefined, handleCount: 999 }]]))

    const merged = useProcessStore.getState().getProcessByPid(10)!
    expect(merged.threadCount).toBe(24)   // undefined did not overwrite
    expect(merged.gpuPercent).toBe(40)    // undefined did not overwrite
    expect(merged.handleCount).toBe(999)  // defined value merged
  })

  it('ignores PIDs not present in the store (only enriches existing visible rows)', () => {
    useProcessStore.getState().setProcesses([row({ pid: 10 })])
    useProcessStore.getState().mergeDeepFields(new Map([[999, { startTimeReal: 100, threadCount: 5 }]]))
    expect(useProcessStore.getState().processes).toHaveLength(1)
    expect(useProcessStore.getState().getProcessByPid(999)).toBeUndefined()
  })

  it('keeps the processes reference stable when nothing actually changes (no needless re-render)', () => {
    useProcessStore.getState().setProcesses([row({ pid: 10, threadCount: 24 })])
    const before = useProcessStore.getState().processes
    // empty merge -> no-op
    useProcessStore.getState().mergeDeepFields(new Map())
    expect(useProcessStore.getState().processes).toBe(before)
    // merge with the same value -> no-op
    useProcessStore.getState().mergeDeepFields(new Map([[10, { startTimeReal: 100, threadCount: 24 }]]))
    expect(useProcessStore.getState().processes).toBe(before)
  })

  it('rejects a delayed deep payload after the PID is reused by a new process generation', () => {
    useProcessStore.getState().setProcesses([
      row({ pid: 10, startTimeReal: 200, threadCount: 3, userName: 'new-owner' })
    ])
    const before = useProcessStore.getState().processes

    useProcessStore.getState().mergeDeepFields(new Map([[
      10,
      { startTimeReal: 100, threadCount: 99, userName: 'old-owner' }
    ]]))

    expect(useProcessStore.getState().processes).toBe(before)
    expect(useProcessStore.getState().getProcessByPid(10)).toMatchObject({
      startTimeReal: 200,
      threadCount: 3,
      userName: 'new-owner'
    })
  })
})
