import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PopoutWindowControlRequest, PopoutWindowControlResponse } from '@shared/schemas/r8-runtime'
import { PanelPopoutTitleBar, readPopoutAlwaysOnTop, readPopoutWindowId } from './PanelPopoutTitleBar'

vi.mock('../../hooks/useT', () => ({
  useT: () => ({ t: (_key: string, fallback = '') => fallback })
}))

function setSearch(search: string) {
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { search } as Location
  })
}

describe('PanelPopoutTitleBar', () => {
  const originalLocation = window.location

  afterEach(() => {
    Object.defineProperty(window, 'location', { configurable: true, value: originalLocation })
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('controls only the current popout window through its r8Popout id', async () => {
    setSearch('?r8PanelPopout=monitor-full&r8Popout=popout-monitor-full')
    const controlWindow = vi.fn(async (windowId: string, action: PopoutWindowControlRequest['action']): Promise<PopoutWindowControlResponse> => ({
      success: true as const,
      windowId,
      action,
      maximized: action === 'toggle-maximize'
    }))
    Object.assign(window.devhub, {
      r8: {
        popout: { controlWindow }
      }
    })

    render(<PanelPopoutTitleBar title="系统监控" />)

    expect(readPopoutWindowId()).toBe('popout-monitor-full')
    expect(screen.getByTestId('devhub-brand-mark')).toHaveAttribute('data-brand', 'devhub-dh-sunrise')
    expect(screen.getByTestId('panel-popout-titlebar')).toHaveTextContent('系统监控')

    fireEvent.click(screen.getByRole('button', { name: '最小化' }))
    fireEvent.click(screen.getByRole('button', { name: '最大化' }))
    fireEvent.click(screen.getByRole('button', { name: '关闭' }))

    await waitFor(() => expect(controlWindow).toHaveBeenCalledTimes(3))
    expect(controlWindow).toHaveBeenNthCalledWith(1, 'popout-monitor-full', 'minimize')
    expect(controlWindow).toHaveBeenNthCalledWith(2, 'popout-monitor-full', 'toggle-maximize')
    expect(controlWindow).toHaveBeenNthCalledWith(3, 'popout-monitor-full', 'close')
  })

  it('keeps the panel popout bridge alive and releases the heartbeat timer on unmount', async () => {
    vi.useFakeTimers()
    setSearch('?r8PanelPopout=ai-task-detail&r8Popout=popout-ai-task')
    const bridgeMessage = vi.fn(async () => ({
      success: true,
      windowId: 'popout-ai-task',
      type: 'heartbeat',
      heartbeatAt: Date.now(),
      bridgeState: 'connected' as const
    }))
    Object.assign(window.devhub, {
      r8: {
        popout: { bridgeMessage }
      }
    })

    const { unmount } = render(<PanelPopoutTitleBar title="AI 任务详情" />)
    await act(async () => {
      await Promise.resolve()
      await vi.advanceTimersByTimeAsync(10_000)
    })

    expect(bridgeMessage).toHaveBeenCalledTimes(3)
    expect(bridgeMessage).toHaveBeenLastCalledWith(expect.objectContaining({
      windowId: 'popout-ai-task',
      type: 'heartbeat'
    }))

    unmount()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(bridgeMessage).toHaveBeenCalledTimes(3)
  })

  it('exposes the existing always-on-top capability as a truthful pin toggle', async () => {
    setSearch('?r8PanelPopout=process-detail&r8Popout=popout-process&r8PopoutAlwaysOnTop=true')
    const pin = vi.fn(async (windowId: string, pinned: boolean) => ({
      windowId,
      surface: 'process-detail' as const,
      targetId: 'pid:42',
      mode: 'browserwindow' as const,
      route: '/panel/process-detail',
      title: 'Process 42',
      pinned,
      alwaysOnTop: pinned,
      bounds: null,
      createdAt: 1,
      bridgeState: 'connected' as const
    }))
    Object.assign(window.devhub, { r8: { popout: { pin } } })

    render(<PanelPopoutTitleBar title="进程详情" />)

    expect(readPopoutAlwaysOnTop()).toBe(true)
    const unpin = screen.getByRole('button', { name: '取消置顶独立窗口' })
    expect(unpin).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(unpin)

    await waitFor(() => expect(pin).toHaveBeenCalledWith('popout-process', false))
    await waitFor(() => expect(screen.getByRole('button', { name: '置顶独立窗口' })).toHaveAttribute('aria-pressed', 'false'))
  })

  it('exposes the promoted-port return action without replacing the window controls', async () => {
    setSearch('?r8PanelPopout=port-detail&surface=port&r8Popout=popout-port')
    const onReturnToMain = vi.fn(async () => undefined)
    Object.assign(window.devhub, { r8: { popout: {} } })

    render(<PanelPopoutTitleBar title="端口详情" onReturnToMain={onReturnToMain} />)

    fireEvent.click(screen.getByTestId('panel-popout-return-to-main'))
    await waitFor(() => expect(onReturnToMain).toHaveBeenCalledOnce())
    expect(screen.getByRole('button', { name: '最小化' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '最大化' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '关闭' })).toBeInTheDocument()
  })
})
