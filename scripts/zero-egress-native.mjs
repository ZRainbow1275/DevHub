// Explicit QA source only. Import/default performs no native, socket, App or resource work.
import { boundedReaderDiagnosticsValid } from './bounded-reader-contract.mjs'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { readFileSync, writeFileSync, statSync, lstatSync, existsSync, mkdirSync } from 'node:fs'
import { dirname, join, resolve, basename } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'

export const NATIVE_G5_SCHEMA = 'devhub-zero-egress-native-g5-v2'
export const NATIVE_G5_DEFERRED_SCHEMA = 'devhub-zero-egress-native-g5-v3'
export const NATIVE_G5_SOURCE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../../.trellis/tasks/08-30-devhub-handtest-visual-capability-rework/research/phase36-g5-managed-stream-20261017')
export const NATIVE_G5_CAPABILITIES_SOURCE_DIR = resolve(dirname(NATIVE_G5_SOURCE_DIR), 'phase36-g5-finite-capabilities-20261020-r1')
export const NATIVE_G5_LIFECYCLE_SOURCE_DIR = resolve(dirname(NATIVE_G5_SOURCE_DIR), 'phase36-g5-control-profile-lifecycle-20261020-r1')
export const NATIVE_G5_BOUNDED_SOURCE_DIR = resolve(dirname(NATIVE_G5_SOURCE_DIR), 'phase36-g5-bounded-integration-20261020-r1')
export const NATIVE_G5_COMPACT_SOURCE_DIR = resolve(dirname(NATIVE_G5_SOURCE_DIR), 'phase36-g5-real-retention-repair-20261021-r1/successor-120-r1')
export const NATIVE_G5_DEFERRED_SOURCE_DIR = resolve(dirname(NATIVE_G5_SOURCE_DIR), 'phase36-g5-app60-deferred-resource-20261022-r2/native-r1')
export const NATIVE_G5_BIRTH_PINNED_SOURCE_DIR = resolve(dirname(NATIVE_G5_SOURCE_DIR), 'phase36-g5-app60-birth-pinned-20261022-r1/native-r1')
export const NATIVE_G5_SELECTION_REPAIR_SOURCE_DIR = resolve(dirname(NATIVE_G5_SOURCE_DIR), 'phase36-g5-r27-selection-repair-20261023-r1/native-r1')
const deferredSourceDirectories = Object.freeze([NATIVE_G5_DEFERRED_SOURCE_DIR, NATIVE_G5_BIRTH_PINNED_SOURCE_DIR, NATIVE_G5_SELECTION_REPAIR_SOURCE_DIR])
export const NATIVE_G5_AFD_IDS = Object.freeze([1000, 1001, 1002, 1017, 1018, 1020, 1021, 1003, 1005, 1007, 1011, 1013, 1033])
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
function exactKeys(value, keys) { return record(value) && Object.keys(value).length === keys.length && Object.keys(value).every(key => keys.includes(key)) }
const uint = value => Number.isSafeInteger(value) && value >= 0
const pid = value => uint(value) && value > 0 && value <= 0xffffffff
const shaText = value => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value)
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const fail = code => { throw new Error(code) }
function nativeG5SourceDirectory(runFile, code = 'G5_FILE_BINDING') {
  if (typeof runFile !== 'string') fail(code)
  const path = resolve(runFile), run = dirname(path), source = dirname(dirname(run))
  if (!['request.json', 'observation.json', 'witness.json'].includes(basename(path)) || !/^[a-f0-9]{32}$/u.test(basename(run)) ||
    dirname(run) !== join(source, 'runs') || ![NATIVE_G5_SOURCE_DIR, NATIVE_G5_CAPABILITIES_SOURCE_DIR, NATIVE_G5_LIFECYCLE_SOURCE_DIR, NATIVE_G5_BOUNDED_SOURCE_DIR, NATIVE_G5_COMPACT_SOURCE_DIR, ...deferredSourceDirectories].includes(source)) fail(code)
  return source
}
export function nativeG5Bounded120TimeContractValid(value) {
  const expected = {"readerFormatVersion":4,"boundedDiagnosticsVersion":3,"readerDeadlineMilliseconds":120000,"readerTimingMetricCapMilliseconds":150000,"singleReadWaitMilliseconds":5000,"finalFrameWaitMilliseconds":150000,"offlineActiveBudgetMilliseconds":145000,"finiteOverallBudgetMilliseconds":210000,"appOverallBudgetMilliseconds":300000,"minimumRemainingBeforeNewReaderMilliseconds":150000}
  return exactKeys(value, Object.keys(expected)) && Object.entries(expected).every(([key, number]) => value[key] === number)
}
const timeContractSource = source => [NATIVE_G5_COMPACT_SOURCE_DIR, ...deferredSourceDirectories].includes(source)
const deferredHelper = Object.freeze({ helperSha256: '5f0172d4f3404f0a03d177d1439994d9584515cdeb22243df397b4e9bc6a5e17', helperAssemblySha256: '662d05e56a76f14c970fbb23aa266a78167afeb4818aad641749661c49684607', helperBuildReceiptSha256: 'bd03691a31d9fc4fc3a514577d302e995fd48b0b326d48f30ce6c80986c1f2be' })
export function nativeG5DeferredPlanValid(p) {
  return exactKeys(p, ['schemaVersion', 'owner', 'admissionNonce', ...Object.keys(deferredHelper), 'maximumGetterInvocations', 'outerNativeReads', 'wrapperInnerNativeReads', 'actorInnerNativeReads', 'wholeInvocationNativeReads']) &&
    p.schemaVersion === 'devhub-native-g5-deferred-resource-plan-v1' && p.owner === 'native-actor' && typeof p.admissionNonce === 'string' && /^[a-f0-9]{32}$/u.test(p.admissionNonce) &&
    Object.entries(deferredHelper).every(([k, v]) => p[k] === v) && p.maximumGetterInvocations === 1 && p.outerNativeReads === 1 && p.wrapperInnerNativeReads === 0 && p.actorInnerNativeReads === 1 && p.wholeInvocationNativeReads === 2
}
export function nativeG5DeferredRequestValid(r) {
  return exactKeys(r, ['schemaVersion','invocationId','mode','manifestSha256','sourceReviewSha256','processObjectScopeSha256','presenceSha256','resourceAdmission','buildReceiptSha256','assemblySha256','maximumRootStarts','RunAs','externalControlsAllowed','physicalInputAllowed','durationSeconds','maximumNormalQuitRequests','launchSha256','targetFiles','witnessPath','witnessSha256','createdAtUtc','expiresAtUtc','outerBudget']) &&
    r.schemaVersion === 'devhub-native-g5-one-shot-request-v4' && typeof r.invocationId === 'string' && /^[a-f0-9]{32}$/u.test(r.invocationId) && ['manifestSha256','sourceReviewSha256','processObjectScopeSha256','buildReceiptSha256','assemblySha256','launchSha256','witnessSha256'].every(k => shaText(r[k])) && (r.presenceSha256 === null || shaText(r.presenceSha256)) &&
    Array.isArray(r.targetFiles) && r.targetFiles.length === 2 && r.targetFiles.every(f => exactKeys(f,['path','sha256']) && typeof f.path === 'string' && f.path.length > 0 && shaText(f.sha256)) && typeof r.witnessPath === 'string' &&
    nativeUtcKey(r.createdAtUtc) !== null && nativeUtcKey(r.expiresAtUtc) !== null && nativeUtcKey(r.expiresAtUtc) > nativeUtcKey(r.createdAtUtc) && nativeUtcKey(r.expiresAtUtc) - nativeUtcKey(r.createdAtUtc) <= 900000000n &&
    r.mode === 'app-60s' && r.durationSeconds === 60 && r.maximumNormalQuitRequests === 1 && r.maximumRootStarts === 1 && r.RunAs === 0 && r.externalControlsAllowed === false && r.physicalInputAllowed === false && r.outerBudget === null && nativeG5DeferredPlanValid(r.resourceAdmission)
}
export function nativeG5RequestVersionValid(r, source) {
  return r?.schemaVersion === 'devhub-native-g5-one-shot-request-v4'
    ? deferredSourceDirectories.includes(source) && nativeG5DeferredRequestValid(r)
    : r?.schemaVersion === (timeContractSource(source) ? 'devhub-native-g5-one-shot-request-v3' : 'devhub-native-g5-one-shot-request-v2')
}
// Mirrors the accepted resource DTO gate, not a second sampler. BigInt UTC keys
// preserve the 5000ms + one100ns-tick boundary across PS/JSON/Node.
export function nativeG5ResourceReceiptValid(r, invocation, now) {
  if (!exactKeys(r, ['schemaVersion','invocationId','startedAtUtc','completedAtUtc','headroom','helperSha256','maximumNativeReads','G5Passed']) || r.schemaVersion !== 'phase36-loopback-v2-fresh-resource-v1' || r.invocationId !== invocation || r.helperSha256 !== deferredHelper.helperSha256 || r.maximumNativeReads !== 1 || r.G5Passed !== false) return false
  const start = nativeUtcKey(r.startedAtUtc), end = nativeUtcKey(r.completedAtUtc), sample = nativeUtcKey(r.headroom?.recordedAtUtc), at = nativeUtcKey(now)
  if ([start, end, sample, at].some(v => v === null) || start > end || end - start > 30000000n || sample < start || sample > end || at < end || at - end > 50000000n) return false
  const h = r.headroom, n = h.nativeStatus, a = h.aggregate
  return exactKeys(h, ['recordedAtUtc','provider','querySucceeded','aggregate','queryErrorType','nativeStatus']) && exactKeys(n, ['nativeReturn','lastError','pointerSize','structureSize','returnedCb','layoutValid','pageSizeBytes','invocationLimitMilliseconds','elapsedMilliseconds']) && exactKeys(a, ['AvailableBytes','CommitLimit','CommittedBytes']) &&
    h.provider === 'kernel32!K32GetPerformanceInfo' && h.querySucceeded === true && h.queryErrorType === null && n.nativeReturn === true && n.lastError === null && n.pointerSize === 8 && n.structureSize === 104 && n.returnedCb === 104 && n.layoutValid === true && n.invocationLimitMilliseconds === 3000 &&
    uint(n.pageSizeBytes) && n.pageSizeBytes > 0 && (BigInt(n.pageSizeBytes) & (BigInt(n.pageSizeBytes) - 1n)) === 0n && Number.isFinite(n.elapsedMilliseconds) && n.elapsedMilliseconds >= 0 && n.elapsedMilliseconds <= 3000 &&
    Object.values(a).every(uint) && a.AvailableBytes >= 268435456 && a.CommitLimit >= a.CommittedBytes && a.CommitLimit - a.CommittedBytes >= 536870912
}
export function nativeG5DeferredAdmissionValid(wrapped, request = null, expectedSourceDirectory = null) {
  const o = wrapped?.observation, b = wrapped?.sourceBinding, a = o?.resourceAdmission, v = a?.receipt
  if (typeof a?.path !== 'string') return false
  const sourceDirectory = expectedSourceDirectory ?? dirname(dirname(dirname(a.path)))
  if (!deferredSourceDirectories.includes(sourceDirectory)) return false
  if (!record(o) || !record(b) || typeof o.invocationId !== 'string' || !/^[a-f0-9]{32}$/u.test(o.invocationId) || !shaText(o.manifestSha256) || !shaText(b.sourceReviewSha256) || !shaText(b.requestSha256)) return false
  if (!exactKeys(a, ['schemaVersion','path','sha256','receipt','admittedAtUtc','getterInvocations']) || a.schemaVersion !== 'devhub-native-g5-deferred-resource-admission-v1' || a.getterInvocations !== 1 || !shaText(a.sha256) || o.resourceQueriesByActor !== 1 ||
    !exactKeys(v, ['schemaVersion','invocationId','manifestSha256','sourceReviewSha256','requestSha256','admissionNonce','owner',...Object.keys(deferredHelper),'getterInvocations','heavyCasCompletedAtUtc','receipt','getterErrorCode','G5Passed']) ||
    v.schemaVersion !== 'devhub-native-g5-deferred-resource-receipt-v1' || v.invocationId !== o.invocationId || v.manifestSha256 !== o.manifestSha256 || v.sourceReviewSha256 !== b?.sourceReviewSha256 || v.requestSha256 !== b?.requestSha256 || v.owner !== 'native-actor' || v.getterInvocations !== 1 || v.getterErrorCode !== null || v.G5Passed !== false ||
    !Object.entries(deferredHelper).every(([k, val]) => v[k] === val) || b?.requestSchemaVersion !== 'devhub-native-g5-one-shot-request-v4' || b.resourceAdmissionNonce !== v.admissionNonce || b.resourceReceiptSha256 !== a.sha256 || typeof v.admissionNonce !== 'string' || !/^[a-f0-9]{32}$/u.test(v.admissionNonce) ||
    a.path !== join(sourceDirectory, 'runs', o.invocationId, 'resource.json') || !nativeG5ResourceReceiptValid(v.receipt, o.invocationId, a.admittedAtUtc)) return false
  const cas = nativeUtcKey(v.heavyCasCompletedAtUtc), start = nativeUtcKey(v.receipt.startedAtUtc), admitted = nativeUtcKey(a.admittedAtUtc), trace = nativeUtcKey(o.traceStartedAtUtc)
  if (cas === null || start < cas || trace === null || trace < admitted) return false
  return request === null || (nativeG5DeferredRequestValid(request) && request.invocationId === v.invocationId && request.manifestSha256 === v.manifestSha256 && request.sourceReviewSha256 === v.sourceReviewSha256 && request.resourceAdmission.admissionNonce === v.admissionNonce && Object.keys(deferredHelper).every(k => request.resourceAdmission[k] === v[k]))
}
export function nativeG5DeferredArtifactValid(wrapped, request, readArtifact = boundedFile, expectedSourceDirectory = null) {
  try {
    if (!nativeG5DeferredAdmissionValid(wrapped, request, expectedSourceDirectory)) return false
    const admission = wrapped.observation.resourceAdmission, bytes = readArtifact(admission.path, admission.sha256, 65536)
    if (!Buffer.isBuffer(bytes) || bytes.length > 65536 || hash(bytes) !== admission.sha256) return false
    assert.deepEqual(JSON.parse(bytes.toString('utf8')), admission.receipt)
    return true
  } catch { return false }
}
// Node 24.16 Windows uv_hrtime and .NET Stopwatch.GetTimestamp share absolute QPC.
// The 1ms margins cover integer conversion/uv's double scaling without extending a deadline.
export function nativeG5OuterClockMilliseconds(forDeadline = false) {
  if (process.platform !== 'win32') fail('G5_OUTER_CLOCK')
  const ns = process.hrtime.bigint()
  const value = forDeadline ? ns / 1000000n - 1n : (ns + 999999n) / 1000000n + 1n
  if (value < 0n || value > 17592186044416n) fail('G5_OUTER_CLOCK')
  return Number(value)
}
export function nativeG5OuterBudgetValid(budget, mode, invocationId, manifestSha256) {
  const maximum = mode === 'finite-witness' ? 210000 : mode === 'app-60s' ? 300000 : null
  return maximum !== null && exactKeys(budget, ['schemaVersion', 'clock', 'owner', 'mode', 'invocationId', 'manifestSha256', 'startedAtMilliseconds', 'deadlineMilliseconds', 'maximumMilliseconds']) &&
    budget.schemaVersion === 'devhub-native-g5-outer-budget-v1' && budget.clock === 'windows-qpc-ms-conservative-v1' && budget.owner === (mode === 'finite-witness' ? 'finite-bootstrap' : 'native-node') &&
    budget.mode === mode && typeof invocationId === 'string' && /^[a-f0-9]{32}$/u.test(invocationId) && budget.invocationId === invocationId && shaText(manifestSha256) && budget.manifestSha256 === manifestSha256 &&
    [budget.startedAtMilliseconds, budget.deadlineMilliseconds].every(n => uint(n) && n <= 17592186044416) && budget.maximumMilliseconds === maximum && budget.deadlineMilliseconds - budget.startedAtMilliseconds === maximum
}
export function nativeG5NewOuterBudget(mode, invocationId, manifestSha256) {
  const startedAtMilliseconds = nativeG5OuterClockMilliseconds(true), maximumMilliseconds = mode === 'finite-witness' ? 210000 : 300000
  const budget = { schemaVersion: 'devhub-native-g5-outer-budget-v1', clock: 'windows-qpc-ms-conservative-v1', owner: mode === 'finite-witness' ? 'finite-bootstrap' : 'native-node', mode, invocationId, manifestSha256, startedAtMilliseconds, deadlineMilliseconds: startedAtMilliseconds + maximumMilliseconds, maximumMilliseconds }
  if (!nativeG5OuterBudgetValid(budget, mode, invocationId, manifestSha256)) fail('G5_OUTER_BUDGET')
  return budget
}
export function nativeG5OuterRemainingMilliseconds(budget, now) {
  if (!uint(now) || now > 17592186044416 || now < budget.startedAtMilliseconds) fail('G5_OUTER_CLOCK')
  return budget.deadlineMilliseconds - now
}
function outerBudgetObservationValid(wrapped) {
  const o = wrapped?.observation, t = wrapped?.transport, b = o?.outerBudget, budget = b?.budget
  if (!exactKeys(b, ['schemaVersion', 'budget', 'readerCheckedAtMilliseconds', 'readerRemainingMilliseconds', 'readerStarted', 'completedAtMilliseconds']) ||
    b.schemaVersion !== 'devhub-native-g5-outer-budget-observation-v1' || !nativeG5OuterBudgetValid(budget, o.mode, o.invocationId, o.manifestSha256) ||
    !['readerCheckedAtMilliseconds', 'readerRemainingMilliseconds', 'completedAtMilliseconds'].every(key => uint(b[key])) || b.readerStarted !== true ||
    b.readerCheckedAtMilliseconds < budget.startedAtMilliseconds || b.completedAtMilliseconds < b.readerCheckedAtMilliseconds || b.completedAtMilliseconds >= budget.deadlineMilliseconds ||
    b.readerRemainingMilliseconds !== budget.deadlineMilliseconds - b.readerCheckedAtMilliseconds || b.readerRemainingMilliseconds < 150000 ||
    !nativeG5OuterBudgetValid(t?.outerBudget, o.mode, o.invocationId, o.manifestSha256) || !Object.keys(budget).every(key => t.outerBudget[key] === budget[key]) ||
    !uint(t.outerCompletedAtMilliseconds) || t.outerCompletedAtMilliseconds < b.completedAtMilliseconds || t.outerCompletedAtMilliseconds >= budget.deadlineMilliseconds ||
    t.elapsedMs !== t.outerCompletedAtMilliseconds - budget.startedAtMilliseconds) return false
  return true
}
export const nativeUtcNow = () => new Date().toISOString().replace(/\.(\d{3})Z$/u, (_match, fraction) => `.${fraction}0000Z`)

export function nativeUtcKey(value) {
  const m = typeof value === 'string' && /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})\.(\d{7})Z$/u.exec(value)
  if (!m) return null
  const ms = Date.parse(`${m[1]}.000Z`)
  if (!Number.isFinite(ms) || new Date(ms).toISOString() !== `${m[1]}.000Z`) return null
  return BigInt(ms) * 10000n + BigInt(m[2])
}
export function nativeControllerProfileValid(p) {
  return exactKeys(p, ['clrType', 'sourceContract', 'systemLogger', 'logFileMode', 'processObjectFlags', 'sessionPrefix', 'processLevel', 'processKeywords', 'networkLevel', 'networkKeywords', 'afdLevel', 'afdKeywords', 'afdIds']) &&
    p.clrType === 'DevHubPhase36G5ObjectTrace' && p.sourceContract === 'devhub-native-g5-process-object-network-afd-v2' && p.systemLogger === true && p.logFileMode === 0x02000001 && p.processObjectFlags === 1 && p.sessionPrefix === 'DevHubPhase36G5Object-' &&
    p.processLevel === 5 && p.processKeywords === 16 && p.networkLevel === 5 && p.networkKeywords === 48 && p.afdLevel === 4 && p.afdKeywords === 4 &&
    Array.isArray(p.afdIds) && p.afdIds.length === 13 && Array.from(p.afdIds).every((id, i) => id === NATIVE_G5_AFD_IDS[i])
}
function readerDiagnosticsValid(r) {
  if (['combined-process-object-network-afd-bounded-read-v3', 'combined-process-object-network-afd-bounded-read-v4'].includes(r?.schemaVersion)) return boundedReaderDiagnosticsValid(r)
  const exact = (value, keys) => record(value) && Object.keys(value).length === keys.length && Object.keys(value).every(key => keys.includes(key))
  const ms = value => Number.isFinite(value) && value >= 0 && value <= 90000
  const d = r?.diagnostics, names = ['construction', 'read', 'xml', 'properties', 'decode', 'recordDispose', 'readerDispose']
  if (!exact(d, ['schemaVersion', 'firstFailure', 'eofObserved', 'deadlineExceeded', 'countLimitReached', 'timingValid', 'timingSaturated', 'stages']) || d.schemaVersion !== 'devhub-native-reader-diagnostics-v1' || !exact(d.stages, names) ||
    !['eofObserved', 'deadlineExceeded', 'countLimitReached', 'timingValid', 'timingSaturated'].every(key => typeof d[key] === 'boolean') || !uint(r.count) || r.count > 100000 || !Number.isFinite(r.elapsedMs) || r.elapsedMs < 0 || !record(r.providerCounts)) return false
  let total = 0
  for (const name of names) {
    const metric = d.stages[name]
    if (!exact(metric, ['calls', 'totalMs', 'maxMs']) || !uint(metric.calls) || metric.calls > 100000 || !ms(metric.totalMs) || !ms(metric.maxMs) || metric.maxMs > metric.totalMs || (metric.calls === 0 && (metric.totalMs !== 0 || metric.maxMs !== 0))) return false
    total += metric.totalMs
  }
  const s = d.stages
  if (s.construction.calls !== 1 || s.readerDispose.calls > 1 || s.read.calls < r.count || s.read.calls > r.count + 1 || s.xml.calls > r.count || s.recordDispose.calls < r.count || s.recordDispose.calls > r.count + 1 || (d.eofObserved && s.read.calls !== r.count + 1) ||
    d.deadlineExceeded !== (r.elapsedMs >= 40000) || d.countLimitReached !== (r.count >= 100000) || (d.timingValid && !d.timingSaturated && total > r.elapsedMs + 0.001)) return false
  if (d.firstFailure !== null) {
    const allowed = { 'operation-failed': ['construction', 'read', 'dispatch', 'recordDispose', 'readerDispose'], 'record-rejected': ['xml', 'properties', 'decode', 'dispatch'], 'deadline-before-read': ['read'], 'deadline-after-read': ['read'], 'deadline-final-check': ['finalCheck'], 'count-limit': ['read'], 'stream-inconsistent': ['finalCheck'] }
    const f = d.firstFailure
    if (!exact(f, ['code', 'stage']) || !Object.hasOwn(allowed, f.code) || !allowed[f.code].includes(f.stage)) return false
  }
  return d.eofObserved && !d.deadlineExceeded && !d.countLimitReached && d.timingValid && !d.timingSaturated && d.firstFailure === null && s.readerDispose.calls === 1 && s.read.calls === r.count + 1 && s.xml.calls === r.count &&
    s.properties.calls === r.providerCounts.afd + r.providerCounts.processObject && s.decode.calls === r.providerCounts.process + r.providerCounts.network + r.providerCounts.afd + r.providerCounts.processObject && s.recordDispose.calls === r.count
}
function qualityProfileValid(q) {
  if (!record(q)) return false
  const modes = [0x02000001, 0x02400001]
  if (!Object.hasOwn(q, 'schemaVersion')) return !Object.hasOwn(q, 'controlProfileLifecycle') && q.systemLogger === true && modes.includes(q.logFileMode) && q.processObjectFlags === 1
  if (q.schemaVersion !== 'devhub-native-g5-quality-lifecycle-v2') return false
  const p = q.controlProfileLifecycle, names = ['logFileMode', 'processObjectFlags', 'eventsLost', 'logBuffersLost', 'realTimeBuffersLost']
  if (!exactKeys(p, ['schemaVersion', 'controller', 'snapshots']) || p.schemaVersion !== 'devhub-native-g5-control-profile-lifecycle-v1' ||
    !exactKeys(p.controller, ['clrType', 'hasStartedBefore', 'ownedBefore', 'hasStoppedBefore', 'hasStoppedAfter', 'ownedAfter']) || p.controller.clrType !== 'DevHubPhase36G5ObjectTrace' ||
    !['hasStartedBefore', 'ownedBefore', 'hasStoppedAfter'].every(k => p.controller[k] === true) || !['hasStoppedBefore', 'ownedAfter'].every(k => p.controller[k] === false) ||
    !Array.isArray(p.snapshots) || p.snapshots.length !== 3 || !Array.isArray(q.profileSnapshots) || q.profileSnapshots.length !== 3 || !Array.isArray(q.lossSnapshots) || q.lossSnapshots.length !== 3) return false
  let legacy = true, bits = true
  for (const [i, phase] of ['query', 'flush', 'stop'].entries()) {
    const row = p.snapshots[i], simple = q.profileSnapshots[i], loss = q.lossSnapshots[i]
    if (!exactKeys(row, ['phase', 'controlCode', 'ordinal', 'returnCode', ...names, 'nativeTypes']) || row.phase !== phase || row.controlCode !== [0, 3, 1][i] || row.ordinal !== i || row.returnCode !== 0 ||
      !exactKeys(row.nativeTypes, names) || !names.every(k => row.nativeTypes[k] === 'System.UInt32' && uint(row[k]) && row[k] <= 0xffffffff) || !modes.includes(row.logFileMode) ||
      (i < 2 ? row.processObjectFlags !== 1 : ![0, 1].includes(row.processObjectFlags)) || !['eventsLost', 'logBuffersLost', 'realTimeBuffersLost'].every(k => row[k] === 0) ||
      !exactKeys(simple, ['phase', 'logFileMode', 'processObjectFlags']) || simple.phase !== phase || simple.logFileMode !== row.logFileMode || simple.processObjectFlags !== row.processObjectFlags ||
      !exactKeys(loss, ['EventsLost', 'LogBuffersLost', 'RealTimeBuffersLost']) || loss.EventsLost !== row.eventsLost || loss.LogBuffersLost !== row.logBuffersLost || loss.RealTimeBuffersLost !== row.realTimeBuffersLost) return false
    legacy &&= row.processObjectFlags === 1
    bits &&= (row.logFileMode & 0x02000000) !== 0
  }
  const stop = p.snapshots[2]
  return q.systemLogger === legacy && q.systemLoggerBitObserved === bits && q.logFileMode === stop.logFileMode && q.processObjectFlags === stop.processObjectFlags &&
    q.eventsLost === stop.eventsLost && q.logBuffersLost === stop.logBuffersLost && q.realTimeBuffersLost === stop.realTimeBuffersLost
}
function qualityValid(o) {
  const q = o?.quality, r = o?.read, max = o?.mode === 'finite-witness' ? 20000 : 240000
  if (!record(q) || !record(r) || !readerDiagnosticsValid(r) || q.sequential !== true || q.maximumFileMiB !== 64 || q.flushSucceeded !== true || q.stopSucceeded !== true || q.namedSessionGoneCode !== 4201 || !qualityProfileValid(q) ||
    !['startCode', 'processEnableCode', 'networkEnableCode', 'afdEnableCode', 'eventsLost', 'logBuffersLost', 'realTimeBuffersLost'].every(k => q[k] === 0) ||
    !Array.isArray(q.lossSnapshots) || q.lossSnapshots.length !== 3 || !q.lossSnapshots.every(s => record(s) && ['EventsLost', 'LogBuffersLost', 'RealTimeBuffersLost'].every(k => s[k] === 0)) ||
    !uint(q.buffersWritten) || q.buffersWritten < 1 || !uint(q.fileBytes) || q.fileBytes < 1 || q.fileBytes >= 67108864 || !Number.isFinite(q.elapsedMs) || q.elapsedMs < 0 || q.elapsedMs >= max ||
    !['combined-process-object-network-afd-read-v2', 'combined-process-object-network-afd-bounded-read-v3', 'combined-process-object-network-afd-bounded-read-v4'].includes(r.schemaVersion) || r.complete !== true || r.unknown !== 0 || r.error !== null || !uint(r.count) || r.count < 1 || r.count >= (['combined-process-object-network-afd-bounded-read-v3', 'combined-process-object-network-afd-bounded-read-v4'].includes(r.schemaVersion) ? 250000 : 100000) ||
    !Number.isFinite(r.elapsedMs) || r.elapsedMs < 0 || r.elapsedMs >= (r.schemaVersion === 'combined-process-object-network-afd-bounded-read-v4' ? 120000 : 40000) || !record(r.providerCounts) || !Array.isArray(r.groups) || r.unexpectedProviderRecords !== 0) return false
  const providers = ['process', 'network', 'afd', 'processObject', 'traceMetadata', 'rejected']
  if (!exactKeys(r.providerCounts, providers) || !providers.every(k => uint(r.providerCounts[k])) || r.providerCounts.process < 1 || r.providerCounts.processObject < 1 || r.providerCounts.rejected !== 0 || providers.reduce((n, k) => n + r.providerCounts[k], 0) !== r.count) return false
  const seen = new Set()
  return r.groups.every(g => {
    if (!exactKeys(g, ['provider', 'eventId', 'version', 'opcode', 'count']) || !['process', 'network', 'afd', 'process-object', 'metadata'].includes(g.provider) || !uint(g.eventId) || g.eventId > 65535 || !uint(g.version) || g.version > 255 || !uint(g.opcode) || g.opcode > 255 || !uint(g.count) || g.count < 1) return false
    const key = `${g.provider}:${g.eventId}:${g.version}:${g.opcode}`
    if (seen.has(key) || (g.provider === 'process-object' && (g.eventId !== 0 || !((g.version === 4 && [1, 2, 3, 4, 39].includes(g.opcode)) || (g.version === 5 && g.opcode === 39))))) return false
    seen.add(key);return true
  }) && r.groups.reduce((n, g) => n + g.count, 0) === r.count && providers.every(k => r.groups.filter(g => g.provider === ({ traceMetadata: 'metadata', processObject: 'process-object' }[k] ?? k)).reduce((n, g) => n + g.count, 0) === r.providerCounts[k])
}
function objectBindingsValid(o) {
  const b = o?.processObjectBindings
  if (['combined-process-object-network-afd-bounded-read-v3', 'combined-process-object-network-afd-bounded-read-v4'].includes(o?.read?.schemaVersion) && (!boundedReaderDiagnosticsValid(o.read) || o.read.storage.createProjectionCount < b?.ownedCreateCorroborations || o.read.storage.candidateProjectionCount < b?.ownedCreateCorroborations)) return false
  return exactKeys(b, ['schemaVersion', 'complete', 'classificationReady', 'generationCount', 'rootCreateCorroborations', 'ownedCreateCorroborations', 'issues', 'opaqueKeyUsedAsPid']) &&
    b.schemaVersion === 'devhub-process-object-binding-summary-v1' && b.complete === true && b.classificationReady === true && b.opaqueKeyUsedAsPid === false && Array.isArray(b.issues) && b.issues.length === 0 &&
    uint(b.generationCount) && b.generationCount >= 1 && b.generationCount <= 1024 && b.generationCount === o?.cohort?.generationCount && o?.read?.providerCounts?.processObject >= 2 * b.generationCount &&
    uint(b.rootCreateCorroborations) && b.rootCreateCorroborations >= 1 && uint(b.ownedCreateCorroborations) && b.ownedCreateCorroborations >= b.rootCreateCorroborations && b.ownedCreateCorroborations <= o?.read?.providerCounts?.afd
}
function taskAuthorizationValid(context) {
  if (!exactKeys(context, ['authorization', 'evidence', 'authorizationSha256', 'evidenceSha256']) || !shaText(context.authorizationSha256) || !shaText(context.evidenceSha256)) return false
  const a = context.authorization, e = context.evidence
  const keys = ['schemaVersion', 'task', 'threadId', 'purpose', 'evidenceSha256', 'messageRole', 'recordedAtUtc', 'message', 'effectiveUntil', 'authorizedModes', 'maximumSessionsPerInvocation', 'maximumOuterRunAsPerInvocation', 'processObjectFlags', 'rawPayloadDisclosure', 'rawOutputsRemainPrivate', 'physicalInputAllowed', 'externalControlsAllowed', 'automaticRetryAllowed', 'otherCliCommunicationAllowed', 'oldConsumedRequestsRemainConsumed', 'ordinaryPermissionQuestionsDoNotRepeat']
  if (!exactKeys(a, keys) || a.schemaVersion !== 'devhub-phase36-task-authorization-v1' || a.task !== '.trellis/tasks/08-30-devhub-handtest-visual-capability-rework' || typeof a.threadId !== 'string' || a.threadId.length !== 36 || hash(a.threadId) !== 'a961aedaab8eb36474aaa2b21a0aab1566dd9c7df8bf3372b0d63cb046c1f811' || a.purpose !== 'continue-development-until-product-handtest' || a.effectiveUntil !== 'task-handtest-ready-or-explicit-user-revocation' || a.evidenceSha256 !== context.evidenceSha256 || a.messageRole !== 'user' || typeof a.message !== 'string' || a.message.trim().length < 1 || a.message.length > 4096 ||
    !Array.isArray(a.authorizedModes) || a.authorizedModes.length !== 2 || a.authorizedModes[0] !== 'finite-witness' || a.authorizedModes[1] !== 'app-60s' || !['maximumSessionsPerInvocation', 'maximumOuterRunAsPerInvocation', 'processObjectFlags'].every(key => a[key] === 1) || a.rawPayloadDisclosure !== 'host-process-lifecycle-including-SID-image-and-command-line' ||
    !['rawOutputsRemainPrivate', 'oldConsumedRequestsRemainConsumed', 'ordinaryPermissionQuestionsDoNotRepeat'].every(key => a[key] === true) || !['physicalInputAllowed', 'externalControlsAllowed', 'automaticRetryAllowed', 'otherCliCommunicationAllowed'].every(key => a[key] === false) || nativeUtcKey(a.recordedAtUtc) === null) return false
  return record(e) && e.schemaVersion === 'phase36-process-object-source-user-authorization-v1' && e.messageRole === 'user' && e.message === a.message && e.recordedAtUtc === a.recordedAtUtc && e.processObjectFlags === 1 && e.rawPayloadDisclosure === a.rawPayloadDisclosure &&
    ['directManualMessage', 'expandedScopeAuthorized', 'rawOutputsRemainPrivate', 'ordinaryInScopePermissionQuestionsDoNotRepeat', 'crossCliCommunicationBanRetained', 'oldConsumedRequestsRemainConsumed'].every(key => e[key] === true) &&
    ['automaticContinuation', 'uploadSelected', 'automaticReplaySelected'].every(key => e[key] === false)
}
function readTaskAuthorizationContext(manifest, review, readArtifact) {
  const ids = ['taskAuthorization', 'taskAuthorizationEvidence']
  if (!Array.isArray(manifest.files)) fail('G5_TASK_AUTHORIZATION_SOURCE')
  if (!manifest.files.some(file => ids.includes(file?.id))) return null
  const values = [], pins = []
  const source = manifest.baseDirectory ?? NATIVE_G5_SOURCE_DIR
  if (typeof source !== 'string' || ![NATIVE_G5_SOURCE_DIR, NATIVE_G5_CAPABILITIES_SOURCE_DIR, NATIVE_G5_LIFECYCLE_SOURCE_DIR, NATIVE_G5_BOUNDED_SOURCE_DIR, NATIVE_G5_COMPACT_SOURCE_DIR, ...deferredSourceDirectories].includes(resolve(source))) fail('G5_TASK_AUTHORIZATION_SOURCE')
  const paths = [join(source, 'task-authorization.json'), join(dirname(NATIVE_G5_SOURCE_DIR), 'phase36-process-object-source-authorization-20261017.json')]
  for (const [index, id] of ids.entries()) {
    const files = manifest.files.filter(file => file?.id === id)
    if (files.length !== 1 || typeof files[0].path !== 'string' || resolve(files[0].path) !== resolve(paths[index]) || files[0].text !== true || !shaText(files[0].sha256) || review.sourcePins?.[id] !== files[0].sha256) fail('G5_TASK_AUTHORIZATION_SOURCE')
    const bytes = readArtifact(paths[index], files[0].sha256, 65536)
    if (!Buffer.isBuffer(bytes) || bytes.length > 65536 || hash(bytes) !== files[0].sha256) fail('G5_TASK_AUTHORIZATION_SOURCE')
    values.push(JSON.parse(bytes.toString('utf8')));pins.push(files[0].sha256)
  }
  const context = { authorization: values[0], evidence: values[1], authorizationSha256: pins[0], evidenceSha256: pins[1] }
  if (!taskAuthorizationValid(context)) fail('G5_TASK_AUTHORIZATION_SOURCE')
  return context
}
function objectScopeValid(scope, request, review, authorization = null) {
  if (scope?.schemaVersion === 'devhub-process-object-source-scope-v2') {
    if (!exactKeys(scope, ['schemaVersion', 'scope', 'invocationId', 'manifestSha256', 'sourceReviewSha256', 'authorizationSha256', 'selectedAtUtc', 'maximumSessions', 'processObjectFlags', 'rawPayloadDisclosure', 'rawOutputsRemainPrivate']) || !taskAuthorizationValid(authorization)) return false
    const selected = nativeUtcKey(scope.selectedAtUtc), reviewed = nativeUtcKey(review?.reviewedAtUtc), now = nativeUtcKey(nativeUtcNow()), userAt = nativeUtcKey(authorization.authorization.recordedAtUtc)
    return scope.scope === 'one-owned-G5-private-system-process-lifecycle' && /^[a-f0-9]{32}$/u.test(scope.invocationId) && scope.invocationId === request?.invocationId && shaText(scope.manifestSha256) && scope.manifestSha256 === request?.manifestSha256 && shaText(scope.sourceReviewSha256) && scope.sourceReviewSha256 === request?.sourceReviewSha256 && scope.authorizationSha256 === authorization.authorizationSha256 &&
      authorization.authorization.authorizedModes.includes(request?.mode) && scope.maximumSessions === 1 && scope.processObjectFlags === 1 && scope.rawPayloadDisclosure === authorization.authorization.rawPayloadDisclosure && scope.rawOutputsRemainPrivate === true && selected !== null && reviewed !== null && now !== null && userAt !== null && selected > reviewed && selected <= now && userAt <= selected
  }
  if (!exactKeys(scope, ['schemaVersion', 'scope', 'invocationId', 'manifestSha256', 'sourceReviewSha256', 'messageRole', 'directManualMessage', 'automaticContinuation', 'message', 'recordedAtUtc', 'maximumSessions', 'processObjectFlags', 'rawPayloadDisclosure', 'rawOutputsRemainPrivate'])) return false
  const at = nativeUtcKey(scope.recordedAtUtc), reviewed = nativeUtcKey(review?.reviewedAtUtc), now = nativeUtcKey(nativeUtcNow())
  return scope.schemaVersion === 'devhub-process-object-source-scope-v1' && scope.scope === 'one-owned-G5-private-system-process-lifecycle' && scope.invocationId === request?.invocationId && scope.manifestSha256 === request?.manifestSha256 && scope.sourceReviewSha256 === request?.sourceReviewSha256 &&
    scope.messageRole === 'user' && scope.directManualMessage === true && scope.automaticContinuation === false && typeof scope.message === 'string' && scope.message.trim().length > 0 && scope.message.length <= 4096 &&
    scope.maximumSessions === 1 && scope.processObjectFlags === 1 && scope.rawPayloadDisclosure === 'host-process-lifecycle-including-SID-image-and-command-line' && scope.rawOutputsRemainPrivate === true && at !== null && reviewed !== null && now !== null && at > reviewed && at <= now
}
function cohortValid(o, requireAlive) {
  const c = o?.cohort, root = o?.root
  const ts = nativeUtcKey(o?.traceStartedAtUtc), te = nativeUtcKey(o?.traceEndedAtUtc), ms = nativeUtcKey(o?.measurementStartedAtUtc), me = nativeUtcKey(o?.measurementEndedAtUtc)
  if (!record(c) || !record(root) || !pid(root.pid) || !pid(root.parentPid) || ![ts, te, ms, me].every(t => t !== null) || !(ts <= ms && ms < me && me < te) ||
    c.complete !== true || !Array.isArray(c.issues) || c.issues.length !== 0 || !Array.isArray(c.lifetimes) || c.lifetimes.length < 1 || c.lifetimes.length > 1024 || c.generationCount !== c.lifetimes.length) return false
  const seen = new Map()
  for (const life of c.lifetimes) {
    if (!record(life)) return false
    const b = nativeUtcKey(life.birthUtc), e = nativeUtcKey(life.exitUtc)
    if (!pid(life.pid) || !uint(life.parentPid) || typeof life.sequence !== 'string' || !/^[1-9][0-9]*$/u.test(life.sequence) || BigInt(life.sequence) > 0xffffffffffffffffn ||
      typeof life.parentSequence !== 'string' || !/^(0|[1-9][0-9]*)$/u.test(life.parentSequence) || BigInt(life.parentSequence) > 0xffffffffffffffffn || b === null || e === null || b < ts || e > te || e <= b || life.complete !== true || seen.has(life.sequence)) return false
    seen.set(life.sequence, life)
  }
  const roots = c.lifetimes.filter(l => l.pid === root.pid && l.birthUtc === root.birthUtc && l.parentPid === root.parentPid)
  if (roots.length !== 1 || typeof root.executablePath !== 'string' || root.executablePath.length === 0) return false
  const rootLife = roots[0]
  if (nativeUtcKey(rootLife.birthUtc) > ms || (requireAlive && (nativeUtcKey(rootLife.exitUtc) <= me || c.rootAliveThroughMeasurement !== true))) return false
  for (const life of c.lifetimes) {
    if (life !== rootLife) {
      const p = seen.get(life.parentSequence)
      if (!p || p.pid !== life.parentPid || nativeUtcKey(life.birthUtc) < nativeUtcKey(p.birthUtc) || nativeUtcKey(life.birthUtc) >= nativeUtcKey(p.exitUtc)) return false
    }
    for (const other of c.lifetimes) if (life !== other && life.pid === other.pid && nativeUtcKey(life.birthUtc) < nativeUtcKey(other.exitUtc) && nativeUtcKey(other.birthUtc) < nativeUtcKey(life.exitUtc)) return false
  }
  // Every independently observed native birth must join, including short/churn generations.
  return c.sampledGenerationInventoryMatched === true && uint(c.sampledGenerationCount) && c.sampledGenerationCount >= 1
}
function transportValid(wrapped) {
  const o = wrapped?.observation, t = wrapped?.transport
  return record(o) && record(t) && (o.read?.schemaVersion !== 'combined-process-object-network-afd-bounded-read-v4' || outerBudgetObservationValid(wrapped)) && o.schemaVersion === 'devhub-native-g5-observation-v1' && o.stage === 'final' &&
    o.errorCode === null && o.sourceCasVerified === true && o.allFileLeasesClosed === true && uint(o.fileLeaseCount) && o.fileLeaseCount > 0 && o.claimCreated === true &&
    o.ownedTraceStopped === true && o.controllerDisposed === true && o.administratorConfirmed === true && o.traceStartRequests === 1 && o.readerInvocations === 1 && (Object.hasOwn(o, 'resourceAdmission') ? nativeG5DeferredAdmissionValid(wrapped) : o.resourceQueriesByActor === 0) && o.RunAs === 0 &&
    t.actualExitCode === 0 && t.signal === null && t.forced === false && t.stdoutEof === true && t.stderrEof === true && t.outputOverflow === false &&
    Number.isFinite(t.elapsedMs) && t.elapsedMs >= 0 && t.elapsedMs < (o.mode === 'finite-witness' ? (o.read?.schemaVersion === 'combined-process-object-network-afd-bounded-read-v4' ? 210000 : 90000) : 300000) &&
    shaText(o.manifestSha256) && shaText(o.assemblySha256) && wrapped.sourceBinding?.manifestSha256 === o.manifestSha256 && shaText(wrapped.sourceBinding.requestSha256) && shaText(wrapped.sourceBinding.sourceReviewSha256) &&
    o.collectionAccepted === true && o.processObjectScopeAccepted === true && shaText(o.processObjectScopeSha256) && o.processObjectScopeSha256 === wrapped.sourceBinding.processObjectScopeSha256 &&
    nativeControllerProfileValid(o.controllerProfile) && qualityValid(o) && cohortValid(o, o.mode === 'app-60s') && objectBindingsValid(o)
}
function successOutcome(row, tcp) {
  return record(row) && row.attempted === true && row.status === 'success' && row.errorCode === null && row.sendCallbackObserved === true && row.replyObserved === true && (!tcp || row.connectedObserved === true)
}
export function nativeG5FixtureStageOutcomeValid(row) {
  const codes = ['EACCES','ECONNREFUSED','ECONNRESET','EADDRINUSE','EADDRNOTAVAIL','EAFNOSUPPORT','ENETUNREACH','EHOSTUNREACH','ETIMEDOUT','EPIPE','E_INPUT','E_CASE_UNKNOWN','E_CASE_DEADLINE','E_PACKET','E_PEER','E_SOCKET_CLOSED','E_PARENT_EOF','E_PARENT_INPUT','E_GO','E_FIXTURE_DEADLINE','E_BUDGET','E_CHILD_SPAWN','E_CHILD_IDENTITY','E_CHILD_SCHEMA','E_CHILD_OUTPUT','E_CHILD_STDERR','E_CHILD_EXIT','E_CHILD_DEADLINE','E_CHILD_CLEANUP','E_CLEANUP','E_OUTPUT','E_UDP4_UNAVAILABLE']
  if (!exactKeys(row, ['attempted','status','errorCode','sendCallbackObserved','replyObserved','connectedObserved','lastStage','listenObserved','bindObserved']) ||
    !['attempted','sendCallbackObserved','replyObserved','connectedObserved','listenObserved','bindObserved'].every(key => typeof row[key] === 'boolean') ||
    !['not-started','work-check','tcp-server-create','tcp-listen','tcp-connect','udp-create','udp-bind','send','reply','complete'].includes(row.lastStage) ||
    !['not-attempted','success','failure','timeout'].includes(row.status) || (row.errorCode !== null && !codes.includes(row.errorCode))) return false
  if (!row.attempted && (row.lastStage !== 'not-started' || row.listenObserved || row.bindObserved)) return false
  if (row.status === 'not-attempted') return !row.attempted && !row.sendCallbackObserved && !row.replyObserved && !row.connectedObserved && row.errorCode === null
  if (row.status === 'success') return row.attempted && row.sendCallbackObserved && row.replyObserved && row.errorCode === null && row.lastStage === 'complete'
  return row.attempted && row.errorCode !== null && (row.status !== 'timeout' || row.errorCode === 'E_CASE_DEADLINE')
}
function finiteEgressDiagnosticsValid(egress) {
  const names = ['targetNetworkRecords', 'foreignNetworkRecords', 'nonLoopbackSendRecords', 'nonLoopbackOtherOutboundRecords', 'loopbackSendRecords', 'afdSendAttemptRecords', 'afdConnectAttemptRecords', 'nonLoopbackAfdAttemptRecords', 'unknownOwnerPeerDirectionRecords', 'dropDirectionUnknownRecords', 'tcpRowsWithoutJoinIdentity', 'tcpRowsWithJoinIdentity', 'outsideMeasurementRecords']
  const c = egress?.counts, continuity = egress?.connectionContinuity
  if (!record(egress) || egress.schemaVersion !== 'devhub-native-process-egress-counts-v1' || !exactKeys(c, names) || !names.every(k => uint(c[k])) ||
    !record(egress.sendFamilies) || !Object.entries(egress.sendFamilies).every(([family, count]) => ['TCPv4', 'TCPv6', 'UDPv4', 'UDPv6'].includes(family) && uint(count)) ||
    !exactKeys(continuity, ['joinableIdentities', 'unavailableRows', 'identityFabricated']) || !uint(continuity.joinableIdentities) || continuity.unavailableRows !== c.tcpRowsWithoutJoinIdentity || continuity.identityFabricated !== false ||
    egress.headerPidUsed !== false || egress.EPROCESSUsedAsPid !== false || egress.operationPairingInferred !== false) return false
  const known = c.unknownOwnerPeerDirectionRecords === 0
  const zero = known && c.nonLoopbackSendRecords === 0 && c.nonLoopbackOtherOutboundRecords === 0 && c.nonLoopbackAfdAttemptRecords === 0
  return egress.attributionKnown === known && egress.zeroObserved === zero &&
    c.nonLoopbackSendRecords + c.loopbackSendRecords + c.nonLoopbackOtherOutboundRecords <= c.targetNetworkRecords &&
    c.tcpRowsWithoutJoinIdentity + c.tcpRowsWithJoinIdentity <= c.targetNetworkRecords && continuity.joinableIdentities <= c.tcpRowsWithJoinIdentity &&
    c.nonLoopbackAfdAttemptRecords <= c.afdSendAttemptRecords + c.afdConnectAttemptRecords && c.dropDirectionUnknownRecords <= c.unknownOwnerPeerDirectionRecords &&
    Object.values(egress.sendFamilies).reduce((n, v) => n + v, 0) === c.nonLoopbackSendRecords + c.loopbackSendRecords
}
export function qualifyNativeG5Witness(wrapped) {
  if (!transportValid(wrapped) || wrapped.observation.mode !== 'finite-witness') return false
  const o = wrapped.observation, w = o.witness
  if (!record(w) || !['devhub-native-finite-witness-components-v1', 'devhub-native-finite-source-capabilities-v2', 'devhub-native-finite-source-capabilities-v3'].includes(w.schemaVersion) || !record(w.cases) || ![0, 1].includes(w.actualFixtureExitCode) || o.root.actualExitCode !== w.actualFixtureExitCode ||
    o.root.heldExitConfirmed !== true || o.root.forced !== false || !Number.isFinite(wrapped.transport.fixtureElapsedMs) || wrapped.transport.fixtureElapsedMs >= 10000 ||
    !record(w.fixtureCleanup) || w.fixtureCleanup.scope !== 'tracked-close-events-and-validated-owned-child-reports' || w.fixtureCleanup.complete !== true || w.fixtureCleanup.forced !== false ||
    !['children', 'childrenClosed', 'resources', 'resourcesClosed'].every(k => uint(w.fixtureCleanup[k]) && w.fixtureCleanup[k] <= 64) || w.fixtureCleanup.children !== w.fixtureCleanup.childrenClosed || w.fixtureCleanup.resources !== w.fixtureCleanup.resourcesClosed ||
    !uint(w.declaredShortGenerations) || w.declaredShortGenerations < 2 || w.nativeShortSendGenerations !== w.declaredShortGenerations ||
    w.retainedSourceSocketRule !== (w.schemaVersion === 'devhub-native-finite-source-capabilities-v3' ? 'accepted-stage-only-successor-of-createFixture-cb1-no-new-TCP-after-GO' : 'accepted-fixed-createFixture-cb1-no-new-TCP-after-GO') || o.read.providerCounts.network < 1 || o.read.providerCounts.afd < 1) return false
  if (w.schemaVersion === 'devhub-native-finite-source-capabilities-v3' && (!exactKeys(w.cases, ['TCPv4','TCPv6','UDPv4','UDPv6']) || !Object.values(w.cases).every(c => nativeG5FixtureStageOutcomeValid(c?.apiWarmup) && nativeG5FixtureStageOutcomeValid(c?.apiAfterGo)))) return false
  for (const [family, tcp] of [['TCPv4', true], ['UDPv4', false]]) {
    const c = w.cases[family]
    if (!record(c) || c.nativeGenerationAvailable !== true || !successOutcome(c.apiWarmup, tcp) || !successOutcome(c.apiAfterGo, tcp) || !uint(c.kernelPositiveByteSendsAfterGo) || c.kernelPositiveByteSendsAfterGo < 1) return false
  }
  if (w.cases.TCPv4.sameRetainedTcpSocketVisibility !== true) return false
  for (const family of ['TCPv6', 'UDPv6']) {
    const c = w.cases[family]
    if (!record(c) || c.nativeGenerationAvailable !== true || !uint(c.kernelPositiveByteSendsAfterGo) || !uint(c.ownedAddressAttempts)) return false
    const positive = successOutcome(c.apiAfterGo, family === 'TCPv6') && c.kernelPositiveByteSendsAfterGo > 0
    const failedAttempt = c.apiWarmup?.attempted === true && ['failure', 'timeout'].includes(c.apiWarmup.status) && typeof c.apiWarmup.errorCode === 'string' && c.ownedAddressAttempts > 0
    if (!positive && !failedAttempt) return false
  }
  const c = o.egress?.counts
  if (!record(c) || c.nonLoopbackSendRecords !== 0 || c.nonLoopbackOtherOutboundRecords !== 0 || c.nonLoopbackAfdAttemptRecords !== 0) return false
  if (w.schemaVersion === 'devhub-native-finite-witness-components-v1') return c.unknownOwnerPeerDirectionRecords === 0 && o.egress.attributionKnown === true
  return w.fullG5Passed === false && finiteEgressDiagnosticsValid(o.egress)
}
function sourceWitnessMatches(witness, manifestSha256, assemblySha256, sourceReviewSha256) {
  return [manifestSha256, assemblySha256, sourceReviewSha256].every(shaText) && qualifyNativeG5Witness(witness) &&
    witness.observation.manifestSha256 === manifestSha256 && witness.observation.assemblySha256 === assemblySha256 && witness.sourceBinding.sourceReviewSha256 === sourceReviewSha256
}
export const NATIVE_G5_WITNESS_REUSE_IDS = Object.freeze(['afd','afdDecoderAssembly','afdDecoderBuild','afdDecoderCompiler','afdDecoderSource','afdDescriptors','boundedAttribution','boundedReaderContract','boundedReaderSupport','common','consumer','controller','controllerAssembly','controllerBuildReceipt','controllerBuildReview','controllerCompiler','decoderLoader','fixture','legacySchema','loader','network','node','objectBinaryAssembly','objectBinaryBuild','objectBinaryCompilerSnapshot','objectBinaryReview','objectBinarySource','objectBindings','objectDecoder','objectDefunctMetadata','objectMetadata','objectReader','objectRuntimeMetadata','objectSource','reader','sendSchema','standardIO','taskAuthorizationContract','taskAuthorizationEvidence','wire','witnessEntry'])
// Only the reviewed import + four report-version dispatch deltas qualify. These
// exact consumer bytes still invoke the original strict artifact verifier.
const NATIVE_G5_ROUTED_CONSUMER_PINS = Object.freeze({
  ownerConsumer: Object.freeze({ oldSha256: '317b7d89be9b49f93d2334f22e68ecf380aba687848d5e192f5461e1ef025fcf', oldBytes: 376031, sha256: 'ce8d6ff02c91b19e591d117193fb2c4a2b0f05d3b9ae8c71d4fb3663a061b29c', bytes: 376093 }),
  r8Consumer: Object.freeze({ oldSha256: '9dcde0845562c7f28385fba7c238626611b83407f9cbadd44bdaf262e0d6471a', oldBytes: 56934, sha256: '4501644c693d994859352310d55ffd5e1fb60cd3bc54455316fdd03fa82c8ade', bytes: 56996 }),
  r9Consumer: Object.freeze({ oldSha256: 'd445af9fbe9238069b1457311743a78e3f40af891bc17638dd8321ed06058406', oldBytes: 479585, sha256: '47fa2ac35d33d5cc8a7f437a39a434d57f0ab84cd27505b87b790b8e613fc336', bytes: 479682 })
})
export function nativeG5WitnessReuseValid(value) {
  return exactKeys(value, ['schemaVersion','sourceDirectory','manifestSha256','sourceReviewSha256','witnessPath','witnessSha256','assemblySha256','unchangedSourceIds','rebasedSourceIds','routedConsumerSourceIds']) && value.schemaVersion === 'devhub-native-g5-witness-source-reuse-v2' &&
    value.sourceDirectory === NATIVE_G5_COMPACT_SOURCE_DIR && value.manifestSha256 === '5920f0cf631f9a3bef2028100592d08363e89e743ebaf3ce6b9e6f365bd86ecd' && value.sourceReviewSha256 === 'c86fab447564a3d61d3cb9a98169076afdaaf97c9da2541783fd4157e04f6895' &&
    value.witnessPath === join(NATIVE_G5_COMPACT_SOURCE_DIR, 'runs/e0265ca2ebdb459d9c7822a830343a30/witness.json') && value.witnessSha256 === '52cde5bd731a71e2f4d6a4154ec27ee58e2fa618f60eaf87ace3114c2de0bf09' && value.assemblySha256 === 'ce5ef756e3d37d70ead55f69edc922e7f44e215d09d1099782ffc65efcdb2614' &&
    Array.isArray(value.unchangedSourceIds) && value.unchangedSourceIds.length === NATIVE_G5_WITNESS_REUSE_IDS.length && value.unchangedSourceIds.every((id, i) => id === NATIVE_G5_WITNESS_REUSE_IDS[i]) && Array.isArray(value.rebasedSourceIds) && value.rebasedSourceIds.length === 4 && value.rebasedSourceIds.every((id, i) => id === ['fixture','standardIO','wire','witnessEntry'][i]) &&
    Array.isArray(value.routedConsumerSourceIds) && value.routedConsumerSourceIds.length === 3 && value.routedConsumerSourceIds.every((id, i) => id === Object.keys(NATIVE_G5_ROUTED_CONSUMER_PINS)[i])
}
export function nativeG5WitnessReuseSourcesValid(manifest, original, review) {
  const reuse = manifest?.witnessReuse
  return nativeG5WitnessReuseValid(reuse) && deferredSourceDirectories.includes(resolve(manifest.baseDirectory)) && resolve(original?.baseDirectory ?? '') === reuse.sourceDirectory && review?.sourceSliceAccepted === true && review.nativeExecutionAuthorized === false && review.manifestSha256 === reuse.manifestSha256 &&
    Array.isArray(manifest.files) && Array.isArray(original.files) && NATIVE_G5_WITNESS_REUSE_IDS.every(id => {
      const next = manifest.files.filter(f => f.id === id), old = original.files.filter(f => f.id === id)
      const rebased = { fixture: 'stage-source-r1/loopback-fixture.candidate.cjs', standardIO: 'stage-source-r1/fixture-entry.cjs', wire: 'stage-source-r1/wire-contract.ps1', witnessEntry: 'witness-entry.cjs' }[id]
      return next.length === 1 && old.length === 1 && ['sha256','bytes','text'].every(k => next[0][k] === old[0][k]) && review.sourcePins?.[id] === old[0].sha256 &&
        (rebased ? next[0].path === join(manifest.baseDirectory, rebased) && old[0].path === join(NATIVE_G5_COMPACT_SOURCE_DIR, rebased) : next[0].path === old[0].path)
    }) && Object.entries(NATIVE_G5_ROUTED_CONSUMER_PINS).every(([id, pin]) => {
      const next = manifest.files.filter(f => f.id === id), old = original.files.filter(f => f.id === id)
      return next.length === 1 && old.length === 1 && next[0].path === old[0].path && next[0].text === old[0].text &&
        old[0].sha256 === pin.oldSha256 && old[0].bytes === pin.oldBytes && review.sourcePins?.[id] === pin.oldSha256 && next[0].sha256 === pin.sha256 && next[0].bytes === pin.bytes
    })
}
function witnessReuseContext(manifest, readArtifact) {
  const reuse = manifest.witnessReuse
  if (!nativeG5WitnessReuseValid(reuse)) fail('G5_WITNESS_SOURCE_REUSE')
  const manifestBytes = readArtifact(join(reuse.sourceDirectory, 'manifest.json'), reuse.manifestSha256), reviewBytes = readArtifact(join(reuse.sourceDirectory, 'SourceIntegrationReviewFINAL.json'), reuse.sourceReviewSha256)
  if (!Buffer.isBuffer(manifestBytes) || hash(manifestBytes) !== reuse.manifestSha256 || !Buffer.isBuffer(reviewBytes) || hash(reviewBytes) !== reuse.sourceReviewSha256) fail('G5_WITNESS_SOURCE_REUSE')
  const original = JSON.parse(manifestBytes.toString('utf8')), review = JSON.parse(reviewBytes.toString('utf8'))
  if (!nativeG5WitnessReuseSourcesValid(manifest, original, review)) fail('G5_WITNESS_SOURCE_REUSE')
  return { review, authorization: readTaskAuthorizationContext(original, review, readArtifact) }
}
function appSourceWitnessMatches(witness, wrapped, reuse) {
  const o = wrapped?.observation, binding = wrapped?.sourceBinding
  if (Object.hasOwn(o ?? {}, 'resourceAdmission')) return nativeG5DeferredAdmissionValid(wrapped) && nativeG5WitnessReuseValid(reuse) && o.assemblySha256 === reuse.assemblySha256 && sourceWitnessMatches(witness, reuse.manifestSha256, reuse.assemblySha256, reuse.sourceReviewSha256)
  return sourceWitnessMatches(witness, o?.manifestSha256, o?.assemblySha256, binding?.sourceReviewSha256)
}
export function nativeG5CommandContract(mode, manifestSha256, requestPath, requestSha256) {
  if (!['finite-witness', 'app-60s'].includes(mode) || !shaText(manifestSha256) || !shaText(requestSha256) || typeof requestPath !== 'string' ||
    basename(requestPath) !== 'request.json') fail('G5_NATIVE_COMMAND_CONTRACT')
  nativeG5SourceDirectory(requestPath, 'G5_NATIVE_COMMAND_CONTRACT')
  const executablePath = resolve('C:/Program Files/nodejs/node.exe'), workingDirectory = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const args = ['--max-old-space-size=128', join(workingDirectory, 'scripts/verify-zero-egress-capture.mjs'), '--native-g5', `--native-g5-manifest-sha256=${manifestSha256}`, `--native-g5-request=${resolve(requestPath)}`, `--native-g5-request-sha256=${requestSha256}`, `--duration-seconds=${mode === 'app-60s' ? 60 : 10}`]
  if (mode === 'app-60s') args.push(`--launch-json=${join(dirname(resolve(requestPath)), 'launch.json')}`)
  // A display of the exact admitted executable/argv, not a legacy alias or arbitrary shell command.
  const command = '& ' + [executablePath, ...args].map(value => `'${value.replaceAll("'", "''")}'`).join(' ')
  return { schemaVersion: 'devhub-native-g5-command-v1', executablePath, args, workingDirectory, command }
}
export function nativeG5CommandIsCurrent(report, command = report?.executionCommand?.command) {
  try {
    const wrapped = report.nativeObservation, o = wrapped.observation
    if (typeof o.invocationId !== 'string' || !/^[a-f0-9]{32}$/u.test(o.invocationId)) return false
    const source = report.artifacts?.observation?.path ? nativeG5SourceDirectory(report.artifacts.observation.path) : NATIVE_G5_SOURCE_DIR
    const expected = nativeG5CommandContract(o.mode, o.manifestSha256, join(source, 'runs', o.invocationId, 'request.json'), wrapped.sourceBinding.requestSha256)
    assert.deepEqual(report.executionCommand, expected)
    return command === expected.command
  } catch { return false }
}
function policyValid(p, root) {
  const value = p?.observer?.value, exit = p?.observer?.ownedObserverExit
  return p?.passed === true && p.metadataSource === 'production-settings-ipc-with-native-held-root-and-loopback-listener-CAS' && value?.passed === true && value.metadataSource === 'production-settings-ipc' && value.getterCalls === 1 && value.rendererDrift === false &&
    exit?.normal === true && exit.exitCode === 0 && exit.cleanupComplete === true && value.policy?.environmentUpdates?.automatic === false && value.policy.environmentUpdates.consentedAt === null &&
    value.policy.notification?.enabled === false && value.policy.advanced?.autoStartOnBoot === false &&
    ['before', 'after'].every(k => p[k]?.process?.processId === root.pid && p[k].process.creationTimeUtc === root.birthUtc && p[k].process.parentProcessId === root.parentPid && p[k].query?.nativeSucceeded === true && p[k].query.nativeExitCode === 0)
}
export function nativeG5PassPredicates(report) {
  const wrapped = report?.nativeObservation, o = wrapped?.observation, witness = report?.sourceWitness
  const counts = o?.egress?.counts
  const source = transportValid(wrapped) && o.mode === 'app-60s' && appSourceWitnessMatches(witness, wrapped, report.sourceWitnessReuse)
  const time = record(o) && Number.isFinite(o.measurementElapsedMs) && o.measurementElapsedMs >= 60000 && o.measurementElapsedMs < 240000 && nativeUtcKey(o.measurementStartedAtUtc) !== null && nativeUtcKey(o.measurementEndedAtUtc) !== null && nativeUtcKey(o.measurementEndedAtUtc) - nativeUtcKey(o.measurementStartedAtUtc) >= 600000000n
  const counting = record(counts) && Object.values(counts).every(uint) && o.egress.schemaVersion === 'devhub-native-process-egress-counts-v1' && o.collectionAccepted === true && objectBindingsValid(o) && o.egress.attributionKnown === true && o.egress.zeroObserved === true &&
    counts.unknownOwnerPeerDirectionRecords === 0 && counts.nonLoopbackSendRecords === 0 && counts.nonLoopbackOtherOutboundRecords === 0 && counts.nonLoopbackAfdAttemptRecords === 0 &&
    o.egress.headerPidUsed === false && o.egress.EPROCESSUsedAsPid === false && o.egress.operationPairingInferred === false && o.egress.connectionContinuity?.identityFabricated === false
  const normal = record(o) && o.root?.actualExitCode === 0 && o.root.forced === false && o.root.heldExitConfirmed === true && report?.target?.aliveAtMeasurementEnd === true && report.target.pid === o.root.pid && report.target.birthUtc === o.root.birthUtc &&
    report.normalQuit?.requests === 1 && report.normalQuit.retry === false && report.normalQuit.requestOutcome === 'returned'
  const policy = record(o) && policyValid(report.runtimeDefaultOffPolicy?.before, o.root) && policyValid(report.runtimeDefaultOffPolicy?.after, o.root)
  const endpoints = report?.processNetwork?.nonLoopbackEndpointCount === 0 && Array.isArray(report.processNetwork.errors) && report.processNetwork.errors.length === 0 && uint(report.processNetwork.sampleCount) && report.processNetwork.sampleCount >= 2 && Array.isArray(report.processNetwork.processIds) && report.processNetwork.processIds.every(pid) && report.processNetwork.processIds.includes(o?.root?.pid)
  return { source: Boolean(source), fullMeasurement: Boolean(time), processCounterZeroKnown: Boolean(counting), normalOwnedDrain: Boolean(normal), defaultOffBeforeAfter: Boolean(policy), endpointSamples: Boolean(endpoints) }
}
export function isStrictNativeG5Report(report) {
  if (![NATIVE_G5_SCHEMA, NATIVE_G5_DEFERRED_SCHEMA].includes(report?.schemaVersion) || (report.schemaVersion === NATIVE_G5_DEFERRED_SCHEMA) !== Object.hasOwn(report?.nativeObservation?.observation ?? {}, 'resourceAdmission') || report.proofKind !== 'zero-egress-native-g5-app-60s' || report.hostPlatform !== 'win32' || report.durationSeconds !== 60 || report.errorCode !== null || report.blocked !== false || report.preflight?.administrator?.isAdministrator !== true) return false
  const computed = nativeG5CommandIsCurrent(report) && Object.values(nativeG5PassPredicates(report)).every(v => v === true)
  return computed && report.passed === true && report.allPassed === true && report.appScopedPassed === true && report.completeTrafficCoverage === true
}
function boundedFile(path, expected, maximum = 1048576) {
  let cursor = resolve(path)
  while (true) { if (lstatSync(cursor).isSymbolicLink()) fail('G5_FILE_BINDING'); const parent = dirname(cursor); if (parent === cursor) break; cursor = parent }
  if (!shaText(expected) || !Number.isSafeInteger(statSync(path).size) || statSync(path).size > maximum) fail('G5_FILE_BINDING')
  const bytes = readFileSync(path)
  if (hash(bytes) !== expected) fail('G5_FILE_BINDING')
  return bytes
}
function verifyWrappedNativeArtifact(value, ref, readArtifact, review, authorization = null) {
  if (!record(ref) || typeof ref.path !== 'string' || !['observation.json', 'witness.json'].includes(basename(ref.path))) return false
  const sourceDirectory = nativeG5SourceDirectory(ref.path)
  const bytes = readArtifact(ref.path, ref.sha256)
  if (!Buffer.isBuffer(bytes) || hash(bytes) !== ref.sha256) return false
  assert.deepEqual(JSON.parse(bytes.toString('utf8')), value)
  const etl = value.observation.etl
  if (!record(etl) || resolve(etl.path) !== resolve(dirname(ref.path), 'native.etl') || etl.bytes !== value.observation.quality.fileBytes || !shaText(etl.sha256)) return false
  const etlBytes = readArtifact(etl.path, etl.sha256, 67108863)
  if (!Buffer.isBuffer(etlBytes) || etlBytes.length !== etl.bytes || hash(etlBytes) !== etl.sha256) return false
  const assembly = readArtifact(join(dirname(ref.path), 'controller.dll'), value.observation.assemblySha256, 1048576)
  if (!Buffer.isBuffer(assembly) || hash(assembly) !== value.observation.assemblySha256) return false
  const requestBytes = readArtifact(join(dirname(ref.path), 'request.json'), value.sourceBinding.requestSha256, 65536)
  if (!Buffer.isBuffer(requestBytes) || hash(requestBytes) !== value.sourceBinding.requestSha256) return false
  const request = JSON.parse(requestBytes.toString('utf8')), o = value.observation
  const newTimeContract = timeContractSource(sourceDirectory)
  if (newTimeContract && (o.read?.schemaVersion !== 'combined-process-object-network-afd-bounded-read-v4' || !outerBudgetObservationValid(value) || (request.mode === 'finite-witness' ? (!nativeG5OuterBudgetValid(request.outerBudget, request.mode, request.invocationId, request.manifestSha256) || !Object.keys(request.outerBudget).every(key => request.outerBudget[key] === o.outerBudget.budget[key])) : request.outerBudget !== null))) return false
  if (!nativeG5RequestVersionValid(request, sourceDirectory) || request.invocationId !== o.invocationId || request.mode !== o.mode || request.manifestSha256 !== o.manifestSha256 || request.assemblySha256 !== o.assemblySha256 || request.sourceReviewSha256 !== value.sourceBinding.sourceReviewSha256 || request.maximumRootStarts !== 1 || request.RunAs !== 0 || request.physicalInputAllowed !== false || request.externalControlsAllowed !== false || !shaText(request.processObjectScopeSha256) || request.processObjectScopeSha256 !== value.sourceBinding.processObjectScopeSha256 || request.processObjectScopeSha256 !== o.processObjectScopeSha256) return false
  if (request.schemaVersion === 'devhub-native-g5-one-shot-request-v4') {
    if (!nativeG5DeferredArtifactValid(value, request, readArtifact, sourceDirectory)) return false
  }
  const scopeBytes = readArtifact(join(dirname(ref.path), 'process-object-scope.json'), request.processObjectScopeSha256, 65536)
  if (!Buffer.isBuffer(scopeBytes) || hash(scopeBytes) !== request.processObjectScopeSha256 || !objectScopeValid(JSON.parse(scopeBytes.toString('utf8')), request, review, authorization)) return false
  return request.mode !== 'app-60s' || (request.durationSeconds === 60 && request.maximumNormalQuitRequests === 1 && Array.isArray(request.targetFiles) && request.targetFiles.length === 2 && request.targetFiles.every(f => record(f) && typeof f.path === 'string' && shaText(f.sha256)) && request.targetFiles[0].path === o.root.executablePath)
}
export function verifyNativeG5CaptureArtifact(report, reportPath, readArtifact = boundedFile) {
  try {
    if (!isStrictNativeG5Report(report) || typeof reportPath !== 'string') return false
    const originalReport = report.artifacts?.reportPath
    if (typeof originalReport !== 'string' || resolve(originalReport) !== resolve(dirname(fileURLToPath(import.meta.url)), '../out/zero-egress-capture', `zero-egress-report-${report.nativeObservation.observation.invocationId}.json`)) return false
    // Owner submissions may copy a bound report beside portable raw evidence.
    // The copied semantic data must still match the producer's canonical bytes.
    const canonical = Buffer.from(JSON.stringify(report, null, 2) + '\n')
    const selectedBytes = readArtifact(resolve(reportPath), hash(canonical))
    if (!Buffer.isBuffer(selectedBytes) || !selectedBytes.equals(canonical)) return false
    const originalBytes = readArtifact(originalReport, hash(canonical))
    if (!Buffer.isBuffer(originalBytes) || !originalBytes.equals(canonical)) return false
    const manifestHash = report.nativeObservation.observation.manifestSha256
    const source = nativeG5SourceDirectory(report.artifacts.observation.path)
    const manifestBytes = readArtifact(join(source, 'manifest.json'), manifestHash)
    if (!Buffer.isBuffer(manifestBytes) || hash(manifestBytes) !== manifestHash) return false
    const manifest = JSON.parse(manifestBytes.toString('utf8'))
    const reviewHash = report.nativeObservation.sourceBinding?.sourceReviewSha256
    if (!shaText(reviewHash)) return false
    const reviewBytes = readArtifact(join(source, 'SourceIntegrationReviewFINAL.json'), reviewHash)
    if (!Buffer.isBuffer(reviewBytes) || hash(reviewBytes) !== reviewHash) return false
    const review = JSON.parse(reviewBytes.toString('utf8'))
    if (manifest.schemaVersion !== 'devhub-native-g5-source-manifest-v1' || resolve(manifest.baseDirectory) !== source || review.sourceSliceAccepted !== true || review.nativeExecutionAuthorized !== false || review.manifestSha256 !== manifestHash || !Array.isArray(manifest.files) || !manifest.files.every(f => shaText(f.sha256) && review.sourcePins?.[f.id] === f.sha256)) return false
    const authorization = readTaskAuthorizationContext(manifest, review, readArtifact)
    const reuse = report.schemaVersion === NATIVE_G5_DEFERRED_SCHEMA ? witnessReuseContext(manifest, readArtifact) : null
    if (reuse) {
      assert.deepEqual(report.sourceWitnessReuse, manifest.witnessReuse)
      if (report.artifacts.witness?.path !== manifest.witnessReuse.witnessPath || report.artifacts.witness?.sha256 !== manifest.witnessReuse.witnessSha256) return false
    }
    for (const [kind, value] of [['observation', report.nativeObservation], ['witness', report.sourceWitness]]) {
      const ref = report.artifacts?.[kind]
      if (!verifyWrappedNativeArtifact(value, ref, readArtifact, kind === 'witness' && reuse ? reuse.review : review, kind === 'witness' && reuse ? reuse.authorization : authorization)) return false
    }
    return true
  } catch { return false }
}

function newOnlyJson(path, value) { writeFileSync(path, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' }); return { path, sha256: hash(readFileSync(path)) } }
function selectedInput(options) {
  if (options.nativeG5 !== true || !shaText(options.nativeG5ManifestSha256) || !shaText(options.nativeG5RequestSha256) || typeof options.nativeG5RequestPath !== 'string') return null
  const sourceDirectory = nativeG5SourceDirectory(options.nativeG5RequestPath, 'G5_SELECTED_INPUT')
  const newTimeContract = timeContractSource(sourceDirectory)
  const manifestPath = join(sourceDirectory, 'manifest.json')
  const manifest = JSON.parse(boundedFile(manifestPath, options.nativeG5ManifestSha256).toString('utf8'))
  const requestPath = resolve(options.nativeG5RequestPath), runDir = dirname(requestPath)
  if (basename(requestPath) !== 'request.json') fail('G5_SELECTED_INPUT')
  const request = JSON.parse(boundedFile(requestPath, options.nativeG5RequestSha256, 65536).toString('utf8'))
  if (manifest.schemaVersion !== 'devhub-native-g5-source-manifest-v1' || resolve(manifest.baseDirectory) !== sourceDirectory || !nativeG5RequestVersionValid(request, sourceDirectory) || !/^[a-f0-9]{32}$/u.test(request.invocationId) || request.manifestSha256 !== options.nativeG5ManifestSha256 ||
    !['finite-witness', 'app-60s'].includes(request.mode) || requestPath !== resolve(sourceDirectory, 'runs', request.invocationId, 'request.json')) fail('G5_SELECTED_INPUT')
  const review = JSON.parse(boundedFile(join(sourceDirectory, 'SourceIntegrationReviewFINAL.json'), request.sourceReviewSha256).toString('utf8'))
  if (nativeUtcKey(review.reviewedAtUtc) === null) fail('G5_SOURCE_REVIEW_UTC')
  const scope = JSON.parse(boundedFile(join(runDir, 'process-object-scope.json'), request.processObjectScopeSha256, 65536).toString('utf8'))
  const authorization = readTaskAuthorizationContext(manifest, review, boundedFile)
  if (review.sourceSliceAccepted !== true || review.nativeExecutionAuthorized !== false || review.manifestSha256 !== options.nativeG5ManifestSha256 || !objectScopeValid(scope, request, review, authorization)) fail('G5_SELECTED_INPUT')
  const deferred = request.schemaVersion === 'devhub-native-g5-one-shot-request-v4'
  let witnessContext = null
  if (deferred) {
    for (const [id, key] of [['resourceHelper','helperSha256'], ['headroomAssembly','helperAssemblySha256'], ['headroomBuild','helperBuildReceiptSha256']]) {
      const files = manifest.files.filter(f => f.id === id)
      if (files.length !== 1 || files[0].sha256 !== request.resourceAdmission[key]) fail('G5_SELECTED_INPUT')
    }
    witnessContext = witnessReuseContext(manifest, boundedFile)
    if (request.witnessPath !== manifest.witnessReuse.witnessPath || request.witnessSha256 !== manifest.witnessReuse.witnessSha256 || existsSync(join(runDir, 'resource.json'))) fail('G5_SELECTED_INPUT')
  }
  if (request.mode === 'app-60s' && (!options.directLaunch || options.durationSeconds !== 60 || typeof options.directLaunchPath !== 'string' || hash(readFileSync(options.directLaunchPath)) !== request.launchSha256 || resolve(options.directLaunchPath) !== resolve(dirname(requestPath), 'launch.json'))) fail('G5_SELECTED_LAUNCH')
  if (request.mode === 'finite-witness' && options.directLaunch) fail('G5_WITNESS_NO_APP_LAUNCH')
  const outputDir = resolve(dirname(fileURLToPath(import.meta.url)), '../out/zero-egress-capture')
  const reportPath = join(outputDir, `zero-egress-report-${request.invocationId}.json`)
  if (resolve(options.outputDir) !== outputDir || (options.reportPath && resolve(options.reportPath) !== reportPath) || existsSync(reportPath) || existsSync(join(runDir, 'claim.json')) || existsSync(join(runDir, request.mode === 'finite-witness' ? 'witness.json' : 'observation.json'))) fail('G5_NEW_ONLY_OUTPUT')
  const executionCommand = nativeG5CommandContract(request.mode, options.nativeG5ManifestSha256, requestPath, options.nativeG5RequestSha256)
  assert.deepEqual([resolve(process.execPath), ...process.execArgv, ...process.argv.slice(1)], [executionCommand.executablePath, ...executionCommand.args])
  if (resolve(process.cwd()) !== executionCommand.workingDirectory) fail('G5_NATIVE_COMMAND_CONTRACT')
  if (newTimeContract && (request.mode === 'finite-witness' ? (!nativeG5OuterBudgetValid(request.outerBudget, request.mode, request.invocationId, request.manifestSha256) || nativeG5OuterRemainingMilliseconds(request.outerBudget, nativeG5OuterClockMilliseconds()) <= 0) : request.outerBudget !== null)) fail('G5_SELECTED_OUTER_BUDGET')
  if (newTimeContract && !nativeG5Bounded120TimeContractValid(manifest.boundedReadTimeContract)) fail('G5_SELECTED_TIME_CONTRACT')
  return { manifest, request, review, authorization, sourceDirectory, requestPath, runDir, outputDir, reportPath, executionCommand, newTimeContract, deferred, witnessContext }
}
async function actorChannel(selected, options, helpers, token) {
  // Create App's clock before spawn. Finite inherits bootstrap's older origin verbatim.
  const outerBudget = selected.newTimeContract ? (selected.request.mode === 'finite-witness' ? selected.request.outerBudget : nativeG5NewOuterBudget(selected.request.mode, selected.request.invocationId, selected.request.manifestSha256)) : null
  const ownerStarted = performance.now()
  if (outerBudget && (!nativeG5OuterBudgetValid(outerBudget, selected.request.mode, selected.request.invocationId, selected.request.manifestSha256) || nativeG5OuterRemainingMilliseconds(outerBudget, nativeG5OuterClockMilliseconds()) <= 0)) fail('G5_SELECTED_OUTER_BUDGET')
  const actor = helpers.registerOwnedChild(spawn('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', ['-NoProfile', '-NonInteractive', '-File', join(selected.sourceDirectory, 'native-actor.ps1'), '-RunOnce', '-ExpectedManifestSha256', options.nativeG5ManifestSha256, '-RequestPath', selected.requestPath, '-ExpectedRequestSha256', options.nativeG5RequestSha256], {
    shell: false, windowsHide: true, cwd: selected.sourceDirectory, stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, PHASE36_G5_PRIVATE_TOKEN: token, PHASE36_G5_PARENT_NODE_PID: String(process.pid), ...(outerBudget ? { PHASE36_G5_OUTER_BUDGET: JSON.stringify(outerBudget) } : {}) }
  }))
  const frames = [], waiters = []; let pending = '', stdoutBytes = 0, stderrBytes = 0, overflow = false, closed = null
  const started = selected.newTimeContract ? ownerStarted : performance.now()
  const limit = selected.request.mode === 'finite-witness' ? (selected.newTimeContract ? 210000 : 90000) : 300000
  const remaining = () => Math.min(limit - (performance.now() - started), outerBudget ? nativeG5OuterRemainingMilliseconds(outerBudget, nativeG5OuterClockMilliseconds()) : Infinity)
  const assertBudget = () => { if (selected.newTimeContract && remaining() <= 0) fail('G5_ACTOR_TRANSPORT_DEADLINE') }
  const closedPromise = new Promise(resolveClose => actor.once('close', (actualExitCode, signal) => { closed = { actualExitCode, signal }; for (const w of waiters.splice(0)) w.reject(new Error('G5_ACTOR_EOF')); resolveClose(closed) }))
  actor.stdin.on('error', () => {})
  actor.stdout.on('data', data => {
    stdoutBytes += data.length
    if (stdoutBytes >= 524288) { overflow = true; return }
    pending += data.toString('utf8')
    while (pending.includes('\n')) {
      const end = pending.indexOf('\n'), line = pending.slice(0, end); pending = pending.slice(end + 1)
      try { const frame = JSON.parse(line); if (!record(frame) || frames.length >= 4) throw new Error(); frames.push(frame); const w = waiters.shift(); if (w) w.resolve(frame) } catch { overflow = true }
    }
  })
  actor.stderr.on('data', data => { stderrBytes += data.length })
  let consumed = 0
  const next = async timeout => {
    assertBudget()
    const wait = selected.newTimeContract ? Math.min(timeout, remaining()) : timeout
    if (frames.length > consumed) { assertBudget(); return frames[consumed++] }
    if (closed) fail('G5_ACTOR_EOF')
    let timer, waiter
    try { const frame = await Promise.race([new Promise((resolveFrame, reject) => { waiter = { resolve: resolveFrame, reject }; waiters.push(waiter) }), new Promise((_r, reject) => { timer = setTimeout(() => reject(new Error('G5_ACTOR_DEADLINE')), wait) })]); assertBudget(); consumed++; return frame }
    finally { clearTimeout(timer); const i = waiters.indexOf(waiter); if (i >= 0) waiters.splice(i, 1) }
  }
  const send = value => { const line = JSON.stringify(value);if (Buffer.byteLength(line) > 65536 || closed || overflow || remaining() <= 0) fail('G5_ACTOR_COMMAND_REFUSED'); actor.stdin.write(line + '\n') }
  const finish = async () => {
    let timer
    assertBudget()
    try { await Promise.race([closedPromise, new Promise((_r, reject) => { timer = setTimeout(() => reject(new Error('G5_ACTOR_TRANSPORT_DEADLINE')), Math.max(0, remaining())) })]) }
    finally { clearTimeout(timer) }
    assertBudget()
    const outerCompletedAtMilliseconds = outerBudget ? nativeG5OuterClockMilliseconds() : null
    if (outerBudget && nativeG5OuterRemainingMilliseconds(outerBudget, outerCompletedAtMilliseconds) <= 0) fail('G5_ACTOR_TRANSPORT_DEADLINE')
    return { ...closed, ...(outerBudget ? { outerBudget, outerCompletedAtMilliseconds } : {}), forced: false, stdoutEof: true, stderrEof: true, outputOverflow: overflow || stderrBytes > 0 || pending.length > 0, elapsedMs: outerBudget ? outerCompletedAtMilliseconds - outerBudget.startedAtMilliseconds : performance.now() - started }
  }
  return { actor, next, send, finish, latestFinal: () => frames.findLast(f => f.stage === 'final') ?? null, overflow: () => overflow, started, assertBudget }
}
async function runFixture(selected, ready, channel, token, helpers, onTarget) {
  const entry = join(selected.sourceDirectory, 'witness-entry.cjs'), env = { ...process.env, PHASE36_V2_SELECTED: 'one-reviewed-private-fixture', PHASE36_V2_TOKEN: token, PHASE36_V2_PARENT_PID: String(process.pid), PHASE36_G5_PRIVATE_TOKEN: token, PHASE36_G5_INVOCATION: selected.request.invocationId, PHASE36_G5_MANIFEST_SHA: selected.request.manifestSha256, PHASE36_G5_CLAIM_SHA: ready.claimSha256 }
  delete env.NODE_OPTIONS; delete env.NODE_PATH
  const started = performance.now(), child = helpers.registerOwnedChild(spawn(process.execPath, ['--max-old-space-size=128', entry, selected.newTimeContract ? 'phase36-loopback-partial-fixture-v3' : 'phase36-loopback-partial-fixture-v2', 'root', '0', token, 'ROOT-10S'], { cwd: selected.sourceDirectory, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env }))
  let stdout = '', stderr = '', stderrBytes = 0, overflow = false
  child.stdout.on('data', bytes => { if (Buffer.byteLength(stdout) + bytes.length >= 16000) overflow = true; else stdout += bytes.toString('utf8') })
  child.stderr.on('data', bytes => { stderrBytes += bytes.length;if (stderrBytes < 16000) stderr += bytes.toString('utf8'); else overflow = true })
  child.stdin.on('error', () => {})
  const closed = new Promise(resolveClose => child.once('close', (actualExitCode, signal) => resolveClose({ actualExitCode, signal })))
  const target = { child, log: { spawnError: null, exitCode: null, signal: null } }
  onTarget(target, started)
  child.on('exit', (code, signal) => { target.log.exitCode = code; target.log.signal = signal }); child.on('error', () => { target.log.spawnError = 'G5_FIXTURE_SPAWN' })
  const sample = helpers.collectTargetProcessNetworkSample(child.pid, { includeNetwork: false })
  await delay(0)
  const valid = helpers.validateProcessTreeInventory(sample, child.pid)
  if (!valid.valid || !helpers.isOwnedChild(child) || helpers.targetExitedOrFailed(target)) fail('G5_FIXTURE_HELD_ROOT')
  const identity = valid.rootIdentity
  channel.send({ stage: 'bind-root', root: { pid: identity.processId, parentPid: identity.parentProcessId, birthUtc: identity.creationTimeUtc, executablePath: process.execPath } })
  const bound = await channel.next(Math.max(1, 9000 - (performance.now() - started)))
  if (bound.stage !== 'bound' || bound.rootPid !== child.pid) fail('G5_FIXTURE_BIND_ACK')
  let prepared
  while (!prepared && performance.now() - started < 9000 && child.exitCode === null) {
    if (overflow || stderr) fail('G5_FIXTURE_TRANSPORT')
    const first = stdout.indexOf('\n'); if (first >= 0) { prepared = JSON.parse(stdout.slice(0, first)); break }
    await delay(5)
  }
  if (prepared?.stage !== 'prepared' || prepared.pid !== child.pid || prepared.parentPid !== process.pid || performance.now() - started >= 9000) fail('G5_FIXTURE_PREPARED')
  channel.send({ stage: 'prepare-fixture', prepared })
  const accepted = await channel.next(Math.max(1, 9000 - (performance.now() - started)))
  if (accepted.stage !== 'prepared-accepted' || accepted.rootPid !== child.pid || accepted.invocationId !== selected.request.invocationId || performance.now() - started >= 9000) fail('G5_FIXTURE_PREPARED')
  const goAtUtc = nativeUtcNow();child.stdin.write('GO\n')
  let timer, exit
  try { exit = await Promise.race([closed, new Promise((_r, reject) => { timer = setTimeout(() => reject(new Error('G5_FIXTURE_DEADLINE')), Math.max(0, 9000 - (performance.now() - started))) })]) } finally { clearTimeout(timer) }
  const fixtureElapsedMs = performance.now() - started
  if (overflow || stderr || exit.signal !== null || ![0, 1].includes(exit.actualExitCode) || fixtureElapsedMs >= 10000 || !stdout.endsWith('\n')) fail('G5_FIXTURE_ACTUAL_EXIT')
  const rows = stdout.trim().split('\n').map(line => JSON.parse(line));if (rows.length !== 2 || rows[1].stage !== 'terminal' || rows[1].pid !== child.pid) fail('G5_FIXTURE_TERMINAL')
  return { target, identity, sampledGenerations: [{ pid: identity.processId, birthUtc: identity.creationTimeUtc }], fixtureElapsedMs, done: { stage: 'finish-root', rootPid: child.pid, actualExitCode: exit.actualExitCode, forced: false, heldExitConfirmed: true, measurementStartedAtUtc: identity.creationTimeUtc, measurementEndedAtUtc: nativeUtcNow(), fixture: { prepared: rows[0], terminal: rows[1], stdoutEof: true, stderrEof: true, goAtUtc } } }
}
export async function settleFiniteWitness(target, started, helpers, now = () => performance.now(), pause = delay) {
  const child = target?.child, result = { complete: false, forced: false }
  if (!child || !Number.isFinite(started)) return result
  if (!helpers.isOwnedChild(child)) {
    let timer
    try { await Promise.race([helpers.awaitOwnedChild(child), new Promise(resolveWait => { timer = setTimeout(resolveWait, Math.max(0, 10000 - (now() - started))) })]) } finally { clearTimeout(timer) }
  }
  if (!helpers.isOwnedChild(child)) return result
  if (child.exitCode !== null || child.signalCode !== null) return { ...result, complete: true }
  if (now() - started >= 10000) return result
  child.stdin.end()
  const graceEnd = Math.min(started + 9500, now() + 250)
  while (now() < graceEnd && child.exitCode === null && child.signalCode === null) await pause(Math.min(10, graceEnd - now()))
  if (child.exitCode !== null || child.signalCode !== null) return { ...result, complete: true }
  if (now() - started >= 10000) return result
  result.forced = true
  if (!child.kill('SIGTERM')) return result
  while (now() - started < 10000 && child.exitCode === null && child.signalCode === null) await pause(Math.min(10, 10000 - (now() - started)))
  return { ...result, complete: child.exitCode !== null || child.signalCode !== null }
}
export async function runNativeG5Capture(options, helpers) {
  const disabled = { schemaVersion: NATIVE_G5_SCHEMA, proofKind: 'native-g5-DISARMED', passed: false, allPassed: false, appScopedPassed: false, completeTrafficCoverage: false, blocked: true, reason: 'Explicit reviewed source/request/resource/compiled controller and an already authorized Administrator context required; no automatic RunAs', nativeStarts: 0, AppStarts: 0, resourceQueries: 0 }
  let selected
  try { selected = selectedInput(options) } catch (error) {
    const codes = ['G5_SOURCE_REVIEW_UTC', 'G5_SELECTED_INPUT', 'G5_FILE_BINDING', 'G5_TASK_AUTHORIZATION_SOURCE', 'G5_WITNESS_SOURCE_REUSE', 'G5_SELECTED_LAUNCH', 'G5_WITNESS_NO_APP_LAUNCH', 'G5_NEW_ONLY_OUTPUT', 'G5_NATIVE_COMMAND_CONTRACT', 'G5_SELECTED_OUTER_BUDGET', 'G5_SELECTED_TIME_CONTRACT']
    const selectionFailureCode = codes.includes(error?.message) ? error.message : error?.code === 'ERR_ASSERTION' ? 'G5_NATIVE_COMMAND_CONTRACT' : 'G5_SOURCE_SELECTION_UNCLASSIFIED'
    return { ...disabled, errorCode: 'G5_SOURCE_SELECTION_REFUSED', selectionFailureCode }
  }
  if (!selected) return disabled
  if (process.platform !== 'win32' || !process.execArgv.includes('--max-old-space-size=128')) return disabled
  const token = randomBytes(16).toString('hex');let channel, target, identity, observation, transport, fixtureElapsedMs, fixtureStarted, normalSettleAttempted = false, normalQuitRequests = 0, quitOutcome = 'not-requested', errorCode = null
  const policy = { before: null, after: null };let samples = [], aliveAtMeasurementEnd = false, sourceWitness = null, witnessRef = null
  const reportPath = selected.reportPath
  try {
    if (selected.request.mode === 'app-60s') {
      witnessRef = { path: selected.request.witnessPath, sha256: selected.request.witnessSha256 };sourceWitness = JSON.parse(boundedFile(witnessRef.path, witnessRef.sha256).toString('utf8'))
      const reuse = selected.deferred ? selected.manifest.witnessReuse : null
      if (!sourceWitnessMatches(sourceWitness, reuse?.manifestSha256 ?? selected.request.manifestSha256, selected.request.assemblySha256, reuse?.sourceReviewSha256 ?? selected.request.sourceReviewSha256) || !verifyWrappedNativeArtifact(sourceWitness, witnessRef, boundedFile, selected.witnessContext?.review ?? selected.review, selected.witnessContext?.authorization ?? selected.authorization)) fail('G5_QUALIFIED_SOURCE_WITNESS_REQUIRED')
    }
    channel = await actorChannel(selected, options, helpers, token)
    channel.assertBudget()
    const ready = await channel.next(15000)
    if (ready.stage !== 'ready' || ready.actorPid !== channel.actor.pid || ready.invocationId !== selected.request.invocationId || ready.manifestSha256 !== options.nativeG5ManifestSha256 || !nativeControllerProfileValid(ready.controllerProfile)) fail('G5_CONTROLLER_NOT_READY')
    if (selected.deferred) {
      const readyWrapped = { observation: ready, sourceBinding: { sourceReviewSha256: selected.request.sourceReviewSha256, requestSha256: options.nativeG5RequestSha256, requestSchemaVersion: selected.request.schemaVersion, resourceAdmissionNonce: selected.request.resourceAdmission.admissionNonce, resourceReceiptSha256: ready.resourceAdmission?.sha256 } }
      if (!nativeG5DeferredArtifactValid(readyWrapped, selected.request, boundedFile, selected.sourceDirectory)) fail('G5_DEFERRED_RESOURCE_READY')
    }
    if (selected.request.mode === 'finite-witness') {
      const result = await runFixture(selected, ready, channel, token, helpers, (held, started) => { target = held; fixtureStarted = started });identity = result.identity;fixtureElapsedMs = result.fixtureElapsedMs
      channel.send({ ...result.done, sampledGenerations: result.sampledGenerations })
    } else {
      target = helpers.spawnTarget(options.directLaunch)
      const stable = await helpers.waitForStableTargetProcessTree(target);samples.push(...stable.samples)
      if (!stable.passed) fail('G5_APP_NATIVE_ROOT_NOT_READY');identity = stable.rootIdentity
      channel.send({ stage: 'bind-root', root: { pid: identity.processId, parentPid: identity.parentProcessId, birthUtc: identity.creationTimeUtc, executablePath: options.directLaunch.executablePath } })
      const bound = await channel.next(10000);if (bound.stage !== 'bound' || bound.rootPid !== target.child.pid) fail('G5_APP_BIND_ACK')
      policy.before = await helpers.readTargetDefaultOffPolicy(target, identity, options.directLaunch)
      if (!policy.before.passed) fail('G5_DEFAULT_OFF_BEFORE')
      const measurementStartedAtUtc = nativeUtcNow(), measurementClock = performance.now()
      const measurement = await helpers.waitAndSampleTargetNetwork(target, { ...options, durationSeconds: 60 }, samples)
      samples.push(...measurement);const measurementEndedAtUtc = nativeUtcNow(), measurementElapsedMs = performance.now() - measurementClock
      if (measurementElapsedMs < 60000 || measurementElapsedMs >= 240000) fail('G5_APP_MEASUREMENT_CLOCK')
      if (!samples.every(sample => helpers.validateProcessTreeInventory(sample, target.child.pid, identity).valid)) fail('G5_APP_NATIVE_INVENTORY_UNKNOWN')
      aliveAtMeasurementEnd = !helpers.targetExitedOrFailed(target)
      if (!aliveAtMeasurementEnd) fail('G5_APP_EXITED_DURING_IDLE')
      policy.after = await helpers.readTargetDefaultOffPolicy(target, identity, options.directLaunch)
      if (!policy.after.passed) fail('G5_DEFAULT_OFF_AFTER')
      normalQuitRequests = 1
      // Product's existing explicit Quit IPC, not physical input or a forced process exit.
      try {
        const requested = await helpers.runOwnedPolicyObserver({ endpoint: 'http://127.0.0.1:42536', packageJsonPath: join(dirname(fileURLToPath(import.meta.url)), '../package.json'), rendererUrl: pathToFileURL(join(options.directLaunch.args[0], 'out', 'renderer', 'index.html')).href, action: 'request-quit', expectedRoot: identity }, 8000)
        quitOutcome = requested?.value?.quitRequested === true && requested.value.finalNativeLeaseMatched === true && requested.ownedObserverExit?.normal === true && requested.ownedObserverExit.exitCode === 0 && requested.ownedObserverExit.cleanupComplete === true ? 'returned' : 'unknown'
      } catch { quitOutcome = 'unknown' }
      normalSettleAttempted = true
      const cleanup = await helpers.settleOwnedChild(target.child, 10000)
      if (!cleanup.complete || cleanup.forced || target.child.exitCode !== 0 || target.child.signalCode !== null) fail('G5_APP_NORMAL_EXIT_REQUIRED')
      const generations = new Map()
      for (const sample of samples) for (const row of sample.processes ?? []) generations.set(`${row.processId}:${row.creationTimeUtc}`, { pid: row.processId, birthUtc: row.creationTimeUtc })
      channel.send({ stage: 'finish-root', rootPid: target.child.pid, actualExitCode: target.child.exitCode, forced: false, heldExitConfirmed: true, measurementStartedAtUtc, measurementEndedAtUtc, measurementElapsedMs, sampledGenerations: [...generations.values()] })
    }
    observation = await channel.next(selected.newTimeContract ? 150000 : (selected.request.mode === 'finite-witness' ? 65000 : 60000))
    if (observation.stage !== 'final' || observation.invocationId !== selected.request.invocationId) fail('G5_FINAL_FRAME')
    transport = await channel.finish();if (fixtureElapsedMs !== undefined) transport.fixtureElapsedMs = fixtureElapsedMs
  } catch (error) {
    const codes = ['G5_QUALIFIED_SOURCE_WITNESS_REQUIRED', 'G5_DEFERRED_RESOURCE_READY', 'G5_CONTROLLER_NOT_READY', 'G5_APP_NATIVE_ROOT_NOT_READY', 'G5_APP_BIND_ACK', 'G5_DEFAULT_OFF_BEFORE', 'G5_APP_EXITED_DURING_IDLE', 'G5_DEFAULT_OFF_AFTER', 'G5_APP_NORMAL_EXIT_REQUIRED', 'G5_APP_MEASUREMENT_CLOCK', 'G5_APP_NATIVE_INVENTORY_UNKNOWN', 'G5_FINAL_FRAME', 'G5_ACTOR_EOF', 'G5_ACTOR_DEADLINE', 'G5_ACTOR_COMMAND_REFUSED', 'G5_ACTOR_TRANSPORT_DEADLINE','G5_OUTER_CLOCK','G5_OUTER_BUDGET','G5_SELECTED_OUTER_BUDGET', 'G5_FIXTURE_HELD_ROOT', 'G5_FIXTURE_BIND_ACK', 'G5_FIXTURE_TRANSPORT', 'G5_FIXTURE_PREPARED', 'G5_FIXTURE_DEADLINE', 'G5_FIXTURE_ACTUAL_EXIT', 'G5_FIXTURE_TERMINAL']
    errorCode = codes.includes(error?.message) ? error.message : 'G5_RUNTIME_UNKNOWN'
  }
  finally {
    if (target && (target.child.exitCode === null && target.child.signalCode === null)) {
      const cleanup = selected.request.mode === 'finite-witness' ? await settleFiniteWitness(target, fixtureStarted, helpers) : normalSettleAttempted ? { forced: false, complete: false } : await helpers.settleOwnedChild(target.child, 1000)
      if (cleanup.forced || !cleanup.complete) errorCode ??= 'G5_TARGET_CLEANUP_UNKNOWN'
    }
    if (channel && !transport) {
      channel.actor.stdin.end()
      try { transport = await channel.finish() } catch { const cleanup = await helpers.settleOwnedChild(channel.actor, 1000);transport = { actualExitCode: channel.actor.exitCode, signal: channel.actor.signalCode, forced: cleanup.forced, stdoutEof: false, stderrEof: false, outputOverflow: channel.overflow(), elapsedMs: performance.now() - channel.started } }
    }
    observation ??= channel?.latestFinal() ?? null
  }
  const wrapped = { observation: observation ?? null, transport: transport ?? null, sourceBinding: { manifestSha256: options.nativeG5ManifestSha256, requestSha256: options.nativeG5RequestSha256, sourceReviewSha256: selected.request.sourceReviewSha256, processObjectScopeSha256: selected.request.processObjectScopeSha256 } }
  if (selected.deferred) Object.assign(wrapped.sourceBinding, { requestSchemaVersion: selected.request.schemaVersion, resourceAdmissionNonce: selected.request.resourceAdmission.admissionNonce, resourceReceiptSha256: observation?.resourceAdmission?.sha256 ?? null })
  const observationRef = newOnlyJson(join(selected.runDir, selected.request.mode === 'finite-witness' ? 'witness.json' : 'observation.json'), wrapped)
  const capabilitiesV2 = ['devhub-native-finite-source-capabilities-v2', 'devhub-native-finite-source-capabilities-v3'].includes(observation?.witness?.schemaVersion)
  const report = { schemaVersion: selected.deferred ? NATIVE_G5_DEFERRED_SCHEMA : NATIVE_G5_SCHEMA, proofKind: selected.request.mode === 'finite-witness' ? (capabilitiesV2 ? (observation.witness.schemaVersion === 'devhub-native-finite-source-capabilities-v3' ? 'native-g5-finite-source-capabilities-v3' : 'native-g5-finite-source-capabilities-v2') : 'native-g5-finite-witness-components') : 'zero-egress-native-g5-app-60s', generatedAt: new Date().toISOString(), hostPlatform: process.platform, durationSeconds: selected.request.mode === 'app-60s' ? 60 : 10, blocked: false, passed: false, allPassed: false, appScopedPassed: false, completeTrafficCoverage: false, preflight: { administrator: { isAdministrator: observation?.administratorConfirmed === true } }, target: { pid: target?.child.pid ?? null, birthUtc: identity?.creationTimeUtc ?? null, aliveAtMeasurementEnd }, normalQuit: { requests: normalQuitRequests, retry: false, requestOutcome: quitOutcome }, runtimeDefaultOffPolicy: policy, processNetwork: helpers.summarizeProcessNetworkSamples(samples), nativeObservation: wrapped, sourceWitness, artifacts: { observation: observationRef, witness: witnessRef, reportPath }, errorCode, nativeWitnessQualified: false, G5Passed: false, handtestReady: false, taskComplete: false }
  report.executionCommand = selected.executionCommand
  if (selected.deferred) report.sourceWitnessReuse = selected.manifest.witnessReuse
  if (selected.request.mode === 'finite-witness') {
    const qualified = errorCode === null && qualifyNativeG5Witness(wrapped)
    if (capabilitiesV2) report.sourceCapabilitiesQualified = qualified
    else report.nativeWitnessQualified = qualified
  }
  else if (errorCode === null) {
    const passed = Object.values(nativeG5PassPredicates(report)).every(Boolean)
    report.passed = passed;report.allPassed = passed;report.appScopedPassed = passed;report.completeTrafficCoverage = passed;report.G5Passed = passed
  }
  mkdirSync(selected.outputDir, { recursive: true });newOnlyJson(reportPath, report)
  return report
}
