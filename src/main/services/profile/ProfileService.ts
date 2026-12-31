import { existsSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  cliStateSchema,
  getProfileForbiddenEnvKeys,
  PROFILE_FORBIDDEN_ENV_ERROR_CODE,
  profileLaunchPlanSchema,
  profileSafetySummarySchema,
  profileSchema,
  type CliState,
  type Profile,
  type ProfileAuthMode,
  type ProfileDanger,
  type ProfileLaunchPlan,
  type ProfileMcpRef,
  type ProfileSafetySummary,
  type ProfileSkillRef,
  type ProviderRef
} from '@shared/schemas/profile'
import type { AiToolTypeValue } from '@shared/schemas/tool-detect'
import type { TerminalLaunchTarget } from '@shared/schemas/external-terminal'
import type { safeStorage } from 'electron'
import { SAFE_ENV_KEYS, isDangerFlag } from '../launcher/terminalCommand'
import { resolveAiToolLaunchDefaults } from '../launcher/aiToolLaunch'
import { decryptProfileEnvOverrides, type ProfileStore } from './ProfileStore'

// source: 04-spec §5 — Profile service. THE BACKBONE: a Profile takes effect ONLY through launch-time
// injection (env incl CLAUDE_CONFIG_DIR + CLI flags + cwd) of the spawned child terminal process. It
// NEVER rewrites the user's global ~/.claude/settings.json (opposite of cc-switch). activate = set
// cli_state.lastUsedProfileId only. Danger flags are double-gated (per-profile opt-in AND L1 unlock AND
// confirmedBy). NO-API-KEY-UI: inferAuthMode reads config-dir SHAPE only, never key values.

export type DangerKind = 'claude' | 'codex' | 'gemini' | 'antigravity'

// Per-CLI configDir env adapter (04-spec §5.1 risk row): Claude=CLAUDE_CONFIG_DIR, Codex=CODEX_HOME.
const CONFIG_DIR_ENV_KEY: Partial<Record<AiToolTypeValue, string>> = {
  'claude-code': 'CLAUDE_CONFIG_DIR',
  codex: 'CODEX_HOME'
}

// Default config-dir per CLI when a profile leaves configDir empty (used for authMode inference display).
function defaultConfigDir(targetCli: AiToolTypeValue): string | undefined {
  if (targetCli === 'claude-code') return join(homedir(), '.claude')
  if (targetCli === 'codex') return join(homedir(), '.codex')
  return undefined
}

// Danger flag <-> CLI mapping (04-spec §5.4). Only one danger flag per CLI; entered via the trusted
// double-gated path, never from cliFlags (argv allowlist in ExternalTerminalLauncher rejects those).
const DANGER_FLAG: Record<DangerKind, string> = {
  claude: '--dangerously-skip-permissions',
  codex: '--dangerously-bypass-approvals-and-sandbox',
  gemini: '--yolo',
  antigravity: '--dangerously-skip-permissions'
}

// source: 04-spec §5.4 — minimal L1 unlock state passed into buildLaunchPlan. The danger second gate.
export interface L1State {
  unlocked: boolean
}

export interface BuildLaunchPlanInput {
  profile: Profile
  chosenWorkdir?: string
  l1State: L1State
  confirmedBy?: string
  terminalKind?: ProfileLaunchPlan['terminalKind']
  launchTarget?: TerminalLaunchTarget
}

// source: 04-spec §5.4 / §5.6 — minimal L1 unlock store (default LOCKED, monotonic-clock time-box).
// Reused for both the danger second gate and any future sensitive launch. Additive, no parallel bypass.
export interface ProfileL1UnlockStoreOptions {
  // Monotonic clock (MONOTONIC-CLOCK, never Date.now() for timing). Defaults to performance.now()-style.
  monotonicNow?: () => number
}

export class ProfileL1UnlockStore {
  private unlockedUntilMonotonic = 0
  private readonly monotonicNow: () => number

  constructor(options: ProfileL1UnlockStoreOptions = {}) {
    this.monotonicNow = options.monotonicNow ?? (() => performance.now())
  }

  // Unlock for a bounded window after explicit user consent (confirmedBy). Default 30 minutes.
  unlock(ttlMs = 30 * 60_000): { unlockedUntilMonotonic: number } {
    const ttl = Math.max(60_000, Math.min(ttlMs, 24 * 60 * 60_000))
    this.unlockedUntilMonotonic = this.monotonicNow() + ttl
    return { unlockedUntilMonotonic: this.unlockedUntilMonotonic }
  }

  lock(): void {
    this.unlockedUntilMonotonic = 0
  }

  isUnlocked(): boolean {
    return this.monotonicNow() < this.unlockedUntilMonotonic
  }

  state(): L1State {
    return { unlocked: this.isUnlocked() }
  }
}

export interface ProfileServiceOptions {
  store: ProfileStore
  // Injectable for tests: base process.env to filter through SAFE_ENV_KEYS.
  processEnv?: NodeJS.ProcessEnv
  now?: () => number
  // Injectable existence check (config-dir SHAPE inference reads only existence, never key values).
  fileExists?: (path: string) => boolean
  // Root for sandbox workdirs (~/devhub-profiles/<id>/). Injectable for tests.
  sandboxRoot?: string
  // Three-level skill override roots (user > project > builtin), for §5.7 resolution display.
  skillUserRoot?: string
  skillProjectRoot?: string
  skillBuiltinRoot?: string
  // source: legacy compatibility — old profile rows may contain safeStorage-enveloped envOverrides. New
  // writes reject secret-like keys, but launch still decrypts allowed legacy envelope leaves rather than
  // leaking the envelope string.
  safeStorageBridge?: Pick<typeof safeStorage, 'decryptString' | 'isEncryptionAvailable'>
}

export class ProfileService {
  private readonly store: ProfileStore
  private readonly processEnv: NodeJS.ProcessEnv
  private readonly now: () => number
  private readonly fileExists: (path: string) => boolean
  private readonly sandboxRoot: string
  private readonly safeStorageBridge?: Pick<typeof safeStorage, 'decryptString' | 'isEncryptionAvailable'>

  constructor(private readonly options: ProfileServiceOptions) {
    this.store = options.store
    this.processEnv = options.processEnv ?? process.env
    this.now = options.now ?? (() => Date.now())
    this.fileExists = options.fileExists ?? existsSync
    this.sandboxRoot = options.sandboxRoot ?? join(homedir(), 'devhub-profiles')
    this.safeStorageBridge = options.safeStorageBridge
  }

  // --- CRUD ---

  list(targetCli?: AiToolTypeValue): Profile[] {
    return this.store.listProfiles(targetCli).map(profile => this.hydrate(profile))
  }

  get(id: string): Profile | null {
    const profile = this.store.getProfile(id)
    return profile ? this.hydrate(profile) : null
  }

  create(input: unknown): Profile {
    const draft = profileSchema.parse(input)
    this.assertNoForbiddenEnvOverrides(draft.envOverrides)
    const targetCli = draft.targetCli
    if (!targetCli) throw Object.assign(new Error('E_VALIDATION:targetCli is required'), { code: 'E_VALIDATION' })
    if (!draft.name) throw Object.assign(new Error('E_VALIDATION:name is required'), { code: 'E_VALIDATION' })
    const id = draft.id ?? `${this.shortCliPrefix(targetCli)}-${randomUUID().slice(0, 8)}`
    const ts = this.now()
    const profile = profileSchema.parse({
      ...draft,
      id,
      createdAt: draft.createdAt ?? ts,
      updatedAt: ts
    })
    this.assertNoForbiddenEnvOverrides(profile.envOverrides)
    const stored = this.store.upsertProfile(profile)
    this.store.replaceMcpRefs(id, this.toMcpRefs(stored))
    this.store.replaceSkillRefs(id, this.toSkillRefs(stored))
    return this.hydrate(stored)
  }

  update(input: unknown): Profile {
    const draft = profileSchema.parse(input)
    this.assertNoForbiddenEnvOverrides(draft.envOverrides)
    if (!draft.id) throw Object.assign(new Error('E_VALIDATION:id is required'), { code: 'E_VALIDATION' })
    const existing = this.store.getProfile(draft.id)
    if (!existing) throw Object.assign(new Error(`E_NOT_FOUND:profile ${draft.id}`), { code: 'E_NOT_FOUND' })
    const profile = profileSchema.parse({
      ...existing,
      ...draft,
      createdAt: existing.createdAt,
      updatedAt: this.now()
    })
    this.assertNoForbiddenEnvOverrides(profile.envOverrides)
    const stored = this.store.upsertProfile(profile)
    // Whole-set replace of mcp/skill associations (cc-launcher replace_*_associations semantics).
    this.store.replaceMcpRefs(stored.id!, this.toMcpRefs(stored))
    this.store.replaceSkillRefs(stored.id!, this.toSkillRefs(stored))
    return this.hydrate(stored)
  }

  delete(id: string): { deleted: boolean; reason?: string } {
    const profile = this.store.getProfile(id)
    if (!profile) return { deleted: false, reason: 'not-found' }
    if (profile.isBuiltin) return { deleted: false, reason: 'builtin' }
    // last-deletable guard: never delete the last non-builtin profile for a CLI.
    const siblings = this.store.listProfiles(profile.targetCli).filter(item => !item.isBuiltin)
    if (siblings.length <= 1) return { deleted: false, reason: 'last-deletable' }
    return { deleted: this.store.deleteProfile(id) }
  }

  // --- activate = set last-used ONLY (NO global file write) ---

  activate(id: string): CliState {
    const profile = this.store.getProfile(id)
    if (!profile || !profile.targetCli) {
      throw Object.assign(new Error(`E_NOT_FOUND:profile ${id}`), { code: 'E_NOT_FOUND' })
    }
    return this.store.setCliState(cliStateSchema.parse({
      targetCli: profile.targetCli,
      lastUsedProfileId: id,
      lastUsedAt: this.now()
    }))
  }

  getActive(targetCli: AiToolTypeValue): Profile | null {
    const state = this.store.getCliState(targetCli)
    if (!state?.lastUsedProfileId) return null
    return this.get(state.lastUsedProfileId)
  }

  listMcp(profileId: string): ProfileMcpRef[] {
    return this.store.listMcpRefs(profileId)
  }

  listSkills(profileId: string): ProfileSkillRef[] {
    return this.store.listSkillRefs(profileId).map(ref => ({
      ...ref,
      resolvedLayer: ref.resolvedLayer ?? this.resolveSkillLayer(ref.skillId)
    }))
  }

  // --- THE BACKBONE: launch-time injection plan (NO global mutation) ---

  buildLaunchPlan(input: BuildLaunchPlanInput): ProfileLaunchPlan {
    const profile = profileSchema.parse(input.profile)
    this.assertNoForbiddenEnvOverrides(profile.envOverrides)
    const targetCli = profile.targetCli
    if (!targetCli || !profile.id) {
      throw Object.assign(new Error('E_VALIDATION:profile id/targetCli required'), { code: 'E_VALIDATION' })
    }

    const cwd = this.resolveCwd(profile, input.chosenWorkdir)
    const configDir = profile.configDir && profile.configDir.length > 0 ? profile.configDir : undefined

    // env assembly: SAFE_ENV_KEYS-filtered process.env + FORCE_COLOR + configDir->per-cli env key +
    // envOverrides (profile overrides). This is the AWS-vs-normal落点. Each plan is assembled
    // independently so multiple coexisting profiles never cross-pollute.
    const env: Record<string, string> = {}
    for (const key of SAFE_ENV_KEYS) {
      const value = this.processEnv[key]
      if (typeof value === 'string' && value.length > 0) env[key] = value
    }
    env.FORCE_COLOR = '1'
    const configDirEnvKey = CONFIG_DIR_ENV_KEY[targetCli]
    // source: legacy compatibility — new writes reject secret-like env names. This decrypt path only
    // supports older allowed envelope leaves and keeps broken envelopes out of the spawned process env.
    const decryptedOverrides = decryptProfileEnvOverrides(profile.envOverrides, this.safeStorageBridge)
    for (const [key, value] of Object.entries(decryptedOverrides)) {
      if (configDir && configDirEnvKey && key.toUpperCase() === configDirEnvKey) continue
      env[key] = value
    }
    // The explicit profile configDir is authoritative provenance for launch and exact-session restore.
    if (configDir && configDirEnvKey) env[configDirEnvKey] = configDir

    // danger double-gate decision (first gate: per-profile opt-in; second gate: L1 unlocked AND
    // confirmedBy provided). Locked => downgrade (no flag in argv, downgraded=true, dangerApplied clear).
    const dangerRequested: ProfileDanger = profile.danger ?? {}
    const l1Unlocked = input.l1State.unlocked === true
    const hasConfirm = typeof input.confirmedBy === 'string' && input.confirmedBy.length > 0
    const gatesOpen = l1Unlocked && hasConfirm
    const dangerApplied: ProfileDanger = {}
    let downgraded = false
    const dangerArgs: string[] = []
    const dangerKinds = this.dangerKindsFor(targetCli)
    for (const kind of dangerKinds) {
      const requested = this.isDangerRequested(dangerRequested, kind)
      if (!requested) continue
      if (gatesOpen) {
        this.markDangerApplied(dangerApplied, kind)
        dangerArgs.push(DANGER_FLAG[kind])
      } else {
        // first gate on but L1 locked / no confirm => downgrade.
        downgraded = true
      }
    }

    // argv: base flags (e.g. claude --add-dir <cwd>) + non-danger cliFlags + double-gated danger flags.
    // Any danger flag arriving via untrusted cliFlags is stripped here (allowlist parity with §03 5.1).
    const launchDefaults = resolveAiToolLaunchDefaults(targetCli, cwd)
    const baseArgs = launchDefaults?.args ?? []
    const safeCliFlags = (profile.cliFlags ?? []).filter(flag => !isDangerFlag(flag))
    const args = [...baseArgs, ...safeCliFlags, ...dangerArgs]

    return profileLaunchPlanSchema.parse({
      profileId: profile.id,
      targetCli,
      bin: launchDefaults?.bin ?? targetCli,
      args,
      cwd,
      env,
      configDir,
      terminalKind: input.terminalKind ?? 'wt',
      dangerApplied,
      dangerRequested,
      downgraded
    })
  }

  // Map a launch plan onto the external-terminal launchSpec (consumed by ExternalTerminalLauncher).
  // Danger flags (already double-gated in buildLaunchPlan) are carried in trustedDangerArgs — the ONLY
  // channel the launcher honours for danger flags; spec.args stays danger-free (re-validated by the
  // launcher allowlist, 03-spec §5.1 / 05-spec §5.4).
  toLaunchSpec(plan: ProfileLaunchPlan, terminalKind: ProfileLaunchPlan['terminalKind'], confirmedBy: string, title?: string) {
    const trustedDangerArgs = plan.args.filter(arg => isDangerFlag(arg))
    const args = plan.args.filter(arg => !isDangerFlag(arg))
    return {
      id: randomUUID(),
      toolType: plan.targetCli,
      bin: plan.bin,
      args,
      cwd: plan.cwd,
      env: plan.env,
      terminalKind,
      title,
      trustedDangerArgs,
      audit: { profileId: plan.profileId, confirmedBy }
    }
  }

  // --- auth mode inference (config-dir SHAPE only; NEVER read/store key values) ---

  inferAuthMode(providerRef: ProviderRef | undefined, configDir: string | undefined, targetCli?: AiToolTypeValue): ProfileAuthMode {
    const providerType = providerRef?.providerType?.toLowerCase()
    const baseUrl = providerRef?.baseUrl?.toLowerCase() ?? ''
    // account / subscription / OAuth signals.
    if (providerType && ['codex_oauth', 'github_copilot', 'bedrock'].includes(providerType)) return 'account-oauth'
    if (baseUrl.includes('chatgpt.com/backend-api/codex') || baseUrl.includes('githubcopilot.com')) return 'account-oauth'

    const resolvedDir = configDir ?? (targetCli ? defaultConfigDir(targetCli) : undefined)
    if (resolvedDir) {
      // OAuth/account marker files (existence only — never read contents).
      const oauthMarkers = ['.credentials.json', 'credentials.json', 'oauth_creds.json', 'auth.json']
      for (const marker of oauthMarkers) {
        if (this.fileExists(join(resolvedDir, marker))) return 'account-oauth'
      }
      // api-key shape: a settings.json present indicates a configured provider (existence only).
      if (this.fileExists(join(resolvedDir, 'settings.json')) || this.fileExists(join(resolvedDir, 'config.toml'))) {
        // If an explicit api-key provider type is set, classify as api-key.
        if (providerType === 'anthropic' || providerType === 'openai' || (providerRef?.baseUrl && !providerType)) return 'api-key'
      }
    }
    if (providerType === 'anthropic' || providerType === 'openai') return 'api-key'
    return 'unknown'
  }

  // --- safety summary dry-run (no spawn) ---

  getSafetySummary(input: BuildLaunchPlanInput): ProfileSafetySummary {
    const plan = this.buildLaunchPlan(input)
    const profile = profileSchema.parse(input.profile)
    const mcpCount = this.store.listMcpRefs(plan.profileId).length
    const skillCount = this.store.listSkillRefs(plan.profileId).length
    const authMode = this.inferAuthMode(profile.providerRef, plan.configDir, plan.targetCli)
    return profileSafetySummarySchema.parse({
      profileId: plan.profileId,
      targetCli: plan.targetCli,
      workdir: plan.cwd,
      workdirPolicy: profile.workdirPolicy ?? 'per-launch-prompt',
      launchTarget: input.launchTarget ?? profile.launchTarget ?? 'external-terminal',
      flags: plan.args,
      envKeys: Object.keys(plan.env).sort(),
      configDir: plan.configDir,
      authMode,
      mcpCount,
      skillCount,
      danger: {
        requested: plan.dangerRequested,
        willApply: plan.dangerApplied,
        l1Unlocked: input.l1State.unlocked === true,
        downgraded: plan.downgraded
      },
      globalConfigUntouched: true
    })
  }

  // --- skill three-level override resolution (user > project > builtin), display only ---

  resolveSkillLayer(skillId: string): 'user' | 'project' | 'builtin' | undefined {
    const candidates: Array<['user' | 'project' | 'builtin', string | undefined]> = [
      ['user', this.options.skillUserRoot],
      ['project', this.options.skillProjectRoot],
      ['builtin', this.options.skillBuiltinRoot]
    ]
    for (const [layer, root] of candidates) {
      if (root && this.fileExists(join(root, skillId))) return layer
    }
    return undefined
  }

  // --- internal helpers ---

  private resolveCwd(profile: Profile, chosenWorkdir?: string): string {
    const policy = profile.workdirPolicy ?? 'per-launch-prompt'
    if (policy === 'fixed') {
      if (!profile.fixedWorkdir) {
        throw Object.assign(new Error('E_VALIDATION:fixedWorkdir required for fixed workdirPolicy'), { code: 'E_VALIDATION' })
      }
      return profile.fixedWorkdir
    }
    if (policy === 'sandbox') {
      const dir = join(this.sandboxRoot, profile.id ?? 'unknown')
      try {
        mkdirSync(dir, { recursive: true })
      } catch {
        // best-effort; spawn-time will surface a clearer error.
      }
      return dir
    }
    // per-launch-prompt
    if (!chosenWorkdir || chosenWorkdir.length === 0) {
      throw Object.assign(new Error('E_VALIDATION:chosenWorkdir required for per-launch-prompt policy'), { code: 'E_VALIDATION' })
    }
    return chosenWorkdir
  }

  private dangerKindsFor(targetCli: AiToolTypeValue): DangerKind[] {
    if (targetCli === 'claude-code') return ['claude']
    if (targetCli === 'codex') return ['codex']
    if (targetCli === 'gemini-cli') return ['gemini']
    if (targetCli === 'antigravity') return ['antigravity']
    return []
  }

  private isDangerRequested(danger: ProfileDanger, kind: DangerKind): boolean {
    if (kind === 'claude') return danger.skipPermissions === true
    if (kind === 'codex') return danger.fullAccess === true
    return danger.yolo === true
  }

  private markDangerApplied(applied: ProfileDanger, kind: DangerKind): void {
    if (kind === 'claude') applied.skipPermissions = true
    else if (kind === 'codex') applied.fullAccess = true
    else applied.yolo = true
  }

  private shortCliPrefix(targetCli: AiToolTypeValue): string {
    if (targetCli === 'claude-code') return 'claude'
    if (targetCli === 'gemini-cli') return 'gemini'
    return targetCli
  }

  private assertNoForbiddenEnvOverrides(envOverrides: Record<string, string> | undefined): void {
    const forbiddenKeys = getProfileForbiddenEnvKeys(envOverrides)
    if (forbiddenKeys.length === 0) return
    throw Object.assign(
      new Error(`${PROFILE_FORBIDDEN_ENV_ERROR_CODE}:${forbiddenKeys.join(',')} cannot be stored in Profile envOverrides`),
      { code: PROFILE_FORBIDDEN_ENV_ERROR_CODE, forbiddenKeys }
    )
  }

  private toMcpRefs(profile: Profile): ProfileMcpRef[] {
    return (profile.mcpIds ?? []).map((mcpId, index) => ({
      profileId: profile.id!,
      targetCli: profile.targetCli!,
      mcpId,
      sortIndex: index
    }))
  }

  private toSkillRefs(profile: Profile): ProfileSkillRef[] {
    return (profile.skillIds ?? []).map((skillId, index) => ({
      profileId: profile.id!,
      targetCli: profile.targetCli!,
      skillId,
      sortIndex: index,
      resolvedLayer: this.resolveSkillLayer(skillId)
    }))
  }

  private hydrate(profile: Profile): Profile {
    if (!profile.id) return profile
    const mcpIds = this.store.listMcpRefs(profile.id).map(ref => ref.mcpId)
    const skillIds = this.store.listSkillRefs(profile.id).map(ref => ref.skillId)
    // join tables are authoritative for membership; fall back to the profile blob when empty.
    return profileSchema.parse({
      ...profile,
      mcpIds: mcpIds.length > 0 ? mcpIds : profile.mcpIds ?? [],
      skillIds: skillIds.length > 0 ? skillIds : profile.skillIds ?? []
    })
  }
}
