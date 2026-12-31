import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ProfileService } from '../profile/ProfileService'
import { ProfileStore } from '../profile/ProfileStore'
import { TabSessionStore, type TabKvBackingStore } from './TabSessionStore'
import { TabCaptureService } from './TabCaptureService'
import type { SafeStorageBridge } from './TabSessionService'

function makeFallbackStore(): TabKvBackingStore {
  const map = new Map<string, unknown>()
  return {
    get: (key, defaultValue) => (map.has(key) ? map.get(key) : defaultValue),
    set: (key, value) => { map.set(key, JSON.parse(JSON.stringify(value))) }
  }
}

function makeStore(): TabSessionStore {
  return new TabSessionStore({
    dbPath: join(mkdtempSync(join(tmpdir(), 'devhub-tab-capture-')), 'tab-sessions.sqlite3'),
    fallbackStore: makeFallbackStore(),
    forceFallback: true,
    now: () => 1_700_000_000_000
  })
}

function makeProfileService(): ProfileService {
  return new ProfileService({
    store: new ProfileStore({
      dbPath: join(mkdtempSync(join(tmpdir(), 'devhub-tab-profile-id-')), 'profiles.sqlite3'),
      fallbackStore: makeFallbackStore(),
      forceFallback: true,
      now: () => 1_700_000_000_000
    }),
    now: () => 1_700_000_000_000
  })
}

function bridge(): SafeStorageBridge {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (plain: string) => Buffer.from(`enc:${plain}`, 'utf8'),
    decryptString: (buf: Buffer) => buf.toString('utf8').replace(/^enc:/, '')
  }
}

describe('TabCaptureService.captureCurrent (05-spec §5.1)', () => {
  it('snapshots a running claude instance with stableKey (not pid) and status saved', () => {
    const store = makeStore()
    const svc = new TabCaptureService({ store, now: () => 1_700_000_000_000, safeStorageBridge: bridge() })
    const captured = svc.captureCurrent({
      toolType: 'claude-code',
      cwd: 'C:/repo/app',
      command: 'claude --add-dir C:/repo/app',
      launchArgs: ['--add-dir', 'C:/repo/app'],
      terminalKind: 'wt'
    })
    expect(captured.status).toBe('saved')
    expect(captured.toolType).toBe('claude-code')
    expect(captured.cwd).toBe('C:/repo/app')
    expect(captured.launchTarget).toBe('managed-workspace')
    // stableKey is a hash, contains no pid; identical for a re-capture of the same logical session.
    const recaptured = svc.buildSession({
      toolType: 'claude-code',
      cwd: 'C:/repo/app',
      command: 'claude --add-dir C:/repo/app'
    })
    expect(recaptured.stableKey).toBe(captured.stableKey)
    store.close()
  })

  it('reverse-parses danger flags from the recorded launch argv', () => {
    const store = makeStore()
    const svc = new TabCaptureService({ store, now: () => 1, safeStorageBridge: bridge() })
    const codex = svc.buildSession({
      toolType: 'codex',
      cwd: '/repo',
      launchArgs: ['--cd', '/repo', '--dangerously-bypass-approvals-and-sandbox']
    })
    expect(codex.dangerFlags.fullAccess).toBe(true)
    const agy = svc.buildSession({ toolType: 'antigravity', cwd: '/repo', launchArgs: ['--yolo'] })
    expect(agy.dangerFlags.yolo).toBe(true)
    // bare capture (no recorded args) => all false.
    const bare = svc.buildSession({ toolType: 'claude-code', cwd: '/repo' })
    expect(bare.dangerFlags).toEqual({ skipPermissions: false, yolo: false, fullAccess: false })
    store.close()
  })

  it('captures env via SAFE_ENV_KEYS filter; sensitive keys enveloped, never raw token; decrypt round-trips', () => {
    const store = makeStore()
    const b = bridge()
    const svc = new TabCaptureService({ store, now: () => 1, safeStorageBridge: b })
    const captured = svc.captureCurrent({
      toolType: 'claude-code',
      cwd: '/repo',
      env: {
        PATH: '/usr/bin',
        NOT_WHITELISTED: 'drop',
        ANTHROPIC_API_KEY: 'sk-live-secret'
      }
    })
    expect(captured.envSnapshot.PATH).toBe('/usr/bin')
    expect(captured.envSnapshot.NOT_WHITELISTED).toBeUndefined()
    expect(JSON.stringify(captured.envSnapshot)).not.toContain('sk-live-secret')
    // decrypt for relaunch restores the original value.
    const decrypted = svc.decryptEnv(captured)
    expect(decrypted.PATH).toBe('/usr/bin')
    expect(decrypted.ANTHROPIC_API_KEY).toBe('sk-live-secret')
    store.close()
  })

  it('backfills profileId when Profile-launched, undefined for bare capture', () => {
    const store = makeStore()
    const svc = new TabCaptureService({ store, now: () => 1, safeStorageBridge: bridge() })
    const withProfile = svc.buildSession({ toolType: 'claude-code', cwd: '/repo', profileId: '99999999-9999-4999-8999-999999999999' })
    expect(withProfile.profileId).toBe('99999999-9999-4999-8999-999999999999')
    const bare = svc.buildSession({ toolType: 'claude-code', cwd: '/repo' })
    expect(bare.profileId).toBeUndefined()
    store.close()
  })

  it('accepts real ProfileService-generated prefixed profile ids when capturing a profile-launched tab', () => {
    const store = makeStore()
    const profileService = makeProfileService()
    const profile = profileService.create({
      targetCli: 'claude-code',
      name: 'Claude Work',
      workdirPolicy: 'per-launch-prompt'
    })
    const profileId = profile.id
    if (!profileId) throw new Error('expected ProfileService.create to assign a profile id')
    expect(profileId).toMatch(/^claude-[0-9a-f]{8}$/)
    const svc = new TabCaptureService({ store, now: () => 1, safeStorageBridge: bridge() })

    const captured = svc.buildSession({ toolType: 'claude-code', cwd: '/repo', profileId })

    expect(captured.profileId).toBe(profileId)
    store.close()
  })

  it('generates a default label from tool + cwd basename', () => {
    const store = makeStore()
    const svc = new TabCaptureService({ store, now: () => 1, safeStorageBridge: bridge() })
    const captured = svc.buildSession({ toolType: 'claude-code', cwd: 'C:/repo/my-project' })
    expect(captured.label).toBe('Claude · my-project')
    store.close()
  })
})
