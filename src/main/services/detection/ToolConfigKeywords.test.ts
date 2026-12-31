import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DEFAULT_AI_TOOL_CONFIGS } from '@shared/types-extended'

// source: 0602 code-review findings #2 + #3 — DEFAULT_AI_TOOL_CONFIGS completion/error keyword sets.
// These are substring-matched against real read-tail / window-title text by AITaskTracker, so the keyword
// LISTS must be correct. The fixtures are real-shaped (verified-install) samples (R7-NO-MOCK).
const FIXTURE_DIR = join(process.cwd(), 'src', 'main', 'services', 'detection', 'fixtures')
function fixture(name: string): string {
  return readFileSync(join(FIXTURE_DIR, name), 'utf8')
}

function matchesAny(keywords: readonly string[], text: string): boolean {
  return keywords.some(kw => text.includes(kw))
}

describe('codex completion keywords (finding #2)', () => {
  const codex = DEFAULT_AI_TOOL_CONFIGS['codex']

  it('no longer lists the broad "Ready" completion token', () => {
    expect(codex.completionKeywords).not.toContain('Ready')
  })

  it('a codex banner line containing "Ready" alone does NOT classify as completion', () => {
    // RED before fix: 'Ready' was in completionKeywords so a mid-session "Ready to help." banner
    // false-completed.
    expect(matchesAny(codex.completionKeywords, 'Ready')).toBe(false)
    expect(matchesAny(codex.completionKeywords, 'Ready to help.')).toBe(false)
  })

  it('still recognises a genuine completion token', () => {
    expect(matchesAny(codex.completionKeywords, 'Done')).toBe(true)
    expect(matchesAny(codex.completionKeywords, 'Finished')).toBe(true)
  })
})

describe('gemini-cli error keywords (finding #3)', () => {
  const gemini = DEFAULT_AI_TOOL_CONFIGS['gemini-cli']

  it('includes the REAL auth/quota failure patterns', () => {
    expect(gemini.errorKeywords).toEqual(
      expect.arrayContaining(['GEMINI_API_KEY', 'API key not valid', 'RESOURCE_EXHAUSTED', 'Quota exceeded'])
    )
  })

  it('classifies a real gemini auth/quota failure tail as error (not completed/running)', () => {
    // RED before fix: ['Error','Failed','error:'] missed the auth/quota lines, so a gemini process that
    // died on an auth error was never classified 'error'.
    const tail = fixture('gemini-error.txt')
    expect(matchesAny(gemini.errorKeywords, tail)).toBe(true)
    // the same tail must NOT be read as a completion (it never finished work).
    expect(matchesAny(gemini.completionKeywords, tail)).toBe(false)
  })

  it('a clean gemini running tail does NOT trip the new error keywords', () => {
    const running = fixture('gemini-running.txt')
    expect(matchesAny(gemini.errorKeywords, running)).toBe(false)
  })
})
