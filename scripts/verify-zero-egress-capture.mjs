#!/usr/bin/env node
import { spawn, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
import { runNativeG5Capture, isStrictNativeG5Report } from './zero-egress-native.mjs'

const projectRoot = join(fileURLToPath(new URL('.', import.meta.url)), '..')
const DEFAULT_COMMAND = 'pnpm dev'
const DEFAULT_DURATION_SECONDS = 60
const DEFAULT_MAX_PACKETS = 0
const DEFAULT_PROCESS_SAMPLE_INTERVAL_MS = 2000
const MAX_BUFFER_BYTES = 1024 * 1024 * 16
const TCPIP_ETW_PROVIDER = 'Microsoft-Windows-TCPIP'
const TCPIP_ETW_KEYWORDS = ['ut:SendPath', 'ut:ReceivePath', 'ut:ConnectPath', 'ut:ProcessIdHint']
const TCPIP_ETW_LEVEL = 5
const TCPIP_NON_LOOPBACK_IPV4_FILTER = '!(127.0.0.0-127.255.255.255)'
const TCPIP_NON_LOOPBACK_IPV6_FILTER = '!(::1)'
const ETW_CONTROL_HOST = '1.1.1.1'
const ETW_CONTROL_PORT = 443
const TCPIP_ETW_MAX_SIZE_MEGABYTES = 512
const TCPIP_ETW_MAX_SIZE_BYTES = TCPIP_ETW_MAX_SIZE_MEGABYTES * 1024 * 1024
const TCPIP_ETW_REQUIRED_HEADROOM_BYTES = Math.ceil(TCPIP_ETW_MAX_SIZE_BYTES * 0.05)
const TCPIP_ETW_SAFE_SIZE_LIMIT_BYTES = TCPIP_ETW_MAX_SIZE_BYTES - TCPIP_ETW_REQUIRED_HEADROOM_BYTES
const PROCESS_TREE_STABILITY_SAMPLE_COUNT = 3
const PROCESS_TREE_STABILITY_INTERVAL_MS = 500
const PROCESS_TREE_STABILITY_TIMEOUT_MS = 90_000
const PROCESS_START_WATCHER_TIMEOUT_MS = 10_000
const PROCESS_START_WATCHER_DRAIN_MS = 1_500
const NETSH_TRACE_SESSION_PREFIX = 'DevHubR9ZeroEgress'
const WFP_AUDIT_SUBCATEGORY_GUID = '{0CCE9226-69AE-11D9-BED3-505054503030}'
const WFP_SECURITY_PROVIDER = 'Microsoft-Windows-Security-Auditing'
const WFP_SECURITY_EVENT_IDS = [5152, 5156, 5157]
const WFP_OUTBOUND_DIRECTION = '%%14593'
const WFP_INBOUND_DIRECTION = '%%14592'
const WFP_EVENT_ARRIVAL_TIMEOUT_MS = 20_000
const WFP_EVENT_ARRIVAL_POLL_INTERVAL_MS = 500
const WFP_AUDIT_PENDING_STATE_PATH = join(tmpdir(), 'devhub-r9-wfp-audit-policy-restore-pending.json')
const progressPath = process.env.DEVHUB_ZERO_EGRESS_PROGRESS_PATH
const ownedChildren = new WeakSet()
const ownedChildSpawns = new WeakMap()

// CIM birth has microsecond precision; ETW joins require the held native 100ns value.
const exactProcessBirthDefinition = String.raw`
function Get-ExactProcessBirth($Row) {
  if ($Row.ProcessId -isnot [uint32] -or $Row.ProcessId -eq 0 -or $Row.ProcessId -gt [int]::MaxValue -or $Row.CreationDate -isnot [DateTime]) { throw 'Native process birth input unavailable' }
  $held = [Diagnostics.Process]::GetProcessById([int]$Row.ProcessId)
  try {
    $handle = $held.Handle
    if ($handle -eq [IntPtr]::Zero -or $held.HasExited) { throw 'Native process birth handle unavailable' }
    $birth = $held.StartTime.ToUniversalTime()
    $sampled = ([DateTime]$Row.CreationDate).ToUniversalTime()
    if ($sampled.Ticks % 10 -ne 0 -or $birth.Ticks - ($birth.Ticks % 10) -ne $sampled.Ticks) { throw 'Native process birth snapshot changed' }
    if ($held.HasExited -or $held.Handle -ne $handle -or $held.Id -ne $Row.ProcessId) { throw 'Native process birth handle changed' }
    return $birth.ToString('o')
  } finally { $held.Dispose() }
}
`

function registerOwnedChild(child) {
  if (ownedChildSpawns.has(child)) return child
  ownedChildSpawns.set(child, new Promise(resolveSpawn => {
    const complete = spawned => {
      clearTimeout(timer)
      child.off('spawn', onSpawn)
      child.off('error', onError)
      if (spawned) ownedChildren.add(child)
      resolveSpawn(spawned)
    }
    const onSpawn = () => complete(true)
    const onError = () => complete(false)
    // Registration is pending, not ownership; only successful spawn grants the held handle.
    const timer = setTimeout(onError, 10_000)
    child.once('spawn', onSpawn)
    child.once('error', onError)
  }))
  return child
}

async function settleOwnedChild(child, timeoutMs = 10_000) {
  const result = { pid: child?.pid ?? null, checkedAtUtc: new Date().toISOString(), complete: false, forced: false }
  if (child && !ownedChildren.has(child)) await ownedChildSpawns.get(child)
  if (!child || !ownedChildren.has(child)) return { ...result, reason: 'unknown-child-ownership' }
  if (child.exitCode !== null || child.signalCode !== null) return { ...result, complete: true, reason: 'already-exited' }
  try {
    const exit = await waitForChildExit(child, timeoutMs)
    return { ...result, complete: true, reason: 'normal-exit', exit }
  } catch {
    // Windows ChildProcess.kill uses libuv's retained process_handle, not PID lookup.
    // Never use process.kill(pid) or taskkill /PID /T here, including after an exit race.
    if (child.exitCode !== null || child.signalCode !== null) return { ...result, complete: true, reason: 'exited-before-fallback' }
    if (process.platform !== 'win32') return { ...result, reason: 'owned-handle-fallback-unverified-platform' }
    try {
      if (!child.kill('SIGTERM')) return { ...result, reason: 'owned-handle-termination-unavailable' }
      result.forced = true
      const exit = await waitForChildExit(child, timeoutMs)
      return { ...result, complete: true, reason: 'owned-handle-terminated', exit }
    } catch (error) {
      return { ...result, reason: 'cleanup-incomplete', error: String(error.message ?? error) }
    }
  }
}

function requireCompleteCleanup(result) {
  if (!result.complete) throw new Error(`cleanup-incomplete:${JSON.stringify(result)}`)
  return result
}

async function verifyObservedDescendantsExited(samples, rootPid, probe = powershell, lineageIds = []) {
  const ids = [...new Set([...samples.flatMap(sample => sample.processIds ?? []), ...lineageIds])].filter(pid => pid !== rootPid)
  const identities = ids.map(pid => ({ pid, generations: [...new Set(samples.flatMap(sample => sample.processes ?? [])
    .filter(row => row.processId === pid).map(row => row.creationTimeUtc))] }))
  const result = { scope: 'observed-descendants-only', complete: false, identities, attempts: [] }
  if (samples.length === 0 || ids.length > 1024 || samples.some(sample => sample.error !== null) || identities.some(row => !Number.isInteger(row.pid)
    || row.pid <= 0 || row.pid > 0xffffffff || row.generations.some(value => !validInventoryUtc(value, 7)))) {
    return { ...result, reason: 'unknown-observed-generation' }
  }
  if (ids.length === 0) return { ...result, complete: true, reason: 'no-descendants-in-valid-samples' }
  // PID-only observations may prove current absence, never a replacement's identity or termination authority.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const query = probe(`
$ErrorActionPreference = 'Stop'
${exactProcessBirthDefinition}
$ids = @(${ids.join(',')})
$filter = ($ids | ForEach-Object { 'ProcessId=' + $_ }) -join ' OR '
$processes = @(Get-CimInstance -ClassName Win32_Process -Filter $filter -Property ProcessId,CreationDate -OperationTimeoutSec 3 -ErrorAction Stop)
$byPid = @{}
foreach ($p in $processes) {
  $id = [int]$p.ProcessId
  if ($id -notin $ids -or $byPid.ContainsKey($id)) { throw 'Observed PID query returned foreign or duplicate rows' }
  $byPid[$id] = $p
}
$rows = @(foreach ($id in $ids) {
  $p = $byPid[$id]
  [ordered]@{ pid = $id; exists = ($null -ne $p); creationTimeUtc = if ($null -ne $p) { Get-ExactProcessBirth $p } else { $null } }
})
ConvertTo-Json -InputObject $rows -Compress
`, 5_000)
    let rows
    const querySucceeded = query.ok === true && query.status === 0
    try { rows = querySucceeded ? JSON.parse(query.stdout.trim()) : null } catch { rows = null }
    const verified = Array.isArray(rows) && rows.length === ids.length && rows.every(row => row !== null
      && typeof row === 'object' && !Array.isArray(row) && Object.keys(row).length === 3
      && ['pid', 'exists', 'creationTimeUtc'].every(key => Object.hasOwn(row, key))
      && Number.isInteger(row.pid) && row.pid > 0 && row.pid <= 0xffffffff && typeof row.exists === 'boolean')
      && identities.every(identity => {
      const matches = rows.filter(row => row.pid === identity.pid)
      if (matches.length !== 1) return false
      const row = matches[0]
      return row.exists === false && row.creationTimeUtc === null || row.exists === true && identity.generations.length > 0
        && validInventoryUtc(row.creationTimeUtc, 7) && identity.generations.every(value => row.creationTimeUtc > value)
      })
    result.attempts.push({ checkedAtUtc: new Date().toISOString(), available: Array.isArray(rows), rows,
      error: querySucceeded ? null : query.stderr || query.error || 'query-unavailable' })
    if (verified) return { ...result, complete: true, reason: 'observed-pids-and-generations-absent' }
    if (attempt === 0) await delay(500)
  }
  return { ...result, reason: 'observed-descendants-live-or-unavailable' }
}

function recordProgress(phase, details = {}) {
  if (!progressPath) return
  try {
    writeFileSync(
      progressPath,
      `${JSON.stringify({ at: new Date().toISOString(), phase, processId: process.pid, ...details })}\n`,
      { encoding: 'utf8', flag: 'a' }
    )
  } catch {
    return
  }
}

function parseArgs(argv) {
  const options = {
    durationSeconds: DEFAULT_DURATION_SECONDS,
    maxPackets: DEFAULT_MAX_PACKETS,
    processSampleIntervalMs: DEFAULT_PROCESS_SAMPLE_INTERVAL_MS,
    command: DEFAULT_COMMAND,
    directLaunch: null,
    outputDir: join(projectRoot, 'out', 'zero-egress-capture'),
    reportPath: null,
    preflight: false,
    selfTest: false,
    noCommand: false,
    allowOverwrite: false,
    nativeG5: false,
    nativeG5ManifestSha256: null,
    nativeG5RequestPath: null,
    nativeG5RequestSha256: null,
    directLaunchPath: null
  }

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--') {
      continue
    } else if (arg === '--preflight') {
      options.preflight = true
    } else if (arg === '--self-test') {
      options.selfTest = true
    } else if (arg === '--native-g5') {
      options.nativeG5 = true
    } else if (arg.startsWith('--native-g5-manifest-sha256=')) {
      options.nativeG5ManifestSha256 = arg.slice('--native-g5-manifest-sha256='.length)
    } else if (arg.startsWith('--native-g5-request=')) {
      options.nativeG5RequestPath = resolve(arg.slice('--native-g5-request='.length))
    } else if (arg.startsWith('--native-g5-request-sha256=')) {
      options.nativeG5RequestSha256 = arg.slice('--native-g5-request-sha256='.length)
    } else if (arg === '--no-command') {
      options.noCommand = true
      options.command = ''
    } else if (arg === '--allow-overwrite') {
      options.allowOverwrite = true
    } else if (arg.startsWith('--duration-seconds=')) {
      options.durationSeconds = parseIntegerOption(arg, '--duration-seconds')
    } else if (arg.startsWith('--max-packets=')) {
      options.maxPackets = parseIntegerOption(arg, '--max-packets')
    } else if (arg.startsWith('--process-sample-interval-ms=')) {
      options.processSampleIntervalMs = parseIntegerOption(arg, '--process-sample-interval-ms')
    } else if (arg.startsWith('--command=')) {
      options.command = arg.slice('--command='.length).trim()
      options.noCommand = options.command.length === 0
    } else if (arg.startsWith('--launch-json=')) {
      options.directLaunchPath = resolve(arg.slice('--launch-json='.length))
      const launch = JSON.parse(readFileSync(options.directLaunchPath, 'utf8'))
      if (!launch || Object.keys(launch).sort().join(',') !== 'args,cwd,executablePath'
        || typeof launch.executablePath !== 'string' || !/^[A-Za-z]:[\\/]/.test(launch.executablePath) || launch.executablePath.includes('\0')
        || typeof launch.cwd !== 'string' || !/^[A-Za-z]:[\\/]/.test(launch.cwd) || launch.cwd.includes('\0')
        || !Array.isArray(launch.args) || !launch.args.every(arg => typeof arg === 'string' && !arg.includes('\0'))) throw new Error('Invalid direct launch JSON')
      options.directLaunch = launch
      options.command = JSON.stringify(launch)
    } else if (arg.startsWith('--output-dir=')) {
      options.outputDir = resolve(projectRoot, arg.slice('--output-dir='.length))
    } else if (arg === '--report' || arg === '--write-report') {
      const value = argv[index + 1]
      if (!value || value.startsWith('--')) throw new Error(`${arg} requires a file path`)
      options.reportPath = resolve(process.cwd(), value)
      index += 1
    } else if (arg.startsWith('--report=')) {
      options.reportPath = resolve(process.cwd(), arg.slice('--report='.length))
    } else if (arg.startsWith('--write-report=')) {
      options.reportPath = resolve(process.cwd(), arg.slice('--write-report='.length))
    } else {
      throw new Error(`unknown argument: ${arg}`)
    }
  }

  if (options.directLaunch && argv.some(arg => arg === '--no-command' || arg.startsWith('--command='))) throw new Error('Direct launch cannot be mixed with legacy command/no-command')
  if (!options.nativeG5 && argv.some(arg => arg.startsWith('--native-g5-'))) throw new Error('Native source/request cannot fall back to the legacy capture')
  if (options.nativeG5 && (options.preflight || options.selfTest || options.noCommand || options.allowOverwrite || argv.some(arg => arg.startsWith('--command=')))) throw new Error('Native G5 cannot mix legacy execution modes')
  if (options.durationSeconds < 1 || options.durationSeconds > 600) {
    throw new Error('--duration-seconds must be between 1 and 600')
  }
  if (options.maxPackets < 0) {
    throw new Error('--max-packets must be greater than or equal to 0')
  }
  if (options.processSampleIntervalMs < 250 || options.processSampleIntervalMs > 30_000) {
    throw new Error('--process-sample-interval-ms must be between 250 and 30000')
  }
  return options
}

function isElevatedPassingCaptureReport(report) {
  if (['devhub-zero-egress-native-g5-v2', 'devhub-zero-egress-native-g5-v3'].includes(report?.schemaVersion)) return isStrictNativeG5Report(report)
  const basePassed = report?.schemaVersion === 'devhub-zero-egress-capture-v1' &&
    report?.passed === true &&
    report?.appScopedPassed === true &&
    report?.blocked === false &&
    report?.preflight?.administrator?.isAdministrator === true &&
    report?.durationSeconds >= DEFAULT_DURATION_SECONDS &&
    report?.processNetwork?.nonLoopbackEndpointCount === 0
  const legacyEtwPassed = report?.processEtw?.schemaVersion === 'devhub-zero-egress-process-etw-v3' &&
    report?.processEtw?.passed === true &&
    report?.processEtw?.positiveControl?.passed === true &&
    report?.processEtw?.negativeControl?.passed === true &&
    report?.processEtw?.targetTrace?.passed === true &&
    report?.processEtw?.targetTrace?.schemaVersion === 'devhub-temporal-lineage-filtered-tcpip-etw-trace-v3' &&
    report?.processEtw?.targetTrace?.namedSessionIsolation === true &&
    report?.processEtw?.targetTrace?.nonLoopbackEventCount === 0 &&
    report?.processEtw?.processTree?.schemaVersion === 'devhub-zero-egress-process-lineage-v2' &&
    report?.processEtw?.processTree?.passed === true
  const authoritativeWfpPassed =
    report?.processEtw?.schemaVersion === 'devhub-zero-egress-process-etw-v4' &&
    report?.processEtw?.passed === true &&
    report?.processEtw?.diagnosticOnly === true &&
    report?.processEtw?.authoritativeProcessAttribution === false &&
    report?.processEtw?.targetTrace?.passed === true &&
    report?.processEtw?.targetTrace?.schemaVersion === 'devhub-temporal-lineage-filtered-tcpip-etw-trace-v3' &&
    report?.processEtw?.targetTrace?.namedSessionIsolation === true &&
    report?.processEtw?.processTree?.schemaVersion === 'devhub-zero-egress-process-lineage-v2' &&
    report?.processEtw?.processTree?.passed === true &&
    report?.processWfp?.schemaVersion === 'devhub-zero-egress-process-wfp-audit-v1' &&
    report?.processWfp?.passed === true &&
    report?.processWfp?.authoritativeProcessAttribution === true &&
    report?.processWfp?.positiveControl?.passed === true &&
    report?.processWfp?.negativeControl?.passed === true &&
    report?.processWfp?.targetTrace?.schemaVersion === 'devhub-temporal-lineage-filtered-wfp-connections-v1' &&
    report?.processWfp?.targetTrace?.passed === true &&
    report?.processWfp?.targetTrace?.authoritativeProcessAttribution === true &&
    report?.processWfp?.targetTrace?.nonLoopbackOutboundEventCount === 0 &&
    report?.wfpAuditPolicy?.schemaVersion === 'devhub-wfp-audit-policy-lifecycle-v1' &&
    report?.wfpAuditPolicy?.enableVerified === true &&
    report?.wfpAuditPolicy?.restoreVerified === true &&
    report?.wfpAuditPolicy?.pendingMarkerRemoved === true
  return basePassed && (legacyEtwPassed || authoritativeWfpPassed)
}

function readExistingJsonReport(reportPath) {
  if (!existsSync(reportPath)) return null
  try {
    return JSON.parse(readFileSync(reportPath, 'utf8'))
  } catch {
    return null
  }
}

function writeJsonReport(reportPath, report, options = {}) {
  const existingReport = readExistingJsonReport(reportPath)
  if (isElevatedPassingCaptureReport(existingReport) && !isElevatedPassingCaptureReport(report)) {
    const nextAdmin = report?.preflight?.administrator?.isAdministrator === true
    const overwriteHint = options.allowOverwrite === true ? ' even with --allow-overwrite' : ''
    throw new Error(
      `Refusing to overwrite elevated passing zero-egress capture report from a ${nextAdmin ? 'non-passing' : 'non-Administrator'} report${overwriteHint}: ${reportPath}`
    )
  }
  mkdirSync(dirname(reportPath), { recursive: true })
  writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
}

function parseIntegerOption(arg, name) {
  const raw = arg.slice(`${name}=`.length)
  const value = Number(raw)
  if (!Number.isInteger(value)) throw new Error(`${name} must be an integer`)
  return value
}

function run(command, args, timeoutMs = 10_000) {
  try {
    return {
      ok: true,
      status: 0,
      stdout: execFileSync(command, args, {
        cwd: projectRoot,
        encoding: 'utf8',
        maxBuffer: MAX_BUFFER_BYTES,
        timeout: timeoutMs,
        windowsHide: true,
        // Never forward probe stderr into a PS5 Stop pipeline: it aborts this verifier before finally.
        stdio: ['ignore', 'pipe', 'pipe']
      }),
      stderr: ''
    }
  } catch (error) {
    const result = {
      ok: false,
      status: typeof error.status === 'number' ? error.status : 1,
      stdout: typeof error.stdout === 'string' ? error.stdout : '',
      stderr: typeof error.stderr === 'string' ? error.stderr : error instanceof Error ? error.message : String(error)
    }
    recordProgress('subprocess-failed', { command, exitCode: result.status, signal: error.signal ?? null,
      errorCode: error.code ?? null, stderrTail: appendLimited('', result.stderr) })
    return result
  }
}

function powershell(script, timeoutMs = 10_000) {
  return run('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script], timeoutMs)
}

function powershellScriptFile(script, scriptPath, timeoutMs = 10_000) {
  writeFileSync(
    scriptPath,
    `$ProgressPreference = 'SilentlyContinue'\n${script}`,
    'utf8'
  )
  try {
    return run(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
      timeoutMs
    )
  } finally {
    rmSync(scriptPath, { force: true })
  }
}

function commandExists(command) {
  if (process.platform !== 'win32') return false
  return run('where.exe', [command]).ok
}

function probeAdministrator() {
  if (process.platform !== 'win32') return { user: null, isAdministrator: false }
  const probe = powershell(`
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = [Security.Principal.WindowsPrincipal]$identity
[pscustomobject]@{
  user = $identity.Name
  isAdministrator = $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
} | ConvertTo-Json -Compress
`)
  if (!probe.ok || probe.stdout.trim().length === 0) {
    return { user: null, isAdministrator: false }
  }
  try {
    const parsed = JSON.parse(probe.stdout)
    return {
      user: typeof parsed.user === 'string' ? parsed.user : null,
      isAdministrator: parsed.isAdministrator === true
    }
  } catch {
    return { user: null, isAdministrator: false }
  }
}

function preflight() {
  recordProgress('preflight-administrator-probe-started')
  const admin = probeAdministrator()
  recordProgress('preflight-administrator-probe-finished', { administrator: admin.isAdministrator })
  const windows = process.platform === 'win32'
  recordProgress('preflight-command-probes-started')
  const pktmonAvailable = commandExists('pktmon.exe')
  recordProgress('preflight-command-probe-finished', { command: 'pktmon.exe', available: pktmonAvailable })
  const netshAvailable = commandExists('netsh.exe')
  recordProgress('preflight-command-probe-finished', { command: 'netsh.exe', available: netshAvailable })
  const logmanAvailable = commandExists('logman.exe')
  recordProgress('preflight-command-probe-finished', { command: 'logman.exe', available: logmanAvailable })
  const tracerptAvailable = commandExists('tracerpt.exe')
  recordProgress('preflight-command-probe-finished', { command: 'tracerpt.exe', available: tracerptAvailable })
  const auditpolAvailable = commandExists('auditpol.exe')
  recordProgress('preflight-command-probe-finished', { command: 'auditpol.exe', available: auditpolAvailable })
  return {
    windows,
    pktmonAvailable,
    netshAvailable,
    logmanAvailable,
    tracerptAvailable,
    auditpolAvailable,
    administrator: admin,
    ready: windows &&
      pktmonAvailable &&
      netshAvailable &&
      logmanAvailable &&
      tracerptAvailable &&
      auditpolAvailable &&
      admin.isAdministrator
  }
}

function buildPreflightReport(result, options) {
  const ready = result.ready === true
  return {
    schemaVersion: 'devhub-zero-egress-preflight-v1',
    generatedAt: new Date().toISOString(),
    hostPlatform: process.platform,
    proofKind: 'zero-egress-capture-preflight',
    allPassed: ready,
    passed: ready,
    blocked: !ready,
    ready,
    preflight: result,
    artifacts: {
      reportPath: options.reportPath
    },
    requiredNextCommand: ready
      ? 'pnpm check:zero-egress-capture'
      : 'Open an Administrator Windows shell with pktmon, netsh, logman, tracerpt, and auditpol available, then run pnpm check:zero-egress-capture.',
    limitations: [
      'This preflight report only proves whether the current shell can run pktmon, the diagnostic named-session TCP/IP ETW trace, and the authoritative Security/WFP process-attributed capture.',
      'It does not replace the 60-second dynamic-lineage-attributed Security/WFP capture around pnpm dev.',
      'Non-Administrator reports must remain blocked evidence, not pass evidence.'
    ]
  }
}

function collectPacketFields(value, path = '$', fields = []) {
  if (Array.isArray(value)) {
    value.forEach((entry, index) => collectPacketFields(entry, `${path}[${index}]`, fields))
    return fields
  }
  if (value === null || typeof value !== 'object') return fields
  for (const [key, child] of Object.entries(value)) {
    const nextPath = `${path}.${key}`
    if (typeof child === 'number' && /packets?/iu.test(key)) {
      fields.push({ path: nextPath, value: child })
    } else {
      collectPacketFields(child, nextPath, fields)
    }
  }
  return fields
}

function parsePktmonPacketMetrics(rawJson) {
  const parsed = JSON.parse(rawJson)
  const fields = collectPacketFields(parsed)
  if (fields.length === 0) {
    throw new Error('pktmon counters JSON did not contain packet fields')
  }
  const packetCount = fields.reduce((total, field) => total + field.value, 0)
  return { packetCount, fields }
}

function appendLimited(buffer, chunk) {
  const next = buffer + chunk
  return next.length > 16_000 ? next.slice(next.length - 16_000) : next
}

function spawnTarget(launch) {
  if (!launch) throw new Error('Direct launch JSON required; shell commands cannot prove target cleanup ownership')
  const env = { ...process.env, DEVHUB_ZERO_EGRESS_CAPTURE: '1' }
  delete env.DEVHUB_USER_DATA_DIR
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ELECTRON_RENDERER_URL
  delete env.ELECTRON_FORCE_IS_PACKAGED
  const child = registerOwnedChild(spawn(launch.executablePath, launch.args, {
    cwd: launch.cwd,
    env,
    shell: false,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe']
  }))
  const log = { stdout: '', stderr: '', exitCode: null, signal: null, spawnError: null }
  child.stdout?.on('data', chunk => {
    log.stdout = appendLimited(log.stdout, chunk.toString('utf8'))
  })
  child.stderr?.on('data', chunk => {
    log.stderr = appendLimited(log.stderr, chunk.toString('utf8'))
  })
  child.on('exit', (code, signal) => {
    log.exitCode = code
    log.signal = signal
    recordProgress('target-exited', { targetProcessId: child.pid ?? null, exitCode: code, signal,
      stdoutTail: log.stdout, stderrTail: log.stderr })
  })
  child.on('error', error => {
    log.spawnError = error instanceof Error ? error.message : String(error)
    recordProgress('target-spawn-failed', { targetProcessId: child.pid ?? null, errorCode: error.code ?? null })
  })
  return { child, log }
}

function targetExitedOrFailed(target) {
  return !target?.child.pid ||
    target.log.spawnError !== null ||
    target.log.exitCode !== null ||
    target.log.signal !== null ||
    target.child.exitCode !== null ||
    target.child.signalCode !== null
}

function isLoopbackOrUnspecifiedAddress(value) {
  const address = String(value ?? '').trim().toLowerCase()
  return address.length === 0 ||
    address === '0.0.0.0' ||
    address === '::' ||
    address === '::0' ||
    address === '::1' ||
    address === 'localhost' ||
    address.startsWith('127.') ||
    address.startsWith('::ffff:127.')
}

function probeTargetPolicyLease(rootPid, probe, timeoutMs) {
  return probe(`
$ErrorActionPreference = 'Stop'
${exactProcessBirthDefinition}
$root = @(Get-CimInstance -ClassName Win32_Process -Filter 'ProcessId=${rootPid}' -Property ProcessId,ParentProcessId,Name,CreationDate -OperationTimeoutSec 3 -ErrorAction Stop)
$process = $null
if ($root.Count -eq 1) {
  $p = $root[0]
  $process = [ordered]@{ processId = [uint32]$p.ProcessId; parentProcessId = [uint32]$p.ParentProcessId; name = [string]$p.Name; creationTimeUtc = Get-ExactProcessBirth $p }
} elseif ($root.Count -gt 1) { throw 'Duplicate held root query rows' }
$listeners = @(Get-NetTCPConnection -LocalPort 42536 -State Listen -ErrorAction Stop | ForEach-Object {
  [ordered]@{ localAddress = [string]$_.LocalAddress; localPort = [int]$_.LocalPort; owningProcess = [uint32]$_.OwningProcess }
})
[ordered]@{ process = $process; listeners = $listeners } | ConvertTo-Json -Depth 4 -Compress
`, timeoutMs)
}

function validateTargetPolicyLease(value, rootIdentity) {
  const exact = (row, keys) => row && typeof row === 'object' && !Array.isArray(row)
    && Object.keys(row).length === keys.length && keys.every(key => Object.hasOwn(row, key))
  return exact(value, ['process', 'listeners']) && exact(value.process, ['processId', 'parentProcessId', 'name', 'creationTimeUtc'])
    && validInventoryUtc(value.process.creationTimeUtc, 7)
    && ['processId', 'parentProcessId', 'name', 'creationTimeUtc'].every(key => value.process[key] === rootIdentity[key])
    && Array.isArray(value.listeners) && value.listeners.length === 1
    && exact(value.listeners[0], ['localAddress', 'localPort', 'owningProcess'])
    && value.listeners[0].localAddress === '127.0.0.1' && value.listeners[0].localPort === 42536
    && value.listeners[0].owningProcess === rootIdentity.processId
}

// Serialized only into a short-lived owned Node observer; it never launches or closes an App/browser.
async function observeDefaultOffPolicyOnCdp(input, connect = null, timeoutMs = 8_000, nativeLeaseProbe = null) {
  const expiresAt = Date.now() + timeoutMs
  let timer, expired = false, disposeListeners = () => {}
  const work = async () => {
    if (!connect) {
      const { createRequire } = await import('node:module')
      const { chromium } = createRequire(input.packageJsonPath)('playwright')
      connect = endpoint => chromium.connectOverCDP(endpoint, { timeout: timeoutMs })
    }
    const browser = await connect(input.endpoint)
    if (expired) throw new Error('Bounded owned policy observer expired')
    const pages = () => browser.contexts().flatMap(context => context.pages())
      .filter(page => page.url().split('#', 1)[0] === input.rendererUrl)
    const matches = pages()
    if (matches.length !== 1) throw new Error('Unique exact frozen renderer unavailable')
    const page = matches[0], url = page.url()
    let drift = false
    const onNavigate = frame => { if (frame === page.mainFrame()) drift = true }
    const onClose = () => { drift = true }
    page.on('framenavigated', onNavigate)
    page.on('close', onClose)
    page.on('crash', onClose)
    let disposed = false
    disposeListeners = () => {
      if (disposed) return
      disposed = true
      page.off('framenavigated', onNavigate)
      page.off('close', onClose)
      page.off('crash', onClose)
    }
    try {
      const browserSession = await browser.newBrowserCDPSession()
      const pageSession = await page.context().newCDPSession(page)
      const lease = async () => {
        const legal = (await browserSession.send('Target.getTargets')).targetInfos
          .filter(info => info.type === 'page' && info.url.split('#', 1)[0] === input.rendererUrl)
        const info = (await pageSession.send('Target.getTargetInfo')).targetInfo
        if (legal.length !== 1 || typeof info?.targetId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/u.test(info.targetId)
          || legal[0].targetId !== info.targetId || info.url !== url || legal[0].url !== url
          || pages().length !== 1 || pages()[0] !== page || page.url() !== url || drift) throw new Error('Owned renderer lease changed')
        return { targetId: info.targetId, url }
      }
      const before = await lease()
      if (expired) throw new Error('Bounded owned policy observer expired')
      if (input.action !== undefined) {
        if (input.action !== 'request-quit' || !Number.isInteger(input.expectedRoot?.processId) || input.expectedRoot.processId <= 0 || input.expectedRoot.processId > 0xffffffff ||
          !Number.isInteger(input.expectedRoot?.parentProcessId) || typeof input.expectedRoot?.name !== 'string' ||
          !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{7}Z$/u.test(input.expectedRoot?.creationTimeUtc ?? '')) throw new Error('Owned quit scope unavailable')
        if (!nativeLeaseProbe) {
          const { execFileSync } = await import('node:child_process')
          nativeLeaseProbe = expectedRoot => {
            const script = `
$ErrorActionPreference = 'Stop'
${exactProcessBirthDefinition}
$root = @(Get-CimInstance -ClassName Win32_Process -Filter 'ProcessId=${input.expectedRoot.processId}' -Property ProcessId,ParentProcessId,Name,CreationDate -OperationTimeoutSec 3 -ErrorAction Stop)
if ($root.Count -ne 1) { throw 'Owned quit root unavailable' }
$p = $root[0]
$listeners = @(Get-NetTCPConnection -LocalPort 42536 -State Listen -ErrorAction Stop | ForEach-Object { [ordered]@{ localAddress=[string]$_.LocalAddress; localPort=[int]$_.LocalPort; owningProcess=[uint32]$_.OwningProcess } })
[ordered]@{ process=[ordered]@{ processId=[uint32]$p.ProcessId; parentProcessId=[uint32]$p.ParentProcessId; name=[string]$p.Name; creationTimeUtc=Get-ExactProcessBirth $p }; listeners=$listeners } | ConvertTo-Json -Depth 4 -Compress
`
            const reply = JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 5000, maxBuffer: 16000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }))
            return reply?.process && ['processId', 'parentProcessId', 'name', 'creationTimeUtc'].every(k => reply.process[k] === expectedRoot[k]) && Array.isArray(reply.listeners) && reply.listeners.length === 1 && reply.listeners[0].owningProcess === expectedRoot.processId && reply.listeners[0].localAddress === '127.0.0.1' && reply.listeners[0].localPort === 42536
          }
        }
        await lease()
        // This synchronous current PID+birth/listener guard is on the SAME CDP
        // connection and immediately precedes the sole existing explicit-Quit IPC.
        if (nativeLeaseProbe(input.expectedRoot) !== true || expired || drift || Date.now() >= expiresAt) throw new Error('Owned quit final native lease unavailable')
        await page.evaluate(() => { if (typeof globalThis.window.devhub?.window?.forceClose !== 'function') throw new Error('Production explicit Quit unavailable'); globalThis.window.devhub.window.forceClose() })
        return { quitRequested: true, finalNativeLeaseMatched: true, before }
      }
      const policy = await page.evaluate(async () => {
        const settings = await globalThis.window.devhub.settings.get()
        const record = value => value && typeof value === 'object' && !Array.isArray(value)
        if (!record(settings) || !record(settings.environmentUpdates) || !record(settings.notification) || !record(settings.advanced)
          || !Object.hasOwn(settings.environmentUpdates, 'automatic') || !Object.hasOwn(settings.environmentUpdates, 'consentedAt')
          || !Object.hasOwn(settings.notification, 'enabled') || !Object.hasOwn(settings.advanced, 'autoStartOnBoot')
          || settings.environmentUpdates.automatic !== false || settings.environmentUpdates.consentedAt !== null
          || settings?.notification?.enabled !== false || settings?.advanced?.autoStartOnBoot !== false) {
          throw new Error('Strict production default-OFF policy unavailable or enabled')
        }
        return { environmentUpdates: { automatic: settings.environmentUpdates.automatic, consentedAt: settings.environmentUpdates.consentedAt },
          notification: { enabled: settings.notification.enabled }, advanced: { autoStartOnBoot: settings.advanced.autoStartOnBoot } }
      })
      if (expired) throw new Error('Bounded owned policy observer expired')
      const after = await lease()
      if (after.targetId !== before.targetId || after.url !== before.url) throw new Error('Owned renderer target changed')
      return { passed: true, metadataSource: 'production-settings-ipc', getterCalls: 1, before, after, policy, rendererDrift: false }
    } finally { disposeListeners() }
  }
  try {
    return await Promise.race([work(), new Promise((_resolve, reject) => {
      timer = setTimeout(() => { expired = true; reject(new Error('Bounded owned policy observer expired')) }, timeoutMs)
    })])
  } finally { clearTimeout(timer); disposeListeners() }
}

async function runOwnedPolicyObserver(input, timeoutMs) {
  const startedAt = Date.now()
  const child = registerOwnedChild(spawn(process.execPath, ['--max-old-space-size=128', '--input-type=module'], {
    cwd: projectRoot, windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'pipe']
  }))
  let stdout = '', stderr = '', overflow = false
  let onClose
  const closed = new Promise(resolveClose => { onClose = (exitCode, signal) => resolveClose({ exitCode, signal }); child.once('close', onClose) })
  child.stdout.on('data', bytes => { if (stdout.length + bytes.length > 64_000) overflow = true; else stdout += bytes.toString() })
  child.stderr.on('data', bytes => { if (stderr.length + bytes.length > 16_000) overflow = true; else stderr += bytes.toString() })
  child.stdin.on('error', () => {})
  child.stdin.end(`const exactProcessBirthDefinition = ${JSON.stringify(exactProcessBirthDefinition)};
(${observeDefaultOffPolicyOnCdp.toString()})(${JSON.stringify(input)}, null, ${timeoutMs}).then(value => {
    process.stdout.write(JSON.stringify(value), () => process.exit(0))
  }, () => process.exit(1))`)
  let exit
  try { exit = await waitForChildExit(child, timeoutMs) } catch { exit = null }
  let close, closeTimer
  try {
    if (exit?.exitCode === 0 && exit.signal === null) close = await Promise.race([closed, new Promise(resolveClose => {
      closeTimer = setTimeout(() => resolveClose(null), Math.max(0, timeoutMs - (Date.now() - startedAt)))
    })])
  } finally { clearTimeout(closeTimer); child.off('close', onClose) }
  const cleanup = await settleOwnedChild(child, 500)
  const failure = message => {
    const error = new Error(message)
    error.ownedObserverFailure = { scope: 'short-lived-owned-policy-observer', exitCode: exit?.exitCode ?? null,
      signal: exit?.signal ?? null, stdoutClosedNormally: close?.exitCode === 0 && close.signal === null,
      cleanupComplete: cleanup.complete === true, cleanupForced: cleanup.forced === true, outputOverflow: overflow }
    return error
  }
  // process.exit disposes this observer's socket, not the already-held target or its browser.
  if (!exit || exit.exitCode !== 0 || exit.signal !== null || close?.exitCode !== 0 || close.signal !== null
    || !cleanup.complete || cleanup.forced || overflow) {
    throw failure('Owned policy observer did not complete normally')
  }
  let value
  try { value = JSON.parse(stdout.trim()) } catch { throw failure('Owned policy observer output was malformed') }
  return { value, ownedObserverExit: { normal: true, exitCode: exit.exitCode, cleanupComplete: cleanup.complete } }
}

async function readTargetDefaultOffPolicy(target, rootIdentity, launch, probe = powershell, observer = runOwnedPolicyObserver) {
  const startedAt = Date.now(), deadline = startedAt + 20_000
  const result = { passed: false, metadataSource: 'production-settings-ipc-with-native-held-root-and-loopback-listener-CAS',
    startedAtUtc: new Date().toISOString(), budgetMs: 20_000, before: null, after: null, observer: null, nativeAttempts: [] }
  const assertHeld = () => {
    if (!ownedChildren.has(target?.child) || targetExitedOrFailed(target) || target.child.pid !== rootIdentity?.processId
      || !Number.isInteger(rootIdentity?.processId) || rootIdentity.processId <= 0 || rootIdentity.processId > 0xffffffff
      || !validInventoryUtc(rootIdentity?.creationTimeUtc, 7) || !Number.isInteger(rootIdentity?.parentProcessId)
      || rootIdentity.parentProcessId < 0 || rootIdentity.parentProcessId > 0xffffffff
      || typeof rootIdentity?.name !== 'string' || rootIdentity.name.trim().length === 0 || Date.now() >= deadline) throw new Error('Held target policy generation unavailable')
  }
  const nativeLease = () => {
    assertHeld()
    const remaining = Math.min(5_000, deadline - Date.now())
    if (remaining < 3_000) throw new Error('Policy native query budget unavailable')
    const attempt = { startedAt: new Date().toISOString(), completedAt: null, nativeSucceeded: false, nativeExitCode: null,
      source: 'one-filtered-root-CIM-query-with-held-native-birth-plus-narrow-42536-listener-query' }
    result.nativeAttempts.push(attempt)
    let reply
    try { reply = probeTargetPolicyLease(target.child.pid, probe, remaining) } finally { attempt.completedAt = new Date().toISOString() }
    attempt.nativeExitCode = Number.isInteger(reply?.status) ? reply.status : null
    attempt.nativeSucceeded = reply?.ok === true && reply.status === 0
    if (!attempt.nativeSucceeded) throw new Error('Policy native lease query unavailable')
    const value = JSON.parse(reply.stdout.trim())
    if (!validateTargetPolicyLease(value, rootIdentity)) throw new Error('Policy root/listener lease mismatch')
    assertHeld()
    return { ...value, query: attempt }
  }
  try {
    assertHeld()
    if (!launch || !Array.isArray(launch.args) || typeof launch.args[0] !== 'string' || !launch.args[0].endsWith('.asar')
      || launch.args.filter(arg => arg.startsWith('--remote-debugging-port=')).length !== 1
      || !launch.args.includes('--remote-debugging-port=42536') || launch.args.includes('--enable-dev-obs')) throw new Error('Frozen direct policy launch unavailable')
    result.before = nativeLease()
    const observerBudget = Math.min(8_000, deadline - Date.now() - 7_000)
    if (observerBudget < 1_000) throw new Error('Owned policy observer budget unavailable')
    const observerInput = { endpoint: 'http://127.0.0.1:42536', packageJsonPath: join(projectRoot, 'package.json'),
      rendererUrl: pathToFileURL(join(launch.args[0], 'out', 'renderer', 'index.html')).href }
    const observed = await observer(observerInput, observerBudget)
    result.observer = observed
    const value = observed?.value
    const exact = (row, keys) => row && typeof row === 'object' && !Array.isArray(row)
      && Object.keys(row).length === keys.length && keys.every(key => Object.hasOwn(row, key))
    if (!exact(observed, ['value', 'ownedObserverExit']) || !exact(observed.ownedObserverExit, ['normal', 'exitCode', 'cleanupComplete'])
      || !exact(value, ['passed', 'metadataSource', 'getterCalls', 'before', 'after', 'policy', 'rendererDrift'])
      || !exact(value.before, ['targetId', 'url']) || !exact(value.after, ['targetId', 'url'])
      || !exact(value.policy, ['environmentUpdates', 'notification', 'advanced'])
      || !exact(value.policy.environmentUpdates, ['automatic', 'consentedAt']) || !exact(value.policy.notification, ['enabled'])
      || !exact(value.policy.advanced, ['autoStartOnBoot'])
      || observed?.ownedObserverExit?.normal !== true || observed.ownedObserverExit.exitCode !== 0
      || observed.ownedObserverExit.cleanupComplete !== true || value?.passed !== true || value.metadataSource !== 'production-settings-ipc'
      || value.getterCalls !== 1 || value.rendererDrift !== false || value.before?.targetId !== value.after?.targetId
      || value.before?.url !== value.after?.url || typeof value.before?.targetId !== 'string'
      || !/^[A-Za-z0-9_-]{1,128}$/u.test(value.before.targetId) || typeof value.before?.url !== 'string'
      || value.before.url.split('#', 1)[0] !== observerInput.rendererUrl
      || value.policy?.environmentUpdates?.automatic !== false || value.policy.environmentUpdates.consentedAt !== null
      || value.policy?.notification?.enabled !== false || value.policy?.advanced?.autoStartOnBoot !== false) throw new Error('Production policy observer receipt unavailable')
    result.after = nativeLease()
    assertHeld()
    result.passed = true
  } catch (error) {
    result.reason = String(error?.message ?? error)
    if (error?.ownedObserverFailure) result.ownedObserverFailure = error.ownedObserverFailure
  }
  result.endedAtUtc = new Date().toISOString()
  result.durationMs = Date.now() - startedAt
  if (result.durationMs > result.budgetMs) { result.passed = false; result.reason = 'owned-policy-total-budget-exceeded' }
  return result
}

function collectTargetProcessNetworkSample(rootPid, { includeNetwork = true, observedProcessIds = [] } = {}) {
  if (typeof includeNetwork !== 'boolean') throw new Error('includeNetwork must be a boolean')
  if (!Array.isArray(observedProcessIds) || observedProcessIds.length > 1024 || !observedProcessIds.every(pid =>
    Number.isInteger(pid) && pid > 0 && pid <= 0xffffffff && pid !== rootPid) ||
    new Set(observedProcessIds).size !== observedProcessIds.length) {
    throw new Error('observed process IDs must be unique positive descendant PIDs')
  }
  if (!rootPid || process.platform !== 'win32') {
    return {
      error: rootPid ? 'process network sampling requires win32' : 'target process pid is missing',
      nonLoopbackEndpoints: [],
      nonLoopbackEndpointCount: 0,
      processIds: [],
      processes: [],
      rootPid: rootPid ?? null,
      tcpConnections: [],
      ts: new Date().toISOString(),
      udpEndpoints: []
    }
  }

  const queryStartedAt = new Date().toISOString()
  const queryStartedAtMs = performance.now()
  const probe = powershell(`
$ErrorActionPreference = 'Stop'
${exactProcessBirthDefinition}
$rootPid = ${Number(rootPid)}
$includeNetwork = ${includeNetwork ? '$true' : '$false'}
$observedPids = @(${observedProcessIds.join(',')})
$all = @(Get-CimInstance Win32_Process -ErrorAction Stop | Select-Object ProcessId, ParentProcessId, Name, CreationDate)
$allProcessIds = New-Object 'System.Collections.Generic.HashSet[uint32]'
foreach ($process in $all) {
  if ($null -eq $process.ProcessId) { throw 'full process inventory has a missing PID' }
  $pidNumber = [decimal]$process.ProcessId
  if ($pidNumber -lt 0 -or $pidNumber -gt [uint32]::MaxValue -or
      [decimal]::Truncate($pidNumber) -ne $pidNumber -or
      -not $allProcessIds.Add([uint32]$pidNumber)) {
    throw 'full process inventory has an invalid or duplicate PID'
  }
}
$observedIdSet = New-Object 'System.Collections.Generic.HashSet[uint32]'
foreach ($observedPid in $observedPids) { [void]$observedIdSet.Add([uint32]$observedPid) }
$ids = New-Object 'System.Collections.Generic.HashSet[int]'
$root = $all | Where-Object { [int]$_.ProcessId -eq $rootPid } | Select-Object -First 1
if ($null -ne $root) {
  [void]$ids.Add($rootPid)
  do {
    $added = $false
    foreach ($process in $all) {
      $pidValue = [int]$process.ProcessId
      $parentPidValue = [int]$process.ParentProcessId
      if (-not $ids.Contains($pidValue) -and $ids.Contains($parentPidValue)) {
        [void]$ids.Add($pidValue)
        $added = $true
      }
    }
  } while ($added)
}
# Pin selected identities before slow endpoint queries; retain exited generations without allowing PID reuse.
$heldProcesses = New-Object 'System.Collections.Generic.List[System.Diagnostics.Process]'
try {
  $selectedProcesses = @()
  if ($ids.Count -gt 0 -or $observedPids.Count -gt 0) {
    $selectedProcesses = @($all | Where-Object { $ids.Contains([int]$_.ProcessId) -or $observedIdSet.Contains([uint32]$_.ProcessId) } | Sort-Object ProcessId | ForEach-Object {
      $held = [Diagnostics.Process]::GetProcessById([int]$_.ProcessId)
      [void]$heldProcesses.Add($held)
      if ($held.Handle -eq [IntPtr]::Zero -or $held.HasExited) { throw 'Native process inventory handle unavailable' }
      [pscustomobject]@{
        processId = [int]$_.ProcessId
        parentProcessId = [int]$_.ParentProcessId
        name = [string]$_.Name
        creationTimeUtc = Get-ExactProcessBirth $_
      }
    })
  }
  $processes = @($selectedProcesses | Where-Object { $ids.Contains([int]$_.processId) })
  $observations = @(foreach ($observedPid in $observedPids) {
    $observedProcess = $null
    $observedMatches = @($selectedProcesses | Where-Object { $_.processId -eq $observedPid })
    if ($observedMatches.Count -gt 1) { throw 'observed generation has duplicate selected PID rows' }
    if ($observedMatches.Count -eq 1) { $observedProcess = $observedMatches[0] }
    [pscustomobject]@{
      processId = $observedPid
      present = $allProcessIds.Contains([uint32]$observedPid)
      process = $observedProcess
    }
  })
  $tcp = @()
  if ($includeNetwork -and $ids.Count -gt 0) {
    $tcp = @(Get-NetTCPConnection -ErrorAction SilentlyContinue | Where-Object { $ids.Contains([int]$_.OwningProcess) } | ForEach-Object {
      [pscustomobject]@{
        localAddress = $_.LocalAddress
        localPort = $_.LocalPort
        remoteAddress = $_.RemoteAddress
        remotePort = $_.RemotePort
        state = $_.State.ToString()
        owningProcess = $_.OwningProcess
      }
    })
  }
  $udp = @()
  if ($includeNetwork -and $ids.Count -gt 0) {
    $udp = @(Get-NetUDPEndpoint -ErrorAction SilentlyContinue | Where-Object { $ids.Contains([int]$_.OwningProcess) } | ForEach-Object {
      [pscustomobject]@{
        localAddress = $_.LocalAddress
        localPort = $_.LocalPort
        owningProcess = $_.OwningProcess
      }
    })
  }
  [pscustomobject]@{
    processIds = @($ids | Sort-Object)
    processes = $processes
    tcpConnections = $tcp
    udpEndpoints = $udp
    observedGenerationInventory = [pscustomobject]@{
      schemaVersion = 'devhub-zero-egress-observed-generations-v1'
      complete = $true
      processCount = $all.Count
      uniqueProcessIdCount = $allProcessIds.Count
      requestedProcessIds = $observedPids
      observations = $observations
    }
  } | ConvertTo-Json -Depth 6 -Compress
} finally {
  foreach ($held in $heldProcesses) { $held.Dispose() }
}
`, 20_000)

  const queryCompletedAt = new Date().toISOString()
  const sample = {
    error: null,
    nonLoopbackEndpoints: [],
    nonLoopbackEndpointCount: 0,
    processIds: [],
    processes: [],
    observedGenerationInventory: null,
    rootPid,
    tcpConnections: [],
    ts: queryCompletedAt,
    query: {
      startedAt: queryStartedAt,
      completedAt: queryCompletedAt,
      durationMs: Math.max(0, performance.now() - queryStartedAtMs),
      nativeSucceeded: probe.ok,
      nativeExitCode: Number.isInteger(probe.status) ? probe.status : null
    },
    udpEndpoints: []
  }

  if (!probe.ok || probe.stdout.trim().length === 0) {
    sample.error = probe.stderr || probe.stdout || 'process network sampling failed'
    return sample
  }

  try {
    const parsed = JSON.parse(probe.stdout)
    const tcpConnections = Array.isArray(parsed.tcpConnections)
      ? parsed.tcpConnections
      : parsed.tcpConnections
        ? [parsed.tcpConnections]
        : []
    const udpEndpoints = Array.isArray(parsed.udpEndpoints)
      ? parsed.udpEndpoints
      : parsed.udpEndpoints
        ? [parsed.udpEndpoints]
        : []
    // Do not silently drop malformed IDs: the complete inventory is a proof boundary.
    sample.processIds = Array.isArray(parsed.processIds) ? parsed.processIds : []
    sample.processes = Array.isArray(parsed.processes)
      ? parsed.processes
      : parsed.processes
        ? [parsed.processes]
        : []
    sample.tcpConnections = tcpConnections
    sample.udpEndpoints = udpEndpoints
    sample.observedGenerationInventory = parsed.observedGenerationInventory
    sample.nonLoopbackEndpoints = tcpConnections.filter(connection => {
      const state = String(connection.state ?? '').toLowerCase()
      return state !== 'listen' && !isLoopbackOrUnspecifiedAddress(connection.remoteAddress)
    })
    sample.nonLoopbackEndpointCount = sample.nonLoopbackEndpoints.length
    if (!Array.isArray(parsed.processIds) || !Array.isArray(parsed.processes) ||
        !Array.isArray(parsed.tcpConnections) || !Array.isArray(parsed.udpEndpoints)) {
      sample.error = 'process inventory output schema is invalid'
    } else {
      const inventory = validateProcessTreeInventory(sample, rootPid)
      if (!inventory.valid) sample.error = inventory.reason
      else {
        const generations = validateObservedGenerationInventory(sample, observedProcessIds)
        if (!generations.valid) sample.error = generations.reason
      }
    }
    return sample
  } catch (error) {
    sample.error = error instanceof Error ? error.message : String(error)
    return sample
  }
}

function summarizeProcessNetworkSamples(samples) {
  const nonLoopbackEndpoints = []
  const processIds = new Set()
  const errors = []
  for (const sample of samples) {
    for (const pid of sample.processIds ?? []) processIds.add(pid)
    for (const endpoint of sample.nonLoopbackEndpoints ?? []) {
      nonLoopbackEndpoints.push({ ...endpoint, observedAt: sample.ts })
    }
    if (sample.error) errors.push({ ts: sample.ts, error: sample.error })
  }
  return {
    errors,
    nonLoopbackEndpointCount: nonLoopbackEndpoints.length,
    nonLoopbackEndpoints,
    processIds: Array.from(processIds).sort((left, right) => left - right),
    sampleCount: samples.length
  }
}

async function waitAndSampleTargetNetwork(target, options, priorSamples = [], watcher = null) {
  const samples = []
  // The selected native60s route must not end early on a wall-clock adjustment.
  // Leave the legacy route's clock unchanged.
  const now = options.nativeG5 === true ? () => performance.now() : () => Date.now()
  const collectSample = () => {
    const observedSamples = [...priorSamples, ...samples]
    const observedProcessIds = normalizedProcessIds([
      ...observedSamples.flatMap(sample => sample.processIds ?? []),
      ...readObservedProcessStartIds(watcher, target.child.pid, observedSamples, true)
    ]).filter(pid => pid !== target.child.pid)
    samples.push(collectTargetProcessNetworkSample(target.child.pid, { observedProcessIds }))
  }
  const endAt = now() + options.durationSeconds * 1000
  while (now() < endAt && !targetExitedOrFailed(target)) {
    collectSample()
    if (targetExitedOrFailed(target)) break
    const remainingMs = endAt - now()
    if (remainingMs <= 0) break
    await delay(Math.min(options.processSampleIntervalMs, remainingMs))
  }
  await delay(0)
  if (!targetExitedOrFailed(target)) {
    collectSample()
  }
  return samples
}

function normalizedProcessIds(values) {
  return Array.from(
    new Set(
      (Array.isArray(values) ? values : [])
        .map(value => Number(value))
        .filter(value => Number.isInteger(value) && value > 0)
    )
  ).sort((left, right) => left - right)
}

function sameProcessIds(left, right) {
  const normalizedLeft = normalizedProcessIds(left)
  const normalizedRight = normalizedProcessIds(right)
  return normalizedLeft.length === normalizedRight.length &&
    normalizedLeft.every((value, index) => value === normalizedRight[index])
}

function validInventoryUtc(value, fractionalDigits) {
  return typeof value === 'string' &&
    new RegExp(`^\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\d\\.\\d{${fractionalDigits}}Z$`, 'u').test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 23) === value.slice(0, 23)
}

function validateProcessTreeInventory(sample, rootPid, expectedRootIdentity = null) {
  const invalid = reason => ({ valid: false, reason, rootIdentity: null })
  const validPid = pid => Number.isInteger(pid) && pid > 0 && pid <= 0xffffffff
  if (!validPid(rootPid) || sample?.rootPid !== rootPid || sample?.error !== null ||
      !validInventoryUtc(sample?.ts, 3) || !Array.isArray(sample?.processIds) ||
      !Array.isArray(sample?.processes) || sample.processIds.length === 0 ||
      !sample.processIds.every(validPid) || new Set(sample.processIds).size !== sample.processIds.length ||
      sample.processes.length !== sample.processIds.length) {
    return invalid('process inventory is unavailable or malformed')
  }
  const query = sample.query
  if (!validInventoryUtc(query?.startedAt, 3) || !validInventoryUtc(query?.completedAt, 3) ||
      query.nativeSucceeded !== true || query.nativeExitCode !== 0 ||
      !Number.isFinite(query.durationMs) || query.durationMs < 0 ||
      Date.parse(query.startedAt) > Date.parse(query.completedAt) ||
      Date.parse(query.completedAt) > Date.parse(sample.ts)) {
    return invalid('process inventory query completion is unverified')
  }
  const byPid = new Map()
  for (const row of sample.processes) {
    if (!row || !validPid(row.processId) || !sample.processIds.includes(row.processId) ||
        byPid.has(row.processId) || !Number.isInteger(row.parentProcessId) ||
        row.parentProcessId < 0 || row.parentProcessId > 0xffffffff || row.parentProcessId === row.processId ||
        typeof row.name !== 'string' || row.name.trim().length === 0 ||
        !validInventoryUtc(row.creationTimeUtc, 7) ||
        Date.parse(row.creationTimeUtc) > Date.parse(query.completedAt)) {
      return invalid('process inventory identities are incomplete or malformed')
    }
    byPid.set(row.processId, row)
  }
  const root = byPid.get(rootPid)
  if (!root) return invalid('owned root is absent from the process inventory')
  if (expectedRootIdentity && (expectedRootIdentity.processId !== rootPid ||
      expectedRootIdentity.creationTimeUtc !== root.creationTimeUtc ||
      expectedRootIdentity.parentProcessId !== root.parentProcessId || expectedRootIdentity.name !== root.name)) {
    return invalid('owned root generation does not match the retained readiness identity')
  }
  // Every non-root row must reach this exact root through an acyclic, birth-ordered inventory.
  for (const row of sample.processes) {
    let current = row
    const visited = new Set()
    while (current.processId !== rootPid) {
      if (visited.has(current.processId)) return invalid('process inventory parent lineage is cyclic')
      visited.add(current.processId)
      const parent = byPid.get(current.parentProcessId)
      if (!parent || parent.creationTimeUtc > current.creationTimeUtc) {
        return invalid('process inventory parent generation is unverified')
      }
      current = parent
    }
  }
  return { valid: true, reason: null, rootIdentity: {
    processId: root.processId, parentProcessId: root.parentProcessId, name: root.name, creationTimeUtc: root.creationTimeUtc
  } }
}

function validateObservedGenerationInventory(sample, expectedProcessIds = null) {
  const invalid = reason => ({ valid: false, reason, byPid: new Map() })
  if (!validateProcessTreeInventory(sample, sample?.rootPid).valid) {
    return invalid('observed generation query completion is unverified')
  }
  const proof = sample.observedGenerationInventory
  const validPid = pid => Number.isInteger(pid) && pid > 0 && pid <= 0xffffffff && pid !== sample.rootPid
  if (!proof || proof.schemaVersion !== 'devhub-zero-egress-observed-generations-v1' || proof.complete !== true ||
      !Number.isInteger(proof.processCount) || proof.processCount <= 0 || proof.processCount > 0x100000000 ||
      proof.uniqueProcessIdCount !== proof.processCount || !Array.isArray(proof.requestedProcessIds) ||
      !proof.requestedProcessIds.every(validPid) || new Set(proof.requestedProcessIds).size !== proof.requestedProcessIds.length ||
      !Array.isArray(proof.observations) || proof.observations.length !== proof.requestedProcessIds.length ||
      expectedProcessIds !== null && (!Array.isArray(expectedProcessIds) || !expectedProcessIds.every(validPid) ||
        new Set(expectedProcessIds).size !== expectedProcessIds.length || expectedProcessIds.length !== proof.requestedProcessIds.length ||
        !expectedProcessIds.every(pid => proof.requestedProcessIds.includes(pid)))) {
    return invalid('observed generation full-query projection is incomplete or malformed')
  }
  const byPid = new Map()
  const completedBound = sample.query.completedAt.replace('Z', '0000Z')
  for (const observation of proof.observations) {
    if (!observation || !proof.requestedProcessIds.includes(observation.processId) || byPid.has(observation.processId) ||
        typeof observation.present !== 'boolean') return invalid('observed generation membership is unverified')
    const row = observation.process
    const targetRow = sample.processes.find(processRow => processRow.processId === observation.processId)
    if (observation.present) {
      if (!row || row.processId !== observation.processId || !Number.isInteger(row.parentProcessId) ||
          row.parentProcessId < 0 || row.parentProcessId > 0xffffffff || row.parentProcessId === row.processId ||
          typeof row.name !== 'string' || row.name.trim().length === 0 || !validInventoryUtc(row.creationTimeUtc, 7) ||
          row.creationTimeUtc > completedBound || targetRow && (row.creationTimeUtc !== targetRow.creationTimeUtc ||
            row.parentProcessId !== targetRow.parentProcessId || row.name !== targetRow.name) ||
          !targetRow && sample.processIds.includes(row.parentProcessId)) {
        return invalid('observed generation matching PID identity is unavailable or inconsistent')
      }
    } else if (row !== null || targetRow) return invalid('observed generation absence contradicts the same-query inventory')
    byPid.set(observation.processId, observation)
  }
  if (proof.processCount < new Set([...sample.processIds, ...proof.observations.filter(row => row.present).map(row => row.processId)]).size) {
    return invalid('observed generation global PID coverage is incomplete')
  }
  return { valid: true, reason: null, byPid }
}

function readObservedProcessStartIds(watcher, rootPid, samples, requireValidLifecycleRows = false) {
  if (!watcher) return []
  const possible = new Set([rootPid, ...samples.flatMap(sample => sample.processIds ?? [])])
  if (requireValidLifecycleRows && (!watcher.eventsPath || !existsSync(watcher.eventsPath))) {
    throw new Error('observed process watcher log is unavailable')
  }
  const events = readJsonLines(watcher.eventsPath)
  if (requireValidLifecycleRows && !validateWatcherLifecycleEvents(events)) {
    throw new Error('observed process watcher log is malformed')
  }
  const starts = events.filter(event => event && event.eventKind === 'start'
    && Number.isInteger(event.processId) && event.processId > 0 && event.processId <= 0xffffffff
    && Number.isInteger(event.parentProcessId) && event.parentProcessId >= 0 && event.parentProcessId <= 0xffffffff)
  let added
  do {
    added = false
    for (const event of starts) {
      if (possible.has(event.parentProcessId) && !possible.has(event.processId)) {
        possible.add(event.processId)
        added = true
      }
    }
  } while (added)
  return [...possible].filter(pid => pid !== rootPid)
}

async function waitForStableTargetProcessTree(target, expectedRootIdentity = null, priorSamples = [], watcher = null) {
  const samples = []
  const deadline = Date.now() + PROCESS_TREE_STABILITY_TIMEOUT_MS
  let consecutiveStableSamples = 0
  let rootIdentity = expectedRootIdentity
  let failureReason = 'owned target exited or readiness budget expired'
  if (!Array.isArray(priorSamples)) throw new Error('prior process observations must be an array')
  const priorInventoriesValid = priorSamples.every(sample =>
    validateProcessTreeInventory(sample, target?.child.pid, rootIdentity).valid && validateObservedGenerationInventory(sample).valid)
  if (!priorInventoriesValid) failureReason = 'prior process observations are incomplete or malformed'
  if (priorInventoriesValid && !ownedChildren.has(target?.child)) await ownedChildSpawns.get(target?.child)

  while (priorInventoriesValid && Date.now() < deadline && ownedChildren.has(target?.child) && !targetExitedOrFailed(target)) {
    const observedProcessIds = normalizedProcessIds([
      ...[...priorSamples, ...samples].flatMap(sample => sample.processIds ?? []),
      ...readObservedProcessStartIds(watcher, target.child.pid, [...priorSamples, ...samples])
    ]).filter(pid => pid !== target.child.pid)
    const sample = collectTargetProcessNetworkSample(target.child.pid, { observedProcessIds })
    samples.push(sample)
    // Let retained-handle exit callbacks settle after the synchronous getter, before claiming readiness.
    await delay(0)
    if (targetExitedOrFailed(target)) break
    const inventory = validateProcessTreeInventory(sample, target.child.pid, rootIdentity)
    const generations = validateObservedGenerationInventory(sample, observedProcessIds)
    if (!inventory.valid || !generations.valid) {
      failureReason = inventory.valid ? generations.reason : inventory.reason
      if (sample.error === null) sample.error = failureReason
      break
    }
    rootIdentity ??= inventory.rootIdentity
    consecutiveStableSamples += 1
    if (consecutiveStableSamples >= PROCESS_TREE_STABILITY_SAMPLE_COUNT) {
      return {
        passed: true,
        samples,
        stableProcessIds: normalizedProcessIds(sample.processIds),
        finalSample: sample,
        rootIdentity,
        readinessInvariant: 'same-retained-owned-root-generation-and-complete-valid-inventories'
      }
    }
    await delay(PROCESS_TREE_STABILITY_INTERVAL_MS)
  }

  return {
    passed: false,
    samples,
    stableProcessIds: [],
    finalSample: samples.at(-1) ?? null,
    rootIdentity,
    failureReason,
    readinessInvariant: 'same-retained-owned-root-generation-and-complete-valid-inventories'
  }
}

function retainProcessTreeStabilityEvidence(stability, targetIdentitySamples, outputDir, safeStamp, phase) {
  // Every sampled generation remains cleanup evidence, including a failed stability attempt.
  // A failure cannot discard observed descendants by throwing before the baseline assignment.
  targetIdentitySamples.push(...stability.samples)
  const diagnosticPath = join(outputDir, `process-stability-${safeStamp}-${phase}.json`)
  const sampleSummaries = stability.samples.map(sample => {
    const identities = (sample.processes ?? []).map(row => ({
      processId: row.processId,
      parentProcessId: row.parentProcessId,
      creationTimeUtc: row.creationTimeUtc
    })).sort((left, right) => left.processId - right.processId)
    return {
      ts: sample.ts,
      query: sample.query ?? null,
      valid: sample.error === null && sample.processIds.includes(sample.rootPid) && sample.processIds.length > 0,
      error: sample.error,
      processIdCount: sample.processIds.length,
      identityCount: identities.length,
      identitiesComplete: identities.length > 0 && identities.every(row => Number.isInteger(row.processId) && row.processId > 0 &&
        Number.isInteger(row.parentProcessId) && typeof row.creationTimeUtc === 'string' && Number.isFinite(Date.parse(row.creationTimeUtc))),
      identitiesSha256: createHash('sha256').update(JSON.stringify(identities)).digest('hex')
    }
  })
  let written = false
  try {
    // Full target-only samples/endpoints remain in the private capture leaf, never console output.
    writeFileSync(diagnosticPath, `${JSON.stringify({
      schemaVersion: 'devhub-zero-egress-process-stability-diagnostic-v1',
      generatedAt: new Date().toISOString(),
      phase,
      requiredConsecutiveSamples: PROCESS_TREE_STABILITY_SAMPLE_COUNT,
      timeoutMs: PROCESS_TREE_STABILITY_TIMEOUT_MS,
      intervalMs: PROCESS_TREE_STABILITY_INTERVAL_MS,
      sampleSummaries,
      ...stability
    }, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' })
    written = true
  } catch (error) {
    // Preserve the original capture error and retained identities even when diagnostics cannot be written.
    recordProgress('process-stability-diagnostic-write-failed', { stage: phase, errorCode: error.code ?? null })
  }
  return { stage: phase, passed: stability.passed, sampleCount: stability.samples.length,
    errorSampleCount: stability.samples.filter(sample => sample.error !== null).length, diagnosticPath, written }
}

function powershellLiteral(value) {
  return `'${String(value).replace(/'/g, "''")}'`
}

function sha256File(filePath) {
  const hash = createHash('sha256')
  const fileDescriptor = openSync(filePath, 'r')
  const buffer = Buffer.allocUnsafe(1024 * 1024)
  try {
    let bytesRead
    do {
      bytesRead = readSync(fileDescriptor, buffer, 0, buffer.length, null)
      if (bytesRead > 0) hash.update(buffer.subarray(0, bytesRead))
    } while (bytesRead > 0)
  } finally {
    closeSync(fileDescriptor)
  }
  return hash.digest('hex')
}

function parseWfpAuditPolicySetting(rawBackup) {
  const text = Buffer.isBuffer(rawBackup)
    ? rawBackup.toString('latin1')
    : Buffer.from(String(rawBackup), 'latin1').toString('latin1')
  const row = text
    .split(/\r?\n/u)
    .find(line => line.toLowerCase().includes(WFP_AUDIT_SUBCATEGORY_GUID.toLowerCase()))
  if (!row) {
    throw new Error(`auditpol backup does not contain ${WFP_AUDIT_SUBCATEGORY_GUID}`)
  }
  const match = row.match(/,([0-3])\s*$/u)
  if (!match) {
    throw new Error(`auditpol backup contains an invalid setting for ${WFP_AUDIT_SUBCATEGORY_GUID}`)
  }
  return Number(match[1])
}

function wfpAuditPolicyArgs(setting) {
  if (!Number.isInteger(setting) || setting < 0 || setting > 3) {
    throw new Error(`invalid WFP audit policy setting: ${setting}`)
  }
  return [
    `/subcategory:${WFP_AUDIT_SUBCATEGORY_GUID}`,
    `/success:${(setting & 1) === 1 ? 'enable' : 'disable'}`,
    `/failure:${(setting & 2) === 2 ? 'enable' : 'disable'}`
  ]
}

function queryWfpAuditPolicy(outputDir, safeStamp, label) {
  const backupPath = join(outputDir, `wfp-audit-policy-${safeStamp}-${label}.csv`)
  rmSync(backupPath, { force: true })
  const backup = run('auditpol.exe', ['/backup', `/file:${backupPath}`], 30_000)
  if (!backup.ok || !existsSync(backupPath)) {
    throw new Error(`auditpol backup failed: ${backup.stderr || backup.stdout}`)
  }
  const sizeBytes = statSync(backupPath).size
  if (sizeBytes <= 0) throw new Error('auditpol backup is empty')
  return {
    setting: parseWfpAuditPolicySetting(readFileSync(backupPath)),
    artifactPath: backupPath,
    artifactSizeBytes: sizeBytes,
    artifactSha256: sha256File(backupPath)
  }
}

function applyWfpAuditPolicySetting(setting) {
  const result = run('auditpol.exe', ['/set', ...wfpAuditPolicyArgs(setting)], 30_000)
  if (!result.ok) {
    throw new Error(`auditpol set failed: ${result.stderr || result.stdout}`)
  }
}

function processIdIsAlive(processId) {
  if (!Number.isInteger(processId) || processId <= 0) return false
  try {
    process.kill(processId, 0)
    return true
  } catch (error) {
    return error && typeof error === 'object' && error.code === 'EPERM'
  }
}

function readWfpAuditPendingState() {
  if (!existsSync(WFP_AUDIT_PENDING_STATE_PATH)) return null
  let parsed
  try {
    parsed = JSON.parse(readFileSync(WFP_AUDIT_PENDING_STATE_PATH, 'utf8'))
  } catch (error) {
    throw new Error(`WFP audit pending marker is unreadable: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (parsed?.schemaVersion !== 'devhub-wfp-audit-policy-pending-v1' ||
      !Number.isInteger(parsed?.ownerProcessId) ||
      parsed.ownerProcessId <= 0 ||
      !Number.isInteger(parsed?.originalSetting) ||
      parsed.originalSetting < 0 ||
      parsed.originalSetting > 3 ||
      parsed?.enabledSetting !== 3) {
    throw new Error('WFP audit pending marker has an invalid schema or setting')
  }
  return parsed
}

function writeWfpAuditPendingState(state) {
  const fileDescriptor = openSync(WFP_AUDIT_PENDING_STATE_PATH, 'wx')
  try {
    writeFileSync(fileDescriptor, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
  } finally {
    closeSync(fileDescriptor)
  }
}

function recoverStaleWfpAuditPolicy(outputDir, safeStamp) {
  const pending = readWfpAuditPendingState()
  if (!pending) return null
  if (processIdIsAlive(pending.ownerProcessId)) {
    throw new Error(`WFP audit policy is owned by active capture process ${pending.ownerProcessId}`)
  }

  const beforeRecovery = queryWfpAuditPolicy(outputDir, safeStamp, 'stale-recovery-before')
  let recoveryApplied = false
  if (beforeRecovery.setting === pending.enabledSetting) {
    applyWfpAuditPolicySetting(pending.originalSetting)
    recoveryApplied = true
  } else if (beforeRecovery.setting !== pending.originalSetting) {
    rmSync(WFP_AUDIT_PENDING_STATE_PATH, { force: true })
    throw new Error(
      `WFP audit policy changed concurrently after stale owner ${pending.ownerProcessId}; refusing to overwrite setting ${beforeRecovery.setting}`
    )
  }

  const afterRecovery = queryWfpAuditPolicy(outputDir, safeStamp, 'stale-recovery-after')
  if (afterRecovery.setting !== pending.originalSetting) {
    throw new Error(`WFP audit policy stale recovery failed: expected ${pending.originalSetting}, received ${afterRecovery.setting}`)
  }
  rmSync(WFP_AUDIT_PENDING_STATE_PATH, { force: true })
  return {
    staleOwnerProcessId: pending.ownerProcessId,
    originalSetting: pending.originalSetting,
    enabledSetting: pending.enabledSetting,
    recoveryApplied,
    beforeRecovery,
    afterRecovery,
    pendingMarkerRemoved: !existsSync(WFP_AUDIT_PENDING_STATE_PATH)
  }
}

function restoreWfpConnectionAudit(state, outputDir, safeStamp, label = 'restored') {
  if (state.restoreVerified === true) return state
  const beforeRestore = queryWfpAuditPolicy(outputDir, safeStamp, `${label}-before`)
  let restoreApplied = false
  if (beforeRestore.setting === state.enabledSetting) {
    applyWfpAuditPolicySetting(state.originalSetting)
    restoreApplied = true
  } else if (beforeRestore.setting !== state.originalSetting) {
    rmSync(WFP_AUDIT_PENDING_STATE_PATH, { force: true })
    state.concurrentPolicyChangeDetected = true
    state.pendingMarkerRemoved = !existsSync(WFP_AUDIT_PENDING_STATE_PATH)
    throw new Error(
      `WFP audit policy changed concurrently during capture; refusing to overwrite setting ${beforeRestore.setting}`
    )
  }

  const restoredSnapshot = queryWfpAuditPolicy(outputDir, safeStamp, `${label}-verified`)
  state.beforeRestoreSnapshot = beforeRestore
  state.restoreApplied = restoreApplied
  state.restoredSnapshot = restoredSnapshot
  state.restoreVerified = restoredSnapshot.setting === state.originalSetting
  if (!state.restoreVerified) {
    throw new Error(`WFP audit policy restore failed: expected ${state.originalSetting}, received ${restoredSnapshot.setting}`)
  }
  rmSync(WFP_AUDIT_PENDING_STATE_PATH, { force: true })
  state.pendingMarkerRemoved = !existsSync(WFP_AUDIT_PENDING_STATE_PATH)
  if (!state.pendingMarkerRemoved) throw new Error('WFP audit policy pending marker was not removed after restore')
  return state
}

function enableWfpConnectionAudit(outputDir, safeStamp) {
  const staleRecovery = recoverStaleWfpAuditPolicy(outputDir, safeStamp)
  const originalSnapshot = queryWfpAuditPolicy(outputDir, safeStamp, 'original')
  const pendingState = {
    schemaVersion: 'devhub-wfp-audit-policy-pending-v1',
    ownerProcessId: process.pid,
    createdAt: new Date().toISOString(),
    originalSetting: originalSnapshot.setting,
    enabledSetting: 3
  }
  writeWfpAuditPendingState(pendingState)
  const state = {
    schemaVersion: 'devhub-wfp-audit-policy-lifecycle-v1',
    subcategoryGuid: WFP_AUDIT_SUBCATEGORY_GUID,
    ownerProcessId: process.pid,
    originalSetting: originalSnapshot.setting,
    enabledSetting: 3,
    originalSnapshot,
    enabledSnapshot: null,
    enableVerified: false,
    beforeRestoreSnapshot: null,
    restoredSnapshot: null,
    restoreApplied: false,
    restoreVerified: false,
    concurrentPolicyChangeDetected: false,
    pendingMarkerRemoved: false,
    staleRecovery
  }
  try {
    applyWfpAuditPolicySetting(state.enabledSetting)
    state.enabledSnapshot = queryWfpAuditPolicy(outputDir, safeStamp, 'enabled')
    state.enableVerified = state.enabledSnapshot.setting === state.enabledSetting
    if (!state.enableVerified) {
      throw new Error(`WFP audit policy enable failed: expected 3, received ${state.enabledSnapshot.setting}`)
    }
    return state
  } catch (error) {
    try {
      restoreWfpConnectionAudit(state, outputDir, safeStamp, 'enable-failure-restored')
    } catch (restoreError) {
      throw new Error(
        `${error instanceof Error ? error.message : String(error)}; restore also failed: ${restoreError instanceof Error ? restoreError.message : String(restoreError)}`
      )
    }
    throw error
  }
}

function traceArtifactPaths(outputDir, safeStamp, label) {
  const prefix = `tcpip-etw-${safeStamp}-${label}`
  return {
    etlPath: join(outputDir, `${prefix}.etl`),
    summaryPath: join(outputDir, `${prefix}-summary.xml`),
    eventsPath: join(outputDir, `${prefix}-events.json`),
    startLogPath: join(outputDir, `${prefix}-start.log`),
    statusLogPath: join(outputDir, `${prefix}-status.log`),
    stopLogPath: join(outputDir, `${prefix}-stop.log`),
    exportLogPath: join(outputDir, `${prefix}-export.log`)
  }
}

function tcpIpTraceSessionName(safeStamp, label) {
  return `${NETSH_TRACE_SESSION_PREFIX}-${safeStamp}-${label}`
    .replace(/[^a-zA-Z0-9_-]/gu, '-')
    .slice(0, 120)
}

function tcpIpTraceStartArguments(etlPath, sessionName) {
  return [
    'trace',
    'start',
    `sessionname=${sessionName}`,
    'capture=no',
    'report=disabled',
    'persistent=no',
    'correlation=disabled',
    `maxsize=${TCPIP_ETW_MAX_SIZE_MEGABYTES}`,
    'filemode=circular',
    'overwrite=yes',
    `tracefile=${etlPath}`,
    `provider=${TCPIP_ETW_PROVIDER}`,
    'providerFilter=Yes',
    `IPv4.Address=${TCPIP_NON_LOOPBACK_IPV4_FILTER}`,
    `IPv6.Address=${TCPIP_NON_LOOPBACK_IPV6_FILTER}`,
    `keywords=${TCPIP_ETW_KEYWORDS.join(',')}`,
    `level=${TCPIP_ETW_LEVEL}`
  ]
}

function exportTcpIpEtwEvents(paths, attribution) {
  const normalizedIds = normalizedProcessIds(attribution?.processIds)
  if (normalizedIds.length === 0) {
    throw new Error('post-export TCP/IP ETW attribution requires at least one positive process id')
  }
  const attributionIntervals = Array.isArray(attribution?.intervals) ? attribution.intervals : []
  if (attributionIntervals.length === 0) {
    throw new Error('post-export TCP/IP ETW attribution requires at least one temporal interval')
  }
  const intervalsBase64 = Buffer.from(JSON.stringify(attributionIntervals), 'utf8').toString('base64')
  const tracerpt = run(
    'tracerpt.exe',
    [paths.etlPath, '-summary', paths.summaryPath, '-o', 'NUL', '-of', 'CSV', '-y'],
    600_000
  )
  writeFileSync(
    paths.exportLogPath,
    `${tracerpt.stdout}${tracerpt.stderr}`,
    'utf8'
  )
  if (!tracerpt.ok) {
    throw new Error(`tracerpt failed: ${tracerpt.stderr || tracerpt.stdout}`)
  }

  const eventProbe = powershellScriptFile(`
$ErrorActionPreference = 'Stop'
$targetPids = @(${normalizedIds.join(',')})
$decodedAttributionIntervals = [Text.Encoding]::UTF8.GetString(
  [Convert]::FromBase64String(${powershellLiteral(intervalsBase64)})
) | ConvertFrom-Json
$attributionIntervals = @()
foreach ($decodedInterval in $decodedAttributionIntervals) {
  $attributionIntervals += $decodedInterval
}
$intervalsByPid = @{}
foreach ($interval in $attributionIntervals) {
  $key = [string][int]$interval.processId
  if (-not $intervalsByPid.ContainsKey($key)) {
    $intervalsByPid[$key] = [Collections.Generic.List[object]]::new()
  }
  $intervalsByPid[$key].Add($interval) | Out-Null
}
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics.Eventing.Reader;

public sealed class DevHubEtwRecordSnapshot
{
    public int Id { get; set; }
    public int? Version { get; set; }
    public DateTime? TimeCreated { get; set; }
    public string ProviderName { get; set; }
    public int ProcessId { get; set; }
    public string Xml { get; set; }
    public string Message { get; set; }
}

public sealed class DevHubEtwReadResult
{
    public long ScannedEventCount { get; set; }
    public long ProviderEventCount { get; set; }
    public List<DevHubEtwRecordSnapshot> Records { get; private set; }

    public DevHubEtwReadResult()
    {
        Records = new List<DevHubEtwRecordSnapshot>();
    }
}

public static class DevHubEtwReader
{
    public static DevHubEtwReadResult Read(string path, int[] targetProcessIds, string providerName)
    {
        var result = new DevHubEtwReadResult();
        var targetIds = new HashSet<int>(targetProcessIds);
        var query = new EventLogQuery(path, PathType.FilePath);
        query.ReverseDirection = false;
        query.TolerateQueryErrors = false;

        using (var reader = new EventLogReader(query))
        {
            EventRecord record;
            while ((record = reader.ReadEvent()) != null)
            {
                using (record)
                {
                    result.ScannedEventCount += 1;
                    if (!String.Equals(record.ProviderName, providerName, StringComparison.OrdinalIgnoreCase))
                    {
                        continue;
                    }
                    result.ProviderEventCount += 1;
                    if (!record.ProcessId.HasValue || !targetIds.Contains(record.ProcessId.Value))
                    {
                        continue;
                    }

                    string message = null;
                    try
                    {
                        message = record.FormatDescription();
                    }
                    catch
                    {
                        message = null;
                    }

                    result.Records.Add(new DevHubEtwRecordSnapshot
                    {
                        Id = record.Id,
                        Version = record.Version.HasValue ? (int?)record.Version.Value : null,
                        TimeCreated = record.TimeCreated,
                        ProviderName = record.ProviderName,
                        ProcessId = record.ProcessId.Value,
                        Xml = record.ToXml(),
                        Message = message
                    });
                }
            }
        }
        return result;
    }
}
'@

function Add-NormalizedIpAddress {
  param(
    [object]$Value,
    [Collections.Generic.HashSet[string]]$Target
  )
  if ($null -eq $Value) { return }
  $candidate = ([string]$Value).Trim().Trim('[', ']')
  if ([string]::IsNullOrWhiteSpace($candidate)) { return }
  $parsedAddress = $null
  if ([Net.IPAddress]::TryParse($candidate, [ref]$parsedAddress)) {
    if ($parsedAddress.IsIPv4MappedToIPv6) {
      $parsedAddress = $parsedAddress.MapToIPv4()
    }
    [void]$Target.Add($parsedAddress.ToString())
  }
}

function Add-PayloadDestinationAddress {
  param(
    [string]$Name,
    [object]$Value,
    [Collections.Generic.HashSet[string]]$Target
  )
  if ($Name -notmatch '(?i)(dest(?:ination)?|remote).*(address|ipv4|ipv6)') { return }
  $text = ([string]$Value).Trim()

  if ($Name -match '(?i)ipv4') {
    [uint32]$numericAddress = 0
    $parsedNumeric = [uint32]::TryParse($text, [ref]$numericAddress)
    if (-not $parsedNumeric -and $text -match '^0x[0-9a-fA-F]{1,8}$') {
      $numericAddress = [Convert]::ToUInt32($text.Substring(2), 16)
      $parsedNumeric = $true
    }
    if ($parsedNumeric) {
      $bytes = [BitConverter]::GetBytes($numericAddress)
      Add-NormalizedIpAddress -Value ([Net.IPAddress]::new($bytes).ToString()) -Target $Target
      return
    }
  }

  if ($Name -match '(?i)ipv6' -and $text -match '^[0-9a-fA-F]{32}$') {
    [byte[]]$bytes = 0..15 | ForEach-Object {
      [Convert]::ToByte($text.Substring($_ * 2, 2), 16)
    }
    Add-NormalizedIpAddress -Value ([Net.IPAddress]::new($bytes).ToString()) -Target $Target
    return
  }
  Add-NormalizedIpAddress -Value $text -Target $Target
}

$readResult = [DevHubEtwReader]::Read(
  ${powershellLiteral(paths.etlPath)},
  [int[]]$targetPids,
  ${powershellLiteral(TCPIP_ETW_PROVIDER)}
)
$events = @($readResult.Records)
$rows = [Collections.Generic.List[object]]::new()
$pidMatchedEventCount = $events.Count
$temporalExcludedEventCount = 0
$nonLoopbackEventCount = 0
$loopbackOrUnspecifiedEventCount = 0
$unclassifiedEventCount = 0
$addressBearingEventCount = 0
$addressPattern = '(?i)(?:remote|dest(?:ination)?)(?:\\s+ipv[46])?\\s+address\\s*[:=]\\s*(?:\\[(?<ipv6>[0-9a-f:.%]+)\\]|(?<ipv4>\\d{1,3}(?:\\.\\d{1,3}){3}))'
foreach ($event in $events) {
  $eventTimeUtc = if ($null -eq $event.TimeCreated) {
    $null
  } else {
    ([DateTime]$event.TimeCreated).ToUniversalTime()
  }
  $matchedInterval = $null
  if ($null -ne $eventTimeUtc) {
    foreach ($interval in @($intervalsByPid[[string][int]$event.ProcessId])) {
      $intervalStart = [DateTimeOffset]::Parse([string]$interval.startAt).UtcDateTime
      $intervalEnd = [DateTimeOffset]::Parse([string]$interval.endAt).UtcDateTime
      if ($eventTimeUtc -ge $intervalStart -and $eventTimeUtc -lt $intervalEnd) {
        $matchedInterval = $interval
        break
      }
    }
  }
  if ($null -eq $matchedInterval) {
    $temporalExcludedEventCount += 1
    continue
  }
  $eventXml = [xml]$event.Xml
  $payload = [ordered]@{}
  $index = 0
  foreach ($dataNode in @($eventXml.Event.EventData.Data)) {
    $name = [string]$dataNode.GetAttribute('Name')
    if ([string]::IsNullOrWhiteSpace($name)) {
      $name = "item$index"
    }
    $payload[$name] = [string]$dataNode.InnerText
    $index += 1
  }
  $message = $event.Message
  $addresses = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
  if (-not [string]::IsNullOrWhiteSpace($message)) {
    foreach ($match in [regex]::Matches($message, $addressPattern)) {
      $candidate = if ($match.Groups['ipv6'].Success) {
        $match.Groups['ipv6'].Value
      } else {
        $match.Groups['ipv4'].Value
      }
      Add-NormalizedIpAddress -Value $candidate -Target $addresses
    }
  }
  foreach ($payloadEntry in $payload.GetEnumerator()) {
    Add-PayloadDestinationAddress -Name ([string]$payloadEntry.Key) -Value $payloadEntry.Value -Target $addresses
  }
  $hasNonLoopbackAddress = $false
  foreach ($addressText in $addresses) {
    $address = [Net.IPAddress]::Parse($addressText)
    $isLoopbackOrUnspecified = [Net.IPAddress]::IsLoopback($address) -or
      $address.Equals([Net.IPAddress]::Any) -or
      $address.Equals([Net.IPAddress]::IPv6Any)
    if (-not $isLoopbackOrUnspecified) {
      $hasNonLoopbackAddress = $true
      break
    }
  }
  $addressClassification = if ($addresses.Count -eq 0) {
    $unclassifiedEventCount += 1
    'unclassified'
  } elseif ($hasNonLoopbackAddress) {
    $addressBearingEventCount += 1
    $nonLoopbackEventCount += 1
    'non-loopback'
  } else {
    $addressBearingEventCount += 1
    $loopbackOrUnspecifiedEventCount += 1
    'loopback-or-unspecified'
  }
  $payloadProcessIds = @(
    foreach ($fieldName in @('Pid', 'PID', 'ProcessId', 'ProcessID')) {
      if ($payload.Contains($fieldName)) {
        $parsedPid = 0
        if ([int]::TryParse([string]$payload[$fieldName], [ref]$parsedPid)) {
          $parsedPid
        }
      }
    }
  )
  $matchedTargetProcessIds = @([int]$event.ProcessId)
  $rows.Add([pscustomobject]@{
    id = $event.Id
    version = $event.Version
    timeCreated = if ($null -eq $event.TimeCreated) {
      $null
    } else {
      ([DateTime]$event.TimeCreated).ToUniversalTime().ToString('o')
    }
    providerName = $event.ProviderName
    headerProcessId = [int]$event.ProcessId
    payloadProcessIds = $payloadProcessIds
    matchedTargetProcessIds = $matchedTargetProcessIds
    matchedAttributionInterval = $matchedInterval
    remoteOrDestinationAddresses = @($addresses)
    addressClassification = $addressClassification
    data = $payload
    message = $message
  }) | Out-Null
}
$eventArtifact = [pscustomobject]@{
  schemaVersion = 'devhub-temporal-lineage-filtered-tcpip-etw-events-v3'
  provider = ${powershellLiteral(TCPIP_ETW_PROVIDER)}
  processIds = $targetPids
  attributionMethod = 'event-header-process-id-and-time-window'
  attributionIntervals = $attributionIntervals
  providerStreamMethod = 'System.Diagnostics.Eventing.Reader.EventLogReader'
  postExportAttributionRequired = $true
  rawProviderFilterMayEmitUnattributedEvents = $true
  scannedEventCount = [int64]$readResult.ScannedEventCount
  providerEventCount = [int64]$readResult.ProviderEventCount
  pidMatchedEventCount = $pidMatchedEventCount
  temporalExcludedEventCount = $temporalExcludedEventCount
  eventCount = $rows.Count
  addressBearingEventCount = $addressBearingEventCount
  nonLoopbackEventCount = $nonLoopbackEventCount
  loopbackOrUnspecifiedEventCount = $loopbackOrUnspecifiedEventCount
  unclassifiedEventCount = $unclassifiedEventCount
  events = @($rows)
}
$utf8NoBom = [Text.UTF8Encoding]::new($false)
[IO.File]::WriteAllText(
  ${powershellLiteral(paths.eventsPath)},
  ($eventArtifact | ConvertTo-Json -Depth 12) + [Environment]::NewLine,
  $utf8NoBom
)
[pscustomobject]@{
  scannedEventCount = $eventArtifact.scannedEventCount
  providerEventCount = $eventArtifact.providerEventCount
  pidMatchedEventCount = $eventArtifact.pidMatchedEventCount
  temporalExcludedEventCount = $eventArtifact.temporalExcludedEventCount
  eventCount = $eventArtifact.eventCount
  addressBearingEventCount = $eventArtifact.addressBearingEventCount
  nonLoopbackEventCount = $eventArtifact.nonLoopbackEventCount
  loopbackOrUnspecifiedEventCount = $eventArtifact.loopbackOrUnspecifiedEventCount
  unclassifiedEventCount = $eventArtifact.unclassifiedEventCount
} | ConvertTo-Json -Compress
`, `${paths.eventsPath}.export.ps1`, 600_000)
  if (!eventProbe.ok || eventProbe.stdout.trim().length === 0) {
    throw new Error(`Get-WinEvent ETW export failed: ${eventProbe.stderr || eventProbe.stdout}`)
  }

  let eventSummary
  try {
    eventSummary = JSON.parse(eventProbe.stdout.trim().replace(/^\uFEFF/u, ''))
  } catch (error) {
    throw new Error(`Get-WinEvent ETW export returned invalid JSON: ${error instanceof Error ? error.message : String(error)}`)
  }

  return {
    scannedEventCount: eventSummary.scannedEventCount,
    providerEventCount: eventSummary.providerEventCount,
    pidMatchedEventCount: eventSummary.pidMatchedEventCount,
    temporalExcludedEventCount: eventSummary.temporalExcludedEventCount,
    eventCount: eventSummary.eventCount,
    addressBearingEventCount: eventSummary.addressBearingEventCount,
    nonLoopbackEventCount: eventSummary.nonLoopbackEventCount,
    loopbackOrUnspecifiedEventCount: eventSummary.loopbackOrUnspecifiedEventCount,
    unclassifiedEventCount: eventSummary.unclassifiedEventCount,
    exportExitCode: tracerpt.status,
    etlSizeBytes: statSync(paths.etlPath).size,
    summarySizeBytes: statSync(paths.summaryPath).size,
    eventsSizeBytes: statSync(paths.eventsPath).size,
    etlSha256: sha256File(paths.etlPath),
    summarySha256: sha256File(paths.summaryPath),
    eventsSha256: sha256File(paths.eventsPath)
  }
}

async function captureAddressFilteredTcpIpEtw({
  outputDir,
  safeStamp,
  label,
  processIds,
  resolveProcessIdsAfterTrace,
  duringCapture
}) {
  const paths = traceArtifactPaths(outputDir, safeStamp, label)
  const sessionName = tcpIpTraceSessionName(safeStamp, label)
  const startedAt = new Date()
  const start = run('netsh.exe', tcpIpTraceStartArguments(paths.etlPath, sessionName), 60_000)
  writeFileSync(paths.startLogPath, `${start.stdout}${start.stderr}`, 'utf8')
  if (!start.ok) {
    throw new Error(`netsh named-session TCP/IP trace start failed: ${start.stderr || start.stdout}`)
  }

  const status = run('logman.exe', ['query', '-ets'], 30_000)
  writeFileSync(paths.statusLogPath, `${status.stdout}${status.stderr}`, 'utf8')
  let captureError = null
  let stop
  try {
    await duringCapture()
  } catch (error) {
    captureError = error
  } finally {
    stop = run('netsh.exe', ['trace', 'stop', `sessionname=${sessionName}`], 120_000)
    writeFileSync(paths.stopLogPath, `${stop.stdout}${stop.stderr}`, 'utf8')
  }
  const endedAt = new Date()

  if (!stop.ok) {
    throw new Error(`netsh named-session TCP/IP trace stop failed: ${stop.stderr || stop.stdout}`)
  }
  if (captureError) throw captureError

  const resolvedAttribution = typeof resolveProcessIdsAfterTrace === 'function'
    ? await resolveProcessIdsAfterTrace({
        startedAt: startedAt.toISOString(),
        endedAt: endedAt.toISOString(),
        paths
      })
    : { processIds }
  const resolvedIds = normalizedProcessIds(
    Array.isArray(resolvedAttribution)
      ? resolvedAttribution
      : resolvedAttribution?.processIds
  )
  if (resolvedIds.length === 0) {
    throw new Error('named-session TCP/IP trace produced no process ids for post-export attribution')
  }
  const attributionIntervals = Array.isArray(resolvedAttribution?.attributionIntervals)
    ? resolvedAttribution.attributionIntervals
    : resolvedIds.map(processId => ({
        processId,
        startAt: startedAt.toISOString(),
        endAt: endedAt.toISOString(),
        source: 'trace-lifetime-control'
      }))
  const attributionIntervalsValid = attributionIntervals.length > 0 &&
    resolvedIds.every(processId => attributionIntervals.some(interval => interval?.processId === processId)) &&
    attributionIntervals.every(interval =>
      Number.isInteger(interval?.processId) &&
      resolvedIds.includes(interval.processId) &&
      Number.isFinite(Date.parse(interval?.startAt ?? '')) &&
      Number.isFinite(Date.parse(interval?.endAt ?? '')) &&
      Date.parse(interval.startAt) >= startedAt.getTime() &&
      Date.parse(interval.endAt) <= endedAt.getTime() &&
      Date.parse(interval.endAt) > Date.parse(interval.startAt) &&
      typeof interval.source === 'string' &&
      interval.source.length > 0
    )
  if (!attributionIntervalsValid) {
    throw new Error('named-session TCP/IP trace produced invalid temporal attribution intervals')
  }

  const exported = exportTcpIpEtwEvents(paths, {
    processIds: resolvedIds,
    intervals: attributionIntervals
  })
  const durationSeconds = (endedAt.getTime() - startedAt.getTime()) / 1000
  const etlBelowSafeSizeLimit = exported.etlSizeBytes <= TCPIP_ETW_SAFE_SIZE_LIMIT_BYTES
  return {
    schemaVersion: 'devhub-temporal-lineage-filtered-tcpip-etw-trace-v3',
    provider: TCPIP_ETW_PROVIDER,
    sessionName,
    namedSessionIsolation: true,
    statusProbe: 'logman query -ets',
    providerFilter: {
      enabled: true,
      processIdFilterEnabled: false,
      processIds: [],
      ipv4Address: TCPIP_NON_LOOPBACK_IPV4_FILTER,
      ipv6Address: TCPIP_NON_LOOPBACK_IPV6_FILTER,
      requestedNonLoopbackOnly: true,
      rawTraceMayContainUnattributedEvents: true
    },
    postExportAttribution: {
      required: true,
      method: 'event-header-process-id-and-time-window',
      processIds: resolvedIds,
      temporalIntervalsRequired: true,
      intervals: attributionIntervals
    },
    eventStreamReader: 'System.Diagnostics.Eventing.Reader.EventLogReader',
    maxTraceSizeMegabytes: TCPIP_ETW_MAX_SIZE_MEGABYTES,
    maxTraceSizeBytes: TCPIP_ETW_MAX_SIZE_BYTES,
    requiredTraceHeadroomBytes: TCPIP_ETW_REQUIRED_HEADROOM_BYTES,
    safeTraceSizeLimitBytes: TCPIP_ETW_SAFE_SIZE_LIMIT_BYTES,
    etlBelowSafeSizeLimit,
    keywords: TCPIP_ETW_KEYWORDS,
    level: TCPIP_ETW_LEVEL,
    startedAt: startedAt.toISOString(),
    endedAt: endedAt.toISOString(),
    durationSeconds,
    startExitCode: start.status,
    statusExitCode: status.status,
    stopExitCode: stop.status,
    exportExitCode: exported.exportExitCode,
    scannedEventCount: exported.scannedEventCount,
    providerEventCount: exported.providerEventCount,
    pidMatchedEventCount: exported.pidMatchedEventCount,
    temporalExcludedEventCount: exported.temporalExcludedEventCount,
    eventCount: exported.eventCount,
    addressBearingEventCount: exported.addressBearingEventCount,
    nonLoopbackEventCount: exported.nonLoopbackEventCount,
    loopbackOrUnspecifiedEventCount: exported.loopbackOrUnspecifiedEventCount,
    unclassifiedEventCount: exported.unclassifiedEventCount,
    collectorPassed: start.ok &&
      status.ok &&
      stop.ok &&
      exported.exportExitCode === 0 &&
      etlBelowSafeSizeLimit &&
      Number.isInteger(exported.scannedEventCount) &&
      exported.scannedEventCount >= 0 &&
      Number.isInteger(exported.providerEventCount) &&
      exported.providerEventCount >= 0 &&
      exported.providerEventCount <= exported.scannedEventCount &&
      Number.isInteger(exported.eventCount) &&
      Number.isInteger(exported.pidMatchedEventCount) &&
      exported.pidMatchedEventCount >= 0 &&
      exported.pidMatchedEventCount <= exported.providerEventCount &&
      Number.isInteger(exported.temporalExcludedEventCount) &&
      exported.temporalExcludedEventCount >= 0 &&
      exported.eventCount + exported.temporalExcludedEventCount === exported.pidMatchedEventCount &&
      Number.isInteger(exported.addressBearingEventCount) &&
      Number.isInteger(exported.nonLoopbackEventCount) &&
      Number.isInteger(exported.loopbackOrUnspecifiedEventCount) &&
      Number.isInteger(exported.unclassifiedEventCount) &&
      exported.addressBearingEventCount ===
        exported.nonLoopbackEventCount + exported.loopbackOrUnspecifiedEventCount &&
      exported.eventCount === exported.addressBearingEventCount + exported.unclassifiedEventCount,
    artifacts: {
      ...paths,
      etlSizeBytes: exported.etlSizeBytes,
      summarySizeBytes: exported.summarySizeBytes,
      eventsSizeBytes: exported.eventsSizeBytes,
      etlSha256: exported.etlSha256,
      summarySha256: exported.summarySha256,
      eventsSha256: exported.eventsSha256
    }
  }
}

function wfpUtcTimeKey(value) {
  if (typeof value !== 'string') return null
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})\.(\d{3,7})(?:Z|\+00:00)$/u.exec(value)
  if (!match) return null
  const milliseconds = Date.parse(value)
  if (!Number.isFinite(milliseconds) || new Date(milliseconds).toISOString().slice(0, 19) !== match[1]) return null
  return `${match[1]}.${match[2].padEnd(7, '0')}Z`
}

function wfpSummaryCountsValid(summary) {
  const countFields = [
    'scannedEventCount', 'foreignProcessEventCount', 'unattributedEventCount',
    'pidMatchedEventCount', 'unclassifiedTargetEventCount', 'temporalExcludedEventCount',
    'eventCount', 'outboundEventCount', 'inboundEventCount', 'unclassifiedDirectionEventCount',
    'nonLoopbackOutboundEventCount', 'loopbackOrUnspecifiedOutboundEventCount', 'unclassifiedOutboundEventCount'
  ]
  const query = summary?.query
  const arrival = summary?.arrivalWait
  const queryStart = wfpUtcTimeKey(query?.startedAt)
  const queryEnd = wfpUtcTimeKey(query?.completedAt)
  const arrivalStart = wfpUtcTimeKey(arrival?.startedAt)
  const arrivalEnd = wfpUtcTimeKey(arrival?.endedAt)
  return summary?.schemaVersion === 'devhub-temporal-lineage-filtered-wfp-connections-v2' &&
    summary.coverageScope === 'selected-security-connection-audit-records' &&
    summary.providerDeliveryComplete === false &&
    summary.completeTrafficCoverage === false &&
    countFields.every(field => Number.isSafeInteger(summary[field]) && summary[field] >= 0) &&
    summary.scannedEventCount === summary.foreignProcessEventCount +
      summary.unattributedEventCount + summary.pidMatchedEventCount &&
    summary.pidMatchedEventCount === summary.unclassifiedTargetEventCount +
      summary.temporalExcludedEventCount + summary.eventCount &&
    summary.eventCount === summary.outboundEventCount + summary.inboundEventCount + summary.unclassifiedDirectionEventCount &&
    summary.outboundEventCount === summary.nonLoopbackOutboundEventCount +
      summary.loopbackOrUnspecifiedOutboundEventCount +
      summary.unclassifiedOutboundEventCount &&
    summary.unattributedEventCount === 0 &&
    summary.unclassifiedTargetEventCount === 0 &&
    summary.unclassifiedDirectionEventCount === 0 &&
    summary.unclassifiedOutboundEventCount === 0 &&
    query?.succeeded === true && query.enumerationCompleted === true &&
    query.errorCode === null &&
    Number.isSafeInteger(query.attemptCount) && query.attemptCount >= 1 &&
    query.successfulAttemptCount === query.attemptCount && query.failedAttemptCount === 0 &&
    queryStart !== null && queryEnd !== null && queryEnd >= queryStart &&
    arrivalStart !== null && arrivalEnd !== null &&
    arrivalStart <= queryStart && queryEnd <= arrivalEnd &&
    arrival?.attemptCount === query.attemptCount &&
    Number.isSafeInteger(arrival.minimumPidMatchedEventCount) && arrival.minimumPidMatchedEventCount >= 0 &&
    Number.isSafeInteger(arrival.timeoutMs) && arrival.timeoutMs >= 0 &&
    arrival.pollIntervalMs === 500 &&
    Number.isSafeInteger(arrival.observedPidMatchedEventCount) &&
    arrival.observedPidMatchedEventCount >= 0 &&
    arrival.observedPidMatchedEventCount <= summary.pidMatchedEventCount &&
    Number.isFinite(arrival.elapsedMs) && arrival.elapsedMs >= 0 &&
    (arrival.minimumPidMatchedEventCount === 0
      ? arrival.required === false && arrival.conditionSatisfied === null &&
        arrival.timeoutMs === 0 && arrival.attemptCount === 1
      : arrival.required === true && arrival.conditionSatisfied === true &&
        arrival.timeoutMs > 0 &&
        arrival.observedPidMatchedEventCount >= arrival.minimumPidMatchedEventCount)
}

function exportWfpSecurityEvents({
  outputDir,
  safeStamp,
  label,
  processIds,
  intervals,
  startedAt,
  endedAt,
  minimumPidMatchedEventCount = 0,
  arrivalTimeoutMs = 0
}) {
  const normalizedIds = normalizedProcessIds(processIds)
  if (normalizedIds.length === 0) {
    throw new Error('Security/WFP attribution requires at least one positive process id')
  }
  if (!Array.isArray(intervals) || intervals.length === 0) {
    throw new Error('Security/WFP attribution requires at least one temporal interval')
  }
  const windowStart = wfpUtcTimeKey(startedAt)
  const windowEnd = wfpUtcTimeKey(endedAt)
  if (windowStart === null || windowEnd === null || windowEnd <= windowStart) {
    throw new Error('Security/WFP attribution requires a valid capture window')
  }
  if (!normalizedIds.every(processId => intervals.some(interval => interval?.processId === processId)) ||
      !intervals.every((interval, index) => {
        const start = wfpUtcTimeKey(interval?.startAt)
        const end = wfpUtcTimeKey(interval?.endAt)
        return Number.isInteger(interval?.processId) && normalizedIds.includes(interval.processId) &&
          start !== null && end !== null && start >= windowStart && end <= windowEnd && end > start &&
          typeof interval?.source === 'string' && interval.source.trim().length > 0 &&
          intervals.slice(0, index).every(previous => previous.processId !== interval.processId ||
            wfpUtcTimeKey(previous.endAt) <= start)
      })) {
    throw new Error('Security/WFP attribution requires valid in-window temporal intervals')
  }
  if (!Number.isInteger(minimumPidMatchedEventCount) || minimumPidMatchedEventCount < 0) {
    throw new Error('Security/WFP attribution minimum PID match count must be a non-negative integer')
  }
  if (!Number.isInteger(arrivalTimeoutMs) || arrivalTimeoutMs < 0) {
    throw new Error('Security/WFP attribution arrival timeout must be a non-negative integer')
  }
  if (minimumPidMatchedEventCount > 0 && arrivalTimeoutMs === 0) {
    throw new Error('Security/WFP attribution requires a positive arrival timeout when waiting for PID matches')
  }
  if (minimumPidMatchedEventCount === 0 && arrivalTimeoutMs !== 0) {
    throw new Error('Security/WFP attribution without a minimum does not request an arrival wait')
  }

  const eventsPath = join(outputDir, `wfp-security-${safeStamp}-${label}-events.json`)
  const intervalsBase64 = Buffer.from(JSON.stringify(intervals), 'utf8').toString('base64')
  const eventProbe = powershellScriptFile(`
$ErrorActionPreference = 'Stop'
$targetPids = @(${normalizedIds.join(',')})
$decodedIntervals = [Text.Encoding]::UTF8.GetString(
  [Convert]::FromBase64String(${powershellLiteral(intervalsBase64)})
) | ConvertFrom-Json
$intervals = @($decodedIntervals)
$intervalsByPid = @{}
foreach ($interval in $intervals) {
  $key = [string][int]$interval.processId
  if (-not $intervalsByPid.ContainsKey($key)) {
    $intervalsByPid[$key] = [Collections.Generic.List[object]]::new()
  }
  $intervalsByPid[$key].Add($interval) | Out-Null
}

function Get-EventDataValue {
  param(
    [Collections.Specialized.OrderedDictionary]$Data,
    [string[]]$Names
  )
  $matchingKeys = @($Data.Keys | Where-Object { $Names -contains [string]$_ })
  if ($matchingKeys.Count -eq 1) { return [string]$Data[$matchingKeys[0]] }
  return $null
}

function Read-EventData {
  param([object]$Event)
  try {
    $xml = [xml]$Event.ToXml()
    if ($null -eq $xml.Event.EventData) { return $null }
    $data = [ordered]@{}
    foreach ($node in @($xml.Event.EventData.Data)) {
      $name = [string]$node.GetAttribute('Name')
      if ([string]::IsNullOrWhiteSpace($name) -or $data.Contains($name)) { return $null }
      $data[$name] = [string]$node.InnerText
    }
    return ,$data
  } catch { return $null }
}

function Convert-ToProcessId {
  param([object]$Value)
  $text = ([string]$Value).Trim()
  [int64]$parsed = 0
  if ($text -match '^0x[0-9a-fA-F]+$') {
    try { $parsed = [Convert]::ToInt64($text.Substring(2), 16) } catch { return 0 }
  } elseif ($text -notmatch '^[0-9]+$' -or -not [int64]::TryParse($text, [ref]$parsed)) {
    return 0
  }
  if ($parsed -le 0 -or $parsed -gt [int]::MaxValue) { return 0 }
  return [int]$parsed
}

function Get-DestinationClassification {
  param([object]$Value)
  $candidate = ([string]$Value).Trim()
  if ($candidate.StartsWith('[') -or $candidate.EndsWith(']')) {
    if ($candidate -notmatch '^\\[[^\\[\\]]+\\]$') { return 'unclassified' }
    $candidate = $candidate.Substring(1, $candidate.Length - 2)
  }
  if ([string]::IsNullOrWhiteSpace($candidate)) { return 'unclassified' }
  $address = $null
  if (-not [Net.IPAddress]::TryParse($candidate, [ref]$address)) { return 'unclassified' }
  # TryParse also accepts shortened/numeric IPv4 forms; the artifact contract
  # requires the same strict textual IP form as the JavaScript consumer.
  if ($candidate.Contains('.')) {
    $ipv4Text = $candidate.Substring($candidate.LastIndexOf(':') + 1)
    if ($ipv4Text -notmatch '^(0|[1-9][0-9]{0,2})\\.(0|[1-9][0-9]{0,2})\\.(0|[1-9][0-9]{0,2})\\.(0|[1-9][0-9]{0,2})$') { return 'unclassified' }
  } elseif ($address.AddressFamily -eq [Net.Sockets.AddressFamily]::InterNetwork) {
    return 'unclassified'
  }
  if ($address.IsIPv4MappedToIPv6) { $address = $address.MapToIPv4() }
  if ($address.Equals([Net.IPAddress]::Any) -or $address.Equals([Net.IPAddress]::IPv6Any)) {
    return 'unclassified'
  }
  if ([Net.IPAddress]::IsLoopback($address)) {
    return 'loopback-or-unspecified'
  }
  return 'non-loopback'
}

# Windows PowerShell 5.1 Get-WinEvent interprets FilterHashtable time values as
# local wall-clock values even when the DateTime Kind is Utc. Convert explicitly
# so the requested UTC capture interval is not shifted by the machine offset.
$queryStart = [DateTimeOffset]::Parse(${powershellLiteral(startedAt)}).LocalDateTime.AddSeconds(-2)
$queryEnd = [DateTimeOffset]::Parse(${powershellLiteral(endedAt)}).LocalDateTime.AddSeconds(2)
$minimumPidMatchedEventCount = ${minimumPidMatchedEventCount}
$arrivalTimeoutMs = ${arrivalTimeoutMs}
$arrivalPollIntervalMs = ${WFP_EVENT_ARRIVAL_POLL_INTERVAL_MS}
$arrivalStartedAt = [DateTimeOffset]::UtcNow
$arrivalDeadline = $arrivalStartedAt.AddMilliseconds($arrivalTimeoutMs)
$arrivalAttemptCount = 0
$arrivalObservedPidMatchedEventCount = 0
$arrivalRequired = $minimumPidMatchedEventCount -gt 0
$arrivalConditionSatisfied = if ($arrivalRequired) { $false } else { $null }
$querySucceeded = $false
$queryEnumerationCompleted = $false
$querySuccessfulAttemptCount = 0
$queryFailedAttemptCount = 0
$queryErrorCode = $null
$queryStartedAt = $null
$queryCompletedAt = $null
$securityEvents = @()
do {
  $arrivalAttemptCount += 1
  $querySucceeded = $false
  $queryEnumerationCompleted = $false
  $queryStartedAt = [DateTimeOffset]::UtcNow
  try {
    $securityEvents = @(Get-WinEvent -FilterHashtable @{
      LogName = 'Security'
      Id = @(${WFP_SECURITY_EVENT_IDS.join(',')})
      StartTime = $queryStart
      EndTime = $queryEnd
    } -ErrorAction Stop)
    $querySucceeded = $true
    $queryEnumerationCompleted = $true
  } catch {
    $securityEvents = @()
    # Only the cmdlet's specific exhausted/no-match result is an empty success.
    # Access denial, partial enumeration and lookalike messages remain failures.
    if ($_.FullyQualifiedErrorId -eq 'NoMatchingEventsFound,Microsoft.PowerShell.Commands.GetWinEventCommand') {
      $querySucceeded = $true
      $queryEnumerationCompleted = $true
    } else {
      $queryFailedAttemptCount += 1
      $queryErrorCode = 'query-failed'
    }
  }
  $queryCompletedAt = [DateTimeOffset]::UtcNow
  if (-not $querySucceeded) { break }
  $querySuccessfulAttemptCount += 1
  $arrivalObservedPidMatchedEventCount = 0
  foreach ($candidateEvent in $securityEvents) {
    $candidateData = Read-EventData $candidateEvent
    if ($null -eq $candidateData) { continue }
    $candidateProcessId = Convert-ToProcessId (Get-EventDataValue -Data $candidateData -Names @('ProcessID', 'ProcessId'))
    if ($candidateProcessId -gt 0 -and $targetPids -contains $candidateProcessId) {
      $arrivalObservedPidMatchedEventCount += 1
    }
  }
  if ($minimumPidMatchedEventCount -eq 0) {
    break
  }
  if ($arrivalObservedPidMatchedEventCount -ge $minimumPidMatchedEventCount) {
    $arrivalConditionSatisfied = $true
    break
  }
  if ([DateTimeOffset]::UtcNow -ge $arrivalDeadline) { break }
  Start-Sleep -Milliseconds $arrivalPollIntervalMs
} while ($true)
$arrivalEndedAt = [DateTimeOffset]::UtcNow
$rows = [Collections.Generic.List[object]]::new()
$foreignProcessEventCount = 0
$unattributedEventCount = 0
$pidMatchedEventCount = 0
$unclassifiedTargetEventCount = 0
$temporalExcludedEventCount = 0
$outboundEventCount = 0
$inboundEventCount = 0
$unclassifiedDirectionEventCount = 0
$nonLoopbackOutboundEventCount = 0
$loopbackOrUnspecifiedOutboundEventCount = 0
$unclassifiedOutboundEventCount = 0
$seenRecordIds = @{}

foreach ($event in $securityEvents) {
  $data = Read-EventData $event
  if ($null -eq $data -or $event.ProviderName -isnot [string] -or
      $event.ProviderName -ne ${powershellLiteral(WFP_SECURITY_PROVIDER)} -or
      $event.Id -isnot [int] -or $event.Id -notin @(${WFP_SECURITY_EVENT_IDS.join(',')}) -or
      ($event.RecordId -isnot [long] -and $event.RecordId -isnot [int]) -or $event.RecordId -le 0 -or
      $seenRecordIds.ContainsKey([string]$event.RecordId)) {
    $unattributedEventCount += 1
    continue
  }
  $seenRecordIds[[string]$event.RecordId] = $true
  $processId = Convert-ToProcessId (Get-EventDataValue -Data $data -Names @('ProcessID', 'ProcessId'))
  if ($processId -le 0) { $unattributedEventCount += 1; continue }
  if ($targetPids -notcontains $processId) { $foreignProcessEventCount += 1; continue }
  $pidMatchedEventCount += 1
  $direction = Get-EventDataValue -Data $data -Names @('Direction')
  $application = Get-EventDataValue -Data $data -Names @('Application')
  $destinationAddress = Get-EventDataValue -Data $data -Names @('DestAddress', 'DestinationAddress')
  $destinationClassification = if ($direction -eq ${powershellLiteral(WFP_OUTBOUND_DIRECTION)}) {
    Get-DestinationClassification $destinationAddress
  } else { $null }
  if ($event.TimeCreated -isnot [DateTime] -or [string]::IsNullOrWhiteSpace($application) -or
      $direction -notin @(${powershellLiteral(WFP_OUTBOUND_DIRECTION)}, ${powershellLiteral(WFP_INBOUND_DIRECTION)}) -or
      ($direction -eq ${powershellLiteral(WFP_OUTBOUND_DIRECTION)} -and $destinationClassification -eq 'unclassified')) {
    $unclassifiedTargetEventCount += 1
    continue
  }
  $eventTimeUtc = ([DateTime]$event.TimeCreated).ToUniversalTime()
  $matchedInterval = $null
  if ($null -ne $eventTimeUtc -and $intervalsByPid.ContainsKey([string]$processId)) {
    foreach ($interval in @($intervalsByPid[[string]$processId])) {
      $intervalStart = [DateTimeOffset]::Parse([string]$interval.startAt).UtcDateTime
      $intervalEnd = [DateTimeOffset]::Parse([string]$interval.endAt).UtcDateTime
      if ($eventTimeUtc -ge $intervalStart -and $eventTimeUtc -lt $intervalEnd) {
        $matchedInterval = $interval
        break
      }
    }
  }
  if ($null -eq $matchedInterval) {
    $temporalExcludedEventCount += 1
    continue
  }

  if ($direction -eq ${powershellLiteral(WFP_OUTBOUND_DIRECTION)}) {
    $outboundEventCount += 1
    if ($destinationClassification -eq 'non-loopback') {
      $nonLoopbackOutboundEventCount += 1
    } elseif ($destinationClassification -eq 'loopback-or-unspecified') {
      $loopbackOrUnspecifiedOutboundEventCount += 1
    } else {
      $unclassifiedOutboundEventCount += 1
    }
  } elseif ($direction -eq ${powershellLiteral(WFP_INBOUND_DIRECTION)}) {
    $inboundEventCount += 1
  } else {
    $unclassifiedDirectionEventCount += 1
  }

  $rows.Add([pscustomobject]@{
    id = [int]$event.Id
    recordId = [int64]$event.RecordId
    timeCreated = if ($null -eq $eventTimeUtc) { $null } else { $eventTimeUtc.ToString('o') }
    providerName = [string]$event.ProviderName
    processId = $processId
    application = $application
    direction = $direction
    sourceAddress = Get-EventDataValue -Data $data -Names @('SourceAddress')
    sourcePort = Get-EventDataValue -Data $data -Names @('SourcePort')
    destinationAddress = $destinationAddress
    destinationPort = Get-EventDataValue -Data $data -Names @('DestPort', 'DestinationPort')
    protocol = Get-EventDataValue -Data $data -Names @('Protocol')
    layerName = Get-EventDataValue -Data $data -Names @('LayerName')
    outcome = if ($event.Id -eq 5156) { 'permitted' } else { 'blocked' }
    destinationClassification = $destinationClassification
    matchedAttributionInterval = $matchedInterval
    data = $data
  }) | Out-Null
}

$artifact = [pscustomobject]@{
  schemaVersion = 'devhub-temporal-lineage-filtered-wfp-connections-v2'
  coverageScope = 'selected-security-connection-audit-records'
  providerDeliveryComplete = $false
  completeTrafficCoverage = $false
  provider = ${powershellLiteral(WFP_SECURITY_PROVIDER)}
  eventIds = @(${WFP_SECURITY_EVENT_IDS.join(',')})
  processIds = $targetPids
  attributionMethod = 'event-data-process-id-and-time-window'
  attributionIntervals = $intervals
  authoritativeProcessAttribution = $true
  startedAt = ${powershellLiteral(startedAt)}
  endedAt = ${powershellLiteral(endedAt)}
  query = [pscustomobject]@{
    succeeded = $querySucceeded
    enumerationCompleted = $queryEnumerationCompleted
    attemptCount = $arrivalAttemptCount
    successfulAttemptCount = $querySuccessfulAttemptCount
    failedAttemptCount = $queryFailedAttemptCount
    errorCode = $queryErrorCode
    startedAt = $queryStartedAt.ToString('o')
    completedAt = $queryCompletedAt.ToString('o')
  }
  arrivalWait = [pscustomobject]@{
    required = $arrivalRequired
    minimumPidMatchedEventCount = $minimumPidMatchedEventCount
    timeoutMs = $arrivalTimeoutMs
    pollIntervalMs = $arrivalPollIntervalMs
    attemptCount = $arrivalAttemptCount
    observedPidMatchedEventCount = $arrivalObservedPidMatchedEventCount
    conditionSatisfied = $arrivalConditionSatisfied
    startedAt = $arrivalStartedAt.ToString('o')
    endedAt = $arrivalEndedAt.ToString('o')
    elapsedMs = [math]::Round(($arrivalEndedAt - $arrivalStartedAt).TotalMilliseconds, 3)
  }
  scannedEventCount = $securityEvents.Count
  foreignProcessEventCount = $foreignProcessEventCount
  unattributedEventCount = $unattributedEventCount
  pidMatchedEventCount = $pidMatchedEventCount
  unclassifiedTargetEventCount = $unclassifiedTargetEventCount
  temporalExcludedEventCount = $temporalExcludedEventCount
  eventCount = $rows.Count
  outboundEventCount = $outboundEventCount
  inboundEventCount = $inboundEventCount
  unclassifiedDirectionEventCount = $unclassifiedDirectionEventCount
  nonLoopbackOutboundEventCount = $nonLoopbackOutboundEventCount
  loopbackOrUnspecifiedOutboundEventCount = $loopbackOrUnspecifiedOutboundEventCount
  unclassifiedOutboundEventCount = $unclassifiedOutboundEventCount
  events = @($rows)
}
$utf8NoBom = [Text.UTF8Encoding]::new($false)
[IO.File]::WriteAllText(
  ${powershellLiteral(eventsPath)},
  ($artifact | ConvertTo-Json -Depth 12) + [Environment]::NewLine,
  $utf8NoBom
)
[pscustomobject]@{
  schemaVersion = $artifact.schemaVersion
  coverageScope = $artifact.coverageScope
  providerDeliveryComplete = $artifact.providerDeliveryComplete
  completeTrafficCoverage = $artifact.completeTrafficCoverage
  query = $artifact.query
  scannedEventCount = $artifact.scannedEventCount
  foreignProcessEventCount = $artifact.foreignProcessEventCount
  unattributedEventCount = $artifact.unattributedEventCount
  pidMatchedEventCount = $artifact.pidMatchedEventCount
  unclassifiedTargetEventCount = $artifact.unclassifiedTargetEventCount
  temporalExcludedEventCount = $artifact.temporalExcludedEventCount
  eventCount = $artifact.eventCount
  outboundEventCount = $artifact.outboundEventCount
  inboundEventCount = $artifact.inboundEventCount
  unclassifiedDirectionEventCount = $artifact.unclassifiedDirectionEventCount
  nonLoopbackOutboundEventCount = $artifact.nonLoopbackOutboundEventCount
  loopbackOrUnspecifiedOutboundEventCount = $artifact.loopbackOrUnspecifiedOutboundEventCount
  unclassifiedOutboundEventCount = $artifact.unclassifiedOutboundEventCount
  arrivalWait = $artifact.arrivalWait
} | ConvertTo-Json -Compress
`, `${eventsPath}.export.ps1`, 120_000)
  if (!eventProbe.ok || eventProbe.stdout.trim().length === 0) {
    throw new Error(`Security/WFP export failed: ${eventProbe.stderr || eventProbe.stdout}`)
  }

  let summary
  try {
    summary = JSON.parse(eventProbe.stdout.trim().replace(/^\uFEFF/u, ''))
  } catch (error) {
    throw new Error(`Security/WFP export returned invalid JSON: ${error instanceof Error ? error.message : String(error)}`)
  }
  const artifactSizeBytes = statSync(eventsPath).size
  const countsValid = wfpSummaryCountsValid(summary)
  return {
    schemaVersion: 'devhub-temporal-lineage-filtered-wfp-connections-v2',
    coverageScope: 'selected-security-connection-audit-records',
    providerDeliveryComplete: false,
    completeTrafficCoverage: false,
    provider: WFP_SECURITY_PROVIDER,
    eventIds: [...WFP_SECURITY_EVENT_IDS],
    attributionMethod: 'event-data-process-id-and-time-window',
    authoritativeProcessAttribution: true,
    processIds: normalizedIds,
    attributionIntervals: intervals,
    startedAt,
    endedAt,
    query: summary.query,
    arrivalWait: summary.arrivalWait,
    scannedEventCount: summary.scannedEventCount,
    foreignProcessEventCount: summary.foreignProcessEventCount,
    unattributedEventCount: summary.unattributedEventCount,
    pidMatchedEventCount: summary.pidMatchedEventCount,
    unclassifiedTargetEventCount: summary.unclassifiedTargetEventCount,
    temporalExcludedEventCount: summary.temporalExcludedEventCount,
    eventCount: summary.eventCount,
    outboundEventCount: summary.outboundEventCount,
    inboundEventCount: summary.inboundEventCount,
    unclassifiedDirectionEventCount: summary.unclassifiedDirectionEventCount,
    nonLoopbackOutboundEventCount: summary.nonLoopbackOutboundEventCount,
    loopbackOrUnspecifiedOutboundEventCount: summary.loopbackOrUnspecifiedOutboundEventCount,
    unclassifiedOutboundEventCount: summary.unclassifiedOutboundEventCount,
    collectorPassed: countsValid && artifactSizeBytes > 0,
    selectedAuditZeroOutbound: countsValid && artifactSizeBytes > 0 &&
      summary.nonLoopbackOutboundEventCount === 0,
    artifacts: {
      eventsPath,
      eventsSizeBytes: artifactSizeBytes,
      eventsSha256: sha256File(eventsPath)
    }
  }
}

function spawnHiddenPowershell(script) {
  const encoded = Buffer.from(`$ProgressPreference = 'SilentlyContinue'\n${script}`, 'utf16le').toString('base64')
  const child = registerOwnedChild(spawn(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
    {
      cwd: projectRoot,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    }
  ))
  const log = { stdout: '', stderr: '', spawnError: null }
  child.stdout?.on('data', chunk => {
    log.stdout = appendLimited(log.stdout, chunk.toString('utf8'))
  })
  child.stderr?.on('data', chunk => {
    log.stderr = appendLimited(log.stderr, chunk.toString('utf8'))
  })
  child.on('error', error => {
    log.spawnError = error instanceof Error ? error.message : String(error)
  })
  return { child, log }
}

function waitForChildExit(child, timeoutMs) {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve({
      exitCode: child.exitCode,
      signal: child.signalCode
    })
  }
  return new Promise((resolvePromise, rejectPromise) => {
    const timer = setTimeout(() => {
      cleanup()
      rejectPromise(new Error(`child process ${child.pid ?? 'unknown'} did not exit within ${timeoutMs} ms`))
    }, timeoutMs)
    const onExit = (exitCode, signal) => {
      cleanup()
      resolvePromise({ exitCode, signal })
    }
    const onError = error => {
      cleanup()
      rejectPromise(error)
    }
    const cleanup = () => {
      clearTimeout(timer)
      child.off('exit', onExit)
      child.off('error', onError)
    }
    child.once('exit', onExit)
    child.once('error', onError)
  })
}

async function waitForFile(filePath, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (existsSync(filePath)) return
    await delay(50)
  }
  throw new Error(`timed out waiting for file: ${filePath}`)
}

function spawnSignalControlledTcpClient(signalPath, resultPath) {
  rmSync(signalPath, { force: true })
  rmSync(resultPath, { force: true })
  return spawnHiddenPowershell(`
$ErrorActionPreference = 'Stop'
$deadline = [DateTimeOffset]::UtcNow.AddSeconds(30)
while (-not (Test-Path -LiteralPath ${powershellLiteral(signalPath)})) {
  if ([DateTimeOffset]::UtcNow -ge $deadline) {
    throw 'control signal timeout'
  }
  Start-Sleep -Milliseconds 25
}
$attemptedAt = [DateTimeOffset]::UtcNow
$client = [Net.Sockets.TcpClient]::new()
$connected = $false
$errorText = $null
try {
  $task = $client.ConnectAsync(${powershellLiteral(ETW_CONTROL_HOST)}, ${ETW_CONTROL_PORT})
  if (-not $task.Wait([TimeSpan]::FromSeconds(8))) {
    $errorText = 'connect timeout'
  } else {
    $task.GetAwaiter().GetResult()
    $connected = $true
  }
} catch {
  $errorText = $_.Exception.Message
} finally {
  $client.Dispose()
}
[ordered]@{
  schemaVersion = 'devhub-tcpip-etw-control-v1'
  attemptedAt = $attemptedAt.ToString('o')
  completedAt = [DateTimeOffset]::UtcNow.ToString('o')
  host = ${powershellLiteral(ETW_CONTROL_HOST)}
  port = ${ETW_CONTROL_PORT}
  attempted = $true
  connected = $connected
  error = $errorText
} | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath ${powershellLiteral(resultPath)} -Encoding UTF8
`)
}

function readJsonIfPresent(filePath) {
  if (!existsSync(filePath)) return null
  try {
    return JSON.parse(readFileSync(filePath, 'utf8').replace(/^\uFEFF/u, ''))
  } catch {
    return null
  }
}

async function runEtwFilterControls(outputDir, safeStamp) {
  const negativeReadyPath = join(outputDir, `tcpip-etw-${safeStamp}-negative-inert-ready.signal`)
  const negativeStopPath = join(outputDir, `tcpip-etw-${safeStamp}-negative-inert-stop.signal`)
  const negativeSignalPath = join(outputDir, `tcpip-etw-${safeStamp}-negative-traffic-go.signal`)
  const negativeResultPath = join(outputDir, `tcpip-etw-${safeStamp}-negative-traffic-result.json`)
  for (const path of [negativeReadyPath, negativeStopPath, negativeSignalPath, negativeResultPath]) {
    rmSync(path, { force: true })
  }

  const inert = spawnHiddenPowershell(`
Set-Content -LiteralPath ${powershellLiteral(negativeReadyPath)} -Value 'ready' -Encoding ASCII
$deadline = [DateTimeOffset]::UtcNow.AddSeconds(45)
while (-not (Test-Path -LiteralPath ${powershellLiteral(negativeStopPath)})) {
  if ([DateTimeOffset]::UtcNow -ge $deadline) { exit 2 }
  Start-Sleep -Milliseconds 50
}
exit 0
`)
  let negativeTraffic = null
  let negativeTrace
  let inertExit = null
  try {
    if (!inert.child.pid) throw new Error(inert.log.spawnError || 'negative-control inert process has no pid')
    await waitForFile(negativeReadyPath, 10_000)
    negativeTraffic = spawnSignalControlledTcpClient(negativeSignalPath, negativeResultPath)
    if (!negativeTraffic.child.pid) {
      throw new Error(negativeTraffic.log.spawnError || 'negative-control traffic process has no pid')
    }
    negativeTrace = await captureAddressFilteredTcpIpEtw({
      outputDir,
      safeStamp,
      label: 'negative-control',
      processIds: [inert.child.pid],
      duringCapture: async () => {
        writeFileSync(negativeSignalPath, 'go\n', 'utf8')
        await waitForChildExit(negativeTraffic.child, 20_000)
        await delay(1_000)
      }
    })
  } finally {
    let stopSignalError = null
    try { writeFileSync(negativeStopPath, 'stop\n', 'utf8') } catch (error) { stopSignalError = String(error.message ?? error) }
    const inertCleanup = { ...await settleOwnedChild(inert.child), stopSignalError }
    const trafficCleanup = negativeTraffic ? await settleOwnedChild(negativeTraffic.child) : null
    writeFileSync(join(outputDir, `negative-control-${safeStamp}-cleanup.json`), JSON.stringify({ inertCleanup, trafficCleanup }, null, 2))
    inertExit = requireCompleteCleanup(inertCleanup).exit ?? { exitCode: inert.child.exitCode, signal: inert.child.signalCode }
    if (trafficCleanup) requireCompleteCleanup(trafficCleanup)
  }

  const negativeResult = readJsonIfPresent(negativeResultPath)
  const negativeTrafficWfpTrace = exportWfpSecurityEvents({
    outputDir,
    safeStamp,
    label: 'negative-control-traffic',
    processIds: [negativeTraffic.child.pid],
    intervals: [{
      processId: negativeTraffic.child.pid,
      startAt: negativeTrace.startedAt,
      endAt: negativeTrace.endedAt,
      source: 'wfp-negative-traffic-control'
    }],
    startedAt: negativeTrace.startedAt,
    endedAt: negativeTrace.endedAt,
    minimumPidMatchedEventCount: 1,
    arrivalTimeoutMs: WFP_EVENT_ARRIVAL_TIMEOUT_MS
  })
  const negativeInertWfpTrace = exportWfpSecurityEvents({
    outputDir,
    safeStamp,
    label: 'negative-control-inert',
    processIds: [inert.child.pid],
    intervals: [{
      processId: inert.child.pid,
      startAt: negativeTrace.startedAt,
      endAt: negativeTrace.endedAt,
      source: 'wfp-negative-inert-control'
    }],
    startedAt: negativeTrace.startedAt,
    endedAt: negativeTrace.endedAt
  })
  const negativeControl = {
    passed: negativeTrace.collectorPassed === true &&
      negativeInertWfpTrace.collectorPassed === true &&
      negativeInertWfpTrace.nonLoopbackOutboundEventCount === 0 &&
      negativeTrafficWfpTrace.collectorPassed === true &&
      negativeTrafficWfpTrace.nonLoopbackOutboundEventCount > 0 &&
      negativeResult?.attempted === true &&
      Number.isInteger(inert.child.pid) &&
      Number.isInteger(negativeTraffic?.child.pid) &&
      inert.child.pid !== negativeTraffic.child.pid,
    authoritativeProcessAttribution: true,
    attributionMethod: 'event-data-process-id-and-time-window',
    expectedNonLoopbackOutboundEventCount: 0,
    filteredProcessId: inert.child.pid ?? null,
    trafficProcessId: negativeTraffic?.child.pid ?? null,
    trafficAttempt: negativeResult,
    inertExit,
    tcpIpDiagnosticPassed: negativeTrace.collectorPassed === true,
    trace: negativeTrace,
    wfpTrace: negativeInertWfpTrace,
    trafficWfpTrace: negativeTrafficWfpTrace
  }

  const positiveSignalPath = join(outputDir, `tcpip-etw-${safeStamp}-positive-traffic-go.signal`)
  const positiveResultPath = join(outputDir, `tcpip-etw-${safeStamp}-positive-traffic-result.json`)
  const positiveTraffic = spawnSignalControlledTcpClient(positiveSignalPath, positiveResultPath)
  let positiveTrace
  try {
    if (!positiveTraffic.child.pid) {
      throw new Error(positiveTraffic.log.spawnError || 'positive-control traffic process has no pid')
    }
    positiveTrace = await captureAddressFilteredTcpIpEtw({
      outputDir,
      safeStamp,
      label: 'positive-control',
      processIds: [positiveTraffic.child.pid],
      duringCapture: async () => {
        writeFileSync(positiveSignalPath, 'go\n', 'utf8')
        await waitForChildExit(positiveTraffic.child, 20_000)
        await delay(1_000)
      }
    })
  } finally {
    const cleanup = await settleOwnedChild(positiveTraffic.child)
    writeFileSync(join(outputDir, `positive-control-${safeStamp}-cleanup.json`), JSON.stringify(cleanup, null, 2))
    requireCompleteCleanup(cleanup)
  }
  const positiveResult = readJsonIfPresent(positiveResultPath)
  const positiveWfpTrace = exportWfpSecurityEvents({
    outputDir,
    safeStamp,
    label: 'positive-control-traffic',
    processIds: [positiveTraffic.child.pid],
    intervals: [{
      processId: positiveTraffic.child.pid,
      startAt: positiveTrace.startedAt,
      endAt: positiveTrace.endedAt,
      source: 'wfp-positive-traffic-control'
    }],
    startedAt: positiveTrace.startedAt,
    endedAt: positiveTrace.endedAt,
    minimumPidMatchedEventCount: 1,
    arrivalTimeoutMs: WFP_EVENT_ARRIVAL_TIMEOUT_MS
  })
  const positiveControl = {
    passed: positiveTrace.collectorPassed === true &&
      positiveWfpTrace.collectorPassed === true &&
      positiveWfpTrace.nonLoopbackOutboundEventCount > 0 &&
      positiveResult?.attempted === true &&
      positiveWfpTrace.processIds.includes(positiveTraffic.child.pid),
    authoritativeProcessAttribution: true,
    attributionMethod: 'event-data-process-id-and-time-window',
    expectedMinimumNonLoopbackOutboundEventCount: 1,
    filteredProcessId: positiveTraffic.child.pid ?? null,
    trafficProcessId: positiveTraffic.child.pid ?? null,
    trafficAttempt: positiveResult,
    tcpIpDiagnosticPassed: positiveTrace.collectorPassed === true,
    trace: positiveTrace,
    wfpTrace: positiveWfpTrace
  }

  return { negativeControl, positiveControl }
}

async function startProcessStartWatcher(outputDir, safeStamp) {
  const eventsPath = join(outputDir, `process-start-${safeStamp}.jsonl`)
  const readyPath = join(outputDir, `process-start-${safeStamp}-ready.signal`)
  const stopPath = join(outputDir, `process-start-${safeStamp}-stop.signal`)
  for (const path of [eventsPath, readyPath, stopPath]) rmSync(path, { force: true })
  const sourceIdentifier = `DevHubR9ProcessStart_${process.pid}_${Date.now()}`
  const watcher = spawnHiddenPowershell(`
$ErrorActionPreference = 'Stop'
$sourceIdentifier = ${powershellLiteral(sourceIdentifier)}
$stopSourceIdentifier = $sourceIdentifier + '_Stop'
$sequence = 0
Set-Content -LiteralPath ${powershellLiteral(eventsPath)} -Value $null -Encoding UTF8
function Write-ProcessLifecycleEvent {
  param([System.Management.Automation.PSEventArgs]$EventRecord)
  $item = $EventRecord.SourceEventArgs.NewEvent
  $rawPayload = [ordered]@{}
  foreach ($propertyName in @('ParentProcessID', 'SessionID')) {
    $property = $item.CimInstanceProperties[$propertyName]
    $value = $null
    if ($null -ne $property) { $value = $property.Value }
    $projected = [ordered]@{
      present = $null -ne $property
      isNull = $null -eq $value
      cimType = $null
      clrType = $null
      rawValue = $null
    }
    if ($null -ne $property) { $projected.cimType = [string]$property.CimType }
    if ($null -ne $value) { $projected.clrType = $value.GetType().FullName; $projected.rawValue = $value }
    $rawPayload[$propertyName] = $projected
  }
  $observedAt = [DateTime]::UtcNow
  $eventTimeUtc = $observedAt.ToString('o')
  $eventTimeSource = 'observed-fallback'
  try {
    if ($null -ne $item.TIME_CREATED) {
      $eventTimeUtc = [DateTime]::FromFileTimeUtc([int64]$item.TIME_CREATED).ToString('o')
      $eventTimeSource = 'native-filetime'
    }
  } catch {
    $eventTimeUtc = $observedAt.ToString('o')
  }
  $eventKind = if ($EventRecord.SourceIdentifier -ceq $sourceIdentifier) { 'start' } elseif ($EventRecord.SourceIdentifier -ceq $stopSourceIdentifier) { 'stop' } else { throw 'Foreign process lifecycle event source' }
  $script:sequence++
  [ordered]@{
    rawPayload = $rawPayload
    eventKind = $eventKind
    sequence = $script:sequence
    eventTimeSource = $eventTimeSource
    observedAt = $observedAt.ToString('o')
    eventTimeUtc = $eventTimeUtc
    processId = [int]$item.ProcessID
    parentProcessId = [int]$item.ParentProcessID
    processName = [string]$item.ProcessName
    sessionId = [int]$item.SessionID
  } | ConvertTo-Json -Depth 4 -Compress | Add-Content -LiteralPath ${powershellLiteral(eventsPath)} -Encoding UTF8
  Remove-Event -EventIdentifier $EventRecord.EventIdentifier -ErrorAction SilentlyContinue
}
try {
  Register-CimIndicationEvent -Namespace 'root/cimv2' -ClassName Win32_ProcessStartTrace -SourceIdentifier $sourceIdentifier -ErrorAction Stop | Out-Null
  $startRegisteredAtUtc = [DateTime]::UtcNow.ToString('o')
  Register-CimIndicationEvent -Namespace 'root/cimv2' -ClassName Win32_ProcessStopTrace -SourceIdentifier $stopSourceIdentifier -ErrorAction Stop | Out-Null
  $stopRegisteredAtUtc = [DateTime]::UtcNow.ToString('o')
  [ordered]@{ startRegisteredAtUtc = $startRegisteredAtUtc; stopRegisteredAtUtc = $stopRegisteredAtUtc } | ConvertTo-Json -Compress | Set-Content -LiteralPath ${powershellLiteral(`${readyPath}.pending`)} -Encoding UTF8
  Move-Item -LiteralPath ${powershellLiteral(`${readyPath}.pending`)} -Destination ${powershellLiteral(readyPath)} -ErrorAction Stop
  while ($true) {
    $eventRecord = Wait-Event -Timeout 1
    if ($null -ne $eventRecord) {
      Write-ProcessLifecycleEvent -EventRecord $eventRecord
    }
    if (-not (Test-Path -LiteralPath ${powershellLiteral(stopPath)})) { continue }
    while ($true) {
      $pending = Get-Event -ErrorAction SilentlyContinue | Where-Object { $_.SourceIdentifier -in @($sourceIdentifier, $stopSourceIdentifier) } | Sort-Object EventIdentifier | Select-Object -First 1
      if ($null -eq $pending) { break }
      Write-ProcessLifecycleEvent -EventRecord $pending
    }
    break
  }
} finally {
  Unregister-Event -SourceIdentifier $sourceIdentifier -ErrorAction SilentlyContinue
  Unregister-Event -SourceIdentifier $stopSourceIdentifier -ErrorAction SilentlyContinue
  Get-Event -SourceIdentifier $sourceIdentifier -ErrorAction SilentlyContinue | Remove-Event -ErrorAction SilentlyContinue
  Get-Event -SourceIdentifier $stopSourceIdentifier -ErrorAction SilentlyContinue | Remove-Event -ErrorAction SilentlyContinue
}
exit 0
`)
  if (!watcher.child.pid) {
    throw new Error(watcher.log.spawnError || 'process-start watcher has no pid')
  }
  let lifecycleSubscriptions
  try {
    await waitForFile(readyPath, PROCESS_START_WATCHER_TIMEOUT_MS)
    lifecycleSubscriptions = JSON.parse(readFileSync(readyPath, 'utf8').replace(/^\uFEFF/u, ''))
    if (!validInventoryUtc(lifecycleSubscriptions?.startRegisteredAtUtc, 7)
      || !validInventoryUtc(lifecycleSubscriptions?.stopRegisteredAtUtc, 7)) throw new Error('process lifecycle subscription receipt is invalid')
  } catch (error) {
    let stopSignalError = null
    try { writeFileSync(stopPath, 'stop\n', 'utf8') } catch (stopError) { stopSignalError = String(stopError.message ?? stopError) }
    const cleanup = { ...await settleOwnedChild(watcher.child), stopSignalError }
    writeFileSync(join(outputDir, `process-start-${safeStamp}-startup-cleanup.json`), JSON.stringify(cleanup, null, 2))
    if (!cleanup.complete) throw new AggregateError([error, new Error(`cleanup-incomplete:${JSON.stringify(cleanup)}`)], 'watcher startup failed and cleanup incomplete')
    throw error
  }
  return {
    ...watcher,
    eventsPath,
    readyPath,
    stopPath,
    sourceIdentifier,
    lifecycleSubscriptions,
    readyAt: new Date().toISOString()
  }
}

function readJsonLines(filePath) {
  if (!existsSync(filePath)) return []
  const events = []
  for (const line of readFileSync(filePath, 'utf8').replace(/^\uFEFF/u, '').split(/\r?\n/u)) {
    if (line.trim().length === 0) continue
    try {
      events.push(JSON.parse(line))
    } catch {
      events.push({ parseError: true, raw: line })
    }
  }
  return events
}

async function stopProcessStartWatcher(watcher) {
  await delay(PROCESS_START_WATCHER_DRAIN_MS)
  let stopSignalError = null
  try { writeFileSync(watcher.stopPath, 'stop\n', 'utf8') } catch (error) { stopSignalError = String(error.message ?? error) }
  const cleanup = { ...await settleOwnedChild(watcher.child), stopSignalError }
  writeFileSync(`${watcher.eventsPath}.cleanup.json`, JSON.stringify(cleanup, null, 2))
  const exit = requireCompleteCleanup(cleanup).exit ?? { exitCode: watcher.child.exitCode, signal: watcher.child.signalCode }
  return {
    exit,
    events: readJsonLines(watcher.eventsPath),
    lifecycleSubscriptions: watcher.lifecycleSubscriptions ?? null,
    readyAt: watcher.readyAt ?? null,
    eventsPath: watcher.eventsPath,
    eventsSizeBytes: statSync(watcher.eventsPath).size,
    eventsSha256: sha256File(watcher.eventsPath),
    stdoutTail: watcher.log.stdout,
    stderrTail: watcher.log.stderr
  }
}

function validateWatcherRawTupleField(field, castValue, requireValue = false) {
  if (!field || typeof field !== 'object' || Array.isArray(field) || Object.keys(field).length !== 5
    || !['present', 'isNull', 'cimType', 'clrType', 'rawValue'].every(key => Object.hasOwn(field, key))
    || typeof field.present !== 'boolean' || typeof field.isNull !== 'boolean') return false
  if (!field.present) return !requireValue && field.isNull === true && field.cimType === null
    && field.clrType === null && field.rawValue === null && castValue === 0
  if (field.cimType !== 'UInt32') return false
  if (field.isNull) return !requireValue && field.clrType === null && field.rawValue === null && castValue === 0
  return field.clrType === 'System.UInt32' && Number.isInteger(field.rawValue) && field.rawValue >= 0
    && field.rawValue <= 0xffffffff && field.rawValue === castValue
}

function watcherStopTupleEvidence(start, stop) {
  if (!start || !stop || start.eventKind !== 'start' || stop.eventKind !== 'stop'
    || start.processId !== stop.processId || start.processName !== stop.processName) return null
  const exactTuple = stop.parentProcessId === start.parentProcessId && stop.sessionId === start.sessionId
  if (!Object.hasOwn(start, 'rawPayload') && !Object.hasOwn(stop, 'rawPayload')) return exactTuple ? 'exact-legacy-tuple' : null
  // Native zero is available data, not a null cast and not a matching parent/session tuple.
  // It grants no exit proof by itself: the caller still needs the full unique lifecycle and query.
  if (![start, stop].every(event => event.rawPayload && !Array.isArray(event.rawPayload)
    && Object.keys(event.rawPayload).length === 2
    && ['ParentProcessID', 'SessionID'].every(key => Object.hasOwn(event.rawPayload, key))
    && validateWatcherRawTupleField(event.rawPayload.ParentProcessID, event.parentProcessId, true)
    && validateWatcherRawTupleField(event.rawPayload.SessionID, event.sessionId, true))) return null
  if (exactTuple) return 'exact-typed-tuple'
  return stop.parentProcessId === 0 && stop.sessionId === 0 ? 'native-zero-stop-tuple-non-authoritative' : null
}

function validateWatcherLifecycleEvents(events) {
  return Array.isArray(events) && events.every((event, index) => event && !Array.isArray(event)
    && Object.keys(event).length === (Object.hasOwn(event, 'rawPayload') ? 10 : 9) && ['eventKind', 'sequence', 'eventTimeSource', 'observedAt', 'eventTimeUtc', 'processId', 'parentProcessId', 'processName', 'sessionId'].every(key => Object.hasOwn(event, key))
    && event.sequence === index + 1 && ['start', 'stop'].includes(event.eventKind) && event.eventTimeSource === 'native-filetime'
    && Number.isInteger(event.processId) && event.processId > 0 && event.processId <= 0xffffffff
    && Number.isInteger(event.parentProcessId) && event.parentProcessId >= 0 && event.parentProcessId <= 0xffffffff
    && Number.isInteger(event.sessionId) && event.sessionId >= 0 && event.sessionId <= 0xffffffff
    && typeof event.processName === 'string' && event.processName.trim().length > 0
    && (!Object.hasOwn(event, 'rawPayload') || event.rawPayload && !Array.isArray(event.rawPayload)
      && Object.keys(event.rawPayload).length === 2
      && ['ParentProcessID', 'SessionID'].every(key => Object.hasOwn(event.rawPayload, key))
      && validateWatcherRawTupleField(event.rawPayload.ParentProcessID, event.parentProcessId, event.eventKind === 'start')
      && validateWatcherRawTupleField(event.rawPayload.SessionID, event.sessionId, event.eventKind === 'start'))
    && validInventoryUtc(event.eventTimeUtc, 7) && validInventoryUtc(event.observedAt, 7)
    && event.eventTimeUtc <= event.observedAt && (index === 0 || event.observedAt >= events[index - 1].observedAt))
}

function validateWatcherLifecycle(watcherResult) {
  const subscriptions = watcherResult?.lifecycleSubscriptions
  // The parent acknowledgement is millisecond precision; only its upper bound can contain native fractions.
  const readyUpper = validInventoryUtc(watcherResult?.readyAt, 3) ? watcherResult.readyAt.replace(/\.(\d{3})Z$/u, '.$19999Z') : null
  return subscriptions && !Array.isArray(subscriptions) && Object.keys(subscriptions).length === 2
    && validInventoryUtc(subscriptions.startRegisteredAtUtc, 7) && validInventoryUtc(subscriptions.stopRegisteredAtUtc, 7)
    && subscriptions.startRegisteredAtUtc <= subscriptions.stopRegisteredAtUtc && readyUpper && subscriptions.stopRegisteredAtUtc <= readyUpper
    && watcherResult.exit?.exitCode === 0 && watcherResult.exit?.signal === null
    && validateWatcherLifecycleEvents(watcherResult.events)
}

function currentBaselineLifecycleConsistent(current, watcherResult, queryStart, traceStart) {
  if (!validInventoryUtc(current?.creationTimeUtc, 7) || !validInventoryUtc(queryStart, 7) || !validInventoryUtc(traceStart, 7)
    || current.creationTimeUtc > queryStart || queryStart > traceStart || !Array.isArray(watcherResult?.events)) return false
  // Delivery order is not native lifecycle order. A stop after this exact birth contradicts
  // the sampled current generation, including a pre-query stop delivered before a late start.
  const currentEvents = watcherResult.events.filter(event => event.processId === current.processId
    && event.eventTimeUtc >= current.creationTimeUtc && event.eventTimeUtc < traceStart)
  const starts = currentEvents.filter(event => event.eventKind === 'start')
  return starts.length <= 1 && !currentEvents.some(event => event.eventKind === 'stop' || event.observedAt >= queryStart)
    && (current.creationTimeUtc < watcherResult.lifecycleSubscriptions.startRegisteredAtUtc || starts.length === 1)
}

function reconcilePreTraceStart(event, baselineSample, watcherResult, traceWindow, generationInventory) {
  if (!validateWatcherLifecycle(watcherResult) || event.eventKind !== 'start') return null
  const seven = value => validInventoryUtc(value, 3) ? value.replace(/\.(\d{3})Z$/u, '.$10000Z') : null
  const queryStart = seven(baselineSample.query?.startedAt)
  const queryEnd = seven(baselineSample.query?.completedAt)
  const traceStart = seven(traceWindow?.startedAt)
  const subscriptions = watcherResult.lifecycleSubscriptions
  if (!queryStart || !queryEnd || !traceStart || queryStart >= queryEnd || queryEnd >= traceStart
    || event.eventTimeUtc <= subscriptions.stopRegisteredAtUtc || event.observedAt >= queryStart) return null
  const pidEvents = watcherResult.events.filter(row => row.processId === event.processId)
  const stop = pidEvents.find(row => row.eventKind === 'stop')
  // Bind the exit to this sample's complete projection, not a cached/foreign membership map.
  const observation = generationInventory?.valid === true ? validateObservedGenerationInventory(baselineSample).byPid.get(event.processId) : null
  const stopTupleEvidence = watcherStopTupleEvidence(event, stop)
  if (pidEvents.length === 2 && pidEvents[0] === event && stop && stop.sequence > event.sequence
    && stopTupleEvidence
    && event.eventTimeUtc < stop.eventTimeUtc && event.observedAt < stop.observedAt && stop.observedAt < queryStart
    && observation?.present === false && observation.process === null) {
    return { kind: 'pretrace-exit', processId: event.processId, startEventAtUtc: event.eventTimeUtc,
      stopEventAtUtc: stop.eventTimeUtc, startObservedAtUtc: event.observedAt, stopObservedAtUtc: stop.observedAt,
      absenceQueryStartedAt: baselineSample.query.startedAt, absenceQueryCompletedAt: baselineSample.query.completedAt, stopTupleEvidence }
  }
  const current = baselineSample.processes.find(row => row.processId === event.processId)
  // This covers the independently sampled current generation, not a birth inferred from the start.
  // Any separate old start remains unresolved; query-start-to-trace gaps and late deliveries reject.
  const epochEvents = current ? pidEvents.filter(row => row.eventTimeUtc >= current.creationTimeUtc && row.eventTimeUtc < traceStart) : []
  if (current && current.parentProcessId === event.parentProcessId && current.name === event.processName
    && current.creationTimeUtc <= event.eventTimeUtc && current.creationTimeUtc <= queryStart
    && currentBaselineLifecycleConsistent(current, watcherResult, queryStart, traceStart)
    && epochEvents.length === 1 && epochEvents[0] === event) {
    return { kind: 'current-baseline-coverage', processId: current.processId, creationTimeUtc: current.creationTimeUtc,
      evidence: 'complete-native-baseline-generation-not-event-derived-birth', queryStartedAt: baselineSample.query.startedAt,
      queryCompletedAt: baselineSample.query.completedAt, traceStartedAt: traceWindow.startedAt }
  }
  return null
}

function buildProcessLineageEvidence(rootProcessId, baselineSample, samples, watcherResult, traceWindow, preparationSamples = [baselineSample]) {
  const baselineProcessIds = normalizedProcessIds(baselineSample?.processIds)
  const baselineProcessIdSet = new Set(baselineProcessIds)
  const baselineProcesses = Array.isArray(baselineSample?.processes) ? baselineSample.processes : []
  const baselineProcessById = new Map(
    baselineProcesses.map(processRow => [Number(processRow.processId), processRow])
  )
  const finalSample = samples.at(-1)
  const finalProcesses = Array.isArray(finalSample?.processes) ? finalSample.processes : []
  const finalByPid = new Map(finalProcesses.map(processRow => [Number(processRow.processId), processRow]))
  const missingBaselineProcessIds = baselineProcessIds.filter(pid => !finalByPid.has(pid))
  const sampledProcessIdsStable = samples.length >= 2 &&
    samples.every(sample => sample.error === null && sameProcessIds(sample.processIds, baselineProcessIds))
  const watcherRowsValid = watcherResult.events.every(event =>
    event &&
    event.parseError !== true &&
    Number.isInteger(Number(event.processId)) &&
    Number.isInteger(Number(event.parentProcessId)) &&
    typeof event.processName === 'string' &&
    event.processName.trim().length > 0 &&
    typeof event.observedAt === 'string' &&
    Number.isFinite(Date.parse(event.observedAt)) &&
    typeof event.eventTimeUtc === 'string' &&
    Number.isFinite(Date.parse(event.eventTimeUtc))
    && (event.eventKind === undefined || ['start', 'stop'].includes(event.eventKind))
  )
  const startEvents = watcherResult.events.filter(event => event?.eventKind !== 'stop')
  const hasLifecycleSubscriptions = watcherResult.lifecycleSubscriptions !== undefined && watcherResult.lifecycleSubscriptions !== null
  const lifecycleValid = hasLifecycleSubscriptions && validateWatcherLifecycle(watcherResult)
  const baselineInventory = validateProcessTreeInventory(baselineSample, rootProcessId)
  const baselineIdentitiesValid = baselineInventory.valid && baselineProcesses.length === baselineProcessIds.length &&
    baselineProcesses.every(processRow =>
      Number.isInteger(Number(processRow.processId)) &&
      baselineProcessIdSet.has(Number(processRow.processId)) &&
      typeof processRow.name === 'string' &&
      processRow.name.length > 0 &&
      typeof processRow.creationTimeUtc === 'string' &&
      Number.isFinite(Date.parse(processRow.creationTimeUtc))
    )

  const sampleRowsValid = samples.length >= 2 && samples.every(sample => {
    const processIds = normalizedProcessIds(sample?.processIds)
    const processes = Array.isArray(sample?.processes) ? sample.processes : []
    return validateProcessTreeInventory(sample, rootProcessId, baselineInventory.rootIdentity).valid && sample?.error === null &&
      sample.rootPid === rootProcessId &&
      typeof sample.ts === 'string' &&
      Number.isFinite(Date.parse(sample.ts)) &&
      processIds.length === sample.processIds.length &&
      processIds.includes(rootProcessId) &&
      processes.length === processIds.length &&
      processes.every(processRow =>
        processRow &&
        Number.isInteger(Number(processRow.processId)) &&
        processIds.includes(Number(processRow.processId)) &&
        Number.isInteger(Number(processRow.parentProcessId)) &&
        Number(processRow.parentProcessId) >= 0 &&
        typeof processRow.name === 'string' &&
        processRow.name.trim().length > 0 &&
        typeof processRow.creationTimeUtc === 'string' &&
        Number.isFinite(Date.parse(processRow.creationTimeUtc))
      )
  })
  const sampledProcessIds = normalizedProcessIds(
    samples.flatMap(sample => Array.isArray(sample?.processIds) ? sample.processIds : [])
  )
  const traceStartedAtMs = Date.parse(traceWindow?.startedAt ?? '')
  const traceEndedAtMs = Date.parse(traceWindow?.endedAt ?? '')
  const traceWindowValid = Number.isFinite(traceStartedAtMs) &&
    Number.isFinite(traceEndedAtMs) &&
    traceEndedAtMs >= traceStartedAtMs
  const eventTimeMs = event => {
    const recordedMs = Date.parse(event?.eventTimeUtc ?? '')
    const observedMs = Date.parse(event?.observedAt ?? '')
    if (Number.isFinite(recordedMs) &&
        Number.isFinite(observedMs) &&
        Math.abs(recordedMs - observedMs) <= 60_000) {
      return recordedMs
    }
    return observedMs
  }
  const queryStartedAtMs = Date.parse(baselineSample?.query?.startedAt ?? '')
  const queryCompletedAtMs = Date.parse(baselineSample?.query?.completedAt ?? '')
  const watcherReadyAtMs = Date.parse(watcherResult.readyAt ?? '')
  const preparationInventoriesValid = Array.isArray(preparationSamples) && preparationSamples.length > 0 &&
    preparationSamples.every(sample => validateProcessTreeInventory(sample, rootProcessId, baselineInventory.rootIdentity).valid &&
      (sample.observedGenerationInventory === undefined || validateObservedGenerationInventory(sample).valid))
  const preparationProcesses = (Array.isArray(preparationSamples) ? preparationSamples : [])
    .flatMap(sample => Array.isArray(sample?.processes) ? sample.processes : [])
  const preparationGenerations = new Map()
  for (const sample of Array.isArray(preparationSamples) ? preparationSamples : []) {
    for (const row of Array.isArray(sample?.processes) ? sample.processes : []) {
      const key = `${row.processId}/${row.creationTimeUtc}`
      const previous = preparationGenerations.get(key)
      const completedAt = sample?.query?.completedAt ?? ''
      preparationGenerations.set(key, {
        row,
        firstObservedQueryCompletedAt: previous && previous.firstObservedQueryCompletedAt < completedAt
          ? previous.firstObservedQueryCompletedAt : completedAt,
        lastObservedQueryCompletedAt: previous && previous.lastObservedQueryCompletedAt > completedAt
          ? previous.lastObservedQueryCompletedAt : completedAt,
        identityConsistent: !previous || previous.identityConsistent &&
          previous.row.parentProcessId === row.parentProcessId && previous.row.name === row.name
      })
    }
  }
  const hasGenerationProjection = baselineSample?.observedGenerationInventory !== undefined
  const generationInventory = hasGenerationProjection ? validateObservedGenerationInventory(baselineSample) : null
  const generationEvidenceValid = generationInventory?.valid === true &&
    baselineSample.observedGenerationInventory.requestedProcessIds.every(pid => Array.from(preparationGenerations.values())
      .some(generation => generation.row.processId === pid &&
        Date.parse(generation.firstObservedQueryCompletedAt) <= queryStartedAtMs)
      || lifecycleValid && startEvents.some(event => event.processId === pid && Date.parse(event.observedAt) < queryStartedAtMs))
  const resolvedPreparationGenerations = []
  // An ancestry omission is not exit. Only explicit full-table PID membership from this same
  // completed query can bound a previously observed generation's absence before trace.
  const unresolvedPreparationProcessIds = normalizedProcessIds(Array.from(preparationGenerations.values()).filter(generation => {
    const { row } = generation
    const baselineRow = baselineProcessById.get(row?.processId)
    if (!generation.identityConsistent) return true
    if (baselineRow && row.creationTimeUtc === baselineRow.creationTimeUtc &&
        row.parentProcessId === baselineRow.parentProcessId && row.name === baselineRow.name) return false
    if (!preparationInventoriesValid || !generationEvidenceValid || row.processId === rootProcessId ||
        Date.parse(generation.lastObservedQueryCompletedAt) >= queryStartedAtMs || queryCompletedAtMs >= traceStartedAtMs) return true
    const observation = generationInventory.byPid.get(row.processId)
    const outcome = observation?.present === false ? 'absent'
      : observation?.present === true && observation.process.creationTimeUtc > row.creationTimeUtc &&
        Date.parse(observation.process.creationTimeUtc) > Date.parse(generation.lastObservedQueryCompletedAt) ? 'reused' : null
    if (!outcome) return true
    resolvedPreparationGenerations.push({
      processId: row.processId,
      creationTimeUtc: row.creationTimeUtc,
      outcome,
      lastObservedQueryCompletedAt: generation.lastObservedQueryCompletedAt,
      absenceQueryStartedAt: baselineSample.query.startedAt,
      absenceQueryCompletedAt: baselineSample.query.completedAt,
      replacementCreationTimeUtc: observation.process?.creationTimeUtc ?? null
    })
    return false
  }).map(generation => generation.row.processId))
  const handoffTimingKnown = baselineInventory.valid && traceWindowValid && watcherRowsValid &&
    (!hasLifecycleSubscriptions || lifecycleValid) &&
    preparationInventoriesValid && (!hasGenerationProjection || generationEvidenceValid) &&
    Number.isFinite(watcherReadyAtMs) && watcherReadyAtMs <= queryStartedAtMs &&
    queryStartedAtMs <= queryCompletedAtMs && queryCompletedAtMs <= traceStartedAtMs
  // Conservative reconciliation only: no pre-trace event timestamp is promoted to a CIM birth.
  // Include delayed/ambiguous deliveries and pre-query parent starts; a start-only watcher cannot
  // prove a missing generation exited before trace or that a baseline PID was not replaced.
  // readyAt is the parent's acknowledgement, not the watcher subscription boundary; it cannot
  // exclude starts already recorded before that acknowledgement.
  const preTraceEvents = handoffTimingKnown ? startEvents.filter(event =>
    Math.min(Date.parse(event.eventTimeUtc), Date.parse(event.observedAt)) < traceStartedAtMs
  ) : []
  const possibleTargetPids = new Set([...baselineProcessIds, ...normalizedProcessIds(preparationProcesses.map(row => row?.processId))])
  let addedPossibleTarget
  do {
    addedPossibleTarget = false
    for (const event of preTraceEvents) {
      if (possibleTargetPids.has(Number(event.parentProcessId)) && !possibleTargetPids.has(Number(event.processId))) {
        possibleTargetPids.add(Number(event.processId))
        addedPossibleTarget = true
      }
    }
  } while (addedPossibleTarget)
  const resolvedPreTraceExits = []
  const currentBaselineCoverage = []
  const unresolvedHandoffEvents = preTraceEvents.filter(event => {
    if (!possibleTargetPids.has(Number(event.processId))) return false
    const resolved = reconcilePreTraceStart(event, baselineSample, watcherResult, traceWindow, generationInventory)
    if (!resolved) return true
    if (resolved.kind === 'pretrace-exit') resolvedPreTraceExits.push(resolved)
    else currentBaselineCoverage.push(resolved)
    return false
  })
  const lifecycleQueryStart = validInventoryUtc(baselineSample?.query?.startedAt, 3) ? baselineSample.query.startedAt.replace(/\.(\d{3})Z$/u, '.$10000Z') : null
  const lifecycleTraceStart = validInventoryUtc(traceWindow?.startedAt, 3) ? traceWindow.startedAt.replace(/\.(\d{3})Z$/u, '.$10000Z') : null
  const baselineLifecycleGapProcessIds = lifecycleValid ? normalizedProcessIds(baselineProcesses.filter(row =>
    !currentBaselineLifecycleConsistent(row, watcherResult, lifecycleQueryStart, lifecycleTraceStart)
  ).map(row => row.processId)) : []
  const handoffKnown = handoffTimingKnown && unresolvedPreparationProcessIds.length === 0 && unresolvedHandoffEvents.length === 0
    && baselineLifecycleGapProcessIds.length === 0
  const baselineHandoff = {
    status: handoffKnown ? 'known' : 'handoff-unknown',
    passed: handoffKnown,
    preparationInventoriesValid,
    generationEvidenceValid,
    resolvedPreparationGenerations,
    resolvedPreTraceExits,
    currentBaselineCoverage,
    lifecycleValid,
    baselineLifecycleGapProcessIds,
    unresolvedPreparationProcessIds,
    queryStartedAt: baselineSample?.query?.startedAt ?? null,
    queryCompletedAt: baselineSample?.query?.completedAt ?? null,
    watcherReadyAt: watcherResult.readyAt ?? null,
    traceStartedAt: traceWindow?.startedAt ?? null,
    preTraceObservedStartCount: preTraceEvents.length,
    unresolvedTargetStartCount: unresolvedHandoffEvents.length,
    unresolvedProcessIds: normalizedProcessIds([
      ...unresolvedPreparationProcessIds, ...unresolvedHandoffEvents.map(event => event.processId), ...baselineLifecycleGapProcessIds
    ])
  }
  const windowEvents = watcherRowsValid && traceWindowValid
    ? startEvents.filter(event => {
        const timestampMs = eventTimeMs(event)
        return Number.isFinite(timestampMs) &&
          timestampMs >= traceStartedAtMs &&
          timestampMs <= traceEndedAtMs
      }).sort((left, right) => eventTimeMs(left) - eventTimeMs(right))
    : []
  const sampledTargetObservations = samples.flatMap(sample => {
    const observedAtMs = Date.parse(sample?.ts ?? '')
    return (Array.isArray(sample?.processes) ? sample.processes : []).map(processRow => ({
      processId: Number(processRow.processId),
      parentProcessId: Number(processRow.parentProcessId),
      processName: String(processRow.name ?? ''),
      creationTimeUtc: processRow.creationTimeUtc,
      creationTimeMs: Date.parse(processRow.creationTimeUtc ?? ''),
      observedAt: sample.ts,
      observedAtMs
    }))
  }).filter(observation =>
    Number.isInteger(observation.processId) &&
    Number.isInteger(observation.parentProcessId) &&
    Number.isFinite(observation.creationTimeMs) &&
    Number.isFinite(observation.observedAtMs)
  )
  const sampledIdentityMatchesEvent = event => {
    const timestampMs = eventTimeMs(event)
    return sampledTargetObservations.some(observation =>
      observation.processId === Number(event.processId) &&
      observation.parentProcessId === Number(event.parentProcessId) &&
      observation.processName.toLowerCase() === String(event.processName).toLowerCase() &&
      Math.abs(observation.creationTimeMs - timestampMs) <= 2_000
    )
  }

  const rawAttributionIntervals = []
  const activeTargetByPid = new Map(baselineProcessIds.map(pid => [pid, true]))
  const activeTargetIntervalByPid = new Map(
    baselineProcessIds.map(pid => [pid, { startMs: traceStartedAtMs, source: 'baseline' }])
  )
  const startedDescendants = []
  const nonLineageEvents = []
  const targetPidReuseEvents = []
  const everTargetProcessIds = new Set(baselineProcessIds)
  const closeTargetInterval = (processId, endMs) => {
    const active = activeTargetIntervalByPid.get(processId)
    if (active && endMs > active.startMs) {
      rawAttributionIntervals.push({ processId, startMs: active.startMs, endMs, source: active.source })
    }
    activeTargetIntervalByPid.delete(processId)
  }

  for (const event of windowEvents) {
    const processId = Number(event.processId)
    const parentProcessId = Number(event.parentProcessId)
    const timestampMs = eventTimeMs(event)
    const previousInstanceWasTarget = activeTargetByPid.get(processId) === true
    closeTargetInterval(processId, timestampMs)
    const sampledTargetIdentity = sampledIdentityMatchesEvent(event)
    const targetParentActive = activeTargetByPid.get(parentProcessId) === true
    const targetInstance = sampledTargetIdentity || targetParentActive
    activeTargetByPid.set(processId, targetInstance)
    if (targetInstance) {
      if (previousInstanceWasTarget || everTargetProcessIds.has(processId)) {
        targetPidReuseEvents.push(event)
      }
      everTargetProcessIds.add(processId)
      activeTargetIntervalByPid.set(processId, {
        startMs: timestampMs,
        source: sampledTargetIdentity ? 'sample-and-watcher' : 'watcher-parent-lineage'
      })
      startedDescendants.push(event)
    } else {
      nonLineageEvents.push(event)
    }
  }
  for (const [processId] of activeTargetIntervalByPid) {
    closeTargetInterval(processId, traceEndedAtMs)
  }

  // Repeated target starts are not per-generation proof. Even two retained CIM births
  // cannot bind the starts/stops merely by their count, PID/name or a time tolerance.
  // Keep the original reuse observations, but refuse unbound target-generation intervals.
  const nativeTargetIdentities = [
    ...baselineProcesses.map(row => ({ processId: row.processId, parentProcessId: row.parentProcessId,
      processName: row.name, creationTimeUtc: row.creationTimeUtc })),
    ...sampledTargetObservations
  ]
  const sampledNativeIdentitiesByPid = new Map()
  for (const observation of nativeTargetIdentities) {
    const identities = sampledNativeIdentitiesByPid.get(observation.processId) ?? new Set()
    identities.add(`${observation.creationTimeUtc}/${observation.parentProcessId}/${observation.processName}`)
    sampledNativeIdentitiesByPid.set(observation.processId, identities)
  }
  // TIME_CREATED is notification generation, not birth. A single unqueried short-lived
  // branch can finish before its start is delivered; later literal absence cannot fill its head.
  // Keep late possible starts too: notification-after-trace does not prove birth-after-trace.
  const possibleObservedTargetPids = new Set([...possibleTargetPids, ...sampledProcessIds])
  let addedObservedTarget
  do {
    addedObservedTarget = false
    for (const event of startEvents) {
      if (possibleObservedTargetPids.has(event.parentProcessId) && !possibleObservedTargetPids.has(event.processId)) {
        possibleObservedTargetPids.add(event.processId)
        addedObservedTarget = true
      }
    }
  } while (addedObservedTarget)
  const traceStartSeven = validInventoryUtc(traceWindow?.startedAt, 3) ? traceWindow.startedAt.replace(/\.(\d{3})Z$/u, '.$10000Z') : null
  const traceEndSeven = validInventoryUtc(traceWindow?.endedAt, 3) ? traceWindow.endedAt.replace(/\.(\d{3})Z$/u, '.$10000Z') : null
  const possibleTraceTargetStarts = startEvents.filter(event => possibleObservedTargetPids.has(event.processId)
    && validInventoryUtc(event.eventTimeUtc, 7) && traceStartSeven && event.eventTimeUtc >= traceStartSeven)
  const unboundWatcherTargetStarts = possibleTraceTargetStarts.filter(event => !nativeTargetIdentities.some(identity =>
    identity.processId === event.processId && identity.parentProcessId === event.parentProcessId && identity.processName === event.processName
    && validInventoryUtc(identity.creationTimeUtc, 7) && identity.creationTimeUtc <= event.eventTimeUtc))
  const possibleTraceStartCounts = new Map()
  for (const event of possibleTraceTargetStarts) possibleTraceStartCounts.set(event.processId, (possibleTraceStartCounts.get(event.processId) ?? 0) + 1)
  const repeatedPossibleTraceStartPids = Array.from(possibleTraceStartCounts).filter(([, count]) => count > 1).map(([pid]) => pid)
  const resurrectedOldNativePids = nativeTargetIdentities.filter(identity => resolvedPreparationGenerations.some(old =>
    old.processId === identity.processId && old.creationTimeUtc === identity.creationTimeUtc)).map(identity => identity.processId)
  const targetGenerationAttributionUnknownProcessIds = normalizedProcessIds([
    ...targetPidReuseEvents.map(event => event.processId),
    ...Array.from(sampledNativeIdentitiesByPid).filter(([, identities]) => identities.size > 1).map(([pid]) => pid),
    ...unboundWatcherTargetStarts.map(event => event.processId), ...repeatedPossibleTraceStartPids, ...resurrectedOldNativePids
  ])
  const unknownTargetGenerationPids = new Set(targetGenerationAttributionUnknownProcessIds)
  const targetGenerationAttributionKnown = targetGenerationAttributionUnknownProcessIds.length === 0
  for (const observation of sampledTargetObservations) {
    // A sample.ts point inside a watcher interval does not cover the native birth head.
    // Retain the independent seven-fraction CIM lower bound, not TIME_CREATED as birth.
    const startMs = Math.max(traceStartedAtMs, observation.creationTimeMs)
    const endMs = traceEndedAtMs
    if (endMs > startMs) {
      rawAttributionIntervals.push({
        processId: observation.processId,
        startMs,
        nativeStartAt: observation.creationTimeMs >= traceStartedAtMs ? observation.creationTimeUtc : traceWindow.startedAt,
        endMs,
        source: 'sample-native-birth-coverage',
        nativeGeneration: `${observation.creationTimeUtc}/${observation.parentProcessId}/${observation.processName}`
      })
    }
  }

  const mergedIntervals = []
  for (const interval of rawAttributionIntervals
    .filter(interval => interval.endMs > interval.startMs)
    .sort((left, right) => left.processId - right.processId || left.startMs - right.startMs)) {
    const previous = mergedIntervals.at(-1)
    if (previous &&
        previous.processId === interval.processId &&
        interval.startMs <= previous.endMs &&
        (!unknownTargetGenerationPids.has(interval.processId) ||
          previous.nativeGeneration !== undefined && previous.nativeGeneration === interval.nativeGeneration)) {
      previous.endMs = Math.max(previous.endMs, interval.endMs)
      if (interval.nativeStartAt && interval.startMs <= previous.startMs) previous.nativeStartAt = interval.nativeStartAt
      previous.source = previous.source === interval.source
        ? previous.source
        : 'merged-native-birth-and-watcher-coverage'
    } else {
      mergedIntervals.push({ ...interval })
    }
  }
  const temporalAttributionIntervals = mergedIntervals.map(interval => ({
    processId: interval.processId,
    startAt: interval.nativeStartAt ?? new Date(interval.startMs).toISOString(),
    endAt: new Date(interval.endMs).toISOString(),
    source: interval.source
  }))
  const lineageProcessIds = normalizedProcessIds(temporalAttributionIntervals.map(interval => interval.processId))
  const nonLineagePidReuseEvents = nonLineageEvents.filter(event =>
    lineageProcessIds.includes(Number(event.processId))
  )
  const utcSeven = value => validInventoryUtc(value, 7) ? value
    : validInventoryUtc(value, 3) ? value.replace(/\.(\d{3})Z$/u, '.$10000Z') : null
  const sampledNativeBirthCoverageValid = sampledTargetObservations.every(observation => {
    const birth = utcSeven(observation.creationTimeUtc), traceStart = utcSeven(traceWindow.startedAt)
    const observed = utcSeven(observation.observedAt), traceEnd = utcSeven(traceWindow.endedAt)
    if (!birth || !traceStart || !observed || !traceEnd) return false
    const requiredStart = birth > traceStart ? birth : traceStart
    const requiredEnd = observed < traceEnd ? observed : traceEnd
    if (requiredStart > requiredEnd) return false
    let coveredUntil = requiredStart
    for (const interval of temporalAttributionIntervals.filter(row => row.processId === observation.processId)) {
      const start = utcSeven(interval.startAt), end = utcSeven(interval.endAt)
      if (!start || !end || start > coveredUntil) continue
      if (end > coveredUntil) coveredUntil = end
    }
    return coveredUntil >= requiredEnd
  })
  const temporalAttributionIntervalsValid = targetGenerationAttributionKnown && sampledNativeBirthCoverageValid && temporalAttributionIntervals.length > 0 &&
    temporalAttributionIntervals.every((interval, index) => {
      const startMs = Date.parse(interval.startAt)
      const endMs = Date.parse(interval.endAt)
      const previous = temporalAttributionIntervals[index - 1]
      return Number.isInteger(interval.processId) &&
        lineageProcessIds.includes(interval.processId) &&
        Number.isFinite(startMs) &&
        Number.isFinite(endMs) &&
        startMs >= traceStartedAtMs &&
        endMs <= traceEndedAtMs &&
        endMs > startMs &&
        (!previous ||
          previous.processId !== interval.processId ||
          Date.parse(previous.endAt) <= startMs)
    })
  const sampledIdentityCoverageValid = sampledTargetObservations.every(observation =>
    temporalAttributionIntervals.some(interval =>
      interval.processId === observation.processId &&
      Date.parse(interval.startAt) <= observation.observedAtMs &&
      observation.observedAtMs < Date.parse(interval.endAt)
    )
  )
  const crossLineagePidReuseSafelyBounded = nonLineagePidReuseEvents.every(event =>
    !temporalAttributionIntervals.some(interval =>
      interval.processId === Number(event.processId) &&
      Date.parse(interval.startAt) <= eventTimeMs(event) &&
      eventTimeMs(event) < Date.parse(interval.endAt)
    )
  )
  const dynamicDescendantProcessIds = lineageProcessIds.filter(pid => !baselineProcessIdSet.has(pid))
  const sampledProcessIdsCoveredByLineage = sampledProcessIds.every(pid => lineageProcessIds.includes(pid))
  const rootBaselineIdentity = baselineProcessById.get(rootProcessId)
  const rootFinalIdentity = finalByPid.get(rootProcessId)
  const rootIdentityStable = Boolean(
    rootBaselineIdentity &&
    rootFinalIdentity &&
    rootBaselineIdentity.creationTimeUtc === rootFinalIdentity.creationTimeUtc
  )
  const nonLineagePidReuseDetected = nonLineagePidReuseEvents.length > 0
  const passed = Number.isInteger(rootProcessId) &&
    rootProcessId > 0 &&
    baselineProcessIds.length > 0 &&
    baselineProcessIds.includes(rootProcessId) &&
    baselineIdentitiesValid &&
    baselineHandoff.passed &&
    sampleRowsValid &&
    sampledProcessIdsCoveredByLineage &&
    rootIdentityStable &&
    traceWindowValid &&
    watcherResult.exit?.exitCode === 0 &&
    watcherResult.exit?.signal === null &&
    watcherRowsValid &&
    Number.isInteger(watcherResult.eventsSizeBytes) &&
    watcherResult.eventsSizeBytes > 0 &&
    typeof watcherResult.eventsSha256 === 'string' &&
    /^[a-f0-9]{64}$/u.test(watcherResult.eventsSha256) &&
    temporalAttributionIntervalsValid &&
    targetGenerationAttributionKnown &&
    sampledNativeBirthCoverageValid &&
    sampledIdentityCoverageValid &&
    crossLineagePidReuseSafelyBounded

  return {
    schemaVersion: 'devhub-zero-egress-process-lineage-v2',
    passed,
    stable: passed,
    rootProcessId,
    baselineProcessIds,
    traceAttributionProcessIds: lineageProcessIds,
    lineageProcessIds,
    baselineProcesses,
    sampleCount: samples.length,
    sampledProcessIdsStable,
    sampleRowsValid,
    sampledProcessIdsCoveredByLineage,
    sampledProcessIds,
    baselineIdentitiesValid,
    baselineHandoff,
    missingBaselineProcessIds,
    rootIdentityStable,
    pidReuseDetected: nonLineagePidReuseDetected,
    nonLineagePidReuseDetected,
    nonLineagePidReuseCount: nonLineagePidReuseEvents.length,
    nonLineagePidReuseEvents,
    crossLineagePidReuseSafelyBounded,
    targetPidReuseCount: targetPidReuseEvents.length,
    targetPidReuseEvents,
    targetGenerationAttributionKnown,
    targetGenerationAttributionUnknownProcessIds,
    unboundWatcherTargetStartCount: unboundWatcherTargetStarts.length,
    unboundWatcherTargetStartProcessIds: normalizedProcessIds(unboundWatcherTargetStarts.map(event => event.processId)),
    latePossibleTargetStartCount: possibleTraceTargetStarts.filter(event => traceEndSeven && event.eventTimeUtc > traceEndSeven).length,
    lateUnboundTargetStartCount: unboundWatcherTargetStarts.filter(event => traceEndSeven && event.eventTimeUtc > traceEndSeven).length,
    temporalAttributionRequired: true,
    temporalAttributionIntervalsValid,
    temporalAttributionIntervalCount: temporalAttributionIntervals.length,
    temporalAttributionIntervals,
    sampledIdentityCoverageValid,
    sampledNativeBirthCoverageValid,
    dynamicDescendantCount: dynamicDescendantProcessIds.length,
    dynamicDescendantProcessIds,
    processStartWatcher: {
      exitCode: watcherResult.exit?.exitCode ?? null,
      signal: watcherResult.exit?.signal ?? null,
      totalObservedProcessStartCount: startEvents.length,
      totalObservedProcessStopCount: watcherResult.events.filter(event => event?.eventKind === 'stop').length,
      lifecycleSubscriptions: watcherResult.lifecycleSubscriptions ?? null,
      traceWindowProcessStartCount: windowEvents.length,
      targetLineageProcessStartCount: startedDescendants.length,
      traceStartedAt: traceWindow?.startedAt ?? null,
      traceEndedAt: traceWindow?.endedAt ?? null,
      rowsValid: watcherRowsValid,
      eventsPath: watcherResult.eventsPath ?? null,
      eventsSizeBytes: watcherResult.eventsSizeBytes ?? null,
      eventsSha256: watcherResult.eventsSha256 ?? null,
      stdoutTail: watcherResult.stdoutTail,
      stderrTail: watcherResult.stderrTail
    },
    startedDescendantCount: startedDescendants.length,
    startedDescendants
  }
}

function startOwnedPktmonCounters(runCommand = run) {
  const start = runCommand('pktmon.exe', ['start', '--counters-only', '--comp', 'nics'], 15_000)
  if (!start.ok) throw new Error(`pktmon start failed: ${start.stderr || start.stdout}`)
  return true
}

async function runCapture(options) {
  if (options.nativeG5) return runNativeG5Capture(options, {
    registerOwnedChild, settleOwnedChild, spawnTarget, targetExitedOrFailed,
    isOwnedChild: child => ownedChildren.has(child), awaitOwnedChild: child => ownedChildSpawns.get(child),
    collectTargetProcessNetworkSample, validateProcessTreeInventory, waitForStableTargetProcessTree,
    readTargetDefaultOffPolicy, waitAndSampleTargetNetwork, runOwnedPolicyObserver, summarizeProcessNetworkSamples
  })
  if (!options.noCommand && !options.directLaunch) throw new Error('Direct --launch-json required before capture; legacy shell --command cannot establish owned target handle')
  recordProgress('capture-started', { command: options.command, durationSeconds: options.durationSeconds })
  const env = preflight()
  recordProgress('preflight-finished', { administrator: env.administrator?.isAdministrator === true, ready: env.ready })
  const capturedAt = new Date().toISOString()
  const safeStamp = capturedAt.replace(/[:.]/g, '-')
  const reportPath = options.reportPath ?? join(options.outputDir, `zero-egress-report-${safeStamp}.json`)

  if (!env.ready) {
    const report = {
      schemaVersion: 'devhub-zero-egress-capture-v1',
      generatedAt: capturedAt,
      hostPlatform: process.platform,
      proofKind: 'zero-egress-capture',
      allPassed: false,
      appScopedPassed: false,
      passed: false,
      blocked: true,
      reason: env.windows
        ? 'Administrator shell with pktmon, netsh, logman, tracerpt, auditpol, and Security-log access is required for a real 60-second authoritative Security/WFP capture.'
        : 'Windows pktmon and authoritative Security/WFP process attribution are required for this verifier.',
      durationSeconds: options.durationSeconds,
      command: options.command || null,
      globalPacketCount: null,
      globalPassed: false,
      maxPackets: options.maxPackets,
      packetCount: null,
      preflight: env,
      artifacts: {
        countersPath: null,
        reportPath
      },
      target: null,
      processEtw: null,
      processWfp: null,
      wfpAuditPolicy: null,
      processNetwork: null,
      processNetworkSamples: [],
      processSampleIntervalMs: options.processSampleIntervalMs,
      packetFields: [],
      requiredNextCommand: 'Open an Administrator Windows shell with pktmon, netsh, logman, tracerpt, and auditpol available, then run pnpm check:zero-egress-capture.',
      limitations: [
        'This blocked report records the current machine preflight state only.',
        'It does not replace the required 60-second dynamic-lineage-attributed Security/WFP capture around pnpm dev.',
        'Non-Administrator reports must remain blocked evidence, not pass evidence.'
      ]
    }
    writeJsonReport(reportPath, report, options)
    return report
  }

  mkdirSync(options.outputDir, { recursive: true })
  recordProgress('output-directory-ready', { outputDir: options.outputDir })
  const countersPath = join(options.outputDir, `pktmon-counters-${safeStamp}.json`)
  let startedPktmon = false
  let target = null
  let processEtw = null
  let processWfp = null
  let wfpAuditState = null
  let wfpAuditPolicy = null
  let processNetworkSamples = []
  const targetIdentitySamples = []
  const stabilityDiagnostics = []
  let targetLineageProcessIds = []
  let watcherResult = null
  const runtimeDefaultOffPolicy = { passed: false, before: null, after: null }
  let targetCleanup = null
  let pktmonStop = null
  let completedReport = null
  let captureError = null
  let restoreError = null

  try {
    if (!options.noCommand) {
      recordProgress('wfp-audit-enable-started')
      wfpAuditState = enableWfpConnectionAudit(options.outputDir, safeStamp)
      wfpAuditPolicy = wfpAuditState
      recordProgress('wfp-audit-enable-finished', { originalSetting: wfpAuditState.originalSetting })
    }

    startedPktmon = startOwnedPktmonCounters()
    recordProgress('pktmon-started')

    if (options.noCommand) {
      await delay(options.durationSeconds * 1000)
    } else {
      recordProgress('controls-started')
      const controls = await runEtwFilterControls(options.outputDir, safeStamp)
      recordProgress('controls-finished', {
        negativeControlPassed: controls.negativeControl.passed === true,
        positiveControlPassed: controls.positiveControl.passed === true
      })
      if (!controls.negativeControl.passed || !controls.positiveControl.passed) {
        throw new Error('authoritative Security/WFP process-attribution positive/negative controls did not pass')
      }

      target = spawnTarget(options.directLaunch)
      recordProgress('target-spawned', { targetProcessId: target?.child.pid ?? null })
      if (!target?.child.pid) {
        throw new Error(target?.log.spawnError || 'target process has no pid')
      }
      const initialStability = await waitForStableTargetProcessTree(target)
      const initialDiagnostic = retainProcessTreeStabilityEvidence(initialStability, targetIdentitySamples, options.outputDir, safeStamp, 'initial')
      stabilityDiagnostics.push(initialDiagnostic)
      recordProgress('initial-target-stability-finished', initialDiagnostic)
      if (!initialStability.passed) {
        throw new Error('target process tree did not stabilize before the Security/WFP capture')
      }
      runtimeDefaultOffPolicy.before = await readTargetDefaultOffPolicy(target, initialStability.rootIdentity, options.directLaunch)
      writeFileSync(join(options.outputDir, `runtime-default-off-${safeStamp}-before.json`), JSON.stringify(runtimeDefaultOffPolicy.before, null, 2), { flag: 'wx' })
      if (!runtimeDefaultOffPolicy.before.passed) throw new Error('same-target production default-OFF policy unavailable before trace')

      const watcher = await startProcessStartWatcher(options.outputDir, safeStamp)
      recordProgress('process-start-watcher-started', { watcherProcessId: watcher.child.pid ?? null })
      let targetTrace
      let baselineSample
      let processTree
      let watcherStopped = false
      let measurementStartedAt = null
      let measurementEndedAt = null
      try {
        const postWatcherStability = await waitForStableTargetProcessTree(target, initialStability.rootIdentity, targetIdentitySamples, watcher)
        const postWatcherDiagnostic = retainProcessTreeStabilityEvidence(postWatcherStability, targetIdentitySamples, options.outputDir, safeStamp, 'post-watcher')
        stabilityDiagnostics.push(postWatcherDiagnostic)
        recordProgress('post-watcher-target-stability-finished', postWatcherDiagnostic)
        if (!postWatcherStability.passed) {
          throw new Error('target process tree did not remain stable after the process-start watcher became ready')
        }
        baselineSample = postWatcherStability.finalSample
        targetTrace = await captureAddressFilteredTcpIpEtw({
          outputDir: options.outputDir,
          safeStamp,
          label: 'target',
          duringCapture: async () => {
            measurementStartedAt = new Date()
            processNetworkSamples = await waitAndSampleTargetNetwork(target, options, targetIdentitySamples, watcher)
            measurementEndedAt = new Date()
          },
          resolveProcessIdsAfterTrace: async traceWindow => {
            watcherResult = await stopProcessStartWatcher(watcher)
            watcherStopped = true
            runtimeDefaultOffPolicy.after = await readTargetDefaultOffPolicy(target, initialStability.rootIdentity, options.directLaunch)
            runtimeDefaultOffPolicy.passed = runtimeDefaultOffPolicy.before.passed && runtimeDefaultOffPolicy.after.passed
            writeFileSync(join(options.outputDir, `runtime-default-off-${safeStamp}-after.json`), JSON.stringify(runtimeDefaultOffPolicy.after, null, 2), { flag: 'wx' })
            processTree = buildProcessLineageEvidence(
              target.child.pid,
              baselineSample,
              processNetworkSamples,
              watcherResult,
              traceWindow,
              targetIdentitySamples
            )
            // Observation-only cleanup includes unresolved handoff PIDs; a current PID-only
            // occupant remains unknown and never grants authority to terminate it.
            targetLineageProcessIds = normalizedProcessIds([
              ...(processTree.lineageProcessIds ?? []), ...processTree.baselineHandoff.unresolvedProcessIds,
              ...(processTree.targetGenerationAttributionUnknownProcessIds ?? [])
            ])
            if (!processTree.passed) {
              const diagnosticPath = join(
                options.outputDir,
                `process-lineage-${safeStamp}-failed.json`
              )
              writeFileSync(diagnosticPath, `${JSON.stringify({
                schemaVersion: 'devhub-zero-egress-process-lineage-diagnostic-v1',
                generatedAt: new Date().toISOString(),
                traceWindow,
                baselineSample,
                processNetworkSamples,
                watcherResult,
                processTree
              }, null, 2)}\n`, 'utf8')
              throw new Error('target process lineage integrity failed after the TCP/IP ETW trace')
            }
            if (!runtimeDefaultOffPolicy.passed) throw new Error('same-target production default-OFF policy unavailable after trace')
            return {
              processIds: processTree.lineageProcessIds,
              attributionIntervals: processTree.temporalAttributionIntervals
            }
          }
        })
        recordProgress('target-tcpip-diagnostic-finished')
      } finally {
        if (!watcherStopped) {
          watcherResult = await stopProcessStartWatcher(watcher)
          watcherStopped = true
        }
      }

      const measurementDurationSeconds = measurementStartedAt && measurementEndedAt
        ? (measurementEndedAt.getTime() - measurementStartedAt.getTime()) / 1000
        : 0
      targetTrace.measurementStartedAt = measurementStartedAt?.toISOString() ?? null
      targetTrace.measurementEndedAt = measurementEndedAt?.toISOString() ?? null
      targetTrace.measurementDurationSeconds = measurementDurationSeconds
      targetTrace.diagnosticOnly = true
      targetTrace.authoritativeProcessAttribution = false
      targetTrace.attributionLimitation = 'Microsoft-Windows-TCPIP event-header ProcessId is an execution context and is not authoritative connection ownership; this trace is retained only for collector diagnostics.'
      targetTrace.passed = targetTrace.collectorPassed === true &&
        measurementDurationSeconds >= options.durationSeconds - 0.05 &&
        processTree.passed === true &&
        sameProcessIds(
          targetTrace.postExportAttribution.processIds,
          processTree.lineageProcessIds
        )
      await delay(1_000)
      const targetWfpTrace = exportWfpSecurityEvents({
        outputDir: options.outputDir,
        safeStamp,
        label: 'target',
        processIds: processTree.lineageProcessIds,
        intervals: processTree.temporalAttributionIntervals,
        startedAt: targetTrace.startedAt,
        endedAt: targetTrace.endedAt
      })
      recordProgress('target-wfp-export-finished', {
        nonLoopbackOutboundEventCount: targetWfpTrace.nonLoopbackOutboundEventCount,
        unclassifiedOutboundEventCount: targetWfpTrace.unclassifiedOutboundEventCount
      })
      targetWfpTrace.measurementStartedAt = measurementStartedAt?.toISOString() ?? null
      targetWfpTrace.measurementEndedAt = measurementEndedAt?.toISOString() ?? null
      targetWfpTrace.measurementDurationSeconds = measurementDurationSeconds
      targetWfpTrace.limitedObservationPassed = targetWfpTrace.selectedAuditZeroOutbound === true &&
        measurementDurationSeconds >= options.durationSeconds - 0.05 &&
        processTree.passed === true &&
        sameProcessIds(targetWfpTrace.processIds, processTree.lineageProcessIds)
      targetWfpTrace.passed = targetWfpTrace.limitedObservationPassed === true &&
        targetWfpTrace.completeTrafficCoverage === true
      processEtw = {
        schemaVersion: 'devhub-zero-egress-process-etw-v4',
        passed: controls.negativeControl.tcpIpDiagnosticPassed === true &&
          controls.positiveControl.tcpIpDiagnosticPassed === true &&
          targetTrace.passed === true &&
          processTree.passed === true,
        provider: TCPIP_ETW_PROVIDER,
        diagnosticOnly: true,
        authoritativeProcessAttribution: false,
        attributionLimitation: 'Microsoft-Windows-TCPIP event-header ProcessId is not authoritative connection ownership. Selected Security/WFP records are a limited observation, not complete target-egress coverage.',
        positiveControl: controls.positiveControl,
        negativeControl: controls.negativeControl,
        targetTrace,
        processTree
      }
      processWfp = {
        schemaVersion: 'devhub-zero-egress-process-wfp-audit-v2',
        coverageScope: 'selected-security-connection-audit-records',
        providerDeliveryComplete: false,
        completeTrafficCoverage: false,
        limitedObservationPassed: controls.negativeControl.passed === true &&
          controls.positiveControl.passed === true &&
          targetWfpTrace.limitedObservationPassed === true &&
          processTree.passed === true,
        passed: false,
        provider: WFP_SECURITY_PROVIDER,
        eventIds: [...WFP_SECURITY_EVENT_IDS],
        attributionMethod: 'event-data-process-id-and-time-window',
        authoritativeProcessAttribution: true,
        positiveControl: controls.positiveControl,
        negativeControl: controls.negativeControl,
        targetTrace: targetWfpTrace,
        processTree
      }
    }

    const counters = run('pktmon.exe', ['counters', '--json'], 30_000)
    if (!counters.ok) throw new Error(`pktmon counters failed: ${counters.stderr || counters.stdout}`)
    writeFileSync(countersPath, counters.stdout)

    const metrics = parsePktmonPacketMetrics(counters.stdout)
    const packetCount = metrics.packetCount
    const globalPassed = packetCount <= options.maxPackets
    const processNetwork = summarizeProcessNetworkSamples(processNetworkSamples)
    if (wfpAuditState && wfpAuditState.restoreVerified !== true) {
      recordProgress('wfp-audit-restore-started')
      wfpAuditPolicy = restoreWfpConnectionAudit(wfpAuditState, options.outputDir, safeStamp)
      recordProgress('wfp-audit-restore-finished')
    }
    await delay(0)
    const finalProcessNetworkSample = processNetworkSamples.at(-1)
    const targetAliveAtEnd = target !== null &&
      !targetExitedOrFailed(target) &&
      Array.isArray(finalProcessNetworkSample?.processIds) &&
      finalProcessNetworkSample.processIds.includes(target.child.pid)
    const appScopedObservationPassed = options.noCommand
      ? globalPassed
      : targetAliveAtEnd &&
        runtimeDefaultOffPolicy.passed === true &&
        processNetwork.errors.length === 0 &&
        processNetwork.processIds.length > 0 &&
        processNetwork.nonLoopbackEndpointCount === 0 &&
        processEtw?.passed === true &&
        processWfp?.limitedObservationPassed === true &&
        wfpAuditPolicy?.enableVerified === true &&
        wfpAuditPolicy?.restoreVerified === true &&
        wfpAuditPolicy?.pendingMarkerRemoved === true
    // Query exhaustion and controls cannot prove provider delivery, unseen
    // descendants or all ongoing TCP/UDP sends. No qualified full source exists.
    const completeTrafficCoverage = false
    const appScopedPassed = appScopedObservationPassed && completeTrafficCoverage
    const passed = appScopedPassed
    const report = {
      schemaVersion: 'devhub-zero-egress-capture-v1',
      generatedAt: capturedAt,
      hostPlatform: process.platform,
      proofKind: 'zero-egress-capture',
      allPassed: passed,
      appScopedPassed,
      appScopedObservationPassed,
      completeTrafficCoverage,
      coverageLimitation: 'No independently qualified complete target-egress source; selected connection-audit records and pktmon thresholds are limited observations only.',
      capturedAt,
      durationSeconds: options.durationSeconds,
      command: options.command || null,
      globalPacketCount: packetCount,
      globalPassed,
      maxPackets: options.maxPackets,
      packetCount,
      passed,
      blocked: false,
      preflight: env,
      artifacts: {
        countersPath,
        reportPath
      },
      target: target
        ? {
            pid: target.child.pid ?? null,
            exitCode: target.log.exitCode ?? target.child.exitCode,
            signal: target.log.signal ?? target.child.signalCode,
            spawnError: target.log.spawnError,
            aliveAtEnd: targetAliveAtEnd,
            stdoutTail: target.log.stdout,
            stderrTail: target.log.stderr
          }
        : null,
      processEtw,
      processWfp,
      wfpAuditPolicy,
      runtimeDefaultOffPolicy,
      processNetwork,
      processNetworkSamples,
      processSampleIntervalMs: options.processSampleIntervalMs,
      packetFields: metrics.fields
    }
    completedReport = report
  } catch (error) {
    captureError = error
  } finally {
    recordProgress('capture-finally-started', {
      hasAuditState: wfpAuditState !== null,
      startedPktmon,
      targetProcessId: target?.child.pid ?? null
    })
    if (wfpAuditState && wfpAuditState.restoreVerified !== true) {
      try {
        restoreWfpConnectionAudit(wfpAuditState, options.outputDir, safeStamp, 'finally-restored')
      } catch (error) {
        restoreError = error
      }
    }
    if (startedPktmon) pktmonStop = run('pktmon.exe', ['stop'], 30_000)
    recordProgress('pktmon-stop-finished')
    if (target) {
      const cleanup = await settleOwnedChild(target.child)
      // This owned handle authorizes only the direct child, not sampled descendants.
      // Never reopen their PIDs for termination, and never report a tree as cleaned.
      const descendants = cleanup.complete ? await verifyObservedDescendantsExited([...targetIdentitySamples, ...processNetworkSamples], target.child.pid, powershell, targetLineageProcessIds)
        : { complete: false, scope: 'observed-descendants-only', reason: 'root-cleanup-incomplete' }
      targetCleanup = { ...cleanup, complete: cleanup.complete && descendants.complete,
        directChildComplete: cleanup.complete, scope: 'direct-owned-child-handle-and-observed-descendants', descendants }
      writeFileSync(join(options.outputDir, `target-${safeStamp}-cleanup.json`), JSON.stringify(targetCleanup, null, 2))
      if (!targetCleanup.complete) {
        const cleanupError = new Error(`cleanup-incomplete:${JSON.stringify(targetCleanup)}`)
        captureError = captureError ? new AggregateError([captureError, cleanupError], 'capture and owned cleanup did not complete') : cleanupError
        if (completedReport) {
          completedReport.passed = false
          completedReport.allPassed = false
          completedReport.appScopedPassed = false
        }
      }
      if (completedReport) {
        completedReport.cleanup = targetCleanup
        writeJsonReport(reportPath, completedReport, options)
      }
    }
    recordProgress('target-cleanup-finished')
    recordProgress('capture-finally-finished')
  }

  if (!completedReport && (captureError || restoreError)) {
    // An early runtime failure still needs a fail-closed report after finally has settled.
    // This partial report never substitutes for the missing 60-second authoritative observation.
    const errorSummary = error => error ? { name: error.name ?? 'Error', message: String(error.message ?? error),
      causes: error instanceof AggregateError ? error.errors.map(cause => ({ name: cause?.name ?? 'Error', message: String(cause?.message ?? cause) })) : undefined } : null
    completedReport = {
      schemaVersion: 'devhub-zero-egress-capture-v1',
      proofKind: 'zero-egress-capture-failed',
      generatedAt: new Date().toISOString(),
      capturedAt,
      hostPlatform: process.platform,
      passed: false,
      allPassed: false,
      appScopedPassed: false,
      globalPassed: false,
      blocked: false,
      captureCompleted: false,
      runtimeDefaultOffPolicy,
      durationSeconds: options.durationSeconds,
      maxPackets: options.maxPackets,
      packetCount: null,
      globalPacketCount: null,
      preflight: env,
      failure: errorSummary(captureError),
      restoreFailure: errorSummary(restoreError),
      stabilityDiagnostics,
      target: target ? { pid: target.child.pid ?? null, exitCode: target.log.exitCode ?? target.child.exitCode,
        signal: target.log.signal ?? target.child.signalCode, spawnError: target.log.spawnError } : null,
      cleanup: targetCleanup,
      wfpAuditPolicy: wfpAuditPolicy ?? wfpAuditState,
      pktmonStop: pktmonStop ? { nativeSucceeded: pktmonStop.ok, nativeExitCode: pktmonStop.status,
        wholeStoppedStatusVerified: false } : null,
      processStartWatcher: watcherResult ? { exit: watcherResult.exit, observedStartCount: watcherResult.events.length,
        eventsPath: watcherResult.eventsPath, eventsSizeBytes: watcherResult.eventsSizeBytes, eventsSha256: watcherResult.eventsSha256 } : null,
      artifacts: { countersPath: null, reportPath },
      limitations: ['Partial failed capture only; no zero-egress pass.',
        'Cleanup covers exact sampled generations, not every watcher-start-only or unknown descendant.',
        'A native pktmon stop return is not a strict whole-status stopped verification.']
    }
    try {
      writeJsonReport(reportPath, completedReport, options)
      recordProgress('failed-report-written', { passed: false, reportPath })
    } catch (error) {
      captureError = captureError ? new AggregateError([captureError, error], 'capture failed and its partial report could not be written') : error
      completedReport = null
      recordProgress('failed-report-write-failed', { errorCode: error.code ?? null })
    }
  }

  if (completedReport && !target && !captureError && !restoreError) writeJsonReport(reportPath, completedReport, options)
  if (completedReport) recordProgress('report-written', { passed: completedReport.passed, reportPath })

  if (captureError && restoreError) {
    throw new AggregateError(
      [captureError, restoreError],
      'Zero-egress capture failed and the WFP audit policy could not be restored'
    )
  }
  if (captureError) throw captureError
  if (restoreError) throw restoreError
  return completedReport
}

async function runSelfTest() {
  const pktmonCalls = []
  const fakePktmonRun = (_command, args) => { pktmonCalls.push(args); return { ok: true, stdout: '', stderr: '' } }
  assert.equal(startOwnedPktmonCounters(fakePktmonRun), true)
  assert.deepEqual(pktmonCalls, [['start', '--counters-only', '--comp', 'nics']])
  let failedStartOwned = false
  const failedStartCalls = []
  assert.throws(() => { failedStartOwned = startOwnedPktmonCounters((_command, args) => {
    failedStartCalls.push(args)
    return { ok: false, stdout: '', stderr: 'external capture active' }
  }) }, /pktmon start failed/)
  assert.equal(failedStartOwned, false)
  assert.deepEqual(failedStartCalls, [['start', '--counters-only', '--comp', 'nics']])
  assert.equal(parseArgs([]).durationSeconds, 60)
  assert.equal(PROCESS_TREE_STABILITY_TIMEOUT_MS, 90_000)
  assert.equal(
    parseWfpAuditPolicySetting(Buffer.from(
      `Machine Name,Policy Target,Subcategory,Subcategory GUID,Inclusion Setting,Exclusion Setting,Setting Value\r\nHOST,System,Filtering Platform Connection,${WFP_AUDIT_SUBCATEGORY_GUID},Success and Failure,,3\r\n`,
      'latin1'
    )),
    3
  )
  assert.deepEqual(wfpAuditPolicyArgs(0), [
    `/subcategory:${WFP_AUDIT_SUBCATEGORY_GUID}`,
    '/success:disable',
    '/failure:disable'
  ])
  assert.deepEqual(wfpAuditPolicyArgs(1).slice(1), ['/success:enable', '/failure:disable'])
  assert.deepEqual(wfpAuditPolicyArgs(2).slice(1), ['/success:disable', '/failure:enable'])
  assert.deepEqual(wfpAuditPolicyArgs(3).slice(1), ['/success:enable', '/failure:enable'])
  const validWfpSummary = {
    schemaVersion: 'devhub-temporal-lineage-filtered-wfp-connections-v2',
    coverageScope: 'selected-security-connection-audit-records',
    providerDeliveryComplete: false,
    completeTrafficCoverage: false,
    query: {
      succeeded: true, enumerationCompleted: true, attemptCount: 1,
      successfulAttemptCount: 1, failedAttemptCount: 0, errorCode: null,
      startedAt: '2026-06-08T00:01:01.000Z', completedAt: '2026-06-08T00:01:01.001Z'
    },
    arrivalWait: {
      required: false, minimumPidMatchedEventCount: 0, timeoutMs: 0,
      pollIntervalMs: 500, attemptCount: 1, observedPidMatchedEventCount: 5,
      conditionSatisfied: null, startedAt: '2026-06-08T00:01:01.000Z',
      endedAt: '2026-06-08T00:01:01.001Z', elapsedMs: 1
    },
    scannedEventCount: 6,
    foreignProcessEventCount: 1,
    unattributedEventCount: 0,
    pidMatchedEventCount: 5,
    unclassifiedTargetEventCount: 0,
    temporalExcludedEventCount: 1,
    eventCount: 4,
    outboundEventCount: 3,
    inboundEventCount: 1,
    unclassifiedDirectionEventCount: 0,
    nonLoopbackOutboundEventCount: 1,
    loopbackOrUnspecifiedOutboundEventCount: 2,
    unclassifiedOutboundEventCount: 0
  }
  assert.equal(wfpSummaryCountsValid(validWfpSummary), true)
  assert.equal(wfpSummaryCountsValid({ ...validWfpSummary, nonLoopbackOutboundEventCount: 0 }), false)
  assert.equal(wfpSummaryCountsValid({ ...validWfpSummary, query: { ...validWfpSummary.query, succeeded: false } }), false)
  assert.equal(wfpSummaryCountsValid({ ...validWfpSummary, providerDeliveryComplete: true }), false)
  assert.equal(parseArgs(['--', '--preflight']).preflight, true)
  assert.equal(parseArgs(['--allow-overwrite']).allowOverwrite, true)
  assert.equal(parseArgs(['--duration-seconds=2', '--max-packets=0', '--no-command']).command, '')
  assert.equal(parseArgs(['--process-sample-interval-ms=250']).processSampleIntervalMs, 250)
  assert.equal(
    parseArgs(['--report', 'artifacts/zero-egress-capture/preflight.json']).reportPath.endsWith(join('artifacts', 'zero-egress-capture', 'preflight.json')),
    true
  )
  assert.equal(
    parseArgs(['--write-report=artifacts/zero-egress-capture/preflight.json']).reportPath.endsWith(join('artifacts', 'zero-egress-capture', 'preflight.json')),
    true
  )
  assert.equal(
    buildPreflightReport(
      {
        windows: true,
        pktmonAvailable: true,
        netshAvailable: true,
        logmanAvailable: true,
        tracerptAvailable: true,
        administrator: { user: 'u', isAdministrator: false },
        ready: false
      },
      { reportPath: 'r.json' }
    ).blocked,
    true
  )
  assert.deepEqual(
    parsePktmonPacketMetrics(JSON.stringify({ adapters: [{ counters: { Packets: 0, Bytes: 128, DroppedPackets: 0 } }] })).fields.map(field => field.value),
    [0, 0]
  )
  assert.equal(
    parsePktmonPacketMetrics(JSON.stringify({ adapters: [{ counters: { RxPackets: 2, TxPackets: 3 } }] })).packetCount,
    5
  )
  assert.equal(isLoopbackOrUnspecifiedAddress('127.0.0.1'), true)
  assert.equal(isLoopbackOrUnspecifiedAddress('::1'), true)
  assert.equal(isLoopbackOrUnspecifiedAddress('0.0.0.0'), true)
  assert.equal(isLoopbackOrUnspecifiedAddress('8.8.8.8'), false)
  const liveTarget = {
    child: { pid: 10, exitCode: null, signalCode: null },
    log: { exitCode: null, signal: null, spawnError: null }
  }
  assert.equal(targetExitedOrFailed(liveTarget), false)
  assert.equal(targetExitedOrFailed({ ...liveTarget, log: { ...liveTarget.log, signal: 'SIGTERM' } }), true)
  assert.equal(targetExitedOrFailed({ ...liveTarget, log: { ...liveTarget.log, spawnError: 'spawn failed' } }), true)
  assert.equal(targetExitedOrFailed({ ...liveTarget, child: { ...liveTarget.child, exitCode: 1 } }), true)
  assert.equal(sameProcessIds([12, 10, 12], [10, 12]), true)
  const traceSessionName = tcpIpTraceSessionName('2026-01-01T00-00-00-000Z', 'target')
  const traceArgs = tcpIpTraceStartArguments('capture.etl', traceSessionName)
  assert(traceArgs.includes(`sessionname=${traceSessionName}`))
  assert(traceArgs.includes('report=disabled'))
  assert(traceArgs.includes('correlation=disabled'))
  assert(traceArgs.includes(`maxsize=${TCPIP_ETW_MAX_SIZE_MEGABYTES}`))
  assert.equal(traceArgs.some(arg => arg.startsWith('ProcessId=')), false)
  assert(traceArgs.includes(`IPv4.Address=${TCPIP_NON_LOOPBACK_IPV4_FILTER}`))
  assert(traceArgs.includes(`IPv6.Address=${TCPIP_NON_LOOPBACK_IPV6_FILTER}`))
  assert(traceArgs.includes(`keywords=${TCPIP_ETW_KEYWORDS.join(',')}`))
  assert.equal(
    summarizeProcessNetworkSamples([
      {
        error: null,
        nonLoopbackEndpoints: [],
        processIds: [10, 11],
        ts: '2026-01-01T00:00:00.000Z'
      },
      {
        error: null,
        nonLoopbackEndpoints: [{ remoteAddress: '203.0.113.1', remotePort: 443 }],
        processIds: [11, 12],
        ts: '2026-01-01T00:00:01.000Z'
      }
    ]).nonLoopbackEndpointCount,
    1
  )
  const processRows = [
    {
      processId: 10,
      parentProcessId: 1,
      name: 'cmd.exe',
      creationTimeUtc: '2025-12-31T23:59:57.0000000Z'
    },
    {
      processId: 11,
      parentProcessId: 10,
      name: 'node.exe',
      creationTimeUtc: '2025-12-31T23:59:58.0000000Z'
    }
  ]
  // Explicitly SYNTHETIC: exercise the current typed caller, not legacy five-field fallback.
  const nativeUtc = value => value.replace(/\.(\d{3})Z$/u, '.$10000Z')
  const tupleField = rawValue => ({ present: true, isNull: false, cimType: 'UInt32', clrType: 'System.UInt32', rawValue })
  const lifecycleEvent = (eventKind, sequence, eventTimeUtc, observedAt, processId, parentProcessId, processName) => ({
    eventKind, sequence, eventTimeSource: 'native-filetime', eventTimeUtc: nativeUtc(eventTimeUtc), observedAt: nativeUtc(observedAt),
    processId, parentProcessId, processName, sessionId: eventKind === 'start' ? 1 : 0,
    rawPayload: { ParentProcessID: tupleField(parentProcessId), SessionID: tupleField(eventKind === 'start' ? 1 : 0) }
  })
  const processSample = (rows, startedAt, completedAt, observations = []) => ({
    error: null,
    rootPid: 10,
    processIds: rows.map(row => row.processId),
    processes: rows,
    ts: completedAt,
    query: { startedAt, completedAt, durationMs: Date.parse(completedAt) - Date.parse(startedAt), nativeSucceeded: true, nativeExitCode: 0 },
    observedGenerationInventory: { schemaVersion: 'devhub-zero-egress-observed-generations-v1', complete: true,
      processCount: 100, uniqueProcessIdCount: 100, requestedProcessIds: observations.map(row => row.processId), observations }
  })
  const baselineProcessSample = processSample(processRows, '2025-12-31T23:59:59.000Z', '2025-12-31T23:59:59.500Z')
  const stableProcessSamples = [1, 2].map(index => processSample(processRows,
    `2026-01-01T00:00:0${index - 1}.750Z`, `2026-01-01T00:00:0${index}.000Z`))
  const watcherDefaults = {
    exit: { exitCode: 0, signal: null },
    readyAt: '2025-12-31T23:59:58.500Z',
    lifecycleSubscriptions: { startRegisteredAtUtc: '2025-12-31T23:59:58.1000000Z', stopRegisteredAtUtc: '2025-12-31T23:59:58.2000000Z' },
    eventsPath: 'process-start.jsonl',
    eventsSizeBytes: 1,
    eventsSha256: 'a'.repeat(64),
    stdoutTail: '',
    stderrTail: ''
  }
  const traceWindow = {
    startedAt: '2026-01-01T00:00:00.000Z',
    endedAt: '2026-01-01T00:00:03.000Z'
  }
  const stableTree = buildProcessLineageEvidence(
    10,
    baselineProcessSample,
    stableProcessSamples,
    {
      ...watcherDefaults,
      events: [lifecycleEvent('start', 1, '2026-01-01T00:00:00.500Z', '2026-01-01T00:00:00.600Z', 99, 1, 'unrelated.exe')]
    },
    traceWindow
  )
  assert.equal(stableTree.passed, true)
  assert.equal(stableTree.baselineHandoff.lifecycleValid, true)
  assert.equal(stableTree.baselineHandoff.generationEvidenceValid, true)
  assert.equal(stableTree.lineageProcessIds.length, 2)
  const dynamicChild = { processId: 12, parentProcessId: 11, name: 'child.exe', creationTimeUtc: '2026-01-01T00:00:00.2500000Z' }
  const dynamicProcessSamples = [1, 2].map(index => processSample([...processRows, dynamicChild],
    `2026-01-01T00:00:0${index - 1}.750Z`, `2026-01-01T00:00:0${index}.000Z`,
    [{ processId: 12, present: true, process: dynamicChild }]))
  const dynamicStart = lifecycleEvent('start', 1, '2026-01-01T00:00:00.500Z', '2026-01-01T00:00:00.600Z', 12, 11, 'child.exe')
  const dynamicTree = buildProcessLineageEvidence(
    10,
    baselineProcessSample,
    dynamicProcessSamples,
    {
      ...watcherDefaults,
      events: [dynamicStart]
    },
    traceWindow
  )
  assert.equal(dynamicTree.passed, true)
  assert.equal(dynamicTree.baselineHandoff.lifecycleValid, true)
  assert.equal(dynamicTree.baselineHandoff.generationEvidenceValid, true)
  assert.equal(dynamicTree.targetGenerationAttributionKnown, true)
  assert.equal(dynamicTree.dynamicDescendantCount, 1)
  assert.equal(dynamicTree.startedDescendantCount, 1)
  assert(dynamicTree.lineageProcessIds.includes(12))
  assert.equal(dynamicTree.temporalAttributionIntervals.find(interval => interval.processId === 12)?.startAt, dynamicChild.creationTimeUtc)
  const absentDynamicSamples = [1, 2].map(index => processSample(processRows,
    `2026-01-01T00:00:0${index - 1}.750Z`, `2026-01-01T00:00:0${index}.000Z`, [{ processId: 12, present: false, process: null }]))
  const missingBirthTree = buildProcessLineageEvidence(10, baselineProcessSample, absentDynamicSamples,
    { ...watcherDefaults, events: [dynamicStart,
      lifecycleEvent('stop', 2, '2026-01-01T00:00:00.650Z', '2026-01-01T00:00:00.700Z', 12, 0, 'child.exe')] }, traceWindow)
  assert.equal(missingBirthTree.baselineHandoff.lifecycleValid, true)
  assert.equal(missingBirthTree.baselineHandoff.passed, true)
  assert.equal(missingBirthTree.sampleRowsValid, true)
  assert.equal(missingBirthTree.passed, false)
  assert.equal(missingBirthTree.targetGenerationAttributionKnown, false)
  assert.equal(missingBirthTree.temporalAttributionIntervalsValid, false)
  assert(missingBirthTree.targetGenerationAttributionUnknownProcessIds.includes(12))
  const unrelatedReplacement = { processId: 12, parentProcessId: 99, name: 'unrelated-reuse.exe', creationTimeUtc: '2026-01-01T00:00:01.2500000Z' }
  const reusedTree = buildProcessLineageEvidence(
    10,
    baselineProcessSample,
    [dynamicProcessSamples[0], processSample(processRows, '2026-01-01T00:00:01.750Z', '2026-01-01T00:00:02.000Z',
      [{ processId: 12, present: true, process: unrelatedReplacement }])],
    {
      ...watcherDefaults,
      events: [
        dynamicStart,
        lifecycleEvent('start', 2, '2026-01-01T00:00:01.500Z', '2026-01-01T00:00:01.600Z', 12, 99, 'unrelated-reuse.exe')
      ]
    },
    traceWindow
  )
  assert.equal(reusedTree.baselineHandoff.lifecycleValid, true)
  assert.equal(reusedTree.baselineHandoff.passed, true)
  assert.equal(reusedTree.sampleRowsValid, true)
  assert.equal(reusedTree.passed, false)
  assert.equal(reusedTree.nonLineagePidReuseDetected, true)
  assert.equal(reusedTree.crossLineagePidReuseSafelyBounded, false)
  assert.equal(reusedTree.targetGenerationAttributionKnown, false)
  assert.equal(reusedTree.temporalAttributionIntervalsValid, false)
  assert(reusedTree.targetGenerationAttributionUnknownProcessIds.includes(12))
  const retargetChild = { ...dynamicChild, name: 'target-reuse.exe', creationTimeUtc: '2026-01-01T00:00:01.2500000Z' }
  const unrelatedFirst = { ...dynamicChild, parentProcessId: 99, name: 'unrelated-first.exe' }
  const unrelatedThenTargetTree = buildProcessLineageEvidence(
    10,
    baselineProcessSample,
    [processSample(processRows, '2026-01-01T00:00:00.750Z', '2026-01-01T00:00:01.000Z',
      [{ processId: 12, present: true, process: unrelatedFirst }]),
    processSample([...processRows, retargetChild], '2026-01-01T00:00:01.750Z', '2026-01-01T00:00:02.000Z',
      [{ processId: 12, present: true, process: retargetChild }])],
    {
      ...watcherDefaults,
      events: [
        lifecycleEvent('start', 1, '2026-01-01T00:00:00.500Z', '2026-01-01T00:00:00.600Z', 12, 99, 'unrelated-first.exe'),
        lifecycleEvent('start', 2, '2026-01-01T00:00:01.500Z', '2026-01-01T00:00:01.600Z', 12, 11, 'target-reuse.exe')
      ]
    },
    traceWindow
  )
  assert.equal(unrelatedThenTargetTree.baselineHandoff.lifecycleValid, true)
  assert.equal(unrelatedThenTargetTree.baselineHandoff.passed, true)
  assert.equal(unrelatedThenTargetTree.sampleRowsValid, true)
  assert.equal(unrelatedThenTargetTree.passed, false)
  assert.equal(unrelatedThenTargetTree.nonLineagePidReuseDetected, true)
  assert.equal(unrelatedThenTargetTree.crossLineagePidReuseSafelyBounded, true)
  assert.equal(unrelatedThenTargetTree.targetGenerationAttributionKnown, false)
  assert.equal(unrelatedThenTargetTree.temporalAttributionIntervalsValid, false)
  assert(unrelatedThenTargetTree.targetGenerationAttributionUnknownProcessIds.includes(12))
  assert.equal(unrelatedThenTargetTree.temporalAttributionIntervals.find(interval => interval.processId === 12)?.startAt, retargetChild.creationTimeUtc)
  console.log(JSON.stringify({ proofKind: 'SYNTHETIC-collector-selftest-current-typed-lifecycle-and-native-generation-not-runtime',
    strictBaselinePassed: stableTree.passed, strictDynamicNativeBirthPassed: dynamicTree.passed,
    missingBirthRefused: missingBirthTree.passed === false, targetThenForeignReuseRefused: reusedTree.passed === false,
    foreignThenTargetReuseRefused: unrelatedThenTargetTree.passed === false, nativeProviderCalls: 0, appStarts: 0, networkCalls: 0, captureCalls: 0 }))
  const cleanupReply = rows => ({ ok: true, status: 0, stdout: JSON.stringify(rows), stderr: '' })
  const absentCleanupRows = [11, 12].map(pid => ({ pid, exists: false, creationTimeUtc: null }))
  const cleanupQueries = []
  const pidOnlyAbsent = await verifyObservedDescendantsExited([stableProcessSamples[0]], 10, (script, timeoutMs) => {
    cleanupQueries.push({ script, timeoutMs })
    return cleanupReply(absentCleanupRows)
  }, [12, 10])
  assert.equal(pidOnlyAbsent.complete, true)
  assert.deepEqual(pidOnlyAbsent.identities.find(row => row.pid === 12)?.generations, [])
  assert.equal(cleanupQueries.length, 1)
  assert.equal(cleanupQueries[0].timeoutMs, 5_000)
  assert.equal(cleanupQueries[0].script.match(/\bGet-CimInstance\b/gu)?.length, 1)
  assert.equal(/\b(?:Stop-Process|taskkill|TerminateProcess)\b/iu.test(cleanupQueries[0].script), false)
  const unknownOccupant = await verifyObservedDescendantsExited([stableProcessSamples[0]], 10, () => cleanupReply([
    absentCleanupRows[0], { pid: 12, exists: true, creationTimeUtc: '2026-01-01T00:00:02.0000000Z' }
  ]), [12])
  assert.equal(unknownOccupant.complete, false)
  assert.equal(unknownOccupant.attempts.length, 2)
  const exactOccupant = await verifyObservedDescendantsExited([stableProcessSamples[0]], 10, () => cleanupReply([
    { pid: 11, exists: true, creationTimeUtc: processRows[1].creationTimeUtc }, absentCleanupRows[1]
  ]), [12])
  assert.equal(exactOccupant.complete, false)
  const reusedKnownGeneration = await verifyObservedDescendantsExited([stableProcessSamples[0]], 10, () => cleanupReply([
    { pid: 11, exists: true, creationTimeUtc: '2026-01-01T00:00:02.0000000Z' }, absentCleanupRows[1]
  ]), [12])
  assert.equal(reusedKnownGeneration.complete, true)
  for (const reply of [
    { ok: false, status: 1, stdout: '[]', stderr: 'SYNTHETIC unavailable' },
    { ok: true, status: 1, stdout: JSON.stringify(absentCleanupRows), stderr: '' },
    cleanupReply([absentCleanupRows[0]]),
    cleanupReply([absentCleanupRows[0], absentCleanupRows[0]]),
    ...[null, [], 0, 'SYNTHETIC row', false, { pid: 12, exists: false },
      { pid: 12, exists: false, creationTimeUtc: null, extra: true }]
      .map(row => cleanupReply([absentCleanupRows[0], row])),
    cleanupReply([absentCleanupRows[0], { pid: 12, exists: false, creationTimeUtc: 'contradictory-birth' }]),
    cleanupReply([absentCleanupRows[0], { pid: 12, exists: true, creationTimeUtc: null }]),
    cleanupReply([absentCleanupRows[0], { pid: 12, exists: 'false', creationTimeUtc: null }]),
    cleanupReply([{ pid: 11, exists: true, creationTimeUtc: '2025-12-31T23:59:58.000Z' }, absentCleanupRows[1]]),
    cleanupReply([{ pid: 11, exists: true, creationTimeUtc: '2025-12-31T23:59:57.0000000Z' }, absentCleanupRows[1]])
  ]) {
    const unavailable = await verifyObservedDescendantsExited([stableProcessSamples[0]], 10, () => reply, [12])
    assert.equal(unavailable.complete, false)
    assert.equal(unavailable.attempts.length, 2)
  }
  let invalidCleanupProbeCalls = 0
  const invalidCleanup = await verifyObservedDescendantsExited([{ ...stableProcessSamples[0], error: 'SYNTHETIC invalid sample' }], 10,
    () => { invalidCleanupProbeCalls += 1; return cleanupReply(absentCleanupRows) }, [12])
  assert.equal(invalidCleanup.complete, false)
  assert.equal(invalidCleanupProbeCalls, 0)
  const tempRoot = mkdtempSync(join(tmpdir(), 'devhub-zero-egress-capture-self-test-'))
  try {
    const reportPath = join(tempRoot, 'capture.json')
    const passingReport = {
      schemaVersion: 'devhub-zero-egress-capture-v1',
      proofKind: 'zero-egress-capture',
      allPassed: true,
      passed: true,
      appScopedPassed: true,
      blocked: false,
      durationSeconds: 60,
      preflight: {
        administrator: { isAdministrator: true }
      },
      processNetwork: {
        nonLoopbackEndpointCount: 0
      },
      processEtw: {
        schemaVersion: 'devhub-zero-egress-process-etw-v4',
        passed: true,
        diagnosticOnly: true,
        authoritativeProcessAttribution: false,
        positiveControl: { passed: true },
        negativeControl: { passed: true },
        targetTrace: {
          schemaVersion: 'devhub-temporal-lineage-filtered-tcpip-etw-trace-v3',
          passed: true,
          namedSessionIsolation: true
        },
        processTree: {
          schemaVersion: 'devhub-zero-egress-process-lineage-v2',
          passed: true,
          stable: true
        }
      },
      processWfp: {
        schemaVersion: 'devhub-zero-egress-process-wfp-audit-v1',
        passed: true,
        authoritativeProcessAttribution: true,
        positiveControl: { passed: true },
        negativeControl: { passed: true },
        targetTrace: {
          schemaVersion: 'devhub-temporal-lineage-filtered-wfp-connections-v1',
          passed: true,
          authoritativeProcessAttribution: true,
          nonLoopbackOutboundEventCount: 0,
          unclassifiedOutboundEventCount: 0
        }
      },
      wfpAuditPolicy: {
        schemaVersion: 'devhub-wfp-audit-policy-lifecycle-v1',
        enableVerified: true,
        restoreVerified: true,
        pendingMarkerRemoved: true
      }
    }
    const blockedReport = {
      schemaVersion: 'devhub-zero-egress-capture-v1',
      proofKind: 'zero-egress-capture',
      allPassed: false,
      passed: false,
      appScopedPassed: false,
      blocked: true,
      durationSeconds: 1,
      preflight: {
        administrator: { isAdministrator: false }
      },
      processNetwork: null
    }
    assert.equal(isElevatedPassingCaptureReport(passingReport), true)
    assert.equal(isElevatedPassingCaptureReport({ ...passingReport, processWfp: null }), false)
    writeJsonReport(reportPath, passingReport)
    assert.throws(
      () => writeJsonReport(reportPath, blockedReport, { allowOverwrite: true }),
      /Refusing to overwrite elevated passing zero-egress capture report/
    )
    assert.deepEqual(JSON.parse(readFileSync(reportPath, 'utf8')), passingReport)
  } finally {
    rmSync(tempRoot, { recursive: true, force: true })
  }
  console.log('Zero-egress capture verifier self-test passed.')
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  recordProgress('main-started', { argv: process.argv.slice(2) })
  if (options.selfTest) {
    await runSelfTest()
    return
  }

  if (options.preflight) {
    const result = preflight()
    const output = options.reportPath ? buildPreflightReport(result, options) : result
    if (options.reportPath) writeJsonReport(options.reportPath, output, options)
    console.log(JSON.stringify(output, null, 2))
    process.exit(result.ready ? 0 : 2)
  }

  const report = await runCapture(options)
  if (report.errorCode === 'G5_SOURCE_SELECTION_REFUSED') recordProgress('native-g5-source-selection-refused', { errorCode: report.selectionFailureCode })
  console.log(JSON.stringify(report, null, 2))
  if (report.blocked) process.exit(2)
  if (['native-g5-finite-source-capabilities-v2', 'native-g5-finite-source-capabilities-v3'].includes(report.proofKind)) process.exit(report.sourceCapabilitiesQualified === true ? 0 : 1)
  if (report.proofKind === 'native-g5-finite-witness-components') process.exit(report.nativeWitnessQualified === true ? 0 : 1)
  process.exit(report.passed ? 0 : 1)
}

await main().catch(error => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
})
