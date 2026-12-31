import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { dirname, isAbsolute, relative, resolve } from 'node:path'

import { describe, it, expect } from 'vitest'

import { toRecord } from '../integrations/nativeImport'
import {
  PdhSession,
  selectTaskManagerCpuCounter,
  type PdhCpuCounterSource,
  type PdhSystemCpuTotal
} from './PdhSession'
import { SystemMetricsCollector } from './SystemMetricsCollector'
import type { SystemMetrics } from '@shared/schemas/system-monitor'

// source: 0602/00-master-prd §6.2 (ASSERT_TASKMGR_TRUE_SYSTEM_METRICS) + 02-spec §5.2/§9.
//
// This bench proves the CPU fallback path on a REAL Windows host. It intentionally disables
// systeminformation.currentLoad by returning no systeminformation module, but it does NOT stub or hardcode
// PDH values: both assertions below read the live `_Total` counter through the resident PdhSession.
// The direct assertion also records which counter family won so Task Manager parity cannot silently
// regress from the counter selected for this Windows generation.
//
// Default test runs must stay deterministic and cross-platform, so this proof is opt-in:
//   DEVHUB_PDH_CPU_FALLBACK_BENCH=1 pnpm exec vitest run ...
//
// Passing this bench is a local forced-fallback proof. It complements, but does not replace, a future
// naturally-affected-host recording where systeminformation.currentLoad is unavailable without injection.

const NATURAL_HOST_PROBE_ENABLED = process.platform === 'win32' && process.env.DEVHUB_PDH_NATURAL_HOST_PROBE === '1'
const ENABLED = process.platform === 'win32' && process.env.DEVHUB_PDH_CPU_FALLBACK_BENCH === '1' && !NATURAL_HOST_PROBE_ENABLED
const POLL_INTERVAL_MS = 250
const LIVE_TIMEOUT_MS = 10_000
const PRIMARY_ATTEMPT_COUNT = 3
const PRIMARY_ATTEMPT_TIMEOUT_MS = 5_000
const PRIMARY_COLLECTOR_SCRIPT = `
const moduleRecord = await import('systeminformation')
const candidate = moduleRecord.default && typeof moduleRecord.default === 'object' ? moduleRecord.default : moduleRecord
if (!candidate || typeof candidate.currentLoad !== 'function') {
  process.stdout.write(JSON.stringify({ reason: candidate ? 'current-load-unavailable' : 'module-unavailable' }))
} else {
  const result = await candidate.currentLoad()
  process.stdout.write(JSON.stringify({ currentLoad: result?.currentLoad }))
}
`

interface PrimaryCollectorAttempt {
  attempt: number
  capturedAt: string
  available: boolean
  currentLoad?: number
  reason?: 'module-unavailable' | 'current-load-unavailable' | 'non-finite-current-load' | 'current-load-threw' | 'current-load-timeout'
  errorName?: string
  errorMessage?: string
}

function monotonicNowMs(): number {
  return Number(process.hrtime.bigint() / 1_000_000n)
}

async function delay(ms: number): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, ms))
}

function expectBoundedCpuPercent(totalPercent: number | undefined): asserts totalPercent is number {
  expect(totalPercent).toEqual(expect.any(Number))
  expect(Number.isFinite(totalPercent)).toBe(true)
  expect(totalPercent).toBeGreaterThanOrEqual(0)
  expect(totalPercent).toBeLessThanOrEqual(100)
}

function expectedTaskManagerCpuCounterForCurrentHost(): PdhCpuCounterSource {
  const releaseParts = os.release().split('.')
  let build = Number.parseInt(releaseParts[2] ?? '0', 10)
  let revision = Number.parseInt(releaseParts[3] ?? '0', 10)
  let installationType = 'Client'

  try {
    const output = execFileSync('powershell.exe', [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      '$v = Get-ItemProperty -LiteralPath "Registry::HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion"; [pscustomobject]@{ build = $v.CurrentBuildNumber; revision = $v.UBR; installationType = $v.InstallationType } | ConvertTo-Json -Compress'
    ], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5_000
    })
    const version = toRecord(JSON.parse(output))
    const registryBuild = Number.parseInt(String(version?.build ?? ''), 10)
    const registryRevision = Number.parseInt(String(version?.revision ?? ''), 10)
    if (Number.isFinite(registryBuild)) build = registryBuild
    if (Number.isFinite(registryRevision)) revision = registryRevision
    if (typeof version?.installationType === 'string' && version.installationType.trim()) {
      installationType = version.installationType
    }
  } catch {
    // The live PDH path has the same OSVersion fallback when the registry is unavailable.
  }

  return selectTaskManagerCpuCounter(
    Number.isFinite(build) ? build : 0,
    Number.isFinite(revision) ? revision : 0,
    installationType,
    process.env.DEVHUB_TASKMGR_CPU_COUNTER
  )
}

async function waitForLivePdhCpuTotal(session: PdhSession): Promise<PdhSystemCpuTotal> {
  const deadline = monotonicNowMs() + LIVE_TIMEOUT_MS
  let last: PdhSystemCpuTotal = { available: false }

  while (monotonicNowMs() < deadline) {
    session.requestSystemCpuTotal()
    await delay(POLL_INTERVAL_MS)
    last = session.getSystemCpuTotal()
    if (last.available) return last
  }

  return last
}

async function waitForCollectorPdhFallback(collector: SystemMetricsCollector): Promise<SystemMetrics> {
  const deadline = monotonicNowMs() + LIVE_TIMEOUT_MS
  let last = await collector.sample()

  while (monotonicNowMs() < deadline) {
    if (last.cpu.available && last.cpu.source === 'pdh') return last
    await delay(POLL_INTERVAL_MS)
    last = await collector.sample()
  }

  return last
}

function timestampForFile(): string {
  return new Date().toISOString().replace(/[:.]/g, '-')
}

function naturalHostReportPath(): string {
  const artifactRoot = resolve(process.cwd(), 'artifacts', 'r9-pdh-natural-host-probe')
  const requested = process.env.DEVHUB_PDH_NATURAL_HOST_REPORT?.trim()
  const reportPath = requested
    ? resolve(process.cwd(), requested)
    : resolve(artifactRoot, `${timestampForFile()}-r9-pdh-natural-host-probe.json`)
  const relativePath = relative(artifactRoot, reportPath)
  if (!relativePath || relativePath.startsWith('..') || isAbsolute(relativePath) || !relativePath.endsWith('.json')) {
    throw new Error('DEVHUB_PDH_NATURAL_HOST_REPORT must resolve to a JSON file under artifacts/r9-pdh-natural-host-probe')
  }
  return reportPath
}

function errorDetails(error: unknown): Pick<PrimaryCollectorAttempt, 'errorName' | 'errorMessage'> {
  if (error instanceof Error) {
    return {
      errorName: error.name,
      errorMessage: error.message.slice(0, 2_000)
    }
  }
  return {
    errorName: 'NonErrorThrow',
    errorMessage: String(error).slice(0, 2_000)
  }
}

function runBoundedNodeScript(script: string, timeoutMs: number): string {
  return execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf8',
    killSignal: 'SIGKILL',
    maxBuffer: 1024 * 1024,
    timeout: timeoutMs,
    windowsHide: true
  })
}

function isSubprocessTimeout(error: unknown): boolean {
  const record = toRecord(error)
  return record?.code === 'ETIMEDOUT'
}

async function readPrimaryCollectorAttempt(attempt: number): Promise<PrimaryCollectorAttempt> {
  const capturedAt = new Date().toISOString()
  try {
    const result = toRecord(JSON.parse(runBoundedNodeScript(PRIMARY_COLLECTOR_SCRIPT, PRIMARY_ATTEMPT_TIMEOUT_MS)))
    if (result?.reason === 'module-unavailable' || result?.reason === 'current-load-unavailable') {
      return { attempt, capturedAt, available: false, reason: result.reason }
    }
    const value = result?.currentLoad
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return { attempt, capturedAt, available: false, reason: 'non-finite-current-load' }
    }
    return { attempt, capturedAt, available: true, currentLoad: value }
  } catch (error) {
    return {
      attempt,
      capturedAt,
      available: false,
      reason: isSubprocessTimeout(error) ? 'current-load-timeout' : 'current-load-threw',
      ...errorDetails(error)
    }
  }
}

async function readPrimaryCollectorAttempts(): Promise<PrimaryCollectorAttempt[]> {
  const attempts: PrimaryCollectorAttempt[] = []
  for (let attempt = 1; attempt <= PRIMARY_ATTEMPT_COUNT; attempt += 1) {
    attempts.push(await readPrimaryCollectorAttempt(attempt))
    if (attempt < PRIMARY_ATTEMPT_COUNT) await delay(POLL_INTERVAL_MS)
  }
  return attempts
}

function boundedCpuPercent(value: number | undefined): boolean {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100
}

async function sampleNaturalCollector(primaryConsistentlyUnavailable: boolean): Promise<SystemMetrics> {
  const collector = new SystemMetricsCollector({ now: monotonicNowMs })
  try {
    if (!primaryConsistentlyUnavailable) return await collector.sample()
    return await waitForCollectorPdhFallback(collector)
  } finally {
    collector.dispose()
  }
}

describe('bounded natural-host primary collector subprocess', () => {
  it('terminates a real hung Node child at the configured deadline', () => {
    const startedAt = monotonicNowMs()
    let error: unknown
    try {
      runBoundedNodeScript('setInterval(() => {}, 1_000)', 250)
    } catch (caught) {
      error = caught
    }
    expect(isSubprocessTimeout(error)).toBe(true)
    expect(monotonicNowMs() - startedAt).toBeLessThan(2_000)
  })
})

describe.skipIf(!ENABLED)('PDH Task Manager CPU total (live, win32, opt-in)', () => {
  it('reads the version-selected live Task Manager CPU counter through the resident PdhSession', async () => {
    const session = new PdhSession({ sampleIntervalMs: 0 })
    session.start()

    try {
      const sample = await waitForLivePdhCpuTotal(session)

      expect(sample.available).toBe(true)
      expectBoundedCpuPercent(sample.totalPercent)
      expect(sample.counterSource).toBe(expectedTaskManagerCpuCounterForCurrentHost())
    } finally {
      session.dispose()
    }
  }, LIVE_TIMEOUT_MS + 2_000)

  it('uses the real PDH _Total sample when systeminformation.currentLoad is unavailable', async () => {
    const collector = new SystemMetricsCollector({
      loadModule: async () => null,
      now: monotonicNowMs
    })

    try {
      const metrics = await waitForCollectorPdhFallback(collector)

      expect(metrics.cpu.available).toBe(true)
      expect(metrics.cpu.source).toBe('pdh')
      expect(metrics.cpu.perCore).toEqual([])
      expect(metrics.cpu.coreCount).toBeGreaterThan(0)
      expect(metrics.cpu.unavailableReason).toBeUndefined()
      expectBoundedCpuPercent(metrics.cpu.totalPercent)
    } finally {
      collector.dispose()
    }
  }, LIVE_TIMEOUT_MS + 2_000)
})

describe.skipIf(!NATURAL_HOST_PROBE_ENABLED)('PDH naturally affected host probe (live, win32, no injection)', () => {
  it('records whether this real host qualifies for owner evidence without claiming gate closure', async () => {
    const reportPath = naturalHostReportPath()
    const primaryAttempts = await readPrimaryCollectorAttempts()
    const primaryCollectorFailureObserved = primaryAttempts.every(attempt => !attempt.available)
    const primaryCollectorIntermittent = !primaryCollectorFailureObserved && primaryAttempts.some(attempt => !attempt.available)
    const metrics = await sampleNaturalCollector(primaryCollectorFailureObserved)
    const pdhFallbackObserved = metrics.cpu.source === 'pdh' && metrics.cpu.available && boundedCpuPercent(metrics.cpu.totalPercent)
    const qualifiesForOwnerEvidence = primaryCollectorFailureObserved && pdhFallbackObserved
    const relativeReportPath = relative(process.cwd(), reportPath).replace(/\\/g, '/')
    const report = {
      schemaVersion: 'devhub-r9-pdh-natural-host-probe-v1',
      proofKind: 'r9-pdh-natural-host-probe',
      capturedAt: new Date().toISOString(),
      gateId: 'PDH_NATURALLY_AFFECTED_HOST_PROOF',
      ownerActionId: 'R9-ACTION-PDH-NATURALLY-AFFECTED-HOST',
      command: 'DEVHUB_PDH_NATURAL_HOST_PROBE=1 pnpm exec vitest run src/main/services/monitor/SystemMetricsCollector.pdh-fallback-bench.test.ts --pool=forks --maxWorkers=1',
      reportPath: relativeReportPath,
      host: {
        platform: process.platform,
        arch: process.arch,
        osRelease: os.release(),
        osVersion: os.version(),
        cpuCoreCount: os.cpus().length,
        nodeVersion: process.version,
        stableHostReference: createHash('sha256').update(`${os.hostname()}\0${os.release()}\0${process.arch}`).digest('hex')
      },
      primaryCollector: {
        method: 'systeminformation.currentLoad',
        attemptCount: primaryAttempts.length,
        failureObserved: primaryCollectorFailureObserved,
        intermittentFailureObserved: primaryCollectorIntermittent,
        attempts: primaryAttempts
      },
      fallback: {
        source: metrics.cpu.source,
        available: metrics.cpu.available,
        totalPercent: metrics.cpu.totalPercent,
        coreCount: metrics.cpu.coreCount,
        degraded: metrics.degraded,
        pdhFallbackObserved
      },
      outcome: qualifiesForOwnerEvidence
        ? 'qualifies-for-owner-evidence'
        : primaryCollectorFailureObserved
          ? 'primary-failed-pdh-not-observed'
          : primaryCollectorIntermittent
            ? 'primary-intermittent-or-recovered'
            : 'host-not-naturally-affected',
      probeCompleted: true,
      qualifiesForOwnerEvidence,
      productGateClosed: false,
      readyToClaimR9Complete: false,
      limitations: [
        'The probe does not inject or disable systeminformation.currentLoad.',
        'A host-not-naturally-affected outcome is truthful host characterization, not PDH gate evidence.',
        'A qualifying report still requires a strict owner-evidence wrapper and an independent closure-review decision.'
      ]
    }

    expect(report.primaryCollector.attemptCount).toBe(PRIMARY_ATTEMPT_COUNT)
    expect(report.qualifiesForOwnerEvidence).toBe(primaryCollectorFailureObserved && pdhFallbackObserved)
    expect(report.productGateClosed).toBe(false)
    expect(report.readyToClaimR9Complete).toBe(false)

    mkdirSync(dirname(reportPath), { recursive: true })
    writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
    const written = JSON.parse(readFileSync(reportPath, 'utf8')) as { schemaVersion?: unknown; qualifiesForOwnerEvidence?: unknown }
    expect(written.schemaVersion).toBe('devhub-r9-pdh-natural-host-probe-v1')
    expect(written.qualifiesForOwnerEvidence).toBe(qualifiesForOwnerEvidence)
    process.stdout.write(`[DevHub][R9PdhNaturalHostProbe] ${relativeReportPath}\n`)
  }, LIVE_TIMEOUT_MS + 8_000)
})
