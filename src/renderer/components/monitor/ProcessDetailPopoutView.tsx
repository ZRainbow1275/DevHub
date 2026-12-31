import { useCallback, useEffect, useState } from 'react'
import type { PopoutTarget } from '@shared/schemas/r8-runtime'
import type { ProcessInfo } from '@shared/types-extended'
import { useProcessHistory24h } from '../../hooks/useProcessHistory'
import { useSystemProcesses } from '../../hooks/useSystemProcesses'
import i18n from '../../i18n'
import { useProcessStore } from '../../stores/processStore'
import { processTargetFor } from '../../utils/processDetailNavigation'
import type { DetachableViewProps } from '../popout/detachable-registry'
import { ProcessDetailDrawer } from './ProcessDetailDrawer'

type ProcessTarget = Extract<PopoutTarget, { kind: 'process' }>

export function ProcessDetailPopoutView({ initialTarget, onContentReady, onRequestClose }: DetachableViewProps = {}) {
  const strictTarget = initialTarget?.targetIdentity?.kind === 'process'
    ? initialTarget.targetIdentity
    : null
  const pid = strictTarget?.pid ?? (initialTarget?.kind === 'pid'
    ? Number.parseInt(initialTarget.value, 10)
    : Number.NaN)
  const validPid = Number.isInteger(pid) && pid > 0 ? pid : null
  const {
    processes,
    loadInitialProcesses,
    getBasicInfo,
    getDeepDetail,
    probeAccess,
    getConnections,
    getEnvironment,
    getFullRelationship,
    getProcessHistory,
    getModules,
    relaunchAsAdmin,
    killProcess,
    killProcessTree,
    setProcessPriority,
    openFileLocation,
  } = useSystemProcesses(false) // App and PanelPopoutShell already own scanner updates.
  const { loadHistory: loadProcessHistory24h } = useProcessHistory24h()
  const [requestedTarget, setRequestedTarget] = useState<ProcessTarget | null>(strictTarget)
  const selectedProcessSnapshot = useProcessStore(state => (
    requestedTarget
    && state.selectedProcessTarget?.pid === requestedTarget.pid
    && state.selectedProcessTarget.processStartedAt === requestedTarget.processStartedAt
      ? state.selectedProcessSnapshot
      : null
  ))
  const currentPidProcess = processes.find(process => process.pid === validPid)
  const targetProcess = requestedTarget
    ? processes.find(process => process.pid === requestedTarget.pid && process.startTimeReal === requestedTarget.processStartedAt)
    : currentPidProcess
  const [trustedTargetProcess, setTrustedTargetProcess] = useState<ProcessInfo | null>(() => targetProcess ?? selectedProcessSnapshot ?? null)
  const displayedTargetProcess = targetProcess ?? trustedTargetProcess ?? selectedProcessSnapshot
  const [initialHydrated, setInitialHydrated] = useState(() => Boolean(displayedTargetProcess))

  useEffect(() => {
    if (!requestedTarget) {
      const target = processTargetFor(currentPidProcess)
      if (target) setRequestedTarget(target)
    }
    if (targetProcess) setTrustedTargetProcess(targetProcess)
    else if (selectedProcessSnapshot) setTrustedTargetProcess(selectedProcessSnapshot)
  }, [currentPidProcess, requestedTarget, selectedProcessSnapshot, targetProcess])

  useEffect(() => {
    if (displayedTargetProcess) {
      setInitialHydrated(true)
      return
    }
    let disposed = false
    const hydrate = requestedTarget
      ? getBasicInfo(requestedTarget.pid).then(process => {
        if (!disposed && process?.pid === requestedTarget.pid && process.startTimeReal === requestedTarget.processStartedAt) {
          setTrustedTargetProcess(process)
        }
      })
      : loadInitialProcesses()
    void hydrate
      .then(() => {
        if (!disposed) setInitialHydrated(true)
      })
      .catch(() => undefined)
    return () => { disposed = true }
  }, [displayedTargetProcess, getBasicInfo, loadInitialProcesses, requestedTarget])

  useEffect(() => {
    if (initialHydrated && validPid !== null && displayedTargetProcess) onContentReady?.()
  }, [displayedTargetProcess, initialHydrated, onContentReady, validPid])

  const closePopout = useCallback(() => onRequestClose?.(), [onRequestClose])

  if (validPid === null) {
    return <div className="h-full bg-surface-950" />
  }

  if (!requestedTarget || !displayedTargetProcess) {
    return (
      <div
        className="flex h-full min-h-[14rem] items-center justify-center bg-surface-950 px-5 text-center text-sm text-text-muted"
        data-testid="process-detail-identity-pending"
      >
        {String(i18n.t('popout.identityRequired'))}
      </div>
    )
  }

  return (
    <div data-testid="process-detail-popout-view" className="h-full min-h-0 bg-surface-950">
      <ProcessDetailDrawer
        embedded
        pid={validPid}
        target={requestedTarget}
        basicProcessInfo={displayedTargetProcess}
        onClose={closePopout}
        fetchDeepDetail={getDeepDetail}
        probeAccess={probeAccess}
        fetchConnections={getConnections}
        fetchEnvironment={getEnvironment}
        fetchRelationship={getFullRelationship}
        fetchHistory={getProcessHistory}
        fetchHistory24h={loadProcessHistory24h}
        fetchModules={getModules}
        onRelaunchAsAdmin={relaunchAsAdmin}
        onKillProcess={killProcess}
        onKillTree={killProcessTree}
        onSetPriority={setProcessPriority}
        onOpenFileLocation={openFileLocation}
      />
    </div>
  )
}
