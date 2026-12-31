// source: 0602/01-spec §3.3 — tighten completion patterns (deprecate over-broad, default strict).
//
// NO-DELETE: the legacy R8 arrays are preserved verbatim as *_R8 and remain selectable when the
// R9.F1.strictPatterns flag is OFF. The strict arrays anchor /Ready/, drop the bare '>' prompt
// from the completion set (it is an idle prompt, routed to prompt_detected instead), and require
// stronger evidence for completion. No emoji literals are used (checkmarks via \u escapes; the
// braille/box glyphs sit outside the emoji ranges enforced by check:no-emoji).

// ---- Legacy R8 completion patterns (deprecated; kept for flag-OFF fallback) ----
export const COMPLETION_PATTERNS_R8: readonly RegExp[] = [
  /done\s+in\s+[\d.]+\s*[ms]/i,
  /build\s+complete/i,
  /compilation\s+successful/i,
  /\u2713\s+done/i,
  /\u2714/u,
  /finished\s+in\s+[\d.]+/i,
  /completed\s+successfully/i,
  /task\s+complete/i,
  /waiting\s+for\s+input/i,
  // Claude Code legacy patterns
  /^\s*>\s*$/m,            // deprecated: bare '>' is an idle prompt, not completion (see strict set)
  /Welcome to Claude Code/i,
  // Codex legacy patterns
  /codex>\s*$/m,           // deprecated: idle prompt, not completion
  /Ready/,                 // deprecated: unanchored, matches any title containing "Ready"
  // Gemini legacy patterns
  /gemini>\s*$/m,          // deprecated: idle prompt, not completion
]

// ---- Strict R9 completion patterns (default) ----
// Only real "this task finished" phrases. Idle prompts (bare '>', tool> prompts) are intentionally
// NOT here; they are routed to PROMPT_PATTERNS so they no longer push completion on their own.
export const COMPLETION_PATTERNS_STRICT: readonly RegExp[] = [
  /\bdone\s+in\s+\d+(?:\.\d+)?\s*(?:ms|s|m|h)(?=[ \t]*[.!?,;:)]|[ \t]*$)/im,
  /\bbuild\s+complete\b/i,
  /\bcompilation\s+successful\b/i,
  /^\s*\u2713\s+done\b/im,
  /^\s*\u2714\s*(?:done|complete(d)?)?\s*$/imu,
  /\bfinished\s+in\s+\d+(?:\.\d+)?\s*(?:ms|s|m|h)(?=[ \t]*[.!?,;:)]|[ \t]*$)/im,
  /\bcompleted\s+successfully\b/i,
  /\btask\s+complete(d)?\b/i,
  /^\s*all\s+tests?\s+passed\b.*$/im,
  /^\s*Ready[.!]?\s*$/m,   // anchored: a line that is exactly "Ready" (not any title containing it)
]

// ---- Prompt patterns (strict adds the bare/tool prompts removed from completion) ----
export const PROMPT_PATTERNS_R8: readonly RegExp[] = [
  /^\s*[>$%#]\s*$/m,
  /^\s*[\u276f]\s*$/mu,
  /^\s*>>>\s*$/m,
]

export const PROMPT_PATTERNS_STRICT: readonly RegExp[] = [
  /^\s*[>$%#]\s*$/m,
  /^\s*[\u276f]\s*$/mu,
  /^\s*>>>\s*$/m,
  // idle prompts demoted from completion -> prompt detection (do not push completion alone).
  /codex>\s*$/m,
  /gemini>\s*$/m,
  /agy>\s*$/m,
]

export function completionPatterns(strict: boolean): readonly RegExp[] {
  return strict ? COMPLETION_PATTERNS_STRICT : COMPLETION_PATTERNS_R8
}

export function promptPatterns(strict: boolean): readonly RegExp[] {
  return strict ? PROMPT_PATTERNS_STRICT : PROMPT_PATTERNS_R8
}
