import { render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SystemMetrics } from '@shared/schemas/system-monitor'
import { useScannerStore } from '../../../stores/scannerStore'
import { useSystemMetrics } from '../../../hooks/useSystemMetrics'
import { createDashboardGridItem } from '../dashboard-model'
import SystemResourceWidget from './SystemResourceWidget'

vi.mock('../../../hooks/useSystemMetrics', () => ({ useSystemMetrics: vi.fn() }))
vi.mock('../../../hooks/useT', () => ({ useT: () => ({ t: (key: string) => key }) }))

const metrics: SystemMetrics = {
  ts: 42,
  cpu: { totalPercent: 87.6, available: true, source: 'windows-taskmgr', perCore: [], coreCount: 8, uptimeSec: 60 },
  mem: { totalBytes: 100, usedBytes: 70, availableBytes: 30, usedPercent: 70 },
  disk: { available: false }, network: { available: false }, gpu: { available: false },
  source: 'mixed', degraded: []
}

describe('SystemResourceWidget true system totals', () => {
  afterEach(() => vi.clearAllMocks())

  it('renders real system percentages and bars independently of legacy process sums', () => {
    const original = useScannerStore.getState().summary
    useScannerStore.setState({ summary: { ...original, cpuTotal: 5, memoryUsedPercent: 10 } })
    vi.mocked(useSystemMetrics).mockReturnValue({ metrics, updatedAt: 1000, loading: false })
    try {
      const view = render(<SystemResourceWidget item={createDashboardGridItem('system-resource', 0)} />)
      expect(screen.getAllByText('87.6%')).toHaveLength(2)
      expect(screen.getAllByText('70.0%')).toHaveLength(2)
      expect(view.container.querySelector('[style="width: 87.6%;"]')).not.toBeNull()
      expect(screen.queryByText('5.0%')).toBeNull()
      expect(screen.queryByText('10.0%')).toBeNull()
    } finally {
      useScannerStore.setState({ summary: original })
    }
  })

  it('shows unavailable CPU without a zero bar while preserving genuine zero memory', () => {
    vi.mocked(useSystemMetrics).mockReturnValue({
      metrics: { ...metrics, cpu: { ...metrics.cpu, available: false, totalPercent: 0 }, mem: { ...metrics.mem, usedPercent: 0 } },
      updatedAt: 1000, loading: false
    })
    const view = render(<SystemResourceWidget item={createDashboardGridItem('system-resource', 0)} />)
    expect(screen.getAllByText('monitor.process.common.unavailable')).toHaveLength(2)
    expect(screen.getAllByText('0.0%')).toHaveLength(2)
    expect(view.container.querySelectorAll('[style]')).toHaveLength(1)
  })
})
