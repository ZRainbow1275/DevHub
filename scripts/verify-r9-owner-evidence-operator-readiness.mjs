import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const rootDir = resolve(__dirname, '..')
const artifactsDir = join(rootDir, 'artifacts')

const SCHEMA_VERSION = 'devhub-r9-owner-evidence-operator-readiness-v1'
const PROOF_KIND = 'r9-owner-evidence-operator-readiness'
const CURRENT_OPERATOR_READINESS_FINAL_FILE_NAME = '2026-06-09-r9-owner-evidence-operator-readiness-final.json'
const SUBMISSION_SCHEMA_VERSION = 'devhub-r9-owner-evidence-submission-v1'
const SUBMISSION_TEMPLATE_SCHEMA_VERSION = 'devhub-r9-owner-evidence-submission-template-v1'
const RAW_EVIDENCE_TEMPLATE_SCHEMA_VERSION = 'devhub-r9-owner-raw-evidence-template-v1'
const RAW_EVIDENCE_SCHEMA_VERSION = 'devhub-r9-owner-raw-evidence-v1'
const CLOSURE_REVIEW_DECISION_SCHEMA_VERSION = 'devhub-r9-owner-evidence-closure-review-v1'
const OWNER_EVIDENCE_INCOMING_DIR = 'artifacts/r9-owner-evidence-submissions/incoming'
const R9_AI_LIVE_EVIDENCE_COMMAND = 'DEVHUB_ALLOW_VISIBLE_TERMINAL_BENCH=1 DEVHUB_R9_AI_LIVE_EVIDENCE_BENCH=1 pnpm bench:r9-ai-live-evidence'
const FULL_GIT_COMMIT_RE = /^[a-f0-9]{40}$/
const PLANNED_SUBMISSION_FILE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9.-]*\.json$/

const CURRENT = {
  templatePackDir: 'artifacts/r9-owner-evidence-submissions/templates/2026-06-09-owner-evidence-template-pack-timestamp-contract',
  templatePackProof: 'artifacts/r9-owner-evidence-submissions/2026-06-09-r9-owner-evidence-submissions-template-pack-timestamp-contract-proof.json',
  currentIncomingOwnerEvidence: 'artifacts/r9-owner-evidence-submissions/2026-06-09-r9-owner-evidence-submissions-template-pack-current-incoming-refresh.json',
  readinessRefresh: 'artifacts/r9-open-gates-readiness/2026-06-09-r9-open-gates-readiness-open-gate-contract-sync-refresh.json',
  actionDossier: 'artifacts/r9-open-gate-action-dossier/2026-06-09-r9-open-gate-action-dossier-open-gate-contract-sync-final.json',
  completionAudit: 'artifacts/r9-completion-audit/2026-06-09-r9-completion-audit-open-gate-contract-sync-after-final-readiness.json',
  finalReadiness: 'artifacts/r9-open-gates-readiness/2026-06-09-r9-open-gates-readiness-open-gate-contract-sync-final.json'
}
const OWNER_EVIDENCE_SUBMISSION_VERIFIER_COMMAND = `pnpm verify:r9-owner-evidence-submissions -- --submission-dir ${OWNER_EVIDENCE_INCOMING_DIR} --report ${CURRENT.currentIncomingOwnerEvidence}`
const REQUIRED_REVIEW_CHECKLIST = [
  {
    id: 'submission-wrapper-strict-schema',
    description: 'Submission wrapper uses the strict owner-evidence schema with no unknown wrapper, environment, claim, or gateSpecific fields.'
  },
  {
    id: 'raw-evidence-hash-size-mtime-bound',
    description: 'Wrapper rawEvidenceSha256, rawEvidenceSizeBytes, and rawEvidenceMtime match the referenced raw evidence file.'
  },
  {
    id: 'raw-evidence-schema-and-observation-keys',
    description: 'Raw evidence uses the strict raw-evidence schema and carries every required observation key for each raw evidence kind.'
  },
  {
    id: 'timestamp-order-captured-submitted-mtime',
    description: 'Raw capturedAt, wrapper submittedAt, raw evidence mtime, and report generatedAt are ordered by the verifier contract.'
  },
  {
    id: 'current-revision-bound',
    description: 'Submission current revision branch and full commit match the current incoming owner-evidence artifact revision.'
  },
  {
    id: 'environment-flags-match-action',
    description: 'Administrator, visible-terminal, pnpm dev, auth-backed CLI, manual recording, and multihost flags match the owner action.'
  },
  {
    id: 'default-forbidden-commands-quarantined',
    description: 'Default-forbidden live/admin/manual commands remain quarantined and are not used as safe preflight or verifier commands.'
  },
  {
    id: 'no-completion-or-product-closure-claim',
    description: 'Wrapper, raw evidence, coverage row, and execution-pack row do not claim product gate closure or R9 completion.'
  },
  {
    id: 'rerun-current-submission-verifier',
    description: 'After adding evidence, rerun the current owner-evidence submission verifier command before any closure review.'
  },
  {
    id: 'independent-closure-review-decision-required',
    description: `Product gate closure requires a separate ${CLOSURE_REVIEW_DECISION_SCHEMA_VERSION} decision artifact after the current owner-evidence verifier passes; submission wrappers and raw evidence cannot close gates.`
  }
]
const REQUIRED_REVIEW_CHECKLIST_IDS = REQUIRED_REVIEW_CHECKLIST.map(item => item.id)
const SUBMISSION_PACKET_KIND = 'planned-owner-evidence-submission-packet'
const FORBIDDEN_COMMAND_POLICY = {
  defaultExecution: 'forbidden-until-explicit-owner-authorization',
  allowedWithoutOwnerAuthorization: ['safePreflightCommand', 'submissionVerifierCommand'],
  forbiddenCommandsMustNotBeSafePreflight: true,
  forbiddenCommandsMustNotBeSubmissionVerifier: true,
  statement: 'defaultForbiddenCommands document sensitive next-evidence steps only; this no-window runbook must not execute them or treat them as safe preflight evidence.'
}
const LIVE_AUTHORIZATION_COMMAND_TOKENS = [
  'DEVHUB_ALLOW_VISIBLE_TERMINAL_BENCH=1',
  'DEVHUB_R9_AI_LIVE_EVIDENCE_BENCH=1',
  'pnpm bench:r9-ai-live-evidence',
  '--open-terminal-ok',
  'pnpm dev',
  'pnpm check:zero-egress-capture',
  'pnpm bench:p4.2-b:acceptance',
  '<live matrix command>',
  '<auth-backed progress command>',
  'Manual recording',
  'naturally affected host'
]
const AI_CLI_LIVE_MATRIX_ROWS_RULE = 'raw evidence observations.matrixRows must include claude, gemini, codex, and antigravity rows with durationSeconds >= 120 and falseCompleteObserved=false'
const CLAUDE_DIRECT_COMPLETION_ARTIFACT_RULE = 'bound outputArtifact must be a passing devhub-claude-completion-readiness-v1 win32 report from the exact approved command with completionReady=true, blocked=false, and an observed DEVHUB_CLAUDE_DIRECT_OK direct smoke matching raw observations'
const P4_AI_ACCURACY_ACCEPTANCE_OBSERVATIONS_RULE = 'raw evidence p4 observations must use the canonical bench:p4.2-b:acceptance command and record oracleDurationMinutes >= 30, completionEventCount >= 1, and acceptancePassed=true matching the bound oracle'
const P4_AI_ACCURACY_ACCEPTANCE_IDENTITY_RULE = 'bound oracleArtifact must be a non-short devhub-p4-ai-accuracy-acceptance-v1 win32 BENCH-P4.2-b report with canonical aliases, 5s sampling, 6 expected completions, and a real >=30 minute run matching raw capturedAt'
const P4_AI_ACCURACY_ACCEPTANCE_BODY_RULE = 'bound oracleArtifact must contain exactly eight passing P4 checks, targeted DevHub basic-info evidence for at least two real P4 Claude processes, zero ingestion and missed events, bounded false positives and delay, strong confidence evidence, and internally consistent samples and summary matching raw observations'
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
const CLOSURE_REVIEW_REQUIRED_BINDINGS = [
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
const REQUIRED_RAW_SEMANTIC_RULES_BY_KIND = {
  'zero-egress-capture-report': [
    'raw evidence zero-egress observations must record captureDurationSeconds >= 60, appScoped=true, and packetSummary.nonLoopbackEndpointCount=0',
    'bound captureArtifact must be a passing devhub-zero-egress-capture-v1 app-scoped win32 report from pnpm dev with Administrator pktmon, netsh, tracerpt, auditpol, and Security-log preflight',
    'bound captureArtifact must prove a live stable target tree, authoritative zero non-loopback Security/WFP EventData-attributed outbound events, passing WFP positive and negative controls, diagnostic TCP/IP ETW integrity, restored audit policy, zero sampled non-loopback endpoints, and internally consistent pktmon counters',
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

function normalizeRelativePath(value) {
  return String(value ?? '').replace(/\\/g, '/')
}

function shouldAllowFinalReadinessRefreshBootstrap(reportPath) {
  return process.env.DEVHUB_R9_FINAL_READINESS_REFRESH_IN_PROGRESS === '1' &&
    normalizeRelativePath(reportPath).endsWith(`artifacts/r9-owner-evidence-operator-readiness/${CURRENT_OPERATOR_READINESS_FINAL_FILE_NAME}`)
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
    }
  }
]

const OPEN_GATE_IDS = CANONICAL_CONTRACT.map(item => item.gateId)
const OWNER_ACTION_IDS = CANONICAL_CONTRACT.map(item => item.ownerActionId)
const REQUIRED_RAW_EVIDENCE_KINDS = CANONICAL_CONTRACT.flatMap(item => item.requiredRawEvidenceKinds)
const REQUIRED_TEMPLATE_COUNT = REQUIRED_RAW_EVIDENCE_KINDS.length
const REQUIRED_ACTION_DEFAULT_FORBIDDEN_COMMANDS = Object.freeze(new Map([
  ['R9-ACTION-ADMIN-ZERO-EGRESS-CAPTURE', Object.freeze(['pnpm dev', 'pnpm check:zero-egress-capture'])],
  ['R9-ACTION-CLAUDE-COMPLETION-THEN-30MIN-ORACLE', Object.freeze(['pnpm bench:p4.2-b:acceptance'])],
  ['R9-ACTION-AI-CLI-120S-LIVE-MATRIX', Object.freeze([
    R9_AI_LIVE_EVIDENCE_COMMAND,
    'pnpm verify:request-continue-fresh-launch -- --open-terminal-ok'
  ])],
  ['R9-ACTION-AUTH-BACKED-30S-CONTENT-PROGRESS', Object.freeze([R9_AI_LIVE_EVIDENCE_COMMAND])],
  ['R9-ACTION-TASKMGR-SIDE-BY-SIDE-RECORDING', Object.freeze([])],
  ['R9-ACTION-WT-CONPTY-CROSS-VERSION-MATRIX', Object.freeze(['DEVHUB_ALLOW_VISIBLE_TERMINAL_BENCH=1 ...'])],
  ['R9-ACTION-PDH-NATURALLY-AFFECTED-HOST', Object.freeze([])]
]))
const REQUIRED_ACTION_SAFE_PREFLIGHT_COMMANDS = Object.freeze(new Map([
  ['R9-ACTION-ADMIN-ZERO-EGRESS-CAPTURE', 'node ./scripts/verify-zero-egress-capture.mjs --preflight --report <path>'],
  ['R9-ACTION-CLAUDE-COMPLETION-THEN-30MIN-ORACLE', 'pnpm verify:claude-completion-readiness -- --preflight-only'],
  ['R9-ACTION-AI-CLI-120S-LIVE-MATRIX', 'pnpm verify:r9-real-cli-readiness'],
  ['R9-ACTION-AUTH-BACKED-30S-CONTENT-PROGRESS', 'pnpm verify:r9-real-cli-readiness'],
  ['R9-ACTION-TASKMGR-SIDE-BY-SIDE-RECORDING', 'pnpm verify:taskmgr-parity'],
  ['R9-ACTION-WT-CONPTY-CROSS-VERSION-MATRIX', 'pnpm verify:visible-terminal-consent'],
  ['R9-ACTION-PDH-NATURALLY-AFFECTED-HOST', 'DEVHUB_PDH_CPU_FALLBACK_BENCH=1 pnpm exec vitest run src/main/services/monitor/SystemMetricsCollector.pdh-fallback-bench.test.ts --pool=forks --maxWorkers=1']
]))

function timestampForFile() {
  return new Date().toISOString().replace(/[:.]/g, '-')
}

function parseArguments(argv) {
  const reportIndex = argv.indexOf('--report')
  return {
    reportPath: reportIndex >= 0 && argv[reportIndex + 1] && !argv[reportIndex + 1].startsWith('--')
      ? resolve(process.cwd(), argv[reportIndex + 1])
      : null,
    selfTest: argv.includes('--self-test')
  }
}

function relativeToRoot(filePath) {
  return relative(rootDir, filePath).replace(/\\/g, '/')
}

function readJson(relativePath) {
  return JSON.parse(readFileSync(join(rootDir, relativePath), 'utf8'))
}

function sha256Hex(buffer) {
  return createHash('sha256').update(buffer).digest('hex')
}

function sameMembers(actual, expected) {
  if (!Array.isArray(actual) || actual.length !== expected.length) return false
  const actualSet = new Set(actual)
  return expected.every(item => actualSet.has(item))
}

function sameObject(left, right) {
  return JSON.stringify(left) === JSON.stringify(right)
}

function finalReadinessClosureState(finalReadiness) {
  const guard = finalReadiness?.completionGuard
  const closureReadyGateIds = guard?.closureReadyGateIds
  const closureReadyOwnerActionIds = guard?.closureReadyOwnerActionIds
  if (!Array.isArray(closureReadyGateIds) || !Array.isArray(closureReadyOwnerActionIds)) return null
  if (new Set(closureReadyGateIds).size !== closureReadyGateIds.length) return null
  if (new Set(closureReadyOwnerActionIds).size !== closureReadyOwnerActionIds.length) return null
  if (!closureReadyGateIds.every(gateId => OPEN_GATE_IDS.includes(gateId))) return null

  const expectedClosureReadyOwnerActionIds = CANONICAL_CONTRACT
    .filter(contract => closureReadyGateIds.includes(contract.gateId))
    .map(contract => contract.ownerActionId)
  const openGateIds = OPEN_GATE_IDS.filter(gateId => !closureReadyGateIds.includes(gateId))
  const gates = Array.isArray(finalReadiness?.gates) ? finalReadiness.gates : []
  if (!sameMembers(closureReadyOwnerActionIds, expectedClosureReadyOwnerActionIds)) return null
  if (!sameMembers(guard?.openGateIds, openGateIds)) return null
  if (guard?.openGateCount !== openGateIds.length) return null
  if (guard?.closureReadyGateCount !== closureReadyGateIds.length) return null
  if (guard?.closureReadyOwnerActionCount !== closureReadyOwnerActionIds.length) return null
  if (finalReadiness?.assertions?.ownerEvidenceClosureReviewContractCurrent !== true) return null
  if (finalReadiness?.assertions?.productGateClosuresMatchOwnerEvidenceClosureDecisions !== true) return null
  if (!CANONICAL_CONTRACT.every(contract => {
    const gate = gates.find(candidate => candidate?.id === contract.gateId)
    return gate?.productGateClosed === closureReadyGateIds.includes(contract.gateId)
  })) return null

  return {
    openGateIds,
    closureReadyGateIds: [...closureReadyGateIds],
    closureReadyOwnerActionIds: [...closureReadyOwnerActionIds]
  }
}

function requiredPairKey(ownerActionId, rawEvidenceKind) {
  return `${ownerActionId}::${rawEvidenceKind}`
}

function templatePayloads(template) {
  const submissions = Array.isArray(template.submission) ? template.submission : [template.submission]
  return submissions.filter(item => item && typeof item === 'object')
}

function readTemplatePack(templatePackDir = CURRENT.templatePackDir) {
  const absoluteDir = join(rootDir, templatePackDir)
  if (!existsSync(absoluteDir)) {
    return {
      templatePackDir,
      files: [],
      errors: [`template pack directory missing: ${templatePackDir}`]
    }
  }

  const files = readdirSync(absoluteDir, { withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.json'))
    .map(entry => {
      const filePath = join(absoluteDir, entry.name)
      const fileBuffer = readFileSync(filePath)
      const fileStats = statSync(filePath)
      const errors = []
      let parsed = null
      try {
        parsed = JSON.parse(fileBuffer.toString('utf8'))
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error))
      }
      const schemaOk = parsed?.schemaVersion === SUBMISSION_TEMPLATE_SCHEMA_VERSION ||
        parsed?.schemaVersion === RAW_EVIDENCE_TEMPLATE_SCHEMA_VERSION
      if (!schemaOk) errors.push('template schemaVersion must be an owner evidence template schema')
      if (parsed?.templateOnly !== true) errors.push('templateOnly must be true')
      if (parsed?.doNotSubmitAsEvidence !== true) errors.push('doNotSubmitAsEvidence must be true')
      if (parsed?.generatedFor !== 'r9-owner-evidence-submissions') {
        errors.push('generatedFor must be r9-owner-evidence-submissions')
      }
      const pairs = parsed
        ? templatePayloads(parsed).map(item => ({
            ownerActionId: item.ownerActionId,
            gateId: item.gateId,
            rawEvidenceKind: item.rawEvidenceKind,
            key: requiredPairKey(item.ownerActionId, item.rawEvidenceKind)
          }))
        : []
      if (pairs.length === 0) errors.push('template must contain at least one submission payload')

      return {
        fileName: entry.name,
        path: relativeToRoot(filePath),
        sha256: sha256Hex(fileBuffer),
        sizeBytes: fileStats.size,
        mtime: fileStats.mtime.toISOString(),
        schemaVersion: parsed?.schemaVersion ?? null,
        templateOnly: parsed?.templateOnly ?? null,
        doNotSubmitAsEvidence: parsed?.doNotSubmitAsEvidence ?? null,
        pairs,
        errors
      }
    })
    .sort((left, right) => left.fileName.localeCompare(right.fileName))

  return {
    templatePackDir,
    files,
    errors: files.flatMap(file => file.errors.map(error => `${file.fileName}: ${error}`))
  }
}

function buildTemplateIndex(templatePack) {
  const index = new Map()
  for (const file of templatePack.files) {
    for (const pair of file.pairs) {
      if (!index.has(pair.key)) {
        index.set(pair.key, [])
      }
      index.get(pair.key).push(file.path)
    }
  }
  return index
}

function buildTemplateBindingIndex(templatePack) {
  const index = new Map()
  for (const file of templatePack.files) {
    for (const pair of file.pairs) {
      if (!index.has(pair.key)) {
        index.set(pair.key, [])
      }
      index.get(pair.key).push({
        fileName: file.fileName,
        path: file.path,
        sha256: file.sha256,
        sizeBytes: file.sizeBytes,
        mtime: file.mtime,
        schemaVersion: file.schemaVersion,
        templateOnly: file.templateOnly,
        doNotSubmitAsEvidence: file.doNotSubmitAsEvidence
      })
    }
  }
  return index
}

function buildOperatorPlan({ actionDossier, ownerEvidence, finalReadiness, templatePack }) {
  const actionsByGate = new Map((actionDossier.actions ?? []).map(action => [action.id, action]))
  const coverageByAction = new Map((ownerEvidence.coverageMatrix ?? []).map(row => [row.ownerActionId, row]))
  const finalReadinessGatesById = new Map((finalReadiness.gates ?? []).map(gate => [gate.id, gate]))
  const closureState = finalReadinessClosureState(finalReadiness)
  const templateIndex = buildTemplateIndex(templatePack)
  const templateBindingIndex = buildTemplateBindingIndex(templatePack)

  return CANONICAL_CONTRACT.map((contract, index) => {
    const action = actionsByGate.get(contract.gateId) ?? null
    const coverage = coverageByAction.get(contract.ownerActionId) ?? null
    const requiredTemplateFiles = Object.fromEntries(contract.requiredRawEvidenceKinds.map(kind => [
      kind,
      templateIndex.get(requiredPairKey(contract.ownerActionId, kind)) ?? []
    ]))
    const requiredTemplateFileBindings = Object.fromEntries(contract.requiredRawEvidenceKinds.map(kind => [
      kind,
      templateBindingIndex.get(requiredPairKey(contract.ownerActionId, kind)) ?? []
    ]))
    const requiredObservationKeysByKind = Object.fromEntries(contract.requiredRawEvidenceKinds.map(kind => [
      kind,
      coverage?.requiredObservationKeysByKind?.[kind] ?? []
    ]))
    const requiredSemanticRulesByKind = Object.fromEntries(contract.requiredRawEvidenceKinds.map(kind => [
      kind,
      REQUIRED_RAW_SEMANTIC_RULES_BY_KIND[kind] ?? []
    ]))
    const missingTemplateKinds = Object.entries(requiredTemplateFiles)
      .filter(([, paths]) => paths.length === 0)
      .map(([kind]) => kind)
    const closedGate = closureState?.closureReadyGateIds.includes(contract.gateId) === true
    const finalReadinessGate = finalReadinessGatesById.get(contract.gateId) ?? null
    const actionContext = action
      ? {
          requiredCondition: action.requiredCondition,
          nextEvidenceCommand: action.nextEvidenceCommand,
          safePreflightCommand: action.safePreflightCommand,
          defaultForbiddenCommands: action.defaultForbiddenCommands ?? [],
          currentBoundary: action.currentBoundary,
          requiresAdministrator: action.requiresAdministrator,
          requiresVisibleTerminal: action.requiresVisibleTerminal,
          requiresPnpmDev: action.requiresPnpmDev,
          requiresAuthBackedCli: action.requiresAuthBackedCli,
          requiresManualRecording: action.requiresManualRecording,
          requiresMultiHostMatrix: action.requiresMultiHostMatrix,
          contextSource: 'open-gate-action-dossier'
        }
      : closedGate && typeof finalReadinessGate?.closeRequirement === 'string' &&
          typeof finalReadinessGate?.currentEvidence === 'string'
        ? {
            requiredCondition: finalReadinessGate.closeRequirement,
            nextEvidenceCommand: null,
            safePreflightCommand: requiredSafePreflightCommandForOwnerAction(contract.ownerActionId),
            defaultForbiddenCommands: requiredDefaultForbiddenCommandsForOwnerAction(contract.ownerActionId) ?? [],
            currentBoundary: finalReadinessGate.currentEvidence,
            requiresAdministrator: contract.environmentRequirements.administrator,
            requiresVisibleTerminal: contract.environmentRequirements.visibleTerminalAuthorized,
            requiresPnpmDev: contract.environmentRequirements.pnpmDevAuthorized,
            requiresAuthBackedCli: contract.environmentRequirements.authBackedCli,
            requiresManualRecording: contract.environmentRequirements.manualRecording,
            requiresMultiHostMatrix: contract.environmentRequirements.multiHostMatrix,
            contextSource: 'final-readiness-closed-gate'
          }
        : null

    return {
      order: index + 1,
      gateId: contract.gateId,
      ownerActionId: contract.ownerActionId,
      status: coverage?.status ?? 'missing-coverage-row',
      productGateClosed: coverage?.productGateClosed === true,
      requiredRawEvidenceKinds: contract.requiredRawEvidenceKinds,
      acceptedRawEvidenceKinds: coverage?.acceptedRawEvidenceKinds ?? [],
      missingRawEvidenceKinds: coverage?.missingRawEvidenceKinds ?? contract.requiredRawEvidenceKinds,
      requiredTemplateFiles,
      requiredTemplateFileBindings,
      requiredObservationKeysByKind,
      requiredSemanticRulesByKind,
      missingTemplateKinds,
      environmentRequirements: contract.environmentRequirements,
      actionDossier: actionContext
    }
  })
}

function actionDossierFlags(action) {
  return {
    administrator: action?.requiresAdministrator === true,
    visibleTerminalAuthorized: action?.requiresVisibleTerminal === true,
    pnpmDevAuthorized: action?.requiresPnpmDev === true,
    authBackedCli: action?.requiresAuthBackedCli === true,
    manualRecording: action?.requiresManualRecording === true,
    multiHostMatrix: action?.requiresMultiHostMatrix === true
  }
}

function coverageFlags(row) {
  return row?.environmentRequirements ?? null
}

function allRequiredPairs(templatePack) {
  const templateIndex = buildTemplateIndex(templatePack)
  return CANONICAL_CONTRACT.flatMap(contract => contract.requiredRawEvidenceKinds.map(kind => {
    const key = requiredPairKey(contract.ownerActionId, kind)
    return {
      gateId: contract.gateId,
      ownerActionId: contract.ownerActionId,
      rawEvidenceKind: kind,
      templatePaths: templateIndex.get(key) ?? []
    }
  }))
}

function currentRevisionForExecutionPack(ownerEvidence) {
  const revision = ownerEvidence?.currentRevision ?? {}
  return {
    required: true,
    sourceArtifact: CURRENT.currentIncomingOwnerEvidence,
    available: revision.available === true,
    branch: typeof revision.branch === 'string' ? revision.branch : null,
    commit: typeof revision.commit === 'string' ? revision.commit : null
  }
}

function plannedEvidenceFileName(ownerActionId, rawEvidenceKind, suffix) {
  return `${ownerActionId}.${rawEvidenceKind}.${suffix}.json`
}

function plannedClosureReviewDecisionFileName(ownerActionId) {
  return `${ownerActionId}.closure-review-decision.json`
}

function plannedSubmissionFileNameIsSafe(fileName) {
  return typeof fileName === 'string' &&
    PLANNED_SUBMISSION_FILE_NAME_RE.test(fileName) &&
    !fileName.includes('..') &&
    !fileName.includes('/') &&
    !fileName.includes('\\')
}

function evidenceFilePlanHasSafeFileIdentity(filePlan, row) {
  return plannedSubmissionFileNameIsSafe(filePlan?.rawEvidenceFileName) &&
    plannedSubmissionFileNameIsSafe(filePlan?.submissionWrapperFileName) &&
    filePlan.rawEvidenceFileName !== filePlan.submissionWrapperFileName &&
    filePlan.rawEvidenceFileName === plannedEvidenceFileName(row.ownerActionId, filePlan.rawEvidenceKind, 'raw-evidence') &&
    filePlan.submissionWrapperFileName === plannedEvidenceFileName(row.ownerActionId, filePlan.rawEvidenceKind, 'submission')
}

function submissionPacketFileNames(packet) {
  const evidenceFiles = Array.isArray(packet?.evidenceFiles) ? packet.evidenceFiles : []
  return evidenceFiles.flatMap(filePlan => [
    filePlan?.rawEvidenceFileName,
    filePlan?.submissionWrapperFileName
  ])
}

function submissionPacketHasSafeFileIdentities(packet, row) {
  const evidenceFiles = Array.isArray(packet?.evidenceFiles) ? packet.evidenceFiles : []
  const fileNames = submissionPacketFileNames(packet)
  return packet?.destinationDirectory === OWNER_EVIDENCE_INCOMING_DIR &&
    evidenceFiles.length === row.requiredRawEvidenceKinds.length &&
    fileNames.length === evidenceFiles.length * 2 &&
    fileNames.every(plannedSubmissionFileNameIsSafe) &&
    new Set(fileNames).size === fileNames.length &&
    evidenceFiles.every(filePlan => evidenceFilePlanHasSafeFileIdentity(filePlan, row))
}

function closureReviewDecisionFileNameIsCurrent(fileName, row) {
  if (!row || typeof row.ownerActionId !== 'string') return fileName === null
  const expectedFileName = plannedClosureReviewDecisionFileName(row.ownerActionId)
  const evidenceFileNames = row.requiredRawEvidenceKinds.flatMap(kind => [
    plannedEvidenceFileName(row.ownerActionId, kind, 'raw-evidence'),
    plannedEvidenceFileName(row.ownerActionId, kind, 'submission')
  ])
  return plannedSubmissionFileNameIsSafe(fileName) &&
    fileName === expectedFileName &&
    !evidenceFileNames.includes(fileName)
}

function closureReviewDecisionRequirementHasSafeFileIdentity(requirement, row = null) {
  return requirement?.decisionArtifactDirectory === OWNER_EVIDENCE_INCOMING_DIR &&
    closureReviewDecisionFileNameIsCurrent(requirement?.plannedDecisionFileName ?? null, row)
}

function actionDossierContextFromPlanRow(row) {
  const requiredCondition = row?.actionDossier?.requiredCondition
  const currentBoundary = row?.actionDossier?.currentBoundary
  return {
    requiredCondition: typeof requiredCondition === 'string' ? requiredCondition : null,
    currentBoundary: typeof currentBoundary === 'string' ? currentBoundary : null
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

function commandPlanFromRow(row, submissionVerifierCommand) {
  return {
    safePreflightCommand: row.actionDossier?.safePreflightCommand ?? null,
    nextEvidenceCommand: row.actionDossier?.nextEvidenceCommand ?? null,
    submissionVerifierCommand,
    defaultForbiddenCommands: row.actionDossier?.defaultForbiddenCommands ?? [],
    forbiddenCommandPolicy: FORBIDDEN_COMMAND_POLICY
  }
}

function closureReviewDecisionRequirement(row = null) {
  return {
    decisionArtifactRequired: true,
    schemaVersion: CLOSURE_REVIEW_DECISION_SCHEMA_VERSION,
    requiredDecision: 'approved-for-product-gate-closure',
    decisionArtifactDirectory: OWNER_EVIDENCE_INCOMING_DIR,
    plannedDecisionFileName: typeof row?.ownerActionId === 'string'
      ? plannedClosureReviewDecisionFileName(row.ownerActionId)
      : null,
    wrapperCanCloseGate: false,
    rawEvidenceCanCloseGate: false,
    requiredAfter: [
      'all-required-raw-evidence-kinds-submitted',
      'current-owner-evidence-submission-verifier-passed',
      'completion-guard-still-rejects-current-state-before-review'
    ],
    requiredBindings: [...CLOSURE_REVIEW_REQUIRED_BINDINGS],
    sourceArtifacts: {
      ownerEvidenceReport: CURRENT.currentIncomingOwnerEvidence,
      readinessLedger: CURRENT.finalReadiness
    },
    gateId: row?.gateId ?? null,
    ownerActionId: row?.ownerActionId ?? null,
    requiredRawEvidenceKinds: Array.isArray(row?.requiredRawEvidenceKinds)
      ? [...row.requiredRawEvidenceKinds]
      : [],
    statement: 'Owner evidence intake completeness is not product gate closure; closure requires an independent, reviewer-authored, source-bound decision artifact.'
  }
}

function closureReviewDecisionRequirementIsCurrent(requirement, row = null) {
  const expected = closureReviewDecisionRequirement(row)
  return requirement?.decisionArtifactRequired === true &&
    requirement?.schemaVersion === CLOSURE_REVIEW_DECISION_SCHEMA_VERSION &&
    requirement?.requiredDecision === expected.requiredDecision &&
    requirement?.wrapperCanCloseGate === false &&
    requirement?.rawEvidenceCanCloseGate === false &&
    sameMembers(requirement?.requiredAfter, expected.requiredAfter) &&
    sameMembers(requirement?.requiredBindings, CLOSURE_REVIEW_REQUIRED_BINDINGS) &&
    requirement?.sourceArtifacts?.ownerEvidenceReport === CURRENT.currentIncomingOwnerEvidence &&
    requirement?.sourceArtifacts?.readinessLedger === CURRENT.finalReadiness &&
    requirement?.gateId === expected.gateId &&
    requirement?.ownerActionId === expected.ownerActionId &&
    closureReviewDecisionRequirementHasSafeFileIdentity(requirement, row) &&
    sameMembers(requirement?.requiredRawEvidenceKinds, expected.requiredRawEvidenceKinds) &&
    typeof requirement?.statement === 'string' &&
    /independent/.test(requirement.statement) &&
    /decision artifact/.test(requirement.statement)
}

function closureBoundaryFor(row, statement) {
  return {
    acceptedSubmissionCount: 0,
    readyToClaimR9Complete: false,
    productGateClosed: false,
    closureReviewDecision: closureReviewDecisionRequirement(row),
    statement
  }
}

function buildSubmissionPacket(row, { currentRevision, submissionVerifierCommand }) {
  const evidenceFiles = row.requiredRawEvidenceKinds.map(rawEvidenceKind => ({
    rawEvidenceKind,
    rawEvidenceFileName: plannedEvidenceFileName(row.ownerActionId, rawEvidenceKind, 'raw-evidence'),
    submissionWrapperFileName: plannedEvidenceFileName(row.ownerActionId, rawEvidenceKind, 'submission'),
    templatePaths: row.requiredTemplateFiles[rawEvidenceKind] ?? [],
    templateFileBindings: row.requiredTemplateFileBindings[rawEvidenceKind] ?? [],
    rawEvidenceSchemaVersion: RAW_EVIDENCE_SCHEMA_VERSION,
    submissionSchemaVersion: SUBMISSION_SCHEMA_VERSION,
    requiredObservationKeys: row.requiredObservationKeysByKind[rawEvidenceKind] ?? [],
    requiredSemanticRules: row.requiredSemanticRulesByKind[rawEvidenceKind] ?? [],
    requiredWrapperBindings: [
      'rawEvidenceSha256',
      'rawEvidenceSizeBytes',
      'rawEvidenceMtime',
      'rawEvidencePath'
    ],
    requiredTimestampOrder: [
      'raw.capturedAt <= wrapper.submittedAt',
      'rawEvidenceMtime <= wrapper.submittedAt',
      'actualRawFileMtime <= wrapper.submittedAt',
      'boundArtifactMtime <= wrapper.submittedAt',
      'wrapper.submittedAt <= report.generatedAt'
    ]
  }))

  return {
    packetKind: SUBMISSION_PACKET_KIND,
    packetId: row.ownerActionId,
    scaffoldOnly: true,
    destinationDirectory: OWNER_EVIDENCE_INCOMING_DIR,
    gateId: row.gateId,
    ownerActionId: row.ownerActionId,
    requiredRawEvidenceKinds: row.requiredRawEvidenceKinds,
    evidenceFiles,
    actionDossierContext: actionDossierContextFromPlanRow(row),
    environmentRequirements: row.environmentRequirements,
    commands: commandPlanFromRow(row, submissionVerifierCommand),
    reviewChecklistIds: [...REQUIRED_REVIEW_CHECKLIST_IDS],
    currentRevision,
    closureBoundary: closureBoundaryFor(
      row,
      'A planned submission packet is an operator runbook, not accepted owner evidence or product gate closure.'
    )
  }
}

function buildExecutionPack({ operatorPlan, ownerEvidence, submissionVerifierCommand = OWNER_EVIDENCE_SUBMISSION_VERIFIER_COMMAND }) {
  const currentRevision = currentRevisionForExecutionPack(ownerEvidence)
  const buildReviewChecklist = row => REQUIRED_REVIEW_CHECKLIST.map(item => ({
    ...item,
    required: true,
    ownerActionId: row?.ownerActionId ?? null,
    gateId: row?.gateId ?? null,
    submissionVerifierCommand
  }))
  return {
    purpose: 'operator-owner-evidence-collection-and-submission-review',
    submissionDirectory: OWNER_EVIDENCE_INCOMING_DIR,
    submissionVerifierCommand,
    reviewChecklist: buildReviewChecklist(null),
    requiredSchemas: {
      submission: SUBMISSION_SCHEMA_VERSION,
      rawEvidence: RAW_EVIDENCE_SCHEMA_VERSION
    },
    currentRevision,
    closureBoundary: closureBoundaryFor(
      null,
      'This execution pack helps collect and review owner evidence; it is not product gate closure evidence.'
    ),
    submissionPackets: operatorPlan.map(row => buildSubmissionPacket(row, { currentRevision, submissionVerifierCommand })),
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
      actionDossierContext: actionDossierContextFromPlanRow(row),
      environmentRequirements: row.environmentRequirements,
      reviewChecklist: buildReviewChecklist(row),
      commands: commandPlanFromRow(row, submissionVerifierCommand),
      submissionPacket: buildSubmissionPacket(row, { currentRevision, submissionVerifierCommand }),
      currentRevision,
      requiredSchemas: {
        submission: SUBMISSION_SCHEMA_VERSION,
        rawEvidence: RAW_EVIDENCE_SCHEMA_VERSION
      },
      closureBoundary: closureBoundaryFor(
        row,
        'This execution-pack row is not product gate closure evidence.'
      )
    }))
  }
}

function verifierCommandIsCurrent(command) {
  return typeof command === 'string' &&
    command.includes('verify:r9-owner-evidence-submissions') &&
    command.includes(`--submission-dir ${OWNER_EVIDENCE_INCOMING_DIR}`) &&
    command.includes(`--report ${CURRENT.currentIncomingOwnerEvidence}`)
}

function executionPackRequiresCurrentRevision(executionPack, ownerEvidence) {
  const revision = ownerEvidence?.currentRevision ?? {}
  const expectedBranch = typeof revision.branch === 'string' ? revision.branch : null
  const expectedCommit = typeof revision.commit === 'string' ? revision.commit : null
  const revisionOk = ownerEvidence?.assertions?.acceptedSubmissionsMatchCurrentRevision === true &&
    revision.available === true &&
    typeof expectedBranch === 'string' &&
    expectedBranch.length > 0 &&
    FULL_GIT_COMMIT_RE.test(expectedCommit ?? '') &&
    executionPack.currentRevision?.available === true &&
    executionPack.currentRevision?.branch === expectedBranch &&
    executionPack.currentRevision?.commit === expectedCommit
  return revisionOk && executionPack.rows.every(row =>
    row.currentRevision?.available === true &&
    row.currentRevision?.branch === expectedBranch &&
    row.currentRevision?.commit === expectedCommit
  )
}

function executionPackIncludesRawEvidenceReviewContract(executionPack) {
  return executionPack.requiredSchemas?.submission === SUBMISSION_SCHEMA_VERSION &&
    executionPack.requiredSchemas?.rawEvidence === RAW_EVIDENCE_SCHEMA_VERSION &&
    executionPack.rows.every(row =>
      row.requiredSchemas?.submission === SUBMISSION_SCHEMA_VERSION &&
      row.requiredSchemas?.rawEvidence === RAW_EVIDENCE_SCHEMA_VERSION &&
      row.requiredRawEvidenceKinds.every(kind =>
        sameMembers(row.requiredObservationKeysByKind?.[kind], REQUIRED_RAW_OBSERVATION_KEYS_BY_KIND[kind] ?? [])
      )
    )
}

function executionPackIncludesRawEvidenceSemanticReviewRules(executionPack) {
  const rows = Array.isArray(executionPack?.rows) ? executionPack.rows : []
  const packets = Array.isArray(executionPack?.submissionPackets) ? executionPack.submissionPackets : []
  const rowRulesOk = rows.every(row =>
    row.requiredRawEvidenceKinds.every(kind =>
      sameMembers(row.requiredSemanticRulesByKind?.[kind], REQUIRED_RAW_SEMANTIC_RULES_BY_KIND[kind] ?? [])
    )
  )
  const packetRulesOk = packets.every(packet =>
    (Array.isArray(packet?.evidenceFiles) ? packet.evidenceFiles : []).every(filePlan =>
      sameMembers(filePlan?.requiredSemanticRules, REQUIRED_RAW_SEMANTIC_RULES_BY_KIND[filePlan?.rawEvidenceKind] ?? [])
    )
  )
  return rows.length === CANONICAL_CONTRACT.length &&
    packets.length === CANONICAL_CONTRACT.length &&
    rowRulesOk &&
    packetRulesOk
}

function semanticRulesCarryPortableBoundArtifactPath(rules) {
  return Array.isArray(rules) &&
    rules.some(rule => typeof rule === 'string' &&
      rule.includes(REQUIRED_BOUND_ARTIFACT_PATH_RULE_DETAIL) &&
      REQUIRED_BOUND_ARTIFACT_PATH_RULE_TOKENS.every(token => rule.includes(token)))
}

function executionPackIncludesPortableBoundArtifactPathRules(executionPack) {
  const rows = Array.isArray(executionPack?.rows) ? executionPack.rows : []
  const packets = Array.isArray(executionPack?.submissionPackets) ? executionPack.submissionPackets : []
  const rowRulesOk = rows.every(row =>
    row.requiredRawEvidenceKinds.every(kind =>
      semanticRulesCarryPortableBoundArtifactPath(row.requiredSemanticRulesByKind?.[kind])
    )
  )
  const packetRulesOk = packets.every(packet =>
    (Array.isArray(packet?.evidenceFiles) ? packet.evidenceFiles : []).every(filePlan =>
      semanticRulesCarryPortableBoundArtifactPath(filePlan?.requiredSemanticRules)
    )
  )
  return rows.length === CANONICAL_CONTRACT.length &&
    packets.length === CANONICAL_CONTRACT.length &&
    rowRulesOk &&
    packetRulesOk
}

function reviewChecklistIsCurrent(checklist, row = null) {
  return Array.isArray(checklist) &&
    checklist.length === REQUIRED_REVIEW_CHECKLIST_IDS.length &&
    sameMembers(checklist.map(item => item?.id), REQUIRED_REVIEW_CHECKLIST_IDS) &&
    checklist.every(item =>
      REQUIRED_REVIEW_CHECKLIST_IDS.includes(item?.id) &&
      item?.required === true &&
      typeof item?.description === 'string' &&
      item.description.length > 0 &&
      item?.submissionVerifierCommand === OWNER_EVIDENCE_SUBMISSION_VERIFIER_COMMAND &&
      (row === null || (item?.ownerActionId === row.ownerActionId && item?.gateId === row.gateId))
    )
}

function executionPackIncludesSubmissionReviewChecklist(executionPack) {
  return reviewChecklistIsCurrent(executionPack?.reviewChecklist ?? null, null) &&
    Array.isArray(executionPack?.rows) &&
    executionPack.rows.every(row => reviewChecklistIsCurrent(row?.reviewChecklist ?? null, row))
}

function templateFileBindingIsCurrent(binding, expectedPath) {
  return binding?.path === expectedPath &&
    typeof binding?.fileName === 'string' &&
    binding.fileName.endsWith('.json') &&
    typeof binding?.sha256 === 'string' &&
    /^[a-f0-9]{64}$/.test(binding.sha256) &&
    Number.isInteger(binding?.sizeBytes) &&
    binding.sizeBytes > 0 &&
    typeof binding?.mtime === 'string' &&
    !Number.isNaN(Date.parse(binding.mtime)) &&
    (binding?.schemaVersion === SUBMISSION_TEMPLATE_SCHEMA_VERSION ||
      binding?.schemaVersion === RAW_EVIDENCE_TEMPLATE_SCHEMA_VERSION) &&
    binding?.templateOnly === true &&
    binding?.doNotSubmitAsEvidence === true
}

function templateFileBindingsAreCurrent(bindings, expectedPaths) {
  return Array.isArray(bindings) &&
    bindings.length === expectedPaths.length &&
    expectedPaths.every(expectedPath =>
      bindings.some(binding => templateFileBindingIsCurrent(binding, expectedPath))
    )
}

function evidenceFilePlanIsCurrent(filePlan, row) {
  const requiredKeys = REQUIRED_RAW_OBSERVATION_KEYS_BY_KIND[filePlan?.rawEvidenceKind] ?? []
  const requiredSemanticRules = REQUIRED_RAW_SEMANTIC_RULES_BY_KIND[filePlan?.rawEvidenceKind] ?? []
  const expectedTemplatePaths = row.requiredTemplateFiles?.[filePlan?.rawEvidenceKind] ?? []
  return row.requiredRawEvidenceKinds.includes(filePlan?.rawEvidenceKind) &&
    evidenceFilePlanHasSafeFileIdentity(filePlan, row) &&
    filePlan?.rawEvidenceFileName === plannedEvidenceFileName(row.ownerActionId, filePlan.rawEvidenceKind, 'raw-evidence') &&
    filePlan?.submissionWrapperFileName === plannedEvidenceFileName(row.ownerActionId, filePlan.rawEvidenceKind, 'submission') &&
    sameMembers(filePlan?.templatePaths, expectedTemplatePaths) &&
    templateFileBindingsAreCurrent(filePlan?.templateFileBindings, expectedTemplatePaths) &&
    filePlan?.rawEvidenceSchemaVersion === RAW_EVIDENCE_SCHEMA_VERSION &&
    filePlan?.submissionSchemaVersion === SUBMISSION_SCHEMA_VERSION &&
    sameMembers(filePlan?.requiredObservationKeys, requiredKeys) &&
    sameMembers(filePlan?.requiredSemanticRules, requiredSemanticRules) &&
    sameMembers(filePlan?.requiredWrapperBindings, [
      'rawEvidenceSha256',
      'rawEvidenceSizeBytes',
      'rawEvidenceMtime',
      'rawEvidencePath'
    ]) &&
    sameMembers(filePlan?.requiredTimestampOrder, [
      'raw.capturedAt <= wrapper.submittedAt',
      'rawEvidenceMtime <= wrapper.submittedAt',
      'actualRawFileMtime <= wrapper.submittedAt',
      'boundArtifactMtime <= wrapper.submittedAt',
      'wrapper.submittedAt <= report.generatedAt'
    ])
}

function submissionPacketBindsTemplateFiles(packet, row) {
  const evidenceFiles = Array.isArray(packet?.evidenceFiles) ? packet.evidenceFiles : []
  return evidenceFiles.length === row.requiredRawEvidenceKinds.length &&
    evidenceFiles.every(filePlan => {
      const expectedTemplatePaths = row.requiredTemplateFiles?.[filePlan?.rawEvidenceKind] ?? []
      return row.requiredRawEvidenceKinds.includes(filePlan?.rawEvidenceKind) &&
        templateFileBindingsAreCurrent(filePlan?.templateFileBindings, expectedTemplatePaths)
    })
}

function forbiddenCommandPolicyIsCurrent(policy) {
  return sameObject(policy, FORBIDDEN_COMMAND_POLICY)
}

function commandPlanMatches(commands, expectedCommands) {
  return commands?.safePreflightCommand === expectedCommands?.safePreflightCommand &&
    commands?.nextEvidenceCommand === expectedCommands?.nextEvidenceCommand &&
    verifierCommandIsCurrent(commands?.submissionVerifierCommand) &&
    sameMembers(commands?.defaultForbiddenCommands, expectedCommands?.defaultForbiddenCommands ?? []) &&
    forbiddenCommandPolicyIsCurrent(commands?.forbiddenCommandPolicy)
}

function commandPlanQuarantinesDefaultForbiddenCommands(commands) {
  const defaultForbiddenCommands = commands?.defaultForbiddenCommands
  if (!Array.isArray(defaultForbiddenCommands)) return false
  const forbiddenSet = new Set(defaultForbiddenCommands)
  return defaultForbiddenCommands.every(command => typeof command === 'string' && command.trim().length > 0) &&
    forbiddenCommandPolicyIsCurrent(commands?.forbiddenCommandPolicy) &&
    !forbiddenSet.has(commands?.safePreflightCommand) &&
    !forbiddenSet.has(commands?.submissionVerifierCommand)
}

function safePreflightCommandAvoidsLiveAuthorization(command) {
  return typeof command === 'string' &&
    command.trim().length > 0 &&
    LIVE_AUTHORIZATION_COMMAND_TOKENS.every(token => !command.includes(token))
}

function commandPlanKeepsSafePreflightNoWindow(commands) {
  return safePreflightCommandAvoidsLiveAuthorization(commands?.safePreflightCommand)
}

function requiredDefaultForbiddenCommandsForOwnerAction(ownerActionId) {
  const commands = REQUIRED_ACTION_DEFAULT_FORBIDDEN_COMMANDS.get(ownerActionId)
  return Array.isArray(commands) ? [...commands] : null
}

function requiredSafePreflightCommandForOwnerAction(ownerActionId) {
  const command = REQUIRED_ACTION_SAFE_PREFLIGHT_COMMANDS.get(ownerActionId)
  return typeof command === 'string' ? command : null
}

function safePreflightCommandMatchesOwnerAction(ownerActionId, command) {
  const expected = requiredSafePreflightCommandForOwnerAction(ownerActionId)
  return expected !== null && command === expected
}

function defaultForbiddenCommandsMatchOwnerAction(ownerActionId, commands) {
  const expected = requiredDefaultForbiddenCommandsForOwnerAction(ownerActionId)
  return expected !== null && sameMembers(commands, expected)
}

function operatorPlanSafePreflightCommandIdentitiesCurrent(operatorPlan) {
  return Array.isArray(operatorPlan) &&
    operatorPlan.length === CANONICAL_CONTRACT.length &&
    operatorPlan.every(row =>
      safePreflightCommandMatchesOwnerAction(row?.ownerActionId, row?.actionDossier?.safePreflightCommand)
    )
}

function operatorPlanDefaultForbiddenCommandIdentitiesCurrent(operatorPlan) {
  return Array.isArray(operatorPlan) &&
    operatorPlan.length === CANONICAL_CONTRACT.length &&
    operatorPlan.every(row =>
      defaultForbiddenCommandsMatchOwnerAction(row?.ownerActionId, row?.actionDossier?.defaultForbiddenCommands)
    )
}

function commandPlanUsesCurrentSafePreflightCommand(ownerActionId, commands) {
  return safePreflightCommandMatchesOwnerAction(ownerActionId, commands?.safePreflightCommand)
}

function executionPackUsesCurrentSafePreflightCommandIdentities(executionPack) {
  const rows = Array.isArray(executionPack?.rows) ? executionPack.rows : []
  const packets = Array.isArray(executionPack?.submissionPackets) ? executionPack.submissionPackets : []
  return rows.length === CANONICAL_CONTRACT.length &&
    packets.length === CANONICAL_CONTRACT.length &&
    rows.every(row =>
      commandPlanUsesCurrentSafePreflightCommand(row?.ownerActionId, row?.commands) &&
      commandPlanUsesCurrentSafePreflightCommand(row?.ownerActionId, row?.submissionPacket?.commands)
    ) &&
    packets.every(packet => commandPlanUsesCurrentSafePreflightCommand(packet?.ownerActionId, packet?.commands))
}

function executionPackSafePreflightCommandsNoWindowOnly(executionPack) {
  const rows = Array.isArray(executionPack?.rows) ? executionPack.rows : []
  const packets = Array.isArray(executionPack?.submissionPackets) ? executionPack.submissionPackets : []
  return rows.length === CANONICAL_CONTRACT.length &&
    packets.length === CANONICAL_CONTRACT.length &&
    verifierCommandIsCurrent(executionPack?.submissionVerifierCommand) &&
    rows.every(row =>
      commandPlanKeepsSafePreflightNoWindow(row?.commands) &&
      commandPlanKeepsSafePreflightNoWindow(row?.submissionPacket?.commands)
    ) &&
    packets.every(packet => commandPlanKeepsSafePreflightNoWindow(packet?.commands))
}

function submissionPacketIsCurrent(packet, row, executionPack) {
  return packet?.packetKind === SUBMISSION_PACKET_KIND &&
    packet?.packetId === row.ownerActionId &&
    packet?.scaffoldOnly === true &&
    packet?.destinationDirectory === OWNER_EVIDENCE_INCOMING_DIR &&
    packet?.gateId === row.gateId &&
    packet?.ownerActionId === row.ownerActionId &&
    sameMembers(packet?.requiredRawEvidenceKinds, row.requiredRawEvidenceKinds) &&
    actionDossierContextIsCurrent(packet?.actionDossierContext, row?.actionDossierContext) &&
    sameObject(packet?.environmentRequirements, row.environmentRequirements) &&
    commandPlanMatches(packet?.commands, row.commands) &&
    sameMembers(packet?.reviewChecklistIds, REQUIRED_REVIEW_CHECKLIST_IDS) &&
    packet?.currentRevision?.available === executionPack.currentRevision?.available &&
    packet?.currentRevision?.branch === executionPack.currentRevision?.branch &&
    packet?.currentRevision?.commit === executionPack.currentRevision?.commit &&
    packet?.closureBoundary?.acceptedSubmissionCount === 0 &&
    packet?.closureBoundary?.readyToClaimR9Complete === false &&
    packet?.closureBoundary?.productGateClosed === false &&
    closureReviewDecisionRequirementIsCurrent(packet?.closureBoundary?.closureReviewDecision, row) &&
    Array.isArray(packet?.evidenceFiles) &&
    packet.evidenceFiles.length === row.requiredRawEvidenceKinds.length &&
    packet.evidenceFiles.every(filePlan => evidenceFilePlanIsCurrent(filePlan, row))
}

function executionPackRequiresIndependentClosureReviewDecision(executionPack) {
  const rows = Array.isArray(executionPack?.rows) ? executionPack.rows : []
  const packets = Array.isArray(executionPack?.submissionPackets) ? executionPack.submissionPackets : []
  return closureReviewDecisionRequirementIsCurrent(executionPack?.closureBoundary?.closureReviewDecision, null) &&
    rows.length === CANONICAL_CONTRACT.length &&
    packets.length === CANONICAL_CONTRACT.length &&
    rows.every(row =>
      row?.closureBoundary?.readyToClaimR9Complete === false &&
      row?.closureBoundary?.productGateClosed === false &&
      closureReviewDecisionRequirementIsCurrent(row?.closureBoundary?.closureReviewDecision, row) &&
      closureReviewDecisionRequirementIsCurrent(row?.submissionPacket?.closureBoundary?.closureReviewDecision, row)
    ) &&
    packets.every(packet => {
      const row = rows.find(candidate => candidate.ownerActionId === packet?.ownerActionId)
      return row &&
        packet?.closureBoundary?.readyToClaimR9Complete === false &&
        packet?.closureBoundary?.productGateClosed === false &&
        closureReviewDecisionRequirementIsCurrent(packet?.closureBoundary?.closureReviewDecision, row)
    })
}

function executionPackUsesSafeClosureReviewDecisionFileIdentities(executionPack) {
  const rows = Array.isArray(executionPack?.rows) ? executionPack.rows : []
  const packets = Array.isArray(executionPack?.submissionPackets) ? executionPack.submissionPackets : []
  const packetFileNames = packets.map(packet => packet?.closureBoundary?.closureReviewDecision?.plannedDecisionFileName)
  return rows.length === CANONICAL_CONTRACT.length &&
    packets.length === CANONICAL_CONTRACT.length &&
    packetFileNames.length === CANONICAL_CONTRACT.length &&
    packetFileNames.every(plannedSubmissionFileNameIsSafe) &&
    new Set(packetFileNames).size === CANONICAL_CONTRACT.length &&
    rows.every(row =>
      closureReviewDecisionRequirementHasSafeFileIdentity(row?.closureBoundary?.closureReviewDecision, row) &&
      closureReviewDecisionRequirementHasSafeFileIdentity(row?.submissionPacket?.closureBoundary?.closureReviewDecision, row)
    ) &&
    packets.every(packet => {
      const row = rows.find(candidate => candidate.ownerActionId === packet?.ownerActionId)
      return row &&
        closureReviewDecisionRequirementHasSafeFileIdentity(packet?.closureBoundary?.closureReviewDecision, row)
    })
}

function executionPackQuarantinesDefaultForbiddenCommands(executionPack, operatorPlan) {
  const rows = Array.isArray(executionPack?.rows) ? executionPack.rows : []
  const packets = Array.isArray(executionPack?.submissionPackets) ? executionPack.submissionPackets : []
  const planByOwnerAction = new Map(operatorPlan.map(row => [row.ownerActionId, row]))
  return rows.length === CANONICAL_CONTRACT.length &&
    packets.length === CANONICAL_CONTRACT.length &&
    rows.every(row => {
      const planRow = planByOwnerAction.get(row?.ownerActionId)
      const expectedCommands = commandPlanFromRow(planRow ?? {}, executionPack.submissionVerifierCommand)
      return commandPlanMatches(row?.commands, expectedCommands) &&
        commandPlanQuarantinesDefaultForbiddenCommands(row?.commands) &&
        commandPlanMatches(row?.submissionPacket?.commands, row.commands) &&
        commandPlanQuarantinesDefaultForbiddenCommands(row?.submissionPacket?.commands)
    }) &&
    packets.every(packet => {
      const row = rows.find(candidate => candidate.ownerActionId === packet?.ownerActionId)
      return row &&
        commandPlanMatches(packet?.commands, row.commands) &&
        commandPlanQuarantinesDefaultForbiddenCommands(packet?.commands)
    })
}

function executionPackIncludesSubmissionPacketPlan(executionPack) {
  const rows = Array.isArray(executionPack?.rows) ? executionPack.rows : []
  const packets = Array.isArray(executionPack?.submissionPackets) ? executionPack.submissionPackets : []
  return rows.length === CANONICAL_CONTRACT.length &&
    packets.length === CANONICAL_CONTRACT.length &&
    rows.every(row => submissionPacketIsCurrent(row?.submissionPacket ?? null, row, executionPack)) &&
    packets.every(packet => {
      const row = rows.find(candidate => candidate.ownerActionId === packet?.ownerActionId)
      return row && submissionPacketIsCurrent(packet, row, executionPack)
    })
}

function executionPackUsesSafeSubmissionFileIdentities(executionPack) {
  const rows = Array.isArray(executionPack?.rows) ? executionPack.rows : []
  const packets = Array.isArray(executionPack?.submissionPackets) ? executionPack.submissionPackets : []
  const topLevelFileNames = packets.flatMap(submissionPacketFileNames)
  return rows.length === CANONICAL_CONTRACT.length &&
    packets.length === CANONICAL_CONTRACT.length &&
    topLevelFileNames.length === REQUIRED_RAW_EVIDENCE_KINDS.length * 2 &&
    topLevelFileNames.every(plannedSubmissionFileNameIsSafe) &&
    new Set(topLevelFileNames).size === topLevelFileNames.length &&
    rows.every(row => {
      const packet = packets.find(candidate => candidate.ownerActionId === row.ownerActionId)
      return packet &&
        submissionPacketHasSafeFileIdentities(row?.submissionPacket ?? null, row) &&
        submissionPacketHasSafeFileIdentities(packet, row) &&
        sameMembers(submissionPacketFileNames(row.submissionPacket), submissionPacketFileNames(packet))
    })
}

function executionPackBindsSubmissionPacketsToTemplateFiles(executionPack) {
  const rows = Array.isArray(executionPack?.rows) ? executionPack.rows : []
  const packets = Array.isArray(executionPack?.submissionPackets) ? executionPack.submissionPackets : []
  return rows.length === CANONICAL_CONTRACT.length &&
    packets.length === CANONICAL_CONTRACT.length &&
    rows.every(row => submissionPacketBindsTemplateFiles(row?.submissionPacket ?? null, row)) &&
    packets.every(packet => {
      const row = rows.find(candidate => candidate.ownerActionId === packet?.ownerActionId)
      return row && submissionPacketBindsTemplateFiles(packet, row)
    })
}

function executionPackBindsActionDossierContext(executionPack, operatorPlan) {
  const rows = Array.isArray(executionPack?.rows) ? executionPack.rows : []
  const packets = Array.isArray(executionPack?.submissionPackets) ? executionPack.submissionPackets : []
  const planByOwnerAction = new Map(operatorPlan.map(row => [row.ownerActionId, row]))
  return rows.length === CANONICAL_CONTRACT.length &&
    packets.length === CANONICAL_CONTRACT.length &&
    rows.every(row => {
      const planRow = planByOwnerAction.get(row?.ownerActionId)
      const expectedContext = actionDossierContextFromPlanRow(planRow)
      return actionDossierContextIsCurrent(row?.actionDossierContext, expectedContext) &&
        actionDossierContextIsCurrent(row?.submissionPacket?.actionDossierContext, row.actionDossierContext)
    }) &&
    packets.every(packet => {
      const row = rows.find(candidate => candidate.ownerActionId === packet?.ownerActionId)
      return row && actionDossierContextIsCurrent(packet?.actionDossierContext, row.actionDossierContext)
    })
}

function evaluate(inputs, {
  allowFinalReadinessRefreshBootstrap = false,
  submissionVerifierCommand = OWNER_EVIDENCE_SUBMISSION_VERIFIER_COMMAND
} = {}) {
  const { actionDossier, ownerEvidence, templateProof, finalReadiness, templatePack } = inputs
  const operatorPlan = buildOperatorPlan(inputs)
  const executionPack = buildExecutionPack({ operatorPlan, ownerEvidence, submissionVerifierCommand })
  const closureState = finalReadinessClosureState(finalReadiness)
  const templatePairs = allRequiredPairs(templatePack)
  const coverageRows = ownerEvidence.coverageMatrix ?? []
  const actionDossierActions = actionDossier.actions ?? []
  const templateErrors = [
    ...(templatePack.errors ?? []),
    ...((templatePack.files ?? []).flatMap(file => file.errors ?? []))
  ]

  const assertions = {
    actionDossierCurrentAndPassed: actionDossier?.schemaVersion === 'devhub-r9-open-gate-action-dossier-v1' &&
      actionDossier?.proofKind === 'r9-open-gate-action-dossier' &&
      actionDossier?.allPassed === true &&
      closureState !== null &&
      actionDossier?.actionSummary?.actionCount === closureState.openGateIds.length &&
      sameMembers(actionDossierActions.map(action => action?.id), closureState.openGateIds) &&
      actionDossier?.selfTest?.failedCaseCount === 0,
    actionDossierRequiresActionSafePreflightCommandIdentities:
      actionDossier?.assertions?.actionSafePreflightCommandIdentitiesCurrent === true,
    actionDossierRequiresActionForbiddenCommandIdentities:
      actionDossier?.assertions?.actionDefaultForbiddenCommandIdentitiesCurrent === true,
    ownerEvidenceCurrentAndPassed: ownerEvidence?.schemaVersion === 'devhub-r9-owner-evidence-submissions-proof-v1' &&
      ownerEvidence?.proofKind === 'r9-owner-evidence-submissions' &&
      ownerEvidence?.allPassed === true &&
      ownerEvidence?.selfTest?.failedCaseCount === 0 &&
      ownerEvidence?.assertions?.coverageMatrixCoversEveryRequiredAction === true,
    finalReadinessStillRejectsCompletion: finalReadiness?.schemaVersion === 'devhub-r9-open-gates-readiness-v1' &&
      finalReadiness?.proofKind === 'r9-open-gates-readiness' &&
      (finalReadiness?.allPassed === true || allowFinalReadinessRefreshBootstrap) &&
      finalReadiness?.readyToClaimR9Complete === false &&
      closureState !== null &&
      closureState.openGateIds.length > 0,
    templatePackProofIsScaffoldingOnly: templateProof?.schemaVersion === 'devhub-r9-owner-evidence-submissions-proof-v1' &&
      templateProof?.proofKind === 'r9-owner-evidence-submissions' &&
      templateProof?.allPassed === true &&
      templateProof?.submissionSummary?.acceptedSubmissionCount === 0 &&
      templateProof?.submissionSummary?.templateErrorCount === 0 &&
      templateProof?.submissionSummary?.skippedTemplateFileCount === REQUIRED_TEMPLATE_COUNT,
    templatePackCoversEveryRequiredKind: templateErrors.length === 0 &&
      templatePairs.length === REQUIRED_TEMPLATE_COUNT &&
      templatePairs.every(pair => pair.templatePaths.length === 1),
    operatorPlanCoversEveryOpenGate: operatorPlan.length === CANONICAL_CONTRACT.length &&
      sameMembers(operatorPlan.map(row => row.gateId), OPEN_GATE_IDS) &&
      sameMembers(operatorPlan.map(row => row.ownerActionId), OWNER_ACTION_IDS) &&
      closureState !== null &&
      sameMembers(actionDossierActions.map(action => action?.id), closureState.openGateIds),
    operatorPlanHasSafePreflightForEveryAction: operatorPlan.every(row =>
      typeof row.actionDossier?.safePreflightCommand === 'string' &&
      row.actionDossier.safePreflightCommand.trim().length > 0
    ),
    operatorPlanSafePreflightCommandIdentitiesCurrent:
      operatorPlanSafePreflightCommandIdentitiesCurrent(operatorPlan),
    operatorPlanPreservesDefaultForbiddenCommands: operatorPlan.every(row =>
      Array.isArray(row.actionDossier?.defaultForbiddenCommands)
    ),
    operatorPlanDefaultForbiddenCommandIdentitiesCurrent:
      operatorPlanDefaultForbiddenCommandIdentitiesCurrent(operatorPlan),
    closedGateRunbookContextsBoundToFinalReadiness: closureState !== null &&
      operatorPlan
        .filter(row => closureState.closureReadyGateIds.includes(row.gateId))
        .every(row => row.actionDossier?.contextSource === 'final-readiness-closed-gate'),
    operatorPlanKeepsGateClosureFalse: operatorPlan.every(row => row.productGateClosed === false) &&
      coverageRows.every(row => row.productGateClosed === false) &&
      finalReadiness?.readyToClaimR9Complete === false,
    environmentRequirementsMatchCanonicalContract: CANONICAL_CONTRACT.every(contract => {
      const action = operatorPlan.find(item => item.ownerActionId === contract.ownerActionId)?.actionDossier
      const coverage = coverageRows.find(item => item.ownerActionId === contract.ownerActionId)
      return sameObject(actionDossierFlags(action), contract.environmentRequirements) &&
        sameObject(coverageFlags(coverage), contract.environmentRequirements)
    }),
    allMissingKindsHaveTemplatePaths: operatorPlan.every(row =>
      row.missingRawEvidenceKinds.every(kind => (row.requiredTemplateFiles[kind] ?? []).length === 1)
    ),
    executionPackCoversEveryOwnerAction: executionPack.rows.length === CANONICAL_CONTRACT.length &&
      sameMembers(executionPack.rows.map(row => row.gateId), OPEN_GATE_IDS) &&
      sameMembers(executionPack.rows.map(row => row.ownerActionId), OWNER_ACTION_IDS),
    executionPackHasSubmissionVerifierForEveryAction: verifierCommandIsCurrent(executionPack.submissionVerifierCommand) &&
      executionPack.rows.every(row => verifierCommandIsCurrent(row.commands?.submissionVerifierCommand)),
    executionPackRequiresCurrentRevisionForEveryAction: executionPackRequiresCurrentRevision(executionPack, ownerEvidence),
    executionPackPreservesNonClosureBoundary: executionPack.closureBoundary?.readyToClaimR9Complete === false &&
      executionPack.closureBoundary?.productGateClosed === false &&
      executionPack.rows.every(row =>
        row.productGateClosed === false &&
        row.closureBoundary?.readyToClaimR9Complete === false &&
        row.closureBoundary?.productGateClosed === false
    ),
    executionPackIncludesRawEvidenceReviewContract: executionPackIncludesRawEvidenceReviewContract(executionPack),
    executionPackIncludesRawEvidenceSemanticReviewRules: executionPackIncludesRawEvidenceSemanticReviewRules(executionPack),
    executionPackIncludesPortableBoundArtifactPathRules: executionPackIncludesPortableBoundArtifactPathRules(executionPack),
    executionPackIncludesSubmissionReviewChecklist: executionPackIncludesSubmissionReviewChecklist(executionPack),
    executionPackIncludesSubmissionPacketPlan: executionPackIncludesSubmissionPacketPlan(executionPack),
    executionPackUsesSafeSubmissionFileIdentities: executionPackUsesSafeSubmissionFileIdentities(executionPack),
    executionPackQuarantinesDefaultForbiddenCommands: executionPackQuarantinesDefaultForbiddenCommands(executionPack, operatorPlan),
    executionPackSafePreflightCommandsNoWindowOnly: executionPackSafePreflightCommandsNoWindowOnly(executionPack),
    executionPackUsesCurrentSafePreflightCommandIdentities:
      executionPackUsesCurrentSafePreflightCommandIdentities(executionPack),
    executionPackBindsSubmissionPacketsToTemplateFiles: executionPackBindsSubmissionPacketsToTemplateFiles(executionPack),
    executionPackBindsActionDossierContext: executionPackBindsActionDossierContext(executionPack, operatorPlan),
    executionPackRequiresIndependentClosureReviewDecision: executionPackRequiresIndependentClosureReviewDecision(executionPack),
    executionPackUsesSafeClosureReviewDecisionFileIdentities: executionPackUsesSafeClosureReviewDecisionFileIdentities(executionPack),
    currentIncomingEvidenceIsNotTemplatePackProof: CURRENT.currentIncomingOwnerEvidence !== CURRENT.templatePackProof &&
      ownerEvidence?.submissionSummary?.acceptedSubmissionCount !== undefined
  }

  return {
    assertions,
    operatorPlan,
    executionPack,
    templatePairs,
    summary: {
      openGateCount: OPEN_GATE_IDS.length,
      remainingOpenGateCount: closureState?.openGateIds.length ?? null,
      remainingOpenGateIds: closureState?.openGateIds ?? null,
      closureReadyGateCount: closureState?.closureReadyGateIds.length ?? null,
      closureReadyGateIds: closureState?.closureReadyGateIds ?? null,
      ownerActionCount: OWNER_ACTION_IDS.length,
      requiredRawEvidenceKindCount: REQUIRED_RAW_EVIDENCE_KINDS.length,
      templateFileCount: templatePack.files.length,
      executionPackRowCount: executionPack.rows.length,
      reviewChecklistItemCount: REQUIRED_REVIEW_CHECKLIST_IDS.length,
      executionPackRowsWithReviewChecklist: executionPack.rows.filter(row =>
        reviewChecklistIsCurrent(row.reviewChecklist, row)
      ).length,
      submissionPacketCount: executionPack.submissionPackets.length,
      submissionPacketFileCount: executionPack.submissionPackets.reduce((sum, packet) => sum + packet.evidenceFiles.length, 0),
      submissionPacketTemplateBindingCount: executionPack.submissionPackets.reduce((sum, packet) =>
        sum + packet.evidenceFiles.reduce((fileSum, filePlan) =>
          fileSum + (Array.isArray(filePlan.templateFileBindings) ? filePlan.templateFileBindings.length : 0), 0), 0),
      submissionPacketUniqueFileNameCount: new Set(executionPack.submissionPackets.flatMap(submissionPacketFileNames)).size,
      executionPackRowsWithSafeSubmissionFileIdentities: executionPack.rows.filter(row =>
        submissionPacketHasSafeFileIdentities(row.submissionPacket, row)
      ).length,
      submissionPacketsWithSafeFileIdentities: executionPack.submissionPackets.filter(packet => {
        const row = executionPack.rows.find(candidate => candidate.ownerActionId === packet.ownerActionId)
        return row && submissionPacketHasSafeFileIdentities(packet, row)
      }).length,
      executionPackRowsWithSubmissionPacketPlan: executionPack.rows.filter(row =>
        submissionPacketIsCurrent(row.submissionPacket, row, executionPack)
      ).length,
      executionPackRowsWithForbiddenCommandQuarantine: executionPack.rows.filter(row =>
        commandPlanQuarantinesDefaultForbiddenCommands(row.commands) &&
        commandPlanQuarantinesDefaultForbiddenCommands(row.submissionPacket?.commands)
      ).length,
      submissionPacketsWithForbiddenCommandQuarantine: executionPack.submissionPackets.filter(packet =>
        commandPlanQuarantinesDefaultForbiddenCommands(packet.commands)
      ).length,
      executionPackRowsWithNoWindowSafePreflight: executionPack.rows.filter(row =>
        commandPlanKeepsSafePreflightNoWindow(row.commands) &&
        commandPlanKeepsSafePreflightNoWindow(row.submissionPacket?.commands)
      ).length,
      submissionPacketsWithNoWindowSafePreflight: executionPack.submissionPackets.filter(packet =>
        commandPlanKeepsSafePreflightNoWindow(packet.commands)
      ).length,
      operatorPlanRowsWithCurrentSafePreflightCommandIdentities: operatorPlan.filter(row =>
        safePreflightCommandMatchesOwnerAction(row.ownerActionId, row.actionDossier?.safePreflightCommand)
      ).length,
      executionPackRowsWithCurrentSafePreflightCommandIdentities: executionPack.rows.filter(row =>
        commandPlanUsesCurrentSafePreflightCommand(row.ownerActionId, row.commands) &&
        commandPlanUsesCurrentSafePreflightCommand(row.ownerActionId, row.submissionPacket?.commands)
      ).length,
      submissionPacketsWithCurrentSafePreflightCommandIdentities: executionPack.submissionPackets.filter(packet =>
        commandPlanUsesCurrentSafePreflightCommand(packet.ownerActionId, packet.commands)
      ).length,
      operatorPlanRowsWithCurrentDefaultForbiddenCommandIdentities: operatorPlan.filter(row =>
        defaultForbiddenCommandsMatchOwnerAction(row.ownerActionId, row.actionDossier?.defaultForbiddenCommands)
      ).length,
      executionPackRowsWithCurrentDefaultForbiddenCommandIdentities: executionPack.rows.filter(row =>
        defaultForbiddenCommandsMatchOwnerAction(row.ownerActionId, row.commands?.defaultForbiddenCommands)
      ).length,
      submissionPacketsWithCurrentDefaultForbiddenCommandIdentities: executionPack.submissionPackets.filter(packet =>
        defaultForbiddenCommandsMatchOwnerAction(packet.ownerActionId, packet.commands?.defaultForbiddenCommands)
      ).length,
      executionPackRowsWithTemplateBoundSubmissionPackets: executionPack.rows.filter(row =>
        submissionPacketBindsTemplateFiles(row.submissionPacket, row)
      ).length,
      executionPackRowsWithActionDossierContext: executionPack.rows.filter(row => {
        const planRow = operatorPlan.find(candidate => candidate.ownerActionId === row.ownerActionId)
        return actionDossierContextIsCurrent(row.actionDossierContext, actionDossierContextFromPlanRow(planRow))
      }).length,
      executionPackRowsWithClosureReviewDecisionBoundary: executionPack.rows.filter(row =>
        closureReviewDecisionRequirementIsCurrent(row.closureBoundary?.closureReviewDecision, row) &&
        closureReviewDecisionRequirementIsCurrent(row.submissionPacket?.closureBoundary?.closureReviewDecision, row)
      ).length,
      closureReviewDecisionFileCount: executionPack.submissionPackets
        .map(packet => packet.closureBoundary?.closureReviewDecision?.plannedDecisionFileName)
        .filter(Boolean).length,
      closureReviewDecisionUniqueFileNameCount: new Set(executionPack.submissionPackets
        .map(packet => packet.closureBoundary?.closureReviewDecision?.plannedDecisionFileName)
        .filter(Boolean)).size,
      executionPackRowsWithSafeClosureReviewDecisionFileIdentity: executionPack.rows.filter(row =>
        closureReviewDecisionRequirementHasSafeFileIdentity(row.closureBoundary?.closureReviewDecision, row) &&
        closureReviewDecisionRequirementHasSafeFileIdentity(row.submissionPacket?.closureBoundary?.closureReviewDecision, row)
      ).length,
      requiredRawEvidenceSemanticRuleCount: Object.values(REQUIRED_RAW_SEMANTIC_RULES_BY_KIND)
        .reduce((sum, rules) => sum + rules.length, 0),
      executionPackRowsWithSemanticReviewRules: executionPack.rows.filter(row =>
        row.requiredRawEvidenceKinds.every(kind =>
          sameMembers(row.requiredSemanticRulesByKind?.[kind], REQUIRED_RAW_SEMANTIC_RULES_BY_KIND[kind] ?? [])
        )
      ).length,
      submissionPacketsWithSemanticReviewRules: executionPack.submissionPackets.filter(packet =>
        (Array.isArray(packet.evidenceFiles) ? packet.evidenceFiles : []).every(filePlan =>
          sameMembers(filePlan.requiredSemanticRules, REQUIRED_RAW_SEMANTIC_RULES_BY_KIND[filePlan.rawEvidenceKind] ?? [])
        )
      ).length,
      executionPackRowsWithPortableBoundArtifactPathRules: executionPack.rows.filter(row =>
        row.requiredRawEvidenceKinds.every(kind =>
          semanticRulesCarryPortableBoundArtifactPath(row.requiredSemanticRulesByKind?.[kind])
        )
      ).length,
      submissionPacketsWithPortableBoundArtifactPathRules: executionPack.submissionPackets.filter(packet =>
        (Array.isArray(packet.evidenceFiles) ? packet.evidenceFiles : []).every(filePlan =>
          semanticRulesCarryPortableBoundArtifactPath(filePlan.requiredSemanticRules)
        )
      ).length,
      submissionPacketsWithActionDossierContext: executionPack.submissionPackets.filter(packet => {
        const row = executionPack.rows.find(candidate => candidate.ownerActionId === packet.ownerActionId)
        return row && actionDossierContextIsCurrent(packet.actionDossierContext, row.actionDossierContext)
      }).length,
      submissionPacketsWithClosureReviewDecisionBoundary: executionPack.submissionPackets.filter(packet => {
        const row = executionPack.rows.find(candidate => candidate.ownerActionId === packet.ownerActionId)
        return row && closureReviewDecisionRequirementIsCurrent(packet.closureBoundary?.closureReviewDecision, row)
      }).length,
      submissionPacketsWithSafeClosureReviewDecisionFileIdentity: executionPack.submissionPackets.filter(packet => {
        const row = executionPack.rows.find(candidate => candidate.ownerActionId === packet.ownerActionId)
        return row && closureReviewDecisionRequirementHasSafeFileIdentity(packet.closureBoundary?.closureReviewDecision, row)
      }).length,
      acceptedSubmissionCount: ownerEvidence?.submissionSummary?.acceptedSubmissionCount ?? null,
      missingRequiredEvidenceOwnerActionIds: ownerEvidence?.submissionSummary?.missingRequiredEvidenceOwnerActionIds ?? null,
      actionsReadyForSubmission: operatorPlan.filter(row => row.missingTemplateKinds.length === 0).length,
      actionsWithAcceptedEvidence: operatorPlan.filter(row => row.acceptedRawEvidenceKinds.length > 0).length
    },
    templatePackSummary: {
      templatePackDir: templatePack.templatePackDir,
      errors: templateErrors,
      files: templatePack.files
    }
  }
}

function buildReport(inputs, {
  generatedAt = new Date(),
  selfTest = null,
  allowFinalReadinessRefreshBootstrap = false,
  submissionVerifierCommand = OWNER_EVIDENCE_SUBMISSION_VERIFIER_COMMAND
} = {}) {
  const evaluation = evaluate(inputs, { allowFinalReadinessRefreshBootstrap, submissionVerifierCommand })
  const allAssertionsPassed = Object.values(evaluation.assertions).every(Boolean)
  return {
    schemaVersion: SCHEMA_VERSION,
    generatedAt: generatedAt.toISOString(),
    proofKind: PROOF_KIND,
    allPassed: allAssertionsPassed && (selfTest?.failedCaseCount ?? 0) === 0,
    finalReadinessRefreshBootstrap: allowFinalReadinessRefreshBootstrap && inputs.finalReadiness?.allPassed !== true,
    currentEvidence: {
      ...CURRENT,
      openGateCount: OPEN_GATE_IDS.length,
      remainingOpenGateCount: evaluation.summary.remainingOpenGateCount,
      remainingOpenGateIds: evaluation.summary.remainingOpenGateIds,
      closureReadyGateCount: evaluation.summary.closureReadyGateCount,
      closureReadyGateIds: evaluation.summary.closureReadyGateIds,
      ownerActionCount: OWNER_ACTION_IDS.length,
      requiredRawEvidenceKindCount: REQUIRED_RAW_EVIDENCE_KINDS.length
    },
    summary: evaluation.summary,
    operatorPlan: evaluation.operatorPlan,
    executionPack: evaluation.executionPack,
    templatePack: evaluation.templatePackSummary,
    assertions: evaluation.assertions,
    selfTest,
    limitations: [
      'This proof reads current JSON artifacts and template files only.',
      'It does not submit owner evidence, run Electron, run pnpm dev, open Windows Terminal, perform packet capture, run auth-backed CLI tasks, or perform manual recording.',
      'It verifies operator evidence collection readiness and the owner-evidence execution pack, but must not be interpreted as product gate closure.'
    ]
  }
}

function buildInputsFromDisk() {
  return {
    actionDossier: readJson(CURRENT.actionDossier),
    ownerEvidence: readJson(CURRENT.currentIncomingOwnerEvidence),
    templateProof: readJson(CURRENT.templatePackProof),
    finalReadiness: readJson(CURRENT.finalReadiness),
    templatePack: readTemplatePack(CURRENT.templatePackDir)
  }
}

function baseFixtures() {
  const coverageMatrix = CANONICAL_CONTRACT.map(contract => ({
    ownerActionId: contract.ownerActionId,
    gateId: contract.gateId,
    status: 'missing-required-kinds',
    productGateClosed: false,
    requiredRawEvidenceKinds: [...contract.requiredRawEvidenceKinds],
    acceptedRawEvidenceKinds: [],
    missingRawEvidenceKinds: [...contract.requiredRawEvidenceKinds],
    acceptedSubmissionCount: 0,
    rejectedSubmissionCount: 0,
    environmentRequirements: structuredClone(contract.environmentRequirements),
    requiredObservationKeysByKind: Object.fromEntries(contract.requiredRawEvidenceKinds.map(kind => [
      kind,
      [...(REQUIRED_RAW_OBSERVATION_KEYS_BY_KIND[kind] ?? [])]
    ]))
  }))
  const actions = CANONICAL_CONTRACT.map((contract, index) => ({
    id: contract.gateId,
    order: index + 1,
    ownerActionId: contract.ownerActionId,
    requiredCondition: `Required condition for ${contract.ownerActionId}`,
    nextEvidenceCommand: `<operator command for ${contract.ownerActionId}>`,
    safePreflightCommand: requiredSafePreflightCommandForOwnerAction(contract.ownerActionId),
    requiresAdministrator: contract.environmentRequirements.administrator,
    requiresVisibleTerminal: contract.environmentRequirements.visibleTerminalAuthorized,
    requiresPnpmDev: contract.environmentRequirements.pnpmDevAuthorized,
    requiresAuthBackedCli: contract.environmentRequirements.authBackedCli,
    requiresManualRecording: contract.environmentRequirements.manualRecording,
    requiresMultiHostMatrix: contract.environmentRequirements.multiHostMatrix,
    defaultForbiddenCommands: requiredDefaultForbiddenCommandsForOwnerAction(contract.ownerActionId),
    currentBoundary: 'Fixture boundary.'
  }))
  let templateFileIndex = 0
  const templateFiles = CANONICAL_CONTRACT.flatMap(contract => contract.requiredRawEvidenceKinds.map(kind => {
    templateFileIndex += 1
    return {
      fileName: `${contract.ownerActionId}-${kind}.template.json`,
      path: `artifacts/templates/${contract.ownerActionId}-${kind}.template.json`,
      sha256: `${(templateFileIndex % 10).toString(16)}`.repeat(64),
      sizeBytes: 1024 + templateFileIndex,
      mtime: `2026-06-09T00:${String(templateFileIndex).padStart(2, '0')}:00.000Z`,
      schemaVersion: SUBMISSION_TEMPLATE_SCHEMA_VERSION,
      templateOnly: true,
      doNotSubmitAsEvidence: true,
      pairs: [{
        ownerActionId: contract.ownerActionId,
        gateId: contract.gateId,
        rawEvidenceKind: kind,
        key: requiredPairKey(contract.ownerActionId, kind)
      }],
      errors: []
    }
  }))

  return {
      actionDossier: {
      schemaVersion: 'devhub-r9-open-gate-action-dossier-v1',
      proofKind: 'r9-open-gate-action-dossier',
      allPassed: true,
      actionSummary: { actionCount: CANONICAL_CONTRACT.length },
      actions,
      assertions: {
        actionSafePreflightCommandIdentitiesCurrent: true,
        actionDefaultForbiddenCommandIdentitiesCurrent: true
      },
      selfTest: { caseCount: 15, failedCaseCount: 0 }
    },
    ownerEvidence: {
      schemaVersion: 'devhub-r9-owner-evidence-submissions-proof-v1',
      proofKind: 'r9-owner-evidence-submissions',
      allPassed: true,
      currentRevision: {
        available: true,
        branch: 'r9/0602-impl',
        commit: 'a'.repeat(40)
      },
      submissionSummary: {
        acceptedSubmissionCount: 0,
        templateErrorCount: 0,
        skippedTemplateFileCount: 1,
        missingRequiredEvidenceOwnerActionIds: [...OWNER_ACTION_IDS]
      },
      coverageMatrix,
      assertions: {
        coverageMatrixCoversEveryRequiredAction: true,
        coverageMatrixDoesNotCloseProductGates: true,
        acceptedSubmissionsMatchCurrentRevision: true
      },
      selfTest: { caseCount: 46, failedCaseCount: 0 }
    },
    templateProof: {
      schemaVersion: 'devhub-r9-owner-evidence-submissions-proof-v1',
      proofKind: 'r9-owner-evidence-submissions',
      allPassed: true,
      submissionSummary: {
        acceptedSubmissionCount: 0,
        templateErrorCount: 0,
        skippedTemplateFileCount: REQUIRED_TEMPLATE_COUNT
      }
    },
    finalReadiness: {
      schemaVersion: 'devhub-r9-open-gates-readiness-v1',
      proofKind: 'r9-open-gates-readiness',
      allPassed: true,
      readyToClaimR9Complete: false,
      completionGuard: {
        openGateCount: OPEN_GATE_IDS.length,
        openGateIds: [...OPEN_GATE_IDS],
        closureReadyOwnerActionCount: 0,
        closureReadyOwnerActionIds: [],
        closureReadyGateCount: 0,
        closureReadyGateIds: []
      },
      gates: CANONICAL_CONTRACT.map(contract => ({
        id: contract.gateId,
        productGateClosed: false,
        currentEvidence: 'Current owner evidence is still pending.',
        closeRequirement: `Close requirement for ${contract.ownerActionId}`
      })),
      assertions: {
        ownerEvidenceClosureReviewContractCurrent: true,
        productGateClosuresMatchOwnerEvidenceClosureDecisions: true
      }
    },
    templatePack: {
      templatePackDir: CURRENT.templatePackDir,
      files: templateFiles,
      errors: []
    }
  }
}

function selfTestCase(name, mutate, expectedFailedAssertions, options = {}) {
  const fixtures = baseFixtures()
  mutate(fixtures)
  const report = buildReport(fixtures, options)
  if (typeof options.mutateReport === 'function') {
    options.mutateReport(report)
    report.assertions.executionPackIncludesSubmissionReviewChecklist =
      executionPackIncludesSubmissionReviewChecklist(report.executionPack)
    report.assertions.executionPackIncludesRawEvidenceReviewContract =
      executionPackIncludesRawEvidenceReviewContract(report.executionPack)
    report.assertions.executionPackIncludesRawEvidenceSemanticReviewRules =
      executionPackIncludesRawEvidenceSemanticReviewRules(report.executionPack)
    report.assertions.executionPackIncludesPortableBoundArtifactPathRules =
      executionPackIncludesPortableBoundArtifactPathRules(report.executionPack)
    report.assertions.executionPackIncludesSubmissionPacketPlan =
      executionPackIncludesSubmissionPacketPlan(report.executionPack)
    report.assertions.executionPackUsesSafeSubmissionFileIdentities =
      executionPackUsesSafeSubmissionFileIdentities(report.executionPack)
    report.assertions.executionPackQuarantinesDefaultForbiddenCommands =
      executionPackQuarantinesDefaultForbiddenCommands(report.executionPack, report.operatorPlan)
    report.assertions.executionPackSafePreflightCommandsNoWindowOnly =
      executionPackSafePreflightCommandsNoWindowOnly(report.executionPack)
    report.assertions.operatorPlanSafePreflightCommandIdentitiesCurrent =
      operatorPlanSafePreflightCommandIdentitiesCurrent(report.operatorPlan)
    report.assertions.executionPackUsesCurrentSafePreflightCommandIdentities =
      executionPackUsesCurrentSafePreflightCommandIdentities(report.executionPack)
    report.assertions.operatorPlanDefaultForbiddenCommandIdentitiesCurrent =
      operatorPlanDefaultForbiddenCommandIdentitiesCurrent(report.operatorPlan)
    report.assertions.executionPackBindsSubmissionPacketsToTemplateFiles =
      executionPackBindsSubmissionPacketsToTemplateFiles(report.executionPack)
    report.assertions.executionPackBindsActionDossierContext =
      executionPackBindsActionDossierContext(report.executionPack, report.operatorPlan)
    report.assertions.executionPackRequiresIndependentClosureReviewDecision =
      executionPackRequiresIndependentClosureReviewDecision(report.executionPack)
    report.assertions.executionPackUsesSafeClosureReviewDecisionFileIdentities =
      executionPackUsesSafeClosureReviewDecisionFileIdentities(report.executionPack)
    report.allPassed = Object.values(report.assertions).every(Boolean)
  }
  assert.equal(report.allPassed, false, `${name} should fail operator readiness`)
  for (const assertionName of expectedFailedAssertions) {
    assert.equal(report.assertions[assertionName], false, `${name} should fail ${assertionName}`)
  }
}

function runSelfTest() {
  const cases = [
    {
      name: 'base fixtures pass',
      run: () => {
        const report = buildReport(baseFixtures())
        assert.equal(report.allPassed, true)
        assert.equal(report.summary.openGateCount, 7)
        assert.equal(report.summary.requiredRawEvidenceKindCount, 8)
        assert.equal(report.summary.executionPackRowCount, 7)

        const closureFixtures = baseFixtures()
        const closedContract = CANONICAL_CONTRACT[1]
        const remainingGateIds = OPEN_GATE_IDS.filter(gateId => gateId !== closedContract.gateId)
        closureFixtures.actionDossier.actions = closureFixtures.actionDossier.actions
          .filter(action => action.id !== closedContract.gateId)
        closureFixtures.actionDossier.actionSummary.actionCount = remainingGateIds.length
        closureFixtures.finalReadiness.completionGuard = {
          openGateCount: remainingGateIds.length,
          openGateIds: remainingGateIds,
          closureReadyOwnerActionCount: 1,
          closureReadyOwnerActionIds: [closedContract.ownerActionId],
          closureReadyGateCount: 1,
          closureReadyGateIds: [closedContract.gateId]
        }
        closureFixtures.finalReadiness.gates = CANONICAL_CONTRACT.map(contract => ({
          id: contract.gateId,
          productGateClosed: contract.gateId === closedContract.gateId,
          currentEvidence: contract.gateId === closedContract.gateId
            ? 'Independent closure review approved the current hash-bound evidence.'
            : 'Current owner evidence is still pending.',
          closeRequirement: `Close requirement for ${contract.ownerActionId}`
        }))
        closureFixtures.finalReadiness.assertions = {
          ownerEvidenceClosureReviewContractCurrent: true,
          productGateClosuresMatchOwnerEvidenceClosureDecisions: true
        }
        const closureReport = buildReport(closureFixtures)
        assert.equal(closureReport.allPassed, true, JSON.stringify(
          Object.entries(closureReport.assertions).filter(([, passed]) => passed !== true).map(([name]) => name)
        ))
        assert.equal(closureReport.summary.remainingOpenGateCount, remainingGateIds.length)
        assert.equal(closureReport.summary.executionPackRowCount, CANONICAL_CONTRACT.length)
      }
    },
    {
      name: 'failed canonical operator readiness report writes sidecar without clobbering passing final artifact',
      run: () => {
        const tempRoot = mkdtempSync(join(tmpdir(), 'devhub-r9-owner-evidence-operator-readiness-'))
        try {
          const artifactRoot = join(tempRoot, 'artifacts')
          const canonicalPath = canonicalOperatorReadinessReportPath(artifactRoot)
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
            assertions: { finalReadinessStillRejectsCompletion: false }
          }
          const writeResult = writeReport(canonicalPath, failingReport, { artifactRoot })
          assert.equal(writeResult.preservedCanonical, true)
          assert.notEqual(writeResult.reportPath, canonicalPath)
          assert.match(writeResult.reportPath, /\.failed-/u)
          assert.deepEqual(readAbsoluteJsonOrNull(canonicalPath), passingReport)
          assert.deepEqual(readAbsoluteJsonOrNull(writeResult.reportPath), failingReport)
        } finally {
          rmSync(tempRoot, { recursive: true, force: true })
        }
      }
    },
    {
      name: 'missing template file is rejected',
      run: () => selfTestCase('missing template file', fixtures => {
        fixtures.templatePack.files.pop()
      }, ['templatePackCoversEveryRequiredKind', 'allMissingKindsHaveTemplatePaths'])
    },
    {
      name: 'malformed template marker is rejected',
      run: () => selfTestCase('malformed template marker', fixtures => {
        fixtures.templatePack.files[0].templateOnly = false
        fixtures.templatePack.files[0].errors.push('templateOnly must be true')
      }, ['templatePackCoversEveryRequiredKind'])
    },
    {
      name: 'missing action dossier row is rejected',
      run: () => selfTestCase('missing action dossier row', fixtures => {
        fixtures.actionDossier.actions.pop()
      }, [
        'operatorPlanHasSafePreflightForEveryAction',
        'operatorPlanSafePreflightCommandIdentitiesCurrent',
        'environmentRequirementsMatchCanonicalContract'
      ])
    },
    {
      name: 'owner evidence coverage cannot close product gate',
      run: () => selfTestCase('owner evidence coverage cannot close product gate', fixtures => {
        fixtures.ownerEvidence.coverageMatrix[0].productGateClosed = true
      }, ['operatorPlanKeepsGateClosureFalse'])
    },
    {
      name: 'template-pack proof cannot accept submissions',
      run: () => selfTestCase('template-pack proof cannot accept submissions', fixtures => {
        fixtures.templateProof.submissionSummary.acceptedSubmissionCount = 1
      }, ['templatePackProofIsScaffoldingOnly'])
    },
    {
      name: 'environment flag drift is rejected',
      run: () => selfTestCase('environment flag drift', fixtures => {
        fixtures.actionDossier.actions[0].requiresAdministrator = false
      }, ['environmentRequirementsMatchCanonicalContract'])
    },
    {
      name: 'safe preflight command is required',
      run: () => selfTestCase('safe preflight command is required', fixtures => {
        fixtures.actionDossier.actions[1].safePreflightCommand = ''
      }, ['operatorPlanHasSafePreflightForEveryAction', 'operatorPlanSafePreflightCommandIdentitiesCurrent'])
    },
    {
      name: 'action dossier safe preflight identity assertion is required',
      run: () => selfTestCase('action dossier safe preflight identity assertion is required', fixtures => {
        fixtures.actionDossier.assertions.actionSafePreflightCommandIdentitiesCurrent = false
      }, ['actionDossierRequiresActionSafePreflightCommandIdentities'])
    },
    {
      name: 'operator plan safe preflight identity drift is rejected',
      run: () => selfTestCase('operator plan safe preflight identity drift is rejected', fixtures => {
        fixtures.actionDossier.actions[2].safePreflightCommand = 'pnpm verify:r9-real-cli-readiness -- --stale-safe-preflight'
      }, ['operatorPlanSafePreflightCommandIdentitiesCurrent'])
    },
    {
      name: 'action dossier forbidden command identity assertion is required',
      run: () => selfTestCase('action dossier forbidden command identity assertion is required', fixtures => {
        fixtures.actionDossier.assertions.actionDefaultForbiddenCommandIdentitiesCurrent = false
      }, ['actionDossierRequiresActionForbiddenCommandIdentities'])
    },
    {
      name: 'operator plan default-forbidden command identity drift is rejected',
      run: () => selfTestCase('operator plan default-forbidden command identity drift is rejected', fixtures => {
        fixtures.actionDossier.actions[0].defaultForbiddenCommands = ['pnpm dev']
      }, ['operatorPlanDefaultForbiddenCommandIdentitiesCurrent'])
    },
    {
      name: 'final readiness cannot claim completion',
      run: () => selfTestCase('final readiness cannot claim completion', fixtures => {
        fixtures.finalReadiness.readyToClaimR9Complete = true
      }, ['finalReadinessStillRejectsCompletion', 'operatorPlanKeepsGateClosureFalse'])
    },
    {
      name: 'execution pack submission verifier command is required',
      run: () => selfTestCase('execution pack submission verifier command is required', () => {}, [
        'executionPackHasSubmissionVerifierForEveryAction'
      ], { submissionVerifierCommand: 'pnpm verify:r9-owner-evidence-submissions' })
    },
    {
      name: 'execution pack current revision is required',
      run: () => selfTestCase('execution pack current revision is required', fixtures => {
        fixtures.ownerEvidence.currentRevision.commit = 'not-a-full-commit'
      }, ['executionPackRequiresCurrentRevisionForEveryAction'])
    },
    {
      name: 'execution pack current revision assertion is required',
      run: () => selfTestCase('execution pack current revision assertion is required', fixtures => {
        fixtures.ownerEvidence.assertions.acceptedSubmissionsMatchCurrentRevision = false
      }, ['executionPackRequiresCurrentRevisionForEveryAction'])
    },
    {
      name: 'execution pack raw-evidence review contract is required',
      run: () => selfTestCase('execution pack raw-evidence review contract is required', fixtures => {
        delete fixtures.ownerEvidence.coverageMatrix[0].requiredObservationKeysByKind['zero-egress-capture-report']
      }, ['executionPackIncludesRawEvidenceReviewContract'])
    },
    {
      name: 'execution pack raw-evidence semantic review rules are required',
      run: () => selfTestCase('execution pack raw-evidence semantic review rules are required', () => {}, [
        'executionPackIncludesRawEvidenceSemanticReviewRules'
      ], {
        mutateReport: report => {
          delete report.executionPack.rows[0].requiredSemanticRulesByKind['zero-egress-capture-report']
        }
      })
    },
    {
      name: 'execution pack portable bound-artifact path guidance is required',
      run: () => selfTestCase('execution pack portable bound-artifact path guidance is required', () => {}, [
        'executionPackIncludesRawEvidenceSemanticReviewRules',
        'executionPackIncludesPortableBoundArtifactPathRules'
      ], {
        mutateReport: report => {
          const staleRule = 'raw evidence observations.captureArtifact must bind a real zero-egress capture artifact by relative path, sha256, byte size, and mtime'
          report.executionPack.rows[0].requiredSemanticRulesByKind['zero-egress-capture-report'] =
            report.executionPack.rows[0].requiredSemanticRulesByKind['zero-egress-capture-report']
              .map(rule => rule.includes(REQUIRED_BOUND_ARTIFACT_PATH_RULE_DETAIL) ? staleRule : rule)
          report.executionPack.submissionPackets[0].evidenceFiles[0].requiredSemanticRules =
            report.executionPack.submissionPackets[0].evidenceFiles[0].requiredSemanticRules
              .map(rule => rule.includes(REQUIRED_BOUND_ARTIFACT_PATH_RULE_DETAIL) ? staleRule : rule)
        }
      })
    },
    {
      name: 'execution pack portable bound-artifact guidance names Windows path hazards',
      run: () => {
        const report = buildReport(baseFixtures())
        assert.equal(report.allPassed, true)
        const allRuleSets = report.executionPack.rows
          .flatMap(row => row.requiredRawEvidenceKinds.map(kind => row.requiredSemanticRulesByKind[kind]))
          .concat(report.executionPack.submissionPackets.flatMap(packet =>
            packet.evidenceFiles.map(filePlan => filePlan.requiredSemanticRules)
          ))
        assert(allRuleSets.every(semanticRulesCarryPortableBoundArtifactPath))
        const serializedRules = JSON.stringify(allRuleSets)
        for (const token of REQUIRED_BOUND_ARTIFACT_PATH_RULE_TOKENS) {
          assert(serializedRules.includes(token), `portable path guidance must mention ${token}`)
        }
      }
    },
    {
      name: 'execution pack submission review checklist is required',
      run: () => selfTestCase('execution pack submission review checklist is required', fixtures => {
        fixtures.ownerEvidence.coverageMatrix[0].requiredObservationKeysByKind['zero-egress-capture-report'] = [
          ...REQUIRED_RAW_OBSERVATION_KEYS_BY_KIND['zero-egress-capture-report']
        ]
      }, ['executionPackIncludesSubmissionReviewChecklist'], {
        submissionVerifierCommand: OWNER_EVIDENCE_SUBMISSION_VERIFIER_COMMAND,
        mutateReport: report => {
          report.executionPack.rows[0].reviewChecklist.pop()
        }
      })
    },
    {
      name: 'execution pack submission packet plan is required',
      run: () => selfTestCase('execution pack submission packet plan is required', () => {}, [
        'executionPackIncludesSubmissionPacketPlan'
      ], {
        mutateReport: report => {
          report.executionPack.submissionPackets[0].evidenceFiles[0].templatePaths = []
        }
      })
    },
    {
      name: 'execution pack default-forbidden commands remain quarantined',
      run: () => selfTestCase('execution pack default-forbidden commands remain quarantined', () => {}, [
        'executionPackQuarantinesDefaultForbiddenCommands'
      ], {
        mutateReport: report => {
          const row = report.executionPack.rows[0]
          const packet = report.executionPack.submissionPackets.find(item => item.ownerActionId === row.ownerActionId)
          const forbiddenCommand = row.commands.defaultForbiddenCommands[0]
          row.commands.safePreflightCommand = forbiddenCommand
          row.submissionPacket.commands.safePreflightCommand = forbiddenCommand
          packet.commands.safePreflightCommand = forbiddenCommand
        }
      })
    },
    {
      name: 'execution pack safe preflight command identity drift is rejected',
      run: () => selfTestCase('execution pack safe preflight command identity drift is rejected', () => {}, [
        'executionPackUsesCurrentSafePreflightCommandIdentities'
      ], {
        mutateReport: report => {
          const row = report.executionPack.rows[3]
          const packet = report.executionPack.submissionPackets.find(item => item.ownerActionId === row.ownerActionId)
          row.commands.safePreflightCommand = 'pnpm verify:r9-real-cli-readiness -- --stale-safe-preflight'
          row.submissionPacket.commands.safePreflightCommand = 'pnpm verify:r9-real-cli-readiness -- --stale-safe-preflight'
          packet.commands.safePreflightCommand = 'pnpm verify:r9-real-cli-readiness -- --stale-safe-preflight'
        }
      })
    },
    {
      name: 'execution pack safe preflight commands stay no-window only',
      run: () => selfTestCase('execution pack safe preflight commands stay no-window only', () => {}, [
        'executionPackSafePreflightCommandsNoWindowOnly'
      ], {
        mutateReport: report => {
          const row = report.executionPack.rows[2]
          const packet = report.executionPack.submissionPackets.find(item => item.ownerActionId === row.ownerActionId)
          const liveCommand = 'DEVHUB_ALLOW_VISIBLE_TERMINAL_BENCH=1 pnpm verify:request-continue-fresh-launch -- --open-terminal-ok'
          row.commands.safePreflightCommand = liveCommand
          row.submissionPacket.commands.safePreflightCommand = liveCommand
          packet.commands.safePreflightCommand = liveCommand
        }
      })
    },
    {
      name: 'execution pack submission file identities are unique and path-safe',
      run: () => selfTestCase('execution pack submission file identities are unique and path-safe', () => {}, [
        'executionPackIncludesSubmissionPacketPlan',
        'executionPackUsesSafeSubmissionFileIdentities'
      ], {
        mutateReport: report => {
          const row = report.executionPack.rows[1]
          const packet = report.executionPack.submissionPackets.find(item => item.ownerActionId === row.ownerActionId)
          row.submissionPacket.evidenceFiles[1].submissionWrapperFileName = '../escape.submission.json'
          packet.evidenceFiles[1].submissionWrapperFileName = row.submissionPacket.evidenceFiles[0].submissionWrapperFileName
        }
      })
    },
    {
      name: 'execution pack submission packet template file binding is required',
      run: () => selfTestCase('execution pack submission packet template file binding is required', () => {}, [
        'executionPackIncludesSubmissionPacketPlan',
        'executionPackBindsSubmissionPacketsToTemplateFiles'
      ], {
        mutateReport: report => {
          report.executionPack.rows[0].submissionPacket.evidenceFiles[0].templateFileBindings[0].sha256 = 'not-a-sha'
        }
      })
    },
    {
      name: 'execution pack action-dossier context is required',
      run: () => selfTestCase('execution pack action-dossier context is required', () => {}, [
        'executionPackBindsActionDossierContext'
      ], {
        mutateReport: report => {
          const staleBoundary = 'Stale boundary that no longer matches the action dossier.'
          const row = report.executionPack.rows[0]
          row.actionDossierContext.currentBoundary = staleBoundary
          row.submissionPacket.actionDossierContext.currentBoundary = staleBoundary
          const packet = report.executionPack.submissionPackets.find(item => item.ownerActionId === row.ownerActionId)
          packet.actionDossierContext.currentBoundary = staleBoundary
        }
      })
    },
    {
      name: 'execution pack independent closure review decision is required',
      run: () => selfTestCase('execution pack independent closure review decision is required', () => {}, [
        'executionPackIncludesSubmissionPacketPlan',
        'executionPackRequiresIndependentClosureReviewDecision'
      ], {
        mutateReport: report => {
          delete report.executionPack.closureBoundary.closureReviewDecision
          delete report.executionPack.rows[0].closureBoundary.closureReviewDecision
          delete report.executionPack.rows[0].submissionPacket.closureBoundary.closureReviewDecision
          const packet = report.executionPack.submissionPackets.find(item =>
            item.ownerActionId === report.executionPack.rows[0].ownerActionId
          )
          delete packet.closureBoundary.closureReviewDecision
        }
      })
    },
    {
      name: 'execution pack closure review decision file identities are unique and path-safe',
      run: () => selfTestCase('execution pack closure review decision file identities are unique and path-safe', () => {}, [
        'executionPackRequiresIndependentClosureReviewDecision',
        'executionPackUsesSafeClosureReviewDecisionFileIdentities'
      ], {
        mutateReport: report => {
          const row = report.executionPack.rows[0]
          row.closureBoundary.closureReviewDecision.plannedDecisionFileName = '../escape.closure-review-decision.json'
          row.submissionPacket.closureBoundary.closureReviewDecision.plannedDecisionFileName =
            row.submissionPacket.evidenceFiles[0].submissionWrapperFileName
          const packet = report.executionPack.submissionPackets.find(item =>
            item.ownerActionId === row.ownerActionId
          )
          packet.closureBoundary.closureReviewDecision.plannedDecisionFileName =
            row.submissionPacket.evidenceFiles[0].rawEvidenceFileName
        }
      })
    },
    {
      name: 'final readiness refresh bootstrap is explicit',
      run: () => {
        const fixtures = baseFixtures()
        fixtures.finalReadiness.allPassed = false
        const strictReport = buildReport(fixtures)
        assert.equal(strictReport.allPassed, false)
        assert.equal(strictReport.assertions.finalReadinessStillRejectsCompletion, false)
        const bootstrapReport = buildReport(fixtures, { allowFinalReadinessRefreshBootstrap: true })
        assert.equal(bootstrapReport.allPassed, true)
        assert.equal(bootstrapReport.finalReadinessRefreshBootstrap, true)
      }
    }
  ]

  const results = []
  for (const testCase of cases) {
    testCase.run()
    results.push({ name: testCase.name, passed: true })
  }
  return {
    caseCount: cases.length,
    failedCaseCount: 0,
    cases: results
  }
}

function canonicalOperatorReadinessReportPath(artifactRoot = artifactsDir) {
  return join(artifactRoot, 'r9-owner-evidence-operator-readiness', CURRENT_OPERATOR_READINESS_FINAL_FILE_NAME)
}

function failedOperatorReadinessSidecarPath(reportPath) {
  return reportPath.endsWith('.json')
    ? reportPath.replace(/\.json$/u, `.failed-${timestampForFile()}.json`)
    : `${reportPath}.failed-${timestampForFile()}.json`
}

function readAbsoluteJsonOrNull(filePath) {
  try {
    return existsSync(filePath) ? JSON.parse(readFileSync(filePath, 'utf8')) : null
  } catch {
    return null
  }
}

function writeReport(reportPath, report, options = {}) {
  const artifactRoot = options.artifactRoot ?? artifactsDir
  const canonicalPath = canonicalOperatorReadinessReportPath(artifactRoot)
  const existingCanonical = readAbsoluteJsonOrNull(canonicalPath)
  const preservedCanonical = !report.allPassed &&
    resolve(reportPath) === resolve(canonicalPath) &&
    existingCanonical?.schemaVersion === SCHEMA_VERSION &&
    existingCanonical?.proofKind === PROOF_KIND &&
    existingCanonical?.allPassed === true
  const path = preservedCanonical ? failedOperatorReadinessSidecarPath(reportPath) : reportPath
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
  return {
    reportPath: path,
    canonicalPath,
    preservedCanonical
  }
}

const args = parseArguments(process.argv.slice(2))

if (args.selfTest) {
  runSelfTest()
  console.log('R9 owner evidence operator readiness self-test passed.')
  process.exit(0)
}

const selfTest = runSelfTest()
const reportPath = args.reportPath ?? join(
  artifactsDir,
  'r9-owner-evidence-operator-readiness',
  `${timestampForFile()}-r9-owner-evidence-operator-readiness.json`
)
const report = buildReport(buildInputsFromDisk(), {
  selfTest,
  allowFinalReadinessRefreshBootstrap: shouldAllowFinalReadinessRefreshBootstrap(reportPath)
})
const writeResult = writeReport(reportPath, report)

if (!report.allPassed) {
  const preservationNote = writeResult.preservedCanonical
    ? `; preserved canonical final report at ${writeResult.canonicalPath}`
    : ''
  console.error('[DevHub][R9OwnerEvidenceOperatorReadiness] Proof failed:', `${writeResult.reportPath}${preservationNote}`)
  console.error(JSON.stringify(report.assertions, null, 2))
  process.exit(1)
}

console.log('[DevHub][R9OwnerEvidenceOperatorReadiness] Proof complete:', writeResult.reportPath)
