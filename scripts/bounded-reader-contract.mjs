// Pure schema-specific verifier. No resource/native/file work; legacy validators stay independent.
const exact = (v, keys) => v !== null && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === keys.length && Object.keys(v).every(k => keys.includes(k))
const uint = n => Number.isSafeInteger(n) && n >= 0
export function boundedStorageValid(s) {
  const keys = ['schemaVersion', 'recordLimitExclusive', 'retainedLimitBytes', 'candidateLimit', 'projectionLimitBytes', 'temporaryLimitBytes', 'retainedBytes', 'projectionBytes', 'temporaryBytes', 'afdRetainedCount', 'otherRetainedCount', 'createProjectionCount', 'candidateProjectionCount', 'projectedRows', 'failureStage']
  const compact = s?.schemaVersion === 'devhub-native-reader-storage-account-v2'
  if (compact) keys.push('otherRowBytes', 'otherLayoutBytes')
  return exact(s, keys) && ['devhub-native-reader-storage-account-v1', 'devhub-native-reader-storage-account-v2'].includes(s.schemaVersion) && keys.filter(k => !['schemaVersion', 'failureStage'].includes(k)).every(k => uint(s[k])) &&
    s.recordLimitExclusive === 250000 && s.retainedLimitBytes === 67108864 && s.candidateLimit === 8192 && s.projectionLimitBytes === 16777216 && s.temporaryLimitBytes === 8388608 &&
    s.retainedBytes >= 4096 && s.retainedBytes <= s.retainedLimitBytes && s.projectionBytes <= s.projectionLimitBytes && s.temporaryBytes <= s.temporaryLimitBytes &&
    s.projectedRows <= s.candidateLimit && s.projectedRows === s.createProjectionCount + s.candidateProjectionCount && s.projectionBytes === 2048 * s.projectedRows &&
    s.afdRetainedCount <= 250000 && s.otherRetainedCount <= 250000 && s.createProjectionCount <= s.afdRetainedCount && s.candidateProjectionCount <= s.afdRetainedCount &&
    s.retainedBytes >= 4096 + 128 * s.afdRetainedCount + (compact ? s.otherRowBytes + s.otherLayoutBytes : 4096 * s.otherRetainedCount) && s.temporaryBytes >= 512 * s.projectedRows &&
    (!compact || (s.otherRowBytes >= 1024 * s.otherRetainedCount && s.otherLayoutBytes <= s.retainedBytes && (s.otherRetainedCount === 0 || (s.otherLayoutBytes >= 64 && s.temporaryBytes >= 16384)))) &&
    (s.failureStage === null || ['retention', 'candidate', 'projection', 'partition'].includes(s.failureStage))
}
export function boundedReaderDiagnosticsValid(r) {
  const names = ['construction', 'read', 'xml', 'properties', 'decode', 'recordDispose', 'readerDispose'], d = r?.diagnostics
  const newTime = r?.schemaVersion === 'combined-process-object-network-afd-bounded-read-v4', deadline = newTime ? 120000 : 40000, metricCap = newTime ? 150000 : 90000
  if (!['combined-process-object-network-afd-bounded-read-v3', 'combined-process-object-network-afd-bounded-read-v4'].includes(r?.schemaVersion) || !boundedStorageValid(r.storage) ||
    !exact(d, ['schemaVersion', 'firstFailure', 'eofObserved', 'deadlineExceeded', 'countLimitReached', 'timingValid', 'timingSaturated', 'stages']) || d.schemaVersion !== (newTime ? 'devhub-native-reader-diagnostics-bounded-v3' : 'devhub-native-reader-diagnostics-bounded-v2') || !exact(d.stages, names) ||
    !['eofObserved', 'deadlineExceeded', 'countLimitReached', 'timingValid', 'timingSaturated'].every(k => typeof d[k] === 'boolean') || !uint(r.count) || r.count > 250000 || !Number.isFinite(r.elapsedMs) || r.elapsedMs < 0 || !r.providerCounts) return false
  let total = 0
  for (const name of names) {
    const m = d.stages[name]
    if (!exact(m, ['calls', 'totalMs', 'maxMs']) || !uint(m.calls) || m.calls > 250000 || !['totalMs', 'maxMs'].every(k => Number.isFinite(m[k]) && m[k] >= 0 && m[k] <= metricCap) || m.maxMs > m.totalMs || (m.calls === 0 && (m.totalMs !== 0 || m.maxMs !== 0))) return false
    total += m.totalMs
  }
  const s = d.stages
  if (s.construction.calls !== 1 || s.readerDispose.calls > 1 || s.read.calls < r.count || s.read.calls > r.count + 1 || s.xml.calls > r.count || s.recordDispose.calls < r.count || s.recordDispose.calls > r.count + 1 || (d.eofObserved && s.read.calls !== r.count + 1) ||
    d.deadlineExceeded !== (r.elapsedMs >= deadline) || d.countLimitReached !== (r.count >= 250000) || (d.timingValid && !d.timingSaturated && total > r.elapsedMs + 0.001)) return false
  if (d.firstFailure !== null) {
    const allowed = { 'operation-failed': ['construction', 'read', 'dispatch', 'recordDispose', 'readerDispose'], 'record-rejected': ['xml', 'properties', 'decode', 'dispatch'], 'deadline-before-read': ['read'], 'deadline-after-read': ['read'], 'deadline-final-check': ['finalCheck'], 'count-limit': ['read'], 'stream-inconsistent': ['finalCheck'], 'storage-limit': ['retention', 'candidate', 'projection', 'partition'] }
    if (!exact(d.firstFailure, ['code', 'stage']) || !Object.hasOwn(allowed, d.firstFailure.code) || !allowed[d.firstFailure.code].includes(d.firstFailure.stage)) return false
  }
  if ((r.storage.failureStage !== null) !== (d.firstFailure?.code === 'storage-limit') || (r.storage.failureStage !== null && d.firstFailure.stage !== r.storage.failureStage)) return false
  return d.eofObserved && !d.deadlineExceeded && !d.countLimitReached && d.timingValid && !d.timingSaturated && d.firstFailure === null && r.storage.failureStage === null && s.readerDispose.calls === 1 && s.read.calls === r.count + 1 && s.xml.calls === r.count &&
    s.properties.calls === r.providerCounts.afd + r.providerCounts.processObject && s.decode.calls === r.providerCounts.process + r.providerCounts.network + r.providerCounts.afd + r.providerCounts.processObject && s.recordDispose.calls === r.count &&
    r.storage.afdRetainedCount === r.providerCounts.afd && r.storage.otherRetainedCount === r.providerCounts.process + r.providerCounts.network + r.providerCounts.processObject
}
