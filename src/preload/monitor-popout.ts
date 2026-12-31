import { contextBridge, ipcRenderer } from 'electron'
import type {
  MonitorPopout,
  MonitorPopoutLayout,
  MonitorPopoutSnapshotStream,
  MonitorSnapshot,
  MonitorTool,
  PopoutBridgeMessage
} from '@shared/schemas/r8-runtime'

const monitorPopoutApi = {
  snapshot: (): Promise<MonitorSnapshot> => ipcRenderer.invoke('monitor:snapshot'),
  focusInstance: (tool: MonitorTool, instanceId: string) => ipcRenderer.invoke('monitor:focus-instance', { tool, instanceId }),
  closePopout: (popoutId: string) => ipcRenderer.invoke('monitor:popout-close', { popoutId }),
  listPopouts: (): Promise<MonitorPopout[]> => ipcRenderer.invoke('monitor:popout-list'),
  returnPopoutToMain: (popoutId: string) => ipcRenderer.invoke('monitor:popout-return-to-main', { popoutId }),
  setPopoutLayout: (popoutId: string, layout: MonitorPopoutLayout): Promise<{ success: boolean; popoutId: string; layout: MonitorPopoutLayout; popout: MonitorPopout; updatedAt: number }> =>
    ipcRenderer.invoke('monitor:popout-set-layout', { popoutId, layout }),
  onPopoutSnapshotStream: (callback: (payload: MonitorPopoutSnapshotStream) => void) => {
    const handler = (_: unknown, payload: MonitorPopoutSnapshotStream) => callback(payload)
    ipcRenderer.on('monitor:popout-snapshot-stream', handler)
    return () => ipcRenderer.removeListener('monitor:popout-snapshot-stream', handler)
  }
}

contextBridge.exposeInMainWorld('devhub', {
  r8: {
    monitor: monitorPopoutApi,
    popout: {
      bridgeMessage: (message: PopoutBridgeMessage) => ipcRenderer.invoke('popout:bridge-message', message)
    }
  }
})
