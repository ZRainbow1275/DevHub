import { act, render, screen, waitFor } from '@testing-library/react'
import { StrictMode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Project, ProjectWatcherEvent } from '@shared/types'
import { useProjectStore } from '../stores/projectStore'
import { useProjectRuntime, useProjects } from './useProjects'

const project: Project = {
  id: 'runtime-project',
  name: 'Runtime Project',
  path: 'D:/projects/runtime',
  scripts: ['dev'],
  defaultScript: 'dev',
  projectType: 'npm',
  tags: [],
  status: 'stopped',
  createdAt: 1,
  updatedAt: 1,
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((next) => { resolve = next })
  return { promise, resolve }
}

function RuntimeOwner() {
  useProjectRuntime()
  return null
}

function ProjectConsumer({ id }: { id: string }) {
  const { projects } = useProjects()
  return <span data-testid={id}>{projects.length}</span>
}

let projectActions: ReturnType<typeof useProjects> | null = null

function ProjectActions() {
  projectActions = useProjects()
  return null
}

describe('project runtime owner', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    projectActions = null
    useProjectStore.setState({
      projects: [],
      selectedProjectId: null,
      refreshState: 'idle',
      refreshError: null,
      refreshRevision: 0,
      logs: new Map(),
      filter: { tag: null, group: null, search: '' },
    })
  })

  it('starts the main watcher once across a StrictMode remount and reader consumers', async () => {
    const status = vi.fn().mockResolvedValue({ running: false })
    const start = vi.fn().mockResolvedValue({ running: false, idle: true })
    const list = vi.fn().mockResolvedValue([project])
    Object.assign(window.devhub.projects, {
      list,
      watcher: { status, start, onDetected: vi.fn(() => vi.fn()) }
    })
    window.devhub.process.onStatusChange = vi.fn(() => vi.fn())

    const view = render(
      <StrictMode>
        <RuntimeOwner />
        <ProjectConsumer id="consumer-a" />
        <ProjectConsumer id="consumer-b" />
        <ProjectConsumer id="consumer-c" />
      </StrictMode>
    )

    await waitFor(() => expect(useProjectStore.getState().projects).toEqual([project]))
    expect(status).toHaveBeenCalledTimes(1)
    expect(start).toHaveBeenCalledTimes(1)
    expect(list).toHaveBeenCalledTimes(1)
    expect(useProjectStore.getState().refreshError).toBeNull()
    view.unmount()
  })

  it('preserves trusted projects and exposes a typed watcher config failure until a valid event refreshes', async () => {
    const sibling = { ...project, id: 'sibling-project', path: 'D:/projects/sibling' }
    const list = vi.fn().mockResolvedValue([project, sibling])
    const firstRevalidation = deferred<ProjectWatcherEvent[]>()
    const failedEvent: ProjectWatcherEvent = {
      type: 'removed',
      dirPath: project.path,
      detections: [],
      unavailableReason: 'project-config-unavailable',
    }
    const revalidate = vi.fn()
      .mockImplementationOnce(() => firstRevalidation.promise)
      .mockResolvedValueOnce([{
        type: 'added',
        dirPath: project.path,
        detections: [{ projectType: 'npm', name: project.name, scripts: project.scripts }],
      } satisfies ProjectWatcherEvent])
    let onDetected: Parameters<NonNullable<typeof window.devhub.projects.watcher>['onDetected']>[0] | undefined
    Object.assign(window.devhub.projects, {
      list,
      watcher: {
        revalidate,
        onDetected: vi.fn((listener) => {
          onDetected = listener
          return vi.fn()
        })
      }
    })
    window.devhub.process.onStatusChange = vi.fn(() => vi.fn())

    const view = render(<><RuntimeOwner /><ProjectActions /></>)
    await waitFor(() => expect(useProjectStore.getState().projects).toEqual([project, sibling]))

    act(() => onDetected?.([failedEvent]))
    expect(useProjectStore.getState().projects).toEqual([project, sibling])
    expect(useProjectStore.getState().refreshState).toBe('degraded')
    expect(useProjectStore.getState().refreshError).toBe('project-config-unavailable')

    let retry!: Promise<void>
    act(() => { retry = projectActions!.refreshProjects() })
    await waitFor(() => expect(revalidate).toHaveBeenCalledTimes(1))
    expect(useProjectStore.getState().refreshState).toBe('refreshing')
    firstRevalidation.resolve([failedEvent])
    await act(async () => { await retry })
    expect(list).toHaveBeenCalledTimes(2)
    expect(useProjectStore.getState().refreshState).toBe('degraded')
    expect(useProjectStore.getState().refreshError).toBe('project-config-unavailable')
    expect(revalidate).toHaveBeenCalledTimes(1)

    act(() => onDetected?.([{
      type: 'added',
      dirPath: sibling.path,
      detections: [{ projectType: 'npm', name: sibling.name, scripts: sibling.scripts }],
    }]))
    await waitFor(() => expect(list).toHaveBeenCalledTimes(3))
    expect(useProjectStore.getState().refreshState).toBe('degraded')

    await act(async () => { await projectActions?.refreshProjects() })
    expect(revalidate).toHaveBeenCalledTimes(2)
    await waitFor(() => expect(list).toHaveBeenCalledTimes(4))
    await waitFor(() => expect(useProjectStore.getState().refreshState).not.toBe('degraded'))
    view.unmount()
  })

  it('clears a watcher runtime failure only after the owner restarts successfully', async () => {
    const list = vi.fn().mockResolvedValue([project])
    const start = vi.fn().mockResolvedValue({ running: true })
    let onDetected: Parameters<NonNullable<typeof window.devhub.projects.watcher>['onDetected']>[0] | undefined
    Object.assign(window.devhub.projects, {
      list,
      watcher: {
        status: vi.fn().mockResolvedValue({ running: false }),
        start,
        onDetected: vi.fn((listener) => {
          onDetected = listener
          return vi.fn()
        })
      }
    })
    window.devhub.process.onStatusChange = vi.fn(() => vi.fn())

    const view = render(<><RuntimeOwner /><ProjectActions /></>)
    await waitFor(() => expect(useProjectStore.getState().projects).toEqual([project]))
    act(() => onDetected?.([{
      type: 'error',
      dirPath: '',
      detections: [],
      unavailableReason: 'project-watcher-unavailable',
    }]))
    expect(useProjectStore.getState().refreshState).toBe('degraded')

    await act(async () => { await projectActions?.refreshProjects() })
    expect(start).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(useProjectStore.getState().refreshState).not.toBe('degraded'))
    view.unmount()
  })

  it('clears a project config failure when that project is removed', async () => {
    const list = vi.fn().mockResolvedValue([project])
    let onDetected: Parameters<NonNullable<typeof window.devhub.projects.watcher>['onDetected']>[0] | undefined
    Object.assign(window.devhub.projects, {
      list,
      remove: vi.fn().mockResolvedValue(true),
      watcher: {
        onDetected: vi.fn((listener) => {
          onDetected = listener
          return vi.fn()
        })
      }
    })
    window.devhub.process.onStatusChange = vi.fn(() => vi.fn())

    const view = render(<><RuntimeOwner /><ProjectActions /></>)
    await waitFor(() => expect(useProjectStore.getState().projects).toEqual([project]))
    act(() => onDetected?.([{
      type: 'removed',
      dirPath: project.path,
      detections: [],
      unavailableReason: 'project-config-unavailable',
    }]))
    expect(useProjectStore.getState().refreshState).toBe('degraded')

    await act(async () => { await projectActions?.removeProject(project.id) })

    expect(useProjectStore.getState().projects).toEqual([])
    expect(useProjectStore.getState().refreshState).toBe('ready')
    expect(useProjectStore.getState().refreshError).toBeNull()
    view.unmount()
  })

  it('rejects an older list snapshot after status and project mutations, then runs one fresh list', async () => {
    const first = deferred<Project[]>()
    const second = deferred<Project[]>()
    const added = { ...project, id: 'added-project', name: 'Added Project', path: 'D:/projects/added' }
    const list = vi.fn()
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise)
    let onStatusChange: ((event: { projectId: string; status: Project['status']; pid?: number }) => void) | undefined
    Object.assign(window.devhub.projects, {
      list,
      add: vi.fn().mockResolvedValue(added),
      remove: vi.fn().mockResolvedValue(undefined),
      update: vi.fn().mockImplementation(async (_id: string, updates: Partial<Project>) => ({ ...project, ...updates, updatedAt: 2 })),
      watcher: { onDetected: vi.fn(() => vi.fn()) },
    })
    window.devhub.process.onStatusChange = vi.fn((listener) => {
      onStatusChange = listener
      return vi.fn()
    })
    useProjectStore.setState({ projects: [project] })

    const view = render(
      <>
        <RuntimeOwner />
        <ProjectActions />
      </>,
    )
    await waitFor(() => expect(list).toHaveBeenCalledTimes(1))

    act(() => onStatusChange?.({ projectId: project.id, status: 'running', pid: 4321 }))
    expect(useProjectStore.getState().projects[0]?.status).toBe('running')
    expect(useProjectStore.getState().projects[0]?.pid).toBe(4321)

    await act(async () => { await projectActions?.updateProject(project.id, { name: 'Updated Project' }) })
    expect(useProjectStore.getState().projects[0]?.name).toBe('Updated Project')
    expect(useProjectStore.getState().projects[0]?.updatedAt).toBe(2)

    await act(async () => { await projectActions?.addProject(added.path) })
    expect(useProjectStore.getState().projects.map(item => item.id)).toEqual([project.id, added.id])

    await act(async () => { await projectActions?.removeProject(project.id) })
    expect(useProjectStore.getState().projects).toEqual([added])

    await act(async () => {
      first.resolve([project])
      await Promise.resolve()
      await Promise.resolve()
    })
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2))
    expect(useProjectStore.getState().projects).toEqual([added])

    await act(async () => { second.resolve([added]) })
    await waitFor(() => expect(useProjectStore.getState().projects).toEqual([added]))
    view.unmount()
  })

  it('keeps a degraded refresh state visible across an unrelated status update', async () => {
    let onStatusChange: ((event: { projectId: string; status: Project['status']; pid?: number }) => void) | undefined
    Object.assign(window.devhub.projects, {
      list: vi.fn().mockRejectedValue(new Error('C:/internal/provider-secret')),
      watcher: { onDetected: vi.fn(() => vi.fn()) },
    })
    window.devhub.process.onStatusChange = vi.fn((listener) => {
      onStatusChange = listener
      return vi.fn()
    })
    useProjectStore.setState({ projects: [project] })

    const view = render(<RuntimeOwner />)
    await waitFor(() => expect(useProjectStore.getState().refreshState).toBe('degraded'))
    expect(useProjectStore.getState().refreshError).toBe('project-refresh-failed')

    act(() => onStatusChange?.({ projectId: project.id, status: 'running' }))
    expect(useProjectStore.getState().projects[0]?.status).toBe('running')
    expect(useProjectStore.getState().refreshState).toBe('degraded')
    expect(useProjectStore.getState().refreshError).toBe('project-refresh-failed')
    view.unmount()
  })

  it('owns one list/status/watcher subscription and coalesces a watcher burst into one rerun', async () => {
    const first = deferred<Project[]>()
    const list = vi.fn()
      .mockImplementationOnce(() => first.promise)
      .mockResolvedValueOnce([project])
    let onDetected: ((events: ProjectWatcherEvent[]) => void) | undefined
    const stopWatcher = vi.fn()
    const watcher = vi.fn((listener: (events: ProjectWatcherEvent[]) => void) => {
      onDetected = listener
      return stopWatcher
    })
    const stopStatus = vi.fn()
    const onStatusChange = vi.fn(() => stopStatus)
    Object.assign(window.devhub.projects, { list, watcher: { onDetected: watcher } })
    window.devhub.process.onStatusChange = onStatusChange

    const view = render(
      <>
        <RuntimeOwner />
        <ProjectConsumer id="consumer-a" />
        <ProjectConsumer id="consumer-b" />
        <ProjectConsumer id="consumer-c" />
      </>,
    )

    await waitFor(() => {
      expect(list).toHaveBeenCalledTimes(1)
      expect(watcher).toHaveBeenCalledTimes(1)
      expect(onStatusChange).toHaveBeenCalledTimes(1)
    })

    act(() => {
      const event: ProjectWatcherEvent = { type: 'added', dirPath: project.path, detections: [] }
      onDetected?.([event])
      onDetected?.([event])
      onDetected?.([event])
    })
    expect(list).toHaveBeenCalledTimes(1)

    await act(async () => { first.resolve([]) })
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.getByTestId('consumer-a')).toHaveTextContent('1'))
    expect(screen.getByTestId('consumer-b')).toHaveTextContent('1')
    expect(screen.getByTestId('consumer-c')).toHaveTextContent('1')
    await waitFor(() => expect(useProjectStore.getState().refreshState).toBe('ready'))

    view.unmount()
    expect(stopWatcher).toHaveBeenCalledTimes(1)
    expect(stopStatus).toHaveBeenCalledTimes(1)
  })

  it('keeps fast refresh feedback visible without delaying the project data commit', async () => {
    vi.useFakeTimers()
    const list = vi.fn().mockResolvedValue([project])
    Object.assign(window.devhub.projects, { list, watcher: { onDetected: vi.fn(() => vi.fn()) } })
    window.devhub.process.onStatusChange = vi.fn(() => vi.fn())

    const view = render(<RuntimeOwner />)
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })

    expect(useProjectStore.getState().projects).toEqual([project])
    expect(useProjectStore.getState().refreshState).toBe('refreshing')

    await act(async () => { await vi.advanceTimersByTimeAsync(319) })
    expect(useProjectStore.getState().refreshState).toBe('refreshing')

    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    expect(useProjectStore.getState().refreshState).toBe('updated')

    await act(async () => { await vi.advanceTimersByTimeAsync(479) })
    expect(useProjectStore.getState().refreshState).toBe('updated')

    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    expect(useProjectStore.getState().refreshState).toBe('ready')

    view.unmount()
    vi.useRealTimers()
  })

  it('rejects an invalidated response and starts its rerun before the feedback dwell ends', async () => {
    vi.useFakeTimers()
    useProjectStore.setState({ projects: [project] })
    const first = deferred<Project[]>()
    const second = deferred<Project[]>()
    const freshProject = { ...project, name: 'Fresh Runtime Project', updatedAt: 2 }
    const list = vi.fn()
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise)
    let onDetected: ((events: ProjectWatcherEvent[]) => void) | undefined
    Object.assign(window.devhub.projects, {
      list,
      watcher: {
        onDetected: vi.fn((listener: (events: ProjectWatcherEvent[]) => void) => {
          onDetected = listener
          return vi.fn()
        })
      }
    })
    window.devhub.process.onStatusChange = vi.fn(() => vi.fn())

    const view = render(<RuntimeOwner />)
    try {
      await act(async () => { await vi.advanceTimersByTimeAsync(0) })
      expect(list).toHaveBeenCalledTimes(1)

      act(() => { onDetected?.([{ type: 'added', dirPath: project.path, detections: [] }]) })
      await act(async () => {
        first.resolve([])
        await Promise.resolve()
        await Promise.resolve()
      })

      expect(list).toHaveBeenCalledTimes(2)
      expect(useProjectStore.getState().projects).toEqual([project])

      await act(async () => {
        second.resolve([freshProject])
        await Promise.resolve()
        await Promise.resolve()
      })
      expect(useProjectStore.getState().projects).toEqual([freshProject])
      expect(useProjectStore.getState().refreshState).toBe('refreshing')

      await act(async () => { await vi.advanceTimersByTimeAsync(320) })
      expect(useProjectStore.getState().refreshState).toBe('updated')
      await act(async () => { await vi.advanceTimersByTimeAsync(480) })
      expect(useProjectStore.getState().refreshState).toBe('ready')
    } finally {
      first.resolve([])
      second.resolve([freshProject])
      await act(async () => { await vi.advanceTimersByTimeAsync(1_000) })
      view.unmount()
      vi.useRealTimers()
    }
  })
})
