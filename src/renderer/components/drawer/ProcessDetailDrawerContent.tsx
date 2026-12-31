import { lazy, useCallback, useEffect } from 'react'
import type { DrawerContentModuleProps } from './DrawerContentModules'
import { DetailDrawerFrame, DetailSelectionEmpty } from './DetailDrawerFrame'
import { useDrawerStore } from '../../stores/drawerStore'
import { useProcessStore } from '../../stores/processStore'

const ProcessViewDetailBody = lazy(() => import('../monitor/ProcessDetailPopoutView').then(module => ({ default: module.ProcessDetailPopoutView })))

export function ProcessDetailDrawerContent({ handoffState, onReady }: Pick<DrawerContentModuleProps, 'handoffState' | 'onReady'> = {}) {
  const selectedTarget = useProcessStore(state => state.selectedProcessTarget)
  const selectedProcess = useProcessStore(state => state.selectedProcessSnapshot)
  const selectionRevision = useProcessStore(state => state.selectionRevision)
  const handedSelection = handoffState?.kind === 'drawer' && handoffState.detailSelection?.target.kind === 'process'
    ? handoffState.detailSelection : undefined
  const handedTarget = handedSelection?.target.kind === 'process' ? handedSelection.target : undefined
  useEffect(() => {
    if (handedSelection?.target.kind === 'process') useProcessStore.getState().applySelectionSnapshot(handedSelection.target, handedSelection.selectionRevision)
  }, [handedSelection])
  const accepted = handedTarget && selectionRevision === handedSelection?.selectionRevision
    && selectedTarget?.pid === handedTarget.pid && selectedTarget.processStartedAt === handedTarget.processStartedAt
  const exactTarget = accepted ? handedTarget : selectedTarget
  const contentReady = useCallback(() => { if (!handedSelection || accepted) onReady?.() }, [accepted, handedSelection, onReady])
  const setOpen = useDrawerStore(state => state.setOpen)
  const closeRightDetail = useCallback(() => {
    void setOpen('right', false).catch(() => undefined)
  }, [setOpen])

  return (
    <DetailDrawerFrame contentId="monitor.process-detail">
      {exactTarget && (selectedProcess || accepted) ? (
        <ProcessViewDetailBody
          key={`${exactTarget.pid}:${exactTarget.processStartedAt}`}
          initialTarget={{
            kind: 'pid',
            value: String(exactTarget.pid),
            targetIdentity: exactTarget
          }}
          onRequestClose={closeRightDetail}
          onContentReady={contentReady}
        />
      ) : (
        <DetailSelectionEmpty testId="process-detail-drawer-empty" />
      )}
    </DetailDrawerFrame>
  )
}
