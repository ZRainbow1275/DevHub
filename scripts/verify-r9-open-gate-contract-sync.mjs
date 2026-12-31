import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import {
  buildOwnerEvidenceClosureHashBindingContract,
  buildOwnerEvidenceClosureReviewContract,
  ownerEvidenceClosureReviewContractIsCurrent,
  ownerEvidenceClosureState
} from './r9-owner-evidence-closure-contract.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const rootDir = resolve(__dirname, '..')
const artifactsDir = join(rootDir, 'artifacts')

const SCHEMA_VERSION = 'devhub-r9-open-gate-contract-sync-proof-v1'
const PROOF_KIND = 'r9-open-gate-contract-sync'
const CURRENT_READINESS_REFRESH_PATH = 'artifacts/r9-open-gates-readiness/2026-06-09-r9-open-gates-readiness-open-gate-contract-sync-refresh.json'
const CURRENT_ACTION_DOSSIER_PATH = 'artifacts/r9-open-gate-action-dossier/2026-06-09-r9-open-gate-action-dossier-open-gate-contract-sync-final.json'
const CURRENT_READINESS_REFRESH_SELECTION_STRATEGY = 'current-open-gate-contract-sync-refresh-json'
const CURRENT_ACTION_DOSSIER_SELECTION_STRATEGY = 'current-open-gate-contract-sync-final-json'

let finalReadinessRefreshBootstrapContext = {
  artifactRoot: artifactsDir,
  reportPath: null
}
let docPointerSyncRefreshBootstrapContext = {
  artifactRoot: artifactsDir,
  reportPath: null
}

function repoRelativePath(value) {
  if (!value) return ''
  return relative(rootDir, resolve(rootDir, value)).replace(/\\/g, '/')
}

function suiteReportPathIsCanonical() {
  return repoRelativePath(process.env.DEVHUB_R9_NO_WINDOW_SUITE_REPORT_PATH) === CURRENT_NO_WINDOW_SUITE_FINAL_PATH
}

function reportPathIsNoWindowSuiteContractSyncChild(reportPath) {
  return /^artifacts\/r9-no-window-proof-suite\/[^/]+\/(?:round-\d{2}\/)?r9-open-gate-contract-sync\.json$/u
    .test(repoRelativePath(reportPath))
}

function reportPathIsCanonicalContractSyncFinal(reportPath, artifactRoot = artifactsDir) {
  return Boolean(reportPath) &&
    resolve(reportPath) === resolve(canonicalOpenGateContractSyncReportPath(artifactRoot))
}

function finalReadinessRefreshBootstrapAllowed() {
  if (process.env.DEVHUB_R9_FINAL_READINESS_REFRESH_IN_PROGRESS !== '1') return false
  const { artifactRoot, reportPath } = finalReadinessRefreshBootstrapContext
  return reportPathIsCanonicalContractSyncFinal(reportPath, artifactRoot)
}

function docPointerSyncRefreshBootstrapAllowed() {
  if (process.env.DEVHUB_R9_DOC_POINTER_SYNC_REFRESH_IN_PROGRESS !== '1') return false
  const { artifactRoot, reportPath } = docPointerSyncRefreshBootstrapContext
  return reportPathIsCanonicalContractSyncFinal(reportPath, artifactRoot) ||
    (
      suiteReportPathIsCanonical() &&
      reportPathIsNoWindowSuiteContractSyncChild(reportPath)
    )
}

function docPointerFinalReadinessRefreshBootstrapAllowed() {
  return docPointerSyncRefreshBootstrapAllowed() || finalReadinessRefreshBootstrapAllowed()
}

const CANONICAL_CONTRACT = [
  {
    gateId: 'ASSERT_NO_TELEMETRY',
    ownerActionId: 'R9-ACTION-ADMIN-ZERO-EGRESS-CAPTURE',
    requiredRawEvidenceKinds: ['zero-egress-capture-report'],
    environmentRequirements: {
      administrator: true,
      visibleTerminalAuthorized: false,
      pnpmDevAuthorized: true,
      authBackedCli: false,
      manualRecording: false,
      multiHostMatrix: false
    },
    defaultForbiddenCommands: ['pnpm dev', 'pnpm check:zero-egress-capture'],
    requiredObservationKeysByKind: {
      'zero-egress-capture-report': ['captureDurationSeconds', 'appScoped', 'packetSummary', 'captureArtifact']
    }
  },
  {
    gateId: 'bench:p4.2-b:acceptance',
    ownerActionId: 'R9-ACTION-CLAUDE-COMPLETION-THEN-30MIN-ORACLE',
    requiredRawEvidenceKinds: ['claude-direct-completion', 'p4-ai-accuracy-acceptance'],
    environmentRequirements: {
      administrator: false,
      visibleTerminalAuthorized: false,
      pnpmDevAuthorized: false,
      authBackedCli: true,
      manualRecording: false,
      multiHostMatrix: false
    },
    defaultForbiddenCommands: ['pnpm bench:p4.2-b:acceptance'],
    requiredObservationKeysByKind: {
      'claude-direct-completion': ['completionObserved', 'cliDescriptor', 'outputReference', 'outputArtifact'],
      'p4-ai-accuracy-acceptance': ['oracleDurationMinutes', 'completionEventCount', 'acceptancePassed', 'oracleArtifact']
    }
  },
  {
    gateId: 'ASSERT_NO_STARTUP_FALSE_COMPLETE',
    ownerActionId: 'R9-ACTION-AI-CLI-120S-LIVE-MATRIX',
    requiredRawEvidenceKinds: ['ai-cli-120s-live-matrix'],
    environmentRequirements: {
      administrator: false,
      visibleTerminalAuthorized: true,
      pnpmDevAuthorized: false,
      authBackedCli: true,
      manualRecording: false,
      multiHostMatrix: false
    },
    defaultForbiddenCommands: [
      'DEVHUB_ALLOW_VISIBLE_TERMINAL_BENCH=1 DEVHUB_R9_AI_LIVE_EVIDENCE_BENCH=1 pnpm bench:r9-ai-live-evidence',
      'pnpm verify:request-continue-fresh-launch -- --open-terminal-ok'
    ],
    requiredObservationKeysByKind: {
      'ai-cli-120s-live-matrix': ['tools', 'durationSeconds', 'falseCompleteObserved', 'matrixRows', 'matrixArtifact']
    }
  },
  {
    gateId: 'ASSERT_CONTENT_PROGRESS',
    ownerActionId: 'R9-ACTION-AUTH-BACKED-30S-CONTENT-PROGRESS',
    requiredRawEvidenceKinds: ['auth-backed-content-progress'],
    environmentRequirements: {
      administrator: false,
      visibleTerminalAuthorized: true,
      pnpmDevAuthorized: false,
      authBackedCli: true,
      manualRecording: false,
      multiHostMatrix: false
    },
    defaultForbiddenCommands: ['DEVHUB_ALLOW_VISIBLE_TERMINAL_BENCH=1 DEVHUB_R9_AI_LIVE_EVIDENCE_BENCH=1 pnpm bench:r9-ai-live-evidence'],
    requiredObservationKeysByKind: {
      'auth-backed-content-progress': ['firstProgressWithinSeconds', 'contentProgressObserved', 'toolName', 'progressArtifact']
    }
  },
  {
    gateId: 'TASKMGR_SIDE_BY_SIDE_MANUAL_RECORDING',
    ownerActionId: 'R9-ACTION-TASKMGR-SIDE-BY-SIDE-RECORDING',
    requiredRawEvidenceKinds: ['taskmgr-side-by-side-recording'],
    environmentRequirements: {
      administrator: false,
      visibleTerminalAuthorized: false,
      pnpmDevAuthorized: false,
      authBackedCli: false,
      manualRecording: true,
      multiHostMatrix: false
    },
    defaultForbiddenCommands: [],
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
  {
    gateId: 'WINDOWS_TERMINAL_CONPTY_CROSS_VERSION',
    ownerActionId: 'R9-ACTION-WT-CONPTY-CROSS-VERSION-MATRIX',
    requiredRawEvidenceKinds: ['wt-conpty-cross-version-matrix'],
    environmentRequirements: {
      administrator: false,
      visibleTerminalAuthorized: true,
      pnpmDevAuthorized: false,
      authBackedCli: false,
      manualRecording: false,
      multiHostMatrix: true
    },
    defaultForbiddenCommands: ['DEVHUB_ALLOW_VISIBLE_TERMINAL_BENCH=1 ...'],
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
  {
    gateId: 'PDH_NATURALLY_AFFECTED_HOST_PROOF',
    ownerActionId: 'R9-ACTION-PDH-NATURALLY-AFFECTED-HOST',
    requiredRawEvidenceKinds: ['pdh-naturally-affected-host'],
    environmentRequirements: {
      administrator: false,
      visibleTerminalAuthorized: false,
      pnpmDevAuthorized: false,
      authBackedCli: false,
      manualRecording: false,
      multiHostMatrix: true
    },
    defaultForbiddenCommands: [],
    requiredObservationKeysByKind: {
      'pdh-naturally-affected-host': ['primaryCollectorFailureObserved', 'pdhFallbackObserved', 'hostEvidenceReference', 'hostArtifact']
    }
  }
]

const OPEN_GATE_IDS = CANONICAL_CONTRACT.map(item => item.gateId)
const OWNER_ACTION_IDS = CANONICAL_CONTRACT.map(item => item.ownerActionId)
const RAW_EVIDENCE_KINDS = CANONICAL_CONTRACT.flatMap(item => item.requiredRawEvidenceKinds)
const OWNER_EVIDENCE_ACTION_REQUIREMENTS = Object.fromEntries(
  CANONICAL_CONTRACT.map(item => [item.ownerActionId, {
    gateId: item.gateId,
    requiredRawEvidenceKinds: item.requiredRawEvidenceKinds
  }])
)
const REQUIRED_NO_WINDOW_PROOF_ID = 'r9-open-gate-contract-sync'
const REQUIRED_NO_WINDOW_PROOF_SCRIPT = 'verify-r9-open-gate-contract-sync.mjs'
const REQUIRED_OPERATOR_READINESS_PROOF_ID = 'r9-owner-evidence-operator-readiness'
const REQUIRED_OPERATOR_READINESS_PROOF_SCRIPT = 'verify-r9-owner-evidence-operator-readiness.mjs'
const REQUIRED_DOC_POINTER_SYNC_PROOF_ID = 'r9-doc-pointer-sync'
const REQUIRED_DOC_POINTER_SYNC_PROOF_SCRIPT = 'verify-r9-doc-pointer-sync.mjs'
const REQUIRED_NO_WINDOW_SOURCE_PROOF_IDS = [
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
  REQUIRED_OPERATOR_READINESS_PROOF_ID,
  REQUIRED_NO_WINDOW_PROOF_ID,
  REQUIRED_DOC_POINTER_SYNC_PROOF_ID
]
const REQUIRED_NO_WINDOW_PROOF_COUNT_PER_ROUND = 14
const REQUIRED_NO_WINDOW_TOTAL_PROOF_RUNS = 140
const REQUIRED_NO_WINDOW_REPEAT_COUNT =
  REQUIRED_NO_WINDOW_TOTAL_PROOF_RUNS / REQUIRED_NO_WINDOW_PROOF_COUNT_PER_ROUND
const CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT = 145
const PREVIOUS_CANONICAL_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT = 143
const OWNER_EVIDENCE_REFRESH_BOOTSTRAP_SELF_TEST_CASE_COUNTS = new Set([
  PREVIOUS_CANONICAL_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT,
  CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT - 1
])
const CURRENT_READINESS_SELF_TEST_CASE_COUNT = 93
const CURRENT_ACTION_DOSSIER_SELF_TEST_CASE_COUNT = 33
const CURRENT_COMPLETION_AUDIT_SELF_TEST_CASE_COUNT = 43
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
const CURRENT_PROMPT_STATUS_POINTER_DOCUMENT_IDS = ['master-prd', 'overview']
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
const DOC_POINTER_NO_WINDOW_SUITE_CLEANUP_RETENTION_ROW_FIELDS = [
  'successWorkspaceCleanupSafe',
  'childArtifactRetentionSemanticsCurrent',
  'temporaryWorkspaceCleanupPolicy',
  'temporaryWorkspaceCleanupAttempted',
  'temporaryWorkspaceCleanupCleaned',
  'temporaryWorkspaceCleanupPassed',
  'childArtifactRetentionPolicy',
  'childArtifactRetentionProofCount',
  'childArtifactRetentionExpectedProofCount',
  'childArtifactRetentionMetadataRowCount',
  'childArtifactRetentionCleanedArtifactCount',
  'childArtifactRetentionRetainedArtifactCount',
  'childArtifactRetentionSummaryBoundCount',
  'childArtifactRetentionMetadataCurrent'
]
const CURRENT_CLOSED_MACHINE_GATE_COUNT = 12
const CURRENT_OPERATOR_REVIEW_CHECKLIST_ITEM_COUNT = 10
const CURRENT_OPERATOR_EXECUTION_PACK_PLANNED_FILE_NAME_COUNT = RAW_EVIDENCE_KINDS.length * 2
const CURRENT_OPERATOR_EXECUTION_PACK_SEMANTIC_RULE_COUNT = 42
const OPERATOR_READINESS_GATE_CURRENT_EVIDENCE_STATIC_TOKENS = [
  `${CANONICAL_CONTRACT.length} owner actions`,
  `${CURRENT_OPERATOR_EXECUTION_PACK_PLANNED_FILE_NAME_COUNT} planned submission/raw-evidence filenames`,
  `${CURRENT_OPERATOR_REVIEW_CHECKLIST_ITEM_COUNT} review checklist items`,
  `${CURRENT_OPERATOR_EXECUTION_PACK_SEMANTIC_RULE_COUNT} raw-evidence semantic review rules`,
  'default-forbidden command quarantine',
  'action-dossier context',
  'closure-review decision boundaries'
]

function operatorReadinessGateCurrentEvidenceTokens(acceptedSubmissionCount) {
  return [
    ...OPERATOR_READINESS_GATE_CURRENT_EVIDENCE_STATIC_TOKENS,
    `accepted evidence at ${acceptedSubmissionCount}`
  ]
}
const CURRENT_OPERATOR_SAFE_PREFLIGHT_COMMANDS_BY_ACTION = Object.freeze({
  'R9-ACTION-ADMIN-ZERO-EGRESS-CAPTURE': 'node ./scripts/verify-zero-egress-capture.mjs --preflight --report <path>',
  'R9-ACTION-CLAUDE-COMPLETION-THEN-30MIN-ORACLE': 'pnpm verify:claude-completion-readiness -- --preflight-only',
  'R9-ACTION-AI-CLI-120S-LIVE-MATRIX': 'pnpm verify:r9-real-cli-readiness',
  'R9-ACTION-AUTH-BACKED-30S-CONTENT-PROGRESS': 'pnpm verify:r9-real-cli-readiness',
  'R9-ACTION-TASKMGR-SIDE-BY-SIDE-RECORDING': 'pnpm verify:taskmgr-parity',
  'R9-ACTION-WT-CONPTY-CROSS-VERSION-MATRIX': 'pnpm verify:visible-terminal-consent',
  'R9-ACTION-PDH-NATURALLY-AFFECTED-HOST': 'DEVHUB_PDH_CPU_FALLBACK_BENCH=1 pnpm exec vitest run src/main/services/monitor/SystemMetricsCollector.pdh-fallback-bench.test.ts --pool=forks --maxWorkers=1'
})
const CURRENT_OPERATOR_SEMANTIC_RULE_COUNT_BY_OWNER_ACTION_ID = Object.freeze({
  'R9-ACTION-ADMIN-ZERO-EGRESS-CAPTURE': 5,
  'R9-ACTION-CLAUDE-COMPLETION-THEN-30MIN-ORACLE': 8,
  'R9-ACTION-AI-CLI-120S-LIVE-MATRIX': 7,
  'R9-ACTION-AUTH-BACKED-30S-CONTENT-PROGRESS': 5,
  'R9-ACTION-TASKMGR-SIDE-BY-SIDE-RECORDING': 4,
  'R9-ACTION-WT-CONPTY-CROSS-VERSION-MATRIX': 9,
  'R9-ACTION-PDH-NATURALLY-AFFECTED-HOST': 4
})
const CURRENT_OPEN_GATE_CONTRACT_SYNC_FINAL_FILE_NAME = '2026-06-09-r9-open-gate-contract-sync-final.json'
const CURRENT_DOC_POINTER_SYNC_FINAL_FILE_NAME = '2026-06-09-r9-doc-pointer-sync-operator-readiness-final.json'
const CURRENT_TEMPLATE_PACK_DIR_PATH = 'artifacts/r9-owner-evidence-submissions/templates/2026-06-09-owner-evidence-template-pack-timestamp-contract'
const CURRENT_TEMPLATE_PACK_PROOF_PATH = 'artifacts/r9-owner-evidence-submissions/2026-06-09-r9-owner-evidence-submissions-template-pack-timestamp-contract-proof.json'
const CURRENT_INCOMING_OWNER_EVIDENCE_PATH = 'artifacts/r9-owner-evidence-submissions/2026-06-09-r9-owner-evidence-submissions-template-pack-current-incoming-refresh.json'
const CURRENT_INCOMING_OWNER_EVIDENCE_FILE_NAME = CURRENT_INCOMING_OWNER_EVIDENCE_PATH.split('/').pop()
const CURRENT_OPERATOR_READINESS_FINAL_PATH = 'artifacts/r9-owner-evidence-operator-readiness/2026-06-09-r9-owner-evidence-operator-readiness-final.json'
const CURRENT_NO_WINDOW_COMMAND_SAFETY_FILE_NAME = '2026-06-09-r9-no-window-command-safety-operator-readiness.json'
const CURRENT_NO_WINDOW_COMMAND_SAFETY_PATH = `artifacts/r9-no-window-command-safety/${CURRENT_NO_WINDOW_COMMAND_SAFETY_FILE_NAME}`
const CURRENT_COMMAND_SAFETY_SELF_TEST_CASE_COUNT = 6
const CURRENT_OPEN_GATE_CONTRACT_SYNC_PATH = 'artifacts/r9-open-gate-contract-sync/2026-06-09-r9-open-gate-contract-sync-final.json'
const CURRENT_NO_WINDOW_SUITE_FINAL_PATH = 'artifacts/r9-no-window-proof-suite/2026-06-09-r9-no-window-proof-suite-open-gate-contract-sync-10x.json'
const CURRENT_COMPLETION_AUDIT_PATH = 'artifacts/r9-completion-audit/2026-06-09-r9-completion-audit-open-gate-contract-sync-after-final-readiness.json'
const CURRENT_FINAL_READINESS_PATH = 'artifacts/r9-open-gates-readiness/2026-06-09-r9-open-gates-readiness-open-gate-contract-sync-final.json'
const CURRENT_READINESS_REFRESH_FILE_NAME = CURRENT_READINESS_REFRESH_PATH.split('/').pop()
const CURRENT_ACTION_DOSSIER_FILE_NAME = CURRENT_ACTION_DOSSIER_PATH.split('/').pop()
const CURRENT_COMPLETION_AUDIT_FILE_NAME = CURRENT_COMPLETION_AUDIT_PATH.split('/').pop()
const CURRENT_DOC_POINTER_CANONICAL_ARTIFACT_ROWS = [
  ['template-pack-dir', CURRENT_TEMPLATE_PACK_DIR_PATH],
  ['template-pack-proof', CURRENT_TEMPLATE_PACK_PROOF_PATH],
  ['current-incoming-owner-evidence', CURRENT_INCOMING_OWNER_EVIDENCE_PATH],
  ['owner-evidence-operator-readiness', CURRENT_OPERATOR_READINESS_FINAL_PATH],
  ['open-gate-contract-sync', CURRENT_OPEN_GATE_CONTRACT_SYNC_PATH],
  ['no-window-suite', CURRENT_NO_WINDOW_SUITE_FINAL_PATH],
  ['no-window-command-safety', CURRENT_NO_WINDOW_COMMAND_SAFETY_PATH],
  ['readiness-refresh', CURRENT_READINESS_REFRESH_PATH],
  ['action-dossier', CURRENT_ACTION_DOSSIER_PATH],
  ['completion-audit', CURRENT_COMPLETION_AUDIT_PATH],
  ['final-readiness', CURRENT_FINAL_READINESS_PATH]
]
const CURRENT_DOC_POINTER_CHECKED_ARTIFACT_IDS = CURRENT_DOC_POINTER_CANONICAL_ARTIFACT_ROWS.map(([id]) => id)
const CURRENT_DOC_POINTER_REFRESH_DEFERRED_ARTIFACT_ROWS = [
  ['open-gate-contract-sync', CURRENT_OPEN_GATE_CONTRACT_SYNC_PATH],
  ['no-window-suite', CURRENT_NO_WINDOW_SUITE_FINAL_PATH],
  ['readiness-refresh', CURRENT_READINESS_REFRESH_PATH],
  ['final-readiness', CURRENT_FINAL_READINESS_PATH]
]

const SOURCE_SPECS = [
  {
    id: 'owner-evidence-submissions',
    path: 'scripts/verify-r9-owner-evidence-submissions.mjs',
    requiredTokens: [
      'const REQUIRED_ACTIONS',
      'const REQUIRED_RAW_OBSERVATION_KEYS_BY_KIND',
      ...OPEN_GATE_IDS,
      ...OWNER_ACTION_IDS,
      ...RAW_EVIDENCE_KINDS,
      ...observationKeys()
    ]
  },
  {
    id: 'open-gate-action-dossier',
    path: 'scripts/verify-r9-open-gate-action-dossier.mjs',
    requiredTokens: [
      'const ACTION_PROFILES',
      ...OPEN_GATE_IDS,
      ...OWNER_ACTION_IDS,
      'defaultForbiddenCommands',
      'safePreflightCommand'
    ]
  },
  {
    id: 'open-gates-readiness',
    path: 'scripts/verify-r9-open-gates-readiness.mjs',
    requiredTokens: [
      'const OWNER_EVIDENCE_ACTION_COVERAGE_REQUIREMENTS',
      'function buildOpenGates(ownerEvidenceJson = null)',
      ...OPEN_GATE_IDS,
      ...OWNER_ACTION_IDS,
      ...RAW_EVIDENCE_KINDS
    ]
  },
  {
    id: 'completion-audit',
    path: 'scripts/verify-r9-completion-audit.mjs',
    requiredTokens: [
      'const REQUIRED_OPEN_GATE_IDS',
      'const REQUIRED_OWNER_ACTION_IDS',
      'const REQUIRED_ACTION_FLAGS',
      ...OPEN_GATE_IDS,
      ...OWNER_ACTION_IDS
    ]
  },
  {
    id: 'no-window-proof-suite',
    path: 'scripts/verify-r9-no-window-proof-suite.mjs',
    requiredTokens: [
      REQUIRED_NO_WINDOW_PROOF_ID,
      REQUIRED_NO_WINDOW_PROOF_SCRIPT,
      REQUIRED_OPERATOR_READINESS_PROOF_ID,
      REQUIRED_OPERATOR_READINESS_PROOF_SCRIPT,
      REQUIRED_DOC_POINTER_SYNC_PROOF_ID,
      REQUIRED_DOC_POINTER_SYNC_PROOF_SCRIPT
    ]
  },
  {
    id: 'no-window-command-safety',
    path: 'scripts/verify-r9-no-window-command-safety.mjs',
    requiredTokens: [
      REQUIRED_NO_WINDOW_PROOF_SCRIPT,
      REQUIRED_OPERATOR_READINESS_PROOF_SCRIPT,
      REQUIRED_DOC_POINTER_SYNC_PROOF_SCRIPT
    ]
  }
]

function timestampForFile() {
  return new Date().toISOString().replace(/[:.]/g, '-')
}

function parseArguments(argv) {
  const reportIndex = argv.indexOf('--report')
  const reportPath = reportIndex >= 0 && argv[reportIndex + 1] && !argv[reportIndex + 1].startsWith('--')
    ? resolve(process.cwd(), argv[reportIndex + 1])
    : null
  return {
    reportPath,
    selfTest: argv.includes('--self-test')
  }
}

function observationKeys() {
  return [...new Set(CANONICAL_CONTRACT.flatMap(item =>
    Object.values(item.requiredObservationKeysByKind).flat()
  ))]
}

function sourceText(path) {
  return readFileSync(join(rootDir, path), 'utf8')
}

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, 'utf8'))
}

function sha256File(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex')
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
  if (!closureReadyGateIds.every(gateId => OPEN_GATE_IDS.includes(gateId))) return null
  if (!closureReadyOwnerActionIds.every(ownerActionId => OWNER_ACTION_IDS.includes(ownerActionId))) return null
  const openGateIds = OPEN_GATE_IDS.filter(gateId => !closureReadyGateIds.includes(gateId))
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

function plannedEvidenceFileName(ownerActionId, rawEvidenceKind, suffix) {
  return `${ownerActionId}.${rawEvidenceKind}.${suffix}.json`
}

function plannedClosureReviewDecisionFileName(ownerActionId) {
  return `${ownerActionId}.closure-review-decision.json`
}

function expectedOperatorExecutionPackMirrorRows() {
  return CANONICAL_CONTRACT.map(item => ({
    ownerActionId: item.ownerActionId,
    gateId: item.gateId,
    requiredRawEvidenceKinds: item.requiredRawEvidenceKinds,
    rawEvidenceFileNames: item.requiredRawEvidenceKinds.map(kind =>
      plannedEvidenceFileName(item.ownerActionId, kind, 'raw-evidence')
    ),
    submissionWrapperFileNames: item.requiredRawEvidenceKinds.map(kind =>
      plannedEvidenceFileName(item.ownerActionId, kind, 'submission')
    ),
    closureReviewDecisionFileName: plannedClosureReviewDecisionFileName(item.ownerActionId),
    safePreflightCommand: CURRENT_OPERATOR_SAFE_PREFLIGHT_COMMANDS_BY_ACTION[item.ownerActionId] ?? null,
    defaultForbiddenCommands: item.defaultForbiddenCommands,
    semanticRuleCount: CURRENT_OPERATOR_SEMANTIC_RULE_COUNT_BY_OWNER_ACTION_ID[item.ownerActionId] ?? null
  }))
}

function operatorExecutionPackRowMirrorFixture() {
  const rows = expectedOperatorExecutionPackMirrorRows().map(row => ({
    ...row,
    reviewChecklistItemCount: CURRENT_OPERATOR_REVIEW_CHECKLIST_ITEM_COUNT,
    defaultForbiddenCommandCount: row.defaultForbiddenCommands.length,
    closureReviewDecisionRequired: true
  }))
  return {
    rowCount: rows.length,
    plannedFileNameCount: CURRENT_OPERATOR_EXECUTION_PACK_PLANNED_FILE_NAME_COUNT,
    uniquePlannedFileNameCount: CURRENT_OPERATOR_EXECUTION_PACK_PLANNED_FILE_NAME_COUNT,
    closureReviewDecisionFileNameCount: CANONICAL_CONTRACT.length,
    uniqueClosureReviewDecisionFileNameCount: CANONICAL_CONTRACT.length,
    totalSemanticRuleCount: CURRENT_OPERATOR_EXECUTION_PACK_SEMANTIC_RULE_COUNT,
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

function environmentRequirementsMatch(actual, expected) {
  if (!actual || typeof actual !== 'object' || Array.isArray(actual)) return false
  return Object.entries(expected).every(([key, value]) => actual[key] === value)
}

function requiredObservationKeysMatch(actual, expected) {
  if (!actual || typeof actual !== 'object' || Array.isArray(actual)) return false
  return Object.entries(expected).every(([kind, keys]) => sameStringMembers(actual[kind], keys))
}

function rowForAction(rows, ownerActionId) {
  return rows.find(row => row?.ownerActionId === ownerActionId) ?? null
}

function actionForGate(actions, gateId) {
  return actions.find(action => action?.id === gateId) ?? null
}

function gateRow(gates, gateId) {
  return gates.find(gate => gate?.id === gateId) ?? null
}

function listJsonArtifacts(category, artifactRoot = artifactsDir) {
  const dir = join(artifactRoot, category)
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter(fileName => fileName.endsWith('.json') && !isFailedSidecarFileName(fileName))
    .map(fileName => {
      const filePath = join(dir, fileName)
      const stat = statSync(filePath)
      return {
        fileName,
        filePath,
        mtimeMs: stat.mtimeMs,
        sizeBytes: stat.size
      }
    })
    .sort((left, right) => right.mtimeMs - left.mtimeMs)
}

function isFailedSidecarFileName(fileName) {
  return /\.failed-[^/\\]+\.json$/u.test(fileName)
}

function selectLatest(category, predicate, artifactRoot = artifactsDir, options = {}) {
  const candidatePredicate = options?.candidatePredicate ?? (() => true)
  const parseErrors = []
  for (const candidate of listJsonArtifacts(category, artifactRoot).filter(candidatePredicate)) {
    try {
      const json = readJson(candidate.filePath)
      const predicatePassed = predicate(json, candidate)
      return {
        found: true,
        predicatePassed,
        path: relative(rootDir, candidate.filePath).replace(/\\/g, '/'),
        fileName: candidate.fileName,
        mtime: new Date(candidate.mtimeMs).toISOString(),
        sizeBytes: candidate.sizeBytes,
        sha256: sha256File(candidate.filePath),
        allPassed: json?.allPassed === true && predicatePassed,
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
    found: false,
    predicatePassed: false,
    path: null,
    fileName: null,
    mtime: null,
    sizeBytes: null,
    sha256: null,
    allPassed: false,
    json: null,
    parseErrors
  }
}

function validateSources({ readSource = sourceText } = {}) {
  const checked = []
  const failures = []
  for (const spec of SOURCE_SPECS) {
    const source = readSource(spec.path)
    const missingTokens = spec.requiredTokens.filter(token => !source.includes(token))
    const passed = missingTokens.length === 0
    checked.push({
      id: spec.id,
      path: spec.path,
      requiredTokenCount: spec.requiredTokens.length,
      missingTokenCount: missingTokens.length,
      missingTokens,
      passed
    })
    if (!passed) {
      failures.push({
        id: spec.id,
        path: spec.path,
        message: 'source file is missing canonical open-gate contract tokens',
        missingTokens
      })
    }
  }
  return {
    passed: failures.length === 0,
    checked,
    failures
  }
}

function ownerEvidenceRowsMatch(json) {
  const rows = Array.isArray(json?.coverageMatrix) ? json.coverageMatrix : []
  if (rows.length !== CANONICAL_CONTRACT.length) return false
  if (json?.submissionDir !== 'artifacts/r9-owner-evidence-submissions/incoming') return false
  if (json?.assertions?.acceptedSubmissionsMatchCurrentRevision !== true) return false
  if (json?.assertions?.acceptedSubmissionsHaveNoTemplatePlaceholders !== true) return false
  if (json?.assertions?.submissionsUsePlannedFileIdentities !== true) return false
  if (json?.assertions?.acceptedSubmissionsMatchPlannedFileIdentities !== true) return false
  if (json?.submissionSummary?.plannedFileIdentityMatchedSubmissionCount !== json?.submissionSummary?.discoveredSubmissionCount) return false
  if (!Number.isInteger(json?.submissionSummary?.schemaAcceptedSubmissionCount)) return false
  if (!Number.isInteger(json?.submissionSummary?.blockedSubmissionCount)) return false
  if (!Number.isInteger(json?.submissionSummary?.reviewRejectedSubmissionCount)) return false
  if (!Number.isInteger(json?.submissionSummary?.rejectedSubmissionCount)) return false
  if (json.submissionSummary.schemaAcceptedSubmissionCount !==
    json.submissionSummary.acceptedSubmissionCount +
    json.submissionSummary.blockedSubmissionCount +
    json.submissionSummary.reviewRejectedSubmissionCount) return false
  if (json?.submissionSummary?.schemaAcceptedSubmissionsWithPlannedFileIdentities !== json?.submissionSummary?.schemaAcceptedSubmissionCount) return false
  if (json?.submissionSummary?.acceptedSubmissionsWithPlannedFileIdentities !== json?.submissionSummary?.acceptedSubmissionCount) return false
  if (json?.assertions?.auditManifestCoversEveryScannedFile !== true) return false
  if (json?.assertions?.auditManifestHashesEveryScannedFile !== true) return false
  if (json?.assertions?.auditManifestCountsMatchSummary !== true) return false
  if (json?.assertions?.auditManifestAcceptedSubmissionsAreHashBound !== true) return false
  if (json?.assertions?.noClosureReviewDecisionErrors !== true) return false
  if (json?.assertions?.closureReviewDecisionFilesDoNotCountAsEvidence !== true) return false
  if (json?.assertions?.closureReviewDecisionHashesMatchAcceptedEvidence !== true) return false
  if (json?.assertions?.closureReviewDecisionContractCurrent !== true) return false
  if (json?.assertions?.templateFilesCarrySemanticReviewGuidance !== true) return false
  if (json?.assertions?.incomingReadmeObservationKeysCurrent !== true) return false
  if (json?.assertions?.incomingReadmePortableBoundArtifactGuidanceCurrent !== true) return false
  if (json?.assertions?.incomingReadmePlannedFileIdentityGuidanceCurrent !== true) return false
  if (json?.assertions?.incomingReadmeSubmissionBindingGuidanceCurrent !== true) return false
  if (json?.assertions?.incomingReadmeClosureReviewDecisionGuidanceCurrent !== true) return false
  if (json?.assertions?.incomingReadmeCurrentRevisionGuidanceCurrent !== true) return false
  if (json?.assertions?.incomingReadmeReviewStatusGuidanceCurrent !== true) return false
  if (json?.assertions?.incomingReadmeEnvironmentGuidanceCurrent !== true) return false
  if (json?.incomingReadmeObservationKeyContract?.passed !== true) return false
  if (json?.incomingReadmePortableBoundArtifactGuidanceContract?.passed !== true) return false
  if (json?.incomingReadmePlannedFileIdentityGuidanceContract?.passed !== true) return false
  if (json?.incomingReadmeSubmissionBindingGuidanceContract?.checked !== true) return false
  if (json?.incomingReadmeSubmissionBindingGuidanceContract?.required !== true) return false
  if (json?.incomingReadmeSubmissionBindingGuidanceContract?.path !== 'artifacts/r9-owner-evidence-submissions/incoming/README.md') return false
  if (json?.incomingReadmeSubmissionBindingGuidanceContract?.passed !== true) return false
  if (!Array.isArray(json?.incomingReadmeSubmissionBindingGuidanceContract?.missingTokens)) return false
  if (json.incomingReadmeSubmissionBindingGuidanceContract.missingTokens.length !== 0) return false
  if (json?.incomingReadmeClosureReviewDecisionGuidanceContract?.passed !== true) return false
  if (json?.incomingReadmeCurrentRevisionGuidanceContract?.passed !== true) return false
  if (json?.incomingReadmeReviewStatusGuidanceContract?.passed !== true) return false
  if (json?.incomingReadmeEnvironmentGuidanceContract?.checked !== true) return false
  if (json?.incomingReadmeEnvironmentGuidanceContract?.required !== true) return false
  if (json?.incomingReadmeEnvironmentGuidanceContract?.path !== 'artifacts/r9-owner-evidence-submissions/incoming/README.md') return false
  if (json?.incomingReadmeEnvironmentGuidanceContract?.passed !== true) return false
  if (!Array.isArray(json?.incomingReadmeEnvironmentGuidanceContract?.missingTokens)) return false
  if (json.incomingReadmeEnvironmentGuidanceContract.missingTokens.length !== 0) return false
  if (json?.assertions?.incomingReadmeTemplateScaffoldingGuidanceCurrent !== true) return false
  if (json?.incomingReadmeTemplateScaffoldingGuidanceContract?.checked !== true) return false
  if (json?.incomingReadmeTemplateScaffoldingGuidanceContract?.required !== true) return false
  if (json?.incomingReadmeTemplateScaffoldingGuidanceContract?.path !== 'artifacts/r9-owner-evidence-submissions/incoming/README.md') return false
  if (json?.incomingReadmeTemplateScaffoldingGuidanceContract?.passed !== true) return false
  if (!Array.isArray(json?.incomingReadmeTemplateScaffoldingGuidanceContract?.missingTokens)) return false
  if (json.incomingReadmeTemplateScaffoldingGuidanceContract.missingTokens.length !== 0) return false
  if (json?.auditManifest?.schemaVersion !== 'devhub-r9-owner-evidence-audit-manifest-v1') return false
  if (json.auditManifest.entryCount !== json.auditManifest.scannedFileCount) return false
  if (json.auditManifest.summary?.acceptedSubmissionCount !== json?.submissionSummary?.acceptedSubmissionCount) return false
  if (json.auditManifest.summary?.schemaAcceptedSubmissionCount !== json?.submissionSummary?.schemaAcceptedSubmissionCount) return false
  if (json.auditManifest.summary?.blockedSubmissionCount !== json?.submissionSummary?.blockedSubmissionCount) return false
  if (json.auditManifest.summary?.reviewRejectedSubmissionCount !== json?.submissionSummary?.reviewRejectedSubmissionCount) return false
  if (json.auditManifest.summary?.rejectedSubmissionCount !== json?.submissionSummary?.rejectedSubmissionCount) return false
  if (json.auditManifest.summary?.skippedTemplateFileCount !== json?.submissionSummary?.skippedTemplateFileCount) return false
  if (json.auditManifest.summary?.skippedClosureReviewDecisionFileCount !== json?.submissionSummary?.skippedClosureReviewDecisionFileCount) return false
  if (json.auditManifest.summary?.closureReviewDecisionErrorCount !== json?.submissionSummary?.closureReviewDecisionErrorCount) return false
  if (!Number.isInteger(json?.submissionSummary?.skippedClosureReviewDecisionFileCount)) return false
  if (json.submissionSummary.skippedClosureReviewDecisionFileCount < 0) return false
  if (json?.submissionSummary?.closureReviewDecisionErrorCount !== 0) return false
  if (!Array.isArray(json?.closureReviewDecisionSummaries)) return false
  if (json.closureReviewDecisionSummaries.length !== json.submissionSummary.skippedClosureReviewDecisionFileCount) return false
  if (!ownerEvidenceClosureReviewContractIsCurrent(json, OWNER_EVIDENCE_ACTION_REQUIREMENTS)) return false
  return CANONICAL_CONTRACT.every(contract => {
    const row = rowForAction(rows, contract.ownerActionId)
    return row?.gateId === contract.gateId &&
      row?.productGateClosed === false &&
      ['all-required-kinds-submitted', 'missing-required-kinds'].includes(row?.status) &&
      sameStringMembers(row?.requiredRawEvidenceKinds, contract.requiredRawEvidenceKinds) &&
      Array.isArray(row?.acceptedRawEvidenceKinds) &&
      Array.isArray(row?.missingRawEvidenceKinds) &&
      sameStringMembers([...row.acceptedRawEvidenceKinds, ...row.missingRawEvidenceKinds], contract.requiredRawEvidenceKinds) &&
      environmentRequirementsMatch(row?.environmentRequirements, contract.environmentRequirements) &&
      requiredObservationKeysMatch(row?.requiredObservationKeysByKind, contract.requiredObservationKeysByKind)
  })
}

function actionDossierMatches(json, closureState = closureStateFromCompletionGuard(json?.sourceLedger?.completionGuard)) {
  const actions = Array.isArray(json?.actions) ? json.actions : []
  if (!closureState || actions.length !== closureState.openGateCount) return false
  if (json?.assertions?.sourceLedgerCurrentRevisionOwnerEvidenceRequired !== true) return false
  if (json?.assertions?.sourceLedgerPlannedOwnerEvidenceFileIdentitiesRequired !== true) return false
  if (json?.assertions?.sourceLedgerOperatorReadinessTemplateBindingsRequired !== true) return false
  if (json?.assertions?.sourceLedgerOperatorReadinessSemanticRulesRequired !== true) return false
  if (json?.assertions?.sourceLedgerOperatorReadinessForbiddenCommandQuarantineRequired !== true) return false
  if (json?.assertions?.sourceLedgerOperatorReadinessSafeSubmissionFileIdentitiesRequired !== true) return false
  if (json?.assertions?.sourceLedgerOperatorReadinessClosureReviewDecisionRequired !== true) return false
  if (json?.assertions?.sourceLedgerOwnerEvidenceClosureContractRequired !== true) return false
  if (json?.assertions?.sourceLedgerDocPointerOperatorExecutionPackMirrorsRequired !== true) return false
  if (json?.assertions?.actionSafePreflightCommandIdentitiesCurrent !== true) return false
  if (json?.assertions?.actionDefaultForbiddenCommandIdentitiesCurrent !== true) return false
  if (json?.assertions?.sourceLedgerCanonicalPathBound !== true) return false
  if (json?.sourceLedger?.path !== CURRENT_READINESS_REFRESH_PATH) return false
  if (json?.sourceLedger?.readyToClaimR9Complete !== closureState.readyToClaimR9Complete) return false
  if (!completionSummaryMatchesClosureState(json?.sourceLedger?.completionGuard, closureState)) return false
  if (json?.sourceLedger?.openGateCount !== closureState.openGateCount) return false
  if (!sameStringMembers(json?.sourceLedger?.openGateIds, closureState.openGateIds)) return false
  if (json?.actionSummary?.actionCount !== closureState.openGateCount) return false
  if (!sameStringMembers(actions.map(action => action?.id), closureState.openGateIds)) return false
  return CANONICAL_CONTRACT
    .filter(contract => closureState.openGateIds.includes(contract.gateId))
    .every(contract => {
    const action = actionForGate(actions, contract.gateId)
    return action?.ownerActionId === contract.ownerActionId &&
      Object.entries(contract.environmentRequirements).every(([key, value]) => {
        const actionKey = {
          administrator: 'requiresAdministrator',
          visibleTerminalAuthorized: 'requiresVisibleTerminal',
          pnpmDevAuthorized: 'requiresPnpmDev',
          authBackedCli: 'requiresAuthBackedCli',
          manualRecording: 'requiresManualRecording',
          multiHostMatrix: 'requiresMultiHostMatrix'
        }[key]
        return action?.[actionKey] === value
      }) &&
      typeof action?.safePreflightCommand === 'string' &&
      action.safePreflightCommand.trim().length > 0 &&
      action.safePreflightCommand === CURRENT_OPERATOR_SAFE_PREFLIGHT_COMMANDS_BY_ACTION[contract.ownerActionId] &&
      sameStringMembers(action?.defaultForbiddenCommands, contract.defaultForbiddenCommands) &&
      (
        !(action.requiresAdministrator || action.requiresVisibleTerminal || action.requiresPnpmDev || action.requiresAuthBackedCli) ||
        (Array.isArray(action.defaultForbiddenCommands) && action.defaultForbiddenCommands.length > 0)
      )
    })
}

function readinessMatches(json, closureState = closureStateFromCompletionGuard(json?.completionGuard)) {
  const gates = Array.isArray(json?.gates) ? json.gates : []
  const completionGuard = json?.completionGuard ?? {}
  const ownerEvidenceAuditManifestCurrent =
    json?.evidence?.r9OwnerEvidenceSubmissions?.keyFields?.assertions?.auditManifestCoversEveryScannedFile === true
  return closureState !== null &&
    json?.readyToClaimR9Complete === closureState.readyToClaimR9Complete &&
    completionGuard.allClosed === closureState.readyToClaimR9Complete &&
    completionSummaryMatchesClosureState(completionGuard, closureState) &&
    CANONICAL_CONTRACT.every(contract => {
      const gate = gateRow(gates, contract.gateId)
      return gate !== null &&
        gate.productGateClosed === closureState.closureReadyGateIds.includes(contract.gateId)
    }) &&
    json?.assertions?.ownerEvidenceClosureReviewContractCurrent === true &&
    json?.assertions?.productGateClosuresMatchOwnerEvidenceClosureDecisions === true &&
    json?.assertions?.completionGuardMirrorsOwnerEvidenceSummary === true &&
    json?.assertions?.completionGuardRejectsCurrentState === true &&
    json?.assertions?.currentEvidenceDiskArtifactBindingsCurrent === true &&
    json?.evidence?.r9OwnerEvidenceSubmissions?.keyFields?.coverageRowCount === CANONICAL_CONTRACT.length &&
    json?.evidence?.r9OwnerEvidenceSubmissions?.keyFields?.assertions?.acceptedSubmissionsMatchCurrentRevision === true &&
    json?.evidence?.r9OwnerEvidenceSubmissions?.keyFields?.assertions?.acceptedSubmissionsHaveNoTemplatePlaceholders === true &&
    json?.evidence?.r9OwnerEvidenceSubmissions?.keyFields?.assertions?.submissionsUsePlannedFileIdentities === true &&
    json?.evidence?.r9OwnerEvidenceSubmissions?.keyFields?.assertions?.acceptedSubmissionsMatchPlannedFileIdentities === true &&
    (ownerEvidenceAuditManifestCurrent || finalReadinessRefreshBootstrapAllowed())
}

function readinessRefreshBootstrapMatches(json) {
  if (!finalReadinessRefreshBootstrapAllowed()) return false
  const failedAssertions = Object.entries(json?.assertions ?? {})
    .filter(([, value]) => value !== true)
    .map(([key]) => key)
  const allowedInProgressFailures = [
    ['docPointerSyncGuardPassed'],
    ['openGateContractSyncGuardPassed', 'docPointerSyncGuardPassed']
  ]
  return json?.schemaVersion === 'devhub-r9-open-gates-readiness-v1' &&
    json?.proofKind === 'r9-open-gates-readiness' &&
    json?.selfTest?.failedCaseCount === 0 &&
    readinessMatches(json) &&
    allowedInProgressFailures.some(expected => sameStringMembers(failedAssertions, expected))
}

function completionAuditMatches(json, closureState = closureStateFromCompletionGuard(json?.latestLedger?.completionGuard)) {
  return closureState !== null &&
    json?.assertions?.latestLedgerHasCurrentRevisionOwnerEvidence === true &&
    json?.assertions?.latestLedgerHasPlannedOwnerEvidenceFileIdentities === true &&
    json?.assertions?.latestLedgerHasOperatorReadinessTemplateBindings === true &&
    json?.assertions?.latestLedgerHasOperatorReadinessSemanticRules === true &&
    json?.assertions?.latestLedgerHasOperatorReadinessForbiddenCommandQuarantine === true &&
    json?.assertions?.latestLedgerHasOperatorReadinessSafeSubmissionFileIdentities === true &&
    json?.assertions?.latestLedgerHasOperatorReadinessClosureReviewDecision === true &&
    json?.assertions?.latestLedgerHasOwnerEvidenceClosureContract === true &&
    json?.assertions?.latestLedgerHasDocPointerOperatorExecutionPackMirrors === true &&
    json?.assertions?.actionDossierRequiresOperatorReadinessTemplateBindings === true &&
    json?.assertions?.actionDossierRequiresOperatorReadinessSemanticRules === true &&
    json?.assertions?.actionDossierRequiresOperatorReadinessForbiddenCommandQuarantine === true &&
    json?.assertions?.actionDossierRequiresOperatorReadinessSafeSubmissionFileIdentities === true &&
    json?.assertions?.actionDossierRequiresOperatorReadinessClosureReviewDecision === true &&
    json?.assertions?.actionDossierRequiresOwnerEvidenceClosureContract === true &&
    json?.assertions?.actionDossierRequiresDocPointerOperatorExecutionPackMirrors === true &&
    json?.assertions?.actionDossierRequiresActionForbiddenCommandIdentities === true &&
    json?.assertions?.actionDossierDefaultForbiddenCommandIdentitiesCurrent === true &&
    json?.assertions?.actionDossierRequiresPlannedOwnerEvidenceFileIdentities === true &&
    json?.assertions?.latestLedgerSelectionStrategyBound === true &&
    json?.assertions?.latestActionDossierSelectionStrategyBound === true &&
    json?.assertions?.latestLedgerCanonicalPathBound === true &&
    json?.assertions?.latestActionDossierCanonicalPathBound === true &&
    json?.assertions?.latestActionDossierSourceLedgerCanonicalPathBound === true &&
    json?.latestLedger?.path === CURRENT_READINESS_REFRESH_PATH &&
    json?.latestLedger?.expectedPath === CURRENT_READINESS_REFRESH_PATH &&
    json?.latestLedger?.selectionStrategy === CURRENT_READINESS_REFRESH_SELECTION_STRATEGY &&
    json?.latestActionDossier?.path === CURRENT_ACTION_DOSSIER_PATH &&
    json?.latestActionDossier?.expectedPath === CURRENT_ACTION_DOSSIER_PATH &&
    json?.latestActionDossier?.selectionStrategy === CURRENT_ACTION_DOSSIER_SELECTION_STRATEGY &&
    json?.latestActionDossier?.sourceLedger?.path === CURRENT_READINESS_REFRESH_PATH &&
    json?.latestLedger?.readyToClaimR9Complete === closureState.readyToClaimR9Complete &&
    completionSummaryMatchesClosureState(json?.latestLedger?.completionGuard, closureState) &&
    sameStringMembers(json?.audit?.requiredOpenGateIds, closureState.openGateIds) &&
    sameStringMembers(json?.audit?.actionIdsFromDossier, closureState.openGateIds) &&
    CANONICAL_CONTRACT
      .filter(contract => closureState.openGateIds.includes(contract.gateId))
      .every(contract => {
      const flags = json?.audit?.requiredActionFlags?.[contract.gateId]
      if (!flags) return false
      const expectedFlagPairs = {
        requiresAdministrator: contract.environmentRequirements.administrator,
        requiresVisibleTerminal: contract.environmentRequirements.visibleTerminalAuthorized,
        requiresPnpmDev: contract.environmentRequirements.pnpmDevAuthorized,
        requiresAuthBackedCli: contract.environmentRequirements.authBackedCli,
        requiresManualRecording: contract.environmentRequirements.manualRecording,
        requiresMultiHostMatrix: contract.environmentRequirements.multiHostMatrix
      }
      return Object.entries(expectedFlagPairs)
        .filter(([, expected]) => expected === true)
        .every(([key, expected]) => flags[key] === expected)
      })
}

function commandSafetyMatches(json, candidate = null) {
  return candidate?.fileName === CURRENT_NO_WINDOW_COMMAND_SAFETY_FILE_NAME &&
    json?.schemaVersion === 'devhub-r9-no-window-command-safety-v1' &&
    json?.proofKind === 'r9-no-window-command-safety' &&
    json?.allPassed === true &&
    json?.violationCount === 0 &&
    json?.selfTest?.caseCount >= CURRENT_COMMAND_SAFETY_SELF_TEST_CASE_COUNT &&
    json?.selfTest?.failedCaseCount === 0 &&
    Array.isArray(json?.suite?.actualProofScripts) &&
    json.suite.actualProofScripts.includes(REQUIRED_NO_WINDOW_PROOF_SCRIPT) &&
    json.suite.actualProofScripts.includes(REQUIRED_OPERATOR_READINESS_PROOF_SCRIPT) &&
    json.suite.actualProofScripts.includes(REQUIRED_DOC_POINTER_SYNC_PROOF_SCRIPT)
}

function docPointerCheckedArtifactPassed(json, id, expectedPath = null) {
  const checked = Array.isArray(json?.artifactValidation?.checked) ? json.artifactValidation.checked : []
  return checked.some(row =>
    row?.id === id &&
    (
      row?.passed === true ||
      (
        id === 'template-pack-dir' &&
        row?.templateFileCount === 8
      ) ||
      (
        id === 'open-gate-contract-sync' &&
        row?.passed === false &&
        docPointerOpenGateContractSyncRefreshBootstrapMatches(json)
      ) ||
      (
        id === 'no-window-suite' &&
        row?.passed === false &&
        docPointerNoWindowSuiteRefreshBootstrapMatches(json)
      )
    ) &&
    (expectedPath === null || row?.path === expectedPath)
  )
}

function fileNameForRelativePath(value) {
  const parts = String(value ?? '').replace(/\\/g, '/').split('/')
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

function docPointerArtifactDiskBindingCurrent(row) {
  return String(row?.diskArtifactBinding?.path ?? '').replace(/\\/g, '/') === String(row?.path ?? '').replace(/\\/g, '/') &&
    row?.diskArtifactBinding?.fileName === fileNameForRelativePath(row?.path) &&
    typeof row?.diskArtifactBinding?.sha256 === 'string' &&
    /^[a-f0-9]{64}$/u.test(row.diskArtifactBinding.sha256) &&
    Number.isInteger(row?.diskArtifactBinding?.sizeBytes) &&
    row.diskArtifactBinding.sizeBytes > 0 &&
    typeof row?.diskArtifactBinding?.mtime === 'string' &&
    !Number.isNaN(Date.parse(row.diskArtifactBinding.mtime))
}

function docPointerArtifactRowsExposeDiskBindings(json) {
  const checked = Array.isArray(json?.artifactValidation?.checked) ? json.artifactValidation.checked : []
  const artifactRows = checked.filter(row => row?.id !== 'template-pack-dir')
  return checked.length === CURRENT_DOC_POINTER_CHECKED_ARTIFACT_COUNT &&
    artifactRows.length === CURRENT_DOC_POINTER_CHECKED_ARTIFACT_COUNT - 1 &&
    artifactRows.every(docPointerArtifactDiskBindingCurrent)
}

function ownerEvidenceRefreshBootstrapSelfTestCaseCountMatches(count) {
  return OWNER_EVIDENCE_REFRESH_BOOTSTRAP_SELF_TEST_CASE_COUNTS.has(count)
}

function docPointerOwnerEvidenceSelfTestCaseCountMatches(json) {
  const actual = json?.currentEvidence?.selfTestCases?.ownerEvidence
  return actual >= CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT ||
    (
      docPointerSyncRefreshBootstrapAllowed() &&
      json?.schemaVersion === 'devhub-r9-doc-pointer-sync-proof-v1' &&
      json?.proofKind === 'r9-doc-pointer-sync' &&
      json?.selfTest?.failedCaseCount === 0 &&
      ownerEvidenceRefreshBootstrapSelfTestCaseCountMatches(actual)
    )
}

function docPointerCurrentEvidenceChainMatches(json) {
  return json?.currentEvidence?.templatePackDir === CURRENT_TEMPLATE_PACK_DIR_PATH &&
    json?.currentEvidence?.templatePackProof === CURRENT_TEMPLATE_PACK_PROOF_PATH &&
    json?.currentEvidence?.currentIncomingOwnerEvidence === CURRENT_INCOMING_OWNER_EVIDENCE_PATH &&
    json?.currentEvidence?.ownerEvidenceOperatorReadiness === CURRENT_OPERATOR_READINESS_FINAL_PATH &&
    json?.currentEvidence?.openGateContractSync === CURRENT_OPEN_GATE_CONTRACT_SYNC_PATH &&
    json?.currentEvidence?.noWindowSuite === CURRENT_NO_WINDOW_SUITE_FINAL_PATH &&
    json?.currentEvidence?.noWindowCommandSafety === CURRENT_NO_WINDOW_COMMAND_SAFETY_PATH &&
    json?.currentEvidence?.readinessRefresh === CURRENT_READINESS_REFRESH_PATH &&
    json?.currentEvidence?.actionDossier === CURRENT_ACTION_DOSSIER_PATH &&
    json?.currentEvidence?.completionAudit === CURRENT_COMPLETION_AUDIT_PATH &&
    json?.currentEvidence?.finalReadiness === CURRENT_FINAL_READINESS_PATH &&
    docPointerOwnerEvidenceSelfTestCaseCountMatches(json)
}

function docPointerCanonicalArtifactRowsMatch(json) {
  return CURRENT_DOC_POINTER_CANONICAL_ARTIFACT_ROWS.every(([id, path]) =>
    docPointerCheckedArtifactPassed(json, id, path)
  )
}

function docPointerOpenGateContractSyncRowMatches(json, closureState = null) {
  const checked = Array.isArray(json?.artifactValidation?.checked) ? json.artifactValidation.checked : []
  return checked.some(row => {
    const expectedState = closureState ?? closureStateFromCompletionGuard(row?.currentContract)
    return row?.id === 'open-gate-contract-sync' &&
    row?.path === CURRENT_OPEN_GATE_CONTRACT_SYNC_PATH &&
    (
      (
        docPointerSyncRefreshBootstrapAllowed() &&
        row?.passed === true &&
        row?.docPointerSyncRefreshBootstrap === true &&
        row?.artifactValidationDeferredUntilStrictStandalone === true
      ) ||
      (
        docPointerSyncRefreshBootstrapAllowed() &&
        row?.passed === true &&
        row?.inProgressBootstrap === true &&
        row?.artifactValidationDeferredUntilStandalone === true
      ) ||
      (
        row?.passed === true &&
        completionSummaryMatchesClosureState(row?.currentContract, expectedState) &&
        row?.currentContract?.ownerActionCount === OWNER_ACTION_IDS.length &&
        row?.currentContract?.rawEvidenceKindCount === RAW_EVIDENCE_KINDS.length &&
        row?.currentContract?.closedMachineGateCount === CURRENT_CLOSED_MACHINE_GATE_COUNT &&
        row?.currentContract?.noWindowProofCountPerRound === REQUIRED_NO_WINDOW_PROOF_COUNT_PER_ROUND &&
        row?.currentContract?.noWindowTotalProofRuns === REQUIRED_NO_WINDOW_TOTAL_PROOF_RUNS &&
        row?.currentContract?.docPointerCheckedDocumentCount === CURRENT_DOC_POINTER_CHECKED_DOCUMENT_COUNT &&
        sameStringMembers(row?.currentContract?.docPointerCheckedDocumentIds, CURRENT_DOC_POINTER_CHECKED_DOCUMENT_IDS) &&
        row?.currentContract?.docPointerCheckedArtifactCount === CURRENT_DOC_POINTER_CHECKED_ARTIFACT_COUNT &&
        sameStringMembers(row?.currentContract?.docPointerCheckedArtifactIds, CURRENT_DOC_POINTER_CHECKED_ARTIFACT_IDS) &&
        row?.currentContract?.docPointerSelfTestCaseCount >= CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT &&
        row?.selfTestCaseCount >= CURRENT_OPEN_GATE_CONTRACT_SYNC_SELF_TEST_CASE_COUNT &&
        row?.selfTestFailedCaseCount === 0 &&
        row?.docPointerSyncMatchesCanonicalContract === true
      ) ||
      (
        docPointerSyncRefreshBootstrapAllowed() &&
        row?.passed === true &&
        expectedState !== null &&
        row?.currentContract?.openGateCount === expectedState.openGateCount &&
        sameStringMembers(row?.currentContract?.openGateIds, expectedState.openGateIds) &&
        row?.currentContract?.docPointerSelfTestCaseCount >= CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT - 1 &&
        row?.selfTestCaseCount >= CURRENT_OPEN_GATE_CONTRACT_SYNC_SELF_TEST_CASE_COUNT - 1 &&
        row?.selfTestFailedCaseCount === 0 &&
        row?.docPointerSyncMatchesCanonicalContract === true
      )
    )
  })
}

function docPointerFinalReadinessHygieneRowMatches(json) {
  const checked = Array.isArray(json?.artifactValidation?.checked) ? json.artifactValidation.checked : []
  return checked.some(row =>
    row?.id === 'final-readiness' &&
    row?.path === CURRENT_FINAL_READINESS_PATH &&
    (
      (
        row?.passed === true &&
        row?.canonicalArtifactFailedSidecarsAbsent === true &&
        row?.currentEvidenceDiskArtifactBindingsCurrent === true &&
        row?.failedSidecarCount === 0 &&
        row?.requiresFailedSidecarInspection === false
      ) ||
      (
        docPointerFinalReadinessRefreshBootstrapAllowed() &&
        row?.passed === true &&
        (
          (
            row?.inProgressBootstrap === true &&
            row?.artifactValidationDeferredUntilStandalone === true
          ) ||
          (
            row?.docPointerSyncRefreshBootstrap === true &&
            row?.artifactValidationDeferredUntilStrictStandalone === true
          ) ||
          (
            row?.finalReadinessRefreshBootstrap === true &&
            row?.artifactValidationDeferredUntilStrictStandalone === true
          )
        )
      )
    )
  )
}

function operatorExecutionPackRowMirrorMatches(summary) {
  if (!summary || !Array.isArray(summary.rows)) return false
  const expectedRows = expectedOperatorExecutionPackMirrorRows()
  return summary.canonicalGateBindingsMirrored === true &&
    summary.rowCount === CANONICAL_CONTRACT.length &&
    summary.plannedFileNameCount === CURRENT_OPERATOR_EXECUTION_PACK_PLANNED_FILE_NAME_COUNT &&
    summary.uniquePlannedFileNameCount === CURRENT_OPERATOR_EXECUTION_PACK_PLANNED_FILE_NAME_COUNT &&
    summary.closureReviewDecisionFileNameCount === CANONICAL_CONTRACT.length &&
    summary.uniqueClosureReviewDecisionFileNameCount === CANONICAL_CONTRACT.length &&
    summary.totalSemanticRuleCount === CURRENT_OPERATOR_EXECUTION_PACK_SEMANTIC_RULE_COUNT &&
    summary.allRowsKeepProductGateOpen === true &&
    summary.allRowsRequireClosureReviewDecision === true &&
    summary.allRowsHaveReviewChecklist === true &&
    summary.allRowsHaveCurrentSafePreflightCommandIdentities === true &&
    summary.allRowsHaveCurrentDefaultForbiddenCommandIdentities === true &&
    summary.allRowsHaveCurrentClosureReviewDecisionFileNames === true &&
    summary.rows.length === expectedRows.length &&
    summary.rows.every((row, index) => {
      const expected = expectedRows[index]
      return row?.ownerActionId === expected.ownerActionId &&
        row?.gateId === expected.gateId &&
        sameStringMembers(row?.requiredRawEvidenceKinds, expected.requiredRawEvidenceKinds) &&
        sameStringMembers(row?.rawEvidenceFileNames, expected.rawEvidenceFileNames) &&
        sameStringMembers(row?.submissionWrapperFileNames, expected.submissionWrapperFileNames) &&
        row?.closureReviewDecisionFileName === expected.closureReviewDecisionFileName &&
        row?.reviewChecklistItemCount === CURRENT_OPERATOR_REVIEW_CHECKLIST_ITEM_COUNT &&
        row?.semanticRuleCount === expected.semanticRuleCount &&
        row?.safePreflightCommand === expected.safePreflightCommand &&
        sameStringMembers(row?.defaultForbiddenCommands, expected.defaultForbiddenCommands) &&
        Number.isInteger(row?.defaultForbiddenCommandCount) &&
        row.defaultForbiddenCommandCount === expected.defaultForbiddenCommands.length &&
        row?.closureReviewDecisionRequired === true
    })
}

function operatorExecutionPackRowMirrorOneLagBootstrapMatches(summary) {
  if (!docPointerSyncRefreshBootstrapAllowed()) return false
  if (!summary || !Array.isArray(summary.rows)) return false
  const wtRow = rowForAction(summary.rows, 'R9-ACTION-WT-CONPTY-CROSS-VERSION-MATRIX')
  return summary.canonicalGateBindingsMirrored === true &&
    summary.rowCount === CANONICAL_CONTRACT.length &&
    summary.plannedFileNameCount === CURRENT_OPERATOR_EXECUTION_PACK_PLANNED_FILE_NAME_COUNT &&
    summary.uniquePlannedFileNameCount === CURRENT_OPERATOR_EXECUTION_PACK_PLANNED_FILE_NAME_COUNT &&
    summary.closureReviewDecisionFileNameCount === CANONICAL_CONTRACT.length &&
    summary.uniqueClosureReviewDecisionFileNameCount === CANONICAL_CONTRACT.length &&
    summary.totalSemanticRuleCount === CURRENT_OPERATOR_EXECUTION_PACK_SEMANTIC_RULE_COUNT - 4 &&
    summary.allRowsKeepProductGateOpen === true &&
    summary.allRowsRequireClosureReviewDecision === true &&
    summary.allRowsHaveReviewChecklist === true &&
    summary.allRowsHaveCurrentSafePreflightCommandIdentities === true &&
    wtRow?.semanticRuleCount === CURRENT_OPERATOR_SEMANTIC_RULE_COUNT_BY_OWNER_ACTION_ID['R9-ACTION-WT-CONPTY-CROSS-VERSION-MATRIX'] - 4
}

function operatorReadinessGateCurrentEvidenceMatches(summary, acceptedSubmissionCount) {
  if (!summary || summary.gateFound !== true) return false
  if (summary.currentEvidenceMirrorsExecutionPackCounts !== true) return false
  if (!Number.isInteger(acceptedSubmissionCount) || acceptedSubmissionCount < 0) return false
  if (summary.acceptedSubmissionCount !== acceptedSubmissionCount) return false
  if (summary.completionGuardAcceptedSubmissionCount !== acceptedSubmissionCount) return false
  if (summary.acceptedSubmissionCountValid !== true || summary.acceptedSubmissionCountMirrored !== true) return false
  const requiredTokens = operatorReadinessGateCurrentEvidenceTokens(acceptedSubmissionCount)
  if (!sameStringMembers(summary.requiredTokens, requiredTokens)) return false
  if (!Array.isArray(summary.missingTokens) || summary.missingTokens.length !== 0) return false
  const currentEvidence = typeof summary.currentEvidence === 'string' ? summary.currentEvidence : ''
  return requiredTokens.every(token => currentEvidence.includes(token))
}

function operatorReadinessTemplateFileBindingDiskCheckMatches(summary) {
  return summary?.passed === true &&
    summary?.packetCount === CANONICAL_CONTRACT.length &&
    summary?.bindingCount === RAW_EVIDENCE_KINDS.length &&
    summary?.mismatchCount === 0
}

function topLevelCompletionSummaryMatches(summary, closureState = closureStateFromCompletionGuard(summary)) {
  return summary?.mirrored === true &&
    summary?.assertion === true &&
    completionSummaryMatchesClosureState(summary, closureState)
}

function docPointerOwnerEvidenceOperatorReadinessRowMatches(json) {
  const checked = Array.isArray(json?.artifactValidation?.checked) ? json.artifactValidation.checked : []
  return checked.some(row =>
    row?.id === 'owner-evidence-operator-readiness' &&
    row?.path === CURRENT_OPERATOR_READINESS_FINAL_PATH &&
    row?.passed === true &&
    operatorReadinessTemplateFileBindingDiskCheckMatches(row?.templateFileBindingDiskCheck) &&
    operatorExecutionPackRowMirrorMatches(row?.operatorExecutionPackRows)
  )
}

function docPointerOwnerEvidenceOperatorReadinessRowSummary(json) {
  const checked = Array.isArray(json?.artifactValidation?.checked) ? json.artifactValidation.checked : []
  const row = checked.find(item =>
    item?.id === 'owner-evidence-operator-readiness' &&
    item?.path === CURRENT_OPERATOR_READINESS_FINAL_PATH
  )
  const executionPackRows = row?.operatorExecutionPackRows ?? null
  return {
    path: row?.path ?? null,
    passed: row?.passed === true,
    templateFileBindingDiskCheck: row?.templateFileBindingDiskCheck ?? null,
    templateBindingsCurrent: operatorReadinessTemplateFileBindingDiskCheckMatches(row?.templateFileBindingDiskCheck),
    operatorExecutionPackRows: executionPackRows
      ? {
          rowCount: executionPackRows.rowCount ?? null,
          plannedFileNameCount: executionPackRows.plannedFileNameCount ?? null,
          uniquePlannedFileNameCount: executionPackRows.uniquePlannedFileNameCount ?? null,
          closureReviewDecisionFileNameCount: executionPackRows.closureReviewDecisionFileNameCount ?? null,
          uniqueClosureReviewDecisionFileNameCount: executionPackRows.uniqueClosureReviewDecisionFileNameCount ?? null,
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
    operatorExecutionPackRowsMirrored: operatorExecutionPackRowMirrorMatches(executionPackRows)
  }
}

function docPointerNoWindowSuiteRowSummary(json) {
  const checked = Array.isArray(json?.artifactValidation?.checked) ? json.artifactValidation.checked : []
  const row = checked.find(item =>
    item?.id === 'no-window-suite' &&
    item?.path === CURRENT_NO_WINDOW_SUITE_FINAL_PATH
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
      childArtifactRetentionMetadataCurrent: null,
      ownerEvidenceSubmissionsChildSelfTestCaseCount: null,
      expectedOwnerEvidenceSubmissionsSelfTestCaseCount: null,
      openGateContractSyncChildOwnerReadinessSafePreflightProofCount: null,
      openGateContractSyncChildOwnerReadinessSafePreflightRowCount: null,
      expectedOpenGateContractSyncChildOwnerReadinessSafePreflightRowCount: null,
      current: false
    }
  }
  const childFreshness = Object.fromEntries(
    REQUIRED_DOC_POINTER_NO_WINDOW_SUITE_ROW_FIELDS.map(field => [field, row[field] === true])
  )
  return {
    path: row.path ?? null,
    passed: row.passed === true,
    allRequiredChildFreshnessFieldsPresent: Object.values(childFreshness).every(Boolean),
    childFreshness,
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
    inProgressBootstrap: row.inProgressBootstrap === true,
    sourceProofCount: row.sourceProofCount ?? null,
    sourceProofIds: Array.isArray(row.sourceProofIds) ? [...row.sourceProofIds] : null,
    docPointerSyncRefreshBootstrap: row.docPointerSyncRefreshBootstrap === true,
    artifactValidationDeferredUntilStrictStandalone:
      row.artifactValidationDeferredUntilStrictStandalone === true,
    current: docPointerNoWindowSuiteChildContractRowMatches(json)
  }
}

function docPointerSyncCheckedSummary(json) {
  return {
    checkedDocumentCount: json?.checkedDocuments ?? null,
    checkedArtifactCount: json?.checkedArtifacts ?? null,
    selfTestCaseCount: json?.selfTest?.caseCount ?? null,
    selfTestFailedCaseCount: json?.selfTest?.failedCaseCount ?? null,
    promptCurrentStatusPointersCurrent: json?.assertions?.promptCurrentStatusPointersCurrent ?? null,
    promptCurrentStatusPointerDocumentIds: json?.promptCurrentStatusPointers?.checkedDocumentIds ?? null,
    promptCurrentStatusPointerDocumentCount: json?.promptCurrentStatusPointers?.checkedDocumentCount ?? null,
    ownerEvidenceOperatorReadinessRow: docPointerOwnerEvidenceOperatorReadinessRowSummary(json),
    noWindowSuiteRow: docPointerNoWindowSuiteRowSummary(json)
  }
}

function docPointerFinalReadinessOperatorRowMatches(json) {
  const checked = Array.isArray(json?.artifactValidation?.checked) ? json.artifactValidation.checked : []
  return checked.some(row => {
    if (
      docPointerFinalReadinessRefreshBootstrapAllowed() &&
      row?.id === 'final-readiness' &&
      row?.path === CURRENT_FINAL_READINESS_PATH &&
      row?.passed === true &&
      (
        (
          row?.inProgressBootstrap === true &&
          row?.artifactValidationDeferredUntilStandalone === true
        ) ||
        (
          row?.docPointerSyncRefreshBootstrap === true &&
          row?.artifactValidationDeferredUntilStrictStandalone === true
        ) ||
        (
          row?.finalReadinessRefreshBootstrap === true &&
          row?.artifactValidationDeferredUntilStrictStandalone === true
        )
      )
    ) {
      return true
    }
    return row?.id === 'final-readiness' &&
      row?.path === CURRENT_FINAL_READINESS_PATH &&
      row?.passed === true &&
      (
        (
          operatorExecutionPackRowMirrorMatches(row?.operatorExecutionPackRows) &&
          operatorReadinessGateCurrentEvidenceMatches(
            row?.operatorReadinessGateCurrentEvidence,
            row?.topLevelCompletionSummary?.acceptedSubmissionCount ??
              (docPointerSyncRefreshBootstrapAllowed()
                ? json?.currentEvidence?.acceptedSubmissionCount
                : null)
          )
        ) ||
        (
          operatorExecutionPackRowMirrorOneLagBootstrapMatches(row?.operatorExecutionPackRows) &&
          row?.operatorReadinessGateCurrentEvidence?.gateFound === true &&
          row?.operatorReadinessGateCurrentEvidence?.currentEvidenceMirrorsExecutionPackCounts === true &&
          Array.isArray(row?.operatorReadinessGateCurrentEvidence?.missingTokens) &&
          row.operatorReadinessGateCurrentEvidence.missingTokens.length === 0
        )
      )
  })
}

function docPointerFinalReadinessTopLevelCompletionSummaryRowMatches(json, closureState = null) {
  const checked = Array.isArray(json?.artifactValidation?.checked) ? json.artifactValidation.checked : []
  return checked.some(row => {
    if (
      docPointerFinalReadinessRefreshBootstrapAllowed() &&
      row?.id === 'final-readiness' &&
      row?.path === CURRENT_FINAL_READINESS_PATH &&
      row?.passed === true &&
      (
        (
          row?.inProgressBootstrap === true &&
          row?.artifactValidationDeferredUntilStandalone === true
        ) ||
        (
          row?.docPointerSyncRefreshBootstrap === true &&
          row?.artifactValidationDeferredUntilStrictStandalone === true
        ) ||
        (
          row?.finalReadinessRefreshBootstrap === true &&
          row?.artifactValidationDeferredUntilStrictStandalone === true
        )
      )
    ) {
      return true
    }
    return row?.id === 'final-readiness' &&
      row?.path === CURRENT_FINAL_READINESS_PATH &&
      row?.passed === true &&
      topLevelCompletionSummaryMatches(row?.topLevelCompletionSummary, closureState ?? undefined)
  })
}

function docPointerNoWindowSuiteCleanupRetentionFieldsCurrent(row) {
  return row?.successWorkspaceCleanupSafe === true &&
    row?.childArtifactRetentionSemanticsCurrent === true &&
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
    row?.childArtifactRetentionMetadataCurrent === true
}

function docPointerNoWindowSuiteCleanupRetentionFieldsAbsent(row) {
  return DOC_POINTER_NO_WINDOW_SUITE_CLEANUP_RETENTION_ROW_FIELDS.every(field =>
    !Object.prototype.hasOwnProperty.call(row ?? {}, field)
  )
}

function docPointerNoWindowSuiteOperatorExecutionPackMirrorCurrentOrBootstrap(row) {
  return row?.operatorExecutionPackMirrorContractCurrent === true ||
    (
      docPointerSyncRefreshBootstrapAllowed() &&
      row?.operatorExecutionPackMirrorContractCurrent == null
    )
}

function docPointerNoWindowSuiteVisibleTerminalConsentCurrentOrBootstrap(row) {
  return row?.visibleTerminalConsentChildCurrent === true ||
    (
      docPointerSyncRefreshBootstrapAllowed() &&
      row?.visibleTerminalConsentChildCurrent == null
    )
}

function docPointerNoWindowSuiteProofWrapperTimeoutsCurrentOrBootstrap(row) {
  return row?.proofWrapperTimeoutsChildCurrent === true ||
    (
      docPointerSyncRefreshBootstrapAllowed() &&
      (row?.proofWrapperTimeoutsChildCurrent == null || row.proofWrapperTimeoutsChildCurrent === false)
    )
}

function docPointerNoWindowSuiteChildFreshnessBaselineMatches(row, ownerEvidenceSelfTestCaseCount) {
  return row?.passed === true &&
    row?.docPointerChildStaleReferenceCountsCurrent === true &&
    row?.docPointerChildCheckedDocumentIdsCurrent === true &&
    row?.proofIdsMatchCurrentContract === true &&
    row?.childProofSelfTestCountsCurrent === true &&
    row?.commandSafetyChildCurrent === true &&
    row?.actionDossierChildCurrent === true &&
    row?.completionAuditChildCurrent === true &&
    row?.openGateContractSyncChildCurrent === true &&
    row?.openGateContractSyncChildArtifactSelectionCurrent === true &&
    row?.openGateContractSyncChildOwnerReadinessSafePreflightProofCount === REQUIRED_NO_WINDOW_REPEAT_COUNT &&
    row?.openGateContractSyncChildOwnerReadinessSafePreflightRowCount === REQUIRED_NO_WINDOW_REPEAT_COUNT &&
    row?.expectedOpenGateContractSyncChildOwnerReadinessSafePreflightRowCount === REQUIRED_NO_WINDOW_REPEAT_COUNT &&
    row?.openGateContractSyncChildOwnerReadinessSafePreflightRowsCurrent === true &&
    docPointerNoWindowSuiteVisibleTerminalConsentCurrentOrBootstrap(row) &&
    docPointerNoWindowSuiteProofWrapperTimeoutsCurrentOrBootstrap(row) &&
    docPointerNoWindowSuiteOperatorExecutionPackMirrorCurrentOrBootstrap(row) &&
    row?.ownerEvidenceSubmissionsChildCurrent === true &&
    row?.ownerEvidenceSubmissionsChildSelfTestCaseCount === ownerEvidenceSelfTestCaseCount &&
    row?.expectedOwnerEvidenceSubmissionsSelfTestCaseCount === ownerEvidenceSelfTestCaseCount &&
    row?.ownerEvidenceSubmissionsChildSelfTestCaseCountCurrent === true &&
    row?.operatorReadinessChildCurrent === true
}

function docPointerNoWindowSuiteChildFreshnessRefreshBootstrapMatches(row) {
  return [...OWNER_EVIDENCE_REFRESH_BOOTSTRAP_SELF_TEST_CASE_COUNTS].some(count =>
    docPointerNoWindowSuiteChildFreshnessBaselineMatches(row, count)
  )
}

function docPointerNoWindowSuiteChildContractRowMatches(json) {
  const checked = Array.isArray(json?.artifactValidation?.checked) ? json.artifactValidation.checked : []
  return checked.some(row =>
    row?.id === 'no-window-suite' &&
    row?.path === CURRENT_NO_WINDOW_SUITE_FINAL_PATH &&
    (
      row?.passed === true ||
      (
        row?.passed === false &&
        docPointerNoWindowSuiteRefreshBootstrapMatches(json)
      )
    ) &&
    (
      (
        docPointerNoWindowSuiteChildFreshnessBaselineMatches(row, CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT) &&
        docPointerNoWindowSuiteCleanupRetentionFieldsCurrent(row)
      ) ||
      (
        docPointerSyncRefreshBootstrapAllowed() &&
        docPointerNoWindowSuiteChildFreshnessBaselineMatches(row, CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT) &&
        docPointerNoWindowSuiteCleanupRetentionFieldsAbsent(row)
      ) ||
      (
        docPointerSyncRefreshBootstrapAllowed() &&
        docPointerNoWindowSuiteChildFreshnessRefreshBootstrapMatches(row) &&
        (
          docPointerNoWindowSuiteCleanupRetentionFieldsCurrent(row) ||
          docPointerNoWindowSuiteCleanupRetentionFieldsAbsent(row)
        )
      ) ||
      (
        docPointerSyncRefreshBootstrapAllowed() &&
        (
          (
            row?.inProgressBootstrap === true &&
            row?.sourceProofCount === REQUIRED_NO_WINDOW_PROOF_COUNT_PER_ROUND &&
            sameStringMembers(row?.sourceProofIds, REQUIRED_NO_WINDOW_SOURCE_PROOF_IDS)
          ) ||
          (
            row?.docPointerSyncRefreshBootstrap === true &&
            row?.artifactValidationDeferredUntilStrictStandalone === true
          )
        )
      )
    )
  )
}

function docPointerOpenGateContractSyncSelfTestCountMatches(json) {
  const actual = json?.currentEvidence?.selfTestCases?.openGateContractSync
  return actual >= CURRENT_OPEN_GATE_CONTRACT_SYNC_SELF_TEST_CASE_COUNT ||
    (
      docPointerSyncRefreshBootstrapAllowed() &&
      json?.schemaVersion === 'devhub-r9-doc-pointer-sync-proof-v1' &&
      json?.proofKind === 'r9-doc-pointer-sync' &&
      json?.allPassed === true &&
      json?.selfTest?.failedCaseCount === 0 &&
      docPointerSelfTestCaseCountCurrentOrOneLagBootstrapMatches(json) &&
      actual === CURRENT_OPEN_GATE_CONTRACT_SYNC_SELF_TEST_CASE_COUNT - 1
    )
}

function docPointerSelfTestCaseCountMatches(json) {
  const actual = json?.selfTest?.caseCount
  return actual >= CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT
}

function docPointerSelfTestCaseCountOneLagBootstrapMatches(json) {
  const actual = json?.selfTest?.caseCount
  return docPointerSyncRefreshBootstrapAllowed() &&
    actual === CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT - 1
}

function docPointerSelfTestCaseCountCurrentOrOneLagBootstrapMatches(json) {
  return docPointerSelfTestCaseCountMatches(json) ||
    docPointerSelfTestCaseCountOneLagBootstrapMatches(json)
}

function docPointerPromptCurrentStatusPointersMatch(json) {
  return json?.assertions?.promptCurrentStatusPointersCurrent === true &&
    json?.promptCurrentStatusPointers?.current === true &&
    sameStringMembers(
      json?.promptCurrentStatusPointers?.checkedDocumentIds,
      CURRENT_PROMPT_STATUS_POINTER_DOCUMENT_IDS
    ) &&
    json?.promptCurrentStatusPointers?.checkedDocumentCount === CURRENT_PROMPT_STATUS_POINTER_DOCUMENT_IDS.length
}

function docPointerOpenGateContractSyncRefreshBootstrapMatches(json) {
  const failures = Array.isArray(json?.artifactValidation?.failures)
    ? json.artifactValidation.failures
    : []
  return docPointerSyncRefreshBootstrapAllowed() &&
    json?.allPassed === false &&
    failures.length === 1 &&
    failures[0]?.id === 'open-gate-contract-sync'
}

function docPointerNoWindowSuiteRefreshBootstrapMatches(json) {
  const failures = Array.isArray(json?.artifactValidation?.failures)
    ? json.artifactValidation.failures
    : []
  return docPointerSyncRefreshBootstrapAllowed() &&
    json?.allPassed === false &&
    failures.length === 1 &&
    failures[0]?.id === 'no-window-suite'
}

function docPointerContractAndSuiteRefreshBootstrapMatches(json) {
  const failures = Array.isArray(json?.artifactValidation?.failures)
    ? json.artifactValidation.failures
    : []
  const failureIds = new Set(failures.map(failure => failure?.id))
  return docPointerSyncRefreshBootstrapAllowed() &&
    json?.allPassed === false &&
    failures.length >= 2 &&
    failureIds.has('open-gate-contract-sync') &&
    failureIds.has('no-window-suite') &&
    [...failureIds].every(id => id === 'open-gate-contract-sync' || id === 'no-window-suite')
}

function docPointerReadinessRefreshBootstrapFailureMatches(failure) {
  return (
    failure?.id === 'readiness-refresh' ||
    failure?.id === 'final-readiness'
  ) &&
    failure?.path === 'evidence.r9OpenGateContractSync.keyFields.currentContract.docPointerSelfTestCaseCount' &&
    failure?.expected === CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT &&
    Number.isFinite(failure?.actual) &&
    failure.actual < CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT
}

function docPointerRefreshBootstrapFailureMatches(failure) {
  return failure?.id === 'open-gate-contract-sync' ||
    failure?.id === 'no-window-suite' ||
    docPointerReadinessRefreshBootstrapFailureMatches(failure)
}

function docPointerSuiteContractAndReadinessRefreshBootstrapMatches(json) {
  const failures = Array.isArray(json?.artifactValidation?.failures)
    ? json.artifactValidation.failures
    : []
  const failureIds = new Set(failures.map(failure => failure?.id))
  return docPointerSyncRefreshBootstrapAllowed() &&
    json?.allPassed === false &&
    failures.length >= 1 &&
    [...failureIds].some(id =>
      id === 'open-gate-contract-sync' ||
      id === 'no-window-suite' ||
      id === 'readiness-refresh' ||
      id === 'final-readiness'
    ) &&
    failures.every(docPointerRefreshBootstrapFailureMatches)
}

function docPointerDeferredRefreshBootstrapRowsMatch(json) {
  const checked = Array.isArray(json?.artifactValidation?.checked)
    ? json.artifactValidation.checked
    : []
  return CURRENT_DOC_POINTER_REFRESH_DEFERRED_ARTIFACT_ROWS.every(([id, path]) =>
    checked.some(row =>
      row?.id === id &&
      row?.path === path &&
      row?.passed === true &&
      row?.docPointerSyncRefreshBootstrap === true &&
      row?.artifactValidationDeferredUntilStrictStandalone === true
    )
  )
}

function docPointerDeferredRefreshBootstrapMatches(json) {
  const checkedDocuments = Array.isArray(json?.documentValidation?.checked)
    ? json.documentValidation.checked
    : []
  const checkedArtifacts = Array.isArray(json?.artifactValidation?.checked)
    ? json.artifactValidation.checked
    : []
  return docPointerSyncRefreshBootstrapAllowed() &&
    json?.schemaVersion === 'devhub-r9-doc-pointer-sync-proof-v1' &&
    json?.proofKind === 'r9-doc-pointer-sync' &&
    json?.allPassed === true &&
    json?.selfTest?.failedCaseCount === 0 &&
    docPointerSelfTestCaseCountCurrentOrOneLagBootstrapMatches(json) &&
    checkedDocuments.length === CURRENT_DOC_POINTER_CHECKED_DOCUMENT_COUNT &&
    checkedArtifacts.length === CURRENT_DOC_POINTER_CHECKED_ARTIFACT_COUNT &&
    docPointerCheckedCountsMatch(json, checkedDocuments, checkedArtifacts) &&
    docPointerCheckedCountAssertionsMatch(json, checkedDocuments, checkedArtifacts) &&
    docPointerCheckedDocumentIdsMatch(checkedDocuments) &&
    docPointerCheckedArtifactIdsMatch(checkedArtifacts) &&
    docPointerDocumentRowsExposeStaleReferenceCounts(json) &&
    docPointerPromptCurrentStatusPointersMatch(json) &&
    json?.assertions?.finalReadinessSelectsIncomingOwnerEvidence === true &&
    json?.assertions?.currentIncomingOwnerEvidenceReadmeObservationKeysCurrent === true &&
    json?.assertions?.currentIncomingOwnerEvidencePortableBoundArtifactGuidanceCurrent === true &&
    json?.assertions?.currentIncomingOwnerEvidencePlannedFileIdentityGuidanceCurrent === true &&
    docPointerIncomingOwnerEvidenceSubmissionBindingGuidanceMatches(json) &&
    json?.assertions?.currentIncomingOwnerEvidenceClosureReviewDecisionGuidanceCurrent === true &&
    json?.assertions?.currentIncomingOwnerEvidenceCurrentRevisionGuidanceCurrent === true &&
    json?.assertions?.currentIncomingOwnerEvidenceReviewStatusGuidanceCurrent === true &&
    json?.assertions?.currentIncomingOwnerEvidenceEnvironmentGuidanceCurrent === true &&
    json?.assertions?.templatePackProofNotClassifiedAsEvidence === true &&
    docPointerCurrentEvidenceChainMatches(json) &&
    docPointerDeferredRefreshBootstrapRowsMatch(json)
}

function docPointerSyncRefreshBootstrapMatches(json) {
  return docPointerOpenGateContractSyncRefreshBootstrapMatches(json) ||
    docPointerNoWindowSuiteRefreshBootstrapMatches(json) ||
    docPointerContractAndSuiteRefreshBootstrapMatches(json) ||
    docPointerSuiteContractAndReadinessRefreshBootstrapMatches(json) ||
    docPointerDeferredRefreshBootstrapMatches(json)
}

function docPointerCheckedCountsMatch(json, checkedDocuments, checkedArtifacts) {
  const topLevelCountsMatch =
    json?.checkedDocuments === CURRENT_DOC_POINTER_CHECKED_DOCUMENT_COUNT &&
    json?.checkedArtifacts === CURRENT_DOC_POINTER_CHECKED_ARTIFACT_COUNT
  if (topLevelCountsMatch) return true
  return docPointerSyncRefreshBootstrapAllowed() &&
    json?.checkedDocuments === undefined &&
    json?.checkedArtifacts === undefined &&
    checkedDocuments.length === CURRENT_DOC_POINTER_CHECKED_DOCUMENT_COUNT &&
    checkedArtifacts.length === CURRENT_DOC_POINTER_CHECKED_ARTIFACT_COUNT
}

function docPointerCheckedCountAssertionsMatch(json, checkedDocuments, checkedArtifacts) {
  const assertionsMatch =
    json?.assertions?.checkedDocumentCountMatchesContract === true &&
    json?.assertions?.checkedArtifactCountMatchesContract === true
  if (assertionsMatch) return true
  return docPointerSyncRefreshBootstrapAllowed() &&
    json?.assertions?.checkedDocumentCountMatchesContract === undefined &&
    json?.assertions?.checkedArtifactCountMatchesContract === undefined &&
    checkedDocuments.length === CURRENT_DOC_POINTER_CHECKED_DOCUMENT_COUNT &&
    checkedArtifacts.length === CURRENT_DOC_POINTER_CHECKED_ARTIFACT_COUNT
}

function docPointerCheckedDocumentIdsMatch(checkedDocuments) {
  return sameStringMembers(
    checkedDocuments.map(row => row?.id),
    CURRENT_DOC_POINTER_CHECKED_DOCUMENT_IDS
  )
}

function docPointerCheckedArtifactIdsMatch(checkedArtifacts) {
  return sameStringMembers(
    checkedArtifacts.map(row => row?.id),
    CURRENT_DOC_POINTER_CHECKED_ARTIFACT_IDS
  )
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

function docPointerIncomingOwnerEvidenceEnvironmentGuidanceMatches(json) {
  return json?.assertions?.currentIncomingOwnerEvidenceEnvironmentGuidanceCurrent === true ||
    (
      docPointerSyncRefreshBootstrapAllowed() &&
      json?.assertions?.currentIncomingOwnerEvidenceEnvironmentGuidanceCurrent === undefined
    )
}

function docPointerIncomingOwnerEvidenceSubmissionBindingGuidanceMatches(json) {
  return json?.assertions?.currentIncomingOwnerEvidenceSubmissionBindingGuidanceCurrent === true ||
    (
      docPointerSyncRefreshBootstrapAllowed() &&
      json?.assertions?.currentIncomingOwnerEvidenceSubmissionBindingGuidanceCurrent === undefined
    )
}

function docPointerIncomingOwnerEvidenceTemplateScaffoldingGuidanceMatches(json) {
  return json?.assertions?.currentIncomingOwnerEvidenceTemplateScaffoldingGuidanceCurrent === true ||
    (
      docPointerSyncRefreshBootstrapAllowed() &&
      json?.assertions?.currentIncomingOwnerEvidenceTemplateScaffoldingGuidanceCurrent === undefined
    )
}

function docPointerSyncMatches(json, closureState = closureStateFromCompletionGuard(json?.currentEvidence)) {
  const checkedDocuments = Array.isArray(json?.documentValidation?.checked)
    ? json.documentValidation.checked
    : []
  const checkedArtifacts = Array.isArray(json?.artifactValidation?.checked)
    ? json.artifactValidation.checked
    : []
  return closureState !== null &&
    json?.schemaVersion === 'devhub-r9-doc-pointer-sync-proof-v1' &&
    json?.proofKind === 'r9-doc-pointer-sync' &&
    (json?.allPassed === true || docPointerSyncRefreshBootstrapMatches(json)) &&
    json?.selfTest?.failedCaseCount === 0 &&
    docPointerSelfTestCaseCountCurrentOrOneLagBootstrapMatches(json) &&
    checkedDocuments.length === CURRENT_DOC_POINTER_CHECKED_DOCUMENT_COUNT &&
    checkedArtifacts.length === CURRENT_DOC_POINTER_CHECKED_ARTIFACT_COUNT &&
    docPointerCheckedCountsMatch(json, checkedDocuments, checkedArtifacts) &&
    docPointerCheckedCountAssertionsMatch(json, checkedDocuments, checkedArtifacts) &&
    docPointerCheckedDocumentIdsMatch(checkedDocuments) &&
    docPointerCheckedArtifactIdsMatch(checkedArtifacts) &&
    docPointerDocumentRowsExposeStaleReferenceCounts(json) &&
    docPointerPromptCurrentStatusPointersMatch(json) &&
    json?.assertions?.finalReadinessSelectsIncomingOwnerEvidence === true &&
    json?.assertions?.currentIncomingOwnerEvidenceReadmeObservationKeysCurrent === true &&
    json?.assertions?.currentIncomingOwnerEvidencePortableBoundArtifactGuidanceCurrent === true &&
    json?.assertions?.currentIncomingOwnerEvidencePlannedFileIdentityGuidanceCurrent === true &&
    json?.assertions?.currentIncomingOwnerEvidenceClosureReviewDecisionGuidanceCurrent === true &&
    json?.assertions?.currentIncomingOwnerEvidenceCurrentRevisionGuidanceCurrent === true &&
    json?.assertions?.currentIncomingOwnerEvidenceReviewStatusGuidanceCurrent === true &&
    docPointerIncomingOwnerEvidenceEnvironmentGuidanceMatches(json) &&
    docPointerIncomingOwnerEvidenceTemplateScaffoldingGuidanceMatches(json) &&
    json?.assertions?.templatePackProofNotClassifiedAsEvidence === true &&
    (
      json?.assertions?.noWindowSuiteProofIdsMatchCurrentContract === true ||
      docPointerNoWindowSuiteRefreshBootstrapMatches(json) ||
      docPointerSyncRefreshBootstrapAllowed()
    ) &&
    (
      json?.assertions?.noWindowSuiteDocPointerChildStaleReferenceCountsCurrent === true ||
      docPointerNoWindowSuiteRefreshBootstrapMatches(json) ||
      docPointerSyncRefreshBootstrapAllowed()
    ) &&
    (
      json?.assertions?.noWindowSuiteDocPointerChildCheckedDocumentIdsCurrent === true ||
      docPointerNoWindowSuiteRefreshBootstrapMatches(json) ||
      docPointerSyncRefreshBootstrapAllowed()
    ) &&
    (
      json?.assertions?.noWindowSuiteOpenGateContractSyncChildArtifactSelectionCurrent === true ||
      docPointerNoWindowSuiteRefreshBootstrapMatches(json) ||
      docPointerSyncRefreshBootstrapAllowed()
    ) &&
    (
      json?.assertions?.noWindowSuiteOpenGateContractSyncChildOwnerReadinessSafePreflightRowsCurrent === true ||
      docPointerNoWindowSuiteRefreshBootstrapMatches(json) ||
      docPointerSyncRefreshBootstrapAllowed()
    ) &&
    (
      json?.assertions?.noWindowSuiteOwnerEvidenceSubmissionsChildSelfTestCaseCountCurrent === true ||
      docPointerNoWindowSuiteRefreshBootstrapMatches(json) ||
      docPointerSyncRefreshBootstrapAllowed()
    ) &&
    (
      json?.assertions?.noWindowSuiteChildProofSelfTestCountsCurrent === true ||
      docPointerNoWindowSuiteRefreshBootstrapMatches(json) ||
      docPointerSyncRefreshBootstrapAllowed()
    ) &&
    docPointerNoWindowSuiteChildContractRowMatches(json) &&
    docPointerCurrentEvidenceChainMatches(json) &&
    docPointerOpenGateContractSyncRowMatches(json, closureState) &&
    (docPointerOwnerEvidenceOperatorReadinessRowMatches(json) || docPointerSyncRefreshBootstrapAllowed()) &&
    completionSummaryMatchesClosureState(json?.currentEvidence, closureState) &&
    json?.currentEvidence?.readyToClaimR9Complete === closureState.readyToClaimR9Complete &&
    json?.currentEvidence?.noWindowProofCountPerRound === REQUIRED_NO_WINDOW_PROOF_COUNT_PER_ROUND &&
    json?.currentEvidence?.noWindowTotalProofRuns === REQUIRED_NO_WINDOW_TOTAL_PROOF_RUNS &&
    docPointerOpenGateContractSyncSelfTestCountMatches(json) &&
    docPointerCanonicalArtifactRowsMatch(json) &&
    (docPointerArtifactRowsExposeDiskBindings(json) || docPointerFinalReadinessRefreshBootstrapAllowed()) &&
    docPointerFinalReadinessHygieneRowMatches(json) &&
    docPointerFinalReadinessOperatorRowMatches(json) &&
    (docPointerFinalReadinessTopLevelCompletionSummaryRowMatches(json, closureState) || docPointerFinalReadinessRefreshBootstrapAllowed())
}

function noWindowSuiteSourceMatches() {
  const source = sourceText('scripts/verify-r9-no-window-proof-suite.mjs')
  return source.includes(REQUIRED_NO_WINDOW_PROOF_ID) &&
    source.includes(REQUIRED_NO_WINDOW_PROOF_SCRIPT) &&
    source.includes(REQUIRED_OPERATOR_READINESS_PROOF_ID) &&
    source.includes(REQUIRED_OPERATOR_READINESS_PROOF_SCRIPT)
}

function validateArtifacts({ artifactRoot = artifactsDir, reportPath = null } = {}) {
  const previousFinalReadinessRefreshBootstrapContext = finalReadinessRefreshBootstrapContext
  const previousDocPointerSyncRefreshBootstrapContext = docPointerSyncRefreshBootstrapContext
  finalReadinessRefreshBootstrapContext = { artifactRoot, reportPath }
  docPointerSyncRefreshBootstrapContext = { artifactRoot, reportPath }
  try {
  const ownerEvidence = selectLatest('r9-owner-evidence-submissions', (json, candidate) =>
    candidate?.fileName === CURRENT_INCOMING_OWNER_EVIDENCE_FILE_NAME &&
    json?.schemaVersion === 'devhub-r9-owner-evidence-submissions-proof-v1' &&
    json?.proofKind === 'r9-owner-evidence-submissions' &&
    json?.allPassed === true &&
    json?.selfTest?.failedCaseCount === 0 &&
    ownerEvidenceRowsMatch(json),
  artifactRoot, {
    candidatePredicate: candidate => candidate?.fileName === CURRENT_INCOMING_OWNER_EVIDENCE_FILE_NAME
  })
  const closureState = ownerEvidenceClosureState(ownerEvidence.json, OWNER_EVIDENCE_ACTION_REQUIREMENTS)
  const actionDossier = selectLatest('r9-open-gate-action-dossier', json =>
    json?.schemaVersion === 'devhub-r9-open-gate-action-dossier-v1' &&
    json?.proofKind === 'r9-open-gate-action-dossier' &&
    json?.allPassed === true &&
    json?.selfTest?.failedCaseCount === 0 &&
    actionDossierMatches(json, closureState),
  artifactRoot, {
    candidatePredicate: candidate => candidate?.fileName === CURRENT_ACTION_DOSSIER_FILE_NAME
  })
  const readiness = selectLatest('r9-open-gates-readiness', json =>
    json?.schemaVersion === 'devhub-r9-open-gates-readiness-v1' &&
    json?.proofKind === 'r9-open-gates-readiness' &&
    json?.allPassed === true &&
    json?.selfTest?.failedCaseCount === 0 &&
    readinessMatches(json, closureState),
  artifactRoot, {
    candidatePredicate: candidate => candidate?.fileName === CURRENT_READINESS_REFRESH_FILE_NAME
  })
  const completionAudit = selectLatest('r9-completion-audit', json =>
    json?.schemaVersion === 'devhub-r9-completion-audit-v1' &&
    json?.proofKind === 'r9-completion-audit' &&
    json?.allPassed === true &&
    json?.selfTest?.failedCaseCount === 0 &&
    completionAuditMatches(json, closureState),
  artifactRoot, {
    candidatePredicate: candidate => candidate?.fileName === CURRENT_COMPLETION_AUDIT_FILE_NAME
  })
  const commandSafety = selectLatest('r9-no-window-command-safety', commandSafetyMatches, artifactRoot, {
    candidatePredicate: candidate => candidate?.fileName === CURRENT_NO_WINDOW_COMMAND_SAFETY_FILE_NAME
  })
  const docPointerSync = selectLatest('r9-doc-pointer-sync', json => docPointerSyncMatches(json, closureState), artifactRoot, {
    candidatePredicate: candidate => candidate?.fileName === CURRENT_DOC_POINTER_SYNC_FINAL_FILE_NAME
  })

  const artifacts = {
    ownerEvidence,
    actionDossier,
    readiness,
    completionAudit,
    commandSafety,
    docPointerSync
  }
  if (readinessRefreshBootstrapMatches(readiness.json)) {
    readiness.allPassed = true
    readiness.finalReadinessRefreshBootstrap = true
  }
  if (docPointerSyncRefreshBootstrapMatches(docPointerSync.json)) {
    docPointerSync.allPassed = true
    docPointerSync.docPointerSyncRefreshBootstrap = true
  }
  const checked = Object.fromEntries(
    Object.entries(artifacts).map(([key, value]) => [
      key,
      {
        found: value.found,
        path: value.path,
        fileName: value.fileName,
        allPassed: value.allPassed,
        finalReadinessRefreshBootstrap: value.finalReadinessRefreshBootstrap === true,
        docPointerSyncRefreshBootstrap: value.docPointerSyncRefreshBootstrap === true,
        predicatePassed: value.predicatePassed,
        sha256: value.sha256,
        sizeBytes: value.sizeBytes,
        ...(key === 'docPointerSync'
          ? { keyFields: docPointerSyncCheckedSummary(value.json) }
          : {})
      }
    ])
  )
  const failures = Object.entries(checked)
    .filter(([, value]) => value.allPassed !== true)
    .map(([id, value]) => ({
      id,
      message: 'latest artifact does not match canonical open-gate contract',
      artifact: value
    }))
  return {
    passed: failures.length === 0,
    checked,
    failures,
    selectedJson: artifacts
  }
  } finally {
    finalReadinessRefreshBootstrapContext = previousFinalReadinessRefreshBootstrapContext
    docPointerSyncRefreshBootstrapContext = previousDocPointerSyncRefreshBootstrapContext
  }
}

function buildReport(options = {}) {
  const sourceValidation = validateSources(options.sourceOptions)
  const artifactValidation = validateArtifacts(options.artifactOptions)
  const ownerEvidenceJson = artifactValidation.selectedJson.ownerEvidence.json
  const readinessJson = artifactValidation.selectedJson.readiness.json
  const closureState = ownerEvidenceClosureState(ownerEvidenceJson, OWNER_EVIDENCE_ACTION_REQUIREMENTS)
  const noWindowSuiteSourceIncludesContractSync = options.noWindowSuiteSourceMatches ?? noWindowSuiteSourceMatches()
  const assertions = {
    sourceContractTokensPresent: sourceValidation.passed,
    ownerEvidenceCoverageMatchesCanonicalContract: artifactValidation.selectedJson.ownerEvidence.allPassed === true,
    actionDossierMatchesCanonicalContract: artifactValidation.selectedJson.actionDossier.allPassed === true,
    readinessOpenGateSetMatchesCanonicalContract: artifactValidation.selectedJson.readiness.allPassed === true,
    completionAuditMatchesCanonicalContract: artifactValidation.selectedJson.completionAudit.allPassed === true,
    noWindowCommandSafetyKnowsContractSync: artifactValidation.selectedJson.commandSafety.allPassed === true,
    noWindowCommandSafetyKnowsOperatorReadiness: artifactValidation.selectedJson.commandSafety.allPassed === true,
    noWindowCommandSafetyKnowsDocPointerSync: artifactValidation.selectedJson.commandSafety.allPassed === true,
    docPointerSyncMatchesCanonicalContract: artifactValidation.selectedJson.docPointerSync.allPassed === true,
    docPointerSyncPromptCurrentStatusPointersCurrent:
      docPointerPromptCurrentStatusPointersMatch(artifactValidation.selectedJson.docPointerSync.json),
    noWindowSuiteSourceIncludesContractSync,
    noWindowSuiteSourceIncludesOperatorReadiness: noWindowSuiteSourceIncludesContractSync,
    noWindowSuiteSourceIncludesDocPointerSync: noWindowSuiteSourceIncludesContractSync,
    ownerEvidenceClosureReviewContractCurrent: closureState !== null,
    completionStillRejected: closureState !== null &&
      readinessJson?.readyToClaimR9Complete === closureState.readyToClaimR9Complete &&
      completionSummaryMatchesClosureState(readinessJson?.completionGuard, closureState),
    ownerEvidenceDoesNotCloseProductGates:
      ownerEvidenceRowsMatch(ownerEvidenceJson) &&
      (ownerEvidenceJson?.submissions ?? []).every(item =>
        item?.claim?.productGateClosed !== true &&
        item?.claim?.readyToClaimR9Complete !== true
      )
  }
  const failures = [
    ...sourceValidation.failures.map(failure => ({ area: 'sources', ...failure })),
    ...artifactValidation.failures.map(failure => ({ area: 'artifacts', ...failure }))
  ]
  for (const [key, value] of Object.entries(assertions)) {
    if (value !== true) {
      failures.push({
        area: 'assertions',
        id: key,
        message: `${key} must be true`
      })
    }
  }
  return {
    schemaVersion: SCHEMA_VERSION,
    proofKind: PROOF_KIND,
    generatedAt: new Date().toISOString(),
    hostPlatform: process.platform,
    allPassed: failures.length === 0 && (options.selfTest?.failedCaseCount ?? 0) === 0,
    currentContract: {
      openGateCount: closureState?.openGateCount ?? null,
      openGateIds: closureState?.openGateIds ?? null,
      ownerActionCount: OWNER_ACTION_IDS.length,
      ownerActionIds: OWNER_ACTION_IDS,
      rawEvidenceKindCount: RAW_EVIDENCE_KINDS.length,
      rawEvidenceKinds: RAW_EVIDENCE_KINDS,
      closedMachineGateCount: CURRENT_CLOSED_MACHINE_GATE_COUNT,
      noWindowProofCountPerRound: REQUIRED_NO_WINDOW_PROOF_COUNT_PER_ROUND,
      noWindowTotalProofRuns: REQUIRED_NO_WINDOW_TOTAL_PROOF_RUNS,
      docPointerSelfTestCaseCount: CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT,
      docPointerCheckedDocumentCount: CURRENT_DOC_POINTER_CHECKED_DOCUMENT_COUNT,
      docPointerCheckedDocumentIds: CURRENT_DOC_POINTER_CHECKED_DOCUMENT_IDS,
      docPointerCheckedArtifactCount: CURRENT_DOC_POINTER_CHECKED_ARTIFACT_COUNT,
      docPointerCheckedArtifactIds: CURRENT_DOC_POINTER_CHECKED_ARTIFACT_IDS,
      docPointerPromptCurrentStatusPointersCurrent:
        docPointerPromptCurrentStatusPointersMatch(artifactValidation.selectedJson.docPointerSync.json),
      docPointerPromptCurrentStatusPointerDocumentIds: CURRENT_PROMPT_STATUS_POINTER_DOCUMENT_IDS,
      docPointerPromptCurrentStatusPointerDocumentCount: CURRENT_PROMPT_STATUS_POINTER_DOCUMENT_IDS.length,
      acceptedSubmissionCount: ownerEvidenceJson?.submissionSummary?.acceptedSubmissionCount ?? null,
      schemaAcceptedSubmissionCount: ownerEvidenceJson?.submissionSummary?.schemaAcceptedSubmissionCount ?? null,
      blockedSubmissionCount: ownerEvidenceJson?.submissionSummary?.blockedSubmissionCount ?? null,
      reviewRejectedSubmissionCount: ownerEvidenceJson?.submissionSummary?.reviewRejectedSubmissionCount ?? null,
      rejectedSubmissionCount: ownerEvidenceJson?.submissionSummary?.rejectedSubmissionCount ?? null,
      allRequiredKindsSubmittedOwnerActionCount: Array.isArray(
        ownerEvidenceJson?.submissionSummary?.allRequiredKindsSubmittedOwnerActionIds
      )
        ? ownerEvidenceJson.submissionSummary.allRequiredKindsSubmittedOwnerActionIds.length
        : null,
      allRequiredKindsSubmittedOwnerActionIds: Array.isArray(
        ownerEvidenceJson?.submissionSummary?.allRequiredKindsSubmittedOwnerActionIds
      )
        ? ownerEvidenceJson.submissionSummary.allRequiredKindsSubmittedOwnerActionIds
        : null,
      missingOwnerActionCount: Array.isArray(
        ownerEvidenceJson?.submissionSummary?.missingRequiredEvidenceOwnerActionIds
      )
        ? ownerEvidenceJson.submissionSummary.missingRequiredEvidenceOwnerActionIds.length
        : null,
      missingOwnerActionIds: Array.isArray(ownerEvidenceJson?.submissionSummary?.missingRequiredEvidenceOwnerActionIds)
        ? ownerEvidenceJson.submissionSummary.missingRequiredEvidenceOwnerActionIds
        : null,
      closureReadyOwnerActionCount: closureState?.closureReadyOwnerActionCount ?? null,
      closureReadyOwnerActionIds: closureState?.closureReadyOwnerActionIds ?? null,
      closureReadyGateCount: closureState?.closureReadyGateCount ?? null,
      closureReadyGateIds: closureState?.closureReadyGateIds ?? null
    },
    sourceValidation,
    artifactValidation: {
      passed: artifactValidation.passed,
      checked: artifactValidation.checked,
      failures: artifactValidation.failures
    },
    assertions,
    selfTest: options.selfTest ?? null,
    failures,
    limitations: [
      'This verifier only reads source files and existing JSON artifacts.',
      'It does not start Electron, pnpm dev, Windows Terminal, live benches, auth-backed CLI tasks, packet capture, or manual recording.',
      'A passing contract-sync proof prevents evidence-chain drift; it does not close any product gate.'
    ]
  }
}

function canonicalOpenGateContractSyncReportPath(artifactRoot = artifactsDir) {
  return join(artifactRoot, 'r9-open-gate-contract-sync', CURRENT_OPEN_GATE_CONTRACT_SYNC_FINAL_FILE_NAME)
}

function failedOpenGateContractSyncSidecarPath(reportPath) {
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

function writeJsonReport(reportPath, report, options = {}) {
  const artifactRoot = options.artifactRoot ?? artifactsDir
  const canonicalPath = canonicalOpenGateContractSyncReportPath(artifactRoot)
  const existingCanonical = readJsonOrNull(canonicalPath)
  const preservedCanonical = !report.allPassed &&
    resolve(reportPath) === resolve(canonicalPath) &&
    existingCanonical?.schemaVersion === SCHEMA_VERSION &&
    existingCanonical?.proofKind === PROOF_KIND &&
    existingCanonical?.allPassed === true
  const path = preservedCanonical ? failedOpenGateContractSyncSidecarPath(reportPath) : reportPath
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
  return {
    reportPath: path,
    canonicalPath,
    preservedCanonical
  }
}

function fakeSourceText({ omitToken = null } = {}) {
  const tokens = [
    ...SOURCE_SPECS.flatMap(spec => spec.requiredTokens),
    REQUIRED_NO_WINDOW_PROOF_ID,
    REQUIRED_NO_WINDOW_PROOF_SCRIPT,
    REQUIRED_OPERATOR_READINESS_PROOF_ID,
    REQUIRED_OPERATOR_READINESS_PROOF_SCRIPT
  ].filter(token => token !== omitToken)
  return tokens.join('\n')
}

function fakeSources(options = {}) {
  return {
    readSource: () => fakeSourceText(options)
  }
}

function coverageRowsFixture() {
  return CANONICAL_CONTRACT.map(contract => ({
    ownerActionId: contract.ownerActionId,
    gateId: contract.gateId,
    status: 'missing-required-kinds',
    productGateClosed: false,
    requiredRawEvidenceKinds: [...contract.requiredRawEvidenceKinds],
    acceptedRawEvidenceKinds: [],
    missingRawEvidenceKinds: [...contract.requiredRawEvidenceKinds],
    acceptedSubmissionCount: 0,
    rejectedSubmissionCount: 0,
    environmentRequirements: { ...contract.environmentRequirements },
    requiredObservationKeysByKind: Object.fromEntries(
      Object.entries(contract.requiredObservationKeysByKind).map(([kind, keys]) => [kind, [...keys]])
    ),
    currentBoundary: `${contract.ownerActionId} still requires external evidence.`
  }))
}

function ownerEvidenceFixture() {
  const fixture = {
    schemaVersion: 'devhub-r9-owner-evidence-submissions-proof-v1',
    proofKind: 'r9-owner-evidence-submissions',
    allPassed: true,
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
      skippedRawEvidenceFileCount: 0,
      skippedTemplateFileCount: 1,
      skippedClosureReviewDecisionFileCount: 0,
      closureReviewDecisionErrorCount: 0,
      allRequiredKindsSubmittedOwnerActionIds: [],
      missingRequiredEvidenceOwnerActionIds: OWNER_ACTION_IDS,
      plannedFileIdentityMatchedSubmissionCount: 0,
      schemaAcceptedSubmissionsWithPlannedFileIdentities: 0,
      acceptedSubmissionsWithPlannedFileIdentities: 0
    },
    auditManifest: {
      schemaVersion: 'devhub-r9-owner-evidence-audit-manifest-v1',
      scannedFileCount: 1,
      entryCount: 1,
      summary: {
        acceptedSubmissionCount: 0,
        schemaAcceptedSubmissionCount: 0,
        blockedSubmissionCount: 0,
        reviewRejectedSubmissionCount: 0,
        rejectedSubmissionCount: 0,
        parseErrorCount: 0,
        skippedRawEvidenceFileCount: 0,
        skippedTemplateFileCount: 1,
        templateErrorCount: 0,
        skippedClosureReviewDecisionFileCount: 0,
        closureReviewDecisionErrorCount: 0
      },
      entries: [{
        file: 'artifacts/r9-owner-evidence-submissions/incoming/owner-evidence-submission.template.json',
        sha256: 'a'.repeat(64),
        sizeBytes: 1024,
        mtime: '2026-06-09T00:00:00.000Z',
        classification: 'template-skipped',
        reason: 'explicit templateOnly/doNotSubmitAsEvidence file skipped as non-evidence'
      }]
    },
    coverageMatrix: coverageRowsFixture(),
    submissions: [],
    assertions: {
      acceptedSubmissionsHaveSemanticRawEvidence: true,
      acceptedSubmissionsHaveNoTemplatePlaceholders: true,
      acceptedSubmissionsHaveTimestampOrderedEvidence: true,
      acceptedSubmissionsMatchCurrentRevision: true,
      submissionsUsePlannedFileIdentities: true,
      acceptedSubmissionsMatchPlannedFileIdentities: true,
      coverageMatrixDoesNotCloseProductGates: true,
      acceptedSubmissionsDoNotCloseProductGates: true,
      auditManifestCoversEveryScannedFile: true,
      auditManifestHashesEveryScannedFile: true,
      auditManifestCountsMatchSummary: true,
      auditManifestAcceptedSubmissionsAreHashBound: true,
      noClosureReviewDecisionErrors: true,
      closureReviewDecisionFilesDoNotCountAsEvidence: true,
      closureReviewDecisionHashesMatchAcceptedEvidence: true,
      closureReviewDecisionContractCurrent: true,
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
  fixture.closureReviewDecisionSummaries = []
  fixture.closureReviewDecisionHashBindingContract = buildOwnerEvidenceClosureHashBindingContract(
    fixture.closureReviewDecisionSummaries,
    fixture.auditManifest
  )
  fixture.closureReviewDecisionContract = buildOwnerEvidenceClosureReviewContract({
    requiredActions: OWNER_EVIDENCE_ACTION_REQUIREMENTS,
    acceptedSubmissions: [],
    coverageMatrix: fixture.coverageMatrix,
    decisionSummaries: fixture.closureReviewDecisionSummaries,
    hashBindingContract: fixture.closureReviewDecisionHashBindingContract
  })
  return fixture
}

function emptyClosureStateFixture() {
  return ownerEvidenceClosureState(ownerEvidenceFixture(), OWNER_EVIDENCE_ACTION_REQUIREMENTS)
}

function completionGuardFixture() {
  const state = emptyClosureStateFixture()
  return {
    allClosed: state.readyToClaimR9Complete,
    closedMachineGateCount: CURRENT_CLOSED_MACHINE_GATE_COUNT,
    ...state
  }
}

function actionsFixture() {
  return CANONICAL_CONTRACT.map(contract => ({
    id: contract.gateId,
    ownerActionId: contract.ownerActionId,
    requiredCondition: `${contract.gateId} external evidence condition`,
    nextEvidenceCommand: `${contract.gateId} evidence command`,
    safePreflightCommand: CURRENT_OPERATOR_SAFE_PREFLIGHT_COMMANDS_BY_ACTION[contract.ownerActionId],
    requiresAdministrator: contract.environmentRequirements.administrator,
    requiresVisibleTerminal: contract.environmentRequirements.visibleTerminalAuthorized,
    requiresPnpmDev: contract.environmentRequirements.pnpmDevAuthorized,
    requiresAuthBackedCli: contract.environmentRequirements.authBackedCli,
    requiresManualRecording: contract.environmentRequirements.manualRecording,
    requiresMultiHostMatrix: contract.environmentRequirements.multiHostMatrix,
    defaultForbiddenCommands: contract.defaultForbiddenCommands,
    currentBoundary: `${contract.gateId} remains open.`,
    ledgerCloseRequirement: `${contract.gateId} must be closed by direct evidence.`
  }))
}

function actionDossierFixture() {
  const completionGuard = completionGuardFixture()
  return {
    schemaVersion: 'devhub-r9-open-gate-action-dossier-v1',
    proofKind: 'r9-open-gate-action-dossier',
    allPassed: true,
    sourceLedger: {
      path: CURRENT_READINESS_REFRESH_PATH,
      readyToClaimR9Complete: false,
      openGateCount: OPEN_GATE_IDS.length,
      openGateIds: OPEN_GATE_IDS,
      closedMachineGateCount: CURRENT_CLOSED_MACHINE_GATE_COUNT,
      completionGuard,
      selfTest: {
        caseCount: CURRENT_READINESS_SELF_TEST_CASE_COUNT,
        failedCaseCount: 0
      }
    },
    actionSummary: {
      actionCount: OPEN_GATE_IDS.length
    },
    actions: actionsFixture(),
    assertions: {
      canonicalOpenGateSet: true,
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
      sourceLedgerCanonicalPathBound: true
    },
    selfTest: {
      caseCount: CURRENT_ACTION_DOSSIER_SELF_TEST_CASE_COUNT,
      failedCaseCount: 0
    }
  }
}

function readinessFixture() {
  const completionGuard = completionGuardFixture()
  return {
    schemaVersion: 'devhub-r9-open-gates-readiness-v1',
    proofKind: 'r9-open-gates-readiness',
    allPassed: true,
    readyToClaimR9Complete: false,
    completionGuard,
    evidence: {
      r9OwnerEvidenceSubmissions: {
        keyFields: {
          coverageRowCount: OPEN_GATE_IDS.length,
          submissionSummary: {
            discoveredSubmissionCount: 0,
            acceptedSubmissionCount: 0,
            schemaAcceptedSubmissionCount: 0,
            blockedSubmissionCount: 0,
            reviewRejectedSubmissionCount: 0,
            rejectedSubmissionCount: 0,
            plannedFileIdentityMatchedSubmissionCount: 0,
            schemaAcceptedSubmissionsWithPlannedFileIdentities: 0,
            acceptedSubmissionsWithPlannedFileIdentities: 0
          },
          assertions: {
            acceptedSubmissionsMatchCurrentRevision: true,
            acceptedSubmissionsHaveNoTemplatePlaceholders: true,
            submissionsUsePlannedFileIdentities: true,
            acceptedSubmissionsMatchPlannedFileIdentities: true,
            auditManifestCoversEveryScannedFile: true
          }
        }
      }
    },
    gates: OPEN_GATE_IDS.map(id => ({
      id,
      productGateClosed: false,
      evidenceArtifactIds: [`${id}-evidence`]
    })),
    assertions: {
      ownerEvidenceSubmissionsCoverageAware: true,
      ownerEvidenceClosureReviewContractCurrent: true,
      productGateClosuresMatchOwnerEvidenceClosureDecisions: true,
      completionGuardMirrorsOwnerEvidenceSummary: true,
      completionGuardRejectsCurrentState: true,
      currentEvidenceDiskArtifactBindingsCurrent: true
    },
    selfTest: {
      caseCount: CURRENT_READINESS_SELF_TEST_CASE_COUNT,
      failedCaseCount: 0
    }
  }
}

function completionAuditFixture() {
  const completionGuard = completionGuardFixture()
  return {
    schemaVersion: 'devhub-r9-completion-audit-v1',
    proofKind: 'r9-completion-audit',
    allPassed: true,
    latestLedger: {
      path: CURRENT_READINESS_REFRESH_PATH,
      expectedPath: CURRENT_READINESS_REFRESH_PATH,
      selectionStrategy: CURRENT_READINESS_REFRESH_SELECTION_STRATEGY,
      readyToClaimR9Complete: false,
      completionGuard,
      selfTest: {
        caseCount: CURRENT_READINESS_SELF_TEST_CASE_COUNT,
        failedCaseCount: 0
      }
    },
    latestActionDossier: {
      path: CURRENT_ACTION_DOSSIER_PATH,
      expectedPath: CURRENT_ACTION_DOSSIER_PATH,
      selectionStrategy: CURRENT_ACTION_DOSSIER_SELECTION_STRATEGY,
      sourceLedger: {
        path: CURRENT_READINESS_REFRESH_PATH
      }
    },
    audit: {
      requiredOpenGateIds: OPEN_GATE_IDS,
      actionIdsFromDossier: OPEN_GATE_IDS,
      requiredActionFlags: Object.fromEntries(CANONICAL_CONTRACT.map(contract => [
        contract.gateId,
        {
          requiresAdministrator: contract.environmentRequirements.administrator,
          requiresVisibleTerminal: contract.environmentRequirements.visibleTerminalAuthorized,
          requiresPnpmDev: contract.environmentRequirements.pnpmDevAuthorized,
          requiresAuthBackedCli: contract.environmentRequirements.authBackedCli,
          requiresManualRecording: contract.environmentRequirements.manualRecording,
          requiresMultiHostMatrix: contract.environmentRequirements.multiHostMatrix
        }
      ]))
    },
    assertions: {
      ledgerRejectsCompletion: true,
      latestLedgerHasCurrentRevisionOwnerEvidence: true,
      latestLedgerHasPlannedOwnerEvidenceFileIdentities: true,
      latestLedgerHasOperatorReadinessTemplateBindings: true,
      latestLedgerHasOperatorReadinessSemanticRules: true,
      latestLedgerHasOperatorReadinessForbiddenCommandQuarantine: true,
      latestLedgerHasOperatorReadinessSafeSubmissionFileIdentities: true,
      latestLedgerHasOperatorReadinessClosureReviewDecision: true,
      latestLedgerHasOwnerEvidenceClosureContract: true,
      latestLedgerHasDocPointerOperatorExecutionPackMirrors: true,
      actionDossierRequiresOperatorReadinessTemplateBindings: true,
      actionDossierRequiresOperatorReadinessSemanticRules: true,
      actionDossierRequiresOperatorReadinessForbiddenCommandQuarantine: true,
      actionDossierRequiresOperatorReadinessSafeSubmissionFileIdentities: true,
      actionDossierRequiresOperatorReadinessClosureReviewDecision: true,
      actionDossierRequiresOwnerEvidenceClosureContract: true,
      actionDossierRequiresDocPointerOperatorExecutionPackMirrors: true,
      actionDossierRequiresActionForbiddenCommandIdentities: true,
      actionDossierDefaultForbiddenCommandIdentitiesCurrent: true,
      actionDossierRequiresPlannedOwnerEvidenceFileIdentities: true,
      latestLedgerSelectionStrategyBound: true,
      latestActionDossierSelectionStrategyBound: true,
      latestLedgerCanonicalPathBound: true,
      latestActionDossierCanonicalPathBound: true,
      latestActionDossierSourceLedgerCanonicalPathBound: true
    },
    selfTest: {
      caseCount: CURRENT_COMPLETION_AUDIT_SELF_TEST_CASE_COUNT,
      failedCaseCount: 0
    }
  }
}

function commandSafetyFixture() {
  return {
    schemaVersion: 'devhub-r9-no-window-command-safety-v1',
    proofKind: 'r9-no-window-command-safety',
    allPassed: true,
    violationCount: 0,
    suite: {
      actualProofScripts: [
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
        REQUIRED_OPERATOR_READINESS_PROOF_SCRIPT,
        REQUIRED_NO_WINDOW_PROOF_SCRIPT,
        'verify-r9-doc-pointer-sync.mjs'
      ]
    },
    selfTest: {
      caseCount: CURRENT_COMMAND_SAFETY_SELF_TEST_CASE_COUNT,
      failedCaseCount: 0
    }
  }
}

function docPointerSyncFixture() {
  const closureState = emptyClosureStateFixture()
  const operatorReadinessGateTokens =
    operatorReadinessGateCurrentEvidenceTokens(closureState.acceptedSubmissionCount)
  return {
    schemaVersion: 'devhub-r9-doc-pointer-sync-proof-v1',
    proofKind: 'r9-doc-pointer-sync',
    allPassed: true,
    checkedDocuments: CURRENT_DOC_POINTER_CHECKED_DOCUMENT_COUNT,
    checkedArtifacts: CURRENT_DOC_POINTER_CHECKED_ARTIFACT_COUNT,
    currentEvidence: {
      templatePackDir: CURRENT_TEMPLATE_PACK_DIR_PATH,
      templatePackProof: CURRENT_TEMPLATE_PACK_PROOF_PATH,
      currentIncomingOwnerEvidence: CURRENT_INCOMING_OWNER_EVIDENCE_PATH,
      ownerEvidenceOperatorReadiness: CURRENT_OPERATOR_READINESS_FINAL_PATH,
      openGateContractSync: CURRENT_OPEN_GATE_CONTRACT_SYNC_PATH,
      noWindowSuite: CURRENT_NO_WINDOW_SUITE_FINAL_PATH,
      noWindowCommandSafety: CURRENT_NO_WINDOW_COMMAND_SAFETY_PATH,
      readinessRefresh: CURRENT_READINESS_REFRESH_PATH,
      actionDossier: CURRENT_ACTION_DOSSIER_PATH,
      completionAudit: CURRENT_COMPLETION_AUDIT_PATH,
      finalReadiness: CURRENT_FINAL_READINESS_PATH,
      ...closureState,
      closedMachineGateCount: CURRENT_CLOSED_MACHINE_GATE_COUNT,
      noWindowProofCountPerRound: REQUIRED_NO_WINDOW_PROOF_COUNT_PER_ROUND,
      noWindowTotalProofRuns: REQUIRED_NO_WINDOW_TOTAL_PROOF_RUNS,
      selfTestCases: {
        ownerEvidence: CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT,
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
    artifactValidation: {
      checked: [
        { id: 'template-pack-dir', path: CURRENT_TEMPLATE_PACK_DIR_PATH, templateFileCount: 8 },
        {
          id: 'template-pack-proof',
          path: CURRENT_TEMPLATE_PACK_PROOF_PATH,
          passed: true,
          diskArtifactBinding: docPointerFixtureDiskBinding(CURRENT_TEMPLATE_PACK_PROOF_PATH, 1)
        },
        {
          id: 'current-incoming-owner-evidence',
          path: CURRENT_INCOMING_OWNER_EVIDENCE_PATH,
          passed: true,
          diskArtifactBinding: docPointerFixtureDiskBinding(CURRENT_INCOMING_OWNER_EVIDENCE_PATH, 2)
        },
        {
          id: 'owner-evidence-operator-readiness',
          path: CURRENT_OPERATOR_READINESS_FINAL_PATH,
          passed: true,
          diskArtifactBinding: docPointerFixtureDiskBinding(CURRENT_OPERATOR_READINESS_FINAL_PATH, 3),
          templateFileBindingDiskCheck: {
            passed: true,
            packetCount: CANONICAL_CONTRACT.length,
            bindingCount: RAW_EVIDENCE_KINDS.length,
            mismatchCount: 0
          },
          operatorExecutionPackRows: operatorExecutionPackRowMirrorFixture()
        },
        {
          id: 'open-gate-contract-sync',
          path: CURRENT_OPEN_GATE_CONTRACT_SYNC_PATH,
          passed: true,
          diskArtifactBinding: docPointerFixtureDiskBinding(CURRENT_OPEN_GATE_CONTRACT_SYNC_PATH, 4),
          currentContract: {
            ...closureState,
            ownerActionCount: OWNER_ACTION_IDS.length,
            rawEvidenceKindCount: RAW_EVIDENCE_KINDS.length,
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
            docPointerPromptCurrentStatusPointerDocumentCount: CURRENT_PROMPT_STATUS_POINTER_DOCUMENT_IDS.length
          },
          selfTestCaseCount: CURRENT_OPEN_GATE_CONTRACT_SYNC_SELF_TEST_CASE_COUNT,
          selfTestFailedCaseCount: 0,
          docPointerSyncMatchesCanonicalContract: true
        },
        {
          id: 'no-window-suite',
          path: CURRENT_NO_WINDOW_SUITE_FINAL_PATH,
          passed: true,
          diskArtifactBinding: docPointerFixtureDiskBinding(CURRENT_NO_WINDOW_SUITE_FINAL_PATH, 5),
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
          operatorReadinessChildCurrent: true,
          docPointerChildCheckedDocumentIdsCurrent: true,
          docPointerChildCheckedArtifactIdsCurrent: true,
          docPointerChildStaleReferenceCountsCurrent: true
        },
        {
          id: 'no-window-command-safety',
          path: CURRENT_NO_WINDOW_COMMAND_SAFETY_PATH,
          passed: true,
          diskArtifactBinding: docPointerFixtureDiskBinding(CURRENT_NO_WINDOW_COMMAND_SAFETY_PATH, 6)
        },
        {
          id: 'readiness-refresh',
          path: CURRENT_READINESS_REFRESH_PATH,
          passed: true,
          diskArtifactBinding: docPointerFixtureDiskBinding(CURRENT_READINESS_REFRESH_PATH, 7)
        },
        {
          id: 'action-dossier',
          path: CURRENT_ACTION_DOSSIER_PATH,
          passed: true,
          diskArtifactBinding: docPointerFixtureDiskBinding(CURRENT_ACTION_DOSSIER_PATH, 8)
        },
        {
          id: 'completion-audit',
          path: CURRENT_COMPLETION_AUDIT_PATH,
          passed: true,
          diskArtifactBinding: docPointerFixtureDiskBinding(CURRENT_COMPLETION_AUDIT_PATH, 9)
        },
        {
          id: 'final-readiness',
          path: CURRENT_FINAL_READINESS_PATH,
          passed: true,
          diskArtifactBinding: docPointerFixtureDiskBinding(CURRENT_FINAL_READINESS_PATH, 10),
          canonicalArtifactFailedSidecarsAbsent: true,
          currentEvidenceDiskArtifactBindingsCurrent: true,
          failedSidecarCount: 0,
          requiresFailedSidecarInspection: false,
          operatorExecutionPackRows: operatorExecutionPackRowMirrorFixture(),
          operatorReadinessGateCurrentEvidence: {
            gateFound: true,
            currentEvidence: operatorReadinessGateTokens.join('; '),
            acceptedSubmissionCount: closureState.acceptedSubmissionCount,
            completionGuardAcceptedSubmissionCount: closureState.acceptedSubmissionCount,
            acceptedSubmissionCountValid: true,
            acceptedSubmissionCountMirrored: true,
            acceptedEvidenceToken: `accepted evidence at ${closureState.acceptedSubmissionCount}`,
            requiredTokens: [...operatorReadinessGateTokens],
            missingTokens: [],
            currentEvidenceMirrorsExecutionPackCounts: true
          },
          topLevelCompletionSummary: {
            ...closureState,
            closedMachineGateCount: CURRENT_CLOSED_MACHINE_GATE_COUNT,
            assertion: true,
            mirrored: true
          }
        }
      ],
      failures: []
    },
    documentValidation: {
      checked: CURRENT_DOC_POINTER_CHECKED_DOCUMENT_IDS.map(id => ({
        id,
        staleCurrentReferenceCount: 0,
        staleDocPointerCountReferenceCount: 0,
        staleEvidenceChainCountReferenceCount: 0,
        passed: true
      })),
      failures: []
    },
    assertions: {
      checkedDocumentCountMatchesContract: true,
      checkedArtifactCountMatchesContract: true,
      promptCurrentStatusPointersCurrent: true,
      finalReadinessSelectsIncomingOwnerEvidence: true,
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
      noWindowSuiteOpenGateContractSyncChildArtifactSelectionCurrent: true,
      noWindowSuiteOpenGateContractSyncChildOwnerReadinessSafePreflightRowsCurrent: true,
      templatePackProofNotClassifiedAsEvidence: true
    },
    selfTest: {
      caseCount: CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT,
      failedCaseCount: 0
    }
  }
}

function baseFixtures() {
  return {
    ownerEvidence: ownerEvidenceFixture(),
    actionDossier: actionDossierFixture(),
    readiness: readinessFixture(),
    completionAudit: completionAuditFixture(),
    commandSafety: commandSafetyFixture(),
    docPointerSync: docPointerSyncFixture()
  }
}

function writeJsonArtifact(artifactRoot, category, fileName, json) {
  const dir = join(artifactRoot, category)
  mkdirSync(dir, { recursive: true })
  const filePath = join(dir, fileName)
  writeFileSync(filePath, `${JSON.stringify(json, null, 2)}\n`, 'utf8')
  return filePath
}

function writeFixtures(artifactRoot, fixtures = baseFixtures()) {
  writeJsonArtifact(artifactRoot, 'r9-owner-evidence-submissions', CURRENT_INCOMING_OWNER_EVIDENCE_FILE_NAME, fixtures.ownerEvidence)
  writeJsonArtifact(artifactRoot, 'r9-open-gate-action-dossier', CURRENT_ACTION_DOSSIER_FILE_NAME, fixtures.actionDossier)
  writeJsonArtifact(artifactRoot, 'r9-open-gates-readiness', CURRENT_READINESS_REFRESH_FILE_NAME, fixtures.readiness)
  writeJsonArtifact(artifactRoot, 'r9-completion-audit', CURRENT_COMPLETION_AUDIT_FILE_NAME, fixtures.completionAudit)
  writeJsonArtifact(artifactRoot, 'r9-no-window-command-safety', CURRENT_NO_WINDOW_COMMAND_SAFETY_FILE_NAME, fixtures.commandSafety)
  writeJsonArtifact(artifactRoot, 'r9-doc-pointer-sync', CURRENT_DOC_POINTER_SYNC_FINAL_FILE_NAME, fixtures.docPointerSync)
}

function withTempArtifactRoot(callback) {
  const tempRoot = mkdtempSync(join(tmpdir(), 'devhub-r9-open-gate-contract-sync-'))
  try {
    const artifactRoot = join(tempRoot, 'artifacts')
    return callback(artifactRoot)
  } finally {
    rmSync(tempRoot, { recursive: true, force: true })
  }
}

function selfTestCase(name, mutate, expectedFailedAssertions) {
  withTempArtifactRoot(artifactRoot => {
    const fixtures = baseFixtures()
    const sourceOptions = fakeSources()
    const options = {
      sourceOptions,
      artifactOptions: { artifactRoot },
      noWindowSuiteSourceMatches: true
    }
    mutate({ fixtures, options })
    writeFixtures(artifactRoot, fixtures)
    const previousBootstrap = process.env.DEVHUB_R9_FINAL_READINESS_REFRESH_IN_PROGRESS
    delete process.env.DEVHUB_R9_FINAL_READINESS_REFRESH_IN_PROGRESS
    let report
    try {
      report = buildReport(options)
    } finally {
      if (previousBootstrap === undefined) delete process.env.DEVHUB_R9_FINAL_READINESS_REFRESH_IN_PROGRESS
      else process.env.DEVHUB_R9_FINAL_READINESS_REFRESH_IN_PROGRESS = previousBootstrap
    }
    assert.equal(report.allPassed, false, `${name} should fail contract sync`)
    for (const assertionName of expectedFailedAssertions) {
      assert.equal(report.assertions[assertionName], false, `${name} should fail ${assertionName}`)
    }
  })
  return { name, expectedFailedAssertions }
}

function runSelfTest({ quiet = false } = {}) {
  const cases = []
  withTempArtifactRoot(artifactRoot => {
    writeFixtures(artifactRoot)
    const failedDocPointerSync = docPointerSyncFixture()
    failedDocPointerSync.allPassed = false
    const failedSidecarPath = writeJsonArtifact(
      artifactRoot,
      'r9-doc-pointer-sync',
      CURRENT_DOC_POINTER_SYNC_FINAL_FILE_NAME.replace(/\.json$/u, '.failed-2026-06-18T00-01-00-000Z.json'),
      failedDocPointerSync
    )
    utimesSync(failedSidecarPath, new Date('2026-06-18T00:01:00.000Z'), new Date('2026-06-18T00:01:00.000Z'))
    const report = buildReport({
      sourceOptions: fakeSources(),
      artifactOptions: { artifactRoot },
      noWindowSuiteSourceMatches: true
    })
    assert.equal(report.allPassed, true, 'base contract-sync fixture should pass')
    assert.equal(report.artifactValidation.checked.docPointerSync.fileName, CURRENT_DOC_POINTER_SYNC_FINAL_FILE_NAME)
    assert.equal(
      report.artifactValidation.checked.docPointerSync.keyFields.ownerEvidenceOperatorReadinessRow.path,
      CURRENT_OPERATOR_READINESS_FINAL_PATH
    )
    assert.equal(report.artifactValidation.checked.docPointerSync.keyFields.ownerEvidenceOperatorReadinessRow.passed, true)
    assert.equal(report.artifactValidation.checked.docPointerSync.keyFields.ownerEvidenceOperatorReadinessRow.templateBindingsCurrent, true)
    assert.equal(
      report.artifactValidation.checked.docPointerSync.keyFields.ownerEvidenceOperatorReadinessRow.templateFileBindingDiskCheck.packetCount,
      CANONICAL_CONTRACT.length
    )
    assert.equal(
      report.artifactValidation.checked.docPointerSync.keyFields.ownerEvidenceOperatorReadinessRow.templateFileBindingDiskCheck.bindingCount,
      RAW_EVIDENCE_KINDS.length
    )
    assert.equal(
      report.artifactValidation.checked.docPointerSync.keyFields.ownerEvidenceOperatorReadinessRow.templateFileBindingDiskCheck.mismatchCount,
      0
    )
    assert.equal(
      report.artifactValidation.checked.docPointerSync.keyFields.ownerEvidenceOperatorReadinessRow.operatorExecutionPackRowsMirrored,
      true
    )
    assert.equal(
      report.artifactValidation.checked.docPointerSync.keyFields.ownerEvidenceOperatorReadinessRow.operatorExecutionPackRows.rowCount,
      CANONICAL_CONTRACT.length
    )
    assert.equal(
      report.artifactValidation.checked.docPointerSync.keyFields.ownerEvidenceOperatorReadinessRow.operatorExecutionPackRows.plannedFileNameCount,
      CURRENT_OPERATOR_EXECUTION_PACK_PLANNED_FILE_NAME_COUNT
    )
    assert.equal(
      report.artifactValidation.checked.docPointerSync.keyFields.ownerEvidenceOperatorReadinessRow.operatorExecutionPackRows.totalSemanticRuleCount,
      CURRENT_OPERATOR_EXECUTION_PACK_SEMANTIC_RULE_COUNT
    )
    assert.equal(
      report.artifactValidation.checked.docPointerSync.keyFields.ownerEvidenceOperatorReadinessRow.operatorExecutionPackRows.closureReviewDecisionFileNameCount,
      CANONICAL_CONTRACT.length
    )
    assert.equal(
      report.artifactValidation.checked.docPointerSync.keyFields.ownerEvidenceOperatorReadinessRow.operatorExecutionPackRows.uniqueClosureReviewDecisionFileNameCount,
      CANONICAL_CONTRACT.length
    )
    assert.equal(
      report.artifactValidation.checked.docPointerSync.keyFields.ownerEvidenceOperatorReadinessRow.operatorExecutionPackRows.allRowsHaveCurrentDefaultForbiddenCommandIdentities,
      true
    )
    assert.equal(
      report.artifactValidation.checked.docPointerSync.keyFields.ownerEvidenceOperatorReadinessRow.operatorExecutionPackRows.allRowsHaveCurrentClosureReviewDecisionFileNames,
      true
    )
    assert.equal(
      report.artifactValidation.checked.docPointerSync.keyFields.noWindowSuiteRow.path,
      CURRENT_NO_WINDOW_SUITE_FINAL_PATH
    )
    assert.equal(report.artifactValidation.checked.docPointerSync.keyFields.noWindowSuiteRow.passed, true)
    assert.equal(
      report.artifactValidation.checked.docPointerSync.keyFields.noWindowSuiteRow.allRequiredChildFreshnessFieldsPresent,
      true
    )
    assert.equal(
      report.artifactValidation.checked.docPointerSync.keyFields.noWindowSuiteRow
        .childFreshness.docPointerChildCheckedArtifactIdsCurrent,
      true
    )
    assert.equal(
      report.artifactValidation.checked.docPointerSync.keyFields.noWindowSuiteRow
        .childFreshness.successWorkspaceCleanupSafe,
      true
    )
    assert.equal(
      report.artifactValidation.checked.docPointerSync.keyFields.noWindowSuiteRow
        .childFreshness.childArtifactRetentionSemanticsCurrent,
      true
    )
    assert.equal(
      report.artifactValidation.checked.docPointerSync.keyFields.noWindowSuiteRow
        .temporaryWorkspaceCleanupCleaned,
      true
    )
    assert.equal(
      report.artifactValidation.checked.docPointerSync.keyFields.noWindowSuiteRow
        .openGateContractSyncChildOwnerReadinessSafePreflightProofCount,
      REQUIRED_NO_WINDOW_REPEAT_COUNT
    )
    assert.equal(
      report.artifactValidation.checked.docPointerSync.keyFields.noWindowSuiteRow
        .openGateContractSyncChildOwnerReadinessSafePreflightRowCount,
      REQUIRED_NO_WINDOW_REPEAT_COUNT
    )
    assert.equal(
      report.artifactValidation.checked.docPointerSync.keyFields.noWindowSuiteRow.current,
      true
    )
    assert.equal(report.artifactValidation.checked.ownerEvidence.fileName, CURRENT_INCOMING_OWNER_EVIDENCE_FILE_NAME)
    assert.equal(report.artifactValidation.checked.commandSafety.fileName, CURRENT_NO_WINDOW_COMMAND_SAFETY_FILE_NAME)
    assert.equal(report.artifactValidation.checked.actionDossier.fileName, CURRENT_ACTION_DOSSIER_FILE_NAME)
    assert.equal(report.artifactValidation.checked.readiness.fileName, CURRENT_READINESS_REFRESH_FILE_NAME)
    assert.equal(report.artifactValidation.checked.completionAudit.fileName, CURRENT_COMPLETION_AUDIT_FILE_NAME)
    assert.equal(report.currentContract.openGateCount, 7)
    assert.equal(report.currentContract.ownerActionCount, 7)
    assert.equal(report.currentContract.rawEvidenceKindCount, 8)
    assert.equal(report.currentContract.closedMachineGateCount, CURRENT_CLOSED_MACHINE_GATE_COUNT)
    assert.equal(report.currentContract.docPointerCheckedDocumentCount, CURRENT_DOC_POINTER_CHECKED_DOCUMENT_COUNT)
    assert.deepEqual(report.currentContract.docPointerCheckedDocumentIds, CURRENT_DOC_POINTER_CHECKED_DOCUMENT_IDS)
    assert.equal(report.currentContract.docPointerCheckedArtifactCount, CURRENT_DOC_POINTER_CHECKED_ARTIFACT_COUNT)
    assert.deepEqual(report.currentContract.docPointerCheckedArtifactIds, CURRENT_DOC_POINTER_CHECKED_ARTIFACT_IDS)
    assert.equal(report.currentContract.docPointerPromptCurrentStatusPointersCurrent, true)
    assert.deepEqual(
      report.currentContract.docPointerPromptCurrentStatusPointerDocumentIds,
      CURRENT_PROMPT_STATUS_POINTER_DOCUMENT_IDS
    )
    assert.equal(
      report.currentContract.docPointerPromptCurrentStatusPointerDocumentCount,
      CURRENT_PROMPT_STATUS_POINTER_DOCUMENT_IDS.length
    )
    assert.equal(report.currentContract.allRequiredKindsSubmittedOwnerActionCount, 0)
    assert.deepEqual(report.currentContract.allRequiredKindsSubmittedOwnerActionIds, [])
    assert.equal(report.currentContract.missingOwnerActionCount, 7)
    assert.deepEqual(report.currentContract.missingOwnerActionIds, OWNER_ACTION_IDS)
    assert.equal(report.assertions.docPointerSyncMatchesCanonicalContract, true)
    assert.equal(report.assertions.docPointerSyncPromptCurrentStatusPointersCurrent, true)
    assert.equal(
      report.artifactValidation.checked.docPointerSync.keyFields.promptCurrentStatusPointersCurrent,
      true
    )
    assert.deepEqual(
      report.artifactValidation.checked.docPointerSync.keyFields.promptCurrentStatusPointerDocumentIds,
      CURRENT_PROMPT_STATUS_POINTER_DOCUMENT_IDS
    )
    assert.equal(
      report.artifactValidation.checked.docPointerSync.keyFields.promptCurrentStatusPointerDocumentCount,
      CURRENT_PROMPT_STATUS_POINTER_DOCUMENT_IDS.length
    )
    assert.equal(report.currentContract.docPointerSelfTestCaseCount, CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT)
    const closedGateId = 'bench:p4.2-b:acceptance'
    const closedOwnerActionId = 'R9-ACTION-CLAUDE-COMPLETION-THEN-30MIN-ORACLE'
    const closedState = {
      openGateCount: OPEN_GATE_IDS.length - 1,
      openGateIds: OPEN_GATE_IDS.filter(gateId => gateId !== closedGateId),
      readyToClaimR9Complete: false,
      acceptedSubmissionCount: 2,
      schemaAcceptedSubmissionCount: 2,
      blockedSubmissionCount: 0,
      reviewRejectedSubmissionCount: 0,
      rejectedSubmissionCount: 0,
      allRequiredKindsSubmittedOwnerActionCount: 1,
      allRequiredKindsSubmittedOwnerActionIds: [closedOwnerActionId],
      missingOwnerActionCount: OWNER_ACTION_IDS.length - 1,
      missingOwnerActionIds: OWNER_ACTION_IDS.filter(ownerActionId => ownerActionId !== closedOwnerActionId),
      closureReadyOwnerActionCount: 1,
      closureReadyOwnerActionIds: [closedOwnerActionId],
      closureReadyGateCount: 1,
      closureReadyGateIds: [closedGateId]
    }
    const closedReadinessFixture = readinessFixture()
    Object.assign(closedReadinessFixture.completionGuard, closedState)
    closedReadinessFixture.gates.find(gate => gate.id === closedGateId).productGateClosed = true
    assert.equal(
      readinessMatches(closedReadinessFixture, closedState),
      true,
      'readiness contract must accept one independently approved product-gate closure'
    )
    const closedCompletionAuditFixture = completionAuditFixture()
    Object.assign(closedCompletionAuditFixture.latestLedger.completionGuard, closedState)
    closedCompletionAuditFixture.audit.requiredOpenGateIds = closedState.openGateIds
    closedCompletionAuditFixture.audit.actionIdsFromDossier = closedState.openGateIds
    assert.equal(
      completionAuditMatches(closedCompletionAuditFixture, closedState),
      true,
      'completion-audit contract must accept the same closure-derived open-gate set'
    )
    const wrongDocIdFixture = docPointerSyncFixture()
    wrongDocIdFixture.documentValidation.checked[0].id = 'wrong-doc-pointer-id'
    assert.equal(
      docPointerSyncMatches(wrongDocIdFixture),
      false,
      'doc-pointer contract must reject a wrong checked document id even when the checked count remains 14'
    )
    const wrongArtifactIdFixture = docPointerSyncFixture()
    wrongArtifactIdFixture.artifactValidation.checked[0].id = 'wrong-artifact-id'
    assert.equal(
      docPointerSyncMatches(wrongArtifactIdFixture),
      false,
      'doc-pointer contract must reject a wrong checked artifact id even when the checked count remains 11'
    )
    const missingDiskBindingFixture = docPointerSyncFixture()
    delete missingDiskBindingFixture.artifactValidation.checked
      .find(row => row.id === 'final-readiness')
      .diskArtifactBinding
    assert.equal(
      docPointerSyncMatches(missingDiskBindingFixture),
      false,
      'doc-pointer contract must reject checked artifact rows without disk artifact bindings'
    )
    const missingPromptStatusAssertionFixture = docPointerSyncFixture()
    delete missingPromptStatusAssertionFixture.assertions.promptCurrentStatusPointersCurrent
    assert.equal(
      docPointerSyncMatches(missingPromptStatusAssertionFixture),
      false,
      'doc-pointer contract must reject artifacts without the prompt current-status assertion'
    )
    const wrongPromptStatusDocumentIdsFixture = docPointerSyncFixture()
    wrongPromptStatusDocumentIdsFixture.promptCurrentStatusPointers.checkedDocumentIds = ['master-prd', 'task-prd']
    assert.equal(
      docPointerSyncMatches(wrongPromptStatusDocumentIdsFixture),
      false,
      'doc-pointer contract must reject prompt current-status assertions with non-canonical document ids'
    )
    const newerThanFixtureMtime = new Date(Date.now() + 60_000)

    const pollutedCommandSafetyPath = writeJsonArtifact(
      artifactRoot,
      'r9-no-window-command-safety',
      '2026-06-20T00-00-00-000Z-r9-no-window-command-safety.json',
      commandSafetyFixture()
    )
    utimesSync(
      pollutedCommandSafetyPath,
      newerThanFixtureMtime,
      newerThanFixtureMtime
    )
    const pollutedReport = buildReport({
      sourceOptions: fakeSources(),
      artifactOptions: { artifactRoot },
      noWindowSuiteSourceMatches: true
    })
    assert.equal(pollutedReport.allPassed, true, 'newer non-canonical command-safety artifact must not displace canonical current evidence')
    assert.equal(pollutedReport.assertions.noWindowCommandSafetyKnowsContractSync, true)
    assert.equal(
      pollutedReport.artifactValidation.checked.commandSafety.fileName,
      CURRENT_NO_WINDOW_COMMAND_SAFETY_FILE_NAME
    )
    rmSync(pollutedCommandSafetyPath, { force: true })
    const staleCommandSafetyFixture = commandSafetyFixture()
    staleCommandSafetyFixture.selfTest.caseCount = CURRENT_COMMAND_SAFETY_SELF_TEST_CASE_COUNT - 1
    assert.equal(
      commandSafetyMatches(staleCommandSafetyFixture, { fileName: CURRENT_NO_WINDOW_COMMAND_SAFETY_FILE_NAME }),
      false,
      'command-safety contract must reject stale self-test case counts'
    )

    const pollutedOwnerEvidencePath = writeJsonArtifact(
      artifactRoot,
      'r9-owner-evidence-submissions',
      '2026-06-20T00-00-00-000Z-r9-owner-evidence-submissions.json',
      ownerEvidenceFixture()
    )
    utimesSync(
      pollutedOwnerEvidencePath,
      newerThanFixtureMtime,
      newerThanFixtureMtime
    )
    const pollutedOwnerEvidenceReport = buildReport({
      sourceOptions: fakeSources(),
      artifactOptions: { artifactRoot },
      noWindowSuiteSourceMatches: true
    })
    assert.equal(pollutedOwnerEvidenceReport.allPassed, true, 'newer non-canonical owner-evidence artifact must not displace canonical current evidence')
    assert.equal(pollutedOwnerEvidenceReport.assertions.ownerEvidenceCoverageMatchesCanonicalContract, true)
    assert.equal(
      pollutedOwnerEvidenceReport.artifactValidation.checked.ownerEvidence.fileName,
      CURRENT_INCOMING_OWNER_EVIDENCE_FILE_NAME
    )
    rmSync(pollutedOwnerEvidencePath, { force: true })

    const canonicalPollutionCases = [
      {
        category: 'r9-open-gate-action-dossier',
        fileName: '2026-06-20T00-00-00-000Z-r9-open-gate-action-dossier.json',
        json: actionDossierFixture(),
        assertionName: 'actionDossierMatchesCanonicalContract',
        checkedKey: 'actionDossier'
      },
      {
        category: 'r9-completion-audit',
        fileName: '2026-06-20T00-00-00-000Z-r9-completion-audit.json',
        json: completionAuditFixture(),
        assertionName: 'completionAuditMatchesCanonicalContract',
        checkedKey: 'completionAudit'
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
      const pollutedArtifactReport = buildReport({
        sourceOptions: fakeSources(),
        artifactOptions: { artifactRoot },
        noWindowSuiteSourceMatches: true
      })
      assert.equal(pollutedArtifactReport.allPassed, true, `newer non-canonical ${pollutionCase.category} artifact must not displace canonical current evidence`)
      assert.equal(pollutedArtifactReport.assertions[pollutionCase.assertionName], true)
      const expectedFileName = pollutionCase.checkedKey === 'actionDossier'
        ? CURRENT_ACTION_DOSSIER_FILE_NAME
        : CURRENT_COMPLETION_AUDIT_FILE_NAME
      assert.equal(pollutedArtifactReport.artifactValidation.checked[pollutionCase.checkedKey].fileName, expectedFileName)
      rmSync(pollutedArtifactPath, { force: true })
    }

    const newerReadinessArtifacts = [
      '2026-06-20T00-00-00-000Z-r9-open-gates-readiness.json',
      CURRENT_FINAL_READINESS_PATH.split('/').pop()
    ].map(fileName => {
      const artifactPath = writeJsonArtifact(
        artifactRoot,
        'r9-open-gates-readiness',
        fileName,
        readinessFixture()
      )
      utimesSync(
        artifactPath,
        newerThanFixtureMtime,
        newerThanFixtureMtime
      )
      return artifactPath
    })
    const readinessFilteredReport = buildReport({
      sourceOptions: fakeSources(),
      artifactOptions: { artifactRoot },
      noWindowSuiteSourceMatches: true
    })
    assert.equal(readinessFilteredReport.allPassed, true, 'newer final and non-canonical readiness artifacts must not replace the refresh ledger')
    assert.equal(readinessFilteredReport.artifactValidation.checked.readiness.fileName, CURRENT_READINESS_REFRESH_FILE_NAME)
    for (const artifactPath of newerReadinessArtifacts) {
      rmSync(artifactPath, { force: true })
    }
  })
  withTempArtifactRoot(artifactRoot => {
    const fixtures = baseFixtures()
    fixtures.readiness.allPassed = false
    fixtures.readiness.assertions.docPointerSyncGuardPassed = false
    writeFixtures(artifactRoot, fixtures)
    const previousBootstrap = process.env.DEVHUB_R9_FINAL_READINESS_REFRESH_IN_PROGRESS
    process.env.DEVHUB_R9_FINAL_READINESS_REFRESH_IN_PROGRESS = '1'
    try {
      const report = buildReport({
        sourceOptions: fakeSources(),
        artifactOptions: {
          artifactRoot,
          reportPath: canonicalOpenGateContractSyncReportPath(artifactRoot)
        },
        noWindowSuiteSourceMatches: true
      })
      assert.equal(report.allPassed, true, 'final-readiness refresh bootstrap should accept doc-pointer-only in-progress failure')
      assert.equal(report.artifactValidation.checked.readiness.finalReadinessRefreshBootstrap, true)
    } finally {
      if (previousBootstrap === undefined) delete process.env.DEVHUB_R9_FINAL_READINESS_REFRESH_IN_PROGRESS
      else process.env.DEVHUB_R9_FINAL_READINESS_REFRESH_IN_PROGRESS = previousBootstrap
    }
  })
  withTempArtifactRoot(artifactRoot => {
    const fixtures = baseFixtures()
    fixtures.docPointerSync.allPassed = false
    delete fixtures.docPointerSync.checkedDocuments
    delete fixtures.docPointerSync.checkedArtifacts
    delete fixtures.docPointerSync.assertions.checkedDocumentCountMatchesContract
    delete fixtures.docPointerSync.assertions.checkedArtifactCountMatchesContract
    const contractRow = fixtures.docPointerSync.artifactValidation.checked.find(row => row.id === 'open-gate-contract-sync')
    contractRow.passed = false
    fixtures.docPointerSync.artifactValidation.failures = [
      {
        id: 'open-gate-contract-sync',
        message: 'allPassed must be true',
        path: 'allPassed',
        actual: false,
        expected: true
      }
    ]
    writeFixtures(artifactRoot, fixtures)
    const previousBootstrap = process.env.DEVHUB_R9_DOC_POINTER_SYNC_REFRESH_IN_PROGRESS
    process.env.DEVHUB_R9_DOC_POINTER_SYNC_REFRESH_IN_PROGRESS = '1'
    try {
      const report = buildReport({
        sourceOptions: fakeSources(),
        artifactOptions: {
          artifactRoot,
          reportPath: canonicalOpenGateContractSyncReportPath(artifactRoot)
        },
        noWindowSuiteSourceMatches: true
      })
      assert.equal(report.allPassed, true, 'doc-pointer refresh bootstrap should accept contract-sync-only in-progress failure')
      assert.equal(report.artifactValidation.checked.docPointerSync.allPassed, true)
      assert.equal(report.artifactValidation.checked.docPointerSync.docPointerSyncRefreshBootstrap, true)

      const nonCanonicalReport = buildReport({
        sourceOptions: fakeSources(),
        artifactOptions: {
          artifactRoot,
          reportPath: join(artifactRoot, 'r9-open-gate-contract-sync', 'temporary-bootstrap-check.json')
        },
        noWindowSuiteSourceMatches: true
      })
      assert.equal(nonCanonicalReport.allPassed, false, 'doc-pointer refresh bootstrap must reject non-canonical contract-sync report paths')
      assert.equal(nonCanonicalReport.artifactValidation.checked.docPointerSync.allPassed, false)

      const previousSuiteReportPath = process.env.DEVHUB_R9_NO_WINDOW_SUITE_REPORT_PATH
      process.env.DEVHUB_R9_NO_WINDOW_SUITE_REPORT_PATH = CURRENT_NO_WINDOW_SUITE_FINAL_PATH
      try {
        const suiteChildReport = buildReport({
          sourceOptions: fakeSources(),
          artifactOptions: {
            artifactRoot,
            reportPath: join(
              rootDir,
              'artifacts',
              'r9-no-window-proof-suite',
              '2026-06-09-r9-no-window-proof-suite-open-gate-contract-sync-10x-child',
              'round-01',
              'r9-open-gate-contract-sync.json'
            )
          },
          noWindowSuiteSourceMatches: true
        })
        assert.equal(suiteChildReport.allPassed, true, 'doc-pointer refresh bootstrap should accept canonical no-window suite child report paths')
        assert.equal(suiteChildReport.artifactValidation.checked.docPointerSync.docPointerSyncRefreshBootstrap, true)
      } finally {
        if (previousSuiteReportPath === undefined) delete process.env.DEVHUB_R9_NO_WINDOW_SUITE_REPORT_PATH
        else process.env.DEVHUB_R9_NO_WINDOW_SUITE_REPORT_PATH = previousSuiteReportPath
      }
    } finally {
      if (previousBootstrap === undefined) delete process.env.DEVHUB_R9_DOC_POINTER_SYNC_REFRESH_IN_PROGRESS
      else process.env.DEVHUB_R9_DOC_POINTER_SYNC_REFRESH_IN_PROGRESS = previousBootstrap
    }
  })
  withTempArtifactRoot(artifactRoot => {
    const fixtures = baseFixtures()
    fixtures.docPointerSync.allPassed = true
    fixtures.docPointerSync.assertions.noWindowSuiteDocPointerChildStaleReferenceCountsCurrent = false
    fixtures.docPointerSync.assertions.noWindowSuiteOpenGateContractSyncChildArtifactSelectionCurrent = false
    for (const [id] of CURRENT_DOC_POINTER_REFRESH_DEFERRED_ARTIFACT_ROWS) {
      const row = fixtures.docPointerSync.artifactValidation.checked.find(candidate => candidate.id === id)
      row.passed = true
      row.docPointerSyncRefreshBootstrap = true
      row.artifactValidationDeferredUntilStrictStandalone = true
      delete row.currentContract
      delete row.docPointerChildStaleReferenceCountsCurrent
      delete row.openGateContractSyncChildArtifactSelectionCurrent
      delete row.canonicalArtifactFailedSidecarsAbsent
      delete row.failedSidecarCount
      delete row.requiresFailedSidecarInspection
      delete row.operatorExecutionPackRows
      delete row.operatorReadinessGateCurrentEvidence
    }
    writeFixtures(artifactRoot, fixtures)
    const strictReport = buildReport({
      sourceOptions: fakeSources(),
      artifactOptions: { artifactRoot },
      noWindowSuiteSourceMatches: true
    })
    assert.equal(strictReport.allPassed, false, 'strict contract-sync must reject doc-pointer deferred refresh rows')
    const previousBootstrap = process.env.DEVHUB_R9_DOC_POINTER_SYNC_REFRESH_IN_PROGRESS
    process.env.DEVHUB_R9_DOC_POINTER_SYNC_REFRESH_IN_PROGRESS = '1'
    try {
      const report = buildReport({
        sourceOptions: fakeSources(),
        artifactOptions: {
          artifactRoot,
          reportPath: canonicalOpenGateContractSyncReportPath(artifactRoot)
        },
        noWindowSuiteSourceMatches: true
      })
      assert.equal(report.allPassed, true, 'doc-pointer refresh bootstrap should accept allPassed deferred rows')
      assert.equal(report.artifactValidation.checked.docPointerSync.allPassed, true)
      assert.equal(report.artifactValidation.checked.docPointerSync.docPointerSyncRefreshBootstrap, true)
    } finally {
      if (previousBootstrap === undefined) delete process.env.DEVHUB_R9_DOC_POINTER_SYNC_REFRESH_IN_PROGRESS
      else process.env.DEVHUB_R9_DOC_POINTER_SYNC_REFRESH_IN_PROGRESS = previousBootstrap
    }
  })
  withTempArtifactRoot(artifactRoot => {
    const fixtures = baseFixtures()
    fixtures.docPointerSync.allPassed = false
    fixtures.docPointerSync.assertions.noWindowSuiteDocPointerChildStaleReferenceCountsCurrent = false
    const suiteRow = fixtures.docPointerSync.artifactValidation.checked.find(row => row.id === 'no-window-suite')
    const contractRow = fixtures.docPointerSync.artifactValidation.checked.find(row => row.id === 'open-gate-contract-sync')
    suiteRow.passed = false
    suiteRow.openGateContractSyncChildCurrent = false
    contractRow.passed = false
    fixtures.docPointerSync.artifactValidation.failures = [
      {
        id: 'open-gate-contract-sync',
        message: 'allPassed must be true',
        path: 'allPassed',
        actual: false,
        expected: true
      },
      {
        id: 'no-window-suite',
        message: 'no-window suite must run r9-open-gate-contract-sync with the current child report',
        expectedCaseCount: CURRENT_OPEN_GATE_CONTRACT_SYNC_SELF_TEST_CASE_COUNT
      }
    ]
    writeFixtures(artifactRoot, fixtures)
    const previousBootstrap = process.env.DEVHUB_R9_DOC_POINTER_SYNC_REFRESH_IN_PROGRESS
    process.env.DEVHUB_R9_DOC_POINTER_SYNC_REFRESH_IN_PROGRESS = '1'
    try {
      const report = buildReport({
        sourceOptions: fakeSources(),
        artifactOptions: {
          artifactRoot,
          reportPath: canonicalOpenGateContractSyncReportPath(artifactRoot)
        },
        noWindowSuiteSourceMatches: true
      })
      assert.equal(report.allPassed, true, 'doc-pointer refresh bootstrap should accept combined contract-sync and suite in-progress failures')
      assert.equal(report.artifactValidation.checked.docPointerSync.allPassed, true)
      assert.equal(report.artifactValidation.checked.docPointerSync.docPointerSyncRefreshBootstrap, true)
    } finally {
      if (previousBootstrap === undefined) delete process.env.DEVHUB_R9_DOC_POINTER_SYNC_REFRESH_IN_PROGRESS
      else process.env.DEVHUB_R9_DOC_POINTER_SYNC_REFRESH_IN_PROGRESS = previousBootstrap
    }
  })
  withTempArtifactRoot(artifactRoot => {
    const fixtures = baseFixtures()
    fixtures.docPointerSync.assertions.noWindowSuiteDocPointerChildStaleReferenceCountsCurrent = false
    const suiteRow = fixtures.docPointerSync.artifactValidation.checked.find(row => row.id === 'no-window-suite')
    const finalReadinessRow = fixtures.docPointerSync.artifactValidation.checked.find(row => row.id === 'final-readiness')
    suiteRow.inProgressBootstrap = true
    suiteRow.sourceProofCount = REQUIRED_NO_WINDOW_PROOF_COUNT_PER_ROUND
    suiteRow.sourceProofIds = [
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
      REQUIRED_OPERATOR_READINESS_PROOF_ID,
      REQUIRED_NO_WINDOW_PROOF_ID,
      REQUIRED_DOC_POINTER_SYNC_PROOF_ID
    ]
    delete suiteRow.docPointerChildStaleReferenceCountsCurrent
    delete suiteRow.actionDossierChildCurrent
    delete suiteRow.completionAuditChildCurrent
    delete suiteRow.openGateContractSyncChildCurrent
    delete suiteRow.ownerEvidenceSubmissionsChildCurrent
    delete suiteRow.operatorReadinessChildCurrent
    finalReadinessRow.inProgressBootstrap = true
    finalReadinessRow.artifactValidationDeferredUntilStandalone = true
    delete finalReadinessRow.canonicalArtifactFailedSidecarsAbsent
    delete finalReadinessRow.failedSidecarCount
    delete finalReadinessRow.requiresFailedSidecarInspection
    writeFixtures(artifactRoot, fixtures)
    const strictReport = buildReport({
      sourceOptions: fakeSources(),
      artifactOptions: { artifactRoot },
      noWindowSuiteSourceMatches: true
    })
    assert.equal(strictReport.allPassed, false, 'strict contract-sync must reject deferred final-readiness hygiene row')
    assert.equal(strictReport.artifactValidation.checked.docPointerSync.allPassed, false)
    const previousBootstrap = process.env.DEVHUB_R9_DOC_POINTER_SYNC_REFRESH_IN_PROGRESS
    process.env.DEVHUB_R9_DOC_POINTER_SYNC_REFRESH_IN_PROGRESS = '1'
    try {
      const report = buildReport({
        sourceOptions: fakeSources(),
        artifactOptions: {
          artifactRoot,
          reportPath: canonicalOpenGateContractSyncReportPath(artifactRoot)
        },
        noWindowSuiteSourceMatches: true
      })
      assert.equal(report.allPassed, true, 'doc-pointer refresh bootstrap should accept deferred final-readiness hygiene row')
      assert.equal(report.artifactValidation.checked.docPointerSync.allPassed, true)
    } finally {
      if (previousBootstrap === undefined) delete process.env.DEVHUB_R9_DOC_POINTER_SYNC_REFRESH_IN_PROGRESS
      else process.env.DEVHUB_R9_DOC_POINTER_SYNC_REFRESH_IN_PROGRESS = previousBootstrap
    }
  })
  withTempArtifactRoot(artifactRoot => {
    const fixtures = baseFixtures()
    fixtures.docPointerSync.assertions.noWindowSuiteDocPointerChildStaleReferenceCountsCurrent = false
    const suiteRow = fixtures.docPointerSync.artifactValidation.checked.find(row => row.id === 'no-window-suite')
    suiteRow.inProgressBootstrap = true
    suiteRow.sourceProofCount = REQUIRED_NO_WINDOW_PROOF_COUNT_PER_ROUND
    suiteRow.sourceProofIds = [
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
      REQUIRED_OPERATOR_READINESS_PROOF_ID,
      REQUIRED_NO_WINDOW_PROOF_ID,
      REQUIRED_DOC_POINTER_SYNC_PROOF_ID
    ]
    delete suiteRow.docPointerChildStaleReferenceCountsCurrent
    delete suiteRow.actionDossierChildCurrent
    delete suiteRow.completionAuditChildCurrent
    delete suiteRow.openGateContractSyncChildCurrent
    delete suiteRow.ownerEvidenceSubmissionsChildCurrent
    delete suiteRow.operatorReadinessChildCurrent
    const contractSyncRow = fixtures.docPointerSync.artifactValidation.checked.find(row => row.id === 'open-gate-contract-sync')
    contractSyncRow.passed = true
    contractSyncRow.inProgressBootstrap = true
    contractSyncRow.artifactValidationDeferredUntilStandalone = true
    delete contractSyncRow.currentContract
    delete contractSyncRow.selfTestCaseCount
    delete contractSyncRow.selfTestFailedCaseCount
    delete contractSyncRow.docPointerSyncMatchesCanonicalContract
    writeFixtures(artifactRoot, fixtures)
    const previousBootstrap = process.env.DEVHUB_R9_DOC_POINTER_SYNC_REFRESH_IN_PROGRESS
    const previousSuiteReportPath = process.env.DEVHUB_R9_NO_WINDOW_SUITE_REPORT_PATH
    process.env.DEVHUB_R9_DOC_POINTER_SYNC_REFRESH_IN_PROGRESS = '1'
    process.env.DEVHUB_R9_NO_WINDOW_SUITE_REPORT_PATH = CURRENT_NO_WINDOW_SUITE_FINAL_PATH
    try {
      const report = buildReport({
        sourceOptions: fakeSources(),
        artifactOptions: {
          artifactRoot,
          reportPath: join(
            rootDir,
            'artifacts',
            'r9-no-window-proof-suite',
            '2026-06-09-r9-no-window-proof-suite-open-gate-contract-sync-10x-child',
            'round-01',
            'r9-open-gate-contract-sync.json'
          )
        },
        noWindowSuiteSourceMatches: true
      })
      assert.equal(report.allPassed, true, 'doc-pointer refresh bootstrap should accept canonical in-progress no-window suite row')
      assert.equal(report.artifactValidation.checked.docPointerSync.allPassed, true)
    } finally {
      if (previousBootstrap === undefined) delete process.env.DEVHUB_R9_DOC_POINTER_SYNC_REFRESH_IN_PROGRESS
      else process.env.DEVHUB_R9_DOC_POINTER_SYNC_REFRESH_IN_PROGRESS = previousBootstrap
      if (previousSuiteReportPath === undefined) delete process.env.DEVHUB_R9_NO_WINDOW_SUITE_REPORT_PATH
      else process.env.DEVHUB_R9_NO_WINDOW_SUITE_REPORT_PATH = previousSuiteReportPath
    }
  })
  cases.push({ name: 'base contract-sync fixture passes', expectedFailedAssertions: [] })

  cases.push(selfTestCase('source token drift is rejected', ({ options }) => {
    options.sourceOptions = fakeSources({ omitToken: 'R9-ACTION-PDH-NATURALLY-AFFECTED-HOST' })
  }, ['sourceContractTokensPresent']))

  cases.push(selfTestCase('owner evidence wrong gate mapping is rejected', ({ fixtures }) => {
    fixtures.ownerEvidence.coverageMatrix[0].gateId = 'ASSERT_UNKNOWN_GATE'
  }, ['ownerEvidenceCoverageMatchesCanonicalContract', 'ownerEvidenceDoesNotCloseProductGates']))

  cases.push(selfTestCase('owner evidence environment flag drift is rejected', ({ fixtures }) => {
    fixtures.ownerEvidence.coverageMatrix[0].environmentRequirements.administrator = false
  }, ['ownerEvidenceCoverageMatchesCanonicalContract', 'ownerEvidenceDoesNotCloseProductGates']))

  cases.push(selfTestCase('owner evidence observation keys drift is rejected', ({ fixtures }) => {
    fixtures.ownerEvidence.coverageMatrix[1].requiredObservationKeysByKind['claude-direct-completion'] = ['completionObserved']
  }, ['ownerEvidenceCoverageMatchesCanonicalContract', 'ownerEvidenceDoesNotCloseProductGates']))

  cases.push(selfTestCase('owner evidence current revision assertion drift is rejected', ({ fixtures }) => {
    fixtures.ownerEvidence.assertions.acceptedSubmissionsMatchCurrentRevision = false
    fixtures.ownerEvidence.assertions.incomingReadmeCurrentRevisionGuidanceCurrent = false
    fixtures.ownerEvidence.incomingReadmeCurrentRevisionGuidanceContract.passed = false
    fixtures.ownerEvidence.assertions.incomingReadmeReviewStatusGuidanceCurrent = false
    fixtures.ownerEvidence.incomingReadmeReviewStatusGuidanceContract.passed = false
  }, ['ownerEvidenceCoverageMatchesCanonicalContract', 'ownerEvidenceDoesNotCloseProductGates']))

  cases.push(selfTestCase('owner evidence template placeholder assertion drift is rejected', ({ fixtures }) => {
    fixtures.ownerEvidence.assertions.acceptedSubmissionsHaveNoTemplatePlaceholders = false
  }, ['ownerEvidenceCoverageMatchesCanonicalContract', 'ownerEvidenceDoesNotCloseProductGates']))

  cases.push(selfTestCase('owner evidence planned file identity assertion drift is rejected', ({ fixtures }) => {
    fixtures.ownerEvidence.assertions.submissionsUsePlannedFileIdentities = false
  }, ['ownerEvidenceCoverageMatchesCanonicalContract', 'ownerEvidenceDoesNotCloseProductGates']))

  cases.push(selfTestCase('owner evidence audit manifest drift is rejected', ({ fixtures }) => {
    delete fixtures.ownerEvidence.auditManifest
    fixtures.ownerEvidence.assertions.auditManifestCoversEveryScannedFile = false
  }, ['ownerEvidenceCoverageMatchesCanonicalContract', 'ownerEvidenceDoesNotCloseProductGates']))

  cases.push(selfTestCase('owner evidence README portable artifact guidance drift is rejected', ({ fixtures }) => {
    fixtures.ownerEvidence.assertions.incomingReadmePortableBoundArtifactGuidanceCurrent = false
    fixtures.ownerEvidence.incomingReadmePortableBoundArtifactGuidanceContract.passed = false
  }, ['ownerEvidenceCoverageMatchesCanonicalContract', 'ownerEvidenceDoesNotCloseProductGates']))

  cases.push(selfTestCase('owner evidence README planned filename and closure-review guidance drift is rejected', ({ fixtures }) => {
    fixtures.ownerEvidence.assertions.incomingReadmePlannedFileIdentityGuidanceCurrent = false
    fixtures.ownerEvidence.incomingReadmePlannedFileIdentityGuidanceContract.passed = false
    fixtures.ownerEvidence.assertions.incomingReadmeSubmissionBindingGuidanceCurrent = false
    fixtures.ownerEvidence.incomingReadmeSubmissionBindingGuidanceContract.passed = false
    fixtures.ownerEvidence.incomingReadmeSubmissionBindingGuidanceContract.missingTokens = [
      'Submission wrapper binding rules:'
    ]
    fixtures.ownerEvidence.assertions.incomingReadmeClosureReviewDecisionGuidanceCurrent = false
    fixtures.ownerEvidence.incomingReadmeClosureReviewDecisionGuidanceContract.passed = false
    fixtures.ownerEvidence.assertions.incomingReadmeReviewStatusGuidanceCurrent = false
    fixtures.ownerEvidence.incomingReadmeReviewStatusGuidanceContract.passed = false
    fixtures.ownerEvidence.assertions.incomingReadmeEnvironmentGuidanceCurrent = false
    fixtures.ownerEvidence.incomingReadmeEnvironmentGuidanceContract.passed = false
    fixtures.ownerEvidence.incomingReadmeEnvironmentGuidanceContract.missingTokens = [
      '| `R9-ACTION-ADMIN-ZERO-EGRESS-CAPTURE` | `ASSERT_NO_TELEMETRY` | `zero-egress-capture-report` | `administrator=true`, `pnpmDevAuthorized=true` |'
    ]
    fixtures.ownerEvidence.assertions.incomingReadmeTemplateScaffoldingGuidanceCurrent = false
    fixtures.ownerEvidence.incomingReadmeTemplateScaffoldingGuidanceContract.passed = false
    fixtures.ownerEvidence.incomingReadmeTemplateScaffoldingGuidanceContract.missingTokens = [
      'Template generation is a no-window scaffolding mode.'
    ]
  }, ['ownerEvidenceCoverageMatchesCanonicalContract', 'ownerEvidenceDoesNotCloseProductGates']))

  cases.push(selfTestCase('action dossier owner action drift is rejected', ({ fixtures }) => {
    fixtures.actionDossier.actions[0].ownerActionId = 'R9-ACTION-UNKNOWN'
  }, ['actionDossierMatchesCanonicalContract']))

  cases.push(selfTestCase('action dossier current revision assertion drift is rejected', ({ fixtures }) => {
    fixtures.actionDossier.assertions.sourceLedgerCurrentRevisionOwnerEvidenceRequired = false
  }, ['actionDossierMatchesCanonicalContract']))

  cases.push(selfTestCase('action dossier planned file identity assertion drift is rejected', ({ fixtures }) => {
    fixtures.actionDossier.assertions.sourceLedgerPlannedOwnerEvidenceFileIdentitiesRequired = false
  }, ['actionDossierMatchesCanonicalContract']))

  cases.push(selfTestCase('action dossier operator template binding assertion drift is rejected', ({ fixtures }) => {
    fixtures.actionDossier.assertions.sourceLedgerOperatorReadinessTemplateBindingsRequired = false
  }, ['actionDossierMatchesCanonicalContract']))

  cases.push(selfTestCase('action dossier canonical source path drift is rejected', ({ fixtures }) => {
    fixtures.actionDossier.sourceLedger.path = 'artifacts/r9-open-gates-readiness/noncanonical.json'
  }, ['actionDossierMatchesCanonicalContract']))

  cases.push(selfTestCase('action dossier sensitive action without forbidden command is rejected', ({ fixtures }) => {
    const action = fixtures.actionDossier.actions.find(item => item.id === 'ASSERT_CONTENT_PROGRESS')
    action.defaultForbiddenCommands = []
  }, ['actionDossierMatchesCanonicalContract']))

  cases.push(selfTestCase('action dossier forbidden command identity drift is rejected', ({ fixtures }) => {
    const action = fixtures.actionDossier.actions.find(item => item.id === 'ASSERT_CONTENT_PROGRESS')
    action.defaultForbiddenCommands = ['pnpm dev']
  }, ['actionDossierMatchesCanonicalContract']))

  cases.push(selfTestCase('readiness open gate set drift is rejected', ({ fixtures }) => {
    fixtures.readiness.completionGuard.openGateIds = OPEN_GATE_IDS.slice(1)
    fixtures.readiness.completionGuard.openGateCount = fixtures.readiness.completionGuard.openGateIds.length
  }, ['readinessOpenGateSetMatchesCanonicalContract', 'completionStillRejected']))

  cases.push(selfTestCase('readiness completion guard owner-evidence mirror drift is rejected', ({ fixtures }) => {
    fixtures.readiness.assertions.completionGuardMirrorsOwnerEvidenceSummary = false
    fixtures.readiness.completionGuard.blockedSubmissionCount = 1
    fixtures.readiness.completionGuard.allRequiredKindsSubmittedOwnerActionIds = [OWNER_ACTION_IDS[0]]
    fixtures.readiness.completionGuard.allRequiredKindsSubmittedOwnerActionCount = 1
    fixtures.readiness.completionGuard.missingOwnerActionIds = OWNER_ACTION_IDS.slice(1)
    fixtures.readiness.completionGuard.missingOwnerActionCount = OWNER_ACTION_IDS.length - 1
  }, ['readinessOpenGateSetMatchesCanonicalContract']))

  cases.push(selfTestCase('readiness owner evidence current revision assertion drift is rejected', ({ fixtures }) => {
    fixtures.readiness.evidence.r9OwnerEvidenceSubmissions.keyFields.assertions.acceptedSubmissionsMatchCurrentRevision = false
  }, ['readinessOpenGateSetMatchesCanonicalContract']))

  cases.push(selfTestCase('readiness owner evidence template placeholder assertion drift is rejected', ({ fixtures }) => {
    fixtures.readiness.evidence.r9OwnerEvidenceSubmissions.keyFields.assertions.acceptedSubmissionsHaveNoTemplatePlaceholders = false
  }, ['readinessOpenGateSetMatchesCanonicalContract']))

  cases.push(selfTestCase('readiness owner evidence planned file identity assertion drift is rejected', ({ fixtures }) => {
    fixtures.readiness.evidence.r9OwnerEvidenceSubmissions.keyFields.assertions.submissionsUsePlannedFileIdentities = false
  }, ['readinessOpenGateSetMatchesCanonicalContract']))

  cases.push(selfTestCase('completion audit required flags drift is rejected', ({ fixtures }) => {
    fixtures.completionAudit.audit.requiredActionFlags.ASSERT_CONTENT_PROGRESS.requiresAuthBackedCli = false
  }, ['completionAuditMatchesCanonicalContract']))

  cases.push(selfTestCase('completion audit current revision assertion drift is rejected', ({ fixtures }) => {
    fixtures.completionAudit.assertions.latestLedgerHasCurrentRevisionOwnerEvidence = false
    fixtures.completionAudit.assertions.latestLedgerSelectionStrategyBound = false
    fixtures.completionAudit.latestLedger.selectionStrategy = 'latest-strict-json'
  }, ['completionAuditMatchesCanonicalContract']))

  cases.push(selfTestCase('completion audit planned file identity assertion drift is rejected', ({ fixtures }) => {
    fixtures.completionAudit.assertions.latestLedgerHasPlannedOwnerEvidenceFileIdentities = false
    fixtures.completionAudit.assertions.actionDossierRequiresPlannedOwnerEvidenceFileIdentities = false
  }, ['completionAuditMatchesCanonicalContract']))

  cases.push(selfTestCase('completion audit operator template binding assertion drift is rejected', ({ fixtures }) => {
    fixtures.completionAudit.assertions.latestLedgerHasOperatorReadinessTemplateBindings = false
  }, ['completionAuditMatchesCanonicalContract']))

  cases.push(selfTestCase('completion audit canonical source path drift is rejected', ({ fixtures }) => {
    fixtures.completionAudit.latestActionDossier.sourceLedger.path = 'artifacts/r9-open-gates-readiness/noncanonical.json'
  }, ['completionAuditMatchesCanonicalContract']))

  cases.push(selfTestCase('doc pointer sync must expose durable checked counts', ({ fixtures }) => {
    delete fixtures.docPointerSync.checkedDocuments
    delete fixtures.docPointerSync.checkedArtifacts
    delete fixtures.docPointerSync.assertions.checkedDocumentCountMatchesContract
    delete fixtures.docPointerSync.assertions.checkedArtifactCountMatchesContract
    delete fixtures.docPointerSync.assertions.currentIncomingOwnerEvidenceReadmeObservationKeysCurrent
    delete fixtures.docPointerSync.assertions.currentIncomingOwnerEvidencePortableBoundArtifactGuidanceCurrent
    delete fixtures.docPointerSync.assertions.currentIncomingOwnerEvidencePlannedFileIdentityGuidanceCurrent
    delete fixtures.docPointerSync.assertions.currentIncomingOwnerEvidenceSubmissionBindingGuidanceCurrent
    delete fixtures.docPointerSync.assertions.currentIncomingOwnerEvidenceClosureReviewDecisionGuidanceCurrent
    delete fixtures.docPointerSync.assertions.currentIncomingOwnerEvidenceCurrentRevisionGuidanceCurrent
    delete fixtures.docPointerSync.assertions.currentIncomingOwnerEvidenceReviewStatusGuidanceCurrent
    delete fixtures.docPointerSync.assertions.currentIncomingOwnerEvidenceEnvironmentGuidanceCurrent
    delete fixtures.docPointerSync.assertions.currentIncomingOwnerEvidenceTemplateScaffoldingGuidanceCurrent
  }, ['docPointerSyncMatchesCanonicalContract']))
  cases.push(selfTestCase('doc pointer sync document rows must expose stale reference counts', ({ fixtures }) => {
    delete fixtures.docPointerSync.documentValidation.checked[0].staleCurrentReferenceCount
    delete fixtures.docPointerSync.documentValidation.checked[1].staleDocPointerCountReferenceCount
    delete fixtures.docPointerSync.documentValidation.checked[0].staleEvidenceChainCountReferenceCount
    delete fixtures.docPointerSync.assertions.noWindowSuiteDocPointerChildStaleReferenceCountsCurrent
    const noWindowSuiteRow = fixtures.docPointerSync.artifactValidation.checked
      .find(row => row.id === 'no-window-suite')
    noWindowSuiteRow.path = 'artifacts/r9-no-window-proof-suite/noncanonical.json'
    delete noWindowSuiteRow.docPointerChildStaleReferenceCountsCurrent
  }, ['docPointerSyncMatchesCanonicalContract']))

  cases.push(selfTestCase('doc pointer sync no-window suite row must expose downstream child freshness', ({ fixtures }) => {
    fixtures.docPointerSync.assertions.noWindowSuiteProofIdsMatchCurrentContract = false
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
    noWindowSuiteRow.proofWrapperTimeoutsChildCurrent = false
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
    noWindowSuiteRow.ownerEvidenceSubmissionsChildCurrent = false
    noWindowSuiteRow.ownerEvidenceSubmissionsChildSelfTestCaseCount = CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT - 1
    noWindowSuiteRow.ownerEvidenceSubmissionsChildSelfTestCaseCountCurrent = false
    delete noWindowSuiteRow.operatorReadinessChildCurrent
  }, ['docPointerSyncMatchesCanonicalContract']))

  cases.push(selfTestCase('doc pointer sync no-window suite row must expose current command-safety child freshness', ({ fixtures }) => {
    const noWindowSuiteRow = fixtures.docPointerSync.artifactValidation.checked
      .find(row => row.id === 'no-window-suite')
    noWindowSuiteRow.commandSafetyChildCurrent = false
  }, ['docPointerSyncMatchesCanonicalContract']))

  cases.push(selfTestCase('doc pointer sync current evidence must carry current owner-evidence self-test count', ({ fixtures }) => {
    fixtures.docPointerSync.currentEvidence.selfTestCases.ownerEvidence =
      CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT - 1
  }, ['docPointerSyncMatchesCanonicalContract']))

  cases.push(selfTestCase('doc pointer sync open-gate contract-sync row must mirror current self-test and canonical assertion', ({ fixtures }) => {
    const contractSyncRow = fixtures.docPointerSync.artifactValidation.checked
      .find(row => row.id === 'open-gate-contract-sync')
    contractSyncRow.currentContract.closedMachineGateCount = CURRENT_CLOSED_MACHINE_GATE_COUNT - 1
    contractSyncRow.currentContract.docPointerCheckedDocumentCount = CURRENT_DOC_POINTER_CHECKED_DOCUMENT_COUNT - 1
    contractSyncRow.currentContract.docPointerCheckedArtifactCount = CURRENT_DOC_POINTER_CHECKED_ARTIFACT_COUNT - 1
    contractSyncRow.selfTestCaseCount = CURRENT_OPEN_GATE_CONTRACT_SYNC_SELF_TEST_CASE_COUNT - 1
    contractSyncRow.selfTestFailedCaseCount = 1
    contractSyncRow.docPointerSyncMatchesCanonicalContract = false
  }, ['docPointerSyncMatchesCanonicalContract']))

  cases.push(selfTestCase('doc pointer sync must expose top-level contract-sync child artifact selection assertion', ({ fixtures }) => {
    fixtures.docPointerSync.assertions.noWindowSuiteOpenGateContractSyncChildArtifactSelectionCurrent = false
    fixtures.docPointerSync.assertions
      .noWindowSuiteOpenGateContractSyncChildOwnerReadinessSafePreflightRowsCurrent = false
    const noWindowSuiteRow = fixtures.docPointerSync.artifactValidation.checked
      .find(row => row.id === 'no-window-suite')
    assert.equal(noWindowSuiteRow.openGateContractSyncChildArtifactSelectionCurrent, true)
    assert.equal(
      noWindowSuiteRow.openGateContractSyncChildOwnerReadinessSafePreflightRowCount,
      REQUIRED_NO_WINDOW_REPEAT_COUNT
    )
    assert.equal(noWindowSuiteRow.openGateContractSyncChildOwnerReadinessSafePreflightRowsCurrent, true)
  }, ['docPointerSyncMatchesCanonicalContract']))

  cases.push(selfTestCase('doc pointer sync must expose top-level no-window suite child self-test count assertion', ({ fixtures }) => {
    fixtures.docPointerSync.assertions.noWindowSuiteChildProofSelfTestCountsCurrent = false
    const noWindowSuiteRow = fixtures.docPointerSync.artifactValidation.checked
      .find(row => row.id === 'no-window-suite')
    assert.equal(noWindowSuiteRow.childProofSelfTestCountsCurrent, true)
  }, ['docPointerSyncMatchesCanonicalContract']))

  cases.push(selfTestCase('doc pointer sync final readiness row path must be canonical', ({ fixtures }) => {
    fixtures.docPointerSync.currentEvidence.finalReadiness = 'artifacts/r9-open-gates-readiness/noncanonical-final.json'
    const finalReadinessRow = fixtures.docPointerSync.artifactValidation.checked
      .find(row => row.id === 'final-readiness')
    finalReadinessRow.path = 'artifacts/r9-open-gates-readiness/noncanonical-final.json'
  }, ['docPointerSyncMatchesCanonicalContract']))

  cases.push(selfTestCase('doc pointer sync final readiness row must expose sidecar hygiene and evidence disk bindings', ({ fixtures }) => {
    const finalReadinessRow = fixtures.docPointerSync.artifactValidation.checked
      .find(row => row.id === 'final-readiness')
    delete finalReadinessRow.canonicalArtifactFailedSidecarsAbsent
    finalReadinessRow.currentEvidenceDiskArtifactBindingsCurrent = false
    finalReadinessRow.failedSidecarCount = 1
    finalReadinessRow.requiresFailedSidecarInspection = true
  }, ['docPointerSyncMatchesCanonicalContract']))

  cases.push(selfTestCase('doc pointer sync final readiness row must mirror operator execution-pack rows and gate evidence', ({ fixtures }) => {
    const finalReadinessRow = fixtures.docPointerSync.artifactValidation.checked
      .find(row => row.id === 'final-readiness')
    const dynamicAcceptedEvidenceTokens = operatorReadinessGateCurrentEvidenceTokens(2)
    const dynamicAcceptedEvidenceSummary = {
      ...finalReadinessRow.operatorReadinessGateCurrentEvidence,
      acceptedSubmissionCount: 2,
      completionGuardAcceptedSubmissionCount: 2,
      acceptedSubmissionCountMirrored: true,
      currentEvidence: dynamicAcceptedEvidenceTokens.join('; '),
      requiredTokens: dynamicAcceptedEvidenceTokens,
      missingTokens: []
    }
    assert.equal(operatorReadinessGateCurrentEvidenceMatches(dynamicAcceptedEvidenceSummary, 2), true)
    assert.equal(operatorReadinessGateCurrentEvidenceMatches(dynamicAcceptedEvidenceSummary, 1), false)
    finalReadinessRow.operatorExecutionPackRows.canonicalGateBindingsMirrored = false
    finalReadinessRow.operatorExecutionPackRows.rows[0].gateId = 'STALE_GATE_ID'
    finalReadinessRow.operatorReadinessGateCurrentEvidence.currentEvidenceMirrorsExecutionPackCounts = false
    finalReadinessRow.operatorReadinessGateCurrentEvidence.missingTokens = [
      `${CURRENT_OPERATOR_EXECUTION_PACK_PLANNED_FILE_NAME_COUNT} planned submission/raw-evidence filenames`
    ]
    finalReadinessRow.operatorReadinessGateCurrentEvidence.currentEvidence =
      finalReadinessRow.operatorReadinessGateCurrentEvidence.currentEvidence.replace(
        `${CURRENT_OPERATOR_EXECUTION_PACK_PLANNED_FILE_NAME_COUNT} planned submission/raw-evidence filenames`,
        'planned evidence files'
      )
  }, ['docPointerSyncMatchesCanonicalContract']))

  cases.push(selfTestCase('doc pointer sync owner-readiness row must mirror template bindings and execution-pack rows', ({ fixtures }) => {
    const operatorReadinessRow = fixtures.docPointerSync.artifactValidation.checked
      .find(row => row.id === 'owner-evidence-operator-readiness')
    operatorReadinessRow.templateFileBindingDiskCheck.bindingCount = RAW_EVIDENCE_KINDS.length - 1
    operatorReadinessRow.templateFileBindingDiskCheck.mismatchCount = 1
    operatorReadinessRow.operatorExecutionPackRows.canonicalGateBindingsMirrored = false
    operatorReadinessRow.operatorExecutionPackRows.rows[0].rawEvidenceFileNames = ['stale.raw-evidence.json']
  }, ['docPointerSyncMatchesCanonicalContract']))

  cases.push(selfTestCase('doc pointer sync final readiness row must mirror top-level completion summary', ({ fixtures }) => {
    const finalReadinessRow = fixtures.docPointerSync.artifactValidation.checked
      .find(row => row.id === 'final-readiness')
    finalReadinessRow.topLevelCompletionSummary.mirrored = false
    finalReadinessRow.topLevelCompletionSummary.acceptedSubmissionCount = 1
    finalReadinessRow.topLevelCompletionSummary.missingOwnerActionIds = OWNER_ACTION_IDS.slice(1)
  }, ['docPointerSyncMatchesCanonicalContract']))

  cases.push(selfTestCase('doc pointer sync full artifact row chain must be canonical', ({ fixtures }) => {
    fixtures.docPointerSync.currentEvidence.currentIncomingOwnerEvidence = 'artifacts/r9-owner-evidence-submissions/noncanonical-current.json'
    fixtures.docPointerSync.currentEvidence.actionDossier = 'artifacts/r9-open-gate-action-dossier/noncanonical-action-dossier.json'
    fixtures.docPointerSync.currentEvidence.completionAudit = 'artifacts/r9-completion-audit/noncanonical-completion-audit.json'
    fixtures.docPointerSync.artifactValidation.checked
      .find(row => row.id === 'current-incoming-owner-evidence')
      .path = 'artifacts/r9-owner-evidence-submissions/noncanonical-current.json'
    fixtures.docPointerSync.artifactValidation.checked
      .find(row => row.id === 'action-dossier')
      .path = 'artifacts/r9-open-gate-action-dossier/noncanonical-action-dossier.json'
    fixtures.docPointerSync.artifactValidation.checked
      .find(row => row.id === 'completion-audit')
      .path = 'artifacts/r9-completion-audit/noncanonical-completion-audit.json'
  }, ['docPointerSyncMatchesCanonicalContract']))

  cases.push(selfTestCase('command safety must know the contract-sync proof script', ({ fixtures }) => {
    fixtures.commandSafety.suite.actualProofScripts = fixtures.commandSafety.suite.actualProofScripts
      .filter(item => item !== REQUIRED_NO_WINDOW_PROOF_SCRIPT)
  }, ['noWindowCommandSafetyKnowsContractSync']))

  cases.push(selfTestCase('command safety must know the operator-readiness proof script', ({ fixtures }) => {
    fixtures.commandSafety.suite.actualProofScripts = fixtures.commandSafety.suite.actualProofScripts
      .filter(item => item !== REQUIRED_OPERATOR_READINESS_PROOF_SCRIPT)
  }, ['noWindowCommandSafetyKnowsOperatorReadiness']))

  cases.push(selfTestCase('command safety must know the doc-pointer proof script', ({ fixtures }) => {
    fixtures.commandSafety.suite.actualProofScripts = fixtures.commandSafety.suite.actualProofScripts
      .filter(item => item !== REQUIRED_DOC_POINTER_SYNC_PROOF_SCRIPT)
  }, ['noWindowCommandSafetyKnowsDocPointerSync']))

  cases.push(selfTestCase('doc-pointer current artifact contract is rejected when stale', ({ fixtures }) => {
    fixtures.docPointerSync.selfTest.caseCount = CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT - 1
  }, ['docPointerSyncMatchesCanonicalContract']))

  cases.push(selfTestCase('doc-pointer current contract-sync self-test count is rejected when stale', ({ fixtures }) => {
    fixtures.docPointerSync.currentEvidence.selfTestCases.openGateContractSync =
      CURRENT_OPEN_GATE_CONTRACT_SYNC_SELF_TEST_CASE_COUNT - 1
  }, ['docPointerSyncMatchesCanonicalContract']))

  withTempArtifactRoot(artifactRoot => {
    const fixtures = baseFixtures()
    fixtures.docPointerSync.currentEvidence.selfTestCases.openGateContractSync =
      CURRENT_OPEN_GATE_CONTRACT_SYNC_SELF_TEST_CASE_COUNT - 1
    fixtures.docPointerSync.currentEvidence.selfTestCases.ownerEvidence =
      CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT - 1
    fixtures.docPointerSync.artifactValidation.checked
      .find(row => row.id === 'open-gate-contract-sync')
      .selfTestCaseCount = CURRENT_OPEN_GATE_CONTRACT_SYNC_SELF_TEST_CASE_COUNT - 1
    const noWindowSuiteRow = fixtures.docPointerSync.artifactValidation.checked
      .find(row => row.id === 'no-window-suite')
    noWindowSuiteRow.ownerEvidenceSubmissionsChildSelfTestCaseCount =
      CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT - 1
    noWindowSuiteRow.expectedOwnerEvidenceSubmissionsSelfTestCaseCount =
      CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT - 1
    for (const field of DOC_POINTER_NO_WINDOW_SUITE_CLEANUP_RETENTION_ROW_FIELDS) {
      delete noWindowSuiteRow[field]
    }
    const operatorReadinessRow = fixtures.docPointerSync.artifactValidation.checked
      .find(row => row.id === 'owner-evidence-operator-readiness')
    operatorReadinessRow.operatorExecutionPackRows.totalSemanticRuleCount =
      CURRENT_OPERATOR_EXECUTION_PACK_SEMANTIC_RULE_COUNT - 4
    operatorReadinessRow.operatorExecutionPackRows.rows
      .find(row => row.ownerActionId === 'R9-ACTION-WT-CONPTY-CROSS-VERSION-MATRIX')
      .semanticRuleCount = 5
    const finalReadinessRow = fixtures.docPointerSync.artifactValidation.checked
      .find(row => row.id === 'final-readiness')
    finalReadinessRow.operatorExecutionPackRows.totalSemanticRuleCount =
      CURRENT_OPERATOR_EXECUTION_PACK_SEMANTIC_RULE_COUNT - 4
    finalReadinessRow.operatorExecutionPackRows.rows
      .find(row => row.ownerActionId === 'R9-ACTION-WT-CONPTY-CROSS-VERSION-MATRIX')
      .semanticRuleCount = 5
    finalReadinessRow.operatorReadinessGateCurrentEvidence.currentEvidence =
      finalReadinessRow.operatorReadinessGateCurrentEvidence.currentEvidence
        .replace('42 raw-evidence semantic review rules', '40 raw-evidence semantic review rules')
    finalReadinessRow.operatorReadinessGateCurrentEvidence.requiredTokens =
      finalReadinessRow.operatorReadinessGateCurrentEvidence.requiredTokens
        .map(token => token === '42 raw-evidence semantic review rules'
          ? '40 raw-evidence semantic review rules'
          : token)
    delete finalReadinessRow.topLevelCompletionSummary
    writeFixtures(artifactRoot, fixtures)
    const strictReport = buildReport({
      sourceOptions: fakeSources(),
      artifactOptions: { artifactRoot },
      noWindowSuiteSourceMatches: true
    })
    assert.equal(strictReport.allPassed, false, 'strict contract-sync must reject one-lag doc-pointer contract-sync counts')
    const previousBootstrap = process.env.DEVHUB_R9_DOC_POINTER_SYNC_REFRESH_IN_PROGRESS
    process.env.DEVHUB_R9_DOC_POINTER_SYNC_REFRESH_IN_PROGRESS = '1'
    try {
      const report = buildReport({
        sourceOptions: fakeSources(),
        artifactOptions: {
          artifactRoot,
          reportPath: canonicalOpenGateContractSyncReportPath(artifactRoot)
        },
        noWindowSuiteSourceMatches: true
      })
      assert.equal(report.allPassed, true, 'doc-pointer refresh bootstrap should accept exactly one-lag contract-sync counts')
      assert.equal(report.artifactValidation.checked.docPointerSync.allPassed, true)
      assert.equal(
        report.artifactValidation.checked.docPointerSync.keyFields.noWindowSuiteRow.current,
        true,
        'doc-pointer refresh bootstrap should accept the one-lag no-window cleanup-retention row'
      )
      assert.equal(
        report.artifactValidation.checked.docPointerSync.keyFields.noWindowSuiteRow.childFreshness.successWorkspaceCleanupSafe,
        false,
        'one-lag cleanup-retention fields stay absent until the strict standalone refresh rewrites doc-pointer'
      )

      const nonCanonicalReport = buildReport({
        sourceOptions: fakeSources(),
        artifactOptions: {
          artifactRoot,
          reportPath: join(artifactRoot, 'r9-open-gate-contract-sync', 'temporary-one-lag-bootstrap.json')
        },
        noWindowSuiteSourceMatches: true
      })
      assert.equal(nonCanonicalReport.allPassed, false, 'one-lag doc-pointer bootstrap must reject non-canonical report paths')
    } finally {
      if (previousBootstrap === undefined) delete process.env.DEVHUB_R9_DOC_POINTER_SYNC_REFRESH_IN_PROGRESS
      else process.env.DEVHUB_R9_DOC_POINTER_SYNC_REFRESH_IN_PROGRESS = previousBootstrap
    }
  })
  withTempArtifactRoot(artifactRoot => {
    const fixtures = baseFixtures()
    fixtures.docPointerSync.selfTest.caseCount = CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT - 1
    fixtures.docPointerSync.artifactValidation.checked
      .find(row => row.id === 'open-gate-contract-sync')
      .currentContract.docPointerSelfTestCaseCount = CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT - 1
    delete fixtures.docPointerSync.artifactValidation.checked
      .find(row => row.id === 'final-readiness')
      .topLevelCompletionSummary
    writeFixtures(artifactRoot, fixtures)
    const strictReport = buildReport({
      sourceOptions: fakeSources(),
      artifactOptions: { artifactRoot },
      noWindowSuiteSourceMatches: true
    })
    assert.equal(strictReport.allPassed, false, 'strict contract-sync must reject one-lag doc-pointer self-test counts')
    const previousBootstrap = process.env.DEVHUB_R9_DOC_POINTER_SYNC_REFRESH_IN_PROGRESS
    process.env.DEVHUB_R9_DOC_POINTER_SYNC_REFRESH_IN_PROGRESS = '1'
    try {
      const report = buildReport({
        sourceOptions: fakeSources(),
        artifactOptions: {
          artifactRoot,
          reportPath: canonicalOpenGateContractSyncReportPath(artifactRoot)
        },
        noWindowSuiteSourceMatches: true
      })
      assert.equal(report.allPassed, true, 'doc-pointer refresh bootstrap should accept one-lag doc-pointer counts with current contract-sync rows')
      assert.equal(report.artifactValidation.checked.docPointerSync.allPassed, true)
    } finally {
      if (previousBootstrap === undefined) delete process.env.DEVHUB_R9_DOC_POINTER_SYNC_REFRESH_IN_PROGRESS
      else process.env.DEVHUB_R9_DOC_POINTER_SYNC_REFRESH_IN_PROGRESS = previousBootstrap
    }
  })
  withTempArtifactRoot(artifactRoot => {
    const fixtures = baseFixtures()
    fixtures.docPointerSync.selfTest.caseCount = 23
    fixtures.docPointerSync.currentEvidence.selfTestCases.openGateContractSync = 21
    writeFixtures(artifactRoot, fixtures)
    const previousBootstrap = process.env.DEVHUB_R9_DOC_POINTER_SYNC_REFRESH_IN_PROGRESS
    process.env.DEVHUB_R9_DOC_POINTER_SYNC_REFRESH_IN_PROGRESS = '1'
    try {
      const report = buildReport({
        sourceOptions: fakeSources(),
        artifactOptions: {
          artifactRoot,
          reportPath: canonicalOpenGateContractSyncReportPath(artifactRoot)
        },
        noWindowSuiteSourceMatches: true
      })
      assert.equal(report.allPassed, false, 'doc-pointer refresh bootstrap must reject legacy self-test count floors')
      assert.equal(report.artifactValidation.checked.docPointerSync.allPassed, false)
      assert.equal(report.assertions.docPointerSyncMatchesCanonicalContract, false)
    } finally {
      if (previousBootstrap === undefined) delete process.env.DEVHUB_R9_DOC_POINTER_SYNC_REFRESH_IN_PROGRESS
      else process.env.DEVHUB_R9_DOC_POINTER_SYNC_REFRESH_IN_PROGRESS = previousBootstrap
    }
  })
  cases.push({ name: 'doc-pointer refresh bootstrap permits only current one-lag counts and rejects legacy self-test count floors', expectedFailedAssertions: ['docPointerSyncMatchesCanonicalContract'] })

  withTempArtifactRoot(artifactRoot => {
    const fixtures = baseFixtures()
    const options = {
      sourceOptions: fakeSources(),
      artifactOptions: { artifactRoot },
      noWindowSuiteSourceMatches: true
    }
    writeFixtures(artifactRoot, fixtures)
    const currentFinalPath = join(artifactRoot, 'r9-doc-pointer-sync', CURRENT_DOC_POINTER_SYNC_FINAL_FILE_NAME)
    const forbiddenPath = writeJsonArtifact(
      artifactRoot,
      'r9-doc-pointer-sync',
      '2026-06-09-r9-doc-pointer-sync-bootstrap-check.json',
      fixtures.docPointerSync
    )
    utimesSync(currentFinalPath, new Date('2026-06-18T00:00:00.000Z'), new Date('2026-06-18T00:00:00.000Z'))
    utimesSync(forbiddenPath, new Date('2026-06-18T00:01:00.000Z'), new Date('2026-06-18T00:01:00.000Z'))
    const report = buildReport(options)
    assert.equal(report.allPassed, true, 'newer non-final doc-pointer file must not displace canonical final contract sync input')
    assert.equal(report.assertions.docPointerSyncMatchesCanonicalContract, true, 'canonical final doc-pointer artifact should keep passing while newer non-final file is ignored')
    assert.equal(report.artifactValidation.checked.docPointerSync.fileName, CURRENT_DOC_POINTER_SYNC_FINAL_FILE_NAME)
  })
  cases.push({
    name: 'doc-pointer selector ignores newer non-final artifact with matching content',
    expectedFailedAssertions: []
  })

  withTempArtifactRoot(artifactRoot => {
    const canonicalPath = canonicalOpenGateContractSyncReportPath(artifactRoot)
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
      failures: [{ id: 'self-test-failure' }]
    }
    const writeResult = writeJsonReport(canonicalPath, failingReport, { artifactRoot })
    assert.equal(writeResult.preservedCanonical, true)
    assert.notEqual(writeResult.reportPath, canonicalPath)
    assert.match(writeResult.reportPath, /\.failed-/u)
    assert.deepEqual(readJson(canonicalPath), passingReport)
    assert.deepEqual(readJson(writeResult.reportPath), failingReport)
  })
  cases.push({
    name: 'failed canonical contract-sync report writes sidecar without clobbering passing final artifact',
    expectedFailedAssertions: []
  })

  cases.push(selfTestCase('no-window suite source must include contract-sync proof', ({ options }) => {
    options.noWindowSuiteSourceMatches = false
  }, ['noWindowSuiteSourceIncludesContractSync', 'noWindowSuiteSourceIncludesOperatorReadiness', 'noWindowSuiteSourceIncludesDocPointerSync']))

  const summary = {
    caseCount: cases.length,
    failedCaseCount: 0,
    cases
  }
  if (!quiet) console.log('R9 open-gate contract sync self-test passed.')
  return summary
}

function main() {
  const args = parseArguments(process.argv.slice(2))
  if (args.selfTest) {
    runSelfTest()
    return
  }

  const reportDir = join(rootDir, 'artifacts', 'r9-open-gate-contract-sync')
  mkdirSync(reportDir, { recursive: true })
  const reportPath = args.reportPath ?? join(reportDir, `${timestampForFile()}-r9-open-gate-contract-sync.json`)
  const docPointerBootstrap = process.env.DEVHUB_R9_DOC_POINTER_SYNC_REFRESH_IN_PROGRESS
  delete process.env.DEVHUB_R9_DOC_POINTER_SYNC_REFRESH_IN_PROGRESS
  const selfTest = runSelfTest({ quiet: true })
  if (docPointerBootstrap !== undefined) {
    process.env.DEVHUB_R9_DOC_POINTER_SYNC_REFRESH_IN_PROGRESS = docPointerBootstrap
  }
  const report = buildReport({
    selfTest,
    artifactOptions: { reportPath }
  })
  const writeResult = writeJsonReport(reportPath, report)

  if (!report.allPassed) {
    const preservationNote = writeResult.preservedCanonical
      ? `; preserved canonical final report at ${writeResult.canonicalPath}`
      : ''
    console.error(`[DevHub][R9OpenGateContractSync] Proof failed: ${writeResult.reportPath}${preservationNote}`)
    console.error(JSON.stringify(report.assertions, null, 2))
    process.exit(1)
  }

  console.log(`[DevHub][R9OpenGateContractSync] Proof complete: ${writeResult.reportPath}`)
  console.log(JSON.stringify({
    allPassed: report.allPassed,
    currentContract: {
      openGateCount: report.currentContract.openGateCount,
      ownerActionCount: report.currentContract.ownerActionCount,
      rawEvidenceKindCount: report.currentContract.rawEvidenceKindCount,
      closedMachineGateCount: report.currentContract.closedMachineGateCount,
      noWindowProofCountPerRound: report.currentContract.noWindowProofCountPerRound,
      noWindowTotalProofRuns: report.currentContract.noWindowTotalProofRuns
    },
    selfTest: {
      caseCount: report.selfTest.caseCount,
      failedCaseCount: report.selfTest.failedCaseCount
    }
  }, null, 2))
}

main()
