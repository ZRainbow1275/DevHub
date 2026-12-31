import { useRef, useEffect } from 'react'
import { useLogs } from '../../hooks/useLogs'
import { useT } from '../../hooks/useT'
import { LogEntry } from '@shared/types'
import { TerminalIcon, TrashIcon } from '../icons'

interface LogPanelProps {
  projectId: string | null
  projectName: string
}

export function LogPanel({ projectId, projectName }: LogPanelProps) {
  const { logs, clearLogs } = useLogs(projectId)
  const { t, locale } = useT()
  const containerRef = useRef<HTMLDivElement>(null)
  const autoScrollRef = useRef(true)

  useEffect(() => {
    if (autoScrollRef.current && containerRef.current) {
      containerRef.current.scrollTop = containerRef.current.scrollHeight
    }
  }, [logs])

  const handleScroll = () => {
    if (containerRef.current) {
      const { scrollTop, scrollHeight, clientHeight } = containerRef.current
      autoScrollRef.current = scrollHeight - scrollTop - clientHeight < 50
    }
  }

  const formatTime = (timestamp: number) => {
    const date = new Date(timestamp)
    return date.toLocaleTimeString(locale, {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    })
  }

  const getLogClass = (type: LogEntry['type']) => {
    switch (type) {
      case 'stdout':
        return 'log-stdout'
      case 'stderr':
        return 'log-stderr'
      case 'system':
        return 'log-system'
      default:
        return ''
    }
  }

  if (!projectId) {
    return (
      <div className="h-full flex items-center justify-center bg-surface-950 relative">
        {/* Diagonal decoration */}
        <div className="absolute inset-0 deco-diagonal opacity-10 pointer-events-none" />

        <div className="text-center relative z-10">
          <div className="w-20 h-20 mx-auto mb-6 bg-surface-800 flex items-center justify-center border-l-3 border-accent radius-md">
            <TerminalIcon size={40} className="text-text-muted" />
          </div>
          <p
            className="text-text-tertiary font-bold uppercase tracking-wider"
            style={{ fontFamily: 'var(--font-display)', fontSize: '14px' }}
          >
            {t('logPanel.selectProject')}
          </p>
          <p className="text-text-muted text-xs mt-2">{t('logPanel.selectProjectHint')}</p>
        </div>
      </div>
    )
  }

  return (
    <div className="h-full flex flex-col bg-surface-950">
      {/* Header */}
      <div className="flex items-center justify-between px-5 py-3 border-b-2 border-surface-700 bg-surface-900 relative">
        {/* Diagonal decoration */}
        <div className="absolute inset-0 deco-diagonal opacity-20 pointer-events-none" />

        <div className="flex items-center gap-3 relative z-10">
          <div className="w-8 h-8 bg-surface-700 flex items-center justify-center border-l-2 border-accent radius-sm">
            <TerminalIcon size={16} className="text-accent" />
          </div>
          <div>
            <h3 className="text-sm font-semibold text-text-primary">{projectName}</h3>
            <p className="text-xs text-text-muted">{t('logPanel.terminalOutput')}</p>
          </div>
        </div>
        <div className="flex items-center gap-2 relative z-10">
          <span className="text-xs text-text-primary font-bold bg-surface-800 px-2 py-1 border-l-2 border-gold tabular-nums radius-sm">
            {t('logPanel.entryCount').replace('{{count}}', String(logs.length))}
          </span>
          <button
            onClick={clearLogs}
            className="btn-icon-sm text-text-muted hover:text-error hover:bg-error/10"
            title={t('logPanel.clear')}
          >
            <TrashIcon size={16} />
          </button>
        </div>
      </div>

      {/* Log Content */}
      <div
        ref={containerRef}
        onScroll={handleScroll}
        className="flex-1 overflow-y-auto py-3 font-mono text-mono leading-relaxed bg-surface-950"
      >
        {logs.length === 0 ? (
          <div className="flex items-center gap-2 text-text-muted px-5">
            <span className="h-2 w-2 bg-success radius-sm" />
            <span className="italic">{t('logPanel.waiting')}</span>
          </div>
        ) : (
          <div className="space-y-0">
            {logs.map((log, index) => (
              <div key={`${log.timestamp}-${index}`} className={`log-line ${getLogClass(log.type)}`}>
                <span className="log-timestamp">
                  {formatTime(log.timestamp)}
                </span>
                <span className="pl-3 whitespace-pre-wrap break-all">{log.message}</span>
              </div>
            ))}
          </div>
        )}

        {/* Terminal cursor */}
        {logs.length > 0 && (
          <div className="flex items-center gap-1 mt-2 px-5">
            <span className="text-success font-bold">&gt;</span>
            <span className="inline-block h-4 w-2 bg-accent radius-sm" />
          </div>
        )}
      </div>
    </div>
  )
}
