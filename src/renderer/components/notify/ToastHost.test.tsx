import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DevhubNotification } from '@shared/schemas/notification'
import i18n from '../../i18n'
import { ToastHost } from './ToastHost'

const sampleNotification: DevhubNotification = {
  id: '00000000-0000-4000-8000-000000000030',
  level: 'ERROR',
  ts: 1,
  source: 'ai-task',
  instanceId: 'codex-1',
  title: 'Task failed',
  body: 'The task failed with a real error',
  channels: ['toast', 'statusbar'],
  aggregationKey: 'a'.repeat(64),
  actions: [],
  occurrenceCount: 1,
  dismissedAt: null
}

describe('ToastHost', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('zh-CN')
  })

  afterEach(() => {
    vi.useRealTimers()
    Reflect.deleteProperty(window, 'devhub')
  })

  it('renders streamed notifications and dismisses through the real preload API', async () => {
    vi.useFakeTimers()
    let streamListener: ((notification: DevhubNotification) => void) | null = null
    const dismiss = vi.fn(async () => ({ success: true, notificationId: sampleNotification.id }))
    Object.defineProperty(window, 'devhub', {
      configurable: true,
      value: {
        r8: {
          notify: {
            dismiss,
            onStream: (listener: (notification: DevhubNotification) => void) => {
              streamListener = listener
              return () => { streamListener = null }
            },
            onDesktopBell: () => () => undefined
          }
        }
      }
    })

    render(<ToastHost />)
    await act(async () => {
      streamListener?.(sampleNotification)
    })

    expect(screen.getByText('Task failed')).toBeInTheDocument()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '关闭通知' }))
    })

    expect(dismiss).toHaveBeenCalledWith(sampleNotification.id)
    expect(screen.queryByText('Task failed')).not.toBeInTheDocument()
  })

  it('renders above the drawer tier so an open drawer never buries a toast', async () => {
    let streamListener: ((notification: DevhubNotification) => void) | null = null
    Object.defineProperty(window, 'devhub', {
      configurable: true,
      value: {
        r8: {
          notify: {
            dismiss: vi.fn(),
            onStream: (listener: (notification: DevhubNotification) => void) => {
              streamListener = listener
              return () => { streamListener = null }
            },
            onDesktopBell: () => () => undefined
          }
        }
      }
    })

    render(<ToastHost />)
    await act(async () => {
      streamListener?.(sampleNotification)
    })

    const host = screen.getByLabelText('系统通知')
    // Drawer slots top out at z-index 2020; the toast host must sit above them via
    // the toast z-tier (5000). Assert on the raw inline style so the CSS var is
    // preserved (happy-dom normalizes away var() in computed-style assertions).
    expect(host.getAttribute('style')).toContain('z-index: var(--z-tier-toast, 5000)')
  })

  it('backfills a toast emitted between render and stream subscription', async () => {
    const list = vi.fn(async () => [sampleNotification])
    Object.defineProperty(window, 'devhub', {
      configurable: true,
      value: {
        r8: {
          notify: {
            dismiss: vi.fn(),
            list,
            onStream: () => () => undefined,
            onDesktopBell: () => () => undefined
          }
        }
      }
    })

    render(<ToastHost />)

    expect(await screen.findByText('Task failed')).toBeInTheDocument()
    expect(list).toHaveBeenCalledWith({ since: expect.any(Number) })
  })

  it('resets the auto-dismiss timer when an aggregated notification is streamed again', async () => {
    vi.useFakeTimers()
    let streamListener: ((notification: DevhubNotification) => void) | null = null
    Object.defineProperty(window, 'devhub', {
      configurable: true,
      value: {
        r8: {
          notify: {
            dismiss: vi.fn(),
            onStream: (listener: (notification: DevhubNotification) => void) => {
              streamListener = listener
              return () => { streamListener = null }
            },
            onDesktopBell: () => () => undefined
          }
        }
      }
    })

    render(<ToastHost />)
    await act(async () => {
      streamListener?.(sampleNotification)
    })
    await act(async () => {
      vi.advanceTimersByTime(5_000)
      streamListener?.({
        ...sampleNotification,
        occurrenceCount: 2,
        actions: [{ label: 'Open', actionId: 'legacy-focus:test-notification' }]
      })
      vi.advanceTimersByTime(1_001)
    })

    expect(screen.getByText('Task failed')).toBeInTheDocument()
    expect(screen.getByText('错误')).toBeInTheDocument()
    expect(screen.getByText('2 次')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '打开' })).toBeInTheDocument()
    expect(screen.queryByText(/occurrences|INFO|ERROR|Latest:/)).not.toBeInTheDocument()

    await act(async () => {
      vi.advanceTimersByTime(5_000)
    })
    expect(screen.queryByText('Task failed')).not.toBeInTheDocument()
  })
})
