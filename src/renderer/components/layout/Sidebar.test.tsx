import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Sidebar } from './Sidebar'
import { useProcessStore } from '../../stores/processStore'
import { usePortStore } from '../../stores/portStore'
import { useWindowStore } from '../../stores/windowStore'
import { useAITaskStore } from '../../stores/aiTaskStore'

const mocks = vi.hoisted(() => ({
  drawerSetContent: vi.fn(async () => undefined),
  drawerSetOpen: vi.fn(async () => undefined),
  drawerFocusSlot: vi.fn(),
  drawerStates: {
    top: { open: false, contentId: 'notifications.top' },
    right: { open: false, contentId: 'monitor.port-detail' },
    bottom: { open: false, contentId: 'terminal' }
  },
  projectState: {
    filter: { tag: null, group: null },
    projects: [],
    setGroupFilter: vi.fn(),
    setTagFilter: vi.fn(),
    updateProject: vi.fn()
  }
}))

vi.mock('../../stores/projectStore', () => ({
  useProjectStore: (selector: (state: typeof mocks.projectState) => unknown) => selector(mocks.projectState)
}))

vi.mock('../../stores/drawerStore', () => ({
  useDrawerStore: (selector: (state: {
    setContent: typeof mocks.drawerSetContent
    setOpen: typeof mocks.drawerSetOpen
    focusSlot: typeof mocks.drawerFocusSlot
    states: typeof mocks.drawerStates
  }) => unknown) => selector({ setContent: mocks.drawerSetContent, setOpen: mocks.drawerSetOpen, focusSlot: mocks.drawerFocusSlot, states: mocks.drawerStates })
}))

vi.mock('../../hooks/useProjects', () => ({
  commitProjectMutation: (mutation: () => void) => mutation(),
  useProjects: () => ({
    getGroupStats: () => ({ running: 0, total: 0 }),
    getTagStats: () => ({ running: 0, total: 0 }),
    startByTag: vi.fn(),
    startGroup: vi.fn(),
    stopByTag: vi.fn(),
    stopGroup: vi.fn()
  })
}))

vi.mock('../../hooks/useWindowSize', () => ({
  useWindowSize: () => ({ height: 800, width: 1200 })
}))

vi.mock('../../hooks/useT', () => ({
  useT: () => ({
    t: (key: string, fallback = '') => ({
      'dashboard.metrics.notifications': '通知',
      'monitor.aiTask.view.detail': '详情',
      'settings.profile.launcher.terminal': '终端'
    })[key] ?? fallback
  })
}))

vi.mock('../ui/Toast', () => ({
  useToast: () => ({ showToast: vi.fn() })
}))

describe('Sidebar drawer launcher', () => {
  beforeEach(() => {
    mocks.drawerSetContent.mockClear()
    mocks.drawerSetOpen.mockClear()
    mocks.drawerFocusSlot.mockClear()
    for (const state of Object.values(mocks.drawerStates)) state.open = false
    useProcessStore.getState().selectProcess(null)
    usePortStore.setState({ selectedPortTarget: null })
    useWindowStore.setState({ selectedWindowSnapshot: null })
    useAITaskStore.setState({ selectedTaskId: null })
    localStorage.clear()
  })

  it('chooses the most recent exact selection instead of always opening an unselected port', () => {
    render(<Sidebar onSettingsClick={vi.fn()} />)
    act(() => {
      usePortStore.getState().selectPortTarget({ kind: 'port', protocol: 'TCP', port: 3000, localAddress: '127.0.0.1', owner: { kind: 'ownerless' } })
      useProcessStore.getState().setProcesses([{ pid: 42, name: 'node.exe', command: 'node', cpu: 0, memory: 1, status: 'running', startTime: 1, startTimeReal: 1000, type: 'dev-server' }])
      useProcessStore.getState().selectProcess(42)
    })
    fireEvent.click(screen.getByTestId('drawer-launcher-toggle'))
    fireEvent.click(screen.getByTestId('open-drawer-right'))
    expect(mocks.drawerSetContent).toHaveBeenLastCalledWith('right', 'monitor.process-detail')
    act(() => useProcessStore.getState().selectProcess(null))
    fireEvent.click(screen.getByTestId('drawer-launcher-toggle'))
    fireEvent.click(screen.getByTestId('open-drawer-right'))
    expect(mocks.drawerSetContent).toHaveBeenLastCalledWith('right', 'monitor.port-detail')
    act(() => usePortStore.getState().selectPortTarget(null))
    fireEvent.click(screen.getByTestId('drawer-launcher-toggle'))
    fireEvent.click(screen.getByTestId('open-drawer-right'))
    expect(mocks.drawerSetContent).toHaveBeenLastCalledWith('right', 'monitor.detail-selection')
  })

  it('lets the launcher foreground or close a background drawer without changing its content', () => {
    mocks.drawerStates.top.open = true
    render(<Sidebar onSettingsClick={vi.fn()} />)
    fireEvent.click(screen.getByTestId('drawer-launcher-toggle'))
    fireEvent.click(screen.getByTestId('open-drawer-top'))
    expect(mocks.drawerFocusSlot).toHaveBeenCalledWith('top')
    expect(mocks.drawerSetContent).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('drawer-launcher-toggle'))
    fireEvent.click(screen.getByTestId('close-drawer-top'))
    expect(mocks.drawerSetOpen).toHaveBeenCalledWith('top', false)
  })

  it('requires explicit opening, has a generated solid background and returns keyboard focus', () => {
    render(<Sidebar onSettingsClick={vi.fn()} />)
    const toggle = screen.getByTestId('drawer-launcher-toggle')
    fireEvent.mouseEnter(toggle)
    fireEvent.focus(toggle)
    expect(screen.queryByTestId('drawer-launcher-panel')).not.toBeInTheDocument()
    fireEvent.click(toggle)
    expect(screen.getByTestId('drawer-launcher-panel')).toHaveClass('bg-surface-950')
    expect(screen.getByTestId('open-drawer-top')).toHaveFocus()
    fireEvent.keyDown(screen.getByTestId('open-drawer-top'), { key: 'ArrowDown' })
    expect(screen.getByTestId('open-drawer-right')).toHaveFocus()
    fireEvent.keyDown(screen.getByTestId('open-drawer-right'), { key: 'Escape' })
    expect(screen.queryByTestId('drawer-launcher-panel')).not.toBeInTheDocument()
    expect(toggle).toHaveFocus()
    fireEvent.keyDown(toggle, { key: 'ArrowUp' })
    expect(screen.getByTestId('drawer-launcher-close-all')).toHaveFocus()
    fireEvent.keyDown(screen.getByTestId('drawer-launcher-close-all'), { key: 'Tab' })
    expect(screen.queryByTestId('drawer-launcher-panel')).not.toBeInTheDocument()
    expect(toggle).toHaveFocus()
    fireEvent.click(toggle)
    fireEvent.click(toggle)
    expect(screen.queryByTestId('drawer-launcher-panel')).not.toBeInTheDocument()
  })

  it('opens only Notifications, Details, and Terminal while close-all still covers four slots', () => {
    render(<Sidebar onSettingsClick={vi.fn()} />)
    const toggle = screen.getByTestId('drawer-launcher-toggle')

    fireEvent.click(toggle)
    expect(screen.getByTestId('drawer-launcher-panel').querySelectorAll('[data-testid^="open-drawer-"]'))
      .toHaveLength(3)
    expect(screen.getByTestId('open-drawer-top')).toHaveAccessibleName('通知')
    expect(screen.getByTestId('open-drawer-right')).toHaveAccessibleName('详情')
    expect(screen.getByTestId('open-drawer-bottom')).toHaveAccessibleName('终端')
    expect(screen.queryByTestId('open-drawer-statusbar')).not.toBeInTheDocument()

    fireEvent.click(screen.getByTestId('open-drawer-top'))
    fireEvent.click(toggle)
    fireEvent.click(screen.getByTestId('open-drawer-right'))
    fireEvent.click(toggle)
    fireEvent.click(screen.getByTestId('open-drawer-bottom'))

    expect(mocks.drawerSetContent.mock.calls).toEqual([
      ['top', 'notifications.top'],
      ['right', 'monitor.detail-selection'],
      ['bottom', 'terminal']
    ])

    fireEvent.click(toggle)
    fireEvent.click(screen.getByTestId('drawer-launcher-close-all'))
    expect(mocks.drawerSetOpen.mock.calls).toEqual([
      ['top', false],
      ['right', false],
      ['bottom', false],
      ['statusbar', false]
    ])
  })

  it('keeps the approved Chinese and English functional labels in i18n', () => {
    const loadLabels = (locale: string) => {
      const catalog = JSON.parse(readFileSync(
        resolve(process.cwd(), `src/renderer/i18n/${locale}.json`),
        'utf8'
      )) as {
        dashboard: { metrics: { notifications: string } }
        monitor: { aiTask: { view: { detail: string } } }
        settings: { profile: { launcher: { terminal: string } } }
      }
      return {
        notifications: catalog.dashboard.metrics.notifications,
        details: catalog.monitor.aiTask.view.detail,
        terminal: catalog.settings.profile.launcher.terminal
      }
    }

    expect(loadLabels('zh-CN')).toEqual({
      notifications: '通知',
      details: '详情',
      terminal: '终端'
    })
    expect(loadLabels('en-US')).toEqual({
      notifications: 'Notifications',
      details: 'Details',
      terminal: 'Terminal'
    })
  })
})
