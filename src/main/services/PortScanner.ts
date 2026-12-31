import { execFile } from 'child_process'
import { performance } from 'node:perf_hooks'
import kill from 'tree-kill'
import {
  PortInfo, PortState, COMMON_DEV_PORTS, DEV_PROCESS_PATTERNS, PROTECTED_PROCESSES, isProtectedProcess,
  PortTopologyData, TopologyNode, TopologyEdge,
  PortFocusData, PortConnection, ProcessInfo, ProcessInfoExtended
} from '@shared/types-extended'
import type { PortDetailTarget } from '@shared/schemas/r8-runtime'
import { createPortTopologyNodeId } from '@shared/topology/scope'
import { auditLogger } from './AuditLogger'
import { SystemInformationAdapter } from './integrations/SystemInformationAdapter'
import { readWin32ProcessNames } from './integrations/Win32ProcessNames'
import { PowerShellGateway, getPowerShellGateway } from './runtime/PowerShellGateway'

type NetstatExecutor = (signal?: AbortSignal) => Promise<string>
type SystemInformationPortSource = Pick<SystemInformationAdapter, 'listNetworkPorts'>
type ProcessPortOwner = Extract<PortDetailTarget['owner'], { kind: 'process' }>
type ExactPortSocket = Pick<PortInfo, 'protocol' | 'localAddress' | 'port'>
type PortScanResult = {
  ports: PortInfo[]
  coverage: Readonly<{ TCP: boolean; UDP: boolean }>
}
type ProcessNameObservation = { name: string; nativeOnly: boolean }

const PROCESS_NAME_TIMEOUT_MS = 5_000
const PROCESS_NAME_RETRY_COOLDOWN_MS = 60_000

function toPowerShellString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`
}

function normalizeGenerationBoundKillError(error: unknown): Error & { code: string } {
  const message = error instanceof Error ? error.message : String(error)
  const code = message.includes('E_STALE')
    ? 'E_STALE'
    : message.includes('E_PERMISSION')
      ? 'E_PERMISSION'
      : 'E_UNAVAILABLE'
  const summary = code === 'E_STALE'
    ? 'port owner generation changed before termination'
    : code === 'E_PERMISSION'
      ? 'port owner is not eligible for termination'
      : 'port owner could not be terminated'
  return Object.assign(new Error(`${code}:${summary}`), { code })
}

function endpointHost(localAddress: string, port: number): string {
  const bracketed = localAddress.match(/^\[([^\]]+)]:(\d+)$/)
  if (bracketed && Number(bracketed[2]) === port) return bracketed[1] ?? localAddress
  const suffix = `:${port}`
  return localAddress.endsWith(suffix) ? localAddress.slice(0, -suffix.length) : localAddress
}

function defaultNetstatExecutor(signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile('netstat', ['-ano', '-p', 'TCP'], {
      timeout: 2500,
      windowsHide: true
    }, (error, stdout) => {
      signal?.removeEventListener('abort', abort)
      if (error) reject(error)
      else resolve(stdout)
    })
    const abort = () => {
      child.kill()
      const error = new Error('netstat aborted')
      error.name = 'AbortError'
      reject(error)
    }
    if (signal?.aborted) abort()
    else signal?.addEventListener('abort', abort, { once: true })
  })
}

function isUsablePortInfo(port: unknown): port is PortInfo {
  if (!port || typeof port !== 'object') return false
  const candidate = port as Partial<PortInfo>
  return Number.isInteger(candidate.port)
    && Number.isInteger(candidate.pid)
    && typeof candidate.processName === 'string'
    && typeof candidate.state === 'string'
    && typeof candidate.protocol === 'string'
    && typeof candidate.localAddress === 'string'
    && typeof candidate.foreignAddress === 'string'
    && (candidate.port ?? 0) > 0
    && (candidate.pid ?? 0) > 0
}

export class PortScanner {
  private readonly processNameCache = new Map<number, ProcessNameObservation>()
  private scanAllInFlight: Promise<PortScanResult> | null = null
  private processNameRetryAfterMonotonic = 0
  private readonly powerShellGateway: PowerShellGateway

  constructor(
    powerShellGateway: PowerShellGateway = getPowerShellGateway(),
    private readonly systemInformation: SystemInformationPortSource = new SystemInformationAdapter(),
    private readonly executeNetstat: NetstatExecutor = defaultNetstatExecutor,
    private readonly readProcessNames = readWin32ProcessNames
  ) {
    this.powerShellGateway = powerShellGateway
  }

  private executePowerShell<T = string>(
    script: string,
    options: {
      label: string
      maxBuffer?: number
      parser?: (stdout: string) => T
      signal?: AbortSignal
      timeoutMs?: number
    }
  ): Promise<T> {
    return this.powerShellGateway.execute(script, {
      encoding: 'utf8',
      executionPolicyBypass: true,
      killOnTimeout: true,
      label: options.label,
      maxBuffer: options.maxBuffer,
      nonInteractive: true,
      parser: options.parser,
      signal: options.signal,
      timeoutMs: options.timeoutMs ?? 15000,
      windowsHide: true
    })
  }

  async scanAll(): Promise<PortInfo[]> {
    return (await this.scanAllWithCoverage()).ports
  }

  async scanAllWithCoverage(): Promise<PortScanResult> {
    const scan = this.scanAllInFlight ?? this.scanAllUncached()
    if (!this.scanAllInFlight) this.scanAllInFlight = scan

    try {
      const result = await scan
      return {
        ports: this.clonePorts(result.ports),
        coverage: { ...result.coverage }
      }
    } finally {
      if (this.scanAllInFlight === scan) this.scanAllInFlight = null
    }
  }

  async getExactPortOwnerPids(target: ExactPortSocket, signal?: AbortSignal): Promise<number[]> {
    const host = endpointHost(target.localAddress, target.port)
    const cmdlet = target.protocol === 'UDP' ? 'Get-NetUDPEndpoint' : 'Get-NetTCPConnection'
    const stdout = await this.executePowerShell(
      `$rows = @(${cmdlet} -LocalPort ${target.port} -ErrorAction Stop | Where-Object { $_.LocalAddress -eq ${toPowerShellString(host)} })
$pids = @($rows | ForEach-Object { [int]$_.OwningProcess } | Sort-Object -Unique)
ConvertTo-Json -InputObject $pids -Compress`,
      {
        label: 'port-exact-owner',
        maxBuffer: 256 * 1024,
        signal,
        timeoutMs: 3_000
      }
    )
    const parsed: unknown = JSON.parse(stdout.trim())
    if (!Array.isArray(parsed) || parsed.some(pid => !Number.isSafeInteger(pid) || Number(pid) < 0)) {
      throw new Error('Malformed exact port owner response')
    }
    return [...new Set(parsed.map(Number))]
  }

  private async scanAllUncached(): Promise<PortScanResult> {
    this.processNameCache.clear()
    try {
      const systemInformationPorts = await this.systemInformation.listNetworkPorts()
      const systemInformationData = systemInformationPorts.success && systemInformationPorts.data
        ? systemInformationPorts.data.filter(isUsablePortInfo)
        : []
      if (systemInformationData.length > 0) {
        const unresolvedPorts = systemInformationData.filter(port => (
          !port.processName.trim() || port.processName === `PID:${port.pid}`
        ))
        for (const port of systemInformationData) {
          if (port.processName.trim() && port.processName !== `PID:${port.pid}`) {
            this.processNameCache.set(port.pid, { name: port.processName, nativeOnly: false })
          }
        }
        if (unresolvedPorts.length > 0) await this.enrichProcessNames(unresolvedPorts)
        return {
          ports: systemInformationData,
          coverage: { TCP: true, UDP: true }
        }
      }
    } catch {
      // Fall through to the native netstat source.
    }

    const stdout = await this.executeNetstat()
    return {
      ports: await this.parseNetstatOutput(stdout),
      coverage: { TCP: true, UDP: false }
    }
  }

  private clonePorts(ports: readonly PortInfo[]): PortInfo[] {
    return ports.map(port => ({ ...port }))
  }

  async scanCommonPorts(): Promise<PortInfo[]> {
    const allPorts = await this.scanAll()
    return allPorts.filter(p => COMMON_DEV_PORTS.includes(p.port as typeof COMMON_DEV_PORTS[number]))
  }

  async checkPort(port: number): Promise<PortInfo | null> {
    const focusData = await this.getPortDetailIncremental(port)
    return focusData?.port ?? null
  }

  async isPortAvailable(port: number): Promise<boolean> {
    const info = await this.checkPort(port)
    return info === null
  }

  async releasePort(port: number): Promise<boolean> {
    const info = await this.checkPort(port)
    if (!info) return true

    return this.releaseResolvedPort(info)
  }

  async releasePortTarget(target: PortDetailTarget): Promise<boolean> {
    if (target.owner.kind !== 'process') {
      throw Object.assign(new Error('E_UNAVAILABLE:ownerless port cannot be released'), { code: 'E_UNAVAILABLE' })
    }
    const owner = target.owner

    const info = (await this.scanAll()).find(port => (
      port.port === target.port
      && port.protocol === target.protocol
      && port.localAddress === target.localAddress
      && port.pid === owner.pid
    ))
    if (!info) {
      throw Object.assign(new Error('E_STALE:port release target is no longer current'), { code: 'E_STALE' })
    }

    return this.releaseResolvedPort(info, owner)
  }

  private async releaseResolvedPort(
    info: PortInfo,
    exactOwner?: ProcessPortOwner
  ): Promise<boolean> {
    const port = info.port

    if (exactOwner) {
      try {
        const result = await this.killProcessGenerationBound(exactOwner)
        auditLogger.log(
          'port:release',
          { port, pid: info.pid, processName: result.processName },
          result.released ? 'success' : 'error',
          result.released ? undefined : 'process termination failed'
        )
        return result.released
      } catch (error) {
        const normalized = normalizeGenerationBoundKillError(error)
        const code = normalized && typeof normalized === 'object' && 'code' in normalized
          ? String(normalized.code)
          : 'E_UNAVAILABLE'
        auditLogger.log(
          'port:release',
          { port, pid: info.pid, processName: info.processName },
          code === 'E_PERMISSION' ? 'refused' : 'error',
          code
        )
        throw normalized
      }
    }

    // 1. Get process name
    const observation = this.processNameCache.get(info.pid)
    const processName = observation?.name ?? info.processName
    const processBasename = processName.trim().split(/[\\/]/).pop()?.toLowerCase() ?? ''
    const processNames = new Set([
      processBasename,
      processBasename.endsWith('.exe') ? processBasename : `${processBasename}.exe`
    ])

    // 2. Protected process check
    if ([...processNames].some(isProtectedProcess)) {
      console.warn(`Refused: port ${port} held by protected process ${processName}`)
      auditLogger.log('port:release', { port, pid: info.pid, processName }, 'refused', 'protected process')
      return false
    }

    // 3. Dev process check
    if (!DEV_PROCESS_PATTERNS.some(pattern => processNames.has(pattern.toLowerCase()))) {
      console.warn(`Refused: port ${port} held by non-dev process ${processName}`)
      auditLogger.log('port:release', { port, pid: info.pid, processName }, 'refused', 'non-dev process')
      return false
    }

    if (!observation || observation.nativeOnly) {
      // A display-only name must not grant the legacy release an authority the CIM path lacked.
      const confirmedNames = await this.readCimProcessNames(new Set([info.pid]))
      if (processName !== info.processName || confirmedNames.get(info.pid) !== processName) {
        auditLogger.log('port:release', { port, pid: info.pid, processName }, 'refused', 'process name not confirmed')
        return false
      }
      // Keep the live socket check last; confirmation can wait for the bounded CIM query.
      const current = await this.checkPort(port)
      if (current?.port !== port || current.protocol !== info.protocol || current.localAddress !== info.localAddress
        || current.state !== info.state || current.pid !== info.pid) {
        auditLogger.log('port:release', { port, pid: info.pid, processName }, 'refused', 'socket owner changed')
        return false
      }
    }

    try {
      const released = await this.killProcessGracefully(info.pid)
      auditLogger.log(
        'port:release',
        { port, pid: info.pid, processName },
        released ? 'success' : 'error',
        released ? undefined : 'process termination failed'
      )
      return released
    } catch (error) {
      const normalized = error
      const code = normalized && typeof normalized === 'object' && 'code' in normalized
        ? String(normalized.code)
        : 'E_UNAVAILABLE'
      auditLogger.log(
        'port:release',
        { port, pid: info.pid, processName },
        code === 'E_PERMISSION' ? 'refused' : 'error',
        code
      )
      throw normalized
    }
  }

  private async killProcessGenerationBound(owner: ProcessPortOwner): Promise<{ released: boolean; processName: string }> {
    const devProcesses = DEV_PROCESS_PATTERNS.map(pattern => toPowerShellString(pattern.toLowerCase())).join(', ')
    const protectedProcesses = [...PROTECTED_PROCESSES].map(name => toPowerShellString(name.toLowerCase())).join(', ')
    const script = `
$ErrorActionPreference = 'Stop'
$process = $null
try {
  $process = [System.Diagnostics.Process]::GetProcessById(${owner.pid})
  $safeHandle = $process.SafeHandle
  if ($safeHandle.IsInvalid -or $safeHandle.IsClosed) { throw 'E_STALE:process handle is not valid' }
  $startedAt = ([DateTimeOffset]$process.StartTime).ToUnixTimeMilliseconds()
  if ($startedAt -ne [long]${owner.processStartedAt}) { throw 'E_STALE:process generation changed' }
  $name = $process.ProcessName.Trim().ToLowerInvariant()
  $nameWithExtension = if ($name.EndsWith('.exe')) { $name } else { "$name.exe" }
  $protectedProcesses = @(${protectedProcesses})
  if ($protectedProcesses -contains $name -or $protectedProcesses -contains $nameWithExtension) { throw 'E_PERMISSION:protected process' }
  $devProcesses = @(${devProcesses})
  if ($devProcesses -notcontains $name -and $devProcesses -notcontains $nameWithExtension) { throw 'E_PERMISSION:non-development process' }
  $process.Kill()
  if (-not $process.WaitForExit(3000)) { throw 'E_UNAVAILABLE:process did not exit' }
  "true|$name"
} finally {
  if ($null -ne $process) { $process.Dispose() }
}`

    try {
      return await this.executePowerShell(script, {
        label: 'port-scanner:release-exact-process',
        timeoutMs: 5_000,
        parser: stdout => {
          const [released, processName = ''] = stdout.trim().split(/\r?\n/).at(-1)?.trim().split('|', 2) ?? []
          if (!processName) throw new Error('E_UNAVAILABLE:process name was not returned')
          return { released: released.toLowerCase() === 'true', processName }
        }
      })
    } catch (error) {
      throw normalizeGenerationBoundKillError(error)
    }
  }

  private killProcessGracefully(pid: number): Promise<boolean> {
    return new Promise((resolve) => {
      kill(pid, 'SIGTERM', (err) => {
        if (err) {
          kill(pid, 'SIGKILL', (err2) => resolve(!err2))
        } else {
          resolve(true)
        }
      })
    })
  }

  async findAvailablePort(startPort: number): Promise<number> {
    const ports = await this.scanAll()
    const usedPorts = new Set(ports.map(p => p.port))

    let port = startPort
    while (usedPorts.has(port)) {
      port++
      if (port > 65535) throw new Error('No available ports')
    }
    return port
  }

  async detectConflicts(projectPorts: number[]): Promise<PortInfo[]> {
    const allPorts = await this.scanAll()
    return allPorts.filter(p => projectPorts.includes(p.port))
  }

  private async parseNetstatOutput(output: string): Promise<PortInfo[]> {
    const lines = output.split('\n').slice(4) // Skip header lines
    const ports: PortInfo[] = []

    for (const line of lines) {
      const parts = line.trim().split(/\s+/)
      if (parts.length < 5) continue

      const [protocol, localAddr, foreignAddr, state, pidStr] = parts
      if (protocol !== 'TCP') continue

      const localParts = localAddr.split(':')
      const port = parseInt(localParts[localParts.length - 1], 10)
      const pid = parseInt(pidStr, 10)

      if (isNaN(port) || isNaN(pid) || pid === 0) continue

      const normalizedState = this.normalizeState(state)
      if (normalizedState === null) continue

      ports.push({
        port,
        pid,
        processName: this.getProcessName(pid),
        state: normalizedState,
        protocol: 'TCP',
        localAddress: localAddr,
        foreignAddress: foreignAddr || '*:*',
        source: 'netstat'
      })
    }

    // Get process names for all PIDs
    await this.enrichProcessNames(ports)
    return ports
  }

  private normalizeState(state: string): PortState | null {
    const stateMap: Record<string, PortState> = {
      'LISTENING': 'LISTENING',
      'ESTABLISHED': 'ESTABLISHED',
      'TIME_WAIT': 'TIME_WAIT',
      'CLOSE_WAIT': 'CLOSE_WAIT'
    }
    return stateMap[state] ?? null
  }

  private getProcessName(pid: number): string {
    return this.processNameCache.get(pid)?.name ?? `PID:${pid}`
  }

  private async enrichProcessNames(ports: PortInfo[]): Promise<void> {
    const unresolved = new Set(ports.map(p => p.pid).filter(pid => (
      Number.isInteger(pid) && pid > 0 && pid <= 4194304 && !this.processNameCache.has(pid)
    )))
    if (unresolved.size > 0) {
      const nativeNames = await this.readProcessNames(unresolved)
      const cimPids = new Set<number>()
      for (const pid of unresolved) {
        const name = nativeNames.get(pid)
        if (name) this.processNameCache.set(pid, { name, nativeOnly: true })
        else cimPids.add(pid)
      }
      for (const [pid, name] of await this.readCimProcessNames(cimPids)) {
        this.processNameCache.set(pid, { name, nativeOnly: false })
      }
    }
    for (const port of ports) port.processName = this.processNameCache.get(port.pid)?.name ?? port.processName
  }

  private async readCimProcessNames(pids: ReadonlySet<number>): Promise<Map<number, string>> {
    const names = new Map<number, string>()
    if (pids.size === 0 || performance.now() < this.processNameRetryAfterMonotonic) return names

    const controller = new AbortController()
    // Start before admission so queue wait cannot extend this optional probe.
    const timeout = setTimeout(() => controller.abort(new Error('Port process-name enrichment timed out')), PROCESS_NAME_TIMEOUT_MS)
    timeout.unref?.()

    try {
      // Build PowerShell filter for target PIDs (safe: all values validated as integers above)
      const pidFilter = [...pids].map(p => `ProcessId = ${Math.floor(p)}`).join(' OR ')
      const psCmd = `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Get-CimInstance Win32_Process -Filter '${pidFilter}' -OperationTimeoutSec 3 -ErrorAction Stop | Select-Object ProcessId,Name | ConvertTo-Csv -NoTypeInformation`

      const stdout = await this.executePowerShell(psCmd, {
        label: 'port-scanner:enrich-process-names',
        signal: controller.signal,
        timeoutMs: PROCESS_NAME_TIMEOUT_MS
      })
      controller.signal.throwIfAborted()

      // CSV format: "ProcessId","Name"
      const lines = stdout.split('\n').filter(l => l.trim())
      for (let i = 1; i < lines.length; i++) {
        const line = lines[i].trim()
        if (!line) continue

        const fields = this.parseCsvLine(line)
        if (fields.length < 2) continue

        const pidStr = fields[0]?.trim()
        const name = fields[1]?.trim()

        if (name && pidStr) {
          const pid = parseInt(pidStr, 10)
          if (pids.has(pid)) names.set(pid, name)
        }
      }

    } catch (err) {
      this.processNameRetryAfterMonotonic = performance.now() + PROCESS_NAME_RETRY_COOLDOWN_MS
      console.error('enrichProcessNames failed:', err instanceof Error ? err.message : err)
      // Keep default names on error
    } finally {
      clearTimeout(timeout)
    }
    return names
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

  async buildTopology(): Promise<PortTopologyData> {
    const ports = await this.scanAll()
    const nodes: TopologyNode[] = []
    const edges: TopologyEdge[] = []
    const processNodeIds = new Map<number, string>()
    const externalNodeIds = new Map<string, string>()

    // 1. Aggregate ports by PID to build process nodes (1:N)
    const portsByPid = new Map<number, PortInfo[]>()
    for (const p of ports) {
      const existing = portsByPid.get(p.pid) ?? []
      existing.push(p)
      portsByPid.set(p.pid, existing)
    }

    // 2. Create process nodes
    for (const [pid, pidPorts] of portsByPid) {
      const nodeId = `process-${pid}`
      processNodeIds.set(pid, nodeId)
      nodes.push({
        id: nodeId,
        type: 'process',
        label: pidPorts[0].processName,
        metadata: {
          pid,
          processName: pidPorts[0].processName,
          portCount: pidPorts.length
        }
      })
    }

    // 3. Create port nodes and process->port edges
    for (const p of ports) {
      const portNodeId = createPortTopologyNodeId(p)
      nodes.push({
        id: portNodeId,
        type: 'port',
        label: `:${p.port}`,
        metadata: {
          port: p.port,
          protocol: p.protocol,
          state: p.state,
          address: p.localAddress
        }
      })

      const processNodeId = processNodeIds.get(p.pid)
      if (processNodeId) {
        edges.push({
          id: `edge-${processNodeId}-${portNodeId}`,
          source: processNodeId,
          target: portNodeId,
          label: p.state
        })
      }

      // 4. Create external nodes for ESTABLISHED connections
      if (p.state === 'ESTABLISHED' && p.foreignAddress && p.foreignAddress !== '*:*' && p.foreignAddress !== '0.0.0.0:0') {
        let externalNodeId = externalNodeIds.get(p.foreignAddress)
        if (!externalNodeId) {
          externalNodeId = `external-${p.foreignAddress.replace(/[:.]/g, '-')}`
          externalNodeIds.set(p.foreignAddress, externalNodeId)
          nodes.push({
            id: externalNodeId,
            type: 'external',
            label: p.foreignAddress,
            metadata: {
              address: p.foreignAddress
            }
          })
        }

        edges.push({
          id: `edge-${portNodeId}-${externalNodeId}`,
          source: portNodeId,
          target: externalNodeId,
          label: 'ESTABLISHED'
        })
      }
    }

    return { nodes, edges }
  }

  /**
   * Get detailed focus data for a specific port: owning process info,
   * sibling ports (same PID), active connections, and child processes.
   */
  async getPortFocusData(
    targetPort: number,
    processScanner?: { getFullRelationship(pid: number): Promise<import('@shared/types-extended').ProcessRelationship | null> }
  ): Promise<PortFocusData | null> {
    const allPorts = await this.scanAll()
    const portInfo = allPorts.find(p => p.port === targetPort && p.state === 'LISTENING')
      ?? allPorts.find(p => p.port === targetPort)
    if (!portInfo) return null

    // Sibling ports (same PID, different port)
    const siblingPorts = allPorts.filter(p => p.pid === portInfo.pid && p.port !== targetPort)

    const connectionDirection = allPorts.some(p => (
      p.port === targetPort && p.pid === portInfo.pid && p.state === 'LISTENING'
    )) ? 'inbound' as const : 'outbound' as const
    // Connections: active entries for this port; the listener itself is not a connection.
    const connections: PortConnection[] = allPorts
      .filter(p => p.port === targetPort && p.state !== 'LISTENING')
      .map(p => ({
          localAddress: p.localAddress,
          foreignAddress: p.foreignAddress,
          state: p.state,
          foreignProcessName: undefined,
          direction: connectionDirection
        }))

    // Try to get extended process info via the process scanner
    let process: ProcessInfoExtended | null = null
    let processChildren: ProcessInfo[] = []

    if (processScanner) {
      try {
        const rel = await processScanner.getFullRelationship(portInfo.pid)
        if (rel) {
          process = rel.self
          processChildren = rel.children
        }
      } catch {
        // Process scanner unavailable, return basic info
      }
    }

    return {
      port: portInfo,
      process,
      siblingPorts,
      connections,
      processChildren,
      availability: {
        process: {
          state: process ? 'ready' : 'unavailable',
          provenance: 'process-scanner',
          observedAt: Date.now(),
          reason: process ? undefined : 'process relationship is unavailable',
          retryable: process === null
        },
        siblingPorts: {
          state: siblingPorts.length > 0 ? 'ready' : 'empty',
          provenance: 'scanner-cache',
          observedAt: Date.now(),
          retryable: false
        },
        connections: {
          state: connections.length > 0 ? 'ready' : 'empty',
          provenance: 'scanner-cache',
          observedAt: Date.now(),
          retryable: false
        },
        processChildren: {
          state: process ? (processChildren.length > 0 ? 'ready' : 'empty') : 'unavailable',
          provenance: 'process-scanner',
          observedAt: Date.now(),
          reason: process ? undefined : 'process relationship is unavailable',
          retryable: process === null
        }
      }
    }
  }

  /**
   * Incremental port detail query — only scans a single port using filtered netstat.
   * Much faster than full scanAll() for per-port detail views.
   */
  async getPortDetailIncremental(
    targetPort: number,
    processScanner?: { getBasicRelationship(pid: number): import('@shared/types-extended').ProcessRelationship | null },
    signal?: AbortSignal
  ): Promise<PortFocusData | null> {
    try {
      // Filtered netstat: only rows matching this port
      const stdout = await this.executeNetstat(signal)
      if (signal?.aborted) return null

      const lines = stdout.split('\n').slice(4)
      const portEntries: PortInfo[] = []

      for (const line of lines) {
        const parts = line.trim().split(/\s+/)
        if (parts.length < 5) continue
        const [protocol, localAddr, foreignAddr, state, pidStr] = parts
        if (protocol !== 'TCP') continue

        const localParts = localAddr.split(':')
        const port = parseInt(localParts[localParts.length - 1], 10)
        const pid = parseInt(pidStr, 10)
        if (isNaN(port) || isNaN(pid) || pid === 0) continue

        // Only keep entries matching the target port (local or remote)
        const foreignParts = foreignAddr.split(':')
        const foreignPort = parseInt(foreignParts[foreignParts.length - 1], 10)
        if (port !== targetPort && foreignPort !== targetPort) continue

        const normalizedState = this.normalizeState(state)
        if (normalizedState === null) continue

        portEntries.push({
          port,
          pid,
          processName: this.getProcessName(pid),
          state: normalizedState,
          protocol: 'TCP',
          localAddress: localAddr,
          foreignAddress: foreignAddr || '*:*',
          source: 'netstat'
        })
      }

      // Find the primary port entry (prefer LISTENING)
      const portInfo = portEntries.find(p => p.port === targetPort && p.state === 'LISTENING')
        ?? portEntries.find(p => p.port === targetPort)
      if (!portInfo) return null

      // Sibling ports: other ports held by same PID (from cache or quick lookup)
      const siblingPorts = portEntries.filter(p => p.pid === portInfo.pid && p.port !== targetPort)

      const connectionDirection = portEntries.some(p => (
        p.port === targetPort && p.pid === portInfo.pid && p.state === 'LISTENING'
      )) ? 'inbound' as const : 'outbound' as const
      // Connections for this port; the listener itself is not a connection.
      const connections: PortConnection[] = portEntries
        .filter(p => p.port === targetPort && p.state !== 'LISTENING')
        .map(p => ({
          localAddress: p.localAddress,
          foreignAddress: p.foreignAddress,
          state: p.state,
          foreignProcessName: undefined,
          direction: connectionDirection
        }))

      // Extended process info (optional, may be slow)
      let process: ProcessInfoExtended | null = null
      let processChildren: ProcessInfo[] = []

      if (processScanner) {
        try {
          if (signal?.aborted) return null
          // Port details consume the startup-resident process snapshot. A detail
          // click must not launch another whole-machine CIM enumeration.
          const rel = processScanner.getBasicRelationship(portInfo.pid)
          if (rel) {
            process = rel.self
            processChildren = rel.children
            for (const entry of portEntries) {
              if (entry.pid === portInfo.pid) entry.processName = rel.self.name
            }
          }
        } catch {
          // Process scanner unavailable — return basic info
        }
      }

      return {
        port: portInfo,
        process,
        siblingPorts,
        connections,
        processChildren,
        availability: {
          process: {
            state: process ? 'ready' : 'unavailable',
            provenance: 'process-scanner',
            observedAt: Date.now(),
            reason: process ? undefined : 'process relationship is unavailable',
            retryable: process === null
          },
          siblingPorts: {
            state: siblingPorts.length > 0 ? 'ready' : 'empty',
            provenance: 'scanner-cache',
            observedAt: Date.now(),
            retryable: false
          },
          connections: {
            state: connections.length > 0 ? 'ready' : 'empty',
            provenance: 'scanner-cache',
            observedAt: Date.now(),
            retryable: false
          },
          processChildren: {
            state: process ? (processChildren.length > 0 ? 'ready' : 'empty') : 'unavailable',
            provenance: 'process-scanner',
            observedAt: Date.now(),
            reason: process ? undefined : 'process relationship is unavailable',
            retryable: process === null
          }
        }
      }
    } catch {
      return null
    }
  }

  getCommonDevPorts(): readonly number[] {
    return COMMON_DEV_PORTS
  }
}
