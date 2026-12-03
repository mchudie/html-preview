import { contextBridge, ipcRenderer } from 'electron'
import { channels, type PreviewBridge } from '../shared/contracts'

function listen<T>(channel: string, callback: (value: T) => void): () => void {
  const handler = (_event: Electron.IpcRendererEvent, value: T): void => callback(value)
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.removeListener(channel, handler)
}

const bridge: PreviewBridge = {
  preview: (input) => ipcRenderer.invoke(channels.preview, input),
  stop: () => ipcRenderer.send(channels.stop),
  setLayout: (layout) => ipcRenderer.send(channels.layout, layout),
  setDirty: (dirty) => ipcRenderer.send(channels.dirty, dirty),
  setDevTools: (open) => ipcRenderer.invoke(channels.devtools, open),
  openFile: () => ipcRenderer.invoke(channels.openFile),
  saveFile: (input) => ipcRenderer.invoke(channels.saveFile, input),
  onStatus: (callback) => listen(channels.status, callback),
  onCommand: (callback) => listen(channels.command, callback),
  onDevToolsChanged: (callback) => listen(channels.devtoolsChanged, callback)
}

contextBridge.exposeInMainWorld('htmlPreview', bridge)
