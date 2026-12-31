import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { NATIVE_G5_SCHEMA, NATIVE_G5_DEFERRED_SCHEMA, verifyNativeG5CaptureArtifact } from './zero-egress-native.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const rootDir = resolve(__dirname, '..')
const externalBlockerReportSchemaVersion = 'devhub-r8-external-blockers-v1'
const zeroEgressEtwProvider = 'Microsoft-Windows-TCPIP'
const zeroEgressEtwIpv4Filter = '!(127.0.0.0-127.255.255.255)'
const zeroEgressEtwIpv6Filter = '!(::1)'
const zeroEgressWfpProvider = 'Microsoft-Windows-Security-Auditing'
const zeroEgressWfpEventIds = [5152, 5156, 5157]
const zeroEgressWfpAuditSubcategoryGuid = '{0CCE9226-69AE-11D9-BED3-505054503030}'

function run(command, args, timeoutMs = 10000) {
  try {
    return {
      ok: true,
      status: 0,
      stdout: execFileSync(command, args, {
        encoding: 'utf8',
        timeout: timeoutMs,
        windowsHide: true
      }),
      stderr: ''
    }
  } catch (error) {
    return {
      ok: false,
      status: typeof error.status === 'number' ? error.status : 1,
      stdout: typeof error.stdout === 'string' ? error.stdout : '',
      stderr: typeof error.stderr === 'string' ? error.stderr : error instanceof Error ? error.message : String(error)
    }
  }
}

function powershell(script, timeoutMs) {
  return run('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script], timeoutMs)
}

function parseJsonProbe(probe, fallback) {
  if (!probe.ok || probe.stdout.trim().length === 0) return fallback
  try {
    return JSON.parse(probe.stdout)
  } catch {
    return fallback
  }
}

function parseJsonStdout(probe, fallback) {
  if (probe.stdout.trim().length === 0) return fallback
  try {
    return JSON.parse(probe.stdout)
  } catch {
    return fallback
  }
}

function normalizeArray(value) {
  if (!value) return []
  return Array.isArray(value) ? value : [value]
}

function parseArguments(argv) {
  const quiet = argv.includes('--quiet')
  const selfTest = argv.includes('--self-test')
  const writeReportIndex = argv.indexOf('--write-report')
  if (writeReportIndex === -1) return { quiet, selfTest, writeReportPath: null }
  const candidatePath = argv[writeReportIndex + 1]
  return {
    quiet,
    selfTest,
    writeReportPath: candidatePath && !candidatePath.startsWith('--')
      ? resolve(process.cwd(), candidatePath)
      : resolve(rootDir, 'docs/r8/external-blockers-current.json')
  }
}

const externalBlockerReportCommand = [
  'pnpm -C devhub check:r8-external-blockers -- --write-report ../.trellis/tasks/05-05-r8-0503-2-full-completion-ledger/research/r8-external-blockers-current.json'
].join(' && ')

const zeroEgressCaptureCommand = [
  'pnpm -C devhub check:zero-egress-capture'
].join(' && ')

const browserWindowSecondDisplayCommand = [
  'pnpm -C devhub check:browserwindow-second-display'
].join(' && ')

const physicalMonitorHotplugCommand = [
  'pnpm -C devhub check:physical-monitor-hotplug'
].join(' && ')

const MAX_EXTERNAL_ARTIFACT_AGE_MS = 60 * 60 * 1000

const EXTERNAL_GATE_RUNBOOK = {
  ASSERT_BROWSERWINDOW_SECOND_DISPLAY: {
    blockerKind: 'hardware',
    owner: 'operator',
    prerequisite: 'Use the current real Windows display topology. A secondary display proves the strict multi-display path; a single display proves the local fallback placement path without pretending a second display exists.',
    verificationCommand: browserWindowSecondDisplayCommand,
    requiredEvidence: 'A fresh devhub-browserwindow-second-display-v1 report records a real BrowserWindow placed inside the selected display work area, with targetMode showing either secondary-display or single-display-fallback.',
    unblockRule: 'Do not close with virtual, inferred, display-enumeration-only, or documented-only evidence; the BrowserWindow placement report must pass.'
  },
  R8B_SPEC11_PHYSICAL_MONITOR_DISCONNECT_RECONNECT_READY: {
    blockerKind: 'hardware',
    owner: 'operator',
    prerequisite: 'Use the current real Windows display topology. A secondary display can prove physical unplug/reconnect; a single display can prove local stable-display fallback for this machine.',
    verificationCommand: physicalMonitorHotplugCommand,
    requiredEvidence: 'A live run captures either a physical display removal/reconnection sequence or a single-display-fallback stability sequence with real sampled display state.',
    unblockRule: 'Do not close from registry-only, static one-shot display enumeration, or fake display sources.'
  },
  R8B_SPEC11_TRUE_VD_SWITCH_EVENT_READY: {
    blockerKind: 'os-event',
    owner: 'operator',
    prerequisite: 'Create at least two Windows virtual desktops and opt in to the foreground watch by setting DEVHUB_R8_VD_FOREGROUND_WATCH=1 for the verification shell.',
    verificationCommand: externalBlockerReportCommand,
    requiredEvidence: 'The report shows registryDesktopCount >= 2, foregroundHookOptIn=true, and a real Windows virtual desktop switch event stream was observed.',
    unblockRule: 'Do not close from static registry state alone; a live switch event must be observed.'
  },
  R8C_SPEC17_ADMIN_SHELL: {
    blockerKind: 'privilege',
    owner: 'operator',
    prerequisite: 'Open an Administrator shell in the repository root.',
    verificationCommand: externalBlockerReportCommand,
    requiredEvidence: 'The administrator probe reports the current Windows identity with isAdministrator=true.',
    unblockRule: 'Do not close from a non-elevated shell.'
  },
  R8C_SPEC17_WINDOWS_SERVICE_INSTALLED: {
    blockerKind: 'privilege',
    owner: 'operator',
    prerequisite: 'Run the real watchdog Windows Service install flow from an Administrator shell and leave the service installed for verification.',
    verificationCommand: externalBlockerReportCommand,
    requiredEvidence: 'Get-Service/sc.exe report devhub-watchdog installed with a real service status and scExitCode=0.',
    unblockRule: 'Do not close from installer dry-run output or service name assumptions.'
  },
  H1_J16_ZERO_EGRESS_CAPTURE_READY: {
    blockerKind: 'network-capture',
    owner: 'operator',
    prerequisite: 'Run on Windows from an Administrator shell with pktmon, netsh, tracerpt, auditpol, and Security-log access available.',
    verificationCommand: zeroEgressCaptureCommand,
    requiredEvidence: 'The 60-second live capture around pnpm dev records appScopedPassed=true, a stable target process tree, authoritative zero non-loopback Security/WFP EventData-attributed outbound events, passing WFP positive and negative controls, and a restored audit policy.',
    unblockRule: 'Do not close from preflight alone, whole-machine pktmon counters alone, periodic endpoint polling alone, TCP/IP event-header PID attribution, or non-admin reports; the live Security/WFP EventData-attributed capture must pass.'
  }
}

function attachGateRunbook(gate) {
  const runbook = EXTERNAL_GATE_RUNBOOK[gate.id]
  if (!runbook) return gate
  return { ...gate, runbook }
}

function readJsonFile(filePath, fallback) {
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'))
  } catch {
    return fallback
  }
}

function probeDisplays() {
  const probe = powershell(`
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.Screen]::AllScreens | ForEach-Object {
  [pscustomobject]@{
    deviceName = $_.DeviceName
    primary = $_.Primary
    bounds = [pscustomobject]@{
      x = $_.Bounds.X
      y = $_.Bounds.Y
      width = $_.Bounds.Width
      height = $_.Bounds.Height
    }
    workingArea = [pscustomobject]@{
      x = $_.WorkingArea.X
      y = $_.WorkingArea.Y
      width = $_.WorkingArea.Width
      height = $_.WorkingArea.Height
    }
  }
} | ConvertTo-Json -Depth 6
`)
  return normalizeArray(parseJsonProbe(probe, []))
}

function probeAdministrator() {
  const probe = powershell(`
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = [Security.Principal.WindowsPrincipal]$identity
[pscustomobject]@{
  user = $identity.Name
  isAdministrator = $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
} | ConvertTo-Json -Compress
`)
  const parsed = parseJsonProbe(probe, { user: null, isAdministrator: false })
  return {
    user: typeof parsed.user === 'string' ? parsed.user : null,
    isAdministrator: parsed.isAdministrator === true
  }
}

function assertServiceName(value) {
  if (!/^[A-Za-z0-9._-]+$/.test(value)) {
    throw new Error('service name must contain only letters, numbers, dot, underscore, or dash')
  }
}

function probeService(serviceName) {
  assertServiceName(serviceName)
  const probe = powershell(`
$service = Get-Service -Name '${serviceName}' -ErrorAction SilentlyContinue
if ($null -eq $service) {
  [pscustomobject]@{
    installed = $false
    status = 'not-installed'
    displayName = $null
    serviceType = $null
  } | ConvertTo-Json -Compress
  exit
}
[pscustomobject]@{
  installed = $true
  status = $service.Status.ToString()
  displayName = $service.DisplayName
  serviceType = $service.ServiceType.ToString()
} | ConvertTo-Json -Compress
`)
  const parsed = parseJsonProbe(probe, {
    installed: false,
    status: probe.ok ? 'unknown' : 'query-failed',
    displayName: null,
    serviceType: null
  })
  const scProbe = run('sc.exe', ['query', serviceName])
  return {
    installed: parsed.installed === true,
    status: typeof parsed.status === 'string' ? parsed.status : 'unknown',
    displayName: typeof parsed.displayName === 'string' ? parsed.displayName : null,
    serviceType: typeof parsed.serviceType === 'string' ? parsed.serviceType : null,
    scExitCode: scProbe.status
  }
}

function probeVirtualDesktopRegistry() {
  const probe = powershell(`
$key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Explorer\\VirtualDesktops')
if ($null -eq $key) {
  [pscustomobject]@{ count = 0; ids = @(); available = $false } | ConvertTo-Json -Compress
  exit
}
$bytes = $key.GetValue('VirtualDesktopIDs')
$ids = @()
if ($null -ne $bytes -and $bytes.Length -ge 16) {
  for ($i = 0; $i -le ($bytes.Length - 16); $i += 16) {
    $slice = New-Object byte[] 16
    [Array]::Copy($bytes, $i, $slice, 0, 16)
    $ids += ([Guid]::new($slice).ToString('D').ToLowerInvariant())
  }
}
[pscustomobject]@{ count = $ids.Count; ids = $ids; available = $true } | ConvertTo-Json -Compress
`)
  const parsed = parseJsonProbe(probe, { count: 0, ids: [], available: false })
  return {
    available: parsed.available === true,
    count: Number.isInteger(parsed.count) ? parsed.count : 0,
    ids: normalizeArray(parsed.ids).filter(id => typeof id === 'string')
  }
}

function probeProjectLicense() {
  const packageJson = readJsonFile(resolve(rootDir, 'package.json'), {})
  const licenseFilePath = resolve(rootDir, 'LICENSE')
  const licenseFileFirstLine = existsSync(licenseFilePath)
    ? readFileSync(licenseFilePath, 'utf8').split(/\r?\n/, 1)[0]?.trim() ?? ''
    : ''

  return {
    packageJsonLicense: typeof packageJson.license === 'string' ? packageJson.license : null,
    licenseFileExists: existsSync(licenseFilePath),
    licenseFileFirstLine
  }
}

function normalizeNumber(value, fallback = 0) {
  return Number.isFinite(Number(value)) ? Number(value) : fallback
}

function reportAgeMs(report, stats) {
  const timestamp = typeof report.capturedAt === 'string'
    ? Date.parse(report.capturedAt)
    : typeof report.generatedAt === 'string'
      ? Date.parse(report.generatedAt)
      : Number.NaN
  if (Number.isFinite(timestamp)) return Math.max(0, Date.now() - timestamp)
  if (stats?.mtimeMs) return Math.max(0, Date.now() - stats.mtimeMs)
  return Number.POSITIVE_INFINITY
}

function findLatestJsonReport(baseDir, relativeDir, filePrefix) {
  const reportDir = resolve(baseDir, relativeDir)
  if (!existsSync(reportDir)) {
    return { error: 'report-directory-missing', exists: false, report: null, reportPath: null, stats: null }
  }
  const reports = readdirSync(reportDir)
    .filter(fileName => fileName.startsWith(filePrefix) && fileName.endsWith('.json'))
    .map(fileName => {
      const reportPath = resolve(reportDir, fileName)
      return { fileName, reportPath, stats: statSync(reportPath) }
    })
    .filter(entry => entry.stats.isFile())
    .sort((left, right) => right.stats.mtimeMs - left.stats.mtimeMs || right.fileName.localeCompare(left.fileName))
  if (reports.length === 0) {
    return { error: 'report-file-missing', exists: false, report: null, reportPath: null, stats: null }
  }

  const latest = reports[0]
  try {
    return {
      error: null,
      exists: true,
      report: JSON.parse(readFileSync(latest.reportPath, 'utf8')),
      reportPath: latest.reportPath,
      stats: latest.stats
    }
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : String(error),
      exists: true,
      report: null,
      reportPath: latest.reportPath,
      stats: latest.stats
    }
  }
}

function inspectBrowserWindowSecondDisplayReport(baseDir = rootDir) {
  const latest = findLatestJsonReport(baseDir, 'out/browserwindow-second-display', 'browserwindow-second-display-report-')
  if (!latest.report) {
    return {
      ageMs: null,
      displayCount: null,
      error: latest.error,
      exists: latest.exists,
      reportPath: latest.reportPath,
      valid: false
    }
  }
  const report = latest.report
  const age = reportAgeMs(report, latest.stats)
  const placement = report.placement && typeof report.placement === 'object' ? report.placement : {}
  const targetMode = typeof report.targetMode === 'string'
    ? report.targetMode
    : typeof placement.targetMode === 'string'
      ? placement.targetMode
      : null
  const placementModeAccepted = placement.targetDisplayIsSecondary === true ||
    (targetMode === 'single-display-fallback' && placement.singleDisplayFallback === true)
  const valid = report.schemaVersion === 'devhub-browserwindow-second-display-v1' &&
    latest.stats.mtimeMs <= Date.now() + 5 * 60 * 1000 &&
    age <= MAX_EXTERNAL_ARTIFACT_AGE_MS &&
    report.blocked === false &&
    report.passed === true &&
    placement.passed === true &&
    normalizeNumber(report.displayCount) >= 1 &&
    placementModeAccepted &&
    placement.targetDisplayMatched === true &&
    placement.browserWindowInsideTargetWorkArea === true
  return {
    ageMs: age,
    displayCount: normalizeNumber(report.displayCount),
    error: valid ? null : 'browserwindow-second-display-report-invalid-or-stale',
    exists: true,
    matchedDisplayId: placement.matchedDisplayId ?? null,
    reportPath: latest.reportPath,
    targetDisplayId: placement.targetDisplayId ?? null,
    targetMode,
    valid
  }
}

function inspectPhysicalMonitorHotplugReport(baseDir = rootDir) {
  const latest = findLatestJsonReport(baseDir, 'out/physical-monitor-hotplug', 'physical-monitor-hotplug-report-')
  if (!latest.report) {
    return {
      ageMs: null,
      error: latest.error,
      exists: latest.exists,
      reportPath: latest.reportPath,
      valid: false
    }
  }
  const report = latest.report
  const age = reportAgeMs(report, latest.stats)
  const baselineDisplayCount = normalizeNumber(report.baselineDisplayCount)
  const minDisplayCount = normalizeNumber(report.minDisplayCount)
  const finalDisplayCount = normalizeNumber(report.finalDisplayCount)
  const physicalHotplugPassed = baselineDisplayCount >= 2 &&
    minDisplayCount < baselineDisplayCount &&
    finalDisplayCount >= baselineDisplayCount &&
    report.removalObserved === true &&
    report.reconnectionObserved === true
  const singleDisplayFallback = report.singleDisplayFallback === true &&
    report.hotplugNotTested === true &&
    report.targetMode === 'single-display-fallback' &&
    baselineDisplayCount === 1 &&
    minDisplayCount === 1 &&
    finalDisplayCount === 1
  const valid = report.schemaVersion === 'devhub-physical-monitor-hotplug-v1' &&
    latest.stats.mtimeMs <= Date.now() + 5 * 60 * 1000 &&
    age <= MAX_EXTERNAL_ARTIFACT_AGE_MS &&
    report.blocked === false &&
    report.passed === true &&
    normalizeNumber(report.durationSeconds) >= 10 &&
    (physicalHotplugPassed || singleDisplayFallback)
  return {
    ageMs: age,
    baselineDisplayCount,
    error: valid ? null : 'physical-monitor-hotplug-report-invalid-or-stale',
    exists: true,
    finalDisplayCount,
    minDisplayCount,
    singleDisplayFallback,
    targetMode: typeof report.targetMode === 'string' ? report.targetMode : null,
    reportPath: latest.reportPath,
    valid
  }
}

function samePositiveIntegerSet(left, right) {
  if (!Array.isArray(left) || !Array.isArray(right)) return false
  const normalize = values => [...new Set(values)].sort((a, b) => a - b)
  const normalizedLeft = normalize(left)
  const normalizedRight = normalize(right)
  return normalizedLeft.length === left.length &&
    normalizedRight.length === right.length &&
    normalizedLeft.every(value => Number.isInteger(value) && value > 0) &&
    normalizedRight.every(value => Number.isInteger(value) && value > 0) &&
    normalizedLeft.every((value, index) => value === normalizedRight[index])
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

function zeroEgressWfpTraceValid(trace) {
  const processIds = Array.isArray(trace?.processIds) ? trace.processIds : []
  const intervals = Array.isArray(trace?.attributionIntervals) ? trace.attributionIntervals : []
  const traceStart = wfpUtcTimeKey(trace?.startedAt)
  const traceEnd = wfpUtcTimeKey(trace?.endedAt)
  return trace?.schemaVersion === 'devhub-temporal-lineage-filtered-wfp-connections-v2' &&
    trace?.provider === zeroEgressWfpProvider &&
    samePositiveIntegerSet(trace?.eventIds, zeroEgressWfpEventIds) &&
    processIds.length > 0 &&
    processIds.every(processId => Number.isInteger(processId) && processId > 0) &&
    new Set(processIds).size === processIds.length &&
    trace?.attributionMethod === 'event-data-process-id-and-time-window' &&
    trace?.authoritativeProcessAttribution === true &&
    traceStart !== null && traceEnd !== null && traceEnd > traceStart &&
    intervals.length > 0 &&
    processIds.every(processId => intervals.some(interval => interval?.processId === processId)) &&
    intervals.every((interval, index) => {
      const start = wfpUtcTimeKey(interval?.startAt)
      const end = wfpUtcTimeKey(interval?.endAt)
      return Number.isInteger(interval?.processId) &&
      processIds.includes(interval.processId) &&
      start !== null && end !== null &&
      start >= traceStart && end <= traceEnd && end > start &&
      typeof interval?.source === 'string' &&
      interval.source.trim().length > 0 &&
      intervals.slice(0, index).every(previous => previous.processId !== interval.processId ||
        wfpUtcTimeKey(previous.endAt) <= start)
    }) &&
    wfpSummaryCountsValid(trace) &&
    trace.unclassifiedDirectionEventCount === 0 &&
    trace.collectorPassed === true
}

function zeroEgressWfpControlsValid(positiveControl, negativeControl) {
  return positiveControl?.passed === true &&
    positiveControl?.authoritativeProcessAttribution === true &&
    positiveControl?.attributionMethod === 'event-data-process-id-and-time-window' &&
    positiveControl?.tcpIpDiagnosticPassed === true &&
    Number.isInteger(positiveControl?.filteredProcessId) &&
    positiveControl.filteredProcessId === positiveControl?.trafficProcessId &&
    positiveControl?.expectedMinimumNonLoopbackOutboundEventCount === 1 &&
    zeroEgressWfpTraceValid(positiveControl?.wfpTrace) &&
    samePositiveIntegerSet(positiveControl.wfpTrace.processIds, [positiveControl.filteredProcessId]) &&
    positiveControl.wfpTrace.nonLoopbackOutboundEventCount >= 1 &&
    negativeControl?.passed === true &&
    negativeControl?.authoritativeProcessAttribution === true &&
    negativeControl?.attributionMethod === 'event-data-process-id-and-time-window' &&
    negativeControl?.tcpIpDiagnosticPassed === true &&
    Number.isInteger(negativeControl?.filteredProcessId) &&
    Number.isInteger(negativeControl?.trafficProcessId) &&
    negativeControl.filteredProcessId !== negativeControl.trafficProcessId &&
    negativeControl?.expectedNonLoopbackOutboundEventCount === 0 &&
    zeroEgressWfpTraceValid(negativeControl?.wfpTrace) &&
    samePositiveIntegerSet(negativeControl.wfpTrace.processIds, [negativeControl.filteredProcessId]) &&
    negativeControl.wfpTrace.nonLoopbackOutboundEventCount === 0 &&
    zeroEgressWfpTraceValid(negativeControl?.trafficWfpTrace) &&
    samePositiveIntegerSet(negativeControl.trafficWfpTrace.processIds, [negativeControl.trafficProcessId]) &&
    negativeControl.trafficWfpTrace.nonLoopbackOutboundEventCount >= 1
}

function zeroEgressWfpAuditPolicyValid(policy) {
  const snapshotValid = (snapshot, setting) =>
    snapshot?.setting === setting &&
    typeof snapshot?.artifactPath === 'string' &&
    snapshot.artifactPath.length > 0 &&
    Number.isInteger(snapshot?.artifactSizeBytes) &&
    snapshot.artifactSizeBytes > 0 &&
    typeof snapshot?.artifactSha256 === 'string' &&
    /^[a-f0-9]{64}$/u.test(snapshot.artifactSha256)
  return policy?.schemaVersion === 'devhub-wfp-audit-policy-lifecycle-v1' &&
    policy?.subcategoryGuid === zeroEgressWfpAuditSubcategoryGuid &&
    Number.isInteger(policy?.ownerProcessId) &&
    policy.ownerProcessId > 0 &&
    Number.isInteger(policy?.originalSetting) &&
    policy.originalSetting >= 0 &&
    policy.originalSetting <= 3 &&
    policy?.enabledSetting === 3 &&
    policy?.enableVerified === true &&
    policy?.restoreVerified === true &&
    policy?.concurrentPolicyChangeDetected === false &&
    policy?.pendingMarkerRemoved === true &&
    typeof policy?.restoreApplied === 'boolean' &&
    snapshotValid(policy?.originalSnapshot, policy.originalSetting) &&
    snapshotValid(policy?.enabledSnapshot, policy.enabledSetting) &&
    snapshotValid(policy?.beforeRestoreSnapshot, policy.beforeRestoreSnapshot?.setting) &&
    [policy.originalSetting, policy.enabledSetting].includes(policy.beforeRestoreSnapshot.setting) &&
    snapshotValid(policy?.restoredSnapshot, policy.originalSetting)
}

function inspectZeroEgressCaptureReport(baseDir = rootDir) {
  const latest = findLatestJsonReport(baseDir, 'out/zero-egress-capture', 'zero-egress-report-')
  if (!latest.report) {
    return {
      ageMs: null,
      error: latest.error,
      exists: latest.exists,
      packetCount: null,
      reportPath: latest.reportPath,
      valid: false
    }
  }
  const report = latest.report
  const age = reportAgeMs(report, latest.stats)
  const processEtw = report.processEtw
  if ([NATIVE_G5_SCHEMA, NATIVE_G5_DEFERRED_SCHEMA].includes(report.schemaVersion)) {
    const valid = latest.stats.mtimeMs <= Date.now() + 5 * 60 * 1000 && age <= MAX_EXTERNAL_ARTIFACT_AGE_MS && verifyNativeG5CaptureArtifact(report, latest.reportPath)
    return { ageMs: age, exists: true, valid, appScopedPassed: valid, durationSeconds: report.durationSeconds, error: valid ? null : 'zero-egress-native-g5-report-invalid-or-stale', reportPath: latest.reportPath, packetCount: null, globalPacketCount: null, nonLoopbackEndpointCount: report.processNetwork?.nonLoopbackEndpointCount ?? null, processEtwPassed: valid, processWfpPassed: false, auditPolicyRestored: null, nativeG5Passed: valid }
  }
  const targetTrace = processEtw?.targetTrace
  const providerFilter = targetTrace?.providerFilter
  const processTree = processEtw?.processTree
  const positiveControl = processEtw?.positiveControl
  const negativeControl = processEtw?.negativeControl
  const processWfp = report.processWfp
  const targetWfpTrace = processWfp?.targetTrace
  const attributionProcessIds = Array.isArray(targetTrace?.postExportAttribution?.processIds)
    ? targetTrace.postExportAttribution.processIds
    : []
  const attributionIntervals = Array.isArray(targetTrace?.postExportAttribution?.intervals)
    ? targetTrace.postExportAttribution.intervals
    : []
  const temporalIntervalsValid = attributionIntervals.length > 0 &&
    attributionProcessIds.length > 0 &&
    attributionProcessIds.every(processId =>
      Number.isInteger(processId) &&
      processId > 0 &&
      attributionIntervals.some(interval => interval?.processId === processId)
    ) &&
    attributionIntervals.every(interval =>
      Number.isInteger(interval?.processId) &&
      attributionProcessIds.includes(interval.processId) &&
      typeof interval?.startAt === 'string' &&
      typeof interval?.endAt === 'string' &&
      Number.isFinite(Date.parse(interval.startAt)) &&
      Number.isFinite(Date.parse(interval.endAt)) &&
      Date.parse(interval.endAt) > Date.parse(interval.startAt) &&
      typeof interval?.source === 'string' &&
      interval.source.length > 0
    )
  const processTreePassed = processTree?.schemaVersion === 'devhub-zero-egress-process-lineage-v2' &&
    processTree?.passed === true &&
    processTree?.stable === true &&
    processTree?.sampleRowsValid === true &&
    processTree?.sampledProcessIdsCoveredByLineage === true &&
    processTree?.rootIdentityStable === true &&
    typeof processTree?.pidReuseDetected === 'boolean' &&
    typeof processTree?.nonLineagePidReuseDetected === 'boolean' &&
    Number.isInteger(processTree?.nonLineagePidReuseCount) &&
    processTree.nonLineagePidReuseCount >= 0 &&
    Array.isArray(processTree?.nonLineagePidReuseEvents) &&
    processTree.nonLineagePidReuseEvents.length === processTree.nonLineagePidReuseCount &&
    processTree?.crossLineagePidReuseSafelyBounded === true &&
    processTree?.temporalAttributionRequired === true &&
    processTree?.temporalAttributionIntervalsValid === true &&
    processTree?.sampledIdentityCoverageValid === true &&
    processTree?.temporalAttributionIntervalCount === attributionIntervals.length &&
    JSON.stringify(processTree?.temporalAttributionIntervals) === JSON.stringify(attributionIntervals) &&
    Array.isArray(processTree?.lineageProcessIds) &&
    samePositiveIntegerSet(processTree.lineageProcessIds, attributionProcessIds)
  const diagnosticEtwPassed = processEtw?.schemaVersion === 'devhub-zero-egress-process-etw-v4' &&
    processEtw?.passed === true &&
    processEtw?.provider === zeroEgressEtwProvider &&
    processEtw?.diagnosticOnly === true &&
    processEtw?.authoritativeProcessAttribution === false &&
    typeof processEtw?.attributionLimitation === 'string' &&
    processEtw.attributionLimitation.length > 0 &&
    targetTrace?.schemaVersion === 'devhub-temporal-lineage-filtered-tcpip-etw-trace-v3' &&
    targetTrace?.provider === zeroEgressEtwProvider &&
    typeof targetTrace?.sessionName === 'string' &&
    targetTrace.sessionName.startsWith('DevHubR9ZeroEgress-') &&
    targetTrace?.namedSessionIsolation === true &&
    targetTrace?.statusProbe === 'logman query -ets' &&
    targetTrace?.passed === true &&
    targetTrace?.collectorPassed === true &&
    targetTrace?.diagnosticOnly === true &&
    targetTrace?.authoritativeProcessAttribution === false &&
    typeof targetTrace?.attributionLimitation === 'string' &&
    targetTrace.attributionLimitation.length > 0 &&
    targetTrace?.measurementDurationSeconds >= 60 &&
    providerFilter?.enabled === true &&
    providerFilter?.requestedNonLoopbackOnly === true &&
    providerFilter?.rawTraceMayContainUnattributedEvents === true &&
    providerFilter?.processIdFilterEnabled === false &&
    Array.isArray(providerFilter?.processIds) &&
    providerFilter.processIds.length === 0 &&
    providerFilter?.ipv4Address === zeroEgressEtwIpv4Filter &&
    providerFilter?.ipv6Address === zeroEgressEtwIpv6Filter &&
    targetTrace?.postExportAttribution?.method === 'event-header-process-id-and-time-window' &&
    targetTrace?.postExportAttribution?.temporalIntervalsRequired === true &&
    temporalIntervalsValid &&
    Number.isInteger(targetTrace?.pidMatchedEventCount) &&
    Number.isInteger(targetTrace?.temporalExcludedEventCount) &&
    targetTrace.pidMatchedEventCount === targetTrace.eventCount + targetTrace.temporalExcludedEventCount &&
    targetTrace?.eventStreamReader === 'System.Diagnostics.Eventing.Reader.EventLogReader' &&
    targetTrace?.etlBelowSafeSizeLimit === true &&
    positiveControl?.tcpIpDiagnosticPassed === true &&
    negativeControl?.tcpIpDiagnosticPassed === true &&
    processTreePassed
  const wfpControlsPassed = zeroEgressWfpControlsValid(positiveControl, negativeControl)
  const processWfpPassed = processWfp?.schemaVersion === 'devhub-zero-egress-process-wfp-audit-v2' &&
    processWfp?.completeTrafficCoverage === true &&
    processWfp?.passed === true &&
    processWfp?.provider === zeroEgressWfpProvider &&
    samePositiveIntegerSet(processWfp?.eventIds, zeroEgressWfpEventIds) &&
    processWfp?.attributionMethod === 'event-data-process-id-and-time-window' &&
    processWfp?.authoritativeProcessAttribution === true &&
    JSON.stringify(processWfp?.positiveControl) === JSON.stringify(positiveControl) &&
    JSON.stringify(processWfp?.negativeControl) === JSON.stringify(negativeControl) &&
    zeroEgressWfpTraceValid(targetWfpTrace) &&
    targetWfpTrace?.completeTrafficCoverage === true &&
    targetWfpTrace?.passed === true &&
    targetWfpTrace?.nonLoopbackOutboundEventCount === 0 &&
    targetWfpTrace?.unclassifiedOutboundEventCount === 0 &&
    targetWfpTrace?.measurementDurationSeconds >= 60 &&
    samePositiveIntegerSet(targetWfpTrace?.processIds, processTree?.lineageProcessIds) &&
    JSON.stringify(targetWfpTrace?.attributionIntervals) === JSON.stringify(attributionIntervals) &&
    processWfp?.processTree?.schemaVersion === 'devhub-zero-egress-process-lineage-v2' &&
    processWfp?.processTree?.passed === true &&
    samePositiveIntegerSet(processWfp?.processTree?.lineageProcessIds, processTree?.lineageProcessIds) &&
    wfpControlsPassed
  const appScopedPass = report.appScopedPassed === true &&
    report.processNetwork?.nonLoopbackEndpointCount === 0 &&
    Array.isArray(report.processNetwork?.processIds) &&
    report.processNetwork.processIds.length > 0 &&
    report.target?.spawnError === null &&
    report.target?.aliveAtEnd === true &&
    diagnosticEtwPassed &&
    processWfpPassed &&
    zeroEgressWfpAuditPolicyValid(report.wfpAuditPolicy)
  const valid = report.schemaVersion === 'devhub-zero-egress-capture-v1' &&
    latest.stats.mtimeMs <= Date.now() + 5 * 60 * 1000 &&
    age <= MAX_EXTERNAL_ARTIFACT_AGE_MS &&
    report.blocked === false &&
    report.passed === true &&
    appScopedPass &&
    normalizeNumber(report.durationSeconds) >= 60 &&
    report.preflight?.ready === true &&
    report.preflight?.pktmonAvailable === true &&
    report.preflight?.netshAvailable === true &&
    report.preflight?.logmanAvailable === true &&
    report.preflight?.tracerptAvailable === true &&
    report.preflight?.auditpolAvailable === true &&
    report.preflight?.administrator?.isAdministrator === true
  return {
    appScopedPassed: report.appScopedPassed === true,
    ageMs: age,
    auditPolicyRestored: report.wfpAuditPolicy?.restoreVerified === true && report.wfpAuditPolicy?.pendingMarkerRemoved === true,
    durationSeconds: normalizeNumber(report.durationSeconds),
    error: valid ? null : 'zero-egress-capture-report-invalid-or-stale',
    exists: true,
    globalPacketCount: typeof report.globalPacketCount === 'number' ? report.globalPacketCount : null,
    nonLoopbackEndpointCount: typeof report.processNetwork?.nonLoopbackEndpointCount === 'number' ? report.processNetwork.nonLoopbackEndpointCount : null,
    packetCount: typeof report.packetCount === 'number' ? report.packetCount : null,
    processEtwPassed: diagnosticEtwPassed,
    processWfpPassed,
    reportPath: latest.reportPath,
    valid
  }
}

function serviceIsVerifiable(serviceReport, adminReport) {
  return adminReport.isAdministrator === true &&
    serviceReport.installed === true &&
    serviceReport.scExitCode === 0 &&
    typeof serviceReport.status === 'string' &&
    serviceReport.status.length > 0 &&
    serviceReport.status !== 'not-installed' &&
    serviceReport.status !== 'query-failed' &&
    serviceReport.status !== 'unknown'
}

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

function runSelfTest() {
  const tempRoot = mkdtempSync(join(tmpdir(), 'devhub-r8-external-blockers-'))
  try {
    const browserWindowReportDir = join(tempRoot, 'out/browserwindow-second-display')
    mkdirSync(browserWindowReportDir, { recursive: true })
    const browserWindowReportPath = join(browserWindowReportDir, 'browserwindow-second-display-report-valid.json')
    writeFileSync(browserWindowReportPath, JSON.stringify({
      schemaVersion: 'devhub-browserwindow-second-display-v1',
      blocked: false,
      capturedAt: new Date().toISOString(),
      displayCount: 1,
      passed: true,
      targetMode: 'single-display-fallback',
      placement: {
        browserWindowInsideTargetWorkArea: true,
        matchedDisplayId: 1,
        passed: true,
        primaryDisplayId: 1,
        singleDisplayFallback: true,
        targetDisplayId: 1,
        targetDisplayIsSecondary: false,
        targetDisplayMatched: true,
        targetMode: 'single-display-fallback'
      }
    }, null, 2), 'utf8')
    const browserWindowReport = inspectBrowserWindowSecondDisplayReport(tempRoot)
    assert(browserWindowReport.valid === true, 'valid BrowserWindow single-display fallback report should be accepted')
    const invalidBrowserWindowReportPath = join(browserWindowReportDir, 'browserwindow-second-display-report-z-invalid.json')
    writeFileSync(invalidBrowserWindowReportPath, JSON.stringify({
      schemaVersion: 'devhub-browserwindow-second-display-v1',
      blocked: false,
      capturedAt: new Date().toISOString(),
      displayCount: 2,
      passed: true,
      placement: {
        browserWindowInsideTargetWorkArea: true,
        matchedDisplayId: 1,
        passed: false,
        primaryDisplayId: 1,
        targetDisplayId: 2,
        targetDisplayIsSecondary: true,
        targetDisplayMatched: false
      }
    }, null, 2), 'utf8')
    const invalidBrowserWindowReport = inspectBrowserWindowSecondDisplayReport(tempRoot)
    assert(invalidBrowserWindowReport.valid === false, 'BrowserWindow second-display report must reject primary-display placement')

    const physicalMonitorReportDir = join(tempRoot, 'out/physical-monitor-hotplug')
    mkdirSync(physicalMonitorReportDir, { recursive: true })
    writeFileSync(join(physicalMonitorReportDir, 'physical-monitor-hotplug-report-valid.json'), JSON.stringify({
      schemaVersion: 'devhub-physical-monitor-hotplug-v1',
      baselineDisplayCount: 1,
      blocked: false,
      capturedAt: new Date().toISOString(),
      durationSeconds: 30,
      finalDisplayCount: 1,
      hotplugNotTested: true,
      minDisplayCount: 1,
      passed: true,
      reconnectionObserved: false,
      removalObserved: false,
      singleDisplayFallback: true,
      targetMode: 'single-display-fallback'
    }, null, 2), 'utf8')
    const physicalMonitorReport = inspectPhysicalMonitorHotplugReport(tempRoot)
    assert(physicalMonitorReport.valid === true, 'valid physical monitor single-display fallback report should be accepted')

    const zeroEgressReportDir = join(tempRoot, 'out/zero-egress-capture')
    mkdirSync(zeroEgressReportDir, { recursive: true })
    const etwTrace = (eventCount, processIds, durationSeconds = 2) => {
      const startedAt = '2026-06-08T00:00:00.000Z'
      const endedAt = new Date(Date.parse(startedAt) + durationSeconds * 1000).toISOString()
      const intervals = processIds.map(processId => ({
        processId,
        startAt: startedAt,
        endAt: endedAt,
        source: 'self-test'
      }))
      return {
        schemaVersion: 'devhub-temporal-lineage-filtered-tcpip-etw-trace-v3',
        provider: zeroEgressEtwProvider,
        sessionName: `DevHubR9ZeroEgress-self-test-${processIds.join('-')}`,
        namedSessionIsolation: true,
        statusProbe: 'logman query -ets',
        providerFilter: {
          enabled: true,
          processIdFilterEnabled: false,
          processIds: [],
          ipv4Address: zeroEgressEtwIpv4Filter,
          ipv6Address: zeroEgressEtwIpv6Filter,
          requestedNonLoopbackOnly: true,
          rawTraceMayContainUnattributedEvents: true
        },
        postExportAttribution: {
          required: true,
          method: 'event-header-process-id-and-time-window',
          temporalIntervalsRequired: true,
          processIds,
          intervals
        },
        eventStreamReader: 'System.Diagnostics.Eventing.Reader.EventLogReader',
        etlBelowSafeSizeLimit: true,
        collectorPassed: true,
        startedAt,
        endedAt,
        eventCount,
        pidMatchedEventCount: eventCount,
        temporalExcludedEventCount: 0,
        nonLoopbackEventCount: eventCount,
        durationSeconds
      }
    }
    const targetTrace = {
      ...etwTrace(0, [1234], 60),
      passed: true,
      diagnosticOnly: true,
      authoritativeProcessAttribution: false,
      attributionLimitation: 'TCP/IP event-header PID is diagnostic only.',
      measurementDurationSeconds: 60
    }
    const wfpTrace = (nonLoopbackOutboundEventCount, processIds, durationSeconds = 2) => {
      const startedAt = '2026-06-08T00:00:00.000Z'
      const endedAt = new Date(Date.parse(startedAt) + durationSeconds * 1000).toISOString()
      const eventCount = nonLoopbackOutboundEventCount
      return {
        schemaVersion: 'devhub-temporal-lineage-filtered-wfp-connections-v2',
        coverageScope: 'selected-security-connection-audit-records',
        providerDeliveryComplete: false,
        completeTrafficCoverage: false,
        query: {
          succeeded: true, enumerationCompleted: true, attemptCount: 1,
          successfulAttemptCount: 1, failedAttemptCount: 0, errorCode: null,
          startedAt: '2026-06-08T00:02:00.000Z', completedAt: '2026-06-08T00:02:00.001Z'
        },
        arrivalWait: {
          required: eventCount > 0, minimumPidMatchedEventCount: eventCount > 0 ? 1 : 0,
          timeoutMs: eventCount > 0 ? 20_000 : 0,
          pollIntervalMs: 500, attemptCount: 1, observedPidMatchedEventCount: eventCount,
          conditionSatisfied: eventCount > 0 ? true : null,
          startedAt: '2026-06-08T00:02:00.000Z', endedAt: '2026-06-08T00:02:00.001Z', elapsedMs: 1
        },
        foreignProcessEventCount: 0, unattributedEventCount: 0, unclassifiedTargetEventCount: 0,
        provider: zeroEgressWfpProvider,
        eventIds: [...zeroEgressWfpEventIds],
        attributionMethod: 'event-data-process-id-and-time-window',
        authoritativeProcessAttribution: true,
        processIds,
        attributionIntervals: processIds.map(processId => ({
          processId,
          startAt: startedAt,
          endAt: endedAt,
          source: 'self-test'
        })),
        startedAt,
        endedAt,
        scannedEventCount: eventCount,
        pidMatchedEventCount: eventCount,
        temporalExcludedEventCount: 0,
        eventCount,
        outboundEventCount: eventCount,
        inboundEventCount: 0,
        unclassifiedDirectionEventCount: 0,
        nonLoopbackOutboundEventCount,
        loopbackOrUnspecifiedOutboundEventCount: 0,
        unclassifiedOutboundEventCount: 0,
        collectorPassed: true
      }
    }
    const positiveControl = {
      passed: true,
      authoritativeProcessAttribution: true,
      attributionMethod: 'event-data-process-id-and-time-window',
      tcpIpDiagnosticPassed: true,
      filteredProcessId: 2234,
      trafficProcessId: 2234,
      expectedMinimumNonLoopbackOutboundEventCount: 1,
      trace: etwTrace(1, [2234]),
      wfpTrace: wfpTrace(1, [2234])
    }
    const negativeControl = {
      passed: true,
      authoritativeProcessAttribution: true,
      attributionMethod: 'event-data-process-id-and-time-window',
      tcpIpDiagnosticPassed: true,
      filteredProcessId: 3234,
      trafficProcessId: 4234,
      expectedNonLoopbackOutboundEventCount: 0,
      trace: etwTrace(0, [3234]),
      wfpTrace: wfpTrace(0, [3234]),
      trafficWfpTrace: wfpTrace(1, [4234])
    }
    const processTree = {
      schemaVersion: 'devhub-zero-egress-process-lineage-v2',
      passed: true,
      stable: true,
      sampleRowsValid: true,
      sampledProcessIdsCoveredByLineage: true,
      rootIdentityStable: true,
      pidReuseDetected: false,
      nonLineagePidReuseDetected: false,
      nonLineagePidReuseCount: 0,
      nonLineagePidReuseEvents: [],
      crossLineagePidReuseSafelyBounded: true,
      temporalAttributionRequired: true,
      temporalAttributionIntervalsValid: true,
      temporalAttributionIntervalCount: targetTrace.postExportAttribution.intervals.length,
      temporalAttributionIntervals: targetTrace.postExportAttribution.intervals,
      sampledIdentityCoverageValid: true,
      lineageProcessIds: [1234]
    }
    const targetWfpTrace = {
      ...wfpTrace(0, [1234], 60),
      passed: true,
      measurementDurationSeconds: 60,
      attributionIntervals: targetTrace.postExportAttribution.intervals
    }
    const auditSnapshot = (setting, label) => ({
      setting,
      artifactPath: `wfp-audit-policy-self-test-${label}.csv`,
      artifactSizeBytes: 64,
      artifactSha256: 'a'.repeat(64)
    })
    const validZeroEgressReport = {
      schemaVersion: 'devhub-zero-egress-capture-v1',
      appScopedPassed: true,
      blocked: false,
      capturedAt: new Date().toISOString(),
      durationSeconds: 60,
      globalPacketCount: 42,
      packetCount: 42,
      passed: true,
      preflight: {
        administrator: { isAdministrator: true, user: 'DOMAIN\\operator' },
        pktmonAvailable: true,
        netshAvailable: true,
        logmanAvailable: true,
        tracerptAvailable: true,
        auditpolAvailable: true,
        ready: true,
        windows: true
      },
      target: {
        pid: 1234,
        spawnError: null,
        aliveAtEnd: true
      },
      processEtw: {
        schemaVersion: 'devhub-zero-egress-process-etw-v4',
        passed: true,
        provider: zeroEgressEtwProvider,
        diagnosticOnly: true,
        authoritativeProcessAttribution: false,
        attributionLimitation: 'TCP/IP event-header PID is diagnostic only.',
        positiveControl,
        negativeControl,
        targetTrace,
        processTree
      },
      processWfp: {
        schemaVersion: 'devhub-zero-egress-process-wfp-audit-v2',
        coverageScope: 'selected-security-connection-audit-records',
        providerDeliveryComplete: false,
        completeTrafficCoverage: false,
        limitedObservationPassed: true,
        // A claimed full pass must remain rejected for this finite source.
        passed: true,
        provider: zeroEgressWfpProvider,
        eventIds: [...zeroEgressWfpEventIds],
        attributionMethod: 'event-data-process-id-and-time-window',
        authoritativeProcessAttribution: true,
        positiveControl,
        negativeControl,
        targetTrace: targetWfpTrace,
        processTree
      },
      wfpAuditPolicy: {
        schemaVersion: 'devhub-wfp-audit-policy-lifecycle-v1',
        subcategoryGuid: zeroEgressWfpAuditSubcategoryGuid,
        ownerProcessId: 4321,
        originalSetting: 0,
        enabledSetting: 3,
        originalSnapshot: auditSnapshot(0, 'original'),
        enabledSnapshot: auditSnapshot(3, 'enabled'),
        beforeRestoreSnapshot: auditSnapshot(3, 'before-restore'),
        restoredSnapshot: auditSnapshot(0, 'restored'),
        enableVerified: true,
        restoreApplied: true,
        restoreVerified: true,
        concurrentPolicyChangeDetected: false,
        pendingMarkerRemoved: true
      },
      processNetwork: {
        nonLoopbackEndpointCount: 0,
        nonLoopbackEndpoints: [],
        processIds: [1234],
        sampleCount: 3
      }
    }
    writeFileSync(
      join(zeroEgressReportDir, 'zero-egress-report-valid.json'),
      JSON.stringify(validZeroEgressReport, null, 2),
      'utf8'
    )
    const zeroEgressReport = inspectZeroEgressCaptureReport(tempRoot)
    assert(zeroEgressWfpTraceValid(targetWfpTrace) === true, 'finite selected-record subpredicate has a strict positive')
    assert(zeroEgressWfpControlsValid(positiveControl, negativeControl) === true, 'control records do not prove full coverage')
    assert(zeroEgressReport.valid === false, 'selected connection records alone cannot close the full zero-egress gate')
    const invalidWfpReport = structuredClone(validZeroEgressReport)
    invalidWfpReport.processWfp.targetTrace.nonLoopbackOutboundEventCount = 1
    invalidWfpReport.processWfp.targetTrace.outboundEventCount = 1
    invalidWfpReport.processWfp.targetTrace.eventCount = 1
    invalidWfpReport.processWfp.targetTrace.pidMatchedEventCount = 1
    invalidWfpReport.processWfp.targetTrace.scannedEventCount = 1
    writeFileSync(
      join(zeroEgressReportDir, 'zero-egress-report-y-wfp-egress.json'),
      JSON.stringify(invalidWfpReport, null, 2),
      'utf8'
    )
    assert(inspectZeroEgressCaptureReport(tempRoot).valid === false, 'WFP-attributed target egress must be rejected even when diagnostic ETW is zero')
    rmSync(join(zeroEgressReportDir, 'zero-egress-report-y-wfp-egress.json'), { force: true })
    const unrestoredAuditReport = structuredClone(validZeroEgressReport)
    unrestoredAuditReport.wfpAuditPolicy.restoreVerified = false
    writeFileSync(
      join(zeroEgressReportDir, 'zero-egress-report-y-audit-unrestored.json'),
      JSON.stringify(unrestoredAuditReport, null, 2),
      'utf8'
    )
    assert(inspectZeroEgressCaptureReport(tempRoot).valid === false, 'unrestored WFP audit policy must be rejected')
    rmSync(join(zeroEgressReportDir, 'zero-egress-report-y-audit-unrestored.json'), { force: true })
    writeFileSync(join(zeroEgressReportDir, 'zero-egress-report-z-weak.json'), JSON.stringify({
      schemaVersion: 'devhub-zero-egress-capture-v1',
      appScopedPassed: true,
      blocked: false,
      capturedAt: new Date().toISOString(),
      durationSeconds: 60,
      packetCount: 0,
      passed: true,
      preflight: {
        administrator: { isAdministrator: true },
        pktmonAvailable: true,
        netshAvailable: true,
        logmanAvailable: true,
        tracerptAvailable: true,
        auditpolAvailable: true,
        ready: true
      },
      processNetwork: {
        nonLoopbackEndpointCount: 0,
        processIds: [1234]
      }
    }, null, 2), 'utf8')
    assert(inspectZeroEgressCaptureReport(tempRoot).valid === false, 'legacy pktmon and endpoint polling without Security/WFP evidence must be rejected')
    assert(serviceIsVerifiable({ installed: true, scExitCode: 0, status: 'Running' }, { isAdministrator: true }) === true, 'installed service must be accepted only with admin and scExitCode=0')
    assert(serviceIsVerifiable({ installed: true, scExitCode: 0, status: 'Running' }, { isAdministrator: false }) === false, 'installed service must reject non-admin verification')
    assert(externalBlockerReportSchemaVersion === 'devhub-r8-external-blockers-v1', 'external blocker report schemaVersion should stay stable')

    console.log('R8 external blockers self-test passed.')
  } finally {
    rmSync(tempRoot, { recursive: true, force: true })
  }
}

function probeZeroEgressPreflight() {
  const probe = run(process.execPath, [resolve(rootDir, 'scripts/verify-zero-egress-capture.mjs'), '--preflight'], 20_000)
  const parsed = parseJsonStdout(probe, {
    windows: process.platform === 'win32',
    pktmonAvailable: false,
    netshAvailable: false,
    logmanAvailable: false,
    tracerptAvailable: false,
    auditpolAvailable: false,
    administrator: admin,
    ready: false
  })

  return {
    windows: parsed.windows === true,
    pktmonAvailable: parsed.pktmonAvailable === true,
    netshAvailable: parsed.netshAvailable === true,
    logmanAvailable: parsed.logmanAvailable === true,
    tracerptAvailable: parsed.tracerptAvailable === true,
    auditpolAvailable: parsed.auditpolAvailable === true,
    administrator: {
      user: typeof parsed.administrator?.user === 'string' ? parsed.administrator.user : null,
      isAdministrator: parsed.administrator?.isAdministrator === true
    },
    ready: parsed.ready === true,
    status: probe.status
  }
}

function writeReport(reportPath, report) {
  mkdirSync(dirname(reportPath), { recursive: true })
  writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
}

const { quiet, selfTest, writeReportPath } = parseArguments(process.argv.slice(2))

if (selfTest) {
  runSelfTest()
  process.exit(0)
}

const serviceName = process.env.DEVHUB_WATCHDOG_SERVICE_NAME ?? 'devhub-watchdog'
const displays = probeDisplays()
const admin = probeAdministrator()
const service = probeService(serviceName)
const virtualDesktops = probeVirtualDesktopRegistry()
const projectLicense = probeProjectLicense()
const zeroEgressPreflight = probeZeroEgressPreflight()
const browserWindowSecondDisplay = inspectBrowserWindowSecondDisplayReport()
const physicalMonitorHotplug = inspectPhysicalMonitorHotplugReport()
const zeroEgressCapture = inspectZeroEgressCaptureReport()
const serviceVerifiable = serviceIsVerifiable(service, admin)

const gates = [
  {
    id: 'ASSERT_BROWSERWINDOW_SECOND_DISPLAY',
    passed: browserWindowSecondDisplay.valid,
    evidence: browserWindowSecondDisplay.valid
      ? `displayCount=${browserWindowSecondDisplay.displayCount}; targetMode=${browserWindowSecondDisplay.targetMode}; targetDisplayId=${browserWindowSecondDisplay.targetDisplayId}; matchedDisplayId=${browserWindowSecondDisplay.matchedDisplayId}`
      : `browserWindowSecondDisplayValid=false; displayCount=${displays.length}; reason=${browserWindowSecondDisplay.error ?? 'report-invalid'}`
  },
  {
    id: 'R8B_SPEC11_PHYSICAL_MONITOR_DISCONNECT_RECONNECT_READY',
    passed: physicalMonitorHotplug.valid,
    evidence: physicalMonitorHotplug.valid
      ? `baselineDisplayCount=${physicalMonitorHotplug.baselineDisplayCount}; minDisplayCount=${physicalMonitorHotplug.minDisplayCount}; finalDisplayCount=${physicalMonitorHotplug.finalDisplayCount}; targetMode=${physicalMonitorHotplug.targetMode}; singleDisplayFallback=${physicalMonitorHotplug.singleDisplayFallback}`
      : `physicalMonitorHotplugValid=false; displayCount=${displays.length}; reason=${physicalMonitorHotplug.error ?? 'report-invalid'}`
  },
  {
    id: 'R8B_SPEC11_TRUE_VD_SWITCH_EVENT_READY',
    passed: virtualDesktops.count >= 2 && process.env.DEVHUB_R8_VD_FOREGROUND_WATCH === '1',
    evidence: `registryDesktopCount=${virtualDesktops.count}; foregroundHookOptIn=${process.env.DEVHUB_R8_VD_FOREGROUND_WATCH === '1'}`
  },
  {
    id: 'R8C_SPEC17_ADMIN_SHELL',
    passed: admin.isAdministrator,
    evidence: admin.user ? `${admin.user}; admin=${admin.isAdministrator}` : `admin=${admin.isAdministrator}`
  },
  {
    id: 'R8C_SPEC17_WINDOWS_SERVICE_INSTALLED',
    passed: serviceVerifiable,
    evidence: serviceVerifiable
      ? `${serviceName} is installed; status=${service.status}; scExitCode=${service.scExitCode}; admin=${admin.isAdministrator}`
      : `${serviceName} verification incomplete; installed=${service.installed}; status=${service.status}; scExitCode=${service.scExitCode}; admin=${admin.isAdministrator}`
  },
  {
    id: 'H1_J16_ZERO_EGRESS_CAPTURE_READY',
    passed: zeroEgressCapture.valid,
    evidence: [
      `windows=${zeroEgressPreflight.windows}`,
      `pktmonAvailable=${zeroEgressPreflight.pktmonAvailable}`,
      `netshAvailable=${zeroEgressPreflight.netshAvailable}`,
      `logmanAvailable=${zeroEgressPreflight.logmanAvailable}`,
      `tracerptAvailable=${zeroEgressPreflight.tracerptAvailable}`,
      `auditpolAvailable=${zeroEgressPreflight.auditpolAvailable}`,
      `admin=${zeroEgressPreflight.administrator.isAdministrator}`,
      `preflightExitCode=${zeroEgressPreflight.status}`,
      `captureValid=${zeroEgressCapture.valid}`,
      `packetCount=${zeroEgressCapture.packetCount ?? 'missing'}`,
      `globalPacketCount=${zeroEgressCapture.globalPacketCount ?? 'missing'}`,
      `appScopedPassed=${zeroEgressCapture.appScopedPassed}`,
      `processEtwPassed=${zeroEgressCapture.processEtwPassed}`,
      `processWfpPassed=${zeroEgressCapture.processWfpPassed}`,
      `auditPolicyRestored=${zeroEgressCapture.auditPolicyRestored}`,
      `nonLoopbackEndpointCount=${zeroEgressCapture.nonLoopbackEndpointCount ?? 'missing'}`
    ].join('; ')
  }
].map(attachGateRunbook)

const report = {
  schemaVersion: externalBlockerReportSchemaVersion,
  generatedAt: new Date().toISOString(),
  serviceName,
  displays,
  admin,
  service,
  virtualDesktops,
  browserWindowSecondDisplay,
  physicalMonitorHotplug,
  projectLicense,
  zeroEgressCapture,
  zeroEgressPreflight,
  gates,
  passed: gates.every(gate => gate.passed)
}

if (!quiet) console.log(JSON.stringify(report, null, 2))
if (writeReportPath) writeReport(writeReportPath, report)
if (!report.passed) process.exitCode = 1
