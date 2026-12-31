import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { tabSessionSchema, type TabSession } from '@shared/schemas/tab-session'
import { TabSessionStore, type TabKvBackingStore } from './TabSessionStore'

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), 'devhub-tab-store-'))
}

function makeFallbackStore(): TabKvBackingStore {
  const map = new Map<string, unknown>()
  return {
    get: (key, defaultValue) => (map.has(key) ? map.get(key) : defaultValue),
    set: (key, value) => { map.set(key, JSON.parse(JSON.stringify(value))) }
  }
}

function makeStore(forceFallback: boolean, dbPath = join(tempDir(), 'tab-sessions.sqlite3')): TabSessionStore {
  return new TabSessionStore({
    dbPath,
    fallbackStore: makeFallbackStore(),
    forceFallback,
    now: () => 1_700_000_000_000
  })
}

function sampleSession(overrides: Partial<TabSession> = {}): TabSession {
  return tabSessionSchema.parse({
    id: randomUUID(),
    label: 'Claude · app',
    toolType: 'claude-code',
    cwd: 'C:/repo/app',
    terminalKind: 'wt',
    status: 'saved',
    sortIndex: 0,
    stableKey: 'stable-key-abc',
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    ...overrides
  })
}

describe('TabSession launch target compatibility', () => {
  it('keeps a legacy persisted row external while preserving an explicit managed target', () => {
    const legacy = sampleSession()
    const managed = sampleSession({ launchTarget: 'managed-workspace' })

    expect(legacy.launchTarget).toBe('external-terminal')
    expect(managed.launchTarget).toBe('managed-workspace')
  })
})

// Both backends must produce identical read/write results (05-spec §9 persistence equivalence).
for (const forceFallback of [false, true]) {
  const backendName = forceFallback ? 'electron-store fallback' : 'sqlite'
  describe(`TabSessionStore (${backendName})`, () => {
    it(`reports backend tag ${forceFallback ? "'electron-store'" : "'sqlite'"}`, () => {
      const store = makeStore(forceFallback)
      expect(store.backend()).toBe(forceFallback ? 'electron-store' : 'sqlite')
      store.close()
    })

    it('upserts and lists sessions sorted by sortIndex', () => {
      const store = makeStore(forceFallback)
      store.upsertSession(sampleSession({ id: '11111111-1111-4111-8111-111111111111', sortIndex: 2 }))
      store.upsertSession(sampleSession({ id: '22222222-2222-4222-8222-222222222222', sortIndex: 1 }))
      const list = store.listSessions()
      expect(list.map(s => s.id)).toEqual([
        '22222222-2222-4222-8222-222222222222',
        '11111111-1111-4111-8111-111111111111'
      ])
      store.close()
    })

    it('getSession / deleteSession round-trip', () => {
      const store = makeStore(forceFallback)
      const s = sampleSession()
      store.upsertSession(s)
      expect(store.getSession(s.id)?.id).toBe(s.id)
      expect(store.deleteSession(s.id)).toBe(true)
      expect(store.getSession(s.id)).toBeNull()
      store.close()
    })

    it('reorder applies new sortIndex values', () => {
      const store = makeStore(forceFallback)
      const a = sampleSession({ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', sortIndex: 0 })
      const b = sampleSession({ id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', sortIndex: 1 })
      store.upsertSession(a)
      store.upsertSession(b)
      const reordered = store.reorder([{ id: b.id, sortIndex: 0 }, { id: a.id, sortIndex: 1 }])
      expect(reordered.map(s => s.id)).toEqual([b.id, a.id])
      store.close()
    })

    it('groups round-trip sorted by sortIndex', () => {
      const store = makeStore(forceFallback)
      store.upsertGroup({ id: randomUUID(), name: 'G2', tabIds: [], sortIndex: 2, createdAt: 1, updatedAt: 1 })
      store.upsertGroup({ id: randomUUID(), name: 'G1', tabIds: [], sortIndex: 1, createdAt: 1, updatedAt: 1 })
      expect(store.listGroups().map(g => g.name)).toEqual(['G1', 'G2'])
      store.close()
    })

    it('keeps TabGroup.tabIds and TabSession.groupId synchronized when moving members', () => {
      const store = makeStore(forceFallback)
      const a = sampleSession({ id: '11111111-aaaa-4111-8111-111111111111' })
      const b = sampleSession({ id: '22222222-bbbb-4222-8222-222222222222', sortIndex: 1 })
      store.upsertSession(a)
      store.upsertSession(b)
      const firstId = '33333333-cccc-4333-8333-333333333333'
      const secondId = '44444444-dddd-4444-8444-444444444444'

      store.upsertGroup({ id: firstId, name: 'First', tabIds: [a.id], sortIndex: 0, createdAt: 1, updatedAt: 1 })
      store.upsertGroup({ id: secondId, name: 'Second', tabIds: [a.id, b.id], sortIndex: 1, createdAt: 1, updatedAt: 1 })

      expect(store.listGroups().find(group => group.id === firstId)?.tabIds).toEqual([])
      expect(store.listGroups().find(group => group.id === secondId)?.tabIds).toEqual([a.id, b.id])
      expect(store.getSession(a.id)?.groupId).toBe(secondId)
      expect(store.getSession(b.id)?.groupId).toBe(secondId)
      store.close()
    })

    it('deletes a group without deleting its sessions', () => {
      const store = makeStore(forceFallback)
      const session = sampleSession({ id: '55555555-eeee-4555-8555-555555555555' })
      const groupId = '66666666-ffff-4666-8666-666666666666'
      store.upsertSession(session)
      store.upsertGroup({ id: groupId, name: 'Keep sessions', tabIds: [session.id], sortIndex: 0, createdAt: 1, updatedAt: 1 })

      expect(store.deleteGroup(groupId)).toBe(true)
      expect(store.listGroups()).toEqual([])
      expect(store.getSession(session.id)?.groupId).toBeUndefined()
      expect(store.getSession(session.id)?.id).toBe(session.id)
      store.close()
    })

    it('removes a deleted session from every group membership list', () => {
      const store = makeStore(forceFallback)
      const session = sampleSession({ id: '77777777-aaaa-4777-8777-777777777777' })
      const groupId = '88888888-bbbb-4888-8888-888888888888'
      store.upsertSession(session)
      store.upsertGroup({ id: groupId, name: 'Cleanup', tabIds: [session.id], sortIndex: 0, createdAt: 1, updatedAt: 1 })

      expect(store.deleteSession(session.id)).toBe(true)
      expect(store.listGroups()[0]?.tabIds).toEqual([])
      store.close()
    })

    it('rejects a group that references an unknown session', () => {
      const store = makeStore(forceFallback)
      expect(() => store.upsertGroup({
        id: '99999999-cccc-4999-8999-999999999999',
        name: 'Invalid',
        tabIds: ['aaaaaaaa-dddd-4aaa-8aaa-aaaaaaaaaaaa'],
        sortIndex: 0,
        createdAt: 1,
        updatedAt: 1
      })).toThrow('E_TAB_GROUP_UNKNOWN_TAB')
      store.close()
    })

    it('upsert stamps updatedAt (display-only epoch)', () => {
      const store = makeStore(forceFallback)
      const saved = store.upsertSession(sampleSession({ updatedAt: 1 }))
      expect(saved.updatedAt).toBe(1_700_000_000_000)
      store.close()
    })
  })
}

// source: 05-spec §8 ASSERT_TAB_PERSIST_RELAUNCH ('重启 DevHub 后…') / §9 ('重启进程模拟：重新实例化
// store + hydrate'). The persistence-survives-restart leg: write N sessions, CLOSE the store, then open a
// FRESH store on the SAME backing storage and assert the sessions read back intact (so the relaunch path
// has data to act on after a real restart). Run for BOTH backends.
describe('TabSessionStore restart survival (re-instantiate store + hydrate, 05-spec §8/§9)', () => {
  it('sqlite: sessions written to a dbPath are read back by a fresh store on the SAME path', () => {
    const dbPath = join(tempDir(), 'tab-sessions.sqlite3')
    const first = new TabSessionStore({ dbPath, fallbackStore: makeFallbackStore(), forceFallback: false, now: () => 1_700_000_000_000 })
    expect(first.backend()).toBe('sqlite')
    const a = sampleSession({ id: '55555555-5555-4555-8555-555555555555', sortIndex: 0, label: 'Claude · alpha', cwd: 'C:/repo/alpha' })
    const b = sampleSession({ id: '66666666-6666-4666-8666-666666666666', sortIndex: 1, label: 'Codex · beta', toolType: 'codex', cwd: 'C:/repo/beta', dangerFlags: { skipPermissions: false, yolo: false, fullAccess: true } })
    first.upsertSession(a)
    first.upsertSession(b)
    first.close() // simulate DevHub shutdown.

    // simulate restart: a brand-new store instance pointed at the SAME db file.
    const reopened = new TabSessionStore({ dbPath, fallbackStore: makeFallbackStore(), forceFallback: false, now: () => 1_700_000_000_000 })
    const restored = reopened.listSessions()
    expect(restored.map(s => s.id)).toEqual([a.id, b.id])
    expect(reopened.getSession(b.id)?.dangerFlags.fullAccess).toBe(true)
    expect(reopened.getSession(b.id)?.cwd).toBe('C:/repo/beta')
    reopened.close()
  })

  it('electron-store fallback: sessions survive across re-instantiation on a SHARED backing store', () => {
    // a SHARED backing map = the persisted electron-store file surviving the restart.
    const shared = makeFallbackStore()
    const dbPath = join(tempDir(), 'tab-sessions.sqlite3')
    const first = new TabSessionStore({ dbPath, fallbackStore: shared, forceFallback: true, now: () => 1_700_000_000_000 })
    expect(first.backend()).toBe('electron-store')
    const a = sampleSession({ id: '77777777-7777-4777-8777-777777777777', sortIndex: 0 })
    const b = sampleSession({ id: '88888888-8888-4888-8888-888888888888', sortIndex: 1, toolType: 'codex' })
    first.upsertSession(a)
    first.upsertSession(b)
    first.close()

    const reopened = new TabSessionStore({ dbPath, fallbackStore: shared, forceFallback: true, now: () => 1_700_000_000_000 })
    const restored = reopened.listSessions()
    expect(restored.map(s => s.id).sort()).toEqual([a.id, b.id].sort())
    reopened.close()
  })
})

describe('TabSessionStore fallback bootstrap into sqlite', () => {
  it('restores the last fallback snapshot when sqlite becomes available with no existing database', () => {
    const dbPath = join(tempDir(), 'tab-sessions.sqlite3')
    const fallbackStore = makeFallbackStore()
    const session = sampleSession({
      id: 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa',
      stableKey: 'fallback-bootstrap'
    })
    const fallback = new TabSessionStore({
      dbPath,
      fallbackStore,
      forceFallback: true,
      now: () => 1_700_000_000_000
    })
    fallback.upsertSession(session)
    fallback.upsertGroup({
      id: 'bbbbbbbb-1111-4111-8111-bbbbbbbbbbbb',
      name: 'Recovered group',
      tabIds: [session.id],
      sortIndex: 0,
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_000
    })
    fallback.close()

    const sqlite = new TabSessionStore({
      dbPath,
      fallbackStore,
      now: () => 1_700_000_000_001
    })

    expect(sqlite.backend()).toBe('sqlite')
    expect(sqlite.listSessions().map(item => item.id)).toEqual([session.id])
    expect(sqlite.listGroups().map(group => ({ name: group.name, tabIds: group.tabIds }))).toEqual([
      { name: 'Recovered group', tabIds: [session.id] }
    ])
    expect(existsSync(`${dbPath}.fallback-restore-pending`)).toBe(false)
    sqlite.close()
  })

  it('keeps a durable restore marker after failure and retries on the next startup', () => {
    const dbPath = join(tempDir(), 'tab-sessions.sqlite3')
    const fallbackStore = makeFallbackStore()
    const session = sampleSession({
      id: 'dddddddd-1111-4111-8111-dddddddddddd',
      stableKey: 'fallback-retry'
    })
    const fallback = new TabSessionStore({
      dbPath,
      fallbackStore,
      forceFallback: true,
      now: () => 1_700_000_000_000
    })
    fallback.upsertSession(session)
    fallback.close()

    const prototype = TabSessionStore.prototype as unknown as { restoreFallbackStateToSqlite(): void }
    const originalRestore = prototype.restoreFallbackStateToSqlite
    const failedAttempt = (() => {
      prototype.restoreFallbackStateToSqlite = () => { throw new Error('SQLITE_IOERR: restore failed') }
      try {
        return new TabSessionStore({ dbPath, fallbackStore, now: () => 1_700_000_000_001 })
      } finally {
        prototype.restoreFallbackStateToSqlite = originalRestore
      }
    })()

    expect(failedAttempt.backend()).toBe('electron-store')
    expect(failedAttempt.getSession(session.id)?.id).toBe(session.id)
    expect(existsSync(`${dbPath}.fallback-restore-pending`)).toBe(true)
    failedAttempt.close()

    const retried = new TabSessionStore({ dbPath, fallbackStore, now: () => 1_700_000_000_002 })
    expect(retried.backend()).toBe('sqlite')
    expect(retried.getSession(session.id)?.id).toBe(session.id)
    expect(existsSync(`${dbPath}.fallback-restore-pending`)).toBe(false)
    retried.close()
  })

  it('keeps a healthy existing sqlite database authoritative over stale fallback data', () => {
    const dbPath = join(tempDir(), 'tab-sessions.sqlite3')
    const fallbackStore = makeFallbackStore()
    const sqliteSession = sampleSession({
      id: 'eeeeeeee-1111-4111-8111-eeeeeeeeeeee',
      stableKey: 'sqlite-authoritative'
    })
    const initial = new TabSessionStore({ dbPath, fallbackStore, now: () => 1_700_000_000_000 })
    initial.upsertSession(sqliteSession)
    initial.close()
    fallbackStore.set('tabSessions', [sampleSession({
      id: 'ffffffff-1111-4111-8111-ffffffffffff',
      stableKey: 'stale-fallback'
    })])

    const reopened = new TabSessionStore({ dbPath, fallbackStore, now: () => 1_700_000_000_001 })
    expect(reopened.listSessions().map(session => session.id)).toEqual([sqliteSession.id])
    expect((fallbackStore.get('tabSessions', []) as TabSession[]).map(session => session.id)).toEqual([sqliteSession.id])
    reopened.close()
  })
})

describe('TabSessionStore parity across backends', () => {
  it('sqlite and electron-store yield identical read results for the same writes', () => {
    const sqlite = makeStore(false)
    const fallback = makeStore(true)
    const session = sampleSession({ id: '33333333-3333-4333-8333-333333333333', dangerFlags: { skipPermissions: true, yolo: false, fullAccess: false } })
    sqlite.upsertSession(session)
    fallback.upsertSession(session)
    expect(sqlite.getSession(session.id)).toEqual(fallback.getSession(session.id))
    sqlite.close()
    fallback.close()
  })
})

describe('TabSessionStore runtime sqlite write fallback (05-spec task-state non-degradable)', () => {
  it('switches backend observably and preserves earlier sessions when sqlite fails after startup', () => {
    const fallbackStore = makeFallbackStore()
    const store = new TabSessionStore({
      dbPath: join(tempDir(), 'tab-sessions.sqlite3'),
      fallbackStore,
      now: () => 1_700_000_000_000
    })
    const first = sampleSession({ id: '99999999-9999-4999-8999-999999999991', stableKey: 'runtime-a' })
    const second = sampleSession({ id: '99999999-9999-4999-8999-999999999992', stableKey: 'runtime-b', sortIndex: 1 })
    store.upsertSession(first)

    const internals = store as unknown as { withDatabase: () => never }
    internals.withDatabase = () => { throw new Error('SQLITE_IOERR: write failed') }
    store.upsertSession(second)

    expect(store.backend()).toBe('electron-store')
    expect(store.backendError()).toContain('SQLITE_IOERR')
    expect(store.listSessions().map(session => session.id)).toEqual([first.id, second.id])
    store.close()
  })
})

describe('TabSessionStore corruption recovery (05-spec §7) — no data loss, no crash', () => {
  it('renames a corrupt db to .bak.<ts>, reports recovered, and restores the mirrored fallback', () => {
    const dir = tempDir()
    const dbPath = join(dir, 'tab-sessions.sqlite3')
    const fallbackStore = makeFallbackStore()
    const session = sampleSession({
      id: 'cccccccc-1111-4111-8111-cccccccccccc',
      stableKey: 'corruption-recovery'
    })
    const fallback = new TabSessionStore({
      dbPath,
      fallbackStore,
      forceFallback: true,
      now: () => 1_700_000_000_000
    })
    fallback.upsertSession(session)
    fallback.close()
    // write a non-sqlite file so integrity_check fails (REAL corruption, not a mock).
    writeFileSync(dbPath, 'this is not a valid sqlite database file', 'utf8')
    const store = new TabSessionStore({ dbPath, fallbackStore, now: () => 1_700_000_000_000 })
    // never crashed; reports recovered with a backup path.
    expect(store.report().status).toBe('recovered')
    expect(store.report().backupPath).toBe(`${dbPath}.bak.1700000000000`)
    // fresh sqlite state is restored from the last mirrored fallback instead of erasing it.
    expect(store.listSessions().map(item => item.id)).toEqual([session.id])
    const s = sampleSession()
    store.upsertSession(s)
    expect(store.getSession(s.id)?.id).toBe(s.id)
    store.close()
  })
})

describe('TabSessionStore version migration (tabSessionVersion)', () => {
  it('backfills new optional fields on an old fallback snapshot missing them', () => {
    const map = new Map<string, unknown>()
    // an old snapshot: missing dangerFlags/envSnapshot/extraArgs/sortIndex (pre-migration shape).
    map.set('tabSessions', [{
      id: '44444444-4444-4444-8444-444444444444',
      label: 'Legacy',
      toolType: 'codex',
      cwd: '/legacy',
      terminalKind: 'cmd',
      status: 'saved',
      stableKey: 'legacy-key',
      createdAt: 1,
      updatedAt: 1
    }])
    const fallbackStore: TabKvBackingStore = {
      get: (key, defaultValue) => (map.has(key) ? map.get(key) : defaultValue),
      set: (key, value) => { map.set(key, JSON.parse(JSON.stringify(value))) }
    }
    const store = new TabSessionStore({
      dbPath: join(tempDir(), 'tab-sessions.sqlite3'),
      fallbackStore,
      forceFallback: true,
      now: () => 1_700_000_000_000
    })
    const sessions = store.listSessions()
    expect(sessions).toHaveLength(1)
    expect(sessions[0].dangerFlags).toEqual({ skipPermissions: false, yolo: false, fullAccess: false })
    expect(sessions[0].envSnapshot).toEqual({})
    expect(sessions[0].extraArgs).toEqual([])
    expect(sessions[0].sortIndex).toBe(0)
    // version stamp written.
    expect(map.get('tabSessionVersion')).toBe('1')
    store.close()
  })
})
