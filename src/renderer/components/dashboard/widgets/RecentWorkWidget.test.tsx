import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Project } from '@shared/types'
import type { AITask } from '@shared/types-extended'
import { useProjectStore } from '../../../stores/projectStore'
import { useScannerStore } from '../../../stores/scannerStore'
import { navigateMonitorTab } from '../../../utils/navigateMonitorTab'
import { createDashboardGridItem } from '../dashboard-model'
import RecentWorkWidget from './RecentWorkWidget'

vi.mock('../../../hooks/useT', () => ({
  useT: () => ({ t: (key: string) => key, locale: 'en-US' })
}))

vi.mock('../../../utils/navigateMonitorTab', () => ({
  navigateMonitorTab: vi.fn()
}))

const project = (id: string, updatedAt: number): Project => ({
  id,
  name: `Project ${id}`,
  path: `D:/${id}`,
  scripts: ['dev'],
  defaultScript: 'dev',
  projectType: 'pnpm',
  tags: [],
  status: 'stopped',
  createdAt: updatedAt - 1,
  updatedAt
})

const task = (id: string, lastActivity: number): AITask => ({
  id,
  alias: `Session ${id}`,
  toolType: 'codex',
  pid: lastActivity,
  startTime: lastActivity - 1,
  status: { state: 'running', lastActivity },
  metrics: { cpuHistory: [], outputLineCount: 0, lastOutputTime: lastActivity, idleDuration: 0 }
})

describe('RecentWorkWidget', () => {
  afterEach(() => {
    act(() => {
      useProjectStore.setState({ projects: [], selectedProjectId: null })
      useScannerStore.setState({ aiTasks: [] })
    })
    vi.clearAllMocks()
  })

  it('uses real project/session stores, sorts recent work, and routes actions', () => {
    useProjectStore.setState({ projects: [project('old', 10), project('new', 20)], selectedProjectId: null })
    useScannerStore.setState({ aiTasks: [task('old', 30), task('new', 40)] })
    const openLogs = vi.fn()
    window.addEventListener('devhub:open-logs', openLogs)

    render(<RecentWorkWidget item={createDashboardGridItem('recent-uri', 0, { config: { maxRows: 2 } })} />)

    const projectButtons = [
      screen.getByTestId('dashboard-recent-project-new'),
      screen.getByTestId('dashboard-recent-project-old')
    ]
    expect(projectButtons[0].compareDocumentPosition(projectButtons[1]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.getByTestId('dashboard-recent-session-new')).toHaveTextContent('Session new')

    fireEvent.click(projectButtons[0])
    expect(useProjectStore.getState().selectedProjectId).toBe('new')
    expect(openLogs).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByTestId('dashboard-recent-session-new'))
    expect(navigateMonitorTab).toHaveBeenCalledWith('ai-task')

    window.removeEventListener('devhub:open-logs', openLogs)
  })
})
