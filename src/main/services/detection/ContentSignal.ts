import type { CliOutputEvent } from '@shared/schemas/r8-runtime'
import type { ContentDetectionSignal } from '@shared/schemas/ai-detection-r9'
import type { AIToolType } from '@shared/types-extended'

// source: 0602/01-spec §3.4 + research/04 §1(c)/§5(1) — content signal + spinner veto.
//
// Spinner-beats-CPU-idle: a braille spinner in the content/title means the CLI is working /
// waiting on the LLM, so it is a BUSY veto that suppresses any 'completed' scoring even at 0% CPU.

// Braille spinner frames used by codex (ratatui), gemini and most TUI CLIs.
// source: research/04 §1(c) — these 10 frames are the actual animation cycle the watched CLIs render.
// We match ONLY these frames, NOT the whole U+2800..U+28FF braille block: a finished task whose final
// screen still shows braille (e.g. a `⣿⣿⣿⣿` progress-bar / art) must NOT be vetoed from completing.
const BRAILLE_SPINNER_CHARS = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏'
const BRAILLE_SPINNER_RE = new RegExp(`[${BRAILLE_SPINNER_CHARS}]`)

const ANSI_PATTERN = new RegExp(`${String.fromCharCode(27, 91)}[0-?]*[ -/]*[@-~]`, 'g')

/** Detect an actual braille spinner FRAME in arbitrary terminal content / title text. */
export function getSpinnerFrame(text: string): string | undefined {
  return text.match(BRAILLE_SPINNER_RE)?.[0]
}

export function hasSpinner(text: string): boolean {
  return getSpinnerFrame(text) !== undefined
}

/** Strip ANSI / control sequences so the parser sees clean text (agy Alt-Screen TUI). */
export function stripControlSequences(text: string): string {
  try {
    return text.replace(ANSI_PATTERN, '')
  } catch {
    return text
  }
}

const IN_PROGRESS_PHASES = new Set<CliOutputEvent['phase']>(['thinking', 'working', 'validating'])
const CODEX_ACTIVE_SCREEN_RE = /(?:^|\n)\s*[•◦]\s+[^\n]*\besc to interrupt\b[^\n]*(?:\n|$)/iu
const CODEX_PROMPT_RE = /(?:^|\n)\s*›[^\n]*(?:\n|$)/u
const CODEX_STATUS_RE = /\bContext\s+\d+(?:\.\d+)?%\s+left\b/i
const CODEX_STATUS_LINE_RE = /^\s*gpt-/iu
const CODEX_GOAL_ACHIEVED_RE = /\bGoal achieved\b/iu
const CODEX_PURSUING_GOAL_RE = /\bPursuing goal\b/iu
const CODEX_ACTIVE_LINE_RE = /^\s*[•◦]\s+[^\n]*\besc to interrupt\b[^\n]*$/iu
const CODEX_PROMPT_LINE_RE = /^\s*›/u
const CODEX_WORKING_DIR_RE = /(?:^|\n)\s*gpt-[^\n]*?\s·\s([^·\r\n]+?)\s·\sContext\s+\d+(?:\.\d+)?%\s+left\b/iu
const CODEX_WORKING_DIR_ROW_RE =
  /(?:^|\n)\s*gpt-[^·\r\n]{1,96}\s·\s((?:[a-z]:[\\/]|\/)[^·\r\n]+?)(?=\s*·)/iu
const CODEX_TRUNCATED_WORKING_DIR_RE =
  /(?:^|\n)\s*gpt-[^\n]*?\s·\s([a-z]:[\\/][^\r\n]*?)(?:…|\.\.\.)/iu

export function extractCodexActiveScreenMarker(rawTail: string): string | undefined {
  const clean = stripControlSequences(rawTail)
  const matcher = new RegExp(CODEX_ACTIVE_SCREEN_RE.source, `${CODEX_ACTIVE_SCREEN_RE.flags}g`)
  return [...clean.matchAll(matcher)].at(-1)?.[0]?.trim() || undefined
}

export function extractCodexActivityLabel(rawTail: string): string | undefined {
  const label = extractCodexActiveScreenMarker(rawTail)
    ?.replace(/^\s*[•◦]\s*/u, '')
    .replace(/\s*\([^()\r\n]*\besc to interrupt\b[^()\r\n]*\)\s*$/iu, '')
    .trim()
  return label ? label.slice(0, 240) : undefined
}

export function withoutCodexActiveScreenMarkers(rawTail: string): string {
  const clean = stripControlSequences(rawTail)
  const matcher = new RegExp(CODEX_ACTIVE_SCREEN_RE.source, `${CODEX_ACTIVE_SCREEN_RE.flags}g`)
  return clean.replace(matcher, '\n')
}

export function extractCodexWorkingDir(rawTail: string): string | undefined {
  const clean = stripControlSequences(rawTail)
  const value = (
    clean.match(CODEX_WORKING_DIR_RE)?.[1]
    ?? clean.match(CODEX_WORKING_DIR_ROW_RE)?.[1]
  )?.trim()
  return value && (/^[a-z]:[\\/]/i.test(value) || value.startsWith('/')) ? value : undefined
}

export function extractCodexTruncatedWorkingDirName(rawTail: string): string | undefined {
  const value = stripControlSequences(rawTail).match(CODEX_TRUNCATED_WORKING_DIR_RE)?.[1]?.trim()
  return value?.replace(/[\\/]+$/, '').split(/[\\/]/).at(-1)?.trim() || undefined
}

function codexScreenState(
  toolType: AIToolType | undefined,
  cleanTail: string
): Pick<CliOutputEvent, 'phase' | 'progress' | 'confidence'> | null {
  if (toolType !== 'codex') return null
  const lines = cleanTail.split(/\r?\n/)
  const currentStatusIndex = lines.reduce(
    (found, line, index) => CODEX_STATUS_LINE_RE.test(line) ? index : found,
    -1
  )
  const currentStatusLine = currentStatusIndex >= 0 ? lines[currentStatusIndex] : undefined
  const activeIndex = lines.reduce(
    (found, line, index) => CODEX_ACTIVE_LINE_RE.test(line) ? index : found,
    -1
  )
  const promptIndex = lines.reduce(
    (found, line, index) => CODEX_PROMPT_LINE_RE.test(line) ? index : found,
    -1
  )

  if (
    currentStatusLine
    && currentStatusIndex > activeIndex
    && CODEX_GOAL_ACHIEVED_RE.test(currentStatusLine)
  ) {
    return { phase: 'waiting-input', progress: null, confidence: 0.99 }
  }
  if (
    currentStatusLine
    && currentStatusIndex > activeIndex
    && CODEX_PURSUING_GOAL_RE.test(currentStatusLine)
  ) {
    return { phase: 'working', progress: null, confidence: 0.98 }
  }
  if (promptIndex > activeIndex && currentStatusIndex > promptIndex) {
    return { phase: 'waiting-input', progress: null, confidence: 0.96 }
  }
  if (activeIndex >= 0) return { phase: 'working', progress: null, confidence: 0.98 }
  if (CODEX_PROMPT_RE.test(cleanTail) && CODEX_STATUS_RE.test(cleanTail)) {
    return { phase: 'waiting-input', progress: null, confidence: 0.96 }
  }
  return null
}

/**
 * Fold a list of parsed CLI events (from the content tail) plus raw tail text into a single
 * content detection signal. The latest progress or settled-state event drives `progress`/`phase`;
 * a current waiting/completed/error state suppresses spinner frames left in older scrollback.
 */
export function buildContentSignal(input: {
  available: boolean
  rawTail: string
  events: readonly CliOutputEvent[]
  observedAt: number
  toolType?: AIToolType
  degradedTo?: 'title-only' | 'unavailable'
}): ContentDetectionSignal {
  const clean = stripControlSequences(input.rawTail)
  const latest = codexScreenState(input.toolType, clean) ?? [...input.events].reverse().find(event => (
    event.progress !== null
    || event.phase === 'idle'
    || event.phase === 'waiting-input'
    || event.phase === 'completed'
    || event.phase === 'error'
  ))
  const currentStateIsSettled = latest?.phase === 'idle'
    || latest?.phase === 'waiting-input'
    || latest?.phase === 'completed'
    || latest?.phase === 'error'
  const spinnerPresent = !currentStateIsSettled && (hasSpinner(input.rawTail) || hasSpinner(clean))
  const phase = latest?.phase
  const progress = latest
    ? (latest.phase === 'completed' ? 1 : latest.progress)
    : null
  const confidence = latest?.confidence ?? 0
  const activityLabel = input.toolType === 'codex' && phase === 'working'
    ? extractCodexActivityLabel(clean)
    : phase === 'error' && latest && 'line' in latest && typeof latest.line === 'string'
      ? latest.line.trim()
      : undefined
  // bounded excerpt (last 2000 chars) of the clean tail for diagnostics.
  const excerpt = clean.slice(-2000)
  return {
    available: input.available,
    progress,
    confidence,
    phase: phase as ContentDetectionSignal['phase'],
    spinnerPresent,
    ...(activityLabel ? { activityLabel } : {}),
    excerpt,
    degradedTo: input.degradedTo,
    observedAt: input.observedAt
  }
}

/** Whether the content signal indicates genuine in-progress work (feeds the everActive gate). */
export function contentIndicatesProgress(signal: ContentDetectionSignal | undefined): boolean {
  if (!signal || !signal.available) return false
  if (signal.spinnerPresent) return true
  if (signal.phase && IN_PROGRESS_PHASES.has(signal.phase as CliOutputEvent['phase'])) return true
  return typeof signal.progress === 'number' && signal.progress > 0 && signal.progress < 1
}
