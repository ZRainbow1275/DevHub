import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createPopoutPresentationKey,
  type BrowserPopout,
  type CliOutputEvent,
  type ManagedTerminalSession,
  type PopoutHandoffState,
  type PopoutTarget
} from '@shared/schemas/r8-runtime'
import type { ProcessInfo } from '@shared/types-extended'
import {
  LogsDrawerContent,
  NotificationsDrawerContent,
  PopoutManagerDrawerContent,
  AITaskDetailDrawerContent,
  PortDetailDrawerContent,
  WindowDetailDrawerContent,
  TerminalDrawerContent,
  VersionBannerDrawerContent,
  RegisteredBoundaryDrawerContent
} from './DrawerContentModules'
import { ProcessDetailDrawerContent } from './ProcessDetailDrawerContent'
import { createDefaultDrawerStateMap, getDrawerContentDefinition } from './drawer-model'
import { useProjectStore } from '../../stores/projectStore'
import { useDrawerStore } from '../../stores/drawerStore'
import { usePortStore } from '../../stores/portStore'
import { useProcessStore } from '../../stores/processStore'
import { useWindowStore } from '../../stores/windowStore'
import i18n from '../../i18n'

const terminalDrawerHarness = vi.hoisted(() => ({
  panelRender: vi.fn(),
  copyOutput: vi.fn(async () => undefined),
  resync: vi.fn(async () => undefined)
}))

const portDrawerHarness = vi.hoisted(() => ({
  viewRender: vi.fn()
}))

const processDrawerHarness = vi.hoisted(() => ({
  viewRender: vi.fn()
}))
const windowDrawerHarness = vi.hoisted(() => ({ viewRender: vi.fn() }))

vi.mock('../monitor/AITerminalPanel', () => ({
  AITerminalPanel: (props: {
    managedSessionId?: string
    presentation?: string
    cwd?: string
    controlsRef?: { current: { copyOutput: () => Promise<void>; resync: () => Promise<void> } | null }
  }) => {
    terminalDrawerHarness.panelRender(props)
    if (props.controlsRef) {
      props.controlsRef.current = {
        copyOutput: terminalDrawerHarness.copyOutput,
        resync: terminalDrawerHarness.resync
      }
    }
    return (
      <div data-testid="mock-drawer-terminal">{props.managedSessionId}</div>
    )
  }
}))

vi.mock('../monitor/PortView', () => ({
  PortView: (props: { detailOnly?: boolean; initialTarget?: unknown }) => {
    portDrawerHarness.viewRender(props)
    return <div data-testid="mock-port-detail-view" />
  }
}))
vi.mock('../monitor/ProcessView', () => ({
  ProcessView: () => <div data-testid="mock-whole-process-view" />
}))
vi.mock('../monitor/ProcessDetailPopoutView', () => ({
  ProcessDetailPopoutView: (props: { initialTarget?: unknown; onRequestClose?: () => void }) => {
    processDrawerHarness.viewRender(props)
    return <button type="button" data-testid="mock-process-detail-view" onClick={props.onRequestClose}>process detail</button>
  }
}))
vi.mock('../monitor/WindowView', () => ({ WindowView: (props: { initialTarget?: unknown }) => {
  windowDrawerHarness.viewRender(props)
  return <div data-testid="mock-window-detail-view" />
} }))
vi.mock('../monitor/AITaskView', () => ({ AITaskView: () => <div data-testid="mock-ai-task-detail-view" /> }))

function managedTerminalFixture(overrides: Partial<ManagedTerminalSession> = {}): ManagedTerminalSession {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    pid: 4242,
    title: 'Project shell',
    cwd: 'D:/project',
    ownerTaskId: null,
    shell: 'default',
    resolvedProfileKind: 'cmd',
    displayLabel: 'Command Prompt',
    launchMode: 'shell',
    toolType: null,
    profileId: null,
    tabId: null,
    stableKey: null,
    cols: 100,
    rows: 30,
    status: 'running',
    createdAt: 1,
    exitedAt: null,
    exitCode: null,
    signal: null,
    ...overrides
  }
}

function browserPopoutFixture(overrides: Partial<BrowserPopout> = {}): BrowserPopout {
  const now = 1700000000000
  return {
    windowId: 'popout-process',
    surface: 'process',
    targetId: 'r8-panel-process',
    mode: 'browserwindow',
    route: '/panel/process',
    title: 'DevHub process',
    pinned: false,
    bounds: null,
    createdAt: now,
    lastInteractedAt: now,
    lastHeartbeatAt: now,
    target: { kind: 'singleton', surface: 'process' },
    presentationKey: 'process@v1:test',
    targetState: 'resolved',
    bridgeState: 'connected',
    ...overrides
  }
}

async function renderPopoutManager() {
  await act(async () => {
    render(<PopoutManagerDrawerContent />)
    await Promise.resolve()
  })
}

describe('R8.B drawer real content renderers', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'devhub', { configurable: true, value: {} })
    useProjectStore.setState({ projects: [], selectedProjectId: null })
    usePortStore.setState({ selectedPort: null, selectedPortTarget: null, selectedPortHint: null, selectionRevision: 0 })
    useProcessStore.getState().setProcesses([])
    useProcessStore.getState().selectProcess(null)
    useWindowStore.setState({ selectedHwnd: null, selectedWindowSnapshot: null })
    useDrawerStore.setState({
      hydrated: true,
      error: null,
      terminalView: 'terminal',
      terminalSessionId: null,
      terminalCwd: null,
      terminalCwdSource: 'project',
      terminalShell: 'default',
      terminalMorphPending: false
    })
    terminalDrawerHarness.panelRender.mockReset()
    terminalDrawerHarness.copyOutput.mockClear()
    terminalDrawerHarness.resync.mockClear()
    processDrawerHarness.viewRender.mockReset()
    portDrawerHarness.viewRender.mockReset()
    window.history.replaceState(null, '', '/')
  })

  it.each(['process', 'window'] as const)('hydrates exact %s detail from a handoff in a fresh renderer', async kind => {
    const target = kind === 'process'
      ? { kind: 'process' as const, pid: 4242, processStartedAt: 1_000 }
      : { kind: 'window' as const, hwnd: 4242, ownerPid: 4321, ownerProcessStartedAt: 1_000, fingerprintHash: 'verified-fingerprint', windowLeaseId: 3 }
    const handoffState = {
      schemaVersion: 1 as const,
      kind: 'drawer' as const,
      state: { ...createDefaultDrawerStateMap(100).right, open: true, contentId: `monitor.${kind}-detail` as 'monitor.process-detail' | 'monitor.window-detail' },
      detailSelection: { target, selectionRevision: 50 }
    }
    useProcessStore.setState({ selectedPid: null, selectedProcessTarget: null, selectedProcessSnapshot: null, selectionRevision: 0 })
    useWindowStore.setState({ windows: [], selectedHwnd: null, selectedWindowSnapshot: null, selectionRevision: 0 })
    if (kind === 'process') render(<ProcessDetailDrawerContent handoffState={handoffState} />)
    else render(<WindowDetailDrawerContent handoffState={handoffState} />)
    await waitFor(() => expect(screen.getByTestId(`mock-${kind}-detail-view`)).toBeInTheDocument())
    const harness = kind === 'process' ? processDrawerHarness : windowDrawerHarness
    expect(harness.viewRender).toHaveBeenLastCalledWith(expect.objectContaining({
      initialTarget: expect.objectContaining({ targetIdentity: target })
    }))
    expect(screen.queryByText('尚未选择具体目标')).not.toBeInTheDocument()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    window.history.replaceState(null, '', '/')
  })

  it('version banner reads system.getVersion and shows the app version', async () => {
    Object.assign(window.devhub, {
      system: {
        getVersion: vi.fn(async () => ({ name: 'DevHub', version: '9.9.9', electron: '30.0.0' }))
      }
    })

    render(<VersionBannerDrawerContent />)

    expect(await screen.findByText(/9\.9\.9/)).toBeInTheDocument()
    expect(screen.getByText('DevHub')).toBeInTheDocument()
  })

  it('version banner degrades to unknown when the bridge is absent', async () => {
    render(<VersionBannerDrawerContent />)
    await waitFor(() => expect(screen.getAllByText('unknown').length).toBeGreaterThan(0))
  })

  it('logs drawer shows a friendly empty state when no project is selected', () => {
    render(<LogsDrawerContent />)
    expect(screen.getByText('选项目查看日志')).toBeInTheDocument()
  })

  it.each([
    ['zh-CN', '当前没有活动通知', '系统通知/错误/桌面铃铛显示于此'],
    ['en-US', 'No active notifications', 'System notifications/errors/desktop bells appear here.']
  ])('notifications drawer keeps the %s empty state compact without clipping its text', async (locale, title, description) => {
    const previousLocale = i18n.language
    const list = vi.fn(async () => [])
    Object.assign(window.devhub, { r8: { notify: { list } } })
    await act(async () => { await i18n.changeLanguage(locale) })
    const view = render(<NotificationsDrawerContent />)
    try {
      await waitFor(() => expect(list).toHaveBeenCalledTimes(1))
      const heading = screen.getByText(title)
      const detail = screen.getByText(description)
      const empty = heading.closest('[data-r8b-drawer-lazy-content="notifications.top"]')

      // The top slot's 120px minimum leaves 47px after its header, border and
      // body padding at the default root size. Keep the 32px icon beside the
      // 20px title + 2px gap + 16px description, with only 8px vertical padding.
      expect(empty).toHaveClass('flex', 'min-w-0', 'items-start', 'gap-2', 'py-1')
      for (const className of ['flex-col', 'py-12', 'overflow-hidden']) {
        expect(empty).not.toHaveClass(className)
      }
      expect(empty?.firstElementChild).toHaveClass('h-8', 'w-8', 'shrink-0')
      expect(heading.parentElement).toBe(detail.parentElement)
      expect(heading.parentElement).toHaveClass('min-w-0', 'break-words')
      expect(heading).toHaveClass('leading-5')
      expect(detail).toHaveClass('mt-0.5', 'leading-4')
      for (const className of ['truncate', 'line-clamp-1', 'overflow-hidden']) {
        expect(detail).not.toHaveClass(className)
      }
    } finally {
      view.unmount()
      await act(async () => { await i18n.changeLanguage(previousLocale) })
    }
  })

  it('notifications drawer keeps a typed failure compact and allows long error text to wrap', async () => {
    const message = `E_UNAVAILABLE: ${'notification-bridge-detail-'.repeat(20)}`
    Object.assign(window.devhub, { r8: { notify: { list: vi.fn(async () => { throw new Error(message) }) } } })
    render(<NotificationsDrawerContent />)

    const error = await screen.findByText(message)
    const content = error.closest('[data-r8b-drawer-lazy-content="notifications.top"]')
    expect(content).toHaveClass('flex', 'min-w-0', 'items-start', 'gap-2', 'py-1')
    for (const className of ['flex-col', 'py-8', 'overflow-hidden']) {
      expect(content).not.toHaveClass(className)
    }
    expect(content?.firstElementChild).toHaveClass('shrink-0')
    expect(error).toHaveClass('min-w-0', 'break-words', 'leading-5')
    for (const className of ['truncate', 'line-clamp-1', 'overflow-hidden']) {
      expect(error).not.toHaveClass(className)
    }
    expect(error.textContent).toBe(message)
  })

  it('notifications drawer preserves notification rows, bridge refreshes and subscription cleanup', async () => {
    let stream: (() => void) | undefined
    let statusbar: (() => void) | undefined
    const unsubscribeStream = vi.fn()
    const unsubscribeStatusbar = vi.fn()
    const list = vi.fn()
      .mockResolvedValueOnce([{ id: 'notice-1', level: 'WARN', source: 'scanner', title: 'Scanner notice', body: 'Full notification body' }])
      .mockResolvedValueOnce([{ id: 'notice-2', level: 'INFO', source: 'system', title: 'Refreshed notice', body: 'Refreshed body' }])
      .mockResolvedValueOnce([])
    Object.assign(window.devhub, {
      r8: {
        notify: {
          list,
          onStream: vi.fn((listener: () => void) => { stream = listener; return unsubscribeStream }),
          onStatusbar: vi.fn((listener: () => void) => { statusbar = listener; return unsubscribeStatusbar })
        }
      }
    })
    const view = render(<NotificationsDrawerContent />)
    expect(await screen.findByRole('heading', { name: 'Scanner notice' })).toBeInTheDocument()
    expect(screen.getByText('WARN')).toBeInTheDocument()
    expect(screen.getByText('scanner')).toBeInTheDocument()
    expect(screen.getByText('Full notification body')).toBeInTheDocument()

    act(() => { stream?.() })
    expect(await screen.findByRole('heading', { name: 'Refreshed notice' })).toBeInTheDocument()
    expect(screen.queryByText('Scanner notice')).not.toBeInTheDocument()
    act(() => { statusbar?.() })
    await waitFor(() => expect(screen.queryByRole('article')).not.toBeInTheDocument())
    expect(list).toHaveBeenCalledTimes(3)

    view.unmount()
    expect(unsubscribeStream).toHaveBeenCalledTimes(1)
    expect(unsubscribeStatusbar).toHaveBeenCalledTimes(1)
    act(() => { stream?.(); statusbar?.() })
    expect(list).toHaveBeenCalledTimes(3)
  })

  it('lists only ownerless shell sessions and never spawns when the drawer opens', async () => {
    const generic = managedTerminalFixture()
    const aiSession = managedTerminalFixture({
      id: '22222222-2222-4222-8222-222222222222',
      title: 'AI tool session',
      launchMode: 'ai-tool',
      toolType: 'codex'
    })
    const taskOwned = managedTerminalFixture({
      id: '33333333-3333-4333-8333-333333333333',
      title: 'Task-owned shell',
      ownerTaskId: 'task-1'
    })
    const list = vi.fn(async () => ({ sessions: [generic, aiSession, taskOwned], listedAt: 1 }))
    const create = vi.fn()
    Object.assign(window.devhub, { r8: { terminal: { managed: { list, create } } } })
    useProjectStore.setState({
      projects: [{ id: 'project-1', name: 'Project', path: 'D:/project' }] as never,
      selectedProjectId: 'project-1'
    })
    useDrawerStore.setState({ terminalSessionId: generic.id })

    render(
      <TerminalDrawerContent
        slot="bottom"
        contentId="terminal"
        definition={getDrawerContentDefinition('terminal')}
      />
    )

    expect(await screen.findByTestId('mock-drawer-terminal')).toHaveTextContent(generic.id)
    expect(screen.getByTestId('drawer-terminal-toolbar')).toBeInTheDocument()
    expect(screen.getByTestId(`drawer-terminal-session-tab-${generic.id}`)).toHaveTextContent('Project shell')
    expect(screen.getByTestId(`drawer-terminal-session-tab-${generic.id}`)).toHaveAttribute('title', expect.stringContaining('ConPTY / node-pty'))
    expect(screen.queryByTestId('drawer-terminal-session-select')).not.toBeInTheDocument()
    expect(screen.queryByText('AI tool session')).not.toBeInTheDocument()
    expect(screen.queryByText('Task-owned shell')).not.toBeInTheDocument()
    expect(create).not.toHaveBeenCalled()
    expect(terminalDrawerHarness.panelRender).toHaveBeenCalledWith(expect.objectContaining({
      managedSessionId: generic.id,
      cwd: generic.cwd,
      presentation: 'managed-shell'
    }))
    expect(terminalDrawerHarness.panelRender).toHaveBeenCalledWith(expect.not.objectContaining({
      task: expect.anything(),
      onClose: expect.anything()
    }))
  })

  it('owns copy, resync, and exact-session termination in the single terminal toolbar', async () => {
    const session = managedTerminalFixture()
    const list = vi.fn(async () => ({ sessions: [session], listedAt: 1 }))
    const close = vi.fn(async () => ({ ok: true, sessionId: session.id, session: { ...session, status: 'exited' as const } }))
    Object.assign(window.devhub, {
      r8: {
        terminal: {
          managed: {
            list,
            close,
            capabilities: vi.fn(async () => ({
              available: true,
              backend: 'node-pty' as const,
              checkedAt: 1,
              profiles: [
                { shell: 'default' as const, available: true, profileKind: 'cmd' as const, displayLabel: 'Command Prompt' }
              ]
            }))
          }
        }
      }
    })
    useDrawerStore.setState({ terminalSessionId: session.id })

    render(
      <TerminalDrawerContent
        slot="bottom"
        contentId="terminal"
        definition={getDrawerContentDefinition('terminal')}
      />
    )

    expect(await screen.findByTestId('mock-drawer-terminal')).toHaveTextContent(session.id)
    expect(screen.queryByTestId('drawer-terminal-shell-select')).not.toBeInTheDocument()
    expect(screen.queryByTestId('drawer-terminal-overflow-shell-select')).not.toBeInTheDocument()
    expect(screen.getByTestId('drawer-terminal-profile-menu')).toBeInTheDocument()
    expect(screen.getByTestId('drawer-terminal-kill')).toHaveClass('terminal-drawer-primary-action')
    fireEvent.click(screen.getByTestId('drawer-terminal-overflow'))
    expect(screen.getByTestId('drawer-terminal-overflow-kill')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '刷新终端' }))
    fireEvent.click(screen.getByRole('button', { name: '复制输出' }))
    expect(terminalDrawerHarness.resync).toHaveBeenCalledOnce()
    expect(terminalDrawerHarness.copyOutput).toHaveBeenCalledOnce()

    fireEvent.click(screen.getByTestId('drawer-terminal-kill'))
    await waitFor(() => expect(close).toHaveBeenCalledWith({
      sessionId: session.id,
      confirmedBy: 'terminal-drawer-stop'
    }))
  })

  it('preserves an uncompressed empty-terminal action row in the vertical scroll owner', async () => {
    const openDirectory = vi.fn(async () => null)
    const create = vi.fn()
    Object.assign(window.devhub, { dialog: { openDirectory }, r8: { terminal: { managed: {
      list: async () => ({ sessions: [], listedAt: 1 }),
      capabilities: async () => ({ profiles: [{ shell: 'default', available: true, profileKind: 'cmd', displayLabel: 'Command Prompt' }] }),
      create
    } } } })
    render(<TerminalDrawerContent slot="bottom" contentId="terminal" definition={getDrawerContentDefinition('terminal')} />)
    const directory = await screen.findByTestId('drawer-terminal-empty-directory')
    const row = directory.parentElement
    expect(row).toHaveClass('shrink-0', 'max-w-full', 'overflow-x-auto')
    expect(row?.parentElement).toHaveClass('min-h-0', 'flex-1', 'overflow-y-auto')
    expect(directory).toBeEnabled()
    directory.focus()
    expect(directory).toHaveFocus()
    fireEvent.click(directory)
    await waitFor(() => expect(openDirectory).toHaveBeenCalledTimes(1))
    expect(create).not.toHaveBeenCalled()
  })

  it('creates a real managed shell from the no-project empty-state controls', async () => {
    const session = managedTerminalFixture({ cwd: 'D:/chosen' })
    const openDirectory = vi.fn(async () => session.cwd)
    const create = vi.fn(async () => ({ ok: true, session }))
    Object.assign(window.devhub, { dialog: { openDirectory }, r8: { terminal: { managed: {
      list: async () => ({ sessions: [], listedAt: 1 }),
      capabilities: async () => ({ profiles: [{ shell: 'default', available: true, profileKind: 'cmd', displayLabel: 'Command Prompt' }] }),
      create
    } } } })
    render(<TerminalDrawerContent slot="bottom" contentId="terminal" definition={getDrawerContentDefinition('terminal')} />)
    await waitFor(() => expect(screen.getByTestId('drawer-terminal-empty-create')).toBeEnabled())
    expect(create).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('drawer-terminal-empty-directory'))
    await waitFor(() => expect(useDrawerStore.getState().terminalCwd).toBe(session.cwd))
    fireEvent.click(screen.getByTestId('drawer-terminal-empty-create'))
    expect(await screen.findByTestId('mock-drawer-terminal')).toHaveTextContent(session.id)
    expect(openDirectory).toHaveBeenCalledTimes(1)
    expect(create).toHaveBeenCalledWith({ cwd: session.cwd, shell: 'default', cols: 100, rows: 30, confirmedBy: 'terminal-drawer-create' })
  })

  it('marks the exact terminal tab exited when the PTY ends naturally', async () => {
    const session = managedTerminalFixture()
    let emitExit: ((event: { sessionId: string; exitCode: number | null; signal: number | null; exitedAt: number }) => void) | null = null
    const unsubscribe = vi.fn()
    const onExit = vi.fn((callback: typeof emitExit) => {
      emitExit = callback
      return unsubscribe
    })
    Object.assign(window.devhub, {
      r8: { terminal: { managed: { list: vi.fn(async () => ({ sessions: [session], listedAt: 1 })), onExit } } }
    })
    useDrawerStore.setState({ terminalSessionId: session.id })

    const view = render(
      <TerminalDrawerContent slot="bottom" contentId="terminal" definition={getDrawerContentDefinition('terminal')} />
    )
    await waitFor(() => expect(screen.getByTestId('drawer-terminal-kill')).toBeEnabled())

    act(() => emitExit?.({ sessionId: session.id, exitCode: 0, signal: null, exitedAt: 50 }))

    expect(screen.getByTestId('drawer-terminal-kill')).toBeDisabled()
    expect(screen.getByTestId(`drawer-terminal-session-tab-${session.id}`)).toHaveAttribute('title', expect.stringContaining('exited'))
    view.unmount()
    expect(unsubscribe).toHaveBeenCalledOnce()
  })

  it('creates the chosen profile immediately from the compact split action without task fields', async () => {
    const created = managedTerminalFixture({ cwd: 'D:/picked', shell: 'pwsh' })
    const list = vi.fn(async () => ({ sessions: [], listedAt: 1 }))
    const create = vi.fn(async (_input: unknown) => ({ ok: true, available: true, session: created }))
    const openDirectory = vi.fn(async () => 'D:/picked')
    Object.assign(window.devhub, {
      dialog: { openDirectory },
      r8: {
        terminal: {
          managed: {
            list,
            create,
            capabilities: vi.fn(async () => ({
              available: true,
              backend: 'node-pty' as const,
              checkedAt: 1,
              profiles: [
                { shell: 'default' as const, available: true, profileKind: 'cmd' as const, displayLabel: 'Command Prompt' },
                { shell: 'pwsh' as const, available: true, profileKind: 'pwsh' as const, displayLabel: 'PowerShell' },
                { shell: 'powershell' as const, available: false, profileKind: 'powershell' as const, displayLabel: 'Windows PowerShell', reason: 'not found' },
                { shell: 'cmd' as const, available: true, profileKind: 'cmd' as const, displayLabel: 'Command Prompt' },
                { shell: 'bash' as const, available: false, profileKind: 'bash' as const, displayLabel: 'Bash', reason: 'not found' }
              ]
            }))
          }
        }
      }
    })

    render(
      <TerminalDrawerContent
        slot="bottom"
        contentId="terminal"
        definition={getDrawerContentDefinition('terminal')}
      />
    )

    expect((await screen.findAllByText('选项目或显式选工作目录')).length).toBeGreaterThan(0)
    await waitFor(() => expect(screen.getByTestId('drawer-terminal-create')).toBeEnabled())
    expect(screen.queryByTestId('drawer-terminal-kill')).not.toBeInTheDocument()
    expect(screen.queryByTestId('drawer-terminal-overflow')).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId('drawer-terminal-profile-pwsh'))

    await waitFor(() => expect(openDirectory).toHaveBeenCalledOnce())
    await waitFor(() => expect(create).toHaveBeenCalledWith({
      cwd: 'D:/picked',
      shell: 'pwsh',
      cols: 100,
      rows: 30,
      confirmedBy: 'terminal-drawer-create'
    }))
    expect(create.mock.calls[0]?.[0]).not.toHaveProperty('toolType')
    expect(create.mock.calls[0]?.[0]).not.toHaveProperty('ownerTaskId')
    expect(await screen.findByTestId('mock-drawer-terminal')).toHaveTextContent(created.id)
  })

  it('follows project changes for automatic cwd but preserves an explicit directory', async () => {
    const openDirectory = vi.fn(async () => 'D:/manual')
    Object.assign(window.devhub, {
      dialog: { openDirectory },
      r8: { terminal: { managed: { list: vi.fn(async () => ({ sessions: [], listedAt: 1 })) } } }
    })
    useProjectStore.setState({
      projects: [
        { id: 'project-a', name: 'A', path: 'D:/project-a' },
        { id: 'project-b', name: 'B', path: 'D:/project-b' }
      ] as never,
      selectedProjectId: 'project-a'
    })

    render(
      <TerminalDrawerContent
        slot="bottom"
        contentId="terminal"
        definition={getDrawerContentDefinition('terminal')}
      />
    )

    await waitFor(() => expect(useDrawerStore.getState().terminalCwd).toBe('D:/project-a'))
    act(() => { useProjectStore.setState({ selectedProjectId: 'project-b' }) })
    await waitFor(() => expect(useDrawerStore.getState().terminalCwd).toBe('D:/project-b'))
    act(() => { useProjectStore.setState({ selectedProjectId: null }) })
    await waitFor(() => expect(screen.getByTestId('drawer-terminal-create')).toBeDisabled())

    fireEvent.click(screen.getByTestId('drawer-terminal-empty-directory'))
    await waitFor(() => expect(useDrawerStore.getState().terminalCwd).toBe('D:/manual'))
    act(() => { useProjectStore.setState({ selectedProjectId: 'project-a' }) })
    expect(useDrawerStore.getState().terminalCwd).toBe('D:/manual')
    expect(useDrawerStore.getState().terminalCwdSource).toBe('explicit')
  })

  it('keeps project cwd provenance when selecting a shell created for the current project', async () => {
    const session = managedTerminalFixture({ cwd: 'D:/project-a' })
    Object.assign(window.devhub, {
      r8: { terminal: { managed: { list: vi.fn(async () => ({ sessions: [session], listedAt: 1 })) } } }
    })
    useProjectStore.setState({
      projects: [{ id: 'project-a', name: 'A', path: 'D:/project-a' }] as never,
      selectedProjectId: 'project-a'
    })

    render(<TerminalDrawerContent slot="bottom" contentId="terminal" definition={getDrawerContentDefinition('terminal')} />)
    fireEvent.click(await screen.findByTestId(`drawer-terminal-session-tab-${session.id}`))

    expect(useDrawerStore.getState().terminalCwdSource).toBe('project')
  })

  it('blocks creation while session discovery is pending and ignores a stale unmounted response', async () => {
    let resolveList: ((value: { sessions: ManagedTerminalSession[]; listedAt: number }) => void) | null = null
    const list = vi.fn(() => new Promise<{ sessions: ManagedTerminalSession[]; listedAt: number }>(resolve => {
      resolveList = resolve
    }))
    const create = vi.fn()
    Object.assign(window.devhub, { r8: { terminal: { managed: { list, create } } } })
    useProjectStore.setState({
      projects: [{ id: 'project-1', name: 'Project', path: 'D:/project' }] as never,
      selectedProjectId: 'project-1'
    })

    const view = render(
      <TerminalDrawerContent
        slot="bottom"
        contentId="terminal"
        definition={getDrawerContentDefinition('terminal')}
      />
    )
    expect(screen.getByTestId('drawer-terminal-create')).toBeDisabled()
    view.unmount()
    useDrawerStore.setState({ terminalSessionId: '99999999-9999-4999-8999-999999999999' })
    await act(async () => {
      resolveList?.({ sessions: [], listedAt: 2 })
      await Promise.resolve()
    })

    expect(useDrawerStore.getState().terminalSessionId).toBe('99999999-9999-4999-8999-999999999999')
    expect(create).not.toHaveBeenCalled()
  })

  it('keeps the active PTY visible but freezes selection controls while a Terminal morph is pending', async () => {
    const session = managedTerminalFixture()
    Object.assign(window.devhub, {
      r8: { terminal: { managed: { list: vi.fn(async () => ({ sessions: [session], listedAt: 1 })) } } }
    })
    useDrawerStore.setState({
      terminalSessionId: session.id,
      terminalCwd: session.cwd,
      terminalCwdSource: 'explicit',
      terminalShell: session.shell,
      terminalMorphPending: true
    })

    render(
      <TerminalDrawerContent
        slot="bottom"
        contentId="terminal"
        definition={getDrawerContentDefinition('terminal')}
      />
    )

    expect(await screen.findByTestId('mock-drawer-terminal')).toHaveTextContent(session.id)
    expect(screen.getByTestId('drawer-terminal-tab')).toBeDisabled()
    expect(screen.getByTestId('drawer-task-output-tab')).toBeDisabled()
    expect(screen.getByTestId(`drawer-terminal-session-tab-${session.id}`)).toBeDisabled()
    expect(screen.queryByTestId('drawer-terminal-shell-select')).not.toBeInTheDocument()
    expect(screen.getByTestId('drawer-terminal-profile-menu').querySelector('summary')).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByTestId('drawer-terminal-create')).toBeDisabled()
    for (const button of screen.getAllByRole('button', { name: '选择目录' })) expect(button).toBeDisabled()
  })

  it('restores a generic popout selection and publishes later changes in the generic shape', async () => {
    const session = managedTerminalFixture({ shell: 'pwsh' })
    const secondSession = managedTerminalFixture({
      id: '22222222-2222-4222-8222-222222222222',
      title: 'Second shell',
      cwd: 'D:/second',
      shell: 'cmd'
    })
    const bridgeMessage = vi.fn(async () => ({ success: true }))
    Object.assign(window.devhub, {
      r8: {
        terminal: { managed: { list: vi.fn(async () => ({ sessions: [session, secondSession], listedAt: 1 })) } },
        popout: { bridgeMessage }
      }
    })
    window.history.replaceState(null, '', '/?r8PanelPopout=drawer&r8Popout=popout-terminal')
    const terminalSelection = {
      kind: 'managed-shell' as const,
      managedSessionId: session.id,
      cwd: session.cwd,
      cwdSource: 'explicit' as const,
      shell: session.shell,
      view: 'terminal' as const
    }
    const handoffState: PopoutHandoffState = {
      schemaVersion: 1,
      kind: 'drawer',
      state: { ...createDefaultDrawerStateMap(100).bottom, open: true, contentId: 'terminal' },
      terminalSelection
    }

    const view = render(
      <TerminalDrawerContent
        slot="bottom"
        contentId="terminal"
        definition={getDrawerContentDefinition('terminal')}
        handoffState={handoffState}
      />
    )

    expect(await screen.findByTestId('mock-drawer-terminal')).toHaveTextContent(session.id)
    fireEvent.click(screen.getByTestId(`drawer-terminal-session-tab-${secondSession.id}`))
    await waitFor(() => expect(bridgeMessage).toHaveBeenLastCalledWith({
      windowId: 'popout-terminal',
      type: 'drawer-terminal-selection',
      terminalSelection: {
        kind: 'managed-shell',
        managedSessionId: secondSession.id,
        cwd: secondSession.cwd,
        cwdSource: 'explicit',
        shell: secondSession.shell,
        view: 'terminal'
      }
    }))
    bridgeMessage.mockClear()

    view.rerender(
      <TerminalDrawerContent
        slot="bottom"
        contentId="terminal"
        definition={getDrawerContentDefinition('terminal')}
        handoffState={{ ...handoffState, terminalSelection: { ...terminalSelection } }}
      />
    )

    expect(screen.getByTestId('mock-drawer-terminal')).toHaveTextContent(secondSession.id)
    expect(useDrawerStore.getState().terminalSessionId).toBe(secondSession.id)
    expect(bridgeMessage).not.toHaveBeenCalled()
  })

  it('keeps task output read-only, auto-follows, and appends event bursts without polling', async () => {
    const order: string[] = []
    let listener: ((event: CliOutputEvent) => void) | null = null
    const cleanup = vi.fn()
    const first: CliOutputEvent = {
      tool: 'codex',
      stream: 'stdout',
      line: 'old task output',
      progress: 0.5,
      confidence: 1,
      phase: 'working',
      observedAt: 100,
      instanceId: 'task-1'
    }
    const second = { ...first, line: 'new task output', observedAt: 200 }
    const getProgress = vi.fn(async () => {
      order.push('read')
      return { events: [first], latest: first, count: 1, progress: null }
    })
    const onEvent = vi.fn((next: (event: CliOutputEvent) => void) => {
      order.push('subscribe')
      listener = next
      return cleanup
    })
    Object.assign(window.devhub, {
      r8: {
        terminal: { managed: { list: vi.fn(async () => ({ sessions: [], listedAt: 1 })) } },
        cli: { getProgress, onEvent }
      }
    })

    const view = render(
      <TerminalDrawerContent
        slot="bottom"
        contentId="terminal"
        definition={getDrawerContentDefinition('terminal')}
      />
    )
    fireEvent.click(screen.getByTestId('drawer-task-output-tab'))

    expect(await screen.findByText('old task output')).toBeInTheDocument()
    expect(order.slice(0, 2)).toEqual(['subscribe', 'read'])
    expect(screen.getByText('只读')).toBeInTheDocument()
    const output = screen.getByRole('log')
    Object.defineProperty(output, 'scrollHeight', { configurable: true, value: 1234 })
    output.scrollTop = 0
    act(() => {
      listener?.(second)
      listener?.({ ...second, stream: 'stderr', line: 'task failed', observedAt: 250 })
      for (let index = 0; index < 100; index += 1) {
        listener?.({ ...second, line: `burst ${index}`, observedAt: 300 + index })
      }
    })
    expect(await screen.findByText('new task output')).toBeInTheDocument()
    expect(screen.getByText('old task output')).toBeInTheDocument()
    expect(screen.getByText('burst 99')).toBeInTheDocument()
    expect(screen.getByText('task failed').parentElement).toHaveClass('text-error')
    expect(getProgress).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(output.scrollTop).toBe(1234))
    view.unmount()
    expect(cleanup).toHaveBeenCalledTimes(1)
  })

  it('remounts the mocked terminal only when switching away from and back to Task Output', async () => {
    const session = managedTerminalFixture()
    Object.assign(window.devhub, {
      r8: {
        terminal: {
          managed: {
            list: vi.fn(async () => ({ sessions: [session], listedAt: 1 })),
          },
        },
        cli: {
          getProgress: vi.fn(async () => ({ events: [], latest: null, count: 0, progress: null })),
          onEvent: vi.fn(() => vi.fn()),
        },
      },
    })
    useDrawerStore.setState({ terminalSessionId: session.id })

    render(<TerminalDrawerContent slot="bottom" contentId="terminal" definition={getDrawerContentDefinition('terminal')} />)
    const firstTerminal = await screen.findByTestId('mock-drawer-terminal')
    const terminalTab = screen.getByTestId('drawer-terminal-tab')
    const outputTab = screen.getByTestId('drawer-task-output-tab')
    expect(screen.getByTestId('drawer-terminal-overflow').querySelector('[data-icon-available="true"]')).toBeInTheDocument()
    expect(terminalTab).toHaveClass('content-tab-transition')
    expect(terminalTab).toHaveAttribute('aria-pressed', 'true')
    expect(firstTerminal.closest('.content-switch-enter')).toBeNull()
    const cue = screen.getByTestId('drawer-terminal-switch-cue')
    expect(cue).toHaveClass('resident-switch-cue', 'pointer-events-none')
    expect(cue).toHaveAttribute('aria-hidden', 'true')

    outputTab.focus()
    fireEvent.click(outputTab)
    expect(await screen.findByTestId('drawer-task-output')).toHaveClass('content-switch-enter')
    expect(outputTab).toHaveFocus()
    expect(outputTab).toHaveAttribute('aria-pressed', 'true')
    expect(screen.queryByTestId('mock-drawer-terminal')).not.toBeInTheDocument()
    expect(screen.queryByTestId('drawer-terminal-switch-cue')).not.toBeInTheDocument()

    fireEvent.click(terminalTab)
    const secondTerminal = await screen.findByTestId('mock-drawer-terminal')
    expect(secondTerminal).not.toBe(firstTerminal)
    expect(secondTerminal).toHaveTextContent(session.id)
    expect(terminalDrawerHarness.panelRender).toHaveBeenCalledTimes(2)
  })

  it('retries a failed trailing read and restores every event from a multi-event batch', async () => {
    vi.useFakeTimers()
    let listener: ((event: CliOutputEvent) => void) | null = null
    let resolveInitial: ((value: { events: CliOutputEvent[]; latest: CliOutputEvent | null; count: number; progress: null }) => void) | null = null
    const first: CliOutputEvent = {
      tool: 'codex',
      stream: 'stdout',
      line: 'before batch',
      progress: null,
      confidence: 1,
      phase: 'working',
      observedAt: 100,
      instanceId: 'task-batch'
    }
    const batch = ['batch A', 'batch B', 'batch C'].map((line, index): CliOutputEvent => ({
      ...first,
      line,
      observedAt: 200 + index
    }))
    const getProgress = vi.fn()
      .mockImplementationOnce(() => new Promise(resolve => { resolveInitial = resolve }))
      .mockRejectedValueOnce(new Error('temporary CLI history failure'))
      .mockResolvedValueOnce({ events: [first, ...batch], latest: batch[2], count: 4, progress: null })
    const cleanup = vi.fn()
    Object.assign(window.devhub, {
      r8: {
        terminal: { managed: { list: vi.fn(async () => ({ sessions: [], listedAt: 1 })) } },
        cli: {
          getProgress,
          onEvent: (next: (event: CliOutputEvent) => void) => {
            listener = next
            return cleanup
          }
        }
      }
    })

    const view = render(
      <TerminalDrawerContent
        slot="bottom"
        contentId="terminal"
        definition={getDrawerContentDefinition('terminal')}
      />
    )
    fireEvent.click(screen.getByTestId('drawer-task-output-tab'))
    act(() => { listener?.(batch[2]) })
    await act(async () => {
      resolveInitial?.({ events: [first], latest: first, count: 1, progress: null })
      await Promise.resolve()
    })
    expect(screen.getByText('batch C')).toBeInTheDocument()
    expect(screen.queryByText('batch A')).not.toBeInTheDocument()

    await act(async () => {
      vi.advanceTimersByTime(1_100)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(screen.queryByText('batch A')).not.toBeInTheDocument()
    expect(screen.getByText('batch C')).toBeInTheDocument()
    expect(getProgress).toHaveBeenCalledTimes(2)

    await act(async () => {
      vi.advanceTimersByTime(2_200)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(screen.getByText('batch A')).toBeInTheDocument()
    expect(screen.getByText('batch B')).toBeInTheDocument()
    expect(screen.getByText('batch C')).toBeInTheDocument()
    expect(getProgress).toHaveBeenCalledTimes(3)
    view.unmount()
    expect(cleanup).toHaveBeenCalledTimes(1)
    vi.useRealTimers()
  })

  it('retries an initial Task Output history failure without requiring a live event', async () => {
    vi.useFakeTimers()
    const recovered: CliOutputEvent = {
      tool: 'codex',
      stream: 'stdout',
      line: 'recovered task output',
      progress: null,
      confidence: 1,
      phase: 'working',
      observedAt: 100,
      instanceId: 'task-retry'
    }
    const getProgress = vi.fn()
      .mockRejectedValueOnce(new Error('temporary initial history failure'))
      .mockResolvedValueOnce({ events: [recovered], latest: recovered, count: 1, progress: null })
    Object.assign(window.devhub, {
      r8: {
        terminal: { managed: { list: vi.fn(async () => ({ sessions: [], listedAt: 1 })) } },
        cli: { getProgress, onEvent: vi.fn(() => () => undefined) }
      }
    })

    render(
      <TerminalDrawerContent
        slot="bottom"
        contentId="terminal"
        definition={getDrawerContentDefinition('terminal')}
      />
    )
    fireEvent.click(screen.getByTestId('drawer-task-output-tab'))
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(screen.getByText('temporary initial history failure')).toBeInTheDocument()

    await act(async () => {
      vi.advanceTimersByTime(2_200)
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(screen.getByText('recovered task output')).toBeInTheDocument()
    expect(getProgress).toHaveBeenCalledTimes(2)
  })

  it('neutral boundary avoids dev-time placeholder phrasing', () => {
    // The neutral boundary only backs unknown / not-yet-bound contentIds.
    render(
      <RegisteredBoundaryDrawerContent
        slot="right"
        contentId={'unknown.contentId' as never}
        definition={getDrawerContentDefinition('unknown.contentId')}
      />
    )
    expect(screen.getByText('内容暂不可用')).toBeInTheDocument()
    expect(screen.queryByText(/该状态不会生成模拟数据/)).not.toBeInTheDocument()
    expect(screen.queryByText(/尚未暴露该内容源的专用渲染器/)).not.toBeInTheDocument()
    expect(screen.queryByText(/保留给下游/)).not.toBeInTheDocument()
  })

  it('renders the right port drawer through the canonical detail-only surface', async () => {
    const selectedProcess: ProcessInfo = {
      pid: 4242,
      name: 'node.exe',
      command: 'pnpm dev',
      cpu: 1,
      memory: 64,
      status: 'running',
      startTime: 1,
      startTimeReal: 2_000,
      type: 'dev-server',
      workingDir: 'D:/project'
    }
    useProcessStore.getState().setProcesses([selectedProcess])
    useProcessStore.getState().selectProcess(selectedProcess.pid)
    usePortStore.getState().selectPortTarget({ kind: 'port', port: 3000, protocol: 'TCP', localAddress: '127.0.0.1', owner: { kind: 'ownerless' } })
    useWindowStore.getState().setWindows([{ hwnd: 7, pid: 4242, title: 'Fixture', processName: 'node', className: 'fixture', ownerProcessStartedAt: 2000, rect: { x: 0, y: 0, width: 400, height: 300 }, isVisible: true, isMinimized: false, isSystemWindow: false }])
    useWindowStore.getState().selectWindow(7)
    render(
      <>
        <PortDetailDrawerContent />
        <ProcessDetailDrawerContent />
        <WindowDetailDrawerContent />
        <AITaskDetailDrawerContent />
      </>
    )

    expect(await screen.findByTestId('mock-port-detail-view')).toBeInTheDocument()
    expect(screen.getByTestId('mock-process-detail-view')).toBeInTheDocument()
    expect(screen.getByTestId('mock-window-detail-view')).toBeInTheDocument()
    expect(screen.getByTestId('mock-ai-task-detail-view')).toBeInTheDocument()
    expect(screen.queryByTestId(/drawer-focus-route/)).not.toBeInTheDocument()
    expect(portDrawerHarness.viewRender).toHaveBeenCalledWith({ detailOnly: true, initialTarget: undefined })
    expect(processDrawerHarness.viewRender).toHaveBeenCalledWith(expect.objectContaining({
      initialTarget: {
        kind: 'pid',
        value: '4242',
        targetIdentity: { kind: 'process', pid: 4242, processStartedAt: 2_000 }
      },
      onRequestClose: expect.any(Function)
    }))
    expect(screen.queryByTestId('mock-whole-process-view')).not.toBeInTheDocument()
  })

  it('fails closed instead of mounting a whole ProcessView when the selected PID has no generation', async () => {
    const selectedProcess = {
      pid: 4242,
      name: 'node.exe',
      command: 'pnpm dev',
      cpu: 1,
      memory: 64,
      status: 'running',
      startTime: 1,
      type: 'dev-server',
      workingDir: 'D:/project'
    } as ProcessInfo
    useProcessStore.getState().setProcesses([selectedProcess])
    useProcessStore.getState().selectProcess(selectedProcess.pid)

    render(<ProcessDetailDrawerContent />)

    expect(await screen.findByTestId('process-detail-drawer-empty')).toBeInTheDocument()
    expect(processDrawerHarness.viewRender).not.toHaveBeenCalled()
    expect(screen.queryByTestId('mock-whole-process-view')).not.toBeInTheDocument()
  })

  it('offers real selection navigation from an empty detail drawer and closes the empty slot', async () => {
    const navigate = vi.fn()
    window.addEventListener('devhub:monitor-navigate', navigate)
    try {
      render(<PortDetailDrawerContent />)
      expect(await screen.findByTestId('detail-drawer-empty')).toHaveTextContent('尚未选择具体目标')
      fireEvent.click(screen.getByTestId('drawer-select-process'))
      expect(navigate).toHaveBeenCalledWith(expect.objectContaining({ detail: { tab: 'process' } }))
      expect(useDrawerStore.getState().states.right.open).toBe(false)
    } finally {
      window.removeEventListener('devhub:monitor-navigate', navigate)
    }
  })

  it('closes the live RIGHT slot through the canonical embedded process body', async () => {
    const selectedProcess: ProcessInfo = {
      pid: 4242,
      name: 'node.exe',
      command: 'pnpm dev',
      cpu: 1,
      memory: 64,
      status: 'running',
      startTime: 1,
      startTimeReal: 2_000,
      type: 'dev-server',
      workingDir: 'D:/project'
    }
    const states = createDefaultDrawerStateMap()
    useProcessStore.getState().setProcesses([selectedProcess])
    useProcessStore.getState().selectProcess(selectedProcess.pid)
    useDrawerStore.setState({
      states: {
        ...states,
        right: { ...states.right, open: true, contentId: 'monitor.process-detail' }
      }
    })

    render(<ProcessDetailDrawerContent />)
    fireEvent.click(await screen.findByTestId('mock-process-detail-view'))

    await waitFor(() => expect(useDrawerStore.getState().states.right.open).toBe(false))
  })

  it('drops only the pending port hint on drawer close and reopens neutral', async () => {
    const states = createDefaultDrawerStateMap()
    const right = { ...states.right, open: true, contentId: 'monitor.port-detail' }
    useDrawerStore.setState({ states: { ...states, right } })
    usePortStore.getState().selectPortHint({
      port: 3000, protocol: 'TCP', localAddress: '127.0.0.1:3000', foreignAddress: '*:*',
      pid: 4242, processName: 'node', state: 'LISTENING'
    })
    const view = render(<PortDetailDrawerContent />)
    expect(await screen.findByTestId('mock-port-detail-view')).toBeInTheDocument()
    expect(portDrawerHarness.viewRender).toHaveBeenLastCalledWith({ detailOnly: true, initialTarget: undefined })
    expect(usePortStore.getState().selectedPortTarget).toBeNull()

    useDrawerStore.setState({ states })
    view.unmount()
    expect(usePortStore.getState().selectedPortHint).toBeNull()
    useDrawerStore.setState({ states: { ...states, right } })
    render(<PortDetailDrawerContent />)
    expect(screen.getByTestId('detail-drawer-empty')).toBeInTheDocument()
    expect(screen.queryByTestId('mock-port-detail-view')).not.toBeInTheDocument()
  })

  it('hydrates a detached port drawer with its exact non-persistent target and revision', async () => {
    const portDetailTarget = {
      kind: 'port',
      protocol: 'TCP',
      localAddress: '127.0.0.1:3000',
      port: 3000,
      owner: { kind: 'process', pid: 4242, processStartedAt: 1_000 }
    } as const
    const handoffState: PopoutHandoffState = {
      schemaVersion: 1,
      kind: 'drawer',
      state: {
        ...createDefaultDrawerStateMap(100).right,
        open: true,
        contentId: 'monitor.port-detail'
      },
      portDetailTarget,
      portSelectionRevision: 5
    }

    render(<PortDetailDrawerContent handoffState={handoffState} />)

    expect(await screen.findByTestId('mock-port-detail-view')).toBeInTheDocument()
    expect(portDrawerHarness.viewRender).toHaveBeenCalledWith(expect.objectContaining({
      detailOnly: true,
      initialTarget: {
        kind: 'port',
        value: '3000',
        targetIdentity: portDetailTarget
      }
    }))
    await waitFor(() => expect(usePortStore.getState()).toMatchObject({
      selectedPortTarget: portDetailTarget,
      selectionRevision: 5
    }))

    act(() => usePortStore.getState().selectPortTarget({ ...portDetailTarget, port: 6000, localAddress: '127.0.0.1:6000' }))
    expect(portDrawerHarness.viewRender).toHaveBeenLastCalledWith({ detailOnly: true, initialTarget: undefined })
    act(() => usePortStore.getState().selectPortTarget(portDetailTarget))
    expect(usePortStore.getState().selectionRevision).toBe(7)
    expect(portDrawerHarness.viewRender).toHaveBeenLastCalledWith({ detailOnly: true, initialTarget: undefined })
    act(() => usePortStore.getState().selectPortTarget(null))
    expect(screen.getByTestId('detail-drawer-empty')).toBeInTheDocument()
  })

  it('keeps the newer port selection when a stale detached handoff loses revision CAS', async () => {
    const newerTarget = {
      kind: 'port',
      protocol: 'TCP',
      localAddress: '127.0.0.1:6000',
      port: 6000,
      owner: { kind: 'process', pid: 6006, processStartedAt: 6_000 }
    } as const
    const staleTarget = {
      kind: 'port',
      protocol: 'TCP',
      localAddress: '127.0.0.1:5000',
      port: 5000,
      owner: { kind: 'process', pid: 5005, processStartedAt: 5_000 }
    } as const
    usePortStore.setState({
      selectedPort: newerTarget.port,
      selectedPortTarget: newerTarget,
      selectedPortHint: null,
      selectionRevision: 6
    })
    const handoffState: PopoutHandoffState = {
      schemaVersion: 1,
      kind: 'drawer',
      state: {
        ...createDefaultDrawerStateMap(100).right,
        open: true,
        contentId: 'monitor.port-detail'
      },
      portDetailTarget: staleTarget,
      portSelectionRevision: 5
    }

    render(<PortDetailDrawerContent handoffState={handoffState} />)

    expect(await screen.findByTestId('mock-port-detail-view')).toBeInTheDocument()
    await waitFor(() => expect(usePortStore.getState()).toMatchObject({
      selectedPort: newerTarget.port,
      selectedPortTarget: newerTarget,
      selectionRevision: 6
    }))
    expect(portDrawerHarness.viewRender.mock.calls.some(([props]) => props.initialTarget !== undefined)).toBe(false)
  })

  it('exposes a stable test handle so a missing version bridge does not throw', async () => {
    Object.assign(window.devhub, {
      system: {
        getVersion: vi.fn(async () => { throw new Error('boom') })
      }
    })
    render(<VersionBannerDrawerContent />)
    await waitFor(() => expect(screen.getAllByText('unknown').length).toBeGreaterThan(0))
  })
})

describe('R3.5 unified popout manager', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'devhub', { configurable: true, value: {} })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('lists BrowserWindows and ignores retired local-float records', async () => {
    Object.assign(window.devhub, {
      r8: {
        popout: {
          list: vi.fn(async () => [
            browserPopoutFixture({ windowId: 'popout-process', mode: 'browserwindow', surface: 'process' }),
            browserPopoutFixture({
              windowId: 'popout-morph',
              mode: 'floating',
              surface: 'drawer',
              targetId: 'contentId:monitor.port-detail',
              target: { kind: 'drawer', contentId: 'monitor.port-detail' },
              presentationKey: 'drawer@v1:test',
              targetState: 'resolved',
              title: 'Drawer morph'
            }),
            browserPopoutFixture({
              windowId: 'popout-floating-handoff',
              surface: 'drawer',
              targetId: 'contentId:terminal',
              target: { kind: 'drawer', contentId: 'terminal' },
              presentationKey: 'drawer@v1:floating-handoff',
              targetState: 'resolved',
              title: 'Legacy floating handoff',
              handoffState: {
                schemaVersion: 1,
                kind: 'drawer',
                state: {
                  slot: 'floating',
                  open: true,
                  pinned: false,
                  contentId: 'terminal',
                  scope: 'global',
                  updatedAt: 1
                }
              }
            })
          ]),
          close: vi.fn(async (windowId: string) => ({ success: true, windowId })),
          create: vi.fn(async () => browserPopoutFixture())
        }
      }
    })

    await renderPopoutManager()

    // BrowserWindow panel popout exposes focus / recall / close.
    expect(await screen.findByTestId('popout-focus-popout-process')).toBeInTheDocument()
    expect(screen.getByTestId('popout-return-drawer-popout-process')).toBeInTheDocument()
    expect(screen.getByTestId('popout-close-popout-process')).toBeInTheDocument()
    expect(screen.queryByText('Drawer morph')).not.toBeInTheDocument()
    expect(screen.queryByText('Legacy floating handoff')).not.toBeInTheDocument()
    expect(screen.queryByTestId('popout-return-drawer-popout-morph')).not.toBeInTheDocument()
    expect(screen.queryByTestId('popout-focus-popout-morph')).not.toBeInTheDocument()
  })

  it('keeps exact-window focus and close for an unresolved legacy target without unsafe recall', async () => {
    const controlWindow = vi.fn(async (windowId: string, action: 'focus') => ({
      success: true as const,
      windowId,
      action,
      maximized: false
    }))
    Object.assign(window.devhub, {
      r8: {
        popout: {
          // A weak legacy target cannot be matched to a unique live window.
          list: vi.fn(async () => [
            browserPopoutFixture({
              windowId: 'popout-port',
              mode: 'browserwindow',
              surface: 'port',
              targetId: 8080,
              target: undefined,
              presentationKey: undefined,
              targetState: 'unresolved',
              title: 'DevHub port 8080'
            })
          ]),
          close: vi.fn(async (windowId: string) => ({ success: true, windowId })),
          controlWindow
        }
      }
    })

    await renderPopoutManager()

    expect(await screen.findByText('DevHub port 8080')).toBeInTheDocument()
    // Exact windowId focus and close remain available; recall cannot bind a weak target.
    expect(screen.getByTestId('popout-close-popout-port')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('popout-focus-popout-port'))
    await waitFor(() => expect(controlWindow).toHaveBeenCalledWith('popout-port', 'focus'))
    expect(screen.queryByTestId('popout-return-drawer-popout-port')).not.toBeInTheDocument()
  })

  it('recalls a drawer popout to its stored non-default slot', async () => {
    const drawerState = {
      ...createDefaultDrawerStateMap(100).right,
      open: true,
      contentId: 'terminal' as const
    }
    const morphFromPopout = vi.fn(async () => ({ drawerState }))
    Object.assign(window.devhub, {
      r8: {
        drawer: { morphFromPopout },
        popout: {
          list: vi.fn(async () => [browserPopoutFixture({
            windowId: 'popout-terminal-right',
            surface: 'drawer',
            targetId: 'contentId:terminal',
            target: { kind: 'drawer', contentId: 'terminal' },
            presentationKey: 'drawer@v1:terminal',
            handoffState: { schemaVersion: 1, kind: 'drawer', state: drawerState }
          })])
        }
      }
    })

    await renderPopoutManager()
    await act(async () => {
      fireEvent.click(await screen.findByTestId('popout-return-drawer-popout-terminal-right'))
    })

    await waitFor(() => expect(morphFromPopout).toHaveBeenCalledWith('popout-terminal-right', 'right'))
  })

  it('focuses a strictly resolved port BrowserWindow by windowId and retains strict recall', async () => {
    const target: PopoutTarget = {
      kind: 'port',
      protocol: 'TCP',
      localAddress: '0.0.0.0',
      port: 8080,
      owner: { kind: 'ownerless' }
    }
    const popout = browserPopoutFixture({
      windowId: 'popout-port-resolved',
      surface: 'port',
      targetId: 'port:8080',
      target,
      presentationKey: createPopoutPresentationKey('port', target),
      route: '/monitor?tab=port&port=8080',
      title: 'DevHub port 8080'
    })
    const controlWindow = vi.fn(async (windowId: string, action: 'focus') => ({
      success: true as const,
      windowId,
      action,
      maximized: false
    }))
    Object.assign(window.devhub, {
      r8: {
        popout: {
          list: vi.fn(async () => [popout]),
          close: vi.fn(async (windowId: string) => ({ success: true, windowId })),
          controlWindow
        }
      }
    })

    await renderPopoutManager()
    fireEvent.click(await screen.findByTestId('popout-focus-popout-port-resolved'))

    await waitFor(() => expect(controlWindow).toHaveBeenCalledWith('popout-port-resolved', 'focus'))
    expect(screen.getByTestId('popout-return-drawer-popout-port-resolved')).toBeInTheDocument()
    expect(screen.getByTestId('popout-close-popout-port-resolved')).toBeInTheDocument()
  })

  it('keeps the BrowserWindow record visible and reports an exact focus-control failure', async () => {
    const popout = browserPopoutFixture({
      windowId: 'popout-focus-failed',
      mode: 'browserwindow',
      surface: 'process',
      title: 'Process window still available'
    })
    const controlWindow = vi.fn(async () => {
      throw new Error('E_NOT_READY:popout window')
    })
    Object.assign(window.devhub, {
      r8: {
        popout: {
          list: vi.fn(async () => [popout]),
          close: vi.fn(async (windowId: string) => ({ success: true, windowId })),
          controlWindow
        }
      }
    })

    await renderPopoutManager()
    fireEvent.click(await screen.findByTestId('popout-focus-popout-focus-failed'))

    expect(await screen.findByText(
      '独立窗口 popout-focus-failed 置前失败：E_NOT_READY:popout window'
    )).toBeInTheDocument()
    expect(screen.getByText('Process window still available')).toBeInTheDocument()
    expect(screen.getByTestId('popout-close-popout-focus-failed')).toBeInTheDocument()
  })

})
