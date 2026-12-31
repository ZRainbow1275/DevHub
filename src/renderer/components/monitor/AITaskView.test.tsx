import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nextProvider } from 'react-i18next'
import type { AITask, AITaskHistory, AITaskStatistics, AIWindowAlias, TimelineEntry } from '@shared/types-extended'
import { useAITaskStore } from '../../stores/aiTaskStore'
import { useAliasStore } from '../../stores/aliasStore'
import { useScannerStore } from '../../stores/scannerStore'
import { useTabSessionStore } from '../../stores/tabSessionStore'
import { __resetPanelPopoutListStoreForTests } from '../../stores/panelPopoutListStore'
import { ToastProvider } from '../ui/Toast'
import i18n from '../../i18n'
import { AITaskView } from './AITaskView'
import type { DetachableViewProps } from '../popout/detachable-registry'
import type {
  AITaskWindowResponse,
  AITaskWindowTarget,
  BrowserPopout
} from '@shared/schemas/r8-runtime'

vi.mock('./AITerminalPanel', () => ({
  AITerminalPanel: ({
    task,
    managedSessionId,
    cwd,
    active,
    onClose
  }: {
    task?: AITask
    managedSessionId?: string
    cwd?: string
    active?: boolean
    onClose: () => void
  }) => (
    <div
      data-testid="ai-terminal-panel"
      data-cwd={cwd}
      data-managed-session-id={managedSessionId}
      data-active={active}
    >
      {task ? `terminal-pid-${task.pid}` : `terminal-managed-${managedSessionId}`}
      <textarea aria-label="terminal-input-draft" />
      <button type="button" onClick={onClose}>close-terminal</button>
    </div>
  )
}))

const originalCaptureCurrent = useTabSessionStore.getState().captureCurrent

interface TestAITaskApi {
  focus: ReturnType<typeof vi.fn<(target: AITaskWindowTarget) => Promise<AITaskWindowResponse>>>
  getAll: ReturnType<typeof vi.fn<() => Promise<AITask[]>>>
  getHistory: ReturnType<typeof vi.fn<(limit?: number) => Promise<AITaskHistory[]>>>
  getStatistics: ReturnType<typeof vi.fn<() => Promise<AITaskStatistics>>>
  getTimeline: ReturnType<typeof vi.fn<(taskId: string) => Promise<TimelineEntry[]>>>
  onStarted: ReturnType<typeof vi.fn<() => undefined>>
  onStatusChanged: ReturnType<typeof vi.fn<() => undefined>>
  onCompleted: ReturnType<typeof vi.fn<() => undefined>>
}

interface TestAIAliasApi {
  getAll: ReturnType<typeof vi.fn<() => Promise<AIWindowAlias[]>>>
  set: ReturnType<typeof vi.fn<(alias: AIWindowAlias) => Promise<boolean>>>
  remove: ReturnType<typeof vi.fn<(aliasId: string) => Promise<boolean>>>
  rename: ReturnType<typeof vi.fn<(aliasId: string, newName: string) => Promise<boolean>>>
}

interface TestDevhubApi {
  aiTask: TestAITaskApi
  aiAlias: TestAIAliasApi
}

function devhubApi(): TestDevhubApi {
  return window.devhub as unknown as TestDevhubApi
}

function createTask(index: number): AITask {
  const now = Date.now()
  const toolTypes: AITask['toolType'][] = ['codex', 'claude-code', 'gemini-cli', 'cursor']
  return {
    id: `task-${index}`,
    toolType: toolTypes[index % toolTypes.length],
    pid: 4100 + index,
    windowHwnd: 9000 + index,
    startTime: now - (60_000 + index * 1000),
    status: {
      state: 'running',
      phase: 'coding',
      phaseLabel: '编码中',
      currentAction: `处理第 ${index} 个真实任务`,
      lastActivity: now - 5000,
      progressEstimate: {
        percentage: Math.min(95, 20 + index),
        phase: 'coding',
        phaseLabel: '编码中',
        elapsed: 60_000,
        estimatedRemaining: 30_000,
        confidence: 0.95,
        basis: 'explicit'
      }
    },
    monitorState: 'coding',
    alias: `AI 任务 ${index}`,
    metrics: {
      cpuHistory: [1, 3 + index, 2 + index],
      currentCpu: 2 + index,
      currentMemoryMB: 256 + index,
      memoryHistory: [250 + index, 256 + index],
      processCount: 2,
      resourceSource: 'process-tree',
      resourceUpdatedAt: now,
      outputLineCount: 100 + index,
      lastOutputTime: now - 2000,
      idleDuration: 0,
      outputRate: 512 + index
    },
    detectionSignals: {
      completionScore: 0.35,
      phaseConfidence: 0.91,
      activeIndicators: ['cli_parse'],
      inConfirmationWindow: false
    }
  }
}

const timeline: TimelineEntry[] = [
  {
    timestamp: new Date(Date.now() - 120_000).toISOString(),
    status: 'thinking',
    monitorState: 'thinking',
    duration: 30,
    detail: '读取上下文'
  },
  {
    timestamp: new Date(Date.now() - 90_000).toISOString(),
    status: 'coding',
    monitorState: 'coding',
    duration: 90,
    detail: '执行真实任务'
  }
]

const statistics: AITaskStatistics = {
  totalTasks: 12,
  currentTasks: 3,
  workingTasks: 3,
  idleTasks: 0,
  historyTasks: 9,
  completedTasks: 8,
  errorTasks: 1,
  avgDuration: 120_000,
  currentCpu: 18,
  averageCpu: 6,
  currentMemoryMB: 1536,
  averageMemoryMB: 512,
  byTool: {
    codex: 4,
    'claude-code': 3,
    'gemini-cli': 3,
    antigravity: 0,
    cursor: 2,
    opencode: 0,
    aider: 0,
    windsurf: 0,
    'continue-dev': 0,
    cline: 0,
    other: 0
  }
}

function installAiTaskBridge(tasks: AITask[]) {
  devhubApi().aiTask = {
    focus: vi.fn(async () => ({
      success: true,
      hwnd: tasks[0]?.windowHwnd ?? null,
    })),
    getAll: vi.fn(async () => tasks),
    getHistory: vi.fn(async () => []),
    getStatistics: vi.fn(async () => statistics),
    getTimeline: vi.fn(async () => timeline),
    onStarted: vi.fn(() => undefined),
    onStatusChanged: vi.fn(() => undefined),
    onCompleted: vi.fn(() => undefined)
  }
  devhubApi().aiAlias = {
    getAll: vi.fn(async () => []),
    set: vi.fn(async () => true),
    remove: vi.fn(async () => true),
    rename: vi.fn(async () => true)
  }
}

function renderAITaskView(
  tasks: AITask[],
  props: DetachableViewProps & {
    openManagedSessionId?: string
    onManagedSessionConsumed?: () => void
    active?: boolean
  } = {}
) {
  installAiTaskBridge(tasks)
  render(
    <I18nextProvider i18n={i18n}>
      <ToastProvider>
        <AITaskView {...props} />
      </ToastProvider>
    </I18nextProvider>
  )
}

beforeEach(async () => {
  await i18n.changeLanguage('zh-CN')
  useAITaskStore.setState({
    activeTasks: [],
    history: [],
    statistics: null,
    selectedTaskId: null,
    selectedHistoryEventId: null,
    detectionConfigs: {}
  })
  useAliasStore.setState({ aliases: [] })
  useScannerStore.setState(state => ({
    aiTasks: [],
    scannerStatus: {
      ...state.scannerStatus,
      aiTasks: { ready: false, count: 0, error: null }
    }
  }))
  useTabSessionStore.setState({ captureCurrent: originalCaptureCurrent })
  __resetPanelPopoutListStoreForTests()
  delete (window.devhub as unknown as { r8?: unknown }).r8
  vi.useRealTimers()
})

afterEach(() => {
  window.history.replaceState(null, '', '/')
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('AITaskView monitor views', () => {
  it('switches content tabs without duplicate history or statistics requests', async () => {
    renderAITaskView([createTask(1)])
    await screen.findByTestId('ai-task-card')
    const sessionTab = screen.getByRole('button', { name: /会话 \(1\)/ })
    const historyTab = screen.getByRole('button', { name: /历史/ })
    const statisticsTab = screen.getByRole('button', { name: /统计/ })

    expect(sessionTab).toHaveClass('content-tab-transition')
    expect(historyTab).toHaveClass('content-tab-transition')
    expect(statisticsTab).toHaveClass('content-tab-transition')
    expect(screen.getByTestId('ai-task-view')).not.toHaveClass('content-switch-enter')
    const content = screen.getByTestId('ai-task-content')
    const cue = within(content).getByTestId('ai-task-switch-cue')
    expect(cue).toHaveClass('resident-switch-cue', 'pointer-events-none')
    expect(cue).toHaveAttribute('aria-hidden', 'true')
    expect(sessionTab).toHaveAttribute('aria-pressed', 'true')

    historyTab.focus()
    fireEvent.click(historyTab)
    await waitFor(() => expect(devhubApi().aiTask.getHistory).toHaveBeenCalledTimes(1))
    expect(historyTab).toHaveFocus()
    expect(historyTab).toHaveAttribute('aria-pressed', 'true')
    expect(sessionTab).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByTestId('ai-task-content')).toBe(content)
    expect(within(content).getByTestId('ai-task-switch-cue')).not.toBe(cue)
    fireEvent.click(historyTab)
    fireEvent.click(statisticsTab)
    await waitFor(() => expect(devhubApi().aiTask.getStatistics).toHaveBeenCalledTimes(1))

    expect(devhubApi().aiTask.getHistory).toHaveBeenCalledWith(50)
    expect(devhubApi().aiTask.getHistory).toHaveBeenCalledTimes(1)
    expect(devhubApi().aiTask.getStatistics).toHaveBeenCalledTimes(1)
    expect(devhubApi().aiTask.onCompleted).toHaveBeenCalledTimes(1)
  })

  it('uses the AI task event stream instead of starting a duplicate two-second snapshot poll', async () => {
    vi.useFakeTimers()
    renderAITaskView([createTask(1)])

    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(screen.getByTestId('ai-task-card')).toBeInTheDocument()
    expect(devhubApi().aiTask.getAll).toHaveBeenCalledTimes(1)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_000)
    })
    expect(devhubApi().aiTask.getAll).toHaveBeenCalledTimes(1)
  })

  it('hydrates current sessions from the startup scanner without redundant history or statistics IPC', async () => {
    const task = createTask(1)
    useScannerStore.setState(state => ({
      aiTasks: [task],
      scannerStatus: {
        ...state.scannerStatus,
        aiTasks: { ready: true, count: 1, error: null }
      }
    }))

    renderAITaskView([])

    expect(await screen.findByTestId('ai-task-card')).toBeInTheDocument()
    expect(devhubApi().aiTask.getAll).not.toHaveBeenCalled()
    expect(devhubApi().aiTask.getHistory).not.toHaveBeenCalled()
    expect(devhubApi().aiTask.getStatistics).not.toHaveBeenCalled()
  })

  it('scopes selected-history scrolling to this AI view instead of the document', async () => {
    const notificationEventId = '00000000-0000-4000-8000-000000000019'
    const historyEntry: AITaskHistory = {
      id: 'task-history-1',
      notificationEventId,
      toolType: 'codex',
      startTime: 1_000,
      endTime: 2_000,
      duration: 1_000,
      status: 'completed'
    }
    installAiTaskBridge([])
    devhubApi().aiTask.getHistory.mockResolvedValue([historyEntry])
    useAITaskStore.setState({ history: [historyEntry], selectedHistoryEventId: notificationEventId })
    const documentQuerySpy = vi.spyOn(document, 'querySelector')
    const scrollIntoView = Element.prototype.scrollIntoView
    const scrollSpy = vi.fn()
    Element.prototype.scrollIntoView = scrollSpy

    try {
      render(
        <I18nextProvider i18n={i18n}>
          <ToastProvider>
            <AITaskView />
          </ToastProvider>
        </I18nextProvider>
      )

      await waitFor(() => expect(scrollSpy).toHaveBeenCalledTimes(1))
      expect(documentQuerySpy).not.toHaveBeenCalledWith('[data-ai-history-selected="true"]')
    } finally {
      Element.prototype.scrollIntoView = scrollIntoView
    }
  })

  it('hydrates a detached AI window from the authoritative task inventory instead of a stale renderer snapshot', async () => {
    const staleTask = createTask(1)
    const currentTasks = [staleTask, createTask(2)]
    useScannerStore.setState(state => ({
      aiTasks: [staleTask],
      scannerStatus: {
        ...state.scannerStatus,
        aiTasks: { ready: true, count: 1, error: null }
      }
    }))
    window.history.replaceState(null, '', '/?r8PanelPopout=ai-task-detail')

    renderAITaskView(currentTasks)

    await waitFor(() => expect(screen.getAllByTestId('ai-task-card')).toHaveLength(2))
    expect(devhubApi().aiTask.getAll).toHaveBeenCalledTimes(1)
  })

  it('keeps session-local auto names visible when no persistent alias is safe to restore', async () => {
    const task = { ...createTask(1), alias: undefined, autoName: 'Codex CLI-6' }

    renderAITaskView([task])

    expect(await screen.findByText('Codex CLI-6')).toBeInTheDocument()
  })

  it('lets keyboard users focus and select a task card', async () => {
    renderAITaskView([createTask(1), createTask(2)])

    const secondCard = (await screen.findAllByRole('article'))[1]
    secondCard.focus()
    fireEvent.keyDown(secondCard, { key: 'Enter' })

    await waitFor(() => expect(useAITaskStore.getState().selectedTaskId).toBe('task-2'))
    expect(secondCard).toHaveFocus()
  })

  it('shows the working-directory identity so similarly named Codex windows are not confused', async () => {
    const task = { ...createTask(1), workingDir: 'D:/Desktop/CREATOR FOUR' }

    renderAITaskView([task])

    expect(within(await screen.findByTestId('ai-task-card')).getByText('CREATOR FOUR')).toBeInTheDocument()
  })

  it('uses the uniquely bound Windows Terminal title when a cold-start task has no footer cwd', async () => {
    const task = {
      ...createTask(1),
      workingDir: undefined,
      status: {
        ...createTask(1).status,
        currentAction: '[ ! ] Action Required | Inkforge'
      }
    }

    renderAITaskView([task])

    expect(within(await screen.findByTestId('ai-task-card')).getByText('Inkforge')).toBeInTheDocument()
  })

  it('does not repeat the localized state as a second phase badge', async () => {
    renderAITaskView([createTask(1)])

    const card = await screen.findByTestId('ai-task-card')
    expect(within(card).getAllByText('编码中')).toHaveLength(1)
  })

  it('shows the current content activity without fabricating progress', async () => {
    const task = createTask(1)
    task.status.currentAction = 'Inspecting current AI page UI'
    task.contentSignal = {
      available: true,
      progress: null,
      confidence: 0.98,
      phase: 'working',
      spinnerPresent: false,
      excerpt: '• Inspecting current AI page UI (12s • esc to interrupt)',
      activityLabel: 'Inspecting current AI page UI',
      observedAt: Date.now()
    }
    task.status.progressEstimate = {
      percentage: 0,
      phase: 'coding',
      phaseLabel: '编码中',
      elapsed: 60_000,
      confidence: 0.98,
      basis: 'none'
    }

    renderAITaskView([task])

    const card = await screen.findByTestId('ai-task-card')
    expect(within(card).getByText('Inspecting current AI page UI')).toBeInTheDocument()
    expect(within(card).queryByTestId('ai-progress-bar')).not.toBeInTheDocument()
    expect(card).toHaveAttribute('data-progress-mode', 'indeterminate')
  })

  it('does not resurrect a stale content activity after the tracker clears it', async () => {
    const task = createTask(1)
    task.status.currentAction = undefined
    task.contentSignal = {
      available: true,
      progress: null,
      confidence: 0.98,
      phase: 'working',
      spinnerPresent: false,
      excerpt: '• Historical action (12s • esc to interrupt)',
      activityLabel: 'Historical action',
      observedAt: Date.now() - 60_000
    }

    renderAITaskView([task])

    const card = await screen.findByTestId('ai-task-card')
    expect(within(card).queryByText('Historical action')).not.toBeInTheDocument()
  })

  it('shares one duration clock across all visible task cards instead of one interval per card', async () => {
    vi.useFakeTimers()
    const setIntervalSpy = vi.spyOn(window, 'setInterval')
    renderAITaskView(Array.from({ length: 12 }, (_, index) => createTask(index + 1)))

    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(screen.getAllByTestId('ai-task-card')).toHaveLength(12)
    expect(setIntervalSpy.mock.calls.filter(([, delay]) => delay === 1_000)).toHaveLength(1)
  })

  it('keeps resident AI cards mounted without running their display clock while hidden', async () => {
    vi.useFakeTimers()
    const tasks = Array.from({ length: 4 }, (_, index) => createTask(index + 1))
    useAITaskStore.setState({ activeTasks: tasks })
    const setIntervalSpy = vi.spyOn(window, 'setInterval')

    renderAITaskView(tasks, { active: false })
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(screen.getAllByTestId('ai-task-card')).toHaveLength(4)
    expect(setIntervalSpy.mock.calls.filter(([, delay]) => delay === 1_000)).toHaveLength(0)
    expect(devhubApi().aiTask.onStatusChanged).not.toHaveBeenCalled()
  })

  it('turns the terminal into the primary workspace and keeps a compact session switcher', async () => {
    const tasks = [createTask(1), createTask(2)].map((task, index) => ({
      ...task,
      identitySource: 'managed-terminal' as const,
      managedSessionId: `11111111-1111-4111-8111-11111111111${index}`
    }))
    renderAITaskView(tasks, { active: false })

    fireEvent.click(await screen.findByRole('button', { name: 'PID: 4101' }))
    await act(() => import('./AITerminalPanel').then(() => undefined))
    const terminalWorkspace = screen.getByTestId('ai-terminal-workspace')
    expect(terminalWorkspace).toBeInTheDocument()
    const terminalPanel = await screen.findByTestId('ai-terminal-panel')
    expect(terminalPanel).toHaveTextContent('terminal-pid-4101')
    expect(terminalPanel).toHaveAttribute('data-active', 'false')
    expect(screen.queryByTestId('ai-task-card')).not.toBeInTheDocument()
    expect(screen.queryByText('AI 任务追踪')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '历史' })).not.toBeInTheDocument()
    expect(within(terminalWorkspace).getByRole('navigation', { name: '会话 (2)' })).toHaveTextContent('2')

    fireEvent.click(screen.getByTestId('ai-terminal-focus-session-task-2'))
    expect(screen.getByTestId('ai-terminal-panel')).toBe(terminalPanel)
    expect(terminalPanel).toHaveTextContent('terminal-pid-4102')

    fireEvent.click(screen.getByRole('button', { name: 'close-terminal' }))
    expect(screen.queryByTestId('ai-terminal-panel')).not.toBeInTheDocument()
    expect(await screen.findAllByTestId('ai-task-card')).toHaveLength(2)
  })

  it('recalls an external terminal directly without mounting a captured terminal workspace', async () => {
    const task = createTask(1)
    renderAITaskView([task])
    const focus = devhubApi().aiTask.focus

    fireEvent.click(await screen.findByRole('button', { name: 'PID: 4101' }))

    await waitFor(() => expect(focus).toHaveBeenCalledWith({
      taskId: task.id,
      taskStartedAt: task.startTime,
    }))
    expect(screen.queryByTestId('ai-terminal-workspace')).not.toBeInTheDocument()
    expect(screen.queryByTestId('ai-terminal-panel')).not.toBeInTheDocument()
  })

  it('opens a freshly launched managed session by exact id without waiting for task reconciliation', async () => {
    const onManagedSessionConsumed = vi.fn()
    renderAITaskView([], {
      openManagedSessionId: '11111111-1111-4111-8111-111111111111',
      onManagedSessionConsumed
    })

    expect(await screen.findByTestId('ai-terminal-workspace')).toBeInTheDocument()
    expect(screen.getByTestId('ai-terminal-panel')).toHaveTextContent(
      'terminal-managed-11111111-1111-4111-8111-111111111111'
    )
    expect(onManagedSessionConsumed).toHaveBeenCalledOnce()
  })

  it('opens the same managed AI workspace owner on card double-click without a local focus surface', async () => {
    const task = {
      ...createTask(1),
      identitySource: 'managed-terminal' as const,
      managedSessionId: '11111111-1111-4111-8111-111111111111'
    }
    const openPopout = vi.fn(async () => ({} as BrowserPopout))
    Object.assign(window.devhub, {
      r8: {
        panel: {
          openPopout,
          listPopouts: vi.fn(async () => []),
          closePopout: vi.fn(async (windowId: string) => ({ success: true, windowId }))
        }
      }
    })
    renderAITaskView([task])

    const taskCard = await screen.findByTestId('ai-task-card')
    const sourceView = screen.getByTestId('ai-task-view')
    fireEvent.doubleClick(taskCard)

    expect(screen.getByTestId('ai-task-view')).toBe(sourceView)
    expect(screen.getAllByTestId('ai-task-view')).toHaveLength(1)
    expect(await screen.findByTestId('ai-terminal-panel')).toHaveTextContent('terminal-pid-4101')
    expect(screen.getByTestId('ai-terminal-workspace')).toBeInTheDocument()
    expect(screen.queryByTestId('panel-floating-layer')).not.toBeInTheDocument()
    expect(openPopout).not.toHaveBeenCalled()
  })

  it('keeps one terminal attachment and its input draft in the managed workspace', async () => {
    const task = {
      ...createTask(1),
      identitySource: 'managed-terminal' as const,
      managedSessionId: '11111111-1111-4111-8111-111111111111'
    }
    renderAITaskView([task])
    await screen.findByTestId('ai-task-card')
    const sourceView = screen.getByTestId('ai-task-view')

    fireEvent.click(screen.getByRole('button', { name: 'PID: 4101' }))
    const terminal = await screen.findByTestId('ai-terminal-panel')
    const draft = screen.getByRole('textbox', { name: 'terminal-input-draft' })
    fireEvent.change(draft, { target: { value: 'preserve this command' } })
    expect(screen.getByTestId('ai-task-source-surface')).toHaveAttribute('data-detail-presentation', 'docked')
    expect(screen.getByTestId('ai-task-view')).toBe(sourceView)
    expect(screen.getByTestId('ai-terminal-panel')).toBe(terminal)
    expect(screen.getAllByTestId('ai-terminal-panel')).toHaveLength(1)
    expect(screen.getByRole('textbox', { name: 'terminal-input-draft' })).toBe(draft)
    expect(draft).toHaveValue('preserve this command')
    expect(screen.queryByTestId('panel-floating-layer')).not.toBeInTheDocument()
  })

  it('保留显式独立窗口入口并传递任务代际与托管会话身份', async () => {
    const task = {
      ...createTask(1),
      identitySource: 'managed-terminal' as const,
      managedSessionId: '11111111-1111-4111-8111-111111111111'
    }
    const openPopout = vi.fn(async () => ({} as BrowserPopout))
    Object.assign(window.devhub, {
      r8: {
        panel: {
          openPopout,
          listPopouts: vi.fn(async () => [])
        }
      }
    })
    renderAITaskView([task])

    expect(screen.queryByTestId('ai-task-detail-detach-popout')).not.toBeInTheDocument()
    expect(await screen.findByTestId('ai-task-detail-independent-window')).toHaveAttribute('data-local-presentation', 'independent')
    fireEvent.click(screen.getByTestId('ai-task-detail-independent-window'))

    await waitFor(() => expect(openPopout).toHaveBeenCalledWith(
      'ai-task-detail',
      `taskId:${task.id}#startedAt=${task.startTime}`,
      {
        kind: 'ai-task',
        taskId: task.id,
        taskStartedAt: task.startTime,
        managedSessionId: task.managedSessionId
      }
    ))
  })

  it('keeps a managed terminal mounted by stable session id after its tracker row completes', async () => {
    const task = {
      ...createTask(1),
      identitySource: 'managed-terminal' as const,
      managedSessionId: '11111111-1111-4111-8111-111111111111'
    }
    renderAITaskView([task])

    const card = await screen.findByTestId('ai-task-card')
    fireEvent.click(within(card).getByRole('button', { name: '终端' }))
    expect(await screen.findByTestId('ai-terminal-panel')).toHaveAttribute(
      'data-managed-session-id',
      task.managedSessionId
    )

    act(() => {
      useAITaskStore.setState({ activeTasks: [] })
    })

    expect(screen.getByTestId('ai-terminal-panel')).toHaveTextContent(
      `terminal-managed-${task.managedSessionId}`
    )
  })

  it('rebinds a reused task id to the exact current managed session generation', async () => {
    const task = {
      ...createTask(1),
      identitySource: 'managed-terminal' as const,
      managedSessionId: '11111111-1111-4111-8111-111111111111'
    }
    renderAITaskView([task])

    fireEvent.click(within(await screen.findByTestId('ai-task-card')).getByRole('button', { name: '终端' }))
    expect(await screen.findByTestId('ai-terminal-panel')).toHaveAttribute(
      'data-managed-session-id',
      task.managedSessionId
    )

    const replacement = {
      ...task,
      pid: task.pid + 100,
      startTime: task.startTime + 10_000,
      managedSessionId: '11111111-1111-4111-8111-111111111119'
    }
    act(() => {
      useAITaskStore.setState({ activeTasks: [replacement] })
    })

    await waitFor(() => expect(screen.getByTestId('ai-terminal-panel')).toHaveAttribute(
      'data-managed-session-id',
      replacement.managedSessionId
    ))
    expect(screen.getByTestId('ai-terminal-panel')).toHaveTextContent(`terminal-pid-${replacement.pid}`)
  })

  it('restores and focuses the exact external window on card double-click', async () => {
    const task = createTask(1)
    const popout = {
      windowId: 'popout-ai-task-1',
      surface: 'ai-task-detail',
      targetId: 'taskId:task-1',
      mode: 'browserwindow',
      route: '/panel/ai-task-detail',
      title: 'DevHub ai-task-detail',
      pinned: false,
      bounds: null,
      createdAt: Date.now(),
      lastInteractedAt: Date.now(),
      bridgeState: 'connected'
    } as BrowserPopout
    const openPopout = vi.fn(async () => popout)
    const focus = vi.fn(async () => ({
      success: true,
      hwnd: task.windowHwnd ?? null,
    }))
    Object.assign(window.devhub, {
      r8: {
        panel: {
          openPopout,
          listPopouts: vi.fn(async () => []),
          closePopout: vi.fn(async (windowId: string) => ({ success: true, windowId }))
        }
      }
    })
    renderAITaskView([task])
    devhubApi().aiTask.focus = focus

    fireEvent.doubleClick(await screen.findByTestId('ai-task-card'))

    await waitFor(() => expect(focus).toHaveBeenCalledWith({
      taskId: task.id,
      taskStartedAt: task.startTime,
    }))
    expect(openPopout).not.toHaveBeenCalled()
  })

  it('asks the main process to re-resolve an external window even when no HWND is cached', async () => {
    const task = { ...createTask(1), windowHwnd: undefined }
    const openPopout = vi.fn(async () => ({} as BrowserPopout))
    const focus = vi.fn(async () => ({
      success: true,
      hwnd: 9001,
    }))
    Object.assign(window.devhub, {
      r8: {
        panel: {
          openPopout,
          listPopouts: vi.fn(async () => []),
          closePopout: vi.fn(async (windowId: string) => ({ success: true, windowId }))
        }
      }
    })
    renderAITaskView([task])
    devhubApi().aiTask.focus = focus

    fireEvent.doubleClick(await screen.findByTestId('ai-task-card'))

    await waitFor(() => expect(focus).toHaveBeenCalledWith({
      taskId: task.id,
      taskStartedAt: task.startTime,
    }))
    expect(openPopout).not.toHaveBeenCalled()
  })

  it('fails closed without opening a duplicate DevHub window when external recall fails', async () => {
    const task = { ...createTask(1), windowHwnd: undefined }
    const openPopout = vi.fn(async () => ({
      windowId: 'popout-ai-task-1',
      surface: 'ai-task-detail',
      targetId: 'taskId:task-1',
      mode: 'browserwindow',
      route: '/panel/ai-task-detail',
      title: 'DevHub ai-task-detail',
      pinned: false,
      bounds: null,
      createdAt: Date.now(),
      lastInteractedAt: Date.now(),
      bridgeState: 'connected'
    } as BrowserPopout))
    const focus = vi.fn(async () => ({
      success: false,
      hwnd: null,
      error: 'stale HWND',
    }))
    Object.assign(window.devhub, {
      r8: {
        panel: {
          openPopout,
          listPopouts: vi.fn(async () => []),
          closePopout: vi.fn(async (windowId: string) => ({ success: true, windowId }))
        }
      }
    })
    renderAITaskView([task])
    devhubApi().aiTask.focus = focus

    fireEvent.doubleClick(await screen.findByTestId('ai-task-card'))

    await waitFor(() => expect(focus).toHaveBeenCalledWith({
      taskId: task.id,
      taskStartedAt: task.startTime,
    }))
    expect(openPopout).not.toHaveBeenCalled()
    expect(await screen.findByText('stale HWND')).toBeInTheDocument()
  })

  it('opens a targeted DevHub terminal popout for a managed task even if stale HWND data exists', async () => {
    const task = {
      ...createTask(1),
      identitySource: 'managed-terminal' as const,
      windowHwnd: 9001
    }
    const popout = {
      windowId: 'popout-ai-task-1',
      surface: 'ai-task-detail',
      targetId: 'taskId:task-1',
      mode: 'browserwindow',
      route: '/panel/ai-task-detail',
      title: 'DevHub ai-task-detail',
      pinned: false,
      bounds: null,
      createdAt: Date.now(),
      lastInteractedAt: Date.now(),
      bridgeState: 'connected'
    } as BrowserPopout
    const openPopout = vi.fn(async () => popout)
    const focus = vi.fn(async () => ({
      success: true,
      hwnd: task.windowHwnd ?? null,
    }))
    Object.assign(window.devhub, {
      r8: {
        panel: {
          openPopout,
          listPopouts: vi.fn(async () => []),
          closePopout: vi.fn(async (windowId: string) => ({ success: true, windowId }))
        }
      }
    })
    renderAITaskView([task])
    devhubApi().aiTask.focus = focus

    fireEvent.doubleClick(await screen.findByTestId('ai-task-card'))

    expect(await screen.findByTestId('ai-terminal-workspace')).toBeInTheDocument()
    expect(openPopout).not.toHaveBeenCalled()
    expect(focus).not.toHaveBeenCalled()
  })

  it('opens a detached managed AI task target directly as its terminal workspace', async () => {
    const task = {
      ...createTask(2),
      identitySource: 'managed-terminal' as const,
      managedSessionId: '11111111-1111-4111-8111-111111111112'
    }
    renderAITaskView(
      [createTask(1), task],
      { initialTarget: { kind: 'taskId', value: task.id, taskStartedAt: task.startTime } }
    )

    expect(await screen.findByTestId('ai-terminal-workspace')).toBeInTheDocument()
    expect(await screen.findByTestId('ai-terminal-panel')).toHaveTextContent('terminal-pid-4102')
  })

  it('keeps the exact managed session identity when a detached task mounts', async () => {
    const task = {
      ...createTask(2),
      identitySource: 'managed-terminal' as const,
      managedSessionId: '11111111-1111-4111-8111-111111111112'
    }
    renderAITaskView([task], {
      initialTarget: {
        kind: 'taskId',
        value: task.id,
        taskStartedAt: task.startTime,
        targetIdentity: {
          kind: 'ai-task',
          taskId: task.id,
          taskStartedAt: task.startTime,
          managedSessionId: task.managedSessionId
        }
      }
    })
    await act(() => import('./AITerminalPanel').then(() => undefined))

    expect(await screen.findByTestId('ai-terminal-panel')).toHaveAttribute(
      'data-managed-session-id',
      task.managedSessionId
    )
  })

  it('fails closed when a reused task generation points at another managed session', async () => {
    const task = {
      ...createTask(2),
      identitySource: 'managed-terminal' as const,
      managedSessionId: '11111111-1111-4111-8111-111111111112'
    }
    renderAITaskView([task], {
      initialTarget: {
        kind: 'taskId',
        value: task.id,
        taskStartedAt: task.startTime,
        targetIdentity: {
          kind: 'ai-task',
          taskId: task.id,
          taskStartedAt: task.startTime,
          managedSessionId: '11111111-1111-4111-8111-111111111119'
        }
      }
    })

    expect(await screen.findByTestId('ai-task-stale-generation')).toBeInTheDocument()
    expect(screen.queryByTestId('ai-terminal-panel')).not.toBeInTheDocument()
  })

  it('routes detached terminal close through the presentation boundary', async () => {
    const task = {
      ...createTask(2),
      identitySource: 'managed-terminal' as const,
      managedSessionId: '11111111-1111-4111-8111-111111111112'
    }
    const onRequestClose = vi.fn()
    renderAITaskView([task], {
      initialTarget: {
        kind: 'taskId',
        value: task.id,
        taskStartedAt: task.startTime,
        targetIdentity: {
          kind: 'ai-task',
          taskId: task.id,
          taskStartedAt: task.startTime,
          managedSessionId: task.managedSessionId
        }
      },
      onRequestClose
    })

    fireEvent.click(await screen.findByRole('button', { name: 'close-terminal' }))
    expect(onRequestClose).toHaveBeenCalledOnce()
  })

  it('refuses a legacy managed target without an exact task generation', async () => {
    const task = {
      ...createTask(2),
      identitySource: 'managed-terminal' as const,
      managedSessionId: '11111111-1111-4111-8111-111111111112'
    }
    renderAITaskView(
      [task],
      { initialTarget: { kind: 'taskId', value: task.id } }
    )

    expect(await screen.findByTestId('ai-task-stale-generation')).toBeInTheDocument()
    expect(screen.queryByTestId('ai-terminal-workspace')).not.toBeInTheDocument()
    expect(screen.queryByTestId('ai-terminal-panel')).not.toBeInTheDocument()
  })

  it('recalls an external detached target without mounting another terminal workspace', async () => {
    const task = createTask(2)
    renderAITaskView(
      [createTask(1), task],
      { initialTarget: { kind: 'taskId', value: task.id, taskStartedAt: task.startTime } }
    )
    const focus = devhubApi().aiTask.focus

    await waitFor(() => expect(focus).toHaveBeenCalledWith({
      taskId: task.id,
      taskStartedAt: task.startTime,
    }))
    expect(screen.queryByTestId('ai-terminal-workspace')).not.toBeInTheDocument()
    expect(screen.queryByTestId('ai-terminal-panel')).not.toBeInTheDocument()
  })

  it('recalls an external initial target only once across task snapshot refreshes', async () => {
    const task = createTask(2)
    renderAITaskView(
      [task],
      { initialTarget: { kind: 'taskId', value: task.id, taskStartedAt: task.startTime } }
    )
    const focus = devhubApi().aiTask.focus

    await waitFor(() => expect(focus).toHaveBeenCalledTimes(1))
    act(() => {
      useAITaskStore.setState({
        activeTasks: [{
          ...task,
          status: {
            ...task.status,
            currentAction: 'refreshed activity'
          }
        }]
      })
    })

    await waitFor(() => expect(screen.getByText('refreshed activity')).toBeInTheDocument())
    expect(focus).toHaveBeenCalledTimes(1)
  })

  it('refuses to attach an old AI task popout to a reused task id generation', async () => {
    const replacement = createTask(2)
    renderAITaskView(
      [replacement],
      {
        initialTarget: {
          kind: 'taskId',
          value: replacement.id,
          taskStartedAt: replacement.startTime - 1
        }
      }
    )

    expect(await screen.findByTestId('ai-task-stale-generation')).toBeInTheDocument()
    expect(screen.queryByTestId('ai-terminal-workspace')).not.toBeInTheDocument()
    expect(screen.queryByTestId('ai-terminal-panel')).not.toBeInTheDocument()
  })

  it('uses tracker identity cwd and profile for terminal access and Tab capture without an alias', async () => {
    const task = {
      ...createTask(1),
      workingDir: 'D:/work/release-polish',
      profileId: '20000000-0000-4000-8000-000000000001',
      identitySource: 'managed-terminal' as const,
      managedSessionId: '11111111-1111-4111-8111-111111111111'
    }
    const captureCurrent = vi.fn(async () => null)
    useTabSessionStore.setState({ captureCurrent })
    renderAITaskView([task])

    fireEvent.click(await screen.findByRole('button', { name: 'PID: 4101' }))
    expect(screen.getByTestId('ai-terminal-panel')).toHaveAttribute('data-cwd', task.workingDir)

    fireEvent.click(screen.getByRole('button', { name: 'close-terminal' }))
    fireEvent.click(screen.getByTestId('ai-task-save-as-tab'))
    await waitFor(() => expect(captureCurrent).toHaveBeenCalledWith({
      toolType: task.toolType,
      cwd: task.workingDir,
      launchArgs: [],
      extraArgs: [],
      launchTarget: 'managed-workspace',
      profileId: task.profileId
    }))
  })

  it('renders twelve real-shaped active tasks across card, list, and detail views', async () => {
    const tasks = Array.from({ length: 12 }, (_, index) => createTask(index + 1))
    tasks[2] = {
      ...tasks[2],
      identitySource: 'managed-terminal',
      managedSessionId: '11111111-1111-4111-8111-111111111113'
    }
    renderAITaskView(tasks)

    expect(await screen.findByText('12 个会话 · 12 工作中 · 0 空闲/等待 · 0 状态未确认')).toBeInTheDocument()
    expect(await screen.findAllByTestId('ai-task-card')).toHaveLength(12)

    fireEvent.click(screen.getByTestId('ai-task-view-mode-list'))
    const listView = await screen.findByTestId('ai-task-list-view')
    expect(within(listView).getAllByTestId(/^ai-task-list-row-/)).toHaveLength(12)

    fireEvent.click(screen.getByTestId('ai-task-list-row-task-3'))
    fireEvent.click(screen.getByTestId('ai-task-view-mode-detail'))

    const detail = await screen.findByTestId('ai-task-detail-panel')
    expect(screen.getByTestId('ai-task-detail-surface')).toHaveAttribute('data-detail-presentation', 'docked')
    expect(screen.queryByTestId('ai-task-detail-resize-handle')).not.toBeInTheDocument()
    expect(screen.queryByTestId('ai-task-detail-panel-detach')).not.toBeInTheDocument()
    expect(screen.getByTestId('ai-task-detail-panel-independent-window')).toHaveAttribute('data-local-presentation', 'independent')
    expect(screen.queryByTestId('ai-task-detail-detach-popout')).not.toBeInTheDocument()
    expect(detail).toHaveAttribute('data-task-id', 'task-3')
    expect(detail).toHaveAttribute('data-view-kind', 'detail')
    expect(detail).toHaveTextContent('PID：4103')
    expect(detail).toHaveTextContent('输出行数：103')

    fireEvent.click(screen.getByTestId('ai-task-detail-close'))
    expect(screen.queryByTestId('ai-task-detail-panel')).not.toBeInTheDocument()
    expect(await screen.findAllByTestId('ai-task-card')).toHaveLength(12)
  })

  it('does not expose detach controls for an external AI task', async () => {
    renderAITaskView([createTask(1)])

    expect(await screen.findByTestId('ai-task-card')).toBeInTheDocument()
    expect(screen.queryByTestId('ai-task-detail-detach-popout')).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId('ai-task-view-mode-detail'))
    expect(await screen.findByTestId('ai-task-detail-panel')).toBeInTheDocument()
    expect(screen.queryByTestId('ai-task-detail-panel-detach')).not.toBeInTheDocument()
  })

  it('separates the current inventory from genuinely working sessions', async () => {
    const tasks = Array.from({ length: 8 }, (_, index) => createTask(index + 1))
    for (const task of tasks.slice(3)) {
      task.monitorState = 'idle'
      task.status.state = 'idle'
      task.status.progressEstimate = {
        percentage: 0,
        phase: 'thinking',
        phaseLabel: '空闲',
        elapsed: 60_000,
        confidence: 1,
        basis: 'none'
      }
    }
    for (const task of tasks.slice(3, 5)) {
      task.identitySource = 'managed-terminal'
    }
    for (const task of tasks.slice(5)) {
      task.identitySource = 'process'
    }

    renderAITaskView(tasks)

    expect(await screen.findByText('8 个会话 · 3 工作中 · 2 空闲/等待 · 3 状态未确认')).toBeInTheDocument()
    expect(screen.getByText('会话 (8)')).toBeInTheDocument()
    expect(screen.queryByText('全部会话')).not.toBeInTheDocument()
    expect(screen.queryByTestId('ai-task-activity-certainty-stat')).not.toBeInTheDocument()
    expect(screen.getAllByText('状态未确认')).toHaveLength(3)
    expect(screen.getByTestId('ai-task-current-overview')).toHaveClass('ai-hero-stat-grid')
    expect(screen.getByTestId('ai-task-hero-total')).toHaveTextContent('8')
    expect(screen.getByTestId('ai-task-hero-working')).toHaveTextContent('3')
    expect(screen.getByTestId('ai-task-hero-idle')).toHaveTextContent('2')
    expect(screen.getByTestId('ai-task-hero-cpu')).toHaveTextContent('52.0%')
    expect(screen.getByTestId('ai-task-hero-memory')).toHaveTextContent('2.0GB')

    devhubApi().aiTask.getStatistics.mockResolvedValue({
      ...statistics,
      currentTasks: 8,
      workingTasks: 7,
      idleTasks: 1
    })
    fireEvent.click(screen.getByRole('button', { name: '统计' }))
    expect(await screen.findByTestId('ai-task-statistics-current-total')).toHaveTextContent('8')
    expect(await screen.findByTestId('ai-task-statistics-current-working')).toHaveTextContent('3')
    expect(await screen.findByTestId('ai-task-statistics-confirmed-idle')).toHaveTextContent('2')
    expect(screen.getByTestId('ai-task-statistics-tool-codex')).toHaveTextContent('2')
  })

  it('does not call an observed external idle session unconfirmed', async () => {
    const previouslyActive = createTask(1)
    previouslyActive.identitySource = 'process'
    previouslyActive.monitorState = 'idle'
    previouslyActive.status.state = 'idle'
    previouslyActive.everActive = true

    const settledScreen = createTask(2)
    settledScreen.identitySource = 'process'
    settledScreen.monitorState = 'idle'
    settledScreen.status.state = 'idle'
    settledScreen.contentSignal = {
      available: true,
      progress: null,
      confidence: 0.96,
      phase: 'waiting-input',
      spinnerPresent: false,
      excerpt: '› Continue',
      observedAt: Date.now()
    }

    const completedScreen = createTask(3)
    completedScreen.identitySource = 'process'
    completedScreen.monitorState = 'completed'
    completedScreen.status.state = 'completed'
    completedScreen.contentSignal = {
      available: true,
      progress: 1,
      confidence: 0.99,
      phase: 'completed',
      spinnerPresent: false,
      excerpt: 'Done',
      observedAt: Date.now()
    }

    renderAITaskView([previouslyActive, settledScreen, completedScreen])

    expect(await screen.findByText('3 个会话 · 0 工作中 · 3 空闲/等待 · 0 状态未确认')).toBeInTheDocument()
    expect(screen.queryByText('状态未确认')).not.toBeInTheDocument()
    expect(screen.getAllByText('空闲')).toHaveLength(2)
    expect(screen.getByText('已完成')).toBeInTheDocument()
  })

  it('does not present missing, non-finite, or stale resource samples as current totals', async () => {
    const tasks = [createTask(1), createTask(2), createTask(3)]
    tasks[0].metrics.resourceUpdatedAt = Date.now() - 6_000
    tasks[1].metrics.currentCpu = undefined
    tasks[1].metrics.currentMemoryMB = Number.NaN
    tasks[2].metrics.resourceUpdatedAt = Date.now() + 1_000

    renderAITaskView(tasks)

    expect(await screen.findByTestId('ai-task-hero-cpu')).toHaveAttribute('data-unavailable', 'true')
    expect(screen.getByTestId('ai-task-hero-cpu')).toHaveTextContent('不可用')
    expect(screen.getByTestId('ai-task-hero-cpu')).not.toHaveTextContent('0.0%')
    expect(screen.getByTestId('ai-task-hero-memory')).toHaveAttribute('data-unavailable', 'true')
    expect(screen.getByTestId('ai-task-hero-memory')).toHaveTextContent('不可用')

    for (const card of screen.getAllByTestId('ai-task-card')) {
      expect(within(card).getByTestId('ai-task-card-resource-value')).toHaveTextContent('不可用 / 不可用')
    }
    expect(screen.queryByText(/NaN|NaNTB/)).not.toBeInTheDocument()

    fireEvent.click(screen.getByTestId('ai-task-view-mode-list'))
    for (const row of screen.getAllByTestId(/^ai-task-list-row-/)) {
      expect(within(row).getByTestId('ai-task-list-resource')).toHaveTextContent('不可用 / 不可用')
    }
    fireEvent.click(screen.getByTestId('ai-task-list-row-task-1'))
    fireEvent.click(screen.getByTestId('ai-task-view-mode-detail'))
    expect(await screen.findByTestId('ai-task-detail-cpu')).toHaveTextContent('不可用')
    expect(screen.getByTestId('ai-task-detail-memory')).toHaveTextContent('不可用')
    expect(screen.getByTestId('ai-task-detail-process-count')).toHaveTextContent('不可用')
    expect(screen.queryByText(/NaN|NaNTB/)).not.toBeInTheDocument()
  })

  it('accepts a fresh sample that arrives between shared clock ticks', async () => {
    vi.useFakeTimers()
    const task = createTask(1)
    renderAITaskView([task])
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
      await vi.advanceTimersByTimeAsync(500)
    })

    const updatedTask = {
      ...task,
      metrics: {
        ...task.metrics,
        currentCpu: 7,
        currentMemoryMB: 700,
        resourceUpdatedAt: Date.now()
      }
    }
    act(() => useAITaskStore.setState({ activeTasks: [updatedTask] }))

    expect(screen.getByTestId('ai-task-hero-cpu')).toHaveTextContent('7.0%')
    expect(screen.getByTestId('ai-task-hero-memory')).toHaveTextContent('700MB')
    expect(screen.getByTestId('ai-task-card-resource-value')).toHaveTextContent('7.0% / 700MB')
  })

  it('expires current resource totals while every session is idle', async () => {
    vi.useFakeTimers()
    const task = createTask(1)
    task.monitorState = 'idle'
    task.status.state = 'idle'

    renderAITaskView([task])
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(screen.getByTestId('ai-task-hero-cpu')).not.toHaveAttribute('data-unavailable', 'true')

    await act(async () => {
      await vi.advanceTimersByTimeAsync(6_000)
    })

    expect(screen.getByTestId('ai-task-hero-cpu')).toHaveAttribute('data-unavailable', 'true')
    expect(screen.getByTestId('ai-task-hero-memory')).toHaveAttribute('data-unavailable', 'true')
  })

  it('opens the timeline as a gantt-style phase bar from a task card', async () => {
    renderAITaskView([createTask(1)])

    const card = await screen.findByTestId('ai-task-card')
    fireEvent.click(within(card).getByTestId('ai-progress-timeline-toggle'))

    const timelineRoot = await screen.findByTestId('ai-progress-timeline')
    expect(timelineRoot).toHaveAttribute('data-timeline-states', 'thinking,coding')
    expect(screen.getByTestId('ai-progress-gantt-phasebar')).toHaveAttribute('data-phase-count', '2')

    await waitFor(() => expect(devhubApi().aiTask.getTimeline).toHaveBeenCalledWith('task-1'))
  })

  it('localizes detector progress, timeline states, and auto-continue controls in English', async () => {
    await i18n.changeLanguage('en-US')
    const managedTask = createTask(1)
    managedTask.identitySource = 'managed-terminal'
    managedTask.managedSessionId = '11111111-1111-4111-8111-111111111111'
    renderAITaskView([managedTask])

    const card = await screen.findByTestId('ai-task-card')
    const progress = within(card).getByTestId('ai-progress-bar')
    const continueToggle = within(card).getByTestId('request-continue-toggle')

    expect(progress).toHaveTextContent('21%')
    expect(progress).not.toHaveTextContent('Coding')
    expect(progress.textContent).not.toMatch(/[\u3400-\u9fff]/)
    expect(within(card).queryByText('编码中')).not.toBeInTheDocument()
    expect(continueToggle).toHaveTextContent('Continue')
    expect(continueToggle).toHaveAttribute('title', 'Enable auto-continue (first confirmation required)')

    fireEvent.click(within(card).getByTestId('ai-progress-timeline-toggle'))
    const timelineRoot = await screen.findByTestId('ai-progress-timeline')
    expect(timelineRoot).toHaveTextContent('Progress Timeline')
    expect(timelineRoot).toHaveTextContent('Thinking')
    expect(timelineRoot).toHaveTextContent('Coding')
    expect(within(timelineRoot).getByRole('button', { name: 'Refresh' })).toBeInTheDocument()
  })

  it('does not offer terminal-body automation for an external session', async () => {
    const externalTask = createTask(1)
    externalTask.managedSessionId = '11111111-1111-4111-8111-111111111111'
    renderAITaskView([externalTask])

    const card = await screen.findByTestId('ai-task-card')
    expect(within(card).queryByTestId('request-continue-toggle')).not.toBeInTheDocument()
  })
})
