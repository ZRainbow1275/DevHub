import { useEffect, useState } from 'react'
import type { RequestContinueArmState, RequestContinueConfig } from '@shared/schemas/inject'
import { AlertIcon, CheckIcon, RefreshIcon } from '../icons'
import { useT } from '../../hooks/useT'
import { useRequestContinue } from './useRequestContinue'

// source: 0602/01-spec §3.8 / §5 — Watchdog-panel request-continue section (entry point #2). Config
// (text / cooldown / maxNudges / armOn / whitelist) + per-task arm state + disarm. DEFAULT OFF; the
// master enable lives in the config (requestContinueConfig.enabled, default false) AND the whole feature
// is additionally behind R9.F1.requestContinue. No parallel consent: arming a task reuses the toggle's
// first-time modal (handled per-task on the AITaskView card / countdown surface).

const ARM_STATE_OPTIONS = [
  { value: 'suspect', labelKey: 'monitor.aiTask.requestContinue.config.armSuspect', fallback: 'Suspected stall' },
  { value: 'stalled', labelKey: 'monitor.aiTask.requestContinue.config.armStalled', fallback: 'Stalled' },
  { value: 'awaiting-human', labelKey: 'monitor.aiTask.requestContinue.config.armAwaitingHuman', fallback: 'Awaiting human' }
] as const satisfies ReadonlyArray<{ value: RequestContinueArmState; labelKey: string; fallback: string }>

const SCHEDULER_STATE_LABELS: Record<string, string> = {
  normal: 'NORMAL',
  armed: 'ARMED',
  recovering: 'RECOVERING',
  injecting: 'INJECTING',
  cooling: 'COOLING'
}

export function RequestContinueConfigPanel() {
  const { locale, t } = useT()
  const { config, entries, streamByTask, loading, error, setConfig, disarm } = useRequestContinue()
  const [draft, setDraft] = useState<RequestContinueConfig | null>(null)
  const [savedAt, setSavedAt] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (config) setDraft(config)
  }, [config])

  if (loading && !draft) {
    return <div className="text-xs text-text-muted" data-testid="request-continue-config-loading">{t('monitor.aiTask.requestContinue.config.loading', 'Loading...')}</div>
  }

  if (!draft) {
    return <div className="text-xs text-text-muted" data-testid="request-continue-config-unavailable">{t('monitor.aiTask.requestContinue.config.unavailable', 'Auto-continue configuration is unavailable')}</div>
  }

  const update = (patch: Partial<RequestContinueConfig>) => setDraft(prev => (prev ? { ...prev, ...patch } : prev))

  const toggleArmOn = (state: RequestContinueArmState) => {
    const next = draft.armOn.includes(state)
      ? draft.armOn.filter(item => item !== state)
      : [...draft.armOn, state]
    update({ armOn: next })
  }

  // source: finding #28 — requestContinueConfigSchema.text is z.string().min(1); clearing the field
  // to '' (a foreseeable input) otherwise round-trips an opaque raw ZodError. Guard client-side and
  // disable save so the failure is preempted with clear inline guidance instead of a cryptic error.
  const textEmpty = draft.text.trim().length === 0

  const save = async () => {
    if (textEmpty) return
    setBusy(true)
    try {
      const result = await setConfig({
        enabled: draft.enabled,
        text: draft.text.trim(),
        cooldownMs: draft.cooldownMs,
        maxNudgesPerTask: draft.maxNudgesPerTask,
        armOn: draft.armOn,
        whitelistRequired: draft.whitelistRequired
      })
      if (result) setSavedAt(Date.now())
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-3" data-testid="request-continue-config-panel">
      <label className="flex items-center justify-between gap-3 border border-surface-800 bg-surface-950 px-3 py-2 text-sm radius-sm">
        <span className="flex items-center gap-2 text-text-primary">
          <RefreshIcon size={14} className="text-warning" />
          {t('monitor.aiTask.requestContinue.config.enable', 'Enable auto-continue (off by default)')}
        </span>
        <input
          type="checkbox"
          checked={draft.enabled}
          data-testid="request-continue-config-enabled"
          onChange={(event) => update({ enabled: event.target.checked })}
        />
      </label>

      <label className="block text-xs text-text-muted">
        {t('monitor.aiTask.requestContinue.config.text', 'Continuation text')}
        <input
          type="text"
          className="mt-1 w-full border border-surface-700 bg-surface-950 px-2 py-1 font-mono text-text-primary radius-sm"
          value={draft.text}
          data-testid="request-continue-config-text"
          onChange={(event) => update({ text: event.target.value })}
        />
        {textEmpty && (
          <span className="mt-1 block text-[10px] text-warning" data-testid="request-continue-config-text-warning">
            {t('monitor.aiTask.requestContinue.config.textRequired', 'Continuation text cannot be empty')}
          </span>
        )}
      </label>

      <div className="grid gap-2 sm:grid-cols-2">
        <label className="block text-xs text-text-muted">
          {t('monitor.aiTask.requestContinue.config.cooldown', 'Cooldown (ms)')}
          <input
            type="number"
            min={0}
            className="mt-1 w-full border border-surface-700 bg-surface-950 px-2 py-1 font-mono text-text-primary radius-sm"
            value={draft.cooldownMs}
            data-testid="request-continue-config-cooldown"
            onChange={(event) => update({ cooldownMs: Math.max(0, Number(event.target.value) || 0) })}
          />
        </label>
        <label className="block text-xs text-text-muted">
          {t('monitor.aiTask.requestContinue.config.maxNudges', 'Maximum continuation attempts')}
          <input
            type="number"
            min={0}
            className="mt-1 w-full border border-surface-700 bg-surface-950 px-2 py-1 font-mono text-text-primary radius-sm"
            value={draft.maxNudgesPerTask}
            data-testid="request-continue-config-max-nudges"
            onChange={(event) => update({ maxNudgesPerTask: Math.max(0, Number(event.target.value) || 0) })}
          />
        </label>
      </div>

      <fieldset className="space-y-1">
        <legend className="text-xs font-bold uppercase tracking-[0.14em] text-text-muted">{t('monitor.aiTask.requestContinue.config.armOn', 'Trigger states (armOn)')}</legend>
        <div className="flex flex-wrap gap-2">
          {ARM_STATE_OPTIONS.map(option => (
            <label key={option.value} className="flex items-center gap-1 border border-surface-800 bg-surface-950 px-2 py-1 text-xs radius-sm">
              <input
                type="checkbox"
                checked={draft.armOn.includes(option.value)}
                data-testid={`request-continue-config-arm-${option.value}`}
                onChange={() => toggleArmOn(option.value)}
              />
              {t(option.labelKey, option.fallback)}
            </label>
          ))}
        </div>
      </fieldset>

      <label className="flex items-center justify-between gap-3 border border-surface-800 bg-surface-950 px-3 py-2 text-xs radius-sm">
        <span className="text-text-primary">{t('monitor.aiTask.requestContinue.config.requireAllowlist', 'Require allowlist and first confirmation')}</span>
        <input
          type="checkbox"
          checked={draft.whitelistRequired}
          data-testid="request-continue-config-whitelist"
          onChange={(event) => update({ whitelistRequired: event.target.checked })}
        />
      </label>

      <button
        type="button"
        className="btn-secondary flex w-full items-center justify-center gap-2"
        data-testid="request-continue-config-save"
        disabled={busy || textEmpty}
        onClick={() => { void save() }}
      >
        <CheckIcon size={14} />
        {busy ? t('monitor.aiTask.requestContinue.config.saving', 'Saving') : t('monitor.aiTask.requestContinue.config.save', 'Save auto-continue configuration')}
      </button>

      {savedAt && (
        <div className="text-[10px] text-success" data-testid="request-continue-config-saved">
          {t('monitor.aiTask.requestContinue.config.saved', 'Saved')} {new Date(savedAt).toLocaleTimeString(locale === 'zh-CN' ? 'zh-CN' : 'en-US')}
        </div>
      )}
      {error && (
        <div className="flex items-center gap-1 text-[11px] text-warning" data-testid="request-continue-config-error">
          <AlertIcon size={11} />{error}
        </div>
      )}

      <div className="space-y-1 pt-1" data-testid="request-continue-armed-list">
        <div className="text-[10px] font-bold uppercase tracking-[0.14em] text-text-muted">{t('monitor.aiTask.requestContinue.config.armedTasks', 'Armed tasks')}</div>
        {entries.length === 0 ? (
          <div className="text-xs text-text-muted">{t('monitor.aiTask.requestContinue.config.noArmedTasks', 'No auto-continue tasks are currently armed.')}</div>
        ) : (
          entries.map(entry => {
            const stream = streamByTask[entry.taskKey]
            const state = stream?.schedulerState ?? entry.schedulerState
            return (
              <div key={entry.taskKey} className="flex items-center justify-between gap-2 border border-surface-800 bg-surface-950 px-2 py-1 radius-sm" data-testid={`request-continue-armed-${entry.taskKey}`}>
                <span className="truncate text-xs text-text-secondary">{entry.taskKey}</span>
                <span className="font-mono text-[10px] text-text-tertiary" data-testid={`request-continue-armed-state-${entry.taskKey}`}>{SCHEDULER_STATE_LABELS[state] ?? state}</span>
                <button
                  type="button"
                  className="rounded px-2 py-0.5 text-[10px] text-warning hover:bg-surface-700"
                  data-testid={`request-continue-disarm-${entry.taskKey}`}
                  onClick={() => { void disarm(entry.taskKey) }}
                >
                  {t('monitor.aiTask.requestContinue.config.disarm', 'Disarm')}
                </button>
              </div>
            )
          })
        )}
      </div>
    </div>
  )
}
