import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Project } from '@shared/types'
import { I18nextProvider } from 'react-i18next'
import { ProjectList } from './ProjectList'
import { ToastProvider } from '../ui/Toast'
import { useProjectStore } from '../../stores/projectStore'
import i18n from '../../i18n'
import { useProjectRuntime } from '../../hooks/useProjects'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((next) => { resolve = next })
  return { promise, resolve }
}

function RuntimeOwner() {
  useProjectRuntime()
  return null
}

describe('ProjectList refresh feedback', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('zh-CN')
    useProjectStore.setState({
      projects: [],
      selectedProjectId: null,
      refreshState: 'refreshing',
      refreshError: null,
      refreshRevision: 1,
      logs: new Map(),
      filter: { tag: null, group: null, search: '' },
    })
  })

  it('keeps a stable refresh status slot visible while trusted content is retained', async () => {
    const { container } = render(
      <I18nextProvider i18n={i18n}>
        <ToastProvider>
          <ProjectList onAddProject={() => undefined} />
        </ToastProvider>
      </I18nextProvider>,
    )

    expect(screen.getByTestId('project-refresh-control')).toBeEnabled()
    expect(screen.getByTestId('project-refresh-control')).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByTestId('project-refresh-control')).toHaveAttribute('aria-busy', 'true')
    expect(screen.getByTestId('project-refresh-icon')).toHaveClass('animate-spin')
    expect(screen.getByTestId('project-refresh-status')).toHaveTextContent('正在同步')
    expect(container.querySelector('.project-list-header')).toHaveClass('flex-col')
    expect(screen.getByRole('heading', { name: '项目列表' })).toHaveClass('whitespace-nowrap')
    expect(screen.getByTestId('project-refresh-control')).toHaveClass('min-w-[5.5rem]')
    expect(screen.getByTestId('project-refresh-status')).not.toHaveClass('hidden')

    act(() => {
      useProjectStore.getState().setProjectRefreshState('updated')
    })
    await waitFor(() => expect(screen.getByTestId('project-refresh-status')).toHaveTextContent('已更新'))

    act(() => {
      useProjectStore.getState().setProjectRefreshState('degraded', 'C:/internal/provider-secret')
    })
    await waitFor(() => expect(screen.getByTestId('project-refresh-status')).toHaveTextContent('扫描失败'))
    expect(screen.getByTestId('project-refresh-control')).toBeEnabled()
    expect(screen.getByTestId('project-refresh-control')).toHaveAccessibleDescription('扫描失败')
    expect(screen.queryByText('C:/internal/provider-secret')).not.toBeInTheDocument()
    expect(screen.getByTestId('project-refresh-control')).not.toHaveAttribute('title', 'C:/internal/provider-secret')

    act(() => {
      useProjectStore.getState().setProjectRefreshState('degraded', 'project-config-unavailable')
    })
    await waitFor(() => expect(screen.getByTestId('project-refresh-status')).toHaveTextContent('配置 · 失败'))
    expect(screen.getByTestId('project-refresh-control')).toHaveAccessibleDescription('配置 · 失败')

    act(() => {
      useProjectStore.getState().setProjectRefreshState('degraded', 'project-watcher-unavailable')
    })
    await waitFor(() => expect(screen.getByTestId('project-refresh-status')).toHaveTextContent('自动扫描项目 · 失败'))
  })

  it('keeps focus and trusted rows while busy, blocks pointer and keyboard clicks, and allows refresh after recovery', async () => {
    const trusted: Project = {
      id: 'trusted', name: 'Trusted', path: 'D:/projects/trusted', scripts: ['dev'],
      defaultScript: 'dev', projectType: 'npm', tags: [], status: 'stopped', createdAt: 1, updatedAt: 1
    }
    const pending = deferred<Project[]>()
    const next = deferred<Project[]>()
    const list = vi.fn()
      .mockResolvedValueOnce([trusted])
      .mockImplementationOnce(() => pending.promise)
      .mockImplementationOnce(() => next.promise)
    Object.assign(window.devhub.projects, { list, watcher: { onDetected: vi.fn(() => vi.fn()) } })
    window.devhub.process.onStatusChange = vi.fn(() => vi.fn())
    useProjectStore.setState({ selectedProjectId: trusted.id, refreshState: 'idle' })
    const view = render(
      <I18nextProvider i18n={i18n}>
        <ToastProvider><RuntimeOwner /><ProjectList onAddProject={() => undefined} /></ToastProvider>
      </I18nextProvider>
    )
    try {
      await waitFor(() => expect(useProjectStore.getState().refreshState).toBe('ready'))
      expect(list).toHaveBeenCalledTimes(1)
      const control = screen.getByTestId('project-refresh-control')
      const scroll = screen.getByTestId('project-list-scroll')
      control.focus()
      expect(control).toHaveFocus()
      fireEvent.click(control, { detail: 1 })
      await waitFor(() => expect(list).toHaveBeenCalledTimes(2))
      expect(control).toBeEnabled()
      expect(control).toHaveAttribute('aria-disabled', 'true')
      expect(control).toHaveAttribute('aria-busy', 'true')
      expect(control).toHaveFocus()
      fireEvent.click(control, { detail: 1 })
      fireEvent.click(control, { detail: 0 })
      await act(async () => { await Promise.resolve() })
      expect(list).toHaveBeenCalledTimes(2)
      expect(useProjectStore.getState().projects[0]).toBe(trusted)
      expect(useProjectStore.getState().selectedProjectId).toBe(trusted.id)
      expect(screen.getByTestId('project-list-scroll')).toBe(scroll)
      await act(async () => { pending.resolve([trusted]) })
      await waitFor(() => expect(useProjectStore.getState().refreshState).toBe('ready'))
      expect(control).toHaveAttribute('aria-disabled', 'false')
      expect(control).toHaveAttribute('aria-busy', 'false')
      expect(control).toHaveFocus()
      // Native keyboard activation reaches this same button click handler (detail 0).
      fireEvent.click(control, { detail: 0 })
      await waitFor(() => expect(list).toHaveBeenCalledTimes(3))
      expect(control).toHaveFocus()
      await act(async () => { next.resolve([trusted]) })
      await waitFor(() => expect(useProjectStore.getState().refreshState).not.toBe('refreshing'))
      expect(useProjectStore.getState().projects[0]).toBe(trusted)
    } finally {
      await act(async () => { pending.resolve([trusted]); next.resolve([trusted]) })
      view.unmount()
    }
  })

  it('keeps degraded retry available to the focused native button', async () => {
    const trusted: Project = {
      id: 'retry', name: 'Retry', path: 'D:/projects/retry', scripts: ['dev'],
      defaultScript: 'dev', projectType: 'npm', tags: [], status: 'stopped', createdAt: 1, updatedAt: 1
    }
    const list = vi.fn().mockRejectedValueOnce(new Error('provider unavailable')).mockResolvedValueOnce([trusted])
    Object.assign(window.devhub.projects, { list, watcher: { onDetected: vi.fn(() => vi.fn()) } })
    window.devhub.process.onStatusChange = vi.fn(() => vi.fn())
    useProjectStore.setState({ projects: [trusted], selectedProjectId: trusted.id, refreshState: 'idle' })
    const view = render(
      <I18nextProvider i18n={i18n}>
        <ToastProvider><RuntimeOwner /><ProjectList onAddProject={() => undefined} /></ToastProvider>
      </I18nextProvider>
    )
    try {
      await waitFor(() => expect(useProjectStore.getState().refreshState).toBe('degraded'))
      const control = screen.getByTestId('project-refresh-control')
      expect(control.tagName).toBe('BUTTON')
      expect(control).toHaveAttribute('type', 'button')
      expect(control).toBeEnabled()
      expect(control).toHaveAttribute('aria-disabled', 'false')
      expect(control).toHaveAttribute('aria-busy', 'false')
      expect(control).toHaveAccessibleDescription('刷新 · 失败')
      control.focus()
      fireEvent.click(control, { detail: 0 })
      await waitFor(() => expect(list).toHaveBeenCalledTimes(2))
      await waitFor(() => expect(useProjectStore.getState().refreshState).not.toBe('refreshing'))
      expect(control).toHaveFocus()
      expect(useProjectStore.getState().projects[0]).toBe(trusted)
      expect(useProjectStore.getState().selectedProjectId).toBe(trusted.id)
    } finally {
      view.unmount()
    }
  })

  it('routes discovery refresh through the shared runtime owner', async () => {
    useProjectStore.getState().setProjectRefreshState('idle')
    const refreshed = deferred<Project[]>()
    const discovered: Project = {
      id: 'discovered',
      name: 'Discovered',
      path: 'D:/projects/discovered',
      scripts: ['dev'],
      defaultScript: 'dev',
      projectType: 'npm',
      tags: [],
      status: 'stopped',
      createdAt: 1,
      updatedAt: 1
    }
    const list = vi.fn()
      .mockResolvedValueOnce([])
      .mockImplementationOnce(() => refreshed.promise)
    Object.assign(window.devhub.projects, {
      list,
      discover: vi.fn().mockResolvedValue([discovered]),
      add: vi.fn().mockResolvedValue(discovered),
      watcher: { onDetected: vi.fn(() => vi.fn()) }
    })
    window.devhub.process.onStatusChange = vi.fn(() => vi.fn())

    const view = render(
      <I18nextProvider i18n={i18n}>
        <ToastProvider>
          <RuntimeOwner />
          <ProjectList onAddProject={() => undefined} />
        </ToastProvider>
      </I18nextProvider>
    )

    await waitFor(() => expect(useProjectStore.getState().refreshState).toBe('ready'))
    fireEvent.click(screen.getByRole('button', { name: '自动扫描项目' }))
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2))
    expect(useProjectStore.getState().refreshState).toBe('refreshing')

    refreshed.resolve([discovered])
    await waitFor(() => expect(useProjectStore.getState().projects).toEqual([discovered]))
    view.unmount()
  })
})
