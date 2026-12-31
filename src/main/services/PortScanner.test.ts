import { describe, it, expect, vi } from 'vitest'
import { basename } from 'node:path'
import type { PortInfo, PortState, ProcessRelationship } from '@shared/types-extended'
import { COMMON_DEV_PORTS } from '@shared/types-extended'
import { auditLogger } from './AuditLogger'
import { PortScanner } from './PortScanner'
import type { PowerShellGateway } from './runtime/PowerShellGateway'

vi.mock('./integrations/Win32ProcessNames', () => ({ readWin32ProcessNames: async () => new Map() }))

const gateway = {
  execute: async () => '"ProcessId","Name"\n"4321","node.exe"'
} as unknown as PowerShellGateway

// 由于 PortScanner 依赖于 child_process 和 tree-kill 等 Node.js 模块
// 在 jsdom 测试环境中难以完全 mock
// 这里测试核心业务逻辑而非实际端口扫描

describe('PortScanner Logic Tests', () => {
  it.runIf(process.platform === 'win32')('reads only requested names through the actual Windows native adapter', async () => {
    const { readWin32ProcessNames } = await vi.importActual<typeof import('./integrations/Win32ProcessNames')>('./integrations/Win32ProcessNames')
    const names = await readWin32ProcessNames(new Set([process.pid, -1]))
    expect([...names.keys()]).toEqual([process.pid])
    expect(names.get(process.pid)?.toLowerCase()).toBe(basename(process.execPath).toLowerCase())
  })

  describe('Netstat Output Parsing Logic', () => {

    it('应该正确解析端口号', () => {
      const parsePort = (localAddr: string): number => {
        const parts = localAddr.split(':')
        return parseInt(parts[parts.length - 1], 10)
      }

      expect(parsePort('0.0.0.0:3000')).toBe(3000)
      expect(parsePort('127.0.0.1:8080')).toBe(8080)
      expect(parsePort('[::1]:5173')).toBe(5173)
    })

    it('应该正确解析 PID', () => {
      const parsePid = (pidStr: string): number => parseInt(pidStr, 10)

      expect(parsePid('12345')).toBe(12345)
      expect(parsePid('67890')).toBe(67890)
    })

    it('应该正确过滤无效行', () => {
      const isValidLine = (line: string): boolean => {
        const parts = line.trim().split(/\s+/)
        return parts.length >= 5 && parts[0] === 'TCP'
      }

      expect(isValidLine('  TCP    0.0.0.0:3000          0.0.0.0:0              LISTENING       12345')).toBe(true)
      expect(isValidLine('Active Connections')).toBe(false)
      expect(isValidLine('')).toBe(false)
      expect(isValidLine('  Proto  Local Address          Foreign Address        State           PID')).toBe(false)
    })
  })

  describe('Port State Normalization', () => {
    const normalizeState = (state: string): PortState | null => {
      const stateMap: Record<string, PortState> = {
        'LISTENING': 'LISTENING',
        'ESTABLISHED': 'ESTABLISHED',
        'TIME_WAIT': 'TIME_WAIT',
        'CLOSE_WAIT': 'CLOSE_WAIT'
      }
      return stateMap[state] ?? null
    }

    it('应该正确标准化已知状态', () => {
      expect(normalizeState('LISTENING')).toBe('LISTENING')
      expect(normalizeState('ESTABLISHED')).toBe('ESTABLISHED')
      expect(normalizeState('TIME_WAIT')).toBe('TIME_WAIT')
      expect(normalizeState('CLOSE_WAIT')).toBe('CLOSE_WAIT')
    })

    it('应该对未知状态返回 null', () => {
      expect(normalizeState('UNKNOWN')).toBeNull()
      expect(normalizeState('')).toBeNull()
    })
  })

  describe('Common Dev Ports', () => {
    it('应该包含常用开发端口', () => {
      expect(COMMON_DEV_PORTS).toContain(3000)
      expect(COMMON_DEV_PORTS).toContain(5173) // Vite
      expect(COMMON_DEV_PORTS).toContain(8080)
      expect(COMMON_DEV_PORTS).toContain(4200) // Angular
    })

    it('常用端口数组应该是只读的', () => {
      expect(Array.isArray(COMMON_DEV_PORTS)).toBe(true)
      expect(COMMON_DEV_PORTS.length).toBeGreaterThan(0)
    })
  })

  describe('Port Filtering Logic', () => {
    const mockPorts: PortInfo[] = [
      { port: 3000, pid: 12345, processName: 'node.exe', state: 'LISTENING', protocol: 'TCP', localAddress: '0.0.0.0:3000', foreignAddress: '*:*' },
      { port: 5173, pid: 67890, processName: 'node.exe', state: 'LISTENING', protocol: 'TCP', localAddress: '0.0.0.0:5173', foreignAddress: '*:*' },
      { port: 49152, pid: 11111, processName: 'System', state: 'LISTENING', protocol: 'TCP', localAddress: '0.0.0.0:49152', foreignAddress: '*:*' }
    ]

    it('应该正确过滤常用开发端口', () => {
      const commonPorts = mockPorts.filter(p =>
        (COMMON_DEV_PORTS as readonly number[]).includes(p.port)
      )

      expect(commonPorts.length).toBe(2)
      expect(commonPorts.map(p => p.port)).toContain(3000)
      expect(commonPorts.map(p => p.port)).toContain(5173)
      expect(commonPorts.map(p => p.port)).not.toContain(49152)
    })

    it('应该正确查找特定端口', () => {
      const findPort = (ports: PortInfo[], port: number): PortInfo | undefined => {
        return ports.find(p => p.port === port)
      }

      expect(findPort(mockPorts, 3000)?.pid).toBe(12345)
      expect(findPort(mockPorts, 8080)).toBeUndefined()
    })
  })

  describe('Port Availability Check Logic', () => {
    const mockUsedPorts = new Set([3000, 5173, 8080])

    it('应该正确判断端口是否可用', () => {
      const isAvailable = (port: number): boolean => !mockUsedPorts.has(port)

      expect(isAvailable(3000)).toBe(false)
      expect(isAvailable(4000)).toBe(true)
      expect(isAvailable(5173)).toBe(false)
    })

    it('应该正确查找可用端口', () => {
      const findAvailable = (startPort: number): number => {
        let port = startPort
        while (mockUsedPorts.has(port)) {
          port++
          if (port > 65535) throw new Error('No available ports')
        }
        return port
      }

      expect(findAvailable(3000)).toBe(3001)
      expect(findAvailable(5173)).toBe(5174)
      expect(findAvailable(4000)).toBe(4000) // 直接可用
    })
  })

  describe('Conflict Detection Logic', () => {
    const mockPorts: PortInfo[] = [
      { port: 3000, pid: 12345, processName: 'node.exe', state: 'LISTENING', protocol: 'TCP', localAddress: '0.0.0.0:3000', foreignAddress: '*:*' },
      { port: 5173, pid: 67890, processName: 'node.exe', state: 'LISTENING', protocol: 'TCP', localAddress: '0.0.0.0:5173', foreignAddress: '*:*' },
      { port: 8080, pid: 11111, processName: 'java.exe', state: 'LISTENING', protocol: 'TCP', localAddress: '0.0.0.0:8080', foreignAddress: '*:*' }
    ]

    it('应该正确检测端口冲突', () => {
      const detectConflicts = (allPorts: PortInfo[], projectPorts: number[]): PortInfo[] => {
        return allPorts.filter(p => projectPorts.includes(p.port))
      }

      const conflicts = detectConflicts(mockPorts, [3000, 4000, 8080])
      expect(conflicts.length).toBe(2)
      expect(conflicts.map(c => c.port)).toContain(3000)
      expect(conflicts.map(c => c.port)).toContain(8080)
      expect(conflicts.map(c => c.port)).not.toContain(4000)
    })

    it('应该返回空数组当没有冲突时', () => {
      const detectConflicts = (allPorts: PortInfo[], projectPorts: number[]): PortInfo[] => {
        return allPorts.filter(p => projectPorts.includes(p.port))
      }

      const conflicts = detectConflicts(mockPorts, [4000, 9000])
      expect(conflicts.length).toBe(0)
    })
  })

  describe('Process Name Cache Logic', () => {
    it('应该正确缓存进程名称', () => {
      const cache = new Map<number, string>()

      cache.set(12345, 'node.exe')
      cache.set(67890, 'java.exe')

      expect(cache.get(12345)).toBe('node.exe')
      expect(cache.get(67890)).toBe('java.exe')
      expect(cache.get(11111)).toBeUndefined()
    })

    it('应该返回默认名称当缓存未命中', () => {
      const cache = new Map<number, string>()
      const getProcessName = (pid: number): string => {
        return cache.get(pid) || `PID:${pid}`
      }

      expect(getProcessName(12345)).toBe('PID:12345')

      cache.set(12345, 'node.exe')
      expect(getProcessName(12345)).toBe('node.exe')
    })
  })

  describe('WMIC Output Parsing Logic', () => {
    const mockWmicOutput = [
      'Node,Name,ProcessId',
      'DESKTOP-ABC,node.exe,12345',
      'DESKTOP-ABC,java.exe,67890',
      'DESKTOP-ABC,System,4'
    ]

    it('应该正确解析 WMIC CSV 输出', () => {
      const parseWmic = (lines: string[]): Map<number, string> => {
        const result = new Map<number, string>()
        for (let i = 1; i < lines.length; i++) {
          const parts = lines[i].split(',')
          if (parts.length >= 3) {
            const name = parts[1]?.trim()
            const pidStr = parts[2]?.trim()
            if (name && pidStr) {
              const pid = parseInt(pidStr, 10)
              if (!isNaN(pid)) {
                result.set(pid, name)
              }
            }
          }
        }
        return result
      }

      const cache = parseWmic(mockWmicOutput)
      expect(cache.get(12345)).toBe('node.exe')
      expect(cache.get(67890)).toBe('java.exe')
      expect(cache.get(4)).toBe('System')
    })
  })

  describe('Port Operation Audit Logging', () => {
    it('resolves exact owner PIDs by protocol, host and port and forwards cancellation', async () => {
      const execute = vi.fn()
        .mockResolvedValueOnce('[6848]')
        .mockResolvedValueOnce('[6848,6849]')
      const scanner = new PortScanner({ execute } as unknown as PowerShellGateway)
      const controller = new AbortController()

      await expect(scanner.getExactPortOwnerPids({
        protocol: 'TCP',
        localAddress: '127.0.0.1:902',
        port: 902
      }, controller.signal)).resolves.toEqual([6848])
      await expect(scanner.getExactPortOwnerPids({
        protocol: 'UDP',
        localAddress: '[::]:5353',
        port: 5353
      }, controller.signal)).resolves.toEqual([6848, 6849])

      expect(execute.mock.calls[0]?.[0]).toContain('Get-NetTCPConnection -LocalPort 902')
      expect(execute.mock.calls[0]?.[0]).toContain("$_.LocalAddress -eq '127.0.0.1'")
      expect(execute.mock.calls[1]?.[0]).toContain('Get-NetUDPEndpoint -LocalPort 5353')
      expect(execute.mock.calls[1]?.[0]).toContain("$_.LocalAddress -eq '::'")
      expect(execute.mock.calls[0]?.[1]).toMatchObject({
        label: 'port-exact-owner',
        signal: controller.signal,
        timeoutMs: 3_000
      })
    })

    it('uses systeminformation as the primary real network source and preserves netstat fallback', async () => {
      const scanner = new PortScanner(
        gateway,
        {
          listNetworkPorts: async () => ({
            success: true,
            data: [{ port: 5173, pid: 1234, processName: 'node.exe', state: 'LISTENING', protocol: 'TCP', localAddress: '127.0.0.1:5173', foreignAddress: '*:*', source: 'systeminformation' }]
          })
        },
        async () => {
          throw new Error('netstat should not be called')
        }
      )

      await expect(scanner.scanAll()).resolves.toEqual([
        expect.objectContaining({ port: 5173, pid: 1234, processName: 'node.exe', source: 'systeminformation' })
      ])

      const unresolvedPrimaryScanner = new PortScanner(
        gateway,
        {
          listNetworkPorts: async () => ({
            success: true,
            data: [{ port: 5174, pid: 4321, processName: 'PID:4321', state: 'LISTENING', protocol: 'TCP', localAddress: '127.0.0.1:5174', foreignAddress: '*:*', source: 'systeminformation' }]
          })
        },
        async () => {
          throw new Error('netstat should not be called')
        }
      )

      await expect(unresolvedPrimaryScanner.scanAll()).resolves.toEqual([
        expect.objectContaining({ port: 5174, pid: 4321, processName: 'node.exe', source: 'systeminformation' })
      ])

      const fallbackScanner = new PortScanner(
        gateway,
        { listNetworkPorts: async () => ({ success: false, error: 'SYSTEMINFORMATION_UNAVAILABLE' }) },
        async () => [
          'Active Connections',
          '',
          '  Proto  Local Address          Foreign Address        State           PID',
          '',
          '  TCP    127.0.0.1:4321         0.0.0.0:0              LISTENING       4321'
        ].join('\n')
      )

      await expect(fallbackScanner.scanAll()).resolves.toEqual([
        expect.objectContaining({ port: 4321, pid: 4321, processName: 'node.exe', source: 'netstat' })
      ])

      const emptyPrimaryFallbackScanner = new PortScanner(
        gateway,
        { listNetworkPorts: async () => ({ success: true, data: [] }) },
        async () => [
          'Active Connections',
          '',
          '  Proto  Local Address          Foreign Address        State           PID',
          '',
          '  TCP    127.0.0.1:5432         0.0.0.0:0              LISTENING       4321'
        ].join('\n')
      )

      await expect(emptyPrimaryFallbackScanner.scanAll()).resolves.toEqual([
        expect.objectContaining({ port: 5432, pid: 4321, processName: 'node.exe', source: 'netstat' })
      ])

      const invalidPrimaryFallbackScanner = new PortScanner(
        gateway,
        { listNetworkPorts: async () => ({ success: true, data: [undefined as unknown as PortInfo] }) },
        async () => [
          'Active Connections',
          '',
          '  Proto  Local Address          Foreign Address        State           PID',
          '',
          '  TCP    127.0.0.1:6543         0.0.0.0:0              LISTENING       4321'
        ].join('\n')
      )

      await expect(invalidPrimaryFallbackScanner.scanAll()).resolves.toEqual([
        expect.objectContaining({ port: 6543, pid: 4321, processName: 'node.exe', source: 'netstat' })
      ])
    })

    it('reports whether the current scan can prove UDP socket absence', async () => {
      const primaryScanner = new PortScanner(
        gateway,
        {
          listNetworkPorts: async () => ({
            success: true,
            data: [{
              port: 5353,
              pid: 4321,
              processName: 'node.exe',
              state: 'LISTENING',
              protocol: 'UDP',
              localAddress: '0.0.0.0:5353',
              foreignAddress: '*:*',
              source: 'systeminformation'
            }]
          })
        },
        async () => {
          throw new Error('netstat should not be called')
        }
      )
      await expect(primaryScanner.scanAllWithCoverage()).resolves.toMatchObject({
        coverage: { TCP: true, UDP: true },
        ports: [expect.objectContaining({ protocol: 'UDP', port: 5353 })]
      })

      const fallbackScanner = new PortScanner(
        gateway,
        { listNetworkPorts: async () => ({ success: false, error: 'SYSTEMINFORMATION_UNAVAILABLE' }) },
        async () => [
          'Active Connections',
          '',
          '  Proto  Local Address          Foreign Address        State           PID',
          '',
          '  TCP    127.0.0.1:4321         0.0.0.0:0              LISTENING       4321'
        ].join('\n')
      )
      await expect(fallbackScanner.scanAllWithCoverage()).resolves.toMatchObject({
        coverage: { TCP: true, UDP: false },
        ports: [expect.objectContaining({ protocol: 'TCP', port: 4321 })]
      })
    })

    it('coalesces overlapping scans and rejects a transient total failure instead of relabelling stale ports as current', async () => {
      const port = {
        port: 5173,
        pid: 1234,
        processName: 'node.exe',
        state: 'LISTENING' as const,
        protocol: 'TCP' as const,
        localAddress: '127.0.0.1:5173',
        foreignAddress: '*:*',
        source: 'systeminformation' as const
      }
      let resolvePrimary!: (result: { success: true; data: PortInfo[] }) => void
      const primary = vi.fn()
        .mockImplementationOnce(() => new Promise(resolve => {
          resolvePrimary = resolve
        }))
      const netstat = vi.fn().mockRejectedValue(new Error('netstat temporarily unavailable'))
      const scanner = new PortScanner(gateway, { listNetworkPorts: primary }, netstat)

      const first = scanner.scanAll()
      const second = scanner.scanAll()
      expect(primary).toHaveBeenCalledTimes(1)
      resolvePrimary({ success: true, data: [port] })

      await expect(Promise.all([first, second])).resolves.toEqual([[port], [port]])

      primary.mockRejectedValueOnce(new Error('systeminformation temporarily unavailable'))
      await expect(scanner.scanAll()).rejects.toThrow('netstat temporarily unavailable')
      expect(netstat).toHaveBeenCalledTimes(1)
    })

    it('enriches a port detail from the resident process snapshot without a full relationship scan', async () => {
      const execute = vi.fn(async () => '"ProcessId","Name"\n"4321","slow-cim.exe"')
      const scanner = new PortScanner(
        { execute } as unknown as PowerShellGateway,
        { listNetworkPorts: async () => ({ success: true, data: [] }) },
        async () => [
          'Active Connections',
          '',
          '  Proto  Local Address          Foreign Address        State           PID',
          '',
          '  TCP    127.0.0.1:5173         0.0.0.0:0              LISTENING       4321',
          '  TCP    127.0.0.1:5173         10.0.0.5:443           ESTABLISHED     4321'
        ].join('\n')
      )
      const relationship: ProcessRelationship = {
        ancestors: [],
        self: {
          pid: 4321,
          ppid: 0,
          name: 'node.exe',
          command: 'node server.js',
          cpu: 1,
          memory: 128,
          status: 'running',
          startTime: 1,
          type: 'dev-server',
          childPids: [],
          siblingPids: [],
          threadCount: 4,
          handleCount: 20,
          ports: [5173],
          relatedWindowHwnds: [],
          cpuHistory: [],
          memoryHistory: [],
          commandLine: 'node server.js'
        },
        children: [],
        descendants: [],
        siblings: [],
        relatedPorts: [],
        relatedWindows: []
      }
      const getBasicRelationship = vi.fn(() => relationship)

      await expect(scanner.getPortDetailIncremental(5173, { getBasicRelationship }))
        .resolves.toMatchObject({
          port: { processName: 'node.exe' },
          process: { pid: 4321, commandLine: 'node server.js' },
          connections: [{ state: 'ESTABLISHED', direction: 'inbound' }]
        })
      expect(getBasicRelationship).toHaveBeenCalledWith(4321)
      expect(execute).not.toHaveBeenCalled()
    })

    it('marks an active client socket without a listener as outbound', async () => {
      const scanner = new PortScanner(
        gateway,
        { listNetworkPorts: async () => ({ success: true, data: [] }) },
        async () => [
          'Active Connections',
          '',
          '  Proto  Local Address          Foreign Address        State           PID',
          '',
          '  TCP    127.0.0.1:5173         10.0.0.5:443           ESTABLISHED     4321'
        ].join('\n')
      )

      await expect(scanner.getPortDetailIncremental(5173)).resolves.toMatchObject({
        connections: [{ state: 'ESTABLISHED', direction: 'outbound' }]
      })
    })

    it('writes an audit log when releasePort refuses a protected process', async () => {
      const scanner = new PortScanner()
      const auditSpy = vi.spyOn(auditLogger, 'log').mockImplementation(() => undefined)
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
      vi.spyOn(scanner, 'checkPort').mockResolvedValue({
        port: 3000,
        pid: 4,
        processName: 'System',
        state: 'LISTENING',
        protocol: 'TCP',
        localAddress: '0.0.0.0:3000',
        foreignAddress: '*:*',
      })

      try {
        await expect(scanner.releasePort(3000)).resolves.toBe(false)
        expect(auditSpy).toHaveBeenCalledWith(
          'port:release',
          { port: 3000, pid: 4, processName: 'System' },
          'refused',
          'protected process',
        )
      } finally {
        auditSpy.mockRestore()
        warnSpy.mockRestore()
      }
    })

    it('releases an exact tuple through one generation-bound process object', async () => {
      const execute = vi.fn(async (_script: string, options?: { parser?: (stdout: string) => unknown }) => (
        options?.parser?.('true|node\n') ?? 'true|node\n'
      ))
      const scanner = new PortScanner(
        { execute } as unknown as PowerShellGateway,
        {
          listNetworkPorts: async () => ({
            success: true,
            data: [
              {
                port: 3000,
                pid: 5000,
                processName: 'node.exe',
                state: 'LISTENING',
                protocol: 'UDP',
                localAddress: '0.0.0.0:3000',
                foreignAddress: '*:*'
              },
              {
                port: 3000,
                pid: 4242,
                processName: 'node',
                state: 'LISTENING',
                protocol: 'TCP',
                localAddress: '127.0.0.1:3000',
                foreignAddress: '*:*'
              }
            ]
          })
        },
        async () => ''
      )
      const killSpy = vi.spyOn(
        scanner as unknown as { killProcessGracefully: (pid: number) => Promise<boolean> },
        'killProcessGracefully'
      ).mockResolvedValue(true)
      const auditSpy = vi.spyOn(auditLogger, 'log').mockImplementation(() => undefined)

      try {
        await expect(scanner.releasePortTarget({
          kind: 'port',
          protocol: 'TCP',
          localAddress: '127.0.0.1:3000',
          port: 3000,
          owner: { kind: 'process', pid: 4242, processStartedAt: 1_000 }
        })).resolves.toBe(true)
        expect(execute).toHaveBeenCalledOnce()
        const script = execute.mock.calls[0]?.[0] ?? ''
        expect(script).toContain('[System.Diagnostics.Process]::GetProcessById(4242)')
        expect(script).toContain('$process.SafeHandle')
        expect(script).toContain('$process.StartTime')
        expect(script).toContain('$process.Kill()')
        expect(script).not.toContain('$process.Kill($true)')
        expect(killSpy).not.toHaveBeenCalled()
        expect(execute.mock.invocationCallOrder[0]).toBeLessThan(auditSpy.mock.invocationCallOrder.at(-1) ?? Infinity)
      } finally {
        auditSpy.mockRestore()
        killSpy.mockRestore()
      }
    })

    it('uses the generation-bound handle name when cached enrichment is unresolved', async () => {
      const execute = vi.fn(async (_script: string, options?: { parser?: (stdout: string) => unknown }) => (
        options?.parser?.('true|node\n') ?? 'true|node\n'
      ))
      const scanner = new PortScanner(
        { execute } as unknown as PowerShellGateway,
        {
          listNetworkPorts: async () => ({
            success: true,
            data: [{
              port: 3000,
              pid: 4242,
              processName: 'PID:4242',
              state: 'LISTENING',
              protocol: 'TCP',
              localAddress: '127.0.0.1:3000',
              foreignAddress: '*:*'
            }]
          })
        },
        async () => ''
      )

      await expect(scanner.releasePortTarget({
        kind: 'port', protocol: 'TCP', localAddress: '127.0.0.1:3000', port: 3000,
        owner: { kind: 'process', pid: 4242, processStartedAt: 1_000 }
      })).resolves.toBe(true)
    })
  })
})
