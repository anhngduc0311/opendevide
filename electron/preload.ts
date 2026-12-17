import { contextBridge, ipcRenderer } from 'electron';

const ideApi = {
  window: {
    minimize: () => ipcRenderer.invoke('window:minimize'),
    maximize: () => ipcRenderer.invoke('window:maximize'),
    close: () => ipcRenderer.invoke('window:close'),
    isMaximized: (): Promise<boolean> => ipcRenderer.invoke('window:isMaximized'),
    onMaximizedChange: (cb: (isMaximized: boolean) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, val: boolean) => cb(val);
      ipcRenderer.on('window:maximized-changed', listener);
      return () => ipcRenderer.removeListener('window:maximized-changed', listener);
    },
  },
  dialog: {
    openFolder: (): Promise<string | null> => ipcRenderer.invoke('dialog:openFolder'),
    openFile: (): Promise<string | null> => ipcRenderer.invoke('dialog:openFile'),
    saveFile: (defaultPath?: string): Promise<string | null> => ipcRenderer.invoke('dialog:saveFile', defaultPath),
  },
  fs: {
    readDir: (dirPath: string) => ipcRenderer.invoke('fs:readDir', dirPath),
    listAllFiles: (rootPath: string) => ipcRenderer.invoke('fs:listAllFiles', rootPath),
    readFile: (filePath: string) => ipcRenderer.invoke('fs:readFile', filePath),
    writeFile: (filePath: string, content: string) => ipcRenderer.invoke('fs:writeFile', filePath, content),
    createFile: (filePath: string, content?: string) => ipcRenderer.invoke('fs:createFile', filePath, content),
    createFolder: (dirPath: string) => ipcRenderer.invoke('fs:createFolder', dirPath),
    rename: (oldPath: string, newPath: string) => ipcRenderer.invoke('fs:rename', oldPath, newPath),
    delete: (targetPath: string) => ipcRenderer.invoke('fs:delete', targetPath),
    revealInExplorer: (targetPath: string) => ipcRenderer.invoke('fs:revealInExplorer', targetPath),
    search: (rootPath: string, options: unknown) => ipcRenderer.invoke('fs:search', rootPath, options),
    replace: (rootPath: string, options: unknown) => ipcRenderer.invoke('fs:replace', rootPath, options),
    watch: (rootPath: string) => ipcRenderer.invoke('fs:watch', rootPath),
    unwatch: () => ipcRenderer.invoke('fs:unwatch'),
    onWorkspaceChanged: (cb: (payload: { rootPath: string; changedPath?: string }) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, payload: { rootPath: string; changedPath?: string }) => cb(payload);
      ipcRenderer.on('fs:workspace-changed', listener);
      return () => ipcRenderer.removeListener('fs:workspace-changed', listener);
    },
  },
  git: {
    status: (cwd: string) => ipcRenderer.invoke('git:status', cwd),
    diff: (cwd: string, relativePath: string, staged?: boolean) => ipcRenderer.invoke('git:diff', cwd, relativePath, staged),
    stage: (cwd: string, relativePath: string) => ipcRenderer.invoke('git:stage', cwd, relativePath),
    stageAll: (cwd: string) => ipcRenderer.invoke('git:stageAll', cwd),
    unstage: (cwd: string, relativePath: string) => ipcRenderer.invoke('git:unstage', cwd, relativePath),
    discard: (cwd: string, relativePath: string, untracked: boolean) =>
      ipcRenderer.invoke('git:discard', cwd, relativePath, untracked),
    commit: (cwd: string, message: string) => ipcRenderer.invoke('git:commit', cwd, message),
    init: (cwd: string) => ipcRenderer.invoke('git:init', cwd),
  },
  terminal: {
    create: (options: { id: string; cwd?: string; cols?: number; rows?: number; profile?: string }) =>
      ipcRenderer.invoke('terminal:create', options),
    write: (id: string, data: string) => ipcRenderer.send('terminal:write', { id, data }),
    resize: (id: string, cols: number, rows: number) => ipcRenderer.send('terminal:resize', { id, cols, rows }),
    kill: (id: string) => ipcRenderer.invoke('terminal:kill', id),
    onData: (cb: (payload: { id: string; data: string }) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, payload: { id: string; data: string }) => cb(payload);
      ipcRenderer.on('terminal:data', listener);
      return () => ipcRenderer.removeListener('terminal:data', listener);
    },
    onExit: (cb: (payload: { id: string; exitCode: number }) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, payload: { id: string; exitCode: number }) => cb(payload);
      ipcRenderer.on('terminal:exit', listener);
      return () => ipcRenderer.removeListener('terminal:exit', listener);
    },
  },
  config: {
    loadSettings: () => ipcRenderer.invoke('config:loadSettings'),
    saveSettings: (partial: Record<string, unknown>) => ipcRenderer.invoke('config:saveSettings', partial),
    addRecentWorkspace: (workspacePath: string) => ipcRenderer.invoke('config:addRecentWorkspace', workspacePath),
    loadOpenCode: () => ipcRenderer.invoke('config:loadOpenCode'),
    saveOpenCode: (config: unknown) => ipcRenderer.invoke('config:saveOpenCode', config),
    loadChats: () => ipcRenderer.invoke('config:loadChats'),
    saveChats: (chats: unknown[]) => ipcRenderer.invoke('config:saveChats', chats),
  },
  ai: {
    runChat: (request: unknown) => ipcRenderer.invoke('ai:runChat', request),
    cancelRun: (runId: string) => ipcRenderer.invoke('ai:cancelRun', runId),
    approveTool: (toolCallId: string, approved: boolean) => ipcRenderer.invoke('ai:approveTool', toolCallId, approved),
    inlineEdit: (params: unknown) => ipcRenderer.invoke('ai:inlineEdit', params),
    testConnection: (baseURL?: string, apiKey?: string, providerId?: string) =>
      ipcRenderer.invoke('ai:testConnection', baseURL, apiKey, providerId),
    revertChange: (change: unknown) => ipcRenderer.invoke('ai:revertChange', change),
    onEvent: (cb: (event: Record<string, unknown>) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, event: Record<string, unknown>) => cb(event);
      ipcRenderer.on('ai:event', listener);
      return () => ipcRenderer.removeListener('ai:event', listener);
    },
  },
  app: {
    getPlatform: () => process.platform,
    openExternal: (url: string) => ipcRenderer.invoke('app:openExternal', url),
  },
};

contextBridge.exposeInMainWorld('ide', ideApi);

export type IdeBridgeApi = typeof ideApi;
