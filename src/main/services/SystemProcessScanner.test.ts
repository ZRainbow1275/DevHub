/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest'
import os from 'os'
import { spawnSync } from 'node:child_process'

// Mock electron's app module (required by AuditLogger via PortScanner import)
vi.mock('electron', () => ({
  app: {
    getPath: vi.fn().mockReturnValue('/tmp/test-devhub')
  }
}))

import { SystemProcessScanner } from './SystemProcessScanner'
import { PowerShellGateway, PowerShellGatewayTimeoutError } from './runtime/PowerShellGateway'
import { windowsCimProbeLane } from './runtime/WindowsCimProbeLane'
import * as win32ProcessTime from './integrations/Win32ProcessTime'
import { PortScanner } from './PortScanner'
import { ProcessInfo } from '@shared/types-extended'
import { Project } from '@shared/types'

describe('SystemProcessScanner', () => {
  let scanner: SystemProcessScanner
  let mockPortScanner: PortScanner

  beforeEach(() => {
    vi.clearAllMocks()
    mockPortScanner = {
      scanAll: vi.fn().mockResolvedValue([])
    } as unknown as PortScanner
    scanner = new SystemProcessScanner(mockPortScanner)
  })

  afterEach(() => {
    scanner.stopAutoRefresh()
    vi.restoreAllMocks()
  })

  describe('constructor', () => {
    it('should initialize with default values', () => {
      expect((scanner as any).refreshInterval).toBe(5000)
      expect((scanner as any).zombieThreshold).toBe(3600000)
      expect((scanner as any).refreshTimer).toBeNull()
    })

    it('should accept custom port scanner', () => {
      const customScanner = new SystemProcessScanner(mockPortScanner)
      expect((customScanner as any).portScanner).toBe(mockPortScanner)
    })
  })

  describe('setRefreshInterval', () => {
    it('should update refresh interval', () => {
      scanner.setRefreshInterval(10000)
      expect((scanner as any).refreshInterval).toBe(10000)
    })

    it('should restart timer if already running', () => {
      scanner.startAutoRefresh()
      const oldTimer = (scanner as any).refreshTimer

      scanner.setRefreshInterval(10000)
      const newTimer = (scanner as any).refreshTimer

      expect((scanner as any).refreshInterval).toBe(10000)
      expect(newTimer).not.toBeNull()
      // Timer should be different after restart
      expect(newTimer).not.toBe(oldTimer)
    })
  })

  describe('setZombieThreshold', () => {
    it('should update zombie threshold', () => {
      scanner.setZombieThreshold(7200000)
      expect((scanner as any).zombieThreshold).toBe(7200000)
    })
  })

  describe('onUpdate', () => {
    it('should set update callback', () => {
      const callback = vi.fn()
      scanner.onUpdate(callback)
      expect((scanner as any).onUpdateCallback).toBe(callback)
    })
  })

  describe('onZombieDetected', () => {
    it('should set zombie callback', () => {
      const callback = vi.fn()
      scanner.onZombieDetected(callback)
      expect((scanner as any).onZombieCallback).toBe(callback)
    })
  })

  describe('startAutoRefresh / stopAutoRefresh', () => {
    it('should start auto refresh timer', () => {
      expect((scanner as any).refreshTimer).toBeNull()

      scanner.startAutoRefresh()
      expect((scanner as any).refreshTimer).not.toBeNull()
    })

    it('should not create multiple timers on repeated starts', () => {
      scanner.startAutoRefresh()
      const firstTimer = (scanner as any).refreshTimer

      scanner.startAutoRefresh()
      const secondTimer = (scanner as any).refreshTimer

      expect(firstTimer).toBe(secondTimer)
    })

    it('should stop auto refresh timer', () => {
      scanner.startAutoRefresh()
      expect((scanner as any).refreshTimer).not.toBeNull()

      scanner.stopAutoRefresh()
      expect((scanner as any).refreshTimer).toBeNull()
    })
  })

  describe('inferType', () => {
    it('should detect ai-tool type for codex', () => {
      const type = (scanner as any).inferType('node.exe', 'codex --model gpt-4')
      expect(type).toBe('ai-tool')
    })

    it('should detect ai-tool type for claude', () => {
      const type = (scanner as any).inferType('node.exe', 'claude code review')
      expect(type).toBe('ai-tool')
    })

    it('should detect ai-tool type for gemini', () => {
      const type = (scanner as any).inferType('node.exe', 'gemini analyze')
      expect(type).toBe('ai-tool')
    })

    it('should detect dev-server type', () => {
      const type = (scanner as any).inferType('node.exe', 'npm run dev')
      expect(type).toBe('dev-server')
    })

    it('should detect dev-server for serve command', () => {
      const type = (scanner as any).inferType('node.exe', 'vite serve')
      expect(type).toBe('dev-server')
    })

    it('should detect build type', () => {
      const type = (scanner as any).inferType('node.exe', 'npm run build')
      expect(type).toBe('build')
    })

    it('should detect database type for redis', () => {
      // inferType checks command patterns in order: ai-tool > dev-server > build > database
      // Since 'redis-server' contains 'serve', it matches dev-server first
      // To properly test database detection, use a name with 'redis' but command without 'serve'
      const type = (scanner as any).inferType('redis.exe', 'redis --port 6379')
      expect(type).toBe('database')
    })

    it('should detect database type for mongo', () => {
      const type = (scanner as any).inferType('mongod.exe', 'mongod')
      expect(type).toBe('database')
    })

    it('should detect database type for postgres', () => {
      const type = (scanner as any).inferType('postgres.exe', 'postgres -D data')
      expect(type).toBe('database')
    })

    it('should return other for unknown processes', () => {
      const type = (scanner as any).inferType('random.exe', 'random command')
      expect(type).toBe('other')
    })
  })

  describe('inferStatus', () => {
    it('should return running for high CPU', () => {
      const status = (scanner as any).inferStatus(10)
      expect(status).toBe('running')
    })

    it('should return idle for low CPU', () => {
      const status = (scanner as any).inferStatus(2)
      expect(status).toBe('idle')
    })

    it('should return waiting for zero CPU', () => {
      const status = (scanner as any).inferStatus(0)
      expect(status).toBe('waiting')
    })

    it('should return running for CPU > 5', () => {
      const status = (scanner as any).inferStatus(6)
      expect(status).toBe('running')
    })

    it('should return idle for CPU = 5', () => {
      const status = (scanner as any).inferStatus(5)
      expect(status).toBe('idle')
    })
  })

  describe('extractWorkingDir', () => {
    it('should extract working dir from cd command', () => {
      const dir = (scanner as any).extractWorkingDir('cd C:\\Projects\\app && npm start')
      expect(dir).toBe('C:\\Projects\\app')
    })

    it('should extract working dir with quotes', () => {
      const dir = (scanner as any).extractWorkingDir('cd "C:\\My Projects\\app" && npm start')
      expect(dir).toBe('C:\\My Projects\\app')
    })

    it('should extract an explicit cwd flag without treating an executable path as cwd', () => {
      expect((scanner as any).extractWorkingDir('node app.js --cwd "C:\\Projects\\app"')).toBe('C:\\Projects\\app')
      expect((scanner as any).extractWorkingDir('"C:\\Program Files\\nodejs\\node.exe" C:\\tool\\cli.js')).toBe('')
    })

    it('should return empty string when no path found', () => {
      const dir = (scanner as any).extractWorkingDir('npm start')
      expect(dir).toBe('')
    })
  })

  describe('findZombieProcesses', () => {
    it('should return empty array when no processes', () => {
      const zombies = scanner.findZombieProcesses()
      expect(zombies).toEqual([])
    })

    it('should detect zombie processes', () => {
      const oldDate = Date.now() - 7200000 // 2 hours ago
      const zombieProcess: ProcessInfo = {
        pid: 1234,
        name: 'node.exe',
        command: 'node dev-server.js',
        cpu: 0,
        memory: 5, // below 10 MB zombie threshold
        status: 'waiting',
        startTime: oldDate,
        type: 'dev-server'
      }

      ;(scanner as any).processes.set(1234, zombieProcess)

      const zombies = scanner.findZombieProcesses()
      expect(zombies).toHaveLength(1)
      expect(zombies[0].pid).toBe(1234)
    })

    it('should not detect active processes as zombies', () => {
      const recentDate = Date.now() - 1000 // 1 second ago
      const activeProcess: ProcessInfo = {
        pid: 1234,
        name: 'node.exe',
        command: 'node server.js',
        cpu: 50,
        memory: 100,
        status: 'running',
        startTime: recentDate,
        type: 'dev-server'
      }

      ;(scanner as any).processes.set(1234, activeProcess)

      const zombies = scanner.findZombieProcesses()
      expect(zombies).toHaveLength(0)
    })

    it('should not detect old but active processes as zombies', () => {
      const oldDate = Date.now() - 7200000 // 2 hours ago
      const activeProcess: ProcessInfo = {
        pid: 1234,
        name: 'node.exe',
        command: 'node server.js',
        cpu: 10, // Still active
        memory: 100,
        status: 'running',
        startTime: oldDate,
        type: 'dev-server'
      }

      ;(scanner as any).processes.set(1234, activeProcess)

      const zombies = scanner.findZombieProcesses()
      expect(zombies).toHaveLength(0)
    })

    it('consumes user process policies by excluding whitelist entries and prioritizing blacklist entries', () => {
      const oldDate = Date.now() - 7_200_000
      const candidate = (pid: number, name: string): ProcessInfo => ({
        pid,
        name,
        command: `${name} dev-server.js`,
        cpu: 0,
        memory: 5,
        status: 'waiting',
        startTime: oldDate,
        type: 'dev-server',
      })
      ;(scanner as any).processes.set(1, candidate(1, 'node.exe'))
      ;(scanner as any).processes.set(2, candidate(2, 'python.exe'))
      ;(scanner as any).processes.set(3, candidate(3, 'deno.exe'))
      scanner.setProcessNamePolicies(['node.exe'], ['deno.exe'])

      expect(scanner.findZombieProcesses().map(process => process.pid)).toEqual([3, 2])
    })
  })

  describe('exact process history', () => {
    it('reports an unsampled exact generation as unavailable instead of a successful empty curve', () => {
      const target = { pid: 4242, processStartedAt: 3_000 }

      expect(scanner.getProcessHistory(target)).toEqual({
        target: { kind: 'process', ...target },
        available: false,
        revision: 0,
        cpuHistory: [],
        memoryHistory: [],
        unavailableReason: 'generation-not-sampled'
      })
    })

    it('isolates reused PIDs by start time and exposes old generations as immutable snapshots', () => {
      const generationA = { pid: 4242, processStartedAt: 1_000 }
      const generationB = { pid: 4242, processStartedAt: 2_000 }

      ;(scanner as any).recordProcessHistory(generationA, 1, 10)
      ;(scanner as any).recordProcessHistory(generationA, 2, 20)
      ;(scanner as any).recordProcessHistory(generationB, 9, 90)

      const oldGeneration = scanner.getProcessHistory(generationA)
      expect(oldGeneration).toEqual({
        target: { kind: 'process', ...generationA },
        available: true,
        revision: 2,
        cpuHistory: [1, 2],
        memoryHistory: [10, 20]
      })
      expect(scanner.getProcessHistory(generationB)).toEqual({
        target: { kind: 'process', ...generationB },
        available: true,
        revision: 3,
        cpuHistory: [9],
        memoryHistory: [90]
      })

      oldGeneration.cpuHistory.push(999)
      oldGeneration.memoryHistory.length = 0
      expect(scanner.getProcessHistory(generationA)).toEqual({
        target: { kind: 'process', ...generationA },
        available: true,
        revision: 2,
        cpuHistory: [1, 2],
        memoryHistory: [10, 20]
      })
    })

    it('records scan samples under the observed OS generation instead of the reusable PID', async () => {
      scanner.setDeepRowFields(false)
      const raw = (processStartedAt: number, cpuPercent: number, memoryMB: number) => {
        // This fixture bypasses the parser, so explicitly reproduce its warm generation proof.
        ;(scanner as any).cpuSampledGenerations.add(`4242:${processStartedAt}`)
        return [{
        pid: 4242,
        ppid: 0,
        name: 'node.exe',
        commandLine: 'node dev-server.js',
        workingDir: 'D:/repo',
        memoryMB,
        cpuPercent,
        measurementAvailability: { cpu: true, memory: true },
        startTimeReal: processStartedAt
        }]
      }
      vi.spyOn(scanner as any, 'getRawProcesses')
        .mockResolvedValueOnce(raw(1_000, 1, 10))
        .mockResolvedValueOnce(raw(1_000, 2, 20))
        .mockResolvedValueOnce(raw(2_000, 9, 90))

      await scanner.scan({ portSnapshot: [] })
      await scanner.scan({ portSnapshot: [] })
      await scanner.scan({ portSnapshot: [] })

      expect(scanner.getProcessHistory({ pid: 4242, processStartedAt: 1_000 })).toEqual({
        target: { kind: 'process', pid: 4242, processStartedAt: 1_000 },
        available: true,
        revision: 2,
        cpuHistory: [1, 2],
        memoryHistory: [10, 20]
      })
      expect(scanner.getProcessHistory({ pid: 4242, processStartedAt: 2_000 })).toEqual({
        target: { kind: 'process', pid: 4242, processStartedAt: 2_000 },
        available: true,
        revision: 3,
        cpuHistory: [9],
        memoryHistory: [90]
      })
    })
  })

  describe('exact full relationship and probe generation guards', () => {
    const target = { kind: 'process' as const, pid: 4242, processStartedAt: 1_000 }
    const processInfo = (processStartedAt: number, name = 'node.exe'): ProcessInfo => ({
      pid: target.pid,
      ppid: 0,
      name,
      command: 'node dev-server.js',
      cpu: 1,
      memory: 10,
      status: 'running',
      startTime: processStartedAt,
      startTimeReal: processStartedAt,
      type: 'dev-server'
    })
    const relationshipCsv = (processStartedAt: number, name: string): string => [
      '"ProcessId","ParentProcessId","Name","CommandLine","WorkingSetSize","ThreadCount","HandleCount","Priority","User","CreationDate"',
      `"4242","0","${name}","node dev-server.js","10485760","1","2","8","tester","${new Date(processStartedAt).toISOString()}"`
    ].join('\n')
    const detailJson = (name: string): string => JSON.stringify({
      name, processStartedAt: target.processStartedAt, cimProcessStartedAt: target.processStartedAt
    })

    beforeEach(() => {
      vi.spyOn(win32ProcessTime, 'readWin32ProcessStartedAt').mockResolvedValue(undefined)
    })

    it.runIf(process.platform === 'win32')('checks the live handle after the relation and before cached reuse, without a new shell', async () => {
      const native = vi.mocked(win32ProcessTime.readWin32ProcessStartedAt)
      native.mockResolvedValueOnce(target.processStartedAt).mockResolvedValueOnce(2_000)
      const execute = vi.fn(async (_script: string, options?: { label?: string }) => {
        if (options?.label !== 'full-relationship') throw new Error('Unexpected generation subprocess')
        return relationshipCsv(target.processStartedAt, 'worker.exe')
      })
      const exactScanner = new SystemProcessScanner(mockPortScanner, { execute } as never)

      await expect(exactScanner.getFullRelationship(target)).resolves.toMatchObject({ available: true, target })
      await expect(exactScanner.getFullRelationship(target)).resolves.toMatchObject({
        available: false, failure: { code: 'E_STALE', retryable: false }
      })
      expect(native.mock.calls).toEqual([[target.pid, true], [target.pid, true]])
      expect(execute).toHaveBeenCalledOnce()
    })

    it.runIf(process.platform === 'win32')('falls back to the existing live guard when the handle cannot be read', async () => {
      const native = vi.mocked(win32ProcessTime.readWin32ProcessStartedAt).mockResolvedValue(null)
      const execute = vi.fn(async (_script: string, options?: { label?: string }) => {
        if (options?.label === 'verify-process-generation') throw new Error('PROCESS_GENERATION_MISSING pid=4242')
        return relationshipCsv(target.processStartedAt, 'worker.exe')
      })
      const exactScanner = new SystemProcessScanner(mockPortScanner, { execute } as never)

      await expect(exactScanner.getFullRelationship(target)).resolves.toMatchObject({
        available: false, failure: { code: 'E_STALE', retryable: false }
      })
      expect(native).toHaveBeenCalledExactlyOnceWith(target.pid, true)
      expect(execute.mock.calls.map(([, options]) => options?.label)).toEqual(['full-relationship', 'verify-process-generation'])
    })

    it.runIf(process.platform === 'win32')('queues the full relation query behind inventory and releases the CIM slot before side lookups', async () => {
      const execute = vi.fn(async (_script: string, options?: { label?: string }) => (
        options?.label === 'verify-process-generation' ? 'OK\n' : relationshipCsv(target.processStartedAt, 'worker.exe')
      ))
      const exactScanner = new SystemProcessScanner(mockPortScanner, { execute } as never)
      const inventoryRelease = await windowsCimProbeLane.acquire()
      vi.mocked(mockPortScanner.scanAll).mockImplementationOnce(async () => {
        const release = windowsCimProbeLane.tryAcquire()
        expect(release).not.toBeNull()
        release?.()
        return []
      })
      const result = exactScanner.getFullRelationship(target)
      try {
        expect(execute).not.toHaveBeenCalled()
      } finally {
        inventoryRelease()
      }
      await expect(result).resolves.toMatchObject({ available: true, target })
      expect(execute).toHaveBeenCalledTimes(2)
    })

    it.runIf(process.platform === 'win32')('holds the detail CIM slot until the cancelled provider settles', async () => {
      let finishRetiring!: (value: string) => void
      const execute = vi.fn()
        .mockImplementationOnce(() => new Promise<string>(resolve => { finishRetiring = resolve }))
        .mockResolvedValueOnce(detailJson('replacement.exe'))
      const gateway = new PowerShellGateway()
      vi.spyOn(gateway, 'execute').mockImplementation(execute)
      const exactScanner = new SystemProcessScanner(mockPortScanner, gateway)
      const controller = new AbortController()
      const options = { processStartedAt: target.processStartedAt }
      const previous = exactScanner.getProcessDeepDetail(target.pid, { ...options, signal: controller.signal })
      const cancelled = expect(previous).rejects.toMatchObject({ name: 'AbortError' })
      await vi.waitFor(() => expect(execute).toHaveBeenCalledOnce())
      controller.abort()
      await cancelled

      const replacement = exactScanner.getProcessDeepDetail(target.pid, options)
      try {
        await Promise.resolve()
        expect(execute).toHaveBeenCalledOnce()
        const inventoryRelease = windowsCimProbeLane.tryAcquire()
        inventoryRelease?.()
        expect(inventoryRelease).toBeNull()
      } finally {
        finishRetiring(detailJson('abandoned.exe'))
      }
      await expect(replacement).resolves.toMatchObject({ name: 'replacement.exe' })
      expect(execute).toHaveBeenCalledTimes(2)
      await expect(exactScanner.getProcessDeepDetail(target.pid, options)).resolves.toMatchObject({ name: 'replacement.exe' })
    })

    it.runIf(process.platform === 'win32')('does not launch a detail query cancelled while inventory owns the CIM slot', async () => {
      const execute = vi.fn().mockResolvedValue(detailJson('worker.exe'))
      const gateway = new PowerShellGateway()
      vi.spyOn(gateway, 'execute').mockImplementation(execute)
      const exactScanner = new SystemProcessScanner(mockPortScanner, gateway)
      const inventoryRelease = await windowsCimProbeLane.acquire()
      const controller = new AbortController()
      const pending = exactScanner.getProcessDeepDetail(target.pid, {
        processStartedAt: target.processStartedAt, signal: controller.signal
      })
      const cancelled = expect(pending).rejects.toMatchObject({ name: 'AbortError' })
      try {
        await Promise.resolve()
        controller.abort()
        await cancelled
        expect(execute).not.toHaveBeenCalled()
      } finally {
        inventoryRelease()
      }
      const next = await windowsCimProbeLane.acquire()
      next()
      expect(execute).not.toHaveBeenCalled()
    })

    it.runIf(process.platform === 'win32')('queues module reads behind inventory without losing their live result', async () => {
      const modules = [{ name: 'worker.dll', path: 'C:/worker.dll', sizeKB: 12 }]
      const execute = vi.fn().mockResolvedValue(JSON.stringify({ providerOk: true, modules }))
      const exactScanner = new SystemProcessScanner(mockPortScanner, { execute } as never)
      const release = await windowsCimProbeLane.acquire()
      const pending = exactScanner.getLoadedModules(target.pid, { processStartedAt: target.processStartedAt })
      try {
        await Promise.resolve()
        expect(execute).not.toHaveBeenCalled()
      } finally {
        release()
      }
      await expect(pending).resolves.toMatchObject({ available: true, processStartedAt: target.processStartedAt, modules })
      expect(execute).toHaveBeenCalledExactlyOnceWith(expect.any(String), expect.objectContaining({ label: 'process-modules' }))
    })

    it.runIf(process.platform === 'win32')('reports an expired module slot wait as a timeout, without launching a shell', async () => {
      vi.spyOn(windowsCimProbeLane, 'acquire').mockRejectedValueOnce(new DOMException('Slot wait expired', 'TimeoutError'))
      const execute = vi.fn().mockResolvedValue(JSON.stringify({ providerOk: true, modules: [] }))
      const exactScanner = new SystemProcessScanner(mockPortScanner, { execute } as never)
      await expect(exactScanner.getLoadedModules(target.pid, { processStartedAt: target.processStartedAt }))
        .resolves.toMatchObject({ available: false, unavailableReason: 'timeout' })
      expect(execute).not.toHaveBeenCalled()
    })

    it('keys relationship cache by pid:start and validates CreationDate before and after provider reads', async () => {
      const scripts: Array<{ script: string; label?: string }> = []
      const execute = vi.fn(async (script: string, options?: { label?: string }) => {
        scripts.push({ script, label: options?.label })
        if (options?.label === 'verify-process-generation') return 'OK\n'
        return script.includes('[Int64]2000')
          ? relationshipCsv(2_000, 'worker-b.exe')
          : relationshipCsv(1_000, 'worker-a.exe')
      })
      const exactScanner = new SystemProcessScanner(mockPortScanner, { execute } as never)
      ;(exactScanner as any).processes.set(target.pid, processInfo(1_000, 'worker-a.exe'))
      ;(exactScanner as any).inventoryProcesses.set(target.pid, processInfo(1_000, 'worker-a.exe'))

      await expect(exactScanner.getFullRelationship(target)).resolves.toMatchObject({
        target,
        available: true,
        relationship: { self: { name: 'worker-a.exe', startTimeReal: 1_000, userName: 'tester' } }
      })
      await expect(exactScanner.getFullRelationship(target)).resolves.toMatchObject({ target, available: true })

      const replacement = { ...target, processStartedAt: 2_000 }
      ;(exactScanner as any).processes.set(target.pid, processInfo(2_000, 'worker-b.exe'))
      ;(exactScanner as any).inventoryProcesses.set(target.pid, processInfo(2_000, 'worker-b.exe'))
      await expect(exactScanner.getFullRelationship(replacement)).resolves.toMatchObject({
        target: replacement,
        available: true,
        relationship: { self: { name: 'worker-b.exe', startTimeReal: 2_000 } }
      })

      const providerScripts = scripts.filter(entry => entry.label === 'full-relationship').map(entry => entry.script)
      expect(providerScripts).toHaveLength(2)
      for (const script of providerScripts) {
        expect(script).toContain('CreationDate')
        expect((script.match(/Assert-DevHubExactProcessGeneration/g) ?? []).length).toBeGreaterThanOrEqual(3)
        expect(script).toContain(`if([int]$_.ProcessId -eq ${target.pid}) { try { ($_ | Invoke-CimMethod -MethodName GetOwner)`)
        expect(script.match(/-MethodName GetOwner/g)).toHaveLength(1)
      }
      expect([...(exactScanner as any).relationshipCache.cache.keys()]).toEqual([
        '4242:1000',
        '4242:2000'
      ])
    })

    it('revalidates the exact generation after deferred relationship side providers finish', async () => {
      let liveGeneration = target.processStartedAt
      let resolvePorts!: (ports: []) => void
      const portsPending = new Promise<[]>(resolve => {
        resolvePorts = resolve
      })
      ;(mockPortScanner.scanAll as ReturnType<typeof vi.fn>).mockReturnValue(portsPending)
      const execute = vi.fn(async (_script: string, options?: { label?: string }) => {
        if (options?.label === 'full-relationship') {
          return relationshipCsv(target.processStartedAt, 'worker-a.exe')
        }
        if (options?.label === 'verify-process-generation') {
          if (liveGeneration !== target.processStartedAt) {
            throw new Error(`PROCESS_GENERATION_MISMATCH expected=${target.processStartedAt} actual=${liveGeneration}`)
          }
          return 'OK\n'
        }
        throw new Error(`Unexpected label ${options?.label ?? 'none'}`)
      })
      const exactScanner = new SystemProcessScanner(mockPortScanner, { execute } as never)
      ;(exactScanner as any).processes.set(target.pid, processInfo(target.processStartedAt, 'worker-a.exe'))
      ;(exactScanner as any).inventoryProcesses.set(target.pid, processInfo(target.processStartedAt, 'worker-a.exe'))

      const pending = exactScanner.getFullRelationship(target)
      await vi.waitFor(() => expect(mockPortScanner.scanAll).toHaveBeenCalledOnce())

      liveGeneration = 2_000
      ;(exactScanner as any).processes.set(target.pid, processInfo(liveGeneration, 'worker-b.exe'))
      ;(exactScanner as any).inventoryProcesses.set(target.pid, processInfo(liveGeneration, 'worker-b.exe'))
      resolvePorts([])

      await expect(pending).resolves.toMatchObject({
        target,
        available: false,
        failure: { code: 'E_STALE', retryable: false }
      })
      expect((exactScanner as any).relationshipCache.get(`${target.pid}:${target.processStartedAt}`)).toBeUndefined()
    })

    it('places the same live StartTime pre/post guard around access, connection, and module providers', async () => {
      const scripts = new Map<string, string>()
      const execute = vi.fn(async (script: string, options?: { label?: string }) => {
        scripts.set(options?.label ?? '', script)
        if (options?.label === 'process-access-probe') {
          return JSON.stringify({ pid: target.pid, scanAttempted: true, scanResult: 'ok', currentUser: 'tester', suggestion: 'none', triedAt: 1 })
        }
        if (options?.label === 'process-connections') return JSON.stringify({ providerOk: true, connections: [] })
        if (options?.label === 'process-modules') return JSON.stringify({ providerOk: true, requiresElevation: false, modules: [] })
        throw new Error(`Unexpected label ${options?.label ?? 'none'}`)
      })
      const guardedScanner = new SystemProcessScanner(mockPortScanner, { execute } as never)
      ;(guardedScanner as any).processes.set(target.pid, processInfo(target.processStartedAt))
      ;(guardedScanner as any).inventoryProcesses.set(target.pid, processInfo(target.processStartedAt))

      await guardedScanner.probeProcessAccess(target.pid, { processStartedAt: target.processStartedAt, force: true })
      await guardedScanner.getProcessConnections(target.pid, { processStartedAt: target.processStartedAt, force: true })
      await guardedScanner.getLoadedModules(target.pid, { processStartedAt: target.processStartedAt, force: true })

      for (const label of ['process-access-probe', 'process-connections', 'process-modules']) {
        const script = scripts.get(label) ?? ''
        expect(script).toContain('StartTime')
        expect(script).toContain('PROCESS_GENERATION_MISSING')
        expect(script).toContain('PROCESS_GENERATION_MISMATCH')
        expect((script.match(/Assert-DevHubExactProcessGeneration/g) ?? []).length).toBeGreaterThanOrEqual(3)
      }
      const connections = scripts.get('process-connections')
      expect(connections).toContain(`$filter = 'OwningProcess = ${target.pid}'`)
      expect(connections).toContain('MSFT_NetTCPConnection -Filter $filter')
      expect(connections).toContain('MSFT_NetUDPEndpoint -Filter $filter')
      expect(connections).not.toMatch(/\bGet-Net(?:TCPConnection|UDPEndpoint)\b/)
    })

    it('live-validates exact generations before returning access, connection, or module cache entries', async () => {
      const execute = vi.fn().mockRejectedValue(new Error('PROCESS_GENERATION_MISMATCH expected=1000 actual=2000'))
      const guardedScanner = new SystemProcessScanner(mockPortScanner, { execute } as never)
      ;(guardedScanner as any).processes.set(target.pid, processInfo(target.processStartedAt))
      ;(guardedScanner as any).inventoryProcesses.set(target.pid, processInfo(target.processStartedAt))
      const key = `${target.pid}:${target.processStartedAt}`
      ;(guardedScanner as any).processAccessCache.set(key, {
        pid: target.pid, processStartedAt: target.processStartedAt, source: 'powershell', elevationRequired: false,
        scanAttempted: true, scanResult: 'ok', currentUser: 'tester', suggestion: 'none', triedAt: 1
      })
      ;(guardedScanner as any).processConnectionsCache.set(key, {
        pid: target.pid, processStartedAt: target.processStartedAt, connections: [], available: true, source: 'powershell', triedAt: 1
      })
      ;(guardedScanner as any).processModulesCache.set(key, {
        pid: target.pid, processStartedAt: target.processStartedAt, modules: [], available: true,
        requiresElevation: false, source: 'powershell', triedAt: 1
      })

      await expect(guardedScanner.probeProcessAccess(target.pid, { processStartedAt: target.processStartedAt })).rejects.toMatchObject({
        code: 'PROCESS_GENERATION_MISMATCH'
      })
      await expect(guardedScanner.getProcessConnections(target.pid, { processStartedAt: target.processStartedAt })).rejects.toMatchObject({
        code: 'PROCESS_GENERATION_MISMATCH'
      })
      await expect(guardedScanner.getLoadedModules(target.pid, { processStartedAt: target.processStartedAt })).rejects.toMatchObject({
        code: 'PROCESS_GENERATION_MISMATCH'
      })
      expect(execute).toHaveBeenCalledTimes(3)
    })

    it('starts a fresh network probe when the previous caller left before provider cleanup', async () => {
      let failOld!: (error: Error) => void
      const execute = vi.fn()
        .mockImplementationOnce(() => new Promise<string>((_, reject) => { failOld = reject }))
        .mockResolvedValueOnce(JSON.stringify({ providerOk: true, connections: [] }))
      const exactScanner = new SystemProcessScanner(mockPortScanner, { execute } as never)
      const controller = new AbortController()
      const options = { processStartedAt: target.processStartedAt }
      const previous = exactScanner.getProcessConnections(target.pid, { ...options, signal: controller.signal })
      const cancelled = expect(previous).rejects.toMatchObject({ name: 'AbortError' })
      await vi.waitFor(() => expect(execute).toHaveBeenCalledOnce())
      controller.abort()
      await cancelled

      const replacement = exactScanner.getProcessConnections(target.pid, options)
      failOld(Object.assign(new Error('Provider finished abort cleanup'), { name: 'AbortError' }))
      await expect(replacement).resolves.toMatchObject({ available: true, connections: [] })
      expect(execute).toHaveBeenCalledTimes(2)
    })

    it.runIf(process.platform === 'win32')('queues the network provider behind an active detail CIM read', async () => {
      let finishDetail!: (value: string) => void
      const execute = vi.fn()
        .mockImplementationOnce(() => new Promise<string>(resolve => { finishDetail = resolve }))
        .mockResolvedValueOnce(JSON.stringify({ providerOk: true, connections: [] }))
      const gateway = new PowerShellGateway()
      vi.spyOn(gateway, 'execute').mockImplementation(execute)
      const exactScanner = new SystemProcessScanner(mockPortScanner, gateway)
      const options = { processStartedAt: target.processStartedAt }
      const detail = exactScanner.getProcessDeepDetail(target.pid, options)
      await vi.waitFor(() => expect(execute).toHaveBeenCalledOnce())
      const network = exactScanner.getProcessConnections(target.pid, options)
      try {
        await Promise.resolve()
        expect(execute).toHaveBeenCalledTimes(1)
      } finally {
        finishDetail(detailJson('worker.exe'))
      }
      await expect(detail).resolves.toMatchObject({ name: 'worker.exe' })
      await expect(network).resolves.toMatchObject({ available: true, connections: [] })
      expect(execute.mock.calls.map(([, options]) => options.label)).toEqual(['process-deep-detail', 'process-connections'])
    })

    it.runIf(process.platform === 'win32')('reports a network CIM slot timeout without starting PowerShell', async () => {
      vi.spyOn(windowsCimProbeLane, 'acquire').mockRejectedValueOnce(new DOMException('Slot timeout', 'TimeoutError'))
      const execute = vi.fn().mockResolvedValue(JSON.stringify({ providerOk: true, connections: [] }))
      const exactScanner = new SystemProcessScanner(mockPortScanner, { execute } as never)

      await expect(exactScanner.getProcessConnections(target.pid, { processStartedAt: target.processStartedAt }))
        .resolves.toMatchObject({ available: false, unavailableReason: 'timeout' })
      expect(execute).not.toHaveBeenCalled()
    })

    it('preserves a provider timeout for the consumer that did not cancel a shared network probe', async () => {
      let failProvider!: (error: Error) => void
      const execute = vi.fn(() => new Promise<string>((_, reject) => { failProvider = reject }))
      const exactScanner = new SystemProcessScanner(mockPortScanner, { execute } as never)
      const controller = new AbortController()
      const options = { processStartedAt: target.processStartedAt }
      const first = exactScanner.getProcessConnections(target.pid, { ...options, signal: controller.signal })
      const cancelled = expect(first).rejects.toMatchObject({ name: 'AbortError' })
      await vi.waitFor(() => expect(execute).toHaveBeenCalledOnce())
      const remaining = exactScanner.getProcessConnections(target.pid, options)
      controller.abort()
      await cancelled

      failProvider(new PowerShellGatewayTimeoutError(7_000, 'process-connections'))
      await expect(remaining).resolves.toMatchObject({ available: false, unavailableReason: 'timeout' })
      expect(execute).toHaveBeenCalledOnce()
    })
  })

  describe('exact process termination', () => {
    const seedExactInventory = (
      exactScanner: SystemProcessScanner,
      startTimeReal = 1_700_000_000_000
    ): ProcessInfo => {
      const processInfo: ProcessInfo = {
        pid: 4242,
        name: 'node.exe',
        command: 'node dev-server.js',
        cpu: 0,
        memory: 1,
        status: 'running',
        startTime: startTimeReal,
        startTimeReal,
        type: 'dev-server'
      }
      ;(exactScanner as any).processes.set(processInfo.pid, processInfo)
      ;(exactScanner as any).inventoryProcesses.set(processInfo.pid, processInfo)
      return processInfo
    }

    it('fails closed before the gateway when the final exact inventory row is unavailable', async () => {
      const execute = vi.fn().mockResolvedValue('OK\n')
      const exactScanner = new SystemProcessScanner(mockPortScanner, { execute } as never)

      await expect(exactScanner.killExactProcess({
        pid: 4242,
        processStartedAt: 1_700_000_000_000
      })).rejects.toMatchObject({
        name: 'ProcessGenerationMissingError',
        code: 'PROCESS_GENERATION_MISSING',
        pid: 4242,
        expected: 1_700_000_000_000
      })
      expect(execute).not.toHaveBeenCalled()
    })

    it('checks StartTime on the held Process object before terminating it', async () => {
      const execute = vi.fn().mockResolvedValue('OK\n')
      const exactScanner = new SystemProcessScanner(mockPortScanner, { execute } as never)
      seedExactInventory(exactScanner)

      await expect(exactScanner.killExactProcess(
        { pid: 4242, processStartedAt: 1_700_000_000_000 },
        { force: true }
      )).resolves.toBe(true)

      expect(execute).toHaveBeenCalledOnce()
      const [script, options] = execute.mock.calls[0]
      expect(script).toContain('$target = [System.Diagnostics.Process]::GetProcessById(4242)')
      expect(script).toContain('$targetHandle = $target.SafeHandle')
      expect(script.indexOf('$targetHandle = $target.SafeHandle')).toBeLessThan(
        script.indexOf('$actualStartedAt = ([DateTimeOffset]$target.StartTime).ToUnixTimeMilliseconds()')
      )
      expect(script).toContain('$actualStartedAt = ([DateTimeOffset]$target.StartTime).ToUnixTimeMilliseconds()')
      expect(script).toContain('PROCESS_GENERATION_MISMATCH')
      expect(script).toContain('$target.Kill()')
      expect(script).toContain('$rootExited = $target.WaitForExit(5000)')
      expect(script).toContain('if(-not $rootExited -or -not $target.HasExited)')
      expect(script).toContain('PROCESS_EXIT_TIMEOUT pid=4242')
      expect(options).toMatchObject({ label: 'kill-exact-process', priority: 'interactive' })
    })

    it.skipIf(process.platform !== 'win32')('emits PowerShell that parses before exact termination', async () => {
      const execute = vi.fn().mockImplementation(async (script: string) => {
        const parsed = spawnSync('powershell.exe', [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          '$source = [Console]::In.ReadToEnd(); $tokens = $null; $errors = $null; [System.Management.Automation.Language.Parser]::ParseInput($source, [ref]$tokens, [ref]$errors) | Out-Null; if($errors.Count -gt 0) { [Console]::Error.WriteLine(($errors | ForEach-Object { $_.Message }) -join [Environment]::NewLine); exit 1 }'
        ], { input: script, encoding: 'utf8' })
        expect(parsed.stderr).toBe('')
        expect(parsed.status).toBe(0)
        return 'OK\n'
      })
      const exactScanner = new SystemProcessScanner(mockPortScanner, { execute } as never)
      seedExactInventory(exactScanner)

      await expect(exactScanner.killExactProcess({
        pid: 4242,
        processStartedAt: 1_700_000_000_000
      })).resolves.toBe(true)
    })

    it('does not delete a replacement generation committed while exact termination is pending', async () => {
      let finishExecution!: (value: string) => void
      const execute = vi.fn().mockImplementation(() => new Promise<string>((resolve) => {
        finishExecution = resolve
      }))
      const exactScanner = new SystemProcessScanner(mockPortScanner, { execute } as never)
      const original: ProcessInfo = {
        pid: 4242,
        name: 'node.exe',
        command: 'node original.js',
        cpu: 0,
        memory: 1,
        status: 'running',
        startTime: 1_700_000_000_000,
        startTimeReal: 1_700_000_000_000,
        type: 'dev-server'
      }
      const replacement: ProcessInfo = {
        ...original,
        command: 'node replacement.js',
        startTime: 1_700_000_000_001,
        startTimeReal: 1_700_000_000_001
      }
      ;(exactScanner as any).processes.set(original.pid, original)
      ;(exactScanner as any).inventoryProcesses.set(original.pid, original)

      const termination = exactScanner.killExactProcess({
        pid: original.pid,
        processStartedAt: original.startTimeReal!
      })
      await vi.waitFor(() => expect(execute).toHaveBeenCalledOnce())
      ;(exactScanner as any).processes.set(replacement.pid, replacement)
      ;(exactScanner as any).inventoryProcesses.set(replacement.pid, replacement)
      finishExecution('OK\n')

      await expect(termination).resolves.toBe(true)
      expect((exactScanner as any).processes.get(replacement.pid)).toBe(replacement)
      expect((exactScanner as any).inventoryProcesses.get(replacement.pid)).toBe(replacement)
    })

    it('fails closed before side effects when durable process-tree lineage is unavailable', async () => {
      const execute = vi.fn().mockResolvedValue('OK\n')
      const exactScanner = new SystemProcessScanner(mockPortScanner, { execute } as never)

      await expect(exactScanner.killExactProcess(
        { pid: 4242, processStartedAt: 1_700_000_000_000 },
        { force: true, tree: true }
      )).rejects.toMatchObject({
        name: 'ProcessTerminationError',
        code: 'E_NOT_READY',
        pid: 4242,
        message: expect.stringContaining('durable process lineage')
      })
      expect(execute).not.toHaveBeenCalled()
    })

    it('stops on Windows process priority errors and pins the exact handle', async () => {
      const execute = vi.fn().mockResolvedValue('OK\n')
      const exactScanner = new SystemProcessScanner(mockPortScanner, { execute } as never)

      await expect(exactScanner.setProcessPriority(
        { pid: 4242, processStartedAt: 1_700_000_000_000 },
        'High'
      )).resolves.toBe(true)

      const [script] = execute.mock.calls[0]
      expect(script).toContain("$ErrorActionPreference = 'Stop'")
      expect(script.indexOf("$ErrorActionPreference = 'Stop'")).toBeLessThan(
        script.indexOf('$p = [System.Diagnostics.Process]::GetProcessById(')
      )
      expect(script).toContain('$processHandle = $p.SafeHandle')
      expect(script.indexOf('$processHandle = $p.SafeHandle')).toBeLessThan(
        script.indexOf('$actualStartedAt = ([DateTimeOffset]$p.StartTime).ToUnixTimeMilliseconds()')
      )
      expect(script.indexOf('$actualStartedAt = ([DateTimeOffset]$p.StartTime).ToUnixTimeMilliseconds()')).toBeLessThan(
        script.indexOf('$p.PriorityClass =')
      )
    })

    it('rejects a process priority result that only contains the OK marker as a substring', async () => {
      const execute = vi.fn().mockResolvedValue('NOT_OK\n')
      const exactScanner = new SystemProcessScanner(mockPortScanner, { execute } as never)

      await expect(exactScanner.setProcessPriority(
        { pid: 4242, processStartedAt: 1_700_000_000_000 },
        'BelowNormal'
      )).resolves.toBe(false)
    })

    it('never posts a raw-PID main-window close during exact termination', async () => {
      const execute = vi.fn().mockResolvedValue('OK\n')
      const exactScanner = new SystemProcessScanner(mockPortScanner, { execute } as never)
      seedExactInventory(exactScanner)

      await expect(exactScanner.killExactProcess(
        { pid: 4242, processStartedAt: 1_700_000_000_000 },
        { force: false }
      )).resolves.toBe(true)

      const [script] = execute.mock.calls[0]
      expect(script).not.toContain('.CloseMainWindow()')
      expect(script).toContain('$targetHandle = $target.SafeHandle')
      expect(script).toContain('$target.Kill()')
    })

    it('fails with a typed generation error instead of falling through to a raw PID kill', async () => {
      const execute = vi.fn().mockRejectedValue(new Error(
        'PROCESS_GENERATION_MISMATCH expected=1700000000000 actual=1700000000001'
      ))
      const exactScanner = new SystemProcessScanner(mockPortScanner, { execute } as never)
      seedExactInventory(exactScanner)

      await expect(exactScanner.killExactProcess({
        pid: 4242,
        processStartedAt: 1_700_000_000_000
      })).rejects.toMatchObject({
        name: 'ProcessGenerationMismatchError',
        pid: 4242,
        expected: 1_700_000_000_000,
        actual: 1_700_000_000_001
      })
    })

    it('maps a natural exit between the cached check and GetProcessById to a typed missing generation', async () => {
      const execute = vi.fn().mockImplementation(async (script: string) => {
        expect(script).toContain('catch [System.ArgumentException]')
        expect(script).toContain('PROCESS_GENERATION_MISSING pid=4242')
        throw new Error('PROCESS_GENERATION_MISSING pid=4242')
      })
      const exactScanner = new SystemProcessScanner(mockPortScanner, { execute } as never)
      seedExactInventory(exactScanner)

      await expect(exactScanner.killExactProcess({
        pid: 4242,
        processStartedAt: 1_700_000_000_000
      })).rejects.toMatchObject({
        name: 'ProcessGenerationMissingError',
        code: 'PROCESS_GENERATION_MISSING',
        pid: 4242,
        expected: 1_700_000_000_000
      })
    })

    it.each([
      ['PROCESS_EXIT_TIMEOUT pid=4242', 'E_TIMEOUT', 4242]
    ])('keeps scanner caches and surfaces typed failure for %s', async (message, code, failurePid) => {
      const execute = vi.fn().mockRejectedValue(new Error(message))
      const exactScanner = new SystemProcessScanner(mockPortScanner, { execute } as never)
      const processInfo: ProcessInfo = {
        pid: 4242,
        name: 'node.exe',
        command: 'node dev-server.js',
        cpu: 0,
        memory: 1,
        status: 'running',
        startTime: 1_700_000_000_000,
        startTimeReal: 1_700_000_000_000,
        type: 'dev-server'
      }
      ;(exactScanner as any).processes.set(processInfo.pid, processInfo)
      ;(exactScanner as any).inventoryProcesses.set(processInfo.pid, processInfo)
      ;(exactScanner as any).recordProcessHistory({
        pid: processInfo.pid,
        processStartedAt: processInfo.startTimeReal
      }, 1, 1)

      await expect(exactScanner.killExactProcess({
        pid: processInfo.pid,
        processStartedAt: processInfo.startTimeReal!
      }, { force: true })).rejects.toMatchObject({
        name: 'ProcessTerminationError',
        code,
        pid: failurePid,
        message: expect.stringContaining(code)
      })
      expect((exactScanner as any).processes.has(processInfo.pid)).toBe(true)
      expect((exactScanner as any).inventoryProcesses.has(processInfo.pid)).toBe(true)
      expect(exactScanner.getProcessHistory({
        pid: processInfo.pid,
        processStartedAt: processInfo.startTimeReal!
      })).toEqual({
        target: {
          kind: 'process',
          pid: processInfo.pid,
          processStartedAt: processInfo.startTimeReal
        },
        available: true,
        revision: 1,
        cpuHistory: [1],
        memoryHistory: [1]
      })
    })

    it.each([
      [new PowerShellGatewayTimeoutError(10_000, 'kill-exact-process'), 'E_TIMEOUT'],
      [new Error('System.UnauthorizedAccessException: Access is denied'), 'E_ACCESS']
    ])('preserves gateway termination failure %s as %s', async (failure, code) => {
      const execute = vi.fn().mockRejectedValue(failure)
      const exactScanner = new SystemProcessScanner(mockPortScanner, { execute } as never)
      seedExactInventory(exactScanner)

      await expect(exactScanner.killExactProcess({
        pid: 4242,
        processStartedAt: 1_700_000_000_000
      })).rejects.toMatchObject({
        name: 'ProcessTerminationError',
        code,
        pid: 4242
      })
    })
  })

  describe('groupByProject', () => {
    it('should return empty array when no processes', () => {
      const projects: Project[] = [{
        id: 'proj1',
        name: 'Test Project',
        path: 'C:\\Projects\\test',
        scripts: ['dev'],
        status: 'stopped',
        tags: [],
        defaultScript: 'dev',
        projectType: 'npm',
        createdAt: Date.now(),
        updatedAt: Date.now()
      }]

      const groups = scanner.groupByProject(projects)
      expect(groups).toEqual([])
    })

    it('should group processes by project', () => {
      const projects: Project[] = [{
        id: 'proj1',
        name: 'Test Project',
        path: 'C:\\Projects\\test',
        scripts: ['dev'],
        status: 'stopped',
        tags: [],
        defaultScript: 'dev',
        projectType: 'npm',
        createdAt: Date.now(),
        updatedAt: Date.now()
      }]

      const process1: ProcessInfo = {
        pid: 1234,
        name: 'node.exe',
        command: 'npm run dev',
        cpu: 10,
        memory: 100,
        status: 'running',
        startTime: Date.now(),
        type: 'dev-server',
        workingDir: 'C:\\Projects\\test\\src'
      }

      ;(scanner as any).processes.set(1234, process1)

      const groups = scanner.groupByProject(projects)
      expect(groups).toHaveLength(1)
      expect(groups[0].projectId).toBe('proj1')
      expect(groups[0].processes).toHaveLength(1)
    })

    it('should create ungrouped group for unmatched processes', () => {
      const projects: Project[] = [{
        id: 'proj1',
        name: 'Test Project',
        path: 'C:\\Projects\\test',
        scripts: ['dev'],
        status: 'stopped',
        tags: [],
        defaultScript: 'dev',
        projectType: 'npm',
        createdAt: Date.now(),
        updatedAt: Date.now()
      }]

      const process1: ProcessInfo = {
        pid: 1234,
        name: 'node.exe',
        command: 'npm run dev',
        cpu: 10,
        memory: 100,
        status: 'running',
        startTime: Date.now(),
        type: 'dev-server',
        workingDir: 'C:\\OtherProjects\\something'
      }

      ;(scanner as any).processes.set(1234, process1)

      const groups = scanner.groupByProject(projects)
      expect(groups).toHaveLength(1)
      expect(groups[0].projectId).toBe('__ungrouped__')
      expect(groups[0].projectName).toBe('Ungrouped')
    })

    it('should calculate total CPU and memory for groups', () => {
      const projects: Project[] = [{
        id: 'proj1',
        name: 'Test Project',
        path: 'C:\\Projects\\test',
        scripts: ['dev'],
        status: 'stopped',
        tags: [],
        defaultScript: 'dev',
        projectType: 'npm',
        createdAt: Date.now(),
        updatedAt: Date.now()
      }]

      const process1: ProcessInfo = {
        pid: 1234,
        name: 'node.exe',
        command: 'npm run dev',
        cpu: 10,
        memory: 100,
        status: 'running',
        startTime: Date.now(),
        type: 'dev-server',
        workingDir: 'C:\\Projects\\test'
      }

      const process2: ProcessInfo = {
        pid: 5678,
        name: 'node.exe',
        command: 'npm run build',
        cpu: 20,
        memory: 200,
        status: 'running',
        startTime: Date.now(),
        type: 'build',
        workingDir: 'C:\\Projects\\test\\dist'
      }

      ;(scanner as any).processes.set(1234, process1)
      ;(scanner as any).processes.set(5678, process2)

      const groups = scanner.groupByProject(projects)
      expect(groups).toHaveLength(1)
      expect(groups[0].totalCpu).toBe(30)
      expect(groups[0].totalMemory).toBe(300)
    })
  })

  describe('getAll', () => {
    it('should return empty array initially', async () => {
      vi.spyOn(scanner, 'scan').mockResolvedValue({ success: true, data: [] })

      const processes = await scanner.getAll()
      expect(processes).toEqual([])
    })

    it('should return cached processes if available', async () => {
      const process1: ProcessInfo = {
        pid: 1234,
        name: 'node.exe',
        command: 'npm start',
        cpu: 10,
        memory: 100,
        status: 'running',
        startTime: Date.now(),
        type: 'dev-server'
      }

      ;(scanner as any).processes.set(1234, process1)

      const scanSpy = vi.spyOn(scanner, 'scan')
      const processes = await scanner.getAll()

      expect(processes).toHaveLength(1)
      expect(scanSpy).not.toHaveBeenCalled()
    })


    it('should refresh cached processes when requested', async () => {
      const cachedProcess: ProcessInfo = {
        pid: 1234,
        name: 'node.exe',
        command: 'npm start',
        cpu: 10,
        memory: 100,
        status: 'running',
        startTime: Date.now(),
        type: 'dev-server'
      }
      const freshProcess: ProcessInfo = {
        pid: 5678,
        name: 'claude.exe',
        command: 'claude -p "real task"',
        cpu: 2,
        memory: 220,
        status: 'running',
        startTime: Date.now(),
        type: 'ai-tool'
      }

      ;(scanner as any).processes.set(cachedProcess.pid, cachedProcess)
      const scanSpy = vi.spyOn(scanner, 'scan').mockImplementation(async () => {
        ;(scanner as any).processes.clear()
        ;(scanner as any).processes.set(freshProcess.pid, freshProcess)
        return { success: true, data: [freshProcess] }
      })

      const processes = await scanner.getAll({ refresh: true })

      expect(scanSpy).toHaveBeenCalledOnce()
      expect(processes).toEqual([freshProcess])
    })  })

  describe('scan', () => {
    it('uses a supplied port snapshot instead of rescanning all ports', async () => {
      vi.spyOn(scanner as any, 'getRawProcesses').mockResolvedValue([
        {
          pid: 4242,
          ppid: 0,
          name: 'node.exe',
          commandLine: 'node dev-server.js',
          workingDir: 'D:\\Desktop\\CREATOR ONE\\devhub',
          memoryMB: 128,
          cpuPercent: 4
        }
      ])

      const result = await scanner.scan({
        portSnapshot: [{
          pid: 4242,
          port: 3000,
          processName: 'node.exe',
          state: 'LISTENING',
          protocol: 'TCP',
          localAddress: '127.0.0.1',
          foreignAddress: '*',
          source: 'systeminformation'
        }]
      })

      expect(mockPortScanner.scanAll).not.toHaveBeenCalled()
      expect(result.success).toBe(true)
      expect(result.data?.[0]?.port).toBe(3000)
    })

    it('should return error result on failure', async () => {
      vi.spyOn(scanner as any, 'getRawProcesses').mockRejectedValue(new Error('Failed'))

      const result = await scanner.scan()
      expect(result.success).toBe(false)
      expect(result.data).toEqual([])
      expect(result.error).toBe('Failed')
    })

    it('falls back to Get-Process when CIM process enumeration fails', async () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
      const executePowerShell = vi.spyOn(scanner as any, 'executePowerShell')
        .mockRejectedValueOnce(new Error('CIM_TIMEOUT'))
        .mockResolvedValueOnce([
          '"Id","ProcessName","Path","WorkingSet64","CPU"',
          '"4242","node","C:\\Program Files\\nodejs\\node.exe","268435456","12.5"'
        ].join('\n'))

      const result = await (scanner as any).getRawProcesses()

      expect(result).toEqual([
        expect.objectContaining({
          pid: 4242,
          ppid: 0,
          name: 'node.exe',
          commandLine: 'C:\\Program Files\\nodejs\\node.exe',
          workingDir: '',
          memoryMB: 256
        })
      ])
      expect(executePowerShell).toHaveBeenNthCalledWith(
        1,
        expect.stringContaining('Get-CimInstance Win32_Process'),
        expect.objectContaining({ label: 'get-raw-processes' })
      )
      const query = executePowerShell.mock.calls[0]?.[0] as string
      expect(query.match(/Win32_Process -Property ([\w,]+) -OperationTimeoutSec 3/)?.[1].split(',')).toEqual([
        'ProcessId', 'ParentProcessId', 'Name', 'CommandLine', 'WorkingSetSize',
        'KernelModeTime', 'UserModeTime', 'ThreadCount', 'HandleCount', 'Priority', 'CreationDate'
      ])
      expect(executePowerShell).toHaveBeenNthCalledWith(
        2,
        expect.stringContaining('Get-Process'),
        expect.objectContaining({ label: 'get-raw-processes-fallback' })
      )
      expect(warnSpy).toHaveBeenCalledWith(
        'Process enumeration via CIM failed, falling back to Get-Process:',
        'CIM_TIMEOUT'
      )
    })

    it('should call update callback after scan', async () => {
      const callback = vi.fn()
      scanner.onUpdate(callback)

      vi.spyOn(scanner as any, 'getRawProcesses').mockResolvedValue([])
      ;(mockPortScanner.scanAll as ReturnType<typeof vi.fn>).mockResolvedValue([])

      await scanner.scan()

      expect(callback).toHaveBeenCalledWith([])
    })

    it('should attach parent process metadata to scanned dev processes', async () => {
      vi.spyOn(scanner as any, 'getRawProcesses').mockResolvedValue([
        {
          pid: 100,
          ppid: 10,
          name: 'powershell.exe',
          commandLine: 'powershell -NoLogo',
          workingDir: 'C:\\Users\\HP',
          memoryMB: 80,
          cpuPercent: 0
        },
        {
          pid: 4242,
          ppid: 100,
          name: 'node.exe',
          commandLine: 'npm run dev',
          workingDir: 'D:\\Desktop\\CREATOR ONE\\devhub',
          memoryMB: 256,
          cpuPercent: 12.5
        }
      ])
      ;(mockPortScanner.scanAll as ReturnType<typeof vi.fn>).mockResolvedValue([])

      const result = await scanner.scan()

      expect(result.success).toBe(true)
      expect(result.data).toHaveLength(1)
      expect(result.data?.[0]).toMatchObject({
        pid: 4242,
        ppid: 100,
        parentName: 'powershell.exe'
      })
    })

    it('should call zombie callback when zombies detected', async () => {
      const zombieCallback = vi.fn()
      scanner.onZombieDetected(zombieCallback)

      // Mock getRawProcesses to return empty (no new processes)
      vi.spyOn(scanner as any, 'getRawProcesses').mockResolvedValue([])
      ;(mockPortScanner.scanAll as ReturnType<typeof vi.fn>).mockResolvedValue([])

      // Pre-populate with a zombie process that won't be cleaned up
      // (since rawProcesses is empty, cleanup won't remove it... actually it WILL)
      // The issue: scan() cleans up PIDs not in rawProcesses

      // Alternative approach: Mock findZombieProcesses to return zombies
      const zombieProcess = {
        pid: 9999,
        name: 'zombie.exe',
        command: 'zombie',
        cpu: 0,
        memory: 100,
        status: 'waiting' as const,
        startTime: Date.now() - 7200000,
        type: 'other' as const
      }
      vi.spyOn(scanner, 'findZombieProcesses').mockReturnValue([zombieProcess])

      await scanner.scan()

      expect(zombieCallback).toHaveBeenCalledWith([zombieProcess])
    })
  })

  describe('isDevProcess', () => {
    it('should match node process', () => {
      const result = (scanner as any).isDevProcess('node.exe')
      expect(result).toBe(true)
    })

    it('should be case insensitive', () => {
      const result = (scanner as any).isDevProcess('NODE.EXE')
      expect(result).toBe(true)
    })

    it('should not match random processes', () => {
      const result = (scanner as any).isDevProcess('notepad.exe')
      expect(result).toBe(false)
    })
  })

  describe('calculateCpuFromDelta', () => {
    it('should return empty map on first call (cold start)', () => {
      // First call: lastCpuSampleTime is 0, so no delta can be computed
      const currentCpuTimes = new Map<number, number>([
        [1234, 5.0],
        [5678, 10.0]
      ])

      const result = (scanner as any).calculateCpuFromDelta(currentCpuTimes)

      expect(result.size).toBe(0)
      // But previousCpuTimes and lastCpuSampleTime should be stored for next cycle
      expect((scanner as any).lastCpuSampleTime).toBeGreaterThan(0)
      expect((scanner as any).previousCpuTimes.size).toBe(2)
    })

    it('should calculate CPU percentage on second call', () => {
      const numCores = os.cpus().length
      const baseTime = 1_700_000_000_000
      const nowSpy = vi.spyOn(Date, 'now')
      nowSpy.mockReturnValue(baseTime)

      // Simulate first call to store baseline
      const firstSample = new Map<number, number>([
        [1234, 5.0],
        [5678, 10.0]
      ])
      ;(scanner as any).calculateCpuFromDelta(firstSample)

      // Simulate time passing (5 seconds)
      const storedTime = (scanner as any).lastCpuSampleTime
      ;(scanner as any).lastCpuSampleTime = storedTime - 5000

      // Second call with increased CPU times
      const secondSample = new Map<number, number>([
        [1234, 5.5],  // 0.5 seconds of CPU in 5 seconds
        [5678, 11.0]  // 1.0 seconds of CPU in 5 seconds
      ])

      const result = (scanner as any).calculateCpuFromDelta(secondSample)

      expect(result.size).toBe(2)

      // PID 1234: (0.5 / 5 / numCores) * 100
      const expectedCpu1234 = Math.max(0, Math.round((0.5 / 5 / numCores) * 100 * 10) / 10)
      expect(result.get(1234)).toBe(expectedCpu1234)

      // PID 5678: (1.0 / 5 / numCores) * 100
      const expectedCpu5678 = Math.max(0, Math.round((1.0 / 5 / numCores) * 100 * 10) / 10)
      expect(result.get(5678)).toBe(expectedCpu5678)
    })

    it('should handle new PIDs that appear between cycles', () => {
      // First call with PID 1234
      const firstSample = new Map<number, number>([[1234, 5.0]])
      ;(scanner as any).calculateCpuFromDelta(firstSample)

      // Advance time
      ;(scanner as any).lastCpuSampleTime = (scanner as any).lastCpuSampleTime - 5000

      // Second call introduces PID 9999 (new process, no previous data)
      const secondSample = new Map<number, number>([
        [1234, 6.0],
        [9999, 3.0]
      ])

      const result = (scanner as any).calculateCpuFromDelta(secondSample)

      // PID 1234 should have CPU data
      expect(result.has(1234)).toBe(true)
      // PID 9999 is new, no previous data, should NOT be in result
      expect(result.has(9999)).toBe(false)
      // But it should be stored for next cycle
      expect((scanner as any).previousCpuTimes.has(9999)).toBe(true)
    })

    it('should clean up PIDs that no longer exist', () => {
      // First call with PIDs 1234 and 5678
      const firstSample = new Map<number, number>([
        [1234, 5.0],
        [5678, 10.0]
      ])
      ;(scanner as any).calculateCpuFromDelta(firstSample)
      expect((scanner as any).previousCpuTimes.size).toBe(2)

      // Advance time
      ;(scanner as any).lastCpuSampleTime = (scanner as any).lastCpuSampleTime - 5000

      // Second call: PID 5678 is gone
      const secondSample = new Map<number, number>([[1234, 6.0]])
      ;(scanner as any).calculateCpuFromDelta(secondSample)

      // PID 5678 should be cleaned up from previousCpuTimes
      expect((scanner as any).previousCpuTimes.has(5678)).toBe(false)
      expect((scanner as any).previousCpuTimes.has(1234)).toBe(true)
    })

    it('should never return negative CPU values', () => {
      // First call
      const firstSample = new Map<number, number>([[1234, 10.0]])
      ;(scanner as any).calculateCpuFromDelta(firstSample)

      // Advance time
      ;(scanner as any).lastCpuSampleTime = (scanner as any).lastCpuSampleTime - 5000

      // Second call with LOWER CPU time (e.g., PID reuse or counter reset)
      const secondSample = new Map<number, number>([[1234, 5.0]])
      const result = (scanner as any).calculateCpuFromDelta(secondSample)

      // A reset counter is not a measured zero; it must warm up from the new baseline.
      expect(result.has(1234)).toBe(false)
    })

    it('should handle empty input gracefully', () => {
      const emptyMap = new Map<number, number>()
      const result = (scanner as any).calculateCpuFromDelta(emptyMap)

      expect(result.size).toBe(0)
      // lastCpuSampleTime should remain 0 since no data was provided
      expect((scanner as any).lastCpuSampleTime).toBe(0)
    })
  })

  describe('getProcessTree', () => {
    it('returns nested descendants from one bounded process snapshot', async () => {
      const executePowerShell = vi.spyOn(scanner as any, 'executePowerShell').mockResolvedValue([
        '"ProcessId","ParentProcessId","Name","CommandLine","WorkingSetSize"',
        '"200","100","cmd.exe","cmd /K codex.bat","1048576"',
        '"300","200","node.exe","node codex.js","2097152"'
      ].join('\n'))

      const children = await scanner.getProcessTree(100)

      expect(executePowerShell).toHaveBeenCalledWith(
        expect.stringContaining('System.Collections.Generic.Queue[UInt32]'),
        expect.objectContaining({ label: 'process-tree', timeoutMs: 15000 })
      )
      expect(children.map(child => ({ pid: child.pid, ppid: child.ppid, name: child.name }))).toEqual([
        { pid: 200, ppid: 100, name: 'cmd.exe' },
        { pid: 300, ppid: 200, name: 'node.exe' }
      ])
    })
  })

  describe('cleanupZombies exact generation contract', () => {
    it('uses one exact termination path and reports a typed access failure instead of a false success', async () => {
      const zombie: ProcessInfo = {
        pid: 4242,
        name: 'node.exe',
        command: 'node dev-server.js',
        cpu: 0,
        memory: 1,
        status: 'running',
        startTime: 1_000,
        startTimeReal: 1_000,
        type: 'dev-server'
      }
      vi.spyOn(scanner, 'findZombieProcesses').mockReturnValue([zombie])
      vi.spyOn(scanner, 'getCachedInventorySnapshot').mockReturnValue([zombie])
      const killExactProcess = vi.spyOn(scanner, 'killExactProcess').mockResolvedValue(false)

      const result = await scanner.cleanupZombies([{ pid: zombie.pid, processStartedAt: zombie.startTimeReal! }])

      expect(result).toEqual({
        cleaned: 0,
        failures: [{
          target: { kind: 'process', pid: zombie.pid, processStartedAt: zombie.startTimeReal },
          code: 'E_ACCESS',
          reason: expect.any(String)
        }]
      })
      expect(killExactProcess).toHaveBeenCalledTimes(1)
      expect(killExactProcess).toHaveBeenCalledWith(
        { pid: zombie.pid, processStartedAt: zombie.startTimeReal },
        { force: false }
      )
    })

    it.each([
      ['E_TIMEOUT', 'Exact process termination timed out.'],
      ['E_REMAINING', 'An exact-generation process remained after termination.']
    ])('preserves typed %s failures and never counts an unconfirmed exit as cleaned', async (code, reason) => {
      const zombie: ProcessInfo = {
        pid: 4242,
        name: 'node.exe',
        command: 'node dev-server.js',
        cpu: 0,
        memory: 1,
        status: 'running',
        startTime: 1_000,
        startTimeReal: 1_000,
        type: 'dev-server'
      }
      vi.spyOn(scanner, 'findZombieProcesses').mockReturnValue([zombie])
      vi.spyOn(scanner, 'getCachedInventorySnapshot').mockReturnValue([zombie])
      vi.spyOn(scanner, 'killExactProcess').mockRejectedValue(Object.assign(new Error(reason), { code }))

      await expect(scanner.cleanupZombies([{ pid: zombie.pid, processStartedAt: zombie.startTimeReal! }])).resolves.toEqual({
        cleaned: 0,
        failures: [{
          target: { kind: 'process', pid: zombie.pid, processStartedAt: zombie.startTimeReal },
          code,
          reason
        }]
      })
    })

    it('reports a naturally exited exact generation as stale instead of access denied', async () => {
      const zombie: ProcessInfo = {
        pid: 4242,
        name: 'node.exe',
        command: 'node dev-server.js',
        cpu: 0,
        memory: 1,
        status: 'running',
        startTime: 1_000,
        startTimeReal: 1_000,
        type: 'dev-server'
      }
      vi.spyOn(scanner, 'findZombieProcesses').mockReturnValue([zombie])
      vi.spyOn(scanner, 'getCachedInventorySnapshot').mockReturnValue([zombie])
      vi.spyOn(scanner, 'killExactProcess').mockRejectedValue(Object.assign(
        new Error('Process generation ended before termination.'),
        { code: 'PROCESS_GENERATION_MISSING' }
      ))

      await expect(scanner.cleanupZombies([{ pid: zombie.pid, processStartedAt: zombie.startTimeReal! }])).resolves.toEqual({
        cleaned: 0,
        failures: [{
          target: { kind: 'process', pid: zombie.pid, processStartedAt: zombie.startTimeReal },
          code: 'E_STALE',
          reason: 'Process generation changed during zombie cleanup.'
        }]
      })
    })
  })

  describe('parseCsvLine', () => {
    it('should parse simple CSV line', () => {
      const result = (scanner as any).parseCsvLine('"1234","node.exe","cmd","1024"')
      expect(result).toEqual(['1234', 'node.exe', 'cmd', '1024'])
    })

    it('should handle fields with commas inside quotes', () => {
      const result = (scanner as any).parseCsvLine('"1234","node.exe","node app.js, --flag","1024"')
      expect(result).toEqual(['1234', 'node.exe', 'node app.js, --flag', '1024'])
    })

    it('should handle escaped quotes', () => {
      const result = (scanner as any).parseCsvLine('"1234","node.exe","say ""hello""","1024"')
      expect(result).toEqual(['1234', 'node.exe', 'say "hello"', '1024'])
    })

    it('should handle empty fields', () => {
      const result = (scanner as any).parseCsvLine('"1234","node.exe","","1024"')
      expect(result).toEqual(['1234', 'node.exe', '', '1024'])
    })

    it('should handle six-field CSV line (with KernelModeTime and UserModeTime)', () => {
      const result = (scanner as any).parseCsvLine('"1234","node.exe","cmd","1024","50000000","30000000"')
      expect(result).toEqual(['1234', 'node.exe', 'cmd', '1024', '50000000', '30000000'])
    })
  })
})
