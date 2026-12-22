import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Sparkles,
  Plus,
  History,
  Settings,
  X,
  Send,
  Square,
  Hammer,
  Map as MapIcon,
  MessageSquare,
  ChevronDown,
  ChevronRight,
  Loader2,
  CheckCircle2,
  XCircle,
  ShieldAlert,
  FileDiff,
  RotateCcw,
  FileCode2,
  Paperclip,
  ImagePlus,
  Trash2,
  Brain,
} from 'lucide-react';
import type {
  AgentMode,
  AiChatSession,
  AiMessage,
  AiToolCallItem,
  AttachedContextFile,
  EditorTab,
  FileChangeRecord,
  FlatFileEntry,
  OpenCodeConfig,
} from '../types/ide';
import { MarkdownView } from '../utils/markdown';

interface AiAgentPanelProps {
  workspacePath: string | null;
  activeTab: EditorTab | null;
  workspaceFiles: FlatFileEntry[];
  openCodeConfig: OpenCodeConfig;
  providerId: string;
  selectedModel: string;
  selectedVariant: string;
  autoApproveCommands: boolean;
  pendingAttachment: AttachedContextFile | null;
  onConsumePendingAttachment: () => void;
  onChangeProvider: (providerId: string) => void;
  onChangeModel: (model: string) => void;
  onChangeVariant: (variant: string) => void;
  onToggleAutoApprove: (val: boolean) => void;
  onOpenSettingsAi: () => void;
  onClosePanel: () => void;
  onOpenFile: (filePath: string) => void;
  onOpenDiffTab: (title: string, original: string, modified: string, language: string, subtitle: string) => void;
  onInsertCode: (code: string) => void;
  onApplyCode: (code: string) => void;
  onWorkspaceMutated: (filePath?: string) => void;
  onLogOutput: (source: string, message: string, level?: 'info' | 'warn' | 'error') => void;
  onNotify: (msg: string, level?: 'info' | 'success' | 'error') => void;
}

function createEmptySession(model: string, variant: string, mode: AgentMode = 'build'): AiChatSession {
  return {
    id: `chat_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    title: 'New Chat',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    mode,
    model,
    variant,
    messages: [],
  };
}

function summarizeToolArgs(name: string, args: Record<string, unknown>): string {
  if (name === 'read_file' || name === 'write_file' || name === 'edit_file' || name === 'delete_file') {
    return String(args.path ?? '');
  }
  if (name === 'list_directory') return String(args.path ?? '.');
  if (name === 'search_files') return `"${String(args.query ?? '')}"`;
  if (name === 'run_command') return String(args.command ?? '');
  return JSON.stringify(args).slice(0, 60);
}

export const AiAgentPanel: React.FC<AiAgentPanelProps> = ({
  workspacePath,
  activeTab,
  workspaceFiles,
  openCodeConfig,
  providerId,
  selectedModel,
  selectedVariant,
  autoApproveCommands,
  pendingAttachment,
  onConsumePendingAttachment,
  onChangeProvider,
  onChangeModel,
  onChangeVariant,
  onToggleAutoApprove,
  onOpenSettingsAi,
  onClosePanel,
  onOpenFile,
  onOpenDiffTab,
  onInsertCode,
  onApplyCode,
  onWorkspaceMutated,
  onLogOutput,
  onNotify,
}) => {
  const [sessions, setSessions] = useState<AiChatSession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string>('');
  const [showHistory, setShowHistory] = useState(false);
  const [mode, setMode] = useState<AgentMode>('build');
  const [prompt, setPrompt] = useState('');
  const [includeActiveFile, setIncludeActiveFile] = useState(true);
  const [attachments, setAttachments] = useState<AttachedContextFile[]>([]);
  const [showFilePicker, setShowFilePicker] = useState(false);
  const [filePickerQuery, setFilePickerQuery] = useState('');
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [expandedTools, setExpandedTools] = useState<Set<string>>(new Set());
  const [expandedReasoning, setExpandedReasoning] = useState<Set<string>>(new Set());

  const fileInputRef = useRef<HTMLInputElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const activeRunSessionRef = useRef<{ runId: string; sessionId: string; msgId: string } | null>(null);
  const loadedRef = useRef(false);

  const providerIds = useMemo(() => {
    const keys = Object.keys(openCodeConfig.provider ?? {});
    return keys.length > 0 ? keys : [providerId || 'openai'];
  }, [openCodeConfig, providerId]);

  const activeProviderKey = providerIds.includes(providerId) ? providerId : providerIds[0];

  // Extract models & variants from opencode.json
  const modelOptions = useMemo(() => {
    const providers = openCodeConfig.provider ?? {};
    const prov = providers[activeProviderKey] ?? Object.values(providers)[0];
    const models = prov?.models ?? {};
    const entries = Object.entries(models).map(([id, cfg]) => ({
      id,
      name: cfg.name || id,
      variants: Object.keys(cfg.variants ?? {}),
      context: cfg.limit?.context,
    }));
    if (entries.length === 0) {
      return [{ id: selectedModel || 'deepseek-flash', name: selectedModel || 'deepseek-flash', variants: ['low', 'high', 'max'] }];
    }
    return entries;
  }, [openCodeConfig, activeProviderKey, selectedModel]);

  const currentModelMeta = useMemo(
    () => modelOptions.find((m) => m.id === selectedModel) ?? modelOptions[0],
    [modelOptions, selectedModel]
  );

  const variantOptions = useMemo(() => {
    const list = currentModelMeta?.variants ?? [];
    return list.length > 0 ? list : ['low', 'medium', 'high'];
  }, [currentModelMeta]);

  useEffect(() => {
    if (currentModelMeta && currentModelMeta.id !== selectedModel) {
      onChangeModel(currentModelMeta.id);
    }
  }, [currentModelMeta, selectedModel, onChangeModel]);

  useEffect(() => {
    if (variantOptions.length > 0 && !variantOptions.includes(selectedVariant)) {
      onChangeVariant(variantOptions.includes('medium') ? 'medium' : variantOptions[0]);
    }
  }, [variantOptions, selectedVariant, onChangeVariant]);

  // Load saved chat sessions once
  useEffect(() => {
    void (async () => {
      const saved = await window.ide.config.loadChats();
      if (saved && saved.length > 0) {
        setSessions(saved);
        setActiveSessionId(saved[0].id);
        setMode(saved[0].mode || 'build');
      } else {
        const fresh = createEmptySession(selectedModel, selectedVariant, 'build');
        setSessions([fresh]);
        setActiveSessionId(fresh.id);
      }
      loadedRef.current = true;
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Persist chats when updated (skip while actively streaming every token)
  useEffect(() => {
    if (!loadedRef.current || activeRunId) return;
    const timer = setTimeout(() => {
      void window.ide.config.saveChats(sessions.slice(0, 30));
    }, 500);
    return () => clearTimeout(timer);
  }, [sessions, activeRunId]);

  // Consume external attachments (e.g. Ctrl+L selection or Explorer "Add to AI")
  useEffect(() => {
    if (!pendingAttachment) return;
    setAttachments((prev) => {
      const key = `${pendingAttachment.path}:${pendingAttachment.selection?.startLine ?? 0}-${pendingAttachment.selection?.endLine ?? 0}`;
      if (prev.some((a) => `${a.path}:${a.selection?.startLine ?? 0}-${a.selection?.endLine ?? 0}` === key)) {
        return prev;
      }
      return [...prev, pendingAttachment];
    });
    onConsumePendingAttachment();
  }, [pendingAttachment, onConsumePendingAttachment]);

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) ?? sessions[0] ?? null,
    [sessions, activeSessionId]
  );

  // Auto-scroll messages
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [activeSession?.messages.length, activeSession?.messages[activeSession.messages.length - 1]?.content]);

  // Subscribe to AI IPC streaming events
  useEffect(() => {
    const off = window.ide.ai.onEvent((event) => {
      const runInfo = activeRunSessionRef.current;
      if (!runInfo || event.runId !== runInfo.runId) return;

      const { sessionId, msgId } = runInfo;
      const type = String(event.type || '');

      const updateAssistantMsg = (updater: (msg: AiMessage) => AiMessage) => {
        setSessions((prev) =>
          prev.map((sess) => {
            if (sess.id !== sessionId) return sess;
            return {
              ...sess,
              updatedAt: Date.now(),
              messages: sess.messages.map((m) => (m.id === msgId ? updater(m) : m)),
            };
          })
        );
      };

      if (type === 'text-delta') {
        const delta = String(event.delta ?? '');
        updateAssistantMsg((m) => ({ ...m, content: m.content + delta }));
      } else if (type === 'reasoning-delta') {
        const delta = String(event.delta ?? '');
        updateAssistantMsg((m) => ({ ...m, reasoning: (m.reasoning ?? '') + delta }));
      } else if (type === 'tool-start') {
        const item: AiToolCallItem = {
          toolCallId: String(event.toolCallId),
          name: String(event.name),
          args: (event.args as Record<string, unknown>) ?? {},
          status: 'running',
        };
        onLogOutput('AI Agent', `Running tool: ${item.name}(${summarizeToolArgs(item.name, item.args)})`, 'info');
        updateAssistantMsg((m) => ({
          ...m,
          toolCalls: [...(m.toolCalls ?? []), item],
        }));
      } else if (type === 'tool-approval-required') {
        const toolCallId = String(event.toolCallId);
        updateAssistantMsg((m) => ({
          ...m,
          toolCalls: (m.toolCalls ?? []).map((tc) =>
            tc.toolCallId === toolCallId ? { ...tc, status: 'awaiting-approval' } : tc
          ),
        }));
      } else if (type === 'tool-result') {
        const toolCallId = String(event.toolCallId);
        const success = Boolean(event.success);
        const result = String(event.result ?? '');
        const fileChange = event.fileChange as FileChangeRecord | undefined;
        onLogOutput(
          'AI Agent',
          `Tool ${String(event.name)} ${success ? 'completed' : 'failed'}`,
          success ? 'info' : 'warn'
        );
        if (fileChange) {
          onWorkspaceMutated(fileChange.path);
        }
        updateAssistantMsg((m) => ({
          ...m,
          toolCalls: (m.toolCalls ?? []).map((tc) =>
            tc.toolCallId === toolCallId
              ? {
                  ...tc,
                  status: success ? 'completed' : result.includes('denied by the user') ? 'denied' : 'error',
                  result,
                  fileChange,
                }
              : tc
          ),
        }));
      } else if (type === 'cli-session') {
        const cliSessionId = String(event.cliSessionId ?? '');
        if (cliSessionId) {
          setSessions((prev) =>
            prev.map((sess) => (sess.id === sessionId ? { ...sess, cliSessionId } : sess))
          );
        }
      } else if (type === 'workspace-refresh') {
        onWorkspaceMutated();
      } else if (type === 'usage') {
        updateAssistantMsg((m) => ({
          ...m,
          usage: {
            inputTokens: Number(event.inputTokens ?? 0),
            outputTokens: Number(event.outputTokens ?? 0),
          },
        }));
      } else if (type === 'error') {
        const errMsg = String(event.message ?? 'Unknown AI error');
        onLogOutput('AI Agent', `Error: ${errMsg}`, 'error');
        updateAssistantMsg((m) => ({ ...m, error: errMsg, isStreaming: false }));
        setActiveRunId(null);
        activeRunSessionRef.current = null;
      } else if (type === 'done') {
        updateAssistantMsg((m) => ({ ...m, isStreaming: false }));
        setActiveRunId(null);
        activeRunSessionRef.current = null;
      }
    });

    return () => off();
  }, [onLogOutput, onWorkspaceMutated]);

  const startNewChat = () => {
    if (activeRunId) {
      void window.ide.ai.cancelRun(activeRunId);
      setActiveRunId(null);
      activeRunSessionRef.current = null;
    }
    const fresh = createEmptySession(selectedModel, selectedVariant, mode);
    setSessions((prev) => [fresh, ...prev]);
    setActiveSessionId(fresh.id);
    setShowHistory(false);
  };

  const deleteSession = (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    setSessions((prev) => {
      const next = prev.filter((s) => s.id !== id);
      if (next.length === 0) {
        const fresh = createEmptySession(selectedModel, selectedVariant, mode);
        setActiveSessionId(fresh.id);
        return [fresh];
      }
      if (activeSessionId === id) {
        setActiveSessionId(next[0].id);
      }
      return next;
    });
  };

  const importLocalFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList);
    if (files.length === 0) return;

    const imageExtRe = /\.(png|jpe?g|gif|webp|bmp|svg|ico)$/i;
    const maxImageBytes = 10 * 1024 * 1024; // 10 MB
    const maxTextBytes = 1024 * 1024; // 1 MB

    const readAsDataUrl = (file: File) =>
      new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(reader.error || new Error('Failed to read image'));
        reader.readAsDataURL(file);
      });

    const readAsText = (file: File) =>
      new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(reader.error || new Error('Failed to read file'));
        reader.readAsText(file);
      });

    const newAttachments: AttachedContextFile[] = [];

    for (const file of files) {
      const isImage = file.type.startsWith('image/') || imageExtRe.test(file.name);
      if (isImage) {
        if (file.size > maxImageBytes) {
          onNotify(`Ảnh "${file.name}" quá lớn (tối đa 10MB).`, 'error');
          continue;
        }
        try {
          const dataUrl = await readAsDataUrl(file);
          newAttachments.push({
            path: `local-image://${Date.now()}-${Math.random().toString(36).slice(2, 6)}/${file.name}`,
            relativePath: file.name || 'pasted-image.png',
            isImage: true,
            mimeType: file.type || 'image/png',
            dataUrl,
          });
        } catch {
          onNotify(`Không thể đọc ảnh "${file.name}".`, 'error');
        }
      } else {
        if (file.size > maxTextBytes) {
          onNotify(`File "${file.name}" quá lớn (tối đa 1MB cho file text/code).`, 'error');
          continue;
        }
        try {
          const textContent = await readAsText(file);
          // Basic binary detection (null bytes)
          if (textContent.includes('\u0000')) {
            onNotify(`File "${file.name}" là file nhị phân, chỉ hỗ trợ file text/code hoặc ảnh.`, 'error');
            continue;
          }
          newAttachments.push({
            path: `local-file://${Date.now()}-${Math.random().toString(36).slice(2, 6)}/${file.name}`,
            relativePath: file.name,
            content: textContent,
          });
        } catch {
          onNotify(`Không thể đọc file "${file.name}".`, 'error');
        }
      }
    }

    if (newAttachments.length > 0) {
      setAttachments((prev) => [...prev, ...newAttachments]);
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const pastedFiles: File[] = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item.kind === 'file') {
        const f = item.getAsFile();
        if (f) pastedFiles.push(f);
      }
    }
    if (pastedFiles.length > 0) {
      e.preventDefault();
      void importLocalFiles(pastedFiles);
    }
  };

  const handleSend = async (overrideText?: string) => {
    const rawText = (overrideText ?? prompt).trim();
    if ((!rawText && attachments.length === 0) || activeRunId || !activeSession) return;
    const text = rawText || 'Hãy phân tích nội dung file / ảnh đính kèm.';

    const contextFiles: AttachedContextFile[] = [...attachments];
    const attachedLabels: string[] = attachments
      .filter((a) => !a.isImage)
      .map((a) =>
        a.selection
          ? `${a.relativePath}:${a.selection.startLine}-${a.selection.endLine}`
          : a.relativePath
      );
    const attachedImages = attachments
      .filter((a) => a.isImage && a.dataUrl)
      .map((a) => ({ name: a.relativePath, dataUrl: a.dataUrl! }));

    if (
      includeActiveFile &&
      activeTab &&
      activeTab.kind === 'file' &&
      !activeTab.isBinary &&
      !contextFiles.some((f) => f.path === activeTab.filePath && !f.selection)
    ) {
      contextFiles.unshift({
        path: activeTab.filePath,
        relativePath: activeTab.relativePath,
        content: activeTab.content,
      });
      attachedLabels.unshift(activeTab.relativePath);
    }

    const userMsg: AiMessage = {
      id: `msg_u_${Date.now()}`,
      role: 'user',
      content: text,
      timestamp: Date.now(),
      attachedLabels,
      attachedImages: attachedImages.length > 0 ? attachedImages : undefined,
    };

    const assistantMsg: AiMessage = {
      id: `msg_a_${Date.now() + 1}`,
      role: 'assistant',
      content: '',
      reasoning: '',
      toolCalls: [],
      timestamp: Date.now() + 1,
      model: selectedModel,
      variant: selectedVariant,
      isStreaming: true,
    };

    const runId = `run_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const sessionId = activeSession.id;

    const historyForApi = [
      ...activeSession.messages.map((m) => ({ role: m.role, content: m.content })),
      { role: 'user' as const, content: text },
    ];

    setSessions((prev) =>
      prev.map((sess) => {
        if (sess.id !== sessionId) return sess;
        return {
          ...sess,
          title: sess.messages.length === 0 ? text.slice(0, 42) : sess.title,
          mode,
          model: selectedModel,
          variant: selectedVariant,
          updatedAt: Date.now(),
          messages: [...sess.messages, userMsg, assistantMsg],
        };
      })
    );

    setPrompt('');
    setAttachments([]);
    setActiveRunId(runId);
    activeRunSessionRef.current = { runId, sessionId, msgId: assistantMsg.id };

    await window.ide.ai.runChat({
      runId,
      mode,
      model: selectedModel,
      providerId: activeProviderKey,
      variant: selectedVariant,
      workspacePath,
      messages: historyForApi,
      attachedFiles: contextFiles,
      autoApproveCommands,
      cliSessionId: activeSession.cliSessionId,
    });
  };

  const handleStop = async () => {
    if (!activeRunId) return;
    await window.ide.ai.cancelRun(activeRunId);
  };

  const handleApproveTool = async (toolCallId: string, approved: boolean) => {
    await window.ide.ai.approveTool(toolCallId, approved);
    if (!activeSession) return;
    setSessions((prev) =>
      prev.map((s) =>
        s.id !== activeSession.id
          ? s
          : {
              ...s,
              messages: s.messages.map((m) => ({
                ...m,
                toolCalls: m.toolCalls?.map((tc) =>
                  tc.toolCallId === toolCallId ? { ...tc, status: approved ? 'running' : 'denied' } : tc
                ),
              })),
            }
      )
    );
  };

  const handleRevertChange = async (msgId: string, toolCallId: string, change: FileChangeRecord) => {
    const res = await window.ide.ai.revertChange(change);
    if (!res.success) {
      onNotify(res.error || 'Failed to revert file change', 'error');
      return;
    }
    onNotify(`Reverted ${change.relativePath}`, 'info');
    onWorkspaceMutated(change.path);
    setSessions((prev) =>
      prev.map((s) => ({
        ...s,
        messages: s.messages.map((m) =>
          m.id !== msgId
            ? m
            : {
                ...m,
                toolCalls: m.toolCalls?.map((tc) =>
                  tc.toolCallId === toolCallId && tc.fileChange
                    ? { ...tc, fileChange: { ...tc.fileChange, reverted: true } }
                    : tc
                ),
              }
        ),
      }))
    );
  };

  const filteredPickerFiles = useMemo(() => {
    const q = filePickerQuery.toLowerCase().trim();
    return workspaceFiles
      .filter((f) => !q || f.relativePath.toLowerCase().includes(q))
      .slice(0, 30);
  }, [workspaceFiles, filePickerQuery]);

  const toggleToolExpand = (id: string) => {
    setExpandedTools((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleReasoningExpand = (id: string) => {
    setExpandedReasoning((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <div className="ai-panel">
      <div className="panel-header">
        <span style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--text-bright)' }}>
          <Sparkles size={14} style={{ color: 'var(--ai-accent)' }} />
          AI Coding Agent
        </span>
        <div className="panel-header-actions">
          <button
            type="button"
            className={`icon-btn ${showHistory ? 'active' : ''}`}
            onClick={() => setShowHistory((v) => !v)}
            title="Chat History"
          >
            <History size={14} />
          </button>
          <button type="button" className="icon-btn" onClick={startNewChat} title="New Chat">
            <Plus size={14} />
          </button>
          <button type="button" className="icon-btn" onClick={onOpenSettingsAi} title="AI Provider Settings">
            <Settings size={14} />
          </button>
          <button type="button" className="icon-btn" onClick={onClosePanel} title="Close AI Panel">
            <X size={14} />
          </button>
        </div>
      </div>

      {showHistory && (
        <div className="ai-history-drawer">
          {sessions.map((s) => (
            <div
              key={s.id}
              className={`ai-history-item ${s.id === activeSession?.id ? 'active' : ''}`}
              onClick={() => {
                setActiveSessionId(s.id);
                setMode(s.mode || 'build');
                setShowHistory(false);
              }}
            >
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.title}</span>
              <button
                type="button"
                className="icon-btn"
                style={{ width: 20, height: 20 }}
                onClick={(e) => deleteSession(e, s.id)}
                title="Delete chat"
              >
                <Trash2 size={11} />
              </button>
            </div>
          ))}
        </div>
      )}

      <div className="ai-toolbar">
        <div className="ai-mode-tabs">
          <button
            type="button"
            className={`ai-mode-btn ${mode === 'build' ? 'active' : ''}`}
            onClick={() => setMode('build')}
            title="Full Coding Agent: can read, edit, create files & run commands"
          >
            <Hammer size={12} />
            <span>Build</span>
          </button>
          <button
            type="button"
            className={`ai-mode-btn ${mode === 'plan' ? 'active' : ''}`}
            onClick={() => setMode('plan')}
            title="Read-only Planner: inspects codebase and writes an implementation plan"
          >
            <MapIcon size={12} />
            <span>Plan</span>
          </button>
          <button
            type="button"
            className={`ai-mode-btn ${mode === 'ask' ? 'active' : ''}`}
            onClick={() => setMode('ask')}
            title="Direct coding Q&A without tool calls"
          >
            <MessageSquare size={12} />
            <span>Ask</span>
          </button>
        </div>

        <div className="ai-selectors">
          {providerIds.length > 1 && (
            <select
              style={{ width: 96, flexShrink: 0 }}
              value={activeProviderKey}
              onChange={(e) => onChangeProvider(e.target.value)}
              title="Switch AI Provider"
            >
              {providerIds.map((pid) => (
                <option key={pid} value={pid}>
                  {pid.charAt(0).toUpperCase() + pid.slice(1)}
                </option>
              ))}
            </select>
          )}

          <select
            style={{ flex: 2 }}
            value={selectedModel}
            onChange={(e) => onChangeModel(e.target.value)}
            title="Select AI Model from opencode.json"
          >
            {modelOptions.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>

          <select
            style={{ flex: 1 }}
            value={selectedVariant}
            onChange={(e) => onChangeVariant(e.target.value)}
            title="Reasoning Effort Variant"
          >
            {variantOptions.map((v) => (
              <option key={v} value={v}>
                effort: {v}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="ai-messages">
        {!activeSession || activeSession.messages.length === 0 ? (
          <div className="ai-welcome">
            <Sparkles size={24} style={{ margin: '0 auto', color: 'var(--ai-accent)' }} />
            <h4>OpenDevIDE Agent Ready</h4>
            <p>
              Mode: <strong>{mode.toUpperCase()}</strong> · Model:{' '}
              <strong>{currentModelMeta?.name || selectedModel}</strong>
              <br />
              {mode === 'build'
                ? 'Can inspect your workspace, edit/create files with diff & undo, and run commands.'
                : mode === 'plan'
                ? 'Read-only exploration to analyze code and design a step-by-step plan.'
                : 'Fast coding Q&A with your active editor file as context.'}
            </p>
            <div className="ai-quick-prompts">
              <button
                type="button"
                className="ai-quick-chip"
                onClick={() => void handleSend('Tổng quan kiến trúc và các file chính trong workspace này')}
              >
                Tổng quan kiến trúc workspace này
              </button>
              <button
                type="button"
                className="ai-quick-chip"
                onClick={() => void handleSend('Kiểm tra lỗi hoặc điểm cần tối ưu trong file đang mở')}
              >
                Review &amp; tìm lỗi trong file đang mở
              </button>
              <button
                type="button"
                className="ai-quick-chip"
                onClick={() => void handleSend('Viết unit test hoặc ví dụ chạy cho module hiện tại')}
              >
                Viết test cho module hiện tại
              </button>
            </div>
          </div>
        ) : (
          activeSession.messages.map((msg) => (
            <div key={msg.id} className={`ai-msg ${msg.role === 'user' ? 'ai-msg-user' : 'ai-msg-assistant'}`}>
              <div className="ai-msg-meta">
                <strong style={{ color: 'var(--text-bright)' }}>
                  {msg.role === 'user' ? 'You' : msg.model || 'AI Agent'}
                </strong>
                <span>
                  {msg.usage
                    ? `${msg.usage.inputTokens.toLocaleString()} in · ${msg.usage.outputTokens.toLocaleString()} out`
                    : msg.isStreaming
                    ? 'Thinking...'
                    : ''}
                </span>
              </div>

              {msg.attachedLabels && msg.attachedLabels.length > 0 && (
                <div className="ai-context-chips">
                  {msg.attachedLabels.map((lbl, idx) => (
                    <span key={idx} className="context-chip">
                      <FileCode2 size={11} />
                      {lbl}
                    </span>
                  ))}
                </div>
              )}

              {msg.attachedImages && msg.attachedImages.length > 0 && (
                <div className="ai-msg-images">
                  {msg.attachedImages.map((img, idx) => (
                    <div key={idx} className="ai-msg-image-card" title={img.name}>
                      <img src={img.dataUrl} alt={img.name} className="ai-msg-image-thumb" />
                      <span className="ai-msg-image-name">{img.name}</span>
                    </div>
                  ))}
                </div>
              )}

              {msg.reasoning && (
                <div className="ai-reasoning-box">
                  <button
                    type="button"
                    className="ai-reasoning-toggle"
                    onClick={() => toggleReasoningExpand(msg.id)}
                  >
                    <Brain size={12} />
                    <span>Reasoning</span>
                    {expandedReasoning.has(msg.id) ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                  </button>
                  {expandedReasoning.has(msg.id) && <div className="ai-reasoning-body">{msg.reasoning}</div>}
                </div>
              )}

              {msg.toolCalls && msg.toolCalls.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {msg.toolCalls.map((tc) => {
                    const isExp = expandedTools.has(tc.toolCallId);
                    return (
                      <div key={tc.toolCallId} className="tool-card">
                        <div className="tool-card-header" onClick={() => toggleToolExpand(tc.toolCallId)}>
                          <div className="tool-card-left">
                            {tc.status === 'running' && <Loader2 size={13} className="spin" color="var(--ai-accent)" />}
                            {tc.status === 'awaiting-approval' && <ShieldAlert size={13} color="var(--warning)" />}
                            {tc.status === 'completed' && <CheckCircle2 size={13} color="var(--success)" />}
                            {(tc.status === 'error' || tc.status === 'denied') && (
                              <XCircle size={13} color="var(--error)" />
                            )}
                            <span className="tool-name">{tc.name}</span>
                            <span className="tool-arg-summary">{summarizeToolArgs(tc.name, tc.args)}</span>
                          </div>
                          {isExp ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                        </div>

                        {tc.status === 'awaiting-approval' && (
                          <div className="tool-approval-bar">
                            <span style={{ fontSize: 11.5, color: 'var(--warning)' }}>Allow running command?</span>
                            <div style={{ display: 'flex', gap: 6 }}>
                              <button
                                type="button"
                                className="secondary-btn"
                                style={{ padding: '3px 8px', fontSize: 11.5 }}
                                onClick={() => void handleApproveTool(tc.toolCallId, false)}
                              >
                                Deny
                              </button>
                              <button
                                type="button"
                                className="primary-btn"
                                style={{ padding: '3px 8px', fontSize: 11.5 }}
                                onClick={() => void handleApproveTool(tc.toolCallId, true)}
                              >
                                Allow
                              </button>
                            </div>
                          </div>
                        )}

                        {tc.fileChange && (
                          <div className="tool-change-actions">
                            <button
                              type="button"
                              className="md-code-btn"
                              onClick={() =>
                                onOpenDiffTab(
                                  `${tc.fileChange!.relativePath} (AI ${tc.fileChange!.action})`,
                                  tc.fileChange!.beforeContent,
                                  tc.fileChange!.afterContent,
                                  'plaintext',
                                  'AI Agent Change'
                                )
                              }
                            >
                              <FileDiff size={12} />
                              <span>View Diff</span>
                            </button>
                            {tc.fileChange.action !== 'delete' && (
                              <button
                                type="button"
                                className="md-code-btn"
                                onClick={() => onOpenFile(tc.fileChange!.path)}
                              >
                                <FileCode2 size={12} />
                                <span>Open</span>
                              </button>
                            )}
                            <button
                              type="button"
                              className="md-code-btn"
                              disabled={tc.fileChange.reverted}
                              onClick={() => void handleRevertChange(msg.id, tc.toolCallId, tc.fileChange!)}
                            >
                              <RotateCcw size={12} />
                              <span>{tc.fileChange.reverted ? 'Reverted' : 'Revert'}</span>
                            </button>
                          </div>
                        )}

                        {isExp && (
                          <div className="tool-card-body">
                            <div>Args: {JSON.stringify(tc.args, null, 2)}</div>
                            {tc.result && (
                              <div style={{ marginTop: 6, borderTop: '1px solid var(--border-subtle)', paddingTop: 6 }}>
                                {tc.result}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {msg.content ? (
                <MarkdownView
                  content={msg.content}
                  onInsertCode={msg.role === 'assistant' ? onInsertCode : undefined}
                  onApplyCode={msg.role === 'assistant' ? onApplyCode : undefined}
                />
              ) : (
                msg.isStreaming && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--text-secondary)', fontSize: 12 }}>
                    <Loader2 size={13} className="spin" />
                    <span>Streaming response...</span>
                  </div>
                )
              )}

              {msg.error && <div className="ai-error-banner">{msg.error}</div>}
            </div>
          ))
        )}
        <div ref={messagesEndRef} />
      </div>

      <div
        className={`ai-composer ${isDraggingOver ? 'drag-over' : ''}`}
        onDragOver={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (!isDraggingOver) setIsDraggingOver(true);
        }}
        onDragLeave={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
            setIsDraggingOver(false);
          }
        }}
        onDrop={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setIsDraggingOver(false);
          if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
            void importLocalFiles(e.dataTransfer.files);
          }
        }}
      >
        <input
          ref={fileInputRef}
          type="file"
          multiple
          style={{ display: 'none' }}
          onChange={(e) => {
            if (e.target.files && e.target.files.length > 0) {
              void importLocalFiles(e.target.files);
            }
            e.target.value = '';
          }}
        />
        <div className="ai-context-chips">
          {activeTab && activeTab.kind === 'file' && !activeTab.isBinary && (
            <button
              type="button"
              className={`context-chip ${includeActiveFile ? 'active-file' : ''}`}
              onClick={() => setIncludeActiveFile((v) => !v)}
              title="Toggle automatically sending active file as context"
            >
              <FileCode2 size={11} />
              <span>{activeTab.title}</span>
              <span style={{ opacity: 0.7 }}>{includeActiveFile ? '✓' : '+'}</span>
            </button>
          )}

          {attachments.map((att, idx) =>
            att.isImage && att.dataUrl ? (
              <span key={`${att.path}-${idx}`} className="context-chip active-file context-chip-image" title={att.relativePath}>
                <img src={att.dataUrl} alt={att.relativePath} className="context-chip-thumb" />
                <span style={{ maxWidth: 110, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {att.relativePath}
                </span>
                <button
                  type="button"
                  onClick={() => setAttachments((prev) => prev.filter((_, i) => i !== idx))}
                  style={{ display: 'inline-flex' }}
                  title="Remove image"
                >
                  <X size={11} />
                </button>
              </span>
            ) : (
              <span key={`${att.path}-${idx}`} className="context-chip active-file">
                <FileCode2 size={11} />
                <span>
                  {att.relativePath}
                  {att.selection ? `:${att.selection.startLine}-${att.selection.endLine}` : ''}
                </span>
                <button
                  type="button"
                  onClick={() => setAttachments((prev) => prev.filter((_, i) => i !== idx))}
                  style={{ display: 'inline-flex' }}
                >
                  <X size={11} />
                </button>
              </span>
            )
          )}

          {workspacePath && (
            <div style={{ position: 'relative' }}>
              <button
                type="button"
                className="context-chip"
                onClick={() => setShowFilePicker((v) => !v)}
                title="Attach workspace file (@file)"
              >
                <Paperclip size={11} />
                <span>@File</span>
              </button>

              {showFilePicker && (
                <div
                  className="context-menu"
                  style={{
                    position: 'absolute',
                    bottom: 28,
                    left: 0,
                    width: 260,
                    maxHeight: 240,
                    display: 'flex',
                    flexDirection: 'column',
                  }}
                >
                  <div style={{ padding: 6 }}>
                    <input
                      style={{ width: '100%', height: 26, padding: '0 7px', fontSize: 12 }}
                      placeholder="Filter files..."
                      value={filePickerQuery}
                      onChange={(e) => setFilePickerQuery(e.target.value)}
                      autoFocus
                    />
                  </div>
                  <div style={{ overflowY: 'auto', flex: 1 }}>
                    {filteredPickerFiles.map((f) => (
                      <button
                        key={f.path}
                        type="button"
                        className="menu-item"
                        style={{ fontSize: 11.5 }}
                        onClick={() => {
                          setAttachments((prev) =>
                            prev.some((a) => a.path === f.path && !a.selection)
                              ? prev
                              : [...prev, { path: f.path, relativePath: f.relativePath }]
                          );
                          setShowFilePicker(false);
                          setFilePickerQuery('');
                        }}
                      >
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {f.relativePath}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          <button
            type="button"
            className="context-chip"
            onClick={() => fileInputRef.current?.click()}
            title="Import file hoặc ảnh từ máy tính (hỗ trợ kéo thả & Ctrl+V dán ảnh)"
          >
            <ImagePlus size={11} />
            <span>Import File / Ảnh</span>
          </button>
        </div>

        <div className="ai-input-wrap">
          <textarea
            placeholder={
              mode === 'build'
                ? 'Ask AI Agent to build features, fix bugs, refactor files, or run commands... (Ctrl+V dán ảnh)'
                : mode === 'plan'
                ? 'Ask AI Agent to inspect code and write an implementation plan...'
                : 'Ask a coding question... (Enter to send, Shift+Enter for newline, Ctrl+V dán ảnh)'
            }
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onPaste={handlePaste}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void handleSend();
              }
            }}
          />

          <div className="ai-composer-footer">
            <label
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                fontSize: 11.5,
                color: 'var(--text-secondary)',
                cursor: 'pointer',
              }}
              title="Automatically execute AI shell commands without asking confirmation"
            >
              <input
                type="checkbox"
                checked={autoApproveCommands}
                onChange={(e) => onToggleAutoApprove(e.target.checked)}
              />
              <span>Auto-run cmds</span>
            </label>

            {activeRunId ? (
              <button type="button" className="ai-stop-btn" onClick={() => void handleStop()}>
                <Square size={11} />
                <span>Stop</span>
              </button>
            ) : (
              <button
                type="button"
                className="ai-send-btn"
                disabled={!prompt.trim() && attachments.length === 0}
                onClick={() => void handleSend()}
              >
                <Send size={12} />
                <span>Send</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
