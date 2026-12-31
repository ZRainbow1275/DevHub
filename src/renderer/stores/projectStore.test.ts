import { beforeEach, describe, expect, it } from 'vitest'
import type { Project } from '@shared/types'
import { useProjectStore } from './projectStore'

const project: Project = {
  id: 'project-1',
  name: 'Project One',
  path: 'D:/projects/one',
  scripts: ['dev'],
  defaultScript: 'dev',
  projectType: 'npm',
  tags: ['local'],
  status: 'stopped',
  createdAt: 1,
  updatedAt: 2,
}

describe('projectStore log redaction', () => {
  beforeEach(() => {
    useProjectStore.setState({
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
      }
    })
  })

  it('redacts secret-shaped process output before storing renderer logs', () => {
    useProjectStore.getState().addLog({
      projectId: 'project-1',
      timestamp: 1_900_010,
      type: 'stderr',
      message: 'failed with token=tok-secret123456 and Bearer abcdefghijklmnopqrstuvwxyz'
    })

    const logs = useProjectStore.getState().logs.get('project-1') ?? []

    expect(logs).toHaveLength(1)
    expect(logs[0]?.message).toContain('token=[REDACTED]')
    expect(logs[0]?.message).toContain('Bearer [REDACTED]')
    expect(logs[0]?.message).not.toContain('tok-secret123456')
    expect(logs[0]?.message).not.toContain('abcdefghijklmnopqrstuvwxyz')
  })

  it('keeps unchanged project identities stable while replacing changed rows', () => {
    useProjectStore.getState().setProjects([project])
    const first = useProjectStore.getState().projects[0]

    useProjectStore.getState().setProjects([{ ...project, scripts: [...project.scripts], tags: [...project.tags] }])
    expect(useProjectStore.getState().projects[0]).toBe(first)

    useProjectStore.getState().setProjects([{ ...project, status: 'running' }])
    expect(useProjectStore.getState().projects[0]).not.toBe(first)
    expect(useProjectStore.getState().projects[0]?.status).toBe('running')
  })

  it('keeps refresh availability separate from trusted project rows', () => {
    useProjectStore.getState().setProjects([project])
    useProjectStore.getState().setProjectRefreshState('refreshing')
    useProjectStore.getState().setProjectRefreshState('degraded', 'provider offline')

    expect(useProjectStore.getState().projects).toEqual([project])
    expect(useProjectStore.getState()).toMatchObject({
      refreshState: 'degraded',
      refreshError: 'provider offline',
      refreshRevision: 2,
    })
  })

  it('releases retained logs when a project is removed', () => {
    useProjectStore.getState().setProjects([project])
    useProjectStore.getState().addLog({ projectId: project.id, timestamp: 10, type: 'stdout', message: 'ready' })

    useProjectStore.getState().removeProject(project.id)

    expect(useProjectStore.getState().projects).toEqual([])
    expect(useProjectStore.getState().logs.has(project.id)).toBe(false)
  })
})
