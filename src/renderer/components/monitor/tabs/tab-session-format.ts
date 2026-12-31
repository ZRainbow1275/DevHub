import type { AIToolType } from '@shared/types-extended'
import type { TabBatchEstimate, TabSessionStatus } from '@shared/schemas/tab-session'
import i18n from '../../../i18n'

// source: 0602/05-spec §6 — pure formatting helpers for the Tabs/Sessions panel (independently unit-
// tested, no emoji). Kept out of the component so the estimate text and badge labels can be asserted in
// isolation (research/06 §5 + spec §9 test list: "estimate text formatting").

// Per-tool brand icon token. agy (antigravity) has no brand logo yet -> lucide:Sparkles (05-spec §6).
// claude/codex/gemini map to the brand family; everything else degrades to a neutral lucide icon so a
// new/unknown tool never crashes the row (R7-NO-DELETE / compatibility-first).
export function toolBrandIconToken(toolType: AIToolType): string {
  switch (toolType) {
    case 'claude-code':
      return 'brand:Claude'
    case 'codex':
      return 'brand:OpenAI'
    case 'gemini-cli':
      return 'brand:GoogleGemini'
    case 'antigravity':
      return 'lucide:Sparkles'
    default:
      return 'lucide:Bot'
  }
}

// The estimate says "处理" because a batch may reattach an existing session instead of launching it.
export function formatRelaunchEstimate(estimate: TabBatchEstimate): string {
  return String(i18n.t('monitor.worksets.confirm.estimate', {
    count: estimate.launchCount,
    danger: estimate.dangerCount,
  }))
}

// Live per-item progress covers both launched and reattached sessions.
export function formatRelaunchProgress(done: number, total: number): string {
  return String(i18n.t('monitor.worksets.progress.done', { done, total }))
}

// danger badge label. When L1 is locked the badge announces the downgrade so the user is never surprised
// that danger argv was dropped (05-spec §6: "已锁定·将降级为普通模式").
export function dangerBadgeLabel(l1Unlocked: boolean): string {
  return String(i18n.t(l1Unlocked
    ? 'monitor.worksets.danger.enabled'
    : 'monitor.worksets.danger.degraded'))
}

export function statusLabel(status: TabSessionStatus): string {
  const resolvedStatus = status in STATUS_CLASSES ? status : 'unknown'
  return String(i18n.t(`monitor.worksets.status.${resolvedStatus}`))
}

const STATUS_CLASSES: Record<TabSessionStatus, string> = {
  saved: 'text-text-muted border-surface-600',
  launching: 'text-accent border-accent/40',
  running: 'text-success border-success/40',
  exited: 'text-text-muted border-surface-600',
  failed: 'text-error border-error/40',
  unknown: 'text-text-muted border-surface-600'
}

export function statusBadgeClass(status: TabSessionStatus): string {
  return STATUS_CLASSES[status] ?? STATUS_CLASSES.unknown
}
