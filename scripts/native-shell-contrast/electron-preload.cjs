const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('contrastAppearance', {
  request: command => ipcRenderer.invoke('contrast:appearance', command),
})
