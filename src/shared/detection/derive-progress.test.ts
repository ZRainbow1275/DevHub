import { describe, expect, it } from 'vitest'

import {
  assertProgressInvariant,
  buildProgressConfidenceRange,
  deriveProgress,
  toDerivableProgressState,
} from './derive-progress'

describe('deriveProgress', () => {
  it('maps legacy task state into the monitor-derived progress state', () => {
    expect(toDerivableProgressState('idle')).toBe('idle')
    expect(toDerivableProgressState('waiting')).toBe('waiting-input')
    expect(toDerivableProgressState('running', 'thinking')).toBe('thinking')
    expect(toDerivableProgressState('running', 'validating')).toBe('validating')
    expect(toDerivableProgressState('running', 'completed')).toBe('completed')
    expect(toDerivableProgressState('running', 'error')).toBe('error')
    expect(toDerivableProgressState('running', undefined, 'compiling')).toBe('compiling')
    expect(toDerivableProgressState('running', undefined, 'awaiting-human')).toBe('awaiting-human')
    expect(toDerivableProgressState('running', undefined, 'stuck')).toBe('stuck')
    expect(toDerivableProgressState('running')).toBe('coding')
  })

  it('hides idle progress without exposing a percentage', () => {
    const progress = deriveProgress('idle')

    expect(progress).toMatchObject({
      mode: 'hidden',
      label: '空闲',
      phase: 'done',
      accentColor: 'neutral',
    })
    expect(progress.percentage).toBeUndefined()
    expect(() => assertProgressInvariant('idle', progress)).not.toThrow()
  })

  it.each([
    ['initializing', '初始化', 'initializing', 'info'],
    ['thinking', '思考中', 'thinking', 'active'],
    ['receiving-input', '接收输入', 'thinking', 'info'],
    ['coding', '编码中', 'coding', 'active'],
    ['compiling', '编译中', 'compiling', 'active'],
    ['validating', '确认中', 'validating', 'info'],
  ] as const)('keeps %s indeterminate without explicit evidence', (state, label, phase, accentColor) => {
    const progress = deriveProgress(state, {
      elapsedMs: 86_400_000,
      estimatedTotalMs: 1,
      confidence: 0.7,
    })

    expect(progress).toMatchObject({
      mode: 'indeterminate',
      label,
      phase,
      accentColor,
      confidence: 0.7,
    })
    expect(progress.percentage).toBeUndefined()
    expect(progress.confidenceRange).toBeUndefined()
    expect(() => assertProgressInvariant(state, progress)).not.toThrow()
  })

  it('uses only explicit active progress so retries can return to zero', () => {
    const reset = deriveProgress('coding', { explicitPercentage: 0, confidence: 0.9 })
    const direct = deriveProgress('coding', { explicitPercentage: 37.6, confidence: 0.9 })
    const clamped = deriveProgress('coding', { explicitPercentage: 120, confidence: 0.9 })

    expect(reset).toMatchObject({
      mode: 'determinate',
      percentage: 0,
      label: '编码中',
      phase: 'coding',
      accentColor: 'active',
    })
    expect(reset.confidenceRange).toBeUndefined()
    expect(direct.percentage).toBe(38)
    expect(clamped.percentage).toBe(99)
    expect(() => assertProgressInvariant('coding', reset)).not.toThrow()
    expect(() => assertProgressInvariant('coding', direct)).not.toThrow()
    expect(() => assertProgressInvariant('coding', clamped)).not.toThrow()
  })

  it('builds bounded confidence ranges for determinate progress estimates', () => {
    expect(buildProgressConfidenceRange(45, 0.92)).toEqual({ min: 42, max: 48, label: '约 42%-48%' })
    expect(buildProgressConfidenceRange(45, 0.62)).toEqual({ min: 37, max: 53, label: '约 37%-53%' })
    expect(buildProgressConfidenceRange(4, 0.3)).toEqual({ min: 0, max: 16, label: '约 0%-16%' })
    expect(buildProgressConfidenceRange(100, 1)).toEqual({ min: 97, max: 100, label: '约 97%-100%' })
    expect(buildProgressConfidenceRange(45, undefined)).toBeUndefined()
  })

  it('hides settled non-completion states instead of pretending they are 98/99/100%', () => {
    const waiting = deriveProgress('waiting-input')
    const awaitingHuman = deriveProgress('awaiting-human', { confidence: 0.6 })
    const stuck = deriveProgress('stuck', { confidence: 0.4 })
    const errored = deriveProgress('error')

    expect(waiting).toMatchObject({
      mode: 'hidden',
      label: '等待输入',
      phase: 'validating',
      accentColor: 'warning',
    })
    expect(awaitingHuman).toMatchObject({
      mode: 'hidden',
      label: '等待人工',
      phase: 'validating',
      accentColor: 'warning',
      confidence: 0.6,
    })
    expect(stuck).toMatchObject({
      mode: 'hidden',
      label: '疑似卡死',
      phase: 'stuck',
      accentColor: 'warning',
      confidence: 0.4,
    })
    expect(errored).toMatchObject({
      mode: 'hidden',
      label: '出错',
      phase: 'failed',
      accentColor: 'error',
    })
    for (const progress of [waiting, awaitingHuman, stuck, errored]) {
      expect(progress.percentage).toBeUndefined()
    }
    expect(() => assertProgressInvariant('waiting-input', waiting)).not.toThrow()
    expect(() => assertProgressInvariant('awaiting-human', awaitingHuman)).not.toThrow()
    expect(() => assertProgressInvariant('stuck', stuck)).not.toThrow()
    expect(() => assertProgressInvariant('error', errored)).not.toThrow()
  })

  it('uses 100 only for explicit completion', () => {
    const completed = deriveProgress('completed', { confidence: 0.9 })

    expect(completed).toMatchObject({
      mode: 'determinate',
      percentage: 100,
      label: '已完成',
      phase: 'done',
      accentColor: 'success',
    })
    expect(completed.confidenceRange).toBeUndefined()
    expect(() => assertProgressInvariant('completed', completed)).not.toThrow()
  })
})

describe('assertProgressInvariant', () => {
  it('rejects impossible state/progress combinations', () => {
    expect(() =>
      assertProgressInvariant('idle', {
        mode: 'determinate',
        percentage: 20,
        label: '空闲',
        phase: 'done',
        accentColor: 'neutral',
      }),
    ).toThrow(/idle state must have hidden progress/)

    expect(() =>
      assertProgressInvariant('thinking', {
        mode: 'determinate',
        percentage: 100,
        label: '思考中',
        phase: 'thinking',
        accentColor: 'active',
      }),
    ).toThrow(/active progress must be within 0..99/)

    expect(() =>
      assertProgressInvariant('completed', {
        mode: 'determinate',
        percentage: 99,
        label: '已完成',
        phase: 'done',
        accentColor: 'success',
      }),
    ).toThrow(/completed must be determinate 100/)

    expect(() =>
      assertProgressInvariant('coding', {
        mode: 'hidden',
        label: '编码中',
        phase: 'coding',
        accentColor: 'active',
      }),
    ).toThrow(/coding must be indeterminate or determinate/)
  })
})
