import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { safeStorage } from 'electron'
import type { Profile } from '@shared/schemas/profile'
import { ExternalTerminalLauncher } from '../launcher/ExternalTerminalLauncher'
import { ProfileService, ProfileL1UnlockStore, type L1State } from './ProfileService'
import { ProfileStore, type ProfileKvBackingStore } from './ProfileStore'

// source: 04-spec §9 — REAL fixtures, NO mock. Each test builds a real ProfileStore (sqlite or the
// electron-store fallback) backed by a temp directory.

function tempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix))
}

function makeFallbackStore(): ProfileKvBackingStore {
  const map = new Map<string, unknown>()
  return {
    get: (key, defaultValue) => (map.has(key) ? map.get(key) : defaultValue),
    set: (key, value) => { map.set(key, JSON.parse(JSON.stringify(value))) }
  }
}

// A real round-trip safeStorage bridge (NO mock data — symmetric encrypt/decrypt over a temp transform),
// injected so the encrypt-at-rest (store) and decrypt-at-launch (service) halves use the SAME crypto and
// the test proves a true round-trip rather than the global setup.ts mock (finding #23).
function roundTripBridge(available = true): Pick<typeof safeStorage, 'encryptString' | 'decryptString' | 'isEncryptionAvailable'> {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (plain: string) => Buffer.from(`rt:${plain}`, 'utf8'),
    decryptString: (buf: Buffer) => buf.toString('utf8').replace(/^rt:/, '')
  } as Pick<typeof safeStorage, 'encryptString' | 'decryptString' | 'isEncryptionAvailable'>
}

function makeService(options: {
  forceFallback?: boolean
  processEnv?: NodeJS.ProcessEnv
  sandboxRoot?: string
  fileExists?: (p: string) => boolean
  skillRoots?: { user?: string; project?: string; builtin?: string }
  safeStorageBridge?: ReturnType<typeof roundTripBridge>
} = {}) {
  const dir = tempDir('devhub-profile-svc-')
  const store = new ProfileStore({
    dbPath: join(dir, 'profiles.sqlite3'),
    fallbackStore: makeFallbackStore(),
    forceFallback: options.forceFallback,
    now: () => 1700000000000,
    safeStorageBridge: options.safeStorageBridge
  })
  const service = new ProfileService({
    store,
    processEnv: options.processEnv ?? { PATH: 'C:/bin', SystemRoot: 'C:/Windows', USERPROFILE: 'C:/Users/x' },
    now: () => 1700000000000,
    sandboxRoot: options.sandboxRoot ?? join(dir, 'sandbox'),
    fileExists: options.fileExists,
    skillUserRoot: options.skillRoots?.user,
    skillProjectRoot: options.skillRoots?.project,
    skillBuiltinRoot: options.skillRoots?.builtin,
    safeStorageBridge: options.safeStorageBridge
  })
  return { service, store, dir }
}

const UNLOCKED: L1State = { unlocked: true }
const LOCKED: L1State = { unlocked: false }

function awsProfile(overrides: Partial<Profile> = {}): Profile {
  return {
    id: 'claude-aws01',
    targetCli: 'claude-code',
    name: 'AWS Bedrock',
    icon: 'Sparkles',
    iconColor: '#3b82f6',
    configDir: 'C:/Users/x/.claude-profiles/aws',
    envOverrides: { CLAUDE_CODE_USE_BEDROCK: '1', AWS_REGION: 'us-east-1', AWS_PROFILE: 'bedrock' },
    cliFlags: [],
    workdirPolicy: 'per-launch-prompt',
    danger: {},
    mcpIds: [],
    skillIds: [],
    sortIndex: 0,
    isBuiltin: false,
    ...overrides
  } as Profile
}

function normalProfile(overrides: Partial<Profile> = {}): Profile {
  return {
    id: 'claude-anth01',
    targetCli: 'claude-code',
    name: 'Anthropic 普通',
    icon: 'Sparkles',
    iconColor: '#3b82f6',
    configDir: 'C:/Users/x/.claude',
    envOverrides: {},
    cliFlags: [],
    workdirPolicy: 'per-launch-prompt',
    danger: {},
    mcpIds: [],
    skillIds: [],
    sortIndex: 1,
    isBuiltin: false,
    ...overrides
  } as Profile
}

describe('ProfileService.buildLaunchPlan — AWS vs normal env assembly', () => {
  it('AWS Bedrock plan injects CLAUDE_CONFIG_DIR + CLAUDE_CODE_USE_BEDROCK; normal does not', () => {
    const { service } = makeService()
    const aws = service.buildLaunchPlan({ profile: awsProfile(), chosenWorkdir: 'C:/work/a', l1State: LOCKED })
    const normal = service.buildLaunchPlan({ profile: normalProfile(), chosenWorkdir: 'C:/work/b', l1State: LOCKED })

    expect(aws.env.CLAUDE_CONFIG_DIR).toBe('C:/Users/x/.claude-profiles/aws')
    expect(aws.env.CLAUDE_CODE_USE_BEDROCK).toBe('1')
    expect(aws.env.AWS_REGION).toBe('us-east-1')

    expect(normal.env.CLAUDE_CONFIG_DIR).toBe('C:/Users/x/.claude')
    expect(normal.env.CLAUDE_CODE_USE_BEDROCK).toBeUndefined()
    expect(normal.env.AWS_REGION).toBeUndefined()
  })

  it('does not cross-pollute env between two coexisting plans', () => {
    const { service } = makeService()
    const aws = service.buildLaunchPlan({ profile: awsProfile(), chosenWorkdir: 'C:/work/a', l1State: LOCKED })
    const normal = service.buildLaunchPlan({ profile: normalProfile(), chosenWorkdir: 'C:/work/b', l1State: LOCKED })
    // mutate one plan's env; the other must be untouched (independent assembly).
    aws.env.CLAUDE_CODE_USE_BEDROCK = 'mutated'
    expect(normal.env.CLAUDE_CODE_USE_BEDROCK).toBeUndefined()
  })

  it('keeps the explicit Codex configDir authoritative over a conflicting env override', () => {
    const { service } = makeService()
    const plan = service.buildLaunchPlan({
      profile: awsProfile({
        id: 'codex-writing',
        targetCli: 'codex',
        configDir: 'C:/Users/x/.codex-writing',
        envOverrides: { codex_home: 'C:/Users/x/.codex-wrong' }
      }),
      chosenWorkdir: 'C:/work',
      l1State: LOCKED
    })

    expect(plan.configDir).toBe('C:/Users/x/.codex-writing')
    expect(plan.env.CODEX_HOME).toBe(plan.configDir)
    expect(plan.env.codex_home).toBeUndefined()
  })

  it('base env always carries the SAFE_ENV_KEYS-filtered process.env + FORCE_COLOR', () => {
    const { service } = makeService({ processEnv: { PATH: 'C:/bin', SystemRoot: 'C:/Windows', ANTHROPIC_API_KEY: 'sk-leak' } })
    const plan = service.buildLaunchPlan({ profile: awsProfile(), chosenWorkdir: 'C:/work/a', l1State: LOCKED })
    expect(plan.env.PATH).toBe('C:/bin')
    expect(plan.env.FORCE_COLOR).toBe('1')
    // ANTHROPIC_API_KEY is NOT in SAFE_ENV_KEYS so it never leaks from process.env into the child.
    expect(plan.env.ANTHROPIC_API_KEY).toBeUndefined()
  })
})

describe('ProfileService.buildLaunchPlan — workdirPolicy branches', () => {
  it('per-launch-prompt uses the chosen workdir', () => {
    const { service } = makeService()
    const plan = service.buildLaunchPlan({ profile: awsProfile({ workdirPolicy: 'per-launch-prompt' }), chosenWorkdir: 'C:/chosen', l1State: LOCKED })
    expect(plan.cwd).toBe('C:/chosen')
  })

  it('fixed uses fixedWorkdir and ignores the chosen workdir', () => {
    const { service } = makeService()
    const plan = service.buildLaunchPlan({ profile: awsProfile({ workdirPolicy: 'fixed', fixedWorkdir: 'C:/fixed' }), chosenWorkdir: 'C:/ignored', l1State: LOCKED })
    expect(plan.cwd).toBe('C:/fixed')
  })

  it('sandbox creates and uses ~/devhub-profiles/<id>', () => {
    const sandboxRoot = tempDir('devhub-sandbox-')
    const { service } = makeService({ sandboxRoot })
    const plan = service.buildLaunchPlan({ profile: awsProfile({ workdirPolicy: 'sandbox' }), l1State: LOCKED })
    expect(plan.cwd).toBe(join(sandboxRoot, 'claude-aws01'))
    expect(existsSync(plan.cwd)).toBe(true)
  })

  it('per-launch-prompt throws when no workdir chosen', () => {
    const { service } = makeService()
    expect(() => service.buildLaunchPlan({ profile: awsProfile(), l1State: LOCKED })).toThrow(/chosenWorkdir/)
  })
})

describe('ProfileService — danger double-gate (04-spec §5.4)', () => {
  it('first gate on + L1 locked => no danger flag in argv, downgraded=true', () => {
    const { service } = makeService()
    const plan = service.buildLaunchPlan({
      profile: awsProfile({ danger: { skipPermissions: true } }),
      chosenWorkdir: 'C:/work',
      l1State: LOCKED,
      confirmedBy: 'user-explicit'
    })
    expect(plan.args).not.toContain('--dangerously-skip-permissions')
    expect(plan.downgraded).toBe(true)
    expect(plan.dangerApplied.skipPermissions).toBeUndefined()
    expect(plan.dangerRequested.skipPermissions).toBe(true)
  })

  it('first gate on + L1 unlocked + confirmedBy => danger flag present', () => {
    const { service } = makeService()
    const plan = service.buildLaunchPlan({
      profile: awsProfile({ danger: { skipPermissions: true } }),
      chosenWorkdir: 'C:/work',
      l1State: UNLOCKED,
      confirmedBy: 'user-explicit'
    })
    expect(plan.args).toContain('--dangerously-skip-permissions')
    expect(plan.downgraded).toBe(false)
    expect(plan.dangerApplied.skipPermissions).toBe(true)
  })

  it('first gate on + L1 unlocked but NO confirmedBy => downgraded (gate 3 missing)', () => {
    const { service } = makeService()
    const plan = service.buildLaunchPlan({
      profile: awsProfile({ danger: { skipPermissions: true } }),
      chosenWorkdir: 'C:/work',
      l1State: UNLOCKED
    })
    expect(plan.args).not.toContain('--dangerously-skip-permissions')
    expect(plan.downgraded).toBe(true)
  })

  it('first gate off => never emits the danger flag regardless of L1', () => {
    const { service } = makeService()
    const plan = service.buildLaunchPlan({
      profile: awsProfile({ danger: {} }),
      chosenWorkdir: 'C:/work',
      l1State: UNLOCKED,
      confirmedBy: 'user-explicit'
    })
    expect(plan.args).not.toContain('--dangerously-skip-permissions')
    expect(plan.downgraded).toBe(false)
  })

  it('codex fullAccess maps to --dangerously-bypass-approvals-and-sandbox', () => {
    const { service } = makeService()
    const profile = { ...awsProfile({ danger: { fullAccess: true } }), id: 'codex-01', targetCli: 'codex' } as Profile
    const plan = service.buildLaunchPlan({ profile, chosenWorkdir: 'C:/work', l1State: UNLOCKED, confirmedBy: 'user' })
    expect(plan.args).toContain('--dangerously-bypass-approvals-and-sandbox')
  })

  it('gemini yolo maps to --yolo', () => {
    const { service } = makeService()
    const profile = { ...awsProfile({ danger: { yolo: true } }), id: 'gemini-01', targetCli: 'gemini-cli', configDir: undefined } as Profile
    const plan = service.buildLaunchPlan({ profile, chosenWorkdir: 'C:/work', l1State: UNLOCKED, confirmedBy: 'user' })
    expect(plan.args).toContain('--yolo')
  })

  it('antigravity uses the agy CLI and maps the persisted yolo bit to its current danger flag', () => {
    const { service } = makeService()
    const profile = { ...awsProfile({ danger: { yolo: true } }), id: 'agy-01', targetCli: 'antigravity', configDir: undefined } as Profile
    const plan = service.buildLaunchPlan({ profile, chosenWorkdir: 'C:/work', l1State: UNLOCKED, confirmedBy: 'user' })
    expect(plan.bin).toBe('agy')
    expect(plan.args).toContain('--dangerously-skip-permissions')
    expect(plan.args).not.toContain('--yolo')
  })
})

describe('ProfileService — argv allowlist rejects danger flags in cliFlags', () => {
  it('strips --dangerously-skip-permissions arriving via untrusted cliFlags', () => {
    const { service } = makeService()
    const plan = service.buildLaunchPlan({
      profile: awsProfile({ cliFlags: ['--add-dir', 'C:/extra', '--dangerously-skip-permissions', '--yolo'] }),
      chosenWorkdir: 'C:/work',
      l1State: LOCKED
    })
    expect(plan.args).not.toContain('--dangerously-skip-permissions')
    expect(plan.args).not.toContain('--yolo')
    // legitimate non-danger flags survive.
    expect(plan.args).toContain('--add-dir')
    expect(plan.args).toContain('C:/extra')
  })

  it('danger flag in cliFlags is NOT promoted even when L1 unlocked (only the danger field can)', () => {
    const { service } = makeService()
    const plan = service.buildLaunchPlan({
      profile: awsProfile({ danger: {}, cliFlags: ['--dangerously-skip-permissions'] }),
      chosenWorkdir: 'C:/work',
      l1State: UNLOCKED,
      confirmedBy: 'user'
    })
    expect(plan.args).not.toContain('--dangerously-skip-permissions')
  })

  it('strips the --full-auto gemini/antigravity danger alias arriving via cliFlags', () => {
    const { service } = makeService()
    const profile = { ...awsProfile({ danger: {}, cliFlags: ['--full-auto', '--model', 'flash'] }), id: 'gemini-99', targetCli: 'gemini-cli', configDir: undefined } as Profile
    const plan = service.buildLaunchPlan({ profile, chosenWorkdir: 'C:/work', l1State: UNLOCKED, confirmedBy: 'user' })
    expect(plan.args).not.toContain('--full-auto')
    expect(plan.args).toContain('--model')
  })
})

describe('ProfileService.inferAuthMode — reads config-dir SHAPE only, never key values', () => {
  it('bedrock provider => account-oauth', () => {
    const { service } = makeService()
    expect(service.inferAuthMode({ id: 'p', providerType: 'bedrock' }, undefined)).toBe('account-oauth')
  })

  it('codex_oauth provider => account-oauth', () => {
    const { service } = makeService()
    expect(service.inferAuthMode({ id: 'p', providerType: 'codex_oauth' }, undefined)).toBe('account-oauth')
  })

  it('OAuth marker file in config dir => account-oauth (existence only)', () => {
    const dir = tempDir('devhub-auth-')
    writeFileSync(join(dir, '.credentials.json'), '{}')
    const { service } = makeService()
    expect(service.inferAuthMode(undefined, dir)).toBe('account-oauth')
  })

  it('api-key shape: settings.json + anthropic provider => api-key', () => {
    const dir = tempDir('devhub-auth-')
    writeFileSync(join(dir, 'settings.json'), '{}')
    const { service } = makeService()
    expect(service.inferAuthMode({ id: 'p', providerType: 'anthropic' }, dir)).toBe('api-key')
  })

  it('no signals => unknown', () => {
    const dir = tempDir('devhub-auth-')
    const { service } = makeService()
    expect(service.inferAuthMode(undefined, dir)).toBe('unknown')
  })
})

describe('ProfileService.getSafetySummary — globalConfigUntouched + no values', () => {
  it('exposes envKeys without values and a constant globalConfigUntouched=true', () => {
    const { service } = makeService()
    const summary = service.getSafetySummary({ profile: awsProfile(), chosenWorkdir: 'C:/work', l1State: LOCKED })
    expect(summary.globalConfigUntouched).toBe(true)
    expect(summary.envKeys).toContain('CLAUDE_CONFIG_DIR')
    expect(summary.envKeys).toContain('CLAUDE_CODE_USE_BEDROCK')
    // envKeys are KEY names only; no value strings present.
    const serialized = JSON.stringify(summary.envKeys)
    expect(serialized).not.toContain('us-east-1')
    expect(serialized).not.toContain('bedrock')
  })

  it('danger tri-state reflects downgrade when locked', () => {
    const { service } = makeService()
    const summary = service.getSafetySummary({
      profile: awsProfile({ danger: { skipPermissions: true } }),
      chosenWorkdir: 'C:/work',
      l1State: LOCKED
    })
    expect(summary.danger.requested.skipPermissions).toBe(true)
    expect(summary.danger.willApply.skipPermissions).toBeUndefined()
    expect(summary.danger.l1Unlocked).toBe(false)
    expect(summary.danger.downgraded).toBe(true)
  })
})

describe('ProfileService — skill three-level override resolution (user > project > builtin)', () => {
  it('resolves the highest available layer for a skill id', () => {
    const userRoot = tempDir('devhub-skill-user-')
    const projectRoot = tempDir('devhub-skill-project-')
    const builtinRoot = tempDir('devhub-skill-builtin-')
    // 'shared' exists in all three -> user wins; 'projectonly' only in project; 'builtinonly' only in builtin.
    mkdirSync(join(userRoot, 'shared'))
    mkdirSync(join(projectRoot, 'shared'))
    mkdirSync(join(builtinRoot, 'shared'))
    mkdirSync(join(projectRoot, 'projectonly'))
    mkdirSync(join(builtinRoot, 'builtinonly'))
    const { service } = makeService({ skillRoots: { user: userRoot, project: projectRoot, builtin: builtinRoot } })
    expect(service.resolveSkillLayer('shared')).toBe('user')
    expect(service.resolveSkillLayer('projectonly')).toBe('project')
    expect(service.resolveSkillLayer('builtinonly')).toBe('builtin')
    expect(service.resolveSkillLayer('missing')).toBeUndefined()
  })
})

describe('ProfileService — CRUD + activate (last-used only, no global rewrite)', () => {
  it('create generates id=cli-shortUuid and round-trips with mcp/skill membership', () => {
    const { service } = makeService()
    const created = service.create(awsProfile({ id: undefined, mcpIds: ['mcp-a', 'mcp-b'], skillIds: ['skill-x'] }))
    expect(created.id).toMatch(/^claude-[0-9a-f]{8}$/)
    const fetched = service.get(created.id!)
    expect(fetched?.mcpIds).toEqual(['mcp-a', 'mcp-b'])
    expect(fetched?.skillIds).toEqual(['skill-x'])
    expect(service.listMcp(created.id!).map(ref => ref.mcpId)).toEqual(['mcp-a', 'mcp-b'])
  })

  it('update replaces the whole mcp/skill association set', () => {
    const { service } = makeService()
    const created = service.create(awsProfile({ id: undefined, mcpIds: ['mcp-a', 'mcp-b'] }))
    const updated = service.update({ ...created, mcpIds: ['mcp-c'] })
    expect(updated.mcpIds).toEqual(['mcp-c'])
    expect(service.listMcp(created.id!).map(ref => ref.mcpId)).toEqual(['mcp-c'])
  })

  it('activate sets last-used and getActive returns it (no file write)', () => {
    const { service } = makeService()
    const a = service.create(awsProfile({ id: undefined }))
    const b = service.create(normalProfile({ id: undefined }))
    expect(b.id).toBeDefined()
    service.activate(a.id!)
    expect(service.getActive('claude-code')?.id).toBe(a.id)
  })

  it('builtin and last-deletable profiles are not deletable', () => {
    const { service } = makeService()
    const builtin = service.create(awsProfile({ id: undefined, isBuiltin: true }))
    expect(service.delete(builtin.id!).reason).toBe('builtin')
    const only = service.create(normalProfile({ id: undefined, targetCli: 'gemini-cli', configDir: undefined }))
    expect(service.delete(only.id!).reason).toBe('last-deletable')
  })
})

describe('ProfileL1UnlockStore — monotonic-clock time-box (defaults LOCKED)', () => {
  it('defaults to locked and unlocks for a bounded window', () => {
    let mono = 0
    const store = new ProfileL1UnlockStore({ monotonicNow: () => mono })
    expect(store.isUnlocked()).toBe(false)
    store.unlock(60_000)
    expect(store.isUnlocked()).toBe(true)
    mono = 60_001
    expect(store.isUnlocked()).toBe(false)
  })

  it('lock immediately revokes', () => {
    const mono = 0
    const store = new ProfileL1UnlockStore({ monotonicNow: () => mono })
    store.unlock(600_000)
    expect(store.isUnlocked()).toBe(true)
    store.lock()
    expect(store.isUnlocked()).toBe(false)
  })
})

describe('ASSERT_PROFILE_NO_GLOBAL_MUTATION — global config bytes unchanged after launch', () => {
  it('build+execute a launch plan; the fake global ~/.claude/settings.json sha256 is unchanged', async () => {
    // Set up a fake HOME with a global ~/.claude/settings.json and a separate aws profile config dir.
    const home = tempDir('devhub-home-')
    const globalClaude = join(home, '.claude')
    mkdirSync(globalClaude, { recursive: true })
    const globalSettings = join(globalClaude, 'settings.json')
    const globalBytes = JSON.stringify({ model: 'opus', env: { existing: 'value' } }, null, 2)
    writeFileSync(globalSettings, globalBytes, 'utf8')
    const beforeSha = createHash('sha256').update(readFileSync(globalSettings)).digest('hex')

    const awsConfigDir = join(home, '.claude-profiles', 'aws')
    mkdirSync(awsConfigDir, { recursive: true })

    // The P1 launcher's argv allowlist rejects backslash metacharacters, so use a forward-slash cwd +
    // configDir (cross-platform safe) for the launch leg of this assertion.
    const awsConfigDirFwd = awsConfigDir.replace(/\\/g, '/')
    const workdir = `${home.replace(/\\/g, '/')}/work`
    const { service } = makeService({ processEnv: { PATH: 'C:/bin', SystemRoot: 'C:/Windows', USERPROFILE: home } })
    const profile = awsProfile({ configDir: awsConfigDirFwd })
    const plan = service.buildLaunchPlan({ profile, chosenWorkdir: workdir, l1State: LOCKED })

    // Plan injects the profile's config dir, not the global one.
    expect(plan.env.CLAUDE_CONFIG_DIR).toBe(awsConfigDirFwd)
    expect(plan.env.CLAUDE_CODE_USE_BEDROCK).toBe('1')

    // Execute via a real ExternalTerminalLauncher with a test spawner (no real spawn). The launcher
    // never touches any global config file — it only spawns a terminal process with the injected env.
    const auditDir = tempDir('devhub-audit-')
    const launcher = new ExternalTerminalLauncher({
      auditDir,
      processEnv: { PATH: 'C:/bin', SystemRoot: 'C:/Windows' },
      fileExists: (p: string) => /wt\.exe/.test(p),
      pathDirs: () => ['C:/bin'],
      spawner: async () => ({ pid: 999 })
    })
    const spec = service.toLaunchSpec(plan, 'wt', 'user-explicit', profile.name)
    const result = await launcher.launch(spec)
    expect(result.ok).toBe(true)

    // Core assertion: the global settings file bytes / sha256 are completely unchanged.
    const afterSha = createHash('sha256').update(readFileSync(globalSettings)).digest('hex')
    expect(afterSha).toBe(beforeSha)
    expect(readFileSync(globalSettings, 'utf8')).toBe(globalBytes)

    // safetySummary.globalConfigUntouched is the machine-assertable constant.
    const summary = service.getSafetySummary({ profile, chosenWorkdir: workdir, l1State: LOCKED })
    expect(summary.globalConfigUntouched).toBe(true)
  })
})

// NO-API-KEY-UI hardening: Profile envOverrides is a non-secret launch-switch table. API keys, tokens,
// passwords, credentials, and cloud access keys are rejected at write AND launch boundaries. Run on BOTH
// backends to prove parity with a real round-trip safeStorage bridge present (the old encrypted-secret
// path must not silently re-enable secret persistence).
for (const forceFallback of [false, true]) {
  const backendName = forceFallback ? 'electron-store fallback' : 'sqlite'
  describe(`ProfileService envOverrides no-secret policy (${backendName})`, () => {
    it('rejects API-key-like envOverrides on create before persistence', () => {
      const bridge = roundTripBridge()
      const { service, store } = makeService({ forceFallback, safeStorageBridge: bridge })
      expect(() => service.create(awsProfile({
        id: undefined,
        configDir: undefined,
        envOverrides: { ANTHROPIC_API_KEY: 'sk-real-secret' }
      }))).toThrow(/E_PROFILE_ENV_SECRET_FORBIDDEN:ANTHROPIC_API_KEY/)
      expect(store.listProfiles('claude-code').some(profile => profile.name === 'AWS Bedrock')).toBe(false)
    })

    it('rejects secret envOverrides on update and keeps the previous profile unchanged', () => {
      const bridge = roundTripBridge()
      const { service, store } = makeService({ forceFallback, safeStorageBridge: bridge })
      const created = service.create(awsProfile({
        id: undefined,
        configDir: undefined,
        envOverrides: { AWS_REGION: 'us-east-1' }
      }))
      expect(() => service.update({
        ...store.getProfile(created.id!)!,
        envOverrides: { AWS_REGION: 'us-east-1', OPENAI_API_KEY: 'sk-should-not-store' }
      })).toThrow(/E_PROFILE_ENV_SECRET_FORBIDDEN:OPENAI_API_KEY/)
      expect(store.getProfile(created.id!)?.envOverrides).toEqual({ AWS_REGION: 'us-east-1' })
    })

    it('rejects legacy forbidden envOverrides at launch so old secret rows are never injected', () => {
      const { service } = makeService({ forceFallback, safeStorageBridge: roundTripBridge() })
      expect(() => service.buildLaunchPlan({
        profile: awsProfile({ envOverrides: { AWS_SECRET_ACCESS_KEY: 'secret' } }),
        chosenWorkdir: 'C:/work',
        l1State: LOCKED
      })).toThrow(/E_PROFILE_ENV_SECRET_FORBIDDEN:AWS_SECRET_ACCESS_KEY/)
    })

    it('still injects non-secret Bedrock launch envOverrides', () => {
      const { service } = makeService({ forceFallback, safeStorageBridge: roundTripBridge(false) })
      const created = service.create(awsProfile({ id: undefined }))
      const plan = service.buildLaunchPlan({ profile: created, chosenWorkdir: 'C:/work', l1State: LOCKED })
      expect(plan.env.CLAUDE_CODE_USE_BEDROCK).toBe('1')
      expect(plan.env.AWS_REGION).toBe('us-east-1')
      expect(plan.env.AWS_PROFILE).toBe('bedrock')
    })
  })
}
