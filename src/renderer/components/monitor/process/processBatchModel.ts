import {
  PROCESS_BATCH_LIMITS,
  processBatchProgressSchema,
  processBatchRequestSchema,
  processBatchResultSchema,
  type ProcessBatchAction,
  type ProcessBatchProgress,
  type ProcessBatchRequest,
  type ProcessBatchResult
} from '@shared/schemas/r8-runtime'
import i18n from '../../../i18n'

interface SuccessLike {
  success: boolean
  error?: string
}

interface SkippedLike {
  skipped: boolean
  reason?: string
}

export interface ProcessBatchRunOptions {
  delayMs?: number
  jobId?: string
}

export type ProcessBatchHandler = (pid: number, request: ProcessBatchRequest) => Promise<unknown> | unknown

function isSuccessLike(value: unknown): value is SuccessLike {
  return typeof value === 'object'
    && value !== null
    && 'success' in value
    && typeof (value as { success: unknown }).success === 'boolean'
}

function isSkippedLike(value: unknown): value is SkippedLike {
  return typeof value === 'object'
    && value !== null
    && 'skipped' in value
    && (value as { skipped: unknown }).skipped === true
}

function createJobId(): string {
  return globalThis.crypto.randomUUID()
}

function wait(delayMs: number): Promise<void> {
  if (delayMs <= 0) return Promise.resolve()
  return new Promise(resolve => setTimeout(resolve, delayMs))
}

export function normalizeBatchPids(pids: readonly number[]): number[] {
  const unique = new Set<number>()
  for (const pid of pids) {
    if (Number.isInteger(pid) && pid > 0) unique.add(pid)
  }
  return [...unique]
}

export function createProcessBatchRequest(
  action: ProcessBatchAction,
  pids: readonly number[],
  patch: Partial<Omit<ProcessBatchRequest, 'action' | 'pids'>> = {}
): ProcessBatchRequest {
  return processBatchRequestSchema.parse({
    action,
    pids: normalizeBatchPids(pids),
    ...patch
  })
}

export function getBlockedSystemKillPids(request: ProcessBatchRequest): number[] {
  if (request.action !== 'kill') return []
  return request.pids.filter(pid => pid < PROCESS_BATCH_LIMITS.SYSTEM_PID_THRESHOLD)
}

export function requiresProcessBatchConfirmation(request: ProcessBatchRequest): boolean {
  if (request.confirmed) return false
  if (request.action === 'inject-text') return PROCESS_BATCH_LIMITS.CONFIRM_REQUIRED_FOR_INJECT
  if (request.action === 'add-watchdog') return PROCESS_BATCH_LIMITS.CONFIRM_REQUIRED_FOR_WATCHDOG
  if (request.action !== 'kill') return false
  return true
}

export function buildProcessBatchConfirmMessage(request: ProcessBatchRequest): string {
  const label = String(i18n.t(`monitor.process.batch.actions.${request.action}`))
  if (request.action === 'kill') {
    const blocked = getBlockedSystemKillPids(request)
    if (blocked.length > 0) {
      return String(i18n.t('monitor.process.batch.blockedSystemPids', { pids: blocked.join(', ') }))
    }
    return String(i18n.t('monitor.process.batch.killConfirm', { count: request.pids.length }))
  }
  if (request.action === 'inject-text') {
    const text = typeof request.args.text === 'string' ? request.args.text : ''
    return String(i18n.t('monitor.process.batch.injectConfirm', {
      count: request.pids.length,
      preview: text.slice(0, 80),
    }))
  }
  if (request.action === 'add-watchdog') {
    return String(i18n.t('monitor.process.batch.watchdogConfirm', { count: request.pids.length }))
  }
  return String(i18n.t('monitor.process.batch.genericConfirm', { label, count: request.pids.length }))
}

function resultFromOutput(pid: number, output: unknown): ProcessBatchResult {
  if (output === false) {
    return processBatchResultSchema.parse({ pid, status: 'failed', error: 'operation returned false' })
  }
  if (isSkippedLike(output)) {
    return processBatchResultSchema.parse({
      pid,
      status: 'skipped',
      error: output.reason ?? 'operation skipped',
      output
    })
  }
  if (isSuccessLike(output) && !output.success) {
    return processBatchResultSchema.parse({ pid, status: 'failed', error: output.error ?? 'operation failed', output })
  }
  return processBatchResultSchema.parse({ pid, status: 'ok', output })
}

export async function runSequentialProcessBatch(
  request: ProcessBatchRequest,
  handler: ProcessBatchHandler,
  options: ProcessBatchRunOptions = {}
): Promise<ProcessBatchProgress> {
  const results: ProcessBatchResult[] = []
  const delayMs = options.delayMs ?? 0
  for (const pid of request.pids) {
    if (request.dryRun) {
      results.push(processBatchResultSchema.parse({ pid, status: 'skipped', output: { dryRun: true } }))
      continue
    }
    try {
      const output = await handler(pid, request)
      results.push(resultFromOutput(pid, output))
    } catch (error) {
      results.push(processBatchResultSchema.parse({
        pid,
        status: 'failed',
        error: error instanceof Error ? error.message : 'unknown error'
      }))
    }
    if (delayMs > 0) await wait(delayMs)
  }
  const failed = results.filter(result => result.status === 'failed').length
  return processBatchProgressSchema.parse({
    jobId: options.jobId ?? createJobId(),
    total: request.pids.length,
    completed: results.length,
    failed,
    results,
    state: 'completed'
  })
}

export function summarizeProcessBatchProgress(progress: ProcessBatchProgress, actionLabel: string): string {
  const skipped = progress.results.filter(result => result.status === 'skipped').length
  if (progress.failed === 0 && skipped === 0) {
    return String(i18n.t('monitor.process.batch.progressComplete', {
      action: actionLabel,
      completed: progress.completed,
      total: progress.total,
    }))
  }
  if (progress.failed === 0) {
    return String(i18n.t('monitor.process.batch.progressSkipped', {
      action: actionLabel,
      succeeded: progress.completed - skipped,
      total: progress.total,
      skipped,
    }))
  }
  return String(i18n.t('monitor.process.batch.progressPartial', {
    action: actionLabel,
    succeeded: progress.completed - progress.failed - skipped,
    total: progress.total,
    failed: progress.failed,
    skipped,
  }))
}
