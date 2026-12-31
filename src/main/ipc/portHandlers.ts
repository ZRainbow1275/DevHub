import { ipcMain, BrowserWindow, type WebContents } from 'electron'
import {
  IPC_CHANNELS_EXT,
  type PortInfo,
  type PortTopologyData,
  type PortFocusData,
  type PortDetailIncrementalResult,
  type ProcessDeepDetail,
  type ProcessInfo,
  type ProcessInfoExtended,
  type ProcessProbeUnavailableReason
} from '@shared/types-extended'
import {
  createPortDetailTargetKey,
  portTargetResolutionRequestSchema,
  portTargetResolutionResultSchema,
  portDetailRequestSchema,
  portReleaseRequestSchema,
  type PortDetailRequest,
  type PortDetailTarget,
  type PortTargetResolutionRequest,
  type PortTargetResolutionResult
} from '@shared/schemas/r8-runtime'
import { PortScanner } from '../services/PortScanner'
import { ProcessGenerationMismatchError, SystemProcessScanner } from '../services/SystemProcessScanner'
import { ScannerCache } from '../services/ScannerCache'
import { ScannerRegistry } from '../services/runtime/ScannerRegistry'
import { validatePort, validatePortArray } from '../utils/validation'
import { withRateLimit, RATE_LIMITS } from '../utils/rateLimiter'
import type { SharedMonitorRuntime } from './runtimeBundle'

let portScanner: PortScanner | null = null
let portScannerCache: ScannerCache | null = null
let detailProcessScanner: SystemProcessScanner | null = null
let ownsDetailProcessScanner = false

interface PortDetailSenderAuthorizer {
  isPortDetailSender: (senderId: number, target: PortDetailTarget) => boolean
  isPortFullSender?: (senderId: number) => boolean
  resolvePortDetailTarget?: (input: PortTargetResolutionRequest) => PortTargetResolutionResult | Promise<PortTargetResolutionResult>
}

interface PortDetailWorkResult {
  data: PortFocusData | null
  source: PortDetailIncrementalResult['source']
  isStale: boolean
  failure?: PortDetailIncrementalResult['failure']
}

interface CachedPortFocusResult {
  data: PortFocusData | null
  unavailableReason?: 'port-target-missing' | 'port-target-reused'
}

interface ActivePortDetailWork {
  key: string
  target: PortDetailTarget
  revision: number
  controller: AbortController
  leases: Map<string, { senderId: number; requestId: string }>
  promise: Promise<PortDetailWorkResult>
  settled: boolean
}

interface WatchedSender {
  sender: WebContents
  onDestroyed: (...args: unknown[]) => void
  onNavigation: (...args: unknown[]) => void
}

// Exact-target work is shared, while every sender/request pair keeps its own lease.
const activePortQueries = new Map<string, ActivePortDetailWork>()
const watchedPortDetailSenders = new Map<number, WatchedSender>()
const MAX_PARALLEL_PORT_QUERIES = 3
let portDetailRevision = 0

function portDetailFailure(
  code: NonNullable<PortDetailIncrementalResult['failure']>['code'],
  unavailableReason: NonNullable<PortDetailIncrementalResult['failure']>['unavailableReason'],
  message: string,
  retryable = true
): NonNullable<PortDetailIncrementalResult['failure']> {
  return { code, unavailableReason, message, retryable }
}

function portDetailLeaseKey(senderId: number, requestId: string): string {
  return `${senderId}:${requestId}`
}

function senderHasPortDetailLease(senderId: number): boolean {
  for (const work of activePortQueries.values()) {
    for (const lease of work.leases.values()) {
      if (lease.senderId === senderId) return true
    }
  }
  return false
}

function unwatchPortDetailSender(senderId: number): void {
  const watched = watchedPortDetailSenders.get(senderId)
  if (!watched) return
  watched.sender.removeListener('destroyed', watched.onDestroyed)
  watched.sender.removeListener('did-start-navigation', watched.onNavigation)
  watchedPortDetailSenders.delete(senderId)
}

function releasePortDetailLease(work: ActivePortDetailWork, leaseKey: string): boolean {
  const lease = work.leases.get(leaseKey)
  if (!lease) return false
  work.leases.delete(leaseKey)
  if (!senderHasPortDetailLease(lease.senderId)) unwatchPortDetailSender(lease.senderId)
  if (work.leases.size === 0) {
    if (!work.settled) work.controller.abort()
    if (activePortQueries.get(work.key) === work) activePortQueries.delete(work.key)
  }
  return true
}

function releaseSenderPortDetailLeases(senderId: number): void {
  for (const work of [...activePortQueries.values()]) {
    for (const [leaseKey, lease] of [...work.leases.entries()]) {
      if (lease.senderId === senderId) releasePortDetailLease(work, leaseKey)
    }
  }
  unwatchPortDetailSender(senderId)
}

function watchPortDetailSender(sender: WebContents): void {
  if (watchedPortDetailSenders.has(sender.id)) return
  const onDestroyed = () => releaseSenderPortDetailLeases(sender.id)
  const onNavigation = () => releaseSenderPortDetailLeases(sender.id)
  watchedPortDetailSenders.set(sender.id, {
    sender,
    onDestroyed,
    onNavigation
  })
  sender.once('destroyed', onDestroyed)
  sender.once('did-start-navigation', onNavigation)
}

function portMatchesTarget(port: PortInfo, target: PortDetailTarget): boolean {
  if (
    port.port !== target.port
    || port.protocol !== target.protocol
    || port.localAddress !== target.localAddress
  ) return false
  return target.owner.kind === 'ownerless'
    ? port.pid <= 0
    : port.pid === target.owner.pid
}

function isWildcardLocalAddress(localAddress: string): boolean {
  const normalized = localAddress.trim().toLowerCase()
  return normalized.startsWith('0.0.0.0:')
    || normalized.startsWith('[::]:')
    || /^:::\d+$/.test(normalized)
}

function connectionMatchesTarget(port: PortInfo, target: PortDetailTarget): boolean {
  if (port.state === 'LISTENING' || port.port !== target.port || port.protocol !== target.protocol) return false
  const ownerMatches = target.owner.kind === 'ownerless' ? port.pid <= 0 : port.pid === target.owner.pid
  if (!ownerMatches) return false
  return isWildcardLocalAddress(target.localAddress) || port.localAddress === target.localAddress
}

function sectionAvailability(
  state: PortFocusData['availability'][keyof PortFocusData['availability']]['state'],
  provenance: PortFocusData['availability'][keyof PortFocusData['availability']]['provenance'],
  observedAt: number,
  reason?: string,
  unavailableReason?: ProcessProbeUnavailableReason,
  requiresElevation?: boolean
): PortFocusData['availability'][keyof PortFocusData['availability']] {
  return {
    state,
    provenance,
    observedAt,
    reason,
    unavailableReason,
    requiresElevation,
    retryable: state === 'stale' || state === 'partial' || state === 'unavailable'
  }
}

/**
 * Build PortFocusData from cached port list (fast, no PowerShell calls).
 */
function buildCachedFocusData(
  target: PortDetailTarget,
  cachedPorts: PortInfo[],
  cachedProcesses: ProcessInfo[],
  cacheObservedAt: number,
  cacheIsStale: boolean,
  processObservedAt: number,
  processError: string | null,
  processScanner?: Pick<SystemProcessScanner, 'getBasicRelationship'>
): CachedPortFocusResult {
  const portInfo = cachedPorts.find(port => portMatchesTarget(port, target) && port.state === 'LISTENING')
    ?? cachedPorts.find(port => portMatchesTarget(port, target))
  if (!portInfo) return { data: null, unavailableReason: 'port-target-missing' }

  const relationship = target.owner.kind === 'process'
    ? processScanner?.getBasicRelationship(target.owner.pid) ?? null
    : null
  const exactRelationship = target.owner.kind === 'process'
    && relationship?.self.startTimeReal === target.owner.processStartedAt
    ? relationship
    : null
  if (target.owner.kind === 'process') {
    const processOwner = target.owner
    const ownerPid = processOwner.pid
    const cachedGeneration = cachedProcesses.find(process => process.pid === ownerPid)?.startTimeReal
    const relationshipGeneration = relationship?.self.startTimeReal
    const observedGenerations = [cachedGeneration, relationshipGeneration]
      .filter((value): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0)
    if (observedGenerations.some(generation => generation !== processOwner.processStartedAt)) {
      return { data: null, unavailableReason: 'port-target-reused' }
    }
  }

  const siblingPorts = target.owner.kind === 'process'
    ? cachedPorts.filter(port => (
        port.pid === portInfo.pid
        && port.port !== target.port
      ))
    : []
  const connectionDirection = cachedPorts.some(port => (
    port.state === 'LISTENING'
    && port.port === target.port
    && port.protocol === target.protocol
    && (target.owner.kind === 'ownerless' ? port.pid <= 0 : port.pid === target.owner.pid)
    && (port.localAddress === target.localAddress || isWildcardLocalAddress(port.localAddress))
  )) ? 'inbound' as const : 'outbound' as const
  const connections = cachedPorts
    .filter(port => connectionMatchesTarget(port, target))
    .map(port => ({
      localAddress: port.localAddress,
      foreignAddress: port.foreignAddress,
      state: port.state,
      foreignProcessName: undefined,
      direction: connectionDirection
    }))
  const cacheState = (items: readonly unknown[]) => cacheIsStale
    ? 'stale' as const
    : items.length > 0 ? 'ready' as const : 'empty' as const
  const processState = target.owner.kind === 'ownerless'
    ? 'empty' as const
    : exactRelationship?.self ? 'partial' as const : 'unavailable' as const
  const childrenState = target.owner.kind === 'ownerless'
    ? 'empty' as const
    : !exactRelationship ? 'unavailable' as const : 'partial' as const

  return { data: {
      port: portInfo,
      process: exactRelationship?.self ?? null,
      siblingPorts,
      connections,
      processChildren: exactRelationship?.children ?? [],
      availability: {
      process: sectionAvailability(
        processState,
        target.owner.kind === 'ownerless' ? 'scanner-cache' : 'process-scanner',
        processObservedAt,
        processState === 'unavailable'
          ? (processError || 'process relationship is unavailable')
          : processState === 'partial' ? 'targeted process enrichment is pending' : undefined
      ),
      siblingPorts: sectionAvailability(
        cacheState(siblingPorts),
        'scanner-cache',
        cacheObservedAt,
        cacheIsStale ? 'port cache is stale' : undefined
      ),
      connections: sectionAvailability(
        cacheState(connections),
        'scanner-cache',
        cacheObservedAt,
        cacheIsStale ? 'port cache is stale' : undefined
      ),
      processChildren: sectionAvailability(
        childrenState,
        target.owner.kind === 'ownerless' ? 'scanner-cache' : 'process-scanner',
        processObservedAt,
        childrenState === 'unavailable'
          ? (processError || 'process relationship is unavailable')
          : childrenState === 'partial' ? 'basic process snapshot does not prove an empty child set' : undefined
      )
      }
    }
  }
}

function processFromDeepDetail(
  detail: ProcessDeepDetail,
  current: ProcessInfoExtended | null,
  target: Extract<PortDetailTarget['owner'], { kind: 'process' }>,
  port: PortInfo
): ProcessInfoExtended {
  const unavailableFields = new Set(detail.availability.unavailableFields)
  const currentUnavailableFields = new Set(current?.unavailableFields ?? [])
  const hasTrustedCurrentNumber = (
    field: string,
    value: number | undefined,
    positive = false
  ): value is number => (
    value !== undefined
    && Number.isFinite(value)
    && (!positive || value > 0)
    && !currentUnavailableFields.has(field)
  )
  if (hasTrustedCurrentNumber('cpuPercent', current?.cpu)) unavailableFields.delete('cpuPercent')
  if (hasTrustedCurrentNumber('memoryRSS', current?.memory, true)) unavailableFields.delete('memoryRSS')
  if (hasTrustedCurrentNumber('threadCount', current?.threadCount)) unavailableFields.delete('threadCount')
  if (hasTrustedCurrentNumber('handleCount', current?.handleCount)) unavailableFields.delete('handleCount')
  const parent = detail.ancestorChain.at(-1)
  const ppid = parent?.pid ?? current?.ppid ?? 0
  const parentName = parent?.name ?? current?.parentName
  const commandLine = detail.commandLine || current?.commandLine || current?.command || ''
  const workingDir = detail.workingDirectory || current?.workingDir
  const userName = detail.userName || current?.userName
  const executablePath = detail.executablePath || current?.executablePath
  if (detail.commandLine || (commandLine && !currentUnavailableFields.has('commandLine'))) unavailableFields.delete('commandLine')
  if (detail.workingDirectory || (workingDir && !currentUnavailableFields.has('workingDirectory'))) unavailableFields.delete('workingDirectory')
  if (detail.userName || (userName && !currentUnavailableFields.has('userName'))) unavailableFields.delete('userName')
  if (detail.executablePath || (executablePath && !currentUnavailableFields.has('executablePath'))) unavailableFields.delete('executablePath')
  if (parent || (current && !currentUnavailableFields.has('ppid'))) unavailableFields.delete('ppid')

  return {
    ...(current ?? {
      pid: target.pid,
      ppid: 0,
      name: detail.name || port.processName,
      command: detail.commandLine,
      cpu: detail.cpuPercent,
      memory: detail.memoryRSS,
      status: 'unknown',
      startTime: target.processStartedAt,
      startTimeReal: target.processStartedAt,
      type: 'other',
      childPids: [],
      siblingPids: [],
      threadCount: detail.threadCount,
      handleCount: detail.handleCount,
      ports: [port.port],
      relatedWindowHwnds: [],
      cpuHistory: detail.cpuHistory,
      memoryHistory: [],
      commandLine: detail.commandLine
    }),
    name: detail.name || current?.name || port.processName,
    ppid,
    parentName,
    command: commandLine,
    commandLine,
    executablePath,
    services: detail.services?.length ? detail.services : current?.services,
    workingDir,
    cpu: detail.availability.unavailableFields.includes('cpuPercent') ? (current?.cpu ?? detail.cpuPercent) : detail.cpuPercent,
    memory: detail.availability.unavailableFields.includes('memoryRSS') ? (current?.memory ?? detail.memoryRSS) : detail.memoryRSS,
    threadCount: detail.availability.unavailableFields.includes('threadCount') ? (current?.threadCount ?? detail.threadCount) : detail.threadCount,
    handleCount: detail.availability.unavailableFields.includes('handleCount') ? (current?.handleCount ?? detail.handleCount) : detail.handleCount,
    userName,
    elevatedFieldsAvailable: !detail.requiresElevation,
    startTime: target.processStartedAt,
    startTimeReal: target.processStartedAt,
    childPids: detail.children.map(child => child.pid),
    unavailableFields: [...unavailableFields]
  }
}

async function enrichPortFocusData(
  target: PortDetailTarget,
  data: PortFocusData,
  scanner: Pick<SystemProcessScanner, 'getProcessDeepDetail'> | null,
  signal: AbortSignal
): Promise<PortDetailWorkResult> {
  if (target.owner.kind !== 'process' || !scanner) {
    return { data, source: 'cache', isStale: data.availability.process.state === 'unavailable' }
  }
  const detail = await scanner.getProcessDeepDetail(target.owner.pid, {
    processStartedAt: target.owner.processStartedAt,
    force: true,
    priority: 'interactive',
    deadlineMs: 6_000,
    signal
  })
  if (signal.aborted) return {
    data: null,
    source: 'cache',
    isStale: true,
    failure: portDetailFailure('E_CANCELLED', 'cancelled', 'Port detail request was cancelled')
  }
  if (!detail || detail.pid !== target.owner.pid || detail.processStartedAt !== target.owner.processStartedAt) {
    return {
      data: null,
      source: 'incremental',
      isStale: true,
      failure: portDetailFailure('E_STALE', 'port-target-reused', 'The port owner generation changed')
    }
  }
  if (detail.availability.source !== 'powershell' && detail.availability.source !== 'native') {
    return {
      data: null,
      source: 'cache',
      isStale: true,
      failure: portDetailFailure(
        'E_NOT_READY',
        'scanner-unavailable',
        'The exact port owner generation could not be verified'
      )
    }
  }
  const observedAt = detail.availability.triedAt
  const unavailableReason = detail.availability.unavailableReason
  const unavailable = detail.availability.state === 'unavailable'
  const processState = unavailable ? 'unavailable' : detail.availability.state === 'partial' ? 'partial' : 'ready'
  const processChildren = unavailable
    ? data.processChildren
    : detail.children.map(child => ({
        pid: child.pid,
        name: child.name,
        cpu: child.cpuPercent,
        memory: child.memoryMB
      }))
  const childLineageComplete = !detail.availability.unavailableFields.includes('children')
  const childrenState = unavailable
    ? data.availability.processChildren.state
    : childLineageComplete ? (processChildren.length > 0 ? 'ready' : 'empty') : 'partial'
  return {
    data: {
      ...data,
      process: processFromDeepDetail(detail, data.process, target.owner, data.port),
      processChildren,
      availability: {
        ...data.availability,
        process: sectionAvailability(
          processState,
          'process-scanner',
          observedAt,
          processState === 'ready' ? undefined : (unavailableReason ?? 'some targeted process fields are unavailable'),
          unavailableReason,
          detail.requiresElevation
        ),
        processChildren: sectionAvailability(
          childrenState,
          'process-scanner',
          observedAt,
          childrenState === 'partial' ? 'targeted process snapshot returned a partial child set' : undefined
        )
      }
    },
    source: 'incremental',
    isStale: unavailable
  }
}

function createPortDetailWork(target: PortDetailTarget): ActivePortDetailWork {
  if (activePortQueries.size >= MAX_PARALLEL_PORT_QUERIES) {
    throw Object.assign(new Error('E_BUSY:too many distinct port detail targets are active'), { code: 'E_BUSY' })
  }

  const key = createPortDetailTargetKey(target)
  const controller = new AbortController()
  const work: ActivePortDetailWork = {
    key,
    target,
    revision: ++portDetailRevision,
    controller,
    leases: new Map(),
    settled: false,
    promise: Promise.resolve({
      data: null,
      source: 'cache',
      isStale: true,
      failure: portDetailFailure('E_CANCELLED', 'cancelled', 'Port detail request was cancelled')
    })
  }
  work.promise = Promise.resolve().then(async (): Promise<PortDetailWorkResult> => {
    if (controller.signal.aborted) return {
      data: null,
      source: 'cache',
      isStale: true,
      failure: portDetailFailure('E_CANCELLED', 'cancelled', 'Port detail request was cancelled')
    }
    if (!portScanner) return {
      data: null,
      source: 'cache',
      isStale: true,
      failure: portDetailFailure(
        'E_NOT_READY',
        'scanner-unavailable',
        'The port scanner is not ready to verify the exact socket'
      )
    }
    const { ports: livePorts, coverage } = await portScanner.scanAllWithCoverage()
    if (controller.signal.aborted) return {
      data: null,
      source: 'cache',
      isStale: true,
      failure: portDetailFailure('E_CANCELLED', 'cancelled', 'Port detail request was cancelled')
    }
    const cachedProcesses = portScannerCache?.getProcesses() ?? []
    const scanStatus = portScannerCache?.getScanStatus()
    const processObservedAt = scanStatus?.processes?.lastUpdated ?? 0
    const processError = scanStatus?.processes?.error ?? null
    const cachedFocus = buildCachedFocusData(
      target,
      livePorts,
      cachedProcesses,
      Date.now(),
      false,
      Math.max(0, processObservedAt),
      processError,
      detailProcessScanner ?? undefined
    )
    const data = cachedFocus.data
    if (!data) {
      const udpCoverageUnavailable = target.protocol === 'UDP' && !coverage.UDP
      return {
        data: null,
        source: 'cache',
        isStale: true,
        failure: udpCoverageUnavailable
          ? portDetailFailure(
              'E_NOT_READY',
              'scanner-unavailable',
              'The current port provider cannot verify UDP sockets'
            )
          : portDetailFailure(
              'E_STALE',
              cachedFocus.unavailableReason ?? 'port-target-missing',
              cachedFocus.unavailableReason === 'port-target-reused'
                ? 'The port owner generation changed'
                : 'The exact port target is no longer present'
            )
      }
    }
    if (target.owner.kind === 'process' && !detailProcessScanner) return {
      data: null,
      source: 'cache',
      isStale: true,
      failure: portDetailFailure(
        'E_NOT_READY',
        'scanner-unavailable',
        'The exact port owner generation is not yet available'
      )
    }
    try {
      const enriched = await enrichPortFocusData(
        target,
        data,
        detailProcessScanner,
        controller.signal
      )
      return enriched
    } catch (reason) {
      if (controller.signal.aborted || reason instanceof ProcessGenerationMismatchError) {
        return {
          data: null,
          source: 'incremental',
          isStale: true,
          failure: controller.signal.aborted
            ? portDetailFailure('E_CANCELLED', 'cancelled', 'Port detail request was cancelled')
            : portDetailFailure('E_STALE', 'process-generation-changed', 'The port owner generation changed')
        }
      }
      return {
        data: null,
        source: 'cache',
        isStale: true,
        failure: portDetailFailure(
          'E_NOT_READY',
          'scanner-unavailable',
          reason instanceof Error ? reason.message : 'The exact port owner generation could not be verified'
        )
      }
    }
  }).catch((reason): PortDetailWorkResult => ({
    data: null,
    source: 'cache',
    isStale: true,
    failure: portDetailFailure(
      'E_PROVIDER',
      'provider-error',
      reason instanceof Error ? reason.message : 'Port detail provider failed'
    )
  })).then(result => {
    work.settled = true
    if (work.leases.size === 0 && activePortQueries.get(key) === work) activePortQueries.delete(key)
    return result
  })
  activePortQueries.set(key, work)
  return work
}

function assertPortDetailSender(
  mainWindow: BrowserWindow,
  authorizer: PortDetailSenderAuthorizer | undefined,
  senderId: number,
  target: PortDetailTarget
): void {
  if (mainWindow.webContents.id === senderId) return
  if (authorizer?.isPortDetailSender(senderId, target)) return
  throw Object.assign(new Error('E_PERMISSION:sender is not authorized for this port detail target'), { code: 'E_PERMISSION' })
}

export function setupPortHandlers(
  mainWindow: BrowserWindow,
  scanner?: PortScanner,
  cache?: ScannerCache,
  runtime?: SharedMonitorRuntime,
  portDetailAuthorizer?: PortDetailSenderAuthorizer
): void {
  const registeredPortScanner = ScannerRegistry.getInstance('port')
  const registeredCache = ScannerRegistry.getInstance('scannerCache')
  const registeredProcessScanner = ScannerRegistry.getInstance('process')

  portScanner = scanner ?? registeredPortScanner ?? new PortScanner()
  portScannerCache = cache ?? registeredCache ?? null
  detailProcessScanner = runtime?.processScanner ?? registeredProcessScanner ?? null
  ownsDetailProcessScanner = false

  ipcMain.handle(IPC_CHANNELS_EXT.PORT_SCAN, withRateLimit(
    IPC_CHANNELS_EXT.PORT_SCAN, RATE_LIMITS.SCAN,
    async (): Promise<PortInfo[]> => {
      if (!portScanner) return []
      return portScanner.scanAll()
    }
  ))

  ipcMain.handle(IPC_CHANNELS_EXT.PORT_CHECK, withRateLimit(
    IPC_CHANNELS_EXT.PORT_CHECK, RATE_LIMITS.QUERY,
    async (_, port: unknown): Promise<PortInfo | null> => {
      if (!portScanner) return null
      validatePort(port)
      return portScanner.checkPort(port)
    }
  ))

  ipcMain.handle(IPC_CHANNELS_EXT.PORT_RELEASE, withRateLimit(
    IPC_CHANNELS_EXT.PORT_RELEASE, RATE_LIMITS.ACTION,
    async (event, input: unknown): Promise<boolean> => {
      const request = portReleaseRequestSchema.parse(input)
      assertPortDetailSender(mainWindow, portDetailAuthorizer, event.sender.id, request.target)
      if (!portScanner) {
        throw Object.assign(new Error('E_UNAVAILABLE:port scanner is not ready'), { code: 'E_UNAVAILABLE' })
      }
      if (request.target.port < 1024) {
        throw new Error('Refused to release system port')
      }
      const result = await portScanner.releasePortTarget(request.target)

      if (result) {
        // Notify about conflict resolution
        mainWindow.webContents.send(IPC_CHANNELS_EXT.PORT_CONFLICT, { port: request.target.port, resolved: true })
      }

      return result
    }
  ))

  ipcMain.handle('port:scan-common', withRateLimit(
    'port:scan-common', RATE_LIMITS.SCAN,
    async (): Promise<PortInfo[]> => {
      if (!portScanner) return []
      return portScanner.scanCommonPorts()
    }
  ))

  ipcMain.handle('port:is-available', withRateLimit(
    'port:is-available', RATE_LIMITS.QUERY,
    async (_, port: unknown): Promise<boolean> => {
      if (!portScanner) return true
      validatePort(port)
      return portScanner.isPortAvailable(port)
    }
  ))

  ipcMain.handle('port:find-available', withRateLimit(
    'port:find-available', RATE_LIMITS.QUERY,
    async (_, startPort: unknown): Promise<number> => {
      if (!portScanner) return 3000
      validatePort(startPort)
      return portScanner.findAvailablePort(startPort)
    }
  ))

  ipcMain.handle('port:detect-conflicts', withRateLimit(
    'port:detect-conflicts', RATE_LIMITS.QUERY,
    async (_, ports: unknown): Promise<PortInfo[]> => {
      if (!portScanner) return []
      validatePortArray(ports)
      return portScanner.detectConflicts(ports)
    }
  ))

  ipcMain.handle(IPC_CHANNELS_EXT.PORT_TOPOLOGY, withRateLimit(
    IPC_CHANNELS_EXT.PORT_TOPOLOGY, RATE_LIMITS.SCAN,
    async (): Promise<PortTopologyData> => {
      if (!portScanner) return { nodes: [], edges: [] }
      return portScanner.buildTopology()
    }
  ))

  ipcMain.handle(IPC_CHANNELS_EXT.PORT_GET_FOCUS_DATA, withRateLimit(
    IPC_CHANNELS_EXT.PORT_GET_FOCUS_DATA, RATE_LIMITS.QUERY,
    async (event, port: unknown): Promise<PortFocusData | null> => {
      if (event.sender.id !== mainWindow.webContents.id) {
        throw Object.assign(new Error('E_PERMISSION:legacy port focus data is main-renderer only'), { code: 'E_PERMISSION' })
      }
      if (!portScanner) return null
      validatePort(port)
      if (!detailProcessScanner) {
        const sharedProcessScanner = ScannerRegistry.getInstance('process')
        if (sharedProcessScanner) {
          detailProcessScanner = sharedProcessScanner
          ownsDetailProcessScanner = false
        } else {
          try {
            detailProcessScanner = new SystemProcessScanner(portScanner)
            ownsDetailProcessScanner = true
          } catch {
            detailProcessScanner = null
            ownsDetailProcessScanner = false
          }
        }
      }
      return portScanner.getPortFocusData(port, detailProcessScanner ?? undefined)
    }
  ))

  // ==================== Incremental Port Detail (Cache-First + Timeout) ====================

  ipcMain.handle('port:get-detail-incremental', withRateLimit(
    'port:get-detail-incremental', RATE_LIMITS.QUERY,
    async (event, input: unknown): Promise<PortDetailIncrementalResult> => {
      const request = portDetailRequestSchema.parse(input)
      const senderId = event.sender.id
      assertPortDetailSender(mainWindow, portDetailAuthorizer, senderId, request.target)

      const targetKey = createPortDetailTargetKey(request.target)
      const work = activePortQueries.get(targetKey) ?? createPortDetailWork(request.target)
      const leaseKey = portDetailLeaseKey(senderId, request.requestId)
      work.leases.set(leaseKey, { senderId, requestId: request.requestId })
      watchPortDetailSender(event.sender)

      try {
        const result = await work.promise
        const leaseStillActive = work.leases.has(leaseKey)
        return {
          target: request.target,
          requestId: request.requestId,
          revision: work.revision,
          data: leaseStillActive ? result.data : null,
          source: result.source,
          isStale: leaseStillActive ? result.isStale : true,
          failure: leaseStillActive
            ? result.failure
            : portDetailFailure('E_CANCELLED', 'cancelled', 'Port detail request was cancelled')
        }
      } finally {
        releasePortDetailLease(work, leaseKey)
      }
    }
  ))

  ipcMain.handle(IPC_CHANNELS_EXT.PORT_RESOLVE_TARGET, withRateLimit(
    IPC_CHANNELS_EXT.PORT_RESOLVE_TARGET, RATE_LIMITS.QUERY,
    async (event, input: unknown): Promise<PortTargetResolutionResult> => {
      const request = portTargetResolutionRequestSchema.parse(input)
      if (event.sender.id !== mainWindow.webContents.id) {
        if (!request.expectedTarget && !portDetailAuthorizer?.isPortFullSender?.(event.sender.id)) {
          throw Object.assign(new Error('E_PERMISSION:port target resolution requires an owned exact target'), { code: 'E_PERMISSION' })
        }
        if (request.expectedTarget) {
          assertPortDetailSender(mainWindow, portDetailAuthorizer, event.sender.id, request.expectedTarget)
        }
      }
      return portDetailAuthorizer?.resolvePortDetailTarget
        ? portDetailAuthorizer.resolvePortDetailTarget(request)
        : portTargetResolutionResultSchema.parse({
            requestId: request.requestId,
            observedAt: Date.now(),
            status: 'scanner-not-ready',
            target: null,
            retryable: true
          })
    }
  ))

  // Release only the exact sender/request lease; other presentations keep shared work alive.
  ipcMain.handle('port:cancel-query', async (event, input: unknown): Promise<boolean> => {
    runtime?.metricsCollector?.trackIpcChannel('port:cancel-query')
    const request: PortDetailRequest = portDetailRequestSchema.parse(input)
    const senderId = event.sender.id
    assertPortDetailSender(mainWindow, portDetailAuthorizer, senderId, request.target)
    const work = activePortQueries.get(createPortDetailTargetKey(request.target))
    if (!work) return false
    return releasePortDetailLease(work, portDetailLeaseKey(senderId, request.requestId))
  })
}

export function cleanupPortHandlers(): void {
  // Cancel all active queries
  for (const work of activePortQueries.values()) work.controller.abort()
  activePortQueries.clear()
  for (const senderId of [...watchedPortDetailSenders.keys()]) unwatchPortDetailSender(senderId)
  portDetailRevision = 0
  if (detailProcessScanner && ownsDetailProcessScanner) {
    detailProcessScanner.cleanup()
  }
  detailProcessScanner = null
  ownsDetailProcessScanner = false

  ipcMain.removeHandler(IPC_CHANNELS_EXT.PORT_SCAN)
  ipcMain.removeHandler(IPC_CHANNELS_EXT.PORT_CHECK)
  ipcMain.removeHandler(IPC_CHANNELS_EXT.PORT_RESOLVE_TARGET)
  ipcMain.removeHandler(IPC_CHANNELS_EXT.PORT_RELEASE)
  ipcMain.removeHandler('port:scan-common')
  ipcMain.removeHandler('port:is-available')
  ipcMain.removeHandler('port:find-available')
  ipcMain.removeHandler('port:detect-conflicts')
  ipcMain.removeHandler(IPC_CHANNELS_EXT.PORT_TOPOLOGY)
  ipcMain.removeHandler(IPC_CHANNELS_EXT.PORT_GET_FOCUS_DATA)
  ipcMain.removeHandler('port:get-detail-incremental')
  ipcMain.removeHandler('port:cancel-query')
  portScanner = null
  portScannerCache = null
}
