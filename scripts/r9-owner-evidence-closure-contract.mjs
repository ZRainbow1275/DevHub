const CONTRACT_SCHEMA_VERSION = 'devhub-r9-owner-evidence-closure-review-contract-v1'
const APPROVED_DECISION = 'approved-for-product-gate-closure'

function sameStrings(actual, expected) {
  if (!Array.isArray(actual) || !Array.isArray(expected) || actual.length !== expected.length) return false
  const left = [...actual].sort()
  const right = [...expected].sort()
  return left.every((value, index) => value === right[index])
}

function normalizedIdentity(value) {
  return typeof value === 'string' ? value.trim().toLocaleLowerCase('en-US') : ''
}

function validTimestamp(value) {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value))
}

function acceptedEvidenceTimestamps(submissions) {
  return submissions.flatMap(submission => [
    submission?.submittedAt,
    submission?.rawEvidenceMtime,
    submission?.rawEvidenceFile?.mtime,
    submission?.rawEvidenceStructured?.capturedAt
  ]).filter(validTimestamp)
}

export function buildOwnerEvidenceClosureHashBindingContract(decisionSummaries, auditManifest) {
  const decisions = Array.isArray(decisionSummaries) ? decisionSummaries : []
  const acceptedEntries = Array.isArray(auditManifest?.entries)
    ? auditManifest.entries.filter(entry => entry?.classification === 'submission-accepted')
    : []
  const rows = decisions.map(decision => {
    const acceptedForAction = acceptedEntries.filter(entry => entry?.ownerActionId === decision?.ownerActionId)
    const expectedSubmissionFileSha256s = acceptedForAction.map(entry => entry?.sha256).filter(Boolean)
    const expectedRawEvidenceFileSha256s = acceptedForAction.map(entry => entry?.rawEvidenceFileSha256).filter(Boolean)
    const acceptedSubmissionFileSha256sMatch = sameStrings(
      decision?.acceptedSubmissionFileSha256s,
      expectedSubmissionFileSha256s
    )
    const acceptedRawEvidenceFileSha256sMatch = sameStrings(
      decision?.acceptedRawEvidenceFileSha256s,
      expectedRawEvidenceFileSha256s
    )
    return {
      file: decision?.file ?? null,
      ownerActionId: decision?.ownerActionId ?? null,
      plannedDecisionFileName: decision?.plannedDecisionFileName ?? null,
      declaredAcceptedSubmissionFileSha256s: Array.isArray(decision?.acceptedSubmissionFileSha256s)
        ? [...decision.acceptedSubmissionFileSha256s]
        : [],
      declaredAcceptedRawEvidenceFileSha256s: Array.isArray(decision?.acceptedRawEvidenceFileSha256s)
        ? [...decision.acceptedRawEvidenceFileSha256s]
        : [],
      expectedSubmissionFileSha256s,
      expectedRawEvidenceFileSha256s,
      acceptedSubmissionFileSha256sMatch,
      acceptedRawEvidenceFileSha256sMatch,
      passed: acceptedSubmissionFileSha256sMatch && acceptedRawEvidenceFileSha256sMatch
    }
  })
  return {
    checkedDecisionFileCount: rows.length,
    mismatchCount: rows.filter(row => !row.passed).length,
    rows,
    passed: rows.every(row => row.passed)
  }
}

export function buildOwnerEvidenceClosureReviewContract({
  requiredActions,
  acceptedSubmissions,
  coverageMatrix,
  decisionSummaries,
  hashBindingContract
}) {
  const actionEntries = Object.entries(requiredActions ?? {})
  const accepted = Array.isArray(acceptedSubmissions) ? acceptedSubmissions : []
  const coverageRows = Array.isArray(coverageMatrix) ? coverageMatrix : []
  const decisions = Array.isArray(decisionSummaries) ? decisionSummaries : []
  const hashRows = Array.isArray(hashBindingContract?.rows) ? hashBindingContract.rows : []

  const rows = actionEntries.map(([ownerActionId, action]) => {
    const submissions = accepted.filter(submission => submission?.ownerActionId === ownerActionId)
    const coverage = coverageRows.find(row => row?.ownerActionId === ownerActionId)
    const actionDecisions = decisions.filter(decision => decision?.ownerActionId === ownerActionId)
    const decision = actionDecisions.length === 1 ? actionDecisions[0] : null
    const matchingHashRows = decision
      ? hashRows.filter(row => row?.ownerActionId === ownerActionId && row?.file === decision.file)
      : []
    const hashBindingsMatch = decision === null || (matchingHashRows.length === 1 && matchingHashRows[0]?.passed === true)
    const acceptedRawEvidenceKinds = Array.from(new Set(
      submissions.map(submission => submission?.rawEvidenceKind).filter(Boolean)
    ))
    const allRequiredKindsSubmitted = coverage?.status === 'all-required-kinds-submitted' &&
      sameStrings(acceptedRawEvidenceKinds, action.requiredRawEvidenceKinds)
    const submitters = Array.from(new Set(
      submissions.map(submission => normalizedIdentity(submission?.submittedBy)).filter(Boolean)
    ))
    const reviewer = normalizedIdentity(decision?.reviewer)
    const reviewerIndependent = decision === null || (reviewer.length > 0 && !submitters.includes(reviewer))
    const evidenceTimestamps = acceptedEvidenceTimestamps(submissions)
    const expectedEvidenceTimestampCount = submissions.length * 4
    const latestAcceptedEvidenceAt = evidenceTimestamps.length > 0
      ? new Date(Math.max(...evidenceTimestamps.map(value => Date.parse(value)))).toISOString()
      : null
    const reviewedAtValid = decision === null || validTimestamp(decision?.reviewedAt)
    const reviewedAfterAcceptedEvidence = decision === null || (
      reviewedAtValid &&
      evidenceTimestamps.length === expectedEvidenceTimestampCount &&
      (latestAcceptedEvidenceAt === null || Date.parse(decision.reviewedAt) >= Date.parse(latestAcceptedEvidenceAt))
    )
    const decisionIntegrityPassed = actionDecisions.length <= 1 &&
      hashBindingsMatch &&
      reviewerIndependent &&
      reviewedAtValid &&
      reviewedAfterAcceptedEvidence
    const closureReady = decisionIntegrityPassed &&
      allRequiredKindsSubmitted &&
      decision?.decision === APPROVED_DECISION

    return {
      ownerActionId,
      gateId: action.gateId,
      requiredRawEvidenceKinds: [...action.requiredRawEvidenceKinds],
      acceptedRawEvidenceKinds,
      acceptedSubmissionCount: submissions.length,
      decisionFileCount: actionDecisions.length,
      decisionFile: decision?.file ?? null,
      decision: decision?.decision ?? null,
      reviewer: decision?.reviewer ?? null,
      reviewedAt: decision?.reviewedAt ?? null,
      acceptedSubmitters: submitters,
      latestAcceptedEvidenceAt,
      allRequiredKindsSubmitted,
      hashBindingsMatch,
      reviewerIndependent,
      reviewedAtValid,
      reviewedAfterAcceptedEvidence,
      decisionIntegrityPassed,
      closureReady
    }
  })

  const closureReadyRows = rows.filter(row => row.closureReady)
  const decisionRows = rows.filter(row => row.decisionFileCount > 0)
  return {
    schemaVersion: CONTRACT_SCHEMA_VERSION,
    requiredOwnerActionCount: rows.length,
    decisionFileCount: decisions.length,
    approvedDecisionCount: decisionRows.filter(row => row.decision === APPROVED_DECISION).length,
    integrityFailedDecisionCount: decisionRows.filter(row => !row.decisionIntegrityPassed).length,
    closureReadyOwnerActionCount: closureReadyRows.length,
    closureReadyOwnerActionIds: closureReadyRows.map(row => row.ownerActionId),
    closureReadyGateIds: closureReadyRows.map(row => row.gateId),
    rows,
    passed: rows.length === actionEntries.length &&
      rows.every(row => row.decisionIntegrityPassed) &&
      decisions.length === decisionRows.length
  }
}

export function ownerEvidenceClosureReviewContractIsCurrent(report, requiredActions) {
  const acceptedSubmissions = Array.isArray(report?.submissions)
    ? report.submissions.filter(submission => submission?.accepted === true && submission?.claim?.status === 'submitted')
    : []
  const expectedHashBindingContract = buildOwnerEvidenceClosureHashBindingContract(
    report?.closureReviewDecisionSummaries,
    report?.auditManifest
  )
  const expected = buildOwnerEvidenceClosureReviewContract({
    requiredActions,
    acceptedSubmissions,
    coverageMatrix: report?.coverageMatrix,
    decisionSummaries: report?.closureReviewDecisionSummaries,
    hashBindingContract: expectedHashBindingContract
  })
  return JSON.stringify(report?.closureReviewDecisionHashBindingContract) === JSON.stringify(expectedHashBindingContract) &&
    JSON.stringify(report?.closureReviewDecisionContract) === JSON.stringify(expected) &&
    expected.passed === true
}

export function ownerEvidenceClosureState(report, requiredActions) {
  if (!ownerEvidenceClosureReviewContractIsCurrent(report, requiredActions)) return null

  const actionEntries = Object.entries(requiredActions ?? {})
  const gateIds = actionEntries.map(([, action]) => action?.gateId).filter(Boolean)
  const closure = report.closureReviewDecisionContract
  const summary = report?.submissionSummary ?? {}
  const closureReadyOwnerActionIds = [...closure.closureReadyOwnerActionIds]
  const closureReadyGateIds = [...closure.closureReadyGateIds]
  const openGateIds = gateIds.filter(gateId => !closureReadyGateIds.includes(gateId))
  const allRequiredKindsSubmittedOwnerActionIds = Array.isArray(summary.allRequiredKindsSubmittedOwnerActionIds)
    ? [...summary.allRequiredKindsSubmittedOwnerActionIds]
    : []
  const missingOwnerActionIds = Array.isArray(summary.missingRequiredEvidenceOwnerActionIds)
    ? [...summary.missingRequiredEvidenceOwnerActionIds]
    : []

  return {
    openGateCount: openGateIds.length,
    openGateIds,
    readyToClaimR9Complete: openGateIds.length === 0,
    acceptedSubmissionCount: summary.acceptedSubmissionCount ?? null,
    schemaAcceptedSubmissionCount: summary.schemaAcceptedSubmissionCount ?? null,
    blockedSubmissionCount: summary.blockedSubmissionCount ?? null,
    reviewRejectedSubmissionCount: summary.reviewRejectedSubmissionCount ?? null,
    rejectedSubmissionCount: summary.rejectedSubmissionCount ?? null,
    allRequiredKindsSubmittedOwnerActionCount: allRequiredKindsSubmittedOwnerActionIds.length,
    allRequiredKindsSubmittedOwnerActionIds,
    missingOwnerActionCount: missingOwnerActionIds.length,
    missingOwnerActionIds,
    closureReadyOwnerActionCount: closureReadyOwnerActionIds.length,
    closureReadyOwnerActionIds,
    closureReadyGateCount: closureReadyGateIds.length,
    closureReadyGateIds
  }
}
