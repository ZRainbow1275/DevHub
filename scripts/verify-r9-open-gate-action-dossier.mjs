import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const rootDir = resolve(__dirname, '..')
const artifactsDir = join(rootDir, 'artifacts')
const CURRENT_READINESS_REFRESH_PATH = 'artifacts/r9-open-gates-readiness/2026-06-09-r9-open-gates-readiness-open-gate-contract-sync-refresh.json'
const CURRENT_ACTION_DOSSIER_FINAL_FILE_NAME = '2026-06-09-r9-open-gate-action-dossier-open-gate-contract-sync-final.json'
const CURRENT_SOURCE_LEDGER_SELECTION_STRATEGY = 'current-open-gate-contract-sync-refresh-json'
const FALLBACK_SOURCE_LEDGER_SELECTION_STRATEGY = 'latest-strict-json'
const SCHEMA_VERSION = 'devhub-r9-open-gate-action-dossier-v1'
const PROOF_KIND = 'r9-open-gate-action-dossier'
const R9_AI_LIVE_EVIDENCE_COMMAND = 'DEVHUB_ALLOW_VISIBLE_TERMINAL_BENCH=1 DEVHUB_R9_AI_LIVE_EVIDENCE_BENCH=1 pnpm bench:r9-ai-live-evidence'

const ACTION_PROFILES = {
  ASSERT_NO_TELEMETRY: {
    ownerActionId: 'R9-ACTION-ADMIN-ZERO-EGRESS-CAPTURE',
    requiredCondition: 'Administrator Windows shell with pktmon, netsh, tracerpt, auditpol, and Security-log access plus explicit approval to run pnpm dev for a 60-second authoritative Security/WFP EventData-attributed non-loopback capture with positive and negative controls and verified audit-policy restoration.',
    nextEvidenceCommand: 'pnpm check:zero-egress-capture',
    safePreflightCommand: 'node ./scripts/verify-zero-egress-capture.mjs --preflight --report <path>',
    requiresAdministrator: true,
    requiresVisibleTerminal: false,
    requiresPnpmDev: true,
    requiresAuthBackedCli: false,
    requiresManualRecording: false,
    requiresMultiHostMatrix: false,
    defaultForbiddenCommands: ['pnpm dev', 'pnpm check:zero-egress-capture'],
    currentBoundary: 'Existing readiness/preflight artifacts are blocker evidence only and must not be treated as zero-egress pass evidence.'
  },
  'bench:p4.2-b:acceptance': {
    ownerActionId: 'R9-ACTION-CLAUDE-COMPLETION-THEN-30MIN-ORACLE',
    requiredCondition: 'Direct auth-backed Claude CLI completion smoke returns the expected token before the full 30-minute oracle is rerun.',
    nextEvidenceCommand: 'pnpm verify:claude-completion-readiness -- --timeout-ms 60000 --max-budget-usd 0.10',
    safePreflightCommand: 'pnpm verify:claude-completion-readiness -- --preflight-only',
    requiresAdministrator: false,
    requiresVisibleTerminal: false,
    requiresPnpmDev: false,
    requiresAuthBackedCli: true,
    requiresManualRecording: false,
    requiresMultiHostMatrix: false,
    defaultForbiddenCommands: ['pnpm bench:p4.2-b:acceptance'],
    currentBoundary: 'Current diagnostic evidence proves CLI options are supported but auth-backed print-mode completion times out without output.'
  },
  ASSERT_NO_STARTUP_FALSE_COMPLETE: {
    ownerActionId: 'R9-ACTION-AI-CLI-120S-LIVE-MATRIX',
    requiredCondition: 'Explicit approval for live AI terminal observation and real/auth-backed CLI sessions for claude, gemini, codex, and antigravity.',
    nextEvidenceCommand: R9_AI_LIVE_EVIDENCE_COMMAND,
    safePreflightCommand: 'pnpm verify:r9-real-cli-readiness',
    requiresAdministrator: false,
    requiresVisibleTerminal: true,
    requiresPnpmDev: false,
    requiresAuthBackedCli: true,
    requiresManualRecording: false,
    requiresMultiHostMatrix: false,
    defaultForbiddenCommands: [R9_AI_LIVE_EVIDENCE_COMMAND, 'pnpm verify:request-continue-fresh-launch -- --open-terminal-ok'],
    currentBoundary: 'The exact opt-in collector is available, but no accepted 120-second live matrix submission or independent closure review exists.'
  },
  ASSERT_CONTENT_PROGRESS: {
    ownerActionId: 'R9-ACTION-AUTH-BACKED-30S-CONTENT-PROGRESS',
    requiredCondition: 'A real authenticated AI task emits terminal output that production content parsing records within 30 seconds.',
    nextEvidenceCommand: R9_AI_LIVE_EVIDENCE_COMMAND,
    safePreflightCommand: 'pnpm verify:r9-real-cli-readiness',
    requiresAdministrator: false,
    requiresVisibleTerminal: true,
    requiresPnpmDev: false,
    requiresAuthBackedCli: true,
    requiresManualRecording: false,
    requiresMultiHostMatrix: false,
    defaultForbiddenCommands: [R9_AI_LIVE_EVIDENCE_COMMAND],
    currentBoundary: 'The exact opt-in collector is available, but no accepted auth-backed content-progress submission or independent closure review exists.'
  },
  TASKMGR_SIDE_BY_SIDE_MANUAL_RECORDING: {
    ownerActionId: 'R9-ACTION-TASKMGR-SIDE-BY-SIDE-RECORDING',
    requiredCondition: 'Human-visible Windows Task Manager side-by-side recording or equivalent signed visual evidence.',
    nextEvidenceCommand: 'Manual recording plus documented observed counts/fields/tolerances.',
    safePreflightCommand: 'pnpm verify:taskmgr-parity',
    requiresAdministrator: false,
    requiresVisibleTerminal: false,
    requiresPnpmDev: false,
    requiresAuthBackedCli: false,
    requiresManualRecording: true,
    requiresMultiHostMatrix: false,
    defaultForbiddenCommands: [],
    currentBoundary: 'No-window Task Manager parity is present but does not replace side-by-side human visual sign-off.'
  },
  WINDOWS_TERMINAL_CONPTY_CROSS_VERSION: {
    ownerActionId: 'R9-ACTION-WT-CONPTY-CROSS-VERSION-MATRIX',
    requiredCondition: 'Opt-in visible-terminal ConsoleBridge compatibility proofs on the supported Windows Terminal/ConPTY version matrix.',
    nextEvidenceCommand: 'DEVHUB_ALLOW_VISIBLE_TERMINAL_BENCH=1 DEVHUB_WT_CONSOLE_BRIDGE_BENCH=1 pnpm exec vitest run src/main/services/launcher/ExternalTerminalLauncher.console-bridge-bench.test.ts --pool=forks --maxWorkers=1',
    safePreflightCommand: 'pnpm verify:visible-terminal-consent',
    requiresAdministrator: false,
    requiresVisibleTerminal: true,
    requiresPnpmDev: false,
    requiresAuthBackedCli: false,
    requiresManualRecording: false,
    requiresMultiHostMatrix: true,
    defaultForbiddenCommands: ['DEVHUB_ALLOW_VISIBLE_TERMINAL_BENCH=1 ...'],
    currentBoundary: 'Single-host proof and consent guard do not prove cross-version compatibility.'
  },
  PDH_NATURALLY_AFFECTED_HOST_PROOF: {
    ownerActionId: 'R9-ACTION-PDH-NATURALLY-AFFECTED-HOST',
    requiredCondition: 'A real host where systeminformation.currentLoad fails naturally while PDH fallback supplies bounded CPU data.',
    nextEvidenceCommand: 'DEVHUB_PDH_NATURAL_HOST_PROBE=1 pnpm exec vitest run src/main/services/monitor/SystemMetricsCollector.pdh-fallback-bench.test.ts --pool=forks --maxWorkers=1',
    safePreflightCommand: 'DEVHUB_PDH_CPU_FALLBACK_BENCH=1 pnpm exec vitest run src/main/services/monitor/SystemMetricsCollector.pdh-fallback-bench.test.ts --pool=forks --maxWorkers=1',
    requiresAdministrator: false,
    requiresVisibleTerminal: false,
    requiresPnpmDev: false,
    requiresAuthBackedCli: false,
    requiresManualRecording: false,
    requiresMultiHostMatrix: true,
    defaultForbiddenCommands: [],
    currentBoundary: 'Forced fallback proof is useful but does not prove a naturally affected-host failure path.'
  }
}
const REQUIRED_OPEN_GATE_IDS = Object.keys(ACTION_PROFILES)
const REQUIRED_OWNER_ACTION_IDS = REQUIRED_OPEN_GATE_IDS.map(id => ACTION_PROFILES[id].ownerActionId)
const CANONICAL_ACTION_DEFAULT_FORBIDDEN_COMMANDS = Object.freeze(Object.fromEntries(
  Object.entries(ACTION_PROFILES).map(([id, profile]) => [id, Object.freeze([...profile.defaultForbiddenCommands])])
))
const CANONICAL_ACTION_SAFE_PREFLIGHT_COMMANDS = Object.freeze(Object.fromEntries(
  Object.entries(ACTION_PROFILES).map(([id, profile]) => [id, profile.safePreflightCommand])
))
const MIN_READINESS_SELF_TEST_CASE_COUNT = 93
const OPERATOR_READINESS_SELF_TEST_CASE_COUNT = 32
const OPERATOR_SUBMISSION_PACKET_TEMPLATE_BINDING_COUNT = 8
const OPERATOR_TEMPLATE_BOUND_ROW_COUNT = 7
const OPERATOR_SUBMISSION_PACKET_FILE_COUNT = 8
const OPERATOR_REQUIRED_SEMANTIC_RULE_COUNT = 42
const REQUIRED_ACTION_FLAGS = Object.fromEntries(
  Object.entries(ACTION_PROFILES).map(([id, profile]) => [
    id,
    {
      requiresAdministrator: profile.requiresAdministrator,
      requiresVisibleTerminal: profile.requiresVisibleTerminal,
      requiresPnpmDev: profile.requiresPnpmDev,
      requiresAuthBackedCli: profile.requiresAuthBackedCli,
      requiresManualRecording: profile.requiresManualRecording,
      requiresMultiHostMatrix: profile.requiresMultiHostMatrix
    }
  ])
)

function parseArguments(argv) {
  const reportIndex = argv.indexOf('--report')
  const reportPath = reportIndex >= 0 && argv[reportIndex + 1] && !argv[reportIndex + 1].startsWith('--')
    ? resolve(process.cwd(), argv[reportIndex + 1])
    : null
  const selfTest = argv.includes('--self-test')
  return { reportPath, selfTest }
}

function timestampForFile() {
  return new Date().toISOString().replace(/[:.]/g, '-')
}

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, 'utf8'))
}

function readJsonOrNull(filePath) {
  try {
    return existsSync(filePath) ? readJson(filePath) : null
  } catch {
    return null
  }
}

function findLatestOpenGatesLedger(artifactRoot = artifactsDir, expectedSourceLedgerPath = null) {
  const dir = join(artifactRoot, 'r9-open-gates-readiness')
  const expectedFileName = expectedSourceLedgerPath === null ? null : expectedSourceLedgerPath.split('/').at(-1)
  const selectionStrategy = sourceLedgerSelectionStrategy(expectedSourceLedgerPath)
  const entries = readdirSync(dir, { withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.json'))
    .filter(entry => expectedFileName === null || entry.name === expectedFileName)
    .map(entry => {
      const path = join(dir, entry.name)
      const json = readJson(path)
      return { path, name: entry.name, json }
    })
    .sort((left, right) => String(left.json.generatedAt ?? '').localeCompare(String(right.json.generatedAt ?? '')))
  const latest = entries.at(-1)
  if (!latest) {
    throw new Error(expectedFileName === null
      ? 'No r9-open-gates-readiness artifact found'
      : `No canonical r9-open-gates-readiness artifact found: ${expectedSourceLedgerPath}`)
  }
  const strictPredicatePassed = latest.json?.schemaVersion === 'devhub-r9-open-gates-readiness-v1' &&
    latest.json?.allPassed === true &&
    readinessLedgerSelfTestPassed(latest.json) &&
    readinessLedgerHasPlannedFileIdentityOwnerEvidence(latest.json) &&
    readinessLedgerHasOperatorReadinessTemplateBindings(latest.json) &&
    readinessLedgerHasOperatorReadinessSemanticRules(latest.json) &&
    readinessLedgerHasOperatorReadinessForbiddenCommandQuarantine(latest.json) &&
    readinessLedgerHasOperatorReadinessSafeSubmissionFileIdentities(latest.json) &&
    readinessLedgerHasOperatorReadinessClosureReviewDecision(latest.json) &&
    readinessLedgerHasOwnerEvidenceClosureContract(latest.json) &&
    readinessLedgerHasDocPointerOperatorExecutionPackMirrors(latest.json) &&
    readinessLedgerCompletionGuardMirrorsOwnerEvidenceSummary(latest.json) &&
    Array.isArray(latest.json?.completionGuard?.openGateIds)
  const predicatePassed = strictPredicatePassed || (
    sourceLedgerBootstrapAllowed(expectedSourceLedgerPath) &&
    readinessLedgerBootstrapCompatible(latest.json)
  )
  if (!predicatePassed) {
    throw new Error(`Latest r9-open-gates-readiness artifact failed strict selection: ${latest.name}`)
  }
  return { ...latest, selectionStrategy }
}

function sourceLedgerSelectionStrategy(expectedSourceLedgerPath) {
  return expectedSourceLedgerPath === null
    ? FALLBACK_SOURCE_LEDGER_SELECTION_STRATEGY
    : CURRENT_SOURCE_LEDGER_SELECTION_STRATEGY
}

function sourceLedgerBootstrapAllowed(expectedSourceLedgerPath) {
  return process.env.DEVHUB_R9_FINAL_READINESS_REFRESH_IN_PROGRESS === '1' &&
    expectedSourceLedgerPath === CURRENT_READINESS_REFRESH_PATH
}

function readinessLedgerBootstrapCompatible(json) {
  return json?.schemaVersion === 'devhub-r9-open-gates-readiness-v1' &&
    json?.allPassed === true &&
    readinessLedgerSelfTestPassed(json) &&
    readinessLedgerHasPlannedFileIdentityOwnerEvidence(json) &&
    readinessLedgerHasOwnerEvidenceClosureContract(json) &&
    readinessLedgerCompletionGuardMirrorsOwnerEvidenceSummary(json) &&
    json?.assertions?.ownerEvidenceOperatorReadinessPassed === true &&
    json?.assertions?.ownerEvidenceOperatorReadinessRequiresIndependentClosureReviewDecision === true &&
    json?.evidence?.r9OwnerEvidenceOperatorReadiness?.allPassed === true &&
    json?.evidence?.r9OwnerEvidenceOperatorReadiness?.predicatePassed === true &&
    Array.isArray(json?.completionGuard?.openGateIds)
}

function relativeArtifactPath(filePath, artifactRoot = artifactsDir) {
  const relativeToArtifactRoot = relative(resolve(artifactRoot), resolve(filePath)).replace(/\\/g, '/')
  if (
    relativeToArtifactRoot.length > 0 &&
    relativeToArtifactRoot !== '..' &&
    !relativeToArtifactRoot.startsWith('../') &&
    !relativeToArtifactRoot.startsWith('..\\')
  ) {
    return `artifacts/${relativeToArtifactRoot}`
  }
  return relative(rootDir, filePath).replace(/\\/g, '/')
}

function canonicalPathMatches(actualPath, expectedPath) {
  return expectedPath === null || actualPath === expectedPath
}

function readinessLedgerSelfTestPassed(json) {
  return json?.selfTest?.caseCount >= MIN_READINESS_SELF_TEST_CASE_COUNT &&
    json?.selfTest?.failedCaseCount === 0
}

function readinessLedgerHasOwnerEvidenceCoverage(json) {
  const keyFields = json?.evidence?.r9OwnerEvidenceSubmissions?.keyFields
  const allSubmitted = keyFields?.allRequiredKindsSubmittedOwnerActionIds
  const missing = keyFields?.missingRequiredEvidenceOwnerActionIds
  return json?.assertions?.ownerEvidenceSubmissionsCoverageAware === true &&
    json?.assertions?.ownerEvidenceSubmissionsNotMisclassifiedAsGateClosure === true &&
    keyFields?.coverageRowCount === REQUIRED_OWNER_ACTION_IDS.length &&
    Array.isArray(allSubmitted) &&
    Array.isArray(missing) &&
    sameStringSet([...allSubmitted, ...missing], REQUIRED_OWNER_ACTION_IDS) &&
    Array.isArray(keyFields?.coverageStatuses) &&
    keyFields.coverageStatuses.length === REQUIRED_OWNER_ACTION_IDS.length &&
    keyFields.coverageStatuses.every(row =>
      REQUIRED_OWNER_ACTION_IDS.includes(row?.ownerActionId) &&
      REQUIRED_OPEN_GATE_IDS.includes(row?.gateId) &&
      row?.productGateClosed === false &&
      ['all-required-kinds-submitted', 'missing-required-kinds'].includes(row?.status)
    )
}

function readinessLedgerHasSemanticOwnerEvidence(json) {
  return readinessLedgerHasOwnerEvidenceCoverage(json) &&
    json?.assertions?.ownerEvidenceSubmissionsBoundaryPassed === true &&
    json?.assertions?.ownerEvidenceSubmissionsCoverageAware === true &&
    json?.assertions?.ownerEvidenceSubmissionsNotMisclassifiedAsGateClosure === true &&
    json?.evidence?.r9OwnerEvidenceSubmissions?.keyFields?.assertions?.acceptedSubmissionsHaveSemanticRawEvidence === true &&
    json?.evidence?.r9OwnerEvidenceSubmissions?.keyFields?.assertions?.acceptedSubmissionsHaveNoTemplatePlaceholders === true &&
    json?.evidence?.r9OwnerEvidenceSubmissions?.keyFields?.assertions?.templateFilesCarrySemanticReviewGuidance === true
}

function readinessLedgerHasTimestampOrderedOwnerEvidence(json) {
  return readinessLedgerHasSemanticOwnerEvidence(json) &&
    json?.evidence?.r9OwnerEvidenceSubmissions?.keyFields?.assertions?.acceptedSubmissionsHaveTimestampOrderedEvidence === true
}

function readinessLedgerHasCurrentRevisionOwnerEvidence(json) {
  return readinessLedgerHasTimestampOrderedOwnerEvidence(json) &&
    json?.evidence?.r9OwnerEvidenceSubmissions?.keyFields?.assertions?.acceptedSubmissionsMatchCurrentRevision === true
}

function readinessLedgerHasPlannedFileIdentityOwnerEvidence(json) {
  const keyFields = json?.evidence?.r9OwnerEvidenceSubmissions?.keyFields
  const summary = keyFields?.submissionSummary
  return readinessLedgerHasCurrentRevisionOwnerEvidence(json) &&
    keyFields?.assertions?.submissionsUsePlannedFileIdentities === true &&
    keyFields?.assertions?.acceptedSubmissionsMatchPlannedFileIdentities === true &&
    Number.isInteger(summary?.plannedFileIdentityMatchedSubmissionCount) &&
    Number.isInteger(summary?.schemaAcceptedSubmissionsWithPlannedFileIdentities) &&
    Number.isInteger(summary?.acceptedSubmissionsWithPlannedFileIdentities) &&
    summary.plannedFileIdentityMatchedSubmissionCount === summary.discoveredSubmissionCount &&
    summary.schemaAcceptedSubmissionsWithPlannedFileIdentities === summary.schemaAcceptedSubmissionCount &&
    summary.acceptedSubmissionsWithPlannedFileIdentities === summary.acceptedSubmissionCount
}

function readinessLedgerHasOperatorReadinessTemplateBindings(json) {
  const operator = json?.evidence?.r9OwnerEvidenceOperatorReadiness
  const keyFields = operator?.keyFields
  const summary = keyFields?.summary
  return json?.assertions?.ownerEvidenceOperatorReadinessPassed === true &&
    operator?.allPassed === true &&
    operator?.predicatePassed === true &&
    keyFields?.assertions?.executionPackBindsSubmissionPacketsToTemplateFiles === true &&
    keyFields?.assertions?.executionPackBindsActionDossierContext === true &&
    keyFields?.assertions?.executionPackIncludesSubmissionPacketPlan === true &&
    keyFields?.assertions?.executionPackIncludesSubmissionReviewChecklist === true &&
    keyFields?.assertions?.currentIncomingEvidenceIsNotTemplatePackProof === true &&
    summary?.submissionPacketTemplateBindingCount === OPERATOR_SUBMISSION_PACKET_TEMPLATE_BINDING_COUNT &&
    summary?.executionPackRowsWithTemplateBoundSubmissionPackets === OPERATOR_TEMPLATE_BOUND_ROW_COUNT &&
    summary?.executionPackRowsWithActionDossierContext === OPERATOR_TEMPLATE_BOUND_ROW_COUNT &&
    summary?.submissionPacketsWithActionDossierContext === OPERATOR_TEMPLATE_BOUND_ROW_COUNT &&
    keyFields?.selfTestCaseCount >= OPERATOR_READINESS_SELF_TEST_CASE_COUNT &&
    keyFields?.selfTestFailedCaseCount === 0
}

function readinessLedgerHasOperatorReadinessSemanticRules(json) {
  const operator = json?.evidence?.r9OwnerEvidenceOperatorReadiness
  const keyFields = operator?.keyFields
  const summary = keyFields?.summary
  return json?.assertions?.ownerEvidenceOperatorReadinessPassed === true &&
    operator?.allPassed === true &&
    operator?.predicatePassed === true &&
    keyFields?.assertions?.executionPackIncludesRawEvidenceSemanticReviewRules === true &&
    summary?.requiredRawEvidenceSemanticRuleCount === OPERATOR_REQUIRED_SEMANTIC_RULE_COUNT &&
    summary?.executionPackRowsWithSemanticReviewRules === OPERATOR_TEMPLATE_BOUND_ROW_COUNT &&
    summary?.submissionPacketsWithSemanticReviewRules === OPERATOR_TEMPLATE_BOUND_ROW_COUNT &&
    keyFields?.selfTestCaseCount >= OPERATOR_READINESS_SELF_TEST_CASE_COUNT &&
    keyFields?.selfTestFailedCaseCount === 0
}

function readinessLedgerHasOperatorReadinessForbiddenCommandQuarantine(json) {
  const operator = json?.evidence?.r9OwnerEvidenceOperatorReadiness
  const keyFields = operator?.keyFields
  const summary = keyFields?.summary
  return json?.assertions?.ownerEvidenceOperatorReadinessPassed === true &&
    operator?.allPassed === true &&
    operator?.predicatePassed === true &&
    keyFields?.assertions?.executionPackQuarantinesDefaultForbiddenCommands === true &&
    keyFields?.assertions?.actionDossierRequiresActionSafePreflightCommandIdentities === true &&
    keyFields?.assertions?.actionDossierRequiresActionForbiddenCommandIdentities === true &&
    keyFields?.assertions?.operatorPlanSafePreflightCommandIdentitiesCurrent === true &&
    keyFields?.assertions?.operatorPlanDefaultForbiddenCommandIdentitiesCurrent === true &&
    keyFields?.assertions?.executionPackUsesCurrentSafePreflightCommandIdentities === true &&
    summary?.executionPackRowsWithForbiddenCommandQuarantine === OPERATOR_TEMPLATE_BOUND_ROW_COUNT &&
    summary?.submissionPacketsWithForbiddenCommandQuarantine === OPERATOR_TEMPLATE_BOUND_ROW_COUNT &&
    summary?.operatorPlanRowsWithCurrentSafePreflightCommandIdentities === OPERATOR_TEMPLATE_BOUND_ROW_COUNT &&
    summary?.executionPackRowsWithCurrentSafePreflightCommandIdentities === OPERATOR_TEMPLATE_BOUND_ROW_COUNT &&
    summary?.submissionPacketsWithCurrentSafePreflightCommandIdentities === OPERATOR_TEMPLATE_BOUND_ROW_COUNT &&
    summary?.operatorPlanRowsWithCurrentDefaultForbiddenCommandIdentities === OPERATOR_TEMPLATE_BOUND_ROW_COUNT &&
    summary?.executionPackRowsWithCurrentDefaultForbiddenCommandIdentities === OPERATOR_TEMPLATE_BOUND_ROW_COUNT &&
    summary?.submissionPacketsWithCurrentDefaultForbiddenCommandIdentities === OPERATOR_TEMPLATE_BOUND_ROW_COUNT &&
    keyFields?.selfTestCaseCount >= OPERATOR_READINESS_SELF_TEST_CASE_COUNT &&
    keyFields?.selfTestFailedCaseCount === 0
}

function readinessLedgerHasOperatorReadinessSafeSubmissionFileIdentities(json) {
  const operator = json?.evidence?.r9OwnerEvidenceOperatorReadiness
  const keyFields = operator?.keyFields
  const summary = keyFields?.summary
  return json?.assertions?.ownerEvidenceOperatorReadinessPassed === true &&
    operator?.allPassed === true &&
    operator?.predicatePassed === true &&
    keyFields?.assertions?.executionPackUsesSafeSubmissionFileIdentities === true &&
    summary?.submissionPacketUniqueFileNameCount === OPERATOR_SUBMISSION_PACKET_FILE_COUNT * 2 &&
    summary?.executionPackRowsWithSafeSubmissionFileIdentities === OPERATOR_TEMPLATE_BOUND_ROW_COUNT &&
    summary?.submissionPacketsWithSafeFileIdentities === OPERATOR_TEMPLATE_BOUND_ROW_COUNT &&
    keyFields?.selfTestCaseCount >= OPERATOR_READINESS_SELF_TEST_CASE_COUNT &&
    keyFields?.selfTestFailedCaseCount === 0
}

function readinessLedgerHasOperatorReadinessClosureReviewDecision(json) {
  const operator = json?.evidence?.r9OwnerEvidenceOperatorReadiness
  const keyFields = operator?.keyFields
  const summary = keyFields?.summary
  return json?.assertions?.ownerEvidenceOperatorReadinessPassed === true &&
    json?.assertions?.ownerEvidenceOperatorReadinessRequiresIndependentClosureReviewDecision === true &&
    operator?.allPassed === true &&
    operator?.predicatePassed === true &&
    keyFields?.assertions?.executionPackRequiresIndependentClosureReviewDecision === true &&
    keyFields?.assertions?.executionPackUsesSafeClosureReviewDecisionFileIdentities === true &&
    summary?.executionPackRowsWithClosureReviewDecisionBoundary === OPERATOR_TEMPLATE_BOUND_ROW_COUNT &&
    summary?.submissionPacketsWithClosureReviewDecisionBoundary === OPERATOR_TEMPLATE_BOUND_ROW_COUNT &&
    summary?.closureReviewDecisionFileCount === OPERATOR_TEMPLATE_BOUND_ROW_COUNT &&
    summary?.closureReviewDecisionUniqueFileNameCount === OPERATOR_TEMPLATE_BOUND_ROW_COUNT &&
    summary?.executionPackRowsWithSafeClosureReviewDecisionFileIdentity === OPERATOR_TEMPLATE_BOUND_ROW_COUNT &&
    summary?.submissionPacketsWithSafeClosureReviewDecisionFileIdentity === OPERATOR_TEMPLATE_BOUND_ROW_COUNT &&
    keyFields?.selfTestCaseCount >= OPERATOR_READINESS_SELF_TEST_CASE_COUNT &&
    keyFields?.selfTestFailedCaseCount === 0
}

function readinessLedgerHasDocPointerOperatorExecutionPackMirrors(json) {
  const keyFields = json?.evidence?.r9DocPointerSync?.keyFields
  return json?.assertions?.docPointerSyncGuardPassed === true &&
    keyFields?.ownerEvidenceOperatorReadinessRow?.operatorExecutionPackRowsMirrored === true &&
    keyFields?.ownerEvidenceOperatorReadinessRow?.operatorExecutionPackRows?.canonicalGateBindingsMirrored === true &&
    keyFields?.finalReadinessRow?.operatorExecutionPackRowsMirrored === true &&
    keyFields?.finalReadinessRow?.operatorExecutionPackRows?.canonicalGateBindingsMirrored === true
}

function readinessLedgerHasOwnerEvidenceClosureContract(json) {
  const keyFields = json?.evidence?.r9OwnerEvidenceSubmissions?.keyFields
  const contract = keyFields?.closureReviewDecisionContract
  const guard = json?.completionGuard
  return json?.assertions?.ownerEvidenceClosureReviewContractCurrent === true &&
    json?.assertions?.productGateClosuresMatchOwnerEvidenceClosureDecisions === true &&
    contract?.schemaVersion === 'devhub-r9-owner-evidence-closure-review-contract-v1' &&
    contract?.passed === true &&
    contract?.integrityFailedDecisionCount === 0 &&
    Number.isInteger(contract?.closureReadyOwnerActionCount) &&
    Array.isArray(contract?.closureReadyOwnerActionIds) &&
    Array.isArray(contract?.closureReadyGateIds) &&
    contract.closureReadyOwnerActionCount === contract.closureReadyOwnerActionIds.length &&
    sameStringSet(guard?.closureReadyOwnerActionIds, contract.closureReadyOwnerActionIds) &&
    sameStringSet(guard?.closureReadyGateIds, contract.closureReadyGateIds)
}

function readinessLedgerCompletionGuardMirrorsOwnerEvidenceSummary(json) {
  const guard = json?.completionGuard
  const keyFields = json?.evidence?.r9OwnerEvidenceSubmissions?.keyFields
  const summary = keyFields?.submissionSummary
  const allSubmitted = keyFields?.allRequiredKindsSubmittedOwnerActionIds
  const missing = keyFields?.missingRequiredEvidenceOwnerActionIds

  return json?.assertions?.completionGuardMirrorsOwnerEvidenceSummary === true &&
    Number.isInteger(guard?.acceptedSubmissionCount) &&
    Number.isInteger(guard?.schemaAcceptedSubmissionCount) &&
    Number.isInteger(guard?.blockedSubmissionCount) &&
    Number.isInteger(guard?.reviewRejectedSubmissionCount) &&
    Number.isInteger(guard?.rejectedSubmissionCount) &&
    Number.isInteger(summary?.acceptedSubmissionCount) &&
    Number.isInteger(summary?.schemaAcceptedSubmissionCount) &&
    Number.isInteger(summary?.blockedSubmissionCount) &&
    Number.isInteger(summary?.reviewRejectedSubmissionCount) &&
    Number.isInteger(summary?.rejectedSubmissionCount) &&
    guard.acceptedSubmissionCount === summary.acceptedSubmissionCount &&
    guard.schemaAcceptedSubmissionCount === summary.schemaAcceptedSubmissionCount &&
    guard.blockedSubmissionCount === summary.blockedSubmissionCount &&
    guard.reviewRejectedSubmissionCount === summary.reviewRejectedSubmissionCount &&
    guard.rejectedSubmissionCount === summary.rejectedSubmissionCount &&
    Array.isArray(allSubmitted) &&
    Array.isArray(missing) &&
    Array.isArray(guard?.allRequiredKindsSubmittedOwnerActionIds) &&
    Array.isArray(guard?.missingOwnerActionIds) &&
    Number.isInteger(guard?.allRequiredKindsSubmittedOwnerActionCount) &&
    Number.isInteger(guard?.missingOwnerActionCount) &&
    guard.allRequiredKindsSubmittedOwnerActionCount === allSubmitted.length &&
    guard.missingOwnerActionCount === missing.length &&
    sameStringSet(guard.allRequiredKindsSubmittedOwnerActionIds, allSubmitted) &&
    sameStringSet(guard.missingOwnerActionIds, missing) &&
    sameStringSet(guard.closureReadyOwnerActionIds, keyFields?.closureReviewDecisionContract?.closureReadyOwnerActionIds ?? []) &&
    sameStringSet(guard.closureReadyGateIds, keyFields?.closureReviewDecisionContract?.closureReadyGateIds ?? []) &&
    sameStringSet([...allSubmitted, ...missing], REQUIRED_OWNER_ACTION_IDS)
}

function buildAction(gate, index, actionProfiles = ACTION_PROFILES) {
  const profile = actionProfiles[gate.id]
  if (!profile) {
    return {
      id: gate.id,
      order: index + 1,
      missingActionProfile: true,
      gate
    }
  }
  return {
    id: gate.id,
    order: index + 1,
    title: gate.title,
    area: gate.area,
    status: gate.status,
    ownerActionId: profile.ownerActionId,
    requiredCondition: profile.requiredCondition,
    nextEvidenceCommand: profile.nextEvidenceCommand,
    safePreflightCommand: profile.safePreflightCommand,
    requiresAdministrator: profile.requiresAdministrator,
    requiresVisibleTerminal: profile.requiresVisibleTerminal,
    requiresPnpmDev: profile.requiresPnpmDev,
    requiresAuthBackedCli: profile.requiresAuthBackedCli,
    requiresManualRecording: profile.requiresManualRecording,
    requiresMultiHostMatrix: profile.requiresMultiHostMatrix,
    defaultForbiddenCommands: profile.defaultForbiddenCommands,
    currentBoundary: profile.currentBoundary,
    ledgerCloseRequirement: gate.closeRequirement,
    ledgerEvidenceArtifactIds: gate.evidenceArtifactIds ?? []
  }
}

function sameStringSet(actual, expected) {
  if (!Array.isArray(actual) || actual.length !== expected.length) return false
  const actualSet = new Set(actual)
  return expected.every(item => actualSet.has(item))
}

function allRequiredFlagsMatch(actions) {
  return actions.every(action => {
    const profile = REQUIRED_ACTION_FLAGS[action.id]
    if (!profile) return false
    return [
      'requiresAdministrator',
      'requiresVisibleTerminal',
      'requiresPnpmDev',
      'requiresAuthBackedCli',
      'requiresManualRecording',
      'requiresMultiHostMatrix'
    ].every(key => action[key] === profile[key])
  })
}

function sensitiveActionsHaveForbiddenCommands(actions) {
  return actions
    .filter(action => action.requiresVisibleTerminal || action.requiresPnpmDev || action.requiresAdministrator)
    .every(action => Array.isArray(action.defaultForbiddenCommands) && action.defaultForbiddenCommands.length > 0)
}

function actionDefaultForbiddenCommandIdentitiesCurrent(actions) {
  return actions.every(action => {
    const expected = CANONICAL_ACTION_DEFAULT_FORBIDDEN_COMMANDS[action.id]
    return Array.isArray(expected) && sameStringSet(action.defaultForbiddenCommands, expected)
  })
}

function actionsHaveSafePreflights(actions) {
  return actions.every(action =>
    typeof action.safePreflightCommand === 'string' &&
    action.safePreflightCommand.trim().length > 0
  )
}

function actionsHaveExecutableNextEvidenceCommands(actions) {
  const unresolvedTokens = ['<live matrix command>', '<auth-backed progress command>']
  return actions.every(action =>
    typeof action.nextEvidenceCommand === 'string' &&
    action.nextEvidenceCommand.trim().length > 0 &&
    unresolvedTokens.every(token => !action.nextEvidenceCommand.includes(token))
  )
}

function actionSafePreflightCommandIdentitiesCurrent(actions) {
  return actions.every(action => {
    const expected = CANONICAL_ACTION_SAFE_PREFLIGHT_COMMANDS[action.id]
    return typeof expected === 'string' &&
      expected.length > 0 &&
      action.safePreflightCommand === expected
  })
}

function actionsDoNotClaimCompletion(actions) {
  return actions.every(action => {
    const text = [
      action.requiredCondition,
      action.currentBoundary,
      action.ledgerCloseRequirement,
      action.nextEvidenceCommand,
      action.safePreflightCommand
    ].filter(Boolean).join(' ')
    return !/\b(productGateClosed|readyToClaimR9Complete|complete=true|completed=true)\b/i.test(text)
  })
}

function buildActionDossierReport({
  artifactRoot = artifactsDir,
  generatedAt = new Date(),
  selfTest = null,
  actionProfiles = ACTION_PROFILES,
  expectedSourceLedgerPath = resolve(artifactRoot) === resolve(artifactsDir) ? CURRENT_READINESS_REFRESH_PATH : null
} = {}) {
  const ledger = findLatestOpenGatesLedger(artifactRoot, expectedSourceLedgerPath)
  const sourceLedgerPath = relativeArtifactPath(ledger.path, artifactRoot)
  const openGateIds = ledger.json.completionGuard.openGateIds
  const closureReadyGateIds = Array.isArray(ledger.json.completionGuard.closureReadyGateIds)
    ? ledger.json.completionGuard.closureReadyGateIds
    : []
  const expectedOpenGateIds = REQUIRED_OPEN_GATE_IDS.filter(gateId => !closureReadyGateIds.includes(gateId))
  const openGates = (ledger.json.gates ?? []).filter(gate => openGateIds.includes(gate.id))
  const actions = openGates.map((gate, index) => buildAction(gate, index, actionProfiles))
  const sourceBootstrapAllowed = sourceLedgerBootstrapAllowed(expectedSourceLedgerPath) &&
    readinessLedgerBootstrapCompatible(ledger.json)
  const assertions = {
    sourceLedgerPassed: ledger.json.allPassed === true,
    sourceLedgerSelfTestPassed: readinessLedgerSelfTestPassed(ledger.json),
    sourceLedgerOwnerEvidenceCoverageAware: readinessLedgerHasOwnerEvidenceCoverage(ledger.json),
    sourceLedgerSemanticOwnerEvidenceRequired: readinessLedgerHasSemanticOwnerEvidence(ledger.json),
    sourceLedgerTimestampOrderedOwnerEvidenceRequired: readinessLedgerHasTimestampOrderedOwnerEvidence(ledger.json),
    sourceLedgerCurrentRevisionOwnerEvidenceRequired: readinessLedgerHasCurrentRevisionOwnerEvidence(ledger.json),
    sourceLedgerPlannedOwnerEvidenceFileIdentitiesRequired: readinessLedgerHasPlannedFileIdentityOwnerEvidence(ledger.json),
    sourceLedgerOperatorReadinessTemplateBindingsRequired:
      sourceBootstrapAllowed || readinessLedgerHasOperatorReadinessTemplateBindings(ledger.json),
    sourceLedgerOperatorReadinessSemanticRulesRequired:
      sourceBootstrapAllowed || readinessLedgerHasOperatorReadinessSemanticRules(ledger.json),
    sourceLedgerOperatorReadinessForbiddenCommandQuarantineRequired:
      sourceBootstrapAllowed || readinessLedgerHasOperatorReadinessForbiddenCommandQuarantine(ledger.json),
    sourceLedgerOperatorReadinessSafeSubmissionFileIdentitiesRequired:
      sourceBootstrapAllowed || readinessLedgerHasOperatorReadinessSafeSubmissionFileIdentities(ledger.json),
    sourceLedgerOperatorReadinessClosureReviewDecisionRequired:
      sourceBootstrapAllowed || readinessLedgerHasOperatorReadinessClosureReviewDecision(ledger.json),
    sourceLedgerOwnerEvidenceClosureContractRequired:
      readinessLedgerHasOwnerEvidenceClosureContract(ledger.json),
    sourceLedgerDocPointerOperatorExecutionPackMirrorsRequired:
      sourceBootstrapAllowed || readinessLedgerHasDocPointerOperatorExecutionPackMirrors(ledger.json),
    sourceLedgerCompletionGuardMirrorsOwnerEvidenceSummary: readinessLedgerCompletionGuardMirrorsOwnerEvidenceSummary(ledger.json),
    sourceLedgerCanonicalPathBound: canonicalPathMatches(sourceLedgerPath, expectedSourceLedgerPath),
    sourceLedgerSelectionStrategyBound: ledger.selectionStrategy === sourceLedgerSelectionStrategy(expectedSourceLedgerPath),
    sourceLedgerStillIncomplete: ledger.json.readyToClaimR9Complete
      ? openGateIds.length === 0
      : openGateIds.length > 0,
    canonicalOpenGateSet: closureReadyGateIds.length === new Set(closureReadyGateIds).size &&
      closureReadyGateIds.every(gateId => REQUIRED_OPEN_GATE_IDS.includes(gateId)) &&
      sameStringSet(openGateIds, expectedOpenGateIds),
    actionCountMatchesOpenGateCount: actions.length === openGateIds.length,
    actionIdSetMatchesOpenGateSet: sameStringSet(actions.map(action => action.id), openGateIds),
    everyOpenGateHasActionProfile: actions.every(action => action.missingActionProfile !== true),
    everyActionMatchesRequiredFlags: allRequiredFlagsMatch(actions),
    everyActionHasSafePreflight: actionsHaveSafePreflights(actions),
    everyActionHasExecutableNextEvidenceCommand: actionsHaveExecutableNextEvidenceCommands(actions),
    actionSafePreflightCommandIdentitiesCurrent: actionSafePreflightCommandIdentitiesCurrent(actions),
    explicitConsentBoundariesRecorded: sensitiveActionsHaveForbiddenCommands(actions),
    actionDefaultForbiddenCommandIdentitiesCurrent: actionDefaultForbiddenCommandIdentitiesCurrent(actions),
    noActionClaimsCompletion: actionsDoNotClaimCompletion(actions)
  }

  return {
    schemaVersion: SCHEMA_VERSION,
    generatedAt: generatedAt.toISOString(),
    proofKind: PROOF_KIND,
    allPassed: Object.values(assertions).every(Boolean) && (selfTest?.failedCaseCount ?? 0) === 0,
    sourceLedger: {
      path: sourceLedgerPath,
      expectedPath: expectedSourceLedgerPath,
      selectionStrategy: ledger.selectionStrategy,
      generatedAt: ledger.json.generatedAt,
      readyToClaimR9Complete: ledger.json.readyToClaimR9Complete,
      openGateCount: ledger.json.completionGuard.openGateCount,
      openGateIds,
      closedMachineGateCount: ledger.json.completionGuard.closedMachineGateCount,
      completionGuard: ledger.json.completionGuard,
      ownerEvidence: ledger.json.evidence?.r9OwnerEvidenceSubmissions ?? null,
      operatorReadiness: ledger.json.evidence?.r9OwnerEvidenceOperatorReadiness ?? null,
      docPointerSync: ledger.json.evidence?.r9DocPointerSync ?? null,
      selfTest: ledger.json.selfTest
    },
    actionSummary: {
      actionCount: actions.length,
      requiresAdministratorCount: actions.filter(action => action.requiresAdministrator).length,
      requiresVisibleTerminalCount: actions.filter(action => action.requiresVisibleTerminal).length,
      requiresPnpmDevCount: actions.filter(action => action.requiresPnpmDev).length,
      requiresAuthBackedCliCount: actions.filter(action => action.requiresAuthBackedCli).length,
      requiresManualRecordingCount: actions.filter(action => action.requiresManualRecording).length,
      requiresMultiHostMatrixCount: actions.filter(action => action.requiresMultiHostMatrix).length,
      actionsWithCurrentSafePreflightCommandIdentities: actions.filter(action => {
        const expected = CANONICAL_ACTION_SAFE_PREFLIGHT_COMMANDS[action.id]
        return typeof expected === 'string' && action.safePreflightCommand === expected
      }).length
    },
    actions,
    assertions,
    selfTest,
    limitations: [
      'This verifier reads the canonical current open-gates readiness refresh ledger and writes an action dossier only.',
      'It does not start Electron, pnpm dev, Windows Terminal, live benches, network benches, or packet capture.',
      'The dossier is execution guidance and blocker classification, not completion evidence.'
    ]
  }
}

function baseLedger() {
  return {
    schemaVersion: 'devhub-r9-open-gates-readiness-v1',
    generatedAt: '2026-06-08T00:00:00.000Z',
    allPassed: true,
    readyToClaimR9Complete: false,
    completionGuard: {
      allClosed: false,
      openGateCount: REQUIRED_OPEN_GATE_IDS.length,
      openGateIds: REQUIRED_OPEN_GATE_IDS,
      closedMachineGateCount: 7,
      acceptedSubmissionCount: 0,
      schemaAcceptedSubmissionCount: 0,
      blockedSubmissionCount: 0,
      reviewRejectedSubmissionCount: 0,
      rejectedSubmissionCount: 0,
      allRequiredKindsSubmittedOwnerActionCount: 0,
      allRequiredKindsSubmittedOwnerActionIds: [],
      missingOwnerActionCount: REQUIRED_OWNER_ACTION_IDS.length,
      missingOwnerActionIds: REQUIRED_OWNER_ACTION_IDS,
      closureReadyOwnerActionCount: 0,
      closureReadyOwnerActionIds: [],
      closureReadyGateCount: 0,
      closureReadyGateIds: []
    },
    selfTest: {
      caseCount: MIN_READINESS_SELF_TEST_CASE_COUNT,
      failedCaseCount: 0
    },
    assertions: {
      ownerEvidenceSubmissionsBoundaryPassed: true,
      ownerEvidenceSubmissionsCoverageAware: true,
      ownerEvidenceSubmissionsNotMisclassifiedAsGateClosure: true,
      ownerEvidenceClosureReviewContractCurrent: true,
      productGateClosuresMatchOwnerEvidenceClosureDecisions: true,
      ownerEvidenceOperatorReadinessPassed: true,
      ownerEvidenceOperatorReadinessRequiresIndependentClosureReviewDecision: true,
      docPointerSyncGuardPassed: true,
      completionGuardMirrorsOwnerEvidenceSummary: true
    },
    evidence: {
      r9OwnerEvidenceSubmissions: {
        keyFields: {
          coverageRowCount: REQUIRED_OWNER_ACTION_IDS.length,
          allRequiredKindsSubmittedOwnerActionIds: [],
          missingRequiredEvidenceOwnerActionIds: REQUIRED_OWNER_ACTION_IDS,
          closureReviewDecisionContract: {
            schemaVersion: 'devhub-r9-owner-evidence-closure-review-contract-v1',
            decisionFileCount: 0,
            approvedDecisionCount: 0,
            integrityFailedDecisionCount: 0,
            closureReadyOwnerActionCount: 0,
            closureReadyOwnerActionIds: [],
            closureReadyGateIds: [],
            passed: true
          },
          submissionSummary: {
            discoveredSubmissionCount: 0,
            acceptedSubmissionCount: 0,
            schemaAcceptedSubmissionCount: 0,
            blockedSubmissionCount: 0,
            reviewRejectedSubmissionCount: 0,
            rejectedSubmissionCount: 0,
            allRequiredKindsSubmittedOwnerActionIds: [],
            missingRequiredEvidenceOwnerActionIds: REQUIRED_OWNER_ACTION_IDS,
            plannedFileIdentityMatchedSubmissionCount: 0,
            schemaAcceptedSubmissionsWithPlannedFileIdentities: 0,
            acceptedSubmissionsWithPlannedFileIdentities: 0
          },
          assertions: {
            acceptedSubmissionsHaveSemanticRawEvidence: true,
            acceptedSubmissionsHaveNoTemplatePlaceholders: true,
            acceptedSubmissionsHaveTimestampOrderedEvidence: true,
            acceptedSubmissionsMatchCurrentRevision: true,
            submissionsUsePlannedFileIdentities: true,
            acceptedSubmissionsMatchPlannedFileIdentities: true,
            templateFilesCarrySemanticReviewGuidance: true
          },
          coverageStatuses: REQUIRED_OPEN_GATE_IDS.map(id => ({
            ownerActionId: ACTION_PROFILES[id].ownerActionId,
            gateId: id,
            status: 'missing-required-kinds',
            productGateClosed: false,
            acceptedRawEvidenceKinds: [],
            missingRawEvidenceKinds: ['required-external-evidence']
          }))
        }
      },
      r9OwnerEvidenceOperatorReadiness: {
        allPassed: true,
        predicatePassed: true,
        keyFields: {
          summary: {
            submissionPacketTemplateBindingCount: OPERATOR_SUBMISSION_PACKET_TEMPLATE_BINDING_COUNT,
            executionPackRowsWithTemplateBoundSubmissionPackets: OPERATOR_TEMPLATE_BOUND_ROW_COUNT,
            executionPackRowsWithActionDossierContext: OPERATOR_TEMPLATE_BOUND_ROW_COUNT,
            submissionPacketsWithActionDossierContext: OPERATOR_TEMPLATE_BOUND_ROW_COUNT,
            executionPackRowsWithForbiddenCommandQuarantine: OPERATOR_TEMPLATE_BOUND_ROW_COUNT,
            submissionPacketsWithForbiddenCommandQuarantine: OPERATOR_TEMPLATE_BOUND_ROW_COUNT,
            operatorPlanRowsWithCurrentSafePreflightCommandIdentities: OPERATOR_TEMPLATE_BOUND_ROW_COUNT,
            executionPackRowsWithCurrentSafePreflightCommandIdentities: OPERATOR_TEMPLATE_BOUND_ROW_COUNT,
            submissionPacketsWithCurrentSafePreflightCommandIdentities: OPERATOR_TEMPLATE_BOUND_ROW_COUNT,
            operatorPlanRowsWithCurrentDefaultForbiddenCommandIdentities: OPERATOR_TEMPLATE_BOUND_ROW_COUNT,
            executionPackRowsWithCurrentDefaultForbiddenCommandIdentities: OPERATOR_TEMPLATE_BOUND_ROW_COUNT,
            submissionPacketsWithCurrentDefaultForbiddenCommandIdentities: OPERATOR_TEMPLATE_BOUND_ROW_COUNT,
            submissionPacketUniqueFileNameCount: OPERATOR_SUBMISSION_PACKET_FILE_COUNT * 2,
            executionPackRowsWithSafeSubmissionFileIdentities: OPERATOR_TEMPLATE_BOUND_ROW_COUNT,
            submissionPacketsWithSafeFileIdentities: OPERATOR_TEMPLATE_BOUND_ROW_COUNT,
            requiredRawEvidenceSemanticRuleCount: OPERATOR_REQUIRED_SEMANTIC_RULE_COUNT,
            executionPackRowsWithSemanticReviewRules: OPERATOR_TEMPLATE_BOUND_ROW_COUNT,
            submissionPacketsWithSemanticReviewRules: OPERATOR_TEMPLATE_BOUND_ROW_COUNT,
            executionPackRowsWithClosureReviewDecisionBoundary: OPERATOR_TEMPLATE_BOUND_ROW_COUNT,
            submissionPacketsWithClosureReviewDecisionBoundary: OPERATOR_TEMPLATE_BOUND_ROW_COUNT,
            closureReviewDecisionFileCount: OPERATOR_TEMPLATE_BOUND_ROW_COUNT,
            closureReviewDecisionUniqueFileNameCount: OPERATOR_TEMPLATE_BOUND_ROW_COUNT,
            executionPackRowsWithSafeClosureReviewDecisionFileIdentity: OPERATOR_TEMPLATE_BOUND_ROW_COUNT,
            submissionPacketsWithSafeClosureReviewDecisionFileIdentity: OPERATOR_TEMPLATE_BOUND_ROW_COUNT
          },
          selfTestCaseCount: OPERATOR_READINESS_SELF_TEST_CASE_COUNT,
          selfTestFailedCaseCount: 0,
          assertions: {
            executionPackBindsSubmissionPacketsToTemplateFiles: true,
            executionPackBindsActionDossierContext: true,
            executionPackIncludesRawEvidenceSemanticReviewRules: true,
            executionPackQuarantinesDefaultForbiddenCommands: true,
            actionDossierRequiresActionSafePreflightCommandIdentities: true,
            actionDossierRequiresActionForbiddenCommandIdentities: true,
            operatorPlanSafePreflightCommandIdentitiesCurrent: true,
            operatorPlanDefaultForbiddenCommandIdentitiesCurrent: true,
            executionPackUsesCurrentSafePreflightCommandIdentities: true,
            executionPackUsesSafeSubmissionFileIdentities: true,
            executionPackIncludesSubmissionPacketPlan: true,
            executionPackIncludesSubmissionReviewChecklist: true,
            executionPackRequiresIndependentClosureReviewDecision: true,
            executionPackUsesSafeClosureReviewDecisionFileIdentities: true,
            currentIncomingEvidenceIsNotTemplatePackProof: true
          }
        }
      },
      r9DocPointerSync: {
        allPassed: true,
        predicatePassed: true,
        keyFields: {
          ownerEvidenceOperatorReadinessRow: {
            operatorExecutionPackRowsMirrored: true,
            operatorExecutionPackRows: {
              canonicalGateBindingsMirrored: true
            }
          },
          finalReadinessRow: {
            operatorExecutionPackRowsMirrored: true,
            operatorExecutionPackRows: {
              canonicalGateBindingsMirrored: true
            }
          }
        }
      }
    },
    gates: REQUIRED_OPEN_GATE_IDS.map(id => ({
      id,
      title: `${id} title`,
      area: 'self-test',
      status: 'open',
      productGateClosed: false,
      evidenceArtifactIds: [`${id}-evidence`],
      closeRequirement: `${id} close requirement`
    }))
  }
}

function cloneActionProfiles() {
  return JSON.parse(JSON.stringify(ACTION_PROFILES))
}

function writeSelfTestLedger(artifactRoot, ledger) {
  const ledgerDir = join(artifactRoot, 'r9-open-gates-readiness')
  mkdirSync(ledgerDir, { recursive: true })
  writeFileSync(join(ledgerDir, 'ledger.json'), `${JSON.stringify(ledger, null, 2)}\n`, 'utf8')
}

function writeSelfTestLedgerFile(artifactRoot, fileName, ledger) {
  const ledgerDir = join(artifactRoot, 'r9-open-gates-readiness')
  mkdirSync(ledgerDir, { recursive: true })
  const filePath = join(ledgerDir, fileName)
  writeFileSync(filePath, `${JSON.stringify(ledger, null, 2)}\n`, 'utf8')
  return filePath
}

function canonicalActionDossierReportPath(artifactRoot = artifactsDir) {
  return join(artifactRoot, 'r9-open-gate-action-dossier', CURRENT_ACTION_DOSSIER_FINAL_FILE_NAME)
}

function failedActionDossierSidecarPath(reportPath) {
  return reportPath.endsWith('.json')
    ? reportPath.replace(/\.json$/u, `.failed-${timestampForFile()}.json`)
    : `${reportPath}.failed-${timestampForFile()}.json`
}

function writeActionDossierReport(reportPath, report, options = {}) {
  const artifactRoot = options.artifactRoot ?? artifactsDir
  const canonicalPath = canonicalActionDossierReportPath(artifactRoot)
  const existingCanonical = readJsonOrNull(canonicalPath)
  const preservedCanonical = !report.allPassed &&
    resolve(reportPath) === resolve(canonicalPath) &&
    existingCanonical?.schemaVersion === SCHEMA_VERSION &&
    existingCanonical?.proofKind === PROOF_KIND &&
    existingCanonical?.allPassed === true
  const path = preservedCanonical ? failedActionDossierSidecarPath(reportPath) : reportPath
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
  return {
    reportPath: path,
    canonicalPath,
    preservedCanonical
  }
}

function withTempArtifactRoot(callback) {
  const tempRoot = mkdtempSync(join(tmpdir(), 'devhub-r9-open-gate-action-dossier-'))
  try {
    const artifactRoot = join(tempRoot, 'artifacts')
    return callback(artifactRoot)
  } finally {
    rmSync(tempRoot, { recursive: true, force: true })
  }
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value))
}

function selfTestCase(name, mutate, expectedFailedAssertions) {
  withTempArtifactRoot(artifactRoot => {
    const ledger = baseLedger()
    const actionProfiles = cloneActionProfiles()
    mutate({ ledger, actionProfiles })
    writeSelfTestLedger(artifactRoot, ledger)
    const report = buildActionDossierReport({
      artifactRoot,
      generatedAt: new Date('2026-06-08T00:00:00.000Z'),
      actionProfiles
    })
    assert.equal(report.allPassed, false, `${name} should fail the action dossier proof`)
    for (const assertionName of expectedFailedAssertions) {
      assert.equal(report.assertions[assertionName], false, `${name} should fail ${assertionName}`)
    }
  })
  return { name, expectedFailedAssertions }
}

function selfTestThrowsCase(name, mutate, expectedMessage) {
  withTempArtifactRoot(artifactRoot => {
    const ledger = baseLedger()
    const actionProfiles = cloneActionProfiles()
    mutate({ ledger, actionProfiles, artifactRoot })
    writeSelfTestLedger(artifactRoot, ledger)
    assert.throws(
      () => buildActionDossierReport({
        artifactRoot,
        generatedAt: new Date('2026-06-08T00:00:00.000Z'),
        actionProfiles
      }),
      error => error instanceof Error && error.message.includes(expectedMessage),
      `${name} should reject the source ledger`
    )
  })
  return { name, expectedError: expectedMessage }
}

function runSelfTest({ quiet = false } = {}) {
  const cases = []
  withTempArtifactRoot(artifactRoot => {
    writeSelfTestLedger(artifactRoot, baseLedger())
    const report = buildActionDossierReport({
      artifactRoot,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    assert.equal(report.allPassed, true, 'base self-test fixture should pass')
    assert.equal(
      report.actions.find(action => action.id === 'PDH_NATURALLY_AFFECTED_HOST_PROOF')?.nextEvidenceCommand,
      'DEVHUB_PDH_NATURAL_HOST_PROBE=1 pnpm exec vitest run src/main/services/monitor/SystemMetricsCollector.pdh-fallback-bench.test.ts --pool=forks --maxWorkers=1',
      'PDH action must expose the exact no-injection natural-host probe command'
    )
    assert.equal(
      report.actions.find(action => action.id === 'WINDOWS_TERMINAL_CONPTY_CROSS_VERSION')?.nextEvidenceCommand,
      'DEVHUB_ALLOW_VISIBLE_TERMINAL_BENCH=1 DEVHUB_WT_CONSOLE_BRIDGE_BENCH=1 pnpm exec vitest run src/main/services/launcher/ExternalTerminalLauncher.console-bridge-bench.test.ts --pool=forks --maxWorkers=1',
      'WT/ConPTY action must expose the exact opt-in per-host live bench command'
    )
    assert.equal(
      report.actions.find(action => action.id === 'ASSERT_NO_STARTUP_FALSE_COMPLETE')?.nextEvidenceCommand,
      R9_AI_LIVE_EVIDENCE_COMMAND,
      'startup no-false-complete action must expose the exact opt-in R9 live collector command'
    )
    assert.equal(
      report.actions.find(action => action.id === 'ASSERT_CONTENT_PROGRESS')?.nextEvidenceCommand,
      R9_AI_LIVE_EVIDENCE_COMMAND,
      'content-progress action must expose the exact opt-in R9 live collector command'
    )
  })
  cases.push({ name: 'base ledger produces all actions', expectedFailedAssertions: [] })

  withTempArtifactRoot(artifactRoot => {
    const ledger = baseLedger()
    const closedGateId = REQUIRED_OPEN_GATE_IDS[0]
    const closedOwnerActionId = ACTION_PROFILES[closedGateId].ownerActionId
    ledger.completionGuard.openGateIds = REQUIRED_OPEN_GATE_IDS.slice(1)
    ledger.completionGuard.openGateCount = REQUIRED_OPEN_GATE_IDS.length - 1
    ledger.completionGuard.closureReadyOwnerActionCount = 1
    ledger.completionGuard.closureReadyOwnerActionIds = [closedOwnerActionId]
    ledger.completionGuard.closureReadyGateCount = 1
    ledger.completionGuard.closureReadyGateIds = [closedGateId]
    const closure = ledger.evidence.r9OwnerEvidenceSubmissions.keyFields.closureReviewDecisionContract
    closure.decisionFileCount = 1
    closure.approvedDecisionCount = 1
    closure.closureReadyOwnerActionCount = 1
    closure.closureReadyOwnerActionIds = [closedOwnerActionId]
    closure.closureReadyGateIds = [closedGateId]
    ledger.gates.find(gate => gate.id === closedGateId).productGateClosed = true
    writeSelfTestLedger(artifactRoot, ledger)
    const report = buildActionDossierReport({
      artifactRoot,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    assert.equal(report.allPassed, true)
    assert.equal(report.actionSummary.actionCount, REQUIRED_OPEN_GATE_IDS.length - 1)
    assert(!report.actions.some(action => action.id === closedGateId))
  })
  cases.push({ name: 'approved closure removes exactly one gate from the remaining action dossier', expectedFailedAssertions: [] })

  withTempArtifactRoot(artifactRoot => {
    const canonicalLedger = baseLedger()
    canonicalLedger.generatedAt = '2026-06-08T00:00:00.000Z'
    const newerNonCanonicalLedger = baseLedger()
    newerNonCanonicalLedger.generatedAt = '2026-06-08T00:01:00.000Z'
    writeSelfTestLedgerFile(artifactRoot, CURRENT_READINESS_REFRESH_PATH.split('/').at(-1), canonicalLedger)
    writeSelfTestLedgerFile(artifactRoot, 'newer-noncanonical-readiness.json', newerNonCanonicalLedger)
    const report = buildActionDossierReport({
      artifactRoot,
      generatedAt: new Date('2026-06-08T00:00:00.000Z'),
      expectedSourceLedgerPath: CURRENT_READINESS_REFRESH_PATH
    })
    assert.equal(report.allPassed, true, 'canonical source ledger fixture should pass')
    assert.equal(report.sourceLedger.path, CURRENT_READINESS_REFRESH_PATH)
    assert.equal(report.sourceLedger.expectedPath, CURRENT_READINESS_REFRESH_PATH)
    assert.equal(report.sourceLedger.selectionStrategy, CURRENT_SOURCE_LEDGER_SELECTION_STRATEGY)
    assert.equal(report.assertions.sourceLedgerCanonicalPathBound, true)
    assert.equal(report.assertions.sourceLedgerSelectionStrategyBound, true)

    const legacyBootstrapLedger = cloneJson(canonicalLedger)
    const legacyOperator = legacyBootstrapLedger.evidence.r9OwnerEvidenceOperatorReadiness.keyFields
    legacyOperator.selfTestCaseCount = OPERATOR_READINESS_SELF_TEST_CASE_COUNT - 3
    delete legacyOperator.summary.operatorPlanRowsWithCurrentSafePreflightCommandIdentities
    delete legacyOperator.summary.executionPackRowsWithCurrentSafePreflightCommandIdentities
    delete legacyOperator.summary.submissionPacketsWithCurrentSafePreflightCommandIdentities
    delete legacyOperator.assertions.actionDossierRequiresActionSafePreflightCommandIdentities
    delete legacyOperator.assertions.operatorPlanSafePreflightCommandIdentitiesCurrent
    delete legacyOperator.assertions.executionPackUsesCurrentSafePreflightCommandIdentities
    legacyBootstrapLedger.evidence.r9DocPointerSync.keyFields.finalReadinessRow
      .operatorExecutionPackRowsMirrored = false
    writeSelfTestLedgerFile(artifactRoot, CURRENT_READINESS_REFRESH_PATH.split('/').at(-1), legacyBootstrapLedger)
    const previous = process.env.DEVHUB_R9_FINAL_READINESS_REFRESH_IN_PROGRESS
    delete process.env.DEVHUB_R9_FINAL_READINESS_REFRESH_IN_PROGRESS
    assert.throws(
      () => buildActionDossierReport({
        artifactRoot,
        generatedAt: new Date('2026-06-08T00:01:00.000Z'),
        expectedSourceLedgerPath: CURRENT_READINESS_REFRESH_PATH
      }),
      error => error instanceof Error && error.message.includes('Latest r9-open-gates-readiness artifact failed strict selection'),
      'pre-safe-preflight bootstrap ledger must be rejected outside canonical refresh bootstrap'
    )
    process.env.DEVHUB_R9_FINAL_READINESS_REFRESH_IN_PROGRESS = '1'
    try {
      const bootstrapReport = buildActionDossierReport({
        artifactRoot,
        generatedAt: new Date('2026-06-08T00:02:00.000Z'),
        expectedSourceLedgerPath: CURRENT_READINESS_REFRESH_PATH
      })
      assert.equal(bootstrapReport.allPassed, true, 'canonical refresh bootstrap may bridge the pre-safe-preflight source ledger')
      assert.equal(bootstrapReport.assertions.actionSafePreflightCommandIdentitiesCurrent, true)
    } finally {
      if (previous === undefined) delete process.env.DEVHUB_R9_FINAL_READINESS_REFRESH_IN_PROGRESS
      else process.env.DEVHUB_R9_FINAL_READINESS_REFRESH_IN_PROGRESS = previous
    }
  })
  cases.push({
    name: 'canonical source ledger selection ignores newer non-canonical readiness ledger',
    expectedFailedAssertions: []
  })

  withTempArtifactRoot(artifactRoot => {
    const malformedCanonicalLedger = baseLedger()
    malformedCanonicalLedger.generatedAt = '2026-06-08T00:00:00.000Z'
    delete malformedCanonicalLedger.selfTest
    const newerNonCanonicalLedger = baseLedger()
    newerNonCanonicalLedger.generatedAt = '2026-06-08T00:01:00.000Z'
    writeSelfTestLedgerFile(artifactRoot, CURRENT_READINESS_REFRESH_PATH.split('/').at(-1), malformedCanonicalLedger)
    writeSelfTestLedgerFile(artifactRoot, 'newer-noncanonical-readiness.json', newerNonCanonicalLedger)
    assert.throws(
      () => buildActionDossierReport({
        artifactRoot,
        generatedAt: new Date('2026-06-08T00:00:00.000Z'),
        expectedSourceLedgerPath: CURRENT_READINESS_REFRESH_PATH
      }),
      error => error instanceof Error && error.message.includes('Latest r9-open-gates-readiness artifact failed strict selection'),
      'malformed canonical source ledger must not fall back to a newer non-canonical ledger'
    )
  })
  cases.push({
    name: 'malformed canonical source ledger is not bypassed by newer non-canonical passing ledger',
    expectedError: 'Latest r9-open-gates-readiness artifact failed strict selection'
  })

  withTempArtifactRoot(artifactRoot => {
    const canonicalPath = canonicalActionDossierReportPath(artifactRoot)
    const passingReport = {
      schemaVersion: SCHEMA_VERSION,
      proofKind: PROOF_KIND,
      allPassed: true,
      sentinel: 'preserve-me'
    }
    mkdirSync(dirname(canonicalPath), { recursive: true })
    writeFileSync(canonicalPath, `${JSON.stringify(passingReport, null, 2)}\n`, 'utf8')
    const failingReport = {
      schemaVersion: SCHEMA_VERSION,
      proofKind: PROOF_KIND,
      allPassed: false,
      assertions: { sourceLedgerStillIncomplete: false }
    }
    const writeResult = writeActionDossierReport(canonicalPath, failingReport, { artifactRoot })
    assert.equal(writeResult.preservedCanonical, true)
    assert.notEqual(writeResult.reportPath, canonicalPath)
    assert.match(writeResult.reportPath, /\.failed-/u)
    assert.deepEqual(readJson(canonicalPath), passingReport)
    assert.deepEqual(readJson(writeResult.reportPath), failingReport)
  })
  cases.push({
    name: 'failed canonical action dossier report writes sidecar without clobbering passing final artifact',
    expectedFailedAssertions: []
  })

  cases.push(selfTestThrowsCase('latest bad source ledger is not bypassed by stale passing ledger', ({ ledger, artifactRoot }) => {
    const staleGoodLedger = cloneJson(ledger)
    staleGoodLedger.generatedAt = '2026-06-08T00:00:00.000Z'
    const latestBadLedger = cloneJson(ledger)
    latestBadLedger.generatedAt = '2026-06-08T00:01:00.000Z'
    delete latestBadLedger.selfTest
    writeSelfTestLedgerFile(artifactRoot, 'stale-good-ledger.json', staleGoodLedger)
    Object.assign(ledger, latestBadLedger)
    delete ledger.selfTest
  }, 'Latest r9-open-gates-readiness artifact failed strict selection'))

  cases.push(selfTestCase('source ledger claims completion', ({ ledger }) => {
    ledger.readyToClaimR9Complete = true
    ledger.completionGuard.allClosed = true
  }, ['sourceLedgerStillIncomplete']))

  cases.push(selfTestThrowsCase('source ledger missing readiness self-test', ({ ledger }) => {
    delete ledger.selfTest
  }, 'Latest r9-open-gates-readiness artifact failed strict selection'))

  cases.push(selfTestThrowsCase('source ledger stale readiness self-test count is rejected', ({ ledger }) => {
    ledger.selfTest.caseCount = MIN_READINESS_SELF_TEST_CASE_COUNT - 1
  }, 'Latest r9-open-gates-readiness artifact failed strict selection'))

  cases.push(selfTestThrowsCase('source ledger missing owner evidence coverage matrix summary', ({ ledger }) => {
    delete ledger.evidence.r9OwnerEvidenceSubmissions.keyFields.coverageStatuses
  }, 'Latest r9-open-gates-readiness artifact failed strict selection'))

  cases.push(selfTestThrowsCase('source ledger missing semantic owner evidence assertion', ({ ledger }) => {
    delete ledger.evidence.r9OwnerEvidenceSubmissions.keyFields.assertions
  }, 'Latest r9-open-gates-readiness artifact failed strict selection'))

  cases.push(selfTestThrowsCase('source ledger missing timestamp-ordered owner evidence assertion', ({ ledger }) => {
    delete ledger.evidence.r9OwnerEvidenceSubmissions.keyFields.assertions.acceptedSubmissionsHaveTimestampOrderedEvidence
  }, 'Latest r9-open-gates-readiness artifact failed strict selection'))

  cases.push(selfTestThrowsCase('source ledger missing current-revision owner evidence assertion', ({ ledger }) => {
    delete ledger.evidence.r9OwnerEvidenceSubmissions.keyFields.assertions.acceptedSubmissionsMatchCurrentRevision
  }, 'Latest r9-open-gates-readiness artifact failed strict selection'))

  cases.push(selfTestThrowsCase('source ledger missing planned owner evidence file identity assertion', ({ ledger }) => {
    delete ledger.evidence.r9OwnerEvidenceSubmissions.keyFields.assertions.submissionsUsePlannedFileIdentities
  }, 'Latest r9-open-gates-readiness artifact failed strict selection'))

  cases.push(selfTestThrowsCase('source ledger schema-accepted review input must match planned file identities', ({ ledger }) => {
    const summary = ledger.evidence.r9OwnerEvidenceSubmissions.keyFields.submissionSummary
    summary.discoveredSubmissionCount = 1
    summary.acceptedSubmissionCount = 0
    summary.schemaAcceptedSubmissionCount = 1
    summary.blockedSubmissionCount = 1
    summary.reviewRejectedSubmissionCount = 0
    summary.rejectedSubmissionCount = 0
    summary.plannedFileIdentityMatchedSubmissionCount = 1
    summary.schemaAcceptedSubmissionsWithPlannedFileIdentities = 0
    summary.acceptedSubmissionsWithPlannedFileIdentities = 0
    ledger.completionGuard.acceptedSubmissionCount = 0
    ledger.completionGuard.schemaAcceptedSubmissionCount = 1
    ledger.completionGuard.blockedSubmissionCount = 1
    ledger.completionGuard.reviewRejectedSubmissionCount = 0
    ledger.completionGuard.rejectedSubmissionCount = 0
  }, 'Latest r9-open-gates-readiness artifact failed strict selection'))

  cases.push(selfTestThrowsCase('source ledger missing operator template-bound submission packets', ({ ledger }) => {
    delete ledger.evidence.r9OwnerEvidenceOperatorReadiness.keyFields.assertions.executionPackBindsSubmissionPacketsToTemplateFiles
  }, 'Latest r9-open-gates-readiness artifact failed strict selection'))

  cases.push(selfTestThrowsCase('source ledger missing operator action-dossier context binding', ({ ledger }) => {
    delete ledger.evidence.r9OwnerEvidenceOperatorReadiness.keyFields.assertions.executionPackBindsActionDossierContext
  }, 'Latest r9-open-gates-readiness artifact failed strict selection'))

  cases.push(selfTestThrowsCase('source ledger missing operator semantic review rules', ({ ledger }) => {
    delete ledger.evidence.r9OwnerEvidenceOperatorReadiness.keyFields.assertions.executionPackIncludesRawEvidenceSemanticReviewRules
  }, 'Latest r9-open-gates-readiness artifact failed strict selection'))

  cases.push(selfTestThrowsCase('source ledger missing operator default-forbidden command quarantine', ({ ledger }) => {
    delete ledger.evidence.r9OwnerEvidenceOperatorReadiness.keyFields.assertions.executionPackQuarantinesDefaultForbiddenCommands
  }, 'Latest r9-open-gates-readiness artifact failed strict selection'))

  cases.push(selfTestThrowsCase('source ledger missing operator safe submission file identities', ({ ledger }) => {
    delete ledger.evidence.r9OwnerEvidenceOperatorReadiness.keyFields.assertions.executionPackUsesSafeSubmissionFileIdentities
    ledger.evidence.r9OwnerEvidenceOperatorReadiness.keyFields.summary.submissionPacketUniqueFileNameCount = 15
    ledger.evidence.r9OwnerEvidenceOperatorReadiness.keyFields.summary.executionPackRowsWithSafeSubmissionFileIdentities = 6
    ledger.evidence.r9OwnerEvidenceOperatorReadiness.keyFields.summary.submissionPacketsWithSafeFileIdentities = 6
  }, 'Latest r9-open-gates-readiness artifact failed strict selection'))

  cases.push(selfTestThrowsCase('source ledger missing operator closure-review decision boundary', ({ ledger }) => {
    delete ledger.assertions.ownerEvidenceOperatorReadinessRequiresIndependentClosureReviewDecision
    delete ledger.evidence.r9OwnerEvidenceOperatorReadiness.keyFields.assertions.executionPackRequiresIndependentClosureReviewDecision
    delete ledger.evidence.r9OwnerEvidenceOperatorReadiness.keyFields.assertions.executionPackUsesSafeClosureReviewDecisionFileIdentities
    ledger.evidence.r9OwnerEvidenceOperatorReadiness.keyFields.summary.executionPackRowsWithClosureReviewDecisionBoundary = 6
    ledger.evidence.r9OwnerEvidenceOperatorReadiness.keyFields.summary.submissionPacketsWithClosureReviewDecisionBoundary = 6
    ledger.evidence.r9OwnerEvidenceOperatorReadiness.keyFields.summary.closureReviewDecisionFileCount = 6
    ledger.evidence.r9OwnerEvidenceOperatorReadiness.keyFields.summary.closureReviewDecisionUniqueFileNameCount = 6
    ledger.evidence.r9OwnerEvidenceOperatorReadiness.keyFields.summary.executionPackRowsWithSafeClosureReviewDecisionFileIdentity = 6
    ledger.evidence.r9OwnerEvidenceOperatorReadiness.keyFields.summary.submissionPacketsWithSafeClosureReviewDecisionFileIdentity = 6
  }, 'Latest r9-open-gates-readiness artifact failed strict selection'))

  cases.push(selfTestThrowsCase('source ledger must mirror doc-pointer operator execution-pack rows', ({ ledger }) => {
    ledger.evidence.r9DocPointerSync.keyFields.ownerEvidenceOperatorReadinessRow.operatorExecutionPackRowsMirrored = false
    ledger.evidence.r9DocPointerSync.keyFields.finalReadinessRow.operatorExecutionPackRows.canonicalGateBindingsMirrored = false
  }, 'Latest r9-open-gates-readiness artifact failed strict selection'))

  cases.push(selfTestThrowsCase('source ledger completion guard must mirror owner evidence summary', ({ ledger }) => {
    ledger.completionGuard.missingOwnerActionCount = 0
  }, 'Latest r9-open-gates-readiness artifact failed strict selection'))

  cases.push(selfTestCase('source ledger open gate set drift', ({ ledger }) => {
    ledger.completionGuard.openGateIds = REQUIRED_OPEN_GATE_IDS.slice(1)
    ledger.completionGuard.openGateCount = ledger.completionGuard.openGateIds.length
    ledger.gates = ledger.gates.filter(gate => ledger.completionGuard.openGateIds.includes(gate.id))
  }, ['canonicalOpenGateSet']))

  cases.push(selfTestCase('source ledger references unknown open gate', ({ ledger }) => {
    ledger.completionGuard.openGateIds = [...REQUIRED_OPEN_GATE_IDS.slice(0, -1), 'ASSERT_UNKNOWN_EXTERNAL_GATE']
    ledger.gates = ledger.gates.filter(gate => ledger.completionGuard.openGateIds.includes(gate.id))
    ledger.gates.push({
      id: 'ASSERT_UNKNOWN_EXTERNAL_GATE',
      title: 'unknown gate',
      area: 'self-test',
      status: 'open',
      productGateClosed: false,
      evidenceArtifactIds: ['unknown-evidence'],
      closeRequirement: 'unknown close requirement'
    })
  }, ['canonicalOpenGateSet', 'everyOpenGateHasActionProfile', 'everyActionMatchesRequiredFlags']))

  cases.push(selfTestCase('source ledger missing gate rows', ({ ledger }) => {
    ledger.gates = []
  }, ['actionCountMatchesOpenGateCount', 'actionIdSetMatchesOpenGateSet']))

  cases.push(selfTestCase('source ledger action id drift is rejected', ({ ledger }) => {
    const gate = ledger.gates.find(item => item.id === 'ASSERT_CONTENT_PROGRESS')
    gate.id = 'TASKMGR_SIDE_BY_SIDE_MANUAL_RECORDING'
  }, ['actionIdSetMatchesOpenGateSet']))

  cases.push(selfTestCase('action profile flag drift is rejected', ({ actionProfiles }) => {
    actionProfiles.ASSERT_CONTENT_PROGRESS.requiresAuthBackedCli = false
  }, ['everyActionMatchesRequiredFlags']))

  cases.push(selfTestCase('sensitive action profile must carry forbidden commands', ({ actionProfiles }) => {
    actionProfiles.ASSERT_CONTENT_PROGRESS.defaultForbiddenCommands = []
  }, ['explicitConsentBoundariesRecorded']))

  cases.push(selfTestCase('sensitive action profile forbidden command identity drift is rejected', ({ actionProfiles }) => {
    actionProfiles.ASSERT_CONTENT_PROGRESS.defaultForbiddenCommands = ['pnpm dev']
  }, ['actionDefaultForbiddenCommandIdentitiesCurrent']))

  cases.push(selfTestCase('action profile commands cannot be omitted or left as live placeholders', ({ actionProfiles }) => {
    actionProfiles.ASSERT_CONTENT_PROGRESS.safePreflightCommand = ''
    actionProfiles.ASSERT_CONTENT_PROGRESS.nextEvidenceCommand = '<auth-backed progress command>'
  }, [
    'everyActionHasSafePreflight',
    'everyActionHasExecutableNextEvidenceCommand',
    'actionSafePreflightCommandIdentitiesCurrent'
  ]))

  cases.push(selfTestCase('Claude safe preflight must stay preflight-only', ({ actionProfiles }) => {
    actionProfiles['bench:p4.2-b:acceptance'].safePreflightCommand = 'pnpm verify:claude-completion-readiness -- --include-print-diagnostics'
  }, ['actionSafePreflightCommandIdentitiesCurrent']))

  cases.push(selfTestCase('ledger close text cannot claim completion', ({ ledger }) => {
    const gate = ledger.gates.find(item => item.id === 'ASSERT_NO_STARTUP_FALSE_COMPLETE')
    gate.closeRequirement = 'readyToClaimR9Complete=true after this action'
  }, ['noActionClaimsCompletion']))

  const summary = {
    caseCount: cases.length,
    failedCaseCount: 0,
    cases
  }
  if (!quiet) console.log('R9 open-gate action dossier self-test passed.')
  return summary
}

function main() {
  const args = parseArguments(process.argv.slice(2))
  if (args.selfTest) {
    runSelfTest()
    return
  }

  const reportDir = join(rootDir, 'artifacts', 'r9-open-gate-action-dossier')
  mkdirSync(reportDir, { recursive: true })
  const reportPath = args.reportPath ?? join(reportDir, `${timestampForFile()}-r9-open-gate-action-dossier.json`)
  const selfTest = runSelfTest({ quiet: true })
  const report = buildActionDossierReport({ selfTest })
  const writeResult = writeActionDossierReport(reportPath, report)

  if (!report.allPassed) {
    const preservationNote = writeResult.preservedCanonical
      ? `; preserved canonical final report at ${writeResult.canonicalPath}`
      : ''
    console.error(`[DevHub][R9OpenGateActionDossier] Proof failed: ${writeResult.reportPath}${preservationNote}`)
    console.error(JSON.stringify(report.assertions, null, 2))
    process.exit(1)
  }

  console.log(`[DevHub][R9OpenGateActionDossier] Proof complete: ${writeResult.reportPath}`)
  console.log(JSON.stringify({
    sourceLedger: report.sourceLedger.path,
    actionSummary: report.actionSummary,
    selfTest: report.selfTest
      ? {
          caseCount: report.selfTest.caseCount,
          failedCaseCount: report.selfTest.failedCaseCount
        }
      : null
  }, null, 2))
}

main()
