import { execFile } from 'child_process'
import { promisify } from 'util'
import { CodingTool } from '@shared/types'
import { isVersionedCodexNativeExecutable, type ProcessInfo } from '@shared/types-extended'
import { PowerShellGateway, getPowerShellGateway } from './runtime/PowerShellGateway'

const execFileAsync = promisify(execFile)

type CompletionCallback = (tool: CodingTool) => void
type ProcessSnapshot = readonly Pick<ProcessInfo, 'name' | 'command'>[]
type ProcessSnapshotProvider = () => ProcessSnapshot | null | Promise<ProcessSnapshot | null>

// 严格的进程名白名单 - 只允许这些进程名用于检测
const VALID_PROCESS_NAMES = [
  'codex', 'claude', 'gemini', 'agy', 'node', 'cursor', 'code', 'windsurf',
  'opencode', 'aider', 'python', 'python3'
] as const
type ValidProcessName = typeof VALID_PROCESS_NAMES[number]

function isValidProcessName(name: string): name is ValidProcessName {
  return VALID_PROCESS_NAMES.includes(name.toLowerCase() as ValidProcessName)
}

// 工具检测配置
interface ToolDetectionConfig {
  processNames: ValidProcessName[]  // 可能的进程名 (严格类型)
  commandPatterns: string[]         // 命令行参数中的关键词
}

// 工具检测配置 - 使用精确匹配模式
interface ToolDetectionConfigExt extends ToolDetectionConfig {
  excludePatterns?: string[]  // 排除包含这些关键词的进程
  nativeBinaries?: string[]   // Layer 1: 原生二进制名(不需要命令行检查)
  windowTitlePatterns?: string[] // Layer 3: 窗口标题辅助匹配
  interpreterType?: 'node' | 'python' | 'none' // 解释器类型
}

const TOOL_DETECTION_CONFIG: Record<string, ToolDetectionConfigExt> = {
  'codex': {
    processNames: ['codex', 'node'],
    nativeBinaries: ['codex'],
    commandPatterns: ['@openai/codex', '/codex/bin/codex.js'],
    excludePatterns: ['codex-mcp', 'mcp-server'],
    windowTitlePatterns: ['codex'],
    interpreterType: 'node'
  },
  'claude-code': {
    processNames: ['claude', 'node'],
    nativeBinaries: ['claude'],
    commandPatterns: ['@anthropic-ai/claude-code', '/claude-code/cli.js'],
    excludePatterns: ['mcp-server'],
    windowTitlePatterns: ['claude'],
    interpreterType: 'node'
  },
  'gemini-cli': {
    processNames: ['gemini', 'node'],
    nativeBinaries: ['gemini'],
    commandPatterns: ['gemini-cli', '@google/gemini-cli'],
    excludePatterns: ['mcp-server'],
    windowTitlePatterns: ['gemini'],
    interpreterType: 'node'
  },
  // source: 01-spec §3.1 — antigravity (agy) coexists with gemini-cli (gemini ~2026-06 EOL).
  'antigravity': {
    processNames: ['agy', 'node'],
    nativeBinaries: ['agy'],
    commandPatterns: ['agy', 'antigravity'],
    excludePatterns: ['mcp-server'],
    windowTitlePatterns: ['antigravity', 'agy'],
    interpreterType: 'node'
  },
  'opencode': {
    processNames: ['opencode', 'node'],
    nativeBinaries: ['opencode'],
    commandPatterns: ['opencode'],
    excludePatterns: ['mcp-server'],
    windowTitlePatterns: ['opencode'],
    interpreterType: 'node'
  },
  'aider': {
    processNames: ['aider', 'python', 'python3'],
    nativeBinaries: ['aider'],
    commandPatterns: ['aider'],
    excludePatterns: ['mcp-server'],
    windowTitlePatterns: ['aider'],
    interpreterType: 'python'
  },
  'cursor': {
    processNames: ['cursor'],
    nativeBinaries: ['cursor'],
    commandPatterns: [],
    windowTitlePatterns: ['cursor'],
    interpreterType: 'none'
  },
  'windsurf': {
    processNames: ['windsurf'],
    nativeBinaries: ['windsurf'],
    commandPatterns: [],
    windowTitlePatterns: ['windsurf'],
    interpreterType: 'none'
  },
  'continue-dev': {
    processNames: ['node'],
    nativeBinaries: [],
    commandPatterns: ['continue', '@continue/extension'],
    excludePatterns: ['mcp-server'],
    windowTitlePatterns: ['continue'],
    interpreterType: 'node'
  },
  'cline': {
    processNames: ['node'],
    nativeBinaries: [],
    commandPatterns: ['cline'],
    excludePatterns: ['mcp-server'],
    windowTitlePatterns: ['cline'],
    interpreterType: 'node'
  }
}

export class ToolMonitor {
  private readonly powerShellGateway: PowerShellGateway
  private timeoutId: ReturnType<typeof setTimeout> | null = null
  private tools: CodingTool[] = []
  private previousStatus = new Map<string, boolean>()
  private completionArmed = new Set<string>()
  private onCompletion: CompletionCallback | null = null
  private statusResetTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private isStopped: boolean = true

  // 通知去重：记录每个工具最后一次发送完成通知的时间戳
  private lastNotificationTime = new Map<string, number>()
  private static readonly NOTIFICATION_DEDUP_WINDOW_MS = 30000 // 30秒内同一工具不重复通知
  private static readonly OS_PROBE_RETRY_COOLDOWN_MS = 60_000
  private tasklistRetryAfterMs = 0
  private interpreterCommandLineRetryAfterMs = 0
  private processSnapshotProvider: ProcessSnapshotProvider | null = null

  // 智能轮询配置
  private baseIntervalMs: number = 3000
  private activeIntervalMs: number = 1000  // 活跃时快速轮询
  private idleIntervalMs: number = 5000    // 空闲时慢速轮询
  private currentIntervalMs: number = 3000
  private consecutiveIdleCount: number = 0
  private idleThreshold: number = 3  // 连续3次空闲后切换到慢速模式

  // source: 0602/00-overview §MONOTONIC-CLOCK — dedup window is a cooldown; it must use a monotonic
  // clock so a wall-clock jump (NTP/manual) never suppresses or spuriously fires completion toasts.
  // Injected (default performance.now) for deterministic tests, mirroring RequestContinueScheduler.
  private readonly monotonicNow: () => number

  constructor(
    powerShellGateway: PowerShellGateway = getPowerShellGateway(),
    monotonicNow: () => number = () => performance.now()
  ) {
    this.powerShellGateway = powerShellGateway
    this.monotonicNow = monotonicNow
  }

  setProcessSnapshotProvider(provider: ProcessSnapshotProvider | null): void {
    this.processSnapshotProvider = provider
  }

  start(
    tools: CodingTool[],
    checkIntervalMs: number,
    onCompletion: CompletionCallback
  ): void {
    this.isStopped = false
    this.tools = tools
    this.onCompletion = onCompletion
    this.baseIntervalMs = checkIntervalMs
    this.currentIntervalMs = checkIntervalMs

    // The first reliable observation is a baseline, never a synthetic task start.
    this.previousStatus.clear()
    this.completionArmed.clear()

    // Run initial check and start smart polling
    this.runCheckAndSchedule()
  }

  stop(): void {
    this.isStopped = true
    this.onCompletion = null

    if (this.timeoutId) {
      clearTimeout(this.timeoutId)
      this.timeoutId = null
    }

    // 清理所有状态重置定时器
    this.statusResetTimers.forEach((timer) => clearTimeout(timer))
    this.statusResetTimers.clear()

    // 清理通知去重记录与启动基线
    this.lastNotificationTime.clear()
    this.previousStatus.clear()
    this.completionArmed.clear()

    // 重置轮询状态
    this.consecutiveIdleCount = 0
    this.currentIntervalMs = this.baseIntervalMs
  }

  // 智能轮询调度
  private runCheckAndSchedule(): void {
    void this.checkTools()
      .catch((error) => {
        console.warn(
          'ToolMonitor: process check failed; retrying on the next interval:',
          error instanceof Error ? error.message : 'Unknown error'
        )
        // An unavailable inventory is not evidence that a tool completed.
        this.previousStatus.clear()
        this.completionArmed.clear()
        this.adjustPollingInterval(false)
      })
      .finally(() => {
        if (!this.isStopped) this.scheduleNextCheck()
      })
  }

  private scheduleNextCheck(): void {
    if (this.isStopped) return

    if (this.timeoutId) {
      clearTimeout(this.timeoutId)
    }

    this.timeoutId = setTimeout(() => {
      if (this.isStopped) return
      this.runCheckAndSchedule()
    }, this.currentIntervalMs)
  }

  // 根据活跃状态调整轮询间隔
  private adjustPollingInterval(hasActiveTools: boolean): void {
    if (hasActiveTools) {
      // 有工具运行时，使用快速轮询
      this.currentIntervalMs = this.activeIntervalMs
      this.consecutiveIdleCount = 0
    } else {
      // 空闲时，逐步降低轮询频率
      this.consecutiveIdleCount++
      if (this.consecutiveIdleCount >= this.idleThreshold) {
        this.currentIntervalMs = this.idleIntervalMs
      } else {
        this.currentIntervalMs = this.baseIntervalMs
      }
    }
  }

  private scheduleStatusReset(toolId: string, delay: number = 5000): void {
    if (this.isStopped) return

    // 清除之前的定时器
    const existing = this.statusResetTimers.get(toolId)
    if (existing) {
      clearTimeout(existing)
    }

    const timer = setTimeout(() => {
      if (this.isStopped) return
      const tool = this.tools.find(t => t.id === toolId)
      if (tool) {
        tool.status = 'idle'
      }
      this.statusResetTimers.delete(toolId)
    }, delay)

    this.statusResetTimers.set(toolId, timer)
  }

  private async checkTools(): Promise<void> {
    // 已停止时不做任何检查
    if (this.isStopped) return

    let hasActiveTools = false
    const failedToolDetections: Map<string, string> = new Map()

    // Reuse the coordinator-owned process inventory when available. The legacy tasklist/CIM path
    // remains only for standalone ToolMonitor consumers.
    let allProcessNames: Set<string>
    let commandLines: string[] | null = null
    if (this.processSnapshotProvider) {
      try {
        const processes = await this.processSnapshotProvider()
        if (processes === null) {
          this.adjustPollingInterval(false)
          return
        }
        const normalized = processes
          .map(process => ({
            name: process.name.split(/[\\/]/).at(-1)?.toLowerCase() ?? '',
            command: process.command?.trim() ?? ''
          }))
          // DevHub runs bounded CLI capability probes at startup. They are not user sessions.
          .filter(process => !/(?:^|\s)--version(?:\s|$)/i.test(process.command))
        allProcessNames = new Set(normalized.map(process => process.name).filter(Boolean))
        commandLines = normalized
          .filter(process => ['node.exe', 'python.exe', 'python3.exe'].includes(process.name))
          .map(process => process.command)
          .filter(Boolean)
      } catch (error) {
        console.warn('ToolMonitor: shared process snapshot unavailable, using OS fallback:', error)
        allProcessNames = await this.getAllProcessNames()
      }
    } else {
      try {
        allProcessNames = await this.getAllProcessNames()
      } catch (error) {
        const errorMsg = error instanceof Error ? error.message : 'Unknown error'
        console.warn(`Failed to get process list: ${errorMsg}`)
        // A failed inventory invalidates the baseline; never turn recovery into completion.
        this.previousStatus.clear()
        this.completionArmed.clear()
        this.adjustPollingInterval(false)
        return
      }
    }

    // 二次检查：获取进程列表期间可能已被 stop()
    if (this.isStopped) return

    // 预先获取命令行信息（有 node 或 python 进程时需要）
    const needsCommandLines = allProcessNames.has('node.exe') ||
      allProcessNames.has('python.exe') || allProcessNames.has('python3.exe')
    if (needsCommandLines && commandLines === null) {
      try {
        commandLines = await this.getInterpreterCommandLines()
      } catch (error) {
        console.warn(
          'Failed to get interpreter command lines:',
          error instanceof Error ? error.message : 'Unknown error'
        )
        // 如果无法获取详细命令行，则解释器进程检测会失败
        // 这是可接受的，至少进程列表是可用的
      }
    }

    for (const tool of this.tools) {
      // 检查是否已停止
      if (this.isStopped) return

      try {
        const detection = this.isToolDetected(tool.id, allProcessNames, commandLines)
        const hasBaseline = this.previousStatus.has(tool.id)
        const wasRunning = this.previousStatus.get(tool.id) ?? false

        if (detection === null) {
          if (wasRunning) hasActiveTools = true
          continue
        }

        const isRunning = detection

        if (isRunning) {
          hasActiveTools = true
        }

        if (!hasBaseline) {
          tool.status = isRunning ? 'running' : 'idle'
          if (isRunning) {
            tool.lastRunAt = Date.now()
          }
          this.previousStatus.set(tool.id, isRunning)
          continue
        }

        // Only a post-baseline idle -> running edge can arm a completion callback.
        if (isRunning) {
          if (!wasRunning) {
            this.completionArmed.add(tool.id)
          }
          tool.status = 'running'
          tool.lastRunAt = Date.now()
        } else if (wasRunning && this.completionArmed.delete(tool.id)) {
          tool.status = 'completed'
          tool.lastCompletedAt = Date.now()

          if (this.shouldSendNotification(tool.id)) {
            this.lastNotificationTime.set(tool.id, this.monotonicNow())
            this.onCompletion?.(tool)
          }

          this.scheduleStatusReset(tool.id)
        } else {
          tool.status = 'idle'
        }

        this.previousStatus.set(tool.id, isRunning)
      } catch (error) {
        // 改进：单个工具检测失败，记录但不中断其他工具检测
        const errorMsg = error instanceof Error ? error.message : 'Unknown error'
        failedToolDetections.set(tool.id, errorMsg)
        console.warn(`Tool detection failed for ${tool.id}: ${errorMsg}`)

        // 改进：失败时保留原有状态，不更新
        // 这样多次失败也不会造成虚假状态转变
      }
    }

    // 改进：在循环结束后统一日志输出失败信息
    if (failedToolDetections.size > 0) {
      const failedList = Array.from(failedToolDetections.entries())
        .map(([id, err]) => `${id}(${err})`)
        .join('; ')
      console.warn(`Tool detection batch had ${failedToolDetections.size} failures: ${failedList}`)
    }

    // 根据活跃状态调整下次轮询间隔
    this.adjustPollingInterval(hasActiveTools)
  }

  // 检查是否应该发送通知（去重逻辑）
  private shouldSendNotification(toolId: string): boolean {
    if (this.isStopped) return false

    const lastTime = this.lastNotificationTime.get(toolId)
    if (lastTime === undefined) return true

    // MONOTONIC-CLOCK: elapsed since last notification must be measured monotonically.
    return (this.monotonicNow() - lastTime) >= ToolMonitor.NOTIFICATION_DEDUP_WINDOW_MS
  }

  // 一次性获取所有进程名称（CSV 格式，解析后返回 Set）
  private async getAllProcessNames(): Promise<Set<string>> {
    if (this.monotonicNow() >= this.tasklistRetryAfterMs) {
      try {
        const { stdout } = await execFileAsync(
          'tasklist',
          ['/FO', 'CSV', '/NH'],
          { windowsHide: true, timeout: 5000 }
        )
        this.tasklistRetryAfterMs = 0
        const names = new Set<string>()
        for (const line of stdout.split('\n')) {
          const trimmed = line.trim()
          if (!trimmed) continue
          // CSV format: "ImageName","PID","Session Name","Session#","Mem Usage"
          const match = trimmed.match(/^"([^"]+)"/)
          if (match) names.add(match[1].toLowerCase())
        }
        return names
      } catch (error) {
        this.tasklistRetryAfterMs = this.monotonicNow() +
          ToolMonitor.OS_PROBE_RETRY_COOLDOWN_MS
        console.warn(
          'tasklist process list failed; using Get-Process fallback:',
          error instanceof Error ? error.message : 'Unknown error'
        )
      }
    }

    const stdout = await this.powerShellGateway.execute(
      '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Get-Process -ErrorAction Stop | Select-Object -ExpandProperty ProcessName',
      {
        label: 'tool-monitor:process-names-fallback',
        maxBuffer: 1024 * 1024,
        timeoutMs: 5000,
        windowsHide: true
      }
    )
    const names = new Set<string>()
    for (const line of stdout.split('\n')) {
      const name = line.trim().toLowerCase()
      if (name) names.add(name.endsWith('.exe') ? name : `${name}.exe`)
    }
    return names
  }

  // 获取所有 node/python 解释器进程的命令行（仅调用一次）
  private async getInterpreterCommandLines(): Promise<string[] | null> {
    if (this.monotonicNow() < this.interpreterCommandLineRetryAfterMs) return null

    try {
      const stdout = await this.powerShellGateway.execute(
        "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Get-CimInstance Win32_Process -Filter \"Name = 'node.exe' OR Name = 'python.exe' OR Name = 'python3.exe'\" -OperationTimeoutSec 3 -ErrorAction Stop | Select-Object -ExpandProperty CommandLine",
        {
          label: 'tool-monitor:interpreter-command-lines',
          maxBuffer: 1024 * 1024,
          timeoutMs: 5000,
          windowsHide: true
        }
      )
      this.interpreterCommandLineRetryAfterMs = 0
      return stdout.split('\n').filter(l => l.trim())
    } catch (error) {
      this.interpreterCommandLineRetryAfterMs = this.monotonicNow() +
        ToolMonitor.OS_PROBE_RETRY_COOLDOWN_MS
      console.warn(
        'PowerShell command line check failed:',
        error instanceof Error ? error.message : 'Unknown error'
      )
      return null
    }
  }

  // 多层检测: Layer 1 原生二进制 → Layer 2 命令行参数 → Layer 3 窗口标题辅助
  private isToolDetected(
    toolId: string,
    allProcessNames: Set<string>,
    commandLines: string[] | null
  ): boolean | null {
    const config = TOOL_DETECTION_CONFIG[toolId]
    if (!config) {
      return false
    }

    if (toolId === 'codex' && Array.from(allProcessNames).some(isVersionedCodexNativeExecutable)) {
      return true
    }

    // Layer 1: 原生二进制名匹配 (最快，零解析开销)
    if (config.nativeBinaries && config.nativeBinaries.length > 0) {
      for (const binary of config.nativeBinaries) {
        if (allProcessNames.has(`${binary}.exe`)) {
          // 原生二进制直接命中，无需进一步检查
          return true
        }
      }
    }

    // Layer 2: 解释器进程 + 命令行参数匹配
    const interpreterNames: string[] = []
    if (config.interpreterType === 'node') {
      interpreterNames.push('node')
    } else if (config.interpreterType === 'python') {
      interpreterNames.push('python', 'python3')
    }

    let interpreterPresent = false
    for (const pName of interpreterNames) {
      if (!isValidProcessName(pName)) continue
      if (!allProcessNames.has(`${pName}.exe`)) continue
      interpreterPresent = true

      // 解释器进程需要进一步检查命令行参数
      if (commandLines === null || config.commandPatterns.length === 0) continue
      for (const line of commandLines) {
        const lowerLine = line.toLowerCase()
        const matchesPattern = config.commandPatterns.some(p => lowerLine.includes(p.toLowerCase()))
        if (!matchesPattern) continue
        const isExcluded = config.excludePatterns?.some(p => lowerLine.includes(p.toLowerCase())) ?? false
        if (!isExcluded) return true
      }
    }

    if (interpreterPresent && commandLines === null && config.commandPatterns.length > 0) {
      return null
    }

    // Layer 2 fallback: 对于无解释器类型的独立应用 (cursor, windsurf)
    if (config.interpreterType === 'none') {
      for (const pName of config.processNames) {
        if (!isValidProcessName(pName)) continue
        if (allProcessNames.has(`${pName}.exe`)) {
          return true
        }
      }
    }

    return false
  }


  getToolStatus(toolId: string): CodingTool | undefined {
    return this.tools.find((t) => t.id === toolId)
  }

  getAllToolStatus(): CodingTool[] {
    return [...this.tools]
  }

  async checkToolNow(toolId: string): Promise<CodingTool | undefined> {
    const tool = this.tools.find((t) => t.id === toolId)
    if (!tool) return undefined

    const allProcessNames = await this.getAllProcessNames()
    let commandLines: string[] | null = null
    const needsCommandLines = allProcessNames.has('node.exe') ||
      allProcessNames.has('python.exe') || allProcessNames.has('python3.exe')
    if (needsCommandLines) {
      commandLines = await this.getInterpreterCommandLines()
    }
    const detection = this.isToolDetected(tool.id, allProcessNames, commandLines)
    if (detection !== null) tool.status = detection ? 'running' : 'idle'

    return tool
  }

  // 获取当前轮询间隔（用于调试）
  getCurrentInterval(): number {
    return this.currentIntervalMs
  }
}
