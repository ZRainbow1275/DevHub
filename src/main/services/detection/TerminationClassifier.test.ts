import { describe, expect, it } from 'vitest'
import type { AITask } from '@shared/types-extended'
import { classifyTermination } from './TerminationClassifier'

// source: U1 (deep-review hardening) — completed-vs-killed gap. A genuinely COMPLETED task whose
// completion phrase has SCROLLED OUT of the read-tail and whose live completionScore has DECAYED gets
// classified 'killed' on clean exit (step 4, !processAlive) instead of 'completed'. The classifier must
// prefer 'completed' when there is durable prior-completion evidence (caller-supplied everCompleted OR
// the task itself latched completion), while a not-alive task with NO completion evidence still
// classifies 'killed'.

function makeTask(partial: Partial<AITask> = {}): AITask {
  const now = Date.now()
  return {
    id: 'task-u1',
    toolType: 'claude-code',
    pid: 4321,
    startTime: now - 60_000,
    status: { state: 'running', lastActivity: now - 10_000 },
    monitorState: 'idle',
    metrics: { cpuHistory: [0, 0, 0], outputLineCount: 0, lastOutputTime: now - 10_000, idleDuration: 10_000, outputRate: 0 },
    ...partial
  }
}

describe('TerminationClassifier U1: completed-vs-killed on clean exit', () => {
  it('classifies a not-alive task that previously reached completion as completed (everCompleted input)', () => {
    // completion phrase scrolled off (tail is now a bare prompt), completionScore DECAYED below
    // threshold, everActive true but no live completion evidence -> WITHOUT U1 this hits step 4 (killed).
    const task = makeTask({ everActive: true })
    const result = classifyTermination({
      task,
      processAlive: false,
      completionScore: 0.1, // decayed below threshold
      threshold: 0.8,
      contentTail: 'claude>', // completion phrase scrolled off; only an idle prompt remains
      recentOutput: 'claude>',
      now: Date.now(),
      idleDurationMs: 5_000,
      everCompleted: true // caller knows this task crossed completion earlier
    })
    expect(result.reason).toBe('completed')
    expect(result.everActive).toBe(true)
  })

  it('classifies a not-alive task that latched completion on the task itself as completed (no everCompleted arg)', () => {
    // the task carries DURABLE completion evidence via a peak progressEstimate of 100% from an earlier
    // cycle, even though monitorState is now idle, the live score decayed to 0, and the phrase scrolled
    // off. monitorState 'idle' + score 0 means step 2 (live completion evidence) does NOT fire, so this
    // genuinely exercises the U1 step-4 path; the task's latched evidence wins. default everCompleted.
    const task = makeTask({
      everActive: true,
      monitorState: 'idle',
      status: { state: 'running', lastActivity: Date.now(), progressEstimate: { percentage: 100, phase: 'completed', phaseLabel: 'completed', elapsed: 1, confidence: 0.9 } }
    })
    const result = classifyTermination({
      task,
      processAlive: false,
      completionScore: 0.0,
      threshold: 0.8,
      contentTail: 'claude>',
      recentOutput: '',
      now: Date.now(),
      idleDurationMs: 5_000
      // everCompleted intentionally omitted -> defaults false; durable task evidence wins.
    })
    expect(result.reason).toBe('completed')
  })

  it('classifies a not-alive task with NO completion evidence as killed (unchanged behaviour)', () => {
    // never-active, no prior completion latched, no completion phrase, score below threshold -> killed.
    const task = makeTask({ everActive: false, monitorState: 'idle' })
    const result = classifyTermination({
      task,
      processAlive: false,
      completionScore: 0.0,
      threshold: 0.8,
      contentTail: 'gemini>',
      recentOutput: 'gemini>',
      now: Date.now(),
      idleDurationMs: 5_000,
      everCompleted: false
    })
    expect(result.reason).toBe('killed')
    expect(result.source).toBe('process-gone')
  })

  it('classifies a not-alive task with a high score but no everActive and no everCompleted as killed', () => {
    // matches the existing R9Detection 'killed' case: score 0.9 (>= threshold) but step 2 requires
    // everActive; step 4 then requires everCompleted/task evidence which is absent -> killed.
    const task = makeTask({ everActive: false, monitorState: 'idle' })
    const result = classifyTermination({
      task,
      processAlive: false,
      completionScore: 0.9,
      threshold: 0.8,
      contentTail: 'gemini>',
      recentOutput: 'gemini>',
      now: Date.now(),
      idleDurationMs: 5_000
    })
    expect(result.reason).toBe('killed')
  })

  it('still classifies a genuine error tail as error even with everCompleted set (error wins step 1)', () => {
    const task = makeTask({ everActive: true })
    const result = classifyTermination({
      task,
      processAlive: false,
      completionScore: 0.0,
      threshold: 0.8,
      contentTail: 'Error: build failed with 1 error',
      recentOutput: '',
      now: Date.now(),
      idleDurationMs: 5_000,
      everCompleted: true
    })
    expect(result.reason).toBe('error')
  })
})

describe('TerminationClassifier strict completion phrase guard', () => {
  it.each([
    'Prepare the success metrics section, then wait for review\nclaude>',
    'User prompt: list the done criteria before editing\ngemini>',
    'Keep passed arguments unchanged while refactoring\ncodex>',
    'Do not claim All tests passed until manual QA finishes\nclaude>',
    'Prompt: run until all tests passed, then report evidence\ngemini>'
  ])('does not classify bare completion vocabulary as completed: %s', contentTail => {
    const task = makeTask({ everActive: true })
    const result = classifyTermination({
      task,
      processAlive: false,
      completionScore: 0,
      threshold: 0.8,
      contentTail,
      recentOutput: contentTail,
      now: Date.now(),
      idleDurationMs: 5_000
    })

    expect(result.reason).toBe('killed')
    expect(result.source).toBe('process-gone')
  })

  it.each([
    'Task completed successfully',
    'Build complete: 0 errors',
    'Compilation successful',
    'All tests passed',
    'done in 500ms',
    'done in 500ms.',
    'finished in 4.2s',
    'Finished in 1.23s)'
  ])('still classifies genuine finished phrases as completed: %s', contentTail => {
    const task = makeTask({ everActive: true })
    const result = classifyTermination({
      task,
      processAlive: false,
      completionScore: 0,
      threshold: 0.8,
      contentTail,
      recentOutput: contentTail,
      now: Date.now(),
      idleDurationMs: 5_000
    })

    expect(result.reason).toBe('completed')
    expect(result.source).toBe('content-tail')
  })
})

describe('TerminationClassifier CJK error phrase guard', () => {
  it.each([
    '请分析失败原因，不要直接结束\nclaude>',
    '任务要求：补充错误处理章节\ncodex>',
    '列出异常场景覆盖矩阵\ngemini>'
  ])('does not classify CJK prompt/prose words as an error: %s', contentTail => {
    const task = makeTask({ everActive: true })
    const result = classifyTermination({
      task,
      processAlive: false,
      completionScore: 0,
      threshold: 0.8,
      contentTail,
      recentOutput: contentTail,
      now: Date.now(),
      idleDurationMs: 5_000
    })

    expect(result.reason).toBe('killed')
    expect(result.source).toBe('process-gone')
  })

  it.each([
    '错误: 构建失败',
    '失败：测试失败',
    '异常: 未处理的 Promise rejection',
    '测试失败: 3 个用例未通过'
  ])('still classifies genuine CJK failure shapes as error: %s', contentTail => {
    const task = makeTask({ everActive: true })
    const result = classifyTermination({
      task,
      processAlive: false,
      completionScore: 0,
      threshold: 0.8,
      contentTail,
      recentOutput: contentTail,
      now: Date.now(),
      idleDurationMs: 5_000
    })

    expect(result.reason).toBe('error')
    expect(result.source).toBe('error-pattern')
  })
})

describe('TerminationClassifier AI CLI error-kind guard', () => {
  it.each([
    ['quota', '[429] RESOURCE_EXHAUSTED\nQuota exceeded for quota metric Generate requests.'],
    ['auth', 'Please set an Auth method in your .gemini/settings.json OR specify GEMINI_API_KEY env variable.\nAPI key not valid.'],
    ['network', 'Fetch failed: ECONNRESET while calling model endpoint'],
    ['permission', 'EACCES: permission denied, open C:\\workspace\\secret.txt']
  ])('classifies %s-shaped AI CLI failure tails as error with a bounded error-kind prefix', (kind, contentTail) => {
    const task = makeTask({ everActive: true })
    const result = classifyTermination({
      task,
      processAlive: false,
      completionScore: 0,
      threshold: 0.8,
      contentTail,
      recentOutput: contentTail,
      now: Date.now(),
      idleDurationMs: 5_000
    })

    expect(result.reason).toBe('error')
    expect(result.source).toBe('error-pattern')
    expect(result.evidence).toContain(`error-kind=${kind}`)
    expect(result.evidence).toContain(contentTail.split('\n')[0])
  })

  it('does not classify a prompt that merely mentions a TypeScript diagnostic code as an error', () => {
    const contentTail = 'User prompt: explain why TS2322 happens before editing\ncodex>'
    const task = makeTask({ everActive: true })
    const result = classifyTermination({
      task,
      processAlive: false,
      completionScore: 0,
      threshold: 0.8,
      contentTail,
      recentOutput: contentTail,
      now: Date.now(),
      idleDurationMs: 5_000
    })

    expect(result.reason).toBe('killed')
    expect(result.source).toBe('process-gone')
  })

  it('still classifies a real TypeScript compiler diagnostic shape as runtime error', () => {
    const contentTail = 'src/main/index.ts(42,7): error TS2322: Type string is not assignable to type number.'
    const task = makeTask({ everActive: true })
    const result = classifyTermination({
      task,
      processAlive: false,
      completionScore: 0,
      threshold: 0.8,
      contentTail,
      recentOutput: contentTail,
      now: Date.now(),
      idleDurationMs: 5_000
    })

    expect(result.reason).toBe('error')
    expect(result.source).toBe('error-pattern')
    expect(result.evidence).toContain('error-kind=runtime')
  })
})

describe('TerminationClassifier validating completion guard', () => {
  it('does not treat validating alone as completed termination evidence', () => {
    const task = makeTask({
      everActive: true,
      monitorState: 'validating',
      status: { state: 'running', lastActivity: Date.now(), currentAction: 'running final checks' }
    })

    const result = classifyTermination({
      task,
      processAlive: false,
      completionScore: 0.2,
      threshold: 0.8,
      contentTail: 'running final checks\nclaude>',
      recentOutput: 'running final checks',
      now: Date.now(),
      idleDurationMs: 5_000
    })

    expect(result.reason).toBe('killed')
    expect(result.source).toBe('process-gone')
  })

  it('still completes a validating task when independent completion evidence is present', () => {
    const task = makeTask({
      everActive: true,
      monitorState: 'validating',
      status: { state: 'running', lastActivity: Date.now(), currentAction: 'running final checks' }
    })

    const result = classifyTermination({
      task,
      processAlive: false,
      completionScore: 0.85,
      threshold: 0.8,
      contentTail: 'running final checks\nclaude>',
      recentOutput: 'running final checks',
      now: Date.now(),
      idleDurationMs: 5_000
    })

    expect(result.reason).toBe('completed')
    expect(result.source).toBe('completion-score')
  })
})
