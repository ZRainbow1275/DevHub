import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import {
  currentProofWrapperTimeoutFiles,
  PROOF_WRAPPER_TIMEOUT_CHECKED_CALL_NAMES,
  PROOF_WRAPPER_TIMEOUT_EXPECTED_CALL_COUNT,
  proofWrapperTimeoutReportIsCurrent
} from './r9-proof-wrapper-timeout-contract.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const rootDir = resolve(__dirname, '..')
const artifactsDir = join(rootDir, 'artifacts')
const DEFAULT_PROOF_TIMEOUT_MS = 180_000
const CURRENT_NO_WINDOW_PROOF_SUITE_FINAL_FILE_NAME = '2026-06-09-r9-no-window-proof-suite-open-gate-contract-sync-10x.json'
const CURRENT_NO_WINDOW_PROOF_SUITE_FINAL_PATH = `artifacts/r9-no-window-proof-suite/${CURRENT_NO_WINDOW_PROOF_SUITE_FINAL_FILE_NAME}`
const CURRENT_OPEN_GATE_CONTRACT_SYNC_SELECTED_FILE_NAMES = {
  ownerEvidence: '2026-06-09-r9-owner-evidence-submissions-template-pack-current-incoming-refresh.json',
  actionDossier: '2026-06-09-r9-open-gate-action-dossier-open-gate-contract-sync-final.json',
  readiness: '2026-06-09-r9-open-gates-readiness-open-gate-contract-sync-refresh.json',
  completionAudit: '2026-06-09-r9-completion-audit-open-gate-contract-sync-after-final-readiness.json',
  commandSafety: '2026-06-09-r9-no-window-command-safety-operator-readiness.json',
  docPointerSync: '2026-06-09-r9-doc-pointer-sync-operator-readiness-final.json'
}
const CURRENT_READINESS_SELF_TEST_CASE_COUNT = 93
const CURRENT_ACTION_DOSSIER_SELF_TEST_CASE_COUNT = 33
const CURRENT_COMPLETION_AUDIT_SELF_TEST_CASE_COUNT = 43
const CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT = 145
const PREVIOUS_CANONICAL_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT = 143
const OWNER_EVIDENCE_REFRESH_BOOTSTRAP_SELF_TEST_CASE_COUNTS = new Set([
  PREVIOUS_CANONICAL_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT,
  CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT - 1
])
const CURRENT_OPERATOR_READINESS_SELF_TEST_CASE_COUNT = 32
const CURRENT_COMMAND_SAFETY_SELF_TEST_CASE_COUNT = 6
const CURRENT_OPERATOR_REVIEW_CHECKLIST_ITEM_COUNT = 10
const CURRENT_OPERATOR_CLOSURE_REVIEW_DECISION_SCHEMA_VERSION = 'devhub-r9-owner-evidence-closure-review-v1'
const CURRENT_OPERATOR_FORBIDDEN_COMMAND_POLICY = {
  defaultExecution: 'forbidden-until-explicit-owner-authorization',
  allowedWithoutOwnerAuthorization: ['safePreflightCommand', 'submissionVerifierCommand'],
  forbiddenCommandsMustNotBeSafePreflight: true,
  forbiddenCommandsMustNotBeSubmissionVerifier: true,
  statement: 'defaultForbiddenCommands document sensitive next-evidence steps only; this no-window runbook must not execute them or treat them as safe preflight evidence.'
}
const CURRENT_OPERATOR_SUBMISSION_PACKET_COUNT = 7
const CURRENT_OPERATOR_SUBMISSION_PACKET_FILE_COUNT = 8
const CURRENT_OPERATOR_SUBMISSION_PACKET_TEMPLATE_BINDING_COUNT = 8
const CURRENT_OPERATOR_REQUIRED_SEMANTIC_RULE_COUNT = 42
const CURRENT_OPERATOR_READINESS_GATE_CURRENT_EVIDENCE_TOKENS = [
  '7 owner actions',
  '16 planned submission/raw-evidence filenames',
  '10 review checklist items',
  '42 raw-evidence semantic review rules',
  'default-forbidden command quarantine',
  'action-dossier context',
  'closure-review decision boundaries',
  'accepted evidence at 0'
]
const CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT = 69
const CURRENT_SUCCESS_WORKSPACE_CLEANUP_POLICY =
  'cleanup-success-workspace-when-report-is-outside-workspace'
const CURRENT_CHILD_ARTIFACT_CLEANED_RETENTION_POLICY = 'cleaned-success-workspace'
const CURRENT_CHILD_ARTIFACT_RETAINED_RETENTION_POLICY = 'retained-diagnostic-or-report-workspace'
const CURRENT_DOC_POINTER_CHECKED_DOCUMENT_COUNT = 14
const CURRENT_DOC_POINTER_CHECKED_ARTIFACT_COUNT = 11
const CURRENT_DOC_POINTER_CHECKED_DOCUMENT_IDS = [
  'ai-detection-r9',
  'system-monitor-taskmgr',
  'console-bridge',
  'external-terminal-launcher',
  'profile',
  'request-continue',
  'tab-persistence',
  'watchdog-supervisor',
  'master-prd',
  'overview',
  'task-prd',
  'task-design',
  'task-implement',
  'completion-report'
]
const CURRENT_DOC_POINTER_CHECKED_ARTIFACT_IDS = [
  'template-pack-dir',
  'template-pack-proof',
  'current-incoming-owner-evidence',
  'owner-evidence-operator-readiness',
  'open-gate-contract-sync',
  'no-window-suite',
  'no-window-command-safety',
  'readiness-refresh',
  'action-dossier',
  'completion-audit',
  'final-readiness'
]
const CURRENT_PROMPT_STATUS_POINTER_DOCUMENT_IDS = ['master-prd', 'overview']
const CURRENT_OPEN_GATE_CONTRACT_SYNC_SELF_TEST_CASE_COUNT = 51
const CURRENT_CLOSED_MACHINE_GATE_COUNT = 12
const CURRENT_OWNER_ACTION_IDS = [
  'R9-ACTION-ADMIN-ZERO-EGRESS-CAPTURE',
  'R9-ACTION-CLAUDE-COMPLETION-THEN-30MIN-ORACLE',
  'R9-ACTION-AI-CLI-120S-LIVE-MATRIX',
  'R9-ACTION-AUTH-BACKED-30S-CONTENT-PROGRESS',
  'R9-ACTION-TASKMGR-SIDE-BY-SIDE-RECORDING',
  'R9-ACTION-WT-CONPTY-CROSS-VERSION-MATRIX',
  'R9-ACTION-PDH-NATURALLY-AFFECTED-HOST'
]
const CURRENT_OPEN_GATE_IDS = [
  'ASSERT_NO_TELEMETRY',
  'bench:p4.2-b:acceptance',
  'ASSERT_NO_STARTUP_FALSE_COMPLETE',
  'ASSERT_CONTENT_PROGRESS',
  'TASKMGR_SIDE_BY_SIDE_MANUAL_RECORDING',
  'WINDOWS_TERMINAL_CONPTY_CROSS_VERSION',
  'PDH_NATURALLY_AFFECTED_HOST_PROOF'
]
const CURRENT_STARTUP_NO_FALSE_COMPLETE_CASE_COUNT = 22
const CURRENT_STARTUP_NO_FALSE_COMPLETE_REQUIRED_CASES = [
  'gemini:gemini-startup.txt:idle-startup-prompt-not-completed',
  'antigravity:antigravity-startup.txt:idle-startup-prompt-not-completed',
  'antigravity-non-frame-braille:not-content-progress',
  'ai-cli-quota-rate-limit:error-kind',
  'ai-cli-auth-missing:error-kind',
  'ai-cli-network-reset:error-kind',
  'ai-cli-typescript-code-in-prompt:not-error',
  'ai-cli-typescript-diagnostic:error-kind'
]
const CURRENT_TASKMGR_REQUIRED_COMPARABLE_COLUMNS = ['pid', 'name', 'cpu', 'memory']
const CURRENT_TASKMGR_MIN_CPU_SAMPLE_WINDOW_MS = 1100
const CURRENT_VISIBLE_TERMINAL_CONSENT_ENV = 'DEVHUB_ALLOW_VISIBLE_TERMINAL_BENCH'
const CURRENT_VISIBLE_TERMINAL_FEATURE_BENCH_ENVS = [
  'DEVHUB_WT_CONSOLE_BRIDGE_BENCH',
  'DEVHUB_REAL_CLI_READ_TAIL_BENCH',
  'DEVHUB_R9_AI_LIVE_EVIDENCE_BENCH',
  'DEVHUB_REQUEST_CONTINUE_FRESH_LAUNCH_BENCH'
]
const CURRENT_VISIBLE_TERMINAL_BENCH_FILES = [
  'src/main/services/detection/RequestContinueFreshLaunch.console-bridge-bench.test.ts',
  'src/main/services/launcher/ExternalTerminalLauncher.console-bridge-bench.test.ts',
  'src/main/services/launcher/ExternalTerminalLauncher.real-cli-read-tail-bench.test.ts'
]
const CURRENT_VISIBLE_TERMINAL_SKIPPED_TEST_COUNT = 7
const CURRENT_VISIBLE_TERMINAL_PROOF_TIMEOUT_MS = 60_000
const REQUIRED_DOC_POINTER_NO_WINDOW_SUITE_ROW_FIELDS = [
  'proofIdsMatchCurrentContract',
  'childProofSelfTestCountsCurrent',
  'proofWrapperTimeoutsChildCurrent',
  'commandSafetyChildCurrent',
  'docPointerChildStaleReferenceCountsCurrent',
  'docPointerChildCheckedDocumentIdsCurrent',
  'docPointerChildCheckedArtifactIdsCurrent',
  'actionDossierChildCurrent',
  'completionAuditChildCurrent',
  'openGateContractSyncChildCurrent',
  'openGateContractSyncChildArtifactSelectionCurrent',
  'openGateContractSyncChildOwnerReadinessSafePreflightRowsCurrent',
  'visibleTerminalConsentChildCurrent',
  'operatorExecutionPackMirrorContractCurrent',
  'ownerEvidenceSubmissionsChildCurrent',
  'ownerEvidenceSubmissionsChildSelfTestCaseCountCurrent',
  'operatorReadinessChildCurrent'
]
const REQUIRED_DOC_POINTER_BOOTSTRAP_PROOF_IDS = [
  'startup-no-false-complete',
  'r9-owner-evidence-submissions',
  'r9-owner-evidence-operator-readiness',
  'r9-open-gate-action-dossier',
  'r9-completion-audit',
  'r9-open-gate-contract-sync',
  'r9-doc-pointer-sync'
]
const OPERATOR_EXECUTION_PACK_MIRROR_CONTRACT_PROOF_IDS = [
  'r9-open-gate-action-dossier',
  'r9-completion-audit',
  'r9-open-gate-contract-sync',
  'r9-doc-pointer-sync'
]

const CHILD_SELF_TEST_COUNT_CONTRACTS = [
  {
    proofId: 'r9-no-window-command-safety',
    label: 'no-window command safety self-test',
    checks: [
      { path: 'report.selfTest.caseCount', expectedMinimum: CURRENT_COMMAND_SAFETY_SELF_TEST_CASE_COUNT }
    ]
  },
  {
    proofId: 'r9-open-gate-action-dossier',
    label: 'action dossier child readiness ledger',
    checks: [
      { path: 'report.selfTest.caseCount', expectedMinimum: CURRENT_ACTION_DOSSIER_SELF_TEST_CASE_COUNT },
      { path: 'report.sourceLedger.selfTest.caseCount', expectedMinimum: CURRENT_READINESS_SELF_TEST_CASE_COUNT }
    ]
  },
  {
    proofId: 'r9-completion-audit',
    label: 'completion audit latest readiness ledger',
    checks: [
      { path: 'report.selfTest.caseCount', expectedMinimum: CURRENT_COMPLETION_AUDIT_SELF_TEST_CASE_COUNT },
      { path: 'report.latestLedger.selfTest.caseCount', expectedMinimum: CURRENT_READINESS_SELF_TEST_CASE_COUNT }
    ]
  },
  {
    proofId: 'r9-owner-evidence-submissions',
    label: 'owner evidence submissions self-test',
    checks: [
      { path: 'report.selfTest.caseCount', expectedMinimum: CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT }
    ]
  },
  {
    proofId: 'r9-owner-evidence-operator-readiness',
    label: 'operator readiness self-test',
    checks: [
      { path: 'report.selfTest.caseCount', expectedMinimum: CURRENT_OPERATOR_READINESS_SELF_TEST_CASE_COUNT }
    ]
  },
  {
    proofId: 'r9-open-gate-contract-sync',
    label: 'open gate contract sync and doc-pointer mirror',
    checks: [
      { path: 'report.selfTest.caseCount', expectedMinimum: CURRENT_OPEN_GATE_CONTRACT_SYNC_SELF_TEST_CASE_COUNT },
      { path: 'report.currentContract.docPointerSelfTestCaseCount', expectedMinimum: CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT }
    ]
  },
  {
    proofId: 'r9-doc-pointer-sync',
    label: 'doc pointer child evidence-chain counts',
    checks: [
      { path: 'report.selfTest.caseCount', expectedMinimum: CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT },
      { path: 'report.currentEvidence.selfTestCases.ownerEvidence', expectedMinimum: CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT },
      { path: 'report.currentEvidence.selfTestCases.operatorReadiness', expectedMinimum: CURRENT_OPERATOR_READINESS_SELF_TEST_CASE_COUNT },
      { path: 'report.currentEvidence.selfTestCases.readiness', expectedMinimum: CURRENT_READINESS_SELF_TEST_CASE_COUNT },
      { path: 'report.currentEvidence.selfTestCases.docPointer', expectedMinimum: CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT },
      { path: 'report.currentEvidence.selfTestCases.openGateContractSync', expectedMinimum: CURRENT_OPEN_GATE_CONTRACT_SYNC_SELF_TEST_CASE_COUNT }
    ]
  }
]

const PROOFS = [
  {
    id: 'request-continue-policy',
    script: 'verify-request-continue-policy.mjs',
    artifactName: 'request-continue-policy.json'
  },
  {
    id: 'startup-no-false-complete',
    script: 'verify-startup-no-false-complete.mjs',
    artifactName: 'startup-no-false-complete.json'
  },
  {
    id: 'r9-real-cli-readiness',
    script: 'verify-r9-real-cli-readiness.mjs',
    artifactName: 'r9-real-cli-readiness.json'
  },
  {
    id: 'proof-wrapper-timeouts',
    script: 'verify-proof-wrapper-timeouts.mjs',
    artifactName: 'proof-wrapper-timeouts.json'
  },
  {
    id: 'r9-no-window-command-safety',
    script: 'verify-r9-no-window-command-safety.mjs',
    artifactName: 'r9-no-window-command-safety.json'
  },
  {
    id: 'r9-open-gate-action-dossier',
    script: 'verify-r9-open-gate-action-dossier.mjs',
    artifactName: 'r9-open-gate-action-dossier.json'
  },
  {
    id: 'r9-completion-audit',
    script: 'verify-r9-completion-audit.mjs',
    artifactName: 'r9-completion-audit.json'
  },
  {
    id: 'visible-terminal-consent',
    script: 'verify-visible-terminal-consent.mjs',
    artifactName: 'visible-terminal-consent.json'
  },
  {
    id: 'taskmgr-parity',
    script: 'verify-taskmgr-parity.mjs',
    artifactName: 'taskmgr-parity.json'
  },
  {
    id: 'zero-egress-readiness',
    script: 'verify-zero-egress-readiness-proof.mjs',
    artifactName: 'zero-egress-readiness.json'
  },
  {
    id: 'r9-owner-evidence-submissions',
    script: 'verify-r9-owner-evidence-submissions.mjs',
    artifactName: 'r9-owner-evidence-submissions.json'
  },
  {
    id: 'r9-owner-evidence-operator-readiness',
    script: 'verify-r9-owner-evidence-operator-readiness.mjs',
    artifactName: 'r9-owner-evidence-operator-readiness.json'
  },
  {
    id: 'r9-open-gate-contract-sync',
    script: 'verify-r9-open-gate-contract-sync.mjs',
    artifactName: 'r9-open-gate-contract-sync.json'
  },
  {
    id: 'r9-doc-pointer-sync',
    script: 'verify-r9-doc-pointer-sync.mjs',
    artifactName: 'r9-doc-pointer-sync.json'
  }
]
const REQUIRED_PROOF_IDS = PROOFS.map(proof => proof.id)

function timestampForFile() {
  return new Date().toISOString().replace(/[:.]/g, '-')
}

function parseArguments(argv) {
  const selfTestRequested = argv.includes('--self-test')
  const reportIndex = argv.indexOf('--report')
  const reportPath = reportIndex >= 0 && argv[reportIndex + 1] && !argv[reportIndex + 1].startsWith('--')
    ? resolve(process.cwd(), argv[reportIndex + 1])
    : null
  const repeatIndex = argv.indexOf('--repeat')
  const repeatRaw = repeatIndex >= 0 && argv[repeatIndex + 1] && !argv[repeatIndex + 1].startsWith('--')
    ? argv[repeatIndex + 1]
    : '1'
  const repeatCount = Number(repeatRaw)
  if (!Number.isInteger(repeatCount) || repeatCount < 1 || repeatCount > 20) {
    console.error('[DevHub][R9NoWindowProofSuite] --repeat must be an integer between 1 and 20')
    process.exit(1)
  }
  return { reportPath, repeatCount, selfTestRequested }
}

function implicitSelfTestReportPath() {
  const reportDir = mkdtempSync(join(tmpdir(), 'devhub-r9-no-window-suite-self-test-report-'))
  return join(reportDir, 'r9-no-window-proof-suite.self-test.json')
}

function runImplicitSelfTestReportPathSelfTest() {
  const reportPath = implicitSelfTestReportPath()
  try {
    const resolvedReportPath = resolve(reportPath)
    const resolvedTempDir = resolve(tmpdir())
    if (!isPathInsideOrEqual(resolvedReportPath, resolvedTempDir)) {
      throw new Error('implicit self-test report path is outside the OS temp directory')
    }
    if (isPathInsideOrEqual(resolvedReportPath, rootDir)) {
      throw new Error('implicit self-test report path is inside the repository root')
    }
    if (isPathInsideOrEqual(resolvedReportPath, artifactsDir)) {
      throw new Error('implicit self-test report path is inside the artifacts directory')
    }
    if (!resolvedReportPath.endsWith('r9-no-window-proof-suite.self-test.json')) {
      throw new Error('implicit self-test report path uses an unexpected file name')
    }
    return {
      name: 'implicit self-test report path stays outside repository artifacts'
    }
  } finally {
    rmSync(dirname(reportPath), { recursive: true, force: true })
  }
}

function outputExcerpt(value) {
  const escapeChar = String.fromCharCode(27)
  return String(value ?? '').replace(new RegExp(`${escapeChar}\\[[0-9;]*m`, 'g'), '').slice(-4000)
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

function sameStringMembers(actual, expected) {
  return Array.isArray(actual) &&
    actual.length === expected.length &&
    new Set(actual).size === actual.length &&
    expected.every(item => actual.includes(item))
}

function completionSummaryMatchesClosureState(summary, state) {
  if (!summary || !state) return false
  return summary.openGateCount === state.openGateCount &&
    sameStringMembers(summary.openGateIds, state.openGateIds) &&
    summary.closedMachineGateCount === CURRENT_CLOSED_MACHINE_GATE_COUNT &&
    summary.acceptedSubmissionCount === state.acceptedSubmissionCount &&
    summary.schemaAcceptedSubmissionCount === state.schemaAcceptedSubmissionCount &&
    summary.blockedSubmissionCount === state.blockedSubmissionCount &&
    summary.reviewRejectedSubmissionCount === state.reviewRejectedSubmissionCount &&
    summary.rejectedSubmissionCount === state.rejectedSubmissionCount &&
    summary.allRequiredKindsSubmittedOwnerActionCount === state.allRequiredKindsSubmittedOwnerActionCount &&
    sameStringMembers(
      summary.allRequiredKindsSubmittedOwnerActionIds,
      state.allRequiredKindsSubmittedOwnerActionIds
    ) &&
    summary.missingOwnerActionCount === state.missingOwnerActionCount &&
    sameStringMembers(summary.missingOwnerActionIds, state.missingOwnerActionIds) &&
    summary.closureReadyOwnerActionCount === state.closureReadyOwnerActionCount &&
    sameStringMembers(summary.closureReadyOwnerActionIds, state.closureReadyOwnerActionIds) &&
    summary.closureReadyGateCount === state.closureReadyGateCount &&
    sameStringMembers(summary.closureReadyGateIds, state.closureReadyGateIds)
}

function closureStateFromCompletionGuard(guard) {
  if (!guard || !Array.isArray(guard.closureReadyGateIds) || !Array.isArray(guard.closureReadyOwnerActionIds)) {
    return null
  }
  const closureReadyGateIds = [...guard.closureReadyGateIds]
  const closureReadyOwnerActionIds = [...guard.closureReadyOwnerActionIds]
  if (new Set(closureReadyGateIds).size !== closureReadyGateIds.length) return null
  if (new Set(closureReadyOwnerActionIds).size !== closureReadyOwnerActionIds.length) return null
  if (!closureReadyGateIds.every(gateId => CURRENT_OPEN_GATE_IDS.includes(gateId))) return null
  if (!closureReadyOwnerActionIds.every(ownerActionId => CURRENT_OWNER_ACTION_IDS.includes(ownerActionId))) return null
  const openGateIds = CURRENT_OPEN_GATE_IDS.filter(gateId => !closureReadyGateIds.includes(gateId))
  const state = {
    openGateCount: openGateIds.length,
    openGateIds,
    acceptedSubmissionCount: guard.acceptedSubmissionCount,
    schemaAcceptedSubmissionCount: guard.schemaAcceptedSubmissionCount,
    blockedSubmissionCount: guard.blockedSubmissionCount,
    reviewRejectedSubmissionCount: guard.reviewRejectedSubmissionCount,
    rejectedSubmissionCount: guard.rejectedSubmissionCount,
    allRequiredKindsSubmittedOwnerActionCount: guard.allRequiredKindsSubmittedOwnerActionCount,
    allRequiredKindsSubmittedOwnerActionIds: guard.allRequiredKindsSubmittedOwnerActionIds,
    missingOwnerActionCount: guard.missingOwnerActionCount,
    missingOwnerActionIds: guard.missingOwnerActionIds,
    closureReadyOwnerActionCount: closureReadyOwnerActionIds.length,
    closureReadyOwnerActionIds,
    closureReadyGateCount: closureReadyGateIds.length,
    closureReadyGateIds
  }
  return completionSummaryMatchesClosureState(guard, state) ? state : null
}

function openGateContractSyncDocPointerOwnerReadinessRowCurrent(row) {
  const templateCheck = row?.templateFileBindingDiskCheck
  const executionPackRows = row?.operatorExecutionPackRows
  return row?.path === 'artifacts/r9-owner-evidence-operator-readiness/2026-06-09-r9-owner-evidence-operator-readiness-final.json' &&
    row?.passed === true &&
    row?.templateBindingsCurrent === true &&
    templateCheck?.passed === true &&
    templateCheck?.packetCount === CURRENT_OPERATOR_SUBMISSION_PACKET_COUNT &&
    templateCheck?.bindingCount === CURRENT_OPERATOR_SUBMISSION_PACKET_TEMPLATE_BINDING_COUNT &&
    templateCheck?.mismatchCount === 0 &&
    row?.operatorExecutionPackRowsMirrored === true &&
    executionPackRows?.rowCount === CURRENT_OPERATOR_SUBMISSION_PACKET_COUNT &&
    executionPackRows?.plannedFileNameCount === CURRENT_OPERATOR_SUBMISSION_PACKET_FILE_COUNT * 2 &&
    executionPackRows?.uniquePlannedFileNameCount === CURRENT_OPERATOR_SUBMISSION_PACKET_FILE_COUNT * 2 &&
    executionPackRows?.closureReviewDecisionFileNameCount === CURRENT_OPERATOR_SUBMISSION_PACKET_COUNT &&
    executionPackRows?.uniqueClosureReviewDecisionFileNameCount === CURRENT_OPERATOR_SUBMISSION_PACKET_COUNT &&
    executionPackRows?.totalSemanticRuleCount === CURRENT_OPERATOR_REQUIRED_SEMANTIC_RULE_COUNT &&
    executionPackRows?.allRowsKeepProductGateOpen === true &&
    executionPackRows?.allRowsRequireClosureReviewDecision === true &&
    executionPackRows?.allRowsHaveReviewChecklist === true &&
    executionPackRows?.allRowsHaveCurrentSafePreflightCommandIdentities === true &&
    executionPackRows?.allRowsHaveCurrentDefaultForbiddenCommandIdentities === true &&
    executionPackRows?.allRowsHaveCurrentClosureReviewDecisionFileNames === true &&
    executionPackRows?.canonicalGateBindingsMirrored === true
}

function openGateContractSyncDocPointerOwnerReadinessRowSummary(report) {
  const row = report?.artifactValidation?.checked?.docPointerSync?.keyFields?.ownerEvidenceOperatorReadinessRow
  const executionPackRows = row?.operatorExecutionPackRows ?? null
  return {
    path: row?.path ?? null,
    passed: row?.passed === true,
    templateBindingsCurrent: row?.templateBindingsCurrent === true,
    templateFileBindingDiskCheck: row?.templateFileBindingDiskCheck ?? null,
    operatorExecutionPackRowsMirrored: row?.operatorExecutionPackRowsMirrored === true,
    operatorExecutionPackRows: executionPackRows
      ? {
          rowCount: executionPackRows.rowCount ?? null,
          plannedFileNameCount: executionPackRows.plannedFileNameCount ?? null,
          uniquePlannedFileNameCount: executionPackRows.uniquePlannedFileNameCount ?? null,
          closureReviewDecisionFileNameCount:
            executionPackRows.closureReviewDecisionFileNameCount ?? null,
          uniqueClosureReviewDecisionFileNameCount:
            executionPackRows.uniqueClosureReviewDecisionFileNameCount ?? null,
          totalSemanticRuleCount: executionPackRows.totalSemanticRuleCount ?? null,
          allRowsKeepProductGateOpen: executionPackRows.allRowsKeepProductGateOpen === true,
          allRowsRequireClosureReviewDecision: executionPackRows.allRowsRequireClosureReviewDecision === true,
          allRowsHaveReviewChecklist: executionPackRows.allRowsHaveReviewChecklist === true,
          allRowsHaveCurrentSafePreflightCommandIdentities:
            executionPackRows.allRowsHaveCurrentSafePreflightCommandIdentities === true,
          allRowsHaveCurrentDefaultForbiddenCommandIdentities:
            executionPackRows.allRowsHaveCurrentDefaultForbiddenCommandIdentities === true,
          allRowsHaveCurrentClosureReviewDecisionFileNames:
            executionPackRows.allRowsHaveCurrentClosureReviewDecisionFileNames === true,
          canonicalGateBindingsMirrored: executionPackRows.canonicalGateBindingsMirrored === true
        }
      : null,
    current: openGateContractSyncDocPointerOwnerReadinessRowCurrent(row)
  }
}

function openGateContractSyncDocPointerNoWindowSuiteRowCurrent(row) {
  const childFreshness = row?.childFreshness ?? {}
  const expectedPathCurrent = row?.path === CURRENT_NO_WINDOW_PROOF_SUITE_FINAL_PATH &&
    row?.passed === true &&
    row?.openGateContractSyncChildOwnerReadinessSafePreflightProofCount === 10 &&
    row?.openGateContractSyncChildOwnerReadinessSafePreflightRowCount === 10 &&
    row?.expectedOpenGateContractSyncChildOwnerReadinessSafePreflightRowCount === 10
  const requiredFreshnessCurrent = REQUIRED_DOC_POINTER_NO_WINDOW_SUITE_ROW_FIELDS
    .every(field => childFreshness[field] === true || (
      [
        'operatorExecutionPackMirrorContractCurrent',
        'visibleTerminalConsentChildCurrent',
        'proofWrapperTimeoutsChildCurrent'
      ].includes(field) && row?.current === true
    ))
  const strictCurrent = expectedPathCurrent &&
    row?.allRequiredChildFreshnessFieldsPresent === true &&
    requiredFreshnessCurrent &&
    row?.ownerEvidenceSubmissionsChildSelfTestCaseCount >= CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT &&
    row?.expectedOwnerEvidenceSubmissionsSelfTestCaseCount === CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT
  const oneLagRefreshCurrent = expectedPathCurrent &&
    row?.current === true &&
    requiredFreshnessCurrent &&
    (
      (
        row?.ownerEvidenceSubmissionsChildSelfTestCaseCount >= CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT &&
        row?.expectedOwnerEvidenceSubmissionsSelfTestCaseCount === CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT
      ) ||
      (
        OWNER_EVIDENCE_REFRESH_BOOTSTRAP_SELF_TEST_CASE_COUNTS.has(
          row?.ownerEvidenceSubmissionsChildSelfTestCaseCount
        ) &&
        row?.expectedOwnerEvidenceSubmissionsSelfTestCaseCount ===
          row?.ownerEvidenceSubmissionsChildSelfTestCaseCount
      )
    )
  const inProgressBootstrapCurrent = row?.path === CURRENT_NO_WINDOW_PROOF_SUITE_FINAL_PATH &&
    row?.passed === true &&
    row?.inProgressBootstrap === true &&
    row?.sourceProofCount === PROOFS.length &&
    sameStringMembers(row?.sourceProofIds, REQUIRED_PROOF_IDS) &&
    REQUIRED_DOC_POINTER_NO_WINDOW_SUITE_ROW_FIELDS
      .filter(field => ![
        'proofIdsMatchCurrentContract',
        'ownerEvidenceSubmissionsChildSelfTestCaseCountCurrent'
      ].includes(field))
      .every(field => row?.[field] === true || childFreshness[field] === true) &&
    row?.openGateContractSyncChildOwnerReadinessSafePreflightProofCount === 10 &&
    row?.openGateContractSyncChildOwnerReadinessSafePreflightRowCount === 10 &&
    row?.expectedOpenGateContractSyncChildOwnerReadinessSafePreflightRowCount === 10
  const docPointerRefreshBootstrapCurrent = row?.path === CURRENT_NO_WINDOW_PROOF_SUITE_FINAL_PATH &&
    row?.passed === true &&
    row?.docPointerSyncRefreshBootstrap === true &&
    row?.artifactValidationDeferredUntilStrictStandalone === true
  return strictCurrent || oneLagRefreshCurrent || inProgressBootstrapCurrent || docPointerRefreshBootstrapCurrent
}

function openGateContractSyncDocPointerNoWindowSuiteRowSummary(report) {
  const row = report?.artifactValidation?.checked?.docPointerSync?.keyFields?.noWindowSuiteRow
  const childFreshness = row?.childFreshness ?? {}
  return {
    path: row?.path ?? null,
    passed: row?.passed === true,
    inProgressBootstrap: row?.inProgressBootstrap === true,
    docPointerSyncRefreshBootstrap: row?.docPointerSyncRefreshBootstrap === true,
    artifactValidationDeferredUntilStrictStandalone:
      row?.artifactValidationDeferredUntilStrictStandalone === true,
    sourceProofCount: row?.sourceProofCount ?? null,
    sourceProofIds: Array.isArray(row?.sourceProofIds) ? row.sourceProofIds : null,
    allRequiredChildFreshnessFieldsPresent: row?.allRequiredChildFreshnessFieldsPresent === true,
    childFreshness: {
      ...Object.fromEntries(
        REQUIRED_DOC_POINTER_NO_WINDOW_SUITE_ROW_FIELDS.map(field => [field, childFreshness[field] === true])
      ),
      successWorkspaceCleanupSafe: childFreshness.successWorkspaceCleanupSafe === true,
      childArtifactRetentionSemanticsCurrent: childFreshness.childArtifactRetentionSemanticsCurrent === true
    },
    temporaryWorkspaceCleanupPolicy: row?.temporaryWorkspaceCleanupPolicy ?? null,
    temporaryWorkspaceCleanupAttempted: row?.temporaryWorkspaceCleanupAttempted ?? null,
    temporaryWorkspaceCleanupCleaned: row?.temporaryWorkspaceCleanupCleaned ?? null,
    temporaryWorkspaceCleanupPassed: row?.temporaryWorkspaceCleanupPassed ?? null,
    ownerEvidenceSubmissionsChildSelfTestCaseCount:
      row?.ownerEvidenceSubmissionsChildSelfTestCaseCount ?? null,
    expectedOwnerEvidenceSubmissionsSelfTestCaseCount:
      row?.expectedOwnerEvidenceSubmissionsSelfTestCaseCount ?? null,
    openGateContractSyncChildOwnerReadinessSafePreflightProofCount:
      row?.openGateContractSyncChildOwnerReadinessSafePreflightProofCount ?? null,
    openGateContractSyncChildOwnerReadinessSafePreflightRowCount:
      row?.openGateContractSyncChildOwnerReadinessSafePreflightRowCount ?? null,
    expectedOpenGateContractSyncChildOwnerReadinessSafePreflightRowCount:
      row?.expectedOpenGateContractSyncChildOwnerReadinessSafePreflightRowCount ?? null,
    current: openGateContractSyncDocPointerNoWindowSuiteRowCurrent(row)
  }
}

function valueAtPath(object, path) {
  return String(path).split('.').reduce((value, segment) => {
    if (value === null || value === undefined) return undefined
    return value[segment]
  }, object)
}

function summarizeChildSelfTestCountContract(rounds) {
  const rows = []
  for (const round of Array.isArray(rounds) ? rounds : []) {
    const proofs = Array.isArray(round?.proofs) ? round.proofs : []
    for (const contract of CHILD_SELF_TEST_COUNT_CONTRACTS) {
      const proof = proofs.find(item => item?.id === contract.proofId)
      const checks = contract.checks.map(check => {
        const actual = valueAtPath(proof, check.path)
        return {
          path: check.path,
          actual: Number.isFinite(actual) ? actual : null,
          expectedMinimum: check.expectedMinimum,
          passed: Number.isFinite(actual) && actual >= check.expectedMinimum
        }
      })
      const failedChecks = checks.filter(check => !check.passed)
      rows.push({
        round: round?.round ?? null,
        proofId: contract.proofId,
        label: contract.label,
        proofFound: Boolean(proof),
        ok: proof?.ok ?? null,
        proofSpecificContractOk: proof?.proofSpecificContractOk ?? null,
        checks,
        passed: Boolean(proof) &&
          proof.ok === true &&
          proof.proofSpecificContractOk === true &&
          failedChecks.length === 0,
        failedChecks
      })
    }
  }
  const failedRows = rows.filter(row => !row.passed)
  const failedRounds = [...new Set(failedRows
    .map(row => row.round)
    .filter(round => Number.isInteger(round))
  )].sort((a, b) => a - b)
  return {
    proofIds: CHILD_SELF_TEST_COUNT_CONTRACTS.map(contract => contract.proofId),
    expectedRoundCount: Array.isArray(rounds) ? rounds.length : 0,
    expectedProofRunCount: (Array.isArray(rounds) ? rounds.length : 0) * CHILD_SELF_TEST_COUNT_CONTRACTS.length,
    checkedProofRunCount: rows.length,
    passedProofRunCount: rows.length - failedRows.length,
    failedProofRunCount: failedRows.length,
    failedRounds,
    failedProofRuns: failedRows.map(row => ({
      round: row.round,
      id: row.proofId,
      label: row.label,
      proofFound: row.proofFound,
      ok: row.ok,
      proofSpecificContractOk: row.proofSpecificContractOk,
      failedChecks: row.failedChecks
    })),
    rows,
    passed: rows.length > 0 && failedRows.length === 0
  }
}

function summarizeOpenGateContractSyncOwnerReadinessSafePreflightRowContract(rounds) {
  const rows = []
  for (const round of Array.isArray(rounds) ? rounds : []) {
    const proofs = Array.isArray(round?.proofs) ? round.proofs : []
    const proof = proofs.find(item => item?.id === 'r9-open-gate-contract-sync')
    const executionPackRows = proof?.report?.artifactValidation?.checked?.docPointerSync
      ?.keyFields?.ownerEvidenceOperatorReadinessRow?.operatorExecutionPackRows
    const rowCurrent = openGateContractSyncOwnerReadinessSafePreflightRowsCurrent(proof?.report)
    rows.push({
      round: round?.round ?? null,
      proofFound: Boolean(proof),
      ok: proof?.ok ?? null,
      proofSpecificContractOk: proof?.proofSpecificContractOk ?? null,
      rowCount: executionPackRows?.rowCount ?? null,
      plannedFileNameCount: executionPackRows?.plannedFileNameCount ?? null,
      uniquePlannedFileNameCount: executionPackRows?.uniquePlannedFileNameCount ?? null,
      closureReviewDecisionFileNameCount:
        executionPackRows?.closureReviewDecisionFileNameCount ?? null,
      uniqueClosureReviewDecisionFileNameCount:
        executionPackRows?.uniqueClosureReviewDecisionFileNameCount ?? null,
      totalSemanticRuleCount: executionPackRows?.totalSemanticRuleCount ?? null,
      allRowsHaveCurrentSafePreflightCommandIdentities:
        executionPackRows?.allRowsHaveCurrentSafePreflightCommandIdentities ?? null,
      allRowsHaveCurrentDefaultForbiddenCommandIdentities:
        executionPackRows?.allRowsHaveCurrentDefaultForbiddenCommandIdentities ?? null,
      allRowsHaveCurrentClosureReviewDecisionFileNames:
        executionPackRows?.allRowsHaveCurrentClosureReviewDecisionFileNames ?? null,
      canonicalGateBindingsMirrored:
        executionPackRows?.canonicalGateBindingsMirrored ?? null,
      passed: Boolean(proof) &&
        proof.ok === true &&
        proof.proofSpecificContractOk === true &&
        rowCurrent
    })
  }
  const failedRows = rows.filter(row => !row.passed)
  const passedRows = rows.filter(row => row.passed)
  const failedRounds = [...new Set(failedRows
    .map(row => row.round)
    .filter(round => Number.isInteger(round))
  )].sort((a, b) => a - b)
  return {
    proofId: 'r9-open-gate-contract-sync',
    expectedRoundCount: Array.isArray(rounds) ? rounds.length : 0,
    expectedProofRunCount: Array.isArray(rounds) ? rounds.length : 0,
    checkedProofRunCount: rows.length,
    rowsWithCurrentSafePreflightCommandIdentities: rows
      .filter(row => row.allRowsHaveCurrentSafePreflightCommandIdentities === true).length,
    rowsWithCurrentDefaultForbiddenCommandIdentities: rows
      .filter(row => row.allRowsHaveCurrentDefaultForbiddenCommandIdentities === true).length,
    rowsWithCurrentClosureReviewDecisionFileNames: rows
      .filter(row => row.allRowsHaveCurrentClosureReviewDecisionFileNames === true).length,
    rowsWithCurrentOperatorExecutionPackMirror: passedRows.length,
    failedProofRunCount: failedRows.length,
    failedRounds,
    failedProofRuns: failedRows.map(row => ({
      round: row.round,
      id: 'r9-open-gate-contract-sync',
      proofFound: row.proofFound,
      ok: row.ok,
      proofSpecificContractOk: row.proofSpecificContractOk,
      rowCount: row.rowCount,
      plannedFileNameCount: row.plannedFileNameCount,
      uniquePlannedFileNameCount: row.uniquePlannedFileNameCount,
      closureReviewDecisionFileNameCount: row.closureReviewDecisionFileNameCount,
      uniqueClosureReviewDecisionFileNameCount: row.uniqueClosureReviewDecisionFileNameCount,
      totalSemanticRuleCount: row.totalSemanticRuleCount,
      allRowsHaveCurrentSafePreflightCommandIdentities:
        row.allRowsHaveCurrentSafePreflightCommandIdentities,
      allRowsHaveCurrentDefaultForbiddenCommandIdentities:
        row.allRowsHaveCurrentDefaultForbiddenCommandIdentities,
      allRowsHaveCurrentClosureReviewDecisionFileNames:
        row.allRowsHaveCurrentClosureReviewDecisionFileNames,
      canonicalGateBindingsMirrored: row.canonicalGateBindingsMirrored
    })),
    rows,
    passed: rows.length > 0 && failedRows.length === 0
  }
}

function operatorExecutionPackMirrorCheck(name, path, actual, expected = true) {
  return {
    name,
    path,
    actual,
    expected,
    passed: actual === expected
  }
}

function operatorExecutionPackMirrorChecksForProof(proof) {
  const report = proof?.report ?? null
  if (proof?.id === 'r9-open-gate-action-dossier') {
    return [
      operatorExecutionPackMirrorCheck(
        'actionDossierRequiresDocPointerOperatorExecutionPackMirrors',
        'report.assertions.sourceLedgerDocPointerOperatorExecutionPackMirrorsRequired',
        report?.assertions?.sourceLedgerDocPointerOperatorExecutionPackMirrorsRequired === true
      )
    ]
  }
  if (proof?.id === 'r9-completion-audit') {
    return [
      operatorExecutionPackMirrorCheck(
        'completionAuditLatestLedgerMirrorsDocPointerOperatorExecutionPackRows',
        'report.assertions.latestLedgerHasDocPointerOperatorExecutionPackMirrors',
        report?.assertions?.latestLedgerHasDocPointerOperatorExecutionPackMirrors === true
      ),
      operatorExecutionPackMirrorCheck(
        'completionAuditActionDossierRequiresDocPointerOperatorExecutionPackMirrors',
        'report.assertions.actionDossierRequiresDocPointerOperatorExecutionPackMirrors',
        report?.assertions?.actionDossierRequiresDocPointerOperatorExecutionPackMirrors === true
      )
    ]
  }
  if (proof?.id === 'r9-open-gate-contract-sync') {
    return [
      operatorExecutionPackMirrorCheck(
        'contractSyncDocPointerOwnerReadinessRowMirrorsOperatorExecutionPackRows',
        'report.artifactValidation.checked.docPointerSync.keyFields.ownerEvidenceOperatorReadinessRow',
        openGateContractSyncDocPointerOwnerReadinessRowCurrent(
          report?.artifactValidation?.checked?.docPointerSync?.keyFields?.ownerEvidenceOperatorReadinessRow
        )
      )
    ]
  }
  if (proof?.id === 'r9-doc-pointer-sync') {
    const noWindowSuiteRow = report?.noWindowSuiteCheckedRow ?? null
    const finalReadinessRow = report?.finalReadinessCheckedRow ?? null
    return [
      operatorExecutionPackMirrorCheck(
        'docPointerNoWindowSuiteRowMirrorsActionDossierChild',
        'report.noWindowSuiteCheckedRow.actionDossierChildCurrent',
        noWindowSuiteRow?.actionDossierChildCurrent === true
      ),
      operatorExecutionPackMirrorCheck(
        'docPointerNoWindowSuiteRowMirrorsCompletionAuditChild',
        'report.noWindowSuiteCheckedRow.completionAuditChildCurrent',
        noWindowSuiteRow?.completionAuditChildCurrent === true
      ),
      operatorExecutionPackMirrorCheck(
        'docPointerNoWindowSuiteRowMirrorsContractSyncOwnerReadinessRows',
        'report.noWindowSuiteCheckedRow.openGateContractSyncChildOwnerReadinessSafePreflightRowsCurrent',
        noWindowSuiteRow?.openGateContractSyncChildOwnerReadinessSafePreflightRowsCurrent === true
      ),
      operatorExecutionPackMirrorCheck(
        'docPointerTerminalReadinessMirrorOrSuiteBootstrapPresent',
        'report.finalReadinessCheckedRow.operatorExecutionPackRowsMirrored || report.noWindowSuiteCheckedRow.inProgressBootstrap',
        finalReadinessRow?.operatorExecutionPackRowsMirrored === true ||
          noWindowSuiteRow?.inProgressBootstrap === true
      )
    ]
  }
  return [
    operatorExecutionPackMirrorCheck(
      'operatorExecutionPackMirrorProofKnown',
      'proof.id',
      false
    )
  ]
}

function summarizeOperatorExecutionPackMirrorContract(rounds) {
  const rows = []
  for (const round of Array.isArray(rounds) ? rounds : []) {
    const proofs = Array.isArray(round?.proofs) ? round.proofs : []
    for (const proofId of OPERATOR_EXECUTION_PACK_MIRROR_CONTRACT_PROOF_IDS) {
      const proof = proofs.find(item => item?.id === proofId)
      const checks = operatorExecutionPackMirrorChecksForProof(proof)
      const failedChecks = checks.filter(check => !check.passed)
      rows.push({
        round: round?.round ?? null,
        id: proofId,
        proofFound: Boolean(proof),
        ok: proof?.ok ?? null,
        proofSpecificContractOk: proof?.proofSpecificContractOk ?? null,
        checks,
        passed: Boolean(proof) &&
          proof.ok === true &&
          proof.proofSpecificContractOk === true &&
          failedChecks.length === 0,
        failedChecks
      })
    }
  }
  const failedRows = rows.filter(row => !row.passed)
  const countRowsWithPassingCheck = checkName => rows
    .filter(row => row.checks.some(check => check.name === checkName && check.passed)).length
  const failedRounds = [...new Set(failedRows
    .map(row => row.round)
    .filter(round => Number.isInteger(round))
  )].sort((a, b) => a - b)
  return {
    requiredProofIds: OPERATOR_EXECUTION_PACK_MIRROR_CONTRACT_PROOF_IDS,
    expectedRoundCount: Array.isArray(rounds) ? rounds.length : 0,
    expectedProofRunCount: (Array.isArray(rounds) ? rounds.length : 0) *
      OPERATOR_EXECUTION_PACK_MIRROR_CONTRACT_PROOF_IDS.length,
    checkedProofRunCount: rows.length,
    passedProofRunCount: rows.length - failedRows.length,
    actionDossierMirrorCount: countRowsWithPassingCheck(
      'actionDossierRequiresDocPointerOperatorExecutionPackMirrors'
    ),
    completionAuditLatestLedgerMirrorCount: countRowsWithPassingCheck(
      'completionAuditLatestLedgerMirrorsDocPointerOperatorExecutionPackRows'
    ),
    completionAuditActionDossierMirrorCount: countRowsWithPassingCheck(
      'completionAuditActionDossierRequiresDocPointerOperatorExecutionPackMirrors'
    ),
    contractSyncOwnerReadinessMirrorCount: countRowsWithPassingCheck(
      'contractSyncDocPointerOwnerReadinessRowMirrorsOperatorExecutionPackRows'
    ),
    docPointerNoWindowSuiteActionDossierMirrorCount: countRowsWithPassingCheck(
      'docPointerNoWindowSuiteRowMirrorsActionDossierChild'
    ),
    docPointerNoWindowSuiteCompletionAuditMirrorCount: countRowsWithPassingCheck(
      'docPointerNoWindowSuiteRowMirrorsCompletionAuditChild'
    ),
    docPointerNoWindowSuiteContractSyncMirrorCount: countRowsWithPassingCheck(
      'docPointerNoWindowSuiteRowMirrorsContractSyncOwnerReadinessRows'
    ),
    docPointerTerminalMirrorOrBootstrapCount: countRowsWithPassingCheck(
      'docPointerTerminalReadinessMirrorOrSuiteBootstrapPresent'
    ),
    failedProofRunCount: failedRows.length,
    failedRounds,
    failedProofRuns: failedRows.map(row => ({
      round: row.round,
      id: row.id,
      proofFound: row.proofFound,
      ok: row.ok,
      proofSpecificContractOk: row.proofSpecificContractOk,
      failedChecks: row.failedChecks
    })),
    rows,
    passed: rows.length > 0 && failedRows.length === 0
  }
}

function summarizeVisibleTerminalConsentChildContract(rounds) {
  const rows = rounds.map(round => {
    const proof = Array.isArray(round?.proofs)
      ? round.proofs.find(item => item?.id === 'visible-terminal-consent')
      : null
    return {
      round: round?.round ?? null,
      proofFound: Boolean(proof),
      ok: proof?.ok ?? null,
      proofSpecificContractOk: proof?.proofSpecificContractOk ?? null,
      contractCurrent: visibleTerminalConsentContractPassed(proof?.report),
      passed: Boolean(proof) &&
        proof.ok === true &&
        proof.proofSpecificContractOk === true &&
        visibleTerminalConsentContractPassed(proof.report)
    }
  })
  const failedRows = rows.filter(row => !row.passed)
  return {
    expectedRoundCount: rounds.length,
    proofCount: rows.filter(row => row.proofFound).length,
    passedProofCount: rows.filter(row => row.passed).length,
    failedProofRunCount: failedRows.length,
    failedRounds: failedRows.map(row => row.round).filter(Number.isInteger),
    failedProofRuns: failedRows,
    rows,
    passed: rows.length > 0 && failedRows.length === 0
  }
}

function summarizeProofWrapperTimeoutsChildContract(rounds) {
  const rows = rounds.map(round => {
    const proof = Array.isArray(round?.proofs)
      ? round.proofs.find(item => item?.id === 'proof-wrapper-timeouts')
      : null
    const contractCurrent = proofWrapperTimeoutReportIsCurrent(proof?.report, rootDir)
    return {
      round: round?.round ?? null,
      proofFound: Boolean(proof),
      ok: proof?.ok ?? null,
      proofSpecificContractOk: proof?.proofSpecificContractOk ?? null,
      checkedFileCount: proof?.report?.checkedFileCount ?? null,
      checkedCallCount: proof?.report?.checkedCallCount ?? null,
      violationCount: proof?.report?.violationCount ?? null,
      contractCurrent,
      passed: Boolean(proof) &&
        proof.ok === true &&
        proof.proofSpecificContractOk === true &&
        contractCurrent
    }
  })
  const failedRows = rows.filter(row => !row.passed)
  return {
    expectedRoundCount: rounds.length,
    proofCount: rows.filter(row => row.proofFound).length,
    passedProofCount: rows.filter(row => row.passed).length,
    failedProofRunCount: failedRows.length,
    failedRounds: failedRows.map(row => row.round).filter(Number.isInteger),
    failedProofRuns: failedRows,
    rows,
    passed: rows.length > 0 && failedRows.length === 0
  }
}

function duplicateStrings(values) {
  const seen = new Set()
  const duplicates = new Set()
  for (const value of values) {
    if (seen.has(value)) duplicates.add(value)
    seen.add(value)
  }
  return [...duplicates].sort()
}

function summarizeProofIdContract(rounds) {
  const rows = Array.isArray(rounds)
    ? rounds.map(round => {
      const actualProofIds = Array.isArray(round?.proofs)
        ? round.proofs.map(proof => proof?.id).filter(id => typeof id === 'string')
        : []
      const actualProofIdSet = new Set(actualProofIds)
      const missingProofIds = REQUIRED_PROOF_IDS.filter(id => !actualProofIdSet.has(id))
      const unexpectedProofIds = actualProofIds
        .filter(id => !REQUIRED_PROOF_IDS.includes(id))
        .sort()
      const duplicateProofIds = duplicateStrings(actualProofIds)
      const reportedProofCount = Number.isInteger(round?.proofCount) ? round.proofCount : null
      const actualProofCount = actualProofIds.length
      const proofCountMatches = reportedProofCount === REQUIRED_PROOF_IDS.length &&
        actualProofCount === REQUIRED_PROOF_IDS.length
      const proofIdsMatch = missingProofIds.length === 0 &&
        unexpectedProofIds.length === 0 &&
        duplicateProofIds.length === 0
      return {
        round: round?.round ?? null,
        passed: proofCountMatches && proofIdsMatch,
        reportedProofCount,
        actualProofCount,
        requiredProofCount: REQUIRED_PROOF_IDS.length,
        proofIds: actualProofIds,
        missingProofIds,
        unexpectedProofIds,
        duplicateProofIds
      }
    })
    : []
  const failedRows = rows.filter(row => !row.passed)
  const failedRounds = failedRows
    .map(row => row.round)
    .filter(round => Number.isInteger(round))
    .sort((a, b) => a - b)
  return {
    requiredProofIds: REQUIRED_PROOF_IDS,
    requiredProofCount: REQUIRED_PROOF_IDS.length,
    expectedRoundCount: Array.isArray(rounds) ? rounds.length : 0,
    checkedRoundCount: rows.length,
    failedRoundCount: failedRows.length,
    failedRounds,
    failedRows,
    rows,
    passed: rows.length > 0 && failedRows.length === 0
  }
}

function childSelfTestCountFixtureReport(proofId) {
  if (proofId === 'r9-open-gate-action-dossier') {
    return {
      selfTest: { caseCount: CURRENT_ACTION_DOSSIER_SELF_TEST_CASE_COUNT },
      sourceLedger: { selfTest: { caseCount: CURRENT_READINESS_SELF_TEST_CASE_COUNT } }
    }
  }
  if (proofId === 'r9-completion-audit') {
    return {
      selfTest: { caseCount: CURRENT_COMPLETION_AUDIT_SELF_TEST_CASE_COUNT },
      latestLedger: { selfTest: { caseCount: CURRENT_READINESS_SELF_TEST_CASE_COUNT } }
    }
  }
  if (proofId === 'r9-owner-evidence-submissions') {
    return { selfTest: { caseCount: CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT } }
  }
  if (proofId === 'r9-owner-evidence-operator-readiness') {
    return { selfTest: { caseCount: CURRENT_OPERATOR_READINESS_SELF_TEST_CASE_COUNT } }
  }
  if (proofId === 'r9-no-window-command-safety') {
    return { selfTest: { caseCount: CURRENT_COMMAND_SAFETY_SELF_TEST_CASE_COUNT } }
  }
  if (proofId === 'r9-open-gate-contract-sync') {
    return {
      selfTest: { caseCount: CURRENT_OPEN_GATE_CONTRACT_SYNC_SELF_TEST_CASE_COUNT },
      currentContract: { docPointerSelfTestCaseCount: CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT }
    }
  }
  if (proofId === 'r9-doc-pointer-sync') {
    return {
      selfTest: { caseCount: CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT },
      currentEvidence: {
        selfTestCases: {
          ownerEvidence: CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT,
          operatorReadiness: CURRENT_OPERATOR_READINESS_SELF_TEST_CASE_COUNT,
          readiness: CURRENT_READINESS_SELF_TEST_CASE_COUNT,
          docPointer: CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT,
          openGateContractSync: CURRENT_OPEN_GATE_CONTRACT_SYNC_SELF_TEST_CASE_COUNT
        }
      }
    }
  }
  return {}
}

function runChildSelfTestCountContractSelfTest() {
  const validRound = {
    round: 1,
    proofs: CHILD_SELF_TEST_COUNT_CONTRACTS.map(contract => ({
      id: contract.proofId,
      ok: true,
      proofSpecificContractOk: true,
      report: childSelfTestCountFixtureReport(contract.proofId)
    }))
  }
  const validContract = summarizeChildSelfTestCountContract([validRound])
  if (!validContract.passed) {
    throw new Error('valid child self-test count contract fixture did not pass')
  }

  const staleRound = JSON.parse(JSON.stringify(validRound))
  const staleDocPointerProof = staleRound.proofs.find(proof => proof.id === 'r9-doc-pointer-sync')
  staleDocPointerProof.report.currentEvidence.selfTestCases.docPointer = CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT - 1
  staleDocPointerProof.report.currentEvidence.selfTestCases.ownerEvidence = CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT - 1
  staleDocPointerProof.report.currentEvidence.selfTestCases.operatorReadiness = CURRENT_OPERATOR_READINESS_SELF_TEST_CASE_COUNT - 1
  const staleContract = summarizeChildSelfTestCountContract([staleRound])
  if (staleContract.passed) {
    throw new Error('stale doc-pointer child self-test count fixture was accepted')
  }
  const failedPaths = staleContract.failedProofRuns.flatMap(row =>
    row.failedChecks.map(check => check.path)
  )
  if (!failedPaths.includes('report.currentEvidence.selfTestCases.docPointer')) {
    throw new Error('stale doc-pointer child count failure did not report the failing path')
  }
  if (!failedPaths.includes('report.currentEvidence.selfTestCases.ownerEvidence')) {
    throw new Error('stale owner-evidence child count failure did not report the failing path')
  }
  if (!failedPaths.includes('report.currentEvidence.selfTestCases.operatorReadiness')) {
    throw new Error('stale operator-readiness child count failure did not report the failing path')
  }

  const staleCommandSafetyRound = JSON.parse(JSON.stringify(validRound))
  const staleCommandSafetyProof = staleCommandSafetyRound.proofs.find(proof => proof.id === 'r9-no-window-command-safety')
  staleCommandSafetyProof.report.selfTest.caseCount = CURRENT_COMMAND_SAFETY_SELF_TEST_CASE_COUNT - 1
  const staleCommandSafetyContract = summarizeChildSelfTestCountContract([staleCommandSafetyRound])
  if (staleCommandSafetyContract.passed) {
    throw new Error('stale command-safety child self-test count fixture was accepted')
  }
  const staleCommandSafetyFailure = staleCommandSafetyContract.failedProofRuns.find(row =>
    row.id === 'r9-no-window-command-safety'
  )
  if (!staleCommandSafetyFailure?.failedChecks?.some(check => check.path === 'report.selfTest.caseCount')) {
    throw new Error('stale command-safety child count failure did not report selfTest.caseCount')
  }

  return {
    name: 'child proof self-test count contract rejects stale downstream and command-safety child counts'
  }
}

function runProofIdContractSelfTest() {
  const validRound = {
    round: 1,
    proofCount: REQUIRED_PROOF_IDS.length,
    proofs: REQUIRED_PROOF_IDS.map(id => ({ id }))
  }
  const validContract = summarizeProofIdContract([validRound])
  if (!validContract.passed) {
    throw new Error('valid proof id contract fixture did not pass')
  }

  const duplicateRound = JSON.parse(JSON.stringify(validRound))
  duplicateRound.proofs[0].id = duplicateRound.proofs[1].id
  const duplicateContract = summarizeProofIdContract([duplicateRound])
  if (duplicateContract.passed) {
    throw new Error('duplicate proof id fixture was accepted')
  }
  const duplicateRow = duplicateContract.failedRows[0]
  if (!duplicateRow?.missingProofIds?.includes(REQUIRED_PROOF_IDS[0])) {
    throw new Error('duplicate proof id failure did not report the missing proof id')
  }
  if (!duplicateRow?.duplicateProofIds?.includes(REQUIRED_PROOF_IDS[1])) {
    throw new Error('duplicate proof id failure did not report the duplicate proof id')
  }

  const unexpectedRound = JSON.parse(JSON.stringify(validRound))
  unexpectedRound.proofs[0].id = 'unexpected-proof-id'
  const unexpectedContract = summarizeProofIdContract([unexpectedRound])
  if (unexpectedContract.passed) {
    throw new Error('unexpected proof id fixture was accepted')
  }
  const unexpectedRow = unexpectedContract.failedRows[0]
  if (!unexpectedRow?.missingProofIds?.includes(REQUIRED_PROOF_IDS[0])) {
    throw new Error('unexpected proof id failure did not report the missing proof id')
  }
  if (!unexpectedRow?.unexpectedProofIds?.includes('unexpected-proof-id')) {
    throw new Error('unexpected proof id failure did not report the unexpected proof id')
  }

  return {
    name: 'proof id contract rejects missing duplicate and unexpected child proof ids'
  }
}

function operatorExecutionPackMirrorContractFixtureRound() {
  return {
    round: 1,
    proofs: [
      {
        id: 'r9-open-gate-action-dossier',
        ok: true,
        proofSpecificContractOk: true,
        report: {
          assertions: {
            sourceLedgerDocPointerOperatorExecutionPackMirrorsRequired: true
          }
        }
      },
      {
        id: 'r9-completion-audit',
        ok: true,
        proofSpecificContractOk: true,
        report: {
          assertions: {
            latestLedgerHasDocPointerOperatorExecutionPackMirrors: true,
            actionDossierRequiresDocPointerOperatorExecutionPackMirrors: true
          }
        }
      },
      {
        id: 'r9-open-gate-contract-sync',
        ok: true,
        proofSpecificContractOk: true,
        report: {
          artifactValidation: {
            checked: {
              docPointerSync: {
                keyFields: {
                  ownerEvidenceOperatorReadinessRow: {
                    path: 'artifacts/r9-owner-evidence-operator-readiness/2026-06-09-r9-owner-evidence-operator-readiness-final.json',
                    passed: true,
                    templateBindingsCurrent: true,
                    templateFileBindingDiskCheck: {
                      passed: true,
                      packetCount: CURRENT_OPERATOR_SUBMISSION_PACKET_COUNT,
                      bindingCount: CURRENT_OPERATOR_SUBMISSION_PACKET_TEMPLATE_BINDING_COUNT,
                      mismatchCount: 0
                    },
                    operatorExecutionPackRowsMirrored: true,
                    operatorExecutionPackRows: {
                      rowCount: CURRENT_OPERATOR_SUBMISSION_PACKET_COUNT,
                      plannedFileNameCount: CURRENT_OPERATOR_SUBMISSION_PACKET_FILE_COUNT * 2,
                      uniquePlannedFileNameCount: CURRENT_OPERATOR_SUBMISSION_PACKET_FILE_COUNT * 2,
                      closureReviewDecisionFileNameCount: CURRENT_OPERATOR_SUBMISSION_PACKET_COUNT,
                      uniqueClosureReviewDecisionFileNameCount: CURRENT_OPERATOR_SUBMISSION_PACKET_COUNT,
                      totalSemanticRuleCount: CURRENT_OPERATOR_REQUIRED_SEMANTIC_RULE_COUNT,
                      allRowsKeepProductGateOpen: true,
                      allRowsRequireClosureReviewDecision: true,
                      allRowsHaveReviewChecklist: true,
                      allRowsHaveCurrentSafePreflightCommandIdentities: true,
                      allRowsHaveCurrentDefaultForbiddenCommandIdentities: true,
                      allRowsHaveCurrentClosureReviewDecisionFileNames: true,
                      canonicalGateBindingsMirrored: true
                    }
                  }
                }
              }
            }
          }
        }
      },
      {
        id: 'r9-doc-pointer-sync',
        ok: true,
        proofSpecificContractOk: true,
        report: {
          noWindowSuiteCheckedRow: {
            actionDossierChildCurrent: true,
            completionAuditChildCurrent: true,
            openGateContractSyncChildOwnerReadinessSafePreflightRowsCurrent: true,
            inProgressBootstrap: true
          },
          finalReadinessCheckedRow: {
            operatorExecutionPackRowsMirrored: null
          }
        }
      }
    ]
  }
}

function runOperatorExecutionPackMirrorContractSelfTest() {
  const validContract = summarizeOperatorExecutionPackMirrorContract([
    operatorExecutionPackMirrorContractFixtureRound()
  ])
  if (!validContract.passed) {
    throw new Error('valid operator execution-pack mirror contract fixture did not pass')
  }
  if (validContract.expectedProofRunCount !== OPERATOR_EXECUTION_PACK_MIRROR_CONTRACT_PROOF_IDS.length) {
    throw new Error('valid operator execution-pack mirror contract fixture reported the wrong proof-run count')
  }

  const staleRound = JSON.parse(JSON.stringify(operatorExecutionPackMirrorContractFixtureRound()))
  staleRound.proofs.find(proof => proof.id === 'r9-open-gate-action-dossier')
    .report.assertions.sourceLedgerDocPointerOperatorExecutionPackMirrorsRequired = false
  staleRound.proofs.find(proof => proof.id === 'r9-completion-audit')
    .report.assertions.latestLedgerHasDocPointerOperatorExecutionPackMirrors = false
  staleRound.proofs.find(proof => proof.id === 'r9-open-gate-contract-sync')
    .report.artifactValidation.checked.docPointerSync.keyFields
    .ownerEvidenceOperatorReadinessRow.operatorExecutionPackRowsMirrored = false
  staleRound.proofs.find(proof => proof.id === 'r9-doc-pointer-sync')
    .report.noWindowSuiteCheckedRow.actionDossierChildCurrent = false
  const staleContract = summarizeOperatorExecutionPackMirrorContract([staleRound])
  if (staleContract.passed) {
    throw new Error('stale operator execution-pack mirror fixture was accepted')
  }
  const failedCheckNames = staleContract.failedProofRuns.flatMap(row =>
    row.failedChecks.map(check => check.name)
  )
  for (const requiredName of [
    'actionDossierRequiresDocPointerOperatorExecutionPackMirrors',
    'completionAuditLatestLedgerMirrorsDocPointerOperatorExecutionPackRows',
    'contractSyncDocPointerOwnerReadinessRowMirrorsOperatorExecutionPackRows',
    'docPointerNoWindowSuiteRowMirrorsActionDossierChild'
  ]) {
    if (!failedCheckNames.includes(requiredName)) {
      throw new Error(`stale mirror contract failure did not report ${requiredName}`)
    }
  }

  return {
    name: 'operator execution-pack mirror contract rejects stale downstream child mirrors'
  }
}

function visibleTerminalConsentFixtureReport() {
  return {
    schemaVersion: 'devhub-visible-terminal-consent-proof-v1',
    proofKind: 'no-visible-terminal-consent-gate-proof',
    allPassed: true,
    consentEnv: {
      name: CURRENT_VISIBLE_TERMINAL_CONSENT_ENV,
      present: false
    },
    featureBenchEnvs: [...CURRENT_VISIBLE_TERMINAL_FEATURE_BENCH_ENVS],
    benchFiles: [...CURRENT_VISIBLE_TERMINAL_BENCH_FILES],
    vitest: {
      status: 0,
      signal: null,
      skippedFiles: CURRENT_VISIBLE_TERMINAL_BENCH_FILES.length,
      skippedTests: CURRENT_VISIBLE_TERMINAL_SKIPPED_TEST_COUNT,
      passedTests: 0,
      failedFiles: 0,
      failedTests: 0,
      timedOut: false,
      timeoutMs: CURRENT_VISIBLE_TERMINAL_PROOF_TIMEOUT_MS
    },
    assertions: {
      commonConsentUnset: true,
      featureBenchEnvsSet: true,
      vitestExitZero: true,
      allBenchFilesSkipped: true,
      allBenchTestsSkipped: true,
      noBenchTestsPassed: true,
      noFailures: true,
      liveCliCommandResolutionPortable: true,
      proofDidNotTimeOut: true
    }
  }
}

function proofWrapperTimeoutFixtureReport() {
  const checkedFiles = currentProofWrapperTimeoutFiles(rootDir)
  const calls = Array.from({ length: PROOF_WRAPPER_TIMEOUT_EXPECTED_CALL_COUNT }, (_, index) => {
    const name = PROOF_WRAPPER_TIMEOUT_CHECKED_CALL_NAMES[index % PROOF_WRAPPER_TIMEOUT_CHECKED_CALL_NAMES.length]
    return {
      file: checkedFiles[index % checkedFiles.length],
      line: index + 1,
      name,
      hasTimeout: true,
      excerpt: `${name}(..., { timeout: 1 })`
    }
  })
  return {
    schemaVersion: 'devhub-proof-wrapper-timeouts-v1',
    proofKind: 'proof-wrapper-timeout-guard',
    allPassed: true,
    checkedCallNames: [...PROOF_WRAPPER_TIMEOUT_CHECKED_CALL_NAMES],
    checkedFileCount: checkedFiles.length,
    checkedFiles,
    checkedCallCount: calls.length,
    calls,
    violationCount: 0,
    violations: [],
    assertions: {
      verifyScriptsFound: true,
      subprocessCallsFound: true,
      allCheckedCallsHaveTimeout: true
    }
  }
}

function runProofWrapperTimeoutContractSelfTest() {
  const validSummary = summaryFromReport(proofWrapperTimeoutFixtureReport())
  if (!proofWrapperTimeoutReportIsCurrent(validSummary, rootDir)) {
    throw new Error('valid proof-wrapper timeout child contract fixture did not pass')
  }
  const validContract = summarizeProofWrapperTimeoutsChildContract([{
    round: 1,
    proofs: [{
      id: 'proof-wrapper-timeouts',
      ok: true,
      proofSpecificContractOk: true,
      report: validSummary
    }]
  }])
  if (!validContract.passed) {
    throw new Error('valid proof-wrapper timeout aggregate fixture did not pass')
  }

  for (const mutate of [
    report => { report.checkedFiles.pop(); report.checkedFileCount -= 1 },
    report => { report.calls.pop(); report.checkedCallCount -= 1 },
    report => { report.calls[0].hasTimeout = false },
    report => { report.assertions.allCheckedCallsHaveTimeout = false }
  ]) {
    const stale = proofWrapperTimeoutFixtureReport()
    mutate(stale)
    if (proofWrapperTimeoutReportIsCurrent(summaryFromReport(stale), rootDir)) {
      throw new Error('stale proof-wrapper timeout child contract fixture was accepted')
    }
  }

  return {
    name: 'proof-wrapper timeout child contract rejects file, call, timeout, and assertion drift'
  }
}

function runVisibleTerminalConsentContractSelfTest() {
  const validSummary = summaryFromReport(visibleTerminalConsentFixtureReport())
  if (!visibleTerminalConsentContractPassed(validSummary)) {
    throw new Error('valid visible-terminal consent child contract fixture did not pass')
  }
  const validContract = summarizeVisibleTerminalConsentChildContract([{
    round: 1,
    proofs: [{
      id: 'visible-terminal-consent',
      ok: true,
      proofSpecificContractOk: true,
      report: validSummary
    }]
  }])
  if (!validContract.passed) {
    throw new Error('valid visible-terminal consent aggregate fixture did not pass')
  }

  for (const mutate of [
    report => { report.consentEnv.present = true },
    report => { report.benchFiles.pop() },
    report => { report.assertions.noBenchTestsPassed = false },
    report => { report.vitest.timedOut = true },
    report => { report.vitest.timeoutMs = CURRENT_VISIBLE_TERMINAL_PROOF_TIMEOUT_MS - 1 },
    report => { report.assertions.liveCliCommandResolutionPortable = false },
    report => { report.assertions.proofDidNotTimeOut = false }
  ]) {
    const stale = visibleTerminalConsentFixtureReport()
    mutate(stale)
    if (visibleTerminalConsentContractPassed(summaryFromReport(stale))) {
      throw new Error('stale visible-terminal consent child contract fixture was accepted')
    }
  }

  return {
    name: 'visible-terminal consent child contract rejects consent, bench coverage, portable CLI resolution, and pass-pollution drift'
  }
}

function canonicalNoWindowProofSuiteReportPath(artifactRoot = artifactsDir) {
  return join(artifactRoot, 'r9-no-window-proof-suite', CURRENT_NO_WINDOW_PROOF_SUITE_FINAL_FILE_NAME)
}

function failedNoWindowProofSuiteSidecarPath(reportPath) {
  return reportPath.endsWith('.json')
    ? reportPath.replace(/\.json$/u, `.failed-${timestampForFile()}.json`)
    : `${reportPath}.failed-${timestampForFile()}.json`
}

function writeSuiteReport(reportPath, report, options = {}) {
  const artifactRoot = options.artifactRoot ?? artifactsDir
  const canonicalPath = canonicalNoWindowProofSuiteReportPath(artifactRoot)
  const existingCanonical = readJsonOrNull(canonicalPath)
  const preservedCanonical = !report.allPassed &&
    resolve(reportPath) === resolve(canonicalPath) &&
    existingCanonical?.schemaVersion === 'devhub-r9-no-window-proof-suite-v1' &&
    existingCanonical?.proofKind === 'r9-no-window-proof-suite' &&
    existingCanonical?.allPassed === true
  const path = preservedCanonical ? failedNoWindowProofSuiteSidecarPath(reportPath) : reportPath
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
  return {
    reportPath: path,
    canonicalPath,
    preservedCanonical
  }
}

function relativeToRootPath(filePath) {
  return relative(rootDir, filePath).replace(/\\/g, '/')
}

function isPathInsideOrEqual(childPath, parentPath) {
  const relativePath = relative(resolve(parentPath), resolve(childPath))
  return relativePath === '' || (
    relativePath.length > 0 &&
    !relativePath.startsWith('..') &&
    !isAbsolute(relativePath)
  )
}

function cleanupSuiteWorkspace({ suiteDir, reportPath, allPassed, artifactRoot = artifactsDir }) {
  const workspaceRoot = resolve(artifactRoot, 'r9-no-window-proof-suite')
  const target = resolve(suiteDir)
  const resolvedReportPath = resolve(reportPath)
  const baseResult = {
    policy: CURRENT_SUCCESS_WORKSPACE_CLEANUP_POLICY,
    workspacePath: relativeToRootPath(target),
    workspaceRoot: relativeToRootPath(workspaceRoot),
    reportPath: relativeToRootPath(resolvedReportPath),
    attempted: false,
    cleaned: false,
    skippedReason: null,
    passed: true
  }

  if (!allPassed) {
    return {
      ...baseResult,
      skippedReason: 'suite-failed-workspace-retained-for-diagnostics'
    }
  }
  if (!isPathInsideOrEqual(target, workspaceRoot) || target === workspaceRoot) {
    return {
      ...baseResult,
      skippedReason: 'unsafe-workspace-path',
      passed: false
    }
  }
  if (isPathInsideOrEqual(resolvedReportPath, target)) {
    return {
      ...baseResult,
      skippedReason: 'report-inside-workspace'
    }
  }

  rmSync(target, { recursive: true, force: true })
  const cleaned = !existsSync(target)
  return {
    ...baseResult,
    attempted: true,
    cleaned,
    skippedReason: cleaned ? null : 'workspace-still-exists-after-cleanup',
    passed: cleaned
  }
}

function proofArtifactRetention({ proofResult, workspaceCleanup }) {
  const artifactPath = resolve(rootDir, proofResult.artifactPath)
  const artifactPathExistsAfterCleanup = existsSync(artifactPath)
  const cleanedSuccessWorkspace =
    workspaceCleanup.policy === CURRENT_SUCCESS_WORKSPACE_CLEANUP_POLICY &&
    workspaceCleanup.attempted === true &&
    workspaceCleanup.cleaned === true &&
    workspaceCleanup.passed === true
  return {
    policy: cleanedSuccessWorkspace
      ? CURRENT_CHILD_ARTIFACT_CLEANED_RETENTION_POLICY
      : CURRENT_CHILD_ARTIFACT_RETAINED_RETENTION_POLICY,
    artifactPathExistsAtWrite: proofResult.artifactPathExistsAtWrite === true,
    artifactPathExistsAfterCleanup,
    artifactRetained: artifactPathExistsAfterCleanup,
    summaryBoundAtRun: proofResult.reportReadError === null && proofResult.report !== null
  }
}

function annotateProofArtifactRetention(roundsToAnnotate, workspaceCleanup) {
  for (const round of roundsToAnnotate) {
    for (const proofResult of round.proofs) {
      proofResult.artifactRetention = proofArtifactRetention({ proofResult, workspaceCleanup })
    }
  }
}

function childArtifactRetentionSemanticsCurrent(roundsToCheck, workspaceCleanup) {
  const allProofResults = roundsToCheck.flatMap(round => Array.isArray(round.proofs) ? round.proofs : [])
  if (allProofResults.length === 0) return false
  const cleanedSuccessWorkspace =
    workspaceCleanup.policy === CURRENT_SUCCESS_WORKSPACE_CLEANUP_POLICY &&
    workspaceCleanup.attempted === true &&
    workspaceCleanup.cleaned === true &&
    workspaceCleanup.passed === true
  return allProofResults.every(proofResult => {
    const retention = proofResult.artifactRetention ?? null
    if (retention?.summaryBoundAtRun !== true || retention?.artifactPathExistsAtWrite !== true) return false
    if (cleanedSuccessWorkspace) {
      return retention.policy === CURRENT_CHILD_ARTIFACT_CLEANED_RETENTION_POLICY &&
        retention.artifactRetained === false &&
        retention.artifactPathExistsAfterCleanup === false
    }
    return retention.policy === CURRENT_CHILD_ARTIFACT_RETAINED_RETENTION_POLICY
  })
}

function runSuiteWorkspaceCleanupSelfTest() {
  const tempRoot = mkdtempSync(join(tmpdir(), 'devhub-r9-no-window-suite-cleanup-'))
  try {
    const artifactRoot = join(tempRoot, 'artifacts')
    const suiteRoot = join(artifactRoot, 'r9-no-window-proof-suite')

    const successfulWorkspace = join(suiteRoot, '2026-07-02T00-00-00-000Z')
    mkdirSync(successfulWorkspace, { recursive: true })
    writeFileSync(join(successfulWorkspace, 'child-proof.json'), '{}\n', 'utf8')
    const successfulCleanup = cleanupSuiteWorkspace({
      suiteDir: successfulWorkspace,
      reportPath: join(suiteRoot, 'canonical-final.json'),
      allPassed: true,
      artifactRoot
    })
    if (!successfulCleanup.attempted || !successfulCleanup.cleaned || !successfulCleanup.passed) {
      throw new Error('successful external-report suite workspace was not cleaned')
    }
    if (existsSync(successfulWorkspace)) {
      throw new Error('successful external-report suite workspace still exists')
    }
    const cleanedRetentionProof = {
      artifactPath: relativeToRootPath(join(successfulWorkspace, 'child-proof.json')),
      artifactPathExistsAtWrite: true,
      reportReadError: null,
      report: { allPassed: true }
    }
    const cleanedRetentionRounds = [{ proofs: [cleanedRetentionProof] }]
    annotateProofArtifactRetention(cleanedRetentionRounds, successfulCleanup)
    if (!childArtifactRetentionSemanticsCurrent(cleanedRetentionRounds, successfulCleanup)) {
      throw new Error('successful suite workspace cleanup did not mark child artifacts as summarized and cleaned')
    }

    const failedWorkspace = join(suiteRoot, '2026-07-02T00-00-01-000Z')
    mkdirSync(failedWorkspace, { recursive: true })
    const failedCleanup = cleanupSuiteWorkspace({
      suiteDir: failedWorkspace,
      reportPath: join(suiteRoot, 'canonical-final.json'),
      allPassed: false,
      artifactRoot
    })
    if (failedCleanup.attempted || !failedCleanup.passed || !existsSync(failedWorkspace)) {
      throw new Error('failed suite workspace was not retained for diagnostics')
    }

    const reportOwnedWorkspace = join(suiteRoot, '2026-07-02T00-00-02-000Z')
    mkdirSync(reportOwnedWorkspace, { recursive: true })
    const reportOwnedCleanup = cleanupSuiteWorkspace({
      suiteDir: reportOwnedWorkspace,
      reportPath: join(reportOwnedWorkspace, 'r9-no-window-proof-suite.json'),
      allPassed: true,
      artifactRoot
    })
    if (reportOwnedCleanup.attempted || !reportOwnedCleanup.passed || !existsSync(reportOwnedWorkspace)) {
      throw new Error('report-owned suite workspace should be retained')
    }

    const rootCleanup = cleanupSuiteWorkspace({
      suiteDir: suiteRoot,
      reportPath: join(suiteRoot, 'canonical-final.json'),
      allPassed: true,
      artifactRoot
    })
    if (rootCleanup.attempted || rootCleanup.passed || rootCleanup.skippedReason !== 'unsafe-workspace-path') {
      throw new Error('suite workspace cleanup accepted the artifact root as a target')
    }

    return [
      { name: 'successful suite workspace with external report is cleaned' },
      { name: 'successful suite child artifact retention is marked as summarized and cleaned' },
      { name: 'failed suite workspace is retained for diagnostics' },
      { name: 'suite workspace containing the report is retained' },
      { name: 'suite workspace cleanup rejects the artifact root target' }
    ]
  } finally {
    rmSync(tempRoot, { recursive: true, force: true })
  }
}

function runSuiteWritePreservationSelfTest() {
  const tempRoot = mkdtempSync(join(tmpdir(), 'devhub-r9-no-window-proof-suite-'))
  try {
    const artifactRoot = join(tempRoot, 'artifacts')
    const canonicalPath = canonicalNoWindowProofSuiteReportPath(artifactRoot)
    const passingReport = {
      schemaVersion: 'devhub-r9-no-window-proof-suite-v1',
      proofKind: 'r9-no-window-proof-suite',
      allPassed: true,
      sentinel: 'preserve-me'
    }
    mkdirSync(dirname(canonicalPath), { recursive: true })
    writeFileSync(canonicalPath, `${JSON.stringify(passingReport, null, 2)}\n`, 'utf8')
    const failingReport = {
      schemaVersion: 'devhub-r9-no-window-proof-suite-v1',
      proofKind: 'r9-no-window-proof-suite',
      allPassed: false,
      suite: { failedProofRunCount: 1 }
    }
    const writeResult = writeSuiteReport(canonicalPath, failingReport, { artifactRoot })
    if (!writeResult.preservedCanonical) throw new Error('failed no-window suite run did not preserve canonical report')
    if (writeResult.reportPath === canonicalPath) throw new Error('failed no-window suite run wrote to canonical path')
    if (!/\.failed-/u.test(writeResult.reportPath)) throw new Error('failed no-window suite run did not use failed sidecar path')
    if (!sameObject(readJson(canonicalPath), passingReport)) throw new Error('passing canonical no-window suite report was clobbered')
    if (!sameObject(readJson(writeResult.reportPath), failingReport)) throw new Error('failed sidecar no-window suite report was not written')
    const workspaceCleanupCases = runSuiteWorkspaceCleanupSelfTest()
    const implicitSelfTestReportPathCase = runImplicitSelfTestReportPathSelfTest()
    return {
      caseCount: 7 + workspaceCleanupCases.length,
      failedCaseCount: 0,
      cases: [
        { name: 'failed canonical no-window suite report writes sidecar without clobbering passing final artifact' },
        runChildSelfTestCountContractSelfTest(),
        runProofIdContractSelfTest(),
        runOperatorExecutionPackMirrorContractSelfTest(),
        runVisibleTerminalConsentContractSelfTest(),
        runProofWrapperTimeoutContractSelfTest(),
        implicitSelfTestReportPathCase,
        ...workspaceCleanupCases
      ]
    }
  } finally {
    rmSync(tempRoot, { recursive: true, force: true })
  }
}

function sameObject(a, b) {
  return JSON.stringify(a) === JSON.stringify(b)
}

function commandPlanQuarantinesDefaultForbiddenCommands(commands) {
  const defaultForbiddenCommands = commands?.defaultForbiddenCommands
  if (!Array.isArray(defaultForbiddenCommands)) return false
  const forbiddenSet = new Set(defaultForbiddenCommands)
  return defaultForbiddenCommands.every(command => typeof command === 'string' && command.trim().length > 0) &&
    sameObject(commands?.forbiddenCommandPolicy, CURRENT_OPERATOR_FORBIDDEN_COMMAND_POLICY) &&
    !forbiddenSet.has(commands?.safePreflightCommand) &&
    !forbiddenSet.has(commands?.submissionVerifierCommand)
}

function summarizeDocPointerStaleReferenceCounts(checkedDocuments) {
  const rows = Array.isArray(checkedDocuments) ? checkedDocuments : []
  const initial = {
    rowsWithAllZero: 0,
    rowsWithMissingStaleReferenceCounts: 0,
    staleCurrentReferenceCountTotal: 0,
    staleDocPointerCountReferenceCountTotal: 0,
    staleEvidenceChainCountReferenceCountTotal: 0
  }

  const totals = rows.reduce((acc, row) => {
    const staleCurrentReferenceCount = Number.isFinite(row?.staleCurrentReferenceCount)
      ? row.staleCurrentReferenceCount
      : null
    const staleDocPointerCountReferenceCount = Number.isFinite(row?.staleDocPointerCountReferenceCount)
      ? row.staleDocPointerCountReferenceCount
      : null
    const staleEvidenceChainCountReferenceCount = Number.isFinite(row?.staleEvidenceChainCountReferenceCount)
      ? row.staleEvidenceChainCountReferenceCount
      : null

    if (
      staleCurrentReferenceCount === 0 &&
      staleDocPointerCountReferenceCount === 0 &&
      staleEvidenceChainCountReferenceCount === 0
    ) {
      acc.rowsWithAllZero += 1
    }
    if (staleCurrentReferenceCount === null ||
      staleDocPointerCountReferenceCount === null ||
      staleEvidenceChainCountReferenceCount === null) {
      acc.rowsWithMissingStaleReferenceCounts += 1
    }
    if (typeof staleCurrentReferenceCount === 'number') {
      acc.staleCurrentReferenceCountTotal += staleCurrentReferenceCount
    }
    if (typeof staleDocPointerCountReferenceCount === 'number') {
      acc.staleDocPointerCountReferenceCountTotal += staleDocPointerCountReferenceCount
    }
    if (typeof staleEvidenceChainCountReferenceCount === 'number') {
      acc.staleEvidenceChainCountReferenceCountTotal += staleEvidenceChainCountReferenceCount
    }
    return acc
  }, initial)

  return {
    rowCount: rows.length,
    ...totals,
    allRowsExposeZeroStaleReferenceCounts: rows.length === CURRENT_DOC_POINTER_CHECKED_DOCUMENT_COUNT &&
      totals.rowsWithAllZero === rows.length &&
      totals.rowsWithMissingStaleReferenceCounts === 0 &&
      totals.staleCurrentReferenceCountTotal === 0 &&
      totals.staleDocPointerCountReferenceCountTotal === 0 &&
      totals.staleEvidenceChainCountReferenceCountTotal === 0
  }
}

function docPointerCheckedDocumentIds(checkedDocuments) {
  return Array.isArray(checkedDocuments)
    ? checkedDocuments.map(row => row?.id).filter(id => typeof id === 'string')
    : []
}

function docPointerCheckedArtifactIds(checkedArtifacts) {
  return Array.isArray(checkedArtifacts)
    ? checkedArtifacts.map(row => row?.id).filter(id => typeof id === 'string')
    : []
}

function summarizeDocPointerNoWindowSuiteCheckedRow(checkedArtifacts) {
  const row = Array.isArray(checkedArtifacts)
    ? checkedArtifacts.find(item => item?.id === 'no-window-suite')
    : null
  if (!row) return null
  return {
    path: row.path ?? null,
    passed: row.passed ?? null,
    inProgressBootstrap: row.inProgressBootstrap === true,
    sourceProofCount: row.sourceProofCount ?? null,
    sourceProofIds: Array.isArray(row.sourceProofIds) ? row.sourceProofIds : null,
    childProofSelfTestCountsCurrent: row.childProofSelfTestCountsCurrent ?? null,
    docPointerChildStaleReferenceCountsCurrent: row.docPointerChildStaleReferenceCountsCurrent ?? null,
    docPointerChildCheckedDocumentIdsCurrent: row.docPointerChildCheckedDocumentIdsCurrent ?? null,
    docPointerChildCheckedArtifactIdsCurrent: row.docPointerChildCheckedArtifactIdsCurrent ?? null,
    actionDossierChildCurrent: row.actionDossierChildCurrent ?? null,
    completionAuditChildCurrent: row.completionAuditChildCurrent ?? null,
    openGateContractSyncChildCurrent: row.openGateContractSyncChildCurrent ?? null,
    openGateContractSyncChildArtifactSelectionCurrent:
      row.openGateContractSyncChildArtifactSelectionCurrent ?? null,
    openGateContractSyncChildOwnerReadinessSafePreflightProofCount:
      row.openGateContractSyncChildOwnerReadinessSafePreflightProofCount ?? null,
    openGateContractSyncChildOwnerReadinessSafePreflightRowCount:
      row.openGateContractSyncChildOwnerReadinessSafePreflightRowCount ?? null,
    expectedOpenGateContractSyncChildOwnerReadinessSafePreflightRowCount:
      row.expectedOpenGateContractSyncChildOwnerReadinessSafePreflightRowCount ?? null,
    openGateContractSyncChildOwnerReadinessSafePreflightRowsCurrent:
      row.openGateContractSyncChildOwnerReadinessSafePreflightRowsCurrent ?? null,
    operatorExecutionPackMirrorContractCurrent:
      row.operatorExecutionPackMirrorContractCurrent ?? null,
    ownerEvidenceSubmissionsChildCurrent: row.ownerEvidenceSubmissionsChildCurrent ?? null,
    operatorReadinessChildCurrent: row.operatorReadinessChildCurrent ?? null
  }
}

function summarizeDocPointerFinalReadinessCheckedRow(checkedArtifacts) {
  const row = Array.isArray(checkedArtifacts)
    ? checkedArtifacts.find(item => item?.id === 'final-readiness')
    : null
  if (!row) return null
  const gateEvidence = row.operatorReadinessGateCurrentEvidence ?? null
  return {
    path: row.path ?? null,
    passed: row.passed ?? null,
    operatorExecutionPackRowsMirrored: row.operatorExecutionPackRowsMirrored ?? null,
    operatorExecutionPackRows: {
      rowCount: row.operatorExecutionPackRows?.rowCount ?? null,
      plannedFileNameCount: row.operatorExecutionPackRows?.plannedFileNameCount ?? null,
      uniquePlannedFileNameCount: row.operatorExecutionPackRows?.uniquePlannedFileNameCount ?? null,
      closureReviewDecisionFileNameCount:
        row.operatorExecutionPackRows?.closureReviewDecisionFileNameCount ?? null,
      uniqueClosureReviewDecisionFileNameCount:
        row.operatorExecutionPackRows?.uniqueClosureReviewDecisionFileNameCount ?? null,
      totalSemanticRuleCount: row.operatorExecutionPackRows?.totalSemanticRuleCount ?? null,
      allRowsHaveCurrentSafePreflightCommandIdentities:
        row.operatorExecutionPackRows?.allRowsHaveCurrentSafePreflightCommandIdentities ?? null,
      allRowsHaveCurrentDefaultForbiddenCommandIdentities:
        row.operatorExecutionPackRows?.allRowsHaveCurrentDefaultForbiddenCommandIdentities ?? null,
      allRowsHaveCurrentClosureReviewDecisionFileNames:
        row.operatorExecutionPackRows?.allRowsHaveCurrentClosureReviewDecisionFileNames ?? null,
      canonicalGateBindingsMirrored: row.operatorExecutionPackRows?.canonicalGateBindingsMirrored ?? null
    },
    operatorReadinessGateCurrentEvidence: gateEvidence
      ? {
          gateFound: gateEvidence.gateFound ?? null,
          requiredTokens: Array.isArray(gateEvidence.requiredTokens) ? gateEvidence.requiredTokens : null,
          missingTokens: Array.isArray(gateEvidence.missingTokens) ? gateEvidence.missingTokens : null,
          currentEvidenceMirrorsExecutionPackCounts: gateEvidence.currentEvidenceMirrorsExecutionPackCounts ?? null
        }
      : null
  }
}

function docPointerNoWindowSuiteCheckedRowContractOk(row) {
  if (row?.path !== CURRENT_NO_WINDOW_PROOF_SUITE_FINAL_PATH || row?.passed !== true) return false
  const fullRowCurrent = REQUIRED_DOC_POINTER_NO_WINDOW_SUITE_ROW_FIELDS
    .every(fieldName => row?.[fieldName] === true)
  if (fullRowCurrent) return true
  return row?.inProgressBootstrap === true &&
    row?.sourceProofCount === PROOFS.length &&
    REQUIRED_DOC_POINTER_BOOTSTRAP_PROOF_IDS.every(proofId => row.sourceProofIds?.includes(proofId))
}

function docPointerFinalReadinessCheckedRowContractOk(row) {
  return row?.path === 'artifacts/r9-open-gates-readiness/2026-06-09-r9-open-gates-readiness-open-gate-contract-sync-final.json' &&
    row?.passed === true &&
    row?.operatorExecutionPackRowsMirrored === true &&
    row?.operatorExecutionPackRows?.rowCount === CURRENT_OPERATOR_SUBMISSION_PACKET_COUNT &&
    row?.operatorExecutionPackRows?.plannedFileNameCount === CURRENT_OPERATOR_SUBMISSION_PACKET_FILE_COUNT * 2 &&
    row?.operatorExecutionPackRows?.uniquePlannedFileNameCount === CURRENT_OPERATOR_SUBMISSION_PACKET_FILE_COUNT * 2 &&
    row?.operatorExecutionPackRows?.closureReviewDecisionFileNameCount === CURRENT_OPERATOR_SUBMISSION_PACKET_COUNT &&
    row?.operatorExecutionPackRows?.uniqueClosureReviewDecisionFileNameCount === CURRENT_OPERATOR_SUBMISSION_PACKET_COUNT &&
    row?.operatorExecutionPackRows?.totalSemanticRuleCount === CURRENT_OPERATOR_REQUIRED_SEMANTIC_RULE_COUNT &&
    row?.operatorExecutionPackRows?.allRowsHaveCurrentSafePreflightCommandIdentities === true &&
    row?.operatorExecutionPackRows?.allRowsHaveCurrentDefaultForbiddenCommandIdentities === true &&
    row?.operatorExecutionPackRows?.allRowsHaveCurrentClosureReviewDecisionFileNames === true &&
    row?.operatorExecutionPackRows?.canonicalGateBindingsMirrored === true &&
    row?.operatorReadinessGateCurrentEvidence?.gateFound === true &&
    row?.operatorReadinessGateCurrentEvidence?.currentEvidenceMirrorsExecutionPackCounts === true &&
    sameStringMembers(
      row?.operatorReadinessGateCurrentEvidence?.requiredTokens,
      CURRENT_OPERATOR_READINESS_GATE_CURRENT_EVIDENCE_TOKENS
    ) &&
    sameStringMembers(row?.operatorReadinessGateCurrentEvidence?.missingTokens, [])
}

function docPointerSelfTestIncludesGateEvidenceContract(reportSummary) {
  const caseNames = Array.isArray(reportSummary?.selfTest?.cases)
    ? reportSummary.selfTest.cases.map(item => item?.name).filter(item => typeof item === 'string')
    : []
  return caseNames.includes('final readiness operator runbook row summary and gate evidence must keep canonical bindings')
}

function summarizeOpenGateContractSyncArtifactSelection(checked) {
  if (!checked || typeof checked !== 'object' || Array.isArray(checked)) return null
  const entries = Object.entries(CURRENT_OPEN_GATE_CONTRACT_SYNC_SELECTED_FILE_NAMES)
  return {
    selectedFileNames: Object.fromEntries(entries.map(([key]) => [key, checked[key]?.fileName ?? null])),
    selectedArtifactsAllPassed: Object.fromEntries(entries.map(([key]) => [key, checked[key]?.allPassed ?? null])),
    selectedArtifactsPredicatePassed: Object.fromEntries(entries.map(([key]) => [key, checked[key]?.predicatePassed ?? null]))
  }
}

function openGateContractSyncArtifactSelectionCurrent(reportSummary) {
  const selection = reportSummary?.artifactValidation?.selection
  if (!selection) return false
  return Object.entries(CURRENT_OPEN_GATE_CONTRACT_SYNC_SELECTED_FILE_NAMES).every(([key, fileName]) =>
    selection.selectedFileNames?.[key] === fileName &&
    selection.selectedArtifactsAllPassed?.[key] === true &&
    selection.selectedArtifactsPredicatePassed?.[key] === true
  )
}

function openGateContractSyncOwnerReadinessSafePreflightRowsCurrent(reportSummary) {
  const executionPackRows = reportSummary?.artifactValidation?.checked?.docPointerSync
    ?.keyFields?.ownerEvidenceOperatorReadinessRow?.operatorExecutionPackRows
  return executionPackRows?.rowCount === CURRENT_OPERATOR_SUBMISSION_PACKET_COUNT &&
    executionPackRows?.plannedFileNameCount === CURRENT_OPERATOR_SUBMISSION_PACKET_FILE_COUNT * 2 &&
    executionPackRows?.uniquePlannedFileNameCount === CURRENT_OPERATOR_SUBMISSION_PACKET_FILE_COUNT * 2 &&
    executionPackRows?.closureReviewDecisionFileNameCount === CURRENT_OPERATOR_SUBMISSION_PACKET_COUNT &&
    executionPackRows?.uniqueClosureReviewDecisionFileNameCount === CURRENT_OPERATOR_SUBMISSION_PACKET_COUNT &&
    executionPackRows?.totalSemanticRuleCount === CURRENT_OPERATOR_REQUIRED_SEMANTIC_RULE_COUNT &&
    executionPackRows?.allRowsHaveCurrentSafePreflightCommandIdentities === true &&
    executionPackRows?.allRowsHaveCurrentDefaultForbiddenCommandIdentities === true &&
    executionPackRows?.allRowsHaveCurrentClosureReviewDecisionFileNames === true &&
    executionPackRows?.canonicalGateBindingsMirrored === true
}

function summaryFromReport(report) {
  const summary = {
    schemaVersion: report?.schemaVersion ?? null,
    proofKind: report?.proofKind ?? null,
    allPassed: report?.allPassed === true,
    summary: report?.summary ?? null
  }
  if (report?.proofKind === 'r9-completion-audit') {
    summary.selfTest = report.selfTest ?? null
    summary.assertions = report.assertions ?? null
    summary.latestLedger = report.latestLedger ?? null
    summary.latestActionDossier = report.latestActionDossier ?? null
  }
    if (report?.proofKind === 'r9-open-gates-readiness') {
    summary.selfTest = report.selfTest ?? null
    summary.assertions = report.assertions ?? null
    summary.completionGuard = report.completionGuard ?? null
  }
  if (report?.proofKind === 'r9-open-gate-action-dossier') {
    summary.selfTest = report.selfTest ?? null
    summary.assertions = report.assertions ?? null
    summary.actionSummary = report.actionSummary ?? null
    summary.sourceLedger = report.sourceLedger ?? null
    summary.actions = report.actions ?? null
  }
  if (report?.proofKind === 'r9-owner-evidence-submissions') {
    summary.selfTest = report.selfTest ?? null
    summary.assertions = report.assertions ?? null
    summary.currentRevision = report.currentRevision ?? null
    summary.submissionDir = report.submissionDir ?? null
    summary.incomingReadmeEnvironmentGuidanceContract =
      report.incomingReadmeEnvironmentGuidanceContract ?? null
    summary.incomingReadmeSubmissionBindingGuidanceContract =
      report.incomingReadmeSubmissionBindingGuidanceContract ?? null
    summary.incomingReadmeTemplateScaffoldingGuidanceContract =
      report.incomingReadmeTemplateScaffoldingGuidanceContract ?? null
    summary.submissionSummary = report.submissionSummary ?? null
    summary.closureReviewDecisionHashBindingContract = report.closureReviewDecisionHashBindingContract ?? null
    summary.closureReviewDecisionContract = report.closureReviewDecisionContract ?? null
    summary.closureReviewDecisionSummaries = report.closureReviewDecisionSummaries ?? null
    summary.submissions = report.submissions ?? null
    summary.coverageMatrix = report.coverageMatrix ?? null
    summary.auditManifest = {
      schemaVersion: report.auditManifest?.schemaVersion ?? null,
      scannedFileCount: report.auditManifest?.scannedFileCount ?? null,
      entryCount: report.auditManifest?.entryCount ?? null,
      summary: report.auditManifest?.summary ?? null,
      entries: report.auditManifest?.entries ?? null
    }
    summary.coverage = {
      rowCount: Array.isArray(report.coverageMatrix) ? report.coverageMatrix.length : null,
      allRequiredKindsSubmittedOwnerActionIds: report.submissionSummary?.allRequiredKindsSubmittedOwnerActionIds ?? null,
      missingRequiredEvidenceOwnerActionIds: report.submissionSummary?.missingRequiredEvidenceOwnerActionIds ?? null,
      rows: Array.isArray(report.coverageMatrix)
        ? report.coverageMatrix.map(row => ({
            ownerActionId: row.ownerActionId,
            gateId: row.gateId,
            status: row.status,
            productGateClosed: row.productGateClosed,
            acceptedRawEvidenceKinds: row.acceptedRawEvidenceKinds,
            missingRawEvidenceKinds: row.missingRawEvidenceKinds
          }))
      : null
    }
  }
  if (report?.proofKind === 'r9-owner-evidence-operator-readiness') {
    summary.selfTest = report.selfTest ?? null
    summary.assertions = report.assertions ?? null
    summary.currentEvidence = report.currentEvidence ?? null
    summary.operatorSummary = report.summary ?? null
    summary.executionPack = {
      rowCount: Array.isArray(report.executionPack?.rows) ? report.executionPack.rows.length : null,
      submissionPacketCount: Array.isArray(report.executionPack?.submissionPackets)
        ? report.executionPack.submissionPackets.length
        : null,
      submissionPacketFileCount: Array.isArray(report.executionPack?.submissionPackets)
        ? report.executionPack.submissionPackets.reduce((sum, packet) =>
            sum + (Array.isArray(packet?.evidenceFiles) ? packet.evidenceFiles.length : 0), 0)
        : null,
      submissionPacketTemplateBindingCount: Array.isArray(report.executionPack?.submissionPackets)
        ? report.executionPack.submissionPackets.reduce((sum, packet) =>
            sum + (Array.isArray(packet?.evidenceFiles)
              ? packet.evidenceFiles.reduce((fileSum, filePlan) =>
                  fileSum + (Array.isArray(filePlan?.templateFileBindings) ? filePlan.templateFileBindings.length : 0), 0)
              : 0), 0)
        : null,
      rowsWithSubmissionPacketPlan: Array.isArray(report.executionPack?.rows)
        ? report.executionPack.rows.filter(row => row.submissionPacket?.packetKind === 'planned-owner-evidence-submission-packet').length
        : null,
      rowsWithForbiddenCommandQuarantine: Array.isArray(report.executionPack?.rows)
        ? report.executionPack.rows.filter(row =>
            commandPlanQuarantinesDefaultForbiddenCommands(row.commands) &&
            commandPlanQuarantinesDefaultForbiddenCommands(row.submissionPacket?.commands)
          ).length
        : null,
      submissionPacketsWithForbiddenCommandQuarantine: Array.isArray(report.executionPack?.submissionPackets)
        ? report.executionPack.submissionPackets.filter(packet =>
            commandPlanQuarantinesDefaultForbiddenCommands(packet.commands)
          ).length
        : null,
      rowsWithTemplateBoundSubmissionPackets: Array.isArray(report.executionPack?.rows)
        ? report.executionPack.rows.filter(row => Array.isArray(row.submissionPacket?.evidenceFiles) &&
          row.submissionPacket.evidenceFiles.every(filePlan =>
            Array.isArray(filePlan?.templateFileBindings) &&
            filePlan.templateFileBindings.length === (Array.isArray(filePlan?.templatePaths) ? filePlan.templatePaths.length : 0)
          )
        ).length
        : null,
      rowsWithActionDossierContext: Array.isArray(report.executionPack?.rows)
        ? report.executionPack.rows.filter(row =>
            typeof row.actionDossierContext?.requiredCondition === 'string' &&
            row.actionDossierContext.requiredCondition.trim().length > 0 &&
            typeof row.actionDossierContext?.currentBoundary === 'string' &&
            row.actionDossierContext.currentBoundary.trim().length > 0 &&
            row.submissionPacket?.actionDossierContext?.requiredCondition === row.actionDossierContext.requiredCondition &&
            row.submissionPacket?.actionDossierContext?.currentBoundary === row.actionDossierContext.currentBoundary
          ).length
        : null,
      rowsWithClosureReviewDecisionBoundary: Array.isArray(report.executionPack?.rows)
        ? report.executionPack.rows.filter(row =>
            row.closureBoundary?.readyToClaimR9Complete === false &&
            row.closureBoundary?.productGateClosed === false &&
            row.closureBoundary?.closureReviewDecision?.schemaVersion === CURRENT_OPERATOR_CLOSURE_REVIEW_DECISION_SCHEMA_VERSION &&
            row.submissionPacket?.closureBoundary?.readyToClaimR9Complete === false &&
            row.submissionPacket?.closureBoundary?.productGateClosed === false &&
            row.submissionPacket?.closureBoundary?.closureReviewDecision?.schemaVersion === CURRENT_OPERATOR_CLOSURE_REVIEW_DECISION_SCHEMA_VERSION
          ).length
        : null,
      submissionPacketsWithClosureReviewDecisionBoundary: Array.isArray(report.executionPack?.submissionPackets)
        ? report.executionPack.submissionPackets.filter(packet =>
            packet.closureBoundary?.readyToClaimR9Complete === false &&
            packet.closureBoundary?.productGateClosed === false &&
            packet.closureBoundary?.closureReviewDecision?.schemaVersion === CURRENT_OPERATOR_CLOSURE_REVIEW_DECISION_SCHEMA_VERSION
          ).length
        : null,
      closureReviewDecisionFileCount: Array.isArray(report.executionPack?.submissionPackets)
        ? report.executionPack.submissionPackets
          .map(packet => packet.closureBoundary?.closureReviewDecision?.plannedDecisionFileName)
          .filter(Boolean).length
        : null,
      closureReviewDecisionUniqueFileNameCount: Array.isArray(report.executionPack?.submissionPackets)
        ? new Set(report.executionPack.submissionPackets
          .map(packet => packet.closureBoundary?.closureReviewDecision?.plannedDecisionFileName)
          .filter(Boolean)).size
        : null,
      rowsWithSafeClosureReviewDecisionFileIdentity: Array.isArray(report.executionPack?.rows)
        ? report.executionPack.rows.filter(row =>
            typeof row.closureBoundary?.closureReviewDecision?.plannedDecisionFileName === 'string' &&
            row.closureBoundary.closureReviewDecision.plannedDecisionFileName.endsWith('.closure-review-decision.json') &&
            row.submissionPacket?.closureBoundary?.closureReviewDecision?.plannedDecisionFileName ===
              row.closureBoundary.closureReviewDecision.plannedDecisionFileName
          ).length
        : null,
      submissionPacketsWithSafeClosureReviewDecisionFileIdentity: Array.isArray(report.executionPack?.submissionPackets)
        ? report.executionPack.submissionPackets.filter(packet =>
            typeof packet.closureBoundary?.closureReviewDecision?.plannedDecisionFileName === 'string' &&
            packet.closureBoundary.closureReviewDecision.plannedDecisionFileName.endsWith('.closure-review-decision.json')
          ).length
        : null,
      reviewChecklistItemCount: Array.isArray(report.executionPack?.reviewChecklist)
        ? report.executionPack.reviewChecklist.length
        : null,
      rowsWithReviewChecklist: Array.isArray(report.executionPack?.rows)
        ? report.executionPack.rows.filter(row => Array.isArray(row.reviewChecklist) &&
          row.reviewChecklist.length === CURRENT_OPERATOR_REVIEW_CHECKLIST_ITEM_COUNT
        ).length
        : null,
      submissionDirectory: report.executionPack?.submissionDirectory ?? null,
      currentRevision: report.executionPack?.currentRevision ?? null
    }
  }
  if (report?.proofKind === 'r9-open-gate-contract-sync') {
    const checkedArtifacts = report.artifactValidation?.checked &&
      typeof report.artifactValidation.checked === 'object' &&
      !Array.isArray(report.artifactValidation.checked)
      ? report.artifactValidation.checked
      : null
    summary.selfTest = report.selfTest ?? null
    summary.assertions = report.assertions ?? null
    summary.currentContract = report.currentContract ?? null
    summary.sourceValidation = {
      passed: report.sourceValidation?.passed ?? null,
      checkedCount: Array.isArray(report.sourceValidation?.checked) ? report.sourceValidation.checked.length : null
    }
    summary.artifactValidation = {
      passed: report.artifactValidation?.passed ?? null,
      checkedIds: checkedArtifacts ? Object.keys(checkedArtifacts) : null,
      selection: summarizeOpenGateContractSyncArtifactSelection(checkedArtifacts),
      checked: {
        docPointerSync: {
          keyFields: {
            promptCurrentStatusPointersCurrent:
              checkedArtifacts?.docPointerSync?.keyFields?.promptCurrentStatusPointersCurrent ?? null,
            promptCurrentStatusPointerDocumentIds:
              checkedArtifacts?.docPointerSync?.keyFields?.promptCurrentStatusPointerDocumentIds ?? null,
            promptCurrentStatusPointerDocumentCount:
              checkedArtifacts?.docPointerSync?.keyFields?.promptCurrentStatusPointerDocumentCount ?? null,
            ownerEvidenceOperatorReadinessRow:
              openGateContractSyncDocPointerOwnerReadinessRowSummary(report),
            noWindowSuiteRow:
              openGateContractSyncDocPointerNoWindowSuiteRowSummary(report)
          }
        }
      }
    }
  }
  if (report?.proofKind === 'r9-doc-pointer-sync') {
    const checkedDocuments = Array.isArray(report.documentValidation?.checked)
      ? report.documentValidation.checked
      : []
    const checkedArtifacts = Array.isArray(report.artifactValidation?.checked)
      ? report.artifactValidation.checked
      : []
    summary.selfTest = report.selfTest ?? null
    summary.assertions = report.assertions ?? null
    summary.currentEvidence = report.currentEvidence ?? null
    summary.promptCurrentStatusPointers = report.promptCurrentStatusPointers ?? null
    summary.documentCount = checkedDocuments.length
    summary.checkedDocumentIds = docPointerCheckedDocumentIds(checkedDocuments)
    summary.checkedDocumentIdsMatchContract = sameStringMembers(
      summary.checkedDocumentIds,
      CURRENT_DOC_POINTER_CHECKED_DOCUMENT_IDS
    )
    summary.staleReferenceCounts = summarizeDocPointerStaleReferenceCounts(checkedDocuments)
    summary.artifactCount = Array.isArray(report.artifactValidation?.checked)
      ? report.artifactValidation.checked.length
      : null
    summary.checkedArtifactIds = docPointerCheckedArtifactIds(checkedArtifacts)
    summary.noWindowSuiteCheckedRow = summarizeDocPointerNoWindowSuiteCheckedRow(report.artifactValidation?.checked)
    summary.finalReadinessCheckedRow = summarizeDocPointerFinalReadinessCheckedRow(report.artifactValidation?.checked)
  }
  if (report?.proofKind === 'r9-no-window-command-safety') {
    summary.selfTest = report.selfTest ?? null
    summary.assertions = report.assertions ?? null
    summary.checkedFileCount = report.checkedFileCount ?? null
    summary.violationCount = report.violationCount ?? null
    summary.suite = report.suite ?? null
  }
  if (report?.schemaVersion === 'devhub-visible-terminal-consent-proof-v1') {
    summary.consentEnv = report.consentEnv ?? null
    summary.featureBenchEnvs = report.featureBenchEnvs ?? null
    summary.benchFiles = report.benchFiles ?? null
    summary.vitest = report.vitest ?? null
    summary.assertions = report.assertions ?? null
  }
  if (report?.schemaVersion === 'devhub-proof-wrapper-timeouts-v1') {
    summary.checkedCallNames = report.checkedCallNames ?? null
    summary.checkedFileCount = report.checkedFileCount ?? null
    summary.checkedFiles = report.checkedFiles ?? null
    summary.checkedCallCount = report.checkedCallCount ?? null
    summary.calls = report.calls ?? null
    summary.violationCount = report.violationCount ?? null
    summary.violations = report.violations ?? null
    summary.assertions = report.assertions ?? null
  }
  if (report?.schemaVersion === 'devhub-taskmgr-parity-proof-v1') {
    summary.assertions = report.assertions ?? null
  }
  if (report?.schemaVersion === 'devhub-startup-no-false-complete-proof-v1') {
    summary.caseNames = Array.isArray(report.cases)
      ? report.cases.map(item => item?.name).filter(item => typeof item === 'string')
      : null
  }
  return summary
}

function startupNoFalseCompleteContractPassed(reportSummary) {
  return reportSummary?.schemaVersion === 'devhub-startup-no-false-complete-proof-v1' &&
    reportSummary?.proofKind === 'real-readtail-fixture-replay-proof' &&
    reportSummary?.allPassed === true &&
    reportSummary?.summary?.caseCount >= CURRENT_STARTUP_NO_FALSE_COMPLETE_CASE_COUNT &&
    reportSummary?.summary?.failedCaseCount === 0 &&
    Array.isArray(reportSummary?.caseNames) &&
    CURRENT_STARTUP_NO_FALSE_COMPLETE_REQUIRED_CASES.every(caseName => reportSummary.caseNames.includes(caseName))
}

function visibleTerminalConsentContractPassed(reportSummary) {
  return reportSummary?.schemaVersion === 'devhub-visible-terminal-consent-proof-v1' &&
    reportSummary?.proofKind === 'no-visible-terminal-consent-gate-proof' &&
    reportSummary?.allPassed === true &&
    reportSummary?.consentEnv?.name === CURRENT_VISIBLE_TERMINAL_CONSENT_ENV &&
    reportSummary?.consentEnv?.present === false &&
    sameStringMembers(
      reportSummary?.featureBenchEnvs,
      CURRENT_VISIBLE_TERMINAL_FEATURE_BENCH_ENVS
    ) &&
    sameStringMembers(
      reportSummary?.benchFiles,
      CURRENT_VISIBLE_TERMINAL_BENCH_FILES
    ) &&
    reportSummary?.vitest?.status === 0 &&
    reportSummary?.vitest?.signal == null &&
    reportSummary?.vitest?.skippedFiles === CURRENT_VISIBLE_TERMINAL_BENCH_FILES.length &&
    reportSummary?.vitest?.skippedTests === CURRENT_VISIBLE_TERMINAL_SKIPPED_TEST_COUNT &&
    reportSummary?.vitest?.passedTests === 0 &&
    reportSummary?.vitest?.failedFiles === 0 &&
    reportSummary?.vitest?.failedTests === 0 &&
    reportSummary?.vitest?.timedOut === false &&
    reportSummary?.vitest?.timeoutMs === CURRENT_VISIBLE_TERMINAL_PROOF_TIMEOUT_MS &&
    reportSummary?.assertions?.commonConsentUnset === true &&
    reportSummary?.assertions?.featureBenchEnvsSet === true &&
    reportSummary?.assertions?.vitestExitZero === true &&
    reportSummary?.assertions?.allBenchFilesSkipped === true &&
    reportSummary?.assertions?.allBenchTestsSkipped === true &&
    reportSummary?.assertions?.noBenchTestsPassed === true &&
    reportSummary?.assertions?.noFailures === true &&
    reportSummary?.assertions?.liveCliCommandResolutionPortable === true &&
    reportSummary?.assertions?.proofDidNotTimeOut === true
}

function taskmgrParitySourceContractPassed(reportSummary) {
  const allSource = reportSummary?.summary?.allModeRawProcessEnumeration
  const devSource = reportSummary?.summary?.devModeRawProcessEnumeration
  const comparableColumns = reportSummary?.summary?.taskManagerComparableColumns
  const allowedRealSources = ['cim', 'get-process', 'tasklist']
  const independentProcessSource = reportSummary?.summary?.independentProcessSource
  const independentProcessCount = reportSummary?.summary?.independentProcessCount
  const processReferenceMetadataCurrent = independentProcessSource === 'tasklist'
    ? reportSummary?.summary?.tasklistCount === independentProcessCount && reportSummary?.summary?.tasklistError === null
    : independentProcessSource === 'get-process' &&
      reportSummary?.summary?.tasklistCount === null &&
      typeof reportSummary?.summary?.tasklistError === 'string' &&
      reportSummary.summary.tasklistError.length > 0
  return reportSummary?.assertions?.allProcessReachable === true &&
    reportSummary?.assertions?.independentProcessReferenceLive === true &&
    reportSummary?.assertions?.independentProcessReferenceSourceAllowed === true &&
    reportSummary?.assertions?.devModeStrictSubset === true &&
    reportSummary?.assertions?.rawProcessSourceObservable === true &&
    reportSummary?.assertions?.rawProcessSourceAllowed === true &&
    reportSummary?.assertions?.rawProcessSnapshotReuseObservable === true &&
    reportSummary?.assertions?.memoryWithinTolerance === true &&
    reportSummary?.assertions?.memoryDerivesUsedFromAvailableWhenAvailablePresent === true &&
    reportSummary?.assertions?.taskManagerComparableColumnsPresent === true &&
    reportSummary?.assertions?.taskManagerComparableProcessCountPositive === true &&
    reportSummary?.assertions?.taskManagerCpuActivityObserved === true &&
    allowedRealSources.includes(allSource?.source) &&
    devSource?.source === 'cache' &&
    allowedRealSources.includes(devSource?.cachedSource) &&
    devSource?.cachedSource === allSource?.source &&
    Number.isFinite(independentProcessCount) &&
    independentProcessCount > 20 &&
    processReferenceMetadataCurrent &&
    Number.isFinite(reportSummary?.summary?.allModeCount) &&
    Number.isFinite(reportSummary?.summary?.devModeCount) &&
    reportSummary.summary.allModeCount >= reportSummary.summary.devModeCount &&
    reportSummary.summary.devModeCount > 0 &&
    Array.isArray(comparableColumns?.requiredColumns) &&
    CURRENT_TASKMGR_REQUIRED_COMPARABLE_COLUMNS.every(column => comparableColumns.requiredColumns.includes(column)) &&
    Number.isFinite(comparableColumns?.sampledRowCount) &&
    Number.isFinite(comparableColumns?.rowsWithComparableColumns) &&
    Number.isFinite(comparableColumns?.missingColumnRowCount) &&
    comparableColumns.sampledRowCount > 0 &&
    comparableColumns.rowsWithComparableColumns === comparableColumns.sampledRowCount &&
    comparableColumns.missingColumnRowCount === 0 &&
    Number.isFinite(comparableColumns.cpuSampleWindowMs) &&
    comparableColumns.cpuSampleWindowMs >= CURRENT_TASKMGR_MIN_CPU_SAMPLE_WINDOW_MS &&
    Number.isInteger(comparableColumns.positiveCpuRowCount) &&
    comparableColumns.positiveCpuRowCount > 0 &&
    Number.isFinite(comparableColumns.currentProcessCpuPercent) &&
    comparableColumns.currentProcessCpuPercent > 0 &&
    Number.isFinite(comparableColumns.cpuPercentRange?.max) &&
    comparableColumns.cpuPercentRange.max > 0
}

function proofSpecificContractPassed(proof, reportSummary) {
  if (proof.id === 'proof-wrapper-timeouts') {
    return proofWrapperTimeoutReportIsCurrent(reportSummary, rootDir)
  }
  if (proof.id === 'startup-no-false-complete') {
    return startupNoFalseCompleteContractPassed(reportSummary)
  }
  if (proof.id === 'visible-terminal-consent') {
    return visibleTerminalConsentContractPassed(reportSummary)
  }
  if (proof.id === 'taskmgr-parity') {
    return taskmgrParitySourceContractPassed(reportSummary)
  }
  if (proof.id === 'r9-no-window-command-safety') {
    const actualProofScripts = Array.isArray(reportSummary?.suite?.actualProofScripts)
      ? reportSummary.suite.actualProofScripts
      : []
    const requiredProofScripts = [
      'verify-r9-no-window-command-safety.mjs',
      'verify-r9-open-gate-contract-sync.mjs',
      'verify-r9-doc-pointer-sync.mjs',
      'verify-r9-owner-evidence-operator-readiness.mjs'
    ]
    return reportSummary?.schemaVersion === 'devhub-r9-no-window-command-safety-v1' &&
      reportSummary?.proofKind === 'r9-no-window-command-safety' &&
      reportSummary?.allPassed === true &&
      reportSummary?.checkedFileCount === 7 &&
      reportSummary?.violationCount === 0 &&
      reportSummary?.assertions?.noWindowSuiteSourceExists === true &&
      reportSummary?.assertions?.noWindowSuiteClearsVisibleTerminalConsent === true &&
      reportSummary?.assertions?.noWindowSuiteUsesOnlyExpectedProofScripts === true &&
      reportSummary?.assertions?.noWindowSuiteHasNoForbiddenExecutableTokens === true &&
      reportSummary?.assertions?.visibleTerminalConsentCoversEveryKnownLiveBenchFile === true &&
      reportSummary?.assertions?.freshLaunchRunnerRequiresExplicitConsentBeforeSettingBenchEnv === true &&
      requiredProofScripts.every(script => actualProofScripts.includes(script)) &&
      reportSummary?.selfTest?.caseCount >= CURRENT_COMMAND_SAFETY_SELF_TEST_CASE_COUNT &&
      reportSummary?.selfTest?.failedCaseCount === 0
  }
  if (proof.id === 'r9-owner-evidence-submissions') {
    return reportSummary?.assertions?.acceptedSubmissionsHaveTimestampOrderedEvidence === true &&
      reportSummary?.assertions?.acceptedSubmissionsMatchCurrentRevision === true &&
      reportSummary?.assertions?.acceptedSubmissionsHaveNoTemplatePlaceholders === true &&
      reportSummary?.assertions?.submissionsUsePlannedFileIdentities === true &&
      reportSummary?.assertions?.acceptedSubmissionsMatchPlannedFileIdentities === true &&
      reportSummary?.assertions?.auditManifestCoversEveryScannedFile === true &&
      reportSummary?.assertions?.auditManifestHashesEveryScannedFile === true &&
      reportSummary?.assertions?.auditManifestCountsMatchSummary === true &&
      reportSummary?.assertions?.auditManifestAcceptedSubmissionsAreHashBound === true &&
      reportSummary?.assertions?.closureReviewDecisionHashesMatchAcceptedEvidence === true &&
      reportSummary?.assertions?.closureReviewDecisionContractCurrent === true &&
      reportSummary?.assertions?.incomingReadmeObservationKeysCurrent === true &&
      reportSummary?.assertions?.incomingReadmePortableBoundArtifactGuidanceCurrent === true &&
      reportSummary?.assertions?.incomingReadmePlannedFileIdentityGuidanceCurrent === true &&
      reportSummary?.assertions?.incomingReadmeSubmissionBindingGuidanceCurrent === true &&
      reportSummary?.assertions?.incomingReadmeClosureReviewDecisionGuidanceCurrent === true &&
      reportSummary?.assertions?.incomingReadmeCurrentRevisionGuidanceCurrent === true &&
      reportSummary?.assertions?.incomingReadmeReviewStatusGuidanceCurrent === true &&
      reportSummary?.assertions?.incomingReadmeEnvironmentGuidanceCurrent === true &&
      reportSummary?.assertions?.incomingReadmeTemplateScaffoldingGuidanceCurrent === true &&
      reportSummary?.incomingReadmeEnvironmentGuidanceContract?.checked === true &&
      reportSummary?.incomingReadmeEnvironmentGuidanceContract?.required === true &&
      reportSummary?.incomingReadmeEnvironmentGuidanceContract?.path === 'artifacts/r9-owner-evidence-submissions/incoming/README.md' &&
      reportSummary?.incomingReadmeEnvironmentGuidanceContract?.passed === true &&
      Array.isArray(reportSummary?.incomingReadmeEnvironmentGuidanceContract?.missingTokens) &&
      reportSummary.incomingReadmeEnvironmentGuidanceContract.missingTokens.length === 0 &&
      reportSummary?.incomingReadmeSubmissionBindingGuidanceContract?.checked === true &&
      reportSummary?.incomingReadmeSubmissionBindingGuidanceContract?.required === true &&
      reportSummary?.incomingReadmeSubmissionBindingGuidanceContract?.path === 'artifacts/r9-owner-evidence-submissions/incoming/README.md' &&
      reportSummary?.incomingReadmeSubmissionBindingGuidanceContract?.passed === true &&
      Array.isArray(reportSummary?.incomingReadmeSubmissionBindingGuidanceContract?.missingTokens) &&
      reportSummary.incomingReadmeSubmissionBindingGuidanceContract.missingTokens.length === 0 &&
      reportSummary?.incomingReadmeTemplateScaffoldingGuidanceContract?.checked === true &&
      reportSummary?.incomingReadmeTemplateScaffoldingGuidanceContract?.required === true &&
      reportSummary?.incomingReadmeTemplateScaffoldingGuidanceContract?.path === 'artifacts/r9-owner-evidence-submissions/incoming/README.md' &&
      reportSummary?.incomingReadmeTemplateScaffoldingGuidanceContract?.passed === true &&
      Array.isArray(reportSummary?.incomingReadmeTemplateScaffoldingGuidanceContract?.missingTokens) &&
      reportSummary.incomingReadmeTemplateScaffoldingGuidanceContract.missingTokens.length === 0 &&
      reportSummary?.assertions?.templateFilesCarrySemanticReviewGuidance === true &&
      reportSummary?.auditManifest?.schemaVersion === 'devhub-r9-owner-evidence-audit-manifest-v1' &&
      reportSummary?.auditManifest?.entryCount === reportSummary?.auditManifest?.scannedFileCount &&
      Number.isInteger(reportSummary?.submissionSummary?.acceptedSubmissionCount) &&
      Number.isInteger(reportSummary?.submissionSummary?.schemaAcceptedSubmissionCount) &&
      Number.isInteger(reportSummary?.submissionSummary?.blockedSubmissionCount) &&
      Number.isInteger(reportSummary?.submissionSummary?.reviewRejectedSubmissionCount) &&
      Number.isInteger(reportSummary?.submissionSummary?.rejectedSubmissionCount) &&
      reportSummary.submissionSummary.schemaAcceptedSubmissionCount ===
        reportSummary.submissionSummary.acceptedSubmissionCount +
        reportSummary.submissionSummary.blockedSubmissionCount +
        reportSummary.submissionSummary.reviewRejectedSubmissionCount &&
      reportSummary?.submissionSummary?.schemaAcceptedSubmissionsWithPlannedFileIdentities ===
        reportSummary?.submissionSummary?.schemaAcceptedSubmissionCount &&
      reportSummary?.submissionSummary?.acceptedSubmissionsWithPlannedFileIdentities ===
        reportSummary?.submissionSummary?.acceptedSubmissionCount &&
      reportSummary?.auditManifest?.summary?.acceptedSubmissionCount ===
        reportSummary?.submissionSummary?.acceptedSubmissionCount &&
      reportSummary?.auditManifest?.summary?.schemaAcceptedSubmissionCount ===
        reportSummary?.submissionSummary?.schemaAcceptedSubmissionCount &&
      reportSummary?.auditManifest?.summary?.blockedSubmissionCount ===
        reportSummary?.submissionSummary?.blockedSubmissionCount &&
      reportSummary?.auditManifest?.summary?.reviewRejectedSubmissionCount ===
        reportSummary?.submissionSummary?.reviewRejectedSubmissionCount &&
      reportSummary?.auditManifest?.summary?.rejectedSubmissionCount ===
        reportSummary?.submissionSummary?.rejectedSubmissionCount &&
      reportSummary?.closureReviewDecisionContract?.schemaVersion ===
        'devhub-r9-owner-evidence-closure-review-contract-v1' &&
      reportSummary?.closureReviewDecisionContract?.requiredOwnerActionCount === CURRENT_OWNER_ACTION_IDS.length &&
      reportSummary?.closureReviewDecisionContract?.decisionFileCount ===
        reportSummary?.submissionSummary?.skippedClosureReviewDecisionFileCount &&
      reportSummary?.closureReviewDecisionContract?.integrityFailedDecisionCount === 0 &&
      reportSummary?.closureReviewDecisionContract?.passed === true &&
      reportSummary?.selfTest?.caseCount >= CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT &&
      reportSummary?.selfTest?.failedCaseCount === 0
  }
  if (proof.id === 'r9-owner-evidence-operator-readiness') {
    return reportSummary?.assertions?.templatePackCoversEveryRequiredKind === true &&
      reportSummary?.assertions?.actionDossierRequiresActionSafePreflightCommandIdentities === true &&
      reportSummary?.assertions?.actionDossierRequiresActionForbiddenCommandIdentities === true &&
      reportSummary?.assertions?.operatorPlanCoversEveryOpenGate === true &&
      reportSummary?.assertions?.operatorPlanKeepsGateClosureFalse === true &&
      reportSummary?.assertions?.operatorPlanSafePreflightCommandIdentitiesCurrent === true &&
      reportSummary?.assertions?.operatorPlanDefaultForbiddenCommandIdentitiesCurrent === true &&
      reportSummary?.assertions?.executionPackCoversEveryOwnerAction === true &&
      reportSummary?.assertions?.executionPackHasSubmissionVerifierForEveryAction === true &&
      reportSummary?.assertions?.executionPackRequiresCurrentRevisionForEveryAction === true &&
      reportSummary?.assertions?.executionPackPreservesNonClosureBoundary === true &&
      reportSummary?.assertions?.executionPackIncludesRawEvidenceReviewContract === true &&
      reportSummary?.assertions?.executionPackIncludesRawEvidenceSemanticReviewRules === true &&
      reportSummary?.assertions?.executionPackIncludesPortableBoundArtifactPathRules === true &&
      reportSummary?.assertions?.executionPackIncludesSubmissionReviewChecklist === true &&
      reportSummary?.assertions?.executionPackIncludesSubmissionPacketPlan === true &&
      reportSummary?.assertions?.executionPackUsesSafeSubmissionFileIdentities === true &&
      reportSummary?.assertions?.executionPackQuarantinesDefaultForbiddenCommands === true &&
      reportSummary?.assertions?.executionPackUsesCurrentSafePreflightCommandIdentities === true &&
      reportSummary?.assertions?.executionPackBindsSubmissionPacketsToTemplateFiles === true &&
      reportSummary?.assertions?.executionPackBindsActionDossierContext === true &&
      reportSummary?.assertions?.executionPackRequiresIndependentClosureReviewDecision === true &&
      reportSummary?.assertions?.executionPackUsesSafeClosureReviewDecisionFileIdentities === true &&
      reportSummary?.operatorSummary?.openGateCount === 7 &&
      reportSummary?.operatorSummary?.requiredRawEvidenceKindCount === 8 &&
      reportSummary?.operatorSummary?.executionPackRowCount === 7 &&
      reportSummary?.operatorSummary?.reviewChecklistItemCount === CURRENT_OPERATOR_REVIEW_CHECKLIST_ITEM_COUNT &&
      reportSummary?.operatorSummary?.executionPackRowsWithReviewChecklist === 7 &&
      reportSummary?.operatorSummary?.submissionPacketCount === CURRENT_OPERATOR_SUBMISSION_PACKET_COUNT &&
      reportSummary?.operatorSummary?.submissionPacketFileCount === CURRENT_OPERATOR_SUBMISSION_PACKET_FILE_COUNT &&
      reportSummary?.operatorSummary?.submissionPacketTemplateBindingCount === CURRENT_OPERATOR_SUBMISSION_PACKET_TEMPLATE_BINDING_COUNT &&
      reportSummary?.operatorSummary?.submissionPacketUniqueFileNameCount === CURRENT_OPERATOR_SUBMISSION_PACKET_FILE_COUNT * 2 &&
      reportSummary?.operatorSummary?.executionPackRowsWithSafeSubmissionFileIdentities === 7 &&
      reportSummary?.operatorSummary?.submissionPacketsWithSafeFileIdentities === 7 &&
      reportSummary?.operatorSummary?.executionPackRowsWithSubmissionPacketPlan === 7 &&
      reportSummary?.operatorSummary?.executionPackRowsWithForbiddenCommandQuarantine === 7 &&
      reportSummary?.operatorSummary?.submissionPacketsWithForbiddenCommandQuarantine === 7 &&
      reportSummary?.operatorSummary?.operatorPlanRowsWithCurrentSafePreflightCommandIdentities === 7 &&
      reportSummary?.operatorSummary?.executionPackRowsWithCurrentSafePreflightCommandIdentities === 7 &&
      reportSummary?.operatorSummary?.submissionPacketsWithCurrentSafePreflightCommandIdentities === 7 &&
      reportSummary?.operatorSummary?.operatorPlanRowsWithCurrentDefaultForbiddenCommandIdentities === 7 &&
      reportSummary?.operatorSummary?.executionPackRowsWithCurrentDefaultForbiddenCommandIdentities === 7 &&
      reportSummary?.operatorSummary?.submissionPacketsWithCurrentDefaultForbiddenCommandIdentities === 7 &&
      reportSummary?.operatorSummary?.executionPackRowsWithTemplateBoundSubmissionPackets === 7 &&
      reportSummary?.operatorSummary?.executionPackRowsWithActionDossierContext === 7 &&
      reportSummary?.operatorSummary?.submissionPacketsWithActionDossierContext === 7 &&
      reportSummary?.operatorSummary?.executionPackRowsWithClosureReviewDecisionBoundary === 7 &&
      reportSummary?.operatorSummary?.submissionPacketsWithClosureReviewDecisionBoundary === 7 &&
      reportSummary?.operatorSummary?.closureReviewDecisionFileCount === 7 &&
      reportSummary?.operatorSummary?.closureReviewDecisionUniqueFileNameCount === 7 &&
      reportSummary?.operatorSummary?.executionPackRowsWithSafeClosureReviewDecisionFileIdentity === 7 &&
      reportSummary?.operatorSummary?.submissionPacketsWithSafeClosureReviewDecisionFileIdentity === 7 &&
      reportSummary?.operatorSummary?.requiredRawEvidenceSemanticRuleCount === CURRENT_OPERATOR_REQUIRED_SEMANTIC_RULE_COUNT &&
      reportSummary?.operatorSummary?.executionPackRowsWithSemanticReviewRules === 7 &&
      reportSummary?.operatorSummary?.submissionPacketsWithSemanticReviewRules === 7 &&
      reportSummary?.operatorSummary?.executionPackRowsWithPortableBoundArtifactPathRules === 7 &&
      reportSummary?.operatorSummary?.submissionPacketsWithPortableBoundArtifactPathRules === 7 &&
      reportSummary?.executionPack?.rowCount === 7 &&
      reportSummary?.executionPack?.submissionPacketCount === CURRENT_OPERATOR_SUBMISSION_PACKET_COUNT &&
      reportSummary?.executionPack?.submissionPacketFileCount === CURRENT_OPERATOR_SUBMISSION_PACKET_FILE_COUNT &&
      reportSummary?.executionPack?.submissionPacketTemplateBindingCount === CURRENT_OPERATOR_SUBMISSION_PACKET_TEMPLATE_BINDING_COUNT &&
      reportSummary?.executionPack?.rowsWithSubmissionPacketPlan === 7 &&
      reportSummary?.executionPack?.rowsWithForbiddenCommandQuarantine === 7 &&
      reportSummary?.executionPack?.submissionPacketsWithForbiddenCommandQuarantine === 7 &&
      reportSummary?.executionPack?.rowsWithTemplateBoundSubmissionPackets === 7 &&
      reportSummary?.executionPack?.rowsWithActionDossierContext === 7 &&
      reportSummary?.executionPack?.rowsWithClosureReviewDecisionBoundary === 7 &&
      reportSummary?.executionPack?.submissionPacketsWithClosureReviewDecisionBoundary === 7 &&
      reportSummary?.executionPack?.closureReviewDecisionFileCount === 7 &&
      reportSummary?.executionPack?.closureReviewDecisionUniqueFileNameCount === 7 &&
      reportSummary?.executionPack?.rowsWithSafeClosureReviewDecisionFileIdentity === 7 &&
      reportSummary?.executionPack?.submissionPacketsWithSafeClosureReviewDecisionFileIdentity === 7 &&
      reportSummary?.executionPack?.reviewChecklistItemCount === CURRENT_OPERATOR_REVIEW_CHECKLIST_ITEM_COUNT &&
      reportSummary?.executionPack?.rowsWithReviewChecklist === 7 &&
      reportSummary?.selfTest?.caseCount >= CURRENT_OPERATOR_READINESS_SELF_TEST_CASE_COUNT &&
      reportSummary?.selfTest?.failedCaseCount === 0
  }
  if (proof.id === 'r9-open-gate-action-dossier') {
    const closureState = closureStateFromCompletionGuard(reportSummary?.sourceLedger?.completionGuard)
    const actions = Array.isArray(reportSummary?.actions) ? reportSummary.actions : []
    return closureState !== null &&
      reportSummary?.assertions?.sourceLedgerSelfTestPassed === true &&
      reportSummary?.assertions?.sourceLedgerSemanticOwnerEvidenceRequired === true &&
      reportSummary?.assertions?.sourceLedgerTimestampOrderedOwnerEvidenceRequired === true &&
      reportSummary?.assertions?.sourceLedgerCurrentRevisionOwnerEvidenceRequired === true &&
      reportSummary?.assertions?.sourceLedgerPlannedOwnerEvidenceFileIdentitiesRequired === true &&
      reportSummary?.assertions?.sourceLedgerOperatorReadinessTemplateBindingsRequired === true &&
      reportSummary?.assertions?.sourceLedgerOperatorReadinessSemanticRulesRequired === true &&
      reportSummary?.assertions?.sourceLedgerOperatorReadinessForbiddenCommandQuarantineRequired === true &&
      reportSummary?.assertions?.sourceLedgerOperatorReadinessSafeSubmissionFileIdentitiesRequired === true &&
      reportSummary?.assertions?.sourceLedgerOperatorReadinessClosureReviewDecisionRequired === true &&
      reportSummary?.assertions?.sourceLedgerOwnerEvidenceClosureContractRequired === true &&
      reportSummary?.assertions?.sourceLedgerDocPointerOperatorExecutionPackMirrorsRequired === true &&
      reportSummary?.assertions?.sourceLedgerCompletionGuardMirrorsOwnerEvidenceSummary === true &&
      reportSummary?.assertions?.sourceLedgerCanonicalPathBound === true &&
      reportSummary?.assertions?.sourceLedgerStillIncomplete === true &&
      reportSummary?.assertions?.canonicalOpenGateSet === true &&
      reportSummary?.assertions?.actionCountMatchesOpenGateCount === true &&
      reportSummary?.assertions?.everyActionMatchesRequiredFlags === true &&
      reportSummary?.assertions?.explicitConsentBoundariesRecorded === true &&
      reportSummary?.assertions?.actionSafePreflightCommandIdentitiesCurrent === true &&
      reportSummary?.actionSummary?.actionsWithCurrentSafePreflightCommandIdentities === closureState.openGateCount &&
      reportSummary?.assertions?.actionDefaultForbiddenCommandIdentitiesCurrent === true &&
      reportSummary?.sourceLedger?.readyToClaimR9Complete === (closureState.openGateCount === 0) &&
      reportSummary?.sourceLedger?.openGateCount === closureState.openGateCount &&
      sameStringMembers(reportSummary?.sourceLedger?.openGateIds, closureState.openGateIds) &&
      completionSummaryMatchesClosureState(reportSummary?.sourceLedger?.completionGuard, closureState) &&
      reportSummary?.sourceLedger?.selfTest?.caseCount >= CURRENT_READINESS_SELF_TEST_CASE_COUNT &&
      reportSummary?.sourceLedger?.selfTest?.failedCaseCount === 0 &&
      reportSummary?.actionSummary?.actionCount === closureState.openGateCount &&
      actions.length === closureState.openGateCount &&
      sameStringMembers(actions.map(action => action?.id), closureState.openGateIds) &&
      reportSummary?.selfTest?.caseCount >= CURRENT_ACTION_DOSSIER_SELF_TEST_CASE_COUNT &&
      reportSummary?.selfTest?.failedCaseCount === 0
  }
  if (proof.id === 'r9-completion-audit') {
    const closureState = closureStateFromCompletionGuard(reportSummary?.latestLedger?.completionGuard)
    return closureState !== null &&
      reportSummary?.assertions?.latestLedgerFound === true &&
      reportSummary?.assertions?.latestActionDossierFound === true &&
      reportSummary?.assertions?.latestLedgerSelectionStrategyBound === true &&
      reportSummary?.assertions?.latestActionDossierSelectionStrategyBound === true &&
      reportSummary?.assertions?.latestLedgerCanonicalPathBound === true &&
      reportSummary?.assertions?.latestActionDossierCanonicalPathBound === true &&
      reportSummary?.assertions?.latestActionDossierSourceLedgerCanonicalPathBound === true &&
      reportSummary?.assertions?.latestLedgerSelfTestPassed === true &&
      reportSummary?.assertions?.latestLedgerHasCoverageAwareOwnerEvidence === true &&
      reportSummary?.assertions?.latestLedgerHasSemanticOwnerEvidence === true &&
      reportSummary?.assertions?.latestLedgerHasTimestampOrderedOwnerEvidence === true &&
      reportSummary?.assertions?.latestLedgerHasCurrentRevisionOwnerEvidence === true &&
      reportSummary?.assertions?.latestLedgerHasPlannedOwnerEvidenceFileIdentities === true &&
      reportSummary?.assertions?.latestLedgerHasOperatorReadinessTemplateBindings === true &&
      reportSummary?.assertions?.latestLedgerHasOperatorReadinessSemanticRules === true &&
      reportSummary?.assertions?.latestLedgerHasOperatorReadinessForbiddenCommandQuarantine === true &&
      reportSummary?.assertions?.latestLedgerHasOperatorReadinessSafeSubmissionFileIdentities === true &&
      reportSummary?.assertions?.latestLedgerHasOperatorReadinessClosureReviewDecision === true &&
      reportSummary?.assertions?.latestLedgerHasOwnerEvidenceClosureContract === true &&
      reportSummary?.assertions?.latestLedgerHasDocPointerOperatorExecutionPackMirrors === true &&
      reportSummary?.assertions?.latestLedgerCompletionGuardMirrorsOwnerEvidenceSummary === true &&
      reportSummary?.assertions?.ledgerRejectsCompletion === true &&
      reportSummary?.assertions?.canonicalOpenGateSet === true &&
      reportSummary?.assertions?.actionDossierRequiresCompletionGuardOwnerEvidenceMirror === true &&
      reportSummary?.assertions?.actionDossierRequiresPlannedOwnerEvidenceFileIdentities === true &&
      reportSummary?.assertions?.actionDossierRequiresOperatorReadinessTemplateBindings === true &&
      reportSummary?.assertions?.actionDossierRequiresOperatorReadinessSemanticRules === true &&
      reportSummary?.assertions?.actionDossierRequiresOperatorReadinessForbiddenCommandQuarantine === true &&
      reportSummary?.assertions?.actionDossierRequiresOperatorReadinessSafeSubmissionFileIdentities === true &&
      reportSummary?.assertions?.actionDossierRequiresOperatorReadinessClosureReviewDecision === true &&
      reportSummary?.assertions?.actionDossierRequiresOwnerEvidenceClosureContract === true &&
      reportSummary?.assertions?.actionDossierRequiresDocPointerOperatorExecutionPackMirrors === true &&
      reportSummary?.assertions?.actionDossierRequiresActionForbiddenCommandIdentities === true &&
      reportSummary?.assertions?.actionDossierDefaultForbiddenCommandIdentitiesCurrent === true &&
      reportSummary?.latestLedger?.readyToClaimR9Complete === (closureState.openGateCount === 0) &&
      completionSummaryMatchesClosureState(reportSummary?.latestLedger?.completionGuard, closureState) &&
      reportSummary?.latestLedger?.expectedPath === 'artifacts/r9-open-gates-readiness/2026-06-09-r9-open-gates-readiness-open-gate-contract-sync-refresh.json' &&
      reportSummary?.latestLedger?.selectionStrategy === 'current-open-gate-contract-sync-refresh-json' &&
      reportSummary?.latestLedger?.selfTest?.caseCount >= CURRENT_READINESS_SELF_TEST_CASE_COUNT &&
      reportSummary?.latestLedger?.selfTest?.failedCaseCount === 0 &&
      reportSummary?.latestActionDossier?.expectedPath === 'artifacts/r9-open-gate-action-dossier/2026-06-09-r9-open-gate-action-dossier-open-gate-contract-sync-final.json' &&
      reportSummary?.latestActionDossier?.selectionStrategy === 'current-open-gate-contract-sync-final-json' &&
      reportSummary?.latestActionDossier?.selfTest?.caseCount >= CURRENT_ACTION_DOSSIER_SELF_TEST_CASE_COUNT &&
      reportSummary?.latestActionDossier?.selfTest?.failedCaseCount === 0 &&
      reportSummary?.selfTest?.caseCount >= CURRENT_COMPLETION_AUDIT_SELF_TEST_CASE_COUNT &&
      reportSummary?.selfTest?.failedCaseCount === 0
  }
  if (proof.id === 'r9-open-gate-contract-sync') {
    const closureState = closureStateFromCompletionGuard(reportSummary?.currentContract)
    return closureState !== null &&
      reportSummary?.assertions?.sourceContractTokensPresent === true &&
      reportSummary?.assertions?.ownerEvidenceCoverageMatchesCanonicalContract === true &&
      reportSummary?.assertions?.actionDossierMatchesCanonicalContract === true &&
      reportSummary?.assertions?.readinessOpenGateSetMatchesCanonicalContract === true &&
      reportSummary?.assertions?.completionAuditMatchesCanonicalContract === true &&
      reportSummary?.assertions?.docPointerSyncMatchesCanonicalContract === true &&
      reportSummary?.assertions?.docPointerSyncPromptCurrentStatusPointersCurrent === true &&
      reportSummary?.assertions?.ownerEvidenceClosureReviewContractCurrent === true &&
      reportSummary?.assertions?.noWindowCommandSafetyKnowsContractSync === true &&
      reportSummary?.assertions?.noWindowCommandSafetyKnowsOperatorReadiness === true &&
      reportSummary?.assertions?.noWindowCommandSafetyKnowsDocPointerSync === true &&
      reportSummary?.assertions?.noWindowSuiteSourceIncludesContractSync === true &&
      reportSummary?.assertions?.noWindowSuiteSourceIncludesOperatorReadiness === true &&
      reportSummary?.assertions?.noWindowSuiteSourceIncludesDocPointerSync === true &&
      openGateContractSyncArtifactSelectionCurrent(reportSummary) &&
      openGateContractSyncDocPointerOwnerReadinessRowCurrent(
        reportSummary?.artifactValidation?.checked?.docPointerSync?.keyFields?.ownerEvidenceOperatorReadinessRow
      ) &&
      openGateContractSyncDocPointerNoWindowSuiteRowCurrent(
        reportSummary?.artifactValidation?.checked?.docPointerSync?.keyFields?.noWindowSuiteRow
      ) &&
      completionSummaryMatchesClosureState(reportSummary?.currentContract, closureState) &&
      reportSummary?.currentContract?.ownerActionCount === 7 &&
      reportSummary?.currentContract?.rawEvidenceKindCount === 8 &&
      reportSummary?.currentContract?.closedMachineGateCount === CURRENT_CLOSED_MACHINE_GATE_COUNT &&
      reportSummary?.currentContract?.noWindowProofCountPerRound === 14 &&
      reportSummary?.currentContract?.noWindowTotalProofRuns === 140 &&
      reportSummary?.currentContract?.docPointerCheckedDocumentCount === CURRENT_DOC_POINTER_CHECKED_DOCUMENT_COUNT &&
      reportSummary?.currentContract?.docPointerCheckedArtifactCount === CURRENT_DOC_POINTER_CHECKED_ARTIFACT_COUNT &&
      sameStringMembers(
        reportSummary?.currentContract?.docPointerCheckedArtifactIds,
        CURRENT_DOC_POINTER_CHECKED_ARTIFACT_IDS
      ) &&
      reportSummary?.currentContract?.docPointerPromptCurrentStatusPointersCurrent === true &&
      sameStringMembers(
        reportSummary?.currentContract?.docPointerPromptCurrentStatusPointerDocumentIds,
        CURRENT_PROMPT_STATUS_POINTER_DOCUMENT_IDS
      ) &&
      reportSummary?.currentContract?.docPointerPromptCurrentStatusPointerDocumentCount ===
        CURRENT_PROMPT_STATUS_POINTER_DOCUMENT_IDS.length &&
      reportSummary?.artifactValidation?.checked?.docPointerSync?.keyFields
        ?.promptCurrentStatusPointersCurrent === true &&
      sameStringMembers(
        reportSummary?.artifactValidation?.checked?.docPointerSync?.keyFields
          ?.promptCurrentStatusPointerDocumentIds,
        CURRENT_PROMPT_STATUS_POINTER_DOCUMENT_IDS
      ) &&
      reportSummary?.artifactValidation?.checked?.docPointerSync?.keyFields
        ?.promptCurrentStatusPointerDocumentCount === CURRENT_PROMPT_STATUS_POINTER_DOCUMENT_IDS.length &&
      reportSummary?.currentContract?.docPointerSelfTestCaseCount >= CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT &&
      reportSummary?.selfTest?.caseCount >= CURRENT_OPEN_GATE_CONTRACT_SYNC_SELF_TEST_CASE_COUNT &&
      reportSummary?.selfTest?.failedCaseCount === 0
  }
  if (proof.id === 'r9-doc-pointer-sync') {
    const closureState = closureStateFromCompletionGuard(reportSummary?.currentEvidence)
    return closureState !== null &&
      reportSummary?.assertions?.finalReadinessSelectsIncomingOwnerEvidence === true &&
      reportSummary?.assertions?.templatePackProofNotClassifiedAsEvidence === true &&
      reportSummary?.assertions?.currentIncomingOwnerEvidenceReadmeObservationKeysCurrent === true &&
      reportSummary?.assertions?.currentIncomingOwnerEvidencePortableBoundArtifactGuidanceCurrent === true &&
      reportSummary?.assertions?.currentIncomingOwnerEvidencePlannedFileIdentityGuidanceCurrent === true &&
      reportSummary?.assertions?.currentIncomingOwnerEvidenceSubmissionBindingGuidanceCurrent === true &&
      reportSummary?.assertions?.currentIncomingOwnerEvidenceClosureReviewDecisionGuidanceCurrent === true &&
      reportSummary?.assertions?.currentIncomingOwnerEvidenceCurrentRevisionGuidanceCurrent === true &&
      reportSummary?.assertions?.currentIncomingOwnerEvidenceReviewStatusGuidanceCurrent === true &&
      reportSummary?.assertions?.currentIncomingOwnerEvidenceEnvironmentGuidanceCurrent === true &&
      reportSummary?.assertions?.currentIncomingOwnerEvidenceTemplateScaffoldingGuidanceCurrent === true &&
      reportSummary?.assertions?.promptCurrentStatusPointersCurrent === true &&
      reportSummary?.assertions?.noWindowSuiteChildProofSelfTestCountsCurrent === true &&
      completionSummaryMatchesClosureState(reportSummary?.currentEvidence, closureState) &&
      reportSummary?.currentEvidence?.selfTestCases?.ownerEvidence >= CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT &&
      reportSummary?.currentEvidence?.selfTestCases?.operatorReadiness >= CURRENT_OPERATOR_READINESS_SELF_TEST_CASE_COUNT &&
      reportSummary?.currentEvidence?.selfTestCases?.readiness >= CURRENT_READINESS_SELF_TEST_CASE_COUNT &&
      reportSummary?.currentEvidence?.selfTestCases?.docPointer >= CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT &&
      reportSummary?.currentEvidence?.selfTestCases?.actionDossier >= CURRENT_ACTION_DOSSIER_SELF_TEST_CASE_COUNT &&
      reportSummary?.currentEvidence?.selfTestCases?.completionAudit >= CURRENT_COMPLETION_AUDIT_SELF_TEST_CASE_COUNT &&
      reportSummary?.currentEvidence?.selfTestCases?.openGateContractSync >= CURRENT_OPEN_GATE_CONTRACT_SYNC_SELF_TEST_CASE_COUNT &&
      reportSummary?.documentCount === CURRENT_DOC_POINTER_CHECKED_DOCUMENT_COUNT &&
      reportSummary?.checkedDocumentIdsMatchContract === true &&
      sameStringMembers(reportSummary?.checkedDocumentIds, CURRENT_DOC_POINTER_CHECKED_DOCUMENT_IDS) &&
      reportSummary?.promptCurrentStatusPointers?.current === true &&
      sameStringMembers(
        reportSummary?.promptCurrentStatusPointers?.checkedDocumentIds,
        CURRENT_PROMPT_STATUS_POINTER_DOCUMENT_IDS
      ) &&
      reportSummary?.promptCurrentStatusPointers?.checkedDocumentCount ===
        CURRENT_PROMPT_STATUS_POINTER_DOCUMENT_IDS.length &&
      reportSummary?.artifactCount === CURRENT_DOC_POINTER_CHECKED_ARTIFACT_COUNT &&
      sameStringMembers(reportSummary?.checkedArtifactIds, CURRENT_DOC_POINTER_CHECKED_ARTIFACT_IDS) &&
      reportSummary?.staleReferenceCounts?.rowCount === CURRENT_DOC_POINTER_CHECKED_DOCUMENT_COUNT &&
      reportSummary?.staleReferenceCounts?.rowsWithAllZero === CURRENT_DOC_POINTER_CHECKED_DOCUMENT_COUNT &&
      reportSummary?.staleReferenceCounts?.rowsWithMissingStaleReferenceCounts === 0 &&
      reportSummary?.staleReferenceCounts?.staleCurrentReferenceCountTotal === 0 &&
      reportSummary?.staleReferenceCounts?.staleDocPointerCountReferenceCountTotal === 0 &&
      reportSummary?.staleReferenceCounts?.staleEvidenceChainCountReferenceCountTotal === 0 &&
      reportSummary?.staleReferenceCounts?.allRowsExposeZeroStaleReferenceCounts === true &&
      docPointerNoWindowSuiteCheckedRowContractOk(reportSummary?.noWindowSuiteCheckedRow) &&
      (
        docPointerFinalReadinessCheckedRowContractOk(reportSummary?.finalReadinessCheckedRow) ||
        (
          reportSummary?.noWindowSuiteCheckedRow?.inProgressBootstrap === true &&
          reportSummary?.finalReadinessCheckedRow?.path === 'artifacts/r9-open-gates-readiness/2026-06-09-r9-open-gates-readiness-open-gate-contract-sync-final.json' &&
          reportSummary?.finalReadinessCheckedRow?.passed === true &&
          docPointerSelfTestIncludesGateEvidenceContract(reportSummary)
        )
      ) &&
      reportSummary?.selfTest?.caseCount >= CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT &&
      reportSummary?.selfTest?.failedCaseCount === 0
  }
  return true
}

const args = parseArguments(process.argv.slice(2))
const suiteStartedAt = new Date()
const suiteId = timestampForFile()
const suiteDir = join(rootDir, 'artifacts', 'r9-no-window-proof-suite', suiteId)
mkdirSync(suiteDir, { recursive: true })
const suiteReportPath = args.reportPath ??
  (args.selfTestRequested ? implicitSelfTestReportPath() : join(suiteDir, 'r9-no-window-proof-suite.json'))
const suiteReportRelativePath = relative(rootDir, suiteReportPath).replace(/\\/g, '/')
const suiteTempDir = join(suiteDir, 'tmp')
mkdirSync(suiteTempDir, { recursive: true })
const writePreservationSelfTest = runSuiteWritePreservationSelfTest()

function runProof(proof, artifactPath) {
  const scriptPath = join(rootDir, 'scripts', proof.script)
  const startedAt = Date.now()
  const suiteBootstrapReportPath = [
    'r9-open-gate-contract-sync',
    'r9-doc-pointer-sync'
  ].includes(proof.id)
    ? CURRENT_NO_WINDOW_PROOF_SUITE_FINAL_PATH
    : suiteReportRelativePath

  if (!existsSync(scriptPath)) {
    return {
      id: proof.id,
      ok: false,
      script: relative(rootDir, scriptPath),
      artifactPath: relative(rootDir, artifactPath),
      artifactPathExistsAtWrite: false,
      durationMs: 0,
      status: null,
      signal: null,
      error: 'missing-script',
      stdout: '',
      stderr: ''
    }
  }

  const result = spawnSync(process.execPath, [scriptPath, '--report', artifactPath], {
    cwd: rootDir,
    env: {
      ...process.env,
      TEMP: suiteTempDir,
      TMP: suiteTempDir,
      TMPDIR: suiteTempDir,
      DEVHUB_ALLOW_VISIBLE_TERMINAL_BENCH: '',
      DEVHUB_R9_FINAL_READINESS_REFRESH_IN_PROGRESS: [
        'r9-open-gate-action-dossier',
        'r9-completion-audit'
      ].includes(proof.id) ? '1' : '',
      DEVHUB_R9_DOC_POINTER_SYNC_REFRESH_IN_PROGRESS: proof.id === 'r9-open-gate-contract-sync' ? '1' : '',
      DEVHUB_R9_NO_WINDOW_SUITE_IN_PROGRESS: proof.id === 'r9-doc-pointer-sync' ? '1' : '',
      DEVHUB_R9_NO_WINDOW_SUITE_REPORT_PATH: suiteBootstrapReportPath
    },
    encoding: 'utf8',
    timeout: DEFAULT_PROOF_TIMEOUT_MS,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe']
  })
  const durationMs = Date.now() - startedAt
  const stdout = outputExcerpt(result.stdout)
  const stderr = outputExcerpt(result.stderr)

  let reportSummary = null
  let reportReadError = null
  const artifactPathExistsAtWrite = existsSync(artifactPath)
  if (artifactPathExistsAtWrite) {
    try {
      reportSummary = summaryFromReport(readJson(artifactPath))
    } catch (error) {
      reportReadError = error instanceof Error ? error.message : String(error)
    }
  } else {
    reportReadError = 'artifact-not-written'
  }

  const proofSpecificContractOk = proofSpecificContractPassed(proof, reportSummary)
  const ok = result.status === 0 && reportReadError === null && reportSummary?.allPassed === true && proofSpecificContractOk
  return {
    id: proof.id,
    ok,
    script: relative(rootDir, scriptPath),
    artifactPath: relative(rootDir, artifactPath),
    artifactPathExistsAtWrite,
    durationMs,
    status: result.status,
    signal: result.signal,
    timedOut: result.error?.code === 'ETIMEDOUT',
    error: result.error
      ? {
          code: result.error.code ?? null,
          message: result.error.message
        }
      : null,
    report: reportSummary,
    reportReadError,
    proofSpecificContractOk,
    stdout,
    stderr
  }
}

const rounds = []

for (let roundIndex = 0; roundIndex < args.repeatCount; roundIndex += 1) {
  const roundNumber = roundIndex + 1
  const roundStartedAt = Date.now()
  const roundDir = args.repeatCount === 1
    ? suiteDir
    : join(suiteDir, `round-${String(roundNumber).padStart(2, '0')}`)
  mkdirSync(roundDir, { recursive: true })
  const proofResults = []

  for (const proof of PROOFS) {
    const artifactPath = join(roundDir, proof.artifactName)
    const proofResult = runProof(proof, artifactPath)
    proofResults.push(proofResult)
    console.log(`[DevHub][R9NoWindowProofSuite] round ${roundNumber}/${args.repeatCount} ${proof.id}: ${proofResult.ok ? 'PASS' : 'FAIL'} (${proofResult.durationMs}ms)`)
  }

  const failedProofs = proofResults.filter(item => !item.ok).map(item => item.id)
  rounds.push({
    round: roundNumber,
    ok: failedProofs.length === 0,
    durationMs: Date.now() - roundStartedAt,
    proofCount: proofResults.length,
    failedProofCount: failedProofs.length,
    failedProofs,
    proofs: proofResults
  })
}

const childSelfTestCountContract = summarizeChildSelfTestCountContract(rounds)
const proofIdContract = summarizeProofIdContract(rounds)
const openGateContractSyncOwnerReadinessSafePreflightRowContract =
  summarizeOpenGateContractSyncOwnerReadinessSafePreflightRowContract(rounds)
const operatorExecutionPackMirrorContract = summarizeOperatorExecutionPackMirrorContract(rounds)
const visibleTerminalConsentChildContract = summarizeVisibleTerminalConsentChildContract(rounds)
const proofWrapperTimeoutsChildContract = summarizeProofWrapperTimeoutsChildContract(rounds)
for (const round of rounds) {
  round.childProofSelfTestCountsCurrent = !childSelfTestCountContract.failedProofRuns
    .some(item => item.round === round.round)
  round.proofIdsMatchCurrentContract = !proofIdContract.failedRows
    .some(item => item.round === round.round)
  round.openGateContractSyncChildOwnerReadinessSafePreflightRowsCurrent =
    !openGateContractSyncOwnerReadinessSafePreflightRowContract.failedProofRuns
      .some(item => item.round === round.round)
  round.operatorExecutionPackMirrorContractCurrent =
    !operatorExecutionPackMirrorContract.failedProofRuns
      .some(item => item.round === round.round)
  round.visibleTerminalConsentChildCurrent =
    !visibleTerminalConsentChildContract.failedProofRuns
      .some(item => item.round === round.round)
  round.proofWrapperTimeoutsChildCurrent =
    !proofWrapperTimeoutsChildContract.failedProofRuns
      .some(item => item.round === round.round)
}
const failedRoundSet = new Set(rounds.filter(item => !item.ok).map(item => item.round))
for (const failedRound of childSelfTestCountContract.failedRounds) {
  failedRoundSet.add(failedRound)
}
for (const failedRound of proofIdContract.failedRounds) {
  failedRoundSet.add(failedRound)
}
for (const failedRound of openGateContractSyncOwnerReadinessSafePreflightRowContract.failedRounds) {
  failedRoundSet.add(failedRound)
}
for (const failedRound of operatorExecutionPackMirrorContract.failedRounds) {
  failedRoundSet.add(failedRound)
}
for (const failedRound of visibleTerminalConsentChildContract.failedRounds) {
  failedRoundSet.add(failedRound)
}
for (const failedRound of proofWrapperTimeoutsChildContract.failedRounds) {
  failedRoundSet.add(failedRound)
}
const failedRounds = [...failedRoundSet].sort((a, b) => a - b)
const failedProofRunMap = new Map()
for (const failedRun of rounds.flatMap(round =>
  round.proofs
    .filter(proof => !proof.ok)
    .map(proof => ({ round: round.round, id: proof.id }))
)) {
  failedProofRunMap.set(`${failedRun.round}:${failedRun.id}`, failedRun)
}
for (const failedRun of childSelfTestCountContract.failedProofRuns) {
  failedProofRunMap.set(`${failedRun.round}:${failedRun.id}`, {
    round: failedRun.round,
    id: failedRun.id,
    reason: 'child-self-test-count-contract',
    failedChecks: failedRun.failedChecks
  })
}
for (const failedRow of proofIdContract.failedRows) {
  failedProofRunMap.set(`${failedRow.round}:proof-id-contract`, {
    round: failedRow.round,
    id: 'proof-id-contract',
    reason: 'proof-id-contract',
    missingProofIds: failedRow.missingProofIds,
    unexpectedProofIds: failedRow.unexpectedProofIds,
    duplicateProofIds: failedRow.duplicateProofIds,
    reportedProofCount: failedRow.reportedProofCount,
    actualProofCount: failedRow.actualProofCount,
    requiredProofCount: failedRow.requiredProofCount
  })
}
for (const failedRun of openGateContractSyncOwnerReadinessSafePreflightRowContract.failedProofRuns) {
  failedProofRunMap.set(`${failedRun.round}:open-gate-contract-sync-safe-preflight-row`, {
    round: failedRun.round,
    id: 'open-gate-contract-sync-safe-preflight-row',
    reason: 'open-gate-contract-sync-safe-preflight-row-contract',
    ok: failedRun.ok,
    proofSpecificContractOk: failedRun.proofSpecificContractOk,
    rowCount: failedRun.rowCount,
    plannedFileNameCount: failedRun.plannedFileNameCount,
    uniquePlannedFileNameCount: failedRun.uniquePlannedFileNameCount,
    closureReviewDecisionFileNameCount: failedRun.closureReviewDecisionFileNameCount,
    uniqueClosureReviewDecisionFileNameCount: failedRun.uniqueClosureReviewDecisionFileNameCount,
    totalSemanticRuleCount: failedRun.totalSemanticRuleCount,
    allRowsHaveCurrentSafePreflightCommandIdentities:
      failedRun.allRowsHaveCurrentSafePreflightCommandIdentities,
    allRowsHaveCurrentDefaultForbiddenCommandIdentities:
      failedRun.allRowsHaveCurrentDefaultForbiddenCommandIdentities,
    allRowsHaveCurrentClosureReviewDecisionFileNames:
      failedRun.allRowsHaveCurrentClosureReviewDecisionFileNames,
    canonicalGateBindingsMirrored: failedRun.canonicalGateBindingsMirrored
  })
}
for (const failedRun of operatorExecutionPackMirrorContract.failedProofRuns) {
  failedProofRunMap.set(`${failedRun.round}:operator-execution-pack-mirror:${failedRun.id}`, {
    round: failedRun.round,
    id: failedRun.id,
    reason: 'operator-execution-pack-mirror-contract',
    ok: failedRun.ok,
    proofSpecificContractOk: failedRun.proofSpecificContractOk,
    failedChecks: failedRun.failedChecks
  })
}
for (const failedRun of visibleTerminalConsentChildContract.failedProofRuns) {
  failedProofRunMap.set(`${failedRun.round}:visible-terminal-consent-child-contract`, {
    round: failedRun.round,
    id: 'visible-terminal-consent',
    reason: 'visible-terminal-consent-child-contract',
    ok: failedRun.ok,
    proofSpecificContractOk: failedRun.proofSpecificContractOk,
    contractCurrent: failedRun.contractCurrent
  })
}
for (const failedRun of proofWrapperTimeoutsChildContract.failedProofRuns) {
  failedProofRunMap.set(`${failedRun.round}:proof-wrapper-timeouts-child-contract`, {
    round: failedRun.round,
    id: 'proof-wrapper-timeouts',
    reason: 'proof-wrapper-timeouts-child-contract',
    ok: failedRun.ok,
    proofSpecificContractOk: failedRun.proofSpecificContractOk,
    checkedFileCount: failedRun.checkedFileCount,
    checkedCallCount: failedRun.checkedCallCount,
    violationCount: failedRun.violationCount,
    contractCurrent: failedRun.contractCurrent
  })
}
const failedProofRuns = [...failedProofRunMap.values()].sort((a, b) =>
  a.round === b.round ? String(a.id).localeCompare(String(b.id)) : a.round - b.round
)
const report = {
  schemaVersion: 'devhub-r9-no-window-proof-suite-v1',
  generatedAt: new Date().toISOString(),
  hostPlatform: process.platform,
  proofKind: 'r9-no-window-proof-suite',
  allPassed: failedProofRuns.length === 0,
  suite: {
    startedAt: suiteStartedAt.toISOString(),
    durationMs: Date.now() - suiteStartedAt.getTime(),
    repeatCount: args.repeatCount,
    roundCount: rounds.length,
    failedRoundCount: failedRounds.length,
    failedRounds,
    proofCountPerRound: PROOFS.length,
    totalProofRuns: rounds.reduce((sum, round) => sum + round.proofCount, 0),
    failedProofRunCount: failedProofRuns.length,
    failedProofRuns,
    proofIdContract,
    childProofSelfTestCountContract: childSelfTestCountContract,
    openGateContractSyncOwnerReadinessSafePreflightRowContract,
    operatorExecutionPackMirrorContract,
    visibleTerminalConsentChildContract,
    proofWrapperTimeoutsChildContract
  },
  assertions: {
    proofIdsMatchCurrentContract: proofIdContract.passed,
    childProofSelfTestCountsCurrent: childSelfTestCountContract.passed,
    openGateContractSyncChildOwnerReadinessSafePreflightRowsCurrent:
      openGateContractSyncOwnerReadinessSafePreflightRowContract.passed,
    operatorExecutionPackMirrorContractCurrent: operatorExecutionPackMirrorContract.passed,
    visibleTerminalConsentChildCurrent: visibleTerminalConsentChildContract.passed,
    proofWrapperTimeoutsChildCurrent: proofWrapperTimeoutsChildContract.passed,
    successWorkspaceCleanupSafe: false
  },
  selfTest: writePreservationSelfTest,
  rounds,
  limitations: [
    'This suite only runs no-window proofs and intentionally does not opt into visible Windows Terminal live benches.',
    `Each child proof is bounded by a ${DEFAULT_PROOF_TIMEOUT_MS}ms timeout so the suite cannot hang indefinitely.`,
    'The proof-wrapper-timeouts child guard checks verify-*.mjs wrapper subprocess calls for explicit timeout options.',
    'The r9-no-window-command-safety child guard statically blocks visible-terminal, Electron, Playwright, pnpm dev, admin capture, and auth-backed live command drift in the no-window suite.',
    'The open-gate-action-dossier child records required external conditions and default-forbidden live/admin commands for the remaining open gates.',
    'The r9-owner-evidence-submissions child verifies the strict owner-evidence intake boundary, including coverage matrix rows, template skip handling, and no product gate closure from owner submissions.',
    'The r9-open-gate-contract-sync child verifies that open gate ids, owner action ids, raw evidence kinds, and external-condition flags stay synchronized across the verifier chain.',
    'The r9-doc-pointer-sync child verifies that task/docs/prompts keep pointing at the current incoming owner-evidence artifact rather than the template-pack scaffolding proof.',
    'The r9-completion-audit child verifies that the latest local ledger still rejects completion while the product gates remain open and the selected readiness ledger has a passing embedded self-test.',
    'This suite does not replace auth-backed 120s AI timing, the 30min Claude oracle, or manual Task Manager side-by-side visual sign-off.',
    'Task Manager parity uses real local OS process and memory references but does not open Electron or Windows Terminal.',
    'Zero-egress readiness records preflight pass/blocker state only; it does not replace the 60-second authoritative Security/WFP EventData-attributed non-loopback capture with positive and negative controls and verified audit-policy restoration.'
  ]
}

const workspaceCleanup = cleanupSuiteWorkspace({
  suiteDir,
  reportPath: suiteReportPath,
  allPassed: report.allPassed
})
annotateProofArtifactRetention(report.rounds, workspaceCleanup)
report.suite.temporaryWorkspaceCleanup = workspaceCleanup
report.assertions.successWorkspaceCleanupSafe = workspaceCleanup.passed
report.assertions.childArtifactRetentionSemanticsCurrent =
  childArtifactRetentionSemanticsCurrent(report.rounds, workspaceCleanup)
report.allPassed = report.allPassed && workspaceCleanup.passed
report.allPassed = report.allPassed && report.assertions.childArtifactRetentionSemanticsCurrent

const writeResult = writeSuiteReport(suiteReportPath, report)

if (!report.allPassed) {
  const preservationNote = writeResult.preservedCanonical
    ? `; preserved canonical final report at ${writeResult.canonicalPath}`
    : ''
  console.error(`[DevHub][R9NoWindowProofSuite] Suite failed: ${writeResult.reportPath}${preservationNote}`)
  console.error(JSON.stringify({ failedRounds, failedProofRuns }, null, 2))
  process.exit(1)
}

console.log(`[DevHub][R9NoWindowProofSuite] Suite complete: ${writeResult.reportPath}`)
