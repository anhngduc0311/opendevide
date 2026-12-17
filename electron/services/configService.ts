import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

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

const DEFAULT_SETTINGS: IdeSettings = {
  theme: 'dark-plus',
  fontSize: 14,
  fontFamily: "'Cascadia Code', 'JetBrains Mono', 'Fira Code', Consolas, 'Courier New', monospace",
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

export function getOpenCodeConfigPath(): string {
  return path.join(os.homedir(), '.config', 'opencode', 'opencode.json');
}

export function getIdeDataDir(): string {
  return path.join(os.homedir(), '.opendevide');
}

export function getSettingsPath(): string {
  return path.join(getIdeDataDir(), 'settings.json');
}

export function getChatsPath(): string {
  return path.join(getIdeDataDir(), 'chats.json');
}

function ensureDir(dirPath: string): void {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

export function loadOpenCodeConfig(): { config: OpenCodeConfig; configPath: string; exists: boolean } {
  const configPath = getOpenCodeConfigPath();
  try {
    if (fs.existsSync(configPath)) {
      const raw = fs.readFileSync(configPath, 'utf8');
      const parsed = JSON.parse(raw) as OpenCodeConfig;
      return { config: parsed, configPath, exists: true };
    }
  } catch (err) {
    console.error('[configService] Failed to parse opencode.json:', err);
  }
  return {
    config: {
      provider: {
        openai: {
          options: {
            baseURL: 'https://api.openai.com/v1',
            apiKey: '',
          },
          models: {},
        },
      },
      agent: {
        build: { options: { store: false } },
        plan: { options: { store: false } },
      },
      $schema: 'https://opencode.ai/config.json',
    },
    configPath,
    exists: false,
  };
}

export function saveOpenCodeConfig(config: OpenCodeConfig): { success: boolean; configPath: string; error?: string } {
  const configPath = getOpenCodeConfigPath();
  try {
    ensureDir(path.dirname(configPath));
    fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf8');
    return { success: true, configPath };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return { success: false, configPath, error: message };
  }
}

export function loadSettings(): IdeSettings {
  const settingsPath = getSettingsPath();
  try {
    if (fs.existsSync(settingsPath)) {
      const raw = fs.readFileSync(settingsPath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<IdeSettings>;
      return { ...DEFAULT_SETTINGS, ...parsed };
    }
  } catch (err) {
    console.error('[configService] Failed to read settings.json:', err);
  }
  return { ...DEFAULT_SETTINGS };
}

export function saveSettings(partial: Partial<IdeSettings>): IdeSettings {
  const current = loadSettings();
  const next: IdeSettings = { ...current, ...partial };
  const settingsPath = getSettingsPath();
  try {
    ensureDir(path.dirname(settingsPath));
    fs.writeFileSync(settingsPath, JSON.stringify(next, null, 2), 'utf8');
  } catch (err) {
    console.error('[configService] Failed to save settings.json:', err);
  }
  return next;
}

export function addRecentWorkspace(workspacePath: string): IdeSettings {
  const current = loadSettings();
  const normalized = path.resolve(workspacePath);
  const filtered = current.recentWorkspaces.filter(
    (p) => path.resolve(p).toLowerCase() !== normalized.toLowerCase()
  );
  const recentWorkspaces = [normalized, ...filtered].slice(0, 12);
  return saveSettings({ recentWorkspaces, lastWorkspace: normalized });
}

export function loadChats(): unknown[] {
  const chatsPath = getChatsPath();
  try {
    if (fs.existsSync(chatsPath)) {
      const raw = fs.readFileSync(chatsPath, 'utf8');
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    }
  } catch (err) {
    console.error('[configService] Failed to load chats.json:', err);
  }
  return [];
}

export function saveChats(chats: unknown[]): boolean {
  const chatsPath = getChatsPath();
  try {
    ensureDir(path.dirname(chatsPath));
    fs.writeFileSync(chatsPath, JSON.stringify(chats, null, 2), 'utf8');
    return true;
  } catch (err) {
    console.error('[configService] Failed to save chats.json:', err);
    return false;
  }
}
