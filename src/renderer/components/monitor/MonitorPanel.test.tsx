import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { MonitorPanel } from './MonitorPanel'

const optionalTabLoaded = vi.hoisted(() => vi.fn<(tab: string) => void>())
vi.mock('./ProcessView', () => ({
  ProcessView: ({ active = true }: { active?: boolean }) => (
    <div data-testid="mock-process-view" data-active={active}>process-view<input aria-label="process-state" /></div>
  )
}))
vi.mock('./PortView', () => {
  optionalTabLoaded('port')
  return { PortView: () => <div>port-view</div> }
})
vi.mock('./WindowView', () => {
  optionalTabLoaded('window')
  return {
    WindowView: ({ active = true }: { active?: boolean }) => (
      <div data-testid="mock-window-view" data-active={active}>window-view<input aria-label="window-state" /></div>
    )
  }
})
vi.mock('./AIWorkspaceView', () => {
  optionalTabLoaded('ai')
  return {
    AIWorkspaceView: ({ section, active }: { section: string; active?: boolean }) => (
      <div data-testid="ai-workspace-view" data-section={section} data-active={active}>
        ai-workspace-{section}
        <input aria-label="ai-state" />
      </div>
    ),
  }
})
vi.mock('../topology/FullScreenTopologyView', () => {
  optionalTabLoaded('topology')
  return { FullScreenTopologyView: () => <div>topology-view<input aria-label="topology-state" /></div> }
})

describe('MonitorPanel navigation', () => {
  it('loads an optional monitor page only when selected, not while the process page is idle', async () => {
    vi.stubGlobal('requestIdleCallback', undefined)
    vi.useFakeTimers()
    const view = render(<MonitorPanel />)
    try {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(250)
        await vi.dynamicImportSettled()
      })
      expect(optionalTabLoaded).not.toHaveBeenCalled()

      vi.useRealTimers()
      fireEvent.click(screen.getByTestId('monitor-tab-port'))
      expect(await screen.findByText('port-view')).toBeInTheDocument()
      expect(optionalTabLoaded.mock.calls).toEqual([['port']])
    } finally {
      view.unmount()
      vi.useRealTimers()
      vi.unstubAllGlobals()
    }
  })

  it('exposes one unified AI entry beside process, port, window, and topology', async () => {
    render(<MonitorPanel />)

    const tabList = screen.getByTestId('monitor-tab-list')
    const processTab = within(tabList).getByTestId('monitor-tab-process')
    const topologyTab = within(tabList).getByTestId('monitor-tab-topology')

    expect(screen.getByTestId('monitor-panel')).toBeInTheDocument()
    expect(screen.getByTestId('monitor-full-independent-window')).toHaveAttribute('data-local-presentation', 'independent')
    expect(screen.getByTestId('monitor-full-independent-window')).toHaveAccessibleName('独立窗口')
    expect(screen.getByTestId('monitor-full-independent-window')).toHaveTextContent('独立窗口')
    expect(screen.queryByTestId('monitor-full-detach')).not.toBeInTheDocument()
    expect(screen.queryByTestId('monitor-toolbar-detach')).not.toBeInTheDocument()
    expect(processTab).toHaveAttribute('data-active', 'true')
    expect(processTab).toHaveAccessibleName('进程')
    expect(screen.getByRole('button', { name: /进程/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /端口/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^窗口$/u })).toBeInTheDocument()
    expect(within(tabList).getByTestId('monitor-tab-ai')).toHaveAccessibleName('AI')
    expect(screen.getByRole('button', { name: /拓扑/ })).toBeInTheDocument()
    expect(within(tabList).queryByTestId('monitor-tab-ai-task')).not.toBeInTheDocument()
    expect(within(tabList).queryByTestId('monitor-tab-r8-ops')).not.toBeInTheDocument()
    expect(within(tabList).queryByTestId('monitor-tab-tabs')).not.toBeInTheDocument()
    expect(within(tabList).queryByTestId('monitor-tab-profile')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /流程图/ })).not.toBeInTheDocument()

    fireEvent.click(topologyTab)
    expect(topologyTab).toHaveAttribute('data-active', 'true')
    expect(await screen.findByText('topology-view')).toBeInTheDocument()
  })

  it('maps the legacy Tabs navigation target into the unified AI worksets section', async () => {
    render(<MonitorPanel />)

    act(() => {
      window.dispatchEvent(new CustomEvent('devhub:monitor-navigate', { detail: { tab: 'tabs' } }))
    })

    expect(screen.getByTestId('monitor-tab-ai')).toHaveAttribute('data-active', 'true')
    expect(await screen.findByTestId('ai-workspace-view')).toHaveAttribute('data-section', 'worksets')
  })

  it('keeps visited virtualized monitor views mounted while they are folded', async () => {
    render(<MonitorPanel />)
    const processState = screen.getByRole('textbox', { name: 'process-state' })
    expect(screen.getByTestId('mock-process-view')).toHaveAttribute('data-active', 'true')
    fireEvent.change(processState, { target: { value: 'preserved' } })

    fireEvent.click(screen.getByTestId('monitor-tab-port'))
    expect(await screen.findByText('port-view')).toBeInTheDocument()
    expect(screen.getByTestId('mock-process-view')).not.toBeVisible()
    expect(screen.getByTestId('mock-process-view')).toHaveAttribute('data-active', 'false')

    fireEvent.click(screen.getByTestId('monitor-tab-window'))
    expect(await screen.findByTestId('mock-window-view')).toHaveAttribute('data-active', 'true')
    expect(screen.getByTestId('mock-process-view')).toHaveAttribute('data-active', 'false')

    fireEvent.click(screen.getByTestId('monitor-tab-process'))
    expect(screen.getByTestId('mock-process-view')).toBeVisible()
    expect(screen.getByTestId('mock-process-view')).toHaveAttribute('data-active', 'true')
    expect(screen.getByTestId('mock-window-view')).toHaveAttribute('data-active', 'false')
    expect(screen.getByRole('textbox', { name: 'process-state' })).toHaveValue('preserved')
  })

  it('restores the last focused control when a resident monitor tab returns', async () => {
    render(<MonitorPanel />)

    fireEvent.click(screen.getByTestId('monitor-tab-window'))
    const windowState = await screen.findByRole('textbox', { name: 'window-state' })
    windowState.focus()
    expect(windowState).toHaveFocus()

    act(() => {
      window.dispatchEvent(new CustomEvent('devhub:monitor-navigate', { detail: { tab: 'process' } }))
    })
    windowState.blur()
    act(() => {
      window.dispatchEvent(new CustomEvent('devhub:monitor-navigate', { detail: { tab: 'window' } }))
    })

    expect(windowState).toHaveFocus()
  })

  it('keeps resident views mounted pointer-blocked and overlay-safe while switching', async () => {
    render(<MonitorPanel />)
    const processView = screen.getByTestId('mock-process-view')
    const processOwner = processView.parentElement
    const processCue = screen.getByTestId('monitor-switch-cue')

    expect(screen.getByTestId('monitor-tab-process')).toHaveClass('content-tab-transition')
    expect(processOwner).not.toHaveClass('content-switch-enter')
    expect(processCue).toHaveAttribute('data-active-view', 'process')
    expect(processCue).toHaveClass('resident-switch-cue', 'pointer-events-none')

    fireEvent.click(screen.getByTestId('monitor-tab-port'))
    expect(await screen.findByText('port-view')).toBeInTheDocument()
    expect(screen.getByTestId('monitor-switch-cue')).not.toBe(processCue)
    expect(screen.getByTestId('monitor-switch-cue')).toHaveAttribute('data-active-view', 'port')
    expect(processOwner).toHaveClass('invisible', 'pointer-events-none', 'absolute', 'inset-0')
    expect(screen.getByTestId('mock-process-view')).toBe(processView)

    fireEvent.click(screen.getByTestId('monitor-tab-process'))
    expect(screen.getByTestId('mock-process-view')).toBe(processView)
    expect(processOwner).not.toHaveClass('content-switch-enter')
  })

  it('pauses only view-local work while the resident monitor is folded', () => {
    const { rerender } = render(<MonitorPanel active={false} />)
    const processView = screen.getByTestId('mock-process-view')
    const processState = screen.getByRole('textbox', { name: 'process-state' })
    fireEvent.change(processState, { target: { value: 'resident-state' } })

    expect(processView).toHaveAttribute('data-active', 'false')
    rerender(<MonitorPanel active />)

    expect(screen.getByTestId('mock-process-view')).toBe(processView)
    expect(processView).toHaveAttribute('data-active', 'true')
    expect(processState).toHaveValue('resident-state')
  })

  it('keeps the active AI terminal workspace mounted while another monitor tab is focused', async () => {
    render(<MonitorPanel />)

    fireEvent.click(screen.getByTestId('monitor-tab-ai'))
    const aiState = await screen.findByRole('textbox', { name: 'ai-state' })
    expect(screen.getByTestId('ai-workspace-view')).toHaveAttribute('data-active', 'true')
    fireEvent.change(aiState, { target: { value: 'managed-terminal-preserved' } })

    fireEvent.click(screen.getByTestId('monitor-tab-process'))
    expect(screen.getByTestId('ai-workspace-view')).not.toBeVisible()
    expect(screen.getByTestId('ai-workspace-view')).toHaveAttribute('data-active', 'false')

    fireEvent.click(screen.getByTestId('monitor-tab-ai'))
    expect(screen.getByTestId('ai-workspace-view')).toBeVisible()
    expect(screen.getByTestId('ai-workspace-view')).toHaveAttribute('data-active', 'true')
    expect(screen.getByRole('textbox', { name: 'ai-state' })).toHaveValue('managed-terminal-preserved')
  })

  it('mounts a requested AI target directly without rendering the process view first', async () => {
    render(<MonitorPanel initialTab="ai-task" />)

    expect(screen.getByTestId('monitor-tab-ai')).toHaveAttribute('data-active', 'true')
    expect(screen.queryByText('process-view')).not.toBeInTheDocument()
    expect(await screen.findByTestId('ai-workspace-view')).toHaveAttribute('data-section', 'sessions')
  })

  it('maps legacy Profile and R8 operations targets to their AI workspace sections', async () => {
    render(<MonitorPanel />)

    act(() => {
      window.dispatchEvent(new CustomEvent('devhub:monitor-navigate', { detail: { tab: 'profile' } }))
    })
    expect(await screen.findByTestId('ai-workspace-view')).toHaveAttribute('data-section', 'profiles')

    act(() => {
      window.dispatchEvent(new CustomEvent('devhub:monitor-navigate', { detail: { tab: 'r8-ops' } }))
    })
    expect(screen.getByTestId('ai-workspace-view')).toHaveAttribute('data-section', 'advanced')
  })
})
