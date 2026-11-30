import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('api', {
  prepareImport: () => ipcRenderer.invoke('songs:prepare-import'),
  cancelImport: () => ipcRenderer.invoke('songs:cancel-import'),
  prepareYouTubeImport: (url: string) => ipcRenderer.invoke('songs:prepare-youtube-import', url),
  separateStems: (audio: { left: Float32Array; right: Float32Array; sampleRate: number }) =>
    ipcRenderer.invoke('songs:separate-native', audio),
  takeStem: (jobId: string, name: string) => ipcRenderer.invoke('stems:take', jobId, name),
  discardStems: (jobId: string) => ipcRenderer.invoke('stems:discard', jobId),
  exportMix: (songName: string, mp3: Uint8Array) => ipcRenderer.invoke('mix:export', { songName, mp3 }),
  exportStems: (songName: string, stems: Array<{ name: string; data: Uint8Array }>) => ipcRenderer.invoke('stems:export', { songName, stems }),
  readFileBuffer: (filePath: string) => ipcRenderer.invoke('files:read-buffer', filePath),
  stageFileBuffer: (fileName: string, bytes: Uint8Array) => ipcRenderer.invoke('files:stage-buffer', fileName, bytes),
  driveStatus: () => ipcRenderer.invoke('drive:status'),
  driveConnect: () => ipcRenderer.invoke('drive:connect'),
  driveDisconnect: () => ipcRenderer.invoke('drive:disconnect'),
  driveList: () => ipcRenderer.invoke('drive:list'),
  driveUpload: (request: { name: string; mimeType: string; bytes: Uint8Array; fileId?: string }) =>
    ipcRenderer.invoke('drive:upload', request),
  driveDownload: (fileId: string) => ipcRenderer.invoke('drive:download', fileId),
  driveDelete: (fileId: string) => ipcRenderer.invoke('drive:delete', fileId),
  getWindowButtonLayout: () => ipcRenderer.invoke('window:button-layout'),
  minimizeWindow: () => ipcRenderer.invoke('window:minimize'),
  toggleWindowMaximize: () => ipcRenderer.invoke('window:toggle-maximize'),
  closeWindow: () => ipcRenderer.invoke('window:close'),
  checkForUpdates: () => ipcRenderer.invoke('updater:check'),
  downloadUpdate: () => ipcRenderer.invoke('updater:download'),
  openReleasesPage: () => ipcRenderer.invoke('updater:open-releases'),
  onImportProgress: (listener: (progress: { progress: number; currentSegment: number; totalSegments: number }) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, progress: { progress: number; currentSegment: number; totalSegments: number }) => listener(progress)
    ipcRenderer.on('songs:import-progress', handler)
    return () => ipcRenderer.removeListener('songs:import-progress', handler)
  },
  onImportStage: (listener: (stage: string) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, stage: string) => listener(stage)
    ipcRenderer.on('songs:import-stage', handler)
    return () => ipcRenderer.removeListener('songs:import-stage', handler)
  },
  onUpdaterState: (listener: (state: { status: string; version?: string; message?: string }) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, state: { status: string; version?: string; message?: string }) => listener(state)
    ipcRenderer.on('updater:state', handler)
    return () => ipcRenderer.removeListener('updater:state', handler)
  },
  getSystemRam: () => ipcRenderer.invoke('system:ram'),
  getStorageEstimate: () => ipcRenderer.invoke('system:storage-estimate'),
})
