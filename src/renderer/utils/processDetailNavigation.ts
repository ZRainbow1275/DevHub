import type { PopoutTarget } from '@shared/schemas/r8-runtime'
import type { ProcessInfo } from '@shared/types-extended'

export function processTargetFor(process: ProcessInfo | null | undefined): Extract<PopoutTarget, { kind: 'process' }> | null {
  const processStartedAt = process?.startTimeReal
  return process && Number.isSafeInteger(processStartedAt) && Number(processStartedAt) > 0
    ? { kind: 'process', pid: process.pid, processStartedAt: Number(processStartedAt) }
    : null
}

export type ProcessDetailRoute = {
  pid: number
  processStartedAt?: number
  tab: 'overview' | 'relations' | 'relation-view'
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

export function resolveProcessDetailNavigation(detail: unknown): ProcessDetailRoute | null {
  if (!isRecord(detail) || detail.tab !== 'process') return null
  const scope = isRecord(detail.scope) && detail.scope.kind === 'process' ? detail.scope : null
  if (detail.pid !== undefined && !isPositiveInteger(detail.pid)) return null
  if (scope && !isPositiveInteger(scope.targetId)) return null
  const pid = detail.pid ?? scope?.targetId
  if (!isPositiveInteger(pid) || (scope && scope.targetId !== pid)) return null
  if (detail.processStartedAt !== undefined && !isPositiveInteger(detail.processStartedAt)) return null
  const tab = detail.detailTab ?? (scope ? 'relation-view' : 'overview')
  if (tab !== 'overview' && tab !== 'relations' && tab !== 'relation-view') return null
  return { pid, processStartedAt: detail.processStartedAt, tab }
}
