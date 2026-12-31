import { describe, expect, it } from 'vitest'

import { DEFAULT_SETTINGS } from '@shared/types'
import type { ProcessGroup, ProcessInfo } from '@shared/types-extended'
import {
  applyProcessVisibility,
  buildConfiguredProcessGroups,
  PROCESS_LIST_COLUMN_DEFS,
  processDensityStyle,
  processListColumnKeys,
  processListGridTemplate,
  processListMinWidth,
} from './processViewPreferences'

const process = (pid: number, name: string, overrides: Partial<ProcessInfo> = {}): ProcessInfo => ({
  pid,
  name,
  command: name,
  cpu: pid,
  memory: pid * 10,
  status: 'running',
  startTime: 1,
  type: 'other',
  ...overrides,
})

describe('process view preferences', () => {
  it('hides protected rows on request and keeps blacklist rows first without destroying source order', () => {
    const settings = {
      ...DEFAULT_SETTINGS.process,
      showProtectedProcesses: false,
      blacklist: ['python.exe'],
    }
    const result = applyProcessVisibility([
      process(1, 'node.exe'),
      process(2, 'explorer.exe'),
      process(3, 'python.exe'),
      process(4, 'deno.exe'),
    ], settings)
    expect(result.map(row => row.pid)).toEqual([3, 1, 4])
  })

  it('groups the currently filtered snapshot by the selected strategy', () => {
    const rows = [
      process(1, 'node.exe', { type: 'dev-server' }),
      process(2, 'codex.exe', { type: 'ai-tool' }),
      process(3, 'python.exe', { type: 'dev-server' }),
    ]
    const known: ProcessGroup[] = []
    const groups = buildConfiguredProcessGroups(rows, known, 'type', (_groupBy, key) => key)
    expect(groups.map(group => [group.projectName, group.processes.map(row => row.pid)])).toEqual([
      ['dev-server', [1, 3]],
      ['ai-tool', [2]],
    ])
  })

  it('preserves the caller sort order inside groups and ranks group summaries by total RSS', () => {
    const groups = buildConfiguredProcessGroups([
      process(9, 'largest.exe', { memory: 900, type: 'dev-server' }),
      process(7, 'second.exe', { memory: 700, type: 'ai-tool' }),
      process(3, 'third.exe', { memory: 300, type: 'dev-server' })
    ], [], 'type', (_groupBy, key) => key)

    expect(groups.map(group => [group.projectName, group.totalMemory, group.processes.map(row => row.pid)])).toEqual([
      ['dev-server', 1200, [9, 3]],
      ['ai-tool', 700, [7]]
    ])
  })

  it('makes density and column width settings change real layout values', () => {
    expect(processListMinWidth(['pid', 'cpu'])).toBe(560)
    expect(processListMinWidth(DEFAULT_SETTINGS.process.visibleColumns)).toBeGreaterThan(1_300)
    expect(processDensityStyle('compact')).toMatchObject({ '--process-row-height': '32px' })
    expect(processDensityStyle('comfortable')).toMatchObject({ '--process-row-padding': '12px' })
  })

  it('uses one ordered contract for structural and user-visible list columns', () => {
    expect(PROCESS_LIST_COLUMN_DEFS.map(column => column.key)).toEqual([
      'icon', 'name', 'tag', 'pid', 'parent', 'port', 'cpu', 'memory', 'startTime',
      'threads', 'handles', 'priority', 'user', 'startTimeReal', 'disk', 'network',
      'gpu', 'history', 'actions'
    ])
    expect(processListColumnKeys(['pid', 'history'])).toEqual(['icon', 'name', 'pid', 'history', 'actions'])
    expect(processListGridTemplate(['pid', 'history'])).toBe('24px minmax(160px, 1fr) 62px 112px 60px')
  })
})
