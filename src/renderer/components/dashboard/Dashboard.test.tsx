import type { ReactNode } from 'react'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useScannerStore } from '../../stores/scannerStore'
import { navigateMonitorTab } from '../../utils/navigateMonitorTab'
import { createDashboardLayout } from './dashboard-model'
import { Dashboard } from './Dashboard'

const dashboardHook = vi.hoisted(() => ({ value: {} as Record<string, unknown> }))
const reactGridLayout = vi.hoisted(() => ({
  useContainerWidth: vi.fn(() => ({ width: 960, containerRef: { current: null }, mounted: true }))
}))

vi.mock('react-grid-layout', () => ({
  Responsive: ({ children }: { children: ReactNode }) => <div data-testid="responsive-grid">{children}</div>,
  useContainerWidth: reactGridLayout.useContainerWidth
}))

vi.mock('../../hooks/useDashboardLayout', () => ({
  useDashboardLayout: () => dashboardHook.value
}))

vi.mock('../../hooks/useT', () => ({
  useT: () => ({
    locale: 'en-US',
    t: (key: string) => ({
      'dashboard.eyebrow': 'Live workspace overview',
      'dashboard.title': 'System overview',
      'dashboard.subtitle': 'Live local state',
      'dashboard.status.ready': 'Live',
      'dashboard.layout': 'Layout view',
      'dashboard.presets.default': 'Overview',
      'dashboard.presets.minimal': 'Compact',
      'dashboard.presets.monitorFocus': 'Monitor focus',
      'dashboard.presets.aiFocus': 'AI workspace',
      'dashboard.actions.pause': 'Pause dashboard',
      'dashboard.actions.detach': 'Detach dashboard',
      'dashboard.actions.recall': 'Recall widget',
      'dashboard.actions.recallTitle': 'Recall dashboard',
      'monitor.tab.process': 'Processes',
      'monitor.tab.port': 'Ports',
      'monitor.tab.window': 'Windows',
      'monitor.tab.ai': 'AI'
    } as Record<string, string>)[key] ?? key
  })
}))

vi.mock('../../utils/navigateMonitorTab', () => ({ navigateMonitorTab: vi.fn() }))
vi.mock('./WidgetRegistry', () => ({ WidgetHost: ({ item }: { item: { i: string } }) => <div data-testid={`host-${item.i}`} /> }))
vi.mock('../popout/PanelDetachButton', () => ({
  PanelDetachButton: ({ ariaLabel, label }: { ariaLabel?: string; label?: string }) => (
    <button type="button" data-float-process-model="browserwindow">{label ?? ariaLabel}</button>
  )
}))

describe('Dashboard product shell', () => {
  beforeEach(() => {
    dashboardHook.value = {
      layout: createDashboardLayout(),
      presets: ['custom-workspace', 'ai-focus', 'monitor-focus', 'minimal', 'default'],
      loading: false,
      error: null,
      updateFromGrid: vi.fn(async () => undefined),
      updateWidgetConfig: vi.fn(async () => undefined),
      applyPreset: vi.fn(async () => undefined),
      morphWidgetToDrawer: vi.fn(async () => undefined)
    }
    useScannerStore.setState({
      initStatus: 'ready',
      summary: { processCount: 42, activePortCount: 9, windowCount: 8, aiToolCount: 3, cpuTotal: 12, memoryUsedPercent: 34 },
      summaryDelta: { processCount: 2, activePortCount: -1, windowCount: 0, aiToolCount: 1 }
    })
    Object.defineProperty(window, 'devhub', {
      configurable: true,
      value: { r8: { integrations: { getFlag: vi.fn(async () => true), setFlag: vi.fn(async () => ({ value: false })) } } }
    })
    vi.clearAllMocks()
  })

  it('shows real overview metrics with a compact preset selector and one independent detach action', async () => {
    render(<Dashboard />)

    expect(reactGridLayout.useContainerWidth).not.toHaveBeenCalled()
    await screen.findByTestId('dashboard-page')
    expect(reactGridLayout.useContainerWidth).toHaveBeenCalledWith({ measureBeforeMount: true })
    expect(screen.getByTestId('dashboard-grid-container')).toBeInTheDocument()
    const stableDashboardContent = screen.getByTestId('dashboard-stable-detail-content')
    expect(stableDashboardContent).toHaveClass('contents')
    expect(stableDashboardContent.parentElement).not.toHaveAttribute('style')
    expect(screen.getByTestId('dashboard-grid-item-widget-process-summary')).toHaveClass('min-w-0', 'overflow-hidden')
    expect(screen.getByTestId('dashboard-overview-metrics')).toHaveStyle({
      gridTemplateColumns: 'repeat(auto-fit, minmax(min(16rem, 100%), 1fr))'
    })
    expect(screen.getByTestId('dashboard-layout-controls')).toHaveClass('grid')
    const presetSelector = screen.getByTestId('dashboard-layout-presets')
    expect(presetSelector).toHaveClass('grid-cols-2')
    expect(within(presetSelector).getAllByRole('button')).toHaveLength(4)
    expect(within(screen.getByTestId('dashboard-page')).getByText('System overview')).toBeInTheDocument()
    expect(screen.getByText('42')).toBeInTheDocument()
    expect(screen.getByText('+2')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Overview' })).toHaveLength(1)
    const layoutActions = screen.getByTestId('dashboard-layout-actions')
    const detachButton = within(layoutActions).getByRole('button', { name: 'Detach dashboard' })
    expect(within(layoutActions).getAllByRole('button')).toHaveLength(1)
    expect(detachButton).toHaveAttribute('data-float-process-model', 'browserwindow')
    expect(detachButton).toHaveTextContent('Detach dashboard')
    expect(screen.queryByTestId('dashboard-feature-disable')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'popout.localFloat' })).not.toBeInTheDocument()
    expect(screen.queryByText(/R8\.B\.dashboard\.grid|R8 Dashboard|feature flag|dashboard IPC/i)).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Processes' }))
    expect(navigateMonitorTab).toHaveBeenCalledWith('process')

    expect(window.devhub.r8.integrations.setFlag).not.toHaveBeenCalled()
  })
})
