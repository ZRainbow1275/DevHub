import { beforeEach, describe, expect, it } from 'vitest'
import type { ProcessInfo } from '@shared/types-extended'
import { buildProcessIndexes, useProcessStore } from './processStore'

function processRow(overrides: Partial<ProcessInfo> & { ppid?: number; parentPid?: number }): ProcessInfo & { ppid?: number; parentPid?: number } {
  return {
    pid: overrides.pid ?? 1,
    name: overrides.name ?? `process-${overrides.pid ?? 1}.exe`,
    command: overrides.command ?? '',
    cpu: overrides.cpu ?? 0,
    memory: overrides.memory ?? 0,
    status: overrides.status ?? 'running',
    startTime: overrides.startTime ?? 1,
    type: overrides.type ?? 'other',
    ...overrides
  }
}

describe('processStore R8.B tree indexes', () => {
  beforeEach(() => {
    useProcessStore.setState({
      processes: [],
      processByPid: new Map(),
      childPidsByParentPid: new Map(),
      zombies: [],
      selectedPid: null,
      selectedProcessTarget: null,
      selectedProcessSnapshot: null,
      selectionRevision: 0,
      detailNavigation: null
    })
  })

  it('builds deterministic parent and child indexes from real process rows', () => {
    const indexes = buildProcessIndexes([
      processRow({ pid: 12, ppid: 10, name: 'z-child.exe' }),
      processRow({ pid: 10, ppid: 0, name: 'root.exe' }),
      processRow({ pid: 11, ppid: 10, name: 'a-child.exe' })
    ])

    expect(indexes.processByPid.get(10)?.name).toBe('root.exe')
    expect(indexes.childPidsByParentPid.get(0)).toEqual([10])
    expect(indexes.childPidsByParentPid.get(10)).toEqual([11, 12])
  })

  it('keeps indexes current when processes are set and removed', () => {
    useProcessStore.getState().setProcesses([
      processRow({ pid: 20, ppid: 0, name: 'parent.exe' }),
      processRow({ pid: 21, parentPid: 20, name: 'child.exe' })
    ])

    expect(useProcessStore.getState().getProcessByPid(21)?.name).toBe('child.exe')
    expect(useProcessStore.getState().getChildPidsByParentPid(20)).toEqual([21])
    expect(useProcessStore.getState().getChildrenByParentPid(20).map(process => process.pid)).toEqual([21])

    useProcessStore.getState().removeProcess(21)

    expect(useProcessStore.getState().getProcessByPid(21)).toBeUndefined()
    expect(useProcessStore.getState().getChildPidsByParentPid(20)).toEqual([])
  })

  it('freezes the requested process generation until the operator explicitly reselects', () => {
    const generationA = processRow({ pid: 42, name: 'generation-a.exe', startTimeReal: 1_000 })
    const generationB = processRow({ pid: 42, name: 'generation-b.exe', startTimeReal: 2_000 })

    useProcessStore.getState().setProcesses([generationA])
    useProcessStore.getState().selectProcess(42)
    useProcessStore.getState().setProcesses([generationB])

    expect(useProcessStore.getState().selectedProcessTarget).toEqual({
      kind: 'process',
      pid: 42,
      processStartedAt: 1_000
    })
    expect(useProcessStore.getState().selectedProcessSnapshot?.name).toBe('generation-a.exe')

    useProcessStore.getState().selectProcess(42)
    expect(useProcessStore.getState().selectedProcessTarget?.processStartedAt).toBe(2_000)
    expect(useProcessStore.getState().selectedProcessSnapshot?.name).toBe('generation-b.exe')
  })

  it('applies only an exact generation and preserves newer A to B to A selection intent', () => {
    const target = { kind: 'process' as const, pid: 42, processStartedAt: 1_000 }
    useProcessStore.getState().setProcesses([processRow({ pid: 42, startTimeReal: 2_000 })])
    expect(useProcessStore.getState().applySelectionSnapshot(target, 10)).toBe(true)
    expect(useProcessStore.getState().selectedProcessSnapshot).toBeNull()
    expect(useProcessStore.getState().selectionRevision).toBe(10)
    useProcessStore.getState().setProcesses([processRow({ pid: 42, startTimeReal: 1_000 })])
    expect(useProcessStore.getState().selectedProcessSnapshot?.startTimeReal).toBe(1_000)
    expect(useProcessStore.getState().selectionRevision).toBe(10)
    useProcessStore.getState().selectProcess(null)
    useProcessStore.getState().selectProcess(42)
    expect(useProcessStore.getState().applySelectionSnapshot(target, 10)).toBe(false)
    expect(useProcessStore.getState().selectionRevision).toBe(12)
  })

  it('binds detail navigation to the new exact selection revision without persisting it', () => {
    const process = processRow({ pid: 42, startTimeReal: 1000 })
    useProcessStore.getState().setProcesses([process])
    expect(useProcessStore.getState().navigateToDetail(process, 'relation-view', 0)).toBe(true)
    const state = useProcessStore.getState()
    expect(state.detailNavigation).toEqual({ target: { kind: 'process', pid: 42, processStartedAt: 1000 }, tab: 'relation-view', selectionRevision: 1 })
    expect(state.selectedProcessSnapshot).toBe(process)
    if (!state.selectedProcessTarget) throw new Error('exact selection missing')
    expect(state.applySelectionSnapshot(state.selectedProcessTarget, 1)).toBe(true)
    expect(useProcessStore.getState().detailNavigation).toBe(state.detailNavigation)
  })

  it('cancels late navigation after A to B to A selection and refuses a reused generation', () => {
    const first = processRow({ pid: 42, startTimeReal: 1000 })
    const second = processRow({ pid: 88, startTimeReal: 2000 })
    const store = useProcessStore.getState()
    store.setProcesses([first, second])
    store.selectProcess(42)
    const revision = useProcessStore.getState().selectionRevision
    store.selectProcess(88)
    store.selectProcess(42)
    expect(store.navigateToDetail(first, 'relations', revision)).toBe(false)
    store.setProcesses([{ ...first, startTimeReal: 3000 }])
    expect(store.navigateToDetail(first, 'relations', useProcessStore.getState().selectionRevision)).toBe(false)
    expect(store.navigateToDetail({ ...first, startTimeReal: undefined }, 'overview', useProcessStore.getState().selectionRevision)).toBe(false)
  })

  it('closes only its own detail intent and invalidates late requests while keeping the selected snapshot', () => {
    const process = processRow({ pid: 42, startTimeReal: 1000 })
    const store = useProcessStore.getState()
    store.setProcesses([process])
    store.navigateToDetail(process, 'relations', 0)
    const old = useProcessStore.getState().detailNavigation
    if (!old) throw new Error('initial detail intent missing')
    store.navigateToDetail(process, 'relation-view', 1)
    const latest = useProcessStore.getState().detailNavigation
    if (!latest) throw new Error('latest detail intent missing')
    store.clearDetailNavigation(old)
    expect(useProcessStore.getState().detailNavigation).toBe(latest)
    store.clearDetailNavigation(latest)
    expect(useProcessStore.getState().detailNavigation).toBeNull()
    expect(useProcessStore.getState().selectedProcessSnapshot).toBe(process)
    expect(store.navigateToDetail(process, 'relations', latest.selectionRevision)).toBe(false)
  })

  it('clears navigation on new selection or generation invalidation and retains the stale snapshot read-only', () => {
    const process = processRow({ pid: 42, startTimeReal: 1000 })
    const store = useProcessStore.getState()
    store.setProcesses([process])
    store.navigateToDetail(process, 'relation-view', 0)
    store.selectProcess(42)
    expect(useProcessStore.getState().detailNavigation).toBeNull()
    store.navigateToDetail(process, 'relations', useProcessStore.getState().selectionRevision)
    store.setProcesses([{ ...process, startTimeReal: 2000 }])
    expect(useProcessStore.getState().detailNavigation).toBeNull()
    expect(useProcessStore.getState().selectedProcessSnapshot).toBe(process)
    expect(useProcessStore.getState().selectedProcessTarget?.processStartedAt).toBe(1000)
  })
})
