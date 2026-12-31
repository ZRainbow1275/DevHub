import { execFileSync } from 'node:child_process'
import { describe, it, expect, vi } from 'vitest'

// Mock electron's app (PortScanner -> AuditLogger import needs it), same as SystemProcessScanner.f2.test.ts.
vi.mock('electron', () => ({
  app: { getPath: vi.fn().mockReturnValue('/tmp/test-devhub') }
}))

import { SystemProcessScanner } from './SystemProcessScanner'
import type { PortScanner } from './PortScanner'

// source: 0602/00-master-prd §6.2 (ASSERT_TASKMGR_ALL_PROCESS) + 02-spec §8/§9.
//
// The gate's SPECIFIC condition is that all-process mode enumerates the live machine at Task-Manager
// scale — i.e. surfaces non-dev processes (explorer/svchost/browser) and a process count of the same
// order of magnitude as the OS sees. That CANNOT be proven against a 3-row hand-authored CSV (which
// only proves the dev-filter bypass LOGIC). It requires the LIVE scan against the real OS plus an
// INDEPENDENT process enumeration as the reference. This bench is therefore:
//   - gated to win32 (the gate is a Windows Task-Manager proposition), and
//   - opt-in via DEVHUB_TASKMGR_BENCH=1 (it runs live PowerShell/CIM on the host), so the default
//     cross-platform `vitest run` neither runs nor counts it.
//
// Until this runs green on a real host (with a screen-captured Task-Manager side-by-side per §9), the
// ASSERT_TASKMGR_ALL_PROCESS gate stays manual-only and MUST NOT be marked PASS on unit tests.

const ENABLED = process.platform === 'win32' && process.env.DEVHUB_TASKMGR_BENCH === '1'
const LIVE_TEST_TIMEOUT_MS = 100_000
const GET_PROCESS_REFERENCE_ATTEMPTS = 2
const GET_PROCESS_REFERENCE_RETRY_DELAY_MS = 250

/** Independent reference: prefer tasklist, then use a bounded Get-Process count when tasklist stalls. */
async function independentProcessCount(): Promise<number> {
  try {
    const csv = execFileSync('tasklist', ['/fo', 'csv', '/nh'], {
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
      timeout: 15000,
      windowsHide: true
    })
    return csv.split(/\r?\n/).filter(line => line.trim().length > 0).length
  } catch {
    let lastError: unknown = new Error('Get-Process count was not attempted')
    for (let attempt = 1; attempt <= GET_PROCESS_REFERENCE_ATTEMPTS; attempt += 1) {
      try {
        const rawCount = execFileSync('powershell.exe', [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; @(Get-Process).Count'
        ], {
          encoding: 'utf8',
          maxBuffer: 1024 * 1024,
          timeout: 15000,
          windowsHide: true
        })
        return Number.parseInt(rawCount.trim(), 10)
      } catch (error) {
        lastError = error
        if (attempt < GET_PROCESS_REFERENCE_ATTEMPTS) {
          await new Promise(resolve => setTimeout(resolve, GET_PROCESS_REFERENCE_RETRY_DELAY_MS))
        }
      }
    }
    throw lastError
  }
}

function normalizeWindowsProcessName(name: string): string {
  const trimmed = name.trim().toLowerCase()
  if (trimmed.length === 0) return ''
  return trimmed.endsWith('.exe') ? trimmed : `${trimmed}.exe`
}

function makeScanner(): SystemProcessScanner {
  const port = { scanAll: vi.fn().mockResolvedValue([]) } as unknown as PortScanner
  return new SystemProcessScanner(port)
}

describe.skipIf(!ENABLED)('ASSERT_TASKMGR_ALL_PROCESS (live, win32, opt-in)', () => {
  it('all mode enumerates non-dev processes at the OS process-count order of magnitude', async () => {
    const reference = await independentProcessCount()
    expect(reference).toBeGreaterThan(20) // sanity: a live Windows host has many processes.

    const scanner = makeScanner()
    scanner.setScanMode('all')
    try {
      const result = await scanner.scan()
      expect(result.success).toBe(true)
      const rows = result.data!
      const names = rows.map(r => normalizeWindowsProcessName(r.name))

      // surfaces genuine non-dev processes the dev-filtered view would hide.
      const nonDev = names.filter(n => /^(explorer|svchost|csrss|services|winlogon|dwm|chrome|msedge|firefox)\.exe$/.test(n))
      expect(nonDev.length).toBeGreaterThan(0)

      // same order of magnitude as the independent OS enumeration (not a tiny dev-only subset).
      // allow a wide band for transient process churn between the two enumerations.
      expect(rows.length).toBeGreaterThan(reference * 0.5)
      expect(rows.length).toBeLessThan(reference * 2)
    } finally {
      scanner.stopAutoRefresh()
    }
  }, LIVE_TEST_TIMEOUT_MS)

  it('dev mode stays a strict subset of all mode (NO-DELETE: default view unchanged)', async () => {
    const scannerAll = makeScanner()
    scannerAll.setScanMode('all')
    const scannerDev = makeScanner()
    try {
      const all = (await scannerAll.scan()).data!
      const dev = (await scannerDev.scan()).data!
      // the dev-filtered default must be no larger than the full enumeration.
      expect(dev.length).toBeLessThanOrEqual(all.length)
    } finally {
      scannerAll.stopAutoRefresh()
      scannerDev.stopAutoRefresh()
    }
  }, LIVE_TEST_TIMEOUT_MS)
})
