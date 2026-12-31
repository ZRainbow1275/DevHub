import { describe, expect, it, vi } from 'vitest'
import type { InjectResult, TaskRun } from '@shared/schemas/r8-runtime'
import {
  WatchdogActionExecutor,
  type WatchdogActionExecutorAdapters,
  type WatchdogRequestContinuePolicy
} from './ActionExecutor'
import type { WatchdogEvent, WatchdogInstance } from './WatchdogEngine'

// source: 0602/01-spec §3.8 / §8 / research/02 §5 (gaps 1 & 3) — watchdog integration tests:
// - flag OFF: restart-resume inject still sends 'continue' via the original path (byte-identical R8).
// - flag ON: it sends the configured text and respects armOn + cooldown / max-nudges.

const instance: WatchdogInstance = {
  instanceId: 'inst-1',
  pid: 4321,
  processStartedAt: 123_456,
  alias: 'claude-main',
  tool: 'claude',
  mode: 'lenient',
  perPhase: { receivingInputMs: 1, thinkingMs: 1, runningMs: 1, awaitingHumanMs: 1 },
  enabledSources: ['stdout'],
  graceUntil: 0,
  state: 'stuck',
  consecutiveStuckCount: 1,
  lastHeartbeatAt: 0,
  lastAcceptedHeartbeatAt: 0,
  actionPolicy: 'restart',
  phase: 'running',
  createdAt: 0
}

function makeTask(): TaskRun {
  return {
    runId: 'run-1',
    taskId: 'task-1',
    row: { id: 'row-1', tool: 'claude', allow_inject: true } as TaskRun['row'],
    status: 'running',
    attempts: 0,
    attemptCount: 0,
    maxRetry: 0,
    queuedAt: 10,
    startedAt: 10,
    endedAt: null,
    retryBackoffMs: null,
    nextRetryAt: null,
    exitCode: null,
    error: null,
    errorCode: null,
    errorMessage: null,
    parallelGroup: null,
    artifactsPath: null,
    injectActionId: null,
    recordingId: null
  } as TaskRun
}

function injectOk(): InjectResult {
  return { actionId: 'inj-1', success: true, error: null } as unknown as InjectResult
}

function event(action: string, reason = 'heartbeat-timeout-final'): WatchdogEvent {
  return {
    eventId: `evt-${action}-${Math.random().toString(36).slice(2)}`,
    type: 'action-taken',
    at: 1,
    instanceId: 'inst-1',
    processStartedAt: instance.processStartedAt,
    data: { action, reason }
  }
}

function buildAdapters(overrides: Partial<WatchdogActionExecutorAdapters> = {}): {
  adapters: WatchdogActionExecutorAdapters
  executeInject: ReturnType<typeof vi.fn>
  executeManagedRequestContinue: ReturnType<typeof vi.fn>
} {
  const task = makeTask()
  const executeInject = vi.fn(async () => injectOk())
  const executeManagedRequestContinue = vi.fn(async () => ({ actionId: 'inj-managed-1', success: true, error: null }))
  const adapters: WatchdogActionExecutorAdapters = {
    validateProcessIdentity: () => 'alive',
    listTasks: () => [task],
    completeTaskRun: () => task,
    markTaskAwaitingHuman: () => task,
    executeInject,
    executeManagedRequestContinue,
    emitNotification: vi.fn(async () => ({ id: 'note-1' } as never)),
    ...overrides
  }
  return { adapters, executeInject, executeManagedRequestContinue }
}

describe('WatchdogActionExecutor request-continue integration', () => {
  it('refuses every automatic side effect when the watchdog PID was reused', async () => {
    const { adapters, executeInject } = buildAdapters({ validateProcessIdentity: () => 'stale' })
    const completeTaskRun = vi.spyOn(adapters, 'completeTaskRun')
    const emitNotification = vi.spyOn(adapters, 'emitNotification')
    const result = await new WatchdogActionExecutor(adapters).execute(event('restart'), [instance])

    expect(result).toMatchObject({ status: 'skipped', errors: [expect.stringContaining('E_STALE')] })
    expect(completeTaskRun).not.toHaveBeenCalled()
    expect(executeInject).not.toHaveBeenCalled()
    expect(emitNotification).not.toHaveBeenCalled()
  })

  it('rejects an action event from a different process generation', async () => {
    const { adapters, executeInject } = buildAdapters()
    const completeTaskRun = vi.spyOn(adapters, 'completeTaskRun')
    const emitNotification = vi.spyOn(adapters, 'emitNotification')

    const result = await new WatchdogActionExecutor(adapters).execute({
      ...event('restart'),
      processStartedAt: instance.processStartedAt + 1
    }, [instance])

    expect(result).toMatchObject({ status: 'skipped', errors: [expect.stringContaining('E_STALE')] })
    expect(completeTaskRun).not.toHaveBeenCalled()
    expect(executeInject).not.toHaveBeenCalled()
    expect(emitNotification).not.toHaveBeenCalled()
  })

  it('revalidates the exact process generation immediately before mutating a task', async () => {
    const identities: Array<'alive' | 'stale'> = ['alive', 'stale']
    const validateProcessIdentity = vi.fn(() => identities.shift() ?? 'stale')
    const { adapters, executeInject } = buildAdapters({ validateProcessIdentity })
    const completeTaskRun = vi.spyOn(adapters, 'completeTaskRun')

    const result = await new WatchdogActionExecutor(adapters).execute(event('restart'), [instance])

    expect(validateProcessIdentity).toHaveBeenCalledTimes(2)
    expect(result.errors).toContainEqual(expect.stringContaining('E_STALE'))
    expect(completeTaskRun).not.toHaveBeenCalled()
    expect(executeInject).not.toHaveBeenCalled()
  })

  it('revalidates the exact process generation immediately before alias injection', async () => {
    const identities: Array<'alive' | 'stale'> = ['alive', 'alive', 'stale']
    const validateProcessIdentity = vi.fn(() => identities.shift() ?? 'stale')
    const { adapters, executeInject } = buildAdapters({ validateProcessIdentity })

    const result = await new WatchdogActionExecutor(adapters).execute(event('restart'), [instance])

    expect(validateProcessIdentity).toHaveBeenCalledTimes(3)
    expect(result.steps).toContainEqual(expect.objectContaining({
      kind: 'inject',
      status: 'failed',
      message: expect.stringContaining('E_STALE')
    }))
    expect(executeInject).not.toHaveBeenCalled()
  })

  it('flag OFF: restart-resume inject still sends "continue" via the original path (R8 regression guard)', async () => {
    // No getRequestContinuePolicy adapter wired -> R8 path. Byte-identical behaviour.
    const { adapters, executeInject } = buildAdapters()
    const executor = new WatchdogActionExecutor(adapters)
    await executor.execute(event('restart'), [instance])
    expect(executeInject).toHaveBeenCalledTimes(1)
    expect(executeInject.mock.calls[0][0]).toMatchObject({
      scenario: 'watchdog-restart-resume',
      text: 'continue',
      mode: 'sendinput',
      modeFallback: ['clipboard-paste', 'uia'],
      confirmedBy: 'watchdog-action-executor'
    })
  })

  it('flag OFF (policy disabled): a restart still injects "continue" even when a policy adapter exists', async () => {
    const policy: WatchdogRequestContinuePolicy = { enabled: false, text: '请继续', armOn: ['suspect', 'stalled', 'awaiting-human'], cooldownReady: true, nudgesRemaining: true }
    const { adapters, executeInject } = buildAdapters({ getRequestContinuePolicy: () => policy })
    const executor = new WatchdogActionExecutor(adapters)
    await executor.execute(event('restart'), [instance])
    // restart action never consults the policy (armStateForAction('restart') is null) -> text 'continue'.
    expect(executeInject.mock.calls[0][0]).toMatchObject({ text: 'continue' })
  })

  it('flag OFF: a non-restart action does NOT inject (R8 only injects on restart)', async () => {
    const { adapters, executeInject } = buildAdapters()
    const executor = new WatchdogActionExecutor(adapters)
    await executor.execute(event('human-intervention'), [instance])
    expect(executeInject).not.toHaveBeenCalled()
  })

  it('flag ON: an armOn (human-intervention->awaiting-human) action injects the configured text WHEN the live gate passes', async () => {
    const policy: WatchdogRequestContinuePolicy = { enabled: true, text: '请继续', armOn: ['suspect', 'stalled', 'awaiting-human'], cooldownReady: true, nudgesRemaining: true }
    const recordRequestContinueNudge = vi.fn()
    const evaluateRequestContinueGate = vi.fn(async () => ({
      pass: true,
      vetoGate: null,
      managedSessionId: '11111111-1111-4111-8111-111111111111',
      processStartedAt: instance.processStartedAt
    }))
    const { adapters, executeInject, executeManagedRequestContinue } = buildAdapters({
      getRequestContinuePolicy: () => policy,
      evaluateRequestContinueGate,
      recordRequestContinueNudge
    })
    const executor = new WatchdogActionExecutor(adapters)
    await executor.execute(event('human-intervention'), [instance])
    expect(evaluateRequestContinueGate).toHaveBeenCalledTimes(1)
    expect(executeInject).not.toHaveBeenCalled()
    expect(executeManagedRequestContinue).toHaveBeenCalledWith({
      instance,
      task: expect.any(Object),
      managedSessionId: '11111111-1111-4111-8111-111111111111',
      processStartedAt: instance.processStartedAt,
      text: '请继续',
    })
    expect(recordRequestContinueNudge).toHaveBeenCalledWith({ instance, task: expect.any(Object), success: true })
  })

  it('flag ON: a gate result without an exact managed generation fails closed', async () => {
    const policy: WatchdogRequestContinuePolicy = { enabled: true, text: '请继续', armOn: ['awaiting-human'], cooldownReady: true, nudgesRemaining: true }
    const recordRequestContinueNudge = vi.fn()
    const { adapters, executeInject, executeManagedRequestContinue } = buildAdapters({
      getRequestContinuePolicy: () => policy,
      evaluateRequestContinueGate: async () => ({ pass: true, vetoGate: null }),
      recordRequestContinueNudge
    })
    const executor = new WatchdogActionExecutor(adapters)

    const result = await executor.execute(event('human-intervention'), [instance])

    expect(executeInject).not.toHaveBeenCalled()
    expect(executeManagedRequestContinue).not.toHaveBeenCalled()
    expect(recordRequestContinueNudge).toHaveBeenCalledWith({ instance, task: expect.any(Object), success: false })
    expect(result.steps).toContainEqual(expect.objectContaining({
      kind: 'inject',
      status: 'skipped',
      message: expect.stringContaining('lost its managed terminal generation')
    }))
  })

  it('flag ON: the LIVE gate veto (spinner present / working instance) SKIPs the inject (SAFETY: never inject a working instance)', async () => {
    const policy: WatchdogRequestContinuePolicy = { enabled: true, text: '请继续', armOn: ['suspect', 'stalled', 'awaiting-human'], cooldownReady: true, nudgesRemaining: true }
    const recordRequestContinueNudge = vi.fn()
    const evaluateRequestContinueGate = vi.fn(async () => ({ pass: false, vetoGate: 'spinner-present' }))
    const { adapters, executeInject } = buildAdapters({ getRequestContinuePolicy: () => policy, evaluateRequestContinueGate, recordRequestContinueNudge })
    const executor = new WatchdogActionExecutor(adapters)
    await executor.execute(event('human-intervention'), [instance])
    expect(evaluateRequestContinueGate).toHaveBeenCalledTimes(1)
    expect(executeInject).not.toHaveBeenCalled()
    expect(recordRequestContinueNudge).not.toHaveBeenCalled()
  })

  it('flag ON: NO gate evaluator wired -> fail-safe SKIP (heartbeat-stall alone never auto-injects)', async () => {
    const policy: WatchdogRequestContinuePolicy = { enabled: true, text: '请继续', armOn: ['suspect', 'stalled', 'awaiting-human'], cooldownReady: true, nudgesRemaining: true }
    const { adapters, executeInject } = buildAdapters({ getRequestContinuePolicy: () => policy })
    const executor = new WatchdogActionExecutor(adapters)
    await executor.execute(event('human-intervention'), [instance])
    expect(executeInject).not.toHaveBeenCalled()
  })

  it('flag ON: respects cooldown (cooldownReady=false -> SKIP without even evaluating the gate)', async () => {
    const policy: WatchdogRequestContinuePolicy = { enabled: true, text: '请继续', armOn: ['stalled', 'awaiting-human'], cooldownReady: false, nudgesRemaining: true }
    const evaluateRequestContinueGate = vi.fn(async () => ({ pass: true, vetoGate: null }))
    const { adapters, executeInject } = buildAdapters({ getRequestContinuePolicy: () => policy, evaluateRequestContinueGate })
    const executor = new WatchdogActionExecutor(adapters)
    await executor.execute(event('fallback-tool'), [instance])
    expect(executeInject).not.toHaveBeenCalled()
    expect(evaluateRequestContinueGate).not.toHaveBeenCalled()
  })

  it('flag ON: respects max-nudges (nudgesRemaining=false -> SKIP, give up)', async () => {
    const policy: WatchdogRequestContinuePolicy = { enabled: true, text: '请继续', armOn: ['stalled', 'awaiting-human'], cooldownReady: true, nudgesRemaining: false }
    const evaluateRequestContinueGate = vi.fn(async () => ({ pass: true, vetoGate: null }))
    const { adapters, executeInject } = buildAdapters({ getRequestContinuePolicy: () => policy, evaluateRequestContinueGate })
    const executor = new WatchdogActionExecutor(adapters)
    await executor.execute(event('fallback-tool'), [instance])
    expect(executeInject).not.toHaveBeenCalled()
    expect(evaluateRequestContinueGate).not.toHaveBeenCalled()
  })

  it('flag ON: a restart still uses configured text only via the restart path defaulting to continue', async () => {
    // restart path is independent of the armOn extension: it remains 'continue' (R8 byte-identical),
    // because resolveRequestContinuePolicy returns null for the restart action.
    const policy: WatchdogRequestContinuePolicy = { enabled: true, text: '请继续', armOn: ['suspect', 'stalled', 'awaiting-human'], cooldownReady: true, nudgesRemaining: true }
    const { adapters, executeInject } = buildAdapters({ getRequestContinuePolicy: () => policy })
    const executor = new WatchdogActionExecutor(adapters)
    await executor.execute(event('restart'), [instance])
    expect(executeInject.mock.calls[0][0]).toMatchObject({ text: 'continue' })
  })
})
