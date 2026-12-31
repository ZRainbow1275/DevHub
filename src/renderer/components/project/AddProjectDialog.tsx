import React, { useCallback, useEffect, useMemo, useState } from 'react'
import {
  AlertIcon,
  ChevronLeftIcon,
  ClockIcon,
  CloseIcon,
  FolderIcon,
  GitBranchIcon,
  LightningIcon,
  PackageIcon,
  RefreshIcon,
  ScanIcon,
  SearchIcon,
  StopIcon,
} from '../icons'
import { LoadingSpinner } from '../ui/LoadingSpinner'
import { ProjectTypeBadge } from './ProjectTypeBadge'
import type {
  ProjectScanError,
  ProjectScanProgress,
  ProjectScanReport,
  ProjectScanResult,
  ProjectScanSource,
  ProjectScanStartRequest,
} from '@shared/types'
import { useT } from '../../hooks/useT'

interface AddProjectDialogProps {
  isOpen: boolean
  onClose: () => void
  onAdd: (path: string) => Promise<void>
}

const isElectron = typeof window !== 'undefined' && window.devhub !== undefined

function isRunning(progress: ProjectScanProgress | null): boolean {
  return progress?.status === 'running'
}

export function AddProjectDialog({ isOpen, onClose, onAdd }: AddProjectDialogProps) {
  const { t, locale } = useT()
  const [path, setPath] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [isLoading, setIsLoading] = useState(false)
  const [isDragging, setIsDragging] = useState(false)
  const [scanResults, setScanResults] = useState<ProjectScanResult[]>([])
  const [scanErrors, setScanErrors] = useState<ProjectScanError[]>([])
  const [progress, setProgress] = useState<ProjectScanProgress | null>(null)
  const [showScanResults, setShowScanResults] = useState(false)
  const [resultQuery, setResultQuery] = useState('')
  const scanning = isRunning(progress)

  const filteredResults = useMemo(() => {
    const query = resultQuery.trim().toLowerCase()
    if (!query) return scanResults
    return scanResults.filter((result) => [
      result.name,
      result.path,
      ...(result.projectTypes ?? [result.projectType]),
      ...(result.sources ?? []),
      result.git?.branch ?? '',
    ].some((value) => value.toLowerCase().includes(query)))
  }, [resultQuery, scanResults])

  const lastScanLabel = useMemo(() => {
    if (!progress?.lastScanAt) return t('project.assetCenter.neverScanned')
    return new Intl.DateTimeFormat(locale === 'zh-CN' ? 'zh-CN' : 'en-US', {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(progress.lastScanAt)
  }, [locale, progress?.lastScanAt, t])

  const sourceLabel = useCallback((source: ProjectScanSource | null): string => {
    if (!source) return t('project.assetCenter.sourcePreparing')
    const keys: Record<ProjectScanSource, Parameters<typeof t>[0]> = {
      'configured-root': 'project.assetCenter.sourceConfigured',
      'common-location': 'project.assetCenter.sourceCommon',
      'vscode-recent': 'project.assetCenter.sourceVscode',
      'pnpm-link': 'project.assetCenter.sourcePnpm',
      'npm-link': 'project.assetCenter.sourceNpm',
      manual: 'project.assetCenter.sourceManual',
    }
    return t(keys[source])
  }, [t])

  const statusLabel = useMemo(() => {
    const status = progress?.status ?? 'idle'
    return t({
      idle: 'project.assetCenter.statusIdle',
      running: 'project.assetCenter.statusRunning',
      completed: 'project.assetCenter.statusCompleted',
      cancelled: 'project.assetCenter.statusCancelled',
      'timed-out': 'project.assetCenter.statusTimedOut',
      failed: 'project.assetCenter.statusFailed',
    }[status] as Parameters<typeof t>[0])
  }, [progress?.status, t])
  const currentSourceLabel = scanning
    ? sourceLabel(progress?.currentSource ?? null)
    : t('project.assetCenter.sourceAll')

  const handleFinished = useCallback((report: ProjectScanReport) => {
    setProgress(report.progress)
    setScanResults(report.results)
    setScanErrors(report.errors)
    setShowScanResults(true)
    if (report.results.length === 0 && report.progress.status === 'completed') {
      setError(t('project.assetCenter.noProjects'))
    }
  }, [t])

  useEffect(() => {
    if (!isOpen || !isElectron) return
    const stopProgress = window.devhub.projects.onScanProgress((next) => {
      setProgress(next)
      setShowScanResults(true)
    })
    const stopFinished = window.devhub.projects.onScanFinished(handleFinished)
    void window.devhub.projects.getScanStatus().then((status) => {
      setProgress(status)
      if (status.status === 'running') setShowScanResults(true)
    }).catch(() => setError(t('project.assetCenter.statusUnavailable')))
    return () => {
      stopProgress()
      stopFinished()
    }
  }, [handleFinished, isOpen, t])

  const beginScan = useCallback(async (request: ProjectScanStartRequest) => {
    if (!isElectron) return
    setError(null)
    setScanErrors([])
    setScanResults([])
    setResultQuery('')
    setShowScanResults(true)
    try {
      const started = await window.devhub.projects.startScan(request)
      setProgress((current) => ({
        jobId: started.jobId,
        status: 'running',
        startedAt: started.startedAt,
        updatedAt: started.startedAt,
        completedAt: null,
        lastScanAt: current?.lastScanAt ?? null,
        currentSource: null,
        currentPath: null,
        scannedDirectories: 0,
        discoveredProjects: 0,
        errorCount: 0,
        elapsedMs: 0,
        timeoutMs: 45_000,
      }))
    } catch {
      setError(t('project.assetCenter.startFailed'))
      setProgress((current) => current ? { ...current, status: 'failed' } : current)
    }
  }, [t])

  const handleBrowse = async () => {
    if (!isElectron) return
    const selectedPath = await window.devhub.dialog.openDirectory()
    if (selectedPath) {
      setPath(selectedPath)
      setError(null)
    }
  }

  const handleScanDirectory = async () => {
    if (!isElectron) return
    const selectedPath = await window.devhub.dialog.openDirectory()
    if (selectedPath) await beginScan({ mode: 'directory', rootPath: selectedPath })
  }

  const handleCancelScan = async () => {
    if (!progress?.jobId) return
    try {
      await window.devhub.projects.cancelScan(progress.jobId)
    } catch {
      setError(t('project.assetCenter.cancelFailed'))
    }
  }

  const handleSelectScanResult = async (result: ProjectScanResult) => {
    setIsLoading(true)
    setError(null)
    try {
      await onAdd(result.path)
      setScanResults((previous) => previous.filter((entry) => entry.path !== result.path))
    } catch {
      setError(t('project.assetCenter.addFailed'))
    } finally {
      setIsLoading(false)
    }
  }

  const handleSubmit = async () => {
    if (!path.trim()) {
      setError(t('project.assetCenter.pathRequired'))
      return
    }
    setIsLoading(true)
    setError(null)
    try {
      await onAdd(path.trim())
      setPath('')
      onClose()
    } catch {
      setError(t('project.assetCenter.addFailed'))
    } finally {
      setIsLoading(false)
    }
  }

  const handleDrop = useCallback((event: React.DragEvent) => {
    event.preventDefault()
    setIsDragging(false)
    const item = event.dataTransfer.items[0]
    if (item?.kind !== 'file') return
    const file = item.getAsFile()
    const filePath = file && 'path' in file ? (file as { path: string }).path : undefined
    if (filePath) {
      setPath(filePath)
      setError(null)
    }
  }, [])

  const handleClose = useCallback(() => {
    if (progress?.jobId && scanning) void window.devhub.projects.cancelScan(progress.jobId)
    setShowScanResults(false)
    setScanResults([])
    setScanErrors([])
    setResultQuery('')
    setPath('')
    setError(null)
    setIsLoading(false)
    setIsDragging(false)
    onClose()
  }, [onClose, progress?.jobId, scanning])

  useEffect(() => {
    if (!isOpen) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') handleClose()
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [handleClose, isOpen])

  if (!isOpen) return null

  return (
    <div className="fixed inset-0 bg-black/70 flex items-center justify-center z-50 animate-fade-in">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="add-project-dialog-title"
        className="bg-surface-900 border-2 border-surface-600 w-full max-w-4xl mx-4 shadow-elevated max-h-[88vh] flex flex-col relative overflow-hidden radius-md"
      >
        <div className="absolute inset-0 deco-diagonal opacity-10 pointer-events-none radius-md" />
        <div className="flex items-center justify-between px-6 py-4 border-b-2 border-surface-700 relative z-10">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 bg-accent/20 flex items-center justify-center border-l-3 border-accent radius-sm">
              <PackageIcon size={20} className="text-accent" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 id="add-project-dialog-title" className="text-gold font-bold uppercase tracking-wider text-sm">
                  {t('project.assetCenter.title')}
                </h2>
                <span className="px-2 py-0.5 text-[10px] uppercase tracking-[0.16em] bg-success/10 text-success border border-success/30 radius-sm">
                  {t('project.assetCenter.localBadge')}
                </span>
              </div>
              <p className="text-xs text-text-muted truncate">{t('project.assetCenter.subtitle')}</p>
            </div>
          </div>
          <button onClick={handleClose} className="btn-icon-sm text-text-muted hover:text-text-primary" aria-label={t('common.close')}>
            <CloseIcon size={20} />
          </button>
        </div>

        <div className="p-6 overflow-y-auto flex-1 relative z-10">
          {!showScanResults ? (
            <div className="grid gap-5 lg:grid-cols-[minmax(0,1.1fr)_minmax(280px,0.9fr)]">
              <section className="border-2 border-surface-700 bg-surface-850/70 p-5 relative overflow-hidden radius-md">
                <div className="absolute top-0 left-0 h-1 w-24 bg-accent" />
                <div className="flex items-start gap-3 mb-4">
                  <LightningIcon size={22} className="text-gold mt-0.5" />
                  <div>
                    <h3 className="text-text-primary font-semibold">{t('project.assetCenter.discoveryTitle')}</h3>
                    <p className="text-xs text-text-muted mt-1">{t('project.assetCenter.discoveryDescription')}</p>
                  </div>
                </div>
                <button
                  onClick={() => void beginScan({ mode: 'smart' })}
                  className="w-full flex items-center justify-center gap-2 px-4 py-3 bg-accent text-white font-medium hover:bg-accent-600 transition-colors border-l-3 border-gold radius-sm"
                >
                  <ScanIcon size={18} />
                  {t('project.assetCenter.smartScan')}
                </button>
                <div className="grid grid-cols-2 gap-2 mt-2">
                  <button
                    onClick={() => void beginScan({ mode: 'common' })}
                    className="flex items-center justify-center gap-2 px-3 py-2.5 bg-surface-800 text-text-secondary hover:bg-surface-700 border border-surface-650 radius-sm"
                  >
                    <SearchIcon size={16} />
                    {t('project.assetCenter.commonScan')}
                  </button>
                  <button
                    onClick={() => void handleScanDirectory()}
                    className="flex items-center justify-center gap-2 px-3 py-2.5 bg-surface-800 text-text-secondary hover:bg-surface-700 border border-surface-650 radius-sm"
                  >
                    <FolderIcon size={16} />
                    {t('project.assetCenter.directoryScan')}
                  </button>
                </div>
                <div className="mt-4 flex items-center gap-2 text-xs text-text-muted">
                  <ClockIcon size={14} />
                  <span>{t('project.assetCenter.lastScan')}</span>
                  <span className="text-text-secondary">{lastScanLabel}</span>
                </div>
              </section>

              <section
                onDrop={handleDrop}
                onDragOver={(event) => { event.preventDefault(); setIsDragging(true) }}
                onDragLeave={() => setIsDragging(false)}
                className={`border-2 border-dashed p-5 transition-all ${isDragging ? 'border-accent bg-accent/10' : 'border-surface-600 bg-surface-850/50'} radius-md`}
              >
                <div className="flex items-start gap-3 mb-4">
                  <FolderIcon size={22} className={isDragging ? 'text-accent' : 'text-text-muted'} />
                  <div>
                    <h3 className="text-text-primary font-semibold">{t('project.assetCenter.manualTitle')}</h3>
                    <p className="text-xs text-text-muted mt-1">{t('project.assetCenter.manualDescription')}</p>
                  </div>
                </div>
                <input
                  type="text"
                  value={path}
                  onChange={(event) => { setPath(event.target.value); setError(null) }}
                  placeholder={t('project.assetCenter.pathPlaceholder')}
                  className="w-full px-4 py-2.5 bg-surface-800 border-2 border-surface-600 text-text-primary placeholder-text-muted focus:outline-none focus:border-accent radius-sm"
                />
                <div className="grid grid-cols-2 gap-2 mt-2">
                  <button onClick={() => void handleBrowse()} className="px-4 py-2.5 bg-surface-800 text-text-secondary hover:bg-surface-700 radius-sm">
                    {t('common.browse')}
                  </button>
                  <button
                    onClick={() => void handleSubmit()}
                    disabled={isLoading}
                    className="px-4 py-2.5 bg-gold text-surface-950 font-semibold hover:brightness-110 disabled:opacity-50 radius-sm"
                  >
                    {isLoading ? t('project.assetCenter.adding') : t('project.assetCenter.addProject')}
                  </button>
                </div>
              </section>
            </div>
          ) : (
            <div className="space-y-4">
              <section className="border-2 border-surface-700 bg-surface-850/80 relative overflow-hidden radius-md">
                <div className={`h-1 ${scanning ? 'bg-accent animate-pulse' : progress?.status === 'completed' ? 'bg-success' : 'bg-gold'}`} />
                <div className="p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        {scanning ? <LoadingSpinner size="sm" /> : <ScanIcon size={17} className="text-accent" />}
                        <h3 className="font-semibold text-text-primary">{statusLabel}</h3>
                      </div>
                      <p className="mt-1 text-xs text-text-muted truncate max-w-2xl">
                        {currentSourceLabel}
                        {progress?.currentPath ? ` · ${progress.currentPath}` : ''}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      {scanning && (
                        <button onClick={() => void handleCancelScan()} className="flex items-center gap-2 px-3 py-2 text-sm bg-error/10 text-error border border-error/30 hover:bg-error/20 radius-sm">
                          <StopIcon size={15} />
                          {t('project.assetCenter.cancelScan')}
                        </button>
                      )}
                      {!scanning && (
                        <button onClick={() => void beginScan({ mode: 'smart' })} className="flex items-center gap-2 px-3 py-2 text-sm bg-accent/10 text-accent border border-accent/30 hover:bg-accent/20 radius-sm">
                          <RefreshIcon size={15} />
                          {t('project.assetCenter.scanAgain')}
                        </button>
                      )}
                      <button onClick={() => setShowScanResults(false)} className="flex items-center gap-1 px-3 py-2 text-sm text-text-secondary hover:bg-surface-800 radius-sm">
                        <ChevronLeftIcon size={15} />
                        {t('common.back')}
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 md:grid-cols-4 gap-2 mt-4">
                    <Metric label={t('project.assetCenter.scannedDirectories')} value={progress?.scannedDirectories ?? 0} />
                    <Metric label={t('project.assetCenter.discoveredProjects')} value={progress?.discoveredProjects ?? scanResults.length} />
                    <Metric label={t('project.assetCenter.source')} value={currentSourceLabel} />
                    <Metric label={t('project.assetCenter.errors')} value={progress?.errorCount ?? scanErrors.length} warning={(progress?.errorCount ?? 0) > 0} />
                  </div>
                  <div className="mt-3 flex items-center gap-2 text-[11px] text-text-muted">
                    <ClockIcon size={13} />
                    <span>{t('project.assetCenter.lastScan')}</span>
                    <span className="text-text-secondary">{lastScanLabel}</span>
                  </div>
                </div>
              </section>

              {scanErrors.length > 0 && (
                <section className="border border-gold/30 bg-gold/5 p-3 radius-sm">
                  <div className="flex items-center gap-2 text-sm text-gold mb-2">
                    <AlertIcon size={15} />
                    {t('project.assetCenter.partialErrors')}
                  </div>
                  <div className="space-y-1 text-xs text-text-muted">
                    {scanErrors.slice(0, 3).map((entry, index) => (
                      <p key={`${entry.path ?? 'scan'}-${index}`} className="truncate">
                        {entry.path ?? t('project.assetCenter.scanEngine')} · {entry.message === 'scan-root-unavailable' ? t('project.assetCenter.rootUnavailable') : t('project.assetCenter.pathSkipped')}
                      </p>
                    ))}
                  </div>
                </section>
              )}

              {scanResults.length > 0 && !scanning && (
                <div className="flex items-center gap-3">
                  <label className="relative flex-1">
                    <SearchIcon size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-text-muted pointer-events-none" />
                    <input
                      type="search"
                      value={resultQuery}
                      onChange={(event) => setResultQuery(event.target.value)}
                      placeholder={t('project.assetCenter.filterPlaceholder')}
                      className="w-full pl-9 pr-3 py-2.5 bg-surface-850 border border-surface-650 text-sm text-text-primary placeholder-text-muted focus:outline-none focus:border-accent radius-sm"
                    />
                  </label>
                  <span className="text-xs text-text-muted tabular-nums">{filteredResults.length} / {scanResults.length}</span>
                </div>
              )}

              {scanning && scanResults.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-12 text-center">
                  <LoadingSpinner size="md" className="mb-4" />
                  <p className="text-text-secondary">{t('project.assetCenter.scanning')}</p>
                  <p className="text-xs text-text-muted mt-1">{t('project.assetCenter.scanningDescription')}</p>
                </div>
              ) : filteredResults.length > 0 ? (
                <div className="grid gap-3 md:grid-cols-2 max-h-[430px] overflow-y-auto pr-1">
                  {filteredResults.map((result) => (
                    <ProjectAssetCard
                      key={result.path}
                      result={result}
                      disabled={isLoading}
                      onAdd={() => void handleSelectScanResult(result)}
                      sourceLabel={sourceLabel}
                    />
                  ))}
                </div>
              ) : !scanning ? (
                <div className="py-10 text-center border border-dashed border-surface-700 radius-md">
                  <SearchIcon size={28} className="mx-auto text-text-muted mb-3" />
                  <p className="text-text-secondary">
                    {scanResults.length > 0 ? t('project.assetCenter.noMatches') : t('project.assetCenter.noProjects')}
                  </p>
                </div>
              ) : null}
            </div>
          )}

          {error && (
            <div className="mt-4 flex items-center gap-2 p-3 bg-error/10 border-l-3 border-error text-error text-sm radius-sm">
              <AlertIcon size={16} />
              {error}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

function Metric({ label, value, warning = false }: { label: string; value: React.ReactNode; warning?: boolean }) {
  return (
    <div className="min-w-0 border border-surface-700 bg-surface-900/70 px-3 py-2 radius-sm">
      <p className="text-[10px] uppercase tracking-[0.14em] text-text-muted truncate">{label}</p>
      <p className={`mt-1 text-sm font-semibold truncate ${warning ? 'text-gold' : 'text-text-primary'}`}>{value}</p>
    </div>
  )
}

function ProjectAssetCard({
  result,
  disabled,
  onAdd,
  sourceLabel,
}: {
  result: ProjectScanResult
  disabled: boolean
  onAdd: () => void
  sourceLabel: (source: ProjectScanSource | null) => string
}) {
  const { t } = useT()
  const types = result.projectTypes?.length ? result.projectTypes : [result.projectType]
  const sources = result.sources ?? []
  const dirtyFiles = result.git?.dirtyFiles
  return (
    <article className="relative overflow-hidden border-2 border-surface-700 bg-surface-850/80 p-4 hover:border-accent/60 transition-colors radius-md">
      <div className={`absolute top-0 left-0 h-full w-1 ${result.health === 'attention' ? 'bg-gold' : 'bg-success'}`} />
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h4 className="text-sm font-semibold text-text-primary truncate">{result.name}</h4>
          <p className="text-[11px] text-text-muted truncate font-mono mt-1">{result.path}</p>
        </div>
        <button
          onClick={onAdd}
          disabled={disabled}
          className="shrink-0 px-3 py-1.5 text-xs bg-accent text-white hover:bg-accent-600 disabled:opacity-50 radius-sm"
        >
          {t('project.assetCenter.add')}
        </button>
      </div>
      <div className="flex flex-wrap gap-1.5 mt-3">
        {types.map((type) => <ProjectTypeBadge key={type} type={type} />)}
        {result.parentProjectPath && (
          <span className="px-1.5 py-0.5 text-[10px] bg-gold/10 text-gold border border-gold/20 radius-sm">
            {t('project.assetCenter.nestedProject')}
          </span>
        )}
        {result.workspaceRoot && (
          <span className="px-1.5 py-0.5 text-[10px] bg-info/10 text-info border border-info/20 radius-sm">
            {t('project.assetCenter.workspace')}
          </span>
        )}
      </div>
      <div className="mt-3 grid grid-cols-2 gap-2 text-[11px]">
        <div className="min-w-0 flex items-center gap-1.5 text-text-muted">
          <GitBranchIcon size={13} />
          <span className="truncate">{result.git?.branch ?? t('project.assetCenter.noGit')}</span>
          {typeof dirtyFiles === 'number' && dirtyFiles > 0 && <span className="text-gold">+{dirtyFiles}</span>}
        </div>
        <div className="min-w-0 flex items-center gap-1.5 text-text-muted">
          <PackageIcon size={13} />
          <span className="truncate">{result.packageManager ?? types.join(' / ')}</span>
        </div>
      </div>
      {sources.length > 0 && (
        <p className="mt-3 text-[10px] text-text-muted truncate">
          {t('project.assetCenter.sources')} · {sources.map((source) => sourceLabel(source)).join(' + ')}
        </p>
      )}
      {(result.healthIssues?.length ?? 0) > 0 && (
        <p className="mt-2 text-[10px] text-gold">
          {result.healthIssues?.includes('missing-lockfile')
            ? t('project.assetCenter.missingLockfile')
            : t('project.assetCenter.gitUnavailable')}
        </p>
      )}
    </article>
  )
}
