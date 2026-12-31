import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { EnvironmentUpdateOperation, EnvironmentUpdatePlan, EnvironmentUpdateSnapshot, UpdateCheck } from '@shared/schemas/environment-update'
import { isReadOnlyUpdateOperation } from '@shared/utils/environmentUpdateOperation'
import { useT } from '../../hooks/useT'

const PAGE_SIZE = 25
const RUNNING_PHASES = new Set<EnvironmentUpdateOperation['phase']>(['preparing', 'checking', 'activating'])
const CANCELLABLE_PHASES = new Set<EnvironmentUpdateOperation['phase']>([...RUNNING_PHASES, 'candidate-ready', 'checked', 'failed', 'conflict'])
const RECOVERABLE_PHASES = new Set<EnvironmentUpdateOperation['phase']>(['activated', 'host-verified', 'failed', 'conflict', 'recovery-pending'])
type Action = 'inventory' | 'metadata' | 'plan' | 'prepare' | 'verify' | 'activate' | 'recheck' | 'recover'

function CheckEvidence({ label, check }: { label: string; check: UpdateCheck }) {
  const { t, locale } = useT()
  return (
    <div className="border border-surface-700 p-2 text-xs radius-sm" data-update-check={label} data-status={check.status}>
      <div className="flex flex-wrap justify-between gap-2"><strong>{label}</strong><code className={check.status === 'failed' ? 'text-error' : check.status === 'passed' ? 'text-success' : 'text-text-muted'}>{check.status}</code></div>
      <div className="break-words text-text-muted">{check.reason ?? t('common.none')} · {check.checkedAt === null ? t('common.unknown') : new Date(check.checkedAt).toLocaleString(locale)}</div>
      {check.details.length > 0 && <ul className="mt-1 space-y-1 break-words font-mono">{check.details.map((detail, index) => <li key={`${index}:${detail}`}>{detail}</li>)}</ul>}
    </div>
  )
}

function ReviewLines({ label, lines }: { label: string; lines: string[] }) {
  const { t } = useT()
  return <div className="text-xs"><h5 className="font-semibold">{label}</h5><ul className="mt-1 space-y-1 break-all font-mono text-text-muted">{lines.length ? lines.map((line, index) => <li key={`${index}:${line}`}>{line}</li>) : <li>{t('common.none')}</li>}</ul></div>
}

export function EnvironmentUpdatesPanel() {
  const { t, locale } = useT()
  const api = window.devhub?.environmentUpdates
  const [snapshot, setSnapshot] = useState<EnvironmentUpdateSnapshot | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [filter, setFilter] = useState('')
  const [page, setPage] = useState(0)
  const [plan, setPlan] = useState<EnvironmentUpdatePlan | null>(null)
  const [checkIds, setCheckIds] = useState<string[]>([])
  const [metadataConsent, setMetadataConsent] = useState(false)
  const [downloadConsent, setDownloadConsent] = useState(false)
  const [executionConsent, setExecutionConsent] = useState(false)
  const [activationConsent, setActivationConsent] = useState(false)
  const [recheckConsent, setRecheckConsent] = useState(false)
  const [recoverId, setRecoverId] = useState<string | null>(null)
  const [busy, setBusy] = useState<Action | null>(null)
  const [controlBusy, setControlBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const mounted = useRef(false)
  const running = useRef(false)
  const controlling = useRef(false)
  const requestSequence = useRef(0)
  const applied = useRef({ revision: -1, sequence: -1 })
  const selection = useRef<string | null>(null)

  const applySnapshot = useCallback((next: EnvironmentUpdateSnapshot, sequence: number) => {
    if (!mounted.current || next.revision < applied.current.revision || (next.revision === applied.current.revision && sequence < applied.current.sequence)) return
    applied.current = { revision: next.revision, sequence }
    setSnapshot(next)
  }, [])
  const fetchSnapshot = useCallback(async (read: () => Promise<EnvironmentUpdateSnapshot>) => {
    const sequence = ++requestSequence.current
    const next = await read()
    applySnapshot(next, sequence)
  }, [applySnapshot])
  const refresh = useCallback(async () => {
    if (api) await fetchSnapshot(() => api.inventory())
  }, [api, fetchSnapshot])

  useEffect(() => {
    mounted.current = true
    void refresh().catch(reason => { if (mounted.current) setError(reason instanceof Error ? reason.message : String(reason)) })
    return () => { mounted.current = false }
  }, [refresh])

  const target = snapshot?.targets.find(row => row.id === selectedId) ?? null
  const operation = plan ? snapshot?.operations.find(row => row.planId === plan.id) ?? null : null
  const awaitingVersion = plan && plan.mode !== 'external' && plan.mode !== 'remote-probe' && plan.version === null
  const polling = busy !== null || snapshot?.metadataRunning || snapshot?.operations.some(row => RUNNING_PHASES.has(row.phase))
  useEffect(() => {
    if (!polling || !api) return
    let reading = false
    const timer = window.setInterval(() => {
      if (reading) return
      reading = true
      void refresh().catch(reason => { if (mounted.current) setError(reason instanceof Error ? reason.message : String(reason)) }).finally(() => { reading = false })
    }, 2000)
    return () => window.clearInterval(timer)
  }, [api, polling, refresh])

  useEffect(() => {
    if (plan && (!target || target.revision !== plan.revision || target.id !== plan.targetId || (awaitingVersion && target.versions.upstream))) setPlan(null)
  }, [plan, target, awaitingVersion])
  useEffect(() => {
    setCheckIds([])
    setDownloadConsent(false)
    setExecutionConsent(false)
    setActivationConsent(false)
    setRecheckConsent(false)
  }, [plan?.id])

  const filtered = useMemo(() => {
    const query = filter.trim().toLowerCase()
    return (snapshot?.targets ?? []).filter(row => !query || [row.name, row.host, row.scope, row.kind, row.configPath, row.assetPath, row.source.identity, row.source.origin, row.versions.upstream].join(' ').toLowerCase().includes(query))
  }, [filter, snapshot?.targets])
  const lastPage = Math.max(0, Math.ceil(filtered.length / PAGE_SIZE) - 1)
  const currentPage = Math.min(page, lastPage)
  const origins = useMemo(() => [...new Set((snapshot?.targets ?? []).map(row => row.source.origin).filter((origin): origin is string => origin !== null))], [snapshot?.targets])
  const metadataAllowed = metadataConsent || snapshot?.preferences.consentedAt != null
  const hasUpstream = Boolean(target?.source.origin && target.source.identity && target.source.kind !== 'unknown' && !target.source.private)
  const hasRemoteDiagnostic = target?.kind === 'mcp' && target.source.kind === 'remote' &&
    target.source.updateMode === 'diagnostic' && Boolean(target.source.origin) &&
    (target.transport === 'http' || target.transport === 'sse') && !target.linked
  const canPlan = (hasUpstream || hasRemoteDiagnostic) && target?.enabled !== 'disabled' &&
    target?.availability === 'available' && target?.effective !== 'shadowed'
  const supportedExecution = plan && !['wrapper-unsupported', 'unsupported-transport', 'auth-required', 'private-source-unapproved', 'disabled', 'missing', 'unknown-source', 'linked-asset'].includes(plan.reason ?? '')
  const selectedChecks = checkIds.length > 0 || plan?.checks.length === 0
  const canPrepare = plan && plan.mode !== 'external' && Boolean(plan.version && plan.candidatePath)
    && (!operation || ['failed', 'cancelled'].includes(operation.phase))
  const canVerify = operation && ['candidate-ready', 'checked'].includes(operation.phase) && selectedChecks
  const canActivate = plan && ['npm-mcp', 'git-skill', 'npm-project'].includes(plan.mode) && operation?.phase === 'checked' && operation.candidate.status === 'passed' && operation.changes.length > 0

  const run = async (action: Action, work: () => Promise<void>) => {
    if (running.current) return
    running.current = true
    if (action === 'prepare' || action === 'verify' || action === 'activate') setRecoverId(null)
    setBusy(action)
    setError(null)
    try { await work() } catch (reason) { if (mounted.current) setError(reason instanceof Error ? reason.message : String(reason)) }
    finally { running.current = false; if (mounted.current) setBusy(null) }
  }
  const control = async (work: () => Promise<EnvironmentUpdateSnapshot>) => {
    if (controlling.current) return
    controlling.current = true
    setControlBusy(true)
    setError(null)
    try { await fetchSnapshot(work) } catch (reason) { if (mounted.current) setError(reason instanceof Error ? reason.message : String(reason)) }
    finally { controlling.current = false; if (mounted.current) setControlBusy(false) }
  }
  const chooseTarget = (id: string) => {
    selection.current = id
    setSelectedId(id)
    setPlan(null)
    setRecoverId(null)
  }

  if (!api) return <p role="alert" data-testid="environment-updates-panel">{t('updates.unavailable')}</p>
  return (
    <section className="space-y-4 text-sm text-text-primary" data-testid="environment-updates-panel" aria-busy={busy !== null}>
      <p className="text-text-muted">{t('updates.metadata.scope')}</p>
      <details><summary className="cursor-pointer">{t('project.assetCenter.sources')} ({origins.length})</summary><ul className="max-h-40 overflow-y-auto break-all font-mono text-xs">{origins.map(origin => <li key={origin}>{origin}</li>)}</ul></details>
      <div className="flex flex-wrap items-center gap-3">
        {snapshot?.preferences.consentedAt == null && <label className="flex items-center gap-2"><input type="checkbox" checked={metadataConsent} onChange={event => setMetadataConsent(event.target.checked)} data-testid="updates-metadata-consent" />{t('updates.metadata.consent')}</label>}
        <label className="flex items-center gap-2"><input type="checkbox" checked={snapshot?.preferences.automatic ?? false} disabled={controlBusy || !snapshot || (!metadataAllowed && !snapshot.preferences.automatic)} onChange={event => { const enabled = event.target.checked; void control(() => api.setAutomatic({ enabled, confirmMetadataOnly: enabled && metadataAllowed })) }} data-testid="updates-automatic" />{t('updates.metadata.automatic')}</label>
        <button type="button" className="btn-secondary" disabled={busy !== null} onClick={() => { void run('inventory', refresh) }} data-testid="updates-inventory">{t('common.refresh')}</button>
        <button type="button" className="btn-secondary" disabled={busy !== null || !snapshot || !metadataAllowed} onClick={() => { void run('metadata', () => fetchSnapshot(() => api.check({ consentMetadataOnly: true }))) }} data-testid="updates-metadata-check">{t('updates.metadata.check')}</button>
        <button type="button" className="btn-secondary" disabled={controlBusy || !(busy === 'metadata' || snapshot?.metadataRunning)} onClick={() => { void control(() => api.cancel({ operationId: 'metadata' })) }} data-testid="updates-metadata-cancel">{t('common.cancel')}</button>
      </div>
      <div className="font-mono text-xs text-text-muted">{t('ops.r8.fact.streamAt')}: {snapshot?.scannedAt == null ? t('common.unknown') : new Date(snapshot.scannedAt).toLocaleString(locale)} · {t('updates.metadata.check')}: {snapshot?.preferences.lastCheckedAt == null ? t('common.unknown') : new Date(snapshot.preferences.lastCheckedAt).toLocaleString(locale)}</div>
      {snapshot?.warnings.length ? <p className="break-words text-warning" data-testid="updates-warnings">{snapshot.warnings.join(' · ')}</p> : null}
      {error && <p role="alert" className="break-words text-error">{error}</p>}
      {!snapshot ? <p>{t('common.loading')}</p> : <>
        <input type="search" value={filter} onChange={event => { setFilter(event.target.value); setPage(0) }} placeholder={t('project.assetCenter.filterPlaceholder')} aria-label={t('project.assetCenter.filterPlaceholder')} className="input-sm w-full" />
        <ul className="grid gap-2 sm:grid-cols-2" data-testid="updates-inventory-list">{filtered.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE).map(row => <li key={row.id}><button type="button" className={`w-full border p-2 text-left radius-sm ${selectedId === row.id ? 'border-accent' : 'border-surface-700'}`} disabled={busy !== null && busy !== 'metadata'} aria-pressed={selectedId === row.id} onClick={() => chooseTarget(row.id)} data-testid={`updates-target-${row.id}`}><strong className="break-all">{row.name}</strong><code className="block break-words text-xs text-text-muted">{row.host}/{row.scope}/{row.kind} · {row.enabled}/{row.effective}/{row.availability} · {row.versions.status}{row.reason ? ` · ${row.reason}` : ''}</code></button></li>)}</ul>
        {snapshot.targets.length === 0 && <p className="text-text-muted">{t('updates.empty')}</p>}
        <div className="flex items-center gap-3"><button type="button" className="btn-secondary" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>{t('updates.action.previous')}</button><code>{currentPage + 1}/{lastPage + 1} · {filtered.length}/{snapshot.targets.length}</code><button type="button" className="btn-secondary" disabled={currentPage === lastPage} onClick={() => setPage(currentPage + 1)}>{t('updates.action.next')}</button></div>
      </>}
      {target && <section className="space-y-3 border border-surface-700 p-3 radius-sm" data-testid="updates-target-detail">
        <h4 className="font-semibold break-all">{target.name}</h4>
        {hasRemoteDiagnostic ? <>
          <p className="break-all text-xs" data-testid="updates-diagnostic-endpoint">
            <strong>{t('updates.plan.source')} </strong><code>{target.source.origin}</code>
          </p>
          <details className="text-xs text-text-muted">
            <summary className="cursor-pointer">{t('updates.plan.record')}</summary>
            <pre className="whitespace-pre-wrap break-all">{`${target.host}/${target.scope}/${target.transport}\n${target.configPath ?? t('common.unknown')} · ${target.entryLocator}`}</pre>
          </details>
        </> : <>
        <pre className="whitespace-pre-wrap break-all text-xs text-text-muted">{`${target.host}/${target.scope}/${target.kind}\n${target.configPath ?? 'null'} · ${target.entryLocator}\nasset: ${target.assetPath ?? 'null'}\nsource: ${target.source.kind}/${target.source.updateMode} · ${target.source.identity ?? 'null'}\norigin: ${target.source.origin ?? 'null'} · private: ${target.source.private}\n${target.source.reason ?? target.reason ?? ''}`}</pre>
        <dl className="grid grid-cols-2 gap-2 text-xs" data-testid="updates-versions">{(['declared', 'locked', 'installed', 'upstream', 'wanted'] as const).map(key => <div key={key}><dt className="text-text-muted">{t(`updates.versions.${key}`)}</dt><dd className="break-all font-mono">{target.versions[key] ?? t('common.unknown')}</dd></div>)}</dl>
        <p className="break-words font-mono text-xs">{target.versions.status} · {target.versions.reason ?? t('common.none')} · {target.versions.checkedAt === null ? t('common.unknown') : new Date(target.versions.checkedAt).toLocaleString(locale)}</p>
        </>}
        <div className="grid gap-2 md:grid-cols-3"><CheckEvidence label={t('updates.stage.discovery')} check={target.discovery} /><CheckEvidence label={t('updates.stage.host')} check={target.hostCheck} /><CheckEvidence label={t('updates.stage.session')} check={target.activeSession} /></div>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn-secondary" disabled={busy !== null || !canPlan} data-testid="updates-plan" onClick={() => { const id = target.id; const revision = target.revision; void run('plan', async () => { const next = await api.plan({ targetId: id, revision }); if (mounted.current && selection.current === id) setPlan(next) }) }}>{t('updates.action.plan')}</button>
          <button type="button" className="btn-secondary" disabled={busy !== null} data-testid="updates-readonly" onClick={() => { void run('recheck', () => fetchSnapshot(() => api.recheck({ targetId: target.id, revision: target.revision, allowExecute: false, checkIds: [] }))) }}>{t('updates.action.readonly')}</button>
        </div>
      </section>}
      {plan && target && <section className="space-y-3 border border-accent/50 p-3 radius-sm" data-testid="updates-plan-review">
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
          <dt className="text-text-muted">{t('updates.plan.source')}</dt>
          <dd className="break-all font-mono">{[plan.source.origin, plan.source.identity].filter(Boolean).join(' · ') || t('common.unknown')}</dd>
          <dt className="text-text-muted">{t('updates.plan.version')}</dt>
          <dd className="break-all font-mono" data-testid="updates-plan-version">{plan.version ?? t(awaitingVersion ? 'common.unknown' : 'common.none')}</dd>
          <dt className="text-text-muted">{t('updates.plan.path')}</dt>
          <dd className="break-all font-mono" data-testid="updates-plan-path">{plan.candidatePath ?? t('common.none')}</dd>
        </dl>
        {awaitingVersion && <p className="text-text-muted" data-testid="updates-plan-metadata-required">{t('updates.metadata.requiredForPlan')}</p>}
        {plan.reason && <code className="block break-words text-xs text-text-muted">{plan.reason}</code>}
        <details className="text-xs text-text-muted" data-testid="updates-plan-record">
          <summary className="cursor-pointer">{t('updates.plan.record')}</summary>
          <pre className="mt-1 whitespace-pre-wrap break-all">{`${plan.id}\nrevision: ${plan.revision}\n${plan.mode}`}</pre>
        </details>
        {plan.mode !== 'remote-probe' && <>
          <ReviewLines label={t('updates.stage.download')} lines={plan.download} />
          <label className="flex gap-2"><input type="checkbox" checked={downloadConsent} disabled={busy !== null || !canPrepare} onChange={event => setDownloadConsent(event.target.checked)} data-testid="updates-download-consent" />{t('updates.scope.confirm')} · {t('updates.action.prepare')}</label>
          <button type="button" className="btn-secondary" disabled={busy !== null || !canPrepare || !downloadConsent} data-testid="updates-prepare" onClick={() => { void run('prepare', async () => { setDownloadConsent(false); await api.prepare({ planId: plan.id, allowDownload: true }); await refresh() }) }}>{t('updates.action.prepare')}</button>
          <ReviewLines label={t('updates.action.verify')} lines={plan.execution} />
          {operation && <CheckEvidence label={t('updates.stage.candidate')} check={operation.candidate} />}
          {plan.checks.length > 0 && <fieldset className="space-y-2 border border-surface-700 p-2"><legend>{t('updates.action.verify')} (max 16)</legend>{plan.checks.map(check => <label key={check.id} className="flex gap-2 text-xs"><input type="checkbox" checked={checkIds.includes(check.id)} disabled={busy !== null || (!checkIds.includes(check.id) && checkIds.length >= 16)} onChange={event => { setCheckIds(current => event.target.checked ? [...current, check.id] : current.filter(id => id !== check.id)); setExecutionConsent(false); setRecheckConsent(false) }} data-testid={`updates-check-${check.id}`} /><code>{check.title}</code></label>)}</fieldset>}
          <label className="flex gap-2"><input type="checkbox" checked={executionConsent} disabled={busy !== null || !canVerify || !supportedExecution} onChange={event => setExecutionConsent(event.target.checked)} data-testid="updates-execution-consent" />{t('updates.scope.confirm')} · {t('updates.action.verify')}</label>
          <button type="button" className="btn-secondary" disabled={busy !== null || !canVerify || !supportedExecution || !executionConsent} data-testid="updates-verify" onClick={() => { void run('verify', async () => { setExecutionConsent(false); await api.verify({ planId: plan.id, allowExecute: true, checkIds }); await refresh() }) }}>{t('updates.action.verify')}</button>
          <ReviewLines label={t('updates.stage.activation')} lines={plan.activation} />
          {operation && <pre className="max-h-60 overflow-y-auto whitespace-pre-wrap break-all text-xs" data-testid="updates-change-review">{operation.changes.map(change => `${change.path}\n${change.beforeHash ?? 'null'} → ${change.afterHash ?? 'null'}`).join('\n')}</pre>}
          <label className="flex gap-2"><input type="checkbox" checked={activationConsent} disabled={busy !== null || !canActivate} onChange={event => setActivationConsent(event.target.checked)} data-testid="updates-activation-consent" />{t('updates.scope.confirm')} · {t('updates.action.activate')}</label>
          <button type="button" className="btn-secondary" disabled={busy !== null || !canActivate || !activationConsent} data-testid="updates-activate" onClick={() => { void run('activate', async () => { setActivationConsent(false); await api.activate({ planId: plan.id, confirm: true }); await refresh() }) }}>{t('updates.action.activate')}</button>
        </>}
        <ReviewLines label={t('updates.action.recheck')} lines={plan.execution} />
        <label className="flex gap-2"><input type="checkbox" checked={recheckConsent} disabled={busy !== null || !supportedExecution || !selectedChecks} onChange={event => setRecheckConsent(event.target.checked)} data-testid="updates-recheck-consent" />{t('updates.scope.confirm')} · {t('updates.action.recheck')} · <code>{target.assetPath ?? target.configPath}</code></label>
        <button type="button" className="btn-secondary" disabled={busy !== null || !supportedExecution || !selectedChecks || !recheckConsent} data-testid="updates-recheck" onClick={() => { void run('recheck', async () => { setRecheckConsent(false); await fetchSnapshot(() => api.recheck({ targetId: target.id, revision: target.revision, allowExecute: true, checkIds })) }) }}>{t('updates.action.recheck')}</button>
      </section>}
      <p className="text-xs text-text-muted" data-testid="updates-boundary">{t('updates.scope.boundary')}</p>
      <div className="space-y-3" data-testid="updates-operations">{snapshot?.operations.map(row => {
        const readOnly = isReadOnlyUpdateOperation(row)
        const canCancel = CANCELLABLE_PHASES.has(row.phase) && (!readOnly || RUNNING_PHASES.has(row.phase))
        const canRecover = RECOVERABLE_PHASES.has(row.phase) && (row.changes.length > 0 || row.phase === 'recovery-pending')
        return <details key={row.id} className="border border-surface-700 p-3 radius-sm" open={row.planId === plan?.id || row.phase === 'recovery-pending'}>
          <summary className="cursor-pointer break-all">{row.title} · <code>{row.phase} · {row.reason ?? t('common.none')}</code></summary>
          <code className="block break-all mt-2 text-xs">{row.id}</code>
          <div className="mt-2 grid gap-2 md:grid-cols-2">
            <CheckEvidence label={t('updates.stage.download')} check={row.download} />
            <CheckEvidence label={t('updates.stage.candidate')} check={row.candidate} />
            <CheckEvidence label={t('updates.stage.activation')} check={row.activation} />
            <CheckEvidence label={t('updates.stage.host')} check={row.hostCheck} />
            <CheckEvidence label={t('updates.stage.session')} check={row.activeSession} />
          </div>
          {row.changes.length > 0 && <pre className="max-h-40 overflow-y-auto whitespace-pre-wrap break-all text-xs">{row.changes.map(change => `${change.path}\n${change.beforeHash ?? 'null'} → ${change.afterHash ?? 'null'}`).join('\n')}</pre>}
          {canCancel && <button type="button" className="btn-secondary mt-2" disabled={controlBusy} data-testid={`updates-cancel-${row.id}`} onClick={() => { void control(() => api.cancel({ operationId: row.id })) }}>{t('common.cancel')}</button>}
          {canRecover && <div className="mt-2 space-y-2">
            <p className="text-xs text-warning" data-testid={`updates-recover-scope-${row.id}`}>{t('updates.scope.recover')}{row.changes.length === 0 && <code className="block">{t('updates.stage.activation')}: {t('common.unknown')} · changes: []</code>}</p>
            <label className="flex gap-2"><input type="checkbox" checked={recoverId === row.id} disabled={busy !== null} data-testid={`updates-recover-consent-${row.id}`} onChange={event => setRecoverId(event.target.checked ? row.id : null)} />{t('updates.scope.confirm')}</label>
            <button type="button" className="btn-secondary" disabled={busy !== null || recoverId !== row.id} data-testid={`updates-recover-${row.id}`} onClick={() => { void run('recover', async () => { setRecoverId(null); await fetchSnapshot(() => api.recover({ operationId: row.id, confirm: true })) }) }}>{t('monitor.worksets.recovery.restore')}</button>
          </div>}
        </details>
      })}</div>
    </section>
  )
}
