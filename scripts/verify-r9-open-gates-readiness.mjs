import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import {
  currentProofWrapperTimeoutFiles,
  PROOF_WRAPPER_TIMEOUT_CHECKED_CALL_NAMES,
  PROOF_WRAPPER_TIMEOUT_EXPECTED_CALL_COUNT,
  proofWrapperTimeoutReportIsCurrent
} from './r9-proof-wrapper-timeout-contract.mjs'
import {
  buildOwnerEvidenceClosureHashBindingContract,
  buildOwnerEvidenceClosureReviewContract,
  ownerEvidenceClosureReviewContractIsCurrent,
  ownerEvidenceClosureState
} from './r9-owner-evidence-closure-contract.mjs'
import { buildR9SourceManifest } from './r9-source-manifest.mjs'
import { NATIVE_G5_SCHEMA, NATIVE_G5_DEFERRED_SCHEMA, verifyNativeG5CaptureArtifact } from './zero-egress-native.mjs'

const currentScriptPath = fileURLToPath(import.meta.url)
const __dirname = dirname(currentScriptPath)
const rootDir = resolve(__dirname, '..')
const artifactsDir = join(rootDir, 'artifacts')
const currentSourceManifest = buildR9SourceManifest(rootDir)
const ZERO_EGRESS_WFP_PROVIDER = 'Microsoft-Windows-Security-Auditing'
const ZERO_EGRESS_WFP_EVENT_IDS = [5152, 5156, 5157]
const ZERO_EGRESS_WFP_AUDIT_SUBCATEGORY_GUID = '{0CCE9226-69AE-11D9-BED3-505054503030}'
const REQUIRED_NO_WINDOW_PROOF_IDS = [
  'request-continue-policy',
  'startup-no-false-complete',
  'r9-real-cli-readiness',
  'proof-wrapper-timeouts',
  'r9-no-window-command-safety',
  'r9-open-gate-action-dossier',
  'r9-completion-audit',
  'visible-terminal-consent',
  'taskmgr-parity',
  'zero-egress-readiness',
  'r9-owner-evidence-submissions',
  'r9-owner-evidence-operator-readiness',
  'r9-open-gate-contract-sync',
  'r9-doc-pointer-sync'
]
const REQUIRED_NO_WINDOW_REPEAT_COUNT = 10
const REQUIRED_NO_WINDOW_PROOF_COUNT_PER_ROUND = REQUIRED_NO_WINDOW_PROOF_IDS.length
const REQUIRED_NO_WINDOW_TOTAL_PROOF_RUNS = REQUIRED_NO_WINDOW_REPEAT_COUNT * REQUIRED_NO_WINDOW_PROOF_COUNT_PER_ROUND
const REQUIRED_NO_WINDOW_CHILD_SELF_TEST_PROOF_IDS = [
  'r9-no-window-command-safety',
  'r9-open-gate-action-dossier',
  'r9-completion-audit',
  'r9-owner-evidence-submissions',
  'r9-owner-evidence-operator-readiness',
  'r9-open-gate-contract-sync',
  'r9-doc-pointer-sync'
]
const REQUIRED_NO_WINDOW_CHILD_SELF_TEST_PROOF_RUNS =
  REQUIRED_NO_WINDOW_REPEAT_COUNT * REQUIRED_NO_WINDOW_CHILD_SELF_TEST_PROOF_IDS.length
const MIN_READINESS_SELF_TEST_CASE_COUNT = 93
const MIN_ACTION_DOSSIER_SELF_TEST_CASE_COUNT = 33
const MIN_COMPLETION_AUDIT_SELF_TEST_CASE_COUNT = 43
const CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT = 145
const MIN_OPERATOR_READINESS_SELF_TEST_CASE_COUNT = 32
const CURRENT_COMMAND_SAFETY_SELF_TEST_CASE_COUNT = 6
const CURRENT_COMMAND_SAFETY_REQUIRED_PROOF_SCRIPTS = [
  'verify-r9-no-window-command-safety.mjs',
  'verify-r9-open-gate-contract-sync.mjs',
  'verify-r9-doc-pointer-sync.mjs',
  'verify-r9-owner-evidence-operator-readiness.mjs'
]
const BOOTSTRAP_OPERATOR_READINESS_MIN_SELF_TEST_CASE_COUNT = 28
const OPERATOR_REVIEW_CHECKLIST_ITEM_COUNT = 10
const OPERATOR_REVIEW_CHECKLIST_IDS = [
  'submission-wrapper-strict-schema',
  'raw-evidence-hash-size-mtime-bound',
  'raw-evidence-schema-and-observation-keys',
  'timestamp-order-captured-submitted-mtime',
  'current-revision-bound',
  'environment-flags-match-action',
  'default-forbidden-commands-quarantined',
  'no-completion-or-product-closure-claim',
  'rerun-current-submission-verifier',
  'independent-closure-review-decision-required'
]
const OPERATOR_CLOSURE_REVIEW_DECISION_SCHEMA_VERSION = 'devhub-r9-owner-evidence-closure-review-v1'
const OPERATOR_CLOSURE_REVIEW_REQUIRED_AFTER = [
  'all-required-raw-evidence-kinds-submitted',
  'current-owner-evidence-submission-verifier-passed',
  'completion-guard-still-rejects-current-state-before-review'
]
const OPERATOR_CLOSURE_REVIEW_REQUIRED_BINDINGS = [
  'schemaVersion',
  'ownerActionId',
  'gateId',
  'plannedDecisionFileName',
  'requiredRawEvidenceKinds',
  'acceptedSubmissionFileSha256s',
  'acceptedRawEvidenceFileSha256s',
  'sourceOwnerEvidenceReport',
  'sourceReadinessLedger',
  'currentRevision.branch',
  'currentRevision.commit',
  'reviewer',
  'reviewedAt',
  'decision'
]
const PLANNED_SUBMISSION_FILE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9.-]*\.json$/
const OPERATOR_FORBIDDEN_COMMAND_POLICY = {
  defaultExecution: 'forbidden-until-explicit-owner-authorization',
  allowedWithoutOwnerAuthorization: ['safePreflightCommand', 'submissionVerifierCommand'],
  forbiddenCommandsMustNotBeSafePreflight: true,
  forbiddenCommandsMustNotBeSubmissionVerifier: true,
  statement: 'defaultForbiddenCommands document sensitive next-evidence steps only; this no-window runbook must not execute them or treat them as safe preflight evidence.'
}
const OPERATOR_SUBMISSION_PACKET_COUNT = 7
const OPERATOR_SUBMISSION_PACKET_FILE_COUNT = 8
const OPERATOR_SUBMISSION_PACKET_TEMPLATE_BINDING_COUNT = 8
const CURRENT_INCOMING_TEMPLATE_FILE_COUNT = OPERATOR_SUBMISSION_PACKET_TEMPLATE_BINDING_COUNT + 1
const OPERATOR_SUBMISSION_PACKET_KIND = 'planned-owner-evidence-submission-packet'
const CURRENT_OPEN_GATE_CONTRACT_SYNC_SELF_TEST_CASE_COUNT = 51
const CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT = 69
const CURRENT_NO_WINDOW_SUITE_SUCCESS_WORKSPACE_CLEANUP_POLICY =
  'cleanup-success-workspace-when-report-is-outside-workspace'
const CURRENT_NO_WINDOW_CHILD_ARTIFACT_RETENTION_POLICY = 'cleaned-success-workspace'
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
const CURRENT_CLOSED_MACHINE_GATE_COUNT = 12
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
const CURRENT_DOC_POINTER_SYNC_FINAL_FILE_NAME = '2026-06-09-r9-doc-pointer-sync-operator-readiness-final.json'
const CURRENT_NO_WINDOW_COMMAND_SAFETY_FILE_NAME = '2026-06-09-r9-no-window-command-safety-operator-readiness.json'
const CURRENT_OWNER_EVIDENCE_SUBMISSIONS_FILE_NAME = '2026-06-09-r9-owner-evidence-submissions-template-pack-current-incoming-refresh.json'
const CURRENT_REQUEST_CONTINUE_POLICY_FILE_NAME = '2026-06-18-request-continue-error-kind-policy-proof.json'
const CURRENT_STARTUP_NO_FALSE_COMPLETE_FILE_NAME = '2026-06-18-startup-no-false-complete-ai-cli-error-kind-proof.json'
const CURRENT_VISIBLE_TERMINAL_CONSENT_FILE_NAME = '2026-06-08-visible-terminal-consent.json'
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
const CURRENT_TASKMGR_PARITY_FILE_NAME = '2026-06-18-taskmgr-parity-comparable-columns.json'
const CURRENT_PROOF_WRAPPER_TIMEOUTS_FILE_NAME = '2026-06-09-proof-wrapper-timeouts-open-gate-contract-sync-final.json'
const CURRENT_ZERO_EGRESS_READINESS_FILE_NAME = '2026-06-08-zero-egress-readiness-selection-guard.json'
const CURRENT_ZERO_EGRESS_PREFLIGHT_FILE_NAME = '2026-06-08-zero-egress-preflight.json'
const CURRENT_ZERO_EGRESS_BLOCKED_CAPTURE_FILE_NAME = '2026-06-08-zero-egress-capture-blocked.json'
const CURRENT_CLAUDE_COMPLETION_READINESS_FILE_NAME = '2026-06-08-claude-completion-readiness-print-diagnostics-fixed.json'
const CURRENT_REAL_CLI_READINESS_FILE_NAME = '2026-06-08-r9-real-cli-readiness.json'
const CURRENT_EVIDENCE_SELECTION_STRATEGIES = Object.freeze({
  requestContinuePolicy: 'current-error-kind-policy-json',
  startupNoFalseComplete: 'current-ai-cli-error-kind-proof-json',
  visibleTerminalConsent: 'current-visible-terminal-consent-json',
  taskmgrParity: 'current-comparable-columns-json',
  zeroEgressReadiness: 'current-selection-guard-json',
  zeroEgressPreflight: 'current-preflight-json',
  zeroEgressBlockedCapture: 'current-blocked-capture-json',
  zeroEgressPassingCapture: 'strict-passing-capture-json-if-present',
  r9NoWindowProofSuite10x: 'current-open-gate-contract-sync-10x-json',
  proofWrapperTimeouts: 'current-open-gate-contract-sync-final-json',
  r9NoWindowCommandSafety: 'current-operator-readiness-json',
  openGateActionDossier: 'current-open-gate-contract-sync-final-json',
  r9CompletionAudit: 'current-after-final-readiness-json',
  claudeCompletionReadiness: 'current-print-diagnostics-fixed-json',
  r9RealCliReadiness: 'current-no-window-readiness-json',
  r9OwnerEvidenceSubmissions: 'current-incoming-owner-evidence-json',
  r9OwnerEvidenceOperatorReadiness: 'current-operator-readiness-final-json',
  r9OpenGateContractSync: 'current-open-gate-contract-sync-final-json',
  r9DocPointerSync: 'current-operator-readiness-final-json'
})
const OWNER_EVIDENCE_INCOMING_DIR = 'artifacts/r9-owner-evidence-submissions/incoming'
const FULL_GIT_COMMIT_RE = /^[a-f0-9]{40}$/
const CURRENT_DOC_POINTER_SYNC_CHAIN = {
  templatePackDir: 'artifacts/r9-owner-evidence-submissions/templates/2026-06-09-owner-evidence-template-pack-timestamp-contract',
  templatePackProof: 'artifacts/r9-owner-evidence-submissions/2026-06-09-r9-owner-evidence-submissions-template-pack-timestamp-contract-proof.json',
  currentIncomingOwnerEvidence: 'artifacts/r9-owner-evidence-submissions/2026-06-09-r9-owner-evidence-submissions-template-pack-current-incoming-refresh.json',
  ownerEvidenceOperatorReadiness: 'artifacts/r9-owner-evidence-operator-readiness/2026-06-09-r9-owner-evidence-operator-readiness-final.json',
  noWindowSuite: 'artifacts/r9-no-window-proof-suite/2026-06-09-r9-no-window-proof-suite-open-gate-contract-sync-10x.json',
  noWindowCommandSafety: 'artifacts/r9-no-window-command-safety/2026-06-09-r9-no-window-command-safety-operator-readiness.json',
  openGateContractSync: 'artifacts/r9-open-gate-contract-sync/2026-06-09-r9-open-gate-contract-sync-final.json',
  readinessRefresh: 'artifacts/r9-open-gates-readiness/2026-06-09-r9-open-gates-readiness-open-gate-contract-sync-refresh.json',
  actionDossier: 'artifacts/r9-open-gate-action-dossier/2026-06-09-r9-open-gate-action-dossier-open-gate-contract-sync-final.json',
  completionAudit: 'artifacts/r9-completion-audit/2026-06-09-r9-completion-audit-open-gate-contract-sync-after-final-readiness.json',
  finalReadiness: 'artifacts/r9-open-gates-readiness/2026-06-09-r9-open-gates-readiness-open-gate-contract-sync-final.json'
}
const REQUIRED_DOC_POINTER_NO_WINDOW_SUITE_ROW_FIELDS = [
  'proofIdsMatchCurrentContract',
  'childProofSelfTestCountsCurrent',
  'successWorkspaceCleanupSafe',
  'childArtifactRetentionSemanticsCurrent',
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
const OWNER_EVIDENCE_SUBMISSION_VERIFIER_COMMAND = `pnpm verify:r9-owner-evidence-submissions -- --submission-dir ${OWNER_EVIDENCE_INCOMING_DIR} --report ${CURRENT_DOC_POINTER_SYNC_CHAIN.currentIncomingOwnerEvidence}`
const CURRENT_FINAL_READINESS_FILE_NAME = CURRENT_DOC_POINTER_SYNC_CHAIN.finalReadiness.split('/').pop()
const CURRENT_READINESS_REFRESH_FILE_NAME = CURRENT_DOC_POINTER_SYNC_CHAIN.readinessRefresh.split('/').pop()
const CURRENT_OPERATOR_READINESS_FINAL_FILE_NAME = CURRENT_DOC_POINTER_SYNC_CHAIN.ownerEvidenceOperatorReadiness.split('/').pop()
const CURRENT_ACTION_DOSSIER_FILE_NAME = CURRENT_DOC_POINTER_SYNC_CHAIN.actionDossier.split('/').pop()
const CURRENT_COMPLETION_AUDIT_FILE_NAME = CURRENT_DOC_POINTER_SYNC_CHAIN.completionAudit.split('/').pop()
const CURRENT_OPEN_GATE_CONTRACT_SYNC_FILE_NAME = CURRENT_DOC_POINTER_SYNC_CHAIN.openGateContractSync.split('/').pop()
const CURRENT_NO_WINDOW_SUITE_FILE_NAME = CURRENT_DOC_POINTER_SYNC_CHAIN.noWindowSuite.split('/').pop()
const CURRENT_READINESS_REFRESH_SELECTION_STRATEGY = 'current-open-gate-contract-sync-refresh-json'
const CURRENT_ACTION_DOSSIER_SELECTION_STRATEGY = 'current-open-gate-contract-sync-final-json'
const OWNER_EVIDENCE_ACTION_COVERAGE_REQUIREMENTS = {
  'R9-ACTION-ADMIN-ZERO-EGRESS-CAPTURE': {
    gateId: 'ASSERT_NO_TELEMETRY',
    requiredRawEvidenceKinds: ['zero-egress-capture-report'],
    environmentRequirements: {
      administrator: true,
      visibleTerminalAuthorized: false,
      pnpmDevAuthorized: true,
      authBackedCli: false,
      manualRecording: false,
      multiHostMatrix: false
    },
    requiredObservationKeysByKind: {
      'zero-egress-capture-report': ['captureDurationSeconds', 'appScoped', 'packetSummary', 'captureArtifact']
    }
  },
  'R9-ACTION-CLAUDE-COMPLETION-THEN-30MIN-ORACLE': {
    gateId: 'bench:p4.2-b:acceptance',
    requiredRawEvidenceKinds: ['claude-direct-completion', 'p4-ai-accuracy-acceptance'],
    environmentRequirements: {
      administrator: false,
      visibleTerminalAuthorized: false,
      pnpmDevAuthorized: false,
      authBackedCli: true,
      manualRecording: false,
      multiHostMatrix: false
    },
    requiredObservationKeysByKind: {
      'claude-direct-completion': ['completionObserved', 'cliDescriptor', 'outputReference', 'outputArtifact'],
      'p4-ai-accuracy-acceptance': ['oracleDurationMinutes', 'completionEventCount', 'acceptancePassed', 'oracleArtifact']
    }
  },
  'R9-ACTION-AI-CLI-120S-LIVE-MATRIX': {
    gateId: 'ASSERT_NO_STARTUP_FALSE_COMPLETE',
    requiredRawEvidenceKinds: ['ai-cli-120s-live-matrix'],
    environmentRequirements: {
      administrator: false,
      visibleTerminalAuthorized: true,
      pnpmDevAuthorized: false,
      authBackedCli: true,
      manualRecording: false,
      multiHostMatrix: false
    },
    requiredObservationKeysByKind: {
      'ai-cli-120s-live-matrix': ['tools', 'durationSeconds', 'falseCompleteObserved', 'matrixRows', 'matrixArtifact']
    }
  },
  'R9-ACTION-AUTH-BACKED-30S-CONTENT-PROGRESS': {
    gateId: 'ASSERT_CONTENT_PROGRESS',
    requiredRawEvidenceKinds: ['auth-backed-content-progress'],
    environmentRequirements: {
      administrator: false,
      visibleTerminalAuthorized: true,
      pnpmDevAuthorized: false,
      authBackedCli: true,
      manualRecording: false,
      multiHostMatrix: false
    },
    requiredObservationKeysByKind: {
      'auth-backed-content-progress': ['firstProgressWithinSeconds', 'contentProgressObserved', 'toolName', 'progressArtifact']
    }
  },
  'R9-ACTION-TASKMGR-SIDE-BY-SIDE-RECORDING': {
    gateId: 'TASKMGR_SIDE_BY_SIDE_MANUAL_RECORDING',
    requiredRawEvidenceKinds: ['taskmgr-side-by-side-recording'],
    environmentRequirements: {
      administrator: false,
      visibleTerminalAuthorized: false,
      pnpmDevAuthorized: false,
      authBackedCli: false,
      manualRecording: true,
      multiHostMatrix: false
    },
    requiredObservationKeysByKind: {
      'taskmgr-side-by-side-recording': [
        'recordingReference',
        'recordingArtifact',
        'columnsCompared',
        'processCountCompared',
        'systemTotalsCompared',
        'deepFieldsCompared',
        'cpuActivityObserved',
        'comparisonPassed',
        'toleranceNotes'
      ]
    }
  },
  'R9-ACTION-WT-CONPTY-CROSS-VERSION-MATRIX': {
    gateId: 'WINDOWS_TERMINAL_CONPTY_CROSS_VERSION',
    requiredRawEvidenceKinds: ['wt-conpty-cross-version-matrix'],
    environmentRequirements: {
      administrator: false,
      visibleTerminalAuthorized: true,
      pnpmDevAuthorized: false,
      authBackedCli: false,
      manualRecording: false,
      multiHostMatrix: true
    },
    requiredObservationKeysByKind: {
      'wt-conpty-cross-version-matrix': [
        'hosts',
        'windowsBuilds',
        'windowsTerminalVersions',
        'conptyApiAvailable',
        'attachablePidResolved',
        'terminalPidDistinctFromAttachablePid',
        'conptyReadWritePassed',
        'conptyMatrixArtifact'
      ]
    }
  },
  'R9-ACTION-PDH-NATURALLY-AFFECTED-HOST': {
    gateId: 'PDH_NATURALLY_AFFECTED_HOST_PROOF',
    requiredRawEvidenceKinds: ['pdh-naturally-affected-host'],
    environmentRequirements: {
      administrator: false,
      visibleTerminalAuthorized: false,
      pnpmDevAuthorized: false,
      authBackedCli: false,
      manualRecording: false,
      multiHostMatrix: true
    },
    requiredObservationKeysByKind: {
      'pdh-naturally-affected-host': ['primaryCollectorFailureObserved', 'pdhFallbackObserved', 'hostEvidenceReference', 'hostArtifact']
    }
  }
}
const REQUIRED_OWNER_ACTION_IDS = Object.keys(OWNER_EVIDENCE_ACTION_COVERAGE_REQUIREMENTS)
const REQUIRED_OPEN_GATES = REQUIRED_OWNER_ACTION_IDS
  .map(ownerActionId => OWNER_EVIDENCE_ACTION_COVERAGE_REQUIREMENTS[ownerActionId].gateId)
const CURRENT_OPERATOR_DEFAULT_FORBIDDEN_COMMANDS_BY_ACTION = {
  'R9-ACTION-ADMIN-ZERO-EGRESS-CAPTURE': [
    'pnpm dev',
    'pnpm check:zero-egress-capture'
  ],
  'R9-ACTION-CLAUDE-COMPLETION-THEN-30MIN-ORACLE': [
    'pnpm bench:p4.2-b:acceptance'
  ],
  'R9-ACTION-AI-CLI-120S-LIVE-MATRIX': [
    'DEVHUB_ALLOW_VISIBLE_TERMINAL_BENCH=1 DEVHUB_R9_AI_LIVE_EVIDENCE_BENCH=1 pnpm bench:r9-ai-live-evidence',
    'pnpm verify:request-continue-fresh-launch -- --open-terminal-ok'
  ],
  'R9-ACTION-AUTH-BACKED-30S-CONTENT-PROGRESS': [
    'DEVHUB_ALLOW_VISIBLE_TERMINAL_BENCH=1 DEVHUB_R9_AI_LIVE_EVIDENCE_BENCH=1 pnpm bench:r9-ai-live-evidence'
  ],
  'R9-ACTION-TASKMGR-SIDE-BY-SIDE-RECORDING': [],
  'R9-ACTION-WT-CONPTY-CROSS-VERSION-MATRIX': [
    'DEVHUB_ALLOW_VISIBLE_TERMINAL_BENCH=1 ...'
  ],
  'R9-ACTION-PDH-NATURALLY-AFFECTED-HOST': []
}
const CURRENT_OPERATOR_SAFE_PREFLIGHT_COMMANDS_BY_ACTION = {
  'R9-ACTION-ADMIN-ZERO-EGRESS-CAPTURE': 'node ./scripts/verify-zero-egress-capture.mjs --preflight --report <path>',
  'R9-ACTION-CLAUDE-COMPLETION-THEN-30MIN-ORACLE': 'pnpm verify:claude-completion-readiness -- --preflight-only',
  'R9-ACTION-AI-CLI-120S-LIVE-MATRIX': 'pnpm verify:r9-real-cli-readiness',
  'R9-ACTION-AUTH-BACKED-30S-CONTENT-PROGRESS': 'pnpm verify:r9-real-cli-readiness',
  'R9-ACTION-TASKMGR-SIDE-BY-SIDE-RECORDING': 'pnpm verify:taskmgr-parity',
  'R9-ACTION-WT-CONPTY-CROSS-VERSION-MATRIX': 'pnpm verify:visible-terminal-consent',
  'R9-ACTION-PDH-NATURALLY-AFFECTED-HOST': 'DEVHUB_PDH_CPU_FALLBACK_BENCH=1 pnpm exec vitest run src/main/services/monitor/SystemMetricsCollector.pdh-fallback-bench.test.ts --pool=forks --maxWorkers=1'
}
const REQUIRED_BOUND_ARTIFACT_TIMESTAMP_RULE = 'raw evidence bound artifact mtime must not be later than wrapper submittedAt'
const REQUIRED_BOUND_ARTIFACT_PATH_RULE_DETAIL = 'portable relative artifact path (forward slash only, no empty, ., or .. segments, no backslashes, Windows reserved characters, control characters, trailing dots/spaces, or device names), sha256, byte size, and mtime'
const REQUIRED_BOUND_ARTIFACT_PATH_RULE_TOKENS = [
  'portable relative artifact path',
  'forward slash only',
  'no empty, ., or .. segments',
  'no backslashes',
  'Windows reserved characters',
  'control characters',
  'trailing dots/spaces',
  'device names'
]

function requiredBoundArtifactSemanticRule(observationKey, artifactLabel) {
  return `raw evidence observations.${observationKey} must bind a real ${artifactLabel} by ${REQUIRED_BOUND_ARTIFACT_PATH_RULE_DETAIL}`
}

const REQUIRED_OPERATOR_PACKET_TIMESTAMP_ORDER = [
  'raw.capturedAt <= wrapper.submittedAt',
  'rawEvidenceMtime <= wrapper.submittedAt',
  'actualRawFileMtime <= wrapper.submittedAt',
  'boundArtifactMtime <= wrapper.submittedAt',
  'wrapper.submittedAt <= report.generatedAt'
]
const AI_CLI_LIVE_MATRIX_ROWS_RULE = 'raw evidence observations.matrixRows must include claude, gemini, codex, and antigravity rows with durationSeconds >= 120 and falseCompleteObserved=false'
const CLAUDE_DIRECT_COMPLETION_ARTIFACT_RULE = 'bound outputArtifact must be a passing devhub-claude-completion-readiness-v1 win32 report from the exact approved command with completionReady=true, blocked=false, and an observed DEVHUB_CLAUDE_DIRECT_OK direct smoke matching raw observations'
const P4_AI_ACCURACY_ACCEPTANCE_OBSERVATIONS_RULE = 'raw evidence p4 observations must use the canonical bench:p4.2-b:acceptance command and record oracleDurationMinutes >= 30, completionEventCount >= 1, and acceptancePassed=true matching the bound oracle'
const P4_AI_ACCURACY_ACCEPTANCE_IDENTITY_RULE = 'bound oracleArtifact must be a non-short devhub-p4-ai-accuracy-acceptance-v1 win32 BENCH-P4.2-b report with canonical aliases, 5s sampling, 6 expected completions, and a real >=30 minute run matching raw capturedAt'
const P4_AI_ACCURACY_ACCEPTANCE_BODY_RULE = 'bound oracleArtifact must contain exactly eight passing P4 checks, targeted DevHub basic-info evidence for at least two real P4 Claude processes, zero ingestion and missed events, bounded false positives and delay, strong confidence evidence, and internally consistent samples and summary matching raw observations'

const REQUIRED_RAW_SEMANTIC_RULES_BY_KIND = {
  'zero-egress-capture-report': [
    'raw evidence zero-egress observations must record captureDurationSeconds >= 60, appScoped=true, and packetSummary.nonLoopbackEndpointCount=0',
    'bound captureArtifact must be a passing devhub-zero-egress-capture-v1 app-scoped win32 report from pnpm dev with Administrator pktmon, netsh, tracerpt, auditpol, and Security-log preflight',
    'bound captureArtifact must prove a live stable target tree, independently qualified complete target-egress coverage, decidable selected Security/WFP records with successful exhausted queries, passing controls, diagnostic TCP/IP ETW integrity, restored audit policy, zero sampled non-loopback endpoints, and internally consistent pktmon counters; selected connection-audit records alone cannot close this gate',
    requiredBoundArtifactSemanticRule('captureArtifact', 'zero-egress capture artifact'),
    REQUIRED_BOUND_ARTIFACT_TIMESTAMP_RULE
  ],
  'claude-direct-completion': [
    CLAUDE_DIRECT_COMPLETION_ARTIFACT_RULE,
    requiredBoundArtifactSemanticRule('outputArtifact', 'Claude output artifact'),
    REQUIRED_BOUND_ARTIFACT_TIMESTAMP_RULE
  ],
  'p4-ai-accuracy-acceptance': [
    P4_AI_ACCURACY_ACCEPTANCE_OBSERVATIONS_RULE,
    P4_AI_ACCURACY_ACCEPTANCE_IDENTITY_RULE,
    P4_AI_ACCURACY_ACCEPTANCE_BODY_RULE,
    requiredBoundArtifactSemanticRule('oracleArtifact', 'p4 oracle artifact'),
    REQUIRED_BOUND_ARTIFACT_TIMESTAMP_RULE
  ],
  'ai-cli-120s-live-matrix': [
    'raw evidence observations.tools must include claude, gemini, codex, and antigravity',
    'raw evidence observations.durationSeconds must be >= 120',
    'raw evidence observations.falseCompleteObserved must be false',
    AI_CLI_LIVE_MATRIX_ROWS_RULE,
    'bound matrixArtifact must be a passing devhub-r9-ai-live-evidence-collector-v1 report with four fail-closed live rows',
    requiredBoundArtifactSemanticRule('matrixArtifact', 'AI CLI live matrix artifact'),
    REQUIRED_BOUND_ARTIFACT_TIMESTAMP_RULE
  ],
  'auth-backed-content-progress': [
    'raw evidence observations.firstProgressWithinSeconds must be between 0 and 30',
    'raw evidence observations.contentProgressObserved must be true',
    'bound progressArtifact must be a passing devhub-r9-ai-live-evidence-collector-v1 report with non-echo auth-backed output and fail-closed parser/read fields',
    requiredBoundArtifactSemanticRule('progressArtifact', 'auth-backed progress artifact'),
    REQUIRED_BOUND_ARTIFACT_TIMESTAMP_RULE
  ],
  'taskmgr-side-by-side-recording': [
    requiredBoundArtifactSemanticRule('recordingArtifact', 'recording or screenshot artifact'),
    REQUIRED_BOUND_ARTIFACT_TIMESTAMP_RULE,
    'raw evidence Task Manager visual coverage must include columns pid, name, cpu, and memory; system totals cpu, memory, disk, network, and gpu; and deep fields threadCount, handleCount, priority, userName, and startTimeReal',
    'raw evidence Task Manager comparison must have processCountCompared >= 1, cpuActivityObserved=true, comparisonPassed=true, and non-empty toleranceNotes'
  ],
  'wt-conpty-cross-version-matrix': [
    'raw evidence observations.hosts must include at least 2 hosts',
    'raw evidence observations.windowsBuilds must include at least 2 builds',
    'raw evidence observations.windowsTerminalVersions must include at least 2 versions',
    'raw evidence observations ConPTY capability, attachable pid, distinct pid, and read/write booleans must all be true',
    'bound conptyMatrixArtifact must be a non-closing devhub-r9-wt-conpty-cross-version-matrix-v1 report from the exact host command',
    'bound conptyMatrixArtifact must cover at least two distinct stable hosts, Windows builds, and Windows Terminal versions matching raw observations',
    'every bound conptyMatrixArtifact row must bind a passing host report and prove ConPTY availability, distinct pids, read/inject tokens, and cleanup',
    requiredBoundArtifactSemanticRule('conptyMatrixArtifact', 'ConPTY matrix artifact'),
    REQUIRED_BOUND_ARTIFACT_TIMESTAMP_RULE
  ],
  'pdh-naturally-affected-host': [
    'raw evidence observations.primaryCollectorFailureObserved and pdhFallbackObserved must both be true',
    'bound hostArtifact must be a qualifying devhub-r9-pdh-natural-host-probe-v1 report with natural primary failure, bounded PDH CPU, no injection, and matching host reference',
    requiredBoundArtifactSemanticRule('hostArtifact', 'PDH host artifact'),
    REQUIRED_BOUND_ARTIFACT_TIMESTAMP_RULE
  ]
}
const OPERATOR_REQUIRED_SEMANTIC_RULE_COUNT = Object.values(REQUIRED_RAW_SEMANTIC_RULES_BY_KIND)
  .reduce((sum, rules) => sum + rules.length, 0)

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

function normalizeRelativePath(value) {
  return String(value ?? '').replace(/\\/g, '/')
}

function plannedSubmissionFileNameIsSafe(fileName) {
  return typeof fileName === 'string' &&
    PLANNED_SUBMISSION_FILE_NAME_RE.test(fileName) &&
    !fileName.includes('..') &&
    !fileName.includes('/') &&
    !fileName.includes('\\')
}

function submissionPacketFileNames(packet) {
  const evidenceFiles = Array.isArray(packet?.evidenceFiles) ? packet.evidenceFiles : []
  return evidenceFiles.flatMap(file => [file?.rawEvidenceFileName, file?.submissionWrapperFileName])
}

function plannedOperatorEvidenceFileName(ownerActionId, rawEvidenceKind, suffix) {
  return `${ownerActionId}.${rawEvidenceKind}.${suffix}.json`
}

function plannedClosureReviewDecisionFileName(ownerActionId) {
  return `${ownerActionId}.closure-review-decision.json`
}

function operatorClosureReviewDecisionFileNameIsCurrent(fileName, row) {
  if (!row || typeof row.ownerActionId !== 'string') return fileName === null
  const expectedFileName = plannedClosureReviewDecisionFileName(row.ownerActionId)
  const evidenceFileNames = (row.requiredRawEvidenceKinds ?? []).flatMap(kind => [
    plannedOperatorEvidenceFileName(row.ownerActionId, kind, 'raw-evidence'),
    plannedOperatorEvidenceFileName(row.ownerActionId, kind, 'submission')
  ])
  return plannedSubmissionFileNameIsSafe(fileName) &&
    fileName === expectedFileName &&
    !evidenceFileNames.includes(fileName)
}

function operatorClosureReviewDecisionRequirementHasSafeFileIdentity(requirement, row = null) {
  return requirement?.decisionArtifactDirectory === OWNER_EVIDENCE_INCOMING_DIR &&
    operatorClosureReviewDecisionFileNameIsCurrent(requirement?.plannedDecisionFileName ?? null, row)
}

function fileNameForRelativePath(value) {
  const parts = normalizeRelativePath(value).split('/')
  return parts[parts.length - 1] ?? ''
}

function docPointerFixtureDiskBinding(relativePath, index = 0) {
  return {
    fileName: fileNameForRelativePath(relativePath),
    path: relativePath,
    sha256: String((index % 9) + 1).repeat(64).slice(0, 64),
    sizeBytes: 4096 + index,
    mtime: `2026-06-09T02:${String(index).padStart(2, '0')}:00.000Z`
  }
}

function relativePathToFilePath(relativePath, artifactRoot = artifactsDir) {
  const normalized = normalizeRelativePath(relativePath)
  if (!normalized.startsWith('artifacts/')) return null
  return join(dirname(resolve(artifactRoot)), normalized)
}

function templateDiskBindingForPath(templatePath, artifactRoot = artifactsDir) {
  const normalizedPath = normalizeRelativePath(templatePath)
  const filePath = relativePathToFilePath(normalizedPath, artifactRoot)
  if (!filePath || !existsSync(filePath)) return null

  const content = readFileSync(filePath)
  let json = null
  try {
    json = JSON.parse(content.toString('utf8'))
  } catch {
    return null
  }
  const stat = statSync(filePath)
  return {
    fileName: fileNameForRelativePath(normalizedPath),
    path: normalizedPath,
    sha256: createHash('sha256').update(content).digest('hex'),
    sizeBytes: stat.size,
    mtime: stat.mtime.toISOString(),
    schemaVersion: json?.schemaVersion,
    templateOnly: json?.templateOnly,
    doNotSubmitAsEvidence: json?.doNotSubmitAsEvidence
  }
}

function listJsonArtifacts(category, predicate = () => true, artifactRoot = artifactsDir) {
  const dir = join(artifactRoot, category)
  if (!existsSync(dir)) return []

  return readdirSync(dir)
    .filter(fileName => fileName.endsWith('.json') && !isFailedSidecarFileName(fileName) && predicate(fileName))
    .map(fileName => {
      const filePath = join(dir, fileName)
      const stat = statSync(filePath)
      return { fileName, filePath, mtimeMs: stat.mtimeMs, sizeBytes: stat.size }
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
}

function isFailedSidecarFileName(fileName) {
  return /\.failed-[^/\\]+\.json$/u.test(fileName)
}

const TRANSIENT_ARTIFACT_REPORT_FILE_PATTERNS = [
  /r9-doc-pointer-sync-bootstrap-check\.json$/u,
  /r9-open-gates-readiness-bootstrap-check\.json$/u,
  /r9-doc-pointer-sync-doc-pointer-suite-final(?:-pre-docs)?\.json$/u,
  /r9-doc-pointer-sync-no-window-suite-current\.json$/u,
  /r9-doc-pointer-sync-open-gate-contract-sync-final\.json$/u,
  /r9-doc-pointer-sync-template-pack-current-final\.json$/u
]

function isTransientArtifactReportFileName(fileName) {
  return TRANSIENT_ARTIFACT_REPORT_FILE_PATTERNS.some(pattern => pattern.test(fileName))
}

function collectFailedArtifactSidecars(artifactRoot = artifactsDir) {
  if (!existsSync(artifactRoot)) return []
  const failedSidecars = []

  function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const entryPath = join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(entryPath)
      } else if (entry.isFile() && isFailedSidecarFileName(entry.name)) {
        failedSidecars.push(relative(rootDir, entryPath).replace(/\\/g, '/'))
      }
    }
  }

  walk(artifactRoot)
  return failedSidecars.sort()
}

function collectTransientArtifactReports(artifactRoot = artifactsDir) {
  if (!existsSync(artifactRoot)) return []
  const transientReports = []

  function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const entryPath = join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(entryPath)
      } else if (entry.isFile() && isTransientArtifactReportFileName(entry.name)) {
        transientReports.push(relative(rootDir, entryPath).replace(/\\/g, '/'))
      }
    }
  }

  walk(artifactRoot)
  return transientReports.sort()
}

function selectArtifact(category, options = {}) {
  const {
    id = category,
    predicate = () => true,
    jsonPredicate = () => true,
    selectionStrategy = 'latest-json',
    allowPredicateFallback = true,
    artifactRoot = artifactsDir
  } = options
  const candidates = listJsonArtifacts(category, predicate, artifactRoot)
  const parseErrors = []

  for (const candidate of candidates) {
    try {
      const json = readJson(candidate.filePath)
      const predicatePassed = jsonPredicate(json, { artifactRoot, candidate, category, id })
      if (!predicatePassed && allowPredicateFallback) continue
      const artifactPath = relative(rootDir, candidate.filePath).replace(/\\/g, '/')
      const artifactMtime = new Date(candidate.mtimeMs).toISOString()
      const artifactSha256 = sha256File(candidate.filePath)
      return {
        id,
        found: true,
        category,
        selectionStrategy,
        path: artifactPath,
        fileName: candidate.fileName,
        mtime: artifactMtime,
        sizeBytes: candidate.sizeBytes,
        sha256: artifactSha256,
        diskArtifactBinding: {
          path: artifactPath,
          fileName: candidate.fileName,
          sha256: artifactSha256,
          sizeBytes: candidate.sizeBytes,
          mtime: artifactMtime
        },
        schemaVersion: json?.schemaVersion ?? null,
        proofKind: json?.proofKind ?? null,
        allPassed: json?.allPassed === true && predicatePassed,
        predicatePassed,
        json
      }
    } catch (error) {
      parseErrors.push({
        path: relative(rootDir, candidate.filePath).replace(/\\/g, '/'),
        error: error instanceof Error ? error.message : String(error)
      })
    }
  }

  return {
    id,
    found: false,
    category,
    selectionStrategy,
    path: null,
    fileName: null,
    mtime: null,
    sizeBytes: null,
    sha256: null,
    diskArtifactBinding: null,
    schemaVersion: null,
    proofKind: null,
    allPassed: false,
    predicatePassed: false,
    json: null,
    candidateCount: candidates.length,
    parseErrors
  }
}

function artifactSummary(artifact) {
  return {
    id: artifact.id,
    found: artifact.found,
    category: artifact.category,
    selectionStrategy: artifact.selectionStrategy,
    path: artifact.path,
    fileName: artifact.fileName,
    mtime: artifact.mtime,
    sizeBytes: artifact.sizeBytes,
    sha256: artifact.sha256,
    diskArtifactBinding: artifact.diskArtifactBinding,
    diskArtifactBindingCurrent: artifactDiskBindingIsCurrent(artifact),
    schemaVersion: artifact.schemaVersion,
    proofKind: artifact.proofKind,
    allPassed: artifact.allPassed,
    predicatePassed: artifact.predicatePassed,
    keyFields: keyFieldsForArtifact(artifact)
  }
}

function artifactDiskBindingIsCurrent(artifact) {
  if (artifact?.found !== true) return artifact?.diskArtifactBinding === null
  if ([NATIVE_G5_SCHEMA, NATIVE_G5_DEFERRED_SCHEMA].includes(artifact?.json?.schemaVersion)) {
    try {
      const path = resolve(rootDir, artifact.path), current = readJson(path), stats = statSync(path)
      if (sha256File(path) !== artifact.sha256 || stats.size !== artifact.sizeBytes || new Date(stats.mtimeMs).toISOString() !== artifact.mtime || !verifyNativeG5CaptureArtifact(current, path)) return false
    } catch { return false }
  }
  return normalizeRelativePath(artifact?.diskArtifactBinding?.path) === normalizeRelativePath(artifact?.path) &&
    artifact?.diskArtifactBinding?.fileName === artifact?.fileName &&
    artifact?.diskArtifactBinding?.sha256 === artifact?.sha256 &&
    /^[a-f0-9]{64}$/u.test(artifact?.diskArtifactBinding?.sha256 ?? '') &&
    artifact?.diskArtifactBinding?.sizeBytes === artifact?.sizeBytes &&
    Number.isInteger(artifact?.diskArtifactBinding?.sizeBytes) &&
    artifact.diskArtifactBinding.sizeBytes > 0 &&
    artifact?.diskArtifactBinding?.mtime === artifact?.mtime &&
    typeof artifact?.diskArtifactBinding?.mtime === 'string' &&
    !Number.isNaN(Date.parse(artifact.diskArtifactBinding.mtime))
}

function currentEvidenceDiskArtifactBindingsAreCurrent(evidenceArtifacts) {
  return Object.values(evidenceArtifacts).every(artifactDiskBindingIsCurrent)
}

function buildTerminalArtifactOrdering(evidenceArtifacts, reportPath = null) {
  const selectedDocPointer = evidenceArtifacts.r9DocPointerSync ?? {}
  const docPointerFinalReadinessRow = docPointerFinalReadinessRawRow(selectedDocPointer.json)
  const normalizedReportPath = normalizeRelativePath(reportPath)
  const terminalArtifactPath =
    normalizedReportPath.endsWith(CURRENT_DOC_POINTER_SYNC_CHAIN.finalReadiness)
      ? CURRENT_DOC_POINTER_SYNC_CHAIN.finalReadiness
      : normalizedReportPath || CURRENT_DOC_POINTER_SYNC_CHAIN.finalReadiness
  const topLevelCompletionSummary = docPointerFinalReadinessRow?.topLevelCompletionSummary ?? null
  const closureState = ownerEvidenceClosureState(
    evidenceArtifacts.r9OwnerEvidenceSubmissions?.json,
    OWNER_EVIDENCE_ACTION_COVERAGE_REQUIREMENTS
  )
  return {
    terminalArtifactId: 'r9-open-gates-readiness',
    terminalArtifactPath,
    terminalArtifactRole: 'terminal-canonical-output',
    selectedDocPointerArtifactId: selectedDocPointer.id ?? null,
    selectedDocPointerArtifactPath: selectedDocPointer.path ?? null,
    selectedDocPointerArtifactFileName: selectedDocPointer.fileName ?? null,
    selectedDocPointerSelectionStrategy: selectedDocPointer.selectionStrategy ?? null,
    selectedDocPointerDiskArtifactBindingCurrent: artifactDiskBindingIsCurrent(selectedDocPointer),
    selectedDocPointerIsTerminalInput:
      selectedDocPointer.fileName === CURRENT_DOC_POINTER_SYNC_FINAL_FILE_NAME &&
      selectedDocPointer.selectionStrategy === CURRENT_EVIDENCE_SELECTION_STRATEGIES.r9DocPointerSync,
    docPointerFinalReadinessRowPath: docPointerFinalReadinessRow?.path ?? null,
    docPointerFinalReadinessRowPassed: docPointerFinalReadinessRow?.passed === true,
    docPointerFinalReadinessRowBootstrapDeferred:
      docPointerFinalReadinessRow?.finalReadinessRefreshBootstrap === true ||
      docPointerFinalReadinessRow?.docPointerSyncRefreshBootstrap === true,
    docPointerFinalReadinessRowTopLevelCompletionSummaryMirrored:
      topLevelCompletionSummary?.mirrored === true &&
      topLevelCompletionSummary?.assertion === true &&
      completionSummaryMatchesClosureState(topLevelCompletionSummary, closureState),
    docPointerFinalReadinessRowBindingCapturedBeforeTerminalWrite:
      docPointerFinalReadinessRow?.diskArtifactBinding?.path === CURRENT_DOC_POINTER_SYNC_CHAIN.finalReadiness &&
      /^[a-f0-9]{64}$/u.test(docPointerFinalReadinessRow?.diskArtifactBinding?.sha256 ?? '') &&
      Number.isInteger(docPointerFinalReadinessRow?.diskArtifactBinding?.sizeBytes) &&
      docPointerFinalReadinessRow.diskArtifactBinding.sizeBytes > 0,
    docPointerFinalReadinessRowBindingSha256:
      docPointerFinalReadinessRow?.diskArtifactBinding?.sha256 ?? null,
    docPointerFinalReadinessRowBindingMtime:
      docPointerFinalReadinessRow?.diskArtifactBinding?.mtime ?? null,
    rule: 'Final readiness is the terminal canonical output written after the selected doc-pointer artifact. The selected doc-pointer disk binding must be current, while its final-readiness checked row is a pre-terminal semantic mirror rather than a post-write bidirectional SHA binding.'
  }
}

function terminalArtifactOrderingRecordedTruthfully(ordering) {
  return ordering?.terminalArtifactId === 'r9-open-gates-readiness' &&
    ordering?.terminalArtifactPath === CURRENT_DOC_POINTER_SYNC_CHAIN.finalReadiness &&
    ordering?.terminalArtifactRole === 'terminal-canonical-output' &&
    ordering?.selectedDocPointerArtifactId === 'r9-doc-pointer-sync' &&
    ordering?.selectedDocPointerArtifactFileName === CURRENT_DOC_POINTER_SYNC_FINAL_FILE_NAME &&
    ordering?.selectedDocPointerSelectionStrategy === CURRENT_EVIDENCE_SELECTION_STRATEGIES.r9DocPointerSync &&
    ordering?.selectedDocPointerDiskArtifactBindingCurrent === true &&
    ordering?.selectedDocPointerIsTerminalInput === true &&
    ordering?.docPointerFinalReadinessRowPath === CURRENT_DOC_POINTER_SYNC_CHAIN.finalReadiness &&
    ordering?.docPointerFinalReadinessRowPassed === true &&
    ordering?.docPointerFinalReadinessRowBootstrapDeferred === false &&
    ordering?.docPointerFinalReadinessRowTopLevelCompletionSummaryMirrored === true &&
    ordering?.docPointerFinalReadinessRowBindingCapturedBeforeTerminalWrite === true
}

function docPointerNoWindowSuiteRowSummary(json) {
  const checkedArtifacts = Array.isArray(json?.artifactValidation?.checked)
    ? json.artifactValidation.checked
    : []
  const row = checkedArtifacts.find(item =>
    item?.id === 'no-window-suite' &&
    item?.path === CURRENT_DOC_POINTER_SYNC_CHAIN.noWindowSuite
  )
  if (!row) {
    return {
      path: null,
      passed: null,
      allRequiredChildFreshnessFieldsPresent: false,
      childFreshness: Object.fromEntries(
        REQUIRED_DOC_POINTER_NO_WINDOW_SUITE_ROW_FIELDS.map(field => [field, null])
      ),
      temporaryWorkspaceCleanupPolicy: null,
      temporaryWorkspaceCleanupAttempted: null,
      temporaryWorkspaceCleanupCleaned: null,
      temporaryWorkspaceCleanupPassed: null,
      childArtifactRetentionPolicy: null,
      childArtifactRetentionProofCount: null,
      childArtifactRetentionExpectedProofCount: null,
      childArtifactRetentionMetadataRowCount: null,
      childArtifactRetentionCleanedArtifactCount: null,
      childArtifactRetentionRetainedArtifactCount: null,
      childArtifactRetentionSummaryBoundCount: null,
      childArtifactRetentionMetadataCurrent: null
    }
  }
  const childFreshness = Object.fromEntries(
    REQUIRED_DOC_POINTER_NO_WINDOW_SUITE_ROW_FIELDS.map(field => [field, row[field] === true])
  )
  return {
    path: row.path ?? null,
    passed: row.passed === true,
    allRequiredChildFreshnessFieldsPresent: Object.values(childFreshness).every(Boolean),
    temporaryWorkspaceCleanupPolicy: row.temporaryWorkspaceCleanupPolicy ?? null,
    temporaryWorkspaceCleanupAttempted: row.temporaryWorkspaceCleanupAttempted ?? null,
    temporaryWorkspaceCleanupCleaned: row.temporaryWorkspaceCleanupCleaned ?? null,
    temporaryWorkspaceCleanupPassed: row.temporaryWorkspaceCleanupPassed ?? null,
    childArtifactRetentionPolicy: row.childArtifactRetentionPolicy ?? null,
    childArtifactRetentionProofCount: row.childArtifactRetentionProofCount ?? null,
    childArtifactRetentionExpectedProofCount: row.childArtifactRetentionExpectedProofCount ?? null,
    childArtifactRetentionMetadataRowCount: row.childArtifactRetentionMetadataRowCount ?? null,
    childArtifactRetentionCleanedArtifactCount: row.childArtifactRetentionCleanedArtifactCount ?? null,
    childArtifactRetentionRetainedArtifactCount: row.childArtifactRetentionRetainedArtifactCount ?? null,
    childArtifactRetentionSummaryBoundCount: row.childArtifactRetentionSummaryBoundCount ?? null,
    childArtifactRetentionMetadataCurrent: row.childArtifactRetentionMetadataCurrent === true,
    ownerEvidenceSubmissionsChildSelfTestCaseCount:
      row.ownerEvidenceSubmissionsChildSelfTestCaseCount ?? null,
    expectedOwnerEvidenceSubmissionsSelfTestCaseCount:
      row.expectedOwnerEvidenceSubmissionsSelfTestCaseCount ?? null,
    openGateContractSyncChildOwnerReadinessSafePreflightProofCount:
      row.openGateContractSyncChildOwnerReadinessSafePreflightProofCount ?? null,
    openGateContractSyncChildOwnerReadinessSafePreflightRowCount:
      row.openGateContractSyncChildOwnerReadinessSafePreflightRowCount ?? null,
    expectedOpenGateContractSyncChildOwnerReadinessSafePreflightRowCount:
      row.expectedOpenGateContractSyncChildOwnerReadinessSafePreflightRowCount ?? null,
    childFreshness
  }
}

function docPointerFinalReadinessRowSummary(json) {
  const row = docPointerFinalReadinessRawRow(json)
  if (!row) {
    return {
      path: null,
      passed: null,
      canonicalArtifactFailedSidecarsAbsent: null,
      canonicalArtifactTransientReportsAbsent: null,
      currentEvidenceDiskArtifactBindingsCurrent: null,
      failedSidecarCount: null,
      transientArtifactCount: null,
      requiresFailedSidecarInspection: null,
      sidecarHygieneMirrored: false,
      operatorExecutionPackRows: null,
      operatorExecutionPackRowsMirrored: false,
      topLevelCompletionSummary: null,
      topLevelCompletionSummaryMirrored: false
    }
  }
  const sidecarHygieneMirrored = row.canonicalArtifactFailedSidecarsAbsent === true &&
    row.canonicalArtifactTransientReportsAbsent === true &&
    row.failedSidecarCount === 0 &&
    row.transientArtifactCount === 0 &&
    row.requiresFailedSidecarInspection === false
  const topLevelCompletionSummary = row.topLevelCompletionSummary ?? null
  const closureState = closureStateFromCompletionGuard(topLevelCompletionSummary)
  const topLevelCompletionSummaryMirrored =
    topLevelCompletionSummary?.mirrored === true &&
    topLevelCompletionSummary?.assertion === true &&
    completionSummaryMatchesClosureState(topLevelCompletionSummary, closureState)
  return {
    path: row.path ?? null,
    passed: row.passed === true,
    canonicalArtifactFailedSidecarsAbsent: row.canonicalArtifactFailedSidecarsAbsent ?? null,
    canonicalArtifactTransientReportsAbsent: row.canonicalArtifactTransientReportsAbsent ?? null,
    currentEvidenceDiskArtifactBindingsCurrent: row.currentEvidenceDiskArtifactBindingsCurrent ?? null,
    failedSidecarCount: row.failedSidecarCount ?? null,
    transientArtifactCount: row.transientArtifactCount ?? null,
    requiresFailedSidecarInspection: row.requiresFailedSidecarInspection ?? null,
    sidecarHygieneMirrored,
    operatorExecutionPackRows: row.operatorExecutionPackRows ?? null,
    operatorExecutionPackRowsMirrored:
      row.operatorExecutionPackRowsMirrored === true &&
      docPointerFinalReadinessOperatorRowMirrorCurrent(row.operatorExecutionPackRows),
    topLevelCompletionSummary,
    topLevelCompletionSummaryMirrored
  }
}

function docPointerFinalReadinessRawRow(json) {
  const checkedArtifacts = Array.isArray(json?.artifactValidation?.checked)
    ? json.artifactValidation.checked
    : []
  return checkedArtifacts.find(item =>
    item?.id === 'final-readiness' &&
    item?.path === CURRENT_DOC_POINTER_SYNC_CHAIN.finalReadiness
  ) ?? null
}

function docPointerOwnerEvidenceOperatorReadinessRowSummary(json) {
  const checkedArtifacts = Array.isArray(json?.artifactValidation?.checked)
    ? json.artifactValidation.checked
    : []
  const row = checkedArtifacts.find(item =>
    item?.id === 'owner-evidence-operator-readiness' &&
    item?.path === CURRENT_DOC_POINTER_SYNC_CHAIN.ownerEvidenceOperatorReadiness
  )
  if (!row) {
    return {
      path: null,
      passed: null,
      templateFileBindingDiskCheck: null,
      templateBindingsCurrent: false,
      operatorExecutionPackRows: null,
      operatorExecutionPackRowsMirrored: false
    }
  }
  const templateFileBindingDiskCheck = row.templateFileBindingDiskCheck ?? null
  return {
    path: row.path ?? null,
    passed: row.passed === true,
    templateFileBindingDiskCheck,
    templateBindingsCurrent:
      templateFileBindingDiskCheck?.passed === true &&
      templateFileBindingDiskCheck?.packetCount === OPERATOR_SUBMISSION_PACKET_COUNT &&
      templateFileBindingDiskCheck?.bindingCount === OPERATOR_SUBMISSION_PACKET_TEMPLATE_BINDING_COUNT &&
      templateFileBindingDiskCheck?.mismatchCount === 0,
    operatorExecutionPackRows: row.operatorExecutionPackRows ?? null,
    operatorExecutionPackRowsMirrored:
      row.operatorExecutionPackRowsMirrored === true &&
      docPointerFinalReadinessOperatorRowMirrorCurrent(row.operatorExecutionPackRows)
  }
}

function docPointerContractSyncOwnerReadinessRowCurrent(row) {
  const templateBinding = row?.templateFileBindingDiskCheck ?? null
  const executionPackRows = row?.operatorExecutionPackRows ?? null
  return row?.path === CURRENT_DOC_POINTER_SYNC_CHAIN.ownerEvidenceOperatorReadiness &&
    row?.passed === true &&
    row?.current === true &&
    row?.templateBindingsCurrent === true &&
    templateBinding?.passed === true &&
    templateBinding?.packetCount === OPERATOR_SUBMISSION_PACKET_COUNT &&
    templateBinding?.bindingCount === OPERATOR_SUBMISSION_PACKET_TEMPLATE_BINDING_COUNT &&
    templateBinding?.mismatchCount === 0 &&
    row?.operatorExecutionPackRowsMirrored === true &&
    executionPackRows?.rowCount === REQUIRED_OWNER_ACTION_IDS.length &&
    executionPackRows?.plannedFileNameCount === OPERATOR_SUBMISSION_PACKET_FILE_COUNT * 2 &&
    executionPackRows?.uniquePlannedFileNameCount === OPERATOR_SUBMISSION_PACKET_FILE_COUNT * 2 &&
    executionPackRows?.closureReviewDecisionFileNameCount === REQUIRED_OWNER_ACTION_IDS.length &&
    executionPackRows?.uniqueClosureReviewDecisionFileNameCount === REQUIRED_OWNER_ACTION_IDS.length &&
    executionPackRows?.totalSemanticRuleCount === OPERATOR_REQUIRED_SEMANTIC_RULE_COUNT &&
    executionPackRows?.allRowsKeepProductGateOpen === true &&
    executionPackRows?.allRowsRequireClosureReviewDecision === true &&
    executionPackRows?.allRowsHaveReviewChecklist === true &&
    executionPackRows?.allRowsHaveCurrentSafePreflightCommandIdentities === true &&
    executionPackRows?.allRowsHaveCurrentDefaultForbiddenCommandIdentities === true &&
    executionPackRows?.allRowsHaveCurrentClosureReviewDecisionFileNames === true &&
    executionPackRows?.canonicalGateBindingsMirrored === true
}

function docPointerContractSyncNoWindowSuiteRowCurrent(row) {
  const childFreshness = row?.childFreshness ?? {}
  return row?.path === CURRENT_DOC_POINTER_SYNC_CHAIN.noWindowSuite &&
    row?.passed === true &&
    (
      (
        row?.allRequiredChildFreshnessFieldsPresent === true &&
        REQUIRED_DOC_POINTER_NO_WINDOW_SUITE_ROW_FIELDS.every(field => childFreshness[field] === true) &&
        row?.temporaryWorkspaceCleanupPolicy === CURRENT_NO_WINDOW_SUITE_SUCCESS_WORKSPACE_CLEANUP_POLICY &&
        row?.temporaryWorkspaceCleanupAttempted === true &&
        row?.temporaryWorkspaceCleanupCleaned === true &&
        row?.temporaryWorkspaceCleanupPassed === true &&
        row?.childArtifactRetentionPolicy === CURRENT_NO_WINDOW_CHILD_ARTIFACT_RETENTION_POLICY &&
        row?.childArtifactRetentionProofCount === REQUIRED_NO_WINDOW_TOTAL_PROOF_RUNS &&
        row?.childArtifactRetentionExpectedProofCount === REQUIRED_NO_WINDOW_TOTAL_PROOF_RUNS &&
        row?.childArtifactRetentionMetadataRowCount === REQUIRED_NO_WINDOW_TOTAL_PROOF_RUNS &&
        row?.childArtifactRetentionCleanedArtifactCount === REQUIRED_NO_WINDOW_TOTAL_PROOF_RUNS &&
        row?.childArtifactRetentionRetainedArtifactCount === 0 &&
        row?.childArtifactRetentionSummaryBoundCount === REQUIRED_NO_WINDOW_TOTAL_PROOF_RUNS &&
        row?.childArtifactRetentionMetadataCurrent === true &&
        row?.openGateContractSyncChildOwnerReadinessSafePreflightProofCount === REQUIRED_NO_WINDOW_REPEAT_COUNT &&
        row?.openGateContractSyncChildOwnerReadinessSafePreflightRowCount === REQUIRED_NO_WINDOW_REPEAT_COUNT &&
        row?.expectedOpenGateContractSyncChildOwnerReadinessSafePreflightRowCount === REQUIRED_NO_WINDOW_REPEAT_COUNT &&
        row?.ownerEvidenceSubmissionsChildSelfTestCaseCount >= CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT &&
        row?.expectedOwnerEvidenceSubmissionsSelfTestCaseCount === CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT
      ) ||
      (
        row?.allRequiredChildFreshnessFieldsPresent === false &&
        REQUIRED_DOC_POINTER_NO_WINDOW_SUITE_ROW_FIELDS.every(field => childFreshness[field] === false) &&
        row?.temporaryWorkspaceCleanupPolicy == null &&
        row?.temporaryWorkspaceCleanupAttempted == null &&
        row?.temporaryWorkspaceCleanupCleaned == null &&
        row?.temporaryWorkspaceCleanupPassed == null &&
        row?.childArtifactRetentionPolicy == null &&
        row?.childArtifactRetentionProofCount == null &&
        row?.childArtifactRetentionExpectedProofCount == null &&
        row?.childArtifactRetentionMetadataRowCount == null &&
        row?.childArtifactRetentionCleanedArtifactCount == null &&
        row?.childArtifactRetentionRetainedArtifactCount == null &&
        row?.childArtifactRetentionSummaryBoundCount == null &&
        row?.childArtifactRetentionMetadataCurrent == null &&
        row?.ownerEvidenceSubmissionsChildSelfTestCaseCount == null &&
        row?.expectedOwnerEvidenceSubmissionsSelfTestCaseCount == null &&
        row?.openGateContractSyncChildOwnerReadinessSafePreflightProofCount == null &&
        row?.openGateContractSyncChildOwnerReadinessSafePreflightRowCount == null &&
        row?.expectedOpenGateContractSyncChildOwnerReadinessSafePreflightRowCount == null
      )
    )
}

function docPointerOpenGateContractSyncRowSummary(json) {
  const checkedArtifacts = Array.isArray(json?.artifactValidation?.checked)
    ? json.artifactValidation.checked
    : []
  const row = checkedArtifacts.find(item =>
    item?.id === 'open-gate-contract-sync' &&
    item?.path === CURRENT_DOC_POINTER_SYNC_CHAIN.openGateContractSync
  )
  if (!row) {
    return {
      path: null,
      passed: null,
      currentContract: null,
      selfTestCaseCount: null,
      selfTestFailedCaseCount: null,
      docPointerSyncMatchesCanonicalContract: null,
      currentContractMirrored: false,
      docPointerOwnerEvidenceOperatorReadinessRow: null,
      docPointerOwnerEvidenceOperatorReadinessRowCurrent: false,
      docPointerNoWindowSuiteRow: null,
      docPointerNoWindowSuiteRowCurrent: false
    }
  }
  const currentContract = row.currentContract ?? null
  const closureState = closureStateFromCompletionGuard(currentContract)
  const ownerReadinessRow = row.docPointerOwnerEvidenceOperatorReadinessRow ?? null
  const noWindowSuiteRow = row.docPointerNoWindowSuiteRow ?? null
  const currentContractMirrored =
    completionSummaryMatchesClosureState(currentContract, closureState) &&
    currentContract?.ownerActionCount === 7 &&
    currentContract?.rawEvidenceKindCount === 8 &&
    currentContract?.closedMachineGateCount === CURRENT_CLOSED_MACHINE_GATE_COUNT &&
    currentContract?.noWindowProofCountPerRound === REQUIRED_NO_WINDOW_PROOF_COUNT_PER_ROUND &&
    currentContract?.noWindowTotalProofRuns === REQUIRED_NO_WINDOW_TOTAL_PROOF_RUNS &&
    currentContract?.docPointerCheckedDocumentCount === CURRENT_DOC_POINTER_CHECKED_DOCUMENT_COUNT &&
    sameStringMembers(currentContract?.docPointerCheckedDocumentIds, CURRENT_DOC_POINTER_CHECKED_DOCUMENT_IDS) &&
    currentContract?.docPointerCheckedArtifactCount === CURRENT_DOC_POINTER_CHECKED_ARTIFACT_COUNT &&
    sameStringMembers(currentContract?.docPointerCheckedArtifactIds, CURRENT_DOC_POINTER_CHECKED_ARTIFACT_IDS) &&
    currentContract?.docPointerPromptCurrentStatusPointersCurrent === true &&
    sameStringMembers(
      currentContract?.docPointerPromptCurrentStatusPointerDocumentIds,
      CURRENT_PROMPT_STATUS_POINTER_DOCUMENT_IDS
    ) &&
    currentContract?.docPointerPromptCurrentStatusPointerDocumentCount ===
      CURRENT_PROMPT_STATUS_POINTER_DOCUMENT_IDS.length &&
    currentContract?.docPointerSelfTestCaseCount >= CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT &&
    row.selfTestCaseCount >= CURRENT_OPEN_GATE_CONTRACT_SYNC_SELF_TEST_CASE_COUNT &&
    row.selfTestFailedCaseCount === 0 &&
    row.docPointerSyncMatchesCanonicalContract === true
  return {
    path: row.path ?? null,
    passed: row.passed === true,
    currentContract,
    selfTestCaseCount: row.selfTestCaseCount ?? null,
    selfTestFailedCaseCount: row.selfTestFailedCaseCount ?? null,
    docPointerSyncMatchesCanonicalContract: row.docPointerSyncMatchesCanonicalContract ?? null,
    currentContractMirrored,
    docPointerOwnerEvidenceOperatorReadinessRow: ownerReadinessRow,
    docPointerOwnerEvidenceOperatorReadinessRowCurrent: docPointerContractSyncOwnerReadinessRowCurrent(ownerReadinessRow),
    docPointerNoWindowSuiteRow: noWindowSuiteRow,
    docPointerNoWindowSuiteRowCurrent: docPointerContractSyncNoWindowSuiteRowCurrent(noWindowSuiteRow)
  }
}

function docPointerFinalReadinessHygieneRowCurrent(json) {
  const row = docPointerFinalReadinessRowSummary(json)
  if (
    row.path === CURRENT_DOC_POINTER_SYNC_CHAIN.finalReadiness &&
    row.passed === true &&
    row.currentEvidenceDiskArtifactBindingsCurrent === true &&
    row.sidecarHygieneMirrored === true &&
    row.topLevelCompletionSummaryMirrored === true
  ) {
    return true
  }
  return docPointerUsesFinalReadinessRefreshBootstrap(json)
}

function expectedDocPointerOperatorExecutionPackRows() {
  return REQUIRED_OWNER_ACTION_IDS.map(ownerActionId => {
    const expected = OWNER_EVIDENCE_ACTION_COVERAGE_REQUIREMENTS[ownerActionId]
    const rawEvidenceFileNames = expected.requiredRawEvidenceKinds
      .map(kind => `${ownerActionId}.${kind}.raw-evidence.json`)
    const submissionWrapperFileNames = expected.requiredRawEvidenceKinds
      .map(kind => `${ownerActionId}.${kind}.submission.json`)
    const semanticRuleCount = expected.requiredRawEvidenceKinds.reduce((total, kind) => {
      const rules = REQUIRED_RAW_SEMANTIC_RULES_BY_KIND[kind] ?? []
      return total + rules.length
    }, 0)

    return {
      ownerActionId,
      gateId: expected.gateId,
      requiredRawEvidenceKinds: expected.requiredRawEvidenceKinds,
      rawEvidenceFileNames,
      submissionWrapperFileNames,
      closureReviewDecisionFileName: plannedClosureReviewDecisionFileName(ownerActionId),
      safePreflightCommand: CURRENT_OPERATOR_SAFE_PREFLIGHT_COMMANDS_BY_ACTION[ownerActionId] ?? null,
      defaultForbiddenCommands: CURRENT_OPERATOR_DEFAULT_FORBIDDEN_COMMANDS_BY_ACTION[ownerActionId] ?? [],
      semanticRuleCount
    }
  })
}

function docPointerFinalReadinessOperatorRowMirrorCurrent(summary) {
  if (!summary || !Array.isArray(summary.rows)) return false
  const expectedRows = expectedDocPointerOperatorExecutionPackRows()
  const expectedPlannedFileNames = expectedRows.flatMap(row => [
    ...row.rawEvidenceFileNames,
    ...row.submissionWrapperFileNames
  ])
  return summary.canonicalGateBindingsMirrored === true &&
    summary.rowCount === REQUIRED_OWNER_ACTION_IDS.length &&
    summary.plannedFileNameCount === expectedPlannedFileNames.length &&
    summary.uniquePlannedFileNameCount === expectedPlannedFileNames.length &&
    summary.closureReviewDecisionFileNameCount === REQUIRED_OWNER_ACTION_IDS.length &&
    summary.uniqueClosureReviewDecisionFileNameCount === REQUIRED_OWNER_ACTION_IDS.length &&
    summary.allRowsKeepProductGateOpen === true &&
    summary.allRowsRequireClosureReviewDecision === true &&
    summary.allRowsHaveReviewChecklist === true &&
    summary.allRowsHaveCurrentSafePreflightCommandIdentities === true &&
    summary.allRowsHaveCurrentDefaultForbiddenCommandIdentities === true &&
    summary.allRowsHaveCurrentClosureReviewDecisionFileNames === true &&
    summary.totalSemanticRuleCount === OPERATOR_REQUIRED_SEMANTIC_RULE_COUNT &&
    summary.rows.length === expectedRows.length &&
    summary.rows.every((row, index) => {
      const expected = expectedRows[index]
      return row?.ownerActionId === expected.ownerActionId &&
        row?.gateId === expected.gateId &&
        sameStringMembers(row?.requiredRawEvidenceKinds, expected.requiredRawEvidenceKinds) &&
        sameStringMembers(row?.rawEvidenceFileNames, expected.rawEvidenceFileNames) &&
        sameStringMembers(row?.submissionWrapperFileNames, expected.submissionWrapperFileNames) &&
        row?.closureReviewDecisionFileName === expected.closureReviewDecisionFileName &&
        row?.reviewChecklistItemCount === OPERATOR_REVIEW_CHECKLIST_ITEM_COUNT &&
        row?.semanticRuleCount === expected.semanticRuleCount &&
        row?.safePreflightCommand === expected.safePreflightCommand &&
        sameStringMembers(row?.defaultForbiddenCommands, expected.defaultForbiddenCommands) &&
        Number.isInteger(row?.defaultForbiddenCommandCount) &&
        row.defaultForbiddenCommandCount === expected.defaultForbiddenCommands.length &&
        row?.closureReviewDecisionRequired === true
    })
}

function docPointerOperatorExecutionPackRowsFixture() {
  const rows = expectedDocPointerOperatorExecutionPackRows().map(row => ({
    ...row,
    reviewChecklistItemCount: OPERATOR_REVIEW_CHECKLIST_ITEM_COUNT,
    defaultForbiddenCommandCount: row.defaultForbiddenCommands.length,
    closureReviewDecisionRequired: true
  }))
  return {
    rowCount: rows.length,
    plannedFileNameCount: rows.flatMap(row => [
      ...row.rawEvidenceFileNames,
      ...row.submissionWrapperFileNames
    ]).length,
    uniquePlannedFileNameCount: new Set(rows.flatMap(row => [
      ...row.rawEvidenceFileNames,
      ...row.submissionWrapperFileNames
    ])).size,
    closureReviewDecisionFileNameCount: rows.length,
    uniqueClosureReviewDecisionFileNameCount: new Set(rows.map(row => row.closureReviewDecisionFileName)).size,
    totalSemanticRuleCount: OPERATOR_REQUIRED_SEMANTIC_RULE_COUNT,
    allRowsKeepProductGateOpen: true,
    allRowsRequireClosureReviewDecision: true,
    allRowsHaveReviewChecklist: true,
    allRowsHaveCurrentSafePreflightCommandIdentities: true,
    allRowsHaveCurrentDefaultForbiddenCommandIdentities: true,
    allRowsHaveCurrentClosureReviewDecisionFileNames: true,
    canonicalGateBindingsMirrored: true,
    rows
  }
}

function operatorReadinessExecutionPackSummary(json) {
  const rows = Array.isArray(json?.executionPack?.rows) ? json.executionPack.rows : []
  const rowSummaries = rows.map(row => {
    const plannedFiles = Array.isArray(row?.submissionPacket?.evidenceFiles)
      ? row.submissionPacket.evidenceFiles
      : []
    const rawEvidenceFileNames = plannedFiles
      .map(file => file?.rawEvidenceFileName)
      .filter(fileName => typeof fileName === 'string')
    const submissionWrapperFileNames = plannedFiles
      .map(file => file?.submissionWrapperFileName)
      .filter(fileName => typeof fileName === 'string')
    const requiredRawEvidenceKinds = Array.isArray(row?.requiredRawEvidenceKinds)
      ? row.requiredRawEvidenceKinds
      : []
    const semanticRuleCount = requiredRawEvidenceKinds.reduce((total, kind) => {
      const rules = Array.isArray(row?.requiredSemanticRulesByKind?.[kind])
        ? row.requiredSemanticRulesByKind[kind]
        : []
      return total + rules.length
    }, 0)
    const reviewChecklist = Array.isArray(row?.reviewChecklist) ? row.reviewChecklist : []
    const defaultForbiddenCommands = Array.isArray(row?.commands?.defaultForbiddenCommands)
      ? row.commands.defaultForbiddenCommands
      : []

    return {
      ownerActionId: row?.ownerActionId ?? null,
      gateId: row?.gateId ?? null,
      status: row?.status ?? null,
      productGateClosed: row?.productGateClosed ?? null,
      requiredRawEvidenceKinds,
      rawEvidenceFileNames,
      submissionWrapperFileNames,
      reviewChecklistItemCount: reviewChecklist.length,
      semanticRuleCount,
      safePreflightCommand: row?.commands?.safePreflightCommand ?? null,
      defaultForbiddenCommands,
      defaultForbiddenCommandCount: defaultForbiddenCommands.length,
      closureReviewDecisionRequired: row?.closureBoundary?.closureReviewDecision?.decisionArtifactRequired === true,
      closureReviewDecisionFileName: row?.closureBoundary?.closureReviewDecision?.plannedDecisionFileName ?? null
    }
  })
  const allPlannedFileNames = rowSummaries.flatMap(row => [
    ...row.rawEvidenceFileNames,
    ...row.submissionWrapperFileNames
  ])
  const closureReviewDecisionFileNames = rowSummaries
    .map(row => row.closureReviewDecisionFileName)
    .filter(Boolean)

  return {
    rowCount: rowSummaries.length,
    plannedFileNameCount: allPlannedFileNames.length,
    uniquePlannedFileNameCount: new Set(allPlannedFileNames).size,
    closureReviewDecisionFileNameCount: closureReviewDecisionFileNames.length,
    uniqueClosureReviewDecisionFileNameCount: new Set(closureReviewDecisionFileNames).size,
    rows: rowSummaries,
    allRowsKeepProductGateOpen: rowSummaries.every(row => row.productGateClosed === false),
    allRowsRequireClosureReviewDecision: rowSummaries.every(row => row.closureReviewDecisionRequired === true),
    allRowsHaveReviewChecklist: rowSummaries.every(row => row.reviewChecklistItemCount === OPERATOR_REVIEW_CHECKLIST_ITEM_COUNT),
    allRowsHaveCurrentSafePreflightCommandIdentities: rowSummaries.every(row =>
      row.safePreflightCommand === CURRENT_OPERATOR_SAFE_PREFLIGHT_COMMANDS_BY_ACTION[row.ownerActionId]
    ),
    allRowsHaveCurrentDefaultForbiddenCommandIdentities: rowSummaries.every(row => {
      const expectedCommands = CURRENT_OPERATOR_DEFAULT_FORBIDDEN_COMMANDS_BY_ACTION[row.ownerActionId] ?? []
      return sameStringMembers(row.defaultForbiddenCommands, expectedCommands) &&
        row.defaultForbiddenCommandCount === expectedCommands.length
    }),
    allRowsHaveCurrentClosureReviewDecisionFileNames: rowSummaries.every(row =>
      row.closureReviewDecisionFileName === plannedClosureReviewDecisionFileName(row.ownerActionId)
    ),
    totalSemanticRuleCount: rowSummaries.reduce((total, row) => total + row.semanticRuleCount, 0)
  }
}

function operatorReadinessExecutionPackSummaryIsCurrent(summary) {
  if (!summary || !Array.isArray(summary.rows)) return false

  const expectedRows = REQUIRED_OWNER_ACTION_IDS.map(ownerActionId => {
    const expected = OWNER_EVIDENCE_ACTION_COVERAGE_REQUIREMENTS[ownerActionId]
    const rawEvidenceFileNames = expected.requiredRawEvidenceKinds
      .map(kind => `${ownerActionId}.${kind}.raw-evidence.json`)
    const submissionWrapperFileNames = expected.requiredRawEvidenceKinds
      .map(kind => `${ownerActionId}.${kind}.submission.json`)
    const semanticRuleCount = expected.requiredRawEvidenceKinds.reduce((total, kind) => {
      const rules = REQUIRED_RAW_SEMANTIC_RULES_BY_KIND[kind] ?? []
      return total + rules.length
    }, 0)
    const defaultForbiddenCommands = CURRENT_OPERATOR_DEFAULT_FORBIDDEN_COMMANDS_BY_ACTION[ownerActionId] ?? []

    return {
      ownerActionId,
      gateId: expected.gateId,
      requiredRawEvidenceKinds: expected.requiredRawEvidenceKinds,
      rawEvidenceFileNames,
      submissionWrapperFileNames,
      closureReviewDecisionFileName: plannedClosureReviewDecisionFileName(ownerActionId),
      safePreflightCommand: CURRENT_OPERATOR_SAFE_PREFLIGHT_COMMANDS_BY_ACTION[ownerActionId] ?? null,
      defaultForbiddenCommands,
      semanticRuleCount
    }
  })
  const expectedPlannedFileNames = expectedRows.flatMap(row => [
    ...row.rawEvidenceFileNames,
    ...row.submissionWrapperFileNames
  ])

  return summary.rowCount === REQUIRED_OWNER_ACTION_IDS.length &&
    summary.plannedFileNameCount === expectedPlannedFileNames.length &&
    summary.uniquePlannedFileNameCount === expectedPlannedFileNames.length &&
    summary.closureReviewDecisionFileNameCount === REQUIRED_OWNER_ACTION_IDS.length &&
    summary.uniqueClosureReviewDecisionFileNameCount === REQUIRED_OWNER_ACTION_IDS.length &&
    summary.allRowsKeepProductGateOpen === true &&
    summary.allRowsRequireClosureReviewDecision === true &&
    summary.allRowsHaveReviewChecklist === true &&
    summary.allRowsHaveCurrentSafePreflightCommandIdentities === true &&
    summary.allRowsHaveCurrentDefaultForbiddenCommandIdentities === true &&
    summary.allRowsHaveCurrentClosureReviewDecisionFileNames === true &&
    summary.totalSemanticRuleCount === OPERATOR_REQUIRED_SEMANTIC_RULE_COUNT &&
    summary.rows.length === expectedRows.length &&
    summary.rows.every((row, index) => {
      const expected = expectedRows[index]
      return row?.ownerActionId === expected.ownerActionId &&
        row?.gateId === expected.gateId &&
        ['all-required-kinds-submitted', 'missing-required-kinds'].includes(row?.status) &&
        row?.productGateClosed === false &&
        sameStringMembers(row?.requiredRawEvidenceKinds, expected.requiredRawEvidenceKinds) &&
        sameStringMembers(row?.rawEvidenceFileNames, expected.rawEvidenceFileNames) &&
        sameStringMembers(row?.submissionWrapperFileNames, expected.submissionWrapperFileNames) &&
        row?.closureReviewDecisionFileName === expected.closureReviewDecisionFileName &&
        row?.reviewChecklistItemCount === OPERATOR_REVIEW_CHECKLIST_ITEM_COUNT &&
        row?.semanticRuleCount === expected.semanticRuleCount &&
        row?.safePreflightCommand === expected.safePreflightCommand &&
        sameStringMembers(row?.defaultForbiddenCommands, expected.defaultForbiddenCommands) &&
        Number.isInteger(row?.defaultForbiddenCommandCount) &&
        row.defaultForbiddenCommandCount === expected.defaultForbiddenCommands.length &&
        row?.closureReviewDecisionRequired === true
    })
}

function proofIdsForSuite(json) {
  const firstRound = Array.isArray(json?.rounds) ? json.rounds[0] : null
  return Array.isArray(firstRound?.proofs)
    ? firstRound.proofs.map(proof => proof.id).filter(Boolean)
    : []
}

function timedOutProofRunCount(json) {
  if (!Array.isArray(json?.rounds)) return 0
  return json.rounds
    .flatMap(round => Array.isArray(round.proofs) ? round.proofs : [])
    .filter(proof => proof?.timedOut === true)
    .length
}

function sameStringMembers(actual, expected) {
  if (!Array.isArray(actual) || actual.length !== expected.length) return false
  const actualSet = new Set(actual)
  return expected.every(item => actualSet.has(item))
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
  if (!closureReadyGateIds.every(gateId => REQUIRED_OPEN_GATES.includes(gateId))) return null
  if (!closureReadyOwnerActionIds.every(ownerActionId => REQUIRED_OWNER_ACTION_IDS.includes(ownerActionId))) return null
  const openGateIds = REQUIRED_OPEN_GATES.filter(gateId => !closureReadyGateIds.includes(gateId))
  const state = {
    openGateCount: openGateIds.length,
    openGateIds,
    readyToClaimR9Complete: openGateIds.length === 0,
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

function semanticRulesCarryPortableBoundArtifactPath(rules) {
  return Array.isArray(rules) &&
    rules.some(rule => typeof rule === 'string' &&
      rule.includes(REQUIRED_BOUND_ARTIFACT_PATH_RULE_DETAIL) &&
      REQUIRED_BOUND_ARTIFACT_PATH_RULE_TOKENS.every(token => rule.includes(token)))
}

function topLevelCompletionSummaryMirrorsCompletionGuard(report) {
  const guard = report?.completionGuard
  return guard &&
    report?.readyToClaimR9Complete === guard.allClosed &&
    report?.openGateCount === guard.openGateCount &&
    sameStringMembers(report?.openGateIds, guard.openGateIds ?? []) &&
    report?.closedMachineGateCount === guard.closedMachineGateCount &&
    report?.acceptedSubmissionCount === guard.acceptedSubmissionCount &&
    report?.schemaAcceptedSubmissionCount === guard.schemaAcceptedSubmissionCount &&
    report?.blockedSubmissionCount === guard.blockedSubmissionCount &&
    report?.reviewRejectedSubmissionCount === guard.reviewRejectedSubmissionCount &&
    report?.rejectedSubmissionCount === guard.rejectedSubmissionCount &&
    report?.allRequiredKindsSubmittedOwnerActionCount === guard.allRequiredKindsSubmittedOwnerActionCount &&
    sameStringMembers(
      report?.allRequiredKindsSubmittedOwnerActionIds,
      guard.allRequiredKindsSubmittedOwnerActionIds ?? []
    ) &&
    report?.missingOwnerActionCount === guard.missingOwnerActionCount &&
    sameStringMembers(report?.missingOwnerActionIds, guard.missingOwnerActionIds ?? []) &&
    report?.closureReadyOwnerActionCount === guard.closureReadyOwnerActionCount &&
    sameStringMembers(report?.closureReadyOwnerActionIds, guard.closureReadyOwnerActionIds ?? []) &&
    report?.closureReadyGateCount === guard.closureReadyGateCount &&
    sameStringMembers(report?.closureReadyGateIds, guard.closureReadyGateIds ?? [])
}

function docPointerCheckedDocumentIds(json) {
  return Array.isArray(json?.documentValidation?.checked)
    ? json.documentValidation.checked.map(row => row?.id)
    : []
}

function docPointerCheckedDocumentIdsMatchContract(json) {
  return sameStringMembers(docPointerCheckedDocumentIds(json), CURRENT_DOC_POINTER_CHECKED_DOCUMENT_IDS)
}

function environmentRequirementsMatch(actual, expected) {
  if (!actual || typeof actual !== 'object' || Array.isArray(actual)) return false
  return Object.entries(expected).every(([key, value]) => actual[key] === value)
}

function requiredObservationKeysMatch(actual, expected) {
  if (!actual || typeof actual !== 'object' || Array.isArray(actual)) return false
  return Object.entries(expected).every(([kind, keys]) => sameStringMembers(actual[kind], keys))
}

function ownerEvidenceCoverageRows(json) {
  return Array.isArray(json?.coverageMatrix) ? json.coverageMatrix : []
}

function ownerEvidenceCoverageRowsCoverRequiredActions(json) {
  const rows = ownerEvidenceCoverageRows(json)
  if (rows.length !== REQUIRED_OWNER_ACTION_IDS.length) return false
  const ids = new Set(rows.map(row => row?.ownerActionId))
  return REQUIRED_OWNER_ACTION_IDS.every(id => ids.has(id))
}

function ownerEvidenceCoverageRowsMatchContract(json) {
  if (!ownerEvidenceCoverageRowsCoverRequiredActions(json)) return false

  return ownerEvidenceCoverageRows(json).every(row => {
    const expected = OWNER_EVIDENCE_ACTION_COVERAGE_REQUIREMENTS[row?.ownerActionId]
    if (!expected) return false
    const acceptedKinds = Array.isArray(row.acceptedRawEvidenceKinds) ? row.acceptedRawEvidenceKinds : null
    const missingKinds = Array.isArray(row.missingRawEvidenceKinds) ? row.missingRawEvidenceKinds : null
    const statusMatchesKinds = row.status === 'all-required-kinds-submitted'
      ? missingKinds?.length === 0
      : row.status === 'missing-required-kinds' && missingKinds?.length > 0

    return row.gateId === expected.gateId &&
      row.productGateClosed === false &&
      ['all-required-kinds-submitted', 'missing-required-kinds'].includes(row.status) &&
      statusMatchesKinds &&
      sameStringMembers(row.requiredRawEvidenceKinds, expected.requiredRawEvidenceKinds) &&
      acceptedKinds !== null &&
      missingKinds !== null &&
      acceptedKinds.every(kind => expected.requiredRawEvidenceKinds.includes(kind)) &&
      missingKinds.every(kind => expected.requiredRawEvidenceKinds.includes(kind)) &&
      sameStringMembers([...acceptedKinds, ...missingKinds], expected.requiredRawEvidenceKinds) &&
      Number.isInteger(row.acceptedSubmissionCount) &&
      Number.isInteger(row.rejectedSubmissionCount) &&
      environmentRequirementsMatch(row.environmentRequirements, expected.environmentRequirements) &&
      requiredObservationKeysMatch(row.requiredObservationKeysByKind, expected.requiredObservationKeysByKind) &&
      typeof row.currentBoundary === 'string' &&
      row.currentBoundary.trim().length > 0
  })
}

function ownerEvidenceCoverageSummaryMatchesRows(json) {
  const rows = ownerEvidenceCoverageRows(json)
  const allSubmitted = rows
    .filter(row => row.status === 'all-required-kinds-submitted')
    .map(row => row.ownerActionId)
  const missing = rows
    .filter(row => row.status === 'missing-required-kinds')
    .map(row => row.ownerActionId)
  return sameStringMembers(json?.submissionSummary?.allRequiredKindsSubmittedOwnerActionIds, allSubmitted) &&
    sameStringMembers(json?.submissionSummary?.missingRequiredEvidenceOwnerActionIds, missing)
}

function ownerEvidenceSubmissionEntries(json) {
  return Array.isArray(json?.submissions) ? json.submissions : []
}

function ownerEvidenceSubmittedEntries(json) {
  return ownerEvidenceSubmissionEntries(json)
    .filter(entry => entry?.accepted === true && entry?.claim?.status === 'submitted')
}

function ownerEvidenceSchemaAcceptedEntries(json) {
  return ownerEvidenceSubmissionEntries(json)
    .filter(entry => entry?.accepted === true)
}

function ownerEvidenceEntriesWithPlannedFileIdentities(entries) {
  return entries.filter(entry => entry?.plannedFileIdentity?.allMatched === true)
}

function ownerEvidenceAcceptedKindsForAction(entries, ownerActionId) {
  return Array.from(new Set(entries
    .filter(entry => entry?.ownerActionId === ownerActionId && typeof entry?.rawEvidenceKind === 'string')
    .map(entry => entry.rawEvidenceKind)))
}

function ownerEvidenceAllRequiredSubmittedActionIdsFromSubmissions(json) {
  const submitted = ownerEvidenceSubmittedEntries(json)
  return REQUIRED_OWNER_ACTION_IDS.filter(ownerActionId => {
    const expected = OWNER_EVIDENCE_ACTION_COVERAGE_REQUIREMENTS[ownerActionId]
    if (!expected) return false
    const acceptedKinds = ownerEvidenceAcceptedKindsForAction(submitted, ownerActionId)
    return expected.requiredRawEvidenceKinds.every(kind => acceptedKinds.includes(kind))
  })
}

function ownerEvidenceSummaryMirrorsRawSubmissions(json) {
  const summary = json?.submissionSummary
  if (!summary) return false
  const submissions = ownerEvidenceSubmissionEntries(json)
  const schemaAccepted = ownerEvidenceSchemaAcceptedEntries(json)
  const accepted = ownerEvidenceSubmittedEntries(json)
  const blocked = schemaAccepted.filter(entry => entry?.claim?.status === 'blocked')
  const reviewRejected = schemaAccepted.filter(entry => entry?.claim?.status === 'rejected')
  const rejected = submissions.filter(entry => entry?.accepted !== true)
  const acceptedOwnerActionIds = Array.from(new Set(
    accepted.map(entry => entry.ownerActionId).filter(id => REQUIRED_OWNER_ACTION_IDS.includes(id))
  ))
  const missingOwnerActionIds = REQUIRED_OWNER_ACTION_IDS.filter(id => !acceptedOwnerActionIds.includes(id))
  const allRequiredKindsSubmittedOwnerActionIds = ownerEvidenceAllRequiredSubmittedActionIdsFromSubmissions(json)
  const missingRequiredEvidenceOwnerActionIds = REQUIRED_OWNER_ACTION_IDS
    .filter(id => !allRequiredKindsSubmittedOwnerActionIds.includes(id))

  return summary.discoveredSubmissionCount === submissions.length &&
    summary.acceptedSubmissionCount === accepted.length &&
    summary.schemaAcceptedSubmissionCount === schemaAccepted.length &&
    summary.blockedSubmissionCount === blocked.length &&
    summary.reviewRejectedSubmissionCount === reviewRejected.length &&
    summary.rejectedSubmissionCount === rejected.length &&
    sameStringMembers(summary.acceptedOwnerActionIds, acceptedOwnerActionIds) &&
    sameStringMembers(summary.missingOwnerActionIds, missingOwnerActionIds) &&
    sameStringMembers(summary.allRequiredKindsSubmittedOwnerActionIds, allRequiredKindsSubmittedOwnerActionIds) &&
    sameStringMembers(summary.missingRequiredEvidenceOwnerActionIds, missingRequiredEvidenceOwnerActionIds) &&
    summary.plannedFileIdentityMatchedSubmissionCount === ownerEvidenceEntriesWithPlannedFileIdentities(submissions).length &&
    summary.schemaAcceptedSubmissionsWithPlannedFileIdentities === ownerEvidenceEntriesWithPlannedFileIdentities(schemaAccepted).length &&
    summary.acceptedSubmissionsWithPlannedFileIdentities === ownerEvidenceEntriesWithPlannedFileIdentities(accepted).length
}

function ownerEvidenceCoverageRowsMirrorRawSubmissions(json) {
  if (!ownerEvidenceCoverageRowsCoverRequiredActions(json)) return false
  const rows = ownerEvidenceCoverageRows(json)
  const submissions = ownerEvidenceSubmissionEntries(json)
  const accepted = ownerEvidenceSubmittedEntries(json)

  return REQUIRED_OWNER_ACTION_IDS.every(ownerActionId => {
    const expected = OWNER_EVIDENCE_ACTION_COVERAGE_REQUIREMENTS[ownerActionId]
    const row = rows.find(item => item?.ownerActionId === ownerActionId)
    if (!expected || !row) return false
    const acceptedForAction = accepted.filter(entry => entry?.ownerActionId === ownerActionId)
    const rejectedForAction = submissions.filter(entry =>
      entry?.ownerActionId === ownerActionId &&
      entry?.accepted !== true
    )
    const acceptedKinds = ownerEvidenceAcceptedKindsForAction(acceptedForAction, ownerActionId)
    const missingKinds = expected.requiredRawEvidenceKinds.filter(kind => !acceptedKinds.includes(kind))
    const expectedStatus = missingKinds.length === 0 ? 'all-required-kinds-submitted' : 'missing-required-kinds'

    return row.status === expectedStatus &&
      sameStringMembers(row.acceptedRawEvidenceKinds, acceptedKinds) &&
      sameStringMembers(row.missingRawEvidenceKinds, missingKinds) &&
      row.acceptedSubmissionCount === acceptedForAction.length &&
      row.rejectedSubmissionCount === rejectedForAction.length
  })
}

function ownerEvidenceAuditManifestIsCurrent(json) {
  const manifest = json?.auditManifest
  return manifest?.schemaVersion === 'devhub-r9-owner-evidence-audit-manifest-v1' &&
    Number.isInteger(manifest?.scannedFileCount) &&
    manifest.scannedFileCount >= 1 &&
    manifest.entryCount === manifest.scannedFileCount &&
    Array.isArray(manifest.entries) &&
    manifest.entries.length === manifest.entryCount &&
    manifest.summary?.acceptedSubmissionCount === json?.submissionSummary?.acceptedSubmissionCount &&
    manifest.summary?.schemaAcceptedSubmissionCount === json?.submissionSummary?.schemaAcceptedSubmissionCount &&
    manifest.summary?.blockedSubmissionCount === json?.submissionSummary?.blockedSubmissionCount &&
    manifest.summary?.reviewRejectedSubmissionCount === json?.submissionSummary?.reviewRejectedSubmissionCount &&
    manifest.summary?.rejectedSubmissionCount === json?.submissionSummary?.rejectedSubmissionCount &&
    manifest.summary?.parseErrorCount === json?.submissionSummary?.parseErrorCount &&
    manifest.summary?.skippedRawEvidenceFileCount === json?.submissionSummary?.skippedRawEvidenceFileCount &&
    manifest.summary?.skippedTemplateFileCount === json?.submissionSummary?.skippedTemplateFileCount &&
    manifest.summary?.templateErrorCount === json?.submissionSummary?.templateErrorCount &&
    manifest.summary?.skippedClosureReviewDecisionFileCount === json?.submissionSummary?.skippedClosureReviewDecisionFileCount &&
    manifest.summary?.closureReviewDecisionErrorCount === json?.submissionSummary?.closureReviewDecisionErrorCount &&
    manifest.entries.every(entry =>
      typeof entry.file === 'string' &&
      entry.file.length > 0 &&
      typeof entry.sha256 === 'string' &&
      /^[a-f0-9]{64}$/.test(entry.sha256) &&
      Number.isInteger(entry.sizeBytes) &&
      entry.sizeBytes >= 0 &&
      typeof entry.mtime === 'string' &&
      !Number.isNaN(Date.parse(entry.mtime)) &&
      typeof entry.classification === 'string' &&
      entry.classification.length > 0 &&
      typeof entry.reason === 'string' &&
      entry.reason.length > 0
    )
}

function ownerEvidenceSourceManifestIsCurrent(json) {
  return json?.currentRevision?.available === true &&
    FULL_GIT_COMMIT_RE.test(json?.currentRevision?.commit ?? '') &&
    json?.currentRevision?.sourceManifestSha256 === currentSourceManifest.sha256 &&
    json?.currentRevision?.sourceManifestFileCount === currentSourceManifest.fileCount
}

function ownerEvidenceCoverageIsCurrent(json) {
  return ownerEvidenceSourceManifestIsCurrent(json) &&
    json?.schemaVersion === 'devhub-r9-owner-evidence-submissions-proof-v1' &&
    json?.proofKind === 'r9-owner-evidence-submissions' &&
    json?.allPassed === true &&
    json?.submissionDir === 'artifacts/r9-owner-evidence-submissions/incoming' &&
    json?.submissionSummary?.skippedTemplateFileCount === CURRENT_INCOMING_TEMPLATE_FILE_COUNT &&
    Number.isInteger(json?.submissionSummary?.skippedClosureReviewDecisionFileCount) &&
    json.submissionSummary.skippedClosureReviewDecisionFileCount >= 0 &&
    json?.submissionSummary?.closureReviewDecisionErrorCount === 0 &&
    Number.isInteger(json?.submissionSummary?.acceptedSubmissionCount) &&
    Number.isInteger(json?.submissionSummary?.schemaAcceptedSubmissionCount) &&
    Number.isInteger(json?.submissionSummary?.blockedSubmissionCount) &&
    Number.isInteger(json?.submissionSummary?.reviewRejectedSubmissionCount) &&
    Number.isInteger(json?.submissionSummary?.rejectedSubmissionCount) &&
    json.submissionSummary.schemaAcceptedSubmissionCount ===
      json.submissionSummary.acceptedSubmissionCount +
      json.submissionSummary.blockedSubmissionCount +
      json.submissionSummary.reviewRejectedSubmissionCount &&
    json?.submissionSummary?.templateErrorCount === 0 &&
    json?.selfTest?.caseCount >= CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT &&
    json?.selfTest?.failedCaseCount === 0 &&
    json?.assertions?.coverageMatrixCoversEveryRequiredAction === true &&
    json?.assertions?.noClosureReviewDecisionErrors === true &&
    json?.assertions?.closureReviewDecisionFilesDoNotCountAsEvidence === true &&
    json?.assertions?.closureReviewDecisionHashesMatchAcceptedEvidence === true &&
    json?.assertions?.closureReviewDecisionContractCurrent === true &&
    json?.assertions?.acceptedSubmissionsReflectedInCoverage === true &&
    json?.assertions?.acceptedSubmissionsHaveSemanticRawEvidence === true &&
    json?.assertions?.acceptedSubmissionsHaveNoTemplatePlaceholders === true &&
    json?.assertions?.acceptedSubmissionsHaveTimestampOrderedEvidence === true &&
    json?.assertions?.acceptedSubmissionsMatchCurrentRevision === true &&
    json?.assertions?.submissionsUsePlannedFileIdentities === true &&
    json?.assertions?.acceptedSubmissionsMatchPlannedFileIdentities === true &&
    Number.isInteger(json?.submissionSummary?.plannedFileIdentityMatchedSubmissionCount) &&
    Number.isInteger(json?.submissionSummary?.schemaAcceptedSubmissionsWithPlannedFileIdentities) &&
    Number.isInteger(json?.submissionSummary?.acceptedSubmissionsWithPlannedFileIdentities) &&
    json.submissionSummary.plannedFileIdentityMatchedSubmissionCount === json.submissionSummary.discoveredSubmissionCount &&
    json.submissionSummary.schemaAcceptedSubmissionsWithPlannedFileIdentities === json.submissionSummary.schemaAcceptedSubmissionCount &&
    json.submissionSummary.acceptedSubmissionsWithPlannedFileIdentities === json.submissionSummary.acceptedSubmissionCount &&
    json?.assertions?.coverageMatrixDoesNotCloseProductGates === true &&
    json?.assertions?.acceptedSubmissionsDoNotCloseProductGates === true &&
    json?.assertions?.auditManifestCoversEveryScannedFile === true &&
    json?.assertions?.auditManifestHashesEveryScannedFile === true &&
    json?.assertions?.auditManifestCountsMatchSummary === true &&
    json?.assertions?.auditManifestAcceptedSubmissionsAreHashBound === true &&
    json?.assertions?.incomingReadmeObservationKeysCurrent === true &&
    json?.assertions?.incomingReadmePortableBoundArtifactGuidanceCurrent === true &&
    json?.assertions?.incomingReadmePlannedFileIdentityGuidanceCurrent === true &&
    json?.assertions?.incomingReadmeSubmissionBindingGuidanceCurrent === true &&
    json?.assertions?.incomingReadmeClosureReviewDecisionGuidanceCurrent === true &&
    json?.assertions?.incomingReadmeCurrentRevisionGuidanceCurrent === true &&
    json?.assertions?.incomingReadmeReviewStatusGuidanceCurrent === true &&
    json?.assertions?.incomingReadmeEnvironmentGuidanceCurrent === true &&
    json?.incomingReadmeEnvironmentGuidanceContract?.checked === true &&
    json?.incomingReadmeEnvironmentGuidanceContract?.required === true &&
    json?.incomingReadmeEnvironmentGuidanceContract?.path === 'artifacts/r9-owner-evidence-submissions/incoming/README.md' &&
    json?.incomingReadmeEnvironmentGuidanceContract?.passed === true &&
    Array.isArray(json?.incomingReadmeEnvironmentGuidanceContract?.missingTokens) &&
    json.incomingReadmeEnvironmentGuidanceContract.missingTokens.length === 0 &&
    json?.incomingReadmeSubmissionBindingGuidanceContract?.checked === true &&
    json?.incomingReadmeSubmissionBindingGuidanceContract?.required === true &&
    json?.incomingReadmeSubmissionBindingGuidanceContract?.path === 'artifacts/r9-owner-evidence-submissions/incoming/README.md' &&
    json?.incomingReadmeSubmissionBindingGuidanceContract?.passed === true &&
    Array.isArray(json?.incomingReadmeSubmissionBindingGuidanceContract?.missingTokens) &&
    json.incomingReadmeSubmissionBindingGuidanceContract.missingTokens.length === 0 &&
    json?.assertions?.incomingReadmeTemplateScaffoldingGuidanceCurrent === true &&
    json?.incomingReadmeTemplateScaffoldingGuidanceContract?.checked === true &&
    json?.incomingReadmeTemplateScaffoldingGuidanceContract?.required === true &&
    json?.incomingReadmeTemplateScaffoldingGuidanceContract?.path === 'artifacts/r9-owner-evidence-submissions/incoming/README.md' &&
    json?.incomingReadmeTemplateScaffoldingGuidanceContract?.passed === true &&
    Array.isArray(json?.incomingReadmeTemplateScaffoldingGuidanceContract?.missingTokens) &&
    json.incomingReadmeTemplateScaffoldingGuidanceContract.missingTokens.length === 0 &&
    json?.assertions?.templateFilesCarrySemanticReviewGuidance === true &&
    ownerEvidenceCoverageRowsMatchContract(json) &&
    ownerEvidenceCoverageSummaryMatchesRows(json) &&
    ownerEvidenceSummaryMirrorsRawSubmissions(json) &&
    ownerEvidenceCoverageRowsMirrorRawSubmissions(json) &&
    ownerEvidenceAuditManifestIsCurrent(json) &&
    Array.isArray(json?.closureReviewDecisionSummaries) &&
    json.closureReviewDecisionSummaries.length === json.submissionSummary.skippedClosureReviewDecisionFileCount &&
    ownerEvidenceClosureReviewContractIsCurrent(json, OWNER_EVIDENCE_ACTION_COVERAGE_REQUIREMENTS)
}

function ownerEvidenceSummaryForGuard(json) {
  const summary = json?.submissionSummary
  const closure = json?.closureReviewDecisionContract
  return {
    acceptedSubmissionCount: Number.isInteger(summary?.acceptedSubmissionCount)
      ? summary.acceptedSubmissionCount
      : null,
    schemaAcceptedSubmissionCount: Number.isInteger(summary?.schemaAcceptedSubmissionCount)
      ? summary.schemaAcceptedSubmissionCount
      : null,
    blockedSubmissionCount: Number.isInteger(summary?.blockedSubmissionCount)
      ? summary.blockedSubmissionCount
      : null,
    reviewRejectedSubmissionCount: Number.isInteger(summary?.reviewRejectedSubmissionCount)
      ? summary.reviewRejectedSubmissionCount
      : null,
    rejectedSubmissionCount: Number.isInteger(summary?.rejectedSubmissionCount)
      ? summary.rejectedSubmissionCount
      : null,
    allRequiredKindsSubmittedOwnerActionIds: Array.isArray(summary?.allRequiredKindsSubmittedOwnerActionIds)
      ? [...summary.allRequiredKindsSubmittedOwnerActionIds]
      : [],
    missingOwnerActionIds: Array.isArray(summary?.missingRequiredEvidenceOwnerActionIds)
      ? [...summary.missingRequiredEvidenceOwnerActionIds]
      : [],
    closureReadyOwnerActionIds: Array.isArray(closure?.closureReadyOwnerActionIds)
      ? [...closure.closureReadyOwnerActionIds]
      : [],
    closureReadyGateIds: Array.isArray(closure?.closureReadyGateIds)
      ? [...closure.closureReadyGateIds]
      : []
  }
}

function taskmgrParitySourceObservable(json) {
  const allSource = json?.summary?.allModeRawProcessEnumeration
  const devSource = json?.summary?.devModeRawProcessEnumeration
  const comparableColumns = json?.summary?.taskManagerComparableColumns
  const allowedRealSources = ['cim', 'get-process', 'tasklist']
  const independentProcessSource = json?.summary?.independentProcessSource
  const independentProcessCount = json?.summary?.independentProcessCount
  const processReferenceMetadataCurrent = independentProcessSource === 'tasklist'
    ? json?.summary?.tasklistCount === independentProcessCount && json?.summary?.tasklistError === null
    : independentProcessSource === 'get-process' &&
      json?.summary?.tasklistCount === null &&
      typeof json?.summary?.tasklistError === 'string' &&
      json.summary.tasklistError.length > 0
  return json?.schemaVersion === 'devhub-taskmgr-parity-proof-v1' &&
    json?.proofKind === 'live-no-window-os-parity-proof' &&
    json?.allPassed === true &&
    json?.assertions?.independentProcessReferenceLive === true &&
    json?.assertions?.independentProcessReferenceSourceAllowed === true &&
    json?.assertions?.allProcessReachable === true &&
    json?.assertions?.devModeStrictSubset === true &&
    json?.assertions?.rawProcessSourceObservable === true &&
    json?.assertions?.rawProcessSourceAllowed === true &&
    json?.assertions?.rawProcessSnapshotReuseObservable === true &&
    json?.assertions?.memoryWithinTolerance === true &&
    json?.assertions?.memoryDerivesUsedFromAvailableWhenAvailablePresent === true &&
    json?.assertions?.taskManagerComparableColumnsPresent === true &&
    json?.assertions?.taskManagerComparableProcessCountPositive === true &&
    json?.assertions?.taskManagerCpuActivityObserved === true &&
    allowedRealSources.includes(allSource?.source) &&
    devSource?.source === 'cache' &&
    allowedRealSources.includes(devSource?.cachedSource) &&
    devSource?.cachedSource === allSource?.source &&
    Number.isFinite(independentProcessCount) &&
    independentProcessCount > 20 &&
    processReferenceMetadataCurrent &&
    Number.isFinite(json?.summary?.allModeCount) &&
    Number.isFinite(json?.summary?.devModeCount) &&
    json.summary.allModeCount >= json.summary.devModeCount &&
    json.summary.devModeCount > 0 &&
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

function startupNoFalseCompleteCaseNames(json) {
  if (Array.isArray(json?.caseNames)) {
    return json.caseNames.filter(item => typeof item === 'string')
  }
  return Array.isArray(json?.cases)
    ? json.cases.map(item => item?.name).filter(item => typeof item === 'string')
    : []
}

function startupNoFalseCompleteIsCurrent(json) {
  return json?.schemaVersion === 'devhub-startup-no-false-complete-proof-v1' &&
    json?.proofKind === 'real-readtail-fixture-replay-proof' &&
    json?.allPassed === true &&
    json?.summary?.caseCount >= CURRENT_STARTUP_NO_FALSE_COMPLETE_CASE_COUNT &&
    json?.summary?.failedCaseCount === 0 &&
    CURRENT_STARTUP_NO_FALSE_COMPLETE_REQUIRED_CASES.every(caseName => startupNoFalseCompleteCaseNames(json).includes(caseName))
}

function proofWrapperTimeoutsIsCurrent(json) {
  return proofWrapperTimeoutReportIsCurrent(json, rootDir)
}

function suiteContainsRequiredProofs(json) {
  if (!Array.isArray(json?.rounds) || json.rounds.length === 0) return false
  return json.rounds.every(round => {
    if (!Array.isArray(round.proofs)) return false
    const ids = new Set(round.proofs.map(proof => proof.id))
    return REQUIRED_NO_WINDOW_PROOF_IDS.every(id => ids.has(id))
  })
}

function suiteProofIdContractIsCurrent(json) {
  const contract = json?.suite?.proofIdContract
  return json?.assertions?.proofIdsMatchCurrentContract === true &&
    contract?.passed === true &&
    contract?.failedRoundCount === 0 &&
    contract?.requiredProofCount === REQUIRED_NO_WINDOW_PROOF_COUNT_PER_ROUND &&
    sameStringMembers(contract?.requiredProofIds, REQUIRED_NO_WINDOW_PROOF_IDS) &&
    Number.isInteger(contract?.checkedRoundCount) &&
    contract.checkedRoundCount >= REQUIRED_NO_WINDOW_REPEAT_COUNT
}

function suiteChildSelfTestCountContractIsCurrent(json) {
  const contract = json?.suite?.childProofSelfTestCountContract
  return json?.assertions?.childProofSelfTestCountsCurrent === true &&
    contract?.passed === true &&
    contract?.failedProofRunCount === 0 &&
    Number.isInteger(contract?.expectedRoundCount) &&
    contract.expectedRoundCount >= REQUIRED_NO_WINDOW_REPEAT_COUNT &&
    Number.isInteger(contract?.expectedProofRunCount) &&
    contract.expectedProofRunCount >= REQUIRED_NO_WINDOW_CHILD_SELF_TEST_PROOF_RUNS &&
    sameStringMembers(contract?.proofIds, REQUIRED_NO_WINDOW_CHILD_SELF_TEST_PROOF_IDS)
}

function suiteTaskmgrParityProofsAreSourceObservable(json) {
  const proofs = Array.isArray(json?.rounds)
    ? json.rounds.flatMap(round => Array.isArray(round.proofs) ? round.proofs : [])
      .filter(proof => proof?.id === 'taskmgr-parity')
    : []
  return proofs.length >= REQUIRED_NO_WINDOW_REPEAT_COUNT &&
    proofs.every(proof =>
      proof?.ok === true &&
      proof?.proofSpecificContractOk === true &&
      taskmgrParitySourceObservable(proof?.report)
    )
}

function suiteStartupNoFalseCompleteProofsAreCurrent(json) {
  const proofs = Array.isArray(json?.rounds)
    ? json.rounds.flatMap(round => Array.isArray(round.proofs) ? round.proofs : [])
      .filter(proof => proof?.id === 'startup-no-false-complete')
    : []
  return proofs.length >= REQUIRED_NO_WINDOW_REPEAT_COUNT &&
    proofs.every(proof =>
      proof?.ok === true &&
      proof?.proofSpecificContractOk === true &&
      startupNoFalseCompleteIsCurrent(proof?.report)
    )
}

function commandSafetySuiteChildIsCurrent(report) {
  const actualProofScripts = Array.isArray(report?.suite?.actualProofScripts)
    ? report.suite.actualProofScripts
    : []
  return report?.schemaVersion === 'devhub-r9-no-window-command-safety-v1' &&
    report?.proofKind === 'r9-no-window-command-safety' &&
    report?.allPassed === true &&
    report?.checkedFileCount === 7 &&
    report?.violationCount === 0 &&
    report?.assertions?.noWindowSuiteSourceExists === true &&
    report?.assertions?.noWindowSuiteClearsVisibleTerminalConsent === true &&
    report?.assertions?.noWindowSuiteUsesOnlyExpectedProofScripts === true &&
    report?.assertions?.noWindowSuiteHasNoForbiddenExecutableTokens === true &&
    report?.assertions?.visibleTerminalConsentCoversEveryKnownLiveBenchFile === true &&
    report?.assertions?.freshLaunchRunnerRequiresExplicitConsentBeforeSettingBenchEnv === true &&
    CURRENT_COMMAND_SAFETY_REQUIRED_PROOF_SCRIPTS.every(script => actualProofScripts.includes(script)) &&
    report?.selfTest?.caseCount >= CURRENT_COMMAND_SAFETY_SELF_TEST_CASE_COUNT &&
    report?.selfTest?.failedCaseCount === 0
}

function suiteCommandSafetyProofsAreCurrent(json) {
  const proofs = Array.isArray(json?.rounds)
    ? json.rounds.flatMap(round => Array.isArray(round.proofs) ? round.proofs : [])
      .filter(proof => proof?.id === 'r9-no-window-command-safety')
    : []
  return proofs.length >= REQUIRED_NO_WINDOW_REPEAT_COUNT &&
    proofs.every(proof =>
      proof?.ok === true &&
      proof?.proofSpecificContractOk === true &&
      commandSafetySuiteChildIsCurrent(proof?.report)
    )
}

function suiteOpenGateContractSyncProofsAreCurrent(json) {
  const proofs = Array.isArray(json?.rounds)
    ? json.rounds.flatMap(round => Array.isArray(round.proofs) ? round.proofs : [])
      .filter(proof => proof?.id === 'r9-open-gate-contract-sync')
    : []
  return proofs.length >= REQUIRED_NO_WINDOW_REPEAT_COUNT &&
    proofs.every(proof =>
      proof?.ok === true &&
      proof?.proofSpecificContractOk === true &&
      openGateContractSyncIsCurrent(proof?.report)
    )
}

function actionDossierSuiteChildIsCurrent(report) {
  const closureReadyGateIds = Array.isArray(report?.sourceLedger?.completionGuard?.closureReadyGateIds)
    ? report.sourceLedger.completionGuard.closureReadyGateIds
    : []
  const expectedOpenGateIds = REQUIRED_OPEN_GATES.filter(gateId => !closureReadyGateIds.includes(gateId))
  const actions = Array.isArray(report?.actions) ? report.actions : []
  return report?.schemaVersion === 'devhub-r9-open-gate-action-dossier-v1' &&
    report?.proofKind === 'r9-open-gate-action-dossier' &&
    report?.allPassed === true &&
    report?.sourceLedger?.path === CURRENT_DOC_POINTER_SYNC_CHAIN.readinessRefresh &&
    report?.sourceLedger?.readyToClaimR9Complete === (expectedOpenGateIds.length === 0) &&
    report?.sourceLedger?.openGateCount === expectedOpenGateIds.length &&
    sameStringMembers(report?.sourceLedger?.openGateIds, expectedOpenGateIds) &&
    report?.sourceLedger?.closedMachineGateCount === 12 &&
    Number.isInteger(report?.sourceLedger?.completionGuard?.acceptedSubmissionCount) &&
    Number.isInteger(report?.sourceLedger?.completionGuard?.schemaAcceptedSubmissionCount) &&
    Number.isInteger(report?.sourceLedger?.completionGuard?.blockedSubmissionCount) &&
    Number.isInteger(report?.sourceLedger?.completionGuard?.reviewRejectedSubmissionCount) &&
    Number.isInteger(report?.sourceLedger?.completionGuard?.rejectedSubmissionCount) &&
    Number.isInteger(report?.sourceLedger?.completionGuard?.missingOwnerActionCount) &&
    report?.sourceLedger?.selfTest?.caseCount >= MIN_READINESS_SELF_TEST_CASE_COUNT &&
    report?.sourceLedger?.selfTest?.failedCaseCount === 0 &&
    report?.actionSummary?.actionCount === expectedOpenGateIds.length &&
    actions.length === expectedOpenGateIds.length &&
    sameStringMembers(actions.map(action => action?.id), expectedOpenGateIds) &&
    report?.actionSummary?.requiresAdministratorCount === actions.filter(action => action?.requiresAdministrator).length &&
    report?.actionSummary?.requiresVisibleTerminalCount === actions.filter(action => action?.requiresVisibleTerminal).length &&
    report?.actionSummary?.requiresPnpmDevCount === actions.filter(action => action?.requiresPnpmDev).length &&
    report?.actionSummary?.requiresAuthBackedCliCount === actions.filter(action => action?.requiresAuthBackedCli).length &&
    report?.actionSummary?.requiresManualRecordingCount === actions.filter(action => action?.requiresManualRecording).length &&
    report?.actionSummary?.requiresMultiHostMatrixCount === actions.filter(action => action?.requiresMultiHostMatrix).length &&
    report?.assertions?.sourceLedgerSelfTestPassed === true &&
    report?.assertions?.sourceLedgerSemanticOwnerEvidenceRequired === true &&
    report?.assertions?.sourceLedgerTimestampOrderedOwnerEvidenceRequired === true &&
    report?.assertions?.sourceLedgerCurrentRevisionOwnerEvidenceRequired === true &&
    report?.assertions?.sourceLedgerPlannedOwnerEvidenceFileIdentitiesRequired === true &&
    report?.assertions?.sourceLedgerOperatorReadinessTemplateBindingsRequired === true &&
    report?.assertions?.sourceLedgerOperatorReadinessSemanticRulesRequired === true &&
    report?.assertions?.sourceLedgerOperatorReadinessForbiddenCommandQuarantineRequired === true &&
    report?.assertions?.sourceLedgerOperatorReadinessSafeSubmissionFileIdentitiesRequired === true &&
    report?.assertions?.sourceLedgerOperatorReadinessClosureReviewDecisionRequired === true &&
    report?.assertions?.sourceLedgerOwnerEvidenceClosureContractRequired === true &&
    report?.assertions?.sourceLedgerDocPointerOperatorExecutionPackMirrorsRequired === true &&
    report?.assertions?.sourceLedgerCompletionGuardMirrorsOwnerEvidenceSummary === true &&
    report?.assertions?.sourceLedgerCanonicalPathBound === true &&
    report?.assertions?.sourceLedgerStillIncomplete === true &&
    report?.assertions?.canonicalOpenGateSet === true &&
    report?.assertions?.actionCountMatchesOpenGateCount === true &&
    report?.assertions?.actionIdSetMatchesOpenGateSet === true &&
    report?.assertions?.everyOpenGateHasActionProfile === true &&
    report?.assertions?.everyActionMatchesRequiredFlags === true &&
    report?.assertions?.everyActionHasSafePreflight === true &&
    report?.assertions?.actionSafePreflightCommandIdentitiesCurrent === true &&
    report?.actionSummary?.actionsWithCurrentSafePreflightCommandIdentities === expectedOpenGateIds.length &&
    report?.assertions?.explicitConsentBoundariesRecorded === true &&
    report?.assertions?.actionDefaultForbiddenCommandIdentitiesCurrent === true &&
    report?.assertions?.noActionClaimsCompletion === true &&
    report?.selfTest?.caseCount >= MIN_ACTION_DOSSIER_SELF_TEST_CASE_COUNT &&
    report?.selfTest?.failedCaseCount === 0
}

function suiteActionDossierProofsAreCurrent(json) {
  const proofs = Array.isArray(json?.rounds)
    ? json.rounds.flatMap(round => Array.isArray(round.proofs) ? round.proofs : [])
      .filter(proof => proof?.id === 'r9-open-gate-action-dossier')
    : []
  return proofs.length >= REQUIRED_NO_WINDOW_REPEAT_COUNT &&
    proofs.every(proof =>
      proof?.ok === true &&
      proof?.proofSpecificContractOk === true &&
      actionDossierSuiteChildIsCurrent(proof?.report)
    )
}

function completionAuditSuiteChildIsCurrent(report) {
  const closureReadyGateIds = Array.isArray(report?.latestLedger?.completionGuard?.closureReadyGateIds)
    ? report.latestLedger.completionGuard.closureReadyGateIds
    : []
  const expectedOpenGateIds = REQUIRED_OPEN_GATES.filter(gateId => !closureReadyGateIds.includes(gateId))
  return report?.schemaVersion === 'devhub-r9-completion-audit-v1' &&
    report?.proofKind === 'r9-completion-audit' &&
    report?.allPassed === true &&
    report?.latestLedger?.path === CURRENT_DOC_POINTER_SYNC_CHAIN.readinessRefresh &&
    report?.latestLedger?.expectedPath === CURRENT_DOC_POINTER_SYNC_CHAIN.readinessRefresh &&
    report?.latestLedger?.selectionStrategy === CURRENT_READINESS_REFRESH_SELECTION_STRATEGY &&
    report?.latestLedger?.readyToClaimR9Complete === (expectedOpenGateIds.length === 0) &&
    report?.latestLedger?.completionGuard?.openGateCount === expectedOpenGateIds.length &&
    sameStringMembers(report?.latestLedger?.completionGuard?.openGateIds, expectedOpenGateIds) &&
    Number.isInteger(report?.latestLedger?.completionGuard?.acceptedSubmissionCount) &&
    Number.isInteger(report?.latestLedger?.completionGuard?.schemaAcceptedSubmissionCount) &&
    Number.isInteger(report?.latestLedger?.completionGuard?.blockedSubmissionCount) &&
    Number.isInteger(report?.latestLedger?.completionGuard?.reviewRejectedSubmissionCount) &&
    Number.isInteger(report?.latestLedger?.completionGuard?.rejectedSubmissionCount) &&
    Number.isInteger(report?.latestLedger?.completionGuard?.missingOwnerActionCount) &&
    report?.latestLedger?.selfTest?.caseCount >= MIN_READINESS_SELF_TEST_CASE_COUNT &&
    report?.latestLedger?.selfTest?.failedCaseCount === 0 &&
    report?.latestActionDossier?.path === CURRENT_DOC_POINTER_SYNC_CHAIN.actionDossier &&
    report?.latestActionDossier?.expectedPath === CURRENT_DOC_POINTER_SYNC_CHAIN.actionDossier &&
    report?.latestActionDossier?.selectionStrategy === CURRENT_ACTION_DOSSIER_SELECTION_STRATEGY &&
    report?.latestActionDossier?.sourceLedger?.path === CURRENT_DOC_POINTER_SYNC_CHAIN.readinessRefresh &&
    report?.latestActionDossier?.sourceLedger?.openGateCount === expectedOpenGateIds.length &&
    report?.latestActionDossier?.selfTest?.caseCount >= MIN_ACTION_DOSSIER_SELF_TEST_CASE_COUNT &&
    report?.latestActionDossier?.selfTest?.failedCaseCount === 0 &&
    report?.assertions?.latestLedgerFound === true &&
    report?.assertions?.latestActionDossierFound === true &&
    report?.assertions?.latestLedgerSelectionStrategyBound === true &&
    report?.assertions?.latestActionDossierSelectionStrategyBound === true &&
    report?.assertions?.latestLedgerCanonicalPathBound === true &&
    report?.assertions?.latestActionDossierCanonicalPathBound === true &&
    report?.assertions?.latestActionDossierSourceLedgerCanonicalPathBound === true &&
    report?.assertions?.latestLedgerSelfTestPassed === true &&
    report?.assertions?.latestLedgerHasCoverageAwareOwnerEvidence === true &&
    report?.assertions?.latestLedgerHasSemanticOwnerEvidence === true &&
    report?.assertions?.latestLedgerHasTimestampOrderedOwnerEvidence === true &&
    report?.assertions?.latestLedgerHasCurrentRevisionOwnerEvidence === true &&
    report?.assertions?.latestLedgerHasPlannedOwnerEvidenceFileIdentities === true &&
    report?.assertions?.latestLedgerHasOperatorReadinessTemplateBindings === true &&
    report?.assertions?.latestLedgerHasOperatorReadinessSemanticRules === true &&
    report?.assertions?.latestLedgerHasOperatorReadinessForbiddenCommandQuarantine === true &&
    report?.assertions?.latestLedgerHasOperatorReadinessSafeSubmissionFileIdentities === true &&
    report?.assertions?.latestLedgerHasOperatorReadinessClosureReviewDecision === true &&
    report?.assertions?.latestLedgerHasOwnerEvidenceClosureContract === true &&
    report?.assertions?.latestLedgerHasDocPointerOperatorExecutionPackMirrors === true &&
    report?.assertions?.latestLedgerCompletionGuardMirrorsOwnerEvidenceSummary === true &&
    report?.assertions?.ledgerRejectsCompletion === true &&
    report?.assertions?.canonicalOpenGateSet === true &&
    report?.assertions?.everyOpenGateIsProductOpen === true &&
    report?.assertions?.everyClosedMachineGateHasEvidence === true &&
    report?.assertions?.actionDossierMatchesOpenGateSet === true &&
    report?.assertions?.actionDossierSourceStillIncomplete === true &&
    report?.assertions?.actionDossierSelfTestPassed === true &&
    report?.assertions?.actionDossierRequiresCompletionGuardOwnerEvidenceMirror === true &&
    report?.assertions?.actionDossierRequiresPlannedOwnerEvidenceFileIdentities === true &&
    report?.assertions?.actionDossierRequiresOperatorReadinessTemplateBindings === true &&
    report?.assertions?.actionDossierRequiresOperatorReadinessSemanticRules === true &&
    report?.assertions?.actionDossierRequiresOperatorReadinessForbiddenCommandQuarantine === true &&
    report?.assertions?.actionDossierRequiresOperatorReadinessSafeSubmissionFileIdentities === true &&
    report?.assertions?.actionDossierRequiresOperatorReadinessClosureReviewDecision === true &&
    report?.assertions?.actionDossierRequiresOwnerEvidenceClosureContract === true &&
    report?.assertions?.actionDossierRequiresDocPointerOperatorExecutionPackMirrors === true &&
    report?.assertions?.actionFlagsMatchRequiredExternalConditions === true &&
    report?.assertions?.sensitiveActionsCarryForbiddenCommands === true &&
    report?.assertions?.actionDossierRequiresActionForbiddenCommandIdentities === true &&
    report?.assertions?.actionDossierDefaultForbiddenCommandIdentitiesCurrent === true &&
    report?.assertions?.noActionClaimsCompletion === true &&
    report?.selfTest?.caseCount >= MIN_COMPLETION_AUDIT_SELF_TEST_CASE_COUNT &&
    report?.selfTest?.failedCaseCount === 0
}

function suiteCompletionAuditProofsAreCurrent(json) {
  const proofs = Array.isArray(json?.rounds)
    ? json.rounds.flatMap(round => Array.isArray(round.proofs) ? round.proofs : [])
      .filter(proof => proof?.id === 'r9-completion-audit')
    : []
  return proofs.length >= REQUIRED_NO_WINDOW_REPEAT_COUNT &&
    proofs.every(proof =>
      proof?.ok === true &&
      proof?.proofSpecificContractOk === true &&
      completionAuditSuiteChildIsCurrent(proof?.report)
    )
}

function ownerEvidenceSubmissionsCurrentIncomingCandidateFileName(fileName) {
  return fileName === CURRENT_OWNER_EVIDENCE_SUBMISSIONS_FILE_NAME ||
    (
      typeof fileName === 'string' &&
      fileName.includes('r9-owner-evidence-submissions') &&
      fileName.includes('current-incoming') &&
      fileName.endsWith('.json')
    )
}

function ownerEvidenceSubmissionsSuiteChildIsCurrent(report) {
  return ownerEvidenceCoverageIsCurrent(report)
}

function suiteOwnerEvidenceSubmissionsProofsAreCurrent(json) {
  const proofs = Array.isArray(json?.rounds)
    ? json.rounds.flatMap(round => Array.isArray(round.proofs) ? round.proofs : [])
      .filter(proof => proof?.id === 'r9-owner-evidence-submissions')
    : []
  return proofs.length >= REQUIRED_NO_WINDOW_REPEAT_COUNT &&
    proofs.every(proof =>
      proof?.ok === true &&
      proof?.proofSpecificContractOk === true &&
      ownerEvidenceSubmissionsSuiteChildIsCurrent(proof?.report)
    )
}

function ownerEvidenceOperatorReadinessSuiteChildIsCurrent(report) {
  return report?.schemaVersion === 'devhub-r9-owner-evidence-operator-readiness-v1' &&
    report?.proofKind === 'r9-owner-evidence-operator-readiness' &&
    report?.allPassed === true &&
    report?.summary?.openGateCount === 7 &&
    report?.summary?.ownerActionCount === 7 &&
    report?.summary?.requiredRawEvidenceKindCount === 8 &&
    report?.summary?.templateFileCount === 8 &&
    report?.summary?.executionPackRowCount === 7 &&
    report?.summary?.submissionPacketCount === OPERATOR_SUBMISSION_PACKET_COUNT &&
    report?.summary?.submissionPacketFileCount === OPERATOR_SUBMISSION_PACKET_FILE_COUNT &&
    report?.summary?.submissionPacketTemplateBindingCount === OPERATOR_SUBMISSION_PACKET_TEMPLATE_BINDING_COUNT &&
    report?.summary?.submissionPacketUniqueFileNameCount === OPERATOR_SUBMISSION_PACKET_FILE_COUNT * 2 &&
    report?.summary?.executionPackRowsWithSafeSubmissionFileIdentities === 7 &&
    report?.summary?.submissionPacketsWithSafeFileIdentities === 7 &&
    report?.summary?.executionPackRowsWithSubmissionPacketPlan === 7 &&
    report?.summary?.executionPackRowsWithForbiddenCommandQuarantine === 7 &&
    report?.summary?.submissionPacketsWithForbiddenCommandQuarantine === 7 &&
    report?.summary?.executionPackRowsWithNoWindowSafePreflight === 7 &&
    report?.summary?.submissionPacketsWithNoWindowSafePreflight === 7 &&
    report?.summary?.operatorPlanRowsWithCurrentSafePreflightCommandIdentities === 7 &&
    report?.summary?.executionPackRowsWithCurrentSafePreflightCommandIdentities === 7 &&
    report?.summary?.submissionPacketsWithCurrentSafePreflightCommandIdentities === 7 &&
    report?.summary?.executionPackRowsWithTemplateBoundSubmissionPackets === 7 &&
    report?.summary?.executionPackRowsWithActionDossierContext === 7 &&
    report?.summary?.submissionPacketsWithActionDossierContext === 7 &&
    report?.summary?.executionPackRowsWithClosureReviewDecisionBoundary === 7 &&
    report?.summary?.submissionPacketsWithClosureReviewDecisionBoundary === 7 &&
    report?.summary?.requiredRawEvidenceSemanticRuleCount === OPERATOR_REQUIRED_SEMANTIC_RULE_COUNT &&
    report?.summary?.executionPackRowsWithSemanticReviewRules === 7 &&
    report?.summary?.submissionPacketsWithSemanticReviewRules === 7 &&
    report?.assertions?.executionPackRequiresCurrentRevisionForEveryAction === true &&
    report?.assertions?.executionPackPreservesNonClosureBoundary === true &&
    report?.assertions?.executionPackIncludesRawEvidenceReviewContract === true &&
    report?.assertions?.executionPackIncludesRawEvidenceSemanticReviewRules === true &&
    report?.assertions?.executionPackIncludesSubmissionReviewChecklist === true &&
    report?.assertions?.executionPackIncludesSubmissionPacketPlan === true &&
    report?.assertions?.executionPackUsesSafeSubmissionFileIdentities === true &&
    report?.assertions?.executionPackQuarantinesDefaultForbiddenCommands === true &&
    report?.assertions?.executionPackSafePreflightCommandsNoWindowOnly === true &&
    report?.assertions?.actionDossierRequiresActionSafePreflightCommandIdentities === true &&
    report?.assertions?.operatorPlanSafePreflightCommandIdentitiesCurrent === true &&
    report?.assertions?.executionPackUsesCurrentSafePreflightCommandIdentities === true &&
    report?.assertions?.executionPackBindsSubmissionPacketsToTemplateFiles === true &&
    report?.assertions?.executionPackBindsActionDossierContext === true &&
    report?.assertions?.executionPackRequiresIndependentClosureReviewDecision === true &&
    report?.selfTest?.caseCount >= MIN_OPERATOR_READINESS_SELF_TEST_CASE_COUNT &&
    report?.selfTest?.failedCaseCount === 0
}

function suiteOwnerEvidenceOperatorReadinessProofsAreCurrent(json) {
  const proofs = Array.isArray(json?.rounds)
    ? json.rounds.flatMap(round => Array.isArray(round.proofs) ? round.proofs : [])
      .filter(proof => proof?.id === 'r9-owner-evidence-operator-readiness')
    : []
  return proofs.length >= REQUIRED_NO_WINDOW_REPEAT_COUNT &&
    proofs.every(proof =>
      proof?.ok === true &&
      proof?.proofSpecificContractOk === true &&
      ownerEvidenceOperatorReadinessSuiteChildIsCurrent(proof?.report)
    )
}

function suiteProofWrapperTimeoutsProofsAreCurrent(json) {
  const proofs = Array.isArray(json?.rounds)
    ? json.rounds.flatMap(round => Array.isArray(round.proofs) ? round.proofs : [])
      .filter(proof => proof?.id === 'proof-wrapper-timeouts')
    : []
  const contract = json?.suite?.proofWrapperTimeoutsChildContract
  return proofs.length === REQUIRED_NO_WINDOW_REPEAT_COUNT &&
    proofs.every(proof =>
      proof?.ok === true &&
      proof?.proofSpecificContractOk === true &&
      proofWrapperTimeoutReportIsCurrent(proof?.report, rootDir)
    ) &&
    json?.assertions?.proofWrapperTimeoutsChildCurrent === true &&
    contract?.expectedRoundCount === REQUIRED_NO_WINDOW_REPEAT_COUNT &&
    contract?.proofCount === REQUIRED_NO_WINDOW_REPEAT_COUNT &&
    contract?.passedProofCount === REQUIRED_NO_WINDOW_REPEAT_COUNT &&
    contract?.failedProofRunCount === 0 &&
    contract?.passed === true
}

function suiteVisibleTerminalConsentProofsAreCurrent(json) {
  const proofs = Array.isArray(json?.rounds)
    ? json.rounds.flatMap(round => Array.isArray(round.proofs) ? round.proofs : [])
      .filter(proof => proof?.id === 'visible-terminal-consent')
    : []
  const contract = json?.suite?.visibleTerminalConsentChildContract
  return proofs.length === REQUIRED_NO_WINDOW_REPEAT_COUNT &&
    proofs.every(proof =>
      proof?.ok === true &&
      proof?.proofSpecificContractOk === true &&
      visibleTerminalConsentIsCurrent(proof?.report)
    ) &&
    json?.assertions?.visibleTerminalConsentChildCurrent === true &&
    contract?.expectedRoundCount === REQUIRED_NO_WINDOW_REPEAT_COUNT &&
    contract?.proofCount === REQUIRED_NO_WINDOW_REPEAT_COUNT &&
    contract?.passedProofCount === REQUIRED_NO_WINDOW_REPEAT_COUNT &&
    contract?.failedProofRunCount === 0 &&
    contract?.passed === true
}

function suiteMeetsCurrentNoWindowContract(json) {
  return json?.schemaVersion === 'devhub-r9-no-window-proof-suite-v1' &&
    json?.allPassed === true &&
    json?.suite?.repeatCount >= REQUIRED_NO_WINDOW_REPEAT_COUNT &&
    json?.suite?.proofCountPerRound >= REQUIRED_NO_WINDOW_PROOF_COUNT_PER_ROUND &&
    json?.suite?.totalProofRuns >= REQUIRED_NO_WINDOW_TOTAL_PROOF_RUNS &&
    json?.suite?.failedProofRunCount === 0 &&
    suiteProofIdContractIsCurrent(json) &&
    suiteChildSelfTestCountContractIsCurrent(json) &&
    timedOutProofRunCount(json) === 0 &&
    suiteContainsRequiredProofs(json) &&
    suiteStartupNoFalseCompleteProofsAreCurrent(json) &&
    suiteCommandSafetyProofsAreCurrent(json) &&
    suiteActionDossierProofsAreCurrent(json) &&
    suiteCompletionAuditProofsAreCurrent(json) &&
    suiteOpenGateContractSyncProofsAreCurrent(json) &&
    suiteProofWrapperTimeoutsProofsAreCurrent(json) &&
    suiteVisibleTerminalConsentProofsAreCurrent(json) &&
    suiteOwnerEvidenceSubmissionsProofsAreCurrent(json) &&
    suiteOwnerEvidenceOperatorReadinessProofsAreCurrent(json) &&
    suiteTaskmgrParityProofsAreSourceObservable(json)
}

function docPointerSyncFinalFileNameIsCurrent(fileName) {
  return fileName === CURRENT_DOC_POINTER_SYNC_FINAL_FILE_NAME
}

function docPointerCheckedArtifactPassed(json, id, path) {
  return Array.isArray(json?.artifactValidation?.checked) &&
    json.artifactValidation.checked.some(row =>
      row?.id === id &&
      row?.path === path &&
      (row.passed === true || row.templateFileCount === 8)
    )
}

function docPointerArtifactDiskBindingCurrent(row) {
  return normalizeRelativePath(row?.diskArtifactBinding?.path) === normalizeRelativePath(row?.path) &&
    row?.diskArtifactBinding?.fileName === fileNameForRelativePath(row?.path) &&
    typeof row?.diskArtifactBinding?.sha256 === 'string' &&
    /^[a-f0-9]{64}$/u.test(row.diskArtifactBinding.sha256) &&
    Number.isInteger(row?.diskArtifactBinding?.sizeBytes) &&
    row.diskArtifactBinding.sizeBytes > 0 &&
    typeof row?.diskArtifactBinding?.mtime === 'string' &&
    !Number.isNaN(Date.parse(row.diskArtifactBinding.mtime))
}

function docPointerArtifactRowsExposeDiskBindings(json) {
  const checkedArtifacts = Array.isArray(json?.artifactValidation?.checked)
    ? json.artifactValidation.checked
    : []
  const jsonArtifactRows = checkedArtifacts.filter(row => row?.id !== 'template-pack-dir')
  return checkedArtifacts.length === CURRENT_DOC_POINTER_CHECKED_ARTIFACT_COUNT &&
    jsonArtifactRows.length === CURRENT_DOC_POINTER_CHECKED_ARTIFACT_COUNT - 1 &&
    jsonArtifactRows.every(docPointerArtifactDiskBindingCurrent)
}

function docPointerCheckedArtifactFieldTrue(json, id, path, fieldName) {
  return Array.isArray(json?.artifactValidation?.checked) &&
    json.artifactValidation.checked.some(row =>
      row?.id === id &&
      row?.path === path &&
      row?.passed === true &&
      row?.[fieldName] === true
    )
}

function docPointerUsesFinalReadinessRefreshBootstrap(json) {
  return Array.isArray(json?.artifactValidation?.checked) &&
    json.artifactValidation.checked.some(row =>
      row?.id === 'final-readiness' &&
      row?.finalReadinessRefreshBootstrap === true
    )
}

function finalReadinessRefreshBootstrapAllowed(context = {}) {
  const artifactRoot = context?.artifactRoot ?? artifactsDir
  const reportPath = context?.reportPath ?? null
  const canonicalReportPaths = [
    canonicalFinalReadinessReportPath(artifactRoot),
    canonicalReadinessRefreshReportPath(artifactRoot)
  ]
  return process.env.DEVHUB_R9_FINAL_READINESS_REFRESH_IN_PROGRESS === '1' &&
    reportPath !== null &&
    canonicalReportPaths.some(canonicalPath =>
      resolve(rootDir, reportPath) === resolve(canonicalPath)
    )
}

function docPointerSyncReferencesCurrentOperatorReadinessChain(json) {
  return json?.currentEvidence?.templatePackDir === CURRENT_DOC_POINTER_SYNC_CHAIN.templatePackDir &&
    json?.currentEvidence?.templatePackProof === CURRENT_DOC_POINTER_SYNC_CHAIN.templatePackProof &&
    json?.currentEvidence?.currentIncomingOwnerEvidence === CURRENT_DOC_POINTER_SYNC_CHAIN.currentIncomingOwnerEvidence &&
    json?.currentEvidence?.ownerEvidenceOperatorReadiness === CURRENT_DOC_POINTER_SYNC_CHAIN.ownerEvidenceOperatorReadiness &&
    json?.currentEvidence?.noWindowSuite === CURRENT_DOC_POINTER_SYNC_CHAIN.noWindowSuite &&
    json?.currentEvidence?.noWindowCommandSafety === CURRENT_DOC_POINTER_SYNC_CHAIN.noWindowCommandSafety &&
    json?.currentEvidence?.openGateContractSync === CURRENT_DOC_POINTER_SYNC_CHAIN.openGateContractSync &&
    json?.currentEvidence?.readinessRefresh === CURRENT_DOC_POINTER_SYNC_CHAIN.readinessRefresh &&
    json?.currentEvidence?.actionDossier === CURRENT_DOC_POINTER_SYNC_CHAIN.actionDossier &&
    json?.currentEvidence?.completionAudit === CURRENT_DOC_POINTER_SYNC_CHAIN.completionAudit &&
    json?.currentEvidence?.finalReadiness === CURRENT_DOC_POINTER_SYNC_CHAIN.finalReadiness &&
    json?.currentEvidence?.closedMachineGateCount === 12 &&
    json?.currentEvidence?.templateFileCount === 8 &&
    json?.currentEvidence?.noWindowProofCountPerRound === REQUIRED_NO_WINDOW_PROOF_COUNT_PER_ROUND &&
    json?.currentEvidence?.noWindowTotalProofRuns === REQUIRED_NO_WINDOW_TOTAL_PROOF_RUNS &&
    json?.currentEvidence?.selfTestCases?.ownerEvidence >= CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT &&
    json?.currentEvidence?.selfTestCases?.operatorReadiness >= MIN_OPERATOR_READINESS_SELF_TEST_CASE_COUNT &&
    json?.currentEvidence?.selfTestCases?.openGateContractSync >= CURRENT_OPEN_GATE_CONTRACT_SYNC_SELF_TEST_CASE_COUNT &&
    docPointerCheckedArtifactPassed(json, 'template-pack-dir', CURRENT_DOC_POINTER_SYNC_CHAIN.templatePackDir) &&
    docPointerCheckedArtifactPassed(json, 'template-pack-proof', CURRENT_DOC_POINTER_SYNC_CHAIN.templatePackProof) &&
    docPointerCheckedArtifactPassed(json, 'current-incoming-owner-evidence', CURRENT_DOC_POINTER_SYNC_CHAIN.currentIncomingOwnerEvidence) &&
    docPointerCheckedArtifactPassed(json, 'owner-evidence-operator-readiness', CURRENT_DOC_POINTER_SYNC_CHAIN.ownerEvidenceOperatorReadiness) &&
    docPointerCheckedArtifactPassed(json, 'open-gate-contract-sync', CURRENT_DOC_POINTER_SYNC_CHAIN.openGateContractSync) &&
    docPointerOpenGateContractSyncRowSummary(json).currentContractMirrored === true &&
    docPointerOpenGateContractSyncRowSummary(json).docPointerOwnerEvidenceOperatorReadinessRowCurrent === true &&
    docPointerOpenGateContractSyncRowSummary(json).docPointerNoWindowSuiteRowCurrent === true &&
    docPointerOwnerEvidenceOperatorReadinessRowSummary(json).templateBindingsCurrent === true &&
    docPointerOwnerEvidenceOperatorReadinessRowSummary(json).operatorExecutionPackRowsMirrored === true &&
    docPointerCheckedArtifactPassed(json, 'no-window-suite', CURRENT_DOC_POINTER_SYNC_CHAIN.noWindowSuite) &&
    docPointerCheckedArtifactPassed(json, 'no-window-command-safety', CURRENT_DOC_POINTER_SYNC_CHAIN.noWindowCommandSafety) &&
    docPointerCheckedArtifactFieldTrue(json, 'no-window-suite', CURRENT_DOC_POINTER_SYNC_CHAIN.noWindowSuite, 'proofIdsMatchCurrentContract') &&
    docPointerCheckedArtifactFieldTrue(json, 'no-window-suite', CURRENT_DOC_POINTER_SYNC_CHAIN.noWindowSuite, 'childProofSelfTestCountsCurrent') &&
    docPointerCheckedArtifactFieldTrue(json, 'no-window-suite', CURRENT_DOC_POINTER_SYNC_CHAIN.noWindowSuite, 'proofWrapperTimeoutsChildCurrent') &&
    docPointerCheckedArtifactFieldTrue(json, 'no-window-suite', CURRENT_DOC_POINTER_SYNC_CHAIN.noWindowSuite, 'commandSafetyChildCurrent') &&
    docPointerCheckedArtifactFieldTrue(json, 'no-window-suite', CURRENT_DOC_POINTER_SYNC_CHAIN.noWindowSuite, 'docPointerChildStaleReferenceCountsCurrent') &&
    docPointerCheckedArtifactFieldTrue(json, 'no-window-suite', CURRENT_DOC_POINTER_SYNC_CHAIN.noWindowSuite, 'docPointerChildCheckedDocumentIdsCurrent') &&
    docPointerCheckedArtifactFieldTrue(json, 'no-window-suite', CURRENT_DOC_POINTER_SYNC_CHAIN.noWindowSuite, 'docPointerChildCheckedArtifactIdsCurrent') &&
    docPointerCheckedArtifactFieldTrue(json, 'no-window-suite', CURRENT_DOC_POINTER_SYNC_CHAIN.noWindowSuite, 'actionDossierChildCurrent') &&
    docPointerCheckedArtifactFieldTrue(json, 'no-window-suite', CURRENT_DOC_POINTER_SYNC_CHAIN.noWindowSuite, 'completionAuditChildCurrent') &&
    docPointerCheckedArtifactFieldTrue(json, 'no-window-suite', CURRENT_DOC_POINTER_SYNC_CHAIN.noWindowSuite, 'openGateContractSyncChildCurrent') &&
    docPointerCheckedArtifactFieldTrue(json, 'no-window-suite', CURRENT_DOC_POINTER_SYNC_CHAIN.noWindowSuite, 'visibleTerminalConsentChildCurrent') &&
    docPointerCheckedArtifactFieldTrue(json, 'no-window-suite', CURRENT_DOC_POINTER_SYNC_CHAIN.noWindowSuite, 'ownerEvidenceSubmissionsChildCurrent') &&
    docPointerCheckedArtifactFieldTrue(json, 'no-window-suite', CURRENT_DOC_POINTER_SYNC_CHAIN.noWindowSuite, 'ownerEvidenceSubmissionsChildSelfTestCaseCountCurrent') &&
    docPointerCheckedArtifactFieldTrue(json, 'no-window-suite', CURRENT_DOC_POINTER_SYNC_CHAIN.noWindowSuite, 'operatorReadinessChildCurrent') &&
    docPointerCheckedArtifactFieldTrue(json, 'no-window-suite', CURRENT_DOC_POINTER_SYNC_CHAIN.noWindowSuite, 'operatorExecutionPackMirrorContractCurrent') &&
    docPointerCheckedArtifactPassed(json, 'readiness-refresh', CURRENT_DOC_POINTER_SYNC_CHAIN.readinessRefresh) &&
    docPointerCheckedArtifactPassed(json, 'action-dossier', CURRENT_DOC_POINTER_SYNC_CHAIN.actionDossier) &&
    docPointerCheckedArtifactPassed(json, 'completion-audit', CURRENT_DOC_POINTER_SYNC_CHAIN.completionAudit) &&
    docPointerFinalReadinessHygieneRowCurrent(json) &&
    (docPointerArtifactRowsExposeDiskBindings(json) || docPointerUsesFinalReadinessRefreshBootstrap(json))
}

function docPointerDocumentRowsExposeStaleReferenceCounts(json) {
  const checkedDocuments = Array.isArray(json?.documentValidation?.checked)
    ? json.documentValidation.checked
    : []
  return checkedDocuments.length === CURRENT_DOC_POINTER_CHECKED_DOCUMENT_COUNT &&
    checkedDocuments.every(row =>
      row?.staleCurrentReferenceCount === 0 &&
      row?.staleDocPointerCountReferenceCount === 0 &&
      row?.staleEvidenceChainCountReferenceCount === 0
    )
}

function docPointerSyncIsCurrent(json, context = {}) {
  const bootstrapAllowed = finalReadinessRefreshBootstrapAllowed(context)
  const closureState = closureStateFromCompletionGuard(json?.currentEvidence)
  return closureState !== null &&
    json?.schemaVersion === 'devhub-r9-doc-pointer-sync-proof-v1' &&
    json?.proofKind === 'r9-doc-pointer-sync' &&
    json?.allPassed === true &&
    (!docPointerUsesFinalReadinessRefreshBootstrap(json) || bootstrapAllowed) &&
    json?.assertions?.artifactsUseCurrentTemplatePackChain === true &&
    json?.assertions?.docsUseCurrentTemplatePackChain === true &&
    json?.assertions?.finalReadinessSelectsIncomingOwnerEvidence === true &&
    json?.assertions?.templatePackProofHasZeroAcceptedSubmissions === true &&
    json?.assertions?.currentIncomingOwnerEvidenceReadmeObservationKeysCurrent === true &&
    json?.assertions?.currentIncomingOwnerEvidencePortableBoundArtifactGuidanceCurrent === true &&
    json?.assertions?.currentIncomingOwnerEvidencePlannedFileIdentityGuidanceCurrent === true &&
    json?.assertions?.currentIncomingOwnerEvidenceSubmissionBindingGuidanceCurrent === true &&
    json?.assertions?.currentIncomingOwnerEvidenceClosureReviewDecisionGuidanceCurrent === true &&
    json?.assertions?.currentIncomingOwnerEvidenceCurrentRevisionGuidanceCurrent === true &&
    json?.assertions?.currentIncomingOwnerEvidenceReviewStatusGuidanceCurrent === true &&
    json?.assertions?.currentIncomingOwnerEvidenceEnvironmentGuidanceCurrent === true &&
    json?.assertions?.currentIncomingOwnerEvidenceTemplateScaffoldingGuidanceCurrent === true &&
    json?.assertions?.templatePackProofNotClassifiedAsEvidence === true &&
    json?.assertions?.promptCurrentStatusPointersCurrent === true &&
    json?.assertions?.noWindowSuiteProofIdsMatchCurrentContract === true &&
    json?.assertions?.noWindowSuiteChildProofSelfTestCountsCurrent === true &&
    json?.assertions?.noWindowSuiteOwnerEvidenceSubmissionsChildSelfTestCaseCountCurrent === true &&
    json?.assertions?.noWindowSuiteDocPointerChildStaleReferenceCountsCurrent === true &&
    json?.assertions?.noWindowSuiteDocPointerChildCheckedDocumentIdsCurrent === true &&
    json?.assertions?.noWindowSuiteOpenGateContractSyncChildOwnerReadinessSafePreflightRowsCurrent === true &&
    json?.assertions?.noWindowSuiteVisibleTerminalConsentChildCurrent === true &&
    json?.assertions?.noWindowSuiteProofWrapperTimeoutsChildCurrent === true &&
    json?.assertions?.noWindowSuiteOperatorExecutionPackMirrorContractCurrent === true &&
    completionSummaryMatchesClosureState(json?.currentEvidence, closureState) &&
    json?.currentEvidence?.readyToClaimR9Complete === closureState.readyToClaimR9Complete &&
    json?.checkedDocuments === CURRENT_DOC_POINTER_CHECKED_DOCUMENT_COUNT &&
    json?.checkedArtifacts === CURRENT_DOC_POINTER_CHECKED_ARTIFACT_COUNT &&
    Array.isArray(json?.documentValidation?.checked) &&
    json.documentValidation.checked.length === CURRENT_DOC_POINTER_CHECKED_DOCUMENT_COUNT &&
    Array.isArray(json?.artifactValidation?.checked) &&
    json.artifactValidation.checked.length === CURRENT_DOC_POINTER_CHECKED_ARTIFACT_COUNT &&
    json?.assertions?.checkedDocumentCountMatchesContract === true &&
    json?.assertions?.checkedArtifactCountMatchesContract === true &&
    docPointerCheckedDocumentIdsMatchContract(json) &&
    docPointerDocumentRowsExposeStaleReferenceCounts(json) &&
    docPointerSyncReferencesCurrentOperatorReadinessChain(json) &&
    (
      docPointerFinalReadinessRowSummary(json).operatorExecutionPackRowsMirrored === true ||
      (bootstrapAllowed && docPointerUsesFinalReadinessRefreshBootstrap(json))
    ) &&
    json?.selfTest?.caseCount >= CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT &&
    json?.selfTest?.failedCaseCount === 0
}

function openGateContractSyncIsCurrent(json) {
  const closureState = closureStateFromCompletionGuard(json?.currentContract)
  return closureState !== null &&
    json?.schemaVersion === 'devhub-r9-open-gate-contract-sync-proof-v1' &&
    json?.proofKind === 'r9-open-gate-contract-sync' &&
    json?.allPassed === true &&
    completionSummaryMatchesClosureState(json?.currentContract, closureState) &&
    json?.currentContract?.ownerActionCount === 7 &&
    json?.currentContract?.rawEvidenceKindCount === 8 &&
    json?.currentContract?.closedMachineGateCount === CURRENT_CLOSED_MACHINE_GATE_COUNT &&
    json?.currentContract?.noWindowProofCountPerRound === REQUIRED_NO_WINDOW_PROOF_COUNT_PER_ROUND &&
    json?.currentContract?.noWindowTotalProofRuns === REQUIRED_NO_WINDOW_TOTAL_PROOF_RUNS &&
    json?.currentContract?.docPointerSelfTestCaseCount >= CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT &&
    json?.currentContract?.docPointerCheckedDocumentCount === CURRENT_DOC_POINTER_CHECKED_DOCUMENT_COUNT &&
    sameStringMembers(json?.currentContract?.docPointerCheckedDocumentIds, CURRENT_DOC_POINTER_CHECKED_DOCUMENT_IDS) &&
    json?.currentContract?.docPointerCheckedArtifactCount === CURRENT_DOC_POINTER_CHECKED_ARTIFACT_COUNT &&
    sameStringMembers(json?.currentContract?.docPointerCheckedArtifactIds, CURRENT_DOC_POINTER_CHECKED_ARTIFACT_IDS) &&
    json?.currentContract?.docPointerPromptCurrentStatusPointersCurrent === true &&
    sameStringMembers(
      json?.currentContract?.docPointerPromptCurrentStatusPointerDocumentIds,
      CURRENT_PROMPT_STATUS_POINTER_DOCUMENT_IDS
    ) &&
    json?.currentContract?.docPointerPromptCurrentStatusPointerDocumentCount ===
      CURRENT_PROMPT_STATUS_POINTER_DOCUMENT_IDS.length &&
    json?.assertions?.sourceContractTokensPresent === true &&
    json?.assertions?.ownerEvidenceCoverageMatchesCanonicalContract === true &&
    json?.assertions?.actionDossierMatchesCanonicalContract === true &&
    json?.assertions?.readinessOpenGateSetMatchesCanonicalContract === true &&
    json?.assertions?.completionAuditMatchesCanonicalContract === true &&
    json?.assertions?.noWindowCommandSafetyKnowsContractSync === true &&
    json?.assertions?.noWindowCommandSafetyKnowsOperatorReadiness === true &&
    json?.assertions?.noWindowSuiteSourceIncludesContractSync === true &&
    json?.assertions?.noWindowSuiteSourceIncludesOperatorReadiness === true &&
    json?.assertions?.docPointerSyncMatchesCanonicalContract === true &&
    json?.assertions?.docPointerSyncPromptCurrentStatusPointersCurrent === true &&
    json?.assertions?.ownerEvidenceClosureReviewContractCurrent === true &&
    json?.assertions?.completionStillRejected === true &&
    json?.assertions?.ownerEvidenceDoesNotCloseProductGates === true &&
    json?.selfTest?.caseCount >= CURRENT_OPEN_GATE_CONTRACT_SYNC_SELF_TEST_CASE_COUNT &&
    json?.selfTest?.failedCaseCount === 0
}

function templateFileBindingIsCurrent(binding, expectedPath, artifactRoot = artifactsDir) {
  const normalizedExpectedPath = normalizeRelativePath(expectedPath)
  const normalizedBindingPath = normalizeRelativePath(binding?.path)
  const diskBinding = templateDiskBindingForPath(normalizedExpectedPath, artifactRoot)
  const matches = diskBinding !== null &&
    normalizedBindingPath === normalizedExpectedPath &&
    binding?.fileName === fileNameForRelativePath(normalizedExpectedPath) &&
    typeof binding?.sha256 === 'string' &&
    /^[a-f0-9]{64}$/.test(binding.sha256) &&
    Number.isInteger(binding?.sizeBytes) &&
    binding.sizeBytes > 0 &&
    typeof binding?.mtime === 'string' &&
    !Number.isNaN(Date.parse(binding.mtime)) &&
    (binding?.schemaVersion === 'devhub-r9-owner-evidence-submission-template-v1' ||
      binding?.schemaVersion === 'devhub-r9-owner-raw-evidence-template-v1') &&
    binding?.templateOnly === true &&
    binding?.doNotSubmitAsEvidence === true &&
    binding.sha256 === diskBinding.sha256 &&
    binding.sizeBytes === diskBinding.sizeBytes &&
    binding.mtime === diskBinding.mtime &&
    binding.schemaVersion === diskBinding.schemaVersion &&
    diskBinding.templateOnly === true &&
    diskBinding.doNotSubmitAsEvidence === true
  return matches
}

function templateFileBindingsAreCurrent(bindings, expectedPaths, artifactRoot = artifactsDir) {
  return Array.isArray(bindings) &&
    bindings.length === expectedPaths.length &&
    expectedPaths.every(expectedPath =>
      bindings.some(binding => templateFileBindingIsCurrent(binding, expectedPath, artifactRoot))
    )
}

function actionDossierContextFromOperatorPlanRow(row) {
  return {
    requiredCondition: typeof row?.actionDossier?.requiredCondition === 'string' ? row.actionDossier.requiredCondition : null,
    currentBoundary: typeof row?.actionDossier?.currentBoundary === 'string' ? row.actionDossier.currentBoundary : null
  }
}

function actionDossierContextIsCurrent(context, expectedContext) {
  return typeof expectedContext?.requiredCondition === 'string' &&
    expectedContext.requiredCondition.trim().length > 0 &&
    typeof expectedContext?.currentBoundary === 'string' &&
    expectedContext.currentBoundary.trim().length > 0 &&
    context?.requiredCondition === expectedContext.requiredCondition &&
    context?.currentBoundary === expectedContext.currentBoundary
}

function operatorClosureReviewDecisionRequirement(row = null) {
  return {
    decisionArtifactRequired: true,
    schemaVersion: OPERATOR_CLOSURE_REVIEW_DECISION_SCHEMA_VERSION,
    requiredDecision: 'approved-for-product-gate-closure',
    decisionArtifactDirectory: OWNER_EVIDENCE_INCOMING_DIR,
    plannedDecisionFileName: typeof row?.ownerActionId === 'string'
      ? plannedClosureReviewDecisionFileName(row.ownerActionId)
      : null,
    wrapperCanCloseGate: false,
    rawEvidenceCanCloseGate: false,
    requiredAfter: [...OPERATOR_CLOSURE_REVIEW_REQUIRED_AFTER],
    requiredBindings: [...OPERATOR_CLOSURE_REVIEW_REQUIRED_BINDINGS],
    sourceArtifacts: {
      ownerEvidenceReport: CURRENT_DOC_POINTER_SYNC_CHAIN.currentIncomingOwnerEvidence,
      readinessLedger: CURRENT_DOC_POINTER_SYNC_CHAIN.finalReadiness
    },
    gateId: row?.gateId ?? null,
    ownerActionId: row?.ownerActionId ?? null,
    requiredRawEvidenceKinds: Array.isArray(row?.requiredRawEvidenceKinds)
      ? [...row.requiredRawEvidenceKinds]
      : [],
    statement: 'Owner evidence intake completeness is not product gate closure; closure requires an independent, reviewer-authored, source-bound decision artifact.'
  }
}

function operatorClosureReviewDecisionRequirementIsCurrent(requirement, row = null) {
  const expected = operatorClosureReviewDecisionRequirement(row)
  return requirement?.decisionArtifactRequired === true &&
    requirement?.schemaVersion === OPERATOR_CLOSURE_REVIEW_DECISION_SCHEMA_VERSION &&
    requirement?.requiredDecision === expected.requiredDecision &&
    requirement?.wrapperCanCloseGate === false &&
    requirement?.rawEvidenceCanCloseGate === false &&
    sameStringMembers(requirement?.requiredAfter, OPERATOR_CLOSURE_REVIEW_REQUIRED_AFTER) &&
    sameStringMembers(requirement?.requiredBindings, OPERATOR_CLOSURE_REVIEW_REQUIRED_BINDINGS) &&
    requirement?.sourceArtifacts?.ownerEvidenceReport === CURRENT_DOC_POINTER_SYNC_CHAIN.currentIncomingOwnerEvidence &&
    requirement?.sourceArtifacts?.readinessLedger === CURRENT_DOC_POINTER_SYNC_CHAIN.finalReadiness &&
    requirement?.gateId === expected.gateId &&
    requirement?.ownerActionId === expected.ownerActionId &&
    operatorClosureReviewDecisionRequirementHasSafeFileIdentity(requirement, row) &&
    sameStringMembers(requirement?.requiredRawEvidenceKinds, expected.requiredRawEvidenceKinds) &&
    typeof requirement?.statement === 'string' &&
    /\bindependent\b/u.test(requirement.statement) &&
    /decision artifact/u.test(requirement.statement)
}

function operatorClosureBoundaryFor(row = null) {
  return {
    acceptedSubmissionCount: 0,
    readyToClaimR9Complete: false,
    productGateClosed: false,
    closureReviewDecision: operatorClosureReviewDecisionRequirement(row)
  }
}

function operatorExecutionPackIsCurrent(json, artifactRoot = artifactsDir) {
  const pack = json?.executionPack
  const operatorPlan = Array.isArray(json?.operatorPlan) ? json.operatorPlan : []
  const planByOwnerAction = new Map(operatorPlan.map(row => [row.ownerActionId, row]))
  const rows = Array.isArray(pack?.rows) ? pack.rows : []
  const packets = Array.isArray(pack?.submissionPackets) ? pack.submissionPackets : []
  const commandPolicyIsCurrent = policy => JSON.stringify(policy) === JSON.stringify(OPERATOR_FORBIDDEN_COMMAND_POLICY)
  const commandPlanQuarantinesForbiddenCommands = commands => {
    const defaultForbiddenCommands = commands?.defaultForbiddenCommands
    if (!Array.isArray(defaultForbiddenCommands)) return false
    const forbiddenSet = new Set(defaultForbiddenCommands)
    return defaultForbiddenCommands.every(command => typeof command === 'string' && command.trim().length > 0) &&
      commandPolicyIsCurrent(commands?.forbiddenCommandPolicy) &&
      !forbiddenSet.has(commands?.safePreflightCommand) &&
      !forbiddenSet.has(commands?.submissionVerifierCommand)
  }
  const safePreflightCommandMatchesOwnerAction = (ownerActionId, command) =>
    command === CURRENT_OPERATOR_SAFE_PREFLIGHT_COMMANDS_BY_ACTION[ownerActionId]
  const commandPlanMatches = (ownerActionId, commands, expectedCommands) =>
    commands?.safePreflightCommand === expectedCommands?.safePreflightCommand &&
    safePreflightCommandMatchesOwnerAction(ownerActionId, commands?.safePreflightCommand) &&
    commands?.nextEvidenceCommand === expectedCommands?.nextEvidenceCommand &&
    commands?.submissionVerifierCommand === OWNER_EVIDENCE_SUBMISSION_VERIFIER_COMMAND &&
    sameStringMembers(commands?.defaultForbiddenCommands, expectedCommands?.defaultForbiddenCommands ?? []) &&
    commandPolicyIsCurrent(commands?.forbiddenCommandPolicy) &&
    commandPlanQuarantinesForbiddenCommands(commands)
  const packetIsCurrent = (packet, row) => {
    const expected = OWNER_EVIDENCE_ACTION_COVERAGE_REQUIREMENTS[row?.ownerActionId]
    const evidenceFiles = Array.isArray(packet?.evidenceFiles) ? packet.evidenceFiles : []
    return packet?.packetKind === OPERATOR_SUBMISSION_PACKET_KIND &&
      packet?.packetId === row?.ownerActionId &&
      packet?.scaffoldOnly === true &&
      packet?.destinationDirectory === OWNER_EVIDENCE_INCOMING_DIR &&
      packet?.gateId === row?.gateId &&
      packet?.ownerActionId === row?.ownerActionId &&
      sameStringMembers(packet?.requiredRawEvidenceKinds, row?.requiredRawEvidenceKinds ?? []) &&
      actionDossierContextIsCurrent(packet?.actionDossierContext, row?.actionDossierContext) &&
      environmentRequirementsMatch(packet?.environmentRequirements, row?.environmentRequirements ?? {}) &&
      commandPlanMatches(row?.ownerActionId, packet?.commands, row?.commands ?? {}) &&
      sameStringMembers(packet?.reviewChecklistIds, OPERATOR_REVIEW_CHECKLIST_IDS) &&
      packet?.currentRevision?.branch === pack?.currentRevision?.branch &&
      packet?.currentRevision?.commit === pack?.currentRevision?.commit &&
      packet?.closureBoundary?.acceptedSubmissionCount === 0 &&
      packet?.closureBoundary?.readyToClaimR9Complete === false &&
      packet?.closureBoundary?.productGateClosed === false &&
      operatorClosureReviewDecisionRequirementIsCurrent(packet?.closureBoundary?.closureReviewDecision, row) &&
      evidenceFiles.length === (row?.requiredRawEvidenceKinds?.length ?? 0) &&
      evidenceFiles.every(file => {
        const observationKeys = expected?.requiredObservationKeysByKind?.[file?.rawEvidenceKind] ?? []
        const semanticRules = REQUIRED_RAW_SEMANTIC_RULES_BY_KIND[file?.rawEvidenceKind] ?? []
        return row?.requiredRawEvidenceKinds?.includes(file?.rawEvidenceKind) &&
          plannedSubmissionFileNameIsSafe(file?.rawEvidenceFileName) &&
          file.rawEvidenceFileName.includes(row.ownerActionId) &&
          file.rawEvidenceFileName.includes(file.rawEvidenceKind) &&
          file.rawEvidenceFileName.endsWith('.raw-evidence.json') &&
          plannedSubmissionFileNameIsSafe(file?.submissionWrapperFileName) &&
          file.rawEvidenceFileName !== file.submissionWrapperFileName &&
          file.submissionWrapperFileName.includes(row.ownerActionId) &&
          file.submissionWrapperFileName.includes(file.rawEvidenceKind) &&
          file.submissionWrapperFileName.endsWith('.submission.json') &&
          sameStringMembers(file?.templatePaths, row?.requiredTemplateFiles?.[file.rawEvidenceKind] ?? []) &&
          templateFileBindingsAreCurrent(file?.templateFileBindings, row?.requiredTemplateFiles?.[file.rawEvidenceKind] ?? [], artifactRoot) &&
          file?.rawEvidenceSchemaVersion === 'devhub-r9-owner-raw-evidence-v1' &&
          file?.submissionSchemaVersion === 'devhub-r9-owner-evidence-submission-v1' &&
          sameStringMembers(file?.requiredObservationKeys, observationKeys) &&
          sameStringMembers(file?.requiredSemanticRules, semanticRules) &&
          semanticRulesCarryPortableBoundArtifactPath(file?.requiredSemanticRules) &&
          sameStringMembers(file?.requiredWrapperBindings, [
            'rawEvidenceSha256',
            'rawEvidenceSizeBytes',
            'rawEvidenceMtime',
            'rawEvidencePath'
          ]) &&
          sameStringMembers(file?.requiredTimestampOrder, REQUIRED_OPERATOR_PACKET_TIMESTAMP_ORDER)
      })
  }
  const topLevelFileNames = packets.flatMap(submissionPacketFileNames)
  const closureReviewDecisionFileNames = packets
    .map(packet => packet?.closureBoundary?.closureReviewDecision?.plannedDecisionFileName)
    .filter(Boolean)
  return pack?.submissionDirectory === OWNER_EVIDENCE_INCOMING_DIR &&
    pack?.submissionVerifierCommand === OWNER_EVIDENCE_SUBMISSION_VERIFIER_COMMAND &&
    Array.isArray(pack?.reviewChecklist) &&
    pack.reviewChecklist.length === OPERATOR_REVIEW_CHECKLIST_ITEM_COUNT &&
    pack?.currentRevision?.available === true &&
    typeof pack?.currentRevision?.branch === 'string' &&
    pack.currentRevision.branch.length > 0 &&
    FULL_GIT_COMMIT_RE.test(pack?.currentRevision?.commit ?? '') &&
    pack?.closureBoundary?.readyToClaimR9Complete === false &&
    pack?.closureBoundary?.productGateClosed === false &&
    operatorClosureReviewDecisionRequirementIsCurrent(pack?.closureBoundary?.closureReviewDecision, null) &&
    rows.length === REQUIRED_OWNER_ACTION_IDS.length &&
    packets.length === OPERATOR_SUBMISSION_PACKET_COUNT &&
    sameStringMembers(rows.map(row => row?.ownerActionId), REQUIRED_OWNER_ACTION_IDS) &&
    packets.reduce((sum, packet) => sum + (Array.isArray(packet?.evidenceFiles) ? packet.evidenceFiles.length : 0), 0) ===
      OPERATOR_SUBMISSION_PACKET_FILE_COUNT &&
    topLevelFileNames.length === OPERATOR_SUBMISSION_PACKET_FILE_COUNT * 2 &&
    topLevelFileNames.every(plannedSubmissionFileNameIsSafe) &&
    new Set(topLevelFileNames).size === topLevelFileNames.length &&
    closureReviewDecisionFileNames.length === REQUIRED_OWNER_ACTION_IDS.length &&
    closureReviewDecisionFileNames.every(plannedSubmissionFileNameIsSafe) &&
    new Set(closureReviewDecisionFileNames).size === REQUIRED_OWNER_ACTION_IDS.length &&
    rows.every(row =>
      row?.productGateClosed === false &&
      row?.status === planByOwnerAction.get(row?.ownerActionId)?.status &&
      Array.isArray(row?.reviewChecklist) &&
      row.reviewChecklist.length === OPERATOR_REVIEW_CHECKLIST_ITEM_COUNT &&
      commandPlanMatches(row?.ownerActionId, row?.commands, {
        safePreflightCommand: planByOwnerAction.get(row?.ownerActionId)?.actionDossier?.safePreflightCommand,
        nextEvidenceCommand: planByOwnerAction.get(row?.ownerActionId)?.actionDossier?.nextEvidenceCommand,
        defaultForbiddenCommands: planByOwnerAction.get(row?.ownerActionId)?.actionDossier?.defaultForbiddenCommands ?? []
      }) &&
      row?.currentRevision?.branch === pack.currentRevision.branch &&
      row?.currentRevision?.commit === pack.currentRevision.commit &&
      row?.requiredSchemas?.submission === 'devhub-r9-owner-evidence-submission-v1' &&
      row?.requiredSchemas?.rawEvidence === 'devhub-r9-owner-raw-evidence-v1' &&
      row?.requiredRawEvidenceKinds.every(kind =>
        sameStringMembers(row?.requiredSemanticRulesByKind?.[kind], REQUIRED_RAW_SEMANTIC_RULES_BY_KIND[kind] ?? []) &&
        semanticRulesCarryPortableBoundArtifactPath(row?.requiredSemanticRulesByKind?.[kind])
      ) &&
      actionDossierContextIsCurrent(
        row?.actionDossierContext,
        actionDossierContextFromOperatorPlanRow(planByOwnerAction.get(row?.ownerActionId))
      ) &&
      row?.closureBoundary?.readyToClaimR9Complete === false &&
      row?.closureBoundary?.productGateClosed === false &&
      operatorClosureReviewDecisionRequirementIsCurrent(row?.closureBoundary?.closureReviewDecision, row) &&
      operatorClosureReviewDecisionRequirementIsCurrent(row?.submissionPacket?.closureBoundary?.closureReviewDecision, row) &&
      operatorClosureReviewDecisionRequirementHasSafeFileIdentity(row?.closureBoundary?.closureReviewDecision, row) &&
      operatorClosureReviewDecisionRequirementHasSafeFileIdentity(row?.submissionPacket?.closureBoundary?.closureReviewDecision, row) &&
      packetIsCurrent(row?.submissionPacket, row)
    ) &&
    packets.every(packet => {
      const row = rows.find(candidate => candidate?.ownerActionId === packet?.ownerActionId)
      return row && packetIsCurrent(packet, row)
    })
}

function ownerEvidenceOperatorReadinessHasIndependentClosureReviewDecision(
  json,
  artifactRoot = artifactsDir,
  { allowBootstrapLegacy = false } = {}
) {
  return json?.assertions?.executionPackRequiresIndependentClosureReviewDecision === true &&
    json?.assertions?.executionPackUsesSafeClosureReviewDecisionFileIdentities === true &&
    json?.summary?.executionPackRowsWithClosureReviewDecisionBoundary === 7 &&
    json?.summary?.submissionPacketsWithClosureReviewDecisionBoundary === 7 &&
    json?.summary?.closureReviewDecisionFileCount === 7 &&
    json?.summary?.closureReviewDecisionUniqueFileNameCount === 7 &&
    json?.summary?.executionPackRowsWithSafeClosureReviewDecisionFileIdentity === 7 &&
    json?.summary?.submissionPacketsWithSafeClosureReviewDecisionFileIdentity === 7 &&
    (allowBootstrapLegacy || operatorExecutionPackIsCurrent(json, artifactRoot))
}

function ownerEvidenceOperatorReadinessBootstrapCompatible(json, artifactRoot = artifactsDir) {
  return json?.schemaVersion === 'devhub-r9-owner-evidence-operator-readiness-v1' &&
    json?.proofKind === 'r9-owner-evidence-operator-readiness' &&
    json?.allPassed === true &&
    json?.summary?.openGateCount === 7 &&
    json?.summary?.ownerActionCount === 7 &&
    json?.summary?.requiredRawEvidenceKindCount === 8 &&
    json?.summary?.templateFileCount === 8 &&
    json?.summary?.executionPackRowCount === 7 &&
    json?.summary?.submissionPacketCount === OPERATOR_SUBMISSION_PACKET_COUNT &&
    json?.summary?.submissionPacketFileCount === OPERATOR_SUBMISSION_PACKET_FILE_COUNT &&
    json?.summary?.submissionPacketTemplateBindingCount === OPERATOR_SUBMISSION_PACKET_TEMPLATE_BINDING_COUNT &&
    json?.summary?.submissionPacketUniqueFileNameCount === OPERATOR_SUBMISSION_PACKET_FILE_COUNT * 2 &&
    json?.summary?.executionPackRowsWithSafeSubmissionFileIdentities === 7 &&
    json?.summary?.submissionPacketsWithSafeFileIdentities === 7 &&
    json?.summary?.executionPackRowsWithSubmissionPacketPlan === 7 &&
    json?.summary?.executionPackRowsWithForbiddenCommandQuarantine === 7 &&
    json?.summary?.submissionPacketsWithForbiddenCommandQuarantine === 7 &&
    json?.summary?.executionPackRowsWithNoWindowSafePreflight === 7 &&
    json?.summary?.submissionPacketsWithNoWindowSafePreflight === 7 &&
    json?.summary?.executionPackRowsWithCurrentDefaultForbiddenCommandIdentities === 7 &&
    json?.summary?.submissionPacketsWithCurrentDefaultForbiddenCommandIdentities === 7 &&
    json?.summary?.executionPackRowsWithTemplateBoundSubmissionPackets === 7 &&
    json?.summary?.executionPackRowsWithActionDossierContext === 7 &&
    json?.summary?.submissionPacketsWithActionDossierContext === 7 &&
    json?.summary?.acceptedSubmissionCount === 0 &&
    json?.summary?.actionsReadyForSubmission === 7 &&
    json?.summary?.actionsWithAcceptedEvidence === 0 &&
    json?.assertions?.actionDossierCurrentAndPassed === true &&
    json?.assertions?.ownerEvidenceCurrentAndPassed === true &&
    json?.assertions?.finalReadinessStillRejectsCompletion === true &&
    json?.assertions?.templatePackProofIsScaffoldingOnly === true &&
    json?.assertions?.templatePackCoversEveryRequiredKind === true &&
    json?.assertions?.actionDossierRequiresActionForbiddenCommandIdentities === true &&
    json?.assertions?.operatorPlanCoversEveryOpenGate === true &&
    json?.assertions?.operatorPlanHasSafePreflightForEveryAction === true &&
    json?.assertions?.operatorPlanDefaultForbiddenCommandIdentitiesCurrent === true &&
    json?.assertions?.operatorPlanKeepsGateClosureFalse === true &&
    json?.assertions?.environmentRequirementsMatchCanonicalContract === true &&
    json?.assertions?.allMissingKindsHaveTemplatePaths === true &&
    json?.assertions?.executionPackCoversEveryOwnerAction === true &&
    json?.assertions?.executionPackPreservesNonClosureBoundary === true &&
    json?.assertions?.executionPackUsesSafeSubmissionFileIdentities === true &&
    json?.assertions?.executionPackQuarantinesDefaultForbiddenCommands === true &&
    json?.assertions?.executionPackSafePreflightCommandsNoWindowOnly === true &&
    ownerEvidenceOperatorReadinessHasIndependentClosureReviewDecision(
      json,
      artifactRoot,
      { allowBootstrapLegacy: true }
    ) &&
    json?.assertions?.currentIncomingEvidenceIsNotTemplatePackProof === true &&
    json?.selfTest?.caseCount >= BOOTSTRAP_OPERATOR_READINESS_MIN_SELF_TEST_CASE_COUNT &&
    json?.selfTest?.failedCaseCount === 0
}

function ownerEvidenceOperatorReadinessIsCurrent(json, context = {}) {
  const artifactRoot = context?.artifactRoot ?? artifactsDir
  const bootstrapAllowed = finalReadinessRefreshBootstrapAllowed(context)
  if (bootstrapAllowed && ownerEvidenceOperatorReadinessBootstrapCompatible(json, artifactRoot)) {
    return true
  }
  return json?.schemaVersion === 'devhub-r9-owner-evidence-operator-readiness-v1' &&
    json?.proofKind === 'r9-owner-evidence-operator-readiness' &&
    json?.allPassed === true &&
    (json?.finalReadinessRefreshBootstrap !== true || bootstrapAllowed) &&
    json?.summary?.openGateCount === 7 &&
    json?.summary?.ownerActionCount === 7 &&
    json?.summary?.requiredRawEvidenceKindCount === 8 &&
    json?.summary?.templateFileCount === 8 &&
    json?.summary?.executionPackRowCount === 7 &&
    json?.summary?.submissionPacketCount === OPERATOR_SUBMISSION_PACKET_COUNT &&
    json?.summary?.submissionPacketFileCount === OPERATOR_SUBMISSION_PACKET_FILE_COUNT &&
    json?.summary?.submissionPacketTemplateBindingCount === OPERATOR_SUBMISSION_PACKET_TEMPLATE_BINDING_COUNT &&
    json?.summary?.submissionPacketUniqueFileNameCount === OPERATOR_SUBMISSION_PACKET_FILE_COUNT * 2 &&
    json?.summary?.executionPackRowsWithSafeSubmissionFileIdentities === 7 &&
    json?.summary?.submissionPacketsWithSafeFileIdentities === 7 &&
    json?.summary?.executionPackRowsWithSubmissionPacketPlan === 7 &&
    json?.summary?.executionPackRowsWithForbiddenCommandQuarantine === 7 &&
    json?.summary?.submissionPacketsWithForbiddenCommandQuarantine === 7 &&
    json?.summary?.executionPackRowsWithNoWindowSafePreflight === 7 &&
    json?.summary?.submissionPacketsWithNoWindowSafePreflight === 7 &&
    json?.summary?.operatorPlanRowsWithCurrentSafePreflightCommandIdentities === 7 &&
    json?.summary?.executionPackRowsWithCurrentSafePreflightCommandIdentities === 7 &&
    json?.summary?.submissionPacketsWithCurrentSafePreflightCommandIdentities === 7 &&
    json?.summary?.operatorPlanRowsWithCurrentDefaultForbiddenCommandIdentities === 7 &&
    json?.summary?.executionPackRowsWithCurrentDefaultForbiddenCommandIdentities === 7 &&
    json?.summary?.submissionPacketsWithCurrentDefaultForbiddenCommandIdentities === 7 &&
    json?.summary?.executionPackRowsWithTemplateBoundSubmissionPackets === 7 &&
    json?.summary?.executionPackRowsWithActionDossierContext === 7 &&
    json?.summary?.submissionPacketsWithActionDossierContext === 7 &&
    json?.summary?.executionPackRowsWithClosureReviewDecisionBoundary === 7 &&
    json?.summary?.submissionPacketsWithClosureReviewDecisionBoundary === 7 &&
    json?.summary?.closureReviewDecisionFileCount === 7 &&
    json?.summary?.closureReviewDecisionUniqueFileNameCount === 7 &&
    json?.summary?.executionPackRowsWithSafeClosureReviewDecisionFileIdentity === 7 &&
    json?.summary?.submissionPacketsWithSafeClosureReviewDecisionFileIdentity === 7 &&
    json?.summary?.requiredRawEvidenceSemanticRuleCount === OPERATOR_REQUIRED_SEMANTIC_RULE_COUNT &&
    json?.summary?.executionPackRowsWithSemanticReviewRules === 7 &&
    json?.summary?.submissionPacketsWithSemanticReviewRules === 7 &&
    json?.summary?.executionPackRowsWithPortableBoundArtifactPathRules === 7 &&
    json?.summary?.submissionPacketsWithPortableBoundArtifactPathRules === 7 &&
    json?.assertions?.actionDossierCurrentAndPassed === true &&
    json?.assertions?.ownerEvidenceCurrentAndPassed === true &&
    json?.assertions?.finalReadinessStillRejectsCompletion === true &&
    json?.assertions?.templatePackProofIsScaffoldingOnly === true &&
    json?.assertions?.templatePackCoversEveryRequiredKind === true &&
    json?.assertions?.actionDossierRequiresActionSafePreflightCommandIdentities === true &&
    json?.assertions?.actionDossierRequiresActionForbiddenCommandIdentities === true &&
    json?.assertions?.operatorPlanCoversEveryOpenGate === true &&
    json?.assertions?.operatorPlanHasSafePreflightForEveryAction === true &&
    json?.assertions?.operatorPlanSafePreflightCommandIdentitiesCurrent === true &&
    json?.assertions?.operatorPlanDefaultForbiddenCommandIdentitiesCurrent === true &&
    json?.assertions?.operatorPlanKeepsGateClosureFalse === true &&
    json?.assertions?.environmentRequirementsMatchCanonicalContract === true &&
    json?.assertions?.allMissingKindsHaveTemplatePaths === true &&
    json?.assertions?.executionPackCoversEveryOwnerAction === true &&
    json?.assertions?.executionPackHasSubmissionVerifierForEveryAction === true &&
    json?.assertions?.executionPackRequiresCurrentRevisionForEveryAction === true &&
    json?.assertions?.executionPackPreservesNonClosureBoundary === true &&
    json?.assertions?.executionPackIncludesRawEvidenceReviewContract === true &&
    json?.assertions?.executionPackIncludesRawEvidenceSemanticReviewRules === true &&
    json?.assertions?.executionPackIncludesPortableBoundArtifactPathRules === true &&
    json?.assertions?.executionPackIncludesSubmissionReviewChecklist === true &&
    json?.assertions?.executionPackIncludesSubmissionPacketPlan === true &&
    json?.assertions?.executionPackUsesSafeSubmissionFileIdentities === true &&
    json?.assertions?.executionPackQuarantinesDefaultForbiddenCommands === true &&
    json?.assertions?.executionPackSafePreflightCommandsNoWindowOnly === true &&
    json?.assertions?.executionPackUsesCurrentSafePreflightCommandIdentities === true &&
    json?.assertions?.executionPackBindsSubmissionPacketsToTemplateFiles === true &&
    json?.assertions?.executionPackBindsActionDossierContext === true &&
    json?.assertions?.executionPackRequiresIndependentClosureReviewDecision === true &&
    json?.assertions?.executionPackUsesSafeClosureReviewDecisionFileIdentities === true &&
    operatorExecutionPackIsCurrent(json, artifactRoot) &&
    operatorReadinessExecutionPackSummaryIsCurrent(operatorReadinessExecutionPackSummary(json)) &&
    json?.selfTest?.caseCount >= MIN_OPERATOR_READINESS_SELF_TEST_CASE_COUNT &&
    json?.selfTest?.failedCaseCount === 0
}

function isStrictZeroEgressReadiness(json) {
  const ready = json?.environmentReadyForCapture === true
  const blocked = ready ? false : true
  return json?.schemaVersion === 'devhub-zero-egress-readiness-proof-v1' &&
    json?.proofKind === 'zero-egress-readiness-proof' &&
    json?.allPassed === true &&
    typeof json?.environmentReadyForCapture === 'boolean' &&
    json?.captureGatePassed === null &&
    (ready ? json?.child?.status === 0 : json?.child?.status === 2) &&
    json?.child?.report?.schemaVersion === 'devhub-zero-egress-preflight-v1' &&
    json?.child?.report?.proofKind === 'zero-egress-capture-preflight' &&
    json?.child?.report?.allPassed === ready &&
    json?.child?.report?.passed === ready &&
    json?.child?.report?.blocked === blocked &&
    json?.child?.report?.ready === ready &&
    typeof json?.child?.report?.administrator?.isAdministrator === 'boolean'
}

function isStrictZeroEgressPreflight(json) {
  const ready = json?.ready === true
  const blocked = ready ? false : true
  return json?.schemaVersion === 'devhub-zero-egress-preflight-v1' &&
    json?.proofKind === 'zero-egress-capture-preflight' &&
    json?.allPassed === ready &&
    json?.passed === ready &&
    json?.blocked === blocked &&
    json?.preflight?.ready === ready &&
    typeof json?.preflight?.administrator?.isAdministrator === 'boolean'
}

function isStrictBlockedZeroEgressCapture(json) {
  return json?.schemaVersion === 'devhub-zero-egress-capture-v1' &&
    json?.proofKind === 'zero-egress-capture' &&
    json?.allPassed === false &&
    json?.passed === false &&
    json?.appScopedPassed === false &&
    json?.blocked === true &&
    json?.preflight?.ready === false &&
    json?.preflight?.administrator?.isAdministrator === false
}

function samePositiveIntegerMembers(left, right) {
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

function zeroEgressWfpCountsCurrent(summary) {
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

function zeroEgressWfpTraceIsCurrent(trace) {
  const processIds = Array.isArray(trace?.processIds) ? trace.processIds : []
  const intervals = Array.isArray(trace?.attributionIntervals) ? trace.attributionIntervals : []
  const traceStart = wfpUtcTimeKey(trace?.startedAt)
  const traceEnd = wfpUtcTimeKey(trace?.endedAt)
  return trace?.schemaVersion === 'devhub-temporal-lineage-filtered-wfp-connections-v2' &&
    trace?.provider === ZERO_EGRESS_WFP_PROVIDER &&
    samePositiveIntegerMembers(trace?.eventIds, ZERO_EGRESS_WFP_EVENT_IDS) &&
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
    zeroEgressWfpCountsCurrent(trace) &&
    trace.unclassifiedDirectionEventCount === 0 &&
    trace.collectorPassed === true
}

function zeroEgressWfpControlsAreCurrent(positiveControl, negativeControl) {
  return positiveControl?.passed === true &&
    positiveControl?.authoritativeProcessAttribution === true &&
    positiveControl?.attributionMethod === 'event-data-process-id-and-time-window' &&
    positiveControl?.tcpIpDiagnosticPassed === true &&
    Number.isInteger(positiveControl?.filteredProcessId) &&
    positiveControl.filteredProcessId === positiveControl?.trafficProcessId &&
    positiveControl?.expectedMinimumNonLoopbackOutboundEventCount === 1 &&
    zeroEgressWfpTraceIsCurrent(positiveControl?.wfpTrace) &&
    samePositiveIntegerMembers(positiveControl.wfpTrace.processIds, [positiveControl.filteredProcessId]) &&
    positiveControl.wfpTrace.nonLoopbackOutboundEventCount >= 1 &&
    negativeControl?.passed === true &&
    negativeControl?.authoritativeProcessAttribution === true &&
    negativeControl?.attributionMethod === 'event-data-process-id-and-time-window' &&
    negativeControl?.tcpIpDiagnosticPassed === true &&
    Number.isInteger(negativeControl?.filteredProcessId) &&
    Number.isInteger(negativeControl?.trafficProcessId) &&
    negativeControl.filteredProcessId !== negativeControl.trafficProcessId &&
    negativeControl?.expectedNonLoopbackOutboundEventCount === 0 &&
    zeroEgressWfpTraceIsCurrent(negativeControl?.wfpTrace) &&
    samePositiveIntegerMembers(negativeControl.wfpTrace.processIds, [negativeControl.filteredProcessId]) &&
    negativeControl.wfpTrace.nonLoopbackOutboundEventCount === 0 &&
    zeroEgressWfpTraceIsCurrent(negativeControl?.trafficWfpTrace) &&
    samePositiveIntegerMembers(negativeControl.trafficWfpTrace.processIds, [negativeControl.trafficProcessId]) &&
    negativeControl.trafficWfpTrace.nonLoopbackOutboundEventCount >= 1
}

function zeroEgressWfpAuditPolicyIsCurrent(policy) {
  const snapshotCurrent = (snapshot, expectedSetting) =>
    snapshot?.setting === expectedSetting &&
    typeof snapshot?.artifactPath === 'string' &&
    snapshot.artifactPath.trim().length > 0 &&
    Number.isInteger(snapshot?.artifactSizeBytes) &&
    snapshot.artifactSizeBytes > 0 &&
    typeof snapshot?.artifactSha256 === 'string' &&
    /^[a-f0-9]{64}$/u.test(snapshot.artifactSha256)
  return policy?.schemaVersion === 'devhub-wfp-audit-policy-lifecycle-v1' &&
    policy?.subcategoryGuid === ZERO_EGRESS_WFP_AUDIT_SUBCATEGORY_GUID &&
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
    snapshotCurrent(policy?.originalSnapshot, policy.originalSetting) &&
    snapshotCurrent(policy?.enabledSnapshot, policy.enabledSetting) &&
    snapshotCurrent(policy?.beforeRestoreSnapshot, policy.beforeRestoreSnapshot?.setting) &&
    [policy.originalSetting, policy.enabledSetting].includes(policy.beforeRestoreSnapshot.setting) &&
    snapshotCurrent(policy?.restoredSnapshot, policy.originalSetting)
}

function isStrictPassingZeroEgressCapture(json, { candidate } = {}) {
  if ([NATIVE_G5_SCHEMA, NATIVE_G5_DEFERRED_SCHEMA].includes(json?.schemaVersion)) return verifyNativeG5CaptureArtifact(json, candidate?.filePath ?? json.artifacts?.reportPath)
  const lineageProcessIds = Array.isArray(json?.processEtw?.processTree?.lineageProcessIds)
    ? json.processEtw.processTree.lineageProcessIds
    : []
  const attributedProcessIds = Array.isArray(json?.processEtw?.targetTrace?.postExportAttribution?.processIds)
    ? json.processEtw.targetTrace.postExportAttribution.processIds
    : []
  const attributionIntervals = Array.isArray(json?.processEtw?.targetTrace?.postExportAttribution?.intervals)
    ? json.processEtw.targetTrace.postExportAttribution.intervals
    : []
  const processTreeIntervals = Array.isArray(json?.processEtw?.processTree?.temporalAttributionIntervals)
    ? json.processEtw.processTree.temporalAttributionIntervals
    : []
  const sameLineage = lineageProcessIds.length > 0 &&
    lineageProcessIds.length === attributedProcessIds.length &&
    new Set(lineageProcessIds).size === lineageProcessIds.length &&
    lineageProcessIds.every(pid =>
      Number.isInteger(pid) &&
      pid > 0 &&
      attributedProcessIds.includes(pid)
    )
  const temporalIntervalsValid = attributionIntervals.length > 0 &&
    attributedProcessIds.every(processId => attributionIntervals.some(interval => interval?.processId === processId)) &&
    attributionIntervals.every(interval =>
      Number.isInteger(interval?.processId) &&
      attributedProcessIds.includes(interval.processId) &&
      typeof interval?.startAt === 'string' &&
      typeof interval?.endAt === 'string' &&
      !Number.isNaN(Date.parse(interval.startAt)) &&
      !Number.isNaN(Date.parse(interval.endAt)) &&
      Date.parse(interval.endAt) > Date.parse(interval.startAt) &&
      typeof interval?.source === 'string' &&
      interval.source.trim().length > 0
    ) &&
    JSON.stringify(processTreeIntervals) === JSON.stringify(attributionIntervals)
  const positiveControl = json?.processEtw?.positiveControl
  const negativeControl = json?.processEtw?.negativeControl
  const targetWfpTrace = json?.processWfp?.targetTrace
  const processWfpCurrent = json?.processWfp?.schemaVersion === 'devhub-zero-egress-process-wfp-audit-v2' &&
    json?.processWfp?.completeTrafficCoverage === true &&
    json?.processWfp?.passed === true &&
    json?.processWfp?.provider === ZERO_EGRESS_WFP_PROVIDER &&
    samePositiveIntegerMembers(json?.processWfp?.eventIds, ZERO_EGRESS_WFP_EVENT_IDS) &&
    json?.processWfp?.attributionMethod === 'event-data-process-id-and-time-window' &&
    json?.processWfp?.authoritativeProcessAttribution === true &&
    JSON.stringify(json?.processWfp?.positiveControl) === JSON.stringify(positiveControl) &&
    JSON.stringify(json?.processWfp?.negativeControl) === JSON.stringify(negativeControl) &&
    zeroEgressWfpTraceIsCurrent(targetWfpTrace) &&
    targetWfpTrace?.completeTrafficCoverage === true &&
    targetWfpTrace?.passed === true &&
    targetWfpTrace?.nonLoopbackOutboundEventCount === 0 &&
    targetWfpTrace?.unclassifiedOutboundEventCount === 0 &&
    targetWfpTrace?.measurementDurationSeconds >= 60 &&
    samePositiveIntegerMembers(targetWfpTrace?.processIds, lineageProcessIds) &&
    JSON.stringify(targetWfpTrace?.attributionIntervals) === JSON.stringify(attributionIntervals) &&
    json?.processWfp?.processTree?.schemaVersion === 'devhub-zero-egress-process-lineage-v2' &&
    json?.processWfp?.processTree?.passed === true &&
    samePositiveIntegerMembers(json?.processWfp?.processTree?.lineageProcessIds, lineageProcessIds) &&
    zeroEgressWfpControlsAreCurrent(positiveControl, negativeControl)
  return json?.schemaVersion === 'devhub-zero-egress-capture-v1' &&
    json?.proofKind === 'zero-egress-capture' &&
    json?.allPassed === true &&
    json?.passed === true &&
    json?.appScopedPassed === true &&
    json?.blocked === false &&
    json?.command === 'pnpm dev' &&
    json?.preflight?.windows === true &&
    json?.preflight?.pktmonAvailable === true &&
    json?.preflight?.netshAvailable === true &&
    json?.preflight?.logmanAvailable === true &&
    json?.preflight?.tracerptAvailable === true &&
    json?.preflight?.auditpolAvailable === true &&
    json?.preflight?.ready === true &&
    json?.preflight?.administrator?.isAdministrator === true &&
    json?.durationSeconds >= 60 &&
    json?.target?.spawnError === null &&
    json?.target?.aliveAtEnd === true &&
    json?.processNetwork?.nonLoopbackEndpointCount === 0 &&
    json?.processEtw?.schemaVersion === 'devhub-zero-egress-process-etw-v4' &&
    json?.processEtw?.passed === true &&
    json?.processEtw?.diagnosticOnly === true &&
    json?.processEtw?.authoritativeProcessAttribution === false &&
    typeof json?.processEtw?.attributionLimitation === 'string' &&
    json.processEtw.attributionLimitation.trim().length > 0 &&
    positiveControl?.passed === true &&
    negativeControl?.passed === true &&
    json?.processEtw?.targetTrace?.schemaVersion === 'devhub-temporal-lineage-filtered-tcpip-etw-trace-v3' &&
    typeof json?.processEtw?.targetTrace?.sessionName === 'string' &&
    json.processEtw.targetTrace.sessionName.startsWith('DevHubR9ZeroEgress-') &&
    json?.processEtw?.targetTrace?.namedSessionIsolation === true &&
    json?.processEtw?.targetTrace?.statusProbe === 'logman query -ets' &&
    json?.processEtw?.targetTrace?.passed === true &&
    json?.processEtw?.targetTrace?.collectorPassed === true &&
    json?.processEtw?.targetTrace?.diagnosticOnly === true &&
    json?.processEtw?.targetTrace?.authoritativeProcessAttribution === false &&
    typeof json?.processEtw?.targetTrace?.attributionLimitation === 'string' &&
    json.processEtw.targetTrace.attributionLimitation.trim().length > 0 &&
    json?.processEtw?.targetTrace?.measurementDurationSeconds >= 60 &&
    json?.processEtw?.targetTrace?.providerFilter?.processIdFilterEnabled === false &&
    Array.isArray(json?.processEtw?.targetTrace?.providerFilter?.processIds) &&
    json.processEtw.targetTrace.providerFilter.processIds.length === 0 &&
    json?.processEtw?.targetTrace?.postExportAttribution?.method === 'event-header-process-id-and-time-window' &&
    json?.processEtw?.targetTrace?.postExportAttribution?.temporalIntervalsRequired === true &&
    temporalIntervalsValid &&
    Number.isInteger(json?.processEtw?.targetTrace?.pidMatchedEventCount) &&
    Number.isInteger(json?.processEtw?.targetTrace?.temporalExcludedEventCount) &&
    json.processEtw.targetTrace.pidMatchedEventCount ===
      json.processEtw.targetTrace.eventCount + json.processEtw.targetTrace.temporalExcludedEventCount &&
    json?.processEtw?.targetTrace?.eventStreamReader === 'System.Diagnostics.Eventing.Reader.EventLogReader' &&
    json?.processEtw?.targetTrace?.etlBelowSafeSizeLimit === true &&
    sameLineage &&
    json?.processEtw?.processTree?.schemaVersion === 'devhub-zero-egress-process-lineage-v2' &&
    json?.processEtw?.processTree?.passed === true &&
    json?.processEtw?.processTree?.stable === true &&
    json?.processEtw?.processTree?.sampleRowsValid === true &&
    json?.processEtw?.processTree?.sampledProcessIdsCoveredByLineage === true &&
    json?.processEtw?.processTree?.rootIdentityStable === true &&
    typeof json?.processEtw?.processTree?.nonLineagePidReuseDetected === 'boolean' &&
    Number.isInteger(json?.processEtw?.processTree?.nonLineagePidReuseCount) &&
    json.processEtw.processTree.nonLineagePidReuseCount >= 0 &&
    Array.isArray(json?.processEtw?.processTree?.nonLineagePidReuseEvents) &&
    json.processEtw.processTree.nonLineagePidReuseEvents.length ===
      json.processEtw.processTree.nonLineagePidReuseCount &&
    json?.processEtw?.processTree?.crossLineagePidReuseSafelyBounded === true &&
    json?.processEtw?.processTree?.temporalAttributionRequired === true &&
    json?.processEtw?.processTree?.temporalAttributionIntervalsValid === true &&
    json?.processEtw?.processTree?.temporalAttributionIntervalCount === attributionIntervals.length &&
    json?.processEtw?.processTree?.sampledIdentityCoverageValid === true &&
    processWfpCurrent &&
    zeroEgressWfpAuditPolicyIsCurrent(json?.wfpAuditPolicy)
}

function requestContinuePolicyIsCurrent(json) {
  const cases = Array.isArray(json?.cases) ? json.cases : []
  return json?.schemaVersion === 'devhub-request-continue-policy-proof-v1' &&
    (json?.proofKind === 'machine-policy-proof' || json?.proofKind === 'request-continue-policy') &&
    json?.allPassed === true &&
    cases.length >= 14 &&
    cases.every(item => item?.passed === true)
}

function visibleTerminalConsentIsCurrent(json) {
  const skippedFiles = json?.vitest?.skippedFiles ?? json?.skippedFiles
  const skippedTests = json?.vitest?.skippedTests ?? json?.skippedTests
  const passedTests = json?.vitest?.passedTests ?? json?.passedTests
  const failedFiles = json?.vitest?.failedFiles ?? json?.failedFiles
  const failedTests = json?.vitest?.failedTests ?? json?.failedTests
  return json?.schemaVersion === 'devhub-visible-terminal-consent-proof-v1' &&
    json?.proofKind === 'no-visible-terminal-consent-gate-proof' &&
    json?.allPassed === true &&
    json?.consentEnv?.name === CURRENT_VISIBLE_TERMINAL_CONSENT_ENV &&
    json?.consentEnv?.present === false &&
    sameStringMembers(json?.featureBenchEnvs, CURRENT_VISIBLE_TERMINAL_FEATURE_BENCH_ENVS) &&
    sameStringMembers(json?.benchFiles, CURRENT_VISIBLE_TERMINAL_BENCH_FILES) &&
    json?.vitest?.status === 0 &&
    json?.vitest?.signal == null &&
    skippedFiles === CURRENT_VISIBLE_TERMINAL_BENCH_FILES.length &&
    skippedTests === CURRENT_VISIBLE_TERMINAL_SKIPPED_TEST_COUNT &&
    passedTests === 0 &&
    failedFiles === 0 &&
    failedTests === 0 &&
    json?.vitest?.timedOut === false &&
    json?.vitest?.timeoutMs === CURRENT_VISIBLE_TERMINAL_PROOF_TIMEOUT_MS &&
    json?.assertions?.commonConsentUnset === true &&
    json?.assertions?.featureBenchEnvsSet === true &&
    json?.assertions?.vitestExitZero === true &&
    json?.assertions?.allBenchFilesSkipped === true &&
    json?.assertions?.allBenchTestsSkipped === true &&
    json?.assertions?.noBenchTestsPassed === true &&
    json?.assertions?.noFailures === true &&
    json?.assertions?.liveCliCommandResolutionPortable === true &&
    json?.assertions?.proofDidNotTimeOut === true
}

function claudeCompletionReadinessIsCurrent(json) {
  return json?.schemaVersion === 'devhub-claude-completion-readiness-v1' &&
    json?.proofKind === 'claude-completion-readiness' &&
    json?.allPassed === true &&
    json?.completionReady === false &&
    json?.blocked === true &&
    json?.endpointProbe?.reachable === true &&
    Number.isInteger(json?.endpointProbe?.status) &&
    json?.directSmoke?.ok === false &&
    json?.directSmoke?.timedOut === true &&
    json?.directSmoke?.tokenObserved === false
}

function realCliReadinessIsCurrent(json) {
  const tools = Array.isArray(json?.tools) ? json.tools : []
  return json?.schemaVersion === 'devhub-r9-real-cli-readiness-v1' &&
    json?.proofKind === 'r9-real-cli-readiness' &&
    json?.allPassed === true &&
    json?.allInstalled === true &&
    json?.allVersionReady === true &&
    json?.readyForLiveVersionMatrix === true &&
    json?.readyForAuthBackedLiveMatrix === false &&
    sameStringMembers(tools.map(tool => tool?.id), ['claude', 'gemini', 'codex', 'antigravity']) &&
    tools.every(tool =>
      tool?.installed === true &&
      tool?.versionReady === true &&
      Array.isArray(tool?.blockers) &&
      tool.blockers.includes('auth-backed-live-output-not-proven') &&
      tool.blockers.includes('120s-visible-terminal-readtail-not-run')
    )
}

function keyFieldsForArtifact(artifact) {
  const json = artifact.json
  if (!json) return null

  if (artifact.id === 'r9-no-window-proof-suite-10x') {
    return {
      repeatCount: json.suite?.repeatCount ?? null,
      proofCountPerRound: json.suite?.proofCountPerRound ?? null,
      totalProofRuns: json.suite?.totalProofRuns ?? null,
      failedProofRunCount: json.suite?.failedProofRunCount ?? null,
      timedOutProofRunCount: timedOutProofRunCount(json),
      proofIdsMatchCurrentContract: json.assertions?.proofIdsMatchCurrentContract ?? null,
      proofIdContract: {
        passed: json.suite?.proofIdContract?.passed ?? null,
        failedRoundCount: json.suite?.proofIdContract?.failedRoundCount ?? null,
        requiredProofCount: json.suite?.proofIdContract?.requiredProofCount ?? null,
        checkedRoundCount: json.suite?.proofIdContract?.checkedRoundCount ?? null
      },
      proofIds: proofIdsForSuite(json),
      requiredProofIds: REQUIRED_NO_WINDOW_PROOF_IDS,
      proofWrapperTimeoutsChildCurrent: suiteProofWrapperTimeoutsProofsAreCurrent(json),
      proofWrapperTimeoutsChildContract: json.suite?.proofWrapperTimeoutsChildContract ?? null,
      currentContractSatisfied: suiteMeetsCurrentNoWindowContract(json)
    }
  }

  if (artifact.id === 'proof-wrapper-timeouts') {
    return {
      checkedCallNames: json.checkedCallNames ?? null,
      checkedFileCount: json.checkedFileCount ?? null,
      checkedFiles: json.checkedFiles ?? null,
      checkedCallCount: json.checkedCallCount ?? null,
      callsWithTimeoutCount: Array.isArray(json.calls)
        ? json.calls.filter(call => call?.hasTimeout === true).length
        : null,
      violationCount: json.violationCount ?? null,
      assertions: json.assertions ?? null
    }
  }

  if (artifact.id === 'r9-no-window-command-safety') {
    return {
      checkedFileCount: json.checkedFileCount ?? null,
      violationCount: json.violationCount ?? null,
      selfTestCaseCount: json.selfTest?.caseCount ?? null,
      selfTestFailedCaseCount: json.selfTest?.failedCaseCount ?? null,
      noWindowSuiteProofCount: json.suite?.actualProofScripts?.length ?? null
    }
  }

  if (artifact.id === 'zero-egress-readiness') {
    return {
      environmentReadyForCapture: json.environmentReadyForCapture ?? null,
      captureGatePassed: json.captureGatePassed ?? null,
      childStatus: json.child?.status ?? null,
      childBlocked: json.child?.report?.blocked ?? null,
      childAdministrator: json.child?.report?.administrator ?? null
    }
  }

  if (artifact.id === 'zero-egress-preflight') {
    return {
      ready: json.ready ?? null,
      blocked: json.blocked ?? null,
      administrator: json.preflight?.administrator ?? null,
      pktmonAvailable: json.preflight?.pktmonAvailable ?? null
    }
  }

  if (artifact.id === 'zero-egress-capture-blocked') {
    return {
      passed: json.passed ?? null,
      appScopedPassed: json.appScopedPassed ?? null,
      blocked: json.blocked ?? null,
      durationSeconds: json.durationSeconds ?? null,
      command: json.command ?? null,
      administrator: json.preflight?.administrator ?? null
    }
  }

  if (artifact.id === 'zero-egress-passing-capture') {
    return {
      found: artifact.found,
      passed: json.passed ?? null,
      appScopedPassed: json.appScopedPassed ?? null,
      blocked: json.blocked ?? null,
      durationSeconds: json.durationSeconds ?? null,
      command: json.command ?? null,
      administrator: json.preflight?.administrator ?? null,
      nonLoopbackEndpointCount: json.processNetwork?.nonLoopbackEndpointCount ?? null,
      packetCount: json.packetCount ?? null,
      processEtwPassed: json.processEtw?.passed ?? null,
      processWfpPassed: json.processWfp?.passed ?? null,
      positiveControlPassed: json.processEtw?.positiveControl?.passed ?? null,
      negativeControlPassed: json.processEtw?.negativeControl?.passed ?? null,
      targetTraceNonLoopbackEventCount: json.processEtw?.targetTrace?.nonLoopbackEventCount ?? null,
      targetWfpNonLoopbackOutboundEventCount: json.processWfp?.targetTrace?.nonLoopbackOutboundEventCount ?? null,
      auditPolicyRestored: json.wfpAuditPolicy?.restoreVerified === true && json.wfpAuditPolicy?.pendingMarkerRemoved === true,
      processTreeStable: json.processEtw?.processTree?.stable ?? null
    }
  }

  if (artifact.id === 'claude-completion-readiness') {
    return {
      completionReady: json.completionReady ?? null,
      blocked: json.blocked ?? null,
      endpointReachable: json.endpointProbe?.reachable ?? null,
      endpointStatus: json.endpointProbe?.status ?? null,
      directSmokeOk: json.directSmoke?.ok ?? null,
      directSmokeTimedOut: json.directSmoke?.timedOut ?? null,
      directSmokeTokenObserved: json.directSmoke?.tokenObserved ?? null
    }
  }

  if (artifact.id === 'r9-real-cli-readiness') {
    return {
      allInstalled: json.allInstalled ?? null,
      allVersionReady: json.allVersionReady ?? null,
      readyForLiveVersionMatrix: json.readyForLiveVersionMatrix ?? null,
      readyForAuthBackedLiveMatrix: json.readyForAuthBackedLiveMatrix ?? null,
      tools: Array.isArray(json.tools)
        ? json.tools.map(tool => ({
            id: tool.id,
            installed: tool.installed,
            versionReady: tool.versionReady,
            credentialHintPresent: tool.credentialHintPresent,
            blockers: tool.blockers
          }))
        : null
    }
  }

  if (artifact.id === 'startup-no-false-complete') {
    const caseNames = startupNoFalseCompleteCaseNames(json)
    return {
      proofKind: json.proofKind ?? null,
      caseCount: json.summary?.caseCount ?? null,
      failedCaseCount: json.summary?.failedCaseCount ?? null,
      failedCases: json.summary?.failedCases ?? null,
      requiredCasesPresent: CURRENT_STARTUP_NO_FALSE_COMPLETE_REQUIRED_CASES.every(caseName => caseNames.includes(caseName))
    }
  }

  if (artifact.id === 'visible-terminal-consent') {
    return {
      consentEnv: json.consentEnv ?? null,
      featureBenchEnvs: json.featureBenchEnvs ?? null,
      benchFiles: json.benchFiles ?? null,
      vitestStatus: json.vitest?.status ?? null,
      vitestSignal: json.vitest?.signal ?? null,
      skippedFiles: json.vitest?.skippedFiles ?? json.skippedFiles ?? null,
      skippedTests: json.vitest?.skippedTests ?? json.skippedTests ?? null,
      passedTests: json.vitest?.passedTests ?? json.passedTests ?? null,
      failedFiles: json.vitest?.failedFiles ?? json.failedFiles ?? null,
      failedTests: json.vitest?.failedTests ?? json.failedTests ?? null,
      timedOut: json.vitest?.timedOut ?? null,
      timeoutMs: json.vitest?.timeoutMs ?? null,
      assertions: json.assertions ?? null
    }
  }

  if (artifact.id === 'taskmgr-parity') {
    return {
      summary: json.summary ?? null,
      assertions: json.assertions ?? null
    }
  }

  if (artifact.id === 'r9-open-gate-action-dossier') {
    return {
      sourceLedger: json.sourceLedger?.path ?? null,
      sourceLedgerSelfTest: json.sourceLedger?.selfTest ?? null,
      actionSummary: json.actionSummary ?? null,
      selfTestCaseCount: json.selfTest?.caseCount ?? null,
      selfTestFailedCaseCount: json.selfTest?.failedCaseCount ?? null,
      assertions: json.assertions ?? null
    }
  }

  if (artifact.id === 'r9-completion-audit') {
    return {
      latestLedger: json.latestLedger?.path ?? null,
      openGateCount: json.latestLedger?.completionGuard?.openGateCount ?? null,
      latestLedgerSelfTest: json.latestLedger?.selfTest ?? null,
      selfTestCaseCount: json.selfTest?.caseCount ?? null,
      selfTestFailedCaseCount: json.selfTest?.failedCaseCount ?? null,
      assertions: json.assertions ?? null
    }
  }

  if (artifact.id === 'r9-owner-evidence-submissions') {
    return {
      submissionSummary: json.submissionSummary ?? null,
      coverageRowCount: Array.isArray(json.coverageMatrix) ? json.coverageMatrix.length : null,
      coverageStatuses: Array.isArray(json.coverageMatrix)
        ? json.coverageMatrix.map(row => ({
            ownerActionId: row.ownerActionId,
            gateId: row.gateId,
            status: row.status,
            productGateClosed: row.productGateClosed,
            acceptedRawEvidenceKinds: row.acceptedRawEvidenceKinds,
            missingRawEvidenceKinds: row.missingRawEvidenceKinds
          }))
        : null,
      missingRequiredEvidenceOwnerActionIds: json.submissionSummary?.missingRequiredEvidenceOwnerActionIds ?? null,
      allRequiredKindsSubmittedOwnerActionIds: json.submissionSummary?.allRequiredKindsSubmittedOwnerActionIds ?? null,
      closureReviewDecisionContract: json.closureReviewDecisionContract
        ? {
            schemaVersion: json.closureReviewDecisionContract.schemaVersion,
            decisionFileCount: json.closureReviewDecisionContract.decisionFileCount,
            approvedDecisionCount: json.closureReviewDecisionContract.approvedDecisionCount,
            integrityFailedDecisionCount: json.closureReviewDecisionContract.integrityFailedDecisionCount,
            closureReadyOwnerActionCount: json.closureReviewDecisionContract.closureReadyOwnerActionCount,
            closureReadyOwnerActionIds: json.closureReviewDecisionContract.closureReadyOwnerActionIds,
            closureReadyGateIds: json.closureReviewDecisionContract.closureReadyGateIds,
            passed: json.closureReviewDecisionContract.passed
          }
        : null,
      auditManifest: json.auditManifest
        ? {
            schemaVersion: json.auditManifest.schemaVersion,
            scannedFileCount: json.auditManifest.scannedFileCount,
            entryCount: json.auditManifest.entryCount,
            summary: json.auditManifest.summary
          }
        : null,
      selfTestCaseCount: json.selfTest?.caseCount ?? null,
      selfTestFailedCaseCount: json.selfTest?.failedCaseCount ?? null,
      templateErrorCount: json.submissionSummary?.templateErrorCount ?? null,
      skippedTemplateFileCount: json.submissionSummary?.skippedTemplateFileCount ?? null,
      assertions: json.assertions ?? null
    }
  }

  if (artifact.id === 'r9-owner-evidence-operator-readiness') {
    return {
      summary: json.summary ?? null,
      executionPackRows: operatorReadinessExecutionPackSummary(json),
      executionPackRowCount: Array.isArray(json.executionPack?.rows) ? json.executionPack.rows.length : null,
      submissionDirectory: json.executionPack?.submissionDirectory ?? null,
      submissionVerifierCommand: json.executionPack?.submissionVerifierCommand ?? null,
      currentRevision: json.executionPack?.currentRevision ?? null,
      selfTestCaseCount: json.selfTest?.caseCount ?? null,
      selfTestFailedCaseCount: json.selfTest?.failedCaseCount ?? null,
      assertions: json.assertions ?? null
    }
  }

  if (artifact.id === 'r9-open-gate-contract-sync') {
    return {
      currentContract: json.currentContract ?? null,
      sourceValidationPassed: json.sourceValidation?.passed ?? null,
      artifactValidationPassed: json.artifactValidation?.passed ?? null,
      selfTestCaseCount: json.selfTest?.caseCount ?? null,
      selfTestFailedCaseCount: json.selfTest?.failedCaseCount ?? null,
      assertions: json.assertions ?? null
    }
  }

  if (artifact.id === 'r9-doc-pointer-sync') {
    return {
      checkedDocumentCount: Array.isArray(json.documentValidation?.checked) ? json.documentValidation.checked.length : null,
      checkedDocumentIds: docPointerCheckedDocumentIds(json),
      checkedDocumentIdsMatchContract: docPointerCheckedDocumentIdsMatchContract(json),
      checkedArtifactCount: Array.isArray(json.artifactValidation?.checked) ? json.artifactValidation.checked.length : null,
      openGateCount: json.currentEvidence?.openGateCount ?? null,
      acceptedSubmissionCount: json.currentEvidence?.acceptedSubmissionCount ?? null,
      selfTestCaseCount: json.selfTest?.caseCount ?? null,
      selfTestFailedCaseCount: json.selfTest?.failedCaseCount ?? null,
      promptCurrentStatusPointersCurrent: json.assertions?.promptCurrentStatusPointersCurrent ?? null,
      promptCurrentStatusPointerDocumentIds: json.promptCurrentStatusPointers?.checkedDocumentIds ?? null,
      promptCurrentStatusPointerDocumentCount: json.promptCurrentStatusPointers?.checkedDocumentCount ?? null,
      openGateContractSyncRow: docPointerOpenGateContractSyncRowSummary(json),
      ownerEvidenceOperatorReadinessRow: docPointerOwnerEvidenceOperatorReadinessRowSummary(json),
      noWindowSuiteRow: docPointerNoWindowSuiteRowSummary(json),
      finalReadinessRow: docPointerFinalReadinessRowSummary(json),
      assertions: json.assertions ?? null
    }
  }

  return {
    summary: json.summary ?? null,
    assertions: json.assertions ?? null
  }
}

function gate(entry) {
  return {
    id: entry.id,
    title: entry.title,
    area: entry.area,
    status: entry.status,
    productGateClosed: entry.productGateClosed,
    evidenceStrength: entry.evidenceStrength,
    evidenceArtifactIds: entry.evidenceArtifactIds,
    currentEvidence: entry.currentEvidence,
    closeRequirement: entry.closeRequirement
  }
}

function currentEvidenceSelectionStrategiesAreBound(evidenceArtifacts) {
  const expectedKeys = Object.keys(CURRENT_EVIDENCE_SELECTION_STRATEGIES)
  const actualKeys = Object.keys(evidenceArtifacts)
  return sameStringMembers(actualKeys, expectedKeys) &&
    Object.entries(CURRENT_EVIDENCE_SELECTION_STRATEGIES).every(([key, selectionStrategy]) =>
      evidenceArtifacts[key]?.selectionStrategy === selectionStrategy
    )
}

function collectEvidenceArtifacts(artifactRoot = artifactsDir, options = {}) {
  const reportPath = options?.reportPath ?? null
  return {
  requestContinuePolicy: selectArtifact('request-continue-policy', {
    id: 'request-continue-policy',
    predicate: fileName => fileName === CURRENT_REQUEST_CONTINUE_POLICY_FILE_NAME,
    selectionStrategy: CURRENT_EVIDENCE_SELECTION_STRATEGIES.requestContinuePolicy,
    jsonPredicate: requestContinuePolicyIsCurrent,
    allowPredicateFallback: false,
    artifactRoot
  }),
  startupNoFalseComplete: selectArtifact('startup-no-false-complete', {
    id: 'startup-no-false-complete',
    predicate: fileName => fileName === CURRENT_STARTUP_NO_FALSE_COMPLETE_FILE_NAME,
    selectionStrategy: CURRENT_EVIDENCE_SELECTION_STRATEGIES.startupNoFalseComplete,
    jsonPredicate: startupNoFalseCompleteIsCurrent,
    allowPredicateFallback: false,
    artifactRoot
  }),
  visibleTerminalConsent: selectArtifact('visible-terminal-consent', {
    id: 'visible-terminal-consent',
    predicate: fileName => fileName === CURRENT_VISIBLE_TERMINAL_CONSENT_FILE_NAME,
    selectionStrategy: CURRENT_EVIDENCE_SELECTION_STRATEGIES.visibleTerminalConsent,
    jsonPredicate: visibleTerminalConsentIsCurrent,
    allowPredicateFallback: false,
    artifactRoot
  }),
  taskmgrParity: selectArtifact('taskmgr-parity', {
    id: 'taskmgr-parity',
    predicate: fileName => fileName === CURRENT_TASKMGR_PARITY_FILE_NAME,
    selectionStrategy: CURRENT_EVIDENCE_SELECTION_STRATEGIES.taskmgrParity,
    jsonPredicate: taskmgrParitySourceObservable,
    allowPredicateFallback: false,
    artifactRoot
  }),
  zeroEgressReadiness: selectArtifact('zero-egress-readiness', {
    id: 'zero-egress-readiness',
    predicate: fileName => fileName === CURRENT_ZERO_EGRESS_READINESS_FILE_NAME,
    selectionStrategy: CURRENT_EVIDENCE_SELECTION_STRATEGIES.zeroEgressReadiness,
    jsonPredicate: isStrictZeroEgressReadiness,
    allowPredicateFallback: false,
    artifactRoot
  }),
  zeroEgressPreflight: selectArtifact('zero-egress-capture', {
    id: 'zero-egress-preflight',
    predicate: fileName => fileName === CURRENT_ZERO_EGRESS_PREFLIGHT_FILE_NAME,
    selectionStrategy: CURRENT_EVIDENCE_SELECTION_STRATEGIES.zeroEgressPreflight,
    jsonPredicate: isStrictZeroEgressPreflight,
    allowPredicateFallback: false,
    artifactRoot
  }),
  zeroEgressBlockedCapture: selectArtifact('zero-egress-capture', {
    id: 'zero-egress-capture-blocked',
    predicate: fileName => fileName === CURRENT_ZERO_EGRESS_BLOCKED_CAPTURE_FILE_NAME,
    selectionStrategy: CURRENT_EVIDENCE_SELECTION_STRATEGIES.zeroEgressBlockedCapture,
    jsonPredicate: isStrictBlockedZeroEgressCapture,
    allowPredicateFallback: false,
    artifactRoot
  }),
  zeroEgressPassingCapture: selectArtifact('zero-egress-capture', {
    id: 'zero-egress-passing-capture',
    predicate: fileName => fileName.includes('capture'),
    selectionStrategy: CURRENT_EVIDENCE_SELECTION_STRATEGIES.zeroEgressPassingCapture,
    jsonPredicate: isStrictPassingZeroEgressCapture,
    artifactRoot
  }),
  r9NoWindowProofSuite10x: selectArtifact('r9-no-window-proof-suite', {
    id: 'r9-no-window-proof-suite-10x',
    predicate: fileName => fileName === CURRENT_NO_WINDOW_SUITE_FILE_NAME,
    jsonPredicate: suiteMeetsCurrentNoWindowContract,
    selectionStrategy: CURRENT_EVIDENCE_SELECTION_STRATEGIES.r9NoWindowProofSuite10x,
    allowPredicateFallback: false,
    artifactRoot
  }),
  proofWrapperTimeouts: selectArtifact('proof-wrapper-timeouts', {
    id: 'proof-wrapper-timeouts',
    predicate: fileName => fileName === CURRENT_PROOF_WRAPPER_TIMEOUTS_FILE_NAME,
    selectionStrategy: CURRENT_EVIDENCE_SELECTION_STRATEGIES.proofWrapperTimeouts,
    jsonPredicate: proofWrapperTimeoutsIsCurrent,
    allowPredicateFallback: false,
    artifactRoot
  }),
  r9NoWindowCommandSafety: selectArtifact('r9-no-window-command-safety', {
    id: 'r9-no-window-command-safety',
    predicate: fileName => fileName.includes('r9-no-window-command-safety'),
    selectionStrategy: CURRENT_EVIDENCE_SELECTION_STRATEGIES.r9NoWindowCommandSafety,
    jsonPredicate: (json, { candidate }) =>
      candidate?.fileName === CURRENT_NO_WINDOW_COMMAND_SAFETY_FILE_NAME &&
      json?.schemaVersion === 'devhub-r9-no-window-command-safety-v1' &&
      json?.proofKind === 'r9-no-window-command-safety' &&
      json?.allPassed === true &&
      json?.violationCount === 0 &&
      json?.selfTest?.caseCount >= CURRENT_COMMAND_SAFETY_SELF_TEST_CASE_COUNT &&
      json?.selfTest?.failedCaseCount === 0,
    allowPredicateFallback: false,
    artifactRoot
  }),
  openGateActionDossier: selectArtifact('r9-open-gate-action-dossier', {
    id: 'r9-open-gate-action-dossier',
    predicate: fileName => fileName.includes('r9-open-gate-action-dossier'),
    selectionStrategy: CURRENT_EVIDENCE_SELECTION_STRATEGIES.openGateActionDossier,
    jsonPredicate: (json, { candidate }) =>
      candidate?.fileName === CURRENT_ACTION_DOSSIER_FILE_NAME &&
      actionDossierSuiteChildIsCurrent(json),
    allowPredicateFallback: false,
    artifactRoot
  }),
  r9CompletionAudit: selectArtifact('r9-completion-audit', {
    id: 'r9-completion-audit',
    predicate: fileName => fileName.includes('r9-completion-audit'),
    selectionStrategy: CURRENT_EVIDENCE_SELECTION_STRATEGIES.r9CompletionAudit,
    jsonPredicate: (json, { candidate }) =>
      candidate?.fileName === CURRENT_COMPLETION_AUDIT_FILE_NAME &&
      completionAuditSuiteChildIsCurrent(json),
    allowPredicateFallback: false,
    artifactRoot
  }),
  claudeCompletionReadiness: selectArtifact('claude-completion-readiness', {
    id: 'claude-completion-readiness',
    predicate: fileName => fileName === CURRENT_CLAUDE_COMPLETION_READINESS_FILE_NAME,
    selectionStrategy: CURRENT_EVIDENCE_SELECTION_STRATEGIES.claudeCompletionReadiness,
    jsonPredicate: claudeCompletionReadinessIsCurrent,
    allowPredicateFallback: false,
    artifactRoot
  }),
  r9RealCliReadiness: selectArtifact('r9-real-cli-readiness', {
    id: 'r9-real-cli-readiness',
    predicate: fileName => fileName === CURRENT_REAL_CLI_READINESS_FILE_NAME,
    selectionStrategy: CURRENT_EVIDENCE_SELECTION_STRATEGIES.r9RealCliReadiness,
    jsonPredicate: realCliReadinessIsCurrent,
    allowPredicateFallback: false,
    artifactRoot
  }),
  r9OwnerEvidenceSubmissions: selectArtifact('r9-owner-evidence-submissions', {
    id: 'r9-owner-evidence-submissions',
    predicate: ownerEvidenceSubmissionsCurrentIncomingCandidateFileName,
    selectionStrategy: CURRENT_EVIDENCE_SELECTION_STRATEGIES.r9OwnerEvidenceSubmissions,
    jsonPredicate: (json, { candidate }) =>
      candidate?.fileName === CURRENT_OWNER_EVIDENCE_SUBMISSIONS_FILE_NAME &&
      ownerEvidenceCoverageIsCurrent(json),
    allowPredicateFallback: false,
    artifactRoot
  }),
  r9OwnerEvidenceOperatorReadiness: selectArtifact('r9-owner-evidence-operator-readiness', {
    id: 'r9-owner-evidence-operator-readiness',
    predicate: fileName => fileName.includes('r9-owner-evidence-operator-readiness'),
    selectionStrategy: CURRENT_EVIDENCE_SELECTION_STRATEGIES.r9OwnerEvidenceOperatorReadiness,
    jsonPredicate: (json, { artifactRoot, candidate }) =>
      candidate?.fileName === CURRENT_OPERATOR_READINESS_FINAL_FILE_NAME &&
      ownerEvidenceOperatorReadinessIsCurrent(json, { artifactRoot, reportPath }),
    allowPredicateFallback: false,
    artifactRoot
  }),
  r9OpenGateContractSync: selectArtifact('r9-open-gate-contract-sync', {
    id: 'r9-open-gate-contract-sync',
    predicate: fileName => fileName.includes('r9-open-gate-contract-sync'),
    selectionStrategy: CURRENT_EVIDENCE_SELECTION_STRATEGIES.r9OpenGateContractSync,
    jsonPredicate: (json, { candidate }) =>
      candidate?.fileName === CURRENT_OPEN_GATE_CONTRACT_SYNC_FILE_NAME &&
      openGateContractSyncIsCurrent(json),
    allowPredicateFallback: false,
    artifactRoot
  }),
  r9DocPointerSync: selectArtifact('r9-doc-pointer-sync', {
    id: 'r9-doc-pointer-sync',
    predicate: docPointerSyncFinalFileNameIsCurrent,
    jsonPredicate: json => docPointerSyncIsCurrent(json, { artifactRoot, reportPath }),
    selectionStrategy: CURRENT_EVIDENCE_SELECTION_STRATEGIES.r9DocPointerSync,
    allowPredicateFallback: false,
    artifactRoot
  })
  }
}

function ownerEvidenceClosureReadyGateIds(json) {
  if (!ownerEvidenceClosureReviewContractIsCurrent(json, OWNER_EVIDENCE_ACTION_COVERAGE_REQUIREMENTS)) return []
  return Array.isArray(json?.closureReviewDecisionContract?.closureReadyGateIds)
    ? json.closureReviewDecisionContract.closureReadyGateIds
    : []
}

function applyOwnerEvidenceClosure(gateRow, closureReadyGateIds) {
  if (!closureReadyGateIds.includes(gateRow.id)) return gateRow
  return {
    ...gateRow,
    status: 'passed-owner-evidence-closure-review',
    productGateClosed: true,
    evidenceStrength: 'accepted-owner-evidence-plus-independent-closure-review',
    evidenceArtifactIds: Array.from(new Set([
      ...gateRow.evidenceArtifactIds,
      'r9-owner-evidence-submissions'
    ])),
    currentEvidence: 'All required owner evidence kinds are strict-schema accepted and an independent, timestamp-ordered closure-review decision approves the exact accepted wrapper and raw-evidence SHA256 set.'
  }
}

function buildOpenGates(ownerEvidenceJson = null) {
  const closureReadyGateIds = ownerEvidenceClosureReadyGateIds(ownerEvidenceJson)
  return [
  gate({
    id: 'ASSERT_NO_TELEMETRY',
    title: '60s authoritative Security/WFP non-loopback capture',
    area: 'privacy',
    status: 'blocked-external-admin',
    productGateClosed: false,
    evidenceStrength: 'blocked-readiness-artifact',
    evidenceArtifactIds: ['zero-egress-readiness', 'zero-egress-preflight', 'zero-egress-capture-blocked'],
    currentEvidence: 'Readiness/preflight artifacts record that pktmon exists but this shell is not Administrator; no app-scoped packet capture has passed.',
    closeRequirement: 'Run the real 60-second app-scoped `pnpm check:zero-egress-capture` from an Administrator shell and preserve the passing capture artifact.'
  }),
  gate({
    id: 'bench:p4.2-b:acceptance',
    title: '30-minute Claude completion oracle',
    area: 'ai-detection',
    status: 'blocked-external-auth-cli',
    productGateClosed: false,
    evidenceStrength: 'blocked-readiness-artifact',
    evidenceArtifactIds: ['claude-completion-readiness'],
    currentEvidence: 'Claude command resolution and raw endpoint reachability are recorded, but direct auth-backed CLI completion is not ready.',
    closeRequirement: 'First get a direct Claude CLI completion smoke with the expected token, then run the full 30-minute `bench:p4.2-b:acceptance` command successfully.'
  }),
  gate({
    id: 'ASSERT_NO_STARTUP_FALSE_COMPLETE',
    title: 'Real CLI 120s startup no-false-complete matrix',
    area: 'ai-detection',
    status: 'partial-machine-replay-passed-live-timing-pending',
    productGateClosed: false,
    evidenceStrength: 'real-readtail-fixture-replay-plus-no-window-cli-version-readiness',
    evidenceArtifactIds: ['startup-no-false-complete', 'r9-real-cli-readiness'],
    currentEvidence: 'Real read-tail fixture replay passes for claude/gemini/codex/antigravity startup-safe cases, and no-window CLI readiness proves all four local CLIs are installed with version probes passing. No auth-backed 120-second live matrix artifact is present.',
    closeRequirement: 'Run an explicitly approved live matrix that keeps each real AI CLI instance under observation for 120 seconds without startup false-complete.'
  }),
  gate({
    id: 'ASSERT_CONTENT_PROGRESS',
    title: 'Auth-backed running-output content progress within 30s',
    area: 'ai-detection',
    status: 'pending-auth-backed-live-output',
    productGateClosed: false,
    evidenceStrength: 'cli-version-ready-auth-output-missing',
    evidenceArtifactIds: ['r9-real-cli-readiness'],
    currentEvidence: 'No-window CLI readiness proves command/version prerequisites, but `readyForAuthBackedLiveMatrix=false` and no artifact proves auth-backed model output progress points within 30 seconds.',
    closeRequirement: 'Run a real authenticated AI task and capture terminal read-tail progress evidence through production parsing within the 30-second window.'
  }),
  gate({
    id: 'TASKMGR_SIDE_BY_SIDE_MANUAL_RECORDING',
    title: 'Task Manager side-by-side visual/manual sign-off',
    area: 'system-monitor',
    status: 'pending-manual-visual',
    productGateClosed: false,
    evidenceStrength: 'machine-parity-present-manual-recording-missing',
    evidenceArtifactIds: ['taskmgr-parity'],
    currentEvidence: 'No-window Task Manager parity is present, but side-by-side visual/manual recording is still not attached.',
    closeRequirement: 'Capture a real Windows Task Manager side-by-side recording or equivalent manual evidence showing process count, system totals, and deep fields match within documented tolerances.'
  }),
  gate({
    id: 'WINDOWS_TERMINAL_CONPTY_CROSS_VERSION',
    title: 'Windows Terminal and ConPTY cross-version compatibility variance',
    area: 'external-terminal',
    status: 'open-compatibility-risk',
    productGateClosed: false,
    evidenceStrength: 'single-host-physical-proof-only',
    evidenceArtifactIds: ['visible-terminal-consent'],
    currentEvidence: 'Consent gate prevents accidental visible launches; existing physical proof is single-host only and cannot prove every Windows Terminal/ConPTY version.',
    closeRequirement: 'Run opt-in visible-terminal/ConsoleBridge compatibility proofs on the supported Windows version matrix, preserving per-host artifacts.'
  }),
  gate({
    id: 'PDH_NATURALLY_AFFECTED_HOST_PROOF',
    title: 'Naturally affected-host PDH fallback proof',
    area: 'system-monitor',
    status: 'open-environmental-evidence',
    productGateClosed: false,
    evidenceStrength: 'forced-fallback-proof-present-natural-host-missing',
    evidenceArtifactIds: [],
    currentEvidence: 'Forced fallback proof exists in docs, but this report does not find a naturally affected-host artifact where systeminformation.currentLoad fails without test injection.',
    closeRequirement: 'Preserve evidence from a real host where the primary collector fails naturally and the PDH fallback supplies bounded CPU data.'
  })
  ].map(gateRow => applyOwnerEvidenceClosure(gateRow, closureReadyGateIds))
}

function buildClosedMachineGates({ acceptedSubmissionCount = 0 } = {}) {
  const currentAcceptedSubmissionCount = Number.isInteger(acceptedSubmissionCount) && acceptedSubmissionCount >= 0
    ? acceptedSubmissionCount
    : 0
  return [
  gate({
    id: 'ASSERT_REQUEST_CONTINUE_CONSENT',
    title: 'Request-continue consent, whitelist, cooldown, and safe inject mode policy',
    area: 'ai-detection',
    status: 'passed-machine',
    productGateClosed: true,
    evidenceStrength: 'policy-proof-artifact',
    evidenceArtifactIds: ['request-continue-policy'],
    currentEvidence: 'Policy proof covers default/config off rejection, whitelist, spinner/idle/content gates, cooldown, fail-safe skip, and console-input request shape.',
    closeRequirement: 'Keep policy proof passing after any scheduler or injection change.'
  }),
  gate({
    id: 'VISIBLE_TERMINAL_CONSENT_GATE',
    title: 'No visible Windows Terminal launch without explicit consent',
    area: 'external-terminal',
    status: 'passed-machine',
    productGateClosed: true,
    evidenceStrength: 'consent-gate-artifact',
    evidenceArtifactIds: ['visible-terminal-consent'],
    currentEvidence: 'Bench files skip when feature envs are set but DEVHUB_ALLOW_VISIBLE_TERMINAL_BENCH is absent.',
    closeRequirement: 'Keep consent proof passing before running any ordinary validation.'
  }),
  gate({
    id: 'TASKMGR_NO_WINDOW_PARITY',
    title: 'No-window Task Manager parity machine proof',
    area: 'system-monitor',
    status: 'passed-machine',
    productGateClosed: true,
    evidenceStrength: 'live-local-os-parity-artifact',
    evidenceArtifactIds: ['taskmgr-parity'],
    currentEvidence: 'Production scanner/collector were compared against independent local OS references without Electron or Windows Terminal.',
    closeRequirement: 'Keep parity proof passing after process scanner or system metrics changes.'
  }),
  gate({
    id: 'R9_NO_WINDOW_PROOF_SUITE_10X',
    title: 'No-window proof suite 10x Ralph loop',
    area: 'evidence',
    status: 'passed-machine',
    productGateClosed: true,
    evidenceStrength: '10x-suite-artifact',
    evidenceArtifactIds: ['r9-no-window-proof-suite-10x'],
    currentEvidence: `10 rounds x ${REQUIRED_NO_WINDOW_PROOF_COUNT_PER_ROUND} proofs = ${REQUIRED_NO_WINDOW_TOTAL_PROOF_RUNS} proof runs, 0 failures, 0 timed-out proof runs; required proof set includes proof-wrapper-timeouts, r9-no-window-command-safety, r9-open-gate-action-dossier, r9-completion-audit, r9-owner-evidence-submissions, and r9-doc-pointer-sync.`,
    closeRequirement: 'Keep the 10x suite green whenever the no-window proof chain changes.'
  }),
  gate({
    id: 'PROOF_WRAPPER_TIMEOUT_GUARD',
    title: 'Proof wrapper bounded subprocess timeout guard',
    area: 'evidence',
    status: 'passed-machine',
    productGateClosed: true,
    evidenceStrength: 'ast-guard-artifact',
    evidenceArtifactIds: ['proof-wrapper-timeouts'],
    currentEvidence: 'AST guard checks verify-*.mjs spawnSync, execFileSync, and execSync calls and currently records zero missing timeout violations.',
    closeRequirement: 'Keep proof-wrapper timeout guard passing after any verify-*.mjs subprocess change.'
  }),
  gate({
    id: 'NO_WINDOW_COMMAND_SAFETY_GUARD',
    title: 'No-window verifier forbidden-command safety guard',
    area: 'evidence',
    status: 'passed-machine',
    productGateClosed: true,
    evidenceStrength: 'static-command-safety-artifact',
    evidenceArtifactIds: ['r9-no-window-command-safety'],
    currentEvidence: 'Static guard checks the canonical no-window proof suite, package scripts, visible-terminal consent proof, and live bench files for default visible-terminal, Electron, Playwright, pnpm dev, admin capture, and auth-backed live command drift.',
    closeRequirement: 'Keep command safety guard passing before changing the no-window suite or visible-terminal live bench runners.'
  }),
  gate({
    id: 'OPEN_GATE_ACTION_DOSSIER',
    title: 'Open gate action dossier and explicit-consent boundary',
    area: 'evidence',
    status: 'passed-machine',
    productGateClosed: true,
    evidenceStrength: 'action-dossier-artifact',
    evidenceArtifactIds: ['r9-open-gate-action-dossier'],
    currentEvidence: 'Action dossier maps every current open gate to the required external condition, safe preflight, default-forbidden live/admin commands, and owner action id.',
    closeRequirement: 'Keep action dossier passing whenever open gate ids or close requirements change.'
  }),
  gate({
    id: 'R9_COMPLETION_AUDIT',
    title: 'R9 completion audit false-completion guard',
    area: 'evidence',
    status: 'passed-machine',
    productGateClosed: true,
    evidenceStrength: 'completion-audit-artifact',
    evidenceArtifactIds: ['r9-completion-audit'],
    currentEvidence: 'Completion audit proves the latest local ledger still rejects R9 completion and every open gate has an action dossier boundary.',
    closeRequirement: 'Keep completion audit passing whenever the completion guard, open gates, or action dossier schema changes.'
  }),
  gate({
    id: 'R9_OWNER_EVIDENCE_SUBMISSION_BOUNDARY',
    title: 'Owner evidence submission strict intake boundary',
    area: 'evidence',
    status: 'passed-machine',
    productGateClosed: true,
    evidenceStrength: 'strict-owner-evidence-intake-artifact',
    evidenceArtifactIds: ['r9-owner-evidence-submissions'],
    currentEvidence: `Owner evidence verifier records ${currentAcceptedSubmissionCount} accepted submissions, skips only explicitly marked templates, rejects malformed template markers, validates structured raw evidence, and keeps product gates open until an independent closure-review decision approves the exact accepted hashes.`,
    closeRequirement: 'Keep owner evidence submission verifier passing before accepting admin/live/manual/multihost evidence into the R9 closure flow.'
  }),
  gate({
    id: 'R9_OWNER_EVIDENCE_OPERATOR_READINESS',
    title: 'Owner evidence operator runbook and template readiness guard',
    area: 'evidence',
    status: 'passed-machine',
    productGateClosed: true,
    evidenceStrength: 'operator-readiness-artifact',
    evidenceArtifactIds: ['r9-owner-evidence-operator-readiness'],
    currentEvidence: `Operator readiness verifies every remaining open gate has an owner action, required raw evidence kind, template path, safe preflight command, external-condition flags, and a non-completion boundary before any owner evidence can be reviewed. Its current execution pack mirrors 7 owner actions, 16 planned submission/raw-evidence filenames, 10 review checklist items, 42 raw-evidence semantic review rules, default-forbidden command quarantine, action-dossier context, and independent closure-review decision boundaries while recording accepted evidence at ${currentAcceptedSubmissionCount}.`,
    closeRequirement: 'Keep operator readiness passing whenever owner action templates, safe preflight commands, external-condition flags, or current owner evidence pointers change.'
  }),
  gate({
    id: 'R9_OPEN_GATE_CONTRACT_SYNC_GUARD',
    title: 'R9 open gate, owner action, raw evidence, and external-condition contract sync guard',
    area: 'evidence',
    status: 'passed-machine',
    productGateClosed: true,
    evidenceStrength: 'open-gate-contract-sync-artifact',
    evidenceArtifactIds: ['r9-open-gate-contract-sync'],
    currentEvidence: 'Open gate contract sync verifies the seven product-open gate ids, seven owner action ids, eight raw evidence kinds, and external-condition flags stay aligned across owner evidence intake, action dossier, completion audit, readiness, no-window suite, and command-safety guard.',
    closeRequirement: 'Keep open gate contract sync passing whenever product gates, owner action ids, raw evidence kinds, or live/admin/auth/manual/multihost requirement flags change.'
  }),
  gate({
    id: 'R9_DOC_POINTER_SYNC_GUARD',
    title: 'R9 documentation and artifact pointer sync guard',
    area: 'evidence',
    status: 'passed-machine',
    productGateClosed: true,
    evidenceStrength: 'doc-pointer-sync-artifact',
    evidenceArtifactIds: ['r9-doc-pointer-sync'],
    currentEvidence: 'Doc pointer sync verifies fourteen current docs and eleven current artifacts point at the operator-readiness final chain, including current incoming owner evidence, operator readiness, the 10x no-window suite, command safety, contract sync, action dossier, completion audit, and final readiness. It also proves final readiness selects incoming owner evidence rather than the template-pack scaffolding proof.',
    closeRequirement: 'Keep doc pointer sync passing whenever the owner-evidence, readiness, action-dossier, completion-audit, no-window suite, or documentation pointer chain changes.'
  })
  ]
}

function buildOpenGatesReadinessReport({
  artifactRoot = artifactsDir,
  generatedAt = new Date(),
  selfTest = null,
  reportPath = null
} = {}) {
  const bootstrapContext = { artifactRoot, reportPath }
  const evidenceArtifacts = collectEvidenceArtifacts(artifactRoot, { reportPath })
  const evidence = Object.fromEntries(
    Object.entries(evidenceArtifacts).map(([key, value]) => [key, artifactSummary(value)])
  )
  const openGates = buildOpenGates(evidenceArtifacts.r9OwnerEvidenceSubmissions.json)
  const ownerEvidenceGuardSummary = ownerEvidenceSummaryForGuard(evidenceArtifacts.r9OwnerEvidenceSubmissions.json)
  const closedMachineGates = buildClosedMachineGates(ownerEvidenceGuardSummary)
  const allCompletionGates = [...closedMachineGates, ...openGates]
  const openGateIds = allCompletionGates
    .filter(item => item.productGateClosed !== true)
    .map(item => item.id)
  const readyToClaimR9Complete = openGateIds.length === 0
  const finalReadinessRefreshBootstrap = finalReadinessRefreshBootstrapAllowed(bootstrapContext)
  const failedArtifactSidecars = collectFailedArtifactSidecars(artifactRoot)
  const transientArtifactReports = collectTransientArtifactReports(artifactRoot)
  const terminalArtifactOrdering = buildTerminalArtifactOrdering(evidenceArtifacts, reportPath)
  const artifactHygiene = {
    failedSidecarCount: failedArtifactSidecars.length,
    failedSidecarPaths: failedArtifactSidecars.slice(0, 20),
    failedSidecarPathLimit: 20,
    transientArtifactCount: transientArtifactReports.length,
    transientArtifactPaths: transientArtifactReports.slice(0, 20),
    transientArtifactPathLimit: 20,
    requiresManualInspectionAndRemoval: failedArtifactSidecars.length > 0 || transientArtifactReports.length > 0,
    rule: 'A passing final readiness report requires zero unresolved .failed-* sidecars and zero bootstrap/pre-docs/no-window-suite-current transient JSON reports under the current artifact root.'
  }
  const completionGuard = {
    allClosed: readyToClaimR9Complete,
    openGateCount: openGateIds.length,
    openGateIds,
    closedMachineGateCount: closedMachineGates.length,
    acceptedSubmissionCount: ownerEvidenceGuardSummary.acceptedSubmissionCount,
    schemaAcceptedSubmissionCount: ownerEvidenceGuardSummary.schemaAcceptedSubmissionCount,
    blockedSubmissionCount: ownerEvidenceGuardSummary.blockedSubmissionCount,
    reviewRejectedSubmissionCount: ownerEvidenceGuardSummary.reviewRejectedSubmissionCount,
    rejectedSubmissionCount: ownerEvidenceGuardSummary.rejectedSubmissionCount,
    allRequiredKindsSubmittedOwnerActionCount: ownerEvidenceGuardSummary.allRequiredKindsSubmittedOwnerActionIds.length,
    allRequiredKindsSubmittedOwnerActionIds: ownerEvidenceGuardSummary.allRequiredKindsSubmittedOwnerActionIds,
    missingOwnerActionCount: ownerEvidenceGuardSummary.missingOwnerActionIds.length,
    missingOwnerActionIds: ownerEvidenceGuardSummary.missingOwnerActionIds,
    closureReadyOwnerActionCount: ownerEvidenceGuardSummary.closureReadyOwnerActionIds.length,
    closureReadyOwnerActionIds: ownerEvidenceGuardSummary.closureReadyOwnerActionIds,
    closureReadyGateCount: ownerEvidenceGuardSummary.closureReadyGateIds.length,
    closureReadyGateIds: ownerEvidenceGuardSummary.closureReadyGateIds,
    rule: 'R9 may only be claimed complete when every completion gate has productGateClosed=true and each closure points to current source evidence.'
  }
  const topLevelCompletionSummary = {
    openGateCount: completionGuard.openGateCount,
    openGateIds: completionGuard.openGateIds,
    closedMachineGateCount: completionGuard.closedMachineGateCount,
    acceptedSubmissionCount: completionGuard.acceptedSubmissionCount,
    schemaAcceptedSubmissionCount: completionGuard.schemaAcceptedSubmissionCount,
    blockedSubmissionCount: completionGuard.blockedSubmissionCount,
    reviewRejectedSubmissionCount: completionGuard.reviewRejectedSubmissionCount,
    rejectedSubmissionCount: completionGuard.rejectedSubmissionCount,
    allRequiredKindsSubmittedOwnerActionCount: completionGuard.allRequiredKindsSubmittedOwnerActionCount,
    allRequiredKindsSubmittedOwnerActionIds: completionGuard.allRequiredKindsSubmittedOwnerActionIds,
    missingOwnerActionCount: completionGuard.missingOwnerActionCount,
    missingOwnerActionIds: completionGuard.missingOwnerActionIds,
    closureReadyOwnerActionCount: completionGuard.closureReadyOwnerActionCount,
    closureReadyOwnerActionIds: completionGuard.closureReadyOwnerActionIds,
    closureReadyGateCount: completionGuard.closureReadyGateCount,
    closureReadyGateIds: completionGuard.closureReadyGateIds
  }

  const assertions = {
    topLevelCompletionSummaryMirrorsCompletionGuard: topLevelCompletionSummaryMirrorsCompletionGuard({
      readyToClaimR9Complete,
      ...topLevelCompletionSummary,
      completionGuard
    }),
    canonicalArtifactFailedSidecarsAbsent: artifactHygiene.failedSidecarCount === 0,
    canonicalArtifactTransientReportsAbsent: artifactHygiene.transientArtifactCount === 0,
    currentEvidenceSelectionStrategiesBound: currentEvidenceSelectionStrategiesAreBound(evidenceArtifacts),
    currentEvidenceDiskArtifactBindingsCurrent: currentEvidenceDiskArtifactBindingsAreCurrent(evidenceArtifacts),
    requestContinuePolicyArtifactPassed: evidenceArtifacts.requestContinuePolicy.allPassed === true &&
      requestContinuePolicyIsCurrent(evidenceArtifacts.requestContinuePolicy.json),
    startupReplayArtifactPassed: evidenceArtifacts.startupNoFalseComplete.allPassed === true &&
      startupNoFalseCompleteIsCurrent(evidenceArtifacts.startupNoFalseComplete.json),
    visibleTerminalConsentArtifactPassed: evidenceArtifacts.visibleTerminalConsent.allPassed === true &&
      visibleTerminalConsentIsCurrent(evidenceArtifacts.visibleTerminalConsent.json),
    taskmgrParityArtifactPassed: evidenceArtifacts.taskmgrParity.allPassed === true,
    taskmgrParitySourceObservable: taskmgrParitySourceObservable(evidenceArtifacts.taskmgrParity.json),
    taskmgrParityComparableColumnsPresent:
      evidenceArtifacts.taskmgrParity.json?.assertions?.taskManagerComparableColumnsPresent === true,
    taskmgrParityCpuActivityObserved:
      evidenceArtifacts.taskmgrParity.json?.assertions?.taskManagerCpuActivityObserved === true,
    taskmgrParityAvailableMemoryDerivationGuard:
      evidenceArtifacts.taskmgrParity.json?.assertions?.memoryDerivesUsedFromAvailableWhenAvailablePresent === true,
    noWindowProofSuite10xPassed: finalReadinessRefreshBootstrap || (
      evidenceArtifacts.r9NoWindowProofSuite10x.allPassed === true &&
      suiteMeetsCurrentNoWindowContract(evidenceArtifacts.r9NoWindowProofSuite10x.json)
    ),
    proofWrapperTimeoutSuiteChildCurrent: finalReadinessRefreshBootstrap ||
      suiteProofWrapperTimeoutsProofsAreCurrent(evidenceArtifacts.r9NoWindowProofSuite10x.json),
    proofWrapperTimeoutGuardPassed: evidenceArtifacts.proofWrapperTimeouts.allPassed === true &&
      proofWrapperTimeoutsIsCurrent(evidenceArtifacts.proofWrapperTimeouts.json),
    noWindowCommandSafetyGuardPassed: evidenceArtifacts.r9NoWindowCommandSafety.allPassed === true &&
      evidenceArtifacts.r9NoWindowCommandSafety.json?.violationCount === 0 &&
      evidenceArtifacts.r9NoWindowCommandSafety.json?.selfTest?.caseCount >= CURRENT_COMMAND_SAFETY_SELF_TEST_CASE_COUNT &&
      evidenceArtifacts.r9NoWindowCommandSafety.json?.selfTest?.failedCaseCount === 0,
    openGateActionDossierPassed: finalReadinessRefreshBootstrap || (
      evidenceArtifacts.openGateActionDossier.allPassed === true &&
      actionDossierSuiteChildIsCurrent(evidenceArtifacts.openGateActionDossier.json) &&
      evidenceArtifacts.openGateActionDossier.json?.actionSummary?.actionCount === openGateIds.length &&
      evidenceArtifacts.openGateActionDossier.json?.sourceLedger?.selfTest?.caseCount >= MIN_READINESS_SELF_TEST_CASE_COUNT &&
      evidenceArtifacts.openGateActionDossier.json?.sourceLedger?.selfTest?.failedCaseCount === 0 &&
      evidenceArtifacts.openGateActionDossier.json?.assertions?.sourceLedgerCurrentRevisionOwnerEvidenceRequired === true &&
      evidenceArtifacts.openGateActionDossier.json?.assertions?.sourceLedgerPlannedOwnerEvidenceFileIdentitiesRequired === true &&
      evidenceArtifacts.openGateActionDossier.json?.assertions?.sourceLedgerOperatorReadinessTemplateBindingsRequired === true &&
      evidenceArtifacts.openGateActionDossier.json?.assertions?.sourceLedgerOperatorReadinessSemanticRulesRequired === true &&
      evidenceArtifacts.openGateActionDossier.json?.assertions?.sourceLedgerOperatorReadinessForbiddenCommandQuarantineRequired === true &&
      evidenceArtifacts.openGateActionDossier.json?.assertions?.sourceLedgerOperatorReadinessSafeSubmissionFileIdentitiesRequired === true &&
      evidenceArtifacts.openGateActionDossier.json?.assertions?.sourceLedgerOperatorReadinessClosureReviewDecisionRequired === true &&
      evidenceArtifacts.openGateActionDossier.json?.assertions?.sourceLedgerOwnerEvidenceClosureContractRequired === true &&
      evidenceArtifacts.openGateActionDossier.json?.assertions?.sourceLedgerDocPointerOperatorExecutionPackMirrorsRequired === true &&
      evidenceArtifacts.openGateActionDossier.json?.assertions?.actionDefaultForbiddenCommandIdentitiesCurrent === true &&
      evidenceArtifacts.openGateActionDossier.json?.assertions?.sourceLedgerCompletionGuardMirrorsOwnerEvidenceSummary === true &&
      evidenceArtifacts.openGateActionDossier.json?.assertions?.sourceLedgerCanonicalPathBound === true &&
      evidenceArtifacts.openGateActionDossier.json?.selfTest?.caseCount >= MIN_ACTION_DOSSIER_SELF_TEST_CASE_COUNT &&
      evidenceArtifacts.openGateActionDossier.json?.selfTest?.failedCaseCount === 0
    ),
    r9CompletionAuditPassed: finalReadinessRefreshBootstrap || (
      evidenceArtifacts.r9CompletionAudit.allPassed === true &&
      completionAuditSuiteChildIsCurrent(evidenceArtifacts.r9CompletionAudit.json) &&
      evidenceArtifacts.r9CompletionAudit.json?.latestLedger?.completionGuard?.openGateCount === openGateIds.length &&
      evidenceArtifacts.r9CompletionAudit.json?.latestLedger?.selfTest?.caseCount >= MIN_READINESS_SELF_TEST_CASE_COUNT &&
      evidenceArtifacts.r9CompletionAudit.json?.latestLedger?.selfTest?.failedCaseCount === 0 &&
      evidenceArtifacts.r9CompletionAudit.json?.assertions?.latestLedgerCanonicalPathBound === true &&
      evidenceArtifacts.r9CompletionAudit.json?.assertions?.latestActionDossierCanonicalPathBound === true &&
      evidenceArtifacts.r9CompletionAudit.json?.assertions?.latestActionDossierSourceLedgerCanonicalPathBound === true &&
      evidenceArtifacts.r9CompletionAudit.json?.assertions?.latestLedgerSelfTestPassed === true &&
      evidenceArtifacts.r9CompletionAudit.json?.assertions?.latestLedgerHasCurrentRevisionOwnerEvidence === true &&
      evidenceArtifacts.r9CompletionAudit.json?.assertions?.latestLedgerHasPlannedOwnerEvidenceFileIdentities === true &&
      evidenceArtifacts.r9CompletionAudit.json?.assertions?.latestLedgerHasOperatorReadinessTemplateBindings === true &&
      evidenceArtifacts.r9CompletionAudit.json?.assertions?.latestLedgerHasOperatorReadinessSemanticRules === true &&
      evidenceArtifacts.r9CompletionAudit.json?.assertions?.latestLedgerHasOperatorReadinessForbiddenCommandQuarantine === true &&
      evidenceArtifacts.r9CompletionAudit.json?.assertions?.latestLedgerHasOperatorReadinessSafeSubmissionFileIdentities === true &&
      evidenceArtifacts.r9CompletionAudit.json?.assertions?.latestLedgerHasOperatorReadinessClosureReviewDecision === true &&
      evidenceArtifacts.r9CompletionAudit.json?.assertions?.latestLedgerHasOwnerEvidenceClosureContract === true &&
      evidenceArtifacts.r9CompletionAudit.json?.assertions?.latestLedgerHasDocPointerOperatorExecutionPackMirrors === true &&
      evidenceArtifacts.r9CompletionAudit.json?.assertions?.latestLedgerCompletionGuardMirrorsOwnerEvidenceSummary === true &&
      evidenceArtifacts.r9CompletionAudit.json?.assertions?.actionDossierRequiresPlannedOwnerEvidenceFileIdentities === true &&
      evidenceArtifacts.r9CompletionAudit.json?.assertions?.actionDossierRequiresOperatorReadinessTemplateBindings === true &&
      evidenceArtifacts.r9CompletionAudit.json?.assertions?.actionDossierRequiresOperatorReadinessSemanticRules === true &&
      evidenceArtifacts.r9CompletionAudit.json?.assertions?.actionDossierRequiresOperatorReadinessForbiddenCommandQuarantine === true &&
      evidenceArtifacts.r9CompletionAudit.json?.assertions?.actionDossierRequiresOperatorReadinessSafeSubmissionFileIdentities === true &&
      evidenceArtifacts.r9CompletionAudit.json?.assertions?.actionDossierRequiresOperatorReadinessClosureReviewDecision === true &&
      evidenceArtifacts.r9CompletionAudit.json?.assertions?.actionDossierRequiresOwnerEvidenceClosureContract === true &&
      evidenceArtifacts.r9CompletionAudit.json?.assertions?.actionDossierRequiresDocPointerOperatorExecutionPackMirrors === true &&
      evidenceArtifacts.r9CompletionAudit.json?.assertions?.actionDossierRequiresActionForbiddenCommandIdentities === true &&
      evidenceArtifacts.r9CompletionAudit.json?.assertions?.actionDossierDefaultForbiddenCommandIdentitiesCurrent === true &&
      evidenceArtifacts.r9CompletionAudit.json?.assertions?.actionDossierRequiresCompletionGuardOwnerEvidenceMirror === true &&
      evidenceArtifacts.r9CompletionAudit.json?.assertions?.ledgerRejectsCompletion === true &&
      evidenceArtifacts.r9CompletionAudit.json?.selfTest?.caseCount >= MIN_COMPLETION_AUDIT_SELF_TEST_CASE_COUNT &&
      evidenceArtifacts.r9CompletionAudit.json?.selfTest?.failedCaseCount === 0
    ),
    zeroEgressReadinessRecordedTruthfully: evidenceArtifacts.zeroEgressReadiness.allPassed === true &&
      typeof evidenceArtifacts.zeroEgressReadiness.json?.environmentReadyForCapture === 'boolean',
    zeroEgressPreflightRecordedTruthfully: evidenceArtifacts.zeroEgressPreflight.found === true &&
      isStrictZeroEgressPreflight(evidenceArtifacts.zeroEgressPreflight.json),
    zeroEgressBlockedCaptureRecordedTruthfully: evidenceArtifacts.zeroEgressBlockedCapture.found === true &&
      isStrictBlockedZeroEgressCapture(evidenceArtifacts.zeroEgressBlockedCapture.json),
    zeroEgressCaptureNotMisclassifiedAsPassed: !openGateIds.includes('ASSERT_NO_TELEMETRY') || (
      evidenceArtifacts.zeroEgressReadiness.allPassed === true &&
      evidenceArtifacts.zeroEgressReadiness.json?.captureGatePassed === null
    ),
    zeroEgressPassingCaptureSelectionIsStrict: evidenceArtifacts.zeroEgressPassingCapture.found === false ||
      isStrictPassingZeroEgressCapture(evidenceArtifacts.zeroEgressPassingCapture.json),
    claudeCompletionReadinessRecordedTruthfully: evidenceArtifacts.claudeCompletionReadiness.allPassed === true &&
      claudeCompletionReadinessIsCurrent(evidenceArtifacts.claudeCompletionReadiness.json),
    claudeBenchNotMisclassifiedAsPassed: !openGateIds.includes('bench:p4.2-b:acceptance') ||
      evidenceArtifacts.claudeCompletionReadiness.json?.completionReady !== true,
    realCliReadinessRecordedTruthfully: evidenceArtifacts.r9RealCliReadiness.allPassed === true &&
      realCliReadinessIsCurrent(evidenceArtifacts.r9RealCliReadiness.json),
    realCliReadinessNotMisclassifiedAsLiveMatrixPass: [
      'ASSERT_NO_STARTUP_FALSE_COMPLETE',
      'ASSERT_CONTENT_PROGRESS'
    ].every(gateId => openGateIds.includes(gateId) || completionGuard.closureReadyGateIds.includes(gateId)),
    ownerEvidenceSubmissionsBoundaryPassed: evidenceArtifacts.r9OwnerEvidenceSubmissions.allPassed === true &&
      ownerEvidenceSourceManifestIsCurrent(evidenceArtifacts.r9OwnerEvidenceSubmissions.json) &&
      evidenceArtifacts.r9OwnerEvidenceSubmissions.json?.submissionSummary?.templateErrorCount === 0 &&
      evidenceArtifacts.r9OwnerEvidenceSubmissions.json?.selfTest?.caseCount >= CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT &&
      evidenceArtifacts.r9OwnerEvidenceSubmissions.json?.selfTest?.failedCaseCount === 0 &&
      evidenceArtifacts.r9OwnerEvidenceSubmissions.json?.assertions?.acceptedSubmissionsHaveTimestampOrderedEvidence === true &&
      evidenceArtifacts.r9OwnerEvidenceSubmissions.json?.assertions?.acceptedSubmissionsMatchCurrentRevision === true &&
      evidenceArtifacts.r9OwnerEvidenceSubmissions.json?.assertions?.acceptedSubmissionsHaveNoTemplatePlaceholders === true &&
      evidenceArtifacts.r9OwnerEvidenceSubmissions.json?.assertions?.submissionsUsePlannedFileIdentities === true &&
      evidenceArtifacts.r9OwnerEvidenceSubmissions.json?.assertions?.acceptedSubmissionsMatchPlannedFileIdentities === true,
    ownerEvidenceSubmissionsCoverageAware: evidenceArtifacts.r9OwnerEvidenceSubmissions.found === true &&
      ownerEvidenceCoverageIsCurrent(evidenceArtifacts.r9OwnerEvidenceSubmissions.json),
    ownerEvidenceSubmissionSummaryMirrorsRawSubmissions:
      evidenceArtifacts.r9OwnerEvidenceSubmissions.found === true &&
      ownerEvidenceSummaryMirrorsRawSubmissions(evidenceArtifacts.r9OwnerEvidenceSubmissions.json),
    ownerEvidenceCoverageRowsMirrorRawSubmissions:
      evidenceArtifacts.r9OwnerEvidenceSubmissions.found === true &&
      ownerEvidenceCoverageRowsMirrorRawSubmissions(evidenceArtifacts.r9OwnerEvidenceSubmissions.json),
    ownerEvidenceClosureReviewContractCurrent:
      evidenceArtifacts.r9OwnerEvidenceSubmissions.found === true &&
      ownerEvidenceClosureReviewContractIsCurrent(
        evidenceArtifacts.r9OwnerEvidenceSubmissions.json,
        OWNER_EVIDENCE_ACTION_COVERAGE_REQUIREMENTS
      ),
    productGateClosuresMatchOwnerEvidenceClosureDecisions:
      sameStringMembers(
        openGates.filter(item => item.productGateClosed === true).map(item => item.id),
        completionGuard.closureReadyGateIds
      ) &&
      openGates.every(item => item.productGateClosed === completionGuard.closureReadyGateIds.includes(item.id)),
    ownerEvidenceSubmissionsNotMisclassifiedAsGateClosure: evidenceArtifacts.r9OwnerEvidenceSubmissions.json?.assertions?.acceptedSubmissionsDoNotCloseProductGates === true &&
      evidenceArtifacts.r9OwnerEvidenceSubmissions.json?.assertions?.coverageMatrixDoesNotCloseProductGates === true &&
      ownerEvidenceCoverageRows(evidenceArtifacts.r9OwnerEvidenceSubmissions.json).every(item => item?.productGateClosed === false) &&
      (evidenceArtifacts.r9OwnerEvidenceSubmissions.json?.submissions ?? []).every(item =>
        item?.claim?.productGateClosed !== true &&
        item?.claim?.readyToClaimR9Complete !== true
      ),
    ownerEvidenceOperatorReadinessPassed: evidenceArtifacts.r9OwnerEvidenceOperatorReadiness.allPassed === true &&
      ownerEvidenceOperatorReadinessIsCurrent(evidenceArtifacts.r9OwnerEvidenceOperatorReadiness.json, bootstrapContext),
    ownerEvidenceOperatorReadinessRequiresIndependentClosureReviewDecision:
      evidenceArtifacts.r9OwnerEvidenceOperatorReadiness.allPassed === true &&
      ownerEvidenceOperatorReadinessHasIndependentClosureReviewDecision(
        evidenceArtifacts.r9OwnerEvidenceOperatorReadiness.json,
        artifactRoot,
        { allowBootstrapLegacy: finalReadinessRefreshBootstrap }
      ),
    openGateContractSyncGuardPassed: finalReadinessRefreshBootstrap || (
      evidenceArtifacts.r9OpenGateContractSync.allPassed === true &&
      openGateContractSyncIsCurrent(evidenceArtifacts.r9OpenGateContractSync.json)
    ),
    docPointerSyncGuardPassed: finalReadinessRefreshBootstrap || (
      evidenceArtifacts.r9DocPointerSync.allPassed === true &&
      docPointerSyncIsCurrent(evidenceArtifacts.r9DocPointerSync.json, bootstrapContext)
    ),
    terminalArtifactOrderingRecordedTruthfully:
      finalReadinessRefreshBootstrap || terminalArtifactOrderingRecordedTruthfully(terminalArtifactOrdering),
    completionGuardMirrorsOwnerEvidenceSummary:
      Number.isInteger(completionGuard.acceptedSubmissionCount) &&
      Number.isInteger(completionGuard.schemaAcceptedSubmissionCount) &&
      Number.isInteger(completionGuard.blockedSubmissionCount) &&
      Number.isInteger(completionGuard.reviewRejectedSubmissionCount) &&
      Number.isInteger(completionGuard.rejectedSubmissionCount) &&
      completionGuard.acceptedSubmissionCount === evidenceArtifacts.r9OwnerEvidenceSubmissions.json?.submissionSummary?.acceptedSubmissionCount &&
      completionGuard.schemaAcceptedSubmissionCount === evidenceArtifacts.r9OwnerEvidenceSubmissions.json?.submissionSummary?.schemaAcceptedSubmissionCount &&
      completionGuard.blockedSubmissionCount === evidenceArtifacts.r9OwnerEvidenceSubmissions.json?.submissionSummary?.blockedSubmissionCount &&
      completionGuard.reviewRejectedSubmissionCount === evidenceArtifacts.r9OwnerEvidenceSubmissions.json?.submissionSummary?.reviewRejectedSubmissionCount &&
      completionGuard.rejectedSubmissionCount === evidenceArtifacts.r9OwnerEvidenceSubmissions.json?.submissionSummary?.rejectedSubmissionCount &&
      sameStringMembers(
        completionGuard.allRequiredKindsSubmittedOwnerActionIds,
        evidenceArtifacts.r9OwnerEvidenceSubmissions.json?.submissionSummary?.allRequiredKindsSubmittedOwnerActionIds ?? []
      ) &&
      sameStringMembers(
        completionGuard.missingOwnerActionIds,
        evidenceArtifacts.r9OwnerEvidenceSubmissions.json?.submissionSummary?.missingRequiredEvidenceOwnerActionIds ?? []
      ) &&
      sameStringMembers(
        completionGuard.closureReadyOwnerActionIds,
        evidenceArtifacts.r9OwnerEvidenceSubmissions.json?.closureReviewDecisionContract?.closureReadyOwnerActionIds ?? []
      ) &&
      sameStringMembers(
        completionGuard.closureReadyGateIds,
        evidenceArtifacts.r9OwnerEvidenceSubmissions.json?.closureReviewDecisionContract?.closureReadyGateIds ?? []
      ) &&
      sameStringMembers(
        [
          ...completionGuard.allRequiredKindsSubmittedOwnerActionIds,
          ...completionGuard.missingOwnerActionIds
        ],
        REQUIRED_OWNER_ACTION_IDS
      ),
    completionGuardRejectsCurrentState: readyToClaimR9Complete
      ? openGateIds.length === 0 && completionGuard.closureReadyGateCount === REQUIRED_OPEN_GATES.length
      : openGateIds.length > 0
  }

  return {
    schemaVersion: 'devhub-r9-open-gates-readiness-v1',
    generatedAt: generatedAt.toISOString(),
    hostPlatform: process.platform,
    proofKind: 'r9-open-gates-readiness',
    allPassed: Object.values(assertions).every(Boolean) && (selfTest?.failedCaseCount ?? 0) === 0,
    readyToClaimR9Complete,
    ...topLevelCompletionSummary,
    completionGuard,
    terminalArtifactOrdering,
    artifactHygiene,
    evidence,
    verifier: {
      script: relative(rootDir, currentScriptPath).replace(/\\/g, '/'),
      scriptMtime: new Date(statSync(currentScriptPath).mtimeMs).toISOString(),
      scriptSha256: sha256File(currentScriptPath)
    },
    gates: allCompletionGates,
    assertions,
    selfTest,
    noWindowSafety: {
      thisVerifierStartsElectron: false,
      thisVerifierStartsWindowsTerminal: false,
      thisVerifierRunsPnpmDev: false,
      thisVerifierRunsNetworkBench: false,
      prohibitedWithoutExplicitConsent: [
        'pnpm dev',
        'pnpm check:zero-egress-capture',
        'pnpm verify:request-continue-fresh-launch -- --open-terminal-ok',
        'DEVHUB_ALLOW_VISIBLE_TERMINAL_BENCH=1 DEVHUB_R9_AI_LIVE_EVIDENCE_BENCH=1 pnpm bench:r9-ai-live-evidence',
        'visible Windows Terminal / ConsoleBridge live benches'
      ]
    },
    limitations: [
      'This readiness verifier reads existing local artifacts and does not create product pass evidence for external gates.',
      'Blocked/readiness artifacts are treated as truthful blocker evidence, not as completion evidence.',
      'The report intentionally keeps readyToClaimR9Complete=false while any required live, admin, auth-backed, visual, or cross-version gate remains open.'
    ]
  }
}

function writeJsonArtifact(artifactRoot, category, fileName, json) {
  const dir = join(artifactRoot, category)
  mkdirSync(dir, { recursive: true })
  const filePath = join(dir, fileName)
  writeFileSync(filePath, `${JSON.stringify(json, null, 2)}\n`, 'utf8')
  return filePath
}

function canonicalFinalReadinessReportPath(artifactRoot = artifactsDir) {
  return join(artifactRoot, 'r9-open-gates-readiness', CURRENT_FINAL_READINESS_FILE_NAME)
}

function canonicalReadinessRefreshReportPath(artifactRoot = artifactsDir) {
  return join(artifactRoot, 'r9-open-gates-readiness', CURRENT_READINESS_REFRESH_FILE_NAME)
}

function failedReadinessSidecarPath(reportPath) {
  return reportPath.endsWith('.json')
    ? reportPath.replace(/\.json$/u, `.failed-${timestampForFile()}.json`)
    : `${reportPath}.failed-${timestampForFile()}.json`
}

function readJsonOrNull(filePath) {
  try {
    return existsSync(filePath) ? readJson(filePath) : null
  } catch {
    return null
  }
}

function writeReadinessReport(reportPath, report, options = {}) {
  const artifactRoot = options.artifactRoot ?? artifactsDir
  const canonicalPath = canonicalFinalReadinessReportPath(artifactRoot)
  const existingCanonical = readJsonOrNull(canonicalPath)
  const preservedCanonical = !report.allPassed &&
    resolve(reportPath) === resolve(canonicalPath) &&
    existingCanonical?.schemaVersion === 'devhub-r9-open-gates-readiness-v1' &&
    existingCanonical?.allPassed === true
  const path = preservedCanonical ? failedReadinessSidecarPath(reportPath) : reportPath
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
  return {
    reportPath: path,
    canonicalPath,
    preservedCanonical
  }
}

function writeSelfTestTemplatePack(artifactRoot) {
  let templateIndex = 0
  for (const row of ownerEvidenceCoverageMatrixFixture()) {
    for (const rawEvidenceKind of row.requiredRawEvidenceKinds) {
      templateIndex += 1
      const templatePath = ownerEvidenceTemplatePath(row.ownerActionId, rawEvidenceKind)
      const filePath = relativePathToFilePath(templatePath, artifactRoot)
      if (!filePath) throw new Error(`Invalid self-test template path: ${templatePath}`)
      mkdirSync(dirname(filePath), { recursive: true })
      writeFileSync(filePath, selfTestTemplateContent(row, rawEvidenceKind), 'utf8')
      const mtime = new Date(selfTestTemplateMtime(templateIndex))
      utimesSync(filePath, mtime, mtime)
    }
  }
}

function startupNoFalseCompleteFixture() {
  const caseNames = [
    'claude:claude-version-readtail.txt:real-readtail-startup-safe',
    'gemini:gemini-version-readtail.txt:real-readtail-startup-safe',
    'codex:codex-version-readtail.txt:real-readtail-startup-safe',
    'antigravity:antigravity-version-readtail.txt:real-readtail-startup-safe',
    'claude:claude-real-print.txt:real-readtail-startup-safe',
    'cjk-prose-1:not-error',
    'cjk-prose-2:not-error',
    'cjk-prose-3:not-error',
    'cjk-error-shape-1:error',
    'cjk-error-shape-2:error',
    'cjk-error-shape-3:error',
    'cjk-error-shape-4:error',
    ...CURRENT_STARTUP_NO_FALSE_COMPLETE_REQUIRED_CASES,
    'validating-only:not-completed',
    'validating-with-score:completed'
  ]
  return {
    schemaVersion: 'devhub-startup-no-false-complete-proof-v1',
    proofKind: 'real-readtail-fixture-replay-proof',
    allPassed: true,
    summary: {
      caseCount: caseNames.length,
      failedCaseCount: 0,
      failedCases: []
    },
    cases: caseNames.map(name => ({
      name,
      passed: true,
      details: {}
    }))
  }
}

function noWindowCommandSafetyFixture() {
  const proofScripts = [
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
  return {
    schemaVersion: 'devhub-r9-no-window-command-safety-v1',
    proofKind: 'r9-no-window-command-safety',
    allPassed: true,
    checkedFileCount: 7,
    violationCount: 0,
    assertions: {
      noWindowSuiteSourceExists: true,
      noWindowSuiteClearsVisibleTerminalConsent: true,
      noWindowSuiteUsesOnlyExpectedProofScripts: true,
      noWindowSuiteHasNoForbiddenExecutableTokens: true,
      visibleTerminalConsentSourceExists: true,
      visibleTerminalConsentCoversEveryKnownLiveBenchFile: true,
      liveBenchFilesUseSharedConsentHelper: true,
      freshLaunchRunnerRequiresExplicitConsentBeforeSettingBenchEnv: true,
      packageScriptsRecordDefaultForbiddenCommands: true,
      noWindowPackageScriptsDoNotInlineForbiddenCommands: true
    },
    suite: {
      expectedProofScripts: [...proofScripts],
      actualProofScripts: [...proofScripts],
      missingProofScripts: [],
      unexpectedProofScripts: [],
      forbiddenTokenViolations: []
    },
    selfTest: {
      caseCount: CURRENT_COMMAND_SAFETY_SELF_TEST_CASE_COUNT,
      failedCaseCount: 0
    }
  }
}

function proofWrapperTimeoutFixture() {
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

function visibleTerminalConsentFixture() {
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

function validNoWindowSuite() {
  const taskmgrReport = {
    schemaVersion: 'devhub-taskmgr-parity-proof-v1',
    proofKind: 'live-no-window-os-parity-proof',
    allPassed: true,
    summary: {
      independentProcessCount: 1001,
      independentProcessSource: 'tasklist',
      tasklistCount: 1001,
      tasklistError: null,
      allModeCount: 1000,
      devModeCount: 100,
      allModeRawProcessEnumeration: {
        source: 'cim',
        processCount: 1000,
        capturedAt: 1781695798988
      },
      devModeRawProcessEnumeration: {
        source: 'cache',
        cachedSource: 'cim',
        processCount: 1000,
        capturedAt: 1781695798988,
        cacheAgeMs: 1203
      },
      memoryBestReferenceDelta: 0.05,
      memoryBestReferenceSource: 'node-os:before',
      taskManagerComparableColumns: taskmgrComparableColumnsFixture()
    },
    assertions: {
      independentProcessReferenceLive: true,
      independentProcessReferenceSourceAllowed: true,
      allProcessReachable: true,
      devModeStrictSubset: true,
      rawProcessSourceObservable: true,
      rawProcessSourceAllowed: true,
      rawProcessSnapshotReuseObservable: true,
      memoryWithinTolerance: true,
      memoryDerivesUsedFromAvailableWhenAvailablePresent: true,
      taskManagerComparableColumnsPresent: true,
      taskManagerComparableProcessCountPositive: true,
      taskManagerCpuActivityObserved: true
    }
  }
  const proofReport = id => {
    if (id === 'taskmgr-parity') return taskmgrReport
    if (id === 'startup-no-false-complete') return startupNoFalseCompleteFixture()
    if (id === 'proof-wrapper-timeouts') return proofWrapperTimeoutFixture()
    if (id === 'r9-no-window-command-safety') return noWindowCommandSafetyFixture()
    if (id === 'r9-open-gate-action-dossier') return actionDossierSuiteChildFixture()
    if (id === 'r9-completion-audit') return completionAuditSuiteChildFixture()
    if (id === 'r9-open-gate-contract-sync') return openGateContractSyncFixture()
    if (id === 'visible-terminal-consent') return visibleTerminalConsentFixture()
    if (id === 'r9-owner-evidence-submissions') return ownerEvidenceSubmissionsSuiteChildFixture()
    if (id === 'r9-owner-evidence-operator-readiness') return ownerEvidenceOperatorReadinessFixture()
    return {
      allPassed: true,
      proofKind: id,
      schemaVersion: `devhub-${id}-v1`
    }
  }
  const proof = id => ({
    id,
    ok: true,
    timedOut: false,
    proofSpecificContractOk: true,
    report: proofReport(id)
  })
  const rounds = Array.from({ length: REQUIRED_NO_WINDOW_REPEAT_COUNT }, (_, index) => ({
    round: index + 1,
    ok: true,
    proofCount: REQUIRED_NO_WINDOW_PROOF_COUNT_PER_ROUND,
    failedProofCount: 0,
    failedProofs: [],
    proofs: REQUIRED_NO_WINDOW_PROOF_IDS.map(proof)
  }))
  return {
    schemaVersion: 'devhub-r9-no-window-proof-suite-v1',
    proofKind: 'r9-no-window-proof-suite',
    allPassed: true,
    suite: {
      repeatCount: REQUIRED_NO_WINDOW_REPEAT_COUNT,
      proofCountPerRound: REQUIRED_NO_WINDOW_PROOF_COUNT_PER_ROUND,
      totalProofRuns: REQUIRED_NO_WINDOW_TOTAL_PROOF_RUNS,
      failedProofRunCount: 0,
      failedProofRuns: [],
      proofIdContract: {
        requiredProofIds: REQUIRED_NO_WINDOW_PROOF_IDS,
        requiredProofCount: REQUIRED_NO_WINDOW_PROOF_COUNT_PER_ROUND,
        expectedRoundCount: REQUIRED_NO_WINDOW_REPEAT_COUNT,
        checkedRoundCount: REQUIRED_NO_WINDOW_REPEAT_COUNT,
        failedRoundCount: 0,
        failedRounds: [],
        failedRows: [],
        rows: rounds.map(round => ({
          round: round.round,
          passed: true,
          reportedProofCount: REQUIRED_NO_WINDOW_PROOF_COUNT_PER_ROUND,
          actualProofCount: REQUIRED_NO_WINDOW_PROOF_COUNT_PER_ROUND,
          requiredProofCount: REQUIRED_NO_WINDOW_PROOF_COUNT_PER_ROUND,
          proofIds: REQUIRED_NO_WINDOW_PROOF_IDS,
          missingProofIds: [],
          unexpectedProofIds: [],
          duplicateProofIds: []
        })),
        passed: true
      },
      childProofSelfTestCountContract: {
        proofIds: REQUIRED_NO_WINDOW_CHILD_SELF_TEST_PROOF_IDS,
        expectedRoundCount: REQUIRED_NO_WINDOW_REPEAT_COUNT,
        expectedProofRunCount: REQUIRED_NO_WINDOW_CHILD_SELF_TEST_PROOF_RUNS,
        failedProofRunCount: 0,
        passed: true
      },
      visibleTerminalConsentChildContract: {
        expectedRoundCount: REQUIRED_NO_WINDOW_REPEAT_COUNT,
        proofCount: REQUIRED_NO_WINDOW_REPEAT_COUNT,
        passedProofCount: REQUIRED_NO_WINDOW_REPEAT_COUNT,
        failedProofRunCount: 0,
        failedRounds: [],
        failedProofRuns: [],
        passed: true
      },
      proofWrapperTimeoutsChildContract: {
        expectedRoundCount: REQUIRED_NO_WINDOW_REPEAT_COUNT,
        proofCount: REQUIRED_NO_WINDOW_REPEAT_COUNT,
        passedProofCount: REQUIRED_NO_WINDOW_REPEAT_COUNT,
        failedProofRunCount: 0,
        failedRounds: [],
        failedProofRuns: [],
        passed: true
      }
    },
    assertions: {
      proofIdsMatchCurrentContract: true,
      childProofSelfTestCountsCurrent: true,
      proofWrapperTimeoutsChildCurrent: true,
      visibleTerminalConsentChildCurrent: true
    },
    rounds
  }
}

function ownerEvidenceCoverageMatrixFixture() {
  return REQUIRED_OWNER_ACTION_IDS.map(ownerActionId => {
    const requirement = OWNER_EVIDENCE_ACTION_COVERAGE_REQUIREMENTS[ownerActionId]
    return {
      ownerActionId,
      gateId: requirement.gateId,
      status: 'missing-required-kinds',
      productGateClosed: false,
      requiredRawEvidenceKinds: requirement.requiredRawEvidenceKinds,
      acceptedRawEvidenceKinds: [],
      missingRawEvidenceKinds: requirement.requiredRawEvidenceKinds,
      acceptedSubmissionCount: 0,
      rejectedSubmissionCount: 0,
      environmentRequirements: requirement.environmentRequirements,
      requiredObservationKeysByKind: requirement.requiredObservationKeysByKind,
      currentBoundary: `${ownerActionId} still needs external owner evidence before any product gate closure review.`
    }
  })
}

function ownerEvidenceSubmissionsFixture() {
  const coverageMatrix = ownerEvidenceCoverageMatrixFixture()
  const auditManifest = {
    schemaVersion: 'devhub-r9-owner-evidence-audit-manifest-v1',
    scannedFileCount: CURRENT_INCOMING_TEMPLATE_FILE_COUNT,
    entryCount: CURRENT_INCOMING_TEMPLATE_FILE_COUNT,
    summary: {
      acceptedSubmissionCount: 0,
      schemaAcceptedSubmissionCount: 0,
      blockedSubmissionCount: 0,
      reviewRejectedSubmissionCount: 0,
      rejectedSubmissionCount: 0,
      parseErrorCount: 0,
      skippedRawEvidenceFileCount: 0,
      skippedTemplateFileCount: CURRENT_INCOMING_TEMPLATE_FILE_COUNT,
      templateErrorCount: 0,
      skippedClosureReviewDecisionFileCount: 0,
      closureReviewDecisionErrorCount: 0
    },
    entries: Array.from({ length: CURRENT_INCOMING_TEMPLATE_FILE_COUNT }, (_, index) => ({
      file: index === 0
        ? 'artifacts/r9-owner-evidence-submissions/incoming/owner-evidence-submission.template.json'
        : `artifacts/r9-owner-evidence-submissions/incoming/generated-${index}.template.json`,
      sha256: String(index + 1).repeat(64).slice(0, 64),
      sizeBytes: 1024 + index,
      mtime: '2026-06-09T00:00:00.000Z',
      classification: 'template-skipped',
      reason: 'explicit templateOnly/doNotSubmitAsEvidence file skipped as non-evidence',
      schemaVersion: 'devhub-r9-owner-evidence-submission-template-v1',
      ownerActionId: null,
      gateId: null,
      rawEvidenceKind: null
    }))
  }
  const submissions = []
  const closureReviewDecisionSummaries = []
  const closureReviewDecisionHashBindingContract = {
    checkedDecisionFileCount: 0,
    mismatchCount: 0,
    rows: [],
    passed: true
  }
  const closureReviewDecisionContract = buildOwnerEvidenceClosureReviewContract({
    requiredActions: OWNER_EVIDENCE_ACTION_COVERAGE_REQUIREMENTS,
    acceptedSubmissions: submissions,
    coverageMatrix,
    decisionSummaries: closureReviewDecisionSummaries,
    hashBindingContract: closureReviewDecisionHashBindingContract
  })
  return {
    schemaVersion: 'devhub-r9-owner-evidence-submissions-proof-v1',
    proofKind: 'r9-owner-evidence-submissions',
    allPassed: true,
    currentRevision: {
      available: true,
      branch: 'r9/0602-impl',
      commit: 'a'.repeat(40),
      sourceManifestSha256: currentSourceManifest.sha256,
      sourceManifestFileCount: currentSourceManifest.fileCount,
      gitDir: '.git',
      error: null
    },
    submissionDir: 'artifacts/r9-owner-evidence-submissions/incoming',
    submissionSummary: {
      discoveredSubmissionCount: 0,
      acceptedSubmissionCount: 0,
      schemaAcceptedSubmissionCount: 0,
      blockedSubmissionCount: 0,
      reviewRejectedSubmissionCount: 0,
      rejectedSubmissionCount: 0,
      parseErrorCount: 0,
      templateErrorCount: 0,
      skippedClosureReviewDecisionFileCount: 0,
      closureReviewDecisionErrorCount: 0,
      acceptedOwnerActionIds: [],
      missingOwnerActionIds: REQUIRED_OWNER_ACTION_IDS,
      allRequiredKindsSubmittedOwnerActionIds: [],
      missingRequiredEvidenceOwnerActionIds: REQUIRED_OWNER_ACTION_IDS,
      plannedFileIdentityMatchedSubmissionCount: 0,
      schemaAcceptedSubmissionsWithPlannedFileIdentities: 0,
      acceptedSubmissionsWithPlannedFileIdentities: 0,
      skippedRawEvidenceFileCount: 0,
      skippedTemplateFileCount: CURRENT_INCOMING_TEMPLATE_FILE_COUNT
    },
    coverageMatrix,
    submissions,
    auditManifest,
    closureReviewDecisionHashBindingContract,
    closureReviewDecisionContract,
    closureReviewDecisionSummaries,
    assertions: {
      noParseErrors: true,
      noTemplateErrors: true,
      noClosureReviewDecisionErrors: true,
      closureReviewDecisionFilesDoNotCountAsEvidence: true,
      closureReviewDecisionHashesMatchAcceptedEvidence: true,
      closureReviewDecisionContractCurrent: true,
      currentActionSetCoveredByRunbook: true,
      everySubmissionAcceptedByStrictSchema: true,
      noSubmissionClaimsCompletion: true,
      acceptedSubmissionsHaveStructuredRawEvidence: true,
      acceptedSubmissionsHaveSemanticRawEvidence: true,
      acceptedSubmissionsHaveNoTemplatePlaceholders: true,
      acceptedSubmissionsHaveTimestampOrderedEvidence: true,
      acceptedSubmissionsMatchCurrentRevision: true,
      submissionsUsePlannedFileIdentities: true,
      acceptedSubmissionsMatchPlannedFileIdentities: true,
      coverageMatrixCoversEveryRequiredAction: true,
      acceptedSubmissionsReflectedInCoverage: true,
      coverageMatrixDoesNotCloseProductGates: true,
      acceptedSubmissionsDoNotCloseProductGates: true,
      auditManifestCoversEveryScannedFile: true,
      auditManifestHashesEveryScannedFile: true,
      auditManifestCountsMatchSummary: true,
      auditManifestAcceptedSubmissionsAreHashBound: true,
      incomingReadmeObservationKeysCurrent: true,
      incomingReadmePortableBoundArtifactGuidanceCurrent: true,
      incomingReadmePlannedFileIdentityGuidanceCurrent: true,
      incomingReadmeSubmissionBindingGuidanceCurrent: true,
      incomingReadmeClosureReviewDecisionGuidanceCurrent: true,
      incomingReadmeCurrentRevisionGuidanceCurrent: true,
      incomingReadmeReviewStatusGuidanceCurrent: true,
      incomingReadmeEnvironmentGuidanceCurrent: true,
      incomingReadmeTemplateScaffoldingGuidanceCurrent: true,
      templateFilesCarrySemanticReviewGuidance: true
    },
    incomingReadmeObservationKeyContract: {
      checked: true,
      required: true,
      path: 'artifacts/r9-owner-evidence-submissions/incoming/README.md',
      passed: true,
      missingRows: []
    },
    incomingReadmePortableBoundArtifactGuidanceContract: {
      checked: true,
      required: true,
      path: 'artifacts/r9-owner-evidence-submissions/incoming/README.md',
      passed: true,
      missingTokens: []
    },
    incomingReadmePlannedFileIdentityGuidanceContract: {
      checked: true,
      required: true,
      path: 'artifacts/r9-owner-evidence-submissions/incoming/README.md',
      passed: true,
      missingTokens: []
    },
    incomingReadmeSubmissionBindingGuidanceContract: {
      checked: true,
      required: true,
      path: 'artifacts/r9-owner-evidence-submissions/incoming/README.md',
      passed: true,
      missingTokens: []
    },
    incomingReadmeClosureReviewDecisionGuidanceContract: {
      checked: true,
      required: true,
      path: 'artifacts/r9-owner-evidence-submissions/incoming/README.md',
      passed: true,
      missingTokens: []
    },
    incomingReadmeCurrentRevisionGuidanceContract: {
      checked: true,
      required: true,
      path: 'artifacts/r9-owner-evidence-submissions/incoming/README.md',
      passed: true,
      missingTokens: []
    },
    incomingReadmeReviewStatusGuidanceContract: {
      checked: true,
      required: true,
      path: 'artifacts/r9-owner-evidence-submissions/incoming/README.md',
      passed: true,
      missingTokens: []
    },
    incomingReadmeEnvironmentGuidanceContract: {
      checked: true,
      required: true,
      path: 'artifacts/r9-owner-evidence-submissions/incoming/README.md',
      passed: true,
      missingTokens: []
    },
    incomingReadmeTemplateScaffoldingGuidanceContract: {
      checked: true,
      required: true,
      path: 'artifacts/r9-owner-evidence-submissions/incoming/README.md',
      passed: true,
      missingTokens: []
    },
    selfTest: {
      caseCount: CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT,
      failedCaseCount: 0
    }
  }
}

function actionDossierSuiteChildFixture() {
  return {
    schemaVersion: 'devhub-r9-open-gate-action-dossier-v1',
    proofKind: 'r9-open-gate-action-dossier',
    allPassed: true,
    sourceLedger: {
      path: CURRENT_DOC_POINTER_SYNC_CHAIN.readinessRefresh,
      readyToClaimR9Complete: false,
      openGateCount: 7,
      openGateIds: [...REQUIRED_OPEN_GATES],
      closedMachineGateCount: 12,
      completionGuard: {
        acceptedSubmissionCount: 0,
        schemaAcceptedSubmissionCount: 0,
        blockedSubmissionCount: 0,
        reviewRejectedSubmissionCount: 0,
        rejectedSubmissionCount: 0,
        missingOwnerActionCount: 7,
        closureReadyOwnerActionCount: 0,
        closureReadyOwnerActionIds: [],
        closureReadyGateCount: 0,
        closureReadyGateIds: []
      },
      selfTest: {
        caseCount: MIN_READINESS_SELF_TEST_CASE_COUNT,
        failedCaseCount: 0
      }
    },
    actionSummary: {
      actionCount: 7,
      actionsWithCurrentSafePreflightCommandIdentities: 7,
      requiresAdministratorCount: 1,
      requiresVisibleTerminalCount: 3,
      requiresPnpmDevCount: 1,
      requiresAuthBackedCliCount: 3,
      requiresManualRecordingCount: 1,
      requiresMultiHostMatrixCount: 2
    },
    assertions: {
      sourceLedgerPassed: true,
      sourceLedgerSelfTestPassed: true,
      sourceLedgerOwnerEvidenceCoverageAware: true,
      sourceLedgerSemanticOwnerEvidenceRequired: true,
      sourceLedgerTimestampOrderedOwnerEvidenceRequired: true,
      sourceLedgerCurrentRevisionOwnerEvidenceRequired: true,
      sourceLedgerPlannedOwnerEvidenceFileIdentitiesRequired: true,
      sourceLedgerOperatorReadinessTemplateBindingsRequired: true,
      sourceLedgerOperatorReadinessSemanticRulesRequired: true,
      sourceLedgerOperatorReadinessForbiddenCommandQuarantineRequired: true,
      sourceLedgerOperatorReadinessSafeSubmissionFileIdentitiesRequired: true,
      sourceLedgerOperatorReadinessClosureReviewDecisionRequired: true,
      sourceLedgerOwnerEvidenceClosureContractRequired: true,
      sourceLedgerDocPointerOperatorExecutionPackMirrorsRequired: true,
      sourceLedgerCompletionGuardMirrorsOwnerEvidenceSummary: true,
      sourceLedgerCanonicalPathBound: true,
      sourceLedgerStillIncomplete: true,
      canonicalOpenGateSet: true,
      actionCountMatchesOpenGateCount: true,
      actionIdSetMatchesOpenGateSet: true,
      everyOpenGateHasActionProfile: true,
      everyActionMatchesRequiredFlags: true,
      everyActionHasSafePreflight: true,
      actionSafePreflightCommandIdentitiesCurrent: true,
      explicitConsentBoundariesRecorded: true,
      actionDefaultForbiddenCommandIdentitiesCurrent: true,
      noActionClaimsCompletion: true
    },
    actions: REQUIRED_OWNER_ACTION_IDS.map(ownerActionId => {
      const requirement = OWNER_EVIDENCE_ACTION_COVERAGE_REQUIREMENTS[ownerActionId]
      return {
        id: requirement.gateId,
        requiresAdministrator: requirement.environmentRequirements.administrator,
        requiresVisibleTerminal: requirement.environmentRequirements.visibleTerminalAuthorized,
        requiresPnpmDev: requirement.environmentRequirements.pnpmDevAuthorized,
        requiresAuthBackedCli: requirement.environmentRequirements.authBackedCli,
        requiresManualRecording: requirement.environmentRequirements.manualRecording,
        requiresMultiHostMatrix: requirement.environmentRequirements.multiHostMatrix
      }
    }),
    selfTest: {
      caseCount: MIN_ACTION_DOSSIER_SELF_TEST_CASE_COUNT,
      failedCaseCount: 0
    }
  }
}

function completionAuditSuiteChildFixture() {
  return {
    schemaVersion: 'devhub-r9-completion-audit-v1',
    proofKind: 'r9-completion-audit',
    allPassed: true,
    latestLedger: {
      path: CURRENT_DOC_POINTER_SYNC_CHAIN.readinessRefresh,
      expectedPath: CURRENT_DOC_POINTER_SYNC_CHAIN.readinessRefresh,
      selectionStrategy: CURRENT_READINESS_REFRESH_SELECTION_STRATEGY,
      readyToClaimR9Complete: false,
      completionGuard: {
        openGateCount: 7,
        openGateIds: [...REQUIRED_OPEN_GATES],
        acceptedSubmissionCount: 0,
        schemaAcceptedSubmissionCount: 0,
        blockedSubmissionCount: 0,
        reviewRejectedSubmissionCount: 0,
        rejectedSubmissionCount: 0,
        missingOwnerActionCount: 7,
        closureReadyOwnerActionCount: 0,
        closureReadyOwnerActionIds: [],
        closureReadyGateCount: 0,
        closureReadyGateIds: []
      },
      selfTest: {
        caseCount: MIN_READINESS_SELF_TEST_CASE_COUNT,
        failedCaseCount: 0
      }
    },
    latestActionDossier: {
      path: CURRENT_DOC_POINTER_SYNC_CHAIN.actionDossier,
      expectedPath: CURRENT_DOC_POINTER_SYNC_CHAIN.actionDossier,
      selectionStrategy: CURRENT_ACTION_DOSSIER_SELECTION_STRATEGY,
      sourceLedger: {
        path: CURRENT_DOC_POINTER_SYNC_CHAIN.readinessRefresh,
        openGateCount: 7
      },
      selfTest: {
        caseCount: MIN_ACTION_DOSSIER_SELF_TEST_CASE_COUNT,
        failedCaseCount: 0
      }
    },
    assertions: {
      latestLedgerFound: true,
      latestActionDossierFound: true,
      latestLedgerSelectionStrategyBound: true,
      latestActionDossierSelectionStrategyBound: true,
      latestLedgerCanonicalPathBound: true,
      latestActionDossierCanonicalPathBound: true,
      latestActionDossierSourceLedgerCanonicalPathBound: true,
      latestLedgerSelfTestPassed: true,
      latestLedgerHasCoverageAwareOwnerEvidence: true,
      latestLedgerHasSemanticOwnerEvidence: true,
      latestLedgerHasTimestampOrderedOwnerEvidence: true,
      latestLedgerHasCurrentRevisionOwnerEvidence: true,
      latestLedgerHasPlannedOwnerEvidenceFileIdentities: true,
      latestLedgerHasOperatorReadinessTemplateBindings: true,
      latestLedgerHasOperatorReadinessSemanticRules: true,
      latestLedgerHasOperatorReadinessForbiddenCommandQuarantine: true,
      latestLedgerHasOperatorReadinessSafeSubmissionFileIdentities: true,
      latestLedgerHasOperatorReadinessClosureReviewDecision: true,
      latestLedgerHasOwnerEvidenceClosureContract: true,
      latestLedgerHasDocPointerOperatorExecutionPackMirrors: true,
      latestLedgerCompletionGuardMirrorsOwnerEvidenceSummary: true,
      ledgerRejectsCompletion: true,
      canonicalOpenGateSet: true,
      everyOpenGateIsProductOpen: true,
      everyClosedMachineGateHasEvidence: true,
      actionDossierMatchesOpenGateSet: true,
      actionDossierSourceStillIncomplete: true,
      actionDossierSelfTestPassed: true,
      actionDossierRequiresCompletionGuardOwnerEvidenceMirror: true,
      actionDossierRequiresPlannedOwnerEvidenceFileIdentities: true,
      actionDossierRequiresOperatorReadinessTemplateBindings: true,
      actionDossierRequiresOperatorReadinessSemanticRules: true,
      actionDossierRequiresOperatorReadinessForbiddenCommandQuarantine: true,
      actionDossierRequiresOperatorReadinessSafeSubmissionFileIdentities: true,
      actionDossierRequiresOperatorReadinessClosureReviewDecision: true,
      actionDossierRequiresOwnerEvidenceClosureContract: true,
      actionDossierRequiresDocPointerOperatorExecutionPackMirrors: true,
      actionFlagsMatchRequiredExternalConditions: true,
      sensitiveActionsCarryForbiddenCommands: true,
      actionDossierRequiresActionForbiddenCommandIdentities: true,
      actionDossierDefaultForbiddenCommandIdentitiesCurrent: true,
      noActionClaimsCompletion: true
    },
    selfTest: {
      caseCount: MIN_COMPLETION_AUDIT_SELF_TEST_CASE_COUNT,
      failedCaseCount: 0
    }
  }
}

function ownerEvidenceSubmissionsSuiteChildFixture() {
  const direct = ownerEvidenceSubmissionsFixture()
  return {
    ...direct,
    coverage: {
      rowCount: direct.coverageMatrix.length,
      allRequiredKindsSubmittedOwnerActionIds: [...direct.submissionSummary.allRequiredKindsSubmittedOwnerActionIds],
      missingRequiredEvidenceOwnerActionIds: [...direct.submissionSummary.missingRequiredEvidenceOwnerActionIds],
      rows: direct.coverageMatrix.map(row => ({
        ownerActionId: row.ownerActionId,
        gateId: row.gateId,
        status: row.status,
        productGateClosed: row.productGateClosed,
        acceptedRawEvidenceKinds: [...row.acceptedRawEvidenceKinds],
        missingRawEvidenceKinds: [...row.missingRawEvidenceKinds]
      }))
    }
  }
}

function ownerEvidenceTemplatePath(ownerActionId, rawEvidenceKind) {
  return `${CURRENT_DOC_POINTER_SYNC_CHAIN.templatePackDir}/${ownerActionId.toLowerCase()}-${rawEvidenceKind}.template.json`
}

function selfTestTemplateMtime(templateIndex) {
  return `2026-06-09T01:${String(templateIndex).padStart(2, '0')}:00.000Z`
}

function selfTestTemplateContent(row, rawEvidenceKind) {
  return `${JSON.stringify({
    schemaVersion: 'devhub-r9-owner-evidence-submission-template-v1',
    templateOnly: true,
    doNotSubmitAsEvidence: true,
    generatedFor: 'r9-owner-evidence-submissions',
    submission: {
      schemaVersion: 'devhub-r9-owner-evidence-submission-v1',
      ownerActionId: row.ownerActionId,
      gateId: row.gateId,
      rawEvidenceKind,
      claim: {
        readyToClaimR9Complete: false,
        productGateClosed: false
      }
    },
    rawEvidence: {
      schemaVersion: 'devhub-r9-owner-raw-evidence-v1',
      ownerActionId: row.ownerActionId,
      gateId: row.gateId,
      rawEvidenceKind,
      observations: Object.fromEntries((row.requiredObservationKeysByKind?.[rawEvidenceKind] ?? []).map(key => [key, '<real observed value>']))
    },
    reviewGuidance: {
      templateOnly: true,
      doNotSubmitAsEvidence: true,
      ownerActionId: row.ownerActionId,
      gateId: row.gateId,
      rawEvidenceKind,
      requiredObservationKeys: row.requiredObservationKeysByKind?.[rawEvidenceKind] ?? [],
      requiredSemanticRules: REQUIRED_RAW_SEMANTIC_RULES_BY_KIND[rawEvidenceKind] ?? [],
      forbiddenWrapperFields: ['gateSpecific']
    }
  }, null, 2)}\n`
}

function selfTestTemplateBinding(row, rawEvidenceKind, templateIndex) {
  const path = ownerEvidenceTemplatePath(row.ownerActionId, rawEvidenceKind)
  const content = selfTestTemplateContent(row, rawEvidenceKind)
  return {
    fileName: fileNameForRelativePath(path),
    path,
    sha256: createHash('sha256').update(content).digest('hex'),
    sizeBytes: Buffer.byteLength(content, 'utf8'),
    mtime: selfTestTemplateMtime(templateIndex),
    schemaVersion: 'devhub-r9-owner-evidence-submission-template-v1',
    templateOnly: true,
    doNotSubmitAsEvidence: true
  }
}

function ownerEvidenceOperatorReadinessFixture() {
  const currentRevision = {
    required: true,
    sourceArtifact: CURRENT_DOC_POINTER_SYNC_CHAIN.currentIncomingOwnerEvidence,
    available: true,
    branch: 'r9/0602-impl',
    commit: 'a'.repeat(40)
  }
  let templateBindingIndex = 0
  const templateBindingFor = (row, kind) => {
    templateBindingIndex += 1
    return selfTestTemplateBinding(row, kind, templateBindingIndex)
  }
  const operatorPlan = ownerEvidenceCoverageMatrixFixture().map((row, index) => {
    const requiredTemplateFileBindings = Object.fromEntries(row.requiredRawEvidenceKinds.map(kind => [
      kind,
      [templateBindingFor(row, kind)]
    ]))
    return {
      order: index + 1,
      gateId: row.gateId,
      ownerActionId: row.ownerActionId,
      status: row.status,
      productGateClosed: false,
      requiredRawEvidenceKinds: row.requiredRawEvidenceKinds,
      acceptedRawEvidenceKinds: [],
      missingRawEvidenceKinds: row.missingRawEvidenceKinds,
      requiredTemplateFiles: Object.fromEntries(row.requiredRawEvidenceKinds.map(kind => [
        kind,
        requiredTemplateFileBindings[kind].map(binding => binding.path)
      ])),
      requiredTemplateFileBindings,
      requiredObservationKeysByKind: row.requiredObservationKeysByKind,
      requiredSemanticRulesByKind: Object.fromEntries(row.requiredRawEvidenceKinds.map(kind => [
        kind,
        REQUIRED_RAW_SEMANTIC_RULES_BY_KIND[kind] ?? []
      ])),
      missingTemplateKinds: [],
      environmentRequirements: row.environmentRequirements,
      actionDossier: {
        requiredCondition: `Required condition for ${row.ownerActionId}`,
        safePreflightCommand: CURRENT_OPERATOR_SAFE_PREFLIGHT_COMMANDS_BY_ACTION[row.ownerActionId],
        nextEvidenceCommand: `pnpm verify:owner-action-${index + 1}`,
        defaultForbiddenCommands: CURRENT_OPERATOR_DEFAULT_FORBIDDEN_COMMANDS_BY_ACTION[row.ownerActionId] ?? [],
        currentBoundary: `Current non-closure boundary for ${row.ownerActionId}.`
      }
    }
  })
  const reviewChecklist = OPERATOR_REVIEW_CHECKLIST_IDS.map((id, index) => ({
    id,
    required: true,
    description: `Review checklist item ${index + 1}`,
    submissionVerifierCommand: OWNER_EVIDENCE_SUBMISSION_VERIFIER_COMMAND
  }))
  const reviewChecklistForRow = row => reviewChecklist.map(item => ({
    ...item,
    ownerActionId: row.ownerActionId,
    gateId: row.gateId
  }))
  const submissionPacketForRow = row => ({
    packetKind: OPERATOR_SUBMISSION_PACKET_KIND,
    packetId: row.ownerActionId,
    scaffoldOnly: true,
    destinationDirectory: OWNER_EVIDENCE_INCOMING_DIR,
    gateId: row.gateId,
    ownerActionId: row.ownerActionId,
    requiredRawEvidenceKinds: row.requiredRawEvidenceKinds,
    evidenceFiles: row.requiredRawEvidenceKinds.map(kind => ({
      rawEvidenceKind: kind,
      rawEvidenceFileName: `${row.ownerActionId}.${kind}.raw-evidence.json`,
      submissionWrapperFileName: `${row.ownerActionId}.${kind}.submission.json`,
      templatePaths: row.requiredTemplateFiles[kind],
      templateFileBindings: row.requiredTemplateFileBindings[kind],
      rawEvidenceSchemaVersion: 'devhub-r9-owner-raw-evidence-v1',
      submissionSchemaVersion: 'devhub-r9-owner-evidence-submission-v1',
      requiredObservationKeys: row.requiredObservationKeysByKind[kind],
      requiredSemanticRules: row.requiredSemanticRulesByKind[kind],
      requiredWrapperBindings: [
        'rawEvidenceSha256',
        'rawEvidenceSizeBytes',
        'rawEvidenceMtime',
        'rawEvidencePath'
      ],
      requiredTimestampOrder: REQUIRED_OPERATOR_PACKET_TIMESTAMP_ORDER
    })),
    actionDossierContext: {
      requiredCondition: row.actionDossier.requiredCondition,
      currentBoundary: row.actionDossier.currentBoundary
    },
    environmentRequirements: row.environmentRequirements,
    commands: {
      safePreflightCommand: row.actionDossier.safePreflightCommand,
      nextEvidenceCommand: row.actionDossier.nextEvidenceCommand,
      submissionVerifierCommand: OWNER_EVIDENCE_SUBMISSION_VERIFIER_COMMAND,
      defaultForbiddenCommands: row.actionDossier.defaultForbiddenCommands,
      forbiddenCommandPolicy: OPERATOR_FORBIDDEN_COMMAND_POLICY
    },
    reviewChecklistIds: [...OPERATOR_REVIEW_CHECKLIST_IDS],
    currentRevision,
    closureBoundary: operatorClosureBoundaryFor(row)
  })
  const executionPack = {
    purpose: 'operator-owner-evidence-collection-and-submission-review',
    submissionDirectory: OWNER_EVIDENCE_INCOMING_DIR,
    submissionVerifierCommand: OWNER_EVIDENCE_SUBMISSION_VERIFIER_COMMAND,
    reviewChecklist,
    requiredSchemas: {
      submission: 'devhub-r9-owner-evidence-submission-v1',
      rawEvidence: 'devhub-r9-owner-raw-evidence-v1'
    },
    currentRevision,
    closureBoundary: operatorClosureBoundaryFor(null),
    submissionPackets: operatorPlan.map(row => submissionPacketForRow(row)),
    rows: operatorPlan.map(row => ({
      order: row.order,
      gateId: row.gateId,
      ownerActionId: row.ownerActionId,
      status: row.status,
      productGateClosed: false,
      requiredRawEvidenceKinds: row.requiredRawEvidenceKinds,
      missingRawEvidenceKinds: row.missingRawEvidenceKinds,
      requiredTemplateFiles: row.requiredTemplateFiles,
      requiredTemplateFileBindings: row.requiredTemplateFileBindings,
      requiredObservationKeysByKind: row.requiredObservationKeysByKind,
      requiredSemanticRulesByKind: row.requiredSemanticRulesByKind,
      actionDossierContext: {
        requiredCondition: row.actionDossier.requiredCondition,
        currentBoundary: row.actionDossier.currentBoundary
      },
      environmentRequirements: row.environmentRequirements,
      reviewChecklist: reviewChecklistForRow(row),
      commands: {
        safePreflightCommand: row.actionDossier.safePreflightCommand,
        nextEvidenceCommand: row.actionDossier.nextEvidenceCommand,
        submissionVerifierCommand: OWNER_EVIDENCE_SUBMISSION_VERIFIER_COMMAND,
        defaultForbiddenCommands: row.actionDossier.defaultForbiddenCommands,
        forbiddenCommandPolicy: OPERATOR_FORBIDDEN_COMMAND_POLICY
      },
      submissionPacket: submissionPacketForRow(row),
      currentRevision,
      requiredSchemas: {
        submission: 'devhub-r9-owner-evidence-submission-v1',
        rawEvidence: 'devhub-r9-owner-raw-evidence-v1'
      },
      closureBoundary: operatorClosureBoundaryFor(row)
    }))
  }

  return {
    schemaVersion: 'devhub-r9-owner-evidence-operator-readiness-v1',
    proofKind: 'r9-owner-evidence-operator-readiness',
    allPassed: true,
    currentEvidence: {
      openGateCount: 7,
      ownerActionCount: 7,
      requiredRawEvidenceKindCount: 8
    },
    summary: {
      openGateCount: 7,
      ownerActionCount: 7,
      requiredRawEvidenceKindCount: 8,
      templateFileCount: 8,
      executionPackRowCount: 7,
      reviewChecklistItemCount: OPERATOR_REVIEW_CHECKLIST_ITEM_COUNT,
      executionPackRowsWithReviewChecklist: 7,
      submissionPacketCount: OPERATOR_SUBMISSION_PACKET_COUNT,
      submissionPacketFileCount: OPERATOR_SUBMISSION_PACKET_FILE_COUNT,
      submissionPacketTemplateBindingCount: OPERATOR_SUBMISSION_PACKET_TEMPLATE_BINDING_COUNT,
      submissionPacketUniqueFileNameCount: OPERATOR_SUBMISSION_PACKET_FILE_COUNT * 2,
      executionPackRowsWithSafeSubmissionFileIdentities: 7,
      submissionPacketsWithSafeFileIdentities: 7,
      executionPackRowsWithSubmissionPacketPlan: 7,
      executionPackRowsWithForbiddenCommandQuarantine: 7,
      submissionPacketsWithForbiddenCommandQuarantine: 7,
      executionPackRowsWithNoWindowSafePreflight: 7,
      submissionPacketsWithNoWindowSafePreflight: 7,
      operatorPlanRowsWithCurrentSafePreflightCommandIdentities: 7,
      executionPackRowsWithCurrentSafePreflightCommandIdentities: 7,
      submissionPacketsWithCurrentSafePreflightCommandIdentities: 7,
      operatorPlanRowsWithCurrentDefaultForbiddenCommandIdentities: 7,
      executionPackRowsWithCurrentDefaultForbiddenCommandIdentities: 7,
      submissionPacketsWithCurrentDefaultForbiddenCommandIdentities: 7,
      executionPackRowsWithTemplateBoundSubmissionPackets: 7,
      executionPackRowsWithActionDossierContext: 7,
      submissionPacketsWithActionDossierContext: 7,
      executionPackRowsWithClosureReviewDecisionBoundary: 7,
      submissionPacketsWithClosureReviewDecisionBoundary: 7,
      closureReviewDecisionFileCount: 7,
      closureReviewDecisionUniqueFileNameCount: 7,
      executionPackRowsWithSafeClosureReviewDecisionFileIdentity: 7,
      submissionPacketsWithSafeClosureReviewDecisionFileIdentity: 7,
      requiredRawEvidenceSemanticRuleCount: OPERATOR_REQUIRED_SEMANTIC_RULE_COUNT,
      executionPackRowsWithSemanticReviewRules: 7,
      submissionPacketsWithSemanticReviewRules: 7,
      executionPackRowsWithPortableBoundArtifactPathRules: 7,
      submissionPacketsWithPortableBoundArtifactPathRules: 7,
      acceptedSubmissionCount: 0,
      missingRequiredEvidenceOwnerActionIds: REQUIRED_OWNER_ACTION_IDS,
      actionsReadyForSubmission: 7,
      actionsWithAcceptedEvidence: 0
    },
    operatorPlan,
    executionPack,
    assertions: {
      actionDossierCurrentAndPassed: true,
      ownerEvidenceCurrentAndPassed: true,
      finalReadinessStillRejectsCompletion: true,
      templatePackProofIsScaffoldingOnly: true,
      templatePackCoversEveryRequiredKind: true,
      actionDossierRequiresActionSafePreflightCommandIdentities: true,
      actionDossierRequiresActionForbiddenCommandIdentities: true,
      operatorPlanCoversEveryOpenGate: true,
      operatorPlanHasSafePreflightForEveryAction: true,
      operatorPlanPreservesDefaultForbiddenCommands: true,
      operatorPlanSafePreflightCommandIdentitiesCurrent: true,
      operatorPlanDefaultForbiddenCommandIdentitiesCurrent: true,
      operatorPlanKeepsGateClosureFalse: true,
      environmentRequirementsMatchCanonicalContract: true,
      allMissingKindsHaveTemplatePaths: true,
      executionPackCoversEveryOwnerAction: true,
      executionPackHasSubmissionVerifierForEveryAction: true,
      executionPackRequiresCurrentRevisionForEveryAction: true,
      executionPackPreservesNonClosureBoundary: true,
      executionPackIncludesRawEvidenceReviewContract: true,
      executionPackIncludesRawEvidenceSemanticReviewRules: true,
      executionPackIncludesPortableBoundArtifactPathRules: true,
      executionPackIncludesSubmissionReviewChecklist: true,
      executionPackIncludesSubmissionPacketPlan: true,
      executionPackUsesSafeSubmissionFileIdentities: true,
      executionPackQuarantinesDefaultForbiddenCommands: true,
      executionPackSafePreflightCommandsNoWindowOnly: true,
      executionPackUsesCurrentSafePreflightCommandIdentities: true,
      executionPackBindsSubmissionPacketsToTemplateFiles: true,
      executionPackBindsActionDossierContext: true,
      executionPackRequiresIndependentClosureReviewDecision: true,
      executionPackUsesSafeClosureReviewDecisionFileIdentities: true,
      currentIncomingEvidenceIsNotTemplatePackProof: true
    },
    selfTest: {
      caseCount: MIN_OPERATOR_READINESS_SELF_TEST_CASE_COUNT,
      failedCaseCount: 0
    }
  }
}

function openGateContractSyncFixture() {
  const closureState = ownerEvidenceClosureState(
    ownerEvidenceSubmissionsFixture(),
    OWNER_EVIDENCE_ACTION_COVERAGE_REQUIREMENTS
  )
  return {
    schemaVersion: 'devhub-r9-open-gate-contract-sync-proof-v1',
    proofKind: 'r9-open-gate-contract-sync',
    allPassed: true,
    currentContract: {
      ...closureState,
      ownerActionCount: 7,
      rawEvidenceKindCount: 8,
      closedMachineGateCount: CURRENT_CLOSED_MACHINE_GATE_COUNT,
      noWindowProofCountPerRound: REQUIRED_NO_WINDOW_PROOF_COUNT_PER_ROUND,
      noWindowTotalProofRuns: REQUIRED_NO_WINDOW_TOTAL_PROOF_RUNS,
      docPointerSelfTestCaseCount: CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT,
      docPointerCheckedDocumentCount: CURRENT_DOC_POINTER_CHECKED_DOCUMENT_COUNT,
      docPointerCheckedDocumentIds: [...CURRENT_DOC_POINTER_CHECKED_DOCUMENT_IDS],
      docPointerCheckedArtifactCount: CURRENT_DOC_POINTER_CHECKED_ARTIFACT_COUNT,
      docPointerCheckedArtifactIds: [...CURRENT_DOC_POINTER_CHECKED_ARTIFACT_IDS],
      docPointerPromptCurrentStatusPointersCurrent: true,
      docPointerPromptCurrentStatusPointerDocumentIds: [...CURRENT_PROMPT_STATUS_POINTER_DOCUMENT_IDS],
      docPointerPromptCurrentStatusPointerDocumentCount: CURRENT_PROMPT_STATUS_POINTER_DOCUMENT_IDS.length,
    },
    sourceValidation: {
      passed: true
    },
    artifactValidation: {
      passed: true
    },
    assertions: {
      sourceContractTokensPresent: true,
      ownerEvidenceCoverageMatchesCanonicalContract: true,
      actionDossierMatchesCanonicalContract: true,
      readinessOpenGateSetMatchesCanonicalContract: true,
      completionAuditMatchesCanonicalContract: true,
      noWindowCommandSafetyKnowsContractSync: true,
      noWindowCommandSafetyKnowsOperatorReadiness: true,
      noWindowSuiteSourceIncludesContractSync: true,
      noWindowSuiteSourceIncludesOperatorReadiness: true,
      docPointerSyncMatchesCanonicalContract: true,
      docPointerSyncPromptCurrentStatusPointersCurrent: true,
      completionStillRejected: true,
      ownerEvidenceClosureReviewContractCurrent: true,
      ownerEvidenceDoesNotCloseProductGates: true
    },
    selfTest: {
      caseCount: CURRENT_OPEN_GATE_CONTRACT_SYNC_SELF_TEST_CASE_COUNT,
      failedCaseCount: 0
    }
  }
}

function taskmgrComparableColumnsFixture(sampledRowCount = 1000) {
  return {
    requiredColumns: [...CURRENT_TASKMGR_REQUIRED_COMPARABLE_COLUMNS],
    sampledRowCount,
    rowsWithComparableColumns: sampledRowCount,
    missingColumnRowCount: 0,
    missingColumnRows: [],
    cpuPercentRange: { min: 0, max: 8.5 },
    memoryMbRange: { min: 1, max: 2048 },
    cpuSampleWindowMs: CURRENT_TASKMGR_MIN_CPU_SAMPLE_WINDOW_MS,
    positiveCpuRowCount: 12,
    currentProcessCpuPercent: 0.5
  }
}

function baseSelfTestArtifacts() {
  const ownerEvidenceSubmissions = ownerEvidenceSubmissionsFixture()
  const closureState = ownerEvidenceClosureState(
    ownerEvidenceSubmissions,
    OWNER_EVIDENCE_ACTION_COVERAGE_REQUIREMENTS
  )
  const zeroEgressIntervals = [{
    processId: 100,
    startAt: '2026-06-08T00:00:00.000Z',
    endAt: '2026-06-08T00:01:00.000Z',
    source: 'self-test'
  }]
  const zeroEgressWfpTrace = (processId, nonLoopbackOutboundEventCount, durationSeconds = 2) => ({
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
      required: nonLoopbackOutboundEventCount > 0,
      minimumPidMatchedEventCount: nonLoopbackOutboundEventCount > 0 ? 1 : 0,
      timeoutMs: nonLoopbackOutboundEventCount > 0 ? 20_000 : 0,
      pollIntervalMs: 500, attemptCount: 1, observedPidMatchedEventCount: nonLoopbackOutboundEventCount,
      conditionSatisfied: nonLoopbackOutboundEventCount > 0 ? true : null,
      startedAt: '2026-06-08T00:02:00.000Z', endedAt: '2026-06-08T00:02:00.001Z', elapsedMs: 1
    },
    foreignProcessEventCount: 0, unattributedEventCount: 0, unclassifiedTargetEventCount: 0,
    provider: ZERO_EGRESS_WFP_PROVIDER,
    eventIds: [...ZERO_EGRESS_WFP_EVENT_IDS],
    attributionMethod: 'event-data-process-id-and-time-window',
    authoritativeProcessAttribution: true,
    processIds: [processId],
    attributionIntervals: [{
      processId,
      startAt: '2026-06-08T00:00:00.000Z',
      endAt: new Date(Date.parse('2026-06-08T00:00:00.000Z') + durationSeconds * 1000).toISOString(),
      source: 'self-test'
    }],
    startedAt: '2026-06-08T00:00:00.000Z',
    endedAt: new Date(Date.parse('2026-06-08T00:00:00.000Z') + durationSeconds * 1000).toISOString(),
    scannedEventCount: nonLoopbackOutboundEventCount,
    pidMatchedEventCount: nonLoopbackOutboundEventCount,
    temporalExcludedEventCount: 0,
    eventCount: nonLoopbackOutboundEventCount,
    outboundEventCount: nonLoopbackOutboundEventCount,
    inboundEventCount: 0,
    unclassifiedDirectionEventCount: 0,
    nonLoopbackOutboundEventCount,
    loopbackOrUnspecifiedOutboundEventCount: 0,
    unclassifiedOutboundEventCount: 0,
    collectorPassed: true
  })
  const zeroEgressPositiveControl = {
    passed: true,
    authoritativeProcessAttribution: true,
    attributionMethod: 'event-data-process-id-and-time-window',
    tcpIpDiagnosticPassed: true,
    filteredProcessId: 200,
    trafficProcessId: 200,
    expectedMinimumNonLoopbackOutboundEventCount: 1,
    wfpTrace: zeroEgressWfpTrace(200, 1)
  }
  const zeroEgressNegativeControl = {
    passed: true,
    authoritativeProcessAttribution: true,
    attributionMethod: 'event-data-process-id-and-time-window',
    tcpIpDiagnosticPassed: true,
    filteredProcessId: 201,
    trafficProcessId: 202,
    expectedNonLoopbackOutboundEventCount: 0,
    wfpTrace: zeroEgressWfpTrace(201, 0),
    trafficWfpTrace: zeroEgressWfpTrace(202, 1)
  }
  const zeroEgressProcessTree = {
    schemaVersion: 'devhub-zero-egress-process-lineage-v2',
    passed: true,
    stable: true,
    lineageProcessIds: [100],
    sampleRowsValid: true,
    sampledProcessIdsCoveredByLineage: true,
    rootIdentityStable: true,
    nonLineagePidReuseDetected: false,
    nonLineagePidReuseCount: 0,
    nonLineagePidReuseEvents: [],
    crossLineagePidReuseSafelyBounded: true,
    temporalAttributionRequired: true,
    temporalAttributionIntervalsValid: true,
    temporalAttributionIntervalCount: zeroEgressIntervals.length,
    temporalAttributionIntervals: zeroEgressIntervals,
    sampledIdentityCoverageValid: true
  }
  const zeroEgressTargetWfpTrace = {
    ...zeroEgressWfpTrace(100, 0, 60),
    attributionIntervals: zeroEgressIntervals,
    measurementStartedAt: '2026-06-08T00:00:00.000Z',
    measurementEndedAt: '2026-06-08T00:01:00.000Z',
    measurementDurationSeconds: 60,
    passed: true
  }
  const zeroEgressAuditSnapshot = (setting, label) => ({
    setting,
    artifactPath: `wfp-audit-policy-self-test-${label}.csv`,
    artifactSizeBytes: 64,
    artifactSha256: 'a'.repeat(64)
  })
  const fixtures = {
    requestContinuePolicy: {
      schemaVersion: 'devhub-request-continue-policy-proof-v1',
      proofKind: 'machine-policy-proof',
      allPassed: true,
      cases: Array.from({ length: 14 }, (_, index) => ({
        name: `request-continue-policy-case-${index + 1}`,
        passed: true
      }))
    },
    startupNoFalseComplete: startupNoFalseCompleteFixture(),
    visibleTerminalConsent: visibleTerminalConsentFixture(),
    taskmgrParity: {
      schemaVersion: 'devhub-taskmgr-parity-proof-v1',
      proofKind: 'live-no-window-os-parity-proof',
      allPassed: true,
      summary: {
        independentProcessCount: 1001,
        independentProcessSource: 'tasklist',
        tasklistCount: 1001,
        tasklistError: null,
        allModeCount: 1000,
        devModeCount: 100,
        allModeRawProcessEnumeration: {
          source: 'cim',
          processCount: 1000,
          capturedAt: 1781695798988
        },
        devModeRawProcessEnumeration: {
          source: 'cache',
          cachedSource: 'cim',
          processCount: 1000,
          capturedAt: 1781695798988,
          cacheAgeMs: 1203
        },
        memoryBestReferenceDelta: 0.05,
        memoryBestReferenceSource: 'node-os:before',
        taskManagerComparableColumns: taskmgrComparableColumnsFixture()
      },
      assertions: {
        independentProcessReferenceLive: true,
        independentProcessReferenceSourceAllowed: true,
        allProcessReachable: true,
        devModeStrictSubset: true,
        rawProcessSourceObservable: true,
        rawProcessSourceAllowed: true,
        rawProcessSnapshotReuseObservable: true,
        memoryWithinTolerance: true,
        memoryDerivesUsedFromAvailableWhenAvailablePresent: true,
        taskManagerComparableColumnsPresent: true,
        taskManagerComparableProcessCountPositive: true,
        taskManagerCpuActivityObserved: true
      }
    },
    zeroEgressReadiness: {
      schemaVersion: 'devhub-zero-egress-readiness-proof-v1',
      proofKind: 'zero-egress-readiness-proof',
      allPassed: true,
      environmentReadyForCapture: false,
      captureGatePassed: null,
      child: {
        status: 2,
        report: {
          schemaVersion: 'devhub-zero-egress-preflight-v1',
          proofKind: 'zero-egress-capture-preflight',
          allPassed: false,
          passed: false,
          blocked: true,
          ready: false,
          windows: true,
          pktmonAvailable: true,
          administrator: { isAdministrator: false }
        }
      }
    },
    zeroEgressPreflight: {
      schemaVersion: 'devhub-zero-egress-preflight-v1',
      proofKind: 'zero-egress-capture-preflight',
      allPassed: false,
      passed: false,
      blocked: true,
      ready: false,
      preflight: {
        windows: true,
        pktmonAvailable: true,
        administrator: { isAdministrator: false },
        ready: false
      }
    },
    zeroEgressBlockedCapture: {
      schemaVersion: 'devhub-zero-egress-capture-v1',
      proofKind: 'zero-egress-capture',
      allPassed: false,
      appScopedPassed: false,
      blocked: true,
      passed: false,
      durationSeconds: 1,
      command: null,
      preflight: {
        windows: true,
        pktmonAvailable: true,
        administrator: { isAdministrator: false },
        ready: false
      }
    },
    zeroEgressPassingCapture: {
      schemaVersion: 'devhub-zero-egress-capture-v1',
      proofKind: 'zero-egress-capture',
      allPassed: true,
      appScopedPassed: true,
      blocked: false,
      passed: true,
      durationSeconds: 60,
      command: 'pnpm dev',
      packetCount: 0,
      preflight: {
        windows: true,
        pktmonAvailable: true,
        netshAvailable: true,
        logmanAvailable: true,
        tracerptAvailable: true,
        auditpolAvailable: true,
        administrator: { isAdministrator: true },
        ready: true
      },
      target: {
        spawnError: null,
        aliveAtEnd: true
      },
      processNetwork: {
        errors: [],
        nonLoopbackEndpointCount: 0,
        nonLoopbackEndpoints: [],
        processIds: [100],
        sampleCount: 2
      },
      processEtw: {
        schemaVersion: 'devhub-zero-egress-process-etw-v4',
        passed: true,
        diagnosticOnly: true,
        authoritativeProcessAttribution: false,
        attributionLimitation: 'TCP/IP event-header PID is diagnostic only.',
        positiveControl: zeroEgressPositiveControl,
        negativeControl: zeroEgressNegativeControl,
        targetTrace: {
          schemaVersion: 'devhub-temporal-lineage-filtered-tcpip-etw-trace-v3',
          sessionName: 'DevHubR9ZeroEgress-self-test-target',
          namedSessionIsolation: true,
          statusProbe: 'logman query -ets',
          passed: true,
          collectorPassed: true,
          diagnosticOnly: true,
          authoritativeProcessAttribution: false,
          attributionLimitation: 'TCP/IP event-header PID is diagnostic only.',
          startedAt: '2026-06-08T00:00:00.000Z',
          endedAt: '2026-06-08T00:01:00.000Z',
          measurementStartedAt: '2026-06-08T00:00:00.000Z',
          measurementEndedAt: '2026-06-08T00:01:00.000Z',
          measurementDurationSeconds: 60,
          eventCount: 0,
          pidMatchedEventCount: 0,
          temporalExcludedEventCount: 0,
          nonLoopbackEventCount: 0,
          providerFilter: {
            processIdFilterEnabled: false,
            processIds: []
          },
          postExportAttribution: {
            method: 'event-header-process-id-and-time-window',
            temporalIntervalsRequired: true,
            processIds: [100],
            intervals: zeroEgressIntervals
          },
          eventStreamReader: 'System.Diagnostics.Eventing.Reader.EventLogReader',
          etlBelowSafeSizeLimit: true
        },
        processTree: zeroEgressProcessTree
      },
      processWfp: {
        schemaVersion: 'devhub-zero-egress-process-wfp-audit-v2',
        coverageScope: 'selected-security-connection-audit-records',
        providerDeliveryComplete: false,
        completeTrafficCoverage: false,
        limitedObservationPassed: true,
        // Claimed full-pass flags below must not upgrade the selected-only source.
        passed: true,
        provider: ZERO_EGRESS_WFP_PROVIDER,
        eventIds: [...ZERO_EGRESS_WFP_EVENT_IDS],
        attributionMethod: 'event-data-process-id-and-time-window',
        authoritativeProcessAttribution: true,
        positiveControl: zeroEgressPositiveControl,
        negativeControl: zeroEgressNegativeControl,
        targetTrace: zeroEgressTargetWfpTrace,
        processTree: zeroEgressProcessTree
      },
      wfpAuditPolicy: {
        schemaVersion: 'devhub-wfp-audit-policy-lifecycle-v1',
        subcategoryGuid: ZERO_EGRESS_WFP_AUDIT_SUBCATEGORY_GUID,
        ownerProcessId: 300,
        originalSetting: 0,
        enabledSetting: 3,
        originalSnapshot: zeroEgressAuditSnapshot(0, 'original'),
        enabledSnapshot: zeroEgressAuditSnapshot(3, 'enabled'),
        enableVerified: true,
        beforeRestoreSnapshot: zeroEgressAuditSnapshot(3, 'before-restore'),
        restoredSnapshot: zeroEgressAuditSnapshot(0, 'restored'),
        restoreApplied: true,
        restoreVerified: true,
        concurrentPolicyChangeDetected: false,
        pendingMarkerRemoved: true
      }
    },
    noWindowSuite: validNoWindowSuite(),
    proofWrapperTimeouts: proofWrapperTimeoutFixture(),
    r9NoWindowCommandSafety: noWindowCommandSafetyFixture(),
    actionDossier: {
      schemaVersion: 'devhub-r9-open-gate-action-dossier-v1',
      proofKind: 'r9-open-gate-action-dossier',
      allPassed: true,
      sourceLedger: {
        readyToClaimR9Complete: false,
        openGateCount: 7,
        openGateIds: buildOpenGates().map(item => item.id),
        selfTest: {
          caseCount: MIN_READINESS_SELF_TEST_CASE_COUNT,
          failedCaseCount: 0
        }
      },
      actionSummary: {
        actionCount: 7
      },
      selfTest: {
        caseCount: MIN_ACTION_DOSSIER_SELF_TEST_CASE_COUNT,
        failedCaseCount: 0
      },
      assertions: {
        everyOpenGateHasActionProfile: true,
        sourceLedgerCurrentRevisionOwnerEvidenceRequired: true,
        sourceLedgerPlannedOwnerEvidenceFileIdentitiesRequired: true,
        sourceLedgerOperatorReadinessTemplateBindingsRequired: true,
        sourceLedgerOperatorReadinessSemanticRulesRequired: true,
        sourceLedgerOperatorReadinessForbiddenCommandQuarantineRequired: true,
        sourceLedgerOperatorReadinessSafeSubmissionFileIdentitiesRequired: true,
        sourceLedgerOperatorReadinessClosureReviewDecisionRequired: true,
        sourceLedgerDocPointerOperatorExecutionPackMirrorsRequired: true,
        actionDefaultForbiddenCommandIdentitiesCurrent: true,
        sourceLedgerCompletionGuardMirrorsOwnerEvidenceSummary: true,
        sourceLedgerCanonicalPathBound: true
      }
    },
    completionAudit: {
      schemaVersion: 'devhub-r9-completion-audit-v1',
      proofKind: 'r9-completion-audit',
      allPassed: true,
      latestLedger: {
        path: CURRENT_DOC_POINTER_SYNC_CHAIN.readinessRefresh,
        expectedPath: CURRENT_DOC_POINTER_SYNC_CHAIN.readinessRefresh,
        selectionStrategy: CURRENT_READINESS_REFRESH_SELECTION_STRATEGY,
        readyToClaimR9Complete: false,
        completionGuard: {
          openGateCount: 7,
          acceptedSubmissionCount: 0,
          schemaAcceptedSubmissionCount: 0,
          blockedSubmissionCount: 0,
          reviewRejectedSubmissionCount: 0,
          rejectedSubmissionCount: 0
        },
        selfTest: {
          caseCount: MIN_READINESS_SELF_TEST_CASE_COUNT,
          failedCaseCount: 0
        }
      },
      latestActionDossier: {
        path: CURRENT_DOC_POINTER_SYNC_CHAIN.actionDossier,
        expectedPath: CURRENT_DOC_POINTER_SYNC_CHAIN.actionDossier,
        selectionStrategy: CURRENT_ACTION_DOSSIER_SELECTION_STRATEGY,
        sourceLedger: {
          path: CURRENT_DOC_POINTER_SYNC_CHAIN.readinessRefresh
        },
        selfTest: {
          caseCount: MIN_ACTION_DOSSIER_SELF_TEST_CASE_COUNT,
          failedCaseCount: 0
        }
      },
      selfTest: {
        caseCount: MIN_COMPLETION_AUDIT_SELF_TEST_CASE_COUNT,
        failedCaseCount: 0
      },
      assertions: {
        latestLedgerSelfTestPassed: true,
        latestLedgerSelectionStrategyBound: true,
        latestActionDossierSelectionStrategyBound: true,
        latestLedgerCanonicalPathBound: true,
        latestActionDossierCanonicalPathBound: true,
        latestActionDossierSourceLedgerCanonicalPathBound: true,
        latestLedgerHasCurrentRevisionOwnerEvidence: true,
        latestLedgerHasPlannedOwnerEvidenceFileIdentities: true,
        latestLedgerHasOperatorReadinessTemplateBindings: true,
        latestLedgerHasOperatorReadinessSemanticRules: true,
        latestLedgerHasOperatorReadinessForbiddenCommandQuarantine: true,
        latestLedgerHasOperatorReadinessSafeSubmissionFileIdentities: true,
        latestLedgerHasOperatorReadinessClosureReviewDecision: true,
        latestLedgerHasDocPointerOperatorExecutionPackMirrors: true,
        latestLedgerCompletionGuardMirrorsOwnerEvidenceSummary: true,
        actionDossierRequiresPlannedOwnerEvidenceFileIdentities: true,
        actionDossierRequiresOperatorReadinessTemplateBindings: true,
        actionDossierRequiresOperatorReadinessSemanticRules: true,
        actionDossierRequiresOperatorReadinessForbiddenCommandQuarantine: true,
        actionDossierRequiresOperatorReadinessSafeSubmissionFileIdentities: true,
        actionDossierRequiresOperatorReadinessClosureReviewDecision: true,
        actionDossierRequiresDocPointerOperatorExecutionPackMirrors: true,
        actionDossierRequiresActionForbiddenCommandIdentities: true,
        actionDossierDefaultForbiddenCommandIdentitiesCurrent: true,
        actionDossierRequiresCompletionGuardOwnerEvidenceMirror: true,
        ledgerRejectsCompletion: true
      }
    },
    claudeCompletionReadiness: {
      schemaVersion: 'devhub-claude-completion-readiness-v1',
      proofKind: 'claude-completion-readiness',
      allPassed: true,
      completionReady: false,
      blocked: true,
      endpointProbe: {
        reachable: true,
        status: 405
      },
      directSmoke: {
        attempted: true,
        ok: false,
        timedOut: true,
        tokenObserved: false
      }
    },
    realCliReadiness: {
      schemaVersion: 'devhub-r9-real-cli-readiness-v1',
      proofKind: 'r9-real-cli-readiness',
      allPassed: true,
      allInstalled: true,
      allVersionReady: true,
      readyForLiveVersionMatrix: true,
      readyForAuthBackedLiveMatrix: false,
      tools: ['claude', 'gemini', 'codex', 'antigravity'].map(id => ({
        id,
        installed: true,
        versionReady: true,
        credentialHintPresent: true,
        blockers: [
          'auth-backed-live-output-not-proven',
          '120s-visible-terminal-readtail-not-run'
        ]
      }))
    },
    ownerEvidenceSubmissions,
    ownerEvidenceOperatorReadiness: ownerEvidenceOperatorReadinessFixture(),
    openGateContractSync: openGateContractSyncFixture(),
    docPointerSync: {
      schemaVersion: 'devhub-r9-doc-pointer-sync-proof-v1',
      proofKind: 'r9-doc-pointer-sync',
      allPassed: true,
      checkedDocuments: CURRENT_DOC_POINTER_CHECKED_DOCUMENT_COUNT,
      checkedArtifacts: CURRENT_DOC_POINTER_CHECKED_ARTIFACT_COUNT,
      currentEvidence: {
        ...CURRENT_DOC_POINTER_SYNC_CHAIN,
        ...closureState,
        closedMachineGateCount: 12,
        templateFileCount: 8,
        noWindowProofCountPerRound: REQUIRED_NO_WINDOW_PROOF_COUNT_PER_ROUND,
        noWindowTotalProofRuns: REQUIRED_NO_WINDOW_TOTAL_PROOF_RUNS,
        selfTestCases: {
          ownerEvidence: CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT,
          operatorReadiness: MIN_OPERATOR_READINESS_SELF_TEST_CASE_COUNT,
          readiness: MIN_READINESS_SELF_TEST_CASE_COUNT,
          actionDossier: MIN_ACTION_DOSSIER_SELF_TEST_CASE_COUNT,
          completionAudit: MIN_COMPLETION_AUDIT_SELF_TEST_CASE_COUNT,
          openGateContractSync: CURRENT_OPEN_GATE_CONTRACT_SYNC_SELF_TEST_CASE_COUNT
        }
      },
      promptCurrentStatusPointers: {
        expectedDocumentIds: ['master-prd', 'overview'],
        checkedDocumentIds: ['master-prd', 'overview'],
        checkedDocumentCount: 2,
        expectedDocumentCount: 2,
        current: true
      },
      documentValidation: {
        checked: CURRENT_DOC_POINTER_CHECKED_DOCUMENT_IDS.map(id => ({
          id,
          staleCurrentReferenceCount: 0,
          staleDocPointerCountReferenceCount: 0,
          staleEvidenceChainCountReferenceCount: 0,
          passed: true
        }))
      },
      artifactValidation: {
        checked: [
          { id: 'template-pack-dir', path: CURRENT_DOC_POINTER_SYNC_CHAIN.templatePackDir, templateFileCount: 8 },
          {
            id: 'template-pack-proof',
            path: CURRENT_DOC_POINTER_SYNC_CHAIN.templatePackProof,
            passed: true,
            diskArtifactBinding: docPointerFixtureDiskBinding(CURRENT_DOC_POINTER_SYNC_CHAIN.templatePackProof, 1)
          },
          {
            id: 'current-incoming-owner-evidence',
            path: CURRENT_DOC_POINTER_SYNC_CHAIN.currentIncomingOwnerEvidence,
            passed: true,
            diskArtifactBinding: docPointerFixtureDiskBinding(CURRENT_DOC_POINTER_SYNC_CHAIN.currentIncomingOwnerEvidence, 2)
          },
          {
            id: 'owner-evidence-operator-readiness',
            path: CURRENT_DOC_POINTER_SYNC_CHAIN.ownerEvidenceOperatorReadiness,
            passed: true,
            diskArtifactBinding: docPointerFixtureDiskBinding(CURRENT_DOC_POINTER_SYNC_CHAIN.ownerEvidenceOperatorReadiness, 3),
            templateFileBindingDiskCheck: {
              passed: true,
              packetCount: OPERATOR_SUBMISSION_PACKET_COUNT,
              bindingCount: OPERATOR_SUBMISSION_PACKET_TEMPLATE_BINDING_COUNT,
              mismatchCount: 0
            },
            operatorExecutionPackRowsMirrored: true,
            operatorExecutionPackRows: docPointerOperatorExecutionPackRowsFixture()
          },
          {
            id: 'open-gate-contract-sync',
            path: CURRENT_DOC_POINTER_SYNC_CHAIN.openGateContractSync,
            passed: true,
            diskArtifactBinding: docPointerFixtureDiskBinding(CURRENT_DOC_POINTER_SYNC_CHAIN.openGateContractSync, 4),
            currentContract: openGateContractSyncFixture().currentContract,
            selfTestCaseCount: CURRENT_OPEN_GATE_CONTRACT_SYNC_SELF_TEST_CASE_COUNT,
            selfTestFailedCaseCount: 0,
            docPointerSyncMatchesCanonicalContract: true,
            docPointerOwnerEvidenceOperatorReadinessRow: {
              path: CURRENT_DOC_POINTER_SYNC_CHAIN.ownerEvidenceOperatorReadiness,
              passed: true,
              templateBindingsCurrent: true,
              templateFileBindingDiskCheck: {
                passed: true,
                packetCount: OPERATOR_SUBMISSION_PACKET_COUNT,
                bindingCount: OPERATOR_SUBMISSION_PACKET_TEMPLATE_BINDING_COUNT,
                mismatchCount: 0
              },
              operatorExecutionPackRowsMirrored: true,
              operatorExecutionPackRows: docPointerOperatorExecutionPackRowsFixture(),
              current: true
            },
            docPointerNoWindowSuiteRow: {
              path: CURRENT_DOC_POINTER_SYNC_CHAIN.noWindowSuite,
              passed: true,
              allRequiredChildFreshnessFieldsPresent: true,
              childFreshness: Object.fromEntries(
                REQUIRED_DOC_POINTER_NO_WINDOW_SUITE_ROW_FIELDS.map(field => [field, true])
              ),
              temporaryWorkspaceCleanupPolicy: CURRENT_NO_WINDOW_SUITE_SUCCESS_WORKSPACE_CLEANUP_POLICY,
              temporaryWorkspaceCleanupAttempted: true,
              temporaryWorkspaceCleanupCleaned: true,
              temporaryWorkspaceCleanupPassed: true,
              childArtifactRetentionPolicy: CURRENT_NO_WINDOW_CHILD_ARTIFACT_RETENTION_POLICY,
              childArtifactRetentionProofCount: REQUIRED_NO_WINDOW_TOTAL_PROOF_RUNS,
              childArtifactRetentionExpectedProofCount: REQUIRED_NO_WINDOW_TOTAL_PROOF_RUNS,
              childArtifactRetentionMetadataRowCount: REQUIRED_NO_WINDOW_TOTAL_PROOF_RUNS,
              childArtifactRetentionCleanedArtifactCount: REQUIRED_NO_WINDOW_TOTAL_PROOF_RUNS,
              childArtifactRetentionRetainedArtifactCount: 0,
              childArtifactRetentionSummaryBoundCount: REQUIRED_NO_WINDOW_TOTAL_PROOF_RUNS,
              childArtifactRetentionMetadataCurrent: true,
              ownerEvidenceSubmissionsChildSelfTestCaseCount: CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT,
              expectedOwnerEvidenceSubmissionsSelfTestCaseCount: CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT,
              openGateContractSyncChildOwnerReadinessSafePreflightProofCount: REQUIRED_NO_WINDOW_REPEAT_COUNT,
              openGateContractSyncChildOwnerReadinessSafePreflightRowCount: REQUIRED_NO_WINDOW_REPEAT_COUNT,
              expectedOpenGateContractSyncChildOwnerReadinessSafePreflightRowCount: REQUIRED_NO_WINDOW_REPEAT_COUNT,
              current: true
            },
            docPointerNoWindowSuiteRowCurrent: true
          },
          {
            id: 'no-window-suite',
            path: CURRENT_DOC_POINTER_SYNC_CHAIN.noWindowSuite,
            passed: true,
            diskArtifactBinding: docPointerFixtureDiskBinding(CURRENT_DOC_POINTER_SYNC_CHAIN.noWindowSuite, 5),
            proofIdsMatchCurrentContract: true,
            childProofSelfTestCountsCurrent: true,
            successWorkspaceCleanupSafe: true,
            childArtifactRetentionSemanticsCurrent: true,
            temporaryWorkspaceCleanupPolicy: CURRENT_NO_WINDOW_SUITE_SUCCESS_WORKSPACE_CLEANUP_POLICY,
            temporaryWorkspaceCleanupAttempted: true,
            temporaryWorkspaceCleanupCleaned: true,
            temporaryWorkspaceCleanupPassed: true,
            childArtifactRetentionPolicy: CURRENT_NO_WINDOW_CHILD_ARTIFACT_RETENTION_POLICY,
            childArtifactRetentionProofCount: REQUIRED_NO_WINDOW_TOTAL_PROOF_RUNS,
            childArtifactRetentionExpectedProofCount: REQUIRED_NO_WINDOW_TOTAL_PROOF_RUNS,
            childArtifactRetentionMetadataRowCount: REQUIRED_NO_WINDOW_TOTAL_PROOF_RUNS,
            childArtifactRetentionCleanedArtifactCount: REQUIRED_NO_WINDOW_TOTAL_PROOF_RUNS,
            childArtifactRetentionRetainedArtifactCount: 0,
            childArtifactRetentionSummaryBoundCount: REQUIRED_NO_WINDOW_TOTAL_PROOF_RUNS,
            childArtifactRetentionMetadataCurrent: true,
            proofWrapperTimeoutsChildCurrent: true,
            commandSafetyChildCurrent: true,
            docPointerChildStaleReferenceCountsCurrent: true,
            docPointerChildCheckedDocumentIdsCurrent: true,
            docPointerChildCheckedArtifactIdsCurrent: true,
            actionDossierChildCurrent: true,
            completionAuditChildCurrent: true,
            openGateContractSyncChildCurrent: true,
            openGateContractSyncChildArtifactSelectionCurrent: true,
            openGateContractSyncChildOwnerReadinessSafePreflightProofCount: REQUIRED_NO_WINDOW_REPEAT_COUNT,
            openGateContractSyncChildOwnerReadinessSafePreflightRowCount: REQUIRED_NO_WINDOW_REPEAT_COUNT,
            expectedOpenGateContractSyncChildOwnerReadinessSafePreflightRowCount: REQUIRED_NO_WINDOW_REPEAT_COUNT,
            openGateContractSyncChildOwnerReadinessSafePreflightRowsCurrent: true,
            visibleTerminalConsentChildCurrent: true,
            operatorExecutionPackMirrorContractCurrent: true,
            ownerEvidenceSubmissionsChildCurrent: true,
            ownerEvidenceSubmissionsChildSelfTestCaseCount: CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT,
            expectedOwnerEvidenceSubmissionsSelfTestCaseCount: CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT,
            ownerEvidenceSubmissionsChildSelfTestCaseCountCurrent: true,
            operatorReadinessChildCurrent: true
          },
          {
            id: 'no-window-command-safety',
            path: CURRENT_DOC_POINTER_SYNC_CHAIN.noWindowCommandSafety,
            passed: true,
            diskArtifactBinding: docPointerFixtureDiskBinding(CURRENT_DOC_POINTER_SYNC_CHAIN.noWindowCommandSafety, 6)
          },
          {
            id: 'readiness-refresh',
            path: CURRENT_DOC_POINTER_SYNC_CHAIN.readinessRefresh,
            passed: true,
            diskArtifactBinding: docPointerFixtureDiskBinding(CURRENT_DOC_POINTER_SYNC_CHAIN.readinessRefresh, 7)
          },
          {
            id: 'action-dossier',
            path: CURRENT_DOC_POINTER_SYNC_CHAIN.actionDossier,
            passed: true,
            diskArtifactBinding: docPointerFixtureDiskBinding(CURRENT_DOC_POINTER_SYNC_CHAIN.actionDossier, 8)
          },
          {
            id: 'completion-audit',
            path: CURRENT_DOC_POINTER_SYNC_CHAIN.completionAudit,
            passed: true,
            diskArtifactBinding: docPointerFixtureDiskBinding(CURRENT_DOC_POINTER_SYNC_CHAIN.completionAudit, 9)
          },
          {
            id: 'final-readiness',
            path: CURRENT_DOC_POINTER_SYNC_CHAIN.finalReadiness,
            passed: true,
            diskArtifactBinding: docPointerFixtureDiskBinding(CURRENT_DOC_POINTER_SYNC_CHAIN.finalReadiness, 10),
            canonicalArtifactFailedSidecarsAbsent: true,
            canonicalArtifactTransientReportsAbsent: true,
            currentEvidenceDiskArtifactBindingsCurrent: true,
            failedSidecarCount: 0,
            transientArtifactCount: 0,
            requiresFailedSidecarInspection: false,
            operatorExecutionPackRows: docPointerOperatorExecutionPackRowsFixture(),
            operatorExecutionPackRowsMirrored: true,
            topLevelCompletionSummary: {
              ...closureState,
              closedMachineGateCount: CURRENT_CLOSED_MACHINE_GATE_COUNT,
              assertion: true,
              mirrored: true
            }
          }
        ]
      },
      assertions: {
        artifactsUseCurrentTemplatePackChain: true,
        docsUseCurrentTemplatePackChain: true,
        checkedDocumentCountMatchesContract: true,
        checkedArtifactCountMatchesContract: true,
        promptCurrentStatusPointersCurrent: true,
        finalReadinessSelectsIncomingOwnerEvidence: true,
        templatePackProofHasZeroAcceptedSubmissions: true,
        currentIncomingOwnerEvidenceReadmeObservationKeysCurrent: true,
        currentIncomingOwnerEvidencePortableBoundArtifactGuidanceCurrent: true,
        currentIncomingOwnerEvidencePlannedFileIdentityGuidanceCurrent: true,
        currentIncomingOwnerEvidenceSubmissionBindingGuidanceCurrent: true,
        currentIncomingOwnerEvidenceClosureReviewDecisionGuidanceCurrent: true,
        currentIncomingOwnerEvidenceReviewStatusGuidanceCurrent: true,
        currentIncomingOwnerEvidenceCurrentRevisionGuidanceCurrent: true,
        currentIncomingOwnerEvidenceEnvironmentGuidanceCurrent: true,
        currentIncomingOwnerEvidenceTemplateScaffoldingGuidanceCurrent: true,
        noWindowSuiteProofIdsMatchCurrentContract: true,
        noWindowSuiteChildProofSelfTestCountsCurrent: true,
        noWindowSuiteOwnerEvidenceSubmissionsChildSelfTestCaseCountCurrent: true,
        noWindowSuiteDocPointerChildStaleReferenceCountsCurrent: true,
        noWindowSuiteDocPointerChildCheckedDocumentIdsCurrent: true,
        noWindowSuiteOpenGateContractSyncChildOwnerReadinessSafePreflightRowsCurrent: true,
        noWindowSuiteVisibleTerminalConsentChildCurrent: true,
        noWindowSuiteProofWrapperTimeoutsChildCurrent: true,
        noWindowSuiteOperatorExecutionPackMirrorContractCurrent: true,
        templatePackProofNotClassifiedAsEvidence: true
      },
      selfTest: {
        caseCount: CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT,
        failedCaseCount: 0
      }
    }
  }
  fixtures.actionDossier = actionDossierSuiteChildFixture()
  fixtures.completionAudit = completionAuditSuiteChildFixture()
  return fixtures
}

function writeSelfTestArtifacts(artifactRoot, fixtures = baseSelfTestArtifacts()) {
  writeSelfTestTemplatePack(artifactRoot)
  writeJsonArtifact(artifactRoot, 'request-continue-policy', CURRENT_REQUEST_CONTINUE_POLICY_FILE_NAME, fixtures.requestContinuePolicy)
  writeJsonArtifact(artifactRoot, 'startup-no-false-complete', CURRENT_STARTUP_NO_FALSE_COMPLETE_FILE_NAME, fixtures.startupNoFalseComplete)
  writeJsonArtifact(artifactRoot, 'visible-terminal-consent', CURRENT_VISIBLE_TERMINAL_CONSENT_FILE_NAME, fixtures.visibleTerminalConsent)
  writeJsonArtifact(artifactRoot, 'taskmgr-parity', CURRENT_TASKMGR_PARITY_FILE_NAME, fixtures.taskmgrParity)
  writeJsonArtifact(artifactRoot, 'zero-egress-readiness', CURRENT_ZERO_EGRESS_READINESS_FILE_NAME, fixtures.zeroEgressReadiness)
  writeJsonArtifact(artifactRoot, 'zero-egress-capture', CURRENT_ZERO_EGRESS_PREFLIGHT_FILE_NAME, fixtures.zeroEgressPreflight)
  const passingCapturePath = writeJsonArtifact(
    artifactRoot,
    'zero-egress-capture',
    'zero-egress-passing-capture.json',
    fixtures.zeroEgressPassingCapture
  )
  const blockedCapturePath = writeJsonArtifact(artifactRoot, 'zero-egress-capture', CURRENT_ZERO_EGRESS_BLOCKED_CAPTURE_FILE_NAME, fixtures.zeroEgressBlockedCapture)
  utimesSync(passingCapturePath, new Date('2026-06-07T23:59:58.000Z'), new Date('2026-06-07T23:59:58.000Z'))
  utimesSync(blockedCapturePath, new Date('2026-06-07T23:59:59.000Z'), new Date('2026-06-07T23:59:59.000Z'))
  writeJsonArtifact(artifactRoot, 'r9-no-window-proof-suite', CURRENT_NO_WINDOW_SUITE_FILE_NAME, fixtures.noWindowSuite)
  writeJsonArtifact(artifactRoot, 'proof-wrapper-timeouts', CURRENT_PROOF_WRAPPER_TIMEOUTS_FILE_NAME, fixtures.proofWrapperTimeouts)
  writeJsonArtifact(artifactRoot, 'r9-no-window-command-safety', CURRENT_NO_WINDOW_COMMAND_SAFETY_FILE_NAME, fixtures.r9NoWindowCommandSafety)
  writeJsonArtifact(artifactRoot, 'r9-open-gate-action-dossier', CURRENT_ACTION_DOSSIER_FILE_NAME, fixtures.actionDossier)
  writeJsonArtifact(artifactRoot, 'r9-completion-audit', CURRENT_COMPLETION_AUDIT_FILE_NAME, fixtures.completionAudit)
  writeJsonArtifact(artifactRoot, 'claude-completion-readiness', CURRENT_CLAUDE_COMPLETION_READINESS_FILE_NAME, fixtures.claudeCompletionReadiness)
  writeJsonArtifact(artifactRoot, 'r9-real-cli-readiness', CURRENT_REAL_CLI_READINESS_FILE_NAME, fixtures.realCliReadiness)
  writeJsonArtifact(artifactRoot, 'r9-owner-evidence-submissions', CURRENT_OWNER_EVIDENCE_SUBMISSIONS_FILE_NAME, fixtures.ownerEvidenceSubmissions)
  writeJsonArtifact(artifactRoot, 'r9-owner-evidence-operator-readiness', CURRENT_OPERATOR_READINESS_FINAL_FILE_NAME, fixtures.ownerEvidenceOperatorReadiness)
  writeJsonArtifact(artifactRoot, 'r9-open-gate-contract-sync', CURRENT_OPEN_GATE_CONTRACT_SYNC_FILE_NAME, fixtures.openGateContractSync)
  writeJsonArtifact(artifactRoot, 'r9-doc-pointer-sync', CURRENT_DOC_POINTER_SYNC_FINAL_FILE_NAME, fixtures.docPointerSync)
}

function withTempArtifactRoot(callback) {
  const tempRoot = mkdtempSync(join(tmpdir(), 'devhub-r9-open-gates-readiness-'))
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

function selfTestAcceptedOwnerEvidenceSubmissionEntry(ownerActionId, rawEvidenceKind, status = 'submitted') {
  const expected = OWNER_EVIDENCE_ACTION_COVERAGE_REQUIREMENTS[ownerActionId]
  return {
    accepted: true,
    file: `artifacts/r9-owner-evidence-submissions/incoming/${ownerActionId}.${rawEvidenceKind}.submission.json`,
    ownerActionId,
    gateId: expected?.gateId ?? null,
    rawEvidenceKind,
    submittedAt: '2026-06-09T00:00:00.000Z',
    submittedBy: 'self-test-owner-evidence-operator',
    rawEvidenceMtime: '2026-06-09T00:00:00.000Z',
    rawEvidenceFile: {
      mtime: '2026-06-09T00:00:00.000Z'
    },
    rawEvidenceStructured: {
      capturedAt: '2026-06-09T00:00:00.000Z'
    },
    claim: {
      status,
      productGateClosed: false,
      readyToClaimR9Complete: false,
      summary: 'self-test owner evidence fixture remains non-completion evidence'
    },
    plannedFileIdentity: { allMatched: true }
  }
}

function refreshOwnerEvidenceClosureContractFixture(ownerEvidenceSubmissions) {
  const acceptedSubmissions = ownerEvidenceSubmittedEntries(ownerEvidenceSubmissions)
  ownerEvidenceSubmissions.closureReviewDecisionContract = buildOwnerEvidenceClosureReviewContract({
    requiredActions: OWNER_EVIDENCE_ACTION_COVERAGE_REQUIREMENTS,
    acceptedSubmissions,
    coverageMatrix: ownerEvidenceSubmissions.coverageMatrix,
    decisionSummaries: ownerEvidenceSubmissions.closureReviewDecisionSummaries,
    hashBindingContract: ownerEvidenceSubmissions.closureReviewDecisionHashBindingContract
  })
  ownerEvidenceSubmissions.assertions.closureReviewDecisionContractCurrent =
    ownerEvidenceSubmissions.closureReviewDecisionContract.passed
}

function markEveryOwnerEvidenceActionSubmitted(ownerEvidenceSubmissions) {
  const allOwnerActionIds = [...REQUIRED_OWNER_ACTION_IDS]
  let submittedKindCount = 0

  for (const row of ownerEvidenceSubmissions.coverageMatrix) {
    const expected = OWNER_EVIDENCE_ACTION_COVERAGE_REQUIREMENTS[row.ownerActionId]
    const acceptedKinds = [...(expected?.requiredRawEvidenceKinds ?? [])]
    submittedKindCount += acceptedKinds.length
    row.status = 'all-required-kinds-submitted'
    row.productGateClosed = false
    row.acceptedRawEvidenceKinds = acceptedKinds
    row.missingRawEvidenceKinds = []
    row.acceptedSubmissionCount = acceptedKinds.length
  }

  Object.assign(ownerEvidenceSubmissions.submissionSummary, {
    discoveredSubmissionCount: submittedKindCount,
    acceptedSubmissionCount: submittedKindCount,
    schemaAcceptedSubmissionCount: submittedKindCount,
    blockedSubmissionCount: 0,
    reviewRejectedSubmissionCount: 0,
    rejectedSubmissionCount: 0,
    acceptedOwnerActionIds: allOwnerActionIds,
    missingOwnerActionIds: [],
    allRequiredKindsSubmittedOwnerActionIds: allOwnerActionIds,
    missingRequiredEvidenceOwnerActionIds: [],
    plannedFileIdentityMatchedSubmissionCount: submittedKindCount,
    schemaAcceptedSubmissionsWithPlannedFileIdentities: submittedKindCount,
    acceptedSubmissionsWithPlannedFileIdentities: submittedKindCount
  })
  Object.assign(ownerEvidenceSubmissions.auditManifest.summary, {
    acceptedSubmissionCount: submittedKindCount,
    schemaAcceptedSubmissionCount: submittedKindCount,
    blockedSubmissionCount: 0,
    reviewRejectedSubmissionCount: 0,
    rejectedSubmissionCount: 0
  })
  const templateEntry = ownerEvidenceSubmissions.auditManifest.entries[0]
  ownerEvidenceSubmissions.auditManifest.entries = [
    templateEntry,
    ...allOwnerActionIds.flatMap(ownerActionId => {
      const expected = OWNER_EVIDENCE_ACTION_COVERAGE_REQUIREMENTS[ownerActionId]
      return (expected?.requiredRawEvidenceKinds ?? []).map(rawEvidenceKind => ({
        file: `artifacts/r9-owner-evidence-submissions/incoming/${ownerActionId}.${rawEvidenceKind}.submission.json`,
        sha256: 'b'.repeat(64),
        sizeBytes: 2048,
        mtime: '2026-06-09T00:00:00.000Z',
        classification: 'submission-accepted',
        reason: 'strict schema and raw evidence contract accepted by self-test fixture',
        schemaVersion: 'devhub-r9-owner-evidence-submission-v1',
        ownerActionId,
        gateId: expected.gateId,
        rawEvidenceKind,
        rawEvidenceSha256: 'c'.repeat(64),
        rawEvidenceFileSha256: 'c'.repeat(64),
        rawEvidenceSizeBytes: 1024,
        rawEvidenceFileSizeBytes: 1024,
        rawEvidenceMtime: '2026-06-09T00:00:00.000Z',
        rawEvidenceFileMtime: '2026-06-09T00:00:00.000Z'
      }))
    })
  ]
  ownerEvidenceSubmissions.submissions = allOwnerActionIds.flatMap(ownerActionId => {
    const expected = OWNER_EVIDENCE_ACTION_COVERAGE_REQUIREMENTS[ownerActionId]
    return (expected?.requiredRawEvidenceKinds ?? []).map(rawEvidenceKind =>
      selfTestAcceptedOwnerEvidenceSubmissionEntry(ownerActionId, rawEvidenceKind)
    )
  })
  ownerEvidenceSubmissions.auditManifest.scannedFileCount = ownerEvidenceSubmissions.auditManifest.entries.length
  ownerEvidenceSubmissions.auditManifest.entryCount = ownerEvidenceSubmissions.auditManifest.entries.length
  refreshOwnerEvidenceClosureContractFixture(ownerEvidenceSubmissions)
}

function approveEveryOwnerEvidenceActionClosure(ownerEvidenceSubmissions) {
  const decisionSummaries = REQUIRED_OWNER_ACTION_IDS.map(ownerActionId => {
    const requirement = OWNER_EVIDENCE_ACTION_COVERAGE_REQUIREMENTS[ownerActionId]
    const acceptedEntries = ownerEvidenceSubmissions.auditManifest.entries.filter(entry =>
      entry.classification === 'submission-accepted' && entry.ownerActionId === ownerActionId
    )
    const fileName = `${ownerActionId}.closure-review-decision.json`
    return {
      file: `artifacts/r9-owner-evidence-submissions/incoming/${fileName}`,
      schemaVersion: 'devhub-r9-owner-evidence-closure-review-v1',
      ownerActionId,
      gateId: requirement.gateId,
      plannedDecisionFileName: fileName,
      requiredRawEvidenceKinds: [...requirement.requiredRawEvidenceKinds],
      acceptedSubmissionFileSha256s: acceptedEntries.map(entry => entry.sha256),
      acceptedRawEvidenceFileSha256s: acceptedEntries.map(entry => entry.rawEvidenceFileSha256),
      sourceOwnerEvidenceReport: `artifacts/r9-owner-evidence-submissions/${CURRENT_OWNER_EVIDENCE_SUBMISSIONS_FILE_NAME}`,
      sourceReadinessLedger: CURRENT_DOC_POINTER_SYNC_CHAIN.finalReadiness,
      currentRevision: { branch: 'r9/0602-impl', commit: 'd'.repeat(40) },
      reviewer: 'self-test-independent-closure-reviewer',
      reviewedAt: '2026-06-10T00:00:00.000Z',
      decision: 'approved-for-product-gate-closure',
      errors: []
    }
  })
  ownerEvidenceSubmissions.closureReviewDecisionSummaries = decisionSummaries
  ownerEvidenceSubmissions.closureReviewDecisionHashBindingContract =
    buildOwnerEvidenceClosureHashBindingContract(decisionSummaries, ownerEvidenceSubmissions.auditManifest)
  ownerEvidenceSubmissions.submissionSummary.skippedClosureReviewDecisionFileCount = decisionSummaries.length
  ownerEvidenceSubmissions.auditManifest.summary.skippedClosureReviewDecisionFileCount = decisionSummaries.length
  ownerEvidenceSubmissions.auditManifest.entries.push(...decisionSummaries.map((decision, index) => ({
    file: decision.file,
    sha256: (index + 1).toString(16).padStart(64, '0'),
    sizeBytes: 1024,
    mtime: decision.reviewedAt,
    classification: 'closure-review-decision-skipped',
    reason: 'closure-review decision accepted as independent review input',
    schemaVersion: decision.schemaVersion,
    ownerActionId: decision.ownerActionId,
    gateId: decision.gateId,
    rawEvidenceKind: null
  })))
  ownerEvidenceSubmissions.auditManifest.scannedFileCount = ownerEvidenceSubmissions.auditManifest.entries.length
  ownerEvidenceSubmissions.auditManifest.entryCount = ownerEvidenceSubmissions.auditManifest.entries.length
  ownerEvidenceSubmissions.assertions.closureReviewDecisionHashesMatchAcceptedEvidence =
    ownerEvidenceSubmissions.closureReviewDecisionHashBindingContract.passed
  refreshOwnerEvidenceClosureContractFixture(ownerEvidenceSubmissions)
}

function syncSelfTestClosureStateMirrors(fixtures) {
  const state = ownerEvidenceClosureState(
    fixtures.ownerEvidenceSubmissions,
    OWNER_EVIDENCE_ACTION_COVERAGE_REQUIREMENTS
  )
  assert.notEqual(state, null, 'self-test owner-evidence closure state must be current before mirroring')
  const completionGuard = {
    allClosed: state.readyToClaimR9Complete,
    closedMachineGateCount: CURRENT_CLOSED_MACHINE_GATE_COUNT,
    ...state
  }
  const applyCompletionState = target => Object.assign(target, cloneJson(state))
  const syncActionDossier = dossier => {
    dossier.sourceLedger.readyToClaimR9Complete = state.readyToClaimR9Complete
    dossier.sourceLedger.openGateCount = state.openGateCount
    dossier.sourceLedger.openGateIds = [...state.openGateIds]
    dossier.sourceLedger.closedMachineGateCount = CURRENT_CLOSED_MACHINE_GATE_COUNT
    dossier.sourceLedger.completionGuard = cloneJson(completionGuard)
    dossier.actions = (dossier.actions ?? []).filter(action => state.openGateIds.includes(action.id))
    dossier.actionSummary.actionCount = dossier.actions.length
    dossier.actionSummary.actionsWithCurrentSafePreflightCommandIdentities = dossier.actions.length
    dossier.actionSummary.requiresAdministratorCount = dossier.actions.filter(action => action.requiresAdministrator).length
    dossier.actionSummary.requiresVisibleTerminalCount = dossier.actions.filter(action => action.requiresVisibleTerminal).length
    dossier.actionSummary.requiresPnpmDevCount = dossier.actions.filter(action => action.requiresPnpmDev).length
    dossier.actionSummary.requiresAuthBackedCliCount = dossier.actions.filter(action => action.requiresAuthBackedCli).length
    dossier.actionSummary.requiresManualRecordingCount = dossier.actions.filter(action => action.requiresManualRecording).length
    dossier.actionSummary.requiresMultiHostMatrixCount = dossier.actions.filter(action => action.requiresMultiHostMatrix).length
  }
  const syncCompletionAudit = audit => {
    audit.latestLedger.readyToClaimR9Complete = state.readyToClaimR9Complete
    audit.latestLedger.completionGuard = cloneJson(completionGuard)
    audit.latestActionDossier.sourceLedger.openGateCount = state.openGateCount
  }

  applyCompletionState(fixtures.openGateContractSync.currentContract)
  applyCompletionState(fixtures.docPointerSync.currentEvidence)
  const docPointerRows = fixtures.docPointerSync.artifactValidation.checked
  const contractRow = docPointerRows.find(row => row.id === 'open-gate-contract-sync')
  const finalReadinessRow = docPointerRows.find(row => row.id === 'final-readiness')
  applyCompletionState(contractRow.currentContract)
  Object.assign(finalReadinessRow.topLevelCompletionSummary, cloneJson(state))
  syncActionDossier(fixtures.actionDossier)
  syncCompletionAudit(fixtures.completionAudit)

  const suiteOwnerReport = cloneJson(fixtures.ownerEvidenceSubmissions)
  suiteOwnerReport.coverage = {
    rowCount: suiteOwnerReport.coverageMatrix.length,
    allRequiredKindsSubmittedOwnerActionIds:
      suiteOwnerReport.submissionSummary.allRequiredKindsSubmittedOwnerActionIds,
    missingRequiredEvidenceOwnerActionIds:
      suiteOwnerReport.submissionSummary.missingRequiredEvidenceOwnerActionIds,
    rows: suiteOwnerReport.coverageMatrix
  }
  for (const round of fixtures.noWindowSuite.rounds ?? []) {
    for (const proof of round.proofs ?? []) {
      if (proof.id === 'r9-owner-evidence-submissions') proof.report = cloneJson(suiteOwnerReport)
      if (proof.id === 'r9-open-gate-action-dossier') syncActionDossier(proof.report)
      if (proof.id === 'r9-completion-audit') syncCompletionAudit(proof.report)
      if (proof.id === 'r9-open-gate-contract-sync') applyCompletionState(proof.report.currentContract)
    }
  }
}

function selfTestCase(name, mutate, expectedFailedAssertions) {
  withTempArtifactRoot(artifactRoot => {
    const fixtures = baseSelfTestArtifacts()
    mutate(fixtures)
    writeSelfTestArtifacts(artifactRoot, fixtures)
    const report = buildOpenGatesReadinessReport({
      artifactRoot,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    assert.equal(report.allPassed, false, `${name} should fail the readiness proof`)
    for (const assertionName of expectedFailedAssertions) {
      assert.equal(report.assertions[assertionName], false, `${name} should fail ${assertionName}`)
    }
  })
  return { name, expectedFailedAssertions }
}

function runSelfTest({ quiet = false } = {}) {
  const cases = []
  withTempArtifactRoot(artifactRoot => {
    writeSelfTestArtifacts(artifactRoot)
    const fixtures = baseSelfTestArtifacts()
    const report = buildOpenGatesReadinessReport({
      artifactRoot,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    assert.equal(report.allPassed, true, `base self-test fixture should pass: ${JSON.stringify({
      assertions: report.assertions,
      actionDossierCurrent: actionDossierSuiteChildIsCurrent(fixtures.actionDossier),
      completionAuditCurrent: completionAuditSuiteChildIsCurrent(fixtures.completionAudit)
    })}`)
    assert.equal(report.readyToClaimR9Complete, false, 'base self-test fixture must not claim R9 complete')
    assert.equal(report.assertions.topLevelCompletionSummaryMirrorsCompletionGuard, true)
    assert.equal(report.openGateCount, report.completionGuard.openGateCount)
    assert.deepEqual(report.openGateIds, report.completionGuard.openGateIds)
    assert.equal(report.closedMachineGateCount, report.completionGuard.closedMachineGateCount)
    assert.equal(report.acceptedSubmissionCount, report.completionGuard.acceptedSubmissionCount)
    assert.equal(report.schemaAcceptedSubmissionCount, report.completionGuard.schemaAcceptedSubmissionCount)
    assert.equal(report.blockedSubmissionCount, report.completionGuard.blockedSubmissionCount)
    assert.equal(report.reviewRejectedSubmissionCount, report.completionGuard.reviewRejectedSubmissionCount)
    assert.equal(report.rejectedSubmissionCount, report.completionGuard.rejectedSubmissionCount)
    assert.equal(report.missingOwnerActionCount, report.completionGuard.missingOwnerActionCount)
    assert.deepEqual(report.missingOwnerActionIds, report.completionGuard.missingOwnerActionIds)
    const mismatchedTopLevelSummaryReport = cloneJson(report)
    mismatchedTopLevelSummaryReport.openGateCount = 0
    assert.equal(
      topLevelCompletionSummaryMirrorsCompletionGuard(mismatchedTopLevelSummaryReport),
      false,
      'top-level completion summary drift must be rejected by the mirror helper'
    )
    assert.equal(report.completionGuard.openGateCount, 7, 'base self-test fixture must keep 7 open product gates')
    assert.equal(report.completionGuard.acceptedSubmissionCount, 0, 'base self-test fixture must expose zero accepted owner submissions')
    assert.equal(report.completionGuard.schemaAcceptedSubmissionCount, 0, 'base self-test fixture must expose zero schema-accepted review inputs')
    assert.equal(report.completionGuard.blockedSubmissionCount, 0, 'base self-test fixture must expose zero blocked review inputs')
    assert.equal(report.completionGuard.reviewRejectedSubmissionCount, 0, 'base self-test fixture must expose zero review-rejected inputs')
    assert.equal(report.completionGuard.rejectedSubmissionCount, 0, 'base self-test fixture must expose zero strict-schema rejections')
    assert.equal(report.completionGuard.allRequiredKindsSubmittedOwnerActionCount, 0, 'base self-test fixture must expose no fully submitted owner actions')
    assert.equal(report.completionGuard.missingOwnerActionCount, REQUIRED_OWNER_ACTION_IDS.length, 'base self-test fixture must expose all owner actions as missing')
    assert.deepEqual(report.completionGuard.missingOwnerActionIds, REQUIRED_OWNER_ACTION_IDS)
    assert.equal(report.assertions.canonicalArtifactFailedSidecarsAbsent, true)
    assert.equal(report.assertions.canonicalArtifactTransientReportsAbsent, true)
    assert.equal(report.artifactHygiene.failedSidecarCount, 0)
    assert.equal(report.artifactHygiene.transientArtifactCount, 0)
    assert.equal(report.assertions.currentEvidenceSelectionStrategiesBound, true)
    assert.equal(report.assertions.currentEvidenceDiskArtifactBindingsCurrent, true)
    assert.equal(report.assertions.terminalArtifactOrderingRecordedTruthfully, true)
    assert.equal(report.terminalArtifactOrdering.terminalArtifactId, 'r9-open-gates-readiness')
    assert.equal(report.terminalArtifactOrdering.terminalArtifactPath, CURRENT_DOC_POINTER_SYNC_CHAIN.finalReadiness)
    assert.equal(report.terminalArtifactOrdering.terminalArtifactRole, 'terminal-canonical-output')
    assert.equal(report.terminalArtifactOrdering.selectedDocPointerArtifactFileName, CURRENT_DOC_POINTER_SYNC_FINAL_FILE_NAME)
    assert.equal(report.terminalArtifactOrdering.selectedDocPointerDiskArtifactBindingCurrent, true)
    assert.equal(report.terminalArtifactOrdering.selectedDocPointerIsTerminalInput, true)
    assert.equal(report.terminalArtifactOrdering.docPointerFinalReadinessRowPath, CURRENT_DOC_POINTER_SYNC_CHAIN.finalReadiness)
    assert.equal(report.terminalArtifactOrdering.docPointerFinalReadinessRowPassed, true)
    assert.equal(report.terminalArtifactOrdering.docPointerFinalReadinessRowBootstrapDeferred, false)
    assert.equal(report.terminalArtifactOrdering.docPointerFinalReadinessRowTopLevelCompletionSummaryMirrored, true)
    assert.equal(report.terminalArtifactOrdering.docPointerFinalReadinessRowBindingCapturedBeforeTerminalWrite, true)
    for (const [evidenceKey, summary] of Object.entries(report.evidence)) {
      assert.equal(
        summary.diskArtifactBindingCurrent,
        true,
        `${evidenceKey} evidence summary must expose a current disk artifact binding`
      )
      if (summary.found === true) {
        assert.equal(summary.diskArtifactBinding.path, summary.path, `${evidenceKey} disk binding path must match selected artifact`)
        assert.equal(summary.diskArtifactBinding.fileName, summary.fileName, `${evidenceKey} disk binding file name must match selected artifact`)
        assert.equal(summary.diskArtifactBinding.sha256, summary.sha256, `${evidenceKey} disk binding sha256 must match selected artifact`)
        assert.equal(summary.diskArtifactBinding.sizeBytes, summary.sizeBytes, `${evidenceKey} disk binding size must match selected artifact`)
        assert.equal(summary.diskArtifactBinding.mtime, summary.mtime, `${evidenceKey} disk binding mtime must match selected artifact`)
      }
    }
    const strategyDriftArtifacts = collectEvidenceArtifacts(artifactRoot)
    strategyDriftArtifacts.zeroEgressReadiness = {
      ...strategyDriftArtifacts.zeroEgressReadiness,
      selectionStrategy: 'latest-json'
    }
    assert.equal(
      currentEvidenceSelectionStrategiesAreBound(strategyDriftArtifacts),
      false,
      'current evidence selector strategy drift must be rejected'
    )
    const diskBindingDriftArtifacts = collectEvidenceArtifacts(artifactRoot)
    diskBindingDriftArtifacts.r9DocPointerSync = {
      ...diskBindingDriftArtifacts.r9DocPointerSync,
      diskArtifactBinding: {
        ...diskBindingDriftArtifacts.r9DocPointerSync.diskArtifactBinding,
        sha256: '0'.repeat(64)
      }
    }
    assert.equal(
      currentEvidenceDiskArtifactBindingsAreCurrent(diskBindingDriftArtifacts),
      false,
      'current evidence disk artifact binding drift must be rejected'
    )
    assert.equal(report.assertions.completionGuardMirrorsOwnerEvidenceSummary, true)
    assert.equal(report.evidence.zeroEgressPassingCapture.found, false, 'selected connection records cannot close the full zero-egress gate')
    assert.equal(zeroEgressWfpTraceIsCurrent(fixtures.zeroEgressPassingCapture.processWfp.targetTrace), true, 'the finite selected-record subpredicate has a strict positive')
    assert.equal(zeroEgressWfpControlsAreCurrent(
      fixtures.zeroEgressPassingCapture.processEtw.positiveControl,
      fixtures.zeroEgressPassingCapture.processEtw.negativeControl
    ), true, 'controls remain valid limited observations, not completeness proof')
    assert.equal(report.evidence.zeroEgressBlockedCapture.found, true, 'newer blocked capture should remain recorded as blocker evidence')
    assert.equal(report.evidence.zeroEgressReadiness.fileName, CURRENT_ZERO_EGRESS_READINESS_FILE_NAME)
    assert.equal(report.evidence.zeroEgressReadiness.selectionStrategy, 'current-selection-guard-json')
    assert.equal(report.evidence.zeroEgressPreflight.fileName, CURRENT_ZERO_EGRESS_PREFLIGHT_FILE_NAME)
    assert.equal(report.evidence.zeroEgressPreflight.selectionStrategy, 'current-preflight-json')
    assert.equal(report.evidence.zeroEgressBlockedCapture.fileName, CURRENT_ZERO_EGRESS_BLOCKED_CAPTURE_FILE_NAME)
    assert.equal(report.evidence.zeroEgressBlockedCapture.selectionStrategy, 'current-blocked-capture-json')
    assert.equal(report.evidence.taskmgrParity.found, true, 'source-observable taskmgr parity report should be selected')
    assert.equal(report.evidence.taskmgrParity.keyFields.assertions.rawProcessSourceObservable, true)
    assert.equal(report.evidence.taskmgrParity.keyFields.assertions.taskManagerComparableColumnsPresent, true)
    assert.equal(report.evidence.taskmgrParity.keyFields.assertions.memoryDerivesUsedFromAvailableWhenAvailablePresent, true)
    assert.equal(report.evidence.taskmgrParity.keyFields.summary.allModeRawProcessEnumeration.source, 'cim')
    assert.equal(report.evidence.taskmgrParity.keyFields.summary.devModeRawProcessEnumeration.cachedSource, 'cim')
    assert.equal(report.evidence.taskmgrParity.keyFields.summary.taskManagerComparableColumns.sampledRowCount, 1000)
    assert.equal(report.evidence.taskmgrParity.fileName, CURRENT_TASKMGR_PARITY_FILE_NAME)
    assert.equal(report.evidence.taskmgrParity.selectionStrategy, 'current-comparable-columns-json')
    assert.equal(report.assertions.taskmgrParitySourceObservable, true)
    assert.equal(report.assertions.taskmgrParityComparableColumnsPresent, true)
    assert.equal(report.assertions.taskmgrParityAvailableMemoryDerivationGuard, true)
    assert.equal(report.evidence.startupNoFalseComplete.keyFields.proofKind, 'real-readtail-fixture-replay-proof')
    assert.equal(report.evidence.startupNoFalseComplete.keyFields.caseCount, CURRENT_STARTUP_NO_FALSE_COMPLETE_CASE_COUNT)
    assert.equal(report.evidence.startupNoFalseComplete.keyFields.requiredCasesPresent, true)
    assert.equal(report.evidence.startupNoFalseComplete.fileName, CURRENT_STARTUP_NO_FALSE_COMPLETE_FILE_NAME)
    assert.equal(report.evidence.startupNoFalseComplete.selectionStrategy, 'current-ai-cli-error-kind-proof-json')
    assert.equal(report.assertions.startupReplayArtifactPassed, true)
    assert.equal(report.evidence.r9NoWindowProofSuite10x.fileName, CURRENT_NO_WINDOW_SUITE_FILE_NAME)
    assert.equal(report.evidence.r9NoWindowProofSuite10x.selectionStrategy, 'current-open-gate-contract-sync-10x-json')
    assert.equal(report.evidence.r9NoWindowProofSuite10x.keyFields.proofWrapperTimeoutsChildCurrent, true)
    assert.equal(report.assertions.proofWrapperTimeoutSuiteChildCurrent, true)
    assert.equal(report.evidence.proofWrapperTimeouts.fileName, CURRENT_PROOF_WRAPPER_TIMEOUTS_FILE_NAME)
    assert.equal(report.evidence.proofWrapperTimeouts.selectionStrategy, 'current-open-gate-contract-sync-final-json')
    assert.deepEqual(
      report.evidence.proofWrapperTimeouts.keyFields.checkedCallNames,
      PROOF_WRAPPER_TIMEOUT_CHECKED_CALL_NAMES
    )
    assert.equal(
      report.evidence.proofWrapperTimeouts.keyFields.checkedFileCount,
      currentProofWrapperTimeoutFiles(rootDir).length
    )
    assert.equal(
      report.evidence.proofWrapperTimeouts.keyFields.checkedCallCount,
      PROOF_WRAPPER_TIMEOUT_EXPECTED_CALL_COUNT
    )
    assert.equal(
      report.evidence.proofWrapperTimeouts.keyFields.callsWithTimeoutCount,
      PROOF_WRAPPER_TIMEOUT_EXPECTED_CALL_COUNT
    )
    assert.equal(report.evidence.requestContinuePolicy.fileName, CURRENT_REQUEST_CONTINUE_POLICY_FILE_NAME)
    assert.equal(report.evidence.requestContinuePolicy.selectionStrategy, 'current-error-kind-policy-json')
    assert.equal(report.evidence.visibleTerminalConsent.fileName, CURRENT_VISIBLE_TERMINAL_CONSENT_FILE_NAME)
    assert.equal(report.evidence.visibleTerminalConsent.selectionStrategy, 'current-visible-terminal-consent-json')
    assert.equal(report.evidence.claudeCompletionReadiness.fileName, CURRENT_CLAUDE_COMPLETION_READINESS_FILE_NAME)
    assert.equal(report.evidence.claudeCompletionReadiness.selectionStrategy, 'current-print-diagnostics-fixed-json')
    assert.equal(report.evidence.r9RealCliReadiness.fileName, CURRENT_REAL_CLI_READINESS_FILE_NAME)
    assert.equal(report.evidence.r9RealCliReadiness.selectionStrategy, 'current-no-window-readiness-json')
    assert.equal(report.evidence.r9NoWindowCommandSafety.fileName, CURRENT_NO_WINDOW_COMMAND_SAFETY_FILE_NAME)
    assert.equal(report.evidence.r9NoWindowCommandSafety.selectionStrategy, 'current-operator-readiness-json')
    assert.equal(report.evidence.openGateActionDossier.fileName, CURRENT_ACTION_DOSSIER_FILE_NAME)
    assert.equal(report.evidence.openGateActionDossier.selectionStrategy, 'current-open-gate-contract-sync-final-json')
    assert.equal(report.evidence.r9CompletionAudit.fileName, CURRENT_COMPLETION_AUDIT_FILE_NAME)
    assert.equal(report.evidence.r9CompletionAudit.selectionStrategy, 'current-after-final-readiness-json')
    assert.equal(report.evidence.r9OwnerEvidenceOperatorReadiness.fileName, CURRENT_OPERATOR_READINESS_FINAL_FILE_NAME)
    assert.equal(report.evidence.r9OwnerEvidenceOperatorReadiness.selectionStrategy, 'current-operator-readiness-final-json')
    assert.equal(report.evidence.r9OwnerEvidenceOperatorReadiness.keyFields.executionPackRows.rowCount, REQUIRED_OWNER_ACTION_IDS.length)
    assert.deepEqual(
      report.evidence.r9OwnerEvidenceOperatorReadiness.keyFields.executionPackRows.rows.map(row => row.ownerActionId),
      REQUIRED_OWNER_ACTION_IDS
    )
    assert.equal(
      report.evidence.r9OwnerEvidenceOperatorReadiness.keyFields.executionPackRows.rows[0].safePreflightCommand,
      CURRENT_OPERATOR_SAFE_PREFLIGHT_COMMANDS_BY_ACTION['R9-ACTION-ADMIN-ZERO-EGRESS-CAPTURE']
    )
    assert.equal(
      report.evidence.r9OwnerEvidenceOperatorReadiness.keyFields.executionPackRows.allRowsHaveCurrentSafePreflightCommandIdentities,
      true
    )
    assert.equal(
      report.evidence.r9OwnerEvidenceOperatorReadiness.keyFields.executionPackRows.allRowsHaveCurrentDefaultForbiddenCommandIdentities,
      true
    )
    assert.equal(
      report.evidence.r9OwnerEvidenceOperatorReadiness.keyFields.executionPackRows.allRowsHaveCurrentClosureReviewDecisionFileNames,
      true
    )
    assert.equal(
      report.evidence.r9OwnerEvidenceOperatorReadiness.keyFields.executionPackRows.closureReviewDecisionFileNameCount,
      REQUIRED_OWNER_ACTION_IDS.length
    )
    assert.equal(
      report.evidence.r9OwnerEvidenceOperatorReadiness.keyFields.executionPackRows.uniqueClosureReviewDecisionFileNameCount,
      REQUIRED_OWNER_ACTION_IDS.length
    )
    assert.equal(
      report.evidence.r9OwnerEvidenceOperatorReadiness.keyFields.executionPackRows.plannedFileNameCount,
      OPERATOR_SUBMISSION_PACKET_FILE_COUNT * 2
    )
    assert.equal(
      report.evidence.r9OwnerEvidenceOperatorReadiness.keyFields.executionPackRows.uniquePlannedFileNameCount,
      OPERATOR_SUBMISSION_PACKET_FILE_COUNT * 2
    )
    assert.equal(report.evidence.r9OwnerEvidenceOperatorReadiness.keyFields.executionPackRows.allRowsKeepProductGateOpen, true)
    assert.equal(report.evidence.r9OwnerEvidenceOperatorReadiness.keyFields.executionPackRows.allRowsRequireClosureReviewDecision, true)
    assert.equal(report.evidence.r9OwnerEvidenceOperatorReadiness.keyFields.executionPackRows.allRowsHaveReviewChecklist, true)
    assert.deepEqual(
      report.evidence.r9OwnerEvidenceOperatorReadiness.keyFields.executionPackRows.rows[0].defaultForbiddenCommands,
      CURRENT_OPERATOR_DEFAULT_FORBIDDEN_COMMANDS_BY_ACTION['R9-ACTION-ADMIN-ZERO-EGRESS-CAPTURE']
    )
    assert.equal(
      report.evidence.r9OwnerEvidenceOperatorReadiness.keyFields.executionPackRows.totalSemanticRuleCount,
      OPERATOR_REQUIRED_SEMANTIC_RULE_COUNT
    )
    assert.equal(
      operatorReadinessExecutionPackSummaryIsCurrent(report.evidence.r9OwnerEvidenceOperatorReadiness.keyFields.executionPackRows),
      true,
      'operator readiness execution pack summary must preserve canonical gate, raw evidence, submission wrapper, review, and closure index fields'
    )
    const submittedExecutionPackSummary = cloneJson(
      report.evidence.r9OwnerEvidenceOperatorReadiness.keyFields.executionPackRows
    )
    const submittedSummaryRow = submittedExecutionPackSummary.rows.find(row =>
      row.ownerActionId === 'R9-ACTION-CLAUDE-COMPLETION-THEN-30MIN-ORACLE'
    )
    submittedSummaryRow.status = 'all-required-kinds-submitted'
    assert.equal(operatorReadinessExecutionPackSummaryIsCurrent(submittedExecutionPackSummary), true)
    submittedSummaryRow.status = 'unexpected-status'
    assert.equal(operatorReadinessExecutionPackSummaryIsCurrent(submittedExecutionPackSummary), false)
    const submittedOperatorReadiness = cloneJson(fixtures.ownerEvidenceOperatorReadiness)
    const submittedPlanRow = submittedOperatorReadiness.operatorPlan.find(row =>
      row.ownerActionId === 'R9-ACTION-CLAUDE-COMPLETION-THEN-30MIN-ORACLE'
    )
    const submittedExecutionRow = submittedOperatorReadiness.executionPack.rows.find(row =>
      row.ownerActionId === 'R9-ACTION-CLAUDE-COMPLETION-THEN-30MIN-ORACLE'
    )
    submittedPlanRow.status = 'all-required-kinds-submitted'
    submittedExecutionRow.status = 'all-required-kinds-submitted'
    assert.equal(operatorExecutionPackIsCurrent(submittedOperatorReadiness, artifactRoot), true)
    submittedExecutionRow.status = 'missing-required-kinds'
    assert.equal(operatorExecutionPackIsCurrent(submittedOperatorReadiness, artifactRoot), false)
    const submittedMachineGates = buildClosedMachineGates({ acceptedSubmissionCount: 2 })
    assert.match(
      submittedMachineGates.find(gate => gate.id === 'R9_OWNER_EVIDENCE_SUBMISSION_BOUNDARY').currentEvidence,
      /2 accepted submissions/u
    )
    assert.match(
      submittedMachineGates.find(gate => gate.id === 'R9_OWNER_EVIDENCE_OPERATOR_READINESS').currentEvidence,
      /accepted evidence at 2/u
    )
    const ownerReadinessGate = report.gates.find(gate => gate.id === 'R9_OWNER_EVIDENCE_OPERATOR_READINESS')
    assert.match(ownerReadinessGate.currentEvidence, /7 owner actions/u)
    assert.match(ownerReadinessGate.currentEvidence, /16 planned submission\/raw-evidence filenames/u)
    assert.match(ownerReadinessGate.currentEvidence, /10 review checklist items/u)
    assert.match(ownerReadinessGate.currentEvidence, /42 raw-evidence semantic review rules/u)
    assert.match(ownerReadinessGate.currentEvidence, /default-forbidden command quarantine/u)
    assert.match(ownerReadinessGate.currentEvidence, /closure-review decision boundaries/u)
    assert.match(ownerReadinessGate.currentEvidence, /accepted evidence at 0/u)
    assert.equal(report.evidence.r9OpenGateContractSync.fileName, CURRENT_OPEN_GATE_CONTRACT_SYNC_FILE_NAME)
    assert.equal(report.evidence.r9OpenGateContractSync.selectionStrategy, 'current-open-gate-contract-sync-final-json')
    assert.deepEqual(
      report.evidence.r9OpenGateContractSync.keyFields.currentContract
        .docPointerPromptCurrentStatusPointerDocumentIds,
      CURRENT_PROMPT_STATUS_POINTER_DOCUMENT_IDS
    )
    assert.deepEqual(
      report.evidence.r9OpenGateContractSync.keyFields.currentContract
        .docPointerCheckedArtifactIds,
      CURRENT_DOC_POINTER_CHECKED_ARTIFACT_IDS
    )
    assert.equal(
      report.evidence.r9OpenGateContractSync.keyFields.currentContract
        .docPointerPromptCurrentStatusPointerDocumentCount,
      CURRENT_PROMPT_STATUS_POINTER_DOCUMENT_IDS.length
    )
    assert.equal(report.evidence.r9OwnerEvidenceSubmissions.found, true, 'coverage-aware owner evidence report should be selected')
    assert.equal(report.evidence.r9OwnerEvidenceSubmissions.keyFields.coverageRowCount, REQUIRED_OWNER_ACTION_IDS.length)
    assert.deepEqual(report.evidence.r9OwnerEvidenceSubmissions.keyFields.allRequiredKindsSubmittedOwnerActionIds, [])
    assert.equal(report.assertions.ownerEvidenceSubmissionsCoverageAware, true)
    assert.equal(report.evidence.r9DocPointerSync.found, true, 'current operator-readiness doc pointer report should be selected')
    assert.equal(report.evidence.r9DocPointerSync.fileName, CURRENT_DOC_POINTER_SYNC_FINAL_FILE_NAME)
    assert.equal(report.evidence.r9DocPointerSync.selectionStrategy, 'current-operator-readiness-final-json')
    assert.deepEqual(report.evidence.r9DocPointerSync.keyFields.checkedDocumentIds, CURRENT_DOC_POINTER_CHECKED_DOCUMENT_IDS)
    assert.equal(report.evidence.r9DocPointerSync.keyFields.checkedDocumentIdsMatchContract, true)
    assert.equal(report.evidence.r9DocPointerSync.keyFields.promptCurrentStatusPointersCurrent, true)
    assert.deepEqual(report.evidence.r9DocPointerSync.keyFields.promptCurrentStatusPointerDocumentIds, ['master-prd', 'overview'])
    assert.equal(report.evidence.r9DocPointerSync.keyFields.promptCurrentStatusPointerDocumentCount, 2)
    assert.equal(
      report.evidence.r9DocPointerSync.keyFields.ownerEvidenceOperatorReadinessRow.path,
      CURRENT_DOC_POINTER_SYNC_CHAIN.ownerEvidenceOperatorReadiness
    )
    assert.equal(report.evidence.r9DocPointerSync.keyFields.ownerEvidenceOperatorReadinessRow.passed, true)
    assert.equal(
      report.evidence.r9DocPointerSync.keyFields.ownerEvidenceOperatorReadinessRow.templateBindingsCurrent,
      true
    )
    assert.equal(
      report.evidence.r9DocPointerSync.keyFields.ownerEvidenceOperatorReadinessRow.operatorExecutionPackRowsMirrored,
      true
    )
    assert.equal(
      report.evidence.r9DocPointerSync.keyFields.ownerEvidenceOperatorReadinessRow.operatorExecutionPackRows.rowCount,
      REQUIRED_OWNER_ACTION_IDS.length
    )
    assert.equal(
      report.evidence.r9DocPointerSync.keyFields.ownerEvidenceOperatorReadinessRow.operatorExecutionPackRows.plannedFileNameCount,
      OPERATOR_SUBMISSION_PACKET_FILE_COUNT * 2
    )
    assert.equal(
      report.evidence.r9DocPointerSync.keyFields.ownerEvidenceOperatorReadinessRow.operatorExecutionPackRows.totalSemanticRuleCount,
      OPERATOR_REQUIRED_SEMANTIC_RULE_COUNT
    )
    assert.equal(report.evidence.r9DocPointerSync.keyFields.openGateContractSyncRow.path, CURRENT_DOC_POINTER_SYNC_CHAIN.openGateContractSync)
    assert.equal(report.evidence.r9DocPointerSync.keyFields.openGateContractSyncRow.passed, true)
    assert.equal(report.evidence.r9DocPointerSync.keyFields.openGateContractSyncRow.currentContractMirrored, true)
    assert.equal(
      report.evidence.r9DocPointerSync.keyFields.openGateContractSyncRow.selfTestCaseCount,
      CURRENT_OPEN_GATE_CONTRACT_SYNC_SELF_TEST_CASE_COUNT
    )
    assert.equal(report.evidence.r9DocPointerSync.keyFields.openGateContractSyncRow.selfTestFailedCaseCount, 0)
    assert.equal(
      report.evidence.r9DocPointerSync.keyFields.openGateContractSyncRow.docPointerSyncMatchesCanonicalContract,
      true
    )
    assert.equal(
      report.evidence.r9DocPointerSync.keyFields.openGateContractSyncRow.docPointerOwnerEvidenceOperatorReadinessRowCurrent,
      true
    )
    assert.equal(
      report.evidence.r9DocPointerSync.keyFields.openGateContractSyncRow.docPointerOwnerEvidenceOperatorReadinessRow.path,
      CURRENT_DOC_POINTER_SYNC_CHAIN.ownerEvidenceOperatorReadiness
    )
    assert.equal(
      report.evidence.r9DocPointerSync.keyFields.openGateContractSyncRow.docPointerOwnerEvidenceOperatorReadinessRow.current,
      true
    )
    assert.equal(
      report.evidence.r9DocPointerSync.keyFields.openGateContractSyncRow.docPointerOwnerEvidenceOperatorReadinessRow.templateBindingsCurrent,
      true
    )
    assert.equal(
      report.evidence.r9DocPointerSync.keyFields.openGateContractSyncRow.docPointerOwnerEvidenceOperatorReadinessRow.templateFileBindingDiskCheck.bindingCount,
      OPERATOR_SUBMISSION_PACKET_TEMPLATE_BINDING_COUNT
    )
    assert.equal(
      report.evidence.r9DocPointerSync.keyFields.openGateContractSyncRow.docPointerOwnerEvidenceOperatorReadinessRow.operatorExecutionPackRows.rowCount,
      REQUIRED_OWNER_ACTION_IDS.length
    )
    assert.equal(
      report.evidence.r9DocPointerSync.keyFields.openGateContractSyncRow.docPointerOwnerEvidenceOperatorReadinessRow.operatorExecutionPackRows.totalSemanticRuleCount,
      OPERATOR_REQUIRED_SEMANTIC_RULE_COUNT
    )
    assert.equal(report.evidence.r9DocPointerSync.keyFields.openGateContractSyncRow.currentContract.openGateCount, 7)
    assert.equal(report.evidence.r9DocPointerSync.keyFields.openGateContractSyncRow.currentContract.ownerActionCount, 7)
    assert.equal(report.evidence.r9DocPointerSync.keyFields.openGateContractSyncRow.currentContract.rawEvidenceKindCount, 8)
    assert.equal(
      report.evidence.r9DocPointerSync.keyFields.openGateContractSyncRow.currentContract.closedMachineGateCount,
      CURRENT_CLOSED_MACHINE_GATE_COUNT
    )
    assert.equal(
      report.evidence.r9DocPointerSync.keyFields.openGateContractSyncRow.currentContract.docPointerSelfTestCaseCount,
      CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT
    )
    assert.equal(
      report.evidence.r9DocPointerSync.keyFields.openGateContractSyncRow.currentContract.docPointerCheckedDocumentCount,
      CURRENT_DOC_POINTER_CHECKED_DOCUMENT_COUNT
    )
    assert.equal(
      report.evidence.r9DocPointerSync.keyFields.openGateContractSyncRow.currentContract.docPointerCheckedArtifactCount,
      CURRENT_DOC_POINTER_CHECKED_ARTIFACT_COUNT
    )
    assert.deepEqual(
      report.evidence.r9DocPointerSync.keyFields.openGateContractSyncRow.currentContract.docPointerCheckedArtifactIds,
      CURRENT_DOC_POINTER_CHECKED_ARTIFACT_IDS
    )
    assert.equal(
      report.evidence.r9DocPointerSync.keyFields.openGateContractSyncRow.currentContract
        .docPointerPromptCurrentStatusPointersCurrent,
      true
    )
    assert.deepEqual(
      report.evidence.r9DocPointerSync.keyFields.openGateContractSyncRow.currentContract
        .docPointerPromptCurrentStatusPointerDocumentIds,
      CURRENT_PROMPT_STATUS_POINTER_DOCUMENT_IDS
    )
    assert.equal(
      report.evidence.r9DocPointerSync.keyFields.openGateContractSyncRow.currentContract
        .docPointerPromptCurrentStatusPointerDocumentCount,
      CURRENT_PROMPT_STATUS_POINTER_DOCUMENT_IDS.length
    )
    assert.equal(
      report.evidence.r9DocPointerSync.keyFields.openGateContractSyncRow.currentContract.allRequiredKindsSubmittedOwnerActionCount,
      0
    )
    assert.deepEqual(
      report.evidence.r9DocPointerSync.keyFields.openGateContractSyncRow.currentContract.allRequiredKindsSubmittedOwnerActionIds,
      []
    )
    assert.equal(
      report.evidence.r9DocPointerSync.keyFields.openGateContractSyncRow.currentContract.missingOwnerActionCount,
      7
    )
    assert.deepEqual(
      report.evidence.r9DocPointerSync.keyFields.openGateContractSyncRow.currentContract.missingOwnerActionIds,
      REQUIRED_OWNER_ACTION_IDS
    )
    assert.deepEqual(
      report.evidence.r9DocPointerSync.keyFields.openGateContractSyncRow.currentContract.docPointerCheckedDocumentIds,
      CURRENT_DOC_POINTER_CHECKED_DOCUMENT_IDS
    )
    assert.equal(
      report.evidence.r9DocPointerSync.keyFields.openGateContractSyncRow.docPointerNoWindowSuiteRow.path,
      CURRENT_DOC_POINTER_SYNC_CHAIN.noWindowSuite
    )
    assert.equal(
      report.evidence.r9DocPointerSync.keyFields.openGateContractSyncRow.docPointerNoWindowSuiteRow.current,
      true
    )
    assert.equal(
      report.evidence.r9DocPointerSync.keyFields.openGateContractSyncRow.docPointerNoWindowSuiteRowCurrent,
      true
    )
    assert.equal(
      report.evidence.r9DocPointerSync.keyFields.openGateContractSyncRow.docPointerNoWindowSuiteRow
        .childFreshness.docPointerChildCheckedArtifactIdsCurrent,
      true
    )
    assert.equal(
      report.evidence.r9DocPointerSync.keyFields.openGateContractSyncRow.docPointerNoWindowSuiteRow
        .openGateContractSyncChildOwnerReadinessSafePreflightRowCount,
      REQUIRED_NO_WINDOW_REPEAT_COUNT
    )
    assert.equal(report.evidence.r9DocPointerSync.keyFields.noWindowSuiteRow.path, CURRENT_DOC_POINTER_SYNC_CHAIN.noWindowSuite)
    assert.equal(report.evidence.r9DocPointerSync.keyFields.noWindowSuiteRow.passed, true)
    assert.equal(report.evidence.r9DocPointerSync.keyFields.noWindowSuiteRow.allRequiredChildFreshnessFieldsPresent, true)
    assert.equal(report.evidence.r9DocPointerSync.keyFields.noWindowSuiteRow.childFreshness.proofIdsMatchCurrentContract, true)
    assert.equal(report.evidence.r9DocPointerSync.keyFields.noWindowSuiteRow.childFreshness.childProofSelfTestCountsCurrent, true)
    assert.equal(report.evidence.r9DocPointerSync.keyFields.noWindowSuiteRow.childFreshness.successWorkspaceCleanupSafe, true)
    assert.equal(
      report.evidence.r9DocPointerSync.keyFields.noWindowSuiteRow.childFreshness
        .childArtifactRetentionSemanticsCurrent,
      true
    )
    assert.equal(report.evidence.r9DocPointerSync.keyFields.noWindowSuiteRow.temporaryWorkspaceCleanupCleaned, true)
    assert.equal(report.evidence.r9DocPointerSync.keyFields.noWindowSuiteRow.childFreshness.commandSafetyChildCurrent, true)
    assert.equal(report.evidence.r9DocPointerSync.keyFields.noWindowSuiteRow.childFreshness.docPointerChildStaleReferenceCountsCurrent, true)
    assert.equal(report.evidence.r9DocPointerSync.keyFields.noWindowSuiteRow.childFreshness.docPointerChildCheckedDocumentIdsCurrent, true)
    assert.equal(report.evidence.r9DocPointerSync.keyFields.noWindowSuiteRow.childFreshness.docPointerChildCheckedArtifactIdsCurrent, true)
    assert.equal(report.evidence.r9DocPointerSync.keyFields.noWindowSuiteRow.childFreshness.actionDossierChildCurrent, true)
    assert.equal(report.evidence.r9DocPointerSync.keyFields.noWindowSuiteRow.childFreshness.completionAuditChildCurrent, true)
    assert.equal(report.evidence.r9DocPointerSync.keyFields.noWindowSuiteRow.childFreshness.openGateContractSyncChildCurrent, true)
    assert.equal(
      report.evidence.r9DocPointerSync.keyFields.noWindowSuiteRow.childFreshness.openGateContractSyncChildArtifactSelectionCurrent,
      true
    )
    assert.equal(
      report.evidence.r9DocPointerSync.keyFields.noWindowSuiteRow
        .openGateContractSyncChildOwnerReadinessSafePreflightProofCount,
      REQUIRED_NO_WINDOW_REPEAT_COUNT
    )
    assert.equal(
      report.evidence.r9DocPointerSync.keyFields.noWindowSuiteRow
        .openGateContractSyncChildOwnerReadinessSafePreflightRowCount,
      REQUIRED_NO_WINDOW_REPEAT_COUNT
    )
    assert.equal(
      report.evidence.r9DocPointerSync.keyFields.noWindowSuiteRow
        .expectedOpenGateContractSyncChildOwnerReadinessSafePreflightRowCount,
      REQUIRED_NO_WINDOW_REPEAT_COUNT
    )
    assert.equal(
      report.evidence.r9DocPointerSync.keyFields.noWindowSuiteRow
        .childFreshness.openGateContractSyncChildOwnerReadinessSafePreflightRowsCurrent,
      true
    )
    assert.equal(report.evidence.r9DocPointerSync.keyFields.noWindowSuiteRow.childFreshness.ownerEvidenceSubmissionsChildCurrent, true)
    assert.equal(report.evidence.r9DocPointerSync.keyFields.noWindowSuiteRow.ownerEvidenceSubmissionsChildSelfTestCaseCount, CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT)
    assert.equal(report.evidence.r9DocPointerSync.keyFields.noWindowSuiteRow.expectedOwnerEvidenceSubmissionsSelfTestCaseCount, CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT)
    assert.equal(report.evidence.r9DocPointerSync.keyFields.noWindowSuiteRow.childFreshness.ownerEvidenceSubmissionsChildSelfTestCaseCountCurrent, true)
    assert.equal(report.evidence.r9DocPointerSync.keyFields.noWindowSuiteRow.childFreshness.operatorReadinessChildCurrent, true)
    assert.equal(report.evidence.r9DocPointerSync.keyFields.finalReadinessRow.path, CURRENT_DOC_POINTER_SYNC_CHAIN.finalReadiness)
    assert.equal(report.evidence.r9DocPointerSync.keyFields.finalReadinessRow.passed, true)
    assert.equal(report.evidence.r9DocPointerSync.keyFields.finalReadinessRow.canonicalArtifactFailedSidecarsAbsent, true)
    assert.equal(report.evidence.r9DocPointerSync.keyFields.finalReadinessRow.canonicalArtifactTransientReportsAbsent, true)
    assert.equal(report.evidence.r9DocPointerSync.keyFields.finalReadinessRow.currentEvidenceDiskArtifactBindingsCurrent, true)
    assert.equal(report.evidence.r9DocPointerSync.keyFields.finalReadinessRow.failedSidecarCount, 0)
    assert.equal(report.evidence.r9DocPointerSync.keyFields.finalReadinessRow.transientArtifactCount, 0)
    assert.equal(report.evidence.r9DocPointerSync.keyFields.finalReadinessRow.requiresFailedSidecarInspection, false)
    assert.equal(report.evidence.r9DocPointerSync.keyFields.finalReadinessRow.sidecarHygieneMirrored, true)
    assert.equal(report.evidence.r9DocPointerSync.keyFields.finalReadinessRow.operatorExecutionPackRowsMirrored, true)
    assert.equal(
      report.evidence.r9DocPointerSync.keyFields.finalReadinessRow.operatorExecutionPackRows.canonicalGateBindingsMirrored,
      true
    )
    assert.equal(
      report.evidence.r9DocPointerSync.keyFields.finalReadinessRow.operatorExecutionPackRows.rowCount,
      REQUIRED_OWNER_ACTION_IDS.length
    )
    assert.equal(
      report.evidence.r9DocPointerSync.keyFields.finalReadinessRow.topLevelCompletionSummaryMirrored,
      true
    )
    assert.equal(
      report.evidence.r9DocPointerSync.keyFields.finalReadinessRow.topLevelCompletionSummary.acceptedSubmissionCount,
      0
    )
    assert.equal(
      report.evidence.r9DocPointerSync.keyFields.finalReadinessRow.topLevelCompletionSummary.missingOwnerActionCount,
      REQUIRED_OWNER_ACTION_IDS.length
    )
    assert.deepEqual(
      report.evidence.r9DocPointerSync.keyFields.finalReadinessRow.topLevelCompletionSummary.missingOwnerActionIds,
      REQUIRED_OWNER_ACTION_IDS
    )
    const docPointerGate = report.gates.find(gate => gate.id === 'R9_DOC_POINTER_SYNC_GUARD')
    assert.match(docPointerGate.currentEvidence, /fourteen current docs/u)
    assert.match(docPointerGate.currentEvidence, /eleven current artifacts/u)
    assert.match(docPointerGate.currentEvidence, /command safety/u)
    assert.match(docPointerGate.currentEvidence, /operator-readiness final chain/u)
    assert.match(docPointerGate.currentEvidence, /final readiness selects incoming owner evidence/u)
    assert.doesNotMatch(docPointerGate.currentEvidence, /point at the template-pack-current chain/u)
    const wrongDocIdFixture = cloneJson(fixtures.docPointerSync)
    wrongDocIdFixture.documentValidation.checked[0].id = 'wrong-doc-pointer-id'
    assert.equal(
      docPointerSyncIsCurrent(wrongDocIdFixture),
      false,
      'final readiness must reject a doc-pointer artifact whose checked document id set does not match the current R9 contract'
    )
    const missingDiskBindingFixture = cloneJson(fixtures.docPointerSync)
    delete missingDiskBindingFixture.artifactValidation.checked
      .find(row => row.id === 'final-readiness')
      .diskArtifactBinding
    assert.equal(
      docPointerSyncIsCurrent(missingDiskBindingFixture),
      false,
      'final readiness must reject a doc-pointer artifact whose checked artifact rows do not expose disk artifact bindings'
    )
    const missingPromptStatusAssertionFixture = cloneJson(fixtures.docPointerSync)
    delete missingPromptStatusAssertionFixture.assertions.promptCurrentStatusPointersCurrent
    assert.equal(
      docPointerSyncIsCurrent(missingPromptStatusAssertionFixture),
      false,
      'final readiness must reject a doc-pointer artifact without the durable prompt current-status assertion'
    )
    assert.equal(report.evidence.r9OpenGateContractSync.fileName, CURRENT_OPEN_GATE_CONTRACT_SYNC_FILE_NAME)
    assert.equal(report.evidence.r9DocPointerSync.fileName, CURRENT_DOC_POINTER_SYNC_FINAL_FILE_NAME)

    const failedContractSync = cloneJson(fixtures.openGateContractSync)
    failedContractSync.allPassed = false
    failedContractSync.assertions.docPointerSyncMatchesCanonicalContract = false
    const failedContractSidecarPath = writeJsonArtifact(
      artifactRoot,
      'r9-open-gate-contract-sync',
      'r9-open-gate-contract-sync.failed-2026-06-18T00-01-00-000Z.json',
      failedContractSync
    )
    const failedDocPointerSync = cloneJson(fixtures.docPointerSync)
    failedDocPointerSync.allPassed = false
    failedDocPointerSync.assertions.noWindowSuiteDocPointerChildStaleReferenceCountsCurrent = false
    const failedDocPointerSidecarPath = writeJsonArtifact(
      artifactRoot,
      'r9-doc-pointer-sync',
      CURRENT_DOC_POINTER_SYNC_FINAL_FILE_NAME.replace(/\.json$/u, '.failed-2026-06-18T00-01-00-000Z.json'),
      failedDocPointerSync
    )
    const failedSidecarMtime = new Date('2026-06-18T00:01:00.000Z')
    utimesSync(failedContractSidecarPath, failedSidecarMtime, failedSidecarMtime)
    utimesSync(failedDocPointerSidecarPath, failedSidecarMtime, failedSidecarMtime)
    const sidecarPollutedReport = buildOpenGatesReadinessReport({
      artifactRoot,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    assert.equal(sidecarPollutedReport.allPassed, false, 'unresolved failed sidecars must fail final readiness hygiene')
    assert.equal(sidecarPollutedReport.assertions.canonicalArtifactFailedSidecarsAbsent, false)
    assert.equal(sidecarPollutedReport.artifactHygiene.failedSidecarCount, 2)
    assert.equal(sidecarPollutedReport.evidence.r9OpenGateContractSync.fileName, CURRENT_OPEN_GATE_CONTRACT_SYNC_FILE_NAME)
    assert.equal(sidecarPollutedReport.evidence.r9DocPointerSync.fileName, CURRENT_DOC_POINTER_SYNC_FINAL_FILE_NAME)
    rmSync(failedContractSidecarPath, { force: true })
    rmSync(failedDocPointerSidecarPath, { force: true })
    const cleanedSidecarReport = buildOpenGatesReadinessReport({
      artifactRoot,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    assert.equal(cleanedSidecarReport.allPassed, true, 'removing inspected failed sidecars should restore readiness')

    const strictEvidencePollutionCases = [
      {
        category: 'request-continue-policy',
        fileName: '2026-06-20T00-00-00-000Z-request-continue-policy.json',
        canonicalFileName: CURRENT_REQUEST_CONTINUE_POLICY_FILE_NAME,
        canonicalJson: fixtures.requestContinuePolicy,
        json: {
          ...fixtures.requestContinuePolicy,
          cases: fixtures.requestContinuePolicy.cases.map((item, index) => ({
            ...item,
            passed: index === 0 ? false : item.passed
          }))
        },
        assertionName: 'requestContinuePolicyArtifactPassed',
        evidenceKey: 'requestContinuePolicy'
      },
      {
        category: 'visible-terminal-consent',
        fileName: '2026-06-20T00-00-00-000Z-visible-terminal-consent.json',
        canonicalFileName: CURRENT_VISIBLE_TERMINAL_CONSENT_FILE_NAME,
        canonicalJson: fixtures.visibleTerminalConsent,
        json: {
          ...fixtures.visibleTerminalConsent,
          consentEnv: {
            ...fixtures.visibleTerminalConsent.consentEnv,
            present: true
          },
          vitest: {
            ...fixtures.visibleTerminalConsent.vitest,
            failedTests: 1,
            timedOut: true
          },
          assertions: {
            ...fixtures.visibleTerminalConsent.assertions,
            commonConsentUnset: false,
            noFailures: false,
            proofDidNotTimeOut: false
          }
        },
        assertionName: 'visibleTerminalConsentArtifactPassed',
        evidenceKey: 'visibleTerminalConsent'
      },
      {
        category: 'claude-completion-readiness',
        fileName: '2026-06-20T00-00-00-000Z-claude-completion-readiness.json',
        canonicalFileName: CURRENT_CLAUDE_COMPLETION_READINESS_FILE_NAME,
        canonicalJson: fixtures.claudeCompletionReadiness,
        json: {
          ...fixtures.claudeCompletionReadiness,
          completionReady: true,
          blocked: false,
          directSmoke: {
            ...fixtures.claudeCompletionReadiness.directSmoke,
            ok: true,
            timedOut: false,
            tokenObserved: true
          }
        },
        assertionName: 'claudeCompletionReadinessRecordedTruthfully',
        evidenceKey: 'claudeCompletionReadiness'
      },
      {
        category: 'r9-real-cli-readiness',
        fileName: '2026-06-20T00-00-00-000Z-r9-real-cli-readiness.json',
        canonicalFileName: CURRENT_REAL_CLI_READINESS_FILE_NAME,
        canonicalJson: fixtures.realCliReadiness,
        json: {
          ...fixtures.realCliReadiness,
          readyForAuthBackedLiveMatrix: true,
          tools: fixtures.realCliReadiness.tools.map(tool => ({
            ...tool,
            blockers: []
          }))
        },
        assertionName: 'realCliReadinessRecordedTruthfully',
        evidenceKey: 'r9RealCliReadiness'
      },
      {
        category: 'startup-no-false-complete',
        fileName: '2026-06-21T00-00-00-000Z-startup-no-false-complete.json',
        canonicalFileName: CURRENT_STARTUP_NO_FALSE_COMPLETE_FILE_NAME,
        canonicalJson: fixtures.startupNoFalseComplete,
        json: (() => {
          const json = cloneJson(fixtures.startupNoFalseComplete)
          json.summary.failedCaseCount = 1
          json.summary.failedCases = [CURRENT_STARTUP_NO_FALSE_COMPLETE_REQUIRED_CASES[0]]
          return json
        })(),
        assertionName: 'startupReplayArtifactPassed',
        evidenceKey: 'startupNoFalseComplete'
      },
      {
        category: 'taskmgr-parity',
        fileName: '2026-06-21T00-00-00-000Z-taskmgr-parity.json',
        canonicalFileName: CURRENT_TASKMGR_PARITY_FILE_NAME,
        canonicalJson: fixtures.taskmgrParity,
        json: (() => {
          const json = cloneJson(fixtures.taskmgrParity)
          json.assertions.rawProcessSourceObservable = false
          delete json.summary.allModeRawProcessEnumeration
          return json
        })(),
        assertionName: 'taskmgrParityArtifactPassed',
        evidenceKey: 'taskmgrParity'
      },
      {
        category: 'r9-no-window-proof-suite',
        fileName: '2026-06-21T00-00-00-000Z-r9-no-window-proof-suite-10x.json',
        canonicalFileName: CURRENT_NO_WINDOW_SUITE_FILE_NAME,
        canonicalJson: fixtures.noWindowSuite,
        json: (() => {
          const json = cloneJson(fixtures.noWindowSuite)
          json.suite.repeatCount = REQUIRED_NO_WINDOW_REPEAT_COUNT - 1
          json.suite.totalProofRuns = (REQUIRED_NO_WINDOW_REPEAT_COUNT - 1) * REQUIRED_NO_WINDOW_PROOF_COUNT_PER_ROUND
          json.rounds = json.rounds.slice(0, REQUIRED_NO_WINDOW_REPEAT_COUNT - 1)
          return json
        })(),
        assertionName: 'noWindowProofSuite10xPassed',
        evidenceKey: 'r9NoWindowProofSuite10x'
      },
      {
        category: 'proof-wrapper-timeouts',
        fileName: '2026-06-21T00-00-00-000Z-proof-wrapper-timeouts.json',
        canonicalFileName: CURRENT_PROOF_WRAPPER_TIMEOUTS_FILE_NAME,
        canonicalJson: fixtures.proofWrapperTimeouts,
        json: (() => {
          const json = cloneJson(fixtures.proofWrapperTimeouts)
          json.checkedFiles.pop()
          json.checkedFileCount -= 1
          return json
        })(),
        assertionName: 'proofWrapperTimeoutGuardPassed',
        evidenceKey: 'proofWrapperTimeouts'
      },
      {
        category: 'zero-egress-readiness',
        fileName: '2026-06-21T00-00-00-000Z-zero-egress-readiness.json',
        canonicalFileName: CURRENT_ZERO_EGRESS_READINESS_FILE_NAME,
        canonicalJson: fixtures.zeroEgressReadiness,
        json: {
          ...fixtures.zeroEgressReadiness,
          proofKind: 'zero-egress-readiness'
        },
        assertionName: 'zeroEgressReadinessRecordedTruthfully',
        evidenceKey: 'zeroEgressReadiness'
      },
      {
        category: 'zero-egress-capture',
        fileName: '2026-06-21T00-00-00-000Z-zero-egress-preflight.json',
        canonicalFileName: CURRENT_ZERO_EGRESS_PREFLIGHT_FILE_NAME,
        canonicalJson: fixtures.zeroEgressPreflight,
        json: (() => {
          const json = cloneJson(fixtures.zeroEgressPreflight)
          delete json.proofKind
          return json
        })(),
        assertionName: 'zeroEgressPreflightRecordedTruthfully',
        evidenceKey: 'zeroEgressPreflight'
      },
      {
        category: 'zero-egress-capture',
        fileName: '2026-06-21T00-00-00-000Z-zero-egress-capture-blocked.json',
        canonicalFileName: CURRENT_ZERO_EGRESS_BLOCKED_CAPTURE_FILE_NAME,
        canonicalJson: fixtures.zeroEgressBlockedCapture,
        json: (() => {
          const json = cloneJson(fixtures.zeroEgressBlockedCapture)
          json.preflight.administrator.isAdministrator = true
          return json
        })(),
        assertionName: 'zeroEgressBlockedCaptureRecordedTruthfully',
        evidenceKey: 'zeroEgressBlockedCapture'
      }
    ]
    const newerThanFixtureMtime = new Date(Date.now() + 60_000)
    for (const pollutionCase of strictEvidencePollutionCases) {
      const pollutedArtifactPath = writeJsonArtifact(
        artifactRoot,
        pollutionCase.category,
        pollutionCase.fileName,
        pollutionCase.json
      )
      utimesSync(
        pollutedArtifactPath,
        newerThanFixtureMtime,
        newerThanFixtureMtime
      )
      const pollutedReport = buildOpenGatesReadinessReport({
        artifactRoot,
        generatedAt: new Date('2026-06-08T00:00:00.000Z')
      })
      assert.equal(pollutedReport.allPassed, true, `newer non-canonical ${pollutionCase.category} artifact must not replace canonical readiness evidence`)
      assert.equal(pollutedReport.evidence[pollutionCase.evidenceKey].fileName, pollutionCase.canonicalFileName)
      rmSync(pollutedArtifactPath, { force: true })

      writeJsonArtifact(
        artifactRoot,
        pollutionCase.category,
        pollutionCase.canonicalFileName,
        pollutionCase.json
      )
      const canonicalDriftReport = buildOpenGatesReadinessReport({
        artifactRoot,
        generatedAt: new Date('2026-06-08T00:00:00.000Z')
      })
      assert.equal(canonicalDriftReport.allPassed, false, `malformed canonical ${pollutionCase.category} artifact must fail readiness`)
      assert.equal(canonicalDriftReport.assertions[pollutionCase.assertionName], false)
      assert.equal(canonicalDriftReport.evidence[pollutionCase.evidenceKey].fileName, pollutionCase.canonicalFileName)
      writeJsonArtifact(
        artifactRoot,
        pollutionCase.category,
        pollutionCase.canonicalFileName,
        pollutionCase.canonicalJson
      )
    }

    const canonicalPollutionCases = [
      {
        category: 'r9-no-window-command-safety',
        fileName: '2026-06-20T00-00-00-000Z-r9-no-window-command-safety.json',
        json: fixtures.r9NoWindowCommandSafety,
        assertionName: 'noWindowCommandSafetyGuardPassed',
        evidenceKey: 'r9NoWindowCommandSafety'
      },
      {
        category: 'r9-open-gate-action-dossier',
        fileName: '2026-06-20T00-00-00-000Z-r9-open-gate-action-dossier.json',
        json: fixtures.actionDossier,
        assertionName: 'openGateActionDossierPassed',
        evidenceKey: 'openGateActionDossier'
      },
      {
        category: 'r9-completion-audit',
        fileName: '2026-06-20T00-00-00-000Z-r9-completion-audit.json',
        json: fixtures.completionAudit,
        assertionName: 'r9CompletionAuditPassed',
        evidenceKey: 'r9CompletionAudit'
      },
      {
        category: 'r9-owner-evidence-operator-readiness',
        fileName: '2026-06-20T00-00-00-000Z-r9-owner-evidence-operator-readiness.json',
        json: fixtures.ownerEvidenceOperatorReadiness,
        assertionName: 'ownerEvidenceOperatorReadinessPassed',
        evidenceKey: 'r9OwnerEvidenceOperatorReadiness'
      },
      {
        category: 'r9-open-gate-contract-sync',
        fileName: '2026-06-20T00-00-00-000Z-r9-open-gate-contract-sync.json',
        json: fixtures.openGateContractSync,
        assertionName: 'openGateContractSyncGuardPassed',
        evidenceKey: 'r9OpenGateContractSync'
      }
    ]
    for (const pollutionCase of canonicalPollutionCases) {
      const pollutedArtifactPath = writeJsonArtifact(
        artifactRoot,
        pollutionCase.category,
        pollutionCase.fileName,
        pollutionCase.json
      )
      utimesSync(
        pollutedArtifactPath,
        newerThanFixtureMtime,
        newerThanFixtureMtime
      )
      const pollutedReport = buildOpenGatesReadinessReport({
        artifactRoot,
        generatedAt: new Date('2026-06-08T00:00:00.000Z')
      })
      assert.equal(pollutedReport.allPassed, false, `newer non-canonical ${pollutionCase.category} artifact must fail readiness`)
      assert.equal(pollutedReport.assertions[pollutionCase.assertionName], false)
      assert.equal(pollutedReport.evidence[pollutionCase.evidenceKey].fileName, pollutionCase.fileName)
      rmSync(pollutedArtifactPath, { force: true })
    }
  })
  cases.push({ name: 'base artifact set passes while keeping R9 incomplete', expectedFailedAssertions: [] })
  cases.push({ name: 'top-level completion summary mirrors completion guard', expectedFailedAssertions: [] })
  cases.push({
    name: 'canonical artifact failed sidecars fail readiness hygiene without replacing canonical evidence',
    expectedFailedAssertions: ['canonicalArtifactFailedSidecarsAbsent']
  })

  withTempArtifactRoot(artifactRoot => {
    writeSelfTestArtifacts(artifactRoot)
    const canonicalPath = canonicalFinalReadinessReportPath(artifactRoot)
    const passingReport = buildOpenGatesReadinessReport({
      artifactRoot,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    const passingWrite = writeReadinessReport(canonicalPath, passingReport, { artifactRoot })
    assert.equal(passingWrite.preservedCanonical, false)
    assert.equal(readJson(canonicalPath).allPassed, true)

    const failingReport = JSON.parse(JSON.stringify(passingReport))
    failingReport.allPassed = false
    failingReport.assertions.docPointerSyncGuardPassed = false
    const failingWrite = writeReadinessReport(canonicalPath, failingReport, { artifactRoot })
    assert.equal(failingWrite.preservedCanonical, true)
    assert.notEqual(failingWrite.reportPath, canonicalPath)
    assert.equal(readJson(canonicalPath).allPassed, true, 'passing canonical final readiness must be preserved')
    assert.equal(readJson(failingWrite.reportPath).allPassed, false, 'failed strict run must still be recorded as sidecar evidence')
  })
  cases.push({ name: 'failed canonical final readiness write preserves existing passing report', expectedFailedAssertions: [] })

  withTempArtifactRoot(artifactRoot => {
    const fixtures = baseSelfTestArtifacts()
    const acceptedOwnerActionId = REQUIRED_OWNER_ACTION_IDS[0]
    const acceptedRow = fixtures.ownerEvidenceSubmissions.coverageMatrix
      .find(row => row.ownerActionId === acceptedOwnerActionId)
    acceptedRow.status = 'all-required-kinds-submitted'
    acceptedRow.acceptedRawEvidenceKinds = [...acceptedRow.requiredRawEvidenceKinds]
    acceptedRow.missingRawEvidenceKinds = []
    acceptedRow.acceptedSubmissionCount = 1
    fixtures.ownerEvidenceSubmissions.submissionSummary.discoveredSubmissionCount = 1
    fixtures.ownerEvidenceSubmissions.submissionSummary.acceptedSubmissionCount = 1
    fixtures.ownerEvidenceSubmissions.submissionSummary.schemaAcceptedSubmissionCount = 1
    fixtures.ownerEvidenceSubmissions.submissionSummary.blockedSubmissionCount = 0
    fixtures.ownerEvidenceSubmissions.submissionSummary.reviewRejectedSubmissionCount = 0
    fixtures.ownerEvidenceSubmissions.submissionSummary.rejectedSubmissionCount = 0
    fixtures.ownerEvidenceSubmissions.submissionSummary.acceptedOwnerActionIds = [acceptedOwnerActionId]
    fixtures.ownerEvidenceSubmissions.submissionSummary.allRequiredKindsSubmittedOwnerActionIds = [acceptedOwnerActionId]
    fixtures.ownerEvidenceSubmissions.submissionSummary.missingOwnerActionIds = REQUIRED_OWNER_ACTION_IDS.slice(1)
    fixtures.ownerEvidenceSubmissions.submissionSummary.missingRequiredEvidenceOwnerActionIds = REQUIRED_OWNER_ACTION_IDS.slice(1)
    fixtures.ownerEvidenceSubmissions.submissionSummary.plannedFileIdentityMatchedSubmissionCount = 1
    fixtures.ownerEvidenceSubmissions.submissionSummary.schemaAcceptedSubmissionsWithPlannedFileIdentities = 1
    fixtures.ownerEvidenceSubmissions.submissionSummary.acceptedSubmissionsWithPlannedFileIdentities = 1
    fixtures.ownerEvidenceSubmissions.submissions = [
      selfTestAcceptedOwnerEvidenceSubmissionEntry(
        acceptedOwnerActionId,
        acceptedRow.requiredRawEvidenceKinds[0]
      )
    ]
    refreshOwnerEvidenceClosureContractFixture(fixtures.ownerEvidenceSubmissions)
    fixtures.ownerEvidenceSubmissions.auditManifest.summary.acceptedSubmissionCount = 1
    fixtures.ownerEvidenceSubmissions.auditManifest.summary.schemaAcceptedSubmissionCount = 1
    fixtures.ownerEvidenceSubmissions.auditManifest.summary.blockedSubmissionCount = 0
    fixtures.ownerEvidenceSubmissions.auditManifest.summary.reviewRejectedSubmissionCount = 0
    fixtures.ownerEvidenceSubmissions.auditManifest.summary.rejectedSubmissionCount = 0
    syncSelfTestClosureStateMirrors(fixtures)
    writeSelfTestArtifacts(artifactRoot, fixtures)
    const report = buildOpenGatesReadinessReport({
      artifactRoot,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    assert.equal(report.allPassed, true, 'partial accepted owner evidence should remain a valid incomplete ledger state')
    assert.equal(report.readyToClaimR9Complete, false, 'partial accepted owner evidence must not claim R9 complete')
    assert.equal(report.completionGuard.acceptedSubmissionCount, 1)
    assert.equal(report.completionGuard.schemaAcceptedSubmissionCount, 1)
    assert.equal(report.completionGuard.blockedSubmissionCount, 0)
    assert.equal(report.completionGuard.reviewRejectedSubmissionCount, 0)
    assert.equal(report.completionGuard.rejectedSubmissionCount, 0)
    assert.equal(report.completionGuard.allRequiredKindsSubmittedOwnerActionCount, 1)
    assert.deepEqual(report.completionGuard.allRequiredKindsSubmittedOwnerActionIds, [acceptedOwnerActionId])
    assert.equal(report.completionGuard.missingOwnerActionCount, REQUIRED_OWNER_ACTION_IDS.length - 1)
    assert.deepEqual(report.completionGuard.missingOwnerActionIds, REQUIRED_OWNER_ACTION_IDS.slice(1))
    assert.equal(report.assertions.completionGuardMirrorsOwnerEvidenceSummary, true)
  })
  cases.push({ name: 'completion guard mirrors partial owner evidence without claiming completion', expectedFailedAssertions: [] })

  withTempArtifactRoot(artifactRoot => {
    const fixtures = baseSelfTestArtifacts()
    markEveryOwnerEvidenceActionSubmitted(fixtures.ownerEvidenceSubmissions)
    syncSelfTestClosureStateMirrors(fixtures)
    writeSelfTestArtifacts(artifactRoot, fixtures)
    const report = buildOpenGatesReadinessReport({
      artifactRoot,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    const expectedOpenGateIds = buildOpenGates().map(gate => gate.id)
    assert.equal(report.allPassed, true, 'fully submitted owner evidence should remain a valid incomplete ledger state')
    assert.equal(report.readyToClaimR9Complete, false, 'fully submitted owner evidence must not claim R9 complete while product gates stay open')
    assert.equal(report.completionGuard.openGateCount, expectedOpenGateIds.length)
    assert.deepEqual(report.completionGuard.openGateIds, expectedOpenGateIds)
    assert.equal(report.completionGuard.acceptedSubmissionCount, 8)
    assert.equal(report.completionGuard.schemaAcceptedSubmissionCount, 8)
    assert.equal(report.completionGuard.allRequiredKindsSubmittedOwnerActionCount, REQUIRED_OWNER_ACTION_IDS.length)
    assert.deepEqual(report.completionGuard.allRequiredKindsSubmittedOwnerActionIds, REQUIRED_OWNER_ACTION_IDS)
    assert.equal(report.completionGuard.missingOwnerActionCount, 0)
    assert.deepEqual(report.completionGuard.missingOwnerActionIds, [])
    assert.equal(report.assertions.ownerEvidenceSubmissionsNotMisclassifiedAsGateClosure, true)
    assert.equal(report.assertions.completionGuardMirrorsOwnerEvidenceSummary, true)
    assert.equal(report.assertions.completionGuardRejectsCurrentState, true)
  })
  cases.push({ name: 'completion guard rejects fully submitted owner evidence while product gates remain open', expectedFailedAssertions: [] })

  {
    const ownerEvidence = ownerEvidenceSubmissionsFixture()
    markEveryOwnerEvidenceActionSubmitted(ownerEvidence)
    approveEveryOwnerEvidenceActionClosure(ownerEvidence)
    assert.equal(
      ownerEvidenceClosureReviewContractIsCurrent(
        ownerEvidence,
        OWNER_EVIDENCE_ACTION_COVERAGE_REQUIREMENTS
      ),
      true
    )
    const productGates = buildOpenGates(ownerEvidence)
    assert.equal(productGates.length, REQUIRED_OPEN_GATES.length)
    assert(productGates.every(gateRow => gateRow.productGateClosed === true))
    assert.deepEqual(productGates.map(gateRow => gateRow.id), REQUIRED_OPEN_GATES)
  }
  cases.push({ name: 'all complete evidence plus independent approved decisions closes exactly the seven product gates', expectedFailedAssertions: [] })

  withTempArtifactRoot(artifactRoot => {
    const fixtures = baseSelfTestArtifacts()
    fixtures.ownerEvidenceSubmissions.submissionSummary.discoveredSubmissionCount = 1
    fixtures.ownerEvidenceSubmissions.submissionSummary.acceptedSubmissionCount = 0
    fixtures.ownerEvidenceSubmissions.submissionSummary.schemaAcceptedSubmissionCount = 1
    fixtures.ownerEvidenceSubmissions.submissionSummary.blockedSubmissionCount = 1
    fixtures.ownerEvidenceSubmissions.submissionSummary.reviewRejectedSubmissionCount = 0
    fixtures.ownerEvidenceSubmissions.submissionSummary.rejectedSubmissionCount = 0
    fixtures.ownerEvidenceSubmissions.submissionSummary.plannedFileIdentityMatchedSubmissionCount = 1
    fixtures.ownerEvidenceSubmissions.submissionSummary.schemaAcceptedSubmissionsWithPlannedFileIdentities = 1
    fixtures.ownerEvidenceSubmissions.submissionSummary.acceptedSubmissionsWithPlannedFileIdentities = 0
    fixtures.ownerEvidenceSubmissions.auditManifest.scannedFileCount = CURRENT_INCOMING_TEMPLATE_FILE_COUNT + 1
    fixtures.ownerEvidenceSubmissions.auditManifest.entryCount = CURRENT_INCOMING_TEMPLATE_FILE_COUNT + 1
    fixtures.ownerEvidenceSubmissions.auditManifest.summary.acceptedSubmissionCount = 0
    fixtures.ownerEvidenceSubmissions.auditManifest.summary.schemaAcceptedSubmissionCount = 1
    fixtures.ownerEvidenceSubmissions.auditManifest.summary.blockedSubmissionCount = 1
    fixtures.ownerEvidenceSubmissions.auditManifest.summary.reviewRejectedSubmissionCount = 0
    fixtures.ownerEvidenceSubmissions.auditManifest.summary.rejectedSubmissionCount = 0
    fixtures.ownerEvidenceSubmissions.auditManifest.entries.push({
      file: 'artifacts/r9-owner-evidence-submissions/incoming/r9-action-admin-zero-egress-capture.submission.json',
      sha256: 'b'.repeat(64),
      sizeBytes: 2048,
      mtime: '2026-06-09T00:00:00.000Z',
      classification: 'submission-blocked',
      reason: 'accepted strict blocked wrapper as review input; not submitted owner evidence',
      schemaVersion: 'devhub-r9-owner-evidence-submission-v1',
      ownerActionId: REQUIRED_OWNER_ACTION_IDS[0],
      gateId: 'ASSERT_NO_TELEMETRY',
      rawEvidenceKind: 'zero-egress-capture-report'
    })
    fixtures.ownerEvidenceSubmissions.submissions = [{
      accepted: true,
      ownerActionId: REQUIRED_OWNER_ACTION_IDS[0],
      gateId: 'ASSERT_NO_TELEMETRY',
      rawEvidenceKind: 'zero-egress-capture-report',
      claim: {
        status: 'blocked',
        productGateClosed: false,
        readyToClaimR9Complete: false,
        summary: 'operator has not provided administrator zero-egress capture evidence yet'
      },
      plannedFileIdentity: { allMatched: true }
    }]
    syncSelfTestClosureStateMirrors(fixtures)
    writeSelfTestArtifacts(artifactRoot, fixtures)
    const report = buildOpenGatesReadinessReport({
      artifactRoot,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    assert.equal(report.allPassed, true, 'schema-accepted blocked wrapper should remain a valid incomplete ledger state')
    assert.equal(report.readyToClaimR9Complete, false)
    assert.equal(report.completionGuard.acceptedSubmissionCount, 0)
    assert.equal(report.completionGuard.schemaAcceptedSubmissionCount, 1)
    assert.equal(report.completionGuard.blockedSubmissionCount, 1)
    assert.equal(report.completionGuard.allRequiredKindsSubmittedOwnerActionCount, 0)
    assert.equal(report.completionGuard.missingOwnerActionCount, REQUIRED_OWNER_ACTION_IDS.length)
    assert.equal(report.assertions.completionGuardMirrorsOwnerEvidenceSummary, true)
  })
  cases.push({ name: 'completion guard mirrors schema-accepted blocked review input without advancing coverage', expectedFailedAssertions: [] })

  withTempArtifactRoot(artifactRoot => {
    writeSelfTestTemplatePack(artifactRoot)
    const fixtures = baseSelfTestArtifacts()
    const finalReadinessRow = fixtures.docPointerSync.artifactValidation.checked.find(row => row.id === 'final-readiness')
    finalReadinessRow.finalReadinessRefreshBootstrap = true
    const previous = process.env.DEVHUB_R9_FINAL_READINESS_REFRESH_IN_PROGRESS
    const canonicalFinalReportPath = canonicalFinalReadinessReportPath(artifactRoot)
    const canonicalRefreshReportPath = canonicalReadinessRefreshReportPath(artifactRoot)
    const nonCanonicalReportPath = join(
      artifactRoot,
      'r9-open-gates-readiness',
      '2026-06-09-r9-open-gates-readiness-bootstrap-check.json'
    )
    delete process.env.DEVHUB_R9_FINAL_READINESS_REFRESH_IN_PROGRESS
    assert.equal(docPointerSyncIsCurrent(fixtures.docPointerSync), false, 'bootstrap doc-pointer must be rejected by default')
    fixtures.ownerEvidenceOperatorReadiness.finalReadinessRefreshBootstrap = true
    assert.equal(ownerEvidenceOperatorReadinessIsCurrent(fixtures.ownerEvidenceOperatorReadiness, { artifactRoot }), false, 'bootstrap operator readiness must be rejected by default')
    const legacyOperatorReadiness = cloneJson(fixtures.ownerEvidenceOperatorReadiness)
    delete legacyOperatorReadiness.finalReadinessRefreshBootstrap
    delete legacyOperatorReadiness.summary.operatorPlanRowsWithCurrentSafePreflightCommandIdentities
    delete legacyOperatorReadiness.summary.executionPackRowsWithCurrentSafePreflightCommandIdentities
    delete legacyOperatorReadiness.summary.submissionPacketsWithCurrentSafePreflightCommandIdentities
    delete legacyOperatorReadiness.assertions.actionDossierRequiresActionSafePreflightCommandIdentities
    delete legacyOperatorReadiness.assertions.operatorPlanSafePreflightCommandIdentitiesCurrent
    delete legacyOperatorReadiness.assertions.executionPackUsesCurrentSafePreflightCommandIdentities
    assert.equal(
      ownerEvidenceOperatorReadinessIsCurrent(legacyOperatorReadiness, { artifactRoot }),
      false,
      'pre-safe-preflight operator readiness must be rejected outside readiness-refresh bootstrap'
    )
    process.env.DEVHUB_R9_FINAL_READINESS_REFRESH_IN_PROGRESS = '1'
    try {
      assert.equal(
        docPointerSyncIsCurrent(fixtures.docPointerSync, { artifactRoot, reportPath: nonCanonicalReportPath }),
        false,
        'bootstrap doc-pointer must reject non-canonical readiness reports even when env is set'
      )
      assert.equal(
        ownerEvidenceOperatorReadinessIsCurrent(
          fixtures.ownerEvidenceOperatorReadiness,
          { artifactRoot, reportPath: nonCanonicalReportPath }
        ),
        false,
        'bootstrap operator readiness must reject non-canonical readiness reports even when env is set'
      )
      assert.equal(
        docPointerSyncIsCurrent(fixtures.docPointerSync, { artifactRoot, reportPath: canonicalFinalReportPath }),
        true,
        'bootstrap doc-pointer may be used only during canonical final readiness refresh'
      )
      assert.equal(
        ownerEvidenceOperatorReadinessIsCurrent(
          fixtures.ownerEvidenceOperatorReadiness,
          { artifactRoot, reportPath: canonicalFinalReportPath }
        ),
        true,
        'bootstrap operator readiness may be used only during canonical final readiness refresh'
      )
      assert.equal(
        docPointerSyncIsCurrent(fixtures.docPointerSync, { artifactRoot, reportPath: canonicalRefreshReportPath }),
        true,
        'bootstrap doc-pointer may be used during canonical readiness-refresh ledger refresh'
      )
      assert.equal(
        ownerEvidenceOperatorReadinessIsCurrent(
          fixtures.ownerEvidenceOperatorReadiness,
          { artifactRoot, reportPath: canonicalRefreshReportPath }
        ),
        true,
        'bootstrap operator readiness may be used during canonical readiness-refresh ledger refresh'
      )
      assert.equal(
        ownerEvidenceOperatorReadinessIsCurrent(
          legacyOperatorReadiness,
          { artifactRoot, reportPath: canonicalRefreshReportPath }
        ),
        true,
        'canonical readiness-refresh bootstrap may bridge the pre-safe-preflight operator readiness artifact'
      )
    } finally {
      if (previous === undefined) delete process.env.DEVHUB_R9_FINAL_READINESS_REFRESH_IN_PROGRESS
      else process.env.DEVHUB_R9_FINAL_READINESS_REFRESH_IN_PROGRESS = previous
    }
  })
  cases.push({ name: 'doc pointer and operator readiness final-readiness bootstrap are gated by canonical report paths', expectedFailedAssertions: [] })

  withTempArtifactRoot(artifactRoot => {
    const fixtures = baseSelfTestArtifacts()
    delete fixtures.actionDossier.assertions.sourceLedgerOperatorReadinessSemanticRulesRequired
    delete fixtures.actionDossier.assertions.sourceLedgerOperatorReadinessForbiddenCommandQuarantineRequired
    delete fixtures.completionAudit.assertions.latestLedgerHasOperatorReadinessSemanticRules
    delete fixtures.completionAudit.assertions.latestLedgerHasOperatorReadinessForbiddenCommandQuarantine
    delete fixtures.completionAudit.assertions.actionDossierRequiresOperatorReadinessSemanticRules
    delete fixtures.completionAudit.assertions.actionDossierRequiresOperatorReadinessForbiddenCommandQuarantine
    fixtures.openGateContractSync.currentContract.docPointerSelfTestCaseCount = CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT - 1
    fixtures.docPointerSync.selfTest.caseCount = CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT - 1
    fixtures.noWindowSuite.suite.repeatCount = REQUIRED_NO_WINDOW_REPEAT_COUNT - 1
    fixtures.noWindowSuite.suite.totalProofRuns = (REQUIRED_NO_WINDOW_REPEAT_COUNT - 1) * REQUIRED_NO_WINDOW_PROOF_COUNT_PER_ROUND
    fixtures.noWindowSuite.rounds = fixtures.noWindowSuite.rounds.slice(0, REQUIRED_NO_WINDOW_REPEAT_COUNT - 1)
    writeSelfTestArtifacts(artifactRoot, fixtures)
    const previous = process.env.DEVHUB_R9_FINAL_READINESS_REFRESH_IN_PROGRESS
    delete process.env.DEVHUB_R9_FINAL_READINESS_REFRESH_IN_PROGRESS
    const strictReport = buildOpenGatesReadinessReport({
      artifactRoot,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    assert.equal(strictReport.allPassed, false, 'strict readiness must reject stale action/completion semantic and command-quarantine guards')
    assert.equal(strictReport.assertions.openGateActionDossierPassed, false)
    assert.equal(strictReport.assertions.r9CompletionAuditPassed, false)
    assert.equal(strictReport.assertions.openGateContractSyncGuardPassed, false)
    assert.equal(strictReport.assertions.docPointerSyncGuardPassed, false)
    assert.equal(strictReport.assertions.noWindowProofSuite10xPassed, false)

    process.env.DEVHUB_R9_FINAL_READINESS_REFRESH_IN_PROGRESS = '1'
    try {
      const nonCanonicalReport = buildOpenGatesReadinessReport({
        artifactRoot,
        generatedAt: new Date('2026-06-08T00:01:00.000Z'),
        reportPath: join(artifactRoot, 'r9-open-gates-readiness', '2026-06-09-r9-open-gates-readiness-bootstrap-check.json')
      })
      assert.equal(nonCanonicalReport.allPassed, false, 'final-readiness refresh bootstrap must reject non-canonical report paths')
      assert.equal(nonCanonicalReport.assertions.openGateActionDossierPassed, false)
      assert.equal(nonCanonicalReport.assertions.r9CompletionAuditPassed, false)
      assert.equal(nonCanonicalReport.assertions.openGateContractSyncGuardPassed, false)
      assert.equal(nonCanonicalReport.assertions.docPointerSyncGuardPassed, false)
      assert.equal(nonCanonicalReport.assertions.noWindowProofSuite10xPassed, false)

      const bootstrapReport = buildOpenGatesReadinessReport({
        artifactRoot,
        generatedAt: new Date('2026-06-08T00:02:00.000Z'),
        reportPath: canonicalFinalReadinessReportPath(artifactRoot)
      })
      assert.equal(bootstrapReport.allPassed, true, 'final-readiness refresh bootstrap may defer downstream action/completion/doc-pointer guards')
      assert.equal(bootstrapReport.assertions.openGateActionDossierPassed, true)
      assert.equal(bootstrapReport.assertions.r9CompletionAuditPassed, true)
      assert.equal(bootstrapReport.assertions.openGateContractSyncGuardPassed, true)
      assert.equal(bootstrapReport.assertions.docPointerSyncGuardPassed, true)
      assert.equal(bootstrapReport.assertions.noWindowProofSuite10xPassed, true)

      const refreshBootstrapReport = buildOpenGatesReadinessReport({
        artifactRoot,
        generatedAt: new Date('2026-06-08T00:03:00.000Z'),
        reportPath: canonicalReadinessRefreshReportPath(artifactRoot)
      })
      assert.equal(refreshBootstrapReport.allPassed, true, 'readiness-refresh bootstrap may defer downstream action/completion/doc-pointer guards')
      assert.equal(refreshBootstrapReport.assertions.openGateActionDossierPassed, true)
      assert.equal(refreshBootstrapReport.assertions.r9CompletionAuditPassed, true)
      assert.equal(refreshBootstrapReport.assertions.openGateContractSyncGuardPassed, true)
      assert.equal(refreshBootstrapReport.assertions.docPointerSyncGuardPassed, true)
      assert.equal(refreshBootstrapReport.assertions.noWindowProofSuite10xPassed, true)
    } finally {
      if (previous === undefined) delete process.env.DEVHUB_R9_FINAL_READINESS_REFRESH_IN_PROGRESS
      else process.env.DEVHUB_R9_FINAL_READINESS_REFRESH_IN_PROGRESS = previous
    }
  })
  cases.push({ name: 'final-readiness refresh bootstrap may defer guards only for canonical readiness reports', expectedFailedAssertions: [] })

  withTempArtifactRoot(artifactRoot => {
    const fixtures = baseSelfTestArtifacts()
    delete fixtures.zeroEgressPassingCapture.processEtw
    writeSelfTestArtifacts(artifactRoot, fixtures)
    const report = buildOpenGatesReadinessReport({
      artifactRoot,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    assert.equal(report.allPassed, true, 'legacy periodic-only passing capture should not break blocker readiness reporting')
    assert.equal(report.evidence.zeroEgressPassingCapture.found, false, 'legacy periodic-only passing capture must not be selected as current R9 pass evidence')
    assert.equal(report.completionGuard.openGateIds.includes('ASSERT_NO_TELEMETRY'), true)
  })
  cases.push({ name: 'legacy periodic-only passing zero-egress capture is observed as non-current evidence only', expectedFailedAssertions: [] })

  withTempArtifactRoot(artifactRoot => {
    const fixtures = baseSelfTestArtifacts()
    fixtures.zeroEgressPassingCapture.processWfp.targetTrace.scannedEventCount = 1
    fixtures.zeroEgressPassingCapture.processWfp.targetTrace.pidMatchedEventCount = 1
    fixtures.zeroEgressPassingCapture.processWfp.targetTrace.eventCount = 1
    fixtures.zeroEgressPassingCapture.processWfp.targetTrace.outboundEventCount = 1
    fixtures.zeroEgressPassingCapture.processWfp.targetTrace.nonLoopbackOutboundEventCount = 1
    assert.equal(fixtures.zeroEgressPassingCapture.processEtw.targetTrace.nonLoopbackEventCount, 0)
    writeSelfTestArtifacts(artifactRoot, fixtures)
    const report = buildOpenGatesReadinessReport({
      artifactRoot,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    assert.equal(report.allPassed, true)
    assert.equal(report.evidence.zeroEgressPassingCapture.found, false, 'WFP-attributed target egress must reject the candidate even when diagnostic ETW stays zero')
    assert.equal(report.completionGuard.openGateIds.includes('ASSERT_NO_TELEMETRY'), true)
  })
  cases.push({ name: 'WFP-attributed target egress rejects zero-egress passing-capture selection', expectedFailedAssertions: [] })

  withTempArtifactRoot(artifactRoot => {
    const fixtures = baseSelfTestArtifacts()
    fixtures.zeroEgressPassingCapture.wfpAuditPolicy.restoreVerified = false
    writeSelfTestArtifacts(artifactRoot, fixtures)
    const report = buildOpenGatesReadinessReport({
      artifactRoot,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    assert.equal(report.allPassed, true)
    assert.equal(report.evidence.zeroEgressPassingCapture.found, false, 'unrestored WFP audit policy must reject the candidate')
    assert.equal(report.completionGuard.openGateIds.includes('ASSERT_NO_TELEMETRY'), true)
  })
  cases.push({ name: 'unrestored WFP audit policy rejects zero-egress passing-capture selection', expectedFailedAssertions: [] })

  cases.push(selfTestCase('stale suite with too few rounds is rejected', fixtures => {
    fixtures.noWindowSuite.suite.repeatCount = 9
    fixtures.noWindowSuite.suite.totalProofRuns = 9 * REQUIRED_NO_WINDOW_PROOF_COUNT_PER_ROUND
    fixtures.noWindowSuite.rounds = fixtures.noWindowSuite.rounds.slice(0, 9)
  }, ['noWindowProofSuite10xPassed']))

  cases.push(selfTestCase('suite child self-test count contract drift is rejected', fixtures => {
    fixtures.noWindowSuite.assertions.childProofSelfTestCountsCurrent = false
    fixtures.noWindowSuite.suite.childProofSelfTestCountContract.passed = false
    fixtures.noWindowSuite.suite.childProofSelfTestCountContract.failedProofRunCount = 1
    fixtures.noWindowSuite.suite.childProofSelfTestCountContract.proofIds =
      fixtures.noWindowSuite.suite.childProofSelfTestCountContract.proofIds
        .filter(proofId => proofId !== 'r9-no-window-command-safety')
    fixtures.noWindowSuite.suite.childProofSelfTestCountContract.expectedProofRunCount =
      REQUIRED_NO_WINDOW_REPEAT_COUNT * 6
  }, ['noWindowProofSuite10xPassed']))

  cases.push(selfTestCase('suite command-safety child proof contract drift is rejected', fixtures => {
    const commandSafetyProof = fixtures.noWindowSuite.rounds[0].proofs
      .find(proof => proof.id === 'r9-no-window-command-safety')
    commandSafetyProof.proofSpecificContractOk = false
    commandSafetyProof.report.violationCount = 1
    commandSafetyProof.report.assertions.noWindowSuiteHasNoForbiddenExecutableTokens = false
    commandSafetyProof.report.selfTest.caseCount = CURRENT_COMMAND_SAFETY_SELF_TEST_CASE_COUNT - 1
  }, ['noWindowProofSuite10xPassed']))

  cases.push(selfTestCase('suite missing required proof is rejected', fixtures => {
    for (const round of fixtures.noWindowSuite.rounds) {
      round.proofs = round.proofs.filter(proof => proof.id !== 'r9-completion-audit')
      round.proofCount = round.proofs.length
    }
    fixtures.noWindowSuite.suite.proofCountPerRound = REQUIRED_NO_WINDOW_PROOF_COUNT_PER_ROUND - 1
    fixtures.noWindowSuite.suite.totalProofRuns = REQUIRED_NO_WINDOW_REPEAT_COUNT * (REQUIRED_NO_WINDOW_PROOF_COUNT_PER_ROUND - 1)
  }, ['noWindowProofSuite10xPassed']))

  cases.push(selfTestCase('suite durable proof-id contract drift is rejected', fixtures => {
    fixtures.noWindowSuite.assertions.proofIdsMatchCurrentContract = false
    fixtures.noWindowSuite.suite.proofIdContract.passed = false
    fixtures.noWindowSuite.suite.proofIdContract.failedRoundCount = 1
    fixtures.noWindowSuite.suite.proofIdContract.failedRounds = [3]
  }, ['noWindowProofSuite10xPassed']))

  cases.push(selfTestCase('suite timed-out child proof is rejected', fixtures => {
    fixtures.noWindowSuite.rounds[0].proofs[0].timedOut = true
    const visibleTerminalConsentProof = fixtures.noWindowSuite.rounds[0].proofs
      .find(proof => proof.id === 'visible-terminal-consent')
    visibleTerminalConsentProof.report.vitest.timedOut = true
    visibleTerminalConsentProof.report.assertions.proofDidNotTimeOut = false
    fixtures.noWindowSuite.suite.visibleTerminalConsentChildContract.passedProofCount =
      REQUIRED_NO_WINDOW_REPEAT_COUNT - 1
    fixtures.noWindowSuite.suite.visibleTerminalConsentChildContract.failedProofRunCount = 1
    fixtures.noWindowSuite.suite.visibleTerminalConsentChildContract.passed = false
    fixtures.noWindowSuite.assertions.visibleTerminalConsentChildCurrent = false
  }, ['noWindowProofSuite10xPassed']))

  withTempArtifactRoot(artifactRoot => {
    const processReferenceFixtures = baseSelfTestArtifacts()
    const processReferenceProof = processReferenceFixtures.noWindowSuite.rounds[0].proofs.find(proof => proof.id === 'taskmgr-parity')
    delete processReferenceProof.report.summary.independentProcessCount
    delete processReferenceProof.report.summary.independentProcessSource
    processReferenceProof.report.assertions.independentProcessReferenceLive = false
    processReferenceProof.report.assertions.independentProcessReferenceSourceAllowed = false
    processReferenceProof.proofSpecificContractOk = false
    writeSelfTestArtifacts(artifactRoot, processReferenceFixtures)
    const processReferenceReport = buildOpenGatesReadinessReport({
      artifactRoot,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    assert.equal(processReferenceReport.allPassed, false)
    assert.equal(processReferenceReport.assertions.noWindowProofSuite10xPassed, false)

    rmSync(artifactRoot, { recursive: true, force: true })
    mkdirSync(artifactRoot, { recursive: true })

    const rawSourceFixtures = baseSelfTestArtifacts()
    const rawSourceProof = rawSourceFixtures.noWindowSuite.rounds[0].proofs.find(proof => proof.id === 'taskmgr-parity')
    delete rawSourceProof.report.summary.allModeRawProcessEnumeration
    delete rawSourceProof.report.summary.devModeRawProcessEnumeration
    rawSourceProof.report.assertions.rawProcessSourceObservable = false
    rawSourceProof.proofSpecificContractOk = false
    writeSelfTestArtifacts(artifactRoot, rawSourceFixtures)
    const rawSourceReport = buildOpenGatesReadinessReport({
      artifactRoot,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    assert.equal(rawSourceReport.allPassed, false)
    assert.equal(rawSourceReport.assertions.noWindowProofSuite10xPassed, false)

    rmSync(artifactRoot, { recursive: true, force: true })
    mkdirSync(artifactRoot, { recursive: true })

    const comparableFixtures = baseSelfTestArtifacts()
    const comparableProof = comparableFixtures.noWindowSuite.rounds[0].proofs.find(proof => proof.id === 'taskmgr-parity')
    delete comparableProof.report.summary.taskManagerComparableColumns
    comparableProof.report.assertions.taskManagerComparableColumnsPresent = false
    comparableProof.proofSpecificContractOk = false
    writeSelfTestArtifacts(artifactRoot, comparableFixtures)
    const comparableReport = buildOpenGatesReadinessReport({
      artifactRoot,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    assert.equal(comparableReport.allPassed, false)
    assert.equal(comparableReport.assertions.noWindowProofSuite10xPassed, false)

    rmSync(artifactRoot, { recursive: true, force: true })
    mkdirSync(artifactRoot, { recursive: true })

    const cpuActivityFixtures = baseSelfTestArtifacts()
    const cpuActivityProof = cpuActivityFixtures.noWindowSuite.rounds[0].proofs.find(proof => proof.id === 'taskmgr-parity')
    cpuActivityProof.report.summary.taskManagerComparableColumns.cpuPercentRange.max = 0
    cpuActivityProof.report.summary.taskManagerComparableColumns.positiveCpuRowCount = 0
    cpuActivityProof.report.summary.taskManagerComparableColumns.currentProcessCpuPercent = 0
    cpuActivityProof.report.assertions.taskManagerCpuActivityObserved = false
    cpuActivityProof.proofSpecificContractOk = false
    writeSelfTestArtifacts(artifactRoot, cpuActivityFixtures)
    const cpuActivityReport = buildOpenGatesReadinessReport({
      artifactRoot,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    assert.equal(cpuActivityReport.allPassed, false)
    assert.equal(cpuActivityReport.assertions.noWindowProofSuite10xPassed, false)

    rmSync(artifactRoot, { recursive: true, force: true })
    mkdirSync(artifactRoot, { recursive: true })

    const availableMemoryFixtures = baseSelfTestArtifacts()
    const availableMemoryProof = availableMemoryFixtures.noWindowSuite.rounds[0].proofs.find(proof => proof.id === 'taskmgr-parity')
    availableMemoryProof.report.assertions.memoryDerivesUsedFromAvailableWhenAvailablePresent = false
    availableMemoryProof.proofSpecificContractOk = false
    writeSelfTestArtifacts(artifactRoot, availableMemoryFixtures)
    const availableMemoryReport = buildOpenGatesReadinessReport({
      artifactRoot,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    assert.equal(availableMemoryReport.allPassed, false)
    assert.equal(availableMemoryReport.assertions.noWindowProofSuite10xPassed, false)
  })
  cases.push({ name: 'suite taskmgr child must preserve process-count reference, raw source metadata, sampled CPU activity, comparable columns, and available-memory derivation', expectedFailedAssertions: ['noWindowProofSuite10xPassed'] })

  withTempArtifactRoot(artifactRoot => {
    const processReferenceFixtures = baseSelfTestArtifacts()
    delete processReferenceFixtures.taskmgrParity.summary.independentProcessCount
    delete processReferenceFixtures.taskmgrParity.summary.independentProcessSource
    processReferenceFixtures.taskmgrParity.assertions.independentProcessReferenceLive = false
    processReferenceFixtures.taskmgrParity.assertions.independentProcessReferenceSourceAllowed = false
    writeSelfTestArtifacts(artifactRoot, processReferenceFixtures)
    const processReferenceReport = buildOpenGatesReadinessReport({
      artifactRoot,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    assert.equal(processReferenceReport.allPassed, false)
    assert.equal(processReferenceReport.assertions.taskmgrParityArtifactPassed, false)
    assert.equal(processReferenceReport.assertions.taskmgrParitySourceObservable, false)

    rmSync(artifactRoot, { recursive: true, force: true })
    mkdirSync(artifactRoot, { recursive: true })

    const rawSourceFixtures = baseSelfTestArtifacts()
    delete rawSourceFixtures.taskmgrParity.summary.allModeRawProcessEnumeration
    delete rawSourceFixtures.taskmgrParity.summary.devModeRawProcessEnumeration
    rawSourceFixtures.taskmgrParity.assertions.rawProcessSourceObservable = false
    writeSelfTestArtifacts(artifactRoot, rawSourceFixtures)
    const rawSourceReport = buildOpenGatesReadinessReport({
      artifactRoot,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    assert.equal(rawSourceReport.allPassed, false)
    assert.equal(rawSourceReport.assertions.taskmgrParityArtifactPassed, false)
    assert.equal(rawSourceReport.assertions.taskmgrParitySourceObservable, false)

    rmSync(artifactRoot, { recursive: true, force: true })
    mkdirSync(artifactRoot, { recursive: true })

    const comparableFixtures = baseSelfTestArtifacts()
    delete comparableFixtures.taskmgrParity.summary.taskManagerComparableColumns
    comparableFixtures.taskmgrParity.assertions.taskManagerComparableColumnsPresent = false
    writeSelfTestArtifacts(artifactRoot, comparableFixtures)
    const comparableReport = buildOpenGatesReadinessReport({
      artifactRoot,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    assert.equal(comparableReport.allPassed, false)
    assert.equal(comparableReport.assertions.taskmgrParityArtifactPassed, false)
    assert.equal(comparableReport.assertions.taskmgrParitySourceObservable, false)
    assert.equal(comparableReport.assertions.taskmgrParityComparableColumnsPresent, false)

    rmSync(artifactRoot, { recursive: true, force: true })
    mkdirSync(artifactRoot, { recursive: true })

    const cpuActivityFixtures = baseSelfTestArtifacts()
    cpuActivityFixtures.taskmgrParity.summary.taskManagerComparableColumns.cpuPercentRange.max = 0
    cpuActivityFixtures.taskmgrParity.summary.taskManagerComparableColumns.positiveCpuRowCount = 0
    cpuActivityFixtures.taskmgrParity.summary.taskManagerComparableColumns.currentProcessCpuPercent = 0
    cpuActivityFixtures.taskmgrParity.assertions.taskManagerCpuActivityObserved = false
    writeSelfTestArtifacts(artifactRoot, cpuActivityFixtures)
    const cpuActivityReport = buildOpenGatesReadinessReport({
      artifactRoot,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    assert.equal(cpuActivityReport.allPassed, false)
    assert.equal(cpuActivityReport.assertions.taskmgrParityArtifactPassed, false)
    assert.equal(cpuActivityReport.assertions.taskmgrParitySourceObservable, false)
    assert.equal(cpuActivityReport.assertions.taskmgrParityCpuActivityObserved, false)

    rmSync(artifactRoot, { recursive: true, force: true })
    mkdirSync(artifactRoot, { recursive: true })

    const availableMemoryFixtures = baseSelfTestArtifacts()
    availableMemoryFixtures.taskmgrParity.assertions.memoryDerivesUsedFromAvailableWhenAvailablePresent = false
    writeSelfTestArtifacts(artifactRoot, availableMemoryFixtures)
    const availableMemoryReport = buildOpenGatesReadinessReport({
      artifactRoot,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    assert.equal(availableMemoryReport.allPassed, false)
    assert.equal(availableMemoryReport.assertions.taskmgrParityArtifactPassed, false)
    assert.equal(availableMemoryReport.assertions.taskmgrParitySourceObservable, false)
    assert.equal(availableMemoryReport.assertions.taskmgrParityAvailableMemoryDerivationGuard, false)
  })
  cases.push({ name: 'taskmgr parity must expose process-count reference, raw source metadata, sampled CPU activity, comparable columns, and available-memory derivation', expectedFailedAssertions: ['taskmgrParityArtifactPassed', 'taskmgrParitySourceObservable', 'taskmgrParityComparableColumnsPresent', 'taskmgrParityCpuActivityObserved', 'taskmgrParityAvailableMemoryDerivationGuard'] })

  cases.push(selfTestCase('no-window command safety guard violation is rejected', fixtures => {
    fixtures.r9NoWindowCommandSafety.violationCount = 1
    fixtures.r9NoWindowCommandSafety.allPassed = false
  }, ['noWindowCommandSafetyGuardPassed']))

  cases.push(selfTestCase('action dossier without self-test is rejected', fixtures => {
    delete fixtures.actionDossier.selfTest
  }, ['openGateActionDossierPassed']))

  cases.push(selfTestCase('action dossier cannot use a readiness ledger without self-test', fixtures => {
    delete fixtures.actionDossier.sourceLedger.selfTest
  }, ['openGateActionDossierPassed']))

  withTempArtifactRoot(artifactRoot => {
    const fixtures = baseSelfTestArtifacts()
    writeSelfTestArtifacts(artifactRoot, fixtures)
    const pollutedActionDossier = cloneJson(fixtures.actionDossier)
    pollutedActionDossier.generatedAt = '2026-06-08T00:02:00.000Z'
    const pollutedPath = writeJsonArtifact(
      artifactRoot,
      'r9-open-gate-action-dossier',
      '2026-06-20-r9-open-gate-action-dossier-non-canonical-pollution.json',
      pollutedActionDossier
    )
    const pollutionMtime = new Date('2030-06-08T00:02:00.000Z')
    utimesSync(pollutedPath, pollutionMtime, pollutionMtime)
    const report = buildOpenGatesReadinessReport({
      artifactRoot,
      generatedAt: new Date('2026-06-08T00:03:00.000Z')
    })
    assert.equal(report.allPassed, false, 'newer non-canonical action dossier must fail readiness instead of falling back')
    assert.equal(report.assertions.openGateActionDossierPassed, false)
    assert.equal(
      report.evidence.openGateActionDossier.fileName,
      '2026-06-20-r9-open-gate-action-dossier-non-canonical-pollution.json'
    )
    assert.equal(report.evidence.openGateActionDossier.predicatePassed, false)
  })
  cases.push({
    name: 'action dossier selector rejects newer non-canonical artifacts without fallback',
    expectedFailedAssertions: ['openGateActionDossierPassed']
  })

  cases.push(selfTestCase('completion audit without self-test is rejected', fixtures => {
    delete fixtures.completionAudit.selfTest
  }, ['r9CompletionAuditPassed']))

  cases.push(selfTestCase('completion audit cannot use a readiness ledger without self-test', fixtures => {
    delete fixtures.completionAudit.latestLedger.selfTest
    fixtures.completionAudit.assertions.latestLedgerSelfTestPassed = false
  }, ['r9CompletionAuditPassed']))

  cases.push(selfTestCase('completion audit cannot use a mismatched ledger count', fixtures => {
    fixtures.completionAudit.latestLedger.completionGuard.openGateCount = 0
  }, ['r9CompletionAuditPassed']))

  withTempArtifactRoot(artifactRoot => {
    const fixtures = baseSelfTestArtifacts()
    writeSelfTestArtifacts(artifactRoot, fixtures)
    const pollutedCompletionAudit = cloneJson(fixtures.completionAudit)
    pollutedCompletionAudit.generatedAt = '2026-06-08T00:02:00.000Z'
    const pollutedPath = writeJsonArtifact(
      artifactRoot,
      'r9-completion-audit',
      '2026-06-20-r9-completion-audit-non-canonical-pollution.json',
      pollutedCompletionAudit
    )
    const pollutionMtime = new Date('2030-06-08T00:02:00.000Z')
    utimesSync(pollutedPath, pollutionMtime, pollutionMtime)
    const report = buildOpenGatesReadinessReport({
      artifactRoot,
      generatedAt: new Date('2026-06-08T00:03:00.000Z')
    })
    assert.equal(report.allPassed, false, 'newer non-canonical completion audit must fail readiness instead of falling back')
    assert.equal(report.assertions.r9CompletionAuditPassed, false)
    assert.equal(
      report.evidence.r9CompletionAudit.fileName,
      '2026-06-20-r9-completion-audit-non-canonical-pollution.json'
    )
    assert.equal(report.evidence.r9CompletionAudit.predicatePassed, false)
  })
  cases.push({
    name: 'completion audit selector rejects newer non-canonical artifacts without fallback',
    expectedFailedAssertions: ['r9CompletionAuditPassed']
  })

  cases.push(selfTestCase('zero-egress readiness must not claim capture pass', fixtures => {
    fixtures.zeroEgressReadiness.captureGatePassed = true
  }, ['zeroEgressCaptureNotMisclassifiedAsPassed']))

  cases.push(selfTestCase('malformed zero-egress readiness artifact is rejected', fixtures => {
    fixtures.zeroEgressReadiness.proofKind = 'zero-egress-readiness'
  }, ['zeroEgressReadinessRecordedTruthfully', 'zeroEgressCaptureNotMisclassifiedAsPassed']))

  cases.push(selfTestCase('malformed zero-egress preflight artifact is rejected', fixtures => {
    delete fixtures.zeroEgressPreflight.proofKind
  }, ['zeroEgressPreflightRecordedTruthfully']))

  cases.push(selfTestCase('malformed zero-egress blocked capture artifact is rejected', fixtures => {
    fixtures.zeroEgressBlockedCapture.preflight.administrator.isAdministrator = true
  }, ['zeroEgressBlockedCaptureRecordedTruthfully']))

  cases.push(selfTestCase('Claude readiness must not be misclassified as bench pass', fixtures => {
    fixtures.claudeCompletionReadiness.completionReady = true
    fixtures.claudeCompletionReadiness.blocked = false
  }, ['claudeBenchNotMisclassifiedAsPassed']))

  cases.push(selfTestCase('real CLI readiness cannot replace live auth matrix evidence', fixtures => {
    fixtures.realCliReadiness.readyForAuthBackedLiveMatrix = true
  }, ['realCliReadinessRecordedTruthfully']))

  cases.push(selfTestCase('missing startup replay artifact is rejected', fixtures => {
    fixtures.startupNoFalseComplete = cloneJson(fixtures.startupNoFalseComplete)
    fixtures.startupNoFalseComplete.summary.failedCaseCount = 1
  }, ['startupReplayArtifactPassed']))

  cases.push(selfTestCase('startup replay artifact must include current startup termination guards', fixtures => {
    fixtures.startupNoFalseComplete.cases = fixtures.startupNoFalseComplete.cases
      .filter(item => item.name !== CURRENT_STARTUP_NO_FALSE_COMPLETE_REQUIRED_CASES[0])
    fixtures.startupNoFalseComplete.summary.caseCount = CURRENT_STARTUP_NO_FALSE_COMPLETE_CASE_COUNT - 1
  }, ['startupReplayArtifactPassed']))

  withTempArtifactRoot(artifactRoot => {
    const startupFixtures = baseSelfTestArtifacts()
    const startupProof = startupFixtures.noWindowSuite.rounds[0].proofs
      .find(proof => proof.id === 'startup-no-false-complete')
    startupProof.report.cases = startupProof.report.cases
      .filter(item => item.name !== CURRENT_STARTUP_NO_FALSE_COMPLETE_REQUIRED_CASES[1])
    startupProof.report.summary.caseCount = CURRENT_STARTUP_NO_FALSE_COMPLETE_CASE_COUNT - 1
    startupProof.proofSpecificContractOk = false
    writeSelfTestArtifacts(artifactRoot, startupFixtures)
    const startupReport = buildOpenGatesReadinessReport({
      artifactRoot,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    assert.equal(startupReport.allPassed, false)
    assert.equal(startupReport.assertions.noWindowProofSuite10xPassed, false)

    rmSync(artifactRoot, { recursive: true, force: true })
    mkdirSync(artifactRoot, { recursive: true })

    const proofWrapperFixtures = baseSelfTestArtifacts()
    const proofWrapperProof = proofWrapperFixtures.noWindowSuite.rounds[0].proofs
      .find(proof => proof.id === 'proof-wrapper-timeouts')
    proofWrapperProof.report.checkedFiles.pop()
    proofWrapperProof.report.checkedFileCount -= 1
    writeSelfTestArtifacts(artifactRoot, proofWrapperFixtures)
    const proofWrapperReport = buildOpenGatesReadinessReport({
      artifactRoot,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    assert.equal(proofWrapperReport.allPassed, false)
    assert.equal(proofWrapperReport.assertions.noWindowProofSuite10xPassed, false)
    assert.equal(proofWrapperReport.assertions.proofWrapperTimeoutSuiteChildCurrent, false)

    rmSync(artifactRoot, { recursive: true, force: true })
    mkdirSync(artifactRoot, { recursive: true })

    const actionDossierFixtures = baseSelfTestArtifacts()
    const actionDossierProof = actionDossierFixtures.noWindowSuite.rounds[0].proofs
      .find(proof => proof.id === 'r9-open-gate-action-dossier')
    actionDossierProof.report.selfTest.caseCount = MIN_ACTION_DOSSIER_SELF_TEST_CASE_COUNT - 1
    actionDossierProof.report.assertions.sourceLedgerOperatorReadinessSemanticRulesRequired = false
    writeSelfTestArtifacts(artifactRoot, actionDossierFixtures)
    const actionDossierReport = buildOpenGatesReadinessReport({
      artifactRoot,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    assert.equal(actionDossierReport.allPassed, false)
    assert.equal(actionDossierReport.assertions.noWindowProofSuite10xPassed, false)

    rmSync(artifactRoot, { recursive: true, force: true })
    mkdirSync(artifactRoot, { recursive: true })

    const completionAuditFixtures = baseSelfTestArtifacts()
    const completionAuditProof = completionAuditFixtures.noWindowSuite.rounds[0].proofs
      .find(proof => proof.id === 'r9-completion-audit')
    completionAuditProof.report.selfTest.caseCount = MIN_COMPLETION_AUDIT_SELF_TEST_CASE_COUNT - 1
    completionAuditProof.report.assertions.actionDossierRequiresOperatorReadinessSemanticRules = false
    completionAuditProof.report.assertions.latestLedgerSelectionStrategyBound = false
    completionAuditProof.report.latestLedger.selectionStrategy = 'latest-strict-json'
    writeSelfTestArtifacts(artifactRoot, completionAuditFixtures)
    const completionAuditReport = buildOpenGatesReadinessReport({
      artifactRoot,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    assert.equal(completionAuditReport.allPassed, false)
    assert.equal(completionAuditReport.assertions.noWindowProofSuite10xPassed, false)

    rmSync(artifactRoot, { recursive: true, force: true })
    mkdirSync(artifactRoot, { recursive: true })

    const contractSyncFixtures = baseSelfTestArtifacts()
    const contractSyncProof = contractSyncFixtures.noWindowSuite.rounds[0].proofs
      .find(proof => proof.id === 'r9-open-gate-contract-sync')
    contractSyncProof.report.selfTest.caseCount = CURRENT_OPEN_GATE_CONTRACT_SYNC_SELF_TEST_CASE_COUNT - 1
    writeSelfTestArtifacts(artifactRoot, contractSyncFixtures)
    const contractSyncReport = buildOpenGatesReadinessReport({
      artifactRoot,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    assert.equal(contractSyncReport.allPassed, false)
    assert.equal(contractSyncReport.assertions.noWindowProofSuite10xPassed, false)

    rmSync(artifactRoot, { recursive: true, force: true })
    mkdirSync(artifactRoot, { recursive: true })

    const operatorReadinessFixtures = baseSelfTestArtifacts()
    const operatorReadinessProof = operatorReadinessFixtures.noWindowSuite.rounds[0].proofs
      .find(proof => proof.id === 'r9-owner-evidence-operator-readiness')
    operatorReadinessProof.report.selfTest.caseCount = MIN_OPERATOR_READINESS_SELF_TEST_CASE_COUNT - 1
    operatorReadinessProof.report.assertions.executionPackIncludesRawEvidenceSemanticReviewRules = false
    writeSelfTestArtifacts(artifactRoot, operatorReadinessFixtures)
    const operatorReadinessReport = buildOpenGatesReadinessReport({
      artifactRoot,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    assert.equal(operatorReadinessReport.allPassed, false)
    assert.equal(operatorReadinessReport.assertions.noWindowProofSuite10xPassed, false)

    rmSync(artifactRoot, { recursive: true, force: true })
    mkdirSync(artifactRoot, { recursive: true })

    const ownerEvidenceSubmissionsFixtures = baseSelfTestArtifacts()
    const ownerEvidenceSubmissionsProof = ownerEvidenceSubmissionsFixtures.noWindowSuite.rounds[0].proofs
      .find(proof => proof.id === 'r9-owner-evidence-submissions')
    ownerEvidenceSubmissionsProof.report.selfTest.caseCount = CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT - 1
    ownerEvidenceSubmissionsProof.report.assertions.acceptedSubmissionsHaveNoTemplatePlaceholders = false
    writeSelfTestArtifacts(artifactRoot, ownerEvidenceSubmissionsFixtures)
    const ownerEvidenceSubmissionsReport = buildOpenGatesReadinessReport({
      artifactRoot,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    assert.equal(ownerEvidenceSubmissionsReport.allPassed, false)
    assert.equal(ownerEvidenceSubmissionsReport.assertions.noWindowProofSuite10xPassed, false)
  })
  cases.push({
    name: 'suite startup, proof-wrapper, action dossier, completion audit, owner evidence submissions, operator readiness, and open gate contract sync children must preserve current proof contracts',
    expectedFailedAssertions: ['noWindowProofSuite10xPassed']
  })

  cases.push(selfTestCase('owner evidence submission boundary must not accept template errors', fixtures => {
    fixtures.ownerEvidenceSubmissions.submissionSummary.templateErrorCount = 1
    fixtures.ownerEvidenceSubmissions.assertions.noTemplateErrors = false
  }, ['ownerEvidenceSubmissionsBoundaryPassed']))

  cases.push(selfTestCase('owner evidence submission boundary rejects superseded 82-case self-test floor', fixtures => {
    fixtures.ownerEvidenceSubmissions.selfTest.caseCount = 82
  }, ['ownerEvidenceSubmissionsBoundaryPassed', 'ownerEvidenceSubmissionsCoverageAware']))

  cases.push(selfTestCase('owner evidence semantic observation checks are required', fixtures => {
    fixtures.ownerEvidenceSubmissions.assertions.acceptedSubmissionsHaveSemanticRawEvidence = false
  }, ['ownerEvidenceSubmissionsBoundaryPassed']))

  cases.push(selfTestCase('owner evidence template placeholder checks are required', fixtures => {
    fixtures.ownerEvidenceSubmissions.assertions.acceptedSubmissionsHaveNoTemplatePlaceholders = false
  }, ['ownerEvidenceSubmissionsBoundaryPassed', 'ownerEvidenceSubmissionsCoverageAware']))

  cases.push(selfTestCase('owner evidence timestamp ordering checks are required', fixtures => {
    fixtures.ownerEvidenceSubmissions.assertions.acceptedSubmissionsHaveTimestampOrderedEvidence = false
  }, ['ownerEvidenceSubmissionsBoundaryPassed', 'ownerEvidenceSubmissionsCoverageAware']))

  cases.push(selfTestCase('owner evidence current revision checks are required', fixtures => {
    fixtures.ownerEvidenceSubmissions.currentRevision.sourceManifestSha256 = '0'.repeat(64)
    fixtures.ownerEvidenceSubmissions.assertions.acceptedSubmissionsMatchCurrentRevision = false
    fixtures.ownerEvidenceSubmissions.assertions.incomingReadmeCurrentRevisionGuidanceCurrent = false
    fixtures.ownerEvidenceSubmissions.incomingReadmeCurrentRevisionGuidanceContract.passed = false
    fixtures.ownerEvidenceSubmissions.incomingReadmeCurrentRevisionGuidanceContract.missingTokens = [
      '`environment.devhubCommit` must be the current full 40-character lowercase Git commit hash.'
    ]
    fixtures.ownerEvidenceSubmissions.assertions.incomingReadmeReviewStatusGuidanceCurrent = false
    fixtures.ownerEvidenceSubmissions.incomingReadmeReviewStatusGuidanceContract.passed = false
    fixtures.ownerEvidenceSubmissions.incomingReadmeReviewStatusGuidanceContract.missingTokens = [
      'Schema-valid `blocked` or `rejected` wrappers are recorded for review but do not advance coverage completeness.'
    ]
    fixtures.ownerEvidenceSubmissions.assertions.incomingReadmeEnvironmentGuidanceCurrent = false
    fixtures.ownerEvidenceSubmissions.incomingReadmeEnvironmentGuidanceContract.passed = false
    fixtures.ownerEvidenceSubmissions.incomingReadmeEnvironmentGuidanceContract.missingTokens = [
      '| `R9-ACTION-ADMIN-ZERO-EGRESS-CAPTURE` | `ASSERT_NO_TELEMETRY` | `zero-egress-capture-report` | `administrator=true`, `pnpmDevAuthorized=true` |'
    ]
    fixtures.ownerEvidenceSubmissions.assertions.incomingReadmeTemplateScaffoldingGuidanceCurrent = false
    fixtures.ownerEvidenceSubmissions.incomingReadmeTemplateScaffoldingGuidanceContract.passed = false
    fixtures.ownerEvidenceSubmissions.incomingReadmeTemplateScaffoldingGuidanceContract.missingTokens = [
      'Template generation is a no-window scaffolding mode.'
    ]
  }, ['ownerEvidenceSubmissionsBoundaryPassed', 'ownerEvidenceSubmissionsCoverageAware']))

  cases.push(selfTestCase('owner evidence planned submission wrapper file identities are required', fixtures => {
    fixtures.ownerEvidenceSubmissions.assertions.submissionsUsePlannedFileIdentities = false
  }, ['ownerEvidenceSubmissionsBoundaryPassed', 'ownerEvidenceSubmissionsCoverageAware']))

  cases.push(selfTestCase('owner evidence planned raw evidence file identities are required', fixtures => {
    fixtures.ownerEvidenceSubmissions.assertions.acceptedSubmissionsMatchPlannedFileIdentities = false
  }, ['ownerEvidenceSubmissionsBoundaryPassed', 'ownerEvidenceSubmissionsCoverageAware']))

  cases.push(selfTestCase('owner evidence audit manifest is required', fixtures => {
    delete fixtures.ownerEvidenceSubmissions.auditManifest
    fixtures.ownerEvidenceSubmissions.assertions.auditManifestCoversEveryScannedFile = false
  }, ['ownerEvidenceSubmissionsCoverageAware']))

  cases.push(selfTestCase('owner evidence report must include coverage matrix', fixtures => {
    delete fixtures.ownerEvidenceSubmissions.coverageMatrix
  }, ['ownerEvidenceSubmissionsBoundaryPassed', 'ownerEvidenceSubmissionsCoverageAware']))

  cases.push(selfTestCase('owner evidence incoming README portable artifact guidance is required', fixtures => {
    fixtures.ownerEvidenceSubmissions.assertions.incomingReadmePortableBoundArtifactGuidanceCurrent = false
    fixtures.ownerEvidenceSubmissions.incomingReadmePortableBoundArtifactGuidanceContract.passed = false
    fixtures.ownerEvidenceSubmissions.incomingReadmePortableBoundArtifactGuidanceContract.missingTokens = [
      'portable relative artifact path (forward slash only, no empty, `.`, or `..` segments; no backslashes)'
    ]
  }, ['ownerEvidenceSubmissionsBoundaryPassed', 'ownerEvidenceSubmissionsCoverageAware']))

  cases.push(selfTestCase('owner evidence incoming README planned filename and closure-review guidance is required', fixtures => {
    fixtures.ownerEvidenceSubmissions.assertions.incomingReadmePlannedFileIdentityGuidanceCurrent = false
    fixtures.ownerEvidenceSubmissions.incomingReadmePlannedFileIdentityGuidanceContract.passed = false
    fixtures.ownerEvidenceSubmissions.incomingReadmePlannedFileIdentityGuidanceContract.missingTokens = [
      '`<ownerActionId>.<rawEvidenceKind>.submission.json`'
    ]
    fixtures.ownerEvidenceSubmissions.assertions.incomingReadmeSubmissionBindingGuidanceCurrent = false
    fixtures.ownerEvidenceSubmissions.incomingReadmeSubmissionBindingGuidanceContract.passed = false
    fixtures.ownerEvidenceSubmissions.incomingReadmeSubmissionBindingGuidanceContract.missingTokens = [
      'Submission wrapper binding rules:'
    ]
    fixtures.ownerEvidenceSubmissions.assertions.incomingReadmeClosureReviewDecisionGuidanceCurrent = false
    fixtures.ownerEvidenceSubmissions.incomingReadmeClosureReviewDecisionGuidanceContract.passed = false
    fixtures.ownerEvidenceSubmissions.incomingReadmeClosureReviewDecisionGuidanceContract.missingTokens = [
      'Closure-review decision files are independent reviewer inputs.'
    ]
    fixtures.ownerEvidenceSubmissions.assertions.incomingReadmeReviewStatusGuidanceCurrent = false
    fixtures.ownerEvidenceSubmissions.incomingReadmeReviewStatusGuidanceContract.passed = false
    fixtures.ownerEvidenceSubmissions.incomingReadmeReviewStatusGuidanceContract.missingTokens = [
      'Schema-valid `blocked` or `rejected` wrappers are recorded for review but do not advance coverage completeness.'
    ]
  }, ['ownerEvidenceSubmissionsBoundaryPassed', 'ownerEvidenceSubmissionsCoverageAware']))

  cases.push(selfTestCase('owner evidence coverage matrix cannot claim product gate closure', fixtures => {
    fixtures.ownerEvidenceSubmissions.coverageMatrix[0].productGateClosed = true
    fixtures.ownerEvidenceSubmissions.assertions.coverageMatrixDoesNotCloseProductGates = false
  }, ['ownerEvidenceSubmissionsCoverageAware', 'ownerEvidenceSubmissionsNotMisclassifiedAsGateClosure']))

  cases.push(selfTestCase('owner evidence coverage summary must match coverage rows', fixtures => {
    fixtures.ownerEvidenceSubmissions.submissionSummary.missingRequiredEvidenceOwnerActionIds = []
  }, ['ownerEvidenceSubmissionsBoundaryPassed', 'ownerEvidenceSubmissionsCoverageAware']))

  cases.push(selfTestCase('owner evidence summary must mirror raw submissions directly', fixtures => {
    fixtures.ownerEvidenceSubmissions.submissionSummary.acceptedOwnerActionIds = [REQUIRED_OWNER_ACTION_IDS[0]]
  }, [
    'ownerEvidenceSubmissionsBoundaryPassed',
    'ownerEvidenceSubmissionsCoverageAware',
    'ownerEvidenceSubmissionSummaryMirrorsRawSubmissions'
  ]))

  cases.push(selfTestCase('owner evidence coverage rows must mirror raw submissions directly', fixtures => {
    fixtures.ownerEvidenceSubmissions.coverageMatrix[0].acceptedSubmissionCount = 1
  }, [
    'ownerEvidenceSubmissionsBoundaryPassed',
    'ownerEvidenceSubmissionsCoverageAware',
    'ownerEvidenceCoverageRowsMirrorRawSubmissions'
  ]))

  cases.push(selfTestCase('owner evidence submissions cannot claim product gate closure', fixtures => {
    fixtures.ownerEvidenceSubmissions.assertions.acceptedSubmissionsDoNotCloseProductGates = false
    fixtures.ownerEvidenceSubmissions.submissions = [{
      claim: {
        productGateClosed: true,
        readyToClaimR9Complete: false
      }
    }]
  }, ['ownerEvidenceSubmissionsNotMisclassifiedAsGateClosure']))

  cases.push(selfTestCase('owner evidence operator readiness must preserve template coverage', fixtures => {
    fixtures.ownerEvidenceOperatorReadiness.assertions.templatePackCoversEveryRequiredKind = false
    fixtures.ownerEvidenceOperatorReadiness.allPassed = false
  }, ['ownerEvidenceOperatorReadinessPassed']))

  cases.push(selfTestCase('owner evidence operator readiness must include execution pack', fixtures => {
    delete fixtures.ownerEvidenceOperatorReadiness.executionPack
  }, ['ownerEvidenceOperatorReadinessPassed']))

  cases.push(selfTestCase('owner evidence operator readiness must preserve submission verifier command', fixtures => {
    fixtures.ownerEvidenceOperatorReadiness.executionPack.submissionVerifierCommand = 'pnpm verify:r9-owner-evidence-submissions'
  }, ['ownerEvidenceOperatorReadinessPassed']))

  cases.push(selfTestCase('owner evidence operator readiness must include submission review checklist', fixtures => {
    fixtures.ownerEvidenceOperatorReadiness.executionPack.rows[0].reviewChecklist.pop()
    fixtures.ownerEvidenceOperatorReadiness.assertions.executionPackIncludesSubmissionReviewChecklist = false
  }, ['ownerEvidenceOperatorReadinessPassed']))

  cases.push(selfTestCase('owner evidence operator readiness must include submission packet plan', fixtures => {
    fixtures.ownerEvidenceOperatorReadiness.executionPack.submissionPackets[0].evidenceFiles[0].templatePaths = []
    fixtures.ownerEvidenceOperatorReadiness.assertions.executionPackIncludesSubmissionPacketPlan = false
  }, ['ownerEvidenceOperatorReadinessPassed']))

  cases.push(selfTestCase('owner evidence operator readiness must use safe unique submission file identities', fixtures => {
    const row = fixtures.ownerEvidenceOperatorReadiness.executionPack.rows[1]
    const packet = fixtures.ownerEvidenceOperatorReadiness.executionPack.submissionPackets
      .find(item => item.ownerActionId === row.ownerActionId)
    row.submissionPacket.evidenceFiles[1].submissionWrapperFileName = '../escape.submission.json'
    packet.evidenceFiles[1].submissionWrapperFileName = row.submissionPacket.evidenceFiles[0].submissionWrapperFileName
    fixtures.ownerEvidenceOperatorReadiness.assertions.executionPackUsesSafeSubmissionFileIdentities = false
    fixtures.ownerEvidenceOperatorReadiness.summary.submissionPacketUniqueFileNameCount = 15
    fixtures.ownerEvidenceOperatorReadiness.summary.executionPackRowsWithSafeSubmissionFileIdentities = 6
    fixtures.ownerEvidenceOperatorReadiness.summary.submissionPacketsWithSafeFileIdentities = 6
  }, ['ownerEvidenceOperatorReadinessPassed']))

  cases.push(selfTestCase('owner evidence operator readiness must bind submission packet templates', fixtures => {
    fixtures.ownerEvidenceOperatorReadiness.executionPack.rows[0].submissionPacket.evidenceFiles[0].templateFileBindings[0].sha256 = 'not-a-sha'
    fixtures.ownerEvidenceOperatorReadiness.assertions.executionPackBindsSubmissionPacketsToTemplateFiles = false
  }, ['ownerEvidenceOperatorReadinessPassed']))

  cases.push(selfTestCase('owner evidence operator readiness must bind action dossier context', fixtures => {
    fixtures.ownerEvidenceOperatorReadiness.executionPack.rows[0].actionDossierContext.currentBoundary = 'stale boundary'
    fixtures.ownerEvidenceOperatorReadiness.executionPack.rows[0].submissionPacket.actionDossierContext.currentBoundary = 'stale boundary'
    fixtures.ownerEvidenceOperatorReadiness.executionPack.submissionPackets[0].actionDossierContext.currentBoundary = 'stale boundary'
    fixtures.ownerEvidenceOperatorReadiness.assertions.executionPackBindsActionDossierContext = false
  }, ['ownerEvidenceOperatorReadinessPassed']))

  cases.push(selfTestCase('owner evidence operator readiness must carry raw-evidence semantic review rules', fixtures => {
    delete fixtures.ownerEvidenceOperatorReadiness.executionPack.rows[0].requiredSemanticRulesByKind['zero-egress-capture-report']
    fixtures.ownerEvidenceOperatorReadiness.assertions.executionPackIncludesRawEvidenceSemanticReviewRules = false
  }, ['ownerEvidenceOperatorReadinessPassed']))

  cases.push(selfTestCase('owner evidence operator readiness must carry portable bound-artifact path guidance', fixtures => {
    const staleRule = 'raw evidence observations.captureArtifact must bind a real zero-egress capture artifact by relative path, sha256, byte size, and mtime'
    fixtures.ownerEvidenceOperatorReadiness.executionPack.rows[0].requiredSemanticRulesByKind['zero-egress-capture-report'] =
      fixtures.ownerEvidenceOperatorReadiness.executionPack.rows[0].requiredSemanticRulesByKind['zero-egress-capture-report']
        .map(rule => rule.includes(REQUIRED_BOUND_ARTIFACT_PATH_RULE_DETAIL) ? staleRule : rule)
    fixtures.ownerEvidenceOperatorReadiness.executionPack.rows[0].submissionPacket.evidenceFiles[0].requiredSemanticRules =
      fixtures.ownerEvidenceOperatorReadiness.executionPack.rows[0].submissionPacket.evidenceFiles[0].requiredSemanticRules
        .map(rule => rule.includes(REQUIRED_BOUND_ARTIFACT_PATH_RULE_DETAIL) ? staleRule : rule)
    fixtures.ownerEvidenceOperatorReadiness.executionPack.submissionPackets[0].evidenceFiles[0].requiredSemanticRules =
      fixtures.ownerEvidenceOperatorReadiness.executionPack.submissionPackets[0].evidenceFiles[0].requiredSemanticRules
        .map(rule => rule.includes(REQUIRED_BOUND_ARTIFACT_PATH_RULE_DETAIL) ? staleRule : rule)
    fixtures.ownerEvidenceOperatorReadiness.assertions.executionPackIncludesPortableBoundArtifactPathRules = false
    fixtures.ownerEvidenceOperatorReadiness.summary.executionPackRowsWithPortableBoundArtifactPathRules = 6
    fixtures.ownerEvidenceOperatorReadiness.summary.submissionPacketsWithPortableBoundArtifactPathRules = 6
  }, ['ownerEvidenceOperatorReadinessPassed']))

  cases.push(selfTestCase('owner evidence operator readiness must quarantine default-forbidden commands', fixtures => {
    const row = fixtures.ownerEvidenceOperatorReadiness.executionPack.rows[0]
    const packet = fixtures.ownerEvidenceOperatorReadiness.executionPack.submissionPackets
      .find(item => item.ownerActionId === row.ownerActionId)
    const forbiddenCommand = row.commands.defaultForbiddenCommands[0]
    row.commands.safePreflightCommand = forbiddenCommand
    row.submissionPacket.commands.safePreflightCommand = forbiddenCommand
    packet.commands.safePreflightCommand = forbiddenCommand
    row.commands.defaultForbiddenCommands = ['pnpm dev']
    row.submissionPacket.commands.defaultForbiddenCommands = ['pnpm dev']
    packet.commands.defaultForbiddenCommands = ['pnpm dev']
    fixtures.ownerEvidenceOperatorReadiness.assertions.actionDossierRequiresActionForbiddenCommandIdentities = false
    fixtures.ownerEvidenceOperatorReadiness.assertions.operatorPlanDefaultForbiddenCommandIdentitiesCurrent = false
    fixtures.ownerEvidenceOperatorReadiness.assertions.executionPackQuarantinesDefaultForbiddenCommands = false
    fixtures.ownerEvidenceOperatorReadiness.assertions.executionPackSafePreflightCommandsNoWindowOnly = false
    fixtures.ownerEvidenceOperatorReadiness.summary.executionPackRowsWithForbiddenCommandQuarantine = 6
    fixtures.ownerEvidenceOperatorReadiness.summary.submissionPacketsWithForbiddenCommandQuarantine = 6
    fixtures.ownerEvidenceOperatorReadiness.summary.executionPackRowsWithNoWindowSafePreflight = 6
    fixtures.ownerEvidenceOperatorReadiness.summary.submissionPacketsWithNoWindowSafePreflight = 6
    fixtures.ownerEvidenceOperatorReadiness.summary.operatorPlanRowsWithCurrentDefaultForbiddenCommandIdentities = 6
    fixtures.ownerEvidenceOperatorReadiness.summary.executionPackRowsWithCurrentDefaultForbiddenCommandIdentities = 6
    fixtures.ownerEvidenceOperatorReadiness.summary.submissionPacketsWithCurrentDefaultForbiddenCommandIdentities = 6
  }, ['ownerEvidenceOperatorReadinessPassed']))

  cases.push(selfTestCase('owner evidence operator readiness rejects stale template hash binding', fixtures => {
    fixtures.ownerEvidenceOperatorReadiness.executionPack.rows[0].submissionPacket.evidenceFiles[0].templateFileBindings[0].sha256 = 'b'.repeat(64)
  }, ['ownerEvidenceOperatorReadinessPassed']))

  cases.push(selfTestCase('owner evidence operator readiness rejects stale template size binding', fixtures => {
    fixtures.ownerEvidenceOperatorReadiness.executionPack.rows[0].submissionPacket.evidenceFiles[0].templateFileBindings[0].sizeBytes += 1
  }, ['ownerEvidenceOperatorReadinessPassed']))

  cases.push(selfTestCase('owner evidence operator readiness rejects stale template mtime binding', fixtures => {
    fixtures.ownerEvidenceOperatorReadiness.executionPack.rows[0].submissionPacket.evidenceFiles[0].templateFileBindings[0].mtime = '2026-06-09T09:09:09.000Z'
  }, ['ownerEvidenceOperatorReadinessPassed']))

  cases.push(selfTestCase('owner evidence operator readiness rejects mismatched template file name binding', fixtures => {
    fixtures.ownerEvidenceOperatorReadiness.executionPack.rows[0].submissionPacket.evidenceFiles[0].templateFileBindings[0].fileName = 'mismatched.template.json'
  }, ['ownerEvidenceOperatorReadinessPassed']))

  cases.push(selfTestCase('owner evidence operator readiness must bind execution pack rows to canonical gate ids', fixtures => {
    const row = fixtures.ownerEvidenceOperatorReadiness.executionPack.rows[0]
    const packet = fixtures.ownerEvidenceOperatorReadiness.executionPack.submissionPackets
      .find(item => item.ownerActionId === row.ownerActionId)
    row.gateId = 'STALE_GATE_ID'
    row.closureBoundary.closureReviewDecision.gateId = 'STALE_GATE_ID'
    row.submissionPacket.gateId = 'STALE_GATE_ID'
    row.submissionPacket.closureBoundary.closureReviewDecision.gateId = 'STALE_GATE_ID'
    packet.gateId = 'STALE_GATE_ID'
    packet.closureBoundary.closureReviewDecision.gateId = 'STALE_GATE_ID'
  }, ['ownerEvidenceOperatorReadinessPassed']))

  cases.push(selfTestCase('owner evidence operator readiness must use safe closure-review decision file identities', fixtures => {
    const row = fixtures.ownerEvidenceOperatorReadiness.executionPack.rows[0]
    const packet = fixtures.ownerEvidenceOperatorReadiness.executionPack.submissionPackets
      .find(item => item.ownerActionId === row.ownerActionId)
    row.closureBoundary.closureReviewDecision.plannedDecisionFileName = '../escape.closure-review-decision.json'
    row.submissionPacket.closureBoundary.closureReviewDecision.plannedDecisionFileName =
      row.submissionPacket.evidenceFiles[0].submissionWrapperFileName
    packet.closureBoundary.closureReviewDecision.plannedDecisionFileName =
      row.submissionPacket.evidenceFiles[0].rawEvidenceFileName
    fixtures.ownerEvidenceOperatorReadiness.assertions.executionPackUsesSafeClosureReviewDecisionFileIdentities = false
    fixtures.ownerEvidenceOperatorReadiness.summary.closureReviewDecisionFileCount = 6
    fixtures.ownerEvidenceOperatorReadiness.summary.closureReviewDecisionUniqueFileNameCount = 6
    fixtures.ownerEvidenceOperatorReadiness.summary.executionPackRowsWithSafeClosureReviewDecisionFileIdentity = 6
    fixtures.ownerEvidenceOperatorReadiness.summary.submissionPacketsWithSafeClosureReviewDecisionFileIdentity = 6
  }, [
    'ownerEvidenceOperatorReadinessPassed',
    'ownerEvidenceOperatorReadinessRequiresIndependentClosureReviewDecision'
  ]))

  cases.push(selfTestCase('open gate contract sync guard must pass', fixtures => {
    fixtures.openGateContractSync.assertions.actionDossierMatchesCanonicalContract = false
    fixtures.openGateContractSync.allPassed = false
  }, ['openGateContractSyncGuardPassed']))

  cases.push(selfTestCase('open gate contract sync must carry current doc-pointer self-test count', fixtures => {
    fixtures.openGateContractSync.currentContract.docPointerSelfTestCaseCount = CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT - 1
    fixtures.openGateContractSync.currentContract.closedMachineGateCount = CURRENT_CLOSED_MACHINE_GATE_COUNT - 1
    fixtures.openGateContractSync.currentContract.docPointerCheckedDocumentCount =
      CURRENT_DOC_POINTER_CHECKED_DOCUMENT_COUNT - 1
    fixtures.openGateContractSync.currentContract.docPointerCheckedArtifactCount =
      CURRENT_DOC_POINTER_CHECKED_ARTIFACT_COUNT - 1
    fixtures.openGateContractSync.currentContract.docPointerCheckedArtifactIds = [
      'template-pack-dir',
      'wrong-artifact-id'
    ]
    fixtures.openGateContractSync.currentContract.docPointerPromptCurrentStatusPointerDocumentIds = [
      'master-prd',
      'task-prd'
    ]
  }, ['openGateContractSyncGuardPassed']))

  cases.push(selfTestCase('open gate contract sync must carry current self-test count', fixtures => {
    fixtures.openGateContractSync.selfTest.caseCount = CURRENT_OPEN_GATE_CONTRACT_SYNC_SELF_TEST_CASE_COUNT - 1
    fixtures.openGateContractSync.assertions.docPointerSyncMatchesCanonicalContract = false
  }, ['openGateContractSyncGuardPassed']))

  cases.push(selfTestCase('action dossier must carry planned owner evidence file identity assertion', fixtures => {
    fixtures.actionDossier.assertions.sourceLedgerPlannedOwnerEvidenceFileIdentitiesRequired = false
  }, ['openGateActionDossierPassed']))

  cases.push(selfTestCase('action dossier and completion audit must preserve doc-pointer operator execution-pack row mirrors', fixtures => {
    fixtures.actionDossier.assertions.sourceLedgerDocPointerOperatorExecutionPackMirrorsRequired = false
    fixtures.completionAudit.assertions.latestLedgerHasDocPointerOperatorExecutionPackMirrors = false
    fixtures.completionAudit.assertions.actionDossierRequiresDocPointerOperatorExecutionPackMirrors = false
  }, ['openGateActionDossierPassed', 'r9CompletionAuditPassed']))

  cases.push(selfTestCase('completion audit must carry planned owner evidence file identity assertions', fixtures => {
    fixtures.completionAudit.assertions.latestLedgerHasPlannedOwnerEvidenceFileIdentities = false
    fixtures.completionAudit.assertions.actionDossierRequiresPlannedOwnerEvidenceFileIdentities = false
    fixtures.completionAudit.assertions.latestLedgerSelectionStrategyBound = false
    fixtures.completionAudit.latestLedger.selectionStrategy = 'latest-strict-json'
  }, ['r9CompletionAuditPassed']))

  cases.push(selfTestCase('doc pointer sync must select incoming owner evidence', fixtures => {
    fixtures.docPointerSync.assertions.finalReadinessSelectsIncomingOwnerEvidence = false
    fixtures.docPointerSync.assertions.currentIncomingOwnerEvidenceReadmeObservationKeysCurrent = false
    fixtures.docPointerSync.assertions.currentIncomingOwnerEvidencePortableBoundArtifactGuidanceCurrent = false
    fixtures.docPointerSync.assertions.currentIncomingOwnerEvidenceSubmissionBindingGuidanceCurrent = false
    fixtures.docPointerSync.assertions.currentIncomingOwnerEvidenceClosureReviewDecisionGuidanceCurrent = false
    fixtures.docPointerSync.assertions.currentIncomingOwnerEvidenceCurrentRevisionGuidanceCurrent = false
    fixtures.docPointerSync.assertions.currentIncomingOwnerEvidenceReviewStatusGuidanceCurrent = false
    fixtures.docPointerSync.assertions.currentIncomingOwnerEvidenceEnvironmentGuidanceCurrent = false
    fixtures.docPointerSync.assertions.currentIncomingOwnerEvidenceTemplateScaffoldingGuidanceCurrent = false
    fixtures.docPointerSync.assertions.templatePackProofNotClassifiedAsEvidence = false
    fixtures.docPointerSync.allPassed = false
  }, ['docPointerSyncGuardPassed']))

  cases.push(selfTestCase('doc pointer sync cannot claim zero open gates', fixtures => {
    fixtures.docPointerSync.currentEvidence.openGateCount = 0
  }, ['docPointerSyncGuardPassed']))

  cases.push(selfTestCase('doc pointer sync must reference operator-readiness final chain', fixtures => {
    delete fixtures.docPointerSync.currentEvidence.ownerEvidenceOperatorReadiness
    fixtures.docPointerSync.artifactValidation.checked = fixtures.docPointerSync.artifactValidation.checked
      .filter(row => row.id !== 'owner-evidence-operator-readiness')
  }, ['docPointerSyncGuardPassed']))

  cases.push(selfTestCase('doc pointer sync must carry current contract-sync self-test count', fixtures => {
    fixtures.docPointerSync.currentEvidence.selfTestCases.openGateContractSync =
      CURRENT_OPEN_GATE_CONTRACT_SYNC_SELF_TEST_CASE_COUNT - 1
    const contractSyncRow = fixtures.docPointerSync.artifactValidation.checked
      .find(row => row.id === 'open-gate-contract-sync')
    contractSyncRow.selfTestCaseCount = CURRENT_OPEN_GATE_CONTRACT_SYNC_SELF_TEST_CASE_COUNT - 1
    contractSyncRow.selfTestFailedCaseCount = 1
    contractSyncRow.docPointerSyncMatchesCanonicalContract = false
  }, ['docPointerSyncGuardPassed']))

  cases.push(selfTestCase('doc pointer sync contract-sync row must mirror nested row summaries', fixtures => {
    const contractSyncRow = fixtures.docPointerSync.artifactValidation.checked
      .find(row => row.id === 'open-gate-contract-sync')
    delete contractSyncRow.docPointerOwnerEvidenceOperatorReadinessRow
    delete contractSyncRow.docPointerNoWindowSuiteRow
  }, ['docPointerSyncGuardPassed']))

  cases.push(selfTestCase('doc pointer sync must expose durable checked counts', fixtures => {
    delete fixtures.docPointerSync.checkedDocuments
    delete fixtures.docPointerSync.checkedArtifacts
    delete fixtures.docPointerSync.assertions.checkedDocumentCountMatchesContract
    delete fixtures.docPointerSync.assertions.checkedArtifactCountMatchesContract
  }, ['docPointerSyncGuardPassed']))

  cases.push(selfTestCase('doc pointer sync document rows must expose stale reference counts', fixtures => {
    delete fixtures.docPointerSync.documentValidation.checked[0].staleCurrentReferenceCount
    delete fixtures.docPointerSync.documentValidation.checked[1].staleDocPointerCountReferenceCount
    delete fixtures.docPointerSync.documentValidation.checked[0].staleEvidenceChainCountReferenceCount
    delete fixtures.docPointerSync.assertions.noWindowSuiteDocPointerChildStaleReferenceCountsCurrent
    fixtures.docPointerSync.assertions.noWindowSuiteProofIdsMatchCurrentContract = false
    delete fixtures.docPointerSync.assertions.noWindowSuiteChildProofSelfTestCountsCurrent
    delete fixtures.docPointerSync.assertions.noWindowSuiteOwnerEvidenceSubmissionsChildSelfTestCaseCountCurrent
    delete fixtures.docPointerSync.assertions.noWindowSuiteOpenGateContractSyncChildOwnerReadinessSafePreflightRowsCurrent
    delete fixtures.docPointerSync.assertions.noWindowSuiteVisibleTerminalConsentChildCurrent
    delete fixtures.docPointerSync.assertions.noWindowSuiteProofWrapperTimeoutsChildCurrent
    delete fixtures.docPointerSync.assertions.noWindowSuiteOperatorExecutionPackMirrorContractCurrent
    const noWindowSuiteRow = fixtures.docPointerSync.artifactValidation.checked
      .find(row => row.id === 'no-window-suite')
    noWindowSuiteRow.proofIdsMatchCurrentContract = false
    delete noWindowSuiteRow.childProofSelfTestCountsCurrent
    noWindowSuiteRow.successWorkspaceCleanupSafe = false
    noWindowSuiteRow.childArtifactRetentionSemanticsCurrent = false
    noWindowSuiteRow.temporaryWorkspaceCleanupCleaned = false
    noWindowSuiteRow.temporaryWorkspaceCleanupPassed = false
    noWindowSuiteRow.childArtifactRetentionRetainedArtifactCount = 1
    noWindowSuiteRow.childArtifactRetentionSummaryBoundCount = REQUIRED_NO_WINDOW_TOTAL_PROOF_RUNS - 1
    noWindowSuiteRow.childArtifactRetentionMetadataCurrent = false
    delete noWindowSuiteRow.docPointerChildStaleReferenceCountsCurrent
    delete noWindowSuiteRow.docPointerChildCheckedArtifactIdsCurrent
    delete noWindowSuiteRow.actionDossierChildCurrent
    noWindowSuiteRow.completionAuditChildCurrent = false
    delete noWindowSuiteRow.openGateContractSyncChildCurrent
    noWindowSuiteRow.openGateContractSyncChildArtifactSelectionCurrent = false
    noWindowSuiteRow.openGateContractSyncChildOwnerReadinessSafePreflightProofCount =
      REQUIRED_NO_WINDOW_REPEAT_COUNT
    noWindowSuiteRow.openGateContractSyncChildOwnerReadinessSafePreflightRowCount =
      REQUIRED_NO_WINDOW_REPEAT_COUNT - 1
    noWindowSuiteRow.openGateContractSyncChildOwnerReadinessSafePreflightRowsCurrent = false
    noWindowSuiteRow.visibleTerminalConsentChildCurrent = false
    noWindowSuiteRow.proofWrapperTimeoutsChildCurrent = false
    noWindowSuiteRow.operatorExecutionPackMirrorContractCurrent = false
    noWindowSuiteRow.ownerEvidenceSubmissionsChildCurrent = false
    noWindowSuiteRow.ownerEvidenceSubmissionsChildSelfTestCaseCount = CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT - 1
    noWindowSuiteRow.ownerEvidenceSubmissionsChildSelfTestCaseCountCurrent = false
    delete noWindowSuiteRow.operatorReadinessChildCurrent
  }, ['docPointerSyncGuardPassed']))

  cases.push(selfTestCase('doc pointer sync current evidence must carry current owner-evidence self-test count', fixtures => {
    fixtures.docPointerSync.currentEvidence.selfTestCases.ownerEvidence =
      CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT - 1
  }, ['docPointerSyncGuardPassed']))

  cases.push(selfTestCase('doc pointer sync final-readiness row must mirror sidecar hygiene and evidence disk bindings', fixtures => {
    const finalReadinessRow = fixtures.docPointerSync.artifactValidation.checked
      .find(row => row.id === 'final-readiness')
    delete finalReadinessRow.canonicalArtifactFailedSidecarsAbsent
    finalReadinessRow.canonicalArtifactTransientReportsAbsent = false
    finalReadinessRow.currentEvidenceDiskArtifactBindingsCurrent = false
    finalReadinessRow.failedSidecarCount = 1
    finalReadinessRow.transientArtifactCount = 1
    finalReadinessRow.requiresFailedSidecarInspection = true
  }, ['docPointerSyncGuardPassed']))

  cases.push(selfTestCase('doc pointer sync owner-readiness row must preserve raw operator execution-pack mirror flag', fixtures => {
    const ownerReadinessRow = fixtures.docPointerSync.artifactValidation.checked
      .find(row => row.id === 'owner-evidence-operator-readiness')
    ownerReadinessRow.operatorExecutionPackRowsMirrored = false
  }, ['docPointerSyncGuardPassed']))

  cases.push(selfTestCase('doc pointer sync final-readiness row must mirror operator execution-pack rows', fixtures => {
    const finalReadinessRow = fixtures.docPointerSync.artifactValidation.checked
      .find(row => row.id === 'final-readiness')
    finalReadinessRow.operatorExecutionPackRowsMirrored = false
    finalReadinessRow.operatorExecutionPackRows.canonicalGateBindingsMirrored = false
    finalReadinessRow.operatorExecutionPackRows.rows[0].gateId = 'STALE_GATE_ID'
  }, ['docPointerSyncGuardPassed']))

  cases.push(selfTestCase('doc pointer sync final-readiness row must mirror top-level completion summary', fixtures => {
    const finalReadinessRow = fixtures.docPointerSync.artifactValidation.checked
      .find(row => row.id === 'final-readiness')
    finalReadinessRow.topLevelCompletionSummary.mirrored = false
    finalReadinessRow.topLevelCompletionSummary.acceptedSubmissionCount = 1
    finalReadinessRow.topLevelCompletionSummary.missingOwnerActionIds = REQUIRED_OWNER_ACTION_IDS.slice(1)
  }, ['docPointerSyncGuardPassed']))

  withTempArtifactRoot(artifactRoot => {
    const fixtures = baseSelfTestArtifacts()
    writeSelfTestArtifacts(artifactRoot, fixtures)
    const currentFinalPath = join(artifactRoot, 'r9-doc-pointer-sync', CURRENT_DOC_POINTER_SYNC_FINAL_FILE_NAME)
    const forbiddenFileNames = [
      '2026-06-09-r9-doc-pointer-sync-bootstrap-check.json',
      '2026-06-09-r9-doc-pointer-sync-doc-pointer-suite-final-pre-docs.json',
      '2026-06-09-r9-doc-pointer-sync-doc-pointer-suite-final.json',
      '2026-06-09-r9-doc-pointer-sync-no-window-suite-current.json',
      '2026-06-09-r9-doc-pointer-sync-open-gate-contract-sync-final.json',
      '2026-06-09-r9-doc-pointer-sync-template-pack-current-final.json'
    ]
    forbiddenFileNames.forEach((fileName, index) => {
      const path = writeJsonArtifact(
        artifactRoot,
        'r9-doc-pointer-sync',
        fileName,
        fixtures.docPointerSync
      )
      const mtime = new Date(`2026-06-08T00:${String(index + 1).padStart(2, '0')}:00.000Z`)
      utimesSync(path, mtime, mtime)
    })
    utimesSync(currentFinalPath, new Date('2026-06-08T00:00:00.000Z'), new Date('2026-06-08T00:00:00.000Z'))
    const report = buildOpenGatesReadinessReport({
      artifactRoot,
      generatedAt: new Date('2026-06-08T00:10:00.000Z')
    })
    assert.equal(report.allPassed, false, 'newer bootstrap/intermediate doc-pointer artifacts must keep final readiness hygiene red')
    assert.equal(report.evidence.r9DocPointerSync.fileName, CURRENT_DOC_POINTER_SYNC_FINAL_FILE_NAME)
    assert.equal(report.assertions.docPointerSyncGuardPassed, true)
    assert.equal(report.assertions.canonicalArtifactTransientReportsAbsent, false)
    assert.equal(report.artifactHygiene.transientArtifactCount, forbiddenFileNames.length)
  })
  cases.push({
    name: 'doc pointer selector ignores newer bootstrap and intermediate artifacts but hygiene rejects them',
    expectedFailedAssertions: ['canonicalArtifactTransientReportsAbsent']
  })

  withTempArtifactRoot(artifactRoot => {
    const fixtures = baseSelfTestArtifacts()
    writeSelfTestArtifacts(artifactRoot, fixtures)
    const pollutedPath = writeJsonArtifact(
      artifactRoot,
      'r9-owner-evidence-submissions',
      '2026-06-20-r9-owner-evidence-submissions-current-incoming-refresh-pollution.json',
      fixtures.ownerEvidenceSubmissions
    )
    const newerThanFixtureMtime = new Date(Date.now() + 60_000)
    utimesSync(pollutedPath, newerThanFixtureMtime, newerThanFixtureMtime)
    const report = buildOpenGatesReadinessReport({
      artifactRoot,
      generatedAt: new Date('2026-06-08T00:03:00.000Z')
    })
    assert.equal(report.allPassed, false, 'newer non-canonical current-incoming owner evidence must fail readiness instead of falling back')
    assert.equal(report.evidence.r9OwnerEvidenceSubmissions.fileName, '2026-06-20-r9-owner-evidence-submissions-current-incoming-refresh-pollution.json')
    assert.equal(report.evidence.r9OwnerEvidenceSubmissions.predicatePassed, false)
    assert.equal(report.assertions.ownerEvidenceSubmissionsBoundaryPassed, false)
  })
  cases.push({
    name: 'owner evidence current-incoming selector rejects newer non-canonical artifacts without fallback',
    expectedFailedAssertions: ['ownerEvidenceSubmissionsBoundaryPassed']
  })

  withTempArtifactRoot(artifactRoot => {
    const fixtures = baseSelfTestArtifacts()
    writeSelfTestArtifacts(artifactRoot, fixtures)
    const currentBad = cloneJson(fixtures.ownerEvidenceSubmissions)
    currentBad.submissionSummary.templateErrorCount = 1
    currentBad.assertions.noTemplateErrors = false
    currentBad.generatedAt = '2026-06-08T00:01:00.000Z'
    const currentBadPath = writeJsonArtifact(
      artifactRoot,
      'r9-owner-evidence-submissions',
      CURRENT_OWNER_EVIDENCE_SUBMISSIONS_FILE_NAME,
      currentBad
    )
    const templateProof = cloneJson(fixtures.ownerEvidenceSubmissions)
    templateProof.submissionDir = CURRENT_DOC_POINTER_SYNC_CHAIN.templatePackDir
    templateProof.submissionSummary.skippedTemplateFileCount = 8
    const templateProofPath = writeJsonArtifact(
      artifactRoot,
      'r9-owner-evidence-submissions',
      '2026-06-09-r9-owner-evidence-submissions-template-pack-timestamp-contract-proof.json',
      templateProof
    )
    utimesSync(currentBadPath, new Date('2026-06-08T00:01:00.000Z'), new Date('2026-06-08T00:01:00.000Z'))
    utimesSync(templateProofPath, new Date('2026-06-08T00:02:00.000Z'), new Date('2026-06-08T00:02:00.000Z'))
    const report = buildOpenGatesReadinessReport({
      artifactRoot,
      generatedAt: new Date('2026-06-08T00:02:00.000Z')
    })
    assert.equal(report.allPassed, false, 'bad current incoming owner evidence must not be masked by a newer template-pack proof')
    assert.equal(report.evidence.r9OwnerEvidenceSubmissions.fileName, CURRENT_OWNER_EVIDENCE_SUBMISSIONS_FILE_NAME)
    assert.equal(report.evidence.r9OwnerEvidenceSubmissions.predicatePassed, false)
    assert.equal(report.assertions.ownerEvidenceSubmissionsBoundaryPassed, false)
  })
  cases.push({ name: 'bad current owner evidence is not bypassed by template-pack proof', expectedFailedAssertions: ['ownerEvidenceSubmissionsBoundaryPassed'] })

  const summary = {
    caseCount: cases.length,
    failedCaseCount: 0,
    cases
  }
  if (!quiet) console.log('R9 open-gates readiness self-test passed.')
  return summary
}

function runSelfTestWithoutBootstrapEnv(options = {}) {
  const previous = process.env.DEVHUB_R9_FINAL_READINESS_REFRESH_IN_PROGRESS
  delete process.env.DEVHUB_R9_FINAL_READINESS_REFRESH_IN_PROGRESS
  try {
    return runSelfTest(options)
  } finally {
    if (previous === undefined) delete process.env.DEVHUB_R9_FINAL_READINESS_REFRESH_IN_PROGRESS
    else process.env.DEVHUB_R9_FINAL_READINESS_REFRESH_IN_PROGRESS = previous
  }
}

function main() {
  const args = parseArguments(process.argv.slice(2))
  if (args.selfTest) {
    runSelfTestWithoutBootstrapEnv()
    return
  }

  const reportDir = join(rootDir, 'artifacts', 'r9-open-gates-readiness')
  mkdirSync(reportDir, { recursive: true })
  const reportPath = args.reportPath ?? join(reportDir, `${timestampForFile()}-r9-open-gates-readiness.json`)
  const selfTest = runSelfTestWithoutBootstrapEnv({ quiet: true })
  const report = buildOpenGatesReadinessReport({ selfTest, reportPath })
  const writeResult = writeReadinessReport(reportPath, report)

  if (!report.allPassed) {
    console.error(`[DevHub][R9OpenGatesReadiness] Proof failed: ${writeResult.reportPath}`)
    if (writeResult.preservedCanonical) {
      console.error(`[DevHub][R9OpenGatesReadiness] Preserved passing canonical final readiness report: ${writeResult.canonicalPath}`)
    }
    console.error(JSON.stringify(report.assertions, null, 2))
    process.exit(1)
  }

  console.log(`[DevHub][R9OpenGatesReadiness] Proof complete: ${writeResult.reportPath}`)
  console.log(JSON.stringify({
    readyToClaimR9Complete: report.readyToClaimR9Complete,
    openGateCount: report.completionGuard.openGateCount,
    openGateIds: report.completionGuard.openGateIds,
    selfTest: {
      caseCount: report.selfTest.caseCount,
      failedCaseCount: report.selfTest.failedCaseCount
    }
  }, null, 2))
}

main()
