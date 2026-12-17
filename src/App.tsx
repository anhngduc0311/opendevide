import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AttachedContextFile,
  BottomPanelTab,
  DiagnosticProblem,
  EditorTab,
  FlatFileEntry,
  GitFileChange,
  GitStatusResult,
  IdeSettings,
  LeftSidebarView,
  OpenCodeConfig,
  OutputLogEntry,
} from './types/ide';
import { getFileVisualMeta } from './utils/fileIcons';
import { TitleBar } from './components/TitleBar';
import { ActivityBar } from './components/ActivityBar';
import { ExplorerPanel } from './components/ExplorerPanel';
import { SearchPanel } from './components/SearchPanel';
import { GitPanel } from './components/GitPanel';
import { EditorArea, EditorAreaHandle, EditorSelectionInfo } from './components/EditorArea';
import { BottomPanel } from './components/BottomPanel';
import { AiAgentPanel } from './components/AiAgentPanel';
import { StatusBar } from './components/StatusBar';
import { CommandPalette, PaletteCommand } from './components/CommandPalette';
import { SettingsModal } from './components/SettingsModal';

const DEFAULT_SETTINGS: IdeSettings = {
  theme: 'dark-plus',
  fontSize: 14,
  fontFamily: "'Cascadia Code', 'JetBrains Mono', 'Fira Code', Consolas, monospace",
  tabSize: 2,
  wordWrap: 'off',
  minimap: true,
  lineNumbers: 'on',
  autoSave: 'off',
  recentWorkspaces: [],
  lastWorkspace: null,
  aiApiMode: 'responses',
  aiProviderId: 'openai',
  aiDefaultModel: 'gpt-6',
  aiDefaultVariant: 'medium',
  aiAutoApproveCommands: false,
};

interface ToastItem {
  id: number;
  message: string;
  level: 'info' | 'success' | 'error';
}

function getRelativePath(workspacePath: string | null, filePath: string): string {
  if (!workspacePath) return filePath;
  const normRoot = workspacePath.replace(/\\/g, '/').replace(/\/+$/, '');
  const normFile = filePath.replace(/\\/g, '/');
  if (normFile.toLowerCase().startsWith(normRoot.toLowerCase() + '/')) {
    return normFile.slice(normRoot.length + 1);
  }
  return filePath;
}

export const App: React.FC = () => {
  const [settings, setSettings] = useState<IdeSettings>(DEFAULT_SETTINGS);
  const [openCodeConfig, setOpenCodeConfig] = useState<OpenCodeConfig>({});
  const [openCodePath, setOpenCodePath] = useState('');
  const [workspacePath, setWorkspacePath] = useState<string | null>(null);
  const [workspaceReady, setWorkspaceReady] = useState(false);
  const [workspaceFiles, setWorkspaceFiles] = useState<FlatFileEntry[]>([]);
  const [explorerRefreshSignal, setExplorerRefreshSignal] = useState(0);

  const [isMaximized, setIsMaximized] = useState(false);
  const [showLeftSidebar, setShowLeftSidebar] = useState(true);
  const [leftView, setLeftView] = useState<LeftSidebarView>('explorer');
  const [leftWidth, setLeftWidth] = useState(260);

  const [showRightSidebar, setShowRightSidebar] = useState(true);
  const [rightWidth, setRightWidth] = useState(390);

  const [showBottomPanel, setShowBottomPanel] = useState(true);
  const [bottomTab, setBottomTab] = useState<BottomPanelTab>('terminal');
  const [bottomHeight, setBottomHeight] = useState(230);
  const [newTerminalSignal, setNewTerminalSignal] = useState(0);

  const [tabs, setTabs] = useState<EditorTab[]>([]);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);
  const [splitTabId, setSplitTabId] = useState<string | null>(null);
  const [cursor, setCursor] = useState({ lineNumber: 1, column: 1 });
  const [problems, setProblems] = useState<DiagnosticProblem[]>([]);
  const [outputLogs, setOutputLogs] = useState<OutputLogEntry[]>([]);

  const [gitStatus, setGitStatus] = useState<GitStatusResult>({
    isGitRepo: false,
    branch: '',
    ahead: 0,
    behind: 0,
    files: [],
  });

  const [paletteState, setPaletteState] = useState<{ open: boolean; mode: 'files' | 'commands' }>({
    open: false,
    mode: 'files',
  });
  const [settingsModal, setSettingsModal] = useState<{ open: boolean; tab: 'editor' | 'ai' }>({
    open: false,
    tab: 'editor',
  });
  const [pendingAiAttachment, setPendingAiAttachment] = useState<AttachedContextFile | null>(null);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const editorRef = useRef<EditorAreaHandle>(null);
  const untitledCountRef = useRef(0);
  const dragStateRef = useRef<'left' | 'right' | 'bottom' | null>(null);

  const notify = useCallback((message: string, level: 'info' | 'success' | 'error' = 'info') => {
    const id = Date.now() + Math.random();
    setToasts((prev) => [...prev.slice(-3), { id, message, level }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3400);
  }, []);

  const logOutput = useCallback((source: string, message: string, level: 'info' | 'warn' | 'error' = 'info') => {
    const now = new Date();
    const timestamp = now.toTimeString().slice(0, 8);
    setOutputLogs((prev) => [
      ...prev.slice(-250),
      { id: `${Date.now()}_${Math.random()}`, timestamp, source, message, level },
    ]);
  }, []);

  const activeTab = useMemo(() => tabs.find((t) => t.id === activeTabId) ?? null, [tabs, activeTabId]);

  const workspaceName = useMemo(
    () => (workspacePath ? workspacePath.split(/[/\\]/).filter(Boolean).pop() || workspacePath : null),
    [workspacePath]
  );

  // Sync theme data attribute to root document
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', settings.theme);
  }, [settings.theme]);

  const refreshGit = useCallback(async (dir: string | null) => {
    if (!dir) {
      setGitStatus({ isGitRepo: false, branch: '', ahead: 0, behind: 0, files: [] });
      return;
    }
    const status = await window.ide.git.status(dir);
    setGitStatus(status);
  }, []);

  const refreshWorkspaceIndex = useCallback(
    async (dir: string | null) => {
      setExplorerRefreshSignal((s) => s + 1);
      if (!dir) {
        setWorkspaceFiles([]);
        return;
      }
      const list = await window.ide.fs.listAllFiles(dir);
      setWorkspaceFiles(list);
      await refreshGit(dir);
    },
    [refreshGit]
  );

  const openWorkspace = useCallback(
    async (dirPath: string) => {
      setWorkspacePath(dirPath);
      const updated = await window.ide.config.addRecentWorkspace(dirPath);
      setSettings(updated);
      await window.ide.fs.watch(dirPath);
      await refreshWorkspaceIndex(dirPath);
      logOutput('Workbench', `Opened workspace: ${dirPath}`, 'info');
    },
    [refreshWorkspaceIndex, logOutput]
  );

  // Initial startup load
  useEffect(() => {
    void (async () => {
      const [loadedSettings, openCodeRes, maximized] = await Promise.all([
        window.ide.config.loadSettings(),
        window.ide.config.loadOpenCode(),
        window.ide.window.isMaximized(),
      ]);
      setSettings(loadedSettings);
      setOpenCodeConfig(openCodeRes.config);
      setOpenCodePath(openCodeRes.configPath);
      setIsMaximized(maximized);
      logOutput(
        'AI Config',
        openCodeRes.exists
          ? `Loaded OpenCode provider config from ${openCodeRes.configPath}`
          : `No opencode.json found yet at ${openCodeRes.configPath}`,
        'info'
      );
      if (loadedSettings.lastWorkspace) {
        try {
          await window.ide.fs.readDir(loadedSettings.lastWorkspace);
          await openWorkspace(loadedSettings.lastWorkspace);
        } catch {
          // Last workspace no longer exists
        }
      }
      setWorkspaceReady(true);
    })();

    const offMax = window.ide.window.onMaximizedChange((val) => setIsMaximized(val));
    return () => offMax();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Reload open clean tabs if disk file changes externally (e.g. AI agent edit or git discard)
  const reloadOpenFileFromDisk = useCallback(async (filePath?: string) => {
    if (!filePath) return;
    const normTarget = filePath.toLowerCase();
    setTabs((prev) => {
      const match = prev.find((t) => t.kind === 'file' && t.filePath.toLowerCase() === normTarget);
      if (!match || match.isDirty) return prev;
      void window.ide.fs.readFile(match.filePath).then((res) => {
        if (res.isBinary) return;
        setTabs((curr) =>
          curr.map((t) =>
            t.id === match.id && !t.isDirty
              ? { ...t, content: res.content, savedContent: res.content, eol: res.eol }
              : t
          )
        );
      });
      return prev;
    });
  }, []);

  // Subscribe to workspace fs.watch events
  useEffect(() => {
    const off = window.ide.fs.onWorkspaceChanged(({ rootPath, changedPath }) => {
      void refreshWorkspaceIndex(rootPath);
      if (changedPath) {
        void reloadOpenFileFromDisk(changedPath);
      }
    });
    return () => off();
  }, [refreshWorkspaceIndex, reloadOpenFileFromDisk]);

  const handleOpenFolderDialog = useCallback(async () => {
    const picked = await window.ide.dialog.openFolder();
    if (picked) {
      await openWorkspace(picked);
    }
  }, [openWorkspace]);

  const openFile = useCallback(
    async (filePath: string, options?: { line?: number; column?: number; split?: boolean }) => {
      const existing = tabs.find((t) => t.kind === 'file' && t.filePath.toLowerCase() === filePath.toLowerCase());
      if (existing) {
        if (options?.split) {
          setSplitTabId(existing.id);
        } else {
          setActiveTabId(existing.id);
        }
        if (options?.line) {
          editorRef.current?.jumpTo(options.line, options.column ?? 1);
        }
        return;
      }

      try {
        const res = await window.ide.fs.readFile(filePath);
        const fileName = filePath.split(/[/\\]/).pop() || filePath;
        const visual = getFileVisualMeta(fileName);
        const newTab: EditorTab = {
          id: `file:${filePath}`,
          kind: 'file',
          title: fileName,
          filePath,
          relativePath: getRelativePath(workspacePath, filePath),
          language: visual.language,
          content: res.content,
          savedContent: res.content,
          isDirty: false,
          isBinary: res.isBinary,
          eol: res.eol,
        };
        setTabs((prev) => [...prev, newTab]);
        if (options?.split) {
          setSplitTabId(newTab.id);
        } else {
          setActiveTabId(newTab.id);
        }
        if (options?.line) {
          setTimeout(() => editorRef.current?.jumpTo(options.line!, options.column ?? 1), 60);
        }
      } catch (err) {
        notify(`Could not open file: ${err instanceof Error ? err.message : String(err)}`, 'error');
      }
    },
    [tabs, workspacePath, notify]
  );

  const handleOpenFileDialog = useCallback(async () => {
    const picked = await window.ide.dialog.openFile();
    if (picked) await openFile(picked);
  }, [openFile]);

  const handleNewUntitledFile = useCallback(() => {
    const num = ++untitledCountRef.current;
    const name = `Untitled-${num}.txt`;
    const newTab: EditorTab = {
      id: `untitled:${num}`,
      kind: 'file',
      title: name,
      filePath: name,
      relativePath: name,
      language: 'plaintext',
      content: '',
      savedContent: '',
      isDirty: true,
      eol: 'LF',
    };
    setTabs((prev) => [...prev, newTab]);
    setActiveTabId(newTab.id);
  }, []);

  const saveTab = useCallback(
    async (tabId: string, forceSaveAs = false) => {
      const target = tabs.find((t) => t.id === tabId);
      if (!target || target.kind !== 'file' || target.isBinary) return;

      let destPath = target.filePath;
      const isUntitled = target.id.startsWith('untitled:');
      if (forceSaveAs || isUntitled) {
        const picked = await window.ide.dialog.saveFile(isUntitled ? target.title : target.filePath);
        if (!picked) return;
        destPath = picked;
      }

      const res = await window.ide.fs.writeFile(destPath, target.content);
      if (!res.success) {
        notify(res.error || 'Failed to save file', 'error');
        return;
      }

      const fileName = destPath.split(/[/\\]/).pop() || destPath;
      const visual = getFileVisualMeta(fileName);
      const nextId = `file:${destPath}`;

      setTabs((prev) =>
        prev.map((t) =>
          t.id === tabId
            ? {
                ...t,
                id: nextId,
                title: fileName,
                filePath: destPath,
                relativePath: getRelativePath(workspacePath, destPath),
                language: isUntitled || forceSaveAs ? visual.language : t.language,
                savedContent: t.content,
                isDirty: false,
              }
            : t
        )
      );
      if (activeTabId === tabId) setActiveTabId(nextId);
      if (splitTabId === tabId) setSplitTabId(nextId);
      if (workspacePath) void refreshGit(workspacePath);
    },
    [tabs, workspacePath, activeTabId, splitTabId, notify, refreshGit]
  );

  const saveAllTabs = useCallback(async () => {
    const dirty = tabs.filter((t) => t.kind === 'file' && t.isDirty);
    for (const tab of dirty) {
      await saveTab(tab.id);
    }
    if (dirty.length > 0) notify(`Saved ${dirty.length} file(s).`, 'success');
  }, [tabs, saveTab, notify]);

  const closeTab = useCallback(
    (tabId: string) => {
      const target = tabs.find((t) => t.id === tabId);
      if (target?.isDirty) {
        const ok = window.confirm(`"${target.title}" has unsaved changes. Close without saving?`);
        if (!ok) return;
      }
      setTabs((prev) => {
        const idx = prev.findIndex((t) => t.id === tabId);
        const next = prev.filter((t) => t.id !== tabId);
        if (activeTabId === tabId) {
          const fallback = next[Math.min(idx, next.length - 1)] ?? null;
          setActiveTabId(fallback?.id ?? null);
        }
        if (splitTabId === tabId) setSplitTabId(null);
        return next;
      });
    },
    [tabs, activeTabId, splitTabId]
  );

  const handleChangeTabContent = useCallback((tabId: string, content: string) => {
    setTabs((prev) =>
      prev.map((t) => (t.id === tabId ? { ...t, content, isDirty: content !== t.savedContent } : t))
    );
  }, []);

  // Auto-save after delay if enabled
  useEffect(() => {
    if (settings.autoSave !== 'afterDelay') return;
    const dirty = tabs.filter((t) => t.kind === 'file' && t.isDirty && !t.id.startsWith('untitled:'));
    if (dirty.length === 0) return;
    const timer = setTimeout(() => {
      dirty.forEach((t) => void saveTab(t.id));
    }, 1000);
    return () => clearTimeout(timer);
  }, [tabs, settings.autoSave, saveTab]);

  const openDiffTab = useCallback(
    (title: string, original: string, modified: string, language: string, subtitle: string) => {
      const id = `diff:${title}:${Date.now()}`;
      const diffTab: EditorTab = {
        id,
        kind: 'diff',
        title,
        filePath: title,
        relativePath: title,
        language,
        content: modified,
        savedContent: modified,
        isDirty: false,
        diffOriginal: original,
        diffModified: modified,
        diffSubtitle: subtitle,
      };
      setTabs((prev) => [...prev, diffTab]);
      setActiveTabId(id);
    },
    []
  );

  const handleOpenGitDiff = useCallback(
    async (file: GitFileChange, staged: boolean) => {
      if (!workspacePath) return;
      const diff = await window.ide.git.diff(workspacePath, file.relativePath, staged);
      const visual = getFileVisualMeta(file.relativePath);
      openDiffTab(
        `${file.relativePath} (${staged ? 'Staged' : 'Working Tree'})`,
        diff.original,
        diff.modified,
        visual.language,
        staged ? 'HEAD ↔ Index' : 'HEAD ↔ Working Tree'
      );
    },
    [workspacePath, openDiffTab]
  );

  const updateSettings = useCallback(async (partial: Partial<IdeSettings>) => {
    const updated = await window.ide.config.saveSettings(partial);
    setSettings(updated);
  }, []);

  const cycleTheme = useCallback(() => {
    const order: IdeSettings['theme'][] = ['dark-plus', 'one-dark', 'light-plus'];
    const next = order[(order.indexOf(settings.theme) + 1) % order.length];
    void updateSettings({ theme: next });
  }, [settings.theme, updateSettings]);

  const handleSaveOpenCode = useCallback(async (config: OpenCodeConfig) => {
    const res = await window.ide.config.saveOpenCode(config);
    if (res.success) {
      setOpenCodeConfig(config);
      setOpenCodePath(res.configPath);
    }
    return res;
  }, []);

  const handleSendSelectionToAi = useCallback((selection: EditorSelectionInfo) => {
    setShowRightSidebar(true);
    setPendingAiAttachment({
      path: selection.filePath,
      relativePath: selection.relativePath,
      selection: {
        startLine: selection.startLine,
        endLine: selection.endLine,
        text: selection.text,
      },
    });
  }, []);

  const handleAttachExplorerFileToAi = useCallback(
    (filePath: string) => {
      setShowRightSidebar(true);
      setPendingAiAttachment({
        path: filePath,
        relativePath: getRelativePath(workspacePath, filePath),
      });
    },
    [workspacePath]
  );

  // Panel drag resizing
  useEffect(() => {
    const onMouseMove = (e: MouseEvent) => {
      if (!dragStateRef.current) return;
      if (dragStateRef.current === 'left') {
        setLeftWidth(Math.max(180, Math.min(520, e.clientX - 48)));
      } else if (dragStateRef.current === 'right') {
        setRightWidth(Math.max(300, Math.min(680, window.innerWidth - e.clientX)));
      } else if (dragStateRef.current === 'bottom') {
        setBottomHeight(Math.max(120, Math.min(window.innerHeight - 180, window.innerHeight - e.clientY - 24)));
      }
    };
    const onMouseUp = () => {
      dragStateRef.current = null;
      document.body.style.cursor = '';
    };
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    return () => {
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };
  }, []);

  // Global VS Code keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const ctrl = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();

      if (ctrl && e.shiftKey && key === 'p') {
        e.preventDefault();
        setPaletteState({ open: true, mode: 'commands' });
      } else if (e.key === 'F1') {
        e.preventDefault();
        setPaletteState({ open: true, mode: 'commands' });
      } else if (ctrl && !e.shiftKey && key === 'p') {
        e.preventDefault();
        setPaletteState({ open: true, mode: 'files' });
      } else if (ctrl && !e.shiftKey && key === 'b') {
        e.preventDefault();
        setShowLeftSidebar((v) => !v);
      } else if (ctrl && !e.shiftKey && key === '`') {
        e.preventDefault();
        setShowBottomPanel((v) => !v);
        setBottomTab('terminal');
      } else if (ctrl && e.shiftKey && key === 'a') {
        e.preventDefault();
        setShowRightSidebar((v) => !v);
      } else if (ctrl && e.shiftKey && key === 'e') {
        e.preventDefault();
        setShowLeftSidebar(true);
        setLeftView('explorer');
      } else if (ctrl && e.shiftKey && key === 'f') {
        e.preventDefault();
        setShowLeftSidebar(true);
        setLeftView('search');
      } else if (ctrl && e.shiftKey && key === 'g') {
        e.preventDefault();
        setShowLeftSidebar(true);
        setLeftView('git');
      } else if (ctrl && key === ',') {
        e.preventDefault();
        setSettingsModal({ open: true, tab: 'editor' });
      } else if (ctrl && !e.shiftKey && key === 's') {
        e.preventDefault();
        if (activeTabId) void saveTab(activeTabId);
      } else if (ctrl && e.shiftKey && key === 's') {
        e.preventDefault();
        if (activeTabId) void saveTab(activeTabId, true);
      } else if (ctrl && e.altKey && key === 's') {
        e.preventDefault();
        void saveAllTabs();
      } else if (ctrl && !e.shiftKey && key === 'w') {
        e.preventDefault();
        if (activeTabId) closeTab(activeTabId);
      } else if (ctrl && !e.shiftKey && key === 'n') {
        e.preventDefault();
        handleNewUntitledFile();
      } else if (ctrl && !e.shiftKey && key === 'o') {
        e.preventDefault();
        void handleOpenFileDialog();
      } else if (ctrl && key === '\\') {
        e.preventDefault();
        if (activeTab && activeTab.kind === 'file') {
          setSplitTabId((prev) => (prev === activeTab.id ? null : activeTab.id));
        }
      } else if (e.altKey && key === 'z') {
        e.preventDefault();
        void updateSettings({ wordWrap: settings.wordWrap === 'on' ? 'off' : 'on' });
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    activeTab,
    activeTabId,
    closeTab,
    handleNewUntitledFile,
    handleOpenFileDialog,
    saveAllTabs,
    saveTab,
    settings.wordWrap,
    updateSettings,
  ]);

  const commands: PaletteCommand[] = useMemo(
    () => [
      { id: 'open-folder', category: 'File', label: 'Open Folder...', run: () => void handleOpenFolderDialog() },
      { id: 'open-file', category: 'File', label: 'Open File...', shortcut: 'Ctrl+O', run: () => void handleOpenFileDialog() },
      { id: 'new-file', category: 'File', label: 'New Text File', shortcut: 'Ctrl+N', run: handleNewUntitledFile },
      { id: 'save', category: 'File', label: 'Save Active File', shortcut: 'Ctrl+S', run: () => activeTabId && void saveTab(activeTabId) },
      { id: 'save-all', category: 'File', label: 'Save All Files', shortcut: 'Ctrl+Alt+S', run: () => void saveAllTabs() },
      { id: 'toggle-sidebar', category: 'View', label: 'Toggle Primary Sidebar', shortcut: 'Ctrl+B', run: () => setShowLeftSidebar((v) => !v) },
      { id: 'toggle-ai', category: 'AI', label: 'Toggle AI Coding Agent Panel', shortcut: 'Ctrl+Shift+A', run: () => setShowRightSidebar((v) => !v) },
      { id: 'inline-ai', category: 'AI', label: 'Inline AI Edit Selection', shortcut: 'Ctrl+K', run: () => editorRef.current?.triggerInlineAiEdit() },
      { id: 'ai-settings', category: 'AI', label: 'Configure AI Provider (opencode.json)', run: () => setSettingsModal({ open: true, tab: 'ai' }) },
      { id: 'toggle-term', category: 'Terminal', label: 'Toggle Integrated Terminal', shortcut: 'Ctrl+`', run: () => { setShowBottomPanel((v) => !v); setBottomTab('terminal'); } },
      { id: 'new-term', category: 'Terminal', label: 'Create New Terminal', run: () => { setShowBottomPanel(true); setBottomTab('terminal'); setNewTerminalSignal((n) => n + 1); } },
      { id: 'word-wrap', category: 'Editor', label: 'Toggle Word Wrap', shortcut: 'Alt+Z', run: () => void updateSettings({ wordWrap: settings.wordWrap === 'on' ? 'off' : 'on' }) },
      { id: 'minimap', category: 'Editor', label: 'Toggle Minimap', run: () => void updateSettings({ minimap: !settings.minimap }) },
      { id: 'theme-cycle', category: 'Preferences', label: 'Cycle Color Theme', run: cycleTheme },
      { id: 'settings', category: 'Preferences', label: 'Open Settings', shortcut: 'Ctrl+,', run: () => setSettingsModal({ open: true, tab: 'editor' }) },
    ],
    [
      activeTabId,
      cycleTheme,
      handleNewUntitledFile,
      handleOpenFileDialog,
      handleOpenFolderDialog,
      saveAllTabs,
      saveTab,
      settings.minimap,
      settings.wordWrap,
      updateSettings,
    ]
  );

  const errorCount = useMemo(() => problems.filter((p) => p.severity === 'error').length, [problems]);
  const warningCount = useMemo(() => problems.filter((p) => p.severity === 'warning').length, [problems]);

  const activeModelDisplayName = useMemo(() => {
    const prov =
      openCodeConfig.provider?.[settings.aiProviderId] ?? Object.values(openCodeConfig.provider ?? {})[0];
    return prov?.models?.[settings.aiDefaultModel]?.name || settings.aiDefaultModel;
  }, [openCodeConfig, settings.aiProviderId, settings.aiDefaultModel]);

  return (
    <div className="ide-shell">
      <TitleBar
        workspaceName={workspaceName}
        isMaximized={isMaximized}
        showLeftSidebar={showLeftSidebar}
        showBottomPanel={showBottomPanel}
        showRightSidebar={showRightSidebar}
        onToggleLeftSidebar={() => setShowLeftSidebar((v) => !v)}
        onToggleBottomPanel={() => setShowBottomPanel((v) => !v)}
        onToggleRightSidebar={() => setShowRightSidebar((v) => !v)}
        onOpenCommandPalette={(mode) => setPaletteState({ open: true, mode })}
        onOpenFolder={() => void handleOpenFolderDialog()}
        onOpenFile={() => void handleOpenFileDialog()}
        onNewUntitledFile={handleNewUntitledFile}
        onSaveFile={() => activeTabId && void saveTab(activeTabId)}
        onSaveAsFile={() => activeTabId && void saveTab(activeTabId, true)}
        onSaveAll={() => void saveAllTabs()}
        onCloseTab={() => activeTabId && closeTab(activeTabId)}
        onToggleWordWrap={() => void updateSettings({ wordWrap: settings.wordWrap === 'on' ? 'off' : 'on' })}
        onToggleMinimap={() => void updateSettings({ minimap: !settings.minimap })}
        onSplitEditor={() => {
          if (activeTab && activeTab.kind === 'file') {
            setSplitTabId((prev) => (prev === activeTab.id ? null : activeTab.id));
          }
        }}
        onNewTerminal={() => {
          setShowBottomPanel(true);
          setBottomTab('terminal');
          setNewTerminalSignal((n) => n + 1);
        }}
        onOpenSettings={(tab = 'editor') => setSettingsModal({ open: true, tab })}
        onInlineAiEdit={() => editorRef.current?.triggerInlineAiEdit()}
        onToggleTheme={cycleTheme}
        hasActiveFile={Boolean(activeTab && activeTab.kind === 'file')}
      />

      <div className="workbench-body">
        <ActivityBar
          activeView={leftView}
          showLeftSidebar={showLeftSidebar}
          showRightSidebar={showRightSidebar}
          gitChangesCount={gitStatus.files.length}
          onSelectView={(view) => {
            if (showLeftSidebar && leftView === view) {
              setShowLeftSidebar(false);
            } else {
              setShowLeftSidebar(true);
              setLeftView(view);
            }
          }}
          onToggleAiPanel={() => setShowRightSidebar((v) => !v)}
          onOpenSettings={() => setSettingsModal({ open: true, tab: 'editor' })}
        />

        {showLeftSidebar && (
          <>
            <aside className="sidebar-left" style={{ width: leftWidth }}>
              {leftView === 'explorer' && (
                <ExplorerPanel
                  workspacePath={workspacePath}
                  activeFilePath={activeTab?.kind === 'file' ? activeTab.filePath : null}
                  refreshSignal={explorerRefreshSignal}
                  gitFiles={gitStatus.files}
                  recentWorkspaces={settings.recentWorkspaces}
                  onOpenFolder={() => void handleOpenFolderDialog()}
                  onOpenWorkspacePath={(dir) => void openWorkspace(dir)}
                  onOpenFile={(filePath) => void openFile(filePath)}
                  onSplitOpenFile={(filePath) => void openFile(filePath, { split: true })}
                  onAttachFileToAi={handleAttachExplorerFileToAi}
                  onRefresh={() => void refreshWorkspaceIndex(workspacePath)}
                  onNotify={notify}
                />
              )}

              {leftView === 'search' && (
                <SearchPanel
                  workspacePath={workspacePath}
                  onOpenMatch={(filePath, line, column) => void openFile(filePath, { line, column })}
                  onFilesChanged={(changedPaths) => {
                    changedPaths.forEach((p) => void reloadOpenFileFromDisk(p));
                    void refreshWorkspaceIndex(workspacePath);
                  }}
                  onNotify={notify}
                />
              )}

              {leftView === 'git' && (
                <GitPanel
                  workspacePath={workspacePath}
                  gitStatus={gitStatus}
                  onRefresh={() => void refreshWorkspaceIndex(workspacePath)}
                  onOpenDiff={(file, staged) => void handleOpenGitDiff(file, staged)}
                  onNotify={notify}
                />
              )}
            </aside>

            <div
              className="resizer-v"
              onMouseDown={() => {
                dragStateRef.current = 'left';
                document.body.style.cursor = 'col-resize';
              }}
            />
          </>
        )}

        <main className="center-column">
          <EditorArea
            ref={editorRef}
            tabs={tabs}
            activeTabId={activeTabId}
            splitTabId={splitTabId}
            settings={settings}
            aiProviderId={settings.aiProviderId}
            aiModel={settings.aiDefaultModel}
            aiVariant={settings.aiDefaultVariant}
            recentWorkspaces={settings.recentWorkspaces}
            onSelectTab={setActiveTabId}
            onCloseTab={closeTab}
            onCloseSplit={() => setSplitTabId(null)}
            onSplitRight={() => {
              if (activeTab && activeTab.kind === 'file') {
                setSplitTabId((prev) => (prev === activeTab.id ? null : activeTab.id));
              }
            }}
            onChangeContent={handleChangeTabContent}
            onSaveTab={(id) => void saveTab(id)}
            onCursorChange={setCursor}
            onDiagnosticsChange={setProblems}
            onOpenFolder={() => void handleOpenFolderDialog()}
            onOpenWorkspacePath={(dir) => void openWorkspace(dir)}
            onNewUntitledFile={handleNewUntitledFile}
            onToggleTerminal={() => {
              setShowBottomPanel(true);
              setBottomTab('terminal');
            }}
            onOpenSettings={(tab = 'editor') => setSettingsModal({ open: true, tab })}
            onSendSelectionToAi={handleSendSelectionToAi}
            onNotify={notify}
          />

          {showBottomPanel && (
            <>
              <div
                className="resizer-h"
                onMouseDown={() => {
                  dragStateRef.current = 'bottom';
                  document.body.style.cursor = 'row-resize';
                }}
              />
              <section className="bottom-panel" style={{ height: bottomHeight }}>
                <BottomPanel
                  activeTab={bottomTab}
                  workspacePath={workspacePath}
                  workspaceReady={workspaceReady}
                  theme={settings.theme}
                  problems={problems}
                  outputLogs={outputLogs}
                  newTerminalSignal={newTerminalSignal}
                  onSelectTab={setBottomTab}
                  onClose={() => setShowBottomPanel(false)}
                  onJumpToProblem={(p) => void openFile(p.filePath, { line: p.startLineNumber, column: p.startColumn })}
                  onClearOutput={() => setOutputLogs([])}
                />
              </section>
            </>
          )}
        </main>

        {showRightSidebar && (
          <>
            <div
              className="resizer-v"
              onMouseDown={() => {
                dragStateRef.current = 'right';
                document.body.style.cursor = 'col-resize';
              }}
            />

            <aside className="sidebar-right" style={{ width: rightWidth }}>
              <AiAgentPanel
                workspacePath={workspacePath}
                activeTab={activeTab}
                workspaceFiles={workspaceFiles}
                openCodeConfig={openCodeConfig}
                providerId={settings.aiProviderId}
                selectedModel={settings.aiDefaultModel}
                selectedVariant={settings.aiDefaultVariant}
                autoApproveCommands={settings.aiAutoApproveCommands}
                pendingAttachment={pendingAiAttachment}
                onConsumePendingAttachment={() => setPendingAiAttachment(null)}
                onChangeProvider={(pid) => {
                  const provModels = Object.keys(openCodeConfig.provider?.[pid]?.models ?? {});
                  const firstModel = provModels[0] ?? settings.aiDefaultModel;
                  const variants = Object.keys(openCodeConfig.provider?.[pid]?.models?.[firstModel]?.variants ?? {});
                  const firstVariant = variants.includes('high') ? 'high' : variants[0] ?? 'medium';
                  void updateSettings({
                    aiProviderId: pid,
                    aiDefaultModel: firstModel,
                    aiDefaultVariant: firstVariant,
                  });
                }}
                onChangeModel={(model) => void updateSettings({ aiDefaultModel: model })}
                onChangeVariant={(variant) => void updateSettings({ aiDefaultVariant: variant })}
                onToggleAutoApprove={(val) => void updateSettings({ aiAutoApproveCommands: val })}
                onOpenSettingsAi={() => setSettingsModal({ open: true, tab: 'ai' })}
                onClosePanel={() => setShowRightSidebar(false)}
                onOpenFile={(filePath) => void openFile(filePath)}
                onOpenDiffTab={openDiffTab}
                onInsertCode={(code) => {
                  editorRef.current?.insertAtCursor(code);
                  notify('Inserted code at cursor.', 'info');
                }}
                onApplyCode={(code) => {
                  editorRef.current?.replaceAllContent(code);
                  notify('Applied code to active editor.', 'success');
                }}
                onWorkspaceMutated={(changedPath) => {
                  void refreshWorkspaceIndex(workspacePath);
                  if (changedPath) void reloadOpenFileFromDisk(changedPath);
                }}
                onLogOutput={logOutput}
                onNotify={notify}
              />
            </aside>
          </>
        )}
      </div>

      <StatusBar
        branch={gitStatus.branch}
        isGitRepo={gitStatus.isGitRepo}
        errorCount={errorCount}
        warningCount={warningCount}
        activeTab={activeTab}
        cursor={cursor}
        settings={settings}
        aiModelLabel={activeModelDisplayName}
        aiVariant={settings.aiDefaultVariant}
        onClickGit={() => {
          setShowLeftSidebar(true);
          setLeftView('git');
        }}
        onClickProblems={() => {
          setShowBottomPanel(true);
          setBottomTab('problems');
        }}
        onClickAi={() => setShowRightSidebar((v) => !v)}
        onChangeLanguage={(lang) => {
          if (!activeTabId) return;
          setTabs((prev) => prev.map((t) => (t.id === activeTabId ? { ...t, language: lang } : t)));
        }}
        onCycleTheme={cycleTheme}
      />

      <CommandPalette
        open={paletteState.open}
        initialMode={paletteState.mode}
        files={workspaceFiles}
        commands={commands}
        onClose={() => setPaletteState((s) => ({ ...s, open: false }))}
        onSelectFile={(filePath) => void openFile(filePath)}
      />

      <SettingsModal
        open={settingsModal.open}
        initialTab={settingsModal.tab}
        settings={settings}
        openCodeConfig={openCodeConfig}
        openCodePath={openCodePath}
        onClose={() => setSettingsModal((s) => ({ ...s, open: false }))}
        onUpdateSettings={updateSettings}
        onSaveOpenCode={handleSaveOpenCode}
        onNotify={notify}
      />

      <div className="toast-stack">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.level}`}>
            {t.message}
          </div>
        ))}
      </div>
    </div>
  );
};
