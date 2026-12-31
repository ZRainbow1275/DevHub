import { useEffect, useState, useCallback, memo, useMemo } from 'react'
import { TimelineEntry, AITaskState, AIMonitorState } from '@shared/types-extended'
import { formatDuration } from '../../utils/formatDuration'
import { useT } from '../../hooks/useT'
import type { TranslationKey } from '../../i18n/keys'

const isElectron = typeof window !== 'undefined' && window.devhub !== undefined

type TimelineDisplayState = AITaskState | AIMonitorState

const STATUS_CONFIG: Record<TimelineDisplayState, { labelKey: TranslationKey; fallback: string; color: string; bgColor: string }> = {
  initializing: { labelKey: 'monitor.aiTask.state.initializing', fallback: 'Initializing', color: '#38bdf8', bgColor: 'bg-sky-500/20' },
  idle: { labelKey: 'monitor.aiTask.state.idle', fallback: 'Idle', color: '#6b7280', bgColor: 'bg-gray-500/20' },
  thinking: { labelKey: 'monitor.aiTask.state.thinking', fallback: 'Thinking', color: '#3b82f6', bgColor: 'bg-blue-500/20' },
  'receiving-input': { labelKey: 'monitor.aiTask.state.receivingInput', fallback: 'Receiving input', color: '#60a5fa', bgColor: 'bg-blue-500/20' },
  coding: { labelKey: 'monitor.aiTask.state.coding', fallback: 'Coding', color: '#22c55e', bgColor: 'bg-green-500/20' },
  compiling: { labelKey: 'monitor.aiTask.state.compiling', fallback: 'Compiling', color: '#f97316', bgColor: 'bg-orange-500/20' },
  running: { labelKey: 'monitor.aiTask.state.running', fallback: 'Running', color: '#10b981', bgColor: 'bg-emerald-500/20' },
  waiting: { labelKey: 'monitor.aiTask.state.waitingInput', fallback: 'Waiting for input', color: '#eab308', bgColor: 'bg-yellow-500/20' },
  validating: { labelKey: 'monitor.aiTask.state.validating', fallback: 'Validating', color: '#38bdf8', bgColor: 'bg-sky-500/20' },
  'waiting-input': { labelKey: 'monitor.aiTask.state.waitingInput', fallback: 'Waiting for input', color: '#eab308', bgColor: 'bg-yellow-500/20' },
  'awaiting-human': { labelKey: 'monitor.aiTask.state.awaitingHuman', fallback: 'Awaiting human', color: '#facc15', bgColor: 'bg-yellow-500/20' },
  stuck: { labelKey: 'monitor.aiTask.state.stuck', fallback: 'Possibly stalled', color: '#f97316', bgColor: 'bg-orange-500/20' },
  completed: { labelKey: 'monitor.aiTask.state.completed', fallback: 'Completed', color: '#06b6d4', bgColor: 'bg-cyan-500/20' },
  error: { labelKey: 'monitor.aiTask.state.error', fallback: 'Error', color: '#ef4444', bgColor: 'bg-red-500/20' },
}

// ============ Mini Sparkline Chart ============

interface SparklineProps {
  data: number[]
  color: string
  height?: number
  label?: string
  unit?: string
  maxVal?: number
}

const Sparkline = memo(function Sparkline({ data, color, height = 28, label, unit = '', maxVal }: SparklineProps) {
  if (data.length < 2) {
    return (
      <div className="flex items-center gap-1">
        {label && <span className="text-[9px] text-text-muted">{label}</span>}
        <span className="text-[9px] text-text-muted font-mono">--</span>
      </div>
    )
  }

  const w = 60
  const h = height
  const max = maxVal ?? Math.max(...data, 0.01)
  const min = 0
  const range = max - min || 1

  const points = data.map((v, i) => {
    const x = (i / (data.length - 1)) * w
    const y = h - ((v - min) / range) * h
    return `${x.toFixed(1)},${y.toFixed(1)}`
  }).join(' ')

  const latest = data[data.length - 1] ?? 0

  return (
    <div className="flex items-center gap-1.5">
      {label && <span className="text-[9px] text-text-muted">{label}</span>}
      <svg width={w} height={h} style={{ flexShrink: 0 }}>
        <polyline
          points={points}
          fill="none"
          stroke={color}
          strokeWidth="1.5"
          strokeLinejoin="round"
          strokeLinecap="round"
          opacity="0.8"
        />
        {/* Fill area */}
        <polyline
          points={`0,${h} ${points} ${w},${h}`}
          fill={color}
          opacity="0.12"
          strokeWidth="0"
        />
      </svg>
      <span className="text-[9px] font-mono" style={{ color }}>
        {latest.toFixed(1)}{unit}
      </span>
    </div>
  )
})

// ============ Phase Bar ============

interface PhaseBarProps {
  timeline: TimelineEntry[]
}

const PhaseBar = memo(function PhaseBar({ timeline }: PhaseBarProps) {
  const { t } = useT()
  if (timeline.length === 0) return null

  const totalDuration = timeline.reduce((sum, e) => sum + Math.max(e.duration, 0.1), 0)
  if (totalDuration <= 0) return null

  return (
    <div
      className="flex h-2 w-full overflow-hidden radius-sm gap-px"
      data-testid="ai-progress-gantt-phasebar"
      data-phase-count={timeline.length}
    >
      {timeline.map((entry, i) => {
        const displayState = entry.monitorState ?? entry.status
        const config = STATUS_CONFIG[displayState] ?? STATUS_CONFIG.running
        const widthPct = (Math.max(entry.duration, 0.1) / totalDuration) * 100
        return (
          <div
            key={i}
            className="h-full transition-all"
            style={{
              width: `${widthPct}%`,
              backgroundColor: config.color,
              opacity: 0.7,
              minWidth: '2px',
            }}
            title={`${t(config.labelKey, config.fallback)}: ${formatDuration(entry.duration * 1000)}`}
          />
        )
      })}
    </div>
  )
})

// ============ Timeline Item ============

interface TimelineItemProps {
  entry: TimelineEntry
  isLast: boolean
}

const TimelineItem = memo(function TimelineItem({ entry, isLast }: TimelineItemProps) {
  const { t, locale } = useT()
  const displayState = entry.monitorState ?? entry.status
  const config = STATUS_CONFIG[displayState] ?? STATUS_CONFIG.running
  const time = new Date(entry.timestamp)
  const timeStr = time.toLocaleTimeString(locale === 'zh-CN' ? 'zh-CN' : 'en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
  const durationStr = entry.duration > 0
    ? formatDuration(entry.duration * 1000)
    : (isLast ? t('monitor.aiTask.timelineView.ongoing', 'In progress') : '<1s')

  return (
    <div className="flex items-start gap-3 group">
      {/* Timeline dot + line */}
      <div className="flex flex-col items-center flex-shrink-0">
        <div
          className="w-3 h-3 border-2 flex-shrink-0"
          style={{
            borderColor: config.color,
            backgroundColor: isLast ? config.color : 'transparent',
            borderRadius: '50%',
          }}
        />
        {!isLast && (
          <div className="w-0.5 flex-1 min-h-[24px]" style={{ backgroundColor: `${config.color}30` }} />
        )}
      </div>

      {/* Content */}
      <div className="flex-1 min-w-0 pb-3">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-xs font-mono text-text-muted">{timeStr}</span>
          <span
            className="text-xs font-medium px-1.5 py-0.5"
            style={{ color: config.color, backgroundColor: `${config.color}15`, borderRadius: '2px' }}
          >
            {t(config.labelKey, config.fallback)}
          </span>
          <span className="text-xs text-text-tertiary font-mono">[{durationStr}]</span>
        </div>
        {entry.detail && (
          <p className="text-xs text-text-muted mt-0.5 truncate" title={entry.detail}>
            {entry.detail}
          </p>
        )}
      </div>
    </div>
  )
})

// ============ Main Component ============

interface AIProgressTimelineProps {
  taskId: string
  taskAlias?: string
  /** Real-time CPU history (last N samples) from parent, passed for live chart */
  cpuHistory?: number[]
  /** Real-time write bytes per second history */
  writeRateHistory?: number[]
}

export const AIProgressTimeline = memo(function AIProgressTimeline({
  taskId,
  taskAlias,
  cpuHistory = [],
  writeRateHistory = [],
}: AIProgressTimelineProps) {
  const { t } = useT()
  const [timeline, setTimeline] = useState<TimelineEntry[]>([])
  const [isLoading, setIsLoading] = useState(true)
  const [elapsedSec, setElapsedSec] = useState(0)

  const fetchTimeline = useCallback(async () => {
    if (!isElectron) return
    try {
      const entries = await window.devhub.aiTask?.getTimeline?.(taskId) ?? []
      setTimeline(entries)
    } catch (error) {
      console.warn('Failed to fetch timeline:', error instanceof Error ? error.message : 'Unknown error')
    } finally {
      setIsLoading(false)
    }
  }, [taskId])

  useEffect(() => {
    fetchTimeline()
    const interval = setInterval(fetchTimeline, 3000)
    return () => clearInterval(interval)
  }, [fetchTimeline])

  // Elapsed time counter for current phase
  useEffect(() => {
    const lastEntry = timeline[timeline.length - 1]
    if (!lastEntry) return
    const startMs = new Date(lastEntry.timestamp).getTime()
    const tick = () => setElapsedSec(Math.floor((Date.now() - startMs) / 1000))
    tick()
    const timer = setInterval(tick, 1000)
    return () => clearInterval(timer)
  }, [timeline])

  // Compute statistics
  const stats = useMemo(() => timeline.reduce(
    (acc, entry) => {
      acc.total += entry.duration
      if (entry.status === 'coding' || entry.status === 'running') acc.coding += entry.duration
      if (entry.status === 'waiting' || entry.status === 'idle') acc.waiting += entry.duration
      if (entry.status === 'thinking') acc.thinking += entry.duration
      if (entry.status === 'compiling') acc.compiling += entry.duration
      return acc
    },
    { total: 0, coding: 0, waiting: 0, thinking: 0, compiling: 0 }
  ), [timeline])

  const currentPhase = timeline[timeline.length - 1]
  const currentConfig = currentPhase ? (STATUS_CONFIG[currentPhase.monitorState ?? currentPhase.status] ?? STATUS_CONFIG.running) : null

  if (isLoading) {
    return (
      <div className="p-4 text-center text-xs text-text-muted animate-pulse">
        {t('monitor.aiTask.timelineView.loading', 'Loading timeline...')}
      </div>
    )
  }

  if (timeline.length === 0) {
    return (
      <div className="p-4 text-center text-xs text-text-muted">
        {t('monitor.aiTask.timelineView.empty', 'No timeline data')}
      </div>
    )
  }

  return (
    <div
      className="p-4 bg-surface-800/50 border border-surface-700 radius-sm"
      data-testid="ai-progress-timeline"
      data-timeline-states={timeline.map((entry) => entry.monitorState ?? entry.status).join(',')}
    >
      {/* Header */}
      <div className="flex items-center justify-between mb-3">
        <h4
          className="text-xs font-semibold text-text-secondary uppercase tracking-wider"
          style={{ fontFamily: 'var(--font-display)' }}
        >
          {taskAlias ? `[${taskAlias}] ` : ''}{t('monitor.aiTask.progressTimeline', 'Progress Timeline')}
        </h4>
        <button
          onClick={fetchTimeline}
          className="text-xs text-text-muted hover:text-text-secondary transition-colors"
        >
          {t('monitor.aiTask.timelineView.refresh', 'Refresh')}
        </button>
      </div>

      {/* Phase bar (horizontal) */}
      <div className="mb-3">
        <PhaseBar timeline={timeline} />
        {/* Phase legend */}
        <div className="flex items-center gap-2 mt-1.5 flex-wrap">
          {Object.entries(STATUS_CONFIG).map(([key, cfg]) => {
            const hasPhase = timeline.some(e => (e.monitorState ?? e.status) === key)
            if (!hasPhase) return null
            return (
              <div key={key} className="flex items-center gap-1">
                <span className="w-2 h-2" style={{ backgroundColor: cfg.color, borderRadius: '2px' }} />
                <span className="text-[9px] text-text-muted">{t(cfg.labelKey, cfg.fallback)}</span>
              </div>
            )
          })}
        </div>
      </div>

      {/* Current phase indicator */}
      {currentConfig && currentPhase && (
        <div
          className="flex items-center gap-2 px-2 py-1.5 mb-3 border-l-2"
          style={{ borderColor: currentConfig.color, backgroundColor: `${currentConfig.color}10` }}
        >
          <span
            className="h-2 w-2"
            style={{ backgroundColor: currentConfig.color, borderRadius: '50%' }}
          />
          <span className="text-xs font-medium" style={{ color: currentConfig.color }}>
            {t('monitor.aiTask.timelineView.current', 'Current: {{phase}}')
              .replace('{{phase}}', t(currentConfig.labelKey, currentConfig.fallback))}
          </span>
          <span className="text-xs font-mono text-text-muted ml-auto">
            {formatDuration(elapsedSec * 1000)}
          </span>
        </div>
      )}

      {/* Real-time charts */}
      {(cpuHistory.length > 1 || writeRateHistory.length > 1) && (
        <div className="flex items-center gap-4 mb-3 px-2 py-1.5 bg-surface-900/50 border-l-2 border-surface-600 radius-sm">
          {cpuHistory.length > 1 && (
            <Sparkline
              data={cpuHistory}
              color="#3b82f6"
              label="CPU"
              unit="%"
              maxVal={100}
            />
          )}
          {writeRateHistory.length > 1 && (
            <Sparkline
              data={writeRateHistory}
              color="#22c55e"
              label={t('monitor.aiTask.timelineView.write', 'Write')}
              unit="B/s"
            />
          )}
        </div>
      )}

      {/* Timeline entries */}
      <div className="max-h-48 overflow-y-auto">
        {timeline.map((entry, i) => (
          <TimelineItem
            key={`${entry.timestamp}-${i}`}
            entry={entry}
            isLast={i === timeline.length - 1}
          />
        ))}
      </div>

      {/* Statistics */}
      {stats.total > 0 && (
        <div className="mt-3 pt-3 border-t border-surface-700 flex items-center gap-4 flex-wrap text-xs text-text-muted">
          <span>
            {t('monitor.aiTask.timelineView.total', 'Total')}: <span className="font-mono text-text-secondary">{formatDuration(stats.total * 1000)}</span>
          </span>
          {stats.thinking > 0 && (
            <span>
              {t('monitor.aiTask.timelineView.thinking', 'Thinking')}: <span className="font-mono text-blue-400">{formatDuration(stats.thinking * 1000)}</span>
            </span>
          )}
          {stats.coding > 0 && (
            <span>
              {t('monitor.aiTask.timelineView.coding', 'Coding')}: <span className="font-mono text-green-400">{formatDuration(stats.coding * 1000)}</span>
            </span>
          )}
          {stats.compiling > 0 && (
            <span>
              {t('monitor.aiTask.timelineView.compiling', 'Compiling')}: <span className="font-mono text-orange-400">{formatDuration(stats.compiling * 1000)}</span>
            </span>
          )}
          {stats.waiting > 0 && (
            <span>
              {t('monitor.aiTask.timelineView.waiting', 'Waiting')}: <span className="font-mono text-yellow-400">{formatDuration(stats.waiting * 1000)}</span>
            </span>
          )}
        </div>
      )}
    </div>
  )
})
