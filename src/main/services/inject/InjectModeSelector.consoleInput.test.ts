import { describe, expect, it } from 'vitest'
import type { InjectActionV2 } from '@shared/schemas/inject'
import { InjectModeSelector } from './InjectModeSelector'

function action(overrides: Partial<InjectActionV2> = {}): InjectActionV2 {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    scenario: 'manual-template',
    target: { selector: 'alias', aliasOrId: overrides.targetAlias ?? 'claude' },
    targetAlias: overrides.targetAlias ?? 'claude',
    text: '请继续',
    textHash: 'a'.repeat(64),
    textLength: 3,
    isMetaCommand: false,
    mode: 'sendinput',
    modeFallback: [],
    dryRun: false,
    countdownMs: 3000,
    strictModeRequiresExplicitConfirm: false,
    confirmedBy: 'user-explicit',
    taskId: null,
    sessionId: null,
    recordingId: null,
    ...overrides
  } as InjectActionV2
}

describe('InjectModeSelector console-input preference', () => {
  const selector = new InjectModeSelector()

  it('prefers console-input for external CLI aliases (non-SHIM) with clipboard/sendinput fallback', () => {
    for (const alias of ['claude', 'codex', 'antigravity', 'agy', 'gemini']) {
      const plan = selector.select(action({ targetAlias: alias }), { shimInstalled: false })
      expect(plan.mode).toBe('console-input')
      expect(plan.fallback).toEqual(['clipboard-paste', 'sendinput'])
    }
  })

  it('keeps pty when a SHIM is installed for the CLI alias', () => {
    const plan = selector.select(action({ targetAlias: 'codex' }), { shimInstalled: true })
    expect(plan.mode).toBe('pty')
    expect(plan.fallback).toEqual(['clipboard-paste', 'sendinput'])
  })

  it('routes meta-commands to pty regardless', () => {
    const plan = selector.select(action({ targetAlias: 'claude', isMetaCommand: true }), { shimInstalled: false })
    expect(plan.mode).toBe('pty')
  })

  it('does not change GUI alias behavior', () => {
    const plan = selector.select(action({ targetAlias: 'cursor', mode: 'sendinput' }), { shimInstalled: false })
    expect(plan.mode).toBe('clipboard-paste')
    expect(plan.fallback).toEqual(['uia', 'sendinput'])
  })

  it('honors an explicit modeFallback override unchanged', () => {
    const plan = selector.select(action({ targetAlias: 'claude', mode: 'uia', modeFallback: ['sendinput'] }), { shimInstalled: false })
    expect(plan.mode).toBe('uia')
    expect(plan.fallback).toEqual(['sendinput'])
  })

  it('keeps request-continue explicit background-only modes unchanged', () => {
    const plan = selector.select(
      action({
        scenario: 'watchdog-restart-resume',
        targetAlias: 'claude',
        mode: 'console-input',
        modeFallback: ['pty']
      }),
      { shimInstalled: false }
    )
    expect(plan.mode).toBe('console-input')
    expect(plan.fallback).toEqual(['pty'])
  })
})
