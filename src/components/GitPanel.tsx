import React, { useState } from 'react';
import { RefreshCw, Plus, Minus, Undo2, Check, GitBranch, FolderGit2 } from 'lucide-react';
import type { GitFileChange, GitStatusResult } from '../types/ide';

interface GitPanelProps {
  workspacePath: string | null;
  gitStatus: GitStatusResult;
  onRefresh: () => void;
  onOpenDiff: (file: GitFileChange, staged: boolean) => void;
  onNotify: (msg: string, level?: 'info' | 'success' | 'error') => void;
}

export const GitPanel: React.FC<GitPanelProps> = ({
  workspacePath,
  gitStatus,
  onRefresh,
  onOpenDiff,
  onNotify,
}) => {
  const [commitMessage, setCommitMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const stagedFiles = gitStatus.files.filter((f) => f.staged);
  const unstagedFiles = gitStatus.files.filter((f) => f.unstaged);

  const handleStage = async (e: React.MouseEvent, file: GitFileChange) => {
    e.stopPropagation();
    if (!workspacePath) return;
    const res = await window.ide.git.stage(workspacePath, file.relativePath);
    if (!res.success) onNotify(res.error || 'Failed to stage file', 'error');
    onRefresh();
  };

  const handleStageAll = async () => {
    if (!workspacePath) return;
    const res = await window.ide.git.stageAll(workspacePath);
    if (!res.success) onNotify(res.error || 'Failed to stage all', 'error');
    onRefresh();
  };

  const handleUnstage = async (e: React.MouseEvent, file: GitFileChange) => {
    e.stopPropagation();
    if (!workspacePath) return;
    const res = await window.ide.git.unstage(workspacePath, file.relativePath);
    if (!res.success) onNotify(res.error || 'Failed to unstage file', 'error');
    onRefresh();
  };

  const handleDiscard = async (e: React.MouseEvent, file: GitFileChange) => {
    e.stopPropagation();
    if (!workspacePath) return;
    const ok = window.confirm(`Discard changes in "${file.relativePath}"? This cannot be undone.`);
    if (!ok) return;
    const res = await window.ide.git.discard(workspacePath, file.relativePath, file.untracked);
    if (!res.success) onNotify(res.error || 'Failed to discard changes', 'error');
    else onNotify(`Discarded changes in ${file.relativePath}`, 'info');
    onRefresh();
  };

  const handleCommit = async () => {
    if (!workspacePath || !commitMessage.trim()) return;
    setBusy(true);
    try {
      if (stagedFiles.length === 0 && unstagedFiles.length > 0) {
        await window.ide.git.stageAll(workspacePath);
      }
      const res = await window.ide.git.commit(workspacePath, commitMessage);
      if (!res.success) {
        onNotify(res.error || 'Commit failed', 'error');
      } else {
        setCommitMessage('');
        onNotify('Committed changes successfully.', 'success');
      }
      onRefresh();
    } finally {
      setBusy(false);
    }
  };

  const handleInitRepo = async () => {
    if (!workspacePath) return;
    const res = await window.ide.git.init(workspacePath);
    if (!res.success) onNotify(res.error || 'git init failed', 'error');
    else onNotify('Initialized Git repository.', 'success');
    onRefresh();
  };

  return (
    <div className="git-panel">
      <div className="panel-header">
        <span>Source Control</span>
        <div className="panel-header-actions">
          <button type="button" className="icon-btn" onClick={onRefresh} title="Refresh Git Status">
            <RefreshCw size={13} />
          </button>
        </div>
      </div>

      {!workspacePath ? (
        <div className="explorer-empty">Open a workspace folder to view Git changes.</div>
      ) : !gitStatus.isGitRepo ? (
        <div className="explorer-empty">
          <p>The current folder is not a Git repository.</p>
          <button type="button" className="primary-btn" onClick={() => void handleInitRepo()}>
            <FolderGit2 size={14} />
            <span>Initialize Repository</span>
          </button>
        </div>
      ) : (
        <>
          <div className="git-commit-box">
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--text-secondary)' }}>
              <GitBranch size={13} />
              <strong style={{ color: 'var(--text-bright)' }}>{gitStatus.branch || 'main'}</strong>
              {(gitStatus.ahead > 0 || gitStatus.behind > 0) && (
                <span>
                  ↑{gitStatus.ahead} ↓{gitStatus.behind}
                </span>
              )}
            </div>

            <textarea
              placeholder="Commit message (Ctrl+Enter to commit)"
              value={commitMessage}
              onChange={(e) => setCommitMessage(e.target.value)}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                  void handleCommit();
                }
              }}
            />

            <button
              type="button"
              className="primary-btn"
              disabled={busy || !commitMessage.trim() || gitStatus.files.length === 0}
              onClick={() => void handleCommit()}
            >
              <Check size={14} />
              <span>{stagedFiles.length > 0 ? `Commit (${stagedFiles.length} staged)` : 'Stage All & Commit'}</span>
            </button>
          </div>

          <div style={{ flex: 1, overflowY: 'auto' }}>
            {stagedFiles.length > 0 && (
              <div>
                <div className="git-section-title">
                  <span>Staged Changes ({stagedFiles.length})</span>
                </div>
                {stagedFiles.map((file) => (
                  <div
                    key={`staged-${file.relativePath}`}
                    className="git-file-row"
                    onClick={() => onOpenDiff(file, true)}
                    title={`Open diff: ${file.relativePath}`}
                  >
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {file.relativePath}
                    </span>
                    <div className="git-file-actions">
                      <button
                        type="button"
                        className="icon-btn"
                        style={{ width: 20, height: 20 }}
                        onClick={(e) => void handleUnstage(e, file)}
                        title="Unstage"
                      >
                        <Minus size={12} />
                      </button>
                      <span className={`tree-git-badge git-${file.label}`}>{file.label}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div>
              <div className="git-section-title">
                <span>Changes ({unstagedFiles.length})</span>
                {unstagedFiles.length > 0 && (
                  <button
                    type="button"
                    className="icon-btn"
                    style={{ width: 20, height: 20 }}
                    onClick={() => void handleStageAll()}
                    title="Stage All Changes"
                  >
                    <Plus size={13} />
                  </button>
                )}
              </div>

              {unstagedFiles.length === 0 && stagedFiles.length === 0 && (
                <div style={{ padding: '10px 12px', fontSize: 12, color: 'var(--text-secondary)' }}>
                  Working tree clean — no changes.
                </div>
              )}

              {unstagedFiles.map((file) => (
                <div
                  key={`unstaged-${file.relativePath}`}
                  className="git-file-row"
                  onClick={() => onOpenDiff(file, false)}
                  title={`Open diff: ${file.relativePath}`}
                >
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {file.relativePath}
                  </span>
                  <div className="git-file-actions">
                    <button
                      type="button"
                      className="icon-btn"
                      style={{ width: 20, height: 20 }}
                      onClick={(e) => void handleDiscard(e, file)}
                      title="Discard Changes"
                    >
                      <Undo2 size={12} />
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      style={{ width: 20, height: 20 }}
                      onClick={(e) => void handleStage(e, file)}
                      title="Stage Changes"
                    >
                      <Plus size={12} />
                    </button>
                    <span className={`tree-git-badge git-${file.label}`}>{file.label}</span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  );
};
