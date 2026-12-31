import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import type {
  TabSession,
  TabGroup,
  TabBatchEstimate,
  TabBatchProgressEvent,
  TabBatchRelaunchResult,
  TabRelaunchOutcome
} from '@shared/schemas/tab-session'
import { Icon } from '../../icon'
import { useTabSessionStore } from '../../../stores/tabSessionStore'
import { useProfileStore } from '../../../stores/profileStore'
import { useAliasStore } from '../../../stores/aliasStore'
import { useAITasks } from '../../../hooks/useAITasks'
import { useToast } from '../../ui/Toast'
import { useT } from '../../../hooks/useT'
import { useWorkbenchRetention } from '../../../utils/workbenchRetention'
import { statusBadgeClass, toolBrandIconToken } from './tab-session-format'

// source: 0602/05-spec §6 — F4 Tabs/Sessions panel. Renders the virtualized session list, the
// "save current as Tab" action, the batch-relaunch confirm modal + per-item progress bar, per-tab
// relaunch/delete, drag reorder (sortIndex), and the danger badge (locked -> downgrade label). NO emoji;
// every icon is an icon token (lucide/brand). All persistence round-trips through window.devhub.r8.tab.*
// (the store). The crash-recovery prompt (§5.5) surfaces on mount when the backend reports dirty
// recoverable sessions.

const CONFIRMED_BY = 'tabs-panel-user'

// A pending batch the confirm modal is gating. estimate is fetched up front so the modal text matches
// the actual launch/danger counts (05-spec §5.3: estimate + second confirm).
interface PendingBatch {
  tabIds: string[]
  estimate: TabBatchEstimate
  groupId?: string
  // true when this batch originated from the dirty-recovery prompt -> goes through tab:recover (which
  // builds a pre-recovery snapshot first, 05-spec §5.5) rather than a plain batch relaunch.
  recovery?: boolean
}

interface BatchProgressState {
  total: number
  launched: number
  reattached: number
  failed: number
  skipped: number
}

interface WorksetDraft {
  id?: string
  name: string
  tabIds: string[]
}

export function TabsView() {
  const sessions = useTabSessionStore(state => state.sessions)
  const groups = useTabSessionStore(state => state.groups)
  const hydrated = useTabSessionStore(state => state.hydrated)
  const error = useTabSessionStore(state => state.error)
  const hydrate = useTabSessionStore(state => state.hydrate)
  const captureCurrent = useTabSessionStore(state => state.captureCurrent)
  const remove = useTabSessionStore(state => state.remove)
  const reorder = useTabSessionStore(state => state.reorder)
  const estimateBatch = useTabSessionStore(state => state.estimate)
  const batchRelaunch = useTabSessionStore(state => state.batchRelaunch)
  const recover = useTabSessionStore(state => state.recover)
  const relaunchOne = useTabSessionStore(state => state.relaunchOne)
  const listRecoverable = useTabSessionStore(state => state.listRecoverable)
  const upsertGroup = useTabSessionStore(state => state.upsertGroup)
  const removeGroup = useTabSessionStore(state => state.removeGroup)

  const l1 = useProfileStore(state => state.l1)
  const refreshL1 = useProfileStore(state => state.refreshL1)
  const aliases = useAliasStore(state => state.aliases)
  const { activeTasks } = useAITasks()
  const { showToast } = useToast()
  const { t } = useT()

  const [pendingBatch, setPendingBatch] = useState<PendingBatch | null>(null)
  const [progress, setProgress] = useState<BatchProgressState | null>(null)
  const [busy, setBusy] = useState(false)
  const [recoverable, setRecoverable] = useState<TabSession[] | null>(null)
  const [dragId, setDragId] = useState<string | null>(null)
  const [worksetDraft, setWorksetDraft] = useState<WorksetDraft | null>(null)
  useWorkbenchRetention(worksetDraft !== null || busy)
  const [pendingDeleteGroup, setPendingDeleteGroup] = useState<TabGroup | null>(null)
  const [lastBatchResult, setLastBatchResult] = useState<TabBatchRelaunchResult | null>(null)

  const l1Unlocked = l1?.unlocked === true

  // hydrate the session list + L1 status + dirty-recovery probe on mount.
  useEffect(() => {
    void hydrate()
    void refreshL1()
    void listRecoverable().then(result => {
      if (result?.dirty && result.sessions.length > 0) setRecoverable(result.sessions)
    })
  }, [hydrate, refreshL1, listRecoverable])

  // subscribe to the batch progress stream so the progress bar advances per item (launched/reattached/
  // failed). Counts are derived from the running outcomes.
  useEffect(() => {
    const bridge = window.devhub?.r8?.tab
    if (!bridge?.onBatchProgress) return
    const unsubscribe = bridge.onBatchProgress((event: TabBatchProgressEvent) => {
      setProgress(prev => {
        const base = prev ?? { total: event.total, launched: 0, reattached: 0, failed: 0, skipped: 0 }
        return {
          total: event.total,
          launched: base.launched + (event.outcome === 'launched' ? 1 : 0),
          reattached: base.reattached + (event.outcome === 'reattached' ? 1 : 0),
          failed: base.failed + (event.outcome === 'failed' ? 1 : 0),
          skipped: base.skipped + (event.outcome === 'skipped-locked' ? 1 : 0)
        }
      })
    })
    return unsubscribe
  }, [])

  // entry-point shared handler: capture the most-recent active AI task as a TabSession. Used by the
  // panel button, the AITaskView card action, and the command palette (all converge here).
  const handleCaptureCurrent = useCallback(async () => {
    const task = activeTasks[0]
    if (!task) {
      showToast('warning', t('monitor.worksets.messages.noActiveSession', '没有可保存的活动 AI 会话'))
      return
    }
    // Prefer the live tracker identity; aliases remain a compatibility fallback for rows captured before
    // the session-inventory bridge existed. Neither path fabricates a cwd (R7-NO-MOCK).
    const alias = aliases.find(item => item.matchCriteria.pid === task.pid)
      ?? aliases.find(item => item.matchCriteria.toolType === task.toolType)
    const cwd = task.workingDir ?? alias?.matchCriteria.workingDir ?? ''
    if (cwd.length === 0) {
      // capture requires a real cwd (TabCaptureService throws on empty); never fabricate one (R7-NO-MOCK).
      showToast('warning', t('monitor.worksets.messages.missingCwd', '该会话缺少工作目录，无法保存'))
      return
    }
    const session = await captureCurrent({
      toolType: task.toolType,
      cwd,
      launchArgs: [],
      extraArgs: [],
      launchTarget: 'managed-workspace',
      ...(task.profileId ? { profileId: task.profileId } : {})
    })
    showToast(
      session ? 'success' : 'error',
      session
        ? t('monitor.worksets.messages.captured', '已保存会话：{{name}}').replace('{{name}}', session.label)
        : t('monitor.worksets.messages.captureFailed', '会话保存失败')
    )
  }, [activeTasks, aliases, captureCurrent, showToast, t])

  // open the confirm modal for a batch (all tabs, or a single group). Fetches the estimate first so the
  // modal renders the exact "将启动 N 个终端（其中 D 个 danger）" text.
  const openBatchConfirm = useCallback(async (tabIds: string[], groupId?: string, recovery?: boolean) => {
    if (tabIds.length === 0) {
      showToast('warning', t('monitor.worksets.messages.noLaunchableSessions', '没有可启动的保存会话'))
      return
    }
    const estimate = await estimateBatch({ tabIds, groupId, concurrency: 4, reattachIfRunning: true, confirmedBy: CONFIRMED_BY })
    if (!estimate) {
      showToast('error', t('monitor.worksets.messages.estimateFailed', '无法计算启动计划'))
      return
    }
    setProgress(null)
    setPendingBatch({ tabIds, estimate, groupId, recovery })
  }, [estimateBatch, showToast, t])

  const confirmBatch = useCallback(async () => {
    if (!pendingBatch) return
    setBusy(true)
    setProgress({ total: pendingBatch.estimate.launchCount, launched: 0, reattached: 0, failed: 0, skipped: 0 })
    const request = {
      tabIds: pendingBatch.tabIds,
      groupId: pendingBatch.groupId,
      concurrency: 4,
      reattachIfRunning: true,
      confirmedBy: CONFIRMED_BY
    }
    // recovery batches go through tab:recover (pre-recovery snapshot + reattach-first relaunch, §5.5);
    // ordinary batches use the plain relaunch path.
    const result = pendingBatch.recovery ? await recover(request) : await batchRelaunch(request)
    setBusy(false)
    setPendingBatch(null)
    if (result) {
      setLastBatchResult(result)
      showToast(
        result.failed === 0 ? 'success' : 'warning',
        t('monitor.worksets.messages.batchSummary', '已处理 {{done}} / {{total}}，失败 {{failed}}')
          .replace('{{done}}', String(result.launched + result.reattached))
          .replace('{{total}}', String(result.total))
          .replace('{{failed}}', String(result.failed))
      )
    } else {
      showToast('error', t('monitor.worksets.messages.batchFailed', '批量启动失败'))
    }
  }, [pendingBatch, batchRelaunch, recover, showToast, t])

  const handleRelaunchTab = useCallback(async (id: string) => {
    const result = await relaunchOne(id, CONFIRMED_BY)
    if (result) {
      const item = result.items[0]
      const label = item?.outcome === 'launched'
        ? t('monitor.worksets.outcome.launched', '已启动')
        : item?.outcome === 'reattached'
          ? t('monitor.worksets.outcome.reattached', '已重连')
          : item?.outcome === 'skipped-locked'
            ? t('monitor.worksets.outcome.skippedLocked', '已跳过（锁定）')
            : t('monitor.worksets.outcome.failed', '失败')
      showToast(item?.outcome === 'failed' ? 'error' : 'success', label)
    } else {
      showToast('error', t('monitor.worksets.messages.singleLaunchFailed', '会话启动失败'))
    }
  }, [relaunchOne, showToast, t])

  const handleDelete = useCallback(async (id: string) => {
    const ok = await remove(id)
    showToast(
      ok ? 'success' : 'error',
      ok
        ? t('monitor.worksets.messages.sessionDeleted', '会话记录已删除')
        : t('monitor.worksets.messages.sessionDeleteFailed', '会话记录删除失败')
    )
  }, [remove, showToast, t])

  const startCreateWorkset = useCallback(() => {
    setWorksetDraft({ name: '', tabIds: sessions.map(session => session.id) })
  }, [sessions])

  const startEditWorkset = useCallback((group: TabGroup) => {
    setWorksetDraft({ id: group.id, name: group.name, tabIds: [...group.tabIds] })
  }, [])

  const toggleDraftSession = useCallback((tabId: string) => {
    setWorksetDraft(current => {
      if (!current) return current
      const selected = current.tabIds.includes(tabId)
      return {
        ...current,
        tabIds: selected
          ? current.tabIds.filter(id => id !== tabId)
          : [...current.tabIds, tabId]
      }
    })
  }, [])

  const saveWorkset = useCallback(async () => {
    if (!worksetDraft) return
    const name = worksetDraft.name.trim()
    if (name.length === 0) {
      showToast('warning', t('monitor.worksets.messages.nameRequired', '请填写任务组名称'))
      return
    }
    const selected = new Set(worksetDraft.tabIds)
    const tabIds = sessions.filter(session => selected.has(session.id)).map(session => session.id)
    if (tabIds.length === 0) {
      showToast('warning', t('monitor.worksets.messages.memberRequired', '请至少选择一个保存的会话'))
      return
    }

    const existing = worksetDraft.id ? groups.find(group => group.id === worksetDraft.id) : undefined
    const now = Date.now()
    const saved = await upsertGroup({
      id: existing?.id ?? crypto.randomUUID(),
      name,
      tabIds,
      sortIndex: existing?.sortIndex ?? groups.length,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now
    })
    if (!saved) {
      showToast('error', t('monitor.worksets.messages.saveFailed', '任务组保存失败'))
      return
    }
    setWorksetDraft(null)
    showToast('success', t('monitor.worksets.messages.saved', '任务组已保存'))
  }, [groups, sessions, showToast, t, upsertGroup, worksetDraft])

  const confirmDeleteWorkset = useCallback(async () => {
    if (!pendingDeleteGroup) return
    const deleted = await removeGroup(pendingDeleteGroup.id)
    if (deleted) {
      if (worksetDraft?.id === pendingDeleteGroup.id) setWorksetDraft(null)
      setPendingDeleteGroup(null)
      showToast('success', t('monitor.worksets.messages.deleted', '任务组已删除，会话记录仍保留'))
      return
    }
    showToast('error', t('monitor.worksets.messages.deleteFailed', '任务组删除失败'))
  }, [pendingDeleteGroup, removeGroup, showToast, t, worksetDraft?.id])

  // drag reorder: on drop, swap sortIndex of dragged + target then write through (reorder reconciles).
  const handleDrop = useCallback(async (targetId: string) => {
    if (!dragId || dragId === targetId) {
      setDragId(null)
      return
    }
    const order = sessions.map((session, index) => ({ id: session.id, sortIndex: index }))
    const fromIndex = order.findIndex(entry => entry.id === dragId)
    const toIndex = order.findIndex(entry => entry.id === targetId)
    if (fromIndex < 0 || toIndex < 0) {
      setDragId(null)
      return
    }
    const [moved] = order.splice(fromIndex, 1)
    order.splice(toIndex, 0, moved)
    await reorder(order.map((entry, index) => ({ id: entry.id, sortIndex: index })))
    setDragId(null)
  }, [dragId, sessions, reorder])

  // listen for the command-palette / AITaskView entry points dispatched via DOM events (so those entry
  // points converge on this panel without prop-drilling).
  useEffect(() => {
    const onCreate = () => startCreateWorkset()
    const onCapture = () => { void handleCaptureCurrent() }
    const onBatch = () => { void openBatchConfirm(sessions.map(session => session.id)) }
    window.addEventListener('devhub:tabs-create-workset', onCreate)
    window.addEventListener('devhub:tabs-capture-current', onCapture)
    window.addEventListener('devhub:tabs-batch-relaunch', onBatch)
    return () => {
      window.removeEventListener('devhub:tabs-create-workset', onCreate)
      window.removeEventListener('devhub:tabs-capture-current', onCapture)
      window.removeEventListener('devhub:tabs-batch-relaunch', onBatch)
    }
  }, [handleCaptureCurrent, openBatchConfirm, sessions, startCreateWorkset])

  const parentRef = useRef<HTMLDivElement>(null)
  const virtualizer = useVirtualizer({
    count: sessions.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 72,
    overscan: 8
  })

  const progressDone = progress ? progress.launched + progress.reattached + progress.failed + progress.skipped : 0

  const recoverableCount = recoverable?.length ?? 0
  const groupById = useMemo(() => new Map(groups.map(group => [group.id, group.name])), [groups])
  const sessionById = useMemo(() => new Map(sessions.map(session => [session.id, session])), [sessions])

  const outcomeLabel = useCallback((outcome: TabRelaunchOutcome): string => {
    if (outcome === 'launched') return t('monitor.worksets.outcome.launched', '已启动')
    if (outcome === 'reattached') return t('monitor.worksets.outcome.reattached', '已重连')
    if (outcome === 'skipped-locked') return t('monitor.worksets.outcome.skippedLocked', '已跳过（锁定）')
    return t('monitor.worksets.outcome.failed', '失败')
  }, [t])

  const outcomeClass = (outcome: TabRelaunchOutcome): string => {
    if (outcome === 'launched' || outcome === 'reattached') return 'text-success border-success/35 bg-success/8'
    if (outcome === 'skipped-locked') return 'text-warning border-warning/35 bg-warning/8'
    return 'text-error border-error/35 bg-error/8'
  }

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col bg-surface-950" data-testid="tabs-view">
      <header className="relative flex-shrink-0 overflow-hidden border-b border-surface-700 bg-surface-900">
          <div className="h-1 bg-gradient-to-r from-gold via-accent to-error" />
          <div className="pointer-events-none absolute inset-0 deco-diagonal opacity-[0.07]" />
          <div className="relative flex min-w-0 items-center justify-between gap-3 px-4 py-3">
          <div className="min-w-0">
            <div className="flex min-w-0 items-center gap-2">
              <Icon token="lucide:Layers3" decorative size={17} className="shrink-0 text-gold" />
              <h2 className="truncate text-sm font-semibold text-text-primary">
                {t('monitor.worksets.title', '任务组与会话')}
              </h2>
              <span className="shrink-0 border border-gold/35 bg-gold/10 px-1.5 py-0.5 text-[10px] font-semibold text-gold">
                {groups.length}
              </span>
            </div>
            <p className="mt-0.5 truncate text-[11px] text-text-muted">
              {t('monitor.worksets.subtitle', '把真实会话保存为可重连、可恢复的工作集合')}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2 whitespace-nowrap">
            <button
              type="button"
              data-testid="workset-create"
              disabled={sessions.length === 0}
              onClick={startCreateWorkset}
              className="inline-flex items-center gap-2 border border-gold/45 bg-gold/10 px-3 py-1.5 text-xs font-semibold text-text-primary transition-colors hover:bg-gold/20 disabled:cursor-not-allowed disabled:opacity-40"
              title={t('monitor.worksets.actions.create')}
              aria-label={t('monitor.worksets.actions.create')}
            >
              <Icon token="lucide:Plus" decorative size={14} className="text-gold" />
              <span className="hidden min-[760px]:inline">{t('monitor.worksets.actions.create')}</span>
            </button>
            <button
              type="button"
              data-testid="tab-capture-current"
              onClick={() => { void handleCaptureCurrent() }}
              className="inline-flex items-center gap-2 border border-surface-600 bg-surface-700 px-3 py-1.5 text-xs font-medium text-text-primary transition-colors hover:bg-surface-600"
              title={t('monitor.worksets.actions.capture')}
              aria-label={t('monitor.worksets.actions.capture')}
            >
              <Icon token="lucide:Bookmark" decorative size={14} className="text-accent" />
              <span className="hidden min-[860px]:inline">{t('monitor.worksets.actions.capture')}</span>
            </button>
            <button
              type="button"
              data-testid="tab-batch-relaunch"
              disabled={sessions.length === 0 || busy}
              onClick={() => { void openBatchConfirm(sessions.map(session => session.id)) }}
              className="inline-flex items-center gap-2 border border-accent/40 bg-accent/15 px-3 py-1.5 text-xs font-medium text-text-primary transition-colors hover:bg-accent/25 disabled:cursor-not-allowed disabled:opacity-40"
              title={t('monitor.worksets.actions.launchAll')}
              aria-label={t('monitor.worksets.actions.launchAll')}
            >
              <Icon token="lucide:RotateCw" decorative size={14} className="text-accent" />
              <span className="hidden min-[960px]:inline">{t('monitor.worksets.actions.launchAll')}</span>
            </button>
          </div>
          </div>
      </header>

      {recoverableCount > 0 && (
        <div
          data-testid="tab-recovery-prompt"
          className="flex flex-shrink-0 items-center justify-between gap-3 border-b border-warning/30 bg-warning/10 px-4 py-2"
        >
          <span className="flex min-w-0 items-center gap-2 text-xs text-warning">
            <Icon token="lucide:AlertTriangle" decorative size={14} className="shrink-0" />
            <span className="truncate">
              {t('monitor.worksets.recovery.prompt', '检测到上次异常退出，可恢复 {{count}} 个会话').replace('{{count}}', String(recoverableCount))}
            </span>
          </span>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              data-testid="tab-recovery-confirm"
              onClick={() => {
                const ids = (recoverable ?? []).map(session => session.id)
                setRecoverable(null)
                void openBatchConfirm(ids, undefined, true)
              }}
              className="px-2.5 py-1 text-xs text-text-primary bg-warning/20 hover:bg-warning/30 radius-sm"
            >
              {t('monitor.worksets.recovery.restore', '恢复')}
            </button>
            <button
              type="button"
              data-testid="tab-recovery-dismiss"
              onClick={() => setRecoverable(null)}
              className="px-2.5 py-1 text-xs text-text-muted hover:text-text-primary"
            >
              {t('monitor.worksets.recovery.dismiss', '忽略')}
            </button>
          </div>
        </div>
      )}

      {error && (
        <div className="flex-shrink-0 border-b border-error/30 bg-error/10 px-4 py-2 text-xs text-error">{error}</div>
      )}

      {worksetDraft && (
        <section data-testid="workset-editor" className="flex-shrink-0 border-b border-gold/30 bg-gold/[0.04] px-4 py-3">
          <div className="mx-auto grid max-w-5xl gap-3 min-[900px]:grid-cols-[minmax(220px,0.7fr)_minmax(0,1.3fr)_auto] min-[900px]:items-end">
            <label className="min-w-0">
              <span className="mb-1 block text-[10px] font-semibold uppercase tracking-[0.16em] text-gold">
                {worksetDraft.id
                  ? t('monitor.worksets.editor.editTitle', '编辑任务组')
                  : t('monitor.worksets.editor.createTitle', '建立新的任务组')}
              </span>
              <input
                autoFocus
                data-testid="workset-name-input"
                value={worksetDraft.name}
                maxLength={120}
                onChange={event => setWorksetDraft(current => current ? { ...current, name: event.target.value } : current)}
                placeholder={t('monitor.worksets.editor.namePlaceholder', '例如：发布前检查')}
                className="h-9 w-full border border-surface-600 bg-surface-950 px-3 text-sm text-text-primary outline-none transition-colors placeholder:text-text-tertiary focus:border-gold"
              />
            </label>
            <div className="min-w-0">
              <div className="mb-1 flex items-center justify-between gap-2 text-[10px] text-text-muted">
                <span>
                  {t('monitor.worksets.editor.selectedCount', '已选择 {{selected}} / {{total}}')
                    .replace('{{selected}}', String(worksetDraft.tabIds.length))
                    .replace('{{total}}', String(sessions.length))}
                </span>
                <span className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setWorksetDraft(current => current ? { ...current, tabIds: sessions.map(session => session.id) } : current)}
                    className="text-accent hover:text-text-primary"
                  >
                    {t('monitor.worksets.editor.selectAll', '全选')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setWorksetDraft(current => current ? { ...current, tabIds: [] } : current)}
                    className="text-text-muted hover:text-text-primary"
                  >
                    {t('monitor.worksets.editor.clear', '清空')}
                  </button>
                </span>
              </div>
              <div className="grid max-h-28 grid-cols-1 gap-1 overflow-y-auto border border-surface-700 bg-surface-950/70 p-1 min-[760px]:grid-cols-2">
                {sessions.map(session => {
                  const checked = worksetDraft.tabIds.includes(session.id)
                  return (
                    <label
                      key={session.id}
                      className={`flex min-w-0 cursor-pointer items-center gap-2 px-2 py-1.5 text-xs transition-colors ${checked ? 'bg-accent/12 text-text-primary' : 'text-text-muted hover:bg-surface-800'}`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleDraftSession(session.id)}
                        className="accent-[var(--color-accent)]"
                      />
                      <Icon token={toolBrandIconToken(session.toolType)} decorative size={13} className="shrink-0" />
                      <span className="min-w-0 truncate" title={`${session.label} — ${session.cwd}`}>{session.label}</span>
                    </label>
                  )
                })}
              </div>
            </div>
            <div className="flex shrink-0 items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setWorksetDraft(null)}
                className="h-9 px-3 text-xs text-text-muted hover:text-text-primary"
              >
                {t('common.cancel', '取消')}
              </button>
              <button
                type="button"
                data-testid="workset-save"
                onClick={() => { void saveWorkset() }}
                className="inline-flex h-9 items-center gap-2 border border-gold/50 bg-gold/15 px-3 text-xs font-semibold text-text-primary hover:bg-gold/25"
              >
                <Icon token="lucide:Check" decorative size={14} className="text-gold" />
                {t('monitor.worksets.actions.save', '保存任务组')}
              </button>
            </div>
          </div>
        </section>
      )}

      <div
        data-testid="workset-layout"
        className="grid min-h-0 min-w-0 flex-1 grid-rows-[minmax(140px,auto)_minmax(240px,1fr)] overflow-y-auto overscroll-contain min-[1120px]:grid-cols-[minmax(280px,0.82fr)_minmax(0,1.6fr)] min-[1120px]:grid-rows-1 min-[1120px]:overflow-hidden"
      >
        <aside className="min-h-0 overflow-y-auto border-b border-surface-700 bg-surface-900/70 min-[1120px]:border-b-0 min-[1120px]:border-r">
          <div className="sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-surface-700 bg-surface-900/95 px-3 py-2 backdrop-blur">
            <span className="text-[10px] font-semibold uppercase tracking-[0.16em] text-text-muted">
              {t('monitor.worksets.groups.heading', '已保存任务组')}
            </span>
            <span className="text-[10px] text-text-tertiary">{groups.length}</span>
          </div>
          <div className="space-y-2 p-3" data-testid="workset-list">
            {hydrated && groups.length === 0 ? (
              <button
                type="button"
                disabled={sessions.length === 0}
                onClick={startCreateWorkset}
                className="group w-full border border-dashed border-surface-600 bg-surface-950/60 px-4 py-6 text-left transition-colors hover:border-gold/50 hover:bg-gold/[0.04] disabled:cursor-not-allowed disabled:opacity-50"
              >
                <span className="flex items-center gap-2 text-sm font-semibold text-text-primary">
                  <Icon token="lucide:Plus" decorative size={15} className="text-gold" />
                  {t('monitor.worksets.groups.emptyTitle', '创建第一个任务组')}
                </span>
                <span className="mt-1 block text-xs leading-5 text-text-muted">
                  {sessions.length === 0
                    ? t('monitor.worksets.groups.emptyNoSessions', '先保存一个真实 AI 会话，再把它加入任务组。')
                    : t('monitor.worksets.groups.emptyDescription', '选择会话并命名，之后可整组重连或恢复。')}
                </span>
              </button>
            ) : groups.map(group => {
              const members = group.tabIds.map(tabId => sessionById.get(tabId)).filter((session): session is TabSession => session !== undefined)
              const tools = [...new Set(members.map(session => session.toolType))]
              return (
                <article
                  key={group.id}
                  data-testid={`workset-card-${group.id}`}
                  className={`relative overflow-hidden border bg-surface-950 px-3 py-3 transition-colors ${worksetDraft?.id === group.id ? 'border-gold/60' : 'border-surface-700 hover:border-surface-500'}`}
                >
                  <div className="pointer-events-none absolute right-0 top-0 h-12 w-20 deco-diagonal opacity-10" />
                  <div className="relative flex min-w-0 items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h3 className="truncate text-sm font-semibold text-text-primary" title={group.name}>{group.name}</h3>
                      <p className="mt-0.5 text-[10px] text-text-muted">
                        {t('monitor.worksets.groups.memberCount', '{{count}} 个会话').replace('{{count}}', String(members.length))}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => startEditWorkset(group)}
                        title={t('monitor.worksets.actions.edit', '编辑任务组')}
                        aria-label={t('monitor.worksets.actions.edit', '编辑任务组')}
                        className="p-1.5 text-text-muted hover:bg-surface-700 hover:text-gold"
                      >
                        <Icon token="lucide:Pencil" decorative size={13} />
                      </button>
                      <button
                        type="button"
                        onClick={() => setPendingDeleteGroup(group)}
                        title={t('monitor.worksets.actions.delete', '删除任务组')}
                        aria-label={t('monitor.worksets.actions.delete', '删除任务组')}
                        className="p-1.5 text-text-muted hover:bg-error/10 hover:text-error"
                      >
                        <Icon token="lucide:Trash2" decorative size={13} />
                      </button>
                    </div>
                  </div>
                  <div className="relative mt-2 flex min-h-5 flex-wrap gap-1">
                    {tools.map(tool => (
                      <span key={tool} className="inline-flex items-center gap-1 border border-surface-700 bg-surface-800 px-1.5 py-0.5 text-[10px] text-text-secondary">
                        <Icon token={toolBrandIconToken(tool)} decorative size={11} />
                        {tool}
                      </span>
                    ))}
                  </div>
                  <div className="relative mt-2 space-y-1">
                    {members.slice(0, 2).map(session => (
                      <div key={session.id} className="flex min-w-0 items-center gap-1.5 text-[10px] text-text-muted">
                        <Icon token="lucide:Folder" decorative size={11} className="shrink-0 text-text-tertiary" />
                        <span className="truncate" title={session.cwd}>{session.cwd}</span>
                      </div>
                    ))}
                    {members.length > 2 && (
                      <div className="text-[10px] text-text-tertiary">
                        {t('monitor.worksets.groups.moreMembers', '另有 {{count}} 个会话').replace('{{count}}', String(members.length - 2))}
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    data-testid={`workset-launch-${group.id}`}
                    disabled={members.length === 0 || busy}
                    onClick={() => { void openBatchConfirm(group.tabIds, group.id) }}
                    className="relative mt-3 inline-flex w-full items-center justify-between border border-accent/35 bg-accent/10 px-3 py-2 text-xs font-semibold text-text-primary transition-colors hover:bg-accent/20 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <span className="inline-flex items-center gap-2">
                      <Icon token="lucide:Play" decorative size={13} className="text-accent" />
                      {t('monitor.worksets.actions.launchGroup', '启动或重连此组')}
                    </span>
                    <Icon token="lucide:ArrowRight" decorative size={13} className="text-accent" />
                  </button>
                </article>
              )
            })}
          </div>
        </aside>

        <section className="flex min-h-0 min-w-0 flex-col bg-surface-950" aria-label={t('monitor.worksets.sessions.heading', '保存的会话')}>
          <div className="flex flex-shrink-0 items-center justify-between gap-3 border-b border-surface-700 px-4 py-2">
            <div className="flex min-w-0 items-center gap-2">
              <Icon token="lucide:Bookmark" decorative size={14} className="text-accent" />
              <span className="truncate text-xs font-semibold text-text-primary">{t('monitor.worksets.sessions.heading', '保存的会话')}</span>
            </div>
            <span className="shrink-0 text-[10px] text-text-muted">
              {t('monitor.worksets.sessions.count', '{{count}} 条').replace('{{count}}', String(sessions.length))}
            </span>
          </div>
          <div ref={parentRef} data-testid="tab-session-list" className="min-h-0 flex-1 overflow-auto">
            {hydrated && sessions.length === 0 ? (
              <div className="flex min-h-52 flex-col items-center justify-center px-6 py-10 text-center">
                <Icon token="lucide:BookmarkPlus" decorative size={28} className="text-gold" />
                <p className="mt-3 text-sm font-semibold text-text-primary">{t('monitor.worksets.sessions.emptyTitle', '还没有保存的会话')}</p>
                <p className="mt-1 max-w-sm text-xs leading-5 text-text-muted">
                  {t('monitor.worksets.sessions.emptyDescription', '从当前 AI 会话保存一条真实启动记录，随后即可建立任务组并在重启后恢复。')}
                </p>
                <button
                  type="button"
                  onClick={() => { void handleCaptureCurrent() }}
                  className="mt-4 inline-flex items-center gap-2 border border-gold/45 bg-gold/10 px-3 py-2 text-xs font-semibold text-text-primary hover:bg-gold/20"
                >
                  <Icon token="lucide:Plus" decorative size={14} className="text-gold" />
                  {t('monitor.worksets.actions.capture')}
                </button>
              </div>
            ) : (
              <div style={{ height: `${virtualizer.getTotalSize()}px`, width: '100%', position: 'relative' }}>
                {virtualizer.getVirtualItems().map(virtualItem => {
                  const session = sessions[virtualItem.index]
                  if (!session) return null
                  return (
                    <div
                      key={session.id}
                      style={{
                        position: 'absolute',
                        top: 0,
                        left: 0,
                        width: '100%',
                        height: `${virtualItem.size}px`,
                        transform: `translateY(${virtualItem.start}px)`
                      }}
                    >
                      <TabSessionRow
                        session={session}
                        groupName={session.groupId ? groupById.get(session.groupId) : undefined}
                        l1Unlocked={l1Unlocked}
                        isDragging={dragId === session.id}
                        onDragStart={() => setDragId(session.id)}
                        onDragOver={event => event.preventDefault()}
                        onDrop={() => { void handleDrop(session.id) }}
                        onRelaunch={() => { void handleRelaunchTab(session.id) }}
                        onDelete={() => { void handleDelete(session.id) }}
                      />
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        </section>
      </div>

      {lastBatchResult && (
        <section data-testid="workset-last-result" className="max-h-44 flex-shrink-0 overflow-y-auto border-t border-surface-700 bg-surface-900">
          <div className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-surface-700 bg-surface-900/95 px-4 py-2 backdrop-blur">
            <span className="flex items-center gap-2 text-xs font-semibold text-text-primary">
              <Icon token="lucide:ListChecks" decorative size={14} className="text-gold" />
              {t('monitor.worksets.results.title', '最近一次启动结果')}
            </span>
            <button
              type="button"
              onClick={() => setLastBatchResult(null)}
              title={t('common.close', '关闭')}
              aria-label={t('common.close', '关闭')}
              className="p-1 text-text-muted hover:text-text-primary"
            >
              <Icon token="lucide:X" decorative size={13} />
            </button>
          </div>
          <div className="divide-y divide-surface-800">
            {lastBatchResult.items.map(item => {
              const session = sessionById.get(item.tabId)
              return (
                <div key={item.tabId} className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-4 py-2 text-xs">
                  <div className="min-w-0">
                    <div className="truncate text-text-primary">{session?.label ?? item.tabId}</div>
                    {item.error && <div className="mt-0.5 truncate text-[10px] text-error" title={item.error}>{item.error}</div>}
                  </div>
                  <span className={`border px-2 py-0.5 text-[10px] ${outcomeClass(item.outcome)}`}>
                    {outcomeLabel(item.outcome)}
                  </span>
                </div>
              )
            })}
          </div>
        </section>
      )}

      {progress && (
        <div data-testid="relaunch-progress" className="flex-shrink-0 border-t border-surface-700 bg-surface-900 px-4 py-2">
          <div className="mb-1 flex items-center justify-between gap-3 text-xs text-text-secondary">
            <span>
              {t('monitor.worksets.progress.done', '{{done}} / {{total}} 已处理')
                .replace('{{done}}', String(progressDone))
                .replace('{{total}}', String(progress.total))}
            </span>
            <span className="truncate text-right text-text-muted">
              {t('monitor.worksets.progress.summary', '启动 {{launched}} · 重连 {{reattached}} · 跳过 {{skipped}} · 失败 {{failed}}')
                .replace('{{launched}}', String(progress.launched))
                .replace('{{reattached}}', String(progress.reattached))
                .replace('{{skipped}}', String(progress.skipped))
                .replace('{{failed}}', String(progress.failed))}
            </span>
          </div>
          <div className="h-1.5 w-full overflow-hidden bg-surface-700 radius-sm">
            <div
              className="h-full bg-accent transition-all"
              style={{ width: `${progress.total > 0 ? Math.round((progressDone / progress.total) * 100) : 0}%` }}
            />
          </div>
        </div>
      )}

      {pendingBatch && (
        <div
          className="fixed inset-0 z-[6000] flex items-center justify-center bg-black/50 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label={t('monitor.worksets.confirm.title', '批量启动确认')}
          onMouseDown={event => { if (event.target === event.currentTarget && !busy) setPendingBatch(null) }}
        >
          <div className="w-[min(440px,calc(100vw-32px))] overflow-hidden border border-surface-600 bg-surface-950 shadow-2xl radius-md">
            <div className="h-1 bg-gradient-to-r from-gold via-accent to-error" />
            <div className="flex items-center gap-2 border-b border-surface-700 px-4 py-3">
              <Icon token="lucide:RotateCw" decorative size={16} className="text-accent" />
              <span className="text-sm font-semibold text-text-primary">{t('monitor.worksets.confirm.title', '批量启动确认')}</span>
            </div>
            <div className="space-y-3 px-4 py-4">
              <p data-testid="relaunch-estimate" className="text-sm text-text-primary">
                {t('monitor.worksets.confirm.estimate', '将处理 {{count}} 个终端，其中 {{danger}} 个请求 danger 权限')
                  .replace('{{count}}', String(pendingBatch.estimate.launchCount))
                  .replace('{{danger}}', String(pendingBatch.estimate.dangerCount))}
              </p>
              <p className="text-xs leading-5 text-text-muted">
                {t('monitor.worksets.confirm.reattachFirst', '系统会先尝试重连仍在运行的会话，只为缺失会话启动新终端。')}
              </p>
              {pendingBatch.estimate.dangerCount > 0 && !l1Unlocked && (
                <p className="flex items-center gap-2 text-xs text-warning">
                  <Icon token="lucide:ShieldAlert" decorative size={14} />
                  {t('monitor.worksets.confirm.dangerDegraded', 'L1 未解锁：{{count}} 个 danger 会话将以普通模式启动')
                    .replace('{{count}}', String(pendingBatch.estimate.dangerCount))}
                </p>
              )}
            </div>
            <div className="flex items-center justify-end gap-2 border-t border-surface-700 px-4 py-3">
              <button
                type="button"
                disabled={busy}
                onClick={() => setPendingBatch(null)}
                className="px-3 py-1.5 text-xs text-text-muted hover:text-text-primary disabled:opacity-40"
              >
                {t('common.cancel', '取消')}
              </button>
              <button
                type="button"
                data-testid="relaunch-confirm"
                disabled={busy}
                onClick={() => { void confirmBatch() }}
                className="inline-flex items-center gap-2 border border-accent/40 bg-accent/20 px-3 py-1.5 text-xs font-medium text-text-primary hover:bg-accent/30 disabled:opacity-40 radius-sm"
              >
                <Icon token="lucide:Play" decorative size={14} className="text-accent" />
                <span>{t('monitor.worksets.confirm.action', '确认启动')}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {pendingDeleteGroup && (
        <div
          className="fixed inset-0 z-[6000] flex items-center justify-center bg-black/50 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label={t('monitor.worksets.deleteConfirm.title', '删除任务组')}
          onMouseDown={event => { if (event.target === event.currentTarget) setPendingDeleteGroup(null) }}
        >
          <div className="w-[min(420px,calc(100vw-32px))] overflow-hidden border border-surface-600 bg-surface-950 shadow-2xl radius-md">
            <div className="flex items-center gap-2 border-b border-surface-700 px-4 py-3">
              <Icon token="lucide:Trash2" decorative size={16} className="text-error" />
              <span className="text-sm font-semibold text-text-primary">{t('monitor.worksets.deleteConfirm.title', '删除任务组')}</span>
            </div>
            <div className="px-4 py-4">
              <p className="text-sm text-text-primary">
                {t('monitor.worksets.deleteConfirm.question', '确定删除“{{name}}”？').replace('{{name}}', pendingDeleteGroup.name)}
              </p>
              <p className="mt-2 text-xs leading-5 text-text-muted">
                {t('monitor.worksets.deleteConfirm.keepSessions', '只删除分组关系，已保存的会话记录不会被删除。')}
              </p>
            </div>
            <div className="flex items-center justify-end gap-2 border-t border-surface-700 px-4 py-3">
              <button type="button" onClick={() => setPendingDeleteGroup(null)} className="px-3 py-1.5 text-xs text-text-muted hover:text-text-primary">
                {t('common.cancel', '取消')}
              </button>
              <button
                type="button"
                data-testid="workset-delete-confirm"
                onClick={() => { void confirmDeleteWorkset() }}
                className="inline-flex items-center gap-2 border border-error/40 bg-error/10 px-3 py-1.5 text-xs font-semibold text-error hover:bg-error/20"
              >
                <Icon token="lucide:Trash2" decorative size={13} />
                {t('monitor.worksets.actions.delete', '删除任务组')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

export interface TabSessionRowProps {
  session: TabSession
  groupName?: string
  l1Unlocked: boolean
  isDragging: boolean
  onDragStart: () => void
  onDragOver: (event: React.DragEvent) => void
  onDrop: () => void
  onRelaunch: () => void
  onDelete: () => void
}

export function TabSessionRow({
  session,
  groupName,
  l1Unlocked,
  isDragging,
  onDragStart,
  onDragOver,
  onDrop,
  onRelaunch,
  onDelete
}: TabSessionRowProps) {
  const { t } = useT()
  const hasDanger = useMemo(
    () => session.dangerFlags.skipPermissions || session.dangerFlags.yolo || session.dangerFlags.fullAccess,
    [session.dangerFlags]
  )
  const dangerLabel = l1Unlocked
    ? t('monitor.worksets.danger.enabled', 'danger')
    : t('monitor.worksets.danger.degraded', '已锁定·将降级为普通模式')
  const sessionStatusLabel = session.status === 'saved'
    ? t('monitor.worksets.status.saved', '已保存')
    : session.status === 'launching'
      ? t('monitor.worksets.status.launching', '启动中')
      : session.status === 'running'
        ? t('monitor.worksets.status.running', '运行中')
        : session.status === 'exited'
          ? t('monitor.worksets.status.exited', '已退出')
          : session.status === 'failed'
            ? t('monitor.worksets.status.failed', '失败')
            : t('monitor.worksets.status.unknown', '未知')

  return (
    <div
      draggable
      data-testid="tab-session-row"
      data-tab-id={session.id}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDrop={onDrop}
      className={`group flex items-center gap-3 h-full px-4 border-b border-surface-800 hover:bg-surface-800 transition-colors ${isDragging ? 'opacity-50' : ''}`}
    >
      <div className="flex h-9 w-9 items-center justify-center radius-sm border border-surface-600 bg-surface-800 shrink-0">
        <Icon token={toolBrandIconToken(session.toolType)} decorative size={18} />
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-sm font-medium text-text-primary truncate">{session.label}</span>
          {hasDanger && (
            <span
              data-testid="tab-danger-badge"
              data-l1-unlocked={l1Unlocked}
              className={`inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] radius-sm border ${l1Unlocked ? 'text-error border-error/40 bg-error/10' : 'text-warning border-warning/40 bg-warning/10'}`}
              title={dangerLabel}
            >
              <Icon token="lucide:ShieldAlert" decorative size={11} />
              {dangerLabel}
            </span>
          )}
          {groupName && (
            <span className="max-w-32 truncate border border-gold/25 bg-gold/[0.06] px-1.5 py-0.5 text-[10px] text-gold" title={groupName}>
              {groupName}
            </span>
          )}
        </div>
        <div className="flex items-center gap-3 text-xs text-text-muted truncate">
          <span className="truncate" title={session.cwd}>{session.cwd}</span>
          {session.profileId && (
            <span className="shrink-0">
              {t('monitor.worksets.sessions.profile', 'Profile')}：{session.profileId.slice(0, 8)}
            </span>
          )}
        </div>
      </div>
      <span className={`shrink-0 px-2 py-0.5 text-[10px] radius-sm border ${statusBadgeClass(session.status)}`}>
        {sessionStatusLabel}
      </span>
      <div className="flex items-center gap-1 shrink-0">
        <button
          type="button"
          data-testid="tab-relaunch-one"
          onClick={onRelaunch}
          title={t('monitor.worksets.actions.relaunchOne', '启动或重连此会话')}
          aria-label={t('monitor.worksets.actions.relaunchOne', '启动或重连此会话')}
          className="p-1.5 text-text-muted hover:text-accent hover:bg-surface-600 radius-sm transition-colors"
        >
          <Icon token="lucide:Play" decorative size={14} />
        </button>
        <button
          type="button"
          data-testid="tab-delete-record"
          onClick={onDelete}
          title={t('monitor.worksets.actions.deleteSession', '删除会话记录')}
          aria-label={t('monitor.worksets.actions.deleteSession', '删除会话记录')}
          className="p-1.5 text-text-muted hover:text-error hover:bg-surface-600 radius-sm transition-colors"
        >
          <Icon token="lucide:Trash2" decorative size={14} />
        </button>
      </div>
    </div>
  )
}
