import os from 'os'
import { execFile } from 'child_process'
import { performance } from 'node:perf_hooks'
import { writeSync } from 'node:fs'
import { basename } from 'node:path'
import kill from 'tree-kill'
import { z } from 'zod'
import { ProcessInfo, ProcessInfoExtended, ProcessRelationship, ProcessType, ProcessStatusType, ProcessGroup, DEV_PROCESS_PATTERNS, ServiceResult, isProtectedProcess, PortInfo, WindowInfo, ProcessDeepDetail, ProcessConnectionsResult, type ProcessEnvironmentResult, type ProcessModulesResult, LegacyProcessTreeNode, RelatedProcessInfo, ProcessPriority, AccessReport, type ProcessProbeSource, type ProcessProbeUnavailableReason } from '@shared/types-extended'
import {
  processHistoryReadResultSchema,
  processShortHistoryResultSchema,
  type ProcessHistory,
  type ProcessHistoryReadResult,
  type ProcessRelationshipResult,
  type ProcessShortHistoryResult,
  type ProcessZombieCleanupResult,
  type PopoutTarget,
} from '@shared/schemas/r8-runtime'
import { buildProcessIdentityPair } from '@shared/process-tags-history'
import type { ProcessScanMode, ProcessUnifiedViewModel } from '@shared/schemas/system-monitor'
import { Project } from '@shared/types'
import { PortScanner } from './PortScanner'
import { NativeProcessDeepDetailStaleError, PowerShellGateway, PowerShellGatewayTimeoutError, getPowerShellFailureText, getPowerShellGateway, type PowerShellQueuePriority, type PowerShellExecutionDiagnostic } from './runtime/PowerShellGateway'
import { windowsCimProbeLane, windowsSupplementalProbeLane } from './runtime/WindowsCimProbeLane'
import { readWin32ProcessStartedAt } from './integrations/Win32ProcessTime'
import { ProcessHistorySampler } from './ProcessHistorySampler'
import type { PdhPerProcessRates } from './monitor/PdhSession'

/**
 * source: 02-spec §5.4/§5.5 — minimal surface of the resident PdhSession the scanner consumes. The
 * scanner only needs to (1) ask the session to issue the per-process query on its loop and (2) read
 * back the aggregated per-PID rate map for a bounded PID set. Kept as an interface so the live
 * PdhSession and a recorded-fixture stub are interchangeable (R7-NO-MOCK fixture tests).
 */
export interface PerProcessRateProvider {
  requestPerProcessRates(): boolean
  getPerProcessRates(pids?: Iterable<number>): PdhPerProcessRates
}

/** source: 02-spec §3.3 — degraded families surfaced on the unified VM payload (subset of the schema enum). */
export type ProcessRateDegraded = 'disk' | 'network' | 'gpu' | 'perProcDiskNetGpu'

export type RawProcessEnumerationSource = 'cim' | 'get-process' | 'tasklist' | 'cache'

type RawProcessSnapshotSource = Exclude<RawProcessEnumerationSource, 'cache'>

const CIM_RETRY_COOLDOWN_MS = 60_000
const CIM_MAX_RETRY_COOLDOWN_MS = 15 * 60_000
const OWNER_MAP_RETRY_COOLDOWN_MS = 60_000
const OWNER_MAP_MAX_RETRY_COOLDOWN_MS = 15 * 60_000
const OWNER_MAP_PID_RETRY_COOLDOWN_MS = 5 * 60_000
const OWNER_MAP_WARNING_INTERVAL_MS = 15 * 60_000
const PROCESS_PROBE_FAILURE_COOLDOWN_MS = 2_000
const PROCESS_DETAIL_DEADLINE_MS = 10_000
const PROCESS_ACCESS_DEADLINE_MS = 6_000
const PROCESS_CONNECTIONS_DEADLINE_MS = 8_000
const PROCESS_MODULES_DEADLINE_MS = 10_000

const nativeDeepDetailText = z.string().refine(value => value.trim().length > 0)
const nativeDeepDetailSchema = z.strictObject({
  pid: z.number().int().positive(),
  name: nativeDeepDetailText,
  executablePath: nativeDeepDetailText,
  commandLine: nativeDeepDetailText,
  startTime: z.iso.datetime(),
  processStartedAt: z.number().int().positive(),
  cimProcessStartedAt: z.number().int().positive(),
  userName: nativeDeepDetailText,
  services: z.tuple([]),
  requiresElevation: z.literal(false),
  threadCount: z.number().int().positive(),
  handleCount: z.number().int().nonnegative(),
  memoryRSS: z.number().int().positive(),
  memoryVMS: z.number().int().positive(),
  ioReadBytes: z.number().nonnegative().refine(Number.isInteger),
  ioWriteBytes: z.number().nonnegative().refine(Number.isInteger)
})

// Temporary opt-in diagnostics for the main process's own PID; never a cache or scheduling policy.
const SELF_LOOKUP_DIAGNOSTICS = process.env.DEVHUB_SELF_PROCESS_LOOKUP_DIAGNOSTICS === '1'
const SELF_LOOKUP_DIAGNOSTIC_LIMITS = { requests: 8, lines: 64, lineBytes: 512 } as const
type LookupDiagnosticStage = 'lookup-start' | 'native-self' | 'filtered-cache' | 'raw-cache' | 'raw-new' | 'raw-join' | 'provider' | 'raw-disposed' | 'lookup-end'
interface LookupDiagnosticEvent {
  stage: LookupDiagnosticStage
  rawId?: number
  provider?: 'cim' | 'get-process' | 'tasklist'
  phase?: PowerShellExecutionDiagnostic['phase']
  providerMs?: number
  queueMs?: number | null
}
type LookupDiagnosticObserver = (event: LookupDiagnosticEvent) => void
interface RawLookupDiagnostic {
  id: number
  observers: Set<LookupDiagnosticObserver>
  provider?: LookupDiagnosticEvent['provider']
  event?: PowerShellExecutionDiagnostic
  eventAt?: number
}
let selfLookupDiagnosticRequest = 0
let selfLookupDiagnosticLines = 0
let rawLookupDiagnosticId = 0
function beginSelfLookupDiagnostic(pid: number): LookupDiagnosticObserver | undefined {
  if (!SELF_LOOKUP_DIAGNOSTICS || pid !== process.pid || selfLookupDiagnosticRequest >= SELF_LOOKUP_DIAGNOSTIC_LIMITS.requests) return undefined
  const request = ++selfLookupDiagnosticRequest
  const startedAt = performance.now()
  const number = (value: unknown, maximum = 3_600_000): number | null => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= maximum ? Math.floor(value) : null
  const observe: LookupDiagnosticObserver = event => {
    if (selfLookupDiagnosticLines >= SELF_LOOKUP_DIAGNOSTIC_LIMITS.lines) return
    const truncated = selfLookupDiagnosticLines === SELF_LOOKUP_DIAGNOSTIC_LIMITS.lines - 1
    const row = { schemaVersion: 'process-self-lookup-diagnostic-v1', request,
      stage: truncated ? 'truncated' : event.stage, atUnixMs: number(Date.now(), Number.MAX_SAFE_INTEGER), requestMs: number(performance.now() - startedAt),
      rawId: number(event.rawId, 65535), provider: event.provider ?? null, phase: event.phase ?? null,
      providerMs: number(event.providerMs), queueMs: number(event.queueMs) }
    ++selfLookupDiagnosticLines
    try {
      const line = JSON.stringify(row) + '\n'
      if (Buffer.byteLength(line) > SELF_LOOKUP_DIAGNOSTIC_LIMITS.lineBytes || writeSync(2, line) !== Buffer.byteLength(line)) selfLookupDiagnosticLines = SELF_LOOKUP_DIAGNOSTIC_LIMITS.lines
    } catch { selfLookupDiagnosticLines = SELF_LOOKUP_DIAGNOSTIC_LIMITS.lines }
  }
  observe({ stage: 'lookup-start' })
  return observe
}
function publishRawLookupDiagnostic(trace: RawLookupDiagnostic | null, stage: LookupDiagnosticStage, only?: LookupDiagnosticObserver): void {
  if (!trace) return
  const event: LookupDiagnosticEvent = { stage, rawId: trace.id, provider: trace.provider, phase: trace.event?.phase,
    providerMs: trace.event ? trace.event.elapsedMs + (['admitted', 'queued', 'started'].includes(trace.event.phase) ? Math.max(0, performance.now() - (trace.eventAt ?? performance.now())) : 0) : undefined,
    queueMs: trace.event?.queueMs }
  for (const observe of only ? [only] : trace.observers) {
    try { observe(event) } catch { /* Observation cannot change an enumeration result. */ }
  }
}
function rawLookupProviderDiagnostic(trace: RawLookupDiagnostic | null, provider: NonNullable<LookupDiagnosticEvent['provider']>): ((event: PowerShellExecutionDiagnostic) => void) | undefined {
  if (!trace) return undefined
  return event => { trace.provider = provider; trace.event = event; trace.eventAt = performance.now(); publishRawLookupDiagnostic(trace, 'provider') }
}

export interface RawProcessEnumerationSnapshot {
  source: RawProcessEnumerationSource
  cachedSource?: RawProcessSnapshotSource
  fallbackReason?: string
  processCount: number
  capturedAt: number
  cacheAgeMs?: number
}

export interface ProcessScanOptions {
  /**
   * Reuse the coordinator-owned port snapshot when supplied. Direct callers that omit it retain the
   * legacy fresh-port behaviour; the background loop passes its cached snapshot so process and port
   * providers never recursively rescan one another.
   */
  portSnapshot?: readonly PortInfo[]
}

interface RawProcessInfo {
  pid: number
  ppid: number
  name: string
  commandLine: string
  workingDir: string
  memoryMB: number
  cpuPercent: number
  measurementAvailability?: ProcessInfo['measurementAvailability']
  // source: 02-spec §5.3 — deep row fields lifted into the main scan (batched, all optional).
  threadCount?: number
  handleCount?: number
  priority?: number
  startTimeReal?: number
  userName?: string
}

interface RawProcessSnapshot {
  capturedAt: number
  source: RawProcessSnapshotSource
  fallbackReason?: string
  processes: RawProcessInfo[]
}

interface RawProcessRead {
  processes: RawProcessInfo[]
  source?: RawProcessSnapshotSource
}

interface CachedProcessOwner {
  name: string
  startTimeReal?: number
  userName: string
}

export interface ProcessProbeOptions {
  processStartedAt?: number
  signal?: AbortSignal
  force?: boolean
  deadlineMs?: number
  priority?: PowerShellQueuePriority
}

export interface ExactProcessTarget {
  pid: number
  processStartedAt: number
}

type ProcessTarget = Extract<PopoutTarget, { kind: 'process' }>

export interface ExactProcessTerminationOptions {
  force?: boolean
  tree?: boolean
}

interface SharedProbeEntry<T> {
  controller: AbortController
  consumers: Set<symbol>
  promise: Promise<T>
  settled: boolean
}

export class ProcessGenerationMismatchError extends Error {
  readonly code = 'PROCESS_GENERATION_MISMATCH'

  constructor(readonly pid: number, readonly expected?: number, readonly actual?: number) {
    super(`Process generation changed for PID ${pid}: expected ${expected ?? 'unknown'}, actual ${actual ?? 'unknown'}`)
    this.name = 'ProcessGenerationMismatchError'
  }
}

export class ProcessGenerationMissingError extends Error {
  readonly code = 'PROCESS_GENERATION_MISSING'

  constructor(readonly pid: number, readonly expected?: number) {
    super(`Process generation ended before termination for PID ${pid}: expected ${expected ?? 'unknown'}`)
    this.name = 'ProcessGenerationMissingError'
  }
}

export type ProcessTerminationFailureCode = 'E_NOT_READY' | 'E_TIMEOUT' | 'E_REMAINING' | 'E_ACCESS'

export class ProcessTerminationError extends Error {
  constructor(
    readonly code: ProcessTerminationFailureCode,
    readonly pid: number,
    message: string
  ) {
    super(`${code}:${message}`)
    this.name = 'ProcessTerminationError'
  }
}

function processProbeAbortError(): Error {
  const error = new Error('Process probe aborted')
  error.name = 'AbortError'
  return error
}

function classifyProcessProbeFailure(
  error: unknown,
  signal: AbortSignal
): ProcessProbeUnavailableReason {
  if (
    error instanceof PowerShellGatewayTimeoutError
    || (error instanceof Error && error.name === 'TimeoutError')
    || (signal.aborted && signal.reason instanceof Error && signal.reason.name === 'TimeoutError')
  ) return 'timeout'
  if (error instanceof Error && error.name === 'AbortError') return 'cancelled'
  const message = error instanceof Error ? error.message : String(error)
  return /unauthori[sz]ed|access(?: is)? denied|permission|e_permission|拒绝访问|权限/i.test(message)
    ? 'permission-denied'
    : 'provider-error'
}

/**
 * Sanitize process data to ensure all fields have safe defaults.
 * Prevents renderer crashes from unexpected null/undefined/NaN values.
 */
function sanitizeProcessData(raw: Partial<ProcessInfo>): ProcessInfo {
  return {
    pid: (typeof raw.pid === 'number' && Number.isFinite(raw.pid)) ? raw.pid : 0,
    ppid: (typeof raw.ppid === 'number' && Number.isFinite(raw.ppid)) ? Math.max(0, Math.trunc(raw.ppid)) : undefined,
    parentName: (typeof raw.parentName === 'string' && raw.parentName.length > 0) ? raw.parentName : undefined,
    name: (typeof raw.name === 'string' && raw.name.length > 0) ? raw.name : 'Unknown',
    command: (typeof raw.command === 'string') ? raw.command : '',
    port: (typeof raw.port === 'number' && Number.isFinite(raw.port)) ? raw.port : undefined,
    cpu: (typeof raw.cpu === 'number' && Number.isFinite(raw.cpu)) ? Math.max(0, raw.cpu) : 0,
    memory: (typeof raw.memory === 'number' && Number.isFinite(raw.memory)) ? Math.max(0, raw.memory) : 0,
    measurementAvailability: raw.measurementAvailability === undefined ? undefined : {
      cpu: raw.measurementAvailability.cpu === true && Number.isFinite(raw.cpu) && Number(raw.cpu) >= 0,
      memory: raw.measurementAvailability.memory === true && Number.isFinite(raw.memory) && Number(raw.memory) >= 0
    },
    status: (['running', 'idle', 'waiting'] as ProcessStatusType[]).includes(raw.status as ProcessStatusType)
      ? raw.status as ProcessStatusType
      : 'running',
    startTime: (typeof raw.startTime === 'number' && Number.isFinite(raw.startTime)) ? raw.startTime : Date.now(),
    type: (['dev-server', 'ai-tool', 'build', 'database', 'other'] as ProcessType[]).includes(raw.type as ProcessType)
      ? raw.type as ProcessType
      : 'other',
    workingDir: (typeof raw.workingDir === 'string') ? raw.workingDir : undefined,
    projectId: (typeof raw.projectId === 'string') ? raw.projectId : undefined,
    // source: 02-spec §3.1 — deep row fields preserved as optional; absent stays undefined (UI shows
    // "unavailable"), never coerced to 0.
    threadCount: (typeof raw.threadCount === 'number' && Number.isFinite(raw.threadCount)) ? Math.max(0, Math.trunc(raw.threadCount)) : undefined,
    handleCount: (typeof raw.handleCount === 'number' && Number.isFinite(raw.handleCount)) ? Math.max(0, Math.trunc(raw.handleCount)) : undefined,
    priority: (typeof raw.priority === 'number' && Number.isFinite(raw.priority)) ? Math.trunc(raw.priority) : undefined,
    userName: (typeof raw.userName === 'string' && raw.userName.length > 0) ? raw.userName : undefined,
    startTimeReal: (typeof raw.startTimeReal === 'number' && Number.isFinite(raw.startTimeReal)) ? Math.trunc(raw.startTimeReal) : undefined,
    diskReadRate: (typeof raw.diskReadRate === 'number' && Number.isFinite(raw.diskReadRate)) ? Math.max(0, raw.diskReadRate) : undefined,
    diskWriteRate: (typeof raw.diskWriteRate === 'number' && Number.isFinite(raw.diskWriteRate)) ? Math.max(0, raw.diskWriteRate) : undefined,
    netRate: (typeof raw.netRate === 'number' && Number.isFinite(raw.netRate)) ? Math.max(0, raw.netRate) : undefined,
    gpuPercent: (typeof raw.gpuPercent === 'number' && Number.isFinite(raw.gpuPercent)) ? Math.max(0, Math.min(100, raw.gpuPercent)) : undefined,
    isSuspended: (typeof raw.isSuspended === 'boolean') ? raw.isSuspended : undefined,
    elevatedFieldsAvailable: (typeof raw.elevatedFieldsAvailable === 'boolean') ? raw.elevatedFieldsAvailable : undefined,
  }
}

/** Simple LRU cache for relationship queries */
class LRUCache<K, V> {
  private cache = new Map<K, { value: V; expiry: number }>()
  private capacity: number
  private ttlMs: number

  constructor(capacity: number, ttlMs: number) {
    this.capacity = capacity
    this.ttlMs = ttlMs
  }

  get(key: K): V | undefined {
    const entry = this.cache.get(key)
    if (!entry) return undefined
    if (Date.now() > entry.expiry) {
      this.cache.delete(key)
      return undefined
    }
    // Move to end (most recently used)
    this.cache.delete(key)
    this.cache.set(key, entry)
    return entry.value
  }

  peek(key: K): V | undefined {
    return this.cache.get(key)?.value
  }

  set(key: K, value: V): void {
    // Evict oldest if at capacity
    if (this.cache.size >= this.capacity) {
      const firstKey = this.cache.keys().next().value
      if (firstKey !== undefined) {
        this.cache.delete(firstKey)
      }
    }
    this.cache.set(key, { value, expiry: Date.now() + this.ttlMs })
  }

  clear(): void {
    this.cache.clear()
  }
}

export class SystemProcessScanner {
  private readonly powerShellGateway: PowerShellGateway
  private processes = new Map<number, ProcessInfo>()
  /**
   * Full real-OS snapshot from the same enumeration that feeds the current dev/all display view.
   * AI session reconciliation needs neutral ancestors such as powershell.exe and node_repl.exe even
   * when the process UI is in its default dev-filtered mode. Keeping this separate prevents an AI
   * inventory refresh from changing the user's process-view mode or emitting a transient all-process
   * renderer update.
   */
  private inventoryProcesses = new Map<number, ProcessInfo>()
  private inventoryInitialized = false
  private processFirstSeen = new Map<number, number>()
  private previousCpuTimes = new Map<number, number>()
  private previousCpuGenerations = new Map<number, number>()
  private cpuSampledGenerations = new Set<string>()
  private lastCpuSampleTime: number = 0
  private portScanner: PortScanner
  private latestPortSnapshot: PortInfo[] = []
  private refreshInterval: number = 5000
  private zombieThreshold: number = 3600000 // 1 hour
  private processWhitelist = new Set<string>()
  private processBlacklist = new Set<string>()
  private refreshTimer: NodeJS.Timeout | null = null
  private onUpdateCallback: ((processes: ProcessInfo[]) => void) | null = null
  private onZombieCallback: ((zombies: ProcessInfo[]) => void) | null = null

  // History tracking for sparklines (max 30 samples = 60 seconds at 2s interval)
  private cpuHistoryMap = new Map<string, number[]>()
  private memoryHistoryMap = new Map<string, number[]>()
  private processHistoryRevisionMap = new Map<string, number>()
  private processHistoryRevision = 0
  private static readonly HISTORY_MAX_SAMPLES = 30
  private static readonly HISTORY_MAX_GENERATIONS = 4096

  // Callback for window info resolution (injected from handlers)
  private getWindowsForPid: ((pid: number) => WindowInfo[]) | null = null

  // LRU cache for relationship queries (capacity 50, TTL 10s)
  private relationshipCache = new LRUCache<string, ProcessRelationship>(50, 10000)
  private readonly processDetailCache = new LRUCache<string, ProcessDeepDetail>(64, 5_000)
  private readonly processAccessCache = new LRUCache<string, AccessReport>(64, 5_000)
  private readonly processConnectionsCache = new LRUCache<string, ProcessConnectionsResult>(64, 3_000)
  private readonly processModulesCache = new LRUCache<string, ProcessModulesResult>(32, 5_000)
  private readonly processDetailInFlight = new Map<string, SharedProbeEntry<ProcessDeepDetail>>()
  private readonly processAccessInFlight = new Map<string, SharedProbeEntry<AccessReport>>()
  private readonly processConnectionsInFlight = new Map<string, SharedProbeEntry<ProcessConnectionsResult>>()
  private readonly processModulesInFlight = new Map<string, SharedProbeEntry<ProcessModulesResult>>()
  private readonly processDetailRetryAfter = new Map<string, number>()
  private readonly processAccessRetryAfter = new Map<string, number>()
  private readonly processConnectionsRetryAfter = new Map<string, number>()
  private readonly processModulesRetryAfter = new Map<string, number>()
  private unknownProbeSequence = 0

  // source: 02-spec §5.1 — scan mode gate. 'dev' (default) keeps the dev-filtered view unchanged;
  // 'all' bypasses the isDevProcess gate but still tags each row with its dev marker. Never changes
  // default behaviour — switched only via process:set-mode (gated by R9.F2.allProcessMode).
  private scanMode: ProcessScanMode = 'dev'
  // source: 02-spec §5.3 — deep row fields (threads/handles/priority/user/realStartTime) toggle.
  private deepRowFieldsEnabled = true
  // source: 02-spec §5.4 — per-process disk/net/gpu rate toggle (best-effort, default OFF).
  private perProcRatesEnabled = false
  // source: 02-spec §5.4/§5.5 — resident PDH session that supplies per-PID disk/gpu rates. Optional:
  // when absent (or the flag is OFF) rates stay undefined ("unavailable"), never fabricated.
  private rateProvider: PerProcessRateProvider | null = null
  // source: 02-spec §5.4 — per-process rate query is rate-limited to a bounded PID set so a large
  // all-process list never explodes the PDH query cost. Defaults to the spec's "visible rows" bound.
  private maxRateSamplePids = 200
  // Degraded families from the most recent per-proc rate sample (subset of the schema enum). Surfaced
  // on the unified VM payload so the system-monitor header can show honest "unavailable" markers.
  private lastRateDegraded: ProcessRateDegraded[] = []
  // isDev marker for the latest scan, by PID (used by the unified VM + UI highlighting).
  private isDevByPid = new Map<number, boolean>()

  // source: 02-spec §5.3 / U9 — last-known owner map (PID -> userName). The batched GetOwner pass can
  // time out under load; rather than blanking the user/owner column on every transient timeout, we keep
  // the previous mapping and reuse it. The column only shows "unavailable" when the owner was NEVER
  // resolved (no cached entry for that PID) — honest, never fabricated. Bounded so a long-running scanner
  // never grows the cache unboundedly across recycled PIDs.
  private ownerMapCache = new Map<number, CachedProcessOwner>()
  private static readonly OWNER_CACHE_MAX = 4096
  private static readonly OWNER_BATCH_SIZE = 6
  // Owner enrichment is background-only, single-flight and bounded so a degraded CIM provider cannot
  // hold the shared PowerShell gateway for 20s on every process refresh.
  private ownerMapTimeoutMs = 5000
  private ownerMapRefreshInFlight: Promise<void> | null = null
  private ownerMapRetryAfterMonotonic = 0
  private ownerMapAttemptedAt = new Map<number, number>()
  private ownerMapFailureCount = 0
  private ownerMapLastWarningMonotonic = Number.NEGATIVE_INFINITY
  // Task-Manager parity requires all-process scans to stay responsive on high-process-count hosts.
  // Owner lookup is best-effort and can be very slow because Windows exposes it as a per-process
  // GetOwner method. Keep it on the hot path only for bounded visible/default scans; large scans reuse
  // the last-known cache and leave never-seen owners undefined ("unavailable"), never fabricated.
  private ownerMapMaxPidsPerScan = 300
  // Default OFF: production scans stay fresh. No-window parity proofs can enable a short TTL so a rapid
  // all-mode -> dev-mode comparison reuses the same real OS enumeration instead of paying the slow
  // CIM/fallback path twice under load.
  private rawProcessSnapshotCache: RawProcessSnapshot | null = null
  private rawProcessEnumerationInFlight: Promise<RawProcessRead> | null = null
  private rawLookupDiagnostic: RawLookupDiagnostic | null = null
  private lastSuccessfulRawProcessSnapshot: RawProcessSnapshot | null = null
  private rawProcessSnapshotTtlMs = 0
  private lastRawProcessEnumeration: RawProcessEnumerationSnapshot | null = null
  private disposed = false
  // A timed-out CIM provider must not stall every refresh. Keep the real Get-Process -> tasklist
  // chain warm and probe CIM with bounded exponential backoff.
  private cimRetryAfterMonotonic = 0
  private cimFailureCount = 0

  constructor(
    portScanner?: PortScanner,
    powerShellGateway: PowerShellGateway = getPowerShellGateway(),
    private readonly historySampler: ProcessHistorySampler = new ProcessHistorySampler()
  ) {
    this.portScanner = portScanner || new PortScanner()
    this.powerShellGateway = powerShellGateway
  }

  private async executePowerShell(
    script: string,
    options?: {
      diagnostic?: (event: PowerShellExecutionDiagnostic) => void
      label?: string
      maxBuffer?: number
      packagedProcessInventory?: true
      priority?: PowerShellQueuePriority
      signal?: AbortSignal
      timeoutMs?: number
    }
  ): Promise<string> {
    return this.powerShellGateway.execute(script, {
      ...(options?.diagnostic ? { diagnostic: options.diagnostic } : {}),
      label: options?.label ?? 'SystemProcessScanner',
      maxBuffer: options?.maxBuffer,
      ...(options?.packagedProcessInventory ? { packagedProcessInventory: true as const } : {}),
      priority: options?.priority,
      signal: options?.signal,
      timeoutMs: options?.timeoutMs
    })
  }

  private async withWindowsCimSlot<T>(signal: AbortSignal | undefined, query: () => Promise<T>): Promise<T> {
    const release = process.platform === 'win32' ? await windowsCimProbeLane.acquire(signal) : undefined
    try {
      signal?.throwIfAborted()
      // The gateway settles after cleanup, so a cancelled query still holds its slot until then.
      return await query()
    } finally {
      release?.()
    }
  }

  private getProcessGeneration(pid: number): number | undefined {
    return this.inventoryProcesses.get(pid)?.startTimeReal ?? this.processes.get(pid)?.startTimeReal
  }

  private processHistoryKey(target: ExactProcessTarget): string {
    if (
      !Number.isInteger(target.pid)
      || target.pid <= 0
      || !Number.isSafeInteger(target.processStartedAt)
      || target.processStartedAt <= 0
    ) {
      throw new TypeError('Exact process history target requires pid and processStartedAt')
    }
    return `${target.pid}:${target.processStartedAt}`
  }

  private processHistorySnapshot(pid: number, processStartedAt?: number): {
    cpuHistory: number[]
    memoryHistory: number[]
  } {
    if (!Number.isSafeInteger(processStartedAt) || Number(processStartedAt) <= 0) {
      return { cpuHistory: [], memoryHistory: [] }
    }
    const key = this.processHistoryKey({ pid, processStartedAt: Number(processStartedAt) })
    return {
      cpuHistory: [...(this.cpuHistoryMap.get(key) ?? [])],
      memoryHistory: [...(this.memoryHistoryMap.get(key) ?? [])]
    }
  }

  private recordProcessHistory(
    target: ExactProcessTarget,
    cpuPercent: number,
    memoryMB: number
  ): void {
    const key = this.processHistoryKey(target)
    if (!this.cpuHistoryMap.has(key) && this.cpuHistoryMap.size >= SystemProcessScanner.HISTORY_MAX_GENERATIONS) {
      const oldestKey = this.cpuHistoryMap.keys().next().value
      if (oldestKey !== undefined) {
        this.cpuHistoryMap.delete(oldestKey)
        this.memoryHistoryMap.delete(oldestKey)
        this.processHistoryRevisionMap.delete(oldestKey)
      }
    }

    const cpuHistory = this.cpuHistoryMap.get(key) ?? []
    cpuHistory.push(cpuPercent)
    if (cpuHistory.length > SystemProcessScanner.HISTORY_MAX_SAMPLES) cpuHistory.shift()
    this.cpuHistoryMap.set(key, cpuHistory)

    const memoryHistory = this.memoryHistoryMap.get(key) ?? []
    memoryHistory.push(memoryMB)
    if (memoryHistory.length > SystemProcessScanner.HISTORY_MAX_SAMPLES) memoryHistory.shift()
    this.memoryHistoryMap.set(key, memoryHistory)
    this.processHistoryRevision += 1
    this.processHistoryRevisionMap.set(key, this.processHistoryRevision)
  }

  private resolveProbeIdentity(pid: number, expected?: number): { key: string; generation?: number } {
    const current = this.getProcessGeneration(pid)
    if (expected !== undefined && current !== undefined && current !== expected) {
      throw new ProcessGenerationMismatchError(pid, expected, current)
    }
    const generation = expected ?? current
    const key = generation === undefined
      ? `${pid}:unknown:${++this.unknownProbeSequence}`
      : `${pid}:${generation}`
    return { key, generation }
  }

  private assertProbeGeneration(pid: number, generation?: number): void {
    if (generation === undefined) return
    const current = this.getProcessGeneration(pid)
    if (current !== undefined && current !== generation) {
      throw new ProcessGenerationMismatchError(pid, generation, current)
    }
  }

  private processGenerationGuardScript(target: ExactProcessTarget): string {
    return `function Assert-DevHubExactProcessGeneration {
  param([int]$ProcessId, [Int64]$ExpectedStartedAt)
  $candidate = $null
  try {
    $candidate = [System.Diagnostics.Process]::GetProcessById($ProcessId)
  } catch [System.ArgumentException] {
    throw "PROCESS_GENERATION_MISSING pid=$ProcessId"
  }
  try {
    $actualStartedAt = ([DateTimeOffset]$candidate.StartTime).ToUnixTimeMilliseconds()
    if($actualStartedAt -ne $ExpectedStartedAt) {
      throw "PROCESS_GENERATION_MISMATCH expected=$ExpectedStartedAt actual=$actualStartedAt"
    }
  } finally {
    if($null -ne $candidate) { $candidate.Dispose() }
  }
}
$null = Assert-DevHubExactProcessGeneration -ProcessId ${target.pid} -ExpectedStartedAt ([Int64]${target.processStartedAt})`
  }

  private processGenerationRecheckScript(target: ExactProcessTarget): string {
    return `$null = Assert-DevHubExactProcessGeneration -ProcessId ${target.pid} -ExpectedStartedAt ([Int64]${target.processStartedAt})`
  }

  private rethrowLiveProcessGenerationFailure(
    error: unknown,
    target: ExactProcessTarget
  ): void {
    if (error instanceof ProcessGenerationMismatchError || error instanceof ProcessGenerationMissingError) {
      throw error
    }
    const message = getPowerShellFailureText(error)
    if (message.includes('PROCESS_GENERATION_MISSING')) {
      throw new ProcessGenerationMissingError(target.pid, target.processStartedAt)
    }
    if (message.includes('PROCESS_GENERATION_MISMATCH')) {
      const actualMatch = message.match(/actual=(\d+)/)
      throw new ProcessGenerationMismatchError(
        target.pid,
        target.processStartedAt,
        actualMatch ? Number(actualMatch[1]) : undefined
      )
    }
  }

  private isLiveProcessGenerationFailure(error: unknown): boolean {
    if (error instanceof ProcessGenerationMismatchError || error instanceof ProcessGenerationMissingError) return true
    const message = getPowerShellFailureText(error)
    return message.includes('PROCESS_GENERATION_MISSING') || message.includes('PROCESS_GENERATION_MISMATCH')
  }

  private async verifyLiveProcessGeneration(target: ExactProcessTarget): Promise<void> {
    try {
      const nativeStartedAt = process.platform === 'win32' ? await readWin32ProcessStartedAt(target.pid, true) : undefined
      if (nativeStartedAt != null) {
        if (nativeStartedAt !== target.processStartedAt) {
          throw new ProcessGenerationMismatchError(target.pid, target.processStartedAt, nativeStartedAt)
        }
      } else {
        await this.withWindowsCimSlot(undefined, () => this.executePowerShell(`[Console]::OutputEncoding = [System.Text.Encoding]::UTF8;
$ErrorActionPreference = 'Stop'
${this.processGenerationGuardScript(target)}
Write-Output 'OK'`, {
          label: 'verify-process-generation',
          maxBuffer: 64 * 1024,
          timeoutMs: 3000
        }))
      }
      this.assertProbeGeneration(target.pid, target.processStartedAt)
    } catch (error) {
      this.rethrowLiveProcessGenerationFailure(error, target)
      throw error
    }
  }

  private async useVerifiedProbeCache<T extends { source: string; triedAt: number }>(
    target: ExactProcessTarget | null,
    value: T
  ): Promise<T> {
    if (target) await this.verifyLiveProcessGeneration(target)
    return { ...value, source: 'cache', triedAt: Date.now() }
  }

  private isProbeCoolingDown(retryAfter: Map<string, number>, key: string): boolean {
    const deadline = retryAfter.get(key) ?? 0
    if (deadline <= performance.now()) {
      retryAfter.delete(key)
      return false
    }
    return true
  }

  private startProbeCooldown(retryAfter: Map<string, number>, key: string): void {
    if (retryAfter.size >= 128 && !retryAfter.has(key)) {
      const oldest = retryAfter.keys().next().value
      if (oldest !== undefined) retryAfter.delete(oldest)
    }
    retryAfter.set(key, performance.now() + PROCESS_PROBE_FAILURE_COOLDOWN_MS)
  }

  private consumeSharedProbe<T>(
    inFlight: Map<string, SharedProbeEntry<T>>,
    key: string,
    callerSignal: AbortSignal | undefined,
    deadlineMs: number,
    run: (signal: AbortSignal) => Promise<T>
  ): Promise<T> {
    if (callerSignal?.aborted) return Promise.reject(processProbeAbortError())

    let entry = inFlight.get(key)
    if (!entry) {
      const controller = new AbortController()
      const timeoutError = new Error(`Process probe timed out after ${deadlineMs}ms`)
      timeoutError.name = 'TimeoutError'
      const timeout = setTimeout(() => controller.abort(timeoutError), deadlineMs)
      timeout.unref?.()
      const created: SharedProbeEntry<T> = {
        controller,
        consumers: new Set(),
        promise: Promise.resolve(undefined as T),
        settled: false
      }
      created.promise = Promise.resolve()
        .then(() => run(controller.signal))
        .finally(() => {
          clearTimeout(timeout)
          created.settled = true
          if (inFlight.get(key) === created) inFlight.delete(key)
        })
      entry = created
      inFlight.set(key, created)
    }

    const consumer = Symbol(key)
    entry.consumers.add(consumer)
    const shared = entry

    return new Promise<T>((resolve, reject) => {
      let settled = false
      const release = (): void => {
        callerSignal?.removeEventListener('abort', onAbort)
        shared.consumers.delete(consumer)
        if (!shared.settled && shared.consumers.size === 0) {
          if (inFlight.get(key) === shared) inFlight.delete(key)
          shared.controller.abort(processProbeAbortError())
        }
      }
      const settle = (callback: () => void): void => {
        if (settled) return
        settled = true
        release()
        callback()
      }
      const onAbort = (): void => settle(() => reject(processProbeAbortError()))

      if (callerSignal?.aborted) {
        onAbort()
        return
      }
      callerSignal?.addEventListener('abort', onAbort, { once: true })
      shared.promise.then(
        value => settle(() => resolve(value)),
        error => settle(() => reject(error instanceof Error ? error : new Error(String(error))))
      )
    })
  }

  private buildUnavailableDetail(
    pid: number,
    generation: number | undefined,
    source: ProcessProbeSource,
    unavailableReason: ProcessProbeUnavailableReason = 'provider-error',
    triedAt = Date.now()
  ): ProcessDeepDetail {
    const inventoryProcess = this.inventoryProcesses.get(pid)
    const displayProcess = this.processes.get(pid)
    const base = generation !== undefined
      ? inventoryProcess?.startTimeReal === generation
        ? inventoryProcess
        : displayProcess?.startTimeReal === generation ? displayProcess : undefined
      : undefined
    const cpuSampled = base !== undefined && generation !== undefined && this.cpuSampledGenerations.has(
      this.processHistoryKey({ pid, processStartedAt: generation })
    )
    const unavailableFields = [
      'executablePath', 'memoryVMS', 'ioReadBytes', 'ioWriteBytes',
      'networkConnections', 'loadedModules', 'environmentVariables',
      'ancestorChain', 'children'
    ]
    if (!base?.command) unavailableFields.push('commandLine')
    if (!base?.workingDir) unavailableFields.push('workingDirectory')
    if (!base?.userName) unavailableFields.push('userName')
    if (base?.threadCount === undefined) unavailableFields.push('threadCount')
    if (base?.handleCount === undefined) unavailableFields.push('handleCount')
    if (!(base?.measurementAvailability?.memory === true && Number.isFinite(base.memory) && base.memory >= 0)) unavailableFields.push('memoryRSS')
    if (!cpuSampled) unavailableFields.push('cpuPercent')

    return {
      pid,
      processStartedAt: generation,
      availability: {
        state: base ? 'partial' : 'unavailable',
        source,
        unavailableFields,
        triedAt,
        unavailableReason,
        retryable: unavailableReason !== 'cancelled'
      },
      name: base?.name ?? '',
      executablePath: '',
      commandLine: base?.command ?? '',
      workingDirectory: base?.workingDir ?? '',
      scriptPath: base ? this.resolveScriptPath(base.name, base.command) : null,
      startTime: generation ? new Date(generation).toISOString() : '',
      userName: base?.userName ?? '',
      cpuPercent: base?.cpu ?? 0,
      cpuHistory: this.processHistorySnapshot(pid, generation).cpuHistory,
      memoryRSS: base?.memory ?? 0,
      memoryVMS: 0,
      threadCount: base?.threadCount ?? 0,
      handleCount: base?.handleCount ?? 0,
      ioReadBytes: 0,
      ioWriteBytes: 0,
      networkConnections: [],
      loadedModules: [],
      environmentVariables: {},
      ancestorChain: [],
      children: [],
      relatedProcesses: [],
      requiresElevation: unavailableReason === 'permission-denied'
    }
  }

  setWindowResolver(resolver: (pid: number) => WindowInfo[]): void {
    this.getWindowsForPid = resolver
  }

  setRefreshInterval(interval: number): void {
    this.refreshInterval = interval
    if (this.refreshTimer) {
      this.stopAutoRefresh()
      this.startAutoRefresh()
    }
  }

  setZombieThreshold(threshold: number): void {
    this.zombieThreshold = threshold
  }

  setProcessNamePolicies(whitelist: readonly string[], blacklist: readonly string[]): void {
    const normalize = (name: string) => name.trim().toLowerCase()
    this.processWhitelist = new Set(whitelist.map(normalize).filter(Boolean))
    this.processBlacklist = new Set(blacklist.map(normalize).filter(Boolean))
  }

  setHistoryRetentionDays(days: number): number {
    return this.historySampler.setRetentionDays(days)
  }

  // source: 02-spec §5.1 — set scan mode. 'dev' is the default and unchanged behaviour.
  setScanMode(mode: ProcessScanMode): void {
    this.scanMode = mode
  }

  getScanMode(): ProcessScanMode {
    return this.scanMode
  }

  // source: 02-spec §5.3 / §5.4 — feature-flag-driven toggles for deep row fields and per-proc rates.
  setDeepRowFields(enabled: boolean): void {
    this.deepRowFieldsEnabled = enabled
  }

  setRawProcessSnapshotTtlMs(ttlMs: number): void {
    this.rawProcessSnapshotTtlMs = Number.isFinite(ttlMs) && ttlMs > 0 ? Math.trunc(ttlMs) : 0
    if (this.rawProcessSnapshotTtlMs === 0) {
      this.rawProcessSnapshotCache = null
      this.lastSuccessfulRawProcessSnapshot = null
    }
  }

  getRawProcessEnumerationSnapshot(): RawProcessEnumerationSnapshot | null {
    if (!this.lastRawProcessEnumeration) return null
    return { ...this.lastRawProcessEnumeration }
  }

  setPerProcRates(enabled: boolean): void {
    this.perProcRatesEnabled = enabled
  }

  // source: 02-spec §5.4/§5.5 — attach the resident PDH session as the per-process rate source. The
  // scanner only samples through this single long-lived provider (NO spawn-PowerShell-per-call). When
  // no provider is attached, rates stay undefined ("unavailable"), never fabricated.
  setRateProvider(provider: PerProcessRateProvider | null): void {
    this.rateProvider = provider
  }

  // source: 02-spec §5.4 — bound the PID set sampled for rates (performance: visible/selected rows
  // only). Guards against a runaway all-process list driving an unbounded PDH aggregation.
  setMaxRateSamplePids(max: number): void {
    if (Number.isFinite(max) && max > 0) this.maxRateSamplePids = Math.trunc(max)
  }

  // source: 02-spec §3.3 — degraded families from the most recent per-proc rate sample. Empty when the
  // flag is OFF or no sample has run. Consumed by process:load-deep / system-monitor header.
  getRateDegraded(): ProcessRateDegraded[] {
    return [...this.lastRateDegraded]
  }

  // source: 02-spec §5.4 — per-process disk/net/gpu rates are best-effort and OFF by default. When
  // disabled (the default), rate fields stay undefined so the UI shows "unavailable" instead of a
  // fabricated 0. Exposed so the unified VM loader can decide whether to attempt rate enrichment.
  isPerProcRatesEnabled(): boolean {
    return this.perProcRatesEnabled
  }

  onUpdate(callback: (processes: ProcessInfo[]) => void): void {
    this.onUpdateCallback = callback
  }

  onZombieDetected(callback: (zombies: ProcessInfo[]) => void): void {
    this.onZombieCallback = callback
  }

  private _autoScanning = false

  startAutoRefresh(): void {
    if (this.refreshTimer) return
    this.refreshTimer = setInterval(async () => {
      if (this._autoScanning) return // prevent overlapping scans
      this._autoScanning = true
      try {
        await this.scan()
      } catch (err) {
        console.error('SystemProcessScanner: auto-refresh error:', err instanceof Error ? err.message : err)
      } finally {
        this._autoScanning = false
      }
    }, this.refreshInterval)
  }

  stopAutoRefresh(): void {
    if (this.refreshTimer) {
      clearInterval(this.refreshTimer)
      this.refreshTimer = null
    }
  }

  /**
   * Release all resources — call on app exit.
   */
  cleanup(): void {
    this.disposed = true
    this.stopAutoRefresh()
    this.processes.clear()
    this.latestPortSnapshot = []
    this.inventoryProcesses.clear()
    this.inventoryInitialized = false
    this.processFirstSeen.clear()
    this.previousCpuTimes.clear()
    this.previousCpuGenerations.clear()
    this.cpuSampledGenerations.clear()
    this.cpuHistoryMap.clear()
    this.memoryHistoryMap.clear()
    this.processHistoryRevisionMap.clear()
    this.processHistoryRevision = 0
    this.isDevByPid.clear()
    this.ownerMapRefreshInFlight = null
    this.ownerMapRetryAfterMonotonic = 0
    this.ownerMapCache.clear()
    this.ownerMapAttemptedAt.clear()
    this.ownerMapFailureCount = 0
    this.ownerMapLastWarningMonotonic = Number.NEGATIVE_INFINITY
    this.rawProcessSnapshotCache = null
    this.rawProcessEnumerationInFlight = null
    publishRawLookupDiagnostic(this.rawLookupDiagnostic, 'raw-disposed')
    this.rawLookupDiagnostic?.observers.clear()
    this.rawLookupDiagnostic = null
    this.lastSuccessfulRawProcessSnapshot = null
    this.cimRetryAfterMonotonic = 0
    this.cimFailureCount = 0
    this.historySampler.close()
    this.relationshipCache.clear()
    for (const probes of [this.processDetailInFlight, this.processAccessInFlight, this.processConnectionsInFlight, this.processModulesInFlight]) {
      for (const probe of probes.values()) probe.controller.abort(processProbeAbortError())
      probes.clear()
    }
    this.processDetailCache.clear()
    this.processAccessCache.clear()
    this.processConnectionsCache.clear()
    this.processModulesCache.clear()
    this.processDetailRetryAfter.clear()
    this.processAccessRetryAfter.clear()
    this.processConnectionsRetryAfter.clear()
    this.processModulesRetryAfter.clear()
    this.onUpdateCallback = null
    this.onZombieCallback = null
    this.getWindowsForPid = null
  }

  async scan(options: ProcessScanOptions = {}): Promise<ServiceResult<ProcessInfo[]>> {
    try {
      if (this.disposed) {
        return { success: false, data: [], error: 'SystemProcessScanner has been cleaned up' }
      }
      const rawProcesses = await this.getRawProcesses()
      if (this.disposed) {
        return { success: false, data: [], error: 'SystemProcessScanner was cleaned up during scan' }
      }
      const portInfo = options.portSnapshot === undefined
        ? await this.portScanner.scanAll()
        : options.portSnapshot
      if (this.disposed) {
        return { success: false, data: [], error: 'SystemProcessScanner was cleaned up during scan' }
      }
      const portMap = new Map(portInfo.map(p => [p.pid, p.port]))
      this.latestPortSnapshot = Array.from(portInfo)
      const rawProcessByPid = new Map(rawProcesses.map(process => [process.pid, process]))
      const displayedRawProcesses = rawProcesses.filter(raw => this.shouldDisplayRawProcess(raw))
      if (this.deepRowFieldsEnabled) {
        this.applyCachedOwnerMap(displayedRawProcesses)
        this.scheduleOwnerMapRefresh(displayedRawProcesses)
      }

      const processes: ProcessInfo[] = []
      const inventoryProcesses: ProcessInfo[] = []
      this.isDevByPid.clear()

      for (const raw of rawProcesses) {
        const isDev = this.isDevProcess(raw.name)
        this.isDevByPid.set(raw.pid, isDev)

        // Reuse first-seen time for this PID, or record it now
        const firstSeen = this.processFirstSeen.get(raw.pid) ?? Date.now()
        this.processFirstSeen.set(raw.pid, firstSeen)

        const previousProcess = this.processes.get(raw.pid) ?? this.inventoryProcesses.get(raw.pid)
        const sameKnownGeneration = raw.startTimeReal !== undefined
          && previousProcess?.startTimeReal !== undefined
          && raw.startTimeReal === previousProcess.startTimeReal
        const canReuseDeepFields = this.deepRowFieldsEnabled
          && previousProcess?.name.toLowerCase() === raw.name.toLowerCase()
          && sameKnownGeneration
        const threadCount = raw.threadCount ?? (canReuseDeepFields ? previousProcess?.threadCount : undefined)
        const handleCount = raw.handleCount ?? (canReuseDeepFields ? previousProcess?.handleCount : undefined)
        const priority = raw.priority ?? (canReuseDeepFields ? previousProcess?.priority : undefined)
        const userName = raw.userName ?? (canReuseDeepFields ? previousProcess?.userName : undefined)
        // Process generation is security-sensitive identity, not a cosmetic deep field. Never inherit
        // it from a previous row: the same executable may reuse the same PID between scans.
        const startTimeReal = raw.startTimeReal

        const processInfo: ProcessInfo = sanitizeProcessData({
          pid: raw.pid,
          ppid: raw.ppid,
          parentName: raw.ppid > 0 ? rawProcessByPid.get(raw.ppid)?.name : undefined,
          name: raw.name,
          command: raw.commandLine,
          port: portMap.get(raw.pid),
          cpu: raw.cpuPercent,
          memory: raw.memoryMB,
          measurementAvailability: raw.measurementAvailability,
          status: this.inferStatus(raw.cpuPercent),
          startTime: firstSeen,
          type: this.inferType(raw.name, raw.commandLine),
          workingDir: raw.workingDir,
          // Generation identity is required by every entity-scoped action. It is already present in
          // the raw inventory row, so expose it independently of optional deep presentation fields.
          threadCount: this.deepRowFieldsEnabled ? threadCount : undefined,
          handleCount: this.deepRowFieldsEnabled ? handleCount : undefined,
          priority: this.deepRowFieldsEnabled ? priority : undefined,
          userName: this.deepRowFieldsEnabled ? userName : undefined,
          startTimeReal,
          elevatedFieldsAvailable: this.deepRowFieldsEnabled
            ? (userName !== undefined && userName.length > 0)
            : undefined
        })
        inventoryProcesses.push(startTimeReal === undefined
          ? processInfo
          : { ...processInfo, startTime: startTimeReal, startTimeReal })

        // source: 02-spec §5.1 — dev mode (default) filters non-dev processes; all mode keeps them.
        // The full row stays in the private inventory snapshot above so lineage reconciliation does
        // not split one AI session when a neutral parent/helper is hidden from the process UI.
        if (!this.shouldDisplayRawProcess(raw, isDev)) continue

        this.processes.set(raw.pid, processInfo)
        processes.push(processInfo)

        // Short history is generation-scoped. A reused PID starts a new series while the previous
        // generation remains a bounded, read-only snapshot for an already-open exact detail view.
        if (
          Number.isSafeInteger(startTimeReal)
          && Number(startTimeReal) > 0
          && raw.measurementAvailability?.memory === true
          && this.cpuSampledGenerations.has(this.processHistoryKey({
            pid: raw.pid,
            processStartedAt: Number(startTimeReal)
          }))
        ) {
          this.recordProcessHistory(
            { pid: raw.pid, processStartedAt: Number(startTimeReal) },
            raw.cpuPercent,
            raw.memoryMB
          )
        }

      }

      try {
        this.historySampler.sampleProcesses(processes.filter(process => (
          Number.isSafeInteger(process.startTimeReal)
          && this.cpuSampledGenerations.has(this.processHistoryKey({
            pid: process.pid,
            processStartedAt: Number(process.startTimeReal)
          }))
        )))
      } catch (error) {
        console.warn('SystemProcessScanner: process history batch skipped:', error instanceof Error ? error.message : error)
      }

      this.inventoryProcesses = new Map(
        inventoryProcesses.map(process => [process.pid, process])
      )
      this.inventoryInitialized = true

      // Clean up display-cache entries that are not visible in the current mode. Exact-generation
      // history is retained by the bounded generation LRU above so an old exact target stays read-only
      // instead of silently rebinding to a new process that reused the PID.
      const currentPids = new Set(rawProcesses.map(p => p.pid))
      const displayedPids = new Set(processes.map(p => p.pid))
      for (const pid of this.processes.keys()) {
        if (!displayedPids.has(pid)) {
          this.processes.delete(pid)
        }
      }

      for (const pid of this.processFirstSeen.keys()) {
        if (!currentPids.has(pid)) {
          this.processFirstSeen.delete(pid)
          this.isDevByPid.delete(pid)
        }
      }
      for (const pid of this.isDevByPid.keys()) {
        if (!currentPids.has(pid)) this.isDevByPid.delete(pid)
      }
      for (const pid of this.ownerMapCache.keys()) {
        if (!currentPids.has(pid)) this.ownerMapCache.delete(pid)
      }
      for (const pid of this.ownerMapAttemptedAt.keys()) {
        if (!currentPids.has(pid)) this.ownerMapAttemptedAt.delete(pid)
      }

      // Check for zombies
      const zombies = this.findZombieProcesses()
      if (zombies.length > 0 && this.onZombieCallback) {
        this.onZombieCallback(zombies)
      }

      if (this.onUpdateCallback) {
        this.onUpdateCallback(processes)
      }

      return { success: true, data: processes }
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : 'Unknown error'
      console.error('SystemProcessScanner.scan() failed:', err)
      this.inventoryProcesses.clear()
      this.inventoryInitialized = true
      return { success: false, data: [], error: errorMsg }
    }
  }

  async getAll(options: { refresh?: boolean } = {}): Promise<ProcessInfo[]> {
    if (options.refresh || this.processes.size === 0) {
      const result = await this.scan()
      if (!result.success && this.processes.size === 0) {
        return []
      }
    }
    return Array.from(this.processes.values())
  }

  /**
   * Return the exact-generation lineage captured by the same real OS scan as getAll(), independent
   * of the renderer's dev/all display filter. Rows whose OS creation time is unavailable are omitted
   * rather than promoting UI firstSeen into identity.
   */
  async getInventorySnapshot(options: { refresh?: boolean } = {}): Promise<ProcessInfo[]> {
    if (options.refresh || !this.inventoryInitialized) {
      const result = await this.scan()
      if (!result.success && !this.inventoryInitialized) {
        return []
      }
    }
    return this.getCachedInventorySnapshot()
  }

  getCachedInventorySnapshot(): ProcessInfo[] {
    return Array.from(this.inventoryProcesses.values())
      .filter(process => Number.isFinite(process.startTimeReal) && (process.startTimeReal as number) > 0)
      .map(process => process.startTime === process.startTimeReal
        ? process
        : { ...process, startTime: process.startTimeReal as number })
  }

  async getRecoveryProcessSnapshot(): Promise<Array<{
    pid: number
    parentPid: number
    name: string
    commandLine: string | null
  }>> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const { processes, source } = await Promise.race([
        this.readRawProcessEvidence(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('E_RECOVERY_PROCESS_SNAPSHOT_TIMEOUT')), 2_000)
        })
      ])
      if (source !== 'cim' || processes.length === 0) {
        throw new Error('E_RECOVERY_PROCESS_SNAPSHOT_UNAVAILABLE: reliable process parent links are unavailable')
      }
      // Orphan detection needs all parents, not just DevHub's visible or start-time-qualified rows.
      return processes.map(({ pid, ppid, name, commandLine }) => ({
        pid, parentPid: ppid, name, commandLine: commandLine || null
      }))
    } finally {
      clearTimeout(timer)
    }
  }

  async killProcess(pid: number, force: boolean = false): Promise<boolean> {
    // Protected process check
    const proc = this.processes.get(pid)
    if (!proc) return false
    if (isProtectedProcess(proc.name)) {
      console.warn(`Refused to kill protected process: ${proc.name} (PID ${pid})`)
      return false
    }

    return new Promise((resolve) => {
      const signal = force ? 'SIGKILL' : 'SIGTERM'
      kill(pid, signal, (err) => {
        if (err && !force) {
          kill(pid, 'SIGKILL', () => {
            this.processes.delete(pid)
            resolve(true)
          })
        } else {
          this.processes.delete(pid)
          resolve(!err)
        }
      })
    })
  }

  /**
   * Terminates the exact OS process generation through the same Process object whose StartTime was
   * verified. This avoids a later raw-PID kill after a reusable PID has crossed the trust boundary.
   */
  async killExactProcess(
    target: ExactProcessTarget,
    options: ExactProcessTerminationOptions = {}
  ): Promise<boolean> {
    const { pid, processStartedAt } = target
    if (!Number.isInteger(pid) || pid <= 0 || !Number.isSafeInteger(processStartedAt) || processStartedAt <= 0) {
      return false
    }

    if (options.tree) {
      throw new ProcessTerminationError(
        'E_NOT_READY',
        pid,
        'Exact process-tree termination requires durable process lineage and is unavailable for pre-existing processes.'
      )
    }

    const cached = this.getCachedInventorySnapshot().find(process => process.pid === pid)
    if (!cached) {
      throw new ProcessGenerationMissingError(pid, processStartedAt)
    }
    if (cached.startTimeReal !== processStartedAt) {
      throw new ProcessGenerationMismatchError(pid, processStartedAt, cached.startTimeReal)
    }
    if (isProtectedProcess(cached.name)) {
      console.warn(`Refused to kill protected process: ${cached.name} (PID ${pid})`)
      return false
    }

    try {
      const stdout = await this.executePowerShell(`
$target = $null
try {
try {
  $target = [System.Diagnostics.Process]::GetProcessById(${pid})
} catch [System.ArgumentException] {
  throw "PROCESS_GENERATION_MISSING pid=${pid}"
}
$targetHandle = $target.SafeHandle
if($targetHandle.IsInvalid -or $targetHandle.IsClosed) {
  throw "PROCESS_GENERATION_MISSING pid=${pid}"
}
$actualStartedAt = ([DateTimeOffset]$target.StartTime).ToUnixTimeMilliseconds()
if($actualStartedAt -ne [Int64]${processStartedAt}) {
  throw "PROCESS_GENERATION_MISMATCH expected=${processStartedAt} actual=$actualStartedAt"
}
$rootExited = $target.HasExited
if(-not $rootExited) {
  $target.Kill()
  $rootExited = $target.WaitForExit(5000)
}
if(-not $rootExited -or -not $target.HasExited) {
  throw "PROCESS_EXIT_TIMEOUT pid=${pid}"
}
'OK'
} finally {
  if($null -ne $target) { $target.Dispose() }
}
`, {
        label: 'kill-exact-process',
        priority: 'interactive',
        timeoutMs: 10_000
      })
      if (stdout.trim() !== 'OK') return false
      if (this.processes.get(pid)?.startTimeReal === processStartedAt) this.processes.delete(pid)
      if (this.inventoryProcesses.get(pid)?.startTimeReal === processStartedAt) this.inventoryProcesses.delete(pid)
      const historyKey = this.processHistoryKey(target)
      this.cpuHistoryMap.delete(historyKey)
      this.memoryHistoryMap.delete(historyKey)
      this.processHistoryRevisionMap.delete(historyKey)
      return true
    } catch (error) {
      this.rethrowLiveProcessGenerationFailure(error, target)
      const message = getPowerShellFailureText(error)
      const terminationMatch = message.match(/PROCESS_(EXIT_TIMEOUT|TREE_RESIDUAL) pid=(\d+)/)
      if (terminationMatch) {
        const code: ProcessTerminationFailureCode = terminationMatch[1] === 'EXIT_TIMEOUT'
          ? 'E_TIMEOUT'
          : 'E_REMAINING'
        const failedPid = Number(terminationMatch[2])
        throw new ProcessTerminationError(
          code,
          failedPid,
          code === 'E_TIMEOUT'
            ? `Exact process termination timed out for PID ${failedPid}.`
            : `An exact-generation process remained after termination (PID ${failedPid}).`
        )
      }
      const errorCode = error && typeof error === 'object' && 'code' in error
        ? (error as { code?: unknown }).code
        : undefined
      if (error instanceof PowerShellGatewayTimeoutError || errorCode === 'POWERSHELL_TIMEOUT') {
        throw new ProcessTerminationError(
          'E_TIMEOUT',
          pid,
          `Exact process termination timed out for PID ${pid}.`
        )
      }
      if (/UnauthorizedAccess(?:Exception)?|Access is denied|permission denied|拒绝访问/i.test(message)) {
        throw new ProcessTerminationError(
          'E_ACCESS',
          pid,
          `Exact process termination was denied for PID ${pid}.`
        )
      }
      console.error('killExactProcess failed:', message)
      return false
    }
  }

  findZombieProcesses(): ProcessInfo[] {
    const now = Date.now()
    return Array.from(this.processes.values()).filter(p =>
      p.cpu < 0.5 &&
      p.memory < 10 && // MB
      (now - p.startTime) > this.zombieThreshold &&
      !isProtectedProcess(p.name) &&
      !this.processWhitelist.has(p.name.trim().toLowerCase()) &&
      this.isDevServerProcess(p.name, p.command)
    ).sort((left, right) => {
      const leftBlocked = this.processBlacklist.has(left.name.trim().toLowerCase()) ? 1 : 0
      const rightBlocked = this.processBlacklist.has(right.name.trim().toLowerCase()) ? 1 : 0
      return rightBlocked - leftBlocked || left.pid - right.pid
    })
  }

  async cleanupZombies(targets?: readonly ExactProcessTarget[]): Promise<ProcessZombieCleanupResult> {
    const zombies = this.findZombieProcesses()
    const eligibleByPid = new Map(zombies.map(zombie => [zombie.pid, zombie]))
    const exactTargets = targets ?? zombies.flatMap(zombie => (
      Number.isSafeInteger(zombie.startTimeReal) && Number(zombie.startTimeReal) > 0
        ? [{ pid: zombie.pid, processStartedAt: Number(zombie.startTimeReal) }]
        : []
    ))
    let cleaned = 0
    const failures: ProcessZombieCleanupResult['failures'] = []

    for (const target of exactTargets) {
      const resultTarget = { kind: 'process' as const, ...target }
      const current = this.getCachedInventorySnapshot().find(process => process.pid === target.pid)
      if (!current || current.startTimeReal !== target.processStartedAt) {
        failures.push({ target: resultTarget, code: 'E_STALE', reason: 'Process generation changed before zombie cleanup.' })
        continue
      }
      if (isProtectedProcess(current.name)) {
        failures.push({ target: resultTarget, code: 'E_PROTECTED', reason: 'Protected processes are not eligible for zombie cleanup.' })
        continue
      }
      const eligible = eligibleByPid.get(target.pid)
      if (!eligible || eligible.startTimeReal !== target.processStartedAt) {
        failures.push({ target: resultTarget, code: 'E_NOT_ELIGIBLE', reason: 'Process no longer satisfies the zombie policy.' })
        continue
      }
      try {
        const terminated = await this.killExactProcess(target, { force: false })
        if (terminated) cleaned++
        else failures.push({ target: resultTarget, code: 'E_ACCESS', reason: 'Exact process termination was denied or failed.' })
      } catch (error) {
        const errorCode = error && typeof error === 'object' && 'code' in error
          ? (error as { code?: unknown }).code
          : undefined
        const generationUnavailable = error instanceof ProcessGenerationMismatchError
          || error instanceof ProcessGenerationMissingError
          || errorCode === 'PROCESS_GENERATION_MISMATCH'
          || errorCode === 'PROCESS_GENERATION_MISSING'
        const code: ProcessZombieCleanupResult['failures'][number]['code'] = generationUnavailable
          ? 'E_STALE'
          : error instanceof ProcessTerminationError || errorCode === 'E_TIMEOUT' || errorCode === 'E_REMAINING'
            ? errorCode as ProcessTerminationFailureCode
            : 'E_ACCESS'
        failures.push({
          target: resultTarget,
          code,
          reason: generationUnavailable
            ? 'Process generation changed during zombie cleanup.'
            : (error instanceof Error ? error.message : 'Exact process termination failed.')
        })
      }
    }

    return { cleaned, failures }
  }

  async getProcessTree(pid: number): Promise<ProcessInfo[]> {
    if (!Number.isInteger(pid) || pid <= 0) return []
    try {
      const psCmd = [
        '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
        `$rootPid = [UInt32]${pid}`,
        '$all = @(Get-CimInstance Win32_Process)',
        '$pending = [System.Collections.Generic.Queue[UInt32]]::new()',
        '$seen = [System.Collections.Generic.HashSet[UInt32]]::new()',
        '$result = [System.Collections.Generic.List[Object]]::new()',
        '[void]$seen.Add($rootPid)',
        '$pending.Enqueue($rootPid)',
        'while ($pending.Count -gt 0) {',
        '  $parentPid = $pending.Dequeue()',
        '  foreach ($child in $all) {',
        '    $childPid = [UInt32]$child.ProcessId',
        '    if ([UInt32]$child.ParentProcessId -ne $parentPid -or -not $seen.Add($childPid)) { continue }',
        '    [void]$result.Add($child)',
        '    $pending.Enqueue($childPid)',
        '  }',
        '}',
        '$result | Select-Object ProcessId,ParentProcessId,Name,CommandLine,WorkingSetSize | ConvertTo-Csv -NoTypeInformation'
      ].join('\n')
      const stdout = await this.executePowerShell(psCmd, {
        label: 'process-tree',
        maxBuffer: 5 * 1024 * 1024,
        timeoutMs: 15000
      })

      const lines = this.splitCsvRecords(stdout)
      const children: ProcessInfo[] = []

      // First line is CSV header
      for (let i = 1; i < lines.length; i++) {
        const line = lines[i].trim()
        if (!line) continue

        const fields = this.parseCsvLine(line)
        if (fields.length < 5) continue

        const childPid = parseInt(fields[0], 10)
        const parentPid = parseInt(fields[1], 10)
        const name = fields[2] || 'Unknown'
        const commandLine = fields[3] || ''
        const memoryBytes = parseInt(fields[4], 10) || 0

        if (isNaN(childPid) || childPid === 0) continue

        children.push(sanitizeProcessData({
          pid: childPid,
          ppid: Number.isInteger(parentPid) && parentPid >= 0 ? parentPid : undefined,
          name,
          command: commandLine,
          cpu: 0,
          memory: Math.round(memoryBytes / 1024 / 1024),
          status: 'running',
          startTime: Date.now(),
          type: this.inferType(name, commandLine),
          workingDir: this.extractWorkingDir(commandLine)
        }))
      }

      return children
    } catch (err) {
      console.error('getProcessTree failed:', err instanceof Error ? err.message : err)
      return []
    }
  }

  /**
   * Get CPU/memory history for a process (for sparkline display).
   */
  getProcessHistory(target: ExactProcessTarget): ProcessShortHistoryResult {
    const key = this.processHistoryKey(target)
    const targetEnvelope = { kind: 'process' as const, ...target }
    const revision = this.processHistoryRevisionMap.get(key)
    if (
      revision === undefined
      || !this.cpuHistoryMap.has(key)
      || !this.memoryHistoryMap.has(key)
    ) {
      return processShortHistoryResultSchema.parse({
        target: targetEnvelope,
        available: false,
        revision: 0,
        cpuHistory: [],
        memoryHistory: [],
        unavailableReason: 'generation-not-sampled'
      })
    }
    return processShortHistoryResultSchema.parse({
      target: targetEnvelope,
      available: true,
      revision,
      cpuHistory: [...(this.cpuHistoryMap.get(key) ?? [])],
      memoryHistory: [...(this.memoryHistoryMap.get(key) ?? [])]
    })
  }

  private processHistoryReadResult(target: string, history: ProcessHistory): ProcessHistoryReadResult {
    const sampledPoints = history.points.filter(point => !point.missing)
    const revision = sampledPoints.reduce((latest, point) => Math.max(latest, point.ts), 0)
    return processHistoryReadResultSchema.parse(sampledPoints.length > 0
      ? { target, available: true, revision, history }
      : { target, available: false, revision: 0, history, unavailableReason: 'history-not-sampled' })
  }

  getProcessHistory24h(exe: string, cwd?: string): ProcessHistoryReadResult {
    return this.processHistoryReadResult(
      buildProcessIdentityPair(exe, cwd),
      this.historySampler.historyFor(exe, cwd)
    )
  }

  getProcessHistoryBatch(keys: string[], targets: string[] = keys): ProcessHistoryReadResult[] {
    return this.historySampler.batchByKeys(keys).map((history, index) => (
      this.processHistoryReadResult(targets[index] ?? keys[index] ?? history.key, history)
    ))
  }

  /**
   * Get basic process info from in-memory cache (no PowerShell call).
   * Always available as long as the process has been scanned at least once.
   */
  getBasicInfo(pid: number): ProcessInfo | null {
    return this.processes.get(pid) ?? null
  }

  /**
   * Resolve a PID from the full Win32 process space when it is not part of the
   * dev-process scan result. This keeps the main list dev-focused while still
   * allowing exact PID inspection for permission/debugging scenarios.
   */
  async lookupProcessByPid(pid: number): Promise<ProcessInfo | null> {
    const observe = beginSelfLookupDiagnostic(pid)
    try {
      const cached = this.getBasicInfo(pid)
      // A constrained PowerShell fallback may lack birth time; Electron already holds this identity natively.
      if (!this.disposed && pid === process.pid && (!Number.isSafeInteger(cached?.startTimeReal) || Number(cached?.startTimeReal) <= 0)
          && typeof process.getCreationTime === 'function') {
        const createdAt = Math.trunc(process.getCreationTime() ?? Number.NaN)
        if (Number.isSafeInteger(createdAt) && createdAt > 0) {
          if (!cached && !this.processFirstSeen.has(pid)) this.processFirstSeen.set(pid, Date.now())
          const info = cached ?? sanitizeProcessData({
            pid, name: basename(process.execPath), command: process.execPath,
            cpu: 0, memory: 0, measurementAvailability: { cpu: false, memory: false },
            status: 'running', startTime: this.processFirstSeen.get(pid),
            type: this.inferType(basename(process.execPath), process.execPath), workingDir: process.cwd()
          })
          observe?.({ stage: 'native-self' })
          return { ...info, startTimeReal: createdAt }
        }
      }
      if (cached) {
        observe?.({ stage: 'filtered-cache' })
        return cached
      }

      const sanitizedPid = Math.floor(pid)
      if (!Number.isFinite(sanitizedPid) || sanitizedPid <= 0) {
        return null
      }

      const rawProcesses = await this.getRawProcesses(observe)
      const raw = rawProcesses.find((candidate) => candidate.pid === sanitizedPid)
      if (!raw) {
        return null
      }

      if (!this.processFirstSeen.has(raw.pid)) {
        this.processFirstSeen.set(raw.pid, Date.now())
      }

      return sanitizeProcessData({
        pid: raw.pid,
        name: raw.name,
        command: raw.commandLine,
        port: undefined,
        cpu: raw.cpuPercent,
        memory: raw.memoryMB,
        measurementAvailability: raw.measurementAvailability,
        status: this.inferStatus(raw.cpuPercent),
        startTime: this.processFirstSeen.get(raw.pid)!,
        startTimeReal: raw.startTimeReal,
        type: this.inferType(raw.name, raw.commandLine),
        workingDir: raw.workingDir
      })
    } finally { observe?.({ stage: 'lookup-end' }) }
  }

  async probeProcessAccess(pid: number, options: ProcessProbeOptions = {}): Promise<AccessReport> {
    const sanitizedPid = Math.floor(pid)
    const fallbackUser = process.env.USERDOMAIN && process.env.USERNAME
      ? `${process.env.USERDOMAIN}\\${process.env.USERNAME}`
      : process.env.USERNAME || 'unknown'

    const buildFallback = (
      scanResult: AccessReport['scanResult'],
      suggestion: AccessReport['suggestion'],
      processStartedAt?: number,
      source: ProcessProbeSource = 'snapshot'
    ): AccessReport => ({
      pid: sanitizedPid,
      processStartedAt,
      source,
      elevationRequired: false,
      scanAttempted: true,
      scanResult,
      currentUser: fallbackUser,
      suggestion,
      triedAt: Date.now()
    })

    if (!Number.isInteger(pid) || pid <= 0) {
      return buildFallback('not-found', 'none')
    }

    const identity = this.resolveProbeIdentity(sanitizedPid, options.processStartedAt)
    const exactTarget = identity.generation === undefined
      ? null
      : { pid: sanitizedPid, processStartedAt: identity.generation }
    const previous = this.processAccessCache.peek(identity.key)
    if (!options.force) {
      const cached = this.processAccessCache.get(identity.key)
      if (cached) return this.useVerifiedProbeCache(exactTarget, cached)
      if (this.isProbeCoolingDown(this.processAccessRetryAfter, identity.key)) {
        return previous
          ? this.useVerifiedProbeCache(exactTarget, previous)
          : buildFallback('wmi-error', 'retry', identity.generation)
      }
    }

    return this.consumeSharedProbe(
      this.processAccessInFlight,
      identity.key,
      options.signal,
      options.deadlineMs ?? PROCESS_ACCESS_DEADLINE_MS,
      async (signal) => {
        try {
          const psCmd = `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8;
$ErrorActionPreference = 'Stop'
${exactTarget ? this.processGenerationGuardScript(exactTarget) : ''}
$pidValue = ${sanitizedPid}
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object Security.Principal.WindowsPrincipal($identity)
$isElevated = $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
$currentUser = $identity.Name
$result = @{
  pid = $pidValue
  elevationRequired = (-not $isElevated)
  scanAttempted = $true
  scanResult = 'ok'
  currentUser = $currentUser
  targetProcessUser = $null
  suggestion = 'none'
  triedAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
}
try {
  $proc = Get-Process -Id $pidValue -ErrorAction Stop
} catch {
${exactTarget ? `  throw "PROCESS_GENERATION_MISSING pid=${sanitizedPid}"` : `  $result.scanResult = 'not-found'
  $result.suggestion = 'none'
  $result | ConvertTo-Json -Depth 3 -Compress
  exit 0`}
}
try {
  $wmi = Get-CimInstance Win32_Process -Filter "ProcessId=$pidValue" -ErrorAction Stop
  if (-not $wmi) {
    $result.scanResult = 'not-found'
    $result.suggestion = 'none'
  } else {
    try {
      $owner = Invoke-CimMethod -InputObject $wmi -MethodName GetOwner -ErrorAction Stop
      if ($owner -and $owner.User) {
        if ($owner.Domain) {
          $result.targetProcessUser = "$($owner.Domain)\\$($owner.User)"
        } else {
          $result.targetProcessUser = $owner.User
        }
      }
    } catch {
      if ($result.scanResult -eq 'ok') {
        $result.scanResult = 'access-denied'
      }
    }

    $commandLineValue = $null
    $pathValue = $null
    try {
      $commandLineValue = $wmi.CommandLine
      $pathValue = $proc.Path
    } catch {
      $message = $_.Exception.Message
      if ($message -match 'denied' -or $message -match 'access') {
        $result.scanResult = 'access-denied'
      } else {
        $result.scanResult = 'wmi-error'
      }
    }

    if ($result.scanResult -eq 'ok' -and (-not $isElevated)) {
      $missingPrivilegedField = [string]::IsNullOrWhiteSpace([string]$result.targetProcessUser) -or [string]::IsNullOrWhiteSpace([string]$commandLineValue) -or [string]::IsNullOrWhiteSpace([string]$pathValue)
      if ($missingPrivilegedField) {
        $result.scanResult = 'access-denied'
      }
    }
  }
} catch {
  $message = $_.Exception.Message
  if ($message -match 'denied' -or $message -match 'access') {
    $result.scanResult = 'access-denied'
  } else {
    $result.scanResult = 'wmi-error'
  }
}
if ($result.scanResult -eq 'access-denied') {
  $result.suggestion = if ($result.elevationRequired) { 'relaunch-as-admin' } else { 'retry' }
} elseif ($result.scanResult -ne 'ok' -and $result.scanResult -ne 'not-found') {
  $result.suggestion = 'retry'
}
${exactTarget ? this.processGenerationRecheckScript(exactTarget) : ''}
$result | ConvertTo-Json -Depth 3 -Compress`

          const stdout = await this.executePowerShell(psCmd, {
            label: 'process-access-probe',
            maxBuffer: 1024 * 1024,
            signal,
            timeoutMs: 5000
          })
          this.assertProbeGeneration(sanitizedPid, identity.generation)

          const trimmed = stdout.trim()
          if (!trimmed) throw new Error('Empty process access response')

          const parsed = JSON.parse(trimmed) as Partial<AccessReport>
          const report: AccessReport = {
            pid: typeof parsed.pid === 'number' ? parsed.pid : sanitizedPid,
            processStartedAt: identity.generation,
            source: 'powershell',
            elevationRequired: Boolean(parsed.elevationRequired),
            scanAttempted: parsed.scanAttempted !== false,
            scanResult: parsed.scanResult === 'ok'
              || parsed.scanResult === 'access-denied'
              || parsed.scanResult === 'not-found'
              || parsed.scanResult === 'timeout'
              || parsed.scanResult === 'wmi-error'
              ? parsed.scanResult
              : 'wmi-error',
            currentUser: typeof parsed.currentUser === 'string' && parsed.currentUser.length > 0
              ? parsed.currentUser
              : fallbackUser,
            targetProcessUser: typeof parsed.targetProcessUser === 'string' && parsed.targetProcessUser.length > 0
              ? parsed.targetProcessUser
              : undefined,
            suggestion: parsed.suggestion === 'relaunch-as-admin'
              || parsed.suggestion === 'retry'
              || parsed.suggestion === 'none'
              ? parsed.suggestion
              : 'retry',
            triedAt: typeof parsed.triedAt === 'number' ? parsed.triedAt : Date.now()
          }
          this.processAccessRetryAfter.delete(identity.key)
          this.processAccessCache.set(identity.key, report)
          return report
        } catch (error) {
          if (exactTarget) this.rethrowLiveProcessGenerationFailure(error, exactTarget)
          if (error instanceof ProcessGenerationMismatchError) throw error
          this.startProbeCooldown(this.processAccessRetryAfter, identity.key)
          if (previous) return this.useVerifiedProbeCache(exactTarget, previous)
          const timedOut = error instanceof PowerShellGatewayTimeoutError
            || (signal.aborted && signal.reason instanceof Error && signal.reason.name === 'TimeoutError')
          if (!timedOut && !(error instanceof Error && error.name === 'AbortError')) {
            console.error('probeProcessAccess failed:', error instanceof Error ? error.message : error)
          }
          return buildFallback(timedOut ? 'timeout' : 'wmi-error', 'retry', identity.generation)
        }
      }
    )
  }

  /**
   * Build a minimal ProcessRelationship from cached basic info.
   * Level 1 fallback: no PowerShell calls, always fast.
   */
  getBasicRelationship(pid: number): ProcessRelationship | null {
    const inventoryInfo = this.inventoryProcesses.get(pid)
    const basicInfo = this.getBasicInfo(pid) ?? (
      inventoryInfo?.pid === pid
      && Number.isSafeInteger(inventoryInfo.startTimeReal)
      && (inventoryInfo.startTimeReal ?? 0) > 0
        ? inventoryInfo
        : null
    )
    if (!basicInfo) return null

    const cpuSampled = Number.isSafeInteger(basicInfo.startTimeReal)
      && this.cpuSampledGenerations.has(this.processHistoryKey({
        pid,
        processStartedAt: Number(basicInfo.startTimeReal)
      }))
    const selfExtended: ProcessInfoExtended = {
      ...basicInfo,
      ppid: basicInfo.ppid ?? 0,
      parentName: basicInfo.parentName,
      childPids: [],
      siblingPids: [],
      threadCount: basicInfo.threadCount ?? 0,
      handleCount: basicInfo.handleCount ?? 0,
      ports: basicInfo.port ? [basicInfo.port] : [],
      relatedWindowHwnds: [],
      ...this.processHistorySnapshot(pid, basicInfo.startTimeReal),
      commandLine: basicInfo.command || '',
      userName: basicInfo.userName,
      priority: basicInfo.priority,
      unavailableFields: [
        ...(basicInfo.ppid === undefined ? ['ppid'] : []),
        ...(!cpuSampled ? ['cpuPercent'] : []),
        ...(!(basicInfo.measurementAvailability?.memory === true && Number.isFinite(basicInfo.memory) && basicInfo.memory >= 0) ? ['memoryRSS'] : []),
        ...(!basicInfo.command.trim() ? ['commandLine'] : []),
        ...(!basicInfo.workingDir?.trim() ? ['workingDirectory'] : []),
        ...(!basicInfo.userName?.trim() ? ['userName'] : []),
        ...(basicInfo.threadCount === undefined ? ['threadCount'] : []),
        ...(basicInfo.handleCount === undefined ? ['handleCount'] : [])
      ]
    }

    return {
      ancestors: [],
      self: selfExtended,
      children: [],
      descendants: [],
      siblings: [],
      relatedPorts: [],
      relatedWindows: []
    }
  }

  /**
   * Get full relationship for a given PID: ancestors, children, descendants,
   * siblings, related ports, and related windows.
   * Uses 3-level fallback strategy:
   *   Level 1: Basic info from cache (always available)
   *   Level 2: Extended info with 3s timeout (optional)
   *   Level 3: Relationships with 5s timeout (optional)
   */
  async getFullRelationship(pid: number): Promise<ProcessRelationship | null>
  async getFullRelationship(target: ProcessTarget): Promise<ProcessRelationshipResult>
  async getFullRelationship(
    input: number | ProcessTarget
  ): Promise<ProcessRelationship | ProcessRelationshipResult | null> {
    if (typeof input === 'number') {
      if (!Number.isInteger(input) || input <= 0) return null
      const processStartedAt = this.getProcessGeneration(input)
      if (processStartedAt === undefined) return null
      const exactResult = await this.getFullRelationship({ kind: 'process', pid: input, processStartedAt })
      return exactResult.available ? exactResult.relationship : null
    }

    const targetRequest = input
    const { pid, processStartedAt } = targetRequest
    const unavailable = (
      code: Extract<ProcessRelationshipResult, { available: false }>['failure']['code'],
      retryable: boolean,
      reason: string
    ): ProcessRelationshipResult => ({
      target: targetRequest,
      available: false,
      failure: { code, retryable, reason }
    })
    if (!Number.isInteger(pid) || pid <= 0 || !Number.isSafeInteger(processStartedAt) || processStartedAt <= 0) {
      return unavailable('E_STALE', false, 'The exact process generation is invalid or unavailable.')
    }

    const cachedGeneration = this.getProcessGeneration(pid)
    if (cachedGeneration !== undefined && cachedGeneration !== processStartedAt) {
      return unavailable('E_STALE', false, 'The process generation changed before relationship lookup.')
    }

    const cacheKey = `${pid}:${processStartedAt}`
    const cached = this.relationshipCache.get(cacheKey)
    if (cached) {
      try {
        await this.verifyLiveProcessGeneration(targetRequest)
        return { target: targetRequest, available: true, relationship: cached }
      } catch (error) {
        return this.isLiveProcessGenerationFailure(error)
          ? unavailable('E_STALE', false, 'The process generation changed before cached relationship reuse.')
          : unavailable('E_FAILED', true, error instanceof Error ? error.message : String(error))
      }
    }

    try {
      // Extended relationship data and both generation checks share one provider invocation.
      const psCmd = `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8;
$ErrorActionPreference = 'Stop'
${this.processGenerationGuardScript(targetRequest)}
$rows = @(Get-CimInstance Win32_Process -ErrorAction Stop | Select-Object ProcessId,ParentProcessId,Name,CommandLine,WorkingSetSize,ThreadCount,HandleCount,Priority,@{N='User';E={
  # Each GetOwner call is a separate CIM round trip; only self uses this field.
  if([int]$_.ProcessId -eq ${pid}) { try { ($_ | Invoke-CimMethod -MethodName GetOwner).User } catch { '' } }
  else { '' }
}},@{N='CreationDate';E={if($_.CreationDate){$_.CreationDate.ToUniversalTime().ToString('o')}else{''}}})
$targetRows = @($rows | Where-Object { [int]$_.ProcessId -eq ${pid} })
if($targetRows.Count -ne 1 -or [string]::IsNullOrWhiteSpace([string]$targetRows[0].CreationDate)) {
  throw "PROCESS_GENERATION_MISSING pid=${pid}"
}
$targetCreationDate = ([DateTimeOffset]$targetRows[0].CreationDate).ToUnixTimeMilliseconds()
if($targetCreationDate -ne [Int64]${processStartedAt}) {
  throw "PROCESS_GENERATION_MISMATCH expected=${processStartedAt} actual=$targetCreationDate"
}
${this.processGenerationRecheckScript(targetRequest)}
$rows | ConvertTo-Csv -NoTypeInformation`
      const stdout = await this.withWindowsCimSlot(undefined, () => this.executePowerShell(psCmd, {
        label: 'full-relationship',
        maxBuffer: 10 * 1024 * 1024,
        timeoutMs: 3000
      }))

      const lines = this.splitCsvRecords(stdout)
      interface FullProcInfo {
        pid: number
        ppid: number
        name: string
        commandLine: string
        memoryMB: number
        threadCount: number
        handleCount: number
        priority: number
        userName: string
        processStartedAt: number
      }

      const allProcs = new Map<number, FullProcInfo>()

      // Parse CSV (skip header line)
      for (let i = 1; i < lines.length; i++) {
        const line = lines[i].trim()
        if (!line) continue
        const fields = this.parseCsvLine(line)
        if (fields.length < 10) continue

        const procPid = parseInt(fields[0], 10)
        const ppid = parseInt(fields[1], 10)
        const name = fields[2] || 'Unknown'
        const commandLine = fields[3] || ''
        const memoryBytes = parseInt(fields[4], 10) || 0
        const threadCount = parseInt(fields[5], 10) || 0
        const handleCount = parseInt(fields[6], 10) || 0
        const priority = parseInt(fields[7], 10) || 0
        const userName = fields[8] || ''
        const observedStartedAt = this.parseCimDate(fields[9])

        if (isNaN(procPid) || procPid === 0 || observedStartedAt === undefined) continue

        allProcs.set(procPid, {
          pid: procPid,
          ppid: isNaN(ppid) ? 0 : ppid,
          name,
          commandLine,
          memoryMB: Math.round(memoryBytes / 1024 / 1024),
          threadCount,
          handleCount,
          priority,
          userName,
          processStartedAt: observedStartedAt
        })
      }

      const target = allProcs.get(pid)
      if (!target || target.processStartedAt !== processStartedAt) {
        return unavailable('E_STALE', false, 'The process generation changed during relationship lookup.')
      }

      // Helper: convert FullProcInfo to ProcessInfo (sanitized)
      const toProcessInfo = (fp: FullProcInfo): ProcessInfo => {
        const existing = this.processes.get(fp.pid)
        if (existing?.startTimeReal === fp.processStartedAt) return existing
        return sanitizeProcessData({
          pid: fp.pid,
          ppid: fp.ppid,
          name: fp.name,
          command: fp.commandLine,
          cpu: 0,
          memory: fp.memoryMB,
          status: 'running' as ProcessStatusType,
          startTime: this.processFirstSeen.get(fp.pid) || Date.now(),
          startTimeReal: fp.processStartedAt,
          type: this.inferType(fp.name, fp.commandLine),
          workingDir: this.extractWorkingDir(fp.commandLine)
        })
      }

      // Build ancestors chain (walk up parent pointers)
      const ancestors: ProcessInfo[] = []
      let currentPpid = target.ppid
      const visited = new Set<number>([pid])
      while (currentPpid > 0 && !visited.has(currentPpid)) {
        visited.add(currentPpid)
        const parent = allProcs.get(currentPpid)
        if (!parent) break
        ancestors.push(toProcessInfo(parent))
        currentPpid = parent.ppid
      }
      ancestors.reverse() // root first

      // Build direct children
      const children: ProcessInfo[] = []
      const childPids: number[] = []
      for (const [, proc] of allProcs) {
        if (proc.ppid === pid && proc.pid !== pid) {
          children.push(toProcessInfo(proc))
          childPids.push(proc.pid)
        }
      }

      // Build all descendants (recursive BFS)
      const descendants: ProcessInfo[] = []
      const queue = [...childPids]
      const descendantVisited = new Set<number>(childPids)
      while (queue.length > 0) {
        const currentPid = queue.shift()!
        const proc = allProcs.get(currentPid)
        if (proc) {
          descendants.push(toProcessInfo(proc))
          for (const [, child] of allProcs) {
            if (child.ppid === currentPid && !descendantVisited.has(child.pid)) {
              descendantVisited.add(child.pid)
              queue.push(child.pid)
            }
          }
        }
      }

      // Build siblings (same parent, excluding self)
      const siblings: ProcessInfo[] = []
      const siblingPids: number[] = []
      if (target.ppid > 0) {
        for (const [, proc] of allProcs) {
          if (proc.ppid === target.ppid && proc.pid !== pid) {
            siblings.push(toProcessInfo(proc))
            siblingPids.push(proc.pid)
          }
        }
      }

      // Get related ports (self + all descendants)
      const relatedPidSet = new Set([pid, ...childPids, ...descendants.map(d => d.pid)])
      const allPorts = await this.portScanner.scanAll()
      const relatedPorts: PortInfo[] = allPorts.filter(p => relatedPidSet.has(p.pid))

      // Get related windows
      const relatedWindows: WindowInfo[] = []
      if (this.getWindowsForPid) {
        for (const relPid of relatedPidSet) {
          relatedWindows.push(...this.getWindowsForPid(relPid))
        }
      }

      // Get ports bound to this specific process
      const selfPorts = allPorts.filter(p => p.pid === pid).map(p => p.port)

      // Build ProcessInfoExtended for self
      const cachedSelf = this.processes.get(pid)
      const existingSelf = cachedSelf?.startTimeReal === processStartedAt ? cachedSelf : undefined
      const selfExtended: ProcessInfoExtended = {
        pid: target.pid,
        name: target.name,
        command: existingSelf?.command || target.commandLine,
        port: existingSelf?.port,
        cpu: existingSelf?.cpu || 0,
        memory: existingSelf?.memory || target.memoryMB,
        status: existingSelf?.status || 'running',
        startTime: existingSelf?.startTime || (this.processFirstSeen.get(pid) || Date.now()),
        startTimeReal: processStartedAt,
        type: existingSelf?.type || this.inferType(target.name, target.commandLine),
        workingDir: existingSelf?.workingDir || this.extractWorkingDir(target.commandLine),
        projectId: existingSelf?.projectId,
        ppid: target.ppid,
        parentName: target.ppid > 0 ? allProcs.get(target.ppid)?.name : undefined,
        childPids,
        siblingPids,
        threadCount: target.threadCount,
        handleCount: target.handleCount,
        ports: selfPorts,
        relatedWindowHwnds: relatedWindows.filter(w => w.pid === pid).map(w => w.hwnd),
        ...this.processHistorySnapshot(pid, processStartedAt),
        commandLine: target.commandLine,
        userName: target.userName || undefined,
        priority: target.priority || undefined
      }

      const relationship: ProcessRelationship = {
        ancestors,
        self: selfExtended,
        children,
        descendants,
        siblings,
        relatedPorts,
        relatedWindows
      }

      // Port/window side providers run after the PowerShell snapshot; bind the
      // assembled result to the same live generation before publishing it.
      await this.verifyLiveProcessGeneration(targetRequest)

      // Cache the successful result
      this.relationshipCache.set(cacheKey, relationship)

      return { target: targetRequest, available: true, relationship }
    } catch (err) {
      if (this.isLiveProcessGenerationFailure(err)) {
        return unavailable('E_STALE', false, 'The process generation changed during relationship lookup.')
      }
      if (err instanceof PowerShellGatewayTimeoutError || (err instanceof Error && err.name === 'TimeoutError')) {
        return unavailable('E_TIMEOUT', true, 'The full relationship provider timed out.')
      }
      console.error('getFullRelationship failed:', err instanceof Error ? err.message : err)
      return unavailable('E_FAILED', true, err instanceof Error ? err.message : String(err))
    }
  }

  /**
   * Get deep detail for a single process (Layer 2 — on-demand).
   * Uses the packaged WMI query for exact targets, or the full PowerShell + CIM query.
   * C# 5 compatible syntax (no `out _`, no pattern matching).
   */
  async getProcessDeepDetail(
    pid: number,
    optionsOrPriority: ProcessProbeOptions | PowerShellQueuePriority = {}
  ): Promise<ProcessDeepDetail | null> {
    if (!Number.isInteger(pid) || pid <= 0) return null

    const sanitizedPid = Math.floor(pid)
    const options: ProcessProbeOptions = typeof optionsOrPriority === 'string'
      ? { priority: optionsOrPriority }
      : optionsOrPriority
    const identity = this.resolveProbeIdentity(sanitizedPid, options.processStartedAt)
    const previous = this.processDetailCache.peek(identity.key)

    if (!options.force) {
      const cached = this.processDetailCache.get(identity.key)
      if (cached) {
        return {
          ...cached,
          availability: { ...cached.availability, source: 'cache', triedAt: Date.now() }
        }
      }
      if (this.isProbeCoolingDown(this.processDetailRetryAfter, identity.key)) {
        return previous
          ? { ...previous, availability: { ...previous.availability, source: 'cache', triedAt: Date.now() } }
          : this.buildUnavailableDetail(sanitizedPid, identity.generation, 'snapshot')
      }
    }

    return this.consumeSharedProbe(
      this.processDetailInFlight,
      identity.key,
      options.signal,
      options.deadlineMs ?? PROCESS_DETAIL_DEADLINE_MS,
      async (signal) => {
        try {
          const psCmd = `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8;
$ErrorActionPreference = 'SilentlyContinue'
$result = @{}
$p = Get-Process -Id ${sanitizedPid} -ErrorAction SilentlyContinue
$w = Get-CimInstance Win32_Process -Filter "ProcessId=${sanitizedPid}" -ErrorAction SilentlyContinue
if ($p -and $w) {
$ownerResult = Invoke-CimMethod -InputObject $w -MethodName GetOwner -ErrorAction SilentlyContinue
  $result.pid = $w.ProcessId
  $result.name = $w.Name
  $result.executablePath = if ($p.Path) { $p.Path } else { $w.ExecutablePath }
  $result.commandLine = $w.CommandLine
  $result.startTime = if ($p.StartTime) { $p.StartTime.ToUniversalTime().ToString('o') } else { '' }
  $result.processStartedAt = if ($p.StartTime) { ([DateTimeOffset]$p.StartTime).ToUnixTimeMilliseconds() } else { $null }
  $result.cimProcessStartedAt = if ($w.CreationDate) { ([DateTimeOffset]$w.CreationDate).ToUnixTimeMilliseconds() } else { $null }
  $result.userName = if ($ownerResult -and $ownerResult.User) { $ownerResult.User } else { '' }
  $directProcessFieldRestricted = [string]::IsNullOrWhiteSpace([string]$ownerResult.User) -or [string]::IsNullOrWhiteSpace([string]$w.CommandLine) -or ([string]::IsNullOrWhiteSpace([string]$p.Path) -and [string]::IsNullOrWhiteSpace([string]$w.ExecutablePath))
  $services = @(if ($directProcessFieldRestricted) { Get-CimInstance Win32_Service -Filter "ProcessId=${sanitizedPid}" -ErrorAction SilentlyContinue })
  $result.services = @($services | ForEach-Object {
    @{
      name = [string]$_.Name
      displayName = [string]$_.DisplayName
      state = [string]$_.State
      startMode = [string]$_.StartMode
      pathName = [string]$_.PathName
      startName = [string]$_.StartName
    }
  })
  $result.threadCount = if ($p.Threads) { $p.Threads.Count } else { $null }
  $result.handleCount = if ($null -ne $p.HandleCount) { $p.HandleCount } else { $null }
  $result.memoryRSS = if ($null -ne $p.WorkingSet64) { $p.WorkingSet64 } else { $null }
  $result.memoryVMS = if ($null -ne $p.VirtualMemorySize64) { $p.VirtualMemorySize64 } else { $null }
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  $principal = New-Object Security.Principal.WindowsPrincipal($identity)
  $isElevated = $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  $result.requiresElevation = ((-not $isElevated) -and $directProcessFieldRestricted)
  $result.ioReadBytes = if ($null -ne $w.ReadTransferCount) { $w.ReadTransferCount } else { $null }
  $result.ioWriteBytes = if ($null -ne $w.WriteTransferCount) { $w.WriteTransferCount } else { $null }
} else {
  $result.pid = ${sanitizedPid}
  $result.notFound = $true
}
$result | ConvertTo-Json -Depth 3 -Compress`

          const queryOptions = {
            label: 'process-deep-detail',
            maxBuffer: 5 * 1024 * 1024,
            priority: options.priority ?? 'interactive' as const,
            signal,
            timeoutMs: Math.min(8_000, options.deadlineMs ?? PROCESS_DETAIL_DEADLINE_MS)
          }
          const execution = await this.withWindowsCimSlot(signal, async () => {
            const nativeOrFallback = this.powerShellGateway.tryExecutePackagedProcessDeepDetail(
              { pid: sanitizedPid, startedAt: options.processStartedAt },
              psCmd,
              {
                ...queryOptions,
                assertCurrent: () => this.assertProbeGeneration(sanitizedPid, identity.generation),
                parseNative: stdout => {
                  let info: unknown
                  try {
                    info = JSON.parse(stdout.trim())
                  } catch {
                    throw new Error('Malformed native process detail response')
                  }
                  const row = nativeDeepDetailSchema.safeParse(info)
                  if (!row.success) return null
                  if (row.data.pid !== sanitizedPid || Date.parse(row.data.startTime) !== row.data.processStartedAt) {
                    throw new Error('Invalid native process detail identity')
                  }
                  return row.data
                }
              }
            )
            if (nativeOrFallback) return nativeOrFallback
            return { source: 'powershell' as const, stdout: await this.executePowerShell(psCmd, queryOptions) }
          })
          signal.throwIfAborted()
          this.assertProbeGeneration(sanitizedPid, identity.generation)

          let info: Record<string, unknown>
          try {
            info = execution.source === 'native' ? execution.info : JSON.parse(execution.stdout.trim())
          } catch {
            throw new Error('Malformed process detail response')
          }
          if (info.notFound === true) {
            throw new ProcessGenerationMismatchError(
              sanitizedPid,
              identity.generation,
              this.getProcessGeneration(sanitizedPid)
            )
          }

          const missing = new Set<string>()
          const readNumber = (field: string): number => {
            const value = info[field]
            if (typeof value !== 'number' || !Number.isFinite(value)) {
              missing.add(field)
              return 0
            }
            return value
          }
          const readPositiveNumber = (field: string): number => {
            const value = readNumber(field)
            if (value <= 0) missing.add(field)
            return value > 0 ? value : 0
          }
          const readString = (field: string): string => {
            const value = info[field]
            if (typeof value !== 'string' || value.length === 0) {
              missing.add(field)
              return ''
            }
            return value
          }
          const processName = readString('name')
          const cmdLine = readString('commandLine')
          const startTime = readString('startTime')
          const rawProcessStartedAt = info.processStartedAt
          const rawCimProcessStartedAt = info.cimProcessStartedAt
          const cimProcessStartedAt = typeof rawCimProcessStartedAt === 'number' && Number.isSafeInteger(rawCimProcessStartedAt) && rawCimProcessStartedAt > 0
            ? rawCimProcessStartedAt
            : undefined
          const processStartedAt = typeof rawProcessStartedAt === 'number' && Number.isSafeInteger(rawProcessStartedAt) && rawProcessStartedAt > 0
            ? rawProcessStartedAt
            : cimProcessStartedAt ?? Date.parse(startTime)
          if (!Number.isSafeInteger(processStartedAt) || processStartedAt <= 0) {
            throw new ProcessGenerationMismatchError(sanitizedPid, identity.generation, undefined)
          }
          if (identity.generation !== undefined && processStartedAt !== identity.generation) {
            throw new ProcessGenerationMismatchError(sanitizedPid, identity.generation, processStartedAt)
          }
          if (cimProcessStartedAt !== processStartedAt) {
            throw new ProcessGenerationMismatchError(sanitizedPid, processStartedAt, cimProcessStartedAt)
          }
          const executablePath = readString('executablePath')
          const workingDirectory = readString('workingDirectory')
          const userName = readString('userName')
          const memoryRSS = Math.round(readPositiveNumber('memoryRSS') / 1024 / 1024)
          const memoryVMS = Math.round(readPositiveNumber('memoryVMS') / 1024 / 1024)
          const threadCount = readNumber('threadCount')
          const handleCount = readNumber('handleCount')
          const ioReadBytes = readNumber('ioReadBytes')
          const ioWriteBytes = readNumber('ioWriteBytes')
          const services: NonNullable<ProcessDeepDetail['services']> = Array.isArray(info.services)
            ? info.services.flatMap(service => {
                if (!service || typeof service !== 'object') return []
                const record = service as Record<string, unknown>
                if (typeof record.name !== 'string' || record.name.length === 0) return []
                return [{
                  name: record.name,
                  displayName: typeof record.displayName === 'string' ? record.displayName : '',
                  state: typeof record.state === 'string' ? record.state : '',
                  startMode: typeof record.startMode === 'string' ? record.startMode : '',
                  pathName: typeof record.pathName === 'string' ? record.pathName : '',
                  startName: typeof record.startName === 'string' ? record.startName : ''
                }]
              })
            : []
          const inventoryProcess = this.inventoryProcesses.get(sanitizedPid)
          const displayProcess = this.processes.get(sanitizedPid)
          const currentProcess = inventoryProcess?.startTimeReal === processStartedAt
            ? inventoryProcess
            : displayProcess?.startTimeReal === processStartedAt ? displayProcess : undefined
          const cpuSampled = currentProcess !== undefined && this.cpuSampledGenerations.has(
            this.processHistoryKey({ pid: sanitizedPid, processStartedAt })
          )
          const cpuPercent = cpuSampled ? currentProcess.cpu : undefined
          if (typeof cpuPercent !== 'number' || !Number.isFinite(cpuPercent)) missing.add('cpuPercent')
          const exactInventoryAvailable = this.inventoryInitialized
            && inventoryProcess?.startTimeReal === processStartedAt
          const treeData = exactInventoryAvailable
            ? this.buildTreeForDetail(sanitizedPid)
            : { ancestors: [], children: [] }
          if (!exactInventoryAvailable) {
            missing.add('ancestorChain')
            missing.add('children')
          }
          const relatedProcesses = exactInventoryAvailable ? this.getRelatedProcesses(sanitizedPid) : []
          this.assertProbeGeneration(sanitizedPid, identity.generation)

          const requiresElevation = Boolean(info.requiresElevation)
          const detail: ProcessDeepDetail = {
            pid: sanitizedPid,
            processStartedAt,
            availability: {
              state: missing.size === 0 ? 'available' : 'partial',
              source: execution.source,
              unavailableFields: [
                ...missing,
                'networkConnections',
                'loadedModules',
                'environmentVariables'
              ],
              triedAt: Date.now(),
              unavailableReason: requiresElevation ? 'permission-denied' : undefined,
              retryable: requiresElevation
            },
            name: processName || currentProcess?.name || '',
            executablePath,
            commandLine: cmdLine,
            services,
            workingDirectory,
            scriptPath: this.resolveScriptPath(processName, cmdLine),
            startTime,
            userName,
            cpuPercent: cpuPercent ?? 0,
            cpuHistory: this.processHistorySnapshot(sanitizedPid, processStartedAt).cpuHistory,
            memoryRSS,
            memoryVMS,
            threadCount,
            handleCount,
            ioReadBytes,
            ioWriteBytes,
            networkConnections: [],
            loadedModules: [],
            environmentVariables: {},
            ancestorChain: treeData.ancestors,
            children: treeData.children,
            relatedProcesses,
            requiresElevation
          }

          this.processDetailRetryAfter.delete(identity.key)
          this.processDetailCache.set(identity.key, detail)
          return detail
        } catch (error) {
          if (signal.aborted && signal.reason instanceof Error && signal.reason.name === 'AbortError') throw signal.reason
          if (error instanceof NativeProcessDeepDetailStaleError) {
            throw new ProcessGenerationMismatchError(sanitizedPid, identity.generation, error.actual)
          }
          if (error instanceof ProcessGenerationMismatchError) throw error
          const unavailableReason = classifyProcessProbeFailure(error, signal)
          if (unavailableReason !== 'cancelled') this.startProbeCooldown(this.processDetailRetryAfter, identity.key)
          if (previous) {
            const fallback: ProcessDeepDetail = {
              ...previous,
              availability: {
                ...previous.availability,
                state: previous.availability.state === 'unavailable' ? 'unavailable' : 'partial',
                source: 'cache',
                triedAt: Date.now(),
                unavailableReason,
                retryable: unavailableReason !== 'cancelled'
              },
              requiresElevation: previous.requiresElevation || unavailableReason === 'permission-denied'
            }
            if (unavailableReason !== 'cancelled') this.processDetailCache.set(identity.key, fallback)
            return fallback
          }
          if (unavailableReason !== 'timeout' && unavailableReason !== 'cancelled') {
            console.error('getProcessDeepDetail failed:', error instanceof Error ? error.message : error)
          }
          return this.buildUnavailableDetail(sanitizedPid, identity.generation, 'snapshot', unavailableReason)
        }
      }
    )
  }

  /**
   * Get network connections for a specific process.
   */
  async getProcessConnections(pid: number, options: ProcessProbeOptions = {}): Promise<ProcessConnectionsResult> {
    const sanitizedPid = Math.floor(pid)
    if (!Number.isInteger(pid) || pid <= 0) {
      return {
        pid: sanitizedPid,
        connections: [],
        available: false,
        source: 'powershell',
        triedAt: Date.now(),
        unavailableReason: 'provider-error'
      }
    }

    const identity = this.resolveProbeIdentity(sanitizedPid, options.processStartedAt)
    const exactTarget = identity.generation === undefined
      ? null
      : { pid: sanitizedPid, processStartedAt: identity.generation }
    const previous = this.processConnectionsCache.peek(identity.key)
    if (!options.force) {
      const cached = this.processConnectionsCache.get(identity.key)
      if (cached) return this.useVerifiedProbeCache(exactTarget, cached)
      if (this.isProbeCoolingDown(this.processConnectionsRetryAfter, identity.key)) {
        return previous
          ? this.useVerifiedProbeCache(exactTarget, previous)
          : {
              pid: sanitizedPid,
              processStartedAt: identity.generation,
              connections: [],
              available: false,
              source: 'powershell',
              triedAt: Date.now(),
              unavailableReason: 'provider-error'
            }
      }
    }

    return this.consumeSharedProbe(
      this.processConnectionsInFlight,
      identity.key,
      options.signal,
      options.deadlineMs ?? PROCESS_CONNECTIONS_DEADLINE_MS,
      async (signal) => {
        try {
          const psCmd = `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8;
$ErrorActionPreference = 'Stop'
${exactTarget ? this.processGenerationGuardScript(exactTarget) : ''}
$result = @{ providerOk = $false; connections = @() }
try {
  # Query NetTCPIP's underlying classes without loading its cmdlet module.
  $filter = 'OwningProcess = ${sanitizedPid}'
  $tcpStateNames = @{
    1 = 'Closed'; 2 = 'Listen'; 3 = 'SynSent'; 4 = 'SynReceived'; 5 = 'Established'
    6 = 'FinWait1'; 7 = 'FinWait2'; 8 = 'CloseWait'; 9 = 'Closing'; 10 = 'LastAck'
    11 = 'TimeWait'; 12 = 'DeleteTCB'; 100 = 'Bound'
  }
  $conns = @()
  $tcp = @(Get-CimInstance -Namespace root/StandardCimv2 -ClassName MSFT_NetTCPConnection -Filter $filter -Property LocalAddress,LocalPort,RemoteAddress,RemotePort,State -ErrorAction Stop)
  foreach ($c in $tcp) {
    $state = $tcpStateNames[[int]$c.State]
    $conns += @{
      protocol = 'TCP'
      localAddress = $c.LocalAddress
      localPort = $c.LocalPort
      remoteAddress = $c.RemoteAddress
      remotePort = $c.RemotePort
      state = if ($state) { $state } else { $c.State.ToString() }
    }
  }
  $udp = @(Get-CimInstance -Namespace root/StandardCimv2 -ClassName MSFT_NetUDPEndpoint -Filter $filter -Property LocalAddress,LocalPort -ErrorAction Stop)
  foreach ($u in $udp) {
    $conns += @{
      protocol = 'UDP'
      localAddress = $u.LocalAddress
      localPort = $u.LocalPort
      remoteAddress = '*'
      remotePort = 0
      state = 'LISTENING'
    }
  }
  $result.connections = @($conns)
  $result.providerOk = $true
} catch {}
${exactTarget ? this.processGenerationRecheckScript(exactTarget) : ''}
$result | ConvertTo-Json -Depth 3 -Compress`

          const stdout = await this.withWindowsCimSlot(signal, () => this.executePowerShell(psCmd, {
            label: 'process-connections',
            maxBuffer: 2 * 1024 * 1024,
            signal,
            timeoutMs: Math.min(7_000, options.deadlineMs ?? PROCESS_CONNECTIONS_DEADLINE_MS)
          }))
          signal.throwIfAborted()
          this.assertProbeGeneration(sanitizedPid, identity.generation)

          const trimmed = stdout.trim()
          if (!trimmed) throw new Error('Empty process connections response')
          const parsed = JSON.parse(trimmed) as { providerOk?: boolean; connections?: unknown[] }
          if (parsed.providerOk !== true || !Array.isArray(parsed.connections)) {
            throw new Error('Process connection provider unavailable')
          }
          const items = parsed.connections
          const connections = items
            .filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null)
            .map(item => ({
              protocol: String(item.protocol || 'TCP') as 'TCP' | 'UDP',
              localAddress: String(item.localAddress || ''),
              localPort: Number(item.localPort || 0),
              remoteAddress: String(item.remoteAddress || ''),
              remotePort: Number(item.remotePort || 0),
              state: String(item.state || 'UNKNOWN')
            }))

          const result: ProcessConnectionsResult = {
            pid: sanitizedPid,
            processStartedAt: identity.generation,
            connections,
            available: true,
            source: 'powershell',
            triedAt: Date.now()
          }
          this.processConnectionsRetryAfter.delete(identity.key)
          this.processConnectionsCache.set(identity.key, result)
          return result
        } catch (error) {
          if (signal.aborted && signal.reason instanceof Error && signal.reason.name === 'AbortError') {
            throw signal.reason
          }
          if (exactTarget) this.rethrowLiveProcessGenerationFailure(error, exactTarget)
          if (error instanceof ProcessGenerationMismatchError) throw error
          this.startProbeCooldown(this.processConnectionsRetryAfter, identity.key)
          if (previous) return this.useVerifiedProbeCache(exactTarget, previous)
          const timedOut = error instanceof PowerShellGatewayTimeoutError
            || (error instanceof Error && error.name === 'TimeoutError')
            || (signal.aborted && signal.reason instanceof Error && signal.reason.name === 'TimeoutError')
          if (!timedOut && !(error instanceof Error && error.name === 'AbortError')) {
            console.error('getProcessConnections failed:', error instanceof Error ? error.message : error)
          }
          return {
            pid: sanitizedPid,
            processStartedAt: identity.generation,
            connections: [],
            available: false,
            source: 'powershell',
            triedAt: Date.now(),
            unavailableReason: timedOut ? 'timeout' : 'provider-error'
          }
        }
      }
    )
  }

  /**
   * Get environment variables for a process.
   * Note: May require elevation for some processes.
   */
  async getProcessEnvironment(pid: number, options: ProcessProbeOptions = {}): Promise<ProcessEnvironmentResult> {
    const sanitizedPid = Math.floor(pid)
    const unavailable = (processStartedAt?: number): ProcessEnvironmentResult => ({
      pid: sanitizedPid,
      processStartedAt,
      variables: {},
      available: false,
      requiresElevation: false,
      source: 'snapshot',
      triedAt: Date.now(),
      unavailableReason: 'provider-unsupported',
      retryable: false,
      recommendation: 'inspect-launch-configuration'
    })
    if (!Number.isInteger(pid) || pid <= 0) return unavailable()
    if (options.signal?.aborted) throw processProbeAbortError()

    const identity = this.resolveProbeIdentity(sanitizedPid, options.processStartedAt)
    return unavailable(identity.generation)
  }

  /**
   * Get loaded modules/DLLs for a process.
   * Returns a list of module names, paths, and sizes.
   * May require elevation for some processes.
   */
  async getLoadedModules(pid: number, options: ProcessProbeOptions = {}): Promise<ProcessModulesResult> {
    const sanitizedPid = Math.floor(pid)
    const unavailable = (
      processStartedAt?: number,
      unavailableReason: ProcessModulesResult['unavailableReason'] = 'provider-error',
      requiresElevation = false
    ): ProcessModulesResult => ({
      pid: sanitizedPid,
      processStartedAt,
      modules: [],
      available: false,
      requiresElevation,
      source: 'powershell',
      triedAt: Date.now(),
      unavailableReason
    })
    if (!Number.isInteger(pid) || pid <= 0) return unavailable()

    const identity = this.resolveProbeIdentity(sanitizedPid, options.processStartedAt)
    const exactTarget = identity.generation === undefined
      ? null
      : { pid: sanitizedPid, processStartedAt: identity.generation }
    const previous = this.processModulesCache.peek(identity.key)
    if (!options.force) {
      const cached = this.processModulesCache.get(identity.key)
      if (cached) return this.useVerifiedProbeCache(exactTarget, cached)
      if (this.isProbeCoolingDown(this.processModulesRetryAfter, identity.key)) {
        return previous ? this.useVerifiedProbeCache(exactTarget, previous) : unavailable(identity.generation)
      }
    }

    return this.consumeSharedProbe(
      this.processModulesInFlight,
      identity.key,
      options.signal,
      options.deadlineMs ?? PROCESS_MODULES_DEADLINE_MS,
      async (signal) => {
        try {
      const psCmd = `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8;
$ErrorActionPreference = 'Stop'
${exactTarget ? this.processGenerationGuardScript(exactTarget) : ''}
$result = @{ providerOk = $false; requiresElevation = $false; modules = @() }
try {
  $p = Get-Process -Id ${sanitizedPid} -ErrorAction Stop
  $mods = @($p.Modules)
  foreach ($m in $mods) {
    $result.modules += @{
      name = if ($m.ModuleName) { $m.ModuleName } else { '' }
      path = if ($m.FileName) { $m.FileName } else { '' }
      sizeKB = if ($m.ModuleMemorySize) { [math]::Round($m.ModuleMemorySize / 1024, 1) } else { 0 }
    }
  }
  $result.providerOk = $true
} catch {
  $errorText = "$($_.Exception.GetType().FullName):$($_.Exception.Message)"
  $result.requiresElevation = $errorText -match 'UnauthorizedAccess|Access is denied|拒绝访问'
}
${exactTarget ? this.processGenerationRecheckScript(exactTarget) : ''}
$result | ConvertTo-Json -Depth 3 -Compress`

          const stdout = await this.withWindowsCimSlot(signal, () => this.executePowerShell(psCmd, {
            label: 'process-modules',
            maxBuffer: 5 * 1024 * 1024,
            signal,
            timeoutMs: Math.min(9_000, options.deadlineMs ?? PROCESS_MODULES_DEADLINE_MS)
          }))
          signal.throwIfAborted()
          this.assertProbeGeneration(sanitizedPid, identity.generation)

          const trimmed = stdout.trim()
          if (!trimmed) throw new Error('Empty process modules response')

          const parsed = JSON.parse(trimmed) as { providerOk?: boolean; modules?: Array<Record<string, unknown>>; requiresElevation?: boolean }
          if (parsed.providerOk !== true) {
            this.startProbeCooldown(this.processModulesRetryAfter, identity.key)
            return unavailable(identity.generation, 'provider-error', parsed.requiresElevation === true)
          }
          const result: ProcessModulesResult = {
            pid: sanitizedPid,
            processStartedAt: identity.generation,
            modules: (parsed.modules || []).map(m => ({
              name: String(m.name || ''),
              path: String(m.path || ''),
              sizeKB: Number(m.sizeKB || 0),
            })),
            available: true,
            requiresElevation: Boolean(parsed.requiresElevation),
            source: 'powershell',
            triedAt: Date.now()
          }
          this.processModulesRetryAfter.delete(identity.key)
          this.processModulesCache.set(identity.key, result)
          return result
        } catch (error) {
          if (signal.aborted && signal.reason instanceof Error && signal.reason.name === 'AbortError') {
            throw signal.reason
          }
          if (exactTarget) this.rethrowLiveProcessGenerationFailure(error, exactTarget)
          if (error instanceof ProcessGenerationMismatchError) throw error
          this.startProbeCooldown(this.processModulesRetryAfter, identity.key)
          if (previous) return this.useVerifiedProbeCache(exactTarget, previous)
          const timedOut = error instanceof PowerShellGatewayTimeoutError
            || (error instanceof Error && error.name === 'TimeoutError')
            || (signal.aborted && signal.reason instanceof Error && signal.reason.name === 'TimeoutError')
          if (!timedOut && !(error instanceof Error && error.name === 'AbortError')) {
            console.error('getLoadedModules failed:', error instanceof Error ? error.message : error)
          }
          return unavailable(identity.generation, timedOut ? 'timeout' : 'provider-error')
        }
      }
    )
  }

  /**
   * Kill an entire process tree using tree-kill.
   */
  async killProcessTree(pid: number): Promise<boolean> {
    if (!Number.isInteger(pid) || pid <= 0) return false

    const proc = this.processes.get(pid)
    if (proc && isProtectedProcess(proc.name)) {
      console.warn(`Refused to kill protected process tree: ${proc.name} (PID ${pid})`)
      return false
    }

    return new Promise((resolve) => {
      kill(pid, 'SIGKILL', (err) => {
        if (err) {
          console.error('killProcessTree failed:', err)
          resolve(false)
        } else {
          this.processes.delete(pid)
          const processStartedAt = proc?.startTimeReal
          if (Number.isSafeInteger(processStartedAt) && Number(processStartedAt) > 0) {
            const historyKey = this.processHistoryKey({ pid, processStartedAt: Number(processStartedAt) })
            this.cpuHistoryMap.delete(historyKey)
            this.memoryHistoryMap.delete(historyKey)
            this.processHistoryRevisionMap.delete(historyKey)
          }
          resolve(true)
        }
      })
    })
  }

  /**
   * Set process priority via PowerShell. C# 5 compatible.
   */
  async setProcessPriority(target: ExactProcessTarget, priority: ProcessPriority): Promise<boolean> {
    const { pid, processStartedAt } = target
    if (!Number.isInteger(pid) || pid <= 0 || !Number.isSafeInteger(processStartedAt) || processStartedAt <= 0) return false

    const validPriorities: Record<ProcessPriority, string> = {
      'Idle': 'Idle',
      'BelowNormal': 'BelowNormal',
      'Normal': 'Normal',
      'AboveNormal': 'AboveNormal',
      'High': 'High',
      'RealTime': 'RealTime',
    }

    const psPriority = validPriorities[priority]
    if (!psPriority) return false

    try {
      const sanitizedPid = Math.floor(pid)
      const psCmd = `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8;
$ErrorActionPreference = 'Stop'
$p = [System.Diagnostics.Process]::GetProcessById(${sanitizedPid})
$processHandle = $p.SafeHandle
if($processHandle.IsInvalid -or $processHandle.IsClosed) {
  throw "PROCESS_GENERATION_MISSING pid=${sanitizedPid}"
}
$actualStartedAt = ([DateTimeOffset]$p.StartTime).ToUnixTimeMilliseconds()
if($actualStartedAt -ne [Int64]${processStartedAt}) {
  throw "PROCESS_GENERATION_MISMATCH expected=${processStartedAt} actual=$actualStartedAt"
}
$p.PriorityClass = [System.Diagnostics.ProcessPriorityClass]::${psPriority}
Write-Output 'OK'`

      const stdout = await this.executePowerShell(psCmd, {
        label: 'set-process-priority',
        maxBuffer: 1024 * 1024,
        timeoutMs: 10000
      })

      return stdout.trim() === 'OK'
    } catch (err) {
      this.rethrowLiveProcessGenerationFailure(err, target)
      console.error('setProcessPriority failed:', getPowerShellFailureText(err))
      return false
    }
  }

  /**
   * Build ancestor/children tree for the detail view.
   */
  private buildTreeForDetail(pid: number): { ancestors: LegacyProcessTreeNode[]; children: LegacyProcessTreeNode[] } {
    const processMap = this.inventoryProcesses.size > 0 ? this.inventoryProcesses : this.processes
    const ancestors: LegacyProcessTreeNode[] = []
    const target = processMap.get(pid)
    if (target) {
      let parentPid = target.ppid ?? 0
      const visited = new Set<number>([pid])
      while (parentPid > 0 && !visited.has(parentPid)) {
        visited.add(parentPid)
        const parent = processMap.get(parentPid)
        if (!parent) break
        ancestors.unshift({
          pid: parent.pid,
          name: parent.name,
          cpuPercent: parent.cpu,
          memoryMB: parent.memory
        })
        parentPid = parent.ppid ?? 0
      }
    }

    const collectChildren = (parentPid: number, depth: number, visited: Set<number>): LegacyProcessTreeNode[] => {
      if (depth > 5) return []
      const children: LegacyProcessTreeNode[] = []
      for (const process of processMap.values()) {
        if (process.ppid !== parentPid || process.pid === parentPid || visited.has(process.pid)) continue
        const nextVisited = new Set(visited)
        nextVisited.add(process.pid)
        children.push({
          pid: process.pid,
          name: process.name,
          cpuPercent: process.cpu,
          memoryMB: process.memory,
          children: collectChildren(process.pid, depth + 1, nextVisited)
        })
      }
      return children
    }

    return { ancestors, children: collectChildren(pid, 0, new Set([pid])) }
  }

  /**
   * Get processes related via shared ports.
   */
  private getRelatedProcesses(pid: number): RelatedProcessInfo[] {
    const targetPorts = this.latestPortSnapshot.filter(port => port.pid === pid).map(port => port.port)
    if (targetPorts.length === 0) return []

    const related: RelatedProcessInfo[] = []
    const seen = new Set<number>()
    for (const portEntry of this.latestPortSnapshot) {
      if (portEntry.pid === pid || !targetPorts.includes(portEntry.port) || seen.has(portEntry.pid)) continue
      seen.add(portEntry.pid)
      const process = this.processes.get(portEntry.pid) ?? this.inventoryProcesses.get(portEntry.pid)
      related.push({
        pid: portEntry.pid,
        name: process?.name || portEntry.processName || 'unknown',
        relation: 'shared_port',
        detail: `共享端口 :${portEntry.port}`
      })
    }
    return related
  }

  /**
   * Resolve script path for interpreter processes.
   */
  private resolveScriptPath(name: string, commandLine: string): string | null {
    const lowerName = name.toLowerCase()

    const interpreters: Array<{ match: string; pattern: RegExp }> = [
      { match: 'node', pattern: /node(?:\.exe)?\s+(.+?)(?:\s+--|$)/ },
      { match: 'python', pattern: /python(?:\d)?(?:\.exe)?\s+(?:-m\s+)?(.+?)(?:\s+--|$)/ },
      { match: 'java', pattern: /java(?:\.exe)?.*?(?:-jar\s+)?(\S+\.jar)/ },
      { match: 'ruby', pattern: /ruby(?:\.exe)?\s+(.+?)(?:\s+--|$)/ },
    ]

    for (const { match, pattern } of interpreters) {
      if (lowerName.includes(match)) {
        const result = commandLine.match(pattern)
        if (result && result[1]) return result[1].trim()
      }
    }

    return null
  }

  groupByProject(projects: Project[]): ProcessGroup[] {
    const groups: ProcessGroup[] = []
    const processArray = Array.from(this.processes.values())
    const assigned = new Set<number>()

    for (const project of projects) {
      const projectProcesses = processArray.filter(p => {
        if (assigned.has(p.pid)) return false
        if (!p.workingDir) return false

        const normalizedWorkingDir = p.workingDir.toLowerCase().replace(/\\/g, '/')
        const normalizedProjectPath = project.path.toLowerCase().replace(/\\/g, '/')

        return normalizedWorkingDir.startsWith(normalizedProjectPath)
      })

      if (projectProcesses.length > 0) {
        projectProcesses.forEach(p => {
          p.projectId = project.id
          assigned.add(p.pid)
        })

        groups.push({
          projectId: project.id,
          projectName: project.name,
          processes: projectProcesses,
          totalCpu: projectProcesses.reduce((sum, p) => sum + p.cpu, 0),
          totalMemory: projectProcesses.reduce((sum, p) => sum + p.memory, 0)
        })
      }
    }

    // Ungrouped processes
    const ungrouped = processArray.filter(p => !assigned.has(p.pid))
    if (ungrouped.length > 0) {
      groups.push({
        projectId: '__ungrouped__',
        projectName: 'Ungrouped',
        processes: ungrouped,
        totalCpu: ungrouped.reduce((sum, p) => sum + p.cpu, 0),
        totalMemory: ungrouped.reduce((sum, p) => sum + p.memory, 0)
      })
    }

    return groups
  }

  private async getRawProcesses(observe?: LookupDiagnosticObserver): Promise<RawProcessInfo[]> {
    return (await this.readRawProcessEvidence(observe)).processes
  }

  private async readRawProcessEvidence(observe?: LookupDiagnosticObserver): Promise<RawProcessRead> {
    if (this.disposed) return { processes: [] }
    const cachedRawProcesses = this.getCachedRawProcesses()
    if (cachedRawProcesses) {
      observe?.({ stage: 'raw-cache' })
      return { processes: cachedRawProcesses, source: this.rawProcessSnapshotCache?.source }
    }

    const joined = this.rawProcessEnumerationInFlight !== null
    const trace = this.rawLookupDiagnostic ?? (SELF_LOOKUP_DIAGNOSTICS ? { id: ++rawLookupDiagnosticId, observers: new Set<LookupDiagnosticObserver>() } : null)
    this.rawLookupDiagnostic = trace
    if (trace && observe) { trace.observers.add(observe); publishRawLookupDiagnostic(trace, joined ? 'raw-join' : 'raw-new', observe) }
    const scan = this.rawProcessEnumerationInFlight ?? this.collectRawProcesses(trace).then(processes => {
      const evidence = this.lastRawProcessEnumeration
      const source = evidence?.source === 'cache' ? evidence.cachedSource : evidence?.source
      return { processes, source }
    })
    if (!this.rawProcessEnumerationInFlight) this.rawProcessEnumerationInFlight = scan

    try {
      const { processes, source } = await scan
      return this.disposed ? { processes: [] } : { processes: this.cloneRawProcesses(processes), source }
    } finally {
      if (trace && observe) trace.observers.delete(observe)
      if (this.rawProcessEnumerationInFlight === scan) {
        this.rawProcessEnumerationInFlight = null
        if (this.rawLookupDiagnostic === trace) this.rawLookupDiagnostic = null
      }
    }
  }

  private async collectRawProcesses(trace: RawLookupDiagnostic | null = null): Promise<RawProcessInfo[]> {
    if (this.disposed) return []
    if (performance.now() < this.cimRetryAfterMonotonic) {
      return this.getRawProcessesFromFallback('cim-retry-cooldown', trace)
    }

    try {
      // A single Win32_Process query returns KernelModeTime + UserModeTime (100-nanosecond units)
      // alongside process info, eliminating the need for a second Get-Process call.
      // On some Windows boxes CIM can stall or time out, so we fall back to another real OS source and
      // keep scanning. Get-Process stays ahead of tasklist because tasklist can also stall on hosts with
      // unusually large process tables; both fallbacks remain bounded.
      // source: 02-spec §5.3 — deep row fields (ThreadCount/HandleCount/Priority + real CreationDate)
      // are added to the Select so they ride along the single batch query (no per-PID spawn). Owner is
      // resolved in a separate batched GetOwner pass (getOwnerMap) only when deep fields are enabled.
      // CreationDate is projected as an invariant ISO-8601 UTC string (.ToUniversalTime().ToString('o'))
      // rather than the bare CIM DateTime: ConvertTo-Csv serializes a CIM DateTime using the host's
      // current culture (e.g. en-US '6/2/2026 3:30:00 PM' or de-DE '02.06.2026 15:30:00'), which is NOT
      // the DMTF form and which Date.parse() either rejects (NaN) or worse misreads day/month on dd.MM
      // hosts. Emitting ISO('o') makes startTimeReal locale-invariant (COMPATIBILITY-FIRST), mirroring the
      // deep-detail path's existing $p.StartTime.ToString('o') convention. source: 02-spec §3.1/§7.
      // Request only the columns we serialize; the scanner runs even when the window is hidden.
      const columns = 'ProcessId,ParentProcessId,Name,CommandLine,WorkingSetSize,KernelModeTime,UserModeTime,ThreadCount,HandleCount,Priority'
      const psCmd = `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Get-CimInstance Win32_Process -Property ${columns},CreationDate -OperationTimeoutSec 3 -ErrorAction Stop | Select-Object ${columns},@{N='CreationDate';E={ if ($_.CreationDate) { $_.CreationDate.ToUniversalTime().ToString('o') } else { '' } }} | ConvertTo-Csv -NoTypeInformation`
      const release = process.platform === 'win32'
        ? windowsCimProbeLane.tryAcquire() ?? await windowsCimProbeLane.acquire()
        : undefined
      let stdout: string
      try {
        if (this.disposed) return []
        stdout = await this.executePowerShell(psCmd, {
          label: 'get-raw-processes',
          diagnostic: rawLookupProviderDiagnostic(trace, 'cim'),
          packagedProcessInventory: true,
          maxBuffer: 10 * 1024 * 1024,
          timeoutMs: 5000
        })
      } finally {
        release?.()
      }
      if (this.disposed) return []
      const parsed = this.parseCimProcessCsv(stdout)
      if (parsed.length === 0) throw new Error('CIM returned no processes')
      this.cimRetryAfterMonotonic = 0
      this.cimFailureCount = 0
      this.rememberRawProcesses(parsed, 'cim')
      return parsed
    } catch (err) {
      if (this.disposed) return []
      const errorMessage = err instanceof Error ? err.message : String(err)
      const cimFailureKind = err instanceof PowerShellGatewayTimeoutError ? 'cim-timeout' : 'cim-failed'
      const failureLabel = err instanceof PowerShellGatewayTimeoutError ? 'timed out' : 'failed'
      console.warn(`Process enumeration via CIM ${failureLabel}, falling back to Get-Process:`, errorMessage)
      this.cimFailureCount += 1
      const retryDelay = Math.min(
        CIM_RETRY_COOLDOWN_MS * 2 ** (this.cimFailureCount - 1),
        CIM_MAX_RETRY_COOLDOWN_MS
      )
      this.cimRetryAfterMonotonic = performance.now() + retryDelay
      return this.getRawProcessesFromFallback(`${cimFailureKind}: ${errorMessage}`, trace)
    }
  }

  private async getRawProcessesFromFallback(fallbackReason: string, trace: RawLookupDiagnostic | null = null): Promise<RawProcessInfo[]> {
    if (this.disposed) return []
    try {
      // CIM is already known to be degraded on this path. Do not immediately call it again for
      // interpreter enrichment; use the executable path as the honest fallback command identity.
      const fallbackCmd = `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Get-Process -ErrorAction Stop | Select-Object Id,ProcessName,Path,WorkingSet64,CPU,@{N='CommandLine';E={ if ($_.Path) { $_.Path } else { $_.ProcessName } }},@{N='StartTime';E={ try { $_.StartTime.ToUniversalTime().ToString('o') } catch { '' } }} | ConvertTo-Csv -NoTypeInformation`
      const stdout = await this.executePowerShell(fallbackCmd, {
        label: 'get-raw-processes-fallback',
        diagnostic: rawLookupProviderDiagnostic(trace, 'get-process'),
        maxBuffer: 10 * 1024 * 1024,
        timeoutMs: 5000
      })
      if (this.disposed) return []
      const parsed = this.parseFallbackProcessCsv(stdout)
      if (parsed.length === 0) throw new Error('Get-Process returned no processes')
      this.rememberRawProcesses(parsed, 'get-process', fallbackReason)
      return parsed
    } catch (fallbackErr) {
      const fallbackMessage = fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr)
      console.error('Process enumeration via Get-Process failed, falling back to tasklist:', fallbackMessage)
      return this.getRawProcessesFromTasklist(`get-process-failed-after-${fallbackReason}: ${fallbackMessage}`, trace)
    }
  }

  private async getRawProcessesFromTasklist(fallbackReason?: string, trace: RawLookupDiagnostic | null = null): Promise<RawProcessInfo[]> {
    if (this.disposed) return []
    try {
      const tasklistDiagnostic = rawLookupProviderDiagnostic(trace, 'tasklist')
      const tasklistStarted = performance.now()
      tasklistDiagnostic?.({ phase: 'started', elapsedMs: 0, queueMs: 0 })
      let stdout: string
      try {
        stdout = await this.executeTasklistCsv()
        tasklistDiagnostic?.({ phase: 'resolved', elapsedMs: performance.now() - tasklistStarted, queueMs: 0 })
      } catch (error) {
        tasklistDiagnostic?.({ phase: 'rejected', elapsedMs: performance.now() - tasklistStarted, queueMs: 0 })
        throw error
      }
      if (this.disposed) return []
      const parsed = this.parseTasklistProcessCsv(stdout)
      if (parsed.length === 0) throw new Error('tasklist returned no processes')
      this.rememberRawProcesses(parsed, 'tasklist', fallbackReason)
      return parsed
    } catch (tasklistErr) {
      console.error('Process enumeration failed:', tasklistErr instanceof Error ? tasklistErr.message : tasklistErr)
      if (this.disposed) return []
      const tasklistReason = `tasklist-failed: ${tasklistErr instanceof Error ? tasklistErr.message : String(tasklistErr)}`
      const combinedReason = fallbackReason ? `${fallbackReason}; ${tasklistReason}` : tasklistReason
      const lastSuccessful = this.getLastSuccessfulRawProcesses(
        combinedReason
      )
      if (lastSuccessful) return lastSuccessful
      this.lastRawProcessEnumeration = {
        source: 'tasklist',
        fallbackReason: combinedReason,
        processCount: 0,
        capturedAt: Date.now()
      }
      throw new Error(`Process enumeration unavailable: ${combinedReason}`)
    }
  }

  private async executeTasklistCsv(): Promise<string> {
    return new Promise((resolve, reject) => {
      execFile('tasklist', ['/fo', 'csv', '/nh'], {
        encoding: 'utf8',
        maxBuffer: 16 * 1024 * 1024,
        timeout: 15000,
        windowsHide: true
      }, (error, stdout) => {
        if (error) {
          reject(error)
          return
        }
        resolve(stdout ?? '')
      })
    })
  }

  private getCachedRawProcesses(): RawProcessInfo[] | null {
    if (this.rawProcessSnapshotTtlMs <= 0 || !this.rawProcessSnapshotCache) return null
    const cacheAgeMs = Date.now() - this.rawProcessSnapshotCache.capturedAt
    if (cacheAgeMs > this.rawProcessSnapshotTtlMs) {
      this.rawProcessSnapshotCache = null
      return null
    }
    this.lastRawProcessEnumeration = {
      source: 'cache',
      cachedSource: this.rawProcessSnapshotCache.source,
      fallbackReason: this.rawProcessSnapshotCache.fallbackReason,
      processCount: this.rawProcessSnapshotCache.processes.length,
      capturedAt: this.rawProcessSnapshotCache.capturedAt,
      cacheAgeMs
    }
    return this.cloneRawProcesses(this.rawProcessSnapshotCache.processes)
  }

  private rememberRawProcesses(processes: RawProcessInfo[], source: RawProcessSnapshotSource, fallbackReason?: string): void {
    if (this.disposed) return
    const capturedAt = Date.now()
    this.lastRawProcessEnumeration = {
      source,
      fallbackReason,
      processCount: processes.length,
      capturedAt
    }
    const snapshot = {
      capturedAt,
      source,
      fallbackReason,
      processes: this.cloneRawProcesses(processes)
    }
    if (this.rawProcessSnapshotTtlMs > 0) {
      this.rawProcessSnapshotCache = snapshot
      this.lastSuccessfulRawProcessSnapshot = snapshot
    }
  }

  private getLastSuccessfulRawProcesses(fallbackReason: string): RawProcessInfo[] | null {
    const snapshot = this.lastSuccessfulRawProcessSnapshot
    if (this.disposed || this.rawProcessSnapshotTtlMs <= 0 || !snapshot) return null
    const cacheAgeMs = Date.now() - snapshot.capturedAt
    if (cacheAgeMs > this.rawProcessSnapshotTtlMs) {
      this.lastSuccessfulRawProcessSnapshot = null
      return null
    }
    this.lastRawProcessEnumeration = {
      source: 'cache',
      cachedSource: snapshot.source,
      fallbackReason,
      processCount: snapshot.processes.length,
      capturedAt: snapshot.capturedAt,
      cacheAgeMs
    }
    return this.cloneRawProcesses(snapshot.processes)
  }

  private cloneRawProcesses(processes: RawProcessInfo[]): RawProcessInfo[] {
    return processes.map(process => ({ ...process }))
  }

  private splitCsvRecords(stdout: string): string[] {
    const records: string[] = []
    let current = ''
    let inQuotes = false

    for (let i = 0; i < stdout.length; i++) {
      const ch = stdout[i]
      if (ch === '"') {
        current += ch
        if (inQuotes && stdout[i + 1] === '"') {
          current += '"'
          i++
        } else {
          inQuotes = !inQuotes
        }
      } else if ((ch === '\r' || ch === '\n') && !inQuotes) {
        if (current.trim()) records.push(current)
        current = ''
        if (ch === '\r' && stdout[i + 1] === '\n') i++
      } else {
        current += ch
      }
    }

    if (current.trim()) records.push(current)
    return records
  }

  private parseCsvLine(line: string): string[] {
    const fields: string[] = []
    let current = ''
    let inQuotes = false

    for (let i = 0; i < line.length; i++) {
      const ch = line[i]
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          current += '"'
          i++ // skip escaped quote
        } else {
          inQuotes = !inQuotes
        }
      } else if (ch === ',' && !inQuotes) {
        fields.push(current)
        current = ''
      } else {
        current += ch
      }
    }
    fields.push(current)
    return fields
  }

  private parseCimProcessCsv(stdout: string): RawProcessInfo[] {
    const lines = this.splitCsvRecords(stdout)
    const processes: RawProcessInfo[] = []
    const currentCpuTimes = new Map<number, number>()

    // First line is CSV header:
    // "ProcessId","ParentProcessId","Name","CommandLine","WorkingSetSize","KernelModeTime",
    // "UserModeTime","ThreadCount","HandleCount","Priority","CreationDate"
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i].trim()
      if (!line) continue

      const fields = this.parseCsvLine(line)
      if (fields.length < 5) continue

      const pid = parseInt(fields[0], 10)
      const ppid = parseInt(fields[1], 10)
      const name = fields[2] || 'Unknown'
      const commandLine = fields[3] || ''
      const memoryRaw = (fields[4] ?? '').trim()
      const memoryBytes = Number(memoryRaw)
      const memoryAvailable = memoryRaw.length > 0 && Number.isFinite(memoryBytes) && memoryBytes >= 0

      if (isNaN(pid) || pid === 0) continue

      const kernelTimeRaw = (fields[5] ?? '').trim().replace(',', '.')
      const userTimeRaw = (fields[6] ?? '').trim().replace(',', '.')
      const kernelTime = Number(kernelTimeRaw)
      const userTime = Number(userTimeRaw)
      const totalCpuSeconds = (kernelTime + userTime) / 10_000_000

      // source: 02-spec §5.1 — sample CPU time for EVERY PID in all mode so non-dev processes get a
      // real CPU% on the second sample. In dev mode we still sample every PID (cheap; the cost was
      // never the Map insert) so toggling to all mode is instantly accurate. This fixes the former
      // dev-only `if (this.isDevProcess(name))` gate.
      if (
        kernelTimeRaw && userTimeRaw &&
        Number.isFinite(kernelTime) && kernelTime >= 0 &&
        Number.isFinite(userTime) && userTime >= 0 &&
        Number.isFinite(totalCpuSeconds)
      ) {
        currentCpuTimes.set(pid, totalCpuSeconds)
      }

      // source: 02-spec §5.3 — parse deep fields. Missing columns (fallback CSV) stay undefined.
      const threadCount = this.parseOptionalInt(fields[7])
      const handleCount = this.parseOptionalInt(fields[8])
      const priority = this.parseOptionalInt(fields[9])
      const startTimeReal = this.parseCimDate(fields[10])

      processes.push({
        pid,
        ppid: isNaN(ppid) ? 0 : ppid,
        name,
        commandLine,
        workingDir: this.extractWorkingDir(commandLine),
        memoryMB: memoryAvailable ? Math.round(memoryBytes / 1024 / 1024) : 0,
        measurementAvailability: { cpu: false, memory: memoryAvailable },
        cpuPercent: 0,
        threadCount,
        handleCount,
        priority,
        startTimeReal
      })
    }

    this.applyCpuDeltas(processes, currentCpuTimes)

    return processes
  }

  private parseFallbackProcessCsv(stdout: string): RawProcessInfo[] {
    const lines = this.splitCsvRecords(stdout)
    const processes: RawProcessInfo[] = []
    const currentCpuTimes = new Map<number, number>()

    // Header: "Id","ProcessName","Path","WorkingSet64","CPU","CommandLine","StartTime"
    // Microsoft documents Get-Process CPU(s) as cumulative processor time in seconds, not a Task
    // Manager-style instantaneous percentage. Treat it as a CPU-time sample and derive percentage from
    // the same delta path used by CIM KernelModeTime/UserModeTime.
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i].trim()
      if (!line) continue

      const fields = this.parseCsvLine(line)
      if (fields.length < 2) continue

      const pid = parseInt(fields[0], 10)
      const processName = fields[1] || 'Unknown'
      const executablePath = fields[2] || ''
      const memoryRaw = (fields[3] ?? '').trim()
      const memoryBytes = Number(memoryRaw)
      const memoryAvailable = memoryRaw.length > 0 && Number.isFinite(memoryBytes) && memoryBytes >= 0
      const cpuSecondsRaw = (fields[4] ?? '').trim().replace(',', '.')
      const cpuSeconds = Number(cpuSecondsRaw)
      const commandLine = fields[5] || executablePath
      const startTimeReal = this.parseCimDate(fields[6])
      if (isNaN(pid) || pid === 0) continue

      if (cpuSecondsRaw && Number.isFinite(cpuSeconds) && cpuSeconds >= 0) {
        currentCpuTimes.set(pid, cpuSeconds)
      }

      const normalizedName = processName.toLowerCase().includes('.exe')
        ? processName
        : `${processName}.exe`

      processes.push({
        pid,
        ppid: 0,
        name: normalizedName,
        commandLine,
        workingDir: this.extractWorkingDir(commandLine),
        memoryMB: memoryAvailable ? Math.round(memoryBytes / 1024 / 1024) : 0,
        measurementAvailability: { cpu: false, memory: memoryAvailable },
        cpuPercent: 0,
        startTimeReal
      })
    }

    this.applyCpuDeltas(processes, currentCpuTimes)

    return processes
  }

  private parseTasklistProcessCsv(stdout: string): RawProcessInfo[] {
    const lines = this.splitCsvRecords(stdout)
    const processes: RawProcessInfo[] = []

    // tasklist /fo csv /nh rows: "Image Name","PID","Session Name","Session#","Mem Usage"
    // This fallback is intentionally shallow but still real OS data. It keeps all-process reachability
    // and Task Manager parity proofs alive when WMI/CIM is unhealthy on a host.
    for (const rawLine of lines) {
      const fields = this.parseCsvLine(rawLine.trim())
      if (fields.length < 2) continue

      const name = fields[0] || 'Unknown'
      const pid = parseInt(fields[1], 10)
      if (isNaN(pid) || pid === 0) continue

      const memoryMatch = (fields[4] ?? '').trim().match(/^([\d,\s]+)\s*K$/i)
      const memoryKb = memoryMatch ? Number(memoryMatch[1].replace(/[,\s]/g, '')) : NaN
      const memoryAvailable = Number.isFinite(memoryKb) && memoryKb >= 0
      processes.push({
        pid,
        ppid: 0,
        name,
        commandLine: name,
        workingDir: '',
        memoryMB: memoryAvailable ? Math.round(memoryKb / 1024) : 0,
        measurementAvailability: { cpu: false, memory: memoryAvailable },
        cpuPercent: 0
      })
    }

    this.applyCpuDeltas(processes, new Map())
    return processes
  }

  /**
   * Calculate CPU usage percentage from delta between current and previous CPU time samples.
   *
   * Cold start handling: On first call (lastCpuSampleTime === 0), we store the current
   * samples but return an empty map (no delta data yet). The second call will have
   * valid delta data and return real CPU percentages.
   *
   * This replaces the previous two-method approach (measureCpuUsage + getCpuTimes)
   * that required a separate PowerShell process for Get-Process. CPU times are now
   * obtained directly from Win32_Process KernelModeTime + UserModeTime fields.
   */
  private calculateCpuFromDelta(currentCpuTimes: Map<number, number>): Map<number, number> {
    const cpuMap = new Map<number, number>()
    const numCores = os.cpus().length
    const now = Number(process.hrtime.bigint() / 1_000_000n)

    if (this.lastCpuSampleTime > 0 && currentCpuTimes.size > 0) {
      const elapsedSec = (now - this.lastCpuSampleTime) / 1000
      if (elapsedSec > 0) {
        for (const [pid, currentTime] of currentCpuTimes) {
          const previousTime = this.previousCpuTimes.get(pid)

          if (previousTime !== undefined) {
            const deltaCpu = currentTime - previousTime
            if (!Number.isFinite(deltaCpu) || deltaCpu < 0) continue
            const cpuPercent = (deltaCpu / elapsedSec / numCores) * 100
            cpuMap.set(pid, Math.max(0, Math.round(cpuPercent * 10) / 10))
          }
          // If no previousTime, this PID is new — it will get data on the next cycle
        }
      }
    }

    // Always store current values for next cycle, even on first call (cold start fix).
    // Previously, the condition `if (currentCpuTimes.size > 0)` could be blocked by
    // getCpuTimes returning empty Map due to PowerShell errors. Now that CPU times
    // come from the same Win32_Process query as process info, this is much more reliable.
    if (currentCpuTimes.size > 0) {
      this.previousCpuTimes = new Map(currentCpuTimes)
      this.lastCpuSampleTime = now
    }

    // Clean up PIDs that no longer exist
    const currentPidSet = new Set(currentCpuTimes.keys())
    for (const pid of this.previousCpuTimes.keys()) {
      if (!currentPidSet.has(pid)) {
        this.previousCpuTimes.delete(pid)
      }
    }

    return cpuMap
  }

  private applyCpuDeltas(processes: RawProcessInfo[], currentCpuTimes: Map<number, number>): void {
    // Availability proves this sample, not that the generation had a readable counter in the past.
    this.cpuSampledGenerations.clear()
    for (const process of processes) {
      const previousGeneration = this.previousCpuGenerations.get(process.pid)
      if (previousGeneration !== process.startTimeReal) {
        this.previousCpuTimes.delete(process.pid)
      }
    }

    const cpuMap = this.calculateCpuFromDelta(currentCpuTimes)
    const currentPids = new Set<number>()
    for (const process of processes) {
      currentPids.add(process.pid)
      const generation = process.startTimeReal
      if (Number.isSafeInteger(generation) && Number(generation) > 0) {
        this.previousCpuGenerations.set(process.pid, Number(generation))
        const cpu = cpuMap.get(process.pid)
        if (cpu !== undefined) {
          process.cpuPercent = cpu
          if (process.measurementAvailability) process.measurementAvailability.cpu = true
          const key = this.processHistoryKey({ pid: process.pid, processStartedAt: Number(generation) })
          this.cpuSampledGenerations.add(key)
          if (this.cpuSampledGenerations.size > SystemProcessScanner.HISTORY_MAX_GENERATIONS) {
            const oldest = this.cpuSampledGenerations.values().next().value
            if (oldest !== undefined) this.cpuSampledGenerations.delete(oldest)
          }
        }
      } else {
        this.previousCpuGenerations.delete(process.pid)
      }
    }
    for (const pid of this.previousCpuGenerations.keys()) {
      if (!currentPids.has(pid)) this.previousCpuGenerations.delete(pid)
    }
  }

  private parseOptionalInt(value: string | undefined): number | undefined {
    if (value === undefined) return undefined
    const trimmed = value.trim()
    if (!trimmed) return undefined
    const n = parseInt(trimmed, 10)
    return Number.isFinite(n) ? n : undefined
  }

  /**
   * Parse a CIM CreationDate value into epoch ms. The production batch query (getRawProcesses) and the
   * deep-detail query both project the date as an invariant ISO-8601 UTC string via `.ToString('o')`,
   * so the primary path is the locale-invariant Date.parse branch below. The DMTF branch
   * (`20260602153000.000000+480`) is retained only as a defensive fallback for any caller that still
   * supplies a raw DMTF date. Returns undefined when absent/unparseable so the UI shows "unavailable"
   * rather than a fabricated time. source: 02-spec §3.1/§7 — startTimeReal real start time.
   */
  parseCimDate(value: string | undefined): number | undefined {
    if (!value) return undefined
    const trimmed = value.trim()
    if (!trimmed) return undefined
    // DMTF: yyyymmddHHMMSS.mmmmmm±UUU
    const dmtf = trimmed.match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})\.(\d{6})?([+-]\d{3})?$/)
    if (dmtf) {
      const [, y, mo, d, h, mi, s] = dmtf
      const ms = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s))
      // The DMTF offset is the local UTC offset in minutes; CIM already encodes local components, so
      // treating the components as UTC and ignoring the trailing offset keeps a stable epoch.
      return Number.isFinite(ms) ? ms : undefined
    }
    const parsed = Date.parse(trimmed)
    return Number.isFinite(parsed) ? parsed : undefined
  }

  /**
   * Parse a batched owner CSV (`"ProcessId","User","Domain"`) into a PID -> userName map. Pure +
   * fixture-testable. source: 02-spec §5.3 — batch GetOwner pass (not per-PID).
   */
  parseOwnerCsv(stdout: string): Map<number, string> {
    const lines = this.splitCsvRecords(stdout)
    const map = new Map<number, string>()
    for (let i = 1; i < lines.length; i++) {
      const fields = this.parseCsvLine(lines[i].trim())
      if (fields.length < 2) continue
      const pid = parseInt(fields[0], 10)
      if (!Number.isInteger(pid) || pid <= 0) continue
      const user = (fields[1] || '').trim()
      const domain = (fields[2] || '').trim()
      if (!user) continue
      map.set(pid, domain ? `${domain}\\${user}` : user)
    }
    return map
  }

  private applyCachedOwnerMap(processes: RawProcessInfo[]): void {
    for (const process of processes) {
      const cached = this.ownerMapCache.get(process.pid)
      if (!cached) continue
      const sameName = cached.name.toLowerCase() === process.name.toLowerCase()
      const sameStart = cached.startTimeReal !== undefined
        && process.startTimeReal !== undefined
        && cached.startTimeReal === process.startTimeReal
      if (!sameName || !sameStart) {
        this.ownerMapCache.delete(process.pid)
        this.ownerMapAttemptedAt.delete(process.pid)
        continue
      }
      process.userName = cached.userName
    }
  }

  /**
   * Refresh the batched owner map outside the scan hot path. The refresh is single-flight and enters a
   * monotonic cooldown after failure; scans keep using honest last-known values while it is unavailable.
   */
  private scheduleOwnerMapRefresh(processes: RawProcessInfo[]): void {
    if (this.disposed || processes.length === 0 || processes.length > this.ownerMapMaxPidsPerScan) return
    const now = performance.now()
    if (this.ownerMapRefreshInFlight || now < this.ownerMapRetryAfterMonotonic) return

    const batch = processes
      .filter(process => process.startTimeReal !== undefined)
      .filter(process => !this.ownerMapCache.has(process.pid))
      .filter(process => now - (this.ownerMapAttemptedAt.get(process.pid) ?? Number.NEGATIVE_INFINITY) >= OWNER_MAP_PID_RETRY_COOLDOWN_MS)
      .sort((left, right) => Number(this.isDevProcess(right.name)) - Number(this.isDevProcess(left.name)) || left.pid - right.pid)
      .slice(0, SystemProcessScanner.OWNER_BATCH_SIZE)
    if (batch.length === 0) return
    // Rebuild from fresh generations on the next scan rather than queuing a stale PID batch.
    const release = process.platform === 'win32' ? windowsSupplementalProbeLane.tryAcquire() : undefined
    if (release === null) return
    for (const process of batch) this.ownerMapAttemptedAt.set(process.pid, now)

    const refresh = this.refreshOwnerMap(batch)
    this.ownerMapRefreshInFlight = refresh
    void refresh.finally(() => {
      release?.()
      if (this.ownerMapRefreshInFlight === refresh) this.ownerMapRefreshInFlight = null
    })
  }

  private async refreshOwnerMap(processes: RawProcessInfo[]): Promise<void> {
    try {
      const pids = processes.map(process => Math.trunc(process.pid))
      const pidFilter = pids.map(pid => `ProcessId=${pid}`).join(' OR ')
      const psCmd = `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8;
$ErrorActionPreference = 'SilentlyContinue'
Get-CimInstance Win32_Process -Filter "${pidFilter}" | ForEach-Object {
  $o = $null
  try { $o = Invoke-CimMethod -InputObject $_ -MethodName GetOwner -ErrorAction SilentlyContinue } catch {}
  [PSCustomObject]@{ ProcessId = $_.ProcessId; User = if ($o) { $o.User } else { '' }; Domain = if ($o) { $o.Domain } else { '' } }
} | ConvertTo-Csv -NoTypeInformation`
      const stdout = await this.executePowerShell(psCmd, {
        label: 'get-owner-map',
        maxBuffer: 10 * 1024 * 1024,
        timeoutMs: this.ownerMapTimeoutMs
      })
      if (this.disposed) return
      const ownerMap = this.parseOwnerCsv(stdout)
      const processByPid = new Map(processes.map(process => [process.pid, process]))
      let changed = false
      for (const [pid, owner] of ownerMap) {
        const process = processByPid.get(pid)
        if (process) this.rememberOwner(process, owner)
      }
      if (this.deepRowFieldsEnabled) {
        for (const [pid, owner] of ownerMap) {
          const process = this.processes.get(pid)
          const sampled = processByPid.get(pid)
          if (
            !process
            || !sampled
            || process.name.toLowerCase() !== sampled.name.toLowerCase()
            || process.startTimeReal === undefined
            || sampled.startTimeReal === undefined
            || process.startTimeReal !== sampled.startTimeReal
            || process.userName === owner
          ) continue
          this.processes.set(pid, { ...process, userName: owner, elevatedFieldsAvailable: true })
          changed = true
        }
      }
      this.ownerMapFailureCount = 0
      this.ownerMapRetryAfterMonotonic = 0
      if (changed && this.onUpdateCallback) this.onUpdateCallback(Array.from(this.processes.values()))
    } catch (err) {
      if (this.disposed) return
      const now = performance.now()
      this.ownerMapFailureCount += 1
      const retryDelay = Math.min(
        OWNER_MAP_RETRY_COOLDOWN_MS * 2 ** (this.ownerMapFailureCount - 1),
        OWNER_MAP_MAX_RETRY_COOLDOWN_MS,
      )
      this.ownerMapRetryAfterMonotonic = now + retryDelay
      if (now - this.ownerMapLastWarningMonotonic >= OWNER_MAP_WARNING_INTERVAL_MS) {
        this.ownerMapLastWarningMonotonic = now
        console.warn('SystemProcessScanner: batch owner map failed, reusing cached owners:', err instanceof Error ? err.message : err)
      }
    }
  }

  /** U9 — record a resolved owner in the bounded last-known cache (LRU-ish: evict oldest on overflow). */
  private rememberOwner(process: RawProcessInfo, owner: string): void {
    if (this.ownerMapCache.has(process.pid)) this.ownerMapCache.delete(process.pid)
    this.ownerMapCache.set(process.pid, {
      name: process.name,
      startTimeReal: process.startTimeReal,
      userName: owner,
    })
    if (this.ownerMapCache.size > SystemProcessScanner.OWNER_CACHE_MAX) {
      const oldest = this.ownerMapCache.keys().next().value
      if (oldest !== undefined) this.ownerMapCache.delete(oldest)
    }
  }

  private shouldDisplayRawProcess(raw: RawProcessInfo, knownIsDev?: boolean): boolean {
    if (this.scanMode === 'all') return true
    return knownIsDev ?? this.isDevProcess(raw.name)
  }

  private shouldDisplayProcessInfo(info: ProcessInfo, mode: ProcessScanMode): boolean {
    if (mode === 'all') return true
    return this.isDevByPid.get(info.pid) ?? this.isDevProcess(info.name)
  }

  /**
   * source: 02-spec §3.5 — unified VM scaffold. Maps a scanned ProcessInfo row into the Card/List
   * shared ProcessUnifiedViewModel (same field set for parity). Deep/rate fields are passed through
   * as-is (undefined when unavailable). `deepLoaded` reflects whether deep row fields were attached.
   */
  toUnifiedViewModel(info: ProcessInfo): ProcessUnifiedViewModel {
    return {
      pid: info.pid,
      ppid: info.ppid,
      parentName: info.parentName,
      name: info.name,
      command: info.command ?? '',
      port: info.port,
      cpu: info.cpu,
      memory: info.memory,
      measurementAvailability: info.measurementAvailability,
      status: info.status,
      type: info.type,
      workingDir: info.workingDir,
      startTime: info.startTime,
      isDev: this.isDevByPid.get(info.pid) ?? this.isDevProcess(info.name),
      threadCount: info.threadCount,
      handleCount: info.handleCount,
      priority: info.priority,
      userName: info.userName,
      startTimeReal: info.startTimeReal,
      diskReadRate: info.diskReadRate,
      diskWriteRate: info.diskWriteRate,
      netRate: info.netRate,
      gpuPercent: info.gpuPercent,
      isSuspended: info.isSuspended,
      elevatedFieldsAvailable: info.elevatedFieldsAvailable,
      deepLoaded: info.threadCount !== undefined || info.handleCount !== undefined
    }
  }

  /**
   * source: 02-spec §4 — process:get-unified light VM list. Returns the current scan rows mapped to
   * the unified VM. A different scoped mode projects the complete inventory without changing
   * persistent mode. Same-mode queries retain published-cache enrichment/failure semantics.
   */
  async getUnifiedViewModels(mode?: ProcessScanMode): Promise<ProcessUnifiedViewModel[]> {
    let sourceRows: ProcessInfo[] | null = null
    const differentModeAtEntry = mode !== undefined && mode !== this.scanMode
    if (differentModeAtEntry) {
      const result = await this.scan()
      if (!result.success) sourceRows = []
    } else if (this.processes.size === 0) {
      await this.scan()
    }
    // A persistent intent can change while scan awaits providers. Re-evaluate the source
    // afterwards: display rows may now belong to another mode (in either direction).
    if (mode && (differentModeAtEntry || mode !== this.scanMode)) {
      sourceRows ??= Array.from(this.inventoryProcesses.values())
        .filter(info => this.shouldDisplayProcessInfo(info, mode))
        // Inventory stores generation time for lineage; UI keeps its existing first-seen field.
        // Never filter out a row merely because its real generation is unavailable.
        .map(info => ({ ...info, startTime: this.processFirstSeen.get(info.pid) ?? info.startTime }))
    }
    const rows = (sourceRows ?? Array.from(this.processes.values())).map(info => this.toUnifiedViewModel(info))
    // source: 02-spec §5.4 — populate best-effort per-process disk/gpu rates on the live get-unified
    // path too (not only the on-demand load-deep), so rates actually reach a row when the flag is ON
    // and a resident PDH session is attached. Bounded/rate-limited + honest "unavailable" (never 0).
    this.applyPerProcessRates(rows)
    return rows
  }

  /**
   * source: 02-spec §4 — process:load-deep. Current scan rows already contain the bounded deep-row
   * fields, so visible-list enrichment reuses them and the resident rate provider. The expensive
   * single-process detail probe remains a fallback only for a PID absent from the shared snapshot.
   */
  async loadDeepUnified(pids: number[]): Promise<ProcessUnifiedViewModel[]> {
    const rows: ProcessUnifiedViewModel[] = []
    for (const pid of pids) {
      const base = this.processes.get(pid)
      const detail = base ? null : await this.getProcessDeepDetail(pid, { priority: 'normal' })
      if (!base && !detail) continue
      const vm: ProcessUnifiedViewModel = base
        ? this.toUnifiedViewModel(base)
        : {
            pid,
            name: detail?.name ?? 'Unknown',
            command: detail?.commandLine ?? '',
            cpu: 0,
            memory: 0,
            status: 'unknown',
            type: 'other',
            deepLoaded: false
          }
      if (detail) {
        vm.threadCount = detail.threadCount || vm.threadCount
        vm.handleCount = detail.handleCount || vm.handleCount
        vm.userName = detail.userName || vm.userName
        vm.startTimeReal = this.parseCimDate(detail.startTime) ?? vm.startTimeReal
        vm.elevatedFieldsAvailable = !detail.requiresElevation
        vm.deepLoaded = true
      }
      rows.push(vm)
    }
    // source: 02-spec §5.4 — per-proc disk/net/gpu rates are best-effort and only attempted when the
    // flag is ON and a resident PDH session is attached. Populate real disk/gpu rates for the bounded
    // PID set; leave any unavailable family (and per-process network always) undefined ("unavailable")
    // and record the degraded families. NEVER fabricate a 0.
    this.applyPerProcessRates(rows)
    return rows
  }

  /**
   * source: 02-spec §5.4/§5.5 — populate per-process disk/gpu rates on the given VM rows from the
   * resident PDH session, in place. Honest degradation end to end:
   *  - flag OFF or no provider -> all rate fields stay undefined; degraded resets to empty.
   *  - flag ON but a counter family unavailable (no GPU Engine on old driver / no dGPU, Process IO
   *    disabled) -> that family's fields stay undefined + degraded includes the family.
   *  - per-process network has NO native Windows counter -> netRate ALWAYS undefined +
   *    degraded:['network'] when sampling is active (honest "unavailable", not fabricated).
   * Rate-limited: only the bounded PID set (visible/selected rows, capped at maxRateSamplePids) is
   * sampled. Never throws — a degraded/crashed session yields undefined rates this cycle.
   */
  private applyPerProcessRates(rows: ProcessUnifiedViewModel[]): void {
    const degraded: ProcessRateDegraded[] = []
    if (!this.perProcRatesEnabled || !this.rateProvider || rows.length === 0) {
      // Flag OFF / no resident session: rates remain undefined ("unavailable"), never fabricated.
      if (this.perProcRatesEnabled && !this.rateProvider) degraded.push('perProcDiskNetGpu')
      for (const vm of rows) {
        vm.diskReadRate = undefined
        vm.diskWriteRate = undefined
        vm.netRate = undefined
        vm.gpuPercent = undefined
      }
      this.lastRateDegraded = degraded
      return
    }

    // Rate-limit: bound the sampled PID set to the visible/selected rows (capped).
    const boundedPids = rows.slice(0, this.maxRateSamplePids).map(vm => vm.pid)
    const wanted = new Set(boundedPids)

    let sample: PdhPerProcessRates
    try {
      // Issue the query on the resident session (best-effort) and read back the aggregated rates for
      // the bounded PID set only. A degraded/unavailable session returns empty rates.
      this.rateProvider.requestPerProcessRates()
      sample = this.rateProvider.getPerProcessRates(wanted)
    } catch (err) {
      // Never throw out of the scan loop; this cycle's rates stay undefined ("unavailable").
      console.warn('SystemProcessScanner: per-process rate sample failed:', err instanceof Error ? err.message : err)
      this.lastRateDegraded = ['perProcDiskNetGpu']
      for (const vm of rows) {
        vm.diskReadRate = undefined
        vm.diskWriteRate = undefined
        vm.netRate = undefined
        vm.gpuPercent = undefined
      }
      return
    }

    if (!sample.availability.disk) degraded.push('disk')
    if (!sample.availability.gpu) degraded.push('gpu')
    // Windows exposes no native per-process network counter -> always honestly unavailable.
    degraded.push('network')

    for (const vm of rows) {
      const rate = wanted.has(vm.pid) ? sample.rates.get(vm.pid) : undefined
      // Only set fields the counter actually produced; absent stays undefined ("unavailable"), never 0.
      vm.diskReadRate = rate?.diskReadRate
      vm.diskWriteRate = rate?.diskWriteRate
      vm.gpuPercent = rate?.gpuPercent
      vm.netRate = undefined // no native per-process network counter (best-effort honest unavailable)
    }

    this.lastRateDegraded = degraded
  }

  private isDevProcess(name: string): boolean {
    const lowerName = name.toLowerCase()
    return DEV_PROCESS_PATTERNS.some(pattern =>
      lowerName.includes(pattern.toLowerCase())
    )
  }

  private inferType(name: string, command: string): ProcessType {
    const lowerName = name.toLowerCase()
    const lowerCmd = command.toLowerCase()

    if (lowerCmd.includes('codex') || lowerCmd.includes('claude') || lowerCmd.includes('gemini')) {
      return 'ai-tool'
    }
    if (lowerCmd.includes('dev') || lowerCmd.includes('serve') || lowerCmd.includes('start')) {
      return 'dev-server'
    }
    if (lowerCmd.includes('build') || lowerCmd.includes('compile')) {
      return 'build'
    }
    if (lowerName.includes('redis') || lowerName.includes('mongo') || lowerName.includes('postgres')) {
      return 'database'
    }

    return 'other'
  }

  private inferStatus(cpu: number): ProcessStatusType {
    if (cpu > 5) return 'running'
    if (cpu > 0) return 'idle'
    return 'waiting'
  }

  private isDevServerProcess(name: string, cmd: string): boolean {
    const devRuntimes = ['node.exe', 'python.exe', 'ruby.exe', 'java.exe', 'deno.exe']
    const serverKeywords = ['dev', 'serve', 'start', 'watch', 'run']
    return devRuntimes.some(r => name.toLowerCase().includes(r)) &&
           serverKeywords.some(k => cmd.toLowerCase().includes(k))
  }

  private extractWorkingDir(commandLine: string): string {
    // Only explicit cwd syntax is authoritative. Executable/script paths are not the process cwd.
    const cdMatch = commandLine.match(/cd\s+["']?([^"'&]+)["']?/i)
    if (cdMatch) return cdMatch[1].trim()

    const flagMatch = commandLine.match(
      /(?:^|\s)(?:--cwd|--working-dir(?:ectory)?|--cd|-C)(?:=|\s+)(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))/i
    )
    if (flagMatch) return (flagMatch[1] ?? flagMatch[2] ?? flagMatch[3] ?? '').trim()

    return ''
  }
}
