import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import * as path from 'path';
import {
  addRecentWorkspace,
  loadChats,
  loadOpenCodeConfig,
  loadSettings,
  saveChats,
  saveOpenCodeConfig,
  saveSettings,
  OpenCodeConfig,
  IdeSettings,
} from './services/configService';
import {
  createFile,
  createFolder,
  deletePath,
  listAllFiles,
  readDirectory,
  readFileContent,
  renamePath,
  replaceInWorkspace,
  searchWorkspace,
  stopWatchingWorkspace,
  watchWorkspace,
  writeFileContent,
  SearchOptions,
} from './services/fsService';
import {
  getGitFileDiff,
  getGitStatus,
  gitCommit,
  gitDiscard,
  gitInit,
  gitStage,
  gitStageAll,
  gitUnstage,
} from './services/gitService';
import {
  createTerminal,
  killAllTerminals,
  killTerminal,
  resizeTerminal,
  writeTerminal,
} from './services/terminalService';
import {
  AgentRunRequest,
  cancelAgentRun,
  FileChangeRecord,
  resolveToolApproval,
  revertFileChange,
  runAgentChat,
  runInlineEdit,
  testProviderConnection,
} from './services/aiAgentService';

let mainWindow: BrowserWindow | null = null;

function createMainWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1460,
    height: 920,
    minWidth: 960,
    minHeight: 620,
    frame: false,
    title: 'OpenDevIDE',
    backgroundColor: '#1e1e1e',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });

  mainWindow.on('maximize', () => {
    mainWindow?.webContents.send('window:maximized-changed', true);
  });

  mainWindow.on('unmaximize', () => {
    mainWindow?.webContents.send('window:maximized-changed', false);
  });

  mainWindow.on('closed', () => {
    stopWatchingWorkspace();
    killAllTerminals();
    mainWindow = null;
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    mainWindow.loadURL(devUrl);
  } else {
    mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  }
}

function registerIpcHandlers(): void {
  // Window controls
  ipcMain.handle('window:minimize', () => mainWindow?.minimize());
  ipcMain.handle('window:maximize', () => {
    if (!mainWindow) return false;
    if (mainWindow.isMaximized()) {
      mainWindow.unmaximize();
      return false;
    }
    mainWindow.maximize();
    return true;
  });
  ipcMain.handle('window:close', () => mainWindow?.close());
  ipcMain.handle('window:isMaximized', () => mainWindow?.isMaximized() ?? false);

  // Dialogs
  ipcMain.handle('dialog:openFolder', async () => {
    if (!mainWindow) return null;
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Open Folder',
      properties: ['openDirectory'],
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    return res.filePaths[0];
  });

  ipcMain.handle('dialog:openFile', async () => {
    if (!mainWindow) return null;
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Open File',
      properties: ['openFile'],
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    return res.filePaths[0];
  });

  ipcMain.handle('dialog:saveFile', async (_e, defaultPath?: string) => {
    if (!mainWindow) return null;
    const res = await dialog.showSaveDialog(mainWindow, {
      title: 'Save File As',
      defaultPath,
    });
    if (res.canceled || !res.filePath) return null;
    return res.filePath;
  });

  // File System
  ipcMain.handle('fs:readDir', (_e, dirPath: string) => readDirectory(dirPath));
  ipcMain.handle('fs:listAllFiles', (_e, rootPath: string) => listAllFiles(rootPath));
  ipcMain.handle('fs:readFile', (_e, filePath: string) => readFileContent(filePath));
  ipcMain.handle('fs:writeFile', (_e, filePath: string, content: string) => writeFileContent(filePath, content));
  ipcMain.handle('fs:createFile', (_e, filePath: string, content?: string) => createFile(filePath, content));
  ipcMain.handle('fs:createFolder', (_e, dirPath: string) => createFolder(dirPath));
  ipcMain.handle('fs:rename', (_e, oldPath: string, newPath: string) => renamePath(oldPath, newPath));
  ipcMain.handle('fs:delete', (_e, targetPath: string) => deletePath(targetPath));
  ipcMain.handle('fs:revealInExplorer', (_e, targetPath: string) => {
    shell.showItemInFolder(path.resolve(targetPath));
  });
  ipcMain.handle('fs:search', (_e, rootPath: string, options: SearchOptions) => searchWorkspace(rootPath, options));
  ipcMain.handle('fs:replace', (_e, rootPath: string, options: SearchOptions & { replacement: string; filePaths?: string[] }) =>
    replaceInWorkspace(rootPath, options)
  );
  ipcMain.handle('fs:watch', (event, rootPath: string) => {
    watchWorkspace(rootPath, (payload) => {
      if (!event.sender.isDestroyed()) {
        event.sender.send('fs:workspace-changed', payload);
      }
    });
    return true;
  });
  ipcMain.handle('fs:unwatch', () => {
    stopWatchingWorkspace();
    return true;
  });

  // Git
  ipcMain.handle('git:status', (_e, cwd: string) => getGitStatus(cwd));
  ipcMain.handle('git:diff', (_e, cwd: string, relativePath: string, staged?: boolean) =>
    getGitFileDiff(cwd, relativePath, staged)
  );
  ipcMain.handle('git:stage', (_e, cwd: string, relativePath: string) => gitStage(cwd, relativePath));
  ipcMain.handle('git:stageAll', (_e, cwd: string) => gitStageAll(cwd));
  ipcMain.handle('git:unstage', (_e, cwd: string, relativePath: string) => gitUnstage(cwd, relativePath));
  ipcMain.handle('git:discard', (_e, cwd: string, relativePath: string, untracked: boolean) =>
    gitDiscard(cwd, relativePath, untracked)
  );
  ipcMain.handle('git:commit', (_e, cwd: string, message: string) => gitCommit(cwd, message));
  ipcMain.handle('git:init', (_e, cwd: string) => gitInit(cwd));

  // Terminal
  ipcMain.handle(
    'terminal:create',
    (event, options: { id: string; cwd?: string; cols?: number; rows?: number; profile?: string }) =>
      createTerminal(event.sender, options)
  );
  ipcMain.on('terminal:write', (event, payload: { id: string; data: string }) => {
    writeTerminal(payload.id, payload.data, event.sender);
  });
  ipcMain.on('terminal:resize', (_e, payload: { id: string; cols: number; rows: number }) => {
    resizeTerminal(payload.id, payload.cols, payload.rows);
  });
  ipcMain.handle('terminal:kill', (_e, id: string) => {
    killTerminal(id);
    return true;
  });

  // Config & Persistence
  ipcMain.handle('config:loadSettings', () => loadSettings());
  ipcMain.handle('config:saveSettings', (_e, partial: Partial<IdeSettings>) => saveSettings(partial));
  ipcMain.handle('config:addRecentWorkspace', (_e, workspacePath: string) => addRecentWorkspace(workspacePath));
  ipcMain.handle('config:loadOpenCode', () => loadOpenCodeConfig());
  ipcMain.handle('config:saveOpenCode', (_e, config: OpenCodeConfig) => saveOpenCodeConfig(config));
  ipcMain.handle('config:loadChats', () => loadChats());
  ipcMain.handle('config:saveChats', (_e, chats: unknown[]) => saveChats(chats));

  // AI Agent
  ipcMain.handle('ai:runChat', (event, request: AgentRunRequest) => {
    void runAgentChat(event.sender, request);
    return { started: true };
  });
  ipcMain.handle('ai:cancelRun', (_e, runId: string) => {
    cancelAgentRun(runId);
    return true;
  });
  ipcMain.handle('ai:approveTool', (_e, toolCallId: string, approved: boolean) => {
    resolveToolApproval(toolCallId, approved);
    return true;
  });
  ipcMain.handle('ai:inlineEdit', (_e, params: Parameters<typeof runInlineEdit>[0]) => runInlineEdit(params));
  ipcMain.handle('ai:testConnection', (_e, baseURL?: string, apiKey?: string, providerId?: string) =>
    testProviderConnection(baseURL, apiKey, providerId)
  );
  ipcMain.handle('ai:revertChange', (_e, change: FileChangeRecord) => revertFileChange(change));

  // Misc
  ipcMain.handle('app:openExternal', (_e, url: string) => shell.openExternal(url));
}

app.whenReady().then(() => {
  registerIpcHandlers();
  createMainWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });
});

app.on('window-all-closed', () => {
  stopWatchingWorkspace();
  killAllTerminals();
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
