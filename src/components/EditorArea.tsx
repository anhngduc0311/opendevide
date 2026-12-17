import React, {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import * as monaco from 'monaco-editor';
import {
  X,
  Columns2,
  Save,
  Sparkles,
  FolderOpen,
  FilePlus,
  Terminal,
  Settings,
  ChevronRight,
  Loader2,
  Check,
  MessageSquarePlus,
} from 'lucide-react';
import type { DiagnosticProblem, EditorTab, IdeSettings } from '../types/ide';
import { getMonacoThemeName } from '../monacoSetup';
import { getFileVisualMeta } from '../utils/fileIcons';

export interface EditorSelectionInfo {
  filePath: string;
  relativePath: string;
  startLine: number;
  endLine: number;
  text: string;
}

export interface EditorAreaHandle {
  jumpTo: (line: number, column: number) => void;
  insertAtCursor: (text: string) => void;
  replaceAllContent: (text: string) => void;
  getSelection: () => EditorSelectionInfo | null;
  triggerInlineAiEdit: () => void;
  focusEditor: () => void;
}

interface EditorAreaProps {
  tabs: EditorTab[];
  activeTabId: string | null;
  splitTabId: string | null;
  settings: IdeSettings;
  aiProviderId: string;
  aiModel: string;
  aiVariant: string;
  recentWorkspaces: string[];
  onSelectTab: (id: string) => void;
  onCloseTab: (id: string) => void;
  onCloseSplit: () => void;
  onSplitRight: () => void;
  onChangeContent: (tabId: string, content: string) => void;
  onSaveTab: (tabId: string) => void;
  onCursorChange: (pos: { lineNumber: number; column: number }) => void;
  onDiagnosticsChange: (problems: DiagnosticProblem[]) => void;
  onOpenFolder: () => void;
  onOpenWorkspacePath: (dirPath: string) => void;
  onNewUntitledFile: () => void;
  onToggleTerminal: () => void;
  onOpenSettings: (tab?: 'editor' | 'ai') => void;
  onSendSelectionToAi: (selection: EditorSelectionInfo) => void;
  onNotify: (msg: string, level?: 'info' | 'success' | 'error') => void;
}

interface InlineAiState {
  open: boolean;
  range: monaco.IRange;
  selectedCode: string;
  instruction: string;
  loading: boolean;
  previewCode: string | null;
  error: string | null;
}

function getModelUri(tab: EditorTab): monaco.Uri {
  if (tab.id.startsWith('untitled:')) {
    return monaco.Uri.from({ scheme: 'untitled', path: `/${tab.title}` });
  }
  return monaco.Uri.file(tab.filePath);
}

export const EditorArea = forwardRef<EditorAreaHandle, EditorAreaProps>(
  (
    {
      tabs,
      activeTabId,
      splitTabId,
      settings,
      aiProviderId,
      aiModel,
      aiVariant,
      recentWorkspaces,
      onSelectTab,
      onCloseTab,
      onCloseSplit,
      onSplitRight,
      onChangeContent,
      onSaveTab,
      onCursorChange,
      onDiagnosticsChange,
      onOpenFolder,
      onOpenWorkspacePath,
      onNewUntitledFile,
      onToggleTerminal,
      onOpenSettings,
      onSendSelectionToAi,
      onNotify,
    },
    ref
  ) => {
    const primaryContainerRef = useRef<HTMLDivElement>(null);
    const diffContainerRef = useRef<HTMLDivElement>(null);
    const splitContainerRef = useRef<HTMLDivElement>(null);

    const primaryEditorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
    const diffEditorRef = useRef<monaco.editor.IStandaloneDiffEditor | null>(null);
    const splitEditorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);

    const suppressChangeRef = useRef(false);
    const activeTabRef = useRef<EditorTab | null>(null);
    const splitTabRef = useRef<EditorTab | null>(null);
    const onChangeContentRef = useRef(onChangeContent);
    const onSaveTabRef = useRef(onSaveTab);
    const onCursorChangeRef = useRef(onCursorChange);
    const onSendSelectionToAiRef = useRef(onSendSelectionToAi);

    const [inlineAi, setInlineAi] = useState<InlineAiState | null>(null);
    const inlineInputRef = useRef<HTMLInputElement>(null);

    const activeTab = tabs.find((t) => t.id === activeTabId) ?? null;
    const splitTab = splitTabId ? tabs.find((t) => t.id === splitTabId && t.kind === 'file') ?? null : null;

    activeTabRef.current = activeTab;
    splitTabRef.current = splitTab;
    onChangeContentRef.current = onChangeContent;
    onSaveTabRef.current = onSaveTab;
    onCursorChangeRef.current = onCursorChange;
    onSendSelectionToAiRef.current = onSendSelectionToAi;

    const getOrCreateModel = (tab: EditorTab): monaco.editor.ITextModel => {
      const uri = getModelUri(tab);
      let model = monaco.editor.getModel(uri);
      if (!model) {
        model = monaco.editor.createModel(tab.content, tab.language, uri);
      } else {
        if (model.getLanguageId() !== tab.language) {
          monaco.editor.setModelLanguage(model, tab.language);
        }
        if (model.getValue() !== tab.content) {
          suppressChangeRef.current = true;
          model.setValue(tab.content);
          suppressChangeRef.current = false;
        }
      }
      return model;
    };

    const openInlineAiOverlay = () => {
      const editor = primaryEditorRef.current;
      const tab = activeTabRef.current;
      if (!editor || !tab || tab.kind !== 'file' || tab.isBinary) return;
      const model = editor.getModel();
      if (!model) return;
      let sel = editor.getSelection();
      if (!sel || sel.isEmpty()) {
        const line = editor.getPosition()?.lineNumber ?? 1;
        sel = new monaco.Selection(line, 1, line, model.getLineMaxColumn(line));
      }
      const selectedCode = model.getValueInRange(sel);
      setInlineAi({
        open: true,
        range: sel,
        selectedCode,
        instruction: '',
        loading: false,
        previewCode: null,
        error: null,
      });
      setTimeout(() => inlineInputRef.current?.focus(), 30);
    };

    // Global diagnostics listener
    useEffect(() => {
      const updateMarkers = () => {
        const markers = monaco.editor.getModelMarkers({});
        const problems: DiagnosticProblem[] = markers
          .filter((m) => m.severity >= monaco.MarkerSeverity.Warning)
          .map((m) => {
            const filePath = m.resource.path.replace(/^\/([A-Za-z]:)/, '$1').replace(/\//g, '\\');
            const fileName = filePath.split(/[/\\]/).pop() || filePath;
            return {
              filePath,
              fileName,
              message: m.message,
              severity: m.severity === monaco.MarkerSeverity.Error ? 'error' : 'warning',
              startLineNumber: m.startLineNumber,
              startColumn: m.startColumn,
              source: m.source,
            };
          });
        onDiagnosticsChange(problems);
      };

      const disposable = monaco.editor.onDidChangeMarkers(() => updateMarkers());
      updateMarkers();
      return () => disposable.dispose();
    }, [onDiagnosticsChange]);

    // Mount primary Monaco code editor once when a file tab is active
    useEffect(() => {
      if (!activeTab || activeTab.kind !== 'file' || activeTab.isBinary) {
        if (primaryEditorRef.current) {
          primaryEditorRef.current.dispose();
          primaryEditorRef.current = null;
        }
        return;
      }

      if (!primaryContainerRef.current) return;

      if (!primaryEditorRef.current) {
        const editor = monaco.editor.create(primaryContainerRef.current, {
          theme: getMonacoThemeName(settings.theme),
          fontSize: settings.fontSize,
          fontFamily: settings.fontFamily,
          tabSize: settings.tabSize,
          wordWrap: settings.wordWrap,
          minimap: { enabled: settings.minimap },
          lineNumbers: settings.lineNumbers,
          automaticLayout: true,
          smoothScrolling: true,
          cursorBlinking: 'smooth',
          bracketPairColorization: { enabled: true },
          guides: { indentation: true, bracketPairs: true },
          scrollBeyondLastLine: false,
          renderWhitespace: 'selection',
          padding: { top: 8 },
        });

        editor.onDidChangeModelContent(() => {
          if (suppressChangeRef.current) return;
          const tab = activeTabRef.current;
          const model = editor.getModel();
          if (tab && tab.kind === 'file' && model) {
            onChangeContentRef.current(tab.id, model.getValue());
          }
        });

        editor.onDidChangeCursorPosition((e) => {
          onCursorChangeRef.current({
            lineNumber: e.position.lineNumber,
            column: e.position.column,
          });
        });

        editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
          if (activeTabRef.current) onSaveTabRef.current(activeTabRef.current.id);
        });

        editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyK, () => {
          openInlineAiOverlay();
        });

        editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyL, () => {
          const tab = activeTabRef.current;
          const model = editor.getModel();
          const sel = editor.getSelection();
          if (!tab || !model || !sel || sel.isEmpty()) return;
          onSendSelectionToAiRef.current({
            filePath: tab.filePath,
            relativePath: tab.relativePath,
            startLine: sel.startLineNumber,
            endLine: sel.endLineNumber,
            text: model.getValueInRange(sel),
          });
        });

        primaryEditorRef.current = editor;
      }

      const model = getOrCreateModel(activeTab);
      if (primaryEditorRef.current.getModel() !== model) {
        primaryEditorRef.current.setModel(model);
      }
      primaryEditorRef.current.focus();
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [activeTab?.id, activeTab?.kind, activeTab?.isBinary, activeTab?.language]);

    // Sync external content changes (e.g. AI agent edit or disk reload) into Monaco model
    useEffect(() => {
      if (!activeTab || activeTab.kind !== 'file' || activeTab.isBinary) return;
      const uri = getModelUri(activeTab);
      const model = monaco.editor.getModel(uri);
      if (model && model.getValue() !== activeTab.content) {
        suppressChangeRef.current = true;
        model.setValue(activeTab.content);
        suppressChangeRef.current = false;
      }
    }, [activeTab?.content, activeTab?.id]);

    // Mount / update Monaco Diff Editor when a diff tab is active
    useEffect(() => {
      if (!activeTab || activeTab.kind !== 'diff') {
        if (diffEditorRef.current) {
          const m = diffEditorRef.current.getModel();
          diffEditorRef.current.dispose();
          diffEditorRef.current = null;
          m?.original?.dispose();
          m?.modified?.dispose();
        }
        return;
      }

      if (!diffContainerRef.current) return;

      if (!diffEditorRef.current) {
        diffEditorRef.current = monaco.editor.createDiffEditor(diffContainerRef.current, {
          theme: getMonacoThemeName(settings.theme),
          fontSize: settings.fontSize,
          fontFamily: settings.fontFamily,
          automaticLayout: true,
          readOnly: true,
          renderSideBySide: true,
          scrollBeyondLastLine: false,
        });
      }

      const prevModels = diffEditorRef.current.getModel();
      const origModel = monaco.editor.createModel(activeTab.diffOriginal ?? '', activeTab.language);
      const modModel = monaco.editor.createModel(activeTab.diffModified ?? '', activeTab.language);
      diffEditorRef.current.setModel({ original: origModel, modified: modModel });
      prevModels?.original?.dispose();
      prevModels?.modified?.dispose();
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [activeTab?.id, activeTab?.kind, activeTab?.diffOriginal, activeTab?.diffModified]);

    // Mount / update Split Right Monaco Editor
    useEffect(() => {
      if (!splitTab || splitTab.isBinary) {
        if (splitEditorRef.current) {
          splitEditorRef.current.dispose();
          splitEditorRef.current = null;
        }
        return;
      }

      if (!splitContainerRef.current) return;

      if (!splitEditorRef.current) {
        const editor = monaco.editor.create(splitContainerRef.current, {
          theme: getMonacoThemeName(settings.theme),
          fontSize: settings.fontSize,
          fontFamily: settings.fontFamily,
          tabSize: settings.tabSize,
          wordWrap: settings.wordWrap,
          minimap: { enabled: false },
          lineNumbers: settings.lineNumbers,
          automaticLayout: true,
          scrollBeyondLastLine: false,
          padding: { top: 8 },
        });

        editor.onDidChangeModelContent(() => {
          if (suppressChangeRef.current) return;
          const st = splitTabRef.current;
          const model = editor.getModel();
          if (st && model) {
            onChangeContentRef.current(st.id, model.getValue());
          }
        });

        editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
          if (splitTabRef.current) onSaveTabRef.current(splitTabRef.current.id);
        });

        splitEditorRef.current = editor;
      }

      const model = getOrCreateModel(splitTab);
      if (splitEditorRef.current.getModel() !== model) {
        splitEditorRef.current.setModel(model);
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [splitTab?.id, splitTab?.isBinary]);

    // Reactively update editor theme & options when settings change
    useEffect(() => {
      monaco.editor.setTheme(getMonacoThemeName(settings.theme));
      const opts: monaco.editor.IStandaloneEditorConstructionOptions = {
        fontSize: settings.fontSize,
        fontFamily: settings.fontFamily,
        tabSize: settings.tabSize,
        wordWrap: settings.wordWrap,
        minimap: { enabled: settings.minimap },
        lineNumbers: settings.lineNumbers,
      };
      primaryEditorRef.current?.updateOptions(opts);
      splitEditorRef.current?.updateOptions({ ...opts, minimap: { enabled: false } });
      diffEditorRef.current?.updateOptions({ fontSize: settings.fontSize, fontFamily: settings.fontFamily });
    }, [settings]);

    // Cleanup on unmount
    useEffect(() => {
      return () => {
        primaryEditorRef.current?.dispose();
        splitEditorRef.current?.dispose();
        diffEditorRef.current?.dispose();
      };
    }, []);

    useImperativeHandle(ref, () => ({
      jumpTo(line: number, column: number) {
        setTimeout(() => {
          const editor = primaryEditorRef.current;
          if (!editor) return;
          editor.revealLineInCenter(line);
          editor.setPosition({ lineNumber: line, column });
          editor.focus();
        }, 40);
      },
      insertAtCursor(text: string) {
        const editor = primaryEditorRef.current;
        if (!editor) return;
        const sel = editor.getSelection();
        if (!sel) return;
        editor.executeEdits('ai-insert', [{ range: sel, text, forceMoveMarkers: true }]);
        editor.focus();
      },
      replaceAllContent(text: string) {
        const editor = primaryEditorRef.current;
        const model = editor?.getModel();
        if (!editor || !model) return;
        editor.executeEdits('ai-apply', [
          { range: model.getFullModelRange(), text, forceMoveMarkers: true },
        ]);
        editor.focus();
      },
      getSelection() {
        const editor = primaryEditorRef.current;
        const tab = activeTabRef.current;
        const model = editor?.getModel();
        const sel = editor?.getSelection();
        if (!editor || !tab || !model || !sel || sel.isEmpty()) return null;
        return {
          filePath: tab.filePath,
          relativePath: tab.relativePath,
          startLine: sel.startLineNumber,
          endLine: sel.endLineNumber,
          text: model.getValueInRange(sel),
        };
      },
      triggerInlineAiEdit() {
        openInlineAiOverlay();
      },
      focusEditor() {
        primaryEditorRef.current?.focus();
      },
    }));

    const runInlineAi = async () => {
      if (!inlineAi || !activeTab || !inlineAi.instruction.trim()) return;
      setInlineAi((prev) => (prev ? { ...prev, loading: true, error: null } : null));
      const res = await window.ide.ai.inlineEdit({
        providerId: aiProviderId,
        model: aiModel,
        variant: aiVariant,
        language: activeTab.language,
        filePath: activeTab.relativePath,
        selectedCode: inlineAi.selectedCode,
        surroundingContext: activeTab.content,
        instruction: inlineAi.instruction.trim(),
      });
      if (!res.success || res.code === undefined) {
        setInlineAi((prev) => (prev ? { ...prev, loading: false, error: res.error || 'Inline edit failed' } : null));
      } else {
        setInlineAi((prev) => (prev ? { ...prev, loading: false, previewCode: res.code ?? '' } : null));
      }
    };

    const acceptInlineAi = () => {
      if (!inlineAi || inlineAi.previewCode === null) return;
      const editor = primaryEditorRef.current;
      if (editor) {
        editor.executeEdits('ai-inline-edit', [
          { range: inlineAi.range, text: inlineAi.previewCode, forceMoveMarkers: true },
        ]);
        editor.focus();
      }
      setInlineAi(null);
      onNotify('Applied Inline AI edit.', 'success');
    };

    const handleSendSelectionClick = () => {
      const editor = primaryEditorRef.current;
      const model = editor?.getModel();
      const sel = editor?.getSelection();
      if (!activeTab || !model || !sel || sel.isEmpty()) {
        onNotify('Select some code in the editor first to attach it to AI Agent.', 'info');
        return;
      }
      onSendSelectionToAi({
        filePath: activeTab.filePath,
        relativePath: activeTab.relativePath,
        startLine: sel.startLineNumber,
        endLine: sel.endLineNumber,
        text: model.getValueInRange(sel),
      });
    };

    if (tabs.length === 0 || !activeTab) {
      return (
        <div className="welcome-screen">
          <div className="welcome-card">
            <div className="welcome-hero">
              <h1>
                <span className="app-logo-dot" style={{ width: 32, height: 32, fontSize: 14, borderRadius: 7 }}>
                  &gt;_
                </span>
                OpenDevIDE
              </h1>
              <p>Lightweight VS Code-style Desktop IDE with built-in AI Coding Agent &amp; OpenCode Provider Support</p>
            </div>

            <div className="welcome-grid">
              <div className="welcome-section">
                <h3>Start</h3>
                <button type="button" className="welcome-link" onClick={onOpenFolder}>
                  <FolderOpen size={15} />
                  <span>Open Folder...</span>
                </button>
                <button type="button" className="welcome-link" onClick={onNewUntitledFile}>
                  <FilePlus size={15} />
                  <span>New Text File</span>
                </button>
                <button type="button" className="welcome-link" onClick={onToggleTerminal}>
                  <Terminal size={15} />
                  <span>Open Integrated Terminal</span>
                </button>
                <button type="button" className="welcome-link" onClick={() => onOpenSettings('ai')}>
                  <Settings size={15} />
                  <span>Configure AI Provider (opencode.json)</span>
                </button>

                {recentWorkspaces.length > 0 && (
                  <div style={{ marginTop: 18 }}>
                    <h3>Recent Workspaces</h3>
                    {recentWorkspaces.slice(0, 5).map((dir) => (
                      <button
                        key={dir}
                        type="button"
                        className="welcome-link"
                        onClick={() => onOpenWorkspacePath(dir)}
                        title={dir}
                      >
                        <FolderOpen size={14} />
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {dir.split(/[/\\]/).filter(Boolean).pop() || dir}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="welcome-section">
                <h3>Keyboard Shortcuts</h3>
                <div className="shortcut-list">
                  <div className="shortcut-row">
                    <span>Quick Open File</span>
                    <span className="kbd">Ctrl+P</span>
                  </div>
                  <div className="shortcut-row">
                    <span>Command Palette</span>
                    <span className="kbd">Ctrl+Shift+P</span>
                  </div>
                  <div className="shortcut-row">
                    <span>Inline AI Edit Selection</span>
                    <span className="kbd">Ctrl+K</span>
                  </div>
                  <div className="shortcut-row">
                    <span>Send Selection to AI Chat</span>
                    <span className="kbd">Ctrl+L</span>
                  </div>
                  <div className="shortcut-row">
                    <span>Toggle AI Agent Sidebar</span>
                    <span className="kbd">Ctrl+Shift+A</span>
                  </div>
                  <div className="shortcut-row">
                    <span>Toggle Terminal</span>
                    <span className="kbd">Ctrl+`</span>
                  </div>
                  <div className="shortcut-row">
                    <span>Split Editor Right</span>
                    <span className="kbd">Ctrl+\</span>
                  </div>
                  <div className="shortcut-row">
                    <span>Save Active File</span>
                    <span className="kbd">Ctrl+S</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      );
    }

    const breadcrumbParts = activeTab.relativePath.split(/[/\\]/).filter(Boolean);

    return (
      <div className="editor-area">
        <div className="tabs-bar">
          <div className="tabs-scroll">
            {tabs.map((tab) => {
              const isActive = tab.id === activeTab.id;
              const visual = getFileVisualMeta(tab.title);
              return (
                <div
                  key={tab.id}
                  className={`editor-tab ${isActive ? 'active' : ''}`}
                  onClick={() => onSelectTab(tab.id)}
                  onMouseDown={(e) => {
                    if (e.button === 1) {
                      e.preventDefault();
                      onCloseTab(tab.id);
                    }
                  }}
                  title={tab.filePath}
                >
                  <span className="file-badge" style={{ color: tab.kind === 'diff' ? 'var(--ai-accent)' : visual.color }}>
                    {tab.kind === 'diff' ? '±' : visual.badge}
                  </span>
                  <span className="tab-title">{tab.title}</span>
                  <button
                    type="button"
                    className="tab-close-btn"
                    onClick={(e) => {
                      e.stopPropagation();
                      onCloseTab(tab.id);
                    }}
                    title="Close (Ctrl+W)"
                  >
                    {tab.isDirty ? <span className="dirty-dot" /> : <X size={13} />}
                  </button>
                </div>
              );
            })}
          </div>

          <div className="tabs-actions">
            {activeTab.kind === 'file' && !activeTab.isBinary && (
              <>
                <button
                  type="button"
                  className="icon-btn"
                  onClick={openInlineAiOverlay}
                  title="Inline AI Edit (Ctrl+K)"
                >
                  <Sparkles size={14} style={{ color: 'var(--ai-accent)' }} />
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  onClick={handleSendSelectionClick}
                  title="Send Selection to AI Agent (Ctrl+L)"
                >
                  <MessageSquarePlus size={14} />
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => onSaveTab(activeTab.id)}
                  title="Save (Ctrl+S)"
                >
                  <Save size={14} />
                </button>
                <button
                  type="button"
                  className={`icon-btn ${splitTab ? 'active' : ''}`}
                  onClick={onSplitRight}
                  title="Split Editor Right (Ctrl+\)"
                >
                  <Columns2 size={14} />
                </button>
              </>
            )}
          </div>
        </div>

        <div className="breadcrumbs">
          {breadcrumbParts.map((seg, idx) => (
            <React.Fragment key={`${seg}-${idx}`}>
              {idx > 0 && <ChevronRight size={12} />}
              <span style={{ color: idx === breadcrumbParts.length - 1 ? 'var(--text-primary)' : undefined }}>
                {seg}
              </span>
            </React.Fragment>
          ))}
          {activeTab.kind === 'diff' && activeTab.diffSubtitle && (
            <span style={{ marginLeft: 8, color: 'var(--ai-accent)', fontWeight: 600 }}>
              ({activeTab.diffSubtitle})
            </span>
          )}
        </div>

        <div className="editor-panes">
          <div className="editor-pane">
            {activeTab.isBinary ? (
              <div className="explorer-empty" style={{ margin: 'auto', textAlign: 'center', paddingTop: 80 }}>
                <p>Binary or very large file cannot be displayed in the text editor.</p>
                <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>{activeTab.filePath}</span>
              </div>
            ) : activeTab.kind === 'diff' ? (
              <div ref={diffContainerRef} style={{ width: '100%', height: '100%' }} />
            ) : (
              <div ref={primaryContainerRef} style={{ width: '100%', height: '100%' }} />
            )}

            {inlineAi?.open && (
              <div className="inline-ai-box">
                <div className="inline-ai-header">
                  <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <Sparkles size={14} style={{ color: 'var(--ai-accent)' }} />
                    Inline AI Edit (Lines {inlineAi.range.startLineNumber}–{inlineAi.range.endLineNumber})
                  </span>
                  <button type="button" className="icon-btn" onClick={() => setInlineAi(null)}>
                    <X size={14} />
                  </button>
                </div>

                <div className="inline-ai-row">
                  <input
                    ref={inlineInputRef}
                    placeholder="Describe how to edit this code (e.g. refactor, add error handling, convert to async)..."
                    value={inlineAi.instruction}
                    onChange={(e) =>
                      setInlineAi((prev) => (prev ? { ...prev, instruction: e.target.value } : null))
                    }
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !inlineAi.loading) void runInlineAi();
                      if (e.key === 'Escape') setInlineAi(null);
                    }}
                  />
                  <button
                    type="button"
                    className="ai-send-btn"
                    disabled={inlineAi.loading || !inlineAi.instruction.trim()}
                    onClick={() => void runInlineAi()}
                  >
                    {inlineAi.loading ? <Loader2 size={13} className="spin" /> : <Sparkles size={13} />}
                    <span>Generate</span>
                  </button>
                </div>

                {inlineAi.error && <div className="ai-error-banner">{inlineAi.error}</div>}

                {inlineAi.previewCode !== null && (
                  <>
                    <div className="inline-ai-preview">{inlineAi.previewCode}</div>
                    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                      <button type="button" className="secondary-btn" onClick={() => setInlineAi(null)}>
                        Reject
                      </button>
                      <button type="button" className="primary-btn" onClick={acceptInlineAi}>
                        <Check size={14} />
                        <span>Accept Edit</span>
                      </button>
                    </div>
                  </>
                )}
              </div>
            )}
          </div>

          {splitTab && (
            <div className="editor-pane split-secondary">
              <div className="split-header">
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {splitTab.title} {splitTab.isDirty ? '•' : ''}
                </span>
                <button type="button" className="icon-btn" onClick={onCloseSplit} title="Close Split Pane">
                  <X size={13} />
                </button>
              </div>
              <div ref={splitContainerRef} style={{ flex: 1, minHeight: 0 }} />
            </div>
          )}
        </div>
      </div>
    );
  }
);

EditorArea.displayName = 'EditorArea';
