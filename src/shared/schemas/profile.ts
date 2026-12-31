import { z } from 'zod'

import { terminalKindSchema, terminalLaunchTargetSchema } from './external-terminal'
import { aiToolTypeSchema } from './tool-detect'

// source: 04-spec §3 — F3 Profile data model (Zod single source). Ported from cc-launcher model but
// activation is launch-time injection (env + flags + CLAUDE_CONFIG_DIR), never a global config rewrite.
// NO-API-KEY-UI: no apiKey/token fields anywhere. All fields optional/defaulted so old snapshots parse
// (R7-NO-DELETE / NO-EMOJI). targetCli reuses the AIToolType enum.

// source: 04-spec §3.6 + OWASP Secrets Management guidance — Profile envOverrides are for
// non-secret launch switches only. API keys, tokens, passwords, credentials, and cloud access keys must
// be supplied by the tool's account login/config directory/OS secret manager, not persisted in DevHub
// profile rows. Old persisted snapshots still parse for recovery, but write/launch boundaries reject.
const PROFILE_FORBIDDEN_ENV_KEY_PATTERN = /(?:api[-_]?key|token|secret|password|credential|authorization)/i

const PROFILE_FORBIDDEN_ENV_KEY_NAMES = new Set([
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
  'AWS_SESSION_TOKEN',
  'AWS_SECURITY_TOKEN',
  'GOOGLE_APPLICATION_CREDENTIALS',
  'AZURE_CLIENT_SECRET'
])

export const PROFILE_FORBIDDEN_ENV_ERROR_CODE = 'E_PROFILE_ENV_SECRET_FORBIDDEN'

export function isProfileForbiddenEnvKey(key: string): boolean {
  const normalized = key.trim().toUpperCase()
  if (normalized.length === 0) return false
  return PROFILE_FORBIDDEN_ENV_KEY_PATTERN.test(normalized) || PROFILE_FORBIDDEN_ENV_KEY_NAMES.has(normalized)
}

export function getProfileForbiddenEnvKeys(envOverrides: Record<string, string> | undefined): string[] {
  const seen = new Set<string>()
  for (const key of Object.keys(envOverrides ?? {})) {
    const trimmed = key.trim()
    if (trimmed.length === 0 || !isProfileForbiddenEnvKey(trimmed)) continue
    seen.add(trimmed)
  }
  return [...seen].sort((left, right) => left.localeCompare(right))
}

// source: 04-spec §3.1 — per-profile danger opt-in (first gate). Mapped to per-CLI argv only after
// the L1-unlock second gate (see 04-spec §5.4).
export const profileDangerSchema = z.object({
  skipPermissions: z.boolean().optional(), // claude: --dangerously-skip-permissions
  yolo: z.boolean().optional(),            // gemini: --yolo; antigravity legacy bit -> --dangerously-skip-permissions
  fullAccess: z.boolean().optional()       // codex: --dangerously-bypass-approvals-and-sandbox
}).default({})
export type ProfileDanger = z.infer<typeof profileDangerSchema>

// source: 04-spec §3.3 — provider/auth reference. authMode is inferred (not stored). No key fields.
export const providerRefSchema = z.object({
  id: z.string(),
  providerType: z.string().optional(), // e.g. 'anthropic' | 'bedrock' | 'codex_oauth' | 'github_copilot'
  baseUrl: z.string().optional()       // only used to infer authMode, never stored as a key
}).strict()
export type ProviderRef = z.infer<typeof providerRefSchema>

export const profileWorkdirPolicySchema = z.enum(['per-launch-prompt', 'fixed', 'sandbox'])
export type ProfileWorkdirPolicy = z.infer<typeof profileWorkdirPolicySchema>

// source: 04-spec §3.1 — core Profile. All fields optional/defaulted for backward compatibility.
export const profileIdSchema = z.string().min(1).max(160)
export type ProfileId = z.infer<typeof profileIdSchema>

export const profileSchema = z.object({
  id: profileIdSchema.optional(),                             // `${cli}-${shortUuid}`
  targetCli: aiToolTypeSchema.optional(),
  name: z.string().min(1).optional(),
  description: z.string().optional(),
  icon: z.string().default('Sparkles'),                       // lucide icon NAME, never emoji
  iconColor: z.string().default('#3b82f6'),
  providerRef: providerRefSchema.optional(),
  configDir: z.string().optional(),                           // independent config dir (CLAUDE_CONFIG_DIR target)
  envOverrides: z.record(z.string(), z.string()).default({}), // launch-time injected env
  cliFlags: z.array(z.string()).default([]),                  // non-danger flags only
  workdirPolicy: profileWorkdirPolicySchema.default('per-launch-prompt'),
  fixedWorkdir: z.string().optional(),
  // Persisted legacy Profiles launched an external terminal. New Profile UI writes
  // managed-workspace explicitly, while this migration default preserves old behavior.
  launchTarget: terminalLaunchTargetSchema.default('external-terminal'),
  danger: profileDangerSchema,
  mcpIds: z.array(z.string()).default([]),                    // declarative references (M:N)
  skillIds: z.array(z.string()).default([]),                  // declarative references (M:N)
  sortIndex: z.number().int().default(0),
  isBuiltin: z.boolean().default(false),
  createdAt: z.number().int().nonnegative().optional(),       // epoch ms
  updatedAt: z.number().int().nonnegative().optional()        // epoch ms
}).strict()
export type Profile = z.infer<typeof profileSchema>

// source: 04-spec §3.2 — M:N join references (global rows; profile references id subset).
export const profileMcpRefSchema = z.object({
  profileId: z.string(),
  targetCli: aiToolTypeSchema,
  mcpId: z.string(),
  sortIndex: z.number().int().default(0)
}).strict()
export type ProfileMcpRef = z.infer<typeof profileMcpRefSchema>

export const profileSkillRefSchema = z.object({
  profileId: z.string(),
  targetCli: aiToolTypeSchema,
  skillId: z.string(),
  sortIndex: z.number().int().default(0),
  // source: 04-spec §5.7 — three-level override (user > project > builtin); resolution only, no write.
  resolvedLayer: z.enum(['user', 'project', 'builtin']).optional()
}).strict()
export type ProfileSkillRef = z.infer<typeof profileSkillRefSchema>

// source: 04-spec §3.4 — cli last-used memory only; NO global active rewrite, no transitioning state.
export const cliStateSchema = z.object({
  targetCli: aiToolTypeSchema,
  lastUsedProfileId: z.string().optional(),
  lastUsedAt: z.number().int().nonnegative().optional()
}).strict()
export type CliState = z.infer<typeof cliStateSchema>

// source: 04-spec §3.5 — launch plan produced by ProfileService, mapped onto external-terminal launchSpec.
export const profileLaunchPlanSchema = z.object({
  profileId: z.string(),
  targetCli: aiToolTypeSchema,
  bin: z.string(),
  args: z.array(z.string()).default([]),
  cwd: z.string(),
  env: z.record(z.string(), z.string()).default({}),
  configDir: z.string().optional(),
  terminalKind: terminalKindSchema,
  dangerApplied: profileDangerSchema,    // danger that actually enters argv (after double-gate)
  dangerRequested: profileDangerSchema,  // danger requested by the profile (first gate)
  downgraded: z.boolean().default(false) // true when L1 locked forced a downgrade
}).strict()
export type ProfileLaunchPlan = z.infer<typeof profileLaunchPlanSchema>

export const profileAuthModeSchema = z.enum(['api-key', 'account-oauth', 'unknown'])
export type ProfileAuthMode = z.infer<typeof profileAuthModeSchema>

// source: 04-spec §4 — IPC request schemas (namespace 'profile'). All launch/safety-summary inputs
// carry the chosen workdir + terminal; danger launches additionally carry confirmedBy (double gate).
export const profileListRequestSchema = z.object({
  targetCli: aiToolTypeSchema.optional()
}).strict()
export type ProfileListRequest = z.infer<typeof profileListRequestSchema>

export const profileGetRequestSchema = z.object({
  id: z.string().min(1)
}).strict()
export type ProfileGetRequest = z.infer<typeof profileGetRequestSchema>

export const profileDeleteRequestSchema = z.object({
  id: z.string().min(1),
  confirmedBy: z.string().min(3)
}).strict()
export type ProfileDeleteRequest = z.infer<typeof profileDeleteRequestSchema>

export const profileDeleteResultSchema = z.object({
  deleted: z.boolean(),
  reason: z.enum(['not-found', 'builtin', 'last-deletable']).optional()
}).strict()
export type ProfileDeleteResult = z.infer<typeof profileDeleteResultSchema>

export const profileActivateRequestSchema = z.object({
  id: z.string().min(1)
}).strict()
export type ProfileActivateRequest = z.infer<typeof profileActivateRequestSchema>

export const profileGetActiveRequestSchema = z.object({
  targetCli: aiToolTypeSchema
}).strict()
export type ProfileGetActiveRequest = z.infer<typeof profileGetActiveRequestSchema>

// source: 04-spec §4 — launch + safety-summary input (chosen workdir + terminal + optional confirmedBy).
export const profileLaunchRequestSchema = z.object({
  id: z.string().min(1),
  chosenWorkdir: z.string().optional(),
  terminalKind: terminalKindSchema.optional(),
  launchTarget: terminalLaunchTargetSchema.optional(),
  title: z.string().optional(),
  confirmedBy: z.string().optional() // required by service when danger is requested
}).strict()
export type ProfileLaunchRequest = z.infer<typeof profileLaunchRequestSchema>

export const profileSafetySummaryRequestSchema = profileLaunchRequestSchema
export type ProfileSafetySummaryRequest = z.infer<typeof profileSafetySummaryRequestSchema>

// source: 04-spec §5.4 — L1 unlock request (time-boxed; explicit user consent via confirmedBy).
export const profileL1UnlockRequestSchema = z.object({
  ttlMs: z.number().int().min(60_000).max(86_400_000).optional(),
  confirmedBy: z.string().min(3)
}).strict()
export type ProfileL1UnlockRequest = z.infer<typeof profileL1UnlockRequestSchema>

export const profileL1StatusSchema = z.object({
  unlocked: z.boolean(),
  remainingMs: z.number().int().nonnegative().optional()
}).strict()
export type ProfileL1Status = z.infer<typeof profileL1StatusSchema>

// source: 04-spec §4 — profile:changed stream payload (renderer store invalidates + refetches).
export const profileChangedEventSchema = z.object({
  targetCli: aiToolTypeSchema.optional(),
  profileId: z.string().optional(),
  kind: z.enum(['created', 'updated', 'deleted', 'activated'])
}).strict()
export type ProfileChangedEvent = z.infer<typeof profileChangedEventSchema>

// source: 04-spec §3.5 / §5.5 — read-only dry-run preview (no spawn). globalConfigUntouched is a
// machine-assertable constant: this spec never mutates global config (ASSERT_PROFILE_NO_GLOBAL_MUTATION).
export const profileSafetySummarySchema = z.object({
  profileId: z.string(),
  targetCli: aiToolTypeSchema,
  workdir: z.string(),
  workdirPolicy: z.string(),
  launchTarget: terminalLaunchTargetSchema,
  flags: z.array(z.string()).default([]),
  envKeys: z.array(z.string()).default([]), // KEY only, never value (avoid leaking)
  configDir: z.string().optional(),
  authMode: profileAuthModeSchema,
  mcpCount: z.number().int().nonnegative(),
  skillCount: z.number().int().nonnegative(),
  danger: z.object({
    requested: profileDangerSchema,
    willApply: profileDangerSchema,
    l1Unlocked: z.boolean(),
    downgraded: z.boolean()
  }),
  globalConfigUntouched: z.literal(true)
}).strict()
export type ProfileSafetySummary = z.infer<typeof profileSafetySummarySchema>
