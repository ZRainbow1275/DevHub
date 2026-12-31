/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest'
import { AITaskTracker, type ConsoleReadResultLike } from './AITaskTracker'
import { SystemProcessScanner } from './SystemProcessScanner'
import { AITask, AICompletionOracleEvent } from '@shared/types-extended'
import { CLIOutputParser } from './cli-parser'
import { contentIndicatesProgress } from './detection/ContentSignal'
import { calculateVariance } from './detection/CompletionStateMachine'
import { homedir } from 'node:os'

function windowsTerminalProcess(pid: number, startTime: number) {
  return {
    pid,
    ppid: 0,
    name: 'WindowsTerminal.exe',
    command: 'WindowsTerminal.exe',
    cpu: 0,
    memory: 128,
    startTime,
    status: 'running' as const,
    type: 'other' as const
  }
}

describe('AITaskTracker', () => {
  let tracker: AITaskTracker
  let mockProcessScanner: SystemProcessScanner

  beforeEach(() => {
    vi.clearAllMocks()
    mockProcessScanner = {
      getAll: vi.fn().mockResolvedValue([])
    } as unknown as SystemProcessScanner
    tracker = new AITaskTracker(mockProcessScanner)
  })

  afterEach(() => {
    tracker.stopTracking()
    vi.restoreAllMocks()
  })

  describe('constructor', () => {
    it('should initialize with empty tasks and history', () => {
      expect(tracker.getActiveTasks()).toEqual([])
      expect(tracker.getHistory()).toEqual([])
    })
  })

  it('keeps distinct completion generations and does not replace an existing history row on restore', () => {
    const prior = {
      id: 'same-task', toolType: 'codex' as const, status: 'completed' as const,
      notificationEventId: 'e34b7783-99c8-4193-b84b-ea81bf05197b',
      startTime: 10, endTime: 20, duration: 10, taskAlias: 'original alias'
    }
    const newer = {
      ...prior, notificationEventId: 'b07ae4b5-b22e-4b41-8898-3d8a535233cb',
      startTime: 30, endTime: 40
    }
    tracker.restoreNotificationCompletion(prior)
    tracker.restoreNotificationCompletion(newer)
    tracker.restoreNotificationCompletion({ ...prior, taskAlias: undefined })
    expect(tracker.getHistory()).toEqual([newer, prior])
    expect(tracker.getTaskById(prior.id)).toBeUndefined()
  })

  describe('setConfig', () => {
    it('should update configuration partially', () => {
      tracker.setConfig({ idleThresholdMs: 10000 })

      const config = (tracker as any).config
      expect(config.idleThresholdMs).toBe(10000)
      expect(config.completionThreshold).toBe(0.80)
    })

    it('should update multiple config values', () => {
      tracker.setConfig({
        completionThreshold: 0.8,
        cpuIdleWeight: 0.3
      })

      const config = (tracker as any).config
      expect(config.completionThreshold).toBe(0.8)
      expect(config.cpuIdleWeight).toBe(0.3)
    })
  })

  describe('startTracking / stopTracking', () => {
    it('should start and stop tracking', () => {
      expect((tracker as any).refreshTimer).toBeNull()

      tracker.startTracking()
      expect((tracker as any).refreshTimer).not.toBeNull()

      tracker.stopTracking()
      expect((tracker as any).refreshTimer).toBeNull()
    })

    it('should not create multiple timers on repeated starts', () => {
      tracker.startTracking()
      const firstTimer = (tracker as any).refreshTimer

      tracker.startTracking()
      const secondTimer = (tracker as any).refreshTimer

      expect(firstTimer).toBe(secondTimer)
    })
  })

  describe('scanForAITasks', () => {
    it('coalesces concurrent canonical scans before either can create a duplicate task', async () => {
      const now = Date.now()
      let releaseConfirmation!: (confirmed: boolean) => void
      const confirmation = new Promise<boolean>(resolve => {
        releaseConfirmation = resolve
      })
      const confirmsWindowLevel = vi
        .spyOn(tracker as any, 'confirmsWindowLevel')
        .mockReturnValue(confirmation)
      const processes = [{
        pid: 5601,
        ppid: 0,
        name: 'codex-native-resume-state-db-only-0.145.0.exe',
        command: 'codex-native-resume-state-db-only-0.145.0.exe',
        cpu: 1,
        memory: 64,
        startTime: now,
        status: 'running' as const,
        type: 'ai-tool' as const,
        workingDir: 'D:/work/single-flight'
      }]
      const windows = [{
        hwnd: 95601,
        pid: 5601,
        title: 'single-flight',
        processName: 'codex.exe',
        className: 'ConsoleWindowClass',
        rect: { x: 0, y: 0, width: 900, height: 600 },
        isVisible: true,
        isMinimized: false,
        isSystemWindow: false
      }]

      const first = tracker.scanForAITasks(processes, windows)
      await vi.waitFor(() => expect(confirmsWindowLevel).toHaveBeenCalledTimes(1))
      const second = tracker.scanForAITasks(processes, windows)
      releaseConfirmation(true)

      const [firstResult, secondResult] = await Promise.all([first, second])
      expect(firstResult).toHaveLength(1)
      expect(secondResult).toEqual(firstResult)
      expect(tracker.getAllTasks()).toHaveLength(1)
      expect(confirmsWindowLevel).toHaveBeenCalledTimes(1)
    })

    it('should ignore non-AI tool processes', async () => {
      const mockProcesses = [{
        pid: 5678,
        name: 'notepad.exe',
        command: 'notepad.exe file.txt',
        cpu: 1,
        memory: 50,
        startTime: Date.now()
      }]

      ;(mockProcessScanner.getAll as ReturnType<typeof vi.fn>).mockResolvedValue(mockProcesses)

      const newTasks = await tracker.scanForAITasks()

      expect(newTasks.length).toBe(0)
      expect(mockProcessScanner.getAll).toHaveBeenCalledWith({ refresh: true })
    })

    it('should return empty array when no processes', async () => {
      ;(mockProcessScanner.getAll as ReturnType<typeof vi.fn>).mockResolvedValue([])

      const newTasks = await tracker.scanForAITasks()

      expect(newTasks).toEqual([])
    })

    it('uses a DevHub-managed terminal PID as the strongest session identity evidence', async () => {
      const now = Date.now()
      const pid = 6100
      const terminalPid = 6101
      const managedSessionId = '11111111-1111-4111-8111-111111111111'
      const cwd = 'D:/work/managed-codex'
      tracker.setSessionHintProvider(() => [{
        source: 'managed-terminal',
        toolType: 'codex',
        managedSessionId,
        pid,
        terminalPid,
        processStartedAt: now - 10_000,
        workingDir: cwd,
        label: 'Managed Codex'
      }])

      const created = await tracker.scanForAITasks([{
        pid,
        ppid: 6000,
        name: 'cmd.exe',
        command: 'cmd.exe',
        cpu: 0,
        memory: 16,
        startTime: now - 10_000,
        status: 'running',
        type: 'other',
        workingDir: cwd
      }, {
        pid: terminalPid,
        ppid: pid,
        name: 'python.exe',
        command: 'python codex_trust.py --cd D:/work/managed-codex',
        cpu: 1,
        memory: 128,
        startTime: now - 10_000,
        status: 'running',
        type: 'ai-tool',
        workingDir: cwd
      }])

      expect(created).toHaveLength(1)
      expect(tracker.getAllTasks()).toHaveLength(1)
      expect(created[0]).toMatchObject({
        pid,
        toolType: 'codex',
        workingDir: cwd,
        identitySource: 'managed-terminal',
        managedSessionId,
        autoName: 'Managed Codex'
      })

      const updated = tracker.ingestCliOutputEvent({
        tool: 'codex',
        stream: 'stdout',
        line: 'Step 1/2 running tests',
        progress: 0.5,
        confidence: 1,
        phase: 'working',
        observedAt: now,
        eventType: 'progress',
        rawSource: 'line',
        instanceId: managedSessionId,
        sessionId: managedSessionId,
        payload: { step: 1, total: 2 }
      })
      expect(updated?.id).toBe(created[0]?.id)
      expect(updated).toMatchObject({
        everActive: true,
        everActiveReason: 'cli-phase',
        monitorState: 'coding'
      })
    })

    it('does not bind a reused PID to a managed terminal hint even inside the former tolerance window', async () => {
      const now = Date.now()
      const pid = 6201
      tracker.setSessionHintProvider(() => [{
        source: 'managed-terminal',
        toolType: 'codex',
        managedSessionId: '22222222-2222-4222-8222-222222222222',
        pid,
        processStartedAt: now - 14_000,
        workingDir: 'D:/work/stale-managed'
      }])

      const created = await tracker.scanForAITasks([{
        pid,
        ppid: 0,
        name: 'codex-native-resume-state-db-only-0.145.0.exe',
        command: 'codex-native-resume-state-db-only-0.145.0.exe',
        cpu: 1,
        memory: 128,
        startTime: now - 10_000,
        status: 'running',
        type: 'ai-tool',
        workingDir: 'D:/work/stale-managed'
      }])

      expect(created).toHaveLength(1)
      expect(created[0]?.pid).toBe(pid)
      expect(created[0]?.identitySource).not.toBe('managed-terminal')
      expect(created[0]?.managedSessionId).toBeUndefined()
    })

    it('does not let a rejected managed hint split one external Codex process tree', async () => {
      const now = Date.now()
      const rootPid = 6250
      const helperPid = 6251
      const nativePid = 6252
      tracker.setSessionHintProvider(() => [{
        source: 'managed-terminal',
        toolType: 'codex',
        managedSessionId: '33333333-3333-4333-8333-333333333333',
        pid: helperPid,
        processStartedAt: now - 30_000,
        workingDir: 'D:/work/external-codex'
      }])

      await tracker.scanForAITasks([
        {
          pid: rootPid,
          ppid: 0,
          name: 'node.exe',
          command: 'node @openai/codex/bin/codex.js',
          cpu: 1,
          memory: 64,
          startTime: now - 10_000,
          status: 'running',
          type: 'ai-tool',
          workingDir: 'D:/work/external-codex'
        },
        {
          pid: helperPid,
          ppid: rootPid,
          name: 'cmd.exe',
          command: 'cmd.exe /d /s /c codex',
          cpu: 0,
          memory: 16,
          startTime: now - 9_000,
          status: 'running',
          type: 'other'
        },
        {
          pid: nativePid,
          ppid: helperPid,
          name: 'codex-native-resume-state-db-only-0.145.0.exe',
          command: 'codex-native-resume-state-db-only-0.145.0.exe',
          cpu: 1,
          memory: 96,
          startTime: now - 8_000,
          status: 'running',
          type: 'ai-tool'
        }
      ], [{
        hwnd: 62500,
        pid: rootPid,
        title: 'Codex',
        processName: 'WindowsTerminal.exe',
        className: 'CASCADIA_HOSTING_WINDOW_CLASS',
        rect: { x: 0, y: 0, width: 1200, height: 800 },
        isVisible: true,
        isMinimized: false,
        isSystemWindow: false
      }])

      expect(tracker.getAllTasks()).toHaveLength(1)
      expect(tracker.getAllTasks()[0]).toMatchObject({
        pid: rootPid,
        toolType: 'codex'
      })
      expect(tracker.getAllTasks()[0]?.identitySource).not.toBe('managed-terminal')
      expect(tracker.getAllTasks()[0]?.managedSessionId).toBeUndefined()
    })

    it('keeps a nested DevHub-managed Codex session separate from its ancestor Codex host', async () => {
      const now = Date.now()
      const managedPid = 6300
      tracker.setSessionHintProvider(() => [{
        source: 'managed-terminal',
        toolType: 'codex',
        pid: managedPid,
        processStartedAt: now - 5_000,
        workingDir: 'D:/work/nested-managed',
        label: 'Codex CLI-1'
      }])
      const processes = [windowsTerminalProcess(7001, now - 120_000), {
        pid: 6101,
        ppid: 7001,
        name: 'node.exe',
        command: 'node @openai/codex/bin/codex.js',
        cpu: 1,
        memory: 64,
        startTime: now - 60_000,
        status: 'running',
        type: 'ai-tool',
        workingDir: 'D:/work/outer'
      }, {
        pid: 6102,
        ppid: 6101,
        name: 'codex-native-resume-state-db-only-0.145.0.exe',
        command: 'codex-native-resume-state-db-only-0.145.0.exe',
        cpu: 1,
        memory: 64,
        startTime: now - 59_000,
        status: 'running',
        type: 'ai-tool'
      }, {
        pid: 6200,
        ppid: 6102,
        name: 'electron.exe',
        command: 'electron devhub',
        cpu: 1,
        memory: 128,
        startTime: now - 10_000,
        status: 'running',
        type: 'other'
      }, {
        pid: managedPid,
        ppid: 6200,
        name: 'cmd.exe',
        command: 'cmd.exe /K codex',
        cpu: 0,
        memory: 16,
        startTime: now - 5_000,
        status: 'running',
        type: 'other',
        workingDir: 'D:/work/nested-managed'
      }, {
        pid: 6301,
        ppid: managedPid,
        name: 'node.exe',
        command: 'node @openai/codex/bin/codex.js --cd D:/work/nested-managed',
        cpu: 1,
        memory: 64,
        startTime: now - 4_000,
        status: 'running',
        type: 'ai-tool'
      }, {
        pid: 6302,
        ppid: 6301,
        name: 'codex-native-resume-state-db-only-0.145.0.exe',
        command: 'codex-native-resume-state-db-only-0.145.0.exe',
        cpu: 1,
        memory: 64,
        startTime: now - 3_000,
        status: 'running',
        type: 'ai-tool'
      }] as unknown as NonNullable<Parameters<typeof tracker.scanForAITasks>[0]>
      const windows = [{
        pid: 7001,
        hwnd: 9001,
        title: 'outer',
        processName: 'WindowsTerminal',
        className: 'CASCADIA_HOSTING_WINDOW_CLASS',
        rect: { x: 0, y: 0, width: 1200, height: 800 },
        isVisible: true,
        isMinimized: false,
        isSystemWindow: false
      }, {
        pid: 7002,
        hwnd: 9002,
        title: 'nested-managed',
        processName: 'WindowsTerminal',
        className: 'CASCADIA_HOSTING_WINDOW_CLASS',
        rect: { x: 0, y: 0, width: 1200, height: 800 },
        isVisible: true,
        isMinimized: false,
        isSystemWindow: false
      }]

      await tracker.scanForAITasks(processes, windows)

      const inventory = tracker.getAllTasks().sort((left, right) => left.pid - right.pid)
      expect(inventory.map(task => task.pid)).toEqual([6101, managedPid])
      const outer = inventory.find(task => task.pid === 6101)
      expect(outer?.autoName).toBe('Codex CLI-1')
      expect(outer?.identitySource).not.toBe('managed-terminal')
      expect(outer?.windowHwnd).toBe(9001)
      expect(inventory.find(task => task.pid === managedPid)).toMatchObject({
        identitySource: 'managed-terminal',
        autoName: 'Codex CLI-2',
        windowHwnd: undefined
      })
      expect(new Set(inventory.map(task => task.autoName)).size).toBe(2)

      const hotNestedProcesses = processes.map(process => (
        process.pid === 6301 || process.pid === 6302
          ? { ...process, cpu: 20 }
          : process
      ))
      ;(tracker as any).detectWindowTitlePattern = vi.fn().mockResolvedValue({
        isComplete: false,
        isError: false,
        hasPrompt: false
      })
      for (let cycle = 0; cycle < 3; cycle += 1) {
        await tracker.refreshTaskStatuses(hotNestedProcesses)
      }

      expect(tracker.getTaskById(outer!.id)).toMatchObject({
        metrics: {
          currentCpu: 3,
          processCount: 3
        }
      })
      expect(tracker.getTaskById(outer!.id)?.everActive).not.toBe(true)
      expect(tracker.getTaskById(outer!.id)?.detectionSignals?.activeIndicators)
        .not.toContain('activity_native_process')
      expect(tracker.getAllTasks().reduce(
        (sum, task) => sum + (task.metrics.currentCpu ?? 0),
        0
      )).toBe(43)
    })

    it('reuses the lowest free runtime auto-name without renaming surviving sessions', async () => {
      const now = Date.now()
      const processPair = (pid: number) => [{
        pid,
        ppid: 8000,
        name: 'node.exe',
        command: 'node @openai/codex/bin/codex.js',
        cpu: 1,
        memory: 64,
        startTime: now + pid,
        status: 'running' as const,
        type: 'ai-tool' as const,
      }, {
        pid: pid + 100,
        ppid: pid,
        name: 'codex-native-resume-state-db-only-0.145.0.exe',
        command: 'codex-native-resume-state-db-only-0.145.0.exe',
        cpu: 1,
        memory: 64,
        startTime: now + pid + 1,
        status: 'running' as const,
        type: 'ai-tool' as const,
      }]

      await tracker.scanForAITasks([processPair(8101), processPair(8102)].flat())
      const first = tracker.getAllTasks().find(task => task.pid === 8101)
      expect(tracker.getAllTasks().map(task => task.autoName).sort()).toEqual(['Codex CLI-1', 'Codex CLI-2'])
      expect(first).toBeDefined()
      if (!first) throw new Error('expected first Codex task')
      ;(tracker as any).completeTask(first.id, 'cancelled')

      await tracker.scanForAITasks([processPair(8102), processPair(8103)].flat())

      expect(tracker.getAllTasks().map(task => task.autoName).sort()).toEqual(['Codex CLI-1', 'Codex CLI-2'])
      expect(tracker.getAllTasks().find(task => task.pid === 8102)?.autoName).toBe('Codex CLI-2')
      expect(tracker.getAllTasks().find(task => task.pid === 8103)?.autoName).toBe('Codex CLI-1')
    })

    it('reconciles eight wrapper/native trees into eight stable sessions and three working rows', async () => {
      const now = Date.now()
      const processRow = (input: {
        pid: number
        ppid: number
        name: string
        command: string
        startTime: number
        workingDir?: string
      }) => ({
        ...input,
        cpu: 1,
        memory: 64,
        status: 'running' as const,
        type: 'ai-tool' as const
      })
      const terminal = processRow({
        pid: 7000,
        ppid: 0,
        name: 'WindowsTerminal.exe',
        command: 'WindowsTerminal.exe',
        startTime: now - 120_000
      })
      const processes = [terminal]
      const hints = [] as Array<{
        source: 'launch-record'
        toolType: 'codex'
        pid: number
        processStartedAt: number
        workingDir: string
        stableKey: string
        tabId: string
        profileId: string
        codexSessionId: string
        label: string
      }>

      for (let index = 0; index < 8; index++) {
        const shellPid = 7100 + index
        const wrapperPid = 7200 + index
        const nativePid = 7300 + index
        const cwd = `C:/work/session-${index}`
        processes.push(
          processRow({ pid: shellPid, ppid: terminal.pid, name: 'powershell.exe', command: 'powershell.exe', startTime: now - 100_000 + index }),
          processRow({ pid: wrapperPid, ppid: shellPid, name: 'node.exe', command: 'node @openai/codex/bin/codex.js', startTime: now - 90_000 + index, workingDir: cwd }),
          processRow({ pid: nativePid, ppid: wrapperPid, name: 'codex.exe', command: 'codex run --native', startTime: now - 89_000 + index, workingDir: cwd })
        )
        hints.push({
          source: 'launch-record',
          toolType: 'codex',
          pid: shellPid,
          processStartedAt: now - 100_000 + index,
          workingDir: cwd,
          stableKey: `stable-${index}`,
          tabId: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
          profileId: `codex-profile-${index}`,
          codexSessionId: `019fa56b-4a24-7932-a83b-${String(index).padStart(12, '0')}`,
          label: `Codex session ${index}`
        })
      }
      // A same-tool app-server below a neutral helper still belongs to session 0, not a ninth row.
      processes.push(
        processRow({ pid: 7400, ppid: 7300, name: 'node_repl.exe', command: 'node_repl.exe', startTime: now - 80_000 }),
        processRow({ pid: 7401, ppid: 7400, name: 'codex.exe', command: 'codex app-server', startTime: now - 79_000 })
      )

      tracker.setDetectionDependencies({
        contentReader: { readTail: vi.fn().mockResolvedValue({ ok: true, text: '› Continue\nmodel: gpt-5.4' }) }
      })
      tracker.setSessionHintProvider(() => hints)

      const terminalWindows = Array.from({ length: 8 }, (_, index) => ({
        pid: terminal.pid,
        hwnd: 9000 + index,
        title: `project-${index}`,
        processName: terminal.name,
        className: 'CASCADIA_HOSTING_WINDOW_CLASS',
        rect: { x: index * 20, y: index * 20, width: 1200, height: 800 },
        isVisible: true,
        isMinimized: false,
        isSystemWindow: false
      }))
      const created = await tracker.scanForAITasks(processes, terminalWindows)

      expect(created).toHaveLength(8)
      expect(tracker.getAllTasks()).toHaveLength(8)
      expect(new Set(tracker.getAllTasks().map(task => task.pid)))
        .toEqual(new Set(Array.from({ length: 8 }, (_, index) => 7200 + index)))
      expect(tracker.getAllTasks().every(task => task.windowHwnd === undefined)).toBe(true)
      expect(tracker.getAllTasks().every(task => task.identitySource === 'launch-record')).toBe(true)

      tracker.getAllTasks().forEach((task, index) => {
        task.monitorState = index < 3 ? 'coding' : 'idle'
        task.status.state = index < 3 ? 'running' : 'idle'
      })
      expect(tracker.getActiveTasks()).toHaveLength(3)

      const original = tracker.getAllTasks().find(task => task.stableKey === 'stable-0')!
      const originalId = original.id
      const staleConfirmation = setTimeout(() => {}, 60_000)
      ;(tracker as any).confirmationTimers.set(originalId, {
        timer: staleConfirmation,
        pid: original.pid,
        startTime: original.startTime,
        startedAtMonotonic: performance.now(),
        windowMs: 60_000
      })
      ;(tracker as any)._prevChildPids.set(originalId, new Set([7300]))
      ;(tracker as any)._childProcessEvidence.set(originalId, { hadChildren: true, lastExitAt: now })
      ;(tracker as any)._lastStableSnapshot.set(originalId, {
        state: 'validating',
        monitorState: 'validating',
        progress: 99
      })
      original.detectionSignals = {
        completionScore: 0.99,
        phaseConfidence: 0.99,
        activeIndicators: ['stale-old-pid'],
        inConfirmationWindow: true
      }
      const replacementWrapperPid = 8200
      const replacementNativePid = 8300
      hints[0] = {
        ...hints[0],
        pid: replacementWrapperPid,
        processStartedAt: now + 2000
      }
      const restartedProcesses = processes
        .filter(process => ![7100, 7200, 7300, 7400, 7401].includes(process.pid))
      restartedProcesses.push(
        processRow({ pid: 8100, ppid: terminal.pid, name: 'powershell.exe', command: 'powershell.exe', startTime: now + 1000 }),
        processRow({ pid: replacementWrapperPid, ppid: 8100, name: 'node.exe', command: 'node @openai/codex/bin/codex.js', startTime: now + 2000, workingDir: 'C:/work/session-0' }),
        processRow({ pid: replacementNativePid, ppid: replacementWrapperPid, name: 'codex.exe', command: 'codex run --native', startTime: now + 3000, workingDir: 'C:/work/session-0' })
      )

      expect(await tracker.scanForAITasks(restartedProcesses)).toEqual([])
      expect(tracker.getAllTasks()).toHaveLength(8)
      expect(tracker.getTaskById(originalId)).toMatchObject({
        pid: replacementWrapperPid,
        stableKey: 'stable-0',
        tabId: hints[0].tabId,
        profileId: hints[0].profileId,
        codexSessionId: hints[0].codexSessionId
      })
      expect((tracker as any).confirmationTimers.has(originalId)).toBe(false)
      expect((tracker as any)._prevChildPids.has(originalId)).toBe(false)
      expect((tracker as any)._childProcessEvidence.has(originalId)).toBe(false)
      expect((tracker as any)._lastStableSnapshot.has(originalId)).toBe(false)
      expect(tracker.getTaskById(originalId)?.detectionSignals).toBeUndefined()

      const reusedTask = tracker.getTaskById(originalId)!
      reusedTask.monitorState = 'validating'
      reusedTask.detectionSignals = {
        completionScore: 0.99,
        phaseConfidence: 0.99,
        activeIndicators: ['stale-reused-pid'],
        inConfirmationWindow: true
      }
      const reusedStartTime = now + 12_000
      const reusedProcesses = restartedProcesses.map(process => {
        if (process.pid === replacementWrapperPid) return { ...process, startTime: reusedStartTime }
        if (process.pid === replacementNativePid) return { ...process, startTime: reusedStartTime + 1_000 }
        return process
      })

      const reusedGenerationTasks = await tracker.scanForAITasks(reusedProcesses)
      expect(reusedGenerationTasks).toEqual([])
      expect(tracker.getAllTasks()).toHaveLength(8)
      expect(tracker.getTaskById(originalId)).toMatchObject({
        pid: replacementWrapperPid,
        startTime: now + 2000,
        monitorState: 'validating',
        stableKey: 'stable-0',
        tabId: hints[0].tabId,
        profileId: hints[0].profileId,
        codexSessionId: hints[0].codexSessionId
      })
      expect((tracker as any)._missingProcessEvidence.has(originalId)).toBe(true)
      expect(tracker.getTaskById(originalId)?.detectionSignals?.activeIndicators)
        .toEqual(['stale-reused-pid'])
    })

    it('rejects a launch-record ancestor chain containing a parent PID reused after its child started', async () => {
      const shellStartedAt = 1_000
      const wrapperStartedAt = 2_000
      const processRow = (input: {
        pid: number
        ppid: number
        name: string
        command: string
        startTime: number
        workingDir?: string
        type?: 'other' | 'ai-tool'
      }) => ({
        ...input,
        cpu: 1,
        memory: 64,
        status: 'running' as const,
        type: input.type ?? 'other'
      })
      const processes = [
        processRow({ pid: 9000, ppid: 0, name: 'powershell.exe', command: 'powershell.exe', startTime: shellStartedAt }),
        processRow({ pid: 9001, ppid: 9000, name: 'conhost.exe', command: 'conhost.exe', startTime: 3_000 }),
        processRow({
          pid: 9002,
          ppid: 9001,
          name: 'node.exe',
          command: 'node @openai/codex/bin/codex.js',
          startTime: wrapperStartedAt,
          workingDir: 'C:/work/reused-parent',
          type: 'ai-tool'
        }),
        processRow({
          pid: 9003,
          ppid: 9002,
          name: 'codex.exe',
          command: 'codex run --native',
          startTime: wrapperStartedAt + 1,
          workingDir: 'C:/work/reused-parent',
          type: 'ai-tool'
        })
      ]
      tracker.setSessionHintProvider(() => [{
        source: 'launch-record',
        toolType: 'codex',
        pid: 9000,
        processStartedAt: shellStartedAt,
        workingDir: 'C:/work/reused-parent',
        profileId: 'profile-reused-parent',
        codexSessionId: '019fa56b-4a24-7932-a83b-999999999999'
      }])

      expect(await tracker.scanForAITasks(processes, [])).toEqual([])
      expect(tracker.getAllTasks()).toEqual([])

      const validProcesses = processes.map(process => process.pid === 9001
        ? { ...process, startTime: 1_500 }
        : process)
      expect(await tracker.scanForAITasks(validProcesses, [])).toHaveLength(1)
      expect(tracker.getAllTasks()[0]).toMatchObject({
        pid: 9002,
        identitySource: 'launch-record',
        profileId: 'profile-reused-parent'
      })
    })

    it('joins a uniquely prefixed Windows Terminal title from the process working directory without reading terminal content', async () => {
      const now = Date.now()
      const readTail = vi.fn()
      const terminalHost = windowsTerminalProcess(26_036, now - 120_000)
      const wrapper = {
        pid: 11_100,
        ppid: terminalHost.pid,
        name: 'node.exe',
        command: 'node @openai/codex/bin/codex.js',
        cpu: 0,
        memory: 128,
        startTime: now - 60_000,
        status: 'running' as const,
        type: 'ai-tool' as const,
        workingDir: 'D:\\Desktop\\CREATOR ONE'
      }
      const native = {
        ...wrapper,
        pid: 11_101,
        ppid: wrapper.pid,
        name: 'codex-native-resume-state-db-only-0.145.0.exe',
        command: 'codex-native-resume-state-db-only-0.145.0.exe'
      }
      const terminalWindow = {
        pid: 26_036,
        hwnd: 9_101,
        title: '⠋ CREATOR O',
        processName: 'WindowsTerminal',
        className: 'CASCADIA_HOSTING_WINDOW_CLASS',
        rect: { x: 0, y: 0, width: 1200, height: 800 },
        isVisible: true,
        isMinimized: true,
        isSystemWindow: false
      }
      tracker.setDetectionDependencies({ contentReader: { readTail } })

      await tracker.scanForAITasks([terminalHost, wrapper, native], [terminalWindow])
      expect(tracker.getAllTasks()[0]).toMatchObject({
        workingDir: 'D:\\Desktop\\CREATOR ONE',
        windowHwnd: terminalWindow.hwnd
      })
      expect(readTail).not.toHaveBeenCalled()
    })

    it('does not bind an arbitrary descendant browser window as the AI session window', async () => {
      const now = Date.now()
      const terminalHost = windowsTerminalProcess(26_037, now - 120_000)
      const wrapper = {
        pid: 11_110,
        ppid: terminalHost.pid,
        name: 'node.exe',
        command: 'node @openai/codex/bin/codex.js',
        cpu: 0,
        memory: 128,
        startTime: now - 60_000,
        status: 'running' as const,
        type: 'ai-tool' as const,
        workingDir: 'D:\\Desktop\\CREATOR FOUR'
      }
      const native = {
        ...wrapper,
        pid: 11_111,
        ppid: wrapper.pid,
        name: 'codex-native-resume-state-db-only-0.145.0.exe',
        command: 'codex-native-resume-state-db-only-0.145.0.exe'
      }
      const browser = {
        ...wrapper,
        pid: 11_112,
        ppid: native.pid,
        name: 'chrome.exe',
        command: 'chrome.exe https://github.com/example/repo',
        type: 'other' as const
      }
      const browserWindow = {
        pid: browser.pid,
        hwnd: 9_111,
        title: 'GitHub - Google Chrome',
        processName: browser.name,
        className: 'Chrome_WidgetWin_1',
        rect: { x: 0, y: 0, width: 1200, height: 800 },
        isVisible: true,
        isMinimized: false,
        isSystemWindow: false
      }
      const terminalWindow = {
        ...browserWindow,
        pid: terminalHost.pid,
        hwnd: 9_112,
        title: 'CREATOR FOUR',
        processName: terminalHost.name,
        className: 'CASCADIA_HOSTING_WINDOW_CLASS'
      }

      await tracker.scanForAITasks(
        [terminalHost, wrapper, native, browser],
        [browserWindow, terminalWindow]
      )

      expect(tracker.getAllTasks()[0]?.windowHwnd).toBe(terminalWindow.hwnd)
    })

    it('does not bind a unique matching terminal title without a live process-chain relationship', async () => {
      const now = Date.now()
      const wrapper = {
        pid: 11_125,
        ppid: 11_000,
        name: 'node.exe',
        command: 'node @openai/codex/bin/codex.js',
        cpu: 0,
        memory: 128,
        startTime: now - 60_000,
        status: 'running' as const,
        type: 'ai-tool' as const,
        workingDir: 'D:\\Desktop\\workdemo'
      }
      const native = {
        ...wrapper,
        pid: 11_126,
        ppid: wrapper.pid,
        name: 'codex-native-resume-state-db-only-0.145.0.exe',
        command: 'codex-native-resume-state-db-only-0.145.0.exe'
      }
      const unrelatedTerminal = {
        pid: 26_036,
        hwnd: 9_125,
        title: 'workdemo',
        processName: 'WindowsTerminal',
        className: 'CASCADIA_HOSTING_WINDOW_CLASS',
        rect: { x: 0, y: 0, width: 1200, height: 800 },
        isVisible: true,
        isMinimized: false,
        isSystemWindow: false
      }

      await tracker.scanForAITasks([wrapper, native], [unrelatedTerminal])
      const taskId = tracker.getAllTasks()[0]?.id
      expect(taskId).toBeTruthy()
      expect(tracker.getTaskById(taskId!)?.windowHwnd).toBeUndefined()
      await expect(tracker.resolveTaskWindow(taskId!, [wrapper, native], [unrelatedTerminal]))
        .resolves.toBeUndefined()
    })

    it('clears a disappeared HWND only after an authoritative window snapshot', async () => {
      const now = Date.now()
      const terminalHost = windowsTerminalProcess(26_036, now - 120_000)
      const wrapper = {
        pid: 11_150,
        ppid: terminalHost.pid,
        name: 'node.exe',
        command: 'node @openai/codex/bin/codex.js',
        cpu: 0,
        memory: 128,
        startTime: now - 60_000,
        status: 'running' as const,
        type: 'ai-tool' as const,
        workingDir: 'D:\\Desktop\\workdemo'
      }
      const native = {
        ...wrapper,
        pid: 11_151,
        ppid: wrapper.pid,
        name: 'codex-native-resume-state-db-only-0.145.0.exe',
        command: 'codex-native-resume-state-db-only-0.145.0.exe'
      }
      const terminalWindow = {
        pid: 26_036,
        hwnd: 9_150,
        title: 'workdemo',
        processName: 'WindowsTerminal',
        className: 'CASCADIA_HOSTING_WINDOW_CLASS',
        rect: { x: 0, y: 0, width: 1200, height: 800 },
        isVisible: true,
        isMinimized: true,
        isSystemWindow: false
      }

      await tracker.scanForAITasks([terminalHost, wrapper, native], [terminalWindow])
      expect(tracker.getAllTasks()[0]?.windowHwnd).toBe(terminalWindow.hwnd)

      await tracker.scanForAITasks([terminalHost, wrapper, native])
      expect(tracker.getAllTasks()[0]?.windowHwnd).toBe(terminalWindow.hwnd)

      const taskId = tracker.getAllTasks()[0]!.id
      expect(await tracker.resolveTaskWindow(taskId, [], [terminalWindow])).toBeUndefined()
      expect(tracker.getAllTasks()[0]?.windowHwnd).toBeUndefined()

      await tracker.scanForAITasks([terminalHost, wrapper, native], [terminalWindow])
      const reusedWindow = {
        ...terminalWindow,
        pid: 99_999,
        title: 'Unrelated Notepad',
        processName: 'notepad.exe',
        className: 'Notepad'
      }
      expect(await tracker.resolveTaskWindow(taskId, [terminalHost, wrapper, native], [reusedWindow]))
        .toBeUndefined()
      expect(tracker.getAllTasks()[0]?.windowHwnd).toBeUndefined()
    })

    it('reuses the shared exact process inventory when resolving a live task window', async () => {
      const now = Date.now()
      const terminalHost = windowsTerminalProcess(26_036, now - 120_000)
      const wrapper = {
        pid: 11_175,
        ppid: terminalHost.pid,
        name: 'node.exe',
        command: 'node @openai/codex/bin/codex.js',
        cpu: 0,
        memory: 128,
        startTime: now - 60_000,
        status: 'running' as const,
        type: 'ai-tool' as const,
        workingDir: 'D:\\Desktop\\CREATOR ONE'
      }
      const native = {
        ...wrapper,
        pid: 11_176,
        ppid: wrapper.pid,
        name: 'codex-native-resume-state-db-only-0.145.0.exe',
        command: 'codex-native-resume-state-db-only-0.145.0.exe'
      }
      const terminalWindow = {
        pid: 26_036,
        hwnd: 9_175,
        title: 'CREATOR ONE',
        processName: 'WindowsTerminal',
        className: 'CASCADIA_HOSTING_WINDOW_CLASS',
        rect: { x: 0, y: 0, width: 1200, height: 800 },
        isVisible: true,
        isMinimized: false,
        isSystemWindow: false
      }
      const getInventorySnapshot = vi.fn().mockResolvedValue([terminalHost, wrapper, native])
      const getRawProcessEnumerationSnapshot = vi.fn().mockReturnValue({
        capturedAt: Date.now()
      })
      Object.assign(mockProcessScanner, {
        getInventorySnapshot,
        getRawProcessEnumerationSnapshot
      })
      const scanWindows = vi.fn().mockResolvedValue([terminalWindow])
      const scanRecallWindows = vi.fn().mockResolvedValue([terminalWindow])
      tracker.setWindowScanner(scanWindows)
      tracker.setRecallWindowScanner(scanRecallWindows)

      await tracker.scanForAITasks([terminalHost, wrapper, native], [terminalWindow])
      const taskId = tracker.getAllTasks()[0]!.id

      await expect(tracker.resolveTaskWindow(taskId)).resolves.toEqual(terminalWindow)
      expect(getInventorySnapshot).toHaveBeenCalledWith({ refresh: false })
      expect(mockProcessScanner.getAll).not.toHaveBeenCalled()
      expect(scanRecallWindows).toHaveBeenCalledOnce()
      expect(scanWindows).not.toHaveBeenCalled()

      getRawProcessEnumerationSnapshot.mockReturnValue({
        capturedAt: Date.now() - 6000
      })
      await expect(tracker.resolveTaskWindow(taskId)).resolves.toBeUndefined()
      expect(tracker.getTaskById(taskId)?.windowHwnd).toBeUndefined()
    })

    it('joins a uniquely matching Windows Terminal title from a long process working directory without reading a footer', async () => {
      const now = Date.now()
      const workingDir = 'D:\\Desktop\\Tests\\sample\\示例项目\\观察多个工作区，逐项核对目录图标是否为蓝色'
      const readTail = vi.fn()
      const terminalHost = windowsTerminalProcess(26_036, now - 120_000)
      const wrapper = {
        pid: 11_200,
        ppid: terminalHost.pid,
        name: 'node.exe',
        command: 'node @openai/codex/bin/codex.js',
        cpu: 0,
        memory: 128,
        startTime: now - 60_000,
        status: 'running' as const,
        type: 'ai-tool' as const,
        workingDir
      }
      const native = {
        ...wrapper,
        pid: 11_201,
        ppid: wrapper.pid,
        name: 'codex-native-resume-state-db-only-0.145.0.exe',
        command: 'codex-native-resume-state-db-only-0.145.0.exe'
      }
      const terminalWindow = {
        pid: 26_036,
        hwnd: 9_102,
        title: '观察多个工作区，逐项核对目录图标是否为蓝色',
        processName: 'WindowsTerminal',
        className: 'CASCADIA_HOSTING_WINDOW_CLASS',
        rect: { x: 0, y: 0, width: 1200, height: 800 },
        isVisible: true,
        isMinimized: true,
        isSystemWindow: false
      }
      tracker.setDetectionDependencies({ contentReader: { readTail } })

      await tracker.scanForAITasks([terminalHost, wrapper, native], [terminalWindow])

      expect(tracker.getAllTasks()[0]).toMatchObject({
        workingDir,
        windowHwnd: terminalWindow.hwnd
      })
      expect(readTail).not.toHaveBeenCalled()
    })

    it('binds an external session only when the bounded console probe title has one exact HWND match', async () => {
      const now = Date.now()
      const terminalHost = windowsTerminalProcess(26_036, now - 120_000)
      const wrapper = {
        pid: 11_300,
        ppid: terminalHost.pid,
        name: 'node.exe',
        command: 'node @openai/codex/bin/codex.js',
        cpu: 0,
        memory: 128,
        startTime: now - 60_000,
        status: 'running' as const,
        type: 'ai-tool' as const,
        workingDir: ''
      }
      const native = {
        ...wrapper,
        pid: 11_301,
        ppid: wrapper.pid,
        name: 'codex-native-resume-state-db-only-0.145.0.exe',
        command: 'codex-native-resume-state-db-only-0.145.0.exe'
      }
      const terminalWindow = {
        pid: 26_036,
        hwnd: 9_103,
        title: '[ . ] Action Required | Inkforge',
        processName: 'WindowsTerminal',
        className: 'CASCADIA_HOSTING_WINDOW_CLASS',
        rect: { x: 0, y: 0, width: 1200, height: 800 },
        isVisible: true,
        isMinimized: true,
        isSystemWindow: false
      }
      const readTail = vi.fn().mockResolvedValue({
        ok: true,
        attached: true,
        title: terminalWindow.title,
        text: 'Action required'
      })
      tracker.setDetectionDependencies({
        contentReader: { readTail },
        contentParser: { parseTail: () => [] }
      })

      await tracker.scanForAITasks([terminalHost, wrapper, native], [terminalWindow])
      expect(tracker.getAllTasks()[0]).toMatchObject({
        workingDir: undefined,
        windowHwnd: undefined
      })

      await tracker.refreshTaskStatuses([terminalHost, wrapper, native])

      expect(readTail).toHaveBeenCalledOnce()
      expect(readTail).toHaveBeenCalledWith({ pid: wrapper.pid, lines: 80 }, wrapper.startTime)
      expect(tracker.getAllTasks()[0]).toMatchObject({
        workingDir: undefined,
        windowHwnd: terminalWindow.hwnd
      })

      await tracker.scanForAITasks([terminalHost, wrapper, native], [terminalWindow])
      expect(tracker.getAllTasks()[0]?.windowHwnd).toBe(terminalWindow.hwnd)

      await tracker.scanForAITasks(
        [terminalHost, wrapper, native],
        [terminalWindow, { ...terminalWindow, hwnd: terminalWindow.hwnd + 1 }]
      )
      expect(tracker.getAllTasks()[0]?.windowHwnd).toBeUndefined()
    })

    it('keeps the broader title lookup explicit while the bounded content probe remains periodic', async () => {
      const now = Date.now()
      const terminalHost = windowsTerminalProcess(26_036, now - 120_000)
      const wrapper = {
        pid: 11_350,
        ppid: terminalHost.pid,
        name: 'node.exe',
        command: 'node @openai/codex/bin/codex.js',
        cpu: 0,
        memory: 128,
        startTime: now - 60_000,
        status: 'running' as const,
        type: 'ai-tool' as const,
        workingDir: ''
      }
      const native = {
        ...wrapper,
        pid: 11_351,
        ppid: wrapper.pid,
        name: 'codex-native-resume-state-db-only-0.145.0.exe',
        command: 'codex-native-resume-state-db-only-0.145.0.exe'
      }
      const terminalWindow = {
        pid: 26_036,
        hwnd: 9_104,
        title: '⠇ CREATOR FOUR',
        processName: 'WindowsTerminal',
        className: 'CASCADIA_HOSTING_WINDOW_CLASS',
        rect: { x: 0, y: 0, width: 1200, height: 800 },
        isVisible: true,
        isMinimized: true,
        isSystemWindow: false
      }
      const readTitle = vi.fn().mockResolvedValue({
        ok: true,
        attached: true,
        title: '⠹ CREATOR FOUR'
      })
      const readTail = vi.fn().mockResolvedValue({ ok: false, degradedTo: 'unavailable' })
      tracker.setDetectionDependencies({
        titleReader: { readTitle },
        contentReader: { readTail }
      })

      await tracker.scanForAITasks([terminalHost, wrapper, native], [terminalWindow])
      const taskId = tracker.getAllTasks()[0]!.id
      expect(tracker.getTaskById(taskId)?.windowHwnd).toBeUndefined()

      await tracker.refreshTaskStatuses([terminalHost, wrapper, native])
      expect(readTitle).not.toHaveBeenCalled()
      expect(readTail).toHaveBeenCalledOnce()

      await expect(tracker.resolveTaskWindow(taskId, [terminalHost, wrapper, native], [terminalWindow]))
        .resolves.toEqual(terminalWindow)
      expect(readTitle).toHaveBeenCalledOnce()
      expect(readTitle).toHaveBeenCalledWith({ pid: wrapper.pid }, wrapper.startTime)
      expect(readTail).toHaveBeenCalledOnce()
    })

    it('recalls a live hidden Windows Terminal HWND without admitting it to periodic scans', async () => {
      const now = Date.now()
      const terminalHost = windowsTerminalProcess(25_560, now - 120_000)
      const wrapper = {
        pid: 11_355,
        ppid: terminalHost.pid,
        name: 'node.exe',
        command: 'node @openai/codex/bin/codex.js',
        cpu: 0,
        memory: 128,
        startTime: now - 60_000,
        status: 'running' as const,
        type: 'ai-tool' as const,
        workingDir: ''
      }
      const native = {
        ...wrapper,
        pid: 11_356,
        ppid: wrapper.pid,
        name: 'codex-native-resume-state-db-only-0.145.0.exe',
        command: 'codex-native-resume-state-db-only-0.145.0.exe'
      }
      const hiddenTerminalWindow = {
        pid: 25_560,
        hwnd: 460_460,
        title: '⠇ CREATOR FOUR',
        processName: 'PID:25560',
        className: 'CASCADIA_HOSTING_WINDOW_CLASS',
        rect: { x: 145, y: 152, width: 1168, height: 704 },
        isVisible: false,
        isMinimized: false,
        isSystemWindow: false
      }
      const readTitle = vi.fn().mockResolvedValue({
        ok: true,
        attached: true,
        title: '⠹ CREATOR FOUR'
      })
      const recallWindowScanner = vi.fn().mockResolvedValue([hiddenTerminalWindow])
      tracker.setDetectionDependencies({ titleReader: { readTitle } })
      tracker.setRecallWindowScanner(recallWindowScanner)

      await tracker.scanForAITasks([terminalHost, wrapper, native], [])
      const taskId = tracker.getAllTasks()[0]!.id
      await tracker.refreshTaskStatuses([terminalHost, wrapper, native])

      expect(readTitle).not.toHaveBeenCalled()
      expect(recallWindowScanner).not.toHaveBeenCalled()
      await expect(tracker.resolveTaskWindow(taskId, [terminalHost, wrapper, native], []))
        .resolves.toEqual(hiddenTerminalWindow)
      expect(readTitle).toHaveBeenCalledOnce()
      expect(recallWindowScanner).toHaveBeenCalledOnce()
      expect(tracker.getTaskById(taskId)?.windowHwnd).toBeUndefined()
    })

    it('refuses an explicit title lookup when two live Windows Terminal windows normalize to the same title', async () => {
      const now = Date.now()
      const wrapper = {
        pid: 11_360,
        ppid: 11_000,
        name: 'node.exe',
        command: 'node @openai/codex/bin/codex.js',
        cpu: 0,
        memory: 128,
        startTime: now - 60_000,
        status: 'running' as const,
        type: 'ai-tool' as const,
        workingDir: ''
      }
      const native = {
        ...wrapper,
        pid: 11_361,
        ppid: wrapper.pid,
        name: 'codex-native-resume-state-db-only-0.145.0.exe',
        command: 'codex-native-resume-state-db-only-0.145.0.exe'
      }
      const windows = [9_105, 9_106].map((hwnd, index) => ({
        pid: 26_036,
        hwnd,
        title: `${index === 0 ? '⠇' : '⠹'} SAME TITLE`,
        processName: 'WindowsTerminal',
        className: 'CASCADIA_HOSTING_WINDOW_CLASS',
        rect: { x: 0, y: 0, width: 1200, height: 800 },
        isVisible: true,
        isMinimized: true,
        isSystemWindow: false
      }))
      const readTitle = vi.fn().mockResolvedValue({
        ok: true,
        attached: true,
        title: '⠋ SAME TITLE'
      })
      tracker.setDetectionDependencies({ titleReader: { readTitle } })

      await tracker.scanForAITasks([wrapper, native], windows)
      const taskId = tracker.getAllTasks()[0]!.id

      await expect(tracker.resolveTaskWindow(taskId, [wrapper, native], windows))
        .resolves.toBeUndefined()
      expect(tracker.getTaskById(taskId)?.windowHwnd).toBeUndefined()
    })

    it('derives child evidence from the shared inventory without per-session PowerShell tree scans', async () => {
      const now = Date.now()
      const wrapper = {
        pid: 12_100,
        ppid: 12_000,
        name: 'node.exe',
        command: 'node @openai/codex/bin/codex.js',
        cpu: 0,
        memory: 128,
        startTime: now - 60_000,
        status: 'running' as const,
        type: 'ai-tool' as const
      }
      const native = {
        ...wrapper,
        pid: 12_101,
        ppid: wrapper.pid,
        name: 'codex-native-resume-state-db-only-0.145.0.exe',
        command: 'codex-native-resume-state-db-only-0.145.0.exe'
      }
      const getProcessTree = vi.fn()
      Object.assign(mockProcessScanner, { getProcessTree })

      await tracker.scanForAITasks([wrapper, native])
      for (let cycle = 0; cycle < 5; cycle += 1) {
        await tracker.refreshTaskStatuses([wrapper, native])
      }

      expect(getProcessTree).not.toHaveBeenCalled()
      expect((tracker as any)._prevChildPids.get(tracker.getAllTasks()[0].id)).toEqual(new Set([native.pid]))
    })

    it('prunes native duplicates when process lineage recovers without emitting false completions', async () => {
      const now = Date.now()
      const nativeName = 'codex-native-resume-state-db-only-0.145.0.exe'
      const processRow = (input: {
        pid: number
        ppid: number
        name: string
        command: string
        startTime: number
      }) => ({
        ...input,
        cpu: 1,
        memory: 64,
        status: 'running' as const,
        type: 'ai-tool' as const
      })
      const fullInventory = Array.from({ length: 6 }, (_, index) => {
        const wrapperPid = 12_000 + index
        const nativePid = 13_000 + index
        return [
          processRow({
            pid: wrapperPid,
            ppid: 11_000 + index,
            name: 'node.exe',
            command: 'node @openai/codex/bin/codex.js',
            startTime: now - 60_000 + index
          }),
          processRow({
            pid: nativePid,
            ppid: wrapperPid,
            name: nativeName,
            command: `"C:\\tools\\${nativeName}"`,
            startTime: now - 59_000 + index
          })
        ]
      })
      const readTail = vi.fn().mockResolvedValue({ ok: true, text: '› Continue\nmodel: gpt-5.4' })
      const completed = vi.fn()
      tracker.setDetectionDependencies({ contentReader: { readTail } })
      tracker.on('task-completed', completed)

      await tracker.scanForAITasks(fullInventory.slice(0, 4).flat())
      const originalIds = new Set(tracker.getAllTasks().map(task => task.id))
      expect(originalIds.size).toBe(4)

      const degradedInventory = fullInventory.map(([, native]) => ({ ...native, ppid: 0 }))
      await tracker.scanForAITasks(degradedInventory)
      const duplicateWithFreshEvidence = tracker.getAllTasks().find(task => task.pid === 13_000)
      expect(duplicateWithFreshEvidence).toBeDefined()
      if (!duplicateWithFreshEvidence) throw new Error('expected degraded native task')
      tracker.ingestCliOutputEvent({
        tool: 'codex',
        stream: 'stdout',
        line: 'working',
        progress: 0.5,
        confidence: 0.95,
        phase: 'working',
        observedAt: Date.now(),
        eventType: 'progress_pct',
        rawSource: 'shim',
        instanceId: duplicateWithFreshEvidence.id,
        sessionId: 'degraded-native-session'
      })

      await tracker.scanForAITasks(fullInventory.flat())

      const recovered = tracker.getAllTasks()
      expect(recovered).toHaveLength(6)
      expect(new Set(recovered.map(task => task.pid))).toEqual(
        new Set(fullInventory.map(([wrapper]) => wrapper.pid))
      )
      expect(recovered.filter(task => originalIds.has(task.id))).toHaveLength(4)
      expect(new Set(recovered.map(task => task.autoName)).size).toBe(6)
      const evidenceSurvivor = recovered.find(task => task.pid === 12_000)
      expect(evidenceSurvivor).toBeDefined()
      expect((tracker as any).getCliParseSignal(evidenceSurvivor)).toMatchObject({
        instanceId: duplicateWithFreshEvidence.id,
        phase: 'working'
      })
      expect(tracker.getActiveTasks()).toHaveLength(1)
      expect(completed).not.toHaveBeenCalled()
      expect(tracker.getHistory()).toEqual([])
    })

    it('admits an exact Codex package wrapper with a versioned native child without requiring attachable window content', async () => {
      const now = Date.now()
      const nativeName = 'codex-native-resume-state-db-only-0.145.0.exe'
      const readTail = vi.fn().mockResolvedValue({ ok: false, degradedTo: 'unavailable' })
      tracker.setDetectionDependencies({ contentReader: { readTail } })

      const created = await tracker.scanForAITasks([
        {
          pid: 14_000,
          ppid: 13_900,
          name: 'node.exe',
          command: '"C:\\Program Files\\nodejs\\node.exe" C:\\Users\\HP\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex\\bin\\codex.js',
          cpu: 1,
          memory: 128,
          startTime: now - 60_000,
          status: 'running',
          type: 'ai-tool'
        },
        {
          pid: 14_001,
          ppid: 14_000,
          name: nativeName,
          command: `C:\\Users\\HP\\.codex\\tools\\${nativeName}`,
          cpu: 1,
          memory: 96,
          startTime: now - 59_000,
          status: 'running',
          type: 'ai-tool'
        }
      ])

      expect(created).toHaveLength(1)
      expect(created[0]).toMatchObject({ pid: 14_000, toolType: 'codex' })
      expect(readTail).not.toHaveBeenCalled()
    })

    it('admits the current Codex tools native child only under the exact package wrapper', async () => {
      const now = Date.now()
      const row = (pid: number, ppid: number, name: string, command: string) => ({
        pid,
        ppid,
        name,
        command,
        cpu: 1,
        memory: 96,
        startTime: now + pid,
        status: 'running' as const,
        type: 'ai-tool' as const
      })
      const wrapper = '"C:\\Program Files\\nodejs\\node.exe" C:\\Users\\HP\\AppData\\Roaming\\npm/node_modules/@openai/codex/bin/codex.js '
      const native = `${homedir().replace(/\//g, '\\')}\\.codex\\tools\\codex-0.147.0-paginated-lossless\\bin\\codex.exe`

      const created = await tracker.scanForAITasks([
        row(14_100, 13_900, 'node.exe', wrapper),
        row(14_101, 14_100, 'codex.exe', native),
        row(14_200, 13_901, 'node.exe', wrapper),
        row(14_201, 14_200, 'codex.exe', 'C:\\tmp\\codex.exe'),
        row(14_300, 13_902, 'node.exe', 'node codex --resume'),
        row(14_301, 14_300, 'codex.exe', native),
        { ...row(14_400, 13_903, 'node.exe', wrapper), startTime: now + 20_000 },
        { ...row(14_401, 14_400, 'codex.exe', native), startTime: now + 19_000 },
        row(14_500, 13_904, 'node.exe', 'node C:\\tmp\\@openai\\codex\\bin\\codex.js'),
        row(14_501, 14_500, 'codex.exe', native),
        row(14_600, 13_905, 'node.exe', wrapper),
        row(14_601, 14_600, 'codex.exe', 'C:\\tmp\\.codex\\tools\\codex-fake\\bin\\codex.exe')
      ])

      expect(created).toHaveLength(1)
      expect(created[0]).toMatchObject({ pid: 14_100, toolType: 'codex' })
      expect(tracker.getAllTasks()).toHaveLength(1)
    })

    it.each([true, false])('rejects standalone Codex and app-server roots before window evidence (windowLevel=%s)', async windowLevel => {
      vi.spyOn(tracker as any, 'isFlagOn').mockReturnValue(windowLevel)
      const now = Date.now()
      const row = (pid: number, ppid: number, name: string, command: string) => ({
        pid, ppid, name, command, cpu: 1, memory: 96,
        startTime: now + pid, status: 'running' as const, type: 'ai-tool' as const
      })
      const wrapper = 'node.exe C:/npm/node_modules/@openai/codex/bin/codex.js'
      const roots = [
        row(14_801, 14_800, 'codex.exe', 'C:/tmp/codex.exe'),
        row(14_802, 14_800, 'codex.exe', 'C:/tmp/codex.exe app-server --listen stdio://'),
        row(14_803, 14_800, 'node.exe', `${wrapper} app-server --listen stdio://`)
      ]
      const window = (pid: number, title: string) => ({
        hwnd: pid + 100_000, pid, title, processName: 'WindowsTerminal.exe',
        className: 'CASCADIA_HOSTING_WINDOW_CLASS',
        rect: { x: 0, y: 0, width: 900, height: 600 },
        isVisible: true, isMinimized: false, isMaximized: false, isSystemWindow: false
      })
      for (const evidence of ['title', 'terminal-ancestor'] as const) {
        const windows = evidence === 'title'
          ? roots.map(root => window(root.pid, 'Codex'))
          : [window(14_800, 'Terminal')]
        expect(await tracker.scanForAITasks([
          windowsTerminalProcess(14_800, now), ...roots
        ], windows)).toEqual([])
        expect(tracker.getAllTasks()).toEqual([])
      }
    })

    it.each(['managed-terminal', 'launch-record'] as const)('rejects excluded Codex roots despite exact trusted %s hints', async source => {
      const now = Date.now()
      const processes = [
        { pid: 14_901, ppid: 0, name: 'codex.exe', command: 'C:/tmp/codex.exe' },
        { pid: 14_902, ppid: 0, name: 'node.exe', command: 'node.exe C:/npm/node_modules/@openai/codex/bin/codex.js app-server --listen stdio://' },
        { pid: 14_903, ppid: 0, name: 'codex-native-resume-state-db-only-0.145.0.exe', command: 'codex-native-resume-state-db-only-0.145.0.exe app-server' }
      ].map(process => ({
        ...process, cpu: 1, memory: 96, startTime: now + process.pid,
        status: 'running' as const, type: 'ai-tool' as const
      }))
      tracker.setSessionHintProvider(() => processes.map(process => ({
        source, toolType: 'codex' as const, pid: process.pid,
        processStartedAt: process.startTime, managedSessionId: `managed-${process.pid}`
      })))
      expect(await tracker.scanForAITasks(processes)).toEqual([])
      expect(tracker.getAllTasks()).toEqual([])
    })

    it('rejects an app-server root joined to a unique launch-record ancestor', async () => {
      const now = Date.now()
      const shell = {
        pid: 14_950, ppid: 0, name: 'powershell.exe', command: 'powershell.exe',
        cpu: 0, memory: 32, startTime: now, status: 'running' as const, type: 'other' as const
      }
      tracker.setSessionHintProvider(() => [{
        source: 'launch-record', toolType: 'codex', pid: shell.pid, processStartedAt: shell.startTime
      }])
      expect(await tracker.scanForAITasks([shell, {
        ...shell, pid: 14_951, ppid: shell.pid, startTime: now + 1,
        name: 'node.exe', command: 'node.exe C:/npm/node_modules/@openai/codex/bin/codex.js app-server'
      }])).toEqual([])
      expect(tracker.getAllTasks()).toEqual([])
    })

    it('tracks six exact npm Codex CLI families without admitting app-server or fake codex executables', async () => {
      const now = Date.now()
      const packageRoot = 'C:\\Users\\HP\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex'
      const wrapperCommand = `"C:\\Program Files\\nodejs\\node.exe" "${packageRoot}\\bin\\codex.js"`
      const vendorNative = `${packageRoot}\\node_modules\\@openai\\codex-win32-x64\\vendor\\x86_64-pc-windows-msvc\\bin\\codex.exe`
      const row = (pid: number, ppid: number, name: string, command: string, offset: number) => ({
        pid,
        ppid,
        name,
        command,
        cpu: 1,
        memory: 96,
        startTime: now + offset,
        status: 'running' as const,
        type: 'ai-tool' as const
      })
      const processes = [row(15_000, 0, 'WindowsTerminal.exe', 'WindowsTerminal.exe', 0)]
      const wrapperPids: number[] = []

      for (let index = 0; index < 6; index += 1) {
        const shellPid = 15_100 + index * 10
        const wrapperPid = shellPid + 1
        wrapperPids.push(wrapperPid)
        processes.push(
          row(shellPid, 15_000, 'powershell.exe', 'powershell.exe', 10 + index * 3),
          row(wrapperPid, shellPid, 'node.exe', wrapperCommand, 11 + index * 3),
          row(wrapperPid + 1, wrapperPid, 'codex.exe', `"${vendorNative}"`, 12 + index * 3)
        )
      }

      const appServerWrapperPid = 15_201
      processes.push(
        row(15_200, 15_000, 'powershell.exe', 'powershell.exe', 40),
        row(appServerWrapperPid, 15_200, 'node.exe', `${wrapperCommand} app-server --listen stdio://`, 41),
        row(appServerWrapperPid + 1, appServerWrapperPid, 'codex.exe', `"${vendorNative}" app-server --listen stdio://`, 42),
        row(15_300, 0, 'codex.exe', 'C:\\tmp\\codex.exe', 50),
        row(15_400, 0, 'node.exe', wrapperCommand, 60),
        row(
          15_401,
          15_400,
          'codex.exe',
          'D:\\other\\node_modules\\@openai\\codex\\node_modules\\@openai\\codex-win32-x64\\vendor\\x86_64-pc-windows-msvc\\bin\\codex.exe',
          61
        )
      )

      const created = await tracker.scanForAITasks(processes)

      expect(created).toHaveLength(6)
      expect(created.map(task => task.pid)).toEqual(wrapperPids)
      expect(tracker.getAllTasks()).toHaveLength(6)
      expect(await tracker.scanForAITasks(processes)).toEqual([])
      expect(tracker.getAllTasks().map(task => task.pid)).toEqual(wrapperPids)
    })

    it('uses the complete scanner inventory so a filtered neutral helper cannot split one Codex session', async () => {
      const now = Date.now()
      const processRow = (pid: number, ppid: number, name: string, command: string, offset: number) => ({
        pid,
        ppid,
        name,
        command,
        cpu: 1,
        memory: 64,
        status: 'running' as const,
        type: 'ai-tool' as const,
        startTime: now + offset
      })
      const completeInventory = [
        processRow(6000, 0, 'WindowsTerminal.exe', 'WindowsTerminal.exe', 0),
        processRow(6100, 6000, 'powershell.exe', 'powershell.exe', 1),
        processRow(6200, 6100, 'node.exe', 'node @openai/codex/bin/codex.js', 2),
        processRow(
          6300,
          6200,
          'codex-native-resume-state-db-only-0.145.0.exe',
          'codex-native-resume-state-db-only-0.145.0.exe',
          3
        ),
        processRow(6400, 6300, 'node_repl.exe', 'node_repl.exe', 4),
        processRow(6500, 6400, 'codex.exe', 'codex app-server', 5)
      ]
      const filteredDisplayRows = completeInventory.filter(process => process.pid !== 6400)
      const getInventorySnapshot = vi.fn().mockResolvedValue(completeInventory)
      Object.assign(mockProcessScanner, { getInventorySnapshot })
      ;(mockProcessScanner.getAll as ReturnType<typeof vi.fn>).mockResolvedValue(filteredDisplayRows)
      const readTail = vi.fn().mockResolvedValue({ ok: true, text: '› Continue\nmodel: gpt-5.4' })
      tracker.setDetectionDependencies({ contentReader: { readTail } })

      const created = await tracker.scanForAITasks()

      expect(getInventorySnapshot).toHaveBeenCalledWith({ refresh: true })
      expect(mockProcessScanner.getAll).not.toHaveBeenCalled()
      expect(created).toHaveLength(1)
      expect(created[0].pid).toBe(6200)
      expect(readTail).not.toHaveBeenCalled()
    })
  })

  describe('detectAIToolType', () => {
    it('should detect claude-code tool with matching patterns', () => {
      // The pattern requires /claude\s+/ in command
      const toolType = (tracker as any).detectAIToolType('node.exe', 'claude run')
      expect(toolType).toBe('claude-code')
    })

    it('should detect codex tool with matching patterns', () => {
      const toolType = (tracker as any).detectAIToolType('node.exe', 'codex run')
      expect(toolType).toBe('codex')
    })

    it('should detect gemini-cli tool with matching patterns', () => {
      const toolType = (tracker as any).detectAIToolType('node.exe', 'gemini run')
      expect(toolType).toBe('gemini-cli')
    })

    it('should return other for unknown processes', () => {
      const toolType = (tracker as any).detectAIToolType('random.exe', 'random command')
      expect(toolType).toBe('other')
    })

    it('should return other when process matches but command does not', () => {
      const toolType = (tracker as any).detectAIToolType('node.exe', 'npm start')
      expect(toolType).toBe('other')
    })

    it('matches the executable basename exactly without losing full-path inputs', () => {
      expect((tracker as any).detectAIToolType('myCursor.exe', '')).toBe('other')
      expect((tracker as any).detectAIToolType('node.exe-helper', 'claude --resume')).toBe('other')
      expect((tracker as any).detectAIToolType('C:\\Program Files\\nodejs\\node.exe', 'claude --resume')).toBe('claude-code')
    })

    // source: 0602 code-review finding #1 — REAL Windows install command lines use BACKSLASH separators,
    // an absolute path and a quoted entrypoint. The existing tests only cover bare-token forms ('codex run',
    // 'gemini run'). These assert the verified real shapes:
    //   gemini: node.exe "...\@google\gemini-cli\bundle\gemini.js"
    //   codex:  node.exe "...\@openai\codex\bin\codex.js" exec
    // RED before the matcher fix (the literal-slash `/@google\/gemini-cli/` / `/@openai\/codex/` never matched
    // backslash, and `cliToolCommandPattern('gemini')` looked for a `\gemini\` dir that does not exist).
    it('detects gemini-cli from the REAL backslash/quoted entrypoint command line', () => {
      const cmd = 'node.exe "C:\\Users\\HP\\AppData\\Roaming\\npm\\node_modules\\@google\\gemini-cli\\bundle\\gemini.js"'
      expect((tracker as any).detectAIToolType('node.exe', cmd)).toBe('gemini-cli')
    })

    it('detects codex from the REAL backslash/quoted entrypoint command line', () => {
      const cmd = 'node.exe "C:\\Users\\HP\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex\\bin\\codex.js" exec'
      expect((tracker as any).detectAIToolType('node.exe', cmd)).toBe('codex')
    })

    it('detects codex from a quoted codex.exe launcher path (quote boundary)', () => {
      // source: finding #1 — the path-anchored boundary previously failed when the exe was immediately
      // followed by a closing quote; include `"` in the boundary so a quoted exe path still matches.
      expect((tracker as any).detectAIToolType('codex.exe', '"C:\\tools\\codex.exe" exec')).toBe('codex')
    })

    it('detects the versioned Codex native executable without admitting generic codex-prefixed binaries', () => {
      const nativeName = 'codex-native-resume-state-db-only-0.145.0.exe'
      expect((tracker as any).detectAIToolType(nativeName, `"C:\\tools\\${nativeName}"`)).toBe('codex')
      expect((tracker as any).detectAIToolType('codex-native-helper.exe', 'codex-native-helper.exe')).toBe('other')
      expect((tracker as any).detectAIToolType('codex-project-0.145.0.exe', 'codex-project-0.145.0.exe')).toBe('other')
    })

    it('detects gemini-cli from the @google\\gemini-cli package segment (backslash)', () => {
      const cmd = 'node "C:\\opt\\node_modules\\@google\\gemini-cli\\bundle\\gemini.js" --model gemini-1.5-pro'
      expect((tracker as any).detectAIToolType('node.exe', cmd)).toBe('gemini-cli')
    })
  })

  describe('getActiveTasks', () => {
    it('should return empty array initially', () => {
      expect(tracker.getActiveTasks()).toEqual([])
    })

    it('keeps all current sessions in inventory but returns only genuinely working tasks as active', () => {
      const now = Date.now()
      const makeTask = (id: string, monitorState: AITask['monitorState']): AITask => ({
        id,
        toolType: 'codex',
        pid: 7000 + Number(id.at(-1)),
        startTime: now - 60_000,
        status: { state: monitorState === 'idle' ? 'idle' : 'running', lastActivity: now },
        monitorState,
        metrics: { cpuHistory: [1], outputLineCount: 0, lastOutputTime: now, idleDuration: 0 }
      })
      ;(tracker as any).tasks.set('task-1', makeTask('task-1', 'coding'))
      ;(tracker as any).tasks.set('task-2', makeTask('task-2', 'idle'))
      ;(tracker as any).tasks.set('task-3', makeTask('task-3', 'awaiting-human'))

      expect(tracker.getAllTasks().map(task => task.id)).toEqual(['task-1', 'task-2', 'task-3'])
      expect(tracker.getActiveTasks().map(task => task.id)).toEqual(['task-1'])
    })
  })

  describe('session resource metrics', () => {
    it('leaves newly detected resources unavailable until the exact process tree is sampled', async () => {
      const now = Date.now()
      const capturedAt = now + 250
      const root = {
        pid: 7_050,
        ppid: 0,
        name: 'codex-native-resume-state-db-only-0.145.0.exe',
        command: 'codex-native-resume-state-db-only-0.145.0.exe',
        cpu: 2,
        memory: 50,
        status: 'running' as const,
        type: 'ai-tool' as const,
        startTime: now
      }
      const child = {
        pid: 7_051,
        ppid: root.pid,
        name: 'node.exe',
        command: 'codex worker',
        cpu: 7,
        memory: 150,
        status: 'running' as const,
        type: 'other' as const,
        startTime: now + 1
      }
      const started = vi.fn()
      tracker.on('task-started', started)

      const [created] = await tracker.scanForAITasks([root, child])

      expect(created).toBeDefined()
      expect(started).toHaveBeenCalledOnce()
      expect(created.metrics).toMatchObject({ cpuHistory: [], memoryHistory: [] })
      expect(created.metrics.currentCpu).toBeUndefined()
      expect(created.metrics.currentMemoryMB).toBeUndefined()
      expect(created.metrics.processCount).toBeUndefined()
      expect(created.metrics.resourceUpdatedAt).toBeUndefined()

      await tracker.refreshTaskStatuses([root, child], capturedAt)

      expect(tracker.getTaskById(created.id)?.metrics).toMatchObject({
        currentCpu: 9,
        currentMemoryMB: 200,
        processCount: 2,
        resourceSource: 'process-tree',
        resourceUpdatedAt: capturedAt
      })
    })

    it('aggregates current CPU and memory from the existing process-tree snapshot', async () => {
      const now = Date.now()
      const task: AITask = {
        id: 'task-tree-resources',
        toolType: 'codex',
        pid: 7100,
        startTime: now - 60_000,
        status: { state: 'running', lastActivity: now },
        monitorState: 'coding',
        everActive: true,
        metrics: { cpuHistory: [1], outputLineCount: 0, lastOutputTime: now, idleDuration: 0, outputRate: 100 }
      }
      ;(tracker as any).tasks.set(task.id, task)

      await (tracker as any).updateTaskStatuses([
        { pid: 7100, ppid: 0, name: 'codex.exe', command: 'codex', cpu: 2, memory: 50, status: 'running', type: 'ai-tool', startTime: task.startTime },
        { pid: 7101, ppid: 7100, name: 'node.exe', command: 'codex worker', cpu: 7, memory: 150, status: 'running', type: 'ai-tool', startTime: task.startTime },
        { pid: 7102, ppid: 7101, name: 'git.exe', command: 'git status', cpu: 3, memory: 25, status: 'running', type: 'other', startTime: task.startTime },
        { pid: 7200, ppid: 0, name: 'node.exe', command: 'unrelated', cpu: 99, memory: 999, status: 'running', type: 'other', startTime: task.startTime }
      ], now - 250)

      const updated = tracker.getTaskById(task.id)!
      expect(updated.metrics.currentCpu).toBe(12)
      expect(updated.metrics.currentMemoryMB).toBe(225)
      expect(updated.metrics.processCount).toBe(3)
      expect(updated.metrics.resourceSource).toBe('process-tree')
      expect(updated.metrics.resourceUpdatedAt).toBe(now - 250)
      expect(updated.metrics.cpuHistory.at(-1)).toBe(12)
      expect(updated.metrics.memoryHistory?.at(-1)).toBe(225)
    })

    it('keeps sustained Codex process-tree CPU as telemetry rather than working-state evidence', async () => {
      const now = Date.now()
      const makeTask = (id: string, pid: number): AITask => ({
        id,
        toolType: 'codex',
        pid,
        identitySource: 'process',
        startTime: now - 60_000,
        startMonotonic: performance.now() - 60_000,
        status: { state: 'running', lastActivity: now - 60_000 },
        monitorState: 'idle',
        metrics: {
          cpuHistory: [],
          outputLineCount: 0,
          lastOutputTime: now - 60_000,
          idleDuration: 60_000,
          outputRate: 0
        }
      })
      const treeTask = makeTask('codex-native-tree', 7150)
      const singleTask = makeTask('codex-single-process', 7160)
      ;(tracker as any).tasks.set(treeTask.id, treeTask)
      ;(tracker as any).tasks.set(singleTask.id, singleTask)
      ;(tracker as any).detectWindowTitlePattern = vi.fn().mockResolvedValue({
        isComplete: false,
        isError: false,
        hasPrompt: false
      })
      const processes = [
        { pid: 7150, ppid: 0, name: 'node.exe', command: 'node @openai/codex/bin/codex.js', cpu: 7, memory: 80, status: 'running', type: 'ai-tool', startTime: treeTask.startTime },
        { pid: 7151, ppid: 7150, name: 'codex.exe', command: 'codex run --native', cpu: 8, memory: 90, status: 'running', type: 'ai-tool', startTime: treeTask.startTime },
        { pid: 7160, ppid: 0, name: 'codex.exe', command: 'codex', cpu: 20, memory: 100, status: 'running', type: 'ai-tool', startTime: singleTask.startTime }
      ]

      await (tracker as any).updateTaskStatuses(processes)
      await (tracker as any).updateTaskStatuses(processes)
      expect(tracker.getTaskById(treeTask.id)?.everActive).not.toBe(true)
      expect(tracker.getTaskById(singleTask.id)?.everActive).not.toBe(true)

      await (tracker as any).updateTaskStatuses(processes)
      expect(tracker.getTaskById(treeTask.id)).toMatchObject({
        status: { state: 'idle', lastActivity: now - 60_000 },
        monitorState: 'idle',
        metrics: { processCount: 2 }
      })
      expect(tracker.getTaskById(treeTask.id)?.everActive).not.toBe(true)
      expect(tracker.getTaskById(treeTask.id)?.detectionSignals?.activeIndicators).not.toContain('activity_native_process')
      expect(tracker.getTaskById(treeTask.id)?.status.phase).toBeUndefined()
      expect(tracker.getTaskById(treeTask.id)?.status.phaseLabel).toBeUndefined()
      expect(tracker.getProgress(treeTask.id)?.phase).toBeUndefined()
      expect(tracker.getTaskById(singleTask.id)).toMatchObject({
        status: { state: 'idle', lastActivity: now - 60_000 },
        monitorState: 'idle',
        metrics: { processCount: 1 }
      })
      expect(tracker.getTaskById(singleTask.id)?.everActive).not.toBe(true)
      expect(tracker.getTaskById(singleTask.id)?.detectionSignals?.activeIndicators).not.toContain('activity_native_process')
      expect(tracker.getTaskById(singleTask.id)?.status.phase).toBeUndefined()
      expect(tracker.getTaskById(singleTask.id)?.status.phaseLabel).toBeUndefined()
      expect(tracker.getProgress(singleTask.id)?.phase).toBeUndefined()
    })
  })

  describe('CLI parser subscription', () => {
    it('feeds real parser progress into SignalCollector without replacing legacy signals', () => {
      const parser = new CLIOutputParser()
      const now = Date.now()
      const task: AITask = {
        id: 'codex-cli-real',
        toolType: 'codex',
        pid: 4321,
        startTime: now - 10_000,
        status: { state: 'running', lastActivity: now - 5_000 },
        monitorState: 'thinking',
        metrics: {
          cpuHistory: [3, 2, 1],
          outputLineCount: 0,
          lastOutputTime: now - 5_000,
          idleDuration: 5_000,
          outputRate: 0
        }
      }
      ;(tracker as any).tasks.set(task.id, task)

      tracker.subscribeToCliOutputParser(parser)
      parser.parseChunk({
        tool: 'codex',
        stream: 'stdout',
        instanceId: task.id,
        strategy: 'line',
        chunk: 'Step 3/4 running typecheck',
        observedAt: now
      })

      const updated = tracker.getTaskById(task.id)
      expect(updated?.detectionSignals?.activeIndicators).toContain('cli_parse')
      expect(updated?.detectionSignals?.signalContributions?.map(signal => signal.name)).toContain('terminal_keywords')
      expect(updated?.status.progressEstimate).toMatchObject({
        percentage: 75,
        phase: 'validating',
        confidence: 0.82,
        basis: 'explicit'
      })
      expect(tracker.getProgress(task.id)?.percentage).toBe(75)
    })

    it('archives a managed Codex completion after redacted structured progress', async () => {
      const now = Date.now()
      const pid = 6102
      const startTime = now - 10_000
      const sessionId = '22222222-2222-4222-8222-222222222222'
      tracker.setSessionHintProvider(() => [{
        source: 'managed-terminal', toolType: 'codex', managedSessionId: sessionId,
        pid, terminalPid: pid, processStartedAt: startTime,
      }])
      const [task] = await tracker.scanForAITasks([{
        pid, name: 'cmd.exe', command: 'cmd.exe', cpu: 0, memory: 16,
        startTime, startTimeReal: startTime, status: 'running', type: 'other',
      }], [])
      expect(task).toMatchObject({ pid, startTime, managedSessionId: sessionId, identitySource: 'managed-terminal' })

      const parser = new CLIOutputParser()
      tracker.subscribeToCliOutputParser(parser)
      const feed = (chunk: string, observedAt: number) => parser.parseChunk({
        chunk, tool: 'codex', stream: 'stdout', strategy: 'line', instanceId: task.id,
        sessionId, observedAt, exposeLine: false,
      })[0]

      feed('Step 1/0 running checks', now - 3)
      feed('Task completed successfully', now - 2)
      expect(task.everActive).not.toBe(true)
      expect(task.status.state).toBe('running')

      expect(feed('Step 1/2 running checks', now - 1)).toMatchObject({ eventType: 'progress', phase: 'validating', progress: 0.5 })
      const validating = {
        everActive: task.everActive, reason: task.everActiveReason, state: task.monitorState,
        estimate: task.status.progressEstimate, action: task.status.currentAction,
      }
      expect(feed('Task completed successfully', now)).toMatchObject({ eventType: 'completion', phase: 'completed' })
      const stateAfterCompletion = task.status.state

      const monotonic = vi.spyOn(performance, 'now').mockReturnValue(1_000)
      await tracker.scanForAITasks([], [])
      monotonic.mockReturnValue(5_001)
      await tracker.scanForAITasks([], [])

      expect(tracker.getHistory()).toEqual([expect.objectContaining({
        id: task.id, startTime, status: 'completed', terminationReason: 'completed',
        terminationEvidence: '[managed-terminal:completed]',
      })])
      expect(validating).toMatchObject({
        everActive: true, reason: 'cli-phase', state: 'validating',
        estimate: { percentage: 50, basis: 'explicit' }, action: '[managed-terminal:validating]',
      })
      expect(stateAfterCompletion).toBe('completed')
    })

    it('accepts only structured or trusted progress at the tracker boundary', () => {
      const now = Date.now()
      const task: AITask = {
        id: 'codex-trusted-progress-boundary',
        toolType: 'codex',
        pid: 4322,
        startTime: now - 10_000,
        status: { state: 'running', lastActivity: now - 5_000 },
        monitorState: 'thinking',
        metrics: {
          cpuHistory: [0],
          outputLineCount: 0,
          lastOutputTime: now - 5_000,
          idleDuration: 5_000,
          outputRate: 0
        }
      }
      ;(tracker as any).tasks.set(task.id, task)

      expect(tracker.ingestCliOutputEvent({
        tool: 'codex',
        stream: 'stdout',
        line: 'The report says progress: 42% while planning',
        progress: 0.42,
        confidence: 0.9,
        phase: 'working',
        observedAt: now,
        eventType: 'progress',
        rawSource: 'line',
        instanceId: task.id
      })).toBeNull()
      expect(task.status.progressEstimate).toBeUndefined()

      const trusted = tracker.ingestCliOutputEvent({
        tool: 'codex',
        stream: 'system',
        line: 'DEVHUB::MARKER::PROGRESS=42',
        progress: 0.42,
        confidence: 1,
        phase: 'working',
        observedAt: now + 1,
        eventType: 'progress',
        rawSource: 'shim',
        instanceId: task.id,
        payload: { field: 'PROGRESS', value: '42' }
      })
      expect(trusted?.status.progressEstimate).toMatchObject({
        percentage: 42,
        basis: 'explicit'
      })
    })

    it('preserves a structured CLI error through the tracker and archives it without title evidence', async () => {
      const now = Date.now()
      const task: AITask = {
        id: 'codex-cli-error',
        toolType: 'codex',
        pid: 4323,
        startTime: now - 10_000,
        status: { state: 'running', lastActivity: now - 1_000 },
        monitorState: 'coding',
        everActive: true,
        metrics: {
          cpuHistory: [0],
          outputLineCount: 0,
          lastOutputTime: now - 1_000,
          idleDuration: 1_000,
          outputRate: 0
        }
      }
      ;(tracker as any).tasks.set(task.id, task)
      ;(tracker as any).detectWindowTitlePattern = vi.fn().mockResolvedValue({
        isComplete: false,
        isError: false,
        hasPrompt: false
      })

      expect(tracker.ingestCliOutputEvent({
        tool: 'codex',
        stream: 'stderr',
        line: 'Error: build failed',
        progress: null,
        confidence: 0.9,
        phase: 'error',
        observedAt: now,
        eventType: 'error',
        rawSource: 'line',
        instanceId: task.id
      })).toMatchObject({
        status: { state: 'error', currentAction: 'Error: build failed' },
        monitorState: 'error'
      })

      await (tracker as any).updateTaskStatuses([{
        pid: task.pid,
        name: 'node.exe',
        command: 'codex',
        cpu: 0,
        memory: 80,
        startTime: task.startTime
      }])

      expect(tracker.getTaskById(task.id)).toBeUndefined()
      expect(tracker.getHistory()[0]).toMatchObject({
        id: task.id,
        status: 'error',
        terminationReason: 'error'
      })
    })

    it('allows real retry progress events to reset an active task to zero percent', () => {
      const now = Date.now()
      const task: AITask = {
        id: 'codex-retry-reset',
        toolType: 'codex',
        pid: 9876,
        startTime: now - 20_000,
        status: {
          state: 'running',
          lastActivity: now - 1_000,
          progressEstimate: {
            percentage: 82,
            phase: 'coding',
            phaseLabel: '编码中...',
            elapsed: 19_000,
            confidence: 0.8
          }
        },
        monitorState: 'coding',
        metrics: {
          cpuHistory: [8, 6, 4],
          outputLineCount: 18,
          lastOutputTime: now - 1_000,
          idleDuration: 1_000,
          outputRate: 1.5
        }
      }
      ;(tracker as any).tasks.set(task.id, task)

      const updated = tracker.ingestCliOutputEvent({
        tool: 'codex',
        stream: 'system',
        line: 'csv task-progress codex-retry-reset',
        progress: 0,
        confidence: 0.95,
        phase: 'working',
        observedAt: now,
        eventType: 'progress_pct',
        rawSource: 'line',
        instanceId: task.id,
        sessionId: 'retry-reset-session',
        payload: {
          source: 'csv-launch',
          kind: 'task-progress',
          taskId: task.id,
          reason: 'task-retry'
        }
      })

      expect(updated?.status.progressEstimate).toMatchObject({
        percentage: 0,
        phase: 'coding',
        confidence: 0.95,
        basis: 'explicit'
      })
      expect(tracker.getProgress(task.id)?.percentage).toBe(0)
    })

    it('lets a current CLI prompt replace historical working progress with waiting-input', () => {
      const now = Date.now()
      const task: AITask = {
        id: 'codex-current-prompt',
        toolType: 'codex',
        pid: 9988,
        startTime: now - 20_000,
        status: { state: 'running', lastActivity: now - 1_000 },
        monitorState: 'coding',
        everActive: true,
        metrics: {
          cpuHistory: [4, 3, 2],
          outputLineCount: 4,
          lastOutputTime: now - 1_000,
          idleDuration: 1_000,
          outputRate: 0
        }
      }
      ;(tracker as any).tasks.set(task.id, task)

      tracker.ingestCliOutputEvent({
        tool: 'codex',
        stream: 'stdout',
        line: 'Step 3/4 running typecheck',
        progress: 0.75,
        confidence: 0.82,
        phase: 'validating',
        observedAt: now,
        eventType: 'progress',
        rawSource: 'line',
        instanceId: task.id
      })
      const waiting = tracker.ingestCliOutputEvent({
        tool: 'codex',
        stream: 'stdout',
        line: 'Waiting for input',
        progress: null,
        confidence: 0.9,
        phase: 'waiting-input',
        observedAt: now + 1,
        eventType: 'waiting-input',
        rawSource: 'line',
        instanceId: task.id
      })

      expect(waiting).toMatchObject({
        monitorState: 'waiting-input',
        status: {
          state: 'waiting',
          currentAction: 'Waiting for input',
          progressEstimate: { percentage: 0 }
        }
      })
      expect(waiting?.status.phase).toBeUndefined()
      expect(waiting?.status.phaseLabel).toBeUndefined()
      expect(waiting?.status.progressEstimate?.phase).toBeUndefined()
      expect(waiting?.detectionSignals?.phaseConfidence).toBe(0)

      const idle = tracker.ingestCliOutputEvent({
        tool: 'codex',
        stream: 'stdout',
        line: 'Ready',
        progress: 0,
        confidence: 0.9,
        phase: 'idle',
        observedAt: now + 2,
        eventType: 'unknown',
        rawSource: 'line',
        instanceId: task.id
      })
      expect(idle?.monitorState).toBe('idle')
      expect(idle?.status.phase).toBeUndefined()
      expect(idle?.status.progressEstimate?.phase).toBeUndefined()
    })

    it('keeps task state aligned with fresh CLI activity when CPU is quiet', async () => {
      const now = Date.now()
      const task: AITask = {
        id: 'codex-fresh-cli-low-cpu',
        toolType: 'codex',
        pid: 9989,
        startTime: now - 120_000,
        status: { state: 'waiting', lastActivity: now - 60_000 },
        monitorState: 'idle',
        metrics: {
          cpuHistory: [0, 0, 0, 0, 0],
          outputLineCount: 0,
          lastOutputTime: now - 60_000,
          idleDuration: 60_000,
          outputRate: 0
        }
      }
      ;(tracker as any).tasks.set(task.id, task)
      ;(tracker as any).detectWindowTitlePattern = vi.fn().mockResolvedValue({
        isComplete: false,
        isError: false,
        hasPrompt: false
      })

      tracker.ingestCliOutputEvent({
        tool: 'codex',
        stream: 'stdout',
        line: 'Editing files',
        progress: null,
        confidence: 0.9,
        phase: 'working',
        observedAt: now,
        eventType: 'phase_marker',
        rawSource: 'line',
        instanceId: task.id
      })

      const process = {
        pid: task.pid,
        name: 'node.exe',
        command: 'codex',
        cpu: 0,
        memory: 80,
        startTime: task.startTime,
        status: 'running' as const,
        type: 'ai-tool' as const
      }
      await (tracker as any).updateTaskStatuses([process])
      await (tracker as any).updateTaskStatuses([process])

      expect(tracker.getTaskById(task.id)).toMatchObject({
        monitorState: 'coding',
        status: { state: 'coding' }
      })
    })

    it('feeds Gemini stdout parser state into the SignalCollector cli_parse channel', () => {
      const parser = new CLIOutputParser()
      const now = Date.now()
      const task: AITask = {
        id: 'gemini-cli-real',
        toolType: 'gemini-cli',
        pid: 5432,
        startTime: now - 8_000,
        status: { state: 'running', lastActivity: now - 4_000 },
        monitorState: 'thinking',
        metrics: {
          cpuHistory: [4, 3, 2],
          outputLineCount: 0,
          lastOutputTime: now - 4_000,
          idleDuration: 4_000,
          outputRate: 0
        }
      }
      ;(tracker as any).tasks.set(task.id, task)

      tracker.subscribeToCliOutputParser(parser)
      parser.parseChunk({
        tool: 'gemini',
        stream: 'stdout',
        instanceId: task.id,
        strategy: 'line',
        chunk: 'Thinking...',
        observedAt: now
      })

      const updated = tracker.getTaskById(task.id)
      expect(updated?.detectionSignals?.activeIndicators).toContain('cli_parse')
      expect(updated?.detectionSignals?.signalContributions?.map(signal => signal.name)).toContain('terminal_keywords')
      expect(updated?.status.currentAction).toBe('Thinking...')
      expect(updated?.status.progressEstimate).toMatchObject({
        percentage: 0,
        confidence: 0.85,
        basis: 'none'
      })
      expect(tracker.getProgress(task.id)?.percentage).toBe(0)
    })

    it('suppresses direct CLI completion until the task has emitted an active phase', () => {
      const now = Date.now()
      const stateFlipLog = vi.fn()
      tracker.setDetectionDependencies({ stateFlipLog })
      const task: AITask = {
        id: 'gemini-cli-startup-completion',
        toolType: 'gemini-cli',
        pid: 6543,
        startTime: now - 2_000,
        status: { state: 'running', lastActivity: now - 1_000 },
        monitorState: 'initializing',
        metrics: {
          cpuHistory: [0, 0],
          outputLineCount: 0,
          lastOutputTime: now - 1_000,
          idleDuration: 1_000,
          outputRate: 0
        }
      }
      ;(tracker as any).tasks.set(task.id, task)

      const suppressed = tracker.ingestCliOutputEvent({
        tool: 'gemini',
        stream: 'stdout',
        line: 'Ready',
        progress: 1,
        confidence: 0.95,
        phase: 'completed',
        observedAt: now,
        eventType: 'completion',
        rawSource: 'line',
        instanceId: task.id
      })

      expect(suppressed?.status.state).toBe('running')
      expect(suppressed?.everActive).not.toBe(true)
      expect(suppressed?.detectionSignals?.activeIndicators).toContain('SUPPRESS_FALSE_COMPLETE')
      expect((tracker as any).getCliParseSignal(task)).toBeUndefined()
      expect(stateFlipLog).not.toHaveBeenCalledWith(expect.objectContaining({
        trigger: 'cli_ever_active_gate'
      }))

      tracker.ingestCliOutputEvent({
        tool: 'gemini',
        stream: 'stdout',
        line: 'Thinking...',
        progress: 0.25,
        confidence: 0.9,
        phase: 'thinking',
        observedAt: now + 1,
        eventType: 'phase_marker',
        rawSource: 'line',
        instanceId: task.id
      })

      expect(task.everActive).toBe(true)
      expect(task.everActiveReason).toBe('cli-phase')

      const completed = tracker.ingestCliOutputEvent({
        tool: 'gemini',
        stream: 'stdout',
        line: 'Done',
        progress: 1,
        confidence: 0.95,
        phase: 'completed',
        observedAt: now + 2,
        eventType: 'completion',
        rawSource: 'line',
        instanceId: task.id
      })

      expect(completed?.status.state).toBe('completed')
      expect(completed?.status.progressEstimate).toMatchObject({
        percentage: 100,
        basis: 'terminal-state'
      })
    })
  })

  describe('getTaskById', () => {
    it('should return undefined for non-existent task', () => {
      const task = tracker.getTaskById('non-existent-id')
      expect(task).toBeUndefined()
    })
  })

  describe('getHistory', () => {
    it('should return empty array initially', () => {
      expect(tracker.getHistory()).toEqual([])
    })

    it('should respect limit parameter with empty history', () => {
      expect(tracker.getHistory(5)).toEqual([])
    })

    it('should persist alias and window handle in history when a task completes', () => {
      const now = Date.now()
      ;(tracker as any).tasks.set('task-1', {
        id: 'task-1',
        toolType: 'codex',
        pid: 4321,
        alias: '前端',
        windowHwnd: 2048,
        startTime: now - 1000,
        status: { state: 'running', lastActivity: now },
        monitorState: 'thinking',
        metrics: {
          cpuHistory: [],
          outputLineCount: 0,
          lastOutputTime: now,
          idleDuration: 0
        }
      } satisfies Partial<AITask>)

      ;(tracker as any).completeTask('task-1', 'completed')

      expect(tracker.getHistory()[0]).toMatchObject({
        id: 'task-1',
        taskAlias: '前端',
        windowHwnd: 2048,
        status: 'completed'
      })
    })

    it('derives completion identity from the task generation and terminal transition', () => {
      const completedAt = 1_700_000_010_000
      const startedAt = completedAt - 1_000
      vi.spyOn(Date, 'now').mockReturnValue(completedAt)
      const seed = (target: AITaskTracker): void => {
        ;(target as any).tasks.set('stable-task', {
          id: 'stable-task',
          toolType: 'codex',
          pid: 4322,
          startTime: startedAt,
          status: { state: 'running', lastActivity: completedAt },
          monitorState: 'thinking',
          metrics: {
            cpuHistory: [],
            outputLineCount: 0,
            lastOutputTime: completedAt,
            idleDuration: 0
          }
        } satisfies Partial<AITask>)
      }

      seed(tracker)
      ;(tracker as any).completeTask('stable-task', 'completed')
      const firstEventId = tracker.getHistory()[0]?.completionEventId

      const recreated = new AITaskTracker(mockProcessScanner)
      seed(recreated)
      ;(recreated as any).completeTask('stable-task', 'completed')
      expect(recreated.getHistory()[0]?.completionEventId).toBe(firstEventId)

      vi.mocked(Date.now).mockReturnValue(completedAt + 1)
      const later = new AITaskTracker(mockProcessScanner)
      seed(later)
      ;(later as any).completeTask('stable-task', 'completed')
      expect(later.getHistory()[0]?.completionEventId).not.toBe(firstEventId)
    })
  })

  describe('getStatistics', () => {
    it('should return correct initial statistics', () => {
      const stats = tracker.getStatistics()

      expect(stats.totalTasks).toBe(0)
      expect(stats.completedTasks).toBe(0)
      expect(stats.errorTasks).toBe(0)
      expect(stats.avgDuration).toBe(0)
      expect(stats.byTool).toBeDefined()
      expect(stats.byTool['codex']).toBe(0)
      expect(stats.byTool['claude-code']).toBe(0)
      expect(stats.byTool['gemini-cli']).toBe(0)
    })

    it('counts current inventory, working sessions, history, and live resources consistently', () => {
      const now = Date.now()
      ;(tracker as any).tasks.set('working', {
        id: 'working', toolType: 'codex', pid: 8001, startTime: now - 1000,
        status: { state: 'running', lastActivity: now }, monitorState: 'coding',
        metrics: { cpuHistory: [6], currentCpu: 6, currentMemoryMB: 300, outputLineCount: 0, lastOutputTime: now, idleDuration: 0 }
      } satisfies Partial<AITask>)
      ;(tracker as any).tasks.set('idle', {
        id: 'idle', toolType: 'claude-code', pid: 8002, startTime: now - 1000,
        status: { state: 'idle', lastActivity: now }, monitorState: 'idle',
        metrics: { cpuHistory: [2], currentCpu: 2, currentMemoryMB: 100, outputLineCount: 0, lastOutputTime: now, idleDuration: 0 }
      } satisfies Partial<AITask>)
      ;(tracker as any).history.push({
        id: 'done', toolType: 'codex', startTime: now - 2000, endTime: now - 1000,
        duration: 1000, status: 'completed'
      })

      expect(tracker.getStatistics()).toMatchObject({
        totalTasks: 3,
        currentTasks: 2,
        workingTasks: 1,
        idleTasks: 1,
        historyTasks: 1,
        completedTasks: 1,
        errorTasks: 0,
        avgDuration: 1000,
        currentCpu: 8,
        averageCpu: 4,
        currentMemoryMB: 400,
        averageMemoryMB: 200,
        byTool: { codex: 2, 'claude-code': 1 }
      })
    })
  })

  describe('calculateVariance', () => {
    it('should calculate variance correctly', () => {
      const values = [1, 2, 3, 4, 5]
      const variance = calculateVariance(values)
      expect(variance).toBe(2)
    })

    it('should return 0 for empty array', () => {
      const variance = calculateVariance([])
      expect(variance).toBe(0)
    })

    it('should return 0 for single value', () => {
      const variance = calculateVariance([5])
      expect(variance).toBe(0)
    })

    it('should return 0 for uniform values', () => {
      const variance = calculateVariance([5, 5, 5, 5])
      expect(variance).toBe(0)
    })
  })

  describe('determineState', () => {
    it('should keep the current state when score exceeds threshold before confirmation', () => {
      const task: AITask = {
        id: 'test',
        toolType: 'claude-code',
        pid: 1234,
        startTime: Date.now(),
        status: { state: 'running', lastActivity: Date.now() },
        metrics: {
          cpuHistory: [0.5, 0.3, 0.2],
          outputLineCount: 0,
          lastOutputTime: Date.now(),
          idleDuration: 0
        }
      }

      const state = (tracker as any).determineState(task, 0.8)
      expect(state).toBe('running')
    })

    it('should move idle high-confidence candidates back to waiting during confirmation', () => {
      const task: AITask = {
        id: 'test',
        toolType: 'claude-code',
        pid: 1234,
        startTime: Date.now(),
        status: { state: 'idle', lastActivity: Date.now() - 60000 },
        metrics: {
          cpuHistory: [0.2, 0.1, 0.2],
          outputLineCount: 0,
          lastOutputTime: Date.now(),
          idleDuration: 60000
        }
      }

      const state = (tracker as any).determineState(task, 0.8)
      expect(state).toBe('waiting')
    })

    it('should keep CPU-only activity as telemetry instead of inferring coding', () => {
      const lastActivity = Date.now() - 30_000
      const task: AITask = {
        id: 'test',
        toolType: 'claude-code',
        pid: 1234,
        startTime: Date.now(),
        status: { state: 'running', lastActivity },
        metrics: {
          cpuHistory: [50, 60, 70],
          outputLineCount: 0,
          lastOutputTime: Date.now(),
          idleDuration: 0
        }
      }

      const state = (tracker as any).determineState(task, 0.3)
      expect(state).toBe('waiting')
      expect(task.status.lastActivity).toBe(lastActivity)
    })

    it('should return waiting when idle for too long', () => {
      const task: AITask = {
        id: 'test',
        toolType: 'claude-code',
        pid: 1234,
        startTime: Date.now(),
        status: { state: 'running', lastActivity: Date.now() - 10000 },
        metrics: {
          cpuHistory: [1, 1, 1],
          outputLineCount: 0,
          lastOutputTime: Date.now(),
          idleDuration: 10000
        }
      }

      const state = (tracker as any).determineState(task, 0.3)
      expect(state).toBe('waiting')
    })

    it('should return waiting when CPU is low and idle duration is short', () => {
      const task: AITask = {
        id: 'test',
        toolType: 'claude-code',
        pid: 1234,
        startTime: Date.now(),
        status: { state: 'running', lastActivity: Date.now() },
        metrics: {
          cpuHistory: [1, 1, 1],
          outputLineCount: 0,
          lastOutputTime: Date.now(),
          idleDuration: 1000
        }
      }

      const state = (tracker as any).determineState(task, 0.3)
      expect(state).toBe('waiting')
    })

    it('should only score child process exits after a real child was observed', () => {
      const now = Date.now()

      expect((tracker as any).updateChildProcessEvidence('task', new Set<number>(), now)).toBe(false)
      expect((tracker as any).hasRecentChildProcessExit('task', now)).toBe(false)
      expect((tracker as any).updateChildProcessEvidence('task', new Set<number>([2222]), now + 1)).toBe(false)
      expect((tracker as any).updateChildProcessEvidence('task', new Set<number>(), now + 2)).toBe(true)
      expect((tracker as any).hasRecentChildProcessExit('task', now + 1000)).toBe(true)
      expect((tracker as any).hasRecentChildProcessExit('task', now + 20000)).toBe(false)
    })

    it('should use a missing-process grace window and cancel exits without completion evidence', () => {
      vi.useFakeTimers()
      try {
        const now = new Date('2026-04-25T00:00:00.000Z')
        vi.setSystemTime(now)
        const task: AITask = {
          id: 'missing-task',
          toolType: 'claude-code',
          pid: 1234,
          startTime: Date.now() - 10000,
          status: { state: 'running', lastActivity: Date.now() - 1000 },
          metrics: {
            cpuHistory: [1, 1, 1],
            outputLineCount: 0,
            lastOutputTime: Date.now() - 1000,
            idleDuration: 1000,
            outputRate: 0
          }
        }

        ;(tracker as any).tasks.set(task.id, task)

        // source: finding #31 — the grace-window elapsed is measured on the MONOTONIC clock (4th arg),
        // not Date.now(); drive the monotonic source forward to mature the window.
        const wallNow = Date.now()
        const mono0 = 100_000
        expect((tracker as any).finalizeMissingTaskIfStable(task.id, task, wallNow, mono0)).toBe(false)
        expect(tracker.getActiveTasks()).toHaveLength(1)
        expect((tracker as any).finalizeMissingTaskIfStable(task.id, task, wallNow + 5000, mono0 + 5000)).toBe(true)
        expect(tracker.getHistory()[0].status).toBe('cancelled')
      } finally {
        vi.useRealTimers()
      }
    })

    it('finalizes the missing task on monotonic grace even when the wall clock jumps BACKWARD (#31 MONOTONIC-CLOCK)', () => {
      vi.useFakeTimers()
      try {
        vi.setSystemTime(new Date('2026-04-25T00:00:00.000Z'))
        const task: AITask = {
          id: 'missing-task-clockjump',
          toolType: 'claude-code',
          pid: 9876,
          startTime: Date.now() - 10000,
          status: { state: 'running', lastActivity: Date.now() - 1000 },
          metrics: {
            cpuHistory: [1, 1, 1],
            outputLineCount: 0,
            lastOutputTime: Date.now() - 1000,
            idleDuration: 1000,
            outputRate: 0
          }
        }
        ;(tracker as any).tasks.set(task.id, task)

        const wallNow = Date.now()
        const mono0 = 500_000
        // arm the missing-process evidence at monotonic mono0
        expect((tracker as any).finalizeMissingTaskIfStable(task.id, task, wallNow, mono0)).toBe(false)
        // wall clock jumps BACKWARD 60s (NTP/manual), but monotonic has advanced past graceMs:
        // with the old wall-clock logic (now - missingSince = -60000 < graceMs) it would NOT finalize.
        expect((tracker as any).finalizeMissingTaskIfStable(task.id, task, wallNow - 60_000, mono0 + 5000)).toBe(true)
        expect(tracker.getHistory().some(h => h.id === task.id)).toBe(true)
      } finally {
        vi.useRealTimers()
      }
    })

    it('should complete missing processes only when completion evidence was already captured', () => {
      // source: 01-spec §3.2/§3.6 — a task that genuinely worked (everActive) and reached validating
      // with completion evidence is finalized completed on process exit (terminationReason=completed).
      const task: AITask = {
        id: 'completed-missing-task',
        toolType: 'claude-code',
        pid: 1234,
        startTime: Date.now() - 10000,
        status: { state: 'running', lastActivity: Date.now() - 10000, currentAction: 'completed successfully' },
        monitorState: 'validating',
        everActive: true,
        everActiveReason: 'cpu-active',
        metrics: {
          cpuHistory: [0.5, 0.3, 0.2],
          outputLineCount: 0,
          lastOutputTime: Date.now() - 10000,
          idleDuration: 10000,
          outputRate: 0
        },
        detectionSignals: {
          completionScore: 0.85,
          phaseConfidence: 0.9,
          activeIndicators: ['cpu_idle', 'low_output_rate', 'prompt_detected'],
          inConfirmationWindow: true,
          confirmationRemainingMs: 1000
        }
      }

      ;(tracker as any).tasks.set(task.id, task)
      // missing for 5000ms of MONOTONIC time (#31): seed the monotonic stamp + advance the monotonic now.
      ;(tracker as any)._missingProcessEvidence.set(task.id, { missingSinceMonotonic: 1_000 })

      expect((tracker as any).finalizeMissingTaskIfStable(task.id, task, Date.now(), 6_000)).toBe(true)
      const history = tracker.getHistory()[0]
      expect(history.status).toBe('completed')
      expect(history.terminationReason).toBe('completed')
    })

    it('should NOT complete a never-active task on process exit even with a high completion score (everActive gate)', () => {
      // source: 01-spec §3.2/§3.6 — a never-active idle-at-startup task that vanishes is classified
      // killed (not completed), because the ever-active gate forbids completion without genuine work.
      const task: AITask = {
        id: 'never-active-missing-task',
        toolType: 'gemini-cli',
        pid: 4242,
        startTime: Date.now() - 10000,
        status: { state: 'running', lastActivity: Date.now() - 9000, currentAction: 'gemini>' },
        monitorState: 'idle',
        metrics: {
          cpuHistory: [0.2, 0.1, 0.2],
          outputLineCount: 0,
          lastOutputTime: Date.now() - 9000,
          idleDuration: 9000,
          outputRate: 0
        },
        detectionSignals: {
          completionScore: 0.9,
          phaseConfidence: 0.9,
          activeIndicators: ['cpu_idle', 'low_output_rate', 'prompt_detected', 'terminal_keywords'],
          inConfirmationWindow: false
        }
      }

      ;(tracker as any).tasks.set(task.id, task)
      // missing for 5000ms of MONOTONIC time (#31): seed the monotonic stamp + advance the monotonic now.
      ;(tracker as any)._missingProcessEvidence.set(task.id, { missingSinceMonotonic: 1_000 })

      expect((tracker as any).finalizeMissingTaskIfStable(task.id, task, Date.now(), 6_000)).toBe(true)
      const history = tracker.getHistory()[0]
      expect(history.status).not.toBe('completed')
      expect(history.terminationReason).toBe('killed')
    })

    it('does not complete a missing validating task without independent completion evidence', () => {
      // source: 01-spec §3.2/§3.6 — validating is a confirmation/intermediate state, not durable
      // completion evidence. A task that worked, entered validation, then lost its process without a
      // completion phrase or threshold-crossing score must finalize as killed rather than completed.
      const task: AITask = {
        id: 'validating-without-completion-evidence',
        toolType: 'claude-code',
        pid: 5252,
        startTime: Date.now() - 10000,
        status: { state: 'running', lastActivity: Date.now() - 5000, currentAction: 'running final checks' },
        monitorState: 'validating',
        everActive: true,
        everActiveReason: 'cpu-active',
        metrics: {
          cpuHistory: [0.5, 0.3, 0.2],
          outputLineCount: 10,
          lastOutputTime: Date.now() - 5000,
          idleDuration: 5000,
          outputRate: 0
        },
        detectionSignals: {
          completionScore: 0.2,
          phaseConfidence: 0.6,
          activeIndicators: ['cpu_idle'],
          inConfirmationWindow: true,
          confirmationRemainingMs: 1000
        },
        contentSignal: {
          available: true,
          progress: null,
          confidence: 0.4,
          spinnerPresent: false,
          excerpt: 'running final checks\nclaude>',
          observedAt: Date.now() - 1000
        }
      }

      ;(tracker as any).tasks.set(task.id, task)
      ;(tracker as any)._missingProcessEvidence.set(task.id, { missingSinceMonotonic: 1_000 })

      expect((tracker as any).finalizeMissingTaskIfStable(task.id, task, Date.now(), 6_000)).toBe(true)
      const history = tracker.getHistory()[0]
      expect(history.status).not.toBe('completed')
      expect(history.terminationReason).toBe('killed')
    })
  })

  describe('observability contracts', () => {
    it('should return null confidence reports for unknown tasks', () => {
      expect(tracker.getConfidenceReport('missing-task')).toBeNull()
    })

    it('should expose confidence report details for active tasks', () => {
      const now = Date.now()
      const task: AITask = {
        id: 'confidence-task',
        toolType: 'codex',
        pid: 1234,
        startTime: now - 10000,
        status: { state: 'waiting', lastActivity: now - 5000 },
        monitorState: 'validating',
        metrics: {
          cpuHistory: [0.2, 0.1, 0.2],
          outputLineCount: 12,
          lastOutputTime: now - 5000,
          idleDuration: 5000,
          outputRate: 0
        },
        detectionSignals: {
          completionScore: 0.82,
          phaseConfidence: 0.71,
          activeIndicators: ['cpu_idle', 'prompt_detected'],
          inConfirmationWindow: true,
          confirmationRemainingMs: 2500
        }
      }

      ;(tracker as any).tasks.set(task.id, task)

      const report = tracker.getConfidenceReport(task.id)

      expect(report).toMatchObject({
        taskKey: task.id,
        taskId: task.id,
        toolType: 'codex',
        state: 'waiting',
        monitorState: 'validating',
        completionScore: 0.82,
        threshold: 0.80,
        phaseConfidence: 0.71,
        activeIndicators: ['cpu_idle', 'prompt_detected'],
        inConfirmationWindow: true,
        confirmationRemainingMs: 2500
      })
      expect(report?.narrative).toContain('cpu_idle, prompt_detected')
      expect(report?.updatedAt).toBeGreaterThanOrEqual(now)
    })

    it('should expose bounded state history with task keys and monitor state', () => {
      const now = Date.now()
      const task: AITask = {
        id: 'history-task',
        toolType: 'claude-code',
        pid: 1234,
        startTime: now - 10000,
        status: { state: 'running', lastActivity: now },
        monitorState: 'validating',
        metrics: {
          cpuHistory: [],
          outputLineCount: 0,
          lastOutputTime: now,
          idleDuration: 0
        }
      }

      ;(tracker as any).tasks.set(task.id, task)
      ;(tracker as any).recordTimelineEntry(task.id, 'running', 'started')
      ;(tracker as any).recordTimelineEntry(task.id, 'waiting', 'idle evidence')
      ;(tracker as any).recordTimelineEntry(task.id, 'completed', 'confirmed')

      const history = tracker.getStateHistory(task.id, 2)

      expect(history).toHaveLength(2)
      expect(history.map(entry => entry.status)).toEqual(['waiting', 'completed'])
      expect(history.every(entry => entry.taskKey === task.id)).toBe(true)
      expect(history.every(entry => entry.monitorState === 'validating')).toBe(true)
    })

    it('should round-trip tool profile thresholds and signal weights', () => {
      const signalWeights = {
        terminalKeywords: 0.31,
        cpuIdle: 0.21,
        lowOutputRate: 0.16,
        promptDetected: 0.11,
        childProcessExit: 0.17,
        timeThreshold: 0.04
      }

      const updated = tracker.setToolProfile('codex', {
        completionKeywords: ['Task done'],
        errorKeywords: ['Task failed'],
        promptPatterns: ['^ready$'],
        cpuBaselineThreshold: 7,
        confirmationWindowMs: 12000,
        signalWeights,
        minHoldMs: { validating: 12000 }
      })

      expect(updated).toBe(true)
      expect(tracker.getToolProfile('codex')).toMatchObject({
        toolType: 'codex',
        completionKeywords: ['Task done'],
        errorKeywords: ['Task failed'],
        promptPatterns: ['^ready$'],
        cpuBaselineThreshold: 7,
        confirmationWindowMs: 12000,
        signalWeights,
        minHoldMs: { validating: 12000 }
      })

      const config = (tracker as any).config
      expect(config.outputPatternWeight).toBe(signalWeights.terminalKeywords)
      expect(config.cpuIdleWeight).toBe(signalWeights.cpuIdle)
      expect(config.cursorWaitWeight).toBe(signalWeights.lowOutputRate)
      expect(config.promptDetectionWeight).toBe(signalWeights.promptDetected)
      expect(config.childProcessWeight).toBe(signalWeights.childProcessExit)
      expect(config.timeThresholdWeight).toBe(signalWeights.timeThreshold)
    })

    it('should reject unregistered tool profiles without changing global weights', () => {
      const before = tracker.getToolProfile('codex')?.signalWeights

      const updated = tracker.setToolProfile('other', {
        signalWeights: {
          terminalKeywords: 0.9,
          cpuIdle: 0.9,
          lowOutputRate: 0.9,
          promptDetected: 0.9,
          childProcessExit: 0.9,
          timeThreshold: 0.9
        }
      })

      expect(updated).toBe(false)
      expect(tracker.getToolProfile('codex')?.signalWeights).toEqual(before)
      expect(tracker.getToolProfile('other')).toBeNull()
    })
  })
  describe('recordCompletionOracleEvent', () => {
    it('should record a real Claude hook completion into history and confidence reports', () => {
      const event: AICompletionOracleEvent = {
        alias: 'p4-active',
        completedAt: Date.now(),
        hookEventName: 'Stop',
        source: 'claude-code-hook',
        cwd: 'D:/Desktop/CREATOR ONE/devhub',
        sessionId: 'session-real-1',
        taskKey: 'task-real-1',
        transcriptPath: 'D:/Desktop/CREATOR ONE/devhub/.claude/transcript.jsonl'
      }

      const record = tracker.recordCompletionOracleEvent(event)

      expect(record).not.toBeNull()
      expect(record?.history).toMatchObject({
        id: `oracle:p4-active:task-real-1:${event.completedAt}:Stop`,
        toolType: 'claude-code',
        status: 'completed',
        taskAlias: 'p4-active',
        endTime: event.completedAt
      })
      expect(tracker.getHistory()).toHaveLength(1)

      const report = tracker.getConfidenceReport(record?.history.id ?? '')
      expect(report).not.toBeNull()
      expect(report?.completionScore).toBe(1)
      expect(report?.signalContributions?.filter(item => item.weightedContribution > 0)).toHaveLength(3)
      expect(report?.activeIndicators).toEqual(['terminal_keywords', 'child_process_exit', 'time_threshold'])
    })

    it('should deduplicate an exact replay while preserving later turns in the same session', () => {
      const event: AICompletionOracleEvent = {
        alias: 'p4-active',
        completedAt: Date.now(),
        hookEventName: 'Stop',
        source: 'claude-code-hook',
        sessionId: 'session-real-2'
      }

      const first = tracker.recordCompletionOracleEvent(event)
      const replay = tracker.recordCompletionOracleEvent({ ...event })
      const later = tracker.recordCompletionOracleEvent({ ...event, completedAt: event.completedAt + 1000 })

      expect(first?.history.id).toBe(`oracle:p4-active:session-real-2:${event.completedAt}:Stop`)
      expect(replay?.history.id).toBe(first?.history.id)
      expect(later?.history.id).toBe(`oracle:p4-active:session-real-2:${event.completedAt + 1000}:Stop`)
      expect(tracker.getHistory()).toHaveLength(2)
      expect(tracker.getConfidenceReport('oracle:session-real-2')).toBe(later?.confidenceReport)
    })

    it('keeps oracle completion identity stable across tracker recreation and separates later completions', () => {
      const event: AICompletionOracleEvent = {
        alias: 'p4-active',
        completedAt: 1_700_000_000_000,
        hookEventName: 'Stop',
        source: 'claude-code-hook',
        sessionId: 'session-restart-stable'
      }

      const firstEventId = tracker.recordCompletionOracleEvent(event)?.history.completionEventId
      tracker.cleanup()
      tracker = new AITaskTracker(mockProcessScanner)
      const replayEventId = tracker.recordCompletionOracleEvent({ ...event })?.history.completionEventId
      const laterEventId = tracker.recordCompletionOracleEvent({
        ...event,
        completedAt: event.completedAt + 1
      })?.history.completionEventId

      expect(firstEventId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
      expect(replayEventId).toBe(firstEventId)
      expect(laterEventId).not.toBe(firstEventId)
    })

    it('should reject malformed oracle events without mutating history', () => {
      expect(tracker.recordCompletionOracleEvent({
        alias: '   ',
        completedAt: Date.now(),
        hookEventName: 'Stop',
        source: 'claude-code-hook'
      })).toBeNull()

      expect(tracker.getHistory()).toEqual([])
    })
  })

  describe('bounded runtime retention', () => {
    it('bounds unmatched CLI parser signals without evicting the newest evidence', () => {
      for (let index = 0; index < 600; index += 1) {
        tracker.ingestCliOutputEvent({
          tool: 'codex',
          stream: 'stdout',
          line: `Working ${index}`,
          progress: null,
          confidence: 1,
          phase: 'working',
          observedAt: Date.now(),
          eventType: 'phase_marker',
          rawSource: 'line',
          instanceId: `orphan-${index}`
        })
      }

      const signals = (tracker as any)._cliParseSignals as Map<string, unknown>
      expect(signals.size).toBe(512)
      expect(signals.has('orphan-0')).toBe(false)
      expect(signals.has('orphan-599')).toBe(true)
    })

    it('bounds completion history together with timelines and oracle aliases', () => {
      const completedAt = 1_700_000_000_000
      for (let index = 0; index < 1_005; index += 1) {
        tracker.recordCompletionOracleEvent({
          alias: 'retention',
          completedAt: completedAt + index,
          hookEventName: 'Stop',
          source: 'claude-code-hook',
          sessionId: `session-${index}`,
          taskKey: `task-${index}`
        })
      }

      const history = tracker.getHistory()
      expect(history).toHaveLength(1_000)
      expect((tracker as any).timelines.size).toBe(1_000)
      expect((tracker as any).oracleConfidenceReports.size).toBe(3_000)
      expect(tracker.getConfidenceReport(history[0].id)).not.toBeNull()
      expect(tracker.getConfidenceReport(`oracle:retention:task-0:${completedAt}:Stop`)).toBeNull()

      const internals = tracker as any
      const recurring = { ...history[0], id: 'recurring-task', completionEventId: 'recurring-new' }
      internals.timelines.set(recurring.id, [{ timestamp: new Date().toISOString(), status: 'completed', duration: 0 }])
      internals.history.unshift({ ...recurring, completionEventId: 'recurring-old' })
      internals.appendHistory(recurring)
      expect(tracker.getTimeline(recurring.id)).toHaveLength(1)
    })
  })

  describe('detectWindowTitlePattern', () => {
    it('should return false results when no windowHwnd', async () => {
      const task: AITask = {
        id: 'test',
        toolType: 'claude-code',
        pid: 1234,
        startTime: Date.now(),
        status: { state: 'running', lastActivity: Date.now() },
        metrics: {
          cpuHistory: [],
          outputLineCount: 0,
          lastOutputTime: Date.now(),
          idleDuration: 0
        }
      }

      const result = await tracker.detectWindowTitlePattern(task)

      expect(result.isComplete).toBe(false)
      expect(result.isError).toBe(false)
    })

    it('should return false results for invalid hwnd', async () => {
      const task: AITask = {
        id: 'test',
        toolType: 'claude-code',
        pid: 1234,
        windowHwnd: -1,
        startTime: Date.now(),
        status: { state: 'running', lastActivity: Date.now() },
        metrics: {
          cpuHistory: [],
          outputLineCount: 0,
          lastOutputTime: Date.now(),
          idleDuration: 0
        }
      }

      const result = await tracker.detectWindowTitlePattern(task)

      expect(result.isComplete).toBe(false)
      expect(result.isError).toBe(false)
    })

    // ==========================================================================================
    // BUG 2 (audit) regression: the broad completionKeywords substring fallback on the window-title
    // path was UNGATED. With strictPatterns ON, completionPatternSet() (strict) correctly returns
    // isComplete=false for an idle banner title, but the next line set isComplete=true via
    // toolConfig.completionKeywords.some(kw => title.includes(kw)) — re-introducing the idle-banner
    // false-complete (a title merely CONTAINING 'Done'/'Ready'). The fix gates the broad keyword
    // fallback behind NOT strictPatterns. RED before / GREEN after, both flag directions asserted.
    // ==========================================================================================
    describe('BUG 2: broad completionKeywords fallback is gated by strictPatterns', () => {
      function titleTask(toolType: AITask['toolType']): AITask {
        return {
          id: 'bug2',
          toolType,
          pid: 4242,
          windowHwnd: 4242,
          startTime: Date.now(),
          status: { state: 'running', lastActivity: Date.now() },
          monitorState: 'idle',
          metrics: { cpuHistory: [0], outputLineCount: 0, lastOutputTime: Date.now(), idleDuration: 0, outputRate: 0 }
        }
      }

      it('strictPatterns ON: an idle title merely CONTAINING a completion keyword is NOT isComplete', async () => {
        // strictPatterns defaults ON; assert explicitly so the test is robust to default changes.
        tracker.setDetectionDependencies({ isFlagEnabled: flag => flag === 'R9.F1.strictPatterns' })
        // claude-code completionKeywords include 'Done'; codex includes 'Ready'. A plain idle banner
        // whose title CONTAINS the word is exactly the false-complete the strict path must reject.
        ;(tracker as any)._windowTitlesByHwnd.set(4242, 'Build is Done for the day, idle at prompt')
        const claudeResult = await tracker.detectWindowTitlePattern(titleTask('claude-code'))
        expect(claudeResult.isComplete).toBe(false)

        ;(tracker as any)._windowTitlesByHwnd.set(4242, 'codex  Ready to chat')
        const codexResult = await tracker.detectWindowTitlePattern(titleTask('codex'))
        expect(codexResult.isComplete).toBe(false)
      })

      it('strictPatterns OFF: the legacy keyword substring fallback STILL fires (no R8 regression)', async () => {
        tracker.setDetectionDependencies({ isFlagEnabled: () => false })
        ;(tracker as any)._windowTitlesByHwnd.set(4242, 'Build is Done for the day')
        const result = await tracker.detectWindowTitlePattern(titleTask('claude-code'))
        // legacy R8 behaviour: the broad keyword fallback marks this complete.
        expect(result.isComplete).toBe(true)
      })

      it('strictPatterns ON: a genuine anchored completion title IS still isComplete (no false negative)', async () => {
        tracker.setDetectionDependencies({ isFlagEnabled: flag => flag === 'R9.F1.strictPatterns' })
        // a real anchored 'Ready' line still matches the strict completion pattern set.
        ;(tracker as any)._windowTitlesByHwnd.set(4242, 'Ready')
        const result = await tracker.detectWindowTitlePattern(titleTask('codex'))
        expect(result.isComplete).toBe(true)
      })

      it('uses a title as a detection signal without overwriting the trusted current action', async () => {
        const task = titleTask('codex')
        task.status.currentAction = 'Inspecting current source'
        ;(tracker as any)._windowTitlesByHwnd.set(4242, 'Error: build failed')

        const result = await tracker.detectWindowTitlePattern(task)

        expect(result.isError).toBe(true)
        expect(task.status.currentAction).toBe('Inspecting current source')
      })
    })
  })

  describe('config defaults', () => {
    it('should have reasonable default values', () => {
      const config = (tracker as any).config

      expect(config.outputPatternWeight).toBe(0.20)
      expect(config.cpuIdleWeight).toBe(0.25)
      expect(config.cursorWaitWeight).toBe(0.20)
      expect(config.timeThresholdWeight).toBe(0.10)
      expect(config.idleThresholdMs).toBe(5000)
      expect(config.completionThreshold).toBe(0.80)
    })
  })

  describe('refresh interval', () => {
    it('should have default refresh interval', () => {
      expect((tracker as any).refreshInterval).toBe(2000)
    })
  })

  describe('AI output evidence boundary', () => {
    it('does not poll generic process I/O or treat process writes as AI activity', async () => {
      const now = Date.now()
      const task = {
        id: 'generic-io-is-not-ai-output',
        toolType: 'codex',
        pid: 7711,
        startTime: now - 120_000,
        status: { state: 'running', lastActivity: now - 60_000, currentAction: '' },
        monitorState: 'idle',
        metrics: {
          cpuHistory: [0, 0, 0],
          outputLineCount: 0,
          lastOutputTime: now - 60_000,
          idleDuration: 60_000,
          outputRate: 9_999
        }
      } as AITask
      ;(tracker as any).tasks.set(task.id, task)
      tracker.setDetectionDependencies({
        isFlagEnabled: flag => flag !== 'R9.F1.contentDetection'
      })
      ;(tracker as any).detectWindowTitlePattern = vi.fn().mockResolvedValue({
        isComplete: false,
        isError: false,
        hasPrompt: false
      })

      await (tracker as any).updateTaskStatuses([{
        pid: task.pid,
        name: 'codex.exe',
        command: 'codex',
        cpu: 0,
        memory: 50,
        startTime: task.startTime
      }])

      expect((tracker as any).fetchIOCounters).toBeUndefined()
      expect(task.metrics.outputRate).toBe(0)
      expect(task.everActive).not.toBe(true)
    })
  })

  // source: 01-spec §3.2/§3.4/§3.5 — ever-active gate, spinner veto, and window-level disambiguation
  // exercised through the updateTaskStatuses orchestrator (state-level, not score-level).
  describe('R9.F1 ever-active gate (state-transition layer)', () => {
    function startupTask(): AITask {
      const now = Date.now()
      return {
        id: 'gemini-startup',
        toolType: 'gemini-cli',
        pid: 7777,
        startTime: now - 130_000, // past the 10s initializing grace
        status: { state: 'running', lastActivity: now - 120_000, currentAction: 'gemini>' },
        monitorState: 'idle',
        metrics: { cpuHistory: [0.2, 0.1, 0.2, 0.1, 0.2], outputLineCount: 0, lastOutputTime: now - 120_000, idleDuration: 120_000, outputRate: 0 }
      }
    }

    it('keeps an idle-at-startup task non-completed even when completion signals co-fire (gate ON)', async () => {
      const task = startupTask()
      ;(tracker as any).tasks.set(task.id, task)
      // force the title detector to report the startup prompt + a completion-looking banner so the
      // raw score crosses threshold (this is the historical false-complete co-firing).
      ;(tracker as any).detectWindowTitlePattern = vi.fn().mockResolvedValue({ isComplete: true, isError: false, hasPrompt: true })

      const proc = { pid: task.pid, name: 'node.exe', command: 'gemini', cpu: 0, memory: 50, startTime: task.startTime }
      await (tracker as any).updateTaskStatuses([proc])

      const updated = tracker.getTaskById(task.id)
      expect(updated?.everActive).not.toBe(true)
      expect(updated?.status.state).not.toBe('completed')
      // a SUPPRESS_FALSE_COMPLETE diagnostic is recorded and no confirmation window was entered.
      expect(updated?.detectionSignals?.activeIndicators).toContain('SUPPRESS_FALSE_COMPLETE')
      expect((tracker as any).confirmationTimers.has(task.id)).toBe(false)
    })

    it('allows completion only after fresh parser activity is observed (ever-active flips true)', async () => {
      const task = startupTask()
      ;(tracker as any).tasks.set(task.id, task)
      ;(tracker as any).detectWindowTitlePattern = vi.fn().mockResolvedValue({ isComplete: false, isError: false, hasPrompt: false })

      // cycle 1: a fresh parser phase proves genuine work; CPU alone must not open this gate.
      tracker.ingestCliOutputEvent({
        tool: 'gemini',
        stream: 'stdout',
        line: 'Working',
        progress: null,
        confidence: 0.95,
        phase: 'working',
        observedAt: Date.now(),
        eventType: 'phase_marker',
        rawSource: 'line',
        instanceId: task.id
      })
      const busy = { pid: task.pid, name: 'node.exe', command: 'gemini', cpu: 0, memory: 80, startTime: task.startTime }
      await (tracker as any).updateTaskStatuses([busy])
      expect(tracker.getTaskById(task.id)?.everActive).toBe(true)
      expect(tracker.getTaskById(task.id)?.everActiveReason).toBe('cli-phase')

      // cycle 2: now idle at the prompt with completion signals -> completion is allowed (gate passed)
      ;(tracker as any).detectWindowTitlePattern = vi.fn().mockResolvedValue({ isComplete: true, isError: false, hasPrompt: true })
      ;(tracker as any)._cliParseSignals.clear()
      const active = tracker.getTaskById(task.id)!
      active.status.lastActivity = Date.now() - 120_000
      active.metrics.idleDuration = 120_000
      active.metrics.cpuHistory = [0, 0, 0, 0, 0]
      const idle = { pid: task.pid, name: 'node.exe', command: 'gemini', cpu: 0, memory: 80, startTime: task.startTime }
      await (tracker as any).updateTaskStatuses([idle])
      await (tracker as any).updateTaskStatuses([idle])

      const after = tracker.getTaskById(task.id)
      expect(after?.detectionSignals?.activeIndicators).not.toContain('SUPPRESS_FALSE_COMPLETE')
      expect((tracker as any).confirmationTimers.has(task.id)).toBe(true)
    })

    // BUG 1 (audit) orchestrator case: a launch-time CPU spike WITHIN the startup grace must NOT flip
    // everActive (a Node/JIT/model-load spike is not genuine AI work). Drives the REAL updateTaskStatuses
    // path: startMonotonic is fresh (inside the 10s STARTUP_CPU_GRACE_MS), the live process reports high
    // CPU, yet everActive stays false so the anti-false-complete gate is NOT permanently disabled by the
    // startup spike. RED before the EverActiveGate isInitializing guard existed (the cpu spike flipped it).
    it('a startup CPU spike within the grace window does NOT flip ever-active (BUG1)', async () => {
      const mono = 100_000
      vi.spyOn(performance, 'now').mockImplementation(() => mono)
      const now = Date.now()
      const task: AITask = {
        id: 'gemini-startup-spike',
        toolType: 'gemini-cli',
        pid: 7878,
        startTime: now - 2_000,                  // 2s old: inside the 10s startup grace
        startMonotonic: mono - 2_000,
        status: { state: 'running', lastActivity: now - 1_000, currentAction: 'gemini>' },
        monitorState: 'initializing',
        metrics: { cpuHistory: [0.2, 0.1], outputLineCount: 0, lastOutputTime: now - 1_000, idleDuration: 1_000, outputRate: 0 }
      }
      ;(tracker as any).tasks.set(task.id, task)
      ;(tracker as any).detectWindowTitlePattern = vi.fn().mockResolvedValue({ isComplete: false, isError: false, hasPrompt: false })

      // a big launch-time CPU spike (model load / JIT warm-up) — NOT genuine work during init.
      const spiking = { pid: task.pid, name: 'node.exe', command: 'gemini', cpu: 70, memory: 90, startTime: task.startTime }
      await (tracker as any).updateTaskStatuses([spiking])

      const updated = tracker.getTaskById(task.id)
      // the cpu-alone startup spike must NOT count as genuine activity while initializing.
      expect(updated?.everActive).not.toBe(true)
      // and the gate therefore still suppresses a (hypothetical) later false completion.
      expect((tracker as any).confirmationTimers.has(task.id)).toBe(false)
    })

    it('restores R8 behaviour (no gate) when R9.F1.everActiveGate is OFF', async () => {
      const task = startupTask()
      ;(tracker as any).tasks.set(task.id, task)
      tracker.setDetectionDependencies({ isFlagEnabled: (flag) => flag !== 'R9.F1.everActiveGate' && flag !== 'R9.F1.contentDetection' })
      ;(tracker as any).detectWindowTitlePattern = vi.fn().mockResolvedValue({ isComplete: true, isError: false, hasPrompt: true })

      const proc = { pid: task.pid, name: 'node.exe', command: 'gemini', cpu: 0, memory: 50, startTime: task.startTime }
      await (tracker as any).updateTaskStatuses([proc])

      // gate OFF -> the never-active task is allowed into the confirmation window (R8 false-complete path)
      expect(tracker.getTaskById(task.id)?.detectionSignals?.activeIndicators).not.toContain('SUPPRESS_FALSE_COMPLETE')
    })
  })

  // ============================================================================================
  // BUG 4 (audit) regression: 'stalled' termination reason reachability on the LIVE update path.
  // Before the fix, classifyTermination was only ever called on the error path (processAlive=true,
  // error pattern) or the process-gone path (processAlive=false -> killed) — NEVER for a still-running
  // PID that has gone 'stuck'. So the 'stalled' reason was dead code: a live, alive, long-idle stuck
  // task never surfaced terminationReason='stalled'. The fix adds a live-loop block after
  // stabilizeMonitorState: when monitorState==='stuck' and state not in {completed,error}, it calls
  // classifyTerminationReason(task, true, now, monotonicIdleMs) using a MONOTONIC idle duration and,
  // when the verdict is 'stalled', records task.terminationReason='stalled' + stall-duration evidence.
  // This drives the REAL updateTaskStatuses orchestrator (not the pure classifier, which is covered at
  // R9Detection.test.ts). RED before the fix (block absent -> terminationReason never set to 'stalled').
  // ============================================================================================
  describe('R9.F1 live-loop stalled reachability (§3.6)', () => {
    function stuckTask(now: number): AITask {
      return {
        id: 'codex-stuck',
        toolType: 'codex',
        pid: 6161,
        startTime: now - 11 * 60_000,         // well past the 10s initializing window
        startMonotonic: performance.now() - 11 * 60_000,
        status: { state: 'running', lastActivity: now - 11 * 60_000, currentAction: 'analyzing repository structure' },
        monitorState: 'thinking',
        everActive: true,                      // genuinely worked, then went quiet (realistic stall)
        everActiveReason: 'cpu-active',
        metrics: { cpuHistory: [0, 0, 0, 0, 0], outputLineCount: 0, lastOutputTime: now - 11 * 60_000, idleDuration: 11 * 60_000, outputRate: 0 }
      }
    }

    it('a live, alive, long-idle stuck task surfaces terminationReason=stalled with stall-duration evidence', async () => {
      const now = Date.now()
      const task = stuckTask(now)
      ;(tracker as any).tasks.set(task.id, task)
      // freeze the monotonic last-activity 11min in the past so the MONOTONIC idle >= STALL_MIN_MS(10min).
      ;(tracker as any)._lastActivityMonotonic.set(task.id, performance.now() - 11 * 60_000)
      // no completion / prompt / error from the title path (idle stuck banner, not finished/awaiting).
      ;(tracker as any).detectWindowTitlePattern = vi.fn().mockResolvedValue({ isComplete: false, isError: false, hasPrompt: false })

      // the PID is alive (present in the live process list) and idle (cpu 0).
      const proc = { pid: task.pid, name: 'node.exe', command: 'codex', cpu: 0, memory: 120, startTime: task.startTime }
      await (tracker as any).updateTaskStatuses([proc])

      const updated = tracker.getTaskById(task.id)
      expect(updated?.monitorState).toBe('stuck')
      expect(updated?.terminationReason).toBe('stalled')
      expect(updated?.terminationEvidence).toMatch(/stall-duration>=\d+min/)
      // it remains a LIVE task (stalled is not a terminal completion/error -> still tracked, not in history).
      expect(updated?.status.state).not.toBe('completed')
      expect(updated?.status.state).not.toBe('error')
      expect(tracker.getAllTasks().map(t => t.id)).toContain(task.id)
    })

    it('a healthy busy task is NOT classified stalled (completed/error/killed paths unaffected)', async () => {
      const now = Date.now()
      const task: AITask = {
        id: 'codex-busy',
        toolType: 'codex',
        pid: 6262,
        startTime: now - 60_000,
        startMonotonic: performance.now() - 60_000,
        status: { state: 'running', lastActivity: now, currentAction: 'editing files' },
        monitorState: 'coding',
        everActive: true,
        metrics: { cpuHistory: [40, 45, 50, 48, 42], outputLineCount: 30, lastOutputTime: now, idleDuration: 0, outputRate: 2000 }
      }
      ;(tracker as any).tasks.set(task.id, task)
      ;(tracker as any).detectWindowTitlePattern = vi.fn().mockResolvedValue({ isComplete: false, isError: false, hasPrompt: false })

      const proc = { pid: task.pid, name: 'node.exe', command: 'codex', cpu: 44, memory: 120, startTime: task.startTime }
      await (tracker as any).updateTaskStatuses([proc])

      const updated = tracker.getTaskById(task.id)
      expect(updated?.monitorState).not.toBe('stuck')
      expect(updated?.terminationReason).not.toBe('stalled')
    })
  })

  // ============================================================================================
  // Finding #01 (audit): idle settling was permanently blocked by invariant I2. estimateProgress had
  // no 'idle' phase and fell through to 'thinking' (30%), so a task that finished work and fell idle
  // produced candidate {state:idle, progress:30}, which I2 (idle requires progress 0) rolled back
  // every cycle with the default everActiveGate ON. The estimateProgress idle fast-path now forces 0%.
  // RED before the fast-path: the task never settles to 'idle' and accumulates I2_IDLE_NONZERO_PROGRESS.
  // ============================================================================================
  describe('R9.F1 idle settling (I2 collision fix, finding #01)', () => {
    it('a task that finishes work and goes >30s idle settles to idle with no I2 violation (gate ON)', async () => {
      const now = Date.now()
      const task: AITask = {
        id: 'claude-finished-idle',
        toolType: 'claude-code',
        pid: 5151,
        startTime: now - 120_000,                 // past the 10s initializing window
        startMonotonic: performance.now() - 120_000,
        status: { state: 'running', lastActivity: now - 60_000, currentAction: '' },
        monitorState: 'thinking',
        everActive: true,                          // genuinely worked, then fell idle
        everActiveReason: 'cpu-active',
        // idleDuration 60s: >30000 (=> idle) but <600000 (=> NOT stuck), so the pure 'idle' path is hit.
        metrics: { cpuHistory: [0, 0, 0, 0, 0], outputLineCount: 0, lastOutputTime: now - 60_000, idleDuration: 60_000, outputRate: 0 }
      }
      ;(tracker as any).tasks.set(task.id, task)
      // no completion / prompt / error from the title path (truly idle, not finished/awaiting).
      ;(tracker as any).detectWindowTitlePattern = vi.fn().mockResolvedValue({ isComplete: false, isError: false, hasPrompt: false })

      const proc = { pid: task.pid, name: 'node.exe', command: 'claude', cpu: 0, memory: 80, startTime: task.startTime }
      // two cycles: idle/monitor-idle are debounced (need 2 observations) before the flip enforces I2.
      await (tracker as any).updateTaskStatuses([proc])
      await (tracker as any).updateTaskStatuses([proc])

      const updated = tracker.getTaskById(task.id)
      expect(updated?.monitorState).toBe('idle')
      expect(updated?.status.state).toBe('idle')
      // idle progress is forced to 0 (the I2 contract); the candidate flip therefore did NOT violate I2.
      expect(updated?.status.progressEstimate?.percentage).toBe(0)
      const i2 = (updated?.invariantViolations ?? []).filter(v => v.rule === 'I2_IDLE_NONZERO_PROGRESS')
      expect(i2).toHaveLength(0)
      // getProgress() (the frontend path) is consistent: idle -> 0%.
      expect(tracker.getProgress(task.id)?.percentage).toBe(0)
    })
  })

  describe('R9.F1 content signal + spinner veto (state-level)', () => {
    function contentTask(id: string): AITask {
      const now = Date.now()
      return {
        id,
        toolType: 'codex',
        pid: 8888,
        startTime: now - 130_000,
        status: { state: 'running', lastActivity: now - 100_000, currentAction: 'codex>' },
        monitorState: 'coding',
        everActive: true,
        metrics: {
          cpuHistory: [0.1, 0.1, 0.1, 0.1, 0.1],
          outputLineCount: 0,
          lastOutputTime: now - 100_000,
          idleDuration: 100_000,
          outputRate: 0
        }
      }
    }

    it('suppresses the completion score when a spinner is present in the content tail', async () => {
      const now = Date.now()
      const readTail = vi.fn().mockResolvedValue({
        ok: true,
        text: '⠹ Working (3s)\nanalyzing repository structure',
        attached: true
      })
      const task: AITask = {
        id: 'codex-spinner',
        toolType: 'codex',
        pid: 8888,
        startTime: now - 130_000,
        status: { state: 'running', lastActivity: now - 100_000, currentAction: 'codex>' },
        monitorState: 'coding',
        everActive: true,
        metrics: { cpuHistory: [0.1, 0.1, 0.1, 0.1, 0.1], outputLineCount: 0, lastOutputTime: now - 100_000, idleDuration: 100_000, outputRate: 0 }
      }
      ;(tracker as any).tasks.set(task.id, task)
      ;(tracker as any).detectWindowTitlePattern = vi.fn().mockResolvedValue({ isComplete: true, isError: false, hasPrompt: true })
      tracker.setDetectionDependencies({
        contentReader: { readTail },
        contentParser: { parseTail: () => [] }
      })

      const proc = { pid: task.pid, name: 'node.exe', command: 'codex', cpu: 0, memory: 80, startTime: task.startTime }
      await (tracker as any).collectContentSignal(task, now, performance.now())
      await (tracker as any).updateTaskStatuses([proc])

      const updated = tracker.getTaskById(task.id)
      expect(readTail).toHaveBeenCalledTimes(1)
      expect(updated?.contentSignal?.spinnerPresent).toBe(true)
      expect(updated?.detectionSignals?.activeIndicators).toContain('spinner_present')
      // spinner veto zeroes the completion score so no confirmation window is entered while working.
      expect((tracker as any).confirmationTimers.has(task.id)).toBe(false)
    })

    it('promotes a fresh content-parser error when the window title has no error marker', async () => {
      const now = Date.now()
      const task = contentTask('codex-content-error')
      ;(tracker as any).tasks.set(task.id, task)
      ;(tracker as any).detectWindowTitlePattern = vi.fn().mockResolvedValue({
        isComplete: false,
        isError: false,
        hasPrompt: false
      })
      tracker.setDetectionDependencies({
        contentReader: {
          readTail: vi.fn().mockResolvedValue({
            ok: true,
            text: 'Error: dependency resolution failed',
            attached: true
          })
        },
        contentParser: {
          parseTail: () => [{
            tool: 'codex',
            stream: 'stderr',
            line: 'Error: dependency resolution failed',
            progress: null,
            confidence: 0.9,
            phase: 'error',
            observedAt: now,
            eventType: 'error',
            rawSource: 'line',
            instanceId: task.id
          }]
        }
      })

      expect(await (tracker as any).collectContentSignal(task, now, performance.now())).toMatchObject({
        phase: 'error',
        activityLabel: 'Error: dependency resolution failed'
      })
      await (tracker as any).updateTaskStatuses([{
        pid: task.pid,
        name: 'node.exe',
        command: 'codex',
        cpu: 0,
        memory: 80,
        startTime: task.startTime
      }])

      expect(tracker.getTaskById(task.id)).toBeUndefined()
      expect(tracker.getHistory()[0]).toMatchObject({
        id: task.id,
        status: 'error',
        terminationReason: 'error'
      })
    })

    it('does not reparse an unchanged terminal tail or renew its freshness after the read interval', async () => {
      const task = contentTask('codex-unchanged-tail')
      const readTail = vi.fn().mockResolvedValue({
        ok: true,
        text: '\u001b[31m⠹ Working\u001b[0m\r\nanalyzing repository structure',
        attached: true
      })
      const parseTail = vi.fn().mockReturnValue([])
      tracker.setDetectionDependencies({
        contentReader: { readTail },
        contentParser: { parseTail }
      })

      const first = await (tracker as any).collectContentSignal(task, 1_000, 1_000)
      const second = await (tracker as any).collectContentSignal(task, 11_001, 11_001)

      expect(readTail).toHaveBeenCalledTimes(2)
      expect(parseTail).toHaveBeenCalledTimes(1)
      expect(second).toBe(first)
      expect(second.observedAt).toBe(1_000)
      expect((tracker as any)._contentSignalMonotonic.get(task.id)).toBe(1_000)
      expect((tracker as any)._contentReadMonotonic.get(task.id)).toBe(11_001)
    })

    it('renews a successfully re-read settled screen without reparsing the unchanged tail', async () => {
      const task = contentTask('codex-unchanged-settled-tail')
      const readTail = vi.fn().mockResolvedValue({
        ok: true,
        text: '› Use /skills to list available skills\ngpt-5.6-sol max · D:\\work · Context 80% left',
        attached: true
      })
      const parseTail = vi.fn().mockReturnValue([])
      tracker.setDetectionDependencies({
        contentReader: { readTail },
        contentParser: { parseTail }
      })

      const first = await (tracker as any).collectContentSignal(task, 1_000, 1_000)
      const second = await (tracker as any).collectContentSignal(task, 5_001, 5_001)

      expect(readTail).toHaveBeenCalledTimes(2)
      expect(parseTail).toHaveBeenCalledOnce()
      expect(first.phase).toBe('waiting-input')
      expect(second).not.toBe(first)
      expect(second).toMatchObject({ phase: 'waiting-input', observedAt: 5_001 })
      expect((tracker as any)._contentSignalMonotonic.get(task.id)).toBe(5_001)
    })

    it('keeps a bounded content signal between round-robin turns instead of replacing it with a static title', async () => {
      const task = { ...contentTask('codex-round-robin-cache'), windowHwnd: 8_889 }
      const readTail = vi.fn().mockResolvedValue({
        ok: true,
        text: '◦ Reviewing the implementation (8s · esc to interrupt)',
        attached: true
      })
      tracker.setDetectionDependencies({
        contentReader: { readTail },
        contentParser: { parseTail: () => [] }
      })
      ;(tracker as any)._windowTitlesByHwnd.set(task.windowHwnd, 'CREATOR ONE')

      const first = await (tracker as any).collectContentSignal(task, 1_000, 1_000, true)
      const second = await (tracker as any).collectContentSignal(task, 3_000, 3_000, false)

      expect(second).toBe(first)
      expect(second.phase).toBe('working')
      expect(readTail).toHaveBeenCalledOnce()
      expect((tracker as any)._contentSignalMonotonic.get(task.id)).toBe(1_000)
    })

    it('parses a changed terminal tail once and advances the content freshness stamp', async () => {
      const task = contentTask('codex-changed-tail')
      const readTail = vi.fn()
        .mockResolvedValueOnce({ ok: true, text: 'Working\nstep 1', attached: true })
        .mockResolvedValueOnce({ ok: true, text: 'Working\nstep 2', attached: true })
      const parseTail = vi.fn().mockReturnValue([])
      tracker.setDetectionDependencies({
        contentReader: { readTail },
        contentParser: { parseTail }
      })

      const first = await (tracker as any).collectContentSignal(task, 2_000, 2_000)
      const second = await (tracker as any).collectContentSignal(task, 12_001, 12_001)

      expect(readTail).toHaveBeenCalledTimes(2)
      expect(parseTail).toHaveBeenCalledTimes(2)
      expect(first.observedAt).toBe(2_000)
      expect(second.observedAt).toBe(12_001)
      expect((tracker as any)._contentSignalMonotonic.get(task.id)).toBe(12_001)
      expect((tracker as any)._contentTailFingerprints.get(task.id)).toMatch(/^[a-f0-9]{64}$/)
    })

    it('discards an old PID content read after the tracked task is rebound to a new generation', async () => {
      const task = contentTask('codex-content-generation-race')
      let resolveRead = (_value: ConsoleReadResultLike): void => undefined
      const readTail = vi.fn(() => new Promise<ConsoleReadResultLike>(resolve => {
        resolveRead = resolve
      }))
      const parseTail = vi.fn().mockReturnValue([])
      tracker.setDetectionDependencies({
        contentReader: { readTail },
        contentParser: { parseTail }
      })
      ;(tracker as any).tasks.set(task.id, task)
      ;(tracker as any).matchConsoleTitleWindow = vi.fn(() => 7_777)

      const pending = (tracker as any).collectContentSignal(task, 2_000, 2_000)
      task.pid = 9_999
      task.startTime += 1
      ;(tracker as any)._contentSignals.delete(task.id)
      ;(tracker as any)._contentSignalMonotonic.delete(task.id)
      ;(tracker as any)._contentReadMonotonic.delete(task.id)
      ;(tracker as any)._contentTailFingerprints.delete(task.id)
      ;(tracker as any)._codexActiveMarkerFingerprints.delete(task.id)
      ;(tracker as any)._codexWindowTitleSpinnerFrames.delete(task.id)
      resolveRead({
        ok: true,
        text: 'gpt-5.6-sol max · D:\\\\old-generation · Context 40% left',
        title: 'stale terminal title',
        attached: true
      })

      expect(await pending).toBeUndefined()
      expect(parseTail).not.toHaveBeenCalled()
      expect(task.windowHwnd).toBeUndefined()
      expect(task.workingDir).toBeUndefined()
      expect((tracker as any)._contentSignals.has(task.id)).toBe(false)
      expect((tracker as any)._contentTailFingerprints.has(task.id)).toBe(false)
    })

    it('does not renew working state from an unchanged historical Codex interrupt row', async () => {
      const task = contentTask('codex-stale-active-row')
      const activeRow = '• Reviewing files (12s • esc to interrupt)'
      const promptAndFooter = [
        '› Use /skills to list available skills',
        'gpt-5.6-sol max · D:\\work · Context 80% left · 258K window'
      ].join('\n')
      const readTail = vi.fn()
        .mockResolvedValueOnce({
          ok: true,
          text: `${activeRow}\n${promptAndFooter}`,
          attached: true
        })
        .mockResolvedValueOnce({
          ok: true,
          text: `unrelated footer update\n${activeRow}\n${promptAndFooter}`,
          attached: true
        })
      const parseTail = vi.fn().mockReturnValue([])
      tracker.setDetectionDependencies({
        contentReader: { readTail },
        contentParser: { parseTail }
      })

      const first = await (tracker as any).collectContentSignal(task, 1_000, 1_000)
      const second = await (tracker as any).collectContentSignal(task, 5_001, 5_001)

      expect(first.phase).toBe('waiting-input')
      expect(second.phase).toBe('waiting-input')
      expect(contentIndicatesProgress(second)).toBe(false)
      expect(parseTail).toHaveBeenLastCalledWith(
        task.toolType,
        task.id,
        expect.not.stringContaining('esc to interrupt'),
        5_001
      )
    })

    it.each([
      [
        'a current prompt',
        '• Reviewing files (12s • esc to interrupt)\n› Use /skills to list available skills\ngpt-5.6-sol max · D:\\work · Context 80% left · 258K window'
      ],
      [
        'Goal achieved',
        '• Reviewing files (12s • esc to interrupt)\ngpt-5.6-sol max · D:\\work · Context 80% left · Goal achieved'
      ]
    ])('clears the current action when active content settles to %s', async (_label, settledTail) => {
      const task = contentTask(`codex-current-action-${_label}`)
      const readTail = vi.fn()
        .mockResolvedValueOnce({
          ok: true,
          text: '• Reviewing files (12s • esc to interrupt)',
          attached: true
        })
        .mockResolvedValueOnce({
          ok: true,
          text: settledTail,
          attached: true
        })
      tracker.setDetectionDependencies({
        contentReader: { readTail },
        contentParser: { parseTail: () => [] }
      })
      ;(tracker as any).tasks.set(task.id, task)
      ;(tracker as any).detectWindowTitlePattern = vi.fn().mockResolvedValue({
        isComplete: false,
        isError: false,
        hasPrompt: false
      })
      const process = {
        pid: task.pid,
        name: 'node.exe',
        command: 'codex',
        cpu: 0,
        memory: 80,
        startTime: task.startTime
      }
      const nowSpy = vi.spyOn(performance, 'now').mockReturnValue(1_000)

      await (tracker as any).updateTaskStatuses([process])
      expect(task.status.currentAction).toBe('Reviewing files')

      nowSpy.mockReturnValue(5_001)
      await (tracker as any).updateTaskStatuses([process])
      expect(task.status.currentAction).toBeUndefined()
    })

    it('expires a cached content action after its freshness window', async () => {
      const task = {
        ...contentTask('codex-expired-current-action'),
        identitySource: 'managed-terminal' as const,
        managedSessionId: '11111111-1111-4111-8111-111111111111'
      }
      const cached = {
        available: true,
        progress: null,
        confidence: 0.98,
        phase: 'working' as const,
        spinnerPresent: false,
        activityLabel: 'Reviewing files',
        excerpt: '• Reviewing files (12s • esc to interrupt)',
        observedAt: 1
      }
      task.contentSignal = cached
      task.status.currentAction = cached.activityLabel
      ;(tracker as any).tasks.set(task.id, task)
      ;(tracker as any)._contentSignals.set(task.id, cached)
      ;(tracker as any)._contentSignalMonotonic.set(task.id, 1)
      ;(tracker as any).detectWindowTitlePattern = vi.fn().mockResolvedValue({
        isComplete: false,
        isError: false,
        hasPrompt: false
      })
      vi.spyOn(performance, 'now').mockReturnValue(31_001)

      await (tracker as any).updateTaskStatuses([{
        pid: task.pid,
        name: 'node.exe',
        command: 'codex',
        cpu: 0,
        memory: 80,
        startTime: task.startTime
      }])

      expect(task.status.currentAction).toBeUndefined()
    })

    it('drops an exact frozen Codex interrupt row on the next permitted read', async () => {
      const task = contentTask('codex-frozen-active-row')
      const frozenTail = [
        '› Use /skills to list available skills',
        'gpt-5.6-sol max · D:\\work · Context 80% left · 258K window',
        '• Reviewing files (12s • esc to interrupt)'
      ].join('\n')
      const readTail = vi.fn().mockResolvedValue({
        ok: true,
        text: frozenTail,
        attached: true
      })
      const parseTail = vi.fn().mockReturnValue([])
      tracker.setDetectionDependencies({
        contentReader: { readTail },
        contentParser: { parseTail }
      })

      const first = await (tracker as any).collectContentSignal(task, 1_000, 1_000)
      const second = await (tracker as any).collectContentSignal(task, 5_001, 5_001)
      const third = await (tracker as any).collectContentSignal(task, 9_002, 9_002)

      expect(first.phase).toBe('working')
      expect(second.phase).toBe('waiting-input')
      expect(third).not.toBe(second)
      expect(third).toMatchObject({ phase: 'waiting-input', observedAt: 9_002 })
      expect(contentIndicatesProgress(second)).toBe(false)
      expect(parseTail).toHaveBeenCalledTimes(2)
      expect(parseTail).toHaveBeenLastCalledWith(
        task.toolType,
        task.id,
        expect.not.stringContaining('esc to interrupt'),
        5_001
      )
    })

    it('expires a Codex interrupt row whose only changes are its elapsed timer and animation', async () => {
      const task = contentTask('codex-animation-only-active-row')
      const promptAndFooter = [
        '› Use /skills to list available skills',
        'gpt-5.6-sol max · D:\\work · Context 80% left · 258K window'
      ].join('\n')
      const readTail = vi.fn()
        .mockResolvedValueOnce({
          ok: true,
          text: `${promptAndFooter}\n◦ Analyzing layout challenges (12s • esc to interrupt)`,
          attached: true
        })
        .mockResolvedValueOnce({
          ok: true,
          text: `${promptAndFooter}\n• Analyzing layout challenges (32s • esc to interrupt)`,
          attached: true
        })
        .mockResolvedValueOnce({
          ok: true,
          text: `${promptAndFooter}\n◦ Analyzing layout challenges (43s • esc to interrupt)`,
          attached: true
        })
      const parseTail = vi.fn().mockReturnValue([])
      tracker.setDetectionDependencies({
        contentReader: { readTail },
        contentParser: { parseTail }
      })

      const first = await (tracker as any).collectContentSignal(task, 1_000, 1_000)
      const second = await (tracker as any).collectContentSignal(task, 21_001, 21_001)
      const third = await (tracker as any).collectContentSignal(task, 31_001, 31_001)

      expect(first.phase).toBe('working')
      expect(second.phase).toBe('working')
      expect(third.phase).toBe('waiting-input')
      expect(contentIndicatesProgress(third)).toBe(false)
      expect(parseTail).toHaveBeenLastCalledWith(
        task.toolType,
        task.id,
        expect.not.stringContaining('esc to interrupt'),
        31_001
      )
    })

    it('round-robins at most one external content probe per shared refresh cycle', async () => {
      const tasks = Array.from({ length: 5 }, (_, index) => ({
        ...contentTask(`codex-read-budget-${index}`),
        pid: 9_100 + index,
        startTime: Date.now() - 60_000 + index
      }))
      const readTail = vi.fn().mockResolvedValue({
        ok: true,
        text: '› Continue\ngpt-5.6-sol max · D:\\work · Context 80% left',
        attached: true
      })
      tracker.setDetectionDependencies({
        contentReader: { readTail },
        contentParser: { parseTail: () => [] }
      })
      ;(tracker as any).detectWindowTitlePattern = vi.fn().mockResolvedValue({
        isComplete: false,
        isError: false,
        hasPrompt: true
      })
      tasks.forEach(task => (tracker as any).tasks.set(task.id, task))
      const processes = tasks.map(task => ({
        pid: task.pid,
        name: 'node.exe',
        command: 'codex',
        cpu: 0,
        memory: 80,
        startTime: task.startTime
      }))

      const nowSpy = vi.spyOn(performance, 'now').mockReturnValue(1_000)
      await (tracker as any).updateTaskStatuses(processes)
      expect(readTail).toHaveBeenCalledTimes(1)
      expect(readTail).toHaveBeenLastCalledWith({ pid: 9_100, lines: 80 }, tasks[0].startTime)

      nowSpy.mockReturnValue(5_001)
      await (tracker as any).updateTaskStatuses(processes)
      expect(readTail).toHaveBeenCalledTimes(2)
      expect(readTail).toHaveBeenLastCalledWith({ pid: 9_101, lines: 80 }, tasks[1].startTime)

      nowSpy.mockReturnValue(9_002)
      await (tracker as any).updateTaskStatuses(processes)
      expect(readTail).toHaveBeenCalledTimes(3)
      expect(readTail).toHaveBeenLastCalledWith({ pid: 9_102, lines: 80 }, tasks[2].startTime)
    })

    it('coalesces overlapping status refreshes into one external content probe', async () => {
      const task = contentTask('codex-overlapping-refresh')
      const readTail = vi.fn()
      let releaseTitleCheck!: () => void
      const titleCheckGate = new Promise<void>(resolve => {
        releaseTitleCheck = resolve
      })
      const detectWindowTitlePattern = vi.fn(async () => {
        await titleCheckGate
        return { isComplete: false, isError: false, hasPrompt: true }
      })
      tracker.setDetectionDependencies({ contentReader: { readTail } })
      ;(tracker as any).tasks.set(task.id, task)
      ;(tracker as any).detectWindowTitlePattern = detectWindowTitlePattern
      const process = {
        pid: task.pid,
        name: 'node.exe',
        command: 'codex',
        cpu: 0,
        memory: 80,
        startTime: task.startTime,
        status: 'running' as const,
        type: 'ai-tool' as const
      }

      const first = tracker.refreshTaskStatuses([process])
      const second = tracker.refreshTaskStatuses([process])
      await Promise.resolve()
      expect(detectWindowTitlePattern).toHaveBeenCalledTimes(1)

      releaseTitleCheck()
      await Promise.all([first, second])
      expect(detectWindowTitlePattern).toHaveBeenCalledTimes(1)
      expect(readTail).toHaveBeenCalledOnce()
    })

    it('uses advancing native title frames as activity without another ConsoleBridge read', async () => {
      const baseTask = contentTask('codex-title-native-signal')
      const task = {
        ...baseTask,
        windowHwnd: 4242,
        status: {
          ...baseTask.status,
          state: 'waiting' as const
        },
        monitorState: 'idle' as const
      }
      const readTail = vi.fn().mockResolvedValue({
        ok: true,
        text: '› Use /skills to list available skills\ngpt-5.6-sol max · D:\\work · Context 80% left',
        attached: true
      })
      tracker.setDetectionDependencies({
        contentReader: { readTail },
        contentParser: { parseTail: vi.fn() }
      })
      ;(tracker as any).tasks.set(task.id, task)
      ;(tracker as any)._windowTitlesByHwnd.set(task.windowHwnd, '⠹ CREATOR ONE')
      const process = {
        pid: task.pid,
        name: 'node.exe',
        command: 'codex',
        cpu: 0.1,
        memory: 80,
        startTime: task.startTime
      }
      const nowSpy = vi.spyOn(performance, 'now').mockReturnValue(1_000)

      await (tracker as any).updateTaskStatuses([process])
      nowSpy.mockReturnValue(3_000)
      await (tracker as any).updateTaskStatuses([process])

      expect(readTail).toHaveBeenCalledOnce()
      expect(tracker.getActiveTasks()).toEqual([])
      expect(tracker.getTaskById(task.id)).toMatchObject({
        monitorState: 'waiting-input',
        contentSignal: { available: true, phase: 'waiting-input', spinnerPresent: false }
      })

      ;(tracker as any)._windowTitlesByHwnd.set(task.windowHwnd, '⠸ CREATOR ONE')
      nowSpy.mockReturnValue(5_001)
      await (tracker as any).updateTaskStatuses([process])
      nowSpy.mockReturnValue(5_002)
      await (tracker as any).updateTaskStatuses([process])

      expect(readTail).toHaveBeenCalledOnce()
      expect(tracker.getActiveTasks()).toHaveLength(1)
      expect(tracker.getTaskById(task.id)).toMatchObject({
        monitorState: 'coding',
        contentSignal: { available: true, spinnerPresent: true }
      })

      expect(tracker.getTaskById(task.id)?.detectionSignals?.activeIndicators).toContain('activity_content')
    })

    it('does not treat an unchanged spinner frame with a changing title suffix as activity', async () => {
      const task = {
        ...contentTask('codex-title-static-frame'),
        windowHwnd: 4343
      }
      ;(tracker as any).tasks.set(task.id, task)
      ;(tracker as any)._windowTitlesByHwnd.set(task.windowHwnd, '⠹ CREATOR ONE | 12:00')

      const first = await (tracker as any).collectContentSignal(task, Date.now(), 1_000, false)
      ;(tracker as any)._windowTitlesByHwnd.set(task.windowHwnd, '⠹ CREATOR ONE | 12:01')
      const second = await (tracker as any).collectContentSignal(task, Date.now() + 1_000, 2_000, false)

      expect(first?.spinnerPresent).toBe(false)
      expect(second?.spinnerPresent).toBe(false)
    })

    it('does not let an unchanged stale spinner refresh activity or veto completion scoring', async () => {
      const task = contentTask('codex-stale-spinner')
      const lastActivity = task.status.lastActivity
      const readTail = vi.fn().mockResolvedValue({
        ok: true,
        text: '⠹ Working\nanalyzing repository structure',
        attached: true
      })
      const parseTail = vi.fn().mockReturnValue([])
      tracker.setDetectionDependencies({
        contentReader: { readTail },
        contentParser: { parseTail }
      })
      ;(tracker as any).tasks.set(task.id, task)
      ;(tracker as any).detectWindowTitlePattern = vi.fn().mockResolvedValue({
        isComplete: true,
        isError: false,
        hasPrompt: true
      })
      ;(tracker as any).fetchIOCounters = vi.fn().mockResolvedValue(new Map())

      await (tracker as any).collectContentSignal(task, 1_000, 1_000)
      vi.spyOn(performance, 'now').mockReturnValue(11_001)
      const proc = {
        pid: task.pid,
        name: 'node.exe',
        command: 'codex',
        cpu: 0,
        memory: 80,
        startTime: task.startTime
      }

      await (tracker as any).updateTaskStatuses([proc])

      const updated = tracker.getTaskById(task.id)
      expect(readTail).toHaveBeenCalledTimes(2)
      expect(parseTail).toHaveBeenCalledTimes(1)
      expect(updated?.status.lastActivity).toBe(lastActivity)
      expect(updated?.detectionSignals?.activeIndicators).not.toContain('spinner_present')
      expect(updated?.detectionSignals?.activeIndicators).not.toContain('activity_content')
      expect(updated?.detectionSignals?.completionScore).toBeGreaterThan(0)
    })
  })

  describe('R9 state-flip audit write budget', () => {
    it('does not append an ai:state-flip record when only the monitor sub-state changes', async () => {
      const now = Date.now()
      const stateFlipLog = vi.fn()
      const task: AITask = {
        id: 'codex-monitor-only-transition',
        toolType: 'codex',
        pid: 8899,
        startTime: now - 60_000,
        status: { state: 'running', lastActivity: now - 5_000 },
        monitorState: 'coding',
        everActive: true,
        metrics: {
          cpuHistory: [0, 0, 0, 0, 0],
          outputLineCount: 0,
          lastOutputTime: now - 5_000,
          idleDuration: 5_000,
          outputRate: 0
        }
      }
      tracker.setDetectionDependencies({ stateFlipLog })
      ;(tracker as any).tasks.set(task.id, task)
      ;(tracker as any).detectWindowTitlePattern = vi.fn().mockResolvedValue({
        isComplete: false,
        isError: false,
        hasPrompt: false
      })
      ;(tracker as any).fetchIOCounters = vi.fn().mockResolvedValue(new Map())
      ;(tracker as any).determineMonitorState = vi.fn().mockReturnValue('idle')
      ;(tracker as any).stabilizeMonitorState = vi.fn().mockReturnValue('idle')
      ;(tracker as any).determineState = vi.fn().mockReturnValue('running')
      ;(tracker as any).stabilizeTaskState = vi.fn().mockReturnValue('running')

      await (tracker as any).updateTaskStatuses([{
        pid: task.pid,
        name: 'node.exe',
        command: 'codex',
        cpu: 0,
        memory: 80,
        startTime: task.startTime
      }])

      expect(tracker.getTaskById(task.id)?.monitorState).toBe('idle')
      expect(tracker.getTaskById(task.id)?.status.state).toBe('running')
      expect(stateFlipLog).not.toHaveBeenCalled()
    })
  })

  // ============================================================================================
  // MONOTONIC-CLOCK regressions (findings #11, #12).
  // ============================================================================================
  describe('R9 MONOTONIC-CLOCK cache/window robustness', () => {
    function makeTask(): AITask {
      const now = Date.now()
      return {
        id: 'mono-task',
        toolType: 'codex',
        pid: 7373,
        startTime: now - 60_000,
        status: { state: 'running', lastActivity: now - 1000 },
        monitorState: 'coding',
        metrics: { cpuHistory: [5, 5, 5], outputLineCount: 0, lastOutputTime: now - 1000, idleDuration: 1000, outputRate: 0 }
      }
    }

    // finding #11: CLI-parse staleness is measured on the monotonic clock. A backward wall-clock jump
    // must NOT make a >8s-old signal look fresh (the stale-completion false-complete vector).
    it('treats a >8s-old CLI-parse signal as stale by monotonic age even if the wall clock jumped back', () => {
      const task = makeTask()
      ;(tracker as any).tasks.set(task.id, task)
      // a cached completion signal stamped at monotonic 1000.
      ;(tracker as any)._cliParseSignals.set(task.id, {
        instanceId: task.id, progress: 1, confidence: 0.9,
        observedAt: Date.now() + 99_999_999, // wall-clock observedAt deliberately in the "future"
        observedAtMonotonic: 1_000,
        line: 'done', phase: 'completed'
      })
      // monotonic now is 1000 + 8.001s -> past the 8s TTL -> stale and evicted, regardless of observedAt.
      expect((tracker as any).getCliParseSignal(task, 1_000 + 8_001)).toBeUndefined()
      // and a fresh (within-TTL) monotonic now still returns it.
      ;(tracker as any)._cliParseSignals.set(task.id, {
        instanceId: task.id, progress: 0.5, confidence: 0.9,
        observedAt: Date.now(), observedAtMonotonic: 2_000, line: 'step', phase: 'working'
      })
      expect((tracker as any).getCliParseSignal(task, 2_000 + 5_000)?.phase).toBe('working')
    })

    // finding #12: the secondary confirmation timer (fixed 5s) must surface remaining <= 5000, not the
    // 8s primary window; and remaining is computed on the monotonic clock.
    it('reports confirmation remaining against the active timer window (secondary 5s, not 8s primary)', () => {
      const task = makeTask()
      ;(tracker as any).tasks.set(task.id, task)
      const fakeTimer = setTimeout(() => {}, 0)
      try {
        // secondary timer installed "just now" with its own 5s window.
        ;(tracker as any).confirmationTimers.set(task.id, {
          timer: fakeTimer, startedAtMonotonic: performance.now(), windowMs: 5000
        })
        const remaining = (tracker as any)._getConfirmationRemaining(task.id)
        expect(remaining).toBeGreaterThan(0)
        expect(remaining).toBeLessThanOrEqual(5000) // never the 8s primary window
      } finally {
        clearTimeout(fakeTimer)
        ;(tracker as any).confirmationTimers.delete(task.id)
      }
    })
  })

  describe('R9.F1 window-level AI disambiguation (§3.5)', () => {
    it('treats a plain npm-run-dev node.exe as non-AI and a claude node.exe as AI (same exe)', () => {
      // process identity is the gate: only the claude command line matches an AI signature.
      expect((tracker as any).detectAIToolType('node.exe', 'npm run dev')).toBe('other')
      expect((tracker as any).detectAIToolType('node.exe', 'node claude --resume')).toBe('claude-code')
    })

    // ASSERT_DETECT_WINDOW_LEVEL (§3.5): exercise the REAL scanForAITasks orchestrator with two
    // CO-EXISTING same-EXE (node.exe) processes that differ ONLY by command line. The discriminator
    // (detectAIToolType gate at scanForAITasks) must pick exactly the claude window and exclude the
    // plain `npm run dev` shell — not a tautological single-string lookup, but the live path that
    // resolves which of two simultaneous node.exe windows becomes an AI task.
    it('when a dev node.exe and a claude node.exe coexist, only the claude window becomes an AI task', async () => {
      const now = Date.now()
      const coexisting = [
        { pid: 4001, name: 'node.exe', command: 'C:\\Program Files\\nodejs\\node.exe npm run dev', cpu: 22, memory: 180, status: 'running', type: 'node', startTime: now - 60_000 },
        { pid: 4002, name: 'node.exe', command: 'C:\\Program Files\\nodejs\\node.exe claude --resume', cpu: 8, memory: 220, status: 'running', type: 'node', startTime: now - 50_000 }
      ] as unknown as Parameters<typeof tracker.scanForAITasks>[0]
      ;(mockProcessScanner.getAll as ReturnType<typeof vi.fn>).mockResolvedValue(coexisting)

      // both windows are alive simultaneously; the dev shell carries a plain PowerShell title while the
      // claude window advertises the tool — the resolver must not be fooled by the shared node.exe EXE.
      const windows = [
        { pid: 4001, hwnd: 9001, title: 'Windows PowerShell', processName: 'node.exe' },
        { pid: 4002, hwnd: 9002, title: 'claude --resume', processName: 'node.exe' }
      ] as unknown as Parameters<typeof tracker.scanForAITasks>[1]

      const created = await tracker.scanForAITasks(coexisting, windows)

      // exactly one task — the claude window — is tracked; the dev node.exe is excluded entirely.
      expect(created.length).toBe(1)
      expect(created[0].toolType).toBe('claude-code')
      expect(created[0].pid).toBe(4002)

      const inventory = tracker.getAllTasks()
      expect(inventory.length).toBe(1)
      expect(inventory.map(t => t.pid)).toEqual([4002])
      expect(inventory.map(t => t.pid)).not.toContain(4001)
      // the surviving task is the claude window, bound to the claude hwnd (not the dev shell's hwnd).
      expect(inventory[0].windowHwnd).toBe(9002)
    })

    it('does not admit a claude command whose only window evidence is a plain shell title', async () => {
      const now = Date.now()
      const processes = [{
        pid: 4101,
        name: 'node.exe',
        command: 'C:\\Program Files\\nodejs\\node.exe claude --resume',
        cpu: 8,
        memory: 220,
        status: 'running',
        type: 'node',
        startTime: now - 50_000
      }] as unknown as Parameters<typeof tracker.scanForAITasks>[0]
      const windows = [{
        pid: 4101,
        hwnd: 9101,
        title: 'Windows PowerShell',
        processName: 'node.exe'
      }] as unknown as Parameters<typeof tracker.scanForAITasks>[1]

      expect(await tracker.scanForAITasks(processes, windows)).toEqual([])
      expect(tracker.getActiveTasks()).toEqual([])
    })

    it('does not poll terminal content to admit a plain-title claude candidate', async () => {
      const readTail = vi.fn().mockResolvedValue({ ok: true, text: 'Claude Code\nHow can I help?' })
      tracker.setDetectionDependencies({
        contentReader: { readTail }
      })
      const now = Date.now()
      const processes = [{
        pid: 4102,
        name: 'node.exe',
        command: 'C:\\Program Files\\nodejs\\node.exe claude --resume',
        cpu: 8,
        memory: 220,
        status: 'running',
        type: 'node',
        startTime: now - 50_000
      }] as unknown as Parameters<typeof tracker.scanForAITasks>[0]
      const windows = [{
        pid: 4102,
        hwnd: 9102,
        title: 'Windows PowerShell',
        processName: 'node.exe'
      }] as unknown as Parameters<typeof tracker.scanForAITasks>[1]

      const created = await tracker.scanForAITasks(processes, windows)
      expect(created).toEqual([])
      expect(readTail).not.toHaveBeenCalled()
    })

    it('does not treat an attached but plain shell buffer as Codex content confirmation', async () => {
      const now = Date.now()
      const processes = [
        {
          pid: 4201,
          ppid: 4200,
          name: 'node.exe',
          command: 'node @openai/codex/bin/codex.js',
          cpu: 0,
          memory: 64,
          status: 'running',
          type: 'ai-tool',
          startTime: now - 50_000
        },
        {
          pid: 4202,
          ppid: 4201,
          name: 'codex.exe',
          command: 'codex run --native',
          cpu: 0,
          memory: 64,
          status: 'running',
          type: 'ai-tool',
          startTime: now - 49_000
        }
      ] as unknown as Parameters<typeof tracker.scanForAITasks>[0]
      tracker.setDetectionDependencies({
        contentReader: {
          readTail: vi.fn().mockResolvedValue({ ok: true, attached: true, text: 'PS C:\\work>' })
        }
      })

      expect(await tracker.scanForAITasks(processes)).toEqual([])
      expect(tracker.getAllTasks()).toEqual([])
    })

    it('admits an exact versioned Codex native process without reading terminal content', async () => {
      const readTail = vi.fn().mockResolvedValue({
        ok: true,
        attached: true,
        text: '› Continue\nmodel: gpt-5.4'
      })
      tracker.setDetectionDependencies({ contentReader: { readTail } })
      const now = Date.now()
      const nativeName = 'codex-native-resume-state-db-only-0.145.0.exe'
      const created = await tracker.scanForAITasks([{
        pid: 4301,
        ppid: 0,
        name: nativeName,
        command: `"C:\\tools\\${nativeName}"`,
        cpu: 0,
        memory: 128,
        status: 'running',
        type: 'ai-tool',
        startTime: now - 50_000,
        workingDir: 'C:\\work\\codex-native'
      }] as unknown as Parameters<typeof tracker.scanForAITasks>[0])

      expect(readTail).not.toHaveBeenCalled()
      expect(created).toHaveLength(1)
      expect(created[0]).toMatchObject({ pid: 4301, toolType: 'codex' })
    })

    it('detects antigravity (agy) by process identity', () => {
      expect((tracker as any).detectAIToolType('agy.exe', 'agy --yolo')).toBe('antigravity')
      expect((tracker as any).detectAIToolType('node.exe', 'node antigravity chat')).toBe('antigravity')
    })

    // ============================================================================================
    // BUG 3 (audit) regression: detectAIToolType claude pattern over-matched ANY path/arg merely
    // CONTAINING the substring 'claude' (the bare /\bclaude\b/ treats '-' and '/' as word boundaries,
    // so 'claude-clone' matched). A node.exe running e.g. a `claude-clone` dev server was wrongly
    // classified claude-code. The window-level test above only used 'npm run dev' so it never caught
    // this. The fix tightens detection to a real CLI invocation/binary TOKEN. BOTH directions are
    // asserted: the false-positive is gone AND the genuine invocations still classify.
    // ============================================================================================
    describe('BUG 3: detectAIToolType matches a CLI token, not a bare path substring', () => {
      it('does NOT classify a claude-clone / claude-chat dev-server node.exe as claude-code (false positive gone)', () => {
        // RED before fix: /\bclaude\b/ matched the 'claude' in 'claude-clone' / 'claude-chat-app'.
        expect((tracker as any).detectAIToolType('node.exe', 'C:/dev/claude-clone/node_modules/.bin/vite dev')).toBe('other')
        expect((tracker as any).detectAIToolType('node.exe', 'node C:/users/claude-chat-app/index.js')).toBe('other')
        // a user directory merely NAMED 'claude' in the path is not an invocation either.
        expect((tracker as any).detectAIToolType('node.exe', 'C:/Users/claude/project/node_modules/.bin/vite')).toBe('other')
        // the analogous agy false positive (agy-helper dir) is also excluded.
        expect((tracker as any).detectAIToolType('node.exe', 'node C:/dev/agy-helper/server.js')).toBe('other')
      })

      it('STILL detects genuine invocations (no false negative traded for the false-positive fix)', () => {
        expect((tracker as any).detectAIToolType('node.exe', 'claude')).toBe('claude-code')
        expect((tracker as any).detectAIToolType('node.exe', 'claude --resume')).toBe('claude-code')
        expect((tracker as any).detectAIToolType('node.exe', 'node C:/x/node_modules/@anthropic/claude/cli.js')).toBe('claude-code')
        expect((tracker as any).detectAIToolType('node.exe', 'npx claude')).toBe('claude-code')
        expect((tracker as any).detectAIToolType('node.exe', 'codex run')).toBe('codex')
        expect((tracker as any).detectAIToolType('node.exe', 'npx codex')).toBe('codex')
        expect((tracker as any).detectAIToolType('node.exe', 'gemini chat')).toBe('gemini-cli')
        expect((tracker as any).detectAIToolType('agy.exe', 'agy --yolo')).toBe('antigravity')
      })

      // ASSERT_DETECT_WINDOW_LEVEL extension: the live scanForAITasks orchestrator with TWO coexisting
      // node.exe processes — a `claude-clone` dev server and a genuine `claude --resume` — must track
      // ONLY the genuine claude window, not the path-substring false positive.
      it('when a claude-clone dev node.exe and a real claude node.exe coexist, only the real claude is an AI task', async () => {
        const now = Date.now()
        const coexisting = [
          { pid: 5001, name: 'node.exe', command: 'C:\\dev\\claude-clone\\node_modules\\.bin\\vite dev', cpu: 30, memory: 200, status: 'running', type: 'node', startTime: now - 60_000 },
          { pid: 5002, name: 'node.exe', command: 'C:\\Program Files\\nodejs\\node.exe claude --resume', cpu: 8, memory: 220, status: 'running', type: 'node', startTime: now - 50_000 }
        ] as unknown as Parameters<typeof tracker.scanForAITasks>[0]
        ;(mockProcessScanner.getAll as ReturnType<typeof vi.fn>).mockResolvedValue(coexisting)

        const windows = [
          { pid: 5001, hwnd: 9101, title: 'claude-clone - Vite', processName: 'node.exe' },
          { pid: 5002, hwnd: 9102, title: 'claude --resume', processName: 'node.exe' }
        ] as unknown as Parameters<typeof tracker.scanForAITasks>[1]

        const created = await tracker.scanForAITasks(coexisting, windows)

        expect(created.length).toBe(1)
        expect(created[0].toolType).toBe('claude-code')
        expect(created[0].pid).toBe(5002)
        const inventory = tracker.getAllTasks()
        expect(inventory.map(t => t.pid)).toEqual([5002])
        expect(inventory.map(t => t.pid)).not.toContain(5001)
      })
    })
  })
})
