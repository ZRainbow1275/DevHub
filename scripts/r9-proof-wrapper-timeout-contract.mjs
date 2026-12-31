import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

export const PROOF_WRAPPER_TIMEOUT_CHECKED_CALL_NAMES = Object.freeze([
  'execFileSync',
  'execSync',
  'spawnSync'
])
export const PROOF_WRAPPER_TIMEOUT_EXPECTED_CALL_COUNT = 16

export function currentProofWrapperTimeoutFiles(rootDir) {
  const scriptsDir = join(rootDir, 'scripts')
  if (!existsSync(scriptsDir)) return []
  return readdirSync(scriptsDir, { withFileTypes: true })
    .filter(entry => entry.isFile() && /^verify-.*\.mjs$/u.test(entry.name))
    .map(entry => `scripts/${entry.name}`)
    .sort((left, right) => left.localeCompare(right))
}

function sameStringMembers(actual, expected) {
  return Array.isArray(actual) &&
    actual.length === expected.length &&
    [...actual].sort().every((value, index) => value === [...expected].sort()[index])
}

export function proofWrapperTimeoutReportIsCurrent(report, rootDir) {
  const expectedFiles = currentProofWrapperTimeoutFiles(rootDir)
  const calls = Array.isArray(report?.calls) ? report.calls : []
  const callIdentities = calls.map(call => `${call?.file}:${call?.line}:${call?.name}`)
  return report?.schemaVersion === 'devhub-proof-wrapper-timeouts-v1' &&
    report?.proofKind === 'proof-wrapper-timeout-guard' &&
    report?.allPassed === true &&
    sameStringMembers(report?.checkedCallNames, PROOF_WRAPPER_TIMEOUT_CHECKED_CALL_NAMES) &&
    report?.checkedFileCount === expectedFiles.length &&
    sameStringMembers(report?.checkedFiles, expectedFiles) &&
    report?.checkedCallCount === PROOF_WRAPPER_TIMEOUT_EXPECTED_CALL_COUNT &&
    calls.length === PROOF_WRAPPER_TIMEOUT_EXPECTED_CALL_COUNT &&
    new Set(callIdentities).size === PROOF_WRAPPER_TIMEOUT_EXPECTED_CALL_COUNT &&
    calls.every(call =>
      expectedFiles.includes(call?.file) &&
      PROOF_WRAPPER_TIMEOUT_CHECKED_CALL_NAMES.includes(call?.name) &&
      Number.isInteger(call?.line) &&
      call.line > 0 &&
      call?.hasTimeout === true &&
      typeof call?.excerpt === 'string' &&
      call.excerpt.trim().length > 0
    ) &&
    report?.violationCount === 0 &&
    Array.isArray(report?.violations) &&
    report.violations.length === 0 &&
    report?.assertions?.verifyScriptsFound === true &&
    report?.assertions?.subprocessCallsFound === true &&
    report?.assertions?.allCheckedCallsHaveTimeout === true
}
