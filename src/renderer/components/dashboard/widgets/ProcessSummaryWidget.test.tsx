import { render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SystemMetrics } from '@shared/schemas/system-monitor'
import type { ProcessInfo } from '@shared/types-extended'
import { useSystemMetrics } from '../../../hooks/useSystemMetrics'
import { useScannerStore } from '../../../stores/scannerStore'
import { createDashboardGridItem } from '../dashboard-model'
import ProcessSummaryWidget from './ProcessSummaryWidget'

vi.mock('../../../hooks/useSystemMetrics', () => ({ useSystemMetrics: vi.fn() }))
vi.mock('../../../hooks/useT', () => ({ useT: () => ({ t: (key: string) => key }) }))

const systemMetrics: SystemMetrics = {
  ts: 42,
  cpu: { totalPercent: 87.6, available: true, source: 'windows-taskmgr', perCore: [], coreCount: 8, uptimeSec: 60 },
  mem: { totalBytes: 100, usedBytes: 70, availableBytes: 30, usedPercent: 70 },
  disk: { available: false }, network: { available: false }, gpu: { available: false },
  source: 'mixed', degraded: []
}

const baseProcess: ProcessInfo = {
  pid: 4242, ppid: 100, parentName: 'node.exe', name: 'vite.exe', command: 'pnpm dev',
  port: 5173, cpu: 0, memory: 256, status: 'running', startTime: 1_000,
  startTimeReal: 1_000, type: 'dev-server', workingDir: 'D:/devhub'
}
const { processes, summary } = useScannerStore.getState()
const unavailable = 'monitor.process.common.unavailable'

describe('ProcessSummaryWidget CPU readings', () => {
  afterEach(() => {
    useScannerStore.setState({ processes, summary })
    vi.clearAllMocks()
  })

  it.each([87.6, 0])('uses measured system CPU (%s), independent of the legacy process sum', totalPercent => {
    useScannerStore.setState({ processes: [], summary: { ...summary, cpuTotal: 7 } })
    vi.mocked(useSystemMetrics).mockReturnValue({
      metrics: { ...systemMetrics, cpu: { ...systemMetrics.cpu, totalPercent } }, updatedAt: 1000, loading: false
    })
    render(<ProcessSummaryWidget item={createDashboardGridItem('process-summary', 0)} />)

    expect(screen.getByText(`${totalPercent.toFixed(1)}%`)).toBeDefined()
    expect(screen.getByText('dashboard.metrics.systemCpu')).toBeDefined()
    expect(screen.queryByText('7.0%')).toBeNull()
    expect(useSystemMetrics).toHaveBeenCalledWith(undefined, 'summary')
  })

  it('keeps unavailable CPU separate from measured zero and ranks measured rows first', () => {
    useScannerStore.setState({
      summary: { ...summary, cpuTotal: 0 },
      processes: [
        { ...baseProcess, name: 'unavailable', measurementAvailability: { cpu: false, memory: true } },
        { ...baseProcess, pid: 4243, name: 'legacy', cpu: 99 },
        { ...baseProcess, pid: 4244, name: 'idle', measurementAvailability: { cpu: true, memory: true } },
        { ...baseProcess, pid: 4245, name: 'busy', cpu: 12.5, measurementAvailability: { cpu: true, memory: true } }
      ]
    })
    vi.mocked(useSystemMetrics).mockReturnValue({
      metrics: { ...systemMetrics, cpu: { ...systemMetrics.cpu, available: false, totalPercent: 0 } },
      updatedAt: 1000, loading: false
    })
    render(<ProcessSummaryWidget item={createDashboardGridItem('process-summary', 0)} />)

    const rows = screen.getAllByRole('listitem').map(row => within(row))
    expect(rows.map(row => row.queryByText(/^(busy|idle|unavailable|legacy)$/)?.textContent))
      .toEqual(['busy', 'idle', 'unavailable', 'legacy'])
    expect(rows[0].getByText('12.5%')).toBeDefined()
    expect(rows[1].getByText('0.0%')).toBeDefined()
    expect(rows[2].getByText(unavailable)).toBeDefined()
    expect(rows[3].getByText(unavailable)).toBeDefined()
    expect(screen.getAllByText(unavailable)).toHaveLength(3)
    expect(screen.getAllByText('0.0%')).toHaveLength(1)
  })
})
