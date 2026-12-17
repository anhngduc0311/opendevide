import React, { useEffect, useState } from 'react';
import {
  X,
  Sliders,
  Sparkles,
  FileJson,
  Eye,
  EyeOff,
  CheckCircle2,
  XCircle,
  Loader2,
  RefreshCw,
  Save,
} from 'lucide-react';
import type { IdeSettings, OpenCodeConfig } from '../types/ide';

interface SettingsModalProps {
  open: boolean;
  initialTab: 'editor' | 'ai';
  settings: IdeSettings;
  openCodeConfig: OpenCodeConfig;
  openCodePath: string;
  onClose: () => void;
  onUpdateSettings: (partial: Partial<IdeSettings>) => Promise<void>;
  onSaveOpenCode: (config: OpenCodeConfig) => Promise<{ success: boolean; error?: string }>;
  onNotify: (msg: string, level?: 'info' | 'success' | 'error') => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  initialTab,
  settings,
  openCodeConfig,
  openCodePath,
  onClose,
  onUpdateSettings,
  onSaveOpenCode,
  onNotify,
}) => {
  const [section, setSection] = useState<'editor' | 'ai' | 'json'>(initialTab);
  const [selectedProviderKey, setSelectedProviderKey] = useState('deepseek');
  const [baseURL, setBaseURL] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [providerApiMode, setProviderApiMode] = useState<'auto' | 'responses' | 'chat_completions' | 'opencode_cli'>('auto');
  const [showKey, setShowKey] = useState(false);
  const [rawJson, setRawJson] = useState('');
  const [jsonError, setJsonError] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    message: string;
    models?: Array<{ id: string; name: string }>;
  } | null>(null);

  const providerKeys = Object.keys(openCodeConfig.provider ?? {});

  const loadProviderFields = (provKey: string) => {
    const prov = openCodeConfig.provider?.[provKey];
    setSelectedProviderKey(provKey);
    setBaseURL(prov?.options?.baseURL ?? '');
    setApiKey(prov?.options?.apiKey ?? '');
    const m = prov?.options?.apiMode;
    setProviderApiMode(
      m === 'responses' || m === 'chat_completions' || m === 'opencode_cli' ? m : 'auto'
    );
    setTestResult(null);
  };

  useEffect(() => {
    if (!open) return;
    setSection(initialTab);
    const providers = openCodeConfig.provider ?? {};
    const provKey = settings.aiProviderId && providers[settings.aiProviderId]
      ? settings.aiProviderId
      : Object.keys(providers)[0] || 'openai';
    loadProviderFields(provKey);
    setRawJson(JSON.stringify(openCodeConfig, null, 2));
    setJsonError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialTab, openCodeConfig, settings.aiProviderId]);

  if (!open) return null;

  const providerKey = selectedProviderKey || providerKeys[0] || 'openai';

  const handleSaveProviderForm = async () => {
    const nextConfig: OpenCodeConfig = JSON.parse(JSON.stringify(openCodeConfig || {}));
    nextConfig.provider = nextConfig.provider ?? {};
    nextConfig.provider[providerKey] = nextConfig.provider[providerKey] ?? { options: {}, models: {} };
    nextConfig.provider[providerKey].options = {
      ...(nextConfig.provider[providerKey].options ?? {}),
      baseURL: baseURL.trim(),
      apiKey: apiKey.trim(),
      apiMode: providerApiMode,
    };
    const res = await onSaveOpenCode(nextConfig);
    if (res.success) {
      await onUpdateSettings({ aiProviderId: providerKey });
      setRawJson(JSON.stringify(nextConfig, null, 2));
      onNotify(`Saved "${providerKey}" provider settings to opencode.json`, 'success');
    } else {
      onNotify(res.error || 'Failed to save opencode.json', 'error');
    }
  };

  const handleSaveRawJson = async () => {
    try {
      const parsed = JSON.parse(rawJson) as OpenCodeConfig;
      setJsonError(null);
      const res = await onSaveOpenCode(parsed);
      if (res.success) {
        onNotify('Saved opencode.json and reloaded models!', 'success');
      } else {
        onNotify(res.error || 'Failed to write opencode.json', 'error');
      }
    } catch (err) {
      setJsonError(err instanceof Error ? err.message : 'Invalid JSON');
    }
  };

  const handleTestConnection = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await window.ide.ai.testConnection(baseURL, apiKey, providerKey);
      if (res.ok) {
        setTestResult({
          ok: true,
          message: `Connected! HTTP ${res.status} (${res.latencyMs}ms) — ${res.modelsCount} models available.`,
          models: res.models,
        });
      } else {
        setTestResult({
          ok: false,
          message: `Connection failed (${res.status || 'network'}): ${res.error || 'Unknown error'}`,
        });
      }
    } finally {
      setTesting(false);
    }
  };

  const handleSyncModels = async () => {
    if (!testResult?.models || testResult.models.length === 0) return;
    const nextConfig: OpenCodeConfig = JSON.parse(JSON.stringify(openCodeConfig || {}));
    nextConfig.provider = nextConfig.provider ?? {};
    nextConfig.provider[providerKey] = nextConfig.provider[providerKey] ?? { options: {}, models: {} };
    const existingModels = nextConfig.provider[providerKey].models ?? {};
    for (const m of testResult.models) {
      if (!existingModels[m.id]) {
        existingModels[m.id] = {
          name: m.name,
          options: { store: false },
          variants: { low: {}, medium: {}, high: {} },
        };
      }
    }
    nextConfig.provider[providerKey].models = existingModels;
    const res = await onSaveOpenCode(nextConfig);
    if (res.success) {
      setRawJson(JSON.stringify(nextConfig, null, 2));
      onNotify(`Synced ${testResult.models.length} models into opencode.json`, 'success');
    }
  };

  return (
    <div className="modal-backdrop centered" onMouseDown={onClose}>
      <div className="settings-modal" onMouseDown={(e) => e.stopPropagation()}>
        <div className="settings-header">
          <span>Settings — OpenDevIDE</span>
          <button type="button" className="icon-btn" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="settings-body">
          <div className="settings-nav">
            <button
              type="button"
              className={`settings-nav-btn ${section === 'editor' ? 'active' : ''}`}
              onClick={() => setSection('editor')}
            >
              <Sliders size={14} />
              <span>Editor &amp; Theme</span>
            </button>
            <button
              type="button"
              className={`settings-nav-btn ${section === 'ai' ? 'active' : ''}`}
              onClick={() => setSection('ai')}
            >
              <Sparkles size={14} />
              <span>AI Provider</span>
            </button>
            <button
              type="button"
              className={`settings-nav-btn ${section === 'json' ? 'active' : ''}`}
              onClick={() => setSection('json')}
            >
              <FileJson size={14} />
              <span>opencode.json</span>
            </button>
          </div>

          <div className="settings-content">
            {section === 'editor' && (
              <>
                <div className="setting-row">
                  <div className="setting-label">
                    <strong>Color Theme</strong>
                    <span>Choose workbench &amp; Monaco editor color theme</span>
                  </div>
                  <div className="setting-control">
                    <select
                      value={settings.theme}
                      onChange={(e) =>
                        void onUpdateSettings({ theme: e.target.value as IdeSettings['theme'] })
                      }
                    >
                      <option value="dark-plus">Dark+ (VS Code Default)</option>
                      <option value="one-dark">One Dark Pro</option>
                      <option value="light-plus">Light+ (VS Code Light)</option>
                    </select>
                  </div>
                </div>

                <div className="setting-row">
                  <div className="setting-label">
                    <strong>Editor Font Size</strong>
                    <span>Font size in pixels (11–26)</span>
                  </div>
                  <div className="setting-control">
                    <input
                      type="number"
                      min={11}
                      max={26}
                      value={settings.fontSize}
                      onChange={(e) =>
                        void onUpdateSettings({ fontSize: Math.max(11, Math.min(26, Number(e.target.value) || 14)) })
                      }
                    />
                  </div>
                </div>

                <div className="setting-row">
                  <div className="setting-label">
                    <strong>Tab Size</strong>
                    <span>Number of spaces per indentation level</span>
                  </div>
                  <div className="setting-control">
                    <select
                      value={settings.tabSize}
                      onChange={(e) => void onUpdateSettings({ tabSize: Number(e.target.value) })}
                    >
                      <option value={2}>2 spaces</option>
                      <option value={4}>4 spaces</option>
                      <option value={8}>8 spaces</option>
                    </select>
                  </div>
                </div>

                <div className="setting-row">
                  <div className="setting-label">
                    <strong>Word Wrap</strong>
                    <span>Wrap long lines inside editor viewport</span>
                  </div>
                  <div className="setting-control">
                    <select
                      value={settings.wordWrap}
                      onChange={(e) =>
                        void onUpdateSettings({ wordWrap: e.target.value as 'off' | 'on' })
                      }
                    >
                      <option value="off">Off</option>
                      <option value="on">On</option>
                    </select>
                  </div>
                </div>

                <div className="setting-row">
                  <div className="setting-label">
                    <strong>Minimap</strong>
                    <span>Show code minimap overview on the right side</span>
                  </div>
                  <div className="setting-control" style={{ display: 'flex', justifyContent: 'flex-end' }}>
                    <input
                      type="checkbox"
                      style={{ width: 18, height: 18 }}
                      checked={settings.minimap}
                      onChange={(e) => void onUpdateSettings({ minimap: e.target.checked })}
                    />
                  </div>
                </div>

                <div className="setting-row">
                  <div className="setting-label">
                    <strong>Line Numbers</strong>
                    <span>Line number display mode</span>
                  </div>
                  <div className="setting-control">
                    <select
                      value={settings.lineNumbers}
                      onChange={(e) =>
                        void onUpdateSettings({ lineNumbers: e.target.value as IdeSettings['lineNumbers'] })
                      }
                    >
                      <option value="on">On</option>
                      <option value="relative">Relative</option>
                      <option value="off">Off</option>
                    </select>
                  </div>
                </div>

                <div className="setting-row">
                  <div className="setting-label">
                    <strong>Auto Save</strong>
                    <span>Automatically save dirty files after a brief pause</span>
                  </div>
                  <div className="setting-control">
                    <select
                      value={settings.autoSave}
                      onChange={(e) =>
                        void onUpdateSettings({ autoSave: e.target.value as IdeSettings['autoSave'] })
                      }
                    >
                      <option value="off">Off (Manual Ctrl+S)</option>
                      <option value="afterDelay">After Delay (1s)</option>
                    </select>
                  </div>
                </div>
              </>
            )}

            {section === 'ai' && (
              <>
                <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                  Loaded config file: <code className="md-inline-code">{openCodePath}</code>
                </div>

                <div className="setting-row">
                  <div className="setting-label">
                    <strong>Active Provider</strong>
                    <span>Select which provider in opencode.json to edit &amp; use</span>
                  </div>
                  <div className="setting-control">
                    <select
                      value={providerKey}
                      onChange={(e) => {
                        const nextKey = e.target.value;
                        loadProviderFields(nextKey);
                        void onUpdateSettings({ aiProviderId: nextKey });
                      }}
                    >
                      {(providerKeys.length > 0 ? providerKeys : ['deepseek', 'openai']).map((k) => (
                        <option key={k} value={k}>
                          {k}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="setting-row">
                  <div className="setting-label">
                    <strong>Provider API Protocol</strong>
                    <span>DeepSeek uses Chat Completions; OmniAI/Codex uses Responses API</span>
                  </div>
                  <div className="setting-control">
                    <select
                      value={providerApiMode}
                      onChange={(e) =>
                        setProviderApiMode(
                          e.target.value as 'auto' | 'responses' | 'chat_completions' | 'opencode_cli'
                        )
                      }
                    >
                      <option value="auto">Auto-detect</option>
                      <option value="opencode_cli">OpenCode CLI (Local opencode run)</option>
                      <option value="chat_completions">Chat Completions (/v1/chat/completions)</option>
                      <option value="responses">Responses API (/v1/responses)</option>
                    </select>
                  </div>
                </div>

                <div className="setting-row">
                  <div className="setting-label">
                    <strong>Base URL</strong>
                    <span>OpenAI-compatible endpoint base URL</span>
                  </div>
                  <div className="setting-control" style={{ minWidth: 280 }}>
                    <input value={baseURL} onChange={(e) => setBaseURL(e.target.value)} placeholder="https://sub.omniai.cc/v1" />
                  </div>
                </div>

                <div className="setting-row">
                  <div className="setting-label">
                    <strong>API Key</strong>
                    <span>Stored locally in ~/.config/opencode/opencode.json</span>
                  </div>
                  <div className="setting-control" style={{ minWidth: 280, display: 'flex', gap: 6 }}>
                    <input
                      type={showKey ? 'text' : 'password'}
                      value={apiKey}
                      onChange={(e) => setApiKey(e.target.value)}
                      placeholder="sk-..."
                    />
                    <button
                      type="button"
                      className="secondary-btn"
                      onClick={() => setShowKey((v) => !v)}
                      title={showKey ? 'Hide key' : 'Show key'}
                    >
                      {showKey ? <EyeOff size={14} /> : <Eye size={14} />}
                    </button>
                  </div>
                </div>

                <div className="setting-row">
                  <div className="setting-label">
                    <strong>Auto-Approve AI Commands</strong>
                    <span>Allow AI Agent to execute terminal commands without asking confirmation</span>
                  </div>
                  <div className="setting-control" style={{ display: 'flex', justifyContent: 'flex-end' }}>
                    <input
                      type="checkbox"
                      style={{ width: 18, height: 18 }}
                      checked={settings.aiAutoApproveCommands}
                      onChange={(e) => void onUpdateSettings({ aiAutoApproveCommands: e.target.checked })}
                    />
                  </div>
                </div>

                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button type="button" className="primary-btn" onClick={() => void handleSaveProviderForm()}>
                    <Save size={14} />
                    <span>Save Provider Config</span>
                  </button>
                  <button
                    type="button"
                    className="secondary-btn"
                    disabled={testing}
                    onClick={() => void handleTestConnection()}
                  >
                    {testing ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} />}
                    <span>Test Connection (/v1/models)</span>
                  </button>
                  {testResult?.ok && testResult.models && testResult.models.length > 0 && (
                    <button type="button" className="secondary-btn" onClick={() => void handleSyncModels()}>
                      <span>Sync {testResult.models.length} Models</span>
                    </button>
                  )}
                </div>

                {testResult && (
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      padding: '10px 12px',
                      borderRadius: 6,
                      border: `1px solid ${testResult.ok ? 'var(--success)' : 'var(--error)'}`,
                      color: testResult.ok ? 'var(--success)' : 'var(--error)',
                      fontSize: 12.5,
                    }}
                  >
                    {testResult.ok ? <CheckCircle2 size={16} /> : <XCircle size={16} />}
                    <span>{testResult.message}</span>
                  </div>
                )}
              </>
            )}

            {section === 'json' && (
              <>
                <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                  Edit or paste your full OpenCode configuration directly ({openCodePath}):
                </div>
                <textarea
                  className="json-editor-area"
                  value={rawJson}
                  onChange={(e) => setRawJson(e.target.value)}
                  spellCheck={false}
                />
                {jsonError && <div className="ai-error-banner">JSON Parse Error: {jsonError}</div>}
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                  <button
                    type="button"
                    className="secondary-btn"
                    onClick={() => setRawJson(JSON.stringify(openCodeConfig, null, 2))}
                  >
                    Reset
                  </button>
                  <button type="button" className="primary-btn" onClick={() => void handleSaveRawJson()}>
                    <Save size={14} />
                    <span>Save opencode.json</span>
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
