import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DevhubNotification } from '@shared/schemas/notification'
import i18n from '../../i18n'
import { NotificationCenter } from './NotificationCenter'

const notification: DevhubNotification = {
  id: '00000000-0000-4000-8000-000000000031',
  level: 'WARN',
  ts: 1,
  source: 'system',
  title: 'High resource usage',
  body: 'CPU is above threshold',
  channels: ['toast', 'statusbar'],
  aggregationKey: 'b'.repeat(64),
  actions: [{ label: 'Open', actionId: 'legacy-focus:test-notification' }],
  occurrenceCount: 2,
  dismissedAt: null
}

describe('NotificationCenter', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('zh-CN')
  })

  afterEach(() => {
    Reflect.deleteProperty(window, 'devhub')
  })

  it('loads notification history and supports dismissing items', async () => {
    const dismiss = vi.fn(async () => ({ success: true, notificationId: notification.id }))
    Object.defineProperty(window, 'devhub', {
      configurable: true,
      value: {
        r8: {
          notify: {
            list: vi.fn(async () => [notification]),
            dismiss,
            onStream: () => () => undefined,
            onStatusbar: () => () => undefined
          }
        }
      }
    })

    render(<NotificationCenter />)
    await act(async () => {
      await Promise.resolve()
    })
    fireEvent.click(screen.getByRole('button', { name: '通知中心' }))

    expect(screen.getByText('High resource usage')).toBeInTheDocument()
    expect(screen.getByText('警告')).toBeInTheDocument()
    expect(screen.getByText('系统')).toBeInTheDocument()
    expect(screen.getByText('2 次')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '打开' })).toBeInTheDocument()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '关闭通知' }))
    })

    expect(dismiss).toHaveBeenCalledWith(notification.id)
    expect(screen.queryByText('High resource usage')).not.toBeInTheDocument()
  })

  it('opens from the dashboard navigation event', async () => {
    Object.defineProperty(window, 'devhub', {
      configurable: true,
      value: {
        r8: {
          notify: {
            list: vi.fn(async () => [notification]),
            onStream: () => () => undefined,
            onStatusbar: () => () => undefined
          }
        }
      }
    })

    render(<NotificationCenter />)
    await act(async () => {
      window.dispatchEvent(new CustomEvent('devhub:open-notification-center'))
      await Promise.resolve()
    })

    expect(screen.getByRole('dialog', { name: '通知中心' })).toBeInTheDocument()
    expect(screen.getByText('High resource usage')).toBeInTheDocument()
  })
})
