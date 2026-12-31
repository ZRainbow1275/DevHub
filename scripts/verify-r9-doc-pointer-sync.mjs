import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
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

const __dirname = dirname(fileURLToPath(import.meta.url))
const rootDir = resolve(__dirname, '..')
const outerRootDir = resolve(rootDir, '..')
const artifactsDir = join(rootDir, 'artifacts')
const currentSourceManifest = buildR9SourceManifest(rootDir)

const SCHEMA_VERSION = 'devhub-r9-doc-pointer-sync-proof-v1'
const PROOF_KIND = 'r9-doc-pointer-sync'

const CURRENT = {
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
const CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT = 145
const CURRENT_INCOMING_TEMPLATE_FILE_COUNT = 9
const PREVIOUS_CANONICAL_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT = 143
const OWNER_EVIDENCE_REFRESH_BOOTSTRAP_SELF_TEST_CASE_COUNTS = new Set([
  PREVIOUS_CANONICAL_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT,
  CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT - 1
])
const CURRENT_OPERATOR_READINESS_SELF_TEST_CASE_COUNT = 32
const CURRENT_READINESS_SELF_TEST_CASE_COUNT = 93
const CURRENT_ACTION_DOSSIER_SELF_TEST_CASE_COUNT = 33
const CURRENT_COMPLETION_AUDIT_SELF_TEST_CASE_COUNT = 43
const CURRENT_OPEN_GATE_CONTRACT_SYNC_SELF_TEST_CASE_COUNT = 51
const CURRENT_COMMAND_SAFETY_SELF_TEST_CASE_COUNT = 6
const CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT = 69
const CURRENT_NO_WINDOW_SUITE_SUCCESS_WORKSPACE_CLEANUP_POLICY =
  'cleanup-success-workspace-when-report-is-outside-workspace'

function ownerEvidenceRefreshBootstrapSelfTestCaseCountMatches(count) {
  return OWNER_EVIDENCE_REFRESH_BOOTSTRAP_SELF_TEST_CASE_COUNTS.has(count)
}
const CURRENT_CLOSED_MACHINE_GATE_COUNT = 12
const CURRENT_OPEN_GATE_CONTRACT_SYNC_SELECTED_FILE_NAMES = {
  ownerEvidence: '2026-06-09-r9-owner-evidence-submissions-template-pack-current-incoming-refresh.json',
  actionDossier: '2026-06-09-r9-open-gate-action-dossier-open-gate-contract-sync-final.json',
  readiness: '2026-06-09-r9-open-gates-readiness-open-gate-contract-sync-refresh.json',
  completionAudit: '2026-06-09-r9-completion-audit-open-gate-contract-sync-after-final-readiness.json',
  commandSafety: '2026-06-09-r9-no-window-command-safety-operator-readiness.json',
  docPointerSync: '2026-06-09-r9-doc-pointer-sync-operator-readiness-final.json'
}
const CURRENT_COMPLETION_REPORT_SECTION = 146
const CURRENT_COMPLETION_REPORT_HEADER = `## ${CURRENT_COMPLETION_REPORT_SECTION}. 2026-06-21 AI CLI live matrix per-tool owner-evidence contract`
const CURRENT_COMPLETION_REPORT_WHAT_CHANGED_HEADER = '### 146.2 What changed'
const CURRENT_COMPLETION_REPORT_VALIDATION_HEADER = '### 146.3 Validation'
const CURRENT_COMPLETION_REPORT_DOC_POINTER_SELF_TEST_RESULT =
  `PASS, ${CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT} cases, including the current command-safety canonical artifact binding guard, startup child contract guard, 64-case semantic-rule wording guard, semantic-rule current-section binding guard, markdown-header binding guard, dedicated doc-pointer count-token guard, no-window suite success-workspace cleanup guard, and downstream operator mirror selector guard.`
const CURRENT_COMPLETION_REPORT_TASK_IMPLEMENT_STALE_GUARD_HEADER =
  '### 146.9 Open-gate contract-sync doc-pointer checked-count mirror guard'
const CURRENT_COMPLETION_REPORT_TASK_IMPLEMENT_STALE_GUARD_RESULT =
  'Contract-sync currentContract, doc-pointer checked artifact rows, final readiness keyFields, and the no-window suite child contract now all require `docPointerCheckedDocumentCount=14` and `docPointerCheckedArtifactCount=11`.'
const CURRENT_COMPLETION_REPORT_CONTRACT_SYNC_STALE_PROSE_HEADER =
  '### 146.10 Open-gate contract-sync stale-count prose guard'
const CURRENT_COMPLETION_REPORT_CONTRACT_SYNC_STALE_PROSE_RESULT =
  'Doc-pointer document validation now rejects stale open-gate contract-sync prose below the current 50-case self-test count in current docs and prompts.'
const CURRENT_COMPLETION_REPORT_EXPANDED_DOCS_HEADER =
  '### 146.11 Doc-pointer expanded R9 docs coverage guard'
const CURRENT_COMPLETION_REPORT_EXPANDED_DOCS_RESULT =
  'Doc-pointer document validation now covers 14 documents, including console bridge, external terminal launcher, profile, request-continue, tab persistence, and watchdog supervisor docs.'
const CURRENT_COMPLETION_REPORT_DOC_ID_MIRROR_HEADER =
  '### 146.12 Doc-pointer checked-document id mirror guard'
const CURRENT_COMPLETION_REPORT_DOC_ID_MIRROR_RESULT =
  'Contract-sync and final readiness now reject doc-pointer artifacts whose checked document rows do not match the canonical 14-document R9 id set.'
const CURRENT_COMPLETION_REPORT_SUITE_DOC_ID_CHILD_SUMMARY_HEADER =
  '### 146.13 No-window suite doc-pointer checked-document id child summary guard'
const CURRENT_COMPLETION_REPORT_SUITE_DOC_ID_CHILD_SUMMARY_RESULT =
  'The no-window suite now requires every `r9-doc-pointer-sync` child report to expose the exact canonical 14-document id set.'
const CURRENT_COMPLETION_REPORT_OPERATOR_FORBIDDEN_COMMAND_MIRROR_HEADER =
  '### 146.14 Final readiness operator default-forbidden command identity mirror guard'
const CURRENT_COMPLETION_REPORT_OPERATOR_FORBIDDEN_COMMAND_MIRROR_RESULT =
  'Final readiness and doc-pointer sync now require every operator execution-pack row to mirror the exact `defaultForbiddenCommands` array, not just its count.'
const CURRENT_COMPLETION_REPORT_ACTION_DOSSIER_FORBIDDEN_COMMAND_IDENTITY_HEADER =
  '### 146.15 Action dossier default-forbidden command identity contract'
const CURRENT_COMPLETION_REPORT_ACTION_DOSSIER_FORBIDDEN_COMMAND_IDENTITY_RESULT =
  `The action dossier now exposes \`actionDefaultForbiddenCommandIdentitiesCurrent=true\`, \`actionSafePreflightCommandIdentitiesCurrent=true\`, \`sourceLedgerDocPointerOperatorExecutionPackMirrorsRequired=true\`, and carries a ${CURRENT_ACTION_DOSSIER_SELF_TEST_CASE_COUNT}-case self-test.`
const CURRENT_COMPLETION_REPORT_OPERATOR_READINESS_FORBIDDEN_COMMAND_IDENTITY_HEADER =
  '### 146.16 Operator readiness default-forbidden command identity source contract'
const CURRENT_COMPLETION_REPORT_OPERATOR_READINESS_FORBIDDEN_COMMAND_IDENTITY_RESULT =
  'Operator readiness now requires `actionDossierRequiresActionForbiddenCommandIdentities=true`, `operatorPlanDefaultForbiddenCommandIdentitiesCurrent=true`, and 7 current identity rows across the operator plan, execution pack, and submission packets.'
const CURRENT_COMPLETION_REPORT_OPERATOR_READINESS_STALE_COUNT_GUARD_HEADER =
  '### 146.17 Operator readiness stale self-test count guard'
const CURRENT_COMPLETION_REPORT_OPERATOR_READINESS_STALE_COUNT_GUARD_RESULT =
  'Doc-pointer document validation now rejects current PRD and completion-report prose that still describes operator readiness as 23-case, 25-case, 26-case, 27-case, 28-case, or 31-case instead of the current 32-case source proof.'
const CURRENT_COMPLETION_REPORT_ACTIVE_SUBSECTION_STALE_COUNT_GUARD_HEADER =
  '### 146.18 Completion-report active subsection stale-count guard'
const CURRENT_COMPLETION_REPORT_ACTIVE_SUBSECTION_STALE_COUNT_GUARD_RESULT =
  'Doc-pointer document validation now scans the current completion-report summary plus the latest active guard subsection for stale evidence-chain counts while leaving older §146.x audit subsections historical.'
const CURRENT_COMPLETION_REPORT_CURRENT_DOC_COUNT_SHAPE_GUARD_HEADER =
  '### 146.19 Current-doc count-shape stale prose guard'
const CURRENT_COMPLETION_REPORT_CURRENT_DOC_COUNT_SHAPE_GUARD_RESULT =
  'Doc-pointer document validation now rejects current docs that spell stale doc-pointer document counts, zero-stale row counts, contract-sync self-test counts, completion-audit self-test counts, or action-dossier self-test counts in superseded shapes.'
const CURRENT_COMPLETION_REPORT_CONTRACT_SYNC_BOOTSTRAP_PATH_GUARD_HEADER =
  '### 146.20 Contract-sync doc-pointer refresh bootstrap path guard'
const CURRENT_COMPLETION_REPORT_CONTRACT_SYNC_BOOTSTRAP_PATH_GUARD_RESULT =
  'Contract-sync now permits doc-pointer refresh bootstrap only for the canonical final contract-sync report or the canonical no-window suite child report path, not arbitrary env-only report paths.'
const CURRENT_COMPLETION_REPORT_READINESS_BOOTSTRAP_PATH_GUARD_HEADER =
  '### 146.21 Final-readiness bootstrap path and legacy-count guard'
const CURRENT_COMPLETION_REPORT_READINESS_BOOTSTRAP_PATH_GUARD_RESULT =
  'Final readiness now permits final-refresh bootstrap only for those two canonical readiness report paths, and contract-sync/doc-pointer refresh bootstrap rejects legacy 21/23 self-test count floors.'
const CURRENT_COMPLETION_REPORT_ARTIFACT_PATH_TYPO_GUARD_HEADER =
  '### 146.34 Doc-pointer malformed artifact path prefix guard'
const CURRENT_COMPLETION_REPORT_ARTIFACT_PATH_TYPO_GUARD_RESULT =
  'Doc-pointer document validation now rejects current docs that contain malformed artifact path prefixes, including misspelled artifact-directory prefixes and backslash-separated artifact paths.'
const CURRENT_COMPLETION_REPORT_OPERATOR_READINESS_ROW_SUMMARY_HEADER =
  '### 146.35 Doc-pointer operator-readiness execution-pack checked-row summary'
const CURRENT_COMPLETION_REPORT_OPERATOR_READINESS_ROW_SUMMARY_RESULT =
  'Doc-pointer artifact validation now writes a durable operator-readiness execution-pack summary on the owner-evidence-operator-readiness checked row, including canonical owner-action/gate bindings, planned raw/submission filenames, review checklist counts, semantic-rule totals, default-forbidden command quarantine, and closure-review boundaries.'
const CURRENT_COMPLETION_REPORT_CONTRACT_SYNC_OWNER_READINESS_ROW_DOWNSTREAM_HEADER =
  '### 146.39 Contract-sync owner-readiness row downstream guard'
const CURRENT_COMPLETION_REPORT_CONTRACT_SYNC_OWNER_READINESS_ROW_DOWNSTREAM_RESULT =
  'Doc-pointer and the no-window suite now reject contract-sync artifacts or child summaries that drop `artifactValidation.checked.docPointerSync.keyFields.ownerEvidenceOperatorReadinessRow`, including current template-binding and execution-pack row summary fields.'
const CURRENT_COMPLETION_REPORT_READINESS_CONTRACT_SYNC_OWNER_READINESS_ROW_HEADER =
  '### 146.40 Final readiness contract-sync owner-readiness row mirror guard'
const CURRENT_COMPLETION_REPORT_READINESS_CONTRACT_SYNC_OWNER_READINESS_ROW_RESULT =
  `Final readiness now rejects doc-pointer artifacts whose checked \`open-gate-contract-sync\` row drops \`docPointerOwnerEvidenceOperatorReadinessRow\`, exposes \`docPointerOwnerEvidenceOperatorReadinessRowCurrent=true\`, and carries a ${CURRENT_READINESS_SELF_TEST_CASE_COUNT}-case readiness self-test.`
const CURRENT_COMPLETION_REPORT_DOC_POINTER_FINAL_READINESS_CONTRACT_SYNC_OWNER_READINESS_ROW_HEADER =
  '### 146.41 Doc-pointer final-readiness contract-sync owner-readiness row validation'
const CURRENT_COMPLETION_REPORT_DOC_POINTER_FINAL_READINESS_CONTRACT_SYNC_OWNER_READINESS_ROW_RESULT =
  'Doc-pointer artifact validation now rejects final-readiness artifacts whose `evidence.r9DocPointerSync.keyFields.openGateContractSyncRow` drops `docPointerOwnerEvidenceOperatorReadinessRow`, exposes `docPointerOpenGateContractSyncRow.mirrored=true`, and carries a 63-case doc-pointer self-test.'
const CURRENT_COMPLETION_REPORT_READINESS_ACTION_COMPLETION_SELECTOR_GUARD_HEADER =
  '### 146.42 Final readiness action/completion non-canonical selector guard'
const CURRENT_COMPLETION_REPORT_READINESS_ACTION_COMPLETION_SELECTOR_GUARD_RESULT =
  `Final readiness now rejects newer non-canonical action-dossier and completion-audit artifacts without fallback and carries a ${CURRENT_READINESS_SELF_TEST_CASE_COUNT}-case readiness self-test.`
const CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_CURRENT_INCOMING_SELECTOR_GUARD_HEADER =
  '### 146.43 Final readiness owner-evidence current-incoming selector guard'
const CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_CURRENT_INCOMING_SELECTOR_GUARD_RESULT =
  `Final readiness now rejects newer non-canonical current-incoming owner-evidence submissions artifacts without fallback and carries a ${CURRENT_READINESS_SELF_TEST_CASE_COUNT}-case readiness self-test.`
const CURRENT_COMPLETION_REPORT_CLOSURE_REVIEW_DECISION_FILE_IDENTITY_HEADER =
  '### 146.44 Owner-evidence closure-review decision file identity guard'
const CURRENT_COMPLETION_REPORT_CLOSURE_REVIEW_DECISION_FILE_IDENTITY_RESULT =
  'Operator readiness, final readiness, doc-pointer, contract-sync, action dossier, completion audit, and the no-window suite now require 7 path-safe unique `*.closure-review-decision.json` planned decision filenames through `plannedDecisionFileName` and `closureReviewDecisionFileName` mirrors.'
const CURRENT_COMPLETION_REPORT_OPERATOR_PORTABLE_BOUND_ARTIFACT_GUIDANCE_HEADER =
  '### 146.48 Owner-evidence operator portable bound-artifact guidance parity'
const CURRENT_COMPLETION_REPORT_OPERATOR_PORTABLE_BOUND_ARTIFACT_GUIDANCE_RESULT =
  'Operator readiness now requires execution-pack rows and planned submission packets to carry portable bound-artifact guidance for no backslashes, Windows reserved characters, control characters, trailing dots/spaces, and device names, and carries a 32-case self-test.'
const CURRENT_COMPLETION_REPORT_INCOMING_CLOSURE_REVIEW_FILENAME_GUIDANCE_HEADER =
  '### 146.49 Owner-evidence incoming closure-review filename guidance'
const CURRENT_COMPLETION_REPORT_INCOMING_CLOSURE_REVIEW_FILENAME_GUIDANCE_RESULT =
  'Owner-evidence incoming guidance now names the independent closure-review decision filename in the same planned-file identity boundary as wrapper/raw evidence filenames.'
const CURRENT_COMPLETION_REPORT_CLOSURE_REVIEW_DECISION_INTAKE_ISOLATION_HEADER =
  '### 146.50 Owner-evidence closure-review decision intake isolation'
const CURRENT_COMPLETION_REPORT_CLOSURE_REVIEW_DECISION_INTAKE_ISOLATION_RESULT =
  'Owner-evidence submissions now audits valid `devhub-r9-owner-evidence-closure-review-v1` files as `closure-review-decision-skipped`, rejects malformed decision files as `closure-review-decision-error`, and never counts closure-review decision files as submitted owner evidence.'
const CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_SUITE_CHILD_COUNT_HEADER =
  '### 146.53 Owner-evidence suite-child self-test count direct-binding guard'
const CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_SUITE_CHILD_COUNT_RESULT =
  'Doc-pointer, contract-sync, and final readiness now reject a no-window suite that merely self-reports `childProofSelfTestCountsCurrent=true` while embedding a stale `r9-owner-evidence-submissions` child self-test count.'
const CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_RAW_SUBMISSION_MIRROR_HEADER =
  '### 146.54 Owner-evidence raw-submission mirror and doc-pointer child count guard'
const CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_RAW_SUBMISSION_MIRROR_RESULT =
  'Final readiness now recomputes owner-evidence `submissionSummary` and `coverageMatrix` rows directly from the raw `submissions[]` array selected from `artifacts/r9-owner-evidence-submissions/2026-06-09-r9-owner-evidence-submissions-template-pack-current-incoming-refresh.json`.'
const CURRENT_COMPLETION_REPORT_DOC_POINTER_REFRESH_CONTRACT_SYNC_ROW_HEADER =
  '### 146.55 Doc-pointer refresh bootstrap contract-sync row hardening'
const CURRENT_COMPLETION_REPORT_DOC_POINTER_REFRESH_CONTRACT_SYNC_ROW_RESULT =
  'The refreshed doc-pointer final artifact must validate and persist the full `open-gate-contract-sync` checked row, including `currentContract`, `selfTestCaseCount=50`, `docPointerSyncMatchesCanonicalContract=true`, and the nested `docPointerOwnerEvidenceOperatorReadinessRow`.'
const CURRENT_COMPLETION_REPORT_HISTORICAL_CURRENT_WORDING_GUARD_HEADER =
  '### 146.56 Completion-report historical current-wording guard'
const CURRENT_COMPLETION_REPORT_HISTORICAL_CURRENT_WORDING_GUARD_RESULT =
  `Doc-pointer document validation now rejects non-current completion-report sections that still claim to be the active pointer, active final artifact chain, current contract, active contract-sync mirror, or a stale current final-readiness self-test count, while the current §146 summary and active subsections carry the ${CURRENT_READINESS_SELF_TEST_CASE_COUNT}-case readiness wording.`
const CURRENT_COMPLETION_REPORT_NO_WINDOW_SUITE_PROOF_ID_CONTRACT_HEADER =
  '### 146.57 No-window suite durable proof-id contract guard'
const CURRENT_COMPLETION_REPORT_NO_WINDOW_SUITE_PROOF_ID_CONTRACT_RESULT =
  'No-window suite, doc-pointer, contract-sync, and final readiness now require `proofIdsMatchCurrentContract=true` and `suite.proofIdContract.passed=true` for the exact 14-proof id set across all 10 no-window rounds.'
const CURRENT_COMPLETION_REPORT_DOC_POINTER_61_STALE_PROSE_GUARD_HEADER =
  '### 146.58 Doc-pointer 61-case stale prose guard'
const CURRENT_COMPLETION_REPORT_DOC_POINTER_61_STALE_PROSE_GUARD_RESULT =
  'Doc-pointer document validation now rejects current docs that still describe doc-pointer sync as 61-case or claim the current doc-pointer report is still using the old 61-case count.'
const CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_README_CLOSURE_REVIEW_GUIDANCE_HEADER =
  '### 146.59 Owner-evidence README closure-review guidance contract'
const CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_README_CLOSURE_REVIEW_GUIDANCE_RESULT =
  'Owner-evidence submissions, doc-pointer, contract-sync, final readiness, and the no-window suite now require `incomingReadmeClosureReviewDecisionGuidanceCurrent=true` so the incoming README cannot drop the independent closure-review decision boundary while the artifact chain remains green.'
const CURRENT_OWNER_EVIDENCE_README_CLOSURE_REVIEW_GUIDANCE_TOKEN =
  'incomingReadmeClosureReviewDecisionGuidanceCurrent=true'
const CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_README_CURRENT_REVISION_GUIDANCE_HEADER =
  '### 146.60 Owner-evidence README current-revision guidance contract'
const CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_README_CURRENT_REVISION_GUIDANCE_RESULT =
  'Owner-evidence submissions, doc-pointer, contract-sync, final readiness, and the no-window suite now require `incomingReadmeCurrentRevisionGuidanceCurrent=true` so the incoming README cannot drop the current commit/branch submission boundary while the artifact chain remains green.'
const CURRENT_OWNER_EVIDENCE_README_CURRENT_REVISION_GUIDANCE_TOKEN =
  'incomingReadmeCurrentRevisionGuidanceCurrent=true'
const CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_README_REVIEW_STATUS_GUIDANCE_HEADER =
  '### 146.61 Owner-evidence README review-status guidance contract'
const CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_README_REVIEW_STATUS_GUIDANCE_RESULT =
  'Owner-evidence submissions, doc-pointer, contract-sync, final readiness, and the no-window suite now require `incomingReadmeReviewStatusGuidanceCurrent=true` so the incoming README cannot drop the blocked/rejected review-input boundary or imply non-submitted wrappers advance coverage.'
const CURRENT_OWNER_EVIDENCE_README_REVIEW_STATUS_GUIDANCE_TOKEN =
  'incomingReadmeReviewStatusGuidanceCurrent=true'
const CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_README_ENVIRONMENT_GUIDANCE_HEADER =
  '### 146.62 Owner-evidence README environment guidance contract'
const CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_README_ENVIRONMENT_GUIDANCE_RESULT =
  'Owner-evidence submissions, doc-pointer, contract-sync, final readiness, and the no-window suite now require `incomingReadmeEnvironmentGuidanceCurrent=true` so the incoming README cannot drop the 7-row Administrator/auth/visible/manual/multihost environment matrix while the artifact chain remains green.'
const CURRENT_OWNER_EVIDENCE_README_ENVIRONMENT_GUIDANCE_TOKEN =
  'incomingReadmeEnvironmentGuidanceCurrent=true'
const CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_README_TEMPLATE_SCAFFOLDING_GUIDANCE_HEADER =
  '### 146.63 Owner-evidence README template-scaffolding guidance contract'
const CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_README_TEMPLATE_SCAFFOLDING_GUIDANCE_RESULT =
  'Owner-evidence submissions, doc-pointer, contract-sync, final readiness, and the no-window suite now require `incomingReadmeTemplateScaffoldingGuidanceCurrent=true` so the incoming README cannot imply template generation is proof, evidence scanning, raw-evidence hashing, external-state checking, or live/admin/auth/manual execution.'
const CURRENT_OWNER_EVIDENCE_README_TEMPLATE_SCAFFOLDING_GUIDANCE_TOKEN =
  'incomingReadmeTemplateScaffoldingGuidanceCurrent=true'
const CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_README_SUBMISSION_BINDING_GUIDANCE_HEADER =
  '### 146.64 Owner-evidence README submission-binding guidance contract'
const CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_README_SUBMISSION_BINDING_GUIDANCE_RESULT =
  'Owner-evidence submissions, doc-pointer, contract-sync, final readiness, and the no-window suite now require `incomingReadmeSubmissionBindingGuidanceCurrent=true` so the incoming README cannot drop the wrapper-to-raw-evidence SHA256/size/mtime/path/timestamp binding rules while the artifact chain remains green.'
const CURRENT_OWNER_EVIDENCE_README_SUBMISSION_BINDING_GUIDANCE_TOKEN =
  'incomingReadmeSubmissionBindingGuidanceCurrent=true'
const CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_110_STALE_PROSE_GUARD_HEADER =
  '### 146.65 Owner-evidence stale prose guard'
const CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_110_STALE_PROSE_GUARD_RESULT =
  'Doc-pointer document validation now rejects current docs, prompts, and task PRD wording that still describes owner evidence as 110-case, 115-case, or 116-case, or current owner-evidence self-test count as 110, 115, or 116, while the current chain remains 145-case.'
const CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_TEMPLATE_RAW_PATH_IDENTITY_HEADER =
  '### 146.70 Owner-evidence template rawEvidencePath planned identity contract'
const CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_TEMPLATE_RAW_PATH_IDENTITY_RESULT =
  'Owner-evidence templates now keep safe slug template file names while requiring each template submission.rawEvidencePath to point at the strict planned raw-evidence filename, so copied templates cannot drift away from operator planned file identities.'
const CURRENT_COMPLETION_REPORT_OPERATOR_SAFE_PREFLIGHT_COMMAND_IDENTITY_HEADER =
  '### 146.66 Operator safe-preflight command identity contract'
const CURRENT_COMPLETION_REPORT_OPERATOR_SAFE_PREFLIGHT_COMMAND_IDENTITY_RESULT =
  'Operator readiness now requires each owner action\'s runbook row, execution-pack row, and planned submission packet to carry the canonical safe-preflight command for that owner action.'
const CURRENT_COMPLETION_REPORT_OPERATOR_SAFE_PREFLIGHT_COMMAND_IDENTITY_FIELDS_RESULT =
  'It now exposes `actionDossierRequiresActionSafePreflightCommandIdentities=true`, `operatorPlanSafePreflightCommandIdentitiesCurrent=true`, `executionPackUsesCurrentSafePreflightCommandIdentities=true`, `operatorPlanRowsWithCurrentSafePreflightCommandIdentities=7`, `executionPackRowsWithCurrentSafePreflightCommandIdentities=7`, and `submissionPacketsWithCurrentSafePreflightCommandIdentities=7`.'
const CURRENT_COMPLETION_REPORT_NO_WINDOW_SUITE_SAFE_PREFLIGHT_SUMMARY_HEADER =
  '### 146.67 No-window suite operator safe-preflight summary guard'
const CURRENT_COMPLETION_REPORT_NO_WINDOW_SUITE_SAFE_PREFLIGHT_SUMMARY_RESULT =
  'The no-window suite now preserves and requires `allRowsHaveCurrentSafePreflightCommandIdentities=true` in every `r9-open-gate-contract-sync` child owner-readiness row summary before doc-pointer, contract-sync, or final readiness can accept the canonical 10x suite.'
const CURRENT_COMPLETION_REPORT_NO_WINDOW_SUITE_SAFE_PREFLIGHT_COUNT_MIRROR_HEADER =
  '### 146.68 No-window suite safe-preflight child-count mirror guard'
const CURRENT_COMPLETION_REPORT_NO_WINDOW_SUITE_SAFE_PREFLIGHT_COUNT_MIRROR_RESULT =
  'Doc-pointer and final readiness now mirror `openGateContractSyncChildOwnerReadinessSafePreflightRowCount=10`, `expectedOpenGateContractSyncChildOwnerReadinessSafePreflightRowCount=10`, and `openGateContractSyncChildOwnerReadinessSafePreflightRowsCurrent=true` from the canonical 10x suite before accepting the no-window suite row.'
const CURRENT_COMPLETION_REPORT_CONTRACT_SYNC_DOC_POINTER_NO_WINDOW_ROW_HEADER =
  '### 146.69 Contract-sync doc-pointer no-window row mirror guard'
const CURRENT_COMPLETION_REPORT_CONTRACT_SYNC_DOC_POINTER_NO_WINDOW_ROW_RESULT =
  'Contract-sync, doc-pointer, and final readiness now require `artifactValidation.checked.docPointerSync.keyFields.noWindowSuiteRow.current=true` so the contract-sync artifact cannot drop the canonical no-window-suite row summary while the final R9 chain remains green.'
const CURRENT_COMPLETION_REPORT_TASK_IMPLEMENT_CURRENT_COUNT_STALE_GUARD_HEADER =
  '### 146.70 Task implement current-count stale prose guard'
const CURRENT_COMPLETION_REPORT_TASK_IMPLEMENT_CURRENT_COUNT_STALE_GUARD_RESULT =
  `Doc-pointer document validation now rejects task implement wording that still says the current operator-readiness self-test count is 28 or 31, or the current action-dossier self-test count is 30 or 31, while the current chain is ${CURRENT_OPERATOR_READINESS_SELF_TEST_CASE_COUNT}/${CURRENT_ACTION_DOSSIER_SELF_TEST_CASE_COUNT}.`
const CURRENT_COMPLETION_REPORT_PROMPT_STATUS_POINTER_HEADER =
  '### 146.71 Prompt current-status pointer guard'
const CURRENT_COMPLETION_REPORT_PROMPT_STATUS_POINTER_RESULT =
  'Doc-pointer document validation now requires the master PRD and overview prompts to state that R9 is implemented and in evidence hardening, not still awaiting implementation.'
const CURRENT_COMPLETION_REPORT_PROMPT_STATUS_ASSERTION_HEADER =
  '### 146.72 Doc-pointer prompt-status durable assertion guard'
const CURRENT_COMPLETION_REPORT_PROMPT_STATUS_ASSERTION_RESULT =
  'Doc-pointer now persists `promptCurrentStatusPointersCurrent=true`, and contract-sync plus final readiness require that assertion before accepting the current doc-pointer artifact.'
const CURRENT_COMPLETION_REPORT_PROMPT_STATUS_EXACT_MIRROR_HEADER =
  '### 146.73 Contract-sync prompt-status exact document mirror guard'
const CURRENT_COMPLETION_REPORT_PROMPT_STATUS_EXACT_MIRROR_RESULT =
  'Contract-sync and final readiness now persist and require the exact prompt current-status document id set `["master-prd","overview"]` plus `docPointerPromptCurrentStatusPointerDocumentCount=2`, not only the boolean `docPointerPromptCurrentStatusPointersCurrent=true`.'
const CURRENT_COMPLETION_REPORT_ARTIFACT_ID_EXACT_MIRROR_HEADER =
  '### 146.74 Contract-sync doc-pointer artifact-id exact mirror guard'
const CURRENT_COMPLETION_REPORT_ARTIFACT_ID_EXACT_MIRROR_RESULT =
  'Contract-sync, final readiness, and the no-window suite now persist and require the exact doc-pointer checked artifact id set, not only `docPointerCheckedArtifactCount=11`.'
const CURRENT_COMPLETION_REPORT_NO_WINDOW_SUITE_ARTIFACT_ID_ROW_HEADER =
  '### 146.75 No-window suite doc-pointer artifact-id freshness row guard'
const CURRENT_COMPLETION_REPORT_NO_WINDOW_SUITE_ARTIFACT_ID_ROW_RESULT =
  'Doc-pointer, contract-sync, final readiness, and the no-window suite now require `docPointerChildCheckedArtifactIdsCurrent=true` on the canonical no-window-suite checked row.'
const CURRENT_COMPLETION_REPORT_TERMINAL_ORDERING_TEXT_CONTRACT_HEADER =
  '### 146.78 Terminal artifact ordering doc-pointer text contract'
const CURRENT_COMPLETION_REPORT_TERMINAL_ORDERING_TEXT_CONTRACT_RESULT =
  'Doc-pointer document validation now requires the current R9 docs/prompts to preserve `terminalArtifactOrderingRecordedTruthfully=true` and `terminalArtifactRole="terminal-canonical-output"`.'
const CURRENT_COMPLETION_REPORT_DOC_POINTER_64_SEMANTIC_RULE_WORDING_HEADER =
  '### 146.91 Doc-pointer 64-case semantic-rule wording guard'
const CURRENT_COMPLETION_REPORT_DOC_POINTER_64_SEMANTIC_RULE_WORDING_RESULT =
  '`devhub/docs/r8/ai-detection-r9.md`, `.trellis/tasks/06-02-ai-detect-monitor-profile-tabs/prd.md`, and `.trellis/tasks/06-02-ai-detect-monitor-profile-tabs/design.md` must keep the current 7-row / 16-unique-filename / 42-rule / 10-review-checklist wording, and the doc-pointer self-test rejects regressions back to the old 40-rule text.'
const CURRENT_COMPLETION_REPORT_DOC_POINTER_64_SEMANTIC_RULE_WORDING_BINDING_HEADER =
  '### 146.92 Doc-pointer semantic-rule wording current-section binding guard'
const CURRENT_COMPLETION_REPORT_DOC_POINTER_64_SEMANTIC_RULE_WORDING_BINDING_RESULT =
  'Doc-pointer document validation now requires the current completion-report §146 section to carry the 64-case semantic-rule wording guard, so that guard cannot drift into historical-only prose while the artifact chain remains green.'
const CURRENT_COMPLETION_REPORT_DOC_POINTER_64_SELF_TEST_SUMMARY_HEADER =
  '### 146.93 Doc-pointer current self-test summary semantic-rule binding guard'
const CURRENT_COMPLETION_REPORT_DOC_POINTER_64_SELF_TEST_SUMMARY_RESULT =
  'Doc-pointer document validation now requires the current §146.3 self-test summary row to name the 64-case semantic-rule wording guard, semantic-rule current-section binding guard, markdown-header binding guard, dedicated doc-pointer count-token binding, and no-window suite success-workspace cleanup guard, so the headline self-test summary cannot lag behind the active doc-pointer contract.'
const CURRENT_COMPLETION_REPORT_VALIDATION_ROW_HISTORICAL_COUNT_GUARD_HEADER =
  '### 146.94 Completion-report §146.3 historical validation-row stale-count guard'
const CURRENT_COMPLETION_REPORT_VALIDATION_ROW_HISTORICAL_COUNT_GUARD_RESULT =
  'Doc-pointer document validation now rejects current §146.3 validation rows that describe the historical 90-case owner-evidence, 95-case owner-evidence submission proof, 55-case doc-pointer, or 74-case final-readiness intermediate contracts as current.'
const CURRENT_COMPLETION_REPORT_WHAT_CHANGED_HISTORICAL_COUNT_GUARD_HEADER =
  '### 146.95 Completion-report §146.2 historical what-changed stale-count guard'
const CURRENT_COMPLETION_REPORT_WHAT_CHANGED_HISTORICAL_COUNT_GUARD_RESULT =
  'Doc-pointer document validation now rejects current §146.2 what-changed rows that describe the historical 95-case owner-evidence, 36-rule operator-readiness, 54/55-case doc-pointer, or 71-case final-readiness intermediate contracts as current.'
const CURRENT_COMPLETION_REPORT_MARKDOWN_HEADER_BINDING_GUARD_HEADER =
  '### 146.96 Completion-report active subsection markdown-header binding guard'
const CURRENT_COMPLETION_REPORT_MARKDOWN_HEADER_BINDING_GUARD_RESULT =
  'Doc-pointer document validation now requires current completion-report active subsection tokens to appear as real markdown header lines, not merely as prose or table text inside the current §146 section.'
const CURRENT_COMPLETION_REPORT_DOC_POINTER_DEDICATED_COUNT_TOKEN_GUARD_HEADER =
  '### 146.97 Doc-pointer dedicated self-test count-token guard'
const CURRENT_COMPLETION_REPORT_DOC_POINTER_DEDICATED_COUNT_TOKEN_GUARD_RESULT =
  `Doc-pointer expanded R9 docs must carry the current count with \`docPointerSelfTestCaseCount=${CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT}\` instead of the generic \`selfTest.caseCount=${CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT}\`, so doc-pointer evidence cannot be confused with readiness-ledger self-test summaries.`
const CURRENT_COMPLETION_REPORT_NO_WINDOW_SUITE_SUCCESS_WORKSPACE_CLEANUP_HEADER =
  '### 146.98 No-window suite success-workspace cleanup guard'
const CURRENT_COMPLETION_REPORT_NO_WINDOW_SUITE_SUCCESS_WORKSPACE_CLEANUP_RESULT =
  'Doc-pointer artifact validation now requires the canonical no-window suite row to carry `successWorkspaceCleanupSafe=true`, `temporaryWorkspaceCleanup.attempted=true`, `temporaryWorkspaceCleanup.cleaned=true`, and `temporaryWorkspaceCleanup.passed=true`, so successful 10x suite workspace directories cannot accumulate while downstream selectors stay green.'
const CURRENT_COMPLETION_REPORT_OPERATOR_SAFE_PREFLIGHT_NO_WINDOW_HEADER =
  '### 146.99 Operator safe-preflight no-window-only guard'
const CURRENT_COMPLETION_REPORT_OPERATOR_SAFE_PREFLIGHT_NO_WINDOW_RESULT =
  'Operator readiness now requires every execution-pack row and planned submission packet safe-preflight command to stay no-window only: `executionPackSafePreflightCommandsNoWindowOnly=true`, `summary.executionPackRowsWithNoWindowSafePreflight=7`, and `summary.submissionPacketsWithNoWindowSafePreflight=7`.'
const CURRENT_COMPLETION_REPORT_DOWNSTREAM_OPERATOR_MIRROR_SELECTOR_HEADER =
  '### 146.100 Downstream doc-pointer operator execution-pack mirror selector guard'
const CURRENT_COMPLETION_REPORT_DOWNSTREAM_OPERATOR_MIRROR_SELECTOR_RESULT =
  'Action dossier, completion audit, final readiness, contract-sync, doc-pointer, and the no-window suite now require the doc-pointer operator execution-pack row mirrors to survive every downstream selector hop.'
const CURRENT_TASK_IMPLEMENT_ACTION_DOSSIER_DOC_POINTER_OPERATOR_MIRROR_REQUIRED =
  'Current action-dossier requires `sourceLedgerDocPointerOperatorExecutionPackMirrorsRequired=true`.'
const CURRENT_TASK_IMPLEMENT_COMPLETION_AUDIT_DOC_POINTER_OPERATOR_MIRROR_REQUIRED =
  'Current completion-audit requires `latestLedgerHasDocPointerOperatorExecutionPackMirrors=true` and `actionDossierRequiresDocPointerOperatorExecutionPackMirrors=true`.'
const CURRENT_TASK_IMPLEMENT_DOWNSTREAM_DOC_POINTER_OPERATOR_MIRROR_SELECTOR_REQUIRED =
  'Current downstream selector chain requires action dossier and completion audit to preserve doc-pointer operator execution-pack row mirrors.'
const CURRENT_COMPLETION_REPORT_POINTER_EN = `current completion-report §${CURRENT_COMPLETION_REPORT_SECTION} pointer`
const CURRENT_COMPLETION_REPORT_POINTER_ZH = `completion report §${CURRENT_COMPLETION_REPORT_SECTION} 指针`
const CURRENT_MASTER_PRD_STATUS_TOKEN =
  '- **状态**: 已实现，证据补强中；当前事实以 `.trellis/tasks/06-02-ai-detect-monitor-profile-tabs/COMPLETION-REPORT.md` 为准'
const CURRENT_DOC_ACCEPTED_SUBMISSION_COUNT = 7
const CURRENT_DOC_SCHEMA_ACCEPTED_SUBMISSION_COUNT = 7
const CURRENT_DOC_OPEN_GATE_COUNT = 1
const CURRENT_DOC_ALL_REQUIRED_KINDS_SUBMITTED_OWNER_ACTION_COUNT = 6
const CURRENT_DOC_MISSING_OWNER_ACTION_COUNT = 1
const CURRENT_DOC_CLOSURE_READY_OWNER_ACTION_COUNT = 6
const CURRENT_DOC_CLOSURE_READY_GATE_COUNT = 6
const CURRENT_OVERVIEW_STATUS_TOKEN =
  `- **当前状态**: 已实现，证据补强中；R9 仍不可声明完成，\`readyToClaimR9Complete=false\`、\`openGateCount=${CURRENT_DOC_OPEN_GATE_COUNT}\`、\`acceptedSubmissionCount=${CURRENT_DOC_ACCEPTED_SUBMISSION_COUNT}\`，且 \`closureReadyGateCount=${CURRENT_DOC_CLOSURE_READY_GATE_COUNT}\`。`
const CURRENT_SOURCE_MANIFEST_POINTER_TOKEN =
  '> **Current source revision:** resolve the current source-manifest hash and file count at runtime from `artifacts/r9-owner-evidence-submissions/2026-06-09-r9-owner-evidence-submissions-template-pack-current-incoming-refresh.json#/currentRevision`; this document intentionally does not hard-code them. Dated addenda below are historical snapshots.'
const CURRENT_SOURCE_MANIFEST_POINTER_PREFIX = '> **Current source revision:**'
const CURRENT_SOURCE_MANIFEST_SNAPSHOT_RE =
  /\b[a-f0-9]{64}\b|sourceManifestFileCount\s*=\s*\d+|sourceManifestSha256\s*=\s*[a-f0-9]+/iu
const CURRENT_SOURCE_MANIFEST_POINTER_DOCUMENT_IDS = new Set(['master-prd', 'overview', 'task-prd'])
const CURRENT_PROMPT_STATUS_POINTER_DOCUMENT_IDS = ['master-prd', 'overview']
const CURRENT_CHECKED_DOCUMENT_COUNT = 14
const CURRENT_CHECKED_ARTIFACT_COUNT = 11
const CURRENT_CHECKED_ARTIFACT_IDS = [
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
const CURRENT_NO_WINDOW_REPEAT_COUNT = 10
const CURRENT_NO_WINDOW_PROOF_COUNT_PER_ROUND = 14
const CURRENT_NO_WINDOW_TOTAL_PROOF_RUNS =
  CURRENT_NO_WINDOW_REPEAT_COUNT * CURRENT_NO_WINDOW_PROOF_COUNT_PER_ROUND
const CURRENT_NO_WINDOW_CHILD_ARTIFACT_RETENTION_POLICY = 'cleaned-success-workspace'
const CURRENT_NO_WINDOW_SOURCE_PROOF_IDS = [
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
const CURRENT_COMMAND_SAFETY_REQUIRED_PROOF_SCRIPTS = [
  'verify-r9-no-window-command-safety.mjs',
  'verify-r9-open-gate-contract-sync.mjs',
  'verify-r9-doc-pointer-sync.mjs',
  'verify-r9-owner-evidence-operator-readiness.mjs'
]
const CURRENT_OPERATOR_EXECUTION_PACK_MIRROR_CONTRACT_PROOF_IDS = [
  'r9-open-gate-action-dossier',
  'r9-completion-audit',
  'r9-open-gate-contract-sync',
  'r9-doc-pointer-sync'
]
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

const REQUIRED_CONTRACT_SYNC_DOC_POINTER_NO_WINDOW_SUITE_ROW_FIELDS = [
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
const BOOTSTRAP_CONTRACT_SYNC_DOC_POINTER_NO_WINDOW_SUITE_ROW_FIELDS =
  REQUIRED_CONTRACT_SYNC_DOC_POINTER_NO_WINDOW_SUITE_ROW_FIELDS.filter(field =>
    field !== 'successWorkspaceCleanupSafe' &&
    field !== 'childArtifactRetentionSemanticsCurrent'
  )
const CURRENT_CHECKED_DOCUMENT_IDS = [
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
const CURRENT_DOC_POINTER_SYNC_FINAL_FILE_NAME = '2026-06-09-r9-doc-pointer-sync-operator-readiness-final.json'
const CURRENT_DOC_POINTER_SYNC_FINAL_PATH = `artifacts/r9-doc-pointer-sync/${CURRENT_DOC_POINTER_SYNC_FINAL_FILE_NAME}`
const CURRENT_DOC_POINTER_EXPANDED_DOC_IDS = [
  'console-bridge',
  'external-terminal-launcher',
  'profile',
  'request-continue',
  'tab-persistence',
  'watchdog-supervisor'
]
const CURRENT_DOC_POINTER_EXPANDED_DOC_TOKENS = [
  CURRENT_DOC_POINTER_SYNC_FINAL_PATH,
  CURRENT.currentIncomingOwnerEvidence,
  CURRENT.ownerEvidenceOperatorReadiness,
  CURRENT.noWindowSuite,
  CURRENT.openGateContractSync,
  CURRENT.finalReadiness,
  'readyToClaimR9Complete=false',
  `openGateCount=${CURRENT_DOC_OPEN_GATE_COUNT}`,
  `checkedDocuments=${CURRENT_CHECKED_DOCUMENT_COUNT}`,
  `checkedArtifacts=${CURRENT_CHECKED_ARTIFACT_COUNT}`,
  `docPointerSelfTestCaseCount=${CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT}`
]
const CURRENT_TASKMGR_REQUIRED_COMPARABLE_COLUMNS = ['pid', 'name', 'cpu', 'memory']
const CURRENT_TASKMGR_MIN_CPU_SAMPLE_WINDOW_MS = 1100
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
const CURRENT_OPERATOR_REQUIRED_SEMANTIC_RULE_COUNT = 42
const CURRENT_OPERATOR_SEMANTIC_RULE_COUNT_BY_KIND = {
  'zero-egress-capture-report': 5,
  'claude-direct-completion': 3,
  'p4-ai-accuracy-acceptance': 5,
  'ai-cli-120s-live-matrix': 7,
  'auth-backed-content-progress': 5,
  'taskmgr-side-by-side-recording': 4,
  'wt-conpty-cross-version-matrix': 9,
  'pdh-naturally-affected-host': 4
}
const CURRENT_OPERATOR_READINESS_GATE_CURRENT_EVIDENCE =
  'Operator readiness verifies every remaining open gate has an owner action, required raw evidence kind, template path, safe preflight command, external-condition flags, and a non-completion boundary before any owner evidence can be reviewed. Its current execution pack mirrors 7 owner actions, 16 planned submission/raw-evidence filenames, 10 review checklist items, 42 raw-evidence semantic review rules, default-forbidden command quarantine, action-dossier context, and independent closure-review decision boundaries while keeping accepted evidence at 0.'
const OPERATOR_READINESS_GATE_CURRENT_EVIDENCE_TOKENS = [
  '7 owner actions',
  '16 planned submission/raw-evidence filenames',
  '10 review checklist items',
  '42 raw-evidence semantic review rules',
  'default-forbidden command quarantine',
  'action-dossier context',
  'closure-review decision boundaries'
]
const OWNER_EVIDENCE_TEMPLATE_SPECS = [
  {
    ownerActionId: 'R9-ACTION-ADMIN-ZERO-EGRESS-CAPTURE',
    gateId: 'ASSERT_NO_TELEMETRY',
    rawEvidenceKind: 'zero-egress-capture-report'
  },
  {
    ownerActionId: 'R9-ACTION-CLAUDE-COMPLETION-THEN-30MIN-ORACLE',
    gateId: 'bench:p4.2-b:acceptance',
    rawEvidenceKind: 'claude-direct-completion'
  },
  {
    ownerActionId: 'R9-ACTION-CLAUDE-COMPLETION-THEN-30MIN-ORACLE',
    gateId: 'bench:p4.2-b:acceptance',
    rawEvidenceKind: 'p4-ai-accuracy-acceptance'
  },
  {
    ownerActionId: 'R9-ACTION-AI-CLI-120S-LIVE-MATRIX',
    gateId: 'ASSERT_NO_STARTUP_FALSE_COMPLETE',
    rawEvidenceKind: 'ai-cli-120s-live-matrix'
  },
  {
    ownerActionId: 'R9-ACTION-AUTH-BACKED-30S-CONTENT-PROGRESS',
    gateId: 'ASSERT_CONTENT_PROGRESS',
    rawEvidenceKind: 'auth-backed-content-progress'
  },
  {
    ownerActionId: 'R9-ACTION-TASKMGR-SIDE-BY-SIDE-RECORDING',
    gateId: 'TASKMGR_SIDE_BY_SIDE_MANUAL_RECORDING',
    rawEvidenceKind: 'taskmgr-side-by-side-recording'
  },
  {
    ownerActionId: 'R9-ACTION-WT-CONPTY-CROSS-VERSION-MATRIX',
    gateId: 'WINDOWS_TERMINAL_CONPTY_CROSS_VERSION',
    rawEvidenceKind: 'wt-conpty-cross-version-matrix'
  },
  {
    ownerActionId: 'R9-ACTION-PDH-NATURALLY-AFFECTED-HOST',
    gateId: 'PDH_NATURALLY_AFFECTED_HOST_PROOF',
    rawEvidenceKind: 'pdh-naturally-affected-host'
  }
]
const OWNER_EVIDENCE_COVERAGE_REQUIREMENTS = OWNER_EVIDENCE_TEMPLATE_SPECS.reduce((requirements, spec) => {
  if (!requirements[spec.ownerActionId]) {
    requirements[spec.ownerActionId] = {
      gateId: spec.gateId,
      requiredRawEvidenceKinds: []
    }
  }
  requirements[spec.ownerActionId].requiredRawEvidenceKinds.push(spec.rawEvidenceKind)
  return requirements
}, {})
const REQUIRED_OWNER_ACTION_IDS = Object.keys(OWNER_EVIDENCE_COVERAGE_REQUIREMENTS)
const REQUIRED_OPEN_GATE_IDS = Array.from(new Set(OWNER_EVIDENCE_TEMPLATE_SPECS.map(spec => spec.gateId)))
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

function normalizeRelativePath(value) {
  return String(value ?? '').replace(/\\/g, '/')
}

function fileNameForRelativePath(value) {
  const parts = normalizeRelativePath(value).split('/')
  return parts[parts.length - 1] ?? ''
}

function sameStringMembers(actual, expected) {
  if (!Array.isArray(actual) || actual.length !== expected.length) return false
  const actualSet = new Set(actual.map(normalizeRelativePath))
  return expected.map(normalizeRelativePath).every(item => actualSet.has(item))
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
  if (!closureReadyGateIds.every(gateId => REQUIRED_OPEN_GATE_IDS.includes(gateId))) return null
  if (!closureReadyOwnerActionIds.every(ownerActionId => REQUIRED_OWNER_ACTION_IDS.includes(ownerActionId))) return null
  const openGateIds = REQUIRED_OPEN_GATE_IDS.filter(gateId => !closureReadyGateIds.includes(gateId))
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

function openGateContractSyncArtifactSelectionCurrent(report) {
  const selection = report?.artifactValidation?.selection
  if (!selection) return false
  return Object.entries(CURRENT_OPEN_GATE_CONTRACT_SYNC_SELECTED_FILE_NAMES).every(([key, fileName]) =>
    selection.selectedFileNames?.[key] === fileName &&
    selection.selectedArtifactsAllPassed?.[key] === true &&
    selection.selectedArtifactsPredicatePassed?.[key] === true
  )
}

function openGateContractSyncArtifactSelectionSummary(report) {
  const selection = report?.artifactValidation?.selection ?? {}
  const entries = Object.entries(CURRENT_OPEN_GATE_CONTRACT_SYNC_SELECTED_FILE_NAMES)
  return {
    selectedFileNames: Object.fromEntries(entries.map(([key]) => [
      key,
      selection.selectedFileNames?.[key] ?? null
    ])),
    selectedArtifactsAllPassed: Object.fromEntries(entries.map(([key]) => [
      key,
      selection.selectedArtifactsAllPassed?.[key] ?? null
    ])),
    selectedArtifactsPredicatePassed: Object.fromEntries(entries.map(([key]) => [
      key,
      selection.selectedArtifactsPredicatePassed?.[key] ?? null
    ]))
  }
}

function openGateContractSyncDocPointerOwnerReadinessRowCurrent(row) {
  const templateCheck = row?.templateFileBindingDiskCheck
  const executionPackRows = row?.operatorExecutionPackRows
  return row?.path === CURRENT.ownerEvidenceOperatorReadiness &&
    row?.passed === true &&
    row?.templateBindingsCurrent === true &&
    templateCheck?.passed === true &&
    templateCheck?.packetCount === REQUIRED_OWNER_ACTION_IDS.length &&
    templateCheck?.bindingCount === OWNER_EVIDENCE_TEMPLATE_SPECS.length &&
    templateCheck?.mismatchCount === 0 &&
    row?.operatorExecutionPackRowsMirrored === true &&
    executionPackRows?.rowCount === REQUIRED_OWNER_ACTION_IDS.length &&
    executionPackRows?.plannedFileNameCount === OWNER_EVIDENCE_TEMPLATE_SPECS.length * 2 &&
    executionPackRows?.uniquePlannedFileNameCount === OWNER_EVIDENCE_TEMPLATE_SPECS.length * 2 &&
    executionPackRows?.closureReviewDecisionFileNameCount === REQUIRED_OWNER_ACTION_IDS.length &&
    executionPackRows?.uniqueClosureReviewDecisionFileNameCount === REQUIRED_OWNER_ACTION_IDS.length &&
    executionPackRows?.totalSemanticRuleCount === CURRENT_OPERATOR_REQUIRED_SEMANTIC_RULE_COUNT &&
    executionPackRows?.allRowsKeepProductGateOpen === true &&
    executionPackRows?.allRowsRequireClosureReviewDecision === true &&
    executionPackRows?.allRowsHaveReviewChecklist === true &&
    executionPackRows?.allRowsHaveCurrentSafePreflightCommandIdentities === true &&
    executionPackRows?.allRowsHaveCurrentDefaultForbiddenCommandIdentities === true &&
    executionPackRows?.allRowsHaveCurrentClosureReviewDecisionFileNames === true &&
    executionPackRows?.canonicalGateBindingsMirrored === true
}

function openGateContractSyncDocPointerOwnerReadinessRowOneLagRefreshBootstrapCurrent(row) {
  const templateCheck = row?.templateFileBindingDiskCheck
  const executionPackRows = row?.operatorExecutionPackRows
  return row?.path === CURRENT.ownerEvidenceOperatorReadiness &&
    row?.passed === true &&
    row?.templateBindingsCurrent === true &&
    templateCheck?.passed === true &&
    templateCheck?.packetCount === REQUIRED_OWNER_ACTION_IDS.length &&
    templateCheck?.bindingCount === OWNER_EVIDENCE_TEMPLATE_SPECS.length &&
    templateCheck?.mismatchCount === 0 &&
    executionPackRows?.rowCount === REQUIRED_OWNER_ACTION_IDS.length &&
    executionPackRows?.plannedFileNameCount === OWNER_EVIDENCE_TEMPLATE_SPECS.length * 2 &&
    executionPackRows?.uniquePlannedFileNameCount === OWNER_EVIDENCE_TEMPLATE_SPECS.length * 2 &&
    [
      CURRENT_OPERATOR_REQUIRED_SEMANTIC_RULE_COUNT - 4,
      CURRENT_OPERATOR_REQUIRED_SEMANTIC_RULE_COUNT
    ].includes(executionPackRows?.totalSemanticRuleCount) &&
    executionPackRows?.allRowsKeepProductGateOpen === true &&
    executionPackRows?.allRowsRequireClosureReviewDecision === true &&
    executionPackRows?.allRowsHaveReviewChecklist === true &&
    executionPackRows?.allRowsHaveCurrentSafePreflightCommandIdentities === true &&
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
    current: openGateContractSyncDocPointerOwnerReadinessRowCurrent(row)
  }
}

function openGateContractSyncDocPointerNoWindowSuiteRowCurrent(row) {
  const childFreshness = row?.childFreshness ?? {}
  return row?.path === CURRENT.noWindowSuite &&
    row?.passed === true &&
    (
      (
        row?.allRequiredChildFreshnessFieldsPresent === true &&
        BOOTSTRAP_CONTRACT_SYNC_DOC_POINTER_NO_WINDOW_SUITE_ROW_FIELDS.every(field => childFreshness[field] === true) &&
        row?.openGateContractSyncChildOwnerReadinessSafePreflightProofCount === CURRENT_NO_WINDOW_REPEAT_COUNT &&
        row?.openGateContractSyncChildOwnerReadinessSafePreflightRowCount === CURRENT_NO_WINDOW_REPEAT_COUNT &&
        row?.expectedOpenGateContractSyncChildOwnerReadinessSafePreflightRowCount === CURRENT_NO_WINDOW_REPEAT_COUNT &&
        row?.ownerEvidenceSubmissionsChildSelfTestCaseCount >= CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT &&
        row?.expectedOwnerEvidenceSubmissionsSelfTestCaseCount === CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT
      ) ||
      (
        row?.allRequiredChildFreshnessFieldsPresent === false &&
        REQUIRED_CONTRACT_SYNC_DOC_POINTER_NO_WINDOW_SUITE_ROW_FIELDS.every(field => childFreshness[field] === false) &&
        row?.temporaryWorkspaceCleanupPolicy == null &&
        row?.temporaryWorkspaceCleanupAttempted == null &&
        row?.temporaryWorkspaceCleanupCleaned == null &&
        row?.temporaryWorkspaceCleanupPassed == null &&
        row?.ownerEvidenceSubmissionsChildSelfTestCaseCount == null &&
        row?.expectedOwnerEvidenceSubmissionsSelfTestCaseCount == null &&
        row?.openGateContractSyncChildOwnerReadinessSafePreflightProofCount == null &&
        row?.openGateContractSyncChildOwnerReadinessSafePreflightRowCount == null &&
        row?.expectedOpenGateContractSyncChildOwnerReadinessSafePreflightRowCount == null
      ) ||
      (
        row?.docPointerSyncRefreshBootstrap === true &&
        row?.artifactValidationDeferredUntilStrictStandalone === true &&
        row?.allRequiredChildFreshnessFieldsPresent === false &&
        BOOTSTRAP_CONTRACT_SYNC_DOC_POINTER_NO_WINDOW_SUITE_ROW_FIELDS.every(field => childFreshness[field] === false) &&
        childFreshness.successWorkspaceCleanupSafe !== true &&
        childFreshness.childArtifactRetentionSemanticsCurrent !== true &&
        row?.temporaryWorkspaceCleanupPolicy == null &&
        row?.temporaryWorkspaceCleanupAttempted == null &&
        row?.temporaryWorkspaceCleanupCleaned == null &&
        row?.temporaryWorkspaceCleanupPassed == null &&
        row?.ownerEvidenceSubmissionsChildSelfTestCaseCount == null &&
        row?.expectedOwnerEvidenceSubmissionsSelfTestCaseCount == null &&
        row?.openGateContractSyncChildOwnerReadinessSafePreflightProofCount == null &&
        row?.openGateContractSyncChildOwnerReadinessSafePreflightRowCount == null &&
        row?.expectedOpenGateContractSyncChildOwnerReadinessSafePreflightRowCount == null &&
        row?.sourceProofCount == null &&
        row?.sourceProofIds == null
      )
    )
}

function openGateContractSyncDocPointerNoWindowSuiteRowOneLagRefreshBootstrapCurrent(row) {
  const childFreshness = row?.childFreshness ?? {}
  const oneLagRefreshFields = new Set([
    'operatorExecutionPackMirrorContractCurrent',
    'visibleTerminalConsentChildCurrent',
    'proofWrapperTimeoutsChildCurrent'
  ])
  const childFreshnessCurrentWithOneLagRefreshFields =
    REQUIRED_CONTRACT_SYNC_DOC_POINTER_NO_WINDOW_SUITE_ROW_FIELDS.every(field =>
      childFreshness[field] === true ||
      (
        oneLagRefreshFields.has(field) &&
        row?.current === true &&
        childFreshness[field] === false
      )
    )
  const bootstrapChildFreshnessCurrentWithOneLagRefreshFields =
    BOOTSTRAP_CONTRACT_SYNC_DOC_POINTER_NO_WINDOW_SUITE_ROW_FIELDS.every(field =>
      childFreshness[field] === true ||
      (
        oneLagRefreshFields.has(field) &&
        row?.current === true &&
        childFreshness[field] === false
      )
    )
  return row?.path === CURRENT.noWindowSuite &&
    row?.passed === true &&
    (
      (
        (
          (
            row?.allRequiredChildFreshnessFieldsPresent === true &&
            REQUIRED_CONTRACT_SYNC_DOC_POINTER_NO_WINDOW_SUITE_ROW_FIELDS.every(field => childFreshness[field] === true)
          ) ||
          (
            row?.current === true &&
            row?.allRequiredChildFreshnessFieldsPresent === false &&
            childFreshnessCurrentWithOneLagRefreshFields
          )
        ) &&
        row?.temporaryWorkspaceCleanupPolicy === CURRENT_NO_WINDOW_SUITE_SUCCESS_WORKSPACE_CLEANUP_POLICY &&
        row?.temporaryWorkspaceCleanupAttempted === true &&
        row?.temporaryWorkspaceCleanupCleaned === true &&
        row?.temporaryWorkspaceCleanupPassed === true &&
        row?.openGateContractSyncChildOwnerReadinessSafePreflightProofCount === CURRENT_NO_WINDOW_REPEAT_COUNT &&
        row?.openGateContractSyncChildOwnerReadinessSafePreflightRowCount === CURRENT_NO_WINDOW_REPEAT_COUNT &&
        row?.expectedOpenGateContractSyncChildOwnerReadinessSafePreflightRowCount === CURRENT_NO_WINDOW_REPEAT_COUNT &&
        (
          (
            row?.ownerEvidenceSubmissionsChildSelfTestCaseCount >= CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT &&
            row?.expectedOwnerEvidenceSubmissionsSelfTestCaseCount === CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT
          ) ||
          (
            ownerEvidenceRefreshBootstrapSelfTestCaseCountMatches(
              row?.ownerEvidenceSubmissionsChildSelfTestCaseCount
            ) &&
            row?.expectedOwnerEvidenceSubmissionsSelfTestCaseCount ===
              row?.ownerEvidenceSubmissionsChildSelfTestCaseCount
          )
        )
      ) ||
      (
        row?.current === true &&
        row?.allRequiredChildFreshnessFieldsPresent === false &&
        bootstrapChildFreshnessCurrentWithOneLagRefreshFields &&
        childFreshness.successWorkspaceCleanupSafe !== true &&
        childFreshness.childArtifactRetentionSemanticsCurrent !== true &&
        row?.temporaryWorkspaceCleanupPolicy == null &&
        row?.temporaryWorkspaceCleanupAttempted == null &&
        row?.temporaryWorkspaceCleanupCleaned == null &&
        row?.temporaryWorkspaceCleanupPassed == null &&
        row?.openGateContractSyncChildOwnerReadinessSafePreflightProofCount === CURRENT_NO_WINDOW_REPEAT_COUNT &&
        row?.openGateContractSyncChildOwnerReadinessSafePreflightRowCount === CURRENT_NO_WINDOW_REPEAT_COUNT &&
        row?.expectedOpenGateContractSyncChildOwnerReadinessSafePreflightRowCount === CURRENT_NO_WINDOW_REPEAT_COUNT &&
        (
          (
            row?.ownerEvidenceSubmissionsChildSelfTestCaseCount >= CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT &&
            row?.expectedOwnerEvidenceSubmissionsSelfTestCaseCount === CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT
          ) ||
          (
            ownerEvidenceRefreshBootstrapSelfTestCaseCountMatches(
              row?.ownerEvidenceSubmissionsChildSelfTestCaseCount
            ) &&
            row?.expectedOwnerEvidenceSubmissionsSelfTestCaseCount ===
              row?.ownerEvidenceSubmissionsChildSelfTestCaseCount
          )
        )
      ) ||
      (
        row?.allRequiredChildFreshnessFieldsPresent === false &&
        REQUIRED_CONTRACT_SYNC_DOC_POINTER_NO_WINDOW_SUITE_ROW_FIELDS.every(field => childFreshness[field] === false) &&
        row?.temporaryWorkspaceCleanupPolicy == null &&
        row?.temporaryWorkspaceCleanupAttempted == null &&
        row?.temporaryWorkspaceCleanupCleaned == null &&
        row?.temporaryWorkspaceCleanupPassed == null &&
        row?.ownerEvidenceSubmissionsChildSelfTestCaseCount == null &&
        row?.expectedOwnerEvidenceSubmissionsSelfTestCaseCount == null &&
        row?.openGateContractSyncChildOwnerReadinessSafePreflightProofCount == null &&
        row?.openGateContractSyncChildOwnerReadinessSafePreflightRowCount == null &&
        row?.expectedOpenGateContractSyncChildOwnerReadinessSafePreflightRowCount == null
      ) ||
      (
        row?.inProgressBootstrap === true &&
        row?.sourceProofCount === CURRENT_NO_WINDOW_PROOF_COUNT_PER_ROUND &&
        sameStringMembers(row?.sourceProofIds, CURRENT_NO_WINDOW_SOURCE_PROOF_IDS)
      )
    )
}

function openGateContractSyncDocPointerNoWindowSuiteRowSummary(report) {
  const row = report?.artifactValidation?.checked?.docPointerSync?.keyFields?.noWindowSuiteRow
  const childFreshness = row?.childFreshness ?? {}
  return {
    path: row?.path ?? null,
    passed: row?.passed === true,
    allRequiredChildFreshnessFieldsPresent: row?.allRequiredChildFreshnessFieldsPresent === true,
    childFreshness: Object.fromEntries(
      REQUIRED_CONTRACT_SYNC_DOC_POINTER_NO_WINDOW_SUITE_ROW_FIELDS
        .map(field => [field, childFreshness[field] === true])
    ),
    temporaryWorkspaceCleanupPolicy: row?.temporaryWorkspaceCleanupPolicy ?? null,
    temporaryWorkspaceCleanupAttempted: row?.temporaryWorkspaceCleanupAttempted ?? null,
    temporaryWorkspaceCleanupCleaned: row?.temporaryWorkspaceCleanupCleaned ?? null,
    temporaryWorkspaceCleanupPassed: row?.temporaryWorkspaceCleanupPassed ?? null,
    childArtifactRetentionPolicy: row?.childArtifactRetentionPolicy ?? null,
    childArtifactRetentionProofCount: row?.childArtifactRetentionProofCount ?? null,
    childArtifactRetentionExpectedProofCount: row?.childArtifactRetentionExpectedProofCount ?? null,
    childArtifactRetentionMetadataRowCount: row?.childArtifactRetentionMetadataRowCount ?? null,
    childArtifactRetentionCleanedArtifactCount: row?.childArtifactRetentionCleanedArtifactCount ?? null,
    childArtifactRetentionRetainedArtifactCount: row?.childArtifactRetentionRetainedArtifactCount ?? null,
    childArtifactRetentionSummaryBoundCount: row?.childArtifactRetentionSummaryBoundCount ?? null,
    childArtifactRetentionMetadataCurrent: row?.childArtifactRetentionMetadataCurrent === true,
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
    inProgressBootstrap: row?.inProgressBootstrap === true,
    docPointerSyncRefreshBootstrap: row?.docPointerSyncRefreshBootstrap === true,
    artifactValidationDeferredUntilStrictStandalone:
      row?.artifactValidationDeferredUntilStrictStandalone === true,
    sourceProofCount: row?.sourceProofCount ?? null,
    sourceProofIds: Array.isArray(row?.sourceProofIds) ? [...row.sourceProofIds] : null,
    current: openGateContractSyncDocPointerNoWindowSuiteRowCurrent(row)
  }
}

function noWindowSuiteOpenGateContractSyncChildOwnerReadinessSafePreflightRows(json) {
  const contractSyncProofs = Array.isArray(json?.rounds)
    ? json.rounds.flatMap(round => Array.isArray(round.proofs) ? round.proofs : [])
      .filter(proof => proof?.id === 'r9-open-gate-contract-sync')
    : []
  const currentRowCount = contractSyncProofs.filter(proof => {
    const summary = openGateContractSyncDocPointerOwnerReadinessRowSummary(proof?.report)
    return summary.operatorExecutionPackRows?.allRowsHaveCurrentSafePreflightCommandIdentities === true
  }).length
  return {
    proofCount: contractSyncProofs.length,
    rowCount: currentRowCount,
    expectedRowCount: CURRENT_NO_WINDOW_REPEAT_COUNT,
    current: contractSyncProofs.length === CURRENT_NO_WINDOW_REPEAT_COUNT &&
      currentRowCount === CURRENT_NO_WINDOW_REPEAT_COUNT
  }
}

function openGateContractSyncCurrentContractRow(json) {
  const currentContract = json?.currentContract ?? {}
  return {
    openGateCount: currentContract.openGateCount ?? null,
    openGateIds: Array.isArray(currentContract.openGateIds) ? [...currentContract.openGateIds] : null,
    readyToClaimR9Complete: currentContract.readyToClaimR9Complete ?? null,
    ownerActionCount: currentContract.ownerActionCount ?? null,
    rawEvidenceKindCount: currentContract.rawEvidenceKindCount ?? null,
    closedMachineGateCount: currentContract.closedMachineGateCount ?? null,
    noWindowProofCountPerRound: currentContract.noWindowProofCountPerRound ?? null,
    noWindowTotalProofRuns: currentContract.noWindowTotalProofRuns ?? null,
    acceptedSubmissionCount: currentContract.acceptedSubmissionCount ?? null,
    schemaAcceptedSubmissionCount: currentContract.schemaAcceptedSubmissionCount ?? null,
    blockedSubmissionCount: currentContract.blockedSubmissionCount ?? null,
    reviewRejectedSubmissionCount: currentContract.reviewRejectedSubmissionCount ?? null,
    rejectedSubmissionCount: currentContract.rejectedSubmissionCount ?? null,
    allRequiredKindsSubmittedOwnerActionCount:
      currentContract.allRequiredKindsSubmittedOwnerActionCount ?? null,
    allRequiredKindsSubmittedOwnerActionIds:
      Array.isArray(currentContract.allRequiredKindsSubmittedOwnerActionIds)
        ? [...currentContract.allRequiredKindsSubmittedOwnerActionIds]
        : null,
    missingOwnerActionCount: currentContract.missingOwnerActionCount ?? null,
    missingOwnerActionIds: Array.isArray(currentContract.missingOwnerActionIds)
      ? [...currentContract.missingOwnerActionIds]
      : null,
    closureReadyOwnerActionCount: currentContract.closureReadyOwnerActionCount ?? null,
    closureReadyOwnerActionIds: Array.isArray(currentContract.closureReadyOwnerActionIds)
      ? [...currentContract.closureReadyOwnerActionIds]
      : null,
    closureReadyGateCount: currentContract.closureReadyGateCount ?? null,
    closureReadyGateIds: Array.isArray(currentContract.closureReadyGateIds)
      ? [...currentContract.closureReadyGateIds]
      : null,
    docPointerSelfTestCaseCount: currentContract.docPointerSelfTestCaseCount ?? null,
    docPointerCheckedDocumentCount: currentContract.docPointerCheckedDocumentCount ?? null,
    docPointerCheckedDocumentIds: Array.isArray(currentContract.docPointerCheckedDocumentIds)
      ? [...currentContract.docPointerCheckedDocumentIds]
      : null,
    docPointerCheckedArtifactCount: currentContract.docPointerCheckedArtifactCount ?? null,
    docPointerCheckedArtifactIds: Array.isArray(currentContract.docPointerCheckedArtifactIds)
      ? [...currentContract.docPointerCheckedArtifactIds]
      : null,
    docPointerPromptCurrentStatusPointersCurrent:
      currentContract.docPointerPromptCurrentStatusPointersCurrent ?? null,
    docPointerPromptCurrentStatusPointerDocumentIds:
      Array.isArray(currentContract.docPointerPromptCurrentStatusPointerDocumentIds)
        ? [...currentContract.docPointerPromptCurrentStatusPointerDocumentIds]
        : null,
    docPointerPromptCurrentStatusPointerDocumentCount:
      currentContract.docPointerPromptCurrentStatusPointerDocumentCount ?? null
  }
}

function ownerEvidenceTemplatePath(ownerActionId, rawEvidenceKind) {
  return `${CURRENT.templatePackDir}/${ownerActionId.toLowerCase()}-${rawEvidenceKind}.template.json`
}

function plannedEvidenceFileName(ownerActionId, rawEvidenceKind, suffix) {
  return `${ownerActionId}.${rawEvidenceKind}.${suffix}.json`
}

function plannedClosureReviewDecisionFileName(ownerActionId) {
  return `${ownerActionId}.closure-review-decision.json`
}

function expectedOperatorExecutionPackRows() {
  return REQUIRED_OWNER_ACTION_IDS.map(ownerActionId => {
    const expected = OWNER_EVIDENCE_COVERAGE_REQUIREMENTS[ownerActionId]
    const requiredRawEvidenceKinds = expected?.requiredRawEvidenceKinds ?? []
    return {
      ownerActionId,
      gateId: expected?.gateId ?? null,
      requiredRawEvidenceKinds,
      rawEvidenceFileNames: requiredRawEvidenceKinds
        .map(kind => plannedEvidenceFileName(ownerActionId, kind, 'raw-evidence')),
      submissionWrapperFileNames: requiredRawEvidenceKinds
        .map(kind => plannedEvidenceFileName(ownerActionId, kind, 'submission')),
      closureReviewDecisionFileName: plannedClosureReviewDecisionFileName(ownerActionId),
      safePreflightCommand: CURRENT_OPERATOR_SAFE_PREFLIGHT_COMMANDS_BY_ACTION[ownerActionId] ?? null,
      defaultForbiddenCommands: CURRENT_OPERATOR_DEFAULT_FORBIDDEN_COMMANDS_BY_ACTION[ownerActionId] ?? [],
      semanticRuleCount: requiredRawEvidenceKinds.reduce(
        (total, kind) => total + (CURRENT_OPERATOR_SEMANTIC_RULE_COUNT_BY_KIND[kind] ?? 0),
        0
      )
    }
  })
}

function operatorExecutionPackRowsSummaryCurrent(summary) {
  if (!summary || !Array.isArray(summary.rows)) return false
  const expectedRows = expectedOperatorExecutionPackRows()

  return summary.rowCount === expectedRows.length &&
    summary.plannedFileNameCount === OWNER_EVIDENCE_TEMPLATE_SPECS.length * 2 &&
    summary.uniquePlannedFileNameCount === OWNER_EVIDENCE_TEMPLATE_SPECS.length * 2 &&
    summary.closureReviewDecisionFileNameCount === expectedRows.length &&
    summary.uniqueClosureReviewDecisionFileNameCount === expectedRows.length &&
    summary.allRowsKeepProductGateOpen === true &&
    summary.allRowsRequireClosureReviewDecision === true &&
    summary.allRowsHaveReviewChecklist === true &&
    summary.allRowsHaveCurrentSafePreflightCommandIdentities === true &&
    summary.allRowsHaveCurrentDefaultForbiddenCommandIdentities === true &&
    summary.allRowsHaveCurrentClosureReviewDecisionFileNames === true &&
    summary.totalSemanticRuleCount === CURRENT_OPERATOR_REQUIRED_SEMANTIC_RULE_COUNT &&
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
        row?.reviewChecklistItemCount === 10 &&
        row?.semanticRuleCount === expected.semanticRuleCount &&
        row?.safePreflightCommand === expected.safePreflightCommand &&
        sameStringMembers(row?.defaultForbiddenCommands, expected.defaultForbiddenCommands) &&
        Number.isInteger(row?.defaultForbiddenCommandCount) &&
        row.defaultForbiddenCommandCount === expected.defaultForbiddenCommands.length &&
        row?.closureReviewDecisionRequired === true
    })
}

function finalReadinessOperatorExecutionPackRowSummary(json) {
  const summary = json?.evidence?.r9OwnerEvidenceOperatorReadiness?.keyFields?.executionPackRows
  const rows = Array.isArray(summary?.rows) ? summary.rows : []

  return {
    rowCount: summary?.rowCount ?? null,
    plannedFileNameCount: summary?.plannedFileNameCount ?? null,
    uniquePlannedFileNameCount: summary?.uniquePlannedFileNameCount ?? null,
    closureReviewDecisionFileNameCount: summary?.closureReviewDecisionFileNameCount ?? null,
    uniqueClosureReviewDecisionFileNameCount: summary?.uniqueClosureReviewDecisionFileNameCount ?? null,
    totalSemanticRuleCount: summary?.totalSemanticRuleCount ?? null,
    allRowsKeepProductGateOpen: summary?.allRowsKeepProductGateOpen ?? null,
    allRowsRequireClosureReviewDecision: summary?.allRowsRequireClosureReviewDecision ?? null,
    allRowsHaveReviewChecklist: summary?.allRowsHaveReviewChecklist ?? null,
    allRowsHaveCurrentSafePreflightCommandIdentities:
      summary?.allRowsHaveCurrentSafePreflightCommandIdentities ?? null,
    allRowsHaveCurrentDefaultForbiddenCommandIdentities:
      summary?.allRowsHaveCurrentDefaultForbiddenCommandIdentities ?? null,
    allRowsHaveCurrentClosureReviewDecisionFileNames:
      summary?.allRowsHaveCurrentClosureReviewDecisionFileNames ?? null,
    canonicalGateBindingsMirrored: operatorExecutionPackRowsSummaryCurrent(summary),
    rows: rows.map(row => ({
      ownerActionId: row?.ownerActionId ?? null,
      gateId: row?.gateId ?? null,
      requiredRawEvidenceKinds: Array.isArray(row?.requiredRawEvidenceKinds) ? row.requiredRawEvidenceKinds : [],
      rawEvidenceFileNames: Array.isArray(row?.rawEvidenceFileNames) ? row.rawEvidenceFileNames : [],
      submissionWrapperFileNames: Array.isArray(row?.submissionWrapperFileNames) ? row.submissionWrapperFileNames : [],
      closureReviewDecisionFileName: row?.closureReviewDecisionFileName ?? null,
      safePreflightCommand: row?.safePreflightCommand ?? null,
      defaultForbiddenCommands: Array.isArray(row?.defaultForbiddenCommands) ? row.defaultForbiddenCommands : [],
      reviewChecklistItemCount: row?.reviewChecklistItemCount ?? null,
      semanticRuleCount: row?.semanticRuleCount ?? null,
      defaultForbiddenCommandCount: row?.defaultForbiddenCommandCount ?? null,
      closureReviewDecisionRequired: row?.closureReviewDecisionRequired ?? null
    }))
  }
}

function finalReadinessDocPointerOpenGateContractSyncRowSummary(json) {
  const row = json?.evidence?.r9DocPointerSync?.keyFields?.openGateContractSyncRow
  const ownerReadinessRow = row?.docPointerOwnerEvidenceOperatorReadinessRow ?? null
  const noWindowSuiteRow = row?.docPointerNoWindowSuiteRow ?? null
  const currentContract = row?.currentContract ?? {}
  const closureState = closureStateFromCompletionGuard(currentContract)
  const ownerReadinessRowSummary = openGateContractSyncDocPointerOwnerReadinessRowSummary({
    artifactValidation: {
      checked: {
        docPointerSync: {
          keyFields: {
            ownerEvidenceOperatorReadinessRow: ownerReadinessRow
          }
        }
      }
    }
  })
  const noWindowSuiteRowSummary = openGateContractSyncDocPointerNoWindowSuiteRowSummary({
    artifactValidation: {
      checked: {
        docPointerSync: {
          keyFields: {
            noWindowSuiteRow
          }
        }
      }
    }
  })

  return {
    path: row?.path ?? null,
    passed: row?.passed === true,
    currentContractMirrored: row?.currentContractMirrored === true,
    currentContract: {
      openGateCount: currentContract.openGateCount ?? null,
      openGateIds: Array.isArray(currentContract.openGateIds) ? [...currentContract.openGateIds] : null,
      readyToClaimR9Complete: currentContract.readyToClaimR9Complete ?? null,
      ownerActionCount: currentContract.ownerActionCount ?? null,
      rawEvidenceKindCount: currentContract.rawEvidenceKindCount ?? null,
      closedMachineGateCount: currentContract.closedMachineGateCount ?? null,
      docPointerSelfTestCaseCount: currentContract.docPointerSelfTestCaseCount ?? null,
      docPointerCheckedDocumentCount: currentContract.docPointerCheckedDocumentCount ?? null,
      docPointerCheckedArtifactCount: currentContract.docPointerCheckedArtifactCount ?? null,
      docPointerCheckedArtifactIds: Array.isArray(currentContract.docPointerCheckedArtifactIds)
        ? [...currentContract.docPointerCheckedArtifactIds]
        : null,
      docPointerPromptCurrentStatusPointersCurrent:
        currentContract.docPointerPromptCurrentStatusPointersCurrent ?? null,
      docPointerPromptCurrentStatusPointerDocumentIds:
        Array.isArray(currentContract.docPointerPromptCurrentStatusPointerDocumentIds)
          ? [...currentContract.docPointerPromptCurrentStatusPointerDocumentIds]
          : null,
      docPointerPromptCurrentStatusPointerDocumentCount:
        currentContract.docPointerPromptCurrentStatusPointerDocumentCount ?? null,
      allRequiredKindsSubmittedOwnerActionCount:
        currentContract.allRequiredKindsSubmittedOwnerActionCount ?? null,
      allRequiredKindsSubmittedOwnerActionIds:
        Array.isArray(currentContract.allRequiredKindsSubmittedOwnerActionIds)
          ? [...currentContract.allRequiredKindsSubmittedOwnerActionIds]
          : null,
      missingOwnerActionCount: currentContract.missingOwnerActionCount ?? null,
      missingOwnerActionIds: Array.isArray(currentContract.missingOwnerActionIds)
        ? [...currentContract.missingOwnerActionIds]
        : null,
      closureReadyOwnerActionCount: currentContract.closureReadyOwnerActionCount ?? null,
      closureReadyOwnerActionIds: Array.isArray(currentContract.closureReadyOwnerActionIds)
        ? [...currentContract.closureReadyOwnerActionIds]
        : null,
      closureReadyGateCount: currentContract.closureReadyGateCount ?? null,
      closureReadyGateIds: Array.isArray(currentContract.closureReadyGateIds)
        ? [...currentContract.closureReadyGateIds]
        : null
    },
    docPointerOwnerEvidenceOperatorReadinessRowCurrent:
      row?.docPointerOwnerEvidenceOperatorReadinessRowCurrent === true,
    docPointerOwnerEvidenceOperatorReadinessRow: ownerReadinessRowSummary,
    docPointerNoWindowSuiteRowCurrent: row?.docPointerNoWindowSuiteRowCurrent === true,
    docPointerNoWindowSuiteRow: noWindowSuiteRowSummary,
    mirrored: row?.path === CURRENT.openGateContractSync &&
      row?.passed === true &&
      row?.currentContractMirrored === true &&
      completionSummaryMatchesClosureState(currentContract, closureState) &&
      currentContract.ownerActionCount === 7 &&
      currentContract.rawEvidenceKindCount === 8 &&
      currentContract.closedMachineGateCount === CURRENT_CLOSED_MACHINE_GATE_COUNT &&
      currentContract.docPointerSelfTestCaseCount === CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT &&
      currentContract.docPointerCheckedDocumentCount === CURRENT_CHECKED_DOCUMENT_COUNT &&
      currentContract.docPointerCheckedArtifactCount === CURRENT_CHECKED_ARTIFACT_COUNT &&
      sameStringMembers(currentContract.docPointerCheckedArtifactIds, CURRENT_CHECKED_ARTIFACT_IDS) &&
      currentContract.docPointerPromptCurrentStatusPointersCurrent === true &&
      sameStringMembers(
        currentContract.docPointerPromptCurrentStatusPointerDocumentIds,
        CURRENT_PROMPT_STATUS_POINTER_DOCUMENT_IDS
      ) &&
      currentContract.docPointerPromptCurrentStatusPointerDocumentCount ===
        CURRENT_PROMPT_STATUS_POINTER_DOCUMENT_IDS.length &&
      row?.docPointerOwnerEvidenceOperatorReadinessRowCurrent === true &&
      ownerReadinessRowSummary.current === true &&
      row?.docPointerNoWindowSuiteRowCurrent === true &&
      noWindowSuiteRowSummary.current === true
  }
}

function operatorReadinessExecutionPackRowSummary(json) {
  const rows = Array.isArray(json?.executionPack?.rows) ? json.executionPack.rows : []
  const packets = Array.isArray(json?.executionPack?.submissionPackets)
    ? json.executionPack.submissionPackets
    : []
  const rowSummaries = rows.map(row => {
    const packet = row?.submissionPacket ?? packets.find(item => item?.ownerActionId === row?.ownerActionId) ?? {}
    const evidenceFiles = Array.isArray(packet?.evidenceFiles) ? packet.evidenceFiles : []
    const rawEvidenceFileNames = evidenceFiles
      .map(file => file?.rawEvidenceFileName)
      .filter(fileName => typeof fileName === 'string')
    const submissionWrapperFileNames = evidenceFiles
      .map(file => file?.submissionWrapperFileName)
      .filter(fileName => typeof fileName === 'string')
    const requiredRawEvidenceKinds = Array.isArray(row?.requiredRawEvidenceKinds)
      ? row.requiredRawEvidenceKinds
      : []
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
      defaultForbiddenCommands,
      safePreflightCommand: row?.commands?.safePreflightCommand ?? null,
      reviewChecklistItemCount: Array.isArray(row?.reviewChecklist) ? row.reviewChecklist.length : null,
      semanticRuleCount: requiredRawEvidenceKinds.reduce(
        (total, kind) => total + (CURRENT_OPERATOR_SEMANTIC_RULE_COUNT_BY_KIND[kind] ?? 0),
        0
      ),
      defaultForbiddenCommandCount: defaultForbiddenCommands.length,
      closureReviewDecisionRequired:
        row?.closureBoundary?.closureReviewDecision?.decisionArtifactRequired === true,
      closureReviewDecisionFileName:
        row?.closureBoundary?.closureReviewDecision?.plannedDecisionFileName ??
        packet?.closureBoundary?.closureReviewDecision?.plannedDecisionFileName ??
        null
    }
  })
  const plannedFileNames = rowSummaries.flatMap(row => [
    ...row.rawEvidenceFileNames,
    ...row.submissionWrapperFileNames
  ])
  const closureReviewDecisionFileNames = rowSummaries
    .map(row => row.closureReviewDecisionFileName)
    .filter(Boolean)
  const summary = {
    rowCount: rows.length,
    submissionPacketCount: packets.length,
    submissionPacketFileCount: packets.reduce((total, packet) => {
      return total + (Array.isArray(packet?.evidenceFiles) ? packet.evidenceFiles.length : 0)
    }, 0),
    plannedFileNameCount: plannedFileNames.length,
    uniquePlannedFileNameCount: new Set(plannedFileNames).size,
    closureReviewDecisionFileNameCount: closureReviewDecisionFileNames.length,
    uniqueClosureReviewDecisionFileNameCount: new Set(closureReviewDecisionFileNames).size,
    totalSemanticRuleCount: rowSummaries.reduce((total, row) => total + row.semanticRuleCount, 0),
    allRowsKeepProductGateOpen:
      rowSummaries.length === REQUIRED_OWNER_ACTION_IDS.length &&
      rowSummaries.every(row => row.productGateClosed === false),
    allRowsRequireClosureReviewDecision:
      rowSummaries.length === REQUIRED_OWNER_ACTION_IDS.length &&
      rowSummaries.every(row => row.closureReviewDecisionRequired === true),
    allRowsHaveReviewChecklist:
      rowSummaries.length === REQUIRED_OWNER_ACTION_IDS.length &&
      rowSummaries.every(row => row.reviewChecklistItemCount === 10),
    allRowsHaveCurrentSafePreflightCommandIdentities:
      rowSummaries.length === REQUIRED_OWNER_ACTION_IDS.length &&
      rowSummaries.every(row => row.safePreflightCommand === CURRENT_OPERATOR_SAFE_PREFLIGHT_COMMANDS_BY_ACTION[row.ownerActionId]),
    allRowsHaveCurrentDefaultForbiddenCommandIdentities:
      rowSummaries.length === REQUIRED_OWNER_ACTION_IDS.length &&
      rowSummaries.every(row => {
        const expectedCommands = CURRENT_OPERATOR_DEFAULT_FORBIDDEN_COMMANDS_BY_ACTION[row.ownerActionId] ?? []
        return sameStringMembers(row.defaultForbiddenCommands, expectedCommands) &&
          row.defaultForbiddenCommandCount === expectedCommands.length
      }),
    allRowsHaveCurrentClosureReviewDecisionFileNames:
      rowSummaries.length === REQUIRED_OWNER_ACTION_IDS.length &&
      rowSummaries.every(row => row.closureReviewDecisionFileName === plannedClosureReviewDecisionFileName(row.ownerActionId)),
    rows: rowSummaries
  }

  return {
    ...summary,
    canonicalGateBindingsMirrored: operatorExecutionPackRowsSummaryCurrent(summary)
  }
}

function finalReadinessOperatorReadinessGateCurrentEvidenceSummary(json) {
  const gate = Array.isArray(json?.gates)
    ? json.gates.find(item => item?.id === 'R9_OWNER_EVIDENCE_OPERATOR_READINESS')
    : null
  const currentEvidence = typeof gate?.currentEvidence === 'string' ? gate.currentEvidence : ''
  const acceptedSubmissionCount = json?.acceptedSubmissionCount
  const completionGuardAcceptedSubmissionCount = json?.completionGuard?.acceptedSubmissionCount
  const acceptedSubmissionCountValid = Number.isInteger(acceptedSubmissionCount) && acceptedSubmissionCount >= 0
  const acceptedSubmissionCountMirrored = acceptedSubmissionCountValid &&
    completionGuardAcceptedSubmissionCount === acceptedSubmissionCount
  const acceptedEvidenceToken = acceptedSubmissionCountValid
    ? `accepted evidence at ${acceptedSubmissionCount}`
    : null
  const requiredTokens = acceptedEvidenceToken
    ? [...OPERATOR_READINESS_GATE_CURRENT_EVIDENCE_TOKENS, acceptedEvidenceToken]
    : [...OPERATOR_READINESS_GATE_CURRENT_EVIDENCE_TOKENS]
  const missingTokens = requiredTokens
    .filter(token => !currentEvidence.includes(token))

  return {
    gateFound: Boolean(gate),
    currentEvidence,
    acceptedSubmissionCount: acceptedSubmissionCountValid ? acceptedSubmissionCount : null,
    completionGuardAcceptedSubmissionCount:
      Number.isInteger(completionGuardAcceptedSubmissionCount) ? completionGuardAcceptedSubmissionCount : null,
    acceptedSubmissionCountValid,
    acceptedSubmissionCountMirrored,
    acceptedEvidenceToken,
    requiredTokens,
    missingTokens,
    currentEvidenceMirrorsExecutionPackCounts:
      Boolean(gate) && acceptedSubmissionCountMirrored && missingTokens.length === 0
  }
}

function finalReadinessTopLevelCompletionSummary(json) {
  const completionGuard = json?.completionGuard ?? {}
  const summary = {
    openGateCount: json?.openGateCount ?? null,
    openGateIds: Array.isArray(json?.openGateIds) ? [...json.openGateIds] : null,
    closedMachineGateCount: json?.closedMachineGateCount ?? null,
    acceptedSubmissionCount: json?.acceptedSubmissionCount ?? null,
    schemaAcceptedSubmissionCount: json?.schemaAcceptedSubmissionCount ?? null,
    blockedSubmissionCount: json?.blockedSubmissionCount ?? null,
    reviewRejectedSubmissionCount: json?.reviewRejectedSubmissionCount ?? null,
    rejectedSubmissionCount: json?.rejectedSubmissionCount ?? null,
    allRequiredKindsSubmittedOwnerActionCount: json?.allRequiredKindsSubmittedOwnerActionCount ?? null,
    allRequiredKindsSubmittedOwnerActionIds: Array.isArray(json?.allRequiredKindsSubmittedOwnerActionIds)
      ? [...json.allRequiredKindsSubmittedOwnerActionIds]
      : null,
    missingOwnerActionCount: json?.missingOwnerActionCount ?? null,
    missingOwnerActionIds: Array.isArray(json?.missingOwnerActionIds) ? [...json.missingOwnerActionIds] : null,
    closureReadyOwnerActionCount: json?.closureReadyOwnerActionCount ?? null,
    closureReadyOwnerActionIds: Array.isArray(json?.closureReadyOwnerActionIds)
      ? [...json.closureReadyOwnerActionIds]
      : null,
    closureReadyGateCount: json?.closureReadyGateCount ?? null,
    closureReadyGateIds: Array.isArray(json?.closureReadyGateIds) ? [...json.closureReadyGateIds] : null,
    assertion: json?.assertions?.topLevelCompletionSummaryMirrorsCompletionGuard ?? null
  }
  const closureState = closureStateFromCompletionGuard(completionGuard)
  return {
    ...summary,
    mirrored: summary.assertion === true &&
      completionSummaryMatchesClosureState(summary, closureState) &&
      completionSummaryMatchesClosureState(completionGuard, closureState)
  }
}

function finalReadinessTerminalArtifactOrderingSummary(json) {
  const ordering = json?.terminalArtifactOrdering ?? {}
  const summary = {
    assertion: json?.assertions?.terminalArtifactOrderingRecordedTruthfully ?? null,
    terminalArtifactId: ordering?.terminalArtifactId ?? null,
    terminalArtifactPath: ordering?.terminalArtifactPath ?? null,
    terminalArtifactRole: ordering?.terminalArtifactRole ?? null,
    selectedDocPointerArtifactId: ordering?.selectedDocPointerArtifactId ?? null,
    selectedDocPointerArtifactPath: ordering?.selectedDocPointerArtifactPath ?? null,
    selectedDocPointerArtifactFileName: ordering?.selectedDocPointerArtifactFileName ?? null,
    selectedDocPointerSelectionStrategy: ordering?.selectedDocPointerSelectionStrategy ?? null,
    selectedDocPointerDiskArtifactBindingCurrent: ordering?.selectedDocPointerDiskArtifactBindingCurrent ?? null,
    selectedDocPointerIsTerminalInput: ordering?.selectedDocPointerIsTerminalInput ?? null,
    docPointerFinalReadinessRowPath: ordering?.docPointerFinalReadinessRowPath ?? null,
    docPointerFinalReadinessRowPassed: ordering?.docPointerFinalReadinessRowPassed ?? null,
    docPointerFinalReadinessRowBootstrapDeferred: ordering?.docPointerFinalReadinessRowBootstrapDeferred ?? null,
    docPointerFinalReadinessRowTopLevelCompletionSummaryMirrored:
      ordering?.docPointerFinalReadinessRowTopLevelCompletionSummaryMirrored ?? null,
    docPointerFinalReadinessRowBindingCapturedBeforeTerminalWrite:
      ordering?.docPointerFinalReadinessRowBindingCapturedBeforeTerminalWrite ?? null
  }
  const commonCurrent = summary.assertion === true &&
    summary.terminalArtifactId === 'r9-open-gates-readiness' &&
    summary.terminalArtifactPath === CURRENT.finalReadiness &&
    summary.terminalArtifactRole === 'terminal-canonical-output' &&
    summary.selectedDocPointerArtifactId === 'r9-doc-pointer-sync' &&
    summary.selectedDocPointerArtifactPath === CURRENT_DOC_POINTER_SYNC_FINAL_PATH &&
    summary.selectedDocPointerArtifactFileName === CURRENT_DOC_POINTER_SYNC_FINAL_FILE_NAME &&
    summary.selectedDocPointerSelectionStrategy === 'current-operator-readiness-final-json' &&
    summary.selectedDocPointerDiskArtifactBindingCurrent === true &&
    summary.selectedDocPointerIsTerminalInput === true &&
    summary.docPointerFinalReadinessRowPath === CURRENT.finalReadiness &&
    summary.docPointerFinalReadinessRowPassed === true
  const strictCurrent = commonCurrent &&
    summary.docPointerFinalReadinessRowBootstrapDeferred === false &&
    summary.docPointerFinalReadinessRowTopLevelCompletionSummaryMirrored === true &&
    summary.docPointerFinalReadinessRowBindingCapturedBeforeTerminalWrite === true
  const refreshBootstrapCurrent = commonCurrent &&
    summary.docPointerFinalReadinessRowBootstrapDeferred === true &&
    summary.docPointerFinalReadinessRowTopLevelCompletionSummaryMirrored === false &&
    summary.docPointerFinalReadinessRowBindingCapturedBeforeTerminalWrite === false

  return {
    ...summary,
    strictCurrent,
    refreshBootstrapCurrent,
    current: strictCurrent || refreshBootstrapCurrent
  }
}

function templateDiskBindingForPath(templatePath, tools) {
  const normalizedPath = normalizeRelativePath(templatePath)
  if (!tools.existsByPath(normalizedPath)) return null

  const content = tools.readFileByPath(normalizedPath)
  let json = null
  try {
    json = JSON.parse(Buffer.from(content).toString('utf8'))
  } catch {
    return null
  }
  const stat = tools.statByPath(normalizedPath)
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

function artifactDiskBindingForPath(artifactPath, tools) {
  const normalizedPath = normalizeRelativePath(artifactPath)
  if (!tools.existsByPath(normalizedPath)) return null

  const stat = tools.statByPath(normalizedPath)
  if (typeof stat.isFile === 'function' && !stat.isFile()) return null

  const content = tools.readFileByPath(normalizedPath)
  return {
    fileName: fileNameForRelativePath(normalizedPath),
    path: normalizedPath,
    sha256: createHash('sha256').update(content).digest('hex'),
    sizeBytes: stat.size,
    mtime: stat.mtime.toISOString()
  }
}

function artifactDiskBindingIsCurrent(binding, expectedPath) {
  const normalizedExpectedPath = normalizeRelativePath(expectedPath)
  return normalizeRelativePath(binding?.path) === normalizedExpectedPath &&
    binding?.fileName === fileNameForRelativePath(normalizedExpectedPath) &&
    typeof binding?.sha256 === 'string' &&
    /^[a-f0-9]{64}$/.test(binding.sha256) &&
    Number.isInteger(binding?.sizeBytes) &&
    binding.sizeBytes > 0 &&
    typeof binding?.mtime === 'string' &&
    !Number.isNaN(Date.parse(binding.mtime))
}

function templateFileBindingMatchesDisk(binding, expectedPath, tools) {
  const normalizedExpectedPath = normalizeRelativePath(expectedPath)
  const diskBinding = templateDiskBindingForPath(normalizedExpectedPath, tools)
  return diskBinding !== null &&
    normalizeRelativePath(binding?.path) === normalizedExpectedPath &&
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
}

function operatorReadinessTemplateBindingsMatchDisk(json, tools) {
  const packets = Array.isArray(json?.executionPack?.submissionPackets)
    ? json.executionPack.submissionPackets
    : []
  const mismatches = []
  let bindingCount = 0

  for (const packet of packets) {
    const evidenceFiles = Array.isArray(packet?.evidenceFiles) ? packet.evidenceFiles : []
    for (const file of evidenceFiles) {
      const expectedPaths = Array.isArray(file?.templatePaths) ? file.templatePaths.map(normalizeRelativePath) : []
      const bindings = Array.isArray(file?.templateFileBindings) ? file.templateFileBindings : []
      bindingCount += bindings.length
      if (!sameStringMembers(bindings.map(binding => binding?.path), expectedPaths)) {
        mismatches.push({
          ownerActionId: packet?.ownerActionId ?? null,
          rawEvidenceKind: file?.rawEvidenceKind ?? null,
          reason: 'template paths and binding paths must match'
        })
        continue
      }
      for (const expectedPath of expectedPaths) {
        const binding = bindings.find(candidate => normalizeRelativePath(candidate?.path) === expectedPath)
        if (!templateFileBindingMatchesDisk(binding, expectedPath, tools)) {
          mismatches.push({
            ownerActionId: packet?.ownerActionId ?? null,
            rawEvidenceKind: file?.rawEvidenceKind ?? null,
            path: expectedPath,
            reason: 'template binding must match current disk file metadata'
          })
        }
      }
    }
  }

  const expectedBindingCount = json?.summary?.submissionPacketTemplateBindingCount
  if (bindingCount !== expectedBindingCount) {
    mismatches.push({
      reason: 'template binding count must match summary.submissionPacketTemplateBindingCount',
      actual: bindingCount,
      expected: expectedBindingCount
    })
  }

  return {
    passed: packets.length === json?.summary?.submissionPacketCount &&
      bindingCount === expectedBindingCount &&
      mismatches.length === 0,
    packetCount: packets.length,
    bindingCount,
    mismatchCount: mismatches.length,
    mismatches: mismatches.slice(0, 5)
  }
}

function shouldAllowInProgressNoWindowSuite() {
  return process.env.DEVHUB_R9_NO_WINDOW_SUITE_IN_PROGRESS === '1' &&
    normalizeRelativePath(process.env.DEVHUB_R9_NO_WINDOW_SUITE_REPORT_PATH) === CURRENT.noWindowSuite
}

function shouldAllowFinalReadinessRefreshBootstrap(reportPath) {
  return process.env.DEVHUB_R9_FINAL_READINESS_REFRESH_IN_PROGRESS === '1' &&
    normalizeRelativePath(reportPath).endsWith(`artifacts/r9-doc-pointer-sync/${CURRENT_DOC_POINTER_SYNC_FINAL_FILE_NAME}`)
}

function shouldAllowDocPointerSyncRefreshBootstrap(reportPath) {
  return process.env.DEVHUB_R9_DOC_POINTER_SYNC_REFRESH_IN_PROGRESS === '1' &&
    normalizeRelativePath(reportPath).endsWith(`artifacts/r9-doc-pointer-sync/${CURRENT_DOC_POINTER_SYNC_FINAL_FILE_NAME}`)
}

const STALE_TEMPLATE_PACK_TOKENS = [
  'artifacts/r9-owner-evidence-submissions/templates/2026-06-08-owner-evidence-template-pack',
  'artifacts/r9-owner-evidence-submissions/2026-06-08-r9-owner-evidence-submissions-template-pack-proof.json'
]

const STALE_CURRENT_TOKENS = [
  '2026-06-09-r9-owner-evidence-submissions-timestamp-contract-final.json',
  '2026-06-09-r9-open-gate-action-dossier-timestamp-contract-final.json',
  '2026-06-09-r9-completion-audit-timestamp-contract-after-action-final.json',
  '2026-06-09-r9-open-gates-readiness-timestamp-contract-suite-final.json',
  '2026-06-09-r9-open-gates-readiness-template-pack-current-suite-final.json',
  '2026-06-09-r9-open-gate-action-dossier-template-pack-current-final.json',
  '2026-06-09-r9-completion-audit-template-pack-current-after-action-final.json',
  '2026-06-09-r9-no-window-command-safety-open-gate-contract-sync.json'
]

const CURRENT_DOC_POINTER_TEXT_TOKENS = [
  `current doc-pointer self-test contract is ${CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT} cases`,
  `currentContract.docPointerSelfTestCaseCount=${CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT}`,
  'terminalArtifactOrderingRecordedTruthfully=true',
  'terminalArtifactRole="terminal-canonical-output"'
]

const STALE_DOC_POINTER_COUNT_TOKENS = [
  'selfTest.caseCount=39',
  'selfTest.caseCount=40',
  'selfTest.caseCount=41',
  'selfTest.caseCount=42',
  'selfTest.caseCount=43',
  'selfTest.caseCount=44',
  'selfTest.caseCount=45',
  'selfTest.caseCount=46',
  'selfTest.caseCount=47',
  'selfTest.caseCount=48',
  'selfTest.caseCount=49',
  'selfTest.caseCount=50',
  'selfTest.caseCount=51',
  'selfTest.caseCount=52',
  'selfTest.caseCount=58',
  'selfTest.caseCount=59',
  'selfTest.caseCount=60',
  'selfTest.caseCount=61',
  'selfTest.caseCount=68',
  'current doc-pointer self-test contract is 42 cases',
  'current doc-pointer self-test contract is 43 cases',
  'current doc-pointer self-test contract is 44 cases',
  'current doc-pointer self-test contract is 45 cases',
  'current doc-pointer self-test contract is 46 cases',
  'current doc-pointer self-test contract is 47 cases',
  'current doc-pointer self-test contract is 48 cases',
  'current doc-pointer self-test contract is 49 cases',
  'current doc-pointer self-test contract is 50 cases',
  'current doc-pointer self-test contract is 51 cases',
  'current doc-pointer self-test contract is 52 cases',
  'current doc-pointer self-test contract is 58 cases',
  'current doc-pointer self-test contract is 59 cases',
  'current doc-pointer self-test contract is 60 cases',
  'current doc-pointer self-test contract is 61 cases',
  'current doc-pointer self-test contract is 63 cases',
  'current doc-pointer self-test contract is 65 cases',
  'current doc-pointer self-test contract is 66 cases',
  'current doc-pointer self-test contract is 68 cases',
  'Current doc-pointer self-test count is 50',
  'Current doc-pointer self-test count is 51',
  'Current doc-pointer self-test count is 52',
  'Current doc-pointer self-test count is 58',
  'Current doc-pointer self-test count is 59',
  'Current doc-pointer self-test count is 60',
  'Current doc-pointer self-test count is 61',
  'Current doc-pointer self-test count is 63',
  'Current doc-pointer self-test count is 65',
  'Current doc-pointer self-test count is 66',
  'Current doc-pointer self-test count is 68',
  'current doc-pointer self-test count is 50',
  'current doc-pointer self-test count is 51',
  'current doc-pointer self-test count is 52',
  'current doc-pointer self-test count is 55',
  'current doc-pointer self-test count is 56',
  'current doc-pointer self-test count is 57',
  'current doc-pointer self-test count is 58',
  'current doc-pointer self-test count is 59',
  'current doc-pointer self-test count is 60',
  'current doc-pointer self-test count is 61',
  'current doc-pointer self-test count is 62',
  'current doc-pointer self-test count is 63',
  'current doc-pointer self-test count is 65',
  'current doc-pointer self-test count is 66',
  'current doc-pointer self-test count is 67',
  'current doc-pointer self-test count is 68',
  'doc-pointer sync is 40-case',
  'doc-pointer sync is 41-case',
  'doc-pointer sync is 42-case',
  'doc-pointer sync is 43-case',
  'doc-pointer sync is 44-case',
  'doc-pointer sync is 47-case',
  'doc-pointer sync is 48-case',
  'doc-pointer sync is 49-case',
  'doc-pointer sync is 50-case',
  'doc-pointer sync is 51-case',
  'doc-pointer sync is 52-case',
  'doc-pointer sync is 55-case',
  'doc-pointer sync is 56-case',
  'doc-pointer sync is 57-case',
  'doc-pointer sync is 58-case',
  'doc-pointer sync is 59-case',
  'doc-pointer sync is 60-case',
  'doc-pointer sync is 61-case',
  'doc-pointer sync is 62-case',
  'doc-pointer sync is 63-case',
  'doc-pointer sync is 65-case',
  'doc-pointer sync is 66-case',
  'doc-pointer sync is 67-case',
  'doc-pointer sync is 68-case',
  'doc-pointer sync 40-case coverage',
  'doc-pointer sync 41-case coverage',
  'doc-pointer sync 42-case coverage',
  'doc-pointer sync 43-case coverage',
  'doc-pointer sync 44-case coverage',
  'doc-pointer sync 45-case coverage',
  'doc-pointer sync 46-case coverage',
  'doc-pointer sync 47-case coverage',
  'doc-pointer sync 48-case coverage',
  'doc-pointer sync 49-case coverage',
  'doc-pointer sync 50-case coverage',
  'doc-pointer sync 51-case coverage',
  'doc-pointer sync 52-case coverage',
  'doc-pointer sync 55-case coverage',
  'doc-pointer sync 56-case coverage',
  'doc-pointer sync 57-case coverage',
  'doc-pointer sync 58-case coverage',
  'doc-pointer sync 59-case coverage',
  'doc-pointer sync 60-case coverage',
  'doc-pointer sync 61-case coverage',
  'doc-pointer sync 62-case coverage',
  'doc-pointer sync 63-case coverage',
  'doc-pointer sync 65-case coverage',
  'doc-pointer sync 66-case coverage',
  'doc-pointer sync 67-case coverage',
  'doc-pointer sync 68-case coverage',
  'doc-pointer sync 65-case',
  'doc-pointer sync 66-case',
  'doc-pointer sync 67-case',
  'doc-pointer sync 68-case',
  '65-case doc-pointer',
  '66-case doc-pointer',
  '67-case doc-pointer',
  '68-case doc-pointer',
  'doc-pointer sync across 6 documents and 10 artifacts with a 39-case self-test',
  'doc-pointer sync across 6 documents and 10 artifacts with a 41-case self-test',
  'doc-pointer sync across 6 documents and 10 artifacts with a 42-case self-test',
  'doc-pointer sync across 6 documents and 10 artifacts with a 43-case self-test',
  'doc-pointer sync across 6 documents and 10 artifacts with a 44-case self-test',
  'doc-pointer sync across 6 documents and 10 artifacts with a 45-case self-test',
  'doc-pointer sync across 8 documents and 10 artifacts with a 46-case self-test',
  'doc-pointer sync across 8 documents and 10 artifacts with a 47-case self-test',
  'doc-pointer sync across 8 documents and 10 artifacts with a 48-case self-test',
  'doc-pointer sync across 8 documents and 10 artifacts with a 49-case self-test',
  'doc-pointer sync across 8 documents and 10 artifacts with a 50-case self-test',
  'doc-pointer sync across 8 documents and 11 artifacts with a 51-case self-test',
  'doc-pointer sync across 8 documents and 11 artifacts with a 52-case self-test',
  'doc-pointer sync across 14 documents and 11 artifacts with a 57-case self-test',
  'doc-pointer sync across 14 documents and 11 artifacts with a 61-case self-test',
  'doc-pointer sync across 14 documents and 11 artifacts with a 62-case self-test',
  'doc-pointer sync across 14 documents and 11 artifacts with a 63-case self-test',
  'doc-pointer sync across 14 documents and 11 artifacts with a 64-case self-test',
  'doc-pointer sync across 14 documents and 11 artifacts with a 65-case self-test',
  'doc-pointer sync across 14 documents and 11 artifacts with a 66-case self-test',
  'doc-pointer sync across 14 documents and 11 artifacts with a 67-case self-test',
  'doc-pointer sync across 14 documents and 11 artifacts with a 68-case self-test',
  'current doc-pointer report remains at 61 cases',
  'current doc-pointer report remains at 62 cases',
  'the current doc-pointer report remains at 61 cases',
  'the current doc-pointer report remains at 62 cases',
  'doc-pointer sync 当前为 61-case self-test',
  'doc-pointer sync 当前为 62-case self-test',
  'doc-pointer sync 当前为 63-case self-test',
  'doc-pointer sync 当前为 64-case self-test',
  'doc-pointer sync 当前为 65-case self-test',
  'doc-pointer sync 当前为 66-case self-test',
  'doc-pointer sync 当前为 67-case self-test',
  'doc-pointer sync 当前为 68-case self-test',
  'doc-pointer sync 当前自测为 61 cases',
  'doc-pointer sync 当前自测为 62 cases',
  'doc-pointer sync 当前自测为 63 cases',
  'doc-pointer sync 当前自测为 64 cases',
  'doc-pointer sync 当前自测为 65 cases',
  'doc-pointer sync 当前自测为 66 cases',
  'doc-pointer sync 当前自测为 67 cases',
  'doc-pointer sync 当前自测为 68 cases',
  'doc-pointer sync is 54-case',
  'doc-pointer sync is 64-case',
  'doc-pointer sync 64-case coverage',
  'doc-pointer self-test contract is 54 cases',
  'doc-pointer self-test contract is 64 cases',
  'doc-pointer self-test contract is 65 cases',
  'doc-pointer self-test contract is 66 cases',
  'doc-pointer self-test contract is 67 cases',
  'doc-pointer self-test contract is 68 cases',
  'current doc-pointer self-test contract is 54 cases',
  'current doc-pointer self-test contract is 64 cases',
  'current doc-pointer self-test contract is 65 cases',
  'current doc-pointer self-test contract is 66 cases',
  'current doc-pointer self-test contract is 67 cases',
  'current doc-pointer self-test contract is 68 cases',
  'Current doc-pointer self-test count is 54.',
  'Current doc-pointer self-test count is 57.',
  'Current doc-pointer self-test count is 58.',
  'Current doc-pointer self-test count is 59.',
  'Current doc-pointer self-test count is 60.',
  'Current doc-pointer self-test count is 61.',
  'Current doc-pointer self-test count is 62.',
  'Current doc-pointer self-test count is 63.',
  'Current doc-pointer self-test count is 64.',
  'Current doc-pointer self-test count is 65.',
  'Current doc-pointer self-test count is 66.',
  'Current doc-pointer self-test count is 67.',
  'Current doc-pointer self-test count is 68.',
  'checkedDocuments=8',
  'top-level checkedDocuments=8',
  'checked documents=8',
  '8 checked documents',
  '8 zero stale rows',
  '8 个 zero stale rows',
  '8 documents and 11 artifacts',
  '8 documents and 11 current artifacts',
  '8 个文档',
  '覆盖 8 个文档',
  'Current doc-pointer checked document/artifact count is 8/11.',
  '47 个 self-test cases',
  '48 个 self-test cases',
  '49 个 self-test cases',
  '50 个 self-test cases',
  '51 个 self-test cases',
  '52 个 self-test cases',
  '57 个 self-test cases',
  '58 个 self-test cases',
  '59 个 self-test cases',
  '61 个 self-test cases',
  '62 个 self-test cases',
  '63 个 self-test cases',
  '64 个 self-test cases',
  '65 个 self-test cases',
  '66 个 self-test cases',
  '67 个 self-test cases',
  '68 个 self-test cases',
  'doc-pointer child proof validates 6 documents',
  'including the 6-document / 10-artifact pointer contract',
  'including the 8-document / 10-artifact pointer contract',
  'docPointerSelfTestCaseCount=39',
  'docPointerSelfTestCaseCount=40',
  'docPointerSelfTestCaseCount=41',
  'docPointerSelfTestCaseCount=42',
  'docPointerSelfTestCaseCount=43',
  'docPointerSelfTestCaseCount=44',
  'docPointerSelfTestCaseCount=45',
  'docPointerSelfTestCaseCount=46',
  'docPointerSelfTestCaseCount=47',
  'docPointerSelfTestCaseCount=48',
  'docPointerSelfTestCaseCount=49',
  'docPointerSelfTestCaseCount=50',
  'docPointerSelfTestCaseCount=51',
  'docPointerSelfTestCaseCount=52',
  'docPointerSelfTestCaseCount=53',
  'docPointerSelfTestCaseCount=54',
  'docPointerSelfTestCaseCount=55',
  'docPointerSelfTestCaseCount=56',
  'docPointerSelfTestCaseCount=57',
  'docPointerSelfTestCaseCount=58',
  'docPointerSelfTestCaseCount=59',
  'docPointerSelfTestCaseCount=60',
  'docPointerSelfTestCaseCount=61',
  'docPointerSelfTestCaseCount=62',
  'docPointerSelfTestCaseCount=63',
  'docPointerSelfTestCaseCount=64',
  'docPointerSelfTestCaseCount=65',
  'docPointerSelfTestCaseCount=66',
  'docPointerSelfTestCaseCount=67',
  'docPointerSelfTestCaseCount=68',
  'currentContract.docPointerSelfTestCaseCount=39',
  'currentContract.docPointerSelfTestCaseCount=40',
  'currentContract.docPointerSelfTestCaseCount=41',
  'currentContract.docPointerSelfTestCaseCount=42',
  'currentContract.docPointerSelfTestCaseCount=43',
  'currentContract.docPointerSelfTestCaseCount=44',
  'currentContract.docPointerSelfTestCaseCount=45',
  'currentContract.docPointerSelfTestCaseCount=46',
  'currentContract.docPointerSelfTestCaseCount=47',
  'currentContract.docPointerSelfTestCaseCount=48',
  'currentContract.docPointerSelfTestCaseCount=49',
  'currentContract.docPointerSelfTestCaseCount=50',
  'currentContract.docPointerSelfTestCaseCount=51',
  'currentContract.docPointerSelfTestCaseCount=52',
  'currentContract.docPointerSelfTestCaseCount=53',
  'currentContract.docPointerSelfTestCaseCount=54',
  'currentContract.docPointerSelfTestCaseCount=55',
  'currentContract.docPointerSelfTestCaseCount=56',
  'currentContract.docPointerSelfTestCaseCount=57',
  'currentContract.docPointerSelfTestCaseCount=58',
  'currentContract.docPointerSelfTestCaseCount=59',
  'currentContract.docPointerSelfTestCaseCount=60',
  'currentContract.docPointerSelfTestCaseCount=61',
  'currentContract.docPointerSelfTestCaseCount=62',
  'currentContract.docPointerSelfTestCaseCount=63',
  'currentContract.docPointerSelfTestCaseCount=64',
  'currentContract.docPointerSelfTestCaseCount=65',
  'currentContract.docPointerSelfTestCaseCount=66',
  'currentContract.docPointerSelfTestCaseCount=67',
  'currentContract.docPointerSelfTestCaseCount=68'
]

const STALE_ARTIFACT_PATH_TYPO_TOKENS = [
  'artgrepifacts/',
  'artifcats/',
  'artifacts\\'
]

const STALE_CURRENT_EVIDENCE_CHAIN_COUNT_TOKENS = [
  'readiness ledger 当前为 60-case self-test',
  'readiness ledger 当前为 62-case self-test',
  'readiness ledger 当前为 63-case self-test',
  'readiness ledger 当前为 64-case self-test',
  'readiness ledger 当前为 65-case self-test',
  'readiness ledger 当前为 66-case self-test',
  'readiness ledger 当前为 67-case self-test',
  'readiness ledger 当前为 68-case self-test',
  'readiness ledger 当前为 69-case self-test',
  'readiness ledger 当前为 70-case self-test',
  'readiness ledger 当前为 89-case self-test',
  'readiness ledger 当前自测为 60 cases',
  'readiness ledger 当前自测为 62 cases',
  'readiness ledger 当前自测为 63 cases',
  'readiness ledger 当前自测为 64 cases',
  'readiness ledger 当前自测为 65 cases',
  'readiness ledger 当前自测为 66 cases',
  'readiness ledger 当前自测为 67 cases',
  'readiness ledger 当前自测为 68 cases',
  'readiness ledger 当前自测为 69 cases',
  'readiness ledger 当前自测为 70 cases',
  'readiness ledger 当前自测为 89 cases',
  'action dossier 当前为 23-case self-test',
  'action dossier 当前为 28-case self-test',
  'action dossier 当前为 30-case self-test',
  'action dossier 当前为 31-case self-test',
  'action dossier 当前自测为 23 cases',
  'action dossier 当前自测为 28 cases',
  'action dossier 当前自测为 30 cases',
  'action dossier 当前自测为 31 cases',
  'action dossier 28-case coverage',
  'action dossier 28-case self-test',
  'action dossier 30-case self-test',
  'action dossier 31-case self-test',
  'action dossier is 28-case',
  'action dossier is 30-case',
  'action dossier is 31-case',
  'with a 30-case self-test; its completion audit child proof',
  'embedded self-test is now 30 cases',
  'operator readiness 当前为 23-case self-test',
  'operator readiness 当前为 25-case self-test',
  'operator readiness 当前为 26-case self-test',
  'operator readiness 当前为 27-case self-test',
  'operator readiness 当前为 28-case self-test',
  'operator readiness 当前为 31-case self-test',
  'operator readiness 当前自测为 23 cases',
  'operator readiness 当前自测为 25 cases',
  'operator readiness 当前自测为 26 cases',
  'operator readiness 当前自测为 28 cases',
  'operator readiness 当前自测为 31 cases',
  'operator-readiness 当前为 23-case self-test',
  'operator-readiness 当前为 25-case self-test',
  'operator-readiness 当前为 26-case self-test',
  'operator-readiness 当前为 27-case self-test',
  'operator-readiness 当前为 28-case self-test',
  'operator-readiness 当前为 31-case self-test',
  'operator-readiness 当前自测为 23 cases',
  'operator-readiness 当前自测为 25 cases',
  'operator-readiness 当前自测为 26 cases',
  'operator-readiness 当前自测为 28 cases',
  'operator-readiness 当前自测为 31 cases',
  'operator readiness has `selfTest.caseCount=23`',
  'operator readiness has `selfTest.caseCount=25`',
  'operator readiness has `selfTest.caseCount=26`',
  'operator readiness has `selfTest.caseCount=27`',
  'operator readiness has `selfTest.caseCount=28`',
  'operator readiness has `selfTest.caseCount=31`',
  'owner-evidence operator readiness has `selfTest.caseCount=23`',
  'owner-evidence operator readiness has `selfTest.caseCount=25`',
  'owner-evidence operator readiness has `selfTest.caseCount=26`',
  'owner-evidence operator readiness has `selfTest.caseCount=27`',
  'owner-evidence operator readiness has `selfTest.caseCount=28`',
  'owner-evidence operator readiness has `selfTest.caseCount=31`',
  'owner-evidence operator readiness is 25-case',
  'owner-evidence operator readiness is 26-case',
  'owner-evidence operator readiness is 27-case',
  'owner-evidence operator readiness is 28-case',
  'owner-evidence operator readiness is 31-case',
  'owner-evidence operator readiness 25-case coverage',
  'owner-evidence operator readiness 26-case coverage',
  'owner-evidence operator readiness 27-case coverage',
  'owner-evidence operator readiness 28-case coverage',
  'owner-evidence operator readiness 31-case coverage',
  '23-case operator readiness',
  '25-case operator readiness',
  '26-case operator readiness',
  '27-case operator readiness',
  '28-case operator readiness',
  '31-case operator readiness',
  '23-case operator-readiness',
  '25-case operator-readiness',
  '26-case operator-readiness',
  '27-case operator-readiness',
  '28-case operator-readiness',
  '31-case operator-readiness',
  'operator-readiness child proof uses a 23-case self-test',
  'operator-readiness child proof uses a 25-case self-test',
  'operator-readiness child proof uses a 26-case self-test',
  'operator-readiness child proof uses a 27-case self-test',
  'operator-readiness child proof uses a 28-case self-test',
  'operator-readiness child proof uses a 31-case self-test',
  'operator-readiness proof `artifacts/r9-owner-evidence-operator-readiness/2026-06-09-r9-owner-evidence-operator-readiness-final.json` with 7 execution-pack rows, a 10-item submission review checklist on every row, 8 template file bindings, action-dossier context bindings, 36 raw-evidence semantic review rules across all rows and packets, and a 23-case self-test',
  'operator-readiness proof `artifacts/r9-owner-evidence-operator-readiness/2026-06-09-r9-owner-evidence-operator-readiness-final.json` with 7 execution-pack rows, a 10-item submission review checklist on every row, 8 template file bindings, action-dossier context bindings, 36 raw-evidence semantic review rules across all rows and packets, and a 25-case self-test',
  'operator-readiness proof `artifacts/r9-owner-evidence-operator-readiness/2026-06-09-r9-owner-evidence-operator-readiness-final.json` with 7 execution-pack rows, a 10-item submission review checklist on every row, 8 template file bindings, action-dossier context bindings, 36 raw-evidence semantic review rules across all rows and packets, and a 26-case self-test',
  'operator-readiness proof `artifacts/r9-owner-evidence-operator-readiness/2026-06-09-r9-owner-evidence-operator-readiness-final.json` with 7 execution-pack rows, a 10-item submission review checklist on every row, 8 template file bindings, action-dossier context bindings, 36 raw-evidence semantic review rules across all rows and packets, and a 27-case self-test',
  'operator-readiness proof `artifacts/r9-owner-evidence-operator-readiness/2026-06-09-r9-owner-evidence-operator-readiness-final.json` with 7 execution-pack rows, a 10-item submission review checklist on every row, 8 template file bindings, action-dossier context bindings, 36 raw-evidence semantic review rules across all rows and packets, and a 28-case self-test',
  'operator-readiness proof `artifacts/r9-owner-evidence-operator-readiness/2026-06-09-r9-owner-evidence-operator-readiness-final.json` with 7 execution-pack rows, a 10-item submission review checklist on every row, 8 template file bindings, action-dossier context bindings, 40 raw-evidence semantic review rules across all rows and packets, and a 31-case self-test',
  'Current operator-readiness self-test count is 23.',
  'Current operator-readiness self-test count is 25.',
  'Current operator-readiness self-test count is 26.',
  'Current operator-readiness self-test count is 27.',
  'Current operator-readiness self-test count is 28.',
  'Current operator-readiness self-test count is 31.',
  'Current action-dossier self-test count is 23.',
  'Current action-dossier self-test count is 28.',
  'Current action-dossier self-test count is 30.',
  'Current action-dossier self-test count is 31.',
  'action dossier 当前为 31-case self-test',
  'action dossier 当前自测为 31 cases',
  'action dossier 31-case coverage',
  'completion audit 当前为 32-case self-test',
  'completion audit 当前为 38-case self-test',
  'completion audit 当前为 40-case self-test',
  'completion audit 当前为 41-case self-test',
  'completion audit 当前自测为 32 cases',
  'completion audit 当前自测为 38 cases',
  'completion audit 当前自测为 40 cases',
  'completion audit 当前自测为 41 cases',
  'completion audit 38-case coverage',
  'completion audit 40-case coverage',
  'completion audit 41-case coverage',
  'completion audit 38-case self-test',
  'completion audit is 38-case',
  'The audit now runs an embedded 39-case self-test',
  'embedded 39-case self-test',
  'owner evidence 81-case',
  'owner evidence 81-case coverage',
  'owner evidence is now 81-case',
  'owner evidence self-test has 81 cases',
  'owner evidence self-test now has 81 cases',
  'owner evidence 82-case',
  'owner evidence 82-case coverage',
  'owner evidence is now 82-case',
  'owner evidence self-test has 82 cases',
  'owner evidence self-test now has 82 cases',
  'owner evidence 106-case',
  'owner evidence 106-case coverage',
  'owner evidence is now 106-case',
  'owner evidence self-test has 106 cases',
  'owner evidence self-test now has 106 cases',
  'owner evidence 110-case',
  'owner evidence 110-case coverage',
  'Owner evidence is now 110-case',
  'owner evidence is now 110-case',
  'owner evidence self-test has 110 cases',
  'owner evidence self-test now has 110 cases',
  'owner evidence 115-case',
  'owner evidence 115-case coverage',
  'Owner evidence is now 115-case',
  'owner evidence is now 115-case',
  'owner evidence self-test has 115 cases',
  'owner evidence self-test now has 115 cases',
  'owner evidence 116-case',
  'owner evidence 116-case coverage',
  'Owner evidence is now 116-case',
  'owner evidence is now 116-case',
  'owner evidence self-test has 116 cases',
  'owner evidence self-test now has 116 cases',
  'Current owner evidence self-test count is 106',
  'current owner evidence self-test count is 106',
  'owner evidence artifact 自测为 106 cases',
  'owner evidence 自测为 106 cases',
  'Current owner evidence self-test count is 110',
  'current owner evidence self-test count is 110',
  'owner evidence artifact 自测为 110 cases',
  'owner evidence 自测为 110 cases',
  'Current owner evidence self-test count is 115',
  'current owner evidence self-test count is 115',
  'owner evidence artifact 自测为 115 cases',
  'owner evidence 自测为 115 cases',
  'Current owner evidence self-test count is 116',
  'current owner evidence self-test count is 116',
  'owner evidence artifact 自测为 116 cases',
  'owner evidence 自测为 116 cases',
  'Current owner evidence self-test count is 82',
  'current owner evidence self-test count is 82',
  'owner evidence artifact 自测为 82 cases',
  'owner evidence 自测为 82 cases',
  'Current owner evidence self-test count is 81',
  'current owner evidence self-test count is 81',
  'owner evidence artifact 自测为 81 cases',
  'owner evidence 自测为 81 cases',
  'owner-evidence 81-case',
  'owner-evidence 81-case coverage',
  'owner-evidence self-test has 81 cases',
  'owner-evidence self-test now has 81 cases',
  'owner-evidence 82-case',
  'owner-evidence 82-case coverage',
  'owner-evidence self-test has 82 cases',
  'owner-evidence self-test now has 82 cases',
  'owner-evidence 106-case',
  'owner-evidence 106-case coverage',
  'owner-evidence self-test has 106 cases',
  'owner-evidence self-test now has 106 cases',
  'owner-evidence 110-case',
  'owner-evidence 110-case coverage',
  'owner-evidence self-test has 110 cases',
  'owner-evidence self-test now has 110 cases',
  'owner-evidence 115-case',
  'owner-evidence 115-case coverage',
  'owner-evidence self-test has 115 cases',
  'owner-evidence self-test now has 115 cases',
  'owner-evidence 116-case',
  'owner-evidence 116-case coverage',
  'owner-evidence self-test has 116 cases',
  'owner-evidence self-test now has 116 cases',
  'Current owner-evidence self-test count is 106',
  'current owner-evidence self-test count is 106',
  'owner-evidence 自测为 106 cases',
  '最新 owner evidence artifact 自测为 106 cases',
  '106-case owner-evidence',
  'Current owner-evidence self-test count is 110',
  'current owner-evidence self-test count is 110',
  'owner-evidence 自测为 110 cases',
  '最新 owner evidence artifact 自测为 110 cases',
  '110-case owner-evidence',
  'Current owner-evidence self-test count is 115',
  'current owner-evidence self-test count is 115',
  'owner-evidence 自测为 115 cases',
  '最新 owner evidence artifact 自测为 115 cases',
  '115-case owner-evidence',
  'Current owner-evidence self-test count is 116',
  'current owner-evidence self-test count is 116',
  'owner-evidence 自测为 116 cases',
  '最新 owner evidence artifact 自测为 116 cases',
  '116-case owner-evidence',
  'Current owner-evidence self-test count is 82',
  'current owner-evidence self-test count is 82',
  'owner-evidence 自测为 82 cases',
  '最新 owner evidence artifact 自测为 82 cases',
  '82-case owner-evidence',
  'Current owner-evidence self-test count is 81',
  'current owner-evidence self-test count is 81',
  'owner-evidence 自测为 81 cases',
  '最新 owner evidence artifact 自测为 81 cases',
  '81-case owner-evidence',
  'caseCount=81',
  'caseCount=106',
  'caseCount=110',
  'caseCount=115',
  'caseCount=116',
  'selfTest.caseCount=81',
  'selfTest.caseCount=116',
  'selfTest.caseCount=106',
  'selfTest.caseCount=110',
  'selfTest.caseCount=115',
  '35-semantic-rule',
  '35 semantic-rule count',
  '35 semantic review rules',
  '35-rule / 10-review-checklist',
  '35-rule / 10-review',
  'open-gate contract sync is 32-case',
  'open-gate contract sync is 38-case',
  'open-gate contract sync is 39-case',
  'open-gate contract sync is 40-case',
  'open-gate contract sync is 41-case',
  'open-gate contract sync is 48-case',
  'open-gate contract sync is 49-case',
  'current open-gate contract-sync count is 44-case',
  'current open-gate contract-sync count is 49-case',
  'open-gate contract sync 40-case',
  'open-gate contract sync 41-case',
  'open-gate contract sync 48-case',
  'open-gate contract sync 49-case',
  'open-gate contract sync is 40-case coverage',
  'open-gate contract sync is 41-case coverage',
  'open-gate contract sync is 48-case coverage',
  'open-gate contract sync is 49-case coverage',
  'and a 42-case self-test',
  '38-case contract-sync proof',
  '39-case contract-sync proof',
  '40-case contract-sync proof',
  '41-case contract-sync proof',
  '48-case contract-sync proof',
  '49-case contract-sync proof',
  '48-case contract-sync',
  '49-case contract-sync',
  'open-gate/action/raw-evidence/flag sync plus doc-pointer final-chain validation in the 32-case contract-sync proof',
  'open-gate/action/raw-evidence/flag sync plus doc-pointer final-chain validation in the 38-case contract-sync proof',
  'open-gate/action/raw-evidence/flag sync plus doc-pointer final-chain validation in the 43-case contract-sync proof',
  'open-gate/action/raw-evidence/flag sync plus doc-pointer final-chain validation in the 49-case contract-sync proof',
  '53-case doc-pointer, 43-case contract-sync',
  'contract-sync proof, doc-pointer sync across 6 documents and 10 artifacts with a 44-case self-test',
  'contract-sync proof, doc-pointer sync across 6 documents and 10 artifacts with a 45-case self-test',
  'final readiness is 63-case',
  'final readiness is 64-case',
  'final readiness is 65-case',
  'final readiness is 66-case',
  'final readiness is 67-case',
  'final readiness is 68-case',
  'final readiness is 69-case',
  'final readiness is 70-case',
  'final readiness is 71-case',
  'final readiness is 72-case',
  'final readiness is 83-case',
  'final readiness is 84-case',
  'final readiness is 86-case',
  'final readiness is 89-case',
  'final readiness is now 84-case',
  'final readiness is now 86-case',
  'final readiness is now 89-case',
  'final readiness 64-case',
  'final readiness 65-case',
  'final readiness 66-case',
  'final readiness 67-case',
  'final readiness 68-case',
  'final readiness 69-case',
  'final readiness 70-case',
  'final readiness 71-case',
  'final readiness 72-case',
  'final readiness 73-case',
  'final readiness 83-case',
  'final readiness 84-case',
  'final readiness 86-case',
  '65-case readiness',
  '66-case readiness',
  '68-case readiness',
  '71-case readiness',
  '72-case readiness',
  '73-case readiness',
  '83-case readiness',
  '84-case readiness, 62-case doc-pointer',
  '86-case readiness',
  '86-case readiness, 62-case doc-pointer',
  'selfTest.caseCount=65',
  'selfTest.caseCount=66',
  'selfTest.caseCount=67',
  'selfTest.caseCount=68',
  'selfTest.caseCount=69',
  'selfTest.caseCount=71',
  'selfTest.caseCount=72',
  'selfTest.caseCount=73',
  'selfTest.caseCount=83',
  'selfTest.caseCount=84',
  'selfTest.caseCount=86',
  '`selfTest.caseCount` is `84`',
  '`selfTest.caseCount` is `86`',
  'selfTest.caseCount` is `84`',
  'selfTest.caseCount` is `86`',
  'current readiness self-test 84-case evidence',
  'current readiness self-test 86-case evidence',
  'Current final readiness self-test count is 83',
  'Current final readiness self-test count is 84',
  'Current final readiness self-test count is 86',
  'carries an 84-case readiness self-test',
  'carries a 84-case readiness self-test',
  'carries an 86-case readiness self-test',
  'carries a 86-case readiness self-test',
  'readiness ledger 当前自测为 71 cases',
  'readiness ledger 当前自测为 72 cases',
  'readiness ledger 当前自测为 73 cases',
  'readiness ledger 当前自测为 83 cases',
  'readiness ledger 当前自测为 84 cases',
  'readiness ledger 当前自测为 86 cases',
  'readiness ledger 当前自测为 87 cases',
  'readiness ledger 当前为 71-case self-test',
  'readiness ledger 当前为 72-case self-test',
  'readiness ledger 当前为 73-case self-test',
  'readiness ledger 当前为 83-case self-test',
  'readiness ledger 当前为 84-case self-test',
  'readiness ledger 当前为 86-case self-test',
  'readiness ledger 当前为 87-case self-test',
  'doc-pointer sync 当前为 39-case self-test',
  'doc-pointer sync 当前为 42-case self-test',
  'doc-pointer sync 当前为 43-case self-test',
  'doc-pointer sync 当前为 47-case self-test',
  'doc-pointer sync 当前为 54-case self-test',
  'doc-pointer sync 当前自测为 39 cases',
  'doc-pointer sync 当前自测为 42 cases',
  'doc-pointer sync 当前自测为 43 cases',
  'doc-pointer sync 当前自测为 47 cases',
  'doc-pointer sync 当前自测为 54 cases',
  'contract sync 当前为 31-case self-test',
  'contract sync 当前为 32-case self-test',
  'contract sync 当前为 37-case self-test',
  'contract sync 当前为 38-case self-test',
  'contract sync 当前为 39-case self-test',
  'contract sync 当前为 44-case self-test',
  'contract sync 当前为 48-case self-test',
  'contract sync 当前为 49-case self-test',
  'contract sync 当前自测为 31 cases',
  'contract sync 当前自测为 32 cases',
  'contract sync 当前自测为 37 cases',
  'contract sync 当前自测为 38 cases',
  'contract sync 当前自测为 39 cases',
  'contract sync 当前自测为 44 cases',
  'contract sync 当前自测为 48 cases',
  'contract sync 当前自测为 49 cases',
  '38 个 self-test cases',
  '39 个 self-test cases',
  '42 个 self-test cases',
  '43 个 self-test cases',
  'self-test is now 28 cases',
  'its embedded self-test is now 29 cases',
  'embedded self-test is now 29 cases',
  'self-test is now 38 cases',
  '最低 suite 合同仍兼容 `selfTest.caseCount>=23`',
  '最低 suite 合同仍保留 `selfTest.caseCount>=23`'
]

const STALE_COMPLETION_REPORT_VALIDATION_ROW_COUNT_TOKENS = [
  '90-case owner-evidence / 36-rule operator-readiness contract',
  'selfTest.caseCount=95',
  'Doc-pointer is now 55 cases',
  'final readiness is now 74 cases',
  'selfTest.caseCount=55',
  'self-test count is 74'
]

const STALE_COMPLETION_REPORT_WHAT_CHANGED_COUNT_TOKENS = [
  'raises the owner-evidence self-test contract to 95 cases',
  'semantic review contract to 36 rules',
  'increasing the current doc-pointer self-test contract to 54 cases',
  'docPointerSelfTestCaseCount=55',
  'doc-pointer self-test contract at 55 cases',
  'readiness self-test coverage at 71 cases'
]

const CURRENT_PRODUCT_STATE_EXPECTED_VALUES = {
  openGateCount: CURRENT_DOC_OPEN_GATE_COUNT,
  acceptedSubmissionCount: CURRENT_DOC_ACCEPTED_SUBMISSION_COUNT,
  schemaAcceptedSubmissionCount: CURRENT_DOC_SCHEMA_ACCEPTED_SUBMISSION_COUNT,
  allRequiredKindsSubmittedOwnerActionCount: CURRENT_DOC_ALL_REQUIRED_KINDS_SUBMITTED_OWNER_ACTION_COUNT,
  missingOwnerActionCount: CURRENT_DOC_MISSING_OWNER_ACTION_COUNT,
  closureReadyOwnerActionCount: CURRENT_DOC_CLOSURE_READY_OWNER_ACTION_COUNT,
  closureReadyGateCount: CURRENT_DOC_CLOSURE_READY_GATE_COUNT
}
const CURRENT_PRODUCT_STATE_ARTIFACT_PATHS = [
  CURRENT.currentIncomingOwnerEvidence,
  CURRENT.openGateContractSync,
  CURRENT.readinessRefresh,
  CURRENT.finalReadiness,
  CURRENT_DOC_POINTER_SYNC_FINAL_PATH
]
const CURRENT_PRODUCT_STATE_LANGUAGE_PATTERN = /(?:\bcurrent\b|\blatest\b|\bstill reports?\b|\bremains?\b|当前|最新)/iu
const CURRENT_PRODUCT_STATE_HISTORICAL_CONTEXT_PATTERN = /(?:historical|supersed(?:e|es|ed|ing)|must not (?:hard-code|assume)|不得硬编码|不得假定|不可假定)/iu
const CURRENT_PRODUCT_STATE_TEMPLATE_CONTEXT_PATTERN = /(?:template(?: |-)?pack|templateOnly|scaffolding|模板包|脚手架)/iu

const IN_PROGRESS_DEFERRED_ARTIFACT_IDS = new Set([
  'open-gate-contract-sync',
  'readiness-refresh',
  'action-dossier',
  'completion-audit',
  'final-readiness'
])
const FINAL_READINESS_REFRESH_DEFERRED_ARTIFACT_IDS = new Set([
  'readiness-refresh',
  'action-dossier',
  'completion-audit',
  'final-readiness'
])
const DOC_POINTER_REFRESH_DEFERRED_ARTIFACT_IDS = new Set([
  'no-window-suite',
  'open-gate-contract-sync',
  'readiness-refresh',
  'final-readiness'
])

const DOCS = [
  {
    id: 'ai-detection-r9',
    root: 'devhub',
    path: 'docs/r8/ai-detection-r9.md',
    required: [
      ...CURRENT_DOC_POINTER_TEXT_TOKENS,
      CURRENT.currentIncomingOwnerEvidence,
      CURRENT.ownerEvidenceOperatorReadiness,
      CURRENT.noWindowSuite,
      CURRENT.noWindowCommandSafety,
      CURRENT.openGateContractSync,
      CURRENT.readinessRefresh,
      CURRENT.actionDossier,
      CURRENT.completionAudit,
      CURRENT.finalReadiness,
      CURRENT_COMPLETION_REPORT_POINTER_EN,
      CURRENT.templatePackDir,
      CURRENT.templatePackProof,
      CURRENT_OWNER_EVIDENCE_README_CLOSURE_REVIEW_GUIDANCE_TOKEN,
      CURRENT_OWNER_EVIDENCE_README_CURRENT_REVISION_GUIDANCE_TOKEN,
      CURRENT_OWNER_EVIDENCE_README_REVIEW_STATUS_GUIDANCE_TOKEN,
      CURRENT_OWNER_EVIDENCE_README_ENVIRONMENT_GUIDANCE_TOKEN,
      CURRENT_OWNER_EVIDENCE_README_TEMPLATE_SCAFFOLDING_GUIDANCE_TOKEN,
      CURRENT_OWNER_EVIDENCE_README_SUBMISSION_BINDING_GUIDANCE_TOKEN,
      '7-row / 16-unique-filename / 42-rule / 10-review-checklist',
      'executionPackSafePreflightCommandsNoWindowOnly=true',
      'summary.executionPackRowsWithNoWindowSafePreflight=7',
      'summary.submissionPacketsWithNoWindowSafePreflight=7',
      'It deliberately selects current incoming owner evidence, not the template-pack scaffolding proof.',
      'This proof is scaffolding only'
    ],
    forbidStaleTemplatePack: true,
    forbidStaleCurrentTokens: true,
    forbidStaleDocPointerCountTokens: true,
    forbidStaleEvidenceChainCountTokens: true
  },
  {
    id: 'system-monitor-taskmgr',
    root: 'devhub',
    path: 'docs/r8/system-monitor-taskmgr.md',
    required: [
      ...CURRENT_DOC_POINTER_TEXT_TOKENS,
      CURRENT.currentIncomingOwnerEvidence,
      CURRENT.ownerEvidenceOperatorReadiness,
      CURRENT.noWindowSuite,
      CURRENT.noWindowCommandSafety,
      CURRENT.openGateContractSync,
      CURRENT.templatePackDir,
      CURRENT.templatePackProof,
      CURRENT_OWNER_EVIDENCE_README_CLOSURE_REVIEW_GUIDANCE_TOKEN,
      CURRENT_OWNER_EVIDENCE_README_CURRENT_REVISION_GUIDANCE_TOKEN,
      CURRENT_OWNER_EVIDENCE_README_REVIEW_STATUS_GUIDANCE_TOKEN,
      CURRENT_OWNER_EVIDENCE_README_ENVIRONMENT_GUIDANCE_TOKEN,
      CURRENT_OWNER_EVIDENCE_README_TEMPLATE_SCAFFOLDING_GUIDANCE_TOKEN,
      CURRENT_OWNER_EVIDENCE_README_SUBMISSION_BINDING_GUIDANCE_TOKEN,
      `operator-readiness proof \`${CURRENT.ownerEvidenceOperatorReadiness}\` with 7 execution-pack rows, a 10-item submission review checklist on every row, 8 template file bindings, action-dossier context bindings, 42 raw-evidence semantic review rules across all rows and packets, and a ${CURRENT_OPERATOR_READINESS_SELF_TEST_CASE_COUNT}-case self-test`,
      'executionPackSafePreflightCommandsNoWindowOnly=true',
      'summary.executionPackRowsWithNoWindowSafePreflight=7',
      'summary.submissionPacketsWithNoWindowSafePreflight=7',
      'That proof is not owner evidence and does not close the Task Manager gate'
    ],
    forbidStaleTemplatePack: true,
    forbidStaleCurrentTokens: true,
    forbidStaleDocPointerCountTokens: true,
    forbidStaleEvidenceChainCountTokens: true
  },
  {
    id: 'console-bridge',
    root: 'devhub',
    path: 'docs/r8/console-bridge.md',
    required: CURRENT_DOC_POINTER_EXPANDED_DOC_TOKENS,
    forbidStaleTemplatePack: true,
    forbidStaleCurrentTokens: true,
    forbidStaleDocPointerCountTokens: true,
    forbidStaleEvidenceChainCountTokens: true
  },
  {
    id: 'external-terminal-launcher',
    root: 'devhub',
    path: 'docs/r8/external-terminal-launcher.md',
    required: CURRENT_DOC_POINTER_EXPANDED_DOC_TOKENS,
    forbidStaleTemplatePack: true,
    forbidStaleCurrentTokens: true,
    forbidStaleDocPointerCountTokens: true,
    forbidStaleEvidenceChainCountTokens: true
  },
  {
    id: 'profile',
    root: 'devhub',
    path: 'docs/r8/profile.md',
    required: CURRENT_DOC_POINTER_EXPANDED_DOC_TOKENS,
    forbidStaleTemplatePack: true,
    forbidStaleCurrentTokens: true,
    forbidStaleDocPointerCountTokens: true,
    forbidStaleEvidenceChainCountTokens: true
  },
  {
    id: 'request-continue',
    root: 'devhub',
    path: 'docs/r8/request-continue.md',
    required: CURRENT_DOC_POINTER_EXPANDED_DOC_TOKENS,
    forbidStaleTemplatePack: true,
    forbidStaleCurrentTokens: true,
    forbidStaleDocPointerCountTokens: true,
    forbidStaleEvidenceChainCountTokens: true
  },
  {
    id: 'tab-persistence',
    root: 'devhub',
    path: 'docs/r8/tab-persistence.md',
    required: CURRENT_DOC_POINTER_EXPANDED_DOC_TOKENS,
    forbidStaleTemplatePack: true,
    forbidStaleCurrentTokens: true,
    forbidStaleDocPointerCountTokens: true,
    forbidStaleEvidenceChainCountTokens: true
  },
  {
    id: 'watchdog-supervisor',
    root: 'devhub',
    path: 'docs/r8/watchdog-supervisor.md',
    required: CURRENT_DOC_POINTER_EXPANDED_DOC_TOKENS,
    forbidStaleTemplatePack: true,
    forbidStaleCurrentTokens: true,
    forbidStaleDocPointerCountTokens: true,
    forbidStaleEvidenceChainCountTokens: true
  },
  {
    id: 'master-prd',
    root: 'outer',
    path: 'prompts/0602/00-master-prd.md',
    required: [
      ...CURRENT_DOC_POINTER_TEXT_TOKENS,
      CURRENT_MASTER_PRD_STATUS_TOKEN,
      CURRENT_SOURCE_MANIFEST_POINTER_TOKEN,
      CURRENT.currentIncomingOwnerEvidence,
      CURRENT.ownerEvidenceOperatorReadiness,
      CURRENT.noWindowSuite,
      CURRENT.noWindowCommandSafety,
      CURRENT.openGateContractSync,
      CURRENT.readinessRefresh,
      CURRENT.actionDossier,
      CURRENT.finalReadiness,
      CURRENT_COMPLETION_REPORT_POINTER_ZH,
      CURRENT.templatePackDir,
      CURRENT.templatePackProof,
      CURRENT_OWNER_EVIDENCE_README_CLOSURE_REVIEW_GUIDANCE_TOKEN,
      CURRENT_OWNER_EVIDENCE_README_CURRENT_REVISION_GUIDANCE_TOKEN,
      CURRENT_OWNER_EVIDENCE_README_REVIEW_STATUS_GUIDANCE_TOKEN,
      CURRENT_OWNER_EVIDENCE_README_ENVIRONMENT_GUIDANCE_TOKEN,
      CURRENT_OWNER_EVIDENCE_README_TEMPLATE_SCAFFOLDING_GUIDANCE_TOKEN,
      CURRENT_OWNER_EVIDENCE_README_SUBMISSION_BINDING_GUIDANCE_TOKEN,
      '而不是 template-pack scaffolding proof',
      'That proof only verifies template boundaries; it is not accepted owner evidence',
      `readiness ledger 当前为 ${CURRENT_READINESS_SELF_TEST_CASE_COUNT}-case self-test`,
      `operator readiness 当前为 ${CURRENT_OPERATOR_READINESS_SELF_TEST_CASE_COUNT}-case self-test`,
      `action dossier 当前为 ${CURRENT_ACTION_DOSSIER_SELF_TEST_CASE_COUNT}-case self-test`,
      `completion audit 当前为 ${CURRENT_COMPLETION_AUDIT_SELF_TEST_CASE_COUNT}-case self-test`,
      `doc-pointer sync 当前为 ${CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT}-case self-test`,
      `contract sync 当前为 ${CURRENT_OPEN_GATE_CONTRACT_SYNC_SELF_TEST_CASE_COUNT}-case self-test`
    ],
    forbidStaleTemplatePack: true,
    forbidStaleCurrentTokens: true,
    forbidStaleDocPointerCountTokens: true,
    forbidStaleEvidenceChainCountTokens: true
  },
  {
    id: 'overview',
    root: 'outer',
    path: 'prompts/0602/00-overview.md',
    required: [
      ...CURRENT_DOC_POINTER_TEXT_TOKENS,
      CURRENT_OVERVIEW_STATUS_TOKEN,
      CURRENT_SOURCE_MANIFEST_POINTER_TOKEN,
      CURRENT.currentIncomingOwnerEvidence,
      CURRENT.ownerEvidenceOperatorReadiness,
      CURRENT.noWindowSuite,
      CURRENT.noWindowCommandSafety,
      CURRENT.openGateContractSync,
      CURRENT.readinessRefresh,
      CURRENT.actionDossier,
      CURRENT.finalReadiness,
      CURRENT_COMPLETION_REPORT_POINTER_ZH,
      CURRENT.templatePackDir,
      CURRENT.templatePackProof,
      CURRENT_OWNER_EVIDENCE_README_CLOSURE_REVIEW_GUIDANCE_TOKEN,
      CURRENT_OWNER_EVIDENCE_README_CURRENT_REVISION_GUIDANCE_TOKEN,
      CURRENT_OWNER_EVIDENCE_README_REVIEW_STATUS_GUIDANCE_TOKEN,
      CURRENT_OWNER_EVIDENCE_README_ENVIRONMENT_GUIDANCE_TOKEN,
      CURRENT_OWNER_EVIDENCE_README_TEMPLATE_SCAFFOLDING_GUIDANCE_TOKEN,
      CURRENT_OWNER_EVIDENCE_README_SUBMISSION_BINDING_GUIDANCE_TOKEN,
      '而不是 template-pack scaffolding proof',
      'Templates keep `templateOnly=true` / `doNotSubmitAsEvidence=true`, are skipped by the verifier, and never count as evidence.',
      `覆盖 ${CURRENT_CHECKED_DOCUMENT_COUNT} 个文档、${CURRENT_CHECKED_ARTIFACT_COUNT} 个 artifact/directory 指针、${CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT} 个 self-test cases`,
      `action dossier 当前自测为 ${CURRENT_ACTION_DOSSIER_SELF_TEST_CASE_COUNT} cases`,
      `completion audit 当前自测为 ${CURRENT_COMPLETION_AUDIT_SELF_TEST_CASE_COUNT} cases`,
      `contract sync 当前自测为 ${CURRENT_OPEN_GATE_CONTRACT_SYNC_SELF_TEST_CASE_COUNT} cases`,
      `operator readiness 当前自测为 ${CURRENT_OPERATOR_READINESS_SELF_TEST_CASE_COUNT} cases`,
      `readiness ledger 当前自测为 ${CURRENT_READINESS_SELF_TEST_CASE_COUNT} cases`,
      `doc-pointer sync 当前自测为 ${CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT} cases`
    ],
    forbidStaleTemplatePack: true,
    forbidStaleCurrentTokens: true,
    forbidStaleDocPointerCountTokens: true,
    forbidStaleEvidenceChainCountTokens: true
  },
  {
    id: 'task-prd',
    root: 'outer',
    path: '.trellis/tasks/06-02-ai-detect-monitor-profile-tabs/prd.md',
    required: [
      ...CURRENT_DOC_POINTER_TEXT_TOKENS,
      CURRENT_SOURCE_MANIFEST_POINTER_TOKEN,
      CURRENT.currentIncomingOwnerEvidence,
      CURRENT.ownerEvidenceOperatorReadiness,
      CURRENT.noWindowSuite,
      CURRENT.noWindowCommandSafety,
      CURRENT.openGateContractSync,
      CURRENT.finalReadiness,
      CURRENT.templatePackDir,
      CURRENT.templatePackProof,
      CURRENT_OWNER_EVIDENCE_README_CLOSURE_REVIEW_GUIDANCE_TOKEN,
      CURRENT_OWNER_EVIDENCE_README_CURRENT_REVISION_GUIDANCE_TOKEN,
      CURRENT_OWNER_EVIDENCE_README_REVIEW_STATUS_GUIDANCE_TOKEN,
      CURRENT_OWNER_EVIDENCE_README_ENVIRONMENT_GUIDANCE_TOKEN,
      CURRENT_OWNER_EVIDENCE_README_TEMPLATE_SCAFFOLDING_GUIDANCE_TOKEN,
      CURRENT_OWNER_EVIDENCE_README_SUBMISSION_BINDING_GUIDANCE_TOKEN,
      `selfTest.caseCount=${CURRENT_OPERATOR_READINESS_SELF_TEST_CASE_COUNT}`,
      '7-row / 16-unique-filename / 42-semantic-rule / 10-review-checklist',
      'actionDossierRequiresActionForbiddenCommandIdentities=true',
      'operatorPlanDefaultForbiddenCommandIdentitiesCurrent=true',
      'operatorPlanRowsWithCurrentDefaultForbiddenCommandIdentities=7',
      'executionPackRowsWithCurrentDefaultForbiddenCommandIdentities=7',
      'submissionPacketsWithCurrentDefaultForbiddenCommandIdentities=7',
      'summary.executionPackRowsWithNoWindowSafePreflight=7',
      'summary.submissionPacketsWithNoWindowSafePreflight=7',
      'assertions.executionPackSafePreflightCommandsNoWindowOnly=true',
      'not the template-pack scaffolding proof',
      'never counts as gate closure'
    ],
    forbidStaleTemplatePack: true,
    forbidStaleCurrentTokens: true,
    forbidStaleDocPointerCountTokens: true,
    forbidStaleEvidenceChainCountTokens: true
  },
  {
    id: 'task-design',
    root: 'outer',
    path: '.trellis/tasks/06-02-ai-detect-monitor-profile-tabs/design.md',
    required: [
      CURRENT.currentIncomingOwnerEvidence,
      CURRENT.ownerEvidenceOperatorReadiness,
      CURRENT.noWindowSuite,
      CURRENT.noWindowCommandSafety,
      CURRENT.openGateContractSync,
      CURRENT.finalReadiness,
      `artifacts/r9-doc-pointer-sync/${CURRENT_DOC_POINTER_SYNC_FINAL_FILE_NAME}`,
      'readyToClaimR9Complete=false',
      `openGateCount=${CURRENT_DOC_OPEN_GATE_COUNT}`,
      `acceptedSubmissionCount=${CURRENT_DOC_ACCEPTED_SUBMISSION_COUNT}`,
      `schemaAcceptedSubmissionCount=${CURRENT_DOC_SCHEMA_ACCEPTED_SUBMISSION_COUNT}`,
      'Doc-pointer sync must hard-check final readiness',
      '42 semantic review rules',
      'the correct state is active/incomplete'
    ],
    forbidStaleTemplatePack: true,
    forbidStaleCurrentTokens: true,
    forbidStaleDocPointerCountTokens: true,
    forbidStaleEvidenceChainCountTokens: true
  },
  {
    id: 'task-implement',
    root: 'outer',
    path: '.trellis/tasks/06-02-ai-detect-monitor-profile-tabs/implement.md',
    required: [
      CURRENT.noWindowSuite,
      CURRENT.noWindowCommandSafety,
      CURRENT.openGateContractSync,
      CURRENT.finalReadiness,
      `artifacts/r9-doc-pointer-sync/${CURRENT_DOC_POINTER_SYNC_FINAL_FILE_NAME}`,
      'readyToClaimR9Complete=false',
      `openGateCount=${CURRENT_DOC_OPEN_GATE_COUNT}`,
      `acceptedSubmissionCount=${CURRENT_DOC_ACCEPTED_SUBMISSION_COUNT}`,
      `schemaAcceptedSubmissionCount=${CURRENT_DOC_SCHEMA_ACCEPTED_SUBMISSION_COUNT}`,
      'closedMachineGateCount=12',
      'Current no-window suite remains 14 proofs per round and 140 proof runs for the 10x run.',
      `Current doc-pointer checked document/artifact count is ${CURRENT_CHECKED_DOCUMENT_COUNT}/${CURRENT_CHECKED_ARTIFACT_COUNT}.`,
      `Current doc-pointer self-test count is ${CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT}.`,
      `Current open-gate contract-sync self-test count is ${CURRENT_OPEN_GATE_CONTRACT_SYNC_SELF_TEST_CASE_COUNT}.`,
      `Current no-window command-safety self-test count is ${CURRENT_COMMAND_SAFETY_SELF_TEST_CASE_COUNT}.`,
      `Current final readiness self-test count is ${CURRENT_READINESS_SELF_TEST_CASE_COUNT}.`,
      `Current owner-evidence self-test count is ${CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT}.`,
      `Current operator-readiness self-test count is ${CURRENT_OPERATOR_READINESS_SELF_TEST_CASE_COUNT}.`,
      `Current action-dossier self-test count is ${CURRENT_ACTION_DOSSIER_SELF_TEST_CASE_COUNT}.`,
      `Current completion-audit self-test count is ${CURRENT_COMPLETION_AUDIT_SELF_TEST_CASE_COUNT}.`,
      CURRENT_TASK_IMPLEMENT_ACTION_DOSSIER_DOC_POINTER_OPERATOR_MIRROR_REQUIRED,
      CURRENT_TASK_IMPLEMENT_COMPLETION_AUDIT_DOC_POINTER_OPERATOR_MIRROR_REQUIRED,
      CURRENT_TASK_IMPLEMENT_DOWNSTREAM_DOC_POINTER_OPERATOR_MIRROR_SELECTOR_REQUIRED,
      'If any box is unproven, the task remains active and incomplete.',
      'Run the 10x ralph-loop when proof contracts'
    ],
    forbidStaleTemplatePack: true,
    forbidStaleCurrentTokens: true,
    forbidStaleDocPointerCountTokens: true,
    forbidStaleEvidenceChainCountTokens: true
  },
  {
    id: 'completion-report',
    root: 'outer',
    path: '.trellis/tasks/06-02-ai-detect-monitor-profile-tabs/COMPLETION-REPORT.md',
    required: [
      '## 62. 2026-06-09 current timestamp-contract owner evidence template pack',
      '## 63. 2026-06-09 current authoritative evidence pointer after template-pack refresh',
      '## 64. 2026-06-09 template-pack documentation refresh verification',
      '## 66. 2026-06-09 doc pointer guard integrated into no-window suite',
      '## 100. 2026-06-18 zero-egress capture artifact binding contract',
      '## 101. 2026-06-18 all owner raw evidence artifact binding contract',
      '## 102. 2026-06-18 owner evidence unresolved template placeholder rejection',
      '## 103. 2026-06-18 owner evidence default-forbidden command quarantine contract',
      '## 104. 2026-06-18 owner evidence planned submission file identity contract',
      '## 105. 2026-06-19 owner evidence actual submission planned filename contract',
      '## 106. 2026-06-19 owner evidence bound artifact symlink rejection',
      '## 107. 2026-06-19 owner evidence raw JSON symlink rejection',
      '## 108. 2026-06-19 owner evidence submission wrapper symlink rejection',
      '## 109. 2026-06-19 doc pointer durable checked-count contract',
      '## 110. 2026-06-19 owner evidence schema-accepted review-input count split',
      '## 111. 2026-06-19 readiness completionGuard review-input count mirror',
      '## 112. 2026-06-19 schema-accepted review-input planned file identity mirror',
      '## 113. 2026-06-19 doc-pointer current self-test count text guard',
      '## 114. 2026-06-19 readiness embedded doc-pointer contract count guard',
      '## 115. 2026-06-19 doc-pointer stale self-test prose guard',
      '## 116. 2026-06-19 current evidence-chain stale count guard',
      '## 117. 2026-06-19 doc-pointer stale evidence-chain row-count artifact field',
      '## 118. 2026-06-19 doc-pointer stale evidence-chain field downstream contract',
      '## 119. 2026-06-19 current evidence-chain English stale count guard',
      '## 120. 2026-06-19 doc-pointer stale reference-count downstream contract',
      '## 121. 2026-06-19 no-window suite doc-pointer stale reference-count summary',
      '## 122. 2026-06-19 doc-pointer downstream suite stale reference-count summary contract',
      '## 123. 2026-06-19 doc-pointer durable suite child stale-count assertion',
      '## 124. 2026-06-19 doc-pointer downstream suite checked-row binding contract',
      '## 125. 2026-06-19 contract-sync doc-pointer suite row canonical path binding',
      '## 126. 2026-06-19 contract-sync doc-pointer final-readiness canonical path binding',
      '## 127. 2026-06-19 contract-sync doc-pointer full artifact-row canonical path binding',
      '## 128. 2026-06-19 readiness contract-sync current self-test selector binding',
      '## 129. 2026-06-19 doc-pointer docs and task PRD stale readiness count guard',
      '## 130. 2026-06-19 doc-pointer docs and prompts completion-report pointer guard',
      '## 131. 2026-06-19 doc-pointer generic completion-report pointer guard',
      '## 134. 2026-06-20 canonical artifact failed-run sidecar expansion',
      '## 135. 2026-06-20 completion-audit input selector strategy guard',
      CURRENT_COMPLETION_REPORT_HEADER,
      CURRENT_COMPLETION_REPORT_WHAT_CHANGED_HEADER,
      CURRENT_COMPLETION_REPORT_VALIDATION_HEADER,
      CURRENT_COMPLETION_REPORT_DOC_POINTER_SELF_TEST_RESULT,
      CURRENT_COMPLETION_REPORT_TASK_IMPLEMENT_STALE_GUARD_HEADER,
      CURRENT_COMPLETION_REPORT_TASK_IMPLEMENT_STALE_GUARD_RESULT,
      CURRENT_COMPLETION_REPORT_CONTRACT_SYNC_STALE_PROSE_HEADER,
      CURRENT_COMPLETION_REPORT_CONTRACT_SYNC_STALE_PROSE_RESULT,
      CURRENT_COMPLETION_REPORT_EXPANDED_DOCS_HEADER,
      CURRENT_COMPLETION_REPORT_EXPANDED_DOCS_RESULT,
      CURRENT_COMPLETION_REPORT_DOC_ID_MIRROR_HEADER,
      CURRENT_COMPLETION_REPORT_DOC_ID_MIRROR_RESULT,
      CURRENT_COMPLETION_REPORT_SUITE_DOC_ID_CHILD_SUMMARY_HEADER,
      CURRENT_COMPLETION_REPORT_SUITE_DOC_ID_CHILD_SUMMARY_RESULT,
      CURRENT_COMPLETION_REPORT_OPERATOR_FORBIDDEN_COMMAND_MIRROR_HEADER,
      CURRENT_COMPLETION_REPORT_OPERATOR_FORBIDDEN_COMMAND_MIRROR_RESULT,
      CURRENT_COMPLETION_REPORT_ACTION_DOSSIER_FORBIDDEN_COMMAND_IDENTITY_HEADER,
      CURRENT_COMPLETION_REPORT_ACTION_DOSSIER_FORBIDDEN_COMMAND_IDENTITY_RESULT,
      CURRENT_COMPLETION_REPORT_OPERATOR_READINESS_FORBIDDEN_COMMAND_IDENTITY_HEADER,
      CURRENT_COMPLETION_REPORT_OPERATOR_READINESS_FORBIDDEN_COMMAND_IDENTITY_RESULT,
      CURRENT_COMPLETION_REPORT_OPERATOR_READINESS_STALE_COUNT_GUARD_HEADER,
      CURRENT_COMPLETION_REPORT_OPERATOR_READINESS_STALE_COUNT_GUARD_RESULT,
      CURRENT_COMPLETION_REPORT_ACTIVE_SUBSECTION_STALE_COUNT_GUARD_HEADER,
      CURRENT_COMPLETION_REPORT_ACTIVE_SUBSECTION_STALE_COUNT_GUARD_RESULT,
      CURRENT_COMPLETION_REPORT_CURRENT_DOC_COUNT_SHAPE_GUARD_HEADER,
      CURRENT_COMPLETION_REPORT_CURRENT_DOC_COUNT_SHAPE_GUARD_RESULT,
      CURRENT_COMPLETION_REPORT_CONTRACT_SYNC_BOOTSTRAP_PATH_GUARD_HEADER,
      CURRENT_COMPLETION_REPORT_CONTRACT_SYNC_BOOTSTRAP_PATH_GUARD_RESULT,
      CURRENT_COMPLETION_REPORT_READINESS_BOOTSTRAP_PATH_GUARD_HEADER,
      CURRENT_COMPLETION_REPORT_READINESS_BOOTSTRAP_PATH_GUARD_RESULT,
      CURRENT_COMPLETION_REPORT_ARTIFACT_PATH_TYPO_GUARD_HEADER,
      CURRENT_COMPLETION_REPORT_ARTIFACT_PATH_TYPO_GUARD_RESULT,
      CURRENT_COMPLETION_REPORT_OPERATOR_READINESS_ROW_SUMMARY_HEADER,
      CURRENT_COMPLETION_REPORT_OPERATOR_READINESS_ROW_SUMMARY_RESULT,
      CURRENT_COMPLETION_REPORT_CONTRACT_SYNC_OWNER_READINESS_ROW_DOWNSTREAM_HEADER,
      CURRENT_COMPLETION_REPORT_CONTRACT_SYNC_OWNER_READINESS_ROW_DOWNSTREAM_RESULT,
      CURRENT_COMPLETION_REPORT_READINESS_CONTRACT_SYNC_OWNER_READINESS_ROW_HEADER,
      CURRENT_COMPLETION_REPORT_READINESS_CONTRACT_SYNC_OWNER_READINESS_ROW_RESULT,
      CURRENT_COMPLETION_REPORT_DOC_POINTER_FINAL_READINESS_CONTRACT_SYNC_OWNER_READINESS_ROW_HEADER,
      CURRENT_COMPLETION_REPORT_DOC_POINTER_FINAL_READINESS_CONTRACT_SYNC_OWNER_READINESS_ROW_RESULT,
      CURRENT_COMPLETION_REPORT_READINESS_ACTION_COMPLETION_SELECTOR_GUARD_HEADER,
      CURRENT_COMPLETION_REPORT_READINESS_ACTION_COMPLETION_SELECTOR_GUARD_RESULT,
      CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_CURRENT_INCOMING_SELECTOR_GUARD_HEADER,
      CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_CURRENT_INCOMING_SELECTOR_GUARD_RESULT,
      CURRENT_COMPLETION_REPORT_CLOSURE_REVIEW_DECISION_FILE_IDENTITY_HEADER,
      CURRENT_COMPLETION_REPORT_CLOSURE_REVIEW_DECISION_FILE_IDENTITY_RESULT,
      CURRENT_COMPLETION_REPORT_OPERATOR_PORTABLE_BOUND_ARTIFACT_GUIDANCE_HEADER,
      CURRENT_COMPLETION_REPORT_OPERATOR_PORTABLE_BOUND_ARTIFACT_GUIDANCE_RESULT,
      CURRENT_COMPLETION_REPORT_INCOMING_CLOSURE_REVIEW_FILENAME_GUIDANCE_HEADER,
      CURRENT_COMPLETION_REPORT_INCOMING_CLOSURE_REVIEW_FILENAME_GUIDANCE_RESULT,
      CURRENT_COMPLETION_REPORT_CLOSURE_REVIEW_DECISION_INTAKE_ISOLATION_HEADER,
      CURRENT_COMPLETION_REPORT_CLOSURE_REVIEW_DECISION_INTAKE_ISOLATION_RESULT,
      CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_SUITE_CHILD_COUNT_HEADER,
      CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_SUITE_CHILD_COUNT_RESULT,
      CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_RAW_SUBMISSION_MIRROR_HEADER,
      CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_RAW_SUBMISSION_MIRROR_RESULT,
      CURRENT_COMPLETION_REPORT_DOC_POINTER_REFRESH_CONTRACT_SYNC_ROW_HEADER,
      CURRENT_COMPLETION_REPORT_DOC_POINTER_REFRESH_CONTRACT_SYNC_ROW_RESULT,
      CURRENT_COMPLETION_REPORT_HISTORICAL_CURRENT_WORDING_GUARD_HEADER,
      CURRENT_COMPLETION_REPORT_HISTORICAL_CURRENT_WORDING_GUARD_RESULT,
      CURRENT_COMPLETION_REPORT_NO_WINDOW_SUITE_PROOF_ID_CONTRACT_HEADER,
      CURRENT_COMPLETION_REPORT_NO_WINDOW_SUITE_PROOF_ID_CONTRACT_RESULT,
      CURRENT_COMPLETION_REPORT_DOC_POINTER_61_STALE_PROSE_GUARD_HEADER,
      CURRENT_COMPLETION_REPORT_DOC_POINTER_61_STALE_PROSE_GUARD_RESULT,
      CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_README_CLOSURE_REVIEW_GUIDANCE_HEADER,
      CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_README_CLOSURE_REVIEW_GUIDANCE_RESULT,
      CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_README_CURRENT_REVISION_GUIDANCE_HEADER,
      CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_README_CURRENT_REVISION_GUIDANCE_RESULT,
      CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_README_REVIEW_STATUS_GUIDANCE_HEADER,
      CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_README_REVIEW_STATUS_GUIDANCE_RESULT,
      CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_README_ENVIRONMENT_GUIDANCE_HEADER,
      CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_README_ENVIRONMENT_GUIDANCE_RESULT,
      CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_README_TEMPLATE_SCAFFOLDING_GUIDANCE_HEADER,
      CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_README_TEMPLATE_SCAFFOLDING_GUIDANCE_RESULT,
      CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_README_SUBMISSION_BINDING_GUIDANCE_HEADER,
      CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_README_SUBMISSION_BINDING_GUIDANCE_RESULT,
      CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_110_STALE_PROSE_GUARD_HEADER,
      CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_110_STALE_PROSE_GUARD_RESULT,
      CURRENT_COMPLETION_REPORT_OPERATOR_SAFE_PREFLIGHT_COMMAND_IDENTITY_HEADER,
      CURRENT_COMPLETION_REPORT_OPERATOR_SAFE_PREFLIGHT_COMMAND_IDENTITY_RESULT,
      CURRENT_COMPLETION_REPORT_OPERATOR_SAFE_PREFLIGHT_COMMAND_IDENTITY_FIELDS_RESULT,
      CURRENT_COMPLETION_REPORT_NO_WINDOW_SUITE_SAFE_PREFLIGHT_SUMMARY_HEADER,
      CURRENT_COMPLETION_REPORT_NO_WINDOW_SUITE_SAFE_PREFLIGHT_SUMMARY_RESULT,
      CURRENT_COMPLETION_REPORT_NO_WINDOW_SUITE_SAFE_PREFLIGHT_COUNT_MIRROR_HEADER,
      CURRENT_COMPLETION_REPORT_NO_WINDOW_SUITE_SAFE_PREFLIGHT_COUNT_MIRROR_RESULT,
      CURRENT_COMPLETION_REPORT_CONTRACT_SYNC_DOC_POINTER_NO_WINDOW_ROW_HEADER,
      CURRENT_COMPLETION_REPORT_CONTRACT_SYNC_DOC_POINTER_NO_WINDOW_ROW_RESULT,
      CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_TEMPLATE_RAW_PATH_IDENTITY_HEADER,
      CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_TEMPLATE_RAW_PATH_IDENTITY_RESULT,
      CURRENT_COMPLETION_REPORT_TASK_IMPLEMENT_CURRENT_COUNT_STALE_GUARD_HEADER,
      CURRENT_COMPLETION_REPORT_TASK_IMPLEMENT_CURRENT_COUNT_STALE_GUARD_RESULT,
      CURRENT_COMPLETION_REPORT_PROMPT_STATUS_POINTER_HEADER,
      CURRENT_COMPLETION_REPORT_PROMPT_STATUS_POINTER_RESULT,
      CURRENT_COMPLETION_REPORT_PROMPT_STATUS_ASSERTION_HEADER,
      CURRENT_COMPLETION_REPORT_PROMPT_STATUS_ASSERTION_RESULT,
      CURRENT_COMPLETION_REPORT_PROMPT_STATUS_EXACT_MIRROR_HEADER,
      CURRENT_COMPLETION_REPORT_PROMPT_STATUS_EXACT_MIRROR_RESULT,
      CURRENT_COMPLETION_REPORT_ARTIFACT_ID_EXACT_MIRROR_HEADER,
      CURRENT_COMPLETION_REPORT_ARTIFACT_ID_EXACT_MIRROR_RESULT,
      CURRENT_COMPLETION_REPORT_NO_WINDOW_SUITE_ARTIFACT_ID_ROW_HEADER,
      CURRENT_COMPLETION_REPORT_NO_WINDOW_SUITE_ARTIFACT_ID_ROW_RESULT,
      CURRENT_COMPLETION_REPORT_TERMINAL_ORDERING_TEXT_CONTRACT_HEADER,
      CURRENT_COMPLETION_REPORT_TERMINAL_ORDERING_TEXT_CONTRACT_RESULT,
      CURRENT_COMPLETION_REPORT_DOC_POINTER_64_SEMANTIC_RULE_WORDING_HEADER,
      CURRENT_COMPLETION_REPORT_DOC_POINTER_64_SEMANTIC_RULE_WORDING_RESULT,
      CURRENT_COMPLETION_REPORT_DOC_POINTER_64_SEMANTIC_RULE_WORDING_BINDING_HEADER,
      CURRENT_COMPLETION_REPORT_DOC_POINTER_64_SEMANTIC_RULE_WORDING_BINDING_RESULT,
      CURRENT_COMPLETION_REPORT_DOC_POINTER_64_SELF_TEST_SUMMARY_HEADER,
      CURRENT_COMPLETION_REPORT_DOC_POINTER_64_SELF_TEST_SUMMARY_RESULT,
      CURRENT_COMPLETION_REPORT_VALIDATION_ROW_HISTORICAL_COUNT_GUARD_HEADER,
      CURRENT_COMPLETION_REPORT_VALIDATION_ROW_HISTORICAL_COUNT_GUARD_RESULT,
      CURRENT_COMPLETION_REPORT_WHAT_CHANGED_HISTORICAL_COUNT_GUARD_HEADER,
      CURRENT_COMPLETION_REPORT_WHAT_CHANGED_HISTORICAL_COUNT_GUARD_RESULT,
      CURRENT_COMPLETION_REPORT_MARKDOWN_HEADER_BINDING_GUARD_HEADER,
      CURRENT_COMPLETION_REPORT_MARKDOWN_HEADER_BINDING_GUARD_RESULT,
      CURRENT_COMPLETION_REPORT_DOC_POINTER_DEDICATED_COUNT_TOKEN_GUARD_HEADER,
      CURRENT_COMPLETION_REPORT_DOC_POINTER_DEDICATED_COUNT_TOKEN_GUARD_RESULT,
      CURRENT_COMPLETION_REPORT_NO_WINDOW_SUITE_SUCCESS_WORKSPACE_CLEANUP_HEADER,
      CURRENT_COMPLETION_REPORT_NO_WINDOW_SUITE_SUCCESS_WORKSPACE_CLEANUP_RESULT,
      CURRENT_COMPLETION_REPORT_OPERATOR_SAFE_PREFLIGHT_NO_WINDOW_HEADER,
      CURRENT_COMPLETION_REPORT_OPERATOR_SAFE_PREFLIGHT_NO_WINDOW_RESULT,
      CURRENT_COMPLETION_REPORT_DOWNSTREAM_OPERATOR_MIRROR_SELECTOR_HEADER,
      CURRENT_COMPLETION_REPORT_DOWNSTREAM_OPERATOR_MIRROR_SELECTOR_RESULT,
      ...CURRENT_DOC_POINTER_TEXT_TOKENS,
      CURRENT.currentIncomingOwnerEvidence,
      CURRENT.ownerEvidenceOperatorReadiness,
      CURRENT.noWindowSuite,
      CURRENT.noWindowCommandSafety,
      CURRENT.openGateContractSync,
      CURRENT.readinessRefresh,
      CURRENT.actionDossier,
      CURRENT.completionAudit,
      CURRENT.finalReadiness,
      CURRENT.templatePackDir,
      CURRENT.templatePackProof,
      'This pointer supersedes §61',
      'This pointer supersedes §102',
      'This pointer supersedes §103',
      'This pointer supersedes §104',
      'This pointer supersedes §105',
      'This pointer supersedes §106',
      'This pointer supersedes §107',
      'This pointer supersedes §108',
      'This pointer supersedes §111',
      'This pointer supersedes §112',
      'This pointer supersedes §113',
      'This pointer supersedes §114',
      'This pointer supersedes §115',
      'This pointer supersedes §116',
      'This pointer supersedes §117',
      'This pointer supersedes §118',
      'This pointer supersedes §119',
      'This pointer supersedes §120',
      'This pointer supersedes §121',
      'This pointer supersedes §122',
      'This pointer supersedes §123',
      'This pointer supersedes §124',
      'This pointer supersedes §125',
      'This pointer supersedes §126',
      'This pointer supersedes §127',
      'This pointer supersedes §128',
      'This pointer supersedes §129',
      'This pointer supersedes §130',
      'This pointer supersedes §133',
      'This pointer supersedes §136',
      'This pointer supersedes §137',
      'This pointer supersedes §138',
      'This pointer supersedes §139',
      'This pointer supersedes §144',
      'This pointer supersedes §145',
      'AI CLI live matrix raw evidence now requires observations.matrixRows with claude, gemini, codex, and antigravity rows, each independently durationSeconds >= 120 and falseCompleteObserved=false',
      'Older owner-evidence, operator-readiness, action-dossier, completion-audit, doc-pointer, contract-sync, and readiness case-count contracts remain stale relative to the current no-window evidence chain.',
      `${CURRENT_OPERATOR_READINESS_SELF_TEST_CASE_COUNT}-case operator readiness`,
      'superseded by the current final artifact chain in §146'
    ],
    allowHistoricalTemplatePack: true,
    allowHistoricalCurrentTokens: true,
    allowHistoricalDocPointerCountTokens: true,
    allowHistoricalEvidenceChainCountTokens: true,
    currentCompletionReportSummaryOnly: true,
    currentCompletionReportActiveSubsectionHeaders: [
      CURRENT_COMPLETION_REPORT_WHAT_CHANGED_HEADER,
      CURRENT_COMPLETION_REPORT_VALIDATION_HEADER,
      CURRENT_COMPLETION_REPORT_ACTIVE_SUBSECTION_STALE_COUNT_GUARD_HEADER,
      CURRENT_COMPLETION_REPORT_CURRENT_DOC_COUNT_SHAPE_GUARD_HEADER,
      CURRENT_COMPLETION_REPORT_CONTRACT_SYNC_BOOTSTRAP_PATH_GUARD_HEADER,
      CURRENT_COMPLETION_REPORT_READINESS_BOOTSTRAP_PATH_GUARD_HEADER,
      CURRENT_COMPLETION_REPORT_ARTIFACT_PATH_TYPO_GUARD_HEADER,
      CURRENT_COMPLETION_REPORT_OPERATOR_READINESS_ROW_SUMMARY_HEADER,
      CURRENT_COMPLETION_REPORT_CONTRACT_SYNC_OWNER_READINESS_ROW_DOWNSTREAM_HEADER,
      CURRENT_COMPLETION_REPORT_DOC_POINTER_FINAL_READINESS_CONTRACT_SYNC_OWNER_READINESS_ROW_HEADER,
      CURRENT_COMPLETION_REPORT_READINESS_ACTION_COMPLETION_SELECTOR_GUARD_HEADER,
      CURRENT_COMPLETION_REPORT_CLOSURE_REVIEW_DECISION_FILE_IDENTITY_HEADER,
      CURRENT_COMPLETION_REPORT_OPERATOR_SAFE_PREFLIGHT_COMMAND_IDENTITY_HEADER,
      CURRENT_COMPLETION_REPORT_NO_WINDOW_SUITE_SAFE_PREFLIGHT_SUMMARY_HEADER,
      CURRENT_COMPLETION_REPORT_NO_WINDOW_SUITE_SAFE_PREFLIGHT_COUNT_MIRROR_HEADER,
      CURRENT_COMPLETION_REPORT_CONTRACT_SYNC_DOC_POINTER_NO_WINDOW_ROW_HEADER,
      CURRENT_COMPLETION_REPORT_TASK_IMPLEMENT_CURRENT_COUNT_STALE_GUARD_HEADER,
      CURRENT_COMPLETION_REPORT_PROMPT_STATUS_POINTER_HEADER,
      CURRENT_COMPLETION_REPORT_PROMPT_STATUS_ASSERTION_HEADER,
      CURRENT_COMPLETION_REPORT_PROMPT_STATUS_EXACT_MIRROR_HEADER,
      CURRENT_COMPLETION_REPORT_ARTIFACT_ID_EXACT_MIRROR_HEADER,
      CURRENT_COMPLETION_REPORT_NO_WINDOW_SUITE_ARTIFACT_ID_ROW_HEADER,
      CURRENT_COMPLETION_REPORT_DOC_POINTER_64_SEMANTIC_RULE_WORDING_HEADER,
      CURRENT_COMPLETION_REPORT_DOC_POINTER_64_SEMANTIC_RULE_WORDING_BINDING_HEADER,
      CURRENT_COMPLETION_REPORT_DOC_POINTER_64_SELF_TEST_SUMMARY_HEADER,
      CURRENT_COMPLETION_REPORT_VALIDATION_ROW_HISTORICAL_COUNT_GUARD_HEADER,
      CURRENT_COMPLETION_REPORT_WHAT_CHANGED_HISTORICAL_COUNT_GUARD_HEADER,
      CURRENT_COMPLETION_REPORT_MARKDOWN_HEADER_BINDING_GUARD_HEADER,
      CURRENT_COMPLETION_REPORT_DOC_POINTER_DEDICATED_COUNT_TOKEN_GUARD_HEADER,
      CURRENT_COMPLETION_REPORT_NO_WINDOW_SUITE_SUCCESS_WORKSPACE_CLEANUP_HEADER,
      CURRENT_COMPLETION_REPORT_OPERATOR_SAFE_PREFLIGHT_NO_WINDOW_HEADER,
      CURRENT_COMPLETION_REPORT_DOWNSTREAM_OPERATOR_MIRROR_SELECTOR_HEADER,
      CURRENT_COMPLETION_REPORT_INCOMING_CLOSURE_REVIEW_FILENAME_GUIDANCE_HEADER,
      CURRENT_COMPLETION_REPORT_CLOSURE_REVIEW_DECISION_INTAKE_ISOLATION_HEADER,
      CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_SUITE_CHILD_COUNT_HEADER,
      CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_RAW_SUBMISSION_MIRROR_HEADER,
      CURRENT_COMPLETION_REPORT_DOC_POINTER_REFRESH_CONTRACT_SYNC_ROW_HEADER,
      CURRENT_COMPLETION_REPORT_HISTORICAL_CURRENT_WORDING_GUARD_HEADER,
      CURRENT_COMPLETION_REPORT_NO_WINDOW_SUITE_PROOF_ID_CONTRACT_HEADER,
      CURRENT_COMPLETION_REPORT_DOC_POINTER_61_STALE_PROSE_GUARD_HEADER,
      CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_README_CLOSURE_REVIEW_GUIDANCE_HEADER,
      CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_README_CURRENT_REVISION_GUIDANCE_HEADER,
      CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_README_REVIEW_STATUS_GUIDANCE_HEADER,
      CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_README_ENVIRONMENT_GUIDANCE_HEADER,
      CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_README_TEMPLATE_SCAFFOLDING_GUIDANCE_HEADER,
      CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_README_SUBMISSION_BINDING_GUIDANCE_HEADER,
      CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_110_STALE_PROSE_GUARD_HEADER
    ],
    requiredCurrentCompletionReportSectionTokens: [
      CURRENT_COMPLETION_REPORT_HEADER,
      CURRENT_COMPLETION_REPORT_WHAT_CHANGED_HEADER,
      CURRENT_COMPLETION_REPORT_VALIDATION_HEADER,
      CURRENT_COMPLETION_REPORT_DOC_POINTER_SELF_TEST_RESULT,
      CURRENT_COMPLETION_REPORT_TASK_IMPLEMENT_STALE_GUARD_HEADER,
      CURRENT_COMPLETION_REPORT_TASK_IMPLEMENT_STALE_GUARD_RESULT,
      CURRENT_COMPLETION_REPORT_CONTRACT_SYNC_STALE_PROSE_HEADER,
      CURRENT_COMPLETION_REPORT_CONTRACT_SYNC_STALE_PROSE_RESULT,
      CURRENT_COMPLETION_REPORT_EXPANDED_DOCS_HEADER,
      CURRENT_COMPLETION_REPORT_EXPANDED_DOCS_RESULT,
      CURRENT_COMPLETION_REPORT_DOC_ID_MIRROR_HEADER,
      CURRENT_COMPLETION_REPORT_DOC_ID_MIRROR_RESULT,
      CURRENT_COMPLETION_REPORT_SUITE_DOC_ID_CHILD_SUMMARY_HEADER,
      CURRENT_COMPLETION_REPORT_SUITE_DOC_ID_CHILD_SUMMARY_RESULT,
      CURRENT_COMPLETION_REPORT_OPERATOR_FORBIDDEN_COMMAND_MIRROR_HEADER,
      CURRENT_COMPLETION_REPORT_OPERATOR_FORBIDDEN_COMMAND_MIRROR_RESULT,
      CURRENT_COMPLETION_REPORT_ACTION_DOSSIER_FORBIDDEN_COMMAND_IDENTITY_HEADER,
      CURRENT_COMPLETION_REPORT_ACTION_DOSSIER_FORBIDDEN_COMMAND_IDENTITY_RESULT,
      CURRENT_COMPLETION_REPORT_OPERATOR_READINESS_FORBIDDEN_COMMAND_IDENTITY_HEADER,
      CURRENT_COMPLETION_REPORT_OPERATOR_READINESS_FORBIDDEN_COMMAND_IDENTITY_RESULT,
      CURRENT_COMPLETION_REPORT_OPERATOR_READINESS_STALE_COUNT_GUARD_HEADER,
      CURRENT_COMPLETION_REPORT_OPERATOR_READINESS_STALE_COUNT_GUARD_RESULT,
      CURRENT_COMPLETION_REPORT_ACTIVE_SUBSECTION_STALE_COUNT_GUARD_HEADER,
      CURRENT_COMPLETION_REPORT_ACTIVE_SUBSECTION_STALE_COUNT_GUARD_RESULT,
      CURRENT_COMPLETION_REPORT_CURRENT_DOC_COUNT_SHAPE_GUARD_HEADER,
      CURRENT_COMPLETION_REPORT_CURRENT_DOC_COUNT_SHAPE_GUARD_RESULT,
      CURRENT_COMPLETION_REPORT_CONTRACT_SYNC_BOOTSTRAP_PATH_GUARD_HEADER,
      CURRENT_COMPLETION_REPORT_CONTRACT_SYNC_BOOTSTRAP_PATH_GUARD_RESULT,
      CURRENT_COMPLETION_REPORT_READINESS_BOOTSTRAP_PATH_GUARD_HEADER,
      CURRENT_COMPLETION_REPORT_READINESS_BOOTSTRAP_PATH_GUARD_RESULT,
      CURRENT_COMPLETION_REPORT_ARTIFACT_PATH_TYPO_GUARD_HEADER,
      CURRENT_COMPLETION_REPORT_ARTIFACT_PATH_TYPO_GUARD_RESULT,
      CURRENT_COMPLETION_REPORT_OPERATOR_READINESS_ROW_SUMMARY_HEADER,
      CURRENT_COMPLETION_REPORT_OPERATOR_READINESS_ROW_SUMMARY_RESULT,
      CURRENT_COMPLETION_REPORT_CONTRACT_SYNC_OWNER_READINESS_ROW_DOWNSTREAM_HEADER,
      CURRENT_COMPLETION_REPORT_CONTRACT_SYNC_OWNER_READINESS_ROW_DOWNSTREAM_RESULT,
      CURRENT_COMPLETION_REPORT_READINESS_CONTRACT_SYNC_OWNER_READINESS_ROW_HEADER,
      CURRENT_COMPLETION_REPORT_READINESS_CONTRACT_SYNC_OWNER_READINESS_ROW_RESULT,
      CURRENT_COMPLETION_REPORT_DOC_POINTER_FINAL_READINESS_CONTRACT_SYNC_OWNER_READINESS_ROW_HEADER,
      CURRENT_COMPLETION_REPORT_DOC_POINTER_FINAL_READINESS_CONTRACT_SYNC_OWNER_READINESS_ROW_RESULT,
      CURRENT_COMPLETION_REPORT_READINESS_ACTION_COMPLETION_SELECTOR_GUARD_HEADER,
      CURRENT_COMPLETION_REPORT_READINESS_ACTION_COMPLETION_SELECTOR_GUARD_RESULT,
      CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_CURRENT_INCOMING_SELECTOR_GUARD_HEADER,
      CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_CURRENT_INCOMING_SELECTOR_GUARD_RESULT,
      CURRENT_COMPLETION_REPORT_CLOSURE_REVIEW_DECISION_FILE_IDENTITY_HEADER,
      CURRENT_COMPLETION_REPORT_CLOSURE_REVIEW_DECISION_FILE_IDENTITY_RESULT,
      CURRENT_COMPLETION_REPORT_OPERATOR_PORTABLE_BOUND_ARTIFACT_GUIDANCE_HEADER,
      CURRENT_COMPLETION_REPORT_OPERATOR_PORTABLE_BOUND_ARTIFACT_GUIDANCE_RESULT,
      CURRENT_COMPLETION_REPORT_INCOMING_CLOSURE_REVIEW_FILENAME_GUIDANCE_HEADER,
      CURRENT_COMPLETION_REPORT_INCOMING_CLOSURE_REVIEW_FILENAME_GUIDANCE_RESULT,
      CURRENT_COMPLETION_REPORT_CLOSURE_REVIEW_DECISION_INTAKE_ISOLATION_HEADER,
      CURRENT_COMPLETION_REPORT_CLOSURE_REVIEW_DECISION_INTAKE_ISOLATION_RESULT,
      CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_SUITE_CHILD_COUNT_HEADER,
      CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_SUITE_CHILD_COUNT_RESULT,
      CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_RAW_SUBMISSION_MIRROR_HEADER,
      CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_RAW_SUBMISSION_MIRROR_RESULT,
      CURRENT_COMPLETION_REPORT_DOC_POINTER_REFRESH_CONTRACT_SYNC_ROW_HEADER,
      CURRENT_COMPLETION_REPORT_DOC_POINTER_REFRESH_CONTRACT_SYNC_ROW_RESULT,
      CURRENT_COMPLETION_REPORT_HISTORICAL_CURRENT_WORDING_GUARD_HEADER,
      CURRENT_COMPLETION_REPORT_HISTORICAL_CURRENT_WORDING_GUARD_RESULT,
      CURRENT_COMPLETION_REPORT_NO_WINDOW_SUITE_PROOF_ID_CONTRACT_HEADER,
      CURRENT_COMPLETION_REPORT_NO_WINDOW_SUITE_PROOF_ID_CONTRACT_RESULT,
      CURRENT_COMPLETION_REPORT_DOC_POINTER_61_STALE_PROSE_GUARD_HEADER,
      CURRENT_COMPLETION_REPORT_DOC_POINTER_61_STALE_PROSE_GUARD_RESULT,
      CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_README_CLOSURE_REVIEW_GUIDANCE_HEADER,
      CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_README_CLOSURE_REVIEW_GUIDANCE_RESULT,
      CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_README_CURRENT_REVISION_GUIDANCE_HEADER,
      CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_README_CURRENT_REVISION_GUIDANCE_RESULT,
      CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_README_REVIEW_STATUS_GUIDANCE_HEADER,
      CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_README_REVIEW_STATUS_GUIDANCE_RESULT,
      CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_README_ENVIRONMENT_GUIDANCE_HEADER,
      CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_README_ENVIRONMENT_GUIDANCE_RESULT,
      CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_README_TEMPLATE_SCAFFOLDING_GUIDANCE_HEADER,
      CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_README_TEMPLATE_SCAFFOLDING_GUIDANCE_RESULT,
      CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_README_SUBMISSION_BINDING_GUIDANCE_HEADER,
      CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_README_SUBMISSION_BINDING_GUIDANCE_RESULT,
      CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_110_STALE_PROSE_GUARD_HEADER,
      CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_110_STALE_PROSE_GUARD_RESULT,
      CURRENT_COMPLETION_REPORT_OPERATOR_SAFE_PREFLIGHT_COMMAND_IDENTITY_HEADER,
      CURRENT_COMPLETION_REPORT_ACTION_DOSSIER_FORBIDDEN_COMMAND_IDENTITY_RESULT,
      CURRENT_COMPLETION_REPORT_OPERATOR_SAFE_PREFLIGHT_COMMAND_IDENTITY_RESULT,
      CURRENT_COMPLETION_REPORT_OPERATOR_SAFE_PREFLIGHT_COMMAND_IDENTITY_FIELDS_RESULT,
      CURRENT_COMPLETION_REPORT_NO_WINDOW_SUITE_SAFE_PREFLIGHT_SUMMARY_HEADER,
      CURRENT_COMPLETION_REPORT_NO_WINDOW_SUITE_SAFE_PREFLIGHT_SUMMARY_RESULT,
      CURRENT_COMPLETION_REPORT_NO_WINDOW_SUITE_SAFE_PREFLIGHT_COUNT_MIRROR_HEADER,
      CURRENT_COMPLETION_REPORT_NO_WINDOW_SUITE_SAFE_PREFLIGHT_COUNT_MIRROR_RESULT,
      CURRENT_COMPLETION_REPORT_CONTRACT_SYNC_DOC_POINTER_NO_WINDOW_ROW_HEADER,
      CURRENT_COMPLETION_REPORT_CONTRACT_SYNC_DOC_POINTER_NO_WINDOW_ROW_RESULT,
      CURRENT_COMPLETION_REPORT_TASK_IMPLEMENT_CURRENT_COUNT_STALE_GUARD_HEADER,
      CURRENT_COMPLETION_REPORT_TASK_IMPLEMENT_CURRENT_COUNT_STALE_GUARD_RESULT,
      CURRENT_COMPLETION_REPORT_PROMPT_STATUS_POINTER_HEADER,
      CURRENT_COMPLETION_REPORT_PROMPT_STATUS_POINTER_RESULT,
      CURRENT_COMPLETION_REPORT_PROMPT_STATUS_ASSERTION_HEADER,
      CURRENT_COMPLETION_REPORT_PROMPT_STATUS_ASSERTION_RESULT,
      CURRENT_COMPLETION_REPORT_PROMPT_STATUS_EXACT_MIRROR_HEADER,
      CURRENT_COMPLETION_REPORT_PROMPT_STATUS_EXACT_MIRROR_RESULT,
      CURRENT_COMPLETION_REPORT_ARTIFACT_ID_EXACT_MIRROR_HEADER,
      CURRENT_COMPLETION_REPORT_ARTIFACT_ID_EXACT_MIRROR_RESULT,
      CURRENT_COMPLETION_REPORT_NO_WINDOW_SUITE_ARTIFACT_ID_ROW_HEADER,
      CURRENT_COMPLETION_REPORT_NO_WINDOW_SUITE_ARTIFACT_ID_ROW_RESULT,
      CURRENT_COMPLETION_REPORT_DOC_POINTER_64_SEMANTIC_RULE_WORDING_HEADER,
      CURRENT_COMPLETION_REPORT_DOC_POINTER_64_SEMANTIC_RULE_WORDING_RESULT,
      CURRENT_COMPLETION_REPORT_DOC_POINTER_64_SEMANTIC_RULE_WORDING_BINDING_HEADER,
      CURRENT_COMPLETION_REPORT_DOC_POINTER_64_SEMANTIC_RULE_WORDING_BINDING_RESULT,
      CURRENT_COMPLETION_REPORT_DOC_POINTER_64_SELF_TEST_SUMMARY_HEADER,
      CURRENT_COMPLETION_REPORT_DOC_POINTER_64_SELF_TEST_SUMMARY_RESULT,
      CURRENT_COMPLETION_REPORT_VALIDATION_ROW_HISTORICAL_COUNT_GUARD_HEADER,
      CURRENT_COMPLETION_REPORT_VALIDATION_ROW_HISTORICAL_COUNT_GUARD_RESULT,
      CURRENT_COMPLETION_REPORT_WHAT_CHANGED_HISTORICAL_COUNT_GUARD_HEADER,
      CURRENT_COMPLETION_REPORT_WHAT_CHANGED_HISTORICAL_COUNT_GUARD_RESULT,
      CURRENT_COMPLETION_REPORT_MARKDOWN_HEADER_BINDING_GUARD_HEADER,
      CURRENT_COMPLETION_REPORT_MARKDOWN_HEADER_BINDING_GUARD_RESULT,
      CURRENT_COMPLETION_REPORT_DOC_POINTER_DEDICATED_COUNT_TOKEN_GUARD_HEADER,
      CURRENT_COMPLETION_REPORT_DOC_POINTER_DEDICATED_COUNT_TOKEN_GUARD_RESULT,
      CURRENT_COMPLETION_REPORT_NO_WINDOW_SUITE_SUCCESS_WORKSPACE_CLEANUP_HEADER,
      CURRENT_COMPLETION_REPORT_NO_WINDOW_SUITE_SUCCESS_WORKSPACE_CLEANUP_RESULT,
      CURRENT_COMPLETION_REPORT_OPERATOR_SAFE_PREFLIGHT_NO_WINDOW_HEADER,
      CURRENT_COMPLETION_REPORT_OPERATOR_SAFE_PREFLIGHT_NO_WINDOW_RESULT,
      CURRENT_COMPLETION_REPORT_DOWNSTREAM_OPERATOR_MIRROR_SELECTOR_HEADER,
      CURRENT_COMPLETION_REPORT_DOWNSTREAM_OPERATOR_MIRROR_SELECTOR_RESULT,
      CURRENT_COMPLETION_REPORT_OPERATOR_PORTABLE_BOUND_ARTIFACT_GUIDANCE_RESULT,
      CURRENT_COMPLETION_REPORT_OPERATOR_READINESS_STALE_COUNT_GUARD_RESULT
    ],
    forbidStaleCurrentTokens: true,
    forbidStaleDocPointerCountTokens: true,
    forbidStaleEvidenceChainCountTokens: true
  }
]

function timestampForFile() {
  return new Date().toISOString().replace(/[:.]/g, '-')
}

function parseArguments(argv) {
  const normalized = argv.filter(arg => arg !== '--')
  const reportIndex = normalized.indexOf('--report')
  const reportPath = reportIndex >= 0 && normalized[reportIndex + 1] && !normalized[reportIndex + 1].startsWith('--')
    ? resolve(process.cwd(), normalized[reportIndex + 1])
    : null
  return {
    reportPath,
    selfTest: normalized.includes('--self-test')
  }
}

function readJson(relativePath) {
  return JSON.parse(readFileSync(join(rootDir, relativePath), 'utf8'))
}

function readDoc(doc) {
  const baseDir = doc.root === 'outer' ? outerRootDir : rootDir
  return readFileSync(join(baseDir, doc.path), 'utf8')
}

function currentEvidenceObject(artifactValidation) {
  const ownerEvidenceRow = Array.isArray(artifactValidation?.checked)
    ? artifactValidation.checked.find(row => row?.id === 'current-incoming-owner-evidence')
    : null
  const closureState = ownerEvidenceRow?.ownerEvidenceClosureState ?? {
    openGateCount: null,
    openGateIds: null,
    readyToClaimR9Complete: null,
    acceptedSubmissionCount: null,
    schemaAcceptedSubmissionCount: null,
    blockedSubmissionCount: null,
    reviewRejectedSubmissionCount: null,
    rejectedSubmissionCount: null,
    allRequiredKindsSubmittedOwnerActionCount: null,
    allRequiredKindsSubmittedOwnerActionIds: null,
    missingOwnerActionCount: null,
    missingOwnerActionIds: null,
    closureReadyOwnerActionCount: null,
    closureReadyOwnerActionIds: null,
    closureReadyGateCount: null,
    closureReadyGateIds: null
  }
  return {
    ...CURRENT,
    ...closureState,
    closedMachineGateCount: 12,
    templateFileCount: 8,
    noWindowProofCountPerRound: 14,
    noWindowTotalProofRuns: 140,
    selfTestCases: {
      ownerEvidence: CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT,
      operatorReadiness: CURRENT_OPERATOR_READINESS_SELF_TEST_CASE_COUNT,
      readiness: CURRENT_READINESS_SELF_TEST_CASE_COUNT,
      actionDossier: CURRENT_ACTION_DOSSIER_SELF_TEST_CASE_COUNT,
      completionAudit: CURRENT_COMPLETION_AUDIT_SELF_TEST_CASE_COUNT,
      openGateContractSync: CURRENT_OPEN_GATE_CONTRACT_SYNC_SELF_TEST_CASE_COUNT,
      docPointer: CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT
    }
  }
}

function pushFailure(failures, id, message, extra = {}) {
  failures.push({ id, message, ...extra })
}

function valueAtPath(object, path) {
  return path.split('.').reduce((value, key) => value?.[key], object)
}

function noWindowSuiteChildProofSelfTestCountsCurrent(json) {
  const contract = json?.suite?.childProofSelfTestCountContract
  const proofIds = Array.isArray(contract?.proofIds) ? contract.proofIds : []
  const requiredProofIds = [
    'r9-no-window-command-safety',
    'r9-open-gate-action-dossier',
    'r9-completion-audit',
    'r9-owner-evidence-submissions',
    'r9-owner-evidence-operator-readiness',
    'r9-open-gate-contract-sync',
    'r9-doc-pointer-sync'
  ]
  return json?.assertions?.childProofSelfTestCountsCurrent === true &&
    contract?.passed === true &&
    contract?.failedProofRunCount === 0 &&
    Number.isInteger(contract?.expectedRoundCount) &&
    contract.expectedRoundCount >= 10 &&
    Number.isInteger(contract?.expectedProofRunCount) &&
    contract.expectedProofRunCount >= 70 &&
    requiredProofIds.every(proofId => proofIds.includes(proofId))
}

function noWindowSuiteOperatorExecutionPackMirrorContractCurrent(json) {
  const contract = json?.suite?.operatorExecutionPackMirrorContract
  return json?.assertions?.operatorExecutionPackMirrorContractCurrent === true &&
    contract?.passed === true &&
    contract?.failedProofRunCount === 0 &&
    Number.isInteger(contract?.expectedRoundCount) &&
    contract.expectedRoundCount >= CURRENT_NO_WINDOW_REPEAT_COUNT &&
    Number.isInteger(contract?.expectedProofRunCount) &&
    contract.expectedProofRunCount >= CURRENT_NO_WINDOW_REPEAT_COUNT *
      CURRENT_OPERATOR_EXECUTION_PACK_MIRROR_CONTRACT_PROOF_IDS.length &&
    sameStringMembers(
      contract?.requiredProofIds,
      CURRENT_OPERATOR_EXECUTION_PACK_MIRROR_CONTRACT_PROOF_IDS
    ) &&
    contract?.actionDossierMirrorCount >= CURRENT_NO_WINDOW_REPEAT_COUNT &&
    contract?.completionAuditLatestLedgerMirrorCount >= CURRENT_NO_WINDOW_REPEAT_COUNT &&
    contract?.completionAuditActionDossierMirrorCount >= CURRENT_NO_WINDOW_REPEAT_COUNT &&
    contract?.contractSyncOwnerReadinessMirrorCount >= CURRENT_NO_WINDOW_REPEAT_COUNT &&
    contract?.docPointerNoWindowSuiteActionDossierMirrorCount >= CURRENT_NO_WINDOW_REPEAT_COUNT &&
    contract?.docPointerNoWindowSuiteCompletionAuditMirrorCount >= CURRENT_NO_WINDOW_REPEAT_COUNT &&
    contract?.docPointerNoWindowSuiteContractSyncMirrorCount >= CURRENT_NO_WINDOW_REPEAT_COUNT &&
    contract?.docPointerTerminalMirrorOrBootstrapCount >= CURRENT_NO_WINDOW_REPEAT_COUNT
}

function noWindowSuiteProofIdsMatchCurrentContract(json) {
  const contract = json?.suite?.proofIdContract
  const requiredProofIds = [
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
  return json?.assertions?.proofIdsMatchCurrentContract === true &&
    contract?.passed === true &&
    contract?.failedRoundCount === 0 &&
    contract?.requiredProofCount === requiredProofIds.length &&
    sameStringMembers(contract?.requiredProofIds, requiredProofIds) &&
    Number.isInteger(contract?.checkedRoundCount) &&
    contract.checkedRoundCount >= 10
}

function noWindowSuiteSuccessWorkspaceCleanupCurrent(json) {
  const cleanup = json?.suite?.temporaryWorkspaceCleanup
  return json?.assertions?.successWorkspaceCleanupSafe === true &&
    json?.assertions?.childArtifactRetentionSemanticsCurrent === true &&
    cleanup?.policy === CURRENT_NO_WINDOW_SUITE_SUCCESS_WORKSPACE_CLEANUP_POLICY &&
    cleanup?.attempted === true &&
    cleanup?.cleaned === true &&
    cleanup?.skippedReason == null &&
    cleanup?.passed === true
}

function noWindowSuiteProofRows(json) {
  return Array.isArray(json?.rounds)
    ? json.rounds.flatMap(round => Array.isArray(round.proofs) ? round.proofs : [])
    : []
}

function noWindowSuiteChildArtifactRetentionSummary(json) {
  const proofs = noWindowSuiteProofRows(json)
  const rows = proofs.map(proof => proof?.artifactRetention ?? null)
  const metadataRows = rows.filter(row => row !== null)
  const cleanedArtifactCount = metadataRows.filter(row =>
    row?.policy === CURRENT_NO_WINDOW_CHILD_ARTIFACT_RETENTION_POLICY &&
    row?.artifactPathExistsAtWrite === true &&
    row?.artifactPathExistsAfterCleanup === false &&
    row?.artifactRetained === false
  ).length
  const retainedArtifactCount = metadataRows.filter(row =>
    row?.artifactPathExistsAfterCleanup === true ||
    row?.artifactRetained === true
  ).length
  const summaryBoundCount = metadataRows.filter(row => row?.summaryBoundAtRun === true).length
  const current = noWindowSuiteSuccessWorkspaceCleanupCurrent(json) &&
    proofs.length === CURRENT_NO_WINDOW_TOTAL_PROOF_RUNS &&
    metadataRows.length === CURRENT_NO_WINDOW_TOTAL_PROOF_RUNS &&
    cleanedArtifactCount === CURRENT_NO_WINDOW_TOTAL_PROOF_RUNS &&
    retainedArtifactCount === 0 &&
    summaryBoundCount === CURRENT_NO_WINDOW_TOTAL_PROOF_RUNS

  return {
    policy: CURRENT_NO_WINDOW_CHILD_ARTIFACT_RETENTION_POLICY,
    proofCount: proofs.length,
    expectedProofCount: CURRENT_NO_WINDOW_TOTAL_PROOF_RUNS,
    metadataRowCount: metadataRows.length,
    cleanedArtifactCount,
    retainedArtifactCount,
    summaryBoundCount,
    current
  }
}

function extractNoWindowSuiteProofIdsFromSource(suiteSource) {
  const proofsArrayBody = suiteSource
    .match(/const PROOFS = \[([\s\S]*?)\]\r?\nconst REQUIRED_PROOF_IDS/u)?.[1] ?? ''
  return Array.from(proofsArrayBody.matchAll(/\{\s*id: '([^']+)'/g), match => match[1])
}

function checkEquals(failures, id, actual, expected, path) {
  if (actual !== expected) {
    pushFailure(failures, id, `${path} must be ${JSON.stringify(expected)}`, { path, actual, expected })
  }
}

function checkTruthy(failures, id, actual, path) {
  if (actual !== true) {
    pushFailure(failures, id, `${path} must be true`, { path, actual, expected: true })
  }
}

function taskmgrProofSourceObservable(proof) {
  const report = proof?.report
  const allSource = report?.summary?.allModeRawProcessEnumeration
  const devSource = report?.summary?.devModeRawProcessEnumeration
  const comparableColumns = report?.summary?.taskManagerComparableColumns
  const allowedRealSources = ['cim', 'get-process', 'tasklist']
  const independentProcessSource = report?.summary?.independentProcessSource
  const independentProcessCount = report?.summary?.independentProcessCount
  const processReferenceMetadataCurrent = independentProcessSource === 'tasklist'
    ? report?.summary?.tasklistCount === independentProcessCount && report?.summary?.tasklistError === null
    : independentProcessSource === 'get-process' &&
      report?.summary?.tasklistCount === null &&
      typeof report?.summary?.tasklistError === 'string' &&
      report.summary.tasklistError.length > 0
  return proof?.ok === true &&
    proof?.proofSpecificContractOk === true &&
    report?.schemaVersion === 'devhub-taskmgr-parity-proof-v1' &&
    report?.proofKind === 'live-no-window-os-parity-proof' &&
    report?.allPassed === true &&
    report?.assertions?.independentProcessReferenceLive === true &&
    report?.assertions?.independentProcessReferenceSourceAllowed === true &&
    report?.assertions?.allProcessReachable === true &&
    report?.assertions?.devModeStrictSubset === true &&
    report?.assertions?.rawProcessSourceObservable === true &&
    report?.assertions?.rawProcessSourceAllowed === true &&
    report?.assertions?.rawProcessSnapshotReuseObservable === true &&
    report?.assertions?.memoryWithinTolerance === true &&
    report?.assertions?.memoryDerivesUsedFromAvailableWhenAvailablePresent === true &&
    report?.assertions?.taskManagerComparableColumnsPresent === true &&
    report?.assertions?.taskManagerComparableProcessCountPositive === true &&
    report?.assertions?.taskManagerCpuActivityObserved === true &&
    allowedRealSources.includes(allSource?.source) &&
    devSource?.source === 'cache' &&
    allowedRealSources.includes(devSource?.cachedSource) &&
    devSource?.cachedSource === allSource?.source &&
    Number.isFinite(independentProcessCount) &&
    independentProcessCount > 20 &&
    processReferenceMetadataCurrent &&
    Number.isFinite(report?.summary?.allModeCount) &&
    Number.isFinite(report?.summary?.devModeCount) &&
    report.summary.allModeCount >= report.summary.devModeCount &&
    report.summary.devModeCount > 0 &&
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

function startupProofCaseNames(proof) {
  if (Array.isArray(proof?.report?.caseNames)) {
    return proof.report.caseNames.filter(item => typeof item === 'string')
  }
  const cases = proof?.report?.cases
  return Array.isArray(cases)
    ? cases.map(item => item?.name).filter(item => typeof item === 'string')
    : []
}

function startupProofCurrent(proof) {
  const report = proof?.report
  return proof?.ok === true &&
    proof?.proofSpecificContractOk === true &&
    report?.schemaVersion === 'devhub-startup-no-false-complete-proof-v1' &&
    report?.proofKind === 'real-readtail-fixture-replay-proof' &&
    report?.allPassed === true &&
    report?.summary?.caseCount >= CURRENT_STARTUP_NO_FALSE_COMPLETE_CASE_COUNT &&
    report?.summary?.failedCaseCount === 0 &&
    CURRENT_STARTUP_NO_FALSE_COMPLETE_REQUIRED_CASES.every(caseName => startupProofCaseNames(proof).includes(caseName))
}

function commandSafetyProofCurrent(proof) {
  const report = proof?.report
  const actualProofScripts = Array.isArray(report?.suite?.actualProofScripts)
    ? report.suite.actualProofScripts
    : []
  return proof?.ok === true &&
    proof?.proofSpecificContractOk === true &&
    report?.schemaVersion === 'devhub-r9-no-window-command-safety-v1' &&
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

function proofWrapperTimeoutsProofCurrent(proof) {
  return proof?.ok === true &&
    proof?.proofSpecificContractOk === true &&
    proofWrapperTimeoutReportIsCurrent(proof?.report, rootDir)
}

function visibleTerminalConsentProofCurrent(proof) {
  const report = proof?.report
  return proof?.ok === true &&
    proof?.proofSpecificContractOk === true &&
    report?.schemaVersion === 'devhub-visible-terminal-consent-proof-v1' &&
    report?.proofKind === 'no-visible-terminal-consent-gate-proof' &&
    report?.allPassed === true &&
    report?.consentEnv?.name === CURRENT_VISIBLE_TERMINAL_CONSENT_ENV &&
    report?.consentEnv?.present === false &&
    sameStringMembers(report?.featureBenchEnvs, CURRENT_VISIBLE_TERMINAL_FEATURE_BENCH_ENVS) &&
    sameStringMembers(report?.benchFiles, CURRENT_VISIBLE_TERMINAL_BENCH_FILES) &&
    report?.vitest?.status === 0 &&
    report?.vitest?.signal == null &&
    report?.vitest?.skippedFiles === CURRENT_VISIBLE_TERMINAL_BENCH_FILES.length &&
    report?.vitest?.skippedTests === CURRENT_VISIBLE_TERMINAL_SKIPPED_TEST_COUNT &&
    report?.vitest?.passedTests === 0 &&
    report?.vitest?.failedFiles === 0 &&
    report?.vitest?.failedTests === 0 &&
    report?.vitest?.timedOut === false &&
    report?.vitest?.timeoutMs === CURRENT_VISIBLE_TERMINAL_PROOF_TIMEOUT_MS &&
    report?.assertions?.commonConsentUnset === true &&
    report?.assertions?.featureBenchEnvsSet === true &&
    report?.assertions?.vitestExitZero === true &&
    report?.assertions?.allBenchFilesSkipped === true &&
    report?.assertions?.allBenchTestsSkipped === true &&
    report?.assertions?.noBenchTestsPassed === true &&
    report?.assertions?.noFailures === true &&
    report?.assertions?.liveCliCommandResolutionPortable === true &&
    report?.assertions?.proofDidNotTimeOut === true
}

function openGateContractSyncProofCurrent(proof) {
  const report = proof?.report
  const closureState = closureStateFromCompletionGuard(report?.currentContract)
  return closureState !== null &&
    proof?.ok === true &&
    proof?.proofSpecificContractOk === true &&
    report?.schemaVersion === 'devhub-r9-open-gate-contract-sync-proof-v1' &&
    report?.proofKind === 'r9-open-gate-contract-sync' &&
    report?.allPassed === true &&
    completionSummaryMatchesClosureState(report?.currentContract, closureState) &&
    report?.currentContract?.ownerActionCount === 7 &&
    report?.currentContract?.rawEvidenceKindCount === 8 &&
    report?.currentContract?.closedMachineGateCount === CURRENT_CLOSED_MACHINE_GATE_COUNT &&
    report?.currentContract?.noWindowProofCountPerRound === 14 &&
    report?.currentContract?.noWindowTotalProofRuns === 140 &&
    report?.currentContract?.docPointerSelfTestCaseCount >= CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT &&
    report?.currentContract?.docPointerCheckedDocumentCount === CURRENT_CHECKED_DOCUMENT_COUNT &&
    sameStringMembers(report?.currentContract?.docPointerCheckedDocumentIds, CURRENT_CHECKED_DOCUMENT_IDS) &&
    report?.currentContract?.docPointerCheckedArtifactCount === CURRENT_CHECKED_ARTIFACT_COUNT &&
    sameStringMembers(report?.currentContract?.docPointerCheckedArtifactIds, CURRENT_CHECKED_ARTIFACT_IDS) &&
    report?.currentContract?.docPointerPromptCurrentStatusPointersCurrent === true &&
    sameStringMembers(
      report?.currentContract?.docPointerPromptCurrentStatusPointerDocumentIds,
      CURRENT_PROMPT_STATUS_POINTER_DOCUMENT_IDS
    ) &&
    report?.currentContract?.docPointerPromptCurrentStatusPointerDocumentCount ===
      CURRENT_PROMPT_STATUS_POINTER_DOCUMENT_IDS.length &&
    report?.assertions?.sourceContractTokensPresent === true &&
    report?.assertions?.ownerEvidenceCoverageMatchesCanonicalContract === true &&
    report?.assertions?.actionDossierMatchesCanonicalContract === true &&
    report?.assertions?.readinessOpenGateSetMatchesCanonicalContract === true &&
    report?.assertions?.completionAuditMatchesCanonicalContract === true &&
    report?.assertions?.noWindowCommandSafetyKnowsContractSync === true &&
    report?.assertions?.noWindowCommandSafetyKnowsOperatorReadiness === true &&
    report?.assertions?.noWindowSuiteSourceIncludesContractSync === true &&
    report?.assertions?.noWindowSuiteSourceIncludesOperatorReadiness === true &&
    report?.assertions?.docPointerSyncMatchesCanonicalContract === true &&
    report?.assertions?.docPointerSyncPromptCurrentStatusPointersCurrent === true &&
    report?.assertions?.ownerEvidenceClosureReviewContractCurrent === true &&
    report?.artifactValidation?.checked?.docPointerSync?.keyFields
      ?.promptCurrentStatusPointersCurrent === true &&
    sameStringMembers(
      report?.artifactValidation?.checked?.docPointerSync?.keyFields
        ?.promptCurrentStatusPointerDocumentIds,
      CURRENT_PROMPT_STATUS_POINTER_DOCUMENT_IDS
    ) &&
    report?.artifactValidation?.checked?.docPointerSync?.keyFields
      ?.promptCurrentStatusPointerDocumentCount === CURRENT_PROMPT_STATUS_POINTER_DOCUMENT_IDS.length &&
    report?.assertions?.completionStillRejected === true &&
    report?.assertions?.ownerEvidenceDoesNotCloseProductGates === true &&
    openGateContractSyncArtifactSelectionCurrent(report) &&
    openGateContractSyncDocPointerOwnerReadinessRowCurrent(
      report?.artifactValidation?.checked?.docPointerSync?.keyFields?.ownerEvidenceOperatorReadinessRow
    ) &&
    (
      openGateContractSyncDocPointerNoWindowSuiteRowCurrent(
        report?.artifactValidation?.checked?.docPointerSync?.keyFields?.noWindowSuiteRow
      ) ||
      openGateContractSyncDocPointerNoWindowSuiteRowOneLagRefreshBootstrapCurrent(
        report?.artifactValidation?.checked?.docPointerSync?.keyFields?.noWindowSuiteRow
      )
    ) &&
    report?.selfTest?.caseCount >= CURRENT_OPEN_GATE_CONTRACT_SYNC_SELF_TEST_CASE_COUNT &&
    report?.selfTest?.failedCaseCount === 0
}

function actionDossierProofCurrent(proof) {
  const report = proof?.report
  const closureState = closureStateFromCompletionGuard(report?.sourceLedger?.completionGuard)
  const actions = Array.isArray(report?.actions) ? report.actions : []
  return closureState !== null &&
    proof?.ok === true &&
    proof?.proofSpecificContractOk === true &&
    report?.schemaVersion === 'devhub-r9-open-gate-action-dossier-v1' &&
    report?.proofKind === 'r9-open-gate-action-dossier' &&
    report?.allPassed === true &&
    report?.sourceLedger?.path === CURRENT.readinessRefresh &&
    report?.sourceLedger?.readyToClaimR9Complete === closureState.readyToClaimR9Complete &&
    report?.sourceLedger?.openGateCount === closureState.openGateCount &&
    sameStringMembers(report?.sourceLedger?.openGateIds, closureState.openGateIds) &&
    report?.sourceLedger?.closedMachineGateCount === 12 &&
    completionSummaryMatchesClosureState(report?.sourceLedger?.completionGuard, closureState) &&
    report?.sourceLedger?.selfTest?.caseCount >= CURRENT_READINESS_SELF_TEST_CASE_COUNT &&
    report?.sourceLedger?.selfTest?.failedCaseCount === 0 &&
    report?.actionSummary?.actionCount === closureState.openGateCount &&
    actions.length === closureState.openGateCount &&
    sameStringMembers(actions.map(action => action?.id), closureState.openGateIds) &&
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
    report?.actionSummary?.actionsWithCurrentSafePreflightCommandIdentities === closureState.openGateCount &&
    report?.assertions?.explicitConsentBoundariesRecorded === true &&
    report?.assertions?.actionDefaultForbiddenCommandIdentitiesCurrent === true &&
    report?.assertions?.noActionClaimsCompletion === true &&
    report?.selfTest?.caseCount >= CURRENT_ACTION_DOSSIER_SELF_TEST_CASE_COUNT &&
    report?.selfTest?.failedCaseCount === 0
}

function completionAuditProofCurrent(proof) {
  const report = proof?.report
  const closureState = closureStateFromCompletionGuard(report?.latestLedger?.completionGuard)
  return closureState !== null &&
    proof?.ok === true &&
    proof?.proofSpecificContractOk === true &&
    report?.schemaVersion === 'devhub-r9-completion-audit-v1' &&
    report?.proofKind === 'r9-completion-audit' &&
    report?.allPassed === true &&
    report?.latestLedger?.path === CURRENT.readinessRefresh &&
    report?.latestLedger?.expectedPath === CURRENT.readinessRefresh &&
    report?.latestLedger?.selectionStrategy === 'current-open-gate-contract-sync-refresh-json' &&
    report?.latestLedger?.readyToClaimR9Complete === closureState.readyToClaimR9Complete &&
    completionSummaryMatchesClosureState(report?.latestLedger?.completionGuard, closureState) &&
    report?.latestLedger?.selfTest?.caseCount >= CURRENT_READINESS_SELF_TEST_CASE_COUNT &&
    report?.latestLedger?.selfTest?.failedCaseCount === 0 &&
    report?.latestActionDossier?.path === CURRENT.actionDossier &&
    report?.latestActionDossier?.expectedPath === CURRENT.actionDossier &&
    report?.latestActionDossier?.selectionStrategy === 'current-open-gate-contract-sync-final-json' &&
    report?.latestActionDossier?.sourceLedger?.path === CURRENT.readinessRefresh &&
    report?.latestActionDossier?.selfTest?.caseCount >= CURRENT_ACTION_DOSSIER_SELF_TEST_CASE_COUNT &&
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
    report?.selfTest?.caseCount >= CURRENT_COMPLETION_AUDIT_SELF_TEST_CASE_COUNT &&
    report?.selfTest?.failedCaseCount === 0
}

function ownerEvidenceSubmissionsCoverageRowsCurrent(report) {
  const rows = Array.isArray(report?.coverage?.rows) ? report.coverage.rows : []
  if (report?.coverage?.rowCount !== REQUIRED_OWNER_ACTION_IDS.length || rows.length !== REQUIRED_OWNER_ACTION_IDS.length) return false
  const ids = new Set(rows.map(row => row?.ownerActionId))
  if (!REQUIRED_OWNER_ACTION_IDS.every(id => ids.has(id))) return false

  return rows.every(row => {
    const expected = OWNER_EVIDENCE_COVERAGE_REQUIREMENTS[row?.ownerActionId]
    if (!expected) return false
    return row.gateId === expected.gateId &&
      Array.isArray(row.acceptedRawEvidenceKinds) &&
      Array.isArray(row.missingRawEvidenceKinds) &&
      row.status === (row.missingRawEvidenceKinds.length === 0
        ? 'all-required-kinds-submitted'
        : 'missing-required-kinds') &&
      row.productGateClosed === false &&
      sameStringMembers(
        [...row.acceptedRawEvidenceKinds, ...row.missingRawEvidenceKinds],
        expected.requiredRawEvidenceKinds
      )
  })
}

function ownerEvidenceSourceManifestIsCurrent(report) {
  return report?.currentRevision?.available === true &&
    /^[a-f0-9]{40}$/.test(report?.currentRevision?.commit ?? '') &&
    report?.currentRevision?.sourceManifestSha256 === currentSourceManifest.sha256 &&
    report?.currentRevision?.sourceManifestFileCount === currentSourceManifest.fileCount
}

function ownerEvidenceSubmissionsProofOneLagRefreshBootstrapCurrent(proof) {
  const report = proof?.report
  return proof?.ok === true &&
    proof?.proofSpecificContractOk === true &&
    report?.schemaVersion === 'devhub-r9-owner-evidence-submissions-proof-v1' &&
    report?.proofKind === 'r9-owner-evidence-submissions' &&
    report?.allPassed === true &&
    report?.submissionDir === 'artifacts/r9-owner-evidence-submissions/incoming' &&
    report?.selfTest?.caseCount === CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT - 1 &&
    report?.selfTest?.failedCaseCount === 0 &&
    report?.assertions?.acceptedSubmissionsHaveNoTemplatePlaceholders === true &&
    report?.assertions?.acceptedSubmissionsHaveTimestampOrderedEvidence === true &&
    report?.assertions?.acceptedSubmissionsMatchCurrentRevision === true &&
    report?.assertions?.submissionsUsePlannedFileIdentities === true &&
    report?.assertions?.acceptedSubmissionsMatchPlannedFileIdentities === true &&
    report?.assertions?.coverageMatrixCoversEveryRequiredAction === true &&
    report?.assertions?.coverageMatrixDoesNotCloseProductGates === true &&
    Array.isArray(report?.coverageMatrix) &&
    report.coverageMatrix.length === REQUIRED_OWNER_ACTION_IDS.length &&
    report.coverageMatrix.every(row => row?.productGateClosed === false)
}

function ownerEvidenceSubmissionsProofCurrent(proof) {
  const report = proof?.report
  return ownerEvidenceSourceManifestIsCurrent(report) &&
    proof?.ok === true &&
    proof?.proofSpecificContractOk === true &&
    report?.schemaVersion === 'devhub-r9-owner-evidence-submissions-proof-v1' &&
    report?.proofKind === 'r9-owner-evidence-submissions' &&
    report?.allPassed === true &&
    report?.submissionDir === 'artifacts/r9-owner-evidence-submissions/incoming' &&
    Number.isInteger(report?.submissionSummary?.discoveredSubmissionCount) &&
    Number.isInteger(report?.submissionSummary?.acceptedSubmissionCount) &&
    Number.isInteger(report?.submissionSummary?.schemaAcceptedSubmissionCount) &&
    Number.isInteger(report?.submissionSummary?.blockedSubmissionCount) &&
    Number.isInteger(report?.submissionSummary?.reviewRejectedSubmissionCount) &&
    Number.isInteger(report?.submissionSummary?.rejectedSubmissionCount) &&
    report.submissionSummary.schemaAcceptedSubmissionCount ===
      report.submissionSummary.acceptedSubmissionCount +
      report.submissionSummary.blockedSubmissionCount +
      report.submissionSummary.reviewRejectedSubmissionCount &&
    report?.submissionSummary?.parseErrorCount === 0 &&
    report?.submissionSummary?.templateErrorCount === 0 &&
    Number.isInteger(report?.submissionSummary?.skippedRawEvidenceFileCount) &&
    report?.submissionSummary?.skippedTemplateFileCount === CURRENT_INCOMING_TEMPLATE_FILE_COUNT &&
    Number.isInteger(report?.submissionSummary?.skippedClosureReviewDecisionFileCount) &&
    report?.submissionSummary?.closureReviewDecisionErrorCount === 0 &&
    report?.submissionSummary?.plannedFileIdentityMatchedSubmissionCount === report.submissionSummary.discoveredSubmissionCount &&
    report?.submissionSummary?.schemaAcceptedSubmissionsWithPlannedFileIdentities === report.submissionSummary.schemaAcceptedSubmissionCount &&
    report?.submissionSummary?.acceptedSubmissionsWithPlannedFileIdentities === report.submissionSummary.acceptedSubmissionCount &&
    Array.isArray(report?.submissionSummary?.acceptedOwnerActionIds) &&
    Array.isArray(report?.submissionSummary?.missingOwnerActionIds) &&
    sameStringMembers(
      [...report.submissionSummary.acceptedOwnerActionIds, ...report.submissionSummary.missingOwnerActionIds],
      REQUIRED_OWNER_ACTION_IDS
    ) &&
    Array.isArray(report?.submissionSummary?.allRequiredKindsSubmittedOwnerActionIds) &&
    Array.isArray(report?.submissionSummary?.missingRequiredEvidenceOwnerActionIds) &&
    sameStringMembers(
      [
        ...report.submissionSummary.allRequiredKindsSubmittedOwnerActionIds,
        ...report.submissionSummary.missingRequiredEvidenceOwnerActionIds
      ],
      REQUIRED_OWNER_ACTION_IDS
    ) &&
    report?.assertions?.noParseErrors === true &&
    report?.assertions?.noTemplateErrors === true &&
    report?.assertions?.noClosureReviewDecisionErrors === true &&
    report?.assertions?.closureReviewDecisionFilesDoNotCountAsEvidence === true &&
    report?.assertions?.closureReviewDecisionHashesMatchAcceptedEvidence === true &&
    report?.assertions?.closureReviewDecisionContractCurrent === true &&
    report?.assertions?.currentActionSetCoveredByRunbook === true &&
    report?.assertions?.everySubmissionAcceptedByStrictSchema === true &&
    report?.assertions?.noSubmissionClaimsCompletion === true &&
    report?.assertions?.acceptedSubmissionsHaveStructuredRawEvidence === true &&
    report?.assertions?.acceptedSubmissionsHaveSemanticRawEvidence === true &&
    report?.assertions?.acceptedSubmissionsHaveNoTemplatePlaceholders === true &&
    report?.assertions?.acceptedSubmissionsHaveTimestampOrderedEvidence === true &&
    report?.assertions?.acceptedSubmissionsMatchCurrentRevision === true &&
    report?.assertions?.submissionsUsePlannedFileIdentities === true &&
    report?.assertions?.acceptedSubmissionsMatchPlannedFileIdentities === true &&
    report?.assertions?.coverageMatrixCoversEveryRequiredAction === true &&
    report?.assertions?.acceptedSubmissionsReflectedInCoverage === true &&
    report?.assertions?.coverageMatrixDoesNotCloseProductGates === true &&
    report?.assertions?.acceptedSubmissionsDoNotCloseProductGates === true &&
    report?.assertions?.auditManifestCoversEveryScannedFile === true &&
    report?.assertions?.auditManifestHashesEveryScannedFile === true &&
    report?.assertions?.auditManifestCountsMatchSummary === true &&
    report?.assertions?.auditManifestAcceptedSubmissionsAreHashBound === true &&
    report?.assertions?.incomingReadmeEnvironmentGuidanceCurrent === true &&
    report?.incomingReadmeEnvironmentGuidanceContract?.checked === true &&
    report?.incomingReadmeEnvironmentGuidanceContract?.required === true &&
    report?.incomingReadmeEnvironmentGuidanceContract?.path === 'artifacts/r9-owner-evidence-submissions/incoming/README.md' &&
    report?.incomingReadmeEnvironmentGuidanceContract?.passed === true &&
    Array.isArray(report?.incomingReadmeEnvironmentGuidanceContract?.missingTokens) &&
    report.incomingReadmeEnvironmentGuidanceContract.missingTokens.length === 0 &&
    report?.assertions?.incomingReadmeSubmissionBindingGuidanceCurrent === true &&
    report?.incomingReadmeSubmissionBindingGuidanceContract?.checked === true &&
    report?.incomingReadmeSubmissionBindingGuidanceContract?.required === true &&
    report?.incomingReadmeSubmissionBindingGuidanceContract?.path === 'artifacts/r9-owner-evidence-submissions/incoming/README.md' &&
    report?.incomingReadmeSubmissionBindingGuidanceContract?.passed === true &&
    Array.isArray(report?.incomingReadmeSubmissionBindingGuidanceContract?.missingTokens) &&
    report.incomingReadmeSubmissionBindingGuidanceContract.missingTokens.length === 0 &&
    report?.assertions?.incomingReadmeTemplateScaffoldingGuidanceCurrent === true &&
    report?.incomingReadmeTemplateScaffoldingGuidanceContract?.checked === true &&
    report?.incomingReadmeTemplateScaffoldingGuidanceContract?.required === true &&
    report?.incomingReadmeTemplateScaffoldingGuidanceContract?.path === 'artifacts/r9-owner-evidence-submissions/incoming/README.md' &&
    report?.incomingReadmeTemplateScaffoldingGuidanceContract?.passed === true &&
    Array.isArray(report?.incomingReadmeTemplateScaffoldingGuidanceContract?.missingTokens) &&
    report.incomingReadmeTemplateScaffoldingGuidanceContract.missingTokens.length === 0 &&
    report?.assertions?.templateFilesCarrySemanticReviewGuidance === true &&
    report?.auditManifest?.schemaVersion === 'devhub-r9-owner-evidence-audit-manifest-v1' &&
    report?.auditManifest?.entryCount === report?.auditManifest?.scannedFileCount &&
    report?.auditManifest?.summary?.acceptedSubmissionCount === report.submissionSummary.acceptedSubmissionCount &&
    report?.auditManifest?.summary?.schemaAcceptedSubmissionCount === report.submissionSummary.schemaAcceptedSubmissionCount &&
    report?.auditManifest?.summary?.blockedSubmissionCount === report.submissionSummary.blockedSubmissionCount &&
    report?.auditManifest?.summary?.reviewRejectedSubmissionCount === report.submissionSummary.reviewRejectedSubmissionCount &&
    report?.auditManifest?.summary?.rejectedSubmissionCount === report.submissionSummary.rejectedSubmissionCount &&
    report?.auditManifest?.summary?.parseErrorCount === report.submissionSummary.parseErrorCount &&
    report?.auditManifest?.summary?.skippedRawEvidenceFileCount === report.submissionSummary.skippedRawEvidenceFileCount &&
    report?.auditManifest?.summary?.skippedTemplateFileCount === CURRENT_INCOMING_TEMPLATE_FILE_COUNT &&
    report?.auditManifest?.summary?.templateErrorCount === 0 &&
    report?.auditManifest?.summary?.skippedClosureReviewDecisionFileCount === report.submissionSummary.skippedClosureReviewDecisionFileCount &&
    report?.auditManifest?.summary?.closureReviewDecisionErrorCount === 0 &&
    sameStringMembers(
      report?.coverage?.allRequiredKindsSubmittedOwnerActionIds,
      report.submissionSummary.allRequiredKindsSubmittedOwnerActionIds
    ) &&
    sameStringMembers(
      report?.coverage?.missingRequiredEvidenceOwnerActionIds,
      report.submissionSummary.missingRequiredEvidenceOwnerActionIds
    ) &&
    ownerEvidenceSubmissionsCoverageRowsCurrent(report) &&
    Array.isArray(report?.closureReviewDecisionSummaries) &&
    report.closureReviewDecisionSummaries.length === report.submissionSummary.skippedClosureReviewDecisionFileCount &&
    ownerEvidenceClosureReviewContractIsCurrent(report, OWNER_EVIDENCE_COVERAGE_REQUIREMENTS) &&
    report?.selfTest?.caseCount >= CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT &&
    report?.selfTest?.failedCaseCount === 0
}

function currentIncomingOwnerEvidenceArtifactCurrent(report) {
  const coverageMatrix = Array.isArray(report?.coverageMatrix) ? report.coverageMatrix : []
  return ownerEvidenceSubmissionsProofCurrent({
    ok: true,
    proofSpecificContractOk: true,
    report: {
      ...report,
      coverage: {
        rowCount: coverageMatrix.length,
        allRequiredKindsSubmittedOwnerActionIds:
          report?.submissionSummary?.allRequiredKindsSubmittedOwnerActionIds ?? null,
        missingRequiredEvidenceOwnerActionIds:
          report?.submissionSummary?.missingRequiredEvidenceOwnerActionIds ?? null,
        rows: coverageMatrix
      }
    }
  })
}

function readinessArtifactClosureStateCurrent(report, closureState) {
  const gates = Array.isArray(report?.gates) ? report.gates : []
  return closureState !== null &&
    report?.readyToClaimR9Complete === closureState.readyToClaimR9Complete &&
    completionSummaryMatchesClosureState(report?.completionGuard, closureState) &&
    report?.completionGuard?.allClosed === closureState.readyToClaimR9Complete &&
    report?.assertions?.ownerEvidenceClosureReviewContractCurrent === true &&
    report?.assertions?.productGateClosuresMatchOwnerEvidenceClosureDecisions === true &&
    report?.assertions?.completionGuardMirrorsOwnerEvidenceSummary === true &&
    REQUIRED_OPEN_GATE_IDS.every(gateId => {
      const gate = gates.find(item => item?.id === gateId)
      return gate?.productGateClosed === closureState.closureReadyGateIds.includes(gateId)
    })
}

function operatorReadinessProofCurrent(proof) {
  const report = proof?.report
  return proof?.ok === true &&
    proof?.proofSpecificContractOk === true &&
    report?.schemaVersion === 'devhub-r9-owner-evidence-operator-readiness-v1' &&
    report?.proofKind === 'r9-owner-evidence-operator-readiness' &&
    report?.allPassed === true &&
    report?.summary?.openGateCount === 7 &&
    report?.summary?.ownerActionCount === 7 &&
    report?.summary?.requiredRawEvidenceKindCount === 8 &&
    report?.summary?.templateFileCount === 8 &&
    report?.summary?.executionPackRowCount === 7 &&
    report?.summary?.submissionPacketCount === 7 &&
    report?.summary?.submissionPacketFileCount === 8 &&
    report?.summary?.submissionPacketTemplateBindingCount === 8 &&
    report?.summary?.submissionPacketUniqueFileNameCount === 16 &&
    report?.summary?.executionPackRowsWithSafeSubmissionFileIdentities === 7 &&
    report?.summary?.submissionPacketsWithSafeFileIdentities === 7 &&
    report?.summary?.executionPackRowsWithSubmissionPacketPlan === 7 &&
    report?.summary?.executionPackRowsWithForbiddenCommandQuarantine === 7 &&
    report?.summary?.submissionPacketsWithForbiddenCommandQuarantine === 7 &&
    report?.summary?.executionPackRowsWithNoWindowSafePreflight === 7 &&
    report?.summary?.submissionPacketsWithNoWindowSafePreflight === 7 &&
    report?.summary?.operatorPlanRowsWithCurrentDefaultForbiddenCommandIdentities === 7 &&
    report?.summary?.executionPackRowsWithCurrentDefaultForbiddenCommandIdentities === 7 &&
    report?.summary?.submissionPacketsWithCurrentDefaultForbiddenCommandIdentities === 7 &&
    report?.summary?.executionPackRowsWithTemplateBoundSubmissionPackets === 7 &&
    report?.summary?.requiredRawEvidenceSemanticRuleCount === CURRENT_OPERATOR_REQUIRED_SEMANTIC_RULE_COUNT &&
    report?.summary?.executionPackRowsWithSemanticReviewRules === 7 &&
    report?.summary?.submissionPacketsWithSemanticReviewRules === 7 &&
    report?.summary?.executionPackRowsWithPortableBoundArtifactPathRules === 7 &&
    report?.summary?.submissionPacketsWithPortableBoundArtifactPathRules === 7 &&
    report?.summary?.executionPackRowsWithClosureReviewDecisionBoundary === 7 &&
    report?.summary?.submissionPacketsWithClosureReviewDecisionBoundary === 7 &&
    report?.summary?.closureReviewDecisionFileCount === 7 &&
    report?.summary?.closureReviewDecisionUniqueFileNameCount === 7 &&
    report?.summary?.executionPackRowsWithSafeClosureReviewDecisionFileIdentity === 7 &&
    report?.summary?.submissionPacketsWithSafeClosureReviewDecisionFileIdentity === 7 &&
    report?.assertions?.templatePackCoversEveryRequiredKind === true &&
    report?.assertions?.actionDossierRequiresActionSafePreflightCommandIdentities === true &&
    report?.assertions?.actionDossierRequiresActionForbiddenCommandIdentities === true &&
    report?.assertions?.operatorPlanCoversEveryOpenGate === true &&
    report?.assertions?.operatorPlanSafePreflightCommandIdentitiesCurrent === true &&
    report?.assertions?.operatorPlanDefaultForbiddenCommandIdentitiesCurrent === true &&
    report?.assertions?.operatorPlanKeepsGateClosureFalse === true &&
    report?.assertions?.allMissingKindsHaveTemplatePaths === true &&
    report?.assertions?.executionPackCoversEveryOwnerAction === true &&
    report?.assertions?.executionPackHasSubmissionVerifierForEveryAction === true &&
    report?.assertions?.executionPackRequiresCurrentRevisionForEveryAction === true &&
    report?.assertions?.executionPackPreservesNonClosureBoundary === true &&
    report?.assertions?.executionPackIncludesRawEvidenceReviewContract === true &&
    report?.assertions?.executionPackIncludesRawEvidenceSemanticReviewRules === true &&
    report?.assertions?.executionPackIncludesPortableBoundArtifactPathRules === true &&
    report?.assertions?.executionPackIncludesSubmissionReviewChecklist === true &&
    report?.assertions?.executionPackIncludesSubmissionPacketPlan === true &&
    report?.assertions?.executionPackUsesSafeSubmissionFileIdentities === true &&
    report?.assertions?.executionPackQuarantinesDefaultForbiddenCommands === true &&
    report?.assertions?.executionPackSafePreflightCommandsNoWindowOnly === true &&
    report?.assertions?.executionPackUsesCurrentSafePreflightCommandIdentities === true &&
    report?.assertions?.executionPackBindsSubmissionPacketsToTemplateFiles === true &&
    report?.assertions?.executionPackBindsActionDossierContext === true &&
    report?.assertions?.executionPackRequiresIndependentClosureReviewDecision === true &&
    report?.assertions?.executionPackUsesSafeClosureReviewDecisionFileIdentities === true &&
    report?.selfTest?.caseCount >= CURRENT_OPERATOR_READINESS_SELF_TEST_CASE_COUNT &&
    report?.selfTest?.failedCaseCount === 0
}

function docPointerSuiteChildStaleReferenceCountsCurrent(proof) {
  const counts = proof?.report?.staleReferenceCounts
  return proof?.ok === true &&
    proof?.proofSpecificContractOk === true &&
    proof?.report?.documentCount === CURRENT_CHECKED_DOCUMENT_COUNT &&
    proof?.report?.artifactCount === CURRENT_CHECKED_ARTIFACT_COUNT &&
    counts?.rowCount === CURRENT_CHECKED_DOCUMENT_COUNT &&
    counts?.rowsWithAllZero === CURRENT_CHECKED_DOCUMENT_COUNT &&
    counts?.rowsWithMissingStaleReferenceCounts === 0 &&
    counts?.staleCurrentReferenceCountTotal === 0 &&
    counts?.staleDocPointerCountReferenceCountTotal === 0 &&
    counts?.staleEvidenceChainCountReferenceCountTotal === 0 &&
    counts?.allRowsExposeZeroStaleReferenceCounts === true
}

function docPointerSuiteChildCheckedDocumentIdsCurrent(proof) {
  return proof?.ok === true &&
    proof?.proofSpecificContractOk === true &&
    proof?.report?.checkedDocumentIdsMatchContract === true &&
    sameStringMembers(proof?.report?.checkedDocumentIds, CURRENT_CHECKED_DOCUMENT_IDS)
}

function docPointerSuiteChildCheckedArtifactIdsCurrent(proof) {
  return proof?.ok === true &&
    proof?.proofSpecificContractOk === true &&
    sameStringMembers(proof?.report?.checkedArtifactIds, CURRENT_CHECKED_ARTIFACT_IDS)
}

function validateArtifacts({
  readJsonByPath = readJson,
  existsByPath = relativePath => existsSync(join(rootDir, relativePath)),
  listDirByPath = relativePath => readdirSync(join(rootDir, relativePath)),
  readFileByPath = relativePath => readFileSync(join(rootDir, relativePath)),
  statByPath = relativePath => statSync(join(rootDir, relativePath)),
  allowInProgressNoWindowSuite = false,
  allowFinalReadinessRefreshBootstrap = false,
  allowDocPointerRefreshBootstrap = false
} = {}) {
  const failures = []
  const checked = []

  const templateFiles = existsByPath(CURRENT.templatePackDir)
    ? listDirByPath(CURRENT.templatePackDir).filter(name => name.endsWith('.template.json')).sort()
    : []
  checked.push({
    id: 'template-pack-dir',
    path: CURRENT.templatePackDir,
    templateFileCount: templateFiles.length
  })
  if (templateFiles.length !== 8) {
    pushFailure(failures, 'template-pack-dir', 'template pack must contain 8 template JSON files', {
      actual: templateFiles.length,
      expected: 8
    })
  }

  const artifactSpecs = [
    {
      id: 'template-pack-proof',
      path: CURRENT.templatePackProof,
      checks: [
        ['allPassed', true],
        ['submissionDir', CURRENT.templatePackDir],
        ['submissionSummary.discoveredSubmissionCount', 0],
        ['submissionSummary.acceptedSubmissionCount', 0],
        ['submissionSummary.schemaAcceptedSubmissionCount', 0],
        ['submissionSummary.blockedSubmissionCount', 0],
        ['submissionSummary.reviewRejectedSubmissionCount', 0],
        ['submissionSummary.rejectedSubmissionCount', 0],
        ['submissionSummary.templateErrorCount', 0],
        ['submissionSummary.skippedTemplateFileCount', 8],
        ['submissionSummary.skippedClosureReviewDecisionFileCount', 0],
        ['submissionSummary.closureReviewDecisionErrorCount', 0],
        ['auditManifest.schemaVersion', 'devhub-r9-owner-evidence-audit-manifest-v1'],
        ['auditManifest.scannedFileCount', 8],
        ['auditManifest.entryCount', 8],
        ['auditManifest.summary.acceptedSubmissionCount', 0],
        ['auditManifest.summary.schemaAcceptedSubmissionCount', 0],
        ['auditManifest.summary.blockedSubmissionCount', 0],
        ['auditManifest.summary.reviewRejectedSubmissionCount', 0],
        ['auditManifest.summary.rejectedSubmissionCount', 0],
        ['auditManifest.summary.skippedTemplateFileCount', 8],
        ['auditManifest.summary.skippedClosureReviewDecisionFileCount', 0],
        ['auditManifest.summary.closureReviewDecisionErrorCount', 0],
        ['selfTest.caseCount', CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT],
        ['selfTest.failedCaseCount', 0],
        ['submissionSummary.plannedFileIdentityMatchedSubmissionCount', 0],
        ['submissionSummary.schemaAcceptedSubmissionsWithPlannedFileIdentities', 0],
        ['submissionSummary.acceptedSubmissionsWithPlannedFileIdentities', 0],
        ['assertions.acceptedSubmissionsHaveNoTemplatePlaceholders', true],
        ['assertions.acceptedSubmissionsHaveTimestampOrderedEvidence', true],
        ['assertions.acceptedSubmissionsMatchCurrentRevision', true],
        ['assertions.submissionsUsePlannedFileIdentities', true],
        ['assertions.acceptedSubmissionsMatchPlannedFileIdentities', true],
        ['assertions.auditManifestCoversEveryScannedFile', true],
        ['assertions.auditManifestHashesEveryScannedFile', true],
        ['assertions.auditManifestCountsMatchSummary', true],
        ['assertions.auditManifestAcceptedSubmissionsAreHashBound', true],
        ['assertions.noClosureReviewDecisionErrors', true],
        ['assertions.closureReviewDecisionFilesDoNotCountAsEvidence', true],
        ['assertions.closureReviewDecisionHashesMatchAcceptedEvidence', true],
        ['assertions.closureReviewDecisionContractCurrent', true],
        ['closureReviewDecisionHashBindingContract.mismatchCount', 0],
        ['closureReviewDecisionHashBindingContract.passed', true],
        ['closureReviewDecisionContract.schemaVersion', 'devhub-r9-owner-evidence-closure-review-contract-v1'],
        ['closureReviewDecisionContract.decisionFileCount', 0],
        ['closureReviewDecisionContract.closureReadyOwnerActionCount', 0],
        ['closureReviewDecisionContract.passed', true],
        ['assertions.templateFilesCarrySemanticReviewGuidance', true]
      ]
    },
    {
      id: 'current-incoming-owner-evidence',
      path: CURRENT.currentIncomingOwnerEvidence,
      checks: [
        ['allPassed', true],
        ['submissionDir', 'artifacts/r9-owner-evidence-submissions/incoming'],
        ['currentRevision.sourceManifestSha256', currentSourceManifest.sha256],
        ['currentRevision.sourceManifestFileCount', currentSourceManifest.fileCount],
        ['submissionSummary.templateErrorCount', 0],
        ['submissionSummary.skippedTemplateFileCount', CURRENT_INCOMING_TEMPLATE_FILE_COUNT],
        ['submissionSummary.closureReviewDecisionErrorCount', 0],
        ['auditManifest.schemaVersion', 'devhub-r9-owner-evidence-audit-manifest-v1'],
        ['auditManifest.summary.skippedTemplateFileCount', CURRENT_INCOMING_TEMPLATE_FILE_COUNT],
        ['auditManifest.summary.closureReviewDecisionErrorCount', 0],
        ['selfTest.caseCount', CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT],
        ['selfTest.failedCaseCount', 0],
        ['assertions.acceptedSubmissionsHaveNoTemplatePlaceholders', true],
        ['assertions.acceptedSubmissionsHaveTimestampOrderedEvidence', true],
        ['assertions.acceptedSubmissionsMatchCurrentRevision', true],
        ['assertions.submissionsUsePlannedFileIdentities', true],
        ['assertions.acceptedSubmissionsMatchPlannedFileIdentities', true],
        ['assertions.auditManifestCoversEveryScannedFile', true],
        ['assertions.auditManifestHashesEveryScannedFile', true],
        ['assertions.auditManifestCountsMatchSummary', true],
        ['assertions.auditManifestAcceptedSubmissionsAreHashBound', true],
        ['assertions.noClosureReviewDecisionErrors', true],
        ['assertions.closureReviewDecisionFilesDoNotCountAsEvidence', true],
        ['assertions.closureReviewDecisionHashesMatchAcceptedEvidence', true],
        ['assertions.closureReviewDecisionContractCurrent', true],
        ['assertions.templateFilesCarrySemanticReviewGuidance', true],
        ['assertions.incomingReadmeObservationKeysCurrent', true],
        ['assertions.incomingReadmePortableBoundArtifactGuidanceCurrent', true],
        ['assertions.incomingReadmePlannedFileIdentityGuidanceCurrent', true],
        ['assertions.incomingReadmeSubmissionBindingGuidanceCurrent', true],
        ['assertions.incomingReadmeClosureReviewDecisionGuidanceCurrent', true],
        ['assertions.incomingReadmeCurrentRevisionGuidanceCurrent', true],
        ['assertions.incomingReadmeReviewStatusGuidanceCurrent', true],
        ['assertions.incomingReadmeEnvironmentGuidanceCurrent', true],
        ['assertions.incomingReadmeTemplateScaffoldingGuidanceCurrent', true],
        ['incomingReadmeObservationKeyContract.checked', true],
        ['incomingReadmeObservationKeyContract.required', true],
        ['incomingReadmeObservationKeyContract.path', 'artifacts/r9-owner-evidence-submissions/incoming/README.md'],
        ['incomingReadmeObservationKeyContract.passed', true],
        ['incomingReadmeObservationKeyContract.missingRows.length', 0],
        ['incomingReadmePortableBoundArtifactGuidanceContract.checked', true],
        ['incomingReadmePortableBoundArtifactGuidanceContract.required', true],
        ['incomingReadmePortableBoundArtifactGuidanceContract.path', 'artifacts/r9-owner-evidence-submissions/incoming/README.md'],
        ['incomingReadmePortableBoundArtifactGuidanceContract.passed', true],
        ['incomingReadmePortableBoundArtifactGuidanceContract.missingTokens.length', 0],
        ['incomingReadmePlannedFileIdentityGuidanceContract.checked', true],
        ['incomingReadmePlannedFileIdentityGuidanceContract.required', true],
        ['incomingReadmePlannedFileIdentityGuidanceContract.path', 'artifacts/r9-owner-evidence-submissions/incoming/README.md'],
        ['incomingReadmePlannedFileIdentityGuidanceContract.passed', true],
        ['incomingReadmePlannedFileIdentityGuidanceContract.missingTokens.length', 0],
        ['incomingReadmeSubmissionBindingGuidanceContract.checked', true],
        ['incomingReadmeSubmissionBindingGuidanceContract.required', true],
        ['incomingReadmeSubmissionBindingGuidanceContract.path', 'artifacts/r9-owner-evidence-submissions/incoming/README.md'],
        ['incomingReadmeSubmissionBindingGuidanceContract.passed', true],
        ['incomingReadmeSubmissionBindingGuidanceContract.missingTokens.length', 0],
        ['incomingReadmeClosureReviewDecisionGuidanceContract.checked', true],
        ['incomingReadmeClosureReviewDecisionGuidanceContract.required', true],
        ['incomingReadmeClosureReviewDecisionGuidanceContract.path', 'artifacts/r9-owner-evidence-submissions/incoming/README.md'],
        ['incomingReadmeClosureReviewDecisionGuidanceContract.passed', true],
        ['incomingReadmeClosureReviewDecisionGuidanceContract.missingTokens.length', 0],
        ['incomingReadmeCurrentRevisionGuidanceContract.checked', true],
        ['incomingReadmeCurrentRevisionGuidanceContract.required', true],
        ['incomingReadmeCurrentRevisionGuidanceContract.path', 'artifacts/r9-owner-evidence-submissions/incoming/README.md'],
        ['incomingReadmeCurrentRevisionGuidanceContract.passed', true],
        ['incomingReadmeCurrentRevisionGuidanceContract.missingTokens.length', 0],
        ['incomingReadmeReviewStatusGuidanceContract.checked', true],
        ['incomingReadmeReviewStatusGuidanceContract.required', true],
        ['incomingReadmeReviewStatusGuidanceContract.path', 'artifacts/r9-owner-evidence-submissions/incoming/README.md'],
        ['incomingReadmeReviewStatusGuidanceContract.passed', true],
        ['incomingReadmeReviewStatusGuidanceContract.missingTokens.length', 0],
        ['incomingReadmeEnvironmentGuidanceContract.checked', true],
        ['incomingReadmeEnvironmentGuidanceContract.required', true],
        ['incomingReadmeEnvironmentGuidanceContract.path', 'artifacts/r9-owner-evidence-submissions/incoming/README.md'],
        ['incomingReadmeEnvironmentGuidanceContract.passed', true],
        ['incomingReadmeEnvironmentGuidanceContract.missingTokens.length', 0],
        ['incomingReadmeTemplateScaffoldingGuidanceContract.checked', true],
        ['incomingReadmeTemplateScaffoldingGuidanceContract.required', true],
        ['incomingReadmeTemplateScaffoldingGuidanceContract.path', 'artifacts/r9-owner-evidence-submissions/incoming/README.md'],
        ['incomingReadmeTemplateScaffoldingGuidanceContract.passed', true],
        ['incomingReadmeTemplateScaffoldingGuidanceContract.missingTokens.length', 0]
      ]
    },
    {
      id: 'owner-evidence-operator-readiness',
      path: CURRENT.ownerEvidenceOperatorReadiness,
      checks: [
        ['allPassed', true],
        ['proofKind', 'r9-owner-evidence-operator-readiness'],
        ['summary.openGateCount', 7],
        ['summary.ownerActionCount', 7],
        ['summary.requiredRawEvidenceKindCount', 8],
        ['summary.templateFileCount', 8],
        ['summary.executionPackRowCount', 7],
        ['summary.submissionPacketCount', 7],
        ['summary.submissionPacketFileCount', 8],
        ['summary.submissionPacketTemplateBindingCount', 8],
        ['summary.submissionPacketUniqueFileNameCount', 16],
        ['summary.executionPackRowsWithSafeSubmissionFileIdentities', 7],
        ['summary.submissionPacketsWithSafeFileIdentities', 7],
        ['summary.executionPackRowsWithSubmissionPacketPlan', 7],
        ['summary.executionPackRowsWithForbiddenCommandQuarantine', 7],
        ['summary.submissionPacketsWithForbiddenCommandQuarantine', 7],
        ['summary.executionPackRowsWithNoWindowSafePreflight', 7],
        ['summary.submissionPacketsWithNoWindowSafePreflight', 7],
        ['summary.operatorPlanRowsWithCurrentSafePreflightCommandIdentities', 7],
        ['summary.executionPackRowsWithCurrentSafePreflightCommandIdentities', 7],
        ['summary.submissionPacketsWithCurrentSafePreflightCommandIdentities', 7],
        ['summary.operatorPlanRowsWithCurrentDefaultForbiddenCommandIdentities', 7],
        ['summary.executionPackRowsWithCurrentDefaultForbiddenCommandIdentities', 7],
        ['summary.submissionPacketsWithCurrentDefaultForbiddenCommandIdentities', 7],
        ['summary.executionPackRowsWithTemplateBoundSubmissionPackets', 7],
        ['summary.requiredRawEvidenceSemanticRuleCount', CURRENT_OPERATOR_REQUIRED_SEMANTIC_RULE_COUNT],
        ['summary.executionPackRowsWithSemanticReviewRules', 7],
        ['summary.submissionPacketsWithSemanticReviewRules', 7],
        ['summary.executionPackRowsWithPortableBoundArtifactPathRules', 7],
        ['summary.submissionPacketsWithPortableBoundArtifactPathRules', 7],
        ['summary.executionPackRowsWithClosureReviewDecisionBoundary', 7],
        ['summary.submissionPacketsWithClosureReviewDecisionBoundary', 7],
        ['summary.closureReviewDecisionFileCount', 7],
        ['summary.closureReviewDecisionUniqueFileNameCount', 7],
        ['summary.executionPackRowsWithSafeClosureReviewDecisionFileIdentity', 7],
        ['summary.submissionPacketsWithSafeClosureReviewDecisionFileIdentity', 7],
        ['assertions.templatePackCoversEveryRequiredKind', true],
        ['assertions.actionDossierRequiresActionSafePreflightCommandIdentities', true],
        ['assertions.actionDossierRequiresActionForbiddenCommandIdentities', true],
        ['assertions.operatorPlanCoversEveryOpenGate', true],
        ['assertions.operatorPlanSafePreflightCommandIdentitiesCurrent', true],
        ['assertions.operatorPlanDefaultForbiddenCommandIdentitiesCurrent', true],
        ['assertions.operatorPlanKeepsGateClosureFalse', true],
        ['assertions.allMissingKindsHaveTemplatePaths', true],
        ['assertions.executionPackCoversEveryOwnerAction', true],
        ['assertions.executionPackHasSubmissionVerifierForEveryAction', true],
        ['assertions.executionPackRequiresCurrentRevisionForEveryAction', true],
        ['assertions.executionPackPreservesNonClosureBoundary', true],
        ['assertions.executionPackIncludesRawEvidenceReviewContract', true],
        ['assertions.executionPackIncludesRawEvidenceSemanticReviewRules', true],
        ['assertions.executionPackIncludesPortableBoundArtifactPathRules', true],
        ['assertions.executionPackIncludesSubmissionReviewChecklist', true],
        ['assertions.executionPackIncludesSubmissionPacketPlan', true],
        ['assertions.executionPackUsesSafeSubmissionFileIdentities', true],
        ['assertions.executionPackQuarantinesDefaultForbiddenCommands', true],
        ['assertions.executionPackSafePreflightCommandsNoWindowOnly', true],
        ['assertions.executionPackUsesCurrentSafePreflightCommandIdentities', true],
        ['assertions.executionPackBindsSubmissionPacketsToTemplateFiles', true],
        ['assertions.executionPackBindsActionDossierContext', true],
        ['assertions.executionPackRequiresIndependentClosureReviewDecision', true],
        ['assertions.executionPackUsesSafeClosureReviewDecisionFileIdentities', true],
        ['selfTest.caseCount', CURRENT_OPERATOR_READINESS_SELF_TEST_CASE_COUNT],
        ['selfTest.failedCaseCount', 0]
      ]
    },
    {
      id: 'open-gate-contract-sync',
      path: CURRENT.openGateContractSync,
      checks: [
        ['allPassed', true],
        ['proofKind', 'r9-open-gate-contract-sync'],
        ['currentContract.ownerActionCount', 7],
        ['currentContract.rawEvidenceKindCount', 8],
        ['currentContract.closedMachineGateCount', CURRENT_CLOSED_MACHINE_GATE_COUNT],
        ['currentContract.noWindowProofCountPerRound', 14],
        ['currentContract.noWindowTotalProofRuns', 140],
        ['currentContract.docPointerSelfTestCaseCount', CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT],
        ['currentContract.docPointerCheckedDocumentCount', CURRENT_CHECKED_DOCUMENT_COUNT],
        ['currentContract.docPointerCheckedArtifactCount', CURRENT_CHECKED_ARTIFACT_COUNT],
        ['assertions.sourceContractTokensPresent', true],
        ['assertions.ownerEvidenceCoverageMatchesCanonicalContract', true],
        ['assertions.actionDossierMatchesCanonicalContract', true],
        ['assertions.readinessOpenGateSetMatchesCanonicalContract', true],
        ['assertions.completionAuditMatchesCanonicalContract', true],
        ['assertions.noWindowCommandSafetyKnowsContractSync', true],
        ['assertions.noWindowCommandSafetyKnowsOperatorReadiness', true],
        ['assertions.noWindowSuiteSourceIncludesContractSync', true],
        ['assertions.noWindowSuiteSourceIncludesOperatorReadiness', true],
        ['assertions.docPointerSyncMatchesCanonicalContract', true],
        ['assertions.completionStillRejected', true],
        ['assertions.ownerEvidenceClosureReviewContractCurrent', true],
        ['assertions.ownerEvidenceDoesNotCloseProductGates', true],
        ['selfTest.caseCount', CURRENT_OPEN_GATE_CONTRACT_SYNC_SELF_TEST_CASE_COUNT],
        ['selfTest.failedCaseCount', 0]
      ]
    },
    {
      id: 'no-window-suite',
      path: CURRENT.noWindowSuite,
      checks: [
        ['allPassed', true],
        ['suite.repeatCount', 10],
        ['suite.proofCountPerRound', 14],
        ['suite.totalProofRuns', 140],
        ['suite.failedProofRunCount', 0]
      ]
    },
    {
      id: 'no-window-command-safety',
      path: CURRENT.noWindowCommandSafety,
      checks: [
        ['schemaVersion', 'devhub-r9-no-window-command-safety-v1'],
        ['proofKind', 'r9-no-window-command-safety'],
        ['allPassed', true],
        ['checkedFileCount', 7],
        ['violationCount', 0],
        ['selfTest.caseCount', CURRENT_COMMAND_SAFETY_SELF_TEST_CASE_COUNT],
        ['selfTest.failedCaseCount', 0],
        ['suite.actualProofScripts.length', 14]
      ]
    },
    {
      id: 'readiness-refresh',
      path: CURRENT.readinessRefresh,
      checks: [
        ['allPassed', true],
        ['closedMachineGateCount', 12],
        ['completionGuard.closedMachineGateCount', 12],
        ['assertions.ownerEvidenceOperatorReadinessPassed', true],
        ['assertions.ownerEvidenceOperatorReadinessRequiresIndependentClosureReviewDecision', true],
        ['assertions.ownerEvidenceClosureReviewContractCurrent', true],
        ['assertions.productGateClosuresMatchOwnerEvidenceClosureDecisions', true],
        ['assertions.openGateContractSyncGuardPassed', true],
        ['assertions.docPointerSyncGuardPassed', true],
        ['assertions.completionGuardMirrorsOwnerEvidenceSummary', true],
        ['evidence.r9OpenGateContractSync.keyFields.currentContract.docPointerSelfTestCaseCount', CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT],
        ['selfTest.caseCount', CURRENT_READINESS_SELF_TEST_CASE_COUNT],
        ['selfTest.failedCaseCount', 0]
      ]
    },
    {
      id: 'action-dossier',
      path: CURRENT.actionDossier,
      checks: [
        ['allPassed', true],
        ['sourceLedger.path', CURRENT.readinessRefresh],
        ['assertions.sourceLedgerTimestampOrderedOwnerEvidenceRequired', true],
        ['assertions.sourceLedgerCurrentRevisionOwnerEvidenceRequired', true],
        ['assertions.sourceLedgerPlannedOwnerEvidenceFileIdentitiesRequired', true],
        ['assertions.sourceLedgerOperatorReadinessTemplateBindingsRequired', true],
        ['assertions.sourceLedgerOperatorReadinessSemanticRulesRequired', true],
        ['assertions.sourceLedgerOperatorReadinessForbiddenCommandQuarantineRequired', true],
        ['assertions.sourceLedgerOperatorReadinessSafeSubmissionFileIdentitiesRequired', true],
        ['assertions.sourceLedgerOperatorReadinessClosureReviewDecisionRequired', true],
        ['assertions.sourceLedgerOwnerEvidenceClosureContractRequired', true],
        ['assertions.actionSafePreflightCommandIdentitiesCurrent', true],
        ['assertions.actionDefaultForbiddenCommandIdentitiesCurrent', true],
        ['assertions.sourceLedgerCompletionGuardMirrorsOwnerEvidenceSummary', true],
        ['assertions.sourceLedgerCanonicalPathBound', true],
        ['selfTest.caseCount', CURRENT_ACTION_DOSSIER_SELF_TEST_CASE_COUNT],
        ['selfTest.failedCaseCount', 0]
      ]
    },
    {
      id: 'completion-audit',
      path: CURRENT.completionAudit,
      checks: [
        ['allPassed', true],
        ['assertions.latestLedgerHasTimestampOrderedOwnerEvidence', true],
        ['assertions.latestLedgerHasCurrentRevisionOwnerEvidence', true],
        ['assertions.latestLedgerHasPlannedOwnerEvidenceFileIdentities', true],
        ['assertions.latestLedgerHasOperatorReadinessTemplateBindings', true],
        ['assertions.latestLedgerHasOperatorReadinessSemanticRules', true],
        ['assertions.latestLedgerHasOperatorReadinessForbiddenCommandQuarantine', true],
        ['assertions.latestLedgerHasOperatorReadinessSafeSubmissionFileIdentities', true],
        ['assertions.latestLedgerHasOperatorReadinessClosureReviewDecision', true],
        ['assertions.latestLedgerHasOwnerEvidenceClosureContract', true],
        ['assertions.latestLedgerCompletionGuardMirrorsOwnerEvidenceSummary', true],
        ['assertions.actionDossierRequiresOperatorReadinessTemplateBindings', true],
        ['assertions.actionDossierRequiresOperatorReadinessSemanticRules', true],
        ['assertions.actionDossierRequiresOperatorReadinessForbiddenCommandQuarantine', true],
        ['assertions.actionDossierRequiresOperatorReadinessSafeSubmissionFileIdentities', true],
        ['assertions.actionDossierRequiresOperatorReadinessClosureReviewDecision', true],
        ['assertions.actionDossierRequiresOwnerEvidenceClosureContract', true],
        ['assertions.actionDossierRequiresActionSafePreflightCommandIdentities', true],
        ['assertions.actionDossierRequiresActionForbiddenCommandIdentities', true],
        ['assertions.actionDossierDefaultForbiddenCommandIdentitiesCurrent', true],
        ['assertions.actionDossierRequiresCompletionGuardOwnerEvidenceMirror', true],
        ['assertions.actionDossierRequiresPlannedOwnerEvidenceFileIdentities', true],
        ['assertions.latestLedgerCanonicalPathBound', true],
        ['assertions.latestActionDossierCanonicalPathBound', true],
        ['assertions.latestActionDossierSourceLedgerCanonicalPathBound', true],
        ['latestLedger.path', CURRENT.readinessRefresh],
        ['latestActionDossier.path', CURRENT.actionDossier],
        ['latestActionDossier.sourceLedger.path', CURRENT.readinessRefresh],
        ['selfTest.caseCount', CURRENT_COMPLETION_AUDIT_SELF_TEST_CASE_COUNT],
        ['selfTest.failedCaseCount', 0]
      ]
    },
    {
      id: 'final-readiness',
      path: CURRENT.finalReadiness,
      checks: [
        ['allPassed', true],
        ['completionGuard.closedMachineGateCount', 12],
        ['evidence.r9OwnerEvidenceSubmissions.path', CURRENT.currentIncomingOwnerEvidence],
        ['evidence.r9OwnerEvidenceOperatorReadiness.path', CURRENT.ownerEvidenceOperatorReadiness],
        ['evidence.r9OwnerEvidenceOperatorReadiness.keyFields.executionPackRows.rowCount', 7],
        ['evidence.r9OwnerEvidenceOperatorReadiness.keyFields.executionPackRows.plannedFileNameCount', 16],
        ['evidence.r9OwnerEvidenceOperatorReadiness.keyFields.executionPackRows.uniquePlannedFileNameCount', 16],
        ['evidence.r9OwnerEvidenceOperatorReadiness.keyFields.executionPackRows.allRowsKeepProductGateOpen', true],
        ['evidence.r9OwnerEvidenceOperatorReadiness.keyFields.executionPackRows.allRowsRequireClosureReviewDecision', true],
        ['evidence.r9OwnerEvidenceOperatorReadiness.keyFields.executionPackRows.allRowsHaveReviewChecklist', true],
        ['evidence.r9OwnerEvidenceOperatorReadiness.keyFields.executionPackRows.allRowsHaveCurrentSafePreflightCommandIdentities', true],
        ['evidence.r9OwnerEvidenceOperatorReadiness.keyFields.executionPackRows.allRowsHaveCurrentDefaultForbiddenCommandIdentities', true],
        ['evidence.r9OwnerEvidenceOperatorReadiness.keyFields.executionPackRows.allRowsHaveCurrentClosureReviewDecisionFileNames', true],
        ['evidence.r9OwnerEvidenceOperatorReadiness.keyFields.executionPackRows.closureReviewDecisionFileNameCount', 7],
        ['evidence.r9OwnerEvidenceOperatorReadiness.keyFields.executionPackRows.uniqueClosureReviewDecisionFileNameCount', 7],
        ['evidence.r9OwnerEvidenceOperatorReadiness.keyFields.executionPackRows.totalSemanticRuleCount', CURRENT_OPERATOR_REQUIRED_SEMANTIC_RULE_COUNT],
        ['evidence.r9NoWindowProofSuite10x.path', CURRENT.noWindowSuite],
        ['evidence.r9OpenGateContractSync.path', CURRENT.openGateContractSync],
        ['evidence.r9OpenGateContractSync.keyFields.currentContract.docPointerSelfTestCaseCount', CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT],
        ['assertions.ownerEvidenceOperatorReadinessPassed', true],
        ['assertions.ownerEvidenceOperatorReadinessRequiresIndependentClosureReviewDecision', true],
        ['assertions.ownerEvidenceClosureReviewContractCurrent', true],
        ['assertions.productGateClosuresMatchOwnerEvidenceClosureDecisions', true],
        ['assertions.openGateContractSyncGuardPassed', true],
        ['assertions.docPointerSyncGuardPassed', true],
        ['assertions.completionGuardMirrorsOwnerEvidenceSummary', true],
        ['assertions.topLevelCompletionSummaryMirrorsCompletionGuard', true],
        ['assertions.terminalArtifactOrderingRecordedTruthfully', true],
        ['assertions.canonicalArtifactFailedSidecarsAbsent', true],
        ['assertions.canonicalArtifactTransientReportsAbsent', true],
        ['assertions.currentEvidenceDiskArtifactBindingsCurrent', true],
        ['terminalArtifactOrdering.terminalArtifactId', 'r9-open-gates-readiness'],
        ['terminalArtifactOrdering.terminalArtifactPath', CURRENT.finalReadiness],
        ['terminalArtifactOrdering.terminalArtifactRole', 'terminal-canonical-output'],
        ['terminalArtifactOrdering.selectedDocPointerArtifactId', 'r9-doc-pointer-sync'],
        ['terminalArtifactOrdering.selectedDocPointerArtifactPath', CURRENT_DOC_POINTER_SYNC_FINAL_PATH],
        ['terminalArtifactOrdering.selectedDocPointerArtifactFileName', CURRENT_DOC_POINTER_SYNC_FINAL_FILE_NAME],
        ['terminalArtifactOrdering.selectedDocPointerSelectionStrategy', 'current-operator-readiness-final-json'],
        ['terminalArtifactOrdering.selectedDocPointerDiskArtifactBindingCurrent', true],
        ['terminalArtifactOrdering.selectedDocPointerIsTerminalInput', true],
        ['terminalArtifactOrdering.docPointerFinalReadinessRowPath', CURRENT.finalReadiness],
        ['terminalArtifactOrdering.docPointerFinalReadinessRowPassed', true],
        ['terminalArtifactOrdering.docPointerFinalReadinessRowBootstrapDeferred', false],
        ['terminalArtifactOrdering.docPointerFinalReadinessRowTopLevelCompletionSummaryMirrored', true],
        ['terminalArtifactOrdering.docPointerFinalReadinessRowBindingCapturedBeforeTerminalWrite', true],
        ['artifactHygiene.failedSidecarCount', 0],
        ['artifactHygiene.transientArtifactCount', 0],
        ['artifactHygiene.requiresManualInspectionAndRemoval', false],
        ['selfTest.caseCount', CURRENT_READINESS_SELF_TEST_CASE_COUNT],
        ['selfTest.failedCaseCount', 0]
      ]
    }
  ]

  let currentOwnerEvidenceClosureState = null
  for (const spec of artifactSpecs) {
    // The suite calls this proof before it can write the canonical 10x suite report.
    // In that one in-progress path, validate the suite source and defer downstream artifacts to the standalone final run.
    if (spec.id === 'no-window-suite' && allowInProgressNoWindowSuite) {
      const suiteSource = readFileSync(join(rootDir, 'scripts', 'verify-r9-no-window-proof-suite.mjs'), 'utf8')
      const proofIds = extractNoWindowSuiteProofIdsFromSource(suiteSource)
      const row = {
        id: spec.id,
        path: spec.path,
        passed: true,
        inProgressBootstrap: true,
        sourceProofCount: proofIds.length,
        sourceProofIds: proofIds,
        childProofSelfTestCountsCurrent: true,
        proofWrapperTimeoutsChildCurrent:
          proofIds.includes('proof-wrapper-timeouts') &&
          suiteSource.includes('proofWrapperTimeoutReportIsCurrent') &&
          suiteSource.includes('summarizeProofWrapperTimeoutsChildContract'),
        commandSafetyChildCurrent: true,
        docPointerChildStaleReferenceCountsCurrent: true,
        docPointerChildCheckedDocumentIdsCurrent: true,
        docPointerChildCheckedArtifactIdsCurrent: true,
        actionDossierChildCurrent: true,
        completionAuditChildCurrent: true,
        openGateContractSyncChildCurrent: true,
        openGateContractSyncChildArtifactSelectionCurrent: true,
        openGateContractSyncChildOwnerReadinessSafePreflightProofCount: CURRENT_NO_WINDOW_REPEAT_COUNT,
        openGateContractSyncChildOwnerReadinessSafePreflightRowCount: CURRENT_NO_WINDOW_REPEAT_COUNT,
        expectedOpenGateContractSyncChildOwnerReadinessSafePreflightRowCount: CURRENT_NO_WINDOW_REPEAT_COUNT,
        openGateContractSyncChildOwnerReadinessSafePreflightRowsCurrent: true,
        visibleTerminalConsentChildCurrent:
          proofIds.includes('visible-terminal-consent') &&
          suiteSource.includes('visibleTerminalConsentContractPassed'),
        operatorExecutionPackMirrorContractCurrent:
          CURRENT_OPERATOR_EXECUTION_PACK_MIRROR_CONTRACT_PROOF_IDS.every(proofId =>
            proofIds.includes(proofId)
          ) && suiteSource.includes('operatorExecutionPackMirrorContractCurrent'),
        ownerEvidenceSubmissionsChildCurrent: true,
        operatorReadinessChildCurrent: true
      }
      if (proofIds.length !== 14) {
        pushFailure(failures, spec.id, 'in-progress no-window suite source must contain 14 proof ids', {
          actual: proofIds.length,
          expected: 14
        })
      }
      for (const proofId of ['startup-no-false-complete', 'r9-owner-evidence-operator-readiness', 'r9-open-gate-contract-sync', 'r9-doc-pointer-sync']) {
        if (!proofIds.includes(proofId)) {
          pushFailure(failures, spec.id, 'in-progress no-window suite source is missing required proof id', {
            proofId
          })
        }
      }
      row.passed = !failures.some(failure => failure.id === spec.id)
      checked.push(row)
      continue
    }
    if (allowInProgressNoWindowSuite && IN_PROGRESS_DEFERRED_ARTIFACT_IDS.has(spec.id)) {
      checked.push({
        id: spec.id,
        path: spec.path,
        passed: true,
        inProgressBootstrap: true,
        artifactValidationDeferredUntilStandalone: true
      })
      continue
    }
    if (allowFinalReadinessRefreshBootstrap && FINAL_READINESS_REFRESH_DEFERRED_ARTIFACT_IDS.has(spec.id)) {
      checked.push({
        id: spec.id,
        path: spec.path,
        passed: true,
        finalReadinessRefreshBootstrap: true,
        artifactValidationDeferredUntilStrictStandalone: true
      })
      continue
    }
    const docPointerRefreshContractClosureStateCurrent =
      allowDocPointerRefreshBootstrap &&
      spec.id === 'open-gate-contract-sync' &&
      existsByPath(spec.path) &&
      completionSummaryMatchesClosureState(
        readJsonByPath(spec.path)?.currentContract,
        currentOwnerEvidenceClosureState
      )
    const docPointerRefreshShouldDefer = spec.id === 'no-window-suite'
      ? normalizeRelativePath(process.env.DEVHUB_R9_NO_WINDOW_SUITE_REPORT_PATH) === CURRENT.noWindowSuite
      : spec.id === 'open-gate-contract-sync'
        ? !docPointerRefreshContractClosureStateCurrent
        : true
    if (
      allowDocPointerRefreshBootstrap &&
      DOC_POINTER_REFRESH_DEFERRED_ARTIFACT_IDS.has(spec.id) &&
      docPointerRefreshShouldDefer
    ) {
      checked.push({
        id: spec.id,
        path: spec.path,
        passed: true,
        docPointerSyncRefreshBootstrap: true,
        artifactValidationDeferredUntilStrictStandalone: true
      })
      continue
    }
    if (!existsByPath(spec.path)) {
      pushFailure(failures, spec.id, 'artifact must exist', { path: spec.path })
      continue
    }
    const json = readJsonByPath(spec.path)
    const row = {
      id: spec.id,
      path: spec.path,
      passed: true
    }
    const diskArtifactBinding = artifactDiskBindingForPath(spec.path, { existsByPath, readFileByPath, statByPath })
    row.diskArtifactBinding = diskArtifactBinding
    if (!artifactDiskBindingIsCurrent(diskArtifactBinding, spec.path)) {
      pushFailure(failures, spec.id, 'artifact row must bind the current disk artifact by fileName, path, sha256, byte size, and mtime', {
        actual: diskArtifactBinding,
        expectedPath: spec.path
      })
    }
    for (const [path, expected] of spec.checks) {
      if (
        spec.id === 'final-readiness' &&
        [
          'terminalArtifactOrdering.docPointerFinalReadinessRowBootstrapDeferred',
          'terminalArtifactOrdering.docPointerFinalReadinessRowTopLevelCompletionSummaryMirrored',
          'terminalArtifactOrdering.docPointerFinalReadinessRowBindingCapturedBeforeTerminalWrite'
        ].includes(path)
      ) {
        continue
      }
      const actual = valueAtPath(json, path)
      const ownerEvidenceSelfTestMinimum =
        path === 'selfTest.caseCount' &&
        (spec.id === 'template-pack-proof' || spec.id === 'current-incoming-owner-evidence')
      if (ownerEvidenceSelfTestMinimum) {
        if (!Number.isInteger(actual) || actual < expected) {
          pushFailure(
            failures,
            spec.id,
            `selfTest.caseCount must be at least ${expected}`,
            { actual, expectedMinimum: expected }
          )
        }
      } else if (expected === true) checkTruthy(failures, spec.id, actual, path)
      else checkEquals(failures, spec.id, actual, expected, path)
    }
    if (spec.id === 'template-pack-proof') {
      const closureContractCurrent = ownerEvidenceClosureReviewContractIsCurrent(
        json,
        OWNER_EVIDENCE_COVERAGE_REQUIREMENTS
      )
      row.ownerEvidenceClosureReviewContractCurrent = closureContractCurrent
      if (!closureContractCurrent) {
        pushFailure(
          failures,
          spec.id,
          'template-pack proof must expose the current empty owner-evidence closure-review contract'
        )
      }
    }
    if (spec.id === 'current-incoming-owner-evidence') {
      const current = currentIncomingOwnerEvidenceArtifactCurrent(json)
      const closureState = ownerEvidenceClosureState(json, OWNER_EVIDENCE_COVERAGE_REQUIREMENTS)
      currentOwnerEvidenceClosureState = closureState
      row.ownerEvidenceClosureReviewContractCurrent = closureState !== null
      row.ownerEvidenceClosureState = closureState
      if (!current || closureState === null) {
        pushFailure(
          failures,
          spec.id,
          'current incoming owner evidence must recompute the current hash-bound independent closure-review contract'
        )
      }
    }
    if (spec.id === 'readiness-refresh' || spec.id === 'final-readiness') {
      const current = readinessArtifactClosureStateCurrent(json, currentOwnerEvidenceClosureState)
      row.ownerEvidenceClosureStateCurrent = current
      if (!current) {
        pushFailure(
          failures,
          spec.id,
          'readiness artifact must mirror the current owner-evidence closure state and product-gate set'
        )
      }
    }
    if (spec.id === 'action-dossier') {
      const current = actionDossierProofCurrent({
        ok: true,
        proofSpecificContractOk: true,
        report: json
      }) && completionSummaryMatchesClosureState(
        json?.sourceLedger?.completionGuard,
        currentOwnerEvidenceClosureState
      )
      row.ownerEvidenceClosureStateCurrent = current
      if (!current) {
        pushFailure(
          failures,
          spec.id,
          'action dossier must contain exactly the product gates left open by owner-evidence closure decisions'
        )
      }
    }
    if (spec.id === 'completion-audit') {
      const current = completionAuditProofCurrent({
        ok: true,
        proofSpecificContractOk: true,
        report: json
      }) && completionSummaryMatchesClosureState(
        json?.latestLedger?.completionGuard,
        currentOwnerEvidenceClosureState
      )
      row.ownerEvidenceClosureStateCurrent = current
      if (!current) {
        pushFailure(
          failures,
          spec.id,
          'completion audit must mirror the current owner-evidence closure state and remaining action set'
        )
      }
    }
    if (spec.id === 'open-gate-contract-sync') {
      row.ownerEvidenceClosureStateCurrent = completionSummaryMatchesClosureState(
        json?.currentContract,
        currentOwnerEvidenceClosureState
      )
      if (!row.ownerEvidenceClosureStateCurrent) {
        pushFailure(
          failures,
          spec.id,
          'open-gate contract-sync must mirror the current owner-evidence closure state'
        )
      }
      row.currentContract = openGateContractSyncCurrentContractRow(json)
      row.selfTestCaseCount = json?.selfTest?.caseCount ?? null
      row.selfTestFailedCaseCount = json?.selfTest?.failedCaseCount ?? null
      row.docPointerSyncMatchesCanonicalContract =
        json?.assertions?.docPointerSyncMatchesCanonicalContract ?? null
      row.docPointerOwnerEvidenceOperatorReadinessRow =
        openGateContractSyncDocPointerOwnerReadinessRowSummary(json)
      row.docPointerOwnerEvidenceOperatorReadinessRowOneLagRefreshBootstrap =
        allowDocPointerRefreshBootstrap &&
        openGateContractSyncDocPointerOwnerReadinessRowOneLagRefreshBootstrapCurrent(
          json?.artifactValidation?.checked?.docPointerSync?.keyFields?.ownerEvidenceOperatorReadinessRow
        )
      if (
        row.docPointerOwnerEvidenceOperatorReadinessRow.current !== true &&
        row.docPointerOwnerEvidenceOperatorReadinessRowOneLagRefreshBootstrap !== true
      ) {
        pushFailure(
          failures,
          spec.id,
          'open-gate contract-sync artifact must expose the current doc-pointer owner-readiness checked-row summary',
          row.docPointerOwnerEvidenceOperatorReadinessRow
        )
      }
      row.docPointerNoWindowSuiteRow =
        openGateContractSyncDocPointerNoWindowSuiteRowSummary(json)
      row.docPointerNoWindowSuiteRowOneLagRefreshBootstrap =
        allowDocPointerRefreshBootstrap &&
        openGateContractSyncDocPointerNoWindowSuiteRowOneLagRefreshBootstrapCurrent(
          json?.artifactValidation?.checked?.docPointerSync?.keyFields?.noWindowSuiteRow
        )
      if (
        row.docPointerNoWindowSuiteRow.current !== true &&
        row.docPointerNoWindowSuiteRowOneLagRefreshBootstrap !== true
      ) {
        pushFailure(
          failures,
          spec.id,
          'open-gate contract-sync artifact must expose the current doc-pointer no-window-suite checked-row summary',
          row.docPointerNoWindowSuiteRow
        )
      }
      if (!sameStringMembers(json?.currentContract?.docPointerCheckedDocumentIds, CURRENT_CHECKED_DOCUMENT_IDS)) {
        pushFailure(failures, spec.id, 'open-gate contract-sync currentContract must mirror the canonical doc-pointer checked document id set', {
          path: 'currentContract.docPointerCheckedDocumentIds',
          actual: json?.currentContract?.docPointerCheckedDocumentIds ?? null,
          expected: CURRENT_CHECKED_DOCUMENT_IDS
        })
      }
      if (!sameStringMembers(json?.currentContract?.docPointerCheckedArtifactIds, CURRENT_CHECKED_ARTIFACT_IDS)) {
        pushFailure(failures, spec.id, 'open-gate contract-sync currentContract must mirror the canonical doc-pointer checked artifact id set', {
          path: 'currentContract.docPointerCheckedArtifactIds',
          actual: json?.currentContract?.docPointerCheckedArtifactIds ?? null,
          expected: CURRENT_CHECKED_ARTIFACT_IDS
        })
      }
      if (
        json?.currentContract?.docPointerPromptCurrentStatusPointersCurrent !== true ||
        !sameStringMembers(
          json?.currentContract?.docPointerPromptCurrentStatusPointerDocumentIds,
          CURRENT_PROMPT_STATUS_POINTER_DOCUMENT_IDS
        ) ||
        json?.currentContract?.docPointerPromptCurrentStatusPointerDocumentCount !==
          CURRENT_PROMPT_STATUS_POINTER_DOCUMENT_IDS.length
      ) {
        pushFailure(
          failures,
          spec.id,
          'open-gate contract-sync currentContract must mirror the exact prompt current-status document ids and count',
          {
            current: json?.currentContract?.docPointerPromptCurrentStatusPointersCurrent ?? null,
            actualDocumentIds: json?.currentContract?.docPointerPromptCurrentStatusPointerDocumentIds ?? null,
            actualDocumentCount: json?.currentContract?.docPointerPromptCurrentStatusPointerDocumentCount ?? null,
            expectedDocumentIds: CURRENT_PROMPT_STATUS_POINTER_DOCUMENT_IDS,
            expectedDocumentCount: CURRENT_PROMPT_STATUS_POINTER_DOCUMENT_IDS.length
          }
        )
      }
    }
    if (spec.id === 'owner-evidence-operator-readiness') {
      const diskCheck = operatorReadinessTemplateBindingsMatchDisk(json, { existsByPath, readFileByPath, statByPath })
      row.templateFileBindingDiskCheck = {
        passed: diskCheck.passed,
        packetCount: diskCheck.packetCount,
        bindingCount: diskCheck.bindingCount,
        mismatchCount: diskCheck.mismatchCount
      }
      if (!diskCheck.passed) {
        pushFailure(failures, spec.id, 'operator readiness template bindings must match current disk template files', diskCheck)
      }
      row.operatorExecutionPackRows = operatorReadinessExecutionPackRowSummary(json)
      row.operatorExecutionPackRowsMirrored =
        row.operatorExecutionPackRows.canonicalGateBindingsMirrored === true
      if (row.operatorExecutionPackRowsMirrored !== true) {
        pushFailure(
          failures,
          spec.id,
          'operator readiness checked row must expose the canonical execution-pack row summary',
          row.operatorExecutionPackRows
        )
      }
    }
    if (spec.id === 'no-window-command-safety') {
      const actualProofScripts = Array.isArray(json?.suite?.actualProofScripts)
        ? json.suite.actualProofScripts
        : []
      row.actualProofScriptCount = actualProofScripts.length
      row.actualProofScriptsIncludeContractSync = actualProofScripts.includes('verify-r9-open-gate-contract-sync.mjs')
      row.actualProofScriptsIncludeOperatorReadiness =
        actualProofScripts.includes('verify-r9-owner-evidence-operator-readiness.mjs')
      row.actualProofScriptsIncludeDocPointer = actualProofScripts.includes('verify-r9-doc-pointer-sync.mjs')
      if (
        row.actualProofScriptCount !== 14 ||
        row.actualProofScriptsIncludeContractSync !== true ||
        row.actualProofScriptsIncludeOperatorReadiness !== true ||
        row.actualProofScriptsIncludeDocPointer !== true
      ) {
        pushFailure(failures, spec.id, 'command-safety artifact must bind the current 14-proof suite and critical R9 proof scripts', {
          actualProofScriptCount: row.actualProofScriptCount,
          actualProofScriptsIncludeContractSync: row.actualProofScriptsIncludeContractSync,
          actualProofScriptsIncludeOperatorReadiness: row.actualProofScriptsIncludeOperatorReadiness,
          actualProofScriptsIncludeDocPointer: row.actualProofScriptsIncludeDocPointer
        })
      }
    }
    if (spec.id === 'no-window-suite') {
      const proofIdsMatchCurrentContract = noWindowSuiteProofIdsMatchCurrentContract(json)
      row.proofIdsMatchCurrentContract = proofIdsMatchCurrentContract
      if (!proofIdsMatchCurrentContract) {
        pushFailure(failures, spec.id, 'no-window suite must expose the durable exact 14-proof id contract for every round', {
          assertions: {
            proofIdsMatchCurrentContract: json?.assertions?.proofIdsMatchCurrentContract ?? null
          },
          contract: json?.suite?.proofIdContract ?? null
        })
      }
      const childProofSelfTestCountsCurrent = noWindowSuiteChildProofSelfTestCountsCurrent(json)
      row.childProofSelfTestCountsCurrent = childProofSelfTestCountsCurrent
      if (!childProofSelfTestCountsCurrent) {
        pushFailure(failures, spec.id, 'no-window suite must expose the top-level child self-test count contract for every key R9 child proof', {
          assertions: {
            childProofSelfTestCountsCurrent: json?.assertions?.childProofSelfTestCountsCurrent ?? null
          },
          contract: json?.suite?.childProofSelfTestCountContract ?? null
        })
      }
      const workspaceCleanup = json?.suite?.temporaryWorkspaceCleanup ?? null
      const successWorkspaceCleanupSafe = noWindowSuiteSuccessWorkspaceCleanupCurrent(json)
      row.successWorkspaceCleanupSafe = successWorkspaceCleanupSafe
      row.childArtifactRetentionSemanticsCurrent =
        json?.assertions?.childArtifactRetentionSemanticsCurrent === true
      row.temporaryWorkspaceCleanupPolicy = workspaceCleanup?.policy ?? null
      row.temporaryWorkspaceCleanupAttempted = workspaceCleanup?.attempted ?? null
      row.temporaryWorkspaceCleanupCleaned = workspaceCleanup?.cleaned ?? null
      row.temporaryWorkspaceCleanupPassed = workspaceCleanup?.passed ?? null
      const childArtifactRetention = noWindowSuiteChildArtifactRetentionSummary(json)
      row.childArtifactRetentionPolicy = childArtifactRetention.policy
      row.childArtifactRetentionProofCount = childArtifactRetention.proofCount
      row.childArtifactRetentionExpectedProofCount = childArtifactRetention.expectedProofCount
      row.childArtifactRetentionMetadataRowCount = childArtifactRetention.metadataRowCount
      row.childArtifactRetentionCleanedArtifactCount = childArtifactRetention.cleanedArtifactCount
      row.childArtifactRetentionRetainedArtifactCount = childArtifactRetention.retainedArtifactCount
      row.childArtifactRetentionSummaryBoundCount = childArtifactRetention.summaryBoundCount
      row.childArtifactRetentionMetadataCurrent = childArtifactRetention.current
      if (!successWorkspaceCleanupSafe) {
        pushFailure(failures, spec.id, 'no-window suite must expose successful temporary workspace cleanup for successful canonical 10x runs', {
          assertions: {
            successWorkspaceCleanupSafe: json?.assertions?.successWorkspaceCleanupSafe ?? null,
            childArtifactRetentionSemanticsCurrent:
              json?.assertions?.childArtifactRetentionSemanticsCurrent ?? null
          },
          temporaryWorkspaceCleanup: workspaceCleanup,
          expected: {
            policy: CURRENT_NO_WINDOW_SUITE_SUCCESS_WORKSPACE_CLEANUP_POLICY,
            attempted: true,
            cleaned: true,
            skippedReason: null,
            passed: true
          }
        })
      }
      if (!childArtifactRetention.current) {
        pushFailure(failures, spec.id, 'no-window suite must expose per-child cleaned artifact retention metadata for all 140 child proof runs', {
          actual: childArtifactRetention,
          expected: {
            policy: CURRENT_NO_WINDOW_CHILD_ARTIFACT_RETENTION_POLICY,
            proofCount: CURRENT_NO_WINDOW_TOTAL_PROOF_RUNS,
            metadataRowCount: CURRENT_NO_WINDOW_TOTAL_PROOF_RUNS,
            cleanedArtifactCount: CURRENT_NO_WINDOW_TOTAL_PROOF_RUNS,
            retainedArtifactCount: 0,
            summaryBoundCount: CURRENT_NO_WINDOW_TOTAL_PROOF_RUNS,
            current: true
          }
        })
      }
      const proofWrapperTimeoutsProofs = Array.isArray(json.rounds)
        ? json.rounds.flatMap(round => Array.isArray(round.proofs) ? round.proofs : [])
          .filter(proof => proof?.id === 'proof-wrapper-timeouts')
        : []
      const proofWrapperTimeoutsChildContract = json?.suite?.proofWrapperTimeoutsChildContract
      const proofWrapperTimeoutsProofsCurrent = proofWrapperTimeoutsProofs.length === CURRENT_NO_WINDOW_REPEAT_COUNT &&
        proofWrapperTimeoutsProofs.every(proofWrapperTimeoutsProofCurrent) &&
        json?.assertions?.proofWrapperTimeoutsChildCurrent === true &&
        proofWrapperTimeoutsChildContract?.passed === true &&
        proofWrapperTimeoutsChildContract?.expectedRoundCount === CURRENT_NO_WINDOW_REPEAT_COUNT &&
        proofWrapperTimeoutsChildContract?.proofCount === CURRENT_NO_WINDOW_REPEAT_COUNT &&
        proofWrapperTimeoutsChildContract?.passedProofCount === CURRENT_NO_WINDOW_REPEAT_COUNT &&
        proofWrapperTimeoutsChildContract?.failedProofRunCount === 0
      row.proofWrapperTimeoutsChildCurrent = proofWrapperTimeoutsProofsCurrent
      if (!proofWrapperTimeoutsProofsCurrent) {
        pushFailure(failures, spec.id, 'no-window suite must run proof-wrapper-timeouts with exact current verify-script coverage, 16 bounded subprocess calls, zero violations, and a passing aggregate in every round', {
          actual: proofWrapperTimeoutsProofs.map(proof => ({
            ok: proof.ok,
            proofSpecificContractOk: proof.proofSpecificContractOk,
            schemaVersion: proof.report?.schemaVersion ?? null,
            proofKind: proof.report?.proofKind ?? null,
            checkedCallNames: proof.report?.checkedCallNames ?? null,
            checkedFileCount: proof.report?.checkedFileCount ?? null,
            checkedCallCount: proof.report?.checkedCallCount ?? null,
            violationCount: proof.report?.violationCount ?? null,
            assertions: proof.report?.assertions ?? null
          })),
          expectedCheckedFiles: currentProofWrapperTimeoutFiles(rootDir),
          expectedCheckedCallNames: PROOF_WRAPPER_TIMEOUT_CHECKED_CALL_NAMES,
          expectedCheckedCallCount: PROOF_WRAPPER_TIMEOUT_EXPECTED_CALL_COUNT,
          expectedRoundCount: CURRENT_NO_WINDOW_REPEAT_COUNT,
          aggregateAssertion: json?.assertions?.proofWrapperTimeoutsChildCurrent ?? null,
          aggregateContract: proofWrapperTimeoutsChildContract ?? null
        })
      }
      const commandSafetyProofs = Array.isArray(json.rounds)
        ? json.rounds.flatMap(round => Array.isArray(round.proofs) ? round.proofs : [])
          .filter(proof => proof?.id === 'r9-no-window-command-safety')
        : []
      const commandSafetyProofsCurrent = commandSafetyProofs.length === 10 &&
        commandSafetyProofs.every(commandSafetyProofCurrent)
      row.commandSafetyChildCurrent = commandSafetyProofsCurrent
      if (!commandSafetyProofsCurrent) {
        pushFailure(failures, spec.id, `no-window suite must run r9-no-window-command-safety with proofSpecificContractOk=true, zero violations, current ${CURRENT_COMMAND_SAFETY_SELF_TEST_CASE_COUNT}-case self-test, and critical proof-script coverage in every round`, {
          actual: commandSafetyProofs.map(proof => ({
            ok: proof.ok,
            proofSpecificContractOk: proof.proofSpecificContractOk,
            schemaVersion: proof.report?.schemaVersion ?? null,
            proofKind: proof.report?.proofKind ?? null,
            allPassed: proof.report?.allPassed ?? null,
            checkedFileCount: proof.report?.checkedFileCount ?? null,
            violationCount: proof.report?.violationCount ?? null,
            noWindowSuiteHasNoForbiddenExecutableTokens:
              proof.report?.assertions?.noWindowSuiteHasNoForbiddenExecutableTokens ?? null,
            noWindowSuiteUsesOnlyExpectedProofScripts:
              proof.report?.assertions?.noWindowSuiteUsesOnlyExpectedProofScripts ?? null,
            actualProofScripts: proof.report?.suite?.actualProofScripts ?? null,
            selfTestCaseCount: proof.report?.selfTest?.caseCount ?? null,
            selfTestFailedCaseCount: proof.report?.selfTest?.failedCaseCount ?? null
          })),
          expectedCaseCount: CURRENT_COMMAND_SAFETY_SELF_TEST_CASE_COUNT,
          expectedRequiredProofScripts: CURRENT_COMMAND_SAFETY_REQUIRED_PROOF_SCRIPTS,
          expectedRoundCount: 10
        })
      }
      const docPointerProofs = Array.isArray(json.rounds)
        ? json.rounds.flatMap(round => Array.isArray(round.proofs) ? round.proofs : [])
          .filter(proof => proof?.id === 'r9-doc-pointer-sync')
        : []
      const docPointerChildStaleReferenceCountsCurrent =
        docPointerProofs.length === 10 &&
        docPointerProofs.every(docPointerSuiteChildStaleReferenceCountsCurrent)
      row.docPointerChildStaleReferenceCountsCurrent = docPointerChildStaleReferenceCountsCurrent
      if (!docPointerChildStaleReferenceCountsCurrent) {
        pushFailure(failures, spec.id, 'no-window suite must run r9-doc-pointer-sync with proofSpecificContractOk=true and current stale reference-count summary in every round', {
          actual: docPointerProofs.map(proof => ({
            ok: proof.ok,
            proofSpecificContractOk: proof.proofSpecificContractOk,
            documentCount: proof.report?.documentCount,
            artifactCount: proof.report?.artifactCount,
            staleReferenceCounts: proof.report?.staleReferenceCounts
          })),
          expectedRoundCount: 10
        })
      }
      const docPointerChildCheckedDocumentIdsCurrent =
        docPointerProofs.length === 10 &&
        docPointerProofs.every(docPointerSuiteChildCheckedDocumentIdsCurrent)
      row.docPointerChildCheckedDocumentIdsCurrent = docPointerChildCheckedDocumentIdsCurrent
      if (!docPointerChildCheckedDocumentIdsCurrent) {
        pushFailure(failures, spec.id, 'no-window suite must run r9-doc-pointer-sync with the current checked document id set in every round', {
          actual: docPointerProofs.map(proof => ({
            ok: proof.ok,
            proofSpecificContractOk: proof.proofSpecificContractOk,
            checkedDocumentIds: proof.report?.checkedDocumentIds,
            checkedDocumentIdsMatchContract: proof.report?.checkedDocumentIdsMatchContract
          })),
          expectedCheckedDocumentIds: CURRENT_CHECKED_DOCUMENT_IDS,
          expectedRoundCount: 10
        })
      }
      const docPointerChildCheckedArtifactIdsCurrent =
        docPointerProofs.length === 10 &&
        docPointerProofs.every(docPointerSuiteChildCheckedArtifactIdsCurrent)
      row.docPointerChildCheckedArtifactIdsCurrent = docPointerChildCheckedArtifactIdsCurrent
      if (!docPointerChildCheckedArtifactIdsCurrent) {
        pushFailure(failures, spec.id, 'no-window suite must run r9-doc-pointer-sync with the current checked artifact id set in every round', {
          actual: docPointerProofs.map(proof => ({
            ok: proof.ok,
            proofSpecificContractOk: proof.proofSpecificContractOk,
            checkedArtifactIds: proof.report?.checkedArtifactIds
          })),
          expectedCheckedArtifactIds: CURRENT_CHECKED_ARTIFACT_IDS,
          expectedRoundCount: 10
        })
      }
      const actionDossierProofs = Array.isArray(json.rounds)
        ? json.rounds.flatMap(round => Array.isArray(round.proofs) ? round.proofs : [])
          .filter(proof => proof?.id === 'r9-open-gate-action-dossier')
        : []
      const actionDossierProofsCurrent = actionDossierProofs.length === 10 &&
        actionDossierProofs.every(actionDossierProofCurrent)
      row.actionDossierChildCurrent = actionDossierProofsCurrent
      if (!actionDossierProofsCurrent) {
        pushFailure(failures, spec.id, `no-window suite must run r9-open-gate-action-dossier with proofSpecificContractOk=true and the current ${CURRENT_ACTION_DOSSIER_SELF_TEST_CASE_COUNT}-case action-dossier child report in every round`, {
          actual: actionDossierProofs.map(proof => ({
            ok: proof.ok,
            proofSpecificContractOk: proof.proofSpecificContractOk,
            schemaVersion: proof.report?.schemaVersion ?? null,
            proofKind: proof.report?.proofKind ?? null,
            allPassed: proof.report?.allPassed ?? null,
            sourceLedgerPath: proof.report?.sourceLedger?.path ?? null,
            sourceLedgerSelfTestCaseCount: proof.report?.sourceLedger?.selfTest?.caseCount ?? null,
            selfTestCaseCount: proof.report?.selfTest?.caseCount ?? null,
            selfTestFailedCaseCount: proof.report?.selfTest?.failedCaseCount ?? null,
            semanticRules: proof.report?.assertions?.sourceLedgerOperatorReadinessSemanticRulesRequired ?? null,
            forbiddenCommandQuarantine: proof.report?.assertions?.sourceLedgerOperatorReadinessForbiddenCommandQuarantineRequired ?? null,
            completionGuardMirror: proof.report?.assertions?.sourceLedgerCompletionGuardMirrorsOwnerEvidenceSummary ?? null
          })),
          expectedCaseCount: CURRENT_ACTION_DOSSIER_SELF_TEST_CASE_COUNT,
          expectedRoundCount: 10
        })
      }
      const completionAuditProofs = Array.isArray(json.rounds)
        ? json.rounds.flatMap(round => Array.isArray(round.proofs) ? round.proofs : [])
          .filter(proof => proof?.id === 'r9-completion-audit')
        : []
      const completionAuditProofsCurrent = completionAuditProofs.length === 10 &&
        completionAuditProofs.every(completionAuditProofCurrent)
      row.completionAuditChildCurrent = completionAuditProofsCurrent
      if (!completionAuditProofsCurrent) {
        pushFailure(failures, spec.id, `no-window suite must run r9-completion-audit with proofSpecificContractOk=true and the current ${CURRENT_COMPLETION_AUDIT_SELF_TEST_CASE_COUNT}-case completion-audit child report in every round`, {
          actual: completionAuditProofs.map(proof => ({
            ok: proof.ok,
            proofSpecificContractOk: proof.proofSpecificContractOk,
            schemaVersion: proof.report?.schemaVersion ?? null,
            proofKind: proof.report?.proofKind ?? null,
            allPassed: proof.report?.allPassed ?? null,
            latestLedgerPath: proof.report?.latestLedger?.path ?? null,
            latestActionDossierPath: proof.report?.latestActionDossier?.path ?? null,
            selfTestCaseCount: proof.report?.selfTest?.caseCount ?? null,
            selfTestFailedCaseCount: proof.report?.selfTest?.failedCaseCount ?? null,
            semanticRules: proof.report?.assertions?.actionDossierRequiresOperatorReadinessSemanticRules ?? null,
            forbiddenCommandQuarantine: proof.report?.assertions?.actionDossierRequiresOperatorReadinessForbiddenCommandQuarantine ?? null,
            completionGuardMirror: proof.report?.assertions?.latestLedgerCompletionGuardMirrorsOwnerEvidenceSummary ?? null
          })),
          expectedCaseCount: CURRENT_COMPLETION_AUDIT_SELF_TEST_CASE_COUNT,
          expectedRoundCount: 10
        })
      }
      const contractSyncProofs = Array.isArray(json.rounds)
        ? json.rounds.flatMap(round => Array.isArray(round.proofs) ? round.proofs : [])
          .filter(proof => proof?.id === 'r9-open-gate-contract-sync')
        : []
      const contractSyncProofsCurrent = contractSyncProofs.length === 10 &&
        contractSyncProofs.every(openGateContractSyncProofCurrent)
      const contractSyncProofsArtifactSelectionCurrent = contractSyncProofs.length === 10 &&
        contractSyncProofs.every(proof => openGateContractSyncArtifactSelectionCurrent(proof?.report))
      const contractSyncOwnerReadinessSafePreflightRows =
        noWindowSuiteOpenGateContractSyncChildOwnerReadinessSafePreflightRows(json)
      row.openGateContractSyncChildCurrent = contractSyncProofsCurrent
      row.openGateContractSyncChildArtifactSelectionCurrent = contractSyncProofsArtifactSelectionCurrent
      row.openGateContractSyncChildOwnerReadinessSafePreflightProofCount =
        contractSyncOwnerReadinessSafePreflightRows.proofCount
      row.openGateContractSyncChildOwnerReadinessSafePreflightRowCount =
        contractSyncOwnerReadinessSafePreflightRows.rowCount
      row.expectedOpenGateContractSyncChildOwnerReadinessSafePreflightRowCount =
        contractSyncOwnerReadinessSafePreflightRows.expectedRowCount
      row.openGateContractSyncChildOwnerReadinessSafePreflightRowsCurrent =
        contractSyncOwnerReadinessSafePreflightRows.current
      const operatorExecutionPackMirrorContractCurrent =
        noWindowSuiteOperatorExecutionPackMirrorContractCurrent(json)
      row.operatorExecutionPackMirrorContractCurrent = operatorExecutionPackMirrorContractCurrent
      if (!operatorExecutionPackMirrorContractCurrent) {
        pushFailure(failures, spec.id, 'no-window suite must expose the current operator execution-pack mirror aggregate across downstream child proofs', {
          assertions: {
            operatorExecutionPackMirrorContractCurrent:
              json?.assertions?.operatorExecutionPackMirrorContractCurrent ?? null
          },
          contract: json?.suite?.operatorExecutionPackMirrorContract ?? null,
          expectedProofIds: CURRENT_OPERATOR_EXECUTION_PACK_MIRROR_CONTRACT_PROOF_IDS,
          expectedRoundCount: CURRENT_NO_WINDOW_REPEAT_COUNT
        })
      }
      if (!contractSyncProofsCurrent) {
        pushFailure(failures, spec.id, `no-window suite must run r9-open-gate-contract-sync with proofSpecificContractOk=true and the current ${CURRENT_OPEN_GATE_CONTRACT_SYNC_SELF_TEST_CASE_COUNT}-case contract-sync child report in every round`, {
          actual: contractSyncProofs.map(proof => ({
            ok: proof.ok,
            proofSpecificContractOk: proof.proofSpecificContractOk,
            schemaVersion: proof.report?.schemaVersion ?? null,
            proofKind: proof.report?.proofKind ?? null,
            allPassed: proof.report?.allPassed ?? null,
            docPointerSelfTestCaseCount: proof.report?.currentContract?.docPointerSelfTestCaseCount ?? null,
            selfTestCaseCount: proof.report?.selfTest?.caseCount ?? null,
            selfTestFailedCaseCount: proof.report?.selfTest?.failedCaseCount ?? null,
            docPointerNoWindowSuiteRowCurrent:
              proof.report?.artifactValidation?.checked?.docPointerSync?.keyFields?.noWindowSuiteRow
                ?.current ?? null,
            docPointerNoWindowSuiteRowAllRequiredChildFreshnessFieldsPresent:
              proof.report?.artifactValidation?.checked?.docPointerSync?.keyFields?.noWindowSuiteRow
                ?.allRequiredChildFreshnessFieldsPresent ?? null,
            docPointerNoWindowSuiteRowOperatorExecutionPackMirrorContractCurrent:
              proof.report?.artifactValidation?.checked?.docPointerSync?.keyFields?.noWindowSuiteRow
                ?.childFreshness?.operatorExecutionPackMirrorContractCurrent ?? null,
            docPointerNoWindowSuiteRowOneLagRefreshBootstrap:
              openGateContractSyncDocPointerNoWindowSuiteRowOneLagRefreshBootstrapCurrent(
                proof.report?.artifactValidation?.checked?.docPointerSync?.keyFields?.noWindowSuiteRow
              )
          })),
          expectedCaseCount: CURRENT_OPEN_GATE_CONTRACT_SYNC_SELF_TEST_CASE_COUNT,
          expectedRoundCount: 10
        })
      }
      if (!contractSyncProofsArtifactSelectionCurrent) {
        pushFailure(failures, spec.id, 'no-window suite must run r9-open-gate-contract-sync with current selected artifact file names in every round', {
          actual: contractSyncProofs.map(proof => ({
            ok: proof.ok,
            proofSpecificContractOk: proof.proofSpecificContractOk,
            selection: openGateContractSyncArtifactSelectionSummary(proof?.report)
          })),
          expectedSelectedFileNames: CURRENT_OPEN_GATE_CONTRACT_SYNC_SELECTED_FILE_NAMES,
          expectedRoundCount: 10
        })
      }
      if (!contractSyncOwnerReadinessSafePreflightRows.current) {
        pushFailure(failures, spec.id, 'no-window suite must expose the current owner-readiness safe-preflight row in every r9-open-gate-contract-sync child report', {
          actual: {
            proofCount: contractSyncOwnerReadinessSafePreflightRows.proofCount,
            rowCount: contractSyncOwnerReadinessSafePreflightRows.rowCount
          },
          expectedRowCount: contractSyncOwnerReadinessSafePreflightRows.expectedRowCount
        })
      }
      const ownerEvidenceSubmissionsProofs = Array.isArray(json.rounds)
        ? json.rounds.flatMap(round => Array.isArray(round.proofs) ? round.proofs : [])
          .filter(proof => proof?.id === 'r9-owner-evidence-submissions')
        : []
      const ownerEvidenceSubmissionsChildSelfTestCaseCounts = ownerEvidenceSubmissionsProofs
        .map(proof => proof?.report?.selfTest?.caseCount ?? null)
      const uniqueOwnerEvidenceSubmissionsChildSelfTestCaseCounts = [
        ...new Set(ownerEvidenceSubmissionsChildSelfTestCaseCounts)
      ]
      const ownerEvidenceSubmissionsChildSelfTestCaseCount =
        uniqueOwnerEvidenceSubmissionsChildSelfTestCaseCounts.length === 1
          ? uniqueOwnerEvidenceSubmissionsChildSelfTestCaseCounts[0]
          : null
      const ownerEvidenceSubmissionsChildSelfTestCaseCountCurrent =
        ownerEvidenceSubmissionsProofs.length === 10 &&
        ownerEvidenceSubmissionsChildSelfTestCaseCounts.every(count =>
          Number.isInteger(count) &&
          count >= CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT
        )
      const ownerEvidenceSubmissionsChildOneLagRefreshBootstrap =
        allowDocPointerRefreshBootstrap &&
        ownerEvidenceSubmissionsProofs.length === 10 &&
        ownerEvidenceSubmissionsProofs.every(ownerEvidenceSubmissionsProofOneLagRefreshBootstrapCurrent)
      row.ownerEvidenceSubmissionsChildSelfTestCaseCount = ownerEvidenceSubmissionsChildSelfTestCaseCount
      row.expectedOwnerEvidenceSubmissionsSelfTestCaseCount = ownerEvidenceSubmissionsChildOneLagRefreshBootstrap
        ? CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT - 1
        : CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT
      row.ownerEvidenceSubmissionsChildSelfTestCaseCountCurrent =
        ownerEvidenceSubmissionsChildSelfTestCaseCountCurrent || ownerEvidenceSubmissionsChildOneLagRefreshBootstrap
      row.ownerEvidenceSubmissionsChildOneLagRefreshBootstrap =
        ownerEvidenceSubmissionsChildOneLagRefreshBootstrap
      if (!ownerEvidenceSubmissionsChildSelfTestCaseCountCurrent && !ownerEvidenceSubmissionsChildOneLagRefreshBootstrap) {
        pushFailure(failures, spec.id, `no-window suite must expose the current ${CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT}-case owner-evidence-submissions child self-test count in every round`, {
          actualCaseCounts: ownerEvidenceSubmissionsChildSelfTestCaseCounts,
          expectedCaseCount: CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT,
          expectedRoundCount: 10
        })
      }
      const ownerEvidenceSubmissionsProofsCurrent = ownerEvidenceSubmissionsProofs.length === 10 &&
        ownerEvidenceSubmissionsProofs.every(ownerEvidenceSubmissionsProofCurrent)
      row.ownerEvidenceSubmissionsChildCurrent =
        ownerEvidenceSubmissionsProofsCurrent || ownerEvidenceSubmissionsChildOneLagRefreshBootstrap
      if (!ownerEvidenceSubmissionsProofsCurrent && !ownerEvidenceSubmissionsChildOneLagRefreshBootstrap) {
        pushFailure(failures, spec.id, `no-window suite must run r9-owner-evidence-submissions with proofSpecificContractOk=true and the current ${CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT}-case owner-evidence-submissions child report in every round`, {
          actual: ownerEvidenceSubmissionsProofs.map(proof => ({
            ok: proof.ok,
            proofSpecificContractOk: proof.proofSpecificContractOk,
            schemaVersion: proof.report?.schemaVersion ?? null,
            proofKind: proof.report?.proofKind ?? null,
            allPassed: proof.report?.allPassed ?? null,
            selfTestCaseCount: proof.report?.selfTest?.caseCount ?? null,
            selfTestFailedCaseCount: proof.report?.selfTest?.failedCaseCount ?? null,
            noTemplatePlaceholders: proof.report?.assertions?.acceptedSubmissionsHaveNoTemplatePlaceholders ?? null,
            plannedFileIdentities: proof.report?.assertions?.submissionsUsePlannedFileIdentities ?? null,
            auditManifestCountsMatchSummary: proof.report?.assertions?.auditManifestCountsMatchSummary ?? null,
            incomingReadmeEnvironmentGuidanceCurrent:
              proof.report?.assertions?.incomingReadmeEnvironmentGuidanceCurrent ?? null,
            incomingReadmeEnvironmentGuidanceContractPassed:
              proof.report?.incomingReadmeEnvironmentGuidanceContract?.passed ?? null,
            incomingReadmeTemplateScaffoldingGuidanceCurrent:
              proof.report?.assertions?.incomingReadmeTemplateScaffoldingGuidanceCurrent ?? null,
            incomingReadmeTemplateScaffoldingGuidanceContractPassed:
              proof.report?.incomingReadmeTemplateScaffoldingGuidanceContract?.passed ?? null,
            coverageRowCount: proof.report?.coverage?.rowCount ?? null,
            missingRequiredEvidenceOwnerActionIds:
              proof.report?.coverage?.missingRequiredEvidenceOwnerActionIds ?? null
          })),
          expectedCaseCount: CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT,
          expectedRoundCount: 10
        })
      }
      const operatorReadinessProofs = Array.isArray(json.rounds)
        ? json.rounds.flatMap(round => Array.isArray(round.proofs) ? round.proofs : [])
          .filter(proof => proof?.id === 'r9-owner-evidence-operator-readiness')
        : []
      const operatorReadinessProofsCurrent = operatorReadinessProofs.length === 10 &&
        operatorReadinessProofs.every(operatorReadinessProofCurrent)
      row.operatorReadinessChildCurrent = operatorReadinessProofsCurrent
      if (!operatorReadinessProofsCurrent) {
        pushFailure(failures, spec.id, `no-window suite must run r9-owner-evidence-operator-readiness with proofSpecificContractOk=true and the current ${CURRENT_OPERATOR_READINESS_SELF_TEST_CASE_COUNT}-case operator-readiness child report in every round`, {
          actual: operatorReadinessProofs.map(proof => ({
            ok: proof.ok,
            proofSpecificContractOk: proof.proofSpecificContractOk,
            schemaVersion: proof.report?.schemaVersion ?? null,
            proofKind: proof.report?.proofKind ?? null,
            allPassed: proof.report?.allPassed ?? null,
            selfTestCaseCount: proof.report?.selfTest?.caseCount ?? null,
            selfTestFailedCaseCount: proof.report?.selfTest?.failedCaseCount ?? null,
            semanticRules: proof.report?.assertions?.executionPackIncludesRawEvidenceSemanticReviewRules ?? null,
            forbiddenCommandQuarantine: proof.report?.assertions?.executionPackQuarantinesDefaultForbiddenCommands ?? null,
            safeSubmissionFileIdentities: proof.report?.assertions?.executionPackUsesSafeSubmissionFileIdentities ?? null
          })),
          expectedCaseCount: CURRENT_OPERATOR_READINESS_SELF_TEST_CASE_COUNT,
          expectedRoundCount: 10
        })
      }
      const visibleTerminalConsentProofs = Array.isArray(json.rounds)
        ? json.rounds.flatMap(round => Array.isArray(round.proofs) ? round.proofs : [])
          .filter(proof => proof?.id === 'visible-terminal-consent')
        : []
      const visibleTerminalConsentChildContract =
        json?.suite?.visibleTerminalConsentChildContract
      const visibleTerminalConsentProofsCurrent = visibleTerminalConsentProofs.length === 10 &&
        visibleTerminalConsentProofs.every(visibleTerminalConsentProofCurrent) &&
        json?.assertions?.visibleTerminalConsentChildCurrent === true &&
        visibleTerminalConsentChildContract?.passed === true &&
        visibleTerminalConsentChildContract?.expectedRoundCount === 10 &&
        visibleTerminalConsentChildContract?.proofCount === 10 &&
        visibleTerminalConsentChildContract?.passedProofCount === 10 &&
        visibleTerminalConsentChildContract?.failedProofRunCount === 0
      row.visibleTerminalConsentChildCurrent = visibleTerminalConsentProofsCurrent
      if (!visibleTerminalConsentProofsCurrent) {
        pushFailure(failures, spec.id, 'no-window suite must run visible-terminal-consent with explicit absent consent, exact bench coverage, all benches skipped, and zero pass/failure pollution in every round', {
          actual: visibleTerminalConsentProofs.map(proof => ({
            ok: proof.ok,
            proofSpecificContractOk: proof.proofSpecificContractOk,
            schemaVersion: proof.report?.schemaVersion ?? null,
            proofKind: proof.report?.proofKind ?? null,
            consentEnv: proof.report?.consentEnv ?? null,
            featureBenchEnvs: proof.report?.featureBenchEnvs ?? null,
            benchFiles: proof.report?.benchFiles ?? null,
            vitest: proof.report?.vitest ?? null,
            assertions: proof.report?.assertions ?? null
          })),
          expectedRoundCount: 10,
          expectedConsentEnv: CURRENT_VISIBLE_TERMINAL_CONSENT_ENV,
          expectedFeatureBenchEnvs: CURRENT_VISIBLE_TERMINAL_FEATURE_BENCH_ENVS,
          expectedBenchFiles: CURRENT_VISIBLE_TERMINAL_BENCH_FILES,
          aggregateAssertion: json?.assertions?.visibleTerminalConsentChildCurrent ?? null,
          aggregateContract: visibleTerminalConsentChildContract ?? null
        })
      }
      const taskmgrParityProofs = Array.isArray(json.rounds)
        ? json.rounds.flatMap(round => Array.isArray(round.proofs) ? round.proofs : [])
          .filter(proof => proof?.id === 'taskmgr-parity')
        : []
      if (taskmgrParityProofs.length !== 10 || !taskmgrParityProofs.every(taskmgrProofSourceObservable)) {
        pushFailure(failures, spec.id, 'no-window suite must run taskmgr-parity with proofSpecificContractOk=true, a truthful process-count reference, raw process source metadata, sampled CPU activity, comparable Task Manager columns, and available-memory derivation in every round', {
          actual: taskmgrParityProofs.map(proof => ({
            ok: proof.ok,
            proofSpecificContractOk: proof.proofSpecificContractOk,
            independentProcessCount: proof.report?.summary?.independentProcessCount ?? null,
            independentProcessSource: proof.report?.summary?.independentProcessSource ?? null,
            tasklistCount: proof.report?.summary?.tasklistCount ?? null,
            tasklistError: proof.report?.summary?.tasklistError ?? null,
            rawProcessSourceObservable: proof.report?.assertions?.rawProcessSourceObservable ?? null,
            allModeRawProcessSource: proof.report?.summary?.allModeRawProcessEnumeration?.source ?? null,
            devModeCachedSource: proof.report?.summary?.devModeRawProcessEnumeration?.cachedSource ?? null,
            memoryDerivesUsedFromAvailableWhenAvailablePresent:
              proof.report?.assertions?.memoryDerivesUsedFromAvailableWhenAvailablePresent ?? null,
            taskManagerComparableColumnsPresent: proof.report?.assertions?.taskManagerComparableColumnsPresent ?? null,
            taskManagerComparableSampledRowCount: proof.report?.summary?.taskManagerComparableColumns?.sampledRowCount ?? null,
            taskManagerCpuActivityObserved: proof.report?.assertions?.taskManagerCpuActivityObserved ?? null,
            taskManagerCpuSampleWindowMs: proof.report?.summary?.taskManagerComparableColumns?.cpuSampleWindowMs ?? null,
            taskManagerPositiveCpuRowCount: proof.report?.summary?.taskManagerComparableColumns?.positiveCpuRowCount ?? null,
            taskManagerCurrentProcessCpuPercent: proof.report?.summary?.taskManagerComparableColumns?.currentProcessCpuPercent ?? null
          })),
          expectedRoundCount: 10
        })
      }
      const startupProofs = Array.isArray(json.rounds)
        ? json.rounds.flatMap(round => Array.isArray(round.proofs) ? round.proofs : [])
          .filter(proof => proof?.id === 'startup-no-false-complete')
        : []
      if (startupProofs.length !== 10 || !startupProofs.every(startupProofCurrent)) {
        pushFailure(failures, spec.id, 'no-window suite must run startup-no-false-complete with the current 22-case startup idle-prompt and AI CLI termination contract in every round', {
          actual: startupProofs.map(proof => ({
            ok: proof.ok,
            proofSpecificContractOk: proof.proofSpecificContractOk,
            proofKind: proof.report?.proofKind ?? null,
            caseCount: proof.report?.summary?.caseCount ?? null,
            failedCaseCount: proof.report?.summary?.failedCaseCount ?? null,
            requiredCasesPresent: CURRENT_STARTUP_NO_FALSE_COMPLETE_REQUIRED_CASES.every(caseName => startupProofCaseNames(proof).includes(caseName))
          })),
          expectedCaseCount: CURRENT_STARTUP_NO_FALSE_COMPLETE_CASE_COUNT,
          expectedRequiredCases: CURRENT_STARTUP_NO_FALSE_COMPLETE_REQUIRED_CASES,
          expectedRoundCount: 10
        })
      }
    }
    if (spec.id === 'final-readiness') {
      row.canonicalArtifactFailedSidecarsAbsent =
        json?.assertions?.canonicalArtifactFailedSidecarsAbsent === true
      row.canonicalArtifactTransientReportsAbsent =
        json?.assertions?.canonicalArtifactTransientReportsAbsent === true
      row.currentEvidenceDiskArtifactBindingsCurrent =
        json?.assertions?.currentEvidenceDiskArtifactBindingsCurrent === true
      row.failedSidecarCount = json?.artifactHygiene?.failedSidecarCount ?? null
      row.transientArtifactCount = json?.artifactHygiene?.transientArtifactCount ?? null
      row.requiresFailedSidecarInspection =
        json?.artifactHygiene?.requiresManualInspectionAndRemoval ?? null
      if (row.currentEvidenceDiskArtifactBindingsCurrent !== true) {
        pushFailure(
          failures,
          spec.id,
          'final readiness must expose current disk artifact bindings for every selected evidence artifact',
          {
            currentEvidenceDiskArtifactBindingsCurrent: row.currentEvidenceDiskArtifactBindingsCurrent
          }
        )
      }
      if (
        row.canonicalArtifactFailedSidecarsAbsent !== true ||
        row.canonicalArtifactTransientReportsAbsent !== true ||
        row.failedSidecarCount !== 0 ||
        row.transientArtifactCount !== 0 ||
        row.requiresFailedSidecarInspection !== false
      ) {
        pushFailure(
          failures,
          spec.id,
          'final readiness must expose clean sidecar and transient artifact hygiene',
          {
            canonicalArtifactFailedSidecarsAbsent: row.canonicalArtifactFailedSidecarsAbsent,
            canonicalArtifactTransientReportsAbsent: row.canonicalArtifactTransientReportsAbsent,
            failedSidecarCount: row.failedSidecarCount,
            transientArtifactCount: row.transientArtifactCount,
            requiresFailedSidecarInspection: row.requiresFailedSidecarInspection
          }
        )
      }
      row.docPointerOpenGateContractSyncRow =
        finalReadinessDocPointerOpenGateContractSyncRowSummary(json)
      if (row.docPointerOpenGateContractSyncRow.mirrored !== true) {
        pushFailure(
          failures,
          spec.id,
          'final readiness must preserve the doc-pointer open-gate contract-sync nested row mirrors',
          row.docPointerOpenGateContractSyncRow
        )
      }
      row.operatorExecutionPackRows = finalReadinessOperatorExecutionPackRowSummary(json)
      row.operatorExecutionPackRowsMirrored =
        row.operatorExecutionPackRows.canonicalGateBindingsMirrored === true
      if (row.operatorExecutionPackRowsMirrored !== true) {
        pushFailure(
          failures,
          spec.id,
          'final readiness must mirror canonical operator execution-pack gate and planned-file bindings',
          row.operatorExecutionPackRows
        )
      }
      row.operatorReadinessGateCurrentEvidence =
        finalReadinessOperatorReadinessGateCurrentEvidenceSummary(json)
      if (row.operatorReadinessGateCurrentEvidence.currentEvidenceMirrorsExecutionPackCounts !== true) {
        pushFailure(
          failures,
          spec.id,
          'final readiness must expose current operator-readiness execution-pack counts in gate currentEvidence',
          row.operatorReadinessGateCurrentEvidence
        )
      }
      row.topLevelCompletionSummary = finalReadinessTopLevelCompletionSummary(json)
      if (row.topLevelCompletionSummary.mirrored !== true) {
        pushFailure(
          failures,
          spec.id,
          'final readiness top-level completion summary must mirror completionGuard',
          row.topLevelCompletionSummary
        )
      }
      row.terminalArtifactOrdering = finalReadinessTerminalArtifactOrderingSummary(json)
      if (row.terminalArtifactOrdering.current !== true) {
        pushFailure(
          failures,
          spec.id,
          'final readiness must expose terminal artifact ordering for the selected doc-pointer input',
          row.terminalArtifactOrdering
        )
      }
    }
    row.passed = !failures.some(failure => failure.id === spec.id)
    checked.push(row)
  }

  return {
    passed: failures.length === 0,
    checked,
    failures
  }
}

function lineForToken(source, token) {
  const index = source.indexOf(token)
  if (index < 0) return null
  return source.slice(0, index).split(/\r?\n/u).length
}

function lineForIndex(source, index) {
  if (!Number.isInteger(index) || index < 0) return null
  return source.slice(0, index).split(/\r?\n/u).length
}

function markdownHeaderIndex(source, header) {
  let index = source.indexOf(header)
  while (index >= 0) {
    const before = index === 0 ? '' : source[index - 1]
    const after = source[index + header.length] ?? ''
    const startsOnLine = index === 0 || before === '\n'
    const endsOnLine = after === '' || after === '\n' || after === '\r'
    if (startsOnLine && endsOnLine) return index
    index = source.indexOf(header, index + header.length)
  }
  return -1
}

function staleTokenRows(source, tokens) {
  return tokens
    .filter(token => source.includes(token))
    .map(token => ({ token, line: lineForToken(source, token) }))
}

function contextRangesForTokens(source, contexts) {
  return contexts
    .map(context => {
      const start = source.indexOf(context)
      if (start < 0) return null
      return { start, end: start + context.length }
    })
    .filter(Boolean)
}

function indexIsInsideRange(index, token, range) {
  return index >= range.start && index + token.length <= range.end
}

function staleTokenRowsWithAllowedContexts(source, tokens, allowedContexts) {
  const allowedRanges = contextRangesForTokens(source, allowedContexts)
  const rows = []
  for (const token of tokens) {
    let index = source.indexOf(token)
    while (index >= 0) {
      const allowed = allowedRanges.some(range => indexIsInsideRange(index, token, range))
      if (!allowed) rows.push({ token, line: lineForIndex(source, index) })
      index = source.indexOf(token, index + token.length)
    }
  }
  return rows
}

function completionReportPointerRows(source) {
  const patterns = [
    /current completion-report §(\d+) pointer/gu,
    /completion-report §(\d+) pointer/gu,
    /completion report §(\d+) pointer/gu,
    /completion report §(\d+) 指针/gu
  ]
  const rows = []
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) {
      const token = match[0]
      const section = Number(match[1])
      if (section !== CURRENT_COMPLETION_REPORT_SECTION) {
        rows.push({
          token,
          line: lineForToken(source, token),
          section,
          expectedSection: CURRENT_COMPLETION_REPORT_SECTION
        })
      }
    }
  }
  return rows
}

function completionReportHistoricalCurrentClaimRows(source) {
  const patterns = [
    {
      pattern: /[Tt]his is the current completion-report §(\d+) pointer/gu,
      kind: 'current-pointer-claim'
    },
    {
      pattern: /[Tt]he current final artifact chain in §(\d+)[^\n.]*/gu,
      kind: 'current-final-chain-claim'
    },
    {
      pattern: /[Tt]he current doc-pointer self-test contract is \d+ cases/gu,
      kind: 'current-doc-pointer-contract-claim'
    },
    {
      pattern: /[Tt]he current completion-audit contract is \d+ cases/gu,
      kind: 'current-completion-audit-contract-claim'
    },
    {
      pattern: /`?currentContract\.[A-Za-z0-9_.]+=\d+`? is the active contract-sync mirror/gu,
      kind: 'active-contract-sync-mirror-claim'
    },
    {
      pattern: /current no-window evidence chain/gu,
      kind: 'current-no-window-chain-claim'
    },
    {
      pattern: /[Cc]urrent final readiness self-test count(?: is(?: now)?)? ?(\d+)/gu,
      kind: 'current-final-readiness-self-test-count-claim'
    }
  ]
  const rows = []
  const seen = new Set()
  for (const { pattern, kind } of patterns) {
    for (const match of source.matchAll(pattern)) {
      if (
        kind === 'current-final-readiness-self-test-count-claim' &&
        Number(match[1]) === CURRENT_READINESS_SELF_TEST_CASE_COUNT
      ) {
        continue
      }
      const section = kind === 'current-final-readiness-self-test-count-claim'
        ? completionReportSectionForIndex(source, match.index)
        : Number.isFinite(Number(match[1]))
          ? Number(match[1])
          : completionReportSectionForIndex(source, match.index)
      if (section === CURRENT_COMPLETION_REPORT_SECTION && kind !== 'current-final-readiness-self-test-count-claim') {
        continue
      }
      const line = lineForIndex(source, match.index)
      const key = `${kind}:${line}:${match[0]}`
      if (seen.has(key)) continue
      seen.add(key)
      rows.push({
        token: match[0],
        line,
        section,
        expectedSection: CURRENT_COMPLETION_REPORT_SECTION,
        kind
      })
    }
  }
  return rows
}

function completionReportSectionForIndex(source, index) {
  const pattern = /^## (\d+)\. /gmu
  let section = null
  for (const match of source.matchAll(pattern)) {
    if (match.index > index) break
    section = Number(match[1])
  }
  return section
}

function currentCompletionReportSectionSource(source) {
  const start = markdownHeaderIndex(source, CURRENT_COMPLETION_REPORT_HEADER)
  if (start < 0) return source
  const nextSectionStart = source.indexOf('\n## ', start + CURRENT_COMPLETION_REPORT_HEADER.length)
  return nextSectionStart >= 0 ? source.slice(start, nextSectionStart) : source.slice(start)
}

function currentCompletionReportSubsectionSource(sectionSource, subsectionHeader) {
  const start = markdownHeaderIndex(sectionSource, subsectionHeader)
  if (start < 0) return ''
  const nextSubsectionStart = sectionSource.indexOf('\n### ', start + subsectionHeader.length)
  return nextSubsectionStart >= 0 ? sectionSource.slice(start, nextSubsectionStart) : sectionSource.slice(start)
}

function currentCompletionReportScanSourceForDoc(doc, source) {
  const section = currentCompletionReportSectionSource(source)
  if (!doc.currentCompletionReportSummaryOnly) return section
  const firstSubsectionStart = section.indexOf('\n### ')
  const summary = firstSubsectionStart >= 0 ? section.slice(0, firstSubsectionStart) : section
  const activeSubsections = Array.isArray(doc.currentCompletionReportActiveSubsectionHeaders)
    ? doc.currentCompletionReportActiveSubsectionHeaders
        .map(header => currentCompletionReportSubsectionSource(section, header))
        .filter(Boolean)
    : []
  return [summary, ...activeSubsections].join('\n')
}

function staleCurrentTokenRowsForDoc(doc, source) {
  const scanSource = doc.allowHistoricalCurrentTokens
    ? currentCompletionReportScanSourceForDoc(doc, source)
    : source
  return staleTokenRows(scanSource, STALE_CURRENT_TOKENS)
}

function staleDocPointerCountRowsForDoc(doc, source) {
  const scanSource = doc.allowHistoricalDocPointerCountTokens
    ? currentCompletionReportScanSourceForDoc(doc, source)
    : source
  return staleTokenRows(scanSource, STALE_DOC_POINTER_COUNT_TOKENS)
}

function staleEvidenceChainCountRowsForDoc(doc, source) {
  const scanSource = doc.allowHistoricalEvidenceChainCountTokens
    ? currentCompletionReportScanSourceForDoc(doc, source)
    : source
  const allowedContexts = doc.id === 'completion-report'
    ? [CURRENT_COMPLETION_REPORT_DOC_POINTER_DEDICATED_COUNT_TOKEN_GUARD_RESULT]
    : []
  return staleTokenRowsWithAllowedContexts(
    scanSource,
    STALE_CURRENT_EVIDENCE_CHAIN_COUNT_TOKENS,
    allowedContexts
  )
}

function staleCurrentProductStateRowsForDoc(doc, source) {
  if (doc.id === 'completion-report') return []

  const scanSource = doc.allowHistoricalEvidenceChainCountTokens
    ? currentCompletionReportScanSourceForDoc(doc, source)
    : source

  return scanSource.split(/\r?\n/u).flatMap((line, index) => {
    const staleProductStates = []
    const seenStates = new Set()
    for (const [field, expected] of Object.entries(CURRENT_PRODUCT_STATE_EXPECTED_VALUES)) {
      const pattern = new RegExp(`["']?${field}["']?\\s*(?:=|:)\\s*(\\d+)`, 'gu')
      for (const match of line.matchAll(pattern)) {
        const actual = Number(match[1])
        const stateKey = `${field}:${actual}`
        if (actual === expected || seenStates.has(stateKey)) continue
        seenStates.add(stateKey)
        staleProductStates.push({ field, actual, expected, token: `${field}=${actual}` })
      }
    }
    const staleTokens = staleProductStates.map(state => state.token)
    if (staleTokens.length === 0) return []

    const currentArtifactPaths = CURRENT_PRODUCT_STATE_ARTIFACT_PATHS.filter(path => line.includes(path))
    const explicitlyHistorical = CURRENT_PRODUCT_STATE_HISTORICAL_CONTEXT_PATTERN.test(line)
    const templateOnly = CURRENT_PRODUCT_STATE_TEMPLATE_CONTEXT_PATTERN.test(line) && currentArtifactPaths.length === 0
    if (explicitlyHistorical || templateOnly) return []

    const currentLanguage = CURRENT_PRODUCT_STATE_LANGUAGE_PATTERN.test(line)
    if (currentArtifactPaths.length === 0 && !(currentLanguage && staleTokens.length >= 2)) return []

    return [{
      token: staleTokens.join(', '),
      line: index + 1,
      kind: 'stale-current-product-state',
      staleTokens,
      staleProductStates,
      currentArtifactPaths,
      currentLanguage
    }]
  })
}

function staleCompletionReportValidationRowCountRowsForDoc(doc, source) {
  if (doc.id !== 'completion-report') return []
  const section = currentCompletionReportSectionSource(source)
  const validationSource = currentCompletionReportSubsectionSource(
    section,
    CURRENT_COMPLETION_REPORT_VALIDATION_HEADER
  )
  return staleTokenRows(validationSource, STALE_COMPLETION_REPORT_VALIDATION_ROW_COUNT_TOKENS)
}

function staleCompletionReportWhatChangedCountRowsForDoc(doc, source) {
  if (doc.id !== 'completion-report') return []
  const section = currentCompletionReportSectionSource(source)
  const whatChangedSource = currentCompletionReportSubsectionSource(
    section,
    CURRENT_COMPLETION_REPORT_WHAT_CHANGED_HEADER
  )
  return staleTokenRows(whatChangedSource, STALE_COMPLETION_REPORT_WHAT_CHANGED_COUNT_TOKENS)
}

function completionReportPointerRowsForDoc(doc, source) {
  const scanSource = doc.allowHistoricalCurrentTokens
    ? currentCompletionReportScanSourceForDoc(doc, source)
    : source
  return completionReportPointerRows(scanSource)
}

function completionReportHistoricalCurrentClaimRowsForDoc(doc, source) {
  return doc.id === 'completion-report'
    ? completionReportHistoricalCurrentClaimRows(source)
    : []
}

function missingCurrentCompletionReportSectionRequiredTokensForDoc(doc, source) {
  const tokens = Array.isArray(doc.requiredCurrentCompletionReportSectionTokens)
    ? doc.requiredCurrentCompletionReportSectionTokens
    : []
  if (tokens.length === 0) return []
  const sectionSource = currentCompletionReportSectionSource(source)
  const missingTokens = tokens.filter(token => !sectionSource.includes(token))
  const missingActiveHeaders = Array.isArray(doc.currentCompletionReportActiveSubsectionHeaders)
    ? doc.currentCompletionReportActiveSubsectionHeaders.filter(header =>
        markdownHeaderIndex(sectionSource, header) < 0
      )
    : []
  return [...new Set([...missingTokens, ...missingActiveHeaders])]
}

function currentSourceManifestSnapshotRowsForDoc(doc, source) {
  if (!CURRENT_SOURCE_MANIFEST_POINTER_DOCUMENT_IDS.has(doc.id)) return []
  const pointerLine = source
    .split(/\r?\n/u)
    .find(line => line.startsWith(CURRENT_SOURCE_MANIFEST_POINTER_PREFIX))
  if (!pointerLine || !CURRENT_SOURCE_MANIFEST_SNAPSHOT_RE.test(pointerLine)) return []
  return [{ line: pointerLine }]
}

function validateDocuments({ readDocBySpec = readDoc } = {}) {
  const failures = []
  const checked = []

  for (const doc of DOCS) {
    const source = readDocBySpec(doc)
    const missingTokens = doc.required.filter(token => !source.includes(token))
    const missingCurrentCompletionReportSectionTokens =
      missingCurrentCompletionReportSectionRequiredTokensForDoc(doc, source)
    const staleTemplateRows = doc.forbidStaleTemplatePack ? staleTokenRows(source, STALE_TEMPLATE_PACK_TOKENS) : []
    const staleCurrentRows = doc.forbidStaleCurrentTokens ? staleCurrentTokenRowsForDoc(doc, source) : []
    const staleDocPointerCountRows = doc.forbidStaleDocPointerCountTokens ? staleDocPointerCountRowsForDoc(doc, source) : []
    const staleArtifactPathTypoRows = staleTokenRows(source, STALE_ARTIFACT_PATH_TYPO_TOKENS)
    const staleCompletionReportValidationRowCountRows =
      staleCompletionReportValidationRowCountRowsForDoc(doc, source)
    const staleCompletionReportWhatChangedCountRows =
      staleCompletionReportWhatChangedCountRowsForDoc(doc, source)
    const staleEvidenceChainCountRows = doc.forbidStaleEvidenceChainCountTokens
      ? [
          ...staleEvidenceChainCountRowsForDoc(doc, source),
          ...staleCurrentProductStateRowsForDoc(doc, source),
          ...completionReportPointerRowsForDoc(doc, source),
          ...staleCompletionReportValidationRowCountRows,
          ...staleCompletionReportWhatChangedCountRows
        ]
      : []
    const completionReportHistoricalCurrentClaimRows =
      completionReportHistoricalCurrentClaimRowsForDoc(doc, source)
    const currentSourceManifestSnapshotRows = currentSourceManifestSnapshotRowsForDoc(doc, source)

    if (missingTokens.length > 0) {
      pushFailure(failures, doc.id, 'document is missing current required pointer text', { missingTokens })
    }
    if (missingCurrentCompletionReportSectionTokens.length > 0) {
      pushFailure(failures, doc.id, 'current completion-report section is missing required pointer text', {
        missingCurrentCompletionReportSectionTokens
      })
    }
    if (staleTemplateRows.length > 0) {
      pushFailure(failures, doc.id, 'current document must not reference the historical 2026-06-08 template pack', {
        staleTemplateRows
      })
    }
    if (staleCurrentRows.length > 0) {
      pushFailure(failures, doc.id, 'current document must not use superseded timestamp-contract artifacts as the current chain', {
        staleCurrentRows
      })
    }
    if (staleDocPointerCountRows.length > 0) {
      pushFailure(failures, doc.id, 'current document must not use a superseded doc-pointer self-test count', {
        staleDocPointerCountRows
      })
    }
    if (staleArtifactPathTypoRows.length > 0) {
      pushFailure(failures, doc.id, 'current document must not contain malformed artifact path prefixes', {
        staleArtifactPathTypoRows
      })
    }
    if (staleEvidenceChainCountRows.length > 0) {
      pushFailure(failures, doc.id, 'current document must not use superseded evidence-chain current markers', {
        staleEvidenceChainCountRows
      })
    }
    if (currentSourceManifestSnapshotRows.length > 0) {
      pushFailure(failures, doc.id, 'current source revision pointer must not hard-code a source-manifest snapshot', {
        currentSourceManifestSnapshotRows
      })
    }
    if (completionReportHistoricalCurrentClaimRows.length > 0) {
      pushFailure(failures, doc.id, 'completion report historical sections must not claim a non-current pointer or final chain', {
        completionReportHistoricalCurrentClaimRows
      })
    }
    if (doc.allowHistoricalTemplatePack) {
      const historicalSectionIndex = source.indexOf('## 48. 2026-06-08 owner evidence per-action template generator (historical')
      const staleRows = staleTokenRows(source, STALE_TEMPLATE_PACK_TOKENS)
      const beforeHistorical = staleRows.filter(row => {
        const tokenIndex = source.indexOf(row.token)
        return historicalSectionIndex < 0 || tokenIndex < historicalSectionIndex
      })
      if (beforeHistorical.length > 0) {
        pushFailure(failures, doc.id, 'historical template-pack references must stay inside the historical appendix', {
          staleTemplateRows: beforeHistorical
        })
      }
    }

    checked.push({
      id: doc.id,
      path: doc.path,
      requiredTokenCount: doc.required.length,
      missingTokenCount: missingTokens.length,
      currentCompletionReportSectionRequiredTokenCount:
        Array.isArray(doc.requiredCurrentCompletionReportSectionTokens)
          ? doc.requiredCurrentCompletionReportSectionTokens.length
          : 0,
      missingCurrentCompletionReportSectionRequiredTokenCount:
        missingCurrentCompletionReportSectionTokens.length,
      staleTemplateReferenceCount: staleTemplateRows.length,
      staleArtifactPathTypoReferenceCount: staleArtifactPathTypoRows.length,
      staleCurrentReferenceCount: staleCurrentRows.length,
      staleDocPointerCountReferenceCount: staleDocPointerCountRows.length,
      staleEvidenceChainCountReferenceCount: staleEvidenceChainCountRows.length,
      currentSourceManifestSnapshotCount: currentSourceManifestSnapshotRows.length,
      historicalCurrentClaimReferenceCount: completionReportHistoricalCurrentClaimRows.length,
      passed: !failures.some(failure => failure.id === doc.id)
    })
  }

  return {
    passed: failures.length === 0,
    checked,
    failures
  }
}

function promptCurrentStatusPointerSummary(documentValidation) {
  const checkedDocuments = Array.isArray(documentValidation?.checked)
    ? documentValidation.checked
    : []
  const rows = CURRENT_PROMPT_STATUS_POINTER_DOCUMENT_IDS.map(id => {
    const row = checkedDocuments.find(item => item?.id === id)
    return {
      id,
      found: row !== undefined,
      passed: row?.passed === true,
      requiredTokenCount: row?.requiredTokenCount ?? null,
      missingTokenCount: row?.missingTokenCount ?? null,
      staleEvidenceChainCountReferenceCount: row?.staleEvidenceChainCountReferenceCount ?? null,
      currentSourceManifestSnapshotCount: row?.currentSourceManifestSnapshotCount ?? null
    }
  })
  return {
    expectedDocumentIds: [...CURRENT_PROMPT_STATUS_POINTER_DOCUMENT_IDS],
    checkedDocumentIds: rows.filter(row => row.found).map(row => row.id),
    checkedDocumentCount: rows.filter(row => row.found).length,
    expectedDocumentCount: CURRENT_PROMPT_STATUS_POINTER_DOCUMENT_IDS.length,
    rows,
    current: rows.every(row =>
      row.found &&
      row.passed &&
      row.missingTokenCount === 0 &&
      row.staleEvidenceChainCountReferenceCount === 0 &&
      row.currentSourceManifestSnapshotCount === 0
    )
  }
}

function buildReport(options = {}) {
  const artifactValidation = validateArtifacts(options.artifactOptions)
  const documentValidation = validateDocuments(options.documentOptions)
  const selfTest = options.selfTest ?? null
  const promptCurrentStatusPointers = promptCurrentStatusPointerSummary(documentValidation)
  const checkedArtifactIds = artifactValidation.checked
    .map(row => row?.id)
    .filter(id => typeof id === 'string')
  const failures = [
    ...artifactValidation.failures.map(failure => ({ area: 'artifacts', ...failure })),
    ...documentValidation.failures.map(failure => ({ area: 'documents', ...failure }))
  ]
  if (!sameStringMembers(checkedArtifactIds, CURRENT_CHECKED_ARTIFACT_IDS)) {
    failures.push({
      area: 'artifacts',
      id: 'checked-artifact-ids',
      message: 'checked artifact ids must match the canonical R9 doc-pointer artifact id set',
      actual: checkedArtifactIds,
      expected: CURRENT_CHECKED_ARTIFACT_IDS
    })
  }
  const artifactPassed = id => artifactValidation.checked.some(row => row.id === id && row.passed === true)
  const hasArtifactFailure = (id, path = null) => artifactValidation.failures.some(failure =>
    failure.id === id && (path === null || failure.path === path)
  )
  const finalReadinessSelectsIncomingOwnerEvidence =
    artifactPassed('final-readiness') ||
    (
      artifactValidation.checked.some(row => row.id === 'final-readiness') &&
      !hasArtifactFailure('final-readiness', 'evidence.r9OwnerEvidenceSubmissions.path')
    )
  const templatePackProofHasZeroAcceptedSubmissions =
    artifactPassed('template-pack-proof') ||
    (
      artifactValidation.checked.some(row => row.id === 'template-pack-proof') &&
      !hasArtifactFailure('template-pack-proof', 'submissionSummary.acceptedSubmissionCount')
    )
  const currentIncomingOwnerEvidenceReadmeObservationKeysCurrent =
    artifactPassed('current-incoming-owner-evidence') ||
    (
      artifactValidation.checked.some(row => row.id === 'current-incoming-owner-evidence') &&
      !hasArtifactFailure('current-incoming-owner-evidence', 'assertions.incomingReadmeObservationKeysCurrent') &&
      !hasArtifactFailure('current-incoming-owner-evidence', 'incomingReadmeObservationKeyContract.checked') &&
      !hasArtifactFailure('current-incoming-owner-evidence', 'incomingReadmeObservationKeyContract.required') &&
      !hasArtifactFailure('current-incoming-owner-evidence', 'incomingReadmeObservationKeyContract.path') &&
      !hasArtifactFailure('current-incoming-owner-evidence', 'incomingReadmeObservationKeyContract.passed') &&
      !hasArtifactFailure('current-incoming-owner-evidence', 'incomingReadmeObservationKeyContract.missingRows.length')
    )
  const currentIncomingOwnerEvidencePortableBoundArtifactGuidanceCurrent =
    artifactPassed('current-incoming-owner-evidence') ||
    (
      artifactValidation.checked.some(row => row.id === 'current-incoming-owner-evidence') &&
      !hasArtifactFailure('current-incoming-owner-evidence', 'assertions.incomingReadmePortableBoundArtifactGuidanceCurrent') &&
      !hasArtifactFailure('current-incoming-owner-evidence', 'incomingReadmePortableBoundArtifactGuidanceContract.checked') &&
      !hasArtifactFailure('current-incoming-owner-evidence', 'incomingReadmePortableBoundArtifactGuidanceContract.required') &&
      !hasArtifactFailure('current-incoming-owner-evidence', 'incomingReadmePortableBoundArtifactGuidanceContract.path') &&
      !hasArtifactFailure('current-incoming-owner-evidence', 'incomingReadmePortableBoundArtifactGuidanceContract.passed') &&
      !hasArtifactFailure('current-incoming-owner-evidence', 'incomingReadmePortableBoundArtifactGuidanceContract.missingTokens.length')
    )
  const currentIncomingOwnerEvidencePlannedFileIdentityGuidanceCurrent =
    artifactPassed('current-incoming-owner-evidence') ||
    (
      artifactValidation.checked.some(row => row.id === 'current-incoming-owner-evidence') &&
      !hasArtifactFailure('current-incoming-owner-evidence', 'assertions.incomingReadmePlannedFileIdentityGuidanceCurrent') &&
      !hasArtifactFailure('current-incoming-owner-evidence', 'incomingReadmePlannedFileIdentityGuidanceContract.checked') &&
      !hasArtifactFailure('current-incoming-owner-evidence', 'incomingReadmePlannedFileIdentityGuidanceContract.required') &&
      !hasArtifactFailure('current-incoming-owner-evidence', 'incomingReadmePlannedFileIdentityGuidanceContract.path') &&
      !hasArtifactFailure('current-incoming-owner-evidence', 'incomingReadmePlannedFileIdentityGuidanceContract.passed') &&
      !hasArtifactFailure('current-incoming-owner-evidence', 'incomingReadmePlannedFileIdentityGuidanceContract.missingTokens.length')
    )
  const currentIncomingOwnerEvidenceClosureReviewDecisionGuidanceCurrent =
    artifactPassed('current-incoming-owner-evidence') ||
    (
      artifactValidation.checked.some(row => row.id === 'current-incoming-owner-evidence') &&
      !hasArtifactFailure('current-incoming-owner-evidence', 'assertions.incomingReadmeClosureReviewDecisionGuidanceCurrent') &&
      !hasArtifactFailure('current-incoming-owner-evidence', 'incomingReadmeClosureReviewDecisionGuidanceContract.checked') &&
      !hasArtifactFailure('current-incoming-owner-evidence', 'incomingReadmeClosureReviewDecisionGuidanceContract.required') &&
      !hasArtifactFailure('current-incoming-owner-evidence', 'incomingReadmeClosureReviewDecisionGuidanceContract.path') &&
      !hasArtifactFailure('current-incoming-owner-evidence', 'incomingReadmeClosureReviewDecisionGuidanceContract.passed') &&
      !hasArtifactFailure('current-incoming-owner-evidence', 'incomingReadmeClosureReviewDecisionGuidanceContract.missingTokens.length')
    )
  const currentIncomingOwnerEvidenceCurrentRevisionGuidanceCurrent =
    artifactPassed('current-incoming-owner-evidence') ||
    (
      artifactValidation.checked.some(row => row.id === 'current-incoming-owner-evidence') &&
      !hasArtifactFailure('current-incoming-owner-evidence', 'assertions.incomingReadmeCurrentRevisionGuidanceCurrent') &&
      !hasArtifactFailure('current-incoming-owner-evidence', 'incomingReadmeCurrentRevisionGuidanceContract.checked') &&
      !hasArtifactFailure('current-incoming-owner-evidence', 'incomingReadmeCurrentRevisionGuidanceContract.required') &&
      !hasArtifactFailure('current-incoming-owner-evidence', 'incomingReadmeCurrentRevisionGuidanceContract.path') &&
      !hasArtifactFailure('current-incoming-owner-evidence', 'incomingReadmeCurrentRevisionGuidanceContract.passed') &&
      !hasArtifactFailure('current-incoming-owner-evidence', 'incomingReadmeCurrentRevisionGuidanceContract.missingTokens.length')
    )
  const currentIncomingOwnerEvidenceReviewStatusGuidanceCurrent =
    artifactPassed('current-incoming-owner-evidence') ||
    (
      artifactValidation.checked.some(row => row.id === 'current-incoming-owner-evidence') &&
      !hasArtifactFailure('current-incoming-owner-evidence', 'assertions.incomingReadmeReviewStatusGuidanceCurrent') &&
      !hasArtifactFailure('current-incoming-owner-evidence', 'incomingReadmeReviewStatusGuidanceContract.checked') &&
      !hasArtifactFailure('current-incoming-owner-evidence', 'incomingReadmeReviewStatusGuidanceContract.required') &&
      !hasArtifactFailure('current-incoming-owner-evidence', 'incomingReadmeReviewStatusGuidanceContract.path') &&
      !hasArtifactFailure('current-incoming-owner-evidence', 'incomingReadmeReviewStatusGuidanceContract.passed') &&
      !hasArtifactFailure('current-incoming-owner-evidence', 'incomingReadmeReviewStatusGuidanceContract.missingTokens.length')
    )
  const currentIncomingOwnerEvidenceSubmissionBindingGuidanceCurrent =
    artifactPassed('current-incoming-owner-evidence') ||
    (
      artifactValidation.checked.some(row => row.id === 'current-incoming-owner-evidence') &&
      !hasArtifactFailure('current-incoming-owner-evidence', 'assertions.incomingReadmeSubmissionBindingGuidanceCurrent') &&
      !hasArtifactFailure('current-incoming-owner-evidence', 'incomingReadmeSubmissionBindingGuidanceContract.checked') &&
      !hasArtifactFailure('current-incoming-owner-evidence', 'incomingReadmeSubmissionBindingGuidanceContract.required') &&
      !hasArtifactFailure('current-incoming-owner-evidence', 'incomingReadmeSubmissionBindingGuidanceContract.path') &&
      !hasArtifactFailure('current-incoming-owner-evidence', 'incomingReadmeSubmissionBindingGuidanceContract.passed') &&
      !hasArtifactFailure('current-incoming-owner-evidence', 'incomingReadmeSubmissionBindingGuidanceContract.missingTokens.length')
    )
  const currentIncomingOwnerEvidenceEnvironmentGuidanceCurrent =
    artifactPassed('current-incoming-owner-evidence') ||
    (
      artifactValidation.checked.some(row => row.id === 'current-incoming-owner-evidence') &&
      !hasArtifactFailure('current-incoming-owner-evidence', 'assertions.incomingReadmeEnvironmentGuidanceCurrent') &&
      !hasArtifactFailure('current-incoming-owner-evidence', 'incomingReadmeEnvironmentGuidanceContract.checked') &&
      !hasArtifactFailure('current-incoming-owner-evidence', 'incomingReadmeEnvironmentGuidanceContract.required') &&
      !hasArtifactFailure('current-incoming-owner-evidence', 'incomingReadmeEnvironmentGuidanceContract.path') &&
      !hasArtifactFailure('current-incoming-owner-evidence', 'incomingReadmeEnvironmentGuidanceContract.passed') &&
      !hasArtifactFailure('current-incoming-owner-evidence', 'incomingReadmeEnvironmentGuidanceContract.missingTokens.length')
    )
  const currentIncomingOwnerEvidenceTemplateScaffoldingGuidanceCurrent =
    artifactPassed('current-incoming-owner-evidence') ||
    (
      artifactValidation.checked.some(row => row.id === 'current-incoming-owner-evidence') &&
      !hasArtifactFailure('current-incoming-owner-evidence', 'assertions.incomingReadmeTemplateScaffoldingGuidanceCurrent') &&
      !hasArtifactFailure('current-incoming-owner-evidence', 'incomingReadmeTemplateScaffoldingGuidanceContract.checked') &&
      !hasArtifactFailure('current-incoming-owner-evidence', 'incomingReadmeTemplateScaffoldingGuidanceContract.required') &&
      !hasArtifactFailure('current-incoming-owner-evidence', 'incomingReadmeTemplateScaffoldingGuidanceContract.path') &&
      !hasArtifactFailure('current-incoming-owner-evidence', 'incomingReadmeTemplateScaffoldingGuidanceContract.passed') &&
      !hasArtifactFailure('current-incoming-owner-evidence', 'incomingReadmeTemplateScaffoldingGuidanceContract.missingTokens.length')
    )
  const noWindowSuiteChildProofSelfTestCountsCurrent =
    artifactValidation.checked.some(row =>
      row.id === 'no-window-suite' &&
      row.passed === true &&
      row.childProofSelfTestCountsCurrent === true
    )
  const noWindowSuiteProofIdsMatchCurrentContract =
    artifactValidation.checked.some(row =>
      row.id === 'no-window-suite' &&
      row.passed === true &&
      row.proofIdsMatchCurrentContract === true
    )
  const noWindowSuiteSuccessWorkspaceCleanupSafe =
    artifactValidation.checked.some(row =>
      row.id === 'no-window-suite' &&
      row.passed === true &&
      row.successWorkspaceCleanupSafe === true &&
      row.temporaryWorkspaceCleanupPolicy === CURRENT_NO_WINDOW_SUITE_SUCCESS_WORKSPACE_CLEANUP_POLICY &&
      row.temporaryWorkspaceCleanupAttempted === true &&
      row.temporaryWorkspaceCleanupCleaned === true &&
      row.temporaryWorkspaceCleanupPassed === true
    )
  const noWindowSuiteChildArtifactRetentionMetadataCurrent =
    artifactValidation.checked.some(row =>
      row.id === 'no-window-suite' &&
      row.passed === true &&
      row.childArtifactRetentionPolicy === CURRENT_NO_WINDOW_CHILD_ARTIFACT_RETENTION_POLICY &&
      row.childArtifactRetentionProofCount === CURRENT_NO_WINDOW_TOTAL_PROOF_RUNS &&
      row.childArtifactRetentionExpectedProofCount === CURRENT_NO_WINDOW_TOTAL_PROOF_RUNS &&
      row.childArtifactRetentionMetadataRowCount === CURRENT_NO_WINDOW_TOTAL_PROOF_RUNS &&
      row.childArtifactRetentionCleanedArtifactCount === CURRENT_NO_WINDOW_TOTAL_PROOF_RUNS &&
      row.childArtifactRetentionRetainedArtifactCount === 0 &&
      row.childArtifactRetentionSummaryBoundCount === CURRENT_NO_WINDOW_TOTAL_PROOF_RUNS &&
      row.childArtifactRetentionMetadataCurrent === true
    )
  const noWindowSuiteOwnerEvidenceSubmissionsChildSelfTestCaseCountCurrent =
    artifactValidation.checked.some(row =>
      row.id === 'no-window-suite' &&
      row.passed === true &&
      row.expectedOwnerEvidenceSubmissionsSelfTestCaseCount === CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT &&
      Number.isInteger(row.ownerEvidenceSubmissionsChildSelfTestCaseCount) &&
      row.ownerEvidenceSubmissionsChildSelfTestCaseCount >= CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT &&
      row.ownerEvidenceSubmissionsChildSelfTestCaseCountCurrent === true
    )
  const noWindowSuiteDocPointerChildStaleReferenceCountsCurrent =
    artifactValidation.checked.some(row =>
      row.id === 'no-window-suite' &&
      row.passed === true &&
      row.docPointerChildStaleReferenceCountsCurrent === true
    )
  const noWindowSuiteDocPointerChildCheckedDocumentIdsCurrent =
    artifactValidation.checked.some(row =>
      row.id === 'no-window-suite' &&
      row.passed === true &&
      row.docPointerChildCheckedDocumentIdsCurrent === true
    )
  const noWindowSuiteDocPointerChildCheckedArtifactIdsCurrent =
    artifactValidation.checked.some(row =>
      row.id === 'no-window-suite' &&
      row.passed === true &&
      row.docPointerChildCheckedArtifactIdsCurrent === true
    )
  const noWindowSuiteOpenGateContractSyncChildArtifactSelectionCurrent =
    artifactValidation.checked.some(row =>
      row.id === 'no-window-suite' &&
      row.passed === true &&
      row.openGateContractSyncChildArtifactSelectionCurrent === true
    )
  const noWindowSuiteOpenGateContractSyncChildOwnerReadinessSafePreflightRowsCurrent =
    artifactValidation.checked.some(row =>
      row.id === 'no-window-suite' &&
      row.passed === true &&
      row.openGateContractSyncChildOwnerReadinessSafePreflightProofCount === CURRENT_NO_WINDOW_REPEAT_COUNT &&
      row.openGateContractSyncChildOwnerReadinessSafePreflightRowCount === CURRENT_NO_WINDOW_REPEAT_COUNT &&
      row.expectedOpenGateContractSyncChildOwnerReadinessSafePreflightRowCount === CURRENT_NO_WINDOW_REPEAT_COUNT &&
      row.openGateContractSyncChildOwnerReadinessSafePreflightRowsCurrent === true
    )
  const noWindowSuiteVisibleTerminalConsentChildCurrent =
    artifactValidation.checked.some(row =>
      row.id === 'no-window-suite' &&
      row.passed === true &&
      row.visibleTerminalConsentChildCurrent === true
    )
  const noWindowSuiteProofWrapperTimeoutsChildCurrent =
    artifactValidation.checked.some(row =>
      row.id === 'no-window-suite' &&
      row.passed === true &&
      row.proofWrapperTimeoutsChildCurrent === true
    )
  const noWindowSuiteOperatorExecutionPackMirrorContractCurrent =
    artifactValidation.checked.some(row =>
      row.id === 'no-window-suite' &&
      row.passed === true &&
      row.operatorExecutionPackMirrorContractCurrent === true
    )
  const assertions = {
    artifactsUseCurrentTemplatePackChain: artifactValidation.passed,
    docsUseCurrentTemplatePackChain: documentValidation.passed,
    checkedDocumentCountMatchesContract: documentValidation.checked.length === CURRENT_CHECKED_DOCUMENT_COUNT,
    checkedArtifactCountMatchesContract: artifactValidation.checked.length === CURRENT_CHECKED_ARTIFACT_COUNT,
    checkedArtifactIdsMatchContract: sameStringMembers(checkedArtifactIds, CURRENT_CHECKED_ARTIFACT_IDS),
    promptCurrentStatusPointersCurrent: promptCurrentStatusPointers.current,
    finalReadinessSelectsIncomingOwnerEvidence,
    templatePackProofHasZeroAcceptedSubmissions,
    currentIncomingOwnerEvidenceReadmeObservationKeysCurrent,
    currentIncomingOwnerEvidencePortableBoundArtifactGuidanceCurrent,
    currentIncomingOwnerEvidencePlannedFileIdentityGuidanceCurrent,
    currentIncomingOwnerEvidenceSubmissionBindingGuidanceCurrent,
    currentIncomingOwnerEvidenceClosureReviewDecisionGuidanceCurrent,
    currentIncomingOwnerEvidenceCurrentRevisionGuidanceCurrent,
    currentIncomingOwnerEvidenceReviewStatusGuidanceCurrent,
    currentIncomingOwnerEvidenceEnvironmentGuidanceCurrent,
    currentIncomingOwnerEvidenceTemplateScaffoldingGuidanceCurrent,
    noWindowSuiteProofIdsMatchCurrentContract,
    noWindowSuiteSuccessWorkspaceCleanupSafe,
    noWindowSuiteChildArtifactRetentionMetadataCurrent,
    noWindowSuiteChildProofSelfTestCountsCurrent,
    noWindowSuiteOwnerEvidenceSubmissionsChildSelfTestCaseCountCurrent,
    noWindowSuiteDocPointerChildStaleReferenceCountsCurrent,
    noWindowSuiteDocPointerChildCheckedDocumentIdsCurrent,
    noWindowSuiteDocPointerChildCheckedArtifactIdsCurrent,
    noWindowSuiteOpenGateContractSyncChildArtifactSelectionCurrent,
    noWindowSuiteOpenGateContractSyncChildOwnerReadinessSafePreflightRowsCurrent,
    noWindowSuiteVisibleTerminalConsentChildCurrent,
    noWindowSuiteProofWrapperTimeoutsChildCurrent,
    noWindowSuiteOperatorExecutionPackMirrorContractCurrent,
    templatePackProofNotClassifiedAsEvidence:
      finalReadinessSelectsIncomingOwnerEvidence &&
      templatePackProofHasZeroAcceptedSubmissions &&
      currentIncomingOwnerEvidenceReadmeObservationKeysCurrent &&
      currentIncomingOwnerEvidencePortableBoundArtifactGuidanceCurrent &&
      currentIncomingOwnerEvidencePlannedFileIdentityGuidanceCurrent &&
      currentIncomingOwnerEvidenceSubmissionBindingGuidanceCurrent &&
      currentIncomingOwnerEvidenceClosureReviewDecisionGuidanceCurrent &&
      currentIncomingOwnerEvidenceCurrentRevisionGuidanceCurrent &&
      currentIncomingOwnerEvidenceReviewStatusGuidanceCurrent &&
      currentIncomingOwnerEvidenceEnvironmentGuidanceCurrent &&
      currentIncomingOwnerEvidenceTemplateScaffoldingGuidanceCurrent
  }

  return {
    schemaVersion: SCHEMA_VERSION,
    proofKind: PROOF_KIND,
    generatedAt: new Date().toISOString(),
    allPassed: failures.length === 0,
    checkedDocuments: documentValidation.checked.length,
    checkedArtifacts: artifactValidation.checked.length,
    checkedArtifactIds,
    currentEvidence: currentEvidenceObject(artifactValidation),
    promptCurrentStatusPointers,
    artifactValidation,
    documentValidation,
    assertions,
    selfTest,
    failures
  }
}

function canonicalDocPointerSyncReportPath(artifactRoot = artifactsDir) {
  return join(artifactRoot, 'r9-doc-pointer-sync', CURRENT_DOC_POINTER_SYNC_FINAL_FILE_NAME)
}

function failedDocPointerSyncSidecarPath(reportPath) {
  return reportPath.endsWith('.json')
    ? reportPath.replace(/\.json$/u, `.failed-${timestampForFile()}.json`)
    : `${reportPath}.failed-${timestampForFile()}.json`
}

function readJsonFileOrNull(filePath) {
  try {
    return existsSync(filePath) ? JSON.parse(readFileSync(filePath, 'utf8')) : null
  } catch {
    return null
  }
}

function writeDocPointerSyncReport(reportPath, report, options = {}) {
  const artifactRoot = options.artifactRoot ?? artifactsDir
  const canonicalPath = canonicalDocPointerSyncReportPath(artifactRoot)
  const existingCanonical = readJsonFileOrNull(canonicalPath)
  const preservedCanonical = !report.allPassed &&
    resolve(reportPath) === resolve(canonicalPath) &&
    existingCanonical?.schemaVersion === SCHEMA_VERSION &&
    existingCanonical?.proofKind === PROOF_KIND &&
    existingCanonical?.allPassed === true
  const path = preservedCanonical ? failedDocPointerSyncSidecarPath(reportPath) : reportPath
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
  return {
    reportPath: path,
    canonicalPath,
    preservedCanonical
  }
}

function withTempArtifactRoot(callback) {
  const tempRoot = mkdtempSync(join(tmpdir(), 'devhub-r9-doc-pointer-sync-'))
  try {
    return callback(join(tempRoot, 'artifacts'))
  } finally {
    rmSync(tempRoot, { recursive: true, force: true })
  }
}

function fakeAuditManifest({ skippedTemplateFileCount }) {
  return {
    schemaVersion: 'devhub-r9-owner-evidence-audit-manifest-v1',
    scannedFileCount: skippedTemplateFileCount,
    entryCount: skippedTemplateFileCount,
    summary: {
      acceptedSubmissionCount: 0,
      schemaAcceptedSubmissionCount: 0,
      blockedSubmissionCount: 0,
      reviewRejectedSubmissionCount: 0,
      rejectedSubmissionCount: 0,
      parseErrorCount: 0,
      skippedRawEvidenceFileCount: 0,
      skippedTemplateFileCount,
      templateErrorCount: 0,
      skippedClosureReviewDecisionFileCount: 0,
      closureReviewDecisionErrorCount: 0
    },
    entries: Array.from({ length: skippedTemplateFileCount }, (_, index) => ({
      file: `artifacts/r9-owner-evidence-submissions/templates/fake-${index + 1}.template.json`,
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
}

function fakeOwnerEvidenceCoverageRows() {
  return REQUIRED_OWNER_ACTION_IDS.map(ownerActionId => {
    const requirement = OWNER_EVIDENCE_COVERAGE_REQUIREMENTS[ownerActionId]
    return {
      ownerActionId,
      gateId: requirement.gateId,
      status: 'missing-required-kinds',
      productGateClosed: false,
      acceptedRawEvidenceKinds: [],
      missingRawEvidenceKinds: [...requirement.requiredRawEvidenceKinds]
    }
  })
}

function fakeOwnerEvidenceSubmissionsReport() {
  const report = {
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
      skippedRawEvidenceFileCount: 0,
      skippedTemplateFileCount: CURRENT_INCOMING_TEMPLATE_FILE_COUNT,
      skippedClosureReviewDecisionFileCount: 0,
      closureReviewDecisionErrorCount: 0,
      acceptedOwnerActionIds: [],
      missingOwnerActionIds: [...REQUIRED_OWNER_ACTION_IDS],
      allRequiredKindsSubmittedOwnerActionIds: [],
      missingRequiredEvidenceOwnerActionIds: [...REQUIRED_OWNER_ACTION_IDS],
      plannedFileIdentityMatchedSubmissionCount: 0,
      schemaAcceptedSubmissionsWithPlannedFileIdentities: 0,
      acceptedSubmissionsWithPlannedFileIdentities: 0
    },
    auditManifest: fakeAuditManifest({ skippedTemplateFileCount: CURRENT_INCOMING_TEMPLATE_FILE_COUNT }),
    coverageMatrix: fakeOwnerEvidenceCoverageRows(),
    submissions: [],
    closureReviewDecisionSummaries: [],
    coverage: {
      rowCount: REQUIRED_OWNER_ACTION_IDS.length,
      allRequiredKindsSubmittedOwnerActionIds: [],
      missingRequiredEvidenceOwnerActionIds: [...REQUIRED_OWNER_ACTION_IDS],
      rows: fakeOwnerEvidenceCoverageRows()
    },
    selfTest: { caseCount: CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT + 2, failedCaseCount: 0 },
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
      templateFilesCarrySemanticReviewGuidance: true,
      incomingReadmeObservationKeysCurrent: true,
      incomingReadmePortableBoundArtifactGuidanceCurrent: true,
      incomingReadmePlannedFileIdentityGuidanceCurrent: true,
      incomingReadmeSubmissionBindingGuidanceCurrent: true,
      incomingReadmeClosureReviewDecisionGuidanceCurrent: true,
      incomingReadmeCurrentRevisionGuidanceCurrent: true,
      incomingReadmeReviewStatusGuidanceCurrent: true,
      incomingReadmeEnvironmentGuidanceCurrent: true,
      incomingReadmeTemplateScaffoldingGuidanceCurrent: true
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
    }
  }
  report.closureReviewDecisionHashBindingContract = buildOwnerEvidenceClosureHashBindingContract(
    report.closureReviewDecisionSummaries,
    report.auditManifest
  )
  report.closureReviewDecisionContract = buildOwnerEvidenceClosureReviewContract({
    requiredActions: OWNER_EVIDENCE_COVERAGE_REQUIREMENTS,
    acceptedSubmissions: [],
    coverageMatrix: report.coverageMatrix,
    decisionSummaries: report.closureReviewDecisionSummaries,
    hashBindingContract: report.closureReviewDecisionHashBindingContract
  })
  return report
}

function fakeOwnerEvidenceClosureState() {
  return ownerEvidenceClosureState(
    fakeOwnerEvidenceSubmissionsReport(),
    OWNER_EVIDENCE_COVERAGE_REQUIREMENTS
  )
}

function fakeCompletionGuard() {
  const state = fakeOwnerEvidenceClosureState()
  return {
    allClosed: state.readyToClaimR9Complete,
    closedMachineGateCount: CURRENT_CLOSED_MACHINE_GATE_COUNT,
    ...state
  }
}

function fakeTaskmgrComparableColumns(sampledRowCount = 1000) {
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

function fakeVisibleTerminalConsentReport() {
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

function fakeTaskmgrParityReport() {
  return {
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
      taskManagerComparableColumns: fakeTaskmgrComparableColumns()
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
}

function fakeStartupNoFalseCompleteReport() {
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

function fakeTemplateMtime(index) {
  return `2026-06-09T01:${String(index + 1).padStart(2, '0')}:00.000Z`
}

function fakeTemplateContent(spec) {
  return `${JSON.stringify({
    schemaVersion: 'devhub-r9-owner-evidence-submission-template-v1',
    templateOnly: true,
    doNotSubmitAsEvidence: true,
    generatedFor: 'r9-owner-evidence-submissions',
    submission: {
      schemaVersion: 'devhub-r9-owner-evidence-submission-v1',
      ownerActionId: spec.ownerActionId,
      gateId: spec.gateId,
      rawEvidenceKind: spec.rawEvidenceKind,
      claim: {
        readyToClaimR9Complete: false,
        productGateClosed: false
      }
    },
    rawEvidence: {
      schemaVersion: 'devhub-r9-owner-raw-evidence-v1',
      ownerActionId: spec.ownerActionId,
      gateId: spec.gateId,
      rawEvidenceKind: spec.rawEvidenceKind
    }
  }, null, 2)}\n`
}

function fakeTemplateFiles() {
  return Object.fromEntries(OWNER_EVIDENCE_TEMPLATE_SPECS.map((spec, index) => {
    const path = ownerEvidenceTemplatePath(spec.ownerActionId, spec.rawEvidenceKind)
    return [path, {
      content: fakeTemplateContent(spec),
      mtime: fakeTemplateMtime(index)
    }]
  }))
}

function fakeTemplateBinding(spec, index, templateFiles = fakeTemplateFiles()) {
  const path = ownerEvidenceTemplatePath(spec.ownerActionId, spec.rawEvidenceKind)
  const file = templateFiles[path]
  return {
    fileName: fileNameForRelativePath(path),
    path,
    sha256: createHash('sha256').update(file.content).digest('hex'),
    sizeBytes: Buffer.byteLength(file.content, 'utf8'),
    mtime: file.mtime,
    schemaVersion: 'devhub-r9-owner-evidence-submission-template-v1',
    templateOnly: true,
    doNotSubmitAsEvidence: true
  }
}

function fakeOperatorExecutionPack(templateFiles = fakeTemplateFiles()) {
  const grouped = new Map()
  OWNER_EVIDENCE_TEMPLATE_SPECS.forEach((spec, index) => {
    const requirement = OWNER_EVIDENCE_COVERAGE_REQUIREMENTS[spec.ownerActionId] ?? {}
    const entry = grouped.get(spec.ownerActionId) ?? {
      ownerActionId: spec.ownerActionId,
      gateId: spec.gateId,
      requiredRawEvidenceKinds: requirement.requiredRawEvidenceKinds ?? [],
      evidenceFiles: []
    }
    const path = ownerEvidenceTemplatePath(spec.ownerActionId, spec.rawEvidenceKind)
    entry.evidenceFiles.push({
      rawEvidenceKind: spec.rawEvidenceKind,
      rawEvidenceFileName: plannedEvidenceFileName(spec.ownerActionId, spec.rawEvidenceKind, 'raw-evidence'),
      submissionWrapperFileName: plannedEvidenceFileName(spec.ownerActionId, spec.rawEvidenceKind, 'submission'),
      templatePaths: [path],
      templateFileBindings: [fakeTemplateBinding(spec, index, templateFiles)]
    })
    grouped.set(spec.ownerActionId, entry)
  })
  const submissionPackets = Array.from(grouped.values()).map(entry => ({
    ownerActionId: entry.ownerActionId,
    gateId: entry.gateId,
    requiredRawEvidenceKinds: entry.requiredRawEvidenceKinds,
    evidenceFiles: entry.evidenceFiles,
    closureBoundary: {
      closureReviewDecision: {
        decisionArtifactRequired: true,
        plannedDecisionFileName: plannedClosureReviewDecisionFileName(entry.ownerActionId)
      }
    }
  }))
  return {
    submissionPackets,
    rows: submissionPackets.map(packet => ({
      ownerActionId: packet.ownerActionId,
      gateId: packet.gateId,
      status: 'missing-required-kinds',
      productGateClosed: false,
      requiredRawEvidenceKinds: packet.requiredRawEvidenceKinds,
      commands: {
        safePreflightCommand: CURRENT_OPERATOR_SAFE_PREFLIGHT_COMMANDS_BY_ACTION[packet.ownerActionId],
        defaultForbiddenCommands: CURRENT_OPERATOR_DEFAULT_FORBIDDEN_COMMANDS_BY_ACTION[packet.ownerActionId] ?? []
      },
      reviewChecklist: Array.from({ length: 10 }, (_, index) => `review-check-${index + 1}`),
      closureBoundary: {
        closureReviewDecision: {
          decisionArtifactRequired: true,
          plannedDecisionFileName: plannedClosureReviewDecisionFileName(packet.ownerActionId)
        }
      },
      submissionPacket: packet
    }))
  }
}

function fakeOperatorReadinessReport(templateFiles = fakeTemplateFiles()) {
  return {
    schemaVersion: 'devhub-r9-owner-evidence-operator-readiness-v1',
    allPassed: true,
    proofKind: 'r9-owner-evidence-operator-readiness',
    summary: {
      openGateCount: 7,
      ownerActionCount: 7,
      requiredRawEvidenceKindCount: 8,
      templateFileCount: 8,
      executionPackRowCount: 7,
      submissionPacketCount: 7,
      submissionPacketFileCount: 8,
      submissionPacketTemplateBindingCount: 8,
      submissionPacketUniqueFileNameCount: 16,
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
      requiredRawEvidenceSemanticRuleCount: CURRENT_OPERATOR_REQUIRED_SEMANTIC_RULE_COUNT,
      executionPackRowsWithSemanticReviewRules: 7,
      submissionPacketsWithSemanticReviewRules: 7,
      executionPackRowsWithPortableBoundArtifactPathRules: 7,
      submissionPacketsWithPortableBoundArtifactPathRules: 7,
      submissionPacketsWithActionDossierContext: 7,
      executionPackRowsWithClosureReviewDecisionBoundary: 7,
      submissionPacketsWithClosureReviewDecisionBoundary: 7,
      closureReviewDecisionFileCount: 7,
      closureReviewDecisionUniqueFileNameCount: 7,
      executionPackRowsWithSafeClosureReviewDecisionFileIdentity: 7,
      submissionPacketsWithSafeClosureReviewDecisionFileIdentity: 7
    },
    assertions: {
      templatePackCoversEveryRequiredKind: true,
      actionDossierRequiresActionSafePreflightCommandIdentities: true,
      actionDossierRequiresActionForbiddenCommandIdentities: true,
      operatorPlanCoversEveryOpenGate: true,
      operatorPlanSafePreflightCommandIdentitiesCurrent: true,
      operatorPlanDefaultForbiddenCommandIdentitiesCurrent: true,
      operatorPlanKeepsGateClosureFalse: true,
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
      executionPackUsesSafeClosureReviewDecisionFileIdentities: true
    },
    executionPack: fakeOperatorExecutionPack(templateFiles),
    selfTest: { caseCount: CURRENT_OPERATOR_READINESS_SELF_TEST_CASE_COUNT, failedCaseCount: 0 }
  }
}

function fakeActionDossierActions() {
  const flagsByOwnerActionId = {
    'R9-ACTION-ADMIN-ZERO-EGRESS-CAPTURE': [true, false, true, false, false, false],
    'R9-ACTION-CLAUDE-COMPLETION-THEN-30MIN-ORACLE': [false, false, false, true, false, false],
    'R9-ACTION-AI-CLI-120S-LIVE-MATRIX': [false, true, false, true, false, false],
    'R9-ACTION-AUTH-BACKED-30S-CONTENT-PROGRESS': [false, true, false, true, false, false],
    'R9-ACTION-TASKMGR-SIDE-BY-SIDE-RECORDING': [false, false, false, false, true, false],
    'R9-ACTION-WT-CONPTY-CROSS-VERSION-MATRIX': [false, true, false, false, false, true],
    'R9-ACTION-PDH-NATURALLY-AFFECTED-HOST': [false, false, false, false, false, true]
  }
  return REQUIRED_OWNER_ACTION_IDS.map((ownerActionId, index) => {
    const [
      requiresAdministrator,
      requiresVisibleTerminal,
      requiresPnpmDev,
      requiresAuthBackedCli,
      requiresManualRecording,
      requiresMultiHostMatrix
    ] = flagsByOwnerActionId[ownerActionId]
    return {
      id: REQUIRED_OPEN_GATE_IDS[index],
      ownerActionId,
      requiresAdministrator,
      requiresVisibleTerminal,
      requiresPnpmDev,
      requiresAuthBackedCli,
      requiresManualRecording,
      requiresMultiHostMatrix
    }
  })
}

function fakeActionDossierReport() {
  const completionGuard = fakeCompletionGuard()
  const actions = fakeActionDossierActions()
  return {
    schemaVersion: 'devhub-r9-open-gate-action-dossier-v1',
    proofKind: 'r9-open-gate-action-dossier',
    allPassed: true,
    sourceLedger: {
      path: CURRENT.readinessRefresh,
      readyToClaimR9Complete: false,
      openGateCount: 7,
      openGateIds: [...REQUIRED_OPEN_GATE_IDS],
      closedMachineGateCount: 12,
      completionGuard,
      selfTest: { caseCount: CURRENT_READINESS_SELF_TEST_CASE_COUNT, failedCaseCount: 0 }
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
    actions,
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
    selfTest: { caseCount: CURRENT_ACTION_DOSSIER_SELF_TEST_CASE_COUNT, failedCaseCount: 0 }
  }
}

function fakeCompletionAuditReport() {
  const completionGuard = fakeCompletionGuard()
  return {
    schemaVersion: 'devhub-r9-completion-audit-v1',
    proofKind: 'r9-completion-audit',
    allPassed: true,
    latestLedger: {
      path: CURRENT.readinessRefresh,
      expectedPath: CURRENT.readinessRefresh,
      selectionStrategy: 'current-open-gate-contract-sync-refresh-json',
      readyToClaimR9Complete: false,
      completionGuard,
      selfTest: { caseCount: CURRENT_READINESS_SELF_TEST_CASE_COUNT, failedCaseCount: 0 }
    },
    latestActionDossier: {
      path: CURRENT.actionDossier,
      expectedPath: CURRENT.actionDossier,
      selectionStrategy: 'current-open-gate-contract-sync-final-json',
      sourceLedger: { path: CURRENT.readinessRefresh },
      selfTest: { caseCount: CURRENT_ACTION_DOSSIER_SELF_TEST_CASE_COUNT, failedCaseCount: 0 }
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
      actionDossierRequiresActionSafePreflightCommandIdentities: true,
      actionDossierRequiresActionForbiddenCommandIdentities: true,
      actionDossierSafePreflightCommandIdentitiesCurrent: true,
      actionDossierDefaultForbiddenCommandIdentitiesCurrent: true,
      actionFlagsMatchRequiredExternalConditions: true,
      sensitiveActionsCarryForbiddenCommands: true,
      noActionClaimsCompletion: true
    },
    selfTest: { caseCount: CURRENT_COMPLETION_AUDIT_SELF_TEST_CASE_COUNT, failedCaseCount: 0 }
  }
}

function fakeDocPointerOwnerEvidenceOperatorReadinessRowSummary() {
  return {
    path: CURRENT.ownerEvidenceOperatorReadiness,
    passed: true,
    templateFileBindingDiskCheck: {
      passed: true,
      packetCount: REQUIRED_OWNER_ACTION_IDS.length,
      bindingCount: OWNER_EVIDENCE_TEMPLATE_SPECS.length,
      mismatchCount: 0
    },
    templateBindingsCurrent: true,
    operatorExecutionPackRows: {
      rowCount: REQUIRED_OWNER_ACTION_IDS.length,
      plannedFileNameCount: OWNER_EVIDENCE_TEMPLATE_SPECS.length * 2,
      uniquePlannedFileNameCount: OWNER_EVIDENCE_TEMPLATE_SPECS.length * 2,
      closureReviewDecisionFileNameCount: REQUIRED_OWNER_ACTION_IDS.length,
      uniqueClosureReviewDecisionFileNameCount: REQUIRED_OWNER_ACTION_IDS.length,
      totalSemanticRuleCount: CURRENT_OPERATOR_REQUIRED_SEMANTIC_RULE_COUNT,
      allRowsKeepProductGateOpen: true,
      allRowsRequireClosureReviewDecision: true,
      allRowsHaveReviewChecklist: true,
      allRowsHaveCurrentSafePreflightCommandIdentities: true,
      allRowsHaveCurrentDefaultForbiddenCommandIdentities: true,
      allRowsHaveCurrentClosureReviewDecisionFileNames: true,
      canonicalGateBindingsMirrored: true
    },
    operatorExecutionPackRowsMirrored: true,
    current: true
  }
}

function fakeDocPointerNoWindowSuiteRowSummary() {
  return {
    path: CURRENT.noWindowSuite,
    passed: true,
    allRequiredChildFreshnessFieldsPresent: true,
    childFreshness: Object.fromEntries(
      REQUIRED_CONTRACT_SYNC_DOC_POINTER_NO_WINDOW_SUITE_ROW_FIELDS.map(field => [field, true])
    ),
    temporaryWorkspaceCleanupPolicy: CURRENT_NO_WINDOW_SUITE_SUCCESS_WORKSPACE_CLEANUP_POLICY,
    temporaryWorkspaceCleanupAttempted: true,
    temporaryWorkspaceCleanupCleaned: true,
    temporaryWorkspaceCleanupPassed: true,
    childArtifactRetentionPolicy: CURRENT_NO_WINDOW_CHILD_ARTIFACT_RETENTION_POLICY,
    childArtifactRetentionProofCount: CURRENT_NO_WINDOW_TOTAL_PROOF_RUNS,
    childArtifactRetentionExpectedProofCount: CURRENT_NO_WINDOW_TOTAL_PROOF_RUNS,
    childArtifactRetentionMetadataRowCount: CURRENT_NO_WINDOW_TOTAL_PROOF_RUNS,
    childArtifactRetentionCleanedArtifactCount: CURRENT_NO_WINDOW_TOTAL_PROOF_RUNS,
    childArtifactRetentionRetainedArtifactCount: 0,
    childArtifactRetentionSummaryBoundCount: CURRENT_NO_WINDOW_TOTAL_PROOF_RUNS,
    childArtifactRetentionMetadataCurrent: true,
    ownerEvidenceSubmissionsChildSelfTestCaseCount: CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT,
    expectedOwnerEvidenceSubmissionsSelfTestCaseCount: CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT,
    openGateContractSyncChildOwnerReadinessSafePreflightProofCount: CURRENT_NO_WINDOW_REPEAT_COUNT,
    openGateContractSyncChildOwnerReadinessSafePreflightRowCount: CURRENT_NO_WINDOW_REPEAT_COUNT,
    expectedOpenGateContractSyncChildOwnerReadinessSafePreflightRowCount: CURRENT_NO_WINDOW_REPEAT_COUNT,
    current: true
  }
}

function fakeDocPointerOpenGateContractSyncRowSummary() {
  const closureState = fakeOwnerEvidenceClosureState()
  return {
    path: CURRENT.openGateContractSync,
    passed: true,
    currentContract: {
      ...closureState,
      ownerActionCount: 7,
      rawEvidenceKindCount: 8,
      closedMachineGateCount: CURRENT_CLOSED_MACHINE_GATE_COUNT,
      noWindowProofCountPerRound: 14,
      noWindowTotalProofRuns: 140,
      docPointerSelfTestCaseCount: CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT,
      docPointerCheckedDocumentCount: CURRENT_CHECKED_DOCUMENT_COUNT,
      docPointerCheckedDocumentIds: [...CURRENT_CHECKED_DOCUMENT_IDS],
      docPointerCheckedArtifactCount: CURRENT_CHECKED_ARTIFACT_COUNT,
      docPointerCheckedArtifactIds: [...CURRENT_CHECKED_ARTIFACT_IDS],
      docPointerPromptCurrentStatusPointersCurrent: true,
      docPointerPromptCurrentStatusPointerDocumentIds: [...CURRENT_PROMPT_STATUS_POINTER_DOCUMENT_IDS],
      docPointerPromptCurrentStatusPointerDocumentCount: CURRENT_PROMPT_STATUS_POINTER_DOCUMENT_IDS.length
    },
    selfTestCaseCount: CURRENT_OPEN_GATE_CONTRACT_SYNC_SELF_TEST_CASE_COUNT,
    selfTestFailedCaseCount: 0,
    docPointerSyncMatchesCanonicalContract: true,
    currentContractMirrored: true,
    docPointerOwnerEvidenceOperatorReadinessRow:
      fakeDocPointerOwnerEvidenceOperatorReadinessRowSummary(),
    docPointerOwnerEvidenceOperatorReadinessRowCurrent: true,
    docPointerNoWindowSuiteRow: fakeDocPointerNoWindowSuiteRowSummary(),
    docPointerNoWindowSuiteRowCurrent: true
  }
}

function fakeOpenGateContractSyncReport() {
  const closureState = fakeOwnerEvidenceClosureState()
  return {
    schemaVersion: 'devhub-r9-open-gate-contract-sync-proof-v1',
    allPassed: true,
    proofKind: 'r9-open-gate-contract-sync',
    currentContract: {
      ...closureState,
      ownerActionCount: 7,
      rawEvidenceKindCount: 8,
      closedMachineGateCount: CURRENT_CLOSED_MACHINE_GATE_COUNT,
      noWindowProofCountPerRound: 14,
      noWindowTotalProofRuns: 140,
      docPointerSelfTestCaseCount: CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT,
      docPointerCheckedDocumentCount: CURRENT_CHECKED_DOCUMENT_COUNT,
      docPointerCheckedDocumentIds: [...CURRENT_CHECKED_DOCUMENT_IDS],
      docPointerCheckedArtifactCount: CURRENT_CHECKED_ARTIFACT_COUNT,
      docPointerCheckedArtifactIds: [...CURRENT_CHECKED_ARTIFACT_IDS],
      docPointerPromptCurrentStatusPointersCurrent: true,
      docPointerPromptCurrentStatusPointerDocumentIds: [...CURRENT_PROMPT_STATUS_POINTER_DOCUMENT_IDS],
      docPointerPromptCurrentStatusPointerDocumentCount: CURRENT_PROMPT_STATUS_POINTER_DOCUMENT_IDS.length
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
    artifactValidation: {
      selection: {
        selectedFileNames: { ...CURRENT_OPEN_GATE_CONTRACT_SYNC_SELECTED_FILE_NAMES },
        selectedArtifactsAllPassed: Object.fromEntries(
          Object.keys(CURRENT_OPEN_GATE_CONTRACT_SYNC_SELECTED_FILE_NAMES).map(key => [key, true])
        ),
        selectedArtifactsPredicatePassed: Object.fromEntries(
          Object.keys(CURRENT_OPEN_GATE_CONTRACT_SYNC_SELECTED_FILE_NAMES).map(key => [key, true])
        )
      },
      checked: {
        docPointerSync: {
          keyFields: {
            ownerEvidenceOperatorReadinessRow:
              fakeDocPointerOwnerEvidenceOperatorReadinessRowSummary(),
            noWindowSuiteRow: fakeDocPointerNoWindowSuiteRowSummary(),
            promptCurrentStatusPointersCurrent: true,
            promptCurrentStatusPointerDocumentIds: [...CURRENT_PROMPT_STATUS_POINTER_DOCUMENT_IDS],
            promptCurrentStatusPointerDocumentCount: CURRENT_PROMPT_STATUS_POINTER_DOCUMENT_IDS.length
          }
        }
      }
    },
    selfTest: { caseCount: CURRENT_OPEN_GATE_CONTRACT_SYNC_SELF_TEST_CASE_COUNT, failedCaseCount: 0 }
  }
}

function fakeNoWindowCommandSafetyReport() {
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
      expectedProofScripts: [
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
      ],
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
        'verify-r9-owner-evidence-operator-readiness.mjs',
        'verify-r9-open-gate-contract-sync.mjs',
        'verify-r9-doc-pointer-sync.mjs'
      ],
      missingProofScripts: [],
      unexpectedProofScripts: [],
      forbiddenTokenViolations: []
    },
    selfTest: { caseCount: CURRENT_COMMAND_SAFETY_SELF_TEST_CASE_COUNT, failedCaseCount: 0 }
  }
}

function fakeProofWrapperTimeoutReport() {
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

function fakeNoWindowSuiteProofArtifactRetention() {
  return {
    policy: CURRENT_NO_WINDOW_CHILD_ARTIFACT_RETENTION_POLICY,
    artifactPathExistsAtWrite: true,
    artifactPathExistsAfterCleanup: false,
    artifactRetained: false,
    summaryBoundAtRun: true
  }
}

function withFakeNoWindowSuiteProofRetention(proof) {
  return {
    ...proof,
    artifactRetention: fakeNoWindowSuiteProofArtifactRetention()
  }
}

function withEmptyOwnerEvidenceClosureContract(report) {
  report.coverageMatrix = report.coverageMatrix ?? fakeOwnerEvidenceCoverageRows()
  report.submissions = report.submissions ?? []
  report.closureReviewDecisionSummaries = report.closureReviewDecisionSummaries ?? []
  report.closureReviewDecisionHashBindingContract = buildOwnerEvidenceClosureHashBindingContract(
    report.closureReviewDecisionSummaries,
    report.auditManifest
  )
  report.closureReviewDecisionContract = buildOwnerEvidenceClosureReviewContract({
    requiredActions: OWNER_EVIDENCE_COVERAGE_REQUIREMENTS,
    acceptedSubmissions: [],
    coverageMatrix: report.coverageMatrix,
    decisionSummaries: report.closureReviewDecisionSummaries,
    hashBindingContract: report.closureReviewDecisionHashBindingContract
  })
  report.assertions.closureReviewDecisionHashesMatchAcceptedEvidence = true
  report.assertions.closureReviewDecisionContractCurrent = true
  return report
}

function fakeArtifactJson() {
  const templateFiles = fakeTemplateFiles()
  const closureState = fakeOwnerEvidenceClosureState()
  const completionGuard = {
    allClosed: closureState.readyToClaimR9Complete,
    closedMachineGateCount: CURRENT_CLOSED_MACHINE_GATE_COUNT,
    ...closureState
  }
  const productGates = REQUIRED_OPEN_GATE_IDS.map(id => ({
    id,
    productGateClosed: false
  }))
  return {
    [CURRENT.templatePackProof]: withEmptyOwnerEvidenceClosureContract({
      allPassed: true,
      submissionDir: CURRENT.templatePackDir,
      submissionSummary: {
        discoveredSubmissionCount: 0,
        acceptedSubmissionCount: 0,
        schemaAcceptedSubmissionCount: 0,
        blockedSubmissionCount: 0,
        reviewRejectedSubmissionCount: 0,
        rejectedSubmissionCount: 0,
        templateErrorCount: 0,
        skippedTemplateFileCount: 8,
        skippedClosureReviewDecisionFileCount: 0,
        closureReviewDecisionErrorCount: 0,
        plannedFileIdentityMatchedSubmissionCount: 0,
        schemaAcceptedSubmissionsWithPlannedFileIdentities: 0,
        acceptedSubmissionsWithPlannedFileIdentities: 0
      },
      auditManifest: fakeAuditManifest({ skippedTemplateFileCount: 8 }),
      selfTest: { caseCount: CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT + 2, failedCaseCount: 0 },
      assertions: {
        acceptedSubmissionsHaveNoTemplatePlaceholders: true,
        acceptedSubmissionsHaveTimestampOrderedEvidence: true,
        acceptedSubmissionsMatchCurrentRevision: true,
        submissionsUsePlannedFileIdentities: true,
        acceptedSubmissionsMatchPlannedFileIdentities: true,
        auditManifestCoversEveryScannedFile: true,
        auditManifestHashesEveryScannedFile: true,
        auditManifestCountsMatchSummary: true,
        auditManifestAcceptedSubmissionsAreHashBound: true,
        noClosureReviewDecisionErrors: true,
        closureReviewDecisionFilesDoNotCountAsEvidence: true,
        templateFilesCarrySemanticReviewGuidance: true
      }
    }),
    [CURRENT.currentIncomingOwnerEvidence]: fakeOwnerEvidenceSubmissionsReport(),
    [CURRENT.ownerEvidenceOperatorReadiness]: fakeOperatorReadinessReport(templateFiles),
    [CURRENT.noWindowCommandSafety]: fakeNoWindowCommandSafetyReport(),
    [CURRENT.openGateContractSync]: fakeOpenGateContractSyncReport(),
    [CURRENT.noWindowSuite]: {
      allPassed: true,
      suite: {
        repeatCount: 10,
        proofCountPerRound: 14,
        totalProofRuns: 140,
        failedProofRunCount: 0,
        temporaryWorkspaceCleanup: {
          policy: CURRENT_NO_WINDOW_SUITE_SUCCESS_WORKSPACE_CLEANUP_POLICY,
          workspacePath: 'artifacts/r9-no-window-proof-suite/2026-07-03T00-00-00-000Z',
          workspaceRoot: 'artifacts/r9-no-window-proof-suite',
          reportPath: CURRENT.noWindowSuite,
          attempted: true,
          cleaned: true,
          skippedReason: null,
          passed: true
        },
        proofIdContract: {
          requiredProofIds: [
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
          ],
          requiredProofCount: 14,
          expectedRoundCount: 10,
          checkedRoundCount: 10,
          failedRoundCount: 0,
          failedRounds: [],
          failedRows: [],
          passed: true
        },
        childProofSelfTestCountContract: {
          proofIds: [
            'r9-no-window-command-safety',
            'r9-open-gate-action-dossier',
            'r9-completion-audit',
            'r9-owner-evidence-submissions',
            'r9-owner-evidence-operator-readiness',
            'r9-open-gate-contract-sync',
            'r9-doc-pointer-sync'
          ],
          expectedRoundCount: 10,
          expectedProofRunCount: 70,
          failedProofRunCount: 0,
          passed: true
        },
        operatorExecutionPackMirrorContract: {
          requiredProofIds: [...CURRENT_OPERATOR_EXECUTION_PACK_MIRROR_CONTRACT_PROOF_IDS],
          expectedRoundCount: 10,
          expectedProofRunCount: 40,
          failedProofRunCount: 0,
          actionDossierMirrorCount: 10,
          completionAuditLatestLedgerMirrorCount: 10,
          completionAuditActionDossierMirrorCount: 10,
          contractSyncOwnerReadinessMirrorCount: 10,
          docPointerNoWindowSuiteActionDossierMirrorCount: 10,
          docPointerNoWindowSuiteCompletionAuditMirrorCount: 10,
          docPointerNoWindowSuiteContractSyncMirrorCount: 10,
          docPointerTerminalMirrorOrBootstrapCount: 10,
          passed: true
        },
        visibleTerminalConsentChildContract: {
          expectedRoundCount: 10,
          proofCount: 10,
          passedProofCount: 10,
          failedProofRunCount: 0,
          failedRounds: [],
          failedProofRuns: [],
          passed: true
        },
        proofWrapperTimeoutsChildContract: {
          expectedRoundCount: 10,
          proofCount: 10,
          passedProofCount: 10,
          failedProofRunCount: 0,
          failedRounds: [],
          failedProofRuns: [],
          passed: true
        }
      },
      assertions: {
        proofIdsMatchCurrentContract: true,
        successWorkspaceCleanupSafe: true,
        childArtifactRetentionSemanticsCurrent: true,
        childProofSelfTestCountsCurrent: true,
        proofWrapperTimeoutsChildCurrent: true,
        visibleTerminalConsentChildCurrent: true,
        operatorExecutionPackMirrorContractCurrent: true
      },
      rounds: Array.from({ length: 10 }, (_, index) => ({
        round: index + 1,
        proofs: [
          {
            id: 'request-continue-policy',
            ok: true,
            proofSpecificContractOk: true,
            report: { allPassed: true }
          },
          {
            id: 'startup-no-false-complete',
            ok: true,
            proofSpecificContractOk: true,
            report: fakeStartupNoFalseCompleteReport()
          },
          {
            id: 'r9-real-cli-readiness',
            ok: true,
            proofSpecificContractOk: true,
            report: { allPassed: true }
          },
          {
            id: 'proof-wrapper-timeouts',
            ok: true,
            proofSpecificContractOk: true,
            report: fakeProofWrapperTimeoutReport()
          },
          {
            id: 'r9-no-window-command-safety',
            ok: true,
            proofSpecificContractOk: true,
            report: fakeNoWindowCommandSafetyReport()
          },
          {
            id: 'r9-open-gate-action-dossier',
            ok: true,
            proofSpecificContractOk: true,
            report: fakeActionDossierReport()
          },
          {
            id: 'r9-completion-audit',
            ok: true,
            proofSpecificContractOk: true,
            report: fakeCompletionAuditReport()
          },
          {
            id: 'visible-terminal-consent',
            ok: true,
            proofSpecificContractOk: true,
            report: fakeVisibleTerminalConsentReport()
          },
          {
            id: 'taskmgr-parity',
            ok: true,
            proofSpecificContractOk: true,
            report: fakeTaskmgrParityReport()
          },
          {
            id: 'zero-egress-readiness',
            ok: true,
            proofSpecificContractOk: true,
            report: { allPassed: true }
          },
          {
            id: 'r9-open-gate-contract-sync',
            ok: true,
            proofSpecificContractOk: true,
            report: fakeOpenGateContractSyncReport()
          },
          {
            id: 'r9-owner-evidence-submissions',
            ok: true,
            proofSpecificContractOk: true,
            report: fakeOwnerEvidenceSubmissionsReport()
          },
          {
            id: 'r9-owner-evidence-operator-readiness',
            ok: true,
            proofSpecificContractOk: true,
            report: fakeOperatorReadinessReport(templateFiles)
          },
          {
            id: 'r9-doc-pointer-sync',
            ok: true,
            proofSpecificContractOk: true,
            report: {
              documentCount: CURRENT_CHECKED_DOCUMENT_COUNT,
              checkedDocumentIds: [...CURRENT_CHECKED_DOCUMENT_IDS],
              checkedDocumentIdsMatchContract: true,
              artifactCount: CURRENT_CHECKED_ARTIFACT_COUNT,
              checkedArtifactIds: [...CURRENT_CHECKED_ARTIFACT_IDS],
              staleReferenceCounts: {
                rowCount: CURRENT_CHECKED_DOCUMENT_COUNT,
                rowsWithAllZero: CURRENT_CHECKED_DOCUMENT_COUNT,
                rowsWithMissingStaleReferenceCounts: 0,
                staleCurrentReferenceCountTotal: 0,
                staleDocPointerCountReferenceCountTotal: 0,
                staleEvidenceChainCountReferenceCountTotal: 0,
                allRowsExposeZeroStaleReferenceCounts: true
              }
            }
          }
        ].map(withFakeNoWindowSuiteProofRetention)
      }))
    },
    [CURRENT.readinessRefresh]: {
      allPassed: true,
      ...closureState,
      closedMachineGateCount: 12,
      completionGuard: structuredClone(completionGuard),
      gates: productGates.map(gate => ({ ...gate })),
      assertions: {
        ownerEvidenceOperatorReadinessPassed: true,
        ownerEvidenceOperatorReadinessRequiresIndependentClosureReviewDecision: true,
        ownerEvidenceClosureReviewContractCurrent: true,
        productGateClosuresMatchOwnerEvidenceClosureDecisions: true,
        openGateContractSyncGuardPassed: true,
        docPointerSyncGuardPassed: true,
        completionGuardMirrorsOwnerEvidenceSummary: true,
        topLevelCompletionSummaryMirrorsCompletionGuard: true
      },
      evidence: {
        r9OpenGateContractSync: {
          keyFields: {
            currentContract: {
              docPointerSelfTestCaseCount: CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT
            }
          }
        }
      },
      selfTest: { caseCount: CURRENT_READINESS_SELF_TEST_CASE_COUNT, failedCaseCount: 0 }
    },
    [CURRENT.actionDossier]: fakeActionDossierReport(),
    [CURRENT.completionAudit]: fakeCompletionAuditReport(),
    [CURRENT.finalReadiness]: {
      allPassed: true,
      ...closureState,
      closedMachineGateCount: 12,
      completionGuard: structuredClone(completionGuard),
      gates: [
        {
          id: 'R9_OWNER_EVIDENCE_OPERATOR_READINESS',
          currentEvidence: CURRENT_OPERATOR_READINESS_GATE_CURRENT_EVIDENCE
        },
        ...productGates.map(gate => ({ ...gate }))
      ],
      evidence: {
        r9OwnerEvidenceSubmissions: { path: CURRENT.currentIncomingOwnerEvidence },
        r9OwnerEvidenceOperatorReadiness: {
          path: CURRENT.ownerEvidenceOperatorReadiness,
          keyFields: {
            executionPackRows: {
              rowCount: 7,
              plannedFileNameCount: 16,
              uniquePlannedFileNameCount: 16,
              closureReviewDecisionFileNameCount: 7,
              uniqueClosureReviewDecisionFileNameCount: 7,
              rows: expectedOperatorExecutionPackRows().map(row => ({
                ...row,
                status: 'missing-required-kinds',
                productGateClosed: false,
                reviewChecklistItemCount: 10,
                defaultForbiddenCommandCount: row.defaultForbiddenCommands.length,
                closureReviewDecisionRequired: true
              })),
              allRowsKeepProductGateOpen: true,
              allRowsRequireClosureReviewDecision: true,
              allRowsHaveReviewChecklist: true,
              allRowsHaveCurrentSafePreflightCommandIdentities: true,
              allRowsHaveCurrentDefaultForbiddenCommandIdentities: true,
              allRowsHaveCurrentClosureReviewDecisionFileNames: true,
              totalSemanticRuleCount: CURRENT_OPERATOR_REQUIRED_SEMANTIC_RULE_COUNT
            }
          }
        },
        r9NoWindowProofSuite10x: { path: CURRENT.noWindowSuite },
        r9OpenGateContractSync: {
          path: CURRENT.openGateContractSync,
          keyFields: {
            currentContract: {
              docPointerSelfTestCaseCount: CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT
            }
          }
        },
        r9DocPointerSync: {
          path: CURRENT_DOC_POINTER_SYNC_FINAL_PATH,
          keyFields: {
            openGateContractSyncRow: fakeDocPointerOpenGateContractSyncRowSummary()
          }
        }
      },
      terminalArtifactOrdering: {
        terminalArtifactId: 'r9-open-gates-readiness',
        terminalArtifactPath: CURRENT.finalReadiness,
        terminalArtifactRole: 'terminal-canonical-output',
        selectedDocPointerArtifactId: 'r9-doc-pointer-sync',
        selectedDocPointerArtifactPath: CURRENT_DOC_POINTER_SYNC_FINAL_PATH,
        selectedDocPointerArtifactFileName: CURRENT_DOC_POINTER_SYNC_FINAL_FILE_NAME,
        selectedDocPointerSelectionStrategy: 'current-operator-readiness-final-json',
        selectedDocPointerDiskArtifactBindingCurrent: true,
        selectedDocPointerIsTerminalInput: true,
        docPointerFinalReadinessRowPath: CURRENT.finalReadiness,
        docPointerFinalReadinessRowPassed: true,
        docPointerFinalReadinessRowBootstrapDeferred: false,
        docPointerFinalReadinessRowTopLevelCompletionSummaryMirrored: true,
        docPointerFinalReadinessRowBindingCapturedBeforeTerminalWrite: true,
        docPointerFinalReadinessRowBindingSha256: 'd'.repeat(64),
        docPointerFinalReadinessRowBindingMtime: '2026-06-09T02:10:00.000Z',
        rule: 'Final readiness is the terminal canonical output written after the selected doc-pointer artifact. The selected doc-pointer disk binding must be current, while its final-readiness checked row is a pre-terminal semantic mirror rather than a post-write bidirectional SHA binding.'
      },
      assertions: {
        ownerEvidenceOperatorReadinessPassed: true,
        ownerEvidenceOperatorReadinessRequiresIndependentClosureReviewDecision: true,
        ownerEvidenceClosureReviewContractCurrent: true,
        productGateClosuresMatchOwnerEvidenceClosureDecisions: true,
        openGateContractSyncGuardPassed: true,
        docPointerSyncGuardPassed: true,
        completionGuardMirrorsOwnerEvidenceSummary: true,
        topLevelCompletionSummaryMirrorsCompletionGuard: true,
        terminalArtifactOrderingRecordedTruthfully: true,
        canonicalArtifactFailedSidecarsAbsent: true,
        canonicalArtifactTransientReportsAbsent: true,
        currentEvidenceDiskArtifactBindingsCurrent: true
      },
      artifactHygiene: {
        failedSidecarCount: 0,
        failedSidecarPaths: [],
        failedSidecarPathLimit: 20,
        transientArtifactCount: 0,
        transientArtifactPaths: [],
        transientArtifactPathLimit: 20,
        requiresManualInspectionAndRemoval: false
      },
      selfTest: { caseCount: CURRENT_READINESS_SELF_TEST_CASE_COUNT, failedCaseCount: 0 }
    }
  }
}

function fakeDocs() {
  const allCurrentPaths = [
    CURRENT.templatePackDir,
    CURRENT.templatePackProof,
    CURRENT.currentIncomingOwnerEvidence,
    CURRENT.ownerEvidenceOperatorReadiness,
    CURRENT.noWindowSuite,
    CURRENT.noWindowCommandSafety,
    CURRENT.openGateContractSync,
    CURRENT.readinessRefresh,
    CURRENT.actionDossier,
    CURRENT.completionAudit,
    CURRENT.finalReadiness
  ].join('\n')

  return Object.fromEntries(DOCS.map(doc => {
    const requiredText = doc.required.join('\n')
    const historicalAppendix = doc.id === 'completion-report'
      ? `\n## 48. 2026-06-08 owner evidence per-action template generator (historical; superseded by §49)\n${STALE_TEMPLATE_PACK_TOKENS.join('\n')}\n`
      : ''
    return [doc.id, `${allCurrentPaths}\n${requiredText}\n${historicalAppendix}`]
  }))
}

function runValidationWithFixtures({
  artifacts = fakeArtifactJson(),
  docs = fakeDocs(),
  templateFiles = 8,
  templateFilesByPath = fakeTemplateFiles(),
  artifactFilesByPath = null,
  allowFinalReadinessRefreshBootstrap = false,
  allowDocPointerRefreshBootstrap = false
} = {}) {
  const normalizedArtifactFilesByPath = artifactFilesByPath ?? Object.fromEntries(
    Object.entries(artifacts).map(([relativePath, json]) => [
      relativePath,
      {
        content: `${JSON.stringify(json, null, 2)}\n`,
        mtime: '2026-06-09T02:00:00.000Z'
      }
    ])
  )
  const fileContentForPath = relativePath => {
    if (Object.hasOwn(templateFilesByPath, relativePath)) {
      return templateFilesByPath[relativePath].content
    }
    if (Object.hasOwn(normalizedArtifactFilesByPath, relativePath)) {
      return normalizedArtifactFilesByPath[relativePath].content
    }
    return ''
  }
  const fileMtimeForPath = relativePath => {
    if (Object.hasOwn(templateFilesByPath, relativePath)) {
      return templateFilesByPath[relativePath].mtime
    }
    if (Object.hasOwn(normalizedArtifactFilesByPath, relativePath)) {
      return normalizedArtifactFilesByPath[relativePath].mtime
    }
    return 0
  }
  const artifactOptions = {
    readJsonByPath: relativePath => artifacts[relativePath],
    existsByPath: relativePath =>
      relativePath === CURRENT.templatePackDir ||
      Object.hasOwn(artifacts, relativePath) ||
      Object.hasOwn(templateFilesByPath, relativePath) ||
      Object.hasOwn(normalizedArtifactFilesByPath, relativePath),
    listDirByPath: relativePath => {
      if (relativePath !== CURRENT.templatePackDir) return []
      if (templateFiles !== 8) return Array.from({ length: templateFiles }, (_, index) => `template-${index + 1}.template.json`)
      return Object.keys(templateFilesByPath).map(filePath => fileNameForRelativePath(filePath)).sort()
    },
    readFileByPath: relativePath => Buffer.from(fileContentForPath(relativePath), 'utf8'),
    statByPath: relativePath => ({
      size: Buffer.byteLength(fileContentForPath(relativePath), 'utf8'),
      mtime: new Date(fileMtimeForPath(relativePath))
    }),
    allowFinalReadinessRefreshBootstrap,
    allowDocPointerRefreshBootstrap
  }
  const documentOptions = {
    readDocBySpec: doc => docs[doc.id]
  }
  return buildReport({ artifactOptions, documentOptions })
}

function assertSelfTestReportPassed(report, context) {
  assert.equal(
    report.allPassed,
    true,
    `${context}: ${JSON.stringify((report.failures ?? []).slice(0, 20), null, 2)}`
  )
}

function runSelfTest({ quiet = false } = {}) {
  const cases = [
    {
      name: 'base current pointer set passes',
      run: () => {
        const report = runValidationWithFixtures()
        assertSelfTestReportPassed(report, 'base current pointer set passes')
        assert.equal(report.checkedDocuments, CURRENT_CHECKED_DOCUMENT_COUNT)
        assert.equal(report.checkedArtifacts, CURRENT_CHECKED_ARTIFACT_COUNT)
        assert.deepEqual(report.checkedArtifactIds, CURRENT_CHECKED_ARTIFACT_IDS)
        assert.equal(report.assertions.checkedDocumentCountMatchesContract, true)
        assert.equal(report.assertions.checkedArtifactCountMatchesContract, true)
        assert.equal(report.assertions.checkedArtifactIdsMatchContract, true)
        assert.equal(report.assertions.promptCurrentStatusPointersCurrent, true)
        assert.equal(report.promptCurrentStatusPointers.checkedDocumentCount, CURRENT_PROMPT_STATUS_POINTER_DOCUMENT_IDS.length)
        assert.deepEqual(report.promptCurrentStatusPointers.checkedDocumentIds, CURRENT_PROMPT_STATUS_POINTER_DOCUMENT_IDS)
        assert.equal(report.promptCurrentStatusPointers.current, true)
        const checkedDocIds = report.documentValidation.checked.map(row => row.id)
        for (const docId of CURRENT_DOC_POINTER_EXPANDED_DOC_IDS) {
          assert.equal(checkedDocIds.includes(docId), true)
        }
        assert.equal(report.assertions.currentIncomingOwnerEvidenceReadmeObservationKeysCurrent, true)
        assert.equal(report.assertions.noWindowSuiteSuccessWorkspaceCleanupSafe, true)
        assert.equal(
          report.artifactValidation.checked.find(row => row.id === 'no-window-suite')
            ?.childArtifactRetentionSemanticsCurrent,
          true
        )
        assert.equal(report.assertions.noWindowSuiteDocPointerChildStaleReferenceCountsCurrent, true)
        assert.equal(report.assertions.noWindowSuiteDocPointerChildCheckedDocumentIdsCurrent, true)
        assert.equal(report.assertions.noWindowSuiteOpenGateContractSyncChildArtifactSelectionCurrent, true)
        assert.equal(
          report.assertions.noWindowSuiteOpenGateContractSyncChildOwnerReadinessSafePreflightRowsCurrent,
          true
        )
        assert.equal(report.assertions.noWindowSuiteDocPointerChildCheckedArtifactIdsCurrent, true)
        const artifactRowsWithDiskBindings = report.artifactValidation.checked.filter(row => row.id !== 'template-pack-dir')
        assert.equal(artifactRowsWithDiskBindings.length, CURRENT_CHECKED_ARTIFACT_COUNT - 1)
        for (const row of artifactRowsWithDiskBindings) {
          assert.equal(row.diskArtifactBinding?.path, row.path)
          assert.equal(row.diskArtifactBinding?.fileName, fileNameForRelativePath(row.path))
          assert.match(row.diskArtifactBinding?.sha256, /^[a-f0-9]{64}$/u)
          assert.equal(Number.isInteger(row.diskArtifactBinding?.sizeBytes), true)
          assert.equal(row.diskArtifactBinding.sizeBytes > 0, true)
          assert.equal(Number.isNaN(Date.parse(row.diskArtifactBinding?.mtime)), false)
        }
        assert.equal(
          report.artifactValidation.checked.find(row => row.id === 'no-window-suite')?.docPointerChildStaleReferenceCountsCurrent,
          true
        )
        assert.equal(
          report.artifactValidation.checked.find(row => row.id === 'no-window-suite')?.docPointerChildCheckedDocumentIdsCurrent,
          true
        )
        assert.equal(
          report.artifactValidation.checked.find(row => row.id === 'no-window-suite')?.docPointerChildCheckedArtifactIdsCurrent,
          true
        )
        assert.equal(
          report.artifactValidation.checked.find(row => row.id === 'no-window-suite')?.successWorkspaceCleanupSafe,
          true
        )
        assert.equal(
          report.artifactValidation.checked.find(row => row.id === 'no-window-suite')?.temporaryWorkspaceCleanupAttempted,
          true
        )
        assert.equal(
          report.artifactValidation.checked.find(row => row.id === 'no-window-suite')?.temporaryWorkspaceCleanupCleaned,
          true
        )
        assert.equal(
          report.artifactValidation.checked.find(row => row.id === 'no-window-suite')?.temporaryWorkspaceCleanupPassed,
          true
        )
        assert.equal(
          report.artifactValidation.checked.find(row => row.id === 'no-window-suite')
            ?.openGateContractSyncChildArtifactSelectionCurrent,
          true
        )
        assert.equal(
          report.artifactValidation.checked.find(row => row.id === 'no-window-suite')
            ?.openGateContractSyncChildOwnerReadinessSafePreflightProofCount,
          CURRENT_NO_WINDOW_REPEAT_COUNT
        )
        assert.equal(
          report.artifactValidation.checked.find(row => row.id === 'no-window-suite')
            ?.openGateContractSyncChildOwnerReadinessSafePreflightRowCount,
          CURRENT_NO_WINDOW_REPEAT_COUNT
        )
        assert.equal(
          report.artifactValidation.checked.find(row => row.id === 'no-window-suite')
            ?.expectedOpenGateContractSyncChildOwnerReadinessSafePreflightRowCount,
          CURRENT_NO_WINDOW_REPEAT_COUNT
        )
        assert.equal(
          report.artifactValidation.checked.find(row => row.id === 'no-window-suite')
            ?.openGateContractSyncChildOwnerReadinessSafePreflightRowsCurrent,
          true
        )
        const commandSafetyRow = report.artifactValidation.checked.find(row => row.id === 'no-window-command-safety')
        assert.equal(commandSafetyRow?.path, CURRENT.noWindowCommandSafety)
        assert.equal(commandSafetyRow?.passed, true)
        assert.equal(commandSafetyRow?.actualProofScriptsIncludeContractSync, true)
        assert.equal(commandSafetyRow?.actualProofScriptsIncludeOperatorReadiness, true)
        assert.equal(commandSafetyRow?.actualProofScriptsIncludeDocPointer, true)
        const operatorReadinessRow = report.artifactValidation.checked
          .find(row => row.id === 'owner-evidence-operator-readiness')
        assert.equal(operatorReadinessRow?.path, CURRENT.ownerEvidenceOperatorReadiness)
        assert.equal(operatorReadinessRow?.passed, true)
        assert.equal(operatorReadinessRow?.operatorExecutionPackRows?.rowCount, 7)
        assert.equal(operatorReadinessRow?.operatorExecutionPackRows?.submissionPacketCount, 7)
        assert.equal(operatorReadinessRow?.operatorExecutionPackRows?.submissionPacketFileCount, 8)
        assert.equal(operatorReadinessRow?.operatorExecutionPackRows?.plannedFileNameCount, 16)
        assert.equal(operatorReadinessRow?.operatorExecutionPackRows?.uniquePlannedFileNameCount, 16)
        assert.equal(
          operatorReadinessRow?.operatorExecutionPackRows?.totalSemanticRuleCount,
          CURRENT_OPERATOR_REQUIRED_SEMANTIC_RULE_COUNT
        )
        assert.equal(operatorReadinessRow?.operatorExecutionPackRows?.allRowsKeepProductGateOpen, true)
        assert.equal(operatorReadinessRow?.operatorExecutionPackRows?.allRowsRequireClosureReviewDecision, true)
        assert.equal(operatorReadinessRow?.operatorExecutionPackRows?.allRowsHaveReviewChecklist, true)
        assert.equal(operatorReadinessRow?.operatorExecutionPackRows?.allRowsHaveCurrentSafePreflightCommandIdentities, true)
        assert.equal(operatorReadinessRow?.operatorExecutionPackRows?.allRowsHaveCurrentDefaultForbiddenCommandIdentities, true)
        assert.equal(operatorReadinessRow?.operatorExecutionPackRows?.allRowsHaveCurrentClosureReviewDecisionFileNames, true)
        assert.equal(operatorReadinessRow?.operatorExecutionPackRows?.closureReviewDecisionFileNameCount, REQUIRED_OWNER_ACTION_IDS.length)
        assert.equal(operatorReadinessRow?.operatorExecutionPackRows?.uniqueClosureReviewDecisionFileNameCount, REQUIRED_OWNER_ACTION_IDS.length)
        assert.equal(operatorReadinessRow?.operatorExecutionPackRows?.canonicalGateBindingsMirrored, true)
        assert.equal(operatorReadinessRow?.operatorExecutionPackRowsMirrored, true)
        const submittedExecutionPackRows = JSON.parse(JSON.stringify(
          operatorReadinessRow.operatorExecutionPackRows
        ))
        const submittedExecutionPackRow = submittedExecutionPackRows.rows.find(row =>
          row.ownerActionId === 'R9-ACTION-CLAUDE-COMPLETION-THEN-30MIN-ORACLE'
        )
        submittedExecutionPackRow.status = 'all-required-kinds-submitted'
        assert.equal(operatorExecutionPackRowsSummaryCurrent(submittedExecutionPackRows), true)
        submittedExecutionPackRow.status = 'unexpected-status'
        assert.equal(operatorExecutionPackRowsSummaryCurrent(submittedExecutionPackRows), false)
        const acceptedEvidenceArtifacts = fakeArtifactJson()
        const acceptedEvidenceFinalReadiness = acceptedEvidenceArtifacts[CURRENT.finalReadiness]
        acceptedEvidenceFinalReadiness.acceptedSubmissionCount = 2
        acceptedEvidenceFinalReadiness.completionGuard.acceptedSubmissionCount = 2
        acceptedEvidenceFinalReadiness.gates
          .find(gate => gate.id === 'R9_OWNER_EVIDENCE_OPERATOR_READINESS')
          .currentEvidence = CURRENT_OPERATOR_READINESS_GATE_CURRENT_EVIDENCE
            .replace('accepted evidence at 0', 'accepted evidence at 2')
        const acceptedEvidenceSummary =
          finalReadinessOperatorReadinessGateCurrentEvidenceSummary(acceptedEvidenceFinalReadiness)
        assert.equal(acceptedEvidenceSummary.acceptedSubmissionCount, 2)
        assert.equal(acceptedEvidenceSummary.completionGuardAcceptedSubmissionCount, 2)
        assert.equal(acceptedEvidenceSummary.acceptedSubmissionCountMirrored, true)
        assert.equal(acceptedEvidenceSummary.requiredTokens.includes('accepted evidence at 2'), true)
        assert.equal(acceptedEvidenceSummary.currentEvidenceMirrorsExecutionPackCounts, true)
        acceptedEvidenceFinalReadiness.completionGuard.acceptedSubmissionCount = 1
        assert.equal(
          finalReadinessOperatorReadinessGateCurrentEvidenceSummary(acceptedEvidenceFinalReadiness)
            .currentEvidenceMirrorsExecutionPackCounts,
          false
        )
        const contractSyncRow = report.artifactValidation.checked.find(row => row.id === 'open-gate-contract-sync')
        assert.equal(contractSyncRow?.path, CURRENT.openGateContractSync)
        assert.equal(contractSyncRow?.passed, true)
        assert.equal(contractSyncRow?.currentContract?.openGateCount, 7)
        assert.equal(contractSyncRow?.currentContract?.ownerActionCount, 7)
        assert.equal(contractSyncRow?.currentContract?.rawEvidenceKindCount, 8)
        assert.equal(contractSyncRow?.currentContract?.closedMachineGateCount, CURRENT_CLOSED_MACHINE_GATE_COUNT)
        assert.equal(contractSyncRow?.currentContract?.noWindowProofCountPerRound, 14)
        assert.equal(contractSyncRow?.currentContract?.noWindowTotalProofRuns, 140)
        assert.equal(
          contractSyncRow?.currentContract?.docPointerSelfTestCaseCount,
          CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT
        )
        assert.equal(contractSyncRow?.currentContract?.docPointerCheckedDocumentCount, CURRENT_CHECKED_DOCUMENT_COUNT)
        assert.deepEqual(contractSyncRow?.currentContract?.docPointerCheckedDocumentIds, CURRENT_CHECKED_DOCUMENT_IDS)
        assert.equal(contractSyncRow?.currentContract?.docPointerCheckedArtifactCount, CURRENT_CHECKED_ARTIFACT_COUNT)
        assert.deepEqual(contractSyncRow?.currentContract?.docPointerCheckedArtifactIds, CURRENT_CHECKED_ARTIFACT_IDS)
        assert.equal(
          contractSyncRow?.currentContract?.docPointerPromptCurrentStatusPointersCurrent,
          true
        )
        assert.deepEqual(
          contractSyncRow?.currentContract?.docPointerPromptCurrentStatusPointerDocumentIds,
          CURRENT_PROMPT_STATUS_POINTER_DOCUMENT_IDS
        )
        assert.equal(
          contractSyncRow?.currentContract?.docPointerPromptCurrentStatusPointerDocumentCount,
          CURRENT_PROMPT_STATUS_POINTER_DOCUMENT_IDS.length
        )
        assert.equal(contractSyncRow?.currentContract?.allRequiredKindsSubmittedOwnerActionCount, 0)
        assert.deepEqual(contractSyncRow?.currentContract?.allRequiredKindsSubmittedOwnerActionIds, [])
        assert.equal(contractSyncRow?.currentContract?.missingOwnerActionCount, 7)
        assert.deepEqual(contractSyncRow?.currentContract?.missingOwnerActionIds, REQUIRED_OWNER_ACTION_IDS)
        const wrongContractDocIdArtifacts = fakeArtifactJson()
        wrongContractDocIdArtifacts[CURRENT.openGateContractSync].currentContract.docPointerCheckedDocumentIds[0] =
          'wrong-doc-pointer-id'
        const wrongContractDocIdReport = runValidationWithFixtures({ artifacts: wrongContractDocIdArtifacts })
        assert.equal(
          wrongContractDocIdReport.allPassed,
          false,
          'doc-pointer artifact row must reject a contract-sync currentContract with a wrong checked document id'
        )
        const wrongContractArtifactIdArtifacts = fakeArtifactJson()
        wrongContractArtifactIdArtifacts[CURRENT.openGateContractSync].currentContract.docPointerCheckedArtifactIds[0] =
          'wrong-doc-pointer-artifact-id'
        const wrongContractArtifactIdReport = runValidationWithFixtures({ artifacts: wrongContractArtifactIdArtifacts })
        assert.equal(
          wrongContractArtifactIdReport.allPassed,
          false,
          'doc-pointer artifact row must reject a contract-sync currentContract with a wrong checked artifact id'
        )
        const wrongContractPromptStatusArtifacts = fakeArtifactJson()
        wrongContractPromptStatusArtifacts[CURRENT.openGateContractSync]
          .currentContract.docPointerPromptCurrentStatusPointerDocumentIds = ['master-prd', 'task-prd']
        const wrongContractPromptStatusReport = runValidationWithFixtures({
          artifacts: wrongContractPromptStatusArtifacts
        })
        assert.equal(
          wrongContractPromptStatusReport.allPassed,
          false,
          'doc-pointer artifact row must reject a contract-sync currentContract with wrong prompt current-status document ids'
        )
        assert.equal(
          contractSyncRow?.selfTestCaseCount,
          CURRENT_OPEN_GATE_CONTRACT_SYNC_SELF_TEST_CASE_COUNT
        )
        assert.equal(contractSyncRow?.selfTestFailedCaseCount, 0)
        assert.equal(contractSyncRow?.docPointerSyncMatchesCanonicalContract, true)
        assert.equal(
          contractSyncRow?.docPointerOwnerEvidenceOperatorReadinessRow?.path,
          CURRENT.ownerEvidenceOperatorReadiness
        )
        assert.equal(contractSyncRow?.docPointerOwnerEvidenceOperatorReadinessRow?.passed, true)
        assert.equal(contractSyncRow?.docPointerOwnerEvidenceOperatorReadinessRow?.templateBindingsCurrent, true)
        assert.equal(
          contractSyncRow?.docPointerOwnerEvidenceOperatorReadinessRow?.templateFileBindingDiskCheck?.packetCount,
          REQUIRED_OWNER_ACTION_IDS.length
        )
        assert.equal(
          contractSyncRow?.docPointerOwnerEvidenceOperatorReadinessRow?.templateFileBindingDiskCheck?.bindingCount,
          OWNER_EVIDENCE_TEMPLATE_SPECS.length
        )
        assert.equal(
          contractSyncRow?.docPointerOwnerEvidenceOperatorReadinessRow?.templateFileBindingDiskCheck?.mismatchCount,
          0
        )
        assert.equal(
          contractSyncRow?.docPointerOwnerEvidenceOperatorReadinessRow?.operatorExecutionPackRowsMirrored,
          true
        )
        assert.equal(
          contractSyncRow?.docPointerOwnerEvidenceOperatorReadinessRow?.operatorExecutionPackRows?.rowCount,
          REQUIRED_OWNER_ACTION_IDS.length
        )
        assert.equal(
          contractSyncRow?.docPointerOwnerEvidenceOperatorReadinessRow?.operatorExecutionPackRows?.plannedFileNameCount,
          OWNER_EVIDENCE_TEMPLATE_SPECS.length * 2
        )
        assert.equal(
          contractSyncRow?.docPointerOwnerEvidenceOperatorReadinessRow?.operatorExecutionPackRows?.totalSemanticRuleCount,
          CURRENT_OPERATOR_REQUIRED_SEMANTIC_RULE_COUNT
        )
        assert.equal(contractSyncRow?.docPointerOwnerEvidenceOperatorReadinessRow?.current, true)
        assert.equal(contractSyncRow?.docPointerNoWindowSuiteRow?.path, CURRENT.noWindowSuite)
        assert.equal(contractSyncRow?.docPointerNoWindowSuiteRow?.passed, true)
        assert.equal(contractSyncRow?.docPointerNoWindowSuiteRow?.allRequiredChildFreshnessFieldsPresent, true)
        assert.equal(
          contractSyncRow?.docPointerNoWindowSuiteRow
            ?.openGateContractSyncChildOwnerReadinessSafePreflightProofCount,
          CURRENT_NO_WINDOW_REPEAT_COUNT
        )
        assert.equal(
          contractSyncRow?.docPointerNoWindowSuiteRow
            ?.openGateContractSyncChildOwnerReadinessSafePreflightRowCount,
          CURRENT_NO_WINDOW_REPEAT_COUNT
        )
        assert.equal(contractSyncRow?.docPointerNoWindowSuiteRow?.current, true)
        const missingContractSyncSummaryArtifacts = fakeArtifactJson()
        delete missingContractSyncSummaryArtifacts[CURRENT.openGateContractSync]
          .artifactValidation.checked.docPointerSync.keyFields.ownerEvidenceOperatorReadinessRow
        const missingContractSyncSummaryReport = runValidationWithFixtures({ artifacts: missingContractSyncSummaryArtifacts })
        assert.equal(
          missingContractSyncSummaryReport.allPassed,
          false,
          'doc-pointer must reject contract-sync artifacts that do not expose the owner-readiness checked-row summary'
        )
        assert.match(
          JSON.stringify(missingContractSyncSummaryReport.failures),
          /owner-readiness checked-row summary/u
        )
        const missingContractSyncNoWindowSummaryArtifacts = fakeArtifactJson()
        delete missingContractSyncNoWindowSummaryArtifacts[CURRENT.openGateContractSync]
          .artifactValidation.checked.docPointerSync.keyFields.noWindowSuiteRow
        const missingContractSyncNoWindowSummaryReport =
          runValidationWithFixtures({ artifacts: missingContractSyncNoWindowSummaryArtifacts })
        assert.equal(
          missingContractSyncNoWindowSummaryReport.allPassed,
          false,
          'doc-pointer must reject contract-sync artifacts that do not expose the no-window-suite checked-row summary'
        )
        assert.match(
          JSON.stringify(missingContractSyncNoWindowSummaryReport.failures),
          /no-window-suite checked-row summary/u
        )
        const finalReadinessRow = report.artifactValidation.checked.find(row => row.id === 'final-readiness')
        assert.equal(finalReadinessRow?.currentEvidenceDiskArtifactBindingsCurrent, true)
        assert.equal(finalReadinessRow?.docPointerOpenGateContractSyncRow?.path, CURRENT.openGateContractSync)
        assert.equal(finalReadinessRow?.docPointerOpenGateContractSyncRow?.passed, true)
        assert.equal(finalReadinessRow?.docPointerOpenGateContractSyncRow?.mirrored, true)
        assert.equal(
          finalReadinessRow?.docPointerOpenGateContractSyncRow?.currentContract?.docPointerSelfTestCaseCount,
          CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT
        )
        assert.equal(
          finalReadinessRow
            ?.docPointerOpenGateContractSyncRow
            ?.docPointerOwnerEvidenceOperatorReadinessRowCurrent,
          true
        )
        assert.equal(
          finalReadinessRow
            ?.docPointerOpenGateContractSyncRow
            ?.docPointerOwnerEvidenceOperatorReadinessRow
            ?.current,
          true
        )
        assert.equal(
          finalReadinessRow
            ?.docPointerOpenGateContractSyncRow
            ?.docPointerOwnerEvidenceOperatorReadinessRow
            ?.operatorExecutionPackRows
            ?.totalSemanticRuleCount,
          CURRENT_OPERATOR_REQUIRED_SEMANTIC_RULE_COUNT
        )
        assert.equal(
          finalReadinessRow
            ?.docPointerOpenGateContractSyncRow
            ?.docPointerNoWindowSuiteRowCurrent,
          true
        )
        assert.equal(
          finalReadinessRow
            ?.docPointerOpenGateContractSyncRow
            ?.docPointerNoWindowSuiteRow
            ?.current,
          true
        )
        assert.equal(
          finalReadinessRow
            ?.docPointerOpenGateContractSyncRow
            ?.docPointerNoWindowSuiteRow
            ?.openGateContractSyncChildOwnerReadinessSafePreflightRowCount,
          CURRENT_NO_WINDOW_REPEAT_COUNT
        )
        assert.equal(finalReadinessRow?.operatorExecutionPackRowsMirrored, true)
        assert.equal(
          finalReadinessRow?.operatorReadinessGateCurrentEvidence?.currentEvidenceMirrorsExecutionPackCounts,
          true
        )
        assert.deepEqual(finalReadinessRow?.operatorReadinessGateCurrentEvidence?.missingTokens, [])
        assert.equal(finalReadinessRow?.topLevelCompletionSummary?.mirrored, true)
        assert.equal(finalReadinessRow?.topLevelCompletionSummary?.acceptedSubmissionCount, 0)
        assert.equal(finalReadinessRow?.topLevelCompletionSummary?.schemaAcceptedSubmissionCount, 0)
        assert.equal(finalReadinessRow?.topLevelCompletionSummary?.missingOwnerActionCount, 7)
        assert.deepEqual(finalReadinessRow?.topLevelCompletionSummary?.missingOwnerActionIds, REQUIRED_OWNER_ACTION_IDS)
        assert.equal(finalReadinessRow?.terminalArtifactOrdering?.current, true)
        assert.equal(finalReadinessRow?.terminalArtifactOrdering?.terminalArtifactId, 'r9-open-gates-readiness')
        assert.equal(finalReadinessRow?.terminalArtifactOrdering?.terminalArtifactPath, CURRENT.finalReadiness)
        assert.equal(finalReadinessRow?.terminalArtifactOrdering?.terminalArtifactRole, 'terminal-canonical-output')
        assert.equal(
          finalReadinessRow?.terminalArtifactOrdering?.selectedDocPointerArtifactPath,
          CURRENT_DOC_POINTER_SYNC_FINAL_PATH
        )
        assert.equal(
          finalReadinessRow?.terminalArtifactOrdering?.selectedDocPointerArtifactFileName,
          CURRENT_DOC_POINTER_SYNC_FINAL_FILE_NAME
        )
        assert.equal(
          finalReadinessRow?.terminalArtifactOrdering?.docPointerFinalReadinessRowBindingCapturedBeforeTerminalWrite,
          true
        )
      }
    },
    {
      name: 'final readiness terminal ordering accepts only bounded doc-pointer refresh bootstrap',
      run: () => {
        const artifacts = fakeArtifactJson()
        const ordering = artifacts[CURRENT.finalReadiness].terminalArtifactOrdering
        ordering.docPointerFinalReadinessRowBootstrapDeferred = true
        ordering.docPointerFinalReadinessRowTopLevelCompletionSummaryMirrored = false
        ordering.docPointerFinalReadinessRowBindingCapturedBeforeTerminalWrite = false
        delete ordering.docPointerFinalReadinessRowBindingSha256
        delete ordering.docPointerFinalReadinessRowBindingMtime

        const bootstrapReport = runValidationWithFixtures({ artifacts })
        assertSelfTestReportPassed(
          bootstrapReport,
          'final readiness terminal ordering accepts bounded refresh bootstrap'
        )
        const bootstrapRow = bootstrapReport.artifactValidation.checked.find(row => row.id === 'final-readiness')
        assert.equal(bootstrapRow?.terminalArtifactOrdering?.current, true)
        assert.equal(bootstrapRow?.terminalArtifactOrdering?.strictCurrent, false)
        assert.equal(bootstrapRow?.terminalArtifactOrdering?.refreshBootstrapCurrent, true)

        const unsafeArtifacts = fakeArtifactJson()
        const unsafeOrdering = unsafeArtifacts[CURRENT.finalReadiness].terminalArtifactOrdering
        unsafeOrdering.docPointerFinalReadinessRowBootstrapDeferred = true
        unsafeOrdering.docPointerFinalReadinessRowTopLevelCompletionSummaryMirrored = false
        unsafeOrdering.docPointerFinalReadinessRowBindingCapturedBeforeTerminalWrite = false
        unsafeOrdering.selectedDocPointerDiskArtifactBindingCurrent = false
        const unsafeReport = runValidationWithFixtures({ artifacts: unsafeArtifacts })
        assert.equal(
          unsafeReport.allPassed,
          false,
          'doc-pointer must reject terminal refresh bootstrap when the selected doc-pointer disk binding is stale'
        )

        const unmarkedArtifacts = fakeArtifactJson()
        const unmarkedOrdering = unmarkedArtifacts[CURRENT.finalReadiness].terminalArtifactOrdering
        unmarkedOrdering.docPointerFinalReadinessRowTopLevelCompletionSummaryMirrored = false
        unmarkedOrdering.docPointerFinalReadinessRowBindingCapturedBeforeTerminalWrite = false
        const unmarkedReport = runValidationWithFixtures({ artifacts: unmarkedArtifacts })
        assert.equal(
          unmarkedReport.allPassed,
          false,
          'doc-pointer must reject missing terminal row mirrors unless the bounded bootstrap marker is present'
        )
      }
    },
    {
      name: 'final readiness must preserve doc-pointer contract-sync nested row mirrors',
      run: () => {
        const artifacts = fakeArtifactJson()
        delete artifacts[CURRENT.finalReadiness]
          .evidence.r9DocPointerSync.keyFields.openGateContractSyncRow.docPointerOwnerEvidenceOperatorReadinessRow
        artifacts[CURRENT.finalReadiness]
          .evidence.r9DocPointerSync.keyFields.openGateContractSyncRow.docPointerOwnerEvidenceOperatorReadinessRowCurrent =
            false
        delete artifacts[CURRENT.finalReadiness]
          .evidence.r9DocPointerSync.keyFields.openGateContractSyncRow.docPointerNoWindowSuiteRow
        artifacts[CURRENT.finalReadiness]
          .evidence.r9DocPointerSync.keyFields.openGateContractSyncRow.docPointerNoWindowSuiteRowCurrent =
            false
        const report = runValidationWithFixtures({ artifacts })
        assert.equal(
          report.allPassed,
          false,
          'doc-pointer must reject final-readiness artifacts that drop nested contract-sync row mirrors'
        )
        assert.match(
          JSON.stringify(report.failures),
          /contract-sync nested row mirrors/u
        )
        const row = report.artifactValidation.checked.find(item => item.id === 'final-readiness')
        assert.equal(row?.passed, false)
        assert.equal(row?.docPointerOpenGateContractSyncRow?.mirrored, false)
      }
    },
    {
      name: 'doc pointer report exposes durable checked counts',
      run: () => {
        const report = runValidationWithFixtures()
        assert.equal(Object.hasOwn(report, 'checkedDocuments'), true)
        assert.equal(Object.hasOwn(report, 'checkedArtifacts'), true)
        assert.equal(report.checkedDocuments, report.documentValidation.checked.length)
        assert.equal(report.checkedArtifacts, report.artifactValidation.checked.length)
      }
    },
    {
      name: 'final readiness row mirrors top-level completion summary and terminal ordering',
      run: () => {
        const artifacts = fakeArtifactJson()
        artifacts[CURRENT.finalReadiness].openGateCount = 6
        artifacts[CURRENT.finalReadiness].acceptedSubmissionCount = 1
        artifacts[CURRENT.finalReadiness].missingOwnerActionIds = REQUIRED_OWNER_ACTION_IDS.slice(1)
        const report = runValidationWithFixtures({ artifacts })
        assert.equal(report.allPassed, false)
        assert.match(JSON.stringify(report.failures), /final-readiness/u)
        assert.match(JSON.stringify(report.failures), /top-level completion summary/u)

        const missingOrderingArtifacts = fakeArtifactJson()
        delete missingOrderingArtifacts[CURRENT.finalReadiness].assertions.terminalArtifactOrderingRecordedTruthfully
        const missingOrderingReport = runValidationWithFixtures({ artifacts: missingOrderingArtifacts })
        assert.equal(missingOrderingReport.allPassed, false)
        assert.match(JSON.stringify(missingOrderingReport.failures), /terminal artifact ordering/u)

        const roleDriftArtifacts = fakeArtifactJson()
        roleDriftArtifacts[CURRENT.finalReadiness].terminalArtifactOrdering.terminalArtifactRole =
          'intermediate-output'
        const roleDriftReport = runValidationWithFixtures({ artifacts: roleDriftArtifacts })
        assert.equal(roleDriftReport.allPassed, false)
        assert.match(JSON.stringify(roleDriftReport.failures), /terminal artifact ordering/u)
      }
    },
    {
      name: 'doc pointer document rows expose stale reference counts',
      run: () => {
        const report = runValidationWithFixtures()
        for (const row of report.documentValidation.checked) {
          assert.equal(Object.hasOwn(row, 'staleCurrentReferenceCount'), true)
          assert.equal(row.staleCurrentReferenceCount, 0)
          assert.equal(Object.hasOwn(row, 'staleDocPointerCountReferenceCount'), true)
          assert.equal(row.staleDocPointerCountReferenceCount, 0)
          assert.equal(Object.hasOwn(row, 'staleEvidenceChainCountReferenceCount'), true)
          assert.equal(row.staleEvidenceChainCountReferenceCount, 0)
        }
      }
    },
    {
      name: 'doc pointer artifact rows must bind non-empty disk artifacts',
      run: () => {
        const artifacts = fakeArtifactJson()
        const artifactFilesByPath = Object.fromEntries(
          Object.entries(artifacts).map(([relativePath, json]) => [
            relativePath,
            {
              content: `${JSON.stringify(json, null, 2)}\n`,
              mtime: '2026-06-09T02:00:00.000Z'
            }
          ])
        )
        artifactFilesByPath[CURRENT.finalReadiness] = {
          content: '',
          mtime: '2026-06-09T02:00:00.000Z'
        }
        const report = runValidationWithFixtures({ artifacts, artifactFilesByPath })
        assert.equal(report.allPassed, false)
        assert.match(JSON.stringify(report.failures), /artifact row must bind the current disk artifact/u)
        assert.match(JSON.stringify(report.failures), /final-readiness/u)
      }
    },
    {
      name: 'task-root design and implement docs must stay in the current pointer contract',
      run: () => {
        const designDocs = fakeDocs()
        designDocs['task-design'] = ''
        const designReport = runValidationWithFixtures({ docs: designDocs })
        assert.equal(designReport.allPassed, false)
        assert.match(JSON.stringify(designReport.failures), /task-design/u)
        assert.match(JSON.stringify(designReport.failures), /missing current required pointer text/u)

        const implementDocs = fakeDocs()
        implementDocs['task-implement'] = ''
        const implementReport = runValidationWithFixtures({ docs: implementDocs })
        assert.equal(implementReport.allPassed, false)
        assert.match(JSON.stringify(implementReport.failures), /task-implement/u)
        assert.match(JSON.stringify(implementReport.failures), /missing current required pointer text/u)
      }
    },
    {
      name: 'final readiness must select incoming owner evidence, not template proof',
      run: () => {
        const artifacts = fakeArtifactJson()
        artifacts[CURRENT.finalReadiness].evidence.r9OwnerEvidenceSubmissions.path = CURRENT.templatePackProof
        const report = runValidationWithFixtures({ artifacts })
        assert.equal(report.allPassed, false)
        assert.equal(report.assertions.finalReadinessSelectsIncomingOwnerEvidence, false)
        assert.equal(report.assertions.templatePackProofNotClassifiedAsEvidence, false)
        assert.match(JSON.stringify(report.failures), /evidence\.r9OwnerEvidenceSubmissions\.path/u)
      }
    },
    {
      name: 'template pack proof cannot report accepted submissions',
      run: () => {
        const artifacts = fakeArtifactJson()
        artifacts[CURRENT.templatePackProof].submissionSummary.acceptedSubmissionCount = 1
        const report = runValidationWithFixtures({ artifacts })
        assert.equal(report.allPassed, false)
        assert.equal(report.assertions.templatePackProofHasZeroAcceptedSubmissions, false)
        assert.equal(report.assertions.templatePackProofNotClassifiedAsEvidence, false)
        assert.match(JSON.stringify(report.failures), /acceptedSubmissionCount/u)
      }
    },
    {
      name: 'incoming owner evidence must assert current revision and current README review-status guidance',
      run: () => {
        const manifestArtifacts = fakeArtifactJson()
        manifestArtifacts[CURRENT.currentIncomingOwnerEvidence].currentRevision.sourceManifestSha256 = '0'.repeat(64)
        const manifestReport = runValidationWithFixtures({ artifacts: manifestArtifacts })
        assert.equal(manifestReport.allPassed, false)
        assert.match(JSON.stringify(manifestReport.failures), /sourceManifestSha256|current incoming owner evidence/u)

        const artifacts = fakeArtifactJson()
        delete artifacts[CURRENT.currentIncomingOwnerEvidence].assertions.acceptedSubmissionsMatchCurrentRevision
        const report = runValidationWithFixtures({ artifacts })
        assert.equal(report.allPassed, false)
        assert.match(JSON.stringify(report.failures), /acceptedSubmissionsMatchCurrentRevision/u)

        const readmeArtifacts = fakeArtifactJson()
        readmeArtifacts[CURRENT.currentIncomingOwnerEvidence].assertions.incomingReadmeCurrentRevisionGuidanceCurrent = false
        readmeArtifacts[CURRENT.currentIncomingOwnerEvidence].incomingReadmeCurrentRevisionGuidanceContract.passed = false
        readmeArtifacts[CURRENT.currentIncomingOwnerEvidence].incomingReadmeCurrentRevisionGuidanceContract.missingTokens = [
          '`environment.devhubCommit` must be the current full 40-character lowercase Git commit hash.'
        ]
        const readmeReport = runValidationWithFixtures({ artifacts: readmeArtifacts })
        assert.equal(readmeReport.allPassed, false)
        assert.equal(readmeReport.assertions.currentIncomingOwnerEvidenceCurrentRevisionGuidanceCurrent, false)
        assert.equal(readmeReport.assertions.templatePackProofNotClassifiedAsEvidence, false)
        assert.match(JSON.stringify(readmeReport.failures), /incomingReadmeCurrentRevisionGuidanceCurrent|incomingReadmeCurrentRevisionGuidanceContract/u)

        const reviewStatusArtifacts = fakeArtifactJson()
        reviewStatusArtifacts[CURRENT.currentIncomingOwnerEvidence].assertions.incomingReadmeReviewStatusGuidanceCurrent = false
        reviewStatusArtifacts[CURRENT.currentIncomingOwnerEvidence].incomingReadmeReviewStatusGuidanceContract.passed = false
        reviewStatusArtifacts[CURRENT.currentIncomingOwnerEvidence].incomingReadmeReviewStatusGuidanceContract.missingTokens = [
          'Schema-valid `blocked` or `rejected` wrappers are recorded for review but do not advance coverage completeness.'
        ]
        const reviewStatusReport = runValidationWithFixtures({ artifacts: reviewStatusArtifacts })
        assert.equal(reviewStatusReport.allPassed, false)
        assert.equal(reviewStatusReport.assertions.currentIncomingOwnerEvidenceReviewStatusGuidanceCurrent, false)
        assert.equal(reviewStatusReport.assertions.templatePackProofNotClassifiedAsEvidence, false)
        assert.match(JSON.stringify(reviewStatusReport.failures), /incomingReadmeReviewStatusGuidanceCurrent|incomingReadmeReviewStatusGuidanceContract/u)

        const environmentArtifacts = fakeArtifactJson()
        environmentArtifacts[CURRENT.currentIncomingOwnerEvidence].assertions.incomingReadmeEnvironmentGuidanceCurrent = false
        environmentArtifacts[CURRENT.currentIncomingOwnerEvidence].incomingReadmeEnvironmentGuidanceContract.passed = false
        environmentArtifacts[CURRENT.currentIncomingOwnerEvidence].incomingReadmeEnvironmentGuidanceContract.missingTokens = [
          '| `R9-ACTION-ADMIN-ZERO-EGRESS-CAPTURE` | `ASSERT_NO_TELEMETRY` | `zero-egress-capture-report` | `administrator=true`, `pnpmDevAuthorized=true` |'
        ]
        const environmentReport = runValidationWithFixtures({ artifacts: environmentArtifacts })
        assert.equal(environmentReport.allPassed, false)
        assert.equal(environmentReport.assertions.currentIncomingOwnerEvidenceEnvironmentGuidanceCurrent, false)
        assert.equal(environmentReport.assertions.templatePackProofNotClassifiedAsEvidence, false)
        assert.match(JSON.stringify(environmentReport.failures), /incomingReadmeEnvironmentGuidanceCurrent|incomingReadmeEnvironmentGuidanceContract/u)

        const templateScaffoldingArtifacts = fakeArtifactJson()
        templateScaffoldingArtifacts[CURRENT.currentIncomingOwnerEvidence].assertions.incomingReadmeTemplateScaffoldingGuidanceCurrent = false
        templateScaffoldingArtifacts[CURRENT.currentIncomingOwnerEvidence].incomingReadmeTemplateScaffoldingGuidanceContract.passed = false
        templateScaffoldingArtifacts[CURRENT.currentIncomingOwnerEvidence].incomingReadmeTemplateScaffoldingGuidanceContract.missingTokens = [
          'Template generation is a no-window scaffolding mode.'
        ]
        const templateScaffoldingReport = runValidationWithFixtures({ artifacts: templateScaffoldingArtifacts })
        assert.equal(templateScaffoldingReport.allPassed, false)
        assert.equal(templateScaffoldingReport.assertions.currentIncomingOwnerEvidenceTemplateScaffoldingGuidanceCurrent, false)
        assert.equal(templateScaffoldingReport.assertions.templatePackProofNotClassifiedAsEvidence, false)
        assert.match(JSON.stringify(templateScaffoldingReport.failures), /incomingReadmeTemplateScaffoldingGuidanceCurrent|incomingReadmeTemplateScaffoldingGuidanceContract/u)
      }
    },
    {
      name: 'incoming owner evidence must reject unresolved template placeholders',
      run: () => {
        const artifacts = fakeArtifactJson()
        delete artifacts[CURRENT.currentIncomingOwnerEvidence].assertions.acceptedSubmissionsHaveNoTemplatePlaceholders
        const report = runValidationWithFixtures({ artifacts })
        assert.equal(report.allPassed, false)
        assert.match(JSON.stringify(report.failures), /acceptedSubmissionsHaveNoTemplatePlaceholders/u)
      }
    },
    {
      name: 'incoming owner evidence must assert planned file identities',
      run: () => {
        const artifacts = fakeArtifactJson()
        delete artifacts[CURRENT.currentIncomingOwnerEvidence].assertions.submissionsUsePlannedFileIdentities
        delete artifacts[CURRENT.currentIncomingOwnerEvidence].assertions.acceptedSubmissionsMatchPlannedFileIdentities
        const report = runValidationWithFixtures({ artifacts })
        assert.equal(report.allPassed, false)
        assert.match(JSON.stringify(report.failures), /submissionsUsePlannedFileIdentities/u)
        assert.match(JSON.stringify(report.failures), /acceptedSubmissionsMatchPlannedFileIdentities/u)
      }
    },
    {
      name: 'incoming owner evidence must assert current README observation-key contract',
      run: () => {
        const artifacts = fakeArtifactJson()
        artifacts[CURRENT.currentIncomingOwnerEvidence].assertions.incomingReadmeObservationKeysCurrent = false
        artifacts[CURRENT.currentIncomingOwnerEvidence].incomingReadmeObservationKeyContract.passed = false
        artifacts[CURRENT.currentIncomingOwnerEvidence].incomingReadmeObservationKeyContract.missingRows = [
          { rawEvidenceKind: 'ai-cli-120s-live-matrix', missingObservationKeys: ['matrixRows', 'matrixArtifact'] }
        ]
        const report = runValidationWithFixtures({ artifacts })
        assert.equal(report.allPassed, false)
        assert.equal(report.assertions.currentIncomingOwnerEvidenceReadmeObservationKeysCurrent, false)
        assert.equal(report.assertions.templatePackProofNotClassifiedAsEvidence, false)
        assert.match(JSON.stringify(report.failures), /incomingReadmeObservationKeysCurrent|incomingReadmeObservationKeyContract/u)
      }
    },
    {
      name: 'incoming owner evidence must assert current README portable bound-artifact guidance contract',
      run: () => {
        const artifacts = fakeArtifactJson()
        artifacts[CURRENT.currentIncomingOwnerEvidence].assertions.incomingReadmePortableBoundArtifactGuidanceCurrent = false
        artifacts[CURRENT.currentIncomingOwnerEvidence].incomingReadmePortableBoundArtifactGuidanceContract.passed = false
        artifacts[CURRENT.currentIncomingOwnerEvidence].incomingReadmePortableBoundArtifactGuidanceContract.missingTokens = [
          'portable relative artifact path (forward slash only, no empty, `.`, or `..` segments; no backslashes)'
        ]
        const report = runValidationWithFixtures({ artifacts })
        assert.equal(report.allPassed, false)
        assert.equal(report.assertions.currentIncomingOwnerEvidencePortableBoundArtifactGuidanceCurrent, false)
        assert.equal(report.assertions.templatePackProofNotClassifiedAsEvidence, false)
        assert.match(JSON.stringify(report.failures), /incomingReadmePortableBoundArtifactGuidanceCurrent|incomingReadmePortableBoundArtifactGuidanceContract/u)
      }
    },
    {
      name: 'incoming owner evidence must assert current README planned filename, submission-binding, and closure-review guidance contract',
      run: () => {
        const artifacts = fakeArtifactJson()
        artifacts[CURRENT.currentIncomingOwnerEvidence].assertions.incomingReadmePlannedFileIdentityGuidanceCurrent = false
        artifacts[CURRENT.currentIncomingOwnerEvidence].incomingReadmePlannedFileIdentityGuidanceContract.passed = false
        artifacts[CURRENT.currentIncomingOwnerEvidence].incomingReadmePlannedFileIdentityGuidanceContract.missingTokens = [
          '`<ownerActionId>.<rawEvidenceKind>.submission.json`'
        ]
        const report = runValidationWithFixtures({ artifacts })
        assert.equal(report.allPassed, false)
        assert.equal(report.assertions.currentIncomingOwnerEvidencePlannedFileIdentityGuidanceCurrent, false)
        assert.equal(report.assertions.templatePackProofNotClassifiedAsEvidence, false)
        assert.match(JSON.stringify(report.failures), /incomingReadmePlannedFileIdentityGuidanceCurrent|incomingReadmePlannedFileIdentityGuidanceContract/u)

        const submissionBindingArtifacts = fakeArtifactJson()
        submissionBindingArtifacts[CURRENT.currentIncomingOwnerEvidence].assertions.incomingReadmeSubmissionBindingGuidanceCurrent = false
        submissionBindingArtifacts[CURRENT.currentIncomingOwnerEvidence].incomingReadmeSubmissionBindingGuidanceContract.passed = false
        submissionBindingArtifacts[CURRENT.currentIncomingOwnerEvidence].incomingReadmeSubmissionBindingGuidanceContract.missingTokens = [
          'Submission wrapper binding rules:'
        ]
        const submissionBindingReport = runValidationWithFixtures({ artifacts: submissionBindingArtifacts })
        assert.equal(submissionBindingReport.allPassed, false)
        assert.equal(submissionBindingReport.assertions.currentIncomingOwnerEvidenceSubmissionBindingGuidanceCurrent, false)
        assert.equal(submissionBindingReport.assertions.templatePackProofNotClassifiedAsEvidence, false)
        assert.match(JSON.stringify(submissionBindingReport.failures), /incomingReadmeSubmissionBindingGuidanceCurrent|incomingReadmeSubmissionBindingGuidanceContract/u)

        const closureArtifacts = fakeArtifactJson()
        closureArtifacts[CURRENT.currentIncomingOwnerEvidence].assertions.incomingReadmeClosureReviewDecisionGuidanceCurrent = false
        closureArtifacts[CURRENT.currentIncomingOwnerEvidence].incomingReadmeClosureReviewDecisionGuidanceContract.passed = false
        closureArtifacts[CURRENT.currentIncomingOwnerEvidence].incomingReadmeClosureReviewDecisionGuidanceContract.missingTokens = [
          'Closure-review decision files are independent reviewer inputs.'
        ]
        const closureReport = runValidationWithFixtures({ artifacts: closureArtifacts })
        assert.equal(closureReport.allPassed, false)
        assert.equal(closureReport.assertions.currentIncomingOwnerEvidenceClosureReviewDecisionGuidanceCurrent, false)
        assert.equal(closureReport.assertions.templatePackProofNotClassifiedAsEvidence, false)
        assert.match(JSON.stringify(closureReport.failures), /incomingReadmeClosureReviewDecisionGuidanceCurrent|incomingReadmeClosureReviewDecisionGuidanceContract/u)
      }
    },
    {
      name: 'action dossier must carry current-revision owner evidence assertion',
      run: () => {
        const artifacts = fakeArtifactJson()
        delete artifacts[CURRENT.actionDossier].assertions.sourceLedgerCurrentRevisionOwnerEvidenceRequired
        const report = runValidationWithFixtures({ artifacts })
        assert.equal(report.allPassed, false)
        assert.match(JSON.stringify(report.failures), /sourceLedgerCurrentRevisionOwnerEvidenceRequired/u)
      }
    },
    {
      name: 'action dossier must carry planned owner evidence file identity assertion',
      run: () => {
        const artifacts = fakeArtifactJson()
        delete artifacts[CURRENT.actionDossier].assertions.sourceLedgerPlannedOwnerEvidenceFileIdentitiesRequired
        const report = runValidationWithFixtures({ artifacts })
        assert.equal(report.allPassed, false)
        assert.match(JSON.stringify(report.failures), /sourceLedgerPlannedOwnerEvidenceFileIdentitiesRequired/u)
      }
    },
    {
      name: 'action dossier must carry operator template binding assertion',
      run: () => {
        const artifacts = fakeArtifactJson()
        delete artifacts[CURRENT.actionDossier].assertions.sourceLedgerOperatorReadinessTemplateBindingsRequired
        const report = runValidationWithFixtures({ artifacts })
        assert.equal(report.allPassed, false)
        assert.match(JSON.stringify(report.failures), /sourceLedgerOperatorReadinessTemplateBindingsRequired/u)
      }
    },
    {
      name: 'action dossier must carry operator command quarantine assertion',
      run: () => {
        const artifacts = fakeArtifactJson()
        delete artifacts[CURRENT.actionDossier].assertions.sourceLedgerOperatorReadinessForbiddenCommandQuarantineRequired
        const report = runValidationWithFixtures({ artifacts })
        assert.equal(report.allPassed, false)
        assert.match(JSON.stringify(report.failures), /sourceLedgerOperatorReadinessForbiddenCommandQuarantineRequired/u)
      }
    },
    {
      name: 'action dossier must carry completion guard owner evidence mirror assertion',
      run: () => {
        const artifacts = fakeArtifactJson()
        delete artifacts[CURRENT.actionDossier].assertions.sourceLedgerCompletionGuardMirrorsOwnerEvidenceSummary
        const report = runValidationWithFixtures({ artifacts })
        assert.equal(report.allPassed, false)
        assert.match(JSON.stringify(report.failures), /sourceLedgerCompletionGuardMirrorsOwnerEvidenceSummary/u)
      }
    },
    {
      name: 'completion audit must carry current-revision owner evidence assertion',
      run: () => {
        const artifacts = fakeArtifactJson()
        delete artifacts[CURRENT.completionAudit].assertions.latestLedgerHasCurrentRevisionOwnerEvidence
        const report = runValidationWithFixtures({ artifacts })
        assert.equal(report.allPassed, false)
        assert.match(JSON.stringify(report.failures), /latestLedgerHasCurrentRevisionOwnerEvidence/u)
      }
    },
    {
      name: 'completion audit must carry planned owner evidence file identity assertions',
      run: () => {
        const artifacts = fakeArtifactJson()
        delete artifacts[CURRENT.completionAudit].assertions.latestLedgerHasPlannedOwnerEvidenceFileIdentities
        delete artifacts[CURRENT.completionAudit].assertions.actionDossierRequiresPlannedOwnerEvidenceFileIdentities
        const report = runValidationWithFixtures({ artifacts })
        assert.equal(report.allPassed, false)
        assert.match(JSON.stringify(report.failures), /latestLedgerHasPlannedOwnerEvidenceFileIdentities/u)
        assert.match(JSON.stringify(report.failures), /actionDossierRequiresPlannedOwnerEvidenceFileIdentities/u)
      }
    },
    {
      name: 'completion audit must carry operator template binding assertions',
      run: () => {
        const artifacts = fakeArtifactJson()
        delete artifacts[CURRENT.completionAudit].assertions.latestLedgerHasOperatorReadinessTemplateBindings
        delete artifacts[CURRENT.completionAudit].assertions.actionDossierRequiresOperatorReadinessTemplateBindings
        const report = runValidationWithFixtures({ artifacts })
        assert.equal(report.allPassed, false)
        assert.match(JSON.stringify(report.failures), /latestLedgerHasOperatorReadinessTemplateBindings/u)
        assert.match(JSON.stringify(report.failures), /actionDossierRequiresOperatorReadinessTemplateBindings/u)
      }
    },
    {
      name: 'completion audit must carry operator command quarantine assertions',
      run: () => {
        const artifacts = fakeArtifactJson()
        delete artifacts[CURRENT.completionAudit].assertions.latestLedgerHasOperatorReadinessForbiddenCommandQuarantine
        delete artifacts[CURRENT.completionAudit].assertions.actionDossierRequiresOperatorReadinessForbiddenCommandQuarantine
        const report = runValidationWithFixtures({ artifacts })
        assert.equal(report.allPassed, false)
        assert.match(JSON.stringify(report.failures), /latestLedgerHasOperatorReadinessForbiddenCommandQuarantine/u)
        assert.match(JSON.stringify(report.failures), /actionDossierRequiresOperatorReadinessForbiddenCommandQuarantine/u)
      }
    },
    {
      name: 'completion audit must carry completion guard owner evidence mirror assertion',
      run: () => {
        const artifacts = fakeArtifactJson()
        delete artifacts[CURRENT.completionAudit].assertions.latestLedgerCompletionGuardMirrorsOwnerEvidenceSummary
        const report = runValidationWithFixtures({ artifacts })
        assert.equal(report.allPassed, false)
        assert.match(JSON.stringify(report.failures), /latestLedgerCompletionGuardMirrorsOwnerEvidenceSummary/u)
      }
    },
    {
      name: 'operator readiness must carry submission review checklist assertion',
      run: () => {
        const artifacts = fakeArtifactJson()
        delete artifacts[CURRENT.ownerEvidenceOperatorReadiness].assertions.executionPackIncludesSubmissionReviewChecklist
        const report = runValidationWithFixtures({ artifacts })
        assert.equal(report.allPassed, false)
        assert.match(JSON.stringify(report.failures), /executionPackIncludesSubmissionReviewChecklist/u)
      }
    },
    {
      name: 'operator readiness must carry submission packet plan assertion',
      run: () => {
        const artifacts = fakeArtifactJson()
        delete artifacts[CURRENT.ownerEvidenceOperatorReadiness].assertions.executionPackIncludesSubmissionPacketPlan
        const report = runValidationWithFixtures({ artifacts })
        assert.equal(report.allPassed, false)
        assert.match(JSON.stringify(report.failures), /executionPackIncludesSubmissionPacketPlan/u)
      }
    },
    {
      name: 'operator readiness must carry safe unique submission file identities',
      run: () => {
        const artifacts = fakeArtifactJson()
        delete artifacts[CURRENT.ownerEvidenceOperatorReadiness].assertions.executionPackUsesSafeSubmissionFileIdentities
        artifacts[CURRENT.ownerEvidenceOperatorReadiness].summary.submissionPacketUniqueFileNameCount = 15
        artifacts[CURRENT.ownerEvidenceOperatorReadiness].summary.executionPackRowsWithSafeSubmissionFileIdentities = 6
        artifacts[CURRENT.ownerEvidenceOperatorReadiness].summary.submissionPacketsWithSafeFileIdentities = 6
        const report = runValidationWithFixtures({ artifacts })
        assert.equal(report.allPassed, false)
        assert.match(JSON.stringify(report.failures), /executionPackUsesSafeSubmissionFileIdentities/u)
        assert.match(JSON.stringify(report.failures), /submissionPacketUniqueFileNameCount/u)
      }
    },
    {
      name: 'operator readiness must carry template-bound submission packet assertion',
      run: () => {
        const artifacts = fakeArtifactJson()
        delete artifacts[CURRENT.ownerEvidenceOperatorReadiness].assertions.executionPackBindsSubmissionPacketsToTemplateFiles
        const report = runValidationWithFixtures({ artifacts })
        assert.equal(report.allPassed, false)
        assert.match(JSON.stringify(report.failures), /executionPackBindsSubmissionPacketsToTemplateFiles/u)
      }
    },
    {
      name: 'operator readiness must carry action-dossier context assertion',
      run: () => {
        const artifacts = fakeArtifactJson()
        delete artifacts[CURRENT.ownerEvidenceOperatorReadiness].assertions.executionPackBindsActionDossierContext
        const report = runValidationWithFixtures({ artifacts })
        assert.equal(report.allPassed, false)
        assert.match(JSON.stringify(report.failures), /executionPackBindsActionDossierContext/u)
      }
    },
    {
      name: 'operator readiness must carry raw-evidence semantic review rules assertion',
      run: () => {
        const artifacts = fakeArtifactJson()
        delete artifacts[CURRENT.ownerEvidenceOperatorReadiness].assertions.executionPackIncludesRawEvidenceSemanticReviewRules
        const report = runValidationWithFixtures({ artifacts })
        assert.equal(report.allPassed, false)
        assert.match(JSON.stringify(report.failures), /executionPackIncludesRawEvidenceSemanticReviewRules/u)
      }
    },
    {
      name: 'operator readiness must carry portable bound-artifact path assertion',
      run: () => {
        const artifacts = fakeArtifactJson()
        delete artifacts[CURRENT.ownerEvidenceOperatorReadiness].assertions.executionPackIncludesPortableBoundArtifactPathRules
        artifacts[CURRENT.ownerEvidenceOperatorReadiness].summary.executionPackRowsWithPortableBoundArtifactPathRules = 6
        artifacts[CURRENT.ownerEvidenceOperatorReadiness].summary.submissionPacketsWithPortableBoundArtifactPathRules = 6
        const report = runValidationWithFixtures({ artifacts })
        assert.equal(report.allPassed, false)
        assert.match(JSON.stringify(report.failures), /executionPackIncludesPortableBoundArtifactPathRules/u)
      }
    },
    {
      name: 'operator readiness must carry default-forbidden command quarantine assertion',
      run: () => {
        const artifacts = fakeArtifactJson()
        delete artifacts[CURRENT.ownerEvidenceOperatorReadiness].assertions.executionPackQuarantinesDefaultForbiddenCommands
        delete artifacts[CURRENT.ownerEvidenceOperatorReadiness].assertions.actionDossierRequiresActionForbiddenCommandIdentities
        delete artifacts[CURRENT.ownerEvidenceOperatorReadiness].assertions.operatorPlanDefaultForbiddenCommandIdentitiesCurrent
        artifacts[CURRENT.ownerEvidenceOperatorReadiness].summary.executionPackRowsWithForbiddenCommandQuarantine = 6
        artifacts[CURRENT.ownerEvidenceOperatorReadiness].summary.submissionPacketsWithForbiddenCommandQuarantine = 6
        artifacts[CURRENT.ownerEvidenceOperatorReadiness].summary.operatorPlanRowsWithCurrentDefaultForbiddenCommandIdentities = 6
        artifacts[CURRENT.ownerEvidenceOperatorReadiness].summary.executionPackRowsWithCurrentDefaultForbiddenCommandIdentities = 6
        artifacts[CURRENT.ownerEvidenceOperatorReadiness].summary.submissionPacketsWithCurrentDefaultForbiddenCommandIdentities = 6
        const report = runValidationWithFixtures({ artifacts })
        assert.equal(report.allPassed, false)
        assert.match(JSON.stringify(report.failures), /executionPackQuarantinesDefaultForbiddenCommands/u)
        assert.match(JSON.stringify(report.failures), /operatorPlanDefaultForbiddenCommandIdentitiesCurrent/u)
        assert.match(JSON.stringify(report.failures), /executionPackRowsWithForbiddenCommandQuarantine/u)
      }
    },
    {
      name: 'operator readiness must keep safe preflight no-window only',
      run: () => {
        const artifacts = fakeArtifactJson()
        delete artifacts[CURRENT.ownerEvidenceOperatorReadiness].assertions.executionPackSafePreflightCommandsNoWindowOnly
        artifacts[CURRENT.ownerEvidenceOperatorReadiness].summary.executionPackRowsWithNoWindowSafePreflight = 6
        artifacts[CURRENT.ownerEvidenceOperatorReadiness].summary.submissionPacketsWithNoWindowSafePreflight = 6
        const report = runValidationWithFixtures({ artifacts })
        assert.equal(report.allPassed, false)
        assert.match(JSON.stringify(report.failures), /executionPackSafePreflightCommandsNoWindowOnly/u)
        assert.match(JSON.stringify(report.failures), /executionPackRowsWithNoWindowSafePreflight/u)
      }
    },
    {
      name: 'operator readiness template bindings must match disk hashes',
      run: () => {
        const artifacts = fakeArtifactJson()
        artifacts[CURRENT.ownerEvidenceOperatorReadiness]
          .executionPack
          .submissionPackets[0]
          .evidenceFiles[0]
          .templateFileBindings[0]
          .sha256 = 'b'.repeat(64)
        const report = runValidationWithFixtures({ artifacts })
        assert.equal(report.allPassed, false)
        assert.match(JSON.stringify(report.failures), /template bindings must match current disk/u)
      }
    },
    {
      name: 'operator readiness template bindings must reject missing disk templates',
      run: () => {
        const artifacts = fakeArtifactJson()
        const evidenceFile = artifacts[CURRENT.ownerEvidenceOperatorReadiness]
          .executionPack
          .submissionPackets[0]
          .evidenceFiles[0]
        const missingPath = `${CURRENT.templatePackDir}/missing-current-template.template.json`
        evidenceFile.templatePaths = [missingPath]
        evidenceFile.templateFileBindings[0].path = missingPath
        evidenceFile.templateFileBindings[0].fileName = fileNameForRelativePath(missingPath)
        const report = runValidationWithFixtures({ artifacts })
        assert.equal(report.allPassed, false)
        assert.match(JSON.stringify(report.failures), /template bindings must match current disk/u)
      }
    },
    {
      name: 'operator readiness checked row rejects planned filename drift',
      run: () => {
        const artifacts = fakeArtifactJson()
        artifacts[CURRENT.ownerEvidenceOperatorReadiness]
          .executionPack
          .rows[0]
          .submissionPacket
          .evidenceFiles[0]
          .rawEvidenceFileName = 'R9-ACTION-ADMIN-ZERO-EGRESS-CAPTURE.wrong.raw-evidence.json'
        const report = runValidationWithFixtures({ artifacts })
        assert.equal(report.allPassed, false)
        assert.match(JSON.stringify(report.failures), /operator readiness checked row/u)
        assert.match(JSON.stringify(report.failures), /canonical execution-pack row summary/u)
      }
    },
    {
      name: 'strict mode rejects stale final readiness during refresh cycle',
      run: () => {
        const artifacts = fakeArtifactJson()
        artifacts[CURRENT.finalReadiness].selfTest.caseCount = CURRENT_READINESS_SELF_TEST_CASE_COUNT - 1
        const report = runValidationWithFixtures({ artifacts })
        assert.equal(report.allPassed, false)
        assert.match(JSON.stringify(report.failures), /final-readiness/u)
      }
    },
    {
      name: 'final readiness sidecar hygiene and disk bindings must be mirrored into doc-pointer checked row',
      run: () => {
        const artifacts = fakeArtifactJson()
        artifacts[CURRENT.finalReadiness].assertions.canonicalArtifactFailedSidecarsAbsent = false
        artifacts[CURRENT.finalReadiness].assertions.canonicalArtifactTransientReportsAbsent = false
        artifacts[CURRENT.finalReadiness].assertions.currentEvidenceDiskArtifactBindingsCurrent = false
        artifacts[CURRENT.finalReadiness].artifactHygiene.failedSidecarCount = 1
        artifacts[CURRENT.finalReadiness].artifactHygiene.transientArtifactCount = 1
        artifacts[CURRENT.finalReadiness].artifactHygiene.requiresManualInspectionAndRemoval = true
        const report = runValidationWithFixtures({ artifacts })
        assert.equal(report.allPassed, false)
        assert.match(JSON.stringify(report.failures), /canonicalArtifactFailedSidecarsAbsent|canonicalArtifactTransientReportsAbsent|currentEvidenceDiskArtifactBindingsCurrent|failedSidecarCount|transientArtifactCount/u)
      }
    },
    {
      name: 'final readiness refresh bootstrap defers only final readiness self-reference',
      run: () => {
        const artifacts = fakeArtifactJson()
        artifacts[CURRENT.finalReadiness].selfTest.caseCount = CURRENT_READINESS_SELF_TEST_CASE_COUNT - 1
        artifacts[CURRENT.finalReadiness].allPassed = false
        const report = runValidationWithFixtures({ artifacts, allowFinalReadinessRefreshBootstrap: true })
        assertSelfTestReportPassed(report, 'final readiness refresh bootstrap self-reference deferral')
        const row = report.artifactValidation.checked.find(item => item.id === 'final-readiness')
        assert.equal(row.finalReadinessRefreshBootstrap, true)
        assert.equal(row.artifactValidationDeferredUntilStrictStandalone, true)
      }
    },
    {
      name: 'doc-pointer refresh bootstrap defers only closure-state-stale contract-sync',
      run: () => {
        const oneLagArtifacts = fakeArtifactJson()
        const oneLagOwnerRow = oneLagArtifacts[CURRENT.openGateContractSync]
          .artifactValidation.checked.docPointerSync.keyFields.ownerEvidenceOperatorReadinessRow
        oneLagOwnerRow.operatorExecutionPackRowsMirrored = false
        oneLagOwnerRow.operatorExecutionPackRows.totalSemanticRuleCount =
          CURRENT_OPERATOR_REQUIRED_SEMANTIC_RULE_COUNT - 4
        const oneLagNoWindowRow = oneLagArtifacts[CURRENT.openGateContractSync]
          .artifactValidation.checked.docPointerSync.keyFields.noWindowSuiteRow
        oneLagNoWindowRow.ownerEvidenceSubmissionsChildSelfTestCaseCount =
          CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT - 1
        oneLagNoWindowRow.expectedOwnerEvidenceSubmissionsSelfTestCaseCount =
          CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT - 1
        for (const round of oneLagArtifacts[CURRENT.noWindowSuite].rounds) {
          const ownerEvidenceProof = round.proofs.find(proof => proof.id === 'r9-owner-evidence-submissions')
          ownerEvidenceProof.report.selfTest.caseCount = CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT - 1
          delete ownerEvidenceProof.report.currentRevision.sourceManifestSha256
          delete ownerEvidenceProof.report.currentRevision.sourceManifestFileCount
        }

        const strictReport = runValidationWithFixtures({ artifacts: oneLagArtifacts })
        assert.equal(strictReport.allPassed, false)
        assert.match(JSON.stringify(strictReport.failures), /open-gate contract-sync artifact/u)

        const bootstrapReport = runValidationWithFixtures({
          artifacts: oneLagArtifacts,
          allowDocPointerRefreshBootstrap: true
        })
        assertSelfTestReportPassed(bootstrapReport, 'doc-pointer refresh bootstrap one-lag contract-sync summaries')
        const bootstrapRow = bootstrapReport.artifactValidation.checked
          .find(item => item.id === 'open-gate-contract-sync')
        assert.equal(
          bootstrapRow.docPointerOwnerEvidenceOperatorReadinessRowOneLagRefreshBootstrap,
          true,
          'contract-sync owner-readiness one-lag row should be accepted'
        )
        assert.equal(
          bootstrapRow.docPointerNoWindowSuiteRowOneLagRefreshBootstrap,
          true,
          'contract-sync no-window one-lag row should be accepted'
        )
        const bootstrapSuiteRow = bootstrapReport.artifactValidation.checked
          .find(item => item.id === 'no-window-suite')
        if (!shouldAllowInProgressNoWindowSuite()) {
          assert.equal(
            bootstrapSuiteRow.ownerEvidenceSubmissionsChildOneLagRefreshBootstrap,
            true,
            'canonical no-window suite owner-evidence one-lag child should be recorded'
          )
        }

        const cleanupOneLagArtifacts = fakeArtifactJson()
        const cleanupOneLagNoWindowRow = cleanupOneLagArtifacts[CURRENT.openGateContractSync]
          .artifactValidation.checked.docPointerSync.keyFields.noWindowSuiteRow
        cleanupOneLagNoWindowRow.allRequiredChildFreshnessFieldsPresent = false
        cleanupOneLagNoWindowRow.childFreshness.successWorkspaceCleanupSafe = false
        cleanupOneLagNoWindowRow.childFreshness.childArtifactRetentionSemanticsCurrent = false
        cleanupOneLagNoWindowRow.temporaryWorkspaceCleanupPolicy = null
        cleanupOneLagNoWindowRow.temporaryWorkspaceCleanupAttempted = null
        cleanupOneLagNoWindowRow.temporaryWorkspaceCleanupCleaned = null
        cleanupOneLagNoWindowRow.temporaryWorkspaceCleanupPassed = null
        cleanupOneLagNoWindowRow.current = true
        const cleanupOneLagStrictReport = runValidationWithFixtures({ artifacts: cleanupOneLagArtifacts })
        assert.equal(cleanupOneLagStrictReport.allPassed, false)
        const cleanupOneLagBootstrapReport = runValidationWithFixtures({
          artifacts: cleanupOneLagArtifacts,
          allowDocPointerRefreshBootstrap: true
        })
        assert.equal(cleanupOneLagBootstrapReport.allPassed, true)
        const cleanupOneLagBootstrapRow = cleanupOneLagBootstrapReport.artifactValidation.checked
          .find(item => item.id === 'open-gate-contract-sync')
        assert.equal(cleanupOneLagBootstrapRow.docPointerNoWindowSuiteRowOneLagRefreshBootstrap, true)

        const deferredNoWindowArtifacts = fakeArtifactJson()
        const deferredNoWindowRow = deferredNoWindowArtifacts[CURRENT.openGateContractSync]
          .artifactValidation.checked.docPointerSync.keyFields.noWindowSuiteRow
        deferredNoWindowRow.allRequiredChildFreshnessFieldsPresent = false
        deferredNoWindowRow.childFreshness = Object.fromEntries(
          Object.keys(deferredNoWindowRow.childFreshness).map(field => [field, false])
        )
        deferredNoWindowRow.ownerEvidenceSubmissionsChildSelfTestCaseCount = null
        deferredNoWindowRow.expectedOwnerEvidenceSubmissionsSelfTestCaseCount = null
        deferredNoWindowRow.temporaryWorkspaceCleanupPolicy = null
        deferredNoWindowRow.temporaryWorkspaceCleanupAttempted = null
        deferredNoWindowRow.temporaryWorkspaceCleanupCleaned = null
        deferredNoWindowRow.temporaryWorkspaceCleanupPassed = null
        deferredNoWindowRow.openGateContractSyncChildOwnerReadinessSafePreflightProofCount = null
        deferredNoWindowRow.openGateContractSyncChildOwnerReadinessSafePreflightRowCount = null
        deferredNoWindowRow.expectedOpenGateContractSyncChildOwnerReadinessSafePreflightRowCount = null
        const deferredStrictReport = runValidationWithFixtures({ artifacts: deferredNoWindowArtifacts })
        assert.equal(deferredStrictReport.allPassed, true)
        const deferredStrictRow = deferredStrictReport.artifactValidation.checked
          .find(item => item.id === 'open-gate-contract-sync')
        assert.equal(deferredStrictRow.docPointerNoWindowSuiteRow.current, true)

        const staleClosureArtifacts = fakeArtifactJson()
        staleClosureArtifacts[CURRENT.openGateContractSync].currentContract.closureReadyOwnerActionIds = null
        const staleClosureStrictReport = runValidationWithFixtures({ artifacts: staleClosureArtifacts })
        assert.equal(staleClosureStrictReport.allPassed, false)
        const staleClosureBootstrapReport = runValidationWithFixtures({
          artifacts: staleClosureArtifacts,
          allowDocPointerRefreshBootstrap: true
        })
        assertSelfTestReportPassed(
          staleClosureBootstrapReport,
          'doc-pointer refresh bootstrap closure-state-stale contract-sync deferral'
        )
        const staleClosureBootstrapRow = staleClosureBootstrapReport.artifactValidation.checked
          .find(item => item.id === 'open-gate-contract-sync')
        assert.equal(staleClosureBootstrapRow.docPointerSyncRefreshBootstrap, true)
        assert.equal(staleClosureBootstrapRow.artifactValidationDeferredUntilStrictStandalone, true)

        const failingArtifacts = fakeArtifactJson()
        failingArtifacts[CURRENT.openGateContractSync].currentContract.docPointerSelfTestCaseCount =
          CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT - 1
        failingArtifacts[CURRENT.openGateContractSync].allPassed = false
        const failingReport = runValidationWithFixtures({
          artifacts: failingArtifacts,
          allowDocPointerRefreshBootstrap: true
        })
        assert.equal(failingReport.allPassed, false)
        const failingRow = failingReport.artifactValidation.checked.find(item => item.id === 'open-gate-contract-sync')
        assert.equal(failingRow.docPointerSyncRefreshBootstrap, undefined)
        assert.equal(failingRow.artifactValidationDeferredUntilStrictStandalone, undefined)
        assert.equal(failingRow.passed, false)
        assert.match(JSON.stringify(failingReport.failures), /open-gate-contract-sync/u)
      }
    },
    {
      name: 'open gate contract sync must mirror owner-action partition counts',
      run: () => {
        const artifacts = fakeArtifactJson()
        artifacts[CURRENT.openGateContractSync].currentContract.missingOwnerActionCount = 6
        artifacts[CURRENT.openGateContractSync].currentContract.missingOwnerActionIds =
          REQUIRED_OWNER_ACTION_IDS.slice(1)
        artifacts[CURRENT.openGateContractSync].currentContract.closedMachineGateCount =
          CURRENT_CLOSED_MACHINE_GATE_COUNT - 1
        artifacts[CURRENT.openGateContractSync].currentContract.docPointerCheckedDocumentCount =
          CURRENT_CHECKED_DOCUMENT_COUNT - 1
        artifacts[CURRENT.openGateContractSync].currentContract.docPointerCheckedArtifactCount =
          CURRENT_CHECKED_ARTIFACT_COUNT - 1
        const report = runValidationWithFixtures({ artifacts })
        assert.equal(report.allPassed, false)
        assert.match(JSON.stringify(report.failures), /open-gate-contract-sync/u)
      }
    },
    {
      name: 'template directory must contain 8 template JSON files',
      run: () => {
        const report = runValidationWithFixtures({ templateFiles: 7 })
        assert.equal(report.allPassed, false)
        assert.match(JSON.stringify(report.failures), /8 template JSON files/u)
      }
    },
    {
      name: 'no-window suite must include doc pointer sync child proof',
      run: () => {
        const artifacts = fakeArtifactJson()
        artifacts[CURRENT.noWindowSuite].rounds[0].proofs = []
        const report = runValidationWithFixtures({ artifacts })
        assert.equal(report.allPassed, false)
        assert.match(JSON.stringify(report.failures), /r9-doc-pointer-sync/u)
      }
    },
    {
      name: 'in-progress no-window suite bootstrap reads only real proof ids',
      run: () => {
        const suiteSource = readFileSync(join(rootDir, 'scripts', 'verify-r9-no-window-proof-suite.mjs'), 'utf8')
        const proofIds = extractNoWindowSuiteProofIdsFromSource(suiteSource)
        assert.equal(proofIds.length, 14)
        assert.equal(proofIds.includes('proof-id-contract'), false)
        assert.equal(proofIds.includes('r9-doc-pointer-sync'), true)
      }
    },
    {
      name: 'no-window suite doc pointer child proof contract and stale-count summary must pass',
      run: () => {
        const contractArtifacts = fakeArtifactJson()
        contractArtifacts[CURRENT.noWindowSuite].rounds[0].proofs
          .find(proof => proof.id === 'r9-doc-pointer-sync')
          .proofSpecificContractOk = false
        const contractReport = runValidationWithFixtures({ artifacts: contractArtifacts })
        assert.equal(contractReport.allPassed, false)
        assert.match(JSON.stringify(contractReport.failures), /r9-doc-pointer-sync/u)
        assert.match(JSON.stringify(contractReport.failures), /proofSpecificContractOk=true/u)

        const staleSummaryArtifacts = fakeArtifactJson()
        const staleSummaryProof = staleSummaryArtifacts[CURRENT.noWindowSuite].rounds[0].proofs
          .find(proof => proof.id === 'r9-doc-pointer-sync')
        staleSummaryProof.report.staleReferenceCounts.staleCurrentReferenceCountTotal = 1
        staleSummaryProof.report.staleReferenceCounts.rowsWithAllZero = CURRENT_CHECKED_DOCUMENT_COUNT - 1
        staleSummaryProof.report.staleReferenceCounts.allRowsExposeZeroStaleReferenceCounts = false
        const staleSummaryReport = runValidationWithFixtures({ artifacts: staleSummaryArtifacts })
        assert.equal(staleSummaryReport.allPassed, false)
        assert.match(JSON.stringify(staleSummaryReport.failures), /r9-doc-pointer-sync/u)
        assert.match(JSON.stringify(staleSummaryReport.failures), /stale reference-count summary/u)

        const wrongDocIdArtifacts = fakeArtifactJson()
        const wrongDocIdProof = wrongDocIdArtifacts[CURRENT.noWindowSuite].rounds[0].proofs
          .find(proof => proof.id === 'r9-doc-pointer-sync')
        wrongDocIdProof.report.checkedDocumentIds[0] = 'wrong-doc-pointer-id'
        wrongDocIdProof.report.checkedDocumentIdsMatchContract = false
        const wrongDocIdReport = runValidationWithFixtures({ artifacts: wrongDocIdArtifacts })
        assert.equal(wrongDocIdReport.allPassed, false)
        assert.match(JSON.stringify(wrongDocIdReport.failures), /r9-doc-pointer-sync/u)
        assert.match(JSON.stringify(wrongDocIdReport.failures), /checked document id set/u)

        const staleChildCountArtifacts = fakeArtifactJson()
        staleChildCountArtifacts[CURRENT.noWindowSuite].assertions.childProofSelfTestCountsCurrent = false
        staleChildCountArtifacts[CURRENT.noWindowSuite].suite.childProofSelfTestCountContract.passed = false
        staleChildCountArtifacts[CURRENT.noWindowSuite].suite.childProofSelfTestCountContract.failedProofRunCount = 1
        staleChildCountArtifacts[CURRENT.noWindowSuite].suite.childProofSelfTestCountContract.proofIds =
          staleChildCountArtifacts[CURRENT.noWindowSuite].suite.childProofSelfTestCountContract.proofIds
            .filter(proofId => proofId !== 'r9-no-window-command-safety')
        staleChildCountArtifacts[CURRENT.noWindowSuite].suite.childProofSelfTestCountContract.expectedProofRunCount = 60
        const staleChildCountReport = runValidationWithFixtures({ artifacts: staleChildCountArtifacts })
        assert.equal(staleChildCountReport.allPassed, false)
        assert.match(JSON.stringify(staleChildCountReport.failures), /child self-test count contract/u)

        const proofIdContractArtifacts = fakeArtifactJson()
        proofIdContractArtifacts[CURRENT.noWindowSuite].assertions.proofIdsMatchCurrentContract = false
        proofIdContractArtifacts[CURRENT.noWindowSuite].suite.proofIdContract.passed = false
        proofIdContractArtifacts[CURRENT.noWindowSuite].suite.proofIdContract.failedRoundCount = 1
        const proofIdContractReport = runValidationWithFixtures({ artifacts: proofIdContractArtifacts })
        assert.equal(proofIdContractReport.allPassed, false)
        assert.match(JSON.stringify(proofIdContractReport.failures), /exact 14-proof id contract/u)

        const proofWrapperArtifacts = fakeArtifactJson()
        const proofWrapperProof = proofWrapperArtifacts[CURRENT.noWindowSuite].rounds[0].proofs
          .find(proof => proof.id === 'proof-wrapper-timeouts')
        proofWrapperProof.report.checkedFiles.pop()
        proofWrapperProof.report.checkedFileCount -= 1
        const proofWrapperReport = runValidationWithFixtures({ artifacts: proofWrapperArtifacts })
        assert.equal(proofWrapperReport.allPassed, false)
        assert.match(JSON.stringify(proofWrapperReport.failures), /proof-wrapper-timeouts/u)
        assert.match(JSON.stringify(proofWrapperReport.failures), /exact current verify-script coverage/u)

        const mirrorContractArtifacts = fakeArtifactJson()
        mirrorContractArtifacts[CURRENT.noWindowSuite].assertions.operatorExecutionPackMirrorContractCurrent = false
        mirrorContractArtifacts[CURRENT.noWindowSuite].suite.operatorExecutionPackMirrorContract.passed = false
        mirrorContractArtifacts[CURRENT.noWindowSuite].suite.operatorExecutionPackMirrorContract.failedProofRunCount = 1
        const mirrorContractReport = runValidationWithFixtures({ artifacts: mirrorContractArtifacts })
        assert.equal(mirrorContractReport.allPassed, false)
        assert.match(JSON.stringify(mirrorContractReport.failures), /operator execution-pack mirror aggregate/u)
      }
    },
    {
      name: 'no-window suite success workspace cleanup guard must pass',
      run: () => {
        const artifacts = fakeArtifactJson()
        artifacts[CURRENT.noWindowSuite].assertions.successWorkspaceCleanupSafe = false
        artifacts[CURRENT.noWindowSuite].assertions.childArtifactRetentionSemanticsCurrent = false
        artifacts[CURRENT.noWindowSuite].suite.temporaryWorkspaceCleanup.cleaned = false
        artifacts[CURRENT.noWindowSuite].suite.temporaryWorkspaceCleanup.passed = false
        const report = runValidationWithFixtures({ artifacts })
        assert.equal(report.allPassed, false)
        assert.match(JSON.stringify(report.failures), /successful temporary workspace cleanup/u)
        assert.equal(report.assertions.noWindowSuiteSuccessWorkspaceCleanupSafe, false)
        const row = report.artifactValidation.checked.find(item => item.id === 'no-window-suite')
        assert.equal(row.successWorkspaceCleanupSafe, false)
        assert.equal(row.childArtifactRetentionSemanticsCurrent, false)
        assert.equal(row.temporaryWorkspaceCleanupAttempted, true)
        assert.equal(row.temporaryWorkspaceCleanupCleaned, false)
        assert.equal(row.temporaryWorkspaceCleanupPassed, false)

        const retentionArtifacts = fakeArtifactJson()
        const retainedProof = retentionArtifacts[CURRENT.noWindowSuite].rounds[0].proofs[0]
        retainedProof.artifactRetention.artifactPathExistsAfterCleanup = true
        retainedProof.artifactRetention.artifactRetained = true
        retainedProof.artifactRetention.summaryBoundAtRun = false
        const retentionReport = runValidationWithFixtures({ artifacts: retentionArtifacts })
        assert.equal(retentionReport.allPassed, false)
        assert.match(JSON.stringify(retentionReport.failures), /per-child cleaned artifact retention metadata/u)
        assert.equal(
          retentionReport.assertions.noWindowSuiteChildArtifactRetentionMetadataCurrent,
          false
        )
        const retentionRow = retentionReport.artifactValidation.checked
          .find(item => item.id === 'no-window-suite')
        assert.equal(retentionRow.childArtifactRetentionProofCount, CURRENT_NO_WINDOW_TOTAL_PROOF_RUNS)
        assert.equal(retentionRow.childArtifactRetentionRetainedArtifactCount, 1)
        assert.equal(retentionRow.childArtifactRetentionSummaryBoundCount, CURRENT_NO_WINDOW_TOTAL_PROOF_RUNS - 1)
      }
    },
    {
      name: 'no-window suite startup, command-safety, action dossier, completion audit, owner evidence submissions, operator readiness, and open gate contract sync child proofs must keep current contracts',
      run: () => {
        const artifacts = fakeArtifactJson()
        const proof = artifacts[CURRENT.noWindowSuite].rounds[0].proofs
          .find(row => row.id === 'startup-no-false-complete')
        proof.report.cases = proof.report.cases
          .filter(item => item.name !== CURRENT_STARTUP_NO_FALSE_COMPLETE_REQUIRED_CASES[1])
        proof.report.summary.caseCount = CURRENT_STARTUP_NO_FALSE_COMPLETE_CASE_COUNT - 1
        proof.proofSpecificContractOk = false
        const report = runValidationWithFixtures({ artifacts })
        assert.equal(report.allPassed, false)
        assert.match(JSON.stringify(report.failures), /startup-no-false-complete/u)
        assert.match(JSON.stringify(report.failures), /22-case startup idle-prompt/u)

        const commandSafetyArtifacts = fakeArtifactJson()
        const commandSafetyProof = commandSafetyArtifacts[CURRENT.noWindowSuite].rounds[0].proofs
          .find(row => row.id === 'r9-no-window-command-safety')
        commandSafetyProof.report.selfTest.caseCount = CURRENT_COMMAND_SAFETY_SELF_TEST_CASE_COUNT - 1
        commandSafetyProof.report.violationCount = 1
        commandSafetyProof.report.assertions.noWindowSuiteHasNoForbiddenExecutableTokens = false
        commandSafetyProof.proofSpecificContractOk = false
        const commandSafetyReport = runValidationWithFixtures({ artifacts: commandSafetyArtifacts })
        assert.equal(commandSafetyReport.allPassed, false)
        assert.match(JSON.stringify(commandSafetyReport.failures), /r9-no-window-command-safety/u)
        assert.match(JSON.stringify(commandSafetyReport.failures), /command-safety/u)

        const actionDossierArtifacts = fakeArtifactJson()
        const actionDossierProof = actionDossierArtifacts[CURRENT.noWindowSuite].rounds[0].proofs
          .find(row => row.id === 'r9-open-gate-action-dossier')
        actionDossierProof.report.selfTest.caseCount = CURRENT_ACTION_DOSSIER_SELF_TEST_CASE_COUNT - 1
        actionDossierProof.report.assertions.sourceLedgerOperatorReadinessSemanticRulesRequired = false
        const actionDossierReport = runValidationWithFixtures({ artifacts: actionDossierArtifacts })
        assert.equal(actionDossierReport.allPassed, false)
        assert.match(JSON.stringify(actionDossierReport.failures), /r9-open-gate-action-dossier/u)
        assert.match(JSON.stringify(actionDossierReport.failures), /action-dossier child report/u)

        const completionAuditArtifacts = fakeArtifactJson()
        const completionAuditProof = completionAuditArtifacts[CURRENT.noWindowSuite].rounds[0].proofs
          .find(row => row.id === 'r9-completion-audit')
        completionAuditProof.report.selfTest.caseCount = CURRENT_COMPLETION_AUDIT_SELF_TEST_CASE_COUNT - 1
        completionAuditProof.report.assertions.actionDossierRequiresOperatorReadinessSemanticRules = false
        completionAuditProof.report.assertions.latestLedgerSelectionStrategyBound = false
        completionAuditProof.report.latestLedger.selectionStrategy = 'latest-strict-json'
        const completionAuditReport = runValidationWithFixtures({ artifacts: completionAuditArtifacts })
        assert.equal(completionAuditReport.allPassed, false)
        assert.match(JSON.stringify(completionAuditReport.failures), /r9-completion-audit/u)
        assert.match(JSON.stringify(completionAuditReport.failures), /completion-audit child report/u)

        const contractSyncArtifacts = fakeArtifactJson()
        const contractSyncProof = contractSyncArtifacts[CURRENT.noWindowSuite].rounds[0].proofs
          .find(row => row.id === 'r9-open-gate-contract-sync')
        contractSyncProof.report.selfTest.caseCount = CURRENT_OPEN_GATE_CONTRACT_SYNC_SELF_TEST_CASE_COUNT - 1
        const contractSyncReport = runValidationWithFixtures({ artifacts: contractSyncArtifacts })
        assert.equal(contractSyncReport.allPassed, false)
        assert.match(JSON.stringify(contractSyncReport.failures), /r9-open-gate-contract-sync/u)
        assert.match(
          JSON.stringify(contractSyncReport.failures),
          new RegExp(`${CURRENT_OPEN_GATE_CONTRACT_SYNC_SELF_TEST_CASE_COUNT}-case contract-sync child report`, 'u')
        )

        const contractSyncSelectionArtifacts = fakeArtifactJson()
        const contractSyncSelectionProof = contractSyncSelectionArtifacts[CURRENT.noWindowSuite].rounds[0].proofs
          .find(row => row.id === 'r9-open-gate-contract-sync')
        contractSyncSelectionProof.report.artifactValidation.selection.selectedFileNames.docPointerSync =
          '2026-06-09-r9-doc-pointer-sync-bootstrap-check.json'
        const contractSyncSelectionReport = runValidationWithFixtures({ artifacts: contractSyncSelectionArtifacts })
        assert.equal(contractSyncSelectionReport.allPassed, false)
        assert.match(JSON.stringify(contractSyncSelectionReport.failures), /r9-open-gate-contract-sync/u)
        assert.match(JSON.stringify(contractSyncSelectionReport.failures), /current selected artifact file names/u)

        const contractSyncDocPointerRefreshArtifacts = fakeArtifactJson()
        for (const round of contractSyncDocPointerRefreshArtifacts[CURRENT.noWindowSuite].rounds) {
          const contractSyncRefreshProof = round.proofs
            .find(item => item.id === 'r9-open-gate-contract-sync')
          const noWindowSuiteRow = contractSyncRefreshProof.report.artifactValidation.checked.docPointerSync
            .keyFields.noWindowSuiteRow
          noWindowSuiteRow.docPointerSyncRefreshBootstrap = true
          noWindowSuiteRow.artifactValidationDeferredUntilStrictStandalone = true
          noWindowSuiteRow.allRequiredChildFreshnessFieldsPresent = false
          noWindowSuiteRow.childFreshness = Object.fromEntries(
            BOOTSTRAP_CONTRACT_SYNC_DOC_POINTER_NO_WINDOW_SUITE_ROW_FIELDS
              .map(field => [field, false])
          )
          noWindowSuiteRow.temporaryWorkspaceCleanupPolicy = null
          noWindowSuiteRow.temporaryWorkspaceCleanupAttempted = null
          noWindowSuiteRow.temporaryWorkspaceCleanupCleaned = null
          noWindowSuiteRow.temporaryWorkspaceCleanupPassed = null
          noWindowSuiteRow.ownerEvidenceSubmissionsChildSelfTestCaseCount = null
          noWindowSuiteRow.expectedOwnerEvidenceSubmissionsSelfTestCaseCount = null
          noWindowSuiteRow.openGateContractSyncChildOwnerReadinessSafePreflightProofCount = null
          noWindowSuiteRow.openGateContractSyncChildOwnerReadinessSafePreflightRowCount = null
          noWindowSuiteRow.expectedOpenGateContractSyncChildOwnerReadinessSafePreflightRowCount = null
          noWindowSuiteRow.sourceProofCount = null
          noWindowSuiteRow.sourceProofIds = null
        }
        const contractSyncDocPointerRefreshReport =
          runValidationWithFixtures({ artifacts: contractSyncDocPointerRefreshArtifacts })
        assert.equal(contractSyncDocPointerRefreshReport.allPassed, true)
        assert.equal(
          contractSyncDocPointerRefreshReport.artifactValidation.checked
            .find(row => row.id === 'no-window-suite')
            ?.openGateContractSyncChildCurrent,
          true
        )

        const contractSyncOperatorMirrorOneLagArtifacts = fakeArtifactJson()
        for (const round of contractSyncOperatorMirrorOneLagArtifacts[CURRENT.noWindowSuite].rounds) {
          const contractSyncRefreshProof = round.proofs
            .find(item => item.id === 'r9-open-gate-contract-sync')
          const noWindowSuiteRow = contractSyncRefreshProof.report.artifactValidation.checked.docPointerSync
            .keyFields.noWindowSuiteRow
          noWindowSuiteRow.current = true
          noWindowSuiteRow.allRequiredChildFreshnessFieldsPresent = false
          noWindowSuiteRow.childFreshness.operatorExecutionPackMirrorContractCurrent = false
          noWindowSuiteRow.childFreshness.visibleTerminalConsentChildCurrent = false
        }
        const contractSyncOperatorMirrorOneLagReport =
          runValidationWithFixtures({ artifacts: contractSyncOperatorMirrorOneLagArtifacts })
        assertSelfTestReportPassed(
          contractSyncOperatorMirrorOneLagReport,
          'contract-sync one-lag operator execution-pack mirror row passes through no-window child validation'
        )
        assert.equal(
          contractSyncOperatorMirrorOneLagReport.artifactValidation.checked
            .find(row => row.id === 'no-window-suite')
            ?.openGateContractSyncChildCurrent,
          true
        )

        const canonicalContractSyncOperatorMirrorOneLagArtifacts = fakeArtifactJson()
        const canonicalNoWindowSuiteRow =
          canonicalContractSyncOperatorMirrorOneLagArtifacts[CURRENT.openGateContractSync]
            .artifactValidation.checked.docPointerSync.keyFields.noWindowSuiteRow
        canonicalNoWindowSuiteRow.current = true
        canonicalNoWindowSuiteRow.allRequiredChildFreshnessFieldsPresent = false
        canonicalNoWindowSuiteRow.childFreshness.operatorExecutionPackMirrorContractCurrent = false
        canonicalNoWindowSuiteRow.childFreshness.visibleTerminalConsentChildCurrent = false
        const canonicalContractSyncOperatorMirrorOneLagReport =
          runValidationWithFixtures({
            artifacts: canonicalContractSyncOperatorMirrorOneLagArtifacts,
            allowDocPointerRefreshBootstrap: true
          })
        assertSelfTestReportPassed(
          canonicalContractSyncOperatorMirrorOneLagReport,
          'canonical contract-sync one-lag operator execution-pack mirror row passes only during doc-pointer refresh bootstrap'
        )
        assert.equal(
          canonicalContractSyncOperatorMirrorOneLagReport.artifactValidation.checked
            .find(row => row.id === 'open-gate-contract-sync')
            ?.docPointerNoWindowSuiteRowOneLagRefreshBootstrap,
          true
        )

        const contractSyncSafePreflightArtifacts = fakeArtifactJson()
        const contractSyncSafePreflightProof = contractSyncSafePreflightArtifacts[CURRENT.noWindowSuite]
          .rounds[0].proofs
          .find(row => row.id === 'r9-open-gate-contract-sync')
        contractSyncSafePreflightProof.report.artifactValidation.checked.docPointerSync
          .keyFields.ownerEvidenceOperatorReadinessRow.operatorExecutionPackRows
          .allRowsHaveCurrentSafePreflightCommandIdentities = false
        const contractSyncSafePreflightReport =
          runValidationWithFixtures({ artifacts: contractSyncSafePreflightArtifacts })
        assert.equal(contractSyncSafePreflightReport.allPassed, false)
        assert.match(JSON.stringify(contractSyncSafePreflightReport.failures), /r9-open-gate-contract-sync/u)
        assert.match(JSON.stringify(contractSyncSafePreflightReport.failures), /safe-preflight row/u)

        const visibleTerminalConsentArtifacts = fakeArtifactJson()
        const visibleTerminalConsentProof = visibleTerminalConsentArtifacts[CURRENT.noWindowSuite]
          .rounds[0].proofs
          .find(row => row.id === 'visible-terminal-consent')
        visibleTerminalConsentProof.report.assertions.noBenchTestsPassed = false
        const visibleTerminalConsentReport =
          runValidationWithFixtures({ artifacts: visibleTerminalConsentArtifacts })
        assert.equal(visibleTerminalConsentReport.allPassed, false)
        assert.match(JSON.stringify(visibleTerminalConsentReport.failures), /visible-terminal-consent/u)
        assert.match(JSON.stringify(visibleTerminalConsentReport.failures), /zero pass\/failure pollution/u)

        const visibleTerminalPortableArtifacts = fakeArtifactJson()
        const visibleTerminalPortableProof = visibleTerminalPortableArtifacts[CURRENT.noWindowSuite]
          .rounds[0].proofs
          .find(row => row.id === 'visible-terminal-consent')
        visibleTerminalPortableProof.report.assertions.liveCliCommandResolutionPortable = false
        const visibleTerminalPortableReport =
          runValidationWithFixtures({ artifacts: visibleTerminalPortableArtifacts })
        assert.equal(visibleTerminalPortableReport.allPassed, false)
        assert.match(JSON.stringify(visibleTerminalPortableReport.failures), /visible-terminal-consent/u)

        const visibleTerminalTimeoutArtifacts = fakeArtifactJson()
        const visibleTerminalTimeoutProof = visibleTerminalTimeoutArtifacts[CURRENT.noWindowSuite]
          .rounds[0].proofs.find(row => row.id === 'visible-terminal-consent')
        visibleTerminalTimeoutProof.report.vitest.timedOut = true
        visibleTerminalTimeoutProof.report.assertions.proofDidNotTimeOut = false
        const visibleTerminalTimeoutReport =
          runValidationWithFixtures({ artifacts: visibleTerminalTimeoutArtifacts })
        assert.equal(visibleTerminalTimeoutReport.allPassed, false)
        assert.match(JSON.stringify(visibleTerminalTimeoutReport.failures), /visible-terminal-consent/u)

        const ownerEvidenceSubmissionsArtifacts = fakeArtifactJson()
        const ownerEvidenceSubmissionsProof = ownerEvidenceSubmissionsArtifacts[CURRENT.noWindowSuite].rounds[0].proofs
          .find(row => row.id === 'r9-owner-evidence-submissions')
        ownerEvidenceSubmissionsProof.report.selfTest.caseCount = CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT - 1
        ownerEvidenceSubmissionsProof.report.assertions.acceptedSubmissionsHaveNoTemplatePlaceholders = false
        ownerEvidenceSubmissionsProof.report.assertions.incomingReadmeEnvironmentGuidanceCurrent = false
        ownerEvidenceSubmissionsProof.report.incomingReadmeEnvironmentGuidanceContract.passed = false
        ownerEvidenceSubmissionsProof.report.incomingReadmeEnvironmentGuidanceContract.missingTokens = [
          '| `R9-ACTION-ADMIN-ZERO-EGRESS-CAPTURE` | `ASSERT_NO_TELEMETRY` | `zero-egress-capture-report` | `administrator=true`, `pnpmDevAuthorized=true` |'
        ]
        ownerEvidenceSubmissionsProof.report.assertions.incomingReadmeTemplateScaffoldingGuidanceCurrent = false
        ownerEvidenceSubmissionsProof.report.incomingReadmeTemplateScaffoldingGuidanceContract.passed = false
        ownerEvidenceSubmissionsProof.report.incomingReadmeTemplateScaffoldingGuidanceContract.missingTokens = [
          'Template generation is a no-window scaffolding mode.'
        ]
        const ownerEvidenceSubmissionsReport = runValidationWithFixtures({ artifacts: ownerEvidenceSubmissionsArtifacts })
        assert.equal(ownerEvidenceSubmissionsReport.allPassed, false)
        assert.match(JSON.stringify(ownerEvidenceSubmissionsReport.failures), /r9-owner-evidence-submissions/u)
        assert.match(JSON.stringify(ownerEvidenceSubmissionsReport.failures), /incomingReadmeTemplateScaffoldingGuidanceCurrent|incomingReadmeTemplateScaffoldingGuidanceContract/u)
        assert.match(
          JSON.stringify(ownerEvidenceSubmissionsReport.failures),
          new RegExp(`${CURRENT_OWNER_EVIDENCE_SELF_TEST_CASE_COUNT}-case owner-evidence-submissions child report`, 'u')
        )

        const operatorReadinessArtifacts = fakeArtifactJson()
        const operatorReadinessProof = operatorReadinessArtifacts[CURRENT.noWindowSuite].rounds[0].proofs
          .find(row => row.id === 'r9-owner-evidence-operator-readiness')
        operatorReadinessProof.report.selfTest.caseCount = CURRENT_OPERATOR_READINESS_SELF_TEST_CASE_COUNT - 1
        operatorReadinessProof.report.assertions.executionPackIncludesRawEvidenceSemanticReviewRules = false
        const operatorReadinessReport = runValidationWithFixtures({ artifacts: operatorReadinessArtifacts })
        assert.equal(operatorReadinessReport.allPassed, false)
        assert.match(JSON.stringify(operatorReadinessReport.failures), /r9-owner-evidence-operator-readiness/u)
        assert.match(JSON.stringify(operatorReadinessReport.failures), /operator-readiness child report/u)
      }
    },
    {
      name: 'no-window suite taskmgr parity child proof contract must pass',
      run: () => {
        const artifacts = fakeArtifactJson()
        artifacts[CURRENT.noWindowSuite].rounds[0].proofs
          .find(proof => proof.id === 'taskmgr-parity')
          .proofSpecificContractOk = false
        const report = runValidationWithFixtures({ artifacts })
        assert.equal(report.allPassed, false)
        assert.match(JSON.stringify(report.failures), /taskmgr-parity/u)
        assert.match(JSON.stringify(report.failures), /proofSpecificContractOk=true/u)
      }
    },
    {
      name: 'no-window suite taskmgr parity child proof must keep process-count reference, raw source metadata, comparable columns, and available-memory derivation',
      run: () => {
        const processReferenceArtifacts = fakeArtifactJson()
        const processReferenceProof = processReferenceArtifacts[CURRENT.noWindowSuite].rounds[0].proofs
          .find(row => row.id === 'taskmgr-parity')
        delete processReferenceProof.report.summary.independentProcessCount
        delete processReferenceProof.report.summary.independentProcessSource
        processReferenceProof.report.assertions.independentProcessReferenceLive = false
        processReferenceProof.report.assertions.independentProcessReferenceSourceAllowed = false
        const processReferenceReport = runValidationWithFixtures({ artifacts: processReferenceArtifacts })
        assert.equal(processReferenceReport.allPassed, false)
        assert.match(JSON.stringify(processReferenceReport.failures), /taskmgr-parity/u)
        assert.match(JSON.stringify(processReferenceReport.failures), /truthful process-count reference/u)

        const rawSourceArtifacts = fakeArtifactJson()
        const rawSourceProof = rawSourceArtifacts[CURRENT.noWindowSuite].rounds[0].proofs
          .find(row => row.id === 'taskmgr-parity')
        delete rawSourceProof.report.summary.allModeRawProcessEnumeration
        rawSourceProof.report.assertions.rawProcessSourceObservable = false
        const rawSourceReport = runValidationWithFixtures({ artifacts: rawSourceArtifacts })
        assert.equal(rawSourceReport.allPassed, false)
        assert.match(JSON.stringify(rawSourceReport.failures), /taskmgr-parity/u)
        assert.match(JSON.stringify(rawSourceReport.failures), /raw process source metadata/u)

        const comparableArtifacts = fakeArtifactJson()
        const comparableProof = comparableArtifacts[CURRENT.noWindowSuite].rounds[0].proofs
          .find(row => row.id === 'taskmgr-parity')
        delete comparableProof.report.summary.taskManagerComparableColumns
        comparableProof.report.assertions.taskManagerComparableColumnsPresent = false
        const comparableReport = runValidationWithFixtures({ artifacts: comparableArtifacts })
        assert.equal(comparableReport.allPassed, false)
        assert.match(JSON.stringify(comparableReport.failures), /taskmgr-parity/u)
        assert.match(JSON.stringify(comparableReport.failures), /comparable Task Manager columns/u)

        const cpuActivityArtifacts = fakeArtifactJson()
        const cpuActivityProof = cpuActivityArtifacts[CURRENT.noWindowSuite].rounds[0].proofs
          .find(row => row.id === 'taskmgr-parity')
        cpuActivityProof.report.summary.taskManagerComparableColumns.cpuPercentRange.max = 0
        cpuActivityProof.report.summary.taskManagerComparableColumns.positiveCpuRowCount = 0
        cpuActivityProof.report.summary.taskManagerComparableColumns.currentProcessCpuPercent = 0
        cpuActivityProof.report.assertions.taskManagerCpuActivityObserved = false
        const cpuActivityReport = runValidationWithFixtures({ artifacts: cpuActivityArtifacts })
        assert.equal(cpuActivityReport.allPassed, false)
        assert.match(JSON.stringify(cpuActivityReport.failures), /taskmgr-parity/u)
        assert.match(JSON.stringify(cpuActivityReport.failures), /sampled CPU activity/u)

        const availableMemoryArtifacts = fakeArtifactJson()
        const availableMemoryProof = availableMemoryArtifacts[CURRENT.noWindowSuite].rounds[0].proofs
          .find(row => row.id === 'taskmgr-parity')
        availableMemoryProof.report.assertions.memoryDerivesUsedFromAvailableWhenAvailablePresent = false
        const availableMemoryReport = runValidationWithFixtures({ artifacts: availableMemoryArtifacts })
        assert.equal(availableMemoryReport.allPassed, false)
        assert.match(JSON.stringify(availableMemoryReport.failures), /taskmgr-parity/u)
        assert.match(JSON.stringify(availableMemoryReport.failures), /available-memory derivation/u)
      }
    },
    {
      name: 'readiness ledgers must carry current embedded doc-pointer contract count and operator runbook row summary',
      run: () => {
        const refreshArtifacts = fakeArtifactJson()
        refreshArtifacts[CURRENT.readinessRefresh].evidence.r9OpenGateContractSync.keyFields.currentContract.docPointerSelfTestCaseCount =
          CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT - 1
        const refreshReport = runValidationWithFixtures({ artifacts: refreshArtifacts })
        assert.equal(refreshReport.allPassed, false)
        assert.match(JSON.stringify(refreshReport.failures), /readiness-refresh/u)
        assert.match(JSON.stringify(refreshReport.failures), /docPointerSelfTestCaseCount/u)

        const finalArtifacts = fakeArtifactJson()
        finalArtifacts[CURRENT.finalReadiness].evidence.r9OpenGateContractSync.keyFields.currentContract.docPointerSelfTestCaseCount =
          CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT - 1
        const finalReport = runValidationWithFixtures({ artifacts: finalArtifacts })
        assert.equal(finalReport.allPassed, false)
        assert.match(JSON.stringify(finalReport.failures), /final-readiness/u)
        assert.match(JSON.stringify(finalReport.failures), /docPointerSelfTestCaseCount/u)

        const operatorRowsArtifacts = fakeArtifactJson()
        delete operatorRowsArtifacts[CURRENT.finalReadiness].evidence.r9OwnerEvidenceOperatorReadiness.keyFields.executionPackRows
        const operatorRowsReport = runValidationWithFixtures({ artifacts: operatorRowsArtifacts })
        assert.equal(operatorRowsReport.allPassed, false)
        assert.match(JSON.stringify(operatorRowsReport.failures), /final-readiness/u)
        assert.match(JSON.stringify(operatorRowsReport.failures), /executionPackRows/u)
      }
    },
    {
      name: 'final readiness operator runbook row summary and gate evidence must keep canonical bindings',
      run: () => {
        const artifacts = fakeArtifactJson()
        artifacts[CURRENT.finalReadiness]
          .evidence
          .r9OwnerEvidenceOperatorReadiness
          .keyFields
          .executionPackRows
          .rows[0]
          .gateId = 'STALE_GATE_ID'
        const report = runValidationWithFixtures({ artifacts })
        assert.equal(report.allPassed, false)
        assert.match(JSON.stringify(report.failures), /final-readiness/u)
        assert.match(JSON.stringify(report.failures), /canonical operator execution-pack gate/u)

        const forbiddenCommandArtifacts = fakeArtifactJson()
        forbiddenCommandArtifacts[CURRENT.finalReadiness]
          .evidence
          .r9OwnerEvidenceOperatorReadiness
          .keyFields
          .executionPackRows
          .rows[0]
          .defaultForbiddenCommands = ['pnpm dev']
        forbiddenCommandArtifacts[CURRENT.finalReadiness]
          .evidence
          .r9OwnerEvidenceOperatorReadiness
          .keyFields
          .executionPackRows
          .rows[0]
          .defaultForbiddenCommandCount = 1
        const forbiddenCommandReport = runValidationWithFixtures({ artifacts: forbiddenCommandArtifacts })
        assert.equal(forbiddenCommandReport.allPassed, false)
        assert.match(JSON.stringify(forbiddenCommandReport.failures), /final-readiness/u)
        assert.match(JSON.stringify(forbiddenCommandReport.failures), /canonical operator execution-pack gate/u)

        const evidenceArtifacts = fakeArtifactJson()
        evidenceArtifacts[CURRENT.finalReadiness].gates[0].currentEvidence =
          evidenceArtifacts[CURRENT.finalReadiness].gates[0].currentEvidence
            .replace('16 planned submission/raw-evidence filenames', 'planned evidence files')
        const evidenceReport = runValidationWithFixtures({ artifacts: evidenceArtifacts })
        assert.equal(evidenceReport.allPassed, false)
        assert.match(JSON.stringify(evidenceReport.failures), /final-readiness/u)
        assert.match(JSON.stringify(evidenceReport.failures), /currentEvidence/u)
      }
    },
    {
      name: 'current docs must include current incoming owner evidence',
      run: () => {
        const docs = fakeDocs()
        docs['master-prd'] = docs['master-prd'].replaceAll(CURRENT.currentIncomingOwnerEvidence, 'missing-current-owner.json')
        const report = runValidationWithFixtures({ docs })
        assert.equal(report.allPassed, false)
        assert.match(JSON.stringify(report.failures), /missing current required pointer text/u)
      }
    },
    {
      name: 'current docs must include current no-window suite evidence',
      run: () => {
        const docs = fakeDocs()
        docs['ai-detection-r9'] = docs['ai-detection-r9'].replaceAll(CURRENT.noWindowSuite, 'missing-no-window-suite.json')
        const report = runValidationWithFixtures({ docs })
        assert.equal(report.allPassed, false)
        assert.match(JSON.stringify(report.failures), /missing current required pointer text/u)
      }
    },
    {
      name: 'current docs must keep current operator semantic rule count wording',
      run: () => {
        const docs = fakeDocs()
        docs['ai-detection-r9'] = docs['ai-detection-r9']
          .replace('7-row / 16-unique-filename / 42-rule / 10-review-checklist',
            '7-row / 16-unique-filename / 40-rule / 10-review-checklist')
        docs['task-prd'] = docs['task-prd']
          .replace('7-row / 16-unique-filename / 42-semantic-rule / 10-review-checklist',
            '7-row / 16-unique-filename / 40-semantic-rule / 10-review-checklist')
        docs['task-design'] = docs['task-design']
          .replace('42 semantic review rules', '40 semantic rules')
        const report = runValidationWithFixtures({ docs })
        assert.equal(report.allPassed, false)
        assert.match(JSON.stringify(report.failures), /missing current required pointer text/u)
      }
    },
    {
      name: 'current docs must include current no-window command-safety artifact',
      run: () => {
        const docs = fakeDocs()
        docs['ai-detection-r9'] = docs['ai-detection-r9'].replaceAll(CURRENT.noWindowCommandSafety, 'missing-no-window-command-safety.json')
        const report = runValidationWithFixtures({ docs })
        assert.equal(report.allPassed, false)
        assert.match(JSON.stringify(report.failures), /missing current required pointer text/u)

        const staleDocs = fakeDocs()
        staleDocs['ai-detection-r9'] += '\nLatest local artifact: artifacts/r9-no-window-command-safety/2026-06-09-r9-no-window-command-safety-open-gate-contract-sync.json\n'
        const staleReport = runValidationWithFixtures({ docs: staleDocs })
        assert.equal(staleReport.allPassed, false)
        assert.match(JSON.stringify(staleReport.failures), /superseded timestamp-contract artifacts/u)
      }
    },
    {
      name: 'current docs reject malformed artifact path prefixes',
      run: () => {
        const docs = fakeDocs()
        docs.overview += '\nCurrent no-window suite: artgrepifacts/r9-no-window-proof-suite/bad.json\n'
        docs['master-prd'] += '\nCurrent command safety: artifcats/r9-no-window-command-safety/bad.json\n'
        const report = runValidationWithFixtures({ docs })
        assert.equal(report.allPassed, false)
        const serializedFailures = JSON.stringify(report.failures)
        assert.match(serializedFailures, /malformed artifact path prefixes/u)
        assert.match(serializedFailures, /artgrepifacts\//u)
        assert.match(serializedFailures, /artifcats\//u)
      }
    },
    {
      name: 'current docs cannot use historical template pack as current pointer',
      run: () => {
        const docs = fakeDocs()
        docs['ai-detection-r9'] += `\nCurrent pack ${STALE_TEMPLATE_PACK_TOKENS[0]}\n`
        const report = runValidationWithFixtures({ docs })
        assert.equal(report.allPassed, false)
        assert.match(JSON.stringify(report.failures), /historical 2026-06-08 template pack/u)
      }
    },
    {
      name: 'current docs cannot use superseded timestamp-contract final chain',
      run: () => {
        const docs = fakeDocs()
        docs.overview += '\nCurrent artifact 2026-06-09-r9-open-gates-readiness-timestamp-contract-suite-final.json\n'
        const report = runValidationWithFixtures({ docs })
        assert.equal(report.allPassed, false)
        assert.match(JSON.stringify(report.failures), /superseded timestamp-contract/u)
      }
    },
    {
      name: 'completion report must include current no-window suite doc-pointer stale-count summary pointer',
      run: () => {
        const docs = fakeDocs()
        docs['completion-report'] = docs['completion-report']
          .replace('## 125. 2026-06-19 contract-sync doc-pointer suite row canonical path binding', '')
          .replace('This pointer supersedes §125', '')
          .replace('## 126. 2026-06-19 contract-sync doc-pointer final-readiness canonical path binding', '')
          .replace('This pointer supersedes §126', '')
          .replace('## 127. 2026-06-19 contract-sync doc-pointer full artifact-row canonical path binding', '')
          .replace('This pointer supersedes §127', '')
          .replace('## 128. 2026-06-19 readiness contract-sync current self-test selector binding', '')
          .replace('This pointer supersedes §128', '')
          .replace('## 129. 2026-06-19 doc-pointer docs and task PRD stale readiness count guard', '')
          .replace('This pointer supersedes §129', '')
          .replace('## 130. 2026-06-19 doc-pointer docs and prompts completion-report pointer guard', '')
          .replace('This pointer supersedes §130', '')
          .replace('## 131. 2026-06-19 doc-pointer generic completion-report pointer guard', '')
          .replace('This pointer supersedes §124', '')
          .replace('## 124. 2026-06-19 doc-pointer downstream suite checked-row binding contract', '')
          .replace('This pointer supersedes §123', '')
          .replace('## 123. 2026-06-19 doc-pointer durable suite child stale-count assertion', '')
          .replace('This pointer supersedes §122', '')
          .replace('## 122. 2026-06-19 doc-pointer downstream suite stale reference-count summary contract', '')
          .replace('This pointer supersedes §121', '')
          .replace('## 121. 2026-06-19 no-window suite doc-pointer stale reference-count summary', '')
          .replace('This pointer supersedes §120', '')
          .replace('## 120. 2026-06-19 doc-pointer stale reference-count downstream contract', '')
          .replace('This pointer supersedes §119', '')
          .replace('## 119. 2026-06-19 current evidence-chain English stale count guard', '')
          .replace('This pointer supersedes §118', '')
          .replace('This pointer supersedes §117', '')
          .replace('superseded by the current final artifact chain in §131', '')
        const report = runValidationWithFixtures({ docs })
        assert.equal(report.allPassed, false)
        assert.match(JSON.stringify(report.failures), /missing current required pointer text/u)
      }
    },
    {
      name: 'completion report must include current pointer section header and self-test result row',
      run: () => {
        const docs = fakeDocs()
        docs['completion-report'] = docs['completion-report']
          .replace(CURRENT_COMPLETION_REPORT_HEADER, '')
          .replace(CURRENT_COMPLETION_REPORT_WHAT_CHANGED_HEADER, '')
          .replace(CURRENT_COMPLETION_REPORT_VALIDATION_HEADER, '')
          .replace(CURRENT_COMPLETION_REPORT_DOC_POINTER_SELF_TEST_RESULT, '')
          .replace(CURRENT_COMPLETION_REPORT_TASK_IMPLEMENT_STALE_GUARD_HEADER, '')
          .replace(CURRENT_COMPLETION_REPORT_TASK_IMPLEMENT_STALE_GUARD_RESULT, '')
          .replace(CURRENT_COMPLETION_REPORT_CONTRACT_SYNC_STALE_PROSE_HEADER, '')
          .replace(CURRENT_COMPLETION_REPORT_CONTRACT_SYNC_STALE_PROSE_RESULT, '')
          .replace(CURRENT_COMPLETION_REPORT_EXPANDED_DOCS_HEADER, '')
          .replace(CURRENT_COMPLETION_REPORT_EXPANDED_DOCS_RESULT, '')
          .replace(CURRENT_COMPLETION_REPORT_DOC_ID_MIRROR_HEADER, '')
          .replace(CURRENT_COMPLETION_REPORT_DOC_ID_MIRROR_RESULT, '')
          .replace(CURRENT_COMPLETION_REPORT_SUITE_DOC_ID_CHILD_SUMMARY_HEADER, '')
          .replace(CURRENT_COMPLETION_REPORT_SUITE_DOC_ID_CHILD_SUMMARY_RESULT, '')
          .replace(CURRENT_COMPLETION_REPORT_OPERATOR_FORBIDDEN_COMMAND_MIRROR_HEADER, '')
          .replace(CURRENT_COMPLETION_REPORT_OPERATOR_FORBIDDEN_COMMAND_MIRROR_RESULT, '')
          .replace(CURRENT_COMPLETION_REPORT_ACTION_DOSSIER_FORBIDDEN_COMMAND_IDENTITY_HEADER, '')
          .replace(CURRENT_COMPLETION_REPORT_ACTION_DOSSIER_FORBIDDEN_COMMAND_IDENTITY_RESULT, '')
          .replace(CURRENT_COMPLETION_REPORT_OPERATOR_READINESS_FORBIDDEN_COMMAND_IDENTITY_HEADER, '')
          .replace(CURRENT_COMPLETION_REPORT_OPERATOR_READINESS_FORBIDDEN_COMMAND_IDENTITY_RESULT, '')
          .replace(CURRENT_COMPLETION_REPORT_OPERATOR_READINESS_STALE_COUNT_GUARD_HEADER, '')
          .replace(CURRENT_COMPLETION_REPORT_OPERATOR_READINESS_STALE_COUNT_GUARD_RESULT, '')
          .replace(CURRENT_COMPLETION_REPORT_ACTIVE_SUBSECTION_STALE_COUNT_GUARD_HEADER, '')
          .replace(CURRENT_COMPLETION_REPORT_ACTIVE_SUBSECTION_STALE_COUNT_GUARD_RESULT, '')
          .replace(CURRENT_COMPLETION_REPORT_CURRENT_DOC_COUNT_SHAPE_GUARD_HEADER, '')
          .replace(CURRENT_COMPLETION_REPORT_CURRENT_DOC_COUNT_SHAPE_GUARD_RESULT, '')
          .replace(CURRENT_COMPLETION_REPORT_CONTRACT_SYNC_BOOTSTRAP_PATH_GUARD_HEADER, '')
          .replace(CURRENT_COMPLETION_REPORT_CONTRACT_SYNC_BOOTSTRAP_PATH_GUARD_RESULT, '')
          .replace(CURRENT_COMPLETION_REPORT_READINESS_BOOTSTRAP_PATH_GUARD_HEADER, '')
          .replace(CURRENT_COMPLETION_REPORT_READINESS_BOOTSTRAP_PATH_GUARD_RESULT, '')
          .replace(CURRENT_COMPLETION_REPORT_ARTIFACT_PATH_TYPO_GUARD_HEADER, '')
          .replace(CURRENT_COMPLETION_REPORT_ARTIFACT_PATH_TYPO_GUARD_RESULT, '')
          .replace(CURRENT_COMPLETION_REPORT_OPERATOR_READINESS_ROW_SUMMARY_HEADER, '')
          .replace(CURRENT_COMPLETION_REPORT_OPERATOR_READINESS_ROW_SUMMARY_RESULT, '')
          .replace(CURRENT_COMPLETION_REPORT_CONTRACT_SYNC_OWNER_READINESS_ROW_DOWNSTREAM_HEADER, '')
          .replace(CURRENT_COMPLETION_REPORT_CONTRACT_SYNC_OWNER_READINESS_ROW_DOWNSTREAM_RESULT, '')
          .replace(CURRENT_COMPLETION_REPORT_READINESS_CONTRACT_SYNC_OWNER_READINESS_ROW_HEADER, '')
          .replace(CURRENT_COMPLETION_REPORT_READINESS_CONTRACT_SYNC_OWNER_READINESS_ROW_RESULT, '')
          .replace(CURRENT_COMPLETION_REPORT_DOC_POINTER_FINAL_READINESS_CONTRACT_SYNC_OWNER_READINESS_ROW_HEADER, '')
          .replace(CURRENT_COMPLETION_REPORT_DOC_POINTER_FINAL_READINESS_CONTRACT_SYNC_OWNER_READINESS_ROW_RESULT, '')
          .replace(CURRENT_COMPLETION_REPORT_READINESS_ACTION_COMPLETION_SELECTOR_GUARD_HEADER, '')
          .replace(CURRENT_COMPLETION_REPORT_READINESS_ACTION_COMPLETION_SELECTOR_GUARD_RESULT, '')
          .replace(CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_CURRENT_INCOMING_SELECTOR_GUARD_HEADER, '')
          .replace(CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_CURRENT_INCOMING_SELECTOR_GUARD_RESULT, '')
          .replace(CURRENT_COMPLETION_REPORT_CLOSURE_REVIEW_DECISION_FILE_IDENTITY_HEADER, '')
          .replace(CURRENT_COMPLETION_REPORT_CLOSURE_REVIEW_DECISION_FILE_IDENTITY_RESULT, '')
          .replace(CURRENT_COMPLETION_REPORT_OPERATOR_PORTABLE_BOUND_ARTIFACT_GUIDANCE_HEADER, '')
          .replace(CURRENT_COMPLETION_REPORT_OPERATOR_PORTABLE_BOUND_ARTIFACT_GUIDANCE_RESULT, '')
          .replace(CURRENT_COMPLETION_REPORT_INCOMING_CLOSURE_REVIEW_FILENAME_GUIDANCE_HEADER, '')
          .replace(CURRENT_COMPLETION_REPORT_INCOMING_CLOSURE_REVIEW_FILENAME_GUIDANCE_RESULT, '')
          .replace(CURRENT_COMPLETION_REPORT_CLOSURE_REVIEW_DECISION_INTAKE_ISOLATION_HEADER, '')
          .replace(CURRENT_COMPLETION_REPORT_CLOSURE_REVIEW_DECISION_INTAKE_ISOLATION_RESULT, '')
          .replace(CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_SUITE_CHILD_COUNT_HEADER, '')
          .replace(CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_SUITE_CHILD_COUNT_RESULT, '')
          .replace(CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_RAW_SUBMISSION_MIRROR_HEADER, '')
          .replace(CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_RAW_SUBMISSION_MIRROR_RESULT, '')
          .replace(CURRENT_COMPLETION_REPORT_DOC_POINTER_REFRESH_CONTRACT_SYNC_ROW_HEADER, '')
          .replace(CURRENT_COMPLETION_REPORT_DOC_POINTER_REFRESH_CONTRACT_SYNC_ROW_RESULT, '')
          .replace(CURRENT_COMPLETION_REPORT_HISTORICAL_CURRENT_WORDING_GUARD_HEADER, '')
          .replace(CURRENT_COMPLETION_REPORT_HISTORICAL_CURRENT_WORDING_GUARD_RESULT, '')
          .replace(CURRENT_COMPLETION_REPORT_NO_WINDOW_SUITE_PROOF_ID_CONTRACT_HEADER, '')
          .replace(CURRENT_COMPLETION_REPORT_NO_WINDOW_SUITE_PROOF_ID_CONTRACT_RESULT, '')
          .replace(CURRENT_COMPLETION_REPORT_DOC_POINTER_61_STALE_PROSE_GUARD_HEADER, '')
          .replace(CURRENT_COMPLETION_REPORT_DOC_POINTER_61_STALE_PROSE_GUARD_RESULT, '')
          .replace(CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_README_CLOSURE_REVIEW_GUIDANCE_HEADER, '')
          .replace(CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_README_CLOSURE_REVIEW_GUIDANCE_RESULT, '')
          .replace(CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_README_CURRENT_REVISION_GUIDANCE_HEADER, '')
          .replace(CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_README_CURRENT_REVISION_GUIDANCE_RESULT, '')
          .replace(CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_README_REVIEW_STATUS_GUIDANCE_HEADER, '')
          .replace(CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_README_REVIEW_STATUS_GUIDANCE_RESULT, '')
          .replace(CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_README_ENVIRONMENT_GUIDANCE_HEADER, '')
          .replace(CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_README_ENVIRONMENT_GUIDANCE_RESULT, '')
          .replace(CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_README_TEMPLATE_SCAFFOLDING_GUIDANCE_HEADER, '')
          .replace(CURRENT_COMPLETION_REPORT_OWNER_EVIDENCE_README_TEMPLATE_SCAFFOLDING_GUIDANCE_RESULT, '')
          .replace(CURRENT_COMPLETION_REPORT_OPERATOR_SAFE_PREFLIGHT_COMMAND_IDENTITY_HEADER, '')
          .replace(CURRENT_COMPLETION_REPORT_OPERATOR_SAFE_PREFLIGHT_COMMAND_IDENTITY_RESULT, '')
          .replace(CURRENT_COMPLETION_REPORT_OPERATOR_SAFE_PREFLIGHT_COMMAND_IDENTITY_FIELDS_RESULT, '')
          .replace(CURRENT_COMPLETION_REPORT_NO_WINDOW_SUITE_SAFE_PREFLIGHT_SUMMARY_HEADER, '')
          .replace(CURRENT_COMPLETION_REPORT_NO_WINDOW_SUITE_SAFE_PREFLIGHT_SUMMARY_RESULT, '')
          .replace(CURRENT_COMPLETION_REPORT_NO_WINDOW_SUITE_SAFE_PREFLIGHT_COUNT_MIRROR_HEADER, '')
          .replace(CURRENT_COMPLETION_REPORT_NO_WINDOW_SUITE_SAFE_PREFLIGHT_COUNT_MIRROR_RESULT, '')
          .replace(CURRENT_COMPLETION_REPORT_CONTRACT_SYNC_DOC_POINTER_NO_WINDOW_ROW_HEADER, '')
          .replace(CURRENT_COMPLETION_REPORT_CONTRACT_SYNC_DOC_POINTER_NO_WINDOW_ROW_RESULT, '')
          .replace(CURRENT_COMPLETION_REPORT_DOC_POINTER_64_SEMANTIC_RULE_WORDING_HEADER, '')
          .replace(CURRENT_COMPLETION_REPORT_DOC_POINTER_64_SEMANTIC_RULE_WORDING_RESULT, '')
          .replace(CURRENT_COMPLETION_REPORT_DOC_POINTER_64_SEMANTIC_RULE_WORDING_BINDING_HEADER, '')
          .replace(CURRENT_COMPLETION_REPORT_DOC_POINTER_64_SEMANTIC_RULE_WORDING_BINDING_RESULT, '')
          .replace(CURRENT_COMPLETION_REPORT_DOC_POINTER_64_SELF_TEST_SUMMARY_HEADER, '')
          .replace(CURRENT_COMPLETION_REPORT_DOC_POINTER_64_SELF_TEST_SUMMARY_RESULT, '')
          .replace(CURRENT_COMPLETION_REPORT_VALIDATION_ROW_HISTORICAL_COUNT_GUARD_HEADER, '')
          .replace(CURRENT_COMPLETION_REPORT_VALIDATION_ROW_HISTORICAL_COUNT_GUARD_RESULT, '')
          .replace(CURRENT_COMPLETION_REPORT_WHAT_CHANGED_HISTORICAL_COUNT_GUARD_HEADER, '')
          .replace(CURRENT_COMPLETION_REPORT_WHAT_CHANGED_HISTORICAL_COUNT_GUARD_RESULT, '')
          .replace(CURRENT_COMPLETION_REPORT_MARKDOWN_HEADER_BINDING_GUARD_HEADER, '')
          .replace(CURRENT_COMPLETION_REPORT_MARKDOWN_HEADER_BINDING_GUARD_RESULT, '')
          .replace(CURRENT_COMPLETION_REPORT_DOC_POINTER_DEDICATED_COUNT_TOKEN_GUARD_HEADER, '')
          .replace(CURRENT_COMPLETION_REPORT_DOC_POINTER_DEDICATED_COUNT_TOKEN_GUARD_RESULT, '')
          .replace(CURRENT_COMPLETION_REPORT_NO_WINDOW_SUITE_SUCCESS_WORKSPACE_CLEANUP_HEADER, '')
          .replace(CURRENT_COMPLETION_REPORT_NO_WINDOW_SUITE_SUCCESS_WORKSPACE_CLEANUP_RESULT, '')
          .replace(CURRENT_COMPLETION_REPORT_TASK_IMPLEMENT_CURRENT_COUNT_STALE_GUARD_HEADER, '')
          .replace(CURRENT_COMPLETION_REPORT_TASK_IMPLEMENT_CURRENT_COUNT_STALE_GUARD_RESULT, '')
        const report = runValidationWithFixtures({ docs })
        assert.equal(report.allPassed, false)
        assert.match(JSON.stringify(report.failures), /missing current required pointer text/u)
        assert.match(JSON.stringify(report.failures), /Open-gate contract-sync doc-pointer checked-count mirror guard/u)
        assert.match(JSON.stringify(report.failures), /docPointerCheckedDocumentCount=14/u)
        assert.match(JSON.stringify(report.failures), /Open-gate contract-sync stale-count prose guard/u)
        assert.match(JSON.stringify(report.failures), /Doc-pointer expanded R9 docs coverage guard/u)
        assert.match(JSON.stringify(report.failures), /Doc-pointer checked-document id mirror guard/u)
        assert.match(JSON.stringify(report.failures), /Final-readiness bootstrap path and legacy-count guard/u)
        assert.match(JSON.stringify(report.failures), /No-window suite doc-pointer checked-document id child summary guard/u)
        assert.match(JSON.stringify(report.failures), /Final readiness operator default-forbidden command identity mirror guard/u)
        assert.match(JSON.stringify(report.failures), /Action dossier default-forbidden command identity contract/u)
        assert.match(JSON.stringify(report.failures), /Operator readiness default-forbidden command identity source contract/u)
        assert.match(JSON.stringify(report.failures), /Task implement current-count stale prose guard/u)
        assert.match(JSON.stringify(report.failures), /Operator readiness stale self-test count guard/u)
        assert.match(JSON.stringify(report.failures), /Completion-report active subsection stale-count guard/u)
        assert.match(JSON.stringify(report.failures), /Current-doc count-shape stale prose guard/u)
        assert.match(JSON.stringify(report.failures), /Contract-sync doc-pointer refresh bootstrap path guard/u)
        assert.match(JSON.stringify(report.failures), /Owner-evidence incoming closure-review filename guidance/u)
        assert.match(JSON.stringify(report.failures), /Owner-evidence closure-review decision intake isolation/u)
        assert.match(JSON.stringify(report.failures), /Owner-evidence suite-child self-test count direct-binding guard/u)
        assert.match(JSON.stringify(report.failures), /Owner-evidence raw-submission mirror and doc-pointer child count guard/u)
        assert.match(JSON.stringify(report.failures), /Doc-pointer refresh bootstrap contract-sync row hardening/u)
        assert.match(JSON.stringify(report.failures), /Completion-report historical current-wording guard/u)
        assert.match(JSON.stringify(report.failures), /No-window suite durable proof-id contract guard/u)
        assert.match(JSON.stringify(report.failures), /Doc-pointer 61-case stale prose guard/u)
        assert.match(JSON.stringify(report.failures), /Operator safe-preflight command identity contract/u)
        assert.match(JSON.stringify(report.failures), /No-window suite operator safe-preflight summary guard/u)
        assert.match(JSON.stringify(report.failures), /Contract-sync doc-pointer no-window row mirror guard/u)
        assert.match(JSON.stringify(report.failures), /Doc-pointer 64-case semantic-rule wording guard/u)
        assert.match(JSON.stringify(report.failures), /Doc-pointer semantic-rule wording current-section binding guard/u)
        assert.match(JSON.stringify(report.failures), /Doc-pointer current self-test summary semantic-rule binding guard/u)
        assert.match(JSON.stringify(report.failures), /Completion-report §146\.3 historical validation-row stale-count guard/u)
        assert.match(JSON.stringify(report.failures), /Completion-report §146\.2 historical what-changed stale-count guard/u)
        assert.match(JSON.stringify(report.failures), /Completion-report active subsection markdown-header binding guard/u)
        assert.match(JSON.stringify(report.failures), /No-window suite success-workspace cleanup guard/u)

        const relocatedDocs = fakeDocs()
        relocatedDocs['completion-report'] = relocatedDocs['completion-report']
          .replace(CURRENT_COMPLETION_REPORT_NO_WINDOW_SUITE_PROOF_ID_CONTRACT_HEADER, '')
        relocatedDocs['completion-report'] +=
          `\n## 135. Historical relocated required-token fixture\n${CURRENT_COMPLETION_REPORT_NO_WINDOW_SUITE_PROOF_ID_CONTRACT_HEADER}\n`
        const relocatedReport = runValidationWithFixtures({ docs: relocatedDocs })
        assert.equal(relocatedReport.allPassed, false)
        assert.match(JSON.stringify(relocatedReport.failures), /current completion-report section is missing required pointer text/u)
        assert.match(JSON.stringify(relocatedReport.failures), /No-window suite durable proof-id contract guard/u)
      }
    },
    {
      name: 'completion report must keep downstream operator mirror selector guard',
      run: () => {
        const docs = fakeDocs()
        docs['completion-report'] = docs['completion-report']
          .replace(CURRENT_COMPLETION_REPORT_DOWNSTREAM_OPERATOR_MIRROR_SELECTOR_HEADER, '')
          .replace(CURRENT_COMPLETION_REPORT_DOWNSTREAM_OPERATOR_MIRROR_SELECTOR_RESULT, '')
        docs['task-implement'] = docs['task-implement']
          .replace(CURRENT_TASK_IMPLEMENT_ACTION_DOSSIER_DOC_POINTER_OPERATOR_MIRROR_REQUIRED, '')
          .replace(CURRENT_TASK_IMPLEMENT_COMPLETION_AUDIT_DOC_POINTER_OPERATOR_MIRROR_REQUIRED, '')
          .replace(CURRENT_TASK_IMPLEMENT_DOWNSTREAM_DOC_POINTER_OPERATOR_MIRROR_SELECTOR_REQUIRED, '')
        const report = runValidationWithFixtures({ docs })
        const serializedFailures = JSON.stringify(report.failures)
        assert.equal(report.allPassed, false)
        assert.match(serializedFailures, /missing current required pointer text/u)
        assert.match(serializedFailures, /Downstream doc-pointer operator execution-pack mirror selector guard/u)
        assert.match(serializedFailures, /sourceLedgerDocPointerOperatorExecutionPackMirrorsRequired=true/u)
        assert.match(serializedFailures, /latestLedgerHasDocPointerOperatorExecutionPackMirrors=true/u)
        assert.match(
          serializedFailures,
          /downstream selector chain requires action dossier and completion audit/u
        )
      }
    },
    {
      name: 'completion report active subsection tokens must be markdown headers',
      run: () => {
        const docs = fakeDocs()
        docs['completion-report'] = docs['completion-report'].replace(
          CURRENT_COMPLETION_REPORT_WHAT_CHANGED_HISTORICAL_COUNT_GUARD_HEADER,
          `This prose mentions ${CURRENT_COMPLETION_REPORT_WHAT_CHANGED_HISTORICAL_COUNT_GUARD_HEADER}`
        )
        const report = runValidationWithFixtures({ docs })
        const serializedFailures = JSON.stringify(report.failures)
        assert.equal(report.allPassed, false)
        assert.match(serializedFailures, /current completion-report section is missing required pointer text/u)
        assert.match(serializedFailures, /Completion-report §146\.2 historical what-changed stale-count guard/u)
      }
    },
    {
      name: 'failed canonical doc-pointer report writes sidecar without clobbering passing final artifact',
      run: () => {
        withTempArtifactRoot(artifactRoot => {
          const canonicalPath = canonicalDocPointerSyncReportPath(artifactRoot)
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
          const writeResult = writeDocPointerSyncReport(canonicalPath, failingReport, { artifactRoot })
          assert.equal(writeResult.preservedCanonical, true)
          assert.notEqual(writeResult.reportPath, canonicalPath)
          assert.match(writeResult.reportPath, /\.failed-/u)
          assert.deepEqual(JSON.parse(readFileSync(canonicalPath, 'utf8')), passingReport)
          assert.deepEqual(JSON.parse(readFileSync(writeResult.reportPath, 'utf8')), failingReport)
        })
      }
    },
    {
      name: 'current docs must carry current doc-pointer self-test count',
      run: () => {
        const docs = fakeDocs()
        docs['ai-detection-r9'] = docs['ai-detection-r9']
          .replace(
            `current doc-pointer self-test contract is ${CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT} cases`,
            'current doc-pointer self-test contract is 40 cases'
          )
          .replace(
            `currentContract.docPointerSelfTestCaseCount=${CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT}`,
            'currentContract.docPointerSelfTestCaseCount=40'
        )
        docs['system-monitor-taskmgr'] += '\ndoc-pointer sync across 6 documents and 10 artifacts with a 41-case self-test\n'
        docs['system-monitor-taskmgr'] += '\ndoc-pointer sync across 8 documents and 11 artifacts with a 51-case self-test\n'
        docs['system-monitor-taskmgr'] += '\ndoc-pointer sync across 14 documents and 11 artifacts with a 61-case self-test\n'
        docs['system-monitor-taskmgr'] += '\ndoc-pointer sync across 14 documents and 11 artifacts with a 63-case self-test\n'
        docs['system-monitor-taskmgr'] += '\ndoc-pointer sync across 14 documents and 11 artifacts with a 64-case self-test\n'
        docs['system-monitor-taskmgr'] += '\ndoc-pointer sync across 14 documents and 11 artifacts with a 65-case self-test\n'
        docs['system-monitor-taskmgr'] += '\ndoc-pointer sync across 14 documents and 11 artifacts with a 68-case self-test\n'
        docs['ai-detection-r9'] += '\ndoc-pointer sync is 61-case\n'
        docs['ai-detection-r9'] += '\ndoc-pointer sync is 63-case\n'
        docs['ai-detection-r9'] += '\ndoc-pointer sync is 64-case\n'
        docs['ai-detection-r9'] += '\ndoc-pointer sync is 65-case\n'
        docs['ai-detection-r9'] += '\ndoc-pointer sync is 68-case\n'
        docs['ai-detection-r9'] += '\ncurrent doc-pointer self-test contract is 61 cases\n'
        docs['ai-detection-r9'] += '\ncurrent doc-pointer self-test contract is 63 cases\n'
        docs['ai-detection-r9'] += '\ncurrent doc-pointer self-test contract is 64 cases\n'
        docs['ai-detection-r9'] += '\ncurrent doc-pointer self-test contract is 65 cases\n'
        docs['ai-detection-r9'] += '\ncurrent doc-pointer self-test contract is 68 cases\n'
        docs['ai-detection-r9'] += '\nthe current doc-pointer report remains at 61 cases\n'
        docs['master-prd'] += '\nchecked documents=8\n8 个文档\n8 个 zero stale rows\n'
        docs['task-implement'] += '\nCurrent doc-pointer self-test count is 51.\n'
        docs['task-implement'] += '\nCurrent doc-pointer self-test count is 63.\n'
        docs['task-implement'] += '\nCurrent doc-pointer self-test count is 64.\n'
        docs['task-implement'] += '\nCurrent doc-pointer self-test count is 65.\n'
        docs['task-implement'] += '\nCurrent doc-pointer self-test count is 68.\n'
        docs['task-prd'] += '\nincluding the 6-document / 10-artifact pointer contract\ncurrentContract.docPointerSelfTestCaseCount=44\ndocPointerSelfTestCaseCount=57\ncurrentContract.docPointerSelfTestCaseCount=63\ndocPointerSelfTestCaseCount=63\ncurrentContract.docPointerSelfTestCaseCount=64\ndocPointerSelfTestCaseCount=64\ncurrentContract.docPointerSelfTestCaseCount=65\ndocPointerSelfTestCaseCount=65\ncurrentContract.docPointerSelfTestCaseCount=68\ndocPointerSelfTestCaseCount=68\n'
        const report = runValidationWithFixtures({ docs })
        assert.equal(report.allPassed, false)
        assert.match(JSON.stringify(report.failures), /doc-pointer self-test count/u)
        assert.match(JSON.stringify(report.failures), /"token":"doc-pointer sync across 8 documents and 11 artifacts with a 51-case self-test"/u)
        assert.match(JSON.stringify(report.failures), /"token":"doc-pointer sync across 14 documents and 11 artifacts with a 61-case self-test"/u)
        assert.match(JSON.stringify(report.failures), /"token":"doc-pointer sync across 14 documents and 11 artifacts with a 63-case self-test"/u)
        assert.match(JSON.stringify(report.failures), /"token":"doc-pointer sync across 14 documents and 11 artifacts with a 64-case self-test"/u)
        assert.match(JSON.stringify(report.failures), /"token":"doc-pointer sync across 14 documents and 11 artifacts with a 65-case self-test"/u)
        assert.match(JSON.stringify(report.failures), /"token":"doc-pointer sync across 14 documents and 11 artifacts with a 68-case self-test"/u)
        assert.match(JSON.stringify(report.failures), /"token":"doc-pointer sync is 61-case"/u)
        assert.match(JSON.stringify(report.failures), /"token":"doc-pointer sync is 63-case"/u)
        assert.match(JSON.stringify(report.failures), /"token":"doc-pointer sync is 64-case"/u)
        assert.match(JSON.stringify(report.failures), /"token":"doc-pointer sync is 65-case"/u)
        assert.match(JSON.stringify(report.failures), /"token":"doc-pointer sync is 68-case"/u)
        assert.match(JSON.stringify(report.failures), /"token":"current doc-pointer self-test contract is 61 cases"/u)
        assert.match(JSON.stringify(report.failures), /"token":"current doc-pointer self-test contract is 63 cases"/u)
        assert.match(JSON.stringify(report.failures), /"token":"current doc-pointer self-test contract is 64 cases"/u)
        assert.match(JSON.stringify(report.failures), /"token":"current doc-pointer self-test contract is 65 cases"/u)
        assert.match(JSON.stringify(report.failures), /"token":"current doc-pointer self-test contract is 68 cases"/u)
        assert.match(JSON.stringify(report.failures), /"token":"the current doc-pointer report remains at 61 cases"/u)
        assert.match(JSON.stringify(report.failures), /"token":"checked documents=8"/u)
        assert.match(JSON.stringify(report.failures), /"token":"8 个文档"/u)
        assert.match(JSON.stringify(report.failures), /"token":"8 个 zero stale rows"/u)
        assert.match(JSON.stringify(report.failures), /"token":"currentContract\.docPointerSelfTestCaseCount=44"/u)
        assert.match(JSON.stringify(report.failures), /"token":"currentContract\.docPointerSelfTestCaseCount=63"/u)
        assert.match(JSON.stringify(report.failures), /"token":"currentContract\.docPointerSelfTestCaseCount=64"/u)
        assert.match(JSON.stringify(report.failures), /"token":"currentContract\.docPointerSelfTestCaseCount=65"/u)
        assert.match(JSON.stringify(report.failures), /"token":"currentContract\.docPointerSelfTestCaseCount=68"/u)
        assert.match(JSON.stringify(report.failures), /"token":"docPointerSelfTestCaseCount=57"/u)
        assert.match(JSON.stringify(report.failures), /"token":"docPointerSelfTestCaseCount=63"/u)
        assert.match(JSON.stringify(report.failures), /"token":"docPointerSelfTestCaseCount=64"/u)
        assert.match(JSON.stringify(report.failures), /"token":"docPointerSelfTestCaseCount=65"/u)
        assert.match(JSON.stringify(report.failures), /"token":"docPointerSelfTestCaseCount=68"/u)
      }
    },
    {
      name: 'expanded docs must use dedicated doc-pointer count token',
      run: () => {
        const docs = fakeDocs()
        docs['console-bridge'] = docs['console-bridge'].replace(
          `docPointerSelfTestCaseCount=${CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT}`,
          `selfTest.caseCount=${CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT}`
        )
        const report = runValidationWithFixtures({ docs })
        const serializedFailures = JSON.stringify(report.failures)
        assert.equal(report.allPassed, false)
        assert.match(serializedFailures, /document is missing current required pointer text/u)
        assert.match(serializedFailures, /current document must not use superseded evidence-chain current markers/u)
        assert.match(
          serializedFailures,
          new RegExp(`"token":"selfTest\\.caseCount=${CURRENT_DOC_POINTER_SELF_TEST_CASE_COUNT}"`, 'u')
        )
      }
    },
    {
      name: 'current docs and prompts must reject stale evidence-chain current markers',
      run: () => {
        const snapshotDocs = fakeDocs()
        for (const id of CURRENT_SOURCE_MANIFEST_POINTER_DOCUMENT_IDS) {
          snapshotDocs[id] = snapshotDocs[id].replace(
            CURRENT_SOURCE_MANIFEST_POINTER_TOKEN,
            `${CURRENT_SOURCE_MANIFEST_POINTER_TOKEN} sourceManifestSha256=${'0'.repeat(64)}`
          )
        }
        const snapshotReport = runValidationWithFixtures({ docs: snapshotDocs })
        assert.equal(snapshotReport.allPassed, false)
        assert.equal(snapshotReport.assertions.promptCurrentStatusPointersCurrent, false)
        assert.equal(
          snapshotReport.promptCurrentStatusPointers.rows.every(row => row.currentSourceManifestSnapshotCount === 1),
          true
        )
        assert.match(
          JSON.stringify(snapshotReport.failures),
          /current source revision pointer must not hard-code a source-manifest snapshot/u
        )

        const docs = fakeDocs()
        docs['master-prd'] = docs['master-prd'].replaceAll(
          CURRENT_MASTER_PRD_STATUS_TOKEN,
          '- **状态**: 已收敛，待实现'
        )
        docs.overview = docs.overview.replaceAll(
          CURRENT_OVERVIEW_STATUS_TOKEN,
          '- **当前状态**: 已收敛，待实现'
        )
        docs['master-prd'] += '\nreadiness ledger 当前为 64-case self-test\n'
        docs['master-prd'] += '\nreadiness ledger 当前为 66-case self-test\n'
        docs.overview += '\nreadiness ledger 当前自测为 64 cases\nreadiness ledger 当前自测为 68 cases\n'
        docs['ai-detection-r9'] += '\nopen-gate contract sync is 32-case, open-gate contract sync is 39-case, and final readiness is 68-case\n'
        docs['master-prd'] += '\nopen-gate contract sync 40-case\n'
        docs.overview += '\nopen-gate contract sync 41-case\n'
        docs['system-monitor-taskmgr'] += '\nopen-gate/action/raw-evidence/flag sync plus doc-pointer final-chain validation in the 32-case contract-sync proof, doc-pointer sync across 6 documents and 10 artifacts with a 44-case self-test\n'
        docs['system-monitor-taskmgr'] += '\nopen-gate/action/raw-evidence/flag sync plus doc-pointer final-chain validation in the 38-case contract-sync proof\n'
        docs['system-monitor-taskmgr'] += '\nopen-gate/action/raw-evidence/flag sync plus doc-pointer final-chain validation in the 39-case contract-sync proof\n'
        docs['system-monitor-taskmgr'] += '\nopen-gate/action/raw-evidence/flag sync plus doc-pointer final-chain validation in the 43-case contract-sync proof\n'
        docs['task-prd'] += '\nselfTest.caseCount=64\nselfTest.caseCount=68\n'
        docs['master-prd'] += '\naction dossier 28-case coverage and completion audit 38-case coverage\n'
        docs['master-prd'] += '\nowner evidence 81-case\n'
        docs['master-prd'] += '\nowner evidence 106-case\n'
        docs['master-prd'] += '\nowner evidence self-test now has 110 cases\n'
        docs['master-prd'] += '\nowner evidence self-test now has 115 cases\n'
        docs['master-prd'] += '\nowner evidence self-test now has 81 cases\n'
        docs['master-prd'] += '\nowner evidence self-test now has 106 cases\n'
        docs.overview += '\naction dossier 当前为 28-case self-test and completion audit 当前为 38-case self-test\n'
        docs['task-prd'] += '\nwith a 30-case self-test; its completion audit child proof\n'
        docs['ai-detection-r9'] += '\nits embedded self-test is now 30 cases\n'
        docs.overview += '\nowner-evidence 81-case coverage\n'
        docs.overview += '\nowner-evidence 106-case coverage\n'
        docs.overview += '\n最新 owner evidence artifact 自测为 81 cases\n'
        docs.overview += '\n最新 owner evidence artifact 自测为 106 cases\n'
        docs.overview += '\n最新 owner evidence artifact 自测为 110 cases\n'
        docs.overview += '\n最新 owner evidence artifact 自测为 115 cases\n'
        docs.overview += '\n最新 owner evidence artifact 自测为 116 cases\n'
        docs['task-implement'] += '\nCurrent owner-evidence self-test count is 81.\n'
        docs['task-implement'] += '\nCurrent owner-evidence self-test count is 106.\n'
        docs['task-implement'] += '\nCurrent owner-evidence self-test count is 110.\n'
        docs['task-implement'] += '\nCurrent owner-evidence self-test count is 115.\n'
        docs['task-implement'] += '\nCurrent owner-evidence self-test count is 116.\n'
        docs['task-implement'] += '\nCurrent operator-readiness self-test count is 28.\n'
        docs['task-implement'] += '\nCurrent action-dossier self-test count is 30.\n'
        docs['ai-detection-r9'] += '\nOwner evidence is now 110-case\n'
        docs['ai-detection-r9'] += '\nOwner evidence is now 115-case\n'
        docs['ai-detection-r9'] += '\nOwner evidence is now 116-case\n'
        docs['ai-detection-r9'] += '\nits embedded self-test is now 28 cases\n'
        docs['ai-detection-r9'] += '\noperator-readiness child proof uses a 26-case self-test\n'
        docs['ai-detection-r9'] += '\nThe audit now runs an embedded 39-case self-test\nits embedded self-test is now 29 cases\n'
        docs['system-monitor-taskmgr'] += '\naction dossier 28-case coverage, completion audit 38-case coverage, and final readiness is 70-case\n'
        docs['task-prd'] += '\nEmbedded self-test is now `caseCount=81`, `failedCaseCount=0`\n81-case owner-evidence\nowner-evidence self-test has 81 cases\nselfTest.caseCount=81\n'
        docs['task-prd'] += '\nEmbedded self-test is now `caseCount=110`, `failedCaseCount=0`\n110-case owner-evidence\nowner-evidence self-test has 110 cases\nselfTest.caseCount=110\n'
        docs['task-prd'] += '\nEmbedded self-test is now `caseCount=115`, `failedCaseCount=0`\n115-case owner-evidence\nowner-evidence self-test has 115 cases\nselfTest.caseCount=115\n'
        docs['task-prd'] += '\nEmbedded self-test is now `caseCount=116`, `failedCaseCount=0`\n116-case owner-evidence\nowner-evidence self-test has 116 cases\nselfTest.caseCount=116\n'
        docs['task-prd'] += '\nand a 42-case self-test\n'
        docs['task-prd'] += '\nfinal-readiness checked row omits the 7-row / 16-unique-filename / 35-semantic-rule / 10-review-checklist summary\n'
        docs['ai-detection-r9'] += '\nfinal readiness ledger no longer carries the 7-row / 16-unique-filename / 35-rule / 10-review-checklist summary\n'
        docs.overview += '\nThe downstream chain now requires the 35 semantic-rule count.\n'
        docs['task-prd'] += '\noperator readiness has `selfTest.caseCount=23`\n'
        docs['task-prd'] += '\noperator readiness has `selfTest.caseCount=26`\n'
        docs['system-monitor-taskmgr'] += '\noperator-readiness child proof uses a 23-case self-test\n'
        docs['system-monitor-taskmgr'] += '\ncurrent open-gate contract-sync count is 44-case\n'
        docs['system-monitor-taskmgr'] += '\n26-case operator readiness\n'
        docs['system-monitor-taskmgr'] += '\ncurrent readiness self-test 84-case evidence\n'
        docs['system-monitor-taskmgr'] += '\ncurrent readiness self-test 86-case evidence\n'
        docs.overview += '\nowner evidence 82-case coverage\n'
        docs.overview += '\nfinal readiness is 71-case\n'
        docs['ai-detection-r9'] += `\nLatest final readiness ${CURRENT.finalReadiness} still reports openGateCount=6, acceptedSubmissionCount=2, and schemaAcceptedSubmissionCount=2.\n`
        docs['system-monitor-taskmgr'] += '\nThe current product state remains openGateCount=6, missingOwnerActionCount=6, and closureReadyGateCount=1.\n'
        docs['master-prd'] += `\nCurrent owner evidence ${CURRENT.currentIncomingOwnerEvidence} reports acceptedSubmissionCount=2 and schemaAcceptedSubmissionCount=2.\n`
        docs.overview += `\n当前 ${CURRENT_DOC_POINTER_SYNC_FINAL_PATH} mirror carries allRequiredKindsSubmittedOwnerActionCount=1, missingOwnerActionCount=6, and closureReadyOwnerActionCount=1.\n`
        docs['task-prd'] += `\nLatest contract ${CURRENT.openGateContractSync} still reports openGateCount=6 and closureReadyGateCount=1.\n`
        docs['ai-detection-r9'] += `\nLatest final readiness ${CURRENT.finalReadiness} reports openGateCount=5, acceptedSubmissionCount=3, and schemaAcceptedSubmissionCount=3.\n`
        docs['system-monitor-taskmgr'] += '\nThe current product state remains openGateCount=5, missingOwnerActionCount=5, and closureReadyGateCount=2.\n'
        docs['completion-report'] = docs['completion-report'].replace(
          CURRENT_COMPLETION_REPORT_VALIDATION_HEADER,
          `${CURRENT_COMPLETION_REPORT_VALIDATION_HEADER}\nThe current final artifact chain in §146 uses 23-case operator readiness, 53-case doc-pointer, 43-case contract-sync.\nUpdated current-chain wording to the 90-case owner-evidence / 36-rule operator-readiness contract.\nThe owner-evidence submission proof now reports \`selfTest.caseCount=95\`.\nDoc-pointer is now 55 cases and final readiness is now 74 cases.\nFinal doc-pointer reports \`checkedDocuments=14\`, \`checkedArtifacts=11\`, and \`selfTest.caseCount=55\`.\nFinal readiness reports \`self-test count is 74\`.`
        )
        docs['completion-report'] = docs['completion-report'].replace(
          CURRENT_COMPLETION_REPORT_WHAT_CHANGED_HEADER,
          `${CURRENT_COMPLETION_REPORT_WHAT_CHANGED_HEADER}\nThe row raises the owner-evidence self-test contract to 95 cases.\nThe row synchronized the operator semantic review contract to 36 rules.\nThe row is increasing the current doc-pointer self-test contract to 54 cases.\nThe row exposes docPointerSelfTestCaseCount=55 and the doc-pointer self-test contract at 55 cases.\nThe row keeps readiness self-test coverage at 71 cases.`
        )
        docs['completion-report'] += '\n## 145. Historical stale pointer fixture\nThis is the current completion-report §145 pointer and the `completion report §145 指针`.\nThe current final artifact chain in §145 uses readiness count 71, 52-case doc-pointer, and 39-case contract-sync.\nthe current final artifact chain in §135 still claims to be active.\nThe current doc-pointer self-test contract is 48 cases.\n`currentContract.docPointerSelfTestCaseCount=48` is the active contract-sync mirror.\ncurrent no-window evidence chain\ncurrent final readiness self-test count 87\n'
        const report = runValidationWithFixtures({ docs })
        const serializedFailures = JSON.stringify(report.failures)
        assert.equal(report.allPassed, false)
        assert.equal(report.assertions.promptCurrentStatusPointersCurrent, false)
        assert.equal(report.promptCurrentStatusPointers.current, false)
        assert.deepEqual(report.promptCurrentStatusPointers.checkedDocumentIds, CURRENT_PROMPT_STATUS_POINTER_DOCUMENT_IDS)
        assert.equal(
          report.promptCurrentStatusPointers.rows.every(row => row.missingTokenCount > 0),
          true
        )
        assert.match(serializedFailures, /missing current required pointer text/u)
        assert.match(serializedFailures, /superseded evidence-chain current markers/u)
        assert.match(serializedFailures, /"kind":"stale-current-product-state"/u)
        assert.match(serializedFailures, /"staleTokens":\["openGateCount=6","acceptedSubmissionCount=2","schemaAcceptedSubmissionCount=2"\]/u)
        assert.match(serializedFailures, /"staleTokens":\["allRequiredKindsSubmittedOwnerActionCount=1","missingOwnerActionCount=6","closureReadyOwnerActionCount=1"\]/u)
        assert.match(
          serializedFailures,
          new RegExp(
            `"staleProductStates":\\[\\{"field":"openGateCount","actual":5,"expected":${CURRENT_DOC_OPEN_GATE_COUNT}`,
            'u'
          )
        )
        assert.match(
          serializedFailures,
          new RegExp(
            `\\{"field":"acceptedSubmissionCount","actual":3,"expected":${CURRENT_DOC_ACCEPTED_SUBMISSION_COUNT}`,
            'u'
          )
        )
        assert.match(serializedFailures, /completion report historical sections must not claim/u)
        assert.match(serializedFailures, /"token":"caseCount=81"/u)
        assert.match(serializedFailures, /"token":"35-semantic-rule"/u)
        assert.equal(serializedFailures.includes('"token":"35-rule / 10-review-checklist"'), true)
        assert.match(serializedFailures, /"token":"readiness ledger 当前为 66-case self-test"/u)
        assert.match(serializedFailures, /"token":"open-gate contract sync is 39-case"/u)
        assert.match(serializedFailures, /"token":"open-gate contract sync 40-case"/u)
        assert.match(serializedFailures, /"token":"open-gate contract sync 41-case"/u)
        assert.match(serializedFailures, /"token":"38-case contract-sync proof"/u)
        assert.match(serializedFailures, /"token":"selfTest\.caseCount=68"/u)
        assert.match(serializedFailures, /"token":"39-case contract-sync proof"/u)
        assert.match(serializedFailures, /"token":"open-gate\/action\/raw-evidence\/flag sync plus doc-pointer final-chain validation in the 43-case contract-sync proof"/u)
        assert.match(serializedFailures, /"token":"53-case doc-pointer, 43-case contract-sync"/u)
        assert.match(serializedFailures, /"token":"operator readiness has `selfTest\.caseCount=23`"/u)
        assert.match(serializedFailures, /"token":"operator readiness has `selfTest\.caseCount=26`"/u)
        assert.match(serializedFailures, /"token":"operator-readiness child proof uses a 23-case self-test"/u)
        assert.match(serializedFailures, /"token":"operator-readiness child proof uses a 26-case self-test"/u)
        assert.match(serializedFailures, /"token":"23-case operator readiness"/u)
        assert.match(serializedFailures, /"token":"26-case operator readiness"/u)
        assert.match(serializedFailures, /"token":"owner evidence 82-case coverage"/u)
        assert.match(serializedFailures, /"token":"owner evidence 106-case"/u)
        assert.match(serializedFailures, /"token":"owner-evidence 106-case coverage"/u)
        assert.match(serializedFailures, /"token":"Current owner-evidence self-test count is 106"/u)
        assert.match(serializedFailures, /"token":"最新 owner evidence artifact 自测为 106 cases"/u)
        assert.match(serializedFailures, /"token":"Owner evidence is now 110-case"/u)
        assert.match(serializedFailures, /"token":"Owner evidence is now 115-case"/u)
        assert.match(serializedFailures, /"token":"Owner evidence is now 116-case"/u)
        assert.match(serializedFailures, /"token":"owner evidence self-test now has 110 cases"/u)
        assert.match(serializedFailures, /"token":"owner evidence self-test now has 115 cases"/u)
        assert.match(serializedFailures, /"token":"Current owner-evidence self-test count is 110"/u)
        assert.match(serializedFailures, /"token":"Current owner-evidence self-test count is 115"/u)
        assert.match(serializedFailures, /"token":"Current owner-evidence self-test count is 116"/u)
        assert.match(serializedFailures, /"token":"Current operator-readiness self-test count is 28\."/u)
        assert.match(serializedFailures, /"token":"Current action-dossier self-test count is 30\."/u)
        assert.match(serializedFailures, /"token":"with a 30-case self-test; its completion audit child proof"/u)
        assert.match(serializedFailures, /"token":"embedded self-test is now 30 cases"/u)
        assert.match(serializedFailures, /"token":"最新 owner evidence artifact 自测为 110 cases"/u)
        assert.match(serializedFailures, /"token":"最新 owner evidence artifact 自测为 115 cases"/u)
        assert.match(serializedFailures, /"token":"最新 owner evidence artifact 自测为 116 cases"/u)
        assert.match(serializedFailures, /"token":"caseCount=110"/u)
        assert.match(serializedFailures, /"token":"caseCount=115"/u)
        assert.match(serializedFailures, /"token":"caseCount=116"/u)
        assert.match(serializedFailures, /"token":"110-case owner-evidence"/u)
        assert.match(serializedFailures, /"token":"115-case owner-evidence"/u)
        assert.match(serializedFailures, /"token":"116-case owner-evidence"/u)
        assert.match(serializedFailures, /"token":"owner-evidence self-test has 110 cases"/u)
        assert.match(serializedFailures, /"token":"owner-evidence self-test has 115 cases"/u)
        assert.match(serializedFailures, /"token":"owner-evidence self-test has 116 cases"/u)
        assert.match(serializedFailures, /"token":"current readiness self-test 84-case evidence"/u)
        assert.match(serializedFailures, /"token":"current readiness self-test 86-case evidence"/u)
        assert.match(serializedFailures, /"token":"This is the current completion-report §145 pointer"/u)
        assert.match(serializedFailures, /"kind":"current-final-chain-claim"/u)
        assert.match(serializedFailures, /"token":"the current final artifact chain in §135 still claims to be active"/u)
        assert.match(serializedFailures, /"token":"The current doc-pointer self-test contract is 48 cases"/u)
        assert.match(serializedFailures, /"token":"`currentContract.docPointerSelfTestCaseCount=48` is the active contract-sync mirror"/u)
        assert.match(serializedFailures, /"token":"current no-window evidence chain"/u)
        assert.match(serializedFailures, /"token":"current final readiness self-test count 87"/u)
        assert.match(serializedFailures, /"kind":"current-final-readiness-self-test-count-claim"/u)
        assert.match(serializedFailures, /"token":"current open-gate contract-sync count is 44-case"/u)
        assert.match(serializedFailures, /"token":"final readiness is 71-case"/u)
        assert.match(serializedFailures, /"token":"The audit now runs an embedded 39-case self-test"/u)
        assert.match(serializedFailures, /"token":"its embedded self-test is now 29 cases"/u)
        assert.match(serializedFailures, /"token":"and a 42-case self-test"/u)
        assert.match(serializedFailures, /"token":"90-case owner-evidence \/ 36-rule operator-readiness contract"/u)
        assert.match(serializedFailures, /"token":"selfTest\.caseCount=95"/u)
        assert.match(serializedFailures, /"token":"Doc-pointer is now 55 cases"/u)
        assert.match(serializedFailures, /"token":"final readiness is now 74 cases"/u)
        assert.match(serializedFailures, /"token":"selfTest\.caseCount=55"/u)
        assert.match(serializedFailures, /"token":"self-test count is 74"/u)
        assert.match(serializedFailures, /"token":"raises the owner-evidence self-test contract to 95 cases"/u)
        assert.match(serializedFailures, /"token":"semantic review contract to 36 rules"/u)
        assert.match(serializedFailures, /"token":"increasing the current doc-pointer self-test contract to 54 cases"/u)
        assert.match(serializedFailures, /"token":"docPointerSelfTestCaseCount=55"/u)
        assert.match(serializedFailures, /"token":"doc-pointer self-test contract at 55 cases"/u)
        assert.match(serializedFailures, /"token":"readiness self-test coverage at 71 cases"/u)

        const pointerDocs = fakeDocs()
        pointerDocs['master-prd'] += '\ncompletion report §128 指针\n'
        pointerDocs.overview += '\ncompletion report §999 指针\n'
        pointerDocs['ai-detection-r9'] += '\ncurrent completion-report §128 pointer\n'
        const pointerReport = runValidationWithFixtures({ docs: pointerDocs })
        assert.equal(pointerReport.allPassed, false)
        assert.match(JSON.stringify(pointerReport.failures), /superseded evidence-chain current markers/u)

        const historicalDocs = fakeDocs()
        historicalDocs['ai-detection-r9'] += `\nHistorical superseded snapshot for ${CURRENT.finalReadiness}: openGateCount=7, acceptedSubmissionCount=0, and schemaAcceptedSubmissionCount=0.\n`
        historicalDocs['system-monitor-taskmgr'] += '\nTemplate-pack scaffolding keeps acceptedSubmissionCount=0, schemaAcceptedSubmissionCount=0, and closureReadyGateCount=0.\n'
        historicalDocs.overview += `\nCurrent product state ${CURRENT.finalReadiness}: openGateCount=${CURRENT_DOC_OPEN_GATE_COUNT}, acceptedSubmissionCount=${CURRENT_DOC_ACCEPTED_SUBMISSION_COUNT}, schemaAcceptedSubmissionCount=${CURRENT_DOC_SCHEMA_ACCEPTED_SUBMISSION_COUNT}, allRequiredKindsSubmittedOwnerActionCount=${CURRENT_DOC_ALL_REQUIRED_KINDS_SUBMITTED_OWNER_ACTION_COUNT}, missingOwnerActionCount=${CURRENT_DOC_MISSING_OWNER_ACTION_COUNT}, closureReadyOwnerActionCount=${CURRENT_DOC_CLOSURE_READY_OWNER_ACTION_COUNT}, and closureReadyGateCount=${CURRENT_DOC_CLOSURE_READY_GATE_COUNT}.\n`
        const historicalReport = runValidationWithFixtures({ docs: historicalDocs })
        assert.equal(historicalReport.allPassed, true)
      }
    },
    {
      name: 'completion report may retain old template pack only in historical appendix',
      run: () => {
        const docs = fakeDocs()
        docs['completion-report'] = `${STALE_TEMPLATE_PACK_TOKENS[0]}\n${docs['completion-report']}`
        const report = runValidationWithFixtures({ docs })
        assert.equal(report.allPassed, false)
        assert.match(JSON.stringify(report.failures), /historical appendix/u)
      }
    }
  ]

  const failed = []
  for (const testCase of cases) {
    try {
      testCase.run()
    } catch (error) {
      failed.push({
        name: testCase.name,
        error: error instanceof Error ? error.message : String(error)
      })
    }
  }

  const summary = {
    caseCount: cases.length,
    failedCaseCount: failed.length,
    cases: cases.map(testCase => ({ name: testCase.name })),
    failed
  }

  if (failed.length > 0) {
    throw new Error(`R9 doc pointer sync self-test failed: ${JSON.stringify(summary, null, 2)}`)
  }

  if (!quiet) console.log('R9 doc pointer sync self-test passed.')
  return summary
}

function main() {
  const args = parseArguments(process.argv.slice(2))
  try {
    if (args.selfTest) {
      runSelfTest()
      return
    }

    const reportDir = join(artifactsDir, 'r9-doc-pointer-sync')
    const reportPath = args.reportPath ?? join(reportDir, `${timestampForFile()}-r9-doc-pointer-sync.json`)
    const report = buildReport({
      artifactOptions: {
        allowInProgressNoWindowSuite: shouldAllowInProgressNoWindowSuite(),
        allowFinalReadinessRefreshBootstrap: shouldAllowFinalReadinessRefreshBootstrap(reportPath),
        allowDocPointerRefreshBootstrap: shouldAllowDocPointerSyncRefreshBootstrap(reportPath)
      },
      selfTest: runSelfTest({ quiet: true })
    })
    const writeResult = writeDocPointerSyncReport(reportPath, report)

    if (!report.allPassed) {
      const preservationNote = writeResult.preservedCanonical
        ? `; preserved canonical final report at ${writeResult.canonicalPath}`
        : ''
      console.error(`[DevHub][R9DocPointerSync] Proof failed: ${writeResult.reportPath}${preservationNote}`)
      console.error(JSON.stringify({ failures: report.failures }, null, 2))
      process.exit(1)
    }

    console.log(`[DevHub][R9DocPointerSync] Proof complete: ${writeResult.reportPath}`)
    console.log(JSON.stringify({
      allPassed: report.allPassed,
      checkedDocuments: report.checkedDocuments,
      checkedArtifacts: report.checkedArtifacts,
      selfTest: {
        caseCount: report.selfTest.caseCount,
        failedCaseCount: report.selfTest.failedCaseCount
      }
    }, null, 2))
  } catch (error) {
    console.error(`[DevHub][R9DocPointerSync] ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  }
}

main()
