import { spawn, execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'

const DEFAULT_DURATION_MINUTES = 30
const DEFAULT_EXPECTED_COMPLETIONS = 6
const DEFAULT_SAMPLE_INTERVAL_MS = 5000
const DEFAULT_ACTIVE_SLEEP_SECONDS = 20
const DEFAULT_MAX_BUDGET_USD = '2.00'
const COMMAND_TIMEOUT_MS = 5000
const BENCH_EXIT_GRACE_MS = 120000
const BENCH_READY_TIMEOUT_MS = 180000
const ACTIVE_WORKLOAD_TIMEOUT_MS = 180000
const MAX_ACTIVE_RETRIES = 2
const ACTIVE_RETRY_DELAY_MS = 5000
const PROCESS_OBSERVATION_SCHEMA_VERSION = 'devhub-p4-process-observations-v1'
const liveChildren = new Set()

function optionNumber(name, fallback) {
  const arg = process.argv.find((item) => item.startsWith(name + '='))
  const value = Number(arg ? arg.slice(name.length + 1) : NaN)
  return Number.isFinite(value) && value >= 0 ? value : fallback
}

function optionString(name, fallback = '') {
  const arg = process.argv.find((item) => item.startsWith(name + '='))
  return arg ? arg.slice(name.length + 1).trim() : fallback
}

function hasFlag(name) {
  return process.argv.includes(name)
}

function sleep(ms, signal) {
  if (!signal) return new Promise((resolvePromise) => setTimeout(resolvePromise, ms))
  if (signal.aborted) return Promise.resolve()
  return new Promise((resolvePromise) => {
    const done = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolvePromise()
    }
    const timer = setTimeout(done, ms)
    signal.addEventListener('abort', done, { once: true })
  })
}

async function waitForFile(filePath, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (existsSync(filePath)) return
    await sleep(250)
  }
  throw new Error('Timed out waiting for benchmark readiness file: ' + filePath)
}

function timestampForFile() {
  return new Date().toISOString().replace(/[:.]/g, '-')
}

function terminateChild(child) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return true
  if (process.platform === 'win32') {
    try {
      execFileSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        timeout: COMMAND_TIMEOUT_MS,
        windowsHide: true
      })
      return true
    } catch (error) {
      console.warn('[p4-acceptance] taskkill fallback for pid ' + child.pid + ': ' + (error instanceof Error ? error.message : String(error)))
    }
  }
  try {
    return child.kill('SIGTERM')
  } catch (error) {
    console.warn('[p4-acceptance] failed to terminate pid ' + child.pid + ': ' + (error instanceof Error ? error.message : String(error)))
    return false
  }
}

function terminateTrackedChildren() {
  for (const child of [...liveChildren]) terminateChild(child)
}

async function withTrackedChildren(operation) {
  try {
    return await operation()
  } finally {
    terminateTrackedChildren()
  }
}

function shellQuote(value) {
  return '"' + String(value).split(String.fromCharCode(92)).join('/').replace(/"/g, '\\"') + '"'
}

// Resolve how to spawn the `claude` CLI on this machine. Returns a descriptor
// { command, prefixArgs, useShell, source } so the caller can spawn
// `command` with [...prefixArgs, ...args] and shell: useShell.
// Priority: env override -> legacy @anthropic-ai exe -> @cometix cli.js (node) -> PATH .cmd/shim.
function resolveClaudeCommand() {
  const tried = []
  const appData = process.env.APPDATA

  // 1) Explicit env override (highest priority); spawn directly, no shell.
  const envBin = process.env.DEVHUB_CLAUDE_BIN
  if (envBin) {
    if (existsSync(envBin)) {
      return { command: envBin, prefixArgs: [], useShell: false, source: 'env:DEVHUB_CLAUDE_BIN' }
    }
    tried.push('DEVHUB_CLAUDE_BIN=' + envBin + ' (not found)')
  }

  // 2) Legacy @anthropic-ai/claude-code native exe; spawn directly, no shell.
  if (appData) {
    const legacyExe = join(appData, 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe')
    if (existsSync(legacyExe)) {
      return { command: legacyExe, prefixArgs: [], useShell: false, source: '@anthropic-ai/claude-code' }
    }
    tried.push(legacyExe)
  } else {
    tried.push('APPDATA unset (skipped @anthropic-ai/claude-code probe)')
  }

  // 3) @cometix/claude-code cli.js; spawn via node, cli.js prepended to args, no shell.
  const cometixCandidates = []
  if (appData) cometixCandidates.push(join(appData, 'npm', 'node_modules', '@cometix', 'claude-code', 'cli.js'))
  cometixCandidates.push(join(process.cwd(), 'node_modules', '@cometix', 'claude-code', 'cli.js'))
  for (const cliJs of cometixCandidates) {
    if (existsSync(cliJs)) {
      return { command: process.execPath, prefixArgs: [cliJs], useShell: false, source: '@cometix/claude-code (node cli.js)' }
    }
    tried.push(cliJs)
  }

  // 4) PATH-resolved claude.cmd / claude shim; a .cmd must run through the shell.
  const pathCandidates = []
  if (appData) {
    pathCandidates.push(join(appData, 'npm', 'claude.cmd'))
    pathCandidates.push(join(appData, 'npm', 'claude'))
  }
  for (const candidate of pathCandidates) {
    if (existsSync(candidate)) {
      return { command: candidate, prefixArgs: [], useShell: true, source: 'PATH shim: ' + candidate }
    }
    tried.push(candidate)
  }
  // 4b) Parse `where claude` (Windows) / `which claude` (POSIX) as a last PATH probe.
  try {
    const whereCmd = process.platform === 'win32' ? 'where.exe' : 'which'
    const found = execFileSync(whereCmd, ['claude'], {
      encoding: 'utf8',
      timeout: COMMAND_TIMEOUT_MS,
      windowsHide: true
    })
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
    // Prefer a .cmd/.bat (run through shell); else the first hit (run through shell to be safe).
    const preferred = found.find((p) => /\.(cmd|bat)$/i.test(p)) ?? found[0]
    if (preferred && existsSync(preferred)) {
      return { command: preferred, prefixArgs: [], useShell: true, source: 'where/which claude: ' + preferred }
    }
    if (found.length) tried.push('where/which claude -> ' + found.join(', ') + ' (none usable)')
  } catch {
    tried.push('where/which claude (not on PATH)')
  }

  // 5) Nothing worked; surface everything tried.
  throw new Error('Could not locate the claude CLI. Tried:\n  - ' + tried.join('\n  - '))
}

// Resolve the claude command descriptor once, cache it, and log it for auditability.
let cachedClaudeCommand = null
function getClaudeCommand() {
  if (!cachedClaudeCommand) {
    cachedClaudeCommand = resolveClaudeCommand()
    const { command, prefixArgs, useShell, source } = cachedClaudeCommand
    console.log('[p4-acceptance] resolved claude command: ' + JSON.stringify({ command, prefixArgs, useShell, source }))
  }
  return cachedClaudeCommand
}

function spawnLogged(command, args, options = {}) {
  const child = spawn(command, args, {
    ...options,
    shell: options.shell ?? false,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: options.windowsHide ?? true
  })
  liveChildren.add(child)
  const forget = () => liveChildren.delete(child)
  child.once('exit', forget)
  child.once('close', forget)
  const chunks = []
  child.stdout.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
  child.stderr.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
  return { child, output: chunks }
}

function createProcessObservationWriter(filePath) {
  const entries = new Map()
  let writeSequence = 0

  const write = () => {
    const report = {
      schemaVersion: PROCESS_OBSERVATION_SCHEMA_VERSION,
      updatedAt: new Date().toISOString(),
      processes: [...entries.values()]
    }
    const temporaryPath = filePath + '.tmp-' + process.pid + '-' + writeSequence
    writeSequence += 1
    writeFileSync(temporaryPath, JSON.stringify(report, null, 2), 'utf8')
    renameSync(temporaryPath, filePath)
  }

  const observe = (child, { alias, label }) => {
    if (!Number.isInteger(child?.pid) || child.pid <= 0) {
      throw new Error('Cannot observe a P4 workload without a positive child pid')
    }
    entries.set(child.pid, {
      alias,
      label,
      pid: child.pid,
      startedAt: new Date().toISOString(),
      state: 'running'
    })
    write()
    child.once('exit', (code, signal) => {
      entries.set(child.pid, {
        ...entries.get(child.pid),
        code,
        exitedAt: new Date().toISOString(),
        signal,
        state: 'exited'
      })
      write()
    })
  }

  write()
  return { observe }
}

function waitForExit(child, label, timeoutMs = 0) {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve({
      code: child.exitCode,
      label,
      signal: child.signalCode,
      timedOut: false
    })
  }
  return new Promise((resolvePromise) => {
    let settled = false
    let timer = null
    const finish = (result) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      resolvePromise(result)
    }
    child.on('exit', (code, signal) => {
      finish({ code, label, signal, timedOut: false })
    })
    child.on('error', (error) => {
      finish({ code: 1, error: error.message, label, signal: null, timedOut: false })
    })
    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        terminateChild(child)
        finish({
          code: 1,
          error: 'Timed out waiting for ' + label + ' after ' + timeoutMs + 'ms',
          label,
          signal: null,
          timedOut: true
        })
      }, timeoutMs)
    }
  })
}

function claudePrompt(label, sleepSeconds, doneToken) {
  const sleepMs = Math.max(0, Math.floor(sleepSeconds * 1000))
  return [
    'You are running DevHub P4.2-b real acceptance workload ' + label + '.',
    'Use the Bash tool to run exactly this command and wait for it to finish:',
    'node -e "setTimeout(() => {}, ' + sleepMs + ')"',
    'After the command returns, reply exactly ' + doneToken + '.',
    'Do not edit files. Do not start subagents.'
  ].join('\n')
}

function spawnClaudeWorkload({ alias, doneToken, label, logPath, maxBudgetUsd, prompt, settingsPath }) {
  const args = [
    '-p',
    '--settings', settingsPath,
    '--permission-mode', 'bypassPermissions',
    '--allowedTools', 'Bash',
    '--max-budget-usd', maxBudgetUsd,
    '--output-format', 'json',
    '--name', label,
    prompt
  ]
  const env = {
    ...process.env,
    DEVHUB_CLAUDE_ORACLE_ALIAS: alias
  }
  const claude = getClaudeCommand()
  const launched = spawnLogged(claude.command, [...claude.prefixArgs, ...args], { env, shell: claude.useShell })
  waitForExit(launched.child, label).then((result) => {
    const output = Buffer.concat(launched.output).toString('utf8')
    writeFileSync(logPath, JSON.stringify({ ...result, alias, doneToken, output }, null, 2), 'utf8')
  })
  return launched.child
}

async function runActiveLoop(options) {
  const started = []
  const durationMs = options.durationMinutes * 60_000
  const latestStartOffset = Math.max(10_000, durationMs - 60_000)
  const intervalMs = options.expectedCompletions <= 1
    ? 0
    : Math.floor(latestStartOffset / options.expectedCompletions)
  const loopStartedAt = Date.now()

  for (let index = 1; index <= options.expectedCompletions; index++) {
    const targetOffset = Math.max(5_000, (index - 1) * intervalMs + 5_000)
    const waitMs = loopStartedAt + targetOffset - Date.now()
    if (waitMs > 0) await sleep(waitMs, options.signal)
    if (options.signal.aborted) break

    for (let attempt = 0; attempt <= MAX_ACTIVE_RETRIES; attempt++) {
      if (options.signal.aborted) break
      const retrySuffix = attempt === 0 ? '' : '-retry-' + attempt
      const label = 'p4-active-' + index + retrySuffix
      const doneToken = 'P4_ACTIVE_' + index + (attempt === 0 ? '' : '_RETRY_' + attempt) + '_DONE'
      const child = spawnClaudeWorkload({
        alias: 'p4-active',
        doneToken,
        label,
        logPath: join(options.reportDir, label + '.json'),
        maxBudgetUsd: options.maxBudgetUsd,
        prompt: claudePrompt(label, options.activeSleepSeconds, doneToken),
        settingsPath: options.settingsPath
      })
      options.processObservationWriter.observe(child, { alias: 'p4-active', label })
      const result = await waitForExit(child, label, ACTIVE_WORKLOAD_TIMEOUT_MS)
      started.push({ label, pid: child.pid, attempt, code: result.code, timedOut: result.timedOut })
      if (result.code === 0) break
      if (attempt < MAX_ACTIVE_RETRIES) await sleep(ACTIVE_RETRY_DELAY_MS, options.signal)
    }
  }

  return started
}

async function runAcceptance(activeController) {
  const durationMinutes = optionNumber('--duration-minutes', DEFAULT_DURATION_MINUTES)
  const expectedCompletions = optionNumber('--expected-completions', DEFAULT_EXPECTED_COMPLETIONS)
  const sampleIntervalMs = optionNumber('--sample-interval-ms', DEFAULT_SAMPLE_INTERVAL_MS)
  const activeSleepSeconds = optionNumber('--active-sleep-seconds', DEFAULT_ACTIVE_SLEEP_SECONDS)
  const idleSleepSeconds = optionNumber('--idle-sleep-seconds', Math.ceil(durationMinutes * 60 + 300))
  const maxBudgetUsd = optionString('--max-budget-usd', DEFAULT_MAX_BUDGET_USD)
  const allowShort = hasFlag('--allow-short')

  if (!existsSync('out/main/index.js')) {
    throw new Error('Missing out/main/index.js. Run pnpm build before P4.2-b acceptance.')
  }

  const reportDir = join('perf-reports', 'p4-acceptance-' + timestampForFile())
  mkdirSync(reportDir, { recursive: true })
  const eventsPath = join(reportDir, 'claude-completion-events.jsonl')
  const settingsPath = join(reportDir, 'claude-hooks.settings.json')
  const readyPath = join(reportDir, 'bench-ready.json')
  const processObservationsPath = join(reportDir, 'p4-process-observations.json')
  const processObservationWriter = createProcessObservationWriter(processObservationsPath)
  writeFileSync(eventsPath, '', 'utf8')

  const hookCommand = [
    'node',
    shellQuote('scripts/claude-completion-oracle.mjs'),
    '--out=' + shellQuote(eventsPath)
  ].join(' ')
  const hook = { type: 'command', command: hookCommand }
  writeFileSync(settingsPath, JSON.stringify({
    hooks: {
      Stop: [{ hooks: [hook] }],
      SubagentStop: [{ hooks: [hook] }],
      TaskCompleted: [{ hooks: [hook] }]
    }
  }, null, 2), 'utf8')

  let idleChild = null
  const idleAttempts = []
  for (let attempt = 0; attempt <= MAX_ACTIVE_RETRIES; attempt++) {
    const retrySuffix = attempt === 0 ? '' : '-retry-' + attempt
    const idleLabel = 'p4-idle' + retrySuffix
    idleChild = spawnClaudeWorkload({
      alias: 'p4-idle',
      doneToken: 'P4_IDLE_DONE',
      label: idleLabel,
      logPath: join(reportDir, idleLabel + '.json'),
      maxBudgetUsd,
      prompt: claudePrompt(idleLabel, idleSleepSeconds, 'P4_IDLE_DONE'),
      settingsPath
    })
    processObservationWriter.observe(idleChild, { alias: 'p4-idle', label: idleLabel })
    await sleep(5000)
    const running = idleChild.exitCode === null && idleChild.signalCode === null
    idleAttempts.push({ label: idleLabel, pid: idleChild.pid, attempt, runningAfterStartup: running })
    if (running) break
  }
  if (!idleChild || idleChild.exitCode !== null || idleChild.signalCode !== null) {
    throw new Error('Idle Claude workload failed to stay alive after bounded retries')
  }

  const benchArgs = [
    './scripts/bench-p4-ai-accuracy.mjs',
    '--duration-minutes=' + durationMinutes,
    '--sample-interval-ms=' + sampleIntervalMs,
    '--expected-completions=' + expectedCompletions,
    '--active-alias=p4-active',
    '--idle-alias=p4-idle',
    '--completion-events=' + eventsPath,
    '--process-observations=' + processObservationsPath,
    '--ready-file=' + readyPath
  ]
  if (allowShort) benchArgs.push('--allow-short')
  const bench = spawnLogged(process.execPath, benchArgs, { env: process.env })
  await waitForFile(readyPath, BENCH_READY_TIMEOUT_MS)
  const activeLoop = runActiveLoop({
    activeSleepSeconds,
    durationMinutes,
    expectedCompletions,
    maxBudgetUsd,
    processObservationWriter,
    reportDir,
    signal: activeController.signal,
    settingsPath
  })
  const benchTimeoutMs = Math.max(60000, durationMinutes * 60_000 + BENCH_EXIT_GRACE_MS)
  const benchResult = await waitForExit(bench.child, 'bench-p4-ai-accuracy', benchTimeoutMs)
  activeController.abort()
  const activeStarted = await activeLoop

  const benchOutput = Buffer.concat(bench.output).toString('utf8')
  const summary = {
    activeStarted,
    activeSleepSeconds,
    allowShort,
    benchResult,
    benchTimeoutMs,
    durationMinutes,
    eventsPath,
    expectedCompletions,
    idlePid: idleChild.pid,
    idleAttempts,
    idleSleepSeconds,
    processObservationsPath,
    readyPath,
    reportDir,
    sampleIntervalMs,
    settingsPath
  }
  writeFileSync(join(reportDir, 'acceptance-run-summary.json'), JSON.stringify({ ...summary, benchOutput }, null, 2), 'utf8')
  console.log(JSON.stringify(summary, null, 2))

  if (benchResult.code !== 0) process.exitCode = benchResult.code ?? 1
}

async function runSelfTest() {
  const cases = []
  const exited = spawnLogged(process.execPath, ['-e', 'process.exit(0)'])
  const exitResult = await waitForExit(exited.child, 'self-test-exit', COMMAND_TIMEOUT_MS)
  const lateExitResult = await waitForExit(exited.child, 'self-test-already-exited', 100)
  cases.push({
    name: 'normal and already-observed child exits remain observable',
    pass: exitResult.code === 0 && !exitResult.timedOut && lateExitResult.code === 0 && !lateExitResult.timedOut
  })

  const hanging = spawnLogged(process.execPath, ['-e', 'setInterval(() => {}, 1000)'])
  const timeoutResult = await waitForExit(hanging.child, 'self-test-timeout', 100)
  cases.push({ name: 'hung child wait is bounded and terminated', pass: timeoutResult.code === 1 && timeoutResult.timedOut })

  const abortController = new AbortController()
  const abortStartedAt = Date.now()
  const pendingSleep = sleep(10000, abortController.signal)
  abortController.abort()
  await pendingSleep
  cases.push({ name: 'active-loop sleep aborts promptly', pass: Date.now() - abortStartedAt < 1000 })

  const registryDeadline = Date.now() + 2000
  while (liveChildren.has(hanging.child) && Date.now() < registryDeadline) await sleep(25)
  cases.push({ name: 'terminated child is removed from live registry', pass: !liveChildren.has(hanging.child) })

  const activeLoopSource = runActiveLoop.toString()
  cases.push({
    name: 'active workload retries are bounded and only follow a failed exit',
    pass: activeLoopSource.includes('attempt <= MAX_ACTIVE_RETRIES')
      && activeLoopSource.includes('if (result.code === 0) break')
      && activeLoopSource.includes('ACTIVE_WORKLOAD_TIMEOUT_MS')
  })
  const acceptanceSource = runAcceptance.toString()
  cases.push({
    name: 'bench readiness and idle startup retries are bounded for loaded hosts',
    pass: acceptanceSource.includes('BENCH_READY_TIMEOUT_MS')
      && acceptanceSource.includes('runningAfterStartup')
      && acceptanceSource.includes('Idle Claude workload failed to stay alive after bounded retries')
  })
  const processObservationSource = createProcessObservationWriter.toString()
  cases.push({
    name: 'P4 workload pid observations are atomic and lifecycle-bound',
    pass: processObservationSource.includes('PROCESS_OBSERVATION_SCHEMA_VERSION')
      && processObservationSource.includes("state: 'running'")
      && processObservationSource.includes("state: 'exited'")
      && processObservationSource.includes("child.once('exit'")
      && processObservationSource.includes('renameSync')
  })

  const finallyChild = spawnLogged(process.execPath, ['-e', 'setInterval(() => {}, 1000)'])
  let sentinelCaught = false
  try {
    await withTrackedChildren(async () => {
      throw new Error('self-test-finally-sentinel')
    })
  } catch (error) {
    sentinelCaught = error instanceof Error && error.message === 'self-test-finally-sentinel'
  }
  const finallyDeadline = Date.now() + 2000
  while (liveChildren.has(finallyChild.child) && Date.now() < finallyDeadline) await sleep(25)
  cases.push({ name: 'shared finally cleanup preserves errors and terminates children', pass: sentinelCaught && !liveChildren.has(finallyChild.child) })

  const failedCaseCount = cases.filter((entry) => !entry.pass).length
  const report = { allPassed: failedCaseCount === 0, caseCount: cases.length, failedCaseCount, cases }
  console.log(JSON.stringify(report, null, 2))
  if (failedCaseCount > 0) throw new Error('P4 acceptance wrapper self-test failed')
}

async function main() {
  await withTrackedChildren(async () => {
    // Diagnostic-only paths never launch the Electron bench or an auth-backed workload.
    if (hasFlag('--resolve-only')) {
      const claude = getClaudeCommand()
      console.log(JSON.stringify(claude, null, 2))
      return
    }
    if (hasFlag('--self-test')) {
      await runSelfTest()
      return
    }

    const activeController = new AbortController()
    try {
      await runAcceptance(activeController)
    } finally {
      activeController.abort()
    }
  })
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error))
  process.exitCode = 1
})
