import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { dashboardGridItemSchema } from '@shared/schemas/r8-runtime'
import { WidgetHost } from './WidgetRegistry'

const panelDetachButtonMock = vi.hoisted(() => vi.fn())

vi.mock('../../hooks/useT', () => ({
  useT: () => ({ t: (key: string, fallback?: string) => fallback ?? key })
}))

vi.mock('../popout/PanelDetachButton', () => ({
  PanelDetachButton: (props: Record<string, unknown>) => {
    panelDetachButtonMock(props)
    return <button data-testid={String(props.testId)} type="button">independent</button>
  }
}))

vi.mock('./widgets/ProcessSummaryWidget', () => ({
  default: () => (
    <div data-testid="process-summary-widget">
      <input aria-label="widget-state" />
    </div>
  )
}))

describe('WidgetHost independent presentation contract', () => {
  beforeEach(() => {
    panelDetachButtonMock.mockClear()
  })

  it('binds the widget instance and type without weakening the target identity', async () => {
    const item = dashboardGridItemSchema.parse({
      i: 'widget-process-summary',
      widgetId: 'process-summary',
      x: 0,
      y: 0,
      w: 3,
      h: 3
    })

    render(
      <WidgetHost
        item={item}
        onConfigure={() => undefined}
        onMorphToDrawer={() => undefined}
      />
    )

    await screen.findByTestId('widget-independent-widget-process-summary')
    expect(screen.getByTestId('dashboard-widget-stable-detail-content')).toHaveClass('contents')
    expect(panelDetachButtonMock).toHaveBeenCalledTimes(1)
    expect(panelDetachButtonMock).toHaveBeenCalledWith(expect.objectContaining({
      surface: 'dashboard-widget',
      target: 'widgetId:widget-process-summary',
      targetIdentity: {
        kind: 'dashboard-widget',
        instanceId: 'widget-process-summary',
        widgetId: 'process-summary'
      }
    }))
  })
})
