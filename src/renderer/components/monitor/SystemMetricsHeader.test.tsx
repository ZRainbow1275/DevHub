import { render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { SystemMetrics } from '@shared/schemas/system-monitor'
import { SystemMetricsHeaderView } from './SystemMetricsHeader'

// 0602 UI merge — the two previously-stacked panels (per-process-sum StatCards + true-OS
// SystemMetricsHeader) are merged into ONE row. These tests lock the merge contract:
// all 8 metrics present, CPU/内存 de-duplicated to a single card sourced from true OS metrics,
// loading shows "计算中", and best-effort disk/net/gpu honestly show "不可用" (never a fabricated 0)
// with data-unavailable="true" preserved for the e2e contract.

function makeMetrics(overrides: Partial<SystemMetrics> = {}): SystemMetrics {
  return {
    ts: 1000,
    cpu: { totalPercent: 42.5, perCore: [10, 90], coreCount: 2, uptimeSec: 3600, available: true, source: 'systeminformation' },
    mem: {
      totalBytes: 16 * 1024 * 1024 * 1024,
      usedBytes: 8 * 1024 * 1024 * 1024,
      availableBytes: 8 * 1024 * 1024 * 1024,
      usedPercent: 50,
      cachedBytes: 2 * 1024 * 1024 * 1024,
      committedBytes: 10 * 1024 * 1024 * 1024
    },
    disk: { readRate: 1024, writeRate: 2048, available: true },
    network: { rxRate: 4096, txRate: 8192, available: true },
    gpu: { enginePercent: 25, memUsedBytes: 1024 * 1024 * 1024, memTotalBytes: 4 * 1024 * 1024 * 1024, available: true },
    source: 'systeminformation',
    degraded: [],
    ...overrides
  }
}

describe('SystemMetricsHeaderView (merged unified stat row)', () => {
  it('renders all 8 metric cards in a single grid with no duplicate CPU/内存', () => {
    render(<SystemMetricsHeaderView metrics={makeMetrics()} activeProcessCount={37} zombieCount={0} />)

    // All 8 labels present exactly once each (CPU + 内存 de-duplicated).
    for (const label of ['活跃进程', 'CPU', '内存', '磁盘', '网络', 'GPU', '运行时间', '僵尸进程']) {
      expect(screen.getAllByText(label)).toHaveLength(1)
    }
    // No legacy per-process-sum labels survive (those were the duplicated cards).
    expect(screen.queryByText('CPU 使用')).toBeNull()
    expect(screen.queryByText('内存使用')).toBeNull()

    // The 6 true-OS metric cards keep their e2e testids; the count cards are reachable too.
    const header = screen.getByTestId('sys-metrics-header')
    expect(header).toHaveAttribute('data-metrics-source', 'systeminformation')
    expect(header).toHaveAttribute('data-cpu-source', 'systeminformation')
    expect(header.style.gridTemplateColumns).toBe('')
    for (const id of [
      'sys-metric-process-count',
      'sys-metric-cpu',
      'sys-metric-mem',
      'sys-metric-disk',
      'sys-metric-net',
      'sys-metric-gpu',
      'sys-metric-uptime',
      'sys-metric-zombie-count'
    ]) {
      expect(within(header).getByTestId(id)).toBeInTheDocument()
    }
  })

  it('sources 活跃进程 / 僵尸进程 from the live process counts', () => {
    render(<SystemMetricsHeaderView metrics={makeMetrics()} activeProcessCount={37} zombieCount={3} />)
    // ResponsiveMetric renders the value in full/compact/minimal spans, so assert on card text content.
    expect(screen.getByTestId('sys-metric-process-count')).toHaveTextContent('37')
    expect(screen.getByTestId('sys-metric-zombie-count')).toHaveTextContent('3')
  })

  it('CPU + 内存 show the TRUE OS percent (not a process sum)', () => {
    render(<SystemMetricsHeaderView metrics={makeMetrics()} activeProcessCount={5} zombieCount={0} />)
    expect(screen.getByTestId('sys-metric-cpu')).toHaveTextContent('42.5%')
    expect(screen.getByTestId('sys-metric-mem')).toHaveTextContent('50.0%')
  })

  it('shows "计算中" on every metric card while loading (metrics === null)', () => {
    render(<SystemMetricsHeaderView metrics={null} activeProcessCount={0} zombieCount={0} />)
    for (const id of ['sys-metric-cpu', 'sys-metric-mem', 'sys-metric-disk', 'sys-metric-net', 'sys-metric-gpu', 'sys-metric-uptime']) {
      expect(within(screen.getByTestId(id)).getByText('计算中')).toBeInTheDocument()
    }
    // Best-effort cards are not flagged unavailable while still loading (avoid premature "不可用").
    expect(screen.getByTestId('sys-metric-disk')).toHaveAttribute('data-unavailable', 'false')
  })

  it('honest best-effort: disk/net/gpu show "不可用" (never 0) with data-unavailable="true"', () => {
    const metrics = makeMetrics({
      disk: { available: false },
      network: { available: false },
      gpu: { available: false }
    })
    render(<SystemMetricsHeaderView metrics={metrics} activeProcessCount={5} zombieCount={0} />)

    for (const id of ['sys-metric-disk', 'sys-metric-net', 'sys-metric-gpu']) {
      const card = screen.getByTestId(id)
      expect(card).toHaveAttribute('data-unavailable', 'true')
      expect(card).toHaveTextContent('不可用')
      expect(card.textContent ?? '').not.toMatch(/(^|[^.\d])0%?([^.\d]|$)/)
    }
  })

  it('shows observed VRAM without implying GPU usage is available', () => {
    const metrics = makeMetrics({ gpu: { available: false, memTotalBytes: 6 * 1024 ** 3 } })
    render(<SystemMetricsHeaderView metrics={metrics} activeProcessCount={5} zombieCount={0} />)
    const card = screen.getByTestId('sys-metric-gpu')
    expect(card).toHaveAttribute('data-unavailable', 'true')
    expect(card).toHaveTextContent('显存 不可用 / 6.0 GB')
  })

  it('honest CPU: unavailable compatibility placeholder 0 renders as "不可用", not 0.0%', () => {
    const metrics = makeMetrics({
      cpu: {
        totalPercent: 0,
        perCore: [],
        coreCount: 8,
        uptimeSec: 3600,
        available: false,
        source: 'os',
        unavailableReason: 'pdh-unavailable'
      },
      source: 'os'
    })
    render(<SystemMetricsHeaderView metrics={metrics} activeProcessCount={5} zombieCount={0} />)

    const header = screen.getByTestId('sys-metrics-header')
    const cpu = screen.getByTestId('sys-metric-cpu')
    expect(header).toHaveAttribute('data-cpu-source', 'os')
    expect(cpu).toHaveAttribute('data-unavailable', 'true')
    expect(cpu).toHaveTextContent('不可用')
    expect(cpu).not.toHaveTextContent('0.0%')
  })

  it('honest CPU: a real 0% reading remains visible and is not marked unavailable', () => {
    const metrics = makeMetrics({
      cpu: {
        totalPercent: 0,
        perCore: [],
        coreCount: 8,
        uptimeSec: 3600,
        available: true,
        source: 'pdh'
      },
      source: 'mixed'
    })
    render(<SystemMetricsHeaderView metrics={metrics} activeProcessCount={5} zombieCount={0} />)

    const header = screen.getByTestId('sys-metrics-header')
    const cpu = screen.getByTestId('sys-metric-cpu')
    expect(header).toHaveAttribute('data-cpu-source', 'pdh')
    expect(cpu).toHaveAttribute('data-unavailable', 'false')
    expect(cpu).toHaveTextContent('0.0%')
  })

  it('formats EVERY network/disk rate through formatRate (no raw float with many decimals)', () => {
    // Regression: the up-rate detail line used to emit a raw sub-KB float
    // ("↑ 302.05096333126164 B/s") because formatBytesValue did not round the <1024 branch.
    const metrics = makeMetrics({
      // sub-KB raw float (the bug repro) for ↑, KB-range for ↓; disk read/write likewise raw floats.
      network: { rxRate: 2457.6, txRate: 302.05096333126164, available: true },
      disk: { readRate: 511.7311, writeRate: 1536.4242, available: true }
    })
    render(<SystemMetricsHeaderView metrics={metrics} activeProcessCount={5} zombieCount={0} />)

    const net = screen.getByTestId('sys-metric-net')
    const disk = screen.getByTestId('sys-metric-disk')
    const netText = net.textContent ?? ''
    const diskText = disk.textContent ?? ''

    // The raw float must NOT survive anywhere in the card.
    expect(netText).not.toContain('302.05096333126164')
    expect(diskText).not.toContain('511.7311')
    expect(diskText).not.toContain('1536.4242')

    // No long raw decimal (>= 3 fractional digits) leaks through any rate field.
    expect(netText).not.toMatch(/\d+\.\d{3,}/)
    expect(diskText).not.toMatch(/\d+\.\d{3,}/)

    // The up-rate detail renders a clean formatted rate ("302 B/s") and the down-rate a KB rate.
    expect(net).toHaveTextContent(/↑\s*302\s?B\/s/)
    expect(net).toHaveTextContent(/↓\s*2\.4\s?KB\/s/)
    // Disk read (sub-KB rounded) + write (KB) both formatted.
    expect(disk).toHaveTextContent(/读\s*512\s?B\/s/)
    expect(disk).toHaveTextContent(/写\s*1\.5\s?KB\/s/)

    // Every rate token matches the rate format, never a bare raw float.
    const rateRegex = /\d+(\.\d+)?\s?(B|KB|MB|GB|TB)\/s/
    expect(netText).toMatch(rateRegex)
    expect(diskText).toMatch(rateRegex)

    const primaryDiskReading = disk.querySelector('[data-metric-reading="primary"]')
    expect(primaryDiskReading).toHaveAttribute('data-metric-prefix', '读')
    expect(primaryDiskReading?.querySelector('[data-metric-value]')).toHaveTextContent('512')
    expect(primaryDiskReading?.querySelector('[data-metric-unit]')).toHaveTextContent('B/s')
    expect(disk).toHaveClass('stat-card-container')
  })

  it('mem detail shows "提交 不可用" when committedBytes is missing (never fabricated 0)', () => {
    const metrics = makeMetrics({
      mem: {
        totalBytes: 16 * 1024 * 1024 * 1024,
        usedBytes: 8 * 1024 * 1024 * 1024,
        availableBytes: 8 * 1024 * 1024 * 1024,
        usedPercent: 50,
        cachedBytes: 2 * 1024 * 1024 * 1024
        // committedBytes omitted
      }
    })
    render(<SystemMetricsHeaderView metrics={metrics} activeProcessCount={5} zombieCount={0} />)
    expect(screen.getByTestId('sys-metric-mem')).toHaveTextContent('提交 不可用')
  })
})
