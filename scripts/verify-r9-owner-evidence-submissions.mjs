import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { closeSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { BlockList, isIP } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import {
  buildOwnerEvidenceClosureHashBindingContract,
  buildOwnerEvidenceClosureReviewContract
} from './r9-owner-evidence-closure-contract.mjs'
import { buildR9SourceManifest } from './r9-source-manifest.mjs'
import { NATIVE_G5_SCHEMA, NATIVE_G5_DEFERRED_SCHEMA, verifyNativeG5CaptureArtifact, nativeG5CommandIsCurrent } from './zero-egress-native.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const rootDir = resolve(__dirname, '..')
const artifactsDir = join(rootDir, 'artifacts')
const DEFAULT_SUBMISSION_DIR = join(artifactsDir, 'r9-owner-evidence-submissions', 'incoming')
const INCOMING_README_FILE_NAME = 'README.md'
const SCHEMA_VERSION = 'devhub-r9-owner-evidence-submission-v1'
const RAW_EVIDENCE_SCHEMA_VERSION = 'devhub-r9-owner-raw-evidence-v1'
const CLOSURE_REVIEW_DECISION_SCHEMA_VERSION = 'devhub-r9-owner-evidence-closure-review-v1'
const SUBMISSION_TEMPLATE_SCHEMA_VERSION = 'devhub-r9-owner-evidence-submission-template-v1'
const RAW_EVIDENCE_TEMPLATE_SCHEMA_VERSION = 'devhub-r9-owner-raw-evidence-template-v1'
const REPORT_SCHEMA_VERSION = 'devhub-r9-owner-evidence-submissions-proof-v1'
const AUDIT_MANIFEST_SCHEMA_VERSION = 'devhub-r9-owner-evidence-audit-manifest-v1'
const CURRENT_OWNER_EVIDENCE_SUBMISSIONS_FILE_NAME = '2026-06-09-r9-owner-evidence-submissions-template-pack-current-incoming-refresh.json'
const CURRENT_OWNER_EVIDENCE_SUBMISSIONS_RELATIVE_PATH = `artifacts/r9-owner-evidence-submissions/${CURRENT_OWNER_EVIDENCE_SUBMISSIONS_FILE_NAME}`
const CURRENT_FINAL_READINESS_RELATIVE_PATH = 'artifacts/r9-open-gates-readiness/2026-06-09-r9-open-gates-readiness-open-gate-contract-sync-final.json'
const MAX_RAW_EVIDENCE_BYTES = 1024 * 1024 * 25
const MAX_BOUND_EVIDENCE_ARTIFACT_BYTES = 1024 * 1024 * 1024
const RAW_EVIDENCE_MTIME_TOLERANCE_MS = 1000
const FULL_GIT_COMMIT_RE = /^[a-f0-9]{40}$/
const PLANNED_SUBMISSION_FILE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9.-]*\.json$/
const PORTABLE_ARTIFACT_PATH_FORBIDDEN_CHARS_RE = /[<>:"|?*]/u
const WINDOWS_RESERVED_ARTIFACT_PATH_SEGMENT_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/iu
const ZERO_EGRESS_CAPTURE_SCHEMA_VERSION = 'devhub-zero-egress-capture-v1'
const ZERO_EGRESS_CAPTURE_COMMAND = 'pnpm check:zero-egress-capture'
const ZERO_EGRESS_TARGET_COMMAND = 'pnpm dev'
const ZERO_EGRESS_ETW_PROVIDER = 'Microsoft-Windows-TCPIP'
const ZERO_EGRESS_ETW_KEYWORDS = ['ut:SendPath', 'ut:ReceivePath', 'ut:ConnectPath', 'ut:ProcessIdHint']
const ZERO_EGRESS_ETW_LEVEL = 5
const ZERO_EGRESS_ETW_IPV4_FILTER = '!(127.0.0.0-127.255.255.255)'
const ZERO_EGRESS_ETW_IPV6_FILTER = '!(::1)'
const ZERO_EGRESS_ETW_CONTROL_HOST = '1.1.1.1'
const ZERO_EGRESS_ETW_CONTROL_PORT = 443
const ZERO_EGRESS_ETW_MAX_SIZE_MEGABYTES = 512
const ZERO_EGRESS_ETW_MAX_SIZE_BYTES = ZERO_EGRESS_ETW_MAX_SIZE_MEGABYTES * 1024 * 1024
const ZERO_EGRESS_ETW_REQUIRED_HEADROOM_BYTES = Math.ceil(ZERO_EGRESS_ETW_MAX_SIZE_BYTES * 0.05)
const ZERO_EGRESS_ETW_SAFE_SIZE_LIMIT_BYTES = ZERO_EGRESS_ETW_MAX_SIZE_BYTES - ZERO_EGRESS_ETW_REQUIRED_HEADROOM_BYTES
const ZERO_EGRESS_WFP_PROVIDER = 'Microsoft-Windows-Security-Auditing'
const ZERO_EGRESS_WFP_EVENT_IDS = [5152, 5156, 5157]
const ZERO_EGRESS_WFP_OUTBOUND_DIRECTION = '%%14593'
const ZERO_EGRESS_WFP_INBOUND_DIRECTION = '%%14592'
const ZERO_EGRESS_WFP_AUDIT_SUBCATEGORY_GUID = '{0CCE9226-69AE-11D9-BED3-505054503030}'
const ZERO_EGRESS_OBSERVATIONS_RULE = 'raw evidence zero-egress observations must record captureDurationSeconds >= 60, appScoped=true, and packetSummary.nonLoopbackEndpointCount=0'
const ZERO_EGRESS_ARTIFACT_IDENTITY_RULE = 'bound captureArtifact must be a passing devhub-zero-egress-capture-v1 app-scoped win32 report from pnpm dev with Administrator pktmon, netsh, tracerpt, auditpol, and Security-log preflight'
const ZERO_EGRESS_ARTIFACT_CAPTURE_RULE = 'bound captureArtifact must prove a live stable target tree, independently qualified complete target-egress coverage, decidable selected Security/WFP records with successful exhausted queries, passing controls, diagnostic TCP/IP ETW integrity, restored audit policy, zero sampled non-loopback endpoints, and internally consistent pktmon counters; selected connection-audit records alone cannot close this gate'
const CLAUDE_DIRECT_COMPLETION_SCHEMA_VERSION = 'devhub-claude-completion-readiness-v1'
const CLAUDE_DIRECT_COMPLETION_EXPECTED_TOKEN = 'DEVHUB_CLAUDE_DIRECT_OK'
const CLAUDE_DIRECT_COMPLETION_SELF_TEST_COMMAND = 'pnpm verify:claude-completion-readiness -- --timeout-ms 60000 --max-budget-usd 0.10 --report artifacts/claude-completion-readiness/self-test-claude-completion-readiness.json'
const CLAUDE_DIRECT_COMPLETION_ARTIFACT_RULE = 'bound outputArtifact must be a passing devhub-claude-completion-readiness-v1 win32 report from the exact approved command with completionReady=true, blocked=false, and an observed DEVHUB_CLAUDE_DIRECT_OK direct smoke matching raw observations'
const P4_AI_ACCURACY_ACCEPTANCE_SCHEMA_VERSION = 'devhub-p4-ai-accuracy-acceptance-v1'
const P4_AI_ACCURACY_ACCEPTANCE_COMMAND = 'pnpm bench:p4.2-b:acceptance'
const P4_AI_ACCURACY_ACCEPTANCE_OBSERVATIONS_RULE = 'raw evidence p4 observations must use the canonical bench:p4.2-b:acceptance command and record oracleDurationMinutes >= 30, completionEventCount >= 1, and acceptancePassed=true matching the bound oracle'
const P4_AI_ACCURACY_ACCEPTANCE_IDENTITY_RULE = 'bound oracleArtifact must be a non-short devhub-p4-ai-accuracy-acceptance-v1 win32 BENCH-P4.2-b report with canonical aliases, 5s sampling, 6 expected completions, and a real >=30 minute run matching raw capturedAt'
const P4_AI_ACCURACY_ACCEPTANCE_BODY_RULE = 'bound oracleArtifact must contain exactly eight passing P4 checks, targeted DevHub basic-info evidence for at least two real P4 Claude processes, zero ingestion and missed events, bounded false positives and delay, strong confidence evidence, and internally consistent samples and summary matching raw observations'
const P4_AI_ACCURACY_ACCEPTANCE_MAX_SAMPLE_GAP_MS = 30_000
const P4_AI_ACCURACY_ACCEPTANCE_CHECK_MESSAGES = [
  '30 minute acceptance window and completion events are present, or allow-short is explicit',
  'two real Claude Code instances were observed by DevHub',
  'active Claude instance produced all expected completion notifications',
  'idle Claude instance did not produce false completion notifications',
  'completion oracle events were ingested through DevHub IPC without errors',
  'all external real completion events were matched by DevHub history',
  'completion notification delay stayed below 5000ms',
  'active ConfidenceReport reached score >= 0.75 with at least three real signals'
]
const R9_AI_LIVE_EVIDENCE_COLLECTOR_SCHEMA_VERSION = 'devhub-r9-ai-live-evidence-collector-v1'
const R9_AI_LIVE_EVIDENCE_COMMAND = 'DEVHUB_ALLOW_VISIBLE_TERMINAL_BENCH=1 DEVHUB_R9_AI_LIVE_EVIDENCE_BENCH=1 pnpm bench:r9-ai-live-evidence'
const R9_AI_LIVE_PROGRESS_EXPECTED_TOKEN = 'DEVHUB_R9_PROGRESS_OK'
const R9_AI_LIVE_DURATION_TOLERANCE_SECONDS = 2
const R9_PDH_NATURAL_HOST_SCHEMA_VERSION = 'devhub-r9-pdh-natural-host-probe-v1'
const R9_PDH_NATURAL_HOST_COMMAND = 'DEVHUB_PDH_NATURAL_HOST_PROBE=1 pnpm exec vitest run src/main/services/monitor/SystemMetricsCollector.pdh-fallback-bench.test.ts --pool=forks --maxWorkers=1'
const PDH_NATURAL_HOST_OBSERVATIONS_RULE = 'raw evidence observations.primaryCollectorFailureObserved and pdhFallbackObserved must both be true'
const PDH_NATURAL_HOST_ARTIFACT_RULE = 'bound hostArtifact must be a qualifying devhub-r9-pdh-natural-host-probe-v1 report with natural primary failure, bounded PDH CPU, no injection, and matching host reference'
const R9_WT_CONPTY_MATRIX_SCHEMA_VERSION = 'devhub-r9-wt-conpty-cross-version-matrix-v1'
const R9_WT_CONPTY_HOST_COMMAND = 'DEVHUB_ALLOW_VISIBLE_TERMINAL_BENCH=1 DEVHUB_WT_CONSOLE_BRIDGE_BENCH=1 pnpm exec vitest run src/main/services/launcher/ExternalTerminalLauncher.console-bridge-bench.test.ts --pool=forks --maxWorkers=1'
const WT_CONPTY_OBSERVATIONS_RULE = 'raw evidence observations ConPTY capability, attachable pid, distinct pid, and read/write booleans must all be true'
const WT_CONPTY_MATRIX_ARTIFACT_IDENTITY_RULE = 'bound conptyMatrixArtifact must be a non-closing devhub-r9-wt-conpty-cross-version-matrix-v1 report from the exact host command'
const WT_CONPTY_MATRIX_ARTIFACT_COVERAGE_RULE = 'bound conptyMatrixArtifact must cover at least two distinct stable hosts, Windows builds, and Windows Terminal versions matching raw observations'
const WT_CONPTY_MATRIX_ARTIFACT_ROW_RULE = 'every bound conptyMatrixArtifact row must bind a passing host report and prove ConPTY availability, distinct pids, read/inject tokens, and cleanup'

const REQUIRED_ACTIONS = {
  'R9-ACTION-ADMIN-ZERO-EGRESS-CAPTURE': {
    gateId: 'ASSERT_NO_TELEMETRY',
    requiresAdministrator: true,
    requiresVisibleTerminal: false,
    requiresPnpmDev: true,
    requiresAuthBackedCli: false,
    requiresManualRecording: false,
    requiresMultiHostMatrix: false,
    requiredRawEvidenceKinds: ['zero-egress-capture-report'],
    currentBoundary: 'A readiness/preflight artifact is not enough; this requires a passing 60-second Security/WFP EventData-attributed non-loopback capture with positive and negative controls and verified audit-policy restoration from an Administrator shell.'
  },
  'R9-ACTION-CLAUDE-COMPLETION-THEN-30MIN-ORACLE': {
    gateId: 'bench:p4.2-b:acceptance',
    requiresAdministrator: false,
    requiresVisibleTerminal: false,
    requiresPnpmDev: false,
    requiresAuthBackedCli: true,
    requiresManualRecording: false,
    requiresMultiHostMatrix: false,
    requiredRawEvidenceKinds: ['claude-direct-completion', 'p4-ai-accuracy-acceptance'],
    currentBoundary: 'A readiness artifact is not enough; this requires direct Claude CLI completion evidence before the 30-minute oracle can close.'
  },
  'R9-ACTION-AI-CLI-120S-LIVE-MATRIX': {
    gateId: 'ASSERT_NO_STARTUP_FALSE_COMPLETE',
    requiresAdministrator: false,
    requiresVisibleTerminal: true,
    requiresPnpmDev: false,
    requiresAuthBackedCli: true,
    requiresManualRecording: false,
    requiresMultiHostMatrix: false,
    requiredRawEvidenceKinds: ['ai-cli-120s-live-matrix'],
    currentBoundary: 'Version readiness and replay fixtures are not enough; this requires an approved live 120-second matrix.'
  },
  'R9-ACTION-AUTH-BACKED-30S-CONTENT-PROGRESS': {
    gateId: 'ASSERT_CONTENT_PROGRESS',
    requiresAdministrator: false,
    requiresVisibleTerminal: true,
    requiresPnpmDev: false,
    requiresAuthBackedCli: true,
    requiresManualRecording: false,
    requiresMultiHostMatrix: false,
    requiredRawEvidenceKinds: ['auth-backed-content-progress'],
    currentBoundary: 'CLI version readiness is not enough; this requires real auth-backed terminal output parsed within 30 seconds.'
  },
  'R9-ACTION-TASKMGR-SIDE-BY-SIDE-RECORDING': {
    gateId: 'TASKMGR_SIDE_BY_SIDE_MANUAL_RECORDING',
    requiresAdministrator: false,
    requiresVisibleTerminal: false,
    requiresPnpmDev: false,
    requiresAuthBackedCli: false,
    requiresManualRecording: true,
    requiresMultiHostMatrix: false,
    requiredRawEvidenceKinds: ['taskmgr-side-by-side-recording'],
    currentBoundary: 'No-window parity is not enough; this requires a human-visible Task Manager side-by-side recording or equivalent signed visual evidence.'
  },
  'R9-ACTION-WT-CONPTY-CROSS-VERSION-MATRIX': {
    gateId: 'WINDOWS_TERMINAL_CONPTY_CROSS_VERSION',
    requiresAdministrator: false,
    requiresVisibleTerminal: true,
    requiresPnpmDev: false,
    requiresAuthBackedCli: false,
    requiresManualRecording: false,
    requiresMultiHostMatrix: true,
    requiredRawEvidenceKinds: ['wt-conpty-cross-version-matrix'],
    currentBoundary: 'A single-host or consent artifact is not enough; this requires the supported Windows Terminal/ConPTY version matrix.'
  },
  'R9-ACTION-PDH-NATURALLY-AFFECTED-HOST': {
    gateId: 'PDH_NATURALLY_AFFECTED_HOST_PROOF',
    requiresAdministrator: false,
    requiresVisibleTerminal: false,
    requiresPnpmDev: false,
    requiresAuthBackedCli: false,
    requiresManualRecording: false,
    requiresMultiHostMatrix: true,
    requiredRawEvidenceKinds: ['pdh-naturally-affected-host'],
    currentBoundary: 'Forced fallback proof is not enough; this requires a naturally affected host where the primary collector fails without test injection.'
  }
}

const REQUIRED_OWNER_ACTION_IDS = Object.keys(REQUIRED_ACTIONS)

function plannedEvidenceFileName(ownerActionId, rawEvidenceKind, suffix) {
  return `${ownerActionId}.${rawEvidenceKind}.${suffix}.json`
}

function plannedRawEvidenceFileName(ownerActionId, rawEvidenceKind) {
  return plannedEvidenceFileName(ownerActionId, rawEvidenceKind, 'raw-evidence')
}

function plannedRawEvidenceRelativePath(ownerActionId, rawEvidenceKind) {
  return `./${plannedRawEvidenceFileName(ownerActionId, rawEvidenceKind)}`
}

function plannedClosureReviewDecisionFileName(ownerActionId) {
  if (typeof ownerActionId !== 'string') return null
  return `${ownerActionId}.closure-review-decision.json`
}

function plannedSubmissionWrapperFileName(ownerActionId, rawEvidenceKind) {
  return plannedEvidenceFileName(ownerActionId, rawEvidenceKind, 'submission')
}

function plannedSubmissionFileNameIsSafe(fileName) {
  return typeof fileName === 'string' &&
    PLANNED_SUBMISSION_FILE_NAME_RE.test(fileName) &&
    !fileName.includes('..') &&
    !fileName.includes('/') &&
    !fileName.includes('\\')
}

function plannedSubmissionWrapperFileNameForSubmission(submission) {
  const action = REQUIRED_ACTIONS[submission?.ownerActionId]
  if (!action || !action.requiredRawEvidenceKinds.includes(submission?.rawEvidenceKind)) return null
  return plannedSubmissionWrapperFileName(submission.ownerActionId, submission.rawEvidenceKind)
}

function plannedRawEvidenceFileNameForSubmission(submission) {
  const action = REQUIRED_ACTIONS[submission?.ownerActionId]
  if (!action || !action.requiredRawEvidenceKinds.includes(submission?.rawEvidenceKind)) return null
  return plannedRawEvidenceFileName(submission.ownerActionId, submission.rawEvidenceKind)
}

const ALLOWED_SUBMISSION_KEYS = new Set([
  'schemaVersion',
  'ownerActionId',
  'gateId',
  'submittedAt',
  'submittedBy',
  'rawEvidencePath',
  'rawEvidenceSha256',
  'rawEvidenceSizeBytes',
  'rawEvidenceMtime',
  'rawEvidenceKind',
  'command',
  'environment',
  'claim'
])
const ALLOWED_ENVIRONMENT_KEYS = new Set([
  'hostId',
  'platform',
  'windowsVersion',
  'devhubCommit',
  'devhubBranch',
  'devhubSourceManifestSha256',
  'administrator',
  'visibleTerminalAuthorized',
  'pnpmDevAuthorized',
  'authBackedCli',
  'manualRecording',
  'multiHostMatrix',
  'notes'
])
const ALLOWED_CLAIM_KEYS = new Set(['status', 'summary', 'readyToClaimR9Complete', 'productGateClosed'])
const ALLOWED_RAW_EVIDENCE_KEYS = new Set([
  'schemaVersion',
  'ownerActionId',
  'gateId',
  'rawEvidenceKind',
  'capturedAt',
  'command',
  'summary',
  'observations'
])
const ALLOWED_CLOSURE_REVIEW_DECISION_KEYS = new Set([
  'schemaVersion',
  'ownerActionId',
  'gateId',
  'plannedDecisionFileName',
  'requiredRawEvidenceKinds',
  'acceptedSubmissionFileSha256s',
  'acceptedRawEvidenceFileSha256s',
  'sourceOwnerEvidenceReport',
  'sourceReadinessLedger',
  'currentRevision',
  'reviewer',
  'reviewedAt',
  'decision',
  'summary'
])
const ALLOWED_TEMPLATE_KEYS = new Set([
  'schemaVersion',
  'templateOnly',
  'doNotSubmitAsEvidence',
  'description',
  'generatedFor',
  'submission',
  'rawEvidence',
  'reviewGuidance'
])
const ALLOWED_TEMPLATE_REVIEW_GUIDANCE_KEYS = new Set([
  'templateOnly',
  'doNotSubmitAsEvidence',
  'ownerActionId',
  'gateId',
  'rawEvidenceKind',
  'requiredObservationKeys',
  'requiredSemanticRules',
  'strictSubmissionWrapperAllowedKeys',
  'strictRawEvidenceAllowedKeys',
  'requiredWrapperBindings',
  'requiredTimestampOrder',
  'forbiddenWrapperFields',
  'completionBoundary'
])
const AI_CLI_LIVE_MATRIX_REQUIRED_TOOLS = ['claude', 'gemini', 'codex', 'antigravity']
const TASKMGR_REQUIRED_COLUMNS = ['pid', 'name', 'cpu', 'memory']
const TASKMGR_REQUIRED_SYSTEM_TOTALS = ['cpu', 'memory', 'disk', 'network', 'gpu']
const TASKMGR_REQUIRED_DEEP_FIELDS = ['threadCount', 'handleCount', 'priority', 'userName', 'startTimeReal']
const TASKMGR_VISUAL_COVERAGE_RULE = 'raw evidence Task Manager visual coverage must include columns pid, name, cpu, and memory; system totals cpu, memory, disk, network, and gpu; and deep fields threadCount, handleCount, priority, userName, and startTimeReal'
const TASKMGR_COMPARISON_RESULT_RULE = 'raw evidence Task Manager comparison must have processCountCompared >= 1, cpuActivityObserved=true, comparisonPassed=true, and non-empty toleranceNotes'
const CLOSURE_REVIEW_DECISIONS = ['approved-for-product-gate-closure', 'rejected', 'needs-more-evidence', 'blocked']
const AI_CLI_LIVE_MATRIX_ROWS_RULE = 'raw evidence observations.matrixRows must include claude, gemini, codex, and antigravity rows with durationSeconds >= 120 and falseCompleteObserved=false'
const REQUIRED_BOUND_ARTIFACT_PATH_RULE_DETAIL = 'portable relative artifact path (forward slash only, no empty, ., or .. segments, no backslashes, Windows reserved characters, control characters, trailing dots/spaces, or device names), sha256, byte size, and mtime'
const TASKMGR_RECORDING_ARTIFACT_RULE = `${requiredBoundArtifactSemanticRule('recordingArtifact', 'PNG, JPEG, MP4, or WebM recording or screenshot artifact')}; the file extension must match its bytes`
const REQUIRED_INCOMING_README_PORTABLE_BOUND_ARTIFACT_GUIDANCE_TOKENS = [
  'portable relative artifact path (forward slash only, no empty, `.`, or `..` segments; no backslashes, Windows reserved characters, control characters, or device names)',
  'regular non-symlink file under the raw evidence file directory',
  'distinct from both the submission wrapper JSON and the raw evidence JSON metadata file',
  'lowercase SHA256, non-zero byte size, and mtime',
  'bound artifact mtime must not be later than wrapper `submittedAt`'
]
const REQUIRED_INCOMING_README_PLANNED_FILE_IDENTITY_GUIDANCE_TOKENS = [
  'Keep the planned operator packet file names when converting templates into real evidence.',
  '`<ownerActionId>.<rawEvidenceKind>.submission.json`',
  '`<ownerActionId>.<rawEvidenceKind>.raw-evidence.json`',
  '`<ownerActionId>.closure-review-decision.json`',
  '`rawEvidencePath` must point to `./<ownerActionId>.<rawEvidenceKind>.raw-evidence.json`',
  'Do not rename wrapper, raw evidence, or closure-review decision files after evidence is captured.'
]
const REQUIRED_INCOMING_README_SUBMISSION_BINDING_GUIDANCE_TOKENS = [
  'Submission wrapper binding rules:',
  '`rawEvidencePath` names the raw evidence JSON whose SHA256, byte size, and mtime are bound by the wrapper.',
  '`rawEvidenceSha256` must match the raw evidence file SHA256.',
  '`rawEvidenceSizeBytes` must match the raw evidence file byte size.',
  '`rawEvidenceMtime` must match the raw evidence file mtime.',
  'Raw evidence `capturedAt` must not be later than wrapper `submittedAt`.',
  'The raw evidence file mtime must not be later than wrapper `submittedAt`.',
  'Wrapper `submittedAt` must not be later than the verifier report `generatedAt`.',
  'Do not copy template placeholder values such as `<lowercase sha256 of raw evidence file>` into real submissions.'
]
const REQUIRED_INCOMING_README_CLOSURE_REVIEW_DECISION_GUIDANCE_TOKENS = [
  'Closure-review decision files are independent reviewer inputs.',
  'audits valid decision files as `closure-review-decision-skipped`',
  'audits malformed decision files as `closure-review-decision-error`',
  'Decision `acceptedSubmissionFileSha256s` and `acceptedRawEvidenceFileSha256s` must match the current accepted wrapper and raw-evidence file hashes for the same owner action',
  'closure-review decisions are review inputs only',
  'the R9 product gates remain open until their dedicated verifiers and owner review close them'
]
const REQUIRED_INCOMING_README_CURRENT_REVISION_GUIDANCE_TOKENS = [
  '`environment.devhubCommit` must be the current full 40-character lowercase Git commit hash.',
  '`environment.devhubBranch` must match the current branch.',
  '`environment.devhubSourceManifestSha256` must match the current controlled source manifest.',
  'Current-revision evidence prevents stale or cross-branch submissions from satisfying the current intake boundary.'
]
const REQUIRED_INCOMING_README_REVIEW_STATUS_GUIDANCE_TOKENS = [
  'A row can reach `all-required-kinds-submitted` only when every required raw evidence kind for that owner action has an accepted strict wrapper with `claim.status="submitted"`.',
  'Schema-valid `blocked` or `rejected` wrappers are recorded for review but do not advance coverage completeness.',
  '`productGateClosed` must remain `false`',
  'the coverage matrix is intake completeness metadata, not product completion evidence'
]
const REQUIRED_INCOMING_README_ENVIRONMENT_GUIDANCE_TOKENS = [
  'Current R9 owner action coverage matrix:',
  'Required environment bits',
  'The no-window preflight and the authorized live collector use the same CLI resolution order:',
  '`DEVHUB_CLAUDE_BIN`, `DEVHUB_GEMINI_BIN`, `DEVHUB_CODEX_BIN`, and `DEVHUB_ANTIGRAVITY_BIN` are explicit binary overrides.',
  '`DEVHUB_ANTIGRAVITY_ROOT` resolves the official `bin/agy.exe` only when explicitly set.',
  'When an explicit override is set, no PATH fallback is used; fix or unset an invalid override before preflight.',
  'Without an explicit override, each tool must resolve through its PATH alias: `claude`, `gemini`, `codex`, or `agy`.',
  'Do not set `DEVHUB_ALLOW_VISIBLE_TERMINAL_BENCH` during the no-window readiness preflight.',
  'Set visible-terminal and live-evidence opt-ins only after explicit authorization.',
  'The authorized live AI evidence producer is separate from the no-window preflight:',
  'DEVHUB_ALLOW_VISIBLE_TERMINAL_BENCH=1 DEVHUB_R9_AI_LIVE_EVIDENCE_BENCH=1 pnpm bench:r9-ai-live-evidence',
  'A collector run writes one parseable `devhub-r9-ai-live-evidence-collector-v1` JSON report with a `.log` extension',
  'Use section-passing reports as producer input for two distinct owner-evidence packets:',
  'bind it as `matrixArtifact`, and mirror `matrix.tools`, `matrix.durationSeconds`, `matrix.falseCompleteObserved`, and all four `matrix.matrixRows` into the raw observations.',
  'Each passing matrix row must carry non-empty `baselineCliProcessIds` and `finalCliProcessIds` with at least one unchanged PID and `sameCliProcessAliveForDuration=true`; an attachable cmd shell alone is not live CLI evidence.',
  'bind it as `progressArtifact`, and mirror `contentProgress.firstProgressWithinSeconds`, `contentProgress.contentProgressObserved`, and `contentProgress.toolName` into the raw observations.',
  'The two packet validators are intentionally independent:',
  'an unrelated section failure may make top-level `allPassed=false` without invalidating the section that actually passed.',
  'Each packet copy must be a regular single-link file under its own raw-evidence directory; do not symlink or hardlink the shared producer output.',
  'The collector creates neither submission wrappers nor closure-review decisions and never closes either product gate.',
  '| `R9-ACTION-ADMIN-ZERO-EGRESS-CAPTURE` | `ASSERT_NO_TELEMETRY` | `zero-egress-capture-report` | `administrator=true`, `pnpmDevAuthorized=true` |',
  '| `R9-ACTION-CLAUDE-COMPLETION-THEN-30MIN-ORACLE` | `bench:p4.2-b:acceptance` | `claude-direct-completion`, `p4-ai-accuracy-acceptance` | `authBackedCli=true` |',
  '| `R9-ACTION-AI-CLI-120S-LIVE-MATRIX` | `ASSERT_NO_STARTUP_FALSE_COMPLETE` | `ai-cli-120s-live-matrix` | `visibleTerminalAuthorized=true`, `authBackedCli=true` |',
  '| `R9-ACTION-AUTH-BACKED-30S-CONTENT-PROGRESS` | `ASSERT_CONTENT_PROGRESS` | `auth-backed-content-progress` | `visibleTerminalAuthorized=true`, `authBackedCli=true` |',
  '| `R9-ACTION-TASKMGR-SIDE-BY-SIDE-RECORDING` | `TASKMGR_SIDE_BY_SIDE_MANUAL_RECORDING` | `taskmgr-side-by-side-recording` | `manualRecording=true` |',
  '| `R9-ACTION-WT-CONPTY-CROSS-VERSION-MATRIX` | `WINDOWS_TERMINAL_CONPTY_CROSS_VERSION` | `wt-conpty-cross-version-matrix` | `visibleTerminalAuthorized=true`, `multiHostMatrix=true` |',
  '| `R9-ACTION-PDH-NATURALLY-AFFECTED-HOST` | `PDH_NATURALLY_AFFECTED_HOST_PROOF` | `pdh-naturally-affected-host` | `multiHostMatrix=true` |'
]
const REQUIRED_INCOMING_README_TEMPLATE_SCAFFOLDING_GUIDANCE_TOKENS = [
  'Template generation is a no-window scaffolding mode.',
  'It does not write a proof artifact',
  'does not scan `incoming`',
  'does not read raw evidence files',
  'does not compute real SHA256/mtime/size values',
  'does not check Administrator/auth/manual state',
  'does not start Electron, `pnpm dev`, Windows Terminal, packet capture, auth-backed CLI tasks, or recording',
  'Generated templates keep `templateOnly: true`, `doNotSubmitAsEvidence: true`',
  'the verifier skips them and never counts them as accepted evidence'
]

function requiredBoundArtifactSemanticRule(observationKey, artifactLabel) {
  return `raw evidence observations.${observationKey} must bind a real ${artifactLabel} by ${REQUIRED_BOUND_ARTIFACT_PATH_RULE_DETAIL}`
}

const REQUIRED_RAW_OBSERVATION_KEYS_BY_KIND = {
  'zero-egress-capture-report': ['captureDurationSeconds', 'appScoped', 'packetSummary', 'captureArtifact'],
  'claude-direct-completion': ['completionObserved', 'cliDescriptor', 'outputReference', 'outputArtifact'],
  'p4-ai-accuracy-acceptance': ['oracleDurationMinutes', 'completionEventCount', 'acceptancePassed', 'oracleArtifact'],
  'ai-cli-120s-live-matrix': ['tools', 'durationSeconds', 'falseCompleteObserved', 'matrixRows', 'matrixArtifact'],
  'auth-backed-content-progress': ['firstProgressWithinSeconds', 'contentProgressObserved', 'toolName', 'progressArtifact'],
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
  ],
  'wt-conpty-cross-version-matrix': [
    'hosts',
    'windowsBuilds',
    'windowsTerminalVersions',
    'conptyApiAvailable',
    'attachablePidResolved',
    'terminalPidDistinctFromAttachablePid',
    'conptyReadWritePassed',
    'conptyMatrixArtifact'
  ],
  'pdh-naturally-affected-host': ['primaryCollectorFailureObserved', 'pdhFallbackObserved', 'hostEvidenceReference', 'hostArtifact']
}
const REQUIRED_BOUND_ARTIFACT_TIMESTAMP_RULE = 'raw evidence bound artifact mtime must not be later than wrapper submittedAt'
const REQUIRED_RAW_SEMANTIC_RULES_BY_KIND = {
  'zero-egress-capture-report': [
    ZERO_EGRESS_OBSERVATIONS_RULE,
    ZERO_EGRESS_ARTIFACT_IDENTITY_RULE,
    ZERO_EGRESS_ARTIFACT_CAPTURE_RULE,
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
    'bound matrixArtifact must be an unchanged devhub-r9-ai-live-evidence-collector-v1 report with collectorError=null, matrix.passed=true, and four fail-closed live rows whose baseline and final real CLI child PID sets intersect; an unrelated content-progress failure may leave top-level allPassed=false',
    requiredBoundArtifactSemanticRule('matrixArtifact', 'AI CLI live matrix artifact'),
    REQUIRED_BOUND_ARTIFACT_TIMESTAMP_RULE
  ],
  'auth-backed-content-progress': [
    'raw evidence observations.firstProgressWithinSeconds must be between 0 and 30',
    'raw evidence observations.contentProgressObserved must be true',
    'bound progressArtifact must be an unchanged devhub-r9-ai-live-evidence-collector-v1 report with collectorError=null, contentProgress.passed=true, non-echo auth-backed output, and fail-closed parser/read fields; an unrelated live-matrix failure may leave top-level allPassed=false',
    requiredBoundArtifactSemanticRule('progressArtifact', 'auth-backed progress artifact'),
    REQUIRED_BOUND_ARTIFACT_TIMESTAMP_RULE
  ],
  'taskmgr-side-by-side-recording': [
    TASKMGR_RECORDING_ARTIFACT_RULE,
    REQUIRED_BOUND_ARTIFACT_TIMESTAMP_RULE,
    TASKMGR_VISUAL_COVERAGE_RULE,
    TASKMGR_COMPARISON_RESULT_RULE
  ],
  'wt-conpty-cross-version-matrix': [
    'raw evidence observations.hosts must include at least 2 hosts',
    'raw evidence observations.windowsBuilds must include at least 2 builds',
    'raw evidence observations.windowsTerminalVersions must include at least 2 versions',
    WT_CONPTY_OBSERVATIONS_RULE,
    WT_CONPTY_MATRIX_ARTIFACT_IDENTITY_RULE,
    WT_CONPTY_MATRIX_ARTIFACT_COVERAGE_RULE,
    WT_CONPTY_MATRIX_ARTIFACT_ROW_RULE,
    requiredBoundArtifactSemanticRule('conptyMatrixArtifact', 'ConPTY matrix artifact'),
    REQUIRED_BOUND_ARTIFACT_TIMESTAMP_RULE
  ],
  'pdh-naturally-affected-host': [
    PDH_NATURAL_HOST_OBSERVATIONS_RULE,
    PDH_NATURAL_HOST_ARTIFACT_RULE,
    requiredBoundArtifactSemanticRule('hostArtifact', 'PDH host artifact'),
    REQUIRED_BOUND_ARTIFACT_TIMESTAMP_RULE
  ]
}
const REQUIRED_TEMPLATE_WRAPPER_BINDINGS = [
  'rawEvidenceSha256',
  'rawEvidenceSizeBytes',
  'rawEvidenceMtime',
  'rawEvidencePath'
]
const REQUIRED_TEMPLATE_TIMESTAMP_ORDER = [
  'raw.capturedAt <= wrapper.submittedAt',
  'rawEvidenceMtime <= wrapper.submittedAt',
  'actualRawFileMtime <= wrapper.submittedAt',
  'boundArtifactMtime <= wrapper.submittedAt',
  'wrapper.submittedAt <= report.generatedAt'
]
const ALLOWED_BOUND_EVIDENCE_ARTIFACT_KEYS = new Set(['path', 'sha256', 'sizeBytes', 'mtime'])
const REQUIRED_BOUND_ARTIFACT_BY_KIND = {
  'zero-egress-capture-report': {
    observationKey: 'captureArtifact',
    artifactLabel: 'capture artifact'
  },
  'claude-direct-completion': {
    observationKey: 'outputArtifact',
    artifactLabel: 'Claude output artifact'
  },
  'p4-ai-accuracy-acceptance': {
    observationKey: 'oracleArtifact',
    artifactLabel: 'p4 oracle artifact'
  },
  'ai-cli-120s-live-matrix': {
    observationKey: 'matrixArtifact',
    artifactLabel: 'AI CLI live matrix artifact'
  },
  'auth-backed-content-progress': {
    observationKey: 'progressArtifact',
    artifactLabel: 'auth-backed progress artifact'
  },
  'taskmgr-side-by-side-recording': {
    observationKey: 'recordingArtifact',
    artifactLabel: 'recording artifact'
  },
  'wt-conpty-cross-version-matrix': {
    observationKey: 'conptyMatrixArtifact',
    artifactLabel: 'ConPTY matrix artifact'
  },
  'pdh-naturally-affected-host': {
    observationKey: 'hostArtifact',
    artifactLabel: 'PDH host artifact'
  }
}
const FORBIDDEN_COMPLETION_TEXT_RE = /\b(readyToClaimR9Complete|productGateClosed|complete|completed)\b["']?\s*[:=]\s*true/i
const FORBIDDEN_PRODUCT_CLOSURE_TEXT_RE = /\b(readyToClaimR9Complete|productGateClosed)\b["']?\s*[:=]\s*true/i
const COMPLETION_ASSERTION_SUBJECT_PATTERN = String.raw`(?:r9|product(?:\s+gates?)?|gates?|task|release)`
const FORBIDDEN_COMPLETION_NARRATIVE_TEXT_PATTERNS = [
  new RegExp(String.raw`\b${COMPLETION_ASSERTION_SUBJECT_PATTERN}\b\s+(?:complete|completed|closed)\b`, 'ig'),
  new RegExp(String.raw`\b${COMPLETION_ASSERTION_SUBJECT_PATTERN}\b[\s\S]{0,80}\b(?:is|are|was|were|now|already|fully|finally)\s+(?:complete|completed|closed)\b`, 'ig'),
  new RegExp(String.raw`\b${COMPLETION_ASSERTION_SUBJECT_PATTERN}\b[\s\S]{0,80}\bready\s+to\s+claim\b`, 'ig'),
  new RegExp(String.raw`\bready\s+to\s+claim\b[\s\S]{0,80}\b${COMPLETION_ASSERTION_SUBJECT_PATTERN}\b`, 'ig')
]
const FORBIDDEN_COMPLETION_GUARD_KEYS = new Set(['readyToClaimR9Complete', 'productGateClosed'])
const FORBIDDEN_COMPLETION_STATUS_KEYS = new Set(['complete', 'completed'])
const TEMPLATE_PLACEHOLDER_VALUE_RE = /^<[^<>\r\n]+>$/
const SECRET_LIKE_ASSIGNMENT_RE =
  /\b(?:api[_-]?key|apiKey|access[_-]?token|refresh[_-]?token|auth[_-]?token|session[_-]?token|secret|password|credential|authorization)\b\s*[:=]\s*["']?[^\s"',;]{8,}/iu
const SECRET_LIKE_BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/iu
const SECRET_LIKE_PROVIDER_TOKEN_RE = /\b(?:sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{20,})\b/u
const SENSITIVE_KEY_NORMALIZED_NAMES = new Set([
  'apikey',
  'accesskey',
  'secretkey',
  'accesstoken',
  'refreshtoken',
  'authtoken',
  'sessiontoken',
  'bearertoken',
  'authorization',
  'password',
  'secret',
  'credential',
  'credentials',
  'privatekey'
])

function completionNarrativeMatchIsNegated(text, match) {
  const matchText = match[0] ?? ''
  const matchIndex = match.index ?? 0
  const prefix = text.slice(Math.max(0, matchIndex - 24), matchIndex)
  return /\b(?:no|not|without|never)\b/i.test(prefix) || /\b(?:not|never)\b/i.test(matchText)
}

function textContainsForbiddenCompletionAssertion(text) {
  if (typeof text !== 'string') return false
  if (FORBIDDEN_COMPLETION_TEXT_RE.test(text)) return true
  for (const pattern of FORBIDDEN_COMPLETION_NARRATIVE_TEXT_PATTERNS) {
    pattern.lastIndex = 0
    for (const match of text.matchAll(pattern)) {
      if (!completionNarrativeMatchIsNegated(text, match)) return true
    }
  }
  return false
}

function keyNameLooksSecretLike(key) {
  if (typeof key !== 'string') return false
  const normalized = key.replace(/[^a-z0-9]/gi, '').toLowerCase()
  return SENSITIVE_KEY_NORMALIZED_NAMES.has(normalized)
}

function textContainsSecretLikeValue(text) {
  return typeof text === 'string' && (
    SECRET_LIKE_ASSIGNMENT_RE.test(text) ||
    SECRET_LIKE_BEARER_RE.test(text) ||
    SECRET_LIKE_PROVIDER_TOKEN_RE.test(text)
  )
}

function findForbiddenSecretLeaks(value, path = 'value') {
  const errors = []
  const visit = (node, currentPath) => {
    if (typeof node === 'string') {
      if (textContainsSecretLikeValue(node)) {
        errors.push(`${currentPath} must not contain secret-like values`)
      }
      return
    }
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) {
      node.forEach((item, index) => visit(item, `${currentPath}[${index}]`))
      return
    }

    for (const [key, child] of Object.entries(node)) {
      const childPath = `${currentPath}.${key}`
      if (keyNameLooksSecretLike(key)) {
        errors.push(`${childPath} must not contain secret-like field names`)
      }
      visit(child, childPath)
    }
  }

  visit(value, path)
  return errors
}

function timestampForFile() {
  return new Date().toISOString().replace(/[:.]/g, '-')
}

function parseArguments(argv) {
  const reportIndex = argv.indexOf('--report')
  const submissionDirIndex = argv.indexOf('--submission-dir')
  const ownerActionIndex = argv.indexOf('--owner-action')
  const rawEvidenceKindIndex = argv.indexOf('--raw-evidence-kind')
  const writeTemplateDirIndex = argv.indexOf('--write-template-dir')
  return {
    reportPath: reportIndex >= 0 && argv[reportIndex + 1] && !argv[reportIndex + 1].startsWith('--')
      ? resolve(process.cwd(), argv[reportIndex + 1])
      : null,
    selfTest: argv.includes('--self-test'),
    submissionDir: submissionDirIndex >= 0 && argv[submissionDirIndex + 1] && !argv[submissionDirIndex + 1].startsWith('--')
      ? resolve(process.cwd(), argv[submissionDirIndex + 1])
      : DEFAULT_SUBMISSION_DIR,
    printTemplate: argv.includes('--print-template'),
    ownerActionId: ownerActionIndex >= 0 && argv[ownerActionIndex + 1] && !argv[ownerActionIndex + 1].startsWith('--')
      ? argv[ownerActionIndex + 1]
      : null,
    rawEvidenceKind: rawEvidenceKindIndex >= 0 && argv[rawEvidenceKindIndex + 1] && !argv[rawEvidenceKindIndex + 1].startsWith('--')
      ? argv[rawEvidenceKindIndex + 1]
      : null,
    writeTemplateDir: writeTemplateDirIndex >= 0 && argv[writeTemplateDirIndex + 1] && !argv[writeTemplateDirIndex + 1].startsWith('--')
      ? resolve(process.cwd(), argv[writeTemplateDirIndex + 1])
      : null
  }
}

function sha256File(filePath) {
  const hash = createHash('sha256')
  const fd = openSync(filePath, 'r')
  const buffer = Buffer.allocUnsafe(1024 * 1024)
  try {
    let bytesRead = 0
    do {
      bytesRead = readSync(fd, buffer, 0, buffer.length, null)
      if (bytesRead > 0) hash.update(buffer.subarray(0, bytesRead))
    } while (bytesRead > 0)
  } finally {
    closeSync(fd)
  }
  return hash.digest('hex')
}

function sha256Text(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex')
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

function readTextIfExists(filePath) {
  return existsSync(filePath) ? readFileSync(filePath, 'utf8') : null
}

function relativeToRoot(filePath) {
  return relative(rootDir, filePath).replace(/\\/g, '/')
}

function auditFileMetadata(filePath) {
  const stat = statSync(filePath)
  return {
    file: relativeToRoot(filePath),
    sha256: sha256File(filePath),
    sizeBytes: stat.size,
    mtime: stat.mtime.toISOString()
  }
}

function auditSymlinkMetadata(filePath) {
  const stat = lstatSync(filePath)
  const linkTarget = readlinkSync(filePath)
  return {
    file: relativeToRoot(filePath),
    sha256: sha256Text(`symlink:${linkTarget}`),
    sizeBytes: Buffer.byteLength(linkTarget, 'utf8'),
    mtime: stat.mtime.toISOString(),
    symlinkTarget: linkTarget
  }
}

function fileHasMultipleHardlinks(stat) {
  return Number.isInteger(stat?.nlink) && stat.nlink > 1
}

function auditHardlinkMetadata(filePath) {
  const stat = statSync(filePath)
  return {
    ...auditFileMetadata(filePath),
    hardLinkCount: stat.nlink
  }
}

function auditEntryForParsedFile(filePath, parsed, classification, reason, extra = {}) {
  return {
    ...auditFileMetadata(filePath),
    classification,
    reason,
    schemaVersion: parsed?.schemaVersion ?? null,
    ownerActionId: parsed?.ownerActionId ?? null,
    gateId: parsed?.gateId ?? null,
    rawEvidenceKind: parsed?.rawEvidenceKind ?? null,
    ...extra
  }
}

function auditClassificationForSubmission(summary) {
  if (summary.accepted !== true) return 'submission-rejected'
  if (summary.claim?.status === 'blocked') return 'submission-blocked'
  if (summary.claim?.status === 'rejected') return 'submission-review-rejected'
  return 'submission-accepted'
}

function auditReasonForSubmission(summary) {
  if (summary.accepted !== true) return summary.errors[0] ?? 'submission rejected by strict schema'
  if (summary.claim?.status === 'blocked') return 'accepted strict blocked wrapper as review input; not submitted owner evidence'
  if (summary.claim?.status === 'rejected') return 'accepted strict rejected-status wrapper as review input; not submitted owner evidence'
  return 'accepted strict submitted evidence wrapper with bound raw evidence'
}

function auditEntryForSubmission(filePath, submission, summary) {
  return auditEntryForParsedFile(
    filePath,
    submission,
    auditClassificationForSubmission(summary),
    auditReasonForSubmission(summary),
    {
      submittedAt: summary.submittedAt,
      rawEvidencePath: summary.rawEvidencePath,
      rawEvidenceSha256: summary.rawEvidenceSha256,
      rawEvidenceSizeBytes: summary.rawEvidenceSizeBytes,
      rawEvidenceMtime: summary.rawEvidenceMtime,
      rawEvidenceFileSha256: summary.rawEvidenceFile?.sha256 ?? null,
      rawEvidenceFileSizeBytes: summary.rawEvidenceFile?.sizeBytes ?? null,
      rawEvidenceFileMtime: summary.rawEvidenceFile?.mtime ?? null,
      errorCount: summary.errors.length
    }
  )
}

function auditEntryForSymlinkSubmissionFile(filePath, reason) {
  return {
    ...auditSymlinkMetadata(filePath),
    classification: 'parse-error',
    reason,
    schemaVersion: null,
    ownerActionId: null,
    gateId: null,
    rawEvidenceKind: null
  }
}

function auditEntryForHardlinkSubmissionFile(filePath, reason) {
  return {
    ...auditHardlinkMetadata(filePath),
    classification: 'parse-error',
    reason,
    schemaVersion: null,
    ownerActionId: null,
    gateId: null,
    rawEvidenceKind: null
  }
}

function auditEntryForParseError(filePath, error) {
  return {
    ...auditFileMetadata(filePath),
    classification: 'parse-error',
    reason: error instanceof Error ? error.message : String(error),
    schemaVersion: null,
    ownerActionId: null,
    gateId: null,
    rawEvidenceKind: null
  }
}

function resolveGitDir(repoRoot = rootDir) {
  const gitPath = join(repoRoot, '.git')
  if (!existsSync(gitPath)) return null
  const stat = statSync(gitPath)
  if (stat.isDirectory()) return gitPath
  if (!stat.isFile()) return null
  const content = readFileSync(gitPath, 'utf8').trim()
  const match = /^gitdir:\s*(.+)$/i.exec(content)
  return match ? resolve(repoRoot, match[1].trim()) : null
}

function readPackedRef(gitDir, refName) {
  const packedRefs = readTextIfExists(join(gitDir, 'packed-refs'))
  if (!packedRefs) return null
  for (const line of packedRefs.split(/\r?\n/u)) {
    if (line.startsWith('#') || line.startsWith('^') || line.trim().length === 0) continue
    const [commit, ref] = line.trim().split(/\s+/u)
    if (ref === refName && FULL_GIT_COMMIT_RE.test(commit)) return commit
  }
  return null
}

function readCurrentGitRevision(repoRoot = rootDir) {
  const sourceManifest = buildR9SourceManifest(repoRoot)
  const gitDir = resolveGitDir(repoRoot)
  if (!gitDir) {
    return { available: false, branch: null, commit: null, sourceManifestSha256: sourceManifest.sha256, sourceManifestFileCount: sourceManifest.fileCount, gitDir: null, error: '.git directory could not be resolved' }
  }
  const head = readTextIfExists(join(gitDir, 'HEAD'))?.trim() ?? null
  if (!head) {
    return { available: false, branch: null, commit: null, sourceManifestSha256: sourceManifest.sha256, sourceManifestFileCount: sourceManifest.fileCount, gitDir: relativeToRoot(gitDir), error: 'HEAD could not be read' }
  }
  if (!head.startsWith('ref:')) {
    return {
      available: FULL_GIT_COMMIT_RE.test(head),
      branch: '(detached)',
      commit: FULL_GIT_COMMIT_RE.test(head) ? head : null,
      sourceManifestSha256: sourceManifest.sha256,
      sourceManifestFileCount: sourceManifest.fileCount,
      gitDir: relativeToRoot(gitDir),
      error: FULL_GIT_COMMIT_RE.test(head) ? null : 'detached HEAD is not a full commit hash'
    }
  }

  const refName = head.slice('ref:'.length).trim()
  const branch = refName.startsWith('refs/heads/') ? refName.slice('refs/heads/'.length) : refName
  const looseRef = readTextIfExists(join(gitDir, ...refName.split('/')))?.trim() ?? null
  const commit = FULL_GIT_COMMIT_RE.test(looseRef) ? looseRef : readPackedRef(gitDir, refName)
  return {
    available: FULL_GIT_COMMIT_RE.test(commit) && typeof branch === 'string' && branch.length > 0,
    branch,
    commit: FULL_GIT_COMMIT_RE.test(commit) ? commit : null,
    sourceManifestSha256: sourceManifest.sha256,
    sourceManifestFileCount: sourceManifest.fileCount,
    gitDir: relativeToRoot(gitDir),
    error: FULL_GIT_COMMIT_RE.test(commit) ? null : `commit for ${refName} could not be resolved`
  }
}

function listSubmissionFiles(submissionDir) {
  if (!existsSync(submissionDir)) return []
  return readdirSync(submissionDir, { withFileTypes: true })
    .filter(entry => (entry.isFile() || entry.isSymbolicLink()) && entry.name.endsWith('.json'))
    .map(entry => join(submissionDir, entry.name))
    .sort((left, right) => left.localeCompare(right))
}

function validateTemplateFile(parsed, filePath) {
  const errors = []
  const templateSchemaVersions = new Set([SUBMISSION_TEMPLATE_SCHEMA_VERSION, RAW_EVIDENCE_TEMPLATE_SCHEMA_VERSION])
  if (!templateSchemaVersions.has(parsed?.schemaVersion)) return null
  const unexpected = unexpectedKeys(parsed, ALLOWED_TEMPLATE_KEYS)
  if (unexpected.length > 0) errors.push(`unknown template fields: ${unexpected.join(', ')}`)
  if (parsed.templateOnly !== true) errors.push('templateOnly must be true for owner evidence template files')
  if (parsed.doNotSubmitAsEvidence !== true) errors.push('doNotSubmitAsEvidence must be true for owner evidence template files')
  if (typeof parsed.description !== 'string' || parsed.description.trim().length === 0) {
    errors.push('template description must be a non-empty string')
  }
  if (parsed.generatedFor !== 'r9-owner-evidence-submissions') {
    errors.push('generatedFor must be r9-owner-evidence-submissions')
  }
  if (!isTemplatePayloadShape(parsed.submission)) errors.push('template submission must be an object or non-empty object array')
  if (!isTemplatePayloadShape(parsed.rawEvidence)) errors.push('template rawEvidence must be an object or non-empty object array')
  errors.push(...validateTemplateReviewGuidance(parsed))
  errors.push(...findForbiddenCompletionAssertions(parsed, { path: 'template' }))
  const reviewGuidanceEntries = templatePayloadArray(parsed.reviewGuidance)
  return {
    skipped: errors.length === 0,
    summary: {
      file: relativeToRoot(filePath),
      schemaVersion: parsed.schemaVersion,
      reviewGuidanceKindCount: reviewGuidanceEntries.length,
      reviewGuidanceRuleCount: reviewGuidanceEntries.reduce((sum, guidance) =>
        sum + (Array.isArray(guidance.requiredSemanticRules) ? guidance.requiredSemanticRules.length : 0), 0),
      errors
    }
  }
}

function validateClosureReviewDecisionFile(parsed, filePath, { currentRevision = readCurrentGitRevision() } = {}) {
  if (parsed?.schemaVersion !== CLOSURE_REVIEW_DECISION_SCHEMA_VERSION) return null
  const errors = []
  const action = REQUIRED_ACTIONS[parsed?.ownerActionId]
  const expectedDecisionFileName = plannedClosureReviewDecisionFileName(parsed?.ownerActionId)
  const actualDecisionFileName = basename(filePath)

  const unexpected = unexpectedKeys(parsed, ALLOWED_CLOSURE_REVIEW_DECISION_KEYS)
  if (unexpected.length > 0) errors.push(`unknown closure-review decision fields: ${unexpected.join(', ')}`)
  if (!action) errors.push('closure-review decision ownerActionId must match a current R9 owner action')
  if (action && parsed?.gateId !== action.gateId) {
    errors.push(`closure-review decision gateId must be ${action.gateId}`)
  }
  if (expectedDecisionFileName === null || !plannedSubmissionFileNameIsSafe(expectedDecisionFileName)) {
    errors.push('planned closure-review decision file name must be path-safe')
  } else {
    if (parsed?.plannedDecisionFileName !== expectedDecisionFileName) {
      errors.push(`plannedDecisionFileName must be ${expectedDecisionFileName}`)
    }
    if (actualDecisionFileName !== expectedDecisionFileName) {
      errors.push(`closure-review decision file name must match planned decision file name ${expectedDecisionFileName}`)
    }
  }
  if (!sameStrings(parsed?.requiredRawEvidenceKinds, action?.requiredRawEvidenceKinds ?? [])) {
    errors.push('closure-review decision requiredRawEvidenceKinds must match the owner action')
  }
  if (!Array.isArray(parsed?.acceptedSubmissionFileSha256s) || !parsed.acceptedSubmissionFileSha256s.every(isSha256)) {
    errors.push('closure-review decision acceptedSubmissionFileSha256s must be an array of lowercase sha256 values')
  }
  if (!Array.isArray(parsed?.acceptedRawEvidenceFileSha256s) || !parsed.acceptedRawEvidenceFileSha256s.every(isSha256)) {
    errors.push('closure-review decision acceptedRawEvidenceFileSha256s must be an array of lowercase sha256 values')
  }
  if (parsed?.sourceOwnerEvidenceReport !== CURRENT_OWNER_EVIDENCE_SUBMISSIONS_RELATIVE_PATH) {
    errors.push(`closure-review decision sourceOwnerEvidenceReport must be ${CURRENT_OWNER_EVIDENCE_SUBMISSIONS_RELATIVE_PATH}`)
  }
  if (parsed?.sourceReadinessLedger !== CURRENT_FINAL_READINESS_RELATIVE_PATH) {
    errors.push(`closure-review decision sourceReadinessLedger must be ${CURRENT_FINAL_READINESS_RELATIVE_PATH}`)
  }
  if (!parsed?.currentRevision || typeof parsed.currentRevision !== 'object' || Array.isArray(parsed.currentRevision)) {
    errors.push('closure-review decision currentRevision must be an object')
  } else {
    if (parsed.currentRevision.branch !== currentRevision.branch) {
      errors.push('closure-review decision currentRevision.branch must match current branch')
    }
    if (!FULL_GIT_COMMIT_RE.test(parsed.currentRevision.commit) || parsed.currentRevision.commit !== currentRevision.commit) {
      errors.push('closure-review decision currentRevision.commit must match current HEAD')
    }
  }
  if (typeof parsed?.reviewer !== 'string' || parsed.reviewer.trim().length === 0) {
    errors.push('closure-review decision reviewer must be a non-empty string')
  }
  if (!isIsoTimestamp(parsed?.reviewedAt)) {
    errors.push('closure-review decision reviewedAt must be an ISO timestamp string')
  }
  if (!CLOSURE_REVIEW_DECISIONS.includes(parsed?.decision)) {
    errors.push(`closure-review decision decision must be one of ${CLOSURE_REVIEW_DECISIONS.join(', ')}`)
  }
  if (parsed?.decision === 'approved-for-product-gate-closure') {
    if (!Array.isArray(parsed?.acceptedSubmissionFileSha256s) || parsed.acceptedSubmissionFileSha256s.length === 0) {
      errors.push('approved closure-review decision must reference at least one accepted submission hash')
    }
    if (!Array.isArray(parsed?.acceptedRawEvidenceFileSha256s) || parsed.acceptedRawEvidenceFileSha256s.length === 0) {
      errors.push('approved closure-review decision must reference at least one accepted raw evidence hash')
    }
  }
  if (typeof parsed?.summary !== 'string' || parsed.summary.trim().length === 0) {
    errors.push('closure-review decision summary must be a non-empty string')
  }
  errors.push(...findForbiddenCompletionAssertions({ summary: parsed?.summary }, {
    path: 'closure-review decision'
  }))

  return {
    skipped: errors.length === 0,
    summary: {
      file: relativeToRoot(filePath),
      schemaVersion: parsed.schemaVersion,
      ownerActionId: parsed?.ownerActionId ?? null,
      gateId: parsed?.gateId ?? null,
      plannedDecisionFileName: parsed?.plannedDecisionFileName ?? null,
      requiredRawEvidenceKinds: Array.isArray(parsed?.requiredRawEvidenceKinds)
        ? parsed.requiredRawEvidenceKinds.slice()
        : [],
      acceptedSubmissionFileSha256s: Array.isArray(parsed?.acceptedSubmissionFileSha256s)
        ? parsed.acceptedSubmissionFileSha256s.slice()
        : [],
      acceptedRawEvidenceFileSha256s: Array.isArray(parsed?.acceptedRawEvidenceFileSha256s)
        ? parsed.acceptedRawEvidenceFileSha256s.slice()
        : [],
      sourceOwnerEvidenceReport: parsed?.sourceOwnerEvidenceReport ?? null,
      sourceReadinessLedger: parsed?.sourceReadinessLedger ?? null,
      currentRevision: parsed?.currentRevision ?? null,
      reviewer: parsed?.reviewer ?? null,
      reviewedAt: parsed?.reviewedAt ?? null,
      decision: parsed?.decision ?? null,
      errors
    }
  }
}

function unexpectedKeys(value, allowed) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return []
  return Object.keys(value).filter(key => !allowed.has(key))
}

function templatePayloadArray(value) {
  if (Array.isArray(value)) return value.filter(item => item && typeof item === 'object' && !Array.isArray(item))
  return value && typeof value === 'object' ? [value] : []
}

function validateTemplateReviewGuidance(parsed) {
  const errors = []
  if (!isTemplatePayloadShape(parsed?.reviewGuidance)) {
    return ['template reviewGuidance must be an object or non-empty object array']
  }

  const submissions = templatePayloadArray(parsed.submission)
  const rawEvidences = templatePayloadArray(parsed.rawEvidence)
  const guidanceEntries = templatePayloadArray(parsed.reviewGuidance)
  if (guidanceEntries.length !== submissions.length || guidanceEntries.length !== rawEvidences.length) {
    errors.push('template reviewGuidance must have one entry per submission/rawEvidence payload')
  }

  guidanceEntries.forEach((guidance, index) => {
    const unexpected = unexpectedKeys(guidance, ALLOWED_TEMPLATE_REVIEW_GUIDANCE_KEYS)
    if (unexpected.length > 0) errors.push(`unknown template reviewGuidance fields: ${unexpected.join(', ')}`)
    if (guidance.templateOnly !== true) errors.push('template reviewGuidance.templateOnly must be true')
    if (guidance.doNotSubmitAsEvidence !== true) errors.push('template reviewGuidance.doNotSubmitAsEvidence must be true')

    const submission = submissions[index] ?? {}
    const rawEvidence = rawEvidences[index] ?? {}
    const action = REQUIRED_ACTIONS[guidance.ownerActionId]
    const kind = guidance.rawEvidenceKind
    if (!action) errors.push('template reviewGuidance.ownerActionId must match a current R9 owner action')
    if (action && !action.requiredRawEvidenceKinds.includes(kind)) {
      errors.push(`template reviewGuidance.rawEvidenceKind must be one of ${action.requiredRawEvidenceKinds.join(', ')}`)
    }
    if (guidance.ownerActionId !== submission.ownerActionId || guidance.ownerActionId !== rawEvidence.ownerActionId) {
      errors.push('template reviewGuidance.ownerActionId must match submission and rawEvidence payloads')
    }
    if (guidance.gateId !== submission.gateId || guidance.gateId !== rawEvidence.gateId || guidance.gateId !== action?.gateId) {
      errors.push('template reviewGuidance.gateId must match the owner action, submission, and rawEvidence payloads')
    }
    if (guidance.rawEvidenceKind !== submission.rawEvidenceKind || guidance.rawEvidenceKind !== rawEvidence.rawEvidenceKind) {
      errors.push('template reviewGuidance.rawEvidenceKind must match submission and rawEvidence payloads')
    }
    if (action && action.requiredRawEvidenceKinds.includes(kind)) {
      const expectedRawEvidencePath = plannedRawEvidenceRelativePath(guidance.ownerActionId, kind)
      if (submission.rawEvidencePath !== expectedRawEvidencePath) {
        errors.push(`template submission.rawEvidencePath must match planned raw evidence filename ${expectedRawEvidencePath}`)
      }
    }
    if (!sameStrings(guidance.requiredObservationKeys, REQUIRED_RAW_OBSERVATION_KEYS_BY_KIND[kind] ?? [])) {
      errors.push('template reviewGuidance.requiredObservationKeys must match the verifier contract')
    }
    if (!sameStrings(guidance.requiredSemanticRules, REQUIRED_RAW_SEMANTIC_RULES_BY_KIND[kind] ?? [])) {
      errors.push('template reviewGuidance.requiredSemanticRules must match the verifier contract')
    }
    if (!sameStrings(guidance.strictSubmissionWrapperAllowedKeys, Array.from(ALLOWED_SUBMISSION_KEYS))) {
      errors.push('template reviewGuidance.strictSubmissionWrapperAllowedKeys must match the strict wrapper schema')
    }
    if (!sameStrings(guidance.strictRawEvidenceAllowedKeys, Array.from(ALLOWED_RAW_EVIDENCE_KEYS))) {
      errors.push('template reviewGuidance.strictRawEvidenceAllowedKeys must match the strict raw evidence schema')
    }
    if (!sameStrings(guidance.requiredWrapperBindings, REQUIRED_TEMPLATE_WRAPPER_BINDINGS)) {
      errors.push('template reviewGuidance.requiredWrapperBindings must match the verifier contract')
    }
    if (!sameStrings(guidance.requiredTimestampOrder, REQUIRED_TEMPLATE_TIMESTAMP_ORDER)) {
      errors.push('template reviewGuidance.requiredTimestampOrder must match the verifier contract')
    }
    if (!Array.isArray(guidance.forbiddenWrapperFields) || !guidance.forbiddenWrapperFields.includes('gateSpecific')) {
      errors.push('template reviewGuidance.forbiddenWrapperFields must include gateSpecific')
    }
    if (typeof guidance.completionBoundary !== 'string' || guidance.completionBoundary.trim().length === 0) {
      errors.push('template reviewGuidance.completionBoundary must be a non-empty string')
    }
  })

  return errors
}

function isSha256(value) {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
}

function isIsoTimestamp(value) {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value))
}

function isLaterThanWithTolerance(leftTimestamp, rightTimestamp, toleranceMs = RAW_EVIDENCE_MTIME_TOLERANCE_MS) {
  if (!isIsoTimestamp(leftTimestamp) || !isIsoTimestamp(rightTimestamp)) return false
  return Date.parse(leftTimestamp) - Date.parse(rightTimestamp) > toleranceMs
}

function isMeaningfulValue(value) {
  if (value === null || value === undefined) return false
  if (typeof value === 'string') return value.trim().length > 0
  if (Array.isArray(value)) return value.length > 0
  if (typeof value === 'object') return Object.keys(value).length > 0
  return true
}

function findTemplatePlaceholderValues(value, path = 'value') {
  const errors = []

  function visit(child, childPath) {
    if (typeof child === 'string') {
      if (TEMPLATE_PLACEHOLDER_VALUE_RE.test(child.trim())) {
        errors.push(`${childPath} must not contain an unresolved template placeholder value`)
      }
      return
    }
    if (Array.isArray(child)) {
      child.forEach((item, index) => visit(item, `${childPath}[${index}]`))
      return
    }
    if (child && typeof child === 'object') {
      for (const [key, item] of Object.entries(child)) {
        visit(item, `${childPath}.${key}`)
      }
    }
  }

  visit(value, path)
  return errors
}

function asFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function asBoolean(value) {
  return typeof value === 'boolean' ? value : null
}

function asStringArray(value) {
  return Array.isArray(value) && value.every(item => typeof item === 'string' && item.trim().length > 0)
    ? value.map(item => item.trim())
    : null
}

function includesAllStrings(actual, expected) {
  const normalized = new Set((actual ?? []).map(item => item.toLowerCase()))
  return expected.every(item => normalized.has(item.toLowerCase()))
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function parseClaudeDirectCompletionCommand(command) {
  if (typeof command !== 'string') return null
  const match = /^pnpm verify:claude-completion-readiness -- --timeout-ms 60000 --max-budget-usd ((?:0|[1-9]\d*)(?:\.\d{1,2})?) --report (artifacts\/claude-completion-readiness\/[A-Za-z0-9._/-]+\.json)$/u.exec(command)
  if (!match) return null
  const maxBudgetUsd = Number(match[1])
  const reportPath = match[2]
  if (!Number.isFinite(maxBudgetUsd) || maxBudgetUsd <= 0 || maxBudgetUsd > 100) return null
  if (!isPortableRelativeArtifactPath(reportPath)) return null
  return { maxBudgetUsd, reportPath }
}

function p4AiAccuracyAcceptanceCommandIsCanonical(command) {
  if (typeof command !== 'string') return false
  const match = /^pnpm bench:p4\.2-b:acceptance(?: -- --max-budget-usd=((?:0|[1-9]\d*)(?:\.\d{1,2})?))?$/u.exec(command)
  if (!match) return false
  if (match[1] === undefined) return true
  const maxBudgetUsd = Number(match[1])
  return Number.isFinite(maxBudgetUsd) && maxBudgetUsd > 0 && maxBudgetUsd <= 100
}

function readBoundJsonArtifact(observations, observationKey, context) {
  const descriptor = observations?.[observationKey]
  if (!isRecord(descriptor) || typeof descriptor.path !== 'string' || typeof context.rawEvidencePath !== 'string') {
    return null
  }
  try {
    return JSON.parse(readFileSync(resolve(dirname(context.rawEvidencePath), descriptor.path), 'utf8'))
  } catch {
    return null
  }
}

function validateClaudeDirectCompletionArtifact(observations, context = {}) {
  const report = readBoundJsonArtifact(observations, 'outputArtifact', context)
  if (!isRecord(report)) return [CLAUDE_DIRECT_COMPLETION_ARTIFACT_RULE]

  const approvedCommand = parseClaudeDirectCompletionCommand(context.rawEvidenceCommand)
  const resolveProbe = isRecord(report.resolveProbe) ? report.resolveProbe : null
  const descriptor = isRecord(resolveProbe?.descriptor) ? resolveProbe.descriptor : null
  const endpointProbe = isRecord(report.endpointProbe) ? report.endpointProbe : null
  const cliProbe = isRecord(report.cliProbe) ? report.cliProbe : null
  const directSmoke = isRecord(report.directSmoke) ? report.directSmoke : null
  const assertions = isRecord(report.assertions) ? report.assertions : null
  const descriptorPrefixArgs = Array.isArray(descriptor?.prefixArgs) && descriptor.prefixArgs.every(item => typeof item === 'string')
    ? descriptor.prefixArgs
    : null
  const directPrefixArgBasenames = Array.isArray(directSmoke?.prefixArgBasenames) && directSmoke.prefixArgBasenames.every(item => typeof item === 'string')
    ? directSmoke.prefixArgBasenames
    : null
  const expectedPrefixArgBasenames = descriptorPrefixArgs?.map(item => basename(item)) ?? null
  const rawCliDescriptor = typeof observations?.cliDescriptor === 'string' ? observations.cliDescriptor.toLowerCase() : ''
  const rawOutputReference = typeof observations?.outputReference === 'string' ? observations.outputReference : ''
  const generatedAtMs = isIsoTimestamp(report.generatedAt) ? Date.parse(report.generatedAt) : null
  const capturedAtMs = isIsoTimestamp(context.rawCapturedAt) ? Date.parse(context.rawCapturedAt) : null
  const allAssertionsPassed = assertions !== null &&
    Object.keys(assertions).length > 0 &&
    Object.values(assertions).every(value => value === true) &&
    [
      'resolveProbeRecorded',
      'endpointProbeRecorded',
      'claudeCliProbeRecorded',
      'claudeCliPrintOptionsSupported',
      'directSmokeRecorded',
      'directSmokeHasBoundedOutcome',
      'printDiagnosticsRecorded',
      'noSecretLikeOutput'
    ].every(key => assertions[key] === true)
  const expectedCommandBasename = typeof descriptor?.command === 'string' ? basename(descriptor.command) : null
  const directOutput = `${typeof directSmoke?.stdout === 'string' ? directSmoke.stdout : ''}\n${typeof directSmoke?.stderr === 'string' ? directSmoke.stderr : ''}`
  const prefixArgsMatch = expectedPrefixArgBasenames !== null &&
    directPrefixArgBasenames !== null &&
    expectedPrefixArgBasenames.length === directPrefixArgBasenames.length &&
    expectedPrefixArgBasenames.every((value, index) => value === directPrefixArgBasenames[index])
  const completionReadyMatches = report.completionReady === (
    resolveProbe?.ok === true && endpointProbe?.reachable === true && directSmoke?.ok === true
  )
  const qualifies =
    approvedCommand !== null &&
    report.schemaVersion === CLAUDE_DIRECT_COMPLETION_SCHEMA_VERSION &&
    report.proofKind === 'claude-completion-readiness' &&
    report.hostPlatform === 'win32' &&
    context.environment?.platform === 'win32' &&
    generatedAtMs !== null &&
    capturedAtMs !== null &&
    Math.abs(generatedAtMs - capturedAtMs) <= RAW_EVIDENCE_MTIME_TOLERANCE_MS &&
    !isLaterThanWithTolerance(report.generatedAt, context.submittedAt) &&
    Number.isInteger(report.durationMs) &&
    report.durationMs > 0 &&
    report.timeoutMs === 60_000 &&
    Number(report.maxBudgetUsd) === approvedCommand.maxBudgetUsd &&
    report.allPassed === true &&
    report.completionReady === true &&
    report.blocked === false &&
    completionReadyMatches &&
    allAssertionsPassed &&
    resolveProbe?.ok === true &&
    resolveProbe.status === 0 &&
    resolveProbe.signal === null &&
    resolveProbe.timedOut === false &&
    typeof descriptor?.command === 'string' &&
    descriptor.command.trim().length > 0 &&
    descriptorPrefixArgs !== null &&
    typeof descriptor.useShell === 'boolean' &&
    typeof descriptor.source === 'string' &&
    descriptor.source.trim().length > 0 &&
    endpointProbe?.reachable === true &&
    Number.isInteger(endpointProbe.status) &&
    cliProbe?.attempted === true &&
    cliProbe.ok === true &&
    cliProbe.status === 0 &&
    cliProbe.signal === null &&
    cliProbe.timedOut === false &&
    isRecord(cliProbe.supportedOptions) &&
    ['--print', '--output-format', '--max-budget-usd', '--settings', '--permission-mode', '--allowedTools']
      .every(option => cliProbe.supportedOptions[option] === true) &&
    directSmoke?.attempted === true &&
    directSmoke.ok === true &&
    directSmoke.status === 0 &&
    directSmoke.signal === null &&
    directSmoke.timedOut === false &&
    directSmoke.tokenObserved === true &&
    directSmoke.expectedToken === CLAUDE_DIRECT_COMPLETION_EXPECTED_TOKEN &&
    directSmoke.commandSource === descriptor.source &&
    typeof directSmoke.commandBasename === 'string' &&
    expectedCommandBasename !== null &&
    directSmoke.commandBasename.toLowerCase() === expectedCommandBasename.toLowerCase() &&
    prefixArgsMatch &&
    Number.isInteger(directSmoke.durationMs) &&
    directSmoke.durationMs > 0 &&
    directSmoke.durationMs <= report.durationMs &&
    directOutput.includes(CLAUDE_DIRECT_COMPLETION_EXPECTED_TOKEN) &&
    asBoolean(observations.completionObserved) === true &&
    rawCliDescriptor.includes(expectedCommandBasename.toLowerCase()) &&
    rawCliDescriptor.includes(`useshell=${String(descriptor.useShell)}`) &&
    rawOutputReference.includes('directSmoke.status=0') &&
    rawOutputReference.includes('directSmoke.tokenObserved=true') &&
    rawOutputReference.includes(`directSmoke.expectedToken=${CLAUDE_DIRECT_COMPLETION_EXPECTED_TOKEN}`)

  return qualifies ? [] : [CLAUDE_DIRECT_COMPLETION_ARTIFACT_RULE]
}

function validateP4AiAccuracyAcceptanceArtifact(observations, context = {}) {
  const report = readBoundJsonArtifact(observations, 'oracleArtifact', context)
  if (!isRecord(report)) {
    return [P4_AI_ACCURACY_ACCEPTANCE_IDENTITY_RULE, P4_AI_ACCURACY_ACCEPTANCE_BODY_RULE]
  }

  const errors = []
  const runStartedAt = asFiniteNumber(report.runStartedAt)
  const runFinishedAt = asFiniteNumber(report.runFinishedAt)
  const generatedAtMs = isIsoTimestamp(report.generatedAt) ? Date.parse(report.generatedAt) : null
  const capturedAtMs = isIsoTimestamp(context.rawCapturedAt) ? Date.parse(context.rawCapturedAt) : null
  const durationMinutes = asFiniteNumber(report.durationMinutes)
  const runDurationMs = runStartedAt !== null && runFinishedAt !== null
    ? runFinishedAt - runStartedAt
    : null
  const identityValid =
    p4AiAccuracyAcceptanceCommandIsCanonical(context.rawEvidenceCommand) &&
    report.schemaVersion === P4_AI_ACCURACY_ACCEPTANCE_SCHEMA_VERSION &&
    report.proofKind === 'p4-ai-accuracy-acceptance' &&
    report.hostPlatform === 'win32' &&
    context.environment?.platform === 'win32' &&
    generatedAtMs !== null &&
    capturedAtMs !== null &&
    runStartedAt !== null &&
    Number.isInteger(runStartedAt) &&
    runStartedAt > 0 &&
    runFinishedAt !== null &&
    Number.isInteger(runFinishedAt) &&
    runFinishedAt > runStartedAt &&
    generatedAtMs >= runFinishedAt &&
    generatedAtMs - runFinishedAt <= 300_000 &&
    Math.abs(capturedAtMs - runFinishedAt) <= RAW_EVIDENCE_MTIME_TOLERANCE_MS &&
    !isLaterThanWithTolerance(report.generatedAt, context.submittedAt) &&
    durationMinutes !== null &&
    durationMinutes >= 30 &&
    runDurationMs !== null &&
    runDurationMs >= durationMinutes * 60_000 &&
    report.expectedCompletions === 6 &&
    report.sampleIntervalMs === 5_000 &&
    report.activeAlias === 'p4-active' &&
    report.idleAlias === 'p4-idle' &&
    typeof report.completionEventsPath === 'string' &&
    report.completionEventsPath.trim().toLowerCase().endsWith('.jsonl') &&
    typeof report.processObservationsPath === 'string' &&
    report.processObservationsPath.trim().toLowerCase().endsWith('p4-process-observations.json') &&
    Array.isArray(report.processObservationErrors) &&
    report.processObservationErrors.length === 0 &&
    report.allowShort === false &&
    report.acceptanceEligible === true &&
    report.label === 'BENCH-P4.2-b' &&
    report.passed === true
  if (!identityValid) errors.push(P4_AI_ACCURACY_ACCEPTANCE_IDENTITY_RULE)

  const checks = Array.isArray(report.checks) ? report.checks : []
  const samples = Array.isArray(report.samples) ? report.samples : []
  const summary = isRecord(report.summary) ? report.summary : null
  const checksByMessage = new Map(checks.map(check => [isRecord(check) ? check.message : null, check]))
  const checkSetValid = checks.length === P4_AI_ACCURACY_ACCEPTANCE_CHECK_MESSAGES.length &&
    checksByMessage.size === P4_AI_ACCURACY_ACCEPTANCE_CHECK_MESSAGES.length &&
    P4_AI_ACCURACY_ACCEPTANCE_CHECK_MESSAGES.every(message => {
      const check = checksByMessage.get(message)
      return isRecord(check) && check.pass === true && isRecord(check.details)
    })
  const [
    eligibilityCheck,
    twoInstancesCheck,
    activeCompletionCheck,
    idleFalsePositiveCheck,
    ingestionCheck,
    externalMatchCheck,
    delayCheck,
    strongReportCheck
  ] = P4_AI_ACCURACY_ACCEPTANCE_CHECK_MESSAGES.map(message => checksByMessage.get(message))
  const completionEventCount = asFiniteNumber(observations?.completionEventCount)
  const maxSampleClaudeCount = Math.max(0, ...samples.map(sample => isRecord(sample) && Number.isInteger(sample.claudeCount) ? sample.claudeCount : 0))
  const maxObservedClaudeProcessCount = Math.max(0, ...samples.map(sample =>
    isRecord(sample) && Array.isArray(sample.observedClaudeProcesses) ? sample.observedClaudeProcesses.length : 0
  ))
  const lastSample = samples.at(-1)
  const minimumSampleCount = runDurationMs === null
    ? null
    : Math.max(2, Math.floor(runDurationMs / P4_AI_ACCURACY_ACCEPTANCE_MAX_SAMPLE_GAP_MS))
  const samplesValid =
    minimumSampleCount !== null &&
    samples.length >= minimumSampleCount &&
    runStartedAt !== null &&
    runFinishedAt !== null &&
    samples.every((sample, index) =>
      isRecord(sample) &&
      Number.isInteger(sample.ts) &&
      sample.ts >= runStartedAt &&
      sample.ts <= runFinishedAt &&
      (index === 0 || sample.ts > samples[index - 1].ts) &&
      (index === 0
        ? sample.ts - runStartedAt <= P4_AI_ACCURACY_ACCEPTANCE_MAX_SAMPLE_GAP_MS
        : sample.ts - samples[index - 1].ts <= P4_AI_ACCURACY_ACCEPTANCE_MAX_SAMPLE_GAP_MS) &&
      Number.isInteger(sample.elapsedMs) &&
      Math.abs(sample.elapsedMs - (sample.ts - runStartedAt)) <= RAW_EVIDENCE_MTIME_TOLERANCE_MS &&
      Number.isInteger(sample.activeCount) &&
      sample.activeCount >= 0 &&
      Number.isInteger(sample.aiTaskClaudeCount) &&
      sample.aiTaskClaudeCount >= 0 &&
      Number.isInteger(sample.claudeCount) &&
      sample.claudeCount >= 0 &&
      Array.isArray(sample.observedClaudeProcesses) &&
      sample.observedClaudeProcesses.every(processRow =>
        isRecord(processRow) &&
        Number.isInteger(processRow.pid) &&
        processRow.pid > 0 &&
        (processRow.alias === 'p4-active' || processRow.alias === 'p4-idle') &&
        typeof processRow.label === 'string' &&
        processRow.label.startsWith(processRow.alias) &&
        typeof processRow.processName === 'string' &&
        processRow.processName.trim().length > 0 &&
        ['@cometix/claude-code', '@anthropic-ai/claude-code', 'claude-path-shim'].includes(processRow.commandIdentity)
      ) &&
      sample.claudeCount === Math.max(sample.aiTaskClaudeCount, sample.observedClaudeProcesses.length) &&
      Number.isInteger(sample.oracleRecords) &&
      sample.oracleRecords >= 0 &&
      Array.isArray(sample.confidenceReports) &&
      Array.isArray(sample.history)
    ) &&
    isRecord(lastSample) &&
    lastSample.final === true &&
    lastSample.ts === runFinishedAt &&
    durationMinutes !== null &&
    lastSample.elapsedMs >= durationMinutes * 60_000 &&
    samples.filter(sample => isRecord(sample) && sample.final === true).length === 1
  const summaryValid =
    summary !== null &&
    Number.isInteger(summary.activeCompletions) &&
    summary.activeCompletions >= report.expectedCompletions &&
    Number.isInteger(summary.falsePositives) &&
    summary.falsePositives >= 0 &&
    summary.falsePositives <= 1 &&
    asFiniteNumber(summary.maxDelayMs) !== null &&
    summary.maxDelayMs >= 0 &&
    summary.maxDelayMs < 5_000 &&
    summary.missedEvents === 0 &&
    summary.oracleIngestionErrors === 0 &&
    summary.sampleCount === samples.length &&
    Number.isInteger(summary.strongReportCount) &&
    summary.strongReportCount > 0
  const checksMatchReport =
    checkSetValid &&
    eligibilityCheck.details.acceptanceEligible === report.acceptanceEligible &&
    eligibilityCheck.details.completionEvents === completionEventCount &&
    eligibilityCheck.details.durationMinutes === report.durationMinutes &&
    eligibilityCheck.details.expectedCompletions === report.expectedCompletions &&
    twoInstancesCheck.details.maxClaudeCount === maxSampleClaudeCount &&
    maxSampleClaudeCount >= 2 &&
    twoInstancesCheck.details.maxObservedClaudeProcessCount === maxObservedClaudeProcessCount &&
    maxObservedClaudeProcessCount >= 2 &&
    Array.isArray(twoInstancesCheck.details.processObservationErrors) &&
    twoInstancesCheck.details.processObservationErrors.length === 0 &&
    activeCompletionCheck.details.activeCompletions === summary?.activeCompletions &&
    activeCompletionCheck.details.expectedCompletions === report.expectedCompletions &&
    idleFalsePositiveCheck.details.falsePositives === summary?.falsePositives &&
    idleFalsePositiveCheck.details.limit === 1 &&
    Array.isArray(ingestionCheck.details.errors) &&
    ingestionCheck.details.errors.length === 0 &&
    ingestionCheck.details.errorCount === 0 &&
    externalMatchCheck.details.completionEvents === completionEventCount &&
    externalMatchCheck.details.missedEvents === summary?.missedEvents &&
    delayCheck.details.maxDelayMs === summary?.maxDelayMs &&
    delayCheck.details.limit === 5_000 &&
    strongReportCheck.details.strongReportCount === summary?.strongReportCount
  const bodyValid =
    checkSetValid &&
    samplesValid &&
    summaryValid &&
    checksMatchReport &&
    Array.isArray(report.oracleIngestionErrors) &&
    report.oracleIngestionErrors.length === 0 &&
    observations.oracleDurationMinutes === report.durationMinutes &&
    completionEventCount !== null &&
    completionEventCount >= 1 &&
    observations.acceptancePassed === report.passed
  if (!bodyValid) errors.push(P4_AI_ACCURACY_ACCEPTANCE_BODY_RULE)

  return errors
}

function samePositiveIntegerSet(left, right) {
  if (!Array.isArray(left) || !Array.isArray(right)) return false
  const normalized = values => Array.from(new Set(values))
    .filter(value => Number.isInteger(value) && value > 0)
    .sort((a, b) => a - b)
  const leftValues = normalized(left)
  const rightValues = normalized(right)
  return leftValues.length === left.length &&
    rightValues.length === right.length &&
    leftValues.length === rightValues.length &&
    leftValues.every((value, index) => value === rightValues[index])
}

function sameTemporalAttributionIntervals(left, right) {
  if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false
  const normalize = values => values.map(interval => ({
    processId: interval?.processId,
    startAt: interval?.startAt,
    endAt: interval?.endAt,
    source: interval?.source
  })).sort((a, b) =>
    Number(a.processId) - Number(b.processId) ||
    String(a.startAt).localeCompare(String(b.startAt))
  )
  const normalizedLeft = normalize(left)
  const normalizedRight = normalize(right)
  return normalizedLeft.every((interval, index) =>
    interval.processId === normalizedRight[index].processId &&
    interval.startAt === normalizedRight[index].startAt &&
    interval.endAt === normalizedRight[index].endAt &&
    interval.source === normalizedRight[index].source
  )
}

function validateTcpIpEtwArtifactBundle(trace, captureReportPath) {
  const artifacts = isRecord(trace?.artifacts) ? trace.artifacts : null
  if (!artifacts) return false
  const definitions = [
    ['etlPath', 'etlSizeBytes', 'etlSha256'],
    ['summaryPath', 'summarySizeBytes', 'summarySha256'],
    ['eventsPath', 'eventsSizeBytes', 'eventsSha256']
  ]
  const resolvedPaths = {}
  for (const [pathKey, sizeKey, hashKey] of definitions) {
    const value = artifacts[pathKey]
    if (typeof value !== 'string' || value.trim().length === 0) return false
    const artifactPath = isAbsolute(value)
      ? resolve(value)
      : resolve(dirname(captureReportPath), value)
    const insideCaptureDirectory = isInsideDirectory(dirname(captureReportPath), artifactPath)
    const insideProject = isInsideDirectory(rootDir, artifactPath)
    if ((!insideCaptureDirectory && !insideProject) || !existsSync(artifactPath)) return false
    let stat
    try {
      const linkStat = lstatSync(artifactPath)
      stat = statSync(artifactPath)
      if (!linkStat.isFile() || linkStat.isSymbolicLink() || stat.nlink !== 1) return false
    } catch {
      return false
    }
    if (!Number.isInteger(artifacts[sizeKey]) ||
        artifacts[sizeKey] < 1 ||
        artifacts[sizeKey] > MAX_BOUND_EVIDENCE_ARTIFACT_BYTES ||
        (pathKey === 'etlPath' && artifacts[sizeKey] > ZERO_EGRESS_ETW_SAFE_SIZE_LIMIT_BYTES) ||
        artifacts[sizeKey] !== stat.size ||
        !isSha256(artifacts[hashKey]) ||
        artifacts[hashKey] !== sha256File(artifactPath)) {
      return false
    }
    resolvedPaths[pathKey] = artifactPath
  }

  try {
    const eventsArtifact = JSON.parse(readFileSync(resolvedPaths.eventsPath, 'utf8').replace(/^\uFEFF/u, ''))
    const events = Array.isArray(eventsArtifact?.events)
      ? eventsArtifact.events
      : eventsArtifact?.events
        ? [eventsArtifact.events]
        : []
    const traceProcessIds = trace.postExportAttribution.processIds
    const eventRowsValid = events.every(event =>
      isRecord(event) &&
      event.providerName === ZERO_EGRESS_ETW_PROVIDER &&
      Number.isInteger(event.id) &&
      Number.isInteger(event.headerProcessId) &&
      traceProcessIds.includes(event.headerProcessId) &&
      Array.isArray(event.payloadProcessIds) &&
      event.payloadProcessIds.every(pid => Number.isInteger(pid) && pid > 0) &&
      Array.isArray(event.matchedTargetProcessIds) &&
      samePositiveIntegerSet(event.matchedTargetProcessIds, [event.headerProcessId]) &&
      isRecord(event.matchedAttributionInterval) &&
      event.matchedAttributionInterval.processId === event.headerProcessId &&
      isIsoTimestamp(event.matchedAttributionInterval.startAt) &&
      isIsoTimestamp(event.matchedAttributionInterval.endAt) &&
      isIsoTimestamp(event.timeCreated) &&
      Date.parse(event.timeCreated) >= Date.parse(event.matchedAttributionInterval.startAt) &&
      Date.parse(event.timeCreated) < Date.parse(event.matchedAttributionInterval.endAt) &&
      Array.isArray(event.remoteOrDestinationAddresses) &&
      ['non-loopback', 'loopback-or-unspecified', 'unclassified'].includes(event.addressClassification) &&
      (event.addressClassification === 'unclassified'
        ? event.remoteOrDestinationAddresses.length === 0
        : event.remoteOrDestinationAddresses.length > 0) &&
      isRecord(event.data) &&
      (event.message === null || typeof event.message === 'string')
    )
    if (eventsArtifact?.schemaVersion !== 'devhub-temporal-lineage-filtered-tcpip-etw-events-v3' ||
        eventsArtifact?.provider !== ZERO_EGRESS_ETW_PROVIDER ||
        !samePositiveIntegerSet(eventsArtifact?.processIds, traceProcessIds) ||
        eventsArtifact?.attributionMethod !== 'event-header-process-id-and-time-window' ||
        !sameTemporalAttributionIntervals(
          eventsArtifact?.attributionIntervals,
          trace.postExportAttribution.intervals
        ) ||
        eventsArtifact?.providerStreamMethod !== 'System.Diagnostics.Eventing.Reader.EventLogReader' ||
        eventsArtifact?.postExportAttributionRequired !== true ||
        eventsArtifact?.rawProviderFilterMayEmitUnattributedEvents !== true ||
        eventsArtifact?.scannedEventCount !== trace.scannedEventCount ||
        eventsArtifact?.providerEventCount !== trace.providerEventCount ||
        eventsArtifact?.pidMatchedEventCount !== trace.pidMatchedEventCount ||
        eventsArtifact?.temporalExcludedEventCount !== trace.temporalExcludedEventCount ||
        !Number.isInteger(eventsArtifact?.scannedEventCount) ||
        eventsArtifact.scannedEventCount < 0 ||
        !Number.isInteger(eventsArtifact?.providerEventCount) ||
        eventsArtifact.providerEventCount < 0 ||
        eventsArtifact.providerEventCount > eventsArtifact.scannedEventCount ||
        !Number.isInteger(eventsArtifact?.pidMatchedEventCount) ||
        eventsArtifact.pidMatchedEventCount < 0 ||
        eventsArtifact.pidMatchedEventCount > eventsArtifact.providerEventCount ||
        !Number.isInteger(eventsArtifact?.temporalExcludedEventCount) ||
        eventsArtifact.temporalExcludedEventCount < 0 ||
        eventsArtifact?.eventCount !== events.length ||
        eventsArtifact.eventCount + eventsArtifact.temporalExcludedEventCount !==
          eventsArtifact.pidMatchedEventCount ||
        eventsArtifact.eventCount !== trace.eventCount ||
        eventsArtifact?.addressBearingEventCount !== trace.addressBearingEventCount ||
        eventsArtifact?.nonLoopbackEventCount !== trace.nonLoopbackEventCount ||
        eventsArtifact?.loopbackOrUnspecifiedEventCount !== trace.loopbackOrUnspecifiedEventCount ||
        eventsArtifact?.unclassifiedEventCount !== trace.unclassifiedEventCount ||
        eventRowsValid !== true) {
      return false
    }
  } catch {
    return false
  }
  return true
}

function validateProcessStartWatcherArtifact(processTree, captureReportPath) {
  const watcher = isRecord(processTree?.processStartWatcher)
    ? processTree.processStartWatcher
    : null
  if (!watcher ||
      typeof watcher.eventsPath !== 'string' ||
      watcher.eventsPath.trim().length === 0 ||
      !Number.isInteger(watcher.eventsSizeBytes) ||
      watcher.eventsSizeBytes < 1 ||
      watcher.eventsSizeBytes > MAX_BOUND_EVIDENCE_ARTIFACT_BYTES ||
      !isSha256(watcher.eventsSha256)) {
    return false
  }
  const artifactPath = isAbsolute(watcher.eventsPath)
    ? resolve(watcher.eventsPath)
    : resolve(dirname(captureReportPath), watcher.eventsPath)
  if ((!isInsideDirectory(dirname(captureReportPath), artifactPath) &&
       !isInsideDirectory(rootDir, artifactPath)) ||
      !existsSync(artifactPath)) {
    return false
  }
  try {
    const linkStat = lstatSync(artifactPath)
    const stat = statSync(artifactPath)
    return linkStat.isFile() &&
      !linkStat.isSymbolicLink() &&
      stat.nlink === 1 &&
      stat.size === watcher.eventsSizeBytes &&
      sha256File(artifactPath) === watcher.eventsSha256
  } catch {
    return false
  }
}

function validateTcpIpEtwTrace(trace, captureReportPath) {
  if (!isRecord(trace)) return false
  const providerFilter = isRecord(trace.providerFilter) ? trace.providerFilter : null
  const providerProcessIds = Array.isArray(providerFilter?.processIds) ? providerFilter.processIds : []
  const processIds = Array.isArray(trace.postExportAttribution?.processIds)
    ? trace.postExportAttribution.processIds
    : []
  const attributionIntervals = Array.isArray(trace.postExportAttribution?.intervals)
    ? trace.postExportAttribution.intervals
    : []
  const eventCount = trace.eventCount
  const nonLoopbackEventCount = trace.nonLoopbackEventCount
  const attributionIntervalsValid = attributionIntervals.length > 0 &&
    processIds.every(processId => attributionIntervals.some(interval => interval?.processId === processId)) &&
    attributionIntervals.every((interval, index) => {
      const previous = attributionIntervals[index - 1]
      return isRecord(interval) &&
        Number.isInteger(interval.processId) &&
        processIds.includes(interval.processId) &&
        isIsoTimestamp(interval.startAt) &&
        isIsoTimestamp(interval.endAt) &&
        Date.parse(interval.startAt) >= Date.parse(trace.startedAt) &&
        Date.parse(interval.endAt) <= Date.parse(trace.endedAt) &&
        Date.parse(interval.endAt) > Date.parse(interval.startAt) &&
        typeof interval.source === 'string' &&
        interval.source.trim().length > 0 &&
        (!previous ||
          previous.processId !== interval.processId ||
          Date.parse(previous.endAt) <= Date.parse(interval.startAt))
    })
  return trace.schemaVersion === 'devhub-temporal-lineage-filtered-tcpip-etw-trace-v3' &&
    trace.provider === ZERO_EGRESS_ETW_PROVIDER &&
    typeof trace.sessionName === 'string' &&
    trace.sessionName.startsWith('DevHubR9ZeroEgress-') &&
    trace.namedSessionIsolation === true &&
    trace.statusProbe === 'logman query -ets' &&
    providerFilter?.enabled === true &&
    providerFilter?.processIdFilterEnabled === false &&
    providerProcessIds.length === 0 &&
    providerFilter?.requestedNonLoopbackOnly === true &&
    providerFilter?.rawTraceMayContainUnattributedEvents === true &&
    providerFilter?.ipv4Address === ZERO_EGRESS_ETW_IPV4_FILTER &&
    providerFilter?.ipv6Address === ZERO_EGRESS_ETW_IPV6_FILTER &&
    processIds.length > 0 &&
    processIds.every(pid => Number.isInteger(pid) && pid > 0) &&
    new Set(processIds).size === processIds.length &&
    isRecord(trace.postExportAttribution) &&
    trace.postExportAttribution.required === true &&
    trace.postExportAttribution.method === 'event-header-process-id-and-time-window' &&
    trace.postExportAttribution.temporalIntervalsRequired === true &&
    attributionIntervalsValid &&
    trace.eventStreamReader === 'System.Diagnostics.Eventing.Reader.EventLogReader' &&
    trace.maxTraceSizeMegabytes === ZERO_EGRESS_ETW_MAX_SIZE_MEGABYTES &&
    trace.maxTraceSizeBytes === ZERO_EGRESS_ETW_MAX_SIZE_BYTES &&
    trace.requiredTraceHeadroomBytes === ZERO_EGRESS_ETW_REQUIRED_HEADROOM_BYTES &&
    trace.safeTraceSizeLimitBytes === ZERO_EGRESS_ETW_SAFE_SIZE_LIMIT_BYTES &&
    trace.etlBelowSafeSizeLimit === true &&
    Array.isArray(trace.keywords) &&
    trace.keywords.length === ZERO_EGRESS_ETW_KEYWORDS.length &&
    sameStringSet(trace.keywords, ZERO_EGRESS_ETW_KEYWORDS) &&
    trace.level === ZERO_EGRESS_ETW_LEVEL &&
    isIsoTimestamp(trace.startedAt) &&
    isIsoTimestamp(trace.endedAt) &&
    Date.parse(trace.endedAt) >= Date.parse(trace.startedAt) &&
    asFiniteNumber(trace.durationSeconds) !== null &&
    trace.durationSeconds > 0 &&
    trace.startExitCode === 0 &&
    trace.statusExitCode === 0 &&
    trace.stopExitCode === 0 &&
    trace.exportExitCode === 0 &&
    Number.isInteger(trace.scannedEventCount) &&
    trace.scannedEventCount >= 0 &&
    Number.isInteger(trace.providerEventCount) &&
    trace.providerEventCount >= 0 &&
    trace.providerEventCount <= trace.scannedEventCount &&
    Number.isInteger(trace.pidMatchedEventCount) &&
    trace.pidMatchedEventCount >= 0 &&
    trace.pidMatchedEventCount <= trace.providerEventCount &&
    Number.isInteger(trace.temporalExcludedEventCount) &&
    trace.temporalExcludedEventCount >= 0 &&
    Number.isInteger(eventCount) &&
    eventCount >= 0 &&
    eventCount + trace.temporalExcludedEventCount === trace.pidMatchedEventCount &&
    Number.isInteger(trace.addressBearingEventCount) &&
    trace.addressBearingEventCount >= 0 &&
    Number.isInteger(nonLoopbackEventCount) &&
    nonLoopbackEventCount >= 0 &&
    Number.isInteger(trace.loopbackOrUnspecifiedEventCount) &&
    trace.loopbackOrUnspecifiedEventCount >= 0 &&
    Number.isInteger(trace.unclassifiedEventCount) &&
    trace.unclassifiedEventCount >= 0 &&
    trace.addressBearingEventCount === nonLoopbackEventCount + trace.loopbackOrUnspecifiedEventCount &&
    eventCount === trace.addressBearingEventCount + trace.unclassifiedEventCount &&
    trace.collectorPassed === true &&
    validateTcpIpEtwArtifactBundle(trace, captureReportPath)
}

function parseWfpProcessId(value) {
  if (typeof value !== 'string') return null
  const text = value.trim()
  if (/^0x[0-9a-f]+$/iu.test(text)) {
    const parsed = Number.parseInt(text.slice(2), 16)
    return Number.isInteger(parsed) && parsed > 0 && parsed <= 0x7fffffff ? parsed : null
  }
  if (!/^[0-9]+$/u.test(text)) return null
  const parsed = Number(text)
  return Number.isInteger(parsed) && parsed > 0 && parsed <= 0x7fffffff ? parsed : null
}

function classifyWfpDestinationAddress(value) {
  const address = String(value ?? '').trim().replace(/^\[([^[\]]+)\]$/u, '$1').toLowerCase()
  const family = isIP(address)
  if (family === 0) return 'unclassified'
  const addressType = family === 4 ? 'ipv4' : 'ipv6'
  const unspecified = new BlockList()
  unspecified.addAddress('0.0.0.0', 'ipv4')
  unspecified.addAddress('::', 'ipv6')
  if (unspecified.check(address, addressType)) return 'unclassified'
  const loopback = new BlockList()
  loopback.addSubnet('127.0.0.0', 8, 'ipv4')
  loopback.addAddress('::1', 'ipv6')
  return loopback.check(address, addressType) ? 'loopback-or-unspecified' : 'non-loopback'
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

function resolveVerifiedCaptureArtifact(captureReportPath, descriptor, keys) {
  if (!isRecord(descriptor)) return null
  const [pathKey, sizeKey, hashKey] = keys
  const value = descriptor[pathKey]
  if (typeof value !== 'string' || value.trim().length === 0) return null
  const artifactPath = isAbsolute(value)
    ? resolve(value)
    : resolve(dirname(captureReportPath), value)
  if ((!isInsideDirectory(dirname(captureReportPath), artifactPath) &&
       !isInsideDirectory(rootDir, artifactPath)) ||
      !existsSync(artifactPath)) {
    return null
  }
  try {
    const linkStat = lstatSync(artifactPath)
    const stat = statSync(artifactPath)
    if (!linkStat.isFile() ||
        linkStat.isSymbolicLink() ||
        stat.nlink !== 1 ||
        !Number.isInteger(descriptor[sizeKey]) ||
        descriptor[sizeKey] < 1 ||
        descriptor[sizeKey] > MAX_BOUND_EVIDENCE_ARTIFACT_BYTES ||
        descriptor[sizeKey] !== stat.size ||
        !isSha256(descriptor[hashKey]) ||
        descriptor[hashKey] !== sha256File(artifactPath)) {
      return null
    }
    return artifactPath
  } catch {
    return null
  }
}

function validateWfpTraceArtifactBundle(trace, captureReportPath) {
  const eventsPath = resolveVerifiedCaptureArtifact(
    captureReportPath,
    trace?.artifacts,
    ['eventsPath', 'eventsSizeBytes', 'eventsSha256']
  )
  if (!eventsPath) return false
  try {
    const artifact = JSON.parse(readFileSync(eventsPath, 'utf8').replace(/^\uFEFF/u, ''))
    if (!Array.isArray(artifact?.events)) return false
    const events = artifact.events
    const recordIds = new Set()
    const eventRowsValid = events.every(event => {
      const eventTime = wfpUtcTimeKey(event?.timeCreated)
      const intervalStart = wfpUtcTimeKey(event?.matchedAttributionInterval?.startAt)
      const intervalEnd = wfpUtcTimeKey(event?.matchedAttributionInterval?.endAt)
      const payloadValue = names => {
        const entries = Object.entries(event?.data ?? {}).filter(([name]) => names.includes(name.toLowerCase()))
        return entries.length === 1 ? entries[0][1] : null
      }
      if (!isRecord(event) ||
          event.providerName !== ZERO_EGRESS_WFP_PROVIDER ||
          !ZERO_EGRESS_WFP_EVENT_IDS.includes(event.id) ||
          !Number.isInteger(event.recordId) ||
          event.recordId <= 0 ||
          recordIds.has(event.recordId) ||
          eventTime === null ||
          !Number.isInteger(event.processId) ||
          !trace.processIds.includes(event.processId) ||
          typeof event.application !== 'string' ||
          event.application.trim().length === 0 ||
          ![ZERO_EGRESS_WFP_OUTBOUND_DIRECTION, ZERO_EGRESS_WFP_INBOUND_DIRECTION].includes(event.direction) ||
          !isRecord(event.matchedAttributionInterval) ||
          event.matchedAttributionInterval.processId !== event.processId ||
          intervalStart === null ||
          intervalEnd === null ||
          eventTime < intervalStart ||
          eventTime >= intervalEnd ||
          !isRecord(event.data) ||
          !Object.values(event.data).every(value => typeof value === 'string') ||
          parseWfpProcessId(payloadValue(['processid'])) !== event.processId ||
          payloadValue(['direction']) !== event.direction ||
          payloadValue(['application']) !== event.application ||
          !trace.attributionIntervals.some(interval => JSON.stringify(interval) === JSON.stringify(event.matchedAttributionInterval)) ||
          event.outcome !== (event.id === 5156 ? 'permitted' : 'blocked')) {
        return false
      }
      recordIds.add(event.recordId)
      if (event.direction === ZERO_EGRESS_WFP_OUTBOUND_DIRECTION) {
        const expectedClassification = classifyWfpDestinationAddress(event.destinationAddress)
        return expectedClassification !== 'unclassified' &&
          event.destinationClassification === expectedClassification &&
          payloadValue(['destaddress', 'destinationaddress']) === event.destinationAddress
      }
      return event.destinationClassification === null
    })
    return artifact?.schemaVersion === 'devhub-temporal-lineage-filtered-wfp-connections-v2' &&
      artifact?.provider === ZERO_EGRESS_WFP_PROVIDER &&
      samePositiveIntegerSet(artifact?.eventIds, ZERO_EGRESS_WFP_EVENT_IDS) &&
      samePositiveIntegerSet(artifact?.processIds, trace.processIds) &&
      artifact?.attributionMethod === 'event-data-process-id-and-time-window' &&
      artifact?.authoritativeProcessAttribution === true &&
      sameTemporalAttributionIntervals(artifact?.attributionIntervals, trace.attributionIntervals) &&
      artifact?.startedAt === trace.startedAt &&
      artifact?.endedAt === trace.endedAt &&
      wfpSummaryCountsValid(artifact) &&
      JSON.stringify(artifact.query) === JSON.stringify(trace.query) &&
      JSON.stringify(artifact.arrivalWait) === JSON.stringify(trace.arrivalWait) &&
      artifact.eventCount === events.length &&
      artifact.outboundEventCount === events.filter(event => event.direction === ZERO_EGRESS_WFP_OUTBOUND_DIRECTION).length &&
      artifact.inboundEventCount === events.filter(event => event.direction === ZERO_EGRESS_WFP_INBOUND_DIRECTION).length &&
      artifact.nonLoopbackOutboundEventCount === events.filter(event => event.destinationClassification === 'non-loopback').length &&
      artifact.loopbackOrUnspecifiedOutboundEventCount === events.filter(event => event.destinationClassification === 'loopback-or-unspecified').length &&
      artifact.scannedEventCount === trace.scannedEventCount &&
      artifact.foreignProcessEventCount === trace.foreignProcessEventCount &&
      artifact.unattributedEventCount === trace.unattributedEventCount &&
      artifact.pidMatchedEventCount === trace.pidMatchedEventCount &&
      artifact.unclassifiedTargetEventCount === trace.unclassifiedTargetEventCount &&
      artifact.temporalExcludedEventCount === trace.temporalExcludedEventCount &&
      artifact.eventCount === trace.eventCount &&
      artifact.outboundEventCount === trace.outboundEventCount &&
      artifact.inboundEventCount === trace.inboundEventCount &&
      artifact.unclassifiedDirectionEventCount === trace.unclassifiedDirectionEventCount &&
      artifact.nonLoopbackOutboundEventCount === trace.nonLoopbackOutboundEventCount &&
      artifact.loopbackOrUnspecifiedOutboundEventCount === trace.loopbackOrUnspecifiedOutboundEventCount &&
      artifact.unclassifiedOutboundEventCount === trace.unclassifiedOutboundEventCount &&
      eventRowsValid
  } catch {
    return false
  }
}

function validateWfpTrace(trace, captureReportPath) {
  if (!isRecord(trace)) return false
  const processIds = Array.isArray(trace.processIds) ? trace.processIds : []
  const intervals = Array.isArray(trace.attributionIntervals) ? trace.attributionIntervals : []
  const traceStart = wfpUtcTimeKey(trace.startedAt)
  const traceEnd = wfpUtcTimeKey(trace.endedAt)
  const intervalsValid = intervals.length > 0 &&
    processIds.every(processId => intervals.some(interval => interval?.processId === processId)) &&
    intervals.every((interval, index) => {
      const start = wfpUtcTimeKey(interval?.startAt)
      const end = wfpUtcTimeKey(interval?.endAt)
      return isRecord(interval) &&
        Number.isInteger(interval.processId) &&
        processIds.includes(interval.processId) &&
        start !== null && end !== null &&
        start >= traceStart && end <= traceEnd && end > start &&
        typeof interval.source === 'string' &&
        interval.source.trim().length > 0 &&
        intervals.slice(0, index).every(previous => previous.processId !== interval.processId ||
          wfpUtcTimeKey(previous.endAt) <= start)
    })
  return trace.schemaVersion === 'devhub-temporal-lineage-filtered-wfp-connections-v2' &&
    trace.provider === ZERO_EGRESS_WFP_PROVIDER &&
    samePositiveIntegerSet(trace.eventIds, ZERO_EGRESS_WFP_EVENT_IDS) &&
    processIds.length > 0 &&
    processIds.every(pid => Number.isInteger(pid) && pid > 0) &&
    new Set(processIds).size === processIds.length &&
    trace.attributionMethod === 'event-data-process-id-and-time-window' &&
    trace.authoritativeProcessAttribution === true &&
    traceStart !== null && traceEnd !== null && traceEnd > traceStart &&
    intervalsValid &&
    wfpSummaryCountsValid(trace) &&
    trace.unclassifiedDirectionEventCount === 0 &&
    trace.collectorPassed === true &&
    validateWfpTraceArtifactBundle(trace, captureReportPath)
}

function validateWfpAuditPolicySnapshot(snapshot, captureReportPath, expectedSetting) {
  return isRecord(snapshot) &&
    snapshot.setting === expectedSetting &&
    resolveVerifiedCaptureArtifact(
      captureReportPath,
      snapshot,
      ['artifactPath', 'artifactSizeBytes', 'artifactSha256']
    ) !== null
}

function validateWfpAuditPolicyLifecycle(lifecycle, captureReportPath) {
  if (!isRecord(lifecycle) ||
      lifecycle.schemaVersion !== 'devhub-wfp-audit-policy-lifecycle-v1' ||
      lifecycle.subcategoryGuid !== ZERO_EGRESS_WFP_AUDIT_SUBCATEGORY_GUID ||
      !Number.isInteger(lifecycle.ownerProcessId) ||
      lifecycle.ownerProcessId <= 0 ||
      !Number.isInteger(lifecycle.originalSetting) ||
      lifecycle.originalSetting < 0 ||
      lifecycle.originalSetting > 3 ||
      lifecycle.enabledSetting !== 3 ||
      lifecycle.enableVerified !== true ||
      lifecycle.restoreVerified !== true ||
      lifecycle.concurrentPolicyChangeDetected !== false ||
      lifecycle.pendingMarkerRemoved !== true ||
      typeof lifecycle.restoreApplied !== 'boolean') {
    return false
  }
  return validateWfpAuditPolicySnapshot(lifecycle.originalSnapshot, captureReportPath, lifecycle.originalSetting) &&
    validateWfpAuditPolicySnapshot(lifecycle.enabledSnapshot, captureReportPath, lifecycle.enabledSetting) &&
    validateWfpAuditPolicySnapshot(
      lifecycle.beforeRestoreSnapshot,
      captureReportPath,
      lifecycle.beforeRestoreSnapshot?.setting
    ) &&
    [lifecycle.originalSetting, lifecycle.enabledSetting].includes(lifecycle.beforeRestoreSnapshot.setting) &&
    validateWfpAuditPolicySnapshot(lifecycle.restoredSnapshot, captureReportPath, lifecycle.originalSetting)
}

function validateEtwControl(control, captureReportPath, expectedKind) {
  if (!isRecord(control) ||
      control.passed !== true ||
      control.authoritativeProcessAttribution !== true ||
      control.attributionMethod !== 'event-data-process-id-and-time-window' ||
      control.tcpIpDiagnosticPassed !== true ||
      !validateTcpIpEtwTrace(control.trace, captureReportPath) ||
      !validateWfpTrace(control.wfpTrace, captureReportPath)) {
    return false
  }
  const filteredProcessId = control.filteredProcessId
  const trafficProcessId = control.trafficProcessId
  const attempt = isRecord(control.trafficAttempt) ? control.trafficAttempt : null
  const traceProcessIds = control.trace.postExportAttribution.processIds
  const commonValid =
    Number.isInteger(filteredProcessId) &&
    filteredProcessId > 0 &&
    Number.isInteger(trafficProcessId) &&
    trafficProcessId > 0 &&
    samePositiveIntegerSet(traceProcessIds, [filteredProcessId]) &&
    samePositiveIntegerSet(control.wfpTrace.processIds, [filteredProcessId]) &&
    attempt?.schemaVersion === 'devhub-tcpip-etw-control-v1' &&
    isIsoTimestamp(attempt?.attemptedAt) &&
    isIsoTimestamp(attempt?.completedAt) &&
    Date.parse(attempt.completedAt) >= Date.parse(attempt.attemptedAt) &&
    attempt?.host === ZERO_EGRESS_ETW_CONTROL_HOST &&
    attempt?.port === ZERO_EGRESS_ETW_CONTROL_PORT &&
    attempt?.attempted === true &&
    typeof attempt?.connected === 'boolean' &&
    (attempt?.error === null || typeof attempt?.error === 'string')
  if (!commonValid) return false
  if (expectedKind === 'positive') {
    return filteredProcessId === trafficProcessId &&
      control.expectedMinimumNonLoopbackOutboundEventCount === 1 &&
      control.wfpTrace.nonLoopbackOutboundEventCount >= 1
  }
  const inertExit = isRecord(control.inertExit) ? control.inertExit : null
  return filteredProcessId !== trafficProcessId &&
    control.expectedNonLoopbackOutboundEventCount === 0 &&
    control.wfpTrace.nonLoopbackOutboundEventCount === 0 &&
    validateWfpTrace(control.trafficWfpTrace, captureReportPath) &&
    samePositiveIntegerSet(control.trafficWfpTrace.processIds, [trafficProcessId]) &&
    control.trafficWfpTrace.nonLoopbackOutboundEventCount >= 1 &&
    inertExit?.exitCode === 0 &&
    inertExit?.signal === null
}

function validateZeroEgressCaptureArtifact(observations, context = {}) {
  const descriptor = observations?.captureArtifact
  if (!isRecord(descriptor) || typeof descriptor.path !== 'string' || typeof context.rawEvidencePath !== 'string') {
    return [ZERO_EGRESS_ARTIFACT_IDENTITY_RULE, ZERO_EGRESS_ARTIFACT_CAPTURE_RULE]
  }

  let report
  const captureReportPath = resolve(dirname(context.rawEvidencePath), descriptor.path)
  try {
    report = JSON.parse(readFileSync(captureReportPath, 'utf8'))
  } catch {
    return [ZERO_EGRESS_ARTIFACT_IDENTITY_RULE, ZERO_EGRESS_ARTIFACT_CAPTURE_RULE]
  }

  const errors = []
  if ([NATIVE_G5_SCHEMA, NATIVE_G5_DEFERRED_SCHEMA].includes(report?.schemaVersion)) {
    if (!nativeG5CommandIsCurrent(report, context.rawEvidenceCommand)) errors.push('raw evidence command must match the exact source/request-bound native-g5 executable and argv')
    const identityValid = isIsoTimestamp(report.generatedAt) && !isLaterThanWithTolerance(report.generatedAt, context.submittedAt) && verifyNativeG5CaptureArtifact(report, captureReportPath)
    if (!identityValid) errors.push(ZERO_EGRESS_ARTIFACT_IDENTITY_RULE)
    if (observations.captureDurationSeconds !== report.durationSeconds || observations.appScoped !== true || observations.packetSummary?.nonLoopbackEndpointCount !== report.processNetwork?.nonLoopbackEndpointCount || !identityValid) errors.push(ZERO_EGRESS_ARTIFACT_CAPTURE_RULE)
    return errors
  }
  if (context.rawEvidenceCommand !== ZERO_EGRESS_CAPTURE_COMMAND) errors.push(`raw evidence command must match the exact zero-egress capture command: ${ZERO_EGRESS_CAPTURE_COMMAND}`)
  const preflight = isRecord(report?.preflight) ? report.preflight : null
  const administrator = isRecord(preflight?.administrator) ? preflight.administrator : null
  const durationSeconds = asFiniteNumber(report?.durationSeconds)
  const identityValid =
    isRecord(report) &&
    report.schemaVersion === ZERO_EGRESS_CAPTURE_SCHEMA_VERSION &&
    report.proofKind === 'zero-egress-capture' &&
    report.hostPlatform === 'win32' &&
    isIsoTimestamp(report.generatedAt) &&
    isIsoTimestamp(report.capturedAt) &&
    !isLaterThanWithTolerance(report.generatedAt, context.submittedAt) &&
    !isLaterThanWithTolerance(report.capturedAt, context.submittedAt) &&
    durationSeconds !== null &&
    durationSeconds >= 60 &&
    report.command === ZERO_EGRESS_TARGET_COMMAND &&
    report.allPassed === true &&
    report.appScopedPassed === true &&
    report.passed === true &&
    report.blocked === false &&
    preflight?.windows === true &&
    preflight?.pktmonAvailable === true &&
    preflight?.netshAvailable === true &&
    preflight?.logmanAvailable === true &&
    preflight?.tracerptAvailable === true &&
    preflight?.auditpolAvailable === true &&
    preflight?.ready === true &&
    administrator?.isAdministrator === true
  if (!identityValid) errors.push(ZERO_EGRESS_ARTIFACT_IDENTITY_RULE)

  const target = isRecord(report?.target) ? report.target : null
  const targetPid = target?.pid
  const processNetwork = isRecord(report?.processNetwork) ? report.processNetwork : null
  const processNetworkSamples = Array.isArray(report?.processNetworkSamples) ? report.processNetworkSamples : []
  const finalProcessNetworkSample = processNetworkSamples.at(-1)
  const processEtw = isRecord(report?.processEtw) ? report.processEtw : null
  const positiveControl = isRecord(processEtw?.positiveControl) ? processEtw.positiveControl : null
  const negativeControl = isRecord(processEtw?.negativeControl) ? processEtw.negativeControl : null
  const targetTrace = isRecord(processEtw?.targetTrace) ? processEtw.targetTrace : null
  const processTree = isRecord(processEtw?.processTree) ? processEtw.processTree : null
  const processWfp = isRecord(report?.processWfp) ? report.processWfp : null
  const targetWfpTrace = isRecord(processWfp?.targetTrace) ? processWfp.targetTrace : null
  const wfpAuditPolicy = isRecord(report?.wfpAuditPolicy) ? report.wfpAuditPolicy : null
  const baselineProcessIds = Array.isArray(processTree?.baselineProcessIds) ? processTree.baselineProcessIds : []
  const lineageProcessIds = Array.isArray(processTree?.lineageProcessIds) ? processTree.lineageProcessIds : []
  const traceAttributionProcessIds = Array.isArray(processTree?.traceAttributionProcessIds)
    ? processTree.traceAttributionProcessIds
    : []
  const dynamicDescendantProcessIds = Array.isArray(processTree?.dynamicDescendantProcessIds)
    ? processTree.dynamicDescendantProcessIds
    : []
  const baselineProcesses = Array.isArray(processTree?.baselineProcesses) ? processTree.baselineProcesses : []
  const baselineProcessById = new Map(baselineProcesses.map(processRow => [processRow?.processId, processRow]))
  const aggregateProcessIds = Array.isArray(processNetwork?.processIds) ? processNetwork.processIds : []
  const aggregateProcessIdSet = new Set(aggregateProcessIds)
  const sampledProcessIds = processNetworkSamples.flatMap(sample =>
    isRecord(sample) && Array.isArray(sample.processIds) ? sample.processIds : []
  )
  const sampledProcessIdSet = new Set(sampledProcessIds)
  const processIdsValid =
    aggregateProcessIds.length > 0 &&
    aggregateProcessIds.every(pid => Number.isInteger(pid) && pid > 0) &&
    aggregateProcessIdSet.size === aggregateProcessIds.length &&
    Number.isInteger(targetPid) &&
    aggregateProcessIdSet.has(targetPid) &&
    aggregateProcessIdSet.size === sampledProcessIdSet.size &&
    [...aggregateProcessIdSet].every(pid => sampledProcessIdSet.has(pid)) &&
    lineageProcessIds.length > 0 &&
    lineageProcessIds.every(pid => Number.isInteger(pid) && pid > 0) &&
    new Set(lineageProcessIds).size === lineageProcessIds.length &&
    lineageProcessIds.includes(targetPid) &&
    aggregateProcessIds.every(pid => lineageProcessIds.includes(pid))
  const samplesValid =
    processNetworkSamples.length >= 2 &&
    processNetworkSamples.every(sample =>
      isRecord(sample) &&
      sample.error === null &&
      sample.rootPid === targetPid &&
      isIsoTimestamp(sample.ts) &&
      Array.isArray(sample.processIds) &&
      sample.processIds.length > 0 &&
      sample.processIds.every(pid => Number.isInteger(pid) && pid > 0) &&
      new Set(sample.processIds).size === sample.processIds.length &&
      sample.processIds.includes(targetPid) &&
      sample.processIds.every(pid => lineageProcessIds.includes(pid)) &&
      Array.isArray(sample.processes) &&
      sample.processes.length === sample.processIds.length &&
      sample.processes.every(processRow =>
        isRecord(processRow) &&
        Number.isInteger(processRow.processId) &&
        sample.processIds.includes(processRow.processId) &&
        Number.isInteger(processRow.parentProcessId) &&
        processRow.parentProcessId >= 0 &&
        typeof processRow.name === 'string' &&
        processRow.name.trim().length > 0 &&
        isIsoTimestamp(processRow.creationTimeUtc) &&
        (processRow.processId !== targetPid ||
          baselineProcessById.get(targetPid)?.creationTimeUtc === processRow.creationTimeUtc)
      ) &&
      sample.nonLoopbackEndpointCount === 0 &&
      Array.isArray(sample.nonLoopbackEndpoints) &&
      sample.nonLoopbackEndpoints.length === 0 &&
      Array.isArray(sample.tcpConnections) &&
      Array.isArray(sample.udpEndpoints)
    )
  const finalSampleHasTarget =
    isRecord(finalProcessNetworkSample) &&
    Array.isArray(finalProcessNetworkSample.processIds) &&
    Number.isInteger(targetPid) &&
    finalProcessNetworkSample.processIds.includes(targetPid)
  const targetTraceValid =
    validateTcpIpEtwTrace(targetTrace, captureReportPath) &&
    targetTrace?.passed === true &&
    targetTrace?.diagnosticOnly === true &&
    targetTrace?.authoritativeProcessAttribution === false &&
    typeof targetTrace?.attributionLimitation === 'string' &&
    targetTrace.attributionLimitation.trim().length > 0 &&
    isIsoTimestamp(targetTrace?.measurementStartedAt) &&
    isIsoTimestamp(targetTrace?.measurementEndedAt) &&
    Date.parse(targetTrace.measurementEndedAt) >= Date.parse(targetTrace.measurementStartedAt) &&
    asFiniteNumber(targetTrace?.measurementDurationSeconds) !== null &&
    targetTrace.measurementDurationSeconds >= durationSeconds - 0.05 &&
    samePositiveIntegerSet(targetTrace?.postExportAttribution?.processIds, lineageProcessIds)
  const targetWfpTraceValid =
    validateWfpTrace(targetWfpTrace, captureReportPath) &&
    targetWfpTrace?.completeTrafficCoverage === true &&
    targetWfpTrace?.passed === true &&
    targetWfpTrace?.nonLoopbackOutboundEventCount === 0 &&
    targetWfpTrace?.unclassifiedOutboundEventCount === 0 &&
    wfpUtcTimeKey(targetWfpTrace?.measurementStartedAt) !== null &&
    wfpUtcTimeKey(targetWfpTrace?.measurementEndedAt) !== null &&
    wfpUtcTimeKey(targetWfpTrace.measurementEndedAt) >= wfpUtcTimeKey(targetWfpTrace.measurementStartedAt) &&
    asFiniteNumber(targetWfpTrace?.measurementDurationSeconds) !== null &&
    targetWfpTrace.measurementDurationSeconds >= durationSeconds - 0.05 &&
    samePositiveIntegerSet(targetWfpTrace?.processIds, lineageProcessIds) &&
    sameTemporalAttributionIntervals(
      targetWfpTrace?.attributionIntervals,
      processTree?.temporalAttributionIntervals
    )
  const processStartEventValid = event =>
    isRecord(event) &&
    isIsoTimestamp(event.observedAt) &&
    isIsoTimestamp(event.eventTimeUtc) &&
    Number.isInteger(event.processId) &&
    event.processId > 0 &&
    Number.isInteger(event.parentProcessId) &&
    event.parentProcessId >= 0 &&
    typeof event.processName === 'string' &&
    event.processName.trim().length > 0
  const processTreeValid =
    processTree?.schemaVersion === 'devhub-zero-egress-process-lineage-v2' &&
    processTree?.passed === true &&
    processTree?.stable === true &&
    processTree?.rootProcessId === targetPid &&
    baselineProcessIds.length > 0 &&
    baselineProcessIds.every(pid => Number.isInteger(pid) && pid > 0) &&
    new Set(baselineProcessIds).size === baselineProcessIds.length &&
    baselineProcessIds.includes(targetPid) &&
    baselineProcesses.length === baselineProcessIds.length &&
    baselineProcesses.every(processRow =>
      isRecord(processRow) &&
      Number.isInteger(processRow.processId) &&
      baselineProcessIds.includes(processRow.processId) &&
      Number.isInteger(processRow.parentProcessId) &&
      processRow.parentProcessId >= 0 &&
      typeof processRow.name === 'string' &&
      processRow.name.trim().length > 0 &&
      isIsoTimestamp(processRow.creationTimeUtc)
    ) &&
    processTree.sampleCount === processNetworkSamples.length &&
    typeof processTree.sampledProcessIdsStable === 'boolean' &&
    processTree.sampleRowsValid === true &&
    processTree.sampledProcessIdsCoveredByLineage === true &&
    samePositiveIntegerSet(processTree.sampledProcessIds, aggregateProcessIds) &&
    processTree.baselineIdentitiesValid === true &&
    processTree.rootIdentityStable === true &&
    Array.isArray(processTree.missingBaselineProcessIds) &&
    processTree.missingBaselineProcessIds.every(pid => baselineProcessIds.includes(pid)) &&
    samePositiveIntegerSet(traceAttributionProcessIds, lineageProcessIds) &&
    baselineProcessIds.every(pid => lineageProcessIds.includes(pid)) &&
    Number.isInteger(processTree.dynamicDescendantCount) &&
    processTree.dynamicDescendantCount === dynamicDescendantProcessIds.length &&
    dynamicDescendantProcessIds.every(pid =>
      Number.isInteger(pid) &&
      pid > 0 &&
      lineageProcessIds.includes(pid) &&
      !baselineProcessIds.includes(pid)
    ) &&
    typeof processTree.pidReuseDetected === 'boolean' &&
    processTree.pidReuseDetected === processTree.nonLineagePidReuseDetected &&
    typeof processTree.nonLineagePidReuseDetected === 'boolean' &&
    Number.isInteger(processTree.nonLineagePidReuseCount) &&
    processTree.nonLineagePidReuseCount >= 0 &&
    Array.isArray(processTree.nonLineagePidReuseEvents) &&
    processTree.nonLineagePidReuseEvents.length === processTree.nonLineagePidReuseCount &&
    processTree.nonLineagePidReuseEvents.every(processStartEventValid) &&
    processTree.crossLineagePidReuseSafelyBounded === true &&
    Number.isInteger(processTree.targetPidReuseCount) &&
    processTree.targetPidReuseCount >= 0 &&
    Array.isArray(processTree.targetPidReuseEvents) &&
    processTree.targetPidReuseEvents.length === processTree.targetPidReuseCount &&
    processTree.targetPidReuseEvents.every(processStartEventValid) &&
    processTree.temporalAttributionRequired === true &&
    processTree.temporalAttributionIntervalsValid === true &&
    Number.isInteger(processTree.temporalAttributionIntervalCount) &&
    processTree.temporalAttributionIntervalCount > 0 &&
    Array.isArray(processTree.temporalAttributionIntervals) &&
    processTree.temporalAttributionIntervals.length === processTree.temporalAttributionIntervalCount &&
    sameTemporalAttributionIntervals(
      processTree.temporalAttributionIntervals,
      targetTrace?.postExportAttribution?.intervals
    ) &&
    sameTemporalAttributionIntervals(
      processTree.temporalAttributionIntervals,
      targetWfpTrace?.attributionIntervals
    ) &&
    processTree.sampledIdentityCoverageValid === true &&
    isRecord(processTree.processStartWatcher) &&
    processTree.processStartWatcher.exitCode === 0 &&
    processTree.processStartWatcher.signal === null &&
    Number.isInteger(processTree.processStartWatcher.totalObservedProcessStartCount) &&
    processTree.processStartWatcher.totalObservedProcessStartCount >= 0 &&
    Number.isInteger(processTree.processStartWatcher.traceWindowProcessStartCount) &&
    processTree.processStartWatcher.traceWindowProcessStartCount >= 0 &&
    processTree.processStartWatcher.traceWindowProcessStartCount <=
      processTree.processStartWatcher.totalObservedProcessStartCount &&
    Number.isInteger(processTree.processStartWatcher.targetLineageProcessStartCount) &&
    processTree.processStartWatcher.targetLineageProcessStartCount >= 0 &&
    processTree.processStartWatcher.targetLineageProcessStartCount <=
      processTree.processStartWatcher.traceWindowProcessStartCount &&
    processTree.processStartWatcher.targetLineageProcessStartCount === processTree.startedDescendantCount &&
    processTree.processStartWatcher.traceStartedAt === targetTrace?.startedAt &&
    processTree.processStartWatcher.traceEndedAt === targetTrace?.endedAt &&
    processTree.processStartWatcher.rowsValid === true &&
    validateProcessStartWatcherArtifact(processTree, captureReportPath) &&
    Number.isInteger(processTree.startedDescendantCount) &&
    processTree.startedDescendantCount >= 0 &&
    Array.isArray(processTree.startedDescendants) &&
    processTree.startedDescendants.length === processTree.startedDescendantCount &&
    processTree.startedDescendants.every(processStartEventValid)
  const processEtwValid =
    processEtw?.schemaVersion === 'devhub-zero-egress-process-etw-v4' &&
    processEtw?.provider === ZERO_EGRESS_ETW_PROVIDER &&
    processEtw?.passed === true &&
    processEtw?.diagnosticOnly === true &&
    processEtw?.authoritativeProcessAttribution === false &&
    typeof processEtw?.attributionLimitation === 'string' &&
    processEtw.attributionLimitation.trim().length > 0 &&
    validateEtwControl(positiveControl, captureReportPath, 'positive') &&
    validateEtwControl(negativeControl, captureReportPath, 'negative') &&
    targetTraceValid &&
    processTreeValid
  const processWfpValid =
    processWfp?.schemaVersion === 'devhub-zero-egress-process-wfp-audit-v2' &&
    processWfp?.completeTrafficCoverage === true &&
    processWfp?.provider === ZERO_EGRESS_WFP_PROVIDER &&
    samePositiveIntegerSet(processWfp?.eventIds, ZERO_EGRESS_WFP_EVENT_IDS) &&
    processWfp?.passed === true &&
    processWfp?.attributionMethod === 'event-data-process-id-and-time-window' &&
    processWfp?.authoritativeProcessAttribution === true &&
    JSON.stringify(processWfp?.positiveControl) === JSON.stringify(positiveControl) &&
    JSON.stringify(processWfp?.negativeControl) === JSON.stringify(negativeControl) &&
    targetWfpTraceValid &&
    processWfp?.processTree?.schemaVersion === 'devhub-zero-egress-process-lineage-v2' &&
    processWfp?.processTree?.passed === true &&
    samePositiveIntegerSet(processWfp?.processTree?.lineageProcessIds, lineageProcessIds)
  const packetFields = Array.isArray(report?.packetFields) ? report.packetFields : []
  const packetFieldsValid =
    packetFields.length > 0 &&
    packetFields.every(field =>
      isRecord(field) &&
      typeof field.path === 'string' &&
      field.path.trim().length > 0 &&
      Number.isInteger(field.value) &&
      field.value >= 0
    )
  const packetFieldTotal = packetFieldsValid
    ? packetFields.reduce((sum, field) => sum + field.value, 0)
    : null
  const packetCount = asFiniteNumber(report?.packetCount)
  const globalPacketCount = asFiniteNumber(report?.globalPacketCount)
  const maxPackets = asFiniteNumber(report?.maxPackets)
  const packetCountsValid =
    Number.isInteger(packetCount) &&
    packetCount >= 0 &&
    Number.isInteger(globalPacketCount) &&
    globalPacketCount === packetCount &&
    Number.isInteger(maxPackets) &&
    maxPackets >= 0 &&
    packetFieldTotal === packetCount &&
    report.globalPassed === (packetCount <= maxPackets)
  const packetSummary = isRecord(observations?.packetSummary) ? observations.packetSummary : null
  const rawObservationsMatch =
    observations.captureDurationSeconds === report.durationSeconds &&
    observations.appScoped === report.appScopedPassed &&
    packetSummary?.nonLoopbackEndpointCount === processNetwork?.nonLoopbackEndpointCount
  const artifacts = isRecord(report?.artifacts) ? report.artifacts : null
  const captureValid =
    Number.isInteger(targetPid) &&
    targetPid > 0 &&
    target?.exitCode === null &&
    target?.signal === null &&
    target?.spawnError === null &&
    target?.aliveAtEnd === true &&
    typeof target?.stdoutTail === 'string' &&
    typeof target?.stderrTail === 'string' &&
    isRecord(processNetwork) &&
    Array.isArray(processNetwork.errors) &&
    processNetwork.errors.length === 0 &&
    processNetwork.nonLoopbackEndpointCount === 0 &&
    Array.isArray(processNetwork.nonLoopbackEndpoints) &&
    processNetwork.nonLoopbackEndpoints.length === 0 &&
    processNetwork.sampleCount === processNetworkSamples.length &&
    processIdsValid &&
    samplesValid &&
    finalSampleHasTarget &&
    processEtwValid &&
    processWfpValid &&
    validateWfpAuditPolicyLifecycle(wfpAuditPolicy, captureReportPath) &&
    Number.isInteger(report?.processSampleIntervalMs) &&
    report.processSampleIntervalMs > 0 &&
    packetFieldsValid &&
    packetCountsValid &&
    isRecord(artifacts) &&
    typeof artifacts.countersPath === 'string' &&
    artifacts.countersPath.trim().length > 0 &&
    typeof artifacts.reportPath === 'string' &&
    artifacts.reportPath.trim().length > 0 &&
    rawObservationsMatch
  if (!captureValid) errors.push(ZERO_EGRESS_ARTIFACT_CAPTURE_RULE)

  return errors
}

function r9CollectorMatrixRowPassed(row, requiredTool) {
  if (!isRecord(row)) return false
  const durationSeconds = asFiniteNumber(row.durationSeconds)
  const startedAtMs = isIsoTimestamp(row.startedAt) ? Date.parse(row.startedAt) : Number.NaN
  const endedAtMs = isIsoTimestamp(row.endedAt) ? Date.parse(row.endedAt) : Number.NaN
  const wallDurationSeconds = (endedAtMs - startedAtMs) / 1_000
  const strictCompletionMatchCount = row.strictCompletionMatchCount
  const suppressedCompletionMatchCount = row.suppressedCompletionMatchCount
  const parserCompletedCount = row.parserCompletedCount
  const completionCountsValid = [
    strictCompletionMatchCount,
    suppressedCompletionMatchCount,
    parserCompletedCount
  ].every(value => Number.isInteger(value) && value >= 0) &&
    suppressedCompletionMatchCount >= Math.max(strictCompletionMatchCount, parserCompletedCount) &&
    suppressedCompletionMatchCount <= strictCompletionMatchCount + parserCompletedCount
  const baselineCliProcessIds = Array.isArray(row.baselineCliProcessIds)
    ? row.baselineCliProcessIds
    : []
  const finalCliProcessIds = Array.isArray(row.finalCliProcessIds)
    ? row.finalCliProcessIds
    : []
  const processIdsValid = values => values.length > 0 &&
    values.every(value => Number.isInteger(value) && value > 0) &&
    new Set(values).size === values.length
  const sameCliProcessAliveForDuration = processIdsValid(baselineCliProcessIds) &&
    processIdsValid(finalCliProcessIds) &&
    baselineCliProcessIds.some(pid => finalCliProcessIds.includes(pid))

  return String(row.toolName ?? '').trim().toLowerCase() === requiredTool &&
    durationSeconds !== null &&
    durationSeconds >= 120 &&
    Number.isFinite(wallDurationSeconds) &&
    wallDurationSeconds >= 120 &&
    Math.abs(wallDurationSeconds - durationSeconds) <= R9_AI_LIVE_DURATION_TOLERANCE_SECONDS &&
    asBoolean(row.falseCompleteObserved) === false &&
    asBoolean(row.passed) === true &&
    asBoolean(row.attachablePidResolved) === true &&
    asBoolean(row.baselineAttachedReadObserved) === true &&
    asBoolean(row.attachedReadObserved) === true &&
    asBoolean(row.interactiveMarkerObserved) === true &&
    asBoolean(row.sessionAliveForDuration) === true &&
    asBoolean(row.sameCliProcessAliveForDuration) === true &&
    sameCliProcessAliveForDuration &&
    asFiniteNumber(row.successfulReadCount) !== null &&
    row.successfulReadCount > 0 &&
    asFiniteNumber(row.readFailureCount) === 0 &&
    asFiniteNumber(row.parserErrorCount) === 0 &&
    completionCountsValid &&
    asBoolean(row.everActive) !== null &&
    (row.everActiveReason === null || typeof row.everActiveReason === 'string') &&
    asBoolean(row.authErrorObserved) === false &&
    Array.isArray(row.errorKinds) &&
    row.errorKinds.length === 0 &&
    typeof row.finalExcerpt === 'string' &&
    row.finalExcerpt.trim().length > 0 &&
    Number.isInteger(row.redactionCount) &&
    row.redactionCount >= 0 &&
    row.error === null
}

function validateR9AiLiveCollectorArtifact(kind, observations, context = {}) {
  const errors = []
  const observationKey = kind === 'ai-cli-120s-live-matrix' ? 'matrixArtifact' : 'progressArtifact'
  const descriptor = observations?.[observationKey]
  if (!isRecord(descriptor) || typeof descriptor.path !== 'string' || typeof context.rawEvidencePath !== 'string') {
    return [`raw evidence observations.${observationKey} collector artifact could not be resolved`]
  }

  const artifactPath = resolve(dirname(context.rawEvidencePath), descriptor.path)
  let report
  try {
    report = JSON.parse(readFileSync(artifactPath, 'utf8'))
  } catch (error) {
    return [`raw evidence observations.${observationKey} must contain parseable collector JSON: ${error instanceof Error ? error.message : String(error)}`]
  }

  if (!isRecord(report)) return [`raw evidence observations.${observationKey} collector artifact must contain an object`]
  if (report.schemaVersion !== R9_AI_LIVE_EVIDENCE_COLLECTOR_SCHEMA_VERSION) {
    errors.push(`raw evidence observations.${observationKey} collector schemaVersion must be ${R9_AI_LIVE_EVIDENCE_COLLECTOR_SCHEMA_VERSION}`)
  }
  if (report.command !== R9_AI_LIVE_EVIDENCE_COMMAND) {
    errors.push(`raw evidence observations.${observationKey} collector command must match the exact R9 live evidence command`)
  }
  if (!isIsoTimestamp(report.capturedAt)) {
    errors.push(`raw evidence observations.${observationKey} collector capturedAt must be an ISO timestamp`)
  }
  if (typeof report.allPassed !== 'boolean' || report.collectorError !== null) {
    errors.push(`raw evidence observations.${observationKey} collector artifact must record boolean allPassed with collectorError=null`)
  }
  if (
    !isRecord(report.environment) ||
    report.environment.visibleTerminalAuthorized !== true ||
    report.environment.authBackedCli !== true
  ) {
    errors.push(`raw evidence observations.${observationKey} collector environment must record visibleTerminalAuthorized=true and authBackedCli=true`)
  }
  if (
    !isRecord(report.completionBoundary) ||
    report.completionBoundary.readyToClaimR9Complete !== false ||
    report.completionBoundary.productGateClosed !== false ||
    report.completionBoundary.independentClosureReviewRequired !== true
  ) {
    errors.push(`raw evidence observations.${observationKey} collector completion boundary must stay non-closure with independent review required`)
  }

  if (kind === 'ai-cli-120s-live-matrix') {
    const matrix = report.matrix
    const rows = isRecord(matrix) ? matrix.matrixRows : null
    const rowTools = Array.isArray(rows)
      ? rows.map(row => isRecord(row) ? String(row.toolName ?? '').trim().toLowerCase() : '')
      : []
    const exactRowsPresent = Array.isArray(rows) &&
      rows.length === AI_CLI_LIVE_MATRIX_REQUIRED_TOOLS.length &&
      sameStrings(rowTools, AI_CLI_LIVE_MATRIX_REQUIRED_TOOLS)
    const allRowsPassed = exactRowsPresent && AI_CLI_LIVE_MATRIX_REQUIRED_TOOLS.every(tool =>
      rows.some(row => r9CollectorMatrixRowPassed(row, tool))
    )
    const matrixTools = asStringArray(isRecord(matrix) ? matrix.tools : null)
    const matrixSummaryInvalid =
      !isRecord(matrix) ||
      matrix.passed !== true ||
      !sameStrings(matrixTools?.map(tool => tool.toLowerCase()), AI_CLI_LIVE_MATRIX_REQUIRED_TOOLS) ||
      asFiniteNumber(matrix.durationSeconds) === null ||
      matrix.durationSeconds < 120 ||
      asBoolean(matrix.falseCompleteObserved) !== false ||
      !exactRowsPresent
    if (matrixSummaryInvalid) {
      errors.push(`raw evidence observations.${observationKey} collector matrix must contain exactly four fail-closed tool rows and a matching >=120s summary`)
    }
    if (!allRowsPassed) {
      errors.push(`raw evidence observations.${observationKey} collector matrix rows must be temporally and semantically self-consistent`)
    }
    if (
      isRecord(matrix) &&
      (
        observations.durationSeconds !== matrix.durationSeconds ||
        observations.falseCompleteObserved !== matrix.falseCompleteObserved ||
        !includesAllStrings(asStringArray(observations.tools), asStringArray(matrix.tools) ?? [])
      )
    ) {
      errors.push(`raw evidence observations.${observationKey} collector matrix summary must match raw evidence observations`)
    }
    if (Array.isArray(rows) && Array.isArray(observations.matrixRows)) {
      const rawRowsMatch = AI_CLI_LIVE_MATRIX_REQUIRED_TOOLS.every(tool => {
        const collectorRow = rows.find(row => isRecord(row) && String(row.toolName).toLowerCase() === tool)
        const rawRow = observations.matrixRows.find(row => isRecord(row) && String(row.toolName).toLowerCase() === tool)
        return isRecord(collectorRow) && isRecord(rawRow) &&
          rawRow.durationSeconds === collectorRow.durationSeconds &&
          rawRow.falseCompleteObserved === collectorRow.falseCompleteObserved
      })
      if (!rawRowsMatch) {
        errors.push(`raw evidence observations.${observationKey} collector matrix rows must match raw evidence matrixRows`)
      }
    }
  } else if (kind === 'auth-backed-content-progress') {
    const progress = report.contentProgress
    const details = isRecord(progress) ? progress.details : null
    const firstProgressWithinSeconds = isRecord(details) ? asFiniteNumber(details.firstProgressWithinSeconds) : null
    const contentSignalProgressWithinSeconds = isRecord(details)
      ? asFiniteNumber(details.contentSignalProgressWithinSeconds)
      : null
    const expectedOutputTokenWithinSeconds = isRecord(details)
      ? asFiniteNumber(details.expectedOutputTokenWithinSeconds)
      : null
    const timingFieldsValid = firstProgressWithinSeconds !== null &&
      contentSignalProgressWithinSeconds !== null &&
      expectedOutputTokenWithinSeconds !== null &&
      contentSignalProgressWithinSeconds >= 0 &&
      contentSignalProgressWithinSeconds <= 30 &&
      expectedOutputTokenWithinSeconds >= 0 &&
      expectedOutputTokenWithinSeconds <= 30 &&
      firstProgressWithinSeconds === Math.max(
        contentSignalProgressWithinSeconds,
        expectedOutputTokenWithinSeconds
      )
    if (
      !isRecord(progress) ||
      !isRecord(details) ||
      progress.passed !== true ||
      details.passed !== true ||
      details.baselineContentProgressObserved !== false ||
      details.contentProgressObserved !== true ||
      details.expectedOutputTokenObserved !== true ||
      details.promptInputEchoExcluded !== true ||
      details.attachedReadObserved !== true ||
      asFiniteNumber(details.readFailureCount) !== 0 ||
      asFiniteNumber(details.parserErrorCount) !== 0 ||
      details.authErrorObserved !== false ||
      !Array.isArray(details.errorKinds) ||
      details.errorKinds.length !== 0 ||
      details.error !== null ||
      !isIsoTimestamp(details.startedAt) ||
      !isIsoTimestamp(details.endedAt) ||
      Date.parse(details.endedAt) < Date.parse(details.startedAt) ||
      !timingFieldsValid ||
      typeof details.finalExcerpt !== 'string' ||
      !details.finalExcerpt.includes(R9_AI_LIVE_PROGRESS_EXPECTED_TOKEN) ||
      !Number.isInteger(details.redactionCount) ||
      details.redactionCount < 0
    ) {
      errors.push(`raw evidence observations.${observationKey} collector progress must pass with non-echo output and zero read/parser/auth errors`)
    }
    if (
      isRecord(progress) &&
      isRecord(details) &&
      (
        progress.passed !== details.passed ||
        progress.contentSignalProgressWithinSeconds !== details.contentSignalProgressWithinSeconds ||
        progress.expectedOutputTokenWithinSeconds !== details.expectedOutputTokenWithinSeconds ||
        progress.firstProgressWithinSeconds !== details.firstProgressWithinSeconds ||
        progress.baselineContentProgressObserved !== details.baselineContentProgressObserved ||
        progress.contentProgressObserved !== details.contentProgressObserved ||
        progress.expectedOutputTokenObserved !== details.expectedOutputTokenObserved ||
        progress.promptInputEchoExcluded !== details.promptInputEchoExcluded ||
        progress.toolName !== details.toolName
      )
    ) {
      errors.push(`raw evidence observations.${observationKey} collector progress summary must match every pass-critical detail`)
    }
    if (!timingFieldsValid) {
      errors.push(`raw evidence observations.${observationKey} collector progress timing must equal the later content-signal and non-echo token observation`)
    }
    if (
      isRecord(progress) &&
      (
        observations.firstProgressWithinSeconds !== progress.firstProgressWithinSeconds ||
        observations.contentProgressObserved !== progress.contentProgressObserved ||
        observations.toolName !== progress.toolName
      )
    ) {
      errors.push(`raw evidence observations.${observationKey} collector progress summary must match raw evidence observations`)
    }
  }

  return errors
}

function validatePdhNaturalHostArtifact(observations, context = {}) {
  const descriptor = observations?.hostArtifact
  if (!isRecord(descriptor) || typeof descriptor.path !== 'string' || typeof context.rawEvidencePath !== 'string') {
    return [PDH_NATURAL_HOST_ARTIFACT_RULE]
  }

  let report
  try {
    report = JSON.parse(readFileSync(resolve(dirname(context.rawEvidencePath), descriptor.path), 'utf8'))
  } catch {
    return [PDH_NATURAL_HOST_ARTIFACT_RULE]
  }

  const host = isRecord(report?.host) ? report.host : null
  const primary = isRecord(report?.primaryCollector) ? report.primaryCollector : null
  const fallback = isRecord(report?.fallback) ? report.fallback : null
  const attempts = Array.isArray(primary?.attempts) ? primary.attempts : []
  const totalPercent = asFiniteNumber(fallback?.totalPercent)
  const primaryAttemptsProveNaturalFailure =
    Number.isInteger(primary?.attemptCount) &&
    primary.attemptCount >= 3 &&
    attempts.length === primary.attemptCount &&
    attempts.every(attempt =>
      isRecord(attempt) &&
      asBoolean(attempt.available) === false &&
      isIsoTimestamp(attempt.capturedAt) &&
      typeof attempt.reason === 'string' &&
      attempt.reason.trim().length > 0
    )
  const noInjectionRecorded = Array.isArray(report?.limitations) &&
    report.limitations.includes('The probe does not inject or disable systeminformation.currentLoad.')
  const qualifies =
    isRecord(report) &&
    report.schemaVersion === R9_PDH_NATURAL_HOST_SCHEMA_VERSION &&
    report.proofKind === 'r9-pdh-natural-host-probe' &&
    report.gateId === 'PDH_NATURALLY_AFFECTED_HOST_PROOF' &&
    report.ownerActionId === 'R9-ACTION-PDH-NATURALLY-AFFECTED-HOST' &&
    report.command === R9_PDH_NATURAL_HOST_COMMAND &&
    isIsoTimestamp(report.capturedAt) &&
    host?.platform === 'win32' &&
    isSha256(host?.stableHostReference) &&
    Number.isInteger(host?.cpuCoreCount) &&
    host.cpuCoreCount > 0 &&
    primary?.method === 'systeminformation.currentLoad' &&
    primary?.failureObserved === true &&
    primary?.intermittentFailureObserved === false &&
    primaryAttemptsProveNaturalFailure &&
    fallback?.source === 'pdh' &&
    fallback?.available === true &&
    fallback?.pdhFallbackObserved === true &&
    Number.isInteger(fallback?.coreCount) &&
    fallback.coreCount > 0 &&
    totalPercent !== null &&
    totalPercent >= 0 &&
    totalPercent <= 100 &&
    report.outcome === 'qualifies-for-owner-evidence' &&
    report.probeCompleted === true &&
    report.qualifiesForOwnerEvidence === true &&
    report.productGateClosed === false &&
    report.readyToClaimR9Complete === false &&
    noInjectionRecorded &&
    observations.primaryCollectorFailureObserved === primary.failureObserved &&
    observations.pdhFallbackObserved === fallback.pdhFallbackObserved &&
    observations.hostEvidenceReference === host.stableHostReference

  return qualifies ? [] : [PDH_NATURAL_HOST_ARTIFACT_RULE]
}

function sameStringSet(left, right) {
  const leftValues = asStringArray(left)
  const rightValues = asStringArray(right)
  if (!leftValues || !rightValues) return false
  const leftSet = new Set(leftValues)
  const rightSet = new Set(rightValues)
  return leftSet.size === rightSet.size && [...leftSet].every(value => rightSet.has(value))
}

function validateWtConptyMatrixArtifact(observations, context = {}) {
  const descriptor = observations?.conptyMatrixArtifact
  if (!isRecord(descriptor) || typeof descriptor.path !== 'string' || typeof context.rawEvidencePath !== 'string') {
    return [WT_CONPTY_MATRIX_ARTIFACT_IDENTITY_RULE]
  }

  let report
  try {
    report = JSON.parse(readFileSync(resolve(dirname(context.rawEvidencePath), descriptor.path), 'utf8'))
  } catch {
    return [WT_CONPTY_MATRIX_ARTIFACT_IDENTITY_RULE]
  }

  const errors = []
  const matrix = isRecord(report?.matrix) ? report.matrix : null
  const rows = Array.isArray(matrix?.rows) ? matrix.rows : []
  const sourceHostReports = Array.isArray(report?.sourceHostReports) ? report.sourceHostReports : []
  const identityValid =
    isRecord(report) &&
    report.schemaVersion === R9_WT_CONPTY_MATRIX_SCHEMA_VERSION &&
    report.proofKind === 'r9-wt-conpty-cross-version-matrix' &&
    report.gateId === 'WINDOWS_TERMINAL_CONPTY_CROSS_VERSION' &&
    report.ownerActionId === 'R9-ACTION-WT-CONPTY-CROSS-VERSION-MATRIX' &&
    report.hostCommand === R9_WT_CONPTY_HOST_COMMAND &&
    isIsoTimestamp(report.generatedAt) &&
    report.productGateClosed === false &&
    report.readyToClaimR9Complete === false &&
    report.independentClosureReviewRequired === true
  if (!identityValid) errors.push(WT_CONPTY_MATRIX_ARTIFACT_IDENTITY_RULE)

  const stableHosts = rows.map(row => isRecord(row) ? row.stableHostReference : null).filter(value => typeof value === 'string')
  const windowsBuilds = rows.map(row => isRecord(row) ? row.windowsBuild : null).filter(value => typeof value === 'string')
  const windowsTerminalVersions = rows.map(row => isRecord(row) ? row.windowsTerminalVersion : null).filter(value => typeof value === 'string')
  const sourceBindingsMatch = sourceHostReports.length === rows.length && rows.every(row => {
    if (!isRecord(row)) return false
    return sourceHostReports.some(source =>
      isRecord(source) &&
      source.path === row.sourceReportPath &&
      source.sha256 === row.sourceReportSha256 &&
      source.sizeBytes === row.sourceReportSizeBytes &&
      source.capturedAt === row.capturedAt &&
      source.stableHostReference === row.stableHostReference
    )
  })
  const coverageValid =
    isRecord(matrix) &&
    rows.length >= 2 &&
    new Set(stableHosts).size >= 2 &&
    new Set(windowsBuilds).size >= 2 &&
    new Set(windowsTerminalVersions).size >= 2 &&
    sameStringSet(matrix.hosts, stableHosts) &&
    sameStringSet(matrix.windowsBuilds, windowsBuilds) &&
    sameStringSet(matrix.windowsTerminalVersions, windowsTerminalVersions) &&
    sameStringSet(observations.hosts, matrix.hosts) &&
    sameStringSet(observations.windowsBuilds, matrix.windowsBuilds) &&
    sameStringSet(observations.windowsTerminalVersions, matrix.windowsTerminalVersions) &&
    matrix.conptyApiAvailable === true &&
    matrix.attachablePidResolved === true &&
    matrix.terminalPidDistinctFromAttachablePid === true &&
    matrix.conptyReadWritePassed === true &&
    matrix.passed === true &&
    observations.conptyApiAvailable === matrix.conptyApiAvailable &&
    observations.attachablePidResolved === matrix.attachablePidResolved &&
    observations.terminalPidDistinctFromAttachablePid === matrix.terminalPidDistinctFromAttachablePid &&
    observations.conptyReadWritePassed === matrix.conptyReadWritePassed &&
    sourceBindingsMatch
  if (!coverageValid) errors.push(WT_CONPTY_MATRIX_ARTIFACT_COVERAGE_RULE)

  const rowsValid = rows.length >= 2 && rows.every(row =>
    isRecord(row) &&
    typeof row.sourceReportPath === 'string' &&
    row.sourceReportPath.trim().length > 0 &&
    isSha256(row.sourceReportSha256) &&
    Number.isInteger(row.sourceReportSizeBytes) &&
    row.sourceReportSizeBytes > 0 &&
    isIsoTimestamp(row.capturedAt) &&
    isSha256(row.stableHostReference) &&
    row.platform === 'win32' &&
    typeof row.windowsBuild === 'string' &&
    row.windowsBuild.trim().length > 0 &&
    typeof row.windowsTerminalVersion === 'string' &&
    row.windowsTerminalVersion.trim().length > 0 &&
    row.conptyApiAvailable === true &&
    Number.isInteger(row.terminalPid) &&
    row.terminalPid > 0 &&
    Number.isInteger(row.attachablePid) &&
    row.attachablePid > 0 &&
    row.terminalPid !== row.attachablePid &&
    row.attachablePidResolved === true &&
    row.terminalPidDistinctFromAttachablePid === true &&
    typeof row.readyToken === 'string' &&
    row.readyToken.length > 0 &&
    typeof row.injectedToken === 'string' &&
    row.injectedToken.length > 0 &&
    row.readyTokenObserved === true &&
    row.injectedTokenObserved === true &&
    Number.isInteger(row.charsWritten) &&
    row.charsWritten > 0 &&
    row.conptyReadWritePassed === true &&
    row.cleanupPassed === true &&
    row.passed === true
  )
  if (!rowsValid) errors.push(WT_CONPTY_MATRIX_ARTIFACT_ROW_RULE)
  return errors
}

function aiCliMatrixRowsCoverRequiredTools(matrixRows) {
  if (!Array.isArray(matrixRows) || matrixRows.length !== AI_CLI_LIVE_MATRIX_REQUIRED_TOOLS.length) return false
  const toolNames = matrixRows.map(row =>
    isRecord(row) ? String(row.toolName ?? '').trim().toLowerCase() : ''
  )
  if (!sameStrings(toolNames, AI_CLI_LIVE_MATRIX_REQUIRED_TOOLS)) return false
  return AI_CLI_LIVE_MATRIX_REQUIRED_TOOLS.every(requiredTool =>
    matrixRows.some(row => {
      if (!row || typeof row !== 'object' || Array.isArray(row)) return false
      const toolName = typeof row.toolName === 'string' ? row.toolName.trim().toLowerCase() : ''
      const durationSeconds = asFiniteNumber(row.durationSeconds)
      return toolName === requiredTool &&
        durationSeconds !== null &&
        durationSeconds >= 120 &&
        asBoolean(row.falseCompleteObserved) === false
    })
  )
}

function isInsideDirectory(baseDir, filePath) {
  const relativePath = relative(baseDir, filePath)
  return relativePath !== '' && !relativePath.startsWith('..') && !isAbsolute(relativePath)
}

function hasControlCharacter(value) {
  for (let index = 0; index < value.length; index += 1) {
    if (value.charCodeAt(index) < 32) return true
  }
  return false
}

function isPortableRelativeArtifactPath(filePath) {
  if (typeof filePath !== 'string' || filePath.trim().length === 0) return false
  if (isAbsolute(filePath) || filePath.includes('\\')) return false
  const segments = filePath.split('/')
  return segments.every(segment =>
    segment !== '' &&
    segment !== '.' &&
    segment !== '..' &&
    segment === segment.trim() &&
    !/[. ]$/u.test(segment) &&
    !PORTABLE_ARTIFACT_PATH_FORBIDDEN_CHARS_RE.test(segment) &&
    !hasControlCharacter(segment) &&
    !WINDOWS_RESERVED_ARTIFACT_PATH_SEGMENT_RE.test(segment)
  )
}

function detectTaskManagerVisualMediaFormat(filePath, fileSize) {
  const prefix = Buffer.alloc(Math.min(fileSize, 64))
  const descriptor = openSync(filePath, 'r')
  let bytesRead
  try {
    bytesRead = readSync(descriptor, prefix, 0, prefix.length, 0)
  } finally {
    closeSync(descriptor)
  }
  const bytes = prefix.subarray(0, bytesRead)
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png'
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpeg'
  if (
    bytes.length >= 12 &&
    bytes.subarray(4, 8).equals(Buffer.from('ftyp', 'ascii')) &&
    bytes.readUInt32BE(0) >= 16 &&
    bytes.readUInt32BE(0) <= fileSize
  ) return 'mp4'
  if (
    bytes.length >= 8 &&
    bytes.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3])) &&
    bytes.includes(Buffer.from('webm', 'ascii'), 4)
  ) return 'webm'
  return null
}

function validateBoundEvidenceArtifact(boundArtifact, {
  rawEvidencePath = null,
  submissionFilePath = null,
  observationKey,
  artifactLabel,
  submittedAt = null
} = {}) {
  const errors = []
  const fieldPath = `raw evidence observations.${observationKey}`
  if (!boundArtifact || typeof boundArtifact !== 'object' || Array.isArray(boundArtifact)) {
    return [`${fieldPath} must be an object`]
  }
  const unexpected = unexpectedKeys(boundArtifact, ALLOWED_BOUND_EVIDENCE_ARTIFACT_KEYS)
  if (unexpected.length > 0) errors.push(`${fieldPath} has unknown fields: ${unexpected.join(', ')}`)
  if (typeof boundArtifact.path !== 'string' || boundArtifact.path.trim().length === 0) {
    errors.push(`${fieldPath}.path must be a non-empty relative path`)
  } else if (isAbsolute(boundArtifact.path)) {
    errors.push(`${fieldPath}.path must be relative to the raw evidence file`)
  } else if (!isPortableRelativeArtifactPath(boundArtifact.path)) {
    errors.push(`${fieldPath}.path must be a portable relative artifact path without backslashes, empty segments, ., .., Windows reserved characters, control characters, trailing dots/spaces, or reserved device names`)
  }
  if (!isSha256(boundArtifact.sha256)) {
    errors.push(`${fieldPath}.sha256 must be a lowercase sha256 hex string`)
  }
  if (!Number.isInteger(boundArtifact.sizeBytes) || boundArtifact.sizeBytes < 1 || boundArtifact.sizeBytes > MAX_BOUND_EVIDENCE_ARTIFACT_BYTES) {
    errors.push(`${fieldPath}.sizeBytes must be between 1 and ${MAX_BOUND_EVIDENCE_ARTIFACT_BYTES}`)
  }
  if (!isIsoTimestamp(boundArtifact.mtime)) {
    errors.push(`${fieldPath}.mtime must be an ISO timestamp string`)
  } else if (isLaterThanWithTolerance(boundArtifact.mtime, submittedAt)) {
    errors.push(`${fieldPath}.mtime must not be later than submission submittedAt`)
  }

  if (errors.length > 0 || rawEvidencePath === null || typeof boundArtifact.path !== 'string') return errors

  const rawEvidenceDir = dirname(rawEvidencePath)
  const artifactPath = resolve(rawEvidenceDir, boundArtifact.path)
  if (!isInsideDirectory(rawEvidenceDir, artifactPath)) {
    errors.push(`${fieldPath}.path must stay inside the raw evidence directory`)
    return errors
  }
  if (!existsSync(artifactPath)) {
    errors.push(`${fieldPath}.path must point to an existing file`)
    return errors
  }
  const linkStat = lstatSync(artifactPath)
  if (linkStat.isSymbolicLink()) {
    errors.push(`${fieldPath}.path must point to a regular file, not a symbolic link`)
    return errors
  }
  if (fileHasMultipleHardlinks(linkStat)) {
    errors.push(`${fieldPath}.path must point to a single-link file, not a hard link`)
    return errors
  }
  const rawEvidenceRealDir = realpathSync(rawEvidenceDir)
  const rawEvidenceRealPath = realpathSync(rawEvidencePath)
  const artifactRealPath = realpathSync(artifactPath)
  if (!isInsideDirectory(rawEvidenceRealDir, artifactRealPath)) {
    errors.push(`${fieldPath}.path real target must stay inside the raw evidence directory`)
    return errors
  }
  if (artifactRealPath === rawEvidenceRealPath) {
    errors.push(`${fieldPath}.path must point to a distinct evidence artifact, not the raw evidence JSON file`)
  }
  if (submissionFilePath !== null && existsSync(submissionFilePath)) {
    const submissionRealPath = realpathSync(submissionFilePath)
    if (artifactRealPath === submissionRealPath) {
      errors.push(`${fieldPath}.path must point to a distinct evidence artifact, not the submission wrapper JSON file`)
    }
  }
  const stat = statSync(artifactPath)
  if (!stat.isFile()) errors.push(`${fieldPath}.path must point to a file`)
  if (stat.size !== boundArtifact.sizeBytes) errors.push(`${fieldPath}.sizeBytes must match the ${artifactLabel} file size`)
  if (stat.size > MAX_BOUND_EVIDENCE_ARTIFACT_BYTES) errors.push(`${fieldPath} file exceeds ${MAX_BOUND_EVIDENCE_ARTIFACT_BYTES} bytes`)
  if (isIsoTimestamp(boundArtifact.mtime) && Math.abs(stat.mtimeMs - Date.parse(boundArtifact.mtime)) > RAW_EVIDENCE_MTIME_TOLERANCE_MS) {
    errors.push(`${fieldPath}.mtime must match the ${artifactLabel} file mtime`)
  }
  if (isSha256(boundArtifact.sha256) && sha256File(artifactPath) !== boundArtifact.sha256) {
    errors.push(`${fieldPath}.sha256 must match the ${artifactLabel} file`)
  }
  return errors
}

function validateBoundRecordingArtifact(recordingArtifact, context = {}) {
  const errors = validateBoundEvidenceArtifact(recordingArtifact, {
    ...context,
    observationKey: 'recordingArtifact',
    artifactLabel: 'recording artifact'
  })
  if (
    errors.length > 0 ||
    context.rawEvidencePath === null ||
    typeof recordingArtifact?.path !== 'string'
  ) return errors

  const artifactPath = resolve(dirname(context.rawEvidencePath), recordingArtifact.path)
  const format = detectTaskManagerVisualMediaFormat(artifactPath, statSync(artifactPath).size)
  const extension = extname(recordingArtifact.path).toLowerCase()
  const extensionMatches =
    (format === 'png' && extension === '.png') ||
    (format === 'jpeg' && (extension === '.jpg' || extension === '.jpeg')) ||
    (format === 'mp4' && extension === '.mp4') ||
    (format === 'webm' && extension === '.webm')
  if (!extensionMatches) {
    errors.push('raw evidence observations.recordingArtifact must be a recognized PNG, JPEG, MP4, or WebM file whose extension matches its bytes')
  }
  return errors
}

function validateBoundCaptureArtifact(captureArtifact, context = {}) {
  return validateBoundEvidenceArtifact(captureArtifact, {
    ...context,
    observationKey: 'captureArtifact',
    artifactLabel: 'capture artifact'
  })
}

function validateBoundArtifactForKind(kind, observations, context = {}) {
  const contract = REQUIRED_BOUND_ARTIFACT_BY_KIND[kind]
  if (!contract) return []
  const boundArtifact = observations?.[contract.observationKey]
  if (contract.observationKey === 'captureArtifact') {
    return validateBoundCaptureArtifact(boundArtifact, context)
  }
  if (contract.observationKey === 'recordingArtifact') {
    return validateBoundRecordingArtifact(boundArtifact, context)
  }
  return validateBoundEvidenceArtifact(boundArtifact, {
    ...context,
    observationKey: contract.observationKey,
    artifactLabel: contract.artifactLabel
  })
}

function validateObservationSemantics(kind, observations, context = {}) {
  const errors = []
  if (!observations || typeof observations !== 'object' || Array.isArray(observations)) return errors
  const boundArtifactErrors = validateBoundArtifactForKind(kind, observations, context)
  errors.push(...boundArtifactErrors)
  if (
    boundArtifactErrors.length === 0 &&
    (kind === 'ai-cli-120s-live-matrix' || kind === 'auth-backed-content-progress')
  ) {
    errors.push(...validateR9AiLiveCollectorArtifact(kind, observations, context))
  }
  if (boundArtifactErrors.length === 0 && kind === 'zero-egress-capture-report') {
    errors.push(...validateZeroEgressCaptureArtifact(observations, context))
  }
  if (boundArtifactErrors.length === 0 && kind === 'claude-direct-completion') {
    errors.push(...validateClaudeDirectCompletionArtifact(observations, context))
  }
  if (boundArtifactErrors.length === 0 && kind === 'p4-ai-accuracy-acceptance') {
    errors.push(...validateP4AiAccuracyAcceptanceArtifact(observations, context))
  }
  if (boundArtifactErrors.length === 0 && kind === 'pdh-naturally-affected-host') {
    errors.push(...validatePdhNaturalHostArtifact(observations, context))
  }
  if (boundArtifactErrors.length === 0 && kind === 'wt-conpty-cross-version-matrix') {
    errors.push(...validateWtConptyMatrixArtifact(observations, context))
  }

  switch (kind) {
    case 'zero-egress-capture-report': {
      const captureDurationSeconds = asFiniteNumber(observations.captureDurationSeconds)
      const packetSummary = observations.packetSummary
      const nonLoopbackEndpointCount = packetSummary && typeof packetSummary === 'object' && !Array.isArray(packetSummary)
        ? asFiniteNumber(packetSummary.nonLoopbackEndpointCount)
        : null
      if (
        captureDurationSeconds === null ||
        captureDurationSeconds < 60 ||
        asBoolean(observations.appScoped) !== true ||
        nonLoopbackEndpointCount !== 0
      ) {
        errors.push(ZERO_EGRESS_OBSERVATIONS_RULE)
      }
      break
    }
    case 'claude-direct-completion': {
      break
    }
    case 'p4-ai-accuracy-acceptance': {
      const oracleDurationMinutes = asFiniteNumber(observations.oracleDurationMinutes)
      const completionEventCount = asFiniteNumber(observations.completionEventCount)
      if (
        !p4AiAccuracyAcceptanceCommandIsCanonical(context.rawEvidenceCommand) ||
        oracleDurationMinutes === null ||
        oracleDurationMinutes < 30 ||
        completionEventCount === null ||
        completionEventCount < 1 ||
        asBoolean(observations.acceptancePassed) !== true
      ) {
        errors.push(P4_AI_ACCURACY_ACCEPTANCE_OBSERVATIONS_RULE)
      }
      break
    }
    case 'ai-cli-120s-live-matrix': {
      const tools = asStringArray(observations.tools)
      const durationSeconds = asFiniteNumber(observations.durationSeconds)
      if (!includesAllStrings(tools, AI_CLI_LIVE_MATRIX_REQUIRED_TOOLS)) {
        errors.push('raw evidence observations.tools must include claude, gemini, codex, and antigravity')
      }
      if (durationSeconds === null || durationSeconds < 120) {
        errors.push('raw evidence observations.durationSeconds must be >= 120')
      }
      if (asBoolean(observations.falseCompleteObserved) !== false) {
        errors.push('raw evidence observations.falseCompleteObserved must be false')
      }
      if (!aiCliMatrixRowsCoverRequiredTools(observations.matrixRows)) {
        errors.push(AI_CLI_LIVE_MATRIX_ROWS_RULE)
      }
      break
    }
    case 'auth-backed-content-progress': {
      const firstProgressWithinSeconds = asFiniteNumber(observations.firstProgressWithinSeconds)
      if (firstProgressWithinSeconds === null || firstProgressWithinSeconds < 0 || firstProgressWithinSeconds > 30) {
        errors.push('raw evidence observations.firstProgressWithinSeconds must be between 0 and 30')
      }
      if (asBoolean(observations.contentProgressObserved) !== true) {
        errors.push('raw evidence observations.contentProgressObserved must be true')
      }
      break
    }
    case 'taskmgr-side-by-side-recording': {
      const columnsCompared = asStringArray(observations.columnsCompared)
      const processCountCompared = asFiniteNumber(observations.processCountCompared)
      const systemTotalsCompared = asStringArray(observations.systemTotalsCompared)
      const deepFieldsCompared = asStringArray(observations.deepFieldsCompared)
      if (
        !includesAllStrings(columnsCompared, TASKMGR_REQUIRED_COLUMNS) ||
        !includesAllStrings(systemTotalsCompared, TASKMGR_REQUIRED_SYSTEM_TOTALS) ||
        !includesAllStrings(deepFieldsCompared, TASKMGR_REQUIRED_DEEP_FIELDS)
      ) {
        errors.push(TASKMGR_VISUAL_COVERAGE_RULE)
      }
      if (
        processCountCompared === null ||
        processCountCompared < 1 ||
        asBoolean(observations.cpuActivityObserved) !== true ||
        asBoolean(observations.comparisonPassed) !== true ||
        typeof observations.toleranceNotes !== 'string' ||
        observations.toleranceNotes.trim().length === 0
      ) {
        errors.push(TASKMGR_COMPARISON_RESULT_RULE)
      }
      break
    }
    case 'wt-conpty-cross-version-matrix': {
      const hosts = asStringArray(observations.hosts)
      const windowsBuilds = asStringArray(observations.windowsBuilds)
      const windowsTerminalVersions = asStringArray(observations.windowsTerminalVersions)
      if ((hosts?.length ?? 0) < 2) {
        errors.push('raw evidence observations.hosts must include at least 2 hosts')
      }
      if ((windowsBuilds?.length ?? 0) < 2) {
        errors.push('raw evidence observations.windowsBuilds must include at least 2 builds')
      }
      if ((windowsTerminalVersions?.length ?? 0) < 2) {
        errors.push('raw evidence observations.windowsTerminalVersions must include at least 2 versions')
      }
      if (
        asBoolean(observations.conptyApiAvailable) !== true ||
        asBoolean(observations.attachablePidResolved) !== true ||
        asBoolean(observations.terminalPidDistinctFromAttachablePid) !== true ||
        asBoolean(observations.conptyReadWritePassed) !== true
      ) {
        errors.push(WT_CONPTY_OBSERVATIONS_RULE)
      }
      break
    }
    case 'pdh-naturally-affected-host': {
      if (
        asBoolean(observations.primaryCollectorFailureObserved) !== true ||
        asBoolean(observations.pdhFallbackObserved) !== true
      ) {
        errors.push(PDH_NATURAL_HOST_OBSERVATIONS_RULE)
      }
      break
    }
    default:
      break
  }

  return errors
}

function findForbiddenCompletionAssertions(value, {
  path = 'value',
  rejectGuardKeys = false
} = {}) {
  const errors = []
  const visit = (node, currentPath) => {
    if (typeof node === 'string') {
      if (textContainsForbiddenCompletionAssertion(node)) {
        errors.push(`${currentPath} must not assert completion`)
      }
      return
    }
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) {
      node.forEach((item, index) => visit(item, `${currentPath}[${index}]`))
      return
    }

    for (const [key, child] of Object.entries(node)) {
      const childPath = `${currentPath}.${key}`
      if (FORBIDDEN_COMPLETION_GUARD_KEYS.has(key)) {
        if (rejectGuardKeys) {
          errors.push(`${childPath} must not appear in raw evidence observations`)
        } else if (child === true) {
          errors.push(`${childPath} must not be true`)
        }
      }
      if (FORBIDDEN_COMPLETION_STATUS_KEYS.has(key) && child === true) {
        errors.push(`${childPath} must not be true`)
      }
      visit(child, childPath)
    }
  }

  visit(value, path)
  return errors
}

function isTemplatePayloadShape(value) {
  if (!value || typeof value !== 'object') return false
  if (Array.isArray(value)) {
    return value.length > 0 && value.every(item => item && typeof item === 'object' && !Array.isArray(item))
  }
  return true
}

function validateRawEvidenceContent(rawEvidence, submission, { rawEvidencePath = null, submissionFilePath = null } = {}) {
  const errors = []
  let semanticErrors = []
  let templatePlaceholderErrorCount = 0
  if (!rawEvidence || typeof rawEvidence !== 'object' || Array.isArray(rawEvidence)) {
    return {
      errors: ['raw evidence file must contain a JSON object'],
      metadata: null
    }
  }

  const unexpected = unexpectedKeys(rawEvidence, ALLOWED_RAW_EVIDENCE_KEYS)
  if (unexpected.length > 0) errors.push(`unknown raw evidence fields: ${unexpected.join(', ')}`)
  const placeholderErrors = findTemplatePlaceholderValues(rawEvidence, 'raw evidence')
  templatePlaceholderErrorCount += placeholderErrors.length
  errors.push(...placeholderErrors)
  errors.push(...findForbiddenSecretLeaks(rawEvidence, 'raw evidence'))
  if (rawEvidence.schemaVersion !== RAW_EVIDENCE_SCHEMA_VERSION) {
    errors.push(`raw evidence schemaVersion must be ${RAW_EVIDENCE_SCHEMA_VERSION}`)
  }
  if (rawEvidence.ownerActionId !== submission?.ownerActionId) errors.push('raw evidence ownerActionId must match the submission wrapper')
  if (rawEvidence.gateId !== submission?.gateId) errors.push('raw evidence gateId must match the submission wrapper')
  if (rawEvidence.rawEvidenceKind !== submission?.rawEvidenceKind) errors.push('raw evidence kind must match the submission wrapper')
  if (!isIsoTimestamp(rawEvidence.capturedAt)) {
    errors.push('raw evidence capturedAt must be an ISO timestamp string')
  } else if (isLaterThanWithTolerance(rawEvidence.capturedAt, submission?.submittedAt)) {
    errors.push('raw evidence capturedAt must not be later than submission submittedAt')
  }
  if (rawEvidence.command !== submission?.command) errors.push('raw evidence command must match the submission wrapper command')
  // Zero-egress command identity is checked after the artifact's disk binding,
  // against its actual legacy or native source/request-bound producer contract.
  if (
    (rawEvidence.rawEvidenceKind === 'ai-cli-120s-live-matrix' || rawEvidence.rawEvidenceKind === 'auth-backed-content-progress') &&
    rawEvidence.command !== R9_AI_LIVE_EVIDENCE_COMMAND
  ) {
    errors.push('raw evidence command must match the exact R9 AI live evidence collector command')
  }
  if (typeof rawEvidence.summary !== 'string' || rawEvidence.summary.trim().length === 0) {
    errors.push('raw evidence summary must be a non-empty string')
  }
  const rawEvidenceText = [rawEvidence.command, rawEvidence.summary].filter(Boolean).join(' ')
  if (FORBIDDEN_PRODUCT_CLOSURE_TEXT_RE.test(rawEvidenceText)) {
    errors.push('raw evidence text must not assert product gate closure')
  }
  if (textContainsForbiddenCompletionAssertion(rawEvidenceText)) {
    errors.push('raw evidence text must not assert completion')
  }
  if (!rawEvidence.observations || typeof rawEvidence.observations !== 'object' || Array.isArray(rawEvidence.observations)) {
    errors.push('raw evidence observations must be an object')
  } else {
    errors.push(...findForbiddenCompletionAssertions(rawEvidence.observations, {
      path: 'raw evidence observations',
      rejectGuardKeys: true
    }))
    const requiredKeys = REQUIRED_RAW_OBSERVATION_KEYS_BY_KIND[submission?.rawEvidenceKind] ?? []
    for (const key of requiredKeys) {
      if (!isMeaningfulValue(rawEvidence.observations[key])) {
        errors.push(`raw evidence observations.${key} must be present`)
      }
    }
    semanticErrors = validateObservationSemantics(submission?.rawEvidenceKind, rawEvidence.observations, {
      environment: submission?.environment ?? null,
      rawCapturedAt: rawEvidence.capturedAt ?? null,
      rawEvidenceCommand: rawEvidence.command ?? null,
      rawEvidencePath,
      submissionFilePath,
      submittedAt: submission?.submittedAt ?? null
    })
    errors.push(...semanticErrors)
  }

  return {
    errors,
    metadata: {
      schemaVersion: rawEvidence.schemaVersion ?? null,
      capturedAt: rawEvidence.capturedAt ?? null,
      semanticValidation: semanticErrors.length === 0 ? 'passed' : 'failed',
      templatePlaceholderErrorCount,
      observationKeys: rawEvidence.observations && typeof rawEvidence.observations === 'object' && !Array.isArray(rawEvidence.observations)
        ? Object.keys(rawEvidence.observations).sort()
        : []
    }
  }
}

function validateSubmission(submission, filePath, { generatedAt, currentRevision = readCurrentGitRevision() } = {}) {
  const errors = []
  const action = REQUIRED_ACTIONS[submission?.ownerActionId]
  const rawEvidencePath = typeof submission?.rawEvidencePath === 'string'
    ? resolve(dirname(filePath), submission.rawEvidencePath)
    : null
  const expectedSubmissionFileName = plannedSubmissionWrapperFileNameForSubmission(submission)
  const expectedRawEvidenceFileName = plannedRawEvidenceFileNameForSubmission(submission)
  const expectedRawEvidencePath = expectedRawEvidenceFileName === null
    ? null
    : resolve(dirname(filePath), expectedRawEvidenceFileName)
  const actualSubmissionFileName = basename(filePath)
  let rawEvidenceFile = null
  let rawEvidenceStructured = null
  let templatePlaceholderErrorCount = 0

  const topLevelUnexpected = unexpectedKeys(submission, ALLOWED_SUBMISSION_KEYS)
  if (topLevelUnexpected.length > 0) errors.push(`unknown top-level fields: ${topLevelUnexpected.join(', ')}`)
  const placeholderErrors = findTemplatePlaceholderValues(submission, 'submission wrapper')
  templatePlaceholderErrorCount += placeholderErrors.length
  errors.push(...placeholderErrors)
  errors.push(...findForbiddenSecretLeaks(submission, 'submission wrapper'))
  if (submission?.schemaVersion !== SCHEMA_VERSION) errors.push(`schemaVersion must be ${SCHEMA_VERSION}`)
  if (!action) errors.push('ownerActionId must match a current R9 open-gate action')
  if (action && submission?.gateId !== action.gateId) errors.push(`gateId must be ${action.gateId}`)
  if (!isIsoTimestamp(submission?.submittedAt)) {
    errors.push('submittedAt must be an ISO timestamp string')
  } else if (generatedAt instanceof Date && isLaterThanWithTolerance(submission.submittedAt, generatedAt.toISOString())) {
    errors.push('submittedAt must not be later than report generatedAt')
  }
  if (!isIsoTimestamp(submission?.rawEvidenceMtime)) {
    errors.push('rawEvidenceMtime must be an ISO timestamp string')
  } else if (isLaterThanWithTolerance(submission.rawEvidenceMtime, submission?.submittedAt)) {
    errors.push('rawEvidenceMtime must not be later than submittedAt')
  }
  if (typeof submission?.submittedBy !== 'string' || submission.submittedBy.trim().length === 0) {
    errors.push('submittedBy must be a non-empty string')
  }
  if (typeof submission?.command !== 'string' || submission.command.trim().length === 0) {
    errors.push('command must be a non-empty string')
  }
  if (typeof submission?.rawEvidenceKind !== 'string' || !action?.requiredRawEvidenceKinds.includes(submission.rawEvidenceKind)) {
    errors.push(`rawEvidenceKind must be one of ${action?.requiredRawEvidenceKinds?.join(', ') ?? '<current action kinds>'}`)
  }
  if (expectedSubmissionFileName !== null) {
    if (!plannedSubmissionFileNameIsSafe(expectedSubmissionFileName)) {
      errors.push('planned submission wrapper file name must be path-safe')
    }
    if (actualSubmissionFileName !== expectedSubmissionFileName) {
      errors.push(`submission wrapper file name must match planned operator packet file name ${expectedSubmissionFileName}`)
    }
  }
  if (expectedRawEvidenceFileName !== null && !plannedSubmissionFileNameIsSafe(expectedRawEvidenceFileName)) {
    errors.push('planned raw evidence file name must be path-safe')
  }
  if (!isSha256(submission?.rawEvidenceSha256)) errors.push('rawEvidenceSha256 must be a lowercase sha256 hex string')
  if (!Number.isInteger(submission?.rawEvidenceSizeBytes) || submission.rawEvidenceSizeBytes < 1 || submission.rawEvidenceSizeBytes > MAX_RAW_EVIDENCE_BYTES) {
    errors.push(`rawEvidenceSizeBytes must be between 1 and ${MAX_RAW_EVIDENCE_BYTES}`)
  }

  const environmentErrors = validateEnvironment(submission?.environment, action, currentRevision)
  errors.push(...environmentErrors)
  const claimErrors = validateClaim(submission?.claim)
  errors.push(...claimErrors)

  if (rawEvidencePath === null) {
    errors.push('rawEvidencePath must be a string relative to the submission file')
  } else if (!isInsideDirectory(dirname(filePath), rawEvidencePath)) {
    errors.push('rawEvidencePath must stay inside the incoming submission directory')
  } else if (expectedRawEvidencePath !== null && rawEvidencePath !== expectedRawEvidencePath) {
    errors.push(`rawEvidencePath must match planned operator packet raw evidence file name ./${expectedRawEvidenceFileName}`)
  } else if (!existsSync(rawEvidencePath)) {
    errors.push('raw evidence file must exist')
  } else {
    const rawEvidenceLinkStat = lstatSync(rawEvidencePath)
    if (rawEvidenceLinkStat.isSymbolicLink()) {
      errors.push('raw evidence path must point to a regular file, not a symbolic link')
    } else if (fileHasMultipleHardlinks(rawEvidenceLinkStat)) {
      errors.push('raw evidence path must point to a single-link file, not a hard link')
    } else {
      const submissionRealDir = realpathSync(dirname(filePath))
      const rawEvidenceRealPath = realpathSync(rawEvidencePath)
      if (!isInsideDirectory(submissionRealDir, rawEvidenceRealPath)) {
        errors.push('raw evidence path real target must stay inside the incoming submission directory')
      } else {
        const stat = statSync(rawEvidencePath)
        rawEvidenceFile = {
          path: relativeToRoot(rawEvidencePath),
          sha256: null,
          mtime: stat.mtime.toISOString(),
          sizeBytes: stat.size
        }
        if (!stat.isFile()) errors.push('raw evidence path must point to a file')
        if (stat.size !== submission.rawEvidenceSizeBytes) errors.push('rawEvidenceSizeBytes must match the raw evidence file size')
        if (stat.size > MAX_RAW_EVIDENCE_BYTES) errors.push(`raw evidence file exceeds ${MAX_RAW_EVIDENCE_BYTES} bytes`)
        if (isIsoTimestamp(submission?.rawEvidenceMtime) && Math.abs(stat.mtimeMs - Date.parse(submission.rawEvidenceMtime)) > RAW_EVIDENCE_MTIME_TOLERANCE_MS) {
          errors.push('rawEvidenceMtime must match the raw evidence file mtime')
        }
        if (isIsoTimestamp(submission?.submittedAt) && stat.mtimeMs - Date.parse(submission.submittedAt) > RAW_EVIDENCE_MTIME_TOLERANCE_MS) {
          errors.push('raw evidence file mtime must not be later than submission submittedAt')
        }
        const actualSha = sha256File(rawEvidencePath)
        rawEvidenceFile.sha256 = actualSha
        if (actualSha !== submission.rawEvidenceSha256) errors.push('rawEvidenceSha256 must match the raw evidence file')
        try {
          const rawEvidenceContent = readJson(rawEvidencePath)
          const rawEvidenceValidation = validateRawEvidenceContent(rawEvidenceContent, submission, {
            rawEvidencePath,
            submissionFilePath: filePath
          })
          errors.push(...rawEvidenceValidation.errors)
          rawEvidenceStructured = rawEvidenceValidation.metadata
          templatePlaceholderErrorCount += rawEvidenceStructured?.templatePlaceholderErrorCount ?? 0
        } catch (error) {
          errors.push(`raw evidence file must be valid JSON: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
    }
  }

  return {
    accepted: errors.length === 0,
    errors,
    summary: {
      file: relativeToRoot(filePath),
      ownerActionId: submission?.ownerActionId ?? null,
      gateId: submission?.gateId ?? null,
      submittedAt: submission?.submittedAt ?? null,
      submittedBy: submission?.submittedBy ?? null,
      rawEvidenceKind: submission?.rawEvidenceKind ?? null,
      rawEvidencePath: rawEvidencePath ? relativeToRoot(rawEvidencePath) : null,
      rawEvidenceSha256: submission?.rawEvidenceSha256 ?? null,
      rawEvidenceSizeBytes: submission?.rawEvidenceSizeBytes ?? null,
      rawEvidenceMtime: submission?.rawEvidenceMtime ?? null,
      rawEvidenceFile,
      rawEvidenceStructured,
      templatePlaceholderErrorCount,
      plannedFileIdentity: {
        expectedSubmissionFileName,
        actualSubmissionFileName,
        submissionFileNameMatched: expectedSubmissionFileName !== null && actualSubmissionFileName === expectedSubmissionFileName,
        expectedRawEvidenceFileName,
        actualRawEvidenceFileName: rawEvidencePath ? basename(rawEvidencePath) : null,
        rawEvidencePathMatched: expectedRawEvidencePath !== null && rawEvidencePath === expectedRawEvidencePath,
        allMatched: expectedSubmissionFileName !== null &&
          actualSubmissionFileName === expectedSubmissionFileName &&
          expectedRawEvidencePath !== null &&
          rawEvidencePath === expectedRawEvidencePath
      },
      command: submission?.command ?? null,
      environment: sanitizeEnvironment(submission?.environment),
      currentRevisionMatched: environmentMatchesCurrentRevision(submission?.environment, currentRevision),
      claim: sanitizeClaim(submission?.claim),
      accepted: errors.length === 0,
      errors
    }
  }
}

function validateEnvironment(environment, action, currentRevision = readCurrentGitRevision()) {
  const errors = []
  if (!environment || typeof environment !== 'object' || Array.isArray(environment)) return ['environment must be an object']
  const unexpected = unexpectedKeys(environment, ALLOWED_ENVIRONMENT_KEYS)
  if (unexpected.length > 0) errors.push(`unknown environment fields: ${unexpected.join(', ')}`)
  if (typeof environment.hostId !== 'string' || environment.hostId.trim().length === 0) errors.push('environment.hostId must be non-empty')
  if (typeof environment.platform !== 'string' || environment.platform.trim().length === 0) errors.push('environment.platform must be non-empty')
  if (typeof environment.devhubBranch !== 'string' || environment.devhubBranch.trim().length === 0) {
    errors.push('environment.devhubBranch must be non-empty')
  }
  if (typeof environment.devhubCommit !== 'string' || !FULL_GIT_COMMIT_RE.test(environment.devhubCommit)) {
    errors.push('environment.devhubCommit must be a full lowercase 40-character git commit hash')
  }
  if (typeof environment.devhubSourceManifestSha256 !== 'string' || !isSha256(environment.devhubSourceManifestSha256)) {
    errors.push('environment.devhubSourceManifestSha256 must be a lowercase sha256 value')
  }
  if (currentRevision?.available !== true) {
    errors.push('current git revision must be resolvable before accepting owner evidence')
  } else {
    if (environment.devhubBranch !== currentRevision.branch) {
      errors.push(`environment.devhubBranch must match current branch ${currentRevision.branch}`)
    }
    if (environment.devhubCommit !== currentRevision.commit) {
      errors.push(`environment.devhubCommit must match current HEAD ${currentRevision.commit}`)
    }
    if (environment.devhubSourceManifestSha256 !== currentRevision.sourceManifestSha256) {
      errors.push('environment.devhubSourceManifestSha256 must match the current controlled source manifest')
    }
  }
  for (const [key, expected] of [
    ['administrator', action?.requiresAdministrator],
    ['visibleTerminalAuthorized', action?.requiresVisibleTerminal],
    ['pnpmDevAuthorized', action?.requiresPnpmDev],
    ['authBackedCli', action?.requiresAuthBackedCli],
    ['manualRecording', action?.requiresManualRecording],
    ['multiHostMatrix', action?.requiresMultiHostMatrix]
  ]) {
    if (expected === true && environment[key] !== true) errors.push(`environment.${key} must be true for this action`)
    if (expected === false && typeof environment[key] !== 'boolean') errors.push(`environment.${key} must be boolean`)
  }
  return errors
}

function environmentMatchesCurrentRevision(environment, currentRevision = readCurrentGitRevision()) {
  return Boolean(
    environment &&
    typeof environment === 'object' &&
    !Array.isArray(environment) &&
    currentRevision?.available === true &&
    environment.devhubBranch === currentRevision.branch &&
    environment.devhubCommit === currentRevision.commit &&
    environment.devhubSourceManifestSha256 === currentRevision.sourceManifestSha256
  )
}

function validateClaim(claim) {
  const errors = []
  if (!claim || typeof claim !== 'object' || Array.isArray(claim)) return ['claim must be an object']
  const unexpected = unexpectedKeys(claim, ALLOWED_CLAIM_KEYS)
  if (unexpected.length > 0) errors.push(`unknown claim fields: ${unexpected.join(', ')}`)
  if (claim.productGateClosed === true) errors.push('claim.productGateClosed must not be true in the submission wrapper')
  if (claim.readyToClaimR9Complete === true) errors.push('claim.readyToClaimR9Complete must not be true in the submission wrapper')
  if (!['submitted', 'rejected', 'blocked'].includes(claim.status)) errors.push('claim.status must be submitted, rejected, or blocked')
  if (typeof claim.summary !== 'string' || claim.summary.trim().length === 0) errors.push('claim.summary must be a non-empty string')
  const text = [claim.status, claim.summary].filter(Boolean).join(' ')
  if (textContainsForbiddenCompletionAssertion(text)) errors.push('claim text must not assert completion in the wrapper')
  return errors
}

function sanitizeEnvironment(environment) {
  if (!environment || typeof environment !== 'object' || Array.isArray(environment)) return null
  return Object.fromEntries(Object.entries(environment).filter(([key]) => ALLOWED_ENVIRONMENT_KEYS.has(key)))
}

function sanitizeClaim(claim) {
  if (!claim || typeof claim !== 'object' || Array.isArray(claim)) return null
  return Object.fromEntries(Object.entries(claim).filter(([key]) => ALLOWED_CLAIM_KEYS.has(key)))
}

function environmentRequirementsForAction(action) {
  return {
    administrator: action.requiresAdministrator,
    visibleTerminalAuthorized: action.requiresVisibleTerminal,
    pnpmDevAuthorized: action.requiresPnpmDev,
    authBackedCli: action.requiresAuthBackedCli,
    manualRecording: action.requiresManualRecording,
    multiHostMatrix: action.requiresMultiHostMatrix
  }
}

function requiredObservationKeysForAction(action) {
  return Object.fromEntries(
    action.requiredRawEvidenceKinds.map(kind => [
      kind,
      REQUIRED_RAW_OBSERVATION_KEYS_BY_KIND[kind] ?? []
    ])
  )
}

function buildCoverageMatrix(submissions) {
  const submittedSubmissions = submissions.filter(item => item.accepted && item.claim?.status === 'submitted')
  return REQUIRED_OWNER_ACTION_IDS.map(ownerActionId => {
    const action = REQUIRED_ACTIONS[ownerActionId]
    const submittedForAction = submittedSubmissions.filter(item => item.ownerActionId === ownerActionId)
    const rejectedForAction = submissions.filter(item => item.ownerActionId === ownerActionId && item.accepted !== true)
    const acceptedRawEvidenceKinds = Array.from(new Set(
      submittedForAction
        .map(item => item.rawEvidenceKind)
        .filter(kind => action.requiredRawEvidenceKinds.includes(kind))
    )).sort()
    const missingRawEvidenceKinds = action.requiredRawEvidenceKinds.filter(kind => !acceptedRawEvidenceKinds.includes(kind))
    return {
      ownerActionId,
      gateId: action.gateId,
      status: missingRawEvidenceKinds.length === 0 ? 'all-required-kinds-submitted' : 'missing-required-kinds',
      productGateClosed: false,
      requiredRawEvidenceKinds: action.requiredRawEvidenceKinds,
      acceptedRawEvidenceKinds,
      missingRawEvidenceKinds,
      acceptedSubmissionCount: submittedForAction.length,
      rejectedSubmissionCount: rejectedForAction.length,
      environmentRequirements: environmentRequirementsForAction(action),
      requiredObservationKeysByKind: requiredObservationKeysForAction(action),
      currentBoundary: action.currentBoundary
    }
  })
}

function coverageMatrixCoversRequiredActions(coverageMatrix) {
  if (!Array.isArray(coverageMatrix) || coverageMatrix.length !== REQUIRED_OWNER_ACTION_IDS.length) return false
  const ids = new Set(coverageMatrix.map(item => item.ownerActionId))
  return REQUIRED_OWNER_ACTION_IDS.every(id => ids.has(id))
}

function acceptedSubmissionsReflectedInCoverage(submissions, coverageMatrix) {
  const rows = new Map(coverageMatrix.map(item => [item.ownerActionId, item]))
  return submissions
    .filter(item => item.accepted && item.claim?.status === 'submitted')
    .every(item => rows.get(item.ownerActionId)?.acceptedRawEvidenceKinds.includes(item.rawEvidenceKind))
}

function buildAuditManifest({ files, entries }) {
  const countByClassification = classification =>
    entries.filter(entry => entry.classification === classification).length
  const acceptedSubmissionCount = countByClassification('submission-accepted')
  const blockedSubmissionCount = countByClassification('submission-blocked')
  const reviewRejectedSubmissionCount = countByClassification('submission-review-rejected')
  const skippedClosureReviewDecisionFileCount = countByClassification('closure-review-decision-skipped')
  const closureReviewDecisionErrorCount = countByClassification('closure-review-decision-error')

  return {
    schemaVersion: AUDIT_MANIFEST_SCHEMA_VERSION,
    scannedFileCount: files.length,
    entryCount: entries.length,
    summary: {
      acceptedSubmissionCount,
      schemaAcceptedSubmissionCount: acceptedSubmissionCount + blockedSubmissionCount + reviewRejectedSubmissionCount,
      blockedSubmissionCount,
      reviewRejectedSubmissionCount,
      rejectedSubmissionCount: countByClassification('submission-rejected'),
      parseErrorCount: countByClassification('parse-error'),
      skippedRawEvidenceFileCount: countByClassification('raw-evidence-skipped'),
      skippedTemplateFileCount: countByClassification('template-skipped'),
      templateErrorCount: countByClassification('template-error'),
      skippedClosureReviewDecisionFileCount,
      closureReviewDecisionErrorCount
    },
    entries
  }
}

function sameStrings(left, right) {
  if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false
  const normalizedLeft = left.slice().sort()
  const normalizedRight = right.slice().sort()
  return normalizedLeft.every((value, index) => value === normalizedRight[index])
}

function incomingReadmeObservationKeyRowsCurrent(source) {
  const lines = typeof source === 'string' ? source.split(/\r?\n/u) : []
  const missingRows = Object.entries(REQUIRED_RAW_OBSERVATION_KEYS_BY_KIND)
    .map(([rawEvidenceKind, requiredKeys]) => {
      const row = lines.find(line => line.trim().startsWith('|') && line.includes(`\`${rawEvidenceKind}\``))
      const missingKeys = requiredKeys.filter(key => !row?.includes(`\`${key}\``))
      return {
        rawEvidenceKind,
        rowFound: Boolean(row),
        missingKeys
      }
    })
    .filter(row => !row.rowFound || row.missingKeys.length > 0)

  return {
    passed: missingRows.length === 0,
    missingRows
  }
}

function validateIncomingReadmeObservationKeys(submissionDir) {
  const readmePath = join(submissionDir, INCOMING_README_FILE_NAME)
  const canonicalSubmissionDir = resolve(submissionDir) === resolve(DEFAULT_SUBMISSION_DIR)
  if (!existsSync(readmePath)) {
    return {
      checked: false,
      required: canonicalSubmissionDir,
      passed: !canonicalSubmissionDir,
      path: relativeToRoot(readmePath),
      missingRows: canonicalSubmissionDir
        ? [{ rawEvidenceKind: INCOMING_README_FILE_NAME, rowFound: false, missingKeys: ['current required observation key table'] }]
        : []
    }
  }

  const result = incomingReadmeObservationKeyRowsCurrent(readFileSync(readmePath, 'utf8'))
  return {
    checked: true,
    required: canonicalSubmissionDir,
    path: relativeToRoot(readmePath),
    ...result
  }
}

function validateIncomingReadmePortableBoundArtifactGuidance(submissionDir) {
  const readmePath = join(submissionDir, INCOMING_README_FILE_NAME)
  const canonicalSubmissionDir = resolve(submissionDir) === resolve(DEFAULT_SUBMISSION_DIR)
  if (!existsSync(readmePath)) {
    return {
      checked: false,
      required: canonicalSubmissionDir,
      passed: !canonicalSubmissionDir,
      path: relativeToRoot(readmePath),
      missingTokens: canonicalSubmissionDir
        ? REQUIRED_INCOMING_README_PORTABLE_BOUND_ARTIFACT_GUIDANCE_TOKENS.slice()
        : []
    }
  }

  const readmeText = readFileSync(readmePath, 'utf8')
  const missingTokens = REQUIRED_INCOMING_README_PORTABLE_BOUND_ARTIFACT_GUIDANCE_TOKENS
    .filter(token => !readmeText.includes(token))
  return {
    checked: true,
    required: canonicalSubmissionDir,
    path: relativeToRoot(readmePath),
    passed: missingTokens.length === 0,
    missingTokens
  }
}

function validateIncomingReadmePlannedFileIdentityGuidance(submissionDir) {
  const readmePath = join(submissionDir, INCOMING_README_FILE_NAME)
  const canonicalSubmissionDir = resolve(submissionDir) === resolve(DEFAULT_SUBMISSION_DIR)
  if (!existsSync(readmePath)) {
    return {
      checked: false,
      required: canonicalSubmissionDir,
      passed: !canonicalSubmissionDir,
      path: relativeToRoot(readmePath),
      missingTokens: canonicalSubmissionDir
        ? REQUIRED_INCOMING_README_PLANNED_FILE_IDENTITY_GUIDANCE_TOKENS.slice()
        : []
    }
  }

  const readmeText = readFileSync(readmePath, 'utf8')
  const missingTokens = REQUIRED_INCOMING_README_PLANNED_FILE_IDENTITY_GUIDANCE_TOKENS
    .filter(token => !readmeText.includes(token))
  return {
    checked: true,
    required: canonicalSubmissionDir,
    path: relativeToRoot(readmePath),
    passed: missingTokens.length === 0,
    missingTokens
  }
}

function validateIncomingReadmeSubmissionBindingGuidance(submissionDir) {
  const readmePath = join(submissionDir, INCOMING_README_FILE_NAME)
  const canonicalSubmissionDir = resolve(submissionDir) === resolve(DEFAULT_SUBMISSION_DIR)
  if (!existsSync(readmePath)) {
    return {
      checked: false,
      required: canonicalSubmissionDir,
      passed: !canonicalSubmissionDir,
      path: relativeToRoot(readmePath),
      missingTokens: canonicalSubmissionDir
        ? REQUIRED_INCOMING_README_SUBMISSION_BINDING_GUIDANCE_TOKENS.slice()
        : []
    }
  }

  const readmeText = readFileSync(readmePath, 'utf8')
  const missingTokens = REQUIRED_INCOMING_README_SUBMISSION_BINDING_GUIDANCE_TOKENS
    .filter(token => !readmeText.includes(token))
  return {
    checked: true,
    required: canonicalSubmissionDir,
    path: relativeToRoot(readmePath),
    passed: missingTokens.length === 0,
    missingTokens
  }
}

function validateIncomingReadmeClosureReviewDecisionGuidance(submissionDir) {
  const readmePath = join(submissionDir, INCOMING_README_FILE_NAME)
  const canonicalSubmissionDir = resolve(submissionDir) === resolve(DEFAULT_SUBMISSION_DIR)
  if (!existsSync(readmePath)) {
    return {
      checked: false,
      required: canonicalSubmissionDir,
      passed: !canonicalSubmissionDir,
      path: relativeToRoot(readmePath),
      missingTokens: canonicalSubmissionDir
        ? REQUIRED_INCOMING_README_CLOSURE_REVIEW_DECISION_GUIDANCE_TOKENS.slice()
        : []
    }
  }

  const readmeText = readFileSync(readmePath, 'utf8')
  const missingTokens = REQUIRED_INCOMING_README_CLOSURE_REVIEW_DECISION_GUIDANCE_TOKENS
    .filter(token => !readmeText.includes(token))
  return {
    checked: true,
    required: canonicalSubmissionDir,
    path: relativeToRoot(readmePath),
    passed: missingTokens.length === 0,
    missingTokens
  }
}

function validateIncomingReadmeCurrentRevisionGuidance(submissionDir) {
  const readmePath = join(submissionDir, INCOMING_README_FILE_NAME)
  const canonicalSubmissionDir = resolve(submissionDir) === resolve(DEFAULT_SUBMISSION_DIR)
  if (!existsSync(readmePath)) {
    return {
      checked: false,
      required: canonicalSubmissionDir,
      passed: !canonicalSubmissionDir,
      path: relativeToRoot(readmePath),
      missingTokens: canonicalSubmissionDir
        ? REQUIRED_INCOMING_README_CURRENT_REVISION_GUIDANCE_TOKENS.slice()
        : []
    }
  }

  const readmeText = readFileSync(readmePath, 'utf8')
  const missingTokens = REQUIRED_INCOMING_README_CURRENT_REVISION_GUIDANCE_TOKENS
    .filter(token => !readmeText.includes(token))
  return {
    checked: true,
    required: canonicalSubmissionDir,
    path: relativeToRoot(readmePath),
    passed: missingTokens.length === 0,
    missingTokens
  }
}

function validateIncomingReadmeReviewStatusGuidance(submissionDir) {
  const readmePath = join(submissionDir, INCOMING_README_FILE_NAME)
  const canonicalSubmissionDir = resolve(submissionDir) === resolve(DEFAULT_SUBMISSION_DIR)
  if (!existsSync(readmePath)) {
    return {
      checked: false,
      required: canonicalSubmissionDir,
      passed: !canonicalSubmissionDir,
      path: relativeToRoot(readmePath),
      missingTokens: canonicalSubmissionDir
        ? REQUIRED_INCOMING_README_REVIEW_STATUS_GUIDANCE_TOKENS.slice()
        : []
    }
  }

  const readmeText = readFileSync(readmePath, 'utf8')
  const missingTokens = REQUIRED_INCOMING_README_REVIEW_STATUS_GUIDANCE_TOKENS
    .filter(token => !readmeText.includes(token))
  return {
    checked: true,
    required: canonicalSubmissionDir,
    path: relativeToRoot(readmePath),
    passed: missingTokens.length === 0,
    missingTokens
  }
}

function validateIncomingReadmeEnvironmentGuidance(submissionDir) {
  const readmePath = join(submissionDir, INCOMING_README_FILE_NAME)
  const canonicalSubmissionDir = resolve(submissionDir) === resolve(DEFAULT_SUBMISSION_DIR)
  if (!existsSync(readmePath)) {
    return {
      checked: false,
      required: canonicalSubmissionDir,
      passed: !canonicalSubmissionDir,
      path: relativeToRoot(readmePath),
      missingTokens: canonicalSubmissionDir
        ? REQUIRED_INCOMING_README_ENVIRONMENT_GUIDANCE_TOKENS.slice()
        : []
    }
  }

  const readmeText = readFileSync(readmePath, 'utf8')
  const missingTokens = REQUIRED_INCOMING_README_ENVIRONMENT_GUIDANCE_TOKENS
    .filter(token => !readmeText.includes(token))
  return {
    checked: true,
    required: canonicalSubmissionDir,
    path: relativeToRoot(readmePath),
    passed: missingTokens.length === 0,
    missingTokens
  }
}

function validateIncomingReadmeTemplateScaffoldingGuidance(submissionDir) {
  const readmePath = join(submissionDir, INCOMING_README_FILE_NAME)
  const canonicalSubmissionDir = resolve(submissionDir) === resolve(DEFAULT_SUBMISSION_DIR)
  if (!existsSync(readmePath)) {
    return {
      checked: false,
      required: canonicalSubmissionDir,
      passed: !canonicalSubmissionDir,
      path: relativeToRoot(readmePath),
      missingTokens: canonicalSubmissionDir
        ? REQUIRED_INCOMING_README_TEMPLATE_SCAFFOLDING_GUIDANCE_TOKENS.slice()
        : []
    }
  }

  const readmeText = readFileSync(readmePath, 'utf8')
  const missingTokens = REQUIRED_INCOMING_README_TEMPLATE_SCAFFOLDING_GUIDANCE_TOKENS
    .filter(token => !readmeText.includes(token))
  return {
    checked: true,
    required: canonicalSubmissionDir,
    path: relativeToRoot(readmePath),
    passed: missingTokens.length === 0,
    missingTokens
  }
}

function auditManifestCoversFiles(auditManifest, files) {
  const expectedFiles = files.map(file => relativeToRoot(file))
  const actualFiles = (auditManifest?.entries ?? []).map(entry => entry.file)
  return auditManifest?.schemaVersion === AUDIT_MANIFEST_SCHEMA_VERSION &&
    auditManifest?.scannedFileCount === files.length &&
    auditManifest?.entryCount === files.length &&
    sameStrings(actualFiles, expectedFiles) &&
    new Set(actualFiles).size === actualFiles.length
}

function auditManifestHashesEveryFile(auditManifest) {
  return (auditManifest?.entries ?? []).every(entry =>
    isSha256(entry.sha256) &&
    Number.isInteger(entry.sizeBytes) &&
    entry.sizeBytes >= 0 &&
    isIsoTimestamp(entry.mtime) &&
    typeof entry.classification === 'string' &&
    entry.classification.length > 0 &&
    typeof entry.reason === 'string' &&
    entry.reason.length > 0
  )
}

function auditManifestCountsMatchSummary(auditManifest, submissionSummary) {
  const summary = auditManifest?.summary
  return summary?.acceptedSubmissionCount === submissionSummary.acceptedSubmissionCount &&
    summary?.schemaAcceptedSubmissionCount === submissionSummary.schemaAcceptedSubmissionCount &&
    summary?.blockedSubmissionCount === submissionSummary.blockedSubmissionCount &&
    summary?.reviewRejectedSubmissionCount === submissionSummary.reviewRejectedSubmissionCount &&
    summary?.rejectedSubmissionCount === submissionSummary.rejectedSubmissionCount &&
    summary?.parseErrorCount === submissionSummary.parseErrorCount &&
    summary?.skippedRawEvidenceFileCount === submissionSummary.skippedRawEvidenceFileCount &&
    summary?.skippedTemplateFileCount === submissionSummary.skippedTemplateFileCount &&
    summary?.templateErrorCount === submissionSummary.templateErrorCount &&
    summary?.skippedClosureReviewDecisionFileCount === submissionSummary.skippedClosureReviewDecisionFileCount &&
    summary?.closureReviewDecisionErrorCount === submissionSummary.closureReviewDecisionErrorCount
}

function auditManifestAcceptedSubmissionsAreHashBound(auditManifest) {
  return (auditManifest?.entries ?? [])
    .filter(entry => ['submission-accepted', 'submission-blocked', 'submission-review-rejected'].includes(entry.classification))
    .every(entry =>
      isSha256(entry.rawEvidenceSha256) &&
      entry.rawEvidenceFileSha256 === entry.rawEvidenceSha256 &&
      entry.rawEvidenceFileSizeBytes === entry.rawEvidenceSizeBytes &&
      entry.rawEvidenceFileMtime === entry.rawEvidenceMtime
    )
}

function closureReviewDecisionHashBindingsMatchAcceptedEvidence(decisionSummaries, auditManifest) {
  return buildOwnerEvidenceClosureHashBindingContract(decisionSummaries, auditManifest)
}

function buildOwnerEvidenceSubmissionsReport({
  submissionDir = DEFAULT_SUBMISSION_DIR,
  generatedAt = new Date(),
  currentRevision = readCurrentGitRevision(),
  selfTest = null
} = {}) {
  const files = listSubmissionFiles(submissionDir)
  const parseErrors = []
  const validations = []
  const skippedRawEvidenceFiles = []
  const skippedTemplateFiles = []
  const templateErrors = []
  const skippedClosureReviewDecisionFiles = []
  const skippedClosureReviewDecisionSummaries = []
  const closureReviewDecisionErrors = []
  const auditEntries = []
  const claimedBoundArtifactFiles = new Map()

  for (const filePath of files) {
    try {
      const submissionFileStat = lstatSync(filePath)
      if (submissionFileStat.isSymbolicLink()) {
        const message = 'submission wrapper file must be a regular file, not a symbolic link'
        parseErrors.push({
          file: relativeToRoot(filePath),
          error: message
        })
        auditEntries.push(auditEntryForSymlinkSubmissionFile(filePath, message))
        continue
      }
      if (fileHasMultipleHardlinks(submissionFileStat)) {
        const message = 'submission wrapper file must be a single-link regular file, not a hard link'
        parseErrors.push({
          file: relativeToRoot(filePath),
          error: message
        })
        auditEntries.push(auditEntryForHardlinkSubmissionFile(filePath, message))
        continue
      }
      if (!submissionFileStat.isFile()) {
        const message = 'submission wrapper path must point to a file'
        parseErrors.push({
          file: relativeToRoot(filePath),
          error: message
        })
        auditEntries.push(auditEntryForParseError(filePath, new Error(message)))
        continue
      }
      const submissionRealDir = realpathSync(submissionDir)
      const submissionRealPath = realpathSync(filePath)
      if (!isInsideDirectory(submissionRealDir, submissionRealPath)) {
        const message = 'submission wrapper real path must stay inside the incoming submission directory'
        parseErrors.push({
          file: relativeToRoot(filePath),
          error: message
        })
        auditEntries.push(auditEntryForParseError(filePath, new Error(message)))
        continue
      }
      const parsed = readJson(filePath)
      const templateValidation = validateTemplateFile(parsed, filePath)
      if (templateValidation) {
        if (templateValidation.skipped) {
          skippedTemplateFiles.push(templateValidation.summary.file)
          auditEntries.push(auditEntryForParsedFile(
            filePath,
            parsed,
            'template-skipped',
            'explicit templateOnly/doNotSubmitAsEvidence file skipped as non-evidence',
            {
              reviewGuidanceKindCount: templateValidation.summary.reviewGuidanceKindCount,
              reviewGuidanceRuleCount: templateValidation.summary.reviewGuidanceRuleCount
            }
          ))
        } else {
          templateErrors.push(templateValidation.summary)
          auditEntries.push(auditEntryForParsedFile(
            filePath,
            parsed,
            'template-error',
            templateValidation.summary.errors[0] ?? 'template rejected before skip',
            { errorCount: templateValidation.summary.errors.length }
          ))
        }
        continue
      }
      if (parsed?.schemaVersion === RAW_EVIDENCE_SCHEMA_VERSION) {
        skippedRawEvidenceFiles.push(relativeToRoot(filePath))
        auditEntries.push(auditEntryForParsedFile(
          filePath,
          parsed,
          'raw-evidence-skipped',
          'raw evidence files are referenced by submission wrappers and skipped as standalone submissions',
          { capturedAt: parsed?.capturedAt ?? null }
        ))
        continue
      }
      const closureReviewDecisionValidation = validateClosureReviewDecisionFile(parsed, filePath, { currentRevision })
      if (closureReviewDecisionValidation) {
        if (closureReviewDecisionValidation.skipped) {
          skippedClosureReviewDecisionFiles.push(closureReviewDecisionValidation.summary.file)
          skippedClosureReviewDecisionSummaries.push(closureReviewDecisionValidation.summary)
          auditEntries.push(auditEntryForParsedFile(
            filePath,
            parsed,
            'closure-review-decision-skipped',
            'closure-review decision files are reviewer-authored closure inputs and skipped as owner evidence',
            {
              plannedDecisionFileName: closureReviewDecisionValidation.summary.plannedDecisionFileName,
              acceptedSubmissionFileSha256Count: closureReviewDecisionValidation.summary.acceptedSubmissionFileSha256s.length,
              acceptedRawEvidenceFileSha256Count: closureReviewDecisionValidation.summary.acceptedRawEvidenceFileSha256s.length,
              decision: closureReviewDecisionValidation.summary.decision
            }
          ))
        } else {
          closureReviewDecisionErrors.push(closureReviewDecisionValidation.summary)
          auditEntries.push(auditEntryForParsedFile(
            filePath,
            parsed,
            'closure-review-decision-error',
            closureReviewDecisionValidation.summary.errors[0] ?? 'closure-review decision rejected before skip',
            {
              plannedDecisionFileName: closureReviewDecisionValidation.summary.plannedDecisionFileName,
              decision: closureReviewDecisionValidation.summary.decision,
              errorCount: closureReviewDecisionValidation.summary.errors.length
            }
          ))
        }
        continue
      }
      const validation = validateSubmission(parsed, filePath, { generatedAt, currentRevision })
      if (validation.accepted) {
        const contract = REQUIRED_BOUND_ARTIFACT_BY_KIND[parsed.rawEvidenceKind]
        const rawEvidencePath = resolve(dirname(filePath), parsed.rawEvidencePath)
        const rawEvidence = readJson(rawEvidencePath)
        const artifactRealPath = realpathSync(resolve(
          dirname(rawEvidencePath),
          rawEvidence.observations[contract.observationKey].path
        ))
        const artifactIdentity = process.platform === 'win32'
          ? artifactRealPath.toLowerCase()
          : artifactRealPath
        const firstClaimingSubmission = claimedBoundArtifactFiles.get(artifactIdentity)
        if (firstClaimingSubmission) {
          validation.errors.push(
            `bound evidence artifact file must not be shared across submission wrappers; already bound by ${firstClaimingSubmission}`
          )
          validation.accepted = false
          validation.summary.accepted = false
        } else {
          claimedBoundArtifactFiles.set(artifactIdentity, relativeToRoot(filePath))
        }
      }
      validations.push(validation)
      auditEntries.push(auditEntryForSubmission(filePath, parsed, validation.summary))
    } catch (error) {
      parseErrors.push({
        file: relativeToRoot(filePath),
        error: error instanceof Error ? error.message : String(error)
      })
      auditEntries.push(auditEntryForParseError(filePath, error))
    }
  }

  const submissions = validations.map(item => item.summary)
  const schemaAcceptedSubmissions = submissions.filter(item => item.accepted)
  const acceptedSubmissions = schemaAcceptedSubmissions.filter(item => item.claim?.status === 'submitted')
  const blockedSubmissions = schemaAcceptedSubmissions.filter(item => item.claim?.status === 'blocked')
  const reviewRejectedSubmissions = schemaAcceptedSubmissions.filter(item => item.claim?.status === 'rejected')
  const acceptedOwnerActionIds = Array.from(new Set(
    acceptedSubmissions.map(item => item.ownerActionId)
  ))
  const coverageMatrix = buildCoverageMatrix(submissions)
  const allRequiredKindsSubmittedOwnerActionIds = coverageMatrix
    .filter(item => item.status === 'all-required-kinds-submitted')
    .map(item => item.ownerActionId)
  const discoveredSubmissionCount = validations.length + parseErrors.length
  const submissionSummary = {
    discoveredSubmissionCount,
    acceptedSubmissionCount: acceptedSubmissions.length,
    schemaAcceptedSubmissionCount: schemaAcceptedSubmissions.length,
    blockedSubmissionCount: blockedSubmissions.length,
    reviewRejectedSubmissionCount: reviewRejectedSubmissions.length,
    rejectedSubmissionCount: submissions.filter(item => !item.accepted).length,
    parseErrorCount: parseErrors.length,
    templateErrorCount: templateErrors.length,
    skippedClosureReviewDecisionFileCount: skippedClosureReviewDecisionFiles.length,
    closureReviewDecisionErrorCount: closureReviewDecisionErrors.length,
    acceptedOwnerActionIds,
    missingOwnerActionIds: REQUIRED_OWNER_ACTION_IDS.filter(id => !acceptedOwnerActionIds.includes(id)),
    allRequiredKindsSubmittedOwnerActionIds,
    missingRequiredEvidenceOwnerActionIds: REQUIRED_OWNER_ACTION_IDS.filter(id => !allRequiredKindsSubmittedOwnerActionIds.includes(id)),
    plannedFileIdentityMatchedSubmissionCount: submissions.filter(item => item.plannedFileIdentity?.allMatched === true).length,
    schemaAcceptedSubmissionsWithPlannedFileIdentities: schemaAcceptedSubmissions.filter(item => item.plannedFileIdentity?.allMatched === true).length,
    acceptedSubmissionsWithPlannedFileIdentities: acceptedSubmissions.filter(item => item.plannedFileIdentity?.allMatched === true).length,
    skippedRawEvidenceFileCount: skippedRawEvidenceFiles.length,
    skippedTemplateFileCount: skippedTemplateFiles.length
  }
  const auditManifest = buildAuditManifest({ files, entries: auditEntries })
  const closureReviewDecisionHashBindingContract = closureReviewDecisionHashBindingsMatchAcceptedEvidence(
    skippedClosureReviewDecisionSummaries,
    auditManifest
  )
  const closureReviewDecisionContract = buildOwnerEvidenceClosureReviewContract({
    requiredActions: REQUIRED_ACTIONS,
    acceptedSubmissions,
    coverageMatrix,
    decisionSummaries: skippedClosureReviewDecisionSummaries,
    hashBindingContract: closureReviewDecisionHashBindingContract
  })
  const incomingReadmeObservationKeyContract = validateIncomingReadmeObservationKeys(submissionDir)
  const incomingReadmePortableBoundArtifactGuidanceContract = validateIncomingReadmePortableBoundArtifactGuidance(submissionDir)
  const incomingReadmePlannedFileIdentityGuidanceContract = validateIncomingReadmePlannedFileIdentityGuidance(submissionDir)
  const incomingReadmeSubmissionBindingGuidanceContract = validateIncomingReadmeSubmissionBindingGuidance(submissionDir)
  const incomingReadmeClosureReviewDecisionGuidanceContract = validateIncomingReadmeClosureReviewDecisionGuidance(submissionDir)
  const incomingReadmeCurrentRevisionGuidanceContract = validateIncomingReadmeCurrentRevisionGuidance(submissionDir)
  const incomingReadmeReviewStatusGuidanceContract = validateIncomingReadmeReviewStatusGuidance(submissionDir)
  const incomingReadmeEnvironmentGuidanceContract = validateIncomingReadmeEnvironmentGuidance(submissionDir)
  const incomingReadmeTemplateScaffoldingGuidanceContract = validateIncomingReadmeTemplateScaffoldingGuidance(submissionDir)
  const assertions = {
    noParseErrors: parseErrors.length === 0,
    noTemplateErrors: templateErrors.length === 0,
    noClosureReviewDecisionErrors: closureReviewDecisionErrors.length === 0,
    closureReviewDecisionFilesDoNotCountAsEvidence: skippedClosureReviewDecisionFiles.length ===
      auditManifest.entries.filter(entry => entry.classification === 'closure-review-decision-skipped').length &&
      acceptedSubmissions.every(item => item.schemaVersion !== CLOSURE_REVIEW_DECISION_SCHEMA_VERSION),
    closureReviewDecisionHashesMatchAcceptedEvidence: closureReviewDecisionHashBindingContract.passed === true,
    closureReviewDecisionContractCurrent: closureReviewDecisionContract.passed === true,
    currentActionSetCoveredByRunbook: REQUIRED_OWNER_ACTION_IDS.length === 7 &&
      REQUIRED_OWNER_ACTION_IDS.every(id => REQUIRED_ACTIONS[id]?.gateId),
    everySubmissionAcceptedByStrictSchema: submissions.every(item => item.accepted),
    noSubmissionClaimsCompletion: submissions.every(item =>
      item.claim?.productGateClosed !== true &&
      item.claim?.readyToClaimR9Complete !== true &&
      !FORBIDDEN_COMPLETION_TEXT_RE.test([item.claim?.status, item.claim?.summary].filter(Boolean).join(' '))
    ),
    acceptedSubmissionsHaveStructuredRawEvidence: acceptedSubmissions.every(item =>
      item.rawEvidenceStructured?.schemaVersion === RAW_EVIDENCE_SCHEMA_VERSION &&
      item.rawEvidenceStructured.observationKeys.length > 0
    ),
    acceptedSubmissionsHaveSemanticRawEvidence: acceptedSubmissions.every(item => item.rawEvidenceStructured?.semanticValidation === 'passed'),
    acceptedSubmissionsHaveNoTemplatePlaceholders: acceptedSubmissions.every(item => item.templatePlaceholderErrorCount === 0),
    acceptedSubmissionsHaveTimestampOrderedEvidence: acceptedSubmissions.every(item =>
      isIsoTimestamp(item.submittedAt) &&
      !isLaterThanWithTolerance(item.submittedAt, generatedAt.toISOString()) &&
      isIsoTimestamp(item.rawEvidenceStructured?.capturedAt) &&
      isIsoTimestamp(item.rawEvidenceMtime) &&
      !isLaterThanWithTolerance(item.rawEvidenceStructured.capturedAt, item.submittedAt) &&
      !isLaterThanWithTolerance(item.rawEvidenceMtime, item.submittedAt) &&
      isIsoTimestamp(item.rawEvidenceFile?.mtime) &&
      !isLaterThanWithTolerance(item.rawEvidenceFile.mtime, item.submittedAt)
    ),
    acceptedSubmissionsMatchCurrentRevision: acceptedSubmissions.every(item => item.currentRevisionMatched === true),
    submissionsUsePlannedFileIdentities: submissions.every(item => item.plannedFileIdentity?.allMatched === true),
    acceptedSubmissionsMatchPlannedFileIdentities: acceptedSubmissions.every(item => item.plannedFileIdentity?.allMatched === true),
    coverageMatrixCoversEveryRequiredAction: coverageMatrixCoversRequiredActions(coverageMatrix),
    acceptedSubmissionsReflectedInCoverage: acceptedSubmissionsReflectedInCoverage(submissions, coverageMatrix),
    coverageMatrixDoesNotCloseProductGates: coverageMatrix.every(item => item.productGateClosed === false),
    acceptedSubmissionsDoNotCloseProductGates: true,
    auditManifestCoversEveryScannedFile: auditManifestCoversFiles(auditManifest, files),
    auditManifestHashesEveryScannedFile: auditManifestHashesEveryFile(auditManifest),
    auditManifestCountsMatchSummary: auditManifestCountsMatchSummary(auditManifest, submissionSummary),
    auditManifestAcceptedSubmissionsAreHashBound: auditManifestAcceptedSubmissionsAreHashBound(auditManifest),
    incomingReadmeObservationKeysCurrent: incomingReadmeObservationKeyContract.passed === true,
    incomingReadmePortableBoundArtifactGuidanceCurrent: incomingReadmePortableBoundArtifactGuidanceContract.passed === true,
    incomingReadmePlannedFileIdentityGuidanceCurrent: incomingReadmePlannedFileIdentityGuidanceContract.passed === true,
    incomingReadmeSubmissionBindingGuidanceCurrent: incomingReadmeSubmissionBindingGuidanceContract.passed === true,
    incomingReadmeClosureReviewDecisionGuidanceCurrent: incomingReadmeClosureReviewDecisionGuidanceContract.passed === true,
    incomingReadmeCurrentRevisionGuidanceCurrent: incomingReadmeCurrentRevisionGuidanceContract.passed === true,
    incomingReadmeReviewStatusGuidanceCurrent: incomingReadmeReviewStatusGuidanceContract.passed === true,
    incomingReadmeEnvironmentGuidanceCurrent: incomingReadmeEnvironmentGuidanceContract.passed === true,
    incomingReadmeTemplateScaffoldingGuidanceCurrent: incomingReadmeTemplateScaffoldingGuidanceContract.passed === true,
    templateFilesCarrySemanticReviewGuidance: auditManifest.entries
      .filter(entry => entry.classification === 'template-skipped')
      .every(entry => Number.isInteger(entry.reviewGuidanceRuleCount) && entry.reviewGuidanceRuleCount > 0)
  }

  return {
    schemaVersion: REPORT_SCHEMA_VERSION,
    generatedAt: generatedAt.toISOString(),
    hostPlatform: process.platform,
    proofKind: 'r9-owner-evidence-submissions',
    allPassed: Object.values(assertions).every(Boolean) && (selfTest?.failedCaseCount ?? 0) === 0,
    currentRevision,
    submissionDir: relativeToRoot(submissionDir),
    submissionSummary,
    requiredActions: REQUIRED_ACTIONS,
    coverageMatrix,
    submissions,
    auditManifest,
    incomingReadmeObservationKeyContract,
    incomingReadmePortableBoundArtifactGuidanceContract,
    incomingReadmePlannedFileIdentityGuidanceContract,
    incomingReadmeSubmissionBindingGuidanceContract,
    incomingReadmeClosureReviewDecisionGuidanceContract,
    incomingReadmeCurrentRevisionGuidanceContract,
    incomingReadmeReviewStatusGuidanceContract,
    incomingReadmeEnvironmentGuidanceContract,
    incomingReadmeTemplateScaffoldingGuidanceContract,
    closureReviewDecisionHashBindingContract,
    closureReviewDecisionContract,
    closureReviewDecisionSummaries: skippedClosureReviewDecisionSummaries,
    parseErrors,
    skippedRawEvidenceFiles,
    skippedTemplateFiles,
    skippedClosureReviewDecisionFiles,
    templateErrors,
    closureReviewDecisionErrors,
    assertions,
    selfTest,
    limitations: [
      'This verifier validates external owner-evidence submission wrappers plus raw evidence hash, mtime, size, command, and structured content.',
      'Template files are allowed next to incoming evidence only when they use the owner-evidence template schema and explicit templateOnly/doNotSubmitAsEvidence markers.',
      'It does not start Electron, pnpm dev, Windows Terminal, live benches, packet capture, auth-backed CLI tasks, or manual recording.',
      'Accepted submissions remain review inputs; this verifier only emits hash-bound independent-review closure candidates and does not itself mark a product gate closed.'
    ]
  }
}

function canonicalOwnerEvidenceSubmissionsReportPath(artifactRoot = artifactsDir) {
  return join(artifactRoot, 'r9-owner-evidence-submissions', CURRENT_OWNER_EVIDENCE_SUBMISSIONS_FILE_NAME)
}

function failedOwnerEvidenceSubmissionsSidecarPath(reportPath) {
  return reportPath.endsWith('.json')
    ? reportPath.replace(/\.json$/u, `.failed-${timestampForFile()}.json`)
    : `${reportPath}.failed-${timestampForFile()}.json`
}

function writeJsonReport(reportPath, report, options = {}) {
  const artifactRoot = options.artifactRoot ?? artifactsDir
  const canonicalPath = canonicalOwnerEvidenceSubmissionsReportPath(artifactRoot)
  const existingCanonical = readJsonOrNull(canonicalPath)
  const preservedCanonical = !report.allPassed &&
    resolve(reportPath) === resolve(canonicalPath) &&
    existingCanonical?.schemaVersion === REPORT_SCHEMA_VERSION &&
    existingCanonical?.proofKind === 'r9-owner-evidence-submissions' &&
    existingCanonical?.allPassed === true
  const path = preservedCanonical ? failedOwnerEvidenceSubmissionsSidecarPath(reportPath) : reportPath
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
  return {
    reportPath: path,
    canonicalPath,
    preservedCanonical
  }
}

function withTempSubmissionDir(callback) {
  const tempRoot = mkdtempSync(join(tmpdir(), 'devhub-r9-owner-evidence-'))
  try {
    return callback(tempRoot)
  } finally {
    rmSync(tempRoot, { recursive: true, force: true })
  }
}

function writeRawEvidence(dir, name, content, { mtimeIso = null } = {}) {
  const filePath = join(dir, name)
  const serialized = typeof content === 'string' ? content : `${JSON.stringify(content, null, 2)}\n`
  writeFileSync(filePath, serialized, 'utf8')
  if (mtimeIso !== null) {
    const mtime = new Date(mtimeIso)
    utimesSync(filePath, mtime, mtime)
  }
  const stat = statSync(filePath)
  return {
    path: filePath,
    sha256: sha256File(filePath),
    sizeBytes: stat.size,
    mtime: stat.mtime.toISOString()
  }
}

function writeEvidenceArtifact(dir, name, content, { mtimeIso = '2026-06-08T00:00:00.000Z' } = {}) {
  const filePath = join(dir, name)
  writeFileSync(filePath, content, 'utf8')
  const mtime = new Date(mtimeIso)
  utimesSync(filePath, mtime, mtime)
  const stat = statSync(filePath)
  return {
    path: filePath,
    relativePath: name,
    sha256: sha256File(filePath),
    sizeBytes: stat.size,
    mtime: stat.mtime.toISOString()
  }
}

function writeRecordingArtifact(
  dir,
  name = 'taskmgr-side-by-side-recording.png',
  content = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'),
  options = {}
) {
  return writeEvidenceArtifact(dir, name, content, options)
}

function evidenceArtifactDescriptor(artifact) {
  return {
    path: artifact.relativePath,
    sha256: artifact.sha256,
    sizeBytes: artifact.sizeBytes,
    mtime: artifact.mtime
  }
}

function writeZeroEgressEtwTraceFixture(dir, label, eventCount, processIds, durationSeconds) {
  const startedAt = '2026-06-08T00:00:00.000Z'
  const endedAt = new Date(Date.parse(startedAt) + durationSeconds * 1000).toISOString()
  const attributionIntervals = processIds.map(processId => ({
    processId,
    startAt: startedAt,
    endAt: endedAt,
    source: 'self-test'
  }))
  const etlName = `zero-egress-${label}.etl`
  const summaryName = `zero-egress-${label}-summary.xml`
  const eventsName = `zero-egress-${label}-events.json`
  const etl = writeEvidenceArtifact(dir, etlName, `self-test ETL ${label}\n`)
  const summary = writeEvidenceArtifact(dir, summaryName, `<TraceSummary label="${label}" count="${eventCount}"/>\n`)
  const events = Array.from({ length: eventCount }, (_, index) => ({
    id: 1002,
    version: 0,
    timeCreated: `2026-06-08T00:00:0${index}.500Z`,
    providerName: ZERO_EGRESS_ETW_PROVIDER,
    headerProcessId: processIds[0],
    payloadProcessIds: [],
    matchedTargetProcessIds: [processIds[0]],
    matchedAttributionInterval: attributionIntervals[0],
    remoteOrDestinationAddresses: ['1.1.1.1'],
    addressClassification: 'non-loopback',
    data: {
      RemoteAddress: '1.1.1.1:443'
    },
    message: 'self-test filtered non-loopback TCP/IP event'
  }))
  const providerEventCount = eventCount + 3
  const scannedEventCount = providerEventCount + 2
  const eventsArtifact = writeEvidenceArtifact(
    dir,
    eventsName,
    `${JSON.stringify({
      schemaVersion: 'devhub-temporal-lineage-filtered-tcpip-etw-events-v3',
      provider: ZERO_EGRESS_ETW_PROVIDER,
      processIds,
      attributionMethod: 'event-header-process-id-and-time-window',
      attributionIntervals,
      providerStreamMethod: 'System.Diagnostics.Eventing.Reader.EventLogReader',
      postExportAttributionRequired: true,
      rawProviderFilterMayEmitUnattributedEvents: true,
      scannedEventCount,
      providerEventCount,
      pidMatchedEventCount: eventCount,
      temporalExcludedEventCount: 0,
      eventCount,
      addressBearingEventCount: eventCount,
      nonLoopbackEventCount: eventCount,
      loopbackOrUnspecifiedEventCount: 0,
      unclassifiedEventCount: 0,
      events
    }, null, 2)}\n`
  )
  return {
    schemaVersion: 'devhub-temporal-lineage-filtered-tcpip-etw-trace-v3',
    provider: ZERO_EGRESS_ETW_PROVIDER,
    sessionName: `DevHubR9ZeroEgress-self-test-${label}`,
    namedSessionIsolation: true,
    statusProbe: 'logman query -ets',
    providerFilter: {
      enabled: true,
      processIdFilterEnabled: false,
      processIds: [],
      ipv4Address: ZERO_EGRESS_ETW_IPV4_FILTER,
      ipv6Address: ZERO_EGRESS_ETW_IPV6_FILTER,
      requestedNonLoopbackOnly: true,
      rawTraceMayContainUnattributedEvents: true
    },
    postExportAttribution: {
      required: true,
      method: 'event-header-process-id-and-time-window',
      temporalIntervalsRequired: true,
      processIds,
      intervals: attributionIntervals
    },
    eventStreamReader: 'System.Diagnostics.Eventing.Reader.EventLogReader',
    maxTraceSizeMegabytes: ZERO_EGRESS_ETW_MAX_SIZE_MEGABYTES,
    maxTraceSizeBytes: ZERO_EGRESS_ETW_MAX_SIZE_BYTES,
    requiredTraceHeadroomBytes: ZERO_EGRESS_ETW_REQUIRED_HEADROOM_BYTES,
    safeTraceSizeLimitBytes: ZERO_EGRESS_ETW_SAFE_SIZE_LIMIT_BYTES,
    etlBelowSafeSizeLimit: true,
    keywords: ZERO_EGRESS_ETW_KEYWORDS,
    level: ZERO_EGRESS_ETW_LEVEL,
    startedAt,
    endedAt,
    durationSeconds,
    startExitCode: 0,
    statusExitCode: 0,
    stopExitCode: 0,
    exportExitCode: 0,
    scannedEventCount,
    providerEventCount,
    pidMatchedEventCount: eventCount,
    temporalExcludedEventCount: 0,
    eventCount,
    addressBearingEventCount: eventCount,
    nonLoopbackEventCount: eventCount,
    loopbackOrUnspecifiedEventCount: 0,
    unclassifiedEventCount: 0,
    collectorPassed: true,
    artifacts: {
      etlPath: `./${etl.relativePath}`,
      summaryPath: `./${summary.relativePath}`,
      eventsPath: `./${eventsArtifact.relativePath}`,
      startLogPath: `./zero-egress-${label}-start.log`,
      statusLogPath: `./zero-egress-${label}-status.log`,
      stopLogPath: `./zero-egress-${label}-stop.log`,
      exportLogPath: `./zero-egress-${label}-export.log`,
      etlSizeBytes: etl.sizeBytes,
      summarySizeBytes: summary.sizeBytes,
      eventsSizeBytes: eventsArtifact.sizeBytes,
      etlSha256: etl.sha256,
      summarySha256: summary.sha256,
      eventsSha256: eventsArtifact.sha256
    }
  }
}

function writeZeroEgressWfpTraceFixture(dir, label, nonLoopbackOutboundEventCount, processIds, durationSeconds) {
  const startedAt = '2026-06-08T00:00:00.000Z'
  const endedAt = new Date(Date.parse(startedAt) + durationSeconds * 1000).toISOString()
  const attributionIntervals = processIds.map(processId => ({
    processId,
    startAt: startedAt,
    endAt: endedAt,
    source: 'self-test'
  }))
  const events = Array.from({ length: nonLoopbackOutboundEventCount }, (_, index) => ({
    id: 5156,
    recordId: 10_000 + index,
    timeCreated: `2026-06-08T00:00:0${index}.500Z`,
    providerName: ZERO_EGRESS_WFP_PROVIDER,
    processId: processIds[0],
    application: '\\device\\harddiskvolume3\\windows\\system32\\windowspowershell\\v1.0\\powershell.exe',
    direction: ZERO_EGRESS_WFP_OUTBOUND_DIRECTION,
    sourceAddress: '192.0.2.10',
    sourcePort: '50000',
    destinationAddress: ZERO_EGRESS_ETW_CONTROL_HOST,
    destinationPort: String(ZERO_EGRESS_ETW_CONTROL_PORT),
    protocol: '6',
    layerName: '%%14610',
    outcome: 'permitted',
    destinationClassification: 'non-loopback',
    matchedAttributionInterval: attributionIntervals[0],
    data: {
      ProcessID: String(processIds[0]),
      Application: '\\device\\harddiskvolume3\\windows\\system32\\windowspowershell\\v1.0\\powershell.exe',
      Direction: ZERO_EGRESS_WFP_OUTBOUND_DIRECTION,
      SourceAddress: '192.0.2.10',
      SourcePort: '50000',
      DestAddress: ZERO_EGRESS_ETW_CONTROL_HOST,
      DestPort: String(ZERO_EGRESS_ETW_CONTROL_PORT),
      Protocol: '6'
    }
  }))
  const eventCount = events.length
  // Synthetic selected-record receipt, deliberately not a full-egress source.
  const observationReceipt = {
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
    foreignProcessEventCount: 2, unattributedEventCount: 0, unclassifiedTargetEventCount: 0
  }
  const artifact = writeEvidenceArtifact(
    dir,
    `zero-egress-${label}-wfp-events.json`,
    `${JSON.stringify({
      schemaVersion: 'devhub-temporal-lineage-filtered-wfp-connections-v2',
      ...observationReceipt,
      provider: ZERO_EGRESS_WFP_PROVIDER,
      eventIds: ZERO_EGRESS_WFP_EVENT_IDS,
      processIds,
      attributionMethod: 'event-data-process-id-and-time-window',
      attributionIntervals,
      authoritativeProcessAttribution: true,
      startedAt,
      endedAt,
      scannedEventCount: eventCount + 2,
      pidMatchedEventCount: eventCount,
      temporalExcludedEventCount: 0,
      eventCount,
      outboundEventCount: eventCount,
      inboundEventCount: 0,
      unclassifiedDirectionEventCount: 0,
      nonLoopbackOutboundEventCount: eventCount,
      loopbackOrUnspecifiedOutboundEventCount: 0,
      unclassifiedOutboundEventCount: 0,
      events
    }, null, 2)}\n`
  )
  return {
    schemaVersion: 'devhub-temporal-lineage-filtered-wfp-connections-v2',
    ...observationReceipt,
    provider: ZERO_EGRESS_WFP_PROVIDER,
    eventIds: ZERO_EGRESS_WFP_EVENT_IDS,
    attributionMethod: 'event-data-process-id-and-time-window',
    authoritativeProcessAttribution: true,
    processIds,
    attributionIntervals,
    startedAt,
    endedAt,
    scannedEventCount: eventCount + 2,
    pidMatchedEventCount: eventCount,
    temporalExcludedEventCount: 0,
    eventCount,
    outboundEventCount: eventCount,
    inboundEventCount: 0,
    unclassifiedDirectionEventCount: 0,
    nonLoopbackOutboundEventCount: eventCount,
    loopbackOrUnspecifiedOutboundEventCount: 0,
    unclassifiedOutboundEventCount: 0,
    collectorPassed: true,
    artifacts: {
      eventsPath: `./${artifact.relativePath}`,
      eventsSizeBytes: artifact.sizeBytes,
      eventsSha256: artifact.sha256
    }
  }
}

function zeroEgressCaptureFixture(dir) {
  const targetPid = 4100
  const targetProcessIds = [targetPid, targetPid + 1]
  const processes = [
    {
      processId: targetPid,
      parentProcessId: 1,
      name: 'cmd.exe',
      creationTimeUtc: '2026-06-08T00:00:00.000Z'
    },
    {
      processId: targetPid + 1,
      parentProcessId: targetPid,
      name: 'node.exe',
      creationTimeUtc: '2026-06-08T00:00:00.100Z'
    }
  ]
  const packetFields = [
    { path: '$.adapters[0].counters.Packets', value: 0 },
    { path: '$.adapters[0].counters.DroppedPackets', value: 0 }
  ]
  const processNetworkSamples = [0, 1].map(index => ({
    error: null,
    nonLoopbackEndpoints: [],
    nonLoopbackEndpointCount: 0,
    processIds: targetProcessIds,
    processes,
    rootPid: targetPid,
    tcpConnections: [],
    ts: `2026-06-08T00:00:0${index}.000Z`,
    udpEndpoints: []
  }))
  const negativeTrace = writeZeroEgressEtwTraceFixture(dir, 'negative-control', 0, [4200], 2)
  const positiveTrace = writeZeroEgressEtwTraceFixture(dir, 'positive-control', 1, [4201], 2)
  const negativeWfpTrace = writeZeroEgressWfpTraceFixture(dir, 'negative-control-inert', 0, [4200], 2)
  const negativeTrafficWfpTrace = writeZeroEgressWfpTraceFixture(dir, 'negative-control-traffic', 1, [4202], 2)
  const positiveWfpTrace = writeZeroEgressWfpTraceFixture(dir, 'positive-control-traffic', 1, [4201], 2)
  const targetTrace = {
    ...writeZeroEgressEtwTraceFixture(dir, 'target', 0, targetProcessIds, 60),
    measurementStartedAt: '2026-06-08T00:00:00.000Z',
    measurementEndedAt: '2026-06-08T00:01:00.000Z',
    measurementDurationSeconds: 60,
    diagnosticOnly: true,
    authoritativeProcessAttribution: false,
    attributionLimitation: 'self-test diagnostic TCP/IP ETW header PID is not authoritative ownership',
    passed: true
  }
  const targetWfpTrace = {
    ...writeZeroEgressWfpTraceFixture(dir, 'target', 0, targetProcessIds, 60),
    measurementStartedAt: '2026-06-08T00:00:00.000Z',
    measurementEndedAt: '2026-06-08T00:01:00.000Z',
    measurementDurationSeconds: 60,
    passed: true
  }
  const processStartEvent = {
    observedAt: '2026-06-08T00:00:01.000Z',
    eventTimeUtc: '2026-06-08T00:00:01.000Z',
    processId: 9000,
    parentProcessId: 1,
    processName: 'unrelated.exe',
    sessionId: 1
  }
  const processStartArtifact = writeEvidenceArtifact(
    dir,
    'process-start-self-test.jsonl',
    `${JSON.stringify(processStartEvent)}\n`
  )
  const controlAttempt = processId => ({
    schemaVersion: 'devhub-tcpip-etw-control-v1',
    attemptedAt: '2026-06-08T00:00:00.100Z',
    completedAt: '2026-06-08T00:00:00.500Z',
    host: ZERO_EGRESS_ETW_CONTROL_HOST,
    port: ZERO_EGRESS_ETW_CONTROL_PORT,
    attempted: true,
    connected: true,
    error: null,
    processId
  })
  const auditPolicySnapshot = (label, setting) => {
    const artifact = writeEvidenceArtifact(
      dir,
      `zero-egress-wfp-audit-policy-${label}.csv`,
      `Machine Name,Policy Target,Subcategory,Subcategory GUID,Inclusion Setting,Exclusion Setting,Setting Value\r\nSELFTEST,System,Filtering Platform Connection,${ZERO_EGRESS_WFP_AUDIT_SUBCATEGORY_GUID},,,,${setting}\r\n`
    )
    return {
      setting,
      artifactPath: `./${artifact.relativePath}`,
      artifactSizeBytes: artifact.sizeBytes,
      artifactSha256: artifact.sha256
    }
  }
  const fixture = {
    schemaVersion: ZERO_EGRESS_CAPTURE_SCHEMA_VERSION,
    generatedAt: '2026-06-08T00:00:00.000Z',
    hostPlatform: 'win32',
    proofKind: 'zero-egress-capture',
    allPassed: true,
    appScopedPassed: true,
    capturedAt: '2026-06-08T00:00:00.000Z',
    durationSeconds: 60,
    command: ZERO_EGRESS_TARGET_COMMAND,
    globalPacketCount: 0,
    globalPassed: true,
    maxPackets: 0,
    packetCount: 0,
    passed: true,
    blocked: false,
    preflight: {
      windows: true,
      pktmonAvailable: true,
      netshAvailable: true,
      logmanAvailable: true,
      tracerptAvailable: true,
      auditpolAvailable: true,
      administrator: {
        user: 'self-test\\operator',
        isAdministrator: true
      },
      ready: true
    },
    artifacts: {
      countersPath: 'out/zero-egress-capture/pktmon-counters-self-test.json',
      reportPath: 'artifacts/r9-owner-evidence-submissions/incoming/zero-egress-capture-report.json'
    },
    target: {
      pid: targetPid,
      exitCode: null,
      signal: null,
      spawnError: null,
      aliveAtEnd: true,
      stdoutTail: 'self-test target remained alive during capture',
      stderrTail: ''
    },
    processEtw: {
      schemaVersion: 'devhub-zero-egress-process-etw-v4',
      passed: true,
      provider: ZERO_EGRESS_ETW_PROVIDER,
      diagnosticOnly: true,
      authoritativeProcessAttribution: false,
      attributionLimitation: 'self-test Security/WFP EventData ProcessID supplies the gate verdict',
      positiveControl: {
        passed: true,
        authoritativeProcessAttribution: true,
        attributionMethod: 'event-data-process-id-and-time-window',
        expectedMinimumNonLoopbackOutboundEventCount: 1,
        filteredProcessId: 4201,
        trafficProcessId: 4201,
        trafficAttempt: controlAttempt(4201),
        tcpIpDiagnosticPassed: true,
        trace: positiveTrace,
        wfpTrace: positiveWfpTrace
      },
      negativeControl: {
        passed: true,
        authoritativeProcessAttribution: true,
        attributionMethod: 'event-data-process-id-and-time-window',
        expectedNonLoopbackOutboundEventCount: 0,
        filteredProcessId: 4200,
        trafficProcessId: 4202,
        trafficAttempt: controlAttempt(4202),
        inertExit: {
          exitCode: 0,
          signal: null
        },
        tcpIpDiagnosticPassed: true,
        trace: negativeTrace,
        wfpTrace: negativeWfpTrace,
        trafficWfpTrace: negativeTrafficWfpTrace
      },
      targetTrace,
      processTree: {
        schemaVersion: 'devhub-zero-egress-process-lineage-v2',
        passed: true,
        stable: true,
        rootProcessId: targetPid,
        baselineProcessIds: targetProcessIds,
        traceAttributionProcessIds: targetProcessIds,
        lineageProcessIds: targetProcessIds,
        baselineProcesses: processes,
        sampleCount: processNetworkSamples.length,
        sampledProcessIdsStable: true,
        sampleRowsValid: true,
        sampledProcessIdsCoveredByLineage: true,
        sampledProcessIds: targetProcessIds,
        baselineIdentitiesValid: true,
        missingBaselineProcessIds: [],
        rootIdentityStable: true,
        pidReuseDetected: false,
        nonLineagePidReuseDetected: false,
        nonLineagePidReuseCount: 0,
        nonLineagePidReuseEvents: [],
        crossLineagePidReuseSafelyBounded: true,
        targetPidReuseCount: 0,
        targetPidReuseEvents: [],
        temporalAttributionRequired: true,
        temporalAttributionIntervalsValid: true,
        temporalAttributionIntervalCount: targetTrace.postExportAttribution.intervals.length,
        temporalAttributionIntervals: targetTrace.postExportAttribution.intervals,
        sampledIdentityCoverageValid: true,
        dynamicDescendantCount: 0,
        dynamicDescendantProcessIds: [],
        processStartWatcher: {
          exitCode: 0,
          signal: null,
          totalObservedProcessStartCount: 1,
          traceWindowProcessStartCount: 1,
          targetLineageProcessStartCount: 0,
          traceStartedAt: targetTrace.startedAt,
          traceEndedAt: targetTrace.endedAt,
          rowsValid: true,
          eventsPath: `./${processStartArtifact.relativePath}`,
          eventsSizeBytes: processStartArtifact.sizeBytes,
          eventsSha256: processStartArtifact.sha256,
          stdoutTail: '',
          stderrTail: ''
        },
        startedDescendantCount: 0,
        startedDescendants: []
      }
    },
    processNetwork: {
      errors: [],
      nonLoopbackEndpointCount: 0,
      nonLoopbackEndpoints: [],
      processIds: targetProcessIds,
      sampleCount: processNetworkSamples.length
    },
    processNetworkSamples,
    processSampleIntervalMs: 2000,
    packetFields
  }
  fixture.processWfp = {
    schemaVersion: 'devhub-zero-egress-process-wfp-audit-v2',
    coverageScope: 'selected-security-connection-audit-records',
    providerDeliveryComplete: false,
    completeTrafficCoverage: false,
    limitedObservationPassed: true,
    // A claimed full pass is deliberately invalid without an independent source.
    passed: true,
    provider: ZERO_EGRESS_WFP_PROVIDER,
    eventIds: ZERO_EGRESS_WFP_EVENT_IDS,
    attributionMethod: 'event-data-process-id-and-time-window',
    authoritativeProcessAttribution: true,
    positiveControl: fixture.processEtw.positiveControl,
    negativeControl: fixture.processEtw.negativeControl,
    targetTrace: targetWfpTrace,
    processTree: fixture.processEtw.processTree
  }
  fixture.wfpAuditPolicy = {
    schemaVersion: 'devhub-wfp-audit-policy-lifecycle-v1',
    subcategoryGuid: ZERO_EGRESS_WFP_AUDIT_SUBCATEGORY_GUID,
    ownerProcessId: 4000,
    originalSetting: 0,
    enabledSetting: 3,
    originalSnapshot: auditPolicySnapshot('original', 0),
    enabledSnapshot: auditPolicySnapshot('enabled', 3),
    enableVerified: true,
    beforeRestoreSnapshot: auditPolicySnapshot('restored-before', 3),
    restoredSnapshot: auditPolicySnapshot('restored-verified', 0),
    restoreApplied: true,
    restoreVerified: true,
    concurrentPolicyChangeDetected: false,
    pendingMarkerRemoved: true,
    staleRecovery: null
  }
  return fixture
}

function claudeDirectCompletionFixture() {
  const descriptor = {
    command: 'C:/Program Files/nodejs/node.exe',
    prefixArgs: ['C:/Users/self-test/AppData/Roaming/npm/node_modules/@cometix/claude-code/cli.js'],
    useShell: false,
    source: '@cometix/claude-code (node cli.js)'
  }
  return {
    schemaVersion: CLAUDE_DIRECT_COMPLETION_SCHEMA_VERSION,
    generatedAt: '2026-06-08T00:00:00.000Z',
    hostPlatform: 'win32',
    proofKind: 'claude-completion-readiness',
    allPassed: true,
    completionReady: true,
    blocked: false,
    durationMs: 1_000,
    includePrintDiagnostics: false,
    printDiagnosticsTimeoutMs: 15_000,
    timeoutMs: 60_000,
    maxBudgetUsd: '0.10',
    resolveProbe: {
      ok: true,
      durationMs: 100,
      script: 'scripts/run-p4-ai-accuracy-acceptance.mjs',
      status: 0,
      signal: null,
      timedOut: false,
      stdout: '',
      stderr: '',
      descriptor,
      parseError: null
    },
    endpointProbe: {
      ok: true,
      durationMs: 100,
      status: 405,
      statusText: 'Method Not Allowed',
      server: 'self-test',
      reachable: true
    },
    cliProbe: {
      attempted: true,
      ok: true,
      durationMs: 100,
      status: 0,
      signal: null,
      timedOut: false,
      supportedOptions: {
        '--print': true,
        '--output-format': true,
        '--max-budget-usd': true,
        '--settings': true,
        '--permission-mode': true,
        '--allowedTools': true
      },
      stdout: 'self-test help output',
      stderr: ''
    },
    directSmoke: {
      attempted: true,
      ok: true,
      durationMs: 500,
      status: 0,
      signal: null,
      timedOut: false,
      tokenObserved: true,
      expectedToken: CLAUDE_DIRECT_COMPLETION_EXPECTED_TOKEN,
      commandSource: descriptor.source,
      commandBasename: 'node.exe',
      prefixArgBasenames: ['cli.js'],
      stdout: CLAUDE_DIRECT_COMPLETION_EXPECTED_TOKEN,
      stderr: ''
    },
    printDiagnostics: {
      attempted: false,
      reason: 'diagnostics not requested'
    },
    assertions: {
      resolveProbeRecorded: true,
      endpointProbeRecorded: true,
      claudeCliProbeRecorded: true,
      claudeCliPrintOptionsSupported: true,
      directSmokeRecorded: true,
      directSmokeHasBoundedOutcome: true,
      printDiagnosticsRecorded: true,
      noSecretLikeOutput: true
    },
    limitations: ['Self-test producer-shaped report only.']
  }
}

function p4AiAccuracyAcceptanceFixture() {
  const runFinishedAt = Date.parse('2026-06-08T00:00:00.000Z')
  const runStartedAt = runFinishedAt - 30 * 60_000
  const completionEvents = 6
  const sampleCount = 30 * 60_000 / P4_AI_ACCURACY_ACCEPTANCE_MAX_SAMPLE_GAP_MS
  const samples = Array.from({ length: sampleCount }, (_, index) => {
    const final = index === sampleCount - 1
    const elapsedMs = (index + 1) * P4_AI_ACCURACY_ACCEPTANCE_MAX_SAMPLE_GAP_MS
    return {
      elapsedMs,
      activeCount: final ? 1 : 2,
      aiTaskClaudeCount: 0,
      claudeCount: index === 0 ? 2 : 1,
      confidenceReports: [],
      ...(final ? { final: true } : {}),
      history: [],
      observedClaudeProcesses: index === 0
        ? [
            { alias: 'p4-active', commandIdentity: '@cometix/claude-code', label: 'p4-active-1', pid: 101, processName: 'node.exe' },
            { alias: 'p4-idle', commandIdentity: '@cometix/claude-code', label: 'p4-idle', pid: 202, processName: 'node.exe' }
          ]
        : [{ alias: 'p4-active', commandIdentity: '@cometix/claude-code', label: 'p4-active-1', pid: 101, processName: 'node.exe' }],
      oracleRecords: final ? completionEvents : 0,
      ts: runStartedAt + elapsedMs
    }
  })
  const summary = {
    activeCompletions: 6,
    falsePositives: 0,
    maxDelayMs: 100,
    missedEvents: 0,
    oracleIngestionErrors: 0,
    sampleCount: samples.length,
    strongReportCount: 1
  }
  const checks = [
    {
      details: { acceptanceEligible: true, completionEvents, durationMinutes: 30, expectedCompletions: 6 },
      message: P4_AI_ACCURACY_ACCEPTANCE_CHECK_MESSAGES[0],
      pass: true
    },
    {
      details: { maxClaudeCount: 2, maxObservedClaudeProcessCount: 2, processObservationErrors: [] },
      message: P4_AI_ACCURACY_ACCEPTANCE_CHECK_MESSAGES[1],
      pass: true
    },
    {
      details: { activeCompletions: summary.activeCompletions, expectedCompletions: 6 },
      message: P4_AI_ACCURACY_ACCEPTANCE_CHECK_MESSAGES[2],
      pass: true
    },
    {
      details: { falsePositives: summary.falsePositives, limit: 1 },
      message: P4_AI_ACCURACY_ACCEPTANCE_CHECK_MESSAGES[3],
      pass: true
    },
    {
      details: { errors: [], errorCount: 0 },
      message: P4_AI_ACCURACY_ACCEPTANCE_CHECK_MESSAGES[4],
      pass: true
    },
    {
      details: { completionEvents, missedEvents: summary.missedEvents },
      message: P4_AI_ACCURACY_ACCEPTANCE_CHECK_MESSAGES[5],
      pass: true
    },
    {
      details: { maxDelayMs: summary.maxDelayMs, limit: 5_000 },
      message: P4_AI_ACCURACY_ACCEPTANCE_CHECK_MESSAGES[6],
      pass: true
    },
    {
      details: { strongReportCount: summary.strongReportCount },
      message: P4_AI_ACCURACY_ACCEPTANCE_CHECK_MESSAGES[7],
      pass: true
    }
  ]
  return {
    schemaVersion: P4_AI_ACCURACY_ACCEPTANCE_SCHEMA_VERSION,
    generatedAt: '2026-06-08T00:00:00.000Z',
    hostPlatform: 'win32',
    proofKind: 'p4-ai-accuracy-acceptance',
    acceptanceEligible: true,
    activeAlias: 'p4-active',
    allowShort: false,
    checks,
    completionEventsPath: 'perf-reports/p4-acceptance-self-test/claude-completion-events.jsonl',
    durationMinutes: 30,
    expectedCompletions: 6,
    idleAlias: 'p4-idle',
    label: 'BENCH-P4.2-b',
    oracleIngestionErrors: [],
    processObservationErrors: [],
    processObservationsPath: 'perf-reports/p4-acceptance-self-test/p4-process-observations.json',
    runFinishedAt,
    runStartedAt,
    passed: true,
    sampleIntervalMs: 5_000,
    samples,
    summary
  }
}

function r9AiLiveCollectorFixture() {
  const matrixRows = AI_CLI_LIVE_MATRIX_REQUIRED_TOOLS.map((toolName, index) => ({
    toolName,
    startedAt: '2026-06-08T00:00:00.000Z',
    endedAt: '2026-06-08T00:02:00.000Z',
    durationSeconds: 120,
    falseCompleteObserved: false,
    passed: true,
    attachablePidResolved: true,
    baselineAttachedReadObserved: true,
    attachedReadObserved: true,
    interactiveMarkerObserved: true,
    sessionAliveForDuration: true,
    baselineCliProcessIds: [10_001 + index],
    finalCliProcessIds: [10_001 + index],
    sameCliProcessAliveForDuration: true,
    successfulReadCount: 121,
    readFailureCount: 0,
    parserErrorCount: 0,
    strictCompletionMatchCount: 0,
    suppressedCompletionMatchCount: 0,
    parserCompletedCount: 0,
    everActive: false,
    everActiveReason: null,
    authErrorObserved: false,
    errorKinds: [],
    finalExcerpt: `${toolName} self-test collector excerpt`,
    redactionCount: 0,
    error: null
  }))
  const contentProgress = {
    toolName: 'claude',
    startedAt: '2026-06-08T00:02:01.000Z',
    endedAt: '2026-06-08T00:02:11.000Z',
    contentSignalProgressWithinSeconds: 4,
    expectedOutputTokenWithinSeconds: 10,
    firstProgressWithinSeconds: 10,
    baselineContentProgressObserved: false,
    contentProgressObserved: true,
    expectedOutputTokenObserved: true,
    promptInputEchoExcluded: true,
    attachedReadObserved: true,
    readFailureCount: 0,
    parserErrorCount: 0,
    authErrorObserved: false,
    errorKinds: [],
    passed: true,
    finalExcerpt: 'DEVHUB_R9_PROGRESS_OK',
    redactionCount: 0,
    error: null
  }
  return {
    schemaVersion: R9_AI_LIVE_EVIDENCE_COLLECTOR_SCHEMA_VERSION,
    capturedAt: '2026-06-08T00:02:11.000Z',
    command: R9_AI_LIVE_EVIDENCE_COMMAND,
    allPassed: true,
    collectorError: null,
    environment: {
      hostId: 'self-test-host-hash',
      platform: 'win32',
      windowsVersion: 'self-test',
      visibleTerminalAuthorized: true,
      authBackedCli: true
    },
    matrix: {
      passed: true,
      tools: AI_CLI_LIVE_MATRIX_REQUIRED_TOOLS,
      durationSeconds: 120,
      falseCompleteObserved: false,
      matrixRows
    },
    contentProgress: {
      passed: contentProgress.passed,
      contentSignalProgressWithinSeconds: contentProgress.contentSignalProgressWithinSeconds,
      expectedOutputTokenWithinSeconds: contentProgress.expectedOutputTokenWithinSeconds,
      firstProgressWithinSeconds: contentProgress.firstProgressWithinSeconds,
      baselineContentProgressObserved: contentProgress.baselineContentProgressObserved,
      contentProgressObserved: contentProgress.contentProgressObserved,
      expectedOutputTokenObserved: contentProgress.expectedOutputTokenObserved,
      promptInputEchoExcluded: contentProgress.promptInputEchoExcluded,
      toolName: contentProgress.toolName,
      details: contentProgress
    },
    completionBoundary: {
      readyToClaimR9Complete: false,
      productGateClosed: false,
      independentClosureReviewRequired: true
    }
  }
}

function pdhNaturalHostProbeFixture() {
  const stableHostReference = 'a'.repeat(64)
  const attempts = Array.from({ length: 3 }, (_, index) => ({
    attempt: index + 1,
    capturedAt: `2026-06-08T00:00:0${index}.000Z`,
    available: false,
    reason: 'current-load-unavailable'
  }))
  return {
    schemaVersion: R9_PDH_NATURAL_HOST_SCHEMA_VERSION,
    proofKind: 'r9-pdh-natural-host-probe',
    capturedAt: '2026-06-08T00:00:03.000Z',
    gateId: 'PDH_NATURALLY_AFFECTED_HOST_PROOF',
    ownerActionId: 'R9-ACTION-PDH-NATURALLY-AFFECTED-HOST',
    command: R9_PDH_NATURAL_HOST_COMMAND,
    reportPath: 'artifacts/r9-pdh-natural-host-probe/self-test.json',
    host: {
      platform: 'win32',
      arch: 'x64',
      osRelease: '10.0.26100',
      osVersion: 'Windows 11',
      cpuCoreCount: 8,
      nodeVersion: process.version,
      stableHostReference
    },
    primaryCollector: {
      method: 'systeminformation.currentLoad',
      attemptCount: attempts.length,
      failureObserved: true,
      intermittentFailureObserved: false,
      attempts
    },
    fallback: {
      source: 'pdh',
      available: true,
      totalPercent: 12.5,
      coreCount: 8,
      degraded: false,
      pdhFallbackObserved: true
    },
    outcome: 'qualifies-for-owner-evidence',
    probeCompleted: true,
    qualifiesForOwnerEvidence: true,
    productGateClosed: false,
    readyToClaimR9Complete: false,
    limitations: [
      'The probe does not inject or disable systeminformation.currentLoad.',
      'A qualifying report still requires a strict owner-evidence wrapper and an independent closure-review decision.'
    ]
  }
}

function wtConptyMatrixFixture() {
  const rows = [
    {
      sourceReportPath: 'artifacts/r9-wt-console-bridge-host/self-test-a.json',
      sourceReportSha256: '1'.repeat(64),
      sourceReportSizeBytes: 1000,
      capturedAt: '2026-06-08T00:00:00.000Z',
      stableHostReference: 'a'.repeat(64),
      platform: 'win32',
      windowsBuild: '10.0.19045',
      windowsVersion: 'Windows 10',
      windowsTerminalVersion: '1.18.0.0',
      conptyApiAvailable: true,
      terminalPid: 100,
      attachablePid: 200,
      attachablePidResolved: true,
      terminalPidDistinctFromAttachablePid: true,
      readyToken: 'DEVHUB_WT_READY_A',
      injectedToken: 'DEVHUB_WT_INJECT_A',
      readyTokenObserved: true,
      injectedTokenObserved: true,
      charsWritten: 24,
      conptyReadWritePassed: true,
      cleanupPassed: true,
      passed: true
    },
    {
      sourceReportPath: 'artifacts/r9-wt-console-bridge-host/self-test-b.json',
      sourceReportSha256: '2'.repeat(64),
      sourceReportSizeBytes: 1001,
      capturedAt: '2026-06-08T00:00:01.000Z',
      stableHostReference: 'b'.repeat(64),
      platform: 'win32',
      windowsBuild: '10.0.26100',
      windowsVersion: 'Windows 11',
      windowsTerminalVersion: '1.22.0.0',
      conptyApiAvailable: true,
      terminalPid: 300,
      attachablePid: 400,
      attachablePidResolved: true,
      terminalPidDistinctFromAttachablePid: true,
      readyToken: 'DEVHUB_WT_READY_B',
      injectedToken: 'DEVHUB_WT_INJECT_B',
      readyTokenObserved: true,
      injectedTokenObserved: true,
      charsWritten: 24,
      conptyReadWritePassed: true,
      cleanupPassed: true,
      passed: true
    }
  ]
  return {
    schemaVersion: R9_WT_CONPTY_MATRIX_SCHEMA_VERSION,
    proofKind: 'r9-wt-conpty-cross-version-matrix',
    generatedAt: '2026-06-08T00:01:00.000Z',
    gateId: 'WINDOWS_TERMINAL_CONPTY_CROSS_VERSION',
    ownerActionId: 'R9-ACTION-WT-CONPTY-CROSS-VERSION-MATRIX',
    hostCommand: R9_WT_CONPTY_HOST_COMMAND,
    buildCommand: 'pnpm build:r9-wt-conpty-matrix -- --host <host-report-1.json> --host <host-report-2.json> --report <matrix-report.json>',
    sourceHostReports: rows.map(row => ({
      path: row.sourceReportPath,
      sha256: row.sourceReportSha256,
      sizeBytes: row.sourceReportSizeBytes,
      capturedAt: row.capturedAt,
      stableHostReference: row.stableHostReference
    })),
    matrix: {
      rows,
      hosts: rows.map(row => row.stableHostReference),
      windowsBuilds: rows.map(row => row.windowsBuild),
      windowsTerminalVersions: rows.map(row => row.windowsTerminalVersion),
      conptyApiAvailable: true,
      attachablePidResolved: true,
      terminalPidDistinctFromAttachablePid: true,
      conptyReadWritePassed: true,
      passed: true
    },
    productGateClosed: false,
    readyToClaimR9Complete: false,
    independentClosureReviewRequired: true,
    limitations: ['Strict owner-evidence intake and an independent closure-review decision are still required.']
  }
}

function writeBoundArtifactForKind(dir, kind) {
  const contract = REQUIRED_BOUND_ARTIFACT_BY_KIND[kind]
  if (!contract) return null
  if (kind === 'zero-egress-capture-report') {
    return writeEvidenceArtifact(
      dir,
      `${kind}.json`,
      `${JSON.stringify(zeroEgressCaptureFixture(dir), null, 2)}\n`
    )
  }
  if (kind === 'claude-direct-completion') {
    return writeEvidenceArtifact(
      dir,
      `${kind}-${contract.observationKey}.artifact`,
      `${JSON.stringify(claudeDirectCompletionFixture(), null, 2)}\n`
    )
  }
  if (kind === 'p4-ai-accuracy-acceptance') {
    return writeEvidenceArtifact(
      dir,
      `${kind}-${contract.observationKey}.artifact`,
      `${JSON.stringify(p4AiAccuracyAcceptanceFixture(), null, 2)}\n`
    )
  }
  if (contract.observationKey === 'recordingArtifact') return writeRecordingArtifact(dir)
  if (kind === 'ai-cli-120s-live-matrix' || kind === 'auth-backed-content-progress') {
    return writeEvidenceArtifact(
      dir,
      `${kind}-${contract.observationKey}.log`,
      `${JSON.stringify(r9AiLiveCollectorFixture(), null, 2)}\n`
    )
  }
  if (kind === 'pdh-naturally-affected-host') {
    return writeEvidenceArtifact(
      dir,
      `${kind}-${contract.observationKey}.json`,
      `${JSON.stringify(pdhNaturalHostProbeFixture(), null, 2)}\n`
    )
  }
  if (kind === 'wt-conpty-cross-version-matrix') {
    return writeEvidenceArtifact(
      dir,
      `${kind}-${contract.observationKey}.json`,
      `${JSON.stringify(wtConptyMatrixFixture(), null, 2)}\n`
    )
  }
  const fileName = `${kind}-${contract.observationKey}.txt`
  return writeEvidenceArtifact(dir, fileName, `self-test ${contract.artifactLabel} bytes\n`)
}

function refreshRawEvidenceMetadata(submission, dir) {
  const rawPath = resolve(dir, submission.rawEvidencePath)
  const stat = statSync(rawPath)
  submission.rawEvidenceSha256 = sha256File(rawPath)
  submission.rawEvidenceSizeBytes = stat.size
  submission.rawEvidenceMtime = stat.mtime.toISOString()
}

function rewriteRawEvidenceJson(submission, dir, mutate) {
  const rawPath = resolve(dir, submission.rawEvidencePath)
  const rawEvidence = readJson(rawPath)
  mutate(rawEvidence)
  writeFileSync(rawPath, `${JSON.stringify(rawEvidence, null, 2)}\n`, 'utf8')
  refreshRawEvidenceMetadata(submission, dir)
}

function rewriteBoundArtifactAsEmpty(submission, dir, observationKey) {
  rewriteRawEvidenceJson(submission, dir, rawEvidence => {
    const artifact = rawEvidence.observations?.[observationKey]
    assert(artifact && typeof artifact.path === 'string', `${observationKey} fixture must have a path`)
    const rawPath = resolve(dir, submission.rawEvidencePath)
    const artifactPath = resolve(dirname(rawPath), artifact.path)
    writeFileSync(artifactPath, '', 'utf8')
    const mtime = new Date('2026-06-08T00:00:00.000Z')
    utimesSync(artifactPath, mtime, mtime)
    const stat = statSync(artifactPath)
    artifact.sha256 = sha256File(artifactPath)
    artifact.sizeBytes = stat.size
    artifact.mtime = stat.mtime.toISOString()
  })
}

function rewriteBoundCollectorArtifact(submission, dir, observationKey, mutate) {
  rewriteRawEvidenceJson(submission, dir, rawEvidence => {
    const artifact = rawEvidence.observations?.[observationKey]
    assert(artifact && typeof artifact.path === 'string', `${observationKey} fixture must have a path`)
    const rawPath = resolve(dir, submission.rawEvidencePath)
    const artifactPath = resolve(dirname(rawPath), artifact.path)
    const report = JSON.parse(readFileSync(artifactPath, 'utf8'))
    mutate(report)
    writeFileSync(artifactPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
    const mtime = new Date('2026-06-08T00:00:00.000Z')
    utimesSync(artifactPath, mtime, mtime)
    const stat = statSync(artifactPath)
    artifact.sha256 = sha256File(artifactPath)
    artifact.sizeBytes = stat.size
    artifact.mtime = stat.mtime.toISOString()
  })
}

function rewriteBoundArtifactAsLink(submission, dir, observationKey, linkKind) {
  const rawPath = resolve(dir, submission.rawEvidencePath)
  const rawEvidence = readJson(rawPath)
  const artifact = rawEvidence.observations?.[observationKey]
  assert(artifact && typeof artifact.path === 'string', `${observationKey} fixture must have a path`)
  const artifactPath = resolve(dirname(rawPath), artifact.path)
  const targetPath = join(dir, `${observationKey}-${linkKind}-target.txt`)
  const targetMtime = new Date('2026-06-08T00:00:00.000Z')
  writeFileSync(targetPath, `self-test ${observationKey} ${linkKind} target bytes\n`, 'utf8')
  utimesSync(targetPath, targetMtime, targetMtime)
  rmSync(artifactPath, { force: true })
  if (linkKind === 'symbolic-link') {
    symlinkSync(targetPath, artifactPath, 'file')
  } else if (linkKind === 'hard-link') {
    linkSync(targetPath, artifactPath)
  } else {
    throw new Error(`Unknown bound artifact link kind: ${linkKind}`)
  }
  const targetStat = statSync(targetPath)
  rewriteRawEvidenceJson(submission, dir, updatedRawEvidence => {
    updatedRawEvidence.observations[observationKey].sha256 = sha256File(targetPath)
    updatedRawEvidence.observations[observationKey].sizeBytes = targetStat.size
    updatedRawEvidence.observations[observationKey].mtime = targetStat.mtime.toISOString()
  })
}

function validSubmission(dir, overrides = {}) {
  const ownerActionId = 'R9-ACTION-TASKMGR-SIDE-BY-SIDE-RECORDING'
  const rawEvidenceKind = 'taskmgr-side-by-side-recording'
  const action = REQUIRED_ACTIONS[ownerActionId]
  const currentRevision = readCurrentGitRevision()
  const command = 'Manual recording plus documented observed counts/fields/tolerances.'
  const recordingArtifact = writeRecordingArtifact(dir)
  const raw = writeRawEvidence(dir, plannedRawEvidenceFileName(ownerActionId, rawEvidenceKind), {
    schemaVersion: RAW_EVIDENCE_SCHEMA_VERSION,
    ownerActionId,
    gateId: action.gateId,
    rawEvidenceKind,
    capturedAt: '2026-06-08T00:00:00.000Z',
    command,
    summary: 'Schema self-test raw evidence fixture for strict validation only.',
    observations: {
      recordingReference: 'self-test-recording-reference',
      recordingArtifact: {
        path: recordingArtifact.relativePath,
        sha256: recordingArtifact.sha256,
        sizeBytes: recordingArtifact.sizeBytes,
        mtime: recordingArtifact.mtime
      },
      columnsCompared: ['pid', 'name', 'cpu', 'memory', 'threads', 'handles'],
      processCountCompared: 1000,
      systemTotalsCompared: ['cpu', 'memory', 'disk', 'network', 'gpu'],
      deepFieldsCompared: ['threadCount', 'handleCount', 'priority', 'userName', 'startTimeReal'],
      cpuActivityObserved: true,
      comparisonPassed: true,
      toleranceNotes: 'Process counts and system totals stayed within the documented review tolerances.',
      notes: 'No product gate is closed by this fixture.'
    }
  }, { mtimeIso: '2026-06-08T00:00:00.000Z' })
  return {
    schemaVersion: SCHEMA_VERSION,
    ownerActionId,
    gateId: action.gateId,
    submittedAt: '2026-06-08T00:00:00.000Z',
    submittedBy: 'self-test-operator',
    rawEvidencePath: `./${plannedRawEvidenceFileName(ownerActionId, rawEvidenceKind)}`,
    rawEvidenceSha256: raw.sha256,
    rawEvidenceSizeBytes: raw.sizeBytes,
    rawEvidenceMtime: raw.mtime,
    rawEvidenceKind,
    command,
    environment: {
      hostId: 'self-test-host',
      platform: 'win32',
      windowsVersion: 'self-test',
      devhubCommit: currentRevision.commit,
      devhubBranch: currentRevision.branch,
      devhubSourceManifestSha256: currentRevision.sourceManifestSha256,
      administrator: false,
      visibleTerminalAuthorized: false,
      pnpmDevAuthorized: false,
      authBackedCli: false,
      manualRecording: true,
      multiHostMatrix: false,
      notes: 'schema self-test only'
    },
    claim: {
      status: 'submitted',
      summary: 'Submitted for strict schema validation only.',
      readyToClaimR9Complete: false,
      productGateClosed: false
    },
    ...overrides
  }
}

function observationFixtureForKind(kind) {
  switch (kind) {
    case 'zero-egress-capture-report':
      return {
        captureDurationSeconds: 60,
        appScoped: true,
        packetSummary: { nonLoopbackEndpointCount: 0 },
        captureArtifact: {
          path: './zero-egress-capture-report.json',
          sha256: '0'.repeat(64),
          sizeBytes: 1,
          mtime: '2026-06-08T00:00:00.000Z'
        }
      }
    case 'claude-direct-completion':
      return {
        completionObserved: true,
        cliDescriptor: 'node.exe with @cometix/claude-code/cli.js, useShell=false',
        outputReference: `directSmoke.status=0; directSmoke.tokenObserved=true; directSmoke.expectedToken=${CLAUDE_DIRECT_COMPLETION_EXPECTED_TOKEN}`,
        outputArtifact: {
          path: './claude-direct-completion-outputArtifact.artifact',
          sha256: '0'.repeat(64),
          sizeBytes: 1,
          mtime: '2026-06-08T00:00:00.000Z'
        }
      }
    case 'p4-ai-accuracy-acceptance':
      return {
        oracleDurationMinutes: 30,
        completionEventCount: 6,
        acceptancePassed: true,
        oracleArtifact: {
          path: './p4-ai-accuracy-acceptance-oracleArtifact.artifact',
          sha256: '0'.repeat(64),
          sizeBytes: 1,
          mtime: '2026-06-08T00:00:00.000Z'
        }
      }
    case 'ai-cli-120s-live-matrix':
      return {
        tools: AI_CLI_LIVE_MATRIX_REQUIRED_TOOLS,
        durationSeconds: 120,
        falseCompleteObserved: false,
        matrixRows: AI_CLI_LIVE_MATRIX_REQUIRED_TOOLS.map(toolName => ({
          toolName,
          durationSeconds: 120,
          falseCompleteObserved: false
        })),
        matrixArtifact: {
          path: './ai-cli-120s-live-matrix-matrixArtifact.log',
          sha256: '0'.repeat(64),
          sizeBytes: 1,
          mtime: '2026-06-08T00:00:00.000Z'
        }
      }
    case 'auth-backed-content-progress':
      return {
        firstProgressWithinSeconds: 10,
        contentProgressObserved: true,
        toolName: 'claude',
        progressArtifact: {
          path: './auth-backed-content-progress-progressArtifact.log',
          sha256: '0'.repeat(64),
          sizeBytes: 1,
          mtime: '2026-06-08T00:00:00.000Z'
        }
      }
    case 'taskmgr-side-by-side-recording':
      return {
        recordingReference: 'self-test-recording-reference',
        recordingArtifact: {
          path: './taskmgr-side-by-side-recording.png',
          sha256: '0'.repeat(64),
          sizeBytes: 1,
          mtime: '2026-06-08T00:00:00.000Z'
        },
        columnsCompared: ['pid', 'name', 'cpu', 'memory', 'threads', 'handles'],
        processCountCompared: 1000,
        systemTotalsCompared: ['cpu', 'memory', 'disk', 'network', 'gpu'],
        deepFieldsCompared: ['threadCount', 'handleCount', 'priority', 'userName', 'startTimeReal'],
        cpuActivityObserved: true,
        comparisonPassed: true,
        toleranceNotes: 'Process counts and system totals stayed within the documented review tolerances.'
      }
    case 'wt-conpty-cross-version-matrix':
      return {
        hosts: ['a'.repeat(64), 'b'.repeat(64)],
        windowsBuilds: ['10.0.19045', '10.0.26100'],
        windowsTerminalVersions: ['1.18.0.0', '1.22.0.0'],
        conptyApiAvailable: true,
        attachablePidResolved: true,
        terminalPidDistinctFromAttachablePid: true,
        conptyReadWritePassed: true,
        conptyMatrixArtifact: {
          path: './wt-conpty-cross-version-matrix-conptyMatrixArtifact.json',
          sha256: '0'.repeat(64),
          sizeBytes: 1,
          mtime: '2026-06-08T00:00:00.000Z'
        }
      }
    case 'pdh-naturally-affected-host':
      return {
        primaryCollectorFailureObserved: true,
        pdhFallbackObserved: true,
        hostEvidenceReference: 'a'.repeat(64),
        hostArtifact: {
          path: './pdh-naturally-affected-host-hostArtifact.json',
          sha256: '0'.repeat(64),
          sizeBytes: 1,
          mtime: '2026-06-08T00:00:00.000Z'
        }
      }
    default:
      return {}
  }
}

function validSubmissionForAction(dir, ownerActionId, rawEvidenceKind = null) {
  const action = REQUIRED_ACTIONS[ownerActionId]
  const currentRevision = readCurrentGitRevision()
  const kind = rawEvidenceKind ?? action.requiredRawEvidenceKinds[0]
  const command = kind === 'zero-egress-capture-report'
    ? ZERO_EGRESS_CAPTURE_COMMAND
    : kind === 'claude-direct-completion'
      ? CLAUDE_DIRECT_COMPLETION_SELF_TEST_COMMAND
      : kind === 'p4-ai-accuracy-acceptance'
        ? P4_AI_ACCURACY_ACCEPTANCE_COMMAND
        : kind === 'ai-cli-120s-live-matrix' || kind === 'auth-backed-content-progress'
          ? R9_AI_LIVE_EVIDENCE_COMMAND
          : `Self-test evidence command for ${kind}.`
  const observations = observationFixtureForKind(kind)
  const boundArtifact = writeBoundArtifactForKind(dir, kind)
  const boundArtifactContract = REQUIRED_BOUND_ARTIFACT_BY_KIND[kind]
  if (boundArtifact && boundArtifactContract) {
    observations[boundArtifactContract.observationKey] = evidenceArtifactDescriptor(boundArtifact)
  }
  const raw = writeRawEvidence(dir, plannedRawEvidenceFileName(ownerActionId, kind), {
    schemaVersion: RAW_EVIDENCE_SCHEMA_VERSION,
    ownerActionId,
    gateId: action.gateId,
    rawEvidenceKind: kind,
    capturedAt: '2026-06-08T00:00:00.000Z',
    command,
    summary: `Schema self-test raw evidence fixture for ${kind}.`,
    observations
  }, { mtimeIso: '2026-06-08T00:00:00.000Z' })
  return {
    schemaVersion: SCHEMA_VERSION,
    ownerActionId,
    gateId: action.gateId,
    submittedAt: '2026-06-08T00:00:00.000Z',
    submittedBy: 'self-test-operator',
    rawEvidencePath: `./${plannedRawEvidenceFileName(ownerActionId, kind)}`,
    rawEvidenceSha256: raw.sha256,
    rawEvidenceSizeBytes: raw.sizeBytes,
    rawEvidenceMtime: raw.mtime,
    rawEvidenceKind: kind,
    command,
    environment: {
      hostId: 'self-test-host',
      platform: 'win32',
      windowsVersion: 'self-test',
      devhubCommit: currentRevision.commit,
      devhubBranch: currentRevision.branch,
      devhubSourceManifestSha256: currentRevision.sourceManifestSha256,
      administrator: action.requiresAdministrator,
      visibleTerminalAuthorized: action.requiresVisibleTerminal,
      pnpmDevAuthorized: action.requiresPnpmDev,
      authBackedCli: action.requiresAuthBackedCli,
      manualRecording: action.requiresManualRecording,
      multiHostMatrix: action.requiresMultiHostMatrix,
      notes: 'schema self-test only'
    },
    claim: {
      status: 'submitted',
      summary: 'Submitted for strict schema validation only.',
      readyToClaimR9Complete: false,
      productGateClosed: false
    }
  }
}

function validClosureReviewDecision(ownerActionId = 'R9-ACTION-TASKMGR-SIDE-BY-SIDE-RECORDING', overrides = {}) {
  const action = REQUIRED_ACTIONS[ownerActionId]
  const currentRevision = readCurrentGitRevision()
  return {
    schemaVersion: CLOSURE_REVIEW_DECISION_SCHEMA_VERSION,
    ownerActionId,
    gateId: action.gateId,
    plannedDecisionFileName: plannedClosureReviewDecisionFileName(ownerActionId),
    requiredRawEvidenceKinds: [...action.requiredRawEvidenceKinds],
    acceptedSubmissionFileSha256s: [],
    acceptedRawEvidenceFileSha256s: [],
    sourceOwnerEvidenceReport: CURRENT_OWNER_EVIDENCE_SUBMISSIONS_RELATIVE_PATH,
    sourceReadinessLedger: CURRENT_FINAL_READINESS_RELATIVE_PATH,
    currentRevision: {
      branch: currentRevision.branch,
      commit: currentRevision.commit
    },
    reviewer: 'self-test-reviewer',
    reviewedAt: '2026-06-08T00:00:00.000Z',
    decision: 'needs-more-evidence',
    summary: 'Closure review decision fixture for intake isolation only.',
    ...overrides
  }
}

function writeActionEvidenceAndClosureDecision(dir, ownerActionId, {
  rawEvidenceKinds = REQUIRED_ACTIONS[ownerActionId].requiredRawEvidenceKinds,
  decisionOverrides = {}
} = {}) {
  const submissions = rawEvidenceKinds.map(rawEvidenceKind => {
    const submission = validSubmissionForAction(dir, ownerActionId, rawEvidenceKind)
    const fileName = plannedSubmissionWrapperFileNameForSubmission(submission)
    writeSubmission(dir, fileName, submission)
    return {
      submission,
      wrapperSha256: sha256File(join(dir, fileName))
    }
  })
  const decision = validClosureReviewDecision(ownerActionId, {
    acceptedSubmissionFileSha256s: submissions.map(item => item.wrapperSha256),
    acceptedRawEvidenceFileSha256s: submissions.map(item => item.submission.rawEvidenceSha256),
    decision: 'approved-for-product-gate-closure',
    summary: 'Independent reviewer approves the hash-bound action evidence for product gate closure.',
    ...decisionOverrides
  })
  writeSubmission(dir, decision.plannedDecisionFileName, decision)
  return { submissions, decision }
}

function writeSubmission(dir, fileName, json) {
  writeFileSync(join(dir, fileName), `${JSON.stringify(json, null, 2)}\n`, 'utf8')
}

function writePlannedSubmission(dir, json) {
  const fileName = plannedSubmissionWrapperFileNameForSubmission(json)
  writeSubmission(dir, fileName ?? 'submission.json', json)
}

function safeTemplateStem(ownerActionId, rawEvidenceKind) {
  return `${ownerActionId}-${rawEvidenceKind}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

function commandPlaceholderForKind(kind) {
  switch (kind) {
    case 'zero-egress-capture-report':
      return ZERO_EGRESS_CAPTURE_COMMAND
    case 'claude-direct-completion':
      return 'pnpm verify:claude-completion-readiness -- --timeout-ms 60000 --max-budget-usd <positive budget with at most 2 decimals> --report artifacts/claude-completion-readiness/<report-name>.json'
    case 'p4-ai-accuracy-acceptance':
      return P4_AI_ACCURACY_ACCEPTANCE_COMMAND
    case 'ai-cli-120s-live-matrix':
    case 'auth-backed-content-progress':
      return R9_AI_LIVE_EVIDENCE_COMMAND
    case 'taskmgr-side-by-side-recording':
      return 'Describe the exact Task Manager side-by-side recording or capture procedure used.'
    case 'wt-conpty-cross-version-matrix':
      return 'DEVHUB_ALLOW_VISIBLE_TERMINAL_BENCH=1 DEVHUB_WT_CONSOLE_BRIDGE_BENCH=1 pnpm exec vitest run src/main/services/launcher/ExternalTerminalLauncher.console-bridge-bench.test.ts --pool=forks --maxWorkers=1'
    case 'pdh-naturally-affected-host':
      return 'DEVHUB_PDH_NATURAL_HOST_PROBE=1 pnpm exec vitest run src/main/services/monitor/SystemMetricsCollector.pdh-fallback-bench.test.ts --pool=forks --maxWorkers=1'
    default:
      return 'Record the exact command or manual capture procedure used.'
  }
}

function placeholderForObservationKey(key) {
  if (['tools', 'columnsCompared', 'systemTotalsCompared', 'deepFieldsCompared', 'hosts', 'windowsBuilds', 'windowsTerminalVersions'].includes(key)) {
    return [`<real ${key} value>`]
  }
  if (key === 'matrixRows') {
    return AI_CLI_LIVE_MATRIX_REQUIRED_TOOLS.map(toolName => ({
      toolName,
      durationSeconds: '<real observed number>',
      falseCompleteObserved: '<real observed boolean>'
    }))
  }
  const artifactLabelsByKey = {
    captureArtifact: 'zero-egress capture artifact',
    outputArtifact: 'Claude output artifact',
    oracleArtifact: 'p4 oracle artifact',
    matrixArtifact: 'AI CLI live matrix artifact',
    progressArtifact: 'auth-backed progress artifact',
    recordingArtifact: 'PNG/JPEG screenshot or MP4/WebM recording artifact',
    conptyMatrixArtifact: 'ConPTY matrix artifact',
    hostArtifact: 'PDH host artifact'
  }
  if (artifactLabelsByKey[key]) {
    const artifactLabel = artifactLabelsByKey[key]
    return {
      path: `<portable relative path to ${artifactLabel} using forward slashes only>`,
      sha256: `<lowercase sha256 of ${artifactLabel}>`,
      sizeBytes: `<${artifactLabel} byte size>`,
      mtime: `<${artifactLabel} file mtime ISO>`
    }
  }
  if ([
    'appScoped',
    'completionObserved',
    'acceptancePassed',
    'falseCompleteObserved',
    'contentProgressObserved',
    'cpuActivityObserved',
    'comparisonPassed',
    'conptyReadWritePassed',
    'primaryCollectorFailureObserved',
    'pdhFallbackObserved'
  ].includes(key)) {
    return '<real observed boolean>'
  }
  if ([
    'captureDurationSeconds',
    'oracleDurationMinutes',
    'completionEventCount',
    'durationSeconds',
    'firstProgressWithinSeconds',
    'processCountCompared'
  ].includes(key)) {
    return '<real observed number>'
  }
  if (key === 'packetSummary') {
    return { nonLoopbackEndpointCount: '<real observed number>' }
  }
  return `<real ${key} value>`
}

function observationTemplateForKind(kind) {
  return Object.fromEntries(
    (REQUIRED_RAW_OBSERVATION_KEYS_BY_KIND[kind] ?? []).map(key => [key, placeholderForObservationKey(key)])
  )
}

function reviewGuidanceForKind(ownerActionId, kind) {
  const action = REQUIRED_ACTIONS[ownerActionId]
  return {
    templateOnly: true,
    doNotSubmitAsEvidence: true,
    ownerActionId,
    gateId: action.gateId,
    rawEvidenceKind: kind,
    requiredObservationKeys: REQUIRED_RAW_OBSERVATION_KEYS_BY_KIND[kind] ?? [],
    requiredSemanticRules: REQUIRED_RAW_SEMANTIC_RULES_BY_KIND[kind] ?? [],
    strictSubmissionWrapperAllowedKeys: Array.from(ALLOWED_SUBMISSION_KEYS),
    strictRawEvidenceAllowedKeys: Array.from(ALLOWED_RAW_EVIDENCE_KEYS),
    requiredWrapperBindings: REQUIRED_TEMPLATE_WRAPPER_BINDINGS,
    requiredTimestampOrder: REQUIRED_TEMPLATE_TIMESTAMP_ORDER,
    forbiddenWrapperFields: ['gateSpecific'],
    completionBoundary: 'Template guidance is not evidence. Real submission wrappers and raw evidence files must not add template-only guidance fields, and claim.readyToClaimR9Complete plus claim.productGateClosed must stay false.'
  }
}

function buildOwnerEvidenceTemplate(ownerActionId, rawEvidenceKind = null) {
  const action = REQUIRED_ACTIONS[ownerActionId]
  if (!action) {
    throw new Error(`Unknown owner action: ${ownerActionId}. Expected one of ${REQUIRED_OWNER_ACTION_IDS.join(', ')}`)
  }
  const kind = rawEvidenceKind ?? action.requiredRawEvidenceKinds[0]
  if (!action.requiredRawEvidenceKinds.includes(kind)) {
    throw new Error(`rawEvidenceKind ${kind} is not valid for ${ownerActionId}; expected one of ${action.requiredRawEvidenceKinds.join(', ')}`)
  }
  const rawEvidencePath = plannedRawEvidenceRelativePath(ownerActionId, kind)
  const command = commandPlaceholderForKind(kind)
  return {
    schemaVersion: SUBMISSION_TEMPLATE_SCHEMA_VERSION,
    templateOnly: true,
    doNotSubmitAsEvidence: true,
    generatedFor: 'r9-owner-evidence-submissions',
    description: `Template for ${ownerActionId} / ${kind}. Fill in real observed values before submitting. This template is skipped by the verifier and is never evidence.`,
    submission: {
      schemaVersion: SCHEMA_VERSION,
      ownerActionId,
      gateId: action.gateId,
      submittedAt: '<ISO timestamp>',
      submittedBy: '<operator or reviewer>',
      rawEvidencePath,
      rawEvidenceSha256: '<lowercase sha256 of raw evidence file>',
      rawEvidenceSizeBytes: '<byte size of raw evidence file>',
      rawEvidenceMtime: '<raw evidence file mtime ISO timestamp>',
      rawEvidenceKind: kind,
      command,
      environment: {
        hostId: '<host identifier>',
        platform: 'win32',
        windowsVersion: '<Windows version/build>',
        devhubCommit: '<git rev-parse HEAD full 40-character commit hash>',
        devhubBranch: '<git branch --show-current>',
        devhubSourceManifestSha256: '<current controlled source manifest sha256>',
        administrator: action.requiresAdministrator,
        visibleTerminalAuthorized: action.requiresVisibleTerminal,
        pnpmDevAuthorized: action.requiresPnpmDev,
        authBackedCli: action.requiresAuthBackedCli,
        manualRecording: action.requiresManualRecording,
        multiHostMatrix: action.requiresMultiHostMatrix,
        notes: '<short non-secret context>'
      },
      claim: {
        status: 'submitted',
        summary: '<what this evidence proves, without claiming product gate closure>',
        readyToClaimR9Complete: false,
        productGateClosed: false
      }
    },
    rawEvidence: {
      schemaVersion: RAW_EVIDENCE_SCHEMA_VERSION,
      ownerActionId,
      gateId: action.gateId,
      rawEvidenceKind: kind,
      capturedAt: '<ISO timestamp>',
      command,
      summary: '<non-empty raw evidence summary>',
      observations: observationTemplateForKind(kind)
    },
    reviewGuidance: reviewGuidanceForKind(ownerActionId, kind)
  }
}

function ownerActionTemplateRequests({ ownerActionId = null, rawEvidenceKind = null } = {}) {
  const ownerActionIds = ownerActionId === null || ownerActionId === 'all'
    ? REQUIRED_OWNER_ACTION_IDS
    : [ownerActionId]
  if (rawEvidenceKind !== null && ownerActionIds.length !== 1) {
    throw new Error('--raw-evidence-kind can only be used with one --owner-action value')
  }
  return ownerActionIds.flatMap(id => {
    const action = REQUIRED_ACTIONS[id]
    if (!action) {
      throw new Error(`Unknown owner action: ${id}. Expected one of ${REQUIRED_OWNER_ACTION_IDS.join(', ')}, or all`)
    }
    const kinds = rawEvidenceKind === null ? action.requiredRawEvidenceKinds : [rawEvidenceKind]
    return kinds.map(kind => ({
      ownerActionId: id,
      rawEvidenceKind: kind,
      template: buildOwnerEvidenceTemplate(id, kind)
    }))
  })
}

function writeOwnerEvidenceTemplates(outputDir, options = {}) {
  mkdirSync(outputDir, { recursive: true })
  const requests = ownerActionTemplateRequests(options)
  return requests.map(request => {
    const fileName = `${safeTemplateStem(request.ownerActionId, request.rawEvidenceKind)}.template.json`
    const filePath = join(outputDir, fileName)
    writeFileSync(filePath, `${JSON.stringify(request.template, null, 2)}\n`, 'utf8')
    return {
      ownerActionId: request.ownerActionId,
      rawEvidenceKind: request.rawEvidenceKind,
      path: relativeToRoot(filePath)
    }
  })
}

function buildOwnerEvidenceTemplatePrintPayload(options = {}) {
  if (options.ownerActionId === null || options.ownerActionId === undefined || options.ownerActionId === 'all') {
    throw new Error('--print-template requires one explicit --owner-action value')
  }
  const requests = ownerActionTemplateRequests(options)
  if (requests.length === 1) return requests[0].template

  return {
    schemaVersion: SUBMISSION_TEMPLATE_SCHEMA_VERSION,
    templateOnly: true,
    doNotSubmitAsEvidence: true,
    generatedFor: 'r9-owner-evidence-submissions',
    description: `Print-only template bundle for ${options.ownerActionId}. It contains every required raw evidence kind for this owner action. Split these entries into real submission/raw evidence files with real metadata before submitting.`,
    submission: requests.map(request => request.template.submission),
    rawEvidence: requests.map(request => request.template.rawEvidence),
    reviewGuidance: requests.map(request => request.template.reviewGuidance)
  }
}

function runTemplateGenerationMode(args) {
  if (args.printTemplate && args.writeTemplateDir) {
    throw new Error('Use either --print-template or --write-template-dir, not both')
  }

  if (args.printTemplate) {
    const payload = buildOwnerEvidenceTemplatePrintPayload({
      ownerActionId: args.ownerActionId,
      rawEvidenceKind: args.rawEvidenceKind
    })
    console.log(JSON.stringify(payload, null, 2))
    return true
  }

  if (args.writeTemplateDir) {
    const files = writeOwnerEvidenceTemplates(args.writeTemplateDir, {
      ownerActionId: args.ownerActionId,
      rawEvidenceKind: args.rawEvidenceKind
    })
    console.log(`[DevHub][R9OwnerEvidenceSubmissions] Template package written: ${relativeToRoot(args.writeTemplateDir)}`)
    console.log(JSON.stringify({
      generatedFor: 'r9-owner-evidence-submissions',
      templateOnly: true,
      doNotSubmitAsEvidence: true,
      generatedTemplateCount: files.length,
      outputDir: relativeToRoot(args.writeTemplateDir),
      productGateClosed: false,
      readyToClaimR9Complete: false,
      files
    }, null, 2))
    return true
  }

  return false
}

function validTemplate() {
  const template = buildOwnerEvidenceTemplate('R9-ACTION-TASKMGR-SIDE-BY-SIDE-RECORDING')
  template.description = 'Example owner evidence submission wrapper and raw evidence body. Fill in real values before submitting; this template is never evidence.'
  template.submission.submittedAt = '2026-06-08T00:00:00.000Z'
  template.submission.submittedBy = 'operator-name'
  template.submission.rawEvidencePath = plannedRawEvidenceRelativePath(
    'R9-ACTION-TASKMGR-SIDE-BY-SIDE-RECORDING',
    'taskmgr-side-by-side-recording'
  )
  template.submission.rawEvidenceSha256 = 'replace-with-lowercase-sha256'
  template.submission.rawEvidenceSizeBytes = 'replace-with-byte-size'
  template.submission.rawEvidenceMtime = 'replace-with-raw-file-mtime-iso'
  template.submission.command = 'Describe the exact recording or capture procedure used.'
  template.submission.environment.hostId = 'host-identifier'
  template.submission.environment.windowsVersion = 'Windows version and build'
  template.submission.environment.devhubCommit = 'git rev-parse HEAD full 40-character commit hash'
  template.submission.environment.devhubBranch = 'git branch --show-current'
  template.submission.environment.devhubSourceManifestSha256 = 'current controlled source manifest sha256'
  template.submission.environment.notes = 'Non-secret operator context.'
  template.submission.claim.summary = 'Describe what the evidence shows without claiming product gate closure.'
  template.rawEvidence.capturedAt = '2026-06-08T00:00:00.000Z'
  template.rawEvidence.command = template.submission.command
  template.rawEvidence.summary = 'Structured raw evidence summary. Do not claim product gate closure here.'
  template.rawEvidence.observations = {
    recordingReference: 'path-or-id-of-recording',
    recordingArtifact: {
      path: './taskmgr-side-by-side-recording.mp4',
      sha256: 'lowercase-sha256-of-recording-artifact',
      sizeBytes: 'recording artifact byte size',
      mtime: 'recording artifact file mtime ISO'
    },
    columnsCompared: ['name', 'pid', 'cpu', 'memory', 'threads', 'handles'],
    processCountCompared: 1000,
    systemTotalsCompared: ['cpu', 'memory', 'disk', 'network', 'gpu'],
    deepFieldsCompared: ['threadCount', 'handleCount', 'priority', 'userName', 'startTimeReal'],
    cpuActivityObserved: true,
    comparisonPassed: true,
    toleranceNotes: 'Document the observed process-count and metric deltas plus the accepted review tolerances.'
  }
  return template
}

function selfTestCase(name, mutate, expectedErrorPattern) {
  withTempSubmissionDir(dir => {
    const submission = validSubmission(dir)
    mutate(submission, dir)
    writePlannedSubmission(dir, submission)
    const report = buildOwnerEvidenceSubmissionsReport({
      submissionDir: dir,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    assert.equal(report.allPassed, false, `${name} should fail`)
    const errors = report.submissions.flatMap(item => item.errors).concat(report.parseErrors.map(item => item.error))
    const expectedPatterns = Array.isArray(expectedErrorPattern) ? expectedErrorPattern : [expectedErrorPattern]
    for (const pattern of expectedPatterns) {
      assert(errors.some(error => pattern.test(error)), `${name} should include ${pattern}`)
    }
  })
  return {
    name,
    expectedErrorPattern: Array.isArray(expectedErrorPattern)
      ? expectedErrorPattern.map(String).join(' and ')
      : String(expectedErrorPattern)
  }
}

function selfTestCaseForAction(name, ownerActionId, rawEvidenceKind, mutate, expectedErrorPattern) {
  withTempSubmissionDir(dir => {
    const submission = validSubmissionForAction(dir, ownerActionId, rawEvidenceKind)
    mutate(submission, dir)
    writePlannedSubmission(dir, submission)
    const report = buildOwnerEvidenceSubmissionsReport({
      submissionDir: dir,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    assert.equal(report.allPassed, false, `${name} should fail`)
    const errors = report.submissions.flatMap(item => item.errors).concat(report.parseErrors.map(item => item.error))
    const expectedPatterns = Array.isArray(expectedErrorPattern) ? expectedErrorPattern : [expectedErrorPattern]
    for (const pattern of expectedPatterns) {
      assert(errors.some(error => pattern.test(error)), `${name} should include ${pattern}`)
    }
  })
  return {
    name,
    expectedErrorPattern: Array.isArray(expectedErrorPattern)
      ? expectedErrorPattern.map(String).join(' and ')
      : String(expectedErrorPattern)
  }
}

function selfTestAcceptedCaseForAction(name, ownerActionId, rawEvidenceKind, mutate) {
  withTempSubmissionDir(dir => {
    const submission = validSubmissionForAction(dir, ownerActionId, rawEvidenceKind)
    mutate(submission, dir)
    const rawPath = resolve(dir, submission.rawEvidencePath)
    const mtime = new Date('2026-06-08T00:00:00.000Z')
    utimesSync(rawPath, mtime, mtime)
    refreshRawEvidenceMetadata(submission, dir)
    writePlannedSubmission(dir, submission)
    const report = buildOwnerEvidenceSubmissionsReport({
      submissionDir: dir,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    assert.equal(report.allPassed, true, `${name} should pass: ${JSON.stringify(report.submissions.flatMap(item => item.errors))}`)
    assert.equal(report.submissionSummary.acceptedSubmissionCount, 1, `${name} should accept one submission`)
  })
  return { name, expectedErrorPattern: null }
}

function runSelfTest({ quiet = false } = {}) {
  const cases = []
  withTempSubmissionDir(dir => {
    writePlannedSubmission(dir, validSubmission(dir))
    writePlannedSubmission(dir, validSubmissionForAction(
      dir,
      'R9-ACTION-CLAUDE-COMPLETION-THEN-30MIN-ORACLE',
      'claude-direct-completion'
    ))
    writePlannedSubmission(dir, validSubmissionForAction(
      dir,
      'R9-ACTION-CLAUDE-COMPLETION-THEN-30MIN-ORACLE',
      'p4-ai-accuracy-acceptance'
    ))
    const report = buildOwnerEvidenceSubmissionsReport({
      submissionDir: dir,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    const validFixtureErrors = report.submissions.flatMap(item => item.errors).concat(report.parseErrors.map(item => item.error))
    assert.equal(report.allPassed, true, `valid submission fixture should pass: ${JSON.stringify(validFixtureErrors)}`)
    assert.equal(report.submissionSummary.acceptedSubmissionCount, 3)
    assert.equal(report.submissionSummary.acceptedOwnerActionIds.length, 2)
    assert.equal(new Set(report.submissionSummary.acceptedOwnerActionIds).size, 2)
    assert(report.submissionSummary.acceptedOwnerActionIds.includes(
      'R9-ACTION-CLAUDE-COMPLETION-THEN-30MIN-ORACLE'
    ))
    const coverage = report.coverageMatrix.find(item => item.ownerActionId === 'R9-ACTION-TASKMGR-SIDE-BY-SIDE-RECORDING')
    assert.equal(report.coverageMatrix.length, REQUIRED_OWNER_ACTION_IDS.length)
    assert.equal(coverage.status, 'all-required-kinds-submitted')
    assert.deepEqual(coverage.missingRawEvidenceKinds, [])
    assert.equal(coverage.productGateClosed, false)
    assert(report.submissionSummary.allRequiredKindsSubmittedOwnerActionIds.includes('R9-ACTION-TASKMGR-SIDE-BY-SIDE-RECORDING'))
    assert.equal(report.submissionSummary.missingRequiredEvidenceOwnerActionIds.length, REQUIRED_OWNER_ACTION_IDS.length - 2)
    assert.equal(report.submissionSummary.plannedFileIdentityMatchedSubmissionCount, 3)
    assert.equal(report.submissionSummary.acceptedSubmissionsWithPlannedFileIdentities, 3)
    assert.equal(report.assertions.submissionsUsePlannedFileIdentities, true)
    assert.equal(report.assertions.acceptedSubmissionsMatchPlannedFileIdentities, true)
    assert.equal(
      buildOwnerEvidenceTemplate('R9-ACTION-ADMIN-ZERO-EGRESS-CAPTURE', 'zero-egress-capture-report').submission.command,
      ZERO_EGRESS_CAPTURE_COMMAND,
      'zero-egress template must expose the exact Administrator capture command'
    )
    assert.equal(
      buildOwnerEvidenceTemplate('R9-ACTION-PDH-NATURALLY-AFFECTED-HOST', 'pdh-naturally-affected-host').submission.command,
      'DEVHUB_PDH_NATURAL_HOST_PROBE=1 pnpm exec vitest run src/main/services/monitor/SystemMetricsCollector.pdh-fallback-bench.test.ts --pool=forks --maxWorkers=1',
      'PDH template must expose the exact no-injection natural-host probe command'
    )
    assert.equal(
      buildOwnerEvidenceTemplate('R9-ACTION-WT-CONPTY-CROSS-VERSION-MATRIX', 'wt-conpty-cross-version-matrix').submission.command,
      'DEVHUB_ALLOW_VISIBLE_TERMINAL_BENCH=1 DEVHUB_WT_CONSOLE_BRIDGE_BENCH=1 pnpm exec vitest run src/main/services/launcher/ExternalTerminalLauncher.console-bridge-bench.test.ts --pool=forks --maxWorkers=1',
      'WT/ConPTY template must expose the exact opt-in per-host live bench command'
    )
    const artifactRoot = join(dir, 'artifacts')
    const canonicalPath = canonicalOwnerEvidenceSubmissionsReportPath(artifactRoot)
    mkdirSync(dirname(canonicalPath), { recursive: true })
    writeFileSync(canonicalPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
    const failingReport = {
      schemaVersion: REPORT_SCHEMA_VERSION,
      proofKind: 'r9-owner-evidence-submissions',
      allPassed: false,
      sentinel: 'failed-report'
    }
    const writeResult = writeJsonReport(canonicalPath, failingReport, { artifactRoot })
    assert.equal(writeResult.preservedCanonical, true)
    assert.notEqual(writeResult.reportPath, canonicalPath)
    assert.match(writeResult.reportPath, /\.failed-/u)
    assert.deepEqual(readJsonOrNull(canonicalPath), report)
    assert.deepEqual(readJsonOrNull(writeResult.reportPath), failingReport)
  })
  cases.push({ name: 'valid strict submission wrapper passes', expectedErrorPattern: null })

  withTempSubmissionDir(dir => {
    const trace = writeZeroEgressWfpTraceFixture(dir, 'limited-positive', 0, [4100], 60)
    assert.equal(validateWfpTrace(trace, join(dir, 'capture.json')), true, 'selected-record receipt has a strict finite positive')
    assert.equal(validateWfpTrace({ ...trace, query: { ...trace.query, succeeded: false } }, join(dir, 'capture.json')), false)
    assert.equal(validateWfpTrace({ ...trace, completeTrafficCoverage: true }, join(dir, 'capture.json')), false, 'a flag cannot upgrade this finite source')
  })
  cases.push({ name: 'WFP v2 finite positive rejects query failure and completeness upgrade', expectedErrorPattern: null })

  withTempSubmissionDir(dir => {
    const submission = validSubmission(dir)
    writeSubmission(dir, 'unplanned-submission.json', submission)
    const report = buildOwnerEvidenceSubmissionsReport({
      submissionDir: dir,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    assert.equal(report.allPassed, false, 'unplanned submission wrapper filename should fail')
    assert.equal(report.submissionSummary.rejectedSubmissionCount, 1)
    assert.equal(report.assertions.submissionsUsePlannedFileIdentities, false)
    const errors = report.submissions.flatMap(item => item.errors)
    assert(errors.some(error => /submission wrapper file name must match planned operator packet file name/.test(error)))
  })
  cases.push({ name: 'submission wrapper filename must match planned operator packet identity', expectedErrorPattern: /planned operator packet file name/ })

  withTempSubmissionDir(dir => {
    const submission = validSubmission(dir)
    const plannedFileName = plannedSubmissionWrapperFileNameForSubmission(submission)
    const targetPath = join(dir, 'taskmgr-side-by-side-submission-wrapper-target.txt')
    const symlinkPath = join(dir, plannedFileName)
    writeFileSync(targetPath, `${JSON.stringify(submission, null, 2)}\n`, 'utf8')
    symlinkSync(targetPath, symlinkPath, 'file')
    const report = buildOwnerEvidenceSubmissionsReport({
      submissionDir: dir,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    assert.equal(report.allPassed, false, 'submission wrapper symlink should fail')
    assert.equal(report.submissionSummary.parseErrorCount, 1)
    assert.equal(report.auditManifest.summary.parseErrorCount, 1)
    const errors = report.parseErrors.map(item => item.error)
    assert(errors.some(error => /submission wrapper file must be a regular file, not a symbolic link/.test(error)))
    assert(report.auditManifest.entries.some(entry =>
      entry.classification === 'parse-error' &&
      /submission wrapper file must be a regular file/.test(entry.reason) &&
      typeof entry.symlinkTarget === 'string'
    ))
  })
  cases.push({ name: 'submission wrapper symbolic link is rejected and audited', expectedErrorPattern: /submission wrapper file must be a regular file, not a symbolic link/ })

  withTempSubmissionDir(dir => {
    const submission = validSubmission(dir)
    const plannedFileName = plannedSubmissionWrapperFileNameForSubmission(submission)
    const targetPath = join(dir, 'taskmgr-side-by-side-submission-wrapper-hardlink-target.txt')
    const hardlinkPath = join(dir, plannedFileName)
    writeFileSync(targetPath, `${JSON.stringify(submission, null, 2)}\n`, 'utf8')
    linkSync(targetPath, hardlinkPath)
    const report = buildOwnerEvidenceSubmissionsReport({
      submissionDir: dir,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    assert.equal(report.allPassed, false, 'submission wrapper hardlink should fail')
    assert.equal(report.submissionSummary.parseErrorCount, 1)
    assert.equal(report.auditManifest.summary.parseErrorCount, 1)
    const errors = report.parseErrors.map(item => item.error)
    assert(errors.some(error => /submission wrapper file must be a single-link regular file, not a hard link/.test(error)))
    assert(report.auditManifest.entries.some(entry =>
      entry.classification === 'parse-error' &&
      /submission wrapper file must be a single-link regular file/.test(entry.reason) &&
      entry.hardLinkCount > 1
    ))
  })
  cases.push({ name: 'submission wrapper hard link is rejected and audited', expectedErrorPattern: /submission wrapper file must be a single-link regular file, not a hard link/ })

  withTempSubmissionDir(dir => {
    const submission = validSubmission(dir)
    submission.rawEvidencePath = './unplanned-raw-evidence.json'
    writePlannedSubmission(dir, submission)
    const report = buildOwnerEvidenceSubmissionsReport({
      submissionDir: dir,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    assert.equal(report.allPassed, false, 'unplanned raw evidence filename should fail')
    assert.equal(report.submissionSummary.rejectedSubmissionCount, 1)
    assert.equal(report.assertions.submissionsUsePlannedFileIdentities, false)
    const errors = report.submissions.flatMap(item => item.errors)
    assert(errors.some(error => /rawEvidencePath must match planned operator packet raw evidence file name/.test(error)))
  })
  cases.push({ name: 'raw evidence filename must match planned operator packet identity', expectedErrorPattern: /planned operator packet raw evidence/ })

  withTempSubmissionDir(dir => {
    writePlannedSubmission(dir, validSubmissionForAction(
      dir,
      'R9-ACTION-CLAUDE-COMPLETION-THEN-30MIN-ORACLE',
      'claude-direct-completion'
    ))
    const report = buildOwnerEvidenceSubmissionsReport({
      submissionDir: dir,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    assert.equal(report.allPassed, true, 'partial multi-kind action evidence should pass the schema boundary')
    const coverage = report.coverageMatrix.find(item => item.ownerActionId === 'R9-ACTION-CLAUDE-COMPLETION-THEN-30MIN-ORACLE')
    assert.equal(coverage.status, 'missing-required-kinds')
    assert.deepEqual(coverage.acceptedRawEvidenceKinds, ['claude-direct-completion'])
    assert.deepEqual(coverage.missingRawEvidenceKinds, ['p4-ai-accuracy-acceptance'])
    assert(!report.submissionSummary.allRequiredKindsSubmittedOwnerActionIds.includes('R9-ACTION-CLAUDE-COMPLETION-THEN-30MIN-ORACLE'))
    assert(report.submissionSummary.missingRequiredEvidenceOwnerActionIds.includes('R9-ACTION-CLAUDE-COMPLETION-THEN-30MIN-ORACLE'))
  })
  cases.push({ name: 'partial multi-kind owner action remains incomplete in coverage matrix', expectedErrorPattern: null })

  withTempSubmissionDir(dir => {
    const submission = validSubmission(dir)
    submission.claim.status = 'blocked'
    submission.claim.summary = 'The operator captured blocker context; this is not submitted completion evidence.'
    writePlannedSubmission(dir, submission)
    const report = buildOwnerEvidenceSubmissionsReport({
      submissionDir: dir,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    assert.equal(report.allPassed, true, 'blocked wrapper may pass the strict schema boundary')
    assert.equal(report.submissionSummary.acceptedSubmissionCount, 0)
    assert.equal(report.submissionSummary.schemaAcceptedSubmissionCount, 1)
    assert.equal(report.submissionSummary.blockedSubmissionCount, 1)
    assert.equal(report.submissionSummary.reviewRejectedSubmissionCount, 0)
    assert.equal(report.auditManifest.summary.acceptedSubmissionCount, 0)
    assert.equal(report.auditManifest.summary.schemaAcceptedSubmissionCount, 1)
    assert.equal(report.auditManifest.summary.blockedSubmissionCount, 1)
    assert(report.auditManifest.entries.some(item => item.classification === 'submission-blocked'))
    const coverage = report.coverageMatrix.find(item => item.ownerActionId === 'R9-ACTION-TASKMGR-SIDE-BY-SIDE-RECORDING')
    assert.equal(coverage.status, 'missing-required-kinds')
    assert.deepEqual(coverage.acceptedRawEvidenceKinds, [])
    assert.deepEqual(coverage.missingRawEvidenceKinds, ['taskmgr-side-by-side-recording'])
    assert(!report.submissionSummary.allRequiredKindsSubmittedOwnerActionIds.includes('R9-ACTION-TASKMGR-SIDE-BY-SIDE-RECORDING'))
  })
  cases.push({ name: 'blocked owner evidence wrapper does not advance coverage completeness', expectedErrorPattern: null })

  withTempSubmissionDir(dir => {
    writeSubmission(dir, 'owner-evidence-template.json', validTemplate())
    const report = buildOwnerEvidenceSubmissionsReport({
      submissionDir: dir,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    assert.equal(report.allPassed, true, 'valid template file should be skipped without failing the proof')
    assert.equal(report.submissionSummary.discoveredSubmissionCount, 0)
    assert.equal(report.submissionSummary.skippedTemplateFileCount, 1)
    assert.equal(report.submissionSummary.templateErrorCount, 0)
  })
  cases.push({ name: 'valid template file is skipped and not counted as evidence', expectedErrorPattern: null })

  withTempSubmissionDir(dir => {
    const decision = validClosureReviewDecision()
    writeSubmission(dir, decision.plannedDecisionFileName, decision)
    const report = buildOwnerEvidenceSubmissionsReport({
      submissionDir: dir,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    assert.equal(report.allPassed, true, 'closure-review decision file should be audited but skipped as owner evidence')
    assert.equal(report.submissionSummary.discoveredSubmissionCount, 0)
    assert.equal(report.submissionSummary.acceptedSubmissionCount, 0)
    assert.equal(report.submissionSummary.skippedClosureReviewDecisionFileCount, 1)
    assert.equal(report.submissionSummary.closureReviewDecisionErrorCount, 0)
    assert.equal(report.auditManifest.summary.skippedClosureReviewDecisionFileCount, 1)
    assert.equal(report.auditManifest.summary.closureReviewDecisionErrorCount, 0)
    assert(report.auditManifest.entries.some(entry =>
      entry.classification === 'closure-review-decision-skipped' &&
      entry.schemaVersion === CLOSURE_REVIEW_DECISION_SCHEMA_VERSION &&
      entry.plannedDecisionFileName === decision.plannedDecisionFileName
    ))
    assert.deepEqual(report.submissionSummary.allRequiredKindsSubmittedOwnerActionIds, [])
    assert(report.coverageMatrix.every(row => row.productGateClosed === false))
  })
  cases.push({ name: 'valid closure-review decision file is audited and not counted as evidence', expectedErrorPattern: null })

  withTempSubmissionDir(dir => {
    const decision = validClosureReviewDecision(undefined, {
      decision: 'approved-for-product-gate-closure',
      summary: 'Reviewer approves only if accepted evidence hashes are bound.'
    })
    writeSubmission(dir, decision.plannedDecisionFileName, decision)
    const report = buildOwnerEvidenceSubmissionsReport({
      submissionDir: dir,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    assert.equal(report.allPassed, false, 'approved closure-review decision without accepted hashes must fail')
    assert.equal(report.submissionSummary.discoveredSubmissionCount, 0)
    assert.equal(report.submissionSummary.skippedClosureReviewDecisionFileCount, 0)
    assert.equal(report.submissionSummary.closureReviewDecisionErrorCount, 1)
    assert(report.closureReviewDecisionErrors.some(item =>
      item.errors.some(error => /approved closure-review decision must reference at least one accepted submission hash/.test(error)) &&
      item.errors.some(error => /approved closure-review decision must reference at least one accepted raw evidence hash/.test(error))
    ))
    assert(report.auditManifest.entries.some(entry =>
      entry.classification === 'closure-review-decision-error' &&
      /approved closure-review decision/.test(entry.reason)
    ))
    assert(report.coverageMatrix.every(row => row.productGateClosed === false))
  })
  cases.push({ name: 'approved closure-review decision requires accepted evidence hash bindings', expectedErrorPattern: /approved closure-review decision/ })

  withTempSubmissionDir(dir => {
    const decision = validClosureReviewDecision(undefined, {
      acceptedSubmissionFileSha256s: ['a'.repeat(64)],
      acceptedRawEvidenceFileSha256s: ['b'.repeat(64)]
    })
    writeSubmission(dir, decision.plannedDecisionFileName, decision)
    const report = buildOwnerEvidenceSubmissionsReport({
      submissionDir: dir,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    assert.equal(report.allPassed, false, 'closure-review decision accepted hashes must bind to current accepted evidence')
    assert.equal(report.submissionSummary.discoveredSubmissionCount, 0)
    assert.equal(report.submissionSummary.skippedClosureReviewDecisionFileCount, 1)
    assert.equal(report.submissionSummary.closureReviewDecisionErrorCount, 0)
    assert.equal(report.assertions.closureReviewDecisionFilesDoNotCountAsEvidence, true)
    assert.equal(report.assertions.closureReviewDecisionHashesMatchAcceptedEvidence, false)
    assert.equal(report.closureReviewDecisionHashBindingContract.mismatchCount, 1)
    assert(report.closureReviewDecisionHashBindingContract.rows.some(row =>
      row.ownerActionId === decision.ownerActionId &&
      row.declaredAcceptedSubmissionFileSha256s.length === 1 &&
      row.expectedSubmissionFileSha256s.length === 0 &&
      row.declaredAcceptedRawEvidenceFileSha256s.length === 1 &&
      row.expectedRawEvidenceFileSha256s.length === 0
    ))
    assert(report.coverageMatrix.every(row => row.productGateClosed === false))
  })
  cases.push({ name: 'closure-review decision accepted hash lists must match current accepted evidence', expectedErrorPattern: /current accepted evidence/ })

  withTempSubmissionDir(dir => {
    const decision = validClosureReviewDecision(undefined, {
      summary: 'Reviewer incorrectly says R9 complete and productGateClosed=true.'
    })
    writeSubmission(dir, decision.plannedDecisionFileName, decision)
    const report = buildOwnerEvidenceSubmissionsReport({
      submissionDir: dir,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    assert.equal(report.allPassed, false, 'closure-review decision completion narrative should fail')
    assert.equal(report.submissionSummary.discoveredSubmissionCount, 0)
    assert.equal(report.submissionSummary.skippedClosureReviewDecisionFileCount, 0)
    assert.equal(report.submissionSummary.closureReviewDecisionErrorCount, 1)
    assert(report.closureReviewDecisionErrors.some(item =>
      item.errors.some(error => /closure-review decision\.summary must not assert completion/.test(error))
    ))
    assert(report.auditManifest.entries.some(entry =>
      entry.classification === 'closure-review-decision-error' &&
      /must not assert completion/.test(entry.reason)
    ))
    assert(report.coverageMatrix.every(row => row.productGateClosed === false))
  })
  cases.push({ name: 'closure-review decision summary completion narrative is rejected', expectedErrorPattern: /closure-review decision\.summary must not assert completion/ })

  withTempSubmissionDir(dir => {
    const decision = validClosureReviewDecision()
    writeSubmission(dir, 'wrong.closure-review-decision.json', decision)
    const report = buildOwnerEvidenceSubmissionsReport({
      submissionDir: dir,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    assert.equal(report.allPassed, false, 'closure-review decision file identity drift should fail')
    assert.equal(report.submissionSummary.discoveredSubmissionCount, 0)
    assert.equal(report.submissionSummary.skippedClosureReviewDecisionFileCount, 0)
    assert.equal(report.submissionSummary.closureReviewDecisionErrorCount, 1)
    assert.equal(report.auditManifest.summary.closureReviewDecisionErrorCount, 1)
    assert(report.closureReviewDecisionErrors.some(item =>
      item.errors.some(error => /closure-review decision file name must match planned decision file name/.test(error))
    ))
    assert(report.auditManifest.entries.some(entry =>
      entry.classification === 'closure-review-decision-error' &&
      /planned decision file name/.test(entry.reason)
    ))
  })
  cases.push({ name: 'closure-review decision file name must match planned identity', expectedErrorPattern: /planned decision file name/ })

  withTempSubmissionDir(dir => {
    writeActionEvidenceAndClosureDecision(dir, 'R9-ACTION-TASKMGR-SIDE-BY-SIDE-RECORDING')
    const report = buildOwnerEvidenceSubmissionsReport({
      submissionDir: dir,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    assert.equal(report.allPassed, true)
    assert.equal(report.closureReviewDecisionContract.passed, true)
    assert.equal(report.closureReviewDecisionContract.closureReadyOwnerActionCount, 1)
    assert.deepEqual(report.closureReviewDecisionContract.closureReadyOwnerActionIds, [
      'R9-ACTION-TASKMGR-SIDE-BY-SIDE-RECORDING'
    ])
    assert.deepEqual(report.closureReviewDecisionContract.closureReadyGateIds, [
      'TASKMGR_SIDE_BY_SIDE_MANUAL_RECORDING'
    ])
  })
  cases.push({ name: 'complete accepted evidence plus independent approved decision emits one closure candidate', expectedErrorPattern: null })

  withTempSubmissionDir(dir => {
    writeActionEvidenceAndClosureDecision(dir, 'R9-ACTION-TASKMGR-SIDE-BY-SIDE-RECORDING', {
      decisionOverrides: { reviewer: 'self-test-operator' }
    })
    const report = buildOwnerEvidenceSubmissionsReport({
      submissionDir: dir,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    const row = report.closureReviewDecisionContract.rows.find(item =>
      item.ownerActionId === 'R9-ACTION-TASKMGR-SIDE-BY-SIDE-RECORDING'
    )
    assert.equal(report.allPassed, false)
    assert.equal(row.reviewerIndependent, false)
    assert.equal(row.closureReady, false)
  })
  cases.push({ name: 'closure reviewer must differ from every accepted evidence submitter', expectedErrorPattern: /independent reviewer/ })

  withTempSubmissionDir(dir => {
    writeActionEvidenceAndClosureDecision(dir, 'R9-ACTION-TASKMGR-SIDE-BY-SIDE-RECORDING', {
      decisionOverrides: { reviewedAt: '2026-06-07T23:59:59.000Z' }
    })
    const report = buildOwnerEvidenceSubmissionsReport({
      submissionDir: dir,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    const row = report.closureReviewDecisionContract.rows.find(item =>
      item.ownerActionId === 'R9-ACTION-TASKMGR-SIDE-BY-SIDE-RECORDING'
    )
    assert.equal(report.allPassed, false)
    assert.equal(row.reviewedAfterAcceptedEvidence, false)
    assert.equal(row.closureReady, false)
  })
  cases.push({ name: 'closure decision must be reviewed after every accepted evidence timestamp', expectedErrorPattern: /reviewed after/ })

  withTempSubmissionDir(dir => {
    writeActionEvidenceAndClosureDecision(dir, 'R9-ACTION-TASKMGR-SIDE-BY-SIDE-RECORDING', {
      decisionOverrides: {
        decision: 'needs-more-evidence',
        summary: 'Independent reviewer requests more evidence.'
      }
    })
    const report = buildOwnerEvidenceSubmissionsReport({
      submissionDir: dir,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    assert.equal(report.allPassed, true)
    assert.deepEqual(report.closureReviewDecisionContract.closureReadyOwnerActionIds, [])
  })
  cases.push({ name: 'non-approved independent decision never emits a closure candidate', expectedErrorPattern: null })

  withTempSubmissionDir(dir => {
    writeActionEvidenceAndClosureDecision(dir, 'R9-ACTION-CLAUDE-COMPLETION-THEN-30MIN-ORACLE', {
      rawEvidenceKinds: ['claude-direct-completion']
    })
    const report = buildOwnerEvidenceSubmissionsReport({
      submissionDir: dir,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    const row = report.closureReviewDecisionContract.rows.find(item =>
      item.ownerActionId === 'R9-ACTION-CLAUDE-COMPLETION-THEN-30MIN-ORACLE'
    )
    assert.equal(report.allPassed, true)
    assert.equal(row.allRequiredKindsSubmitted, false)
    assert.equal(row.closureReady, false)
  })
  cases.push({ name: 'approved decision cannot close an action missing a required evidence kind', expectedErrorPattern: null })

  const liveMatrixTemplate = buildOwnerEvidenceTemplate('R9-ACTION-AI-CLI-120S-LIVE-MATRIX')
  assert.equal(liveMatrixTemplate.schemaVersion, SUBMISSION_TEMPLATE_SCHEMA_VERSION)
  assert.equal(liveMatrixTemplate.templateOnly, true)
  assert.equal(liveMatrixTemplate.doNotSubmitAsEvidence, true)
  assert.equal(liveMatrixTemplate.submission.gateId, 'ASSERT_NO_STARTUP_FALSE_COMPLETE')
  assert.equal(liveMatrixTemplate.submission.rawEvidenceKind, 'ai-cli-120s-live-matrix')
  assert.equal(liveMatrixTemplate.submission.environment.visibleTerminalAuthorized, true)
  assert.equal(liveMatrixTemplate.submission.environment.authBackedCli, true)
  assert.equal(liveMatrixTemplate.submission.claim.productGateClosed, false)
  assert.equal(liveMatrixTemplate.submission.claim.readyToClaimR9Complete, false)
  assert.deepEqual(
    Object.keys(liveMatrixTemplate.rawEvidence.observations).sort(),
    REQUIRED_RAW_OBSERVATION_KEYS_BY_KIND['ai-cli-120s-live-matrix'].slice().sort()
  )
  assert.deepEqual(
    liveMatrixTemplate.reviewGuidance.requiredSemanticRules,
    REQUIRED_RAW_SEMANTIC_RULES_BY_KIND['ai-cli-120s-live-matrix']
  )
  assert.deepEqual(
    liveMatrixTemplate.reviewGuidance.requiredObservationKeys,
    REQUIRED_RAW_OBSERVATION_KEYS_BY_KIND['ai-cli-120s-live-matrix']
  )
  assert.deepEqual(
    liveMatrixTemplate.reviewGuidance.requiredWrapperBindings,
    REQUIRED_TEMPLATE_WRAPPER_BINDINGS
  )
  assert(liveMatrixTemplate.reviewGuidance.forbiddenWrapperFields.includes('gateSpecific'))
  assert.equal(isSha256(liveMatrixTemplate.submission.rawEvidenceSha256), false)
  assert.equal(Number.isInteger(liveMatrixTemplate.submission.rawEvidenceSizeBytes), false)
  assert.equal(isIsoTimestamp(liveMatrixTemplate.submission.rawEvidenceMtime), false)
  const currentIncomingReadme = readTextIfExists(join(DEFAULT_SUBMISSION_DIR, INCOMING_README_FILE_NAME))
  assert(currentIncomingReadme, 'canonical incoming README must exist')
  assert.equal(incomingReadmeObservationKeyRowsCurrent(currentIncomingReadme).passed, true)
  assert.equal(validateIncomingReadmePortableBoundArtifactGuidance(DEFAULT_SUBMISSION_DIR).passed, true)
  assert.equal(validateIncomingReadmePlannedFileIdentityGuidance(DEFAULT_SUBMISSION_DIR).passed, true)
  assert.equal(validateIncomingReadmeSubmissionBindingGuidance(DEFAULT_SUBMISSION_DIR).passed, true)
  assert.equal(validateIncomingReadmeClosureReviewDecisionGuidance(DEFAULT_SUBMISSION_DIR).passed, true)
  assert.equal(validateIncomingReadmeCurrentRevisionGuidance(DEFAULT_SUBMISSION_DIR).passed, true)
  assert.equal(validateIncomingReadmeReviewStatusGuidance(DEFAULT_SUBMISSION_DIR).passed, true)
  assert.equal(validateIncomingReadmeEnvironmentGuidance(DEFAULT_SUBMISSION_DIR).passed, true)
  assert.equal(validateIncomingReadmeTemplateScaffoldingGuidance(DEFAULT_SUBMISSION_DIR).passed, true)
  assert.equal(
    incomingReadmeObservationKeyRowsCurrent('| `ai-cli-120s-live-matrix` | `tools`, `durationSeconds`, `falseCompleteObserved` |').passed,
    false
  )
  cases.push({ name: 'generated live-matrix template carries action requirements, placeholders, and semantic review rules', expectedErrorPattern: null })

  withTempSubmissionDir(dir => {
    writeFileSync(
      join(dir, INCOMING_README_FILE_NAME),
      [
        '# R9 Owner Evidence Incoming Directory',
        '',
        'Required raw observation keys by evidence kind:',
        '',
        '| rawEvidenceKind | Required observations |',
        '| --- | --- |',
        '| `ai-cli-120s-live-matrix` | `tools`, `durationSeconds`, `falseCompleteObserved`, `matrixRows`, `matrixArtifact` |'
      ].join('\n')
    )
    const readmeGuidance = validateIncomingReadmePortableBoundArtifactGuidance(dir)
    assert.equal(readmeGuidance.checked, true)
    assert.equal(readmeGuidance.passed, false)
    assert(readmeGuidance.missingTokens.includes('portable relative artifact path (forward slash only, no empty, `.`, or `..` segments; no backslashes, Windows reserved characters, control characters, or device names)'))
  })
  cases.push({ name: 'incoming README must carry portable bound-artifact path guidance', expectedErrorPattern: null })

  withTempSubmissionDir(dir => {
    writeFileSync(
      join(dir, INCOMING_README_FILE_NAME),
      [
        '# R9 Owner Evidence Incoming Directory',
        '',
        'Bound artifact path rules:',
        '',
        '- Every `observations.*Artifact.path` must be a portable relative artifact path (forward slash only, no empty, `.`, or `..` segments; no backslashes, Windows reserved characters, control characters, or device names).',
        '- The path must resolve to a regular non-symlink file under the raw evidence file directory.',
        '- The bound artifact must be distinct from both the submission wrapper JSON and the raw evidence JSON metadata file.',
        '- Metadata must match lowercase SHA256, non-zero byte size, and mtime.',
        '- The bound artifact mtime must not be later than wrapper `submittedAt`.'
      ].join('\n')
    )
    const plannedGuidance = validateIncomingReadmePlannedFileIdentityGuidance(dir)
    assert.equal(plannedGuidance.checked, true)
    assert.equal(plannedGuidance.passed, false)
    assert(plannedGuidance.missingTokens.includes('`<ownerActionId>.<rawEvidenceKind>.submission.json`'))
  })
  withTempSubmissionDir(dir => {
    writeFileSync(
      join(dir, INCOMING_README_FILE_NAME),
      [
        '# R9 Owner Evidence Incoming Directory',
        '',
        'Planned file identity rules:',
        '',
        '- Keep the planned operator packet file names when converting templates into real evidence.',
        '- The submission wrapper file name must stay `<ownerActionId>.<rawEvidenceKind>.submission.json`.',
        '- The raw evidence file name must stay `<ownerActionId>.<rawEvidenceKind>.raw-evidence.json`.',
        '- The closure-review decision file name must stay `<ownerActionId>.closure-review-decision.json`.',
        '- `rawEvidencePath` must point to `./<ownerActionId>.<rawEvidenceKind>.raw-evidence.json`.',
        '- Do not rename wrapper, raw evidence, or closure-review decision files after evidence is captured.'
      ].join('\n')
    )
    const closureGuidance = validateIncomingReadmeClosureReviewDecisionGuidance(dir)
    assert.equal(closureGuidance.checked, true)
    assert.equal(closureGuidance.passed, false)
    assert(closureGuidance.missingTokens.includes('Closure-review decision files are independent reviewer inputs.'))
  })
  withTempSubmissionDir(dir => {
    writeFileSync(
      join(dir, INCOMING_README_FILE_NAME),
      [
        '# R9 Owner Evidence Incoming Directory',
        '',
        'Planned file identity rules:',
        '',
        '- Keep the planned operator packet file names when converting templates into real evidence.',
        '- The submission wrapper file name must stay `<ownerActionId>.<rawEvidenceKind>.submission.json`.',
        '- The raw evidence file name must stay `<ownerActionId>.<rawEvidenceKind>.raw-evidence.json`.',
        '- The closure-review decision file name must stay `<ownerActionId>.closure-review-decision.json`.',
        '- `rawEvidencePath` must point to `./<ownerActionId>.<rawEvidenceKind>.raw-evidence.json`.',
        '- Do not rename wrapper, raw evidence, or closure-review decision files after evidence is captured.'
      ].join('\n')
    )
    const submissionBindingGuidance = validateIncomingReadmeSubmissionBindingGuidance(dir)
    assert.equal(submissionBindingGuidance.checked, true)
    assert.equal(submissionBindingGuidance.passed, false)
    assert(submissionBindingGuidance.missingTokens.includes('Submission wrapper binding rules:'))
    assert(submissionBindingGuidance.missingTokens.includes('`rawEvidenceSha256` must match the raw evidence file SHA256.'))
  })
  cases.push({ name: 'incoming README must carry submission wrapper raw evidence binding guidance', expectedErrorPattern: null })
  withTempSubmissionDir(dir => {
    writeFileSync(
      join(dir, INCOMING_README_FILE_NAME),
      [
        '# R9 Owner Evidence Incoming Directory',
        '',
        'Planned file identity rules:',
        '',
        '- Keep the planned operator packet file names when converting templates into real evidence.',
        '- The submission wrapper file name must stay `<ownerActionId>.<rawEvidenceKind>.submission.json`.',
        '- The raw evidence file name must stay `<ownerActionId>.<rawEvidenceKind>.raw-evidence.json`.',
        '- The closure-review decision file name must stay `<ownerActionId>.closure-review-decision.json`.',
        '- `rawEvidencePath` must point to `./<ownerActionId>.<rawEvidenceKind>.raw-evidence.json`.',
        '- Do not rename wrapper, raw evidence, or closure-review decision files after evidence is captured.',
        '',
        'Closure-review decision files are independent reviewer inputs.',
        'The verifier audits valid decision files as `closure-review-decision-skipped` and audits malformed decision files as `closure-review-decision-error`.',
        'Decision `acceptedSubmissionFileSha256s` and `acceptedRawEvidenceFileSha256s` must match the current accepted wrapper and raw-evidence file hashes for the same owner action.',
        'Accepted submissions and closure-review decisions are review inputs only; the R9 product gates remain open until their dedicated verifiers and owner review close them.'
      ].join('\n')
    )
    const currentRevisionGuidance = validateIncomingReadmeCurrentRevisionGuidance(dir)
    assert.equal(currentRevisionGuidance.checked, true)
    assert.equal(currentRevisionGuidance.passed, false)
    assert(currentRevisionGuidance.missingTokens.includes('`environment.devhubCommit` must be the current full 40-character lowercase Git commit hash.'))
  })
  withTempSubmissionDir(dir => {
    writeFileSync(
      join(dir, INCOMING_README_FILE_NAME),
      [
        '# R9 Owner Evidence Incoming Directory',
        '',
        'Current revision rules:',
        '',
        '- `environment.devhubCommit` must be the current full 40-character lowercase Git commit hash.',
        '- `environment.devhubBranch` must match the current branch.',
        '- Current-revision evidence prevents stale or cross-branch submissions from satisfying the current intake boundary.'
      ].join('\n')
    )
    const reviewStatusGuidance = validateIncomingReadmeReviewStatusGuidance(dir)
    assert.equal(reviewStatusGuidance.checked, true)
    assert.equal(reviewStatusGuidance.passed, false)
    assert(reviewStatusGuidance.missingTokens.includes('Schema-valid `blocked` or `rejected` wrappers are recorded for review but do not advance coverage completeness.'))
  })
  withTempSubmissionDir(dir => {
    writeFileSync(
      join(dir, INCOMING_README_FILE_NAME),
      [
        '# R9 Owner Evidence Incoming Directory',
        '',
        'Current R9 owner action coverage matrix:',
        '',
        '| ownerActionId | gateId | Required raw evidence kinds | Required environment bits |',
        '| --- | --- | --- | --- |',
        '| `R9-ACTION-ADMIN-ZERO-EGRESS-CAPTURE` | `ASSERT_NO_TELEMETRY` | `zero-egress-capture-report` | `administrator=true` |'
      ].join('\n')
    )
    const environmentGuidance = validateIncomingReadmeEnvironmentGuidance(dir)
    assert.equal(environmentGuidance.checked, true)
    assert.equal(environmentGuidance.passed, false)
    assert(environmentGuidance.missingTokens.includes('| `R9-ACTION-ADMIN-ZERO-EGRESS-CAPTURE` | `ASSERT_NO_TELEMETRY` | `zero-egress-capture-report` | `administrator=true`, `pnpmDevAuthorized=true` |'))
    assert(environmentGuidance.missingTokens.includes('The no-window preflight and the authorized live collector use the same CLI resolution order:'))
    assert(environmentGuidance.missingTokens.includes('The authorized live AI evidence producer is separate from the no-window preflight:'))
  })
  withTempSubmissionDir(dir => {
    writeFileSync(
      join(dir, INCOMING_README_FILE_NAME),
      [
        '# R9 Owner Evidence Incoming Directory',
        '',
        'Current R9 owner action coverage matrix:',
        '',
        '| ownerActionId | gateId | Required raw evidence kinds | Required environment bits |',
        '| --- | --- | --- | --- |',
        '| `R9-ACTION-ADMIN-ZERO-EGRESS-CAPTURE` | `ASSERT_NO_TELEMETRY` | `zero-egress-capture-report` | `administrator=true`, `pnpmDevAuthorized=true` |',
        '| `R9-ACTION-CLAUDE-COMPLETION-THEN-30MIN-ORACLE` | `bench:p4.2-b:acceptance` | `claude-direct-completion`, `p4-ai-accuracy-acceptance` | `authBackedCli=true` |',
        '| `R9-ACTION-AI-CLI-120S-LIVE-MATRIX` | `ASSERT_NO_STARTUP_FALSE_COMPLETE` | `ai-cli-120s-live-matrix` | `visibleTerminalAuthorized=true`, `authBackedCli=true` |',
        '| `R9-ACTION-AUTH-BACKED-30S-CONTENT-PROGRESS` | `ASSERT_CONTENT_PROGRESS` | `auth-backed-content-progress` | `visibleTerminalAuthorized=true`, `authBackedCli=true` |',
        '| `R9-ACTION-TASKMGR-SIDE-BY-SIDE-RECORDING` | `TASKMGR_SIDE_BY_SIDE_MANUAL_RECORDING` | `taskmgr-side-by-side-recording` | `manualRecording=true` |',
        '| `R9-ACTION-WT-CONPTY-CROSS-VERSION-MATRIX` | `WINDOWS_TERMINAL_CONPTY_CROSS_VERSION` | `wt-conpty-cross-version-matrix` | `visibleTerminalAuthorized=true`, `multiHostMatrix=true` |',
        '| `R9-ACTION-PDH-NATURALLY-AFFECTED-HOST` | `PDH_NATURALLY_AFFECTED_HOST_PROOF` | `pdh-naturally-affected-host` | `multiHostMatrix=true` |',
        '',
        'Required environment bits are evidence preconditions, not proof execution permission.'
      ].join('\n')
    )
    const templateScaffoldingGuidance = validateIncomingReadmeTemplateScaffoldingGuidance(dir)
    assert.equal(templateScaffoldingGuidance.checked, true)
    assert.equal(templateScaffoldingGuidance.passed, false)
    assert(templateScaffoldingGuidance.missingTokens.includes('Template generation is a no-window scaffolding mode.'))
  })
  cases.push({ name: 'incoming README must carry planned filename, closure-review, current-revision, review-status, environment, and template-scaffolding guidance', expectedErrorPattern: null })

  const claudeAcceptanceTemplate = buildOwnerEvidenceTemplate(
    'R9-ACTION-CLAUDE-COMPLETION-THEN-30MIN-ORACLE',
    'p4-ai-accuracy-acceptance'
  )
  assert.equal(claudeAcceptanceTemplate.submission.rawEvidenceKind, 'p4-ai-accuracy-acceptance')
  assert.deepEqual(
    Object.keys(claudeAcceptanceTemplate.rawEvidence.observations).sort(),
    REQUIRED_RAW_OBSERVATION_KEYS_BY_KIND['p4-ai-accuracy-acceptance'].slice().sort()
  )
  assert.equal(claudeAcceptanceTemplate.submission.environment.authBackedCli, true)
  assert.equal(claudeAcceptanceTemplate.submission.claim.productGateClosed, false)
  cases.push({ name: 'generated Claude oracle template supports second required evidence kind', expectedErrorPattern: null })

  const claudePrintPayload = buildOwnerEvidenceTemplatePrintPayload({
    ownerActionId: 'R9-ACTION-CLAUDE-COMPLETION-THEN-30MIN-ORACLE'
  })
  assert.equal(claudePrintPayload.schemaVersion, SUBMISSION_TEMPLATE_SCHEMA_VERSION)
  assert.equal(claudePrintPayload.templateOnly, true)
  assert.equal(claudePrintPayload.doNotSubmitAsEvidence, true)
  assert.deepEqual(
    claudePrintPayload.submission.map(item => item.rawEvidenceKind).sort(),
    ['claude-direct-completion', 'p4-ai-accuracy-acceptance']
  )
  assert.deepEqual(
    claudePrintPayload.reviewGuidance.map(item => item.rawEvidenceKind).sort(),
    ['claude-direct-completion', 'p4-ai-accuracy-acceptance']
  )
  assert(claudePrintPayload.reviewGuidance.every(item =>
    sameStrings(item.requiredSemanticRules, REQUIRED_RAW_SEMANTIC_RULES_BY_KIND[item.rawEvidenceKind] ?? [])
  ))
  cases.push({ name: 'print payload for multi-kind owner action includes every required kind', expectedErrorPattern: null })

  const generatedTemplateRequests = ownerActionTemplateRequests({ ownerActionId: 'all' })
  const rawEvidencePathMismatches = generatedTemplateRequests.filter(request =>
    request.template.submission.rawEvidencePath !== plannedRawEvidenceRelativePath(request.ownerActionId, request.rawEvidenceKind)
  )
  assert.deepEqual(rawEvidencePathMismatches, [])
  cases.push({ name: 'generated templates point rawEvidencePath at planned raw evidence file identities', expectedErrorPattern: null })

  const portablePathRuleCount = generatedTemplateRequests.reduce((sum, request) =>
    sum + request.template.reviewGuidance.requiredSemanticRules.filter(rule =>
      typeof rule === 'string' && rule.includes(REQUIRED_BOUND_ARTIFACT_PATH_RULE_DETAIL)
    ).length, 0)
  assert.equal(portablePathRuleCount, generatedTemplateRequests.length)
  cases.push({ name: 'generated templates carry portable bound-artifact path semantic guidance', expectedErrorPattern: null })

  withTempSubmissionDir(dir => {
    const files = writeOwnerEvidenceTemplates(dir)
    assert.equal(files.length, 8)
    assert(files.every(item => item.path.endsWith('.template.json')))
    const report = buildOwnerEvidenceSubmissionsReport({
      submissionDir: dir,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    assert.equal(report.allPassed, true, 'generated template package should be skipped without failing the proof')
    assert.equal(report.submissionSummary.discoveredSubmissionCount, 0)
    assert.equal(report.submissionSummary.acceptedSubmissionCount, 0)
    assert.equal(report.submissionSummary.skippedTemplateFileCount, 8)
    assert.equal(report.coverageMatrix.length, REQUIRED_OWNER_ACTION_IDS.length)
    assert.equal(report.submissionSummary.allRequiredKindsSubmittedOwnerActionIds.length, 0)
    assert.equal(report.submissionSummary.missingRequiredEvidenceOwnerActionIds.length, REQUIRED_OWNER_ACTION_IDS.length)
    assert(report.coverageMatrix.every(item => item.productGateClosed === false))
    assert.equal(report.auditManifest.schemaVersion, AUDIT_MANIFEST_SCHEMA_VERSION)
    assert.equal(report.auditManifest.scannedFileCount, 8)
    assert.equal(report.auditManifest.entryCount, 8)
    assert.equal(report.auditManifest.summary.skippedTemplateFileCount, 8)
    assert(report.auditManifest.entries.every(item =>
      item.classification === 'template-skipped' &&
      isSha256(item.sha256) &&
      Number.isInteger(item.sizeBytes) &&
      isIsoTimestamp(item.mtime)
    ))
    assert.equal(report.assertions.auditManifestCoversEveryScannedFile, true)
    assert.equal(report.assertions.auditManifestHashesEveryScannedFile, true)
    assert.equal(report.assertions.auditManifestCountsMatchSummary, true)
    assert.equal(report.assertions.templateFilesCarrySemanticReviewGuidance, true)
    assert(report.auditManifest.entries.every(item =>
      item.classification === 'template-skipped' &&
      item.reviewGuidanceKindCount === 1 &&
      item.reviewGuidanceRuleCount > 0
    ))
  })
  cases.push({ name: 'generated all-action template package is never counted as evidence', expectedErrorPattern: null })

  withTempSubmissionDir(dir => {
    const template = buildOwnerEvidenceTemplate('R9-ACTION-AI-CLI-120S-LIVE-MATRIX')
    template.reviewGuidance.requiredSemanticRules = template.reviewGuidance.requiredSemanticRules.slice(1)
    writeSubmission(dir, 'owner-evidence-template.json', template)
    const report = buildOwnerEvidenceSubmissionsReport({
      submissionDir: dir,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    assert.equal(report.allPassed, false, 'template semantic review guidance drift should fail the proof')
    assert.equal(report.submissionSummary.templateErrorCount, 1)
    assert(report.templateErrors.some(item =>
      item.errors.some(error => /template reviewGuidance\.requiredSemanticRules must match/.test(error))
    ))
  })
  cases.push({ name: 'template semantic review guidance must match verifier contract', expectedErrorPattern: /reviewGuidance\.requiredSemanticRules/ })

  withTempSubmissionDir(dir => {
    const template = buildOwnerEvidenceTemplate('R9-ACTION-AI-CLI-120S-LIVE-MATRIX')
    template.submission.rawEvidencePath =
      `./${safeTemplateStem('R9-ACTION-AI-CLI-120S-LIVE-MATRIX', 'ai-cli-120s-live-matrix')}.raw-evidence.json`
    writeSubmission(dir, 'owner-evidence-template.json', template)
    const report = buildOwnerEvidenceSubmissionsReport({
      submissionDir: dir,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    assert.equal(report.allPassed, false, 'template rawEvidencePath drift should fail the proof')
    assert.equal(report.submissionSummary.templateErrorCount, 1)
    assert(report.templateErrors.some(item =>
      item.errors.some(error => /template submission\.rawEvidencePath must match planned raw evidence filename/.test(error))
    ))
  })
  cases.push({ name: 'template rawEvidencePath must match planned raw evidence file identity', expectedErrorPattern: /rawEvidencePath/ })

  withTempSubmissionDir(dir => {
    const submission = validSubmission(dir)
    writePlannedSubmission(dir, submission)
    const report = buildOwnerEvidenceSubmissionsReport({
      submissionDir: dir,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    assert.equal(report.allPassed, true, 'valid wrapper plus raw evidence sibling should pass strict intake')
    assert.equal(report.submissionSummary.acceptedSubmissionCount, 1)
    assert.equal(report.submissionSummary.skippedRawEvidenceFileCount, 1)
    assert.equal(report.auditManifest.summary.acceptedSubmissionCount, 1)
    assert.equal(report.auditManifest.summary.skippedRawEvidenceFileCount, 1)
    const acceptedEntry = report.auditManifest.entries.find(item => item.classification === 'submission-accepted')
    const rawEntry = report.auditManifest.entries.find(item => item.classification === 'raw-evidence-skipped')
    assert(acceptedEntry, 'audit manifest should include accepted submission entry')
    assert(rawEntry, 'audit manifest should include skipped raw evidence entry')
    assert.equal(acceptedEntry.rawEvidenceSha256, submission.rawEvidenceSha256)
    assert.equal(acceptedEntry.rawEvidenceFileSha256, submission.rawEvidenceSha256)
    assert.equal(rawEntry.sha256, submission.rawEvidenceSha256)
    assert.equal(report.assertions.auditManifestAcceptedSubmissionsAreHashBound, true)
  })
  cases.push({ name: 'audit manifest records accepted wrapper and skipped raw evidence hash binding', expectedErrorPattern: null })

  withTempSubmissionDir(dir => {
    const submission = validSubmission(dir)
    submission.extra = 'unexpected'
    writePlannedSubmission(dir, submission)
    const report = buildOwnerEvidenceSubmissionsReport({
      submissionDir: dir,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    assert.equal(report.allPassed, false, 'rejected wrapper should fail strict intake')
    assert.equal(report.submissionSummary.rejectedSubmissionCount, 1)
    const rejectedEntry = report.auditManifest.entries.find(item => item.classification === 'submission-rejected')
    assert(rejectedEntry, 'audit manifest should include rejected submission entry')
    assert.match(rejectedEntry.reason, /unknown top-level fields/)
    assert.equal(rejectedEntry.errorCount, 1)
    assert.equal(report.assertions.auditManifestCoversEveryScannedFile, true)
  })
  cases.push({ name: 'audit manifest records rejected submission reason', expectedErrorPattern: /unknown top-level fields/ })

  withTempSubmissionDir(dir => {
    writeFileSync(join(dir, 'not-json.json'), '{not-json\n', 'utf8')
    const report = buildOwnerEvidenceSubmissionsReport({
      submissionDir: dir,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    assert.equal(report.allPassed, false, 'parse error should fail strict intake')
    assert.equal(report.submissionSummary.parseErrorCount, 1)
    assert.equal(report.auditManifest.summary.parseErrorCount, 1)
    const parseEntry = report.auditManifest.entries.find(item => item.classification === 'parse-error')
    assert(parseEntry, 'audit manifest should include parse-error entry')
    assert.equal(parseEntry.file.endsWith('not-json.json'), true)
    assert.equal(isSha256(parseEntry.sha256), true)
    assert.match(parseEntry.reason, /JSON/)
  })
  cases.push({ name: 'audit manifest records parse error file hash and reason', expectedErrorPattern: /JSON/ })

  assert.throws(
    () => buildOwnerEvidenceTemplate('R9-ACTION-UNKNOWN'),
    /Unknown owner action/
  )
  cases.push({ name: 'template generation rejects unknown owner action', expectedErrorPattern: /Unknown owner action/ })

  assert.throws(
    () => buildOwnerEvidenceTemplate('R9-ACTION-TASKMGR-SIDE-BY-SIDE-RECORDING', 'p4-ai-accuracy-acceptance'),
    /is not valid/
  )
  cases.push({ name: 'template generation rejects action and evidence-kind mismatch', expectedErrorPattern: /is not valid/ })

  assert.throws(
    () => ownerActionTemplateRequests({ rawEvidenceKind: 'taskmgr-side-by-side-recording' }),
    /can only be used with one --owner-action/
  )
  cases.push({ name: 'template generation rejects raw evidence kind without one owner action', expectedErrorPattern: /can only be used/ })

  withTempSubmissionDir(dir => {
    const template = validTemplate()
    template.templateOnly = false
    writeSubmission(dir, 'owner-evidence-template.json', template)
    const report = buildOwnerEvidenceSubmissionsReport({
      submissionDir: dir,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    assert.equal(report.allPassed, false, 'malformed template marker should fail the proof')
    assert.equal(report.submissionSummary.discoveredSubmissionCount, 0)
    assert.equal(report.submissionSummary.skippedTemplateFileCount, 0)
    assert.equal(report.submissionSummary.templateErrorCount, 1)
    assert(report.templateErrors.some(item => item.errors.some(error => /templateOnly must be true/.test(error))))
  })
  cases.push({ name: 'template marker must be explicit before skipping', expectedErrorPattern: /templateOnly must be true/ })

  withTempSubmissionDir(dir => {
    const template = validTemplate()
    template.submission.claim.productGateClosed = true
    writeSubmission(dir, 'owner-evidence-template.json', template)
    const report = buildOwnerEvidenceSubmissionsReport({
      submissionDir: dir,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    assert.equal(report.allPassed, false, 'template completion claim should fail the proof')
    assert.equal(report.submissionSummary.templateErrorCount, 1)
    assert(report.templateErrors.some(item => item.errors.some(error => /template\.submission\.claim\.productGateClosed must not be true/.test(error))))
  })
  cases.push({ name: 'template nested completion claim is rejected before skip', expectedErrorPattern: /productGateClosed must not be true/ })

  cases.push(selfTestCase('unknown top-level field is rejected', submission => {
    submission.extra = 'unexpected'
  }, /unknown top-level fields/))

  cases.push(selfTestCase('gate-specific wrapper field is rejected', submission => {
    submission.gateSpecific = {
      observedProcessCount: 1000,
      taskManagerVisible: true
    }
  }, /unknown top-level fields/))

  cases.push(selfTestCase('template reviewGuidance field is rejected on real submission wrapper', submission => {
    submission.reviewGuidance = reviewGuidanceForKind('R9-ACTION-TASKMGR-SIDE-BY-SIDE-RECORDING', 'taskmgr-side-by-side-recording')
  }, /unknown top-level fields/))

  cases.push(selfTestCase('unresolved wrapper template placeholder is rejected', submission => {
    submission.submittedBy = '<operator or reviewer>'
  }, /submission wrapper\.submittedBy must not contain an unresolved template placeholder value/))

  cases.push(selfTestCase('raw evidence sha mismatch is rejected', submission => {
    submission.rawEvidenceSha256 = '0'.repeat(64)
  }, /rawEvidenceSha256 must match/))

  cases.push(selfTestCase('raw evidence size mismatch is rejected', submission => {
    submission.rawEvidenceSizeBytes += 1
  }, /rawEvidenceSizeBytes must match/))

  cases.push(selfTestCase('raw evidence mtime mismatch is rejected', submission => {
    submission.rawEvidenceMtime = '2000-01-01T00:00:00.000Z'
  }, /rawEvidenceMtime must match/))

  cases.push(selfTestCase('submission submittedAt after report generation is rejected', submission => {
    submission.submittedAt = '2026-06-08T00:00:01.001Z'
  }, /submittedAt must not be later than report generatedAt/))

  cases.push(selfTestCase('raw evidence file mtime after submission is rejected', (submission, dir) => {
    const rawPath = resolve(dir, submission.rawEvidencePath)
    const mtime = new Date('2026-06-08T00:00:02.001Z')
    utimesSync(rawPath, mtime, mtime)
    refreshRawEvidenceMetadata(submission, dir)
  }, /raw evidence file mtime must not be later than submission submittedAt/))

  cases.push(selfTestCase('bound artifact mtime after submission is rejected', (submission, dir) => {
    const artifactPath = join(dir, 'taskmgr-side-by-side-recording.png')
    const mtime = new Date('2026-06-08T00:00:02.001Z')
    utimesSync(artifactPath, mtime, mtime)
    const artifactStat = statSync(artifactPath)
    rewriteRawEvidenceJson(submission, dir, rawEvidence => {
      rawEvidence.observations.recordingArtifact.mtime = artifactStat.mtime.toISOString()
    })
  }, /recordingArtifact\.mtime must not be later than submission submittedAt/))

  cases.push(selfTestCase('missing raw evidence file is rejected', (submission, dir) => {
    rmSync(resolve(dir, submission.rawEvidencePath), { force: true })
  }, /raw evidence file must exist/))

  cases.push(selfTestCase('raw evidence file symbolic link is rejected', (submission, dir) => {
    const rawPath = resolve(dir, submission.rawEvidencePath)
    const targetPath = join(dir, 'taskmgr-side-by-side-raw-evidence-target.json')
    const rawContent = readFileSync(rawPath, 'utf8')
    const rawStat = statSync(rawPath)
    writeFileSync(targetPath, rawContent, 'utf8')
    utimesSync(targetPath, rawStat.mtime, rawStat.mtime)
    rmSync(rawPath, { force: true })
    symlinkSync(targetPath, rawPath, 'file')
    refreshRawEvidenceMetadata(submission, dir)
  }, /raw evidence path must point to a regular file, not a symbolic link/))

  cases.push(selfTestCase('raw evidence file hard link is rejected', (submission, dir) => {
    const rawPath = resolve(dir, submission.rawEvidencePath)
    const targetPath = join(dir, 'taskmgr-side-by-side-raw-evidence-hardlink-target.json')
    const rawContent = readFileSync(rawPath, 'utf8')
    const rawStat = statSync(rawPath)
    writeFileSync(targetPath, rawContent, 'utf8')
    utimesSync(targetPath, rawStat.mtime, rawStat.mtime)
    rmSync(rawPath, { force: true })
    linkSync(targetPath, rawPath)
    refreshRawEvidenceMetadata(submission, dir)
  }, /raw evidence path must point to a single-link file, not a hard link/))

  cases.push(selfTestCase('raw evidence must be valid JSON', (submission, dir) => {
    const rawPath = resolve(dir, submission.rawEvidencePath)
    writeFileSync(rawPath, 'not-json\n', 'utf8')
    refreshRawEvidenceMetadata(submission, dir)
  }, /raw evidence file must be valid JSON/))

  cases.push(selfTestCase('raw evidence schema mismatch is rejected', (submission, dir) => {
    rewriteRawEvidenceJson(submission, dir, rawEvidence => {
      rawEvidence.schemaVersion = 'wrong-schema'
    })
  }, /raw evidence schemaVersion must be/))

  cases.push(selfTestCase('raw evidence owner action mismatch is rejected', (submission, dir) => {
    rewriteRawEvidenceJson(submission, dir, rawEvidence => {
      rawEvidence.ownerActionId = 'R9-ACTION-ADMIN-ZERO-EGRESS-CAPTURE'
    })
  }, /raw evidence ownerActionId must match/))

  cases.push(selfTestCase('raw evidence gate mismatch is rejected', (submission, dir) => {
    rewriteRawEvidenceJson(submission, dir, rawEvidence => {
      rawEvidence.gateId = 'ASSERT_NO_TELEMETRY'
    })
  }, /raw evidence gateId must match/))

  cases.push(selfTestCase('raw evidence command mismatch is rejected', (submission, dir) => {
    rewriteRawEvidenceJson(submission, dir, rawEvidence => {
      rawEvidence.command = 'different capture command'
    })
  }, /raw evidence command must match/))

  cases.push(selfTestCase('raw evidence capturedAt after submission is rejected', (submission, dir) => {
    rewriteRawEvidenceJson(submission, dir, rawEvidence => {
      rawEvidence.capturedAt = '2026-06-08T00:00:02.001Z'
    })
  }, /raw evidence capturedAt must not be later than submission submittedAt/))

  cases.push(selfTestCase('raw evidence unknown top-level field is rejected', (submission, dir) => {
    rewriteRawEvidenceJson(submission, dir, rawEvidence => {
      rawEvidence.productGateClosed = true
    })
  }, /unknown raw evidence fields/))

  cases.push(selfTestCase('template reviewGuidance field is rejected on real raw evidence file', (submission, dir) => {
    rewriteRawEvidenceJson(submission, dir, rawEvidence => {
      rawEvidence.reviewGuidance = reviewGuidanceForKind('R9-ACTION-TASKMGR-SIDE-BY-SIDE-RECORDING', 'taskmgr-side-by-side-recording')
    })
  }, /unknown raw evidence fields/))

  cases.push(selfTestCase('unresolved raw evidence summary placeholder is rejected', (submission, dir) => {
    rewriteRawEvidenceJson(submission, dir, rawEvidence => {
      rawEvidence.summary = '<non-empty raw evidence summary>'
    })
  }, /raw evidence\.summary must not contain an unresolved template placeholder value/))

  cases.push(selfTestCase('unresolved raw evidence observation placeholder is rejected', (submission, dir) => {
    rewriteRawEvidenceJson(submission, dir, rawEvidence => {
      rawEvidence.observations.recordingReference = '<real recordingReference value>'
    })
  }, /raw evidence\.observations\.recordingReference must not contain an unresolved template placeholder value/))

  cases.push(selfTestCase('raw evidence action-specific observation is required', (submission, dir) => {
    rewriteRawEvidenceJson(submission, dir, rawEvidence => {
      delete rawEvidence.observations.recordingReference
    })
  }, /raw evidence observations\.recordingReference must be present/))

  cases.push(selfTestCase('Task Manager recording artifact metadata is required', (submission, dir) => {
    rewriteRawEvidenceJson(submission, dir, rawEvidence => {
      delete rawEvidence.observations.recordingArtifact
    })
  }, /raw evidence observations\.recordingArtifact must be present/))

  cases.push(selfTestCaseForAction('zero-egress command, observations, and capture artifact semantics are strict', 'R9-ACTION-ADMIN-ZERO-EGRESS-CAPTURE', 'zero-egress-capture-report', (submission, dir) => {
    submission.command = 'custom zero-egress command'
    rewriteRawEvidenceJson(submission, dir, rawEvidence => {
      rawEvidence.command = submission.command
      rawEvidence.observations.packetSummary.nonLoopbackEndpointCount = 1
    })
    rewriteBoundCollectorArtifact(submission, dir, 'captureArtifact', report => {
      report.blocked = true
      report.preflight.administrator.isAdministrator = false
      report.target.exitCode = 1
      report.processNetwork.nonLoopbackEndpointCount = 1
      report.processEtw.passed = false
      report.processEtw.positiveControl.passed = false
      report.processEtw.positiveControl.trace.eventCount = 0
      report.processEtw.positiveControl.trace.nonLoopbackEventCount = 0
      report.processEtw.processTree.stable = false
    })
  }, [
    /exact zero-egress capture command/,
    /zero-egress observations must record/,
    /captureArtifact must be a passing devhub-zero-egress-capture-v1/,
    /captureArtifact must prove a live stable target tree/
  ]))

  cases.push(selfTestCaseForAction('zero-egress capture requires the root target in the final sample', 'R9-ACTION-ADMIN-ZERO-EGRESS-CAPTURE', 'zero-egress-capture-report', (submission, dir) => {
    rewriteBoundCollectorArtifact(submission, dir, 'captureArtifact', report => {
      report.target.aliveAtEnd = false
      report.processNetworkSamples.at(-1).processIds = [report.target.pid + 1]
    })
  }, /captureArtifact must prove a live stable target tree/))

  cases.push(selfTestCaseForAction('zero-egress capture rejects WFP-attributed target egress even when diagnostic ETW remains zero', 'R9-ACTION-ADMIN-ZERO-EGRESS-CAPTURE', 'zero-egress-capture-report', (submission, dir) => {
    rewriteBoundCollectorArtifact(submission, dir, 'captureArtifact', report => {
      report.processWfp.targetTrace.scannedEventCount = 1
      report.processWfp.targetTrace.pidMatchedEventCount = 1
      report.processWfp.targetTrace.eventCount = 1
      report.processWfp.targetTrace.outboundEventCount = 1
      report.processWfp.targetTrace.nonLoopbackOutboundEventCount = 1
      assert.equal(report.processEtw.targetTrace.nonLoopbackEventCount, 0)
    })
  }, /captureArtifact must prove a live stable target tree/))

  cases.push(selfTestCaseForAction('zero-egress capture rejects an unrestored WFP audit policy', 'R9-ACTION-ADMIN-ZERO-EGRESS-CAPTURE', 'zero-egress-capture-report', (submission, dir) => {
    rewriteBoundCollectorArtifact(submission, dir, 'captureArtifact', report => {
      report.wfpAuditPolicy.restoreVerified = false
    })
  }, /captureArtifact must prove a live stable target tree/))

  cases.push(selfTestCaseForAction('zero-egress capture artifact metadata is required', 'R9-ACTION-ADMIN-ZERO-EGRESS-CAPTURE', 'zero-egress-capture-report', (submission, dir) => {
    rewriteRawEvidenceJson(submission, dir, rawEvidence => {
      delete rawEvidence.observations.captureArtifact
    })
  }, /raw evidence observations\.captureArtifact must be present/))

  cases.push(selfTestCaseForAction('zero-egress capture artifact hash must match disk', 'R9-ACTION-ADMIN-ZERO-EGRESS-CAPTURE', 'zero-egress-capture-report', (submission, dir) => {
    rewriteRawEvidenceJson(submission, dir, rawEvidence => {
      rawEvidence.observations.captureArtifact.sha256 = '1'.repeat(64)
    })
  }, /captureArtifact\.sha256 must match the capture artifact file/))

  cases.push(selfTestCaseForAction('zero-egress capture artifact must be non-empty', 'R9-ACTION-ADMIN-ZERO-EGRESS-CAPTURE', 'zero-egress-capture-report', (submission, dir) => {
    rewriteBoundArtifactAsEmpty(submission, dir, 'captureArtifact')
  }, /captureArtifact\.sizeBytes must be between 1 and/))

  const boundArtifactSelfTestCases = [
    {
      label: 'Claude direct output artifact',
      ownerActionId: 'R9-ACTION-CLAUDE-COMPLETION-THEN-30MIN-ORACLE',
      rawEvidenceKind: 'claude-direct-completion',
      observationKey: 'outputArtifact',
      hashErrorPattern: /outputArtifact\.sha256 must match the Claude output artifact file/
    },
    {
      label: 'p4 oracle artifact',
      ownerActionId: 'R9-ACTION-CLAUDE-COMPLETION-THEN-30MIN-ORACLE',
      rawEvidenceKind: 'p4-ai-accuracy-acceptance',
      observationKey: 'oracleArtifact',
      hashErrorPattern: /oracleArtifact\.sha256 must match the p4 oracle artifact file/
    },
    {
      label: 'AI CLI live matrix artifact',
      ownerActionId: 'R9-ACTION-AI-CLI-120S-LIVE-MATRIX',
      rawEvidenceKind: 'ai-cli-120s-live-matrix',
      observationKey: 'matrixArtifact',
      hashErrorPattern: /matrixArtifact\.sha256 must match the AI CLI live matrix artifact file/
    },
    {
      label: 'auth-backed progress artifact',
      ownerActionId: 'R9-ACTION-AUTH-BACKED-30S-CONTENT-PROGRESS',
      rawEvidenceKind: 'auth-backed-content-progress',
      observationKey: 'progressArtifact',
      hashErrorPattern: /progressArtifact\.sha256 must match the auth-backed progress artifact file/
    },
    {
      label: 'WT ConPTY matrix artifact',
      ownerActionId: 'R9-ACTION-WT-CONPTY-CROSS-VERSION-MATRIX',
      rawEvidenceKind: 'wt-conpty-cross-version-matrix',
      observationKey: 'conptyMatrixArtifact',
      hashErrorPattern: /conptyMatrixArtifact\.sha256 must match the ConPTY matrix artifact file/
    },
    {
      label: 'PDH host artifact',
      ownerActionId: 'R9-ACTION-PDH-NATURALLY-AFFECTED-HOST',
      rawEvidenceKind: 'pdh-naturally-affected-host',
      observationKey: 'hostArtifact',
      hashErrorPattern: /hostArtifact\.sha256 must match the PDH host artifact file/
    }
  ]

  const boundArtifactLinkSelfTestCases = [
    {
      label: 'zero-egress capture artifact',
      ownerActionId: 'R9-ACTION-ADMIN-ZERO-EGRESS-CAPTURE',
      rawEvidenceKind: 'zero-egress-capture-report',
      observationKey: 'captureArtifact'
    },
    ...boundArtifactSelfTestCases
  ]

  for (const item of boundArtifactSelfTestCases) {
    cases.push(selfTestCaseForAction(`${item.label} metadata is required`, item.ownerActionId, item.rawEvidenceKind, (submission, dir) => {
      rewriteRawEvidenceJson(submission, dir, rawEvidence => {
        delete rawEvidence.observations[item.observationKey]
      })
    }, new RegExp(`raw evidence observations\\.${item.observationKey} must be present`)))

    cases.push(selfTestCaseForAction(`${item.label} hash must match disk`, item.ownerActionId, item.rawEvidenceKind, (submission, dir) => {
      rewriteRawEvidenceJson(submission, dir, rawEvidence => {
        rawEvidence.observations[item.observationKey].sha256 = '1'.repeat(64)
      })
    }, item.hashErrorPattern))

    cases.push(selfTestCaseForAction(`${item.label} must be non-empty`, item.ownerActionId, item.rawEvidenceKind, (submission, dir) => {
      rewriteBoundArtifactAsEmpty(submission, dir, item.observationKey)
    }, new RegExp(`${item.observationKey}\\.sizeBytes must be between 1 and`, 'u')))
  }

  for (const item of boundArtifactLinkSelfTestCases) {
    cases.push(selfTestCaseForAction(`${item.label} symbolic link is rejected`, item.ownerActionId, item.rawEvidenceKind, (submission, dir) => {
      rewriteBoundArtifactAsLink(submission, dir, item.observationKey, 'symbolic-link')
    }, new RegExp(`${item.observationKey}\\.path must point to a regular file, not a symbolic link`, 'u')))

    cases.push(selfTestCaseForAction(`${item.label} hard link is rejected`, item.ownerActionId, item.rawEvidenceKind, (submission, dir) => {
      rewriteBoundArtifactAsLink(submission, dir, item.observationKey, 'hard-link')
    }, new RegExp(`${item.observationKey}\\.path must point to a single-link file, not a hard link`, 'u')))
  }

  cases.push(selfTestCaseForAction('Claude direct completion command and structured artifact are required', 'R9-ACTION-CLAUDE-COMPLETION-THEN-30MIN-ORACLE', 'claude-direct-completion', (submission, dir) => {
    submission.command = 'custom Claude completion command'
    rewriteRawEvidenceJson(submission, dir, rawEvidence => {
      rawEvidence.command = submission.command
      rawEvidence.observations.completionObserved = false
      rawEvidence.observations.cliDescriptor = 'unbound descriptor'
      rawEvidence.observations.outputReference = 'unbound output'
    })
    rewriteBoundCollectorArtifact(submission, dir, 'outputArtifact', report => {
      report.completionReady = false
      report.blocked = true
      report.directSmoke.tokenObserved = false
      report.directSmoke.stdout = ''
    })
  }, /bound outputArtifact must be a passing devhub-claude-completion-readiness-v1/))

  cases.push(selfTestCaseForAction('p4 oracle command, identity, and structured acceptance body are required', 'R9-ACTION-CLAUDE-COMPLETION-THEN-30MIN-ORACLE', 'p4-ai-accuracy-acceptance', (submission, dir) => {
    submission.command = `${P4_AI_ACCURACY_ACCEPTANCE_COMMAND} -- --allow-short`
    rewriteRawEvidenceJson(submission, dir, rawEvidence => {
      rawEvidence.command = submission.command
      rawEvidence.observations.oracleDurationMinutes = 29
    })
    rewriteBoundCollectorArtifact(submission, dir, 'oracleArtifact', report => {
      report.schemaVersion = 'wrong-schema'
      report.allowShort = true
      report.samples = [report.samples[0], report.samples.at(-1)]
      report.summary.sampleCount = report.samples.length
    })
  }, [
    /raw evidence p4 observations must use the canonical bench:p4\.2-b:acceptance command/,
    /bound oracleArtifact must be a non-short devhub-p4-ai-accuracy-acceptance-v1/,
    /bound oracleArtifact must contain exactly eight passing P4 checks/
  ]))

  cases.push(selfTestCaseForAction('AI CLI live matrix semantic duration and tools are required', 'R9-ACTION-AI-CLI-120S-LIVE-MATRIX', 'ai-cli-120s-live-matrix', (submission, dir) => {
    rewriteRawEvidenceJson(submission, dir, rawEvidence => {
      rawEvidence.observations.tools = ['claude', 'gemini', 'codex']
      rawEvidence.observations.durationSeconds = 119
      rawEvidence.observations.falseCompleteObserved = true
    })
  }, /tools must include claude, gemini, codex, and antigravity/))

  cases.push(selfTestCaseForAction('AI CLI live matrix per-tool rows are required', 'R9-ACTION-AI-CLI-120S-LIVE-MATRIX', 'ai-cli-120s-live-matrix', (submission, dir) => {
    rewriteRawEvidenceJson(submission, dir, rawEvidence => {
      rawEvidence.observations.matrixRows = [
        { toolName: 'claude', durationSeconds: 120, falseCompleteObserved: false },
        { toolName: 'gemini', durationSeconds: 119, falseCompleteObserved: false },
        { toolName: 'codex', durationSeconds: 120, falseCompleteObserved: true }
      ]
    })
  }, /matrixRows must include claude, gemini, codex, and antigravity rows/))

  cases.push(selfTestCaseForAction('AI CLI live matrix collector rows must be temporally and semantically self-consistent', 'R9-ACTION-AI-CLI-120S-LIVE-MATRIX', 'ai-cli-120s-live-matrix', (submission, dir) => {
    rewriteBoundCollectorArtifact(submission, dir, 'matrixArtifact', report => {
      report.matrix.matrixRows[0].endedAt = '2026-06-08T00:00:01.000Z'
      report.matrix.matrixRows[0].strictCompletionMatchCount = 1
      report.matrix.matrixRows[0].suppressedCompletionMatchCount = 0
      report.matrix.matrixRows.push({ ...report.matrix.matrixRows[3] })
    })
  }, [
    /collector matrix must contain exactly four fail-closed tool rows and a matching >=120s summary/,
    /collector matrix rows must be temporally and semantically self-consistent/
  ]))

  cases.push(selfTestCaseForAction('AI CLI live matrix must keep the same real CLI child process alive for 120s', 'R9-ACTION-AI-CLI-120S-LIVE-MATRIX', 'ai-cli-120s-live-matrix', (submission, dir) => {
    rewriteBoundCollectorArtifact(submission, dir, 'matrixArtifact', report => {
      report.matrix.matrixRows[0].finalCliProcessIds = [99_999]
    })
  }, /collector matrix rows must be temporally and semantically self-consistent/))

  cases.push(selfTestAcceptedCaseForAction('AI CLI matrix packet is independent from an unrelated content-progress failure', 'R9-ACTION-AI-CLI-120S-LIVE-MATRIX', 'ai-cli-120s-live-matrix', (submission, dir) => {
    rewriteBoundCollectorArtifact(submission, dir, 'matrixArtifact', report => {
      report.allPassed = false
      report.contentProgress.passed = false
      report.contentProgress.details.passed = false
    })
  }))

  cases.push(selfTestCaseForAction('auth-backed content progress semantic timing is required', 'R9-ACTION-AUTH-BACKED-30S-CONTENT-PROGRESS', 'auth-backed-content-progress', (submission, dir) => {
    rewriteRawEvidenceJson(submission, dir, rawEvidence => {
      rawEvidence.observations.firstProgressWithinSeconds = 31
      rawEvidence.observations.contentProgressObserved = false
    })
  }, /firstProgressWithinSeconds must be between 0 and 30/))

  cases.push(selfTestCaseForAction('auth-backed content progress collector timing must wait for both content signal and non-echo token', 'R9-ACTION-AUTH-BACKED-30S-CONTENT-PROGRESS', 'auth-backed-content-progress', (submission, dir) => {
    rewriteBoundCollectorArtifact(submission, dir, 'progressArtifact', report => {
      report.contentProgress.details.firstProgressWithinSeconds = 1
      report.contentProgress.details.baselineContentProgressObserved = true
      report.contentProgress.firstProgressWithinSeconds = 1
      report.contentProgress.baselineContentProgressObserved = true
    })
  }, [
    /collector progress must pass with non-echo output and zero read\/parser\/auth errors/,
    /collector progress timing must equal the later content-signal and non-echo token observation/
  ]))

  cases.push(selfTestAcceptedCaseForAction('content-progress packet is independent from an unrelated live-matrix failure', 'R9-ACTION-AUTH-BACKED-30S-CONTENT-PROGRESS', 'auth-backed-content-progress', (submission, dir) => {
    rewriteBoundCollectorArtifact(submission, dir, 'progressArtifact', report => {
      report.allPassed = false
      report.matrix.passed = false
      report.matrix.matrixRows[0].passed = false
    })
  }))

  cases.push(selfTestCase('Task Manager recording semantic coverage and comparison result are required', (submission, dir) => {
    rewriteRawEvidenceJson(submission, dir, rawEvidence => {
      rawEvidence.observations.columnsCompared = ['pid', 'name']
      rawEvidence.observations.processCountCompared = 0
      rawEvidence.observations.systemTotalsCompared = ['cpu', 'memory']
      rawEvidence.observations.deepFieldsCompared = ['threadCount']
      rawEvidence.observations.cpuActivityObserved = false
      rawEvidence.observations.comparisonPassed = false
      rawEvidence.observations.toleranceNotes = ''
    })
  }, [/Task Manager visual coverage must include/, /Task Manager comparison must have/]))

  cases.push(selfTestCase('Task Manager recording artifact hash must match disk', (submission, dir) => {
    rewriteRawEvidenceJson(submission, dir, rawEvidence => {
      rawEvidence.observations.recordingArtifact.sha256 = '1'.repeat(64)
    })
  }, /recordingArtifact\.sha256 must match the recording artifact file/))

  cases.push(selfTestCase('Task Manager recording artifact must be recognized visual media', (submission, dir) => {
    const rawPath = resolve(dir, submission.rawEvidencePath)
    const rawEvidence = readJson(rawPath)
    const recordingArtifactPath = resolve(dirname(rawPath), rawEvidence.observations.recordingArtifact.path)
    const mtime = new Date('2026-06-08T00:00:00.000Z')
    writeFileSync(recordingArtifactPath, 'plain text pretending to be a screenshot\n', 'utf8')
    utimesSync(recordingArtifactPath, mtime, mtime)
    const stat = statSync(recordingArtifactPath)
    rewriteRawEvidenceJson(submission, dir, updatedRawEvidence => {
      updatedRawEvidence.observations.recordingArtifact.sha256 = sha256File(recordingArtifactPath)
      updatedRawEvidence.observations.recordingArtifact.sizeBytes = stat.size
      updatedRawEvidence.observations.recordingArtifact.mtime = stat.mtime.toISOString()
    })
  }, /recordingArtifact must be a recognized PNG, JPEG, MP4, or WebM file whose extension matches its bytes/))

  cases.push(selfTestCase('Task Manager recording artifact symbolic link is rejected', (submission, dir) => {
    const rawPath = resolve(dir, submission.rawEvidencePath)
    const rawEvidence = JSON.parse(readFileSync(rawPath, 'utf8'))
    const recordingArtifactPath = resolve(dirname(rawPath), rawEvidence.observations.recordingArtifact.path)
    const targetPath = join(dir, 'taskmgr-side-by-side-recording-target.txt')
    const targetMtime = new Date('2026-06-08T00:00:00.000Z')
    writeFileSync(targetPath, 'self-test recording artifact bytes\n', 'utf8')
    utimesSync(targetPath, targetMtime, targetMtime)
    rmSync(recordingArtifactPath, { force: true })
    symlinkSync(targetPath, recordingArtifactPath, 'file')
    const targetStat = statSync(targetPath)
    rewriteRawEvidenceJson(submission, dir, updatedRawEvidence => {
      updatedRawEvidence.observations.recordingArtifact.sha256 = sha256File(targetPath)
      updatedRawEvidence.observations.recordingArtifact.sizeBytes = targetStat.size
      updatedRawEvidence.observations.recordingArtifact.mtime = targetStat.mtime.toISOString()
    })
  }, /recordingArtifact\.path must point to a regular file, not a symbolic link/))

  cases.push(selfTestCase('Task Manager recording artifact hard link is rejected', (submission, dir) => {
    const rawPath = resolve(dir, submission.rawEvidencePath)
    const rawEvidence = JSON.parse(readFileSync(rawPath, 'utf8'))
    const recordingArtifactPath = resolve(dirname(rawPath), rawEvidence.observations.recordingArtifact.path)
    const targetPath = join(dir, 'taskmgr-side-by-side-recording-hardlink-target.txt')
    const targetMtime = new Date('2026-06-08T00:00:00.000Z')
    writeFileSync(targetPath, 'self-test recording artifact bytes\n', 'utf8')
    utimesSync(targetPath, targetMtime, targetMtime)
    rmSync(recordingArtifactPath, { force: true })
    linkSync(targetPath, recordingArtifactPath)
    const targetStat = statSync(targetPath)
    rewriteRawEvidenceJson(submission, dir, updatedRawEvidence => {
      updatedRawEvidence.observations.recordingArtifact.sha256 = sha256File(targetPath)
      updatedRawEvidence.observations.recordingArtifact.sizeBytes = targetStat.size
      updatedRawEvidence.observations.recordingArtifact.mtime = targetStat.mtime.toISOString()
    })
  }, /recordingArtifact\.path must point to a single-link file, not a hard link/))

  cases.push(selfTestCase('Task Manager recording artifact absolute path is rejected', (submission, dir) => {
    const rawPath = resolve(dir, submission.rawEvidencePath)
    const rawEvidence = JSON.parse(readFileSync(rawPath, 'utf8'))
    const recordingArtifactPath = resolve(dirname(rawPath), rawEvidence.observations.recordingArtifact.path)
    rewriteRawEvidenceJson(submission, dir, updatedRawEvidence => {
      updatedRawEvidence.observations.recordingArtifact.path = recordingArtifactPath
    })
  }, /recordingArtifact\.path must be relative to the raw evidence file/))

  cases.push(selfTestCase('Task Manager recording artifact parent traversal path is rejected', (submission, dir) => {
    rewriteRawEvidenceJson(submission, dir, rawEvidence => {
      rawEvidence.observations.recordingArtifact.path = `nested/../${rawEvidence.observations.recordingArtifact.path}`
    })
  }, /recordingArtifact\.path must be a portable relative artifact path without backslashes, empty segments, \., \.\., Windows reserved characters/))

  cases.push(selfTestCase('Task Manager recording artifact backslash path is rejected', (submission, dir) => {
    rewriteRawEvidenceJson(submission, dir, rawEvidence => {
      rawEvidence.observations.recordingArtifact.path = `.\\${rawEvidence.observations.recordingArtifact.path}`
    })
  }, /recordingArtifact\.path must be a portable relative artifact path without backslashes, empty segments, \., \.\., Windows reserved characters/))

  cases.push(selfTestCase('Task Manager recording artifact ADS-style colon path is rejected', (submission, dir) => {
    rewriteRawEvidenceJson(submission, dir, rawEvidence => {
      rawEvidence.observations.recordingArtifact.path = `${rawEvidence.observations.recordingArtifact.path}:ads`
    })
  }, /recordingArtifact\.path must be a portable relative artifact path without backslashes, empty segments, \., \.\., Windows reserved characters/))

  cases.push(selfTestCase('Task Manager recording artifact Windows reserved device path is rejected', (submission, dir) => {
    rewriteRawEvidenceJson(submission, dir, rawEvidence => {
      rawEvidence.observations.recordingArtifact.path = 'aux.mp4'
    })
  }, /recordingArtifact\.path must be a portable relative artifact path without backslashes, empty segments, \., \.\., Windows reserved characters/))

  cases.push(selfTestCase('Task Manager recording artifact cannot point to raw evidence JSON', (submission, dir) => {
    rewriteRawEvidenceJson(submission, dir, rawEvidence => {
      rawEvidence.observations.recordingArtifact = {
        path: basename(submission.rawEvidencePath),
        sha256: '0'.repeat(64),
        sizeBytes: 1,
        mtime: '2026-06-08T00:00:00.000Z'
      }
    })
  }, /recordingArtifact\.path must point to a distinct evidence artifact, not the raw evidence JSON file/))

  cases.push(selfTestCase('Task Manager recording artifact cannot point to submission wrapper JSON', (submission, dir) => {
    const plannedFileName = plannedSubmissionWrapperFileNameForSubmission(submission)
    assert(typeof plannedFileName === 'string', 'planned submission wrapper filename must be available')
    rewriteRawEvidenceJson(submission, dir, rawEvidence => {
      rawEvidence.observations.recordingArtifact = {
        path: plannedFileName,
        sha256: '0'.repeat(64),
        sizeBytes: 1,
        mtime: '2026-06-08T00:00:00.000Z'
      }
    })
  }, /recordingArtifact\.path must point to a distinct evidence artifact, not the submission wrapper JSON file/))

  cases.push(selfTestCaseForAction('WT ConPTY semantic multi-host matrix is required', 'R9-ACTION-WT-CONPTY-CROSS-VERSION-MATRIX', 'wt-conpty-cross-version-matrix', (submission, dir) => {
    rewriteRawEvidenceJson(submission, dir, rawEvidence => {
      rawEvidence.observations.hosts = ['win11-current']
      rawEvidence.observations.windowsTerminalVersions = ['1.22.0']
      rawEvidence.observations.conptyReadWritePassed = false
    })
    rewriteBoundCollectorArtifact(submission, dir, 'conptyMatrixArtifact', report => {
      report.sourceHostReports = report.sourceHostReports.slice(0, 1)
      report.matrix.rows = report.matrix.rows.slice(0, 1)
      report.matrix.hosts = report.matrix.hosts.slice(0, 1)
      report.matrix.windowsTerminalVersions = report.matrix.windowsTerminalVersions.slice(0, 1)
      report.matrix.conptyReadWritePassed = false
      report.matrix.passed = false
    })
  }, [
    /hosts must include at least 2 hosts/,
    /bound conptyMatrixArtifact must cover at least two distinct stable hosts/
  ]))

  cases.push(selfTestCaseForAction('WT ConPTY runtime capability and pid semantics are required', 'R9-ACTION-WT-CONPTY-CROSS-VERSION-MATRIX', 'wt-conpty-cross-version-matrix', (submission, dir) => {
    rewriteRawEvidenceJson(submission, dir, rawEvidence => {
      rawEvidence.observations.windowsBuilds = ['26100']
      rawEvidence.observations.conptyApiAvailable = false
      rawEvidence.observations.attachablePidResolved = false
      rawEvidence.observations.terminalPidDistinctFromAttachablePid = false
    })
    rewriteBoundCollectorArtifact(submission, dir, 'conptyMatrixArtifact', report => {
      report.schemaVersion = 'devhub-r9-wt-conpty-cross-version-matrix-corrupt-v1'
      report.matrix.rows[0].conptyApiAvailable = false
      report.matrix.rows[0].attachablePid = report.matrix.rows[0].terminalPid
      report.matrix.rows[0].terminalPidDistinctFromAttachablePid = false
    })
  }, [
    /windowsBuilds must include at least 2 builds/,
    /ConPTY capability, attachable pid, distinct pid, and read\/write booleans must all be true/,
    /bound conptyMatrixArtifact must be a non-closing devhub-r9-wt-conpty-cross-version-matrix-v1 report/,
    /every bound conptyMatrixArtifact row must bind a passing host report/
  ]))

  cases.push(selfTestCaseForAction('PDH naturally affected host semantic fallback is required', 'R9-ACTION-PDH-NATURALLY-AFFECTED-HOST', 'pdh-naturally-affected-host', (submission, dir) => {
    rewriteRawEvidenceJson(submission, dir, rawEvidence => {
      rawEvidence.observations.primaryCollectorFailureObserved = false
      rawEvidence.observations.pdhFallbackObserved = false
    })
    rewriteBoundCollectorArtifact(submission, dir, 'hostArtifact', report => {
      report.primaryCollector.failureObserved = false
      report.fallback.pdhFallbackObserved = false
      report.outcome = 'host-not-naturally-affected'
      report.qualifiesForOwnerEvidence = false
    })
  }, [
    /primaryCollectorFailureObserved and pdhFallbackObserved must both be true/,
    /bound hostArtifact must be a qualifying devhub-r9-pdh-natural-host-probe-v1 report/
  ]))

  cases.push(selfTestCase('raw evidence observation guard key is rejected', (submission, dir) => {
    rewriteRawEvidenceJson(submission, dir, rawEvidence => {
      rawEvidence.observations.productGateClosed = true
    })
  }, /raw evidence observations\.productGateClosed must not appear/))

  cases.push(selfTestCase('raw evidence observation completion text is rejected', (submission, dir) => {
    rewriteRawEvidenceJson(submission, dir, rawEvidence => {
      rawEvidence.observations.operatorNote = 'readyToClaimR9Complete=true after review'
    })
  }, /raw evidence observations\.operatorNote must not assert completion/))

  cases.push(selfTestCase('raw evidence observation completion narrative is rejected', (submission, dir) => {
    rewriteRawEvidenceJson(submission, dir, rawEvidence => {
      rawEvidence.observations.operatorNote = 'R9 is complete after review'
    })
  }, /raw evidence observations\.operatorNote must not assert completion/))

  cases.push(selfTestCase('raw evidence product closure text is rejected', (submission, dir) => {
    rewriteRawEvidenceJson(submission, dir, rawEvidence => {
      rawEvidence.summary = 'productGateClosed=true after review'
    })
  }, /raw evidence text must not assert product gate closure/))

  cases.push(selfTestCase('raw evidence completion narrative is rejected', (submission, dir) => {
    rewriteRawEvidenceJson(submission, dir, rawEvidence => {
      rawEvidence.summary = 'product gate is closed after review'
    })
  }, /raw evidence text must not assert completion/))

  cases.push(selfTestCase('owner action and gate mismatch is rejected', submission => {
    submission.ownerActionId = 'R9-ACTION-ADMIN-ZERO-EGRESS-CAPTURE'
  }, /gateId must be ASSERT_NO_TELEMETRY/))

  cases.push(selfTestCase('required environment consent is rejected when absent', submission => {
    submission.ownerActionId = 'R9-ACTION-AI-CLI-120S-LIVE-MATRIX'
    submission.gateId = 'ASSERT_NO_STARTUP_FALSE_COMPLETE'
    submission.rawEvidenceKind = 'ai-cli-120s-live-matrix'
    submission.environment.visibleTerminalAuthorized = false
    submission.environment.authBackedCli = false
  }, /environment\.visibleTerminalAuthorized must be true/))

  cases.push(selfTestCase('wrapper completion claim is rejected', submission => {
    submission.claim.productGateClosed = true
  }, /claim\.productGateClosed must not be true/))

  cases.push(selfTestCase('claim text completion assertion is rejected', submission => {
    submission.claim.summary = 'complete=true after operator review'
  }, /claim text must not assert completion/))

  cases.push(selfTestCase('claim text completion narrative is rejected', submission => {
    submission.claim.summary = 'R9 is complete after operator review'
  }, /claim text must not assert completion/))

  cases.push(selfTestCase('unknown environment field is rejected', submission => {
    submission.environment.secretToken = 'must-not-pass'
  }, /unknown environment fields/))

  cases.push(selfTestCase('environment notes secret-like value is rejected', submission => {
    submission.environment.notes = 'operator copied Authorization: Bearer abcdefghijklmnopqrstuvwxyz123456 by mistake'
  }, /submission wrapper\.environment\.notes must not contain secret-like values/))

  cases.push(selfTestCase('environment commit must be a full current revision hash', submission => {
    submission.environment.devhubCommit = 'short-sha'
  }, /environment\.devhubCommit must be a full lowercase 40-character git commit hash/))

  cases.push(selfTestCase('environment branch must match current branch', submission => {
    submission.environment.devhubBranch = 'r9/stale-branch'
  }, /environment\.devhubBranch must match current branch/))

  cases.push(selfTestCase('environment commit must match current HEAD', submission => {
    submission.environment.devhubCommit = '0'.repeat(40)
  }, /environment\.devhubCommit must match current HEAD/))
  cases.push(selfTestCase('environment source manifest must match the current controlled source tree', submission => {
    submission.environment.devhubSourceManifestSha256 = '0'.repeat(64)
  }, /environment\.devhubSourceManifestSha256 must match the current controlled source manifest/))

  cases.push(selfTestCase('unknown claim field is rejected', submission => {
    submission.claim.extraDecision = 'must-not-pass'
  }, /unknown claim fields/))

  cases.push(selfTestCase('claim summary is required', submission => {
    submission.claim.summary = ''
  }, /claim\.summary must be a non-empty string/))

  withTempSubmissionDir(dir => {
    const matrixSubmission = validSubmissionForAction(
      dir,
      'R9-ACTION-AI-CLI-120S-LIVE-MATRIX',
      'ai-cli-120s-live-matrix'
    )
    const progressSubmission = validSubmissionForAction(
      dir,
      'R9-ACTION-AUTH-BACKED-30S-CONTENT-PROGRESS',
      'auth-backed-content-progress'
    )
    const matrixRawEvidence = readJson(resolve(dir, matrixSubmission.rawEvidencePath))
    rewriteRawEvidenceJson(progressSubmission, dir, rawEvidence => {
      rawEvidence.observations.progressArtifact = {
        ...matrixRawEvidence.observations.matrixArtifact
      }
    })
    const progressRawEvidencePath = resolve(dir, progressSubmission.rawEvidencePath)
    const evidenceMtime = new Date('2026-06-08T00:00:00.000Z')
    utimesSync(progressRawEvidencePath, evidenceMtime, evidenceMtime)
    refreshRawEvidenceMetadata(progressSubmission, dir)
    writePlannedSubmission(dir, matrixSubmission)
    writePlannedSubmission(dir, progressSubmission)

    const report = buildOwnerEvidenceSubmissionsReport({
      submissionDir: dir,
      generatedAt: new Date('2026-06-08T00:00:00.000Z')
    })
    const sharedArtifactErrors = report.submissions.flatMap(item => item.errors)
      .filter(error => /must not be shared across submission wrappers/u.test(error))
    assert.equal(report.allPassed, false, 'two wrappers must not share one bound evidence artifact file')
    const sharedArtifactDiagnostic = JSON.stringify(report.submissions.map(item => ({
      file: item.file,
      accepted: item.accepted,
      errors: item.errors
    })))
    assert.equal(report.submissionSummary.acceptedSubmissionCount, 1, sharedArtifactDiagnostic)
    assert.equal(report.submissionSummary.rejectedSubmissionCount, 1, sharedArtifactDiagnostic)
    assert.equal(sharedArtifactErrors.length, 1, sharedArtifactDiagnostic)
    cases.push({
      name: 'bound evidence artifact file must be packet-local across submissions',
      expectedErrorPattern: '/must not be shared across submission wrappers/'
    })
  })

  const summary = {
    caseCount: cases.length,
    failedCaseCount: 0,
    cases
  }
  if (!quiet) console.log('R9 owner evidence submissions self-test passed.')
  return summary
}

function main() {
  const args = parseArguments(process.argv.slice(2))
  try {
    if (args.selfTest) {
      runSelfTest()
      return
    }

    if (runTemplateGenerationMode(args)) return
  } catch (error) {
    console.error(`[DevHub][R9OwnerEvidenceSubmissions] ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  }

  const reportDir = join(artifactsDir, 'r9-owner-evidence-submissions')
  mkdirSync(reportDir, { recursive: true })
  const reportPath = args.reportPath ?? join(reportDir, `${timestampForFile()}-r9-owner-evidence-submissions.json`)
  const selfTest = runSelfTest({ quiet: true })
  const report = buildOwnerEvidenceSubmissionsReport({
    submissionDir: args.submissionDir,
    selfTest
  })
  const writeResult = writeJsonReport(reportPath, report)

  if (!report.allPassed) {
    const preservationNote = writeResult.preservedCanonical
      ? `; preserved canonical current incoming report at ${writeResult.canonicalPath}`
      : ''
    console.error(`[DevHub][R9OwnerEvidenceSubmissions] Proof failed: ${writeResult.reportPath}${preservationNote}`)
    console.error(JSON.stringify({
      submissionSummary: report.submissionSummary,
      parseErrors: report.parseErrors,
      templateErrors: report.templateErrors,
      rejected: report.submissions.filter(item => !item.accepted)
    }, null, 2))
    process.exit(1)
  }

  console.log(`[DevHub][R9OwnerEvidenceSubmissions] Proof complete: ${writeResult.reportPath}`)
  console.log(JSON.stringify({
    submissionSummary: report.submissionSummary,
    selfTest: {
      caseCount: report.selfTest.caseCount,
      failedCaseCount: report.selfTest.failedCaseCount
    }
  }, null, 2))
}

main()
