import { memo, type ReactNode } from 'react'
import { ResponsiveMetric } from './ResponsiveMetric'
import type { MetricFormat } from '../../utils/formatMetric'

interface StatCardProps {
  icon: ReactNode
  label: string
  value: ReactNode
  color?: 'default' | 'accent' | 'gold' | 'success' | 'info' | 'warning' | 'error' | 'steel'
  subValue?: string
  /** When value is a number, specifies the format for responsive display. Defaults to 'number'. */
  metricFormat?: MetricFormat
  /** Tighter padding + smaller icon for height-constrained panels (drawer / popout). */
  compact?: boolean
  /** Optional rich secondary slot rendered under the label (e.g. used/total, 读/写, 显存, per-core bars). */
  detail?: ReactNode
  /** data-testid forwarded to the card root so callers can assert specific metrics. */
  testId?: string
  /**
   * Best-effort metric whose real value is unavailable. Mutes the value styling, sets
   * data-unavailable="true", and is the SoT for the honest "不可用" contract (never a fabricated 0).
   */
  unavailable?: boolean
}

const COLOR_CLASSES: Record<NonNullable<StatCardProps['color']>, { border: string; bg: string }> = {
  default: { border: 'border-surface-600', bg: '' },
  accent: { border: 'border-accent', bg: 'bg-accent/5' },
  gold: { border: 'border-gold', bg: 'bg-gold/5' },
  success: { border: 'border-success', bg: 'bg-success/5' },
  info: { border: 'border-info', bg: 'bg-info/5' },
  warning: { border: 'border-warning', bg: 'bg-warning/5' },
  error: { border: 'border-error', bg: 'bg-error/5' },
  steel: { border: 'border-steel', bg: 'bg-steel/5' }
}

export const StatCard = memo(function StatCard({
  icon,
  label,
  value,
  color = 'default',
  subValue,
  metricFormat = 'number',
  compact = false,
  detail,
  testId,
  unavailable = false
}: StatCardProps) {
  const colorConfig = COLOR_CLASSES[color]

  const renderValue = () => {
    if (typeof value === 'number') {
      return <ResponsiveMetric value={value} format={metricFormat} variant="stat" />
    }
    // String values (pre-formatted like "23.5%") rendered directly
    return value
  }

  return (
    <div
      data-testid={testId}
      data-unavailable={unavailable ? 'true' : 'false'}
      className={`stat-card-container relative min-w-0 bg-surface-800 border-l-3 ${colorConfig.border} ${colorConfig.bg} ${compact ? 'p-2' : 'p-4'} transition-all duration-200 hover:bg-surface-700 radius-sm`}
    >
      {/* Diagonal decoration */}
      <div className="absolute inset-0 deco-diagonal opacity-10 pointer-events-none" />

      <div className={`stat-card-layout flex items-center ${compact ? 'gap-2' : 'gap-3'} relative z-10`}>
        <div
          className={`stat-card-icon ${compact ? 'w-7 h-7' : 'w-10 h-10'} bg-surface-700 flex items-center justify-center border-l-2 border-current radius-sm shrink-0`}
        >
          {icon}
        </div>
        <div className="stat-card-body min-w-0 flex-1">
          <div
            className={`stat-card-value font-bold tabular-nums overflow-hidden text-ellipsis ${unavailable ? 'text-text-muted' : 'text-text-primary'}`}
            style={{
              fontFamily: 'var(--font-display)',
              lineHeight: '1.2'
            }}
          >
            {renderValue()}
          </div>
          <div className="stat-card-label text-xs text-text-muted uppercase tracking-wider">{label}</div>
          {subValue && (
            <div className="stat-card-secondary text-xs text-text-tertiary mt-0.5">{subValue}</div>
          )}
          {detail && <div className="stat-card-detail mt-0.5">{detail}</div>}
        </div>
      </div>
    </div>
  )
})
