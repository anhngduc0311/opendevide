import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronRight,
  ChevronDown,
  Folder,
  FolderOpen,
  FilePlus,
  FolderPlus,
  RefreshCw,
  Minimize2,
  FolderInput,
} from 'lucide-react';
import type { FileEntry, GitFileChange } from '../types/ide';
import { getFileVisualMeta } from '../utils/fileIcons';

interface ExplorerPanelProps {
  workspacePath: string | null;
  activeFilePath: string | null;
  refreshSignal: number;
  gitFiles: GitFileChange[];
  recentWorkspaces: string[];
  onOpenFolder: () => void;
  onOpenWorkspacePath: (dirPath: string) => void;
  onOpenFile: (filePath: string) => void;
  onSplitOpenFile: (filePath: string) => void;
  onAttachFileToAi: (filePath: string) => void;
  onRefresh: () => void;
  onNotify: (msg: string, level?: 'info' | 'success' | 'error') => void;
}

interface ContextMenuState {
  x: number;
  y: number;
  entry: FileEntry | null;
}

interface CreatingState {
  parentDir: string;
  kind: 'file' | 'folder';
  depth: number;
}

export const ExplorerPanel: React.FC<ExplorerPanelProps> = ({
  workspacePath,
  activeFilePath,
  refreshSignal,
  gitFiles,
  recentWorkspaces,
  onOpenFolder,
  onOpenWorkspacePath,
  onOpenFile,
  onSplitOpenFile,
  onAttachFileToAi,
  onRefresh,
  onNotify,
}) => {
  const [childrenMap, setChildrenMap] = useState<Record<string, FileEntry[]>>({});
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [creating, setCreating] = useState<CreatingState | null>(null);
  const [createValue, setCreateValue] = useState('');
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  const gitMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const f of gitFiles) {
      map.set(f.path.toLowerCase(), f.label);
    }
    return map;
  }, [gitFiles]);

  const loadDirectory = useCallback(async (dirPath: string) => {
    try {
      const entries = await window.ide.fs.readDir(dirPath);
      setChildrenMap((prev) => ({ ...prev, [dirPath]: entries }));
    } catch (err) {
      console.error('Failed to read dir:', dirPath, err);
    }
  }, []);

  useEffect(() => {
    if (!workspacePath) {
      setChildrenMap({});
      setExpanded(new Set());
      return;
    }
    void loadDirectory(workspacePath);
    // Also refresh currently expanded subdirectories
    expanded.forEach((dir) => {
      if (dir !== workspacePath) {
        void loadDirectory(dir);
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspacePath, refreshSignal]);

  useEffect(() => {
    if (creating || renamingPath) {
      setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [creating, renamingPath]);

  useEffect(() => {
    const closeMenu = () => setContextMenu(null);
    window.addEventListener('click', closeMenu);
    return () => window.removeEventListener('click', closeMenu);
  }, []);

  const toggleFolder = async (entry: FileEntry) => {
    setSelectedPath(entry.path);
    const next = new Set(expanded);
    if (next.has(entry.path)) {
      next.delete(entry.path);
      setExpanded(next);
    } else {
      next.add(entry.path);
      setExpanded(next);
      await loadDirectory(entry.path);
    }
  };

  const getTargetParentDir = (): { dir: string; depth: number } | null => {
    if (!workspacePath) return null;
    if (!selectedPath) return { dir: workspacePath, depth: 0 };
    // Check if selectedPath is a directory
    for (const [parent, list] of Object.entries(childrenMap)) {
      const found = list.find((e) => e.path === selectedPath);
      if (found) {
        if (found.isDirectory) {
          const rel = found.path.slice(workspacePath.length).replace(/^[/\\]+/, '');
          const depth = rel ? rel.split(/[/\\]/).length : 0;
          return { dir: found.path, depth };
        }
        const rel = parent.slice(workspacePath.length).replace(/^[/\\]+/, '');
        const depth = rel ? rel.split(/[/\\]/).length : 0;
        return { dir: parent, depth };
      }
    }
    return { dir: workspacePath, depth: 0 };
  };

  const startCreating = async (kind: 'file' | 'folder', explicitParent?: string, explicitDepth?: number) => {
    if (!workspacePath) return;
    let parentDir = explicitParent;
    let depth = explicitDepth ?? 0;
    if (!parentDir) {
      const target = getTargetParentDir();
      if (!target) return;
      parentDir = target.dir;
      depth = target.depth;
    }
    if (parentDir !== workspacePath) {
      setExpanded((prev) => new Set(prev).add(parentDir!));
      await loadDirectory(parentDir);
    }
    setCreating({ parentDir, kind, depth });
    setCreateValue('');
  };

  const commitCreate = async () => {
    if (!creating) return;
    const name = createValue.trim();
    const { parentDir, kind } = creating;
    setCreating(null);
    setCreateValue('');
    if (!name) return;

    const sep = parentDir.includes('\\') ? '\\' : '/';
    const targetPath = `${parentDir}${parentDir.endsWith(sep) ? '' : sep}${name}`;
    const res = kind === 'file' ? await window.ide.fs.createFile(targetPath, '') : await window.ide.fs.createFolder(targetPath);
    if (!res.success) {
      onNotify(res.error || `Failed to create ${kind}`, 'error');
      return;
    }
    await loadDirectory(parentDir);
    onRefresh();
    if (kind === 'file') {
      onOpenFile(targetPath);
    }
  };

  const startRename = (entry: FileEntry) => {
    setRenamingPath(entry.path);
    setRenameValue(entry.name);
  };

  const commitRename = async (entry: FileEntry) => {
    const nextName = renameValue.trim();
    setRenamingPath(null);
    if (!nextName || nextName === entry.name) return;
    const idx = Math.max(entry.path.lastIndexOf('\\'), entry.path.lastIndexOf('/'));
    const parent = entry.path.slice(0, idx);
    const sep = entry.path.includes('\\') ? '\\' : '/';
    const nextPath = `${parent}${sep}${nextName}`;
    const res = await window.ide.fs.rename(entry.path, nextPath);
    if (!res.success) {
      onNotify(res.error || 'Rename failed', 'error');
      return;
    }
    await loadDirectory(parent);
    onRefresh();
  };

  const handleDelete = async (entry: FileEntry) => {
    const confirmed = window.confirm(`Delete "${entry.name}"? (Moves to Recycle Bin when available)`);
    if (!confirmed) return;
    const res = await window.ide.fs.delete(entry.path);
    if (!res.success) {
      onNotify(res.error || 'Delete failed', 'error');
      return;
    }
    onNotify(`Deleted ${entry.name}`, 'info');
    onRefresh();
  };

  const collapseAll = () => {
    setExpanded(new Set());
  };

  const workspaceTitle = workspacePath ? workspacePath.split(/[/\\]/).filter(Boolean).pop() || workspacePath : 'No Folder Open';

  const renderCreateRow = (depth: number) => (
    <div className="tree-row" style={{ paddingLeft: 10 + depth * 14 }}>
      <span className="tree-chevron">
        {creating?.kind === 'folder' ? <Folder size={14} color="#dcb67a" /> : <FilePlus size={13} />}
      </span>
      <input
        ref={inputRef}
        className="inline-rename-input"
        placeholder={creating?.kind === 'folder' ? 'folder-name' : 'file-name.ts'}
        value={createValue}
        onChange={(e) => setCreateValue(e.target.value)}
        onBlur={() => void commitCreate()}
        onKeyDown={(e) => {
          if (e.key === 'Enter') void commitCreate();
          if (e.key === 'Escape') setCreating(null);
        }}
      />
    </div>
  );

  const renderEntries = (dirPath: string, depth: number): React.ReactNode => {
    const entries = childrenMap[dirPath] ?? [];
    return (
      <>
        {creating && creating.parentDir === dirPath && renderCreateRow(depth)}
        {entries.map((entry) => {
          const isExp = expanded.has(entry.path);
          const isSelected = selectedPath === entry.path || activeFilePath === entry.path;
          const gitBadge = gitMap.get(entry.path.toLowerCase());
          const visual = entry.isDirectory ? null : getFileVisualMeta(entry.name);

          return (
            <React.Fragment key={entry.path}>
              <div
                className={`tree-row ${isSelected ? 'selected' : ''}`}
                style={{ paddingLeft: 10 + depth * 14 }}
                onClick={() => {
                  if (entry.isDirectory) {
                    void toggleFolder(entry);
                  } else {
                    setSelectedPath(entry.path);
                    onOpenFile(entry.path);
                  }
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setSelectedPath(entry.path);
                  setContextMenu({ x: e.clientX, y: e.clientY, entry });
                }}
              >
                <span className="tree-chevron">
                  {entry.isDirectory ? (isExp ? <ChevronDown size={14} /> : <ChevronRight size={14} />) : null}
                </span>

                {entry.isDirectory ? (
                  isExp ? (
                    <FolderOpen size={15} color="#dcb67a" style={{ flexShrink: 0 }} />
                  ) : (
                    <Folder size={15} color="#dcb67a" style={{ flexShrink: 0 }} />
                  )
                ) : (
                  <span className="file-badge" style={{ color: visual?.color }}>
                    {visual?.badge}
                  </span>
                )}

                {renamingPath === entry.path ? (
                  <input
                    ref={inputRef}
                    className="inline-rename-input"
                    value={renameValue}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => setRenameValue(e.target.value)}
                    onBlur={() => void commitRename(entry)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void commitRename(entry);
                      if (e.key === 'Escape') setRenamingPath(null);
                    }}
                  />
                ) : (
                  <span className="tree-name" title={entry.path}>
                    {entry.name}
                  </span>
                )}

                {gitBadge && <span className={`tree-git-badge git-${gitBadge}`}>{gitBadge}</span>}
              </div>

              {entry.isDirectory && isExp && renderEntries(entry.path, depth + 1)}
            </React.Fragment>
          );
        })}
      </>
    );
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
      <div className="panel-header">
        <span>Explorer</span>
        {workspacePath && (
          <div className="panel-header-actions">
            <button type="button" className="icon-btn" onClick={() => void startCreating('file')} title="New File">
              <FilePlus size={14} />
            </button>
            <button type="button" className="icon-btn" onClick={() => void startCreating('folder')} title="New Folder">
              <FolderPlus size={14} />
            </button>
            <button type="button" className="icon-btn" onClick={onRefresh} title="Refresh Explorer">
              <RefreshCw size={13} />
            </button>
            <button type="button" className="icon-btn" onClick={collapseAll} title="Collapse All Folders">
              <Minimize2 size={13} />
            </button>
          </div>
        )}
      </div>

      {!workspacePath ? (
        <div className="explorer-empty">
          <p>You have not yet opened a folder.</p>
          <button type="button" className="primary-btn" onClick={onOpenFolder}>
            <FolderInput size={14} />
            <span>Open Folder</span>
          </button>

          {recentWorkspaces.length > 0 && (
            <div style={{ marginTop: 12 }}>
              <div style={{ fontSize: 11, fontWeight: 600, textTransform: 'uppercase', marginBottom: 6 }}>Recent</div>
              {recentWorkspaces.slice(0, 6).map((dir) => (
                <button
                  key={dir}
                  type="button"
                  className="welcome-link"
                  style={{ fontSize: 12, padding: '4px 6px' }}
                  onClick={() => onOpenWorkspacePath(dir)}
                  title={dir}
                >
                  <Folder size={13} />
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {dir.split(/[/\\]/).filter(Boolean).pop() || dir}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      ) : (
        <>
          <div
            style={{
              height: 26,
              padding: '0 10px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              fontSize: 11.5,
              fontWeight: 700,
              textTransform: 'uppercase',
              letterSpacing: '0.03em',
              color: 'var(--text-bright)',
              borderBottom: '1px solid var(--border-subtle)',
              flexShrink: 0,
            }}
            title={workspacePath}
          >
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{workspaceTitle}</span>
            <button
              type="button"
              className="icon-btn"
              onClick={onOpenFolder}
              title="Switch Workspace Folder"
              style={{ width: 22, height: 22 }}
            >
              <FolderInput size={13} />
            </button>
          </div>

          <div
            className="explorer-content"
            onContextMenu={(e) => {
              e.preventDefault();
              setContextMenu({ x: e.clientX, y: e.clientY, entry: null });
            }}
          >
            {renderEntries(workspacePath, 0)}
          </div>
        </>
      )}

      {contextMenu && workspacePath && (
        <div
          className="context-menu"
          style={{
            left: Math.min(contextMenu.x, window.innerWidth - 210),
            top: Math.min(contextMenu.y, window.innerHeight - 260),
          }}
          onClick={(e) => e.stopPropagation()}
        >
          {contextMenu.entry && !contextMenu.entry.isDirectory && (
            <>
              <button
                type="button"
                className="menu-item"
                onClick={() => {
                  onOpenFile(contextMenu.entry!.path);
                  setContextMenu(null);
                }}
              >
                <span>Open</span>
              </button>
              <button
                type="button"
                className="menu-item"
                onClick={() => {
                  onSplitOpenFile(contextMenu.entry!.path);
                  setContextMenu(null);
                }}
              >
                <span>Open to the Side</span>
              </button>
              <button
                type="button"
                className="menu-item"
                onClick={() => {
                  onAttachFileToAi(contextMenu.entry!.path);
                  setContextMenu(null);
                }}
              >
                <span>Add File to AI Agent Context</span>
              </button>
              <div className="menu-sep" />
            </>
          )}

          <button
            type="button"
            className="menu-item"
            onClick={() => {
              const targetDir = contextMenu.entry
                ? contextMenu.entry.isDirectory
                  ? contextMenu.entry.path
                  : contextMenu.entry.path.slice(0, Math.max(contextMenu.entry.path.lastIndexOf('\\'), contextMenu.entry.path.lastIndexOf('/')))
                : workspacePath;
              setContextMenu(null);
              void startCreating('file', targetDir);
            }}
          >
            <span>New File...</span>
          </button>
          <button
            type="button"
            className="menu-item"
            onClick={() => {
              const targetDir = contextMenu.entry
                ? contextMenu.entry.isDirectory
                  ? contextMenu.entry.path
                  : contextMenu.entry.path.slice(0, Math.max(contextMenu.entry.path.lastIndexOf('\\'), contextMenu.entry.path.lastIndexOf('/')))
                : workspacePath;
              setContextMenu(null);
              void startCreating('folder', targetDir);
            }}
          >
            <span>New Folder...</span>
          </button>

          {contextMenu.entry && (
            <>
              <div className="menu-sep" />
              <button
                type="button"
                className="menu-item"
                onClick={() => {
                  const target = contextMenu.entry!;
                  setContextMenu(null);
                  startRename(target);
                }}
              >
                <span>Rename</span>
                <span className="menu-shortcut">F2</span>
              </button>
              <button
                type="button"
                className="menu-item"
                onClick={() => {
                  const target = contextMenu.entry!;
                  setContextMenu(null);
                  void handleDelete(target);
                }}
              >
                <span>Delete</span>
              </button>
              <div className="menu-sep" />
              <button
                type="button"
                className="menu-item"
                onClick={() => {
                  navigator.clipboard.writeText(contextMenu.entry!.path);
                  onNotify('Copied path to clipboard', 'info');
                  setContextMenu(null);
                }}
              >
                <span>Copy Path</span>
              </button>
              <button
                type="button"
                className="menu-item"
                onClick={() => {
                  void window.ide.fs.revealInExplorer(contextMenu.entry!.path);
                  setContextMenu(null);
                }}
              >
                <span>Reveal in File Explorer</span>
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
};
