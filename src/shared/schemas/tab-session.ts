import { z } from 'zod'

import { terminalKindSchema, terminalLaunchTargetSchema } from './external-terminal'
import { profileIdSchema } from './profile'
import { aiToolTypeSchema } from './tool-detect'

// source: 05-spec §3 — F4 Tab persistence data model (Zod single source). New TabSession entity;
// drawerStore-style persist + hydrate + write-through. All fields optional/defaulted so old snapshots
// parse, keyed by tabSessionVersion migration (R7-NO-DELETE / NO-EMOJI).

// source: 05-spec §3 / §5.4 — per-tab danger opt-in (first gate); only enters argv after L1 unlock.
export const tabDangerFlagsSchema = z.object({
  skipPermissions: z.boolean().default(false), // claude --dangerously-skip-permissions
  yolo: z.boolean().default(false),            // gemini --yolo; antigravity compatibility bit
  fullAccess: z.boolean().default(false)       // codex --dangerously-bypass-approvals-and-sandbox
}).default({ skipPermissions: false, yolo: false, fullAccess: false })
export type TabDangerFlags = z.infer<typeof tabDangerFlagsSchema>

export const tabSessionStatusSchema = z
  .enum(['saved', 'launching', 'running', 'exited', 'failed', 'unknown'])
  .default('saved')
export type TabSessionStatus = z.infer<typeof tabSessionStatusSchema>

export const tabSessionSchema = z.object({
  id: z.string().uuid(),
  label: z.string().min(1).max(120),                          // default from toolType + cwd basename
  toolType: aiToolTypeSchema,
  profileId: profileIdSchema.optional(),                      // references profileSchema.id; absent = bare launch
  cwd: z.string().min(1),
  terminalKind: terminalKindSchema,
  // Persisted legacy rows predate launchTarget and were always external-terminal.
  // New capture flows set managed-workspace explicitly; keeping this default external
  // prevents an upgrade from silently changing how an existing saved Tab relaunches.
  launchTarget: terminalLaunchTargetSchema.default('external-terminal'),
  dangerFlags: tabDangerFlagsSchema,
  envSnapshot: z.record(z.string(), z.string()).default({}),  // SAFE_ENV_KEYS-filtered; sensitive keys via safeStorage envelope
  extraArgs: z.array(z.string()).default([]),                 // validated by external-terminal argv allowlist
  lastLaunchedAt: z.number().int().nonnegative().optional(),  // epoch ms, display only (timing uses monotonic clock)
  status: tabSessionStatusSchema,
  groupId: z.string().uuid().optional(),
  sortIndex: z.number().int().nonnegative().default(0),
  stableKey: z.string(),                                      // hash(toolType + cwd + commandHash), NOT pid
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative()
}).strict()
export type TabSession = z.infer<typeof tabSessionSchema>

export const tabGroupSchema = z.object({
  id: z.string().uuid(),
  name: z.string().min(1).max(120),
  tabIds: z.array(z.string().uuid()).default([]),
  sortIndex: z.number().int().nonnegative().default(0),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative()
}).strict()
export type TabGroup = z.infer<typeof tabGroupSchema>

export const tabGroupDeleteRequestSchema = z.object({
  id: z.string().uuid()
}).strict()
export type TabGroupDeleteRequest = z.infer<typeof tabGroupDeleteRequestSchema>

// source: 05-spec §3 / §5.3 — batch relaunch request; batch requires confirmedBy (+ L1 unlock when danger).
export const tabBatchRelaunchRequestSchema = z.object({
  tabIds: z.array(z.string().uuid()).min(1),
  groupId: z.string().uuid().optional(),
  concurrency: z.number().int().min(1).max(8).default(4),    // PROCESS_BATCH_LIMITS.PARALLEL = 4
  reattachIfRunning: z.boolean().default(true),             // stable-key hit skips spawn
  confirmedBy: z.string()
}).strict()
export type TabBatchRelaunchRequest = z.infer<typeof tabBatchRelaunchRequestSchema>

export const tabRelaunchOutcomeSchema = z.enum(['launched', 'reattached', 'failed', 'skipped-locked'])
export type TabRelaunchOutcome = z.infer<typeof tabRelaunchOutcomeSchema>

export const tabBatchRelaunchResultItemSchema = z.object({
  tabId: z.string().uuid(),
  outcome: tabRelaunchOutcomeSchema,
  // Attachable ConsoleBridge pid when launch produced one. wt launches may only have terminalPid.
  pid: z.number().int().positive().optional(),
  terminalPid: z.number().int().positive().optional(),
  managedSessionId: z.string().uuid().optional(),
  degradedDanger: z.boolean().default(false), // danger downgraded due to L1 lock
  error: z.string().optional()
}).strict()
export type TabBatchRelaunchResultItem = z.infer<typeof tabBatchRelaunchResultItemSchema>

export const tabBatchRelaunchResultSchema = z.object({
  total: z.number().int().nonnegative(),
  launched: z.number().int().nonnegative(),
  reattached: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  items: z.array(tabBatchRelaunchResultItemSchema).default([])
}).strict()
export type TabBatchRelaunchResult = z.infer<typeof tabBatchRelaunchResultSchema>

// source: 05-spec §4 — IPC request schemas (namespace 'tab'). tab:get/delete/reorder/group-upsert/
// capture-current/relaunch take these; tab:upsert/group-upsert take the entity schema directly.
export const tabGetRequestSchema = z.object({ id: z.string().uuid() }).strict()
export type TabGetRequest = z.infer<typeof tabGetRequestSchema>

export const tabDeleteRequestSchema = z.object({ id: z.string().uuid() }).strict()
export type TabDeleteRequest = z.infer<typeof tabDeleteRequestSchema>

export const tabReorderRequestSchema = z.object({
  order: z.array(z.object({
    id: z.string().uuid(),
    sortIndex: z.number().int().nonnegative()
  })).min(1)
}).strict()
export type TabReorderRequest = z.infer<typeof tabReorderRequestSchema>

// source: 05-spec §5.1 — capture-current input (snapshot a running AI instance into a TabSession).
export const tabCaptureCurrentRequestSchema = z.object({
  toolType: aiToolTypeSchema,
  cwd: z.string().min(1),
  command: z.string().optional(),
  launchArgs: z.array(z.string()).default([]),
  terminalKind: terminalKindSchema.optional(),
  launchTarget: terminalLaunchTargetSchema.default('managed-workspace'),
  profileId: profileIdSchema.optional(),
  extraArgs: z.array(z.string()).default([]),
  label: z.string().min(1).max(120).optional()
}).strict()
export type TabCaptureCurrentRequest = z.infer<typeof tabCaptureCurrentRequestSchema>

// source: 05-spec §4 / §5.3 — single relaunch (confirmedBy required when the tab requests danger).
export const tabRelaunchRequestSchema = z.object({
  id: z.string().uuid(),
  reattachIfRunning: z.boolean().default(true),
  confirmedBy: z.string()
}).strict()
export type TabRelaunchRequest = z.infer<typeof tabRelaunchRequestSchema>

// source: 05-spec §5.3 / §4 — pre-execution estimate the confirm dialog shows ("N terminals, D danger").
export const tabBatchEstimateSchema = z.object({
  launchCount: z.number().int().nonnegative(),
  dangerCount: z.number().int().nonnegative()
}).strict()
export type TabBatchEstimate = z.infer<typeof tabBatchEstimateSchema>

// source: 05-spec §5.3 — per-item batch progress event (main->renderer stream, csv:session-event-stream
// analogue). UI shows "k / N revived" live.
export const tabBatchProgressEventSchema = z.object({
  batchId: z.string().uuid(),
  tabId: z.string().uuid(),
  outcome: tabRelaunchOutcomeSchema,
  pid: z.number().int().positive().optional(),
  terminalPid: z.number().int().positive().optional(),
  managedSessionId: z.string().uuid().optional(),
  index: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
  degradedDanger: z.boolean().default(false),
  error: z.string().optional()
}).strict()
export type TabBatchProgressEvent = z.infer<typeof tabBatchProgressEventSchema>

// source: 05-spec §5.5 — recoverable-sessions query (crash recovery). Sessions left in launching|running
// after a dirty (unclean) exit are offered for batch re-launch.
export const tabRecoverableResponseSchema = z.object({
  dirty: z.boolean().default(false),
  sessions: z.array(tabSessionSchema).default([])
}).strict()
export type TabRecoverableResponse = z.infer<typeof tabRecoverableResponseSchema>
