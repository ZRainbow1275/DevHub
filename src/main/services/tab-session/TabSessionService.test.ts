import { describe, expect, it } from 'vitest'
import type { AiToolTypeValue } from '@shared/schemas/tool-detect'
import { tabDangerFlagsSchema, type TabDangerFlags } from '@shared/schemas/tab-session'
import {
  computeStableKey,
  decryptEnvSnapshot,
  filterEnvSnapshot,
  hasDangerRequested,
  hashCommand,
  mergeArgs,
  parseDangerFlagsFromArgs,
  resolveDangerArgs,
  type SafeStorageBridge
} from './TabSessionService'

// REAL safeStorage bridge fixture: a deterministic round-trippable codec (no electron, no mock data).
// "encrypted:<plain>" base64 — assertions verify the persisted form contains NO raw token.
function realRoundTripBridge(available = true): SafeStorageBridge {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (plain: string) => Buffer.from(`enc:${plain}`, 'utf8'),
    decryptString: (buf: Buffer) => buf.toString('utf8').replace(/^enc:/, '')
  }
}

function flags(partial: Partial<TabDangerFlags>): TabDangerFlags {
  return tabDangerFlagsSchema.parse(partial)
}

describe('resolveDangerArgs — per-tool argv table (05-spec §5.4)', () => {
  it('claude skipPermissions -> --dangerously-skip-permissions (only when L1 unlocked)', () => {
    const unlocked = resolveDangerArgs(flags({ skipPermissions: true }), 'claude-code', true)
    expect(unlocked.args).toEqual(['--dangerously-skip-permissions'])
    expect(unlocked.degradedDanger).toBe(false)
  })

  it('codex fullAccess -> --dangerously-bypass-approvals-and-sandbox', () => {
    const unlocked = resolveDangerArgs(flags({ fullAccess: true }), 'codex', true)
    expect(unlocked.args).toEqual(['--dangerously-bypass-approvals-and-sandbox'])
  })

  it('antigravity (agy) compatibility yolo bit -> --dangerously-skip-permissions', () => {
    const unlocked = resolveDangerArgs(flags({ yolo: true }), 'antigravity', true)
    expect(unlocked.args).toEqual(['--dangerously-skip-permissions'])
  })

  it('gemini-cli yolo -> --yolo', () => {
    const unlocked = resolveDangerArgs(flags({ yolo: true }), 'gemini-cli', true)
    expect(unlocked.args).toEqual(['--yolo'])
  })

  it('claude ignores codex/yolo bits (one flag per tool)', () => {
    const result = resolveDangerArgs(flags({ fullAccess: true, yolo: true }), 'claude-code', true)
    expect(result.args).toEqual([]) // claude only honours skipPermissions
    expect(result.requested).toBe(false)
  })
})

describe('double-gate truth table (per-tab x L1)', () => {
  const tool: AiToolTypeValue = 'claude-code'
  it('(per-tab true, L1 true) => danger argv emitted', () => {
    const r = resolveDangerArgs(flags({ skipPermissions: true }), tool, true)
    expect(r.args).toEqual(['--dangerously-skip-permissions'])
    expect(r.degradedDanger).toBe(false)
  })
  it('(per-tab true, L1 false) => degraded, no argv', () => {
    const r = resolveDangerArgs(flags({ skipPermissions: true }), tool, false)
    expect(r.args).toEqual([])
    expect(r.degradedDanger).toBe(true)
  })
  it('(per-tab false, L1 true) => no argv, not degraded', () => {
    const r = resolveDangerArgs(flags({ skipPermissions: false }), tool, true)
    expect(r.args).toEqual([])
    expect(r.degradedDanger).toBe(false)
  })
  it('(per-tab false, L1 false) => no argv, not degraded', () => {
    const r = resolveDangerArgs(flags({ skipPermissions: false }), tool, false)
    expect(r.args).toEqual([])
    expect(r.degradedDanger).toBe(false)
  })

  it('hasDangerRequested matches the first gate per tool', () => {
    expect(hasDangerRequested(flags({ skipPermissions: true }), 'claude-code')).toBe(true)
    expect(hasDangerRequested(flags({ fullAccess: true }), 'codex')).toBe(true)
    expect(hasDangerRequested(flags({ yolo: true }), 'antigravity')).toBe(true)
    expect(hasDangerRequested(flags({ skipPermissions: true }), 'codex')).toBe(false)
  })
})

describe('parseDangerFlagsFromArgs (capture-current reverse-parse)', () => {
  it('reverse-parses each per-tool flag', () => {
    expect(parseDangerFlagsFromArgs(['--dangerously-skip-permissions'])).toMatchObject({ skipPermissions: true })
    expect(parseDangerFlagsFromArgs(['--dangerously-skip-permissions'], 'antigravity')).toMatchObject({
      skipPermissions: false,
      yolo: true
    })
    expect(parseDangerFlagsFromArgs(['--dangerously-bypass-approvals-and-sandbox'])).toMatchObject({ fullAccess: true })
    expect(parseDangerFlagsFromArgs(['--yolo'])).toMatchObject({ yolo: true })
  })
  it('bare argv -> all false', () => {
    expect(parseDangerFlagsFromArgs(['--add-dir', '/repo'])).toEqual({ skipPermissions: false, yolo: false, fullAccess: false })
  })
})

describe('computeStableKey (05-spec §5.7) — hash(toolType+cwd+commandHash), NOT pid', () => {
  it('is identical across different pids for the same logical session', () => {
    // two captures of the same logical session at different pids (pid is not part of the key).
    const keyPid1234 = computeStableKey({ toolType: 'claude-code', cwd: 'C:/repo/app', commandHash: hashCommand('claude --add-dir C:/repo/app') })
    const keyPid9876 = computeStableKey({ toolType: 'claude-code', cwd: 'C:/repo/app', commandHash: hashCommand('claude --add-dir C:/repo/app') })
    expect(keyPid1234).toBe(keyPid9876)
  })
  it('is path-normalized (case + slash insensitive) and is a stable hex digest (no pid baked in)', () => {
    const a = computeStableKey({ toolType: 'codex', cwd: 'C:\\Repo\\App\\', commandHash: 'abc' })
    const b = computeStableKey({ toolType: 'codex', cwd: 'c:/repo/app', commandHash: 'abc' })
    expect(a).toBe(b)
    // a 32-char sha256 hex prefix; identical for the same logical session regardless of pid (no pid
    // is ever an input to computeStableKey — see the signature).
    expect(a).toMatch(/^[0-9a-f]{32}$/)
    const samePidless = computeStableKey({ toolType: 'codex', cwd: 'c:/repo/app', commandHash: 'abc' })
    expect(samePidless).toBe(a)
  })
  it('differs when toolType or cwd differs', () => {
    const base = computeStableKey({ toolType: 'claude-code', cwd: '/repo', commandHash: 'h' })
    expect(computeStableKey({ toolType: 'codex', cwd: '/repo', commandHash: 'h' })).not.toBe(base)
    expect(computeStableKey({ toolType: 'claude-code', cwd: '/other', commandHash: 'h' })).not.toBe(base)
  })
})

describe('envSnapshot — SAFE_ENV_KEYS filter + sensitive-key safeStorage envelope', () => {
  it('keeps whitelisted keys, drops non-whitelisted, never stores raw token', () => {
    const bridge = realRoundTripBridge()
    const snapshot = filterEnvSnapshot({
      PATH: '/usr/bin',
      HOME: '/home/me',
      SOME_RANDOM_KEY: 'dropme',          // not in SAFE_ENV_KEYS -> dropped
      ANTHROPIC_API_KEY: 'sk-secret-123'  // sensitive -> enveloped, NEVER plaintext
    }, bridge)

    expect(snapshot.PATH).toBe('/usr/bin')
    expect(snapshot.HOME).toBe('/home/me')
    expect(snapshot.SOME_RANDOM_KEY).toBeUndefined()
    // persisted sensitive value must NOT contain the raw token anywhere.
    expect(JSON.stringify(snapshot)).not.toContain('sk-secret-123')
    expect(snapshot.ANTHROPIC_API_KEY).toContain('__devhubEncrypted')
  })

  it('round-trips the enveloped sensitive value after decrypt', () => {
    const bridge = realRoundTripBridge()
    const snapshot = filterEnvSnapshot({ PATH: '/bin', OPENAI_API_KEY: 'tok-xyz' }, bridge)
    const decrypted = decryptEnvSnapshot(snapshot, bridge)
    expect(decrypted.PATH).toBe('/bin')
    expect(decrypted.OPENAI_API_KEY).toBe('tok-xyz')
  })

  it('redacts (never plaintext) and drops on decrypt when encryption is unavailable', () => {
    const bridge = realRoundTripBridge(false)
    const snapshot = filterEnvSnapshot({ AUTH_TOKEN: 'plain-secret' }, bridge)
    expect(JSON.stringify(snapshot)).not.toContain('plain-secret')
    const decrypted = decryptEnvSnapshot(snapshot, bridge)
    expect(decrypted.AUTH_TOKEN).toBeUndefined() // redacted-at-rest leaf is dropped, not surfaced raw
  })

  it('mergeArgs concatenates plan + extra + danger in order', () => {
    expect(mergeArgs(['--add-dir', '/r'], ['--verbose'], ['--dangerously-skip-permissions']))
      .toEqual(['--add-dir', '/r', '--verbose', '--dangerously-skip-permissions'])
  })
})
