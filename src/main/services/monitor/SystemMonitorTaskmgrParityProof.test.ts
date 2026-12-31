import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { dirname } from 'node:path'
import process from 'node:process'
import { describe, expect, it, vi } from 'vitest'

// Mock electron's app (PortScanner -> AuditLogger import needs it), same as F2 process scanner tests.
vi.mock('electron', () => ({
  app: { getPath: vi.fn().mockReturnValue('/tmp/test-devhub') }
}))

import { SystemProcessScanner, type RawProcessEnumerationSnapshot } from '../SystemProcessScanner'
import type { PortScanner } from '../PortScanner'
import { buildSystemMetrics, SystemMetricsCollector } from './SystemMetricsCollector'
import { currentTaskManagerCpuCounterSource } from './WindowsTaskManagerCpuSampler'
import type { ProcessInfo } from '@shared/types-extended'

const ENABLED = process.platform === 'win32' && process.env.DEVHUB_TASKMGR_PARITY_PROOF === '1'
const REPORT_PATH = process.env.DEVHUB_TASKMGR_PARITY_REPORT
const MEM_PERCENT_TOLERANCE = 12
const MEM_PERCENT_SAMPLING_JITTER_MARGIN = 0.5
const MEM_PERCENT_EFFECTIVE_TOLERANCE = MEM_PERCENT_TOLERANCE + MEM_PERCENT_SAMPLING_JITTER_MARGIN
const PROCESS_COUNT_MIN_RATIO = 0.5
const PROCESS_COUNT_MAX_RATIO = 2
const PROOF_TEST_TIMEOUT_MS = 110_000
const PARITY_SCAN_SNAPSHOT_TTL_MS = 120_000
const GET_PROCESS_REFERENCE_ATTEMPTS = 2
const GET_PROCESS_REFERENCE_RETRY_DELAY_MS = 250
const PROCESS_CPU_SAMPLE_WINDOW_MS = 1100
const PROCESS_CPU_EXERCISE_MS = 600
const TASK_MANAGER_CPU_SOURCE_TIMEOUT_MS = 10_000
const TASK_MANAGER_CPU_SOURCE_POLL_MS = 250
const EXPECTED_TASK_MANAGER_CPU_SOURCE = process.platform === 'win32'
  && currentTaskManagerCpuCounterSource() === 'processor-time'
  ? 'windows-taskmgr'
  : 'pdh'
const TASK_MANAGER_REQUIRED_COLUMNS = ['pid', 'name', 'cpu', 'memory'] as const

type TaskManagerRequiredColumn = typeof TASK_MANAGER_REQUIRED_COLUMNS[number]
type ProcessCountReferenceSource = 'tasklist' | 'get-process'

interface ProcessCountReference {
  source: ProcessCountReferenceSource
  processCount: number
  tasklistCount: number | null
  tasklistError: string | null
}

interface ProofCase {
  name: string
  passed: boolean
  details: unknown
  error?: string
}

interface TaskManagerComparableColumnSummary {
  requiredColumns: TaskManagerRequiredColumn[]
  sampledRowCount: number
  rowsWithComparableColumns: number
  missingColumnRowCount: number
  missingColumnRows: Array<{
    pid: number | null
    name: string | null
    missingColumns: TaskManagerRequiredColumn[]
  }>
  cpuPercentRange: { min: number | null; max: number | null }
  memoryMbRange: { min: number | null; max: number | null }
  cpuSampleWindowMs: number | null
  positiveCpuRowCount: number
  currentProcessCpuPercent: number | null
}

interface TaskmgrParityReport {
  schemaVersion: 'devhub-taskmgr-parity-proof-v1'
  generatedAt: string
  hostPlatform: NodeJS.Platform
  hostRelease: string
  proofKind: 'live-no-window-os-parity-proof'
  allPassed: boolean
  summary: {
    independentProcessCount: number
    independentProcessSource: ProcessCountReferenceSource | null
    tasklistCount: number | null
    tasklistError: string | null
    allModeCount: number
    devModeCount: number
    allModeRawProcessEnumeration: RawProcessEnumerationSnapshot | null
    devModeRawProcessEnumeration: RawProcessEnumerationSnapshot | null
    memoryBestReferenceDelta: number | null
    memoryBestReferenceSource: string | null
    memoryReferenceWindowSpread: number | null
    memoryTolerance: number
    memorySamplingJitterMargin: number
    memoryEffectiveTolerance: number
    taskManagerComparableColumns: TaskManagerComparableColumnSummary | null
  }
  assertions: {
    independentProcessReferenceLive: boolean
    independentProcessReferenceSourceAllowed: boolean
    allProcessReachable: boolean
    devModeStrictSubset: boolean
    rawProcessSourceObservable: boolean
    rawProcessSourceAllowed: boolean
    rawProcessSnapshotReuseObservable: boolean
    memoryWithinTolerance: boolean
    memoryDerivesUsedFromAvailableWhenAvailablePresent: boolean
    taskManagerComparableColumnsPresent: boolean
    taskManagerComparableProcessCountPositive: boolean
    taskManagerCpuActivityObserved: boolean
  }
  cases: ProofCase[]
  limitations: string[]
  references: {
    tasklist: string
    getProcess: string
    nodeOsMemory: string
  }
}

interface MemoryReference {
  source: 'node-os' | 'win32-cim'
  phase: 'before' | 'after'
  totalBytes: number
  freeBytes: number
  usedPercent: number
  error?: string
}

interface MemoryReferenceDelta {
  source: MemoryReference['source']
  phase: MemoryReference['phase']
  usedPercent: number
  delta: number
}

interface MemoryParityEvaluation {
  devhubUsedPercent: number
  bestReference: MemoryReferenceDelta | null
  references: MemoryReference[]
  validReferenceCount: number
  deltas: MemoryReferenceDelta[]
  referenceWindowSpread: number | null
  tolerance: number
  samplingJitterMargin: number
  effectiveTolerance: number
  withinTolerance: boolean
}

class ProofAssertionError extends Error {
  readonly details: unknown

  constructor(message: string, details: unknown) {
    super(message)
    this.name = 'ProofAssertionError'
    this.details = details
  }
}

function assertCondition(condition: boolean, message: string, details?: unknown): void {
  if (condition) return
  if (details !== undefined) throw new ProofAssertionError(message, details)
  throw new Error(message)
}

function isAllowedRawProcessSource(snapshot: RawProcessEnumerationSnapshot | null): boolean {
  if (!snapshot) return false
  if (!['cim', 'get-process', 'tasklist', 'cache'].includes(snapshot.source)) return false
  if (snapshot.source === 'cache') {
    return snapshot.cachedSource === 'cim' ||
      snapshot.cachedSource === 'get-process' ||
      snapshot.cachedSource === 'tasklist'
  }
  return snapshot.cachedSource === undefined
}

function requireRawProcessEnumerationSnapshot(
  scanner: SystemProcessScanner,
  context: string
): RawProcessEnumerationSnapshot {
  const snapshot = scanner.getRawProcessEnumerationSnapshot()
  if (!snapshot) {
    throw new Error(`${context} did not expose raw process enumeration source metadata`)
  }
  assertCondition(isAllowedRawProcessSource(snapshot), `${context} exposed invalid raw process enumeration source metadata`)
  assertCondition(snapshot.processCount > 0, `${context} raw process enumeration source had no processes`)
  return snapshot
}

function isRawProcessSnapshotReuseObservable(
  allSnapshot: RawProcessEnumerationSnapshot | null,
  devSnapshot: RawProcessEnumerationSnapshot | null
): boolean {
  if (!allSnapshot || !devSnapshot) return false
  return devSnapshot.source === 'cache' && devSnapshot.cachedSource === allSnapshot.source
}

async function captureCase(name: string, run: () => unknown | Promise<unknown>): Promise<ProofCase> {
  try {
    const details = await run()
    return { name, passed: true, details: details ?? {} }
  } catch (error) {
    return {
      name,
      passed: false,
      details: error instanceof ProofAssertionError ? error.details : null,
      error: error instanceof Error ? error.message : String(error)
    }
  }
}

function evaluateMemoryParity(devhubUsedPercent: number, references: MemoryReference[]): MemoryParityEvaluation {
  const validReferences = references.filter(item =>
    Number.isFinite(item.usedPercent) &&
    item.usedPercent >= 0 &&
    item.usedPercent <= 100 &&
    item.totalBytes > 0)
  const deltas = validReferences.map(reference => ({
    source: reference.source,
    phase: reference.phase,
    usedPercent: reference.usedPercent,
    delta: Math.abs(devhubUsedPercent - reference.usedPercent)
  })).sort((left, right) => left.delta - right.delta)
  const usedPercents = validReferences.map(reference => reference.usedPercent)
  const referenceWindowSpread = usedPercents.length > 0
    ? Math.max(...usedPercents) - Math.min(...usedPercents)
    : null
  const bestReference = deltas[0] ?? null

  return {
    devhubUsedPercent,
    bestReference,
    references,
    validReferenceCount: validReferences.length,
    deltas,
    referenceWindowSpread,
    tolerance: MEM_PERCENT_TOLERANCE,
    samplingJitterMargin: MEM_PERCENT_SAMPLING_JITTER_MARGIN,
    effectiveTolerance: MEM_PERCENT_EFFECTIVE_TOLERANCE,
    withinTolerance: bestReference !== null && bestReference.delta <= MEM_PERCENT_EFFECTIVE_TOLERANCE
  }
}

async function readGetProcessCountWithRetry(readCount: () => string): Promise<number> {
  let lastError: unknown = new Error('Get-Process count was not attempted')
  for (let attempt = 1; attempt <= GET_PROCESS_REFERENCE_ATTEMPTS; attempt += 1) {
    try {
      const rawCount = readCount()
      const processCount = Number.parseInt(rawCount.trim(), 10)
      assertCondition(Number.isInteger(processCount) && processCount > 0, `invalid Get-Process count: ${rawCount.trim()}`)
      return processCount
    } catch (error) {
      lastError = error
      if (attempt < GET_PROCESS_REFERENCE_ATTEMPTS) {
        await new Promise(resolve => setTimeout(resolve, GET_PROCESS_REFERENCE_RETRY_DELAY_MS))
      }
    }
  }
  throw lastError
}

async function independentProcessReference(): Promise<ProcessCountReference> {
  try {
    const csv = execFileSync('tasklist', ['/fo', 'csv', '/nh'], {
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
      timeout: 15000,
      windowsHide: true
    })
    const processCount = csv.split(/\r?\n/).filter(line => line.trim().length > 0).length
    return {
      source: 'tasklist',
      processCount,
      tasklistCount: processCount,
      tasklistError: null
    }
  } catch (tasklistError) {
    const processCount = await readGetProcessCountWithRetry(() => execFileSync('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; @(Get-Process).Count'
    ], {
      encoding: 'utf8',
      maxBuffer: 1024 * 1024,
      timeout: 15000,
      windowsHide: true
    }))
    return {
      source: 'get-process',
      processCount,
      tasklistCount: null,
      tasklistError: tasklistError instanceof Error ? tasklistError.message : String(tasklistError)
    }
  }
}

function nodeMemoryReference(phase: MemoryReference['phase']): MemoryReference {
  const totalBytes = os.totalmem()
  const freeBytes = os.freemem()
  return {
    source: 'node-os',
    phase,
    totalBytes,
    freeBytes,
    usedPercent: ((totalBytes - freeBytes) / totalBytes) * 100
  }
}

function windowsCimMemoryReference(phase: MemoryReference['phase']): MemoryReference {
  try {
    const raw = execFileSync('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-Command',
      "$os = Get-CimInstance Win32_OperatingSystem; [pscustomobject]@{TotalVisibleMemorySize=$os.TotalVisibleMemorySize;FreePhysicalMemory=$os.FreePhysicalMemory} | ConvertTo-Json -Compress"
    ], {
      encoding: 'utf8',
      maxBuffer: 1024 * 1024,
      timeout: 15000,
      windowsHide: true
    })
    const parsed = JSON.parse(raw.trim()) as { TotalVisibleMemorySize?: number; FreePhysicalMemory?: number }
    const totalBytes = Number(parsed.TotalVisibleMemorySize) * 1024
    const freeBytes = Number(parsed.FreePhysicalMemory) * 1024
    assertCondition(Number.isFinite(totalBytes) && totalBytes > 0, 'invalid CIM TotalVisibleMemorySize')
    assertCondition(Number.isFinite(freeBytes) && freeBytes >= 0, 'invalid CIM FreePhysicalMemory')
    return {
      source: 'win32-cim',
      phase,
      totalBytes,
      freeBytes,
      usedPercent: ((totalBytes - freeBytes) / totalBytes) * 100
    }
  } catch (error) {
    return {
      source: 'win32-cim',
      phase,
      totalBytes: 0,
      freeBytes: 0,
      usedPercent: Number.NaN,
      error: error instanceof Error ? error.message : String(error)
    }
  }
}

function memoryReferences(phase: MemoryReference['phase']): MemoryReference[] {
  return [
    nodeMemoryReference(phase),
    windowsCimMemoryReference(phase)
  ]
}

function makeScanner(): SystemProcessScanner {
  const port = { scanAll: vi.fn().mockResolvedValue([]) } as unknown as PortScanner
  const scanner = new SystemProcessScanner(port)
  scanner.setDeepRowFields(false)
  scanner.setRawProcessSnapshotTtlMs(PARITY_SCAN_SNAPSHOT_TTL_MS)
  return scanner
}

function normalizeWindowsProcessName(name: string): string {
  const trimmed = name.trim().toLowerCase()
  if (trimmed.length === 0) return ''
  return trimmed.endsWith('.exe') ? trimmed : `${trimmed}.exe`
}

async function scanProcesses(scanner: SystemProcessScanner, mode: 'dev' | 'all'): Promise<ProcessInfo[]> {
  scanner.setScanMode(mode)
  const result = await scanner.scan()
  if (!result.success || !result.data) {
    throw new Error(result.error ?? `scan(${mode}) failed without error message`)
  }
  return result.data
}

function nonDevExamples(rows: ProcessInfo[]): string[] {
  const examples = rows
    .map(row => normalizeWindowsProcessName(row.name))
    .filter(name => /^(explorer|svchost|csrss|services|winlogon|dwm|chrome|msedge|firefox|registry|system)\.exe$/.test(name))
  return Array.from(new Set(examples)).slice(0, 8)
}

function finiteRange(values: number[]): { min: number | null; max: number | null } {
  if (values.length === 0) return { min: null, max: null }
  return {
    min: Math.min(...values),
    max: Math.max(...values)
  }
}

function hasRequiredTaskManagerColumns(summary: TaskManagerComparableColumnSummary | null): boolean {
  if (!summary) return false
  return TASK_MANAGER_REQUIRED_COLUMNS.every(column => summary.requiredColumns.includes(column)) &&
    summary.sampledRowCount > 0 &&
    summary.rowsWithComparableColumns === summary.sampledRowCount &&
    summary.missingColumnRowCount === 0
}

function hasPositiveTaskManagerComparableSample(summary: TaskManagerComparableColumnSummary | null): boolean {
  return summary !== null && summary.sampledRowCount > 0
}

function hasObservedTaskManagerCpuActivity(summary: TaskManagerComparableColumnSummary | null): boolean {
  return summary !== null &&
    summary.cpuSampleWindowMs !== null &&
    summary.cpuSampleWindowMs >= PROCESS_CPU_SAMPLE_WINDOW_MS &&
    summary.positiveCpuRowCount > 0 &&
    summary.currentProcessCpuPercent !== null &&
    summary.currentProcessCpuPercent > 0 &&
    summary.cpuPercentRange.max !== null &&
    summary.cpuPercentRange.max > 0
}

function exerciseCurrentProcessCpu(durationMs: number): number {
  const deadline = process.hrtime.bigint() + BigInt(durationMs) * 1_000_000n
  let iterations = 0
  while (process.hrtime.bigint() < deadline) iterations += 1
  return iterations
}

async function waitForTaskManagerCpu(collector: SystemMetricsCollector) {
  const deadline = process.hrtime.bigint() +
    BigInt(TASK_MANAGER_CPU_SOURCE_TIMEOUT_MS) * 1_000_000n
  let metrics = await collector.sample()
  while (metrics.cpu.source !== EXPECTED_TASK_MANAGER_CPU_SOURCE && process.hrtime.bigint() < deadline) {
    await new Promise(resolve => setTimeout(resolve, TASK_MANAGER_CPU_SOURCE_POLL_MS))
    metrics = await collector.sample()
  }
  return metrics
}

function summarizeTaskManagerComparableColumns(
  rows: ProcessInfo[],
  cpuSampleWindowMs: number | null
): TaskManagerComparableColumnSummary {
  const missingColumnRows: TaskManagerComparableColumnSummary['missingColumnRows'] = []
  const cpuValues: number[] = []
  const memoryValues: number[] = []
  let missingColumnRowCount = 0

  for (const row of rows) {
    const missingColumns: TaskManagerRequiredColumn[] = []
    if (!Number.isInteger(row.pid) || row.pid <= 0) missingColumns.push('pid')
    if (typeof row.name !== 'string' || row.name.trim().length === 0) missingColumns.push('name')
    if (typeof row.cpu !== 'number' || !Number.isFinite(row.cpu) || row.cpu < 0) missingColumns.push('cpu')
    if (typeof row.memory !== 'number' || !Number.isFinite(row.memory) || row.memory < 0) missingColumns.push('memory')

    if (missingColumns.length > 0) {
      missingColumnRowCount += 1
      if (missingColumnRows.length < 10) {
        missingColumnRows.push({
          pid: Number.isInteger(row.pid) ? row.pid : null,
          name: typeof row.name === 'string' ? row.name : null,
          missingColumns
        })
      }
      continue
    }

    cpuValues.push(row.cpu)
    memoryValues.push(row.memory)
  }

  return {
    requiredColumns: [...TASK_MANAGER_REQUIRED_COLUMNS],
    sampledRowCount: rows.length,
    rowsWithComparableColumns: rows.length - missingColumnRowCount,
    missingColumnRowCount,
    missingColumnRows,
    cpuPercentRange: finiteRange(cpuValues),
    memoryMbRange: finiteRange(memoryValues),
    cpuSampleWindowMs,
    positiveCpuRowCount: cpuValues.filter(value => value > 0).length,
    currentProcessCpuPercent: rows.find(row => row.pid === process.pid)?.cpu ?? null
  }
}

async function runProof(): Promise<TaskmgrParityReport> {
  const cases: ProofCase[] = []
  const scanner = makeScanner()
  let independentProcessCount = 0
  let independentProcessSource: ProcessCountReferenceSource | null = null
  let tasklistCount: number | null = null
  let tasklistError: string | null = null
  let allRows: ProcessInfo[] = []
  let devRowsCount = 0
  let allModeRawProcessEnumeration: RawProcessEnumerationSnapshot | null = null
  let devModeRawProcessEnumeration: RawProcessEnumerationSnapshot | null = null
  let memoryBestReferenceDelta: number | null = null
  let memoryBestReferenceSource: string | null = null
  let memoryReferenceWindowSpread: number | null = null
  let memoryDerivesUsedFromAvailableWhenAvailablePresent = false
  let taskManagerComparableColumns: TaskManagerComparableColumnSummary | null = null
  let cpuSampleWindowMs: number | null = null

  try {
    cases.push(await captureCase('independent-process-count-reference-is-live', async () => {
      const reference = await independentProcessReference()
      independentProcessCount = reference.processCount
      independentProcessSource = reference.source
      tasklistCount = reference.tasklistCount
      tasklistError = reference.tasklistError
      assertCondition(independentProcessCount > 20, `expected a live Windows host process count > 20, got ${independentProcessCount}`)
      return reference
    }))

    cases.push(await captureCase('devhub-all-process-mode-matches-independent-os-count-order-of-magnitude', async () => {
      if (independentProcessCount === 0) {
        const reference = await independentProcessReference()
        independentProcessCount = reference.processCount
        independentProcessSource = reference.source
        tasklistCount = reference.tasklistCount
        tasklistError = reference.tasklistError
      }
      const coldStartRows = await scanProcesses(scanner, 'all')
      const coldStartRawProcessEnumeration = requireRawProcessEnumerationSnapshot(scanner, 'all-process cold-start scan')
      scanner.setRawProcessSnapshotTtlMs(0)
      const cpuSampleStartedAt = process.hrtime.bigint()
      const cpuExerciseIterations = exerciseCurrentProcessCpu(PROCESS_CPU_EXERCISE_MS)
      await new Promise(resolve => setTimeout(
        resolve,
        PROCESS_CPU_SAMPLE_WINDOW_MS - PROCESS_CPU_EXERCISE_MS
      ))
      scanner.setRawProcessSnapshotTtlMs(PARITY_SCAN_SNAPSHOT_TTL_MS)
      allRows = await scanProcesses(scanner, 'all')
      cpuSampleWindowMs = Number((process.hrtime.bigint() - cpuSampleStartedAt) / 1_000_000n)
      allModeRawProcessEnumeration = requireRawProcessEnumerationSnapshot(scanner, 'all-process sampled scan')
      if (!allModeRawProcessEnumeration) {
        throw new Error('sampled all-process scan did not expose source metadata')
      }
      const examples = nonDevExamples(allRows)
      assertCondition(examples.length > 0, 'all-process scan did not surface known non-dev Windows process names')
      assertCondition(allRows.length > independentProcessCount * PROCESS_COUNT_MIN_RATIO, `all-process rows too low: rows=${allRows.length}, reference=${independentProcessCount}`)
      assertCondition(allRows.length < independentProcessCount * PROCESS_COUNT_MAX_RATIO, `all-process rows too high: rows=${allRows.length}, reference=${independentProcessCount}`)
      assertCondition(allModeRawProcessEnumeration.source !== 'cache', 'sampled all-process scan should record a refreshed real OS source before cache reuse')
      return {
        independentProcessCount,
        independentProcessSource,
        tasklistCount,
        tasklistError,
        devhubAllRows: allRows.length,
        minRatio: PROCESS_COUNT_MIN_RATIO,
        maxRatio: PROCESS_COUNT_MAX_RATIO,
        nonDevExamples: examples,
        deepRowFieldsDisabledForProof: true,
        snapshotTtlMs: PARITY_SCAN_SNAPSHOT_TTL_MS,
        coldStartRowCount: coldStartRows.length,
        coldStartRawProcessEnumeration,
        cpuSampleWindowMs,
        cpuExerciseDurationMs: PROCESS_CPU_EXERCISE_MS,
        cpuExerciseIterations,
        rawProcessEnumeration: allModeRawProcessEnumeration
      }
    }))

    cases.push(await captureCase('devhub-default-dev-mode-remains-strict-subset', async () => {
      if (allRows.length === 0) allRows = await scanProcesses(scanner, 'all')
      const devRows = await scanProcesses(scanner, 'dev')
      devRowsCount = devRows.length
      devModeRawProcessEnumeration = requireRawProcessEnumerationSnapshot(scanner, 'dev-process scan')
      assertCondition(devRows.length <= allRows.length, `dev rows (${devRows.length}) exceeded all rows (${allRows.length})`)
      assertCondition(devModeRawProcessEnumeration.source === 'cache', `dev scan should reuse the all-process raw snapshot, got ${devModeRawProcessEnumeration.source}`)
      assertCondition(
        devModeRawProcessEnumeration.cachedSource === allModeRawProcessEnumeration?.source,
        `dev scan cached source (${devModeRawProcessEnumeration.cachedSource}) did not match all scan source (${allModeRawProcessEnumeration?.source})`
      )
      return {
        devRows: devRows.length,
        allRows: allRows.length,
        defaultModePreserved: true,
        sameScannerSnapshotReuse: true,
        rawProcessEnumeration: devModeRawProcessEnumeration
      }
    }))

    cases.push(await captureCase('devhub-live-rows-are-taskmgr-column-comparable', () => {
      if (allRows.length === 0) {
        throw new Error('all-process scan did not produce rows before column comparability check')
      }
      taskManagerComparableColumns = summarizeTaskManagerComparableColumns(allRows, cpuSampleWindowMs)
      assertCondition(
        hasRequiredTaskManagerColumns(taskManagerComparableColumns),
        `Task Manager required columns were not comparable: ${JSON.stringify(taskManagerComparableColumns.missingColumnRows)}`
      )
      assertCondition(
        hasObservedTaskManagerCpuActivity(taskManagerComparableColumns),
        `Task Manager CPU sampling stayed at zero after a controlled live CPU window: ${JSON.stringify(taskManagerComparableColumns)}`
      )
      return taskManagerComparableColumns
    }))

    cases.push(await captureCase('devhub-memory-percent-derives-used-from-available-when-present', () => {
      const metrics = buildSystemMetrics({
        currentLoad: { currentLoad: 1, cpus: [] },
        mem: { total: 1000, used: 900, available: 400, cached: 50 },
        fsStats: null,
        disksIO: null,
        networkStats: null,
        graphics: null,
        osFallback: {
          coreCount: os.cpus().length,
          uptimeSec: os.uptime(),
          totalMem: 1000,
          freeMem: 400
        },
        ts: 1
      })
      assertCondition(metrics.mem.totalBytes === 1000, `expected total memory 1000, got ${metrics.mem.totalBytes}`)
      assertCondition(metrics.mem.availableBytes === 400, `expected available memory 400, got ${metrics.mem.availableBytes}`)
      assertCondition(metrics.mem.usedBytes === 600, `expected used memory from total-available to be 600, got ${metrics.mem.usedBytes}`)
      assertCondition(metrics.mem.usedPercent === 60, `expected used percent from total-available to be 60, got ${metrics.mem.usedPercent}`)
      memoryDerivesUsedFromAvailableWhenAvailablePresent = true
      return {
        input: { total: 1000, used: 900, available: 400 },
        expectedTaskManagerLikeUsedBytes: 600,
        expectedTaskManagerLikeUsedPercent: 60,
        actual: {
          usedBytes: metrics.mem.usedBytes,
          availableBytes: metrics.mem.availableBytes,
          usedPercent: metrics.mem.usedPercent
        }
      }
    }))

    cases.push(await captureCase('devhub-system-metrics-match-independent-node-os-memory', async () => {
      const collector = new SystemMetricsCollector({ preferTaskManagerCpu: true })
      try {
        const beforeReferences = memoryReferences('before')
        const metrics = await waitForTaskManagerCpu(collector)
        const afterReferences = memoryReferences('after')
        const references = [...beforeReferences, ...afterReferences]
        const evaluation = evaluateMemoryParity(metrics.mem.usedPercent, references)
        const totalMem = os.totalmem()
        memoryBestReferenceDelta = evaluation.bestReference?.delta ?? null
        memoryBestReferenceSource = evaluation.bestReference ? `${evaluation.bestReference.source}:${evaluation.bestReference.phase}` : null
        memoryReferenceWindowSpread = evaluation.referenceWindowSpread

        assertCondition(metrics.cpu.totalPercent >= 0 && metrics.cpu.totalPercent <= 100, `CPU percent out of true-OS range: ${metrics.cpu.totalPercent}`)
        assertCondition(
          metrics.cpu.source === EXPECTED_TASK_MANAGER_CPU_SOURCE,
          `Task Manager CPU source did not settle on the host-compatible source ${EXPECTED_TASK_MANAGER_CPU_SOURCE}: ${metrics.cpu.source}`
        )
        assertCondition(metrics.cpu.coreCount === os.cpus().length, `core count mismatch: metrics=${metrics.cpu.coreCount}, os=${os.cpus().length}`)
        assertCondition(metrics.mem.totalBytes === totalMem, `total memory mismatch: metrics=${metrics.mem.totalBytes}, os=${totalMem}`)
        assertCondition(metrics.mem.usedPercent > 0 && metrics.mem.usedPercent <= 100, `memory percent out of range: ${metrics.mem.usedPercent}`)
        assertCondition(evaluation.validReferenceCount > 0, 'no independent memory references were available', evaluation)
        assertCondition(evaluation.bestReference !== null, 'no independent memory delta was available', evaluation)
        assertCondition(evaluation.withinTolerance, `memory percent delta too high: ${evaluation.bestReference?.delta}`, evaluation)

        return {
          cpu: {
            totalPercent: metrics.cpu.totalPercent,
            coreCount: metrics.cpu.coreCount,
            source: metrics.cpu.source ?? metrics.source
          },
          memory: {
            ...evaluation,
            totalBytes: totalMem
          }
        }
      } finally {
        collector.dispose()
      }
    }))
  } finally {
    scanner.cleanup()
  }

  const report: TaskmgrParityReport = {
    schemaVersion: 'devhub-taskmgr-parity-proof-v1',
    generatedAt: new Date().toISOString(),
    hostPlatform: process.platform,
    hostRelease: os.release(),
    proofKind: 'live-no-window-os-parity-proof',
    allPassed: cases.every(item => item.passed),
    summary: {
      independentProcessCount,
      independentProcessSource,
      tasklistCount,
      tasklistError,
      allModeCount: allRows.length,
      devModeCount: devRowsCount,
      allModeRawProcessEnumeration,
      devModeRawProcessEnumeration,
      memoryBestReferenceDelta,
      memoryBestReferenceSource,
      memoryReferenceWindowSpread,
      memoryTolerance: MEM_PERCENT_TOLERANCE,
      memorySamplingJitterMargin: MEM_PERCENT_SAMPLING_JITTER_MARGIN,
      memoryEffectiveTolerance: MEM_PERCENT_EFFECTIVE_TOLERANCE,
      taskManagerComparableColumns
    },
    assertions: {
      independentProcessReferenceLive: independentProcessCount > 20,
      independentProcessReferenceSourceAllowed: independentProcessSource === 'tasklist' || independentProcessSource === 'get-process',
      allProcessReachable: allRows.length > independentProcessCount * PROCESS_COUNT_MIN_RATIO &&
        allRows.length < independentProcessCount * PROCESS_COUNT_MAX_RATIO,
      devModeStrictSubset: devRowsCount <= allRows.length,
      rawProcessSourceObservable: allModeRawProcessEnumeration !== null && devModeRawProcessEnumeration !== null,
      rawProcessSourceAllowed: isAllowedRawProcessSource(allModeRawProcessEnumeration) &&
        isAllowedRawProcessSource(devModeRawProcessEnumeration),
      rawProcessSnapshotReuseObservable: isRawProcessSnapshotReuseObservable(
        allModeRawProcessEnumeration,
        devModeRawProcessEnumeration
      ),
      memoryWithinTolerance: memoryBestReferenceDelta !== null && memoryBestReferenceDelta <= MEM_PERCENT_EFFECTIVE_TOLERANCE,
      memoryDerivesUsedFromAvailableWhenAvailablePresent,
      taskManagerComparableColumnsPresent: hasRequiredTaskManagerColumns(taskManagerComparableColumns),
      taskManagerComparableProcessCountPositive: hasPositiveTaskManagerComparableSample(taskManagerComparableColumns),
      taskManagerCpuActivityObserved: hasObservedTaskManagerCpuActivity(taskManagerComparableColumns)
    },
    cases,
    limitations: [
      'This proof does not open Windows Task Manager and is not a human side-by-side screen recording.',
      'CPU parity uses a refreshed second process sample plus a bounded in-process CPU exercise; exact Task Manager visual percentage still requires manual side-by-side recording.',
      'Per-process network rate remains unavailable by Windows native-counter design and is expected to render as unavailable.'
    ],
    references: {
      tasklist: 'Microsoft tasklist /fo csv /nh process enumeration (preferred count reference)',
      getProcess: 'PowerShell Get-Process count (bounded fallback when tasklist is unavailable)',
      nodeOsMemory: 'Node.js os.totalmem() and os.freemem() independent memory reading'
    }
  }

  return report
}

function writeReport(report: TaskmgrParityReport): void {
  if (!REPORT_PATH) return
  const dir = dirname(REPORT_PATH)
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  writeFileSync(REPORT_PATH, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
}

describe('F2 Task Manager parity proof process reference', () => {
  it('retries one transient Get-Process count failure and still surfaces persistent failure', async () => {
    let callCount = 0
    const processCount = await readGetProcessCountWithRetry(() => {
      callCount += 1
      if (callCount === 1) throw new Error('transient Get-Process failure')
      return '42\n'
    })

    expect(processCount).toBe(42)
    expect(callCount).toBe(GET_PROCESS_REFERENCE_ATTEMPTS)

    let persistentCallCount = 0
    await expect(readGetProcessCountWithRetry(() => {
      persistentCallCount += 1
      throw new Error('persistent Get-Process failure')
    })).rejects.toThrow('persistent Get-Process failure')
    expect(persistentCallCount).toBe(GET_PROCESS_REFERENCE_ATTEMPTS)
  })
})

describe('F2 Task Manager parity proof memory evaluator', () => {
  const stableReferences: MemoryReference[] = [
    { source: 'node-os', phase: 'before', totalBytes: 1000, freeBytes: 500, usedPercent: 50 },
    { source: 'win32-cim', phase: 'before', totalBytes: 1000, freeBytes: 501, usedPercent: 49.9 },
    { source: 'node-os', phase: 'after', totalBytes: 1000, freeBytes: 499, usedPercent: 50.1 },
    { source: 'win32-cim', phase: 'after', totalBytes: 1000, freeBytes: 500, usedPercent: 50 }
  ]

  it('allows only a narrow live-sampling jitter margin around the memory tolerance boundary', () => {
    const evaluation = evaluateMemoryParity(62.25, stableReferences)

    expect(evaluation.bestReference?.delta).toBeCloseTo(12.15, 5)
    expect(evaluation.bestReference?.delta).toBeGreaterThan(MEM_PERCENT_TOLERANCE)
    expect(evaluation.withinTolerance).toBe(true)
    expect(evaluation.effectiveTolerance).toBe(12.5)
  })

  it('still rejects memory deltas beyond the explicit tolerance plus jitter margin', () => {
    const evaluation = evaluateMemoryParity(63, stableReferences)

    expect(evaluation.bestReference?.delta).toBeGreaterThan(MEM_PERCENT_EFFECTIVE_TOLERANCE)
    expect(evaluation.withinTolerance).toBe(false)
  })

  it('preserves diagnostic details when a proof assertion fails', async () => {
    const details = evaluateMemoryParity(63, stableReferences)
    const result = await captureCase('diagnostic-failure', () => {
      assertCondition(false, 'expected diagnostic failure', details)
    })

    expect(result.passed).toBe(false)
    expect(result.details).toEqual(details)
    expect(result.error).toBe('expected diagnostic failure')
  })

  it('rejects a cold-start all-zero CPU snapshot and accepts a sampled live CPU row', () => {
    const summary: TaskManagerComparableColumnSummary = {
      requiredColumns: [...TASK_MANAGER_REQUIRED_COLUMNS],
      sampledRowCount: 1,
      rowsWithComparableColumns: 1,
      missingColumnRowCount: 0,
      missingColumnRows: [],
      cpuPercentRange: { min: 0, max: 0 },
      memoryMbRange: { min: 1, max: 1 },
      cpuSampleWindowMs: PROCESS_CPU_SAMPLE_WINDOW_MS,
      positiveCpuRowCount: 0,
      currentProcessCpuPercent: 0
    }

    expect(hasObservedTaskManagerCpuActivity(summary)).toBe(false)

    summary.cpuPercentRange.max = 0.5
    summary.positiveCpuRowCount = 1
    summary.currentProcessCpuPercent = 0.5
    expect(hasObservedTaskManagerCpuActivity(summary)).toBe(true)
  })
})

describe.skipIf(!ENABLED)('F2 Task Manager parity proof (live, win32, no visible terminal)', () => {
  it('writes a passing no-window OS parity artifact', async () => {
    const report = await runProof()
    writeReport(report)
    expect(report.allPassed).toBe(true)
  }, PROOF_TEST_TIMEOUT_MS)
})
