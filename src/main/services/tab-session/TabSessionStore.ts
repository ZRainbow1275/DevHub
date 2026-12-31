import { existsSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { Database as DatabaseHandle } from 'better-sqlite3'
import { isConfirmedSqliteCorruptionError, loadBetterSqlite } from '../sqlite/betterSqliteLoader'
import {
  tabGroupSchema,
  tabSessionSchema,
  type TabGroup,
  type TabSession
} from '@shared/schemas/tab-session'

// source: 05-spec §3 / §5.2 / §7 — F4 TabSession persistence. Modeled on SQLiteTaskQueueStore +
// ProfileStore: better-sqlite3 primary (WAL + integrity_check corruption recovery -> .bak.<ts> +
// status 'recovered', never crash; per-operation open/close so no persistent native handle locks the
// file on Windows), electron-store fallback in the shared devhub-r8-runtime store under tabSessions /
// tabGroups keys (mirrors getDrawerState/setDrawerState), with a tabSessionVersion migration like
// drawerLayoutVersion. task-state is NON-DEGRADABLE (Q-21.B.2): a write persists if EITHER backend
// works; it only errors when both are unavailable. Read normalizes + version-migrates; write stamps
// updatedAt (epoch wall-clock, display-only — all timing math uses the monotonic clock elsewhere).

export type TabStorageBackend = 'sqlite' | 'electron-store'
export type TabIntegrityStatus = 'ok' | 'recovered'

// tabSessionVersion: current persisted-shape version. Bumped only when the stored shape changes in a
// way the optional-field defaults cannot transparently absorb. drawerLayoutVersion is the precedent.
export const TAB_SESSION_CURRENT_VERSION = '1'

const FALLBACK_SESSIONS_KEY = 'tabSessions'
const FALLBACK_GROUPS_KEY = 'tabGroups'
const FALLBACK_VERSION_KEY = 'tabSessionVersion'
const SQLITE_RESTORE_PENDING_SUFFIX = '.fallback-restore-pending'

export interface TabIntegrityReport {
  status: TabIntegrityStatus
  checkedAt: number
  dbPath: string
  backupPath: string | null
  error: string | null
}

// Minimal electron-store-shaped backing store so the fallback can be injected in tests (shared with
// the devhub-r8-runtime store in production).
export interface TabKvBackingStore {
  get(key: string, defaultValue?: unknown): unknown
  set(key: string, value: unknown): void
}

export interface TabSessionStoreOptions {
  // Absolute path to tab-sessions.sqlite3 (userData). When better-sqlite3 is unavailable the store
  // falls back to the electron-store backing store.
  dbPath: string
  // electron-store ('devhub-r8-runtime') backing store used for the fallback path and shared by R8.
  fallbackStore: TabKvBackingStore
  now?: () => number
  // Test seam: force the electron-store fallback even when better-sqlite3 is available.
  forceFallback?: boolean
}

interface PayloadRow {
  payload: string
}

export class TabSessionStore {
  private readonly now: () => number
  private readonly options: TabSessionStoreOptions
  private useSqlite: boolean
  private resolvedBackend: TabStorageBackend
  private runtimeFallbackError: string | null = null
  private integrityChecked = false
  private integrityReport: TabIntegrityReport

  constructor(options: TabSessionStoreOptions) {
    this.options = options
    this.now = options.now ?? (() => Date.now())
    this.integrityReport = {
      status: 'ok',
      checkedAt: 0,
      dbPath: options.dbPath,
      backupPath: null,
      error: null
    }
    this.useSqlite = this.probeSqlite()
    this.resolvedBackend = this.useSqlite ? 'sqlite' : 'electron-store'
    // task-state is NON-DEGRADABLE (Q-21.B.2): the fallback backing store is always present, so a
    // missing native binding degrades to electron-store but NEVER silently drops a write.
    this.migrateIfNeeded()
    if (this.useSqlite) {
      try {
        if (this.isFallbackRestorePending()) {
          this.restoreFallbackStateToSqlite()
          this.clearFallbackRestorePending()
        }
        this.mirrorCurrentStateToFallback()
      } catch (error) {
        this.switchToFallback(error)
      }
    }
  }

  backend(): TabStorageBackend {
    return this.resolvedBackend
  }

  backendError(): string | null {
    return this.runtimeFallbackError
  }

  report(): TabIntegrityReport {
    return { ...this.integrityReport }
  }

  // --- sessions ---

  listSessions(): TabSession[] {
    return this.readSessions().sort((left, right) => left.sortIndex - right.sortIndex)
  }

  getSession(id: string): TabSession | null {
    return this.readSessions().find(session => session.id === id) ?? null
  }

  // upsert stamps updatedAt (epoch wall-clock, display-only) and persists to whichever backend works.
  upsertSession(input: TabSession): TabSession {
    const session = tabSessionSchema.parse({ ...input, updatedAt: this.now() })
    return this.writeWithFallback(
      () => this.withDatabase(db => {
        this.upsertSessionRows(db, [session])
        return session
      }),
      () => {
        const next = this.readFallbackSessions().filter(item => item.id !== session.id)
        next.push(session)
        this.options.fallbackStore.set(FALLBACK_SESSIONS_KEY, next)
        return session
      }
    )
  }

  deleteSession(id: string): boolean {
    const sessions = this.readSessions()
    const groups = this.readGroups()
    const existed = sessions.some(session => session.id === id)
    const now = this.now()
    const nextSessions = sessions.filter(session => session.id !== id)
    const nextGroups = groups.map(group => {
      if (!group.tabIds.includes(id)) return group
      return tabGroupSchema.parse({
        ...group,
        tabIds: group.tabIds.filter(tabId => tabId !== id),
        updatedAt: now
      })
    })
    const groupChanged = nextGroups.some((group, index) => group !== groups[index])
    if (!existed && !groupChanged) return false

    return this.writeWithFallback(
      () => this.withDatabase(db => {
        const write = db.transaction(() => {
          db.prepare('DELETE FROM tab_sessions WHERE id = ?').run(id)
          this.upsertGroupRows(db, nextGroups)
        })
        write()
        return existed
      }),
      () => {
        this.options.fallbackStore.set(FALLBACK_SESSIONS_KEY, nextSessions)
        this.options.fallbackStore.set(FALLBACK_GROUPS_KEY, nextGroups)
        return existed
      }
    )
  }

  // reorder applies new sortIndex values (panel order / relaunch order). Unknown ids are ignored.
  reorder(order: Array<{ id: string; sortIndex: number }>): TabSession[] {
    const indexById = new Map(order.map(entry => [entry.id, entry.sortIndex]))
    for (const session of this.readSessions()) {
      const sortIndex = indexById.get(session.id)
      if (sortIndex === undefined || sortIndex === session.sortIndex) continue
      this.upsertSession({ ...session, sortIndex })
    }
    return this.listSessions()
  }

  // --- groups ---

  listGroups(): TabGroup[] {
    return this.readGroups().sort((left, right) => left.sortIndex - right.sortIndex)
  }

  upsertGroup(input: TabGroup): TabGroup {
    const now = this.now()
    const sessions = this.readSessions()
    const groups = this.readGroups()
    const existing = groups.find(candidate => candidate.id === input.id)
    const tabIds = [...new Set(input.tabIds)]
    const knownTabIds = new Set(sessions.map(session => session.id))
    const unknownTabId = tabIds.find(tabId => !knownTabIds.has(tabId))
    if (unknownTabId) {
      throw Object.assign(new Error(`E_TAB_GROUP_UNKNOWN_TAB:${unknownTabId}`), { code: 'E_VALIDATION' })
    }

    const group = tabGroupSchema.parse({
      ...input,
      tabIds,
      createdAt: existing?.createdAt ?? input.createdAt,
      updatedAt: now
    })
    const selectedIds = new Set(tabIds)
    const nextGroups = groups
      .filter(candidate => candidate.id !== group.id)
      .map(candidate => {
        const filteredTabIds = candidate.tabIds.filter(tabId => !selectedIds.has(tabId))
        if (filteredTabIds.length === candidate.tabIds.length) return candidate
        return tabGroupSchema.parse({ ...candidate, tabIds: filteredTabIds, updatedAt: now })
      })
    nextGroups.push(group)
    nextGroups.sort((left, right) => left.sortIndex - right.sortIndex)

    const nextSessions = sessions.map(session => {
      const nextGroupId = selectedIds.has(session.id)
        ? group.id
        : session.groupId === group.id
          ? undefined
          : session.groupId
      if (nextGroupId === session.groupId) return session
      return tabSessionSchema.parse({ ...session, groupId: nextGroupId, updatedAt: now })
    })

    return this.writeWithFallback(
      () => this.withDatabase(db => {
        const write = db.transaction(() => {
          this.upsertSessionRows(db, nextSessions)
          this.upsertGroupRows(db, nextGroups)
        })
        write()
        return group
      }),
      () => {
        this.options.fallbackStore.set(FALLBACK_SESSIONS_KEY, nextSessions)
        this.options.fallbackStore.set(FALLBACK_GROUPS_KEY, nextGroups)
        return group
      }
    )
  }

  deleteGroup(id: string): boolean {
    const sessions = this.readSessions()
    const groups = this.readGroups()
    const group = groups.find(candidate => candidate.id === id)
    if (!group) return false

    const now = this.now()
    const memberIds = new Set(group.tabIds)
    const nextSessions = sessions.map(session => {
      if (session.groupId !== id && !memberIds.has(session.id)) return session
      return tabSessionSchema.parse({ ...session, groupId: undefined, updatedAt: now })
    })
    const nextGroups = groups.filter(candidate => candidate.id !== id)

    return this.writeWithFallback(
      () => this.withDatabase(db => {
        const write = db.transaction(() => {
          db.prepare('DELETE FROM tab_groups WHERE id = ?').run(id)
          this.upsertSessionRows(db, nextSessions)
        })
        write()
        return true
      }),
      () => {
        this.options.fallbackStore.set(FALLBACK_SESSIONS_KEY, nextSessions)
        this.options.fallbackStore.set(FALLBACK_GROUPS_KEY, nextGroups)
        return true
      }
    )
  }

  // No persistent handle is held (per-operation open/close); kept for symmetry with ProfileStore.
  close(): void {
    // intentionally empty: each operation opens and closes its own DB handle.
  }

  private upsertSessionRows(db: DatabaseHandle, sessions: TabSession[]): void {
    const statement = db.prepare(`
      INSERT INTO tab_sessions (id, tool_type, group_id, sort_index, status, updated_at, payload)
      VALUES (@id, @toolType, @groupId, @sortIndex, @status, @updatedAt, @payload)
      ON CONFLICT(id) DO UPDATE SET
        tool_type = excluded.tool_type,
        group_id = excluded.group_id,
        sort_index = excluded.sort_index,
        status = excluded.status,
        updated_at = excluded.updated_at,
        payload = excluded.payload
    `)
    for (const session of sessions) {
      statement.run({
        id: session.id,
        toolType: session.toolType,
        groupId: session.groupId ?? null,
        sortIndex: session.sortIndex,
        status: session.status,
        updatedAt: session.updatedAt,
        payload: JSON.stringify(session)
      })
    }
  }

  private upsertGroupRows(db: DatabaseHandle, groups: TabGroup[]): void {
    const statement = db.prepare(`
      INSERT INTO tab_groups (id, sort_index, updated_at, payload)
      VALUES (@id, @sortIndex, @updatedAt, @payload)
      ON CONFLICT(id) DO UPDATE SET
        sort_index = excluded.sort_index,
        updated_at = excluded.updated_at,
        payload = excluded.payload
    `)
    for (const group of groups) {
      statement.run({
        id: group.id,
        sortIndex: group.sortIndex,
        updatedAt: group.updatedAt,
        payload: JSON.stringify(group)
      })
    }
  }

  // --- internal readers ---

  private readSessions(): TabSession[] {
    return this.readWithFallback(
      () => this.withDatabase(db => {
        const rows = db.prepare('SELECT payload FROM tab_sessions').all() as PayloadRow[]
        return this.parseRows(rows, tabSessionSchema)
      }),
      () => this.readFallbackSessions()
    )
  }

  private readGroups(): TabGroup[] {
    return this.readWithFallback(
      () => this.withDatabase(db => {
        const rows = db.prepare('SELECT payload FROM tab_groups').all() as PayloadRow[]
        return this.parseRows(rows, tabGroupSchema)
      }),
      () => this.readFallbackGroups()
    )
  }

  private readFallbackSessions(): TabSession[] {
    return this.parseArray(this.options.fallbackStore.get(FALLBACK_SESSIONS_KEY, []), tabSessionSchema)
  }

  private readFallbackGroups(): TabGroup[] {
    return this.parseArray(this.options.fallbackStore.get(FALLBACK_GROUPS_KEY, []), tabGroupSchema)
  }

  private readWithFallback<T>(sqliteOperation: () => T, fallbackOperation: () => T): T {
    if (!this.useSqlite) return fallbackOperation()
    try {
      return sqliteOperation()
    } catch (error) {
      this.switchToFallback(error)
      return fallbackOperation()
    }
  }

  private writeWithFallback<T>(sqliteOperation: () => T, fallbackOperation: () => T): T {
    if (!this.useSqlite) return fallbackOperation()
    try {
      const result = sqliteOperation()
      try {
        fallbackOperation()
      } catch (error) {
        console.warn('TabSessionStore: fallback mirror write failed:', error instanceof Error ? error.message : error)
      }
      return result
    } catch (error) {
      this.switchToFallback(error)
      return fallbackOperation()
    }
  }

  private switchToFallback(error: unknown): void {
    this.useSqlite = false
    this.resolvedBackend = 'electron-store'
    this.runtimeFallbackError = error instanceof Error ? error.message : String(error)
    console.warn('TabSessionStore: sqlite operation failed, switched to electron-store fallback:', this.runtimeFallbackError)
  }

  private mirrorCurrentStateToFallback(): void {
    try {
      this.options.fallbackStore.set(FALLBACK_SESSIONS_KEY, this.readSessions())
      this.options.fallbackStore.set(FALLBACK_GROUPS_KEY, this.readGroups())
      this.options.fallbackStore.set(FALLBACK_VERSION_KEY, TAB_SESSION_CURRENT_VERSION)
    } catch (error) {
      console.warn('TabSessionStore: initial fallback mirror failed:', error instanceof Error ? error.message : error)
    }
  }

  private fallbackRestoreMarkerPath(): string {
    return `${this.options.dbPath}${SQLITE_RESTORE_PENDING_SUFFIX}`
  }

  private isFallbackRestorePending(): boolean {
    return existsSync(this.fallbackRestoreMarkerPath())
  }

  private markFallbackRestorePending(): void {
    writeFileSync(this.fallbackRestoreMarkerPath(), 'pending\n', 'utf8')
  }

  private clearFallbackRestorePending(): void {
    const markerPath = this.fallbackRestoreMarkerPath()
    if (existsSync(markerPath)) unlinkSync(markerPath)
  }

  private restoreFallbackStateToSqlite(): void {
    const sessions = this.readFallbackSessions()
    const groups = this.readFallbackGroups()
    if (sessions.length + groups.length === 0) return

    this.withDatabase(db => {
      const restore = db.transaction(() => {
        const upsertSession = db.prepare(`
          INSERT INTO tab_sessions (id, tool_type, group_id, sort_index, status, updated_at, payload)
          VALUES (@id, @toolType, @groupId, @sortIndex, @status, @updatedAt, @payload)
          ON CONFLICT(id) DO UPDATE SET
            tool_type = excluded.tool_type,
            group_id = excluded.group_id,
            sort_index = excluded.sort_index,
            status = excluded.status,
            updated_at = excluded.updated_at,
            payload = excluded.payload
        `)
        for (const session of sessions) {
          upsertSession.run({
            id: session.id,
            toolType: session.toolType,
            groupId: session.groupId ?? null,
            sortIndex: session.sortIndex,
            status: session.status,
            updatedAt: session.updatedAt,
            payload: JSON.stringify(session)
          })
        }

        const upsertGroup = db.prepare(`
          INSERT INTO tab_groups (id, sort_index, updated_at, payload)
          VALUES (@id, @sortIndex, @updatedAt, @payload)
          ON CONFLICT(id) DO UPDATE SET
            sort_index = excluded.sort_index,
            updated_at = excluded.updated_at,
            payload = excluded.payload
        `)
        for (const group of groups) {
          upsertGroup.run({
            id: group.id,
            sortIndex: group.sortIndex,
            updatedAt: group.updatedAt,
            payload: JSON.stringify(group)
          })
        }
      })
      restore()
    })
  }

  private parseRows<T>(rows: PayloadRow[], schema: { safeParse(value: unknown): { success: boolean; data?: T } }): T[] {
    const result: T[] = []
    for (const row of rows) {
      try {
        const parsed = schema.safeParse(JSON.parse(row.payload))
        if (parsed.success && parsed.data !== undefined) result.push(parsed.data)
      } catch {
        // tolerate a single corrupt row (compatibility-first)
      }
    }
    return result
  }

  private parseArray<T>(value: unknown, schema: { safeParse(value: unknown): { success: boolean; data?: T } }): T[] {
    if (!Array.isArray(value)) return []
    const result: T[] = []
    for (const item of value) {
      // schema defaults backfill old snapshots that lack new optional fields (version migration).
      const parsed = schema.safeParse(item)
      if (parsed.success && parsed.data !== undefined) result.push(parsed.data)
    }
    return result
  }

  // tabSessionVersion migration (mirrors drawerLayoutVersion). Re-normalizes every stored row through
  // the Zod schema so old snapshots missing new optional fields are backfilled with defaults, then
  // stamps the current version. Idempotent — runs once per process when the version differs.
  private migrateIfNeeded(): void {
    const stored = this.options.fallbackStore.get(FALLBACK_VERSION_KEY, undefined)
    if (stored === TAB_SESSION_CURRENT_VERSION) return
    // Reading already normalizes via Zod defaults; for sqlite the rows are re-parsed lazily on read,
    // so a full rewrite is only needed for the electron-store fallback where the blob is opaque.
    if (!this.useSqlite) {
      const sessions = this.readSessions()
      const groups = this.readGroups()
      this.options.fallbackStore.set(FALLBACK_SESSIONS_KEY, sessions)
      this.options.fallbackStore.set(FALLBACK_GROUPS_KEY, groups)
    }
    this.options.fallbackStore.set(FALLBACK_VERSION_KEY, TAB_SESSION_CURRENT_VERSION)
  }

  // Per-operation open + close (mirrors SQLiteTaskQueueStore.withDatabase / ProfileStore). On Windows
  // this avoids a persistent native handle locking tab-sessions.sqlite3 (EBUSY on temp-dir cleanup).
  private withDatabase<T>(operation: (db: DatabaseHandle) => T): T {
    const db = this.openDatabase()
    try {
      return operation(db)
    } finally {
      db.close()
    }
  }

  private openDatabase(): DatabaseHandle {
    mkdirSync(dirname(this.options.dbPath), { recursive: true })
    if (!this.integrityChecked) this.checkIntegrityOrRecover()
    const DatabaseConstructor = loadBetterSqlite()
    const db = new DatabaseConstructor(this.options.dbPath)
    db.pragma('journal_mode = WAL')
    this.ensureSchema(db)
    return db
  }

  private probeSqlite(): boolean {
    if (this.options.forceFallback) return false
    try {
      mkdirSync(dirname(this.options.dbPath), { recursive: true })
      const databaseMissing = !existsSync(this.options.dbPath)
      if (databaseMissing) this.markFallbackRestorePending()
      this.checkIntegrityOrRecover()
      if (this.integrityReport.status === 'recovered') this.markFallbackRestorePending()
      const DatabaseConstructor = loadBetterSqlite()
      const db = new DatabaseConstructor(this.options.dbPath)
      try {
        db.pragma('journal_mode = WAL')
        this.ensureSchema(db)
      } finally {
        db.close()
      }
      return true
    } catch (error) {
      // COMPATIBILITY-FIRST: a missing/ABI-mismatched native binding degrades to electron-store,
      // never crashes (task-state still persists via the fallback — non-degradable).
      this.runtimeFallbackError = error instanceof Error ? error.message : String(error)
      console.warn('TabSessionStore: sqlite unavailable, using electron-store fallback:', this.runtimeFallbackError)
      return false
    }
  }

  private checkIntegrityOrRecover(): void {
    this.integrityChecked = true
    const checkedAt = this.now()
    if (!existsSync(this.options.dbPath)) {
      this.integrityReport = { status: 'ok', checkedAt, dbPath: this.options.dbPath, backupPath: null, error: null }
      return
    }
    try {
      const DatabaseConstructor = loadBetterSqlite()
      const db = new DatabaseConstructor(this.options.dbPath, { readonly: true, fileMustExist: true })
      let integrity: unknown
      try {
        integrity = db.pragma('integrity_check', { simple: true }) as unknown
      } finally {
        db.close()
      }
      if (integrity !== 'ok') {
        this.backupCorruptDatabase(checkedAt, new Error(`E_INTEGRITY_FAIL:${String(integrity).slice(0, 500)}`))
        return
      }
      this.integrityReport = { status: 'ok', checkedAt, dbPath: this.options.dbPath, backupPath: null, error: null }
    } catch (error) {
      if (!isConfirmedSqliteCorruptionError(error)) {
        this.integrityChecked = false
        throw error
      }
      this.backupCorruptDatabase(checkedAt, error)
    }
  }

  private backupCorruptDatabase(checkedAt: number, error: unknown): void {
    // Preserve a healthy DB on BUSY / IOERR / CANTOPEN / permission / ABI failures. Only an explicit
    // integrity failure or SQLite corruption code may move the primary aside for fallback recovery.
    const backupPath = `${this.options.dbPath}.bak.${checkedAt}`
    this.renameIfExists(this.options.dbPath, backupPath)
    this.renameIfExists(`${this.options.dbPath}-wal`, `${backupPath}-wal`)
    this.renameIfExists(`${this.options.dbPath}-shm`, `${backupPath}-shm`)
    this.integrityReport = {
      status: 'recovered',
      checkedAt,
      dbPath: this.options.dbPath,
      backupPath,
      error: error instanceof Error ? error.message : String(error)
    }
  }

  private renameIfExists(source: string, target: string): void {
    if (existsSync(source)) renameSync(source, target)
  }

  private ensureSchema(db: DatabaseHandle): void {
    db.exec(`
      CREATE TABLE IF NOT EXISTS tab_sessions (
        id TEXT PRIMARY KEY,
        tool_type TEXT NOT NULL,
        group_id TEXT,
        sort_index INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        payload TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_tab_sessions_group ON tab_sessions(group_id);
      CREATE INDEX IF NOT EXISTS idx_tab_sessions_status ON tab_sessions(status);
      CREATE TABLE IF NOT EXISTS tab_groups (
        id TEXT PRIMARY KEY,
        sort_index INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL,
        payload TEXT NOT NULL
      );
    `)
  }
}
