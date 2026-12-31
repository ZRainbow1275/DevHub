import { existsSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { safeStorage } from 'electron'
import type { Database as DatabaseHandle } from 'better-sqlite3'
import { isConfirmedSqliteCorruptionError, loadBetterSqlite } from '../sqlite/betterSqliteLoader'
import {
  getProfileForbiddenEnvKeys,
  cliStateSchema,
  PROFILE_FORBIDDEN_ENV_ERROR_CODE,
  profileMcpRefSchema,
  profileSchema,
  profileSkillRefSchema,
  type CliState,
  type Profile,
  type ProfileMcpRef,
  type ProfileSkillRef
} from '@shared/schemas/profile'

// source: 04-spec §3.6 — Profile persistence. better-sqlite3 primary (mirrors SQLiteTaskQueueStore:
// WAL + integrity_check recovery, CREATE TABLE IF NOT EXISTS, and per-operation open/close so no
// persistent native handle locks the file on Windows), electron-store fallback when the native binding
// is unavailable (mirrors ProcessHistoryStore in-memory fallback). Launch-time-injection only; this
// store NEVER writes any global user config. NO-API-KEY-UI: Profile envOverrides reject secret-like keys
// at write/launch boundaries. Legacy encrypted leaves still decrypt for recovery but are not accepted
// on new writes.

export type ProfileStorageBackend = 'sqlite' | 'electron-store'

// source: 04-spec §3.6 — corrupt-DB recovery report. Mirrors SQLiteTaskQueueStore.report() /
// TabSessionStore.report() so a silent recovery-to-empty leaves an observable record (audit trail +
// degraded indicator) instead of vanishing the user's profiles with no signal (finding #22).
export interface ProfileStorageIntegrityReport {
  status: 'ok' | 'recovered'
  checkedAt: number
  dbPath: string
  backupPath: string | null
  error: string | null
}

// Detect an already-encrypted legacy leaf STRING. New Profile writes reject secret-like env keys, but
// decryptProfileEnvOverrides still needs to read old envelope rows without ever injecting the envelope
// string itself. Mirrors AppStore.isEncryptedSettingsLeaf and TabSessionService.isEncryptedLeaf.
function isEncryptedLeafString(value: string): boolean {
  if (!value.startsWith('{')) return false
  try {
    const parsed = JSON.parse(value) as Record<string, unknown>
    return parsed.__devhubEncrypted === true
      && parsed.version === 1
      && parsed.algorithm === 'electron.safeStorage'
      && parsed.encoding === 'base64'
      && typeof parsed.value === 'string'
  } catch {
    return false
  }
}

interface ParsedEncryptedLeaf {
  value: string
}

// Parse a persisted env value: it is either plaintext or a JSON-encoded encrypted leaf. Returns the leaf
// when it is an encrypted envelope, otherwise the raw string (mirrors TabSessionService.parsePersistedEnvValue).
function parsePersistedEnvValue(raw: string): ParsedEncryptedLeaf | string {
  if (!isEncryptedLeafString(raw)) return raw
  try {
    const parsed = JSON.parse(raw) as { value: string }
    return { value: parsed.value }
  } catch {
    return raw
  }
}

// source: 04-spec §5.1 / finding #10 — symmetric decrypt of a persisted envOverrides record back to a
// plain launch env. Envelope leaves are decrypted via safeStorage; plaintext values pass through; a leaf
// that cannot be decrypted (empty value / encryption unavailable) is DROPPED rather than injected as a
// broken envelope string (parity with TabSessionService.decryptEnvSnapshot). Reused by ProfileService at
// launch time so the real plaintext reaches the spawned process env.
export function decryptProfileEnvOverrides(
  envOverrides: Record<string, string> | undefined,
  bridge?: Pick<typeof safeStorage, 'decryptString' | 'isEncryptionAvailable'>
): Record<string, string> {
  const resolved = bridge ?? (safeStorage as Pick<typeof safeStorage, 'decryptString' | 'isEncryptionAvailable'> | undefined)
  const env: Record<string, string> = {}
  for (const [key, raw] of Object.entries(envOverrides ?? {})) {
    if (typeof raw !== 'string') continue
    const parsed = parsePersistedEnvValue(raw)
    if (typeof parsed === 'string') {
      env[key] = parsed
      continue
    }
    if (parsed.value.length === 0) continue // redacted-at-rest (encryption was unavailable); drop.
    try {
      if (!resolved?.isEncryptionAvailable?.()) continue
      env[key] = resolved.decryptString(Buffer.from(parsed.value, 'base64'))
    } catch {
      // undecryptable leaf -> drop (never surface a broken/raw token).
    }
  }
  return env
}

// Minimal electron-store-shaped backing store interface so the fallback can be injected in tests.
export interface ProfileKvBackingStore {
  get(key: string, defaultValue?: unknown): unknown
  set(key: string, value: unknown): void
}

export interface ProfileStoreOptions {
  // Absolute path to profiles.sqlite3 (userData). When better-sqlite3 is unavailable the store falls
  // back to the electron-store backing store.
  dbPath: string
  // electron-store ('devhub-r8-runtime') backing store used for the fallback path and shared by R8.
  fallbackStore: ProfileKvBackingStore
  now?: () => number
  // Test seam: force the electron-store fallback even when better-sqlite3 is available.
  forceFallback?: boolean
  safeStorageBridge?: Pick<typeof safeStorage, 'encryptString' | 'isEncryptionAvailable'>
}

interface ProfileRow {
  payload: string
}

const FALLBACK_PROFILES_KEY = 'profiles'
const FALLBACK_MCP_KEY = 'profileMcpRefs'
const FALLBACK_SKILL_KEY = 'profileSkillRefs'
const FALLBACK_CLI_STATE_KEY = 'profileCliState'
const SQLITE_RESTORE_PENDING_SUFFIX = '.fallback-restore-pending'

function assertNoForbiddenEnvOverrides(profile: Profile): void {
  const forbiddenKeys = getProfileForbiddenEnvKeys(profile.envOverrides)
  if (forbiddenKeys.length === 0) return
  throw Object.assign(
    new Error(`${PROFILE_FORBIDDEN_ENV_ERROR_CODE}:${forbiddenKeys.join(',')} cannot be persisted in Profile envOverrides`),
    { code: PROFILE_FORBIDDEN_ENV_ERROR_CODE, forbiddenKeys }
  )
}

export class ProfileStore {
  private readonly now: () => number
  private readonly options: ProfileStoreOptions
  private useSqlite: boolean
  private resolvedBackend: ProfileStorageBackend
  private runtimeFallbackError: string | null = null
  private integrityChecked = false
  private integrityReport: ProfileStorageIntegrityReport

  constructor(options: ProfileStoreOptions) {
    this.options = options
    this.now = options.now ?? (() => Date.now())
    this.integrityReport = { status: 'ok', checkedAt: 0, dbPath: options.dbPath, backupPath: null, error: null }
    this.useSqlite = this.probeSqlite()
    this.resolvedBackend = this.useSqlite ? 'sqlite' : 'electron-store'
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

  backend(): ProfileStorageBackend {
    return this.resolvedBackend
  }

  backendError(): string | null {
    return this.runtimeFallbackError
  }

  // source: 04-spec §3.6 / finding #22 — observable corrupt-DB recovery. Returns the last integrity
  // verdict so a silent recovery-to-empty (which drops all profiles) is at least recorded (parity with
  // SQLiteTaskQueueStore.report() / TabSessionStore.report()).
  report(): ProfileStorageIntegrityReport {
    return { ...this.integrityReport }
  }

  // --- Profiles ---

  listProfiles(targetCli?: string): Profile[] {
    const all = this.readProfiles()
    const filtered = targetCli ? all.filter(profile => profile.targetCli === targetCli) : all
    return filtered.sort((left, right) => (left.sortIndex ?? 0) - (right.sortIndex ?? 0))
  }

  getProfile(id: string): Profile | null {
    return this.readProfiles().find(profile => profile.id === id) ?? null
  }

  upsertProfile(profile: Profile): Profile {
    const parsed = profileSchema.parse(profile)
    assertNoForbiddenEnvOverrides(parsed)
    const scrubbed = parsed
    return this.writeWithFallback(
      () => this.withDatabase(db => {
        db.prepare(`
          INSERT INTO profiles (id, target_cli, sort_index, is_builtin, updated_at, payload)
          VALUES (@id, @targetCli, @sortIndex, @isBuiltin, @updatedAt, @payload)
          ON CONFLICT(id) DO UPDATE SET
            target_cli = excluded.target_cli,
            sort_index = excluded.sort_index,
            is_builtin = excluded.is_builtin,
            updated_at = excluded.updated_at,
            payload = excluded.payload
        `).run({
          id: scrubbed.id ?? '',
          targetCli: scrubbed.targetCli ?? '',
          sortIndex: scrubbed.sortIndex ?? 0,
          isBuiltin: scrubbed.isBuiltin ? 1 : 0,
          updatedAt: scrubbed.updatedAt ?? this.now(),
          payload: JSON.stringify(scrubbed)
        })
        return scrubbed
      }),
      () => {
        const next = this.readFallbackProfiles().filter(item => item.id !== scrubbed.id)
        next.push(scrubbed)
        this.options.fallbackStore.set(FALLBACK_PROFILES_KEY, next)
        return scrubbed
      }
    )
  }

  deleteProfile(id: string): boolean {
    return this.writeWithFallback(
      () => this.withDatabase(db => {
        const result = db.prepare('DELETE FROM profiles WHERE id = ?').run(id)
        db.prepare('DELETE FROM profile_mcp WHERE profile_id = ?').run(id)
        db.prepare('DELETE FROM profile_skill WHERE profile_id = ?').run(id)
        return Number(result.changes) > 0
      }),
      () => {
        const before = this.readFallbackProfiles()
        const after = before.filter(profile => profile.id !== id)
        this.options.fallbackStore.set(FALLBACK_PROFILES_KEY, after)
        this.options.fallbackStore.set(
          FALLBACK_MCP_KEY,
          this.readFallbackMcpRefs().filter(ref => ref.profileId !== id)
        )
        this.options.fallbackStore.set(
          FALLBACK_SKILL_KEY,
          this.readFallbackSkillRefs().filter(ref => ref.profileId !== id)
        )
        return after.length !== before.length
      }
    )
  }

  // --- MCP / skill join (whole-set replace, mirrors cc-launcher replace_*_associations) ---

  replaceMcpRefs(profileId: string, refs: ProfileMcpRef[]): void {
    const parsed = refs.map(ref => profileMcpRefSchema.parse(ref))
    this.writeWithFallback(
      () => this.withDatabase(db => {
        const txn = db.transaction(() => {
          db.prepare('DELETE FROM profile_mcp WHERE profile_id = ?').run(profileId)
          const insert = db.prepare(`
            INSERT INTO profile_mcp (profile_id, target_cli, mcp_id, sort_index)
            VALUES (@profileId, @targetCli, @mcpId, @sortIndex)
          `)
          for (const ref of parsed) insert.run(ref)
        })
        txn()
      }),
      () => {
        const others = this.readFallbackMcpRefs().filter(ref => ref.profileId !== profileId)
        this.options.fallbackStore.set(FALLBACK_MCP_KEY, [...others, ...parsed])
      }
    )
  }

  replaceSkillRefs(profileId: string, refs: ProfileSkillRef[]): void {
    const parsed = refs.map(ref => profileSkillRefSchema.parse(ref))
    this.writeWithFallback(
      () => this.withDatabase(db => {
        const txn = db.transaction(() => {
          db.prepare('DELETE FROM profile_skill WHERE profile_id = ?').run(profileId)
          const insert = db.prepare(`
            INSERT INTO profile_skill (profile_id, target_cli, skill_id, sort_index, resolved_layer)
            VALUES (@profileId, @targetCli, @skillId, @sortIndex, @resolvedLayer)
          `)
          for (const ref of parsed) insert.run({ ...ref, resolvedLayer: ref.resolvedLayer ?? null })
        })
        txn()
      }),
      () => {
        const others = this.readFallbackSkillRefs().filter(ref => ref.profileId !== profileId)
        this.options.fallbackStore.set(FALLBACK_SKILL_KEY, [...others, ...parsed])
      }
    )
  }

  listMcpRefs(profileId: string): ProfileMcpRef[] {
    return this.readMcpRefs()
      .filter(ref => ref.profileId === profileId)
      .sort((left, right) => left.sortIndex - right.sortIndex)
  }

  listSkillRefs(profileId: string): ProfileSkillRef[] {
    return this.readSkillRefs()
      .filter(ref => ref.profileId === profileId)
      .sort((left, right) => left.sortIndex - right.sortIndex)
  }

  // --- cli_state (last-used only; NEVER a global active rewrite) ---

  getCliState(targetCli: string): CliState | null {
    return this.readCliStates().find(state => state.targetCli === targetCli) ?? null
  }

  setCliState(state: CliState): CliState {
    const parsed = cliStateSchema.parse(state)
    return this.writeWithFallback(
      () => this.withDatabase(db => {
        db.prepare(`
          INSERT INTO cli_state (target_cli, last_used_profile_id, last_used_at, payload)
          VALUES (@targetCli, @lastUsedProfileId, @lastUsedAt, @payload)
          ON CONFLICT(target_cli) DO UPDATE SET
            last_used_profile_id = excluded.last_used_profile_id,
            last_used_at = excluded.last_used_at,
            payload = excluded.payload
        `).run({
          targetCli: parsed.targetCli,
          lastUsedProfileId: parsed.lastUsedProfileId ?? null,
          lastUsedAt: parsed.lastUsedAt ?? null,
          payload: JSON.stringify(parsed)
        })
        return parsed
      }),
      () => {
        const others = this.readFallbackCliStates().filter(item => item.targetCli !== parsed.targetCli)
        this.options.fallbackStore.set(FALLBACK_CLI_STATE_KEY, [...others, parsed])
        return parsed
      }
    )
  }

  // No persistent handle is held (per-operation open/close), so close() is a no-op kept for symmetry.
  close(): void {
    // intentionally empty: each operation opens and closes its own DB handle.
  }

  // --- internal readers ---

  private readProfiles(): Profile[] {
    return this.readWithFallback(
      () => this.withDatabase(db => {
        const rows = db.prepare('SELECT payload FROM profiles').all() as ProfileRow[]
        return this.parseRows(rows, profileSchema)
      }),
      () => this.readFallbackProfiles()
    )
  }

  private readMcpRefs(): ProfileMcpRef[] {
    return this.readWithFallback(
      () => this.withDatabase(db => {
        const rows = db.prepare('SELECT profile_id, target_cli, mcp_id, sort_index FROM profile_mcp').all() as Array<{
          profile_id: string
          target_cli: string
          mcp_id: string
          sort_index: number
        }>
        return rows
          .map(row => profileMcpRefSchema.safeParse({
            profileId: row.profile_id,
            targetCli: row.target_cli,
            mcpId: row.mcp_id,
            sortIndex: row.sort_index
          }))
          .filter((result): result is { success: true; data: ProfileMcpRef } => result.success)
          .map(result => result.data)
      }),
      () => this.readFallbackMcpRefs()
    )
  }

  private readSkillRefs(): ProfileSkillRef[] {
    return this.readWithFallback(
      () => this.withDatabase(db => {
        const rows = db.prepare('SELECT profile_id, target_cli, skill_id, sort_index, resolved_layer FROM profile_skill').all() as Array<{
          profile_id: string
          target_cli: string
          skill_id: string
          sort_index: number
          resolved_layer: string | null
        }>
        return rows
          .map(row => profileSkillRefSchema.safeParse({
            profileId: row.profile_id,
            targetCli: row.target_cli,
            skillId: row.skill_id,
            sortIndex: row.sort_index,
            resolvedLayer: row.resolved_layer ?? undefined
          }))
          .filter((result): result is { success: true; data: ProfileSkillRef } => result.success)
          .map(result => result.data)
      }),
      () => this.readFallbackSkillRefs()
    )
  }

  private readCliStates(): CliState[] {
    return this.readWithFallback(
      () => this.withDatabase(db => {
        const rows = db.prepare('SELECT payload FROM cli_state').all() as ProfileRow[]
        return this.parseRows(rows, cliStateSchema)
      }),
      () => this.readFallbackCliStates()
    )
  }

  private readFallbackProfiles(): Profile[] {
    return this.parseArray(this.options.fallbackStore.get(FALLBACK_PROFILES_KEY, []), profileSchema)
  }

  private readFallbackMcpRefs(): ProfileMcpRef[] {
    return this.parseArray(this.options.fallbackStore.get(FALLBACK_MCP_KEY, []), profileMcpRefSchema)
  }

  private readFallbackSkillRefs(): ProfileSkillRef[] {
    return this.parseArray(this.options.fallbackStore.get(FALLBACK_SKILL_KEY, []), profileSkillRefSchema)
  }

  private readFallbackCliStates(): CliState[] {
    return this.parseArray(this.options.fallbackStore.get(FALLBACK_CLI_STATE_KEY, []), cliStateSchema)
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
        console.warn('ProfileStore: fallback mirror write failed:', error instanceof Error ? error.message : error)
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
    console.warn('ProfileStore: sqlite operation failed, switched to electron-store fallback:', this.runtimeFallbackError)
  }

  private mirrorCurrentStateToFallback(): void {
    try {
      this.options.fallbackStore.set(FALLBACK_PROFILES_KEY, this.readProfiles())
      this.options.fallbackStore.set(FALLBACK_MCP_KEY, this.readMcpRefs())
      this.options.fallbackStore.set(FALLBACK_SKILL_KEY, this.readSkillRefs())
      this.options.fallbackStore.set(FALLBACK_CLI_STATE_KEY, this.readCliStates())
    } catch (error) {
      console.warn('ProfileStore: initial fallback mirror failed:', error instanceof Error ? error.message : error)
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
    const profiles = this.readFallbackProfiles()
    const mcpRefs = this.readFallbackMcpRefs()
    const skillRefs = this.readFallbackSkillRefs()
    const cliStates = this.readFallbackCliStates()
    if (profiles.length + mcpRefs.length + skillRefs.length + cliStates.length === 0) return

    this.withDatabase(db => {
      const restore = db.transaction(() => {
        const upsertProfile = db.prepare(`
          INSERT INTO profiles (id, target_cli, sort_index, is_builtin, updated_at, payload)
          VALUES (@id, @targetCli, @sortIndex, @isBuiltin, @updatedAt, @payload)
          ON CONFLICT(id) DO UPDATE SET
            target_cli = excluded.target_cli,
            sort_index = excluded.sort_index,
            is_builtin = excluded.is_builtin,
            updated_at = excluded.updated_at,
            payload = excluded.payload
        `)
        for (const profile of profiles) {
          upsertProfile.run({
            id: profile.id,
            targetCli: profile.targetCli,
            sortIndex: profile.sortIndex ?? 0,
            isBuiltin: profile.isBuiltin ? 1 : 0,
            updatedAt: profile.updatedAt ?? this.now(),
            payload: JSON.stringify(profile)
          })
        }

        const upsertMcpRef = db.prepare(`
          INSERT INTO profile_mcp (profile_id, target_cli, mcp_id, sort_index)
          VALUES (@profileId, @targetCli, @mcpId, @sortIndex)
          ON CONFLICT(profile_id, mcp_id) DO UPDATE SET
            target_cli = excluded.target_cli,
            sort_index = excluded.sort_index
        `)
        for (const ref of mcpRefs) upsertMcpRef.run(ref)

        const upsertSkillRef = db.prepare(`
          INSERT INTO profile_skill (profile_id, target_cli, skill_id, sort_index, resolved_layer)
          VALUES (@profileId, @targetCli, @skillId, @sortIndex, @resolvedLayer)
          ON CONFLICT(profile_id, skill_id) DO UPDATE SET
            target_cli = excluded.target_cli,
            sort_index = excluded.sort_index,
            resolved_layer = excluded.resolved_layer
        `)
        for (const ref of skillRefs) upsertSkillRef.run({ ...ref, resolvedLayer: ref.resolvedLayer ?? null })

        const upsertCliState = db.prepare(`
          INSERT INTO cli_state (target_cli, last_used_profile_id, last_used_at, payload)
          VALUES (@targetCli, @lastUsedProfileId, @lastUsedAt, @payload)
          ON CONFLICT(target_cli) DO UPDATE SET
            last_used_profile_id = excluded.last_used_profile_id,
            last_used_at = excluded.last_used_at,
            payload = excluded.payload
        `)
        for (const state of cliStates) {
          upsertCliState.run({
            targetCli: state.targetCli,
            lastUsedProfileId: state.lastUsedProfileId ?? null,
            lastUsedAt: state.lastUsedAt ?? null,
            payload: JSON.stringify(state)
          })
        }
      })
      restore()
    })
  }

  private parseRows<T>(rows: ProfileRow[], schema: { safeParse(value: unknown): { success: boolean; data?: T } }): T[] {
    const result: T[] = []
    for (const row of rows) {
      try {
        const parsed = schema.safeParse(JSON.parse(row.payload))
        if (parsed.success && parsed.data !== undefined) result.push(parsed.data)
      } catch {
        // tolerate corrupt single rows (compatibility-first)
      }
    }
    return result
  }

  private parseArray<T>(value: unknown, schema: { safeParse(value: unknown): { success: boolean; data?: T } }): T[] {
    if (!Array.isArray(value)) return []
    const result: T[] = []
    for (const item of value) {
      const parsed = schema.safeParse(item)
      if (parsed.success && parsed.data !== undefined) result.push(parsed.data)
    }
    return result
  }

  // Per-operation open + close (mirrors SQLiteTaskQueueStore.withDatabase). On Windows this avoids a
  // persistent native handle locking profiles.sqlite3 (EBUSY on temp-dir cleanup in tests).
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
      this.runtimeFallbackError = error instanceof Error ? error.message : String(error)
      console.warn('ProfileStore: sqlite unavailable, using electron-store fallback:', this.runtimeFallbackError)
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
    // Only a failed integrity verdict or explicit SQLITE_CORRUPT / SQLITE_NOTADB reaches here.
    // Operational errors such as BUSY, IOERR, CANTOPEN, permissions, or ABI mismatch preserve the DB.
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
    console.warn(`ProfileStore: profiles.sqlite3 failed integrity_check, rebuilt from fallback when available (backup at ${backupPath})`)
  }

  private renameIfExists(source: string, target: string): void {
    if (existsSync(source)) renameSync(source, target)
  }

  private ensureSchema(db: DatabaseHandle): void {
    db.exec(`
      CREATE TABLE IF NOT EXISTS profiles (
        id TEXT PRIMARY KEY,
        target_cli TEXT NOT NULL,
        sort_index INTEGER NOT NULL DEFAULT 0,
        is_builtin INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL,
        payload TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_profiles_target_cli ON profiles(target_cli);
      CREATE TABLE IF NOT EXISTS profile_mcp (
        profile_id TEXT NOT NULL,
        target_cli TEXT NOT NULL,
        mcp_id TEXT NOT NULL,
        sort_index INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (profile_id, mcp_id)
      );
      CREATE TABLE IF NOT EXISTS profile_skill (
        profile_id TEXT NOT NULL,
        target_cli TEXT NOT NULL,
        skill_id TEXT NOT NULL,
        sort_index INTEGER NOT NULL DEFAULT 0,
        resolved_layer TEXT,
        PRIMARY KEY (profile_id, skill_id)
      );
      CREATE TABLE IF NOT EXISTS cli_state (
        target_cli TEXT PRIMARY KEY,
        last_used_profile_id TEXT,
        last_used_at INTEGER,
        payload TEXT NOT NULL
      );
    `)
  }
}
