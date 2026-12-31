import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest'
import type { CodingTool } from '@shared/types'
import type { PowerShellGateway } from './runtime/PowerShellGateway'

// vi.hoisted ensures this runs before vi.mock factories (which are hoisted)
const { mockExecFileAsync } = vi.hoisted(() => {
  const mockExecFileAsync = vi.fn<(cmd: string, args: string[], opts: object) => Promise<{ stdout: string }>>()
  return { mockExecFileAsync }
})

// eslint-disable-next-line @typescript-eslint/no-explicit-any
vi.mock('child_process', async (importOriginal: () => Promise<any>) => {
  const mod = await importOriginal()
  return { ...mod, default: mod, execFile: vi.fn() }
})

// eslint-disable-next-line @typescript-eslint/no-explicit-any
vi.mock('util', async (importOriginal: () => Promise<any>) => {
  const mod = await importOriginal()
  const mockPromisify = (): unknown => mockExecFileAsync
  return {
    ...mod,
    default: { ...mod, promisify: mockPromisify },
    promisify: mockPromisify
  }
})

import { ToolMonitor } from './ToolMonitor'

function createTools(): CodingTool[] {
  return [
    {
      id: 'codex',
      name: 'codex',
      displayName: 'Codex CLI',
      processName: 'codex',
      completionPatterns: ['Done'],
      status: 'idle'
    },
    {
      id: 'claude-code',
      name: 'claude-code',
      displayName: 'Claude Code',
      processName: 'claude',
      completionPatterns: ['Complete'],
      status: 'idle'
    }
  ]
}

describe('ToolMonitor', () => {
  let monitor: ToolMonitor
  let mockPowerShellGateway: PowerShellGateway

  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    mockPowerShellGateway = {
      execute: vi.fn().mockResolvedValue(''),
      getStats: vi.fn(),
      shutdown: vi.fn()
    } as unknown as PowerShellGateway
    monitor = new ToolMonitor(mockPowerShellGateway)
  })

  afterEach(() => {
    monitor.stop()
    vi.useRealTimers()
  })

  describe('start/stop', () => {
    it('should initialize tools and begin checking', () => {
      const tools = createTools()
      const onCompletion = vi.fn()

      // Mock: no processes found
      mockExecFileAsync.mockResolvedValue({ stdout: 'INFO: No tasks are running' })

      monitor.start(tools, 3000, onCompletion)

      const statuses = monitor.getAllToolStatus()
      expect(statuses.length).toBe(2)
      expect(statuses[0].id).toBe('codex')
      expect(statuses[1].id).toBe('claude-code')
    })

    it('should stop polling when stop() is called', async () => {
      const tools = createTools()
      mockExecFileAsync.mockResolvedValue({ stdout: 'INFO: No tasks are running' })

      monitor.start(tools, 1000, vi.fn())

      // Let initial check finish
      await vi.advanceTimersByTimeAsync(100)

      monitor.stop()

      // Record call count after stop
      const callCountAfterStop = mockExecFileAsync.mock.calls.length

      // Advance time - no more calls should happen
      await vi.advanceTimersByTimeAsync(5000)

      // No additional calls after stop
      expect(mockExecFileAsync.mock.calls.length).toBe(callCountAfterStop)
    })
  })

  describe('getToolStatus', () => {
    it('should return tool by ID', () => {
      const tools = createTools()
      mockExecFileAsync.mockResolvedValue({ stdout: 'INFO: No tasks are running' })

      monitor.start(tools, 3000, vi.fn())

      const tool = monitor.getToolStatus('codex')
      expect(tool).toBeDefined()
      expect(tool?.displayName).toBe('Codex CLI')
    })

    it('should return undefined for unknown tool ID', () => {
      const tools = createTools()
      mockExecFileAsync.mockResolvedValue({ stdout: '' })

      monitor.start(tools, 3000, vi.fn())

      const tool = monitor.getToolStatus('nonexistent')
      expect(tool).toBeUndefined()
    })
  })

  describe('getAllToolStatus', () => {
    it('should return a copy of all tools', () => {
      const tools = createTools()
      mockExecFileAsync.mockResolvedValue({ stdout: '' })

      monitor.start(tools, 3000, vi.fn())

      const statuses = monitor.getAllToolStatus()
      expect(statuses.length).toBe(2)
      // Should be a copy
      expect(statuses).not.toBe(tools)
    })
  })

  describe('getCurrentInterval', () => {
    it('should return base interval initially', () => {
      const tools = createTools()
      mockExecFileAsync.mockResolvedValue({ stdout: '' })

      monitor.start(tools, 3000, vi.fn())

      // After initial check with no active tools, interval may adjust
      // but should be around the base
      const interval = monitor.getCurrentInterval()
      expect(interval).toBeGreaterThanOrEqual(1000)
      expect(interval).toBeLessThanOrEqual(5000)
    })
  })

  describe('tool status transitions', () => {
    it('should set tool to idle when process is not found', async () => {
      const tools = createTools()
      mockExecFileAsync.mockResolvedValue({ stdout: 'INFO: No tasks are running' })

      monitor.start(tools, 3000, vi.fn())

      // Let the initial check complete
      await vi.advanceTimersByTimeAsync(100)

      const status = monitor.getToolStatus('codex')
      expect(status?.status).toBe('idle')
    })

    it('recognizes the versioned Codex native executable without a CIM command-line query', async () => {
      const tools = createTools()
      mockExecFileAsync.mockResolvedValue({
        stdout: '"codex-native-resume-state-db-only-0.145.0.exe","1234","Console","1","10,000 K"\n'
      })

      monitor.start(tools, 3000, vi.fn())
      await vi.advanceTimersByTimeAsync(100)

      expect(monitor.getToolStatus('codex')?.status).toBe('running')
      expect(mockPowerShellGateway.execute).not.toHaveBeenCalled()
    })

    it('reuses the shared scanner inventory without launching tasklist or PowerShell', async () => {
      monitor.setProcessSnapshotProvider(() => [{
        name: 'codex-native-resume-state-db-only-0.145.0.exe',
        command: 'C:\\Users\\HP\\.codex\\tools\\codex-native-resume-state-db-only-0.145.0.exe'
      }])

      monitor.start(createTools(), 3000, vi.fn())
      await vi.advanceTimersByTimeAsync(100)

      expect(monitor.getToolStatus('codex')?.status).toBe('running')
      expect(mockExecFileAsync).not.toHaveBeenCalled()
      expect(mockPowerShellGateway.execute).not.toHaveBeenCalled()
    })

    it('does not synthesize completion for a Gemini session that predates DevHub', async () => {
      const tools: CodingTool[] = [{
        id: 'gemini-cli',
        name: 'gemini-cli',
        displayName: 'Gemini CLI',
        processName: 'gemini',
        completionPatterns: ['Done'],
        status: 'idle'
      }]
      const onCompletion = vi.fn()
      let snapshot: Array<{ name: string; command: string }> | null = null

      monitor.setProcessSnapshotProvider(() => snapshot ?? null)
      monitor.start(tools, 1000, onCompletion)
      await vi.advanceTimersByTimeAsync(100)

      snapshot = [{ name: 'gemini.exe', command: 'gemini' }]
      await vi.advanceTimersByTimeAsync(1100)
      expect(monitor.getToolStatus('gemini-cli')?.status).toBe('running')

      await vi.advanceTimersByTimeAsync(1100)

      snapshot = []
      await vi.advanceTimersByTimeAsync(1100)
      expect(monitor.getToolStatus('gemini-cli')?.status).toBe('idle')
      expect(onCompletion).not.toHaveBeenCalled()
    })

    it('does not arm a startup Gemini process from consecutive OS fallback samples', async () => {
      const tools: CodingTool[] = [{
        id: 'gemini-cli',
        name: 'gemini-cli',
        displayName: 'Gemini CLI',
        processName: 'gemini',
        completionPatterns: ['Done'],
        status: 'idle'
      }]
      const onCompletion = vi.fn()
      mockExecFileAsync.mockResolvedValue({
        stdout: '"gemini.exe","1234","Console","1","10,000 K"\n'
      })

      monitor.start(tools, 1000, onCompletion)
      await vi.advanceTimersByTimeAsync(100)
      expect(monitor.getToolStatus('gemini-cli')?.status).toBe('running')

      await vi.advanceTimersByTimeAsync(1100)
      mockExecFileAsync.mockResolvedValue({ stdout: '' })
      await vi.advanceTimersByTimeAsync(1100)

      expect(monitor.getToolStatus('gemini-cli')?.status).toBe('idle')
      expect(onCompletion).not.toHaveBeenCalled()
    })

    it('does not report a one-snapshot startup Gemini process as completed', async () => {
      const tools: CodingTool[] = [{
        id: 'gemini-cli',
        name: 'gemini-cli',
        displayName: 'Gemini CLI',
        processName: 'gemini',
        completionPatterns: ['Done'],
        status: 'idle'
      }]
      const onCompletion = vi.fn()
      let snapshot: Array<{ name: string; command: string }> | null = null

      monitor.setProcessSnapshotProvider(() => snapshot ?? null)
      monitor.start(tools, 1000, onCompletion)
      await vi.advanceTimersByTimeAsync(100)

      snapshot = [{ name: 'gemini.exe', command: 'gemini' }]
      await vi.advanceTimersByTimeAsync(1100)
      snapshot = []
      await vi.advanceTimersByTimeAsync(1100)

      expect(monitor.getToolStatus('gemini-cli')?.status).toBe('idle')
      expect(onCompletion).not.toHaveBeenCalled()
    })

    it('ignores DevHub version probes while preserving later real Gemini completion', async () => {
      const tools: CodingTool[] = [{
        id: 'gemini-cli',
        name: 'gemini-cli',
        displayName: 'Gemini CLI',
        processName: 'gemini',
        completionPatterns: ['Done'],
        status: 'idle'
      }]
      const onCompletion = vi.fn()
      let snapshot: Array<{ name: string; command: string }> = []
      const runCheck = () => (
        monitor as unknown as { checkTools(): Promise<void> }
      ).checkTools()

      monitor.setProcessSnapshotProvider(() => snapshot)
      monitor.start(tools, 1000, onCompletion)
      await vi.advanceTimersByTimeAsync(100)

      snapshot = [{ name: 'gemini.exe', command: 'gemini.exe --version' }]
      await runCheck()
      snapshot = []
      await runCheck()
      expect(monitor.getToolStatus('gemini-cli')?.status).toBe('idle')
      expect(onCompletion).not.toHaveBeenCalled()

      snapshot = [{ name: 'gemini.exe', command: 'gemini.exe' }]
      await runCheck()
      snapshot = []
      await runCheck()
      expect(monitor.getToolStatus('gemini-cli')?.status).toBe('completed')
      expect(onCompletion).toHaveBeenCalledTimes(1)
    })
  })

  describe('unknown tool detection', () => {
    it('should skip unknown tools without error', async () => {
      const tools: CodingTool[] = [
        {
          id: 'unknown-tool',
          name: 'other',
          displayName: 'Unknown',
          processName: 'unknown',
          completionPatterns: [],
          status: 'idle'
        }
      ]

      mockExecFileAsync.mockResolvedValue({ stdout: '' })

      monitor.start(tools, 3000, vi.fn())
      await vi.advanceTimersByTimeAsync(100)

      // Should not crash
      const status = monitor.getToolStatus('unknown-tool')
      expect(status?.status).toBe('idle')
    })
  })

  describe('process list failure handling', () => {
    it('keeps polling when both the shared snapshot and OS fallback fail', async () => {
      const provider = vi.fn().mockRejectedValue(new Error('shared inventory failed'))
      monitor.setProcessSnapshotProvider(provider)
      mockExecFileAsync.mockRejectedValue(new Error('tasklist failed'))
      vi.mocked(mockPowerShellGateway.execute).mockRejectedValue(new Error('Get-Process failed'))

      monitor.start(createTools(), 1000, vi.fn())
      await vi.advanceTimersByTimeAsync(100)
      expect(provider).toHaveBeenCalledTimes(1)

      await vi.advanceTimersByTimeAsync(1100)
      expect(provider).toHaveBeenCalledTimes(2)
    })

    it('should reset previousStatus when getAllProcessNames fails to prevent stale notifications', async () => {
      const tools = createTools()
      const onCompletion = vi.fn()

      // Call sequence:
      // 1. codex is running
      // 2. process list fails
      // 3. recovery - codex is not running
      mockExecFileAsync
        .mockResolvedValueOnce({ stdout: '"codex.exe","1234","Console","1","10,000 K"\n' })
        .mockRejectedValueOnce(new Error('Access denied'))
        .mockResolvedValue({ stdout: '' })
      vi.mocked(mockPowerShellGateway.execute)
        .mockRejectedValueOnce(new Error('Get-Process failed'))
        .mockResolvedValue('')

      monitor.start(tools, 1000, onCompletion)

      // Let initial check complete (codex detected as running)
      await vi.advanceTimersByTimeAsync(100)

      // Second check fails
      await vi.advanceTimersByTimeAsync(1100)

      // Third check succeeds - codex not running
      await vi.advanceTimersByTimeAsync(5100)

      // Should NOT trigger completion because previousStatus was reset on failure
      expect(onCompletion).not.toHaveBeenCalled()
    })

    it('bounds tasklist and uses Get-Process during a monotonic retry cooldown', async () => {
      const tools: CodingTool[] = [
        {
          id: 'cursor',
          name: 'cursor',
          displayName: 'Cursor',
          processName: 'cursor',
          completionPatterns: [],
          status: 'idle'
        }
      ]
      let mono = 0
      const fallbackMonitor = new ToolMonitor(mockPowerShellGateway, () => mono)
      const executeMock = vi.mocked(mockPowerShellGateway.execute)

      mockExecFileAsync.mockRejectedValue(new Error('tasklist ETIMEDOUT'))
      executeMock.mockResolvedValue('cursor\r\n')

      try {
        fallbackMonitor.start(tools, 1000, vi.fn())
        await vi.advanceTimersByTimeAsync(100)

        expect(fallbackMonitor.getToolStatus('cursor')?.status).toBe('running')
        expect(mockExecFileAsync).toHaveBeenCalledWith(
          'tasklist',
          ['/FO', 'CSV', '/NH'],
          expect.objectContaining({ windowsHide: true, timeout: 5000 })
        )
        expect(executeMock).toHaveBeenCalledTimes(1)
        expect(executeMock.mock.calls[0][0]).toContain('Get-Process')
        expect(executeMock.mock.calls[0][1]).toMatchObject({
          label: 'tool-monitor:process-names-fallback',
          timeoutMs: 5000,
          windowsHide: true
        })

        mono = 1000
        await vi.advanceTimersByTimeAsync(1100)
        expect(mockExecFileAsync).toHaveBeenCalledTimes(1)
        expect(executeMock).toHaveBeenCalledTimes(2)

        mono = 61_001
        await vi.advanceTimersByTimeAsync(1100)
        expect(mockExecFileAsync).toHaveBeenCalledTimes(2)
        expect(executeMock).toHaveBeenCalledTimes(3)
      } finally {
        fallbackMonitor.stop()
      }
    })

    it('preserves interpreter-only startup state when CIM fails without synthesizing completion', async () => {
      const tools: CodingTool[] = [
        {
          id: 'continue-dev',
          name: 'continue-dev',
          displayName: 'Continue',
          processName: 'node',
          completionPatterns: [],
          status: 'idle'
        }
      ]
      const onCompletion = vi.fn()
      let mono = 0
      const interpreterMonitor = new ToolMonitor(mockPowerShellGateway, () => mono)
      const executeMock = vi.mocked(mockPowerShellGateway.execute)

      mockExecFileAsync.mockResolvedValue({
        stdout: '"node.exe","1234","Console","1","10,000 K"\n'
      })
      executeMock
        .mockResolvedValueOnce('node C:\\tools\\@continue\\extension\n')
        .mockRejectedValueOnce(new Error('CIM unavailable'))
        .mockResolvedValue('')

      try {
        interpreterMonitor.start(tools, 1000, onCompletion)
        await vi.advanceTimersByTimeAsync(100)

        expect(interpreterMonitor.getToolStatus('continue-dev')?.status).toBe('running')
        expect(executeMock.mock.calls[0][0]).toContain(
          "-Filter \"Name = 'node.exe' OR Name = 'python.exe' OR Name = 'python3.exe'\""
        )
        expect(executeMock.mock.calls[0][0]).toContain('-OperationTimeoutSec 3')
        expect(executeMock.mock.calls[0][0]).not.toContain('Where-Object')

        mono = 1000
        await vi.advanceTimersByTimeAsync(1100)
        expect(interpreterMonitor.getToolStatus('continue-dev')?.status).toBe('running')
        expect(onCompletion).not.toHaveBeenCalled()
        expect(executeMock).toHaveBeenCalledTimes(2)

        mono = 2000
        await vi.advanceTimersByTimeAsync(1100)
        expect(interpreterMonitor.getToolStatus('continue-dev')?.status).toBe('running')
        expect(onCompletion).not.toHaveBeenCalled()
        expect(executeMock).toHaveBeenCalledTimes(2)

        mono = 61_001
        await vi.advanceTimersByTimeAsync(1100)
        expect(interpreterMonitor.getToolStatus('continue-dev')?.status).toBe('idle')
        expect(onCompletion).not.toHaveBeenCalled()
        expect(executeMock).toHaveBeenCalledTimes(3)
      } finally {
        interpreterMonitor.stop()
      }
    })
  })

  describe('notification deduplication', () => {
    it('should not send duplicate notifications within the dedup window', async () => {
      const tools = createTools()
      const onCompletion = vi.fn()

      // Baseline idle -> running -> stopped (fires) -> running -> stopped (deduped).
      mockExecFileAsync
        .mockResolvedValueOnce({ stdout: '' })
        .mockResolvedValueOnce({ stdout: '"codex.exe","1234","Console","1","10,000 K"\n' })
        .mockResolvedValueOnce({ stdout: '"codex.exe","1234","Console","1","10,000 K"\n' })
        .mockResolvedValueOnce({ stdout: '' })
        .mockResolvedValueOnce({ stdout: '"codex.exe","1234","Console","1","10,000 K"\n' })
        .mockResolvedValue({ stdout: '' })

      monitor.start(tools, 1000, onCompletion)

      // First reliable check establishes the idle baseline.
      await vi.advanceTimersByTimeAsync(100)

      // Second and third checks observe a post-baseline run.
      await vi.advanceTimersByTimeAsync(1100)
      await vi.advanceTimersByTimeAsync(1100)

      // Fourth check - stopped, should trigger notification.
      await vi.advanceTimersByTimeAsync(1100)
      expect(onCompletion).toHaveBeenCalledTimes(1)

      // Fifth check - running again.
      await vi.advanceTimersByTimeAsync(1100)

      // Sixth check - stopped again within 30s window, should be deduped.
      await vi.advanceTimersByTimeAsync(1100)
      expect(onCompletion).toHaveBeenCalledTimes(1)
    })

    // source: finding #16 (MONOTONIC-CLOCK) — dedup window is a cooldown measured on the injected
    // monotonic clock, not Date.now(); a wall-clock jump backward must NOT suppress notifications.
    it('measures the dedup cooldown on the monotonic clock (not Date.now)', async () => {
      const tools = createTools()
      const onCompletion = vi.fn()
      let mono = 1_000_000
      const monoMonitor = new ToolMonitor(mockPowerShellGateway, () => mono)

      // idle baseline -> running -> stopped (fires) -> running -> stopped (deduped) ...
      mockExecFileAsync
        .mockResolvedValueOnce({ stdout: '' })
        .mockResolvedValueOnce({ stdout: '"codex.exe","1234","Console","1","10,000 K"\n' })
        .mockResolvedValueOnce({ stdout: '' })
        .mockResolvedValueOnce({ stdout: '"codex.exe","1234","Console","1","10,000 K"\n' })
        .mockResolvedValue({ stdout: '' })

      try {
        monoMonitor.start(tools, 1000, onCompletion)
        await vi.advanceTimersByTimeAsync(100) // idle baseline
        await vi.advanceTimersByTimeAsync(1100) // running
        await vi.advanceTimersByTimeAsync(1100) // stopped -> notify #1
        expect(onCompletion).toHaveBeenCalledTimes(1)

        // monotonic barely advances + wall clock jumps far BACKWARD: still inside the dedup window,
        // so the second stop is deduped (Date.now logic would have gone negative and also deduped,
        // but here we prove the decision is driven by the injected monotonic clock).
        mono += 5_000
        await vi.advanceTimersByTimeAsync(1100) // running again
        await vi.advanceTimersByTimeAsync(1100) // stopped again, <30s monotonic -> deduped
        expect(onCompletion).toHaveBeenCalledTimes(1)

        // advance monotonic PAST the 30s dedup window -> the next stop fires again.
        mono += 31_000
        mockExecFileAsync
          .mockResolvedValueOnce({ stdout: '"codex.exe","1234","Console","1","10,000 K"\n' })
          .mockResolvedValue({ stdout: '' })
        await vi.advanceTimersByTimeAsync(1100) // running
        await vi.advanceTimersByTimeAsync(1100) // stopped -> notify #2
        expect(onCompletion).toHaveBeenCalledTimes(2)
      } finally {
        monoMonitor.stop()
      }
    })
  })

  describe('stop prevents callbacks', () => {
    it('should not fire completion callbacks after stop() is called', async () => {
      const tools = createTools()
      const onCompletion = vi.fn()

      // First check: codex is running; subsequent: codex not running
      mockExecFileAsync
        .mockResolvedValueOnce({ stdout: '"codex.exe","1234","Console","1","10,000 K"\n' })
        .mockResolvedValue({ stdout: '' })

      monitor.start(tools, 1000, onCompletion)

      // Let initial check complete (codex detected as running)
      await vi.advanceTimersByTimeAsync(100)

      // Stop the monitor
      monitor.stop()

      // Even if time advances, no completion should fire
      await vi.advanceTimersByTimeAsync(5000)
      expect(onCompletion).not.toHaveBeenCalled()
    })
  })
})
