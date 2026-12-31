import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DevObservabilityPanel } from './DevObservabilityPanel'
import type { ObservabilitySnapshot } from '@shared/schemas/r8-runtime'
import type { IpcThrottleReport } from '@shared/observability'
import i18n from '../../i18n'

afterEach(async () => {
  await act(async () => { await i18n.changeLanguage('zh-CN') })
})

function renderPanel(devMetricsEnabled = true, error: string | null = null, observabilitySnapshot: ObservabilitySnapshot | null = null) {
  const handlers = { onClose: vi.fn(), onExport: vi.fn(), onExportObservationCsv: vi.fn(), onExportObservationJson: vi.fn(), onRefresh: vi.fn(), onReset: vi.fn() }
  const subscribeObservability = vi.fn(() => vi.fn())
  const props = { ...handlers, devMetricsEnabled, error, hotkeyLabel: 'Ctrl+Shift+O', isRefreshing: false,
    observabilitySnapshot, open: true, snapshot: null, subscribeObservability, throttleReport: null }
  return {
    ...render(<DevObservabilityPanel {...props} />),
    handlers, subscribeObservability, props
  }
}

describe('DevObservabilityPanel motion contract', () => {
  it('keeps missing source snapshots unknown while preserving a genuinely empty throttle report', () => {
    const view = renderPanel(true, 'dev:get-throttle-report: E_UNAVAILABLE')
    for (const label of ['IPC', '错误', '核心', '扫描器', '缓存']) {
      fireEvent.click(screen.getByRole('button', { name: label }))
      expect(screen.queryByTestId('metric-ipc-throttle-summary')).not.toBeInTheDocument()
      expect(screen.queryByText('最近没有错误')).not.toBeInTheDocument()
      expect(screen.getByTestId('dev-obs-source-unavailable')).toHaveTextContent('正在等待本地可观测性快照。')
    }
    view.rerender(<DevObservabilityPanel {...view.props} error={null} throttleReport={{ generatedAt: 1000, channels: {} }} />)
    fireEvent.click(screen.getByRole('button', { name: 'IPC' }))
    expect(screen.queryByTestId('dev-obs-source-unavailable')).not.toBeInTheDocument()
    expect(within(screen.getByTestId('metric-ipc-throttle-summary')).getByText('0')).toBeInTheDocument()
  })

  it('switches six sections without restarting the parent polling subscription', () => {
    const { subscribeObservability } = renderPanel()
    const panel = screen.getByTestId('dev-obs-panel')
    expect(screen.getByRole('button', { name: '核心' })).toHaveClass('content-tab-transition')
    expect(screen.getByRole('button', { name: '核心' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTestId('dev-obs-content')).toHaveClass('content-switch-enter')
    expect(screen.getByTestId('dev-obs-content')).toHaveAttribute('data-section', 'core')
    for (const [label, section] of [
      ['IPC', 'ipc'], ['扫描器', 'scanners'], ['错误', 'errors'], ['缓存', 'cache'], ['R8.C', 'observability']
    ] as const) {
      const button = screen.getByRole('button', { name: label })
      button.focus()
      fireEvent.click(button)
      expect(button).toHaveFocus()
      expect(within(panel).getByRole('button', { pressed: true })).toBe(button)
      expect(screen.getByTestId('dev-obs-content')).toHaveAttribute('data-section', section)
      expect(screen.getByTestId('dev-obs-panel')).toBe(panel)
    }
    expect(subscribeObservability).toHaveBeenCalledTimes(1)
  })

  it('keeps the full channel count with a bounded IPC viewport', () => {
    const count = 567
    const throttleReport: IpcThrottleReport = {
      generatedAt: 1000,
      channels: Object.fromEntries(Array.from({ length: count }, (_, i) => {
        const channel = `sample:${i}`
        return [channel, { channel, limit: 60, windowMs: 60_000, activeWindowCount: 1, remaining: 59,
          allowed: count - i, rejected: 0, dropped: 0, coalesced: 0, resetAt: null, lastAllowedAt: null, lastRejectedAt: null }]
      }))
    }
    const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      if (this.dataset.testid === 'metric-ipc-channel-viewport') return 320
      return this.getAttribute('role') === 'listitem' ? 112 : 0
    })
    try {
      const view = renderPanel()
      view.rerender(<DevObservabilityPanel {...view.props} throttleReport={throttleReport} />)
      fireEvent.click(screen.getByRole('button', { name: 'IPC' }))

      expect(within(screen.getByTestId('metric-ipc-throttle-summary')).getByText(String(count))).toBeVisible()
      const viewport = screen.getByTestId('metric-ipc-channel-viewport')
      expect(viewport).toHaveAttribute('tabindex', '0')
      const rows = within(viewport).getAllByRole('listitem')
      expect(rows.length).toBeLessThan(30)
      expect(rows[0]).toHaveTextContent('sample:0')
      expect(rows[0]).toHaveAttribute('aria-posinset', '1')
      expect(rows[0]).toHaveAttribute('aria-setsize', String(count))
    } finally {
      height.mockRestore()
    }
  })

  it('separates identity from the four complete, nonshrinking header actions and preserves their callbacks', () => {
    const { handlers } = renderPanel()
    const header = screen.getByTestId('dev-obs-header')
    const actions = screen.getByTestId('dev-obs-actions')
    expect(header).toHaveClass('flex-col', 'min-w-0')
    expect(actions).toHaveClass('overflow-x-auto', 'shrink-0')
    expect(within(actions).getAllByRole('button')).toHaveLength(4)
    for (const [label, action] of [['刷新', handlers.onRefresh], ['重置', handlers.onReset], ['导出', handlers.onExport], ['关闭', handlers.onClose]] as const) {
      const button = within(actions).getByRole('button', { name: label })
      expect(button).toHaveClass('whitespace-nowrap', 'shrink-0', 'text-sm')
      expect(button).toHaveAttribute('type', 'button')
      expect(button).not.toBeDisabled()
      button.focus()
      expect(button).toHaveFocus()
      fireEvent.click(button)
      expect(action).toHaveBeenCalledOnce()
    }
  })

  it('opens public R8 by default and explains disabled developer actions instead of rendering false empty metrics', () => {
    const snapshot: ObservabilitySnapshot = {
      collectedAt: 1000, windowStart: 0, windowEnd: 1000, metrics: [],
      health: { overall: 'healthy', issues: [] },
      globalCounters: { totalIpcRequests: 7, totalRateLimited: 0, totalNotifications: 0, totalAssertionViolations: 0, activeInstances: 1 }
    }
    const { handlers } = renderPanel(false, null, snapshot)
    expect(screen.getByTestId('dev-obs-content')).toHaveAttribute('data-section', 'observability')
    expect(screen.getByTestId('observability-panel')).toBeInTheDocument()
    expect(screen.getByTestId('dev-obs-disabled')).toHaveTextContent('DEV_OBS_DISABLED')
    expect(screen.getByTestId('dev-obs-disabled')).toHaveTextContent('--enable-dev-obs')
    expect(screen.queryByTestId('metric-main-rss')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '核心' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '重置' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '导出' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Export JSON' }))
    fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }))
    expect(handlers.onExportObservationJson).toHaveBeenCalledOnce()
    expect(handlers.onExportObservationCsv).toHaveBeenCalledOnce()
    expect(handlers.onReset).not.toHaveBeenCalled()
    expect(handlers.onExport).not.toHaveBeenCalled()
  })

  it('keeps source rejection and each displayed source timestamp visible together', () => {
    renderPanel(true, 'dev:get-runtime-metrics: DEV_OBS_UNAVAILABLE')
    expect(screen.getByRole('alert')).toHaveTextContent('dev:get-runtime-metrics: DEV_OBS_UNAVAILABLE')
    expect(screen.getByTestId('dev-obs-snapshot-times')).toHaveTextContent('核心 未记录 · IPC 未记录 · R8.C 未记录')
  })
  it('switches availability guidance and displayed source times between real locale resources', async () => {
    const snapshot: ObservabilitySnapshot = {
      collectedAt: 1000, windowStart: 0, windowEnd: 1000, metrics: [],
      health: { overall: 'healthy', issues: [] },
      globalCounters: { totalIpcRequests: 7, totalRateLimited: 0, totalNotifications: 0, totalAssertionViolations: 0, activeInstances: 1 }
    }
    const view = renderPanel(false, 'obs:get-snapshot: E_SOURCE_UNAVAILABLE', snapshot)
    view.rerender(<DevObservabilityPanel {...view.props} throttleReport={{ generatedAt: 2000, channels: {} }} />)
    expect(screen.getByTestId('dev-obs-disabled')).toHaveTextContent('开发指标未启用；R8.C 本地观察可用。启动时启用：')
    const panel = screen.getByTestId('dev-obs-panel')
    await act(async () => { await i18n.changeLanguage('en-US') })
    expect(screen.getByTestId('dev-obs-panel')).toBe(panel)
    const guidance = screen.getByTestId('dev-obs-disabled')
    expect(guidance).toHaveTextContent('Dev metrics off; local R8.C available. Enable at launch:')
    for (const literal of ['DEV_OBS_DISABLED', '--enable-dev-obs', 'ENABLE_DEV_OBS=1']) expect(guidance).toHaveTextContent(literal)
    expect(guidance.textContent).not.toMatch(/[\u4e00-\u9fff]/)
    const times = screen.getByTestId('dev-obs-snapshot-times')
    expect(times).toHaveTextContent('Snapshot · Core Not recorded · IPC ' + new Date(2000).toLocaleTimeString('en-US', { hour12: false }))
    expect(times).toHaveTextContent('R8.C ' + new Date(1000).toLocaleTimeString('en-US', { hour12: false }))
    expect(times.textContent).not.toMatch(/[\u4e00-\u9fff]/)
    expect(screen.getByRole('alert')).toHaveTextContent('obs:get-snapshot: E_SOURCE_UNAVAILABLE')
    await act(async () => { await i18n.changeLanguage('zh-CN') })
    expect(guidance).toHaveTextContent('开发指标未启用；R8.C 本地观察可用。启动时启用：')
    expect(times).toHaveTextContent('快照 · 核心 未记录 · IPC ' + new Date(2000).toLocaleTimeString('zh-CN', { hour12: false }))
  })

  it('localizes missing and fetching snapshot states without Chinese fallbacks in English', async () => {
    const view = renderPanel()
    const unavailable = screen.getByTestId('dev-obs-source-unavailable')
    expect(within(unavailable).getByText('快照')).toBeInTheDocument()
    expect(unavailable).toHaveTextContent('正在等待本地可观测性快照。')
    view.rerender(<DevObservabilityPanel {...view.props} isRefreshing />)
    expect(within(unavailable).getByRole('status')).toHaveTextContent('加载中')
    await act(async () => { await i18n.changeLanguage('en-US') })
    expect(within(unavailable).getByText('Snapshot')).toBeInTheDocument()
    expect(within(unavailable).getByRole('status')).toHaveTextContent('Loading')
    expect(unavailable.textContent).not.toMatch(/[\u4e00-\u9fff]/)
    view.rerender(<DevObservabilityPanel {...view.props} />)
    expect(unavailable).toHaveTextContent('Waiting for local observability snapshot.')
    expect(screen.queryByTestId('metric-main-rss')).not.toBeInTheDocument()
  })

})
