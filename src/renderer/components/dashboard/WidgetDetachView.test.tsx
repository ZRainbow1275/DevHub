import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { createDashboardLayout } from './dashboard-model'
import { WidgetDetachView } from './WidgetDetachView'

const dashboardHook = vi.hoisted(() => ({ value: {} as Record<string, unknown> }))

vi.mock('../../hooks/useDashboardLayout', () => ({
  useDashboardLayout: () => dashboardHook.value
}))

vi.mock('../../hooks/useT', () => ({
  useT: () => ({ t: (key: string, fallback?: string) => fallback ?? key })
}))

vi.mock('./WidgetRegistry', () => ({
  WidgetHost: ({ item }: { item: { i: string; widgetId: string } }) => (
    <div data-testid="widget-host" data-instance={item.i} data-widget={item.widgetId} />
  )
}))

vi.mock('./WidgetFrame', () => ({
  WidgetFrame: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  EmptyWidgetState: ({ message }: { message: string }) => <div>{message}</div>
}))

describe('WidgetDetachView target identity', () => {
  beforeEach(() => {
    dashboardHook.value = {
      layout: createDashboardLayout('default', ['process-summary']),
      loading: false,
      error: null
    }
  })

  it('preserves the legacy instance-id path', () => {
    render(<WidgetDetachView initialTarget={{ kind: 'widgetId', value: 'widget-process-summary' }} />)

    expect(screen.getByTestId('widget-host')).toHaveAttribute('data-widget', 'process-summary')
  })

  it('renders an exact canonical widget instance and type', () => {
    render(
      <WidgetDetachView
        initialTarget={{
          kind: 'widgetId',
          value: 'widget-process-summary',
          targetIdentity: {
            kind: 'dashboard-widget',
            instanceId: 'widget-process-summary',
            widgetId: 'process-summary'
          }
        }}
      />
    )

    expect(screen.getByTestId('widget-host')).toHaveAttribute('data-instance', 'widget-process-summary')
  })

  it('does not bind a recycled instance id to a different widget type', () => {
    render(
      <WidgetDetachView
        initialTarget={{
          kind: 'widgetId',
          value: 'widget-process-summary',
          targetIdentity: {
            kind: 'dashboard-widget',
            instanceId: 'widget-process-summary',
            widgetId: 'port-summary'
          }
        }}
      />
    )

    expect(screen.getByTestId('widget-detach-identity-pending')).toBeInTheDocument()
    expect(screen.queryByTestId('widget-host')).not.toBeInTheDocument()
  })
})
