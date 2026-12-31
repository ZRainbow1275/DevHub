import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AITask, AIWindowAlias } from '@shared/types-extended'
import {
  tabGroupSchema,
  tabSessionSchema,
  type TabBatchProgressEvent,
  type TabBatchRelaunchRequest,
  type TabGroup,
  type TabSession
} from '@shared/schemas/tab-session'
import { ToastProvider } from '../../ui/Toast'
import { useTabSessionStore } from '../../../stores/tabSessionStore'
import { TabsView } from './TabsView'

const mockState = vi.hoisted(() => ({
  activeTasks: [] as AITask[],
  aliases: [] as AIWindowAlias[]
}))

vi.mock('../../../hooks/useAITasks', () => ({
  useAITasks: () => ({ activeTasks: mockState.activeTasks })
}))

vi.mock('../../../stores/profileStore', () => {
  const state = {
    l1: { unlocked: false },
    refreshL1: async () => undefined
  }
  return {
    useProfileStore: (selector: (value: typeof state) => unknown) => selector(state)
  }
})

vi.mock('../../../stores/aliasStore', () => {
  return {
    useAliasStore: (selector: (value: { aliases: AIWindowAlias[] }) => unknown) => selector({ aliases: mockState.aliases })
  }
})

function session(id: string, label: string, cwd: string): TabSession {
  return tabSessionSchema.parse({
    id,
    label,
    toolType: 'codex',
    cwd,
    terminalKind: 'cmd',
    status: 'saved',
    sortIndex: 0,
    stableKey: `stable-${id}`,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000
  })
}

function installBridge(initialSessions: TabSession[], initialGroups: TabGroup[] = []) {
  let sessions = initialSessions.map(item => ({ ...item }))
  let groups = initialGroups.map(item => ({ ...item, tabIds: [...item.tabIds] }))
  let progressListener: ((event: TabBatchProgressEvent) => void) | null = null

  const bridge = {
    list: vi.fn(async () => sessions),
    get: vi.fn(async (id: string) => sessions.find(item => item.id === id) ?? null),
    upsert: vi.fn(async (input: TabSession) => input),
    delete: vi.fn(async (id: string) => {
      const before = sessions.length
      sessions = sessions.filter(item => item.id !== id)
      groups = groups.map(group => ({ ...group, tabIds: group.tabIds.filter(tabId => tabId !== id) }))
      return { deleted: sessions.length !== before }
    }),
    reorder: vi.fn(async () => sessions),
    groupList: vi.fn(async () => groups),
    groupUpsert: vi.fn(async (input: TabGroup) => {
      const saved = tabGroupSchema.parse(input)
      const selected = new Set(saved.tabIds)
      groups = [
        ...groups
          .filter(group => group.id !== saved.id)
          .map(group => ({ ...group, tabIds: group.tabIds.filter(tabId => !selected.has(tabId)) })),
        saved
      ]
      sessions = sessions.map(item => ({
        ...item,
        groupId: selected.has(item.id) ? saved.id : item.groupId === saved.id ? undefined : item.groupId
      }))
      return saved
    }),
    groupDelete: vi.fn(async (id: string) => {
      const before = groups.length
      groups = groups.filter(group => group.id !== id)
      sessions = sessions.map(item => item.groupId === id ? { ...item, groupId: undefined } : item)
      return { deleted: groups.length !== before }
    }),
    captureCurrent: vi.fn(async () => sessions[0]),
    relaunch: vi.fn(async () => ({ total: 0, launched: 0, reattached: 0, failed: 0, items: [] })),
    batchEstimate: vi.fn(async (request: TabBatchRelaunchRequest) => ({ launchCount: request.tabIds.length, dangerCount: 0 })),
    batchRelaunch: vi.fn(async (request: TabBatchRelaunchRequest) => {
      const items = request.tabIds.map((tabId, index) => ({
        tabId,
        outcome: index === 0 ? 'launched' as const : 'reattached' as const,
        degradedDanger: false
      }))
      items.forEach((item, index) => progressListener?.({
        batchId: '90000000-0000-4000-8000-000000000001',
        tabId: item.tabId,
        outcome: item.outcome,
        index: index + 1,
        total: items.length,
        degradedDanger: false
      }))
      return {
        total: items.length,
        launched: items.filter(item => item.outcome === 'launched').length,
        reattached: items.filter(item => item.outcome === 'reattached').length,
        failed: 0,
        items
      }
    }),
    listRecoverable: vi.fn(async () => ({ dirty: false, sessions: [] })),
    recover: vi.fn(async () => ({ total: 0, launched: 0, reattached: 0, failed: 0, items: [] })),
    onBatchProgress: vi.fn((listener: (event: TabBatchProgressEvent) => void) => {
      progressListener = listener
      return () => { progressListener = null }
    })
  }

  ;(window as unknown as { devhub: { r8: { tab: typeof bridge } } }).devhub = { r8: { tab: bridge } }
  return bridge
}

beforeEach(() => {
  mockState.activeTasks = []
  mockState.aliases = []
  useTabSessionStore.setState({ sessions: [], groups: [], hydrated: false, error: null })
})

describe('TabsView worksets', () => {
  it('does not expose the retired monitor-toolbar detach action', async () => {
    installBridge([])

    render(
      <ToastProvider>
        <TabsView />
      </ToastProvider>
    )

    expect(await screen.findByTestId('tabs-view')).toBeInTheDocument()
    expect(screen.queryByTestId('tabs-view-detach')).not.toBeInTheDocument()
  })

  it('creates, launches, reports, and deletes a real saved-session workset', async () => {
    const alpha = session('10000000-0000-4000-8000-000000000001', 'Codex alpha', 'C:/repo/alpha')
    const beta = session('10000000-0000-4000-8000-000000000002', 'Codex beta', 'C:/repo/beta')
    const bridge = installBridge([alpha, beta])

    render(
      <ToastProvider>
        <TabsView />
      </ToastProvider>
    )

    expect(screen.getByTestId('workset-layout')).toHaveClass('overflow-y-auto', 'overscroll-contain')

    fireEvent.click(await screen.findByRole('button', { name: '新建任务组' }))
    fireEvent.change(screen.getByTestId('workset-name-input'), { target: { value: '发布前检查' } })
    fireEvent.click(screen.getByTestId('workset-save'))

    const title = await screen.findByText('发布前检查')
    expect(bridge.groupUpsert).toHaveBeenCalledWith(expect.objectContaining({
      name: '发布前检查',
      tabIds: [alpha.id, beta.id]
    }))

    const card = title.closest('article')
    if (!card) throw new Error('workset card was not rendered')
    fireEvent.click(within(card).getByRole('button', { name: '启动或重连此组' }))
    await waitFor(() => expect(bridge.batchEstimate).toHaveBeenCalledWith(expect.objectContaining({
      tabIds: [alpha.id, beta.id],
      groupId: expect.any(String)
    })))
    fireEvent.click(screen.getByTestId('relaunch-confirm'))

    expect(await screen.findByTestId('workset-last-result')).toHaveTextContent('已启动')
    expect(screen.getByTestId('workset-last-result')).toHaveTextContent('已重连')

    fireEvent.click(within(card).getByRole('button', { name: '删除任务组' }))
    fireEvent.click(screen.getByTestId('workset-delete-confirm'))
    await waitFor(() => expect(screen.queryByText('发布前检查')).not.toBeInTheDocument())
    expect(useTabSessionStore.getState().sessions).toHaveLength(2)
    expect(bridge.groupDelete).toHaveBeenCalledTimes(1)
  })

  it('captures the tracker cwd and profile directly when no alias exists', async () => {
    const existing = session('10000000-0000-4000-8000-000000000003', 'Codex release', 'D:/work/release')
    const bridge = installBridge([existing])
    mockState.activeTasks = [{
      id: 'session-release',
      toolType: 'codex',
      pid: 7711,
      startTime: 1_700_000_000_000,
      workingDir: 'D:/work/release',
      profileId: '20000000-0000-4000-8000-000000000001',
      status: { state: 'idle', lastActivity: 1_700_000_001_000 },
      metrics: {
        cpuHistory: [],
        outputLineCount: 0,
        lastOutputTime: 1_700_000_001_000,
        idleDuration: 0
      }
    }]

    render(
      <ToastProvider>
        <TabsView />
      </ToastProvider>
    )

    fireEvent.click(await screen.findByTestId('tab-capture-current'))
    await waitFor(() => expect(bridge.captureCurrent).toHaveBeenCalledWith({
      toolType: 'codex',
      cwd: 'D:/work/release',
      launchArgs: [],
      extraArgs: [],
      launchTarget: 'managed-workspace',
      profileId: '20000000-0000-4000-8000-000000000001'
    }))
  })
})
