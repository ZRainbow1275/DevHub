import { useMemo } from 'react'
import type { PortProtocol } from '@shared/types-extended'
import { useT } from '../../../hooks/useT'
import { useScannerStore } from '../../../stores/scannerStore'
import { EmptyWidgetState, MetricValue } from '../WidgetFrame'
import type { DashboardWidgetProps } from '../WidgetRegistry'
import { dashboardConfigNumber, parseDashboardWidgetConfig } from '../dashboard-widget-config'

export default function PortSummaryWidget({ item }: DashboardWidgetProps) {
  const { t } = useT()
  const config = parseDashboardWidgetConfig(item.widgetId, item.config)
  const maxRows = dashboardConfigNumber(config, 'maxRows', 4)
  const ports = useScannerStore(state => state.ports)
  const { ready, error } = useScannerStore(state => state.scannerStatus.ports)
  const { byProtocol, total } = useMemo(() => {
    const endpoints = new Map<PortProtocol, Set<string>>()
    for (const { state, protocol, localAddress } of ports) {
      if (state !== 'LISTENING') continue
      const addresses = endpoints.get(protocol) ?? new Set<string>()
      addresses.add(localAddress)
      endpoints.set(protocol, addresses)
    }
    const byProtocol = [...endpoints].map(([protocol, addresses]) => ({ protocol, count: addresses.size }))
      .sort((left, right) => right.count - left.count)
    return { byProtocol, total: byProtocol.reduce((sum, { count }) => sum + count, 0) }
  }, [ports])
  const pending = error ? t('monitor.process.common.unavailable') : t('common.loading')

  return (
    <div className="grid grid-cols-2 gap-3">
      <MetricValue label={t('dashboard.metrics.listeningEndpoints')} tone="text-accent" value={ready ? total : pending} />
      <MetricValue label={t('dashboard.metrics.protocols')} value={ready ? byProtocol.length : pending} />
      {ready && <div className="col-span-2 rounded-md border border-surface-700 bg-surface-950/50">
        {byProtocol.length === 0 ? (
          <EmptyWidgetState message={t('dashboard.empty.ports')} />
        ) : (
          <ul className="divide-y divide-surface-800 text-xs">
            {byProtocol.slice(0, maxRows).map(({ protocol, count }) => (
              <li className="flex items-center justify-between gap-3 px-3 py-2" key={protocol}>
                <span className="min-w-0 flex-1 truncate uppercase tracking-[0.14em] text-text-secondary">{protocol}</span>
                <span className="shrink-0 whitespace-nowrap tabular-nums text-text-muted">{count}</span>
              </li>
            ))}
          </ul>
        )}
      </div>}
    </div>
  )
}
