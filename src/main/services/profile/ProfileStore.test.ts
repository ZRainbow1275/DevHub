import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { safeStorage } from 'electron'
import { profileSchema, type Profile } from '@shared/schemas/profile'
import { ProfileStore, type ProfileKvBackingStore } from './ProfileStore'

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), 'devhub-profile-store-'))
}

function makeFallbackStore(): ProfileKvBackingStore {
  const map = new Map<string, unknown>()
  return {
    get: (key, defaultValue) => (map.has(key) ? map.get(key) : defaultValue),
    set: (key, value) => { map.set(key, JSON.parse(JSON.stringify(value))) }
  }
}

// Real round-trip safeStorage bridge (no global mock): encrypt prefixes 'rt:', decrypt strips it. Lets the
// test prove encrypt-at-rest AND decrypt-recoverability with the SAME crypto (finding #23 strengthening).
type RoundTripBridge = Pick<typeof safeStorage, 'encryptString' | 'decryptString' | 'isEncryptionAvailable'>
function roundTripBridge(available = true): RoundTripBridge {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (plain: string) => Buffer.from(`rt:${plain}`, 'utf8'),
    decryptString: (buf: Buffer) => buf.toString('utf8').replace(/^rt:/, '')
  } as RoundTripBridge
}

function makeStore(forceFallback: boolean, bridge?: RoundTripBridge): ProfileStore {
  return new ProfileStore({
    dbPath: join(tempDir(), 'profiles.sqlite3'),
    fallbackStore: makeFallbackStore(),
    forceFallback,
    now: () => 1700000000000,
    safeStorageBridge: bridge
  })
}

function sampleProfile(id: string): Profile {
  return profileSchema.parse({
    id,
    targetCli: 'claude-code',
    name: `Profile ${id}`,
    configDir: 'C:/Users/x/.claude-profiles/aws',
    envOverrides: { CLAUDE_CODE_USE_BEDROCK: '1' },
    mcpIds: ['mcp-a', 'mcp-b'],
    skillIds: ['skill-x'],
    sortIndex: 0
  })
}

// CRUD equivalence across both backends (04-spec §3.6 / §9 persistence equivalence).
for (const forceFallback of [false, true]) {
  const backendName = forceFallback ? 'electron-store fallback' : 'sqlite'
  describe(`ProfileStore (${backendName})`, () => {
    it(`reports backend tag ${forceFallback ? "'electron-store'" : "'sqlite'"}`, () => {
      const store = makeStore(forceFallback)
      expect(store.backend()).toBe(forceFallback ? 'electron-store' : 'sqlite')
      store.close()
    })

    it('upserts and lists profiles sorted by sortIndex', () => {
      const store = makeStore(forceFallback)
      store.upsertProfile(sampleProfile('claude-a'))
      store.upsertProfile({ ...sampleProfile('claude-b'), sortIndex: -1 })
      const list = store.listProfiles('claude-code')
      expect(list.map(p => p.id)).toEqual(['claude-b', 'claude-a'])
      store.close()
    })

    it('replaces mcp and skill associations as whole sets', () => {
      const store = makeStore(forceFallback)
      store.upsertProfile(sampleProfile('claude-a'))
      store.replaceMcpRefs('claude-a', [
        { profileId: 'claude-a', targetCli: 'claude-code', mcpId: 'mcp-1', sortIndex: 0 },
        { profileId: 'claude-a', targetCli: 'claude-code', mcpId: 'mcp-2', sortIndex: 1 }
      ])
      expect(store.listMcpRefs('claude-a').map(r => r.mcpId)).toEqual(['mcp-1', 'mcp-2'])
      store.replaceMcpRefs('claude-a', [{ profileId: 'claude-a', targetCli: 'claude-code', mcpId: 'mcp-3', sortIndex: 0 }])
      expect(store.listMcpRefs('claude-a').map(r => r.mcpId)).toEqual(['mcp-3'])
      store.close()
    })

    it('stores and reads cli_state (last-used)', () => {
      const store = makeStore(forceFallback)
      store.setCliState({ targetCli: 'claude-code', lastUsedProfileId: 'claude-a', lastUsedAt: 1700000000000 })
      expect(store.getCliState('claude-code')?.lastUsedProfileId).toBe('claude-a')
      store.close()
    })

    it('deletes a profile and cascades its associations', () => {
      const store = makeStore(forceFallback)
      store.upsertProfile(sampleProfile('claude-a'))
      store.upsertProfile(sampleProfile('claude-b'))
      store.replaceMcpRefs('claude-a', [{ profileId: 'claude-a', targetCli: 'claude-code', mcpId: 'mcp-1', sortIndex: 0 }])
      expect(store.deleteProfile('claude-a')).toBe(true)
      expect(store.getProfile('claude-a')).toBeNull()
      expect(store.listMcpRefs('claude-a')).toEqual([])
      expect(store.getProfile('claude-b')).not.toBeNull()
      store.close()
    })

    it('NO-API-KEY-UI: rejects API-key-like envOverrides before persistence', () => {
      const store = makeStore(forceFallback, roundTripBridge())
      expect(() => store.upsertProfile(profileSchema.parse({
        id: 'claude-a',
        targetCli: 'claude-code',
        name: 'leaky',
        envOverrides: { ANTHROPIC_API_KEY: 'sk-secret-plain' }
      }))).toThrow(/E_PROFILE_ENV_SECRET_FORBIDDEN:ANTHROPIC_API_KEY/)
      expect(store.getProfile('claude-a')).toBeNull()
      store.close()
    })

    it('NO-API-KEY-UI: rejects cloud access credential envOverrides before persistence', () => {
      const store = makeStore(forceFallback, roundTripBridge(false))
      expect(() => store.upsertProfile(profileSchema.parse({
        id: 'claude-a',
        targetCli: 'claude-code',
        name: 'leaky',
        envOverrides: { AWS_ACCESS_KEY_ID: 'AKIA...', AWS_SECRET_ACCESS_KEY: 'secret' }
      }))).toThrow(/AWS_ACCESS_KEY_ID,AWS_SECRET_ACCESS_KEY/)
      expect(store.getProfile('claude-a')).toBeNull()
      store.close()
    })

    it('allows non-secret launch envOverrides used by Bedrock profiles', () => {
      const store = makeStore(forceFallback)
      const stored = store.upsertProfile(profileSchema.parse({
        id: 'claude-a',
        targetCli: 'claude-code',
        name: 'bedrock',
        envOverrides: { CLAUDE_CODE_USE_BEDROCK: '1', AWS_REGION: 'us-east-1', AWS_PROFILE: 'bedrock' }
      }))
      expect(stored.envOverrides).toEqual({ CLAUDE_CODE_USE_BEDROCK: '1', AWS_REGION: 'us-east-1', AWS_PROFILE: 'bedrock' })
      store.close()
    })

    it('back-compat: an old snapshot missing new fields still parses', () => {
      const fallback = makeFallbackStore()
      // Seed a minimal legacy-shaped profile blob (only id/targetCli/name).
      fallback.set('profiles', [{ id: 'claude-old', targetCli: 'claude-code', name: 'legacy' }])
      const store = new ProfileStore({
        dbPath: join(tempDir(), 'profiles.sqlite3'),
        fallbackStore: fallback,
        forceFallback: true
      })
      const list = store.listProfiles()
      expect(list).toHaveLength(1)
      expect(list[0].icon).toBe('Sparkles') // defaulted
      expect(list[0].workdirPolicy).toBe('per-launch-prompt') // defaulted
      expect(list[0].launchTarget).toBe('external-terminal') // preserve pre-managed-workspace behavior
      store.close()
    })
  })
}

describe('ProfileStore — sqlite and fallback produce equivalent reads', () => {
  it('the same upsert sequence yields equal listProfiles output on both backends', () => {
    const sqlite = makeStore(false)
    const fallback = makeStore(true)
    for (const store of [sqlite, fallback]) {
      store.upsertProfile(sampleProfile('claude-a'))
      store.upsertProfile({ ...sampleProfile('claude-b'), sortIndex: 2 })
    }
    const normalize = (store: ProfileStore) => store.listProfiles('claude-code').map(p => ({ id: p.id, name: p.name, sortIndex: p.sortIndex }))
    expect(normalize(sqlite)).toEqual(normalize(fallback))
    sqlite.close()
    fallback.close()
  })
})

describe('ProfileStore — fallback bootstrap into sqlite preserves persisted profiles', () => {
  it('restores the last fallback snapshot when sqlite becomes available with no existing database', () => {
    const dbPath = join(tempDir(), 'profiles.sqlite3')
    const fallbackStore = makeFallbackStore()
    const fallback = new ProfileStore({
      dbPath,
      fallbackStore,
      forceFallback: true,
      now: () => 1700000000000
    })
    const profileId = 'claude-fallback-bootstrap'
    fallback.upsertProfile(sampleProfile(profileId))
    fallback.replaceMcpRefs(profileId, [{
      profileId,
      targetCli: 'claude-code',
      mcpId: 'mcp-bootstrap',
      sortIndex: 0
    }])
    fallback.replaceSkillRefs(profileId, [{
      profileId,
      targetCli: 'claude-code',
      skillId: 'skill-bootstrap',
      sortIndex: 0
    }])
    fallback.setCliState({ targetCli: 'claude-code', lastUsedProfileId: profileId, lastUsedAt: 1700000000000 })
    fallback.close()

    const sqlite = new ProfileStore({
      dbPath,
      fallbackStore,
      now: () => 1700000000001
    })

    expect(sqlite.backend()).toBe('sqlite')
    expect(sqlite.getProfile(profileId)?.id).toBe(profileId)
    expect(sqlite.listMcpRefs(profileId).map(ref => ref.mcpId)).toEqual(['mcp-bootstrap'])
    expect(sqlite.listSkillRefs(profileId).map(ref => ref.skillId)).toEqual(['skill-bootstrap'])
    expect(sqlite.getCliState('claude-code')?.lastUsedProfileId).toBe(profileId)
    expect(existsSync(`${dbPath}.fallback-restore-pending`)).toBe(false)
    sqlite.close()
  })

  it('keeps a durable restore marker after failure and retries on the next startup', () => {
    const dbPath = join(tempDir(), 'profiles.sqlite3')
    const fallbackStore = makeFallbackStore()
    const profileId = 'claude-fallback-retry'
    const fallback = new ProfileStore({
      dbPath,
      fallbackStore,
      forceFallback: true,
      now: () => 1700000000000
    })
    fallback.upsertProfile(sampleProfile(profileId))
    fallback.close()

    const prototype = ProfileStore.prototype as unknown as { restoreFallbackStateToSqlite(): void }
    const originalRestore = prototype.restoreFallbackStateToSqlite
    const failedAttempt = (() => {
      prototype.restoreFallbackStateToSqlite = () => { throw new Error('SQLITE_IOERR: restore failed') }
      try {
        return new ProfileStore({ dbPath, fallbackStore, now: () => 1700000000001 })
      } finally {
        prototype.restoreFallbackStateToSqlite = originalRestore
      }
    })()

    expect(failedAttempt.backend()).toBe('electron-store')
    expect(failedAttempt.getProfile(profileId)?.id).toBe(profileId)
    expect(existsSync(`${dbPath}.fallback-restore-pending`)).toBe(true)
    failedAttempt.close()

    const retried = new ProfileStore({ dbPath, fallbackStore, now: () => 1700000000002 })
    expect(retried.backend()).toBe('sqlite')
    expect(retried.getProfile(profileId)?.id).toBe(profileId)
    expect(existsSync(`${dbPath}.fallback-restore-pending`)).toBe(false)
    retried.close()
  })

  it('keeps a healthy existing sqlite database authoritative over stale fallback data', () => {
    const dbPath = join(tempDir(), 'profiles.sqlite3')
    const fallbackStore = makeFallbackStore()
    const sqliteProfile = sampleProfile('claude-sqlite-authoritative')
    const initial = new ProfileStore({ dbPath, fallbackStore, now: () => 1700000000000 })
    initial.upsertProfile(sqliteProfile)
    initial.close()
    fallbackStore.set('profiles', [sampleProfile('claude-stale-fallback')])

    const reopened = new ProfileStore({ dbPath, fallbackStore, now: () => 1700000000001 })
    expect(reopened.listProfiles('claude-code').map(profile => profile.id)).toEqual([sqliteProfile.id])
    expect((fallbackStore.get('profiles', []) as Profile[]).map(profile => profile.id)).toEqual([sqliteProfile.id])
    reopened.close()
  })
})

describe('ProfileStore — runtime sqlite failure falls back without dropping mirrored state', () => {
  it('switches backend observably and persists profile/ref writes through electron-store', () => {
    const fallbackStore = makeFallbackStore()
    const store = new ProfileStore({
      dbPath: join(tempDir(), 'profiles.sqlite3'),
      fallbackStore,
      now: () => 1700000000000
    })
    const profileId = 'claude-runtime-fallback'
    const profile = sampleProfile(profileId)
    store.upsertProfile(profile)
    store.replaceMcpRefs(profileId, [{
      profileId,
      targetCli: 'claude-code',
      mcpId: 'mcp-before-failure',
      sortIndex: 0
    }])

    const internals = store as unknown as { withDatabase: () => never }
    internals.withDatabase = () => { throw new Error('SQLITE_FULL: disk full') }
    store.replaceSkillRefs(profileId, [{
      profileId,
      targetCli: 'claude-code',
      skillId: 'skill-after-failure',
      sortIndex: 0
    }])

    expect(store.backend()).toBe('electron-store')
    expect(store.backendError()).toContain('SQLITE_FULL')
    expect(store.getProfile(profileId)?.id).toBe(profileId)
    expect(store.listMcpRefs(profileId).map(ref => ref.mcpId)).toEqual(['mcp-before-failure'])
    expect(store.listSkillRefs(profileId).map(ref => ref.skillId)).toEqual(['skill-after-failure'])
    store.close()
  })
})

// source: finding #22 — corrupt-DB recovery must be OBSERVABLE (report()), not a silent discard.
describe('ProfileStore — corrupt-DB recovery is observable via report()', () => {
  it('a healthy/new store reports status ok', () => {
    const store = makeStore(false)
    store.upsertProfile(sampleProfile('claude-a'))
    expect(store.report().status).toBe('ok')
    expect(store.report().backupPath).toBeNull()
    store.close()
  })

  it('a corrupt sqlite file is moved aside and report() records status=recovered + backupPath', () => {
    const dbPath = join(tempDir(), 'profiles.sqlite3')
    const fallbackStore = makeFallbackStore()
    const fallback = new ProfileStore({
      dbPath,
      fallbackStore,
      forceFallback: true,
      now: () => 1700000000000
    })
    fallback.upsertProfile(sampleProfile('claude-recovered'))
    fallback.close()
    // Write a non-sqlite byte sequence so integrity_check fails (cannot open as a valid DB).
    writeFileSync(dbPath, 'not-a-sqlite-database-corrupt-bytes', 'utf8')
    const store = new ProfileStore({
      dbPath,
      fallbackStore,
      now: () => 1700000000000
    })
    const report = store.report()
    expect(report.status).toBe('recovered')
    expect(report.backupPath).toBe(`${dbPath}.bak.1700000000000`)
    expect(report.error).not.toBeNull()
    // The fresh DB is repopulated from the last mirrored fallback snapshot instead of erasing it.
    expect(store.listProfiles().map(profile => profile.id)).toEqual(['claude-recovered'])
    store.upsertProfile(sampleProfile('claude-a'))
    expect(store.getProfile('claude-a')).not.toBeNull()
    store.close()
  })
})
