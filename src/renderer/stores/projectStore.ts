import { create } from 'zustand'
import type { Project, LogEntry } from '@shared/types'
import { redactLogEntry } from '@shared/utils/logRedactor'

export type ProjectRefreshState = 'idle' | 'refreshing' | 'updated' | 'ready' | 'degraded'

interface ProjectState {
  projects: Project[]
  selectedProjectId: string | null
  refreshState: ProjectRefreshState
  refreshError: string | null
  refreshRevision: number
  logs: Map<string, LogEntry[]>
  filter: {
    tag: string | null
    group: string | null
    search: string
  }

  // Actions
  setProjects: (projects: Project[]) => void
  setProjectRefreshState: (refreshState: ProjectRefreshState, refreshError?: string) => void
  addProject: (project: Project) => void
  updateProject: (id: string, updates: Partial<Project>) => void
  removeProject: (id: string) => void
  selectProject: (id: string | null) => void

  // Logs
  addLog: (entry: LogEntry) => void
  clearLogs: (projectId: string) => void

  // Filter
  setTagFilter: (tag: string | null) => void
  setGroupFilter: (group: string | null) => void
  setSearchFilter: (search: string) => void

  // Computed
  getFilteredProjects: () => Project[]
}

const MAX_LOGS_PER_PROJECT = 5000

function sameStrings(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index])
}

function sameProject(left: Project, right: Project): boolean {
  return left.id === right.id
    && left.name === right.name
    && left.path === right.path
    && sameStrings(left.scripts, right.scripts)
    && left.defaultScript === right.defaultScript
    && left.projectType === right.projectType
    && sameStrings(left.tags, right.tags)
    && left.group === right.group
    && left.status === right.status
    && left.port === right.port
    && left.pid === right.pid
    && left.createdAt === right.createdAt
    && left.updatedAt === right.updatedAt
}

export const useProjectStore = create<ProjectState>((set, get) => ({
  projects: [],
  selectedProjectId: null,
  refreshState: 'idle',
  refreshError: null,
  refreshRevision: 0,
  logs: new Map(),
  filter: {
    tag: null,
    group: null,
    search: ''
  },

  setProjects: (projects) => set((state) => {
    const previous = new Map(state.projects.map(project => [project.id, project]))
    const next = projects.map(project => {
      const current = previous.get(project.id)
      return current && sameProject(current, project) ? current : project
    })
    return next.length === state.projects.length && next.every((project, index) => project === state.projects[index])
      ? state
      : { projects: next }
  }),

  setProjectRefreshState: (refreshState, refreshError) => set((state) => ({
    refreshState,
    refreshError: refreshState === 'degraded' ? (refreshError ?? 'Project refresh failed') : null,
    refreshRevision: state.refreshRevision + 1,
  })),

  addProject: (project) =>
    set((state) => ({
      projects: [...state.projects, project]
    })),

  updateProject: (id, updates) =>
    set((state) => ({
      projects: state.projects.map((p) =>
        p.id === id ? { ...p, ...updates } : p
      )
    })),

  removeProject: (id) =>
    set((state) => {
      const logs = new Map(state.logs)
      logs.delete(id)
      return {
        projects: state.projects.filter((p) => p.id !== id),
        selectedProjectId: state.selectedProjectId === id ? null : state.selectedProjectId,
        logs
      }
    }),

  selectProject: (id) => set({ selectedProjectId: id }),

  addLog: (entry) =>
    set((state) => {
      const logs = new Map(state.logs)
      const existingLogs = logs.get(entry.projectId) || []
      const safeEntry = redactLogEntry(entry)

      // 创建新数组引用以保证不可变更新
      const newLogs = existingLogs.length >= MAX_LOGS_PER_PROJECT
        ? [...existingLogs.slice(1), safeEntry]
        : [...existingLogs, safeEntry]
      logs.set(entry.projectId, newLogs)

      return { logs }
    }),

  clearLogs: (projectId) =>
    set((state) => {
      const logs = new Map(state.logs)
      logs.delete(projectId)
      return { logs }
    }),

  setTagFilter: (tag) =>
    set((state) => ({
      filter: { ...state.filter, tag }
    })),

  setGroupFilter: (group) =>
    set((state) => ({
      filter: { ...state.filter, group }
    })),

  setSearchFilter: (search) =>
    set((state) => ({
      filter: { ...state.filter, search }
    })),

  getFilteredProjects: () => {
    const { projects, filter } = get()

    return projects.filter((project) => {
      // Tag filter
      if (filter.tag && !project.tags.includes(filter.tag)) {
        return false
      }

      // Group filter
      if (filter.group && project.group !== filter.group) {
        return false
      }

      // Search filter
      if (filter.search) {
        const searchLower = filter.search.toLowerCase()
        const nameMatch = project.name.toLowerCase().includes(searchLower)
        const pathMatch = project.path.toLowerCase().includes(searchLower)
        if (!nameMatch && !pathMatch) {
          return false
        }
      }

      return true
    })
  }
}))
