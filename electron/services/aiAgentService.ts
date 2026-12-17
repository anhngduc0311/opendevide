import * as fs from 'fs';
import * as path from 'path';
import { exec, spawn } from 'child_process';
import type { WebContents } from 'electron';
import { loadOpenCodeConfig, loadSettings } from './configService';
import { readDirectory, readFileContent, searchWorkspace, writeFileContent } from './fsService';

export type AgentMode = 'build' | 'plan' | 'ask';

export interface ChatHistoryMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface AttachedContextFile {
  path: string;
  relativePath: string;
  content?: string;
  selection?: {
    startLine: number;
    endLine: number;
    text: string;
  };
}

export interface AgentRunRequest {
  runId: string;
  mode: AgentMode;
  model: string;
  providerId?: string;
  variant?: string;
  workspacePath: string | null;
  messages: ChatHistoryMessage[];
  attachedFiles?: AttachedContextFile[];
  autoApproveCommands?: boolean;
  cliSessionId?: string;
}

export interface FileChangeRecord {
  path: string;
  relativePath: string;
  action: 'write' | 'edit' | 'delete';
  beforeContent: string;
  afterContent: string;
  existedBefore: boolean;
}

interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

interface PendingToolCall {
  callId: string;
  name: string;
  arguments: string;
}

const activeAbortControllers = new Map<string, AbortController>();
const pendingApprovals = new Map<string, (approved: boolean) => void>();

const BUILD_TOOLS: ToolDefinition[] = [
  {
    name: 'list_directory',
    description: 'List files and folders inside a directory relative to the workspace root.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative directory path inside workspace (empty or "." for root).' },
        depth: { type: 'number', description: 'Optional max traversal depth (1 to 3, default 2).' },
      },
    },
  },
  {
    name: 'read_file',
    description: 'Read a text file in the workspace with line numbers.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative or absolute path to the file.' },
        start_line: { type: 'number', description: '1-based start line (optional).' },
        end_line: { type: 'number', description: '1-based end line inclusive (optional).' },
      },
      required: ['path'],
    },
  },
  {
    name: 'search_files',
    description: 'Search text or regex patterns across files in the workspace.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Text or regex pattern to search.' },
        is_regex: { type: 'boolean', description: 'Treat query as regular expression.' },
        include: { type: 'string', description: 'Optional glob include filter, e.g. "*.ts,*.tsx".' },
      },
      required: ['query'],
    },
  },
  {
    name: 'write_file',
    description: 'Create a new file or completely overwrite an existing file inside the workspace.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative file path inside workspace.' },
        content: { type: 'string', description: 'Full file contents to write.' },
      },
      required: ['path', 'content'],
    },
  },
  {
    name: 'edit_file',
    description: 'Replace an exact snippet of text inside an existing workspace file.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative file path inside workspace.' },
        old_text: { type: 'string', description: 'Exact existing text to replace (must uniquely match).' },
        new_text: { type: 'string', description: 'Replacement text.' },
      },
      required: ['path', 'old_text', 'new_text'],
    },
  },
  {
    name: 'delete_file',
    description: 'Delete a file inside the workspace.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative file path inside workspace.' },
      },
      required: ['path'],
    },
  },
  {
    name: 'run_command',
    description: 'Run a shell command in the workspace root directory (PowerShell on Windows).',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Command string to execute.' },
        cwd: { type: 'string', description: 'Optional relative working directory inside workspace.' },
      },
      required: ['command'],
    },
  },
];

const PLAN_TOOLS: ToolDefinition[] = BUILD_TOOLS.filter((t) =>
  ['list_directory', 'read_file', 'search_files'].includes(t.name)
);

function resolveWorkspacePath(workspacePath: string, inputPath: string): { fullPath: string; relativePath: string } {
  const root = path.resolve(workspacePath);
  const candidate = path.isAbsolute(inputPath)
    ? path.resolve(inputPath)
    : path.resolve(root, inputPath || '.');
  const rel = path.relative(root, candidate);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Access denied: "${inputPath}" is outside the active workspace.`);
  }
  return { fullPath: candidate, relativePath: rel.replace(/\\/g, '/') || '.' };
}

function getProviderCredentials(providerId?: string, modelId?: string): {
  providerId: string;
  baseURL: string;
  apiKey: string;
  storeOption: boolean;
  providerApiMode?: 'responses' | 'chat_completions' | 'opencode_cli' | 'auto';
} {
  const { config } = loadOpenCodeConfig();
  const providers = config.provider ?? {};
  const selectedId = providerId && providers[providerId] ? providerId : Object.keys(providers)[0] ?? 'openai';
  const provider = providers[selectedId];
  const baseURL = (provider?.options?.baseURL ?? '').trim().replace(/\/+$/, '');
  const apiKey = (provider?.options?.apiKey ?? '').trim();
  const storeOption = config.agent?.build?.options?.store === true ? true : false;
  const modelMode = modelId ? provider?.models?.[modelId]?.options?.apiMode : undefined;
  const rawMode = modelMode ?? provider?.options?.apiMode;
  const providerApiMode =
    rawMode === 'responses' ||
    rawMode === 'chat_completions' ||
    rawMode === 'opencode_cli' ||
    rawMode === 'auto'
      ? rawMode
      : undefined;
  return { providerId: selectedId, baseURL, apiKey, storeOption, providerApiMode };
}

function shouldUseOpenCodeCli(
  settingsMode: 'responses' | 'chat_completions' | 'opencode_cli' | 'auto',
  providerMode: 'responses' | 'chat_completions' | 'opencode_cli' | 'auto' | undefined,
  providerId: string
): boolean {
  if (providerMode === 'opencode_cli' || settingsMode === 'opencode_cli') return true;
  if (providerMode === 'responses' || providerMode === 'chat_completions') return false;
  return providerId.toLowerCase() === 'opencode';
}

function resolveUseResponsesApi(
  settingsMode: 'responses' | 'chat_completions' | 'opencode_cli' | 'auto',
  providerMode: 'responses' | 'chat_completions' | 'opencode_cli' | 'auto' | undefined,
  baseURL: string,
  providerId: string
): boolean {
  const effective = providerMode && providerMode !== 'auto' ? providerMode : settingsMode;
  if (effective === 'responses') return true;
  if (effective === 'chat_completions') return false;
  // Auto heuristic: DeepSeek & standard OpenAI-compatible gateways use Chat Completions; OmniAI/Codex uses Responses
  const lowerUrl = baseURL.toLowerCase();
  const lowerId = providerId.toLowerCase();
  if (lowerId.includes('deepseek') || lowerUrl.includes('deepseek.com')) {
    return false;
  }
  if (lowerUrl.includes('omniai.cc') || lowerUrl.includes('codex')) {
    return true;
  }
  return false;
}

function buildSystemInstructions(mode: AgentMode, workspacePath: string | null, attachedFiles?: AttachedContextFile[]): string {
  const workspaceInfo = workspacePath
    ? `Active workspace root: ${workspacePath}\nOS: ${process.platform}`
    : `No workspace folder is currently open.\nOS: ${process.platform}`;

  let rolePrompt = '';
  if (mode === 'build') {
    rolePrompt = [
      'You are OpenDevIDE AI Coding Agent running in BUILD mode inside a VS Code-style desktop IDE.',
      'You can inspect files, search code, create/edit/delete workspace files, and run terminal commands using your tools.',
      'Always read existing files before editing them. Prefer surgical edit_file calls over full write_file rewrites when modifying existing files.',
      'After making edits, briefly summarize what you changed and suggest verification steps if appropriate.',
      'Reply in the same language as the user (e.g. Vietnamese if the user writes in Vietnamese).',
    ].join('\n');
  } else if (mode === 'plan') {
    rolePrompt = [
      'You are OpenDevIDE AI Coding Agent running in PLAN mode (read-only analysis & architecture).',
      'Inspect the codebase thoroughly using list_directory, read_file, and search_files, then produce a clear, actionable step-by-step implementation plan.',
      'Do NOT claim to have edited files. Reply in the same language as the user.',
    ].join('\n');
  } else {
    rolePrompt = [
      'You are OpenDevIDE AI Coding Assistant running in ASK mode.',
      'Answer coding questions clearly, concisely, and accurately using Markdown code blocks with language tags.',
      'Reply in the same language as the user.',
    ].join('\n');
  }

  let contextBlock = '';
  if (attachedFiles && attachedFiles.length > 0) {
    const parts: string[] = ['\nAttached IDE Context:'];
    for (const file of attachedFiles) {
      if (file.selection?.text) {
        parts.push(
          `\n--- Selection from ${file.relativePath} (lines ${file.selection.startLine}-${file.selection.endLine}) ---\n${file.selection.text}\n--- End Selection ---`
        );
      } else if (file.content !== undefined) {
        const snippet = file.content.length > 16000 ? file.content.slice(0, 16000) + '\n... [truncated]' : file.content;
        parts.push(`\n--- File: ${file.relativePath} ---\n${snippet}\n--- End File ---`);
      } else if (workspacePath) {
        try {
          const { fullPath } = resolveWorkspacePath(workspacePath, file.path);
          const { content, isBinary } = readFileContent(fullPath);
          if (!isBinary) {
            const snippet = content.length > 16000 ? content.slice(0, 16000) + '\n... [truncated]' : content;
            parts.push(`\n--- File: ${file.relativePath} ---\n${snippet}\n--- End File ---`);
          }
        } catch {
          // ignore unreadable attachment
        }
      }
    }
    contextBlock = parts.join('\n');
  }

  return `${rolePrompt}\n\n${workspaceInfo}${contextBlock}`;
}

function listTreeRecursive(dirPath: string, rootPath: string, depth: number, currentDepth = 0, lines: string[] = []): string[] {
  if (currentDepth >= depth || lines.length >= 300) return lines;
  const entries = readDirectory(dirPath);
  const ignored = new Set(['node_modules', '.git', 'dist', 'dist-electron', 'release', '__pycache__', 'target']);
  for (const entry of entries) {
    if (lines.length >= 300) break;
    if (entry.isDirectory && ignored.has(entry.name)) continue;
    const indent = '  '.repeat(currentDepth);
    lines.push(`${indent}${entry.isDirectory ? '[dir] ' : ''}${entry.name}`);
    if (entry.isDirectory) {
      listTreeRecursive(entry.path, rootPath, depth, currentDepth + 1, lines);
    }
  }
  return lines;
}

function runShellCommand(command: string, cwd: string, signal: AbortSignal): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  return new Promise((resolve) => {
    const shell = process.platform === 'win32' ? 'powershell.exe' : '/bin/bash';
    const child = exec(
      command,
      { cwd, shell, timeout: 60000, maxBuffer: 4 * 1024 * 1024, windowsHide: true },
      (error, stdout, stderr) => {
        const exitCode = error && typeof error.code === 'number' ? error.code : error ? 1 : 0;
        resolve({ stdout: stdout ?? '', stderr: stderr ?? '', exitCode });
      }
    );
    const onAbort = () => {
      try {
        child.kill();
      } catch {
        // ignore
      }
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function executeAgentTool(
  name: string,
  rawArgs: string,
  ctx: {
    runId: string;
    toolCallId: string;
    workspacePath: string | null;
    autoApproveCommands: boolean;
    sender: WebContents;
    signal: AbortSignal;
  }
): Promise<{ output: string; success: boolean; fileChange?: FileChangeRecord }> {
  let args: Record<string, unknown> = {};
  try {
    args = rawArgs.trim() ? (JSON.parse(rawArgs) as Record<string, unknown>) : {};
  } catch (err) {
    return { output: `Invalid JSON arguments: ${err instanceof Error ? err.message : String(err)}`, success: false };
  }

  if (!ctx.workspacePath) {
    return { output: 'Error: No workspace folder is currently open in OpenDevIDE.', success: false };
  }

  try {
    switch (name) {
      case 'list_directory': {
        const target = typeof args.path === 'string' ? args.path : '.';
        const depth = Math.min(3, Math.max(1, Number(args.depth ?? 2)));
        const { fullPath, relativePath } = resolveWorkspacePath(ctx.workspacePath, target);
        const lines = listTreeRecursive(fullPath, ctx.workspacePath, depth);
        return {
          output: `Directory ${relativePath}:\n${lines.join('\n') || '(empty)'}`,
          success: true,
        };
      }

      case 'read_file': {
        const filePathArg = String(args.path ?? '');
        const { fullPath, relativePath } = resolveWorkspacePath(ctx.workspacePath, filePathArg);
        const { content, isBinary } = readFileContent(fullPath);
        if (isBinary) {
          return { output: `File "${relativePath}" is a binary file and cannot be read as text.`, success: false };
        }
        const allLines = content.split(/\r?\n/);
        const startLine = Math.max(1, Number(args.start_line ?? 1));
        const endLine = Math.min(allLines.length, Number(args.end_line ?? Math.min(allLines.length, startLine + 399)));
        const numbered = allLines
          .slice(startLine - 1, endLine)
          .map((line, idx) => `${startLine + idx}: ${line}`)
          .join('\n');
        return {
          output: `File: ${relativePath} (lines ${startLine}-${endLine} of ${allLines.length})\n${numbered}`,
          success: true,
        };
      }

      case 'search_files': {
        const query = String(args.query ?? '');
        const res = searchWorkspace(ctx.workspacePath, {
          query,
          isRegex: Boolean(args.is_regex),
          includePattern: typeof args.include === 'string' ? args.include : undefined,
          maxResults: 120,
        });
        if (res.error) return { output: `Search error: ${res.error}`, success: false };
        if (res.totalMatches === 0) return { output: `No matches found for "${query}".`, success: true };
        const formatted = res.results
          .map((file) =>
            `${file.relativePath}:\n` +
            file.matches.slice(0, 15).map((m) => `  L${m.line}:${m.column}: ${m.lineText.trim()}`).join('\n')
          )
          .join('\n\n');
        return {
          output: `Found ${res.totalMatches} matches${res.truncated ? ' (truncated)' : ''}:\n\n${formatted}`,
          success: true,
        };
      }

      case 'write_file': {
        const filePathArg = String(args.path ?? '');
        const content = String(args.content ?? '');
        const { fullPath, relativePath } = resolveWorkspacePath(ctx.workspacePath, filePathArg);
        const existedBefore = fs.existsSync(fullPath);
        const beforeContent = existedBefore ? fs.readFileSync(fullPath, 'utf8') : '';
        const res = writeFileContent(fullPath, content);
        if (!res.success) return { output: `Failed to write ${relativePath}: ${res.error}`, success: false };
        return {
          output: `${existedBefore ? 'Updated' : 'Created'} ${relativePath} (${content.split(/\r?\n/).length} lines).`,
          success: true,
          fileChange: {
            path: fullPath,
            relativePath,
            action: 'write',
            beforeContent,
            afterContent: content,
            existedBefore,
          },
        };
      }

      case 'edit_file': {
        const filePathArg = String(args.path ?? '');
        const oldText = String(args.old_text ?? '');
        const newText = String(args.new_text ?? '');
        const { fullPath, relativePath } = resolveWorkspacePath(ctx.workspacePath, filePathArg);
        if (!fs.existsSync(fullPath)) {
          return { output: `File not found: ${relativePath}`, success: false };
        }
        const beforeContent = fs.readFileSync(fullPath, 'utf8');
        const normalizeEol = (s: string) => s.replace(/\r\n/g, '\n');
        const hasCrlf = beforeContent.includes('\r\n');
        const normContent = normalizeEol(beforeContent);
        const normOld = normalizeEol(oldText);
        const normNew = normalizeEol(newText);

        if (!normOld) {
          return { output: 'old_text cannot be empty.', success: false };
        }
        const firstIdx = normContent.indexOf(normOld);
        if (firstIdx === -1) {
          return { output: `Could not find exact old_text match in ${relativePath}. Please read_file and verify exact text.`, success: false };
        }
        const secondIdx = normContent.indexOf(normOld, firstIdx + normOld.length);
        if (secondIdx !== -1) {
          return { output: `old_text matched multiple locations in ${relativePath}. Provide more surrounding context.`, success: false };
        }

        let afterNorm = normContent.slice(0, firstIdx) + normNew + normContent.slice(firstIdx + normOld.length);
        const afterContent = hasCrlf ? afterNorm.replace(/\n/g, '\r\n') : afterNorm;
        const res = writeFileContent(fullPath, afterContent);
        if (!res.success) return { output: `Failed to save ${relativePath}: ${res.error}`, success: false };
        return {
          output: `Successfully edited ${relativePath}.`,
          success: true,
          fileChange: {
            path: fullPath,
            relativePath,
            action: 'edit',
            beforeContent,
            afterContent,
            existedBefore: true,
          },
        };
      }

      case 'delete_file': {
        const filePathArg = String(args.path ?? '');
        const { fullPath, relativePath } = resolveWorkspacePath(ctx.workspacePath, filePathArg);
        if (!fs.existsSync(fullPath)) {
          return { output: `File not found: ${relativePath}`, success: false };
        }
        const beforeContent = fs.statSync(fullPath).isFile() ? fs.readFileSync(fullPath, 'utf8') : '';
        fs.rmSync(fullPath, { recursive: false, force: true });
        return {
          output: `Deleted ${relativePath}.`,
          success: true,
          fileChange: {
            path: fullPath,
            relativePath,
            action: 'delete',
            beforeContent,
            afterContent: '',
            existedBefore: true,
          },
        };
      }

      case 'run_command': {
        const command = String(args.command ?? '').trim();
        if (!command) return { output: 'Command cannot be empty.', success: false };
        const cwdArg = typeof args.cwd === 'string' && args.cwd.trim() ? args.cwd : '.';
        const { fullPath: cwdPath } = resolveWorkspacePath(ctx.workspacePath, cwdArg);

        if (!ctx.autoApproveCommands) {
          if (!ctx.sender.isDestroyed()) {
            ctx.sender.send('ai:event', {
              runId: ctx.runId,
              type: 'tool-approval-required',
              toolCallId: ctx.toolCallId,
              name,
              args,
            });
          }
          const approved = await new Promise<boolean>((resolve) => {
            pendingApprovals.set(ctx.toolCallId, resolve);
            ctx.signal.addEventListener(
              'abort',
              () => {
                pendingApprovals.delete(ctx.toolCallId);
                resolve(false);
              },
              { once: true }
            );
          });
          if (!approved) {
            return { output: 'Command execution was denied by the user.', success: false };
          }
        }

        const cmdRes = await runShellCommand(command, cwdPath, ctx.signal);
        const combined = [
          `Exit code: ${cmdRes.exitCode}`,
          cmdRes.stdout ? `STDOUT:\n${cmdRes.stdout.slice(0, 12000)}` : '',
          cmdRes.stderr ? `STDERR:\n${cmdRes.stderr.slice(0, 6000)}` : '',
        ]
          .filter(Boolean)
          .join('\n\n');
        return { output: combined, success: cmdRes.exitCode === 0 };
      }

      default:
        return { output: `Unknown tool: ${name}`, success: false };
    }
  } catch (err: unknown) {
    return { output: `Tool error: ${err instanceof Error ? err.message : String(err)}`, success: false };
  }
}

async function parseSseStream(
  response: Response,
  onEvent: (eventName: string, dataStr: string) => void
): Promise<void> {
  if (!response.body) return;
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let currentEvent = '';
  let currentDataLines: string[] = [];

  const flushEvent = () => {
    if (currentDataLines.length > 0) {
      const dataStr = currentDataLines.join('\n');
      onEvent(currentEvent || 'message', dataStr);
    }
    currentEvent = '';
    currentDataLines = [];
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';

    for (const line of lines) {
      if (line === '') {
        flushEvent();
      } else if (line.startsWith('event:')) {
        currentEvent = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        currentDataLines.push(line.slice(5).trimStart());
      }
    }
  }
  flushEvent();
}

interface TurnStreamResult {
  text: string;
  reasoning: string;
  toolCalls: PendingToolCall[];
  inputTokens?: number;
  outputTokens?: number;
  responseItems?: unknown[];
}

async function streamResponsesApiTurn(params: {
  baseURL: string;
  apiKey: string;
  model: string;
  instructions: string;
  input: unknown[];
  tools: ToolDefinition[];
  variant?: string;
  store: boolean;
  signal: AbortSignal;
  onTextDelta: (delta: string) => void;
  onReasoningDelta: (delta: string) => void;
}): Promise<TurnStreamResult> {
  const body: Record<string, unknown> = {
    model: params.model,
    instructions: params.instructions,
    input: params.input,
    stream: true,
    store: params.store,
  };

  if (params.tools.length > 0) {
    body.tools = params.tools.map((t) => ({
      type: 'function',
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    }));
  }

  if (params.variant && params.variant !== 'none') {
    body.reasoning = { effort: params.variant };
  }

  const res = await fetch(`${params.baseURL}/responses`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
      Authorization: `Bearer ${params.apiKey}`,
    },
    body: JSON.stringify(body),
    signal: params.signal,
  });

  if (!res.ok) {
    const errText = await res.text();
    let msg = `HTTP ${res.status}`;
    try {
      const parsed = JSON.parse(errText);
      msg = parsed?.error?.message || parsed?.message || errText.slice(0, 400);
    } catch {
      msg = errText.slice(0, 400) || msg;
    }
    throw Object.assign(new Error(msg), { status: res.status, rawBody: errText });
  }

  let text = '';
  let reasoning = '';
  const toolCallsMap = new Map<string, PendingToolCall>();
  const toolCallOrder: string[] = [];
  let inputTokens: number | undefined;
  let outputTokens: number | undefined;
  const responseItems: unknown[] = [];

  await parseSseStream(res, (eventName, dataStr) => {
    if (dataStr === '[DONE]') return;
    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(dataStr) as Record<string, unknown>;
    } catch {
      return;
    }

    const type = String(payload.type || eventName || '');

    if (type === 'response.output_text.delta' && typeof payload.delta === 'string') {
      text += payload.delta;
      params.onTextDelta(payload.delta);
    } else if (
      (type === 'response.reasoning_summary_text.delta' ||
        type === 'response.reasoning_text.delta' ||
        type === 'response.reasoning.delta') &&
      typeof payload.delta === 'string'
    ) {
      reasoning += payload.delta;
      params.onReasoningDelta(payload.delta);
    } else if (type === 'response.output_item.added') {
      const item = payload.item as Record<string, unknown> | undefined;
      if (item && item.type === 'function_call') {
        const key = String(item.id || item.call_id || toolCallOrder.length);
        const callId = String(item.call_id || item.id || `call_${toolCallOrder.length}`);
        toolCallsMap.set(key, {
          callId,
          name: String(item.name || ''),
          arguments: String(item.arguments || ''),
        });
        if (!toolCallOrder.includes(key)) toolCallOrder.push(key);
      }
    } else if (type === 'response.function_call_arguments.delta') {
      const key = String(payload.item_id || toolCallOrder[toolCallOrder.length - 1] || '');
      const existing = toolCallsMap.get(key);
      if (existing && typeof payload.delta === 'string') {
        existing.arguments += payload.delta;
      }
    } else if (type === 'response.output_item.done') {
      const item = payload.item as Record<string, unknown> | undefined;
      if (item) {
        if (item.type === 'function_call') {
          const key = String(item.id || item.call_id || '');
          const callId = String(item.call_id || item.id || `call_${toolCallOrder.length}`);
          const tc: PendingToolCall = {
            callId,
            name: String(item.name || ''),
            arguments: String(item.arguments || '{}'),
          };
          toolCallsMap.set(key, tc);
          if (!toolCallOrder.includes(key)) toolCallOrder.push(key);
          responseItems.push({
            type: 'function_call',
            call_id: tc.callId,
            name: tc.name,
            arguments: tc.arguments,
          });
        } else if (item.type === 'message') {
          responseItems.push(item);
        }
      }
    } else if (type === 'response.completed') {
      const resp = payload.response as Record<string, unknown> | undefined;
      const usage = resp?.usage as Record<string, number> | undefined;
      if (usage) {
        inputTokens = usage.input_tokens;
        outputTokens = usage.output_tokens;
      }
    } else if (type === 'response.failed' || type === 'error') {
      const errObj = (payload.error || (payload.response as Record<string, unknown>)?.error) as Record<string, unknown> | undefined;
      throw new Error(String(errObj?.message || 'Responses API stream failed'));
    }
  });

  const toolCalls = toolCallOrder.map((k) => toolCallsMap.get(k)!).filter(Boolean);
  return { text, reasoning, toolCalls, inputTokens, outputTokens, responseItems };
}

async function streamChatCompletionsTurn(params: {
  baseURL: string;
  apiKey: string;
  model: string;
  messages: unknown[];
  tools: ToolDefinition[];
  variant?: string;
  store: boolean;
  signal: AbortSignal;
  onTextDelta: (delta: string) => void;
  onReasoningDelta: (delta: string) => void;
}): Promise<TurnStreamResult> {
  const body: Record<string, unknown> = {
    model: params.model,
    messages: params.messages,
    stream: true,
    store: params.store,
  };

  if (params.tools.length > 0) {
    body.tools = params.tools.map((t) => ({
      type: 'function',
      function: {
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      },
    }));
  }

  if (params.variant && params.variant !== 'none') {
    body.reasoning_effort = params.variant;
  }

  const res = await fetch(`${params.baseURL}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
      Authorization: `Bearer ${params.apiKey}`,
    },
    body: JSON.stringify(body),
    signal: params.signal,
  });

  if (!res.ok) {
    const errText = await res.text();
    let msg = `HTTP ${res.status}`;
    try {
      const parsed = JSON.parse(errText);
      msg = parsed?.error?.message || parsed?.message || errText.slice(0, 400);
    } catch {
      msg = errText.slice(0, 400) || msg;
    }
    throw Object.assign(new Error(msg), { status: res.status, rawBody: errText });
  }

  let text = '';
  let reasoning = '';
  const tcByIndex = new Map<number, PendingToolCall>();
  let inputTokens: number | undefined;
  let outputTokens: number | undefined;

  await parseSseStream(res, (_eventName, dataStr) => {
    if (dataStr === '[DONE]') return;
    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(dataStr) as Record<string, unknown>;
    } catch {
      return;
    }

    const usage = payload.usage as Record<string, number> | undefined;
    if (usage) {
      inputTokens = usage.prompt_tokens;
      outputTokens = usage.completion_tokens;
    }

    const choices = payload.choices as Array<Record<string, unknown>> | undefined;
    const delta = choices?.[0]?.delta as Record<string, unknown> | undefined;
    if (!delta) return;

    if (typeof delta.content === 'string' && delta.content) {
      text += delta.content;
      params.onTextDelta(delta.content);
    }
    if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) {
      reasoning += delta.reasoning_content;
      params.onReasoningDelta(delta.reasoning_content);
    }

    const deltaToolCalls = delta.tool_calls as Array<Record<string, unknown>> | undefined;
    if (Array.isArray(deltaToolCalls)) {
      for (const tc of deltaToolCalls) {
        const idx = Number(tc.index ?? 0);
        const existing = tcByIndex.get(idx) ?? {
          callId: String(tc.id || `call_${idx}`),
          name: '',
          arguments: '',
        };
        if (tc.id) existing.callId = String(tc.id);
        const fn = tc.function as Record<string, unknown> | undefined;
        if (fn?.name) existing.name += String(fn.name);
        if (fn?.arguments) existing.arguments += String(fn.arguments);
        tcByIndex.set(idx, existing);
      }
    }
  });

  const toolCalls = Array.from(tcByIndex.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([, tc]) => tc);

  return { text, reasoning, toolCalls, inputTokens, outputTokens };
}

async function runOpenCodeCliChat(
  sender: WebContents,
  req: AgentRunRequest,
  resolvedProviderId: string,
  controller: AbortController
): Promise<void> {
  const emit = (payload: Record<string, unknown>) => {
    if (!sender.isDestroyed()) {
      sender.send('ai:event', { runId: req.runId, ...payload });
    }
  };

  const lastUserMsg = [...req.messages].reverse().find((m) => m.role === 'user')?.content ?? '';
  if (!lastUserMsg.trim()) {
    emit({ type: 'done' });
    return;
  }

  // Build prompt including any IDE selection/file context
  const promptParts: string[] = [];
  if (req.attachedFiles && req.attachedFiles.length > 0) {
    for (const f of req.attachedFiles) {
      if (f.selection?.text) {
        promptParts.push(
          `[Context selection from ${f.relativePath} lines ${f.selection.startLine}-${f.selection.endLine}]\n\`\`\`\n${f.selection.text}\n\`\`\``
        );
      } else {
        promptParts.push(`[Active/Attached file: ${f.relativePath}]`);
      }
    }
  }
  if (req.mode === 'ask') {
    promptParts.push('(Answer directly without modifying files unless explicitly asked.)');
  }
  promptParts.push(lastUserMsg);
  const fullPrompt = promptParts.join('\n\n');

  const modelSpec = `${resolvedProviderId}/${req.model}${
    req.variant && req.variant !== 'none' ? `#${req.variant}` : ''
  }`;
  const cliArgs = ['run', '--format', 'json', '--thinking', '--model', modelSpec, '--auto'];
  if (req.mode === 'plan') {
    cliArgs.push('--agent', 'plan');
  } else {
    cliArgs.push('--agent', 'build');
  }
  if (req.cliSessionId) {
    cliArgs.push('--session', req.cliSessionId);
  }

  const cwd = req.workspacePath && fs.existsSync(req.workspacePath) ? req.workspacePath : process.cwd();
  const cmd = process.platform === 'win32' ? 'cmd.exe' : 'opencode';
  const args = process.platform === 'win32' ? ['/c', 'opencode', ...cliArgs] : cliArgs;

  await new Promise<void>((resolve) => {
    const child = spawn(cmd, args, {
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    const onAbort = () => {
      try {
        if (process.platform === 'win32' && child.pid) {
          exec(`taskkill /pid ${child.pid} /T /F`, { windowsHide: true });
        } else {
          child.kill('SIGTERM');
        }
      } catch {
        // ignore
      }
    };
    controller.signal.addEventListener('abort', onAbort, { once: true });

    let stdoutBuf = '';
    let stderrText = '';
    let emittedText = false;
    let totalIn = 0;
    let totalOut = 0;
    let capturedSessionId = req.cliSessionId || '';

    const handleJsonLine = (line: string) => {
      const trimmed = line.trim();
      if (!trimmed.startsWith('{')) return;
      let ev: Record<string, unknown>;
      try {
        ev = JSON.parse(trimmed) as Record<string, unknown>;
      } catch {
        return;
      }

      if (typeof ev.sessionID === 'string' && ev.sessionID && ev.sessionID !== capturedSessionId) {
        capturedSessionId = ev.sessionID;
        emit({ type: 'cli-session', cliSessionId: capturedSessionId });
      }

      const evType = String(ev.type || '');
      const part = (ev.part as Record<string, unknown> | undefined) ?? {};

      if (evType === 'text' && typeof part.text === 'string' && part.text) {
        emittedText = true;
        emit({ type: 'text-delta', delta: part.text });
      } else if ((evType === 'reasoning' || evType === 'thinking') && typeof part.text === 'string' && part.text) {
        emit({ type: 'reasoning-delta', delta: part.text });
      } else if (evType === 'tool_use') {
        const toolCallId = String(part.id || part.partID || `oc_tool_${Date.now()}`);
        const toolName = String(part.tool || 'tool');
        const state = (part.state as Record<string, unknown> | undefined) ?? {};
        const inputArgs = (state.input as Record<string, unknown> | undefined) ?? {};
        const status = String(state.status || 'completed');
        const output = typeof state.output === 'string' ? state.output : JSON.stringify(state.output ?? '');
        const success = status !== 'error' && status !== 'failed';

        emit({ type: 'tool-start', toolCallId, name: toolName, args: inputArgs });
        emit({ type: 'tool-result', toolCallId, name: toolName, args: inputArgs, result: output, success });

        if (['write', 'edit', 'patch', 'bash', 'delete', 'multiedit'].includes(toolName.toLowerCase())) {
          emit({ type: 'workspace-refresh' });
        }
      } else if (evType === 'step_finish') {
        const tokens = part.tokens as Record<string, number> | undefined;
        if (tokens) {
          totalIn += Number(tokens.input ?? 0);
          totalOut += Number(tokens.output ?? 0);
          emit({ type: 'usage', inputTokens: totalIn, outputTokens: totalOut });
        }
      } else if (evType === 'error') {
        const errObj = ev.error as Record<string, unknown> | string | undefined;
        const msg = typeof errObj === 'string' ? errObj : String(errObj?.message || JSON.stringify(errObj || ev));
        emit({ type: 'error', message: msg });
      }
    };

    child.stdout.on('data', (chunk: Buffer) => {
      stdoutBuf += chunk.toString('utf8');
      const lines = stdoutBuf.split(/\r?\n/);
      stdoutBuf = lines.pop() ?? '';
      for (const l of lines) handleJsonLine(l);
    });

    child.stderr.on('data', (chunk: Buffer) => {
      stderrText += chunk.toString('utf8');
    });

    child.on('error', (err) => {
      emit({
        type: 'error',
        message: `Failed to launch opencode CLI: ${err.message}. Make sure "opencode" is installed and in PATH.`,
      });
      resolve();
    });

    child.on('close', (code) => {
      if (stdoutBuf.trim()) handleJsonLine(stdoutBuf);
      if (controller.signal.aborted) {
        emit({ type: 'done', aborted: true });
      } else if (code !== 0 && !emittedText) {
        emit({
          type: 'error',
          message: stderrText.trim() || `opencode CLI exited with code ${code}`,
        });
      } else {
        emit({ type: 'done' });
      }
      resolve();
    });

    try {
      child.stdin.write(fullPrompt);
      child.stdin.end();
    } catch {
      // ignore
    }
  });
}

export async function runAgentChat(sender: WebContents, req: AgentRunRequest): Promise<void> {
  const controller = new AbortController();
  activeAbortControllers.set(req.runId, controller);

  const emit = (payload: Record<string, unknown>) => {
    if (!sender.isDestroyed()) {
      sender.send('ai:event', { runId: req.runId, ...payload });
    }
  };

  try {
    const settings = loadSettings();
    const {
      providerId: resolvedProviderId,
      baseURL,
      apiKey,
      storeOption,
      providerApiMode,
    } = getProviderCredentials(req.providerId ?? settings.aiProviderId, req.model);

    if (shouldUseOpenCodeCli(settings.aiApiMode || 'auto', providerApiMode, resolvedProviderId)) {
      await runOpenCodeCliChat(sender, req, resolvedProviderId, controller);
      return;
    }

    if (!baseURL || !apiKey) {
      emit({
        type: 'error',
        message: 'API Base URL or API Key is missing. Open Settings (Ctrl+,) -> AI Provider to configure opencode.json.',
      });
      return;
    }

    const tools = req.mode === 'build' ? BUILD_TOOLS : req.mode === 'plan' ? PLAN_TOOLS : [];
    const instructions = buildSystemInstructions(req.mode, req.workspacePath, req.attachedFiles);
    const apiMode = settings.aiApiMode || 'auto';
    let useResponsesApi = resolveUseResponsesApi(apiMode, providerApiMode, baseURL, resolvedProviderId);

    // Maintain both representations for clean multi-turn tool calling
    const responsesInput: unknown[] = req.messages.map((m) => ({
      role: m.role,
      content:
        m.role === 'user'
          ? [{ type: 'input_text', text: m.content }]
          : [{ type: 'output_text', text: m.content }],
    }));

    const chatMessages: unknown[] = [
      { role: 'system', content: instructions },
      ...req.messages.map((m) => ({ role: m.role, content: m.content })),
    ];

    const maxIterations = req.mode === 'ask' ? 1 : 15;
    let totalInputTokens = 0;
    let totalOutputTokens = 0;

    for (let step = 0; step < maxIterations; step++) {
      if (controller.signal.aborted) break;

      let turnResult: TurnStreamResult;

      if (useResponsesApi) {
        try {
          turnResult = await streamResponsesApiTurn({
            baseURL,
            apiKey,
            model: req.model,
            instructions,
            input: responsesInput,
            tools,
            variant: req.variant,
            store: storeOption,
            signal: controller.signal,
            onTextDelta: (delta) => emit({ type: 'text-delta', delta }),
            onReasoningDelta: (delta) => emit({ type: 'reasoning-delta', delta }),
          });
        } catch (err: unknown) {
          const status = (err as { status?: number })?.status;
          if (apiMode === 'auto' && (status === 404 || status === 405)) {
            useResponsesApi = false;
            turnResult = await streamChatCompletionsTurn({
              baseURL,
              apiKey,
              model: req.model,
              messages: chatMessages,
              tools,
              variant: req.variant,
              store: storeOption,
              signal: controller.signal,
              onTextDelta: (delta) => emit({ type: 'text-delta', delta }),
              onReasoningDelta: (delta) => emit({ type: 'reasoning-delta', delta }),
            });
          } else {
            throw err;
          }
        }
      } else {
        try {
          turnResult = await streamChatCompletionsTurn({
            baseURL,
            apiKey,
            model: req.model,
            messages: chatMessages,
            tools,
            variant: req.variant,
            store: storeOption,
            signal: controller.signal,
            onTextDelta: (delta) => emit({ type: 'text-delta', delta }),
            onReasoningDelta: (delta) => emit({ type: 'reasoning-delta', delta }),
          });
        } catch (err: unknown) {
          const rawBody = String((err as { rawBody?: string })?.rawBody ?? '');
          if (rawBody.includes('chat_completions_disabled') || rawBody.includes('/v1/responses')) {
            useResponsesApi = true;
            turnResult = await streamResponsesApiTurn({
              baseURL,
              apiKey,
              model: req.model,
              instructions,
              input: responsesInput,
              tools,
              variant: req.variant,
              store: storeOption,
              signal: controller.signal,
              onTextDelta: (delta) => emit({ type: 'text-delta', delta }),
              onReasoningDelta: (delta) => emit({ type: 'reasoning-delta', delta }),
            });
          } else {
            throw err;
          }
        }
      }

      if (turnResult.inputTokens) totalInputTokens += turnResult.inputTokens;
      if (turnResult.outputTokens) totalOutputTokens += turnResult.outputTokens;
      if (totalInputTokens || totalOutputTokens) {
        emit({ type: 'usage', inputTokens: totalInputTokens, outputTokens: totalOutputTokens });
      }

      if (turnResult.toolCalls.length === 0) {
        break;
      }

      // Append assistant turn with tool calls to conversation history
      if (useResponsesApi) {
        if (turnResult.text) {
          responsesInput.push({
            role: 'assistant',
            content: [{ type: 'output_text', text: turnResult.text }],
          });
        }
        for (const tc of turnResult.toolCalls) {
          responsesInput.push({
            type: 'function_call',
            call_id: tc.callId,
            name: tc.name,
            arguments: tc.arguments || '{}',
          });
        }
      } else {
        const assistantMsg: Record<string, unknown> = {
          role: 'assistant',
          content: turnResult.text || null,
          tool_calls: turnResult.toolCalls.map((tc) => ({
            id: tc.callId,
            type: 'function',
            function: { name: tc.name, arguments: tc.arguments || '{}' },
          })),
        };
        if (turnResult.reasoning) {
          assistantMsg.reasoning_content = turnResult.reasoning;
        }
        chatMessages.push(assistantMsg);
      }

      // Execute each requested tool sequentially and feed results back
      for (const tc of turnResult.toolCalls) {
        if (controller.signal.aborted) break;
        let parsedArgs: Record<string, unknown> = {};
        try {
          parsedArgs = tc.arguments ? JSON.parse(tc.arguments) : {};
        } catch {
          parsedArgs = { raw: tc.arguments };
        }

        emit({
          type: 'tool-start',
          toolCallId: tc.callId,
          name: tc.name,
          args: parsedArgs,
        });

        const toolRes = await executeAgentTool(tc.name, tc.arguments, {
          runId: req.runId,
          toolCallId: tc.callId,
          workspacePath: req.workspacePath,
          autoApproveCommands: Boolean(req.autoApproveCommands ?? settings.aiAutoApproveCommands),
          sender,
          signal: controller.signal,
        });

        emit({
          type: 'tool-result',
          toolCallId: tc.callId,
          name: tc.name,
          args: parsedArgs,
          result: toolRes.output,
          success: toolRes.success,
          fileChange: toolRes.fileChange,
        });

        if (useResponsesApi) {
          responsesInput.push({
            type: 'function_call_output',
            call_id: tc.callId,
            output: toolRes.output,
          });
        } else {
          chatMessages.push({
            role: 'tool',
            tool_call_id: tc.callId,
            content: toolRes.output,
          });
        }
      }
    }

    emit({ type: 'done' });
  } catch (err: unknown) {
    if (controller.signal.aborted) {
      emit({ type: 'done', aborted: true });
    } else {
      const msg = err instanceof Error ? err.message : String(err);
      emit({ type: 'error', message: msg });
    }
  } finally {
    activeAbortControllers.delete(req.runId);
  }
}

export function cancelAgentRun(runId: string): void {
  const controller = activeAbortControllers.get(runId);
  if (controller) {
    controller.abort();
    activeAbortControllers.delete(runId);
  }
}

export function resolveToolApproval(toolCallId: string, approved: boolean): void {
  const resolver = pendingApprovals.get(toolCallId);
  if (resolver) {
    pendingApprovals.delete(toolCallId);
    resolver(approved);
  }
}

export async function runInlineEdit(params: {
  model: string;
  providerId?: string;
  variant?: string;
  language: string;
  filePath: string;
  selectedCode: string;
  surroundingContext: string;
  instruction: string;
}): Promise<{ success: boolean; code?: string; error?: string }> {
  const settings = loadSettings();
  const {
    providerId: resolvedProviderId,
    baseURL,
    apiKey,
    storeOption,
    providerApiMode,
  } = getProviderCredentials(params.providerId ?? settings.aiProviderId, params.model);
  if (!baseURL || !apiKey) {
    return { success: false, error: 'AI Provider is not configured. Open Settings -> AI Provider.' };
  }

  const instructions = [
    'You are an inline code editor inside an IDE.',
    'Return ONLY the replacement code for the selected region. Do NOT include explanations, markdown code fences (```), or extra commentary.',
    'Preserve indentation and style matching the surrounding file.',
  ].join('\n');

  const userPrompt = [
    `File: ${params.filePath} (${params.language})`,
    `Instruction: ${params.instruction}`,
    '',
    'Selected code to replace:',
    params.selectedCode,
    '',
    'Surrounding context:',
    params.surroundingContext.slice(0, 4000),
  ].join('\n');

  const controller = new AbortController();
  try {
    let output = '';
    const useResponses = resolveUseResponsesApi(
      settings.aiApiMode || 'auto',
      providerApiMode,
      baseURL,
      resolvedProviderId
    );

    if (useResponses) {
      const res = await streamResponsesApiTurn({
        baseURL,
        apiKey,
        model: params.model,
        instructions,
        input: [{ role: 'user', content: [{ type: 'input_text', text: userPrompt }] }],
        tools: [],
        variant: params.variant,
        store: storeOption,
        signal: controller.signal,
        onTextDelta: (d) => {
          output += d;
        },
        onReasoningDelta: () => {},
      });
      output = res.text || output;
    } else {
      const res = await streamChatCompletionsTurn({
        baseURL,
        apiKey,
        model: params.model,
        messages: [
          { role: 'system', content: instructions },
          { role: 'user', content: userPrompt },
        ],
        tools: [],
        variant: params.variant,
        store: storeOption,
        signal: controller.signal,
        onTextDelta: (d) => {
          output += d;
        },
        onReasoningDelta: () => {},
      });
      output = res.text || output;
    }

    // Strip accidental markdown fences
    let cleaned = output.trim();
    const fenceMatch = cleaned.match(/^```[a-zA-Z0-9_-]*\r?\n([\s\S]*?)\r?\n```$/);
    if (fenceMatch) cleaned = fenceMatch[1];

    return { success: true, code: cleaned };
  } catch (err: unknown) {
    return { success: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function testProviderConnection(
  baseURL?: string,
  apiKey?: string,
  providerId?: string
): Promise<{ ok: boolean; status: number; latencyMs: number; modelsCount: number; models?: Array<{ id: string; name: string }>; error?: string }> {
  const settings = loadSettings();
  const creds = getProviderCredentials(providerId ?? settings.aiProviderId);
  const url = (baseURL ?? creds.baseURL).trim().replace(/\/+$/, '');
  const key = (apiKey ?? creds.apiKey).trim();
  if (!url || !key) {
    return { ok: false, status: 0, latencyMs: 0, modelsCount: 0, error: 'Missing Base URL or API Key' };
  }

  const start = Date.now();
  try {
    const res = await fetch(`${url}/models`, {
      headers: { Authorization: `Bearer ${key}` },
    });
    const latencyMs = Date.now() - start;
    const text = await res.text();
    if (!res.ok) {
      return { ok: false, status: res.status, latencyMs, modelsCount: 0, error: text.slice(0, 300) };
    }
    const parsed = JSON.parse(text) as { data?: Array<{ id: string; display_name?: string; name?: string }> };
    const models = (parsed.data ?? []).map((m) => ({
      id: m.id,
      name: m.display_name || m.name || m.id,
    }));
    return { ok: true, status: res.status, latencyMs, modelsCount: models.length, models };
  } catch (err: unknown) {
    return {
      ok: false,
      status: 0,
      latencyMs: Date.now() - start,
      modelsCount: 0,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function revertFileChange(change: FileChangeRecord): { success: boolean; error?: string } {
  try {
    if (!change.existedBefore) {
      if (fs.existsSync(change.path)) {
        fs.rmSync(change.path, { force: true });
      }
      return { success: true };
    }
    return writeFileContent(change.path, change.beforeContent);
  } catch (err: unknown) {
    return { success: false, error: err instanceof Error ? err.message : String(err) };
  }
}
