import { useSystemMetrics } from '../../hooks/useSystemMetrics'
import { useT } from '../../hooks/useT'
import i18n from '../../i18n'
import { Icon } from '../icon/Icon'
import { StatCard } from '../ui/StatCard'
import { ProcessIcon, AlertIcon } from '../icons'
import type { SystemMetrics } from '@shared/schemas/system-monitor'

// source: 02-spec §6 + 0602 UI merge — unified system-monitor stat row. This is the SINGLE merged
// panel (top StatCard design): 活跃进程 / CPU / 内存 / 磁盘 / 网络 / GPU / 运行时间 / 僵尸进程.
// CPU + 内存 are de-duplicated to the TRUE OS readings from process:get-system-metrics (the
// task-manager-replacement contract), replacing the old per-process-sum cards. 活跃进程 + 僵尸进程
// stay sourced from the live process list. Best-effort cards (磁盘/网络/GPU) show "不可用"
// (data-unavailable="true") instead of a fabricated 0. Icons use lucide/tabler tokens (R7-NO-EMOJI).
// The faux dev-sum summary computation elsewhere is left intact (R7-NO-DELETE).

function formatBytesValue(bytes: number | undefined, unavailable: string): string {
  if (bytes === undefined || !Number.isFinite(bytes)) return unavailable
  // Round the sub-KB branch too: a raw rate float (e.g. 302.05096333126164 B/s from a PDH/si delta)
  // must render as "302 B", never a long raw decimal. The >=1024 branch already rounds via toFixed(1).
  if (bytes < 1024) return `${Math.round(bytes)} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = bytes / 1024
  let unitIndex = 0
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024
    unitIndex += 1
  }
  return `${value.toFixed(1)} ${units[unitIndex]}`
}

interface MetricReadingValue {
  value: string
  unit: string
}

function formatRateReading(bytesPerSec: number | undefined, available: boolean): MetricReadingValue | null {
  if (!available || bytesPerSec === undefined || !Number.isFinite(bytesPerSec)) return null
  const formatted = formatBytesValue(bytesPerSec, '')
  const match = /^(.+)\s(B|KB|MB|GB|TB)$/.exec(formatted)
  if (!match) return null
  return { value: match[1], unit: `${match[2]}/s` }
}

function formatPercent(value: number | undefined, unavailable: string): string {
  if (value === undefined || !Number.isFinite(value)) return unavailable
  return `${value.toFixed(1)}%`
}

function formatUptime(seconds: number, locale: string): string {
  const days = Math.floor(seconds / 86400)
  const hours = Math.floor((seconds % 86400) / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  if (days > 0) return String(i18n.t('monitor.process.time.daysHours', { days, hours, lng: locale }))
  if (hours > 0) return String(i18n.t('monitor.process.time.hoursMinutes', { hours, minutes, lng: locale }))
  return String(i18n.t('monitor.process.time.minutes', { minutes, lng: locale }))
}

function DetailLine({ children, muted = true }: { children: React.ReactNode; muted?: boolean }) {
  return <div className={`text-[10px] ${muted ? 'text-text-muted' : 'text-text-tertiary'}`}>{children}</div>
}

function MetricReading({
  prefix,
  reading,
  kind,
}: {
  prefix: string
  reading: MetricReadingValue
  kind: 'primary' | 'secondary'
}) {
  return (
    <span
      className="metric-reading"
      data-metric-reading={kind}
      data-metric-prefix={prefix}
    >
      <span className="metric-reading__prefix">{prefix}</span>
      {' '}
      <span className="metric-reading__value" data-metric-value>{reading.value}</span>
      {' '}
      <span className="metric-reading__unit" data-metric-unit>{reading.unit}</span>
    </span>
  )
}

function PerCoreBars({ perCore }: { perCore: number[] }) {
  if (perCore.length === 0) return null
  return (
    <div className="flex items-end gap-0.5" data-testid="sys-metric-cpu-cores">
      {perCore.map((load, index) => {
        const bounded = Math.max(0, Math.min(100, load))
        return (
          <div
            key={index}
            className="h-3 w-1 overflow-hidden rounded-sm bg-surface-700"
            title={String(i18n.t('monitor.process.metrics.coreLoad', {
              core: index,
              percent: bounded.toFixed(0),
            }))}
          >
            <div className="w-full bg-accent" style={{ height: `${bounded}%`, marginTop: `${100 - bounded}%` }} />
          </div>
        )
      })}
    </div>
  )
}

// The unified row keeps the top `stat-grid monitor-stat-grid` look but lets all 8 compact cards flow
// in a single horizontal row on wide screens and wrap cleanly when narrow (auto-fit), without
// touching globals.css (R8-NO-REFACTOR). The min track keeps each card readable.
const UNIFIED_GRID_STYLE: React.CSSProperties = {
  paddingLeft: 'var(--responsive-padding, 20px)',
  paddingRight: 'var(--responsive-padding, 20px)',
  gap: '12px'
}

export function SystemMetricsHeaderView({
  metrics,
  activeProcessCount,
  zombieCount
}: {
  metrics: SystemMetrics | null
  activeProcessCount: number
  zombieCount: number
}) {
  const { locale, t } = useT()
  const unavailable = t('monitor.process.common.unavailable')
  const loading = t('monitor.process.common.calculating')
  const loaded = metrics !== null
  const cpuPercent = loaded ? metrics.cpu.totalPercent : undefined
  const cpuAvailable = loaded ? metrics.cpu.available : true
  const cpuSource = loaded ? (metrics.cpu.source ?? metrics.source) : undefined
  const memPercent = loaded ? metrics.mem.usedPercent : undefined

  const diskAvailable = loaded ? metrics.disk.available : true
  const netAvailable = loaded ? metrics.network.available : true
  const gpuAvailable = loaded ? metrics.gpu.available : true
  const diskRead = loaded ? formatRateReading(metrics.disk.readRate, diskAvailable) : null
  const diskWrite = loaded ? formatRateReading(metrics.disk.writeRate, diskAvailable) : null
  const netReceive = loaded ? formatRateReading(metrics.network.rxRate, netAvailable) : null
  const netSend = loaded ? formatRateReading(metrics.network.txRate, netAvailable) : null

  return (
    <div
      data-testid="sys-metrics-header"
      data-metrics-source={loaded ? metrics.source : undefined}
      data-cpu-source={cpuSource}
      className="flex-shrink-0 py-3 stat-grid monitor-stat-grid border-b border-surface-700/50 bg-surface-900/50"
      style={UNIFIED_GRID_STYLE}
    >
      {/* 活跃进程 — live process list count */}
      <StatCard
        compact
        testId="sys-metric-process-count"
        icon={<ProcessIcon size={16} className="text-accent" />}
        label={t('monitor.process.metrics.active')}
        value={activeProcessCount}
        color="accent"
      />

      {/* CPU — TRUE OS total (de-duplicated; replaces old per-process sum) */}
      <StatCard
        compact
        testId="sys-metric-cpu"
        unavailable={loaded && !cpuAvailable}
        icon={<Icon token="lucide:Cpu" size={16} className="text-info" />}
        label="CPU"
        value={!loaded ? loading : cpuAvailable ? formatPercent(cpuPercent, unavailable) : unavailable}
        color={loaded && cpuAvailable && (cpuPercent ?? 0) > 50 ? 'warning' : 'default'}
        detail={loaded && cpuAvailable ? <PerCoreBars perCore={metrics.cpu.perCore} /> : undefined}
      />

      {/* 内存 — TRUE OS used% (de-duplicated; replaces old per-process sum) */}
      <StatCard
        compact
        testId="sys-metric-mem"
        icon={<Icon token="lucide:MemoryStick" size={16} className="text-success" />}
        label={t('monitor.process.metrics.memory')}
        value={loaded ? formatPercent(memPercent, unavailable) : loading}
        color={loaded && (memPercent ?? 0) > 80 ? 'warning' : 'default'}
        detail={
          loaded ? (
            <>
              <DetailLine>
                {formatBytesValue(metrics.mem.usedBytes, unavailable)} / {formatBytesValue(metrics.mem.totalBytes, unavailable)}
              </DetailLine>
              <DetailLine>
                {t('monitor.process.metrics.cache')} {metrics.mem.cachedBytes !== undefined ? formatBytesValue(metrics.mem.cachedBytes, unavailable) : unavailable}
                {' · '}
                {t('monitor.process.metrics.committed')}{' '}
                {metrics.mem.committedBytes !== undefined ? formatBytesValue(metrics.mem.committedBytes, unavailable) : unavailable}
              </DetailLine>
            </>
          ) : undefined
        }
      />

      {/* 磁盘 — best-effort (honest 不可用) */}
      <StatCard
        compact
        testId="sys-metric-disk"
        unavailable={loaded && !diskAvailable}
        icon={<Icon token="lucide:HardDrive" size={16} className="text-steel" />}
        label={t('monitor.process.metrics.disk')}
        value={!loaded
          ? loading
          : diskAvailable && diskRead
            ? <MetricReading prefix={t('monitor.process.metrics.read')} reading={diskRead} kind="primary" />
            : unavailable}
        detail={
          loaded && diskAvailable && diskWrite
            ? <DetailLine><MetricReading prefix={t('monitor.process.metrics.write')} reading={diskWrite} kind="secondary" /></DetailLine>
            : undefined
        }
      />

      {/* 网络 — best-effort (honest 不可用) */}
      <StatCard
        compact
        testId="sys-metric-net"
        unavailable={loaded && !netAvailable}
        icon={<Icon token="lucide:Network" size={16} className="text-steel" />}
        label={t('monitor.process.metrics.network')}
        value={!loaded
          ? loading
          : netAvailable && netReceive
            ? <MetricReading prefix="↓" reading={netReceive} kind="primary" />
            : unavailable}
        detail={
          loaded && netAvailable && netSend
            ? <DetailLine><MetricReading prefix="↑" reading={netSend} kind="secondary" /></DetailLine>
            : undefined
        }
      />

      {/* GPU — best-effort (honest 不可用) */}
      <StatCard
        compact
        testId="sys-metric-gpu"
        unavailable={loaded && !gpuAvailable}
        icon={<Icon token="tabler:device-desktop-analytics" size={16} className="text-steel" />}
        label="GPU"
        value={!loaded ? loading : gpuAvailable ? formatPercent(metrics.gpu.enginePercent, unavailable) : unavailable}
        detail={
          loaded && (gpuAvailable || metrics.gpu.memTotalBytes !== undefined) ? (
            <DetailLine>
              {t('monitor.process.metrics.vram')} {formatBytesValue(metrics.gpu.memUsedBytes, unavailable)}
              {metrics.gpu.memTotalBytes !== undefined ? ` / ${formatBytesValue(metrics.gpu.memTotalBytes, unavailable)}` : ''}
            </DetailLine>
          ) : undefined
        }
      />

      {/* 运行时间 — true OS uptime */}
      <StatCard
        compact
        testId="sys-metric-uptime"
        icon={<Icon token="lucide:Clock" size={16} className="text-info" />}
        label={t('monitor.process.metrics.uptime')}
        value={loaded ? formatUptime(metrics.cpu.uptimeSec, locale) : loading}
      />

      {/* 僵尸进程 — live process list count */}
      <StatCard
        compact
        testId="sys-metric-zombie-count"
        icon={<AlertIcon size={16} className="text-warning" />}
        label={t('monitor.process.metrics.zombies')}
        value={zombieCount}
        color={zombieCount > 0 ? 'warning' : 'default'}
      />
    </div>
  )
}

export function SystemMetricsHeader({
  active = true,
  intervalMs,
  activeProcessCount,
  zombieCount
}: {
  active?: boolean
  intervalMs?: number
  activeProcessCount: number
  zombieCount: number
}) {
  const { metrics } = useSystemMetrics(intervalMs, 'full', active)
  return (
    <SystemMetricsHeaderView metrics={metrics} activeProcessCount={activeProcessCount} zombieCount={zombieCount} />
  )
}
