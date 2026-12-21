import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { IdeBridge } from './types/ide';

function subscribeEvent<T>(eventName: string, cb: (payload: T) => void): () => void {
  let active = true;
  let unlistenFn: (() => void) | null = null;

  void listen<T>(eventName, (event) => {
    if (active) cb(event.payload);
  }).then((fn) => {
    if (active) {
      unlistenFn = fn;
    } else {
      fn();
    }
  });

  return () => {
    active = false;
    if (unlistenFn) {
      unlistenFn();
      unlistenFn = null;
    }
  };
}

function detectPlatform(): string {
  const ua = navigator.userAgent.toLowerCase();
  if (ua.includes('win')) return 'win32';
  if (ua.includes('mac')) return 'darwin';
  return 'linux';
}

export function initTauriBridgeIfNeeded(): void {
  // If Electron preload already exposed window.ide, do nothing
  if (window.ide) return;
  // Only activate inside Tauri runtime
  if (!('__TAURI_INTERNALS__' in window)) return;

  const tauriIde: IdeBridge = {
    window: {
      minimize: () => invoke('window_minimize'),
      maximize: () => invoke<boolean>('window_maximize'),
      close: () => invoke('window_close'),
      isMaximized: () => invoke<boolean>('window_is_maximized'),
      onMaximizedChange: (cb) => subscribeEvent<boolean>('window:maximized-changed', cb),
    },
    dialog: {
      openFolder: () => invoke<string | null>('dialog_open_folder'),
      openFile: () => invoke<string | null>('dialog_open_file'),
      saveFile: (defaultPath?: string) => invoke<string | null>('dialog_save_file', { defaultPath }),
    },
    fs: {
      readDir: (dirPath) => invoke('fs_read_dir', { dirPath }),
      listAllFiles: (rootPath) => invoke('fs_list_all_files', { rootPath }),
      readFile: (filePath) => invoke('fs_read_file', { filePath }),
      writeFile: (filePath, content) => invoke('fs_write_file', { filePath, content }),
      createFile: (filePath, content) => invoke('fs_create_file', { filePath, content }),
      createFolder: (dirPath) => invoke('fs_create_folder', { dirPath }),
      rename: (oldPath, newPath) => invoke('fs_rename', { oldPath, newPath }),
      delete: (targetPath) => invoke('fs_delete', { targetPath }),
      revealInExplorer: (targetPath) => invoke('fs_reveal_in_explorer', { targetPath }),
      search: (rootPath, options) => invoke('fs_search', { rootPath, options }),
      replace: (rootPath, options) => invoke('fs_replace', { rootPath, options }),
      watch: (rootPath) => invoke('fs_watch', { rootPath }),
      unwatch: () => invoke('fs_unwatch'),
      onWorkspaceChanged: (cb) =>
        subscribeEvent<{ rootPath: string; changedPath?: string }>('fs:workspace-changed', cb),
    },
    git: {
      status: (cwd) => invoke('git_status', { cwd }),
      diff: (cwd, relativePath, staged) => invoke('git_diff', { cwd, relativePath, staged }),
      stage: (cwd, relativePath) => invoke('git_stage', { cwd, relativePath }),
      stageAll: (cwd) => invoke('git_stage_all', { cwd }),
      unstage: (cwd, relativePath) => invoke('git_unstage', { cwd, relativePath }),
      discard: (cwd, relativePath, untracked) => invoke('git_discard', { cwd, relativePath, untracked }),
      commit: (cwd, message) => invoke('git_commit', { cwd, message }),
      init: (cwd) => invoke('git_init', { cwd }),
    },
    terminal: {
      create: (options) => invoke('terminal_create', { options }),
      write: (id, data) => {
        void invoke('terminal_write', { id, data });
      },
      resize: (id, cols, rows) => {
        void invoke('terminal_resize', { id, cols: Math.floor(cols), rows: Math.floor(rows) });
      },
      kill: (id) => invoke<boolean>('terminal_kill', { id }),
      onData: (cb) => subscribeEvent<{ id: string; data: string }>('terminal:data', cb),
      onExit: (cb) => subscribeEvent<{ id: string; exitCode: number }>('terminal:exit', cb),
    },
    config: {
      loadSettings: () => invoke('config_load_settings'),
      saveSettings: (partial) => invoke('config_save_settings', { partial }),
      addRecentWorkspace: (workspacePath) => invoke('config_add_recent_workspace', { workspacePath }),
      loadOpenCode: () => invoke('config_load_opencode'),
      saveOpenCode: (config) => invoke('config_save_opencode', { config }),
      loadChats: () => invoke('config_load_chats'),
      saveChats: (chats) => invoke('config_save_chats', { chats }),
    },
    ai: {
      runChat: (request) => invoke('ai_run_chat', { request }),
      cancelRun: (runId) => invoke('ai_cancel_run', { runId }),
      approveTool: (toolCallId, approved) => invoke('ai_approve_tool', { toolCallId, approved }),
      inlineEdit: (params) => invoke('ai_inline_edit', { params }),
      testConnection: (baseURL, apiKey, providerId) =>
        invoke('ai_test_connection', { baseUrl: baseURL, apiKey, providerId }),
      revertChange: (change) => invoke('ai_revert_change', { change }),
      onEvent: (cb) => subscribeEvent<Record<string, unknown>>('ai:event', cb),
    },
    app: {
      getPlatform: () => detectPlatform(),
      openExternal: (url) => invoke('app_open_external', { url }),
    },
  };

  window.ide = tauriIde;
}
