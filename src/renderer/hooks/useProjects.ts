import { useEffect, useCallback, useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useProjectStore } from '../stores/projectStore'
import type { Project, ProjectWatcherEvent } from '@shared/types'

const isElectron = typeof window !== 'undefined' && window.devhub !== undefined
const pendingProjectOperations = new Set<string>()
let projectRuntimeOwners = 0
let projectRefreshInFlight: Promise<void> | null = null
let projectRefreshRerunRequested = false
let projectRefreshIntentRevision = 0
let projectRefreshFeedbackTimer: ReturnType<typeof setTimeout> | null = null
let projectWatcherStartInFlight: Promise<void> | null = null
let projectWatcherStarted = false
let projectWatcherUnavailable = false
const unavailableProjectConfigs = new Set<string>()
const MIN_REFRESH_FEEDBACK_MS = 320
const UPDATED_FEEDBACK_MS = 480

function startProjectRefreshFeedback(): number {
  if (projectRefreshFeedbackTimer) {
    clearTimeout(projectRefreshFeedbackTimer)
    projectRefreshFeedbackTimer = null
  }
  useProjectStore.getState().setProjectRefreshState('refreshing')
  return performance.now()
}

function finishProjectRefreshFeedback(intentRevision: number, startedAt: number): void {
  const activeWatcherFailure = (): 'project-config-unavailable' | 'project-watcher-unavailable' | null => (
    projectWatcherUnavailable
      ? 'project-watcher-unavailable'
      : unavailableProjectConfigs.size > 0
        ? 'project-config-unavailable'
        : null
  )
  const publishReady = () => {
    projectRefreshFeedbackTimer = null
    if (projectRuntimeOwners === 0 || intentRevision !== projectRefreshIntentRevision) return
    const watcherFailure = activeWatcherFailure()
    if (watcherFailure) {
      useProjectStore.getState().setProjectRefreshState('degraded', watcherFailure)
      return
    }
    useProjectStore.getState().setProjectRefreshState('ready')
  }
  const publishUpdated = () => {
    projectRefreshFeedbackTimer = null
    if (projectRuntimeOwners === 0 || intentRevision !== projectRefreshIntentRevision) return
    const watcherFailure = activeWatcherFailure()
    if (watcherFailure) {
      useProjectStore.getState().setProjectRefreshState('degraded', watcherFailure)
      return
    }
    useProjectStore.getState().setProjectRefreshState('updated')
    projectRefreshFeedbackTimer = setTimeout(publishReady, UPDATED_FEEDBACK_MS)
  }
  const remaining = MIN_REFRESH_FEEDBACK_MS - (performance.now() - startedAt)
  if (remaining <= 0) publishUpdated()
  else projectRefreshFeedbackTimer = setTimeout(publishUpdated, remaining)
}

function activeProjectWatcherFailure(): 'project-config-unavailable' | 'project-watcher-unavailable' | null {
  if (projectWatcherUnavailable) return 'project-watcher-unavailable'
  return unavailableProjectConfigs.size > 0 ? 'project-config-unavailable' : null
}

function publishProjectWatcherDegraded(
  error: 'project-config-unavailable' | 'project-watcher-unavailable',
  dirPath?: string
): void {
  if (error === 'project-watcher-unavailable') projectWatcherUnavailable = true
  else if (dirPath) unavailableProjectConfigs.add(dirPath.toLocaleLowerCase())
  if (projectRefreshFeedbackTimer) {
    clearTimeout(projectRefreshFeedbackTimer)
    projectRefreshFeedbackTimer = null
  }
  if (projectRuntimeOwners > 0) useProjectStore.getState().setProjectRefreshState('degraded', error)
}

function applyProjectWatcherAvailability(events: ProjectWatcherEvent[]): {
  failures: ProjectWatcherEvent[]
  hasAppliedChange: boolean
} {
  const failures = events.filter(event => event.unavailableReason)
  for (const event of events) {
    const key = event.dirPath.toLocaleLowerCase()
    if (event.unavailableReason === 'project-watcher-unavailable') {
      projectWatcherStarted = false
      projectWatcherUnavailable = true
    } else if (event.unavailableReason === 'project-config-unavailable') {
      unavailableProjectConfigs.add(key)
    } else {
      unavailableProjectConfigs.delete(key)
    }
  }
  return { failures, hasAppliedChange: failures.length < events.length }
}

export function commitProjectMutation(commit: () => void): void {
  if (projectRefreshInFlight) {
    projectRefreshIntentRevision += 1
    projectRefreshRerunRequested = true
    if (projectRefreshFeedbackTimer) {
      clearTimeout(projectRefreshFeedbackTimer)
      projectRefreshFeedbackTimer = null
    }
    if (projectRuntimeOwners > 0) {
      useProjectStore.getState().setProjectRefreshState('refreshing')
    }
  }
  commit()
}

function requestProjectRefresh(rerunIfBusy: boolean): Promise<void> {
  if (!isElectron || projectRuntimeOwners === 0) return Promise.resolve()
  if (projectRefreshInFlight) {
    if (rerunIfBusy) {
      projectRefreshIntentRevision += 1
      projectRefreshRerunRequested = true
      startProjectRefreshFeedback()
    }
    return projectRefreshInFlight
  }

  projectRefreshIntentRevision += 1
  startProjectRefreshFeedback()
  const run = async () => {
    do {
      projectRefreshRerunRequested = false
      const intentRevision = projectRefreshIntentRevision
      const feedbackStartedAt = performance.now()
      try {
        const projects = await window.devhub.projects.list()
        if (projectRuntimeOwners === 0) return
        if (intentRevision !== projectRefreshIntentRevision) {
          projectRefreshRerunRequested = true
          continue
        }
        useProjectStore.getState().setProjects(projects)
        const registeredPaths = new Set(projects.map(project => project.path.toLocaleLowerCase()))
        for (const failedPath of unavailableProjectConfigs) {
          if (!registeredPaths.has(failedPath)) unavailableProjectConfigs.delete(failedPath)
        }
        finishProjectRefreshFeedback(intentRevision, feedbackStartedAt)
      } catch {
        if (projectRuntimeOwners === 0) return
        if (intentRevision !== projectRefreshIntentRevision) {
          projectRefreshRerunRequested = true
          continue
        }
        useProjectStore.getState().setProjectRefreshState('degraded', 'project-refresh-failed')
        console.warn('Failed to refresh projects')
      }
    } while (projectRuntimeOwners > 0 && projectRefreshRerunRequested)
  }

  projectRefreshInFlight = run().finally(() => {
    projectRefreshInFlight = null
  })
  return projectRefreshInFlight
}

function ensureProjectWatcherStarted(): Promise<void> {
  if (!isElectron || projectWatcherStarted) return Promise.resolve()
  if (projectWatcherStartInFlight) return projectWatcherStartInFlight
  const watcher = window.devhub.projects.watcher
  if (!watcher?.start) return Promise.resolve()

  const start = (async () => {
    let active = false
    try {
      const status = await watcher.status?.()
      active = status?.running === true || status?.idle === true
    } catch {
      // start() is idempotent and remains the authoritative recovery path.
    }
    if (!active) {
      const result = await watcher.start()
      if (!result.running && !result.idle) throw new Error('project watcher did not start')
    }
    projectWatcherStarted = true
    projectWatcherUnavailable = false
  })()
  const tracked = start.finally(() => {
    if (projectWatcherStartInFlight === tracked) projectWatcherStartInFlight = null
  })
  projectWatcherStartInFlight = tracked
  return tracked
}

async function requestProjectRuntimeRefresh(
  rerunIfBusy: boolean,
  revalidateConfigFailures = false
): Promise<void> {
  if (!isElectron || projectRuntimeOwners === 0) return
  let watcherFailed = false
  try {
    await ensureProjectWatcherStarted()
  } catch {
    watcherFailed = true
    console.warn('Failed to start project watcher')
  }
  if (revalidateConfigFailures && unavailableProjectConfigs.size > 0) {
    startProjectRefreshFeedback()
    try {
      const events = await window.devhub.projects.watcher?.revalidate?.()
      if (events) applyProjectWatcherAvailability(events)
    } catch {
      publishProjectWatcherDegraded('project-watcher-unavailable')
    }
  }
  await requestProjectRefresh(rerunIfBusy)
  if (projectRuntimeOwners === 0) return
  const watcherFailure = activeProjectWatcherFailure()
  if (!watcherFailed && watcherFailure) {
    useProjectStore.getState().setProjectRefreshState('degraded', watcherFailure)
    return
  }
  if (!watcherFailed) return
  if (projectRefreshFeedbackTimer) {
    clearTimeout(projectRefreshFeedbackTimer)
    projectRefreshFeedbackTimer = null
  }
  useProjectStore.getState().setProjectRefreshState('degraded', 'project-watcher-start-failed')
}

export function refreshProjects(): Promise<void> {
  return requestProjectRuntimeRefresh(true, true)
}

export function useProjectRuntime(): void {
  useEffect(() => {
    if (!isElectron) return undefined
    projectRuntimeOwners += 1

    const unsubscribeStatus = window.devhub.process.onStatusChange?.(({ projectId, status, pid }) => {
      commitProjectMutation(() => {
        useProjectStore.getState().updateProject(projectId, {
          status: status as Project['status'],
          pid: status === 'running' ? pid : undefined,
        })
      })
    })
    const unsubscribeWatcher = window.devhub.projects.watcher?.onDetected?.((events) => {
      if (events.length === 0) return
      const { failures, hasAppliedChange } = applyProjectWatcherAvailability(events)
      if (!hasAppliedChange) {
        const failure = activeProjectWatcherFailure()
        if (failure) publishProjectWatcherDegraded(failure, failures[0]?.dirPath)
        return
      }
      console.warn(`[ProjectWatcher] Detected ${events.length} change(s), refreshing project list`)
      void requestProjectRefresh(true).finally(() => {
        const failure = activeProjectWatcherFailure()
        if (failure) useProjectStore.getState().setProjectRefreshState('degraded', failure)
      })
    })
    void requestProjectRuntimeRefresh(false)

    return () => {
      projectRuntimeOwners = Math.max(0, projectRuntimeOwners - 1)
      if (projectRuntimeOwners === 0) {
        projectRefreshIntentRevision += 1
        projectRefreshRerunRequested = false
        if (projectRefreshFeedbackTimer) {
          clearTimeout(projectRefreshFeedbackTimer)
          projectRefreshFeedbackTimer = null
        }
      }
      unsubscribeStatus?.()
      unsubscribeWatcher?.()
    }
  }, [])
}

export function useProjects() {
  const {
    projects,
    selectedProjectId,
    refreshState,
    refreshError,
    addProject,
    updateProject,
    removeProject,
    selectProject
  } = useProjectStore(
    useShallow(s => ({
      projects: s.projects,
      selectedProjectId: s.selectedProjectId,
      refreshState: s.refreshState,
      refreshError: s.refreshError,
      addProject: s.addProject,
      updateProject: s.updateProject,
      removeProject: s.removeProject,
      selectProject: s.selectProject
    }))
  )

  const filter = useProjectStore((s) => s.filter)

  const handleAddProject = useCallback(async (path: string) => {
    if (!isElectron) return null
    const project = await window.devhub.projects.add(path)
    commitProjectMutation(() => addProject(project))
    return project
  }, [addProject])

  const handleRemoveProject = useCallback(async (id: string) => {
    if (!isElectron) return
    const removedPath = useProjectStore.getState().projects.find(project => project.id === id)?.path.toLocaleLowerCase()
    await window.devhub.projects.remove(id)
    commitProjectMutation(() => {
      removeProject(id)
      if (
        removedPath
        && unavailableProjectConfigs.delete(removedPath)
        && !activeProjectWatcherFailure()
        && useProjectStore.getState().refreshError === 'project-config-unavailable'
      ) {
        useProjectStore.getState().setProjectRefreshState('ready')
      }
    })
  }, [removeProject])

  const handleUpdateProject = useCallback(async (id: string, updates: Partial<Project>) => {
    if (!isElectron) return null
    const updated = await window.devhub.projects.update(id, updates)
    if (updated) {
      commitProjectMutation(() => updateProject(id, updated))
    }
    return updated
  }, [updateProject])

  const handleStartProject = useCallback(async (id: string, script: string) => {
    if (!isElectron) return

    // 防止重复操作
    if (pendingProjectOperations.has(id)) {
      console.warn(`Operation already in progress for project: ${id}`)
      return
    }

    pendingProjectOperations.add(id)
    commitProjectMutation(() => updateProject(id, { status: 'running' }))

    try {
      await window.devhub.process.start(id, script)
      commitProjectMutation(() => updateProject(id, { status: 'running' }))
    } catch (error) {
      commitProjectMutation(() => updateProject(id, { status: 'error' }))
      throw error
    } finally {
      pendingProjectOperations.delete(id)
    }
  }, [updateProject])

  const handleStopProject = useCallback(async (id: string) => {
    if (!isElectron) return

    // 防止重复操作
    if (pendingProjectOperations.has(id)) {
      console.warn(`Operation already in progress for project: ${id}`)
      return
    }

    pendingProjectOperations.add(id)

    try {
      await window.devhub.process.stop(id)
      commitProjectMutation(() => updateProject(id, { status: 'stopped' }))
    } finally {
      pendingProjectOperations.delete(id)
    }
  }, [updateProject])

  // 批量启动分组内的所有项目
  const handleStartGroup = useCallback(async (group: string) => {
    if (!isElectron) return

    const currentProjects = useProjectStore.getState().projects
    const groupProjects = currentProjects.filter(
      p => p.group === group && p.status !== 'running'
    )

    const results = await Promise.allSettled(
      groupProjects.map(p => {
        const script = p.defaultScript || p.scripts[0]
        if (script) {
          return window.devhub.process.start(p.id, script).then(() => {
            commitProjectMutation(() => updateProject(p.id, { status: 'running' }))
          })
        }
        return Promise.resolve()
      })
    )

    return results
  }, [updateProject])

  // 批量停止分组内的所有项目
  const handleStopGroup = useCallback(async (group: string) => {
    if (!isElectron) return

    const currentProjects = useProjectStore.getState().projects
    const groupProjects = currentProjects.filter(
      p => p.group === group && p.status === 'running'
    )

    const results = await Promise.allSettled(
      groupProjects.map(p =>
        window.devhub.process.stop(p.id).then(() => {
          commitProjectMutation(() => updateProject(p.id, { status: 'stopped' }))
        })
      )
    )

    return results
  }, [updateProject])

  // 批量启动标签内的所有项目
  const handleStartByTag = useCallback(async (tag: string) => {
    if (!isElectron) return

    const currentProjects = useProjectStore.getState().projects
    const tagProjects = currentProjects.filter(
      p => p.tags.includes(tag) && p.status !== 'running'
    )

    const results = await Promise.allSettled(
      tagProjects.map(p => {
        const script = p.defaultScript || p.scripts[0]
        if (script) {
          return window.devhub.process.start(p.id, script).then(() => {
            commitProjectMutation(() => updateProject(p.id, { status: 'running' }))
          })
        }
        return Promise.resolve()
      })
    )

    return results
  }, [updateProject])

  // 批量停止标签内的所有项目
  const handleStopByTag = useCallback(async (tag: string) => {
    if (!isElectron) return

    const currentProjects = useProjectStore.getState().projects
    const tagProjects = currentProjects.filter(
      p => p.tags.includes(tag) && p.status === 'running'
    )

    const results = await Promise.allSettled(
      tagProjects.map(p =>
        window.devhub.process.stop(p.id).then(() => {
          commitProjectMutation(() => updateProject(p.id, { status: 'stopped' }))
        })
      )
    )

    return results
  }, [updateProject])

  // 获取分组/标签的运行状态统计
  const getGroupStats = useCallback((group: string) => {
    const groupProjects = projects.filter(p => p.group === group)
    const running = groupProjects.filter(p => p.status === 'running').length
    return { total: groupProjects.length, running }
  }, [projects])

  const getTagStats = useCallback((tag: string) => {
    const tagProjects = projects.filter(p => p.tags.includes(tag))
    const running = tagProjects.filter(p => p.status === 'running').length
    return { total: tagProjects.length, running }
  }, [projects])

  const selectedProject = projects.find((p) => p.id === selectedProjectId)
  const filteredProjects = useMemo(() => {
    return projects.filter((project) => {
      if (filter.tag && !project.tags.includes(filter.tag)) return false
      if (filter.group && project.group !== filter.group) return false
      if (filter.search) {
        const searchLower = filter.search.toLowerCase()
        const nameMatch = project.name.toLowerCase().includes(searchLower)
        const pathMatch = project.path.toLowerCase().includes(searchLower)
        const tagMatch = project.tags.some(t => t.toLowerCase().includes(searchLower))
        // Simple fuzzy: check if all chars of search appear in name in order
        const fuzzyMatch = (() => {
          const name = project.name.toLowerCase()
          let si = 0
          for (let i = 0; i < name.length && si < searchLower.length; i++) {
            if (name[i] === searchLower[si]) si++
          }
          return si === searchLower.length
        })()
        if (!nameMatch && !pathMatch && !tagMatch && !fuzzyMatch) {
          return false
        }
      }
      return true
    })
  }, [projects, filter])

  return {
    projects,
    filteredProjects,
    selectedProject,
    selectedProjectId,
    refreshState,
    refreshError,
    refreshProjects,
    selectProject,
    addProject: handleAddProject,
    removeProject: handleRemoveProject,
    updateProject: handleUpdateProject,
    startProject: handleStartProject,
    stopProject: handleStopProject,
    startGroup: handleStartGroup,
    stopGroup: handleStopGroup,
    startByTag: handleStartByTag,
    stopByTag: handleStopByTag,
    getGroupStats,
    getTagStats
  }
}
