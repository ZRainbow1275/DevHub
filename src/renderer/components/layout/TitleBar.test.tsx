import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { TitleBar } from './TitleBar'

const changeLocale = vi.fn(async () => undefined)

vi.mock('../i18n/LocaleProvider', () => ({
  useLocale: () => ({ locale: 'zh-CN', manifests: [], changeLocale, reloadLocales: vi.fn() })
}))

vi.mock('../../hooks/useT', () => ({
  useT: () => ({ t: (_key: string, fallback = '') => fallback })
}))

vi.mock('../notify/NotificationCenter', () => ({
  NotificationCenter: () => <button type="button" data-testid="notification-center">通知</button>
}))

describe('TitleBar language control', () => {
  it('places a direct locale toggle before the notification center', () => {
    render(<TitleBar />)
    const actions = screen.getByTestId('titlebar-actions')
    const localeButton = screen.getByTestId('titlebar-locale-toggle')
    const notificationButton = screen.getByTestId('notification-center')

    expect(screen.getByTestId('devhub-brand-mark')).toHaveAttribute('data-brand', 'devhub-dh-sunrise')
    expect(localeButton.compareDocumentPosition(notificationButton) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(actions).toContainElement(localeButton)
    fireEvent.click(localeButton)
    expect(changeLocale).toHaveBeenCalledWith('en-US')
  })
})
