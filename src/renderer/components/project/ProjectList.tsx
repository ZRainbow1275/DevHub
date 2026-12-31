import { useState, useRef, useCallback, useMemo, useEffect } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { ProjectCard } from './ProjectCard'
import { TagManagerDialog } from './TagManagerDialog'
import { useProjects } from '../../hooks/useProjects'
import { useDebouncedCallback } from '../../hooks/useDebouncedCallback'
import { useT } from '../../hooks/useT'
import type { TranslationKey } from '../../i18n/keys'
import { useProjectStore } from '../../stores/projectStore'
import { useToast } from '../ui/Toast'
import { Project, ProjectOpenTarget, InformationDensity } from '@shared/types'
import type { ThemeDecorationConfig } from '@shared/types'
import type { ProjectSortField, ProjectSortDirection } from '@shared/types-extended'
import { PlusIcon, FolderIcon, RefreshIcon, SortIcon, ChevronUpIcon, ChevronDownIcon } from '../icons'
import { ThemeDecoration } from '../ui/ThemeDecoration'
import { SearchInput } from '../ui/SearchInput'

interface ProjectListProps {
  onAddProject: () => void
  onShowProjectDetail?: (project: Project) => void
  decorationConfig?: ThemeDecorationConfig
}

const isElectron = typeof window !== 'undefined' && window.devhub !== undefined

const SORT_OPTIONS: ProjectSortField[] = ['name', 'status', 'type', 'recentRun', 'createdAt']
const SORT_LABEL_KEYS = {
  name: 'project.list.sortName',
  status: 'project.list.sortStatus',
  type: 'project.list.sortType',
  recentRun: 'project.list.sortRecent',
  createdAt: 'project.list.sortCreated'
} as const satisfies Record<ProjectSortField, TranslationKey>

function projectRefreshFailureKeys(reason: string | null): readonly [TranslationKey, TranslationKey] | null {
  switch (reason) {
    case 'project-config-unavailable': return ['project.detail.tabs.config', 'common.failed']
    case 'project-watcher-unavailable': return ['project.list.autoScan', 'common.failed']
    case 'project-watcher-start-failed': return ['project.list.autoScan', 'project.list.startFailed']
    case 'project-refresh-failed': return ['common.refresh', 'common.failed']
    default: return null
  }
}

// Status priority for sorting (running first, then error, then stopped)
const STATUS_PRIORITY: Record<string, number> = {
  running: 0,
  error: 1,
  stopped: 2
}

// Base row heights authored against a 16px root font-size. These are scaled by
// the runtime root font-size ratio (see readRootFontScale) so virtual rows keep
// pace with the user's font-size / zoom and cards are not clipped between rows.
const PROJECT_ROW_HEIGHT_BY_DENSITY: Record<InformationDensity, number> = {
  compact: 104,
  standard: 144,
  comfortable: 168
}

const BASE_ROOT_FONT_SIZE = 16

function readRootFontScale(): number {
  if (typeof document === 'undefined' || typeof getComputedStyle === 'undefined') {
    return 1
  }

  const rootFontSize = parseFloat(getComputedStyle(document.documentElement).fontSize)
  if (!Number.isFinite(rootFontSize) || rootFontSize <= 0) {
    return 1
  }

  return rootFontSize / BASE_ROOT_FONT_SIZE
}

function isInformationDensity(value: string | undefined): value is InformationDensity {
  return value === 'compact' || value === 'standard' || value === 'comfortable'
}

function readDocumentDensity(): InformationDensity {
  if (typeof document === 'undefined') {
    return 'standard'
  }

  const density = document.documentElement.dataset.density
  return isInformationDensity(density) ? density : 'standard'
}

const SORT_STORAGE_KEY = 'devhub:project-sort'

export function ProjectList({ onAddProject, onShowProjectDetail, decorationConfig }: ProjectListProps) {
  const {
    filteredProjects,
    selectedProjectId,
    refreshState,
    refreshError,
    refreshProjects,
    selectProject,
    startProject,
    stopProject,
    removeProject,
    updateProject
  } = useProjects()
  const { showToast } = useToast()
  const { t } = useT()
  const refreshFailureKeys = projectRefreshFailureKeys(refreshError)
  const refreshFailureText = refreshState === 'degraded'
    ? refreshFailureKeys
      ? `${t(refreshFailureKeys[0])} · ${t(refreshFailureKeys[1])}`
      : t('project.list.scanFailed')
    : undefined
  const [tagManagerProject, setTagManagerProject] = useState<Project | null>(null)
  const [showSortMenu, setShowSortMenu] = useState(false)
  const [availableGroups, setAvailableGroups] = useState<string[]>([])

  useEffect(() => {
    if (!isElectron || !window.devhub.groups) return
    let active = true
    const refresh = () => {
      window.devhub.groups.list()
        .then(list => { if (active) setAvailableGroups(list) })
        .catch(() => { if (active) setAvailableGroups([]) })
    }
    refresh()
    const interval = setInterval(refresh, 10000)
    return () => { active = false; clearInterval(interval) }
  }, [])

  // Sort state with persistence
  const [sortConfig, setSortConfig] = useState<{ field: ProjectSortField; direction: ProjectSortDirection }>(() => {
    try {
      const stored = localStorage.getItem(SORT_STORAGE_KEY)
      if (stored) {
        const parsed = JSON.parse(stored)
        if (parsed.field && parsed.direction) return parsed
      }
    } catch { /* fallback */ }
    return { field: 'name', direction: 'asc' }
  })

  // Virtual scroll container ref
  const parentRef = useRef<HTMLDivElement>(null)
  const [density, setDensity] = useState<InformationDensity>(() => readDocumentDensity())
  const [rootFontScale, setRootFontScale] = useState<number>(() => readRootFontScale())

  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return undefined

    const sync = () => {
      setDensity(readDocumentDensity())
      setRootFontScale(readRootFontScale())
    }
    sync()

    const observer = new MutationObserver(sync)
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-density', 'style', 'class']
    })

    if (typeof window !== 'undefined') {
      window.addEventListener('resize', sync)
      return () => {
        observer.disconnect()
        window.removeEventListener('resize', sync)
      }
    }

    return () => observer.disconnect()
  }, [])

  // Project statistics derived from filteredProjects.
  // Only surfaces the items HeroStats does not already cover (total / withPorts);
  // running / error counts live in HeroStats to avoid duplicate stat chips.
  const projectStats = useMemo(() => {
    const total = filteredProjects.length
    const withPorts = filteredProjects.filter(p => p.port).length
    return { total, withPorts }
  }, [filteredProjects])

  // Apply sorting to filtered projects
  const sortedProjects = useMemo(() => {
    const sorted = [...filteredProjects]
    const { field, direction } = sortConfig
    const dir = direction === 'asc' ? 1 : -1

    sorted.sort((a, b) => {
      switch (field) {
        case 'name':
          return dir * a.name.localeCompare(b.name)
        case 'status':
          return dir * ((STATUS_PRIORITY[a.status] ?? 2) - (STATUS_PRIORITY[b.status] ?? 2))
        case 'type':
          return dir * a.projectType.localeCompare(b.projectType)
        case 'recentRun':
          return dir * ((b.updatedAt || 0) - (a.updatedAt || 0))
        case 'createdAt':
          return dir * ((b.createdAt || 0) - (a.createdAt || 0))
        default:
          return 0
      }
    })

    return sorted
  }, [filteredProjects, sortConfig])

  const estimatedItemHeight = Math.round(PROJECT_ROW_HEIGHT_BY_DENSITY[density] * rootFontScale)

  // Configure virtualizer
  const virtualizer = useVirtualizer({
    count: sortedProjects.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => estimatedItemHeight,
    overscan: 5
  })

  // Recompute virtual row sizes when density or root font-size (zoom) changes so
  // cards are not clipped between fixed-height rows.
  useEffect(() => {
    virtualizer.measure()
  }, [virtualizer, estimatedItemHeight])

  const [searchValue, setSearchValue] = useState('')
  const debouncedSearch = useDebouncedCallback((value: string) => {
    useProjectStore.getState().setSearchFilter(value)
  }, 300)

  const handleSearchChange = useCallback(
    (next: string) => {
      setSearchValue(next)
      debouncedSearch(next)
    },
    [debouncedSearch]
  )

  const handleSearchClear = useCallback(() => {
    setSearchValue('')
    useProjectStore.getState().setSearchFilter('')
  }, [])

  const handleSort = useCallback((field: ProjectSortField) => {
    setSortConfig(prev => {
      const newConfig = {
        field,
        direction: (prev.field === field && prev.direction === 'asc' ? 'desc' : 'asc') as ProjectSortDirection
      }
      localStorage.setItem(SORT_STORAGE_KEY, JSON.stringify(newConfig))
      return newConfig
    })
    setShowSortMenu(false)
  }, [])

  const handleOpenFolder = async (path: string) => {
    if (isElectron) {
      try {
        await window.devhub.projects.openIn(path, 'explorer')
      } catch (error) {
        showToast('error', error instanceof Error ? error.message : t('project.list.openFolderFailed'))
      }
    }
  }

  const handleOpenProjectInTarget = async (path: string, target: ProjectOpenTarget) => {
    if (!isElectron) return

    try {
      await window.devhub.projects.openIn(path, target)
    } catch (error) {
      showToast('error', error instanceof Error ? error.message : t('project.list.openProjectFailed'))
    }
  }

  const handleCopyPath = async (path: string) => {
    try {
      await navigator.clipboard.writeText(path)
      showToast('success', t('project.list.pathCopied'))
    } catch {
      showToast('error', t('project.list.copyFailed'))
    }
  }

  const handleRemove = async (id: string, name: string) => {
    try {
      await removeProject(id)
      showToast('success', t('project.list.removed').replace('{{name}}', name))
    } catch (error) {
      showToast('error', error instanceof Error ? error.message : t('project.list.deleteFailed'))
    }
  }

  const [isDiscovering, setIsDiscovering] = useState(false)

  const handleDiscover = useCallback(async () => {
    if (!isElectron) return
    setIsDiscovering(true)
    try {
      const results = await window.devhub.projects.discover()
      if (results.length === 0) {
        showToast('info', t('project.list.noNewProjects'))
        return
      }
      let imported = 0
      for (const project of results) {
        try {
          await window.devhub.projects.add(project.path)
          imported++
        } catch {
          // Skip existing or invalid projects
        }
      }
      if (imported > 0) {
        await refreshProjects()
        showToast(
          'success',
          t('project.list.imported')
            .replace('{{imported}}', String(imported))
            .replace('{{found}}', String(results.length))
        )
      } else {
        showToast('info', t('project.list.allExisting').replace('{{count}}', String(results.length)))
      }
    } catch (error) {
      showToast('error', error instanceof Error ? error.message : t('project.list.scanFailed'))
    } finally {
      setIsDiscovering(false)
    }
  }, [refreshProjects, showToast, t])

  const handleStart = async (id: string, script: string) => {
    try {
      await startProject(id, script)
    } catch (error) {
      showToast('error', error instanceof Error ? error.message : t('project.list.startFailed'))
    }
  }

  const handleStop = async (id: string) => {
    try {
      await stopProject(id)
    } catch (error) {
      showToast('error', error instanceof Error ? error.message : t('project.list.stopFailed'))
    }
  }

  const handleSaveTags = async (projectId: string, tags: string[]) => {
    try {
      await updateProject(projectId, { tags })
      showToast('success', t('project.list.tagsUpdated'))
    } catch (error) {
      showToast('error', error instanceof Error ? error.message : t('project.list.updateTagsFailed'))
    }
  }

  const handleAssignGroup = async (projectId: string, group: string | undefined) => {
    try {
      await updateProject(projectId, { group })
      showToast(
        'success',
        group
          ? t('project.list.assigned').replace('{{group}}', group)
          : t('project.list.removedFromGroup')
      )
    } catch (error) {
      showToast('error', error instanceof Error ? error.message : t('project.list.assignFailed'))
    }
  }

  return (
    <>
      <div className="flex flex-col h-full">
        {/* Header */}
        <div className="project-list-header relative flex flex-col gap-2 border-b-2 border-surface-700 px-4 py-3">
          {/* Diagonal decoration */}
          <div className="absolute inset-0 deco-diagonal opacity-20 pointer-events-none" />

          <div className="relative z-10 flex min-w-0 items-center justify-between gap-3">
            <h2
              className="shrink-0 whitespace-nowrap py-0.5 font-bold uppercase tracking-wider text-accent"
              style={{
                fontFamily: 'var(--font-display)',
                fontSize: '1rem',
                transform: 'rotate(-4deg)',
                transformOrigin: 'left center'
              }}
            >
              {t('project.list.title')}
            </h2>
            <span className="shrink-0 radius-sm border-l-2 border-accent bg-accent/20 px-2 py-0.5 text-xs font-bold text-text-primary">
              {sortedProjects.length}
            </span>
          </div>
          <div className="relative z-10 flex w-full items-center justify-end gap-2">
            <button
              type="button"
              data-testid="project-refresh-control"
              aria-description={refreshFailureText}
              aria-disabled={refreshState === 'refreshing'}
              aria-busy={refreshState === 'refreshing'}
              onClick={() => { if (useProjectStore.getState().refreshState !== 'refreshing') void refreshProjects() }}
              className={`content-tab-transition inline-flex min-w-[5.5rem] shrink-0 items-center justify-end gap-1.5 px-2 py-1 text-[10px] ${refreshState === 'refreshing' ? 'cursor-wait text-accent' : 'text-text-muted hover:text-accent'}`}
              title={refreshFailureText ?? t('common.refresh')}
            >
              <span
                data-testid="project-refresh-icon"
                className={refreshState === 'refreshing' ? 'inline-flex animate-spin' : 'inline-flex'}
              >
                <RefreshIcon size={13} />
              </span>
              <span id="project-refresh-status" data-testid="project-refresh-status" aria-live="polite" className="whitespace-nowrap">
                {refreshState === 'refreshing'
                  ? t('dashboard.status.loading')
                  : refreshState === 'updated'
                    ? t('project.list.updated')
                  : refreshState === 'degraded'
                    ? refreshFailureText
                    : refreshState === 'ready'
                      ? t('dashboard.status.ready')
                      : t('common.refresh')}
              </span>
            </button>
            {/* Sort button */}
            <div className="relative">
              <button
                onClick={() => setShowSortMenu(!showSortMenu)}
                className="btn-icon text-text-muted hover:text-accent"
                title={t('project.list.sort')}
                aria-label={t('project.list.sort')}
              >
                <SortIcon size={18} />
              </button>
              {showSortMenu && (
                <div
                  className="absolute right-0 top-full mt-1 bg-surface-900 border-2 border-surface-600 shadow-elevated py-1.5 min-w-36 z-50 animate-fade-in radius-md"
                >
                  {SORT_OPTIONS.map(field => (
                    <button
                      key={field}
                      onClick={() => handleSort(field)}
                      className={`w-full px-4 py-2 text-left text-sm transition-all duration-150 flex items-center justify-between ${
                        sortConfig.field === field
                          ? 'text-accent bg-surface-800'
                          : 'text-text-secondary hover:bg-surface-700 hover:text-text-primary'
                      }`}
                    >
                      <span>{t(SORT_LABEL_KEYS[field])}</span>
                      {sortConfig.field === field && (
                        sortConfig.direction === 'asc'
                          ? <ChevronUpIcon size={14} />
                          : <ChevronDownIcon size={14} />
                      )}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <button
              onClick={onAddProject}
              className="btn-icon text-accent hover:bg-accent/10"
              title={t('project.list.add')}
              aria-label={t('project.list.add')}
            >
              <PlusIcon size={20} />
            </button>
          </div>
        </div>

        {/* Stats Dashboard Row */}
        {filteredProjects.length > 0 && (
          <div className="project-list-stats flex items-center px-4 py-1.5 gap-4 border-b border-surface-700/60">
            <span className="text-[11px] text-text-muted">
              {t('project.list.total').replace('{{count}}', String(projectStats.total))}
            </span>
            {projectStats.withPorts > 0 && (
              <span className="text-[11px] text-text-muted">
                {t('project.list.withPorts').replace('{{count}}', String(projectStats.withPorts))}
              </span>
            )}
          </div>
        )}

        {/* Search */}
        <div className="project-list-search px-4 py-3 border-b border-surface-700">
          <SearchInput
            value={searchValue}
            onChange={handleSearchChange}
            onClear={handleSearchClear}
            placeholder={t('project.list.search')}
            aria-label={t('project.list.search')}
          />
        </div>

        {/* Project List - Virtualized */}
        <div
          ref={parentRef}
          className="project-list-scroll flex-1 overflow-y-auto px-4 pb-4 pt-2"
          data-density={density}
          data-estimated-row-height={estimatedItemHeight}
          data-testid="project-list-scroll"
        >
          {sortedProjects.length === 0 ? (
            <div className="relative flex h-48 flex-col items-center justify-center overflow-hidden text-text-muted">
              <ThemeDecoration config={decorationConfig} position="empty-state" />
              <div className="relative z-10 w-16 h-16 bg-surface-800 flex items-center justify-center mb-4 border-l-3 border-accent radius-md">
                <FolderIcon size={32} className="text-text-muted" />
              </div>
              <p className="relative z-10 text-sm font-medium">{t('project.list.empty')}</p>
              <div className="relative z-10 flex flex-col items-center gap-2 mt-4">
                <button
                  onClick={handleDiscover}
                  disabled={isDiscovering}
                  className="flex items-center gap-2 text-sm text-accent hover:text-accent-400 font-bold uppercase tracking-wider transition-colors disabled:opacity-50"
                >
                  <RefreshIcon size={14} className={isDiscovering ? 'animate-spin' : ''} />
                  {isDiscovering ? t('project.list.scanning') : t('project.list.autoScan')}
                </button>
                <button
                  onClick={onAddProject}
                  className="text-sm text-text-secondary hover:text-text-primary transition-colors"
                >
                  {t('project.list.manualAdd')}
                </button>
              </div>
            </div>
          ) : (
            <div
              style={{
                height: `${virtualizer.getTotalSize()}px`,
                width: '100%',
                position: 'relative'
              }}
            >
              {virtualizer.getVirtualItems().map((virtualItem) => {
                const project = sortedProjects[virtualItem.index]
                return (
                  <div
                    key={project.id}
                    ref={virtualizer.measureElement}
                    data-index={virtualItem.index}
                    className="project-list-virtual-row"
                    style={{
                      position: 'absolute',
                      top: 0,
                      left: 0,
                      width: '100%',
                      transform: `translateY(${virtualItem.start}px)`
                    }}
                  >
                    <div className="project-list-row">
                      <ProjectCard
                        project={project}
                        isSelected={project.id === selectedProjectId}
                        onSelect={() => selectProject(project.id)}
                        onStart={(script) => handleStart(project.id, script)}
                        onStop={() => handleStop(project.id)}
                        onRemove={() => handleRemove(project.id, project.name)}
                        onOpenFolder={() => handleOpenFolder(project.path)}
                        onOpenIn={(target) => handleOpenProjectInTarget(project.path, target)}
                        onCopyPath={() => handleCopyPath(project.path)}
                        onManageTags={() => setTagManagerProject(project)}
                        onShowDetail={onShowProjectDetail ? () => onShowProjectDetail(project) : undefined}
                        onAssignGroup={(group) => handleAssignGroup(project.id, group)}
                        availableGroups={availableGroups}
                        decorationConfig={decorationConfig}
                      />
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>

      {/* Tag Manager Dialog */}
      {tagManagerProject && (
        <TagManagerDialog
          isOpen={true}
          onClose={() => setTagManagerProject(null)}
          projectName={tagManagerProject.name}
          currentTags={tagManagerProject.tags}
          onSave={(tags) => handleSaveTags(tagManagerProject.id, tags)}
        />
      )}
    </>
  )
}
