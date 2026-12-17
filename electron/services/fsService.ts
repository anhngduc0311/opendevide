import * as fs from 'fs';
import * as path from 'path';
import { shell } from 'electron';

export interface FileEntry {
  name: string;
  path: string;
  isDirectory: boolean;
  size: number;
  mtime: number;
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

export interface SearchOptions {
  query: string;
  isRegex?: boolean;
  caseSensitive?: boolean;
  wholeWord?: boolean;
  includePattern?: string;
  excludePattern?: string;
  maxResults?: number;
}

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'dist-electron',
  'release',
  '.next',
  '.nuxt',
  'build',
  'out',
  'coverage',
  '__pycache__',
  '.venv',
  'venv',
  'target',
  '.cache',
  '.idea',
]);

const BINARY_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.bmp', '.ico', '.webp', '.avif',
  '.mp3', '.mp4', '.wav', '.avi', '.mov', '.mkv', '.flac',
  '.zip', '.tar', '.gz', '.7z', '.rar', '.jar', '.war',
  '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx',
  '.exe', '.dll', '.so', '.dylib', '.bin', '.obj', '.o', '.pdb', '.node',
  '.woff', '.woff2', '.ttf', '.eot', '.otf', '.sqlite', '.db', '.asar',
]);

let activeWatcher: fs.FSWatcher | null = null;
let watchDebounceTimer: NodeJS.Timeout | null = null;

export function isBinaryBuffer(buf: Buffer): boolean {
  const sampleLen = Math.min(buf.length, 4096);
  let nullCount = 0;
  for (let i = 0; i < sampleLen; i++) {
    if (buf[i] === 0) {
      nullCount++;
      if (nullCount > 0) return true;
    }
  }
  return false;
}

export function readDirectory(dirPath: string): FileEntry[] {
  const resolved = path.resolve(dirPath);
  const dirents = fs.readdirSync(resolved, { withFileTypes: true });
  const entries: FileEntry[] = [];

  for (const dirent of dirents) {
    const fullPath = path.join(resolved, dirent.name);
    let size = 0;
    let mtime = 0;
    try {
      const stat = fs.statSync(fullPath);
      size = stat.size;
      mtime = stat.mtimeMs;
    } catch {
      // Ignore inaccessible entries
    }
    entries.push({
      name: dirent.name,
      path: fullPath,
      isDirectory: dirent.isDirectory(),
      size,
      mtime,
    });
  }

  entries.sort((a, b) => {
    if (a.isDirectory && !b.isDirectory) return -1;
    if (!a.isDirectory && b.isDirectory) return 1;
    return a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true });
  });

  return entries;
}

export function listAllFiles(rootPath: string, maxFiles = 5000): { path: string; relativePath: string; name: string }[] {
  const root = path.resolve(rootPath);
  const results: { path: string; relativePath: string; name: string }[] = [];

  function walk(currentDir: string): void {
    if (results.length >= maxFiles) return;
    let dirents: fs.Dirent[];
    try {
      dirents = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const dirent of dirents) {
      if (results.length >= maxFiles) return;
      if (dirent.isDirectory()) {
        if (IGNORED_DIRS.has(dirent.name)) continue;
        walk(path.join(currentDir, dirent.name));
      } else {
        const fullPath = path.join(currentDir, dirent.name);
        results.push({
          path: fullPath,
          relativePath: path.relative(root, fullPath).replace(/\\/g, '/'),
          name: dirent.name,
        });
      }
    }
  }

  walk(root);
  return results;
}

export function readFileContent(filePath: string): {
  content: string;
  isBinary: boolean;
  size: number;
  eol: 'CRLF' | 'LF';
} {
  const resolved = path.resolve(filePath);
  const stat = fs.statSync(resolved);
  const ext = path.extname(resolved).toLowerCase();

  if (BINARY_EXTENSIONS.has(ext) || stat.size > 15 * 1024 * 1024) {
    return { content: '', isBinary: true, size: stat.size, eol: 'LF' };
  }

  const buf = fs.readFileSync(resolved);
  if (isBinaryBuffer(buf)) {
    return { content: '', isBinary: true, size: stat.size, eol: 'LF' };
  }

  const content = buf.toString('utf8');
  const eol: 'CRLF' | 'LF' = content.includes('\r\n') ? 'CRLF' : 'LF';
  return { content, isBinary: false, size: stat.size, eol };
}

export function writeFileContent(filePath: string, content: string): { success: boolean; error?: string } {
  try {
    const resolved = path.resolve(filePath);
    const parent = path.dirname(resolved);
    if (!fs.existsSync(parent)) {
      fs.mkdirSync(parent, { recursive: true });
    }
    fs.writeFileSync(resolved, content, 'utf8');
    return { success: true };
  } catch (err: unknown) {
    return { success: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export function createFile(filePath: string, initialContent = ''): { success: boolean; error?: string } {
  try {
    const resolved = path.resolve(filePath);
    if (fs.existsSync(resolved)) {
      return { success: false, error: 'File already exists' };
    }
    const parent = path.dirname(resolved);
    if (!fs.existsSync(parent)) {
      fs.mkdirSync(parent, { recursive: true });
    }
    fs.writeFileSync(resolved, initialContent, 'utf8');
    return { success: true };
  } catch (err: unknown) {
    return { success: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export function createFolder(dirPath: string): { success: boolean; error?: string } {
  try {
    const resolved = path.resolve(dirPath);
    fs.mkdirSync(resolved, { recursive: true });
    return { success: true };
  } catch (err: unknown) {
    return { success: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export function renamePath(oldPath: string, newPath: string): { success: boolean; error?: string } {
  try {
    const from = path.resolve(oldPath);
    const to = path.resolve(newPath);
    if (fs.existsSync(to) && from.toLowerCase() !== to.toLowerCase()) {
      return { success: false, error: 'Destination already exists' };
    }
    fs.renameSync(from, to);
    return { success: true };
  } catch (err: unknown) {
    return { success: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function deletePath(targetPath: string): Promise<{ success: boolean; error?: string }> {
  const resolved = path.resolve(targetPath);
  try {
    await shell.trashItem(resolved);
    return { success: true };
  } catch {
    try {
      fs.rmSync(resolved, { recursive: true, force: true });
      return { success: true };
    } catch (err: unknown) {
      return { success: false, error: err instanceof Error ? err.message : String(err) };
    }
  }
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function globToRegex(glob: string): RegExp {
  const parts = glob
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean)
    .map((pattern) => {
      const escaped = pattern
        .replace(/[.+^${}()|[\]\\]/g, '\\$&')
        .replace(/\*\*/g, '§§DOUBLE§§')
        .replace(/\*/g, '[^/]*')
        .replace(/§§DOUBLE§§/g, '.*')
        .replace(/\?/g, '.');
      return `(^|/)${escaped}$`;
    });
  return new RegExp(parts.join('|'), 'i');
}

function buildSearchRegex(options: SearchOptions): RegExp {
  let pattern = options.isRegex ? options.query : escapeRegExp(options.query);
  if (options.wholeWord) {
    pattern = `\\b${pattern}\\b`;
  }
  const flags = options.caseSensitive ? 'g' : 'gi';
  return new RegExp(pattern, flags);
}

export function searchWorkspace(rootPath: string, options: SearchOptions): {
  results: FileSearchResult[];
  totalMatches: number;
  truncated: boolean;
  error?: string;
} {
  if (!options.query) {
    return { results: [], totalMatches: 0, truncated: false };
  }

  let regex: RegExp;
  try {
    regex = buildSearchRegex(options);
  } catch (err: unknown) {
    return {
      results: [],
      totalMatches: 0,
      truncated: false,
      error: err instanceof Error ? err.message : 'Invalid regular expression',
    };
  }

  const includeRegex = options.includePattern?.trim() ? globToRegex(options.includePattern) : null;
  const excludeRegex = options.excludePattern?.trim() ? globToRegex(options.excludePattern) : null;
  const maxResults = options.maxResults ?? 1000;

  const files = listAllFiles(rootPath, 8000);
  const results: FileSearchResult[] = [];
  let totalMatches = 0;
  let truncated = false;

  for (const file of files) {
    if (totalMatches >= maxResults) {
      truncated = true;
      break;
    }

    const ext = path.extname(file.name).toLowerCase();
    if (BINARY_EXTENSIONS.has(ext)) continue;
    if (includeRegex && !includeRegex.test(file.relativePath)) continue;
    if (excludeRegex && excludeRegex.test(file.relativePath)) continue;

    try {
      const stat = fs.statSync(file.path);
      if (stat.size > 2 * 1024 * 1024) continue;
      const buf = fs.readFileSync(file.path);
      if (isBinaryBuffer(buf)) continue;

      const text = buf.toString('utf8');
      const lines = text.split(/\r?\n/);
      const fileMatches: SearchMatch[] = [];

      for (let i = 0; i < lines.length; i++) {
        const lineText = lines[i];
        regex.lastIndex = 0;
        let match: RegExpExecArray | null;
        while ((match = regex.exec(lineText)) !== null) {
          if (match[0].length === 0) {
            regex.lastIndex++;
            continue;
          }
          fileMatches.push({
            line: i + 1,
            column: match.index + 1,
            length: match[0].length,
            lineText: lineText.length > 300 ? lineText.slice(0, 300) + '…' : lineText,
            matchText: match[0],
          });
          totalMatches++;
          if (totalMatches >= maxResults) {
            truncated = true;
            break;
          }
        }
        if (truncated) break;
      }

      if (fileMatches.length > 0) {
        results.push({
          filePath: file.path,
          relativePath: file.relativePath,
          matches: fileMatches,
        });
      }
    } catch {
      // Skip unreadable file
    }
  }

  return { results, totalMatches, truncated };
}

export function replaceInWorkspace(
  rootPath: string,
  options: SearchOptions & { replacement: string; filePaths?: string[] }
): { filesChanged: number; replacements: number; changedPaths: string[]; error?: string } {
  if (!options.query) {
    return { filesChanged: 0, replacements: 0, changedPaths: [] };
  }

  let regex: RegExp;
  try {
    regex = buildSearchRegex(options);
  } catch (err: unknown) {
    return {
      filesChanged: 0,
      replacements: 0,
      changedPaths: [],
      error: err instanceof Error ? err.message : 'Invalid regular expression',
    };
  }

  const targetPaths = options.filePaths
    ? options.filePaths
    : searchWorkspace(rootPath, options).results.map((r) => r.filePath);

  let filesChanged = 0;
  let replacements = 0;
  const changedPaths: string[] = [];

  for (const filePath of targetPaths) {
    try {
      const { content, isBinary } = readFileContent(filePath);
      if (isBinary) continue;
      let count = 0;
      const next = content.replace(regex, (...args) => {
        count++;
        if (options.isRegex) {
          return args[0].replace(new RegExp(regex.source, options.caseSensitive ? '' : 'i'), options.replacement);
        }
        return options.replacement;
      });
      if (count > 0 && next !== content) {
        fs.writeFileSync(filePath, next, 'utf8');
        filesChanged++;
        replacements += count;
        changedPaths.push(filePath);
      }
    } catch {
      // Ignore write failures on individual files
    }
  }

  return { filesChanged, replacements, changedPaths };
}

export function watchWorkspace(
  rootPath: string,
  onEvent: (payload: { rootPath: string; changedPath?: string }) => void
): void {
  stopWatchingWorkspace();
  const resolved = path.resolve(rootPath);
  try {
    activeWatcher = fs.watch(resolved, { recursive: true }, (_eventType, filename) => {
      if (filename) {
        const normalized = filename.replace(/\\/g, '/');
        const firstSegment = normalized.split('/')[0];
        if (IGNORED_DIRS.has(firstSegment)) return;
      }
      if (watchDebounceTimer) clearTimeout(watchDebounceTimer);
      watchDebounceTimer = setTimeout(() => {
        onEvent({
          rootPath: resolved,
          changedPath: filename ? path.join(resolved, filename) : undefined,
        });
      }, 250);
    });
    activeWatcher.on('error', () => {
      // Prevent uncaught watcher errors on Windows
    });
  } catch (err) {
    console.warn('[fsService] Could not start fs.watch:', err);
  }
}

export function stopWatchingWorkspace(): void {
  if (watchDebounceTimer) {
    clearTimeout(watchDebounceTimer);
    watchDebounceTimer = null;
  }
  if (activeWatcher) {
    try {
      activeWatcher.close();
    } catch {
      // ignore
    }
    activeWatcher = null;
  }
}
