import { describe, it, expect, vi } from 'vitest'

import { ConsoleInputMode } from './ConsoleInputMode'
import type { ConsoleInjectBridge, InjectModeExecutionContext } from './IInjectMode'
import type { InjectActionV2 } from '@shared/schemas/inject'

// source: 0602/03-spec §5.3 + finding #37 — ConsoleInputMode previously hardcoded appendEnter:true
// and never forwarded charDelayMs, so inject pacing/Enter behavior could not be controlled by the
// caller. These tests assert: (1) the default still submits (appendEnter:true) for the sole real
// consumer (request-continue), and (2) when the action supplies appendEnter/charDelayMs they are
// forwarded to the bridge instead of being dropped.

function makeAction(overrides: Partial<InjectActionV2> & Record<string, unknown> = {}): InjectActionV2 {
  return {
    scenario: 'manual-template',
    targetAlias: 'codex-1',
    target: { selector: 'pid', aliasOrId: 'codex-1', pid: 4321 },
    text: '请继续',
    isMetaCommand: false,
    mode: 'console-input',
    modeFallback: [],
    dryRun: false,
    countdownMs: 0,
    strictModeRequiresExplicitConfirm: false,
    confirmedBy: 'user-explicit',
    taskId: null,
    sessionId: null,
    recordingId: null,
    ...overrides
  } as unknown as InjectActionV2
}

type InjectInput = { pid: number; text: string; appendEnter?: boolean; charDelayMs?: number }

function makeBridge() {
  const calls: InjectInput[] = []
  const bridge: ConsoleInjectBridge = {
    inject: async (input: InjectInput) => {
      calls.push(input)
      return { ok: true, charsWritten: input.text.length }
    }
  }
  return { bridge, calls }
}

function makeContext(action: InjectActionV2, bridge: ConsoleInjectBridge): InjectModeExecutionContext {
  return {
    action,
    chunks: [],
    target: { resolvedPid: 4321 },
    typeSendInputChunks: vi.fn(),
    consoleBridge: bridge
  } as unknown as InjectModeExecutionContext
}

describe('ConsoleInputMode appendEnter/charDelayMs forwarding (finding #37)', () => {
  it('defaults to appendEnter:true and omits charDelayMs when the action sets neither', async () => {
    const { bridge, calls } = makeBridge()
    const mode = new ConsoleInputMode()

    const result = await mode.execute(makeContext(makeAction(), bridge))

    expect(result.success).toBe(true)
    expect(calls).toHaveLength(1)
    expect(calls[0].pid).toBe(4321)
    expect(calls[0].appendEnter).toBe(true)
    expect(calls[0].charDelayMs).toBeUndefined()
  })

  it('forwards appendEnter:false from the action (caller can stage text without submitting)', async () => {
    const { bridge, calls } = makeBridge()
    const mode = new ConsoleInputMode()

    await mode.execute(makeContext(makeAction({ appendEnter: false }), bridge))

    expect(calls[0].appendEnter).toBe(false)
  })

  it('forwards charDelayMs from the action for slow TUIs', async () => {
    const { bridge, calls } = makeBridge()
    const mode = new ConsoleInputMode()

    await mode.execute(makeContext(makeAction({ charDelayMs: 25 }), bridge))

    expect(calls[0].charDelayMs).toBe(25)
  })
})
