import type { ReactNode } from 'react'

type MonitorPageHeaderProps = {
  actions: ReactNode
  icon: ReactNode
  metadata?: ReactNode
  testId?: string
  title: string
  tools: ReactNode
}

export function MonitorPageHeader({
  actions,
  icon,
  metadata,
  testId = 'monitor-page-header',
  title,
  tools,
}: MonitorPageHeaderProps) {
  return (
    <header
      data-monitor-page-header
      data-testid={testId}
      className="flex flex-shrink-0 flex-col border-b border-surface-700 bg-surface-900"
    >
      <div
        data-monitor-page-nameplate
        data-testid="monitor-page-nameplate"
        className="flex h-16 min-w-0 flex-nowrap items-center gap-3 px-5"
      >
        <div
          aria-hidden="true"
          data-testid="monitor-page-icon"
          className="flex h-10 w-10 flex-shrink-0 items-center justify-center border border-surface-600 bg-surface-800 radius-sm"
        >
          {icon}
        </div>
        <div className="flex min-w-0 flex-1 items-baseline gap-3 overflow-hidden whitespace-nowrap">
          <h2 className="flex-shrink-0 text-base font-bold text-text-primary" style={{ fontFamily: 'var(--font-display)' }}>
            {title}
          </h2>
          {metadata != null && (
            <div className="min-w-0 truncate text-xs text-text-muted" data-testid="monitor-page-metadata">
              {metadata}
            </div>
          )}
        </div>
        <div
          data-testid="monitor-page-actions"
          className="ml-auto flex flex-shrink-0 items-center gap-2 whitespace-nowrap"
        >
          {actions}
        </div>
      </div>
      <div
        data-monitor-page-toolband
        data-testid="monitor-page-toolband"
        className="min-h-12 min-w-0 overflow-x-auto border-t border-surface-800 px-5"
      >
        <div className="flex min-h-12 min-w-max flex-nowrap items-center gap-2 whitespace-nowrap">
          {tools}
        </div>
      </div>
    </header>
  )
}
