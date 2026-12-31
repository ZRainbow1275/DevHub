import type { CSSProperties } from 'react'

import type { ProcessColumn, ProcessDensity, ProcessGroupBy, ProcessSettings } from '@shared/types'
import { isProtectedProcess, type ProcessGroup, type ProcessInfo, type SortColumn } from '@shared/types-extended'

const COLUMN_WIDTH: Record<ProcessColumn, number> = {
  tag: 104,
  pid: 62,
  parent: 104,
  port: 62,
  cpu: 82,
  memory: 82,
  startTime: 46,
  threads: 62,
  handles: 72,
  priority: 62,
  user: 104,
  startTimeReal: 72,
  disk: 82,
  network: 82,
  gpu: 62,
  history: 112,
}

export type ProcessListColumnKey = 'icon' | 'name' | ProcessColumn | 'actions'

export interface ProcessListColumnDef {
  key: ProcessListColumnKey
  track: string
  minWidth: number
  sortKey?: SortColumn
  userVisible: boolean
}

export const PROCESS_LIST_COLUMN_DEFS: readonly ProcessListColumnDef[] = [
  { key: 'icon', track: '24px', minWidth: 24, userVisible: false },
  { key: 'name', track: 'minmax(160px, 1fr)', minWidth: 160, sortKey: 'name', userVisible: false },
  { key: 'tag', track: '104px', minWidth: COLUMN_WIDTH.tag, userVisible: true },
  { key: 'pid', track: '62px', minWidth: COLUMN_WIDTH.pid, sortKey: 'pid', userVisible: true },
  { key: 'parent', track: '104px', minWidth: COLUMN_WIDTH.parent, userVisible: true },
  { key: 'port', track: '62px', minWidth: COLUMN_WIDTH.port, sortKey: 'port', userVisible: true },
  { key: 'cpu', track: '82px', minWidth: COLUMN_WIDTH.cpu, sortKey: 'cpu', userVisible: true },
  { key: 'memory', track: '82px', minWidth: COLUMN_WIDTH.memory, sortKey: 'memory', userVisible: true },
  { key: 'startTime', track: '46px', minWidth: COLUMN_WIDTH.startTime, sortKey: 'startTime', userVisible: true },
  { key: 'threads', track: '62px', minWidth: COLUMN_WIDTH.threads, sortKey: 'threads', userVisible: true },
  { key: 'handles', track: '72px', minWidth: COLUMN_WIDTH.handles, sortKey: 'handles', userVisible: true },
  { key: 'priority', track: '62px', minWidth: COLUMN_WIDTH.priority, sortKey: 'priority', userVisible: true },
  { key: 'user', track: '104px', minWidth: COLUMN_WIDTH.user, sortKey: 'user', userVisible: true },
  { key: 'startTimeReal', track: '72px', minWidth: COLUMN_WIDTH.startTimeReal, sortKey: 'startTimeReal', userVisible: true },
  { key: 'disk', track: '82px', minWidth: COLUMN_WIDTH.disk, sortKey: 'disk', userVisible: true },
  { key: 'network', track: '82px', minWidth: COLUMN_WIDTH.network, sortKey: 'network', userVisible: true },
  { key: 'gpu', track: '62px', minWidth: COLUMN_WIDTH.gpu, sortKey: 'gpu', userVisible: true },
  { key: 'history', track: '112px', minWidth: COLUMN_WIDTH.history, userVisible: true },
  { key: 'actions', track: '60px', minWidth: 60, userVisible: false },
]

function visibleProcessListColumnDefs(columns: readonly ProcessColumn[]): ProcessListColumnDef[] {
  const visible = new Set(columns)
  return PROCESS_LIST_COLUMN_DEFS.filter(column => !column.userVisible || visible.has(column.key as ProcessColumn))
}

export function processListColumnKeys(columns: readonly ProcessColumn[]): ProcessListColumnKey[] {
  return visibleProcessListColumnDefs(columns).map(column => column.key)
}

export function processListGridTemplate(columns: readonly ProcessColumn[]): string {
  return visibleProcessListColumnDefs(columns).map(column => column.track).join(' ')
}

export function applyProcessVisibility(processes: readonly ProcessInfo[], settings: ProcessSettings): ProcessInfo[] {
  const blacklist = new Set(settings.blacklist.map(name => name.trim().toLowerCase()).filter(Boolean))
  return processes
    .filter(process => settings.showProtectedProcesses || !isProtectedProcess(process.name))
    .map((process, index) => ({ process, index, blacklisted: blacklist.has(process.name.trim().toLowerCase()) }))
    .sort((left, right) => Number(right.blacklisted) - Number(left.blacklisted) || left.index - right.index)
    .map(entry => entry.process)
}

export function buildConfiguredProcessGroups(
  processes: readonly ProcessInfo[],
  knownProjectGroups: readonly ProcessGroup[],
  groupBy: ProcessGroupBy,
  labelFor: (groupBy: ProcessGroupBy, key: string) => string,
): ProcessGroup[] {
  const projectNameByPid = new Map<number, string>()
  for (const group of knownProjectGroups) {
    for (const process of group.processes) projectNameByPid.set(process.pid, group.projectName)
  }

  const groups = new Map<string, ProcessGroup>()
  for (const process of processes) {
    const key = groupBy === 'project'
      ? process.projectId ?? process.workingDir ?? '__unassigned__'
      : groupBy === 'type'
        ? process.type
        : groupBy === 'status'
          ? process.status
          : groupBy === 'user'
            ? process.userName ?? '__unknown__'
            : '__all__'
    const label = groupBy === 'project'
      ? projectNameByPid.get(process.pid) ?? labelFor(groupBy, key)
      : labelFor(groupBy, key)
    const group = groups.get(key) ?? {
      projectId: key,
      projectName: label,
      processes: [],
      totalCpu: 0,
      totalMemory: 0,
    }
    group.processes.push(process)
    group.totalCpu += process.cpu
    group.totalMemory += process.memory
    groups.set(key, group)
  }

  return [...groups.values()].sort((left, right) => right.totalMemory - left.totalMemory || left.projectName.localeCompare(right.projectName))
}

export function processListMinWidth(columns: readonly ProcessColumn[]): number {
  const definitions = visibleProcessListColumnDefs(columns)
  const gridGaps = Math.max(0, definitions.length - 1) * 12
  const horizontalPadding = 32
  return Math.max(560, definitions.reduce((sum, column) => sum + column.minWidth, 0) + gridGaps + horizontalPadding)
}

export function processDensityStyle(density: ProcessDensity): CSSProperties {
  const values = density === 'compact'
    ? ['32px', '4px', '8px']
    : density === 'comfortable'
      ? ['52px', '12px', '20px']
      : ['40px', '8px', '12px']
  return {
    '--process-row-height': values[0],
    '--process-row-padding': values[1],
    '--process-grid-gap': values[2],
  } as CSSProperties
}
