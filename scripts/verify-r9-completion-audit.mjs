import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const rootDir = resolve(__dirname, '..')
const artifactsDir = join(rootDir, 'artifacts')
const CURRENT_READINESS_REFRESH_PATH = 'artifacts/r9-open-gates-readiness/2026-06-09-r9-open-gates-readiness-open-gate-contract-sync-refresh.json'
const CURRENT_ACTION_DOSSIER_PATH = 'artifacts/r9-open-gate-action-dossier/2026-06-09-r9-open-gate-action-dossier-open-gate-contract-sync-final.json'
const CURRENT_COMPLETION_AUDIT_FINAL_FILE_NAME = '2026-06-09-r9-completion-audit-open-gate-contract-sync-after-final-readiness.json'
const SCHEMA_VERSION = 'devhub-r9-completion-audit-v1'
const PROOF_KIND = 'r9-completion-audit'
const CURRENT_READINESS_LEDGER_SELECTION_STRATEGY = 'current-open-gate-contract-sync-refresh-json'
const CURRENT_ACTION_DOSSIER_SELECTION_STRATEGY = 'current-open-gate-contract-sync-final-json'
const FALLBACK_SELECTION_STRATEGY = 'latest-strict-json'

const REQUIRED_OPEN_GATE_IDS = [
  'ASSERT_NO_TELEMETRY',
  'bench:p4.2-b:acceptance',
  'ASSERT_NO_STARTUP_FALSE_COMPLETE',
  'ASSERT_CONTENT_PROGRESS',
  'TASKMGR_SIDE_BY_SIDE_MANUAL_RECORDING',
  'WINDOWS_TERMINAL_CONPTY_CROSS_VERSION',
  'PDH_NATURALLY_AFFECTED_HOST_PROOF'
]
const REQUIRED_OWNER_ACTION_IDS = [
  'R9-ACTION-ADMIN-ZERO-EGRESS-CAPTURE',
  'R9-ACTION-CLAUDE-COMPLETION-THEN-30MIN-ORACLE',
  'R9-ACTION-AI-CLI-120S-LIVE-MATRIX',
  'R9-ACTION-AUTH-BACKED-30S-CONTENT-PROGRESS',
  'R9-ACTION-TASKMGR-SIDE-BY-SIDE-RECORDING',
  'R9-ACTION-WT-CONPTY-CROSS-VERSION-MATRIX',
  'R9-ACTION-PDH-NATURALLY-AFFECTED-HOST'
]
const MIN_READINESS_SELF_TEST_CASE_COUNT = 93
const MIN_ACTION_DOSSIER_SELF_TEST_CASE_COUNT = 33
const OPERATOR_READINESS_SELF_TEST_CASE_COUNT = 32
const OPERATOR_SUBMISSION_PACKET_TEMPLATE_BINDING_COUNT = 8
const OPERATOR_TEMPLATE_BOUND_ROW_COUNT = 7
const OPERATOR_SUBMISSION_PACKET_FILE_COUNT = 8
const OPERATOR_REQUIRED_SEMANTIC_RULE_COUNT = 42

const REQUIRED_ACTION_FLAGS = {
  ASSERT_NO_TELEMETRY: {
    requiresAdministrator: true,
    requiresPnpmDev: true
  },
  'bench:p4.2-b:acceptance': {
    requiresAuthBackedCli: true
  },
  ASSERT_NO_STARTUP_FALSE_COMPLETE: {
    requiresVisibleTerminal: true,
    requiresAuthBackedCli: true
  },
  ASSERT_CONTENT_PROGRESS: {
    requiresVisibleTerminal: true,
    requiresAuthBackedCli: true
  },
  TASKMGR_SIDE_BY_SIDE_MANUAL_RECORDING: {
    requiresManualRecording: true
  },
  WINDOWS_TERMINAL_CONPTY_CROSS_VERSION: {
    requiresVisibleTerminal: true,
    requiresMultiHostMatrix: true
  },
  PDH_NATURALLY_AFFECTED_HOST_PROOF: {
    requiresMultiHostMatrix: true
  }
}
const R9_AI_LIVE_EVIDENCE_COMMAND = 'DEVHUB_ALLOW_VISIBLE_TERMINAL_BENCH=1 DEVHUB_R9_AI_LIVE_EVIDENCE_BENCH=1 pnpm bench:r9-ai-live-evidence'

const REQUIRED_ACTION_DEFAULT_FORBIDDEN_COMMANDS = {
  ASSERT_NO_TELEMETRY: ['pnpm dev', 'pnpm check:zero-egress-capture'],
  'bench:p4.2-b:acceptance': ['pnpm bench:p4.2-b:acceptance'],
  ASSERT_NO_STARTUP_FALSE_COMPLETE: [
    R9_AI_LIVE_EVIDENCE_COMMAND,
    'pnpm verify:request-continue-fresh-launch -- --open-terminal-ok'
  ],
  ASSERT_CONTENT_PROGRESS: [R9_AI_LIVE_EVIDENCE_COMMAND],
  TASKMGR_SIDE_BY_SIDE_MANUAL_RECORDING: [],
  WINDOWS_TERMINAL_CONPTY_CROSS_VERSION: ['DEVHUB_ALLOW_VISIBLE_TERMINAL_BENCH=1 ...'],
  PDH_NATURALLY_AFFECTED_HOST_PROOF: []
}
const REQUIRED_ACTION_SAFE_PREFLIGHT_COMMANDS = {
  ASSERT_NO_TELEMETRY: 'node ./scripts/verify-zero-egress-capture.mjs --preflight --report <path>',
  'bench:p4.2-b:acceptance': 'pnpm verify:claude-completion-readiness -- --preflight-only',
  ASSERT_NO_STARTUP_FALSE_COMPLETE: 'pnpm verify:r9-real-cli-readiness',
  ASSERT_CONTENT_PROGRESS: 'pnpm verify:r9-real-cli-readiness',
  TASKMGR_SIDE_BY_SIDE_MANUAL_RECORDING: 'pnpm verify:taskmgr-parity',
  WINDOWS_TERMINAL_CONPTY_CROSS_VERSION: 'pnpm verify:visible-terminal-consent',
  PDH_NATURALLY_AFFECTED_HOST_PROOF: 'DEVHUB_PDH_CPU_FALLBACK_BENCH=1 pnpm exec vitest run src/main/services/monitor/SystemMetricsCollector.pdh-fallback-bench.test.ts --pool=forks --maxWorkers=1'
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

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, 'utf8'))
}

function sha256File(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex')
}

function listJsonArtifacts(category, artifactRoot = artifactsDir) {
  const dir = join(artifactRoot, category)
  if (!existsSync(dir)) return []

  return readdirSync(dir)
    .filter(fileName => fileName.endsWith('.json') && !isFailedSidecarFileName(fileName))
    .map(fileName => {
      const filePath = join(dir, fileName)
      const stat = statSync(filePath)
      return { fileName, filePath, mtimeMs: stat.mtimeMs, sizeBytes: stat.size }
    })
    .sort((left, right) => bsort(left, right))
}

function isFailedSidecarFileName(fileName) {
  return /\.failed-[^/\\]+\.json$/u.test(fileName)
}

function bsort(left, right) {
  return right.mtimeMs - left.mtimeMs
}

function selectLatest(category, predicate, artifactRoot = artifactsDir, expectedRelativePath = null) {
  const parseErrors = []
  const expectedFileName = expectedRelativePath === null ? null : expectedRelativePath.split('/').at(-1)
  const selectionStrategy = inputSelectionStrategy(category, expectedRelativePath)
  const candidates = listJsonArtifacts(category, artifactRoot)
    .filter(candidate => expectedFileName === null || candidate.fileName === expectedFileName)
  for (const candidate of candidates) {
    try {
      const json = readJson(candidate.filePath)
      const predicatePassed = predicate(json)
      return {
        found: true,
        predicatePassed,
        path: relativeArtifactPath(candidate.filePath, artifactRoot),
        fileName: candidate.fileName,
        selectionStrategy,
        expectedPath: expectedRelativePath,
        mtime: new Date(candidate.mtimeMs).toISOString(),
        sizeBytes: candidate.sizeBytes,
        sha256: sha256File(candidate.filePath),
        allPassed: json?.allPassed === true && predicatePassed,
        json
      }
    } catch (error) {
      parseErrors.push({
        path: relativeArtifactPath(candidate.filePath, artifactRoot),
        error: error instanceof Error ? error.message : String(error)
      })
    }
  }

  return {
    found: false,
    path: null,
    fileName: null,
    selectionStrategy,
    expectedPath: expectedRelativePath,
    mtime: null,
    sizeBytes: null,
    sha256: null,
    allPassed: false,
    predicatePassed: false,
    json: null,
    parseErrors
  }
}

function inputSelectionStrategy(category, expectedRelativePath) {
  if (expectedRelativePath === null) return FALLBACK_SELECTION_STRATEGY
  if (category === 'r9-open-gates-readiness') return CURRENT_READINESS_LEDGER_SELECTION_STRATEGY
  if (category === 'r9-open-gate-action-dossier') return CURRENT_ACTION_DOSSIER_SELECTION_STRATEGY
  return `current-${category}-json`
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

function readinessLedgerRefreshBootstrapAllowed(expectedLedgerPath) {
  return process.env.DEVHUB_R9_FINAL_READINESS_REFRESH_IN_PROGRESS === '1' &&
    expectedLedgerPath === CURRENT_READINESS_REFRESH_PATH
}

function sameStringSet(actual, expected) {
  if (!Array.isArray(actual) || actual.length !== expected.length) return false
  const actualSet = new Set(actual)
  return expected.every(item => actualSet.has(item))
}

function sortedUnique(values) {
  return [...new Set(values)].sort()
}

function readinessLedgerSelfTestPassed(json) {
  return json?.selfTest?.caseCount >= MIN_READINESS_SELF_TEST_CASE_COUNT &&
    json?.selfTest?.failedCaseCount === 0
}

function sameStringMembers(actual, expected) {
  if (!Array.isArray(actual) || actual.length !== expected.length) return false
  const actualSet = new Set(actual)
  return expected.every(item => actualSet.has(item))
}

function ledgerHasCoverageAwareOwnerEvidence(json) {
  const keyFields = json?.evidence?.r9OwnerEvidenceSubmissions?.keyFields
  const allSubmitted = keyFields?.allRequiredKindsSubmittedOwnerActionIds
  const missing = keyFields?.missingRequiredEvidenceOwnerActionIds
  return json?.assertions?.ownerEvidenceSubmissionsCoverageAware === true &&
    json?.assertions?.ownerEvidenceSubmissionsNotMisclassifiedAsGateClosure === true &&
    keyFields?.coverageRowCount === REQUIRED_OWNER_ACTION_IDS.length &&
    Array.isArray(allSubmitted) &&
    Array.isArray(missing) &&
    allSubmitted.every(id => REQUIRED_OWNER_ACTION_IDS.includes(id)) &&
    missing.every(id => REQUIRED_OWNER_ACTION_IDS.includes(id)) &&
    sameStringMembers([...allSubmitted, ...missing], REQUIRED_OWNER_ACTION_IDS) &&
    Array.isArray(keyFields?.coverageStatuses) &&
    keyFields.coverageStatuses.length === REQUIRED_OWNER_ACTION_IDS.length &&
    keyFields.coverageStatuses.every(row =>
      REQUIRED_OWNER_ACTION_IDS.includes(row?.ownerActionId) &&
      REQUIRED_OPEN_GATE_IDS.includes(row?.gateId) &&
      row?.productGateClosed === false &&
      ['all-required-kinds-submitted', 'missing-required-kinds'].includes(row?.status) &&
      Array.isArray(row?.missingRawEvidenceKinds) &&
      Array.isArray(row?.acceptedRawEvidenceKinds)
    )
}

function ledgerHasSemanticOwnerEvidence(json) {
  return ledgerHasCoverageAwareOwnerEvidence(json) &&
    json?.assertions?.ownerEvidenceSubmissionsBoundaryPassed === true &&
    json?.assertions?.ownerEvidenceSubmissionsCoverageAware === true &&
    json?.assertions?.ownerEvidenceSubmissionsNotMisclassifiedAsGateClosure === true &&
    json?.evidence?.r9OwnerEvidenceSubmissions?.keyFields?.assertions?.acceptedSubmissionsHaveSemanticRawEvidence === true &&
    json?.evidence?.r9OwnerEvidenceSubmissions?.keyFields?.assertions?.templateFilesCarrySemanticReviewGuidance === true
}

function ledgerHasTimestampOrderedOwnerEvidence(json) {
  return ledgerHasSemanticOwnerEvidence(json) &&
    json?.evidence?.r9OwnerEvidenceSubmissions?.keyFields?.assertions?.acceptedSubmissionsHaveNoTemplatePlaceholders === true &&
    json?.evidence?.r9OwnerEvidenceSubmissions?.keyFields?.assertions?.acceptedSubmissionsHaveTimestampOrderedEvidence === true
}

function ledgerHasCurrentRevisionOwnerEvidence(json) {
  return ledgerHasTimestampOrderedOwnerEvidence(json) &&
    json?.evidence?.r9OwnerEvidenceSubmissions?.keyFields?.assertions?.acceptedSubmissionsMatchCurrentRevision === true
}

function ledgerHasPlannedFileIdentityOwnerEvidence(json) {
  const keyFields = json?.evidence?.r9OwnerEvidenceSubmissions?.keyFields
  const summary = keyFields?.submissionSummary
  return ledgerHasCurrentRevisionOwnerEvidence(json) &&
    keyFields?.assertions?.submissionsUsePlannedFileIdentities === true &&
    keyFields?.assertions?.acceptedSubmissionsMatchPlannedFileIdentities === true &&
    Number.isInteger(summary?.plannedFileIdentityMatchedSubmissionCount) &&
    Number.isInteger(summary?.schemaAcceptedSubmissionsWithPlannedFileIdentities) &&
    Number.isInteger(summary?.acceptedSubmissionsWithPlannedFileIdentities) &&
    summary.plannedFileIdentityMatchedSubmissionCount === summary.discoveredSubmissionCount &&
    summary.schemaAcceptedSubmissionsWithPlannedFileIdentities === summary.schemaAcceptedSubmissionCount &&
    summary.acceptedSubmissionsWithPlannedFileIdentities === summary.acceptedSubmissionCount
}

function ledgerHasOperatorReadinessTemplateBindings(json) {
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

function ledgerHasOperatorReadinessSemanticRules(json) {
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

function ledgerHasOperatorReadinessForbiddenCommandQuarantine(json) {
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

function ledgerHasOperatorReadinessSafeSubmissionFileIdentities(json) {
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

function ledgerHasOperatorReadinessClosureReviewDecision(json) {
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

function ledgerHasDocPointerOperatorExecutionPackMirrors(json) {
  const keyFields = json?.evidence?.r9DocPointerSync?.keyFields
  return json?.assertions?.docPointerSyncGuardPassed === true &&
    keyFields?.ownerEvidenceOperatorReadinessRow?.operatorExecutionPackRowsMirrored === true &&
    keyFields?.ownerEvidenceOperatorReadinessRow?.operatorExecutionPackRows?.canonicalGateBindingsMirrored === true &&
    keyFields?.finalReadinessRow?.operatorExecutionPackRowsMirrored === true &&
    keyFields?.finalReadinessRow?.operatorExecutionPackRows?.canonicalGateBindingsMirrored === true
}

function ledgerHasOwnerEvidenceClosureContract(json) {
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
    sameStringSet(guard?.closureReadyOwnerActionIds, contract.closureReadyOwnerActionIds) &&
    sameStringSet(guard?.closureReadyGateIds, contract.closureReadyGateIds)
}

function ledgerOpenGateSetMatchesClosureContract(json) {
  if (!ledgerHasOwnerEvidenceClosureContract(json)) return false
  const closedGateIds = json.completionGuard.closureReadyGateIds
  const expectedOpenGateIds = REQUIRED_OPEN_GATE_IDS.filter(gateId => !closedGateIds.includes(gateId))
  return sameStringSet(json?.completionGuard?.openGateIds, expectedOpenGateIds) &&
    json?.completionGuard?.openGateCount === expectedOpenGateIds.length &&
    json?.readyToClaimR9Complete === (expectedOpenGateIds.length === 0) &&
    json?.completionGuard?.allClosed === (expectedOpenGateIds.length === 0)
}

function actionDossierOpenGateSetMatchesClosureContract(json) {
  const guard = json?.sourceLedger?.completionGuard
  const closedGateIds = Array.isArray(guard?.closureReadyGateIds) ? guard.closureReadyGateIds : []
  const expectedOpenGateIds = REQUIRED_OPEN_GATE_IDS.filter(gateId => !closedGateIds.includes(gateId))
  return json?.assertions?.sourceLedgerOwnerEvidenceClosureContractRequired === true &&
    sameStringSet(json?.sourceLedger?.openGateIds, expectedOpenGateIds) &&
    json?.sourceLedger?.openGateCount === expectedOpenGateIds.length &&
    json?.actionSummary?.actionCount === expectedOpenGateIds.length &&
    sameStringSet((json?.actions ?? []).map(action => action?.id), expectedOpenGateIds)
}

function ledgerCompletionGuardMirrorsOwnerEvidenceSummary(json) {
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
    sameStringMembers(guard.allRequiredKindsSubmittedOwnerActionIds, allSubmitted) &&
    sameStringMembers(guard.missingOwnerActionIds, missing) &&
    sameStringMembers(guard.closureReadyOwnerActionIds, keyFields?.closureReviewDecisionContract?.closureReadyOwnerActionIds ?? []) &&
    sameStringMembers(guard.closureReadyGateIds, keyFields?.closureReviewDecisionContract?.closureReadyGateIds ?? []) &&
    sameStringMembers([...allSubmitted, ...missing], REQUIRED_OWNER_ACTION_IDS)
}

function allRequiredFlagsMatch(actions) {
  return actions.every(action => {
    const expectedFlags = REQUIRED_ACTION_FLAGS[action.id]
    if (!expectedFlags) return false
    return Object.entries(expectedFlags).every(([key, value]) => action[key] === value)
  })
}

function hasForbiddenCommandForSensitiveActions(actions) {
  return actions
    .filter(action => action.requiresAdministrator || action.requiresVisibleTerminal || action.requiresPnpmDev)
    .every(action => Array.isArray(action.defaultForbiddenCommands) && action.defaultForbiddenCommands.length > 0)
}

function actionDefaultForbiddenCommandIdentitiesCurrent(actions) {
  return actions.every(action => {
    const expected = REQUIRED_ACTION_DEFAULT_FORBIDDEN_COMMANDS[action.id]
    return Array.isArray(expected) && sameStringSet(action.defaultForbiddenCommands, expected)
  })
}

function actionSafePreflightCommandIdentitiesCurrent(actions) {
  return actions.every(action => action.safePreflightCommand === REQUIRED_ACTION_SAFE_PREFLIGHT_COMMANDS[action.id])
}

function buildCompletionAuditReport({
  artifactRoot = artifactsDir,
  generatedAt = new Date(),
  expectedLedgerPath = resolve(artifactRoot) === resolve(artifactsDir) ? CURRENT_READINESS_REFRESH_PATH : null,
  expectedActionDossierPath = resolve(artifactRoot) === resolve(artifactsDir) ? CURRENT_ACTION_DOSSIER_PATH : null
} = {}) {
  const ledgerRefreshBootstrapAllowed = readinessLedgerRefreshBootstrapAllowed(expectedLedgerPath)
  const latestLedger = selectLatest('r9-open-gates-readiness', json =>
    json?.schemaVersion === 'devhub-r9-open-gates-readiness-v1' &&
    json?.allPassed === true &&
    readinessLedgerSelfTestPassed(json) &&
    ledgerHasPlannedFileIdentityOwnerEvidence(json) &&
    ledgerHasOperatorReadinessTemplateBindings(json) &&
    ledgerHasOperatorReadinessSemanticRules(json) &&
    ledgerHasOperatorReadinessForbiddenCommandQuarantine(json) &&
    ledgerHasOperatorReadinessSafeSubmissionFileIdentities(json) &&
    ledgerHasOperatorReadinessClosureReviewDecision(json) &&
    ledgerHasOwnerEvidenceClosureContract(json) &&
    (ledgerRefreshBootstrapAllowed || ledgerHasDocPointerOperatorExecutionPackMirrors(json)) &&
    ledgerCompletionGuardMirrorsOwnerEvidenceSummary(json) &&
    ledgerOpenGateSetMatchesClosureContract(json),
  artifactRoot,
  expectedLedgerPath)

  const latestActionDossier = selectLatest('r9-open-gate-action-dossier', json =>
    json?.schemaVersion === 'devhub-r9-open-gate-action-dossier-v1' &&
    json?.allPassed === true &&
    actionDossierOpenGateSetMatchesClosureContract(json) &&
    json?.assertions?.sourceLedgerCurrentRevisionOwnerEvidenceRequired === true &&
    json?.assertions?.sourceLedgerPlannedOwnerEvidenceFileIdentitiesRequired === true &&
    json?.assertions?.sourceLedgerOperatorReadinessTemplateBindingsRequired === true &&
    json?.assertions?.sourceLedgerOperatorReadinessSemanticRulesRequired === true &&
    json?.assertions?.sourceLedgerOperatorReadinessForbiddenCommandQuarantineRequired === true &&
    json?.assertions?.sourceLedgerOperatorReadinessSafeSubmissionFileIdentitiesRequired === true &&
    json?.assertions?.sourceLedgerOperatorReadinessClosureReviewDecisionRequired === true &&
    json?.assertions?.sourceLedgerOwnerEvidenceClosureContractRequired === true &&
    json?.assertions?.sourceLedgerDocPointerOperatorExecutionPackMirrorsRequired === true &&
    json?.assertions?.actionSafePreflightCommandIdentitiesCurrent === true &&
    json?.actionSummary?.actionsWithCurrentSafePreflightCommandIdentities === json?.actionSummary?.actionCount &&
    json?.assertions?.actionDefaultForbiddenCommandIdentitiesCurrent === true &&
    json?.assertions?.sourceLedgerCompletionGuardMirrorsOwnerEvidenceSummary === true &&
    json?.selfTest?.caseCount >= MIN_ACTION_DOSSIER_SELF_TEST_CASE_COUNT &&
    json?.selfTest?.failedCaseCount === 0,
  artifactRoot,
  expectedActionDossierPath)

  const ledger = latestLedger.json
  const dossier = latestActionDossier.json
  const gates = Array.isArray(ledger?.gates) ? ledger.gates : []
  const closedGates = gates.filter(gate => gate.productGateClosed === true)
  const openGates = gates.filter(gate => gate.productGateClosed !== true)
  const openGateIds = sortedUnique(openGates.map(gate => gate.id))
  const actions = Array.isArray(dossier?.actions) ? dossier.actions : []

  const assertions = {
    latestLedgerFound: latestLedger.found === true && latestLedger.predicatePassed === true,
    latestActionDossierFound: latestActionDossier.found === true && latestActionDossier.predicatePassed === true,
    latestLedgerSelectionStrategyBound:
      latestLedger.selectionStrategy === inputSelectionStrategy('r9-open-gates-readiness', expectedLedgerPath),
    latestActionDossierSelectionStrategyBound:
      latestActionDossier.selectionStrategy === inputSelectionStrategy('r9-open-gate-action-dossier', expectedActionDossierPath),
    latestLedgerCanonicalPathBound: canonicalPathMatches(latestLedger.path, expectedLedgerPath),
    latestActionDossierCanonicalPathBound: canonicalPathMatches(latestActionDossier.path, expectedActionDossierPath),
    latestActionDossierSourceLedgerCanonicalPathBound: canonicalPathMatches(dossier?.sourceLedger?.path, expectedLedgerPath),
    latestLedgerSelfTestPassed: readinessLedgerSelfTestPassed(ledger),
    latestLedgerHasCoverageAwareOwnerEvidence: ledgerHasCoverageAwareOwnerEvidence(ledger),
    latestLedgerHasSemanticOwnerEvidence: ledgerHasSemanticOwnerEvidence(ledger),
    latestLedgerHasTimestampOrderedOwnerEvidence: ledgerHasTimestampOrderedOwnerEvidence(ledger),
    latestLedgerHasCurrentRevisionOwnerEvidence: ledgerHasCurrentRevisionOwnerEvidence(ledger),
    latestLedgerHasPlannedOwnerEvidenceFileIdentities: ledgerHasPlannedFileIdentityOwnerEvidence(ledger),
    latestLedgerHasOperatorReadinessTemplateBindings: ledgerHasOperatorReadinessTemplateBindings(ledger),
    latestLedgerHasOperatorReadinessSemanticRules: ledgerHasOperatorReadinessSemanticRules(ledger),
    latestLedgerHasOperatorReadinessForbiddenCommandQuarantine:
      ledgerHasOperatorReadinessForbiddenCommandQuarantine(ledger),
    latestLedgerHasOperatorReadinessSafeSubmissionFileIdentities:
      ledgerHasOperatorReadinessSafeSubmissionFileIdentities(ledger),
    latestLedgerHasOperatorReadinessClosureReviewDecision:
      ledgerHasOperatorReadinessClosureReviewDecision(ledger),
    latestLedgerHasOwnerEvidenceClosureContract:
      ledgerHasOwnerEvidenceClosureContract(ledger),
    latestLedgerHasDocPointerOperatorExecutionPackMirrors:
      ledgerRefreshBootstrapAllowed || ledgerHasDocPointerOperatorExecutionPackMirrors(ledger),
    latestLedgerCompletionGuardMirrorsOwnerEvidenceSummary: ledgerCompletionGuardMirrorsOwnerEvidenceSummary(ledger),
    ledgerRejectsCompletion: ledgerOpenGateSetMatchesClosureContract(ledger),
    canonicalOpenGateSet: ledgerOpenGateSetMatchesClosureContract(ledger),
    everyOpenGateIsProductOpen: openGates.length === ledger.completionGuard.openGateCount &&
      openGates.every(gate => ledger.completionGuard.openGateIds.includes(gate.id) && gate.productGateClosed === false),
    everyClosedMachineGateHasEvidence: closedGates.length > 0 &&
      closedGates.every(gate => Array.isArray(gate.evidenceArtifactIds) && gate.evidenceArtifactIds.length > 0),
    actionDossierMatchesOpenGateSet: sameStringSet(actions.map(action => action.id), ledger.completionGuard.openGateIds),
    actionDossierSourceStillIncomplete: dossier?.sourceLedger?.readyToClaimR9Complete
      ? dossier?.sourceLedger?.openGateCount === 0
      : dossier?.sourceLedger?.openGateCount > 0,
    actionDossierSelfTestPassed: dossier?.selfTest?.caseCount >= MIN_ACTION_DOSSIER_SELF_TEST_CASE_COUNT &&
      dossier?.selfTest?.failedCaseCount === 0,
    actionDossierRequiresCompletionGuardOwnerEvidenceMirror:
      dossier?.assertions?.sourceLedgerCompletionGuardMirrorsOwnerEvidenceSummary === true,
    actionDossierRequiresPlannedOwnerEvidenceFileIdentities:
      dossier?.assertions?.sourceLedgerPlannedOwnerEvidenceFileIdentitiesRequired === true,
    actionDossierRequiresOperatorReadinessTemplateBindings:
      dossier?.assertions?.sourceLedgerOperatorReadinessTemplateBindingsRequired === true,
    actionDossierRequiresOperatorReadinessSemanticRules:
      dossier?.assertions?.sourceLedgerOperatorReadinessSemanticRulesRequired === true,
    actionDossierRequiresOperatorReadinessForbiddenCommandQuarantine:
      dossier?.assertions?.sourceLedgerOperatorReadinessForbiddenCommandQuarantineRequired === true,
    actionDossierRequiresOperatorReadinessSafeSubmissionFileIdentities:
      dossier?.assertions?.sourceLedgerOperatorReadinessSafeSubmissionFileIdentitiesRequired === true,
    actionDossierRequiresOperatorReadinessClosureReviewDecision:
      dossier?.assertions?.sourceLedgerOperatorReadinessClosureReviewDecisionRequired === true,
    actionDossierRequiresOwnerEvidenceClosureContract:
      dossier?.assertions?.sourceLedgerOwnerEvidenceClosureContractRequired === true,
    actionDossierRequiresDocPointerOperatorExecutionPackMirrors:
      dossier?.assertions?.sourceLedgerDocPointerOperatorExecutionPackMirrorsRequired === true,
    actionDossierRequiresActionSafePreflightCommandIdentities:
      dossier?.assertions?.actionSafePreflightCommandIdentitiesCurrent === true,
    actionDossierRequiresActionForbiddenCommandIdentities:
      dossier?.assertions?.actionDefaultForbiddenCommandIdentitiesCurrent === true,
    actionFlagsMatchRequiredExternalConditions: allRequiredFlagsMatch(actions),
    sensitiveActionsCarryForbiddenCommands: hasForbiddenCommandForSensitiveActions(actions),
    actionDossierSafePreflightCommandIdentitiesCurrent: actionSafePreflightCommandIdentitiesCurrent(actions),
    actionDossierDefaultForbiddenCommandIdentitiesCurrent: actionDefaultForbiddenCommandIdentitiesCurrent(actions),
    noActionClaimsCompletion: actions.every(action => {
      const text = [
        action.requiredCondition,
        action.currentBoundary,
        action.ledgerCloseRequirement
      ].filter(Boolean).join(' ')
      return !/\b(productGateClosed|readyToClaimR9Complete|complete=true|completed=true)\b/i.test(text)
    })
  }

  return {
    schemaVersion: SCHEMA_VERSION,
    generatedAt: generatedAt.toISOString(),
    hostPlatform: process.platform,
    proofKind: PROOF_KIND,
    allPassed: Object.values(assertions).every(Boolean),
    latestLedger: latestLedger.found
      ? {
          path: latestLedger.path,
          expectedPath: latestLedger.expectedPath,
          selectionStrategy: latestLedger.selectionStrategy,
          mtime: latestLedger.mtime,
          sizeBytes: latestLedger.sizeBytes,
          sha256: latestLedger.sha256,
          predicatePassed: latestLedger.predicatePassed,
          readyToClaimR9Complete: ledger.readyToClaimR9Complete,
          completionGuard: ledger.completionGuard,
          ownerEvidence: ledger.evidence?.r9OwnerEvidenceSubmissions ?? null,
          ownerEvidenceOperatorReadiness: ledger.evidence?.r9OwnerEvidenceOperatorReadiness ?? null,
          docPointerSync: ledger.evidence?.r9DocPointerSync ?? null,
          selfTest: ledger.selfTest
        }
      : latestLedger,
    latestActionDossier: latestActionDossier.found
      ? {
          path: latestActionDossier.path,
          expectedPath: latestActionDossier.expectedPath,
          selectionStrategy: latestActionDossier.selectionStrategy,
          mtime: latestActionDossier.mtime,
          sizeBytes: latestActionDossier.sizeBytes,
          sha256: latestActionDossier.sha256,
          predicatePassed: latestActionDossier.predicatePassed,
          sourceLedger: dossier.sourceLedger,
          actionSummary: dossier.actionSummary,
          selfTest: dossier.selfTest
        }
      : latestActionDossier,
    audit: {
      requiredOpenGateIds: openGateIds,
      openGateIdsFromLedger: openGateIds,
      actionIdsFromDossier: sortedUnique(actions.map(action => action.id)),
      closedMachineGateIds: sortedUnique(closedGates.map(gate => gate.id)),
      requiredActionFlags: REQUIRED_ACTION_FLAGS
    },
    assertions,
    limitations: [
      'This audit only reads local artifacts and validates that R9 is still not claimable as complete.',
      'It does not start Electron, pnpm dev, Windows Terminal, live benches, network benches, or packet capture.',
      'A passing audit is false-completion protection, not product completion evidence.'
    ]
  }
}

function readJsonOrNull(filePath) {
  try {
    return existsSync(filePath) ? readJson(filePath) : null
  } catch {
    return null
  }
}

function canonicalCompletionAuditReportPath(artifactRoot = artifactsDir) {
  return join(artifactRoot, 'r9-completion-audit', CURRENT_COMPLETION_AUDIT_FINAL_FILE_NAME)
}

function failedCompletionAuditSidecarPath(reportPath) {
  return reportPath.endsWith('.json')
    ? reportPath.replace(/\.json$/u, `.failed-${timestampForFile()}.json`)
    : `${reportPath}.failed-${timestampForFile()}.json`
}

function writeJsonReport(reportPath, report, options = {}) {
  const artifactRoot = options.artifactRoot ?? artifactsDir
  const canonicalPath = canonicalCompletionAuditReportPath(artifactRoot)
  const existingCanonical = readJsonOrNull(canonicalPath)
  const preservedCanonical = !report.allPassed &&
    resolve(reportPath) === resolve(canonicalPath) &&
    existingCanonical?.schemaVersion === SCHEMA_VERSION &&
    existingCanonical?.proofKind === PROOF_KIND &&
    existingCanonical?.allPassed === true
  const path = preservedCanonical ? failedCompletionAuditSidecarPath(reportPath) : reportPath
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
  return {
    reportPath: path,
    canonicalPath,
    preservedCanonical
  }
}

function baseLedger() {
  return {
    schemaVersion: 'devhub-r9-open-gates-readiness-v1',
    allPassed: true,
    readyToClaimR9Complete: false,
    completionGuard: {
      allClosed: false,
      openGateCount: REQUIRED_OPEN_GATE_IDS.length,
      openGateIds: REQUIRED_OPEN_GATE_IDS,
      closedMachineGateCount: 1,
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
          coverageStatuses: REQUIRED_OWNER_ACTION_IDS.map((ownerActionId, index) => ({
            ownerActionId,
            gateId: REQUIRED_OPEN_GATE_IDS[index],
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
    gates: [
      ...REQUIRED_OPEN_GATE_IDS.map(id => ({
        id,
        productGateClosed: false,
        evidenceArtifactIds: []
      })),
      {
        id: 'R9_COMPLETION_AUDIT',
        productGateClosed: true,
        evidenceArtifactIds: ['r9-completion-audit']
      }
    ]
  }
}

function baseActionDossier() {
  return {
    schemaVersion: 'devhub-r9-open-gate-action-dossier-v1',
    allPassed: true,
    sourceLedger: {
      readyToClaimR9Complete: false,
      openGateCount: REQUIRED_OPEN_GATE_IDS.length,
      openGateIds: REQUIRED_OPEN_GATE_IDS,
      completionGuard: {
        allClosed: false,
        openGateCount: REQUIRED_OPEN_GATE_IDS.length,
        openGateIds: REQUIRED_OPEN_GATE_IDS,
        acceptedSubmissionCount: 0,
        allRequiredKindsSubmittedOwnerActionCount: 0,
        allRequiredKindsSubmittedOwnerActionIds: [],
        missingOwnerActionCount: REQUIRED_OWNER_ACTION_IDS.length,
        missingOwnerActionIds: REQUIRED_OWNER_ACTION_IDS,
        closureReadyOwnerActionCount: 0,
        closureReadyOwnerActionIds: [],
        closureReadyGateCount: 0,
        closureReadyGateIds: []
      },
      operatorReadiness: {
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
      docPointerSync: {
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
    actionSummary: {
      actionCount: REQUIRED_OPEN_GATE_IDS.length,
      actionsWithCurrentSafePreflightCommandIdentities: REQUIRED_OPEN_GATE_IDS.length
    },
    assertions: {
      sourceLedgerCurrentRevisionOwnerEvidenceRequired: true,
      sourceLedgerPlannedOwnerEvidenceFileIdentitiesRequired: true,
      sourceLedgerOperatorReadinessTemplateBindingsRequired: true,
      sourceLedgerOperatorReadinessSemanticRulesRequired: true,
      sourceLedgerOperatorReadinessForbiddenCommandQuarantineRequired: true,
      sourceLedgerOperatorReadinessSafeSubmissionFileIdentitiesRequired: true,
      sourceLedgerOperatorReadinessClosureReviewDecisionRequired: true,
      sourceLedgerOwnerEvidenceClosureContractRequired: true,
      sourceLedgerDocPointerOperatorExecutionPackMirrorsRequired: true,
      actionSafePreflightCommandIdentitiesCurrent: true,
      actionDefaultForbiddenCommandIdentitiesCurrent: true,
      sourceLedgerCompletionGuardMirrorsOwnerEvidenceSummary: true
    },
    selfTest: {
      caseCount: MIN_ACTION_DOSSIER_SELF_TEST_CASE_COUNT,
      failedCaseCount: 0
    },
    actions: REQUIRED_OPEN_GATE_IDS.map(id => ({
      id,
      ...REQUIRED_ACTION_FLAGS[id],
      safePreflightCommand: REQUIRED_ACTION_SAFE_PREFLIGHT_COMMANDS[id],
      defaultForbiddenCommands: REQUIRED_ACTION_DEFAULT_FORBIDDEN_COMMANDS[id],
      requiredCondition: `${id} external condition must be satisfied`,
      currentBoundary: `${id} remains open`,
      ledgerCloseRequirement: `${id} needs direct evidence before closure`
    }))
  }
}

function writeSelfTestArtifacts(artifactRoot, { ledger = baseLedger(), dossier = baseActionDossier() } = {}) {
  const ledgerDir = join(artifactRoot, 'r9-open-gates-readiness')
  const dossierDir = join(artifactRoot, 'r9-open-gate-action-dossier')
  mkdirSync(ledgerDir, { recursive: true })
  mkdirSync(dossierDir, { recursive: true })
  writeFileSync(join(ledgerDir, 'ledger.json'), `${JSON.stringify(ledger, null, 2)}\n`, 'utf8')
  writeFileSync(join(dossierDir, 'dossier.json'), `${JSON.stringify(dossier, null, 2)}\n`, 'utf8')
}

function writeJsonArtifact(artifactRoot, category, fileName, json) {
  const dir = join(artifactRoot, category)
  mkdirSync(dir, { recursive: true })
  const filePath = join(dir, fileName)
  writeFileSync(filePath, `${JSON.stringify(json, null, 2)}\n`, 'utf8')
  return filePath
}

function withTempArtifactRoot(callback) {
  const tempRoot = mkdtempSync(join(tmpdir(), 'devhub-r9-completion-audit-'))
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
    const dossier = baseActionDossier()
    mutate({ ledger, dossier })
    writeSelfTestArtifacts(artifactRoot, { ledger, dossier })
    const report = buildCompletionAuditReport({
      artifactRoot,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    assert.equal(report.allPassed, false, `${name} should fail the completion audit`)
    for (const assertionName of expectedFailedAssertions) {
      assert.equal(report.assertions[assertionName], false, `${name} should fail ${assertionName}`)
    }
  })
  return {
    name,
    expectedFailedAssertions
  }
}

function runSelfTest({ quiet = false } = {}) {
  const cases = []
  withTempArtifactRoot(artifactRoot => {
    writeSelfTestArtifacts(artifactRoot)
    const failedLedger = cloneJson(baseLedger())
    failedLedger.allPassed = false
    const failedActionDossier = cloneJson(baseActionDossier())
    failedActionDossier.allPassed = false
    const failedLedgerPath = writeJsonArtifact(
      artifactRoot,
      'r9-open-gates-readiness',
      'ledger.failed-2026-06-18T00-01-00-000Z.json',
      failedLedger
    )
    const failedActionDossierPath = writeJsonArtifact(
      artifactRoot,
      'r9-open-gate-action-dossier',
      'action-dossier.failed-2026-06-18T00-01-00-000Z.json',
      failedActionDossier
    )
    const failedSidecarMtime = new Date('2026-06-08T00:01:00.000Z')
    utimesSync(failedLedgerPath, failedSidecarMtime, failedSidecarMtime)
    utimesSync(failedActionDossierPath, failedSidecarMtime, failedSidecarMtime)
    const report = buildCompletionAuditReport({
      artifactRoot,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    assert.equal(report.allPassed, true, 'base self-test fixture should pass')
    assert.equal(report.latestLedger.path.endsWith('ledger.json'), true)
    assert.equal(report.latestActionDossier.path.endsWith('dossier.json'), true)
    assert.equal(report.latestLedger.selectionStrategy, FALLBACK_SELECTION_STRATEGY)
    assert.equal(report.latestActionDossier.selectionStrategy, FALLBACK_SELECTION_STRATEGY)
  })
  cases.push({
    name: 'base artifact set passes',
    expectedFailedAssertions: []
  })

  withTempArtifactRoot(artifactRoot => {
    const ledger = baseLedger()
    const dossier = baseActionDossier()
    const closedGateId = REQUIRED_OPEN_GATE_IDS[0]
    const closedOwnerActionId = REQUIRED_OWNER_ACTION_IDS[0]
    const remainingGateIds = REQUIRED_OPEN_GATE_IDS.slice(1)
    Object.assign(ledger.completionGuard, {
      openGateCount: remainingGateIds.length,
      openGateIds: remainingGateIds,
      closureReadyOwnerActionCount: 1,
      closureReadyOwnerActionIds: [closedOwnerActionId],
      closureReadyGateCount: 1,
      closureReadyGateIds: [closedGateId]
    })
    const closure = ledger.evidence.r9OwnerEvidenceSubmissions.keyFields.closureReviewDecisionContract
    Object.assign(closure, {
      decisionFileCount: 1,
      approvedDecisionCount: 1,
      closureReadyOwnerActionCount: 1,
      closureReadyOwnerActionIds: [closedOwnerActionId],
      closureReadyGateIds: [closedGateId]
    })
    const closedGate = ledger.gates.find(gate => gate.id === closedGateId)
    closedGate.productGateClosed = true
    closedGate.evidenceArtifactIds = ['r9-owner-evidence-submissions']
    dossier.sourceLedger.openGateCount = remainingGateIds.length
    dossier.sourceLedger.openGateIds = remainingGateIds
    dossier.sourceLedger.completionGuard = cloneJson(ledger.completionGuard)
    dossier.actionSummary.actionCount = remainingGateIds.length
    dossier.actionSummary.actionsWithCurrentSafePreflightCommandIdentities = remainingGateIds.length
    dossier.actions = dossier.actions.filter(action => action.id !== closedGateId)
    writeSelfTestArtifacts(artifactRoot, { ledger, dossier })
    const report = buildCompletionAuditReport({
      artifactRoot,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    assert.equal(report.allPassed, true, JSON.stringify(
      Object.entries(report.assertions).filter(([, passed]) => passed !== true).map(([name]) => name)
    ))
    assert.deepEqual(report.audit.requiredOpenGateIds, remainingGateIds.slice().sort())
    assert.deepEqual(report.audit.openGateIdsFromLedger, remainingGateIds.slice().sort())
    assert(!report.audit.actionIdsFromDossier.includes(closedGateId))
  })
  cases.push({
    name: 'approved product gate closure is removed consistently from ledger and action dossier',
    expectedFailedAssertions: []
  })

  withTempArtifactRoot(artifactRoot => {
    const canonicalPath = canonicalCompletionAuditReportPath(artifactRoot)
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
      assertions: { ledgerRejectsCompletion: false }
    }
    const writeResult = writeJsonReport(canonicalPath, failingReport, { artifactRoot })
    assert.equal(writeResult.preservedCanonical, true)
    assert.notEqual(writeResult.reportPath, canonicalPath)
    assert.match(writeResult.reportPath, /\.failed-/u)
    assert.deepEqual(readJson(canonicalPath), passingReport)
    assert.deepEqual(readJson(writeResult.reportPath), failingReport)
  })
  cases.push({
    name: 'failed canonical completion audit report writes sidecar without clobbering passing final artifact',
    expectedFailedAssertions: []
  })

  withTempArtifactRoot(artifactRoot => {
    writeSelfTestArtifacts(artifactRoot)
    const staleGoodPath = join(artifactRoot, 'r9-open-gates-readiness', 'ledger.json')
    const latestBadLedger = cloneJson(baseLedger())
    delete latestBadLedger.selfTest
    latestBadLedger.generatedAt = '2026-06-08T00:01:00.000Z'
    const latestBadPath = writeJsonArtifact(artifactRoot, 'r9-open-gates-readiness', 'ledger-latest-bad.json', latestBadLedger)
    utimesSync(staleGoodPath, new Date('2026-06-08T00:00:00.000Z'), new Date('2026-06-08T00:00:00.000Z'))
    utimesSync(latestBadPath, new Date('2026-06-08T00:01:00.000Z'), new Date('2026-06-08T00:01:00.000Z'))
    const report = buildCompletionAuditReport({
      artifactRoot,
      generatedAt: new Date('2026-06-08T00:02:00.000Z')
    })
    assert.equal(report.allPassed, false, 'latest bad readiness ledger must not fall back to stale passing ledger')
    assert.equal(report.latestLedger.path.endsWith('ledger-latest-bad.json'), true)
    assert.equal(report.latestLedger.predicatePassed, false)
    assert.equal(report.assertions.latestLedgerFound, false)
  })
  cases.push({
    name: 'latest bad readiness ledger is not bypassed by stale passing ledger',
    expectedFailedAssertions: ['latestLedgerFound']
  })

  withTempArtifactRoot(artifactRoot => {
    const canonicalLedger = cloneJson(baseLedger())
    const canonicalDossier = cloneJson(baseActionDossier())
    canonicalDossier.sourceLedger.path = CURRENT_READINESS_REFRESH_PATH
    const pollutedLedger = cloneJson(canonicalLedger)
    const pollutedDossier = cloneJson(canonicalDossier)
    const canonicalLedgerPath = writeJsonArtifact(
      artifactRoot,
      'r9-open-gates-readiness',
      CURRENT_READINESS_REFRESH_PATH.split('/').at(-1),
      canonicalLedger
    )
    const canonicalDossierPath = writeJsonArtifact(
      artifactRoot,
      'r9-open-gate-action-dossier',
      CURRENT_ACTION_DOSSIER_PATH.split('/').at(-1),
      canonicalDossier
    )
    const pollutedLedgerPath = writeJsonArtifact(
      artifactRoot,
      'r9-open-gates-readiness',
      '2026-06-20-r9-open-gates-readiness-non-canonical-pollution.json',
      pollutedLedger
    )
    const pollutedDossierPath = writeJsonArtifact(
      artifactRoot,
      'r9-open-gate-action-dossier',
      '2026-06-20-r9-open-gate-action-dossier-non-canonical-pollution.json',
      pollutedDossier
    )
    const canonicalMtime = new Date('2026-06-08T00:00:00.000Z')
    const pollutionMtime = new Date('2026-06-08T00:01:00.000Z')
    utimesSync(canonicalLedgerPath, canonicalMtime, canonicalMtime)
    utimesSync(canonicalDossierPath, canonicalMtime, canonicalMtime)
    utimesSync(pollutedLedgerPath, pollutionMtime, pollutionMtime)
    utimesSync(pollutedDossierPath, pollutionMtime, pollutionMtime)
    const report = buildCompletionAuditReport({
      artifactRoot,
      expectedLedgerPath: CURRENT_READINESS_REFRESH_PATH,
      expectedActionDossierPath: CURRENT_ACTION_DOSSIER_PATH,
      generatedAt: new Date('2026-06-08T00:02:00.000Z')
    })
    assert.equal(report.allPassed, true, 'newer non-canonical completion-audit inputs must not replace canonical inputs')
    assert.equal(report.latestLedger.path, CURRENT_READINESS_REFRESH_PATH)
    assert.equal(report.latestLedger.expectedPath, CURRENT_READINESS_REFRESH_PATH)
    assert.equal(report.latestLedger.selectionStrategy, CURRENT_READINESS_LEDGER_SELECTION_STRATEGY)
    assert.equal(report.latestActionDossier.path, CURRENT_ACTION_DOSSIER_PATH)
    assert.equal(report.latestActionDossier.expectedPath, CURRENT_ACTION_DOSSIER_PATH)
    assert.equal(report.latestActionDossier.selectionStrategy, CURRENT_ACTION_DOSSIER_SELECTION_STRATEGY)
    assert.equal(report.assertions.latestLedgerSelectionStrategyBound, true)
    assert.equal(report.assertions.latestActionDossierSelectionStrategyBound, true)

    canonicalLedger.evidence.r9DocPointerSync.keyFields.finalReadinessRow
      .operatorExecutionPackRowsMirrored = false
    writeFileSync(canonicalLedgerPath, `${JSON.stringify(canonicalLedger, null, 2)}\n`, 'utf8')
    const previous = process.env.DEVHUB_R9_FINAL_READINESS_REFRESH_IN_PROGRESS
    delete process.env.DEVHUB_R9_FINAL_READINESS_REFRESH_IN_PROGRESS
    const strictMirrorReport = buildCompletionAuditReport({
      artifactRoot,
      expectedLedgerPath: CURRENT_READINESS_REFRESH_PATH,
      expectedActionDossierPath: CURRENT_ACTION_DOSSIER_PATH,
      generatedAt: new Date('2026-06-08T00:03:00.000Z')
    })
    assert.equal(strictMirrorReport.allPassed, false)
    assert.equal(strictMirrorReport.assertions.latestLedgerHasDocPointerOperatorExecutionPackMirrors, false)

    process.env.DEVHUB_R9_FINAL_READINESS_REFRESH_IN_PROGRESS = '1'
    try {
      const bootstrapMirrorReport = buildCompletionAuditReport({
        artifactRoot,
        expectedLedgerPath: CURRENT_READINESS_REFRESH_PATH,
        expectedActionDossierPath: CURRENT_ACTION_DOSSIER_PATH,
        generatedAt: new Date('2026-06-08T00:04:00.000Z')
      })
      assert.equal(bootstrapMirrorReport.allPassed, true)
      assert.equal(bootstrapMirrorReport.assertions.latestLedgerHasDocPointerOperatorExecutionPackMirrors, true)
    } finally {
      if (previous === undefined) delete process.env.DEVHUB_R9_FINAL_READINESS_REFRESH_IN_PROGRESS
      else process.env.DEVHUB_R9_FINAL_READINESS_REFRESH_IN_PROGRESS = previous
    }
  })
  cases.push({
    name: 'canonical completion-audit input selection ignores newer non-canonical artifacts',
    expectedFailedAssertions: []
  })

  withTempArtifactRoot(artifactRoot => {
    const badCanonicalLedger = cloneJson(baseLedger())
    delete badCanonicalLedger.selfTest
    const goodPollutedLedger = cloneJson(baseLedger())
    const canonicalDossier = cloneJson(baseActionDossier())
    canonicalDossier.sourceLedger.path = CURRENT_READINESS_REFRESH_PATH
    const canonicalLedgerPath = writeJsonArtifact(
      artifactRoot,
      'r9-open-gates-readiness',
      CURRENT_READINESS_REFRESH_PATH.split('/').at(-1),
      badCanonicalLedger
    )
    const canonicalDossierPath = writeJsonArtifact(
      artifactRoot,
      'r9-open-gate-action-dossier',
      CURRENT_ACTION_DOSSIER_PATH.split('/').at(-1),
      canonicalDossier
    )
    const pollutedLedgerPath = writeJsonArtifact(
      artifactRoot,
      'r9-open-gates-readiness',
      '2026-06-20-r9-open-gates-readiness-non-canonical-good.json',
      goodPollutedLedger
    )
    const canonicalMtime = new Date('2026-06-08T00:00:00.000Z')
    const pollutionMtime = new Date('2026-06-08T00:01:00.000Z')
    utimesSync(canonicalLedgerPath, canonicalMtime, canonicalMtime)
    utimesSync(canonicalDossierPath, canonicalMtime, canonicalMtime)
    utimesSync(pollutedLedgerPath, pollutionMtime, pollutionMtime)
    const report = buildCompletionAuditReport({
      artifactRoot,
      expectedLedgerPath: CURRENT_READINESS_REFRESH_PATH,
      expectedActionDossierPath: CURRENT_ACTION_DOSSIER_PATH,
      generatedAt: new Date('2026-06-08T00:02:00.000Z')
    })
    assert.equal(report.allPassed, false, 'bad canonical readiness ledger must not be bypassed by newer non-canonical ledger')
    assert.equal(report.latestLedger.path, CURRENT_READINESS_REFRESH_PATH)
    assert.equal(report.latestLedger.predicatePassed, false)
    assert.equal(report.assertions.latestLedgerFound, false)
    assert.equal(report.assertions.latestLedgerSelfTestPassed, false)
    assert.equal(report.assertions.latestLedgerSelectionStrategyBound, true)
  })
  cases.push({
    name: 'malformed canonical completion-audit ledger is not bypassed by newer non-canonical ledger',
    expectedFailedAssertions: ['latestLedgerFound', 'latestLedgerSelfTestPassed']
  })

  cases.push(selfTestCase('ledger claims completion', ({ ledger }) => {
    ledger.readyToClaimR9Complete = true
    ledger.completionGuard.allClosed = true
  }, ['ledgerRejectsCompletion']))

  cases.push(selfTestCase('ledger missing embedded readiness self-test', ({ ledger }) => {
    delete ledger.selfTest
  }, ['latestLedgerFound', 'latestLedgerSelfTestPassed']))

  cases.push(selfTestCase('ledger stale readiness self-test count is rejected', ({ ledger }) => {
    ledger.selfTest.caseCount = MIN_READINESS_SELF_TEST_CASE_COUNT - 1
  }, ['latestLedgerFound', 'latestLedgerSelfTestPassed']))

  cases.push(selfTestCase('ledger missing owner evidence coverage matrix summary', ({ ledger }) => {
    delete ledger.evidence.r9OwnerEvidenceSubmissions.keyFields.coverageStatuses
  }, ['latestLedgerFound', 'latestLedgerHasCoverageAwareOwnerEvidence']))

  cases.push(selfTestCase('ledger missing semantic owner evidence assertion', ({ ledger }) => {
    delete ledger.evidence.r9OwnerEvidenceSubmissions.keyFields.assertions
  }, ['latestLedgerFound', 'latestLedgerHasSemanticOwnerEvidence']))

  cases.push(selfTestCase('ledger missing timestamp-ordered owner evidence assertion', ({ ledger }) => {
    delete ledger.evidence.r9OwnerEvidenceSubmissions.keyFields.assertions.acceptedSubmissionsHaveTimestampOrderedEvidence
  }, ['latestLedgerFound', 'latestLedgerHasTimestampOrderedOwnerEvidence']))

  cases.push(selfTestCase('ledger missing current-revision owner evidence assertion', ({ ledger }) => {
    delete ledger.evidence.r9OwnerEvidenceSubmissions.keyFields.assertions.acceptedSubmissionsMatchCurrentRevision
  }, ['latestLedgerFound', 'latestLedgerHasCurrentRevisionOwnerEvidence']))

  cases.push(selfTestCase('ledger missing planned owner evidence file identity assertion', ({ ledger }) => {
    delete ledger.evidence.r9OwnerEvidenceSubmissions.keyFields.assertions.submissionsUsePlannedFileIdentities
  }, ['latestLedgerFound', 'latestLedgerHasPlannedOwnerEvidenceFileIdentities']))

  cases.push(selfTestCase('ledger schema-accepted review input must match planned file identities', ({ ledger }) => {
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
  }, ['latestLedgerFound', 'latestLedgerHasPlannedOwnerEvidenceFileIdentities']))

  cases.push(selfTestCase('ledger missing operator template-bound submission packets', ({ ledger }) => {
    delete ledger.evidence.r9OwnerEvidenceOperatorReadiness.keyFields.assertions.executionPackBindsSubmissionPacketsToTemplateFiles
  }, ['latestLedgerFound', 'latestLedgerHasOperatorReadinessTemplateBindings']))

  cases.push(selfTestCase('ledger missing operator action-dossier context binding', ({ ledger }) => {
    delete ledger.evidence.r9OwnerEvidenceOperatorReadiness.keyFields.assertions.executionPackBindsActionDossierContext
  }, ['latestLedgerFound', 'latestLedgerHasOperatorReadinessTemplateBindings']))

  cases.push(selfTestCase('ledger missing operator semantic review rules', ({ ledger }) => {
    delete ledger.evidence.r9OwnerEvidenceOperatorReadiness.keyFields.assertions.executionPackIncludesRawEvidenceSemanticReviewRules
  }, ['latestLedgerFound', 'latestLedgerHasOperatorReadinessSemanticRules']))

  cases.push(selfTestCase('ledger missing operator default-forbidden command quarantine', ({ ledger }) => {
    delete ledger.evidence.r9OwnerEvidenceOperatorReadiness.keyFields.assertions.executionPackQuarantinesDefaultForbiddenCommands
  }, ['latestLedgerFound', 'latestLedgerHasOperatorReadinessForbiddenCommandQuarantine']))

  cases.push(selfTestCase('ledger missing operator safe submission file identities', ({ ledger }) => {
    delete ledger.evidence.r9OwnerEvidenceOperatorReadiness.keyFields.assertions.executionPackUsesSafeSubmissionFileIdentities
    ledger.evidence.r9OwnerEvidenceOperatorReadiness.keyFields.summary.submissionPacketUniqueFileNameCount = 15
    ledger.evidence.r9OwnerEvidenceOperatorReadiness.keyFields.summary.executionPackRowsWithSafeSubmissionFileIdentities = 6
    ledger.evidence.r9OwnerEvidenceOperatorReadiness.keyFields.summary.submissionPacketsWithSafeFileIdentities = 6
  }, ['latestLedgerFound', 'latestLedgerHasOperatorReadinessSafeSubmissionFileIdentities']))

  cases.push(selfTestCase('ledger missing operator closure-review decision boundary', ({ ledger }) => {
    delete ledger.assertions.ownerEvidenceOperatorReadinessRequiresIndependentClosureReviewDecision
    delete ledger.evidence.r9OwnerEvidenceOperatorReadiness.keyFields.assertions.executionPackRequiresIndependentClosureReviewDecision
    delete ledger.evidence.r9OwnerEvidenceOperatorReadiness.keyFields.assertions.executionPackUsesSafeClosureReviewDecisionFileIdentities
    ledger.evidence.r9OwnerEvidenceOperatorReadiness.keyFields.summary.executionPackRowsWithClosureReviewDecisionBoundary = 6
    ledger.evidence.r9OwnerEvidenceOperatorReadiness.keyFields.summary.submissionPacketsWithClosureReviewDecisionBoundary = 6
    ledger.evidence.r9OwnerEvidenceOperatorReadiness.keyFields.summary.closureReviewDecisionFileCount = 6
    ledger.evidence.r9OwnerEvidenceOperatorReadiness.keyFields.summary.closureReviewDecisionUniqueFileNameCount = 6
    ledger.evidence.r9OwnerEvidenceOperatorReadiness.keyFields.summary.executionPackRowsWithSafeClosureReviewDecisionFileIdentity = 6
    ledger.evidence.r9OwnerEvidenceOperatorReadiness.keyFields.summary.submissionPacketsWithSafeClosureReviewDecisionFileIdentity = 6
  }, ['latestLedgerFound', 'latestLedgerHasOperatorReadinessClosureReviewDecision']))

  cases.push(selfTestCase('ledger missing doc-pointer mirrored operator execution-pack rows', ({ ledger }) => {
    ledger.evidence.r9DocPointerSync.keyFields.ownerEvidenceOperatorReadinessRow.operatorExecutionPackRowsMirrored = false
    ledger.evidence.r9DocPointerSync.keyFields.finalReadinessRow.operatorExecutionPackRows.canonicalGateBindingsMirrored = false
  }, ['latestLedgerFound', 'latestLedgerHasDocPointerOperatorExecutionPackMirrors']))

  cases.push(selfTestCase('ledger completion guard must mirror owner evidence summary', ({ ledger }) => {
    ledger.completionGuard.missingOwnerActionIds = []
  }, ['latestLedgerFound', 'latestLedgerCompletionGuardMirrorsOwnerEvidenceSummary']))

  cases.push(selfTestCase('ledger open gate set drift', ({ ledger }) => {
    ledger.completionGuard.openGateIds = REQUIRED_OPEN_GATE_IDS.slice(1)
    ledger.completionGuard.openGateCount = ledger.completionGuard.openGateIds.length
  }, ['latestLedgerFound', 'canonicalOpenGateSet']))

  cases.push(selfTestCase('open gate marked product closed', ({ ledger }) => {
    ledger.gates[0].productGateClosed = true
    ledger.gates[0].evidenceArtifactIds = ['misclassified-product-proof']
  }, ['everyOpenGateIsProductOpen']))

  cases.push(selfTestCase('closed machine gate missing evidence', ({ ledger }) => {
    const closedGate = ledger.gates.find(gate => gate.id === 'R9_COMPLETION_AUDIT')
    closedGate.evidenceArtifactIds = []
  }, ['everyClosedMachineGateHasEvidence']))

  cases.push(selfTestCase('action id set drift', ({ dossier }) => {
    dossier.actions = dossier.actions.slice(1)
    dossier.actionSummary.actionCount = dossier.actions.length
  }, ['latestActionDossierFound', 'actionDossierMatchesOpenGateSet']))

  cases.push(selfTestCase('action source claims complete', ({ dossier }) => {
    dossier.sourceLedger.readyToClaimR9Complete = true
  }, ['actionDossierSourceStillIncomplete']))

  cases.push(selfTestCase('action dossier missing embedded self-test', ({ dossier }) => {
    delete dossier.selfTest
  }, ['latestActionDossierFound', 'actionDossierSelfTestPassed']))

  cases.push(selfTestCase('action dossier missing current-revision owner evidence assertion', ({ dossier }) => {
    delete dossier.assertions.sourceLedgerCurrentRevisionOwnerEvidenceRequired
  }, ['latestActionDossierFound']))

  cases.push(selfTestCase('action dossier missing planned owner evidence file identity assertion', ({ dossier }) => {
    delete dossier.assertions.sourceLedgerPlannedOwnerEvidenceFileIdentitiesRequired
  }, ['latestActionDossierFound', 'actionDossierRequiresPlannedOwnerEvidenceFileIdentities']))

  cases.push(selfTestCase('action dossier missing operator template binding assertion', ({ dossier }) => {
    delete dossier.assertions.sourceLedgerOperatorReadinessTemplateBindingsRequired
  }, ['latestActionDossierFound', 'actionDossierRequiresOperatorReadinessTemplateBindings']))

  cases.push(selfTestCase('action dossier missing operator semantic rules assertion', ({ dossier }) => {
    delete dossier.assertions.sourceLedgerOperatorReadinessSemanticRulesRequired
  }, ['latestActionDossierFound', 'actionDossierRequiresOperatorReadinessSemanticRules']))

  cases.push(selfTestCase('action dossier missing operator default-forbidden command quarantine assertion', ({ dossier }) => {
    delete dossier.assertions.sourceLedgerOperatorReadinessForbiddenCommandQuarantineRequired
  }, ['latestActionDossierFound', 'actionDossierRequiresOperatorReadinessForbiddenCommandQuarantine']))

  cases.push(selfTestCase('action dossier missing operator safe submission file identity assertion', ({ dossier }) => {
    delete dossier.assertions.sourceLedgerOperatorReadinessSafeSubmissionFileIdentitiesRequired
  }, ['latestActionDossierFound', 'actionDossierRequiresOperatorReadinessSafeSubmissionFileIdentities']))

  cases.push(selfTestCase('action dossier missing operator closure-review decision assertion', ({ dossier }) => {
    delete dossier.assertions.sourceLedgerOperatorReadinessClosureReviewDecisionRequired
  }, ['latestActionDossierFound', 'actionDossierRequiresOperatorReadinessClosureReviewDecision']))

  cases.push(selfTestCase('action dossier missing doc-pointer mirrored operator execution-pack rows assertion', ({ dossier }) => {
    delete dossier.assertions.sourceLedgerDocPointerOperatorExecutionPackMirrorsRequired
  }, ['latestActionDossierFound', 'actionDossierRequiresDocPointerOperatorExecutionPackMirrors']))

  cases.push(selfTestCase('action dossier action-profile forbidden command identity drift is rejected', ({ dossier }) => {
    const action = dossier.actions.find(item => item.id === 'ASSERT_CONTENT_PROGRESS')
    action.defaultForbiddenCommands = ['pnpm dev']
  }, ['actionDossierDefaultForbiddenCommandIdentitiesCurrent']))

  cases.push(selfTestCase('action dossier missing completion guard owner evidence mirror assertion', ({ dossier }) => {
    delete dossier.assertions.sourceLedgerCompletionGuardMirrorsOwnerEvidenceSummary
  }, ['latestActionDossierFound', 'actionDossierRequiresCompletionGuardOwnerEvidenceMirror']))

  cases.push(selfTestCase('required action flag missing', ({ dossier }) => {
    const action = dossier.actions.find(item => item.id === 'ASSERT_NO_TELEMETRY')
    action.requiresAdministrator = false
  }, ['actionFlagsMatchRequiredExternalConditions']))

  cases.push(selfTestCase('sensitive action lacks forbidden commands', ({ dossier }) => {
    const action = dossier.actions.find(item => item.id === 'ASSERT_CONTENT_PROGRESS')
    action.defaultForbiddenCommands = []
  }, ['sensitiveActionsCarryForbiddenCommands']))

  cases.push(selfTestCase('action text claims completion', ({ dossier }) => {
    const action = dossier.actions.find(item => item.id === 'ASSERT_CONTENT_PROGRESS')
    action.ledgerCloseRequirement = 'readyToClaimR9Complete=true after this step'
  }, ['noActionClaimsCompletion']))

  cases.push(selfTestCase('deep-cloned bad ledger still fails', ({ ledger }) => {
    const badLedger = cloneJson(ledger)
    badLedger.gates = []
    Object.assign(ledger, badLedger)
  }, ['everyOpenGateIsProductOpen', 'everyClosedMachineGateHasEvidence']))

  const summary = {
    caseCount: cases.length,
    failedCaseCount: 0,
    cases
  }
  if (!quiet) console.log('R9 completion audit self-test passed.')
  return summary
}

function main() {
  const args = parseArguments(process.argv.slice(2))
  if (args.selfTest) {
    runSelfTest()
    return
  }

  const reportDir = join(rootDir, 'artifacts', 'r9-completion-audit')
  mkdirSync(reportDir, { recursive: true })
  const reportPath = args.reportPath ?? join(reportDir, `${timestampForFile()}-r9-completion-audit.json`)
  const selfTest = runSelfTest({ quiet: true })
  const report = buildCompletionAuditReport()
  report.selfTest = selfTest
  report.allPassed = report.allPassed && selfTest.failedCaseCount === 0
  const writeResult = writeJsonReport(reportPath, report)

  if (!report.allPassed) {
    const preservationNote = writeResult.preservedCanonical
      ? `; preserved canonical final report at ${writeResult.canonicalPath}`
      : ''
    console.error(`[DevHub][R9CompletionAudit] Proof failed: ${writeResult.reportPath}${preservationNote}`)
    console.error(JSON.stringify(report.assertions, null, 2))
    process.exit(1)
  }

  console.log(`[DevHub][R9CompletionAudit] Proof complete: ${writeResult.reportPath}`)
  console.log(JSON.stringify({
    latestLedger: report.latestLedger.path,
    latestActionDossier: report.latestActionDossier.path,
    openGateCount: report.latestLedger.completionGuard.openGateCount
  }, null, 2))
}

main()
