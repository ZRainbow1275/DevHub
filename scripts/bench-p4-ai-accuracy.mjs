import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { _electron as electron } from '@playwright/test'

const APP_MAIN = 'out/main/index.js'
const DEFAULT_DURATION_MINUTES = 30
const DEFAULT_SAMPLE_INTERVAL_MS = 5000
const DEFAULT_EXPECTED_COMPLETIONS = 6
const MAX_FALSE_POSITIVES = 1
const MAX_DELAY_MS = 5000
const REPORT_SCHEMA_VERSION = 'devhub-p4-ai-accuracy-acceptance-v1'
const PROOF_KIND = 'p4-ai-accuracy-acceptance'
const ELECTRON_CLOSE_TIMEOUT_MS = 15000
const PROCESS_OBSERVATION_SCHEMA_VERSION = 'devhub-p4-process-observations-v1'

function terminateElectronProcess(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  if (process.platform === 'win32') {
    try {
      execFileSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        timeout: 5000,
        windowsHide: true
      })
      return true
    } catch {
      // Fall through to the direct child kill below.
    }
  }
  try {
    process.kill(pid, 'SIGKILL')
    return true
  } catch {
    return false
  }
}

async function closeElectronAppBounded(electronApp, {
  terminate = terminateElectronProcess,
  timeoutMs = ELECTRON_CLOSE_TIMEOUT_MS
} = {}) {
  let pid = null
  try {
    pid = electronApp.process()?.pid ?? null
  } catch {
    // The Playwright dispatcher may already be detached; close remains best effort.
  }
  let timer = null
  const closeResult = Promise.resolve()
    .then(() => electronApp.close())
    .then(
      () => ({ status: 'closed' }),
      (error) => ({ status: 'close-error', error: error instanceof Error ? error.message : String(error) })
    )
  const timeoutResult = new Promise((resolvePromise) => {
    timer = setTimeout(() => resolvePromise({ status: 'timed-out' }), timeoutMs)
  })
  const result = await Promise.race([closeResult, timeoutResult])
  if (timer) clearTimeout(timer)
  if (result.status === 'closed') return { ...result, pid, terminated: false }
  return { ...result, pid, terminated: terminate(pid) }
}

function optionNumber(name, fallback) {
  const arg = process.argv.find((item) => item.startsWith(`${name}=`))
  const envName = name.replace(/^--/, 'DEVHUB_').replace(/-/g, '_').toUpperCase()
  const raw = arg ? arg.slice(name.length + 1) : process.env[envName]
  const value = Number(raw)
  return Number.isFinite(value) && value >= 0 ? value : fallback
}

function optionString(name, fallback = '') {
  const arg = process.argv.find((item) => item.startsWith(`${name}=`))
  const envName = name.replace(/^--/, 'DEVHUB_').replace(/-/g, '_').toUpperCase()
  const raw = arg ? arg.slice(name.length + 1) : process.env[envName]
  return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : fallback
}

function hasFlag(name) {
  return process.argv.includes(name)
}

function normalizeText(value) {
  return String(value ?? '').trim().toLowerCase()
}

function claudeProcessIdentity(processInfo) {
  const processName = normalizeText(processInfo?.name).split(/[\\/]/).at(-1) ?? ''
  const command = String(processInfo?.command ?? '')
  if (
    processName === 'node.exe' &&
    /node_modules[\\/]@cometix[\\/]claude-code[\\/]cli\.js(?:\s|$|")/iu.test(command)
  ) return '@cometix/claude-code'
  if (
    processName === 'claude.exe' &&
    /node_modules[\\/]@anthropic-ai[\\/]claude-code[\\/]bin[\\/]claude\.exe(?:\s|$|")/iu.test(command)
  ) return '@anthropic-ai/claude-code'
  if (
    (processName === 'cmd.exe' || processName === 'claude.cmd') &&
    /(?:^|[\\/\s"])(?:claude\.cmd|claude)(?:\s|$|")/iu.test(command)
  ) return 'claude-path-shim'
  return null
}

function readP4ProcessObservations(filePath) {
  if (!filePath) throw new Error('--process-observations is required')
  const absolutePath = resolve(filePath)
  if (!existsSync(absolutePath)) throw new Error(`P4 process observation file does not exist: ${filePath}`)
  const report = JSON.parse(readFileSync(absolutePath, 'utf8').replace(/^\uFEFF/u, ''))
  if (
    report?.schemaVersion !== PROCESS_OBSERVATION_SCHEMA_VERSION ||
    !Array.isArray(report?.processes) ||
    typeof report?.updatedAt !== 'string' ||
    !Number.isFinite(Date.parse(report.updatedAt))
  ) {
    throw new Error('P4 process observation manifest identity is invalid')
  }
  const seenPids = new Set()
  for (const entry of report.processes) {
    if (
      !Number.isInteger(entry?.pid) || entry.pid <= 0 || seenPids.has(entry.pid) ||
      (entry.alias !== 'p4-active' && entry.alias !== 'p4-idle') ||
      typeof entry.label !== 'string' || !entry.label.startsWith(entry.alias) ||
      (entry.state !== 'running' && entry.state !== 'exited') ||
      typeof entry.startedAt !== 'string' || !Number.isFinite(Date.parse(entry.startedAt))
    ) {
      throw new Error('P4 process observation manifest contains an invalid process entry')
    }
    seenPids.add(entry.pid)
  }
  return report.processes.filter((entry) => entry.state === 'running')
}

function parseTimestamp(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim().length > 0) {
    const numeric = Number(value)
    if (Number.isFinite(numeric)) return numeric
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return null
}

const ORACLE_SOURCES = new Set(['claude-code-hook', 'bench', 'runtime'])

function textOrEmpty(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function textOrUndefined(value) {
  const text = textOrEmpty(value)
  return text.length > 0 ? text : undefined
}

function normalizeCompletionEvent(item, index) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    throw new Error(`completion event ${index + 1} must be an object`)
  }
  const completedAt = parseTimestamp(item.completedAt ?? item.ts ?? item.timestamp)
  if (completedAt == null) {
    throw new Error(`completion event ${index + 1} is missing completedAt/ts/timestamp`)
  }

  const source = textOrEmpty(item.source)
  if (!ORACLE_SOURCES.has(source)) {
    throw new Error(`completion event ${index + 1} has an invalid source`)
  }
  const hookEventName = textOrEmpty(item.hookEventName ?? item.hook_event_name ?? item.eventName ?? item.event)
  if (!hookEventName) {
    throw new Error(`completion event ${index + 1} is missing a hook event name`)
  }
  const alias = textOrEmpty(item.alias ?? item.taskAlias ?? item.taskSubject ?? item.taskKey ?? item.sessionId)
  if (!alias) {
    throw new Error(`completion event ${index + 1} is missing an alias`)
  }

  return {
    alias,
    completedAt,
    cwd: textOrUndefined(item.cwd),
    hookEventName,
    raw: item,
    sessionId: textOrUndefined(item.sessionId ?? item.session_id),
    source,
    taskKey: textOrUndefined(item.taskKey ?? item.task_id ?? item.taskId),
    transcriptPath: textOrUndefined(item.transcriptPath ?? item.transcript_path)
  }
}

function parseCompletionJsonLines(text, filePath) {
  const lines = text.split(/\r?\n/).filter((line) => line.trim().length > 0)
  const parsed = []
  for (const [index, line] of lines.entries()) {
    try {
      parsed.push(JSON.parse(line))
    } catch (error) {
      if (index === lines.length - 1) break
      throw new Error(`Failed to parse completion event line ${index + 1} from ${filePath}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return parsed
}

function readCompletionEvents(filePath) {
  if (!filePath) return []
  const absolutePath = resolve(filePath)
  if (!existsSync(absolutePath)) return []
  const text = readFileSync(absolutePath, 'utf8').replace(/^\uFEFF/, '').trim()
  if (!text) return []

  const parsed = text.startsWith('[')
    ? JSON.parse(text)
    : parseCompletionJsonLines(text, absolutePath)

  const items = Array.isArray(parsed) ? parsed : [parsed]
  return items.map((item, index) => normalizeCompletionEvent(item, index))
}

async function waitForMainWindow(electronApp) {
  const deadline = Date.now() + 20000
  while (Date.now() < deadline) {
    const page = electronApp.windows().find((candidate) => candidate.url().includes('/out/renderer/index.html'))
    if (page) {
      await page.waitForLoadState('domcontentloaded')
      return page
    }
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error('Timed out while waiting for DevHub main window')
}

async function prepareMonitor(window) {
  const discoveryDialog = window.locator('[role="dialog"][aria-labelledby="auto-discovery-dialog-title"]')
  if (await discoveryDialog.isVisible().catch(() => false)) {
    await window.keyboard.press('Escape')
    await discoveryDialog.waitFor({ state: 'hidden', timeout: 15000 })
  }

  await window.evaluate(() => {
    window.dispatchEvent(new CustomEvent('devhub:open-monitor'))
  })
  await window.getByTestId('monitor-panel').waitFor({ state: 'visible', timeout: 15000 })
  await window.getByTestId('monitor-tab-ai-task').click({ timeout: 15000 })
  await window.locator('[data-testid="monitor-tab-ai-task"][data-active="true"]').waitFor({
    state: 'visible',
    timeout: 15000
  })

  await window.evaluate(async () => {
    window.devhub?.scanner?.subscribe?.()
    await window.devhub?.scanner?.getSnapshot?.().catch(() => null)
    await window.devhub?.aiTask?.scan?.().catch(() => [])
  })
}

async function runSelfTest() {
  const prepareSource = prepareMonitor.toString()
  const orderedMarkers = [
    'auto-discovery-dialog-title',
    'devhub:open-monitor',
    'monitor-panel',
    'monitor-tab-ai-task',
    'data-active="true"',
    'scanner?.subscribe'
  ]
  const markerPositions = orderedMarkers.map((marker) => prepareSource.indexOf(marker))
  const appSource = readFileSync(resolve('src/renderer/App.tsx'), 'utf8')
  const monitorPanelSource = readFileSync(resolve('src/renderer/components/monitor/MonitorPanel.tsx'), 'utf8')
  const completion = {
    alias: 'p4-active',
    completedAt: 1_000,
    hookEventName: 'Stop',
    sessionId: 'session-1'
  }
  let invalidSourceRejected = false
  try {
    normalizeCompletionEvent({ ...completion, source: 'unknown' }, 0)
  } catch {
    invalidSourceRejected = true
  }
  let normalCloseFinished = false
  const closedNormally = await closeElectronAppBounded({
    close: async () => {
      normalCloseFinished = true
    },
    process: () => {
      if (normalCloseFinished) throw new Error('Playwright dispatcher detached after close')
      return { pid: 101 }
    }
  }, { timeoutMs: 20, terminate: () => false })
  let terminatedPid = null
  const timedOutClose = await closeElectronAppBounded({
    close: () => new Promise(() => {}),
    process: () => ({ pid: 202 })
  }, {
    timeoutMs: 1,
    terminate: (pid) => {
      terminatedPid = pid
      return true
    }
  })
  const genuineClaudeIdentity = claudeProcessIdentity({
    name: 'node.exe',
    command: '"C:\\Program Files\\nodejs\\node.exe" C:\\Users\\HP\\AppData\\Roaming\\npm\\node_modules\\@cometix\\claude-code\\cli.js --name p4-active-1'
  })
  const falseClaudeIdentity = claudeProcessIdentity({
    name: 'node.exe',
    command: 'node C:\\dev\\claude-code-clone\\cli.js --name p4-active-1'
  })
  const processObservationTempDir = mkdtempSync(join(tmpdir(), 'devhub-p4-process-observations-'))
  const processObservationFixturePath = join(processObservationTempDir, 'observations.json')
  writeFileSync(processObservationFixturePath, JSON.stringify({
    schemaVersion: PROCESS_OBSERVATION_SCHEMA_VERSION,
    updatedAt: '2026-07-17T00:00:00.000Z',
    processes: [
      { alias: 'p4-active', label: 'p4-active-1', pid: 101, startedAt: '2026-07-17T00:00:00.000Z', state: 'running' },
      { alias: 'p4-idle', label: 'p4-idle', pid: 202, startedAt: '2026-07-17T00:00:00.000Z', state: 'exited' }
    ]
  }), 'utf8')
  const runningProcessObservations = readP4ProcessObservations(processObservationFixturePath)
  rmSync(processObservationTempDir, { force: true, recursive: true })
  const snapshotSource = readAiTaskSnapshot.toString()
  const cases = [
    {
      name: 'localized text selectors are absent',
      pass: !prepareSource.includes('hasText')
    },
    {
      name: 'navigation and scanner initialization remain ordered',
      pass: markerPositions.every((position, index) => position >= 0 && (index === 0 || position > markerPositions[index - 1]))
    },
    {
      name: 'monitor navigation failure is not swallowed',
      pass: prepareSource.includes("getByTestId('monitor-panel').waitFor")
        && prepareSource.includes("getByTestId('monitor-tab-ai-task').click")
    },
    {
      name: 'App keeps the open-monitor event contract',
      pass: appSource.includes("window.addEventListener('devhub:open-monitor', openMonitor)")
    },
    {
      name: 'MonitorPanel keeps the stable panel marker',
      pass: monitorPanelSource.includes('data-testid="monitor-panel"')
    },
    {
      name: 'MonitorPanel keeps the active AI task tab marker',
      pass: monitorPanelSource.includes('data-testid={`monitor-tab-${tab.id}`}')
        && monitorPanelSource.includes('data-active={activeTab === tab.id}')
        && monitorPanelSource.includes("id: 'ai-task'")
    },
    {
      name: 'completion identity is stable for an exact replay',
      pass: completionEventKey(completion) === completionEventKey({ ...completion })
    },
    {
      name: 'completion identity preserves later turns in the same session',
      pass: completionEventKey(completion) !== completionEventKey({ ...completion, completedAt: 2_000 })
    },
    {
      name: 'completion source is validated instead of coerced',
      pass: invalidSourceRejected
    },
    {
      name: 'P4 process evidence accepts the real Claude package identity and rejects lookalikes',
      pass: genuineClaudeIdentity === '@cometix/claude-code' && falseClaudeIdentity === null
    },
    {
      name: 'P4 process observations are schema checked and include only running workloads',
      pass: runningProcessObservations.length === 1 && runningProcessObservations[0].pid === 101
    },
    {
      name: 'P4 sampling uses targeted DevHub process lookup without broad rescans',
      pass: snapshotSource.includes('systemProcess?.getBasicInfo')
        && !snapshotSource.includes('systemProcess?.scan')
        && !snapshotSource.includes('aiTask?.scan')
    },
    {
      name: 'normal Electron close preserves the pre-close pid after Playwright detaches',
      pass: closedNormally.status === 'closed' && closedNormally.pid === 101 && closedNormally.terminated === false
    },
    {
      name: 'hung Electron close is bounded and terminates only its own process',
      pass: timedOutClose.status === 'timed-out' && timedOutClose.terminated === true && terminatedPid === 202
    }
  ]
  const failedCases = cases.filter((item) => !item.pass)
  const report = {
    allPassed: failedCases.length === 0,
    caseCount: cases.length,
    failedCaseCount: failedCases.length,
    cases
  }
  console.log(JSON.stringify(report, null, 2))
  if (failedCases.length > 0) process.exitCode = 1
}

async function readAiTaskSnapshot(window, processObservations) {
  const snapshot = await window.evaluate(async ({ observedProcesses }) => {
    const active = await window.devhub?.aiTask?.getActive?.().catch(() => []) ?? []
    const history = await window.devhub?.aiTask?.getHistory?.(250).catch(() => []) ?? []
    const processInfos = await Promise.all(observedProcesses.map(async (entry) => ({
      ...entry,
      info: await window.devhub?.systemProcess?.getBasicInfo?.(entry.pid).catch(() => null) ?? null
    })))
    const reportKeys = new Set()
    for (const task of active) {
      if (task?.id) reportKeys.add(task.id)
    }
    for (const entry of history.slice(-250)) {
      if (entry?.id) reportKeys.add(entry.id)
    }
    const reports = []
    for (const taskKey of reportKeys) {
      const report = await window.devhub?.aiTask?.getConfidenceReport?.(taskKey).catch(() => null)
      if (report) reports.push(report)
    }
    return { active, history, processInfos, reports }
  }, { observedProcesses: processObservations })

  const observedClaudeProcesses = snapshot.processInfos.flatMap((entry) => {
    const commandIdentity = claudeProcessIdentity(entry.info)
    const command = normalizeText(entry.info?.command)
    if (!commandIdentity || !command.includes(normalizeText(entry.label))) return []
    return [{
      alias: entry.alias,
      commandIdentity,
      label: entry.label,
      pid: entry.pid,
      processName: String(entry.info?.name ?? '')
    }]
  })
  return {
    active: snapshot.active,
    history: snapshot.history,
    observedClaudeProcesses,
    reports: snapshot.reports
  }
}

function displayName(taskOrHistory) {
  return taskOrHistory?.alias ?? taskOrHistory?.taskAlias ?? taskOrHistory?.id ?? ''
}

function matchesAlias(item, alias) {
  if (!alias) return false
  return normalizeText(displayName(item)).includes(normalizeText(alias))
}

function selectClaudePair(tasks, activeAlias, idleAlias) {
  const claudeTasks = tasks.filter((task) => task.toolType === 'claude-code')
  const active = activeAlias
    ? claudeTasks.find((task) => matchesAlias(task, activeAlias))
    : claudeTasks[0]
  const idle = idleAlias
    ? claudeTasks.find((task) => matchesAlias(task, idleAlias))
    : claudeTasks.find((task) => task.id !== active?.id)
  return { active, idle, claudeTasks }
}

function newHistory(history, startedAt) {
  return history.filter((entry) => Number(entry.endTime ?? 0) >= startedAt && entry.toolType === 'claude-code')
}

function matchEventsToHistory(events, history, aliasFallback) {
  const unusedHistory = history
    .filter((entry) => entry.status === 'completed')
    .sort((a, b) => Number(a.endTime ?? 0) - Number(b.endTime ?? 0))

  return events.map((event) => {
    const requiredAlias = normalizeText(event.alias || aliasFallback)
    const matchIndex = unusedHistory.findIndex((entry) => {
      if (requiredAlias && !normalizeText(displayName(entry)).includes(requiredAlias)) return false
      const endTime = Number(entry.endTime ?? 0)
      return Number.isFinite(endTime) && endTime >= event.completedAt - MAX_DELAY_MS
    })
    const historyEntry = matchIndex >= 0 ? unusedHistory.splice(matchIndex, 1)[0] : null
    const rawDelayMs = historyEntry ? Number(historyEntry.endTime ?? 0) - event.completedAt : null
    return {
      event,
      historyEntry,
      delayMs: typeof rawDelayMs === 'number' && Number.isFinite(rawDelayMs) ? Math.max(0, rawDelayMs) : null
    }
  })
}

function completionEventKey(event) {
  return [event.alias, event.taskKey ?? event.sessionId ?? 'event', event.completedAt, event.hookEventName]
    .map((value) => encodeURIComponent(String(value)))
    .join(':')
}

function completionEventWithinBounds(event, startedAt, finishedAt = Date.now()) {
  if (!startedAt) return true
  const upperBound = finishedAt + MAX_DELAY_MS
  return event.completedAt >= startedAt - MAX_DELAY_MS && event.completedAt <= upperBound
}

function toOraclePayload(event) {
  return {
    alias: event.alias,
    completedAt: event.completedAt,
    cwd: event.cwd,
    hookEventName: event.hookEventName,
    sessionId: event.sessionId,
    source: event.source,
    taskKey: event.taskKey,
    transcriptPath: event.transcriptPath
  }
}

async function flushCompletionOracleEvents(window, filePath, seenKeys, startedAt, finishedAt = Date.now()) {
  const events = readCompletionEvents(filePath).filter((event) => completionEventWithinBounds(event, startedAt, finishedAt))
  const freshEvents = []
  for (const event of events) {
    const key = completionEventKey(event)
    if (seenKeys.has(key)) continue
    seenKeys.add(key)
    freshEvents.push(toOraclePayload(event))
  }
  if (freshEvents.length === 0) return { errors: [], records: [] }

  return window.evaluate(async (eventsToRecord) => {
    if (!window.devhub?.aiTask?.recordCompletionOracle) {
      throw new Error('window.devhub.aiTask.recordCompletionOracle is unavailable')
    }

    const result = { errors: [], records: [] }
    for (const event of eventsToRecord) {
      try {
        const record = await window.devhub.aiTask.recordCompletionOracle(event)
        if (record) result.records.push(record)
      } catch (error) {
        result.errors.push(error instanceof Error ? error.message : String(error))
      }
    }
    return result
  }, freshEvents)
}

function check(pass, message, details = {}) {
  return { details, message, pass: Boolean(pass) }
}

async function main() {
  const durationMinutes = optionNumber('--duration-minutes', DEFAULT_DURATION_MINUTES)
  const sampleIntervalMs = optionNumber('--sample-interval-ms', DEFAULT_SAMPLE_INTERVAL_MS)
  const expectedCompletions = optionNumber('--expected-completions', DEFAULT_EXPECTED_COMPLETIONS)
  const activeAlias = optionString('--active-alias')
  const idleAlias = optionString('--idle-alias')
  const completionEventsPath = optionString('--completion-events')
  const processObservationsPath = optionString('--process-observations')
  const readyFile = optionString('--ready-file')
  const allowShort = hasFlag('--allow-short') || process.env.DEVHUB_P4_ALLOW_SHORT === '1'
  const durationMs = durationMinutes * 60000
  let runStartedAt = 0
  let runFinishedAt = 0
  let completionEvents = []
  let cleanup = null
  const samples = []
  const seenCompletionEventKeys = new Set()
  const oracleIngestionErrors = []
  const processObservationErrors = []
  const recordProcessObservationError = (error) => {
    const message = error instanceof Error ? error.message : String(error)
    if (!processObservationErrors.includes(message)) processObservationErrors.push(message)
  }

  if (!existsSync(APP_MAIN)) throw new Error(`Missing ${APP_MAIN}. Run pnpm build first.`)

  const electronApp = await electron.launch({
    args: [APP_MAIN, '--enable-dev-obs'],
    env: { ...process.env, ENABLE_DEV_OBS: '1' }
  })

  let selectedActive = null
  let selectedIdle = null

  try {
    const window = await waitForMainWindow(electronApp)
    await prepareMonitor(window)
    runStartedAt = Date.now()
    if (readyFile) {
      const readyPath = resolve(readyFile)
      mkdirSync(dirname(readyPath), { recursive: true })
      writeFileSync(readyPath, JSON.stringify({ pid: process.pid, runStartedAt }, null, 2), 'utf8')
    }

    while (Date.now() - runStartedAt < durationMs) {
      const oracleFlush = await flushCompletionOracleEvents(window, completionEventsPath, seenCompletionEventKeys, runStartedAt)
      oracleIngestionErrors.push(...oracleFlush.errors)
      let processObservations = []
      try {
        processObservations = readP4ProcessObservations(processObservationsPath)
      } catch (error) {
        recordProcessObservationError(error)
      }
      const snapshot = await readAiTaskSnapshot(window, processObservations)
      const selected = selectClaudePair(snapshot.active, activeAlias, idleAlias)
      selectedActive = selected.active ?? selectedActive
      selectedIdle = selected.idle ?? selectedIdle
      const claudeCount = Math.max(selected.claudeTasks.length, snapshot.observedClaudeProcesses.length)

      samples.push({
        elapsedMs: Date.now() - runStartedAt,
        activeCount: snapshot.active.length,
        aiTaskClaudeCount: selected.claudeTasks.length,
        claudeCount,
        observedClaudeProcesses: snapshot.observedClaudeProcesses,
        selectedActive: selectedActive ? { id: selectedActive.id, alias: selectedActive.alias, state: selectedActive.status?.state } : null,
        selectedIdle: selectedIdle ? { id: selectedIdle.id, alias: selectedIdle.alias, state: selectedIdle.status?.state } : null,
        confidenceReports: snapshot.reports,
        history: newHistory(snapshot.history, runStartedAt),
        oracleRecords: oracleFlush.records.length,
        ts: Date.now()
      })

      await new Promise((resolve) => setTimeout(resolve, sampleIntervalMs))
    }

    const finalOracleFlush = await flushCompletionOracleEvents(window, completionEventsPath, seenCompletionEventKeys, runStartedAt, Date.now())
    oracleIngestionErrors.push(...finalOracleFlush.errors)
    let finalProcessObservations = []
    try {
      finalProcessObservations = readP4ProcessObservations(processObservationsPath)
    } catch (error) {
      recordProcessObservationError(error)
    }
    const finalSnapshot = await readAiTaskSnapshot(window, finalProcessObservations)
    const finalSelected = selectClaudePair(finalSnapshot.active, activeAlias, idleAlias)
    selectedActive = finalSelected.active ?? selectedActive
    selectedIdle = finalSelected.idle ?? selectedIdle
    const finalClaudeCount = Math.max(finalSelected.claudeTasks.length, finalSnapshot.observedClaudeProcesses.length)
    samples.push({
      elapsedMs: Date.now() - runStartedAt,
      activeCount: finalSnapshot.active.length,
      aiTaskClaudeCount: finalSelected.claudeTasks.length,
      claudeCount: finalClaudeCount,
      confidenceReports: finalSnapshot.reports,
      final: true,
      history: newHistory(finalSnapshot.history, runStartedAt),
      oracleRecords: finalOracleFlush.records.length,
      observedClaudeProcesses: finalSnapshot.observedClaudeProcesses,
      selectedActive: selectedActive ? { id: selectedActive.id, alias: selectedActive.alias, state: selectedActive.status?.state } : null,
      selectedIdle: selectedIdle ? { id: selectedIdle.id, alias: selectedIdle.alias, state: selectedIdle.status?.state } : null,
      ts: Date.now()
    })
  } finally {
    runFinishedAt = Date.now()
    cleanup = await closeElectronAppBounded(electronApp)
  }

  completionEvents = readCompletionEvents(completionEventsPath).filter((event) => (
    completionEventWithinBounds(event, runStartedAt, runFinishedAt || Date.now())
  ))

  const observedHistory = newHistory(samples.at(-1)?.history ?? [], runStartedAt || Date.now())
  const activeCompletions = observedHistory.filter((entry) => {
    if (entry.status !== 'completed') return false
    if (activeAlias) return matchesAlias(entry, activeAlias)
    return true
  })
  const idleCompletions = observedHistory.filter((entry) => {
    if (entry.status !== 'completed') return false
    if (idleAlias) return matchesAlias(entry, idleAlias)
    return selectedIdle ? displayName(entry) === displayName(selectedIdle) || entry.id === selectedIdle.id : false
  })
  const eventMatches = matchEventsToHistory(completionEvents, observedHistory, activeAlias)
  const missedEvents = eventMatches.filter((match) => !match.historyEntry)
  const delaySamples = eventMatches
    .map((match) => match.delayMs)
    .filter((value) => typeof value === 'number' && Number.isFinite(value))
  const maxDelayMs = delaySamples.length > 0 ? Math.max(...delaySamples) : null
  const activeReports = samples.flatMap((sample) => sample.confidenceReports ?? []).filter((report) => {
    if (activeAlias) return normalizeText(report.taskKey).includes(normalizeText(activeAlias)) || normalizeText(report.taskId).includes(normalizeText(activeAlias))
    return selectedActive ? report.taskKey === selectedActive.id || report.taskId === selectedActive.id : true
  })
  const strongReportCount = activeReports.filter((report) => {
    const signalCount = report.signalContributions?.filter((item) => Number(item.weightedContribution ?? 0) > 0).length ?? report.activeIndicators?.length ?? 0
    return Number(report.completionScore ?? 0) >= 0.75 && signalCount >= 3
  }).length
  const acceptanceEligible = durationMinutes >= 30 && expectedCompletions >= 6 && completionEvents.length >= expectedCompletions
  const maxClaudeCount = Math.max(0, ...samples.map((sample) => sample.claudeCount))
  const maxObservedClaudeProcessCount = Math.max(0, ...samples.map((sample) => sample.observedClaudeProcesses?.length ?? 0))

  const checks = [
    check(acceptanceEligible || allowShort, '30 minute acceptance window and completion events are present, or allow-short is explicit', {
      acceptanceEligible,
      completionEvents: completionEvents.length,
      durationMinutes,
      expectedCompletions
    }),
    check(maxClaudeCount >= 2 && processObservationErrors.length === 0, 'two real Claude Code instances were observed by DevHub', {
      maxClaudeCount,
      maxObservedClaudeProcessCount,
      processObservationErrors
    }),
    check(activeCompletions.length >= expectedCompletions, 'active Claude instance produced all expected completion notifications', {
      activeCompletions: activeCompletions.length,
      expectedCompletions
    }),
    check(idleCompletions.length <= MAX_FALSE_POSITIVES, 'idle Claude instance did not produce false completion notifications', {
      falsePositives: idleCompletions.length,
      limit: MAX_FALSE_POSITIVES
    }),
    check(oracleIngestionErrors.length === 0, 'completion oracle events were ingested through DevHub IPC without errors', {
      errors: oracleIngestionErrors.slice(0, 5),
      errorCount: oracleIngestionErrors.length
    }),
    check(completionEvents.length > 0 && missedEvents.length === 0, 'all external real completion events were matched by DevHub history', {
      completionEvents: completionEvents.length,
      missedEvents: missedEvents.length
    }),
    check(maxDelayMs !== null && maxDelayMs < MAX_DELAY_MS, 'completion notification delay stayed below 5000ms', {
      maxDelayMs,
      limit: MAX_DELAY_MS
    }),
    check(strongReportCount > 0, 'active ConfidenceReport reached score >= 0.75 with at least three real signals', {
      strongReportCount
    })
  ]

  const passed = checks.every((item) => item.pass)
  const report = {
    schemaVersion: REPORT_SCHEMA_VERSION,
    generatedAt: new Date().toISOString(),
    hostPlatform: process.platform,
    proofKind: PROOF_KIND,
    acceptanceEligible,
    activeAlias,
    allowShort,
    checks,
    completionEventsPath: completionEventsPath || null,
    cleanup,
    durationMinutes,
    expectedCompletions,
    idleAlias,
    label: 'BENCH-P4.2-b',
    oracleIngestionErrors,
    processObservationErrors,
    processObservationsPath: processObservationsPath || null,
    runFinishedAt,
    runStartedAt,
    passed,
    sampleIntervalMs,
    samples,
    summary: {
      activeCompletions: activeCompletions.length,
      falsePositives: idleCompletions.length,
      maxDelayMs,
      missedEvents: missedEvents.length,
      oracleIngestionErrors: oracleIngestionErrors.length,
      sampleCount: samples.length,
      strongReportCount
    }
  }

  const reportDir = join(process.cwd(), 'perf-reports')
  mkdirSync(reportDir, { recursive: true })
  const reportPath = join(reportDir, `bench-p4-ai-accuracy-${new Date().toISOString().replace(/[:.]/g, '-')}.json`)
  writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8')
  console.log(JSON.stringify({ ...report, reportPath, samples: `[${samples.length} samples omitted from console]` }, null, 2))
  if (!passed) process.exitCode = 1
}

if (hasFlag('--self-test')) {
  await runSelfTest()
} else {
  await main()
}
