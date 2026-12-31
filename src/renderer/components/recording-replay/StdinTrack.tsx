import type { RecordingEvent } from '@shared/schemas/r8-runtime'
import { GearIcon, TerminalIcon } from '../icons'
import { useT } from '../../hooks/useT'
import { formatDuration } from './Timeline'

interface StdinTrackProps {
  cursorTs: number
  events: RecordingEvent[]
  startedAtAbsTs: number
}

export function StdinTrack({ cursorTs, events, startedAtAbsTs }: StdinTrackProps) {
  const { t } = useT()
  const rows = events.filter((event): event is Extract<RecordingEvent, { kind: 'stdin' }> => event.kind === 'stdin' && event.ts <= cursorTs)

  return (
    <section className="border border-surface-800 bg-surface-950 p-3 radius-md" data-testid="stdin-track">
      <div className="mb-2 text-xs font-bold uppercase tracking-wider text-accent">{t('replay.labels.stdinInject', 'stdin / inject')}</div>
      <div className="max-h-40 overflow-y-auto space-y-1">
        {rows.length === 0 ? <div className="text-xs text-text-muted">{t('replay.emptyStdin', 'No stdin events')}</div> : rows.map((event, index) => {
          const detail = event.injectAction
          return (
            <div className="grid grid-cols-[auto_4.5rem_1fr] gap-2 border border-surface-800 bg-surface-900 px-2 py-1 text-xs radius-sm" key={`${event.ts}-${index}`} title={injectTitle(event, t)}>
              {event.origin === 'inject' ? <GearIcon size={12} className="text-accent" /> : <TerminalIcon size={12} className="text-text-muted" />}
              <span className="font-mono text-text-muted">{formatDuration(event.ts - startedAtAbsTs)}</span>
              <span className="min-w-0">
                <span className="block truncate text-text-primary">{event.text}</span>
                {detail ? <span className="block truncate font-mono text-[10px] text-text-muted">{detail.targetAlias ?? 'unknown-target'} · {detail.mode ?? 'unknown-mode'} · {detail.scenario ?? 'unknown-scenario'}</span> : null}
              </span>
            </div>
          )
        })}
      </div>
    </section>
  )
}

function injectTitle(event: Extract<RecordingEvent, { kind: 'stdin' }>, t: ReturnType<typeof useT>['t']): string | undefined {
  if (event.origin !== 'inject') return undefined
  const detail = event.injectAction
  return [
    `${t('replay.labels.injectAction', 'InjectAction')}: ${detail?.actionId ?? event.injectActionId ?? t('replay.labels.unknown', 'unknown')}`,
    `target: ${detail?.targetAlias ?? t('replay.labels.unknown', 'unknown')}`,
    `mode: ${detail?.mode ?? t('replay.labels.unknown', 'unknown')}`,
    `scenario: ${detail?.scenario ?? t('replay.labels.unknown', 'unknown')}`
  ].join('\n')
}
