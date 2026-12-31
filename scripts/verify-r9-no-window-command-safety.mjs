import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const rootDir = resolve(__dirname, '..')
const artifactsDir = join(rootDir, 'artifacts')
const CURRENT_NO_WINDOW_COMMAND_SAFETY_FILE_NAME = '2026-06-09-r9-no-window-command-safety-operator-readiness.json'

const EXPECTED_NO_WINDOW_PROOF_SCRIPTS = [
  'verify-request-continue-policy.mjs',
  'verify-startup-no-false-complete.mjs',
  'verify-r9-real-cli-readiness.mjs',
  'verify-proof-wrapper-timeouts.mjs',
  'verify-r9-no-window-command-safety.mjs',
  'verify-r9-open-gate-action-dossier.mjs',
  'verify-r9-completion-audit.mjs',
  'verify-visible-terminal-consent.mjs',
  'verify-taskmgr-parity.mjs',
  'verify-zero-egress-readiness-proof.mjs',
  'verify-r9-owner-evidence-submissions.mjs',
  'verify-r9-owner-evidence-operator-readiness.mjs',
  'verify-r9-open-gate-contract-sync.mjs',
  'verify-r9-doc-pointer-sync.mjs'
]

const EXPECTED_VISIBLE_TERMINAL_BENCH_FILES = [
  'src/main/services/detection/RequestContinueFreshLaunch.console-bridge-bench.test.ts',
  'src/main/services/launcher/ExternalTerminalLauncher.console-bridge-bench.test.ts',
  'src/main/services/launcher/ExternalTerminalLauncher.real-cli-read-tail-bench.test.ts'
]

const FORBIDDEN_NO_WINDOW_SUITE_TOKENS = [
  { token: 'verify-request-continue-fresh-launch.mjs', reason: 'opens a visible Windows Terminal when consented' },
  { token: 'verify-zero-egress-capture.mjs', reason: 'can run pnpm dev and pktmon capture' },
  { token: 'run-p4-ai-accuracy-acceptance.mjs', reason: 'auth-backed long-running Claude oracle' },
  { token: 'bench-p4-ai-accuracy.mjs', reason: 'auth-backed live AI bench' },
  { token: 'electron-vite dev', reason: 'starts Electron development runtime' },
  { token: 'playwright test', reason: 'may start browser/UI surfaces' },
  { token: '--open-terminal-ok', reason: 'explicit visible-terminal consent flag' },
  { token: "DEVHUB_ALLOW_VISIBLE_TERMINAL_BENCH: '1'", reason: 'enables visible-terminal live benches' },
  { token: 'DEVHUB_ALLOW_VISIBLE_TERMINAL_BENCH=1', reason: 'enables visible-terminal live benches' },
  { token: 'DEVHUB_R9_AI_LIVE_EVIDENCE_BENCH=1', reason: 'enables the visible/auth-backed R9 AI live evidence collector' },
  { token: 'pnpm bench:r9-ai-live-evidence', reason: 'runs the visible/auth-backed R9 AI live evidence collector' },
  { token: 'pnpm dev', reason: 'starts the Electron/Vite development runtime' }
]

const PACKAGE_DEFAULT_FORBIDDEN_SCRIPTS = {
  dev: 'electron-vite dev',
  'test:e2e': 'playwright test',
  'bench:r9-ai-live-evidence': 'ExternalTerminalLauncher.real-cli-read-tail-bench.test.ts',
  'bench:p4.2-b:acceptance': 'run-p4-ai-accuracy-acceptance.mjs',
  'check:zero-egress-capture': 'verify-zero-egress-capture.mjs',
  'verify:request-continue-fresh-launch': 'verify-request-continue-fresh-launch.mjs'
}

function timestampForFile() {
  return new Date().toISOString().replace(/[:.]/g, '-')
}

function parseArguments(argv) {
  const reportIndex = argv.indexOf('--report')
  const reportPath = reportIndex >= 0 && argv[reportIndex + 1] && !argv[reportIndex + 1].startsWith('--')
    ? resolve(process.cwd(), argv[reportIndex + 1])
    : null
  const selfTest = argv.includes('--self-test')
  return { reportPath, selfTest }
}

function readText(relativePath) {
  const filePath = join(rootDir, relativePath)
  return existsSync(filePath) ? readFileSync(filePath, 'utf8') : null
}

function readPackageJson() {
  return JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8'))
}

function readJsonOrNull(filePath) {
  try {
    return existsSync(filePath) ? JSON.parse(readFileSync(filePath, 'utf8')) : null
  } catch {
    return null
  }
}

function canonicalNoWindowCommandSafetyReportPath(artifactRoot = artifactsDir) {
  return join(artifactRoot, 'r9-no-window-command-safety', CURRENT_NO_WINDOW_COMMAND_SAFETY_FILE_NAME)
}

function failedNoWindowCommandSafetySidecarPath(reportPath) {
  return reportPath.endsWith('.json')
    ? reportPath.replace(/\.json$/u, `.failed-${timestampForFile()}.json`)
    : `${reportPath}.failed-${timestampForFile()}.json`
}

function writeJsonReport(reportPath, report, options = {}) {
  const artifactRoot = options.artifactRoot ?? artifactsDir
  const canonicalPath = canonicalNoWindowCommandSafetyReportPath(artifactRoot)
  const existingCanonical = readJsonOrNull(canonicalPath)
  const preservedCanonical = !report.allPassed &&
    resolve(reportPath) === resolve(canonicalPath) &&
    existingCanonical?.schemaVersion === 'devhub-r9-no-window-command-safety-v1' &&
    existingCanonical?.proofKind === 'r9-no-window-command-safety' &&
    existingCanonical?.allPassed === true
  const path = preservedCanonical ? failedNoWindowCommandSafetySidecarPath(reportPath) : reportPath
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
  return {
    reportPath: path,
    canonicalPath,
    preservedCanonical
  }
}

function resolveCommandSafetyReportPath(args, reportDir) {
  return args.reportPath ?? (args.selfTest ? null : join(reportDir, `${timestampForFile()}-r9-no-window-command-safety.json`))
}

function sameObject(a, b) {
  return JSON.stringify(a) === JSON.stringify(b)
}

function assertFailedCanonicalWritePreservesPassingReport() {
  const tempRoot = mkdtempSync(join(tmpdir(), 'devhub-r9-no-window-command-safety-'))
  try {
    const artifactRoot = join(tempRoot, 'artifacts')
    const canonicalPath = canonicalNoWindowCommandSafetyReportPath(artifactRoot)
    const passingReport = {
      schemaVersion: 'devhub-r9-no-window-command-safety-v1',
      proofKind: 'r9-no-window-command-safety',
      allPassed: true,
      sentinel: 'preserve-me'
    }
    mkdirSync(dirname(canonicalPath), { recursive: true })
    writeFileSync(canonicalPath, `${JSON.stringify(passingReport, null, 2)}\n`, 'utf8')

    const failingReport = {
      schemaVersion: 'devhub-r9-no-window-command-safety-v1',
      proofKind: 'r9-no-window-command-safety',
      allPassed: false,
      violationCount: 1
    }
    const writeResult = writeJsonReport(canonicalPath, failingReport, { artifactRoot })
    if (!writeResult.preservedCanonical) throw new Error('failed command-safety report did not preserve canonical artifact')
    if (writeResult.reportPath === canonicalPath) throw new Error('failed command-safety report wrote to canonical artifact')
    if (!/\.failed-/u.test(writeResult.reportPath)) throw new Error('failed command-safety report did not use failed sidecar path')
    if (!sameObject(readJsonOrNull(canonicalPath), passingReport)) throw new Error('passing canonical command-safety report was clobbered')
    if (!sameObject(readJsonOrNull(writeResult.reportPath), failingReport)) throw new Error('failed command-safety sidecar report was not written')
  } finally {
    rmSync(tempRoot, { recursive: true, force: true })
  }
}

function quotedValues(source, key) {
  const pattern = new RegExp(`${key}\\s*:\\s*['"]([^'"]+)['"]`, 'g')
  return Array.from(source.matchAll(pattern), match => match[1])
}

function sortedDiff(expected, actual) {
  const actualSet = new Set(actual)
  return expected.filter(item => !actualSet.has(item)).sort()
}

function unexpectedValues(expected, actual) {
  const expectedSet = new Set(expected)
  return actual.filter(item => !expectedSet.has(item)).sort()
}

function lineForToken(source, token) {
  const index = source.indexOf(token)
  if (index < 0) return null
  return source.slice(0, index).split(/\r?\n/u).length
}

function forbiddenTokenViolations(source) {
  return FORBIDDEN_NO_WINDOW_SUITE_TOKENS
    .filter(item => source.includes(item.token))
    .map(item => ({
      token: item.token,
      reason: item.reason,
      line: lineForToken(source, item.token)
    }))
}

function executableSuiteSource(source) {
  const reportIndex = source.indexOf('const report = {')
  return reportIndex >= 0 ? source.slice(0, reportIndex) : source
}

function packageForbiddenScriptSummary(packageJson) {
  const scripts = packageJson.scripts ?? {}
  return Object.entries(PACKAGE_DEFAULT_FORBIDDEN_SCRIPTS).map(([name, expectedToken]) => {
    const command = scripts[name] ?? null
    return {
      name,
      expectedToken,
      command,
      present: typeof command === 'string',
      containsExpectedToken: typeof command === 'string' && command.includes(expectedToken)
    }
  })
}

function evaluate(inputs) {
  const suiteSource = inputs['scripts/verify-r9-no-window-proof-suite.mjs']
  const visibleConsentSource = inputs['scripts/verify-visible-terminal-consent.mjs']
  const freshLaunchSource = inputs['scripts/verify-request-continue-fresh-launch.mjs']
  const realCliBenchSource = inputs['src/main/services/launcher/ExternalTerminalLauncher.real-cli-read-tail-bench.test.ts']
  const packageJson = inputs.packageJson
  const benchSources = Object.fromEntries(
    EXPECTED_VISIBLE_TERMINAL_BENCH_FILES.map(file => [file, inputs[file]])
  )

  const suiteScripts = typeof suiteSource === 'string' ? quotedValues(suiteSource, 'script') : []
  const suiteMissingScripts = sortedDiff(EXPECTED_NO_WINDOW_PROOF_SCRIPTS, suiteScripts)
  const suiteUnexpectedScripts = unexpectedValues(EXPECTED_NO_WINDOW_PROOF_SCRIPTS, suiteScripts)
  const suiteExecutableSource = typeof suiteSource === 'string'
    ? executableSuiteSource(suiteSource)
    : null
  const suiteForbiddenTokenViolations = typeof suiteExecutableSource === 'string'
    ? forbiddenTokenViolations(suiteExecutableSource)
    : []

  const visibleBenchFileMatches = typeof visibleConsentSource === 'string'
    ? EXPECTED_VISIBLE_TERMINAL_BENCH_FILES.filter(file => visibleConsentSource.includes(file))
    : []
  const missingVisibleBenchFiles = sortedDiff(EXPECTED_VISIBLE_TERMINAL_BENCH_FILES, visibleBenchFileMatches)

  const benchFileChecks = Object.entries(benchSources).map(([file, source]) => ({
    file,
    exists: typeof source === 'string',
    usesSharedConsentHelper: typeof source === 'string' && source.includes('isVisibleTerminalBenchEnabled('),
    skipsWhenDisabled: typeof source === 'string' && source.includes('describe.skipIf(!ENABLED)')
  }))

  const freshGuardIndex = typeof freshLaunchSource === 'string'
    ? freshLaunchSource.indexOf("!args.openTerminalOk && process.env.DEVHUB_ALLOW_VISIBLE_TERMINAL_BENCH !== '1'")
    : -1
  const freshConsentSetIndex = typeof freshLaunchSource === 'string'
    ? freshLaunchSource.indexOf("DEVHUB_ALLOW_VISIBLE_TERMINAL_BENCH: '1'")
    : -1

  const packageForbiddenScripts = packageForbiddenScriptSummary(packageJson)
  const noWindowPackageScripts = Object.entries(packageJson.scripts ?? {})
    .filter(([name]) => name === 'verify:r9-no-window-proof-suite' || name === 'verify:visible-terminal-consent')
    .map(([name, command]) => ({ name, command }))
  const packageNoWindowViolations = noWindowPackageScripts.flatMap(script =>
    FORBIDDEN_NO_WINDOW_SUITE_TOKENS
      .filter(item => script.command.includes(item.token))
      .map(item => ({ script: script.name, token: item.token, reason: item.reason }))
  )

  const assertions = {
    noWindowSuiteSourceExists: typeof suiteSource === 'string',
    noWindowSuiteClearsVisibleTerminalConsent: typeof suiteSource === 'string' &&
      suiteSource.includes("DEVHUB_ALLOW_VISIBLE_TERMINAL_BENCH: ''"),
    noWindowSuiteUsesOnlyExpectedProofScripts: suiteMissingScripts.length === 0 && suiteUnexpectedScripts.length === 0,
    noWindowSuiteHasNoForbiddenExecutableTokens: suiteForbiddenTokenViolations.length === 0,
    visibleTerminalConsentSourceExists: typeof visibleConsentSource === 'string',
    visibleTerminalConsentCoversEveryKnownLiveBenchFile: missingVisibleBenchFiles.length === 0,
    liveBenchFilesUseSharedConsentHelper: benchFileChecks.every(item => item.exists && item.usesSharedConsentHelper && item.skipsWhenDisabled),
    r9LiveEvidenceCollectorUsesSharedConsentAndRedaction: typeof realCliBenchSource === 'string' &&
      realCliBenchSource.includes("isVisibleTerminalBenchEnabled('DEVHUB_R9_AI_LIVE_EVIDENCE_BENCH')") &&
      realCliBenchSource.includes('describe.skipIf(!LIVE_EVIDENCE_ENABLED)') &&
      realCliBenchSource.includes('redactLogText(') &&
      realCliBenchSource.includes('-r9-ai-live-evidence.log') &&
      realCliBenchSource.includes('independentClosureReviewRequired: true'),
    freshLaunchRunnerRequiresExplicitConsentBeforeSettingBenchEnv: typeof freshLaunchSource === 'string' &&
      freshGuardIndex >= 0 &&
      freshConsentSetIndex > freshGuardIndex &&
      freshLaunchSource.includes('--open-terminal-ok') &&
      freshLaunchSource.includes('process.exit(2)'),
    packageScriptsRecordDefaultForbiddenCommands: packageForbiddenScripts.every(item => item.present && item.containsExpectedToken),
    noWindowPackageScriptsDoNotInlineForbiddenCommands: packageNoWindowViolations.length === 0
  }

  const violations = [
    ...suiteMissingScripts.map(script => ({
      area: 'no-window-suite',
      reason: 'missing-required-proof-script',
      script
    })),
    ...suiteUnexpectedScripts.map(script => ({
      area: 'no-window-suite',
      reason: 'unexpected-proof-script',
      script
    })),
    ...suiteForbiddenTokenViolations.map(item => ({
      area: 'no-window-suite',
      reason: item.reason,
      token: item.token,
      line: item.line
    })),
    ...missingVisibleBenchFiles.map(file => ({
      area: 'visible-terminal-consent',
      reason: 'missing-live-bench-file-from-consent-proof',
      file
    })),
    ...benchFileChecks
      .filter(item => !(item.exists && item.usesSharedConsentHelper && item.skipsWhenDisabled))
      .map(item => ({
        area: 'live-bench-file',
        reason: 'live-bench-file-does-not-use-shared-skip-consent-helper',
        ...item
      })),
    ...packageForbiddenScripts
      .filter(item => !(item.present && item.containsExpectedToken))
      .map(item => ({
        area: 'package-scripts',
        reason: 'expected-default-forbidden-command-not-recorded',
        ...item
      })),
    ...packageNoWindowViolations.map(item => ({
      area: 'package-scripts',
      ...item
    }))
  ]

  if (!assertions.freshLaunchRunnerRequiresExplicitConsentBeforeSettingBenchEnv) {
    violations.push({
      area: 'request-continue-fresh-launch',
      reason: 'fresh-launch-runner-must-refuse-before-setting-visible-terminal-env'
    })
  }
  if (!assertions.r9LiveEvidenceCollectorUsesSharedConsentAndRedaction) {
    violations.push({
      area: 'r9-ai-live-evidence-collector',
      reason: 'collector-must-use-shared-consent-redaction-log-artifact-and-independent-review-boundary'
    })
  }

  return {
    allPassed: Object.values(assertions).every(Boolean),
    assertions,
    violationCount: violations.length,
    violations,
    suite: {
      expectedProofScripts: EXPECTED_NO_WINDOW_PROOF_SCRIPTS,
      actualProofScripts: suiteScripts,
      missingProofScripts: suiteMissingScripts,
      unexpectedProofScripts: suiteUnexpectedScripts,
      forbiddenTokenViolations: suiteForbiddenTokenViolations
    },
    visibleTerminalConsent: {
      expectedBenchFiles: EXPECTED_VISIBLE_TERMINAL_BENCH_FILES,
      matchedBenchFiles: visibleBenchFileMatches,
      missingBenchFiles: missingVisibleBenchFiles,
      benchFileChecks
    },
    packageScripts: {
      defaultForbiddenScripts: packageForbiddenScripts,
      noWindowScripts: noWindowPackageScripts,
      noWindowViolations: packageNoWindowViolations
    }
  }
}

function loadInputs() {
  const files = [
    'scripts/verify-r9-no-window-proof-suite.mjs',
    'scripts/verify-visible-terminal-consent.mjs',
    'scripts/verify-request-continue-fresh-launch.mjs',
    ...EXPECTED_VISIBLE_TERMINAL_BENCH_FILES
  ]
  return {
    ...Object.fromEntries(files.map(file => [file, readText(file)])),
    packageJson: readPackageJson()
  }
}

function cloneInputs(inputs) {
  return {
    ...inputs,
    packageJson: JSON.parse(JSON.stringify(inputs.packageJson))
  }
}

function runSelfTests(baseInputs) {
  const cases = []

  function testCase(name, mutate, expectedFailedAssertions, extraCheck = null) {
    const inputs = cloneInputs(baseInputs)
    mutate(inputs)
    const result = evaluate(inputs)
    const failedAssertions = Object.entries(result.assertions)
      .filter(([, passed]) => passed !== true)
      .map(([key]) => key)
      .sort()
    let extraFailure = null
    try {
      if (extraCheck) extraCheck(result, inputs)
    } catch (error) {
      extraFailure = error instanceof Error ? error.message : String(error)
    }
    cases.push({
      name,
      passed: JSON.stringify(failedAssertions) === JSON.stringify([...expectedFailedAssertions].sort()) && extraFailure === null,
      expectedFailedAssertions: [...expectedFailedAssertions].sort(),
      actualFailedAssertions: failedAssertions,
      ...(extraFailure ? { extraFailure } : {})
    })
  }

  testCase('base inputs pass', () => {}, [], () => {
    assertFailedCanonicalWritePreservesPassingReport()
  })
  testCase('self-test mode without explicit report writes no timestamp artifact', () => {}, [], () => {
    const selfTestArgs = parseArguments(['--self-test'])
    const tempReportDir = join(tmpdir(), 'devhub-r9-no-window-command-safety-self-test-contract')
    const implicitSelfTestPath = resolveCommandSafetyReportPath(selfTestArgs, tempReportDir)
    if (implicitSelfTestPath !== null) {
      throw new Error(`self-test mode should not resolve an implicit report path, got ${implicitSelfTestPath}`)
    }

    const explicitSelfTestArgs = parseArguments(['--self-test', '--report', 'artifacts/r9-no-window-command-safety/explicit.json'])
    const explicitSelfTestPath = resolveCommandSafetyReportPath(explicitSelfTestArgs, tempReportDir)
    if (explicitSelfTestPath === null) {
      throw new Error('self-test mode with explicit --report should keep the explicit report path available')
    }
  })
  testCase('no-window suite cannot include visible terminal fresh launch runner', inputs => {
    inputs['scripts/verify-r9-no-window-proof-suite.mjs'] = inputs['scripts/verify-r9-no-window-proof-suite.mjs']
      .replace("script: 'verify-r9-no-window-command-safety.mjs'", "script: 'verify-request-continue-fresh-launch.mjs'")
  }, ['noWindowSuiteUsesOnlyExpectedProofScripts', 'noWindowSuiteHasNoForbiddenExecutableTokens'])
  testCase('no-window suite must clear common visible terminal consent env', inputs => {
    inputs['scripts/verify-r9-no-window-proof-suite.mjs'] = inputs['scripts/verify-r9-no-window-proof-suite.mjs']
      .replace("DEVHUB_ALLOW_VISIBLE_TERMINAL_BENCH: ''", "DEVHUB_ALLOW_VISIBLE_TERMINAL_BENCH: '1'")
  }, ['noWindowSuiteClearsVisibleTerminalConsent', 'noWindowSuiteHasNoForbiddenExecutableTokens'])
  testCase('visible terminal consent proof must list every live bench file', inputs => {
    inputs['scripts/verify-visible-terminal-consent.mjs'] = inputs['scripts/verify-visible-terminal-consent.mjs']
      .replace("'src/main/services/launcher/ExternalTerminalLauncher.real-cli-read-tail-bench.test.ts'", "'src/main/services/launcher/ExternalTerminalLauncher.console-bridge-bench.test.ts'")
  }, ['visibleTerminalConsentCoversEveryKnownLiveBenchFile'])
  testCase('fresh-launch runner must refuse before setting visible-terminal env', inputs => {
    inputs['scripts/verify-request-continue-fresh-launch.mjs'] = inputs['scripts/verify-request-continue-fresh-launch.mjs']
      .replace("!args.openTerminalOk && process.env.DEVHUB_ALLOW_VISIBLE_TERMINAL_BENCH !== '1'", 'false')
  }, ['freshLaunchRunnerRequiresExplicitConsentBeforeSettingBenchEnv'])

  return {
    caseCount: cases.length,
    failedCaseCount: cases.filter(item => !item.passed).length,
    cases
  }
}

const args = parseArguments(process.argv.slice(2))
const reportDir = join(rootDir, 'artifacts', 'r9-no-window-command-safety')
mkdirSync(reportDir, { recursive: true })
const reportPath = resolveCommandSafetyReportPath(args, reportDir)
const inputs = loadInputs()
const evaluated = evaluate(inputs)
const selfTest = runSelfTests(inputs)
const report = {
  schemaVersion: 'devhub-r9-no-window-command-safety-v1',
  generatedAt: new Date().toISOString(),
  hostPlatform: process.platform,
  proofKind: 'r9-no-window-command-safety',
  allPassed: evaluated.allPassed && selfTest.failedCaseCount === 0,
  checkedFiles: [
    'scripts/verify-r9-no-window-proof-suite.mjs',
    'scripts/verify-visible-terminal-consent.mjs',
    'scripts/verify-request-continue-fresh-launch.mjs',
    'package.json',
    ...EXPECTED_VISIBLE_TERMINAL_BENCH_FILES
  ],
  checkedFileCount: 4 + EXPECTED_VISIBLE_TERMINAL_BENCH_FILES.length,
  violationCount: evaluated.violationCount,
  assertions: evaluated.assertions,
  violations: evaluated.violations,
  suite: evaluated.suite,
  visibleTerminalConsent: evaluated.visibleTerminalConsent,
  packageScripts: evaluated.packageScripts,
  selfTest,
  limitations: [
    'This proof is static and intentionally does not start Electron, pnpm dev, Playwright, Windows Terminal, pktmon, or auth-backed CLI tasks.',
    'It prevents the canonical no-window proof suite and no-window package scripts from drifting into visible-terminal or live/admin command paths.',
    'It complements, but does not replace, opt-in physical ConsoleBridge proofs and owner evidence for the remaining external gates.'
  ]
}

const writeResult = reportPath
  ? writeJsonReport(reportPath, report)
  : {
      reportPath: null,
      canonicalPath: canonicalNoWindowCommandSafetyReportPath(),
      preservedCanonical: false
    }

if (!report.allPassed) {
  const preservationNote = writeResult.preservedCanonical
    ? ' (preserved existing passing canonical report; wrote failed sidecar)'
    : ''
  const failurePath = writeResult.reportPath ?? 'no report written'
  console.error(`[DevHub][R9NoWindowCommandSafety] Proof failed: ${failurePath}${preservationNote}`)
  for (const violation of report.violations) {
    console.error(`- ${violation.area}: ${violation.reason}`)
  }
  if (selfTest.failedCaseCount > 0) {
    console.error(`[DevHub][R9NoWindowCommandSafety] Self-test failures: ${selfTest.failedCaseCount}`)
  }
  process.exit(1)
}

if (args.selfTest) {
  console.log('R9 no-window command safety self-test passed.')
} else {
  console.log(`[DevHub][R9NoWindowCommandSafety] Proof complete: ${relative(rootDir, writeResult.reportPath).replace(/\\/g, '/')}`)
}
