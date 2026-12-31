import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import net from 'node:net'
import { randomUUID } from 'node:crypto'
import { EventEmitter, once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { hostname, tmpdir, userInfo } from 'node:os'
import { join, sep } from 'node:path'
import { performance } from 'node:perf_hooks'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { app, screen, session, shell } from 'electron'
import Store from 'electron-store'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import cron from 'node-cron'
import DatabaseConstructor from 'better-sqlite3'
import { CLAUDE_STREAM_SCHEMA_VERSION } from '@shared/schemas/claude-stream'
import { CSV_COLUMN_NAMES, type CsvColumnName } from '@shared/schemas/csv-task-row'
import { BUILTIN_NODE_TEMPLATES } from '@shared/schemas/dag-editor-state'
import { metricKindSchema } from '@shared/schemas/observability'
import { createPopoutPresentationKey, panelPopoutSurfaceSchema, type CliOutputEvent, type PopoutBridgeMessage, type ToolDetectResult } from '@shared/schemas/r8-runtime'
import type {
  LaunchResult,
  ManagedTerminalExitEvent,
  ManagedTerminalOutputEvent,
  ManagedTerminalSession
} from '@shared/schemas/external-terminal'
import { DEFAULT_PORT_POPOUT_SYNC_POLICY, DEFAULT_SETTINGS } from '@shared/types'
import type { AITask, AIToolType } from '@shared/types-extended'
import type { SystemMetrics } from '@shared/schemas/system-monitor'
import { BROWSER_POPOUT_LIMIT, explicitCodexSessionIdFromLaunchSpec, R8RuntimeService } from './R8RuntimeService'
import { auditLogger } from './AuditLogger'
import { SystemInformationAdapter } from './integrations/SystemInformationAdapter'
import { resetUnifiedNotificationService } from './notification'
import { OsNotificationChannel } from './notification/channels/OsNotificationChannel'
import { resetRateLimits } from '../utils/rateLimiter'

const appStore = {
  getProjects: vi.fn(() => []),
  getSettings: vi.fn(() => ({
    appearance: {},
    scan: {},
    process: {},
    notification: {},
    window: {},
    advanced: {},
    firstLaunchDone: true
  })),
  updateSettings: vi.fn()
}

const nodeRequire = createRequire(import.meta.url)
const execFileAsync = promisify(execFile)


type CsvRowValues = Record<CsvColumnName, string>

function csvRow(overrides: Partial<CsvRowValues> = {}): CsvRowValues {
  return {
    taskId: `r8c-${Date.now()}`,
    taskName: 'Run R8C local checks',
    priority: 'P1',
    status: 'pending',
    tool: 'codex',
    skill: 'code-review',
    inputFile: 'src/app.ts',
    inputArgs: '{"prompt":"run real checks"}',
    outputDir: 'out/r8c',
    outputFormat: 'md',
    tags: 'r8c,local',
    dependsOn: '',
    timeoutMs: '60000',
    retries: '1',
    concurrencyKey: 'codex-pool',
    createdAt: '2026-05-03T08:00:00Z',
    scheduledAt: 'now',
    note: 'vitest real file driver',
    ...overrides
  }
}

function csvEscape(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value
}

function csvDocument(rows: CsvRowValues[]): string {
  return [
    '# devhub-csv-version=1.0; runner=devhub; concurrentMax=3',
    CSV_COLUMN_NAMES.join(','),
    ...rows.map(rowValues => CSV_COLUMN_NAMES.map(column => csvEscape(rowValues[column])).join(','))
  ].join('\n') + '\n'
}

function flushAsyncWork(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 25))
}

const SKILL_EXECUTION_SETTLE_TIMEOUT_MS = 10_000

async function waitUntil(assertion: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (assertion()) return
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  throw new Error('waitUntil timeout')
}

async function waitUntilAsync(assertion: () => Promise<boolean>, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await assertion()) return
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  throw new Error('waitUntilAsync timeout')
}

async function removePathWithRetry(targetPath: string): Promise<void> {
  let lastError: unknown = null
  for (let attempt = 0; attempt < 12; attempt += 1) {
    try {
      await rm(targetPath, { recursive: true, force: true })
      return
    } catch (error) {
      lastError = error
      const code = typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : ''
      if (!['ENOTEMPTY', 'EBUSY', 'EPERM'].includes(code)) throw error
      await new Promise(resolve => setTimeout(resolve, 100 * (attempt + 1)))
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError))
}

const testPortRows = new Map<string, {
  port: number
  pid: number
  processName: string
  state: 'LISTENING'
  protocol: 'TCP'
  localAddress: string
  foreignAddress: string
}>()
const testProcessGenerations = new Map<number, number>()

function testPortTarget(port: number, pid = 0) {
  const localAddress = '127.0.0.1'
  const processStartedAt = 1_000_000 + pid
  testPortRows.set(`${port}:${pid}`, {
    port,
    pid,
    processName: pid > 0 ? `process-${pid}` : 'ownerless',
    state: 'LISTENING',
    protocol: 'TCP',
    localAddress,
    foreignAddress: '*:*'
  })
  if (pid > 0) testProcessGenerations.set(pid, processStartedAt)
  return {
    kind: 'port' as const,
    protocol: 'TCP' as const,
    localAddress,
    port,
    owner: pid > 0
      ? { kind: 'process' as const, pid, processStartedAt }
      : { kind: 'ownerless' as const }
  }
}

function testProcessTarget(pid: number, processStartedAt = 1_000_000 + pid) {
  testProcessGenerations.set(pid, processStartedAt)
  return { kind: 'process' as const, pid, processStartedAt }
}

function clearPersistedWatchdogState(): void {
  const store = new Store<Record<string, unknown>>({ name: 'devhub-r8-runtime' })
  for (const key of ['watchdogInstances', 'watchdogBeats', 'watchdogHistory', 'watchdogConfig', 'watchdogSelfCheckAt']) {
    store.delete(key)
  }
}

function popoutContentReadyMessage(windowId: string, popoutWindow: {
  loadFile: ReturnType<typeof vi.fn>
  loadURL: ReturnType<typeof vi.fn>
}) {
  const fileOptions = popoutWindow.loadFile.mock.calls.at(-1)?.[1] as { query?: Record<string, string> } | undefined
  const query = fileOptions?.query ?? (() => {
    const loadedUrl = String(popoutWindow.loadURL.mock.calls.at(-1)?.[0] ?? '')
    return Object.fromEntries(new URL(loadedUrl).searchParams.entries())
  })()
  return {
    windowId,
    type: 'content-ready' as const,
    transactionId: query.r8HandoffTransaction,
    nonce: query.r8HandoffNonce,
    handoffRevision: Number(query.r8HandoffRevision),
    handoffHash: query.r8HandoffHash,
    paintedAt: Date.now()
  }
}

function mainRendererContentReadyMessage(windowId: string, send: ReturnType<typeof vi.fn>) {
  const prepare = send.mock.calls
    .filter(([channel, message]) => channel === 'popout:bridge-message' && message?.type === 'handoff-prepare')
    .at(-1)?.[1] as Extract<PopoutBridgeMessage, { type: 'handoff-prepare' }> | undefined
  if (!prepare || prepare.windowId !== windowId) throw new Error('expected main-renderer handoff prepare')
  return {
    windowId,
    type: 'content-ready' as const,
    transactionId: prepare.transactionId,
    nonce: prepare.nonce,
    handoffRevision: prepare.handoffRevision,
    handoffHash: prepare.handoffHash,
    paintedAt: Date.now()
  }
}

const trueSystemMetrics: SystemMetrics = {
  ts: 123,
  cpu: { totalPercent: 47.6, available: true, source: 'windows-taskmgr', perCore: [], coreCount: 8, uptimeSec: 60 },
  mem: { totalBytes: 100, usedBytes: 88, availableBytes: 12, usedPercent: 88 },
  disk: { available: false }, network: { available: false }, gpu: { available: false },
  source: 'mixed', degraded: []
}

const runtime = {
  systemMetricsCollector: {
    sample: vi.fn(async () => trueSystemMetrics),
    getLast: () => trueSystemMetrics,
    getLastUpdatedAt: () => 777
  },
  scannerCache: {
    getPorts: () => [...testPortRows.values()],
    getScanStatus: () => ({
      processes: { isScanning: false, lastUpdated: 100, error: null },
      ports: { isScanning: false, lastUpdated: 100, error: null },
      windows: { isScanning: false, lastUpdated: 100, error: null },
      aiTasks: { isScanning: false, lastUpdated: 100, error: null }
    }),
    getSnapshot: () => ({
      systemSummary: {
        processCount: 2,
        activePortCount: 1,
        windowCount: 3,
        aiToolCount: 4,
        cpuTotal: 5,
        memoryUsedPercent: 6
      }
    })
  },
  processScanner: {
    getCachedInventorySnapshot: () => [...testProcessGenerations].map(([pid, startTime]) => ({
      pid,
      ppid: 1,
      name: `process-${pid}`,
      startTime,
      startTimeReal: startTime
    }))
  }
}

interface TestRuntimeStoreShape {
  popouts?: unknown[]
  taskQueueEngine?: unknown
  featureOverrides?: Record<string, boolean>
  toolOverrides?: Record<string, string>
  toolDetectCache?: Record<string, unknown>
  toolDetectionState?: unknown
  csvSessions?: unknown[]
  csvTemplates?: unknown[]
  drawers?: unknown[]
  drawerLayoutVersion?: unknown
}

let defaultUserDataRoot = join(tmpdir(), `devhub-r8-runtime-test-${randomUUID()}`)
const createdRuntimeServices: R8RuntimeService[] = []

type RuntimeServiceArgs = ConstructorParameters<typeof R8RuntimeService>

function createRuntimeService(
  getMainWindow: RuntimeServiceArgs[1] = (() => null) as RuntimeServiceArgs[1],
  runtimeOverride: RuntimeServiceArgs[2] = runtime as never
): R8RuntimeService {
  const service = new R8RuntimeService(appStore as never, getMainWindow, runtimeOverride)
  createdRuntimeServices.push(service)
  return service
}

function createRuntimeServiceWithStore(
  store: RuntimeServiceArgs[0],
  getMainWindow: RuntimeServiceArgs[1] = (() => null) as RuntimeServiceArgs[1],
  runtimeOverride: RuntimeServiceArgs[2] = runtime as never
): R8RuntimeService {
  const service = new R8RuntimeService(store, getMainWindow, runtimeOverride)
  createdRuntimeServices.push(service)
  return service
}

async function withIsolatedExecutablePath<T>(action: () => Promise<T>): Promise<T> {
  const pathKey = Object.keys(process.env).find(key => key.toLowerCase() === 'path') ?? 'PATH'
  const previousPath = process.env[pathKey]
  process.env[pathKey] = join(defaultUserDataRoot, 'empty-executable-path')
  try {
    return await action()
  } finally {
    if (previousPath === undefined) delete process.env[pathKey]
    else process.env[pathKey] = previousPath
  }
}

function deferCliVersionProbes(service: R8RuntimeService) {
  type ProbeResult = Omit<ToolDetectResult, 'recommendedParser' | 'capabilities'>
  type ProbeExecutor = (command: string, args: string[], checkedAt: number, tool: ToolDetectResult['tool'], strategy: ToolDetectResult['detectStrategy']) => Promise<ProbeResult>
  const calls: Array<{
    command: string
    args: string[]
    tool: ToolDetectResult['tool']
    resolve: (result?: Partial<ProbeResult>) => void
    reject: (error: Error) => void
  }> = []
  let active = 0
  let peak = 0
  const executor = vi.spyOn(service as unknown as { execVersionProbe: ProbeExecutor }, 'execVersionProbe')
    .mockImplementation((command, args, checkedAt, tool, detectStrategy) => {
      active += 1
      peak = Math.max(peak, active)
      return new Promise<ProbeResult>((resolve, reject) => {
        calls.push({
          command, args, tool, reject,
          resolve: result => resolve({
            tool, found: true, version: '1.2.3', path: command, detectStrategy,
            errors: [], error: null, checkedAt, detectedAt: checkedAt, ...result
          })
        })
      }).finally(() => { active -= 1 })
    })
  return { executor, calls, get peak() { return peak } }
}

function stubExternalTerminalLaunch(
  service: R8RuntimeService,
  implementation: (rawSpec: unknown) => Promise<LaunchResult>
) {
  const launcher = (service as unknown as {
    externalTerminalLauncher: { launch: (rawSpec: unknown) => Promise<LaunchResult> }
  }).externalTerminalLauncher
  return vi.spyOn(launcher, 'launch').mockImplementation(implementation)
}

describe('R8RuntimeService', () => {
  beforeEach(() => {
    testPortRows.clear()
    testProcessGenerations.clear()
    defaultUserDataRoot = join(tmpdir(), `devhub-r8-runtime-test-${randomUUID()}`)
    // electron-store's CJS Electron import bypasses the app mock in Node mode.
    // Isolate its real Conf fallback as well as the app.getPath-backed stores.
    vi.stubEnv('APPDATA', defaultUserDataRoot)
    vi.stubEnv('XDG_CONFIG_HOME', defaultUserDataRoot)
    vi.clearAllMocks()
    vi.mocked(app.getPath).mockImplementation(() => defaultUserDataRoot)
    const runtimeStore = new Store<TestRuntimeStoreShape>({ name: 'devhub-r8-runtime' })
    runtimeStore.delete('taskQueueEngine')
    const featureOverrides = runtimeStore.get('featureOverrides', {})
    delete featureOverrides['R8.C.task.queue.engine']
    runtimeStore.set('featureOverrides', featureOverrides)
    runtimeStore.delete('toolOverrides')
    runtimeStore.delete('toolDetectCache')
    runtimeStore.delete('csvSessions')
    runtimeStore.delete('csvTemplates')
    runtimeStore.delete('drawers')
    runtimeStore.delete('drawerLayoutVersion')
  })

  afterEach(async () => {
    for (const service of createdRuntimeServices.splice(0).reverse()) {
      try {
        await service.dispose()
      } catch {
        // Best-effort cleanup; assertion failures should still report the original test error.
      }
    }
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    await flushAsyncWork()
    await removePathWithRetry(defaultUserDataRoot)
  }, 30000)

  it('keeps real electron-store persistence inside the test-owned root', async () => {
    const service = createRuntimeService()
    const serviceStore = (service as unknown as { store: Store<TestRuntimeStoreShape> }).store
    expect(serviceStore.path.startsWith(`${defaultUserDataRoot}${sep}`)).toBe(true)
    expect(service.listInjectWhitelist()).toEqual([])

    const entry = service.addInjectWhitelist({ alias: 'isolated-whitelist', confirmedBy: 'vitest' })
    const reopenedStore = new Store<Record<string, unknown>>({ name: 'devhub-r8-runtime' })
    expect(reopenedStore.path).toBe(serviceStore.path)
    expect(reopenedStore.get('injectWhitelist')).toEqual([entry])
    expect(await readFile(serviceStore.path, 'utf8')).toContain(entry.id)
  })

  it('drops retired surfaces and floating handoffs per record while preserving unrelated persisted popouts', () => {
    const runtimeStore = new Store<TestRuntimeStoreShape>({ name: 'devhub-r8-runtime' })
    const monitorTarget = { kind: 'singleton', surface: 'monitor-full' } as const
    const validMonitorRecord = {
      windowId: 'persisted-monitor-full',
      surface: 'monitor-full',
      targetId: 'r8-panel-monitor-full',
      target: monitorTarget,
      presentationKey: createPopoutPresentationKey('monitor-full', monitorTarget),
      targetState: 'resolved',
      mode: 'browserwindow',
      route: '/panel/monitor-full',
      title: 'System monitor',
      pinned: false,
      bounds: null,
      createdAt: 1,
      lastInteractedAt: 1,
      bridgeState: 'closed'
    }
    runtimeStore.set('popouts', [
      validMonitorRecord,
      {
        ...validMonitorRecord,
        windowId: 'persisted-local-float',
        mode: 'floating'
      },
      {
        ...validMonitorRecord,
        windowId: 'persisted-port-floating-handoff',
        handoffState: {
          schemaVersion: 1,
          kind: 'port-floating',
          trigger: 'api',
          minimized: false,
          themeIsolated: true,
          syncPolicy: DEFAULT_PORT_POPOUT_SYNC_POLICY
        }
      },
      {
        ...validMonitorRecord,
        windowId: 'persisted-drawer-floating-handoff',
        surface: 'drawer',
        targetId: 'contentId:terminal',
        target: { kind: 'drawer', contentId: 'terminal' },
        presentationKey: createPopoutPresentationKey('drawer', { kind: 'drawer', contentId: 'terminal' }),
        route: '/panel/drawer',
        title: 'Legacy floating drawer',
        handoffState: {
          schemaVersion: 1,
          kind: 'drawer',
          state: {
            slot: 'floating',
            open: true,
            pinned: false,
            contentId: 'terminal',
            scope: 'global',
            updatedAt: 1
          }
        }
      },
      {
        ...validMonitorRecord,
        windowId: 'persisted-monitor-toolbar',
        surface: 'monitor-toolbar',
        targetId: 'toolbarId:monitor-quick',
        target: { kind: 'monitor-toolbar', toolbarId: 'monitor-quick' },
        presentationKey: 'monitor-toolbar@v1:monitor-quick',
        route: '/panel/monitor-toolbar',
        title: 'Monitor toolbar'
      }
    ])

    const service = createRuntimeService()

    expect(service.listPopouts()).toEqual([validMonitorRecord])
    expect(runtimeStore.get('popouts', [])).toEqual([validMonitorRecord])
  })

  it('binds Codex migration only to a canonical explicit resume UUID', () => {
    const sessionId = '019fa56b-4a24-7932-a83b-111111111111'
    expect(explicitCodexSessionIdFromLaunchSpec({
      toolType: 'codex',
      args: ['resume', sessionId]
    })).toBe(sessionId)
    expect(explicitCodexSessionIdFromLaunchSpec({
      toolType: 'codex',
      args: ['resume', '--cd', 'D:/work', sessionId]
    })).toBe(sessionId)
    expect(explicitCodexSessionIdFromLaunchSpec({
      toolType: 'codex',
      args: ['--cd', 'D:/work', 'resume', sessionId]
    })).toBe(sessionId)
    expect(explicitCodexSessionIdFromLaunchSpec({
      toolType: 'codex',
      args: ['resume', '--last']
    })).toBeUndefined()
    expect(explicitCodexSessionIdFromLaunchSpec({
      toolType: 'codex',
      args: ['resume', sessionId, 'prompt']
    })).toBeUndefined()
  })

  it('reports OS diagnostic gates and API outcomes without inventing Windows visibility', async () => {
    const main = { isDestroyed: () => false, webContents: { id: 987, send: vi.fn() } }
    let enabled = true
    const service = createRuntimeServiceWithStore({
      ...appStore, getSettings: () => ({ ...DEFAULT_SETTINGS, notification: { ...DEFAULT_SETTINGS.notification, enabled } })
    } as never, () => main as never)
    service.setFeatureFlag({ flag: 'R8.C.notify.system', value: true, confirmedBy: 'vitest' })
    const emit = vi.spyOn(service, 'emitNotification')
    const options = { senderId: 987, supported: true, locale: 'zh-CN' as const }
    await expect(service.testOsNotification({ confirm: true }, { ...options, senderId: 2 })).rejects.toThrow('E_FORBIDDEN')
    expect(emit).not.toHaveBeenCalled()
    enabled = false
    expect(await service.testOsNotification({ confirm: true }, options)).toMatchObject({ apiOutcome: 'suppressed', reason: 'global-disabled', delivery: null })
    expect(emit).not.toHaveBeenCalled()
    enabled = true
    for (const [delivered, reason, apiOutcome] of [
      [true, undefined, 'show'], [false, 'channel-disabled', 'suppressed'],
      [false, 'os-notification-timeout', 'timeout'], [false, 'os-notification-unsupported', 'unsupported'],
      [false, 'Windows API failure', 'failed']
    ] as const) {
      emit.mockResolvedValueOnce({ id: randomUUID(), suppressed: !delivered, aggregated: false, occurrenceCount: 1,
        deliveries: [{ channel: 'os-notification', delivered, suppressed: !delivered, ...(reason ? { reason } : {}) }] })
      const result = await service.testOsNotification({ confirm: true }, options)
      expect(result).toMatchObject({ apiOutcome, reason: reason ?? null,
        identity: { shortcut: 'unverified', permissions: 'unverified' },
        visibility: { banner: 'unverified', actionCenter: 'unverified', click: 'unverified' } })
    }
    expect(emit).toHaveBeenLastCalledWith(expect.objectContaining({ channels: ['os-notification'], level: 'INFO' }))
  })

  it('routes the saved quiet-hour policy through the real notification diagnostic delivery chain', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(new Date(2026, 9, 5, 9, 30).getTime())
    const nativeDelivery = vi.spyOn(OsNotificationChannel.prototype, 'deliver').mockResolvedValue({ channel: 'os-notification', delivered: true, suppressed: false })
    try {
      const main = { isDestroyed: () => false, webContents: { id: 987, send: vi.fn() } }
      const notification = { ...DEFAULT_SETTINGS.notification, quietHoursEnabled: true, quietHoursStart: '08:00', quietHoursEnd: '10:00' }
      const service = createRuntimeServiceWithStore({
        ...appStore, getSettings: () => ({ ...DEFAULT_SETTINGS, notification })
      } as never, () => main as never)
      service.setFeatureFlag({ flag: 'R8.C.notify.system', value: true, confirmedBy: 'vitest' })
      const result = await service.testOsNotification({ confirm: true }, { senderId: 987, supported: true, locale: 'zh-CN' })
      expect(result).toMatchObject({ apiOutcome: 'suppressed', reason: 'quiet-hours', visibility: { banner: 'unverified', actionCenter: 'unverified', click: 'unverified' } })
      expect(result.delivery?.deliveries).toEqual([{ channel: 'os-notification', delivered: false, suppressed: true, reason: 'quiet-hours' }])
      expect(service.listNotifications()).toHaveLength(1)
      expect(nativeDelivery).not.toHaveBeenCalled()
      expect(main.webContents.send).not.toHaveBeenCalled()
    } finally {
      nativeDelivery.mockRestore()
      clock.mockRestore()
    }
  })

  it('opens only neutral process monitoring from historical resource alerts', async () => {
    const main = { isDestroyed: () => false, isMinimized: () => true, restore: vi.fn(), show: vi.fn(), focus: vi.fn(), webContents: { id: 988, send: vi.fn() } }
    const service = createRuntimeService(() => main as never)
    service.setFeatureFlag({ flag: 'R8.C.notify.system', value: true, confirmedBy: 'vitest' })
    const notice = await service.emitNotification({ level: 'WARN', source: 'system', channels: ['toast'], title: 'Resource', body: 'Historical PID 42',
      actions: [{ actionId: 'process-resource:open', label: 'Open process monitor' }] })
    await service.invokeNotificationAction({ id: notice.id, actionId: 'process-resource:open' })
    expect(main.show).toHaveBeenCalled()
    const navigation = main.webContents.send.mock.calls.find(call => call[0] === 'notification:navigate-resource')?.[1]
    expect(navigation).toEqual({ view: 'process', neutral: true, expiresAt: expect.any(Number) })
    expect(navigation).not.toHaveProperty('pid')
    expect(navigation).not.toHaveProperty('processStartedAt')
  })

  it('reports real registry health without background mocks', () => {
    const service = createRuntimeService(() => null, runtime as never)
    const health = service.healthCheck()

    expect(health.featureFlags).toBeGreaterThanOrEqual(100)
    expect(health.ipcChannels).toBeGreaterThanOrEqual(90)
    expect(health.schemas).toBeGreaterThanOrEqual(20)
  })

  it('propagates managed terminal disposal failure and retries the same runtime service', async () => {
    const service = createRuntimeService(() => null, runtime as never)
    const managedTerminalService = (service as unknown as {
      managedTerminalService: { dispose: () => Promise<void> }
    }).managedTerminalService
    const terminalDisposal = vi.spyOn(managedTerminalService, 'dispose')
      .mockRejectedValueOnce(new Error('E_MANAGED_TERMINAL_DISPOSE_UNRESOLVED'))
      .mockResolvedValue(undefined)

    await expect(service.dispose()).rejects.toThrow('E_MANAGED_TERMINAL_DISPOSE_UNRESOLVED')
    await expect(service.dispose()).resolves.toBeUndefined()
    expect(terminalDisposal).toHaveBeenCalledTimes(2)
  })

  it('exposes spec-31 channel registrations and rate-limit stats without fake data', () => {
    const service = createRuntimeService(() => null, runtime as never)
    const channels = service.listRateLimitChannels()
    const stats = service.rateLimitStats()

    expect(channels.find(channel => channel.channel === 'ipc:rate-limit-stats')).toMatchObject({
      rateClass: 'meta',
      burstAllowance: 5,
      perSenderBucket: false
    })
    expect(channels.find(channel => channel.channel === 'inject:execute')).toMatchObject({
      rateClass: 'medium_query',
      burstAllowance: 5,
      perSenderBucket: false
    })
    expect(stats.perChannel.length).toBeGreaterThanOrEqual(channels.length)
    expect(stats.perChannel.find(channel => channel.channel === 'ipc:rate-limit-stats')).toMatchObject({
      rateClass: 'meta',
      totalRequests: expect.any(Number),
      rejectedRequests: expect.any(Number)
    })
    expect(() => service.overrideRateClass({ channel: 'ipc:rate-limit-stats', rateClass: 'low_freq_op', confirmedBy: 'vitest' })).toThrow('E_VALIDATION')
  })

  it('builds a local spec-32 observability snapshot with all metric kinds', () => {
    const service = createRuntimeService(() => null, runtime as never)
    const snapshot = service.getObservabilitySnapshot()
    const kinds = new Set(snapshot.metrics.map(metric => metric.kind))

    for (const kind of metricKindSchema.options) {
      expect(kinds.has(kind)).toBe(true)
    }
    expect(snapshot.globalCounters.totalIpcRequests).toBeGreaterThanOrEqual(0)
    expect(snapshot.globalCounters.totalRateLimited).toBeGreaterThanOrEqual(0)
    expect(snapshot.health.overall).toMatch(/healthy|degraded|unhealthy/)
  })

  it('exports spec-32 observability snapshots as real JSON and CSV files', async () => {
    const service = createRuntimeService(() => null, runtime as never)
    const tempDir = await mkdtemp(join(tmpdir(), 'devhub-obs-'))

    try {
      const jsonPath = join(tempDir, 'snapshot.json')
      const csvPath = join(tempDir, 'snapshot.csv')
      const jsonResult = await service.exportObservabilitySnapshot({ format: 'json', destPath: jsonPath })
      const csvResult = await service.exportObservabilitySnapshot({ format: 'csv', destPath: csvPath })
      const jsonContent = JSON.parse(await readFile(jsonPath, 'utf8')) as { metrics?: unknown[] }
      const csvContent = await readFile(csvPath, 'utf8')

      expect(jsonResult).toMatchObject({ success: true, filePath: jsonPath, format: 'json' })
      expect(csvResult).toMatchObject({ success: true, filePath: csvPath, format: 'csv' })
      expect(jsonContent.metrics?.length).toBeGreaterThan(0)
      expect(csvContent.startsWith('kind,ts,value,labels')).toBe(true)
      expect((await stat(jsonPath)).size).toBe(jsonResult.sizeBytes)
      expect((await stat(csvPath)).size).toBe(csvResult.sizeBytes)
    } finally {
      await rm(tempDir, { recursive: true, force: true })
    }
  })

  it('limits spec-32 observability stream subscriptions to three active senders', () => {
    const service = createRuntimeService(() => null, runtime as never)
    const sender = (id: number) => ({
      id,
      isDestroyed: vi.fn(() => false),
      once: vi.fn(),
      removeListener: vi.fn(),
      send: vi.fn()
    })
    const first = sender(1)
    const second = sender(2)
    const third = sender(3)
    const fourth = sender(4)

    const one = service.subscribeObservability(first as never, { subscriberId: 'one' })
    const two = service.subscribeObservability(second as never, { subscriberId: 'two' })
    const three = service.subscribeObservability(third as never, { subscriberId: 'three' })

    expect(one.success).toBe(true)
    expect(two.success).toBe(true)
    expect(three.success).toBe(true)
    expect(() => service.subscribeObservability(fourth as never, { subscriberId: 'four' })).toThrow('E_RATE_LIMITED')
    expect(first.send).toHaveBeenCalledWith('obs:subscribe', expect.any(Array))

    service.unsubscribeObservability({ subscriberId: 'one' })
    service.unsubscribeObservability({ subscriberId: 'two' })
    service.unsubscribeObservability({ subscriberId: 'three' })
    expect(first.removeListener).toHaveBeenCalledWith('destroyed', first.once.mock.calls[0]?.[1])
  })

  it('allows rateClass override only in development mode', () => {
    const previousNodeEnv = process.env.NODE_ENV
    process.env.NODE_ENV = 'development'
    try {
      const service = createRuntimeService(() => null, runtime as never)
      service.listRateLimitChannels()

      expect(service.overrideRateClass({ channel: 'ipc:rate-limit-stats', rateClass: 'low_freq_op', confirmedBy: 'vitest' })).toEqual({
        success: true,
        channel: 'ipc:rate-limit-stats',
        rateClass: 'low_freq_op',
        confirmedBy: 'vitest'
      })
    } finally {
      process.env.NODE_ENV = previousNodeEnv
      resetRateLimits()
    }
  })


  it('returns truthful contract-only status for registered but non-executable channels', () => {
    const service = createRuntimeService(() => null, runtime as never)
    const query = service.invokeContractOnlyChannel({ channel: 'audit:query', payload: { token: 'secret-value' } })
    const destructive = service.invokeContractOnlyChannel({ channel: 'audit:purge' })

    expect(query.success).toBe(false)
    expect(query.status).toBe('contract-only')
    expect(query.code).toBe('E_R8_CONTRACT_ONLY')
    expect(query.executable).toBe(false)
    expect(query.payload).toEqual({ token: '[REDACTED]' })
    expect(destructive.status).toBe('permission-required')
    expect(destructive.code).toBe('E_PERMISSION')
  })

  it('validates payloads through the Zod runtime registry', () => {
    const service = createRuntimeService(() => null, runtime as never)
    const schemas = service.listSchemas()
    const migration = service.migrationStatus()

    expect(service.validatePayload({ schemaName: 'CsvTaskRow', payload: { id: '1', tool: 'codex', prompt: 'go' } }).success).toBe(true)
    const invalid = service.validatePayload({ schemaName: 'CsvTaskRow', payload: { id: '1', tool: 'codex', prompt: '' } })

    expect(invalid.success).toBe(false)
    expect(invalid.errors.some(issue => issue.path === 'prompt')).toBe(true)
    expect(schemas.currentVersion).toBe('1.0.0')
    expect(schemas.schemas.some(schema => schema.schemaName === 'CsvTaskRow')).toBe(true)
    expect(migration.currentVersion).toBe('1.0.0')
    expect(migration.pendingMigrations).toEqual([])
  })

  it('loads strict builtin and user skills without executing skill scripts', async () => {
    const userData = await mkdtemp(join(tmpdir(), 'devhub-skills-'))
    vi.mocked(app.getPath).mockImplementation(() => userData)
    const service = createRuntimeService(() => null, runtime as never)
    const auditSpy = vi.spyOn(auditLogger, 'log').mockImplementation(() => undefined)
    const previousBuiltinEnabled = service.getFeatureFlag('R8.C.skill.builtin')
    service.setFeatureFlag({ flag: 'R8.C.skill.builtin', value: true, confirmedBy: 'vitest' })

    try {
      const builtins = service.listBuiltinSkills()
      expect(builtins.names).toHaveLength(10)
      expect(builtins.names).toContain('code-review')
      expect(builtins.skills.every(skill => skill.builtIn && skill.source === 'builtin')).toBe(true)

      const invalidDir = join(userData, 'skills', 'invalid-skill')
      await mkdir(invalidDir, { recursive: true })
      await writeFile(join(invalidDir, 'SKILL.md'), [
        '---',
        'schemaVersion: "1.0"',
        'name: invalid-skill',
        'description: "missing required fields"',
        '---',
        '# invalid',
        ''
      ].join('\n'), 'utf8')

      const missingScriptDir = join(userData, 'skills', 'missing-script')
      await mkdir(missingScriptDir, { recursive: true })
      await writeFile(join(missingScriptDir, 'SKILL.md'), [
        '---',
        'schemaVersion: "1.0"',
        'name: missing-script',
        'displayName: "Missing Script"',
        'version: "1.0.0"',
        'description: "Valid metadata with a script path that does not exist."',
        'author: "Vitest"',
        'tags: [test]',
        'inputs: []',
        'outputs: []',
        'scriptPath: "./missing.js"',
        'runtime: node',
        'permissions: [fs-read]',
        '---',
        '# Missing Script',
        ''
      ].join('\n'), 'utf8')

      const escapeDir = join(userData, 'skills', 'escape-skill')
      await mkdir(escapeDir, { recursive: true })
      await writeFile(join(escapeDir, 'run.js'), 'console.log(JSON.stringify({ ok: true }))\n', 'utf8')
      await writeFile(join(escapeDir, 'SKILL.md'), [
        '---',
        'schemaVersion: "1.0"',
        'name: escape-skill',
        'displayName: "Escape Skill"',
        'version: "1.0.0"',
        'description: "Valid metadata with a path traversal script reference."',
        'author: "Vitest"',
        'tags: [test]',
        'inputs: []',
        'outputs: []',
        'scriptPath: "../../run.js"',
        'runtime: node',
        'permissions: [fs-read]',
        '---',
        '# Escape Skill',
        ''
      ].join('\n'), 'utf8')

      const absoluteDir = join(userData, 'skills', 'absolute-skill')
      await mkdir(absoluteDir, { recursive: true })
      await writeFile(join(absoluteDir, 'run.js'), 'console.log(JSON.stringify({ ok: true }))\n', 'utf8')
      await writeFile(join(absoluteDir, 'SKILL.md'), [
        '---',
        'schemaVersion: "1.0"',
        'name: absolute-skill',
        'displayName: "Absolute Skill"',
        'version: "1.0.0"',
        'description: "Valid metadata with an absolute script path that must be rejected."',
        'author: "Vitest"',
        'tags: [test]',
        'inputs: []',
        'outputs: []',
        `scriptPath: ${JSON.stringify(join(absoluteDir, 'run.js'))}`,
        'runtime: node',
        'permissions: [fs-read]',
        '---',
        '# Absolute Skill',
        ''
      ].join('\n'), 'utf8')

      const extraFieldValidation = service.validateSkillYaml({ yaml: [
        '---',
        'schemaVersion: "1.0"',
        'name: extra-field',
        'displayName: "Extra Field"',
        'version: "1.0.0"',
        'description: "Strict schema must reject unexpected frontmatter keys."',
        'author: "Vitest"',
        'tags: [test]',
        'inputs: []',
        'outputs: []',
        'scriptPath: "./run.js"',
        'runtime: node',
        'permissions: [fs-read]',
        'unexpected: true',
        '---',
        '# Extra Field',
        ''
      ].join('\n') })
      expect(extraFieldValidation.success).toBe(false)
      expect(extraFieldValidation.error).toContain('Unrecognized')
      const customTagValidation = service.validateSkillYaml({ yaml: [
        '---',
        'schemaVersion: "1.0"',
        'name: custom-tag',
        'displayName: !!js/function "function customTag() { return true }"',
        'version: "1.0.0"',
        'description: "Unsafe YAML custom tags must be rejected before schema load."',
        'author: "Vitest"',
        'tags: [test]',
        'inputs: []',
        'outputs: []',
        'scriptPath: "./run.js"',
        'runtime: node',
        'permissions: [fs-read]',
        '---',
        '# Custom Tag',
        ''
      ].join('\n') })
      expect(customTagValidation.success).toBe(false)

      const validDir = join(userData, 'skills', 'code-review')
      await mkdir(validDir, { recursive: true })
      await writeFile(join(validDir, 'run.js'), 'console.log(JSON.stringify({ ok: true }))\n', 'utf8')
      await writeFile(join(validDir, 'SKILL.md'), [
        '---',
        'schemaVersion: "1.0"',
        'name: code-review',
        'displayName: "User Code Review"',
        'version: "1.0.0"',
        'description: "User override for code review with strict schema."',
        'author: "Vitest"',
        'tags: [review]',
        'inputs:',
        '  - name: file',
        '    type: file',
        '    required: true',
        'outputs:',
        '  - name: report',
        '    type: json',
        'scriptPath: "./run.js"',
        'runtime: node',
        'permissions: [fs-read]',
        '---',
        '# User Code Review',
        ''
      ].join('\n'), 'utf8')

      const listed = await service.listSkills()
      const override = listed.skills.find(skill => skill.name === 'code-review')
      expect(listed.skills.filter(skill => skill.builtIn)).toHaveLength(9)
      expect(override?.source).toBe('user')
      expect(auditSpy).toHaveBeenCalledWith('skill:user-override-builtin', expect.objectContaining({ name: 'code-review' }), 'success', 'user override builtin')
      expect(listed.errors.map(error => error.errorCode)).toEqual(expect.arrayContaining(['E_VALIDATION', 'E_NOT_FOUND']))
      expect(listed.errors.find(error => error.filePath.includes('escape-skill'))?.message).toContain('inside skill directory')
      expect(listed.errors.find(error => error.filePath.includes('absolute-skill'))?.message).toContain('relative to skill directory')

      const externalDir = join(userData, 'external-skill-source')
      await mkdir(externalDir, { recursive: true })
      await writeFile(join(externalDir, 'run.js'), 'console.log(JSON.stringify({ ok: true }))\n', 'utf8')
      await writeFile(join(externalDir, 'SKILL.md'), [
        '---',
        'schemaVersion: "1.0"',
        'name: external-review',
        'displayName: "External Review"',
        'version: "1.0.0"',
        'description: "External local skill installed from a real directory."',
        'author: "Vitest"',
        'tags: [review]',
        'inputs:',
        '  - name: file',
        '    type: file',
        '    required: true',
        'outputs:',
        '  - name: report',
        '    type: json',
        'scriptPath: "./run.js"',
        'runtime: node',
        'permissions: [fs-read]',
        '---',
        '# External Review',
        ''
      ].join('\n'), 'utf8')
      const installed = await service.installSkillFromPath({ sourcePath: externalDir, confirmedBy: 'vitest' })
      expect(installed.success).toBe(true)
      expect(installed.skill?.name).toBe('external-review')
      expect(auditSpy).toHaveBeenCalledWith('skill:install-from-path', expect.objectContaining({ name: 'external-review', confirmedBy: 'vitest' }), 'success')
      expect(await service.uninstallSkill({ name: 'external-review', confirmedBy: 'vitest' })).toMatchObject({ success: true })
      expect(auditSpy).toHaveBeenCalledWith('skill:uninstall', expect.objectContaining({ name: 'external-review', confirmedBy: 'vitest' }), 'success')

      const templates = service.listSkillTemplates()
      expect(templates.map(template => template.templateId)).toEqual(['blank', 'fork-builtin', 'prompt-only', 'script-only', 'full'])
      const invalidEditorYaml = ['schemaVersion: "1.0"', 'name: editor-invalid'].join(String.fromCharCode(10))
      const invalidEditorResult = service.validateSkillEditor({ yaml: invalidEditorYaml, body: '', script: '' })
      expect(invalidEditorResult.valid).toBe(false)
      expect(invalidEditorResult.schemaErrors.some(error => error.path === 'version')).toBe(true)
      const createdFromTemplate = await service.createSkillFromTemplate({ templateId: 'full', name: 'template-skill', displayName: 'Template Skill', confirmedBy: 'vitest' })
      expect(createdFromTemplate.skill.name).toBe('template-skill')
      expect(await service.uninstallSkill({ name: 'template-skill', confirmedBy: 'vitest' })).toMatchObject({ success: true })

      const forked = await service.forkBuiltinSkill({ name: 'security-audit', targetName: 'my-security-audit', confirmedBy: 'vitest' })
      expect(forked.success).toBe(true)
      expect(forked.newSkillPath).toContain('my-security-audit')
      expect(auditSpy).toHaveBeenCalledWith('skill:builtin-fork', expect.objectContaining({ name: 'security-audit', targetName: 'my-security-audit', confirmedBy: 'vitest' }), 'success')
      expect(service.builtinReadme({ name: 'security-audit' }).markdown).toContain('Security Audit Helper')
      expect(await service.uninstallSkill({ name: 'my-security-audit', confirmedBy: 'vitest' })).toMatchObject({ success: true })
    } finally {
      service.setFeatureFlag({ flag: 'R8.C.skill.builtin', value: previousBuiltinEnabled, confirmedBy: 'vitest-restore' })
      auditSpy.mockRestore()
      await rm(userData, { recursive: true, force: true })
    }
  })

  it('streams skill list diffs after local write with 100ms throttling contract', async () => {
    const userData = await mkdtemp(join(tmpdir(), 'devhub-skill-stream-'))
    vi.mocked(app.getPath).mockImplementation(() => userData)
    const mainWindow = {
      isDestroyed: vi.fn(() => false),
      webContents: {
        send: vi.fn()
      }
    }
    const service = createRuntimeService(() => mainWindow as never, runtime as never)
    const serviceInternals = service as unknown as { store: { set: (key: string, value: unknown) => void } }
    serviceInternals.store.set('popouts', [])
    serviceInternals.store.set('monitorPopoutLayouts', {})

    try {
      const result = await service.writeSkill({
        name: 'stream-skill',
        yaml: [
          'schemaVersion: "1.0"',
          'name: stream-skill',
          'displayName: "Stream Skill"',
          'version: "1.0.0"',
          'description: "Local skill used to verify real list-stream payloads."',
          'author: "Vitest"',
          'tags: [stream]',
          'inputs: []',
          'outputs: []',
          'scriptPath: "./run.js"',
          'runtime: node',
          'permissions: [fs-read]'
        ].join('\n'),
        body: '# Stream Skill',
        script: 'console.log(JSON.stringify({ ok: true }))\n',
        confirmedBy: 'vitest'
      })

      expect(result.success).toBe(true)
      await waitUntil(() => mainWindow.webContents.send.mock.calls.some(([channel]) => channel === 'skill:list-stream'))

      const streamCall = mainWindow.webContents.send.mock.calls.find(([channel]) => channel === 'skill:list-stream')
      expect(streamCall).toBeTruthy()
      expect(streamCall?.[1]).toMatchObject({
        source: 'write',
        removed: [],
        errors: []
      })
      expect(streamCall?.[1].skills.some((skill: { name: string }) => skill.name === 'stream-skill')).toBe(true)
      expect(streamCall?.[1].added.some((skill: { name: string }) => skill.name === 'stream-skill')).toBe(true)
    } finally {
      service.dispose()
      await flushAsyncWork()
      await rm(userData, { recursive: true, force: true })
    }
  })

  it('watches user skill files and streams add, change, and unlink diffs', async () => {
    const userData = await mkdtemp(join(tmpdir(), 'devhub-skill-watch-'))
    vi.mocked(app.getPath).mockImplementation(() => userData)
    const mainWindow = {
      isDestroyed: vi.fn(() => false),
      webContents: {
        send: vi.fn()
      }
    }
    const service = createRuntimeService(() => mainWindow as never, runtime as never)
    const skillDir = join(userData, 'skills', 'watched-skill')
    const skillPath = join(skillDir, 'SKILL.md')

    const renderSkill = (description: string) => [
      '---',
      'schemaVersion: "1.0"',
      'name: watched-skill',
      'displayName: "Watched Skill"',
      'version: "1.0.0"',
      `description: ${JSON.stringify(description)}`,
      'author: "Vitest"',
      'tags: [watch]',
      'inputs: []',
      'outputs: []',
      'scriptPath: "./run.js"',
      'runtime: node',
      'permissions: [fs-read]',
      '---',
      '# Watched Skill',
      ''
    ].join('\n')

    try {
      await service.startSkillWatcher({ force: true })
      await mkdir(skillDir, { recursive: true })
      await writeFile(join(skillDir, 'run.js'), 'console.log(JSON.stringify({ ok: true }))\n', 'utf8')
      await writeFile(skillPath, renderSkill('Initial watched skill for real chokidar add event.'), 'utf8')
      await waitUntil(() => mainWindow.webContents.send.mock.calls.some(([channel, payload]) => channel === 'skill:list-stream' && payload.source === 'add'))

      await writeFile(skillPath, renderSkill('Updated watched skill for real chokidar change event.'), 'utf8')
      await waitUntil(() => mainWindow.webContents.send.mock.calls.some(([channel, payload]) => channel === 'skill:list-stream' && payload.source === 'change' && payload.updated.some((skill: { name: string }) => skill.name === 'watched-skill')))

      await rm(skillPath, { force: true })
      await waitUntil(() => mainWindow.webContents.send.mock.calls.some(([channel, payload]) => channel === 'skill:list-stream' && payload.source === 'unlink' && payload.removed.includes('watched-skill')))
    } finally {
      service.dispose()
      await flushAsyncWork()
      await rm(userData, { recursive: true, force: true })
    }
  }, 5000)

  it('honors skill builtin feature flag off without hiding user skills', async () => {
    const userData = await mkdtemp(join(tmpdir(), 'devhub-skill-flag-'))
    vi.mocked(app.getPath).mockImplementation(() => userData)
    const service = createRuntimeService(() => null, runtime as never)
    const skillDir = join(userData, 'skills', 'user-only-skill')
    const previousBuiltinEnabled = service.getFeatureFlag('R8.C.skill.builtin')

    try {
      await mkdir(skillDir, { recursive: true })
      await writeFile(join(skillDir, 'run.js'), 'console.log(JSON.stringify({ ok: true }))\n', 'utf8')
      await writeFile(join(skillDir, 'SKILL.md'), [
        '---',
        'schemaVersion: "1.0"',
        'name: user-only-skill',
        'displayName: "User Only Skill"',
        'version: "1.0.0"',
        'description: "User skill remains available while builtins are disabled."',
        'author: "Vitest"',
        'tags: [user]',
        'inputs: []',
        'outputs: []',
        'scriptPath: "./run.js"',
        'runtime: node',
        'permissions: [fs-read]',
        '---',
        '# User Only Skill',
        ''
      ].join('\n'), 'utf8')

      service.setFeatureFlag({ flag: 'R8.C.skill.builtin', value: false, confirmedBy: 'vitest' })

      expect(service.listBuiltinSkills()).toEqual({ names: [], skills: [] })
      await expect(service.forkBuiltinSkill({ name: 'code-review', targetName: 'disabled-review', confirmedBy: 'vitest' })).resolves.toMatchObject({ success: false, error: 'E_FEATURE_DISABLED' })
      expect(service.builtinReadme({ name: 'code-review' })).toMatchObject({ success: false, error: 'E_FEATURE_DISABLED', markdown: null })
      const listed = await service.listSkills()
      expect(listed.skills.map(skill => skill.name)).toEqual(['user-only-skill'])
      expect(listed.skills[0]?.source).toBe('user')
    } finally {
      service.setFeatureFlag({ flag: 'R8.C.skill.builtin', value: previousBuiltinEnabled, confirmedBy: 'vitest-restore' })
      service.dispose()
      await rm(userData, { recursive: true, force: true })
    }
  })

  it('detects DAG cycles and ready roots', () => {
    const service = createRuntimeService(() => null, runtime as never)

    expect(service.detectDagCycle({ nodes: [{ id: 'a', dependencyIds: ['b'] }, { id: 'b', dependencyIds: ['a'] }] }).hasCycle).toBe(true)
    expect(service.buildDag({ nodes: [{ id: 'root' }, { id: 'child', dependencyIds: ['root'] }] }).ready).toEqual(['root'])
  })

  it('builds, stores, layers, exports, and checks a DAG from a real CSV path', async () => {
    const userData = await mkdtemp(join(tmpdir(), 'devhub-dag-'))
    vi.mocked(app.getPath).mockImplementation(() => userData)
    const service = createRuntimeService(() => null, runtime as never)
    const csvPath = join(userData, 'dag.csv')
    const dagSessionId = `csv-session-${randomUUID()}`

    try {
      await writeFile(csvPath, csvDocument([
        csvRow({ taskId: 'A', taskName: 'A', dependsOn: '', priority: 'P1' }),
        csvRow({ taskId: 'B', taskName: 'B', dependsOn: 'after:A', priority: 'P2' }),
        csvRow({ taskId: 'C', taskName: 'C', dependsOn: 'after:A', priority: 'P2' })
      ]), 'utf8')

      const built = service.buildDag({ sessionId: dagSessionId, csvPath }) as { layers: string[][]; hash?: string }

      expect(built.layers).toEqual([['A'], ['B', 'C']])
      expect(built.hash).toMatch(/^[a-f0-9]{64}$/)
      expect(service.listDagAudit()[0]).toMatchObject({
        type: 'dag:build',
        sessionId: dagSessionId,
        hash: built.hash,
        previousHash: null,
        sequence: 1,
        nodeCount: 3,
        edgeCount: 2,
        warningCount: 0,
        layerCount: 2
      })
      const rebuilt = service.buildDag({ sessionId: dagSessionId, csvPath }) as { hash?: string }
      expect(service.listDagAudit().slice(0, 2)).toEqual([
        expect.objectContaining({ sessionId: dagSessionId, hash: rebuilt.hash, previousHash: built.hash, sequence: 2 }),
        expect.objectContaining({ sessionId: dagSessionId, hash: built.hash, previousHash: null, sequence: 1 })
      ])
      expect(service.dagLayer({ sessionId: dagSessionId, layerIndex: 1 })).toEqual({ taskIds: ['B', 'C'] })
      expect(service.exportDag({ sessionId: dagSessionId, format: 'mermaid' })).toMatchObject({ sessionId: dagSessionId, mimeType: 'text/vnd.mermaid' })
      expect(service.checkDagReady({ sessionId: dagSessionId, taskId: 'B', completedIds: ['A'] })).toMatchObject({ ready: true, blockers: [] })
    } finally {
      await rm(userData, { recursive: true, force: true })
    }
  })


  it('parses real CLI progress lines and stores latest progress plus sessions', () => {
    const service = createRuntimeService(() => null, runtime as never)
    const events = service.parseCliChunk({ tool: 'codex', stream: 'stdout', instanceId: 'codex-test', chunk: 'Step 2/4 running typecheck' })

    expect(events[0].progress).toBe(0.5)
    expect(events[0].phase).toBe('validating')
    expect(service.getCliProgress({ tool: 'codex', limit: 1, instanceId: 'codex-test' }).latest?.line).toContain('Step 2/4')
    expect(service.getCliProgress({ instanceId: 'codex-test' }).progress?.percent).toBe(0.5)
    expect(service.listCliSessions()[0].instanceId).toBe('codex-test')
  })

  it('publishes real CLI parser events to the shared AITaskTracker subscription', () => {
    const forwarded: unknown[][] = []
    const runtimeWithTracker = {
      ...runtime,
      aiTaskTracker: {
        subscribeToCliOutputParser: (source: { subscribe: (listener: (events: readonly unknown[]) => void) => () => void }) => {
          return source.subscribe(events => {
            forwarded.push([...events])
          })
        }
      }
    }
    const service = createRuntimeService(() => null, runtimeWithTracker as never)

    service.parseCliChunk({ tool: 'codex', stream: 'stdout', instanceId: 'codex-shared-tracker', chunk: 'Step 3/4 running typecheck' })

    expect(forwarded[0]?.[0]).toMatchObject({
      tool: 'codex',
      instanceId: 'codex-shared-tracker',
      progress: 0.75,
      phase: 'validating'
    })
    service.dispose()
  })

  it('routes managed AI terminal output through the existing CLI parser with the owner task identity', () => {
    const forwarded: unknown[][] = []
    let taskStartedAt = 1_000
    const sessionId = randomUUID()
    const runtimeWithTracker = {
      ...runtime,
      aiTaskTracker: {
        subscribeToCliOutputParser: (source: { subscribe: (listener: (events: readonly unknown[]) => void) => () => void }) => (
          source.subscribe(events => forwarded.push([...events]))
        ),
        getTaskById: (id: string) => id === 'task-managed-codex'
          ? { id, startTime: taskStartedAt, identitySource: 'managed-terminal', managedSessionId: sessionId }
          : null
      }
    }
    const send = vi.fn()
    const popoutSend = vi.fn()
    const unrelatedPopoutSend = vi.fn()
    const unrelatedTaskPopoutSend = vi.fn()
    const service = createRuntimeService(
      () => ({ isDestroyed: () => false, webContents: { id: 1702, send } }) as never,
      runtimeWithTracker as never
    )
    ;(service as unknown as {
      store: { set: (key: string, value: unknown) => void }
      popoutWindows: Map<string, { isDestroyed: () => boolean; webContents: { id: number; send: typeof popoutSend } }>
    }).store.set('popouts', [{
      windowId: 'ai-task-detail',
      surface: 'ai-task-detail',
      targetId: 'taskId:task-managed-codex#startedAt=1000',
      mode: 'browserwindow',
      route: '/monitor',
      title: 'AI task detail',
      pinned: false,
      bounds: null,
      createdAt: 1,
      bridgeState: 'connected'
    }, {
      windowId: 'unrelated-ai-task',
      surface: 'ai-task-detail',
      targetId: 'taskId:task-other#startedAt=1000',
      mode: 'browserwindow',
      route: '/monitor',
      title: 'Other AI task detail',
      pinned: false,
      bounds: null,
      createdAt: 1,
      bridgeState: 'connected'
    }, {
      windowId: 'unrelated-monitor',
      surface: 'monitor',
      targetId: 'r8-monitor',
      mode: 'browserwindow',
      route: '/monitor',
      title: 'Monitor',
      pinned: false,
      bounds: null,
      createdAt: 1,
      bridgeState: 'connected'
    }, {
      windowId: 'terminal-drawer',
      surface: 'drawer',
      targetId: 'contentId:terminal',
      target: { kind: 'drawer', contentId: 'terminal' },
      mode: 'browserwindow',
      route: '/monitor',
      title: 'Terminal drawer',
      pinned: false,
      bounds: null,
      createdAt: 1,
      bridgeState: 'connected'
    }, {
      windowId: 'notifications-drawer',
      surface: 'drawer',
      targetId: 'contentId:notifications.top',
      mode: 'browserwindow',
      route: '/monitor',
      title: 'Notifications drawer',
      pinned: false,
      bounds: null,
      createdAt: 1,
      bridgeState: 'connected'
    }])
    ;(service as unknown as {
      popoutWindows: Map<string, { isDestroyed: () => boolean; webContents: { id: number; send: typeof popoutSend } }>
    }).popoutWindows.set('ai-task-detail', {
      isDestroyed: () => false,
      webContents: { id: 1703, send: popoutSend }
    })
    ;(service as unknown as {
      popoutWindows: Map<string, { isDestroyed: () => boolean; webContents: { id: number; send: typeof popoutSend } }>
    }).popoutWindows.set('unrelated-monitor', {
      isDestroyed: () => false,
      webContents: { id: 1704, send: unrelatedPopoutSend }
    })
    ;(service as unknown as {
      popoutWindows: Map<string, { isDestroyed: () => boolean; webContents: { id: number; send: typeof popoutSend } }>
    }).popoutWindows.set('unrelated-ai-task', {
      isDestroyed: () => false,
      webContents: { id: 1705, send: unrelatedTaskPopoutSend }
    })
    const session: ManagedTerminalSession = {
      id: sessionId,
      pid: 5252,
      title: 'Managed Codex',
      cwd: 'D:/work',
      ownerTaskId: 'task-managed-codex',
      ownerTaskStartedAt: taskStartedAt,
      shell: 'default',
      launchMode: 'ai-tool',
      toolType: 'codex',
      profileId: null,
      tabId: null,
      stableKey: null,
      cols: 100,
      rows: 30,
      status: 'running',
      createdAt: 1,
      exitedAt: null,
      exitCode: null,
      signal: null
    }
    const managedService = (service as unknown as {
      managedTerminalService: {
        getSession?: (id: string) => ManagedTerminalSession | null
        isOwnedByTaskGeneration?: (sessionId: string, taskId: string, taskStartedAt: number) => boolean
        options: {
          onOutput?: (event: ManagedTerminalOutputEvent) => void
          onExit?: (event: ManagedTerminalExitEvent) => void
        }
      }
    }).managedTerminalService
    managedService.getSession = vi.fn(id => id === sessionId ? session : null)
    managedService.isOwnedByTaskGeneration = vi.fn(() => true)
    managedService.options.onOutput?.({
      sessionId,
      data: 'no renderer subscriber yet\r\n',
      sequence: 0,
      emittedAt: 9
    })
    expect(send).not.toHaveBeenCalled()
    expect(popoutSend).not.toHaveBeenCalled()
    forwarded.length = 0
    service.subscribeManagedTerminal(1702, { sessionId })
    service.subscribeManagedTerminal(1703, { sessionId })

    managedService.options.onOutput?.({
      sessionId,
      data: 'Step 3/4 running typecheck\r\n',
      sequence: 1,
      emittedAt: 10
    })

    expect(send).toHaveBeenCalledWith('terminal:managed-output', expect.objectContaining({ sessionId, sequence: 1 }))
    expect(popoutSend).toHaveBeenCalledWith('terminal:managed-output', expect.objectContaining({ sessionId, sequence: 1 }))
    expect(unrelatedPopoutSend).not.toHaveBeenCalledWith('terminal:managed-output', expect.anything())
    expect(unrelatedTaskPopoutSend).not.toHaveBeenCalledWith('terminal:managed-output', expect.anything())
    expect(forwarded[0]?.[0]).toMatchObject({
      tool: 'codex',
      instanceId: 'task-managed-codex',
      sessionId,
      progress: 0.75,
      phase: 'validating',
      line: '[managed-terminal:validating]'
    })
    expect(JSON.stringify(forwarded[0]?.[0])).not.toContain('Step 3/4')

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    send.mockImplementationOnce(() => { throw new Error('main renderer gone') })
    managedService.options.onOutput?.({
      sessionId,
      data: 'Step 4/4 running typecheck\r\n',
      sequence: 2,
      emittedAt: 11
    })
    expect(popoutSend).toHaveBeenCalledWith('terminal:managed-output', expect.objectContaining({ sessionId, sequence: 2 }))
    expect(forwarded[1]?.[0]).toMatchObject({ progress: 1, line: '[managed-terminal:validating]' })

    managedService.options.onExit?.({
      sessionId,
      exitCode: 0,
      signal: null,
      exitedAt: 20
    })

    expect(send).not.toHaveBeenCalledWith('terminal:managed-exit', expect.anything())
    expect(popoutSend).toHaveBeenCalledWith('terminal:managed-exit', expect.objectContaining({ sessionId, exitCode: 0 }))
    expect(unrelatedPopoutSend).not.toHaveBeenCalledWith('terminal:managed-exit', expect.anything())
    expect(unrelatedTaskPopoutSend).not.toHaveBeenCalledWith('terminal:managed-exit', expect.anything())

    taskStartedAt = 2_000
    managedService.options.onOutput?.({
      sessionId,
      data: 'stale generation output\r\n',
      sequence: 3,
      emittedAt: 21
    })
    managedService.options.onExit?.({
      sessionId,
      exitCode: 0,
      signal: null,
      exitedAt: 22
    })
    expect(send).toHaveBeenCalledTimes(2)
    expect(popoutSend).toHaveBeenCalledTimes(3)
    expect(forwarded).toHaveLength(2)
    service.unsubscribeManagedTerminal(1702, { sessionId })
    service.unsubscribeManagedTerminal(1703, { sessionId })
    taskStartedAt = 1_000
    managedService.options.onOutput?.({
      sessionId,
      data: 'renderer unsubscribed\r\n',
      sequence: 4,
      emittedAt: 23
    })
    expect(send).toHaveBeenCalledTimes(2)
    expect(popoutSend).toHaveBeenCalledTimes(3)
    warnSpy.mockRestore()
  })

  it('removes managed terminal subscriptions as soon as the sender is destroyed', () => {
    const service = createRuntimeService(
      () => ({ isDestroyed: () => false, webContents: { id: 1701, send: vi.fn() } }) as never,
      runtime as never
    )
    const sessionId = randomUUID()
    const sender = new EventEmitter()
    const on = vi.spyOn(sender, 'on')

    service.subscribeManagedTerminal(1701, { sessionId }, sender as never)
    const subscriptions = (service as unknown as {
      managedTerminalStreamSubscriptions: Map<number, Map<string, number>>
    }).managedTerminalStreamSubscriptions
    expect(subscriptions.get(1701)).toEqual(new Map([[sessionId, 1]]))
    expect(on).toHaveBeenCalledWith('destroyed', expect.any(Function))
    expect(on).toHaveBeenCalledWith('render-process-gone', expect.any(Function))
    expect(on).toHaveBeenCalledWith('did-start-navigation', expect.any(Function))

    sender.emit('destroyed')

    expect(subscriptions.has(1701)).toBe(false)
  })

  it('keeps a managed terminal stream subscribed until every same-renderer viewer releases it', () => {
    const service = createRuntimeService(
      () => ({ isDestroyed: () => false, webContents: { id: 1701, send: vi.fn() } }) as never,
      runtime as never
    )
    const sessionId = randomUUID()
    const subscriptions = (service as unknown as {
      managedTerminalStreamSubscriptions: Map<number, Map<string, number>>
    }).managedTerminalStreamSubscriptions

    service.subscribeManagedTerminal(1701, { sessionId })
    service.subscribeManagedTerminal(1701, { sessionId })
    service.unsubscribeManagedTerminal(1701, { sessionId })

    expect(subscriptions.get(1701)?.get(sessionId)).toBe(1)

    service.unsubscribeManagedTerminal(1701, { sessionId })
    expect(subscriptions.has(1701)).toBe(false)
  })

  it('does not carry managed terminal subscriptions across renderer reloads or crashes', () => {
    const service = createRuntimeService(
      () => ({ isDestroyed: () => false, webContents: { id: 1701, send: vi.fn() } }) as never,
      runtime as never
    )
    const sender = new EventEmitter()
    const subscriptions = (service as unknown as {
      managedTerminalStreamSubscriptions: Map<number, Map<string, number>>
    }).managedTerminalStreamSubscriptions
    const firstSessionId = randomUUID()
    const secondSessionId = randomUUID()

    service.subscribeManagedTerminal(1701, { sessionId: firstSessionId }, sender as never)
    sender.emit('did-start-navigation', {}, 'app://reload', false, true)
    expect(subscriptions.has(1701)).toBe(false)

    service.subscribeManagedTerminal(1701, { sessionId: secondSessionId }, sender as never)
    sender.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 })
    expect(subscriptions.has(1701)).toBe(false)
  })

  it('parses ownerless Profile terminal output under the exact managed session identity', () => {
    const forwarded: unknown[][] = []
    const getAllTasks = vi.fn(() => [])
    const getCachedInventorySnapshot = vi.fn(() => [])
    const runtimeWithTracker = {
      ...runtime,
      processScanner: { getCachedInventorySnapshot },
      aiTaskTracker: {
        subscribeToCliOutputParser: (source: { subscribe: (listener: (events: readonly unknown[]) => void) => () => void }) => (
          source.subscribe(events => forwarded.push([...events]))
        ),
        getTaskById: () => null,
        getAllTasks
      }
    }
    const send = vi.fn()
    const service = createRuntimeService(
      () => ({ isDestroyed: () => false, webContents: { id: 1701, send } }) as never,
      runtimeWithTracker as never
    )
    ;(service as unknown as { store: { set: (key: string, value: unknown) => void } }).store.set('popouts', [])
    getAllTasks.mockClear()
    getCachedInventorySnapshot.mockClear()
    const sessionId = randomUUID()
    const session: ManagedTerminalSession = {
      id: sessionId,
      pid: 5353,
      title: 'Profile Codex',
      cwd: 'D:/work',
      ownerTaskId: null,
      shell: 'default',
      launchMode: 'profile',
      toolType: 'codex',
      profileId: 'profile-codex',
      tabId: null,
      stableKey: null,
      cols: 100,
      rows: 30,
      status: 'running',
      createdAt: 1,
      exitedAt: null,
      exitCode: null,
      signal: null
    }
    const managedService = (service as unknown as {
      managedTerminalService: {
        getSession?: (id: string) => ManagedTerminalSession | null
        options: { onOutput?: (event: ManagedTerminalOutputEvent) => void }
      }
    }).managedTerminalService
    managedService.getSession = vi.fn(id => id === sessionId ? session : null)
    service.subscribeManagedTerminal(1701, { sessionId })

    managedService.options.onOutput?.({
      sessionId,
      data: 'Step 1/2 running tests\r\n',
      sequence: 1,
      emittedAt: 10
    })

    expect(send).toHaveBeenCalledWith(
      'terminal:managed-output',
      expect.objectContaining({ sessionId, sequence: 1 })
    )
    expect(forwarded[0]?.[0]).toMatchObject({
      tool: 'codex',
      instanceId: sessionId,
      sessionId,
      progress: 0.5,
      phase: 'validating'
    })
    expect(getAllTasks).not.toHaveBeenCalled()
    expect(getCachedInventorySnapshot).not.toHaveBeenCalled()
    service.dispose()
  })

  it('routes managed PTY and CLI streams only to subscribed terminal drawer popouts', () => {
    const mainSend = vi.fn()
    const terminalDrawerSend = vi.fn()
    const notificationsDrawerSend = vi.fn()
    const service = createRuntimeService(
      () => ({ isDestroyed: () => false, webContents: { id: 1701, send: mainSend } }) as never,
      runtime as never
    )
    const internals = service as unknown as {
      store: { set: (key: string, value: unknown) => void }
      popoutWindows: Map<string, { isDestroyed: () => boolean; webContents: { id: number; send: ReturnType<typeof vi.fn> } }>
      managedTerminalService: {
        getSession: (sessionId: string) => ManagedTerminalSession | null
        options: {
          onOutput?: (event: ManagedTerminalOutputEvent) => void
          onExit?: (event: ManagedTerminalExitEvent) => void
        }
      }
    }
    internals.store.set('popouts', [{
      windowId: 'terminal-drawer',
      surface: 'drawer',
      targetId: 'contentId:terminal',
      target: { kind: 'drawer', contentId: 'terminal' },
      mode: 'browserwindow',
      route: '/panel/drawer',
      title: 'Terminal',
      pinned: false,
      bounds: null,
      createdAt: 1,
      bridgeState: 'connected'
    }, {
      windowId: 'notifications-drawer',
      surface: 'drawer',
      targetId: 'contentId:notifications.top',
      mode: 'browserwindow',
      route: '/panel/drawer',
      title: 'Notifications',
      pinned: false,
      bounds: null,
      createdAt: 1,
      bridgeState: 'connected'
    }])
    internals.popoutWindows.set('terminal-drawer', {
      isDestroyed: () => false,
      webContents: { id: 1705, send: terminalDrawerSend }
    })
    internals.popoutWindows.set('notifications-drawer', {
      isDestroyed: () => false,
      webContents: { id: 1706, send: notificationsDrawerSend }
    })
    const session: ManagedTerminalSession = {
      id: randomUUID(),
      pid: 5353,
      title: 'Project shell',
      cwd: 'D:/project',
      ownerTaskId: null,
      shell: 'default',
      launchMode: 'shell',
      toolType: null,
      profileId: null,
      tabId: null,
      stableKey: null,
      cols: 100,
      rows: 30,
      status: 'running',
      createdAt: 1,
      exitedAt: null,
      exitCode: null,
      signal: null
    }
    vi.spyOn(internals.managedTerminalService, 'getSession').mockImplementation(id => id === session.id ? session : null)
    service.subscribeManagedTerminal(1701, { sessionId: session.id })
    service.subscribeManagedTerminal(1705, { sessionId: session.id })

    internals.managedTerminalService.options.onOutput?.({
      sessionId: session.id,
      data: 'shell output\r\n',
      sequence: 1,
      emittedAt: 10
    })
    internals.managedTerminalService.options.onExit?.({
      sessionId: session.id,
      exitCode: 0,
      signal: null,
      exitedAt: 20
    })

    expect(mainSend).toHaveBeenCalledWith('terminal:managed-output', expect.objectContaining({ sessionId: session.id }))
    expect(terminalDrawerSend).toHaveBeenCalledWith('terminal:managed-output', expect.objectContaining({ sessionId: session.id }))
    expect(terminalDrawerSend).toHaveBeenCalledWith('terminal:managed-exit', expect.objectContaining({ sessionId: session.id }))
    expect(notificationsDrawerSend).not.toHaveBeenCalledWith('terminal:managed-output', expect.anything())
    expect(notificationsDrawerSend).not.toHaveBeenCalledWith('terminal:managed-exit', expect.anything())

    service.parseCliChunk({ tool: 'codex', stream: 'stdout', instanceId: 'task-output', chunk: 'Step 1/2 running tests' })
    expect(mainSend).toHaveBeenCalledWith('cli:event-stream', expect.objectContaining({ instanceId: 'task-output' }))
    expect(terminalDrawerSend).toHaveBeenCalledWith('cli:event-stream', expect.objectContaining({ instanceId: 'task-output' }))
    expect(notificationsDrawerSend).not.toHaveBeenCalledWith('cli:event-stream', expect.anything())
    service.dispose()
  })

  it('limits CLI history and CSV session control to their canonical renderer owners', () => {
    const service = createRuntimeService(
      () => ({ isDestroyed: () => false, webContents: { id: 1701, send: vi.fn() } }) as never,
      runtime as never
    )
    const internals = service as unknown as {
      store: { set: (key: string, value: unknown) => void }
      popoutWindows: Map<string, { isDestroyed: () => boolean; webContents: { id: number; send: ReturnType<typeof vi.fn> } }>
    }
    internals.store.set('popouts', [{
      windowId: 'terminal-drawer',
      surface: 'drawer',
      targetId: 'contentId:terminal',
      target: { kind: 'drawer', contentId: 'terminal' },
      mode: 'browserwindow',
      route: '/panel/drawer',
      title: 'Terminal',
      pinned: false,
      bounds: null,
      createdAt: 1,
      bridgeState: 'connected'
    }, {
      windowId: 'r8-ops',
      surface: 'r8-ops',
      targetId: 'r8-panel-r8-ops',
      target: { kind: 'singleton', surface: 'r8-ops' },
      mode: 'browserwindow',
      route: '/panel/r8-ops',
      title: 'R8 Ops',
      pinned: false,
      bounds: null,
      createdAt: 1,
      bridgeState: 'connected'
    }, {
      windowId: 'notifications-drawer',
      surface: 'drawer',
      targetId: 'contentId:notifications.top',
      target: { kind: 'drawer', contentId: 'notifications.top' },
      mode: 'browserwindow',
      route: '/panel/drawer',
      title: 'Notifications',
      pinned: false,
      bounds: null,
      createdAt: 1,
      bridgeState: 'connected'
    }, {
      windowId: 'forged-terminal-drawer',
      surface: 'drawer',
      targetId: 'contentId:terminal',
      target: { kind: 'drawer', contentId: 'notifications.top' },
      mode: 'browserwindow',
      route: '/panel/drawer',
      title: 'Forged Terminal',
      pinned: false,
      bounds: null,
      createdAt: 1,
      bridgeState: 'connected'
    }])
    for (const [windowId, senderId] of [
      ['terminal-drawer', 1705],
      ['r8-ops', 1707],
      ['notifications-drawer', 1706],
      ['forged-terminal-drawer', 1708]
    ] as const) {
      internals.popoutWindows.set(windowId, {
        isDestroyed: () => false,
        webContents: { id: senderId, send: vi.fn() }
      })
    }
    service.parseCliChunk({ tool: 'codex', stream: 'stdout', instanceId: 'one', chunk: 'Step 1/2' })
    service.parseCliChunk({ tool: 'codex', stream: 'stdout', instanceId: 'two', chunk: 'Step 2/2' })

    expect(service.getCliProgressForSender(1701, { limit: 200 }).count).toBeGreaterThan(1)
    expect(service.getCliProgressForSender(1705, { limit: 200 }).count).toBeGreaterThan(1)
    expect(service.listCliSessionsForSender(1701).length).toBeGreaterThan(0)
    expect(service.listCliSessionsForSender(1705).length).toBeGreaterThan(0)
    expect(service.getCliProgressForSender(1707, { limit: 200, instanceId: 'one' })).toMatchObject({
      count: 1,
      progress: null
    })
    expect(() => service.getCliProgressForSender(1706, { limit: 200 }))
      .toThrow('E_FORBIDDEN:CLI progress sender')
    expect(() => service.getCliProgressForSender(1708, { limit: 200 }))
      .toThrow('E_FORBIDDEN:CLI progress sender')
    expect(() => service.listCliSessionsForSender(1706))
      .toThrow('E_FORBIDDEN:CLI sessions sender')
    expect(() => service.listCliSessionsForSender(1707))
      .toThrow('E_FORBIDDEN:CLI sessions sender')
    expect(() => service.listCliSessionsForSender(1708))
      .toThrow('E_FORBIDDEN:CLI sessions sender')
    const mainCsvSessions = service.listCsvSessionsForSender(1701)
    expect(service.listCsvSessionsForSender(1707)).toEqual(mainCsvSessions)
    for (const senderId of [1705, 1706, 1708]) {
      expect(() => service.listCsvSessionsForSender(senderId))
        .toThrow('E_FORBIDDEN:CSV session sender')
      expect(() => service.pauseCsvSessionForSender(senderId, { sessionId: randomUUID(), confirmedBy: 'vitest' }))
        .toThrow('E_FORBIDDEN:CSV session sender')
      expect(() => service.resumeCsvSessionForSender(senderId, { sessionId: randomUUID(), confirmedBy: 'vitest' }))
        .toThrow('E_FORBIDDEN:CSV session sender')
      expect(() => service.abortCsvSessionForSender(senderId, { sessionId: randomUUID(), confirmedBy: 'vitest' }))
        .toThrow('E_FORBIDDEN:CSV session sender')
    }
  })

  it('limits an AI detail popout to the managed terminal owned by its task', () => {
    const service = createRuntimeService(
      () => ({ isDestroyed: () => false, webContents: { id: 1701, send: vi.fn() } }) as never,
      {
        ...runtime,
        aiTaskTracker: {
          subscribeToCliOutputParser: () => () => undefined,
          getTaskById: (id: string) => ['task-owner', 'task-other'].includes(id)
            ? {
                id,
                startTime: 1_000,
                ...(id === 'task-other'
                  ? {
                      identitySource: 'managed-terminal',
                      managedSessionId: '11111111-1111-4111-8111-111111111111'
                    }
                  : {})
              }
            : null
        }
      } as never
    )
    ;(service as unknown as {
      store: { set: (key: string, value: unknown) => void }
      popoutWindows: Map<string, { isDestroyed: () => boolean; webContents: { id: number; send: ReturnType<typeof vi.fn> } }>
    }).store.set('popouts', [{
      windowId: 'ai-task-detail',
      surface: 'ai-task-detail',
      targetId: 'taskId:task-owner#startedAt=1000',
      mode: 'browserwindow',
      route: '/monitor',
      title: 'AI task detail',
      pinned: false,
      bounds: null,
      createdAt: 1,
      bridgeState: 'connected'
    }, {
      windowId: 'other-ai-task-detail',
      surface: 'ai-task-detail',
      targetId: 'taskId:task-other#startedAt=1000',
      mode: 'browserwindow',
      route: '/monitor',
      title: 'Other AI task detail',
      pinned: false,
      bounds: null,
      createdAt: 1,
      bridgeState: 'connected'
    }, {
      windowId: 'terminal-drawer',
      surface: 'drawer',
      targetId: 'contentId:terminal',
      target: { kind: 'drawer', contentId: 'terminal' },
      mode: 'browserwindow',
      route: '/monitor',
      title: 'Terminal drawer',
      pinned: false,
      bounds: null,
      createdAt: 1,
      bridgeState: 'connected'
    }, {
      windowId: 'notifications-drawer',
      surface: 'drawer',
      targetId: 'contentId:notifications',
      mode: 'browserwindow',
      route: '/monitor',
      title: 'Notifications drawer',
      pinned: false,
      bounds: null,
      createdAt: 1,
      bridgeState: 'connected'
    }])
    ;(service as unknown as {
      popoutWindows: Map<string, { isDestroyed: () => boolean; webContents: { id: number; send: ReturnType<typeof vi.fn> } }>
    }).popoutWindows.set('ai-task-detail', {
      isDestroyed: () => false,
      webContents: { id: 1703, send: vi.fn() }
    })
    ;(service as unknown as {
      popoutWindows: Map<string, { isDestroyed: () => boolean; webContents: { id: number; send: ReturnType<typeof vi.fn> } }>
    }).popoutWindows.set('terminal-drawer', {
      isDestroyed: () => false,
      webContents: { id: 1705, send: vi.fn() }
    })
    ;(service as unknown as {
      popoutWindows: Map<string, { isDestroyed: () => boolean; webContents: { id: number; send: ReturnType<typeof vi.fn> } }>
    }).popoutWindows.set('other-ai-task-detail', {
      isDestroyed: () => false,
      webContents: { id: 1704, send: vi.fn() }
    })
    ;(service as unknown as {
      popoutWindows: Map<string, { isDestroyed: () => boolean; webContents: { id: number; send: ReturnType<typeof vi.fn> } }>
    }).popoutWindows.set('notifications-drawer', {
      isDestroyed: () => false,
      webContents: { id: 1706, send: vi.fn() }
    })
    const ownedSession = {
      id: '11111111-1111-4111-8111-111111111111',
      ownerTaskId: 'task-owner',
      ownerTaskStartedAt: 1_000,
      status: 'running'
    }
    const otherSession = {
      id: '22222222-2222-4222-8222-222222222222',
      ownerTaskId: 'task-other',
      ownerTaskStartedAt: 1_000,
      status: 'running'
    }
    const genericSession = {
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      ownerTaskId: null,
      launchMode: 'shell',
      toolType: null,
      status: 'running'
    }
    const managedService = (service as unknown as {
      managedTerminalService: {
        list: () => { sessions: Array<Record<string, unknown>>; listedAt: number }
        getSession: (sessionId: string) => ManagedTerminalSession | null
        isOwnedByTaskGeneration: (sessionId: string, ownerTaskId: string, startedAt: number) => boolean
      }
    }).managedTerminalService
    vi.spyOn(managedService, 'list').mockReturnValue({
      sessions: [ownedSession, otherSession, genericSession],
      listedAt: 1
    })
    vi.spyOn(managedService, 'getSession').mockImplementation(sessionId => (
      sessionId === ownedSession.id
        ? ownedSession as ManagedTerminalSession
        : sessionId === otherSession.id
          ? otherSession as ManagedTerminalSession
          : sessionId === genericSession.id
            ? genericSession as ManagedTerminalSession
          : null
    ))
    vi.spyOn(managedService, 'isOwnedByTaskGeneration')
      .mockImplementation((sessionId, ownerTaskId, startedAt) => (
        sessionId === ownedSession.id
        && ownerTaskId === 'task-owner'
        && startedAt === 1_000
      ))

    expect(service.listManagedTerminalsForSender(1703).sessions).toEqual([ownedSession])
    expect(() => service.assertManagedTerminalSender(1703, { sessionId: ownedSession.id })).not.toThrow()
    expect(() => service.assertManagedTerminalSender(1703, { sessionId: otherSession.id }))
      .toThrow('E_FORBIDDEN:managed terminal sender')
    expect(service.listManagedTerminalsForSender(1704).sessions).toEqual([otherSession])
    expect(() => service.assertManagedTerminalSender(1704, { sessionId: ownedSession.id }))
      .toThrow('E_FORBIDDEN:managed terminal sender')
    expect(service.listManagedTerminalsForSender(1701).sessions).toEqual([ownedSession, otherSession, genericSession])
    expect(service.listManagedTerminalsForSender(1705).sessions).toEqual([genericSession])
    expect(() => service.assertManagedTerminalSender(1705)).not.toThrow()
    expect(() => service.assertManagedTerminalSender(1705, { sessionId: genericSession.id })).not.toThrow()
    expect(() => service.assertManagedTerminalSender(1705, { sessionId: ownedSession.id }))
      .toThrow('E_FORBIDDEN:managed terminal sender')
    expect(() => service.assertManagedTerminalSender(1705, { ownerTaskId: 'task-owner' }))
      .toThrow('E_FORBIDDEN:managed terminal sender')
    expect(() => service.listManagedTerminalsForSender(1706))
      .toThrow('E_FORBIDDEN:managed terminal sender')
  })

  it('lets the exact AI task popout reuse an ownerless Profile terminal without weakening process generation checks', () => {
    const sessionId = '33333333-3333-4333-8333-333333333333'
    const replacementSessionId = '44444444-4444-4444-8444-444444444444'
    let processRows = [{ pid: 5353, ppid: 1, startTime: 2_000 }]
    const task = {
      id: 'task-profile-managed',
      pid: 5353,
      toolType: 'codex',
      identitySource: 'managed-terminal',
      managedSessionId: sessionId,
      startTime: 2_000
    }
    const getCachedInventorySnapshot = vi.fn(() => processRows)
    const getAllTasks = vi.fn(() => [task])
    const popoutSend = vi.fn()
    const service = createRuntimeService(
      () => ({ isDestroyed: () => false, webContents: { id: 1701, send: vi.fn() } }) as never,
      {
        ...runtime,
        processScanner: {
          getCachedInventorySnapshot
        },
        aiTaskTracker: {
          subscribeToCliOutputParser: () => () => undefined,
          getTaskById: (id: string) => id === task.id ? task : null,
          getAllTasks
        }
      } as never
    )
    ;(service as unknown as {
      store: { set: (key: string, value: unknown) => void }
      popoutWindows: Map<string, { isDestroyed: () => boolean; webContents: { id: number; send: typeof popoutSend } }>
    }).store.set('popouts', [{
      windowId: 'profile-ai-task-detail',
      surface: 'ai-task-detail',
      targetId: `taskId:${task.id}#startedAt=${task.startTime}`,
      mode: 'browserwindow',
      route: '/monitor',
      title: 'Profile AI task detail',
      pinned: false,
      bounds: null,
      createdAt: 1,
      bridgeState: 'connected'
    }])
    ;(service as unknown as {
      popoutWindows: Map<string, { isDestroyed: () => boolean; webContents: { id: number; send: typeof popoutSend } }>
    }).popoutWindows.set('profile-ai-task-detail', {
      isDestroyed: () => false,
      webContents: { id: 1703, send: popoutSend }
    })
    const session: ManagedTerminalSession = {
      id: sessionId,
      pid: task.pid,
      processStartedAt: task.startTime,
      title: 'Profile Codex',
      cwd: 'D:/work',
      ownerTaskId: null,
      shell: 'default',
      launchMode: 'profile',
      toolType: 'codex',
      profileId: 'profile-codex',
      tabId: null,
      stableKey: null,
      cols: 100,
      rows: 30,
      status: 'running',
      createdAt: 1,
      exitedAt: null,
      exitCode: null,
      signal: null
    }
    const managedService = (service as unknown as {
      managedTerminalService: {
        list: () => { sessions: ManagedTerminalSession[]; listedAt: number }
        getSession: (sessionId: string) => ManagedTerminalSession | null
        options: {
          onOutput?: (event: ManagedTerminalOutputEvent) => void
          onExit?: (event: ManagedTerminalExitEvent) => void
        }
      }
    }).managedTerminalService
    vi.spyOn(managedService, 'list').mockReturnValue({ sessions: [session], listedAt: 1 })
    vi.spyOn(managedService, 'getSession').mockImplementation(id => id === sessionId ? session : null)
    const listPopouts = vi.spyOn(service, 'listPopouts')

    expect(service.listManagedTerminalsForSender(1703).sessions).toEqual([session])
    expect(() => service.assertManagedTerminalSender(1703, { sessionId })).not.toThrow()
    expect(listPopouts).toHaveBeenCalledTimes(1)
    listPopouts.mockClear()
    getAllTasks.mockClear()
    getCachedInventorySnapshot.mockClear()
    expect(() => service.assertManagedTerminalSender(1703, { sessionId })).not.toThrow()
    service.subscribeManagedTerminal(1703, { sessionId })
    expect(getAllTasks).not.toHaveBeenCalled()
    expect(getCachedInventorySnapshot).not.toHaveBeenCalled()
    managedService.options.onOutput?.({ sessionId, data: 'ready\r\n', sequence: 1, emittedAt: 10 })
    expect(popoutSend).toHaveBeenCalledWith('terminal:managed-output', expect.objectContaining({ sessionId }))
    expect(listPopouts).not.toHaveBeenCalled()

    task.startTime = 2_001
    expect(service.listManagedTerminalsForSender(1703).sessions).toEqual([])
    expect(() => service.assertManagedTerminalSender(1703, { sessionId }))
      .toThrow('E_FORBIDDEN:managed terminal sender')

    task.startTime = 2_000
    expect(service.listManagedTerminalsForSender(1703).sessions).toEqual([session])
    session.status = 'exited'
    session.exitedAt = 12
    session.exitCode = 0
    managedService.options.onExit?.({ sessionId, exitCode: 0, signal: null, exitedAt: 12 })
    expect(popoutSend).toHaveBeenCalledWith(
      'terminal:managed-exit',
      expect.objectContaining({ sessionId, exitCode: 0 })
    )
    expect(service.listManagedTerminalsForSender(1703).sessions).toEqual([session])
    expect(() => service.assertManagedTerminalSender(1703, { sessionId })).not.toThrow()

    const replacementSession: ManagedTerminalSession = {
      ...session,
      id: replacementSessionId,
      pid: 5454,
      processStartedAt: 3_000,
      status: 'running',
      exitedAt: null,
      exitCode: null
    }
    task.pid = replacementSession.pid
    task.startTime = 3_000
    task.managedSessionId = replacementSessionId
    processRows = [{ pid: replacementSession.pid, ppid: 1, startTime: 3_000 }]
    vi.mocked(managedService.list).mockReturnValue({
      sessions: [session, replacementSession],
      listedAt: 13
    })
    vi.mocked(managedService.getSession).mockImplementation(id => (
      id === sessionId ? session : id === replacementSessionId ? replacementSession : null
    ))
    expect(service.listManagedTerminalsForSender(1703).sessions).toEqual([session])
    expect(() => service.assertManagedTerminalSender(1703, { sessionId: replacementSessionId }))
      .toThrow('E_FORBIDDEN:managed terminal sender')
  })

  it.each([
    { topology: 'direct', sessionPid: 7353, taskStartedAt: 4_000 },
    { topology: 'child', sessionPid: 7252, taskStartedAt: 4_020 }
  ])('delivers the first observed exit of an ownerless $topology managed session to its exact task popout', ({ sessionPid, taskStartedAt }) => {
    const sessionId = '66666666-6666-4666-8666-666666666666'
    const task = {
      id: 'task-ownerless-cold-exit',
      pid: 7353,
      toolType: 'codex',
      identitySource: 'managed-terminal',
      managedSessionId: sessionId,
      startTime: taskStartedAt
    }
    const popoutSend = vi.fn()
    const service = createRuntimeService(
      () => ({ isDestroyed: () => false, webContents: { id: 1701, send: vi.fn() } }) as never,
      {
        ...runtime,
        processScanner: { getCachedInventorySnapshot: () => [] },
        aiTaskTracker: {
          subscribeToCliOutputParser: () => () => undefined,
          getTaskById: (id: string) => id === task.id ? task : null,
          getAllTasks: () => [task]
        }
      } as never
    )
    ;(service as unknown as {
      store: { set: (key: string, value: unknown) => void }
      popoutWindows: Map<string, { isDestroyed: () => boolean; webContents: { id: number; send: typeof popoutSend } }>
    }).store.set('popouts', [{
      windowId: 'ownerless-cold-exit-popout',
      surface: 'ai-task-detail',
      targetId: `taskId:${task.id}#startedAt=${task.startTime}`,
      mode: 'browserwindow',
      route: '/panel/ai-task-detail',
      title: 'Ownerless cold exit',
      pinned: false,
      bounds: null,
      createdAt: 1,
      bridgeState: 'connected'
    }])
    ;(service as unknown as {
      popoutWindows: Map<string, { isDestroyed: () => boolean; webContents: { id: number; send: typeof popoutSend } }>
    }).popoutWindows.set('ownerless-cold-exit-popout', {
      isDestroyed: () => false,
      webContents: { id: 1703, send: popoutSend }
    })
    const session: ManagedTerminalSession = {
      id: sessionId,
      pid: sessionPid,
      processStartedAt: 4_000,
      title: 'Profile Codex',
      cwd: 'D:/work',
      ownerTaskId: null,
      shell: 'default',
      launchMode: 'profile',
      toolType: 'codex',
      profileId: 'profile-codex',
      tabId: null,
      stableKey: null,
      cols: 100,
      rows: 30,
      status: 'running',
      createdAt: 1,
      exitedAt: null,
      exitCode: null,
      signal: null
    }
    const managedService = (service as unknown as {
      managedTerminalService: {
        list: () => { sessions: ManagedTerminalSession[]; listedAt: number }
        getSession: (sessionId: string) => ManagedTerminalSession | null
        options: {
          onOutput?: (event: ManagedTerminalOutputEvent) => void
          onExit?: (event: ManagedTerminalExitEvent) => void
        }
      }
    }).managedTerminalService
    vi.spyOn(managedService, 'list').mockReturnValue({ sessions: [session], listedAt: 20 })
    vi.spyOn(managedService, 'getSession').mockImplementation(id => id === sessionId ? session : null)

    managedService.options.onOutput?.({
      sessionId,
      data: 'not yet attributable while the process inventory is missing',
      sequence: 1,
      emittedAt: 19
    })
    expect(popoutSend).not.toHaveBeenCalled()

    session.status = 'exited'
    session.exitedAt = 20
    session.exitCode = 0
    managedService.options.onOutput?.({
      sessionId,
      data: 'final tail',
      sequence: 2,
      emittedAt: 20
    })
    managedService.options.onExit?.({ sessionId, exitCode: 0, signal: null, exitedAt: 20 })

    expect(popoutSend).not.toHaveBeenCalled()
    expect(service.listManagedTerminalsForSender(1703).sessions).toEqual([session])
    expect(() => service.assertManagedTerminalSender(1703, { sessionId })).not.toThrow()
  })

  it('rejects unrelated-process and ambiguous ownerless Profile terminal bindings', () => {
    const sessionId = '55555555-5555-4555-8555-555555555555'
    const task = {
      id: 'task-profile-ownerless',
      pid: 6353,
      toolType: 'codex',
      identitySource: 'managed-terminal',
      managedSessionId: sessionId,
      startTime: 2_000
    }
    let tasks = [task]
    let processRows = [
      { pid: 6252, ppid: 1, startTime: 1_000 },
      { pid: task.pid, ppid: 1, startTime: task.startTime }
    ]
    const tracker = Object.assign(new EventEmitter(), {
      subscribeToCliOutputParser: () => () => undefined,
      getTaskById: (id: string) => tasks.find(candidate => candidate.id === id) ?? null,
      getAllTasks: () => tasks
    })
    const service = createRuntimeService(
      () => ({ isDestroyed: () => false, webContents: { id: 1701, send: vi.fn() } }) as never,
      {
        ...runtime,
        processScanner: { getCachedInventorySnapshot: () => processRows },
        aiTaskTracker: tracker
      } as never
    )
    const popoutSend = vi.fn()
    ;(service as unknown as {
      store: { set: (key: string, value: unknown) => void }
      popoutWindows: Map<string, { isDestroyed: () => boolean; webContents: { id: number; send: ReturnType<typeof vi.fn> } }>
    }).store.set('popouts', [{
      windowId: 'ownerless-binding-popout',
      surface: 'ai-task-detail',
      targetId: `taskId:${task.id}#startedAt=${task.startTime}`,
      mode: 'browserwindow',
      route: '/monitor',
      title: 'Ownerless binding',
      pinned: false,
      bounds: null,
      createdAt: 1,
      bridgeState: 'connected'
    }])
    ;(service as unknown as {
      popoutWindows: Map<string, { isDestroyed: () => boolean; webContents: { id: number; send: ReturnType<typeof vi.fn> } }>
    }).popoutWindows.set('ownerless-binding-popout', {
      isDestroyed: () => false,
      webContents: { id: 1703, send: popoutSend }
    })
    const session: ManagedTerminalSession = {
      id: sessionId,
      pid: 6252,
      processStartedAt: 1_000,
      title: 'Profile Codex',
      cwd: 'D:/work',
      ownerTaskId: null,
      shell: 'default',
      launchMode: 'profile',
      toolType: 'codex',
      profileId: 'profile-codex',
      tabId: null,
      stableKey: null,
      cols: 100,
      rows: 30,
      status: 'running',
      createdAt: 1,
      exitedAt: null,
      exitCode: null,
      signal: null
    }
    const managedService = (service as unknown as {
      managedTerminalService: {
        list: () => { sessions: ManagedTerminalSession[]; listedAt: number }
        getSession: (sessionId: string) => ManagedTerminalSession | null
        options: { onOutput?: (event: ManagedTerminalOutputEvent) => void }
      }
    }).managedTerminalService
    vi.spyOn(managedService, 'list').mockReturnValue({ sessions: [session], listedAt: 1 })
    vi.spyOn(managedService, 'getSession').mockImplementation(id => id === sessionId ? session : null)

    expect(service.listManagedTerminalsForSender(1703).sessions).toEqual([])
    processRows = [{ pid: task.pid, ppid: session.pid, startTime: task.startTime }]
    expect(service.listManagedTerminalsForSender(1703).sessions).toEqual([session])
    service.subscribeManagedTerminal(1703, { sessionId })

    const parseChunk = vi.spyOn((service as unknown as {
      cliOutputParser: { parseChunk: (input: unknown) => unknown }
    }).cliOutputParser, 'parseChunk')
    const duplicateTask = { ...task, id: 'task-profile-duplicate' }
    tasks = [task, duplicateTask]
    tracker.emit('task-started', duplicateTask)
    popoutSend.mockClear()
    managedService.options.onOutput?.({
      sessionId,
      data: 'must not cross an ambiguous binding\r\n',
      sequence: 1,
      emittedAt: 10
    })
    expect(popoutSend).not.toHaveBeenCalled()
    expect(parseChunk).not.toHaveBeenCalled()
    expect(service.listManagedTerminalsForSender(1703).sessions).toEqual([])
    expect(() => service.assertManagedTerminalSender(1703, { sessionId }))
      .toThrow('E_FORBIDDEN:managed terminal sender')

    tasks = [task]
    tracker.emit('task-completed', { id: duplicateTask.id })
    parseChunk.mockClear()
    popoutSend.mockClear()
    managedService.options.onOutput?.({
      sessionId,
      data: 'unique binding restored\r\n',
      sequence: 2,
      emittedAt: 11
    })
    expect(parseChunk).toHaveBeenCalledOnce()
    expect(parseChunk).toHaveBeenCalledWith(expect.objectContaining({
      instanceId: task.id,
      sessionId
    }))
    expect(popoutSend).toHaveBeenCalledWith(
      'terminal:managed-output',
      expect.objectContaining({ sessionId, sequence: 2 })
    )
  })

  it('derives task-popout managed launches from trusted task identity instead of renderer cwd', async () => {
    const trackedTask = {
      id: 'task-owner',
      pid: 4242,
      toolType: 'codex',
      workingDir: 'D:/trusted/work',
      alias: 'Trusted Codex',
      startTime: 1_000
    }
    const service = createRuntimeService(
      () => ({ isDestroyed: () => false, webContents: { id: 1701, send: vi.fn() } }) as never,
      {
        ...runtime,
        aiTaskTracker: {
          subscribeToCliOutputParser: () => () => undefined,
          getTaskById: (id: string) => id === trackedTask.id ? trackedTask : null,
          getAllTasks: () => [trackedTask],
          getAliasManager: () => ({ getAll: () => [] })
        }
      } as never
    )
    ;(service as unknown as {
      store: { set: (key: string, value: unknown) => void }
      popoutWindows: Map<string, { isDestroyed: () => boolean; webContents: { id: number; send: ReturnType<typeof vi.fn> } }>
    }).store.set('popouts', [{
      windowId: 'ai-task-detail',
      surface: 'ai-task-detail',
      targetId: 'taskId:task-owner#startedAt=1000',
      mode: 'browserwindow',
      route: '/monitor',
      title: 'AI task detail',
      pinned: false,
      bounds: null,
      createdAt: 1,
      bridgeState: 'connected'
    }, {
      windowId: 'terminal-drawer',
      surface: 'drawer',
      targetId: 'contentId:terminal',
      target: { kind: 'drawer', contentId: 'terminal' },
      mode: 'browserwindow',
      route: '/panel/drawer',
      title: 'Terminal',
      pinned: false,
      bounds: null,
      createdAt: 1,
      bridgeState: 'connected'
    }])
    ;(service as unknown as {
      popoutWindows: Map<string, { isDestroyed: () => boolean; webContents: { id: number; send: ReturnType<typeof vi.fn> } }>
    }).popoutWindows.set('ai-task-detail', {
      isDestroyed: () => false,
      webContents: { id: 1703, send: vi.fn() }
    })
    ;(service as unknown as {
      popoutWindows: Map<string, { isDestroyed: () => boolean; webContents: { id: number; send: ReturnType<typeof vi.fn> } }>
    }).popoutWindows.set('terminal-drawer', {
      isDestroyed: () => false,
      webContents: { id: 1705, send: vi.fn() }
    })
    const managedService = (service as unknown as {
      managedTerminalService: {
        create: (input: unknown, metadata?: { ownerTaskStartedAt?: number }) => Promise<unknown>
      }
    }).managedTerminalService
    const create = vi.spyOn(managedService, 'create').mockResolvedValue({ ok: true, available: true })

    await service.createManagedTerminalForSender(1703, {
      cwd: 'C:/forged',
      ownerTaskId: 'task-owner',
      toolType: 'claude-code',
      title: 'Forged title',
      shell: 'bash',
      cols: 100,
      rows: 30,
      confirmedBy: 'vitest'
    })

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        cwd: trackedTask.workingDir,
        ownerTaskId: trackedTask.id,
        toolType: trackedTask.toolType,
        title: trackedTask.alias,
        shell: 'default'
      }),
      { ownerTaskStartedAt: trackedTask.startTime }
    )
    create.mockClear()
    await service.createManagedTerminalForSender(1701, {
      cwd: 'C:/forged-from-main',
      ownerTaskId: 'task-owner',
      toolType: 'claude-code',
      title: 'Forged main title',
      shell: 'bash',
      cols: 100,
      rows: 30,
      confirmedBy: 'vitest'
    })
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        cwd: trackedTask.workingDir,
        ownerTaskId: trackedTask.id,
        toolType: trackedTask.toolType,
        title: trackedTask.alias,
        shell: 'default'
      }),
      { ownerTaskStartedAt: trackedTask.startTime }
    )
    await expect(service.createManagedTerminalForSender(1703, {
      cwd: 'C:/forged',
      ownerTaskId: 'task-other',
      cols: 100,
      rows: 30,
      shell: 'default',
      confirmedBy: 'vitest'
    })).rejects.toThrow('E_FORBIDDEN:managed terminal sender')
    await expect(service.createManagedTerminalForSender(1703, {
      cwd: 'C:/ownerless-from-task-popout',
      cols: 100,
      rows: 30,
      shell: 'default',
      confirmedBy: 'vitest'
    })).rejects.toThrow('E_FORBIDDEN:managed terminal sender')
    create.mockClear()
    await service.createManagedTerminalForSender(1705, {
      cwd: 'D:/generic-shell',
      cols: 100,
      rows: 30,
      shell: 'bash',
      confirmedBy: 'vitest'
    })
    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      cwd: 'D:/generic-shell',
      shell: 'bash'
    }))
    await expect(service.createManagedTerminalForSender(1705, {
      cwd: 'D:/forged-ai',
      toolType: 'codex',
      cols: 100,
      rows: 30,
      shell: 'default',
      confirmedBy: 'vitest'
    })).rejects.toThrow('E_FORBIDDEN:managed terminal sender')
    await expect(service.createPopout({
      surface: 'ai-task-detail',
      targetId: `taskId:${trackedTask.id}#startedAt=${trackedTask.startTime}`,
      mode: 'browserwindow',
      route: '/panel/ai-task-detail'
    }, 1705)).rejects.toThrow('E_FORBIDDEN:AI task popout target')
  })

  it('blocks legacy ConsoleBridge tail reads from AI task popouts', async () => {
    const trackedTask = {
      id: 'task-owner',
      pid: 4242,
      toolType: 'codex',
      startTime: 12_345
    }
    const liveProcesses = [{ pid: trackedTask.pid, startTime: trackedTask.startTime }]
    const service = createRuntimeService(
      () => ({ isDestroyed: () => false, webContents: { id: 1701, send: vi.fn() } }) as never,
      {
        ...runtime,
        scannerCache: {
          getSnapshot: () => ({ processes: { data: liveProcesses } })
        },
        aiTaskTracker: {
          subscribeToCliOutputParser: () => () => undefined,
          getTaskById: (id: string) => id === trackedTask.id ? trackedTask : null
        }
      } as never
    )
    ;(service as unknown as {
      store: { set: (key: string, value: unknown) => void }
      popoutWindows: Map<string, { isDestroyed: () => boolean; webContents: { id: number; send: ReturnType<typeof vi.fn> } }>
    }).store.set('popouts', [{
      windowId: 'ai-task-detail',
      surface: 'ai-task-detail',
      targetId: 'taskId:task-owner#startedAt=12345',
      mode: 'browserwindow',
      route: '/monitor',
      title: 'AI task detail',
      pinned: false,
      bounds: null,
      createdAt: 1,
      bridgeState: 'connected'
    }, {
      windowId: 'terminal-drawer',
      surface: 'drawer',
      targetId: 'contentId:terminal',
      target: { kind: 'drawer', contentId: 'terminal' },
      mode: 'browserwindow',
      route: '/panel/drawer',
      title: 'Terminal',
      pinned: false,
      bounds: null,
      createdAt: 1,
      bridgeState: 'connected'
    }])
    ;(service as unknown as {
      popoutWindows: Map<string, { isDestroyed: () => boolean; webContents: { id: number; send: ReturnType<typeof vi.fn> } }>
    }).popoutWindows.set('ai-task-detail', {
      isDestroyed: () => false,
      webContents: { id: 1703, send: vi.fn() }
    })
    ;(service as unknown as {
      popoutWindows: Map<string, { isDestroyed: () => boolean; webContents: { id: number; send: ReturnType<typeof vi.fn> } }>
    }).popoutWindows.set('terminal-drawer', {
      isDestroyed: () => false,
      webContents: { id: 1705, send: vi.fn() }
    })
    const bridge = (service as unknown as {
      consoleBridgeClient: { readTail: (input: unknown) => Promise<unknown> }
    }).consoleBridgeClient
    const readTail = vi.spyOn(bridge, 'readTail').mockResolvedValue({ ok: true, pid: trackedTask.pid, text: '' })

    await expect(service.consoleReadTailForSender(1703, { pid: trackedTask.pid }))
      .rejects.toThrow('E_FORBIDDEN:console read target')
    await expect(service.consoleReadTailForSender(1703, { pid: 9999 }))
      .rejects.toThrow('E_FORBIDDEN:console read target')
    await expect(service.consoleReadTailForSender(1705, { pid: trackedTask.pid }))
      .rejects.toThrow('E_FORBIDDEN:console read target')
    await expect(service.consoleReadTailForSender(1701, { pid: 9999 }))
      .resolves.toMatchObject({ ok: true })
    expect(readTail).toHaveBeenCalledOnce()
  })

  it('builds request-continue gates from the owned PTY buffer without polling an external console', async () => {
    const service = createRuntimeService()
    const internals = service as unknown as {
      managedTerminalService: {
        read: (input: unknown) => unknown
      }
      consoleBridgeClient: {
        readTail: (input: unknown) => Promise<unknown>
      }
      buildRequestContinueGateInputs: (
        instance: { pid: number },
        config: ReturnType<R8RuntimeService['getRequestContinueConfig']>,
        managedSessionId: string
      ) => Promise<{ readAvailable: boolean }>
    }
    const managedRead = vi.spyOn(internals.managedTerminalService, 'read').mockReturnValue({
      ok: true,
      sessionId: 'managed-request-continue',
      text: 'retrying now',
      sequence: 1
    })
    const externalRead = vi.spyOn(internals.consoleBridgeClient, 'readTail')
    const result = await internals.buildRequestContinueGateInputs(
      { pid: 4242 },
      { ...service.getRequestContinueConfig(), idleSampleCount: 1 },
      'managed-request-continue'
    )

    expect(result.readAvailable).toBe(true)
    expect(managedRead).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 'managed-request-continue'
    }))
    expect(externalRead).not.toHaveBeenCalled()
  })

  it('binds request-continue arm, countdown revalidation, and final write to one managed process generation', async () => {
    const managedSessionId = '11111111-1111-4111-8111-111111111111'
    const processStartedAt = 1_234_567
    const liveProcesses = [{ pid: 4242, ppid: 1, startTime: processStartedAt, startTimeReal: processStartedAt }]
    const trackedTask = {
      id: 'managed-ai-task',
      pid: 4242,
      startTime: processStartedAt,
      toolType: 'codex',
      identitySource: 'managed-terminal',
      managedSessionId,
      workingDir: 'D:/managed'
    }
    const trackedTasks = [trackedTask]
    const runtimeWithManagedTask = {
      ...runtime,
      processScanner: {
        getCachedInventorySnapshot: () => liveProcesses
      },
      aiTaskTracker: {
        subscribeToCliOutputParser: () => () => undefined,
        getTaskById: (id: string) => trackedTasks.find(task => task.id === id) ?? null,
        getAllTasks: () => trackedTasks
      }
    }
    const service = createRuntimeService(() => null, runtimeWithManagedTask as never)
    const internals = service as unknown as {
      managedTerminalService: {
        getSession: (sessionId: string) => unknown
        write: (input: unknown) => unknown
      }
      buildRequestContinueGateInputs: () => Promise<unknown>
      runRequestContinueCountdown: () => Promise<{ cancelled: boolean }>
      markTaskAwaitingHuman: (input: unknown) => unknown
      getWatchdogActionExecutor: () => {
        execute: (event: unknown, instances: readonly unknown[]) => Promise<{ steps: Array<{ kind: string; status: string }> }>
      }
    }
    const managedSession: ManagedTerminalSession = {
      id: managedSessionId,
      pid: 4242,
      title: 'Managed Codex',
      cwd: 'D:/managed',
      ownerTaskId: null,
      shell: 'default',
      launchMode: 'ai-tool',
      toolType: 'codex',
      profileId: null,
      tabId: null,
      stableKey: null,
      cols: 100,
      rows: 30,
      status: 'running',
      createdAt: processStartedAt,
      processStartedAt,
      exitedAt: null,
      exitCode: null,
      signal: null
    }
    vi.spyOn(internals.managedTerminalService, 'getSession').mockImplementation(sessionId => (
      sessionId === managedSessionId ? managedSession : null
    ))
    const managedWrite = vi.spyOn(internals.managedTerminalService, 'write').mockReturnValue({
      ok: true,
      sessionId: managedSessionId,
      session: managedSession
    })
    vi.spyOn(internals, 'buildRequestContinueGateInputs').mockResolvedValue({
      spinnerPresent: false,
      cpuPct: 0,
      contentBusy: false,
      readTail: 'Waiting for input',
      readAvailable: true,
      idleResamples: [0],
      whitelisted: true,
      countdownCompleted: true
    })
    let countdownCount = 0
    vi.spyOn(internals, 'runRequestContinueCountdown').mockImplementation(async () => {
      countdownCount += 1
      if (countdownCount === 1) {
        liveProcesses[0].startTime += 1
        liveProcesses[0].startTimeReal += 1
      }
      return { cancelled: false }
    })
    const taskRun = {
      runId: 'managed-run',
      taskId: trackedTask.id,
      row: { id: trackedTask.id, tool: 'codex', allow_inject: true },
      status: 'running',
      attempts: 0,
      attemptCount: 0,
      maxRetry: 0,
      queuedAt: 1,
      startedAt: 1,
      endedAt: null,
      retryBackoffMs: null,
      nextRetryAt: null,
      exitCode: null,
      error: null,
      errorCode: null,
      errorMessage: null,
      parallelGroup: null,
      artifactsPath: null,
      injectActionId: null,
      recordingId: null
    }
    vi.spyOn(service, 'listTasks').mockReturnValue([taskRun] as never)
    vi.spyOn(internals, 'markTaskAwaitingHuman').mockReturnValue(taskRun)
    vi.spyOn(service, 'emitNotification').mockResolvedValue({ id: 'request-continue-note' } as never)
    const genericInject = vi.spyOn(service, 'executeInject')
    service.setFeatureFlag({ flag: 'R9.F1.requestContinue', value: true, confirmedBy: 'vitest' })
    service.setRequestContinueConfig({
      enabled: true,
      injectDelayMs: 0,
      debounceMs: 0,
      idleSampleCount: 1,
      idleResampleIntervalMs: 0,
      cooldownMs: 0,
      confirmedBy: 'vitest'
    })
    const instance = {
      instanceId: trackedTask.id,
      pid: trackedTask.pid,
      processStartedAt,
      alias: 'managed-codex',
      tool: 'codex',
      mode: 'lenient',
      perPhase: { receivingInputMs: 1, thinkingMs: 1, runningMs: 1, awaitingHumanMs: 1 },
      enabledSources: ['stdout'],
      graceUntil: 0,
      state: 'stuck',
      consecutiveStuckCount: 1,
      lastHeartbeatAt: 0,
      lastAcceptedHeartbeatAt: 0,
      actionPolicy: 'human-intervention',
      phase: 'awaiting-human',
      createdAt: processStartedAt
    }
    const executor = internals.getWatchdogActionExecutor()
    managedSession.ownerTaskId = 'different-task'
    managedSession.ownerTaskStartedAt = processStartedAt
    expect(service.armRequestContinue({
      taskKey: trackedTask.id,
      armState: 'awaiting-human',
      confirmedBy: 'vitest'
    })).toMatchObject({ transition: { kind: 'rejected' }, entry: null })

    managedSession.ownerTaskId = null
    managedSession.ownerTaskStartedAt = undefined
    trackedTasks.push({ ...trackedTask, id: 'ambiguous-managed-ai-task' })
    expect(service.armRequestContinue({
      taskKey: trackedTask.id,
      armState: 'awaiting-human',
      confirmedBy: 'vitest'
    })).toMatchObject({ transition: { kind: 'rejected' }, entry: null })
    trackedTasks.pop()

    expect(service.armRequestContinue({
      taskKey: trackedTask.id,
      armState: 'awaiting-human',
      confirmedBy: 'vitest'
    })).toMatchObject({ transition: { kind: 'armed' } })

    const staleResult = await executor.execute({
      eventId: 'request-continue-stale-generation',
      type: 'action-taken',
      at: 1,
      instanceId: trackedTask.id,
      processStartedAt,
      data: { action: 'human-intervention', reason: 'stalled' }
    }, [instance])

    expect(staleResult.steps).toContainEqual(expect.objectContaining({ kind: 'inject', status: 'skipped' }))
    expect(managedWrite).not.toHaveBeenCalled()
    expect(genericInject).not.toHaveBeenCalled()

    liveProcesses[0].startTime = processStartedAt
    liveProcesses[0].startTimeReal = processStartedAt
    expect(service.armRequestContinue({
      taskKey: trackedTask.id,
      armState: 'awaiting-human',
      confirmedBy: 'vitest'
    })).toMatchObject({ transition: { kind: 'armed' } })
    await executor.execute({
      eventId: 'request-continue-current-generation',
      type: 'action-taken',
      at: 2,
      instanceId: trackedTask.id,
      processStartedAt,
      data: { action: 'human-intervention', reason: 'stalled' }
    }, [instance])

    expect(managedWrite).toHaveBeenCalledOnce()
    expect(managedWrite).toHaveBeenCalledWith({
      sessionId: managedSessionId,
      data: '请继续\r'
    })
    expect(genericInject).not.toHaveBeenCalled()

    trackedTask.managedSessionId = '22222222-2222-4222-8222-222222222222'
    await executor.execute({
      eventId: 'request-continue-replaced-managed-session',
      type: 'action-taken',
      at: 3,
      instanceId: trackedTask.id,
      processStartedAt,
      data: { action: 'human-intervention', reason: 'stalled' }
    }, [instance])
    expect(managedWrite).toHaveBeenCalledOnce()

    trackedTask.managedSessionId = managedSessionId
    expect(service.armRequestContinue({
      taskKey: trackedTask.id,
      armState: 'awaiting-human',
      confirmedBy: 'vitest'
    })).toMatchObject({ transition: { kind: 'armed' } })
    service.disarmRequestContinue({
      taskKey: trackedTask.id,
      reason: 'user-disabled',
      confirmedBy: 'vitest'
    })
    await executor.execute({
      eventId: 'request-continue-explicitly-disarmed',
      type: 'action-taken',
      at: 4,
      instanceId: trackedTask.id,
      processStartedAt,
      data: { action: 'human-intervention', reason: 'stalled' }
    }, [instance])
    expect(managedWrite).toHaveBeenCalledOnce()

    trackedTask.identitySource = 'process'
    expect(service.armRequestContinue({
      taskKey: trackedTask.id,
      armState: 'awaiting-human',
      confirmedBy: 'vitest'
    })).toMatchObject({
      transition: {
        kind: 'rejected',
        reason: expect.stringContaining('E_MANAGED_TERMINAL_REQUIRED')
      },
      entry: null
    })
  })

  it('fails closed unless Codex launch, profile, process generation, and session UUID provenance all match', async () => {
    const trackedTask: {
      id: string
      pid: number
      toolType: 'codex'
      workingDir: string
      profileId?: string
      codexSessionId?: string
      identitySource: string
      startTime: number
    } = {
      id: 'task-profiled-codex',
      pid: 4242,
      toolType: 'codex',
      workingDir: 'D:/trusted/work',
      profileId: 'profile-codex',
      identitySource: 'profile',
      startTime: 10_000
    }
    let exactProcessInventory: Array<{ pid: number; ppid: number; startTime: number }> = []
    const service = createRuntimeService(
      () => ({ isDestroyed: () => false, webContents: { id: 1701, send: vi.fn() } }) as never,
      {
        ...runtime,
        aiTaskTracker: {
          subscribeToCliOutputParser: () => () => undefined,
          getTaskById: (id: string) => id === trackedTask.id ? trackedTask : null,
          getAllTasks: () => [trackedTask],
          getAliasManager: () => ({ getAll: () => [] })
        },
        processScanner: {
          getCachedInventorySnapshot: () => exactProcessInventory
        }
      } as never
    )
    const profileService = (service as unknown as {
      profileService: { get: (id: string) => unknown }
    }).profileService
    const getProfile = vi.spyOn(profileService, 'get')

    const profileId = trackedTask.profileId
    delete trackedTask.profileId
    trackedTask.identitySource = 'launch-record'
    await expect(service.resumeCodexManagedTerminal({
      ownerTaskId: trackedTask.id,
      cols: 100,
      rows: 30,
      confirmedBy: 'vitest'
    })).resolves.toMatchObject({ ok: false, error: 'E_CODEX_PROFILE_PROVENANCE_UNAVAILABLE' })
    trackedTask.profileId = profileId
    trackedTask.identitySource = 'profile'

    await expect(service.resumeCodexManagedTerminal({
      ownerTaskId: trackedTask.id,
      cols: 100,
      rows: 30,
      confirmedBy: 'vitest'
    })).resolves.toMatchObject({ ok: false, error: 'E_CODEX_PROFILE_PROVENANCE_UNAVAILABLE' })
    expect(getProfile).not.toHaveBeenCalled()

    trackedTask.identitySource = 'launch-record'
    const launchRecords = [{
      id: 'profile-launch',
      source: 'profile',
      alias: 'Codex profile launch',
      pid: trackedTask.pid,
      terminalPid: null,
      processStartedAt: trackedTask.startTime,
      toolType: trackedTask.toolType,
      tool: 'codex',
      cwd: trackedTask.workingDir,
      profileId: trackedTask.profileId,
      profileConfigDir: 'D:/profiles/codex',
      codexSessionId: undefined as string | undefined,
      createdAt: trackedTask.startTime,
      updatedAt: trackedTask.startTime
    }]
    ;(service as unknown as {
      listAliveTerminalLaunchRecords: () => unknown[]
    }).listAliveTerminalLaunchRecords = () => launchRecords

    launchRecords[0].source = 'terminal'
    await expect(service.resumeCodexManagedTerminal({
      ownerTaskId: trackedTask.id,
      cols: 100,
      rows: 30,
      confirmedBy: 'vitest'
    })).resolves.toMatchObject({ ok: false, error: 'E_CODEX_PROFILE_PROVENANCE_UNAVAILABLE' })
    launchRecords[0].source = 'profile'

    launchRecords[0].processStartedAt = trackedTask.startTime + 1
    await expect(service.resumeCodexManagedTerminal({
      ownerTaskId: trackedTask.id,
      cols: 100,
      rows: 30,
      confirmedBy: 'vitest'
    })).resolves.toMatchObject({ ok: false, error: 'E_CODEX_PROFILE_PROVENANCE_UNAVAILABLE' })
    launchRecords[0].processStartedAt = trackedTask.startTime

    await expect(service.resumeCodexManagedTerminal({
      ownerTaskId: trackedTask.id,
      cols: 100,
      rows: 30,
      confirmedBy: 'vitest'
    })).resolves.toMatchObject({ ok: false, error: 'E_CODEX_SESSION_BINDING_UNAVAILABLE' })

    const sessionId = '019fa56b-4a24-7932-a83b-111111111111'
    trackedTask.codexSessionId = sessionId
    launchRecords[0].codexSessionId = sessionId

    getProfile.mockReturnValueOnce(null)
    await expect(service.resumeCodexManagedTerminal({
      ownerTaskId: trackedTask.id,
      cols: 100,
      rows: 30,
      confirmedBy: 'vitest'
    })).resolves.toMatchObject({ ok: false, error: 'E_CODEX_PROFILE_PROVENANCE_UNAVAILABLE' })

    getProfile.mockReturnValueOnce({
      id: trackedTask.profileId,
      targetCli: 'codex',
      updatedAt: trackedTask.startTime - 1
    })
    await expect(service.resumeCodexManagedTerminal({
      ownerTaskId: trackedTask.id,
      cols: 100,
      rows: 30,
      confirmedBy: 'vitest'
    })).resolves.toMatchObject({ ok: false, error: 'E_CODEX_PROFILE_PROVENANCE_UNAVAILABLE' })

    getProfile.mockReturnValueOnce({
      id: trackedTask.profileId,
      targetCli: 'codex',
      configDir: 'D:/profiles/codex',
      updatedAt: trackedTask.startTime + 1
    })
    await expect(service.resumeCodexManagedTerminal({
      ownerTaskId: trackedTask.id,
      cols: 100,
      rows: 30,
      confirmedBy: 'vitest'
    })).resolves.toMatchObject({ ok: false, error: 'E_CODEX_PROFILE_PROVENANCE_UNAVAILABLE' })

    getProfile.mockReturnValueOnce({
      id: trackedTask.profileId,
      targetCli: 'codex',
      configDir: 'D:/profiles/codex-other',
      updatedAt: trackedTask.startTime - 1
    })
    await expect(service.resumeCodexManagedTerminal({
      ownerTaskId: trackedTask.id,
      cols: 100,
      rows: 30,
      confirmedBy: 'vitest'
    })).resolves.toMatchObject({ ok: false, error: 'E_CODEX_PROFILE_PROVENANCE_UNAVAILABLE' })

    const managedTerminalService = (service as unknown as {
      managedTerminalService: {
        resumeCodex: (input: unknown) => Promise<unknown>
      }
    }).managedTerminalService
    const resumeCodex = vi.spyOn(managedTerminalService, 'resumeCodex').mockResolvedValue({
      ok: true,
      available: true
    })
    const shellPid = 4000
    const intermediatePid = 4100
    const shellStartedAt = trackedTask.startTime - 1_000
    launchRecords[0].pid = shellPid
    launchRecords[0].processStartedAt = shellStartedAt
    exactProcessInventory = [
      { pid: shellPid, ppid: 100, startTime: shellStartedAt },
      { pid: intermediatePid, ppid: shellPid, startTime: trackedTask.startTime + 1_000 },
      { pid: trackedTask.pid, ppid: intermediatePid, startTime: trackedTask.startTime }
    ]
    await expect(service.resumeCodexManagedTerminal({
      ownerTaskId: trackedTask.id,
      cols: 100,
      rows: 30,
      confirmedBy: 'vitest'
    })).resolves.toMatchObject({ ok: false, error: 'E_CODEX_PROFILE_PROVENANCE_UNAVAILABLE' })

    exactProcessInventory = [
      { pid: shellPid, ppid: 100, startTime: shellStartedAt },
      { pid: intermediatePid, ppid: shellPid, startTime: trackedTask.startTime - 500 },
      { pid: trackedTask.pid, ppid: intermediatePid, startTime: trackedTask.startTime }
    ]
    getProfile.mockReturnValueOnce({
      id: trackedTask.profileId,
      targetCli: 'codex',
      configDir: 'D:/profiles/codex',
      updatedAt: trackedTask.startTime - 1
    })
    await expect(service.resumeCodexManagedTerminal({
      ownerTaskId: trackedTask.id,
      cols: 100,
      rows: 30,
      confirmedBy: 'vitest'
    })).resolves.toMatchObject({ ok: true })
    expect(resumeCodex).toHaveBeenCalledWith(expect.objectContaining({
      sessionId,
      cwd: trackedTask.workingDir,
      codexHome: 'D:/profiles/codex'
    }))
  })

  it('rejects forged owners and stale managed sessions after a task process generation changes', async () => {
    const trackedTasks = new Map([
      ['task-owner', { id: 'task-owner', startTime: 1_000, identitySource: 'managed-terminal' }],
      ['task-other', { id: 'task-other', startTime: 1_000, identitySource: 'managed-terminal' }]
    ])
    const service = createRuntimeService(
      () => ({ isDestroyed: () => false, webContents: { id: 1701, send: vi.fn() } }) as never,
      {
        ...runtime,
        aiTaskTracker: {
          subscribeToCliOutputParser: () => () => undefined,
          getTaskById: (id: string) => trackedTasks.get(id) ?? null
        }
      } as never
    )
    ;(service as unknown as {
      store: { set: (key: string, value: unknown) => void }
      popoutWindows: Map<string, { isDestroyed: () => boolean; webContents: { id: number; send: ReturnType<typeof vi.fn> } }>
    }).store.set('popouts', [{
      windowId: 'ai-task-detail',
      surface: 'ai-task-detail',
      targetId: 'taskId:task-owner#startedAt=1000',
      mode: 'browserwindow',
      route: '/monitor',
      title: 'AI task detail',
      pinned: false,
      bounds: null,
      createdAt: 1,
      bridgeState: 'connected'
    }])
    ;(service as unknown as {
      popoutWindows: Map<string, { isDestroyed: () => boolean; webContents: { id: number; send: ReturnType<typeof vi.fn> } }>
    }).popoutWindows.set('ai-task-detail', {
      isDestroyed: () => false,
      webContents: { id: 1703, send: vi.fn() }
    })

    await expect(service.createPopout({
      surface: 'ai-task-detail',
      targetId: 'taskId:task-other#startedAt=1000',
      mode: 'browserwindow',
      route: '/panel/ai-task-detail'
    }, 1703)).rejects.toThrow('E_FORBIDDEN:AI task popout target')
    await expect(service.createPopout({
      surface: 'ai-task-detail',
      targetId: 'taskId:missing',
      mode: 'browserwindow',
      route: '/panel/ai-task-detail'
    }, 1701)).rejects.toThrow('E_NOT_FOUND:AI task popout target')
    await expect(service.createPopout({
      surface: 'ai-task-detail',
      targetId: 'taskId:missing',
      mode: 'browserwindow',
      route: '/panel/ai-task-detail'
    })).rejects.toThrow('E_NOT_FOUND:AI task popout target')
    await expect(service.createPopout({
      surface: 'ai-task-detail',
      targetId: 'taskId:task-owner#startedAt=999',
      mode: 'browserwindow',
      route: '/panel/ai-task-detail'
    }, 1701)).rejects.toThrow('E_STALE:AI task popout target')
    const managedTerminalService = (service as unknown as {
      managedTerminalService: {
        list: () => { sessions: Array<Record<string, unknown>>; listedAt: number }
        getSession: (sessionId: string) => ManagedTerminalSession | null
        isOwnedByTaskGeneration: (sessionId: string, ownerTaskId: string, startedAt: number) => boolean
      }
    }).managedTerminalService
    vi.spyOn(managedTerminalService, 'list').mockReturnValue({
      sessions: [{ id: 'managed-old', ownerTaskId: 'task-owner', ownerTaskStartedAt: 1_000, status: 'running' }],
      listedAt: Date.now()
    })
    vi.spyOn(managedTerminalService, 'getSession').mockReturnValue({
      id: 'managed-old',
      ownerTaskId: 'task-owner',
      ownerTaskStartedAt: 1_000,
      status: 'running'
    } as ManagedTerminalSession)
    const isOwned = vi.spyOn(managedTerminalService, 'isOwnedByTaskGeneration')
      .mockImplementation((_sessionId, ownerTaskId, startedAt) => (
        ownerTaskId === 'task-owner' && startedAt === 1_000
      ))

    expect(service.listManagedTerminalsForSender(1703).sessions).toHaveLength(1)
    expect(() => service.assertManagedTerminalSender(1703, { sessionId: 'managed-old' })).not.toThrow()
    expect(() => service.assertManagedTerminalSender(1701, { sessionId: 'managed-old' })).not.toThrow()

    trackedTasks.get('task-owner')!.startTime = 2_000
    expect(() => service.armRequestContinue({
      taskKey: 'task-owner',
      armState: 'awaiting-human',
      confirmedBy: 'vitest'
    }, 1703)).toThrow('E_FORBIDDEN:AI task generation sender')
    expect(() => service.disarmRequestContinue({
      taskKey: 'task-owner',
      reason: 'user-disabled',
      confirmedBy: 'vitest'
    }, 1703)).toThrow('E_FORBIDDEN:AI task generation sender')
    expect(service.listManagedTerminalsForSender(1703).sessions).toEqual([])
    expect(() => service.assertManagedTerminalSender(1703, { sessionId: 'managed-old' }))
      .toThrow('E_FORBIDDEN:managed terminal sender')
    expect(() => service.assertManagedTerminalSender(1701, { sessionId: 'managed-old' }))
      .toThrow('E_FORBIDDEN:managed terminal sender')
    expect(isOwned).toHaveBeenCalledWith('managed-old', 'task-owner', 2_000)
  })

  it('requires the exact task process generation in a newly detached AI detail target', async () => {
    const task = { id: 'task-generation-bound', startTime: 4_321, identitySource: 'managed-terminal' }
    const service = createRuntimeService(
      () => ({ isDestroyed: () => false, webContents: { id: 1701, send: vi.fn() } }) as never,
      {
        ...runtime,
        aiTaskTracker: {
          subscribeToCliOutputParser: () => () => undefined,
          getTaskById: (id: string) => id === task.id ? task : null
        }
      } as never
    )

    await expect(service.createPopout({
      surface: 'ai-task-detail',
      targetId: `taskId:${task.id}`,
      mode: 'browserwindow',
      route: '/panel/ai-task-detail'
    }, 1701)).rejects.toThrow('E_STALE:AI task popout target')
    await expect(service.createPopout({
      surface: 'ai-task-detail',
      targetId: `taskId:${task.id}#startedAt=${task.startTime}`,
      mode: 'browserwindow',
      route: '/panel/ai-task-detail'
    }, 1701)).resolves.toMatchObject({
      targetId: `taskId:${task.id}#startedAt=${task.startTime}`
    })
  })

  it('rejects an external AI detail popout because external sessions only recall their native HWND', async () => {
    const task = { id: 'task-external-recall-only', startTime: 4_322, identitySource: 'process' }
    const service = createRuntimeService(
      () => ({ isDestroyed: () => false, webContents: { id: 1701, send: vi.fn() } }) as never,
      {
        ...runtime,
        aiTaskTracker: {
          subscribeToCliOutputParser: () => () => undefined,
          getTaskById: (id: string) => id === task.id ? task : null
        }
      } as never
    )

    await expect(service.createPopout({
      surface: 'ai-task-detail',
      targetId: `taskId:${task.id}#startedAt=${task.startTime}`,
      mode: 'browserwindow',
      route: '/panel/ai-task-detail'
    }, 1701)).rejects.toThrow('E_UNSUPPORTED:EXTERNAL_AI_TASK_RECALL_ONLY')
  })

  it('restores a pinned AI detail window only for its persisted task generation', async () => {
    const task = { id: 'task-generation-pinned', startTime: 5_432, identitySource: 'managed-terminal' }
    const externalTask = { id: 'task-generation-external', startTime: 5_433, identitySource: 'process' }
    const service = createRuntimeService(
      () => ({ isDestroyed: () => false, webContents: { id: 1701, send: vi.fn() } }) as never,
      {
        ...runtime,
        aiTaskTracker: {
          subscribeToCliOutputParser: () => () => undefined,
          getTaskById: (id: string) => id === task.id ? task : id === externalTask.id ? externalTask : null
        }
      } as never
    )
    ;(service as unknown as { store: { set: (key: string, value: unknown) => void } }).store.set('popouts', [
      {
        windowId: 'ai-task-pinned-current',
        surface: 'ai-task-detail',
        targetId: `taskId:${task.id}#startedAt=${task.startTime}`,
        mode: 'browserwindow',
        route: '/panel/ai-task-detail',
        title: 'Current AI task',
        pinned: true,
        bounds: null,
        createdAt: 1,
        bridgeState: 'connected'
      },
      {
        windowId: 'ai-task-pinned-stale',
        surface: 'ai-task-detail',
        targetId: `taskId:${task.id}#startedAt=${task.startTime - 1}`,
        mode: 'browserwindow',
        route: '/panel/ai-task-detail',
        title: 'Stale AI task',
        pinned: true,
        bounds: null,
        createdAt: 1,
        bridgeState: 'connected'
      },
      {
        windowId: 'ai-task-pinned-external',
        surface: 'ai-task-detail',
        targetId: `taskId:${externalTask.id}#startedAt=${externalTask.startTime}`,
        mode: 'browserwindow',
        route: '/panel/ai-task-detail',
        title: 'External AI task',
        pinned: true,
        bounds: null,
        createdAt: 1,
        bridgeState: 'connected'
      }
    ])

    const restored = await service.restorePinnedPopouts({ now: 6_000 })

    expect(restored.restoredWindowIds).toEqual(['ai-task-pinned-current'])
    expect(restored.skipped).toContainEqual({
      windowId: 'ai-task-pinned-stale',
      reason: 'stale-ai-task-generation'
    })
    expect(restored.skipped).toContainEqual({
      windowId: 'ai-task-pinned-external',
      reason: 'external-ai-task-recall-only'
    })
    expect(service.listPopouts().find(popout => popout.windowId === 'ai-task-pinned-current')).toMatchObject({
      targetId: `taskId:${task.id}#startedAt=${task.startTime}`,
      restoredAt: 6_000
    })
    expect(service.listPopouts().find(popout => popout.windowId === 'ai-task-pinned-stale')).toMatchObject({
      pinned: true,
      targetState: 'stale',
      bridgeState: 'closed',
      closedAt: 6_000
    })
    expect(service.listPopouts().find(popout => popout.windowId === 'ai-task-pinned-external')).toMatchObject({
      pinned: true,
      targetState: 'unresolved',
      bridgeState: 'closed',
      closedAt: 6_000
    })
    const secondRestore = await service.restorePinnedPopouts({ now: 7_000 })
    expect(secondRestore.skipped).not.toContainEqual(expect.objectContaining({
      windowId: 'ai-task-pinned-stale'
    }))
  })

  it('wires the ConsoleBridge reader used by the tracker global read budget', async () => {
    const forwarded: unknown[][] = []
    let injectedDependencies: {
      contentReader?: {
        readTail: (input: { pid: number; lines: number }) => Promise<unknown>
      }
      titleReader?: {
        readTitle: (input: { pid: number }) => Promise<unknown>
      }
      contentParser?: {
        parseTail: (
          toolType: AIToolType,
          instanceId: string,
          text: string,
          observedAt: number
        ) => CliOutputEvent[]
      }
    } | undefined
    let parseTail: ((
      toolType: AIToolType,
      instanceId: string,
      text: string,
      observedAt: number
    ) => CliOutputEvent[]) | undefined
    const runtimeWithTracker = {
      ...runtime,
      aiTaskTracker: {
        subscribeToCliOutputParser: (source: { subscribe: (listener: (events: readonly unknown[]) => void) => () => void }) =>
          source.subscribe(events => {
            forwarded.push([...events])
          }),
        setDetectionDependencies: (dependencies: NonNullable<typeof injectedDependencies>) => {
          injectedDependencies = dependencies
          parseTail = dependencies.contentParser?.parseTail
        }
      }
    }
    const service = createRuntimeService(() => null, runtimeWithTracker as never)
    const bridge = (service as unknown as {
      consoleBridgeClient: { readTail: (input: { pid: number; lines: number }) => Promise<unknown> }
    }).consoleBridgeClient
    const readTail = vi.spyOn(bridge, 'readTail').mockResolvedValue({
      ok: true,
      pid: 4242,
      text: 'Waiting for input'
    })
    const sessionsBeforeSnapshot = service.listCliSessions()

    const events = parseTail?.('codex', 'codex-screen-snapshot', 'Step 3/4 running typecheck', Date.now())
    await injectedDependencies?.contentReader?.readTail({ pid: 4242, lines: 80 })

    expect(events?.[0]).toMatchObject({
      progress: 0.75,
      phase: 'validating'
    })
    expect(injectedDependencies?.contentReader?.readTail).toBeTypeOf('function')
    expect(readTail).toHaveBeenCalledWith({ pid: 4242, lines: 80 })
    expect(injectedDependencies?.titleReader?.readTitle).toBeTypeOf('function')
    expect(forwarded).toEqual([])
    expect(service.listCliSessions()).toEqual(sessionsBeforeSnapshot)
    service.dispose()
  })

  it('publishes an ERROR notification for Claude result.is_error stream-json events', async () => {
    const service = createRuntimeService(() => null, runtime as never)

    const events = service.parseCliChunk({
      tool: 'claude',
      stream: 'stdout',
      instanceId: 'claude-error-notify',
      strategy: 'ndjson',
      chunk: JSON.stringify({
        type: 'result',
        subtype: 'error_max_turns',
        is_error: true,
        duration_ms: 5000,
        total_cost_usd: 0.02,
        usage: { input_tokens: 100, output_tokens: 30 }
      })
    })

    expect(events[0]).toMatchObject({
      eventType: 'error',
      phase: 'error',
      payload: { isError: true, rawType: 'result', subtype: 'error_max_turns' }
    })

    await flushAsyncWork()

    const notification = service
      .listNotifications({ includeDismissed: true, level: 'ERROR' })
      .find(item => item.instanceId === 'claude-error-notify')

    expect(notification).toMatchObject({
      level: 'ERROR',
      source: 'ai-task',
      title: 'Claude stream-json error: error_max_turns'
    })
    expect(notification?.body).toContain('durationMs=5000')
    expect(notification?.body).toContain('tokens=input:100,output:30')
    service.dispose()
  })

  it('requires operator confirmation before restarting Claude after non stream-json output and then runs a real local child', async () => {
    const service = createRuntimeService(() => null, runtime as never)
    const instanceId = `claude-post-output-fallback-${randomUUID()}`
    const restartedLine = JSON.stringify({
      type: 'result',
      subtype: 'success',
      is_error: false,
      duration_ms: 321,
      total_cost_usd: 0.004,
      usage: { input_tokens: 12, output_tokens: 5 }
    })
    const restartScript = `process.stdout.write(${JSON.stringify(`${restartedLine}\n`)})`

    const events = service.parseCliChunk({
      tool: 'claude',
      stream: 'stdout',
      instanceId,
      strategy: 'ndjson',
      chunk: 'plain claude text',
      command: process.execPath,
      args: ['-e', restartScript, '--', '-p', 'hello']
    })

    expect(events[0]).toMatchObject({
      eventType: 'error',
      payload: { subtype: 'invalid_stream_json' }
    })
    await flushAsyncWork()

    const pending = service.listClaudeStreamJsonRestarts().find(item => item.instanceId === instanceId)
    expect(pending).toMatchObject({
      status: 'pending-confirmation',
      reason: 'non-stream-json-output',
      confirmedBy: null
    })
    expect(pending?.restartCommand.args.slice(-3)).toEqual(['--output-format', 'stream-json', '--include-partial-messages'])
    expect(service.getClaudeCostSummary({ instanceId })).toEqual({
      totalInputTokens: 0,
      totalOutputTokens: 0,
      totalCostUsd: 0,
      durationMs: 0
    })
    const warning = service.listNotifications({ includeDismissed: true, level: 'WARN' }).find(item => item.instanceId === instanceId)
    expect(warning).toMatchObject({
      source: 'ai-task',
      title: 'Claude stream-json restart requires confirmation'
    })
    expect(warning?.actions[0]?.actionId).toBe(pending?.actionId)

    if (!pending) throw new Error('expected pending Claude restart request')
    const started = await service.confirmClaudeStreamJsonRestart({ requestId: pending.requestId, confirmedBy: 'vitest' })
    expect(started).toMatchObject({
      status: 'running',
      confirmedBy: 'vitest'
    })
    expect(started.pid).toEqual(expect.any(Number))

    await waitUntil(() => service.listClaudeStreamJsonRestarts().some(item => item.requestId === pending.requestId && item.status === 'exited'))

    expect(service.getCliProgress({ tool: 'claude', instanceId }).latest).toMatchObject({
      eventType: 'completion',
      payload: { subtype: 'success', inputTokens: 12, outputTokens: 5 }
    })
    expect(service.getClaudeCostSummary({ instanceId })).toEqual({
      totalInputTokens: 12,
      totalOutputTokens: 5,
      totalCostUsd: 0.004,
      durationMs: 321
    })
    service.dispose()
  })

  it('keeps the Claude stdout owner until final output after the launcher exits', async () => {
    const service = createRuntimeService()
    const instanceId = `claude-output-drain-${randomUUID()}`
    const releaseOutput = join(defaultUserDataRoot, 'release-claude-output')
    const result = JSON.stringify({ type: 'result', subtype: 'success', is_error: false, duration_ms: 25, total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 2 } })
    const writer = `const {existsSync}=require('node:fs');
      const deadline=Date.now()+6000;
      const timer=setInterval(()=>{
        if(existsSync(process.argv[1])) { clearInterval(timer); process.stdout.write(${JSON.stringify(result + '\n')}); }
        else if(Date.now()>=deadline) clearInterval(timer);
      },20);`
    const launcher = `require('node:child_process').spawn(process.execPath,
      ['-e',${JSON.stringify(writer)},'--',${JSON.stringify(releaseOutput)}],
      {stdio:['ignore',1,'ignore'],windowsHide:true}).unref()`
    const pending = service.requestClaudeStreamJsonRestart({
      instanceId, command: process.execPath, args: ['-e', launcher, '--', '-p', 'fixture'], detectedLine: 'fixture awaiting output', originalPid: null
    })
    const confirm = () => service.confirmClaudeStreamJsonRestart({ requestId: pending.requestId, confirmedBy: 'vitest' })
    const held = service.holdDrainedRuntime()
    expect(held).not.toBeNull()
    try {
      await expect(confirm()).rejects.toThrow('E_WORKBENCH_RESIDENT_HANDOFF')
      expect(service.listClaudeStreamJsonRestarts().find(item => item.requestId === pending.requestId)?.status).toBe('pending-confirmation')
    } finally { held?.() }

    let release: (() => void) | null = null
    try {
      expect((await confirm()).pid).toEqual(expect.any(Number))
      await waitUntil(() => service.listClaudeStreamJsonRestarts().some(item => item.requestId === pending.requestId && item.status === 'exited'), 4000)
      expect(service.getOwnedWork()).toEqual([])
      release = service.holdDrainedRuntime()
      expect(release).toBeNull()
      await writeFile(releaseOutput, 'release')
      await waitUntil(() => Boolean(release = service.holdDrainedRuntime()), 4000)
      expect(service.getCliProgress({ tool: 'claude', instanceId }).latest).toMatchObject({ eventType: 'completion' })
    } finally {
      release?.()
      await writeFile(releaseOutput, 'release')
    }
  })

  it('restores pending Claude notification actions after restart', async () => {
    resetUnifiedNotificationService()
    const first = createRuntimeService(() => null, runtime as never)
    const instanceId = `claude-restart-action-${randomUUID()}`
    first.parseCliChunk({
      tool: 'claude',
      stream: 'stdout',
      instanceId,
      strategy: 'ndjson',
      chunk: 'plain claude text',
      command: process.execPath,
      args: ['-e', 'process.exit(0)', '--', '-p', 'hello']
    })
    await flushAsyncWork()
    const pending = first.listClaudeStreamJsonRestarts().find(item => item.instanceId === instanceId)
    const warning = first.listNotifications({ includeDismissed: true }).find(item => item.instanceId === instanceId)
    expect(pending).toBeDefined()
    expect(warning).toBeDefined()
    await first.dispose()

    resetUnifiedNotificationService()
    const restored = createRuntimeService(() => null, runtime as never)
    const confirm = vi.spyOn(restored, 'confirmClaudeStreamJsonRestart').mockResolvedValue(pending!)
    await restored.invokeNotificationAction({ id: warning!.id, actionId: pending!.actionId })

    expect(confirm).toHaveBeenCalledWith({
      requestId: pending!.requestId,
      confirmedBy: 'notification-action'
    })
  })


  it('installs and uninstalls real shim files behind explicit confirmation', async () => {
    const service = createRuntimeService(() => null, runtime as never)

    await expect(service.installShim({ tool: 'codex' })).rejects.toThrow('E_PERMISSION')
    const installed = await service.installShim({ tool: 'codex', confirmedBy: 'vitest' })

    expect(installed.success).toBe(true)
    expect(installed.manifest.toolName).toBe('codex')
    expect(installed.pipeServer.listening).toBe(true)
    expect(service.listShimStatus().codex?.shimExePath).toBe(installed.shimPath)

    await new Promise<void>((resolve, reject) => {
      const client = net.createConnection(installed.pipeServer.pipeName, () => {
        client.write(`${JSON.stringify({ shimPid: 100, realPid: 101, source: 'stdout', line: 'DEVHUB::MARKER::v=1::PHASE=coding', ts: Date.now() })}\n`)
        client.end()
        setTimeout(resolve, 25)
      })
      client.on('error', reject)
    })
    await waitUntil(() => service.getCliProgress({ tool: 'codex', limit: 5 }).events.some(event => event.eventType === 'phase_marker' && event.payload?.phase === 'coding'))
    expect(service.getCliProgress({ tool: 'codex', limit: 5 }).events).toEqual(
      expect.arrayContaining([expect.objectContaining({
        eventType: 'phase_marker',
        phase: 'working',
        rawSource: 'shim',
        payload: expect.objectContaining({ field: 'PHASE', value: 'coding', phase: 'coding' })
      })])
    )

    const removed = await service.uninstallShim({ tool: 'codex', confirmedBy: 'vitest' })
    expect(removed.success).toBe(true)
    expect(service.listShimStatus().codex).toBeNull()

    const geminiInstalled = await service.installShim({ tool: 'gemini', confirmedBy: 'vitest' })
    await new Promise<void>((resolve, reject) => {
      const client = net.createConnection(geminiInstalled.pipeServer.pipeName, () => {
        client.write(`${JSON.stringify({ shimPid: 110, realPid: 111, source: 'stdout', line: 'Thinking...', ts: Date.now() })}\n`)
        client.end()
        setTimeout(resolve, 25)
      })
      client.on('error', reject)
    })
    await waitUntil(() => service.getCliProgress({ tool: 'gemini', limit: 5 }).events.some(event => (
      event.instanceId === 'gemini-111'
      && event.eventType === 'phase_marker'
      && event.phase === 'thinking'
      && event.rawSource === 'line'
    )))
    expect(service.getCliProgress({ tool: 'gemini', limit: 5 }).events).toEqual(
      expect.arrayContaining([expect.objectContaining({
        eventType: 'phase_marker',
        instanceId: 'gemini-111',
        phase: 'thinking',
        rawSource: 'line',
        tool: 'gemini'
      })])
    )

    const geminiRemoved = await service.uninstallShim({ tool: 'gemini', confirmedBy: 'vitest' })
    expect(geminiRemoved.success).toBe(true)
    expect(service.listShimStatus().gemini).toBeNull()
  })

  it('reloads Gemini parser rules behind confirmation and exposes stats', () => {
    const service = createRuntimeService(() => null, runtime as never)
    service.parseCliChunk({ tool: 'gemini', stream: 'stdout', instanceId: 'gemini-rules', strategy: 'line', chunk: 'plain model text' })

    expect(service.getGeminiPatternStat({ instanceId: 'gemini-rules' }).unmatchedRatio).toBe(1)
    expect(() => service.reloadGeminiRules({ rules: [{ kind: 'thinking', regex: 'Waiting for approval', confidence: 0.77 }] })).toThrow('E_PERMISSION')
    const reloaded = service.reloadGeminiRules({ rules: [{ kind: 'thinking', regex: 'Waiting for approval', flags: 'i', confidence: 0.77, ansiStrip: true }], confirmedBy: 'vitest' })
    service.parseCliChunk({ tool: 'gemini', stream: 'stdout', instanceId: 'gemini-rules', strategy: 'line', chunk: 'Waiting for approval' })

    expect(reloaded).toMatchObject({ success: true, applied: 1, confirmedBy: 'vitest' })
    expect(service.getCliProgress({ tool: 'gemini', limit: 1 }).latest).toMatchObject({ eventType: 'phase_marker', phase: 'thinking' })
    expect(service.getGeminiPatternStat({ instanceId: 'gemini-rules' }).kindCounts.thinking).toBe(1)
  })

  it('reloads Gemini parser rules from a real gemini-pattern.json watcher event', async () => {
    const service = createRuntimeService(() => null, runtime as never)
    const userData = app.getPath('userData')
    await mkdir(userData, { recursive: true })
    const watchedPath = join(userData, 'gemini-pattern.json')

    const initialRules = {
      rules: [
        { kind: 'thinking', regex: 'Awaiting Gemini plan', flags: 'i', confidence: 0.79, ansiStrip: true }
      ]
    }
    await writeFile(watchedPath, `${JSON.stringify(initialRules)}\n`, 'utf8')

    const started = await service.startGeminiRuleWatcher()
    expect(started.success).toBe(true)
    if (!started.watchedPath) throw new Error('expected Gemini pattern watcher path')

    const initialVersion = service.getGeminiPatternStat().ruleVersion
    await waitUntil(() => service.getGeminiPatternStat().ruleVersion > initialVersion, 10_000)

    const updatedRules = {
      rules: [
        { kind: 'thinking', regex: 'Awaiting Gemini plan updated', flags: 'i', confidence: 0.83, ansiStrip: true }
      ]
    }
    await writeFile(watchedPath, `${JSON.stringify(updatedRules)}\n`, 'utf8')

    const versionBeforeUpdate = service.getGeminiPatternStat().ruleVersion
    await waitUntil(() => service.getGeminiPatternStat().ruleVersion > versionBeforeUpdate, 10_000)
    const currentVersion = service.getGeminiPatternStat().ruleVersion
    const events = service.parseCliChunk({
      tool: 'gemini',
      stream: 'stdout',
      instanceId: 'gemini-watch-rules',
      strategy: 'line',
      chunk: 'Awaiting Gemini plan updated'
    })

    expect(events[0]).toMatchObject({
      eventType: 'phase_marker',
      phase: 'thinking',
      confidence: 0.83,
      payload: { kind: 'thinking', ruleVersion: currentVersion }
    })
    service.dispose()
  })

  it('audits a WARN-severity Gemini parser low match rate once per rule version', () => {
    const auditSpy = vi.spyOn(auditLogger, 'log').mockImplementation(() => undefined)
    const service = createRuntimeService(() => null, runtime as never)

    service.parseCliChunk({
      tool: 'gemini',
      stream: 'stdout',
      instanceId: 'gemini-low-match',
      strategy: 'line',
      chunk: ['plain one', 'plain two', 'plain three', 'plain four', 'plain five'].join('\n')
    })
    service.parseCliChunk({ tool: 'gemini', stream: 'stdout', instanceId: 'gemini-low-match', strategy: 'line', chunk: 'plain six' })

    const lowMatchAudits = auditSpy.mock.calls.filter(([action]) => action === 'ai:gemini-pattern-low-match-rate')
    expect(lowMatchAudits).toHaveLength(1)
    expect(lowMatchAudits[0]).toEqual([
      'ai:gemini-pattern-low-match-rate',
      expect.objectContaining({
        instanceId: 'gemini-low-match',
        matchRatio: 0,
        ruleVersion: 1,
        severity: 'WARN',
        threshold: 0.5,
        totalLines: 5,
        unmatchedLines: 5,
        unmatchedRatio: 1
      }),
      'success',
      'E_VALIDATION:gemini-pattern-low-match-rate'
    ])
    service.dispose()
    auditSpy.mockRestore()
  })

  it('emits one unknown Gemini timeout event and WARN audit after stdout goes stale', () => {
    const auditSpy = vi.spyOn(auditLogger, 'log').mockImplementation(() => undefined)
    const dateSpy = vi.spyOn(Date, 'now').mockReturnValue(1_000)
    const service = createRuntimeService(() => null, runtime as never)

    service.parseCliChunk({
      tool: 'gemini',
      stream: 'stdout',
      instanceId: 'gemini-timeout',
      strategy: 'line',
      chunk: 'Thinking...'
    })
    dateSpy.mockReturnValue(31_500)
    const timeoutEvents = service.checkGeminiStdoutTimeouts()
    const repeated = service.checkGeminiStdoutTimeouts()

    expect(timeoutEvents).toHaveLength(1)
    expect(repeated).toEqual([])
    expect(timeoutEvents[0]).toMatchObject({
      tool: 'gemini',
      stream: 'system',
      eventType: 'unknown',
      confidence: 0.1,
      phase: 'error',
      instanceId: 'gemini-timeout',
      payload: { elapsedMs: 30500, kind: 'unknown', reason: 'no-stdout-timeout', timeoutMs: 30000 }
    })
    expect(service.getCliProgress({ tool: 'gemini', limit: 1 }).latest).toMatchObject({
      eventType: 'unknown',
      instanceId: 'gemini-timeout'
    })
    expect(auditSpy).toHaveBeenCalledWith('ai:gemini-stdout-timeout', expect.objectContaining({
      elapsedMs: 30500,
      instanceId: 'gemini-timeout',
      severity: 'WARN',
      timeoutMs: 30000
    }), 'success', 'E_TIMEOUT')
    service.dispose()
    dateSpy.mockRestore()
    auditSpy.mockRestore()
  })

  it('switches CLI parser strategy for an existing session', () => {
    const service = createRuntimeService(() => null, runtime as never)
    service.parseCliChunk({ tool: 'codex', stream: 'stdout', instanceId: 'codex-switch-service', chunk: 'Step 1/2 running' })

    const selected = service.selectCliStrategy({ instanceId: 'codex-switch-service', strategy: 'shim' })

    expect(selected.success).toBe(true)
    expect(selected.session.strategy).toBe('shim')
    expect(service.listCliStrategyAudit()[0]).toMatchObject({
      type: 'cli:select-strategy',
      instanceId: 'codex-switch-service',
      fromStrategy: 'line',
      toStrategy: 'shim'
    })
  })

  it('validates tool override paths and detects the override command', async () => {
    const service = createRuntimeService(() => null, runtime as never)

    expect(() => service.setToolOverride({ tool: 'codex', path: 'Z:/definitely-missing/codex.exe', confirmedBy: 'vitest' })).toThrow('E_VALIDATION')
    expect(service.setToolOverride({ tool: 'codex', path: process.execPath, confirmedBy: 'vitest' })).toMatchObject({ tool: 'codex', path: process.execPath })
    const detected = await service.detectTool({ tool: 'codex', force: true })

    expect(detected.found).toBe(true)
    expect(detected.path).toBe(process.execPath)
    expect(detected.detectStrategy).toBe('user-override')
    expect(service.clearToolOverride({ tool: 'codex', confirmedBy: 'vitest' })).toMatchObject({ tool: 'codex', cleared: true, previousPath: process.execPath })
    expect(service.clearToolOverride({ tool: 'codex', confirmedBy: 'vitest' })).toMatchObject({ tool: 'codex', cleared: false, previousPath: null })
  })

  it('serializes cold CLI probes and joins two concurrent batches plus a same-tool request', async () => {
    const service = createRuntimeService(() => null, undefined)
    const probes = deferCliVersionProbes(service)
    const first = service.detectTools()
    const second = service.detectTools()
    const one = service.detectTool({ tool: 'codex' })
    try {
      await flushAsyncWork()
      expect(probes.calls).toHaveLength(1)
      for (let index = 0; index < 6; index += 1) {
        await vi.waitFor(() => expect(probes.calls).toHaveLength(index + 1))
        probes.calls[index].resolve()
      }
      const [firstState, secondState, codex] = await Promise.all([first, second, one])
      const tools = ['codex', 'claude', 'gemini', 'antigravity', 'cursor', 'copilot']
      expect(probes.peak).toBe(1)
      expect(probes.calls.map(call => call.tool)).toEqual(tools)
      expect(probes.calls.at(-1)?.args).toEqual(['copilot', '--version'])
      expect(firstState.results.map(result => result.tool)).toEqual(tools)
      expect(secondState.results).toEqual(firstState.results)
      expect(codex).toEqual(firstState.results[0])
      expect(firstState.results.every(result => result.found && result.detectStrategy === 'path-env')).toBe(true)
    } finally {
      for (const call of probes.calls) call.resolve()
    }
  })

  it('lets force bypass completed CLI cache while joining identical pending probes', async () => {
    const service = createRuntimeService()
    const probes = deferCliVersionProbes(service)
    const first = service.detectTool({ tool: 'codex' })
    const forcedJoin = service.detectTool({ tool: 'codex', force: true })
    try {
      await flushAsyncWork()
      expect(probes.calls).toHaveLength(1)
      probes.calls[0].resolve()
      const [detected, joined] = await Promise.all([first, forcedJoin])
      expect(joined).toEqual(detected)
      expect(await service.detectTool({ tool: 'codex' })).toEqual(detected)
      const forced = service.detectTool({ tool: 'codex', force: true })
      const forcedAgain = service.detectTool({ tool: 'codex', force: true })
      await vi.waitFor(() => expect(probes.calls).toHaveLength(2))
      expect(await service.detectTool({ tool: 'codex' })).toEqual(detected)
      probes.calls[1].resolve({ version: '2.0.0' })
      expect(await forced).toMatchObject({ version: '2.0.0' })
      expect(await forcedAgain).toMatchObject({ version: '2.0.0' })
      expect(await service.detectTool({ tool: 'codex' })).toMatchObject({ version: '2.0.0' })
      expect(probes.peak).toBe(1)
    } finally {
      for (const call of probes.calls) call.resolve()
    }
  })

  it('keeps changed CLI overrides separate and never caches the old command as the new configuration', async () => {
    const service = createRuntimeService()
    const serviceStore = (service as unknown as { store: Store<TestRuntimeStoreShape> }).store
    const nextPath = join(defaultUserDataRoot, 'next-version-probe.exe')
    await writeFile(nextPath, 'executor-double-only')
    const probes = deferCliVersionProbes(service)
    service.setToolOverride({ tool: 'codex', path: process.execPath, confirmedBy: 'vitest' })
    const previous = service.detectTool({ tool: 'codex' })
    await vi.waitFor(() => expect(probes.calls).toHaveLength(1))
    service.setToolOverride({ tool: 'codex', path: nextPath, confirmedBy: 'vitest' })
    const next = service.detectTool({ tool: 'codex' })
    const nextForced = service.detectTool({ tool: 'codex', force: true })
    try {
      expect(probes.calls).toHaveLength(1)
      probes.calls[0].resolve()
      expect(await previous).toMatchObject({ path: process.execPath, detectStrategy: 'user-override' })
      expect(serviceStore.get('toolDetectCache', {}).codex).toBeUndefined()
      await vi.waitFor(() => expect(probes.calls).toHaveLength(2))
      expect(probes.calls[1].command).toBe(nextPath)
      probes.calls[1].resolve({ version: '2.0.0' })
      expect(await next).toMatchObject({ path: nextPath, version: '2.0.0', detectStrategy: 'user-override' })
      expect(await nextForced).toEqual(await next)
      expect(await service.detectTool({ tool: 'codex' })).toEqual(await next)
      expect(probes.peak).toBe(1)
    } finally {
      for (const call of probes.calls) call.resolve()
    }
  })

  it('does not restore a cleared CLI override from an in-flight result', async () => {
    const service = createRuntimeService()
    const serviceStore = (service as unknown as { store: Store<TestRuntimeStoreShape> }).store
    const probes = deferCliVersionProbes(service)
    service.setToolOverride({ tool: 'codex', path: process.execPath, confirmedBy: 'vitest' })
    const previous = service.detectTool({ tool: 'codex' })
    await vi.waitFor(() => expect(probes.calls).toHaveLength(1))
    service.clearToolOverride({ tool: 'codex', confirmedBy: 'vitest' })
    try {
      probes.calls[0].resolve()
      await previous
      expect(serviceStore.get('toolDetectCache', {}).codex).toBeUndefined()
      const next = service.detectTool({ tool: 'codex' })
      await vi.waitFor(() => expect(probes.calls).toHaveLength(2))
      expect(probes.calls[1].command).toBe('codex')
      probes.calls[1].resolve()
      expect(await next).toMatchObject({ path: 'codex', detectStrategy: 'path-env' })
    } finally {
      for (const call of probes.calls) call.resolve()
    }
  })

  it.each(['error', 'abort', 'timeout'] as const)('releases CLI serial admission and same-tool flights after %s', async failure => {
    const service = createRuntimeService()
    const probes = deferCliVersionProbes(service)
    const first = service.detectTool({ tool: 'codex' })
    const firstOutcome = first.catch((error: Error) => error)
    const next = service.detectTool({ tool: 'claude' })
    try {
      await flushAsyncWork()
      expect(probes.calls).toHaveLength(1)
      if (failure === 'timeout') {
        probes.calls[0].resolve({ found: false, version: null, detectStrategy: 'not-found', errors: ['fixture timeout'], error: 'fixture timeout' })
        expect(await firstOutcome).toMatchObject({ found: false, error: 'fixture timeout' })
      } else {
        const error = new Error(`fixture ${failure}`)
        if (failure === 'abort') error.name = 'AbortError'
        probes.calls[0].reject(error)
        expect(await firstOutcome).toBe(error)
      }
      await vi.waitFor(() => expect(probes.calls).toHaveLength(2))
      probes.calls[1].resolve()
      expect(await next).toMatchObject({ tool: 'claude', found: true })
      const retried = service.detectTool({ tool: 'codex' })
      await vi.waitFor(() => expect(probes.calls).toHaveLength(3))
      probes.calls[2].resolve({ version: '2.0.0' })
      expect(await retried).toMatchObject({ tool: 'codex', found: true, version: '2.0.0' })
      expect(probes.peak).toBe(1)
    } finally {
      for (const call of probes.calls) call.resolve()
    }
  })

  it('does not start queued CLI probes after runtime disposal', async () => {
    const service = createRuntimeService()
    const probes = deferCliVersionProbes(service)
    const first = service.detectTool({ tool: 'codex' })
    const queued = service.detectTool({ tool: 'claude' }).catch((error: Error) => error)
    try {
      await vi.waitFor(() => expect(probes.calls).toHaveLength(1))
      await service.dispose()
      probes.calls[0].resolve()
      await first
      expect(await queued).toMatchObject({ message: 'E_ABORTED:runtime disposed before CLI version probe' })
      expect(probes.calls).toHaveLength(1)
    } finally {
      for (const call of probes.calls) call.resolve()
    }
  })

  describe('CLI detection feature gate', () => {
    const disabledMessage = 'E_FEATURE_DISABLED:R8.C.cli.detect'
    type ProbeResult = Omit<ToolDetectResult, 'recommendedParser' | 'capabilities'>
    type ProbeInternals = {
      execVersionProbe: (...args: [string, string[], number, ToolDetectResult['tool'], ToolDetectResult['detectStrategy']]) => Promise<ProbeResult>
      resolveCliExecutable: (command: string, override: boolean) => Promise<{ command: string | null; errors: string[] }>
      isExecaAbortSignalInteropError: (message: string) => boolean
    }
    const setEnabled = (service: R8RuntimeService, value: boolean) => service.setFeatureFlag({ flag: 'R8.C.cli.detect', value })
    const storeFor = (service: R8RuntimeService) => (service as unknown as { store: Store<TestRuntimeStoreShape> }).store
    const internalsFor = (service: R8RuntimeService) => service as unknown as ProbeInternals
    const successfulChild = () => Object.assign(Promise.resolve({ stdout: '1.2.3', stderr: '', failed: false }), { kill: vi.fn() })

    afterEach(() => { vi.doUnmock('execa') })

    it.each([false, true])('rejects disabled CLI detection before cache, module-list or force=%s execution', async force => {
      const service = createRuntimeService()
      const internals = internalsFor(service)
      const executor = vi.spyOn(internals, 'execVersionProbe').mockRejectedValue(new Error('unexpected physical probe'))
      const moduleList = vi.spyOn(service as unknown as { detectToolFromModuleList: () => ToolDetectResult | null }, 'detectToolFromModuleList')
        .mockImplementation(() => { throw new Error('unexpected module-list read') })
      storeFor(service).set('toolDetectCache', { codex: {
        tool: 'codex', found: true, version: '1.0.0', path: 'cached-codex', detectStrategy: 'path-env',
        recommendedParser: 'shim', capabilities: ['exec'], errors: [], error: null, checkedAt: Date.now()
      } })
      setEnabled(service, false)

      await expect(service.detectTool({ tool: 'codex', force })).rejects.toThrow(disabledMessage)
      await expect(service.detectTools({ force })).rejects.toThrow(disabledMessage)
      expect(executor).not.toHaveBeenCalled()
      expect(moduleList).not.toHaveBeenCalled()
      expect(storeFor(service).get('toolDetectionState')).toBeUndefined()
      expect(storeFor(service).get('toolDetectCache', {}).codex).toMatchObject({ path: 'cached-codex' })
    })

    it('rejects queued and late CLI results without cache/state publication, then recovers when enabled', async () => {
      const send = vi.fn()
      const service = createRuntimeService(() => ({ webContents: { send } }) as never)
      const resultFor = (tool: ToolDetectResult['tool']): ProbeResult => ({
        tool, found: true, version: '1.2.3', path: 'fixture', detectStrategy: 'path-env',
        errors: [], error: null, checkedAt: Date.now(), detectedAt: Date.now()
      })
      let resolveFirst: (result: ProbeResult) => void = () => undefined
      const first = new Promise<ProbeResult>(resolve => { resolveFirst = resolve })
      const executor = vi.spyOn(internalsFor(service), 'execVersionProbe')
        .mockImplementation(async (_command, _args, _checkedAt, tool) => resultFor(tool))
        .mockImplementationOnce(() => first)
      const batch = service.detectTools().catch((error: Error) => error)
      const joined = service.detectTool({ tool: 'codex', force: true }).catch((error: Error) => error)
      try {
        await vi.waitFor(() => expect(executor).toHaveBeenCalledOnce())
        setEnabled(service, false)
        const denied = service.detectTool({ tool: 'codex', force: true }).catch((error: Error) => error)
        resolveFirst(resultFor('codex'))
        expect(await denied).toMatchObject({ message: disabledMessage })
        expect(await joined).toMatchObject({ message: disabledMessage })
        expect(await batch).toMatchObject({ message: disabledMessage })
        expect(executor).toHaveBeenCalledOnce()
        expect(storeFor(service).get('toolDetectCache', {})).toEqual({})
        expect(storeFor(service).get('toolDetectionState')).toBeUndefined()
        expect(send.mock.calls.some(([channel]) => channel === 'cli:detection-event')).toBe(false)

        setEnabled(service, true)
        expect(await service.detectTool({ tool: 'codex', force: true })).toMatchObject({ found: true, version: '1.2.3' })
        expect(executor).toHaveBeenCalledTimes(2)
      } finally {
        resolveFirst(resultFor('codex'))
        await Promise.all([batch, joined])
      }
    })

    it('preserves a disabled batch rejection after the flag has been enabled again', async () => {
      const service = createRuntimeService()
      const disabled = new Error(disabledMessage)
      vi.spyOn(service, 'detectTool').mockRejectedValue(disabled)
      const batch = service.detectTools()
      setEnabled(service, false)
      setEnabled(service, true)

      await expect(batch).rejects.toBe(disabled)
      expect(storeFor(service).get('toolDetectionState')).toBeUndefined()
    })

    it('rechecks CLI detection after executable resolution before any version spawn', async () => {
      const service = createRuntimeService()
      const executor = vi.fn(successfulChild)
      vi.doMock('execa', () => ({ execa: executor }))
      let resolveExecutable: (value: { command: string; errors: string[] }) => void = () => undefined
      const resolution = new Promise<{ command: string; errors: string[] }>(resolve => { resolveExecutable = resolve })
      const resolver = vi.spyOn(internalsFor(service), 'resolveCliExecutable').mockReturnValue(resolution)
      const result = service.detectTool({ tool: 'codex', force: true })
      await vi.waitFor(() => expect(resolver).toHaveBeenCalledOnce())
      setEnabled(service, false)
      resolveExecutable({ command: process.execPath, errors: [] })

      await expect(result).rejects.toThrow(disabledMessage)
      expect(executor).not.toHaveBeenCalled()
      expect(storeFor(service).get('toolDetectCache', {})).toEqual({})
    })

    it('rechecks CLI detection after the executor import and recovers without replacing its executor', async () => {
      const service = createRuntimeService()
      const executor = vi.fn(successfulChild)
      let importing = false
      let resolveImport: (value: { execa: typeof executor }) => void = () => undefined
      const imported = new Promise<{ execa: typeof executor }>(resolve => { resolveImport = resolve })
      vi.doMock('execa', () => { importing = true; return imported })
      vi.spyOn(internalsFor(service), 'resolveCliExecutable').mockResolvedValue({ command: process.execPath, errors: [] })
      const result = service.detectTool({ tool: 'codex', force: true })
      await vi.waitFor(() => expect(importing).toBe(true))
      setEnabled(service, false)
      resolveImport({ execa: executor })

      await expect(result).rejects.toThrow(disabledMessage)
      expect(executor).not.toHaveBeenCalled()
      setEnabled(service, true)
      expect(await service.detectTool({ tool: 'codex', force: true })).toMatchObject({ found: true, version: '1.2.3' })
      expect(executor).toHaveBeenCalledOnce()
    })

    it('blocks the real harmless execFile fallback when CLI detection closes before fallback admission', async () => {
      const service = createRuntimeService()
      const executor = vi.fn(() => { throw new Error('AbortSignal must be EventEmitter or EventTarget') })
      vi.doMock('execa', () => ({ execa: executor }))
      const internals = internalsFor(service)
      vi.spyOn(internals, 'resolveCliExecutable').mockResolvedValue({ command: process.execPath, errors: [] })
      vi.spyOn(internals, 'isExecaAbortSignalInteropError').mockImplementation(() => {
        setEnabled(service, false)
        return true
      })

      await expect(service.detectTool({ tool: 'codex', force: true })).rejects.toThrow(disabledMessage)
      expect(executor).toHaveBeenCalledOnce()
      expect(storeFor(service).get('toolDetectCache', {})).toEqual({})
    })

    it('does not normalize an old CLI disabled executor error into not-found after re-enabling', async () => {
      const service = createRuntimeService()
      const disabled = new Error(disabledMessage)
      vi.doMock('execa', () => ({ execa: () => { throw disabled } }))
      vi.spyOn(internalsFor(service), 'resolveCliExecutable').mockResolvedValue({ command: process.execPath, errors: [] })

      await expect(service.detectTool({ tool: 'codex', force: true })).rejects.toBe(disabled)
      expect(storeFor(service).get('toolDetectCache', {})).toEqual({})
    })
  })

  it('returns six-tool detection state, broadcasts it, and uses module-list for window-only tools', async () => {
    const send = vi.fn()
    const runtimeWithWindows = {
      scannerCache: {
        getSnapshot: () => ({
          windows: {
            data: [
              { hwnd: 101, pid: 1101, processName: 'Cursor.exe', title: 'Cursor - Editing main.ts' },
              { hwnd: 102, pid: 1102, processName: 'Code.exe', title: 'Visual Studio Code - main.ts (Copilot suggesting)' }
            ]
          },
          aiTasks: { data: [] },
          processes: { data: [] }
        })
      }
    }
    const service = createRuntimeService(() => ({ webContents: { send } }) as never, runtimeWithWindows as never)
    service.setToolOverride({ tool: 'codex', path: process.execPath, confirmedBy: 'vitest' })

    const state = await withIsolatedExecutablePath(() => service.detectTools({ force: true }))

    expect(state.results).toHaveLength(6)
    expect(state.results.find(result => result.tool === 'codex')).toMatchObject({ found: true, detectStrategy: 'user-override' })
    expect(state.results.find(result => result.tool === 'cursor')).toMatchObject({ found: true, detectStrategy: 'module-list', recommendedParser: 'window-title' })
    expect(state.results.find(result => result.tool === 'copilot')).toMatchObject({ found: true, detectStrategy: 'module-list' })
    // source: 01-spec §3.1 — antigravity (agy) is part of the detection set; no agy window/process
    // in this fixture and no PATH entry, so it is present-but-not-found (R7-NO-DELETE keeps it in the set).
    expect(state.results.find(result => result.tool === 'antigravity')).toMatchObject({ found: false })
    expect(state.scanDurationMs).toBeGreaterThanOrEqual(0)
    expect(send).toHaveBeenCalledWith('cli:detection-event', expect.objectContaining({ results: expect.any(Array) }))
  })

  it('detects all six AI tools from scanner snapshots without treating plain gh as Copilot', async () => {
    const service = createRuntimeService(() => null, {
      scannerCache: {
        getSnapshot: () => ({
          windows: {
            data: [
              { hwnd: 201, pid: 2201, processName: 'Cursor.exe', title: 'Cursor - repository' },
              { hwnd: 202, pid: 2202, processName: 'Code.exe', title: 'Visual Studio Code - GitHub Copilot Chat' }
            ]
          },
          aiTasks: {
            data: [
              { tool: 'codex', pid: 2301, commandLine: 'node C:/Users/HP/AppData/Roaming/npm/node_modules/@openai/codex/bin/codex.js' },
              { tool: 'claude', pid: 2302, commandLine: 'C:/Users/HP/AppData/Roaming/npm/claude.cmd --print' }
            ]
          },
          processes: {
            data: [
              { pid: 2303, processName: 'gemini.cmd', commandLine: 'gemini --prompt status' },
              { pid: 2304, processName: 'gh.exe', commandLine: 'gh auth status' }
            ]
          }
        })
      }
    } as never)

    const state = await withIsolatedExecutablePath(() => service.detectTools({ force: true }))
    const byTool = new Map(state.results.map(result => [result.tool, result]))

    expect([...byTool.keys()].sort()).toEqual(['antigravity', 'claude', 'codex', 'copilot', 'cursor', 'gemini'])
    expect(byTool.get('codex')).toMatchObject({ found: true, detectStrategy: 'module-list', recommendedParser: 'shim' })
    expect(byTool.get('claude')).toMatchObject({ found: true, detectStrategy: 'module-list', recommendedParser: 'ndjson' })
    expect(byTool.get('gemini')).toMatchObject({ found: true, detectStrategy: 'module-list', recommendedParser: 'line' })
    expect(byTool.get('cursor')).toMatchObject({ found: true, detectStrategy: 'module-list', recommendedParser: 'window-title' })
    expect(byTool.get('copilot')).toMatchObject({ found: true, detectStrategy: 'module-list', recommendedParser: 'window-title' })
    // source: 01-spec §3.1 — antigravity present in the set; no agy evidence in this fixture so not-found.
    expect(byTool.get('antigravity')).toMatchObject({ found: false })

    const matcher = service as unknown as { rowLooksLikeTool: (row: unknown, tool: 'copilot') => boolean }
    expect(matcher.rowLooksLikeTool({ processName: 'gh.exe', commandLine: 'gh auth status' }, 'copilot')).toBe(false)
  })

  it('prefers live Codex scanner evidence over a stale timeout cache entry', async () => {
    const checkedAt = Date.now()
    const runtimeStore = new Store<TestRuntimeStoreShape>({ name: 'devhub-r8-runtime' })
    runtimeStore.set('toolDetectCache', {
      codex: {
        tool: 'codex',
        found: false,
        version: null,
        path: 'C:/Users/HP/AppData/Roaming/npm/codex.CMD',
        detectStrategy: 'not-found',
        recommendedParser: null,
        capabilities: [],
        errors: ['CLI version probe timed out after 3000ms'],
        error: 'CLI version probe timed out after 3000ms',
        checkedAt,
        detectedAt: checkedAt
      }
    })
    const service = createRuntimeService(() => null, {
      scannerCache: {
        getSnapshot: () => ({
          windows: { data: [] },
          aiTasks: {
            data: [
              { tool: 'codex', pid: 2301, commandLine: 'node C:/Users/HP/AppData/Roaming/npm/node_modules/@openai/codex/bin/codex.js' }
            ]
          },
          processes: { data: [] }
        })
      }
    } as never)

    const detected = await service.detectTool({ tool: 'codex', force: false })

    expect(detected).toMatchObject({
      tool: 'codex',
      found: true,
      detectStrategy: 'module-list',
      recommendedParser: 'shim'
    })
    const serviceStore = (service as unknown as { store: Store<TestRuntimeStoreShape> }).store
    expect(serviceStore.get('toolDetectCache', {}).codex).toBeUndefined()
  })

  it('covers CLI detection GWT matrix with real executable overrides and cache reuse', async () => {
    const send = vi.fn()
    const service = createRuntimeService(() => ({ webContents: { send } }) as never, undefined)
    const executor = vi.spyOn(service as unknown as { execVersionProbe: (...args: unknown[]) => Promise<unknown> }, 'execVersionProbe')

    expect(() => service.setToolOverride({ tool: 'gemini', path: 'Z:/definitely-missing/gemini.exe', confirmedBy: 'vitest' })).toThrow('E_VALIDATION')
    const codexOverride = service.setToolOverride({ tool: 'codex', path: process.execPath, confirmedBy: 'vitest' })
    const claudeOverride = service.setToolOverride({ tool: 'claude', path: process.execPath, confirmedBy: 'vitest' })
    const geminiOverride = service.setToolOverride({ tool: 'gemini', path: process.execPath, confirmedBy: 'vitest' })

    expect(codexOverride).toMatchObject({ tool: 'codex', path: process.execPath })
    expect(claudeOverride).toMatchObject({ tool: 'claude', path: process.execPath })
    expect(geminiOverride).toMatchObject({ tool: 'gemini', path: process.execPath })

    const [state, overlapping, codex] = await withIsolatedExecutablePath(() => Promise.all([
      service.detectTools({ force: true }),
      service.detectTools({ force: true }),
      service.detectTool({ tool: 'codex', force: true })
    ]))
    const byTool = new Map(state.results.map(result => [result.tool, result]))

    expect(executor).toHaveBeenCalledTimes(6)
    expect(overlapping.results).toEqual(state.results)
    expect(codex).toEqual(byTool.get('codex'))
    expect(state.results.map(result => result.tool).sort()).toEqual(['antigravity', 'claude', 'codex', 'copilot', 'cursor', 'gemini'])
    expect(byTool.get('codex')).toMatchObject({
      found: true,
      path: process.execPath,
      detectStrategy: 'user-override',
      recommendedParser: 'shim'
    })
    expect(byTool.get('codex')?.version).toMatch(/^v?\d+\./)
    expect(byTool.get('codex')?.capabilities).toContain('stream-json')
    expect(byTool.get('claude')).toMatchObject({
      found: true,
      path: process.execPath,
      detectStrategy: 'user-override',
      recommendedParser: 'ndjson'
    })
    expect(byTool.get('claude')?.capabilities).toContain('stream-json')
    expect(byTool.get('gemini')).toMatchObject({
      found: true,
      path: process.execPath,
      detectStrategy: 'user-override',
      recommendedParser: 'line'
    })

    const cachedCodex = await service.detectTool({ tool: 'codex', force: false })
    expect(cachedCodex.checkedAt).toBe(byTool.get('codex')?.checkedAt)
    expect(cachedCodex.version).toBe(byTool.get('codex')?.version)
    expect(send).toHaveBeenCalledWith('cli:detection-event', expect.objectContaining({
      results: expect.arrayContaining([
        expect.objectContaining({ tool: 'codex', found: true }),
        expect.objectContaining({ tool: 'claude', found: true }),
        expect.objectContaining({ tool: 'gemini', found: true })
      ])
    }))
  })

  it('queues CSV rows as durable task runs without pretending external CLI success', () => {
    const service = createRuntimeService(() => null, runtime as never)
    const task = service.enqueueCsvRow({ id: `row-${Date.now()}`, tool: 'codex', prompt: 'run real checks', dry_run: true })

    expect(task.status).toBe('queued')
    expect(task.error).toContain('dry_run queued')
    expect(service.queueStats().total).toBeGreaterThanOrEqual(1)
  })

  it('uses the enum task queue engine selector and real queue.sqlite storage by default', () => {
    const service = createRuntimeService(() => null, runtime as never)
    const task = service.enqueueCsvRow({ id: `sqlite-row-${Date.now()}`, group: 'sqlite-engine', tool: 'codex', prompt: 'persist in sqlite', dry_run: true })
    const status = service.getTaskQueueStorageStatus()

    expect(task.status).toBe('queued')
    expect(status).toMatchObject({
      flag: 'R8.C.task.queue.engine',
      engine: 'better-queue',
      backend: 'sqlite-kv-indexed',
      sqliteIntegrity: { status: 'ok' },
      nativeBetterQueueAvailable: true,
      nativeBetterQueueSqliteAvailable: false,
      nativeSqlite3Available: false,
      switchRequiresRestart: true
    })
    expect(status.allowedEngines).toEqual(['better-queue', 'p-queue'])
    expect(status.sqlitePath).toBe(join(defaultUserDataRoot, 'queue.sqlite'))
    expect(existsSync(join(defaultUserDataRoot, 'queue.sqlite'))).toBe(true)
    expect(status.warning).toContain('better-queue-sqlite is not available')

    const fallback = service.setTaskQueueEngine({ engine: 'p-queue', confirmedBy: 'vitest' })
    expect(fallback).toMatchObject({ engine: 'p-queue', switchRequiresRestart: true })
    expect(fallback.warning).toContain('restart is required')
  })

  it('exports real task results as CSV and JSON artifacts', async () => {
    const service = createRuntimeService(() => null, runtime as never)
    const sessionId = `export-session-${randomUUID()}`
    const taskId = `export-task-a-${randomUUID()}`
    service.enqueueCsvRow({
      id: taskId,
      group: sessionId,
      tool: 'codex',
      prompt: 'write result, with csv "quotes"',
      output_path: join(defaultUserDataRoot, 'task-artifacts', taskId),
      retries: 0
    })
    const started = service.startReadyTasks({ sessionId, concurrent: 1 }).started[0]
    const completed = service.completeTaskRun({ runId: started.runId, exitCode: 0 })
    const result = await service.exportTaskResults({
      sessionId,
      format: 'both',
      outputDir: join(defaultUserDataRoot, 'result-export'),
      confirmedBy: 'vitest'
    })

    expect(result).toMatchObject({
      success: true,
      scope: 'session',
      sessionId,
      taskCount: 1,
      runIds: [completed.runId],
      artifactDir: join(defaultUserDataRoot, 'result-export')
    })
    expect(result.files.map(file => file.format).sort()).toEqual(['csv', 'json'])
    for (const file of result.files) {
      expect(existsSync(file.path)).toBe(true)
      expect(file.bytes).toBeGreaterThan(0)
      expect(file.sha256).toMatch(/^[a-f0-9]{64}$/)
    }

    const jsonFile = result.files.find(file => file.format === 'json')
    const csvFile = result.files.find(file => file.format === 'csv')
    if (!jsonFile || !csvFile) throw new Error('missing export files')
    const jsonPayload = JSON.parse(await readFile(jsonFile.path, 'utf8')) as { taskCount: number; tasks: Array<{ runId: string; status: string; artifactsPath: string | null }> }
    expect(jsonPayload.taskCount).toBe(1)
    expect(jsonPayload.tasks[0]).toMatchObject({
      runId: completed.runId,
      status: 'succeeded',
      artifactsPath: join(defaultUserDataRoot, 'task-artifacts', taskId)
    })
    const csvText = await readFile(csvFile.path, 'utf8')
    expect(csvText).toContain('runId,taskId,sessionId,status')
    expect(csvText).toContain(taskId)
    expect(csvText).toContain('"write result, with csv ""quotes"""')
  })

  it('audits on_fail branch and fallback tool switch transitions', () => {
    const auditSpy = vi.spyOn(auditLogger, 'log').mockImplementation(() => undefined)
    const service = createRuntimeService(() => null, runtime as never)
    const sessionId = `on-fail-audit-session-${randomUUID()}`
    const taskId = `on-fail-audit-${randomUUID()}`

    try {
      const task = service.enqueueCsvRow({
        id: taskId,
        group: sessionId,
        tool: 'codex',
        prompt: 'real on_fail fallback',
        retries: 0,
        on_fail: 'fallback-tool',
        fallback_tool: 'gemini'
      })
      const started = service.startReadyTasks({ sessionId, concurrent: 1 }).started[0]
      service.completeTaskRun({ runId: started.runId, exitCode: 1, errorCode: 'E_TOOL' })

      expect(service.listTasks({ sessionId }).find(item => item.runId === task.runId)?.row.tool).toBe('gemini')
      expect(auditSpy).toHaveBeenCalledWith('task:tool-switch', expect.objectContaining({
        taskId: task.row.id,
        prev: 'running',
        next: 'retrying',
        reason: 'on-fail-fallback-tool'
      }), 'success', 'on-fail-fallback-tool')
    } finally {
      auditSpy.mockRestore()
    }
  })

  it('executes on_fail SKILL scripts locally and records real artifacts before retry', async () => {
    const userData = await mkdtemp(join(tmpdir(), 'devhub-on-fail-skill-'))
    vi.mocked(app.getPath).mockImplementation(() => userData)
    const auditSpy = vi.spyOn(auditLogger, 'log').mockImplementation(() => undefined)
    const service = createRuntimeService(() => null, runtime as never)
    const previousLibraryEnabled = service.getFeatureFlag('R8.C.skill.library')
    service.setFeatureFlag({ flag: 'R8.C.skill.library', value: true, confirmedBy: 'vitest' })
    const sessionId = `skill-exec-session-${randomUUID()}`

    try {
      const skillDir = join(userData, 'skills', 'on-fail-recovery')
      await mkdir(skillDir, { recursive: true })
      await writeFile(join(skillDir, 'run.js'), [
        "const fs = require('node:fs')",
        'const contextPath = process.argv[2]',
        "if (!contextPath) { console.error('missing context'); process.exit(2) }",
        "const context = JSON.parse(fs.readFileSync(contextPath, 'utf8'))",
        "if (context.kind !== 'devhub.on_fail.execute_skill') process.exit(3)",
        "if (context.task.row.id !== 'skill-exec-task') process.exit(4)",
        "fs.writeFileSync(`${contextPath}.seen`, JSON.stringify({ runId: context.task.runId, errorCode: context.failure.errorCode }))",
        "console.log(JSON.stringify({ ok: true, taskId: context.task.row.id, errorCode: context.failure.errorCode }))",
        ''
      ].join('\n'), 'utf8')
      await writeFile(join(skillDir, 'SKILL.md'), [
        '---',
        'schemaVersion: "1.0"',
        'name: on-fail-recovery',
        'displayName: "On Fail Recovery"',
        'version: "1.0.0"',
        'description: "Executes against a real DevHub on_fail failure context file."',
        'author: "Vitest"',
        'license: "MIT"',
        'sandbox: read-write',
        'tags: [queue]',
        'inputs:',
        '  - name: file',
        '    type: file',
        '    required: true',
        'outputs:',
        '  - name: report',
        '    type: json',
        'scriptPath: "./run.js"',
        'runtime: node',
        'permissions: [fs-read, fs-write]',
        '---',
        '# On Fail Recovery',
        ''
      ].join('\n'), 'utf8')

      service.enqueueCsvRow({
        id: 'skill-exec-task',
        group: sessionId,
        tool: 'codex',
        prompt: 'real failing task triggers local skill',
        retries: 0,
        on_fail: 'execute-skill',
        execute_skill: 'on-fail-recovery',
        timeout_ms: 5_000
      })
      const started = service.startReadyTasks({ sessionId, concurrent: 1 }).started[0]
      const pending = service.completeTaskRun({ runId: started.runId, exitCode: 1, errorCode: 'E_REAL_FAIL', errorMessage: 'real executor failure' })
      expect(pending).toMatchObject({ status: 'awaiting-human', errorCode: 'ON_FAIL_EXECUTE_SKILL_RUNNING' })

      await waitUntil(() => {
        const current = service.listTasks({ sessionId })[0]
        return current?.status === 'queued' && current.errorCode === 'ON_FAIL_EXECUTE_SKILL_SUCCEEDED' && typeof current.artifactsPath === 'string'
      }, SKILL_EXECUTION_SETTLE_TIMEOUT_MS)

      const updated = service.listTasks({ sessionId })[0]
      expect(updated).toMatchObject({
        status: 'queued',
        errorCode: 'ON_FAIL_EXECUTE_SKILL_SUCCEEDED',
        retryBackoffMs: 0
      })
      expect(updated.artifactsPath && existsSync(updated.artifactsPath)).toBe(true)
      const contextText = await readFile(join(updated.artifactsPath ?? '', 'failure-context.json'), 'utf8')
      const stdoutText = await readFile(join(updated.artifactsPath ?? '', 'stdout.txt'), 'utf8')
      const resultText = await readFile(join(updated.artifactsPath ?? '', 'result.json'), 'utf8')
      const seenText = await readFile(join(updated.artifactsPath ?? '', 'failure-context.json.seen'), 'utf8')
      expect(contextText).toContain('E_REAL_FAIL')
      expect(stdoutText).toContain('skill-exec-task')
      expect(resultText).toContain('"success": true')
      expect(seenText).toContain('E_REAL_FAIL')
      expect(auditSpy).toHaveBeenCalledWith('task:on-fail-skill', expect.objectContaining({
        taskId: 'skill-exec-task',
        skillName: 'on-fail-recovery',
        status: 'queued'
      }), 'success', 'ON_FAIL_EXECUTE_SKILL_SUCCEEDED')
    } finally {
      service.setFeatureFlag({ flag: 'R8.C.skill.library', value: previousLibraryEnabled, confirmedBy: 'vitest-restore' })
      auditSpy.mockRestore()
      service.dispose()
      await flushAsyncWork()
      await removePathWithRetry(userData)
    }
  })

  it('enforces read-only SKILL sandbox by blocking write side effects', async () => {
    const userData = await mkdtemp(join(tmpdir(), 'devhub-on-fail-skill-read-only-'))
    vi.mocked(app.getPath).mockImplementation(() => userData)
    const service = createRuntimeService(() => null, runtime as never)
    const previousLibraryEnabled = service.getFeatureFlag('R8.C.skill.library')
    service.setFeatureFlag({ flag: 'R8.C.skill.library', value: true, confirmedBy: 'vitest' })

    try {
      const skillDir = join(userData, 'skills', 'read-only-recovery')
      await mkdir(skillDir, { recursive: true })
      await writeFile(join(skillDir, 'run.js'), [
        "const fs = require('node:fs')",
        'const contextPath = process.argv[2]',
        "fs.writeFileSync(`${contextPath}.seen`, 'should be blocked')",
        "console.log('unexpected success')",
        ''
      ].join('\n'), 'utf8')
      await writeFile(join(skillDir, 'SKILL.md'), [
        '---',
        'schemaVersion: "1.0"',
        'name: read-only-recovery',
        'displayName: "Read Only Recovery"',
        'version: "1.0.0"',
        'description: "Attempts a write that the read-only sandbox must block."',
        'author: "Vitest"',
        'license: "MIT"',
        'sandbox: read-only',
        'tags: [queue]',
        'inputs: []',
        'outputs:',
        '  - name: report',
        '    type: json',
        'scriptPath: "./run.js"',
        'runtime: node',
        'permissions: [fs-read]',
        '---',
        '# Read Only Recovery',
        ''
      ].join('\n'), 'utf8')

      service.enqueueCsvRow({
        id: 'read-only-skill-task',
        group: 'read-only-skill-session',
        tool: 'codex',
        prompt: 'read-only sandbox task',
        retries: 0,
        on_fail: 'execute-skill',
        execute_skill: 'read-only-recovery',
        timeout_ms: 5_000
      })
      const started = service.startReadyTasks({ sessionId: 'read-only-skill-session', concurrent: 1 }).started[0]
      service.completeTaskRun({ runId: started.runId, exitCode: 1, errorCode: 'E_REAL_FAIL', errorMessage: 'real executor failure' })

      await waitUntil(() => {
        const current = service.listTasks({ sessionId: 'read-only-skill-session' })[0]
        return current?.status === 'awaiting-human' && current.errorCode === 'E_SKILL_EXECUTION_FAILED' && typeof current.artifactsPath === 'string'
      }, SKILL_EXECUTION_SETTLE_TIMEOUT_MS)

      const updated = service.listTasks({ sessionId: 'read-only-skill-session' })[0]
      expect(existsSync(join(updated.artifactsPath ?? '', 'failure-context.json.seen'))).toBe(false)
      expect(await readFile(join(updated.artifactsPath ?? '', 'stderr.txt'), 'utf8')).toContain('E_PERMISSION:read-only skill cannot use fs.writeFileSync')
    } finally {
      service.setFeatureFlag({ flag: 'R8.C.skill.library', value: previousLibraryEnabled, confirmedBy: 'vitest-restore' })
      service.dispose()
      await flushAsyncWork()
      await removePathWithRetry(userData)
    }
  })

  it('permits system SKILL sandbox to run child processes explicitly', async () => {
    const userData = await mkdtemp(join(tmpdir(), 'devhub-on-fail-skill-system-'))
    vi.mocked(app.getPath).mockImplementation(() => userData)
    const service = createRuntimeService(() => null, runtime as never)
    const previousLibraryEnabled = service.getFeatureFlag('R8.C.skill.library')
    service.setFeatureFlag({ flag: 'R8.C.skill.library', value: true, confirmedBy: 'vitest' })
    const sessionId = `system-skill-session-${randomUUID()}`

    try {
      const skillDir = join(userData, 'skills', 'system-recovery')
      await mkdir(skillDir, { recursive: true })
      await writeFile(join(skillDir, 'run.js'), [
        "const fs = require('node:fs')",
        "const childProcess = require('node:child_process')",
        'const contextPath = process.argv[2]',
        "const child = childProcess.execFileSync(process.execPath, ['-e', 'process.stdout.write(\"system-ok\")'], { encoding: 'utf8' })",
        "fs.writeFileSync(`${contextPath}.seen`, child)",
        'console.log(child)',
        ''
      ].join('\n'), 'utf8')
      await writeFile(join(skillDir, 'SKILL.md'), [
        '---',
        'schemaVersion: "1.0"',
        'name: system-recovery',
        'displayName: "System Recovery"',
        'version: "1.0.0"',
        'description: "Uses the system sandbox to run an explicit local child process."',
        'author: "Vitest"',
        'license: "MIT"',
        'sandbox: system',
        'tags: [queue]',
        'inputs: []',
        'outputs:',
        '  - name: report',
        '    type: json',
        'scriptPath: "./run.js"',
        'runtime: node',
        'permissions: [fs-read, fs-write, exec]',
        '---',
        '# System Recovery',
        ''
      ].join('\n'), 'utf8')

      service.enqueueCsvRow({
        id: 'system-skill-task',
        group: sessionId,
        tool: 'codex',
        prompt: 'system sandbox task',
        retries: 0,
        on_fail: 'execute-skill',
        execute_skill: 'system-recovery',
        timeout_ms: 5_000
      })
      const started = service.startReadyTasks({ sessionId, concurrent: 1 }).started[0]
      service.completeTaskRun({ runId: started.runId, exitCode: 1, errorCode: 'E_REAL_FAIL', errorMessage: 'real executor failure' })

      await waitUntil(() => {
        const current = service.listTasks({ sessionId })[0]
        return current?.status === 'queued' && current.errorCode === 'ON_FAIL_EXECUTE_SKILL_SUCCEEDED' && typeof current.artifactsPath === 'string'
      }, SKILL_EXECUTION_SETTLE_TIMEOUT_MS)

      const updated = service.listTasks({ sessionId })[0]
      expect(await readFile(join(updated.artifactsPath ?? '', 'failure-context.json.seen'), 'utf8')).toBe('system-ok')
      expect(await readFile(join(updated.artifactsPath ?? '', 'stdout.txt'), 'utf8')).toContain('system-ok')
    } finally {
      service.setFeatureFlag({ flag: 'R8.C.skill.library', value: previousLibraryEnabled, confirmedBy: 'vitest-restore' })
      service.dispose()
      await flushAsyncWork()
      await removePathWithRetry(userData)
    }
  })

  it('passes MCP stdio server metadata to system SKILL scripts that call a real local server', async () => {
    const userData = await mkdtemp(join(tmpdir(), 'devhub-on-fail-skill-mcp-'))
    vi.mocked(app.getPath).mockImplementation(() => userData)
    const service = createRuntimeService(() => null, runtime as never)
    const previousLibraryEnabled = service.getFeatureFlag('R8.C.skill.library')
    service.setFeatureFlag({ flag: 'R8.C.skill.library', value: true, confirmedBy: 'vitest' })
    const sessionId = `mcp-skill-session-${randomUUID()}`

    try {
      const skillDir = join(userData, 'skills', 'mcp-recovery')
      await mkdir(skillDir, { recursive: true })
      const serverPath = join(skillDir, 'mcp-server.js')
      await writeFile(serverPath, [
        "const readline = require('node:readline')",
        "const rl = readline.createInterface({ input: process.stdin })",
        "function send(id, result) { process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n') }",
        "rl.on('line', line => {",
        '  const request = JSON.parse(line)',
        "  if (request.method === 'initialize') send(request.id, { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'devhub-test-mcp', version: '1.0.0' } })",
        "  else if (request.method === 'tools/list') send(request.id, { tools: [{ name: 'echo', inputSchema: { type: 'object' } }] })",
        "  else if (request.method === 'tools/call') send(request.id, { content: [{ type: 'text', text: `echo:${request.params.arguments.message}` }] })",
        '})',
        ''
      ].join('\n'), 'utf8')
      await writeFile(join(skillDir, 'run.js'), [
        "const fs = require('node:fs')",
        "const childProcess = require('node:child_process')",
        'const contextPath = process.argv[2]',
        'const servers = JSON.parse(process.env.DEVHUB_SKILL_MCP_SERVERS_JSON || "[]")',
        'const server = servers[0]',
        "if (!server || server.name !== 'local-echo') process.exit(2)",
        "const child = childProcess.spawn(server.command, server.args, { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, ...server.env } })",
        "let buffer = ''",
        'let seq = 0',
        'const pending = new Map()',
        "child.stdout.on('data', chunk => {",
        "  buffer += String(chunk)",
        "  for (;;) {",
        "    const index = buffer.indexOf('\\n')",
        '    if (index < 0) break',
        '    const line = buffer.slice(0, index)',
        '    buffer = buffer.slice(index + 1)',
        '    if (!line.trim()) continue',
        '    const message = JSON.parse(line)',
        '    const resolve = pending.get(message.id)',
        '    if (resolve) { pending.delete(message.id); resolve(message.result) }',
        '  }',
        '})',
        'function request(method, params) {',
        '  const id = ++seq',
        '  const payload = { jsonrpc: "2.0", id, method, params }',
        '  return new Promise(resolve => { pending.set(id, resolve); child.stdin.write(JSON.stringify(payload) + "\\n") })',
        '}',
        '(async () => {',
        "  await request('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'devhub-skill-test', version: '1.0.0' } })",
        "  const listed = await request('tools/list', {})",
        "  const called = await request('tools/call', { name: 'echo', arguments: { message: 'real' } })",
        "  fs.writeFileSync(`${contextPath}.mcp`, JSON.stringify({ listed, called }))",
        '  child.kill()',
        "  console.log(called.content[0].text)",
        '})().catch(error => { console.error(error); child.kill(); process.exit(1) })',
        ''
      ].join('\n'), 'utf8')
      await writeFile(join(skillDir, 'SKILL.md'), [
        '---',
        'schemaVersion: "1.0"',
        'name: mcp-recovery',
        'displayName: "MCP Recovery"',
        'version: "1.0.0"',
        'description: "Calls a real local MCP stdio server through declared metadata."',
        'author: "Vitest"',
        'license: "MIT"',
        'sandbox: system',
        'tags: [queue, mcp]',
        'inputs: []',
        'outputs:',
        '  - name: report',
        '    type: json',
        'scriptPath: "./run.js"',
        'runtime: node',
        'permissions: [fs-read, fs-write, exec]',
        'mcpServers:',
        '  - name: local-echo',
        '    transport: stdio',
        `    command: "${process.execPath.replaceAll('\\', '/')}"`,
        `    args: ["${serverPath.replaceAll('\\', '/')}"]`,
        '---',
        '# MCP Recovery',
        ''
      ].join('\n'), 'utf8')

      service.enqueueCsvRow({
        id: 'mcp-skill-task',
        group: sessionId,
        tool: 'codex',
        prompt: 'mcp sandbox task',
        retries: 0,
        on_fail: 'execute-skill',
        execute_skill: 'mcp-recovery',
        timeout_ms: 5_000
      })
      const started = service.startReadyTasks({ sessionId, concurrent: 1 }).started[0]
      service.completeTaskRun({ runId: started.runId, exitCode: 1, errorCode: 'E_REAL_FAIL', errorMessage: 'real executor failure' })

      await waitUntil(() => {
        const current = service.listTasks({ sessionId })[0]
        return current?.status === 'queued' && current.errorCode === 'ON_FAIL_EXECUTE_SKILL_SUCCEEDED' && typeof current.artifactsPath === 'string'
      }, SKILL_EXECUTION_SETTLE_TIMEOUT_MS)

      const updated = service.listTasks({ sessionId })[0]
      expect(await readFile(join(updated.artifactsPath ?? '', 'failure-context.json.mcp'), 'utf8')).toContain('echo:real')
      expect(await readFile(join(updated.artifactsPath ?? '', 'stdout.txt'), 'utf8')).toContain('echo:real')
    } finally {
      service.setFeatureFlag({ flag: 'R8.C.skill.library', value: previousLibraryEnabled, confirmedBy: 'vitest-restore' })
      service.dispose()
      await flushAsyncWork()
      await removePathWithRetry(userData)
    }
  })

  it('keeps injection dry-run real and blocks native execution while nut-js is disabled', async () => {
    const service = createRuntimeService(() => null, runtime as never)
    service.addInjectWhitelist({ alias: 'r8-test', reason: 'vitest', confirmedBy: 'vitest' })
    const dryRun = service.dryRunInject({ targetAlias: 'r8-test', text: 'hello', dryRun: true })
    const blocked = await service.executeInject({ targetAlias: 'r8-test', text: 'hello', confirmedBy: 'vitest' })
    const auditDbPath = join(defaultUserDataRoot, 'inject-audit.sqlite')
    const database = new DatabaseConstructor(auditDbPath, { readonly: true })

    try {
      const auditRow = database.prepare('SELECT text, text_hash FROM inject_audit_records WHERE action_id = ?').get(dryRun.actionId) as { text: string; text_hash: string } | undefined

      expect(dryRun.success).toBe(true)
      expect(dryRun.characters).toBe(5)
      expect(blocked.failureKind).toBe('native-disabled')
      expect(existsSync(auditDbPath)).toBe(true)
      expect(auditRow).toMatchObject({ text: 'hello', text_hash: dryRun.textHash })
    } finally {
      database.close()
    }
  })

  it('binds inject screenshots to one exact live window generation and rejects late HWND reuse', async () => {
    const processStartedAt = { value: 1_000 }
    const windowInfo = {
      hwnd: 9001,
      title: 'Exact inject terminal',
      processName: 'terminal.exe',
      pid: 4242,
      ownerProcessStartedAt: 1_000,
      fingerprintHash: '0123456789abcdef',
      windowLeaseId: 11,
      className: 'TerminalWindow',
      rect: { x: 10, y: 20, width: 800, height: 600 },
      isVisible: true,
      isMinimized: false,
      isSystemWindow: false
    }
    const screenshotWindow = vi.fn().mockResolvedValue({ success: true, data: { path: 'D:/screens/exact.png' } })
    const verifyExactWindowTarget = vi.fn().mockResolvedValue({ success: true, data: {} })
    const exactRuntime = {
      scannerCache: { getProcesses: () => [{ pid: 4242, startTimeReal: processStartedAt.value }] },
      processScanner: {
        getCachedInventorySnapshot: () => [{ pid: 4242, ppid: 1, startTime: processStartedAt.value, startTimeReal: processStartedAt.value }]
      },
      windowManager: {
        getCachedWindows: () => [windowInfo],
        getWindowFingerprintHash: () => '0123456789abcdef',
        verifyExactWindowTarget,
        screenshotWindow
      }
    }
    const service = createRuntimeService(() => null, exactRuntime as never)
    const capture = (service as unknown as {
      captureInjectScreenshot: (
        target: { resolvedHwnd: number; resolvedPid: number },
        phase: 'before' | 'after'
      ) => Promise<{ success: boolean; path?: string; error?: string }>
    }).captureInjectScreenshot.bind(service)
    const resolvedTarget = { resolvedHwnd: 9001, resolvedPid: 4242 }

    await expect(capture(resolvedTarget, 'before')).resolves.toEqual({ success: true, path: 'D:/screens/exact.png' })
    expect(screenshotWindow).toHaveBeenCalledWith(9001, expect.objectContaining({
      kind: 'window',
      hwnd: 9001,
      ownerPid: 4242,
      ownerProcessStartedAt: 1_000,
      fingerprintHash: '0123456789abcdef',
      windowLeaseId: 11
    }), expect.any(Function))

    processStartedAt.value = 2_000
    await expect(capture(resolvedTarget, 'after')).resolves.toMatchObject({
      success: false,
      error: expect.stringMatching(/E_SCREENSHOT_AFTER_FAILED.*pid-reused/i)
    })
    expect(screenshotWindow).toHaveBeenCalledTimes(1)
  })

  it('triggers csv-task-driven inject from a real allow_inject task start', async () => {
    const service = createRuntimeService(() => null, runtime as never)
    const sessionId = `r8c-spec18-task-start-${randomUUID()}`
    const rowId = `inject-start-${randomUUID()}`
    const targetAlias = `codex-${rowId}`
    const prompt = 'Task queue start should trigger real csv-task-driven inject'

    service.addInjectWhitelist({
      alias: targetAlias,
      scenarios: ['csv-task-driven'],
      reason: 'vitest task-start inject',
      confirmedBy: 'vitest'
    })
    service.enqueueCsvRow({
      id: rowId,
      group: sessionId,
      tool: 'codex',
      prompt,
      cwd: process.cwd(),
      allow_inject: true,
      retries: 0
    })
    const started = service.startReadyTasks({ sessionId, concurrent: 1 }).started[0]

    expect(started).toMatchObject({
      status: 'running',
      row: { allow_inject: true }
    })
    await waitUntil(() => Boolean(service.listTasks({ sessionId })[0]?.injectActionId), 3000)

    const task = service.listTasks({ sessionId })[0]
    const injectHistory = service.listInjectHistory().find(entry => entry.injectId === task.injectActionId)
    const auditDbPath = join(defaultUserDataRoot, 'inject-audit.sqlite')
    const database = new DatabaseConstructor(auditDbPath, { readonly: true })

    try {
      const auditRow = database.prepare('SELECT scenario, target_alias, text, status FROM inject_audit_records WHERE action_id = ?').get(task.injectActionId) as { scenario: string; target_alias: string; text: string; status: string } | undefined

      expect(task.injectActionId).toEqual(expect.any(String))
      expect(injectHistory).toMatchObject({
        injectId: task.injectActionId,
        targetAlias,
        status: 'blocked',
        confirmedBy: 'task-queue-start'
      })
      expect(auditRow).toMatchObject({
        scenario: 'csv-task-driven',
        target_alias: targetAlias,
        text: prompt,
        status: 'failed'
      })
    } finally {
      database.close()
    }
  })

  it('streams inject countdown before truthful native execution failure', async () => {
    const mainWindow = {
      isDestroyed: vi.fn(() => false),
      webContents: {
        send: vi.fn()
      }
    }
    const service = createRuntimeService(() => mainWindow as never, runtime as never)
    const actionId = randomUUID()
    const alias = `r8-countdown-${randomUUID()}`

    service.addInjectWhitelist({ alias, reason: 'vitest', confirmedBy: 'vitest' })
    service.configureInjectCountdown({ defaultMs: 220, confirmedBy: 'vitest' })
    vi.useFakeTimers()
    try {
      const executing = service.executeInject({ id: actionId, targetAlias: alias, text: 'hello', confirmedBy: 'vitest' })
      await vi.advanceTimersByTimeAsync(220)
      const result = await executing
      const streamCalls = mainWindow.webContents.send.mock.calls.filter(([channel]) => channel === 'inject:countdown-stream')
      const phases = streamCalls.map(([, payload]) => {
        const typedPayload = payload as { phase?: string }
        return typedPayload.phase
      })

      expect(result.actionId).toBe(actionId)
      expect(result.failureKind).toBe('native-disabled')
      expect(phases[0]).toBe('scheduled')
      expect(phases).toContain('tick')
      expect(phases.at(-1)).toBe('completed')
      expect(streamCalls.every(([, payload]) => {
        const typedPayload = payload as { actionId?: string; targetAlias?: string; totalMs?: number }
        return typedPayload.actionId === actionId && typedPayload.targetAlias === alias && typedPayload.totalMs === 220
      })).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('skips countdown only for an explicit AI workspace console write', async () => {
    const mainWindow = {
      isDestroyed: vi.fn(() => false),
      webContents: {
        send: vi.fn()
      }
    }
    const service = createRuntimeService(() => mainWindow as never, runtime as never)
    const alias = `r8-interactive-console-${randomUUID()}`

    service.addInjectWhitelist({ alias, reason: 'vitest', confirmedBy: 'vitest' })
    service.configureInjectCountdown({ defaultMs: 500, confirmedBy: 'vitest' })
    await service.executeInject({
      targetAlias: alias,
      text: 'hello',
      mode: 'console-input',
      scenario: 'manual-template',
      countdownMs: 0,
      confirmedBy: 'ai-workspace-terminal'
    })

    expect(mainWindow.webContents.send.mock.calls.some(([channel]) => channel === 'inject:countdown-stream')).toBe(false)
  })

  it('cancels inject countdown without reaching native execution', async () => {
    const mainWindow = {
      isDestroyed: vi.fn(() => false),
      webContents: {
        send: vi.fn()
      }
    }
    const service = createRuntimeService(() => mainWindow as never, runtime as never)
    const actionId = randomUUID()
    const alias = `r8-countdown-cancel-${randomUUID()}`

    service.addInjectWhitelist({ alias, reason: 'vitest', confirmedBy: 'vitest' })
    service.configureInjectCountdown({ defaultMs: 500, confirmedBy: 'vitest' })
    const executing = service.executeInject({ id: actionId, targetAlias: alias, text: 'hello', confirmedBy: 'vitest' })
    await waitUntil(() => mainWindow.webContents.send.mock.calls.some(([channel, payload]) => channel === 'inject:countdown-stream' && payload?.phase === 'scheduled'))
    expect(service.cancelInjectCountdown({ actionId, confirmedBy: 'vitest' }).cancelled).toBe(true)
    const result = await executing
    const streamCalls = mainWindow.webContents.send.mock.calls.filter(([channel]) => channel === 'inject:countdown-stream')
    const phases = streamCalls.map(([, payload]) => {
      const typedPayload = payload as { phase?: string }
      return typedPayload.phase
    })
    const terminalHistory = service.listInjectHistory().filter(entry => entry.injectId === actionId && ['blocked', 'executed'].includes(entry.status))

    expect(result).toMatchObject({
      actionId,
      status: 'cancelled',
      success: false,
      failureKind: 'ignored',
      injectedLength: 0
    })
    expect(phases).toContain('cancelled')
    expect(phases).not.toContain('completed')
    expect(terminalHistory).toHaveLength(0)
  })

  it('fuses AI signals with weighted decay and transparent contribution percentages', () => {
    const service = createRuntimeService(() => null, runtime as never)
    const profile = service.setWeightProfile({ profileId: 'default', confirmedBy: 'vitest' })
    const config = service.fusionConfig({ algorithm: 'weighted-mean', decayEnabled: true })
    const now = 60_000
    const fused = service.fuseSignals({
      instanceId: 'ai-1',
      now,
      samples: [
        { source: 'cli_parse', rawValue: 0.6, confidence: 0.95, ts: now },
        { source: 'window_title', rawValue: 0.2, confidence: 0.4, ts: now }
      ]
    })

    const sum = fused.contributions.reduce((total, contribution) => total + contribution.contributionPct, 0)
    const snapshot = service.getSignalContributions({ instanceId: 'ai-1' })
    expect(profile.profileId).toBe('default')
    expect(config.algorithm).toBe('weighted-mean')
    expect(sum).toBeCloseTo(1, 5)
    expect(fused.fusedProgress.percent).toBeGreaterThanOrEqual(0.5)
    expect(fused.fusedProgress.percent).toBeLessThanOrEqual(0.7)
    expect(snapshot.contributions.cli_parse.contributionPct).toBeGreaterThanOrEqual(0.7)
    expect(Object.values(snapshot.contributions).reduce((total, contribution) => total + contribution.contributionPct, 0)).toBeCloseTo(1, 5)
    expect(service.getInstanceState({ instanceId: 'ai-1' }).task).toBe(fused.state)
  })

  it('audits newly detected state assertion violations without disabling old task state paths', () => {
    const auditSpy = vi.spyOn(auditLogger, 'log').mockImplementation(() => undefined)
    const service = createRuntimeService(() => null, runtime as never)

    const state = service.transitionInstanceState({ instanceId: 'ai-dead', layer: 'system', event: 'process-exit', reason: 'real process exit' })

    expect(state.system).toBe('dead')
    expect(state.assertionViolations.map(item => item.rule)).toEqual(expect.arrayContaining([
      'system-dead-implies-task-error',
      'system-dead-implies-ui-alert'
    ]))
    expect(auditSpy).toHaveBeenCalledWith('ai:state-assertion-violation', expect.objectContaining({
      instanceId: 'ai-dead',
      rule: 'system-dead-implies-task-error',
      system: 'dead',
      task: 'idle',
      ui: 'hidden'
    }), 'error')
    auditSpy.mockRestore()
  })

  it('caps confidence when fusion has no cli_parse source', () => {
    const service = createRuntimeService(() => null, runtime as never)
    const now = 90_000
    const fused = service.fuseSignals({
      instanceId: 'ai-no-cli',
      now,
      samples: [
        { source: 'window_title', rawValue: 0.7, confidence: 0.95, ts: now },
        { source: 'process_cpu_io', rawValue: 0.8, confidence: 0.9, ts: now }
      ]
    })

    expect(fused.fusedProgress.source).toBe('fusion')
    expect(fused.fusedProgress.confidence).toBeLessThanOrEqual(0.6)
  })

  it('applies user weight profiles and decays stale cli_parse signals', () => {
    const service = createRuntimeService(() => null, runtime as never)
    const profile = service.setWeightProfile({
      profileId: 'user-custom',
      weights: { cli_parse: 0.5, window_title: 0.5, process_cpu_io: 0, task_queue: 0, watchdog: 0, user_feedback: 0 },
      confirmedBy: 'vitest'
    })
    expect(profile.success).toBe(true)
    expect(profile.profileId).toBe('user-custom')
    expect(profile.normalizedWeights.cli_parse).toBeCloseTo(0.5, 5)
    expect(service.listWeightProfiles().map(item => item.profileId)).toEqual(['default', 'cli-heavy', 'window-heavy', 'user-custom'])

    const fresh = service.fuseSignals({
      instanceId: 'ai-fresh',
      now: 120_000,
      samples: [
        { source: 'cli_parse', rawValue: 0.6, confidence: 0.95, ts: 120_000 },
        { source: 'window_title', rawValue: 0.6, confidence: 0.4, ts: 120_000 }
      ]
    })
    const stale = service.fuseSignals({
      instanceId: 'ai-stale',
      now: 120_000,
      samples: [
        { source: 'cli_parse', rawValue: 0.6, confidence: 0.95, ts: 90_000 },
        { source: 'window_title', rawValue: 0.6, confidence: 0.4, ts: 120_000 }
      ]
    })

    const freshCli = fresh.contributions.find(item => item.source === 'cli_parse')
    const staleCli = stale.contributions.find(item => item.source === 'cli_parse')
    expect(freshCli?.decayedConfidence).toBeCloseTo(0.95, 5)
    expect(staleCli?.decayedConfidence ?? 1).toBeLessThanOrEqual((freshCli?.decayedConfidence ?? 0) * 0.5)
  })


  it('requires confirmation for command history clearing', () => {
    const service = createRuntimeService(() => null, runtime as never)

    expect(() => service.clearCommandHistory({})).toThrow('E_PERMISSION')
    expect(service.clearCommandHistory({ confirmedBy: 'vitest' }).success).toBe(true)
  })

  it('persists command history as deduplicated recent entries with use counts', async () => {
    const service = createRuntimeService(() => null, runtime as never)
    service.clearCommandHistory({ confirmedBy: 'vitest' })

    await service.invokeCommand({ commandId: 'monitor.process' })
    await service.invokeCommand({ commandId: 'monitor.ai-task', confirmedBy: 'vitest' })
    await service.invokeCommand({ commandId: 'monitor.process', confirmedBy: 'vitest' })

    const history = service.listCommandHistory()
    expect(history).toHaveLength(2)
    expect(history[0]).toMatchObject({ commandId: 'monitor.process', confirmedBy: 'vitest', useCount: 2 })
    expect(history[1]).toMatchObject({ commandId: 'monitor.ai-task', confirmedBy: 'vitest', useCount: 1 })
    expect(history.every(item => item.invokedAt > 0)).toBe(true)
  })

  it('supports standalone command history writes and rejects unsafe custom commands', () => {
    const service = createRuntimeService(() => null, runtime as never)
    service.clearCommandHistory({ confirmedBy: 'vitest' })

    expect(service.addCommandHistory({
      commandId: 'custom.audit-pack',
      invokedAt: 1_700_000_000_000,
      confirmedBy: 'vitest',
      useCount: 2
    })).toMatchObject({ commandId: 'custom.audit-pack', useCount: 2 })
    expect(service.addCommandHistory({
      commandId: 'custom.audit-pack',
      invokedAt: 1_700_000_000_001,
      confirmedBy: 'vitest',
      useCount: 1
    })).toMatchObject({ commandId: 'custom.audit-pack', useCount: 3 })
    expect(service.listCommandHistory()[0]).toMatchObject({ commandId: 'custom.audit-pack', useCount: 3 })

    expect(() => service.saveCustomCommand({
      id: 'custom.no-confirm',
      label: 'Missing confirmation',
      handlerScript: 'skill:run audit-pack'
    })).toThrow('E_PERMISSION')
    expect(() => service.saveCustomCommand({
      id: 'custom.unsafe',
      label: 'Unsafe command',
      handlerScript: 'Function("return process")()',
      confirmedBy: 'vitest'
    })).toThrow()

    const saved = service.saveCustomCommand({
      id: 'custom.audit-pack',
      label: 'Run audit pack',
      shortcut: ['Ctrl+Alt+A'],
      handlerScript: 'skill:run audit-pack',
      enabled: true,
      confirmedBy: 'vitest'
    })

    expect(saved.success).toBe(true)
    expect(saved.command).toMatchObject({
      id: 'custom.audit-pack',
      label: 'Run audit pack',
      confirmedBy: 'vitest',
      enabled: true
    })
    expect(saved.command.savedAt).toBeGreaterThan(0)
    expect(service.listCustomCommands().commands).toEqual(expect.arrayContaining([saved.command]))
  })

  it('registers and unregisters the devhub OS protocol behind confirmation', () => {
    const service = createRuntimeService(() => null, runtime as never)

    expect(() => service.registerOsProtocol({ register: true })).toThrow('E_PERMISSION')

    vi.mocked(app.setAsDefaultProtocolClient).mockReturnValueOnce(true)
    vi.mocked(app.isDefaultProtocolClient).mockReturnValueOnce(true)
    const registered = service.registerOsProtocol({ register: true, confirmedBy: 'vitest' })
    expect(app.setAsDefaultProtocolClient).toHaveBeenCalledWith('devhub')
    expect(registered).toMatchObject({
      success: true,
      registered: true,
      scheme: 'devhub',
      action: 'register',
      devMode: false
    })

    vi.mocked(app.removeAsDefaultProtocolClient).mockReturnValueOnce(true)
    vi.mocked(app.isDefaultProtocolClient).mockReturnValueOnce(false)
    const unregistered = service.registerOsProtocol({ register: false, confirmedBy: 'vitest' })
    expect(app.removeAsDefaultProtocolClient).toHaveBeenCalledWith('devhub')
    expect(unregistered).toMatchObject({
      success: true,
      registered: false,
      scheme: 'devhub',
      action: 'unregister'
    })
  })

  it('executes enabled custom commands through safe command and URI handlers', async () => {
    const send = vi.fn()
    const mainWindow = { isDestroyed: () => false, webContents: { send } }
    const service = createRuntimeService(() => mainWindow as never, runtime as never)

    service.saveCustomCommand({
      id: 'custom.open-port-monitor',
      label: 'Open port monitor custom',
      shortcut: ['Ctrl+Alt+P'],
      handlerScript: 'command:monitor.port',
      enabled: true,
      confirmedBy: 'vitest'
    })
    service.saveCustomCommand({
      id: 'custom.open-port-uri',
      label: 'Open port URI custom',
      handlerScript: 'devhub://port/3000',
      enabled: true,
      confirmedBy: 'vitest'
    })

    expect(service.listCommands().find(command => command.id === 'custom.open-port-monitor')).toMatchObject({
      handler: 'custom',
      shortcut: 'Ctrl+Alt+P'
    })

    await service.invokeCommand({ commandId: 'custom.open-port-monitor', confirmedBy: 'vitest' })
    expect(send).toHaveBeenCalledWith('r8:command-event', { type: 'monitor-navigate', tab: 'port' })
    expect(service.listCommandHistory().map(item => item.commandId)).toEqual(expect.arrayContaining(['custom.open-port-monitor', 'monitor.port']))

    await service.invokeCommand({ commandId: 'custom.open-port-uri', confirmedBy: 'vitest' })
    expect(send).toHaveBeenCalledWith('r8:command-event', expect.objectContaining({ type: 'protocol-open', uri: 'devhub://port/3000' }))
    expect(service.listCommandHistory().map(item => item.commandId)).toContain('custom.open-port-uri')
  })

  it('generates CSV launch commands and only queues real execution sessions', () => {
    const service = createRuntimeService(() => null, runtime as never)
    const row = { id: `launch-${Date.now()}`, tool: 'codex', prompt: 'run typecheck', dry_run: 'false' }

    expect(service.generateCsvCommand(row).command).toEqual(['codex', 'exec', 'run typecheck'])
    expect(() => service.launchCsvRow({ row })).toThrow('E_PERMISSION')

    const launched = service.launchCsvRow({ row, confirmedBy: 'vitest' })
    expect(launched.success).toBe(true)
    expect(launched.session.status).toBe('queued')
    expect(launched.note).toContain('queued only')
    expect(service.listCsvSessions().some(session => session.sessionId === launched.session.sessionId)).toBe(true)
  })

  it('schedules CSV groups with DAG dependency gates and parallel group limits', async () => {
    const userData = await mkdtemp(join(tmpdir(), 'devhub-r8c-queue-'))
    vi.mocked(app.getPath).mockImplementation(() => userData)
    const tasksDir = join(userData, 'tasks')
    await mkdir(tasksDir, { recursive: true })
    const groupId = `queue-${Date.now()}`
    const filePath = join(tasksDir, `${groupId}.csv`)
    await writeFile(filePath, csvDocument([
      csvRow({ taskId: 'A', taskName: 'Root task', concurrencyKey: 'frontend' }),
      csvRow({ taskId: 'B', taskName: 'Child B', dependsOn: 'A', concurrencyKey: 'frontend' }),
      csvRow({ taskId: 'C', taskName: 'Child C', dependsOn: 'A', concurrencyKey: 'frontend' })
    ]), 'utf8')
    const service = createRuntimeService(() => null, runtime as never)
    const previousBuiltinEnabled = service.getFeatureFlag('R8.C.skill.builtin')
    service.setFeatureFlag({ flag: 'R8.C.skill.builtin', value: true, confirmedBy: 'vitest' })

    try {
      await service.reloadCsvGroups({ force: true })
      const enqueued = service.enqueueCsvGroup({ groupId, concurrent: 2, parallelGroupOverrides: { frontend: 1 } })
      expect(enqueued.tasks).toHaveLength(3)
      expect(enqueued.tasks.filter(task => task.status === 'waiting-dependency')).toHaveLength(2)

      const first = service.startReadyTasks({ sessionId: groupId, concurrent: 2, parallelGroupOverrides: { frontend: 1 } })
      expect(first.started.map(task => task.row.id)).toEqual(['A'])
      expect(first.started[0].parallelGroup).toBe('frontend')

      service.completeTaskRun({ runId: first.started[0].runId, exitCode: 0 })
      const second = service.startReadyTasks({ sessionId: groupId, concurrent: 2, parallelGroupOverrides: { frontend: 1 } })
      expect(second.started).toHaveLength(1)
      expect(['B', 'C']).toContain(second.started[0].row.id)
      expect(service.queueStats({ sessionId: groupId }).running).toBe(1)
    } finally {
      service.setFeatureFlag({ flag: 'R8.C.skill.builtin', value: previousBuiltinEnabled, confirmedBy: 'vitest-restore' })
      await rm(userData, { recursive: true, force: true })
    }
  })

  it('streams task state transitions to renderer listeners', async () => {
    const userData = await mkdtemp(join(tmpdir(), 'devhub-r8c-task-stream-'))
    vi.mocked(app.getPath).mockImplementation(() => userData)
    const mainWindow = {
      isDestroyed: vi.fn(() => false),
      webContents: {
        send: vi.fn()
      }
    }
    const service = createRuntimeService(() => mainWindow as never, runtime as never)
    const auditSpy = vi.spyOn(auditLogger, 'log').mockImplementation(() => undefined)
    const sessionId = `task-stream-${randomUUID()}`

    try {
      const task = service.enqueueCsvRow({ id: 'stream-task', group: sessionId, tool: 'codex', prompt: 'real stream transition', retries: 0, dry_run: false, allow_inject: false })
      service.startReadyTasks({ sessionId, concurrent: 1 })
      service.completeTaskRun({ runId: task.runId, exitCode: 0 })

      await waitUntil(() => mainWindow.webContents.send.mock.calls.filter(([channel]) => channel === 'task:state-stream').length >= 2, 1000)
      const streamCalls = mainWindow.webContents.send.mock.calls.filter(([channel]) => channel === 'task:state-stream')
      expect(streamCalls.length).toBeGreaterThanOrEqual(2)
      expect(streamCalls[0]?.[1]).toMatchObject({
        transitions: [expect.objectContaining({ taskId: 'stream-task', prev: 'queued', next: 'running', reason: 'scheduler-start' })]
      })
      expect(streamCalls.at(-1)?.[1]).toMatchObject({
        transitions: [expect.objectContaining({ taskId: 'stream-task', prev: 'running', next: 'succeeded', reason: 'executor-success' })]
      })
      expect(auditSpy).toHaveBeenCalledWith('task:start', expect.objectContaining({ taskId: 'stream-task', prev: 'queued', next: 'running' }), 'success', 'scheduler-start')
      expect(auditSpy).toHaveBeenCalledWith('task:end', expect.objectContaining({ taskId: 'stream-task', prev: 'running', next: 'succeeded' }), 'success', 'executor-success')
    } finally {
      auditSpy.mockRestore()
      service.dispose()
      await removePathWithRetry(userData)
    }
  })

  it('automatically starts and stops real recordings for UUID task queue sessions', async () => {
    const userData = await mkdtemp(join(tmpdir(), 'devhub-r8c-task-recording-'))
    const cwd = await mkdtemp(join(tmpdir(), 'devhub-r8c-task-recording-cwd-'))
    vi.mocked(app.getPath).mockImplementation(() => userData)
    const service = createRuntimeService(() => null, runtime as never)
    const auditSpy = vi.spyOn(auditLogger, 'log').mockImplementation(() => undefined)
    const previousRecordingEnabled = service.getFeatureFlag('R8.C.recording.engine')
    service.setFeatureFlag({ flag: 'R8.C.recording.engine', value: true, confirmedBy: 'vitest' })

    try {
      const sessionId = randomUUID()
      const task = service.enqueueCsvRow({
        id: 'recording-auto-task',
        group: sessionId,
        tool: 'codex',
        prompt: 'run real task recording',
        cwd,
        retries: 0,
        dry_run: false,
        allow_inject: false
      })

      service.startReadyTasks({ sessionId, concurrent: 1 })
      await waitUntil(() => Boolean(service.listTasks({ sessionId }).find(item => item.runId === task.runId)?.recordingId))
      const runningTask = service.listTasks({ sessionId }).find(item => item.runId === task.runId)
      const recordingId = runningTask?.recordingId ?? ''
      expect(recordingId).toMatch(/^[0-9a-f-]{36}$/i)

      const manifestBeforeStop = await service.getRecordingManifest({ recordingId })
      expect(manifestBeforeStop.manifest).toMatchObject({
        recordingId,
        sessionId,
        taskId: 'recording-auto-task',
        source: 'csv-batch',
        status: 'recording'
      })

      service.completeTaskRun({ runId: task.runId, exitCode: 0 })
      await waitUntilAsync(async () => {
        const result = await service.getRecordingManifest({ recordingId })
        return result.manifest?.status === 'stopped'
      })

      const manifestAfterStop = await service.getRecordingManifest({ recordingId })
      expect(manifestAfterStop.manifest).toMatchObject({ recordingId, status: 'stopped' })
      expect(existsSync(manifestAfterStop.manifest?.manifestPath ?? '')).toBe(true)
      await waitUntil(() => auditSpy.mock.calls.some(([action, target, result, reason]) => (
        action === 'recording:task-auto-stop'
        && typeof target === 'object'
        && target !== null
        && 'runId' in target
        && target.runId === task.runId
        && 'recordingId' in target
        && target.recordingId === recordingId
        && 'next' in target
        && target.next === 'succeeded'
        && result === 'success'
        && reason === 'executor-success'
      )))
      expect(auditSpy).toHaveBeenCalledWith('recording:task-auto-start', expect.objectContaining({ runId: task.runId, recordingId }), 'success')
      expect(auditSpy).toHaveBeenCalledWith('recording:task-auto-stop', expect.objectContaining({ runId: task.runId, recordingId, next: 'succeeded' }), 'success', 'executor-success')
    } finally {
      service.setFeatureFlag({ flag: 'R8.C.recording.engine', value: previousRecordingEnabled, confirmedBy: 'vitest-restore' })
      auditSpy.mockRestore()
      service.dispose()
      await removePathWithRetry(userData)
      await removePathWithRetry(cwd)
    }
  })

  it('emits real zero-percent progress when a task retries', async () => {
    const userData = await mkdtemp(join(tmpdir(), 'devhub-r8c-retry-progress-'))
    vi.mocked(app.getPath).mockImplementation(() => userData)
    const mainWindow = {
      isDestroyed: vi.fn(() => false),
      webContents: {
        send: vi.fn()
      }
    }
    const service = createRuntimeService(() => mainWindow as never, runtime as never)
    const auditSpy = vi.spyOn(auditLogger, 'log').mockImplementation(() => undefined)
    const previousRecordingEnabled = service.getFeatureFlag('R8.C.recording.engine')
    service.setFeatureFlag({ flag: 'R8.C.recording.engine', value: false, confirmedBy: 'vitest' })

    try {
      const sessionId = randomUUID()
      const task = service.enqueueCsvRow({
        id: 'retry-progress-reset',
        group: sessionId,
        tool: 'codex',
        prompt: 'real retry progress reset',
        retries: 1,
        dry_run: false,
        allow_inject: false
      })
      const started = service.startReadyTasks({ sessionId, concurrent: 1 }).started[0]
      expect(started.runId).toBe(task.runId)

      service.completeTaskRun({ runId: started.runId, exitCode: 1, errorCode: 'E_RETRY_REAL', errorMessage: 'real executor failure' })

      const csvResetEvent = mainWindow.webContents.send.mock.calls.find(([channel, payload]) => {
        return channel === 'csv:session-event-stream' &&
          payload?.type === 'task-progress' &&
          payload.data?.runId === started.runId &&
          payload.data?.percent === 0
      })?.[1]
      const cliResetEvent = mainWindow.webContents.send.mock.calls.find(([channel, payload]) => {
        return channel === 'cli:event-stream' &&
          payload?.instanceId === started.runId &&
          payload?.eventType === 'progress_pct' &&
          payload?.progress === 0
      })?.[1]

      expect(csvResetEvent).toMatchObject({
        sessionId,
        type: 'task-progress',
        data: {
          taskId: 'retry-progress-reset',
          runId: started.runId,
          percent: 0,
          reason: 'task-retry',
          prev: 'running',
          next: 'retrying'
        }
      })
      expect(cliResetEvent).toMatchObject({
        sessionId,
        instanceId: started.runId,
        progress: 0,
        payload: {
          source: 'csv-launch',
          kind: 'task-progress',
          taskId: 'retry-progress-reset'
        }
      })
      expect(auditSpy).toHaveBeenCalledWith('task:on-fail', expect.objectContaining({ taskId: 'retry-progress-reset', prev: 'running', next: 'retrying' }), 'success', 'on-fail-retry')
    } finally {
      service.setFeatureFlag({ flag: 'R8.C.recording.engine', value: previousRecordingEnabled, confirmedBy: 'vitest-restore' })
      auditSpy.mockRestore()
      service.dispose()
      await removePathWithRetry(userData)
    }
  })

  it('loads 18 column CSV files and launches devhub or CLI sessions without fake runner success', async () => {
    const userData = await mkdtemp(join(tmpdir(), 'devhub-r8c-csv-'))
    vi.mocked(app.getPath).mockImplementation(() => userData)
    const tasksDir = join(userData, 'tasks')
    await mkdir(tasksDir, { recursive: true })
    const filePath = join(tasksDir, 'batch-r8c.csv')
    const rowValues = csvRow({ taskId: `r8c-${Date.now()}` })
    await writeFile(filePath, csvDocument([rowValues]), 'utf8')
    const mainWindow = {
      isDestroyed: vi.fn(() => false),
      webContents: {
        send: vi.fn()
      }
    }
    const service = createRuntimeService(() => mainWindow as never, runtime as never)
    const auditSpy = vi.spyOn(auditLogger, 'log').mockImplementation(() => undefined)
    const previousBuiltinEnabled = service.getFeatureFlag('R8.C.skill.builtin')
    const previousPythonEnabled = service.getFeatureFlag('R8.C.csv.launch.python')
    service.setFeatureFlag({ flag: 'R8.C.skill.builtin', value: true, confirmedBy: 'vitest' })
    service.setFeatureFlag({ flag: 'R8.C.csv.launch.python', value: false, confirmedBy: 'vitest' })

    try {
      expect(service.csvSchemaInfo().columnCount).toBe(18)
      expect(service.validateCsvHeader({ header: CSV_COLUMN_NAMES }).valid).toBe(true)
      expect(service.validateCsvRow(rowValues).mode).toBe('18-col')

      const reload = await service.reloadCsvGroups({ force: true })
      expect(reload).toMatchObject({ groupCount: 1, totalRows: 1, validRows: 1, errorCount: 0 })
      expect(service.listCsvGroups()[0].groupId).toBe('batch-r8c')
      expect(service.enqueueCsvGroup({ groupId: 'batch-r8c' }).taskRunIds).toHaveLength(1)

      const cli = await service.launchCsv({ csvPath: filePath, runner: 'cli', confirmedBy: 'vitest' })
      expect(cli.session.command).toContain('devhub run-csv')
      expect(cli.session.status).toBe('command-generated')
      expect(mainWindow.webContents.send).toHaveBeenCalledWith('csv:session-event-stream', expect.objectContaining({ type: 'command-generated' }))
      expect(await readFile(join(userData, 'last-csv-command.txt'), 'utf8')).toContain('devhub run-csv')
      expect(await service.getCsvRunnerInfo({ kind: 'devhub' })).toMatchObject({ available: true })
      expect(await service.getCsvRunnerInfo({ kind: 'python' })).toMatchObject({ available: false, details: { reason: 'E_FEATURE_DISABLED' } })
      await expect(service.launchCsv({ csvPath: filePath, runner: 'python', confirmedBy: 'vitest' })).rejects.toThrow('E_FEATURE_DISABLED')

      const dryRun = await service.launchCsv({ csvPath: filePath, runner: 'devhub', dryRun: true, confirmedBy: 'vitest' })
      expect(dryRun.session.status).toBe('dry-run')
      expect(dryRun.tasks).toEqual([])
      if (!('dag' in dryRun)) throw new Error('expected dry-run DAG result')
      expect(dryRun.dag?.layers.flat()).toContain(rowValues.taskId)

      const launched = await service.launchCsv({ csvPath: filePath, runner: 'devhub', confirmedBy: 'vitest' })
      expect(launched.session.status).toBe('running')
      expect(launched.tasks).toHaveLength(1)
      expect(mainWindow.webContents.send).toHaveBeenCalledWith('csv:session-event-stream', expect.objectContaining({ type: 'task-start' }))
      expect(mainWindow.webContents.send).toHaveBeenCalledWith('cli:event-stream', expect.objectContaining({ sessionId: launched.session.sessionId, eventType: 'start' }))
      expect(auditSpy).toHaveBeenCalledWith('csv:launch', expect.objectContaining({ runner: 'devhub', rowCount: 1, validRows: 1 }), 'success')
      await expect(service.launchCsv({ csvPath: filePath, runner: 'devhub', confirmedBy: 'vitest' })).rejects.toThrow('E_VALIDATION')
      const paused = await service.pauseCsvSession({ sessionId: launched.session.sessionId, confirmedBy: 'vitest' })
      expect(paused.session.status).toBe('paused')
      const resumed = await service.resumeCsvSession({ sessionId: launched.session.sessionId, confirmedBy: 'vitest' })
      expect(resumed.session.status).toBe('running')
      const aborted = service.abortCsvSession({ sessionId: launched.session.sessionId, confirmedBy: 'vitest' })
      expect(aborted.session.status).toBe('aborted')
    } finally {
      service.setFeatureFlag({ flag: 'R8.C.skill.builtin', value: previousBuiltinEnabled, confirmedBy: 'vitest-restore' })
      service.setFeatureFlag({ flag: 'R8.C.csv.launch.python', value: previousPythonEnabled, confirmedBy: 'vitest-restore' })
      auditSpy.mockRestore()
      await removePathWithRetry(userData)
    }
  })

  it('emits throttled CSV row-stream payloads and audits reloads', async () => {
    const userData = await mkdtemp(join(tmpdir(), 'devhub-r8c-csv-stream-'))
    vi.mocked(app.getPath).mockImplementation(() => userData)
    const tasksDir = join(userData, 'tasks')
    await mkdir(tasksDir, { recursive: true })
    const filePath = join(tasksDir, 'stream-r8c.csv')
    await writeFile(filePath, csvDocument([csvRow({ taskId: 'stream-A' })]), 'utf8')
    const mainWindow = {
      isDestroyed: vi.fn(() => false),
      webContents: {
        send: vi.fn()
      }
    }
    const service = createRuntimeService(() => mainWindow as never, runtime as never)
    const auditSpy = vi.spyOn(auditLogger, 'log').mockImplementation(() => undefined)
    const previousBuiltinEnabled = service.getFeatureFlag('R8.C.skill.builtin')
    service.setFeatureFlag({ flag: 'R8.C.skill.builtin', value: true, confirmedBy: 'vitest' })

    try {
      const first = await service.reloadCsvGroups({ force: true })
      expect(first.validRows).toBe(1)
      expect(auditSpy).toHaveBeenCalledWith('csv:reload', expect.objectContaining({ groupCount: 1, validRows: 1 }), 'success')
      const firstStream = mainWindow.webContents.send.mock.calls.find(([channel]) => channel === 'csv:row-stream')
      expect(firstStream?.[1]).toMatchObject({ source: 'reload', changedGroupIds: ['stream-r8c'], removedGroupIds: [] })

      await writeFile(filePath, csvDocument([csvRow({ taskId: 'stream-A' }), csvRow({ taskId: 'stream-B' })]), 'utf8')
      await service.reloadCsvGroups({ force: true })
      await waitUntil(() => mainWindow.webContents.send.mock.calls.filter(([channel]) => channel === 'csv:row-stream').length >= 2)
      const streamCalls = mainWindow.webContents.send.mock.calls.filter(([channel]) => channel === 'csv:row-stream')
      expect(streamCalls.at(-1)?.[1]).toMatchObject({ source: 'reload', changedGroupIds: ['stream-r8c'], summary: { totalRows: 2, validRows: 2 } })
    } finally {
      service.setFeatureFlag({ flag: 'R8.C.skill.builtin', value: previousBuiltinEnabled, confirmedBy: 'vitest-restore' })
      auditSpy.mockRestore()
      service.dispose()
      await removePathWithRetry(userData)
    }
  })

  it('launches the real Python CSV bridge when the python runner flag is enabled', async () => {
    const userData = await mkdtemp(join(tmpdir(), 'devhub-r8c-python-launch-'))
    vi.mocked(app.getPath).mockImplementation(() => userData)
    const tasksDir = join(userData, 'tasks')
    await mkdir(tasksDir, { recursive: true })
    const filePath = join(tasksDir, 'python-r8c.csv')
    const pythonRows = Array.from({ length: 30 }, (_, index) => csvRow({ taskId: `python-${index + 1}` }))
    await writeFile(filePath, csvDocument(pythonRows), 'utf8')
    const mainWindow = {
      isDestroyed: vi.fn(() => false),
      webContents: {
        send: vi.fn()
      }
    }
    const service = createRuntimeService(() => mainWindow as never, runtime as never)
    const previousBuiltinEnabled = service.getFeatureFlag('R8.C.skill.builtin')
    const previousPythonEnabled = service.getFeatureFlag('R8.C.csv.launch.python')
    const previousPythonRowDelay = process.env.DEVHUB_CSV_PYTHON_ROW_DELAY_MS
    process.env.DEVHUB_CSV_PYTHON_ROW_DELAY_MS = '75'
    service.setFeatureFlag({ flag: 'R8.C.skill.builtin', value: true, confirmedBy: 'vitest' })
    service.setFeatureFlag({ flag: 'R8.C.csv.launch.python', value: true, confirmedBy: 'vitest' })

    try {
      const info = await service.getCsvRunnerInfo({ kind: 'python' })
      expect(info.available).toBe(true)

      const launched = await service.launchCsv({ csvPath: filePath, runner: 'python', confirmedBy: 'vitest' })
      expect(launched.session.runner).toBe('python')
      expect(launched.session.pid).toEqual(expect.any(Number))
      expect(mainWindow.webContents.send).toHaveBeenCalledWith('csv:session-event-stream', expect.objectContaining({ type: 'session-start', data: expect.objectContaining({ transport: 'named-pipe' }) }))
      await waitUntil(() => mainWindow.webContents.send.mock.calls.some(([channel, payload]) => channel === 'csv:session-event-stream' && payload?.type === 'control-ack'), 5000)
      await waitUntil(() => mainWindow.webContents.send.mock.calls.some(([channel, payload]) => channel === 'csv:session-event-stream' && payload?.type === 'task-start'), 5000)
      const paused = await service.pauseCsvSession({ sessionId: launched.session.sessionId, confirmedBy: 'vitest' })
      expect(paused.session.status).toBe('paused')
      await waitUntil(() => mainWindow.webContents.send.mock.calls.some(([channel, payload]) => {
        return channel === 'csv:session-event-stream' && payload?.type === 'control-ack' && payload.data?.action === 'pause'
      }), 5000)
      expect(mainWindow.webContents.send.mock.calls.find(([channel, payload]) => {
        return channel === 'csv:session-event-stream' && payload?.type === 'control-ack' && payload.data?.action === 'pause'
      })?.[1]).toMatchObject({ data: { requestId: expect.any(String) } })
      const resumeAckCountBefore = mainWindow.webContents.send.mock.calls.filter(([channel, payload]) => {
        return channel === 'csv:session-event-stream' && payload?.type === 'control-ack' && payload.data?.action === 'resume'
      }).length
      const resumed = await service.resumeCsvSession({ sessionId: launched.session.sessionId, confirmedBy: 'vitest' })
      expect(resumed.session.status).toBe('running')
      await waitUntil(() => mainWindow.webContents.send.mock.calls.filter(([channel, payload]) => {
        return channel === 'csv:session-event-stream' && payload?.type === 'control-ack' && payload.data?.action === 'resume'
      }).length > resumeAckCountBefore, 5000)
      expect(mainWindow.webContents.send).toHaveBeenCalledWith('cli:event-stream', expect.objectContaining({ sessionId: launched.session.sessionId, eventType: 'start' }))
    } finally {
      service.dispose()
      if (previousPythonRowDelay === undefined) {
        delete process.env.DEVHUB_CSV_PYTHON_ROW_DELAY_MS
      } else {
        process.env.DEVHUB_CSV_PYTHON_ROW_DELAY_MS = previousPythonRowDelay
      }
      service.setFeatureFlag({ flag: 'R8.C.skill.builtin', value: previousBuiltinEnabled, confirmedBy: 'vitest-restore' })
      service.setFeatureFlag({ flag: 'R8.C.csv.launch.python', value: previousPythonEnabled, confirmedBy: 'vitest-restore' })
      await removePathWithRetry(userData)
    }
  }, 45_000)

  it('holds CSV launch, the aborted child, and a still-connected event pipe in order', async () => {
    const csvPath = join(defaultUserDataRoot, 'resident-drain.csv')
    await writeFile(csvPath, csvDocument([csvRow()]), 'utf8')
    const send = vi.fn()
    const service = createRuntimeService(() => ({ isDestroyed: () => false, webContents: { send } }) as never)
    service.setFeatureFlag({ flag: 'R8.C.skill.builtin', value: true, confirmedBy: 'vitest' })
    service.setFeatureFlag({ flag: 'R8.C.csv.launch.python', value: true, confirmedBy: 'vitest' })
    const internals = service as unknown as {
      csvPythonChildren: Map<string, ChildProcessWithoutNullStreams>
      csvPythonPipeServers: Map<string, net.Server[]>
      probePythonExecutable: () => Promise<{ command: string; prefixArgs: string[]; version: string } | null>
    }
    vi.spyOn(internals, 'probePythonExecutable').mockResolvedValue({
      command: process.execPath, prefixArgs: ['-e', 'setTimeout(() => {}, 8000)', '--'], version: 'controlled fixture'
    })
    const request = { csvPath, runner: 'python', confirmedBy: 'vitest' }
    const launching = service.launchCsv(request)
    let release = service.holdDrainedRuntime()
    let socket: net.Socket | undefined
    try {
      expect(release).toBeNull()
      const { session } = await launching
      const child = internals.csvPythonChildren.get(session.sessionId)
      const address = internals.csvPythonPipeServers.get(session.sessionId)?.[0]?.address()
      if (!child || typeof address !== 'string') throw new Error('Missing fixture child or event pipe')
      const childClosed = once(child, 'close')
      socket = net.createConnection(address)
      await once(socket, 'connect')
      expect(service.abortCsvSession({ sessionId: session.sessionId, confirmedBy: 'vitest' }).session.status).toBe('aborted')
      expect(internals.csvPythonChildren.has(session.sessionId)).toBe(false)
      release = service.holdDrainedRuntime()
      expect(release).toBeNull()
      await childClosed
      release = service.holdDrainedRuntime()
      expect(release).toBeNull()
      const socketClosed = once(socket, 'close')
      socket.end(JSON.stringify({ type: 'task-progress', payload: { residentFixture: 'final' } }))
      await socketClosed
      await waitUntil(() => Boolean(release = service.holdDrainedRuntime()), 4000)
      expect(send).toHaveBeenCalledWith('csv:session-event-stream', expect.objectContaining({
        type: 'task-progress', data: { residentFixture: 'final' }
      }))
      expect(service.holdDrainedRuntime()).toBeNull()
      await expect(service.launchCsv(request)).rejects.toThrow('E_WORKBENCH_RESIDENT_HANDOFF')
    } finally {
      release?.()
      socket?.destroy()
      await launching.catch(() => undefined)
    }
    const reopened = service.holdDrainedRuntime()
    expect(reopened).not.toBeNull()
    reopened?.()
  })

  it('cancels a pending Python pause before abort can overwrite the terminal session state', async () => {
    const service = createRuntimeService()
    const sessionId = randomUUID()
    const kill = vi.fn(() => true)
    const destroy = vi.fn()
    const write = vi.fn((_chunk: string, callback?: (error?: Error | null) => void) => {
      callback?.(null)
      return true
    })
    const internals = service as unknown as {
      store: { set: (key: string, value: unknown) => void }
      csvPythonChildren: Map<string, { killed: boolean; kill: () => boolean }>
      csvPythonControlSockets: Map<string, {
        destroyed: boolean
        writable: boolean
        write: typeof write
        destroy: typeof destroy
      }>
      csvPythonPendingControls: Map<string, unknown>
    }
    internals.store.set('csvSessions', [{
      sessionId,
      csvPath: 'D:/tasks.csv',
      runner: 'python',
      metadata: { devhubCsvVersion: '1', runner: 'python', concurrentMax: 1 },
      rowCount: 1,
      enqueued: 1,
      skipped: 0,
      startedAt: 1,
      pid: 4321,
      status: 'running',
      command: 'python devhub-batch.py',
      error: null
    }])
    internals.csvPythonChildren.set(sessionId, { killed: false, kill })
    internals.csvPythonControlSockets.set(sessionId, {
      destroyed: false,
      writable: true,
      write,
      destroy
    })

    const pause = service.pauseCsvSession({ sessionId, confirmedBy: 'vitest' })
    expect(internals.csvPythonPendingControls.has(sessionId)).toBe(true)
    const aborted = service.abortCsvSession({ sessionId, confirmedBy: 'vitest' })

    expect(aborted.session.status).toBe('aborted')
    await expect(pause).rejects.toThrow('E_ABORTED:python CSV session aborted')
    expect(service.listCsvSessions()).toEqual([
      expect.objectContaining({ sessionId, status: 'aborted' })
    ])
    expect(internals.csvPythonPendingControls.has(sessionId)).toBe(false)
    expect(kill).toHaveBeenCalledTimes(1)
    expect(destroy).toHaveBeenCalledTimes(1)
  })

  it('never routes persisted Python sessions without a live child through the task queue', async () => {
    const service = createRuntimeService()
    const internals = service as unknown as {
      store: { set: (key: string, value: unknown) => void }
    }

    for (const status of ['running', 'paused', 'completed', 'failed', 'aborted'] as const) {
      const sessionId = randomUUID()
      internals.store.set('csvSessions', [{
        sessionId,
        csvPath: 'D:/tasks.csv',
        runner: 'python',
        metadata: { devhubCsvVersion: '1', runner: 'python', concurrentMax: 1 },
        rowCount: 1,
        enqueued: 1,
        skipped: 0,
        startedAt: 1,
        pid: 4321,
        status,
        command: 'python devhub-batch.py',
        error: status === 'failed' ? 'worker failed' : null
      }])

      await expect(service.pauseCsvSession({ sessionId, confirmedBy: 'vitest' }))
        .rejects.toThrow('E_STALE:python CSV child is not active')
      await expect(service.resumeCsvSession({ sessionId, confirmedBy: 'vitest' }))
        .rejects.toThrow('E_STALE:python CSV child is not active')
      expect(service.listCsvSessions()).toEqual([
        expect.objectContaining({ sessionId, status })
      ])
    }
  })

  it('records injection whitelist resolution and cancellation without native execution', () => {
    const service = createRuntimeService(() => null, runtime as never)
    const entry = service.addInjectWhitelist({ alias: `target-${Date.now()}`, reason: 'vitest', confirmedBy: 'vitest' })

    expect(service.resolveInjectTarget({ targetAlias: entry.alias }).found).toBe(true)
    expect(service.getInjectReadyPool().find(item => item.id === entry.id)?.ready).toBe(false)
    expect(() => service.removeInjectWhitelist({ id: entry.id })).toThrow('E_PERMISSION')
    expect(service.removeInjectWhitelist({ id: entry.id, confirmedBy: 'vitest' }).success).toBe(true)
    expect(service.cancelInject({ injectId: 'inject-vitest', confirmedBy: 'vitest' }).status).toBe('cancel-requested')
  }, 45_000)

  it('derives inject targets from active AI aliases and task-layer awaiting input state', () => {
    const activeTask: AITask = {
      id: `active-${randomUUID()}`,
      toolType: 'codex',
      pid: 4321,
      windowHwnd: 987654,
      startTime: Date.now() - 2000,
      status: { state: 'waiting', lastActivity: Date.now() - 100 },
      alias: `codex-live-${randomUUID()}`,
      monitorState: 'waiting-input',
      metrics: {
        cpuHistory: [],
        outputLineCount: 12,
        lastOutputTime: Date.now() - 100,
        idleDuration: 100
      }
    }
    const trackerRuntime = {
      aiTaskTracker: {
        getAllTasks: vi.fn(() => [activeTask]),
        subscribeToCliOutputParser: vi.fn(() => () => undefined)
      }
    }
    const service = createRuntimeService(() => null, trackerRuntime as never)
    try {
      const alias = activeTask.alias ?? activeTask.id
      service.addInjectWhitelist({ alias, reason: 'active-ai-task-map', confirmedBy: 'vitest' })
      const byAlias = service.resolveInjectTarget({ selector: 'alias', aliasOrId: alias, scenario: 'manual-template' })
      const byPid = service.resolveInjectTarget({ selector: 'pid', aliasOrId: alias, pid: activeTask.pid, scenario: 'manual-template' })
      const byHwnd = service.resolveInjectTarget({ selector: 'window-handle', aliasOrId: alias, hwnd: activeTask.windowHwnd, scenario: 'manual-template' })
      const readyPool = service.resolveInjectTarget({ selector: 'ready-pool', aliasOrId: 'any-codex', scenario: 'manual-template' })

      expect(trackerRuntime.aiTaskTracker.getAllTasks).toHaveBeenCalled()
      expect(byAlias.target).toMatchObject({ resolvedAlias: alias, resolvedPid: activeTask.pid, resolvedHwnd: activeTask.windowHwnd, ready: true })
      expect(byPid.ok).toBe(true)
      expect(byHwnd.ok).toBe(true)
      expect(readyPool.target).toMatchObject({ resolvedAlias: alias, ready: true })

      const stateAlias = `codex-state-${randomUUID()}`
      service.addInjectWhitelist({ alias: stateAlias, reason: 'state-layer-ready', confirmedBy: 'vitest' })
      service.transitionInstanceState({ instanceId: stateAlias, layer: 'task', event: 'signal-active', reason: 'spec-28 state path' })
      service.transitionInstanceState({ instanceId: stateAlias, layer: 'task', event: 'tool-use-detected', reason: 'spec-28 state path' })
      service.transitionInstanceState({ instanceId: stateAlias, layer: 'task', event: 'stdin-prompt', reason: 'spec-28 state path' })

      const stateReady = service.resolveInjectTarget({ selector: 'ready-pool', aliasOrId: stateAlias, scenario: 'manual-template' })
      expect(stateReady.target).toMatchObject({ resolvedAlias: stateAlias, ready: true })
    } finally {
      service.dispose()
    }
  })

  // source: 05-spec §5.5 / §5.7 / §8 — F4 crash recovery (pre-recovery snapshot) + stable-key reattach
  // idempotency, exercised through the REAL R8RuntimeService wiring (recoverTabs + listRunningTabInstances).
  describe('F4 Tab crash recovery + reattach idempotency (05-spec §5.5/§5.7)', () => {
    function captureCodexTab(service: R8RuntimeService, cwd: string) {
      service.setFeatureFlag({ flag: 'R9.F4.tabPersistence', value: true, confirmedBy: 'vitest' })
      return service.captureCurrentTab({
        toolType: 'codex',
        cwd,
        terminalKind: 'cmd',
        launchTarget: 'external-terminal',
        launchArgs: [],
        extraArgs: []
      })
    }

    it('recoverTabs builds a pre-recovery snapshot BEFORE relaunching (§5.5)', async () => {
      const service = createRuntimeService(() => null, runtime as never)
      try {
        const tab = captureCodexTab(service, join(tmpdir(), `recover-${randomUUID()}`))
        const before = await service.recoveryListSnapshots()
        // recoverTabs with reattach so the relaunch resolves to reattach/launch without needing a real terminal.
        await service.recoverTabs({ tabIds: [tab.id], reattachIfRunning: true, confirmedBy: 'vitest-recover' })
        const after = await service.recoveryListSnapshots()
        const preRecovery = after.filter(snapshot => snapshot.reason === 'pre-recovery')
        expect(after.length).toBeGreaterThan(before.length)
        expect(preRecovery.length).toBeGreaterThanOrEqual(1)
      } finally {
        service.dispose()
      }
    })

    it('does not mark tab recovery dirty for unrelated recovery findings', async () => {
      const service = createRuntimeService(() => null, runtime as never)
      try {
        service.setFeatureFlag({ flag: 'R9.F4.tabPersistence', value: true, confirmedBy: 'vitest' })
        const internals = service as unknown as {
          recoveryProbe: { checkDirty: () => Promise<{ findings: Array<{ kind: string }> }> }
        }
        internals.recoveryProbe.checkDirty = vi.fn().mockResolvedValue({
          findings: [{ kind: 'dirty-task-queue' }]
        })
        expect((await service.listRecoverableTabs()).dirty).toBe(false)

        internals.recoveryProbe.checkDirty = vi.fn().mockResolvedValue({
          findings: [{ kind: 'dirty-tab-sessions' }]
        })
        expect((await service.listRecoverableTabs()).dirty).toBe(true)
      } finally {
        service.dispose()
      }
    })

    it('blocks recovery launch side effects when the pre-recovery checkpoint fails', async () => {
      const service = createRuntimeService(() => null, runtime as never)
      try {
        service.setFeatureFlag({ flag: 'R9.F4.tabPersistence', value: true, confirmedBy: 'vitest' })
        const internals = service as unknown as {
          recoveryStrategy: { createCheckpoint: (reason: string) => Promise<unknown> }
        }
        internals.recoveryStrategy.createCheckpoint = vi.fn().mockRejectedValue(new Error('disk full'))
        const relaunch = vi.spyOn(service, 'batchRelaunchTabs')

        await expect(service.recoverTabs({
          tabIds: [randomUUID()],
          confirmedBy: 'vitest-recover'
        })).rejects.toMatchObject({ code: 'E_PRE_RECOVERY_CHECKPOINT_FAILED' })
        expect(relaunch).not.toHaveBeenCalled()
      } finally {
        service.dispose()
      }
    })

    it('listRunningTabInstances reattaches a live captured session by stored stableKey (no duplicate spawn, §5.7)', async () => {
      const cwd = join(tmpdir(), `reattach-${randomUUID()}`)
      // a live codex instance + an alias whose workingDir matches the captured session cwd.
      const activeTask: AITask = {
        id: `active-${randomUUID()}`,
        toolType: 'codex',
        pid: 7777,
        startTime: Date.now() - 1000,
        status: { state: 'running', lastActivity: Date.now() },
        metrics: { cpuHistory: [], outputLineCount: 1, lastOutputTime: Date.now(), idleDuration: 0 }
      }
      const aliasManager = {
        getAll: () => [{
          id: `alias-${randomUUID()}`,
          alias: 'codex-live',
          matchCriteria: { toolType: 'codex', pid: 7777, workingDir: cwd },
          createdAt: Date.now(),
          lastMatchedAt: Date.now(),
          autoGenerated: true
        }]
      }
      const trackerRuntime = {
        aiTaskTracker: {
          getAllTasks: vi.fn(() => [activeTask]),
          getAliasManager: vi.fn(() => aliasManager),
          subscribeToCliOutputParser: vi.fn(() => () => undefined)
        }
      }
      const service = createRuntimeService(() => null, trackerRuntime as never)
      try {
        const tab = captureCodexTab(service, cwd)
        // the live instance's recomputed key must equal the STORED stableKey (the production bug returned a
        // recomputed key from a different command convention, so reattach never fired).
        const result = await service.batchRelaunchTabs({ tabIds: [tab.id], reattachIfRunning: true, confirmedBy: 'vitest-reattach' })
        expect(result.reattached).toBe(1)
        expect(result.launched).toBe(0)
        expect(result.items[0]?.outcome).toBe('reattached')
        expect(result.items[0]?.pid).toBe(7777)
      } finally {
        service.dispose()
      }
    })

    it('bridges resolved LaunchResult.pid into inject records and stableKey reattach hints', async () => {
      const attachablePid = process.pid
      const processStartedAt = Date.now() - 1_000
      const service = createRuntimeService(() => null, {
        ...runtime,
        processScanner: {
          getCachedInventorySnapshot: () => [{
            pid: attachablePid,
            ppid: 1,
            startTime: processStartedAt
          }]
        },
        scannerCache: {
          getSnapshot: () => ({
            ...runtime.scannerCache.getSnapshot(),
            processes: {
              data: [{
                pid: attachablePid,
                ppid: 1,
                startTime: processStartedAt + 4_000
              }]
            }
          })
        }
      } as never)
      try {
        const launch = stubExternalTerminalLaunch(service, async () => ({
          ok: true,
          pid: attachablePid,
          terminalPid: attachablePid
        }))
        const tab = captureCodexTab(service, join(tmpdir(), `launch-bridge-${randomUUID()}`))

        const first = await service.batchRelaunchTabs({ tabIds: [tab.id], reattachIfRunning: true, confirmedBy: 'vitest-bridge' })
        expect(first.launched).toBe(1)
        expect(first.items[0]?.pid).toBe(attachablePid)
        expect(launch).toHaveBeenCalledTimes(1)

        const inventoryHints = service.getAISessionInventoryHints()
        expect(inventoryHints).toEqual(expect.arrayContaining([
          expect.objectContaining({
            source: 'tab',
            toolType: 'codex',
            stableKey: tab.stableKey,
            tabId: tab.id,
            workingDir: tab.cwd
          }),
          expect.objectContaining({
            source: 'launch-record',
            toolType: 'codex',
            pid: attachablePid,
            terminalPid: attachablePid,
            processStartedAt,
            stableKey: tab.stableKey,
            tabId: tab.id,
            workingDir: tab.cwd
          })
        ]))
        expect(JSON.stringify(inventoryHints)).not.toMatch(/envSnapshot|apiKey|token|commandOutput|terminalContent/i)

        service.addInjectWhitelist({ alias: tab.label, reason: 'launch-result-bridge', confirmedBy: 'vitest' })
        const resolved = service.resolveInjectTarget({ selector: 'alias', aliasOrId: tab.label, scenario: 'manual-template' })
        expect(resolved.ok).toBe(true)
        expect(resolved.target).toMatchObject({ resolvedAlias: tab.label, resolvedPid: attachablePid })

        const second = await service.batchRelaunchTabs({ tabIds: [tab.id], reattachIfRunning: true, confirmedBy: 'vitest-bridge' })
        expect(second.reattached).toBe(1)
        expect(second.launched).toBe(0)
        expect(second.items[0]).toMatchObject({ outcome: 'reattached', pid: attachablePid })
        expect(launch).toHaveBeenCalledTimes(1)
      } finally {
        service.dispose()
      }
    })

    it('publishes running managed AI terminals from the backend identity inventory', () => {
      const sessionId = randomUUID()
      const cwd = join(tmpdir(), `managed-hint-${randomUUID()}`)
      const processStartedAt = Date.now() - 1_000
      const sessionCreatedAt = processStartedAt + 500
      let processInventory = [{ pid: 9123, ppid: 1, startTime: processStartedAt }]
      let displayProcessStartedAt = processStartedAt + 4_000
      const service = createRuntimeService(() => null, {
        ...runtime,
        processScanner: {
          getCachedInventorySnapshot: () => processInventory
        },
        scannerCache: {
          getSnapshot: () => ({
            processes: {
              data: [{ pid: 9123, ppid: 1, startTime: displayProcessStartedAt }]
            }
          })
        }
      } as never)
      const managedService = (service as unknown as {
        managedTerminalService: {
          list: () => {
            sessions: Array<Record<string, unknown>>
            listedAt: number
          }
        }
      }).managedTerminalService
      vi.spyOn(managedService, 'list').mockReturnValue({
        sessions: [{
          id: sessionId,
          pid: 9123,
          title: 'Managed Codex',
          cwd,
          ownerTaskId: null,
          shell: 'default',
          launchMode: 'ai-tool',
          toolType: 'codex',
          profileId: null,
          tabId: null,
          stableKey: null,
          cols: 100,
          rows: 30,
          status: 'running',
          createdAt: sessionCreatedAt,
          processStartedAt,
          exitedAt: null,
          exitCode: null,
          signal: null
        }],
        listedAt: Date.now()
      })

      try {
        expect(service.getAISessionInventoryHints()).toContainEqual(expect.objectContaining({
          source: 'managed-terminal',
          toolType: 'codex',
          managedSessionId: sessionId,
          pid: 9123,
          processStartedAt,
          workingDir: cwd,
          label: 'Managed Codex'
        }))
        processInventory = [{ pid: 9123, ppid: 1, startTime: processStartedAt + 4_000 }]
        expect(service.getAISessionInventoryHints().filter(hint => hint.source === 'managed-terminal')).toEqual([])
        displayProcessStartedAt = processStartedAt
        ;(service as unknown as { runtime?: { processScanner?: unknown } }).runtime!.processScanner = undefined
        expect(service.getAISessionInventoryHints().filter(hint => hint.source === 'managed-terminal')).toEqual([])
      } finally {
        service.dispose()
      }
    })

    it('uses one live direct child when node-pty root PID is absent from the scanner snapshot', () => {
      const sessionId = randomUUID()
      const childStartedAt = Date.now() - 1_000
      const sessionCreatedAt = childStartedAt - 500
      let processInventory = [{ pid: 9124, ppid: 9123, startTime: childStartedAt }]
      const service = createRuntimeService(() => null, {
        ...runtime,
        processScanner: {
          getCachedInventorySnapshot: () => processInventory
        }
      } as never)
      const managedService = (service as unknown as {
        managedTerminalService: {
          list: () => {
            sessions: Array<Record<string, unknown>>
            listedAt: number
          }
        }
      }).managedTerminalService
      vi.spyOn(managedService, 'list').mockReturnValue({
        sessions: [{
          id: sessionId,
          pid: 9123,
          title: 'Managed Codex',
          cwd: 'D:/work',
          ownerTaskId: null,
          shell: 'default',
          launchMode: 'profile',
          toolType: 'codex',
          profileId: 'profile-codex',
          tabId: null,
          stableKey: null,
          cols: 100,
          rows: 30,
          status: 'running',
          createdAt: sessionCreatedAt,
          processStartedAt: sessionCreatedAt,
          exitedAt: null,
          exitCode: null,
          signal: null
        }],
        listedAt: Date.now()
      })

      try {
        expect(service.getAISessionInventoryHints()).toContainEqual(expect.objectContaining({
          source: 'managed-terminal',
          managedSessionId: sessionId,
          pid: 9123,
          terminalPid: 9124,
          processStartedAt: childStartedAt
        }))
        processInventory = [
          { pid: 9124, ppid: 9123, startTime: childStartedAt },
          { pid: 9125, ppid: 9123, startTime: childStartedAt + 1 }
        ]
        expect(service.getAISessionInventoryHints().filter(hint => hint.source === 'managed-terminal')).toEqual([])
      } finally {
        service.dispose()
      }
    })

    it('launches a managed Profile inside DevHub without opening an external terminal', async () => {
      const service = createRuntimeService(() => null, runtime as never)
      const cwd = join(tmpdir(), `managed-profile-${randomUUID()}`)
      await mkdir(cwd, { recursive: true })
      const managedSessionId = randomUUID()
      const managedService = (service as unknown as {
        managedTerminalService: {
          createFromLaunchSpec: (...args: unknown[]) => Promise<unknown>
        }
      }).managedTerminalService
      const createManaged = vi.spyOn(managedService, 'createFromLaunchSpec').mockResolvedValue({
        ok: true,
        available: true,
        session: {
          id: managedSessionId,
          pid: 9234,
          title: 'Managed writing',
          cwd,
          ownerTaskId: null,
          shell: 'default',
          launchMode: 'profile',
          toolType: 'codex',
          profileId: 'profile-managed-test',
          tabId: null,
          stableKey: null,
          cols: 100,
          rows: 30,
          status: 'running',
          createdAt: Date.now(),
          exitedAt: null,
          exitCode: null,
          signal: null
        }
      })
      const externalLaunch = stubExternalTerminalLaunch(service, async () => ({ ok: true, pid: 9999 }))

      try {
        const profile = service.createProfile({
          id: 'profile-managed-test',
          targetCli: 'codex',
          name: 'Managed writing',
          workdirPolicy: 'fixed',
          fixedWorkdir: cwd,
          launchTarget: 'managed-workspace'
        })
        const result = await service.launchProfile({
          id: profile.id,
          launchTarget: 'managed-workspace',
          confirmedBy: 'managed-profile-test'
        })

        expect(createManaged).toHaveBeenCalledWith(
          expect.objectContaining({
            toolType: 'codex',
            cwd,
            audit: expect.objectContaining({ profileId: profile.id })
          }),
          { launchMode: 'profile' }
        )
        expect(externalLaunch).not.toHaveBeenCalled()
        expect(result).toMatchObject({
          ok: true,
          pid: 9234,
          managedSessionId
        })
      } finally {
        service.dispose()
      }
    })

    it('does not bridge terminalPid-only launch results into inject records or reattach hints', async () => {
      const service = createRuntimeService(() => null, runtime as never)
      const rawTerminalPid = process.pid
      try {
        const launch = stubExternalTerminalLaunch(service, async () => ({
          ok: true,
          terminalPid: rawTerminalPid
        }))
        const tab = captureCodexTab(service, join(tmpdir(), `terminal-pid-only-${randomUUID()}`))

        const first = await service.batchRelaunchTabs({ tabIds: [tab.id], reattachIfRunning: true, confirmedBy: 'vitest-bridge' })
        expect(first.launched).toBe(1)
        expect(first.items[0]?.pid).toBeUndefined()
        expect(first.items[0]?.terminalPid).toBe(rawTerminalPid)

        service.addInjectWhitelist({ alias: tab.label, reason: 'terminal-pid-is-not-attachable', confirmedBy: 'vitest' })
        const resolved = service.resolveInjectTarget({ selector: 'alias', aliasOrId: tab.label, scenario: 'manual-template' })
        expect(resolved.target?.resolvedPid).toBeNull()

        const second = await service.batchRelaunchTabs({ tabIds: [tab.id], reattachIfRunning: true, confirmedBy: 'vitest-bridge' })
        expect(second.launched).toBe(1)
        expect(second.reattached).toBe(0)
        expect(launch).toHaveBeenCalledTimes(2)
      } finally {
        service.dispose()
      }
    })
  })

  it('runs inject whitelist expiry cleanup and records target safety audit events', () => {
    const service = createRuntimeService(() => null, runtime as never)
    try {
      const expiring = service.addInjectWhitelist({ alias: `cleanup-${randomUUID()}`, duration: '24h', reason: 'vitest', confirmedBy: 'vitest' })
      const strictTarget = service.addInjectWhitelist({ alias: `strict-${randomUUID()}`, reason: 'vitest', confirmedBy: 'vitest' })

      service.configureInjectStrictMode({ enabled: true, applyToScenarios: ['manual-template'], confirmedBy: 'vitest' })
      const strictResult = service.resolveInjectTarget({ targetAlias: strictTarget.alias })
      const cleanup = service.cleanupExpiredInjectWhitelist({ now: (expiring.expiresAt ?? expiring.createdAt) + 1, source: 'manual', confirmedBy: 'vitest' })
      const removed = service.removeInjectWhitelist({ id: strictTarget.id, confirmedBy: 'vitest' })
      const history = service.listInjectHistory()

      expect(strictResult.strictModeGate).toBe('requires-explicit-confirm')
      expect(cleanup.success).toBe(true)
      expect(cleanup.disabled).toBeGreaterThanOrEqual(1)
      expect(cleanup.ids).toContain(expiring.id)
      expect(service.listInjectWhitelist().find(entry => entry.id === expiring.id)?.enabled).toBe(false)
      expect(removed.success).toBe(true)
      expect(history).toEqual(expect.arrayContaining([
        expect.objectContaining({ event: 'whitelist-add', status: 'whitelist-added', whitelistId: expiring.id, scope: 'instance' }),
        expect.objectContaining({ event: 'strict-mode-block', status: 'strict-mode-blocked', targetAlias: strictTarget.alias }),
        expect.objectContaining({ event: 'whitelist-expire', status: 'whitelist-expired', whitelistId: expiring.id }),
        expect.objectContaining({ event: 'whitelist-remove', status: 'whitelist-removed', whitelistId: strictTarget.id })
      ]))
    } finally {
      service.dispose()
    }
  })

  it('persists first-time inject confirmation through SQLite and reuses it as whitelist evidence', () => {
    const service = createRuntimeService(() => null, runtime as never)
    try {
      service.configureInjectStrictMode({ enabled: false, confirmedBy: 'vitest' })
      const taskId = `first-time-${randomUUID()}`
      service.enqueueCsvRow({
        id: taskId,
        group: 'first-time-confirm',
        tool: 'codex',
        prompt: 'real first-time target',
        dry_run: true,
        allow_inject: true
      })
      const alias = `codex-${taskId}`
      const before = service.resolveInjectTarget({ selector: 'alias', aliasOrId: alias, scenario: 'manual-template' })

      const confirmation = service.confirmInjectFirstTime({
        requestId: randomUUID(),
        selector: 'alias',
        aliasOrId: alias,
        scenario: 'manual-template',
        scope: 'instance',
        duration: '24h',
        confirmedBy: 'vitest'
      })
      const after = service.resolveInjectTarget({ selector: 'alias', aliasOrId: alias, scenario: 'manual-template' })
      const history = service.listInjectHistory()

      expect(before.whitelistGate).toBe('first-time-needed')
      expect(confirmation.success).toBe(true)
      expect(confirmation.entry.createdBy).toBe('first-time-modal')
      expect(after.ok).toBe(true)
      expect(after.whitelistGate).toBe('allowed')
      expect(service.listInjectWhitelist().find(entry => entry.id === confirmation.entry.id)).toMatchObject({ alias, scope: 'instance' })
      expect(history).toEqual(expect.arrayContaining([
        expect.objectContaining({ event: 'first-time-confirm', whitelistId: confirmation.entry.id, targetAlias: alias }),
        expect.objectContaining({ event: 'whitelist-add', whitelistId: confirmation.entry.id, targetAlias: alias })
      ]))
    } finally {
      service.dispose()
    }
  })

  it('evaluates watchdog heartbeat policy without faking subprocess respawn', async () => {
    const userData = await mkdtemp(join(tmpdir(), 'devhub-r8c-watchdog-'))
    vi.mocked(app.getPath).mockImplementation(() => userData)
    try {
      const service = createRuntimeService(() => null, runtime as never)
      const base = Date.now()
      service.configureWatchdog({ maxRestartsPerHour: 100 })
      service.registerWatchdogInstance({ instanceId: 'watchdog-policy', pid: process.pid, processStartedAt: testProcessTarget(process.pid).processStartedAt, tool: 'codex', mode: 'strict', graceMs: 0 })
      service.configureWatchdog({ instanceId: 'watchdog-policy', patch: { perPhase: { runningMs: 5000 } } })
      service.recordWatchdogHeartbeat({ instanceId: 'watchdog-policy', processStartedAt: testProcessTarget(process.pid).processStartedAt, source: 'cpu-pulse', weight: 0.4, ts: base + 1000 })

      const suspect = service.evaluateWatchdog({ instanceId: 'watchdog-policy', now: base + 6001 })
      expect(suspect.monitoredInstances[0].state).toBe('suspect')
      const restarting = service.evaluateWatchdog({ instanceId: 'watchdog-policy', now: base + 9000 })
      expect(restarting.monitoredInstances[0].state).toBe('restarting')
      expect(service.getWatchdogHistory({ instanceId: 'watchdog-policy' }).some(event => event.type === 'action-taken')).toBe(true)
    } finally {
      await rm(userData, { recursive: true, force: true })
    }
  })

  it('owns a recurring collect/evaluate lifecycle after watchdog registration', async () => {
    vi.useFakeTimers()
    const userData = await mkdtemp(join(tmpdir(), 'devhub-r8c-watchdog-lifecycle-'))
    vi.mocked(app.getPath).mockImplementation(() => userData)
    clearPersistedWatchdogState()
    const service = createRuntimeService(() => null, runtime as never)
    const collectSpy = vi.spyOn(service, 'collectWatchdogHeartbeats').mockResolvedValue({} as never)
    const lifecycle = service as unknown as { watchdogLifecycleTimer?: NodeJS.Timeout | null }

    try {
      service.registerWatchdogInstance({
        instanceId: 'watchdog-lifecycle',
        pid: process.pid,
        processStartedAt: testProcessTarget(process.pid).processStartedAt,
        tool: 'codex',
        graceMs: 0
      })

      expect(lifecycle.watchdogLifecycleTimer).toBeDefined()
      expect(lifecycle.watchdogLifecycleTimer).not.toBeNull()
      await vi.advanceTimersByTimeAsync(30_000)
      expect(collectSpy).toHaveBeenCalledTimes(1)

      service.dispose()
      expect(lifecycle.watchdogLifecycleTimer).toBeNull()
      await vi.advanceTimersByTimeAsync(30_000)
      expect(collectSpy).toHaveBeenCalledTimes(1)
    } finally {
      await service.dispose()
      vi.useRealTimers()
      await rm(userData, { recursive: true, force: true })
    }
  })

  it('restores the owner lifecycle for persisted watching watchdog instances after service rebuild', async () => {
    vi.useFakeTimers()
    const userData = await mkdtemp(join(tmpdir(), 'devhub-r8c-watchdog-rebuild-'))
    vi.mocked(app.getPath).mockImplementation(() => userData)
    clearPersistedWatchdogState()
    const original = createRuntimeService(() => null, runtime as never)

    try {
      original.registerWatchdogInstance({
        instanceId: 'watchdog-rebuild',
        pid: process.pid,
        processStartedAt: testProcessTarget(process.pid).processStartedAt,
        tool: 'codex',
        graceMs: 0
      })
      await original.dispose()

      const collectSpy = vi.spyOn(R8RuntimeService.prototype, 'collectWatchdogHeartbeats').mockResolvedValue({} as never)
      try {
        const rebuilt = createRuntimeService(() => null, runtime as never)
        const lifecycle = rebuilt as unknown as { watchdogLifecycleTimer?: NodeJS.Timeout | null }

        expect(rebuilt.getWatchdogStatus().monitoredInstances).toEqual(
          expect.arrayContaining([expect.objectContaining({ instanceId: 'watchdog-rebuild' })])
        )
        expect(lifecycle.watchdogLifecycleTimer).not.toBeNull()
        expect(collectSpy).toHaveBeenCalledTimes(1)
        await vi.advanceTimersByTimeAsync(30_000)
        expect(collectSpy).toHaveBeenCalledTimes(2)
        await rebuilt.dispose()
      } finally {
        collectSpy.mockRestore()
      }
    } finally {
      await original.dispose()
      vi.useRealTimers()
      await rm(userData, { recursive: true, force: true })
    }
  })

  it('immediately rejects a persisted watchdog generation that became stale during rebuild', async () => {
    const userData = await mkdtemp(join(tmpdir(), 'devhub-r8c-watchdog-stale-rebuild-'))
    vi.mocked(app.getPath).mockImplementation(() => userData)
    clearPersistedWatchdogState()
    let liveProcessStartedAt = 1_000_000 + process.pid
    const watchdogRuntime = {
      ...runtime,
      processScanner: {
        getCachedInventorySnapshot: () => [{
          pid: process.pid,
          ppid: 1,
          name: 'node.exe',
          startTime: liveProcessStartedAt,
          startTimeReal: liveProcessStartedAt
        }]
      }
    }
    const original = createRuntimeService(() => null, watchdogRuntime as never)
    const target = { kind: 'process' as const, pid: process.pid, processStartedAt: liveProcessStartedAt }

    try {
      original.registerWatchdogInstance({
        instanceId: 'watchdog-stale-rebuild',
        pid: target.pid,
        processStartedAt: target.processStartedAt,
        tool: 'codex',
        graceMs: 0
      })
      original.configureWatchdog({
        instanceId: 'watchdog-stale-rebuild',
        patch: { enabledSources: ['cpu-pulse'] }
      })
      await original.dispose()
      liveProcessStartedAt = target.processStartedAt + 1

      const processListSpy = vi.spyOn(SystemInformationAdapter.prototype, 'listProcesses').mockResolvedValue({ success: true, data: [] })
      try {
        const rebuilt = createRuntimeService(() => null, watchdogRuntime as never)
        const lifecycle = rebuilt as unknown as { watchdogLifecycleInFlight?: Promise<void> | null }
        expect(lifecycle.watchdogLifecycleInFlight).not.toBeNull()
        await lifecycle.watchdogLifecycleInFlight

        expect(rebuilt.getWatchdogStatus().monitoredInstances).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ instanceId: 'watchdog-stale-rebuild', state: 'dead' })
          ])
        )
        await rebuilt.dispose()
      } finally {
        processListSpy.mockRestore()
      }
    } finally {
      await original.dispose()
      await rm(userData, { recursive: true, force: true })
    }
  })

  it('collects real local watchdog source adapters through runtime service', async () => {
    const userData = await mkdtemp(join(tmpdir(), 'devhub-r8c-watchdog-collector-'))
    vi.mocked(app.getPath).mockImplementation(() => userData)
    const markerPath = join(userData, 'watchdog-marker.json')
    const activityPath = join(userData, 'watchdog-activity.log')
    await writeFile(markerPath, '{"writer":"test"}\n', 'utf8')
    await writeFile(activityPath, 'runtime activity\n', 'utf8')
    const service = createRuntimeService(() => null, runtime as never)
    const serviceInternals = service as unknown as {
      store: { delete: (key: string) => void }
      watchdogCollector: { processSource: { listProcesses: () => Promise<unknown> } }
    }
    serviceInternals.store.delete('watchdogInstances')
    serviceInternals.store.delete('watchdogBeats')
    serviceInternals.store.delete('watchdogHistory')

    try {
      const now = Date.now()
      const processStartedAt = testProcessTarget(process.pid).processStartedAt
      vi.spyOn(serviceInternals.watchdogCollector.processSource, 'listProcesses').mockResolvedValue({
        success: true,
        data: [{
          pid: process.pid,
          ppid: 1,
          name: 'node.exe',
          command: process.execPath,
          cpu: 0,
          memory: 0,
          status: 'running',
          startTime: processStartedAt,
          startTimeReal: processStartedAt,
          type: 'other'
        }]
      } as never)
      service.registerWatchdogInstance({ instanceId: 'watchdog-runtime-collector', pid: process.pid, processStartedAt, tool: 'codex', mode: 'lenient', graceMs: 0 })
      service.configureWatchdog({
        instanceId: 'watchdog-runtime-collector',
        patch: {
          enabledSources: ['marker-file', 'fs-activity', 'stdout'],
          perPhase: { runningMs: 5000 }
        }
      })

      const result = await service.collectWatchdogHeartbeats({
        now,
        sourceConfigByInstanceId: {
          'watchdog-runtime-collector': {
            markerFilePath: markerPath,
            fsActivityPaths: [activityPath],
            lastStdoutAt: now - 100,
            stdoutBytes: 24
          }
        }
      })
      const historySources = service.getWatchdogHistory({ instanceId: 'watchdog-runtime-collector' })
        .filter(event => event.type === 'heartbeat')
        .map(event => event.data.source)
        .sort()

      expect(result.failures).toEqual([])
      expect(result.sourceCountByInstance['watchdog-runtime-collector']).toBe(3)
      expect(historySources).toEqual(expect.arrayContaining(['fs-activity', 'marker-file', 'stdout']))
      expect(result.status.monitoredInstances.find(item => item.instanceId === 'watchdog-runtime-collector')?.state).toBe('healthy')
    } finally {
      service.dispose()
      await rm(userData, { recursive: true, force: true })
    }
  }, 20000)

  it('streams watchdog events to renderer listeners with bounded batches', async () => {
    const userData = await mkdtemp(join(tmpdir(), 'devhub-r8c-watchdog-stream-'))
    vi.mocked(app.getPath).mockImplementation(() => userData)
    const mainWindow = {
      isDestroyed: vi.fn(() => false),
      webContents: {
        send: vi.fn()
      }
    }
    const service = createRuntimeService(() => mainWindow as never, runtime as never)

    try {
      service.registerWatchdogInstance({ instanceId: 'watchdog-stream', pid: 901, processStartedAt: testProcessTarget(901).processStartedAt, tool: 'codex', graceMs: 0 })

      const streamCalls = mainWindow.webContents.send.mock.calls.filter(([channel]) => channel === 'watchdog:event-stream')
      expect(streamCalls).toHaveLength(1)
      expect(streamCalls[0]?.[1]).toMatchObject({
        events: [expect.objectContaining({
          type: 'state-change',
          instanceId: 'watchdog-stream',
          data: expect.objectContaining({ next: 'healthy', reason: 'register' })
        })]
      })
      expect(streamCalls[0]?.[1].events).toHaveLength(1)
    } finally {
      service.dispose()
      await rm(userData, { recursive: true, force: true })
    }
  })

  it('detects a killed real child process and requests restart without fake respawn', async () => {
    const userData = await mkdtemp(join(tmpdir(), 'devhub-r8c-watchdog-kill-'))
    vi.mocked(app.getPath).mockImplementation(() => userData)
    const service = createRuntimeService(() => null, runtime as never)
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      stdio: 'ignore',
      windowsHide: true
    })

    try {
      if (!child.pid) throw new Error('child pid missing')
      const instanceId = `watchdog-kill-${child.pid}`
      service.configureWatchdog({ maxRestartsPerHour: 100 })
      service.registerWatchdogInstance({ instanceId, pid: child.pid, processStartedAt: testProcessTarget(child.pid).processStartedAt, tool: 'codex', graceMs: 0 })
      service.configureWatchdog({ instanceId, patch: { perPhase: { runningMs: 120000 } } })

      const exited = new Promise<void>(resolve => child.once('exit', () => resolve()))
      child.kill()
      await Promise.race([
        exited,
        new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error('child exit timeout')), 3000))
      ])
      testProcessGenerations.delete(child.pid)

      const status = service.evaluateWatchdog({ instanceId, now: Date.now() + 1000 })
      const instance = status.monitoredInstances.find(item => item.instanceId === instanceId)
      const history = service.getWatchdogHistory({ instanceId })

      expect(instance?.state).toBe('restarting')
      expect(history.some(event => event.type === 'state-change' && event.data.reason === 'pid-exited')).toBe(true)
      expect(history.some(event => event.type === 'action-taken' && event.data.action === 'restart')).toBe(true)
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill()
      service.dispose()
      await rm(userData, { recursive: true, force: true })
    }
  })

  it('executes watchdog restart actions through task queue, inject, and notifications', async () => {
    resetUnifiedNotificationService()
    const userData = await mkdtemp(join(tmpdir(), 'devhub-r8c-watchdog-action-'))
    vi.mocked(app.getPath).mockImplementation(() => userData)
    const service = createRuntimeService(() => null, runtime as never)

    try {
      const taskId = `watchdog-action-restart-${randomUUID()}`
      const sessionId = `watchdog-action-session-${randomUUID()}`
      const task = service.enqueueCsvRow({
        id: taskId,
        group: sessionId,
        tool: 'codex',
        prompt: 'Run a real watchdog restart task',
        retries: 1,
        allow_inject: true
      })
      if (!task.sessionId) throw new Error('test task sessionId missing')
      service.startReadyTasks({ sessionId: task.sessionId, concurrent: 1 })

      const base = Date.now()
      service.configureWatchdog({ maxRestartsPerHour: 100 })
      service.registerWatchdogInstance({
        instanceId: taskId,
        pid: process.pid,
        processStartedAt: testProcessTarget(process.pid).processStartedAt,
        tool: 'codex',
        alias: taskId,
        graceMs: 0
      })
      service.configureWatchdog({ instanceId: taskId, patch: { perPhase: { runningMs: 5000 } } })
      service.evaluateWatchdog({ instanceId: taskId, now: base + 9000 })

      await waitUntil(() => service.listWatchdogActionResults({ instanceId: taskId }).length > 0)
      const [action] = service.listWatchdogActionResults({ instanceId: taskId })
      if (!action) throw new Error('watchdog restart action result missing')
      const updatedTask = service.listTasks({ sessionId: task.sessionId }).find(item => item.runId === task.runId)
      const notifications = service.listNotifications({ includeDismissed: true }).filter(item => item.source === 'watchdog' && item.instanceId === taskId)

      expect(action).toMatchObject({
        action: 'restart',
        taskRunId: task.runId,
        taskStatus: 'retrying'
      })
      expect(updatedTask?.status).toBe('retrying')
      expect(action.injectActionId).toMatch(/[0-9a-f-]{36}/)
      expect(service.listInjectHistory().some(entry => entry.injectId === action.injectActionId && entry.status === 'blocked')).toBe(true)
      expect(notifications.some(item => item.title === 'Watchdog restart requested')).toBe(true)
    } finally {
      service.dispose()
      resetUnifiedNotificationService()
      await rm(userData, { recursive: true, force: true })
    }
  })

  it('routes watchdog human-intervention actions into awaiting-human task state', async () => {
    resetUnifiedNotificationService()
    const userData = await mkdtemp(join(tmpdir(), 'devhub-r8c-watchdog-human-'))
    vi.mocked(app.getPath).mockImplementation(() => userData)
    const service = createRuntimeService(() => null, runtime as never)

    try {
      const taskId = `watchdog-action-human-${randomUUID()}`
      const sessionId = `watchdog-human-session-${randomUUID()}`
      const task = service.enqueueCsvRow({
        id: taskId,
        group: sessionId,
        tool: 'claude',
        prompt: 'Run a real watchdog human intervention task',
        retries: 0
      })
      if (!task.sessionId) throw new Error('test task sessionId missing')
      service.startReadyTasks({ sessionId: task.sessionId, concurrent: 1 })

      const base = Date.now()
      service.configureWatchdog({ maxRestartsPerHour: 100 })
      service.registerWatchdogInstance({
        instanceId: taskId,
        pid: process.pid,
        processStartedAt: testProcessTarget(process.pid).processStartedAt,
        tool: 'claude',
        alias: taskId,
        graceMs: 0,
        actionPolicy: 'human-intervention'
      })
      service.configureWatchdog({ instanceId: taskId, patch: { perPhase: { runningMs: 5000 } } })
      service.evaluateWatchdog({ instanceId: taskId, now: base + 9000 })

      await waitUntil(() => service.listWatchdogActionResults({ instanceId: taskId }).length > 0)
      const [action] = service.listWatchdogActionResults({ instanceId: taskId })
      if (!action) throw new Error('watchdog human action result missing')
      const updatedTask = service.listTasks({ sessionId: task.sessionId }).find(item => item.runId === task.runId)

      expect(action).toMatchObject({
        action: 'human-intervention',
        taskRunId: task.runId,
        taskStatus: 'awaiting-human'
      })
      expect(updatedTask?.status).toBe('awaiting-human')
      expect(service.listNotifications({ includeDismissed: true }).some(item => item.source === 'watchdog' && item.instanceId === taskId && item.level === 'ERROR')).toBe(true)
    } finally {
      service.dispose()
      resetUnifiedNotificationService()
      await rm(userData, { recursive: true, force: true })
    }
  })

  it('supports watchdog history and truthful subprocess supervisor contracts', async () => {
    const auditSpy = vi.spyOn(auditLogger, 'log').mockImplementation(() => undefined)
    const userData = await mkdtemp(join(tmpdir(), 'devhub-r8c-supervisor-'))
    vi.mocked(app.getPath).mockImplementation(() => userData)
    const service = createRuntimeService(() => null, runtime as never)
    let spawnedPid: number | null = null
    try {
      const serviceInternals = service as unknown as { store: { delete: (key: string) => void; set: (key: string, value: unknown) => void } }
      serviceInternals.store.delete('watchdogSupervisorSession')
      serviceInternals.store.delete('watchdogSupervisorState')
      serviceInternals.store.delete('watchdogSupervisorChannels')
      const supervisor = service.watchdogSupervisorStatus()
      expect(['not-started', 'fatal']).toContain(supervisor.status)
      expect(supervisor.innerHealthy).toBe(false)
      expect(supervisor.sessionTokenPrefix).toMatch(/^[a-f0-9]{8}$/)
      const marker = JSON.parse(await readFile(supervisor.markerFilePath, 'utf8')) as Record<string, unknown>
      expect(marker.tokenPrefix).toBe(supervisor.sessionTokenPrefix)

      expect(service.watchdogSupervisorRespawn({ reason: 'manual' }).code).toBe('E_PERMISSION')
      const respawn = service.watchdogSupervisorRespawn({ reason: 'manual', confirmedBy: 'vitest' })
      if (respawn.success) {
        expect(respawn.code).toBe('OK')
        spawnedPid = respawn.spawnResult?.pid ?? null
        expect(spawnedPid).toEqual(expect.any(Number))
        expect(respawn.spawnResult?.command.env?.ELECTRON_RUN_AS_NODE).toBe('1')
      } else {
        expect(['E_SPAWN_FAILED', 'E_RESTART_STORM']).toContain(respawn.code)
      }
      if (respawn.spawnResult) {
        expect(auditSpy).toHaveBeenCalledWith('watchdog-supervisor:spawn', expect.objectContaining({
          reason: 'manual',
          confirmedBy: 'vitest',
          success: respawn.success,
          pid: respawn.spawnResult.pid,
          command: expect.any(String),
          entryFile: expect.any(String)
        }), respawn.spawnResult.started ? 'success' : 'error', expect.any(String))
      }
      expect((await service.watchdogSupervisorInstallService({ confirmAdmin: false, confirmedBy: 'vitest' })).requiresElevation).toBe(true)
      expect((await service.watchdogSupervisorUninstallService({ confirmAdmin: false, confirmedBy: 'vitest' })).requiresElevation).toBe(true)
      expect(() => service.acceptWatchdogSupervisorHandshake({
        type: 'handshake',
        sessionToken: 'b'.repeat(64),
        protocolVersion: supervisor.protocolVersion,
        parentPid: process.pid
      })).toThrow('E_PERMISSION_DENIED')
      const degraded = service.recordWatchdogSupervisorChannel({ channel: 'tcp-localhost', at: Date.now() })
      expect(degraded.status).toBe('degraded')
      expect(() => service.overrideWatchdogRestart({ reason: 'test' })).toThrow('E_PERMISSION')
      expect(service.overrideWatchdogRestart({ reason: 'test', confirmedBy: 'vitest' }).type).toBe('manual-restart-override')
      expect(service.getWatchdogHistory().length).toBeGreaterThan(0)
      serviceInternals.store.set('watchdogSupervisorSession', {
        token: 'c'.repeat(64),
        createdAt: Date.now(),
        parentPid: 9_876_543,
        childPidExpected: null
      })
      const takeoverStatus = service.watchdogSupervisorStatus()
      const takeoverAuditCount = auditSpy.mock.calls.filter(([action]) => action === 'watchdog-supervisor:takeover').length
      service.watchdogSupervisorStatus()
      expect(takeoverStatus.sessionTokenPrefix).toBe('c'.repeat(8))
      expect(auditSpy).toHaveBeenCalledWith('watchdog-supervisor:takeover', expect.objectContaining({
        sessionTokenPrefix: 'c'.repeat(8),
        evidence: expect.stringContaining('restart takeover adopted existing watchdog session')
      }), 'success', expect.stringContaining('restart takeover adopted existing watchdog session'))
      expect(auditSpy).toHaveBeenCalledWith('watchdog-supervisor:orphan', expect.objectContaining({
        sessionTokenPrefix: 'c'.repeat(8),
        evidence: expect.stringContaining('restart takeover adopted existing watchdog session')
      }), 'refused', expect.stringContaining('restart takeover adopted existing watchdog session'))
      expect(auditSpy.mock.calls.filter(([action]) => action === 'watchdog-supervisor:takeover').length).toBe(takeoverAuditCount)
      expect(auditSpy).toHaveBeenCalledWith('watchdog-supervisor:respawn', expect.objectContaining({ reason: 'manual', confirmedBy: null, code: 'E_PERMISSION', success: false }), 'refused', expect.stringContaining('confirmedBy required'))
      expect(auditSpy).toHaveBeenCalledWith('watchdog-supervisor:respawn', expect.objectContaining({ reason: 'manual', confirmedBy: 'vitest', success: respawn.success }), expect.any(String), expect.any(String))
      expect(auditSpy).toHaveBeenCalledWith('watchdog-supervisor:install-service', expect.objectContaining({ serviceName: 'devhub-watchdog', requiresElevation: true, elevated: false, code: 'E_PERMISSION' }), 'refused', expect.stringContaining('confirmAdmin=true'))
      expect(auditSpy).toHaveBeenCalledWith('watchdog-supervisor:uninstall-service', expect.objectContaining({ serviceName: 'devhub-watchdog', requiresElevation: true, elevated: false, code: 'E_PERMISSION' }), 'refused', expect.stringContaining('confirmAdmin=true'))
      expect(auditSpy).toHaveBeenCalledWith('watchdog-supervisor:handshake-fail', expect.objectContaining({ errorCode: 'E_PERMISSION_DENIED' }), 'refused', expect.stringContaining('sessionToken mismatch'))
      expect(auditSpy).toHaveBeenCalledWith('watchdog-supervisor:channel-degrade', expect.objectContaining({ channel: 'tcp-localhost', status: 'degraded' }), 'success', expect.stringContaining('fallback channel'))
    } finally {
      if (spawnedPid !== null) {
        try {
          process.kill(spawnedPid, 'SIGTERM')
        } catch {
          spawnedPid = null
        }
      }
      service.dispose()
      auditSpy.mockRestore()
      await rm(userData, { recursive: true, force: true })
    }
  }, 15000)

  it('streams watchdog supervisor lifecycle notifications to renderer listeners', async () => {
    const userData = await mkdtemp(join(tmpdir(), 'devhub-r8c-supervisor-stream-'))
    vi.mocked(app.getPath).mockImplementation(() => userData)
    const mainWindow = {
      isDestroyed: vi.fn(() => false),
      webContents: {
        send: vi.fn()
      }
    }
    const service = createRuntimeService(() => mainWindow as never, runtime as never)

    try {
      const serviceInternals = service as unknown as { store: { delete: (key: string) => void } }
      serviceInternals.store.delete('watchdogSupervisorSession')
      serviceInternals.store.delete('watchdogSupervisorState')
      serviceInternals.store.delete('watchdogSupervisorChannels')

      const status = service.watchdogSupervisorStatus()
      expect(status.sessionTokenPrefix).toMatch(/^[a-f0-9]{8}$/)
      expect(service.watchdogSupervisorRespawn({ reason: 'manual' }).code).toBe('E_PERMISSION')
      expect(() => service.acceptWatchdogSupervisorHandshake({
        type: 'handshake',
        sessionToken: 'b'.repeat(64),
        protocolVersion: status.protocolVersion,
        parentPid: process.pid
      })).toThrow('E_PERMISSION_DENIED')
      service.recordWatchdogSupervisorChannel({ channel: 'tcp-localhost', ok: false, error: 'vitest channel failure' })

      const streamCalls = mainWindow.webContents.send.mock.calls.filter(([channel]) => channel === 'watchdog-supervisor:event-stream')
      const eventTypes = streamCalls.flatMap(([, payload]) => {
        const typedPayload = payload as { events?: Array<{ type?: string }> }
        return typedPayload.events?.map(event => event.type ?? '') ?? []
      })
      expect(eventTypes).toContain('status')
      expect(eventTypes).toContain('respawn')
      expect(eventTypes).toContain('handshake-fail')
      expect(eventTypes).toContain('channel-degrade')
      expect(JSON.stringify(streamCalls)).toContain(status.sessionTokenPrefix)
      expect(JSON.stringify(streamCalls)).not.toContain('b'.repeat(64))
      expect(streamCalls.every(([, payload]) => {
        const typedPayload = payload as { events?: Array<{ status?: { sessionTokenPrefix?: string } }> }
        return typedPayload.events?.every(event => event.status?.sessionTokenPrefix === status.sessionTokenPrefix) ?? false
      })).toBe(true)
    } finally {
      service.dispose()
      await rm(userData, { recursive: true, force: true })
    }
  })

  it('builds monitor snapshots from real parser and title-signal state', () => {
    const service = createRuntimeService(() => null, {
      scannerCache: {
        getSnapshot: () => ({
          windows: { data: [
            { hwnd: 41, title: 'Cursor - Editing monitor.ts', processName: 'Cursor.exe', pid: 401, className: 'Chrome_WidgetWin_1', rect: { x: 0, y: 0, width: 100, height: 100 }, isVisible: true, isMinimized: false, isSystemWindow: false }
          ] },
          aiTasks: { data: [] },
          systemSummary: {}
        })
      }
    } as never)

    service.parseCliChunk({
      tool: 'claude',
      stream: 'stdout',
      instanceId: 'claude-monitor',
      strategy: 'ndjson',
      chunk: [
        JSON.stringify({ type: 'assistant', message: { id: 'm1', role: 'assistant', model: 'claude-sonnet-4-5', content: [{ type: 'text', text: 'working' }], usage: { input_tokens: 10, output_tokens: 8 } } }),
        JSON.stringify({ type: 'result', subtype: 'success', is_error: false, duration_ms: 1200, total_cost_usd: 0.001, usage: { input_tokens: 10, output_tokens: 8 } })
      ].join('\n')
    })

    const snapshot = service.monitorSnapshot()
    const claude = snapshot.cards.find(card => card.tool === 'claude')
    const cursor = snapshot.cards.find(card => card.tool === 'cursor')

    expect(snapshot.cards).toHaveLength(5)
    expect(claude?.currentPhase).toBe('completed')
    expect(claude?.progress?.source).toBe('cli-real')
    expect(claude?.tokens).toEqual({ input: 10, output: 8 })
    expect(claude?.costUsd).toBe(0.001)
    expect(service.getClaudeCostSummary({ instanceId: 'claude-monitor' })).toEqual({
      totalInputTokens: 10,
      totalOutputTokens: 8,
      totalCostUsd: 0.001,
      durationMs: 1200
    })
    expect(cursor?.currentPhase).toBe('editing')
    expect(cursor?.progress?.source).toBe('heuristic')
  })

  it('publishes parsed Claude stream-json events to the dedicated renderer stream', () => {
    const mainWindow = {
      isDestroyed: vi.fn(() => false),
      webContents: {
        send: vi.fn()
      }
    }
    const service = createRuntimeService(() => mainWindow as never, runtime as never)

    service.parseCliChunk({
      tool: 'claude',
      stream: 'stdout',
      instanceId: 'claude-stream',
      strategy: 'ndjson',
      chunk: JSON.stringify({
        type: 'system',
        subtype: 'init',
        cwd: 'D:/repo',
        session_id: 'claude-stream-session',
        tools: ['Read'],
        model: 'claude-sonnet-4-5'
      })
    })

    expect(mainWindow.webContents.send).toHaveBeenCalledWith('cli:event-stream', expect.objectContaining({ tool: 'claude', eventType: 'phase_marker' }))
    expect(mainWindow.webContents.send).toHaveBeenCalledWith('ai:claude-stream-event', expect.objectContaining({ type: 'system', session_id: 'claude-stream-session', schemaVersion: CLAUDE_STREAM_SCHEMA_VERSION }))
  })

  it('throttles monitor snapshot stream after real CLI parser events', () => {
    vi.useFakeTimers()
    try {
      const mainWindow = {
        isDestroyed: vi.fn(() => false),
        webContents: {
          send: vi.fn()
        }
      }
      const service = createRuntimeService(() => mainWindow as never, runtime as never)

      service.parseCliChunk({ tool: 'claude', stream: 'stdout', instanceId: 'claude-monitor-stream', chunk: 'Step 1/3 thinking' })
      service.parseCliChunk({ tool: 'claude', stream: 'stdout', instanceId: 'claude-monitor-stream', chunk: 'Step 2/3 running tool' })

      expect(mainWindow.webContents.send).toHaveBeenCalledWith('monitor:snapshot-stream', expect.objectContaining({ cards: expect.any(Array) }))
      const immediateCount = mainWindow.webContents.send.mock.calls.filter(([channel]) => channel === 'monitor:snapshot-stream').length
      expect(immediateCount).toBe(1)

      vi.advanceTimersByTime(100)

      const finalCount = mainWindow.webContents.send.mock.calls.filter(([channel]) => channel === 'monitor:snapshot-stream').length
      expect(finalCount).toBe(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('opens monitor BrowserWindow via R8.B popout bridge and applies guarded prefs', async () => {
    const auditSpy = vi.spyOn(auditLogger, 'log').mockImplementation(() => undefined)
    const mainWindow = {
      isDestroyed: vi.fn(() => false),
      show: vi.fn(),
      focus: vi.fn(),
      webContents: { send: vi.fn() }
    }
    const service = createRuntimeService(() => mainWindow as never, runtime as never)

    try {
      const opened = await service.openMonitorWindow()
      const prefs = service.setMonitorWindowPrefs({ alwaysOnTop: true, opacity: 0.8, bounds: { x: 10, y: 20, w: 420, h: 260 }, confirmedBy: 'vitest' })
      const focus = service.focusMonitorInstance({ tool: 'claude', instanceId: 'claude-monitor' })

      expect(opened.windowId).toMatch(/^popout-/)
      expect(prefs.windowState).toMatchObject({ alwaysOnTop: true, opacity: 0.8, bounds: { x: 10, y: 20, w: 420, h: 260 } })
      expect(focus.success).toBe(true)
      expect(mainWindow.webContents.send).toHaveBeenCalledWith('monitor:focus-instance', expect.objectContaining({ tool: 'claude', instanceId: 'claude-monitor' }))
      expect(mainWindow.webContents.send).toHaveBeenCalledWith('monitor:snapshot-stream', expect.objectContaining({ cards: expect.any(Array) }))
      expect(auditSpy).toHaveBeenCalledWith('monitor:open', expect.objectContaining({ windowId: opened.windowId, reused: false }), 'success')
      expect(auditSpy).toHaveBeenCalledWith('monitor:set-window-prefs', expect.objectContaining({ alwaysOnTop: true, opacity: 0.8, confirmedBy: 'vitest' }), 'success')
      expect((await service.closeMonitorWindow()).success).toBe(true)
      expect(auditSpy).toHaveBeenCalledWith('monitor:close', expect.objectContaining({ windowIds: expect.arrayContaining([opened.windowId]) }), 'success')
    } finally {
      auditSpy.mockRestore()
    }
  }, 10000)

  it('enforces one monitor popout per tool and returns real card snapshots', async () => {
    const auditSpy = vi.spyOn(auditLogger, 'log').mockImplementation(() => undefined)
    const service = createRuntimeService(() => null, runtime as never)
    const serviceInternals = service as unknown as {
      store: { set: (key: string, value: unknown) => void }
      popoutWindows: Map<string, { options: Record<string, unknown>; loadFile: ReturnType<typeof vi.fn> }>
    }
    serviceInternals.store.set('popouts', [])
    serviceInternals.store.set('monitorPopoutLayouts', {})

    try {
      await expect(service.openMonitorPopout({ tool: 'claude' })).rejects.toThrow('E_NOT_FOUND')
      await service.openMonitorWindow()
      service.parseCliChunk({ tool: 'claude', stream: 'stdout', instanceId: 'claude-popout', chunk: 'Step 1/2 running tool' })

      const opened = await service.openMonitorPopout({ tool: 'claude', layout: 'progress-only' })
      expect(opened.popoutId).toMatch(/^popout-/)
      expect(opened.popout.tool).toBe('claude')
      expect(opened.popout.miniLayout).toBe('progress-only')
      expect(opened.popout.card.progress?.source).toBe('cli-real')
      expect(serviceInternals.popoutWindows.get(opened.popoutId)?.options).toMatchObject({
        backgroundColor: '#fff9ef',
        resizable: true,
        transparent: false
      })
      expect(serviceInternals.popoutWindows.get(opened.popoutId)?.loadFile.mock.calls.at(-1)?.[1]?.query)
        .toMatchObject({ r8MonitorLayout: 'progress-only' })
      expect(() => service.listMonitorPopouts()).not.toThrow()
      expect(service.listMonitorPopouts()).toHaveLength(1)
      expect(auditSpy).toHaveBeenCalledWith('monitor:popout-open', expect.objectContaining({ popoutId: opened.popoutId, tool: 'claude', layout: 'progress-only' }), 'success')
      const layoutUpdate = service.setMonitorPopoutLayoutPreference({ popoutId: opened.popoutId, layout: 'events-only' })
      expect(layoutUpdate).toMatchObject({ success: true, popoutId: opened.popoutId, layout: 'events-only' })
      expect(layoutUpdate.popout.miniLayout).toBe('events-only')
      expect(service.listMonitorPopouts()[0]?.miniLayout).toBe('events-only')
      expect(auditSpy).toHaveBeenCalledWith('monitor:popout-layout-set', expect.objectContaining({ popoutId: opened.popoutId, tool: 'claude', layout: 'events-only' }), 'success')
      await expect(service.openMonitorPopout({ tool: 'claude' })).rejects.toThrow('E_VALIDATION')
      expect((await service.returnMonitorPopoutToMain({ popoutId: opened.popoutId })).success).toBe(true)
      expect(service.listMonitorPopouts()).toHaveLength(0)
      expect(auditSpy).toHaveBeenCalledWith('monitor:popout-close', expect.objectContaining({ popoutId: opened.popoutId }), 'success')
    } finally {
      auditSpy.mockRestore()
    }
  })

  it('keeps monitor tool popout streams alive after the main monitor window closes', async () => {
    vi.useFakeTimers()
    const service = createRuntimeService(() => null, runtime as never)
    const serviceInternals = service as unknown as {
      store: { set: (key: string, value: unknown) => void }
      popoutWindows: Map<string, { webContents: { send: ReturnType<typeof vi.fn> }; isDestroyed: () => boolean }>
    }
    serviceInternals.store.set('popouts', [])
    serviceInternals.store.set('monitorPopoutLayouts', {})

    try {
      await service.openMonitorWindow()
      const opened = await service.openMonitorPopout({ tool: 'claude', layout: 'compact' })
      const toolWindow = serviceInternals.popoutWindows.get(opened.popoutId)

      expect(toolWindow).toBeDefined()
      await expect(service.closeMonitorWindow()).resolves.toMatchObject({ success: true, closed: 1 })
      expect(service.listMonitorPopouts()).toHaveLength(1)

      service.parseCliChunk({ tool: 'claude', stream: 'stdout', instanceId: 'claude-after-monitor-close', chunk: 'Step 2/3 running tool' })
      vi.advanceTimersByTime(100)

      expect(toolWindow?.webContents.send).toHaveBeenCalledWith(
        'monitor:popout-snapshot-stream',
        expect.objectContaining({
          tool: 'claude',
          windowId: opened.popoutId,
          miniLayout: 'compact',
          progress: expect.objectContaining({ instanceId: 'claude-after-monitor-close', source: 'cli-real' })
        })
      )
    } finally {
      vi.useRealTimers()
    }
  })

  it('resolves strict Port and Window targets from main-owned inventories with typed failures', async () => {
    const port = {
      port: 45_678,
      pid: 8_101,
      processName: 'service.exe',
      state: 'LISTENING' as const,
      protocol: 'TCP' as const,
      localAddress: '0.0.0.0:45678',
      foreignAddress: '*:*'
    }
    const windowInfo = {
      hwnd: 91_001,
      title: 'Service Console',
      processName: 'service.exe',
      pid: 8_101,
      ownerProcessStartedAt: 12_345,
      fingerprintHash: '0123456789abcdef',
      windowLeaseId: 7,
      className: 'ConsoleWindowClass',
      rect: { x: 10, y: 20, width: 800, height: 600 },
      isVisible: true,
      isMinimized: false,
      isSystemWindow: false
    }
    let processStartedAt = 12_345
    let portScanError: string | null = null
    const service = createRuntimeService(() => null, {
      scannerCache: {
        getPorts: () => [port],
        // This display cache is intentionally empty: strict identity must use the
        // full process inventory owned by main, not renderer/display filtering.
        getProcesses: () => [],
        getScanStatus: () => ({
          processes: { isScanning: false, lastUpdated: 100, error: null },
          ports: { isScanning: false, lastUpdated: 100, error: portScanError },
          windows: { isScanning: false, lastUpdated: 100, error: null },
          aiTasks: { isScanning: false, lastUpdated: 100, error: null }
        }),
        getSnapshot: () => ({})
      },
      processScanner: {
        getCachedInventorySnapshot: () => [{ pid: 8_101, ppid: 1, startTime: processStartedAt }]
      },
      windowManager: {
        getCachedWindows: () => [windowInfo],
        getWindowFingerprintHash: () => '0123456789abcdef',
        verifyExactWindowTarget: vi.fn(async target => ({
          success: true,
          data: { target, window: windowInfo }
        }))
      }
    } as never)
    const resolver = service as unknown as {
      resolvePortDetailTarget: (input: unknown) => Promise<unknown>
      resolveWindowDetailTarget: (input: unknown) => unknown
    }

    expect(await resolver.resolvePortDetailTarget({
      port: {
        ...port,
        state: 'ESTABLISHED',
        foreignAddress: '0.0.0.0:0'
      },
      requestId: '11111111-1111-4111-8111-111111111111'
    })).toMatchObject({
      status: 'resolved',
      target: {
        kind: 'port',
        protocol: 'TCP',
        localAddress: '0.0.0.0:45678',
        port: 45_678,
        owner: { kind: 'process', pid: 8_101, processStartedAt: 12_345 }
      },
      retryable: false
    })
    portScanError = 'transient provider failure'
    expect(await resolver.resolvePortDetailTarget({
      port,
      requestId: '44444444-4444-4444-8444-444444444444',
      expectedTarget: {
        kind: 'port',
        protocol: 'TCP',
        localAddress: '0.0.0.0:45678',
        port: 45_678,
        owner: { kind: 'process', pid: 8_101, processStartedAt: 12_345 }
      }
    })).toMatchObject({ status: 'scanner-not-ready', retryable: true })
    portScanError = null
    expect(await resolver.resolveWindowDetailTarget({
      window: {
        hwnd: windowInfo.hwnd,
        title: windowInfo.title,
        processName: windowInfo.processName,
        pid: windowInfo.pid,
        className: windowInfo.className,
        rect: windowInfo.rect,
        isVisible: windowInfo.isVisible,
        isMinimized: windowInfo.isMinimized,
        isSystemWindow: windowInfo.isSystemWindow
      },
      expectedTarget: {
        kind: 'window',
        hwnd: windowInfo.hwnd,
        ownerPid: windowInfo.pid,
        ownerProcessStartedAt: windowInfo.ownerProcessStartedAt,
        fingerprintHash: windowInfo.fingerprintHash,
        windowLeaseId: windowInfo.windowLeaseId
      },
      requestId: '22222222-2222-4222-8222-222222222222'
    })).toMatchObject({
      status: 'resolved',
      target: {
        kind: 'window',
        hwnd: 91_001,
        ownerPid: 8_101,
        ownerProcessStartedAt: 12_345,
        fingerprintHash: '0123456789abcdef',
        windowLeaseId: 7
      },
      retryable: false
    })

    processStartedAt = 12_346
    expect(await resolver.resolvePortDetailTarget({
      port,
      requestId: '33333333-3333-4333-8333-333333333333',
      expectedTarget: {
        kind: 'port',
        protocol: 'TCP',
        localAddress: '0.0.0.0:45678',
        port: 45_678,
        owner: { kind: 'process', pid: 8_101, processStartedAt: 12_345 }
      }
    } as never)).toMatchObject({ status: 'pid-reused', retryable: false })
  })

  it('recovers a cold system-port owner with a bounded live generation and socket recheck', async () => {
    const port = {
      port: 902,
      pid: 7_040,
      processName: 'vmware-authd.exe',
      state: 'LISTENING' as const,
      protocol: 'TCP' as const,
      localAddress: '0.0.0.0:902',
      foreignAddress: '*:*'
    }
    const generation = 1_700_000_000_000
    const getProcessDeepDetail = vi.fn(async () => ({
      pid: port.pid,
      processStartedAt: generation,
      availability: {
        state: 'partial',
        source: 'powershell',
        unavailableFields: ['startTime'],
        triedAt: 25
      }
    }))
    const getExactPortOwnerPids = vi.fn(async () => [port.pid])
    const service = createRuntimeService(() => null, {
      scannerCache: {
        getPorts: () => [port],
        getProcesses: () => [],
        getScanStatus: () => ({
          processes: { isScanning: false, lastUpdated: 100, error: null },
          ports: { isScanning: false, lastUpdated: 100, error: null }
        })
      },
      processScanner: {
        getCachedInventorySnapshot: () => [],
        getProcessDeepDetail
      },
      portScanner: { getExactPortOwnerPids }
    } as never)

    const resolution = await service.resolvePortDetailTarget({
      port,
      requestId: '55555555-5555-4555-8555-555555555555'
    })
    expect(resolution).toMatchObject({
      status: 'resolved',
      target: {
        kind: 'port',
        protocol: 'TCP',
        localAddress: '0.0.0.0:902',
        port: 902,
        owner: { kind: 'process', pid: 7_040, processStartedAt: generation }
      }
    })
    expect(getProcessDeepDetail).toHaveBeenCalledWith(7_040, expect.objectContaining({
      force: true,
      deadlineMs: 3_000,
      priority: 'interactive'
    }))
    expect(getExactPortOwnerPids).toHaveBeenCalledTimes(2)
    expect(getExactPortOwnerPids).toHaveBeenNthCalledWith(1, expect.objectContaining({
      protocol: 'TCP', localAddress: '0.0.0.0:902', port: 902
    }), expect.any(AbortSignal))
    expect(getExactPortOwnerPids).toHaveBeenNthCalledWith(2, expect.objectContaining({
      protocol: 'TCP', localAddress: '0.0.0.0:902', port: 902
    }), expect.any(AbortSignal))

    if (resolution.status !== 'resolved') throw new Error('expected resolved exact port target')
    ;(service as unknown as { store: { set: (key: string, value: unknown) => void } }).store.set('popouts', [])
    await expect(service.createPopout({
      surface: 'port-detail',
      targetId: 'port:902',
      target: resolution.target,
      mode: 'browserwindow',
      route: '/panel/port-detail'
    })).resolves.toMatchObject({ target: resolution.target })

    getExactPortOwnerPids.mockClear()
    getProcessDeepDetail.mockClear()
    getExactPortOwnerPids
      .mockResolvedValueOnce([7_040])
      .mockResolvedValueOnce([7_041])
    await expect(service.resolvePortDetailTarget({
      port,
      requestId: '66666666-6666-4666-8666-666666666666'
    })).resolves.toMatchObject({ status: 'pid-reused', retryable: false })
    expect(getProcessDeepDetail).toHaveBeenCalledTimes(1)
    expect(getExactPortOwnerPids).toHaveBeenCalledTimes(2)
  })

  it('fails a cached Window target closed inside a still-running owner process', async () => {
    const windowSnapshot = {
      hwnd: 91_002,
      title: 'Closed Service Console',
      processName: 'service.exe',
      pid: 8_101,
      className: 'ConsoleWindowClass',
      rect: { x: 10, y: 20, width: 800, height: 600 },
      isVisible: true,
      isMinimized: false,
      isSystemWindow: false
    }
    const windowInfo = {
      ...windowSnapshot,
      ownerProcessStartedAt: 12_345,
      fingerprintHash: 'fedcba9876543210',
      windowLeaseId: 8
    }
    const service = createRuntimeService(() => null, {
      scannerCache: {
        getProcesses: () => [],
        getScanStatus: () => ({
          processes: { isScanning: false, lastUpdated: 100, error: null },
          ports: { isScanning: false, lastUpdated: 100, error: null },
          windows: { isScanning: false, lastUpdated: 100, error: null },
          aiTasks: { isScanning: false, lastUpdated: 100, error: null }
        })
      },
      processScanner: {
        getCachedInventorySnapshot: () => [{ pid: 8_101, ppid: 1, startTime: 12_345 }]
      },
      windowManager: {
        getCachedWindows: () => [windowInfo],
        getWindowFingerprintHash: () => 'fedcba9876543210',
        verifyExactWindowTarget: vi.fn().mockResolvedValue({
          success: false,
          error: 'WINDOW_FOCUS_WINDOW_NOT_FOUND'
        })
      }
    } as never)

    const result = await service.resolveWindowDetailTarget({
      window: windowSnapshot,
      requestId: '44444444-4444-4444-8444-444444444444',
      expectedTarget: {
        kind: 'window',
        hwnd: 91_002,
        ownerPid: 8_101,
        ownerProcessStartedAt: 12_345,
        fingerprintHash: 'fedcba9876543210',
        windowLeaseId: 8
      }
    })
    expect(result).toMatchObject({ status: 'owner-exited', retryable: false })
  })

  it('classifies same-process same-generation HWND fingerprint reuse as typed pid-reused', async () => {
    const windowSnapshot = {
      hwnd: 91_003,
      title: 'Original Service Console',
      processName: 'service.exe',
      pid: 8_101,
      className: 'ConsoleWindowClass',
      rect: { x: 10, y: 20, width: 800, height: 600 },
      isVisible: true,
      isMinimized: false,
      isSystemWindow: false
    }
    const windowInfo = {
      ...windowSnapshot,
      ownerProcessStartedAt: 12_345,
      fingerprintHash: '0123456789abcdef',
      windowLeaseId: 9
    }
    const service = createRuntimeService(() => null, {
      scannerCache: {
        getProcesses: () => [],
        getScanStatus: () => ({
          processes: { isScanning: false, lastUpdated: 100, error: null },
          ports: { isScanning: false, lastUpdated: 100, error: null },
          windows: { isScanning: false, lastUpdated: 100, error: null },
          aiTasks: { isScanning: false, lastUpdated: 100, error: null }
        })
      },
      processScanner: {
        getCachedInventorySnapshot: () => [{ pid: 8_101, ppid: 1, startTime: 12_345 }]
      },
      windowManager: {
        getCachedWindows: () => [windowInfo],
        getWindowFingerprintHash: () => '0123456789abcdef',
        verifyExactWindowTarget: vi.fn().mockResolvedValue({
          success: false,
          error: 'E_STALE:window fingerprint changed'
        })
      }
    } as never)

    await expect(service.resolveWindowDetailTarget({
      window: windowSnapshot,
      requestId: '55555555-5555-4555-8555-555555555555',
      expectedTarget: {
        kind: 'window',
        hwnd: 91_003,
        ownerPid: 8_101,
        ownerProcessStartedAt: 12_345,
        fingerprintHash: '0123456789abcdef',
        windowLeaseId: 9
      }
    })).resolves.toMatchObject({ status: 'pid-reused', retryable: false })
  })

  it('accepts the canonical WindowManager fingerprint for an exact window popout and rejects a stale replacement', async () => {
    const windowInfo = {
      hwnd: 91_004,
      title: 'DevHub exact popout',
      processName: 'electron.exe',
      pid: 8_101,
      ownerProcessStartedAt: 12_345,
      fingerprintHash: '42dcb6b317455517',
      windowLeaseId: 10,
      className: 'Chrome_WidgetWin_1',
      rect: { x: 10, y: 20, width: 800, height: 600 },
      isVisible: true,
      isMinimized: false,
      isSystemWindow: false
    }
    let liveFingerprint = '42dcb6b317455517'
    const getWindowFingerprintHash = vi.fn(() => liveFingerprint)
    const service = createRuntimeService(() => null, {
      ...runtime,
      processScanner: {
        getCachedInventorySnapshot: () => [{
          pid: 8_101,
          ppid: 1,
          name: 'electron.exe',
          startTime: 12_345,
          startTimeReal: 12_345
        }]
      },
      windowManager: {
        getCachedWindows: () => [windowInfo],
        getWindowFingerprintHash
      }
    } as never)
    ;(service as unknown as { store: { set: (key: string, value: unknown) => void } }).store.set('popouts', [])
    const target = {
      kind: 'window' as const,
      hwnd: windowInfo.hwnd,
      ownerPid: windowInfo.pid,
      ownerProcessStartedAt: 12_345,
      fingerprintHash: liveFingerprint,
      windowLeaseId: 10
    }

    await expect(service.createPopout({
      surface: 'window-detail',
      targetId: `hwnd:${windowInfo.hwnd}`,
      target,
      mode: 'browserwindow',
      route: '/panel/window-detail',
      title: 'DevHub window detail'
    })).resolves.toMatchObject({
      surface: 'window-detail',
      target,
      targetState: 'resolved'
    })
    expect(getWindowFingerprintHash).toHaveBeenCalledWith(windowInfo)

    liveFingerprint = '330a70716202cb8c'
    await expect(service.createPopout({
      surface: 'window-detail',
      targetId: `hwnd:${windowInfo.hwnd}`,
      target,
      mode: 'browserwindow',
      route: '/panel/window-detail',
      title: 'Stale DevHub window detail'
    })).rejects.toThrow('E_STALE:window fingerprint')
  })

  it('requires strong entity identity, rejects stale generations, and de-duplicates only the same presentation key', async () => {
    let processStartedAt = 1_000
    const processScanner = {
      getCachedInventorySnapshot: () => [{
        pid: 4321,
        ppid: 1,
        name: 'node.exe',
        startTime: processStartedAt,
        startTimeReal: processStartedAt
      }]
    }
    const service = createRuntimeService(() => null, {
      ...runtime,
      processScanner
    } as never)
    ;(service as unknown as { store: { set: (key: string, value: unknown) => void } }).store.set('popouts', [])

    await expect(service.createPopout({
      surface: 'process-detail',
      targetId: 'pid:4321',
      mode: 'browserwindow',
      route: '/panel/process-detail'
    })).rejects.toThrow('E_UNRESOLVED:popout target identity')

    await expect(service.createPopout({
      surface: 'process-detail',
      targetId: 'pid:4321',
      target: { kind: 'process', pid: 4321, processStartedAt: 999 },
      mode: 'browserwindow',
      route: '/panel/process-detail'
    })).rejects.toThrow('E_STALE:popout target process generation')

    const first = await service.createPopout({
      surface: 'process-detail',
      targetId: 'caller-controlled-value-is-not-trusted',
      target: { kind: 'process', pid: 4321, processStartedAt },
      mode: 'browserwindow',
      route: '/panel/process-detail'
    }, undefined, true)
    const duplicate = await service.createPopout({
      surface: 'process-detail',
      targetId: 'another-untrusted-value',
      target: { kind: 'process', pid: 4321, processStartedAt },
      mode: 'browserwindow',
      route: '/panel/process-detail'
    }, undefined, true)

    expect(first).toMatchObject({
      targetId: 'pid:4321',
      target: { kind: 'process', pid: 4321, processStartedAt: 1_000 },
      targetState: 'resolved'
    })
    expect(first.presentationKey).toMatch(/^process-detail@v1:/)
    expect(first.createDisposition).toBe('created')
    expect(duplicate.windowId).toBe(first.windowId)
    expect(duplicate.createDisposition).toBe('reused')

    processStartedAt = 2_000
    const reusedPid = await service.createPopout({
      surface: 'process-detail',
      targetId: 'pid:4321',
      target: { kind: 'process', pid: 4321, processStartedAt },
      mode: 'browserwindow',
      route: '/panel/process-detail'
    })

    expect(reusedPid.windowId).not.toBe(first.windowId)
    expect(reusedPid.presentationKey).not.toBe(first.presentationKey)
  })

  it('manages BrowserWindow popout cap, bounds, monitor migration, and blocks retired local transitions', async () => {
    const service = createRuntimeService(() => null, runtime as never)
    const serviceInternals = service as unknown as {
      store: { set: (key: string, value: unknown) => void }
      popoutWindows: Map<string, {
        getBounds: ReturnType<typeof vi.fn>
        eventHandlers: Map<string, Set<(...args: unknown[]) => void>>
      }>
    }
    serviceInternals.store.set('popouts', [])

    await expect(service.createPopout({
      surface: 'port',
      targetId: 3000,
      target: testPortTarget(3000),
      mode: 'floating',
      route: '/monitor?port=3000'
    })).rejects.toThrow('E_FEATURE_RETIRED:local floating popouts')
    await expect(service.openPortPopout({
      port: 3000,
      pid: 1234,
      trigger: 'api',
      mode: 'floating'
    })).rejects.toThrow('E_FEATURE_RETIRED:local floating popouts')

    const opened = await service.createPopout({
      surface: 'port',
      targetId: 3000,
      target: testPortTarget(3000),
      mode: 'browserwindow',
      route: '/monitor?port=3000',
      bounds: { x: 20, y: 30, width: 420, height: 300 },
      title: 'Port 3000'
    })
    await expect(service.promotePopoutFromFloating({ floatingId: 'retired-local-popout' }))
      .rejects.toThrow('E_FEATURE_RETIRED:local floating popouts')
    await expect(service.demotePopout({ windowId: opened.windowId }))
      .rejects.toThrow('E_FEATURE_RETIRED:local floating popouts')
    await expect(service.demotePortPopout({ popoutId: opened.windowId }))
      .rejects.toThrow('E_FEATURE_RETIRED:local floating popouts')
    expect(service.listPopouts().some(popout => popout.mode === 'floating')).toBe(false)

    const saved = service.savePopoutBounds({
      windowId: opened.windowId,
      bounds: { x: 10.2, y: 20.7, width: 200, height: 180 }
    })
    expect(saved.bounds).toEqual({ x: 10, y: 21, width: 280, height: 200 })

    const moved = service.movePopoutToMonitor({ windowId: opened.windowId, monitorIndex: 1 })
    expect(moved.bounds.x).toBe(1944)
    expect(moved.monitorIndex).toBe(1)

    const popoutWindow = serviceInternals.popoutWindows.get(opened.windowId)
    if (!popoutWindow) throw new Error('expected BrowserWindow popout')
    popoutWindow.getBounds.mockReturnValue({ x: 44, y: 55, width: 640, height: 480 })
    expect(popoutWindow.eventHandlers.has('resized')).toBe(true)
    popoutWindow.eventHandlers.get('will-move')?.forEach(handler => handler({}, {
      x: 44,
      y: 55,
      width: 640,
      height: 480
    }))
    popoutWindow.eventHandlers.get('moved')?.forEach(handler => handler())
    expect(service.listPopouts().find(popout => popout.windowId === opened.windowId)?.bounds).toEqual({
      x: 44,
      y: 55,
      width: 640,
      height: 480
    })

    const panelService = createRuntimeService(() => null, runtime as never)
    ;(panelService as unknown as { store: { set: (key: string, value: unknown) => void } }).store.set('popouts', [])
    const panelPopout = await panelService.createPopout({ surface: 'process', targetId: 'r8-panel-process', mode: 'browserwindow', route: '/panel/process', title: 'DevHub process' })
    const duplicatePanelPopout = await panelService.createPopout({ surface: 'process', targetId: 'r8-panel-process', mode: 'browserwindow', route: '/panel/process', title: 'DevHub process duplicate' })
    expect(duplicatePanelPopout.windowId).toBe(panelPopout.windowId)
    expect(panelService.listPopouts().filter(popout => (
      popout.surface === 'process'
      && popout.targetId === 'r8-panel-process'
      && popout.bridgeState !== 'closed'
    ))).toHaveLength(1)

    const capService = createRuntimeService(() => null, runtime as never)
    ;(capService as unknown as { store: { set: (key: string, value: unknown) => void } }).store.set('popouts', [])
    expect(BROWSER_POPOUT_LIMIT).toBe(panelPopoutSurfaceSchema.options.length)
    expect(BROWSER_POPOUT_LIMIT).toBe(13)
    expect(panelPopoutSurfaceSchema.options).toEqual([
      'process',
      'window',
      'port-full',
      'dashboard',
      'topology',
      'r8-ops',
      'process-detail',
      'window-detail',
      'port-detail',
      'ai-task-detail',
      'dashboard-widget',
      'monitor-full',
      'drawer'
    ])
    for (let index = 0; index < BROWSER_POPOUT_LIMIT; index += 1) {
      await capService.createPopout({ surface: 'port', targetId: 4000 + index, target: testPortTarget(4000 + index), mode: 'browserwindow', route: '/monitor', title: `Port ${4000 + index}` })
    }
    await expect(capService.createPopout({ surface: 'port', targetId: 5000, target: testPortTarget(5000), mode: 'browserwindow', route: '/monitor', title: 'Port 5000' })).rejects.toThrow('E_RATE_LIMITED')
  }, 20_000)

  it('persists manual popout geometry without rewriting bounds during restore', async () => {
    const service = createRuntimeService(() => null, runtime as never)
    const serviceInternals = service as unknown as {
      store: { set: (key: string, value: unknown) => void }
      popoutWindows: Map<string, {
        eventHandlers: Map<string, Set<(...args: unknown[]) => void>>
        getBounds: ReturnType<typeof vi.fn>
        minimize: () => void
        restore: () => void
      }>
    }
    serviceInternals.store.set('popouts', [])
    const popout = await service.createPopout({
      surface: 'port',
      targetId: 'port:3002',
      target: testPortTarget(3002),
      mode: 'browserwindow',
      route: '/monitor?port=3002',
      bounds: { x: 20, y: 30, width: 420, height: 300 },
      title: 'Port 3002'
    })
    const popoutWindow = serviceInternals.popoutWindows.get(popout.windowId)
    if (!popoutWindow) throw new Error('expected BrowserWindow popout')

    popoutWindow.eventHandlers.get('will-move')?.forEach(handler => handler({}, {
      x: 44,
      y: 55,
      width: 640,
      height: 480
    }))
    popoutWindow.eventHandlers.get('moved')?.forEach(handler => handler())
    expect(service.listPopouts().find(item => item.windowId === popout.windowId)?.bounds).toEqual({
      x: 44,
      y: 55,
      width: 640,
      height: 480
    })

    popoutWindow.minimize()
    popoutWindow.getBounds.mockReturnValue({ x: 80, y: 90, width: 720, height: 520 })
    popoutWindow.restore()
    popoutWindow.eventHandlers.get('resized')?.forEach(handler => handler())
    expect(service.listPopouts().find(item => item.windowId === popout.windowId)?.bounds).toEqual({
      x: 44,
      y: 55,
      width: 640,
      height: 480
    })

    popoutWindow.eventHandlers.get('will-resize')?.forEach(handler => handler({}, {
      x: 80,
      y: 90,
      width: 720,
      height: 520
    }))
    popoutWindow.eventHandlers.get('resized')?.forEach(handler => handler())
    expect(service.listPopouts().find(item => item.windowId === popout.windowId)?.bounds).toEqual({
      x: 80,
      y: 90,
      width: 720,
      height: 520
    })
  })

  it('opens one frameless full-monitor panel and controls that exact BrowserWindow', async () => {
    const service = createRuntimeService(() => null, runtime as never)
    const serviceInternals = service as unknown as {
      store: { set: (key: string, value: unknown) => void }
      popoutWindows: Map<string, {
        options: Record<string, unknown>
        focus: ReturnType<typeof vi.fn>
        minimize: ReturnType<typeof vi.fn>
        restore: () => void
        maximize: ReturnType<typeof vi.fn>
        unmaximize: ReturnType<typeof vi.fn>
        getBounds: ReturnType<typeof vi.fn>
        setBounds: ReturnType<typeof vi.fn>
        setMenuBarVisibility: ReturnType<typeof vi.fn>
        webContents: { send: ReturnType<typeof vi.fn> }
        isDestroyed: () => boolean
      }>
    }
    serviceInternals.store.set('popouts', [])

    const opened = await service.createPopout({
      surface: 'monitor-full',
      targetId: 'r8-panel-monitor-full',
      mode: 'browserwindow',
      route: '/panel/monitor-full',
      title: 'DevHub monitor'
    })
    service.handlePopoutBridgeMessage({ windowId: opened.windowId, type: 'heartbeat', at: Date.now() })
    const duplicate = await service.createPopout({
      surface: 'monitor-full',
      targetId: 'r8-panel-monitor-full',
      mode: 'browserwindow',
      route: '/panel/monitor-full',
      title: 'DevHub monitor duplicate'
    })
    const popoutWindow = serviceInternals.popoutWindows.get(opened.windowId)

    expect(duplicate.windowId).toBe(opened.windowId)
    expect(popoutWindow?.focus).toHaveBeenCalled()
    expect(popoutWindow?.options).toMatchObject({
      width: 1180,
      height: 760,
      minWidth: 760,
      minHeight: 520,
      frame: false,
      transparent: false,
      backgroundColor: '#fff9ef',
      resizable: true,
      autoHideMenuBar: true,
      icon: expect.stringMatching(process.platform === 'win32'
        ? /[\\/]resources[\\/]icon\.ico$/
        : /[\\/]resources[\\/]icon\.png$/)
    })
    expect(popoutWindow?.setMenuBarVisibility).toHaveBeenCalledWith(false)

    popoutWindow?.focus.mockClear()
    service.handlePopoutBridgeMessage({ windowId: opened.windowId, type: 'heartbeat', at: Date.now() })
    expect(popoutWindow?.focus).not.toHaveBeenCalled()
    expect(service.controlPopoutWindow({ windowId: opened.windowId, action: 'focus' })).toMatchObject({ success: true, action: 'focus' })
    expect(popoutWindow?.focus).toHaveBeenCalledTimes(1)

    expect(service.controlPopoutWindow({ windowId: opened.windowId, action: 'minimize' })).toMatchObject({ success: true, maximized: false })
    expect(popoutWindow?.minimize).toHaveBeenCalledTimes(1)
    expect(popoutWindow?.webContents.send).toHaveBeenCalledWith(
      'popout:bridge-message',
      expect.objectContaining({
        windowId: opened.windowId,
        type: 'sync',
        key: 'window-state',
        value: { minimized: true }
      })
    )
    popoutWindow?.restore()
    expect(popoutWindow?.webContents.send).toHaveBeenLastCalledWith(
      'popout:bridge-message',
      expect.objectContaining({
        windowId: opened.windowId,
        type: 'sync',
        key: 'window-state',
        value: { minimized: false }
      })
    )
    expect(service.controlPopoutWindow({ windowId: opened.windowId, action: 'toggle-maximize' })).toMatchObject({ success: true, maximized: true })
    expect(popoutWindow?.maximize).toHaveBeenCalledTimes(1)
    expect(service.controlPopoutWindow({ windowId: opened.windowId, action: 'toggle-maximize' })).toMatchObject({ success: true, maximized: false })
    expect(popoutWindow?.unmaximize).toHaveBeenCalledTimes(1)
    expect(popoutWindow?.setBounds).toHaveBeenCalledWith({ x: 0, y: 0, width: 1180, height: 760 })
    await expect(service.controlPopoutWindow({ windowId: opened.windowId, action: 'close' })).resolves.toMatchObject({ success: true, action: 'close' })
    expect(popoutWindow?.isDestroyed()).toBe(true)
  }, 10_000)

  it('opens AI detail as a usable workspace and restores an existing minimized window', async () => {
    const task = { id: 'task-1', startTime: 1_000, identitySource: 'managed-terminal' }
    const service = createRuntimeService(() => null, {
      ...runtime,
      aiTaskTracker: {
        subscribeToCliOutputParser: () => () => undefined,
        getTaskById: (id: string) => id === task.id ? task : null
      }
    } as never)
    const serviceInternals = service as unknown as {
      store: { set: (key: string, value: unknown) => void }
      popoutWindows: Map<string, {
        options: Record<string, unknown>
        focus: ReturnType<typeof vi.fn>
        isMinimized?: ReturnType<typeof vi.fn>
        restore?: ReturnType<typeof vi.fn>
      }>
    }
    serviceInternals.store.set('popouts', [])

    const opened = await service.createPopout({
      surface: 'ai-task-detail',
      targetId: `taskId:${task.id}#startedAt=${task.startTime}`,
      mode: 'browserwindow',
      route: '/panel/ai-task-detail',
      title: 'DevHub AI task'
    })
    service.handlePopoutBridgeMessage({ windowId: opened.windowId, type: 'heartbeat', at: Date.now() })
    const popoutWindow = serviceInternals.popoutWindows.get(opened.windowId)
    const isMinimized = vi.fn(() => true)
    const restore = vi.fn()
    if (popoutWindow) Object.assign(popoutWindow, { isMinimized, restore })

    const recalled = await service.createPopout({
      surface: 'ai-task-detail',
      targetId: `taskId:${task.id}#startedAt=${task.startTime}`,
      mode: 'browserwindow',
      route: '/panel/ai-task-detail',
      title: 'DevHub AI task'
    })

    expect(recalled.windowId).toBe(opened.windowId)
    expect(popoutWindow?.options).toMatchObject({
      width: 1180,
      height: 760,
      minWidth: 900,
      minHeight: 600,
      resizable: true
    })
    expect(restore).toHaveBeenCalledOnce()
    expect(popoutWindow?.focus).toHaveBeenCalled()
  })

  it('survives repeated full-monitor open, focus, and close cycles without a false popout limit', async () => {
    const service = createRuntimeService(() => null, runtime as never)
    const serviceInternals = service as unknown as {
      store: { set: (key: string, value: unknown) => void }
      popoutWindows: Map<string, { focus: ReturnType<typeof vi.fn>; isDestroyed: () => boolean }>
    }
    serviceInternals.store.set('popouts', [])

    for (let cycle = 0; cycle < 50; cycle += 1) {
      const opened = await service.createPopout({
        surface: 'monitor-full',
        targetId: 'r8-panel-monitor-full',
        mode: 'browserwindow',
        route: '/panel/monitor-full',
        title: 'DevHub monitor'
      })
      service.handlePopoutBridgeMessage({ windowId: opened.windowId, type: 'heartbeat', at: Date.now() })
      const reused = await service.createPopout({
        surface: 'monitor-full',
        targetId: 'r8-panel-monitor-full',
        mode: 'browserwindow',
        route: '/panel/monitor-full',
        title: 'DevHub monitor duplicate'
      })

      expect(reused.windowId).toBe(opened.windowId)
      expect(serviceInternals.popoutWindows.get(opened.windowId)?.focus).toHaveBeenCalled()
      await expect(service.controlPopoutWindow({ windowId: opened.windowId, action: 'close' })).resolves.toMatchObject({ success: true })
    }

    expect(service.listPopouts().filter(popout => popout.mode === 'browserwindow' && popout.bridgeState !== 'closed')).toHaveLength(0)
    expect(service.listPopouts()).toHaveLength(Math.min(50, BROWSER_POPOUT_LIMIT * 4))
  }, 90_000)

  it('treats the four detail surfaces as panel popouts, carries the detach target, and broadcasts theme to them', async () => {
    const service = createRuntimeService(() => null, runtime as never)
    const serviceInternals = service as unknown as {
      store: { set: (key: string, value: unknown) => void }
      popoutWindows: Map<string, {
        show: ReturnType<typeof vi.fn>
        focus: ReturnType<typeof vi.fn>
        loadFile: ReturnType<typeof vi.fn>
        loadURL: ReturnType<typeof vi.fn>
        setAlwaysOnTop: ReturnType<typeof vi.fn>
        webContents: { send: ReturnType<typeof vi.fn> }
        isDestroyed: () => boolean
      }>
    }
    serviceInternals.store.set('popouts', [])

    const detailTarget = testProcessTarget(4321)
    const detailPopout = await service.createPopout({
      surface: 'process-detail',
      targetId: 'pid:4321',
      target: detailTarget,
      mode: 'browserwindow',
      route: '/panel/process-detail',
      title: 'DevHub process-detail'
    })

    // Detail surfaces are panel popouts (full index.html), de-duped per target.
    expect(detailPopout.surface).toBe('process-detail')
    expect(detailPopout.targetId).toBe('pid:4321')
    const detailWindow = serviceInternals.popoutWindows.get(detailPopout.windowId)
    const detailQuery = detailWindow?.loadFile.mock.calls.at(-1)?.[1]?.query
      ?? Object.fromEntries(new URL(String(detailWindow?.loadURL.mock.calls.at(-1)?.[0] ?? '')).searchParams.entries())
    expect(detailQuery).not.toHaveProperty('r8PopoutTarget')
    expect(detailQuery).not.toHaveProperty('r8PopoutHandoffState')
    expect(detailQuery?.r8PopoutAlwaysOnTop).toBe('true')
    expect(detailPopout).toMatchObject({ pinned: false, alwaysOnTop: true })
    expect(detailWindow?.setAlwaysOnTop).toHaveBeenCalledWith(true)
    expect(detailPopout.bridgeState).toBe('pending')
    expect(detailWindow?.show).not.toHaveBeenCalled()
    expect(detailWindow?.focus).not.toHaveBeenCalled()
    const heartbeatAt = Date.now()
    service.handlePopoutBridgeMessage({
      windowId: detailPopout.windowId,
      type: 'heartbeat',
      at: heartbeatAt
    })
    expect(detailWindow?.show).toHaveBeenCalledTimes(1)
    expect(detailWindow?.focus).toHaveBeenCalledTimes(1)
    expect(service.listPopouts().find(popout => popout.windowId === detailPopout.windowId)?.bridgeState).toBe('connected')
    const duplicate = await service.createPopout({
      surface: 'process-detail',
      targetId: 'pid:4321',
      target: detailTarget,
      mode: 'browserwindow',
      route: '/panel/process-detail',
      title: 'DevHub process-detail duplicate'
    })
    expect(duplicate.windowId).toBe(detailPopout.windowId)

    service.pinPopout({ windowId: detailPopout.windowId, pinned: false })
    expect(service.listPopouts().find(popout => popout.windowId === detailPopout.windowId)).toMatchObject({
      pinned: false,
      alwaysOnTop: false
    })
    expect(detailWindow?.setAlwaysOnTop).toHaveBeenLastCalledWith(false)

    // A different target opens a distinct detail popout.
    const otherProcessTarget = testProcessTarget(9999)
    const otherTarget = await service.createPopout({
      surface: 'process-detail',
      targetId: 'pid:9999',
      target: otherProcessTarget,
      mode: 'browserwindow',
      route: '/panel/process-detail',
      title: 'DevHub process-detail other'
    })
    expect(otherTarget.windowId).not.toBe(detailPopout.windowId)
    service.handlePopoutBridgeMessage({
      windowId: otherTarget.windowId,
      type: 'heartbeat',
      at: heartbeatAt + 1
    })

    const settings = {
      ...DEFAULT_SETTINGS,
      appearance: { ...DEFAULT_SETTINGS.appearance, theme: 'cyberpunk' }
    } satisfies typeof DEFAULT_SETTINGS
    const result = service.broadcastPopoutThemeSettings(settings, { now: 7_777 })
    expect(result.sentWindowIds).toContain(detailPopout.windowId)
    expect(result.sentWindowIds).toContain(otherTarget.windowId)
    expect(detailWindow?.webContents.send).toHaveBeenCalledWith('popout:bridge-message', expect.objectContaining({
      type: 'sync',
      key: 'theme-settings'
    }))
  }, 10_000)

  it('never exposes a blank panel popout and closes it when the renderer misses the ready heartbeat', async () => {
    vi.useFakeTimers()
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const service = createRuntimeService(() => null, runtime as never)
      const serviceInternals = service as unknown as {
        store: { set: (key: string, value: unknown) => void }
        popoutWindows: Map<string, {
          show: ReturnType<typeof vi.fn>
          focus: ReturnType<typeof vi.fn>
          isDestroyed: () => boolean
        }>
      }
      serviceInternals.store.set('popouts', [])
      const processTarget = testProcessTarget(4301)
      const opened = await service.createPopout({
        surface: 'process-detail',
        targetId: 'pid:not-ready',
        target: processTarget,
        mode: 'browserwindow',
        route: '/panel/process-detail',
        title: 'DevHub process detail'
      })
      const popoutWindow = serviceInternals.popoutWindows.get(opened.windowId)

      expect(opened.bridgeState).toBe('pending')
      expect(popoutWindow?.show).not.toHaveBeenCalled()
      expect(popoutWindow?.focus).not.toHaveBeenCalled()

      await vi.advanceTimersByTimeAsync(10_000)

      expect(popoutWindow?.show).not.toHaveBeenCalled()
      expect(popoutWindow?.isDestroyed()).toBe(true)
      expect(service.listPopouts().find(popout => popout.windowId === opened.windowId)).toMatchObject({
        bridgeState: 'closed'
      })
      expect(() => service.handlePopoutBridgeMessage({
        windowId: opened.windowId,
        type: 'heartbeat',
        at: Date.now()
      })).toThrow('E_NOT_FOUND:popout window')
      expect(service.listPopouts().find(popout => popout.windowId === opened.windowId)).toMatchObject({
        bridgeState: 'closed'
      })
      expect(errorSpy).toHaveBeenCalledWith(
        '[popout] renderer readiness timed out',
        expect.objectContaining({ windowId: opened.windowId, surface: 'process-detail' })
      )
    } finally {
      errorSpy.mockRestore()
      vi.useRealTimers()
    }
  })

  it('shows a live panel popout on heartbeat and clears its readiness timeout', async () => {
    vi.useFakeTimers()
    try {
      const service = createRuntimeService(() => null, runtime as never)
      const serviceInternals = service as unknown as {
        store: { set: (key: string, value: unknown) => void }
        popoutWindows: Map<string, {
          show: ReturnType<typeof vi.fn>
          focus: ReturnType<typeof vi.fn>
          webContents: { id: number }
          isDestroyed: () => boolean
        }>
      }
      serviceInternals.store.set('popouts', [])
      const processTarget = testProcessTarget(4302)
      const opened = await service.createPopout({
        surface: 'process-detail',
        targetId: 'pid:ready',
        target: processTarget,
        mode: 'browserwindow',
        route: '/panel/process-detail',
        title: 'DevHub process detail'
      })
      const popoutWindow = serviceInternals.popoutWindows.get(opened.windowId)
      if (!popoutWindow) throw new Error('expected panel popout window')
      Object.defineProperty(popoutWindow.webContents, 'id', { value: 1701 })

      expect(service.isPopoutBridgeSender(opened.windowId, 1701)).toBe(true)
      expect(service.isPopoutBridgeSender(opened.windowId, 1702)).toBe(false)
      expect(service.handlePopoutBridgeMessage({
        windowId: opened.windowId,
        type: 'heartbeat',
        at: Date.now()
      })).toMatchObject({ success: true, bridgeState: 'connected' })
      expect(popoutWindow.show).toHaveBeenCalledTimes(1)
      expect(popoutWindow.focus).toHaveBeenCalledTimes(1)

      await vi.advanceTimersByTimeAsync(10_000)

      expect(popoutWindow.isDestroyed()).toBe(false)
      expect(service.listPopouts().find(popout => popout.windowId === opened.windowId)).toMatchObject({
        bridgeState: 'connected'
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('authorizes only the main renderer, exact owner, or explicit popout manager for mutations', async () => {
    const mainWindow = {
      isDestroyed: () => false,
      webContents: { id: 1700, send: vi.fn() },
      show: vi.fn(),
      focus: vi.fn()
    }
    const service = createRuntimeService(() => mainWindow as never, runtime as never)
    const serviceInternals = service as unknown as {
      store: { set: (key: string, value: unknown) => void }
      popoutWindows: Map<string, { webContents: { id: number } }>
    }
    serviceInternals.store.set('popouts', [])
    const owned = await service.createPopout({
      surface: 'port',
      targetId: 'port:6110',
      target: testPortTarget(6110),
      mode: 'browserwindow',
      route: '/monitor?port=6110',
      title: 'Port 6110'
    })
    const sibling = await service.createPopout({
      surface: 'port',
      targetId: 'port:6111',
      target: testPortTarget(6111),
      mode: 'browserwindow',
      route: '/monitor?port=6111',
      title: 'Port 6111'
    })
    const manager = await service.createPopout({
      surface: 'r8-ops',
      targetId: 'r8-panel-r8-ops',
      target: { kind: 'singleton', surface: 'r8-ops' },
      mode: 'browserwindow',
      route: '/panel/r8-ops',
      title: 'R8 Ops'
    })
    Object.defineProperty(serviceInternals.popoutWindows.get(owned.windowId)?.webContents ?? {}, 'id', { value: 1701 })
    Object.defineProperty(serviceInternals.popoutWindows.get(sibling.windowId)?.webContents ?? {}, 'id', { value: 1702 })
    Object.defineProperty(serviceInternals.popoutWindows.get(manager.windowId)?.webContents ?? {}, 'id', { value: 1703 })

    expect(service.isTrustedRendererSender(1700)).toBe(true)
    expect(service.isTrustedRendererSender(1701)).toBe(true)
    expect(service.isTrustedRendererSender(1799)).toBe(false)
    expect(service.isPopoutMutationSender(owned.windowId, 1700)).toBe(true)
    expect(service.isPopoutMutationSender(owned.windowId, 1701)).toBe(true)
    expect(service.isPopoutMutationSender(owned.windowId, 1702)).toBe(false)
    expect(service.isPopoutMutationSender(owned.windowId, 1703)).toBe(true)
    expect(service.isPopoutMutationSender(owned.windowId, 1799)).toBe(false)

    service.dispose()
  })

  it('grants the canonical whole Window renderer inventory resolution while exact actions stay sender-bound', async () => {
    const mainWindow = { isDestroyed: () => false, webContents: { id: 77_120, send: vi.fn() } }
    const service = createRuntimeService(() => mainWindow as never, runtime as never)
    const serviceInternals = service as unknown as {
      popoutWindows: Map<string, { webContents: { id: number } }>
    }
    const wholeWindow = await service.createPopout({
      surface: 'window',
      targetId: 'r8-panel-window',
      target: { kind: 'singleton', surface: 'window' },
      mode: 'browserwindow',
      route: '/panel/window',
      title: 'Window'
    })
    Object.defineProperty(serviceInternals.popoutWindows.get(wholeWindow.windowId)?.webContents ?? {}, 'id', { value: 17_120 })
    const selectedTarget = {
      kind: 'window' as const,
      hwnd: 9001,
      ownerPid: 4242,
      ownerProcessStartedAt: 1_000
    }

    expect(service.isWindowInventorySender(17_120)).toBe(true)
    expect(service.isWindowDetailSender(17_120, selectedTarget)).toBe(true)
    expect(service.isWindowInventorySender(17_121)).toBe(false)
    expect(service.isWindowDetailSender(17_121, selectedTarget)).toBe(false)
  })

  it('authorizes exact port operations for only main, live port-full, or the matching exact detail sender', async () => {
    const mainWindow = { isDestroyed: () => false, webContents: { id: 77_125, send: vi.fn() } }
    const service = createRuntimeService(() => mainWindow as never, runtime as never)
    const serviceInternals = service as unknown as {
      popoutWindows: Map<string, { webContents: { id: number } }>
    }
    const wholePort = await service.createPopout({
      surface: 'port-full',
      targetId: 'r8-panel-port-full',
      target: { kind: 'singleton', surface: 'port-full' },
      mode: 'browserwindow',
      route: '/panel/port-full',
      title: 'Port'
    })
    const recalledWholePort = await service.createPopout({
      surface: 'port-full',
      targetId: 'r8-panel-port-full',
      target: { kind: 'singleton', surface: 'port-full' },
      mode: 'browserwindow',
      route: '/panel/port-full',
      title: 'Port duplicate'
    })
    expect(recalledWholePort.windowId).toBe(wholePort.windowId)
    expect(service.listPopouts().filter(popout => (
      popout.surface === 'port-full' && popout.bridgeState !== 'closed'
    ))).toHaveLength(1)
    expect(JSON.stringify(wholePort)).not.toContain('6110')
    const exactTarget = testPortTarget(6110)
    const exactDetail = await service.createPopout({
      surface: 'port-detail',
      targetId: 'port:6110',
      target: exactTarget,
      mode: 'browserwindow',
      route: '/panel/port-detail',
      title: 'Port detail'
    })
    const siblingTarget = testPortTarget(6111)
    const siblingDetail = await service.createPopout({
      surface: 'port-detail',
      targetId: 'port:6111',
      target: siblingTarget,
      mode: 'browserwindow',
      route: '/panel/port-detail',
      title: 'Sibling port detail'
    })
    Object.defineProperty(serviceInternals.popoutWindows.get(wholePort.windowId)?.webContents ?? {}, 'id', { value: 17_125 })
    Object.defineProperty(serviceInternals.popoutWindows.get(exactDetail.windowId)?.webContents ?? {}, 'id', { value: 17_126 })
    Object.defineProperty(serviceInternals.popoutWindows.get(siblingDetail.windowId)?.webContents ?? {}, 'id', { value: 17_127 })

    expect(service.isPortDetailSender(77_125, exactTarget)).toBe(true)
    expect(service.isPortFullSender(17_125)).toBe(true)
    expect(service.isPortDetailSender(17_125, exactTarget)).toBe(true)
    expect(service.isPortDetailSender(17_126, exactTarget)).toBe(true)
    expect(service.isPortDetailSender(17_127, exactTarget)).toBe(false)
    expect(service.isPortDetailSender(17_128, exactTarget)).toBe(false)
    expect(service.isPortFullSender(17_128)).toBe(false)

    await service.closePopout({ windowId: wholePort.windowId })
    expect(service.isPortFullSender(17_125)).toBe(false)
    expect(service.isPortDetailSender(17_125, exactTarget)).toBe(false)
    service.dispose()
  })

  it('authorizes process termination only for main, whole Process, or the matching process detail sender', async () => {
    const mainWindow = { isDestroyed: () => false, webContents: { id: 77_130, send: vi.fn() } }
    const service = createRuntimeService(() => mainWindow as never, runtime as never)
    const serviceInternals = service as unknown as {
      popoutWindows: Map<string, { webContents: { id: number } }>
    }
    const wholeProcess = await service.createPopout({
      surface: 'process',
      targetId: 'r8-panel-process',
      target: { kind: 'singleton', surface: 'process' },
      mode: 'browserwindow',
      route: '/panel/process',
      title: 'Process'
    })
    const exactTarget = testProcessTarget(4_242, 1_000)
    const processDetail = await service.createPopout({
      surface: 'process-detail',
      targetId: 'pid:4242',
      target: exactTarget,
      mode: 'browserwindow',
      route: '/panel/process-detail',
      title: 'Process detail'
    })
    Object.defineProperty(serviceInternals.popoutWindows.get(wholeProcess.windowId)?.webContents ?? {}, 'id', { value: 17_130 })
    Object.defineProperty(serviceInternals.popoutWindows.get(processDetail.windowId)?.webContents ?? {}, 'id', { value: 17_131 })

    expect(service.isProcessOperationSender(77_130, exactTarget)).toBe(true)
    expect(service.isProcessOperationSender(17_130, exactTarget)).toBe(true)
    expect(service.isProcessOperationSender(17_131, exactTarget)).toBe(true)
    expect(service.isProcessOperationSender(17_131, { ...exactTarget, processStartedAt: 1_001 })).toBe(false)
    expect(service.isProcessOperationSender(17_132, exactTarget)).toBe(false)
  })

  it('returns full popout context only to the BrowserWindow sender that owns it', async () => {
    const mainWindow = { isDestroyed: () => false, webContents: { id: 77_098, send: vi.fn() } }
    const service = createRuntimeService(() => mainWindow as never, runtime as never)
    const serviceInternals = service as unknown as {
      store: { set: (key: string, value: unknown) => void }
      popoutWindows: Map<string, { webContents: { id: number } }>
      runtimePopoutRecords: Map<string, unknown>
    }
    serviceInternals.store.set('popouts', [])
    const target = testPortTarget(6099, 2099)
    const source = await service.createPopout({
      surface: 'port',
      targetId: 'port:6099:pid:2099',
      target,
      mode: 'browserwindow',
      route: '/monitor?port=6099',
      title: 'Port 6099'
    })
    const siblingPortTarget = testPortTarget(6097, 2097)
    await service.createPopout({
      surface: 'port',
      targetId: 'port:6097:pid:2097',
      target: siblingPortTarget,
      mode: 'browserwindow',
      route: '/monitor?port=6097',
      title: 'Port 6097'
    })
    const sibling = await service.createPopout({
      surface: 'drawer',
      targetId: 'contentId:terminal',
      target: { kind: 'drawer', contentId: 'terminal' },
      mode: 'browserwindow',
      route: '/panel/drawer',
      title: 'Drawer terminal',
      handoffState: {
        schemaVersion: 1,
        kind: 'drawer',
        state: {
          slot: 'bottom',
          open: true,
          pinned: false,
          contentId: 'terminal',
          scope: 'global',
          updatedAt: 1
        },
        terminalSelection: {
          kind: 'managed-shell',
          managedSessionId: null,
          cwd: 'D:/sibling-sensitive-project',
          cwdSource: 'explicit',
          shell: 'cmd',
          view: 'terminal'
        }
      }
    })
    const owner = serviceInternals.popoutWindows.get(source.windowId)?.webContents
    if (!owner) throw new Error('expected popout owner webContents')
    Object.defineProperty(owner, 'id', { value: 77_099 })

    expect(service.getPopoutSelfContext(77_099)).toMatchObject({
      windowId: source.windowId,
      target
    })
    expect(service.listPopoutsForSender(77_098).find(record => record.windowId === sibling.windowId)).toMatchObject({
      handoffState: expect.objectContaining({
        terminalSelection: expect.objectContaining({ cwd: 'D:/sibling-sensitive-project' })
      })
    })
    const ownerVisibleRecords = service.listPopoutsForSender(77_099)
    expect(ownerVisibleRecords.find(record => record.windowId === source.windowId)).toMatchObject({ target })
    expect(ownerVisibleRecords.find(record => record.windowId === sibling.windowId)).not.toHaveProperty('handoffState')
    expect(JSON.stringify(ownerVisibleRecords)).not.toContain('D:/sibling-sensitive-project')
    const duplicateFromSibling = await service.createPopout({
      surface: 'drawer',
      targetId: 'contentId:terminal',
      target: { kind: 'drawer', contentId: 'terminal' },
      mode: 'browserwindow',
      route: '/panel/drawer'
    }, 77_099, true)
    expect(duplicateFromSibling.createDisposition).toBe('reused')
    expect(duplicateFromSibling).not.toHaveProperty('handoffState')
    expect(JSON.stringify(duplicateFromSibling)).not.toContain('D:/sibling-sensitive-project')
    expect(service.listPortPopoutsForSender(77_098).popouts).toHaveLength(2)
    const ownerVisiblePorts = service.listPortPopoutsForSender(77_099).popouts
    expect(ownerVisiblePorts).toHaveLength(1)
    expect(ownerVisiblePorts[0]).toMatchObject({ popoutId: source.windowId, port: 6099, pid: 2099 })
    expect(JSON.stringify(ownerVisiblePorts)).not.toContain('6097')
    expect(JSON.stringify(ownerVisiblePorts)).not.toContain('2097')
    expect(() => service.getPopoutSelfContext(77_100)).toThrow('E_FORBIDDEN:popout self context sender')
    expect(() => service.listPopoutsForSender(77_100)).toThrow('E_FORBIDDEN:popout self context sender')
    expect(() => service.listPortPopoutsForSender(77_100)).toThrow('E_FORBIDDEN:popout self context sender')
    serviceInternals.runtimePopoutRecords.clear()
    expect(() => service.getPopoutSelfContext(77_099)).toThrow('E_FORBIDDEN:popout self context sender')
  })

  it('keeps exact port identity and terminal cwd in current-generation memory only', async () => {
    const service = createRuntimeService(() => null, runtime as never)
    const serviceInternals = service as unknown as {
      store: { get: (key: string, fallback: unknown) => unknown; set: (key: string, value: unknown) => void }
      popoutWindows: Map<string, {
        loadFile: ReturnType<typeof vi.fn>
        loadURL: ReturnType<typeof vi.fn>
      }>
    }
    serviceInternals.store.set('popouts', [])
    const portTarget = testPortTarget(6098, 2098)
    const port = await service.createPopout({
      surface: 'port',
      targetId: 'port:6098:pid:2098',
      target: portTarget,
      mode: 'browserwindow',
      route: '/monitor?port=6098',
      title: 'Port 6098 PID 2098'
    })
    const drawer = await service.createPopout({
      surface: 'drawer',
      targetId: 'contentId:terminal',
      target: { kind: 'drawer', contentId: 'terminal' },
      mode: 'browserwindow',
      route: '/panel/drawer',
      title: 'Drawer terminal',
      handoffState: {
        schemaVersion: 1,
        kind: 'drawer',
        state: {
          slot: 'bottom',
          open: true,
          pinned: false,
          contentId: 'terminal',
          scope: 'global',
          updatedAt: 1
        },
        terminalSelection: {
          kind: 'managed-shell',
          managedSessionId: '11111111-1111-4111-8111-111111111111',
          cwd: 'D:/sensitive-project',
          cwdSource: 'project',
          shell: 'pwsh',
          view: 'terminal'
        }
      }
    })
    service.pinPopout({ windowId: port.windowId, pinned: true })
    service.pinPopout({ windowId: drawer.windowId, pinned: true })

    expect(service.listPopouts().find(item => item.windowId === port.windowId)).toMatchObject({ target: portTarget })
    expect(service.listPopouts().find(item => item.windowId === drawer.windowId)).toMatchObject({
      handoffState: expect.objectContaining({ terminalSelection: expect.objectContaining({ cwd: 'D:/sensitive-project' }) })
    })
    const persisted = serviceInternals.store.get('popouts', []) as Array<Record<string, unknown>>
    const persistedPort = persisted.find(item => item.windowId === port.windowId)
    const persistedDrawer = persisted.find(item => item.windowId === drawer.windowId)
    expect(persistedPort).toMatchObject({
      targetId: `runtime:${port.windowId}`,
      targetState: 'unresolved',
      title: 'DevHub port'
    })
    expect(persistedPort).not.toHaveProperty('target')
    expect(persistedPort).not.toHaveProperty('handoffState')
    expect(persistedDrawer).not.toHaveProperty('handoffState')
    expect(JSON.stringify(persisted)).not.toContain('127.0.0.1')
    expect(JSON.stringify(persisted)).not.toContain('D:/sensitive-project')
    const portWindow = serviceInternals.popoutWindows.get(port.windowId)
    const query = portWindow?.loadFile.mock.calls.at(-1)?.[1]?.query
      ?? Object.fromEntries(new URL(String(portWindow?.loadURL.mock.calls.at(-1)?.[0] ?? '')).searchParams.entries())
    expect(query).toMatchObject({ r8Popout: port.windowId, surface: 'port', r8PanelPopout: 'port-detail' })
    expect(query).not.toHaveProperty('target')
    expect(query).not.toHaveProperty('r8PopoutTarget')
    expect(query).not.toHaveProperty('r8PopoutHandoffState')

    const legacyFullRecords = service.listPopouts().filter(item => (
      item.windowId === port.windowId || item.windowId === drawer.windowId
    ))
    serviceInternals.store.set('popouts', legacyFullRecords)
    const relaunched = createRuntimeService(() => null, runtime as never)
    const relaunchedStore = relaunched as unknown as {
      store: { get: (key: string, fallback: unknown) => unknown }
    }
    const sanitizedOnStartup = relaunchedStore.store.get('popouts', []) as Array<Record<string, unknown>>
    expect(sanitizedOnStartup.find(item => item.windowId === port.windowId)).not.toHaveProperty('target')
    expect(sanitizedOnStartup.find(item => item.windowId === drawer.windowId)).not.toHaveProperty('handoffState')
    expect(JSON.stringify(sanitizedOnStartup)).not.toContain('127.0.0.1')
    expect(JSON.stringify(sanitizedOnStartup)).not.toContain('D:/sensitive-project')
    expect(relaunched.listPopouts().find(item => item.windowId === port.windowId)).toMatchObject({
      targetId: `runtime:${port.windowId}`,
      targetState: 'unresolved'
    })
    expect(relaunched.listPopouts().find(item => item.windowId === port.windowId)).not.toHaveProperty('target')
    expect(relaunched.listPopouts().find(item => item.windowId === drawer.windowId)).not.toHaveProperty('handoffState')
    expect(relaunched.listPopouts().find(item => item.windowId === drawer.windowId)).toMatchObject({
      targetState: 'unresolved'
    })
    await expect(relaunched.restorePinnedPopouts({ now: 10_000 })).resolves.toMatchObject({
      restoredWindowIds: [],
      skipped: expect.arrayContaining([
        { windowId: port.windowId, reason: 'unresolved-runtime-context' },
        { windowId: drawer.windowId, reason: 'unresolved-runtime-context' }
      ])
    })
  })

  it('keeps a transactional destination pending until its exact hydrate-and-paint acknowledgement', async () => {
    const service = createRuntimeService(() => null, runtime as never)
    const serviceInternals = service as unknown as {
      store: { set: (key: string, value: unknown) => void }
      popoutWindows: Map<string, {
        options: { frame?: boolean; autoHideMenuBar?: boolean; webPreferences?: Record<string, unknown> }
        loadFile: ReturnType<typeof vi.fn>
        loadURL: ReturnType<typeof vi.fn>
        show: ReturnType<typeof vi.fn>
        focus: ReturnType<typeof vi.fn>
        webContents: { id: number }
      }>
    }
    serviceInternals.store.set('popouts', [])
    const target = testPortTarget(6101, 2101)
    let settled = false
    const createPromise = service.createPopout({
      surface: 'port-detail',
      targetId: 'port:6101:pid:2101',
      target,
      mode: 'browserwindow',
      route: '/panel/port-detail',
      title: 'Port 6101',
      awaitContentReady: true
    }).then(record => {
      settled = true
      return record
    })
    const pending = service.listPopouts().find(popout => popout.surface === 'port-detail' && popout.targetId === 'port:6101:pid:2101')
    if (!pending) throw new Error('expected pending content-ready popout')
    const popoutWindow = serviceInternals.popoutWindows.get(pending.windowId)
    if (!popoutWindow) throw new Error('expected pending content-ready window')
    const message = popoutContentReadyMessage(pending.windowId, popoutWindow)

    expect(pending.pinned).toBe(false)
    expect(popoutWindow.options).toMatchObject({
      frame: false,
      autoHideMenuBar: true,
      webPreferences: {
        preload: expect.stringMatching(/[\\/]preload[\\/]index\.cjs$/)
      }
    })
    expect(popoutWindow.options.webPreferences).not.toHaveProperty('images')
    expect(popoutWindow.options.webPreferences).not.toHaveProperty('webgl')
    expect(popoutWindow.loadFile).toHaveBeenCalledWith(
      expect.stringMatching(/[\\/]renderer[\\/]index\.html$/),
      expect.objectContaining({
        query: expect.objectContaining({
          surface: 'port-detail',
          r8PanelPopout: 'port-detail',
          r8PopoutAlwaysOnTop: 'true'
        })
      })
    )
    const destinationQuery = popoutWindow.loadFile.mock.calls.at(-1)?.[1]?.query
      ?? Object.fromEntries(new URL(String(popoutWindow.loadURL.mock.calls.at(-1)?.[0] ?? '')).searchParams.entries())
    expect(destinationQuery).not.toHaveProperty('target')
    expect(destinationQuery).not.toHaveProperty('r8PopoutTarget')
    expect(destinationQuery).not.toHaveProperty('r8PopoutHandoffState')
    expect(popoutWindow.show).not.toHaveBeenCalled()
    expect(service.handlePopoutBridgeMessage({ windowId: pending.windowId, type: 'heartbeat', at: 1_000 })).toMatchObject({
      success: true,
      bridgeState: 'pending'
    })
    await Promise.resolve()
    expect(settled).toBe(false)

    expect(() => service.handlePopoutBridgeMessage(message, popoutWindow.webContents.id + 1))
      .toThrow('E_FORBIDDEN:popout content-ready sender')
    expect(() => service.handlePopoutBridgeMessage({
      ...message,
      nonce: '33333333-3333-4333-8333-333333333333'
    }, popoutWindow.webContents.id)).toThrow('E_FORBIDDEN:popout content-ready nonce')
    expect(settled).toBe(false)

    expect(service.handlePopoutBridgeMessage(message, popoutWindow.webContents.id)).toMatchObject({
      success: true,
      type: 'content-ready',
      bridgeState: 'connected'
    })
    await expect(createPromise).resolves.toMatchObject({ windowId: pending.windowId, bridgeState: 'connected' })
    expect(popoutWindow.show).toHaveBeenCalledTimes(1)
    expect(popoutWindow.focus).toHaveBeenCalledTimes(1)
    expect(service.handlePopoutBridgeMessage(message, popoutWindow.webContents.id)).toMatchObject({
      success: true,
      duplicate: true
    })
    expect(() => service.handlePopoutBridgeMessage({
      ...message,
      transactionId: '44444444-4444-4444-8444-444444444444'
    }, popoutWindow.webContents.id)).toThrow('E_STALE:popout content-ready transaction')
    expect(() => service.handlePopoutBridgeMessage({
      ...message,
      nonce: '55555555-5555-4555-8555-555555555555'
    }, popoutWindow.webContents.id)).toThrow('E_FORBIDDEN:popout content-ready nonce')
    expect(() => service.handlePopoutBridgeMessage({
      ...message,
      handoffHash: 'b'.repeat(64)
    }, popoutWindow.webContents.id)).toThrow('E_STALE:popout content-ready handoff')
  })

  it('closes a stale transactional destination without committing a reused process generation', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const service = createRuntimeService(() => null, runtime as never)
      const serviceInternals = service as unknown as {
        store: { set: (key: string, value: unknown) => void }
        popoutWindows: Map<string, {
          loadFile: ReturnType<typeof vi.fn>
          loadURL: ReturnType<typeof vi.fn>
          webContents: { id: number }
          isDestroyed: () => boolean
        }>
      }
      serviceInternals.store.set('popouts', [])
      const target = testProcessTarget(6102, 10_000)
      const createPromise = service.createPopout({
        surface: 'process-detail',
        targetId: 'pid:6102',
        target,
        mode: 'browserwindow',
        route: '/panel/process-detail',
        title: 'Process 6102',
        awaitContentReady: true
      })
      const pending = service.listPopouts().find(popout => popout.targetId === 'pid:6102')
      if (!pending) throw new Error('expected pending process popout')
      const popoutWindow = serviceInternals.popoutWindows.get(pending.windowId)
      if (!popoutWindow) throw new Error('expected pending process window')
      const message = popoutContentReadyMessage(pending.windowId, popoutWindow)
      testProcessGenerations.set(6102, 20_000)

      expect(() => service.handlePopoutBridgeMessage(message, popoutWindow.webContents.id)).toThrow('E_STALE')
      await expect(createPromise).rejects.toThrow('E_STALE')
      expect(popoutWindow.isDestroyed()).toBe(true)
      expect(service.listPopouts().find(popout => popout.windowId === pending.windowId)).toMatchObject({
        bridgeState: 'closed'
      })
    } finally {
      errorSpy.mockRestore()
    }
  })

  it('keeps an open drawer usable until its independent destination acknowledges hydrated content', async () => {
    vi.useFakeTimers()
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const service = createRuntimeService(() => null, runtime as never)
      const serviceInternals = service as unknown as {
        store: { set: (key: string, value: unknown) => void }
        popoutWindows: Map<string, {
          loadFile: ReturnType<typeof vi.fn>
          loadURL: ReturnType<typeof vi.fn>
          webContents: { id: number }
        }>
      }
      serviceInternals.store.set('popouts', [])
      const portDetailTarget = testPortTarget(6106, 2106)
      service.setDrawerState({
        slot: 'right',
        open: true,
        contentId: 'monitor.port-detail',
        size: 480,
        pinned: true
      })

      const timedOutMorph = service.morphDrawerToPopout({
        slot: 'right',
        contentId: 'monitor.port-detail',
        portDetailTarget,
        portSelectionRevision: 7
      })
      const timeoutExpectation = expect(timedOutMorph)
        .rejects.toThrow('E_TIMEOUT:popout content-ready transaction')
      await vi.advanceTimersByTimeAsync(10_000)
      await timeoutExpectation
      expect(service.getDrawerState().find(drawer => drawer.slot === 'right')).toMatchObject({
        open: true,
        contentId: 'monitor.port-detail',
        size: 480,
        pinned: true
      })

      const morph = service.morphDrawerToPopout({
        slot: 'right',
        contentId: 'monitor.port-detail',
        portDetailTarget,
        portSelectionRevision: 7
      })
      const destination = service.listPopouts().find(popout => (
        popout.surface === 'drawer'
        && popout.targetId === 'contentId:monitor.port-detail'
        && popout.bridgeState === 'pending'
      ))
      if (!destination) throw new Error('expected replacement drawer destination')
      const popoutWindow = serviceInternals.popoutWindows.get(destination.windowId)
      if (!popoutWindow) throw new Error('expected replacement drawer window')
      const query = popoutWindow.loadFile.mock.calls.at(-1)?.[1]?.query
        ?? Object.fromEntries(new URL(String(popoutWindow.loadURL.mock.calls.at(-1)?.[0] ?? '')).searchParams.entries())
      expect(query).not.toHaveProperty('r8PopoutTarget')
      expect(query).not.toHaveProperty('r8PopoutHandoffState')
      expect(destination.handoffState).toMatchObject({
        kind: 'drawer',
        portDetailTarget,
        portSelectionRevision: 7
      })
      service.handlePopoutBridgeMessage(
        popoutContentReadyMessage(destination.windowId, popoutWindow),
        popoutWindow.webContents.id
      )

      await expect(morph).resolves.toEqual({ popoutId: destination.windowId })
      expect(service.getDrawerState().find(drawer => drawer.slot === 'right')).toMatchObject({
        open: false,
        contentId: 'monitor.port-detail',
        size: 480,
        pinned: true
      })
    } finally {
      errorSpy.mockRestore()
      vi.useRealTimers()
    }
  })

  it('keeps a reopened drawer live when an existing independent window has different handoff state', async () => {
    const service = createRuntimeService(() => null, runtime as never)
    const serviceInternals = service as unknown as {
      store: { set: (key: string, value: unknown) => void }
      popoutWindows: Map<string, {
        loadFile: ReturnType<typeof vi.fn>
        loadURL: ReturnType<typeof vi.fn>
        webContents: { id: number }
      }>
    }
    serviceInternals.store.set('popouts', [])
    service.setDrawerState({
      slot: 'right',
      open: true,
      contentId: 'monitor.port-detail',
      size: 480,
      pinned: true
    })

    const firstMorph = service.morphDrawerToPopout({ slot: 'right' })
    const destination = service.listPopouts().find(popout => popout.surface === 'drawer')
    if (!destination) throw new Error('expected drawer destination')
    const popoutWindow = serviceInternals.popoutWindows.get(destination.windowId)
    if (!popoutWindow) throw new Error('expected drawer destination window')
    service.handlePopoutBridgeMessage(
      popoutContentReadyMessage(destination.windowId, popoutWindow),
      popoutWindow.webContents.id
    )
    await firstMorph

    service.setDrawerState({
      slot: 'right',
      open: true,
      contentId: 'monitor.port-detail',
      size: 640,
      pinned: false
    })
    await expect(service.morphDrawerToPopout({ slot: 'right' }))
      .rejects.toThrow('E_CONFLICT:existing popout has different handoff state')

    expect(service.getDrawerState().find(drawer => drawer.slot === 'right')).toMatchObject({
      open: true,
      contentId: 'monitor.port-detail',
      size: 640,
      pinned: false
    })
    expect(service.listPopouts().filter(popout => popout.surface === 'drawer' && popout.bridgeState !== 'closed')).toHaveLength(1)
  })

  it.each([
    {
      name: 'missing canonical drawer handoff',
      requestedSlot: 'right' as const,
      handoff: null,
      expectedError: 'E_VALIDATION:drawer popout is missing canonical handoff state'
    },
    {
      name: 'a slot other than the stored original slot',
      requestedSlot: 'bottom' as const,
      handoff: 'matching' as const,
      expectedError: 'E_VALIDATION:drawer slot does not match original handoff slot'
    },
    {
      name: 'a target that disagrees with the stored drawer content',
      requestedSlot: 'right' as const,
      handoff: 'mismatched-content' as const,
      expectedError: 'E_VALIDATION:drawer target does not match canonical handoff content'
    }
  ])('rejects $name before changing either side of the handoff', async ({ requestedSlot, handoff, expectedError }) => {
    const service = createRuntimeService(() => null, runtime as never)
    ;(service as unknown as { store: { set: (key: string, value: unknown) => void } }).store.set('popouts', [])
    const original = service.setDrawerState({
      slot: 'right',
      open: true,
      contentId: 'monitor.port-detail',
      size: 480,
      pinned: true
    })
    service.setDrawerState({ ...original, open: false })
    const source = await service.createPopout({
      surface: 'drawer',
      targetId: 'contentId:monitor.port-detail',
      target: { kind: 'drawer', contentId: 'monitor.port-detail' },
      mode: 'browserwindow',
      route: '/panel/drawer',
      title: 'Drawer monitor.port-detail',
      ...(handoff ? {
        handoffState: {
          schemaVersion: 1,
          kind: 'drawer',
          state: {
            ...original,
            contentId: handoff === 'mismatched-content' ? 'settings' : original.contentId
          }
        }
      } : {})
    })
    const drawersBefore = service.getDrawerState()
    const sourceBefore = service.listPopouts().find(popout => popout.windowId === source.windowId)

    await expect(service.morphPopoutToDrawer({ popoutId: source.windowId, slot: requestedSlot }))
      .rejects.toThrow(expectedError)

    expect(service.getDrawerState()).toEqual(drawersBefore)
    expect(service.listPopouts().find(popout => popout.windowId === source.windowId)).toEqual(sourceBefore)
  })

  it('preserves concurrent drawer edits and closes only the newly hydrated stale destination', async () => {
    const service = createRuntimeService(() => null, runtime as never)
    const serviceInternals = service as unknown as {
      store: { set: (key: string, value: unknown) => void }
      popoutWindows: Map<string, {
        loadFile: ReturnType<typeof vi.fn>
        loadURL: ReturnType<typeof vi.fn>
        webContents: { id: number }
      }>
    }
    serviceInternals.store.set('popouts', [])
    service.setDrawerState({
      slot: 'right',
      open: true,
      contentId: 'monitor.port-detail',
      size: 480,
      pinned: true
    })

    const morph = service.morphDrawerToPopout({ slot: 'right' })
    const destination = service.listPopouts().find(popout => popout.surface === 'drawer')
    if (!destination) throw new Error('expected drawer destination')
    const popoutWindow = serviceInternals.popoutWindows.get(destination.windowId)
    if (!popoutWindow) throw new Error('expected drawer destination window')

    service.setDrawerState({
      slot: 'right',
      open: true,
      contentId: 'monitor.port-detail',
      size: 640,
      pinned: false
    })
    service.handlePopoutBridgeMessage(
      popoutContentReadyMessage(destination.windowId, popoutWindow),
      popoutWindow.webContents.id
    )

    await expect(morph).rejects.toThrow('E_STALE:drawer source changed during handoff')
    expect(service.getDrawerState().find(drawer => drawer.slot === 'right')).toMatchObject({
      open: true,
      contentId: 'monitor.port-detail',
      size: 640,
      pinned: false
    })
    expect(service.listPopouts().find(popout => popout.windowId === destination.windowId)).toMatchObject({
      bridgeState: 'closed'
    })
  })

  it.each(['ready', 'not-ready', 'occupied'] as const)(
    'returns a detached detail through the popout manager without displacing business content (%s)',
    async mode => {
      const send = vi.fn()
      const mainWindow = { isDestroyed: () => false, webContents: { id: 77_106, send } }
      const service = createRuntimeService(() => mode === 'not-ready' ? null : mainWindow as never, runtime as never)
      ;(service as unknown as { store: { set: (key: string, value: unknown) => void } }).store.set('popouts', [])
      const original = service.setDrawerState({
        slot: 'right', open: true, contentId: 'monitor.process-detail', size: 480, pinned: true
      })
      const source = await service.createPopout({
        surface: 'drawer',
        targetId: 'contentId:monitor.process-detail',
        target: { kind: 'drawer', contentId: 'monitor.process-detail' },
        mode: 'browserwindow',
        route: '/panel/drawer',
        title: 'Detached process detail',
        handoffState: { schemaVersion: 1, kind: 'drawer', state: original }
      })
      const previous = service.setDrawerState({
        slot: 'right',
        open: true,
        contentId: mode === 'occupied' ? 'settings' : 'popout.manager',
        size: 360,
        pinned: false
      })
      const sourceBefore = service.listPopouts().find(popout => popout.windowId === source.windowId)
      const morph = service.morphPopoutToDrawer({ popoutId: source.windowId, slot: 'right' })
      void morph.catch(() => undefined)
      if (mode === 'ready') {
        expect(service.listPopouts().find(popout => popout.windowId === source.windowId)?.bridgeState).not.toBe('closed')
        if (send.mock.calls.some(([channel, message]) => channel === 'popout:bridge-message' && message.type === 'handoff-prepare')) {
          service.handlePopoutBridgeMessage(
            mainRendererContentReadyMessage(source.windowId, send),
            mainWindow.webContents.id
          )
        }
        expect(await morph).toMatchObject({ drawerState: {
          slot: 'right', open: true, contentId: 'monitor.process-detail', size: 480, pinned: true
        } })
        expect(service.listPopouts().find(popout => popout.windowId === source.windowId)?.bridgeState).toBe('closed')
        expect(service.getDrawerState().find(drawer => drawer.slot === 'right')).toMatchObject({
          open: true, contentId: 'monitor.process-detail', size: 480, pinned: true
        })
      } else {
        await expect(morph).rejects.toThrow(mode === 'not-ready'
          ? 'E_NOT_READY:main renderer unavailable'
          : 'E_CONFLICT:drawer slot already contains different content')
        expect(service.getDrawerState().find(drawer => drawer.slot === 'right')).toMatchObject({
          open: previous.open, contentId: previous.contentId, size: previous.size, pinned: previous.pinned
        })
        expect(service.listPopouts().find(popout => popout.windowId === source.windowId)).toEqual(sourceBefore)
      }
    }
  )

  it.each(['process', 'window'] as const)('exact drawer detail handoff preserves %s identity and sender ownership through detach and return', async kind => {
    const send = vi.fn()
    const mainWindow = { isDestroyed: () => false, webContents: { id: 77_206, send } }
    const processTarget = testProcessTarget(12_345, 12_000)
    const windowTarget = { kind: 'window' as const, hwnd: 65_432, ownerPid: processTarget.pid,
      ownerProcessStartedAt: processTarget.processStartedAt, fingerprintHash: 'verified-fingerprint', windowLeaseId: 3 }
    const target = kind === 'process' ? processTarget : windowTarget
    const service = createRuntimeService(() => mainWindow as never, { ...runtime, windowManager: {
      getCachedWindows: () => [{ hwnd: windowTarget.hwnd, pid: windowTarget.ownerPid, windowLeaseId: windowTarget.windowLeaseId }],
      getWindowFingerprintHash: () => windowTarget.fingerprintHash
    } } as never)
    const internals = service as unknown as { store: { set: (key: string, value: unknown) => void }; popoutWindows: Map<string, { loadFile: ReturnType<typeof vi.fn>; loadURL: ReturnType<typeof vi.fn>; webContents: { id: number } }> }
    internals.store.set('popouts', [])
    const contentId = `monitor.${kind}-detail`
    service.setDrawerState({ slot: 'right', open: true, contentId, size: 480, pinned: true })
    const morph = service.morphDrawerToPopout({ slot: 'right', contentId, detailSelection: { target, selectionRevision: 10 } })
    const destination = service.listPopouts().find(popout => popout.surface === 'drawer')!
    const popup = internals.popoutWindows.get(destination.windowId)!
    expect(destination.handoffState).toMatchObject({ detailSelection: { target, selectionRevision: 10 } })
    expect(service.getDrawerState().find(state => state.slot === 'right')?.open).toBe(true)
    service.handlePopoutBridgeMessage(popoutContentReadyMessage(destination.windowId, popup), popup.webContents.id)
    await morph
    if (kind === 'process') {
      expect(service.isProcessOperationSender(popup.webContents.id, processTarget)).toBe(true)
      expect(service.isProcessOperationSender(popup.webContents.id, { ...processTarget, processStartedAt: 12_001 })).toBe(false)
      expect(service.isProcessOperationSender(99_999, processTarget)).toBe(false)
    } else {
      expect(service.isWindowDetailSender(popup.webContents.id, windowTarget)).toBe(true)
      expect(service.isWindowDetailSender(popup.webContents.id, { ...windowTarget, windowLeaseId: 4 })).toBe(false)
      expect(service.isWindowDetailSender(99_999, windowTarget)).toBe(false)
      expect(service.isWindowInventorySender(popup.webContents.id)).toBe(false)
    }
    const returning = service.morphPopoutToDrawer({ popoutId: destination.windowId, slot: 'right' })
    const prepare = send.mock.calls.find(([channel, message]) => channel === 'popout:bridge-message' && message.type === 'handoff-prepare')![1]
    expect(prepare.handoffState.detailSelection).toEqual({ target, selectionRevision: 10 })
    expect(service.listPopouts().find(popout => popout.windowId === destination.windowId)?.bridgeState).not.toBe('closed')
    service.handlePopoutBridgeMessage(mainRendererContentReadyMessage(destination.windowId, send), mainWindow.webContents.id)
    await returning
    expect(service.listPopouts().find(popout => popout.windowId === destination.windowId)?.bridgeState).toBe('closed')
    expect(service.getDrawerState().find(state => state.slot === 'right')).toMatchObject({ contentId, open: true, pinned: true, size: 480 })
  })

  it('exact drawer detail handoff rejects a late process generation and leaves the source open', async () => {
    const target = testProcessTarget(12_345, 12_000)
    const service = createRuntimeService()
    const internals = service as unknown as { store: { set: (key: string, value: unknown) => void }; popoutWindows: Map<string, { loadFile: ReturnType<typeof vi.fn>; loadURL: ReturnType<typeof vi.fn>; webContents: { id: number } }> }
    internals.store.set('popouts', [])
    service.setDrawerState({ slot: 'right', open: true, contentId: 'monitor.process-detail', size: 480 })
    const morph = service.morphDrawerToPopout({ slot: 'right', contentId: 'monitor.process-detail', detailSelection: { target, selectionRevision: 10 } })
    const rejection = expect(morph).rejects.toThrow('E_STALE:popout target process generation')
    const destination = service.listPopouts().find(popout => popout.surface === 'drawer')!
    const popup = internals.popoutWindows.get(destination.windowId)!
    testProcessGenerations.set(target.pid, 12_001)
    expect(() => service.handlePopoutBridgeMessage(popoutContentReadyMessage(destination.windowId, popup), popup.webContents.id)).toThrow('E_STALE')
    await rejection
    expect(service.getDrawerState().find(state => state.slot === 'right')?.open).toBe(true)
    expect(service.listPopouts().find(popout => popout.windowId === destination.windowId)?.bridgeState).toBe('closed')
  })

  it('exact drawer detail handoff rejects a changed Window lease before committing hydration', async () => {
    const processTarget = testProcessTarget(12_345, 12_000)
    const target = { kind: 'window' as const, hwnd: 65_432, ownerPid: processTarget.pid,
      ownerProcessStartedAt: processTarget.processStartedAt, fingerprintHash: 'verified-fingerprint', windowLeaseId: 3 }
    let windowLeaseId = 3
    const service = createRuntimeService(() => null, { ...runtime, windowManager: {
      getCachedWindows: () => [{ hwnd: target.hwnd, pid: target.ownerPid, windowLeaseId }], getWindowFingerprintHash: () => target.fingerprintHash
    } } as never)
    const internals = service as unknown as { store: { set: (key: string, value: unknown) => void }; popoutWindows: Map<string, { loadFile: ReturnType<typeof vi.fn>; loadURL: ReturnType<typeof vi.fn>; webContents: { id: number } }> }
    internals.store.set('popouts', [])
    service.setDrawerState({ slot: 'right', open: true, contentId: 'monitor.window-detail', size: 480 })
    const morph = service.morphDrawerToPopout({ slot: 'right', contentId: 'monitor.window-detail', detailSelection: { target, selectionRevision: 10 } })
    const rejection = expect(morph).rejects.toThrow('E_STALE:window incarnation')
    const destination = service.listPopouts().find(popout => popout.surface === 'drawer')!
    const popup = internals.popoutWindows.get(destination.windowId)!
    windowLeaseId = 4
    expect(() => service.handlePopoutBridgeMessage(popoutContentReadyMessage(destination.windowId, popup), popup.webContents.id)).toThrow('E_STALE:window incarnation')
    await rejection
    expect(service.getDrawerState().find(state => state.slot === 'right')?.open).toBe(true)
  })

  it('exact drawer detail handoff does not close the source when a newer main destination wins', async () => {
    const send = vi.fn()
    const mainWindow = { isDestroyed: () => false, webContents: { id: 77_207, send } }
    const target = testProcessTarget(12_345, 12_000)
    const service = createRuntimeService(() => mainWindow as never)
    ;(service as unknown as { store: { set: (key: string, value: unknown) => void } }).store.set('popouts', [])
    const state = service.setDrawerState({ slot: 'right', open: true, contentId: 'monitor.process-detail', size: 480 })
    const source = await service.createPopout({ surface: 'drawer', targetId: 'contentId:monitor.process-detail', target: { kind: 'drawer', contentId: 'monitor.process-detail' },
      mode: 'browserwindow', route: '/panel/drawer', handoffState: { schemaVersion: 1, kind: 'drawer', state, detailSelection: { target, selectionRevision: 10 } } })
    const returning = service.morphPopoutToDrawer({ popoutId: source.windowId, slot: 'right' })
    const rejection = expect(returning).rejects.toThrow('E_STALE:drawer destination changed during handoff')
    service.setDrawerState({ slot: 'right', open: true, contentId: 'settings', size: 600 })
    service.handlePopoutBridgeMessage(mainRendererContentReadyMessage(source.windowId, send), mainWindow.webContents.id)
    await rejection
    expect(service.getDrawerState().find(drawer => drawer.slot === 'right')).toMatchObject({ contentId: 'settings', size: 600 })
    expect(service.listPopouts().find(popout => popout.windowId === source.windowId)?.bridgeState).not.toBe('closed')
  })

  it('exact drawer detail handoff invalidates same clock tick A to B to A writes', () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(5_000)
    try {
      const service = createRuntimeService()
      const first = service.setDrawerState({ slot: 'right', contentId: 'monitor.process-detail', open: true })
      service.setDrawerState({ ...first, contentId: 'settings' })
      const second = service.setDrawerState(first)
      expect(second.updatedAt).toBeGreaterThan(first.updatedAt)
    } finally { now.mockRestore() }
  })

  it('restores the previous drawer when local handoff cannot start', async () => {
    const service = createRuntimeService(() => null, runtime as never)
    ;(service as unknown as { store: { set: (key: string, value: unknown) => void } }).store.set('popouts', [])
    const source = await service.createPopout({
      surface: 'drawer',
      targetId: 'contentId:monitor.port-detail',
      target: { kind: 'drawer', contentId: 'monitor.port-detail' },
      mode: 'browserwindow',
      route: '/panel/drawer',
      title: 'Drawer monitor.port-detail',
      handoffState: {
        schemaVersion: 1,
        kind: 'drawer',
        state: {
          slot: 'bottom',
          open: true,
          contentId: 'monitor.port-detail',
          size: 320,
          pinned: false,
          scope: 'global',
          updatedAt: 1
        }
      }
    })
    service.setDrawerState({
      slot: 'bottom',
      open: false,
      contentId: 'monitor.port-detail',
      size: 320,
      pinned: false
    })

    await expect(service.morphPopoutToDrawer({ popoutId: source.windowId, slot: 'bottom' }))
      .rejects.toThrow('E_NOT_READY:main renderer unavailable')

    expect(service.getDrawerState().find(drawer => drawer.slot === 'bottom')).toMatchObject({
      open: false,
      contentId: 'monitor.port-detail',
      size: 320,
      pinned: false
    })
    expect(service.listPopouts().find(popout => popout.windowId === source.windowId)?.bridgeState).not.toBe('closed')
  })

  it('does not overwrite a concurrent drawer edit when local handoff rolls back', async () => {
    const send = vi.fn()
    const mainWindow = { isDestroyed: () => false, webContents: { id: 77_105, send } }
    const service = createRuntimeService(() => mainWindow as never, runtime as never)
    ;(service as unknown as { store: { set: (key: string, value: unknown) => void } }).store.set('popouts', [])
    const source = await service.createPopout({
      surface: 'drawer',
      targetId: 'contentId:monitor.port-detail',
      target: { kind: 'drawer', contentId: 'monitor.port-detail' },
      mode: 'browserwindow',
      route: '/panel/drawer',
      title: 'Drawer monitor.port-detail',
      handoffState: {
        schemaVersion: 1,
        kind: 'drawer',
        state: {
          slot: 'bottom',
          open: true,
          contentId: 'monitor.port-detail',
          size: 320,
          pinned: false,
          scope: 'global',
          updatedAt: 1
        }
      }
    })
    service.setDrawerState({
      slot: 'bottom',
      open: false,
      contentId: 'monitor.port-detail',
      size: 320,
      pinned: false
    })

    const morph = service.morphPopoutToDrawer({ popoutId: source.windowId, slot: 'bottom' })
    const rejection = expect(morph).rejects.toThrow('E_STALE:popout source state changed during handoff')
    const ready = mainRendererContentReadyMessage(source.windowId, send)
    service.setDrawerState({
      slot: 'bottom',
      open: true,
      contentId: 'settings',
      size: 600,
      pinned: true
    })
    service.savePopoutBounds({
      windowId: source.windowId,
      bounds: { x: 180, y: 140, width: 700, height: 520 }
    })

    expect(() => service.handlePopoutBridgeMessage(ready, mainWindow.webContents.id))
      .toThrow('E_STALE:popout source state changed during handoff')
    await rejection

    expect(service.getDrawerState().find(drawer => drawer.slot === 'bottom')).toMatchObject({
      open: true,
      contentId: 'settings',
      size: 600,
      pinned: true
    })
    expect(service.listPopouts().find(popout => popout.windowId === source.windowId)).toMatchObject({
      bridgeState: 'pending',
      bounds: { x: 180, y: 140, width: 700, height: 520 }
    })
  })

  it('records BrowserWindow heartbeats and reaps stale bridges', async () => {
    const service = createRuntimeService(() => null, runtime as never)
    const serviceInternals = service as unknown as {
      store: { set: (key: string, value: unknown) => void }
      popoutWindows: Map<string, {
        loadFile: ReturnType<typeof vi.fn>
        show: ReturnType<typeof vi.fn>
        focus: ReturnType<typeof vi.fn>
      }>
    }
    serviceInternals.store.set('popouts', [])

    const live = await service.createPopout({
      surface: 'port',
      targetId: 6100,
      target: testPortTarget(6100),
      mode: 'browserwindow',
      route: '/monitor?port=6100',
      bounds: { x: 10, y: 20, width: 400, height: 280 },
      title: 'Port 6100'
    })
    const heartbeat = service.handlePopoutBridgeMessage({ windowId: live.windowId, type: 'heartbeat', at: 1_000 })
    expect(heartbeat).toMatchObject({ success: true, windowId: live.windowId, heartbeatAt: 1_000, bridgeState: 'connected' })
    const storeSet = vi.spyOn(serviceInternals.store, 'set')
    storeSet.mockClear()
    service.handlePopoutBridgeMessage({ windowId: live.windowId, type: 'heartbeat', at: 1_001 })
    expect(storeSet).not.toHaveBeenCalled()
    expect(service.listPopouts().find(popout => popout.windowId === live.windowId)?.lastHeartbeatAt).toBe(1_001)

    const stale = service.reapStalePopouts({ now: 32_000, timeoutMs: 30_000 })
    expect(stale.closedWindowIds).toEqual([live.windowId])
    expect(service.listPopouts().find(popout => popout.windowId === live.windowId)).toMatchObject({
      bridgeState: 'closed',
      closedAt: 32_000
    })

  })

  it('keeps weak legacy entity popouts unresolved instead of rebinding them after restart', async () => {
    const service = createRuntimeService(() => null, runtime as never)
    const serviceInternals = service as unknown as {
      store: { set: (key: string, value: unknown) => void }
      popoutWindows: Map<string, unknown>
    }
    serviceInternals.store.set('popouts', [
      {
        windowId: 'legacy-process',
        surface: 'process-detail',
        targetId: 'pid:7101',
        mode: 'browserwindow',
        route: '/panel/process-detail',
        title: 'Legacy process',
        pinned: true,
        bounds: null,
        createdAt: 1,
        bridgeState: 'connected'
      },
      {
        windowId: 'legacy-window',
        surface: 'window-detail',
        targetId: 'hwnd:7102',
        mode: 'browserwindow',
        route: '/panel/window-detail',
        title: 'Legacy window',
        pinned: true,
        bounds: null,
        createdAt: 1,
        bridgeState: 'connected'
      },
      {
        windowId: 'legacy-port',
        surface: 'port-detail',
        targetId: 'port:7103',
        mode: 'browserwindow',
        route: '/panel/port-detail',
        title: 'Legacy port',
        pinned: true,
        bounds: null,
        createdAt: 1,
        bridgeState: 'connected'
      }
    ])

    const restored = await service.restorePinnedPopouts({ now: 8_000 })

    expect(restored.restoredWindowIds).toEqual([])
    expect(restored.skipped).toEqual([
      { windowId: 'legacy-process', reason: 'unresolved-legacy-target' },
      { windowId: 'legacy-window', reason: 'unresolved-legacy-target' },
      { windowId: 'legacy-port', reason: 'unresolved-legacy-target' }
    ])
    expect(serviceInternals.popoutWindows.size).toBe(0)
    for (const windowId of ['legacy-process', 'legacy-window', 'legacy-port']) {
      expect(service.listPopouts().find(popout => popout.windowId === windowId)).toMatchObject({
        pinned: true,
        targetState: 'unresolved',
        bridgeState: 'closed',
        closedAt: 8_000
      })
    }
  })

  it('keeps a strict pinned restore pending until the same target generation appears', async () => {
    const service = createRuntimeService(() => null, runtime as never)
    const serviceInternals = service as unknown as {
      store: { set: (key: string, value: unknown) => void }
      popoutWindows: Map<string, unknown>
    }
    const target = testProcessTarget(7199, 10_000)
    testProcessGenerations.delete(target.pid)
    const bounds = { x: 40, y: 50, width: 720, height: 640 }
    serviceInternals.store.set('popouts', [{
      windowId: 'pending-process',
      surface: 'process-detail',
      targetId: 'pid:7199',
      target,
      targetState: 'resolved',
      mode: 'browserwindow',
      route: '/panel/process-detail',
      title: 'Pending process',
      pinned: true,
      alwaysOnTop: true,
      bounds,
      createdAt: 1,
      bridgeState: 'connected'
    }])

    const firstRestore = await service.restorePinnedPopouts({ now: 8_500 })

    expect(firstRestore.restoredWindowIds).toEqual([])
    expect(firstRestore.skipped).toEqual([{ windowId: 'pending-process', reason: 'target-not-ready' }])
    expect(serviceInternals.popoutWindows.size).toBe(0)
    expect(service.listPopouts().find(popout => popout.windowId === 'pending-process')).toMatchObject({
      windowId: 'pending-process',
      pinned: true,
      alwaysOnTop: true,
      bounds,
      target,
      targetState: 'pending',
      bridgeState: 'pending'
    })
    expect(service.listPopouts().find(popout => popout.windowId === 'pending-process')).not.toHaveProperty('closedAt')

    testProcessGenerations.set(target.pid, target.processStartedAt)
    const secondRestore = await service.restorePinnedPopouts({ now: 8_600 })

    expect(secondRestore.restoredWindowIds).toEqual(['pending-process'])
    expect(secondRestore.skipped).toEqual([])
    expect(serviceInternals.popoutWindows.has('pending-process')).toBe(true)
    expect(service.listPopouts().find(popout => popout.windowId === 'pending-process')).toMatchObject({
      windowId: 'pending-process',
      pinned: true,
      alwaysOnTop: true,
      bounds,
      target,
      targetState: 'resolved',
      bridgeState: 'pending',
      restoredAt: 8_600
    })
  })

  it('deduplicates pinned singleton presentations during restore without dropping the valid records', async () => {
    const service = createRuntimeService(() => null, runtime as never)
    const serviceInternals = service as unknown as {
      store: { set: (key: string, value: unknown) => void }
      popoutWindows: Map<string, unknown>
    }
    const target = { kind: 'singleton', surface: 'window' } as const
    const presentationKey = createPopoutPresentationKey('window', target)
    const base = {
      surface: 'window',
      targetId: 'r8-panel-window',
      target,
      presentationKey,
      targetState: 'resolved',
      mode: 'browserwindow',
      route: '/panel/window',
      title: 'Window',
      pinned: true,
      bounds: null,
      createdAt: 1,
      bridgeState: 'connected'
    }
    serviceInternals.store.set('popouts', [
      { ...base, windowId: 'window-singleton-first' },
      { ...base, windowId: 'window-singleton-duplicate', createdAt: 2 }
    ])

    const restored = await service.restorePinnedPopouts({ now: 8_700 })

    expect(restored.restoredWindowIds).toEqual(['window-singleton-first'])
    expect(restored.skipped).toContainEqual({
      windowId: 'window-singleton-duplicate',
      reason: 'duplicate-presentation'
    })
    expect(serviceInternals.popoutWindows.size).toBe(1)
    expect(service.listPopouts().map(popout => popout.windowId)).toEqual(expect.arrayContaining([
      'window-singleton-first',
      'window-singleton-duplicate'
    ]))
  })

  it('enforces the BrowserWindow cap while restoring more than twelve supported pinned records', async () => {
    const service = createRuntimeService(() => null, runtime as never)
    const serviceInternals = service as unknown as {
      store: { set: (key: string, value: unknown) => void }
      popoutWindows: Map<string, unknown>
    }
    const records = Array.from({ length: BROWSER_POPOUT_LIMIT + 1 }, (_, index) => {
      const port = 8_000 + index
      const pid = 20_000 + index
      const target = testPortTarget(port, pid)
      return {
        windowId: `pinned-port-${index}`,
        surface: 'port',
        targetId: `port:${port}:pid:${pid}`,
        target,
        presentationKey: createPopoutPresentationKey('port', target),
        targetState: 'resolved',
        mode: 'browserwindow',
        route: '/panel/port-detail',
        title: `Port ${port}`,
        pinned: true,
        bounds: null,
        createdAt: index + 1,
        bridgeState: 'connected'
      }
    })
    serviceInternals.store.set('popouts', records)

    const restored = await service.restorePinnedPopouts({ now: 8_800 })

    expect(restored.restoredWindowIds).toHaveLength(BROWSER_POPOUT_LIMIT)
    expect(restored.skipped).toContainEqual({
      windowId: `pinned-port-${BROWSER_POPOUT_LIMIT}`,
      reason: 'browserwindow-limit'
    })
    expect(serviceInternals.popoutWindows.size).toBe(BROWSER_POPOUT_LIMIT)
    expect(service.listPopouts()).toHaveLength(BROWSER_POPOUT_LIMIT + 1)
  }, 20_000)

  it('does not restore a strict entity target after its process generation changes', async () => {
    const service = createRuntimeService(() => null, runtime as never)
    const serviceInternals = service as unknown as {
      store: { set: (key: string, value: unknown) => void }
      popoutWindows: Map<string, unknown>
    }
    const target = testProcessTarget(7201, 10_000)
    serviceInternals.store.set('popouts', [{
      windowId: 'stale-process',
      surface: 'process-detail',
      targetId: 'pid:7201',
      target,
      targetState: 'resolved',
      mode: 'browserwindow',
      route: '/panel/process-detail',
      title: 'Stale process',
      pinned: true,
      bounds: null,
      createdAt: 1,
      bridgeState: 'connected'
    }])
    testProcessGenerations.set(7201, 20_000)

    const restored = await service.restorePinnedPopouts({ now: 9_000 })

    expect(restored.restoredWindowIds).toEqual([])
    expect(restored.skipped).toEqual([{ windowId: 'stale-process', reason: 'stale-target-identity' }])
    expect(serviceInternals.popoutWindows.size).toBe(0)
    expect(service.listPopouts().find(popout => popout.windowId === 'stale-process')).toMatchObject({
      pinned: true,
      targetState: 'stale',
      bridgeState: 'closed',
      closedAt: 9_000
    })
  })

  it('keeps a BrowserWindow popout live when Electron vetoes close and closes only on the closed event', async () => {
    const service = createRuntimeService(() => null, runtime as never)
    const serviceInternals = service as unknown as {
      store: { set: (key: string, value: unknown) => void }
      popoutWindows: Map<string, {
        close: () => void
        isDestroyed: () => boolean
      }>
    }
    serviceInternals.store.set('popouts', [])
    const popout = await service.createPopout({
      surface: 'process',
      targetId: 'r8-panel-process',
      mode: 'browserwindow',
      route: '/panel/process',
      title: 'Process panel'
    })
    service.handlePopoutBridgeMessage({ windowId: popout.windowId, type: 'heartbeat', at: 1_000 })
    const popoutWindow = serviceInternals.popoutWindows.get(popout.windowId)
    if (!popoutWindow) throw new Error('expected popout window')
    const acceptedClose = popoutWindow.close.bind(popoutWindow)
    const vetoedClose = vi.fn()
    popoutWindow.close = vetoedClose

    expect(service.closePopout({ windowId: popout.windowId, closedAt: 2_000 })).toMatchObject({
      success: true,
      closed: false
    })
    expect(vetoedClose).toHaveBeenCalledTimes(1)
    expect(service.listPopouts().find(item => item.windowId === popout.windowId)).toMatchObject({
      bridgeState: 'connected'
    })
    expect(serviceInternals.popoutWindows.has(popout.windowId)).toBe(true)

    await Promise.resolve()
    popoutWindow.close = acceptedClose
    expect(service.closePopout({ windowId: popout.windowId, closedAt: 3_000 })).toMatchObject({
      success: true,
      closed: true
    })
    expect(service.listPopouts().find(item => item.windowId === popout.windowId)).toMatchObject({
      bridgeState: 'closed',
      closedAt: 3_000
    })
    expect(serviceInternals.popoutWindows.has(popout.windowId)).toBe(false)
  })

  it('keeps port and monitor presentations usable when Electron vetoes a public close action', async () => {
    const send = vi.fn()
    const mainWindow = {
      isDestroyed: () => false,
      show: vi.fn(),
      focus: vi.fn(),
      webContents: { id: 77_004, send }
    }
    const service = createRuntimeService(() => mainWindow as never, runtime as never)
    const serviceInternals = service as unknown as {
      store: { set: (key: string, value: unknown) => void }
      popoutWindows: Map<string, {
        close: () => void
        emit: (event: string, ...args: unknown[]) => void
      }>
    }
    serviceInternals.store.set('popouts', [])
    serviceInternals.store.set('monitorPopoutLayouts', {})

    testPortTarget(6301, 2301)
    const port = await service.openPortPopout({
      port: 6301,
      pid: 2301,
      trigger: 'click',
      mode: 'browserwindow'
    })
    const portWindow = serviceInternals.popoutWindows.get(port.popoutId)
    if (!portWindow) throw new Error('expected port BrowserWindow')
    const closePort = portWindow.close.bind(portWindow)
    portWindow.close = vi.fn(() => portWindow.emit('close', { defaultPrevented: true }))

    await expect(service.controlPopoutWindow({ windowId: port.popoutId, action: 'close' }))
      .rejects.toThrow('E_CLOSE_VETOED:independent popout remains open')
    await expect(service.closePortPopout({ popoutId: port.popoutId, reason: 'user' }))
      .rejects.toThrow('E_CLOSE_VETOED:port popout remains open')
    await expect(service.batchPortPopouts({
      confirmedBy: 'vitest',
      operations: [{ popoutId: port.popoutId, action: 'close' }]
    })).resolves.toMatchObject({
      success: false,
      results: [expect.objectContaining({ success: false, message: expect.stringContaining('E_CLOSE_VETOED') })]
    })
    expect(service.listPortPopouts().popouts).toContainEqual(expect.objectContaining({ popoutId: port.popoutId }))

    portWindow.close = closePort
    await expect(service.closePortPopout({ popoutId: port.popoutId, reason: 'user' })).resolves.toMatchObject({ success: true })

    await service.openMonitorWindow()
    const monitor = await service.openMonitorPopout({ tool: 'codex', layout: 'compact' })
    const monitorWindow = serviceInternals.popoutWindows.get(monitor.popoutId)
    if (!monitorWindow) throw new Error('expected monitor BrowserWindow')
    const closeMonitor = monitorWindow.close.bind(monitorWindow)
    monitorWindow.close = vi.fn(() => monitorWindow.emit('close', { defaultPrevented: true }))

    await expect(service.closeMonitorPopout({ popoutId: monitor.popoutId }))
      .rejects.toThrow('E_CLOSE_VETOED:monitor popout remains open')
    expect(service.listMonitorPopouts()).toContainEqual(expect.objectContaining({
      windowId: monitor.popoutId,
      miniLayout: 'compact'
    }))
    send.mockClear()
    await expect(service.returnMonitorPopoutToMain({ popoutId: monitor.popoutId }))
      .rejects.toThrow('E_CLOSE_VETOED:monitor popout remains open')
    expect(send).not.toHaveBeenCalledWith('monitor:focus-instance', expect.anything())

    monitorWindow.close = closeMonitor
    await expect(service.returnMonitorPopoutToMain({ popoutId: monitor.popoutId })).resolves.toMatchObject({ success: true })
    await service.closeMonitorWindow()
  })

  it('closes only unpinned BrowserWindow popouts after the main window actually closes', async () => {
    const closedHandlers: Array<() => void> = []
    const mainWindow = {
      isDestroyed: vi.fn(() => false),
      on: vi.fn((event: string, handler: () => void) => {
        if (event === 'closed') closedHandlers.push(handler)
        return mainWindow
      }),
      off: vi.fn(() => mainWindow),
      show: vi.fn(),
      focus: vi.fn(),
      webContents: { send: vi.fn() }
    }
    const service = createRuntimeService(() => mainWindow as never, runtime as never)
    const serviceInternals = service as unknown as { store: { set: (key: string, value: unknown) => void } }
    serviceInternals.store.set('popouts', [])

    const unpinned = await service.createPopout({
      surface: 'port',
      targetId: 6300,
      target: testPortTarget(6300),
      mode: 'browserwindow',
      route: '/monitor?port=6300',
      title: 'Port 6300'
    })
    const pinned = await service.createPopout({
      surface: 'port',
      targetId: 6400,
      target: testPortTarget(6400),
      mode: 'browserwindow',
      route: '/monitor?port=6400',
      title: 'Port 6400'
    })
    service.handlePopoutBridgeMessage({ windowId: unpinned.windowId, type: 'heartbeat', at: Date.now() })
    service.handlePopoutBridgeMessage({ windowId: pinned.windowId, type: 'heartbeat', at: Date.now() })
    service.pinPopout({ windowId: pinned.windowId, pinned: true })

    expect(closedHandlers).toHaveLength(1)
    expect(mainWindow.on).not.toHaveBeenCalledWith('close', expect.any(Function))
    expect(service.listPopouts().find(popout => popout.windowId === unpinned.windowId)).toMatchObject({
      bridgeState: 'connected'
    })
    closedHandlers[0]()

    expect(service.listPopouts().find(popout => popout.windowId === unpinned.windowId)).toMatchObject({
      bridgeState: 'closed'
    })
    expect(service.listPopouts().find(popout => popout.windowId === pinned.windowId)).toMatchObject({
      bridgeState: 'connected',
      pinned: true
    })

    service.dispose()
    expect(mainWindow.off).toHaveBeenCalledWith('closed', closedHandlers[0])
  })

  it('keeps the main monitor BrowserWindow alive when the main app window closes', async () => {
    const closedHandlers: Array<() => void> = []
    const mainWindow = {
      isDestroyed: vi.fn(() => false),
      on: vi.fn((event: string, handler: () => void) => {
        if (event === 'closed') closedHandlers.push(handler)
        return mainWindow
      }),
      off: vi.fn(() => mainWindow),
      webContents: { send: vi.fn() }
    }
    const service = createRuntimeService(() => mainWindow as never, runtime as never)
    const serviceInternals = service as unknown as {
      store: { set: (key: string, value: unknown) => void }
      popoutWindows: Map<string, { isDestroyed: () => boolean }>
    }
    serviceInternals.store.set('popouts', [])
    serviceInternals.store.set('monitorPopoutLayouts', {})

    const opened = await service.openMonitorWindow()
    const monitorWindow = serviceInternals.popoutWindows.get(opened.windowId)

    expect(closedHandlers).toHaveLength(1)
    closedHandlers[0]()

    expect(monitorWindow?.isDestroyed()).toBe(false)
    expect(service.listPopouts().find(popout => popout.windowId === opened.windowId)).toMatchObject({
      surface: 'monitor',
      targetId: 'r8-monitor',
      bridgeState: 'connected'
    })

    service.dispose()
    expect(mainWindow.off).toHaveBeenCalledWith('closed', closedHandlers[0])
  })

  it('migrates off-screen BrowserWindow popouts to the primary display on display changes', async () => {
    const send = vi.fn()
    const mainWindow = {
      isDestroyed: vi.fn(() => false),
      webContents: { send }
    }
    const service = createRuntimeService(() => mainWindow as never, runtime as never)
    const serviceInternals = service as unknown as { store: { set: (key: string, value: unknown) => void } }
    serviceInternals.store.set('popouts', [])

    const popout = await service.createPopout({
      surface: 'port',
      targetId: 6500,
      target: testPortTarget(6500),
      mode: 'browserwindow',
      route: '/monitor?port=6500',
      bounds: { x: 1944, y: 24, width: 420, height: 300 },
      title: 'Port 6500'
    })

    vi.mocked(screen.getAllDisplays).mockReturnValueOnce([
      { id: 1, workArea: { x: 0, y: 0, width: 1920, height: 1080 } }
    ] as never)

    const event = service.reflowPopoutsForDisplayChange({ type: 'display-removed', now: 4_444 })

    expect(event).toEqual({
      type: 'display-removed',
      affectedPopouts: [popout.windowId],
      reflowAction: 'migrate-to-primary',
      emittedAt: 4_444
    })
    expect(service.listPopouts().find(item => item.windowId === popout.windowId)?.bounds).toEqual({
      x: 24,
      y: 24,
      width: 420,
      height: 300
    })
    expect(send).toHaveBeenCalledWith('popout:screen-event', event)
  })

  it('restores migrated BrowserWindow popouts when their display reconnects', async () => {
    const send = vi.fn()
    const mainWindow = {
      isDestroyed: vi.fn(() => false),
      webContents: { send }
    }
    const service = createRuntimeService(() => mainWindow as never, runtime as never)
    const serviceInternals = service as unknown as {
      store: { set: (key: string, value: unknown) => void }
      popoutWindows: Map<string, { setBounds: ReturnType<typeof vi.fn>; isDestroyed: () => boolean }>
    }
    serviceInternals.store.set('popouts', [])

    const originalBounds = { x: 1944, y: 24, width: 420, height: 300 }
    const primaryDisplay = { id: 1, workArea: { x: 0, y: 0, width: 1920, height: 1080 } }
    const secondDisplay = { id: 2, workArea: { x: 1920, y: 0, width: 1920, height: 1080 } }
    const popout = await service.createPopout({
      surface: 'port',
      targetId: 6501,
      target: testPortTarget(6501),
      mode: 'browserwindow',
      route: '/monitor?port=6501',
      bounds: originalBounds,
      title: 'Port 6501'
    })
    const popoutWindow = serviceInternals.popoutWindows.get(popout.windowId)

    vi.mocked(screen.getAllDisplays).mockReturnValueOnce([primaryDisplay] as never)
    const removedEvent = service.reflowPopoutsForDisplayChange({ type: 'display-removed', now: 4_444 })

    expect(removedEvent).toEqual({
      type: 'display-removed',
      affectedPopouts: [popout.windowId],
      reflowAction: 'migrate-to-primary',
      emittedAt: 4_444
    })
    expect(service.listPopouts().find(item => item.windowId === popout.windowId)).toMatchObject({
      bounds: { x: 24, y: 24, width: 420, height: 300 },
      displayId: 1,
      pendingRestoreBounds: originalBounds,
      pendingRestoreDisplayId: 2,
      displayMigratedAt: 4_444
    })

    vi.mocked(screen.getAllDisplays).mockReturnValueOnce([primaryDisplay, secondDisplay] as never)
    const addedEvent = service.reflowPopoutsForDisplayChange({ type: 'display-added', now: 5_555 })

    expect(addedEvent).toEqual({
      type: 'display-added',
      affectedPopouts: [popout.windowId],
      reflowAction: 'restore',
      emittedAt: 5_555
    })
    const restoredRecord = service.listPopouts().find(item => item.windowId === popout.windowId)
    expect(restoredRecord?.bounds).toEqual(originalBounds)
    expect(restoredRecord?.displayId).toBe(2)
    expect(restoredRecord?.pendingRestoreBounds).toBeUndefined()
    expect(restoredRecord?.pendingRestoreDisplayId).toBeUndefined()
    expect(restoredRecord?.displayMigratedAt).toBeUndefined()
    expect(popoutWindow?.setBounds).toHaveBeenCalledWith({ x: 24, y: 24, width: 420, height: 300 })
    expect(popoutWindow?.setBounds).toHaveBeenCalledWith(originalBounds)
    expect(send).toHaveBeenCalledWith('popout:screen-event', removedEvent)
    expect(send).toHaveBeenCalledWith('popout:screen-event', addedEvent)
  })

  it('auto-closes idle unpinned BrowserWindow popouts without closing pinned popouts', () => {
    const service = createRuntimeService(() => null, runtime as never)
    const serviceInternals = service as unknown as { store: { set: (key: string, value: unknown) => void } }
    serviceInternals.store.set('popouts', [
      {
        windowId: 'popout-idle',
        surface: 'port',
        targetId: 6600,
        mode: 'browserwindow',
        route: '/monitor?port=6600',
        title: 'Port 6600',
        pinned: false,
        bounds: { x: 10, y: 10, width: 420, height: 300 },
        createdAt: 1_000,
        lastInteractedAt: 1_000,
        lastHeartbeatAt: 3_500_000,
        bridgeState: 'connected'
      },
      {
        windowId: 'popout-pinned-idle',
        surface: 'port',
        targetId: 6700,
        mode: 'browserwindow',
        route: '/monitor?port=6700',
        title: 'Port 6700',
        pinned: true,
        bounds: { x: 20, y: 20, width: 420, height: 300 },
        createdAt: 1_000,
        lastInteractedAt: 1_000,
        lastHeartbeatAt: 3_500_000,
        bridgeState: 'connected'
      }
    ])

    const result = service.closeIdlePopouts({ now: 3_700_000, idleMs: 3_600_000 })

    expect(result.closedWindowIds).toEqual(['popout-idle'])
    expect(service.listPopouts().find(popout => popout.windowId === 'popout-idle')).toMatchObject({
      bridgeState: 'closed',
      closedAt: 3_700_000
    })
    expect(service.listPopouts().find(popout => popout.windowId === 'popout-pinned-idle')).toMatchObject({
      bridgeState: 'connected',
      pinned: true
    })
  })

  it('broadcasts real theme settings to live BrowserWindow popouts over the bridge', async () => {
    const service = createRuntimeService(() => null, runtime as never)
    const serviceInternals = service as unknown as {
      store: { set: (key: string, value: unknown) => void }
      popoutWindows: Map<string, { webContents: { send: ReturnType<typeof vi.fn> }; isDestroyed: () => boolean }>
    }
    serviceInternals.store.set('popouts', [])

    const live = await service.createPopout({
      surface: 'port',
      targetId: 6800,
      target: testPortTarget(6800),
      mode: 'browserwindow',
      route: '/monitor?port=6800',
      title: 'Port 6800'
    })
    const settings = {
      ...DEFAULT_SETTINGS,
      appearance: {
        ...DEFAULT_SETTINGS.appearance,
        theme: 'cyberpunk',
        informationDensity: 'compact',
        radiusFamily: 'round',
        motionLevel: 'expressive'
      }
    } satisfies typeof DEFAULT_SETTINGS

    const result = service.broadcastPopoutThemeSettings(settings, { now: 8_888 })
    const liveWindow = serviceInternals.popoutWindows.get(live.windowId)

    expect(result).toEqual({ success: true, sentWindowIds: [live.windowId], emittedAt: 8_888 })
    expect(liveWindow?.webContents.send).toHaveBeenCalledWith('popout:bridge-message', {
      windowId: live.windowId,
      type: 'sync',
      key: 'theme-settings',
      value: {
        emittedAt: 8_888,
        settings
      }
    })
  })

  it('broadcasts generic popout sync messages from a source popout to main and peer popouts', async () => {
    const mainWindow = {
      isDestroyed: vi.fn(() => false),
      webContents: { send: vi.fn() }
    }
    const service = createRuntimeService(() => mainWindow as never, runtime as never)
    const serviceInternals = service as unknown as {
      store: { set: (key: string, value: unknown) => void }
      popoutWindows: Map<string, { webContents: { send: ReturnType<typeof vi.fn> }; isDestroyed: () => boolean }>
    }
    serviceInternals.store.set('popouts', [])

    const source = await service.createPopout({
      surface: 'port',
      targetId: 7000,
      target: testPortTarget(7000),
      mode: 'browserwindow',
      route: '/monitor?port=7000',
      title: 'Port 7000'
    })
    const peer = await service.createPopout({
      surface: 'port',
      targetId: 7001,
      target: testPortTarget(7001),
      mode: 'browserwindow',
      route: '/monitor?port=7001',
      title: 'Port 7001'
    })

    const sourceWindow = serviceInternals.popoutWindows.get(source.windowId)
    const peerWindow = serviceInternals.popoutWindows.get(peer.windowId)
    sourceWindow?.webContents.send.mockClear()
    peerWindow?.webContents.send.mockClear()
    mainWindow.webContents.send.mockClear()

    const message = {
      windowId: source.windowId,
      type: 'sync',
      key: 'port-view-state',
      value: {
        selectedPort: 7000,
        filter: 'listening',
        searchPort: '7000',
        viewMode: 'cards'
      }
    } as const

    const result = service.handlePopoutBridgeMessage(message)

    expect(result).toEqual({
      success: true,
      windowId: source.windowId,
      type: 'sync',
      sentWindowIds: ['main', peer.windowId]
    })
    expect(mainWindow.webContents.send).toHaveBeenCalledWith('popout:bridge-message', message)
    expect(peerWindow?.webContents.send).toHaveBeenCalledWith('popout:bridge-message', message)
    expect(sourceWindow?.webContents.send).not.toHaveBeenCalledWith('popout:bridge-message', message)

    sourceWindow?.webContents.send.mockClear()
    peerWindow?.webContents.send.mockClear()
    mainWindow.webContents.send.mockClear()

    const mainMessage = {
      ...message,
      windowId: 'main:port-view',
      value: {
        selectedPort: 7001,
        filter: 'common',
        searchPort: '7001',
        viewMode: 'list'
      }
    } as const
    const mainResult = service.handlePopoutBridgeMessage(mainMessage)

    expect(mainResult).toEqual({
      success: true,
      windowId: 'main:port-view',
      type: 'sync',
      sentWindowIds: [source.windowId, peer.windowId]
    })
    expect(mainWindow.webContents.send).not.toHaveBeenCalledWith('popout:bridge-message', mainMessage)
    expect(sourceWindow?.webContents.send).toHaveBeenCalledWith('popout:bridge-message', mainMessage)
    expect(peerWindow?.webContents.send).toHaveBeenCalledWith('popout:bridge-message', mainMessage)
  })

  it('uses the shared persist:popouts session for BrowserWindow popouts', async () => {
    const service = createRuntimeService(() => null, runtime as never)
    const serviceInternals = service as unknown as {
      popoutWindows: Map<string, { options: { webPreferences?: { session?: unknown } } }>
    }
    const popoutSession = vi.mocked(session.fromPartition).mock.results[0]?.value as {
      partition: string
      webRequest: { onHeadersReceived: ReturnType<typeof vi.fn> }
    } | undefined
    if (!popoutSession) throw new Error('persist:popouts test session was not created')

    const popout = await service.createPopout({
      surface: 'port',
      targetId: 6900,
      target: testPortTarget(6900),
      mode: 'browserwindow',
      route: '/monitor?port=6900',
      title: 'Port 6900'
    })
    const popoutWindow = serviceInternals.popoutWindows.get(popout.windowId)

    expect(session.fromPartition).toHaveBeenCalledWith('persist:popouts')
    expect(popoutSession.partition).toBe('persist:popouts')
    expect(popoutWindow?.options.webPreferences?.session).toBe(popoutSession)
  })

  it('keeps port popout positions in current-generation memory only', () => {
    const service = createRuntimeService(() => null, runtime as never)
    const saved = service.savePortPopoutPosition({
      port: 3000,
      position: { x: 220.4, y: 360.6 },
      size: { width: 420.2, height: 340.7 }
    })

    expect(saved).toMatchObject({
      success: true,
      port: 3000,
      position: { x: 220.4, y: 360.6 },
      size: { width: 420.2, height: 340.7 }
    })

    expect(service.getPortPopoutPosition({ port: 3000 })).toMatchObject({
      success: true,
      port: 3000,
      position: { x: 220, y: 361 },
      size: { width: 420, height: 341 }
    })

    const reloaded = createRuntimeService(() => null, runtime as never)
    expect(reloaded.getPortPopoutPosition({ port: 3000 })).toMatchObject({
      success: true,
      port: 3000,
      position: null
    })
  })

  it('sanitizes the legacy port-keyed position store during runtime startup', () => {
    const legacy = new Store<{ positions: Record<string, unknown> }>({
      name: 'popout-positions',
      defaults: { positions: {} }
    })
    legacy.set('positions', {
      default: { x: 12, y: 24, w: 420, h: 340, updatedAt: 1 },
      'port:3000': { x: 44, y: 55, w: 320, h: 240, updatedAt: 1 }
    })

    createRuntimeService(() => null, runtime as never)

    expect(legacy.get('positions')).toEqual({})
    expect(JSON.stringify(legacy.get('positions'))).not.toMatch(/default|port:|3000/)
  })

  it('routes port-specific popout open/list/pin/sync/batch/close paths through real runtime state', async () => {
    const mainWindow = { webContents: { send: vi.fn() }, isDestroyed: () => false }
    const service = createRuntimeService(() => mainWindow as never, runtime as never)
    const serviceInternals = service as unknown as {
      store: { set: (key: string, value: unknown) => void }
    }
    serviceInternals.store.set('popouts', [])

    testPortTarget(3000, 1234)
    testPortTarget(3001, 1235)
    const opened = await service.openPortPopout({
      port: 3000,
      pid: 1234,
      trigger: 'click',
      mode: 'browserwindow'
    })
    const peer = await service.openPortPopout({
      port: 3001,
      pid: 1235,
      trigger: 'drag',
      mode: 'browserwindow'
    })

    expect(opened).toMatchObject({
      success: true,
      popoutId: expect.stringMatching(/^popout-/),
      port: 3000,
      pid: 1234,
      mode: 'browserwindow'
    })
    expect(service.listPortPopouts()).toMatchObject({
      success: true,
      popouts: expect.arrayContaining([
        expect.objectContaining({ popoutId: opened.popoutId, port: 3000, pid: 1234 }),
        expect.objectContaining({ popoutId: peer.popoutId, port: 3001, pid: 1235 })
      ])
    })

    const pinned = service.pinPortPopout({ popoutId: opened.popoutId, pinned: true })
    expect(pinned).toMatchObject({ success: true, popoutId: opened.popoutId, pinned: true })

    const synced = service.syncPortPopout({
      popoutId: opened.popoutId,
      key: 'selection',
      value: { port: 3000 }
    })
    expect(synced).toMatchObject({
      success: true,
      popoutId: opened.popoutId,
      key: 'selection',
      sentWindowIds: expect.arrayContaining(['main', peer.popoutId])
    })
    expect(mainWindow.webContents.send).toHaveBeenCalledWith('popout:bridge-message', expect.objectContaining({
      windowId: opened.popoutId,
      type: 'sync',
      key: 'selection'
    }))

    const batch = await service.batchPortPopouts({
      confirmedBy: 'vitest',
      operations: [
        { popoutId: peer.popoutId, action: 'close' },
        { popoutId: opened.popoutId, action: 'unpin' }
      ]
    })
    expect(batch).toMatchObject({
      success: true,
      confirmedBy: 'vitest',
      results: [
        { popoutId: peer.popoutId, action: 'close', success: true },
        { popoutId: opened.popoutId, action: 'unpin', success: true }
      ]
    })

    const closed = await service.closePortPopout({ popoutId: opened.popoutId, reason: 'user' })
    expect(closed).toMatchObject({
      success: true,
      popoutId: opened.popoutId,
      reason: 'user'
    })
  })

  it('auto-evicts unpinned BrowserWindow port popouts when the RSS budget is exceeded', async () => {
    const mainWindow = { webContents: { send: vi.fn() }, isDestroyed: () => false }
    const service = createRuntimeService(() => mainWindow as never, runtime as never)
    const serviceInternals = service as unknown as {
      store: { set: (key: string, value: unknown) => void }
    }
    serviceInternals.store.set('popouts', [])

    testPortTarget(3000, 2234)
    testPortTarget(3001, 2235)
    const pinned = await service.openPortPopout({
      port: 3000,
      pid: 2234,
      trigger: 'click',
      mode: 'browserwindow'
    })
    const unpinned = await service.openPortPopout({
      port: 3001,
      pid: 2235,
      trigger: 'drag',
      mode: 'browserwindow'
    })
    service.handlePopoutBridgeMessage({ windowId: pinned.popoutId, type: 'heartbeat', at: Date.now() })
    service.handlePopoutBridgeMessage({ windowId: unpinned.popoutId, type: 'heartbeat', at: Date.now() })

    service.pinPortPopout({ popoutId: pinned.popoutId, pinned: true })

    const now = Date.now() + 60_000
    const result = service.closeRssHeavyPopouts({
      now,
      popoutRssByWindowId: {
        [pinned.popoutId]: 90,
        [unpinned.popoutId]: 460
      }
    })

    expect(result).toMatchObject({
      success: true,
      closedAt: now,
      closedWindowIds: [unpinned.popoutId],
      blockedWindowIds: [],
      degradedWindowIds: [],
      perPopoutLimitMb: 100,
      totalLimitMb: 500,
      totalRssMb: 90
    })
    expect(service.listPortPopouts()).toMatchObject({
      success: true,
      popouts: [
        expect.objectContaining({ popoutId: pinned.popoutId, port: 3000, pid: 2234, pinned: true, bridgeState: 'connected' })
      ]
    })
  })

  it('degrades a single over-budget BrowserWindow port popout without closing it when the total budget is still safe', async () => {
    const mainWindow = { webContents: { send: vi.fn() }, isDestroyed: () => false }
    const service = createRuntimeService(() => mainWindow as never, runtime as never)
    const serviceInternals = service as unknown as {
      store: { set: (key: string, value: unknown) => void }
    }
    serviceInternals.store.set('popouts', [])

    testPortTarget(3002, 2236)
    const popout = await service.openPortPopout({
      port: 3002,
      pid: 2236,
      trigger: 'click',
      mode: 'browserwindow'
    })
    service.handlePopoutBridgeMessage({ windowId: popout.popoutId, type: 'heartbeat', at: Date.now() })

    const result = service.closeRssHeavyPopouts({
      now: 43_000,
      popoutRssByWindowId: {
        [popout.popoutId]: 140
      }
    })

    expect(result).toMatchObject({
      success: true,
      closedWindowIds: [],
      blockedWindowIds: [],
      degradedWindowIds: [popout.popoutId],
      perPopoutLimitMb: 100,
      totalLimitMb: 500,
      totalRssMb: 140
    })
    expect(service.listPortPopouts()).toMatchObject({
      success: true,
      popouts: [
        expect.objectContaining({
          popoutId: popout.popoutId,
          port: 3002,
          pid: 2236,
          mode: 'browserwindow',
          bridgeState: 'connected'
        })
      ]
    })
  })

  it('keeps a fresh over-total BrowserWindow port popout alive during the RSS degrade grace window', async () => {
    const mainWindow = { webContents: { send: vi.fn() }, isDestroyed: () => false }
    const service = createRuntimeService(() => mainWindow as never, runtime as never)
    const serviceInternals = service as unknown as {
      store: { set: (key: string, value: unknown) => void }
    }
    serviceInternals.store.set('popouts', [])

    testPortTarget(3003, 2237)
    const popout = await service.openPortPopout({
      port: 3003,
      pid: 2237,
      trigger: 'click',
      mode: 'browserwindow'
    })
    service.handlePopoutBridgeMessage({ windowId: popout.popoutId, type: 'heartbeat', at: Date.now() })

    const result = service.closeRssHeavyPopouts({
      now: Date.now() + 5_000,
      popoutRssByWindowId: {
        [popout.popoutId]: 620
      }
    })

    expect(result).toMatchObject({
      success: true,
      closedWindowIds: [],
      blockedWindowIds: [],
      degradedWindowIds: [popout.popoutId],
      totalRssMb: 620
    })
    expect(service.listPortPopouts()).toMatchObject({
      success: true,
      popouts: [
        expect.objectContaining({
          popoutId: popout.popoutId,
          port: 3003,
          pid: 2237,
          mode: 'browserwindow',
          bridgeState: 'connected'
        })
      ]
    })
  })

  it('does not apply the lightweight port RSS eviction budget to an AI task work window', async () => {
    const task = { id: 'task-1', startTime: 1_000, identitySource: 'managed-terminal' }
    const service = createRuntimeService(() => null, {
      ...runtime,
      aiTaskTracker: {
        subscribeToCliOutputParser: () => () => undefined,
        getTaskById: (id: string) => id === task.id ? task : null
      }
    } as never)
    const serviceInternals = service as unknown as {
      store: { set: (key: string, value: unknown) => void }
    }
    serviceInternals.store.set('popouts', [])

    const popout = await service.createPopout({
      surface: 'ai-task-detail',
      targetId: `taskId:${task.id}#startedAt=${task.startTime}`,
      mode: 'browserwindow',
      route: '/panel/ai-task-detail',
      title: 'DevHub AI task'
    })
    service.handlePopoutBridgeMessage({ windowId: popout.windowId, type: 'heartbeat', at: Date.now() })

    const result = service.closeRssHeavyPopouts({
      now: Date.now() + 60_000,
      popoutRssByWindowId: {
        [popout.windowId]: 620
      }
    })

    expect(result).toMatchObject({
      success: true,
      closedWindowIds: [],
      blockedWindowIds: [],
      degradedWindowIds: [],
      totalRssMb: 0
    })
    expect(service.listPopouts()).toContainEqual(expect.objectContaining({
      windowId: popout.windowId,
      surface: 'ai-task-detail',
      bridgeState: 'connected'
    }))
  })

  it('checks BrowserWindow popout RSS release and reuses one shared-process baseline for a close batch', async () => {
    const previousFlag = process.env.DEVHUB_R8_POPOUT_RSS_ASSERT
    const electronApp = app as unknown as { getAppMetrics?: () => unknown[] }
    const previousGetAppMetrics = electronApp.getAppMetrics
    process.env.DEVHUB_R8_POPOUT_RSS_ASSERT = '1'
    const getAppMetrics = vi.fn(() => [
      { pid: 9010, memory: { workingSetSize: 96 * 1024 } }
    ])
    electronApp.getAppMetrics = getAppMetrics

    try {
      const service = createRuntimeService(() => null, runtime as never)
      const serviceInternals = service as unknown as {
        store: { set: (key: string, value: unknown) => void }
        popoutWindows: Map<string, { webContents: { getOSProcessId?: () => number } }>
      }
      serviceInternals.store.set('popouts', [])

      testPortTarget(3020, 3456)
      testPortTarget(3021, 3456)
      const first = await service.openPortPopout({
        port: 3020,
        pid: 3456,
        trigger: 'click',
        mode: 'browserwindow'
      })
      const second = await service.openPortPopout({
        port: 3021,
        pid: 3456,
        trigger: 'click',
        mode: 'browserwindow'
      })
      const firstWindow = serviceInternals.popoutWindows.get(first.popoutId)
      const secondWindow = serviceInternals.popoutWindows.get(second.popoutId)
      if (!firstWindow || !secondWindow) throw new Error('expected live popout windows')
      firstWindow.webContents.getOSProcessId = () => 9010
      secondWindow.webContents.getOSProcessId = () => 9010

      const closedAt = Date.now()
      const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(closedAt)
      try {
        getAppMetrics.mockClear()
        await service.closePortPopout({ popoutId: first.popoutId, reason: 'user' })
        await service.closePortPopout({ popoutId: second.popoutId, reason: 'user' })

        expect(getAppMetrics).toHaveBeenCalledTimes(1)
        for (const popoutId of [first.popoutId, second.popoutId]) {
          expect(service.runClosedPopoutRssReleaseCheck({
            windowId: popoutId,
            now: closedAt + 5_000,
            appMetrics: []
          })).toMatchObject({
            success: true,
            passed: true,
            windowId: popoutId,
            pid: 9010,
            status: 'released',
            reason: 'process-closed',
            rssBeforeMb: 96,
            rssAfterMb: null
          })
        }
      } finally {
        nowSpy.mockRestore()
      }
    } finally {
      if (previousFlag === undefined) {
        delete process.env.DEVHUB_R8_POPOUT_RSS_ASSERT
      } else {
        process.env.DEVHUB_R8_POPOUT_RSS_ASSERT = previousFlag
      }
      if (previousGetAppMetrics) {
        electronApp.getAppMetrics = previousGetAppMetrics
      } else {
        delete electronApp.getAppMetrics
      }
    }
  })

  it('allows only the exact renderer entry and never turns arbitrary popout window.open calls into external navigation', async () => {
    const previousRendererUrl = process.env.ELECTRON_RENDERER_URL
    process.env.ELECTRON_RENDERER_URL = 'http://localhost:5173'
    vi.mocked(shell.openExternal).mockClear()
    try {
      const service = createRuntimeService(() => null, runtime as never)
      ;(service as unknown as { store: { set: (key: string, value: unknown) => void } }).store.set('popouts', [])
      const popout = await service.createPopout({
        surface: 'port',
        targetId: 'port:3040:pid:2234',
        target: testPortTarget(3040),
        mode: 'browserwindow',
        route: '/monitor'
      })
      const popoutWindow = (service as unknown as {
        popoutWindows: Map<string, {
          webContents: {
            setWindowOpenHandler: ReturnType<typeof vi.fn>
            on: ReturnType<typeof vi.fn>
          }
        }>
      }).popoutWindows.get(popout.windowId)
      if (!popoutWindow) throw new Error('expected live popout window')

      const openHandler = popoutWindow.webContents.setWindowOpenHandler.mock.calls[0]?.[0] as ((details: { url: string }) => { action: string }) | undefined
      if (!openHandler) throw new Error('expected window-open handler')
      expect(openHandler({ url: 'https://example.com/docs' })).toEqual({ action: 'deny' })
      openHandler({ url: 'https://user:secret@example.com/docs' })
      openHandler({ url: 'file:///C:/Windows/System32/calc.exe' })
      expect(shell.openExternal).not.toHaveBeenCalled()

      const navigateHandler = popoutWindow.webContents.on.mock.calls.find(([event]) => event === 'will-navigate')?.[1] as ((event: { preventDefault: ReturnType<typeof vi.fn> }, url: string) => void) | undefined
      if (!navigateHandler) throw new Error('expected navigation handler')
      const allowedEvent = { preventDefault: vi.fn() }
      navigateHandler(allowedEvent, 'http://localhost:5173/index.html?target=3040')
      expect(allowedEvent.preventDefault).not.toHaveBeenCalled()

      for (const url of [
        'http://localhost:5173/monitor.html',
        'http://localhost:5173.evil.test/index.html',
        'https://example.com/index.html',
        'file:///C:/Windows/System32/calc.exe'
      ]) {
        const event = { preventDefault: vi.fn() }
        navigateHandler(event, url)
        expect(event.preventDefault).toHaveBeenCalledTimes(1)
      }
      service.dispose()
    } finally {
      if (previousRendererUrl === undefined) delete process.env.ELECTRON_RENDERER_URL
      else process.env.ELECTRON_RENDERER_URL = previousRendererUrl
    }
  })

  it('allows only the exact packaged renderer file entry', async () => {
    const previousRendererUrl = process.env.ELECTRON_RENDERER_URL
    delete process.env.ELECTRON_RENDERER_URL
    try {
      const service = createRuntimeService(() => null, runtime as never)
      ;(service as unknown as { store: { set: (key: string, value: unknown) => void } }).store.set('popouts', [])
      const popout = await service.createPopout({
        surface: 'port',
        targetId: 'port:3041:pid:2234',
        target: testPortTarget(3041),
        mode: 'browserwindow',
        route: '/monitor'
      })
      const popoutWindow = (service as unknown as {
        popoutWindows: Map<string, {
          loadFile: ReturnType<typeof vi.fn>
          webContents: { on: ReturnType<typeof vi.fn> }
        }>
      }).popoutWindows.get(popout.windowId)
      if (!popoutWindow) throw new Error('expected live popout window')
      const rendererPath = popoutWindow.loadFile.mock.calls[0]?.[0] as string | undefined
      const navigateHandler = popoutWindow.webContents.on.mock.calls.find(([event]) => event === 'will-navigate')?.[1] as ((event: { preventDefault: ReturnType<typeof vi.fn> }, url: string) => void) | undefined
      if (!rendererPath || !navigateHandler) throw new Error('expected packaged renderer navigation contract')

      const allowedEvent = { preventDefault: vi.fn() }
      navigateHandler(allowedEvent, `${pathToFileURL(rendererPath).href}?target=3041`)
      expect(allowedEvent.preventDefault).not.toHaveBeenCalled()
      const blockedEvent = { preventDefault: vi.fn() }
      navigateHandler(blockedEvent, pathToFileURL(join(rendererPath, '..', 'monitor.html')).href)
      expect(blockedEvent.preventDefault).toHaveBeenCalledTimes(1)
      service.dispose()
    } finally {
      if (previousRendererUrl === undefined) delete process.env.ELECTRON_RENDERER_URL
      else process.env.ELECTRON_RENDERER_URL = previousRendererUrl
    }
  })

  it('installs a strict CSP header on the shared popout session', () => {
    const previousRendererUrl = process.env.ELECTRON_RENDERER_URL
    delete process.env.ELECTRON_RENDERER_URL
    try {
      createRuntimeService(() => null, runtime as never)
      const popoutSession = vi.mocked(session.fromPartition).mock.results[0]?.value as {
        webRequest: { onHeadersReceived: ReturnType<typeof vi.fn> }
      } | undefined
      if (!popoutSession) throw new Error('persist:popouts test session was not created')
      const listener = popoutSession.webRequest.onHeadersReceived.mock.calls[0]?.[0] as ((
        details: { responseHeaders?: Record<string, string[]> },
        callback: (response: { responseHeaders: Record<string, string[]> }) => void
      ) => void) | undefined
      if (!listener) throw new Error('popout CSP listener was not registered')

      const callback = vi.fn()
      listener({
        responseHeaders: {
          'X-Existing': ['1'],
          'content-security-policy': ["default-src *; script-src * 'unsafe-inline'"]
        }
      }, callback)

      const response = callback.mock.calls[0]?.[0] as { responseHeaders: Record<string, string[]> } | undefined
      const csp = response?.responseHeaders['Content-Security-Policy']?.[0]
      expect(response?.responseHeaders['X-Existing']).toEqual(['1'])
      expect(response?.responseHeaders['content-security-policy']).toBeUndefined()
      expect(csp).toContain("default-src 'self'")
      expect(csp).toContain("script-src 'self'")
      expect(csp).toContain("worker-src 'self' blob:")
      expect(csp).toContain("object-src 'none'")
      expect(csp).toContain("frame-src 'none'")
      expect(csp).toContain("base-uri 'self'")
      expect(csp).toContain("form-action 'none'")
      expect(csp).not.toContain("'unsafe-eval'")
    } finally {
      if (previousRendererUrl === undefined) delete process.env.ELECTRON_RENDERER_URL
      else process.env.ELECTRON_RENDERER_URL = previousRendererUrl
    }
  })

  it('allows the Vite inline react-refresh preamble in the dev popout CSP so panel popouts boot', () => {
    const previousRendererUrl = process.env.ELECTRON_RENDERER_URL
    process.env.ELECTRON_RENDERER_URL = 'http://localhost:5173'
    try {
      createRuntimeService(() => null, runtime as never)
      const popoutSession = vi.mocked(session.fromPartition).mock.results[0]?.value as {
        webRequest: { onHeadersReceived: ReturnType<typeof vi.fn> }
      } | undefined
      if (!popoutSession) throw new Error('dev popout CSP test session was not created')
      const listener = popoutSession.webRequest.onHeadersReceived.mock.calls[0]?.[0] as ((
        details: { responseHeaders?: Record<string, string[]> },
        callback: (response: { responseHeaders: Record<string, string[]> }) => void
      ) => void) | undefined
      if (!listener) throw new Error('popout CSP listener was not registered')

      const callback = vi.fn()
      listener({ responseHeaders: {} }, callback)
      const response = callback.mock.calls[0]?.[0] as { responseHeaders: Record<string, string[]> } | undefined
      const csp = response?.responseHeaders['Content-Security-Policy']?.[0]

      // Without 'unsafe-inline' the inline react-refresh preamble is blocked and the
      // detached panel renders blank ("clicked detach, nothing happened").
      expect(csp).toContain("script-src 'self' 'unsafe-inline' 'unsafe-eval'")
      expect(csp).toContain("connect-src 'self' http://localhost:* http://127.0.0.1:* ws://localhost:* ws://127.0.0.1:*")
    } finally {
      if (previousRendererUrl === undefined) delete process.env.ELECTRON_RENDERER_URL
      else process.env.ELECTRON_RENDERER_URL = previousRendererUrl
    }
  })

  it('detects Cursor and Copilot window-title signals from scanner cache', () => {
    const auditSpy = vi.spyOn(auditLogger, 'log')
    const service = createRuntimeService(() => null, {
      scannerCache: {
        getSnapshot: () => ({
          windows: { data: [
            { hwnd: 31, title: 'Cursor - Editing main.ts', processName: 'Cursor.exe', pid: 301, className: 'Chrome_WidgetWin_1', rect: { x: 0, y: 0, width: 100, height: 100 }, isVisible: true, isMinimized: false, isSystemWindow: false },
            { hwnd: 32, title: 'Visual Studio Code - main.ts (Copilot suggesting)', processName: 'Code.exe', pid: 302, className: 'Chrome_WidgetWin_1', rect: { x: 0, y: 0, width: 100, height: 100 }, isVisible: true, isMinimized: false, isSystemWindow: false }
          ] },
          aiTasks: { data: [] },
          systemSummary: {}
        })
      }
    } as never)

    const status = service.cursorCopilotStatus()

    expect(status.signals).toHaveLength(2)
    expect(status.signals[0].source).toBe('window-title')
    expect(status.signals[0].titleHash).toHaveLength(16)
    expect(status.confidence).toBeGreaterThanOrEqual(0.5)
    expect(auditSpy).toHaveBeenCalledWith('cli:cursor-copilot-title-signal', expect.objectContaining({
      titleHash: expect.any(String),
      hwnd: expect.any(Number),
      pid: expect.any(Number),
      processName: expect.any(String)
    }), 'success', undefined)
    expect(auditSpy.mock.calls.some(([action, target]) => action === 'cli:cursor-copilot-title-signal' && Object.prototype.hasOwnProperty.call(target, 'rawTitle'))).toBe(false)
    expect(() => service.reloadTitleRules({ rules: [{ tool: 'cursor', regex: 'Cursor Waiting', phase: 'thinking', confidence: 0.6 }] })).toThrow('E_PERMISSION')
    expect(service.reloadTitleRules({ rules: [{ tool: 'cursor', regex: 'Cursor Waiting', phase: 'thinking', confidence: 0.6 }], confirmedBy: 'vitest' })).toMatchObject({ success: true, confirmedBy: 'vitest' })
    auditSpy.mockRestore()
  })


  it('locks, saves, rejects cyclic CSV writes, and protects external mtime changes', async () => {
    const userData = await mkdtemp(join(tmpdir(), 'devhub-csv-editor-'))
    vi.mocked(app.getPath).mockImplementation(() => userData)
    const csvPath = join(userData, 'tasks.csv')
    const originalRows = [
      csvRow({ taskId: 'A', taskName: 'Root A', dependsOn: '' }),
      csvRow({ taskId: 'B', taskName: 'Child B', dependsOn: 'after:A' }),
      csvRow({ taskId: 'C', taskName: 'Child C', dependsOn: 'after:B' })
    ]
    await writeFile(csvPath, csvDocument(originalRows), 'utf8')
    const mainWindow = {
      isDestroyed: vi.fn(() => false),
      webContents: {
        send: vi.fn()
      }
    }
    const service = createRuntimeService(() => mainWindow as never, runtime as never)
    const auditSpy = vi.spyOn(auditLogger, 'log').mockImplementation(() => undefined)

    try {
      const lockPath = `${csvPath}.lock`
      await writeFile(lockPath, JSON.stringify({
        csvPath,
        lockPath,
        ownerPid: process.pid + 10_000,
        owner: 'other-devhub',
        token: randomUUID(),
        lockedAt: Date.now(),
        expiresAt: Date.now() + 600_000
      }), 'utf8')
      const blocked = await service.lockCsv({ csvPath, confirmedBy: 'vitest' })
      expect(blocked.acquired).toBe(false)
      expect(auditSpy).toHaveBeenCalledWith('csv:lock-conflict', expect.objectContaining({ csvPath, confirmedBy: 'vitest' }), 'refused', 'E_CSV_LOCKED')
      await rm(lockPath, { force: true })

      const locked = await service.lockCsv({ csvPath, confirmedBy: 'vitest' })
      expect(locked.acquired).toBe(true)
      expect(locked.rows.map(row => row.taskId)).toEqual(['A', 'B', 'C'])
      expect(auditSpy).toHaveBeenCalledWith('csv:dag-editor-open', expect.objectContaining({ csvPath, rowCount: 3, confirmedBy: 'vitest' }), 'success', undefined)

      const editedRows = locked.rows.map(row => row.taskId === 'B' ? { ...row, priority: 'P0' as const } : row)
      const saved = await service.saveCsv({ csvPath, rows: editedRows, expectedMtimeMs: locked.mtimeMs ?? undefined, confirmedBy: 'vitest' })
      expect(saved.success).toBe(true)
      expect(await readFile(csvPath, 'utf8')).toContain('P0')
      expect(auditSpy).toHaveBeenCalledWith('csv:save', expect.objectContaining({ csvPath, rowCount: 3, confirmedBy: 'vitest' }), 'success')

      const beforeCycleContent = await readFile(csvPath, 'utf8')
      const cyclicRows = editedRows.map(row => row.taskId === 'A' ? { ...row, dependsOn: 'after:C' } : row)
      const cycle = await service.saveCsv({ csvPath, rows: cyclicRows, expectedMtimeMs: saved.mtimeMs, confirmedBy: 'vitest' })
      expect(cycle.success).toBe(false)
      expect(cycle.cycleDetected).toBe(true)
      expect(await readFile(csvPath, 'utf8')).toBe(beforeCycleContent)
      expect(auditSpy).toHaveBeenCalledWith('csv:cycle-attempt', expect.objectContaining({ csvPath, rowCount: 3, confirmedBy: 'vitest' }), 'refused', 'E_DAG_CYCLE')

      await new Promise(resolve => setTimeout(resolve, 20))
      await writeFile(csvPath, csvDocument([csvRow({ taskId: 'A', taskName: 'Externally edited' })]), 'utf8')
      const externalMtimeMs = Math.trunc((await stat(csvPath)).mtimeMs)
      expect(externalMtimeMs).not.toBe(saved.mtimeMs)
      await waitUntil(() => mainWindow.webContents.send.mock.calls.some(([channel, payload]) => (
        channel === 'csv:external-change-stream'
        && payload?.csvPath === csvPath
        && payload?.kind === 'change'
        && payload?.expectedMtimeMs === saved.mtimeMs
        && payload?.observedMtimeMs === externalMtimeMs
      )), 5000)
      expect(auditSpy).toHaveBeenCalledWith('csv:external-modify', expect.objectContaining({ csvPath, expectedMtimeMs: saved.mtimeMs, observedMtimeMs: externalMtimeMs }), 'success')
      const conflict = await service.saveCsv({ csvPath, rows: editedRows, expectedMtimeMs: saved.mtimeMs, confirmedBy: 'vitest' })
      expect(conflict.success).toBe(false)
      expect(conflict.error).toBe('E_INTEGRITY_FAIL')
      expect(auditSpy).toHaveBeenCalledWith('csv:save', expect.objectContaining({ csvPath, rowCount: 3, confirmedBy: 'vitest' }), 'refused', 'E_INTEGRITY_FAIL')

      const released = await service.unlockCsv({ csvPath, confirmedBy: 'vitest' })
      expect(released.released).toBe(true)
      expect(auditSpy).toHaveBeenCalledWith('csv:dag-editor-close', expect.objectContaining({ csvPath, released: true, confirmedBy: 'vitest' }), 'success', undefined)
    } finally {
      auditSpy.mockRestore()
      service.dispose()
      await rm(userData, { recursive: true, force: true })
    }
  })

  it('stores and deletes real CSV node templates with duplicate-name protection', () => {
    const service = createRuntimeService(() => null, runtime as never)
    expect(service.listCsvTemplates({ source: 'builtin' })).toHaveLength(BUILTIN_NODE_TEMPLATES.length)
    expect(service.listCsvTemplates({ source: 'builtin' }).map(template => template.name)).toEqual(['PR 描述', 'commit', '修 bug', '写测试', '代码评审'])
    const saved = service.saveCsvTemplate({ name: 'code-review-block', rowTemplate: csvRow({ taskId: 'template-A' }), confirmedBy: 'vitest' })
    expect(saved.template.name).toBe('code-review-block')
    expect(service.listCsvTemplates({ source: 'user' })).toHaveLength(1)
    expect(service.listCsvTemplates()).toHaveLength(BUILTIN_NODE_TEMPLATES.length + 1)
    expect(() => service.saveCsvTemplate({ name: 'code-review-block', rowTemplate: csvRow({ taskId: 'template-B' }), confirmedBy: 'vitest' })).toThrow('E_VALIDATION')
    expect(service.deleteCsvTemplate({ id: saved.template.id, confirmedBy: 'vitest' }).deleted).toBe(1)
    expect(service.listCsvTemplates({ source: 'user' })).toHaveLength(0)
    expect(service.listCsvTemplates({ source: 'builtin' })).toHaveLength(BUILTIN_NODE_TEMPLATES.length)
  })

  it('stores SQLite-backed signal misreports, explains diagnostics, rate-limits duplicates, and resets learned weights', async () => {
    const userData = await mkdtemp(join(tmpdir(), 'devhub-misreport-'))
    vi.mocked(app.getPath).mockImplementation(() => userData)
    const auditSpy = vi.spyOn(auditLogger, 'log').mockImplementation(() => undefined)
    const service = createRuntimeService(() => null, runtime as never)
    const now = 150_000

    service.fuseSignals({
      instanceId: 'ai-2',
      now,
      samples: [
        { source: 'cli_parse', rawValue: 0.05, confidence: 0.9, ts: now },
        { source: 'window_title', rawValue: 0.02, confidence: 0.5, ts: now }
      ]
    })

    try {
      const response = service.reportMisreport({ instanceId: 'ai-2', kind: 'false-idle', expectedTaskState: 'running', userNote: 'token=secret vitest note', confirmedBy: 'vitest' })
      expect(response.id).toMatch(/[0-9a-f-]{36}/)
      expect(response.weightAdjustments.every(item => Math.abs(item.delta) <= 0.05)).toBe(true)
      expect(response.weightAdjustments.some(item => item.source === 'cli_parse' && item.delta > 0)).toBe(true)
      expect(service.listMisreports().some(item => item.instanceId === 'ai-2' && item.kind === 'false-idle')).toBe(true)
      expect(service.diagnosticExplain({ instanceId: 'ai-2' }).topReasons.length).toBeLessThanOrEqual(5)
      expect(() => service.reportMisreport({ instanceId: 'ai-2', kind: 'false-idle', expectedTaskState: 'running' })).toThrow('E_RATE_LIMITED')
      expect(service.resetLearnedWeights({ confirmedBy: 'vitest' }).profileResetTo).toBe('default')
      expect(service.fusionConfig().profileId).toBe('default')
      expect(auditSpy).toHaveBeenCalledWith('ai:report-misreport', expect.objectContaining({
        id: response.id,
        instanceId: 'ai-2',
        kind: 'false-idle'
      }), 'success')
      expect(auditSpy).toHaveBeenCalledWith('ai:reset-learned-weights', expect.objectContaining({ profileResetTo: 'default' }), 'success')
    } finally {
      service.dispose()
      auditSpy.mockRestore()
      await rm(userData, { recursive: true, force: true })
    }
  })

  it('persists recovery reports and dismisses them by id', async () => {
    const service = createRuntimeService(() => null, runtime as never)
    const report = await service.recoveryScan()

    expect(report.reportId).toMatch(/^recovery-/)
    expect(service.recoveryReport().some(item => item.reportId === report.reportId)).toBe(true)
    expect(service.dismissRecoveryReport({ reportId: report.reportId }).success).toBe(true)
    expect(service.recoveryReport().some(item => item.reportId === report.reportId)).toBe(false)
  })

  it('records and stops replayable operator sessions without exporting fake artifacts', () => {
    const service = createRuntimeService(() => null, runtime as never)

    expect(() => service.startRecording({ label: 'vitest' })).toThrow('E_PERMISSION')
    const recording = service.startRecording({ label: 'vitest', source: 'system', confirmedBy: 'vitest' })
    expect(recording.status).toBe('recording')
    expect(service.stopRecording({ sessionId: recording.sessionId, confirmedBy: 'vitest' })?.status).toBe('stopped')
    expect(service.getRecordingManifest({ sessionId: recording.sessionId }).success).toBe(true)

    const replay = service.startReplay({ sessionId: recording.sessionId, confirmedBy: 'vitest' })
    expect(service.seekReplay({ replayId: replay.replayId, cursorMs: 50 })?.cursorMs).toBe(50)
  })

  it('persists spec-22 recording manifests and captures parsed stdout through the runtime bridge', async () => {
    const userData = await mkdtemp(join(tmpdir(), 'devhub-r8c-recording-'))
    const cwd = await mkdtemp(join(tmpdir(), 'devhub-r8c-recording-cwd-'))
    vi.mocked(app.getPath).mockImplementation(() => userData)
    try {
      const service = createRuntimeService(() => null, runtime as never)
      service.setFeatureFlag({ flag: 'R8.C.recording.engine', value: true, confirmedBy: 'vitest' })
      const sessionId = randomUUID()
      const starting = service.startRecording({
        sessionId,
        taskId: 'runtime-recording',
        cwd,
        enabledStreams: ['stdout', 'stdin'],
        confirmedBy: 'vitest'
      })
      expect(service.holdDrainedRuntime()).toBeNull()
      const manifest = await starting
      expect(service.holdDrainedRuntime()).toBeNull()

      service.parseCliChunk({ tool: 'codex', stream: 'stdout', chunk: 'real stdout line', sessionId, strategy: 'line' })
      await waitForRecordingEvent(async () => (await service.getRecordingEvents({ recordingId: manifest.recordingId, kind: 'stdout' })).length > 0)
      await service.stopRecording({ recordingId: manifest.recordingId, confirmedBy: 'vitest' })
      const drained = service.holdDrainedRuntime()
      expect(drained).not.toBeNull()
      drained?.()

      const listed = await service.listRecordings({ sessionId })
      expect(listed).toHaveLength(1)
      const events = await service.getRecordingEvents({ recordingId: manifest.recordingId, kind: 'stdout' })
      expect(events[0]?.kind).toBe('stdout')
      const replayState = await service.getRecordingReplayState({ recordingId: manifest.recordingId, cursorTs: Date.now(), speed: 2 })
      const eventWindow = await service.getRecordingEventsWindow({ recordingId: manifest.recordingId, sinceTs: replayState.startedAtAbsTs, untilTs: replayState.endedAtAbsTs, kinds: ['stdout'] })
      const cast = await service.getRecordingCast({ recordingId: manifest.recordingId })
      expect(replayState.recordingId).toBe(manifest.recordingId)
      expect(eventWindow.some(event => event.kind === 'stdout')).toBe(true)
      expect(cast.cast.events.some(event => event[2] === 'real stdout line')).toBe(true)
      const castPath = join(userData, 'runtime.cast')
      await service.exportRecordingAsciinema({ recordingId: manifest.recordingId, outPath: castPath })
      expect((await readFile(castPath, 'utf8')).split('\n')[0]).toContain('"version":2')
      expect(await service.deleteRecording({ recordingId: manifest.recordingId, confirmedBy: 'vitest' })).toEqual({ deleted: true })
    } finally {
      const cleanupService = createRuntimeService(() => null, runtime as never)
      cleanupService.setFeatureFlag({ flag: 'R8.C.recording.engine', value: true, confirmedBy: 'vitest-restore' })
      await rm(userData, { recursive: true, force: true })
      await rm(cwd, { recursive: true, force: true })
    }
  })

  it('honors spec-22 recording engine and optional stream feature flags', async () => {
    const userData = await mkdtemp(join(tmpdir(), 'devhub-r8c-recording-flags-'))
    const cwd = await mkdtemp(join(tmpdir(), 'devhub-r8c-recording-flags-cwd-'))
    vi.mocked(app.getPath).mockImplementation(() => userData)
    try {
      const service = createRuntimeService(() => null, runtime as never)
      service.setFeatureFlag({ flag: 'R8.C.recording.engine', value: true, confirmedBy: 'vitest' })
      service.setFeatureFlag({ flag: 'R8.C.recording.engine.screenshot', value: true, confirmedBy: 'vitest' })
      service.setFeatureFlag({ flag: 'R8.C.recording.engine.screenshot', value: false, confirmedBy: 'vitest' })
      const manifest = await service.startRecording({
        sessionId: randomUUID(),
        taskId: 'runtime-recording-flags',
        cwd,
        enabledStreams: ['stdout', 'screenshot', 'fs', 'git-diff'],
        confirmedBy: 'vitest'
      })

      expect(manifest.enabledStreams).toEqual(['stdout', 'fs', 'git-diff'])
      await service.stopRecording({ recordingId: manifest.recordingId, confirmedBy: 'vitest' })
      service.setFeatureFlag({ flag: 'R8.C.recording.engine', value: false, confirmedBy: 'vitest' })
      expect(() => service.startRecording({ label: 'disabled', source: 'system', confirmedBy: 'vitest' })).toThrow('E_FEATURE_DISABLED:R8.C.recording.engine')
    } finally {
      const cleanupService = createRuntimeService(() => null, runtime as never)
      cleanupService.setFeatureFlag({ flag: 'R8.C.recording.engine', value: true, confirmedBy: 'vitest-restore' })
      cleanupService.setFeatureFlag({ flag: 'R8.C.recording.engine.screenshot', value: true, confirmedBy: 'vitest-restore' })
      await rm(userData, { recursive: true, force: true })
      await rm(cwd, { recursive: true, force: true })
    }
  })

  it('builds spec-26 attached flow from real task and recording events with default 30min window', async () => {
    const userData = await mkdtemp(join(tmpdir(), 'devhub-r8c-flow-'))
    const cwd = await mkdtemp(join(tmpdir(), 'devhub-r8c-flow-cwd-'))
    vi.mocked(app.getPath).mockImplementation(() => userData)
    const service = createRuntimeService(() => null, runtime as never)
    try {
      service.enqueueCsvRow({ id: 'flow-failed', group: 'flow-failed-session', tool: 'codex', prompt: 'real failed task', retries: 0 })
      const failed = service.startReadyTasks({ sessionId: 'flow-failed-session', concurrent: 1 }).started[0]
      service.completeTaskRun({ runId: failed.runId, exitCode: 1, errorCode: 'E_FLOW_REAL' })
      service.enqueueCsvRow({ id: 'flow-retry', group: 'flow-retry-session', tool: 'codex', prompt: 'real retry task', retries: 1 })
      const retried = service.startReadyTasks({ sessionId: 'flow-retry-session', concurrent: 1 }).started[0]
      service.completeTaskRun({ runId: retried.runId, exitCode: 1, errorCode: 'E_RETRY_REAL' })

      const sessionId = randomUUID()
      const manifest = await service.startRecording({ sessionId, taskId: 'flow-recording', cwd, enabledStreams: ['stdout'], confirmedBy: 'vitest' })
      service.parseCliChunk({ tool: 'codex', stream: 'stdout', chunk: 'flow real stdout', sessionId, strategy: 'line' })
      await waitForRecordingEvent(async () => (await service.getRecordingEvents({ recordingId: manifest.recordingId, kind: 'stdout' })).length > 0)
      await service.stopRecording({ recordingId: manifest.recordingId, confirmedBy: 'vitest' })

      const snapshot = await service.getAttachedFlow({ scope: 'runtime' })
      expect(snapshot.windowMs).toBe(1800000)
      expect(snapshot.toTs - snapshot.fromTs).toBeLessThanOrEqual(1800000)
      expect(snapshot.nodes.some(node => node.kind === 'task-fail' && node.errorCode === 'E_FLOW_REAL')).toBe(true)
      expect(snapshot.nodes.some(node => node.kind === 'task-retry')).toBe(true)
      expect(snapshot.nodes.some(node => node.meta.source === 'recording')).toBe(true)
      expect(snapshot.stats.failCount).toBeGreaterThanOrEqual(1)
      expect(snapshot.stats.retryCount).toBeGreaterThanOrEqual(1)

      const stats = await service.flowScopedStats({ scope: 'runtime' })
      expect(stats.totalEvents).toBeGreaterThanOrEqual(snapshot.stats.totalEvents)
      const exported = await service.exportFlowTimeline({ scope: 'runtime', format: 'mermaid-sequence' })
      expect(exported.content).toMatch(/^sequenceDiagram/)
      expect(exported.content).toContain('participant')
    } finally {
      service.dispose()
      await rm(userData, { recursive: true, force: true })
      await rm(cwd, { recursive: true, force: true })
    }
  })

  it('streams spec-26 attached flow events through a real WebContents subscriber', async () => {
    const userData = await mkdtemp(join(tmpdir(), 'devhub-r8c-flow-stream-'))
    vi.mocked(app.getPath).mockImplementation(() => userData)
    const send = vi.fn()
    const sender = {
      id: 26026,
      isDestroyed: () => false,
      send,
      once: vi.fn(),
      removeListener: vi.fn()
    }
    const service = createRuntimeService(() => null, runtime as never)
    try {
      const response = service.subscribeFlowEventStream(sender as never, {
        subscriberId: 'flow-vitest',
        request: { scope: 'runtime' },
        intervalMs: 500
      })
      expect(response).toEqual({ success: true, subscriberId: 'flow-vitest' })
      await waitUntil(() => send.mock.calls.some(([channel]) => channel === 'flow:event-stream'), 3000)

      service.enqueueCsvRow({ id: 'flow-stream-failed', group: 'flow-stream-session', tool: 'codex', prompt: 'real stream failure', retries: 0 })
      const started = service.startReadyTasks({ sessionId: 'flow-stream-session', concurrent: 1 }).started[0]
      service.completeTaskRun({ runId: started.runId, exitCode: 1, errorCode: 'E_FLOW_STREAM' })

      await waitUntil(() => send.mock.calls.some(([channel, payload]) =>
        channel === 'flow:event-stream'
        && payload?.subscriberId === 'flow-vitest'
        && payload?.appendedNodes?.some((node: { errorCode?: string | null }) => node.errorCode === 'E_FLOW_STREAM')
      ), 4000)
      expect(service.unsubscribeFlowEventStream({ subscriberId: 'flow-vitest' })).toEqual({ success: true, subscriberId: 'flow-vitest' })
      expect(sender.removeListener).toHaveBeenCalledWith('destroyed', sender.once.mock.calls[0]?.[1])
    } finally {
      service.dispose()
      await rm(userData, { recursive: true, force: true })
    }
  })

  it('keeps permission reset behind explicit operator confirmation', () => {
    const service = createRuntimeService(() => null, runtime as never)

    expect(service.listPermissionAllowlist()).toEqual(expect.any(Array))
    expect(() => service.resetPermissions({})).toThrow('E_PERMISSION')
    expect(service.resetPermissions({ confirmedBy: 'vitest' }).success).toBe(true)
  })

  it('creates classified local backup artifacts with manifest hashes and secret redaction', async () => {
    const userData = await mkdtemp(join(tmpdir(), 'devhub-r8-backup-'))
    vi.mocked(app.getPath).mockImplementation(() => userData)
    const skillDir = join(userData, 'skills', 'secret-skill')
    await mkdir(skillDir, { recursive: true })
    await writeFile(join(skillDir, 'SKILL.md'), [
      '---',
      "schemaVersion: '1.0'",
      'name: secret-skill',
      'displayName: Secret Skill',
      'version: 1.0.0',
      'description: Secret skill for backup redaction checks.',
      'scriptPath: script.js',
      'runtime: node',
      'permissions: []',
      '---',
      'Use tok-secret12345 and AKIAABCDEFGHIJKLMNOP only for redaction checks.'
    ].join('\n'), 'utf8')
    const secretStore = {
      ...appStore,
      getSettings: vi.fn(() => ({
        appearance: { theme: 'dark' },
        scan: {},
        process: {},
        notification: {},
        window: {},
        advanced: { apiKey: 'sk-realistic12345', token: 'tok-realistic12345', jwt: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature12345' },
        firstLaunchDone: true
      })),
      getProjects: vi.fn(() => [])
    }
    const service = createRuntimeServiceWithStore(secretStore as never, () => null, runtime as never)

    try {
      const bundle = await service.createBackup({ categories: ['settings', 'csv-tasks', 'skills', 'audit-log'] })
      const manifestText = await readFile(join(bundle.path, 'manifest.json'), 'utf8')
      const manifest = JSON.parse(manifestText) as { categories: Array<{ category: string; sha256: string; relativePath: string }>; redactedFields: string[]; zipPath: string }
      const settingsContent = await readFile(join(bundle.path, 'settings', 'store.json'), 'utf8')
      const skillsContent = await readFile(join(bundle.path, 'skills', 'skills.json'), 'utf8')
      if (!bundle.zipPath) throw new Error('zipPath missing from classified backup')
      const zipContent = await readFile(bundle.zipPath)

      expect(manifest.categories).toHaveLength(4)
      expect(manifest.categories.every(entry => /^[a-f0-9]{64}$/.test(entry.sha256))).toBe(true)
      expect(manifest.zipPath).toBe(bundle.zipPath)
      expect(zipContent.subarray(0, 4).toString('hex')).toBe('504b0304')
      expect(manifest.redactedFields.length).toBeGreaterThan(0)
      expect(`${settingsContent}\n${skillsContent}`).not.toMatch(/sk-realistic|tok-realistic|AKIAABCDEFGHIJKLMNOP|eyJhbGci/)
    } finally {
      await rm(userData, { recursive: true, force: true })
    }
  })

  it('lists local data ownership paths, browses real entries, and exports a real archive', async () => {
    const userData = await mkdtemp(join(tmpdir(), 'devhub-r8-data-ownership-'))
    vi.mocked(app.getPath).mockImplementation(() => userData)
    const skillDir = join(userData, 'skills', 'data-owned-skill')
    const csvDir = join(userData, 'tasks')
    await mkdir(skillDir, { recursive: true })
    await mkdir(csvDir, { recursive: true })
    await writeFile(join(userData, 'devhub-config.json'), '{"appearance":{"theme":"dark"}}\n', 'utf8')
    await writeFile(join(skillDir, 'SKILL.md'), 'name: data-owned-skill\nruntime: node\n', 'utf8')
    await writeFile(join(csvDir, 'example.csv'), csvDocument([csvRow({ taskId: 'data-owner-row' })]), 'utf8')
    const service = createRuntimeService(() => null, runtime as never)

    try {
      const paths = await service.listDataOwnershipPaths()
      const rootsById = new Map(paths.roots.map(root => [root.rootId, root]))

      expect(rootsById.get('user-data')).toMatchObject({ exists: true, kind: 'directory', sensitive: true, exportable: false })
      expect(rootsById.get('settings-store')).toMatchObject({ exists: true, kind: 'file', sensitive: true, exportable: true })
      expect(rootsById.get('skills')).toMatchObject({ exists: true, kind: 'directory', sensitive: true, exportable: true })
      expect(rootsById.get('csv-tasks')).toMatchObject({ exists: true, kind: 'directory', sensitive: true, exportable: true })
      expect(rootsById.get('skills')?.fileCount).toBeGreaterThanOrEqual(1)
      expect(rootsById.get('skills')?.sizeBytes).toBeGreaterThan(0)

      const rootEntries = await service.listDataOwnershipEntries({ rootId: 'skills' })
      expect(rootEntries).toMatchObject({
        rootId: 'skills',
        kind: 'directory',
        exists: true,
        entriesTruncated: false
      })
      expect(rootEntries.entries).toEqual(expect.arrayContaining([
        expect.objectContaining({ name: 'data-owned-skill', kind: 'directory', relativePath: 'data-owned-skill' })
      ]))

      const skillEntries = await service.listDataOwnershipEntries({ rootId: 'skills', relativePath: 'data-owned-skill' })
      expect(skillEntries.entries).toEqual(expect.arrayContaining([
        expect.objectContaining({ name: 'SKILL.md', kind: 'file', relativePath: join('data-owned-skill', 'SKILL.md') })
      ]))
      await expect(service.listDataOwnershipEntries({ rootId: 'skills', relativePath: '../outside' })).rejects.toThrow('E_DATA_OWNERSHIP_PATH_OUT_OF_SCOPE')

      const bundle = await service.exportDataOwnershipArchive({ confirmedBy: 'vitest' })
      if (!bundle.zipPath) throw new Error('zipPath missing from data ownership export')
      const zipContent = await readFile(bundle.zipPath)
      expect((await stat(bundle.path)).isDirectory()).toBe(true)
      expect(zipContent.subarray(0, 4).toString('hex')).toBe('504b0304')
      expect(bundle.categories?.map(entry => entry.category).sort()).toEqual(['audit-log', 'csv-tasks', 'settings', 'skills'])
    } finally {
      service.dispose()
      await removePathWithRetry(userData)
    }
  })

  it('restores selected backup categories only after sha256 verification and pre-restore snapshot', async () => {
    const userData = await mkdtemp(join(tmpdir(), 'devhub-r8-restore-'))
    vi.mocked(app.getPath).mockImplementation(() => userData)
    await writeFile(join(userData, 'devhub-config.json'), '{"before":"restore"}\n', 'utf8')
    const updateSettings = vi.fn()
    const restoreStore = {
      ...appStore,
      getSettings: vi.fn(() => ({
        appearance: { theme: 'system' },
        scan: {},
        process: {},
        notification: {},
        window: {},
        advanced: {},
        firstLaunchDone: true
      })),
      getProjects: vi.fn(() => []),
      updateSettings
    }
    const service = createRuntimeServiceWithStore(restoreStore as never, () => null, runtime as never)

    try {
      const bundle = await service.createBackup({ categories: ['settings', 'csv-tasks'] })
      if (!bundle.backupId) throw new Error('backupId missing from classified backup')
      const result = await service.restoreBackup({
        backupId: bundle.backupId,
        categoriesToRestore: ['settings'],
        conflictPolicy: 'overwrite',
        preRestoreSnapshot: true,
        confirmedBy: 'vitest'
      })
      if (!('preRestoreSnapshotId' in result)) throw new Error('classified restore result missing preRestoreSnapshotId')

      expect(result.success).toBe(true)
      expect(result.preRestoreSnapshotId).toEqual(expect.any(String))
      expect(result.restored.map(item => item.category)).toEqual(['settings'])
      expect(result.skipped).toContain('csv-tasks')
      expect(updateSettings).toHaveBeenCalledWith(expect.objectContaining({ appearance: { theme: 'system' } }))
    } finally {
      await rm(userData, { recursive: true, force: true })
    }
  })

  it('rejects tampered classified backup files before restore mutates state', async () => {
    const userData = await mkdtemp(join(tmpdir(), 'devhub-r8-tamper-'))
    vi.mocked(app.getPath).mockImplementation(() => userData)
    const updateSettings = vi.fn()
    const service = createRuntimeServiceWithStore({ ...appStore, updateSettings } as never, () => null, runtime as never)

    try {
      const bundle = await service.createBackup({ categories: ['settings'] })
      if (!bundle.backupId) throw new Error('backupId missing from classified backup')
      await writeFile(join(bundle.path, 'settings', 'store.json'), '{"tampered":true}\n', 'utf8')

      await expect(service.restoreBackup({
        backupId: bundle.backupId,
        categoriesToRestore: ['settings'],
        conflictPolicy: 'overwrite',
        preRestoreSnapshot: true,
        confirmedBy: 'vitest'
      })).rejects.toThrow('E_VALIDATION:sha256 mismatch for settings')
      expect(updateSettings).not.toHaveBeenCalled()
    } finally {
      await rm(userData, { recursive: true, force: true })
    }
  })

  it('exports and deletes classified backup bundles from an explicit local destination', async () => {
    const userData = await mkdtemp(join(tmpdir(), 'devhub-r8-export-delete-'))
    vi.mocked(app.getPath).mockImplementation(() => userData)
    const service = createRuntimeService(() => null, runtime as never)

    try {
      const destPath = join(userData, 'operator-backups')
      const bundle = await service.exportClassifiedBackup({ categories: ['settings'], destPath })
      if (!bundle.backupId) throw new Error('backupId missing from classified backup')
      if (!bundle.zipPath) throw new Error('zipPath missing from classified backup')
      expect((await stat(bundle.path)).isDirectory()).toBe(true)
      expect((await stat(bundle.zipPath)).isFile()).toBe(true)
      expect(await readFile(join(bundle.path, 'manifest.json'), 'utf8')).toContain(bundle.backupId)

      const deleted = await service.deleteBackup({ backupId: bundle.backupId, confirmedBy: 'vitest' })
      expect(deleted.success).toBe(true)
      await expect(stat(bundle.path)).rejects.toThrow()
      await expect(stat(bundle.zipPath)).rejects.toThrow()
    } finally {
      await rm(userData, { recursive: true, force: true })
    }
  })

  it('persists backup schedule metadata while keeping cron validation strict', () => {
    const service = createRuntimeService(() => null, runtime as never)
    service.setFeatureFlag({ flag: 'R8.C.backup.restore', value: true, confirmedBy: 'vitest' })

    const configured = service.configureBackupSchedule({
      enabled: true,
      cron: '0 3 * * *',
      retentionDays: 30,
      categoriesIncluded: ['settings', 'skills']
    })

    expect(configured.success).toBe(true)
    expect(service.getBackupSchedule()).toMatchObject({ enabled: true, cron: '0 3 * * *', retentionDays: 30 })
    expect(service.holdDrainedRuntime()).toBeNull()
    expect(() => service.configureBackupSchedule({ enabled: true, cron: 'bad cron' })).toThrow('E_VALIDATION')
    service.configureBackupSchedule({ enabled: false, cron: '0 3 * * *', retentionDays: 30, categoriesIncluded: ['settings'] })
    const drained = service.holdDrainedRuntime()
    expect(drained).not.toBeNull()
    drained?.()
    service.dispose()
  })

  it('executes enabled backup schedule through a real node-cron task', async () => {
    const userData = await mkdtemp(join(tmpdir(), 'devhub-r8-scheduled-backup-'))
    vi.mocked(app.getPath).mockImplementation(() => userData)
    const service = createRuntimeService(() => null, runtime as never)

    try {
      const destPath = join(userData, 'scheduled-backups')
      service.configureBackupSchedule({ enabled: false, cron: '59 23 * * 0', retentionDays: 30, categoriesIncluded: ['settings'] })
      ;(service as unknown as { store: { set: (key: string, value: unknown) => void } }).store.set('backups', [])
      service.configureBackupSchedule({
        enabled: true,
        cron: '59 23 * * 0',
        retentionDays: 30,
        destPath,
        categoriesIncluded: ['settings']
      })
      const scheduledTask = [...cron.getTasks().values()].find(task => task.name === 'devhub-r8-backup-schedule')
      if (!scheduledTask) throw new Error('node-cron backup schedule task was not registered')

      await scheduledTask.execute()
      const scheduledBackup = service.listBackups().find(backup => backup.createdBy === 'schedule' && backup.path.startsWith(destPath))
      if (!scheduledBackup) throw new Error('scheduled backup was not persisted')
      const manifestText = await readFile(join(scheduledBackup.path, 'manifest.json'), 'utf8')

      expect(scheduledBackup.path.startsWith(destPath)).toBe(true)
      expect(scheduledBackup.categories?.map(entry => entry.category)).toEqual(['settings'])
      expect(manifestText).toContain('"createdBy": "schedule"')
    } finally {
      service.dispose()
      await removePathWithRetry(userData)
    }
  })

  it('runs the backup content grep gate against real classified artifacts', async () => {
    const userData = await mkdtemp(join(tmpdir(), 'devhub-r8-backup-content-gate-'))
    vi.mocked(app.getPath).mockImplementation(() => userData)
    const service = createRuntimeService(() => null, runtime as never)

    try {
      const bundle = await service.createBackup({ categories: ['settings', 'skills'] })
      if (!bundle.zipPath) throw new Error('zipPath missing from classified backup')
      const scriptPath = join(process.cwd(), 'scripts', 'verify-backup-content.mjs')
      const cleanResult = await execFileAsync(process.execPath, [scriptPath, bundle.zipPath], { timeout: 15_000 })

      expect(cleanResult.stdout).toContain('Backup content gate passed')

      const leakedDir = join(userData, 'leaked-backup')
      await mkdir(leakedDir, { recursive: true })
      await writeFile(join(leakedDir, 'payload.json'), '{"apiKey":"sk-leaked1234567890","token":"tok-leaked123456"}\n', 'utf8')
      await expect(execFileAsync(process.execPath, [scriptPath, leakedDir], { timeout: 15_000 })).rejects.toThrow('Backup content gate failed')
    } finally {
      service.dispose()
      await removePathWithRetry(userData)
    }
  })

  it('migrates older backup manifests through the schema migration registry before restore', async () => {
    const userData = await mkdtemp(join(tmpdir(), 'devhub-r8-backup-migration-'))
    vi.mocked(app.getPath).mockImplementation(() => userData)
    const updateSettings = vi.fn()
    const service = createRuntimeServiceWithStore({ ...appStore, updateSettings } as never, () => null, runtime as never)
    const auditSpy = vi.spyOn(auditLogger, 'log').mockImplementation(() => undefined)

    try {
      const bundle = await service.createBackup({ categories: ['settings'] })
      if (!bundle.backupId) throw new Error('backupId missing from classified backup')
      const manifestPath = join(bundle.path, 'manifest.json')
      const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as Record<string, unknown>
      await writeFile(manifestPath, `${JSON.stringify({ ...manifest, schemaVersion: '0.9.0' }, null, 2)}\n`, 'utf8')

      const result = await service.restoreBackup({
        backupId: bundle.backupId,
        categoriesToRestore: ['settings'],
        conflictPolicy: 'overwrite',
        preRestoreSnapshot: true,
        confirmedBy: 'vitest'
      })

      expect(result.success).toBe(true)
      expect(auditSpy).toHaveBeenCalledWith('backup:schema-migration', expect.objectContaining({
        backupId: bundle.backupId,
        appliedMigrations: expect.arrayContaining([expect.objectContaining({ schemaName: 'BackupManifest', fromVersion: '0.9.0', toVersion: '1.0.0' })])
      }), 'success')
    } finally {
      service.dispose()
      auditSpy.mockRestore()
      await removePathWithRetry(userData)
    }
  })

  it('exports spec-36 diagnostic packs as local redacted artifacts with preview parity', async () => {
    const userData = await mkdtemp(join(tmpdir(), 'devhub-r8-diagnostic-'))
    vi.mocked(app.getPath).mockImplementation(() => userData)
    const previousToken = process.env.DEVHUB_DIAG_TOKEN
    const previousCustomSecret = process.env.DEVHUB_CUSTOM_DIAG_SECRET
    process.env.DEVHUB_DIAG_TOKEN = 'sk-diagnostic1234567890'
    process.env.DEVHUB_CUSTOM_DIAG_SECRET = 'operator-secret-123'
    const service = createRuntimeService(() => null, runtime as never)
    const auditSpy = vi.spyOn(auditLogger, 'log').mockImplementation(() => undefined)

    try {
      const request = {
        sectionsIncluded: ['env-config-redacted', 'system-info', 'recovery-report'],
        includeScreenshots: false,
        redactionLevel: 'aggressive',
        customRedactionRules: [{
          ruleId: 'operator-secret',
          pattern: 'operator-secret-[0-9]+',
          replacement: '[REDACTED:operator-secret]',
          enabled: true,
          description: 'operator supplied diagnostic secret',
          category: 'custom'
        }],
        destPath: join(userData, 'operator-diagnostics')
      }
      const preview = await service.previewDiagnosticPack(request)
      const manifest = await service.exportDiagnosticPack(request)
      const combinedSectionText = (await Promise.all(manifest.sections.map(section => readFile(join(manifest.path, section.relativePath), 'utf8')))).join('\n')
      const obsForwarded = await service.exportObservabilityDiagnosticPack({ includeScreenshots: false })

      expect(preview.sections.every(section => section.sampleContent.length <= 2000)).toBe(true)
      expect(preview.redactionCounts['api-key']).toBeGreaterThan(0)
      expect((await stat(manifest.path)).isDirectory()).toBe(true)
      expect(manifest.sectionsIncluded).not.toContain('screenshots')
      expect(manifest.redactionsApplied).toBeGreaterThan(0)
      expect(combinedSectionText).not.toContain('sk-diagnostic1234567890')
      expect(combinedSectionText).toContain('[REDACTED:api-key]')
      expect(combinedSectionText).not.toContain('operator-secret-123')
      expect(combinedSectionText).toContain('[REDACTED:operator-secret]')
      expect(combinedSectionText).not.toContain(hostname())
      expect(combinedSectionText).not.toContain(userInfo().username)
      expect(auditSpy).toHaveBeenCalledWith('diagnostic:export', expect.objectContaining({
        packId: manifest.packId,
        sections: manifest.sectionsIncluded,
        redactionsApplied: manifest.redactionsApplied
      }), 'success')
      expect(obsForwarded.path).toEqual(expect.any(String))
      expect(obsForwarded.bytes).toBeGreaterThanOrEqual(0)
    } finally {
      service.dispose()
      auditSpy.mockRestore()
      if (previousToken === undefined) delete process.env.DEVHUB_DIAG_TOKEN
      else process.env.DEVHUB_DIAG_TOKEN = previousToken
      if (previousCustomSecret === undefined) delete process.env.DEVHUB_CUSTOM_DIAG_SECRET
      else process.env.DEVHUB_CUSTOM_DIAG_SECRET = previousCustomSecret
      await rm(userData, { recursive: true, force: true })
    }
  })

  it('exports spec-36 diagnostic packs without opening outbound network clients', async () => {
    const userData = await mkdtemp(join(tmpdir(), 'devhub-r8-diagnostic-network-'))
    vi.mocked(app.getPath).mockImplementation(() => userData)
    const httpModule = nodeRequire('node:http') as typeof import('node:http')
    const httpsModule = nodeRequire('node:https') as typeof import('node:https')
    const netModule = nodeRequire('node:net') as typeof import('node:net')
    const httpRequestSpy = vi.spyOn(httpModule, 'request')
    const httpGetSpy = vi.spyOn(httpModule, 'get')
    const httpsRequestSpy = vi.spyOn(httpsModule, 'request')
    const httpsGetSpy = vi.spyOn(httpsModule, 'get')
    const netConnectSpy = vi.spyOn(netModule, 'connect')
    const netCreateConnectionSpy = vi.spyOn(netModule, 'createConnection')
    const service = createRuntimeService(() => null, runtime as never)

    try {
      await service.previewDiagnosticPack({
        sectionsIncluded: ['env-config-redacted', 'system-info', 'feature-flags'],
        includeScreenshots: false,
        redactionLevel: 'standard'
      })
      await service.exportDiagnosticPack({
        sectionsIncluded: ['env-config-redacted', 'system-info', 'feature-flags'],
        includeScreenshots: false,
        redactionLevel: 'standard',
        destPath: join(userData, 'network-guard-diagnostics')
      })

      expect(httpRequestSpy).not.toHaveBeenCalled()
      expect(httpGetSpy).not.toHaveBeenCalled()
      expect(httpsRequestSpy).not.toHaveBeenCalled()
      expect(httpsGetSpy).not.toHaveBeenCalled()
      expect(netConnectSpy).not.toHaveBeenCalled()
      expect(netCreateConnectionSpy).not.toHaveBeenCalled()
    } finally {
      service.dispose()
      httpRequestSpy.mockRestore()
      httpGetSpy.mockRestore()
      httpsRequestSpy.mockRestore()
      httpsGetSpy.mockRestore()
      netConnectSpy.mockRestore()
      netCreateConnectionSpy.mockRestore()
      await rm(userData, { recursive: true, force: true })
    }
  }, 15_000)

  it('enforces spec-37 permission TTL expiry, revoke, revoke-all, and rate limits', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-05-05T00:00:00Z'))
    const userData = await mkdtemp(join(tmpdir(), 'devhub-r8-permission-'))
    vi.mocked(app.getPath).mockImplementation(() => userData)
    resetRateLimits()
    const service = createRuntimeService(() => null, runtime as never)
    ;(service as unknown as { store: { set: (key: string, value: unknown) => void } }).store.set('permissionTtlRequestLog', {})
    ;(service as unknown as { store: { set: (key: string, value: unknown) => void } }).store.set('permissionTtlGrants', [])
    ;(service as unknown as { store: { set: (key: string, value: unknown) => void } }).store.set('permissionTtlPolicies', {})
    const auditSpy = vi.spyOn(auditLogger, 'log').mockImplementation(() => undefined)

    try {
      const grant = service.requestPermission({ op: 'inject', scope: { instanceId: 'ai-1' }, ttlMs: 60_000, confirmedBy: 'vitest' })
      expect(service.checkPermission({ op: 'inject', scope: { instanceId: 'ai-1' } })).toMatchObject({ granted: true, grantId: grant.grantId, reason: 'active' })
      const firstStreamPayload = service.permissionExpiryStreamPayload()
      expect(firstStreamPayload.grants).toEqual([expect.objectContaining({ grantId: grant.grantId, op: 'inject' })])
      vi.setSystemTime(new Date('2026-05-05T00:00:00.500Z'))
      const cachedStreamPayload = service.permissionExpiryStreamPayload()
      expect(cachedStreamPayload).toBe(firstStreamPayload)
      expect(cachedStreamPayload.emittedAt).toBe(firstStreamPayload.emittedAt)
      const fileWriteGrant = service.requestPermission({ op: 'file-write', scope: { pathGlob: 'logs/*.txt' }, ttlMs: 60_000, confirmedBy: 'vitest' })
      const requestInvalidatedPayload = service.permissionExpiryStreamPayload()
      expect(requestInvalidatedPayload).not.toBe(firstStreamPayload)
      expect(requestInvalidatedPayload.emittedAt).toBe(Date.parse('2026-05-05T00:00:00.500Z'))
      expect(requestInvalidatedPayload.grants).toEqual([
        expect.objectContaining({ grantId: grant.grantId, op: 'inject' }),
        expect.objectContaining({ grantId: fileWriteGrant.grantId, op: 'file-write' })
      ])
      vi.setSystemTime(new Date('2026-05-05T00:00:01.501Z'))
      const refreshedStreamPayload = service.permissionExpiryStreamPayload()
      expect(refreshedStreamPayload).not.toBe(requestInvalidatedPayload)
      expect(refreshedStreamPayload.emittedAt).toBe(Date.parse('2026-05-05T00:00:01.501Z'))

      vi.setSystemTime(new Date('2026-05-05T00:01:01Z'))
      expect(service.checkPermission({ op: 'inject', scope: { instanceId: 'ai-1' } })).toMatchObject({ granted: false, reason: 'expired' })

      vi.setSystemTime(new Date('2026-05-05T00:02:00Z'))
      const smtpGrant = service.requestPermission({ op: 'smtp', scope: { targetUrl: 'smtp://localhost' }, ttlMs: 120_000, confirmedBy: 'vitest' })
      const smtpStreamPayload = service.permissionExpiryStreamPayload()
      expect(smtpStreamPayload.grants).toEqual([expect.objectContaining({ grantId: smtpGrant.grantId, op: 'smtp' })])
      expect(service.revokePermissionGrant({ grantId: smtpGrant.grantId, confirmedBy: 'vitest' }).revokedCount).toBe(1)
      const afterSmtpRevokePayload = service.permissionExpiryStreamPayload()
      expect(afterSmtpRevokePayload).not.toBe(smtpStreamPayload)
      expect(afterSmtpRevokePayload.grants.some(item => item.grantId === smtpGrant.grantId)).toBe(false)
      expect(service.checkPermission({ op: 'smtp', scope: { targetUrl: 'smtp://localhost' } })).toMatchObject({ granted: false, reason: 'revoked' })

      const webhookGrant = service.requestPermission({ op: 'webhook', scope: { targetUrl: 'https://example.invalid/hook' }, ttlMs: 120_000, confirmedBy: 'vitest' })
      expect(service.listActivePermissionGrants().some(item => item.grantId === webhookGrant.grantId)).toBe(true)
      const webhookStreamPayload = service.permissionExpiryStreamPayload()
      expect(webhookStreamPayload.grants).toEqual([expect.objectContaining({ grantId: webhookGrant.grantId, op: 'webhook' })])
      expect(service.revokeAllPermissionGrants({ confirmedBy: 'vitest' }).revokedCount).toBe(1)
      const afterRevokeAllPayload = service.permissionExpiryStreamPayload()
      expect(afterRevokeAllPayload).not.toBe(webhookStreamPayload)
      expect(afterRevokeAllPayload.grants).toEqual([])
      expect(service.listActivePermissionGrants()).toEqual([])

      service.configurePermissionPolicy({ op: 'store-api-key', defaultTtlMs: 60_000, maxTtlMs: 60_000, rateLimitPerHour: 1, confirmedBy: 'vitest' })
      service.requestPermission({ op: 'store-api-key', scope: {}, confirmedBy: 'vitest' })
      expect(() => service.requestPermission({ op: 'store-api-key', scope: {}, confirmedBy: 'vitest' })).toThrow('E_RATE_LIMITED')
      expect(auditSpy).toHaveBeenCalledWith('permission:request', expect.any(Object), 'success')
      expect(auditSpy).toHaveBeenCalledWith('permission:check-active', expect.any(Object), 'success')
      expect(auditSpy).toHaveBeenCalledWith('permission:expiry-stream', expect.any(Object), 'success')
      expect(auditSpy).toHaveBeenCalledWith('permission:check-denied', expect.any(Object), 'refused', 'expired')
      expect(auditSpy).toHaveBeenCalledWith('permission:revoke', expect.any(Object), 'success')
      expect(auditSpy).toHaveBeenCalledWith('permission:revoke-all', expect.any(Object), 'success')
      expect(auditSpy).toHaveBeenCalledWith('permission:configure-policy', expect.any(Object), 'success')
    } finally {
      service.dispose()
      auditSpy.mockRestore()
      vi.useRealTimers()
      resetRateLimits()
      await rm(userData, { recursive: true, force: true })
    }
  })

  it('returns stable disabled contracts for deferred cloud sync and OCR facades', () => {
    const service = createRuntimeService(() => null, runtime as never)
    const auditSpy = vi.spyOn(auditLogger, 'log').mockImplementation(() => undefined)

    try {
      expect(service.cloudSyncStatus()).toMatchObject({ enabled: false, errorCode: 'E_FEATURE_DEFERRED', scheduledRelease: 'R9' })
      expect(service.triggerCloudSync({ direction: 'push', conflictPolicy: 'local-wins' })).toMatchObject({ success: false, errorCode: 'E_FEATURE_DEFERRED', scheduledRelease: 'R9', enabled: false })
      expect(service.listRemoteCloudSkills()).toMatchObject({ skills: [], scheduledRelease: 'R9', enabled: false })
      expect(service.cloudSyncDisabled().code).toBe('E_SKILL_CLOUD_SYNC_DEFERRED')
      expect(service.ocrCapabilities()).toEqual({ enabled: false, reason: 'NO-OCR-INTEGRATION constraint', futureRelease: null })
      expect(service.recognizeOcr({ imageBase64: 'real-base64', languages: ['eng'] })).toMatchObject({ success: false, code: 'E_OCR_DISABLED', errorCode: 'E_OCR_DISABLED', blocks: [] })
      expect(service.listOcrSupportedLanguages()).toEqual({ languages: [], notice: 'OCR disabled', enabled: false })
      expect(auditSpy).toHaveBeenCalledWith('skill:cloud-sync-status', expect.any(Object), 'refused', 'E_FEATURE_DEFERRED')
      expect(auditSpy).toHaveBeenCalledWith('skill:cloud-sync-trigger', expect.any(Object), 'refused', 'E_FEATURE_DEFERRED')
      expect(auditSpy).toHaveBeenCalledWith('skill:cloud-sync-list-remote', expect.any(Object), 'refused', 'E_FEATURE_DEFERRED')
      expect(auditSpy).toHaveBeenCalledWith('skill:cloud-sync-disabled', expect.any(Object), 'refused', 'E_FEATURE_DEFERRED')
      expect(auditSpy).toHaveBeenCalledWith('ocr:capabilities', expect.any(Object), 'refused', 'E_OCR_DISABLED')
      expect(auditSpy).toHaveBeenCalledWith('ocr:recognize', expect.any(Object), 'refused', 'E_OCR_DISABLED')
      expect(auditSpy).toHaveBeenCalledWith('ocr:list-supported-languages', expect.any(Object), 'refused', 'E_OCR_DISABLED')
    } finally {
      auditSpy.mockRestore()
    }
  })

  it('builds, saves, lists, and exports spec-24 topology through the runtime bridge', async () => {
    const userData = await mkdtemp(join(tmpdir(), 'devhub-r8c-graph-'))
    vi.mocked(app.getPath).mockImplementation(() => userData)
    const graphAppStore = {
      ...appStore,
      getProjects: vi.fn(() => [{
        id: 'project-1',
        name: 'DevHub',
        path: 'D:/repo/devhub',
        scripts: ['dev'],
        defaultScript: 'dev',
        projectType: 'pnpm',
        tags: ['r8'],
        status: 'running',
        createdAt: 1,
        updatedAt: 2
      }])
    }
    const graphRuntime = {
      scannerCache: {
        getSnapshot: () => ({
          processes: { data: [{ pid: 1234, name: 'node.exe', command: 'pnpm dev', cpu: 4, memory: 128, status: 'running', projectId: 'project-1', startTime: 1, type: 'dev-server', workingDir: 'D:/repo/devhub' }] },
          ports: { data: [{ port: 5173, pid: 1234, processName: 'node.exe', state: 'LISTENING', protocol: 'TCP', localAddress: '127.0.0.1', foreignAddress: '0.0.0.0', projectId: 'project-1' }] },
          windows: { data: [] },
          aiTasks: { data: [{ id: 'task-1', toolType: 'codex', pid: 1234, startTime: 1, status: { state: 'running', lastActivity: 1 }, projectId: 'project-1', metrics: { cpuHistory: [], outputLineCount: 1, lastOutputTime: 1, idleDuration: 0 } }] }
        })
      }
    }

    const auditSpy = vi.spyOn(auditLogger, 'log').mockImplementation(() => undefined)
    let service: R8RuntimeService | null = null
    try {
      service = createRuntimeServiceWithStore(graphAppStore as never, () => null, graphRuntime as never)
      const fullscreen = await service.topologyFullscreen()
      const historical = await service.getNetworkTopology({ scope: 'process', targetIds: [1234], asOfTs: 1_800_000 })
      const network = await service.getNetworkTopology({ scope: 'process', targetIds: [1234] })
      const neural = await service.getNeuralTopology({ scope: 'process', targetIds: [1234] })

      expect(fullscreen.slice.scope).toBe('global')
      expect(historical.warnings.some(warning => warning.code === 'E_GRAPH_HISTORICAL_CURSOR')).toBe(true)
      expect(network.slice.graphKind).toBe('network-topology')
      expect(neural.slice.graphKind).toBe('neural-relationship')
      expect(network.nodes.some(node => node.id === 'process-1234')).toBe(true)

      const attachedLazy = await service.topologyAttachedDeep10({ scope: 'process', targetId: 1234, graphKind: 'network-topology', depth: 10 })
      expect(attachedLazy.lazy).toBe(true)
      expect(attachedLazy.truncatedAtDepth).toBe(7)
      expect(attachedLazy.snapshot.slice.scope).toBe('process')
      expect(attachedLazy.snapshot.slice.depth).toBe(10)
      expect(attachedLazy.snapshot.warnings.some(warning => warning.code === 'E_ATTACHED_LAZY_REQUIRED')).toBe(true)
      expect(auditSpy).toHaveBeenCalledWith('topology:attached-depth', expect.objectContaining({
        scope: 'process',
        targetId: 1234,
        graphKind: 'network-topology',
        requestedDepth: 10,
        buildDepth: 7,
        lazy: true,
        truncatedAtDepth: 7,
        thumbnailMode: false,
        selectedNodeId: null,
        expandedNodeCount: 0
      }), 'success')

      const attachedExpanded = await service.topologyAttachedDeep10({ scope: 'process', targetId: 1234, graphKind: 'network-topology', depth: 10, expandedNodeIds: ['process-1234'] })
      expect(attachedExpanded.lazy).toBe(false)
      expect(attachedExpanded.truncatedAtDepth).toBeNull()
      expect(auditSpy).toHaveBeenCalledWith('topology:attached-lazy-expand', expect.objectContaining({
        scope: 'process',
        targetId: 1234,
        graphKind: 'network-topology',
        requestedDepth: 10,
        buildDepth: 10,
        lazy: false,
        expandedNodeIds: ['process-1234'],
        expandedNodeCount: 1
      }), 'success')

      const attachedThumbnail = await service.topologyAttachedDeep10({ scope: 'process', targetId: 1234, graphKind: 'network-topology', depth: 3, thumbnailMode: true, selectedNodeId: 'process-1234' })
      expect(attachedThumbnail.thumbnailRecommended).toBe(true)
      expect(auditSpy).toHaveBeenCalledWith('topology:attached-mini-thumbnail', expect.objectContaining({
        scope: 'process',
        targetId: 1234,
        graphKind: 'network-topology',
        requestedDepth: 3,
        thumbnailMode: true,
        selectedNodeId: 'process-1234'
      }), 'success')

      const favoriteAudit = service.auditAttachedTopologyFavoriteChange({
        action: 'pin',
        favorite: { label: 'process:1234', scope: 'process', targetId: 1234, graphKind: 'network-topology', pinnedAt: 1713830400000 },
        previousFavoriteCount: 0,
        nextFavoriteCount: 1,
        selectedNodeId: 'process-1234'
      })
      expect(favoriteAudit.success).toBe(true)
      expect(favoriteAudit.action).toBe('pin')
      expect(auditSpy).toHaveBeenCalledWith('topology:attached-favorite-change', expect.objectContaining({
        action: 'pin',
        scope: 'process',
        targetId: 1234,
        graphKind: 'network-topology',
        label: 'process:1234',
        previousFavoriteCount: 0,
        nextFavoriteCount: 1,
        selectedNodeId: 'process-1234'
      }), 'success')

      await service.saveTopologySnapshot({ snapshotId: network.snapshotId, label: 'runtime-topology', confirmedBy: 'vitest' })
      expect((await service.listTopologySnapshots())[0]?.label).toBe('runtime-topology')
      const autoSnapshot = await service.runTopologySnapshotterOnce('vitest')
      expect(autoSnapshot.status).toBe('saved')
      expect(autoSnapshot.saved.map(row => row.graphKind).sort()).toEqual(['flow', 'network-topology', 'neural-relationship'])
      const snapshotLabels = (await service.listTopologySnapshots()).map(row => row.label)
      expect(snapshotLabels.some(label => label.startsWith('auto-topology:network-topology:'))).toBe(true)
      expect((await service.exportTopology({ snapshotId: network.snapshotId, format: 'mermaid' })).content).toMatch(/^graph TD/)
      expect(auditSpy).toHaveBeenCalledWith('topology:time-cursor', expect.objectContaining({ graphKind: 'network-topology', scope: 'process', asOfTs: 1_800_000 }), 'success')
      expect(auditSpy).toHaveBeenCalledWith('topology:snapshot-save', expect.objectContaining({ snapshotId: network.snapshotId, label: 'runtime-topology' }), 'success')
      expect(auditSpy).toHaveBeenCalledWith('topology:auto-snapshot', expect.objectContaining({ status: 'saved', reason: 'vitest', saved: 3, pruned: 0 }), 'success', undefined)
      expect(auditSpy).toHaveBeenCalledWith('topology:export', expect.objectContaining({ snapshotId: network.snapshotId, format: 'mermaid', mimeType: 'text/plain' }), 'success')
      await expect(service.exportTopology({ snapshotId: network.snapshotId, format: 'png' })).rejects.toThrow('E_RUNTIME:png export requires renderer canvas')
    } finally {
      auditSpy.mockRestore()
      service?.dispose()
      await rm(userData, { recursive: true, force: true })
    }
  })

  it('refuses spec-25 attached lazy expansion when cumulative nodes exceed 500', async () => {
    const userData = await mkdtemp(join(tmpdir(), 'devhub-r8c-attached-limit-'))
    vi.mocked(app.getPath).mockImplementation(() => userData)
    const graphRuntime = {
      scannerCache: {
        getSnapshot: () => ({
          processes: {
            data: [{
              pid: 1,
              name: 'proc-1.exe',
              command: 'node worker.js',
              cpu: 1,
              memory: 64,
              status: 'running',
              startTime: 1,
              type: 'worker',
              workingDir: 'D:/repo/devhub'
            }]
          },
          ports: {
            data: Array.from({ length: 501 }, (_, index) => ({
              port: 30_000 + index,
              pid: 1,
              processName: 'proc-1.exe',
              state: 'LISTENING',
              protocol: 'TCP',
              localAddress: '127.0.0.1',
              foreignAddress: '0.0.0.0'
            }))
          },
          windows: { data: [] },
          aiTasks: { data: [] }
        })
      }
    }
    const auditSpy = vi.spyOn(auditLogger, 'log').mockImplementation(() => undefined)
    let service: R8RuntimeService | null = null

    try {
      service = createRuntimeService(() => null, graphRuntime as never)
      await expect(service.topologyAttachedDeep10({
        scope: 'process',
        targetId: 1,
        graphKind: 'network-topology',
        depth: 10,
        expandedNodeIds: ['process-1']
      })).rejects.toThrow('E_GRAPH_NODE_LIMIT')
      expect(auditSpy).toHaveBeenCalledWith('topology:attached-lazy-expand', expect.objectContaining({
        scope: 'process',
        targetId: 1,
        graphKind: 'network-topology',
        requestedDepth: 10,
        buildDepth: 10,
        nodeCount: 502,
        expandedNodeIds: ['process-1'],
        limit: 500
      }), 'refused', 'E_GRAPH_NODE_LIMIT')
    } finally {
      auditSpy.mockRestore()
      service?.dispose()
      await rm(userData, { recursive: true, force: true })
    }
  })

  it('keeps spec-25 attached topology depth 3 p95 under 800ms for graphs up to 100 nodes', async () => {
    const userData = await mkdtemp(join(tmpdir(), 'devhub-r8c-attached-perf-'))
    vi.mocked(app.getPath).mockImplementation(() => userData)
    const processes = Array.from({ length: 48 }, (_, index) => ({
      pid: 10_000 + index,
      name: `worker-${index}.exe`,
      command: `node worker-${index}.js`,
      cpu: index % 9,
      memory: 64 + index,
      status: 'running',
      projectId: 'project-perf',
      startTime: 1 + index,
      type: 'worker',
      workingDir: 'D:/repo/devhub'
    }))
    const ports = Array.from({ length: 48 }, (_, index) => ({
      port: 31_000 + index,
      pid: 10_000 + index,
      processName: `worker-${index}.exe`,
      state: 'LISTENING',
      protocol: 'TCP',
      localAddress: '127.0.0.1',
      foreignAddress: '0.0.0.0',
      projectId: 'project-perf'
    }))
    const graphRuntime = {
      scannerCache: {
        getSnapshot: () => ({
          processes: { data: processes },
          ports: { data: ports },
          windows: { data: [] },
          aiTasks: { data: [] }
        })
      }
    }
    let service: R8RuntimeService | null = null

    try {
      service = createRuntimeService(() => null, graphRuntime as never)
      await service.topologyAttachedDeep10({ scope: 'process', graphKind: 'network-topology', depth: 3 })
      const samples: number[] = []
      const buildSamples: number[] = []
      const nodeCounts: number[] = []
      for (let index = 0; index < 10; index += 1) {
        const startedAt = performance.now()
        const result = await service.topologyAttachedDeep10({ scope: 'process', graphKind: 'network-topology', depth: 3 })
        samples.push(performance.now() - startedAt)
        buildSamples.push(result.buildMs ?? Number.POSITIVE_INFINITY)
        nodeCounts.push(result.snapshot.nodes.length)
      }
      const sortedSamples = [...samples].sort((left, right) => left - right)
      const sortedBuildSamples = [...buildSamples].sort((left, right) => left - right)
      const p95Index = Math.min(sortedSamples.length - 1, Math.ceil(sortedSamples.length * 0.95) - 1)
      const p95 = sortedSamples[p95Index] ?? Number.POSITIVE_INFINITY
      const buildP95 = sortedBuildSamples[p95Index] ?? Number.POSITIVE_INFINITY
      const maxNodeCount = Math.max(...nodeCounts)

      expect(maxNodeCount).toBeGreaterThan(10)
      expect(maxNodeCount).toBeLessThanOrEqual(100)
      expect(buildP95).toBeLessThan(800)
      expect(p95).toBeLessThan(800)
    } finally {
      await service?.dispose()
      await removePathWithRetry(userData)
    }
  })

  it('opens fullscreen topology from the R8 command palette without using monitor tabs', async () => {
    const send = vi.fn()
    const mainWindow = { isDestroyed: () => false, webContents: { send } }
    const service = createRuntimeService(() => mainWindow as never, runtime as never)

    expect(service.listCommands().some(command => command.id === 'topology.global' && command.shortcut === 'Ctrl+T')).toBe(true)
    expect(service.listCommands().some(command => command.id === 'topology.flow' && command.title === '打开全局流程图')).toBe(true)
    await service.invokeCommand({ commandId: 'topology.global' })

    expect(send).toHaveBeenCalledWith('r8:command-event', { type: 'topology-navigate' })

    send.mockClear()
    await service.invokeCommand({ commandId: 'topology.global', args: { selectedNodeId: 'port-5173-4200-TCP' } })
    expect(send).toHaveBeenCalledWith('r8:command-event', {
      type: 'topology-navigate',
      selectedNodeId: 'port-5173-4200-TCP'
    })

    send.mockClear()
    const exactPortTarget = testPortTarget(5173, 4200)
    await service.invokeCommand({
      commandId: 'topology.global',
      args: {
        selectedNodeId: 'port-5173-4200-TCP',
        scope: 'port',
        targetIds: [JSON.stringify(exactPortTarget)]
      }
    })
    expect(send).toHaveBeenCalledWith('r8:command-event', {
      type: 'topology-navigate',
      selectedNodeId: 'port-5173-4200-TCP',
      scope: 'port',
      targetIds: [JSON.stringify(exactPortTarget)]
    })
    await expect(service.invokeCommand({
      commandId: 'topology.global',
      args: { selectedNodeId: 'port-5173-4200-TCP', scope: 'port', targetIds: '5173' }
    })).rejects.toThrow('E_VALIDATION:topology scope intent is invalid')

    send.mockClear()
    await service.invokeCommand({ commandId: 'topology.flow' })

    expect(send).toHaveBeenCalledWith('r8:command-event', { type: 'topology-navigate', graphKind: 'flow' })
    expect(send).not.toHaveBeenCalledWith('r8:command-event', expect.objectContaining({ type: 'monitor-navigate' }))
  })

  it('persists R8.B drawer state, layouts, and popout morphs through electron-store', async () => {
    const userData = await mkdtemp(join(tmpdir(), 'devhub-r8-drawer-'))
    vi.mocked(app.getPath).mockImplementation(() => userData)
    try {
      const send = vi.fn()
      const mainWindow = { isDestroyed: () => false, webContents: { id: 77_002, send } }
      const service = createRuntimeService(() => mainWindow as never, runtime as never)
      const initial = service.getDrawerState()
      expect(initial.map(drawer => drawer.slot)).toEqual(['top', 'right', 'bottom', 'statusbar'])

      const terminalSelection = {
        kind: 'managed-shell' as const,
        managedSessionId: '11111111-1111-4111-8111-111111111111',
        cwd: 'D:/project',
        cwdSource: 'project' as const,
        shell: 'pwsh' as const,
        view: 'terminal' as const
      }
      const changedTerminalSelection = {
        kind: 'managed-shell' as const,
        managedSessionId: '22222222-2222-4222-8222-222222222222',
        cwd: 'D:/project',
        cwdSource: 'explicit' as const,
        shell: 'cmd' as const,
        view: 'task-output' as const
      }
      const right = service.setDrawerState({ slot: 'right', open: true, contentId: 'terminal', size: 1600 })
      expect(right.open).toBe(true)
      expect(right.width).toBe(800)

      const activeDrawerStateBySlot = Object.fromEntries(service.getDrawerState().map(drawer => [drawer.slot, drawer]))
      const saved = service.saveDrawerLayout({ name: 'debug-mode', states: activeDrawerStateBySlot })
      expect(saved.states).toHaveLength(4)
      expect(service.listDrawerLayouts().map(layout => layout.name)).toContain('debug-mode')

      service.setDrawerState({ slot: 'right', open: false, contentId: 'terminal', size: 360 })
      const loaded = service.loadDrawerLayout({ name: 'debug-mode' })
      expect(loaded.states.find(drawer => drawer.slot === 'right')?.open).toBe(true)

      const morphPromise = service.morphDrawerToPopout({ slot: 'right', contentId: 'terminal', terminalSelection })
      const pendingRecord = service.listPopouts().find(popout => (
        popout.surface === 'drawer'
        && popout.targetId === 'contentId:terminal'
        && popout.bridgeState === 'pending'
      ))
      if (!pendingRecord) throw new Error('expected pending drawer popout')
      const serviceInternals = service as unknown as {
        popoutWindows: Map<string, {
          loadFile: ReturnType<typeof vi.fn>
          loadURL: ReturnType<typeof vi.fn>
          webContents: { id: number }
        }>
      }
      const popoutWindow = serviceInternals.popoutWindows.get(pendingRecord.windowId)
      if (!popoutWindow) throw new Error('expected pending drawer BrowserWindow')
      expect(service.getDrawerState().find(drawer => drawer.slot === 'right')?.open).toBe(true)
      service.handlePopoutBridgeMessage(
        popoutContentReadyMessage(pendingRecord.windowId, popoutWindow),
        popoutWindow.webContents.id
      )

      const morph = await morphPromise
      expect(morph.popoutId).toBe(pendingRecord.windowId)
      expect(service.getDrawerState().find(drawer => drawer.slot === 'right')?.open).toBe(false)
      // Morph now tears out into a REAL, visible BrowserWindow on the dedicated
      // `drawer` surface (not an invisible floating record), with the content id
      // carried as a `contentId:<id>` detach target.
      const morphedRecord = service.listPopouts().find(popout => popout.windowId === morph.popoutId)
      expect(morphedRecord).toMatchObject({
        surface: 'drawer',
        mode: 'browserwindow',
        targetId: 'contentId:terminal',
        handoffState: expect.objectContaining({
          kind: 'drawer',
          terminalSelection
        })
      })
      service.handlePopoutBridgeMessage({
        windowId: morph.popoutId,
        type: 'drawer-terminal-selection',
        terminalSelection: changedTerminalSelection
      }, popoutWindow.webContents.id)
      expect(service.listPopouts().find(popout => popout.windowId === morph.popoutId)).toMatchObject({
        handoffState: expect.objectContaining({ terminalSelection: changedTerminalSelection })
      })
      send.mockClear()
      const restorePromise = service.morphPopoutToDrawer({ popoutId: morph.popoutId, slot: 'right' })
      expect(service.listPopouts().find(popout => popout.windowId === morph.popoutId)?.bridgeState).not.toBe('closed')
      service.handlePopoutBridgeMessage(
        mainRendererContentReadyMessage(morph.popoutId, send),
        mainWindow.webContents.id
      )
      const restored = await restorePromise
      expect(restored.drawerState.slot).toBe('right')
      expect(restored.drawerState.open).toBe(true)
      // Recall strips the contentId: prefix to restore the original drawer content.
      expect(restored.drawerState.contentId).toBe('terminal')
      expect(send).toHaveBeenCalledWith('popout:bridge-message', expect.objectContaining({
        type: 'handoff-prepare',
        handoffState: expect.objectContaining({ terminalSelection: changedTerminalSelection })
      }))

      const secondMorphPromise = service.morphDrawerToPopout({
        slot: 'right',
        contentId: 'terminal',
        terminalSelection: changedTerminalSelection
      })
      const secondPendingRecord = service.listPopouts().find(popout => (
        popout.surface === 'drawer'
        && popout.targetId === 'contentId:terminal'
        && popout.bridgeState === 'pending'
      ))
      if (!secondPendingRecord) throw new Error('expected second pending drawer popout')
      const secondPopoutWindow = serviceInternals.popoutWindows.get(secondPendingRecord.windowId)
      if (!secondPopoutWindow) throw new Error('expected second pending drawer BrowserWindow')
      service.handlePopoutBridgeMessage(
        popoutContentReadyMessage(secondPendingRecord.windowId, secondPopoutWindow),
        secondPopoutWindow.webContents.id
      )
      const secondMorph = await secondMorphPromise

      const staleRestore = service.morphPopoutToDrawer({ popoutId: secondMorph.popoutId, slot: 'right' })
      const staleRestoreExpectation = expect(staleRestore).rejects.toThrow(
        'E_STALE:terminal selection changed during handoff'
      )
      service.handlePopoutBridgeMessage({
        windowId: secondMorph.popoutId,
        type: 'drawer-terminal-selection',
        terminalSelection
      }, secondPopoutWindow.webContents.id)
      await staleRestoreExpectation
      expect(service.listPopouts().find(popout => popout.windowId === secondMorph.popoutId)).toMatchObject({
        bridgeState: 'connected',
        handoffState: expect.objectContaining({ terminalSelection })
      })
      expect(service.getDrawerState().find(drawer => drawer.slot === 'right')?.open).toBe(false)
    } finally {
      await rm(userData, { recursive: true, force: true })
    }
  })

  it('preserves an open legacy drawer through first migration and later restarts', async () => {
    const userData = await mkdtemp(join(tmpdir(), 'devhub-r8-drawer-migration-'))
    vi.mocked(app.getPath).mockImplementation(() => userData)
    try {
      const legacyService = createRuntimeService(() => null, runtime as never)
      const opened = legacyService.setDrawerState({ slot: 'right', open: true, contentId: 'monitor.port-detail', size: 360 })
      expect(opened.open).toBe(true)
      ;(legacyService as unknown as { store: { set: (key: string, value: unknown) => void } })
        .store.set('drawerLayoutVersion', 1)

      const firstService = createRuntimeService(() => null, runtime as never)
      expect(firstService.getDrawerState().find(drawer => drawer.slot === 'right')).toMatchObject({
        contentId: 'monitor.port-detail',
        open: true,
        slot: 'right'
      })

      const relaunchedService = createRuntimeService(() => null, runtime as never)
      const restoredRight = relaunchedService.getDrawerState().find(drawer => drawer.slot === 'right')
      expect(restoredRight).toMatchObject({
        contentId: 'monitor.port-detail',
        open: true,
        slot: 'right'
      })
    } finally {
      await rm(userData, { recursive: true, force: true })
    }
  })

  it('drops persisted floating and malformed drawer records without changing docked drawer state', () => {
    const service = createRuntimeService(() => null, runtime as never)
    const internals = service as unknown as {
      store: {
        get: (key: string, fallback: unknown) => unknown
        set: (key: string, value: unknown) => void
      }
    }
    const right = service.getDrawerState().find(drawer => drawer.slot === 'right')
    if (!right) throw new Error('expected right drawer state')
    internals.store.set('drawers', [
      { ...right, open: true, contentId: 'monitor.port-detail' },
      { slot: 'legacy-float', open: true },
      {
        slot: 'floating',
        open: true,
        pinned: true,
        contentId: 'popout.manager',
        scope: 'global',
        size: 320,
        width: 320,
        zIndex: 4000,
        updatedAt: Date.now()
      }
    ])

    expect(service.getDrawerState()).toEqual(expect.arrayContaining([
      expect.objectContaining({ slot: 'right', open: true, contentId: 'monitor.port-detail' })
    ]))
    expect(service.getDrawerState().some(drawer => drawer.slot === 'floating')).toBe(false)
    expect(internals.store.get('drawers', [])).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ slot: 'floating' })
    ]))

    internals.store.set('drawers', {
      right: { ...right, open: true, contentId: 'settings' },
      floating: {
        slot: 'floating',
        open: true,
        pinned: true,
        contentId: 'popout.manager',
        scope: 'global',
        size: 320,
        updatedAt: Date.now()
      },
      malformed: { slot: 'legacy-float', open: true }
    })
    expect(service.getDrawerState()).toEqual(expect.arrayContaining([
      expect.objectContaining({ slot: 'right', open: true, contentId: 'settings' })
    ]))
    expect(Array.isArray(internals.store.get('drawers', []))).toBe(true)
    expect(service.getDrawerState().some(drawer => drawer.slot === 'floating')).toBe(false)

    expect(() => service.setDrawerState({
      slot: 'floating',
      open: true,
      pinned: true,
      contentId: 'popout.manager',
      size: 320
    })).toThrow('E_FEATURE_RETIRED:floating drawer slot')
    expect(internals.store.get('drawers', [])).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ slot: 'floating' })
    ]))
  })

  it('opens drawer slots from the R8 command palette', async () => {
    const send = vi.fn()
    const mainWindow = { isDestroyed: () => false, webContents: { send } }
    const service = createRuntimeService(() => mainWindow as never, runtime as never)

    expect(service.listCommands().some(command => command.id === 'drawer.notifications')).toBe(true)
    await service.invokeCommand({ commandId: 'drawer.notifications' })

    expect(send).toHaveBeenCalledWith('r8:command-event', { type: 'drawer-open', slot: 'top', contentId: 'notifications.top' })
  })

  it('exposes executable default commands for the command palette five-scope assertion', async () => {
    const send = vi.fn()
    const mainWindow = { isDestroyed: () => false, webContents: { send } }
    const service = createRuntimeService(() => mainWindow as never, runtime as never)
    const commands = service.listCommands()

    expect(commands).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'monitor.process', category: 'navigation' }),
      expect.objectContaining({ id: 'monitor.ai-task', category: 'monitor' }),
      expect.objectContaining({ id: 'ai.tasks.open', category: 'ai-action' }),
      expect.objectContaining({ id: 'theme.apply.constructivism', category: 'settings' }),
      expect.objectContaining({ id: 'settings.open', category: 'settings' })
    ]))

    await service.invokeCommand({ commandId: 'ai.tasks.open' })
    await service.invokeCommand({ commandId: 'settings.open' })
    await service.invokeCommand({ commandId: 'theme.apply.constructivism' })

    expect(send).toHaveBeenCalledWith('r8:command-event', { type: 'monitor-navigate', tab: 'ai-task' })
    expect(send).toHaveBeenCalledWith('r8:command-event', { type: 'settings-open' })
    expect(send).toHaveBeenCalledWith('r8:command-event', { type: 'theme-apply', theme: 'constructivism' })
    expect(service.listCommandHistory().map(item => item.commandId)).toEqual(expect.arrayContaining(['ai.tasks.open', 'settings.open', 'theme.apply.constructivism']))
  })

  it('forwards detached toolbar monitor tab commands as monitor-navigate events (PR3 cross-process bridge)', async () => {
    const send = vi.fn()
    const mainWindow = { isDestroyed: () => false, webContents: { send } }
    const service = createRuntimeService(() => mainWindow as never, runtime as never)

    // A detached panel popout drives the main window's monitor tab by
    // invoking monitor.<tab> in the main process, which broadcasts monitor-navigate.
    await service.invokeCommand({ commandId: 'monitor.topology' })
    await service.invokeCommand({ commandId: 'monitor.r8-ops' })
    await service.invokeCommand({ commandId: 'monitor.process', args: { pid: 4242, processStartedAt: 1_000 } })

    expect(send).toHaveBeenCalledWith('r8:command-event', { type: 'monitor-navigate', tab: 'topology' })
    expect(send).toHaveBeenCalledWith('r8:command-event', { type: 'monitor-navigate', tab: 'r8-ops' })
    expect(send).toHaveBeenCalledWith('r8:command-event', {
      type: 'monitor-navigate',
      tab: 'process',
      detail: { pid: 4242, processStartedAt: 1_000, scope: { kind: 'process', targetId: 4242, depth: 2 } }
    })
    await expect(service.invokeCommand({
      commandId: 'monitor.process',
      args: { pid: 4242, processStartedAt: 0 }
    })).rejects.toThrow('E_VALIDATION:process generation is invalid')
    // monitor.topology must NOT also fire a topology-navigate (which would open the
    // distinct fullscreen global topology view rather than the monitor topology tab).
    expect(send).not.toHaveBeenCalledWith('r8:command-event', expect.objectContaining({ type: 'topology-navigate' }))
  })

  it('keeps every detached tabs toolbar action executable in the main window', async () => {
    const send = vi.fn()
    const mainWindow = { isDestroyed: () => false, webContents: { send } }
    const service = createRuntimeService(() => mainWindow as never, runtime as never)

    expect(service.listCommands()).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'tabs.create-workset' }),
      expect.objectContaining({ id: 'tabs.capture-current' }),
      expect.objectContaining({ id: 'tabs.batch-relaunch' })
    ]))

    await service.invokeCommand({ commandId: 'tabs.create-workset' })

    expect(send).toHaveBeenCalledWith('r8:command-event', { type: 'monitor-navigate', tab: 'tabs' })
    expect(send).toHaveBeenCalledWith('r8:command-event', { type: 'tabs-create-workset' })
  })

  it('routes the F3 Profile command-palette entries to the monitor profile tab + profile events (04-spec §6 entry #2)', async () => {
    const send = vi.fn()
    const mainWindow = { isDestroyed: () => false, webContents: { send } }
    const service = createRuntimeService(() => mainWindow as never, runtime as never)

    // R9.F3.profiles defaults ON, so the three navigation commands are registered (entry point #2 of >=3).
    const commands = service.listCommands()
    expect(commands).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'profile.open', handler: 'profile:open' }),
      expect.objectContaining({ id: 'profile.new', handler: 'profile:new' }),
      expect.objectContaining({ id: 'profile.launch', handler: 'profile:launch' })
    ]))

    await service.invokeCommand({ commandId: 'profile.open' })
    expect(send).toHaveBeenCalledWith('r8:command-event', { type: 'monitor-navigate', tab: 'profile' })
    expect(send).toHaveBeenCalledWith('r8:command-event', { type: 'profile-open' })

    send.mockClear()
    await service.invokeCommand({ commandId: 'profile.new' })
    expect(send).toHaveBeenCalledWith('r8:command-event', { type: 'monitor-navigate', tab: 'profile' })
    expect(send).toHaveBeenCalledWith('r8:command-event', { type: 'profile-new' })

    send.mockClear()
    await service.invokeCommand({ commandId: 'profile.launch' })
    expect(send).toHaveBeenCalledWith('r8:command-event', { type: 'monitor-navigate', tab: 'profile' })
    expect(send).toHaveBeenCalledWith('r8:command-event', { type: 'profile-launch' })

    expect(service.listCommandHistory().map(item => item.commandId)).toEqual(
      expect.arrayContaining(['profile.open', 'profile.new', 'profile.launch'])
    )
  })

  it('extends the default command registry with executable scanner object commands above 100 entries', async () => {
    const send = vi.fn()
    const mainWindow = { isDestroyed: () => false, webContents: { send } }
    const snapshotRuntime = {
      scannerCache: {
        getSnapshot: () => ({
          processes: {
            data: Array.from({ length: 85 }, (_, index) => ({
              pid: 4000 + index,
              name: `node-${index}.exe`,
              workingDir: `D:/repo/devhub/${index}`
            }))
          },
          ports: {
            data: Array.from({ length: 25 }, (_, index) => ({
              port: 3100 + index,
              pid: 4000 + index,
              protocol: 'tcp',
              address: '127.0.0.1'
            }))
          },
          windows: {
            data: Array.from({ length: 10 }, (_, index) => ({
              hwnd: 9000 + index,
              title: `DevHub window ${index}`,
              processName: `node-${index}.exe`
            }))
          }
        })
      }
    }
    const service = createRuntimeService(() => mainWindow as never, snapshotRuntime as never)
    const commands = service.listCommands()
    const processCommand = commands.find(command => command.id === 'process.open.4001')
    const processTopologyCommand = commands.find(command => command.id === 'topology.process.4001')
    const portTopologyCommand = commands.find(command => command.id === 'topology.port.3101.4001')
    const windowTopologyCommand = commands.find(command => command.id === 'topology.window.9001')

    expect(commands.length).toBeGreaterThanOrEqual(100)
    expect(commands.filter(command => command.handler === 'uri:open').length).toBeGreaterThanOrEqual(100)
    expect(commands.filter(command => command.handler === 'topology:open').length).toBeGreaterThanOrEqual(100)
    expect(commands).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'port.open.3101.4001', category: 'port', handler: 'uri:open', uri: 'devhub://port/3101' }),
      expect.objectContaining({ id: 'window.open.9001', category: 'window', handler: 'uri:open', uri: 'devhub://window/9001' }),
      expect.objectContaining({ id: 'topology.process.4001', category: 'process', handler: 'topology:open', uri: 'devhub://process/4001?node=process-4001' }),
      expect.objectContaining({ id: 'topology.port.3101.4001', category: 'port', handler: 'topology:open', uri: 'devhub://port/3101?node=port-3101-4001-tcp-127.0.0.1' }),
      expect.objectContaining({ id: 'topology.window.9001', category: 'window', handler: 'topology:open', uri: 'devhub://window/9001?node=window-9001' })
    ]))
    expect(processCommand).toEqual(expect.objectContaining({
      category: 'process',
      handler: 'uri:open',
      uri: 'devhub://process/4001'
    }))
    if (!processCommand) throw new Error('process.open.4001 command missing from scanner-backed registry')
    if (!processTopologyCommand || !portTopologyCommand || !windowTopologyCommand) throw new Error('scanner-backed topology commands missing from registry')

    await service.invokeCommand({ commandId: processCommand.id })

    expect(send).toHaveBeenCalledWith('r8:command-event', {
      type: 'protocol-open',
      uri: 'devhub://process/4001',
      panel: 'process',
      monitor: 'monitor'
    })
    expect(service.listCommandHistory().map(item => item.commandId)).toContain('process.open.4001')

    send.mockClear()
    await service.invokeCommand({ commandId: processTopologyCommand.id })
    await service.invokeCommand({ commandId: portTopologyCommand.id })
    await service.invokeCommand({ commandId: windowTopologyCommand.id })

    expect(send).toHaveBeenCalledWith('r8:command-event', { type: 'topology-navigate', selectedNodeId: 'process-4001' })
    expect(send).toHaveBeenCalledWith('r8:command-event', { type: 'topology-navigate', selectedNodeId: 'port-3101-4001-tcp-127.0.0.1' })
    expect(send).toHaveBeenCalledWith('r8:command-event', { type: 'topology-navigate', selectedNodeId: 'window-9001' })
    expect(service.listCommandHistory().map(item => item.commandId)).toEqual(expect.arrayContaining([
      'topology.process.4001',
      'topology.port.3101.4001',
      'topology.window.9001'
    ]))
  })

  it('creates a BrowserWindow port popout from the R8 command palette command', async () => {
    const service = createRuntimeService(() => null, runtime as never)
    const target = testPortTarget(3000)

    expect(service.listCommands().some(command => command.id === 'popout.port' && command.handler === 'popout:create')).toBe(true)
    const result = await service.invokeCommand({ commandId: 'popout.port', args: { port: 3000 } })
    const popout = service.listPopouts().find(item => (
      item.surface === 'port'
      && item.targetId === 'port:3000'
      && item.route === '/monitor'
      && item.title === 'DevHub port 3000'
    ))

    expect(result).toEqual({ success: true, commandId: 'popout.port' })
    expect(popout).toMatchObject({
      surface: 'port',
      targetId: 'port:3000',
      target,
      mode: 'browserwindow',
      route: '/monitor',
      title: 'DevHub port 3000'
    })
    expect(service.listCommandHistory()).toEqual(expect.arrayContaining([
      expect.objectContaining({ commandId: 'popout.port' })
    ]))
  })

  it('opens batch tag dialog from the R8 command palette through monitor events', async () => {
    const send = vi.fn()
    const mainWindow = { isDestroyed: () => false, webContents: { send } }
    const service = createRuntimeService(() => mainWindow as never, runtime as never)

    expect(service.listCommands()).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: 'process.batch.tag',
        category: 'process',
        handler: 'process:batch-tag-open'
      })
    ]))

    await service.invokeCommand({ commandId: 'process.batch.tag' })

    expect(send).toHaveBeenCalledWith('r8:command-event', { type: 'monitor-navigate', tab: 'process' })
    expect(send).toHaveBeenCalledWith('r8:command-event', { type: 'process-batch-tag-open' })
    expect(service.listCommandHistory().map(item => item.commandId)).toContain('process.batch.tag')
  })

  it('opens filtered window batch focus from the R8 command palette through monitor events', async () => {
    const send = vi.fn()
    const mainWindow = { isDestroyed: () => false, webContents: { send } }
    const service = createRuntimeService(() => mainWindow as never, runtime as never)

    expect(service.listCommands()).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: 'window.batch.focus-filtered',
        category: 'window',
        handler: 'window:batch-focus-filtered'
      })
    ]))

    await service.invokeCommand({ commandId: 'window.batch.focus-filtered' })

    expect(send).toHaveBeenCalledWith('r8:command-event', { type: 'monitor-navigate', tab: 'window' })
    expect(send).toHaveBeenCalledWith('r8:command-event', { type: 'window-batch-focus-filtered' })
    expect(service.listCommandHistory().map(item => item.commandId)).toContain('window.batch.focus-filtered')
  })

  it('resolves devhub URI targets against the live scanner snapshot without fake navigation', () => {
    const uriRuntime = {
      scannerCache: {
        getSnapshot: () => ({
          processes: { data: [{ pid: 9999, name: 'node.exe', workingDir: 'D:/repo/devhub' }] },
          ports: { data: [{ port: 3000, pid: 9999, processName: 'node.exe' }] },
          windows: { data: [{ hwnd: 123, title: 'DevHub' }] }
        })
      }
    }
    const service = createRuntimeService(() => null, uriRuntime as never)

    expect(service.resolveCommandUri({ uri: 'devhub://port/3000' })).toMatchObject({
      kind: 'port',
      id: '3000',
      exists: true,
      fallbackUsed: false,
      monitor: 'monitor',
      panel: 'port'
    })
    expect(service.resolveCommandUri({ uri: 'devhub://process/8812?fallback=exe:node.exe,cwd:D:/repo/devhub' })).toMatchObject({
      kind: 'process',
      id: '8812',
      exists: false,
      fallbackUsed: true,
      candidateCount: 1
    })
    expect(() => service.resolveCommandUri({ uri: 'http://example.com/port/3000' })).toThrow('Invalid')
  })

  it('persists dashboard presets and morphs a widget into the real drawer state store', () => {
    const service = createRuntimeService(() => null, runtime as never)
    const presetName = `vitest-dashboard-${randomUUID()}`
    service.resetDashboardLayout({ preset: 'default', confirmedBy: 'vitest' })
    const base = service.getDashboardLayout().layout
    const layout = {
      ...base,
      name: presetName,
      layouts: {
        ...base.layouts,
        md: base.layouts.md.map((item, index) => index === 0 ? { ...item, x: 2, y: 2 } : item)
      }
    }

    const saved = service.saveDashboardLayout(layout)
    const loaded = service.getDashboardLayout({ name: presetName })
    const presets = service.listDashboardPresets()
    const morph = service.morphDashboardWidgetToDrawer({ widgetInstanceId: 'widget-process-summary', slot: 'right' })

    expect(base.layouts.md.length).toBeGreaterThanOrEqual(6)
    expect(saved.success).toBe(true)
    expect(loaded.layout.layouts.md[0]).toMatchObject({ x: 2, y: 2, widgetId: 'process-summary' })
    expect(presets.names).toContain(presetName)
    expect(morph.drawerState).toMatchObject({ slot: 'right', open: true, contentId: 'monitor.process' })
    expect(morph.layout.layouts.md.some(item => item.i === 'widget-process-summary')).toBe(false)
    expect(service.deleteDashboardPreset({ name: presetName, confirmedBy: 'vitest' })).toEqual({ success: true, name: presetName })
  })

  it('adds recent work and reflows older built-in narrow layouts without resetting wide customization', () => {
    const service = createRuntimeService(() => null, runtime as never)
    const current = service.resetDashboardLayout({ preset: 'default', confirmedBy: 'vitest' }).layout
    const legacy = {
      ...current,
      layouts: Object.fromEntries(Object.entries(current.layouts).map(([breakpoint, items]) => {
        const withoutRecent = items.filter(item => item.widgetId !== 'recent-uri')
        return [breakpoint, withoutRecent.map((item, index) => index === 0
          ? breakpoint === 'lg' || breakpoint === 'xl'
            ? { ...item, x: 6, y: 7, w: 6, h: 4 }
            : { ...item, x: 1 }
          : item)]
      }))
    }
    const store = (service as unknown as { store: { set: (key: string, value: unknown) => void } }).store
    store.set('dashboardLayouts', { default: legacy })
    store.set('dashboardLayoutVersion', '1')

    const migrated = service.getDashboardLayout({ name: 'default' }).layout

    for (const items of Object.values(migrated.layouts)) {
      expect(items.filter(item => item.widgetId === 'recent-uri')).toHaveLength(1)
    }
    for (const breakpoint of ['xs', 'sm', 'md'] as const) {
      expect(migrated.layouts[breakpoint].every(item => item.x === 0 && item.w === migrated.cols[breakpoint])).toBe(true)
      expect(migrated.layouts[breakpoint]
        .filter(item => ['process-summary', 'port-summary', 'window-summary', 'ai-task-queue', 'notifications'].includes(item.widgetId))
        .every(item => item.h >= 5)).toBe(true)
    }
    expect(migrated.layouts.lg[0]).toMatchObject({ x: 6, y: 7, w: 6, h: 4 })
    for (const breakpoint of ['lg', 'xl'] as const) {
      const recentWork = migrated.layouts[breakpoint].find(item => item.widgetId === 'recent-uri')
      const otherBottom = Math.max(...migrated.layouts[breakpoint]
        .filter(item => item.widgetId !== 'recent-uri')
        .map(item => item.y + item.h))
      expect(recentWork?.y).toBe(otherBottom)
    }
  })

  it('preserves a built-in narrow layout after the one-time responsive migration', () => {
    const service = createRuntimeService(() => null, runtime as never)
    const migrated = service.getDashboardLayout({ name: 'default' }).layout
    const edited = {
      ...migrated,
      layouts: {
        ...migrated.layouts,
        md: migrated.layouts.md.map((item, index) => index === 0 ? { ...item, x: 1, w: 2 } : item)
      }
    }

    const saved = service.saveDashboardLayout(edited).layout
    const loaded = service.getDashboardLayout({ name: 'default' }).layout

    expect(saved.layouts.md[0]).toMatchObject({ x: 1, w: 2 })
    expect(loaded.layouts.md[0]).toMatchObject({ x: 1, w: 2 })
  })

  it('builds process tree and RSS-proportional treemap data from the live scanner snapshot', async () => {
    const send = vi.fn()
    const processRuntime = {
      scannerCache: {
        getSnapshot: () => ({
          processes: {
            data: [
              { pid: 10, ppid: 0, name: 'root.exe', memory: 1000, cpu: 2, type: 'other' },
              { pid: 11, ppid: 10, name: 'child.exe', memory: 500, cpu: 1, type: 'ai-tool' }
            ]
          }
        })
      }
    }
    const service = createRuntimeService(() => ({ isDestroyed: () => false, webContents: { send } }) as never, processRuntime as never)

    const tree = service.processTree({ maxDepth: 3 }).tree
    const treemap = service.processTreemapData({ groupBy: 'parent', colorBy: 'rss', width: 1500, height: 100 })
    const firstArea = (treemap.nodes[0].x1 - treemap.nodes[0].x0) * (treemap.nodes[0].y1 - treemap.nodes[0].y0)
    const secondArea = (treemap.nodes[1].x1 - treemap.nodes[1].x0) * (treemap.nodes[1].y1 - treemap.nodes[1].y0)
    const mode = await service.invokeCommand({ commandId: 'process.view.treemap' })

    expect(tree.children[0]).toMatchObject({ pid: 10, exe: 'root.exe' })
    expect(tree.children[0].children[0]).toMatchObject({ pid: 11, isAiTool: true })
    expect(Math.abs((firstArea / secondArea) - 2)).toBeLessThanOrEqual(0.1)
    expect(mode).toEqual({ success: true, commandId: 'process.view.treemap' })
    expect(send).toHaveBeenCalledWith('r8:command-event', { type: 'process-view-mode', mode: 'treemap' })
  })

  it('builds status aggregate from true system metrics while retaining scanner inventory', () => {
    const service = createRuntimeService(() => null, runtime as never)
    const aggregate = service.statusAggregate()

    expect(aggregate.tiles).toHaveLength(12)
    expect(aggregate.badges).toHaveLength(6)
    expect(aggregate.tiles.find(tile => tile.id === 'listening-ports')?.value).toBe(1)
    expect(aggregate.tiles.find(tile => tile.id === 'cpu')?.badgeType).toBe('number')
    expect(aggregate.tiles.find(tile => tile.id === 'cmdk')?.clickAction?.type).toBe('open-cmdk')

    const themeTile = aggregate.tiles.find(tile => tile.id === 'theme')
    expect(themeTile?.badgeType).toBeUndefined()
    expect(themeTile?.badgeValue).toBeUndefined()
    // Empty appearance.theme falls back to the constructivism palette; the tile
    // must show the localized display name, never the raw slug.
    expect(themeTile?.value).toBe('构成主义')

    const cpuTile = aggregate.tiles.find(tile => tile.id === 'cpu')
    const memTile = aggregate.tiles.find(tile => tile.id === 'mem')
    expect(cpuTile).toMatchObject({ value: 48, updatedAt: 777, source: 'system-metrics:windows-taskmgr' })
    expect(memTile).toMatchObject({ value: 88, updatedAt: 777, tone: 'warning' })
    expect(cpuTile?.clickAction).toEqual({ type: 'open-drawer', args: { slot: 'bottom', contentId: 'observability' } })
    expect(memTile?.clickAction).toEqual({ type: 'open-drawer', args: { slot: 'bottom', contentId: 'observability' } })
    expect(aggregate.tiles.find(tile => tile.id === 'ai-tasks')?.clickAction).toEqual({
      type: 'navigate',
      args: { route: 'monitor', tab: 'ai-task' }
    })
  })

  it('keeps missing true system metrics unavailable instead of using scanner process sums', () => {
    const service = createRuntimeService(() => null, {
      ...runtime,
      systemMetricsCollector: { ...runtime.systemMetricsCollector, getLast: () => null, getLastUpdatedAt: () => 0 }
    } as never)
    const aggregate = service.statusAggregate()
    for (const id of ['cpu', 'mem']) {
      expect(aggregate.tiles.find(tile => tile.id === id)).toMatchObject({ value: '—', updatedAt: 0 })
      expect(aggregate.tiles.find(tile => tile.id === id)?.badgeType).toBeUndefined()
    }
  })

  it('counts coding monitor sessions in the status aggregate without counting idle inventory rows', () => {
    const now = Date.now()
    const aiRuntime = {
      scannerCache: {
        getSnapshot: () => ({
          systemSummary: {
            processCount: 2,
            activePortCount: 0,
            windowCount: 2,
            aiToolCount: 2,
            cpuTotal: 0,
            memoryUsedPercent: 0
          },
          aiTasks: {
            data: [
              {
                id: 'working',
                toolType: 'codex',
                pid: 1,
                startTime: now - 1000,
                status: { state: 'coding', lastActivity: now },
                monitorState: 'coding',
                metrics: { cpuHistory: [0], outputLineCount: 0, lastOutputTime: now, idleDuration: 0 }
              },
              {
                id: 'idle',
                toolType: 'codex',
                pid: 2,
                startTime: now - 1000,
                status: { state: 'idle', lastActivity: now },
                monitorState: 'idle',
                metrics: { cpuHistory: [0], outputLineCount: 0, lastOutputTime: now, idleDuration: 0 }
              }
            ]
          }
        })
      }
    }
    const aggregate = createRuntimeService(() => null, aiRuntime as never).statusAggregate()

    expect(aggregate.tiles.find(tile => tile.id === 'ai-tasks')).toMatchObject({
      value: 1,
      badgeValue: 1
    })
  })

  it('keeps the notifications tile count in lockstep with notify.list() (no count-without-content drift)', async () => {
    const service = createRuntimeService(() => null, runtime as never)

    // Invariant under test: the statusbar "通知" tile count MUST equal exactly
    // what the notifications drawer shows (notify.list() with the default
    // filter), so a non-zero badge always corresponds to visible drawer content.
    const tileValue = () => service.statusAggregate().tiles.find(tile => tile.id === 'notifications')
    const expectParity = () => {
      const list = service.listNotifications()
      const tile = tileValue()
      expect(service.countUnreadNotifications()).toBe(list.length)
      expect(tile?.value).toBe(list.length)
      expect(tile?.badgeValue).toBe(list.length)
      return list
    }

    expectParity()

    // Emit a fresh notification: the count helper, the tile, and the drawer
    // list must stay equal, and the new item must be in both the list and the
    // count (a badge increment always has matching drawer content).
    await service.emitNotification({
      level: 'ERROR',
      source: 'system',
      title: 'Count-list parity probe',
      body: 'parity'
    })
    await flushAsyncWork()

    const afterEmit = expectParity()
    const probe = afterEmit.find(item => item.title === 'Count-list parity probe')
    expect(probe).toBeDefined()

    // Dismissing the probe drops it from BOTH the default list and the count,
    // keeping the tile and the drawer in agreement (no stale badge).
    service.dismissNotification({ notificationId: probe!.id })

    const afterDismiss = expectParity()
    expect(afterDismiss.some(item => item.title === 'Count-list parity probe')).toBe(false)

    service.dispose()
  })

  it('renders the theme tile with the localized palette name from the active appearance', () => {
    const themedStore = {
      ...appStore,
      getSettings: vi.fn(() => ({
        appearance: { theme: 'warm-light' },
        scan: {},
        process: {},
        notification: {},
        window: {},
        advanced: {},
        firstLaunchDone: true
      }))
    }
    const service = createRuntimeServiceWithStore(themedStore as never, () => null, runtime as never)
    const themeTile = service.statusAggregate().tiles.find(tile => tile.id === 'theme')

    expect(themeTile?.value).toBe('暖光')
    expect(themeTile?.badgeType).toBeUndefined()
  })

  it('persists statusbar hidden tile and order config through the runtime store', () => {
    const service = createRuntimeService(() => null, runtime as never)
    const initial = service.getStatusbarConfig()
    const configured = service.setStatusbarConfig({
      updatedAt: initial.updatedAt,
      tiles: initial.tiles.map(tile => {
        if (tile.id === 'cpu') return { ...tile, visible: false, order: 10 }
        if (tile.id === 'cmdk') return { ...tile, visible: true, order: 0 }
        return tile
      })
    })
    const aggregate = service.statusAggregate()

    expect(configured.tiles.find(tile => tile.id === 'cpu')).toMatchObject({ visible: false, order: 10 })
    expect(service.getStatusbarConfig().tiles.find(tile => tile.id === 'cmdk')).toMatchObject({ visible: true, order: 0 })
    expect(aggregate.tiles.find(tile => tile.id === 'cpu')).toMatchObject({ value: 48, visible: false, order: 10 })
    expect(aggregate.tiles[0].id).toBe('cmdk')

    const reset = service.resetStatusbarConfig({ confirmedBy: 'vitest' })

    expect(reset.tiles.find(tile => tile.id === 'cpu')).toMatchObject({ visible: true, order: 0 })
    expect(service.statusAggregate().tiles[0].id).toBe('cpu')
  })

  it('pushes status aggregate snapshots through the main-window IPC bridge', async () => {
    const send = vi.fn()
    runtime.systemMetricsCollector.sample.mockClear()
    const service = createRuntimeService(() => ({
      isDestroyed: () => false,
      webContents: { send }
    }) as never, runtime as never)

    const result = await service.publishStatusAggregateNow()
    service.stopStatusAggregator()

    expect(result.success).toBe(true)
    expect(runtime.systemMetricsCollector.sample).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledWith('status:aggregate', expect.objectContaining({
      refreshIntervalMs: 1000,
      tiles: expect.arrayContaining([expect.objectContaining({ id: 'cpu', value: 48 })])
    }))
  })

  it('suspends periodic status aggregate work while the main window is hidden or minimized', async () => {
    let visible = false
    let minimized = false
    const send = vi.fn()
    const sample = vi.fn(async () => trueSystemMetrics)
    const service = createRuntimeService(() => ({
      isDestroyed: () => false,
      isVisible: () => visible,
      isMinimized: () => minimized,
      webContents: { send }
    }) as never, { ...runtime, systemMetricsCollector: { ...runtime.systemMetricsCollector, sample } } as never)

    vi.useFakeTimers()
    try {
      service.startStatusAggregator()
      await vi.advanceTimersByTimeAsync(2500)
      expect(sample).not.toHaveBeenCalled()
      expect(send).not.toHaveBeenCalled()

      expect((await service.publishStatusAggregateNow()).success).toBe(true)
      expect(sample).toHaveBeenCalledTimes(1)
    expect(sample).toHaveBeenLastCalledWith('summary')
      expect(send).toHaveBeenCalledTimes(1)

      visible = true
      await vi.advanceTimersByTimeAsync(1000)
      expect(sample).toHaveBeenCalledTimes(2)
      expect(send).toHaveBeenLastCalledWith('status:aggregate', expect.objectContaining({
        tiles: expect.arrayContaining([expect.objectContaining({ id: 'cpu', value: 48 })])
      }))

      minimized = true
      await vi.advanceTimersByTimeAsync(2000)
      expect(sample).toHaveBeenCalledTimes(2)
      expect(send).toHaveBeenCalledTimes(2)

      minimized = false
      await vi.advanceTimersByTimeAsync(1000)
      expect(sample).toHaveBeenCalledTimes(3)
      expect(send).toHaveBeenCalledTimes(3)
    } finally {
      service.stopStatusAggregator()
      vi.useRealTimers()
    }
  })

  it('keeps the last source timestamp and other status tiles when a metrics sample fails', async () => {
    const sample = vi.fn().mockRejectedValue(new Error('probe unavailable'))
    const service = createRuntimeService(() => null, {
      ...runtime, systemMetricsCollector: { ...runtime.systemMetricsCollector, sample }
    } as never)
    const result = await service.publishStatusAggregateNow()
    expect(sample).toHaveBeenCalledTimes(1)
    expect(result.success).toBe(true)
    expect(result.aggregate?.tiles.find(tile => tile.id === 'cpu')).toMatchObject({ value: 48, updatedAt: 777 })
    expect(result.aggregate?.tiles.find(tile => tile.id === 'listening-ports')?.value).toBe(1)
  })

  it('does not sample or display true system metrics when their feature is disabled', async () => {
    const sample = vi.fn(async () => trueSystemMetrics)
    const service = createRuntimeService(() => null, {
      ...runtime, systemMetricsCollector: { ...runtime.systemMetricsCollector, sample }
    } as never)
    ;(service as unknown as { store: { set: (key: string, value: unknown) => void } }).store.set('featureOverrides', {
      'R9.F2.trueSystemMetrics': false
    })
    const result = await service.publishStatusAggregateNow()
    expect(result.success).toBe(true)
    expect(sample).not.toHaveBeenCalled()
    expect(result.aggregate?.tiles.find(tile => tile.id === 'cpu')?.value).toBe('—')
  })

  it('counts only live BrowserWindow popouts in the status aggregate', async () => {
    const service = createRuntimeService(() => null, runtime as never)
    ;(service as unknown as { store: { set: (key: string, value: unknown) => void } }).store.set('popouts', [])

    const browserPopout = await service.createPopout({
      surface: 'port',
      targetId: 3000,
      target: testPortTarget(3000),
      mode: 'browserwindow',
      route: '/monitor?port=3000',
      title: 'Port 3000',
    })
    expect(service.statusAggregate().tiles.find(tile => tile.id === 'popouts')).toMatchObject({
      value: 1,
      clickAction: { type: 'open-drawer', args: { slot: 'right', contentId: 'popout.manager' } }
    })

    service.closePopout({ windowId: browserPopout.windowId })

    expect(service.statusAggregate().tiles.find(tile => tile.id === 'popouts')?.value).toBe(0)
  })

  it('classifies R8.B spec-13 port tiers and persists user blocklist entries', async () => {
    const service = createRuntimeService(() => null, {
      scannerCache: {
        getSnapshot: () => ({
          ports: {
            data: [
              { port: 3000, localAddress: '127.0.0.1', state: 'LISTENING', processName: 'node.exe' },
              { port: 8080, localAddress: '192.168.1.5', state: 'LISTENING', processName: 'vite.exe' },
              { port: 80, localAddress: '0.0.0.0', state: 'LISTENING', processName: 'nginx.exe' },
              { port: 4444, localAddress: '127.0.0.1', state: 'LISTENING', processName: 'unknown.exe' }
            ]
          },
          systemSummary: {}
        })
      }
    } as never)

    expect(service.classifyPort({ port: 3000, ip: '127.0.0.1' }).tier).toBe('Local')
    expect(service.classifyPort({ port: 8080, ip: '192.168.1.5' }).tier).toBe('LAN')
    expect(service.classifyPort({ port: 80, ip: '0.0.0.0' }).tier).toBe('WAN-Capable')
    expect(service.classifyPort({ port: 4444, ip: '127.0.0.1' }).tier).toBe('Suspicious')

    const added = service.addBlocklist({ port: 9090, reason: 'vitest', confirmedBy: 'vitest' })
    expect(added.source).toBe('user')
    expect(service.listBlocklist().some(entry => entry.port === 9090 && entry.source === 'user')).toBe(true)
    expect(service.classifyPort({ port: 9090, ip: '127.0.0.1' }).tier).toBe('Suspicious')

    const banner = service.publicBannerState()
    expect(banner.wanCount).toBe(1)
    expect(banner.suspiciousCount).toBe(1)
    expect(banner.ports.map(port => port.port)).toEqual(expect.arrayContaining([80, 4444]))

    await service.invokeCommand({ commandId: 'port.blocklist.add', args: { port: 8081, reason: 'cmdk' }, confirmedBy: 'vitest' })
    expect(service.listBlocklist().some(entry => entry.port === 8081 && entry.reason === 'cmdk')).toBe(true)

    expect(service.removeBlocklist({ port: 9090, confirmedBy: 'vitest' }).removed).toBe(1)
    expect(service.resetBlocklist({ confirmedBy: 'vitest' }).clearedUserEntries).toBe(1)
  })
})

async function waitForRecordingEvent(predicate: () => Promise<boolean>, timeoutMs = 1500): Promise<void> {
  const startedAt = Date.now()
  while (Date.now() - startedAt < timeoutMs) {
    if (await predicate()) return
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  throw new Error('Timed out waiting for recording event')
}
