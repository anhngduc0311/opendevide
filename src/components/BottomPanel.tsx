import React, { useEffect, useRef, useState } from 'react';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import '@xterm/xterm/css/xterm.css';
import {
  Plus,
  Trash2,
  X,
  AlertCircle,
  AlertTriangle,
  Terminal as TerminalIcon,
  Eraser,
} from 'lucide-react';
import type { BottomPanelTab, DiagnosticProblem, OutputLogEntry } from '../types/ide';

interface BottomPanelProps {
  activeTab: BottomPanelTab;
  workspacePath: string | null;
  workspaceReady: boolean;
  theme: 'dark-plus' | 'one-dark' | 'light-plus';
  problems: DiagnosticProblem[];
  outputLogs: OutputLogEntry[];
  newTerminalSignal: number;
  onSelectTab: (tab: BottomPanelTab) => void;
  onClose: () => void;
  onJumpToProblem: (problem: DiagnosticProblem) => void;
  onClearOutput: () => void;
}

interface TermSessionItem {
  id: string;
  title: string;
  profile: 'powershell' | 'cmd' | 'bash';
  clearToken: number;
}

function getXtermTheme(theme: 'dark-plus' | 'one-dark' | 'light-plus') {
  if (theme === 'light-plus') {
    return {
      background: '#ffffff',
      foreground: '#1f2328',
      cursor: '#007acc',
      selectionBackground: '#add6ff',
    };
  }
  if (theme === 'one-dark') {
    return {
      background: '#282c34',
      foreground: '#abb2bf',
      cursor: '#528bff',
      selectionBackground: '#3e4451',
    };
  }
  return {
    background: '#1e1e1e',
    foreground: '#cccccc',
    cursor: '#aeafad',
    selectionBackground: '#264f78',
  };
}

interface TerminalPaneProps {
  session: TermSessionItem;
  visible: boolean;
  workspacePath: string | null;
  theme: 'dark-plus' | 'one-dark' | 'light-plus';
  onTitleChange: (id: string, title: string) => void;
}

const TerminalPane: React.FC<TerminalPaneProps> = ({
  session,
  visible,
  workspacePath,
  theme,
  onTitleChange,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<XTerm | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const onTitleChangeRef = useRef(onTitleChange);
  onTitleChangeRef.current = onTitleChange;

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    let disposed = false;

    const term = new XTerm({
      cursorBlink: true,
      fontSize: 13,
      fontFamily: "'Cascadia Code', 'JetBrains Mono', Consolas, monospace",
      theme: getXtermTheme(theme),
      allowProposedApi: true,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.loadAddon(new WebLinksAddon());
    term.open(el);

    termRef.current = term;
    fitRef.current = fit;

    const safeFit = () => {
      if (disposed || !el.offsetWidth || !el.offsetHeight) return;
      try {
        fit.fit();
        window.ide.terminal.resize(session.id, term.cols, term.rows);
      } catch {
        // ignore layout race
      }
    };

    const offData = window.ide.terminal.onData(({ id, data }) => {
      if (!disposed && id === session.id) {
        term.write(data);
      }
    });

    const offExit = window.ide.terminal.onExit(({ id, exitCode }) => {
      if (!disposed && id === session.id) {
        term.write(`\r\n\x1b[90m[Process exited with code ${exitCode}]\x1b[0m\r\n`);
      }
    });

    const dataDisp = term.onData((data) => {
      window.ide.terminal.write(session.id, data);
    });

    const ro = new ResizeObserver(() => safeFit());
    ro.observe(el);

    setTimeout(() => safeFit(), 20);

    void window.ide.terminal
      .create({
        id: session.id,
        cwd: workspacePath ?? undefined,
        cols: term.cols || 100,
        rows: term.rows || 24,
        profile: session.profile,
      })
      .then((created) => {
        if (!disposed) {
          onTitleChangeRef.current(session.id, created.title);
          safeFit();
        }
      });

    return () => {
      disposed = true;
      ro.disconnect();
      dataDisp.dispose();
      offData();
      offExit();
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
      void window.ide.terminal.kill(session.id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.id]);

  useEffect(() => {
    if (termRef.current) {
      termRef.current.options.theme = getXtermTheme(theme);
    }
  }, [theme]);

  useEffect(() => {
    if (session.clearToken > 0) {
      termRef.current?.clear();
    }
  }, [session.clearToken]);

  useEffect(() => {
    if (visible && termRef.current && fitRef.current) {
      setTimeout(() => {
        try {
          fitRef.current?.fit();
          if (termRef.current) {
            window.ide.terminal.resize(session.id, termRef.current.cols, termRef.current.rows);
            termRef.current.focus();
          }
        } catch {
          // ignore
        }
      }, 30);
    }
  }, [visible, session.id]);

  return <div ref={containerRef} className={`terminal-instance ${visible ? '' : 'hidden'}`} />;
};

export const BottomPanel: React.FC<BottomPanelProps> = ({
  activeTab,
  workspacePath,
  workspaceReady,
  theme,
  problems,
  outputLogs,
  newTerminalSignal,
  onSelectTab,
  onClose,
  onJumpToProblem,
  onClearOutput,
}) => {
  const [sessions, setSessions] = useState<TermSessionItem[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [profile, setProfile] = useState<'powershell' | 'cmd' | 'bash'>('powershell');
  const counterRef = useRef(0);

  const createSession = (chosenProfile: 'powershell' | 'cmd' | 'bash' = profile) => {
    const id = `term_${Date.now()}_${++counterRef.current}`;
    const label = chosenProfile === 'cmd' ? 'CMD' : chosenProfile === 'bash' ? 'Git Bash' : 'PowerShell';
    setSessions((prev) => [...prev, { id, title: label, profile: chosenProfile, clearToken: 0 }]);
    setActiveSessionId(id);
  };

  const killSession = (id: string) => {
    setSessions((prev) => {
      const next = prev.filter((s) => s.id !== id);
      if (activeSessionId === id) {
        setActiveSessionId(next.length > 0 ? next[next.length - 1].id : null);
      }
      return next;
    });
  };

  const clearActiveSession = () => {
    if (!activeSessionId) return;
    setSessions((prev) =>
      prev.map((s) => (s.id === activeSessionId ? { ...s, clearToken: s.clearToken + 1 } : s))
    );
  };

  useEffect(() => {
    if (workspaceReady && activeTab === 'terminal' && sessions.length === 0) {
      createSession(profile);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, workspaceReady]);

  useEffect(() => {
    if (newTerminalSignal > 0) {
      createSession(profile);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [newTerminalSignal]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
      <div className="bottom-panel-header">
        <div className="bottom-tabs">
          <button
            type="button"
            className={`bottom-tab ${activeTab === 'terminal' ? 'active' : ''}`}
            onClick={() => onSelectTab('terminal')}
          >
            <span>Terminal</span>
            {sessions.length > 0 && <span className="pill-count">{sessions.length}</span>}
          </button>

          <button
            type="button"
            className={`bottom-tab ${activeTab === 'problems' ? 'active' : ''}`}
            onClick={() => onSelectTab('problems')}
          >
            <span>Problems</span>
            <span className="pill-count">{problems.length}</span>
          </button>

          <button
            type="button"
            className={`bottom-tab ${activeTab === 'output' ? 'active' : ''}`}
            onClick={() => onSelectTab('output')}
          >
            <span>Output</span>
          </button>
        </div>

        <div className="panel-header-actions">
          {activeTab === 'terminal' && (
            <>
              <select
                value={profile}
                onChange={(e) => setProfile(e.target.value as 'powershell' | 'cmd' | 'bash')}
                style={{ height: 22, fontSize: 11, padding: '0 6px', marginRight: 4 }}
                title="Default Shell Profile"
              >
                <option value="powershell">PowerShell</option>
                <option value="cmd">Command Prompt</option>
                <option value="bash">Git Bash</option>
              </select>
              <button
                type="button"
                className="icon-btn"
                onClick={() => createSession(profile)}
                title="New Terminal"
              >
                <Plus size={14} />
              </button>
              {activeSessionId && (
                <>
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={clearActiveSession}
                    title="Clear Terminal"
                  >
                    <Eraser size={13} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => killSession(activeSessionId)}
                    title="Kill Active Terminal"
                  >
                    <Trash2 size={13} />
                  </button>
                </>
              )}
            </>
          )}

          {activeTab === 'output' && (
            <button type="button" className="icon-btn" onClick={onClearOutput} title="Clear Output">
              <Eraser size={13} />
            </button>
          )}

          <button type="button" className="icon-btn" onClick={onClose} title="Close Panel (Ctrl+`)">
            <X size={14} />
          </button>
        </div>
      </div>

      <div className="bottom-panel-body">
        <div
          className="terminal-workspace"
          style={{ display: activeTab === 'terminal' ? 'flex' : 'none' }}
        >
          <div className="terminal-canvas-wrap">
            {sessions.map((s) => (
              <TerminalPane
                key={s.id}
                session={s}
                visible={activeTab === 'terminal' && s.id === activeSessionId}
                workspacePath={workspacePath}
                theme={theme}
                onTitleChange={(id, title) =>
                  setSessions((prev) => prev.map((item) => (item.id === id ? { ...item, title } : item)))
                }
              />
            ))}
          </div>

          <div className="terminal-sidebar">
            {sessions.map((s) => (
              <div
                key={s.id}
                className={`terminal-session-item ${s.id === activeSessionId ? 'active' : ''}`}
                onClick={() => setActiveSessionId(s.id)}
              >
                <span style={{ display: 'flex', alignItems: 'center', gap: 5, overflow: 'hidden' }}>
                  <TerminalIcon size={12} style={{ flexShrink: 0 }} />
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.title}</span>
                </span>
                <button
                  type="button"
                  className="icon-btn"
                  style={{ width: 18, height: 18 }}
                  onClick={(e) => {
                    e.stopPropagation();
                    killSession(s.id);
                  }}
                >
                  <X size={11} />
                </button>
              </div>
            ))}
          </div>
        </div>

        {activeTab === 'problems' && (
          <div className="problems-list">
            {problems.length === 0 ? (
              <div style={{ padding: '12px 16px', color: 'var(--text-secondary)' }}>
                No problems have been detected in open editors.
              </div>
            ) : (
              problems.map((p, idx) => (
                <div
                  key={`${p.filePath}-${p.startLineNumber}-${idx}`}
                  className="problem-row"
                  onClick={() => onJumpToProblem(p)}
                >
                  {p.severity === 'error' ? (
                    <AlertCircle size={14} color="var(--error)" style={{ flexShrink: 0 }} />
                  ) : (
                    <AlertTriangle size={14} color="var(--warning)" style={{ flexShrink: 0 }} />
                  )}
                  <span style={{ flex: 1, color: 'var(--text-bright)' }}>{p.message}</span>
                  <span style={{ color: 'var(--text-secondary)', fontSize: 11.5 }}>
                    {p.fileName} [{p.startLineNumber}, {p.startColumn}]
                  </span>
                </div>
              ))
            )}
          </div>
        )}

        {activeTab === 'output' && (
          <div className="output-list">
            {outputLogs.length === 0 ? (
              <div style={{ padding: '12px 16px', color: 'var(--text-secondary)' }}>
                No output messages yet.
              </div>
            ) : (
              outputLogs.map((log) => (
                <div key={log.id} className="output-row">
                  <span style={{ color: 'var(--text-muted)' }}>[{log.timestamp}]</span>
                  <span style={{ color: 'var(--ai-accent)' }}>[{log.source}]</span>
                  <span
                    style={{
                      color:
                        log.level === 'error'
                          ? 'var(--error)'
                          : log.level === 'warn'
                          ? 'var(--warning)'
                          : 'var(--text-primary)',
                    }}
                  >
                    {log.message}
                  </span>
                </div>
              ))
            )}
          </div>
        )}
      </div>
    </div>
  );
};
