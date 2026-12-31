import { z } from 'zod'

// source: 02-spec §3 — F2 system monitor data model (Zod single source). New schema file holding
// the true-system-metrics, the extended sort columns, and the unified process VM scaffold. All new
// fields optional/defaulted so old snapshots parse; best-effort rate fields surface availability via
// `available`/`degraded` rather than fabricating zeros (R7-NO-DELETE / NO-EMOJI).

// source: 02-spec §3.4 — sort columns. Old columns preserved; new deep-field columns appended.
// Named ProcessSortColumn to stay distinct from the hand-typed SortColumn union in types-extended.ts.
export const processSortColumnSchema = z.enum([
  // existing (must stay)
  'name',
  'pid',
  'cpu',
  'memory',
  'port',
  'startTime',
  'status',
  'type',
  // new deep-field / metric columns
  'threads',
  'handles',
  'priority',
  'user',
  'startTimeReal',
  'disk',
  'network',
  'gpu'
])
export type ProcessSortColumn = z.infer<typeof processSortColumnSchema>

// source: 02-spec §3.3 — true system totals (display layer; metric source labelled, best-effort
// rate fields gated by `available` + `degraded`).
export const systemMetricsSourceSchema = z.enum(['systeminformation', 'windows-taskmgr', 'pdh', 'os', 'mixed'])
export type SystemMetricsSource = z.infer<typeof systemMetricsSourceSchema>

export const systemMetricsDegradedSchema = z.enum(['disk', 'network', 'gpu', 'perProcDiskNetGpu'])
export type SystemMetricsDegraded = z.infer<typeof systemMetricsDegradedSchema>

export const systemMetricsCpuSourceSchema = z.enum(['systeminformation', 'windows-taskmgr', 'pdh', 'os'])
export type SystemMetricsCpuSource = z.infer<typeof systemMetricsCpuSourceSchema>

export const systemMetricsCpuUnavailableReasonSchema = z.enum([
  'systeminformation-unavailable',
  'pdh-unavailable',
  'unsupported'
])
export type SystemMetricsCpuUnavailableReason = z.infer<typeof systemMetricsCpuUnavailableReasonSchema>

export const systemMetricsCpuSchema = z.object({
  totalPercent: z.number(),
  perCore: z.array(z.number()).default([]),
  coreCount: z.number().int().nonnegative(),
  uptimeSec: z.number().nonnegative(),
  // source: 0602/02-spec §5.2 — `totalPercent` stays a number for backward compatibility. The
  // availability/source fields distinguish a real 0% reading from an unavailable compatibility placeholder.
  available: z.boolean().default(true),
  source: systemMetricsCpuSourceSchema.optional(),
  unavailableReason: systemMetricsCpuUnavailableReasonSchema.optional()
}).strict()

export const systemMetricsMemSchema = z.object({
  totalBytes: z.number().nonnegative(),
  usedBytes: z.number().nonnegative(),
  availableBytes: z.number().nonnegative(),
  usedPercent: z.number(),
  cachedBytes: z.number().nonnegative().optional(),
  committedBytes: z.number().nonnegative().optional(),
  swapUsedBytes: z.number().nonnegative().optional()
}).strict()

export const systemMetricsDiskSchema = z.object({
  readRate: z.number().nonnegative().optional(),
  writeRate: z.number().nonnegative().optional(),
  activePercent: z.number().optional(),
  available: z.boolean().default(false)
}).strict()

export const systemMetricsNetworkSchema = z.object({
  rxRate: z.number().nonnegative().optional(),
  txRate: z.number().nonnegative().optional(),
  available: z.boolean().default(false)
}).strict()

export const systemMetricsGpuSchema = z.object({
  enginePercent: z.number().optional(),
  memUsedBytes: z.number().nonnegative().optional(),
  memTotalBytes: z.number().nonnegative().optional(),
  name: z.string().optional(),
  available: z.boolean().default(false)
}).strict()

export const systemMetricsSchema = z.object({
  ts: z.number(),                       // monotonic sample instant (MONOTONIC-CLOCK)
  cpu: systemMetricsCpuSchema,
  mem: systemMetricsMemSchema,
  disk: systemMetricsDiskSchema,
  network: systemMetricsNetworkSchema,
  gpu: systemMetricsGpuSchema,
  source: systemMetricsSourceSchema,
  degraded: z.array(systemMetricsDegradedSchema).default([])
}).strict()
export type SystemMetrics = z.infer<typeof systemMetricsSchema>

export const systemMetricsScopeSchema = z.enum(['summary', 'full'])
export type SystemMetricsScope = z.infer<typeof systemMetricsScopeSchema>

// source: 02-spec §4 — process:set-mode ('dev' default | 'all', gated by R9.F2.allProcessMode).
export const processScanModeSchema = z.enum(['dev', 'all'])
export type ProcessScanMode = z.infer<typeof processScanModeSchema>

export const processSetModeRequestSchema = z.object({
  mode: processScanModeSchema
}).strict()
export type ProcessSetModeRequest = z.infer<typeof processSetModeRequestSchema>

export const processScanModeFailureCodeSchema = z.enum([
  'E_FEATURE_DISABLED',
  'E_NOT_READY',
  'E_PERSIST_FAILED',
  'E_APPLY_FAILED',
  'E_SCAN_FAILED',
  'E_STALE_INTENT',
  'E_INVENTORY_STALE',
  'E_SET_MODE_FAILED'
])
export type ProcessScanModeFailureCode = z.infer<typeof processScanModeFailureCodeSchema>

/**
 * One honest cross-layer view of process-mode state. Persisted intent, scanner
 * mode, and the last published inventory deliberately remain separate.
 */
export const processScanModeStateSchema = z.object({
  requestedMode: processScanModeSchema,
  effectiveMode: processScanModeSchema,
  inventoryMode: processScanModeSchema,
  revision: z.number().int().nonnegative(),
  scanRevision: z.number().int().nonnegative(),
  pending: z.boolean(),
  pendingMode: processScanModeSchema.optional(),
  stale: z.boolean(),
  retryable: z.boolean(),
  code: processScanModeFailureCodeSchema.optional(),
  reason: z.string().min(1).max(500).optional()
}).strict()
export type ProcessScanModeState = z.infer<typeof processScanModeStateSchema>

export const processGenerationSchema = z.object({
  pid: z.number().int().positive().max(0xffffffff),
  processStartedAt: z.number().int().positive().max(Number.MAX_SAFE_INTEGER)
}).strict()
export type ProcessGeneration = z.infer<typeof processGenerationSchema>

// No request is null; a requested generation that is no longer live has a null target.
export const startupProcessActivationSchema = z.object({ target: processGenerationSchema.nullable() }).strict().nullable()
export type StartupProcessActivation = z.infer<typeof startupProcessActivationSchema>

export const processGenerationInventorySchema = z.array(processGenerationSchema).refine(
  rows => new Set(rows.map(row => row.pid)).size === rows.length,
  'Process generation inventory contains a duplicate PID'
)

export const processSetModeResultSchema = processScanModeStateSchema.extend({
  ok: z.boolean(),
  // Compatibility alias for callers that previously consumed only `mode`.
  mode: processScanModeSchema,
  rejected: z.boolean().default(false)
}).strict()
export type ProcessSetModeResult = z.infer<typeof processSetModeResultSchema>

// source: 02-spec §3.5 — ProcessUnifiedViewModel scaffold (Card/List shared VM; deep summary lazy).
// Old ProcessRelationship / ProcessDeepDetail kept (deprecated, not removed). Deep/rate fields optional.
export const processMeasurementAvailabilitySchema = z.object({ cpu: z.boolean(), memory: z.boolean() }).strict()
export type ProcessMeasurementAvailability = z.infer<typeof processMeasurementAvailabilitySchema>

export const processUnifiedViewModelSchema = z.object({
  pid: z.number().int(),
  ppid: z.number().int().optional(),
  parentName: z.string().optional(),
  name: z.string(),
  command: z.string().default(''),
  port: z.number().int().optional(),
  cpu: z.number().default(0),
  memory: z.number().default(0),
  measurementAvailability: processMeasurementAvailabilitySchema.optional(),
  status: z.string().default('unknown'),
  type: z.string().default('other'),
  workingDir: z.string().optional(),
  startTime: z.number().int().optional(),
  isDev: z.boolean().optional(),                              // dev-filter marker (all-mode highlight)
  // deep row fields (02-spec §3.1) — all optional, UI shows "unavailable" when absent
  threadCount: z.number().int().nonnegative().optional(),
  handleCount: z.number().int().nonnegative().optional(),
  priority: z.number().int().optional(),
  userName: z.string().optional(),
  startTimeReal: z.number().int().nonnegative().optional(),
  diskReadRate: z.number().nonnegative().optional(),
  diskWriteRate: z.number().nonnegative().optional(),
  netRate: z.number().nonnegative().optional(),
  gpuPercent: z.number().min(0).max(100).optional(),
  isSuspended: z.boolean().optional(),
  elevatedFieldsAvailable: z.boolean().optional(),
  deepLoaded: z.boolean().default(false)                     // whether lazy deep fields are populated
}).strict()
export type ProcessUnifiedViewModel = z.infer<typeof processUnifiedViewModelSchema>

export const processGetUnifiedRequestSchema = z.object({
  mode: processScanModeSchema.optional(),
  includeDeep: z.boolean().default(false)
}).strict()
export type ProcessGetUnifiedRequest = z.infer<typeof processGetUnifiedRequestSchema>

export const processGetUnifiedResultSchema = z.object({
  mode: processScanModeSchema,
  rows: z.array(processUnifiedViewModelSchema).default([]),
  scannedAt: z.number().int().nonnegative(),
  // source: 02-spec §3.3/§5.4 — per-proc rate families whose counters are unavailable (honest
  // "unavailable", never fabricated). Reuses the systemMetrics degraded enum. Default empty.
  degraded: z.array(systemMetricsDegradedSchema).default([])
}).strict()
export type ProcessGetUnifiedResult = z.infer<typeof processGetUnifiedResultSchema>

export const processLoadDeepRequestSchema = z.object({
  pids: z.array(z.number().int().positive().safe()).min(1).max(60)
    .refine(pids => new Set(pids).size === pids.length, 'PIDs must be unique')
}).strict()
export type ProcessLoadDeepRequest = z.infer<typeof processLoadDeepRequestSchema>

export const processProbeRequestSchema = z.object({
  pid: z.number().int().positive().safe(),
  processStartedAt: z.number().int().positive().safe().optional(),
  requestId: z.string().uuid().optional(),
  force: z.boolean().default(false)
}).strict()
export type ProcessProbeRequest = z.infer<typeof processProbeRequestSchema>

export const processProbeCancelRequestSchema = z.object({
  requestId: z.string().uuid()
}).strict()
export type ProcessProbeCancelRequest = z.infer<typeof processProbeCancelRequestSchema>

export const processLoadDeepResultSchema = z.object({
  rows: z.array(processUnifiedViewModelSchema).default([]),
  loadedAt: z.number().int().nonnegative(),
  // source: 02-spec §3.3/§5.4 — per-proc rate families whose counters are unavailable (honest
  // "unavailable", never fabricated). Reuses the systemMetrics degraded enum. Default empty.
  degraded: z.array(systemMetricsDegradedSchema).default([])
}).strict()
export type ProcessLoadDeepResult = z.infer<typeof processLoadDeepResultSchema>
