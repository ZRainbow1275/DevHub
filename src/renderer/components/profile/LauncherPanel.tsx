import { useEffect, useState } from 'react'
import type { Profile, ProfileSafetySummary } from '@shared/schemas/r8-runtime'
import type { TerminalLaunchTarget } from '@shared/schemas/external-terminal'
import { Icon } from '../icon/Icon'
import { useProfileStore } from '../../stores/profileStore'
import { useT } from '../../hooks/useT'

// source: 04-spec §6 — Launcher panel: TerminalPicker (from P1 terminal:detect) + WorkdirInfo +
// SafetySummary (dry-run, incl. "global config untouched" badge) + Launch button + error dialog.

interface TerminalInfo { kind: string; available: boolean; isDefault: boolean }

const TERMINAL_ICON: Record<string, string> = {
  wt: 'lucide:Terminal',
  pwsh: 'lucide:Terminal',
  powershell: 'lucide:Terminal',
  cmd: 'lucide:Terminal',
  conhost: 'lucide:Terminal'
}

export interface LauncherPanelProps {
  profile: Profile
  onClose: () => void
  onManagedSessionLaunched?: (sessionId: string) => void
}

export function LauncherPanel({ profile, onClose, onManagedSessionLaunched }: LauncherPanelProps) {
  const { t } = useT()
  const safetySummaryFn = useProfileStore(state => state.safetySummary)
  const launchFn = useProfileStore(state => state.launch)
  const l1 = useProfileStore(state => state.l1)
  const refreshL1 = useProfileStore(state => state.refreshL1)
  const unlockL1 = useProfileStore(state => state.unlockL1)

  const [terminals, setTerminals] = useState<TerminalInfo[]>([])
  const [terminalKind, setTerminalKind] = useState<string | undefined>(undefined)
  const [launchTarget, setLaunchTarget] = useState<TerminalLaunchTarget>(profile.launchTarget ?? 'managed-workspace')
  const [managedAvailable, setManagedAvailable] = useState<boolean | null>(null)
  const [chosenWorkdir, setChosenWorkdir] = useState(profile.fixedWorkdir ?? '')
  const [summary, setSummary] = useState<ProfileSafetySummary | null>(null)
  const [launchError, setLaunchError] = useState<string | null>(null)
  const [launching, setLaunching] = useState(false)

  const needsWorkdir = (profile.workdirPolicy ?? 'per-launch-prompt') === 'per-launch-prompt'
  const dangerRequested = profile.danger?.skipPermissions || profile.danger?.fullAccess || profile.danger?.yolo

  useEffect(() => {
    void refreshL1()
    void window.devhub?.r8?.terminal?.managed?.capabilities?.()
      .then(result => setManagedAvailable(result.available))
      .catch(() => setManagedAvailable(false))
  }, [refreshL1])

  useEffect(() => {
    if (launchTarget !== 'external-terminal') return
    const detect = window.devhub?.r8?.terminal?.detect
    if (detect) {
      void detect().then((result: { terminals?: TerminalInfo[] }) => {
        const list = (result.terminals ?? []) as TerminalInfo[]
        setTerminals(list)
        const def = list.find(term => term.isDefault && term.available) ?? list.find(term => term.available)
        setTerminalKind(def?.kind)
      }).catch(() => setTerminals([]))
    }
  }, [launchTarget])

  useEffect(() => {
    let current = true
    setSummary(null)
    if (!profile.id) return () => { current = false }
    if (needsWorkdir && chosenWorkdir.trim().length === 0) {
      return () => { current = false }
    }
    void safetySummaryFn({
      id: profile.id,
      chosenWorkdir: chosenWorkdir || undefined,
      terminalKind,
      launchTarget,
      confirmedBy: dangerRequested ? 'preview' : undefined
    })
      .then(result => {
        if (current) setSummary(result)
      })
      .catch(() => {
        if (current) setSummary(null)
      })
    // l1.unlocked is a dependency (finding #09): the server computes danger.downgraded from the LIVE L1
    // gate, so after the user unlocks L1 the dry-run must re-fetch — otherwise the summary keeps claiming
    // the danger flag will be DOWNGRADED while the actual launch will apply it (stale, dishonest preview).
    return () => { current = false }
  }, [profile.id, chosenWorkdir, terminalKind, launchTarget, needsWorkdir, dangerRequested, safetySummaryFn, l1.unlocked])

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || launching) return
      event.preventDefault()
      onClose()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [launching, onClose])

  async function doLaunch() {
    if (!profile.id) return
    setLaunching(true)
    setLaunchError(null)
    const result = await launchFn({
      id: profile.id,
      chosenWorkdir: chosenWorkdir || undefined,
      terminalKind,
      launchTarget,
      title: profile.name,
      confirmedBy: dangerRequested ? 'user-explicit-launch' : undefined
    })
    setLaunching(false)
    if (!result || !result.ok) {
      setLaunchError(result?.error ?? t('settings.profile.launcher.launchFailed', 'Launch failed'))
      return
    }
    if (result.managedSessionId) onManagedSessionLaunched?.(result.managedSessionId)
    onClose()
  }

  const launchDisabledReason = launchTarget === 'external-terminal' && !terminalKind
    ? t('settings.profile.launcher.noTerminalReason', 'No available terminal detected')
    : launchTarget === 'managed-workspace' && managedAvailable === false
      ? t('settings.profile.launcher.managedUnavailableReason', 'The embedded terminal backend is unavailable')
    : (needsWorkdir && chosenWorkdir.trim().length === 0)
      ? t('settings.profile.launcher.selectWorkdirReason', 'Select a launch directory')
      : null

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/40 p-4" data-testid="profile-launcher">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="profile-launcher-title"
        className="flex max-h-full w-full max-w-md flex-col gap-3 overflow-auto rounded-lg border border-surface-700 bg-surface-900 p-4"
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="inline-flex h-7 w-7 items-center justify-center rounded-md" style={{ backgroundColor: `${profile.iconColor}22` }}>
              <Icon token={`lucide:${profile.icon ?? 'Sparkles'}`} size={16} color={profile.iconColor} />
            </span>
            <span id="profile-launcher-title" className="text-sm text-text">{profile.name}</span>
          </div>
          <button type="button" aria-label={t('settings.profile.launcher.close', 'Close launcher')} onClick={onClose} className="text-text-muted hover:text-text"><Icon token="lucide:XCircle" size={16} /></button>
        </div>

        <fieldset className="flex flex-col gap-1 text-[11px] text-text-muted">
          <legend>{t('settings.profile.launcher.target', 'Launch target')}</legend>
          <div className="grid grid-cols-2 gap-1.5">
            <label className={`flex cursor-pointer items-center gap-2 border px-2 py-2 text-xs ${launchTarget === 'managed-workspace' ? 'border-accent bg-accent/10 text-text' : 'border-surface-700 bg-surface-950 text-text-muted'}`}>
              <input type="radio" name="profileLaunchTarget" checked={launchTarget === 'managed-workspace'} onChange={() => setLaunchTarget('managed-workspace')} />
              <Icon token="lucide:PanelTopOpen" size={13} />
              {t('settings.profile.launchTargetManaged', 'DevHub managed workspace')}
            </label>
            <label className={`flex cursor-pointer items-center gap-2 border px-2 py-2 text-xs ${launchTarget === 'external-terminal' ? 'border-accent bg-accent/10 text-text' : 'border-surface-700 bg-surface-950 text-text-muted'}`}>
              <input type="radio" name="profileLaunchTarget" checked={launchTarget === 'external-terminal'} onChange={() => setLaunchTarget('external-terminal')} />
              <Icon token="lucide:ExternalLink" size={13} />
              {t('settings.profile.launchTargetExternal', 'External terminal')}
            </label>
          </div>
        </fieldset>

        {launchTarget === 'external-terminal' ? (
          <div className="flex flex-col gap-1 text-[11px] text-text-muted">{t('settings.profile.launcher.terminal', 'Terminal')}
          <div className="grid grid-cols-3 gap-1.5" data-testid="terminal-picker">
            {terminals.map(term => (
              <button
                key={term.kind}
                type="button"
                disabled={!term.available}
                onClick={() => setTerminalKind(term.kind)}
                className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs ${terminalKind === term.kind ? 'border-accent bg-surface-800 text-text' : 'border-surface-700 bg-surface-950 text-text-muted'} disabled:opacity-40`}
              >
                <Icon token={TERMINAL_ICON[term.kind] ?? 'lucide:Terminal'} size={13} />{term.kind}
              </button>
            ))}
            {terminals.length === 0 ? <span className="col-span-3 text-[11px] text-warning">{t('settings.profile.launcher.noTerminal', 'No terminal detected; launcher unavailable')}</span> : null}
          </div>
          </div>
        ) : null}

        <div className="flex flex-col gap-1 text-[11px] text-text-muted">{t('settings.profile.launcher.workdir', 'Launch directory')} ({profile.workdirPolicy ?? 'per-launch-prompt'})
          {needsWorkdir ? (
            <input data-testid="launcher-workdir" value={chosenWorkdir} onChange={e => setChosenWorkdir(e.target.value)} placeholder={t('settings.profile.launcher.workdirPlaceholder', 'Select or enter a directory')} className="rounded-md border border-surface-700 bg-surface-950 px-2 py-1 text-xs text-text" />
          ) : (
            <span className="text-xs text-text">{summary?.workdir ?? profile.fixedWorkdir ?? t('settings.profile.launcher.policyResolved', 'Resolved by policy')}</span>
          )}
        </div>

        {summary ? (
          <div className="flex flex-col gap-1.5 rounded-md border border-surface-700 bg-surface-950 px-2 py-2 text-[11px]" data-testid="safety-summary">
            <div className="flex items-center justify-between">
              <span className="text-text-muted">{t('settings.profile.launcher.safetySummary', 'Safety summary (dry-run)')}</span>
              <span data-testid="safety-global-untouched" className="inline-flex items-center gap-1 rounded bg-success/15 px-1.5 py-0.5 text-[10px] text-success"><Icon token="lucide:CheckCircle2" size={11} />{t('settings.profile.launcher.globalUntouched', 'Global config unchanged')}</span>
            </div>
            <div className="text-text">{t('settings.profile.launcher.authMode', 'Auth mode')}: <span className="text-text-muted">{summary.authMode}</span></div>
            <div className="text-text">{t('settings.profile.launcher.target', 'Launch target')}: <span className="text-text-muted">{summary.launchTarget}</span></div>
            {summary.configDir ? <div className="text-text">{t('settings.profile.launcher.configDir', 'Config directory')}: <span className="text-text-muted">{summary.configDir}</span></div> : null}
            <div className="text-text">{t('settings.profile.launcher.envKeys', 'Environment keys')}: <span className="text-text-muted">{summary.envKeys.join(', ')}</span></div>
            <div className="text-text">{t('settings.profile.launcher.flags', 'Flags')}: <span className="text-text-muted">{summary.flags.join(' ')}</span></div>
            <div className="text-text">MCP {summary.mcpCount} · Skill {summary.skillCount}</div>
            {dangerRequested ? (
              <div className={`rounded px-1.5 py-0.5 ${summary.danger.downgraded ? 'bg-warning/15 text-warning' : 'bg-danger/15 text-danger'}`}>
                danger: {summary.danger.downgraded
                  ? t('settings.profile.launcher.dangerDowngraded', 'requested but downgraded by lock')
                  : t('settings.profile.launcher.dangerActive', 'will apply')} (L1 {summary.danger.l1Unlocked
                    ? t('settings.profile.launcher.l1Unlocked', 'unlocked')
                    : t('settings.profile.launcher.l1Locked', 'locked')})
              </div>
            ) : null}
          </div>
        ) : null}

        {dangerRequested && !l1.unlocked ? (
          <button type="button" data-testid="l1-unlock" onClick={() => { void unlockL1('user-explicit-unlock') }} className="inline-flex items-center justify-center gap-1 rounded-md border border-warning/50 px-2 py-1 text-xs text-warning hover:bg-warning/10">
            <Icon token="lucide:Lock" size={13} /> {t('settings.profile.launcher.unlockL1', 'Unlock L1 to enable dangerous options')}
          </button>
        ) : null}

        <button
          type="button"
          data-testid="launch-btn"
          disabled={launching || launchDisabledReason !== null}
          onClick={() => { void doLaunch() }}
          className="inline-flex items-center justify-center gap-1.5 rounded-md border border-accent bg-accent/15 px-3 py-2 text-sm text-accent hover:bg-accent/25 disabled:opacity-40"
        >
          <Icon token="lucide:Play" size={15} /> {launching
            ? t('settings.profile.launcher.launching', 'Launching...')
            : t('settings.profile.launch', 'Launch')}
        </button>
        {launchDisabledReason ? <span className="text-[11px] text-warning">{launchDisabledReason}</span> : null}

        {launchError ? (
          <div className="flex flex-col gap-1 rounded-md border border-danger/40 bg-danger/10 px-2 py-1.5 text-[11px] text-danger" data-testid="launch-error">
            <div className="flex items-center gap-1"><Icon token="lucide:XCircle" size={12} />{t('settings.profile.launcher.launchFailed', 'Launch failed')}</div>
            <span className="text-text-muted">{launchError}</span>
          </div>
        ) : null}
      </div>
    </div>
  )
}
