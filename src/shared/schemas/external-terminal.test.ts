import { describe, it, expect } from 'vitest'

import {
  consoleInjectRequestSchema,
  launchResultSchema,
  managedTerminalCapabilitiesSchema,
  managedTerminalSessionSchema
} from './external-terminal'
import { consoleBridgeInjectParamsSchema } from './console-bridge-rpc'
import { tabBatchProgressEventSchema, tabBatchRelaunchResultItemSchema } from './tab-session'

// source: 0602/03-spec §3/§5.2 + finding #26 — the client-facing console-inject contract and the
// bridge transport contract describe the same logical per-character delay; their charDelayMs bounds
// must not drift. Previously external-terminal's charDelayMs was unbounded while the RPC side capped
// it at 1000ms, so an out-of-range value passed the client schema and only failed at the bridge.
describe('console-inject charDelayMs bound parity (finding #26)', () => {
  it('rejects charDelayMs above 1000 at the client-facing contract', () => {
    expect(consoleInjectRequestSchema.safeParse({ pid: 1, text: 'x', charDelayMs: 5000 }).success).toBe(false)
  })

  it('agrees with the transport contract on out-of-range charDelayMs', () => {
    const clientResult = consoleInjectRequestSchema.safeParse({ pid: 1, text: 'x', charDelayMs: 5000 }).success
    const transportResult = consoleBridgeInjectParamsSchema.safeParse({ pid: 1, text: 'x', charDelayMs: 5000 }).success
    expect(clientResult).toBe(transportResult)
    expect(clientResult).toBe(false)
  })

  it('accepts the in-range boundary and default', () => {
    expect(consoleInjectRequestSchema.safeParse({ pid: 1, text: 'x', charDelayMs: 1000 }).success).toBe(true)
    expect(consoleInjectRequestSchema.parse({ pid: 1, text: 'x' }).charDelayMs).toBe(5)
  })
})

describe('launch and tab relaunch pid contracts', () => {
  const tabId = '00000000-0000-4000-8000-000000000abc'
  const batchId = '00000000-0000-4000-8000-000000000def'

  it('allows wt-style launches with only terminalPid or with a resolved attachable pid', () => {
    expect(launchResultSchema.parse({ ok: true, terminalPid: 9001 })).toEqual({ ok: true, terminalPid: 9001 })
    expect(launchResultSchema.parse({ ok: true, pid: 7777, terminalPid: 9001 })).toEqual({
      ok: true,
      pid: 7777,
      terminalPid: 9001
    })
  })

  it('rejects zero pid values at the launch and tab batch boundaries', () => {
    expect(launchResultSchema.safeParse({ ok: true, pid: 0 }).success).toBe(false)
    expect(launchResultSchema.safeParse({ ok: true, terminalPid: 0 }).success).toBe(false)
    expect(tabBatchRelaunchResultItemSchema.safeParse({ tabId, outcome: 'launched', pid: 0 }).success).toBe(false)
    expect(tabBatchRelaunchResultItemSchema.safeParse({ tabId, outcome: 'launched', terminalPid: 0 }).success).toBe(false)
    expect(tabBatchProgressEventSchema.safeParse({
      batchId,
      tabId,
      outcome: 'launched',
      pid: 0,
      index: 0,
      total: 1
    }).success).toBe(false)
  })

  it('allows tab batch items to carry terminalPid separately from attachable pid', () => {
    expect(tabBatchRelaunchResultItemSchema.parse({
      tabId,
      outcome: 'launched',
      terminalPid: 9001
    })).toEqual({
      tabId,
      outcome: 'launched',
      terminalPid: 9001,
      degradedDanger: false
    })
    expect(tabBatchRelaunchResultItemSchema.parse({
      tabId,
      outcome: 'launched',
      pid: 7777,
      terminalPid: 9001
    })).toEqual({
      tabId,
      outcome: 'launched',
      pid: 7777,
      terminalPid: 9001,
      degradedDanger: false
    })
  })
})

describe('managed terminal profile capability contract', () => {
  it('keeps shell availability distinct from the resolved profile identity', () => {
    const capabilities = managedTerminalCapabilitiesSchema.parse({
      available: true,
      backend: 'node-pty',
      checkedAt: 1,
      profiles: [
        { shell: 'default', available: true, profileKind: 'cmd', displayLabel: 'Command Prompt' },
        { shell: 'bash', available: true, profileKind: 'git-bash', displayLabel: 'Git Bash' },
        { shell: 'pwsh', available: false, profileKind: 'pwsh', displayLabel: 'PowerShell', reason: 'not found' }
      ]
    })

    expect(capabilities.profiles).toEqual(expect.arrayContaining([
      expect.objectContaining({ shell: 'bash', available: true, profileKind: 'git-bash', displayLabel: 'Git Bash' }),
      expect.objectContaining({ shell: 'pwsh', available: false, reason: 'not found' })
    ]))
  })

  it('echoes the resolved profile kind and display label on a managed session', () => {
    const session = managedTerminalSessionSchema.parse({
      id: '11111111-1111-4111-8111-111111111111',
      pid: 4242,
      title: 'Project shell',
      cwd: 'D:/project',
      ownerTaskId: null,
      shell: 'bash',
      resolvedProfileKind: 'git-bash',
      displayLabel: 'Git Bash',
      launchMode: 'shell',
      toolType: null,
      profileId: null,
      tabId: null,
      stableKey: null,
      cols: 100,
      rows: 30,
      status: 'running',
      createdAt: 1,
      exitedAt: null,
      exitCode: null,
      signal: null
    })

    expect(session).toMatchObject({
      shell: 'bash',
      resolvedProfileKind: 'git-bash',
      displayLabel: 'Git Bash'
    })
  })
})
