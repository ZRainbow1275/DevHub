import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'

// source: 0602/02-spec §5.5 — single persistent PowerShell session fed via stdin, structured stdout
// parse, for PDH counters (Processor Information/_Total, PhysicalDisk, GPU Engine, Process IO) + batch owner /
// threads / handles mapping. NO spawn-PS-per-call. Crash -> backoff restart + degrade. PDH counters
// are addressed by counter INDEX (locale-invariant) instead of localized names so non-English Windows
// installations do not mis-match. All timing uses the monotonic clock (MONOTONIC-CLOCK).

/**
 * Canonical PDH counter indexes (locale-invariant). On Windows these indexes are stable across
 * locales whereas the display names are localized. `buildPerProcessRateQuery()` resolves each index
 * -> localized counter/object name AT RUNTIME on the target host by reading the Perflib `Counter`
 * multi-string under HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Perflib\CurrentLanguage
 * (active UI language) with a fallback to \009 (English) and finally the English literal. That makes
 * the per-process query correct on zh-CN / ja-JP / de-DE Windows. Keeping the indexes here also lets
 * the parser stay testable with recorded fixtures.
 *
 * Reference indexes (Windows perf counter well-known IDs):
 *   2610 = Processor Information, 2664 = % Processor Utility (Windows 8-era Task Manager metric)
 *   238 = Processor, 6 = % Processor Time (Windows 11 2025+ standard Task Manager metric), 234 = PhysicalDisk
 *   `_Total` is an aggregate instance label, not a Perflib counter-name entry.
 *   230 = Process, 784 = ID Process, 1420/1422 = IO Read/Write Bytes/sec
 *   4322 = GPU Engine, 4326 = Utilization Percentage (Win10 1709+/Win11; name fallback otherwise).
 */
export const PDH_COUNTER_INDEX = {
  processorInformationObject: 2610,
  percentProcessorUtility: 2664,
  processorObject: 238,
  percentProcessorTime: 6,
  physicalDiskObject: 234,
  diskReadBytesPerSec: 220,
  diskWriteBytesPerSec: 222,
  networkInterfaceObject: 510,
  networkBytesReceivedPerSec: 264,
  networkBytesSentPerSec: 506,
  diskBytesPerSec: 1482,
  processObject: 230,
  ioReadBytesPerSec: 1420,
  ioWriteBytesPerSec: 1422,
  idProcess: 784,
  gpuEngineObject: 4322,
  gpuUtilizationPercentage: 4326
} as const

export type PdhCounterIndexKey = keyof typeof PDH_COUNTER_INDEX

export interface PdhCounterSample {
  /** Raw counter instance label (e.g. "_total", "pid_1234_engtype_3d"). */
  instance: string
  /** Cooked value as returned by the session (percentage, bytes/sec, or raw id). */
  value: number
}

export interface PdhProcessRate {
  pid: number
  diskReadRate?: number
  diskWriteRate?: number
  gpuPercent?: number
  /** Windows has NO native per-process network counter; netRate stays undefined (see §5.4). */
  netRate?: number
}

/**
 * Per-family availability of the per-process counters. `false` means the counter object was missing
 * (old GPU driver / no dGPU / Process IO disabled / locked-down box) so the corresponding fields are
 * absent rather than fabricated. `network` is honestly always `false` — Windows exposes no native
 * per-process network-rate counter (02-spec §5.4 / §9).
 */
export interface PdhRateAvailability {
  disk: boolean
  gpu: boolean
  network: boolean
}

export interface PdhPerProcessRates {
  rates: Map<number, PdhProcessRate>
  availability: PdhRateAvailability
}

export interface PdhSystemCpuTotal {
  totalPercent?: number
  available: boolean
  /** Counter family actually selected for this host's Task Manager generation. */
  counterSource?: PdhCpuCounterSource
}

export type PdhCpuCounterSource = 'processor-utility' | 'processor-time'

export const TASKMGR_STANDARD_CPU_METRIC_VERSION = {
  windows11StableBuild: 26100,
  windows11StableRevision: 5061,
  windows11InsiderBuild: 26120,
  windows11InsiderRevision: 5722,
  windows11NextBuild: 26200
} as const

/**
 * Windows 11 changed Task Manager's Processes/Performance/Users CPU value from Utility back to the
 * standard time-based metric during the 2025 rollout. Keep the decision explicit and testable so old
 * Windows 10/11 and Server hosts retain Utility, while current Windows 11 uses Processor Time.
 */
export function selectTaskManagerCpuCounter(
  build: number,
  revision: number,
  installationType = 'Client',
  override?: string
): PdhCpuCounterSource {
  if (override === 'processor-time' || override === 'processor-utility') return override
  if (installationType.toLowerCase() !== 'client') return 'processor-utility'
  const version = TASKMGR_STANDARD_CPU_METRIC_VERSION
  const usesStandardMetric = build >= version.windows11NextBuild
    || (build === version.windows11InsiderBuild && revision >= version.windows11InsiderRevision)
    || (build === version.windows11StableBuild && revision >= version.windows11StableRevision)
  return usesStandardMetric ? 'processor-time' : 'processor-utility'
}

export interface PdhSystemRates {
  diskReadRate?: number
  diskWriteRate?: number
  networkRxRate?: number
  networkTxRate?: number
  gpuPercent?: number
  availability: {
    disk: boolean
    network: boolean
    gpu: boolean
  }
}

/** Sentinel family ids used to frame the per-process counter query result on stdout. */
export const PDH_RATE_FAMILY = {
  idProcess: 'procid',
  ioRead: 'ioread',
  ioWrite: 'iowrite',
  gpu: 'gpu'
} as const

/** Sentinel family ids used to frame system-total counter results on stdout. */
export const PDH_SYSTEM_FAMILY = {
  cpuTotal: 'syscpu',
  cpuSource: 'syscpusource',
  diskRead: 'sysdiskread',
  diskWrite: 'sysdiskwrite',
  networkRx: 'sysnetrx',
  networkTx: 'sysnettx',
  gpu: 'sysgpu'
} as const

export interface PdhOwnerEntry {
  pid: number
  userName?: string
  threadCount?: number
  handleCount?: number
  priority?: number
  startTimeReal?: number
}

export interface PdhSessionOptions {
  /** powershell.exe / pwsh.exe — pwsh preferred when present, falls back to powershell. */
  binary?: string
  /** Backoff base (ms) for restart after a crash. Doubles per failure up to maxBackoffMs. */
  baseBackoffMs?: number
  maxBackoffMs?: number
  /** Injection hook for tests — replaces the real child spawn. */
  spawnFn?: (binary: string, args: string[]) => ChildProcessWithoutNullStreams
  /** Monotonic clock source (defaults to performance.now via process.hrtime). */
  now?: () => number
  /**
   * source: 02-spec §5.5 — resident PDH counter loop cadence (ms). When > 0 the session issues the
   * per-process query on its own monotonic-clock interval so the latest framed result is always warm
   * ahead of consumption (decoupling request from read; no same-tick race). 0 disables the loop
   * (on-demand only). Defaults to 2000ms to match the scan cadence.
   */
  sampleIntervalMs?: number
}

function defaultNow(): number {
  // MONOTONIC-CLOCK: hrtime is immune to wall-clock jumps; epoch timestamps are display-only.
  return Number(process.hrtime.bigint() / 1_000_000n)
}

/**
 * Parse a structured stdout block emitted by the session. Each query result is framed between
 * sentinel lines `#BEGIN <id>` ... `#END <id>` with `key=value` body lines, so partial reads never
 * corrupt a previous result. Exposed as a pure function for fixture-based tests (R7-NO-MOCK).
 */
export function parsePdhCounterBlock(block: string): PdhCounterSample[] {
  const samples: PdhCounterSample[] = []
  for (const rawLine of block.split('\n')) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    // Format: <instance>\t<value>
    const tabIndex = line.indexOf('\t')
    if (tabIndex < 0) continue
    const instance = line.slice(0, tabIndex).trim().toLowerCase()
    const valueRaw = line.slice(tabIndex + 1).trim().replace(',', '.')
    const value = Number.parseFloat(valueRaw)
    if (!Number.isFinite(value)) continue
    samples.push({ instance, value })
  }
  return samples
}

/**
 * Map GPU Engine instance names of the form `pid_1234_luid_..._engtype_3D` to per-PID utilization,
 * summing all engine instances for the same PID. Pure + fixture-testable.
 */
export function aggregateGpuByPid(samples: PdhCounterSample[]): Map<number, number> {
  const byPid = new Map<number, number>()
  for (const sample of samples) {
    const match = sample.instance.match(/pid_(\d+)_/)
    if (!match) continue
    const pid = Number.parseInt(match[1], 10)
    if (!Number.isInteger(pid) || pid <= 0) continue
    byPid.set(pid, (byPid.get(pid) ?? 0) + Math.max(0, sample.value))
  }
  return byPid
}

/**
 * Resolve `\Process(name#idx)\IO * Bytes/sec` rate samples to real PIDs using the
 * `\Process(name#idx)\ID Process` counter (instance label aligns name#idx between the two queries).
 * Pure + fixture-testable.
 */
export function mapProcessIoToPid(
  idSamples: PdhCounterSample[],
  readSamples: PdhCounterSample[],
  writeSamples: PdhCounterSample[]
): Map<number, PdhProcessRate> {
  const instanceToPid = new Map<string, number>()
  for (const sample of idSamples) {
    const pid = Math.trunc(sample.value)
    if (Number.isInteger(pid) && pid > 0) instanceToPid.set(sample.instance, pid)
  }

  const result = new Map<number, PdhProcessRate>()
  const ensure = (pid: number): PdhProcessRate => {
    let entry = result.get(pid)
    if (!entry) {
      entry = { pid }
      result.set(pid, entry)
    }
    return entry
  }

  for (const sample of readSamples) {
    const pid = instanceToPid.get(sample.instance)
    if (pid === undefined) continue
    ensure(pid).diskReadRate = Math.max(0, sample.value)
  }
  for (const sample of writeSamples) {
    const pid = instanceToPid.get(sample.instance)
    if (pid === undefined) continue
    ensure(pid).diskWriteRate = Math.max(0, sample.value)
  }
  return result
}

/**
 * Split a multi-family framed stdout block into per-family sample arrays. Each family is delimited by
 * `#BEGIN <family>` ... `#END <family>` so a partial/interleaved read never cross-contaminates
 * families. A family whose `#BEGIN`/`#END` frame is absent yields `undefined` (counter object missing
 * on this host) — distinct from a present-but-empty frame (counter present, no instances). Pure +
 * fixture-testable (R7-NO-MOCK). source: 02-spec §5.4 / §5.5.
 */
export function splitPdhFamilyBlocks(block: string): Map<string, PdhCounterSample[]> {
  const families = new Map<string, PdhCounterSample[]>()
  let current: string | null = null
  let bodyLines: string[] = []
  const flush = (): void => {
    if (current !== null) families.set(current, parsePdhCounterBlock(bodyLines.join('\n')))
  }
  for (const rawLine of block.split('\n')) {
    const line = rawLine.trim()
    const begin = line.match(/^#BEGIN\s+(\S+)/i)
    if (begin) {
      flush()
      current = begin[1].toLowerCase()
      bodyLines = []
      continue
    }
    const end = line.match(/^#END\s+(\S+)/i)
    if (end) {
      flush()
      current = null
      bodyLines = []
      continue
    }
    if (current !== null) bodyLines.push(rawLine)
  }
  flush()
  return families
}

export function mergePdhFamilyBlocks(
  previousBlock: string,
  nextBlock: string,
  familyIds: readonly string[]
): string {
  const merged = splitPdhFamilyBlocks(previousBlock)
  const next = splitPdhFamilyBlocks(nextBlock)
  for (const family of familyIds) {
    const samples = next.get(family)
    if (samples !== undefined) merged.set(family, samples)
  }
  const lines: string[] = []
  for (const family of familyIds) {
    const samples = merged.get(family)
    if (samples === undefined) continue
    lines.push(`#BEGIN ${family}`)
    for (const sample of samples) lines.push(`${sample.instance}\t${sample.value}`)
    lines.push(`#END ${family}`)
  }
  return lines.join('\n')
}

/**
 * Aggregate a framed per-process counter block (ID Process + IO Read/Write Bytes/sec + GPU Engine
 * Utilization) into a per-PID rate map plus per-family availability. A family whose frame is missing
 * (counter object unavailable on this host) leaves its fields absent and availability=false — NEVER a
 * fabricated 0. `network` availability is always false (no native counter). source: 02-spec §5.4.
 */
export function aggregatePerProcessRates(block: string): PdhPerProcessRates {
  const families = splitPdhFamilyBlocks(block)
  const idSamples = families.get(PDH_RATE_FAMILY.idProcess)
  const readSamples = families.get(PDH_RATE_FAMILY.ioRead)
  const writeSamples = families.get(PDH_RATE_FAMILY.ioWrite)
  const gpuSamples = families.get(PDH_RATE_FAMILY.gpu)

  // Disk is available only when both the ID Process alignment counter and at least one IO counter are
  // present; without the ID counter we cannot honestly map name#idx -> real PID.
  const diskAvailable = idSamples !== undefined && (readSamples !== undefined || writeSamples !== undefined)
  const gpuAvailable = gpuSamples !== undefined

  const rates = new Map<number, PdhProcessRate>()
  const ensure = (pid: number): PdhProcessRate => {
    let entry = rates.get(pid)
    if (!entry) {
      entry = { pid }
      rates.set(pid, entry)
    }
    return entry
  }

  if (diskAvailable) {
    const ioByPid = mapProcessIoToPid(idSamples ?? [], readSamples ?? [], writeSamples ?? [])
    for (const [pid, io] of ioByPid) {
      const entry = ensure(pid)
      if (io.diskReadRate !== undefined) entry.diskReadRate = io.diskReadRate
      if (io.diskWriteRate !== undefined) entry.diskWriteRate = io.diskWriteRate
    }
  }

  if (gpuAvailable) {
    const gpuByPid = aggregateGpuByPid(gpuSamples ?? [])
    for (const [pid, percent] of gpuByPid) {
      ensure(pid).gpuPercent = Math.max(0, Math.min(100, percent))
    }
  }

  // network: no native per-process counter on Windows -> honestly unavailable (never fabricated).
  return { rates, availability: { disk: diskAvailable, gpu: gpuAvailable, network: false } }
}

/**
 * Extract the system-wide CPU total from a framed PDH block. Missing frames, missing `_Total`, negative
 * values, or non-finite values report unavailable instead of fabricating a 0. source: 02-spec §5.2.
 */
export function aggregateSystemCpuTotal(block: string): PdhSystemCpuTotal {
  const families = splitPdhFamilyBlocks(block)
  const samples = families.get(PDH_SYSTEM_FAMILY.cpuTotal)
  if (!samples) return { available: false }

  const total = samples.find(sample => sample.instance === '_total') ?? samples[0]
  if (!total || !Number.isFinite(total.value) || total.value < 0) return { available: false }
  const sourceInstance = families.get(PDH_SYSTEM_FAMILY.cpuSource)?.[0]?.instance
  const counterSource = sourceInstance === 'processor-utility' || sourceInstance === 'processor-time'
    ? sourceInstance
    : undefined
  return {
    available: true,
    totalPercent: Math.min(100, total.value),
    counterSource
  }
}

/** Aggregate system disk/network byte rates from settled PDH frames. */
export function aggregateSystemRates(block: string): PdhSystemRates {
  const families = splitPdhFamilyBlocks(block)
  const diskRead = families.get(PDH_SYSTEM_FAMILY.diskRead)
  const diskWrite = families.get(PDH_SYSTEM_FAMILY.diskWrite)
  const networkRx = families.get(PDH_SYSTEM_FAMILY.networkRx)
  const networkTx = families.get(PDH_SYSTEM_FAMILY.networkTx)
  const gpu = families.get(PDH_SYSTEM_FAMILY.gpu)
  const sum = (samples: PdhCounterSample[] | undefined): number | undefined => {
    if (!samples) return undefined
    return samples.reduce((total, sample) => total + Math.max(0, sample.value), 0)
  }
  const diskReadRate = sum(diskRead)
  const diskWriteRate = sum(diskWrite)
  const networkRxRate = sum(networkRx)
  const networkTxRate = sum(networkTx)
  const gpuPercent = gpu !== undefined
    ? (gpu.length > 0 ? Math.min(100, Math.max(0, ...gpu.map(sample => sample.value))) : 0)
    : undefined
  return {
    diskReadRate,
    diskWriteRate,
    networkRxRate,
    networkTxRate,
    gpuPercent,
    availability: {
      disk: diskRead !== undefined || diskWrite !== undefined,
      network: networkRx !== undefined || networkTx !== undefined,
      gpu: gpu !== undefined
    }
  }
}

export class PdhSession {
  private child: ChildProcessWithoutNullStreams | null = null
  private readonly binary: string
  private readonly baseBackoffMs: number
  private readonly maxBackoffMs: number
  private readonly spawnFn: (binary: string, args: string[]) => ChildProcessWithoutNullStreams
  private readonly now: () => number
  private readonly sampleIntervalMs: number
  private failureCount = 0
  private degraded = false
  private stdoutBuffer = ''
  // source: 02-spec §5.4/§5.5 — the most recent FULLY-FRAMED per-process result (everything up to the
  // last `#END` seen on stdout). The consumer reads this settled snapshot instead of draining the live
  // buffer in the same tick as the query write — that race returned empty/stale output on the real
  // async child. Updated incrementally as stdout arrives; the trailing partial stays in stdoutBuffer.
  private latestPerProcessBlock = ''
  // source: 02-spec §5.2 — system-total CPU is a separate family. Keep its settled frame isolated so
  // `_Total` fallback samples cannot overwrite per-process disk/gpu frames (and vice versa).
  private latestSystemCpuBlock = ''
  // At most one system query may be queued in the resident PowerShell session. Get-Counter needs a
  // sampling interval, so writing one request per renderer refresh faster than it can complete creates
  // unbounded stdin backlog and makes CPU values many seconds stale. A completed syscpu frame clears
  // this bit; callers while pending coalesce onto that in-flight request.
  private systemCpuQueryPending = false
  private disposed = false
  private restartTimer: NodeJS.Timeout | null = null
  private sampleTimer: NodeJS.Timeout | null = null
  // Stable bound listener refs so handleCrash/dispose can detach them from the captured child before
  // an intentional kill — preventing the kill-induced 'exit' from re-entering handleCrash (finding idx21).
  private readonly onChildExit = (): void => this.handleCrash()
  private readonly onChildError = (): void => this.handleCrash()

  constructor(options: PdhSessionOptions = {}) {
    this.binary = options.binary ?? 'powershell.exe'
    this.baseBackoffMs = options.baseBackoffMs ?? 500
    this.maxBackoffMs = options.maxBackoffMs ?? 30_000
    this.spawnFn = options.spawnFn ?? ((binary, args) => spawn(binary, args, { windowsHide: true }) as ChildProcessWithoutNullStreams)
    this.now = options.now ?? defaultNow
    this.sampleIntervalMs = options.sampleIntervalMs ?? 2000
  }

  isDegraded(): boolean {
    return this.degraded
  }

  /** Exposed for tests + degradation telemetry. */
  getFailureCount(): number {
    return this.failureCount
  }

  start(): void {
    if (this.disposed || this.child) return
    try {
      const child = this.spawnFn(this.binary, [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-NoExit',
        '-Command',
        '-'
      ])
      this.child = child
      this.degraded = false
      this.systemCpuQueryPending = false
      this.stdoutBuffer = ''

      child.stdout?.setEncoding('utf8')
      child.stdout?.on('data', (chunk: string) => {
        this.stdoutBuffer += chunk
        this.absorbCompletedFrames()
        if (this.stdoutBuffer.length > 8 * 1024 * 1024) {
          // Bound the buffer so a runaway producer cannot leak memory; drop the oldest half.
          this.stdoutBuffer = this.stdoutBuffer.slice(this.stdoutBuffer.length - 4 * 1024 * 1024)
        }
      })
      child.on('exit', this.onChildExit)
      child.on('error', this.onChildError)

      // source: 02-spec §5.5 — drive the resident per-process query on the session's own monotonic
      // cadence so the latest framed result is warm ahead of consumption (no on-demand same-tick race).
      this.startSampleLoop()
    } catch {
      this.handleCrash()
    }
  }

  /**
   * Move every COMPLETE `#BEGIN…#END`-framed result out of the live buffer into the relevant settled
   * family slot and keep only the trailing partial. "Complete" = up to and including the LAST `#END`
   * line seen. This is what lets consumers return the most recent settled sample even though the
   * PowerShell child emits its output asynchronously after the query write. source: 02-spec §5.4/§5.5.
   */
  private absorbCompletedFrames(): void {
    const lastEnd = this.stdoutBuffer.lastIndexOf('#END')
    if (lastEnd < 0) return
    const lineEnd = this.stdoutBuffer.indexOf('\n', lastEnd)
    // If the last #END line is not yet newline-terminated, wait for the rest of it.
    const cut = lineEnd >= 0 ? lineEnd + 1 : this.stdoutBuffer.length
    const completed = this.stdoutBuffer.slice(0, cut)
    if (completed.includes('#BEGIN')) {
      const families = splitPdhFamilyBlocks(completed)
      const hasPerProcessFamily = [
        PDH_RATE_FAMILY.idProcess,
        PDH_RATE_FAMILY.ioRead,
        PDH_RATE_FAMILY.ioWrite,
        PDH_RATE_FAMILY.gpu
      ].some(family => families.has(family))
      if (hasPerProcessFamily) this.latestPerProcessBlock = completed
      const hasSystemFamily = Object.values(PDH_SYSTEM_FAMILY).some(family => families.has(family))
      if (hasSystemFamily) {
        this.latestSystemCpuBlock = mergePdhFamilyBlocks(
          this.latestSystemCpuBlock,
          completed,
          Object.values(PDH_SYSTEM_FAMILY)
        )
      }
      if (families.has(PDH_SYSTEM_FAMILY.cpuTotal)) this.systemCpuQueryPending = false
    }
    this.stdoutBuffer = this.stdoutBuffer.slice(cut)
  }

  /** source: 02-spec §5.5 — resident sampling loop. */
  private startSampleLoop(): void {
    if (this.sampleIntervalMs <= 0 || this.sampleTimer) return
    this.sampleTimer = setInterval(() => {
      if (this.disposed || this.degraded || !this.child) return
      // Kick the query each cycle; its async output settles into latestPerProcessBlock before the next.
      this.requestPerProcessRates()
    }, this.sampleIntervalMs)
  }

  private stopSampleLoop(): void {
    if (this.sampleTimer) {
      clearInterval(this.sampleTimer)
      this.sampleTimer = null
    }
  }

  /** Feed a raw command to the persistent session. Returns false when the session is unavailable. */
  write(command: string): boolean {
    if (this.disposed || !this.child || !this.child.stdin?.writable) return false
    try {
      // PowerShell's `-Command -` needs a blank line after multi-line function/script definitions before
      // it evaluates the buffered command. One newline leaves generated PDH scripts stuck at the
      // continuation prompt, so resident-session writes are normalized to a double-newline terminator.
      const terminated = command.endsWith('\n\n') ? command : (command.endsWith('\n') ? `${command}\n` : `${command}\n\n`)
      this.child.stdin.write(terminated)
      return true
    } catch {
      this.handleCrash()
      return false
    }
  }

  private buildPerfNameResolverScript(): string[] {
    return [
      // --- locale-invariant index -> localized counter name resolution (02-spec §7/§10) -------------
      'function Get-PerfNameMap($lang) {',
      '  $map = @{}',
      '  try {',
      "    $key = 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Perflib\\' + $lang",
      '    $vals = (Get-ItemProperty -Path $key -Name Counter -ErrorAction Stop).Counter',
      '    for ($i = 0; $i + 1 -lt $vals.Length; $i += 2) {',
      '      $id = [int]$vals[$i]; $name = $vals[$i + 1]',
      '      if (-not $map.ContainsKey($id)) { $map[$id] = $name }',
      '    }',
      '  } catch {}',
      '  return $map',
      '}',
      // CurrentLanguage holds the active UI-language table; 009 is the invariant English table. Prefer
      // the active language (so names match this host) and fall back to English then the literal.
      '$perfMap = Get-PerfNameMap "CurrentLanguage"',
      'if ($perfMap.Count -eq 0) { $perfMap = Get-PerfNameMap "009" }',
      'function Resolve-Name($index, $fallback) {',
      '  if ($perfMap.ContainsKey([int]$index)) { return $perfMap[[int]$index] }',
      '  return $fallback',
      '}'
    ]
  }

  /** Drain and return the raw (still-buffered, not-yet-completed) structured stdout, clearing it. */
  drain(): string {
    const out = this.stdoutBuffer
    this.stdoutBuffer = ''
    return out
  }

  /**
   * Build the PDH per-process query script. Counters are addressed by locale-invariant INDEX: the
   * generated PowerShell reads the Perflib `Counter` multi-string from the registry AT RUNTIME ON THE
   * TARGET HOST and builds the *localized* `\<object>(*)\<counter>` path from the well-known indexes,
   * so the query is correct on zh-CN / ja-JP / de-DE Windows (where the literal English names would
   * throw). The English literal is kept only as a last-resort fallback when the registry lookup fails.
   * Results are emitted as framed `#BEGIN <family>` / `<instance>\t<value>` / `#END <family>` blocks
   * the parser consumes. We query the wildcard counters (PDH has no per-PID selector) but the
   * aggregation only keeps the requested PIDs — best-effort + rate-limited. source: 02-spec §5.4/§5.5/§7.
   */
  buildPerProcessRateQuery(): string {
    const idx = PDH_COUNTER_INDEX
    // The Perflib `Counter` value is a flat multi-string of alternating "<index>" / "<name>" entries.
    // We load the English (009) and current-UI-language tables and map index -> localized name; the
    // localized name is what Get-Counter expects on a non-English box. GPU Engine has no stable
    // well-known index so it is addressed by its (locale-specific) name with the English fallback.
    return [
      '$ErrorActionPreference = "SilentlyContinue"',
      ...this.buildPerfNameResolverScript(),
      // Build the localized object/counter tokens from the well-known indexes (§5.4 / §7).
      `$objProcess = Resolve-Name ${idx.processObject} "Process"`,
      `$cIdProcess = Resolve-Name ${idx.idProcess} "ID Process"`,
      `$cIoRead = Resolve-Name ${idx.ioReadBytesPerSec} "IO Read Bytes/sec"`,
      `$cIoWrite = Resolve-Name ${idx.ioWriteBytesPerSec} "IO Write Bytes/sec"`,
      'function Emit($family, $path) {',
      '  try {',
      '    $s = (Get-Counter $path -ErrorAction Stop).CounterSamples',
      '    if ($null -ne $s) {',
      '      Write-Output ("#BEGIN " + $family)',
      '      foreach ($cs in $s) { Write-Output ($cs.InstanceName + "`t" + $cs.CookedValue) }',
      '      Write-Output ("#END " + $family)',
      '    }',
      '  } catch {}',
      '}',
      // The disk family (ID Process + IO Read/Write Bytes/sec) MUST come from a SINGLE Get-Counter
      // snapshot so the live PDH instance enumeration — and therefore the positional `name#idx`
      // disambiguator — is identical across all three counters. Querying them as separate Get-Counter
      // calls let the same-named instance set churn between calls, so `node#1` in the IO result could
      // reference a different real PID than `node#1` in the ID result -> a process's disk rate attributed
      // to the WRONG PID (finding idx18). One snapshot makes mapProcessIoToPid's instance-label join
      // sound. We classify each returned sample into its family by matching the counter token at the end
      // of $cs.Path (-like "*\<counter>"). source: 02-spec §5.4.
      'function EmitDiskSnapshot($idPath, $idCounter, $rdPath, $rdCounter, $wrPath, $wrCounter) {',
      '  try {',
      '    $s = (Get-Counter -Counter @($idPath, $rdPath, $wrPath) -ErrorAction Stop).CounterSamples',
      '    if ($null -ne $s) {',
      `      Write-Output ("#BEGIN ${PDH_RATE_FAMILY.idProcess}")`,
      '      foreach ($cs in $s) { if ($cs.Path -like ("*\\" + $idCounter)) { Write-Output ($cs.InstanceName + "`t" + $cs.CookedValue) } }',
      `      Write-Output ("#END ${PDH_RATE_FAMILY.idProcess}")`,
      `      Write-Output ("#BEGIN ${PDH_RATE_FAMILY.ioRead}")`,
      '      foreach ($cs in $s) { if ($cs.Path -like ("*\\" + $rdCounter)) { Write-Output ($cs.InstanceName + "`t" + $cs.CookedValue) } }',
      `      Write-Output ("#END ${PDH_RATE_FAMILY.ioRead}")`,
      `      Write-Output ("#BEGIN ${PDH_RATE_FAMILY.ioWrite}")`,
      '      foreach ($cs in $s) { if ($cs.Path -like ("*\\" + $wrCounter)) { Write-Output ($cs.InstanceName + "`t" + $cs.CookedValue) } }',
      `      Write-Output ("#END ${PDH_RATE_FAMILY.ioWrite}")`,
      '    }',
      '  } catch {}',
      '}',
      // Compose the localized paths from the resolved tokens; index -> name happened above at runtime.
      'EmitDiskSnapshot ("\\" + $objProcess + "(*)\\" + $cIdProcess) $cIdProcess ("\\" + $objProcess + "(*)\\" + $cIoRead) $cIoRead ("\\" + $objProcess + "(*)\\" + $cIoWrite) $cIoWrite',
      // GPU Engine: no stable well-known index; address by name (localized table maps it when present).
      // GPU stays a SEPARATE call: its instances are keyed by an embedded pid_<n>, not by #idx, so it
      // needs no cross-counter snapshot alignment.
      `$objGpu = Resolve-Name ${idx.gpuEngineObject} "GPU Engine"`,
      `$cGpuUtil = Resolve-Name ${idx.gpuUtilizationPercentage} "Utilization Percentage"`,
      `Emit "${PDH_RATE_FAMILY.gpu}" ("\\" + $objGpu + "(*)\\" + $cGpuUtil)`
    ].join('\n')
  }

  /**
   * Build the system-total CPU query. Windows 11's 2025 Task Manager update moved the
   * Processes/Performance/Users pages to standard `% Processor Time`; older Task Manager versions use
   * `% Processor Utility`. Select by Windows client build/revision, allow an exact diagnostic override,
   * and retain the other family as a compatibility fallback. Both paths use the locale-invariant
   * index -> localized name resolver. `_Total` remains the Windows PDH aggregate instance label.
   */
  buildSystemCpuTotalQuery(includeGpu = true): string {
    const idx = PDH_COUNTER_INDEX
    return [
      '$ErrorActionPreference = "SilentlyContinue"',
      ...this.buildPerfNameResolverScript(),
      `$objProcessorInformation = Resolve-Name ${idx.processorInformationObject} "Processor Information"`,
      `$cProcessorUtility = Resolve-Name ${idx.percentProcessorUtility} "% Processor Utility"`,
      `$objProcessor = Resolve-Name ${idx.processorObject} "Processor"`,
      `$cProcessorTime = Resolve-Name ${idx.percentProcessorTime} "% Processor Time"`,
      `$objPhysicalDisk = Resolve-Name ${idx.physicalDiskObject} "PhysicalDisk"`,
      `$cDiskRead = Resolve-Name ${idx.diskReadBytesPerSec} "Disk Read Bytes/sec"`,
      `$cDiskWrite = Resolve-Name ${idx.diskWriteBytesPerSec} "Disk Write Bytes/sec"`,
      `$objNetwork = Resolve-Name ${idx.networkInterfaceObject} "Network Interface"`,
      `$cNetworkRx = Resolve-Name ${idx.networkBytesReceivedPerSec} "Bytes Received/sec"`,
      `$cNetworkTx = Resolve-Name ${idx.networkBytesSentPerSec} "Bytes Sent/sec"`,
      `$objGpu = Resolve-Name ${idx.gpuEngineObject} "GPU Engine"`,
      `$cGpuUtil = Resolve-Name ${idx.gpuUtilizationPercentage} "Utilization Percentage"`,
      '$iTotal = "_Total"',
      '$osVersion = [Environment]::OSVersion.Version',
      '$osBuild = [int]$osVersion.Build',
      '$osRevision = [int]$osVersion.Revision',
      '$installationType = "Client"',
      'try {',
      '  $currentVersion = Get-ItemProperty -LiteralPath "Registry::HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion" -ErrorAction Stop',
      '  if ($currentVersion.CurrentBuildNumber) { $osBuild = [int]$currentVersion.CurrentBuildNumber }',
      '  elseif ($currentVersion.CurrentBuild) { $osBuild = [int]$currentVersion.CurrentBuild }',
      '  if ($null -ne $currentVersion.UBR) { $osRevision = [int]$currentVersion.UBR }',
      '  if ($currentVersion.InstallationType) { $installationType = [string]$currentVersion.InstallationType }',
      '} catch {}',
      '$counterOverride = ([string]$env:DEVHUB_TASKMGR_CPU_COUNTER).Trim().ToLowerInvariant()',
      `$useStandardTaskManagerCpu = ($installationType -eq "Client") -and (($osBuild -ge ${TASKMGR_STANDARD_CPU_METRIC_VERSION.windows11NextBuild}) -or (($osBuild -eq ${TASKMGR_STANDARD_CPU_METRIC_VERSION.windows11InsiderBuild}) -and ($osRevision -ge ${TASKMGR_STANDARD_CPU_METRIC_VERSION.windows11InsiderRevision})) -or (($osBuild -eq ${TASKMGR_STANDARD_CPU_METRIC_VERSION.windows11StableBuild}) -and ($osRevision -ge ${TASKMGR_STANDARD_CPU_METRIC_VERSION.windows11StableRevision})))`,
      'if ($counterOverride -eq "processor-time") { $useStandardTaskManagerCpu = $true }',
      'elseif ($counterOverride -eq "processor-utility") { $useStandardTaskManagerCpu = $false }',
      'function EmitCpuFrames($family, $sourceFamily, $source, $samples) {',
      '  Write-Output ("#BEGIN " + $family)',
      '  foreach ($cs in $samples) { Write-Output ($cs.InstanceName + "`t" + $cs.CookedValue) }',
      '  Write-Output ("#END " + $family)',
      '  Write-Output ("#BEGIN " + $sourceFamily)',
      '  Write-Output ($source + "`t1")',
      '  Write-Output ("#END " + $sourceFamily)',
      '}',
      'function ValidCpuSamples($samples) {',
      '  return @($samples | Where-Object {',
      '    $value = [double]$_.CookedValue',
      '    $value -ge 0 -and -not [double]::IsNaN($value) -and -not [double]::IsInfinity($value)',
      '  })',
      '}',
      'function EmitPreferredCpu($family, $sourceFamily, $preferredSource, $preferredSamples, $fallbackSource, $fallbackSamples) {',
      '  $valid = @(ValidCpuSamples $preferredSamples)',
      '  if ($valid.Count -gt 0) {',
      '    EmitCpuFrames $family $sourceFamily $preferredSource $valid',
      '    return',
      '  }',
      '  $valid = @(ValidCpuSamples $fallbackSamples)',
      '  if ($valid.Count -gt 0) {',
      '    EmitCpuFrames $family $sourceFamily $fallbackSource $valid',
      '    return',
      '  }',
      // Always complete the CPU family, even when both counters are unavailable. This clears the Node
      // in-flight bit and permits a later retry while aggregateSystemCpuTotal still reports unavailable.
      '  Write-Output ("#BEGIN " + $family)',
      '  Write-Output ("#END " + $family)',
      '}',
      'function SelectCounterSamples($samples, $counterName) {',
      '  return @($samples | Where-Object { $_.Path -like ("*\\" + $counterName) })',
      '}',
      'function EmitSystemSamples($family, $samples) {',
      '  $values = @($samples)',
      '  if ($values.Count -eq 0) { return }',
      '  Write-Output ("#BEGIN " + $family)',
      '  foreach ($cs in $values) { Write-Output ($cs.InstanceName + "`t" + $cs.CookedValue) }',
      '  Write-Output ("#END " + $family)',
      '}',
      // GPU Engine can expose hundreds of instances and makes the synchronous system snapshot several
      // seconds slower. Keep its real PDH fallback, but collect it in one same-process background runspace
      // and emit only completed results; CPU/disk/network never wait behind it.
      'function AdvanceGpuSnapshot($family, $path, $start) {',
      '  if ($null -ne $global:devhubGpuCounterAsync -and $global:devhubGpuCounterAsync.IsCompleted) {',
      '    try {',
      '      $sets = @($global:devhubGpuCounterPowerShell.EndInvoke($global:devhubGpuCounterAsync))',
      '      $samples = @($sets | ForEach-Object { $_.CounterSamples })',
      '      EmitSystemSamples $family $samples',
      '    } catch {}',
      '    try { $global:devhubGpuCounterPowerShell.Dispose() } catch {}',
      '    $global:devhubGpuCounterPowerShell = $null',
      '    $global:devhubGpuCounterAsync = $null',
      '  }',
      '  if ($start -and $null -eq $global:devhubGpuCounterAsync) {',
      '    try {',
      '      $runner = [powershell]::Create()',
      '      [void]$runner.AddCommand("Get-Counter").AddParameter("Counter", $path).AddParameter("ErrorAction", "SilentlyContinue")',
      '      $global:devhubGpuCounterPowerShell = $runner',
      '      $global:devhubGpuCounterAsync = $runner.BeginInvoke()',
      '    } catch {',
      '      try { $runner.Dispose() } catch {}',
      '      $global:devhubGpuCounterPowerShell = $null',
      '      $global:devhubGpuCounterAsync = $null',
      '    }',
      '  }',
      '}',
      '$utilityPath = ("\\" + $objProcessorInformation + "(" + $iTotal + ")\\" + $cProcessorUtility)',
      '$timePath = ("\\" + $objProcessor + "(" + $iTotal + ")\\" + $cProcessorTime)',
      '$diskReadPath = ("\\" + $objPhysicalDisk + "(" + $iTotal + ")\\" + $cDiskRead)',
      '$diskWritePath = ("\\" + $objPhysicalDisk + "(" + $iTotal + ")\\" + $cDiskWrite)',
      '$networkRxPath = ("\\" + $objNetwork + "(*)\\" + $cNetworkRx)',
      '$networkTxPath = ("\\" + $objNetwork + "(*)\\" + $cNetworkTx)',
      '$gpuPath = ("\\" + $objGpu + "(*)\\" + $cGpuUtil)',
      '$systemSamples = @()',
      'try {',
      '  $systemSamples = @((Get-Counter -Counter @($timePath, $utilityPath, $diskReadPath, $diskWritePath, $networkRxPath, $networkTxPath) -ErrorAction SilentlyContinue).CounterSamples)',
      '} catch {}',
      '$timeSamples = @(SelectCounterSamples $systemSamples $cProcessorTime)',
      '$utilitySamples = @(SelectCounterSamples $systemSamples $cProcessorUtility)',
      'if ($useStandardTaskManagerCpu) {',
      `  EmitPreferredCpu "${PDH_SYSTEM_FAMILY.cpuTotal}" "${PDH_SYSTEM_FAMILY.cpuSource}" "processor-time" $timeSamples "processor-utility" $utilitySamples`,
      '} else {',
      `  EmitPreferredCpu "${PDH_SYSTEM_FAMILY.cpuTotal}" "${PDH_SYSTEM_FAMILY.cpuSource}" "processor-utility" $utilitySamples "processor-time" $timeSamples`,
      '}',
      `EmitSystemSamples "${PDH_SYSTEM_FAMILY.diskRead}" (SelectCounterSamples $systemSamples $cDiskRead)`,
      `EmitSystemSamples "${PDH_SYSTEM_FAMILY.diskWrite}" (SelectCounterSamples $systemSamples $cDiskWrite)`,
      `EmitSystemSamples "${PDH_SYSTEM_FAMILY.networkRx}" (SelectCounterSamples $systemSamples $cNetworkRx)`,
      `EmitSystemSamples "${PDH_SYSTEM_FAMILY.networkTx}" (SelectCounterSamples $systemSamples $cNetworkTx)`,
      `AdvanceGpuSnapshot "${PDH_SYSTEM_FAMILY.gpu}" $gpuPath $${includeGpu ? 'true' : 'false'}`
    ].join('\n')
  }

  /**
   * Aggregate the latest FULLY-FRAMED per-process result into a per-PID rate map + per-family
   * availability. Reads `latestPerProcessBlock` — the most recent complete `#BEGIN…#END` set that already
   * settled on stdout — NOT the live buffer in the same tick as the query write (that race returned
   * empty/stale output on the real async child). When `pids` is provided the result is restricted to
   * that bounded set (rate-limit: only the visible/selected rows). Missing counter frames ->
   * availability=false + absent fields (never 0). Never throws. source: 02-spec §5.4/§5.5.
   */
  getPerProcessRates(pids?: Iterable<number>): PdhPerProcessRates {
    if (this.disposed) {
      return { rates: new Map(), availability: { disk: false, gpu: false, network: false } }
    }
    // Fold in any complete frame that arrived but has not yet been absorbed (e.g. tests emit then read).
    this.absorbCompletedFrames()
    const parsed = aggregatePerProcessRates(this.latestPerProcessBlock)
    if (!pids) return parsed
    const wanted = new Set<number>()
    for (const pid of pids) wanted.add(pid)
    const filtered = new Map<number, PdhProcessRate>()
    for (const [pid, rate] of parsed.rates) {
      if (wanted.has(pid)) filtered.set(pid, rate)
    }
    return { rates: filtered, availability: parsed.availability }
  }

  /**
   * Issue the per-process rate query on the resident session. Best-effort: returns false when the
   * session is unavailable/degraded (the scanner then leaves rates undefined). Never spawns per call —
   * it only writes to the long-lived child stdin. source: 02-spec §5.5.
   */
  requestPerProcessRates(): boolean {
    if (this.disposed || this.degraded || !this.child) return false
    return this.write(this.buildPerProcessRateQuery())
  }

  /** Issue a resident-session query for the system-wide CPU total. */
  requestSystemCpuTotal(includeGpu = true): boolean {
    if (this.disposed || this.degraded || !this.child) return false
    if (this.systemCpuQueryPending) return true
    const written = this.write(this.buildSystemCpuTotalQuery(includeGpu))
    if (written) this.systemCpuQueryPending = true
    return written
  }

  /** Return the latest settled system-wide CPU total, or unavailable when no complete frame has arrived. */
  getSystemCpuTotal(): PdhSystemCpuTotal {
    if (this.disposed) return { available: false }
    this.absorbCompletedFrames()
    return aggregateSystemCpuTotal(this.latestSystemCpuBlock)
  }

  /** Return the latest settled system disk/network byte rates. */
  getSystemRates(): PdhSystemRates {
    if (this.disposed) return { availability: { disk: false, network: false, gpu: false } }
    this.absorbCompletedFrames()
    return aggregateSystemRates(this.latestSystemCpuBlock)
  }

  private handleCrash(): void {
    if (this.disposed) return
    // Re-entrancy guard (finding idx18->idx21): handleCrash can be driven by the write()-failure path
    // on a STILL-LIVE child. Killing that child below makes Node fire its 'exit' listener on a later
    // tick, which would re-enter handleCrash and double-count the failure + reschedule the backoff
    // timer off the second crash instant. Snapshot + null the child up front and bail on the re-entrant
    // call where it is already null, and detach the exit/error listeners before killing so the
    // kill-induced 'exit' never routes back here.
    const child = this.child
    this.child = null
    if (!child) return
    this.degraded = true
    this.failureCount += 1
    // Stop the resident sampling loop while down; restart() re-arms it after the backoff window.
    this.stopSampleLoop()
    try {
      child.removeListener('exit', this.onChildExit)
      child.removeListener('error', this.onChildError)
      child.kill()
    } catch {
      // already gone
    }
    // Exponential backoff restart so a hard-crashing host does not spin (MONOTONIC-CLOCK timing).
    const startedAt = this.now()
    const backoff = Math.min(this.maxBackoffMs, this.baseBackoffMs * 2 ** Math.min(this.failureCount, 6))
    if (this.restartTimer) clearTimeout(this.restartTimer)
    this.restartTimer = setTimeout(() => {
      if (this.disposed) return
      // Guard: only restart if the backoff window actually elapsed on the monotonic clock.
      if (this.now() - startedAt >= backoff - 1) {
        this.start()
      }
    }, backoff)
  }

  dispose(): void {
    this.disposed = true
    this.stopSampleLoop()
    if (this.restartTimer) {
      clearTimeout(this.restartTimer)
      this.restartTimer = null
    }
    const child = this.child
    this.child = null
    if (child) {
      try {
        // Detach first so the kill-induced 'exit' cannot re-enter handleCrash (the disposed guard there
        // already short-circuits, but detaching keeps the lifecycle symmetric with handleCrash).
        child.removeListener('exit', this.onChildExit)
        child.removeListener('error', this.onChildError)
        child.stdin?.end()
        child.kill()
      } catch {
        // ignore
      }
    }
    this.stdoutBuffer = ''
    this.latestPerProcessBlock = ''
    this.latestSystemCpuBlock = ''
    this.systemCpuQueryPending = false
  }
}
