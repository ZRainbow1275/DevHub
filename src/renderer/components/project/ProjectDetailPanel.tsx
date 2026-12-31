import { useState, useEffect, useLayoutEffect, useCallback, useRef, memo, type ReactNode } from 'react'
import { Project, PROJECT_TYPE_LABELS } from '@shared/types'
import type { GitInfo, ProjectDependencies, DependencyEntry } from '@shared/types-extended'
import { useProjectStore } from '../../stores/projectStore'
import { useToast } from '../ui/Toast'
import { useT } from '../../hooks/useT'
import { useLogs } from '../../hooks/useLogs'
import { motionAwareScrollBehavior } from '../../hooks/usePrefersReducedMotion'
import i18n from '../../i18n'
import {
  CloseIcon,
  PlayIcon,
  StopIcon,
  GitBranchIcon,
  PackageIcon,
  PortIcon,
  LogIcon,
  GearIcon,
  FolderIcon,
  SearchIcon,
  RefreshIcon,
  ClockIcon,
  TagIcon,
  CodeIcon,
  NetworkIcon,
  GroupIcon
} from '../icons'
import { ProjectTypeBadge } from './ProjectTypeBadge'
import { openProjectInGlobalTopology } from '../../utils/globalTopologyNavigation'
import { commitProjectMutation } from '../../hooks/useProjects'

const isElectron = typeof window !== 'undefined' && window.devhub !== undefined

type TabId = 'overview' | 'scripts' | 'dependencies' | 'ports' | 'logs' | 'git' | 'config'

function detailFailureReason(error: unknown, fallback: string): string {
  const code = typeof error === 'object' && error !== null && 'code' in error
    ? String((error as { code?: unknown }).code ?? '')
    : ''
  if (/^E_[A-Z0-9_]+$/.test(code)) return code
  const message = error instanceof Error ? error.message : String(error ?? '')
  return message.match(/\bE_[A-Z0-9_]+\b/)?.[0] ?? fallback
}

const TABS = [
  { id: 'overview', labelKey: 'project.detail.tabs.overview', icon: <FolderIcon size={14} /> },
  { id: 'scripts', labelKey: 'project.detail.tabs.scripts', icon: <CodeIcon size={14} /> },
  { id: 'dependencies', labelKey: 'project.detail.tabs.dependencies', icon: <PackageIcon size={14} /> },
  { id: 'ports', labelKey: 'project.detail.tabs.ports', icon: <PortIcon size={14} /> },
  { id: 'logs', labelKey: 'project.detail.tabs.logs', icon: <LogIcon size={14} /> },
  { id: 'git', labelKey: 'project.detail.tabs.git', icon: <GitBranchIcon size={14} /> },
  { id: 'config', labelKey: 'project.detail.tabs.config', icon: <GearIcon size={14} /> },
] as const

interface ProjectDetailPanelProps {
  project: Project
  onClose: () => void
  onStart: (script: string) => void
  onStop: () => void
}

export const ProjectDetailPanel = memo(function ProjectDetailPanel({
  project,
  onClose,
  onStart,
  onStop
}: ProjectDetailPanelProps) {
  const { t } = useT()
  const [activeTab, setActiveTab] = useState<TabId>('overview')
  const [gitInfo, setGitInfo] = useState<GitInfo | null>(null)
  const [deps, setDeps] = useState<ProjectDependencies | null>(null)
  const [loadingGit, setLoadingGit] = useState(false)
  const [loadingDeps, setLoadingDeps] = useState(false)
  const [gitError, setGitError] = useState<string | null>(null)
  const [depsError, setDepsError] = useState<string | null>(null)
  const [depsResolved, setDepsResolved] = useState(false)
  const gitRequestRevision = useRef(0)
  const depsRequestRevision = useRef(0)
  const openerRef = useRef<HTMLElement | null>(null)

  useLayoutEffect(() => {
    const opener = document.activeElement
    if (opener instanceof HTMLElement && opener !== document.body) openerRef.current = opener
  }, [])

  // Fetch git info
  const fetchGitInfo = useCallback(async (force = false) => {
    if (!isElectron) return
    const revision = ++gitRequestRevision.current
    setLoadingGit(true)
    try {
      const next = await window.devhub.projects.getGitInfo(project.path, { force })
      if (revision !== gitRequestRevision.current) return
      setGitInfo(next)
      setGitError(null)
    } catch (error) {
      if (revision !== gitRequestRevision.current) return
      setGitError(detailFailureReason(error, 'E_GIT_INFO_UNAVAILABLE'))
    } finally {
      if (revision === gitRequestRevision.current) setLoadingGit(false)
    }
  }, [project.path])

  // Fetch dependencies
  const fetchDeps = useCallback(async (force = false) => {
    if (!isElectron) return
    const revision = ++depsRequestRevision.current
    setLoadingDeps(true)
    try {
      const next = await window.devhub.projects.getDependencies(project.path, { force })
      if (revision !== depsRequestRevision.current) return
      setDeps(next)
      setDepsError(null)
      setDepsResolved(true)
    } catch (error) {
      if (revision !== depsRequestRevision.current) return
      setDepsError(detailFailureReason(error, 'E_DEPENDENCIES_UNAVAILABLE'))
    } finally {
      if (revision === depsRequestRevision.current) setLoadingDeps(false)
    }
  }, [project.path])

  useEffect(() => {
    gitRequestRevision.current += 1
    depsRequestRevision.current += 1
    setGitInfo(null)
    setDeps(null)
    setGitError(null)
    setDepsError(null)
    setDepsResolved(false)
    setLoadingGit(false)
    setLoadingDeps(false)
    void fetchGitInfo()
    void fetchDeps()
    return () => {
      gitRequestRevision.current += 1
      depsRequestRevision.current += 1
    }
  }, [fetchGitInfo, fetchDeps])

  const openInGlobalTopology = useCallback(() => {
    openProjectInGlobalTopology(project.id)
  }, [project.id])

  const isRunning = project.status === 'running'

  return (
    <div className="flex flex-col h-full bg-surface-900 border-l-2 border-surface-700">
      {/* Header */}
      <div
        className="flex items-center justify-between border-b-2 border-surface-700 relative"
        style={{ padding: 'var(--container-padding) var(--container-padding)' }}
      >
        <div className="absolute inset-0 deco-diagonal opacity-10 pointer-events-none" />
        <div className="flex items-center gap-3 min-w-0 relative z-10">
          <span
            className={`w-3 h-3 flex-shrink-0 radius-sm ${
              isRunning ? 'bg-success status-dot-running' : project.status === 'error' ? 'bg-error' : 'bg-surface-500'
            }`}
          />
          <h2 className="text-sm font-bold text-text-primary truncate" title={project.name}>
            {project.name}
          </h2>
          <ProjectTypeBadge type={project.projectType} size="sm" />
        </div>
        <div className="flex items-center gap-2 relative z-10 flex-shrink-0">
          <button
            type="button"
            data-testid="project-global-topology-button"
            data-graph-entry="project-detail-global-topology"
            data-graph-kind="global"
            onClick={openInGlobalTopology}
            className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium bg-surface-800 text-text-secondary hover:bg-surface-700 hover:text-accent transition-colors border-l-2 border-surface-600 hover:border-accent radius-sm whitespace-nowrap"
            title={t('project.detail.viewGlobalTopology')}
          >
            <NetworkIcon size={12} />
            {t('project.detail.globalTopology')}
          </button>
          <button
            type="button"
            onClick={() => {
              onClose()
              if (openerRef.current?.isConnected) openerRef.current.focus({ preventScroll: true })
            }}
            className="btn-icon text-text-muted hover:text-text-primary"
            title={t('project.detail.close')}
          >
            <CloseIcon size={18} />
          </button>
        </div>
      </div>

      {/* Tab Navigation */}
      <div className="flex border-b border-surface-700 overflow-x-auto" role="group" aria-label={project.name}>
        {TABS.map(tab => (
          <button
            key={tab.id}
            type="button"
            aria-pressed={activeTab === tab.id}
            data-testid={`project-detail-tab-${tab.id}`}
            onClick={() => setActiveTab(tab.id)}
            className={`flex items-center gap-1.5 px-3 py-2 text-xs whitespace-nowrap content-tab-transition border-b-2 ${
              activeTab === tab.id
                ? 'text-accent border-accent bg-surface-800/50'
                : 'text-text-muted border-transparent hover:text-text-secondary hover:bg-surface-800/30'
            }`}
          >
            {tab.icon}
            {t(tab.labelKey)}
          </button>
        ))}
      </div>

      {/* Tab Content */}
      <div
        className="flex-1 overflow-y-auto"
        style={{ padding: 'var(--space-card-padding)' }}
      >
        <div key={activeTab} className="content-switch-enter" data-project-detail-section={activeTab}>
          {activeTab === 'overview' && (
            <OverviewTab
              project={project}
              gitInfo={gitInfo}
              gitError={gitError}
              deps={deps}
              depsLoading={loadingDeps}
              depsError={depsError}
              depsResolved={depsResolved}
              onStart={onStart}
              onStop={onStop}
            />
          )}
          {activeTab === 'scripts' && (
            <ScriptsTab project={project} onStart={onStart} onStop={onStop} />
          )}
          {activeTab === 'dependencies' && (
            <DependenciesTab deps={deps} loading={loadingDeps} error={depsError} onRefresh={() => { void fetchDeps(true) }} />
          )}
          {activeTab === 'ports' && (
            <PortsTab project={project} />
          )}
          {activeTab === 'logs' && (
            <LogsTab project={project} />
          )}
          {activeTab === 'git' && (
            <GitTab gitInfo={gitInfo} loading={loadingGit} error={gitError} onRefresh={() => { void fetchGitInfo(true) }} />
          )}
          {activeTab === 'config' && (
            <ConfigTab project={project} />
          )}
        </div>
      </div>
    </div>
  )
})

// ============ Tab Components ============

function OverviewTab({ project, gitInfo, gitError, deps, depsLoading, depsError, depsResolved, onStart, onStop }: {
  project: Project
  gitInfo: GitInfo | null
  gitError: string | null
  deps: ProjectDependencies | null
  depsLoading: boolean
  depsError: string | null
  depsResolved: boolean
  onStart: (script: string) => void
  onStop: () => void
}) {
  const { t, locale } = useT()
  const isRunning = project.status === 'running'
  const retainedSources = [
    gitInfo && gitError && t('project.detail.tabs.git'),
    deps && depsError && t('project.detail.tabs.dependencies'),
  ].filter(Boolean)
  const totalDeps = deps ? deps.dependencies.length + deps.devDependencies.length : 0
  const dependenciesValue = deps
    ? totalDeps > 0 ? String(totalDeps) : t('project.detail.none')
    : depsError
      ? t('project.detail.readFailed')
      : depsLoading || !depsResolved ? t('dashboard.status.loading') : t('project.detail.none')
  const typeLabel = PROJECT_TYPE_LABELS[project.projectType] || project.projectType
  const statusLabel = isRunning
    ? t('project.detail.status.running')
    : project.status === 'error'
      ? t('project.detail.status.error')
      : t('project.detail.status.stopped')

  return (
    <div
      className="flex flex-col"
      style={{ gap: 'var(--space-section-gap)' }}
    >
      {/* Quick Action */}
      <div className="flex items-center" style={{ gap: 'var(--card-gap)' }}>
        {isRunning ? (
          <button onClick={onStop} className="flex items-center gap-2 px-4 py-2 bg-error/10 text-error hover:bg-error/20 transition-colors text-sm font-medium radius-sm whitespace-nowrap">
            <StopIcon size={14} />
            {t('project.detail.stopProject')}
          </button>
        ) : (
          <button onClick={() => onStart(project.defaultScript)} className="flex items-center gap-2 px-4 py-2 bg-success/10 text-success hover:bg-success/20 transition-colors text-sm font-medium radius-sm whitespace-nowrap">
            <PlayIcon size={14} />
            <span className="truncate max-w-[16ch]">
              {String(i18n.t('project.detail.startScript', { lng: locale, script: project.defaultScript }))}
            </span>
          </button>
        )}
      </div>

      {/* Info Grid */}
      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(11rem, 1fr))', gap: 'var(--card-gap)' }}>
        {retainedSources.length > 0 && (
          <p role="status" className="col-span-full border-l-2 border-warning bg-surface-800 px-3 py-2 text-sm text-warning radius-sm">
            {retainedSources.join(' / ')} · {t('monitor.process.detail.drawer.environment.retainedSnapshot')}
          </p>
        )}
        <InfoCell label={t('project.detail.labels.projectType')} value={typeLabel} />
        <InfoCell label={t('project.detail.labels.status')} value={statusLabel} />
        {(gitInfo || gitError) && (
          <InfoCell label={t('project.detail.labels.gitBranch')} value={gitInfo?.branch ?? t('project.detail.readFailed')} error={gitError} />
        )}
        {gitInfo && <InfoCell label={t('project.detail.labels.uncommitted')} value={String(gitInfo.uncommittedCount)} error={gitError} />}
        <InfoCell label={t('project.detail.labels.dependencies')} value={dependenciesValue} error={depsError} />
        {deps && <InfoCell label={t('project.detail.labels.lockfile')} value={deps.lockfileType === 'none' ? t('project.detail.none') : deps.lockfileType} error={depsError} />}
        {project.port && <InfoCell label={t('project.detail.labels.port')} value={`:${project.port}`} />}
        <InfoCell label={t('project.detail.labels.scripts')} value={String(project.scripts.length)} />
      </div>

      {/* Path */}
      <div className="bg-surface-800 p-3 border-l-2 border-surface-600 radius-sm">
        <div className="text-[10px] text-text-muted uppercase tracking-wider mb-1">{t('project.detail.labels.path')}</div>
        <div className="text-xs text-text-secondary font-mono break-all">{project.path}</div>
      </div>

      {/* Tags */}
      {project.tags.length > 0 && (
        <div>
          <div className="text-[10px] text-text-muted uppercase tracking-wider mb-2">{t('project.detail.labels.tags')}</div>
          <div className="flex flex-wrap gap-1.5">
            {project.tags.map(tag => (
              <span key={tag} className="tag tag-default">{tag}</span>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

function InfoCell({ label, value, error }: { label: string; value: string; error?: string | null }) {
  return (
    <div
      data-state={error ? 'degraded' : undefined}
      data-reason={error ?? undefined}
      className={`bg-surface-800 border-l-2 min-w-0 radius-sm ${error ? 'border-warning' : 'border-surface-600'}`}
      style={{ padding: 'var(--space-card-padding)' }}
    >
      <div className="text-[10px] text-text-muted uppercase tracking-wider">{label}</div>
      <div className="text-sm text-text-primary font-medium mt-0.5 truncate" title={value}>{value}</div>
    </div>
  )
}

function ScriptsTab({ project, onStart, onStop }: {
  project: Project
  onStart: (script: string) => void
  onStop: () => void
}) {
  const { t, locale } = useT()
  const isRunning = project.status === 'running'

  return (
    <div className="space-y-3">
      <div className="text-xs text-text-muted mb-2">
        {String(i18n.t('project.detail.scripts.count', { lng: locale, count: project.scripts.length }))}
        {isRunning && <span className="text-success ml-2">{t('project.detail.scripts.currentlyRunning')}</span>}
      </div>

      {project.scripts.map(script => {
        const isDefault = script === project.defaultScript
        return (
          <div key={script} className="flex items-center justify-between bg-surface-800 p-3 border-l-2 border-surface-600 hover:border-accent/50 transition-colors radius-sm">
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-sm font-mono text-text-primary truncate">{script}</span>
              {isDefault && (
                <span className="text-[10px] px-1.5 py-0.5 bg-accent/10 text-accent border-l-2 border-accent radius-sm whitespace-nowrap flex-shrink-0">
                  {t('project.detail.scripts.default')}
                </span>
              )}
            </div>
            {isRunning ? (
              <button
                onClick={onStop}
                className="flex items-center gap-1 px-3 py-1 text-xs text-error hover:bg-error/10 transition-colors radius-sm whitespace-nowrap flex-shrink-0"
              >
                <StopIcon size={12} />
                {t('project.detail.scripts.stop')}
              </button>
            ) : (
              <button
                onClick={() => onStart(script)}
                className="flex items-center gap-1 px-3 py-1 text-xs text-success hover:bg-success/10 transition-colors radius-sm whitespace-nowrap flex-shrink-0"
              >
                <PlayIcon size={12} />
                {t('project.detail.scripts.run')}
              </button>
            )}
          </div>
        )
      })}

    </div>
  )
}

function ProjectReadHeader({ kind, hasSnapshot, loading, error, onRefresh, children }: {
  kind: 'git' | 'dependencies'
  hasSnapshot: boolean
  loading: boolean
  error: string | null
  onRefresh: () => void
  children: ReactNode
}) {
  const { t } = useT()
  const refreshButtonRef = useRef<HTMLButtonElement>(null)
  const summaryRef = useRef<HTMLElement | null>(null)
  const diagnosticHadFocus = useRef(false)
  const wasLoading = useRef(false)
  const bindDiagnostic = useCallback((node: HTMLElement | null) => {
    const previous = summaryRef.current
    if (node === null && previous !== null) {
      // The layout effect runs after removing the summary has already dropped focus.
      const doc = previous.ownerDocument
      diagnosticHadFocus.current = doc.hasFocus() && doc.activeElement === previous
    }
    summaryRef.current = node
  }, [])

  useLayoutEffect(() => {
    const recovered = wasLoading.current && !loading && error === null
    wasLoading.current = loading
    const restore = diagnosticHadFocus.current
    diagnosticHadFocus.current = false

    const button = refreshButtonRef.current
    if (!recovered || !restore || !button) return
    const doc = button.ownerDocument
    if (doc.hasFocus() && doc.activeElement === doc.body) button.focus({ preventScroll: true })
  }, [error, loading])

  const action = t(error ? 'initialization.retry' : 'project.detail.refresh')
  const actionLabel = `${action} · ${t(`project.detail.tabs.${kind}`)}`
  const statusClass = error
    ? 'border-l-2 border-warning bg-surface-800 px-3 py-2 text-sm text-warning radius-sm'
    : loading && !hasSnapshot ? 'py-1 text-sm text-text-muted' : 'sr-only'

  return (
    <div className="flex items-start gap-3">
      <div className="min-w-0 flex-1">
        <div
          data-testid={error ? `project-${kind}-degraded` : undefined}
          data-state={error ? 'degraded' : undefined}
          data-reason={error ?? undefined}
          className={statusClass}
        >
          <p role="status">
            {error && t(hasSnapshot ? 'monitor.process.detail.drawer.environment.retainedSnapshot' : 'project.detail.readFailed')}
            {loading && <span className={error ? 'sr-only' : undefined}>{t(`project.detail.${kind}.loading`)}</span>}
          </p>
          {error && (
            <details className="mt-1 text-xs text-text-secondary">
              <summary ref={bindDiagnostic} className="w-fit cursor-pointer underline underline-offset-2">{t('cmdk.categories.diagnostics')}</summary>
              <code className="block break-all">{error}</code>
            </details>
          )}
        </div>
        <div className={error && hasSnapshot ? 'mt-3' : undefined}>{children}</div>
      </div>
      <button
        ref={refreshButtonRef}
        type="button"
        data-testid={`project-${kind}-refresh`}
        aria-label={actionLabel}
        title={actionLabel}
        aria-disabled={loading}
        aria-busy={loading}
        onClick={() => { if (!loading) onRefresh() }}
        className={`btn-icon shrink-0 gap-1.5 whitespace-nowrap text-xs ${loading ? 'bg-surface-700 ring-2 ring-inset ring-text-primary' : ''}`}
      >
        <RefreshIcon size={14} className={loading ? 'animate-spin motion-reduce:animate-none' : undefined} />
        {error && <span>{action}</span>}
      </button>
    </div>
  )
}

function DependenciesTab({ deps, loading, error, onRefresh }: {
  deps: ProjectDependencies | null
  loading: boolean
  error: string | null
  onRefresh: () => void
}) {
  const { t, locale } = useT()
  const [search, setSearch] = useState('')
  const [showDev, setShowDev] = useState(false)

  const items = showDev ? deps?.devDependencies : deps?.dependencies
  const filtered = search
    ? items?.filter(d => d.name.toLowerCase().includes(search.toLowerCase()))
    : items

  return (
    <div className="space-y-3 h-full flex flex-col">
      <ProjectReadHeader kind="dependencies" hasSnapshot={deps !== null} loading={loading} error={error} onRefresh={onRefresh}>
        {deps ? (
          <div className="flex min-h-8 items-center gap-3">
            <button
              type="button"
              aria-pressed={!showDev}
              onClick={() => setShowDev(false)}
              className={`text-xs px-2 py-1 transition-colors radius-sm whitespace-nowrap ${!showDev ? 'text-accent bg-accent/10' : 'text-text-muted hover:text-text-secondary'}`}
            >
              {String(i18n.t('project.detail.dependencies.runtime', { lng: locale, count: deps.dependencies.length }))}
            </button>
            <button
              type="button"
              aria-pressed={showDev}
              onClick={() => setShowDev(true)}
              className={`text-xs px-2 py-1 transition-colors radius-sm whitespace-nowrap ${showDev ? 'text-accent bg-accent/10' : 'text-text-muted hover:text-text-secondary'}`}
            >
              {String(i18n.t('project.detail.dependencies.development', { lng: locale, count: deps.devDependencies.length }))}
            </button>
          </div>
        ) : !loading && !error && (
          <div className="py-1 text-sm text-text-muted">{t('project.detail.dependencies.noPackage')}</div>
        )}
      </ProjectReadHeader>

      {deps && (
        <>
          {deps.lockfileType !== 'none' && (
            <div className="text-[10px] text-text-muted">
              {String(i18n.t('project.detail.dependencies.lockfile', { lng: locale, type: deps.lockfileType }))}
            </div>
          )}

          <div className="relative">
            <SearchIcon size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-text-muted pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t('project.detail.dependencies.search')}
              aria-label={t('project.detail.dependencies.search')}
              className="input-sm w-full !pl-9"
            />
          </div>

          <div className="space-y-1 flex-1 min-h-0 overflow-y-auto">
            {filtered?.map(dep => (
              <DepRow key={dep.name} dep={dep} />
            ))}
            {filtered?.length === 0 && (
              <div className="text-xs text-text-muted py-4 text-center">
                {search ? t('project.detail.dependencies.noMatches') : t('project.detail.dependencies.empty')}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  )
}

function DepRow({ dep }: { dep: DependencyEntry }) {
  return (
    <div className="flex items-center justify-between py-1.5 px-2 bg-surface-800/50 hover:bg-surface-800 transition-colors text-xs radius-sm">
      <span className="font-mono text-text-primary truncate flex-1 min-w-0">{dep.name}</span>
      <span className="text-text-muted font-mono ml-2 flex-shrink-0">{dep.version}</span>
    </div>
  )
}

function PortsTab({ project }: { project: Project }) {
  const { t } = useT()
  if (!project.port) {
    return <div className="text-sm text-text-muted">{t('project.detail.ports.empty')}</div>
  }

  return (
    <div className="space-y-3">
      <div className="bg-surface-800 p-3 border-l-2 border-gold radius-sm">
        <div className="flex items-center gap-2">
          <PortIcon size={16} className="text-gold" />
          <span className="text-lg font-mono font-bold text-gold">:{project.port}</span>
        </div>
        <div data-testid="project-port-runtime-availability" data-state="unavailable" role="status" className="text-xs text-text-muted mt-1">
          {t('project.detail.ports.protocolStatus')}
        </div>
      </div>
      <p className="text-xs text-text-muted">
        {t('project.detail.ports.moreDetails')}
      </p>
    </div>
  )
}

function LogsTab({ project }: { project: Project }) {
  const { t, locale } = useT()
  const { logs: projectLogs } = useLogs(project.id)
  const [logSearch, setLogSearch] = useState('')
  const logEndRef = useRef<HTMLDivElement>(null)

  // Auto-scroll to latest
  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: motionAwareScrollBehavior() })
  }, [projectLogs.length])

  const filteredLogs = logSearch
    ? projectLogs.filter(l => l.message.toLowerCase().includes(logSearch.toLowerCase()))
    : projectLogs

  return (
    <div className="space-y-3 h-full flex flex-col">
      {/* Log search */}
      <div className="relative">
        <SearchIcon size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-text-muted pointer-events-none" />
        <input
          type="text"
          value={logSearch}
          onChange={(e) => setLogSearch(e.target.value)}
          placeholder={t('project.detail.logs.search')}
          aria-label={t('project.detail.logs.search')}
          className="input-sm w-full !pl-9"
        />
      </div>

      {/* Log content */}
      <div className="flex-1 min-h-0 bg-surface-950 p-3 font-mono text-[11px] overflow-y-auto border-l-2 border-surface-600 radius-sm">
        {filteredLogs.length === 0 ? (
          <div className="text-text-muted text-center py-8">
            {projectLogs.length === 0 ? t('project.detail.logs.empty') : t('project.detail.logs.noMatches')}
          </div>
        ) : (
          filteredLogs.map((log, i) => (
            <div key={i} className={`py-0.5 ${log.type === 'stderr' ? 'text-error' : 'text-text-secondary'}`}>
              <span className="text-text-muted mr-2">
                {new Date(log.timestamp).toLocaleTimeString(locale)}
              </span>
              {log.message}
            </div>
          ))
        )}
        <div ref={logEndRef} />
      </div>
    </div>
  )
}

function GitTab({ gitInfo, loading, error, onRefresh }: {
  gitInfo: GitInfo | null
  loading: boolean
  error: string | null
  onRefresh: () => void
}) {
  const { t, locale } = useT()

  return (
    <div className="space-y-4">
      <ProjectReadHeader kind="git" hasSnapshot={gitInfo !== null} loading={loading} error={error} onRefresh={onRefresh}>
        {gitInfo ? (
          <div className="flex min-h-8 items-center gap-2">
            <GitBranchIcon size={16} className="text-accent" />
            <span className="text-sm font-medium text-text-primary">{gitInfo.branch}</span>
          </div>
        ) : !loading && !error && (
          <div className="py-1 text-sm text-text-muted">{t('project.detail.git.unavailable')}</div>
        )}
      </ProjectReadHeader>

      {gitInfo && (
        <>
          <div className="grid grid-cols-3 gap-3">
            <InfoCell label={t('project.detail.labels.uncommitted')} value={String(gitInfo.uncommittedCount)} />
            {gitInfo.aheadBehindAvailable === false ? (
              <div className="col-span-2">
                <InfoCell label={t('updates.versions.upstream')} value={t('common.noData')} />
              </div>
            ) : (
              <>
                <InfoCell label={t('project.detail.git.ahead')} value={String(gitInfo.aheadBehind.ahead)} />
                <InfoCell label={t('project.detail.git.behind')} value={String(gitInfo.aheadBehind.behind)} />
              </>
            )}
          </div>

          <div>
            <div className="text-[10px] text-text-muted uppercase tracking-wider mb-2">
              {String(i18n.t('project.detail.git.recentCommits', { lng: locale, count: gitInfo.recentCommits.length }))}
            </div>
            <div className="space-y-1">
              {gitInfo.recentCommits.map((commit, i) => (
                <div key={i} className="flex items-start gap-2 py-1.5 px-2 bg-surface-800/50 hover:bg-surface-800 transition-colors radius-sm">
                  <span className="text-[10px] font-mono text-accent flex-shrink-0 mt-0.5">{commit.hash}</span>
                  <div className="min-w-0 flex-1">
                    <div className="text-xs text-text-primary truncate">{commit.message}</div>
                    <div className="text-[10px] text-text-muted flex items-center gap-2 mt-0.5">
                      <span>{commit.author}</span>
                      <ClockIcon size={10} />
                      <span>{formatRelativeDate(commit.date, locale)}</span>
                    </div>
                  </div>
                </div>
              ))}
              {gitInfo.recentCommits.length === 0 && (
                <div className="text-xs text-text-muted py-4 text-center">{t('project.detail.git.empty')}</div>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  )
}

function ConfigTab({ project }: { project: Project }) {
  const { t, locale } = useT()
  const { showToast } = useToast()
  const updateProject = useProjectStore(s => s.updateProject)
  const [defaultScript, setDefaultScript] = useState(project.defaultScript)
  const previousDefaultScriptRef = useRef(project.defaultScript)
  const [availableGroups, setAvailableGroups] = useState<string[]>([])
  const [selectedGroup, setSelectedGroup] = useState<string>(project.group ?? '')
  const [savingGroup, setSavingGroup] = useState(false)

  useEffect(() => {
    const previous = previousDefaultScriptRef.current
    setDefaultScript(current => (
      current === previous || !project.scripts.includes(current) ? project.defaultScript : current
    ))
    previousDefaultScriptRef.current = project.defaultScript
  }, [project.defaultScript, project.scripts])

  useEffect(() => {
    setSelectedGroup(project.group ?? '')
  }, [project.group])

  useEffect(() => {
    if (!isElectron || !window.devhub.groups) return
    let active = true
    window.devhub.groups.list()
      .then(list => { if (active) setAvailableGroups(list) })
      .catch(() => { if (active) setAvailableGroups([]) })
    return () => { active = false }
  }, [])

  const handleSaveDefaultScript = async () => {
    if (!isElectron) return
    try {
      const updated = await window.devhub.projects.update(project.id, { defaultScript })
      if (updated) commitProjectMutation(() => updateProject(project.id, updated))
      showToast('success', t('project.detail.config.defaultScriptUpdated'))
    } catch {
      showToast('error', t('project.detail.config.updateFailed'))
    }
  }

  const handleSaveGroup = async () => {
    if (!isElectron) return
    const nextGroup = selectedGroup === '' ? undefined : selectedGroup
    setSavingGroup(true)
    try {
      const updated = await window.devhub.projects.update(project.id, { group: nextGroup })
      if (updated) commitProjectMutation(() => updateProject(project.id, updated))
      showToast(
        'success',
        nextGroup
          ? String(i18n.t('project.detail.config.groupAssigned', { lng: locale, group: nextGroup }))
          : t('project.detail.config.groupRemoved'),
      )
    } catch {
      showToast('error', t('project.detail.config.groupUpdateFailed'))
    } finally {
      setSavingGroup(false)
    }
  }

  const groupDirty = selectedGroup !== (project.group ?? '')

  return (
    <div className="space-y-4">
      {/* Default Script */}
      <div>
        <div className="text-[10px] text-text-muted uppercase tracking-wider mb-2">{t('project.detail.config.defaultScript')}</div>
        <div className="flex items-center gap-2">
          <select
            value={defaultScript}
            onChange={(e) => setDefaultScript(e.target.value)}
            className="input-sm flex-1 bg-surface-800"
          >
            {project.scripts.map(s => (
              <option key={s} value={s}>{s}</option>
            ))}
          </select>
          <button
            onClick={handleSaveDefaultScript}
            disabled={defaultScript === project.defaultScript}
            className="px-3 py-1 text-xs bg-accent/10 text-accent hover:bg-accent/20 disabled:opacity-30 transition-colors radius-sm whitespace-nowrap flex-shrink-0"
          >
            {t('project.detail.config.save')}
          </button>
        </div>
      </div>

      {/* Group */}
      <div>
        <div className="text-[10px] text-text-muted uppercase tracking-wider mb-2 flex items-center gap-1.5">
          <GroupIcon size={10} />
          {t('project.detail.config.group')}
        </div>
        <div className="flex items-center gap-2">
          <select
            value={selectedGroup}
            onChange={(e) => setSelectedGroup(e.target.value)}
            className="input-sm flex-1 bg-surface-800"
            data-testid="project-detail-group-select"
          >
            <option value="">{t('project.detail.none')}</option>
            {availableGroups.map(g => (
              <option key={g} value={g}>{g}</option>
            ))}
            {project.group && !availableGroups.includes(project.group) && (
              <option value={project.group}>{project.group}</option>
            )}
          </select>
          <button
            onClick={handleSaveGroup}
            disabled={!groupDirty || savingGroup}
            className="px-3 py-1 text-xs bg-accent/10 text-accent hover:bg-accent/20 disabled:opacity-30 transition-colors radius-sm whitespace-nowrap flex-shrink-0"
            data-testid="project-detail-group-save"
          >
            {savingGroup ? t('project.detail.config.saving') : t('project.detail.config.save')}
          </button>
        </div>
        {availableGroups.length === 0 && (
          <p className="text-[10px] text-text-muted mt-1">{t('project.detail.config.noGroups')}</p>
        )}
      </div>

      {/* Tags */}
      <div>
        <div className="text-[10px] text-text-muted uppercase tracking-wider mb-2">{t('project.detail.labels.tags')}</div>
        <div className="flex flex-wrap gap-1.5">
          {project.tags.length > 0 ? project.tags.map(tag => (
            <span key={tag} className="tag tag-default flex items-center gap-1">
              <TagIcon size={10} />
              {tag}
            </span>
          )) : (
            <span className="text-xs text-text-muted">{t('project.detail.config.noTags')}</span>
          )}
        </div>
      </div>

      {/* Project Info */}
      <div className="bg-surface-800 p-3 border-l-2 border-surface-600 radius-sm">
        <div className="text-[10px] text-text-muted uppercase tracking-wider mb-2">{t('project.detail.config.info')}</div>
        <div className="space-y-1 text-xs">
          <div className="flex justify-between">
            <span className="text-text-muted">{t('project.detail.config.created')}</span>
            <span className="text-text-secondary">{new Date(project.createdAt).toLocaleString(locale)}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-text-muted">{t('project.detail.config.updated')}</span>
            <span className="text-text-secondary">{new Date(project.updatedAt).toLocaleString(locale)}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-text-muted">{t('project.detail.config.id')}</span>
            <span className="text-text-secondary font-mono">{project.id.substring(0, 8)}</span>
          </div>
        </div>
      </div>
    </div>
  )
}

// ============ Utility ============

function formatRelativeDate(dateStr: string, locale: string): string {
  try {
    const date = new Date(dateStr)
    const now = new Date()
    const diffMs = now.getTime() - date.getTime()
    const diffMin = Math.floor(diffMs / 60000)
    const diffHour = Math.floor(diffMin / 60)
    const diffDay = Math.floor(diffHour / 24)

    if (diffMin < 1) return String(i18n.t('project.detail.git.justNow', { lng: locale }))
    if (diffMin < 60) return String(i18n.t('project.detail.git.minutesAgo', { lng: locale, count: diffMin }))
    if (diffHour < 24) return String(i18n.t('project.detail.git.hoursAgo', { lng: locale, count: diffHour }))
    if (diffDay < 30) return String(i18n.t('project.detail.git.daysAgo', { lng: locale, count: diffDay }))
    return date.toLocaleDateString(locale)
  } catch {
    return dateStr
  }
}
