import { execFile } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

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

function runGit(cwd: string, args: string[]): Promise<{ stdout: string; stderr: string; code: number }> {
  return new Promise((resolve) => {
    execFile('git', args, { cwd, maxBuffer: 10 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      const code = error && typeof (error as NodeJS.ErrnoException).code === 'number'
        ? ((error as unknown as { code: number }).code)
        : error ? 1 : 0;
      resolve({ stdout: stdout ?? '', stderr: stderr ?? '', code });
    });
  });
}

function mapStatusLabel(x: string, y: string): string {
  if (x === '?' && y === '?') return 'U';
  if (x === 'A' || y === 'A') return 'A';
  if (x === 'D' || y === 'D') return 'D';
  if (x === 'R' || y === 'R') return 'R';
  if (x === 'M' || y === 'M') return 'M';
  return (y !== ' ' ? y : x) || 'M';
}

export async function getGitStatus(cwd: string): Promise<GitStatusResult> {
  const check = await runGit(cwd, ['rev-parse', '--is-inside-work-tree']);
  if (check.code !== 0 || check.stdout.trim() !== 'true') {
    return { isGitRepo: false, branch: '', ahead: 0, behind: 0, files: [] };
  }

  const statusRes = await runGit(cwd, ['status', '--porcelain=v1', '-b', '-uall']);
  if (statusRes.code !== 0) {
    return { isGitRepo: true, branch: '', ahead: 0, behind: 0, files: [], error: statusRes.stderr };
  }

  const lines = statusRes.stdout.split(/\r?\n/).filter((l) => l.length > 0);
  let branch = 'HEAD';
  let ahead = 0;
  let behind = 0;
  const files: GitFileChange[] = [];

  for (const line of lines) {
    if (line.startsWith('## ')) {
      const header = line.slice(3);
      const branchMatch = header.match(/^([^\s.]+)/);
      if (branchMatch) branch = branchMatch[1];
      if (header.startsWith('No commits yet on ')) {
        branch = header.replace('No commits yet on ', '').trim();
      }
      const aheadMatch = header.match(/ahead (\d+)/);
      const behindMatch = header.match(/behind (\d+)/);
      if (aheadMatch) ahead = Number(aheadMatch[1]);
      if (behindMatch) behind = Number(behindMatch[1]);
      continue;
    }

    if (line.length < 4) continue;
    const x = line[0];
    const y = line[1];
    let relPath = line.slice(3).trim();
    if (relPath.includes(' -> ')) {
      relPath = relPath.split(' -> ').pop()!.trim();
    }
    if (relPath.startsWith('"') && relPath.endsWith('"')) {
      relPath = relPath.slice(1, -1);
    }

    const untracked = x === '?' && y === '?';
    const staged = !untracked && x !== ' ';
    const unstaged = untracked || y !== ' ';

    files.push({
      path: path.join(cwd, relPath),
      relativePath: relPath.replace(/\\/g, '/'),
      indexStatus: x,
      workingStatus: y,
      staged,
      unstaged,
      untracked,
      label: mapStatusLabel(x, y),
    });
  }

  return { isGitRepo: true, branch, ahead, behind, files };
}

export async function getGitFileDiff(
  cwd: string,
  relativePath: string,
  staged = false
): Promise<{ original: string; modified: string }> {
  const normalizedRel = relativePath.replace(/\\/g, '/');
  const headRes = await runGit(cwd, ['show', `HEAD:${normalizedRel}`]);
  const original = headRes.code === 0 ? headRes.stdout : '';

  if (staged) {
    const indexRes = await runGit(cwd, ['show', `:${normalizedRel}`]);
    const modified = indexRes.code === 0 ? indexRes.stdout : '';
    return { original, modified };
  }

  const fullPath = path.join(cwd, normalizedRel);
  const modified = fs.existsSync(fullPath) ? fs.readFileSync(fullPath, 'utf8') : '';
  return { original, modified };
}

export async function gitStage(cwd: string, relativePath: string): Promise<{ success: boolean; error?: string }> {
  const res = await runGit(cwd, ['add', '--', relativePath]);
  return { success: res.code === 0, error: res.code !== 0 ? res.stderr : undefined };
}

export async function gitStageAll(cwd: string): Promise<{ success: boolean; error?: string }> {
  const res = await runGit(cwd, ['add', '-A']);
  return { success: res.code === 0, error: res.code !== 0 ? res.stderr : undefined };
}

export async function gitUnstage(cwd: string, relativePath: string): Promise<{ success: boolean; error?: string }> {
  const res = await runGit(cwd, ['reset', 'HEAD', '--', relativePath]);
  return { success: res.code === 0, error: res.code !== 0 ? res.stderr : undefined };
}

export async function gitDiscard(cwd: string, relativePath: string, untracked: boolean): Promise<{ success: boolean; error?: string }> {
  if (untracked) {
    try {
      const fullPath = path.join(cwd, relativePath);
      if (fs.existsSync(fullPath)) fs.rmSync(fullPath, { recursive: true, force: true });
      return { success: true };
    } catch (err: unknown) {
      return { success: false, error: err instanceof Error ? err.message : String(err) };
    }
  }
  const res = await runGit(cwd, ['checkout', '--', relativePath]);
  return { success: res.code === 0, error: res.code !== 0 ? res.stderr : undefined };
}

export async function gitCommit(cwd: string, message: string): Promise<{ success: boolean; stdout?: string; error?: string }> {
  if (!message.trim()) {
    return { success: false, error: 'Commit message cannot be empty' };
  }
  const res = await runGit(cwd, ['commit', '-m', message.trim()]);
  return {
    success: res.code === 0,
    stdout: res.stdout,
    error: res.code !== 0 ? res.stderr || res.stdout : undefined,
  };
}

export async function gitInit(cwd: string): Promise<{ success: boolean; error?: string }> {
  const res = await runGit(cwd, ['init']);
  return { success: res.code === 0, error: res.code !== 0 ? res.stderr : undefined };
}
