import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import type { Project } from '@shared/types'
import { ProjectDetailPanel } from './ProjectDetailPanel'
import { ToastProvider } from '../ui/Toast'
import i18n from '../../i18n'

const project: Project = {
  id: 'devhub',
  name: 'DevHub',
  path: 'D:/Desktop/CREATOR ONE/devhub',
  scripts: ['dev', 'build', 'test'],
  defaultScript: 'dev',
  projectType: 'npm',
  tags: ['local'],
  status: 'running',
  port: 5173,
  createdAt: 1713830400000,
  updatedAt: 1713830400000
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((next) => { resolve = next })
  return { promise, resolve }
}

const gitInfo = {
  branch: 'main',
  uncommittedCount: 1,
  recentCommits: [],
  aheadBehind: { ahead: 0, behind: 0 }
}

const dependencies = {
  dependencies: [{ name: 'react', version: '19.0.0' }],
  devDependencies: [],
  lockfileType: 'pnpm' as const
}

describe('ProjectDetailPanel global topology bridge', () => {
  beforeEach(() => {
    window.sessionStorage.clear()
    if (window.devhub?.projects) {
      window.devhub.projects.getGitInfo = vi.fn().mockResolvedValue(null)
      window.devhub.projects.getDependencies = vi.fn().mockResolvedValue(null)
    }
    window.devhub.logs.subscribe = vi.fn()
    window.devhub.logs.unsubscribe = vi.fn()
    window.devhub.logs.onEntry = vi.fn().mockReturnValue(vi.fn())
  })

  it('opens the global topology with the selected project node id', async () => {
    const events: Event[] = []
    const openGlobal = (event: Event) => events.push(event)
    window.addEventListener('devhub:open-topology-global', openGlobal)

    await act(async () => {
      render(
        <ProjectDetailPanel
          project={project}
          onClose={vi.fn()}
          onStart={vi.fn()}
          onStop={vi.fn()}
        />
      )
    })

    fireEvent.click(screen.getByTestId('project-global-topology-button'))

    expect(window.sessionStorage.getItem('devhub:topology:global:selected-node')).toBe('project-devhub')
    expect(events).toHaveLength(1)

    window.removeEventListener('devhub:open-topology-global', openGlobal)
  })

  it('returns keyboard focus to the original opener when closing the detail panel', async () => {
    render(<button type="button">Project detail opener</button>)
    const opener = screen.getByRole('button', { name: 'Project detail opener' })
    opener.focus()
    const close = vi.fn()
    await act(async () => {
      render(<ProjectDetailPanel project={project} onClose={close} onStart={vi.fn()} onStop={vi.fn()} />)
    })

    const closeButton = screen.getByTitle(/^(关闭|Close)$/)
    closeButton.focus()
    fireEvent.click(closeButton)
    expect(close).toHaveBeenCalledOnce()
    expect(opener).toHaveFocus()
  })

  it('switches seven detail tabs without duplicate fetch or scroll-owner changes', async () => {
    const getGitInfo = vi.fn().mockResolvedValue(null)
    const getDependencies = vi.fn().mockResolvedValue(null)
    window.devhub.projects.getGitInfo = getGitInfo
    window.devhub.projects.getDependencies = getDependencies

    let view!: ReturnType<typeof render>
    await act(async () => {
      view = render(
        <ToastProvider>
          <ProjectDetailPanel
            project={project}
            onClose={vi.fn()}
            onStart={vi.fn()}
            onStop={vi.fn()}
          />
        </ToastProvider>
      )
    })

    const owner = view.container.firstElementChild as HTMLElement
    const tabs = Array.from(owner.querySelectorAll<HTMLButtonElement>('.content-tab-transition'))
    const scrollOwner = tabs[0].parentElement?.nextElementSibling as HTMLElement
    scrollOwner.scrollTop = 73

    expect(tabs).toHaveLength(7)
    for (const tab of [...tabs.slice(1), tabs[0]]) {
      tab.focus()
      fireEvent.click(tab)
      expect(tab).toHaveFocus()
      expect(tabs.filter(button => button.getAttribute('aria-pressed') === 'true')).toEqual([tab])
      expect(view.container.firstElementChild).toBe(owner)
      expect(tabs[0].parentElement?.nextElementSibling).toBe(scrollOwner)
      expect(scrollOwner.firstElementChild).toHaveClass('content-switch-enter')
      expect(scrollOwner.scrollTop).toBe(73)
    }

    await waitFor(() => {
      expect(getGitInfo).toHaveBeenCalledTimes(1)
      expect(getDependencies).toHaveBeenCalledTimes(1)
    })
  })

  const detailReadCases = [
    {
      tab: 'Git', method: 'getGitInfo', id: 'project-git', reason: 'E_GIT_INFO_UNAVAILABLE',
      englishTab: 'Git',
      original: gitInfo, originalText: 'main',
      updated: { ...gitInfo, branch: 'recovered-main' }, updatedText: 'recovered-main',
    },
    {
      tab: '依赖', method: 'getDependencies', id: 'project-dependencies', reason: 'E_DEPENDENCIES_UNAVAILABLE',
      englishTab: 'Dependencies',
      original: dependencies, originalText: 'react',
      updated: { ...dependencies, dependencies: [{ name: 'recovered-dep', version: '1.0.0' }] },
      updatedText: 'recovered-dep',
    },
  ] as const

  it('distinguishes unavailable first reads from retained values in the overview', async () => {
    window.devhub.projects.getGitInfo = vi.fn().mockRejectedValue({ code: 'E_GIT_INFO_UNAVAILABLE' })
    window.devhub.projects.getDependencies = vi.fn().mockRejectedValue({ code: 'E_RATE_LIMITED' })
    render(<ProjectDetailPanel project={project} onClose={vi.fn()} onStart={vi.fn()} onStop={vi.fn()} />)

    expect((await screen.findByText('Git 分支')).nextElementSibling).toHaveTextContent('无法读取')
    expect(screen.getByText('依赖总数').nextElementSibling).toHaveTextContent('无法读取')
    expect(screen.queryByText('未提交更改')).not.toBeInTheDocument()
    expect(screen.queryByText('锁文件')).not.toBeInTheDocument()
    expect(screen.queryByText(/上次可信快照/)).not.toBeInTheDocument()
  })

  it('labels retained overview values by source until each retry succeeds', async () => {
    const recoveredGit = deferred<typeof gitInfo>()
    window.devhub.projects.getGitInfo = vi.fn()
      .mockResolvedValueOnce(gitInfo)
      .mockRejectedValueOnce({ code: 'E_GIT_INFO_UNAVAILABLE' })
      .mockReturnValueOnce(recoveredGit.promise)
    window.devhub.projects.getDependencies = vi.fn()
      .mockResolvedValueOnce(dependencies)
      .mockRejectedValueOnce({ code: 'E_RATE_LIMITED' })
      .mockResolvedValueOnce(null)
    render(<ProjectDetailPanel project={project} onClose={vi.fn()} onStart={vi.fn()} onStop={vi.fn()} />)
    const overview = screen.getByTestId('project-detail-tab-overview')
    await screen.findByText('main')
    for (const kind of ['git', 'dependencies']) {
      fireEvent.click(screen.getByTestId(`project-detail-tab-${kind}`))
      fireEvent.click(screen.getByTestId(`project-${kind}-refresh`))
      await screen.findByTestId(`project-${kind}-degraded`)
    }
    fireEvent.click(overview)
    expect(screen.getByRole('status')).toHaveTextContent('Git / 依赖 · 显示上次可信快照；本次刷新失败。')
    for (const [label, value, reason] of [
      ['Git 分支', 'main', 'E_GIT_INFO_UNAVAILABLE'], ['未提交更改', '1', 'E_GIT_INFO_UNAVAILABLE'],
      ['依赖总数', '1', 'E_RATE_LIMITED'], ['锁文件', 'pnpm', 'E_RATE_LIMITED'],
    ]) {
      const field = screen.getByText(label)
      expect(field.nextElementSibling).toHaveTextContent(value)
      expect(field.parentElement).toHaveAttribute('data-reason', reason)
    }

    fireEvent.click(screen.getByTestId('project-detail-tab-git'))
    fireEvent.click(screen.getByRole('button', { name: '重试 · Git' }))
    overview.focus()
    fireEvent.click(overview)
    expect(screen.getByRole('status')).toHaveTextContent('Git / 依赖')
    await act(async () => recoveredGit.resolve({ ...gitInfo, branch: 'recovered', uncommittedCount: 0 }))
    expect(overview).toHaveFocus()
    expect(screen.getByText('Git 分支').nextElementSibling).toHaveTextContent('recovered')
    expect(screen.getByText('未提交更改').nextElementSibling).toHaveTextContent(/^0$/)
    try {
      await act(async () => { await i18n.changeLanguage('en-US') })
      expect(screen.getByRole('status')).toHaveTextContent(/^Dependencies · Showing the last trusted snapshot; refresh failed\.$/)
    } finally {
      await act(async () => { await i18n.changeLanguage('zh-CN') })
    }

    fireEvent.click(screen.getByTestId('project-detail-tab-dependencies'))
    fireEvent.click(screen.getByRole('button', { name: '重试 · 依赖' }))
    await screen.findByText(/此项目没有 package.json/)
    fireEvent.click(overview)
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    expect(screen.getByText('依赖总数').nextElementSibling).toHaveTextContent(/^无$/)
    expect(screen.queryByText('锁文件')).not.toBeInTheDocument()
    expect(window.devhub.projects.getGitInfo).toHaveBeenCalledTimes(3)
    expect(window.devhub.projects.getDependencies).toHaveBeenCalledTimes(3)
  })

  it('keeps legacy Git counts and shows unavailable upstreams without a numeric zero', async () => {
    const snapshot = {
      ...gitInfo,
      recentCommits: [{ hash: 'abcdef1', message: 'Retained Git commit', author: 'DevHub Test', date: '2026-01-01' }],
    }
    window.devhub.projects.getGitInfo = vi.fn()
      .mockResolvedValueOnce(snapshot)
      .mockResolvedValueOnce({ ...snapshot, aheadBehindAvailable: false })
      .mockResolvedValueOnce({ ...snapshot, aheadBehindAvailable: true })

    render(<ProjectDetailPanel project={project} onClose={vi.fn()} onStart={vi.fn()} onStop={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Git' }))
    expect((await screen.findByText('领先远程')).nextElementSibling).toHaveTextContent(/^0$/)
    expect(screen.getByText('落后远程').nextElementSibling).toHaveTextContent(/^0$/)

    fireEvent.click(screen.getByTestId('project-git-refresh'))
    expect((await screen.findByText('上游')).nextElementSibling).toHaveTextContent(/^暂无数据$/)
    expect(screen.queryByText('领先远程')).not.toBeInTheDocument()
    expect(screen.queryByText('落后远程')).not.toBeInTheDocument()
    expect(screen.getByText('main')).toBeInTheDocument()
    expect(screen.getByText('Retained Git commit')).toBeInTheDocument()
    expect(screen.getByText('未提交更改').nextElementSibling).toHaveTextContent(/^1$/)
    expect(screen.queryByTestId('project-git-degraded')).not.toBeInTheDocument()

    try {
      await act(async () => { await i18n.changeLanguage('en-US') })
      expect(screen.getByText('Upstream').nextElementSibling).toHaveTextContent(/^No data$/)
      expect(screen.queryByText('Ahead of remote')).not.toBeInTheDocument()
      expect(screen.queryByText('Behind remote')).not.toBeInTheDocument()

      fireEvent.click(screen.getByTestId('project-git-refresh'))
      expect((await screen.findByText('Ahead of remote')).nextElementSibling).toHaveTextContent(/^0$/)
      expect(screen.getByText('Behind remote').nextElementSibling).toHaveTextContent(/^0$/)
      expect(screen.queryByText('Upstream')).not.toBeInTheDocument()
    } finally {
      await act(async () => { await i18n.changeLanguage('zh-CN') })
    }
  })

  it.each(detailReadCases)('distinguishes a first read failure from a degraded $id refresh and recovers', async (scenario) => {
    const initialRead = deferred<typeof scenario.original>()
    const recover = deferred<typeof scenario.updated>()
    const read = vi.fn()
      .mockRejectedValueOnce({ code: scenario.reason })
      .mockReturnValueOnce(initialRead.promise)
      .mockRejectedValueOnce(new Error(`IPC: ${scenario.reason}`))
      .mockRejectedValueOnce({ code: 'E_RATE_LIMITED' })
      .mockReturnValueOnce(recover.promise)
    window.devhub.projects[scenario.method] = read

    render(
      <ToastProvider>
        <ProjectDetailPanel project={project} onClose={vi.fn()} onStart={vi.fn()} onStop={vi.fn()} />
      </ToastProvider>
    )

    fireEvent.click(screen.getByRole('button', { name: scenario.tab }))
    const firstFailure = await screen.findByTestId(`${scenario.id}-degraded`)
    expect(within(firstFailure).getByRole('status')).toHaveTextContent('无法读取')
    expect(within(firstFailure).getByRole('status')).not.toHaveTextContent(scenario.reason)
    expect(firstFailure).toHaveAttribute('data-state', 'degraded')
    expect(firstFailure).toHaveAttribute('data-reason', scenario.reason)
    const diagnostic = within(firstFailure).getByText('诊断', { selector: 'summary' })
    const diagnosticDetails = diagnostic.closest('details')
    expect(diagnosticDetails).not.toHaveAttribute('open')
    fireEvent.click(diagnostic)
    expect(diagnosticDetails).toHaveAttribute('open')
    expect(within(firstFailure).getByText(scenario.reason, { selector: 'code' }).closest('details')).toBe(diagnosticDetails)
    expect(screen.queryByText(scenario.originalText)).not.toBeInTheDocument()
    expect(read).toHaveBeenNthCalledWith(1, project.path, { force: false })

    const retryName = `重试 · ${scenario.tab}`
    const refreshName = `刷新 · ${scenario.tab}`
    const retry = screen.getByRole('button', { name: retryName })
    retry.focus()
    fireEvent.click(retry)
    fireEvent.click(retry)
    expect(retry).toHaveAttribute('aria-busy', 'true')
    expect(retry).toHaveFocus()
    expect(read).toHaveBeenCalledTimes(2)
    expect(read).toHaveBeenNthCalledWith(2, project.path, { force: true })
    await act(async () => initialRead.resolve(scenario.original))
    expect(screen.queryByTestId(`${scenario.id}-degraded`)).not.toBeInTheDocument()
    const originalBody = screen.getByText(scenario.originalText)
    expect(screen.getByRole('button', { name: refreshName })).toBe(retry)
    expect(retry).toHaveFocus()

    fireEvent.click(retry)
    const refreshFailure = await screen.findByTestId(`${scenario.id}-degraded`)
    expect(within(refreshFailure).getByRole('status')).toHaveTextContent('显示上次可信快照；本次刷新失败。')
    expect(refreshFailure).toHaveAttribute('data-reason', scenario.reason)
    expect(screen.getByText(scenario.originalText)).toBe(originalBody)
    expect(read).toHaveBeenNthCalledWith(3, project.path, { force: true })

    try {
      await act(async () => { await i18n.changeLanguage('en-US') })
      expect(within(refreshFailure).getByRole('status')).toHaveTextContent('Showing the last trusted snapshot; refresh failed.')
      expect(screen.getByRole('button', { name: `Retry · ${scenario.englishTab}` })).toBe(retry)
    } finally {
      await act(async () => { await i18n.changeLanguage('zh-CN') })
    }

    fireEvent.click(screen.getByRole('button', { name: retryName }))
    await waitFor(() => expect(refreshFailure).toHaveAttribute('data-reason', 'E_RATE_LIMITED'))
    expect(screen.getByRole('button', { name: retryName })).toBe(retry)
    expect(retry).toHaveFocus()
    expect(read).toHaveBeenNthCalledWith(4, project.path, { force: true })

    expect(retry).not.toHaveClass('ring-2')
    fireEvent.click(retry)
    expect(retry).toHaveAttribute('aria-busy', 'true')
    expect(retry).toHaveClass('ring-2', 'ring-inset', 'ring-text-primary')
    expect(screen.getByText(scenario.originalText)).toBe(originalBody)
    expect(read).toHaveBeenNthCalledWith(5, project.path, { force: true })
    const overviewTab = screen.getByRole('button', { name: '概览' })
    overviewTab.focus()
    await act(async () => recover.resolve(scenario.updated))
    expect(screen.getByText(scenario.updatedText)).toBeInTheDocument()
    expect(screen.queryByText(scenario.originalText)).not.toBeInTheDocument()
    expect(screen.queryByTestId(`${scenario.id}-degraded`)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: refreshName })).toBe(retry)
    expect(retry).not.toHaveClass('ring-2')
    expect(overviewTab).toHaveFocus()
  })

  describe.each(detailReadCases)('$id diagnostic focus', (scenario) => {
    it.each([true, false])('hands focus back on recovery only in a focused document (%s)', async (documentFocused) => {
      const recover = deferred<typeof scenario.updated>()
      window.devhub.projects[scenario.method] = vi.fn()
        .mockResolvedValueOnce(scenario.original)
        .mockRejectedValueOnce(new Error(scenario.reason))
        .mockReturnValueOnce(recover.promise)

      render(<ProjectDetailPanel project={project} onClose={vi.fn()} onStart={vi.fn()} onStop={vi.fn()} />)
      fireEvent.click(screen.getByRole('button', { name: scenario.tab }))
      await screen.findByText(scenario.originalText)

      const refresh = screen.getByTestId(`${scenario.id}-refresh`)
      fireEvent.click(refresh)
      const notice = await screen.findByTestId(`${scenario.id}-degraded`)
      const diagnostic = within(notice).getByText('诊断', { selector: 'summary' })

      fireEvent.click(refresh)
      expect(refresh).toHaveAttribute('aria-busy', 'true')
      diagnostic.focus()
      expect(diagnostic).toHaveFocus()

      const hasFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(documentFocused)
      try {
        await act(async () => recover.resolve(scenario.updated))
        expect(diagnostic).not.toBeInTheDocument()
        expect(screen.getByTestId(`${scenario.id}-refresh`)).toBe(refresh)
        expect(document.activeElement).toBe(documentFocused ? refresh : document.body)
      } finally {
        hasFocus.mockRestore()
      }
    })
  })

  it('labels dependency search, reserves space for its icon, and keeps filtering', async () => {
    window.devhub.projects.getDependencies = vi.fn().mockResolvedValue(dependencies)
    render(<ProjectDetailPanel project={project} onClose={vi.fn()} onStart={vi.fn()} onStop={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: '依赖' }))

    const search = await screen.findByRole('textbox', { name: '搜索依赖...' })
    expect(search).toHaveClass('!pl-9')
    expect(screen.getByText('react')).toBeInTheDocument()
    fireEvent.change(search, { target: { value: 'no match' } })
    expect(screen.queryByText('react')).not.toBeInTheDocument()
    expect(screen.getByText('没有匹配的依赖')).toBeInTheDocument()
  })

  it('rejects late detail results from the previous project target', async () => {
    const oldGit = deferred<typeof gitInfo>()
    const oldDependencies = deferred<typeof dependencies>()
    const nextProject = { ...project, id: 'next', name: 'Next', path: 'D:/projects/next' }
    const nextGit = { ...gitInfo, branch: 'next-main' }
    const nextDependencies = {
      ...dependencies,
      dependencies: [{ name: 'next-package', version: '1.0.0' }]
    }
    window.devhub.projects.getGitInfo = vi.fn((path: string) => (
      path === project.path ? oldGit.promise : Promise.resolve(nextGit)
    ))
    window.devhub.projects.getDependencies = vi.fn((path: string) => (
      path === project.path ? oldDependencies.promise : Promise.resolve(nextDependencies)
    ))

    const view = render(
      <ToastProvider>
        <ProjectDetailPanel project={project} onClose={vi.fn()} onStart={vi.fn()} onStop={vi.fn()} />
      </ToastProvider>
    )
    view.rerender(
      <ToastProvider>
        <ProjectDetailPanel project={nextProject} onClose={vi.fn()} onStart={vi.fn()} onStop={vi.fn()} />
      </ToastProvider>
    )

    fireEvent.click(screen.getByRole('button', { name: 'Git' }))
    expect(await screen.findByText('next-main')).toBeInTheDocument()
    await act(async () => {
      oldGit.resolve(gitInfo)
      oldDependencies.resolve(dependencies)
      await Promise.resolve()
    })
    expect(screen.getByText('next-main')).toBeInTheDocument()
    expect(screen.queryByText('main')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '依赖' }))
    expect(await screen.findByText('next-package')).toBeInTheDocument()
    expect(screen.queryByText('react')).not.toBeInTheDocument()
  })

  it('keeps dependency and configured-port availability truthful on the default detail surface', async () => {
    window.devhub.projects.getGitInfo = vi.fn().mockResolvedValue(null)
    window.devhub.projects.getDependencies = vi.fn().mockRejectedValue({ code: 'E_DEPENDENCIES_UNAVAILABLE' })

    render(
      <ToastProvider>
        <ProjectDetailPanel project={project} onClose={vi.fn()} onStart={vi.fn()} onStop={vi.fn()} />
      </ToastProvider>
    )

    expect(await screen.findByText('无法读取')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '端口' }))
    const availability = screen.getByTestId('project-port-runtime-availability')
    expect(availability).toHaveAttribute('data-state', 'unavailable')
    expect(availability).not.toHaveTextContent('TCP')
    expect(availability).not.toHaveTextContent('LISTENING')
  })

  it('does not expose editable controls without a real action or persistence path', () => {
    const scrollIntoView = vi.fn()
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: scrollIntoView
    })
    document.documentElement.dataset.a11yReducedMotion = 'true'
    const view = render(
      <ToastProvider>
        <ProjectDetailPanel
          project={{ ...project, status: 'stopped' }}
          onClose={vi.fn()}
          onStart={vi.fn()}
          onStop={vi.fn()}
        />
      </ToastProvider>
    )

    fireEvent.click(screen.getByRole('button', { name: '脚本' }))
    expect(screen.queryByPlaceholderText('-- --port 3001')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '配置' }))
    expect(view.container.querySelector('textarea')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '日志' }))
    expect(scrollIntoView).toHaveBeenCalledWith({ behavior: 'auto' })
    delete document.documentElement.dataset.a11yReducedMotion
  })

  it('keeps a clean default-script draft synchronized with watcher updates', () => {
    const view = render(
      <ToastProvider>
        <ProjectDetailPanel project={project} onClose={vi.fn()} onStart={vi.fn()} onStop={vi.fn()} />
      </ToastProvider>
    )
    fireEvent.click(screen.getByRole('button', { name: '配置' }))
    expect(screen.getAllByRole('combobox')[0]).toHaveValue('dev')

    view.rerender(
      <ToastProvider>
        <ProjectDetailPanel
          project={{ ...project, scripts: ['build', 'test'], defaultScript: 'build', updatedAt: 2 }}
          onClose={vi.fn()}
          onStart={vi.fn()}
          onStop={vi.fn()}
        />
      </ToastProvider>
    )
    expect(screen.getAllByRole('combobox')[0]).toHaveValue('build')
  })

  it('does not expose provider details when a config update fails', async () => {
    window.devhub.projects.update = vi.fn().mockRejectedValue(new Error('C:/internal/provider-secret'))
    render(
      <ToastProvider>
        <ProjectDetailPanel project={project} onClose={vi.fn()} onStart={vi.fn()} onStop={vi.fn()} />
      </ToastProvider>
    )
    fireEvent.click(screen.getByRole('button', { name: '配置' }))
    fireEvent.change(screen.getAllByRole('combobox')[0], { target: { value: 'build' } })
    fireEvent.click(screen.getAllByRole('button', { name: '保存' })[0])

    expect(await screen.findByText('更新失败')).toBeInTheDocument()
    expect(screen.queryByText(/internal\/provider-secret/)).not.toBeInTheDocument()
  })

  it('streams project logs into the detail tab through one shared subscription', async () => {
    let onEntry: ((entry: { projectId: string; type: 'stdout'; message: string; timestamp: number }) => void) | undefined
    const detachEntryListener = vi.fn()
    window.devhub.logs.onEntry = vi.fn((listener) => {
      onEntry = listener
      return detachEntryListener
    })

    const renderPanel = () => render(
      <ToastProvider>
        <ProjectDetailPanel project={project} onClose={vi.fn()} onStart={vi.fn()} onStop={vi.fn()} />
      </ToastProvider>
    )
    const first = renderPanel()
    fireEvent.click(within(first.container).getByRole('button', { name: '日志' }))
    const second = renderPanel()
    fireEvent.click(within(second.container).getByRole('button', { name: '日志' }))

    expect(window.devhub.logs.subscribe).toHaveBeenCalledTimes(1)
    expect(window.devhub.logs.subscribe).toHaveBeenCalledWith(project.id)
    expect(window.devhub.logs.onEntry).toHaveBeenCalledTimes(1)

    act(() => {
      onEntry?.({ projectId: project.id, type: 'stdout', message: 'live detail log', timestamp: 1713830401000 })
    })
    expect(screen.getAllByText('live detail log')).toHaveLength(2)
    expect(within(first.container).getByRole('textbox', { name: '搜索日志...' })).toHaveClass('!pl-9')

    first.unmount()
    expect(window.devhub.logs.unsubscribe).not.toHaveBeenCalled()
    second.unmount()
    expect(window.devhub.logs.unsubscribe).toHaveBeenCalledWith(project.id)
    expect(detachEntryListener).toHaveBeenCalledTimes(1)
  })
})
