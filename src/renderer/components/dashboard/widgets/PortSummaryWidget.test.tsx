import { act, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {} from '@testing-library/jest-dom/vitest'
import type { PortInfo } from '@shared/types-extended'
import { useScannerStore } from '../../../stores/scannerStore'
import { createDashboardGridItem } from '../dashboard-model'
import NotificationsWidget from './NotificationsWidget'
import PortSummaryWidget from './PortSummaryWidget'

vi.mock('../../../hooks/useT', () => ({ useT: () => ({ t: (key: string) => key }) }))

const initial = useScannerStore.getState()
const listener: PortInfo = {
  port: 443, pid: 1234, processName: 'node', state: 'LISTENING', protocol: 'TCP',
  localAddress: '127.0.0.1:443', foreignAddress: '*:*'
}
const connected: PortInfo = { ...listener, state: 'ESTABLISHED', foreignAddress: '127.0.0.1:52340' }

function setPortSnapshot(ports: PortInfo[], ready = true, error: string | null = null) {
  act(() => useScannerStore.setState({
    ports,
    summary: { ...initial.summary, activePortCount: 99 },
    scannerStatus: { ...initial.scannerStatus, ports: { ready, count: ports.length, error } }
  }))
}

describe('PortSummaryWidget responsive content', () => {
  afterEach(() => act(() => useScannerStore.setState({
    ports: initial.ports, summary: initial.summary, scannerStatus: initial.scannerStatus
  })))

  it('keeps every configured protocol row in the scrollable widget body', () => {
    setPortSnapshot([listener, { ...listener, protocol: 'UDP' }])

    const view = render(<PortSummaryWidget item={createDashboardGridItem('port-summary', 0)} />)

    expect(view.container.firstElementChild).not.toHaveClass('h-full')
    expect(screen.getAllByRole('listitem')).toHaveLength(2)
    expect(screen.getByRole('list').parentElement).not.toHaveClass('overflow-hidden')
  })

  it('counts unique listening protocol and local-address pairs, independent of all connections or the row limit', () => {
    setPortSnapshot([
      listener,
      { ...listener, pid: 1235 },
      { ...listener, localAddress: '[::1]:443' },
      { ...listener, protocol: 'UDP' },
      connected,
      { ...connected, state: 'TIME_WAIT', localAddress: '127.0.0.1:447' }
    ])
    render(<PortSummaryWidget item={createDashboardGridItem('port-summary', 0, { config: { maxRows: 1 } })} />)

    expect(screen.queryByText('99')).toBeNull()
    expect(screen.getByText('dashboard.metrics.listeningEndpoints').previousElementSibling).toHaveTextContent(/^3$/)
    expect(screen.getByText('dashboard.metrics.protocols').previousElementSibling).toHaveTextContent(/^2$/)
    const row = within(screen.getByRole('listitem'))
    expect(row.getByText('TCP')).toBeDefined()
    expect(row.getByText('2')).toBeDefined()
  })

  it('keeps loading and failed scans distinct from a successful zero', () => {
    setPortSnapshot([], false)
    render(<PortSummaryWidget item={createDashboardGridItem('port-summary', 0)} />)

    const metric = screen.getByText('dashboard.metrics.listeningEndpoints').previousElementSibling
    expect(metric).toHaveTextContent('common.loading')
    setPortSnapshot([connected])
    expect(metric).toHaveTextContent(/^0$/)
    expect(screen.getByText('dashboard.empty.ports')).toBeDefined()
    setPortSnapshot([listener], false, 'scanner-failed')
    expect(metric).toHaveTextContent('monitor.process.common.unavailable')
    expect(screen.queryByRole('listitem')).toBeNull()
  })

  it('renders every notification row allowed by maxRows', async () => {
    Object.defineProperty(window, 'devhub', {
      configurable: true,
      value: {
        r8: {
          status: {
            aggregate: vi.fn(async () => ({
              tiles: [{ id: 'notifications', value: 5 }],
              badges: Array.from({ length: 5 }, (_, index) => ({
                id: `notice-${index}`,
                label: `Notice ${index}`,
                tone: 'warning',
                value: index + 1
              }))
            }))
          }
        }
      }
    })

    render(<NotificationsWidget item={createDashboardGridItem('notifications', 0, { config: { maxRows: 5, minTone: 'warning' } })} />)

    expect(await screen.findAllByRole('listitem')).toHaveLength(5)
  })
})
