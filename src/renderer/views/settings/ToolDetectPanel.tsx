import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ToolDetectResult, ToolDetectionState, ToolDetectStrategy } from '@shared/schemas/r8-runtime'
import { RefreshIcon, TerminalIcon } from '../../components/icons'
import { useT } from '../../hooks/useT'
import type { TranslationKey } from '../../i18n/keys'

// source: 0602/01-spec §5 — antigravity (agy) row added to the detection panel; existing order preserved.
const TOOL_ORDER: ToolDetectResult['tool'][] = ['codex', 'claude', 'gemini', 'antigravity', 'cursor', 'copilot']
type ToolName = ToolDetectResult['tool']

const STRATEGY_LABEL_KEYS: Record<ToolDetectStrategy, TranslationKey> = {
  path: 'settings.toolDetect.strategies.path',
  'path-env': 'settings.toolDetect.strategies.pathEnv',
  where: 'settings.toolDetect.strategies.where',
  'known-path': 'settings.toolDetect.strategies.knownPath',
  'user-override': 'settings.toolDetect.strategies.userOverride',
  'module-list': 'settings.toolDetect.strategies.moduleList',
  'not-found': 'settings.toolDetect.strategies.notFound'
}

function emptyTool(tool: ToolDetectResult['tool']): ToolDetectResult {
  const checkedAt = Date.now()
  return {
    tool,
    found: false,
    version: null,
    path: null,
    detectStrategy: 'not-found',
    recommendedParser: null,
    capabilities: [],
    errors: [],
    error: null,
    checkedAt,
    detectedAt: checkedAt
  }
}

function formatTime(ts: number | null, fallback: string): string {
  if (!ts) return fallback
  return new Date(ts).toLocaleTimeString()
}

export function ToolDetectPanel() {
  const { t } = useT()
  const [state, setState] = useState<ToolDetectionState | null>(null)
  const [scanning, setScanning] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pathDrafts, setPathDrafts] = useState<Partial<Record<ToolName, string>>>({})
  const [savingTool, setSavingTool] = useState<ToolName | null>(null)
  const [overrideMessages, setOverrideMessages] = useState<Partial<Record<ToolName, string>>>({})
  const disabled = error?.includes('E_FEATURE_DISABLED:R8.C.cli.detect') ?? false

  const rows = useMemo(() => {
    const byTool = new Map((state?.results ?? []).map(result => [result.tool, result]))
    return TOOL_ORDER.map(tool => byTool.get(tool) ?? emptyTool(tool))
  }, [state])

  const scan = useCallback(async (force: boolean) => {
    setScanning(true)
    try {
      const next = await window.devhub.r8.cli.detectAll({ force })
      setState(next)
      setError(null)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setScanning(false)
    }
  }, [])

  const setDraftForTool = (tool: ToolName, path: string) => {
    setPathDrafts(prev => ({ ...prev, [tool]: path }))
  }

  const setMessageForTool = (tool: ToolName, message: string) => {
    setOverrideMessages(prev => ({ ...prev, [tool]: message }))
  }

  const saveOverride = async (tool: ToolName) => {
    const path = (pathDrafts[tool] ?? '').trim()
    if (!path) {
      setMessageForTool(tool, t('settings.toolDetect.pathRequired'))
      return
    }

    setSavingTool(tool)
    try {
      const saved = await window.devhub.r8.cli.setToolOverride(tool, path, 'settings-panel')
      setMessageForTool(tool, t('settings.toolDetect.savedPath').replace('{{path}}', saved.path))
      const next = await window.devhub.r8.cli.detectAll({ force: true })
      setState(next)
      setError(null)
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason)
      if (message.includes('E_FEATURE_DISABLED:R8.C.cli.detect')) setError(message)
      else setMessageForTool(tool, message)
    } finally {
      setSavingTool(null)
    }
  }

  const clearOverride = async (tool: ToolName) => {
    setSavingTool(tool)
    try {
      const cleared = await window.devhub.r8.cli.clearToolOverride(tool, 'settings-panel')
      setDraftForTool(tool, '')
      setMessageForTool(tool, cleared.cleared
        ? t('settings.toolDetect.clearedPath')
        : t('settings.toolDetect.noOverride'))
      const next = await window.devhub.r8.cli.detectAll({ force: true })
      setState(next)
      setError(null)
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason)
      if (message.includes('E_FEATURE_DISABLED:R8.C.cli.detect')) setError(message)
      else setMessageForTool(tool, message)
    } finally {
      setSavingTool(null)
    }
  }

  useEffect(() => {
    void scan(false)
    return window.devhub.r8.cli.onDetectionEvent?.(next => {
      setState(next)
      setError(null)
    })
  }, [scan])

  useEffect(() => {
    setPathDrafts(prev => {
      let changed = false
      const next = { ...prev }
      for (const result of rows) {
        if (next[result.tool] === undefined) {
          next[result.tool] = result.path ?? ''
          changed = true
        }
      }
      return changed ? next : prev
    })
  }, [rows])

  return (
    <div className="space-y-3 rounded-lg border border-surface-700 bg-surface-900/70 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <TerminalIcon size={16} className="text-accent" />
          <div>
            <div className="text-sm font-semibold text-text-primary">{t('settings.toolDetect.title')}</div>
            <div className="text-xs text-text-muted">
              {state
                ? t('settings.toolDetect.lastScan')
                    .replace('{{time}}', formatTime(state.lastFullScanAt, t('settings.toolDetect.unavailable')))
                    .replace('{{duration}}', String(state.scanDurationMs))
                : t('settings.toolDetect.notScanned')}
            </div>
          </div>
        </div>
        <button
          type="button"
          className="btn-secondary flex items-center gap-2"
          disabled={scanning}
          onClick={() => { void scan(true) }}
        >
          <RefreshIcon size={14} />
          {scanning ? t('settings.toolDetect.scanning') : t('settings.toolDetect.rescan')}
        </button>
      </div>

      {error && <div role="status" className="rounded border border-warning/50 bg-warning/10 px-3 py-2 text-xs text-warning">{disabled ? t('settings.toolDetect.disabled') : error}</div>}

      {!disabled && <div className="grid gap-2">
        {rows.map(result => {
          const draft = pathDrafts[result.tool] ?? result.path ?? ''
          const saving = savingTool === result.tool
          return (
            <div key={result.tool} className="grid gap-2 rounded border border-surface-800 bg-surface-950 px-3 py-2 md:grid-cols-[96px_96px_1fr]">
              <div className="font-mono text-xs uppercase text-text-primary">{result.tool}</div>
              <div className={result.found ? 'text-xs font-semibold text-success' : 'text-xs text-text-muted'}>
                {result.found ? t('settings.toolDetect.available') : t('settings.toolDetect.notDetected')}
              </div>
              <div className="min-w-0 text-xs text-text-muted">
                <div className="truncate">
                  {result.version
                    ?? result.error
                    ?? result.errors[0]
                    ?? (state ? t('settings.toolDetect.noVersion') : t('settings.toolDetect.notScanned'))}
                </div>
                <div className="truncate">
                  {t('settings.toolDetect.details')
                    .replace('{{strategy}}', t(STRATEGY_LABEL_KEYS[result.detectStrategy]))
                    .replace('{{parser}}', result.recommendedParser ?? t('settings.toolDetect.unavailable'))
                    .replace('{{path}}', result.path ?? t('settings.toolDetect.unavailable'))}
                </div>
              </div>
              <div className="grid gap-1 md:col-span-3">
                <label className="text-[11px] font-medium text-text-muted" htmlFor={`tool-detect-path-${result.tool}`}>
                  {t('settings.toolDetect.overrideLabel')}
                </label>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <input
                    id={`tool-detect-path-${result.tool}`}
                    data-testid={`tool-detect-path-${result.tool}`}
                    className="input flex-1 font-mono text-xs"
                    value={draft}
                    placeholder={t('settings.toolDetect.pathPlaceholder')}
                    onChange={event => setDraftForTool(result.tool, event.target.value)}
                  />
                  <button
                    type="button"
                    data-testid={`tool-detect-save-${result.tool}`}
                    className="btn-secondary whitespace-nowrap"
                    disabled={saving || scanning}
                    onClick={() => { void saveOverride(result.tool) }}
                  >
                    {saving ? t('settings.toolDetect.saving') : t('settings.toolDetect.saveAndRescan')}
                  </button>
                  <button
                    type="button"
                    data-testid={`tool-detect-clear-${result.tool}`}
                    className="btn-secondary whitespace-nowrap"
                    disabled={saving || scanning}
                    onClick={() => { void clearOverride(result.tool) }}
                  >
                    {t('settings.toolDetect.clearOverride')}
                  </button>
                </div>
                {overrideMessages[result.tool] && (
                  <div data-testid={`tool-detect-message-${result.tool}`} className="text-[11px] text-text-muted">
                    {overrideMessages[result.tool]}
                  </div>
                )}
              </div>
            </div>
          )
        })}
      </div>}
    </div>
  )
}
