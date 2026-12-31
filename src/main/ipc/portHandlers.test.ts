import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IPC_CHANNELS_EXT, type PortDetailIncrementalResult, type PortFocusData, type PortInfo, type ProcessDeepDetail } from '@shared/types-extended'
import type {
  PortDetailRequest,
  PortDetailTarget,
  PortReleaseRequest,
  PortTargetResolutionRequest,
  PortTargetResolutionResult
} from '@shared/schemas/r8-runtime'
import { cleanupPortHandlers, setupPortHandlers } from './portHandlers'

const electronMock = vi.hoisted(() => {
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  return {
    handlers,
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      handlers.set(channel, handler)
    }),
    removeHandler: vi.fn((channel: string) => {
      handlers.delete(channel)
    })
  }
})

vi.mock('electron', () => ({
  BrowserWindow: class BrowserWindow {},
  ipcMain: {
    handle: electronMock.handle,
    removeHandler: electronMock.removeHandler
  }
}))

vi.mock('../utils/rateLimiter', () => ({
  RATE_LIMITS: { SCAN: 1, QUERY: 1, ACTION: 1 },
  withRateLimit: (_channel: string, _limit: number, handler: (...args: unknown[]) => unknown) => handler
}))

vi.mock('../services/runtime/ScannerRegistry', () => ({
  ScannerRegistry: { getInstance: vi.fn(() => null) }
}))

const REQUEST_A = '11111111-1111-4111-8111-111111111111'
const REQUEST_B = '22222222-2222-4222-8222-222222222222'

function portInfo(overrides: Partial<PortInfo> = {}): PortInfo {
  return {
    port: 3000,
    pid: 4242,
    processName: 'node.exe',
    state: 'LISTENING',
    protocol: 'TCP',
    localAddress: '127.0.0.1:3000',
    foreignAddress: '*:*',
    ...overrides
  }
}

function target(overrides: Partial<PortDetailTarget> = {}): PortDetailTarget {
  return {
    kind: 'port',
    protocol: 'TCP',
    localAddress: '127.0.0.1:3000',
    port: 3000,
    owner: { kind: 'process', pid: 4242, processStartedAt: 1_000 },
    ...overrides
  }
}

function event(senderId: number) {
  return {
    sender: {
      id: senderId,
      once: vi.fn(),
      removeListener: vi.fn(),
      isDestroyed: vi.fn(() => false)
    }
  }
}

function incrementalHandler() {
  const handler = electronMock.handlers.get('port:get-detail-incremental')
  if (!handler) throw new Error('incremental port handler was not registered')
  return handler as (_event: unknown, request: PortDetailRequest) => Promise<PortDetailIncrementalResult>
}

function cancelHandler() {
  const handler = electronMock.handlers.get('port:cancel-query')
  if (!handler) throw new Error('port cancel handler was not registered')
  return handler as (_event: unknown, request: PortDetailRequest) => Promise<boolean>
}

function releaseHandler() {
  const handler = electronMock.handlers.get('port:release')
  if (!handler) throw new Error('port release handler was not registered')
  return handler as (_event: unknown, request: PortReleaseRequest) => Promise<boolean>
}

function resolutionHandler() {
  const handler = electronMock.handlers.get(IPC_CHANNELS_EXT.PORT_RESOLVE_TARGET)
  if (!handler) throw new Error('port target resolution handler was not registered')
  return handler as (_event: unknown, request: PortTargetResolutionRequest) => Promise<PortTargetResolutionResult>
}

function legacyFocusHandler() {
  const handler = electronMock.handlers.get(IPC_CHANNELS_EXT.PORT_GET_FOCUS_DATA)
  if (!handler) throw new Error('legacy port focus handler was not registered')
  return handler as (_event: unknown, port: number) => Promise<PortFocusData | null>
}

function setup(input: {
  ports?: PortInfo[]
  livePorts?: PortInfo[]
  liveCoverage?: { TCP: boolean; UDP: boolean }
  processStartedAt?: number
  cachedProcessStartedAt?: number
  processInventoryReady?: boolean
  relationship?: ReturnType<typeof relationship> | null
  children?: ProcessDeepDetail['children']
  deepDetail?: Partial<ProcessDeepDetail>
  authorized?: (senderId: number, target: PortDetailTarget) => boolean
  portFullAuthorized?: (senderId: number) => boolean
  resolvePortDetailTarget?: (request: PortTargetResolutionRequest) => PortTargetResolutionResult | Promise<PortTargetResolutionResult>
} = {}) {
  const ports = input.ports ?? [portInfo()]
  const getPortDetailIncremental = vi.fn()
  const getPortFocusData = vi.fn(async (): Promise<PortFocusData | null> => null)
  const livePorts = input.livePorts ?? ports
  const scanAll = vi.fn(async (): Promise<PortInfo[]> => livePorts)
  const scanAllWithCoverage = vi.fn(async () => ({
    ports: livePorts,
    coverage: input.liveCoverage ?? { TCP: true, UDP: true }
  }))
  const releasePortTarget = vi.fn(async (releaseTarget: PortDetailTarget) => {
    if (
      releaseTarget.owner.kind === 'process'
      && releaseTarget.owner.processStartedAt !== (input.processStartedAt ?? 1_000)
    ) {
      throw Object.assign(new Error('E_STALE:port owner generation changed after confirmation'), { code: 'E_STALE' })
    }
    return true
  })
  const getBasicRelationship = vi.fn(() => input.relationship === undefined
    ? relationship(input.processStartedAt ?? 1_000)
    : input.relationship)
  const getProcessDeepDetail = vi.fn(async (): Promise<ProcessDeepDetail> => {
    const availability = { state: 'available' as const, source: 'powershell' as const, unavailableFields: [], triedAt: 25 }
    return {
      pid: 4242,
      processStartedAt: input.processStartedAt ?? 1_000,
      startTime: new Date(input.processStartedAt ?? 1_000).toISOString(),
      name: 'node.exe',
      commandLine: 'node server.js',
      workingDirectory: 'D:/project',
      cpuPercent: 2,
      cpuHistory: [],
      memoryRSS: 128,
      memoryVMS: 256,
      threadCount: 7,
      handleCount: 44,
      userName: 'tester',
      executablePath: 'C:/node.exe',
      scriptPath: null,
      ioReadBytes: 0,
      ioWriteBytes: 0,
      networkConnections: [],
      loadedModules: [],
      environmentVariables: {},
      ancestorChain: [],
      children: input.children ?? [{ pid: 4300, name: 'worker.exe', cpuPercent: 1, memoryMB: 32 }],
      relatedProcesses: [],
      ...input.deepDetail,
      availability: { ...availability, ...input.deepDetail?.availability }
    }
  })
  setupPortHandlers(
    { webContents: { id: 1, send: vi.fn() } } as never,
    { scanAll, scanAllWithCoverage, getPortDetailIncremental, getPortFocusData, releasePortTarget } as never,
    {
      getPorts: () => ports,
      getProcesses: () => input.processInventoryReady === false
        ? []
        : [{ pid: 4242, startTimeReal: input.cachedProcessStartedAt ?? input.processStartedAt ?? 1_000 }],
      getScanStatus: () => ({ ports: { lastUpdated: Date.now() } })
    } as never,
    { processScanner: { getBasicRelationship, getProcessDeepDetail } } as never,
    {
      isPortDetailSender: input.authorized ?? ((senderId: number) => senderId !== 99),
      isPortFullSender: input.portFullAuthorized ?? (() => false),
      resolvePortDetailTarget: input.resolvePortDetailTarget
    }
  )
  return {
    getBasicRelationship,
    getPortDetailIncremental,
    getPortFocusData,
    getProcessDeepDetail,
    releasePortTarget,
    scanAll,
    scanAllWithCoverage
  }
}

function relationship(processStartedAt: number) {
  return {
    self: {
      pid: 4242,
      name: 'node.exe',
      cpu: 1,
      memory: 2,
      threadCount: 3,
      handleCount: 4,
      startTimeReal: processStartedAt,
      commandLine: 'node server.js'
    },
    children: [],
    ancestors: [],
    descendants: [],
    siblings: [],
    relatedPorts: [],
    relatedWindows: []
  } as never
}

describe('exact incremental port detail handler', () => {
  beforeEach(() => {
    electronMock.handlers.clear()
    electronMock.handle.mockClear()
    electronMock.removeHandler.mockClear()
  })

  afterEach(() => {
    cleanupPortHandlers()
  })

  it('forwards the complete typed port snapshot and expected identity to the main resolver', async () => {
    const resolvedTarget = target()
    const resolvePortDetailTarget = vi.fn(async (request: PortTargetResolutionRequest): Promise<PortTargetResolutionResult> => ({
      requestId: request.requestId,
      observedAt: 1_234,
      status: 'resolved',
      target: resolvedTarget,
      retryable: false
    }))
    setup({ resolvePortDetailTarget })
    const request: PortTargetResolutionRequest = {
      port: portInfo(),
      requestId: REQUEST_A,
      expectedTarget: resolvedTarget
    }

    await expect(resolutionHandler()(event(1), request)).resolves.toEqual({
      requestId: REQUEST_A,
      observedAt: 1_234,
      status: 'resolved',
      target: resolvedTarget,
      retryable: false
    })
    expect(resolvePortDetailTarget).toHaveBeenCalledExactlyOnceWith(request)
  })

  it('rejects numeric-only port identity before invoking the main resolver', async () => {
    const resolvePortDetailTarget = vi.fn()
    setup({ resolvePortDetailTarget })

    await expect(resolutionHandler()(event(1), {
      port: 3000,
      pid: 4242,
      requestId: REQUEST_A
    } as never)).rejects.toThrow()
    expect(resolvePortDetailTarget).not.toHaveBeenCalled()
  })

  it('rejects unrelated popout senders before exact target resolution', async () => {
    const resolvePortDetailTarget = vi.fn()
    setup({ resolvePortDetailTarget, authorized: () => false })
    const request: PortTargetResolutionRequest = {
      port: portInfo(),
      requestId: REQUEST_A,
      expectedTarget: target()
    }

    await expect(resolutionHandler()(event(2), request)).rejects.toThrow(/E_PERMISSION/)
    expect(resolvePortDetailTarget).not.toHaveBeenCalled()
  })

  it('lets only a live whole-Port sender resolve its first selected scanner row', async () => {
    const resolvedTarget = target()
    const resolvePortDetailTarget = vi.fn((request: PortTargetResolutionRequest): PortTargetResolutionResult => ({
      requestId: request.requestId,
      observedAt: 1_234,
      status: 'resolved',
      target: resolvedTarget,
      retryable: false
    }))
    setup({
      portFullAuthorized: senderId => senderId === 2,
      resolvePortDetailTarget
    })
    const request: PortTargetResolutionRequest = {
      port: portInfo(),
      requestId: REQUEST_A
    }

    await expect(resolutionHandler()(event(2), request)).resolves.toMatchObject({
      status: 'resolved',
      target: resolvedTarget
    })
    await expect(resolutionHandler()(event(3), request)).rejects.toThrow(/E_PERMISSION/)
    expect(resolvePortDetailTarget).toHaveBeenCalledExactlyOnceWith(request)
  })

  it.each(['powershell', 'native'] as const)('enriches only the generation-bound owner from %s', async source => {
    const { getPortDetailIncremental, getProcessDeepDetail } = setup({
      deepDetail: {
        availability: { state: 'available', source, unavailableFields: [], triedAt: 25 }
      }
    })
    const request = { target: target(), requestId: REQUEST_A }

    await expect(incrementalHandler()(event(1), request)).resolves.toMatchObject({
      target: request.target,
      requestId: REQUEST_A,
      revision: expect.any(Number),
      data: {
        port: { pid: 4242, protocol: 'TCP', localAddress: '127.0.0.1:3000' },
        availability: {
          process: { state: 'ready', provenance: 'process-scanner', observedAt: 25 },
          siblingPorts: { state: 'empty', provenance: 'scanner-cache' },
          connections: { state: 'empty', provenance: 'scanner-cache' },
          processChildren: { state: 'ready', provenance: 'process-scanner', observedAt: 25 }
        }
      },
      source: 'incremental',
      isStale: false
    })
    expect(getPortDetailIncremental).not.toHaveBeenCalled()
    expect(getProcessDeepDetail).toHaveBeenCalledWith(4242, expect.objectContaining({
      processStartedAt: 1_000,
      deadlineMs: 6_000,
      signal: expect.any(AbortSignal)
    }))
  })

  it.each([{ pid: 5252 }, { processStartedAt: 2_000 }])('rejects a native result for the wrong exact owner: %j', async mismatch => {
    setup({
      deepDetail: {
        ...mismatch,
        availability: { state: 'available', source: 'native', unavailableFields: [], triedAt: 25 }
      }
    })
    await expect(incrementalHandler()(event(1), { target: target(), requestId: REQUEST_A })).resolves.toMatchObject({
      data: null,
      isStale: true,
      failure: { code: 'E_STALE', unavailableReason: 'port-target-reused' }
    })
  })

  it('reports an exact empty child set from a complete deep process snapshot', async () => {
    setup({ children: [] })

    await expect(incrementalHandler()(event(1), { target: target(), requestId: REQUEST_A })).resolves.toMatchObject({
      data: {
        processChildren: [],
        availability: {
          processChildren: { state: 'empty', provenance: 'process-scanner', observedAt: 25 }
        }
      }
    })
  })

  it('keeps child state partial when the deep provider cannot prove the complete set', async () => {
    setup({
      children: [],
      deepDetail: {
        availability: {
          state: 'partial',
          source: 'powershell',
          unavailableFields: ['children'],
          triedAt: 25
        }
      }
    })

    await expect(incrementalHandler()(event(1), { target: target(), requestId: REQUEST_A })).resolves.toMatchObject({
      data: {
        processChildren: [],
        availability: { processChildren: { state: 'partial', provenance: 'process-scanner' } }
      }
    })
  })

  it('does not merge generation-less relationship fields into an exact process result', async () => {
    setup({ relationship: {
      self: {
        pid: 4242,
        name: 'old-node.exe',
        cpu: 1,
        memory: 2,
        threadCount: 3,
        handleCount: 4,
        ppid: 999,
        status: 'old-generation',
        type: 'system',
      },
      children: [],
      ancestors: [],
      descendants: [],
      siblings: [],
      relatedPorts: [],
      relatedWindows: [],
    } as never })

    await expect(incrementalHandler()(event(1), { target: target(), requestId: REQUEST_A })).resolves.toMatchObject({
      data: {
        process: {
          ppid: 0,
          status: 'unknown',
          type: 'other',
          startTimeReal: 1_000,
        }
      }
    })
  })

  it('reconciles trusted current metrics and low-level identity into a partial deep result', async () => {
    setup({
      relationship: {
        self: {
          pid: 4242,
          ppid: 1080,
          parentName: 'cached-parent.exe',
          name: 'node.exe',
          command: 'node trusted.js',
          commandLine: 'node trusted.js',
          workingDir: 'D:/trusted-project',
          executablePath: 'C:/node.exe',
          userName: 'tester',
          cpu: 7.5,
          memory: 333,
          threadCount: 11,
          handleCount: 99,
          startTimeReal: 1_000,
          unavailableFields: []
        },
        children: [],
        ancestors: [],
        descendants: [],
        siblings: [],
        relatedPorts: [],
        relatedWindows: []
      } as never,
      deepDetail: {
        availability: {
          state: 'partial',
          source: 'powershell',
          unavailableFields: [
            'cpuPercent', 'memoryRSS', 'threadCount', 'handleCount',
            'commandLine', 'workingDirectory', 'userName', 'executablePath', 'ppid'
          ],
          triedAt: 25
        },
        commandLine: '',
        workingDirectory: '',
        executablePath: '',
        userName: '',
        cpuPercent: 0,
        memoryRSS: 0,
        threadCount: 0,
        handleCount: 0,
        ancestorChain: [{ pid: 1080, name: 'services.exe', cpuPercent: 0, memoryMB: 12 }],
        services: [{
          name: 'VMAuthdService',
          displayName: 'VMware Authorization Service',
          state: 'Running',
          startMode: 'Auto',
          pathName: 'C:/vmware-authd.exe'
        }]
      }
    })

    const result = await incrementalHandler()(event(1), { target: target(), requestId: REQUEST_A })

    expect(result.data?.process).toMatchObject({
      cpu: 7.5,
      memory: 333,
      threadCount: 11,
      handleCount: 99,
      ppid: 1080,
      parentName: 'services.exe',
      commandLine: 'node trusted.js',
      workingDir: 'D:/trusted-project',
      executablePath: 'C:/node.exe',
      userName: 'tester',
      services: [{ name: 'VMAuthdService', state: 'Running', startMode: 'Auto' }],
      unavailableFields: []
    })
  })

  it('counts only active connections and never the listener row itself', async () => {
    setup({
      ports: [
        portInfo(),
        portInfo({ state: 'ESTABLISHED', foreignAddress: '10.0.0.5:443' })
      ]
    })

    await expect(incrementalHandler()(event(1), { target: target(), requestId: REQUEST_A })).resolves.toMatchObject({
      data: {
        connections: [{ state: 'ESTABLISHED', foreignAddress: '10.0.0.5:443', direction: 'inbound' }],
        availability: { connections: { state: 'ready' } }
      }
    })
  })

  it('associates wildcard listeners with concrete local-address connections', async () => {
    const wildcardTarget = target({ localAddress: '0.0.0.0:3000' })
    setup({
      ports: [
        portInfo({ localAddress: '0.0.0.0:3000' }),
        portInfo({
          localAddress: '192.168.1.20:3000',
          state: 'ESTABLISHED',
          foreignAddress: '192.168.1.30:54000'
        })
      ]
    })

    await expect(incrementalHandler()(event(1), { target: wildcardTarget, requestId: REQUEST_A })).resolves.toMatchObject({
      data: {
        siblingPorts: [],
        connections: [{ localAddress: '192.168.1.20:3000', state: 'ESTABLISHED', direction: 'inbound' }],
        availability: { connections: { state: 'ready' } }
      }
    })
  })

  it('marks a connected client socket without a listener as outbound', async () => {
    setup({ ports: [portInfo({ state: 'ESTABLISHED', foreignAddress: '10.0.0.5:443' })] })

    await expect(incrementalHandler()(event(1), { target: target(), requestId: REQUEST_A })).resolves.toMatchObject({
      data: { connections: [{ direction: 'outbound' }] }
    })
  })

  it('marks a concrete connection backed by a wildcard listener as inbound', async () => {
    const concreteTarget = target({ localAddress: '192.168.1.20:3000' })
    setup({ ports: [
      portInfo({ localAddress: '0.0.0.0:3000' }),
      portInfo({
        localAddress: '192.168.1.20:3000',
        state: 'ESTABLISHED',
        foreignAddress: '192.168.1.30:54000'
      })
    ] })

    await expect(incrementalHandler()(event(1), { target: concreteTarget, requestId: REQUEST_A })).resolves.toMatchObject({
      data: { connections: [{ direction: 'inbound' }] }
    })
  })

  it('does not collide targets that share a numeric port', async () => {
    setup({
      ports: [
        portInfo(),
        portInfo({ pid: 0, protocol: 'UDP', localAddress: '0.0.0.0:3000', processName: 'System' })
      ]
    })
    const udpTarget = target({
      protocol: 'UDP',
      localAddress: '0.0.0.0:3000',
      owner: { kind: 'ownerless' }
    })

    const [tcp, udp] = await Promise.all([
      incrementalHandler()(event(1), { target: target(), requestId: REQUEST_A }),
      incrementalHandler()(event(1), { target: udpTarget, requestId: REQUEST_B })
    ])

    expect(tcp.data?.port).toMatchObject({ protocol: 'TCP', localAddress: '127.0.0.1:3000', pid: 4242 })
    expect(udp.data?.port).toMatchObject({ protocol: 'UDP', localAddress: '0.0.0.0:3000', pid: 0 })
  })

  it('shares exact-target work while keeping sender/request leases independently cancellable', async () => {
    const { getBasicRelationship } = setup()
    const firstRequest = { target: target(), requestId: REQUEST_A }
    const secondRequest = { target: target(), requestId: REQUEST_B }

    const first = incrementalHandler()(event(2), firstRequest)
    const second = incrementalHandler()(event(3), secondRequest)
    await expect(cancelHandler()(event(2), firstRequest)).resolves.toBe(true)

    await expect(first).resolves.toMatchObject({
      target: firstRequest.target,
      requestId: REQUEST_A,
      data: null,
      isStale: true,
      failure: { code: 'E_CANCELLED', unavailableReason: 'cancelled' }
    })
    await expect(second).resolves.toMatchObject({ target: secondRequest.target, requestId: REQUEST_B, data: { port: { pid: 4242 } } })
    expect(getBasicRelationship).toHaveBeenCalledOnce()
  })

  it('rejects cross-sender cancellation and unauthorized readers', async () => {
    setup()
    const request = { target: target(), requestId: REQUEST_A }
    const pending = incrementalHandler()(event(2), request)

    await expect(cancelHandler()(event(3), request)).resolves.toBe(false)
    await expect(pending).resolves.toMatchObject({ data: { port: { pid: 4242 } } })
    await expect(incrementalHandler()(event(99), { target: target(), requestId: REQUEST_B }))
      .rejects.toThrow('E_PERMISSION')
  })

  it('keeps the legacy numeric focus-data fallback main-renderer only', async () => {
    const { getPortFocusData } = setup()

    await expect(legacyFocusHandler()(event(99), 3000)).rejects.toThrow('E_PERMISSION')
    expect(getPortFocusData).not.toHaveBeenCalled()
    await expect(legacyFocusHandler()(event(1), 3000)).resolves.toBeNull()
    expect(getPortFocusData).toHaveBeenCalledOnce()
  })

  it('rejects a reused owner generation without scanning the machine', async () => {
    const { getPortDetailIncremental } = setup({ processStartedAt: 2_000 })

    await expect(incrementalHandler()(event(1), { target: target(), requestId: REQUEST_A })).resolves.toMatchObject({
      target: target(),
      requestId: REQUEST_A,
      data: null,
      source: 'cache',
      isStale: true,
      failure: { code: 'E_STALE', unavailableReason: 'port-target-reused' }
    })
    expect(getPortDetailIncremental).not.toHaveBeenCalled()
  })

  it('fails closed when cache and relationship generations disagree', async () => {
    const { getProcessDeepDetail } = setup({ cachedProcessStartedAt: 1_000, processStartedAt: 2_000 })

    await expect(incrementalHandler()(event(1), { target: target(), requestId: REQUEST_A })).resolves.toMatchObject({
      data: null,
      isStale: true,
      failure: { code: 'E_STALE', unavailableReason: 'port-target-reused' }
    })
    expect(getProcessDeepDetail).not.toHaveBeenCalled()
  })

  it('revalidates the exact socket with a live scan before publishing process data', async () => {
    const { getProcessDeepDetail, scanAllWithCoverage } = setup({
      livePorts: [portInfo({ pid: 5252, processName: 'replacement.exe' })],
    })

    await expect(incrementalHandler()(event(1), { target: target(), requestId: REQUEST_A })).resolves.toMatchObject({
      data: null,
      isStale: true,
      failure: { code: 'E_STALE', unavailableReason: 'port-target-missing' },
    })
    expect(scanAllWithCoverage).toHaveBeenCalledOnce()
    expect(getProcessDeepDetail).not.toHaveBeenCalled()
  })

  it('does not invalidate a UDP target when the fallback scan only covers TCP', async () => {
    const udpTarget = target({
      protocol: 'UDP',
      localAddress: '0.0.0.0:5353',
      port: 5353
    })
    const { getProcessDeepDetail } = setup({
      ports: [portInfo({
        protocol: 'UDP',
        localAddress: '0.0.0.0:5353',
        foreignAddress: '*:*',
        port: 5353
      })],
      livePorts: [],
      liveCoverage: { TCP: true, UDP: false }
    })

    await expect(incrementalHandler()(event(1), { target: udpTarget, requestId: REQUEST_A })).resolves.toMatchObject({
      data: null,
      isStale: true,
      failure: { code: 'E_NOT_READY', unavailableReason: 'scanner-unavailable' }
    })
    expect(getProcessDeepDetail).not.toHaveBeenCalled()
  })

  it('uses the exact per-PID probe when resident process inventory is not ready', async () => {
    const { getProcessDeepDetail } = setup({ processInventoryReady: false, relationship: null })

    await expect(incrementalHandler()(event(1), { target: target(), requestId: REQUEST_A })).resolves.toMatchObject({
      data: { process: { pid: 4242, startTimeReal: 1_000 } },
      source: 'incremental',
      isStale: false
    })
    expect(getProcessDeepDetail).toHaveBeenCalledWith(4242, expect.objectContaining({
      processStartedAt: 1_000,
      force: true,
    }))
  })

  it('forces a fresh exact probe for an immediate repeat request', async () => {
    const { getProcessDeepDetail } = setup()

    const first = await incrementalHandler()(event(1), { target: target(), requestId: REQUEST_A })
    const second = await incrementalHandler()(event(1), { target: target(), requestId: REQUEST_B })

    expect(first).toMatchObject({ data: { process: { pid: 4242 } }, isStale: false })
    expect(second).toMatchObject({ data: { process: { pid: 4242 } }, isStale: false })
    expect(getProcessDeepDetail).toHaveBeenCalledTimes(2)
    expect(getProcessDeepDetail).toHaveBeenNthCalledWith(1, 4242, expect.objectContaining({ force: true }))
    expect(getProcessDeepDetail).toHaveBeenNthCalledWith(2, 4242, expect.objectContaining({ force: true }))
  })

  it('does not publish generation-less cached rows when the exact probe fails', async () => {
    const { getProcessDeepDetail } = setup({
      processInventoryReady: false,
      relationship: null,
      ports: [
        portInfo(),
        portInfo({ port: 5173, localAddress: '127.0.0.1:5173' }),
        portInfo({ state: 'ESTABLISHED', foreignAddress: '10.0.0.5:443' }),
      ],
    })
    getProcessDeepDetail.mockRejectedValueOnce(new Error('E_PERMISSION:process detail unavailable'))

    await expect(incrementalHandler()(event(1), { target: target(), requestId: REQUEST_A })).resolves.toMatchObject({
      data: null,
      source: 'cache',
      isStale: true,
      failure: {
        code: 'E_NOT_READY',
        unavailableReason: 'scanner-unavailable',
        retryable: true,
      },
    })
  })

  it('does not treat an old exact cache hit as a live generation proof', async () => {
    const { getProcessDeepDetail } = setup({ processInventoryReady: false, relationship: null })
    const cached = await getProcessDeepDetail()
    getProcessDeepDetail.mockClear()
    getProcessDeepDetail.mockResolvedValueOnce({
      ...cached,
      availability: { ...cached.availability, source: 'cache' },
    })

    await expect(incrementalHandler()(event(1), { target: target(), requestId: REQUEST_A })).resolves.toMatchObject({
      data: null,
      source: 'cache',
      isStale: true,
      failure: {
        code: 'E_NOT_READY',
        unavailableReason: 'scanner-unavailable',
      },
    })
  })

  it('does not trust a non-throwing snapshot fallback without generation evidence', async () => {
    const { getProcessDeepDetail } = setup({
      processInventoryReady: false,
      relationship: null,
      ports: [
        portInfo(),
        portInfo({ port: 5173, localAddress: '127.0.0.1:5173' }),
        portInfo({ state: 'ESTABLISHED', foreignAddress: '10.0.0.5:443' }),
      ],
    })
    const fallback = await getProcessDeepDetail()
    getProcessDeepDetail.mockClear()
    getProcessDeepDetail.mockResolvedValueOnce({
      ...fallback,
      availability: {
        state: 'unavailable',
        source: 'snapshot',
        unavailableFields: ['commandLine'],
        triedAt: 30,
        unavailableReason: 'provider-error',
        retryable: true,
      },
    })

    await expect(incrementalHandler()(event(1), { target: target(), requestId: REQUEST_A })).resolves.toMatchObject({
      data: null,
      source: 'cache',
      isStale: true,
      failure: {
        code: 'E_NOT_READY',
        unavailableReason: 'scanner-unavailable',
      },
    })
  })

  it('does not publish cached associations when exact enrichment fails', async () => {
    const { getProcessDeepDetail } = setup()
    getProcessDeepDetail.mockRejectedValueOnce(new Error('E_PERMISSION:process detail unavailable'))

    await expect(incrementalHandler()(event(1), { target: target(), requestId: REQUEST_A })).resolves.toMatchObject({
      data: null,
      source: 'cache',
      isStale: true,
      failure: {
        code: 'E_NOT_READY',
        unavailableReason: 'scanner-unavailable',
        message: 'E_PERMISSION:process detail unavailable',
      },
    })
  })

  it('does not relabel cached process children from a snapshot fallback', async () => {
    const cachedRelationship = {
      ...(relationship(1_000) as unknown as Record<string, unknown>),
      children: [{ pid: 4300, name: 'cached-worker.exe', cpu: 1, memory: 32 }]
    }
    const { getProcessDeepDetail } = setup({ relationship: cachedRelationship as never })
    const successful = await getProcessDeepDetail()
    getProcessDeepDetail.mockClear()
    getProcessDeepDetail.mockResolvedValueOnce({
      ...successful,
      availability: {
        state: 'partial',
        source: 'snapshot',
        unavailableFields: ['commandLine', 'userName'],
        triedAt: 30,
        unavailableReason: 'timeout',
        retryable: true
      },
      children: []
    })

    await expect(incrementalHandler()(event(1), { target: target(), requestId: REQUEST_A })).resolves.toMatchObject({
      data: null,
      source: 'cache',
      isStale: true,
      failure: {
        code: 'E_NOT_READY',
        unavailableReason: 'scanner-unavailable',
      },
    })
  })
})

describe('exact port release handler', () => {
  beforeEach(() => {
    electronMock.handlers.clear()
    electronMock.handle.mockClear()
    electronMock.removeHandler.mockClear()
  })

  afterEach(() => {
    cleanupPortHandlers()
  })

  it('authorizes and forwards the exact target to the generation-bound release service', async () => {
    const { getProcessDeepDetail, releasePortTarget } = setup()
    const request = {
      target: target(),
      requestId: REQUEST_A,
      confirmedBy: 'port-release-confirm-dialog'
    }

    await expect(releaseHandler()(event(1), request)).resolves.toBe(true)
    expect(releasePortTarget).toHaveBeenCalledWith(request.target)
    expect(getProcessDeepDetail).not.toHaveBeenCalled()
  })

  it('rejects unrelated senders and a reused owner generation before kill', async () => {
    const unauthorized = setup()
    const request = {
      target: target(),
      requestId: REQUEST_A,
      confirmedBy: 'port-release-confirm-dialog'
    }
    await expect(releaseHandler()(event(99), request)).rejects.toThrow('E_PERMISSION')
    expect(unauthorized.releasePortTarget).not.toHaveBeenCalled()

    cleanupPortHandlers()
    electronMock.handlers.clear()
    const reused = setup({ processStartedAt: 2_000 })
    await expect(releaseHandler()(event(1), request)).rejects.toThrow('E_STALE')
    expect(reused.releasePortTarget).toHaveBeenCalledOnce()
  })
})
