import type { AIMonitorState, AITaskPhase, AITaskState } from '@shared/types-extended'

export type DerivableProgressState = AIMonitorState | 'initializing'

export type DerivedProgressMode = 'hidden' | 'indeterminate' | 'determinate'
export type DerivedProgressPhase =
  | 'initializing'
  | 'thinking'
  | 'coding'
  | 'compiling'
  | 'validating'
  | 'done'
  | 'failed'
  | 'stuck'

export interface DerivedProgress {
  mode: DerivedProgressMode
  percentage?: number
  confidenceRange?: ProgressConfidenceRange
  label: string
  phase: DerivedProgressPhase
  accentColor: 'neutral' | 'info' | 'active' | 'success' | 'warning' | 'error'
  confidence?: number
}

export interface ProgressConfidenceRange {
  min: number
  max: number
  label: string
}

export interface DeriveProgressContext {
  /** @deprecated Task progress must not be inferred from elapsed time. */
  elapsedMs?: number
  /** @deprecated Task progress must not be inferred from historical duration. */
  estimatedTotalMs?: number
  confidence?: number
  explicitPercentage?: number
}

const ACTIVE_PROGRESS_STATES = new Set<DerivableProgressState>([
  'initializing',
  'thinking',
  'receiving-input',
  'coding',
  'compiling',
  'validating',
])

function activeProgress(
  label: string,
  phase: DerivedProgressPhase,
  accentColor: DerivedProgress['accentColor'],
  explicitPercentage: number | undefined,
  confidence: number | undefined,
): DerivedProgress {
  return explicitPercentage === undefined
    ? { mode: 'indeterminate', label, phase, accentColor, confidence }
    : { mode: 'determinate', percentage: explicitPercentage, label, phase, accentColor, confidence }
}

export function toDerivableProgressState(
  state: AITaskState,
  phase?: AITaskPhase,
  monitorState?: AIMonitorState,
): DerivableProgressState {
  if (monitorState) {
    return monitorState
  }

  switch (state) {
    case 'idle':
    case 'thinking':
    case 'coding':
    case 'compiling':
    case 'completed':
    case 'error':
      return state
    case 'waiting':
      return 'waiting-input'
    case 'running':
      switch (phase) {
        case 'initializing':
          return 'initializing'
        case 'thinking':
          return 'thinking'
        case 'validating':
          return 'validating'
        case 'completed':
          return 'completed'
        case 'error':
          return 'error'
        default:
          return 'coding'
      }
  }
}

export function deriveProgress(
  state: DerivableProgressState,
  ctx: DeriveProgressContext = {},
): DerivedProgress {
  const confidence = normalizeConfidence(ctx.confidence)
  const explicitPercentage = normalizePercentage(ctx.explicitPercentage)

  switch (state) {
    case 'idle':
      return { mode: 'hidden', label: '空闲', phase: 'done', accentColor: 'neutral' }
    case 'initializing':
      return activeProgress('初始化', 'initializing', 'info', explicitPercentage, confidence)
    case 'thinking':
      return activeProgress('思考中', 'thinking', 'active', explicitPercentage, confidence)
    case 'receiving-input':
      return activeProgress('接收输入', 'thinking', 'info', explicitPercentage, confidence)
    case 'coding':
      return activeProgress('编码中', 'coding', 'active', explicitPercentage, confidence)
    case 'compiling':
      return activeProgress('编译中', 'compiling', 'active', explicitPercentage, confidence)
    case 'validating':
      return activeProgress('确认中', 'validating', 'info', explicitPercentage, confidence)
    case 'waiting-input':
      return {
        mode: 'hidden',
        label: '等待输入',
        phase: 'validating',
        accentColor: 'warning',
        confidence,
      }
    case 'awaiting-human':
      return {
        mode: 'hidden',
        label: '等待人工',
        phase: 'validating',
        accentColor: 'warning',
        confidence,
      }
    case 'stuck':
      return {
        mode: 'hidden',
        label: '疑似卡死',
        phase: 'stuck',
        accentColor: 'warning',
        confidence,
      }
    case 'completed':
      return {
        mode: 'determinate',
        percentage: 100,
        label: '已完成',
        phase: 'done',
        accentColor: 'success',
        confidence,
      }
    case 'error':
      return {
        mode: 'hidden',
        label: '出错',
        phase: 'failed',
        accentColor: 'error',
        confidence,
      }
  }
}

export function assertProgressInvariant(
  state: DerivableProgressState,
  progress: DerivedProgress,
): void {
  if (state === 'idle') {
    if (progress.mode !== 'hidden') {
      throw new Error(`INVARIANT: idle state must have hidden progress, got ${progress.mode}`)
    }
    if (progress.percentage != null) {
      throw new Error(`INVARIANT: idle state must not expose percentage, got ${progress.percentage}`)
    }
  }

  if (ACTIVE_PROGRESS_STATES.has(state)) {
    if (progress.mode !== 'indeterminate' && progress.mode !== 'determinate') {
      throw new Error(`INVARIANT: ${state} must be indeterminate or determinate, got ${progress.mode}`)
    }
    if (progress.mode === 'determinate' && (
      progress.percentage == null
      || progress.percentage < 0
      || progress.percentage > 99
    )) {
      throw new Error(`INVARIANT: active progress must be within 0..99, got ${progress.percentage}`)
    }
  }

  if (state === 'waiting-input' || state === 'awaiting-human' || state === 'stuck' || state === 'error') {
    if (progress.mode !== 'hidden' || progress.percentage != null) {
      throw new Error(`INVARIANT: ${state} must have hidden progress`)
    }
  }

  if (state === 'completed') {
    if (progress.mode !== 'determinate' || progress.percentage !== 100) {
      throw new Error(`INVARIANT: ${state} must be determinate 100, got ${progress.mode}:${progress.percentage}`)
    }
  }

  if (progress.mode !== 'determinate' && progress.percentage != null) {
    throw new Error(`INVARIANT: ${progress.mode} progress must not expose percentage, got ${progress.percentage}`)
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

function normalizePercentage(value?: number): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return undefined
  }
  return Math.round(clamp(value, 0, 99))
}

function normalizeConfidence(value?: number): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return undefined
  }
  return clamp(value, 0, 1)
}

export function buildProgressConfidenceRange(percentage: number, confidence?: number): ProgressConfidenceRange | undefined {
  const normalizedConfidence = normalizeConfidence(confidence)
  if (normalizedConfidence === undefined) return undefined

  const normalizedPercentage = Math.round(clamp(percentage, 0, 100))
  const radius = normalizedConfidence >= 0.9
    ? 3
    : normalizedConfidence >= 0.7
      ? 5
      : normalizedConfidence >= 0.5
        ? 8
        : 12
  const min = Math.max(0, normalizedPercentage - radius)
  const max = Math.min(100, normalizedPercentage + radius)
  if (min === max) return undefined
  return { min, max, label: `约 ${min}%-${max}%` }
}
