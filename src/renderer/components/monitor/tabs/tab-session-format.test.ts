import { describe, expect, it } from 'vitest'
import { tabBatchEstimateSchema } from '@shared/schemas/tab-session'
import {
  dangerBadgeLabel,
  formatRelaunchEstimate,
  formatRelaunchProgress,
  statusLabel,
  toolBrandIconToken
} from './tab-session-format'

// source: 0602/05-spec §9 — estimate text formatting + badge label tests. Estimate fixtures pass through
// the authoritative tabBatchEstimateSchema (REAL shape, no fabricated stand-in).

describe('formatRelaunchEstimate (05-spec §6 confirm-dialog text)', () => {
  it('describes both relaunch and reattach outcomes without promising a new process', () => {
    const estimate = tabBatchEstimateSchema.parse({ launchCount: 2, dangerCount: 1 })
    expect(formatRelaunchEstimate(estimate)).toBe('将处理 2 个终端，其中 1 个请求 danger 权限')
  })

  it('matches the e2e selectors (N 个终端 / D 个请求 danger 权限)', () => {
    const text = formatRelaunchEstimate(tabBatchEstimateSchema.parse({ launchCount: 5, dangerCount: 0 }))
    expect(text).toMatch(/5 个终端/)
    expect(text).toMatch(/0 个请求 danger 权限/)
  })
})

describe('formatRelaunchProgress', () => {
  it('renders outcome-neutral batch progress', () => {
    expect(formatRelaunchProgress(2, 3)).toBe('2 / 3 已处理')
  })
})

describe('dangerBadgeLabel (05-spec §6 locked downgrade)', () => {
  it('shows the downgrade notice when L1 is locked', () => {
    expect(dangerBadgeLabel(false)).toBe('已锁定·将降级为普通模式')
  })
  it('shows a plain danger label when L1 is unlocked', () => {
    expect(dangerBadgeLabel(true)).toBe('danger')
  })
})

describe('toolBrandIconToken (05-spec §6 per-tool brand; agy -> lucide:Sparkles)', () => {
  it('maps the brand tools to brand tokens', () => {
    expect(toolBrandIconToken('claude-code')).toBe('brand:Claude')
    expect(toolBrandIconToken('codex')).toBe('brand:OpenAI')
    expect(toolBrandIconToken('gemini-cli')).toBe('brand:GoogleGemini')
  })
  it('maps antigravity (agy) to lucide:Sparkles', () => {
    expect(toolBrandIconToken('antigravity')).toBe('lucide:Sparkles')
  })
  it('degrades an unknown tool to a neutral lucide icon (never crashes)', () => {
    expect(toolBrandIconToken('cursor')).toBe('lucide:Bot')
  })
})

describe('statusLabel', () => {
  it('localizes each status', () => {
    expect(statusLabel('saved')).toBe('已保存')
    expect(statusLabel('running')).toBe('运行中')
    expect(statusLabel('failed')).toBe('失败')
  })
})
