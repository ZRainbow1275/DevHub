import { useMemo } from 'react'
import { readSystemResourcePercentages } from '@shared/system-resource-metrics'
import { useSystemMetrics } from '../../../hooks/useSystemMetrics'
import { useT } from '../../../hooks/useT'
import { useScannerStore } from '../../../stores/scannerStore'
import { EmptyWidgetState, MetricValue } from '../WidgetFrame'
import type { DashboardWidgetProps } from '../WidgetRegistry'
import { dashboardConfigNumber, parseDashboardWidgetConfig } from '../dashboard-widget-config'

export default function ProcessSummaryWidget({ item }: DashboardWidgetProps) {
  const { t } = useT()
  const config = parseDashboardWidgetConfig(item.widgetId, item.config)
  const maxRows = dashboardConfigNumber(config, 'maxRows', 4)
  const processes = useScannerStore(state => state.processes)
  const processCount = useScannerStore(state => state.summary.processCount)
  const { metrics } = useSystemMetrics(undefined, 'summary')
  const { cpu: systemCpu } = readSystemResourcePercentages(metrics)
  const unavailable = t('monitor.process.common.unavailable')
  const topProcesses = useMemo(
    () => processes.map(processInfo => {
      const { cpu, measurementAvailability } = processInfo
      return {
        processInfo,
        cpu: measurementAvailability?.cpu === true && Number.isFinite(cpu) && cpu >= 0 ? cpu : null
      }
    }).sort((left, right) => (right.cpu ?? -1) - (left.cpu ?? -1)).slice(0, maxRows),
    [maxRows, processes]
  )

  return (
    <div className="grid grid-cols-2 gap-3">
      <MetricValue label={t('dashboard.metrics.processes')} value={processCount || processes.length} />
      <MetricValue label={t('dashboard.metrics.systemCpu')} tone="text-accent" value={systemCpu === null ? unavailable : `${systemCpu.toFixed(1)}%`} />
      <div className="col-span-2 rounded-md border border-surface-700 bg-surface-950/50">
        {topProcesses.length === 0 ? (
          <EmptyWidgetState message={t('dashboard.empty.processes')} />
        ) : (
          <ul className="divide-y divide-surface-800 text-xs">
            {topProcesses.map(({ processInfo, cpu }) => (
              <li className="flex items-center justify-between gap-3 px-3 py-2" key={processInfo.pid}>
                <span className="min-w-0 flex-1 truncate text-text-secondary">{processInfo.name}</span>
                <span className="shrink-0 whitespace-nowrap tabular-nums text-text-muted">{cpu === null ? unavailable : `${cpu.toFixed(1)}%`}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}
