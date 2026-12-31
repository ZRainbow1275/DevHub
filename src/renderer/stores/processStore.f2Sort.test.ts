import { beforeEach, describe, expect, it } from 'vitest'
import type { ProcessInfo, SortColumn } from '@shared/types-extended'
import { useProcessStore } from './processStore'

// source: 02-spec §3.4/§9 — new deep-field / metric sort columns. Missing values sink to the bottom
// (UI shows "unavailable", not 0) regardless of sort direction. Rows are realistic ProcessInfo shapes
// (R7-NO-MOCK style: plain data, not fabricated through a parser).

function row(overrides: Partial<ProcessInfo>): ProcessInfo {
  return {
    pid: overrides.pid ?? 1,
    name: overrides.name ?? `p-${overrides.pid ?? 1}.exe`,
    command: '',
    cpu: 0,
    memory: 0,
    status: 'running',
    startTime: 1,
    type: 'other',
    ...overrides
  }
}

function setRows(rows: ProcessInfo[], column: SortColumn, direction: 'asc' | 'desc') {
  useProcessStore.setState({
    processes: rows,
    sortConfigs: [{ column, direction }],
    searchQuery: '',
    statusFilters: new Set(),
    typeFilters: new Set()
  })
}

describe('processStore F2 sort columns', () => {
  beforeEach(() => {
    useProcessStore.setState({ processes: [], sortConfigs: [], searchQuery: '', statusFilters: new Set(), typeFilters: new Set() })
  })

  it('sorts by threads desc with missing values sinking to the bottom', () => {
    setRows([
      row({ pid: 1, threadCount: 10 }),
      row({ pid: 2, threadCount: undefined }),
      row({ pid: 3, threadCount: 40 })
    ], 'threads', 'desc')
    const sorted = useProcessStore.getState().getFilteredAndSortedProcesses()
    expect(sorted.map(p => p.pid)).toEqual([3, 1, 2])
  })

  it('sorts by handles asc with missing values still last', () => {
    setRows([
      row({ pid: 1, handleCount: undefined }),
      row({ pid: 2, handleCount: 100 }),
      row({ pid: 3, handleCount: 50 })
    ], 'handles', 'asc')
    const sorted = useProcessStore.getState().getFilteredAndSortedProcesses()
    expect(sorted.map(p => p.pid)).toEqual([3, 2, 1])
  })

  it('sorts by user (string) with missing/empty last', () => {
    setRows([
      row({ pid: 1, userName: 'bob' }),
      row({ pid: 2, userName: undefined }),
      row({ pid: 3, userName: 'alice' })
    ], 'user', 'asc')
    const sorted = useProcessStore.getState().getFilteredAndSortedProcesses()
    expect(sorted.map(p => p.pid)).toEqual([3, 1, 2])
  })

  it('sorts by disk using combined read+write rate, undefined sinks', () => {
    setRows([
      row({ pid: 1, diskReadRate: 100, diskWriteRate: 100 }),
      row({ pid: 2 }), // no rates -> unavailable -> bottom
      row({ pid: 3, diskReadRate: 500 })
    ], 'disk', 'desc')
    const sorted = useProcessStore.getState().getFilteredAndSortedProcesses()
    expect(sorted.map(p => p.pid)).toEqual([3, 1, 2])
  })

  it('sorts by gpu and network with missing sinking regardless of direction', () => {
    setRows([
      row({ pid: 1, gpuPercent: 5 }),
      row({ pid: 2, gpuPercent: undefined }),
      row({ pid: 3, gpuPercent: 80 })
    ], 'gpu', 'asc')
    const ascSorted = useProcessStore.getState().getFilteredAndSortedProcesses()
    expect(ascSorted.map(p => p.pid)).toEqual([1, 3, 2])

    setRows([
      row({ pid: 1, netRate: 2048 }),
      row({ pid: 2, netRate: undefined }),
      row({ pid: 3, netRate: 1024 })
    ], 'network', 'desc')
    const descSorted = useProcessStore.getState().getFilteredAndSortedProcesses()
    expect(descSorted.map(p => p.pid)).toEqual([1, 3, 2])
  })

  it('sorts by startTimeReal with missing last', () => {
    setRows([
      row({ pid: 1, startTimeReal: 2000 }),
      row({ pid: 2 }),
      row({ pid: 3, startTimeReal: 1000 })
    ], 'startTimeReal', 'asc')
    const sorted = useProcessStore.getState().getFilteredAndSortedProcesses()
    expect(sorted.map(p => p.pid)).toEqual([3, 1, 2])
  })
})
