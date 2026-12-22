export interface FileEntry {
  name: string;
  path: string;
  isDirectory: boolean;
  size: number;
  mtime: number;
}

export interface FlatFileEntry {
  path: string;
  relativePath: string;
  name: string;
}

export interface SearchMatch {
  line: number;
  column: number;
  length: number;
  lineText: string;
  matchText: string;
}

export interface FileSearchResult {
  filePath: string;
  relativePath: string;
  matches: SearchMatch[];
}

export interface GitFileChange {
  path: string;
  relativePath: string;
  indexStatus: string;
  workingStatus: string;
  staged: boolean;
  unstaged: boolean;
  untracked: boolean;
  label: string;
}

export interface GitStatusResult {
  isGitRepo: boolean;
  branch: string;
  ahead: number;
  behind: number;
  files: GitFileChange[];
  error?: string;
}

export interface OpenCodeModelConfig {
  name?: string;
  limit?: {
    context?: number;
    output?: number;
  };
  options?: Record<string, unknown>;
  variants?: Record<string, Record<string, unknown>>;
}

export interface OpenCodeProviderConfig {
  options?: {
    baseURL?: string;
    apiKey?: string;
    [key: string]: unknown;
  };
  models?: Record<string, OpenCodeModelConfig>;
}

export interface OpenCodeConfig {
  provider?: Record<string, OpenCodeProviderConfig>;
  agent?: Record<string, { options?: Record<string, unknown> }>;
  $schema?: string;
  [key: string]: unknown;
}

export interface IdeSettings {
  theme: 'dark-plus' | 'one-dark' | 'light-plus';
  fontSize: number;
  fontFamily: string;
  tabSize: number;
  wordWrap: 'off' | 'on';
  minimap: boolean;
  lineNumbers: 'on' | 'off' | 'relative';
  autoSave: 'off' | 'afterDelay';
  recentWorkspaces: string[];
  lastWorkspace: string | null;
  aiApiMode: 'responses' | 'chat_completions' | 'opencode_cli' | 'auto';
  aiProviderId: string;
  aiDefaultModel: string;
  aiDefaultVariant: string;
  aiAutoApproveCommands: boolean;
}

export interface EditorTab {
  id: string;
  kind: 'file' | 'diff';
  title: string;
  filePath: string;
  relativePath: string;
  language: string;
  content: string;
  savedContent: string;
  isDirty: boolean;
  isBinary?: boolean;
  eol?: 'CRLF' | 'LF';
  // For diff tabs
  diffOriginal?: string;
  diffModified?: string;
  diffSubtitle?: string;
}

export interface DiagnosticProblem {
  filePath: string;
  fileName: string;
  message: string;
  severity: 'error' | 'warning' | 'info';
  startLineNumber: number;
  startColumn: number;
  source?: string;
}

export type AgentMode = 'build' | 'plan' | 'ask';

export interface FileChangeRecord {
  path: string;
  relativePath: string;
  action: 'write' | 'edit' | 'delete';
  beforeContent: string;
  afterContent: string;
  existedBefore: boolean;
  reverted?: boolean;
}

export interface AiToolCallItem {
  toolCallId: string;
  name: string;
  args: Record<string, unknown>;
  status: 'running' | 'awaiting-approval' | 'completed' | 'error' | 'denied';
  result?: string;
  fileChange?: FileChangeRecord;
}

export interface AiMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  reasoning?: string;
  toolCalls?: AiToolCallItem[];
  timestamp: number;
  model?: string;
  variant?: string;
  usage?: { inputTokens: number; outputTokens: number };
  error?: string;
  isStreaming?: boolean;
  attachedLabels?: string[];
  attachedImages?: Array<{ name: string; dataUrl: string }>;
}

export interface AiChatSession {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  mode: AgentMode;
  model: string;
  variant: string;
  cliSessionId?: string;
  messages: AiMessage[];
}

export interface AttachedContextFile {
  path: string;
  relativePath: string;
  content?: string;
  isImage?: boolean;
  mimeType?: string;
  dataUrl?: string;
  selection?: {
    startLine: number;
    endLine: number;
    text: string;
  };
}

export interface OutputLogEntry {
  id: string;
  timestamp: string;
  source: string;
  message: string;
  level: 'info' | 'warn' | 'error';
}

export type LeftSidebarView = 'explorer' | 'search' | 'git';
export type BottomPanelTab = 'terminal' | 'problems' | 'output';

export interface IdeBridge {
  window: {
    minimize: () => Promise<void>;
    maximize: () => Promise<boolean>;
    close: () => Promise<void>;
    isMaximized: () => Promise<boolean>;
    onMaximizedChange: (cb: (val: boolean) => void) => () => void;
  };
  dialog: {
    openFolder: () => Promise<string | null>;
    openFile: () => Promise<string | null>;
    saveFile: (defaultPath?: string) => Promise<string | null>;
  };
  fs: {
    readDir: (dirPath: string) => Promise<FileEntry[]>;
    listAllFiles: (rootPath: string) => Promise<FlatFileEntry[]>;
    readFile: (filePath: string) => Promise<{ content: string; isBinary: boolean; size: number; eol: 'CRLF' | 'LF' }>;
    writeFile: (filePath: string, content: string) => Promise<{ success: boolean; error?: string }>;
    createFile: (filePath: string, content?: string) => Promise<{ success: boolean; error?: string }>;
    createFolder: (dirPath: string) => Promise<{ success: boolean; error?: string }>;
    rename: (oldPath: string, newPath: string) => Promise<{ success: boolean; error?: string }>;
    delete: (targetPath: string) => Promise<{ success: boolean; error?: string }>;
    revealInExplorer: (targetPath: string) => Promise<void>;
    search: (
      rootPath: string,
      options: {
        query: string;
        isRegex?: boolean;
        caseSensitive?: boolean;
        wholeWord?: boolean;
        includePattern?: string;
        excludePattern?: string;
        maxResults?: number;
      }
    ) => Promise<{ results: FileSearchResult[]; totalMatches: number; truncated: boolean; error?: string }>;
    replace: (
      rootPath: string,
      options: {
        query: string;
        replacement: string;
        isRegex?: boolean;
        caseSensitive?: boolean;
        wholeWord?: boolean;
        includePattern?: string;
        excludePattern?: string;
        filePaths?: string[];
      }
    ) => Promise<{ filesChanged: number; replacements: number; changedPaths: string[]; error?: string }>;
    watch: (rootPath: string) => Promise<boolean>;
    unwatch: () => Promise<boolean>;
    onWorkspaceChanged: (cb: (payload: { rootPath: string; changedPath?: string }) => void) => () => void;
  };
  git: {
    status: (cwd: string) => Promise<GitStatusResult>;
    diff: (cwd: string, relativePath: string, staged?: boolean) => Promise<{ original: string; modified: string }>;
    stage: (cwd: string, relativePath: string) => Promise<{ success: boolean; error?: string }>;
    stageAll: (cwd: string) => Promise<{ success: boolean; error?: string }>;
    unstage: (cwd: string, relativePath: string) => Promise<{ success: boolean; error?: string }>;
    discard: (cwd: string, relativePath: string, untracked: boolean) => Promise<{ success: boolean; error?: string }>;
    commit: (cwd: string, message: string) => Promise<{ success: boolean; stdout?: string; error?: string }>;
    init: (cwd: string) => Promise<{ success: boolean; error?: string }>;
  };
  terminal: {
    create: (options: { id: string; cwd?: string; cols?: number; rows?: number; profile?: string }) => Promise<{
      id: string;
      title: string;
      shell: string;
      mode: 'pty' | 'spawn';
    }>;
    write: (id: string, data: string) => void;
    resize: (id: string, cols: number, rows: number) => void;
    kill: (id: string) => Promise<boolean>;
    onData: (cb: (payload: { id: string; data: string }) => void) => () => void;
    onExit: (cb: (payload: { id: string; exitCode: number }) => void) => () => void;
  };
  config: {
    loadSettings: () => Promise<IdeSettings>;
    saveSettings: (partial: Partial<IdeSettings>) => Promise<IdeSettings>;
    addRecentWorkspace: (workspacePath: string) => Promise<IdeSettings>;
    loadOpenCode: () => Promise<{ config: OpenCodeConfig; configPath: string; exists: boolean }>;
    saveOpenCode: (config: OpenCodeConfig) => Promise<{ success: boolean; configPath: string; error?: string }>;
    loadChats: () => Promise<AiChatSession[]>;
    saveChats: (chats: AiChatSession[]) => Promise<boolean>;
  };
  ai: {
    runChat: (request: {
      runId: string;
      mode: AgentMode;
      model: string;
      providerId?: string;
      variant?: string;
      workspacePath: string | null;
      messages: Array<{ role: 'user' | 'assistant'; content: string }>;
      attachedFiles?: AttachedContextFile[];
      autoApproveCommands?: boolean;
      cliSessionId?: string;
    }) => Promise<{ started: boolean }>;
    cancelRun: (runId: string) => Promise<boolean>;
    approveTool: (toolCallId: string, approved: boolean) => Promise<boolean>;
    inlineEdit: (params: {
      model: string;
      providerId?: string;
      variant?: string;
      language: string;
      filePath: string;
      selectedCode: string;
      surroundingContext: string;
      instruction: string;
    }) => Promise<{ success: boolean; code?: string; error?: string }>;
    testConnection: (
      baseURL?: string,
      apiKey?: string,
      providerId?: string
    ) => Promise<{
      ok: boolean;
      status: number;
      latencyMs: number;
      modelsCount: number;
      models?: Array<{ id: string; name: string }>;
      error?: string;
    }>;
    revertChange: (change: FileChangeRecord) => Promise<{ success: boolean; error?: string }>;
    onEvent: (cb: (event: Record<string, unknown>) => void) => () => void;
  };
  app: {
    getPlatform: () => string;
    openExternal: (url: string) => Promise<void>;
  };
}

declare global {
  interface Window {
    ide: IdeBridge;
  }
}
