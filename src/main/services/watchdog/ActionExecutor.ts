import type { InjectResult, TaskRun } from '@shared/schemas/r8-runtime'
import type { NotifyEmitResponse } from '@shared/schemas/notification'
import type { RequestContinueArmState } from '@shared/schemas/inject'
import type { PidLivenessState, WatchdogEvent, WatchdogInstance } from './WatchdogEngine'

type WatchdogExecutableAction = 'restart' | 'fallback-tool' | 'escalate-model' | 'human-intervention' | 'log-only'

// source: 0602/01-spec §3.8 + research/02 §5 (gaps 1 & 3) — request-continue policy for the watchdog.
// The watchdog provides this snapshot so ActionExecutor can: (1) read the configured continue text
// (default 'continue' so R8 stays byte-identical when R9.F1.requestContinue is OFF); (2) extend the
// inject trigger from restart-only to armOn (suspect/stalled/awaiting-human) WITH cooldown +
// maxNudgesPerTask enforcement. When requestContinue is undefined (R8 path) behaviour is unchanged.
export interface WatchdogRequestContinuePolicy {
  // R9.F1.requestContinue flag is ON.
  enabled: boolean
  // configured continue text. R8 default MUST be 'continue' (byte-identical restart-resume).
  text: string
  // which watchdog states arm an auto-continue inject beyond restart (suspect/stalled/awaiting-human).
  armOn: readonly RequestContinueArmState[]
  // false when the target is cooling down (cooldownMs not elapsed) -> SKIP this nudge.
  cooldownReady: boolean
  // false once nudges >= maxNudgesPerTask -> give up, SKIP.
  nudgesRemaining: boolean
}

// source: 0602/01-spec §3.8 inject gates ①②③④ + §7 ASSERT_REQUEST_CONTINUE_CONSENT 'spinner 在场不注入'
// + §9 '绝不注入正在工作的实例'. The watchdog one-shot auto-inject MUST evaluate the six conservative
// gates against a LIVE read-tail (spinner / CPU / content-busy / stall-pattern / idle re-sample /
// countdown) immediately before injecting; ANY veto SKIPs the inject. This is the safety gate the
// heartbeat-stall detection alone cannot provide (an instance can be actively working — braille
// spinner / streaming — while its heartbeat source lapses).
export interface WatchdogRequestContinueGateDecision {
  // true only when ALL six gates pass for a LIVE sample (scheduler reached INJECTING).
  pass: boolean
  // the first vetoing gate when pass === false (for the SKIP audit message); null when pass.
  vetoGate: string | null
  // The exact DevHub-owned PTY generation that was read and authorised. The final write must use this
  // session directly instead of resolving an external console again from a reusable PID/alias.
  managedSessionId?: string
  processStartedAt?: number
}

interface WatchdogManagedRequestContinueResult {
  actionId: string | null
  success: boolean
  error: string | null
}
type WatchdogActionStepKind = 'task-queue' | 'inject' | 'notify'
type WatchdogActionStepStatus = 'success' | 'skipped' | 'failed'

export interface WatchdogActionStep {
  kind: WatchdogActionStepKind
  status: WatchdogActionStepStatus
  message: string
  targetId?: string
}

export interface WatchdogActionExecutionResult {
  eventId: string
  instanceId: string
  action: WatchdogExecutableAction
  status: 'completed' | 'partial' | 'skipped' | 'failed'
  taskRunId: string | null
  taskStatus: TaskRun['status'] | null
  injectActionId: string | null
  notificationId: string | null
  steps: WatchdogActionStep[]
  errors: string[]
  executedAt: number
}

export interface WatchdogActionExecutorAdapters {
  validateProcessIdentity: (target: Pick<WatchdogInstance, 'pid' | 'processStartedAt'>) => PidLivenessState
  listTasks: () => TaskRun[]
  completeTaskRun: (input: { runId: string; exitCode: number; errorCode: string; errorMessage: string }) => TaskRun
  markTaskAwaitingHuman: (input: { runId: string; reason: string; confirmedBy: string }) => TaskRun | null
  executeInject: (input: unknown) => Promise<InjectResult>
  emitNotification: (input: unknown) => Promise<NotifyEmitResponse>
  now?: () => number
  // source: 0602/01-spec §3.8 — request-continue policy snapshot (per instance/task). Optional so the
  // R8 restart-resume path is unchanged when not supplied. The watchdog computes cooldown / max-nudges
  // (monotonic clock) and the configured text; ActionExecutor only enforces the decision.
  getRequestContinuePolicy?: (input: { instance: WatchdogInstance; task: TaskRun; armState: RequestContinueArmState }) => WatchdogRequestContinuePolicy
  // source: 0602/01-spec §3.8 — evaluate the six conservative inject gates against a LIVE read-tail /
  // CPU sample immediately before injecting. Returns pass:false (with the veto gate) when the instance
  // is busy (spinner / CPU / content) or not a stall target, so the watchdog SKIPs the inject. Async
  // because it performs fresh reads from the owned managed-PTY tail. When absent, the armed path does NOT inject
  // (fail-safe: no gate evaluation => no auto-injection into a possibly-working instance).
  evaluateRequestContinueGate?: (input: { instance: WatchdogInstance; task: TaskRun; armState: RequestContinueArmState }) => Promise<WatchdogRequestContinueGateDecision>
  // The gate-authorised request-continue path writes only to the exact managed PTY generation carried
  // by the decision. The legacy restart path continues to use executeInject unchanged.
  executeManagedRequestContinue?: (input: {
    instance: WatchdogInstance
    task: TaskRun
    managedSessionId: string
    processStartedAt: number
    text: string
  }) => Promise<WatchdogManagedRequestContinueResult>
  // Record an executed auto-continue nudge so the watchdog can advance cooldown / nudge counters.
  recordRequestContinueNudge?: (input: { instance: WatchdogInstance; task: TaskRun; success: boolean }) => void
}

// Map a watchdog executable action to its request-continue arm state (research/02 §5: extend trigger
// from restart-only to suspect/stalled/awaiting-human). 'restart' keeps the original R8 path.
function armStateForAction(action: WatchdogExecutableAction): RequestContinueArmState | null {
  if (action === 'human-intervention') return 'awaiting-human'
  if (action === 'fallback-tool' || action === 'escalate-model') return 'stalled'
  if (action === 'log-only') return 'suspect'
  return null
}

export class WatchdogActionExecutor {
  private readonly now: () => number

  constructor(private readonly adapters: WatchdogActionExecutorAdapters) {
    this.now = adapters.now ?? (() => Date.now())
  }

  async execute(event: WatchdogEvent, instances: readonly WatchdogInstance[]): Promise<WatchdogActionExecutionResult> {
    const action = this.parseAction(event)
    const instance = event.instanceId ? instances.find(item => item.instanceId === event.instanceId) ?? null : null
    const steps: WatchdogActionStep[] = []
    const errors: string[] = []
    let taskRunId: string | null = null
    let taskStatus: TaskRun['status'] | null = null
    let injectActionId: string | null = null
    let notificationId: string | null = null

    if (!action || !event.instanceId || !instance) {
      return this.result({
        event,
        action: action ?? 'log-only',
        status: 'skipped',
        taskRunId,
        taskStatus,
        injectActionId,
        notificationId,
        steps: [{ kind: 'task-queue', status: 'skipped', message: 'watchdog action event has no resolved instance' }],
        errors
      })
    }

    const eventGenerationError = !Number.isSafeInteger(event.processStartedAt) || Number(event.processStartedAt) <= 0
      ? 'E_NOT_READY:watchdog action event has no process generation'
      : event.processStartedAt !== instance.processStartedAt
        ? 'E_STALE:watchdog action event belongs to a different process generation'
        : null
    const initialIdentityError = eventGenerationError ?? this.processIdentityError(instance, 'before automatic action')
    if (initialIdentityError) {
      return this.result({
        event,
        action,
        status: 'skipped',
        taskRunId,
        taskStatus,
        injectActionId,
        notificationId,
        steps: [{ kind: 'task-queue', status: 'skipped', message: `${initialIdentityError}; automatic action refused` }],
        errors: [initialIdentityError]
      })
    }

    const task = this.findTaskForInstance(instance)
    if (task) {
      const taskIdentityError = this.processIdentityError(instance, 'before task mutation')
      if (taskIdentityError) {
        return this.result({
          event,
          action,
          status: 'skipped',
          taskRunId: task.runId,
          taskStatus: task.status,
          injectActionId,
          notificationId,
          steps: [{ kind: 'task-queue', status: 'skipped', targetId: task.runId, message: taskIdentityError }],
          errors: [taskIdentityError]
        })
      }
      const taskStep = this.applyTaskAction(action, task, event)
      taskRunId = taskStep.task?.runId ?? task.runId
      taskStatus = taskStep.task?.status ?? task.status
      steps.push(taskStep.step)
      if (taskStep.error) errors.push(taskStep.error)
    } else {
      steps.push({ kind: 'task-queue', status: 'skipped', message: 'no unambiguous task queue run matched watchdog instance' })
    }

    const policy = task ? this.resolveRequestContinuePolicy(action, instance, task) : null
    const restartInject = action === 'restart' && task?.row.allow_inject === true
    const armedCandidate = action !== 'restart'
      && task?.row.allow_inject === true
      && policy !== null
      && policy.enabled
      && policy.cooldownReady
      && policy.nudgesRemaining
    if (restartInject && task) {
      const injectStep = await this.executeRestartResumeInject(instance, task, policy)
      injectActionId = injectStep.result?.actionId ?? null
      steps.push(injectStep.step)
      if (injectStep.error) errors.push(injectStep.error)
    } else if (armedCandidate && task) {
      const armState = armStateForAction(action)
      const decision = armState && this.adapters.evaluateRequestContinueGate
        ? await this.adapters.evaluateRequestContinueGate({ instance, task, armState })
        : { pass: false, vetoGate: 'no-gate-evaluator' as const }
      if (
        decision.pass
        && decision.managedSessionId
        && decision.processStartedAt === instance.processStartedAt
        && this.adapters.executeManagedRequestContinue
      ) {
        const injectStep = await this.executeManagedRequestContinue(
          instance,
          task,
          policy.text,
          decision.managedSessionId,
          decision.processStartedAt
        )
        injectActionId = injectStep.result?.actionId ?? null
        steps.push(injectStep.step)
        if (injectStep.error) errors.push(injectStep.error)
        this.adapters.recordRequestContinueNudge?.({ instance, task, success: injectStep.result?.success === true })
      } else if (decision.pass) {
        this.adapters.recordRequestContinueNudge?.({ instance, task, success: false })
        steps.push({
          kind: 'inject',
          status: 'skipped',
          targetId: task.runId,
          message: 'request-continue gate lost its managed terminal generation or observed a generation change; not injecting'
        })
      } else {
        steps.push({ kind: 'inject', status: 'skipped', targetId: task.runId, message: `request-continue gate veto (${decision.vetoGate ?? 'busy'}); not injecting into a working/non-target instance` })
      }
    }

    const notifyStep = await this.emitActionNotification(action, instance, event)
    notificationId = notifyStep.result?.id ?? null
    steps.push(notifyStep.step)
    if (notifyStep.error) errors.push(notifyStep.error)

    return this.result({
      event,
      action,
      status: this.statusFromSteps(steps),
      taskRunId,
      taskStatus,
      injectActionId,
      notificationId,
      steps,
      errors
    })
  }

  private processIdentityError(instance: WatchdogInstance, stage: string): string | null {
    const identity = this.adapters.validateProcessIdentity(instance)
    if (identity === 'alive') return null
    const code = identity === 'stale' ? 'E_STALE' : identity === 'dead' ? 'E_EXITED' : 'E_NOT_READY'
    return `${code}:watchdog process identity is ${identity} ${stage}`
  }

  private parseAction(event: WatchdogEvent): WatchdogExecutableAction | null {
    const value = event.data.action
    if (value === 'restart' || value === 'fallback-tool' || value === 'escalate-model' || value === 'human-intervention' || value === 'log-only') return value
    return null
  }

  private findTaskForInstance(instance: WatchdogInstance): TaskRun | null {
    const keys = new Set([instance.instanceId, instance.alias].filter((value): value is string => typeof value === 'string' && value.length > 0))
    const tasks = this.adapters.listTasks()
    const exactCandidates = tasks
      .filter(task => keys.has(task.runId) || keys.has(task.taskId ?? task.row.id) || keys.has(task.row.id))
      .sort((left, right) => right.queuedAt - left.queuedAt)
    const exactRunning = exactCandidates.find(task => task.status === 'running')
    if (exactRunning) return exactRunning
    const exact = exactCandidates[0]
    if (exact) return exact

    const runningForTool = tasks.filter(task => task.status === 'running' && task.row.tool === instance.tool)
    return runningForTool.length === 1 ? runningForTool[0] : null
  }

  private applyTaskAction(action: WatchdogExecutableAction, task: TaskRun, event: WatchdogEvent): { step: WatchdogActionStep; task: TaskRun | null; error: string | null } {
    if (action === 'log-only') {
      return { step: { kind: 'task-queue', status: 'skipped', targetId: task.runId, message: 'log-only policy leaves task queue unchanged' }, task, error: null }
    }

    if (task.status !== 'running') {
      return { step: { kind: 'task-queue', status: 'skipped', targetId: task.runId, message: `matched task is ${task.status}; watchdog does not force invalid queue transitions` }, task, error: null }
    }

    try {
      if (action === 'human-intervention' || action === 'fallback-tool' || action === 'escalate-model') {
        const next = this.adapters.markTaskAwaitingHuman({
          runId: task.runId,
          reason: this.taskReason(action, event),
          confirmedBy: 'watchdog-action-executor'
        })
        return {
          step: { kind: 'task-queue', status: next ? 'success' : 'skipped', targetId: task.runId, message: next ? `task moved to ${next.status}` : 'task queue did not return an updated run' },
          task: next,
          error: null
        }
      }

      const next = this.adapters.completeTaskRun({
        runId: task.runId,
        exitCode: 124,
        errorCode: 'E_WATCHDOG_RESTART',
        errorMessage: this.taskReason(action, event)
      })
      return {
        step: { kind: 'task-queue', status: 'success', targetId: task.runId, message: `task moved to ${next.status}` },
        task: next,
        error: null
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return { step: { kind: 'task-queue', status: 'failed', targetId: task.runId, message }, task, error: message }
    }
  }

  // Resolve the request-continue policy for this action. Returns null on the R8 restart path / when no
  // policy adapter is wired (keeps R8 behaviour byte-identical). Only armOn actions consult the policy.
  private resolveRequestContinuePolicy(action: WatchdogExecutableAction, instance: WatchdogInstance, task: TaskRun): WatchdogRequestContinuePolicy | null {
    if (!this.adapters.getRequestContinuePolicy) return null
    const armState = armStateForAction(action)
    if (!armState) return null
    const policy = this.adapters.getRequestContinuePolicy({ instance, task, armState })
    if (!policy.enabled || !policy.armOn.includes(armState)) return null
    return policy
  }

  private async executeRestartResumeInject(instance: WatchdogInstance, task: TaskRun, policy: WatchdogRequestContinuePolicy | null): Promise<{ step: WatchdogActionStep; result: InjectResult | null; error: string | null }> {
    const identityError = this.processIdentityError(instance, 'before alias injection')
    if (identityError) {
      return { step: { kind: 'inject', status: 'failed', targetId: task.runId, message: identityError }, result: null, error: identityError }
    }
    try {
      const text = policy?.enabled ? policy.text : 'continue'
      const requestContinueEnabled = policy?.enabled === true
      const result = await this.adapters.executeInject({
        scenario: 'watchdog-restart-resume',
        targetAlias: instance.alias ?? instance.instanceId,
        target: { selector: 'alias', aliasOrId: instance.alias ?? instance.instanceId },
        text,
        mode: requestContinueEnabled ? 'console-input' : 'sendinput',
        modeFallback: requestContinueEnabled ? ['pty'] : ['clipboard-paste', 'uia'],
        confirmedBy: 'watchdog-action-executor',
        taskId: task.taskId ?? task.row.id
      })
      return {
        step: { kind: 'inject', status: result.success ? 'success' : 'failed', targetId: result.actionId, message: result.success ? 'restart-resume inject executed' : result.error ?? 'inject failed' },
        result,
        error: result.success ? null : result.error ?? 'E_RUNTIME:inject failed'
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return { step: { kind: 'inject', status: 'failed', message }, result: null, error: message }
    }
  }

  private async executeManagedRequestContinue(
    instance: WatchdogInstance,
    task: TaskRun,
    text: string,
    managedSessionId: string,
    processStartedAt: number
  ): Promise<{ step: WatchdogActionStep; result: WatchdogManagedRequestContinueResult | null; error: string | null }> {
    if (processStartedAt !== instance.processStartedAt) {
      const error = 'E_STALE:managed request-continue generation changed before injection'
      return { step: { kind: 'inject', status: 'failed', targetId: managedSessionId, message: error }, result: null, error }
    }
    const identityError = this.processIdentityError(instance, 'before managed request-continue injection')
    if (identityError) {
      return { step: { kind: 'inject', status: 'failed', targetId: managedSessionId, message: identityError }, result: null, error: identityError }
    }
    try {
      const result = await this.adapters.executeManagedRequestContinue!({
        instance,
        task,
        managedSessionId,
        processStartedAt,
        text
      })
      return {
        step: {
          kind: 'inject',
          status: result.success ? 'success' : 'failed',
          targetId: result.actionId ?? managedSessionId,
          message: result.success ? 'managed request-continue write executed' : result.error ?? 'managed request-continue write failed'
        },
        result,
        error: result.success ? null : result.error ?? 'E_RUNTIME:managed request-continue write failed'
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return { step: { kind: 'inject', status: 'failed', targetId: managedSessionId, message }, result: null, error: message }
    }
  }

  private async emitActionNotification(action: WatchdogExecutableAction, instance: WatchdogInstance, event: WatchdogEvent): Promise<{ step: WatchdogActionStep; result: NotifyEmitResponse | null; error: string | null }> {
    try {
      const result = await this.adapters.emitNotification({
        level: this.notificationLevel(action, event),
        source: 'watchdog',
        instanceId: instance.instanceId,
        title: this.notificationTitle(action),
        body: this.notificationBody(action, instance, event),
        actions: action === 'human-intervention' ? [{ label: 'Open Watchdog', actionId: 'watchdog.open' }] : []
      })
      return { step: { kind: 'notify', status: 'success', targetId: result.id, message: 'watchdog notification emitted' }, result, error: null }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return { step: { kind: 'notify', status: 'failed', message }, result: null, error: message }
    }
  }

  private notificationLevel(action: WatchdogExecutableAction, event: WatchdogEvent): 'INFO' | 'WARN' | 'ERROR' | 'FATAL' {
    if (event.data.reason === 'restart-storm') return 'FATAL'
    if (action === 'restart') return 'WARN'
    if (action === 'log-only') return 'INFO'
    return 'ERROR'
  }

  private notificationTitle(action: WatchdogExecutableAction): string {
    if (action === 'restart') return 'Watchdog restart requested'
    if (action === 'fallback-tool') return 'Watchdog fallback requested'
    if (action === 'escalate-model') return 'Watchdog model escalation requested'
    if (action === 'human-intervention') return 'Watchdog needs human intervention'
    return 'Watchdog event logged'
  }

  private notificationBody(action: WatchdogExecutableAction, instance: WatchdogInstance, event: WatchdogEvent): string {
    return `Instance ${instance.instanceId} (${instance.tool}, pid ${instance.pid}) triggered ${action}: ${String(event.data.reason ?? 'watchdog action')}`
  }

  private taskReason(action: WatchdogExecutableAction, event: WatchdogEvent): string {
    return `watchdog-${action}:${String(event.data.reason ?? 'watchdog-stuck')}`
  }

  private statusFromSteps(steps: readonly WatchdogActionStep[]): WatchdogActionExecutionResult['status'] {
    if (steps.length === 0 || steps.every(step => step.status === 'skipped')) return 'skipped'
    if (steps.every(step => step.status === 'success' || step.status === 'skipped')) return 'completed'
    if (steps.some(step => step.status === 'success')) return 'partial'
    return 'failed'
  }

  private result(input: {
    event: WatchdogEvent
    action: WatchdogExecutableAction
    status: WatchdogActionExecutionResult['status']
    taskRunId: string | null
    taskStatus: TaskRun['status'] | null
    injectActionId: string | null
    notificationId: string | null
    steps: WatchdogActionStep[]
    errors: string[]
  }): WatchdogActionExecutionResult {
    return {
      eventId: input.event.eventId,
      instanceId: input.event.instanceId ?? '',
      action: input.action,
      status: input.status,
      taskRunId: input.taskRunId,
      taskStatus: input.taskStatus,
      injectActionId: input.injectActionId,
      notificationId: input.notificationId,
      steps: input.steps,
      errors: input.errors,
      executedAt: this.now()
    }
  }
}
