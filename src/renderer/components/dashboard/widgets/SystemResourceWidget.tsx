import { useT } from '../../../hooks/useT'
import { useSystemMetrics } from '../../../hooks/useSystemMetrics'
import { readSystemResourcePercentages } from '@shared/system-resource-metrics'
import { MetricValue } from '../WidgetFrame'
import type { DashboardWidgetProps } from '../WidgetRegistry'
import { dashboardConfigBoolean, parseDashboardWidgetConfig } from '../dashboard-widget-config'

function ResourceBar({ label, value, unavailable }: { label: string; value: number | null; unavailable: string }) {
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-[11px] uppercase tracking-[0.14em] text-text-muted">
        <span>{label}</span>
        <span>{value === null ? unavailable : `${value.toFixed(1)}%`}</span>
      </div>
      <div className="h-2 overflow-hidden rounded bg-surface-800">
        {value === null ? null : <div className="h-full bg-accent" style={{ width: `${value}%` }} />}
      </div>
    </div>
  )
}

export default function SystemResourceWidget({ item }: DashboardWidgetProps) {
  const { t } = useT()
  const config = parseDashboardWidgetConfig(item.widgetId, item.config)
  const showBars = dashboardConfigBoolean(config, 'showBars', true)
  const { metrics } = useSystemMetrics(undefined, 'summary')
  const { cpu, memory } = readSystemResourcePercentages(metrics)
  const unavailable = t('monitor.process.common.unavailable')

  return (
    <div className="grid h-full grid-cols-2 gap-3">
      <MetricValue label="CPU" tone="text-accent" value={cpu === null ? unavailable : `${cpu.toFixed(1)}%`} />
      <MetricValue label={t('dashboard.metrics.memory')} value={memory === null ? unavailable : `${memory.toFixed(1)}%`} />
      {showBars ? (
        <div className="col-span-2 space-y-3 rounded-md border border-surface-700 bg-surface-950/50 p-3">
          <ResourceBar label="CPU" value={cpu} unavailable={unavailable} />
          <ResourceBar label={t('dashboard.metrics.memory')} value={memory} unavailable={unavailable} />
        </div>
      ) : null}
    </div>
  )
}
