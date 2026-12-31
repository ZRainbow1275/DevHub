import os from 'node:os'
import { describe, it, expect } from 'vitest'

import { SystemMetricsCollector } from './SystemMetricsCollector'
import { currentTaskManagerCpuCounterSource } from './WindowsTaskManagerCpuSampler'

// source: 0602/00-master-prd §6.2 (ASSERT_TASKMGR_TRUE_SYSTEM_METRICS) + 02-spec §8/§9.
//
// The gate's SPECIFIC condition is parity with the live Windows Task Manager: system CPU%/mem% must be
// a TRUE OS reading (within tolerance), NOT a dev-process sum. That parity cannot be proven against
// hand-authored fixtures — it requires the LIVE collector running on a real host and an INDEPENDENT
// reference reading. This bench is therefore:
//   - gated to win32 (Task-Manager parity is a Windows proposition), and
//   - opt-in via DEVHUB_TASKMGR_BENCH=1 (it touches the live machine and depends on systeminformation
//     being present), so the default cross-platform `vitest run` neither runs nor counts it.
//
// It runs the REAL SystemMetricsCollector.sample() (no stub) and asserts the live system reading is a
// plausible true OS reading and that memory% agrees with an INDEPENDENT os.totalmem/os.freemem reading
// within tolerance — the structural proof that the header is true-system, not a dev-sum. Until this
// runs green on a real host (with a screen-captured Task-Manager side-by-side per §9), the
// ASSERT_TASKMGR_TRUE_SYSTEM_METRICS gate stays manual-only and MUST NOT be marked PASS on unit tests.

const ENABLED = process.platform === 'win32' && process.env.DEVHUB_TASKMGR_BENCH === '1'

// memory tolerance: live `available` from systeminformation vs os.freemem can differ (cached/standby
// accounting) but must be in the same ballpark, not off by a dev-process-sum-sized gap.
const MEM_PERCENT_TOLERANCE = 12
const CPU_SOURCE_TIMEOUT_MS = 10_000
const CPU_SOURCE_POLL_MS = 250
const EXPECTED_TASK_MANAGER_CPU_SOURCE = process.platform === 'win32'
  && currentTaskManagerCpuCounterSource() === 'processor-time'
  ? 'windows-taskmgr'
  : 'pdh'

async function waitForTaskManagerCpu(collector: SystemMetricsCollector) {
  const deadline = Number(process.hrtime.bigint() / 1_000_000n) + CPU_SOURCE_TIMEOUT_MS
  let metrics = await collector.sample()
  while (metrics.cpu.source !== EXPECTED_TASK_MANAGER_CPU_SOURCE && Number(process.hrtime.bigint() / 1_000_000n) < deadline) {
    await new Promise(resolve => setTimeout(resolve, CPU_SOURCE_POLL_MS))
    metrics = await collector.sample()
  }
  return metrics
}

describe.skipIf(!ENABLED)('ASSERT_TASKMGR_TRUE_SYSTEM_METRICS (live, win32, opt-in)', () => {
  it('live sample() yields a true-OS CPU% in [0,100] across two samples (not a dev-sum)', async () => {
    const collector = new SystemMetricsCollector({ preferTaskManagerCpu: true })
    try {
      const metrics = await waitForTaskManagerCpu(collector)

      // a real system CPU% is bounded to [0,100]; a dev-process SUM can exceed 100 or read ~0 when the
      // machine is busy with non-dev work — this bound is the gate's discriminating condition.
      expect(metrics.cpu.available).toBe(true)
      expect(metrics.cpu.source).toBe(EXPECTED_TASK_MANAGER_CPU_SOURCE)
      expect(metrics.cpu.totalPercent).toBeGreaterThanOrEqual(0)
      expect(metrics.cpu.totalPercent).toBeLessThanOrEqual(100)
      expect(metrics.cpu.coreCount).toBe(os.cpus().length)
      // per-core readings (when si supplies them) are also bounded true OS readings.
      for (const core of metrics.cpu.perCore) {
        expect(core).toBeGreaterThanOrEqual(0)
        expect(core).toBeLessThanOrEqual(100)
      }
    } finally {
      collector.dispose()
    }
  })

  it('live mem% agrees with an INDEPENDENT os.totalmem/os.freemem reading within tolerance', async () => {
    const collector = new SystemMetricsCollector({ preferTaskManagerCpu: true })
    try {
      const metrics = await collector.sample()

      const totalMem = os.totalmem()
      const independentUsedPercent = ((totalMem - os.freemem()) / totalMem) * 100

      expect(metrics.mem.totalBytes).toBe(totalMem)
      expect(metrics.mem.usedPercent).toBeGreaterThan(0)
      expect(metrics.mem.usedPercent).toBeLessThanOrEqual(100)
      // the collector reading and the independent OS reading must be in the same ballpark — proving it is
      // a true system reading, not a dev-process RSS sum.
      expect(Math.abs(metrics.mem.usedPercent - independentUsedPercent)).toBeLessThanOrEqual(MEM_PERCENT_TOLERANCE)
    } finally {
      collector.dispose()
    }
  })
})
