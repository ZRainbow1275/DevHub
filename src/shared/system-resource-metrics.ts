import type { StatusTile } from './schemas/r8-runtime'
import type { SystemMetrics } from './schemas/system-monitor'

function validPercent(value: number | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100
}

export function readSystemResourcePercentages(metrics: SystemMetrics | null | undefined) {
  return {
    cpu: metrics?.cpu.available && validPercent(metrics.cpu.totalPercent) ? metrics.cpu.totalPercent : null,
    memory: metrics && Number.isFinite(metrics.mem.totalBytes) && metrics.mem.totalBytes > 0 && validPercent(metrics.mem.usedPercent)
      ? metrics.mem.usedPercent
      : null
  }
}

export function buildSystemResourceStatusTiles(metrics: SystemMetrics | null | undefined, updatedAt = 0): StatusTile[] {
  const { cpu, memory } = readSystemResourcePercentages(metrics)
  return ([
    ['cpu', 'CPU', cpu, metrics?.cpu.source ?? metrics?.source, 'MonitorIcon', 'CPU 使用率'],
    ['mem', 'MEM', memory, metrics?.source, 'ProcessIcon', '内存使用率']
  ] as const).map(([id, label, percentage, source, iconToken, tooltip], order): StatusTile => {
    const value = percentage === null ? null : Math.round(percentage)
    const warning = value !== null && value >= 80
    return {
      id, label, value: value ?? '—',
      tone: warning ? 'warning' : 'neutral',
      source: `system-metrics:${value === null ? 'unavailable' : source}`,
      updatedAt: metrics ? updatedAt : 0,
      visible: true, order, align: 'left', iconToken, tooltip,
      ...(value === null ? {} : { badgeType: warning ? 'warning' : 'number', badgeValue: `${value}%` }),
      clickAction: { type: 'open-drawer', args: { slot: 'bottom', contentId: 'observability' } }
    }
  })
}
