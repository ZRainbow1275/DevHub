import { useMemo } from 'react'
import { useProjectStore } from '../../../stores/projectStore'
import { useScannerStore } from '../../../stores/scannerStore'
import { useT } from '../../../hooks/useT'
import { navigateMonitorTab } from '../../../utils/navigateMonitorTab'
import { AIIcon, FolderIcon, PortIcon, ProcessIcon } from '../../icons'
import { dashboardConfigNumber, parseDashboardWidgetConfig } from '../dashboard-widget-config'
import type { DashboardWidgetProps } from '../WidgetRegistry'

function lastActivity(task: ReturnType<typeof useScannerStore.getState>['aiTasks'][number]): number {
  return task.status.lastActivity || task.startTime
}

export default function RecentWorkWidget({ item }: DashboardWidgetProps) {
  const { t, locale } = useT()
  const config = parseDashboardWidgetConfig(item.widgetId, item.config)
  const maxRows = dashboardConfigNumber(config, 'maxRows', 6)
  const projects = useProjectStore(state => state.projects)
  const aiTasks = useScannerStore(state => state.aiTasks)
  const formatTime = useMemo(
    () => new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }),
    [locale]
  )
  const recentProjects = useMemo(
    () => [...projects].sort((left, right) => right.updatedAt - left.updatedAt).slice(0, maxRows),
    [maxRows, projects]
  )
  const recentSessions = useMemo(
    () => [...aiTasks].sort((left, right) => lastActivity(right) - lastActivity(left)).slice(0, maxRows),
    [aiTasks, maxRows]
  )

  const openProject = (projectId: string) => {
    useProjectStore.getState().selectProject(projectId)
    window.dispatchEvent(new CustomEvent('devhub:open-logs'))
  }

  return (
    <div className="flex h-full min-h-0 flex-col gap-2.5" data-testid="dashboard-recent-work">
      <div className="grid grid-cols-3 gap-1.5" aria-label={t('dashboard.recent.actions')}>
        <button className="inline-flex min-w-0 items-center justify-center gap-1.5 rounded border border-surface-700 bg-surface-950/55 px-2 py-1.5 text-[11px] text-text-secondary hover:border-accent hover:text-accent" onClick={() => navigateMonitorTab('process')} type="button">
          <ProcessIcon size={13} /><span className="truncate">{t('monitor.tab.process')}</span>
        </button>
        <button className="inline-flex min-w-0 items-center justify-center gap-1.5 rounded border border-surface-700 bg-surface-950/55 px-2 py-1.5 text-[11px] text-text-secondary hover:border-accent hover:text-accent" onClick={() => navigateMonitorTab('port')} type="button">
          <PortIcon size={13} /><span className="truncate">{t('monitor.tab.port')}</span>
        </button>
        <button className="inline-flex min-w-0 items-center justify-center gap-1.5 rounded border border-surface-700 bg-surface-950/55 px-2 py-1.5 text-[11px] text-text-secondary hover:border-accent hover:text-accent" onClick={() => navigateMonitorTab('ai-task')} type="button">
          <AIIcon size={13} /><span className="truncate">{t('monitor.tab.ai')}</span>
        </button>
      </div>

      <div className="grid min-h-0 flex-1 gap-2 min-[560px]:grid-cols-2">
        <section className="flex min-h-[7rem] min-w-0 flex-col overflow-hidden rounded border border-surface-700 bg-surface-950/45">
          <div className="flex items-center justify-between border-b border-surface-800 px-2.5 py-1.5 text-[11px] font-semibold text-text-secondary">
            <span>{t('dashboard.recent.projects')}</span><span className="tabular-nums text-text-muted">{projects.length}</span>
          </div>
          {recentProjects.length === 0 ? (
            <div className="flex flex-1 items-center justify-center px-3 text-center text-xs text-text-muted">{t('dashboard.recent.emptyProjects')}</div>
          ) : (
            <div className="min-h-0 flex-1 overflow-y-auto">
              {recentProjects.map(project => (
                <button className="flex w-full min-w-0 items-center gap-2 border-b border-surface-800/70 px-2.5 py-2 text-left last:border-0 hover:bg-accent/10" data-testid={`dashboard-recent-project-${project.id}`} key={project.id} onClick={() => openProject(project.id)} type="button">
                  <FolderIcon className="shrink-0 text-accent" size={13} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs text-text-primary">{project.name}</span>
                    <span className="block truncate text-[10px] text-text-muted">{project.projectType}</span>
                  </span>
                  <time className="shrink-0 text-[10px] tabular-nums text-text-muted" dateTime={new Date(project.updatedAt).toISOString()}>{formatTime.format(project.updatedAt)}</time>
                </button>
              ))}
            </div>
          )}
        </section>

        <section className="flex min-h-[7rem] min-w-0 flex-col overflow-hidden rounded border border-surface-700 bg-surface-950/45">
          <div className="flex items-center justify-between border-b border-surface-800 px-2.5 py-1.5 text-[11px] font-semibold text-text-secondary">
            <span>{t('dashboard.recent.sessions')}</span><span className="tabular-nums text-text-muted">{aiTasks.length}</span>
          </div>
          {recentSessions.length === 0 ? (
            <div className="flex flex-1 items-center justify-center px-3 text-center text-xs text-text-muted">{t('dashboard.recent.emptySessions')}</div>
          ) : (
            <div className="min-h-0 flex-1 overflow-y-auto">
              {recentSessions.map(task => {
                const observedAt = lastActivity(task)
                return (
                  <button className="flex w-full min-w-0 items-center gap-2 border-b border-surface-800/70 px-2.5 py-2 text-left last:border-0 hover:bg-accent/10" data-testid={`dashboard-recent-session-${task.id}`} key={task.id} onClick={() => navigateMonitorTab('ai-task')} type="button">
                    <span className="h-2 w-2 shrink-0 rounded-full bg-accent" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-xs text-text-primary">{task.alias || task.autoName || task.toolType}</span>
                      <span className="block truncate text-[10px] tabular-nums text-text-muted">PID {task.pid}</span>
                    </span>
                    <time className="shrink-0 text-[10px] tabular-nums text-text-muted" dateTime={new Date(observedAt).toISOString()}>{formatTime.format(observedAt)}</time>
                  </button>
                )
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  )
}
