import { z } from 'zod'

export const environmentUpdatePreferencesSchema = z.object({
  automatic: z.boolean().default(false),
  consentedAt: z.number().int().nonnegative().nullable().default(null),
  lastCheckedAt: z.number().int().nonnegative().nullable().default(null)
}).strict()
export type EnvironmentUpdatePreferences = z.infer<typeof environmentUpdatePreferencesSchema>

export const updateReasonSchema = z.enum([
  'network-disabled', 'metadata-consent-required', 'missing', 'disabled', 'unknown-source',
  'parse-error', 'scope-unverified', 'shadowed', 'linked-asset', 'local-modified',
  'external-update-required', 'native-resolver-required', 'private-source-unapproved',
  'offline', 'timeout', 'cancelled', 'limit-exceeded', 'redirect-rejected', 'integrity-error',
  'path-rejected', 'unsupported-transport', 'wrapper-unsupported', 'auth-required',
  'protocol-error', 'protocol-version-unsupported', 'rpc-error', 'correlation-error',
  'candidate-check-required', 'permission-required', 'revision-conflict', 'file-locked',
  'recovery-pending', 'host-check-pending', 'active-session-reconnect-pending',
  'incompatible', 'source-changed', 'disposed', 'busy', 'io-error'
])
export type UpdateReason = z.infer<typeof updateReasonSchema>
const boundedText = z.string().max(2048)
export const updateCheckSchema = z.object({
  status: z.enum(['pending', 'passed', 'failed', 'partial', 'not-applicable', 'empty']),
  reason: updateReasonSchema.nullable(),
  checkedAt: z.number().int().nonnegative().nullable(),
  details: z.array(boundedText).max(64)
}).strict()
export type UpdateCheck = z.infer<typeof updateCheckSchema>
export const updateSourceSchema = z.object({
  kind: z.enum(['npm', 'python', 'git', 'release', 'local', 'remote', 'plugin', 'other', 'unknown']),
  identity: boundedText.nullable(),
  origin: boundedText.nullable(),
  private: z.boolean(),
  updateMode: z.enum(['managed', 'external', 'diagnostic']),
  reason: updateReasonSchema.nullable()
}).strict()
export type UpdateSource = z.infer<typeof updateSourceSchema>
export const updateVersionsSchema = z.object({
  declared: boundedText.nullable(),
  locked: boundedText.nullable(),
  installed: boundedText.nullable(),
  upstream: boundedText.nullable(),
  wanted: boundedText.nullable(),
  checkedAt: z.number().int().nonnegative().nullable(),
  status: z.enum(['unchecked', 'current', 'update-available', 'unknown', 'disabled', 'failed']),
  reason: updateReasonSchema.nullable()
}).strict()
export const environmentUpdateTargetSchema = z.object({
  id: z.string().min(1).max(128), revision: z.string().min(1).max(128),
  name: boundedText,
  kind: z.enum(['mcp', 'skill', 'plugin', 'prompt', 'library', 'project', 'config']),
  host: z.enum(['codex', 'claude', 'gemini', 'project', 'devhub']),
  scope: z.enum(['user', 'project', 'managed', 'plugin', 'legacy', 'profile']),
  configPath: boundedText.nullable(), entryLocator: boundedText,
  assetPath: boundedText.nullable(), canonicalAssetId: boundedText.nullable(),
  linked: z.boolean(), enabled: z.enum(['enabled', 'disabled', 'unknown']),
  effective: z.enum(['possible', 'shadowed', 'unknown']),
  availability: z.enum(['available', 'missing', 'partial', 'unavailable']),
  reason: updateReasonSchema.nullable(),
  transport: z.enum(['stdio', 'http', 'sse', 'ws', 'unknown']).nullable(),
  ecosystem: boundedText.nullable(), source: updateSourceSchema, versions: updateVersionsSchema,
  discovery: updateCheckSchema, hostCheck: updateCheckSchema, activeSession: updateCheckSchema
}).strict()
export type EnvironmentUpdateTarget = z.infer<typeof environmentUpdateTargetSchema>

export const environmentUpdatePlanSchema = z.object({
  id: z.string().uuid(), targetId: z.string(), revision: z.string(),
  version: boundedText.nullable(), source: updateSourceSchema,
  mode: z.enum(['npm-mcp', 'git-skill', 'npm-project', 'remote-probe', 'external']),
  candidatePath: boundedText.nullable(),
  download: z.array(boundedText).max(16), execution: z.array(boundedText).max(32),
  activation: z.array(boundedText).max(32),
  checks: z.array(z.object({ id: z.string().max(128), title: boundedText }).strict()).max(64),
  reason: updateReasonSchema.nullable(), createdAt: z.number().int().nonnegative()
}).strict()
export type EnvironmentUpdatePlan = z.infer<typeof environmentUpdatePlanSchema>

export const environmentUpdateOperationSchema = z.object({
  id: z.string().uuid(), planId: z.string().uuid(), targetId: z.string(), title: boundedText,
  phase: z.enum(['preparing', 'candidate-ready', 'checking', 'checked', 'activation-pending',
    'activating', 'activated', 'host-verified', 'failed', 'cancelled', 'conflict', 'recovery-pending', 'restored']),
  reason: updateReasonSchema.nullable(), startedAt: z.number().int().nonnegative(),
  finishedAt: z.number().int().nonnegative().nullable(),
  download: updateCheckSchema, candidate: updateCheckSchema, activation: updateCheckSchema,
  hostCheck: updateCheckSchema, activeSession: updateCheckSchema,
  changes: z.array(z.object({ path: boundedText, beforeHash: z.string().nullable(), afterHash: z.string().nullable() }).strict()).max(64)
}).strict()
export type EnvironmentUpdateOperation = z.infer<typeof environmentUpdateOperationSchema>
export const environmentUpdateSnapshotSchema = z.object({
  revision: z.number().int().nonnegative(), scannedAt: z.number().int().nonnegative().nullable(),
  preferences: environmentUpdatePreferencesSchema,
  metadataRunning: z.boolean(),
  targets: z.array(environmentUpdateTargetSchema).max(10000),
  operations: z.array(environmentUpdateOperationSchema).max(64),
  warnings: z.array(updateReasonSchema).max(64)
}).strict()
export type EnvironmentUpdateSnapshot = z.infer<typeof environmentUpdateSnapshotSchema>

export const updateTargetRequestSchema = z.object({ targetId: z.string().min(1).max(128), revision: z.string().min(1).max(128) }).strict()
export const updateCheckRequestSchema = z.object({ consentMetadataOnly: z.literal(true), targetIds: z.array(z.string().min(1).max(128)).max(10000).optional() }).strict()
export const updateAutomaticRequestSchema = z.object({ enabled: z.boolean(), confirmMetadataOnly: z.boolean().default(false) }).strict()
export const updatePrepareRequestSchema = z.object({ planId: z.string().uuid(), allowDownload: z.literal(true) }).strict()
export const updateVerifyRequestSchema = z.object({ planId: z.string().uuid(), allowExecute: z.literal(true), checkIds: z.array(z.string().max(128)).max(16).default([]) }).strict()
export const updateActivateRequestSchema = z.object({ planId: z.string().uuid(), confirm: z.literal(true) }).strict()
export const updateRecheckRequestSchema = updateTargetRequestSchema.extend({ allowExecute: z.boolean().default(false), checkIds: z.array(z.string().max(128)).max(16).default([]) }).strict()
export const updateCancelRequestSchema = z.object({ operationId: z.union([z.string().uuid(), z.literal('metadata')]) }).strict()
export const updateRecoverRequestSchema = z.object({ operationId: z.string().uuid(), confirm: z.literal(true) }).strict()

export const ENVIRONMENT_UPDATE_CHANNELS = {
  inventory: 'environment-update:inventory', check: 'environment-update:check',
  setAutomatic: 'environment-update:set-automatic', plan: 'environment-update:plan',
  prepare: 'environment-update:prepare', verify: 'environment-update:verify',
  activate: 'environment-update:activate', recheck: 'environment-update:recheck',
  cancel: 'environment-update:cancel', recover: 'environment-update:recover'
} as const
export interface EnvironmentUpdateApi {
  inventory(): Promise<EnvironmentUpdateSnapshot>
  check(request: z.input<typeof updateCheckRequestSchema>): Promise<EnvironmentUpdateSnapshot>
  setAutomatic(request: z.input<typeof updateAutomaticRequestSchema>): Promise<EnvironmentUpdateSnapshot>
  plan(request: z.input<typeof updateTargetRequestSchema>): Promise<EnvironmentUpdatePlan>
  prepare(request: z.input<typeof updatePrepareRequestSchema>): Promise<EnvironmentUpdateOperation>
  verify(request: z.input<typeof updateVerifyRequestSchema>): Promise<EnvironmentUpdateOperation>
  activate(request: z.input<typeof updateActivateRequestSchema>): Promise<EnvironmentUpdateOperation>
  recheck(request: z.input<typeof updateRecheckRequestSchema>): Promise<EnvironmentUpdateSnapshot>
  cancel(request: z.input<typeof updateCancelRequestSchema>): Promise<EnvironmentUpdateSnapshot>
  recover(request: z.input<typeof updateRecoverRequestSchema>): Promise<EnvironmentUpdateSnapshot>
}
