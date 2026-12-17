import * as os from 'os';
import * as fs from 'fs';
import { spawn, ChildProcessWithoutNullStreams } from 'child_process';
import type { WebContents } from 'electron';

interface PtyLike {
  onData: (cb: (data: string) => void) => void;
  onExit: (cb: (e: { exitCode: number; signal?: number }) => void) => void;
  write: (data: string) => void;
  resize: (cols: number, rows: number) => void;
  kill: () => void;
  pid: number;
}

interface TerminalSession {
  id: string;
  title: string;
  shell: string;
  cwd: string;
  mode: 'pty' | 'spawn';
  pty?: PtyLike;
  proc?: ChildProcessWithoutNullStreams;
  lineBuffer?: string;
}

const sessions = new Map<string, TerminalSession>();

type NodePtyModule = {
  spawn: (
    file: string,
    args: string[],
    options: {
      name?: string;
      cols?: number;
      rows?: number;
      cwd?: string;
      env?: Record<string, string | undefined>;
      useConpty?: boolean;
    }
  ) => PtyLike;
};

let cachedNodePty: NodePtyModule | null | undefined = undefined;

function getNodePty(): NodePtyModule | null {
  if (cachedNodePty !== undefined) return cachedNodePty;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    cachedNodePty = require('@lydell/node-pty') as NodePtyModule;
    return cachedNodePty;
  } catch (err) {
    console.warn('[terminalService] @lydell/node-pty unavailable, using fallback shell:', err);
    cachedNodePty = null;
    return null;
  }
}

function resolveShell(profile?: string): { exe: string; args: string[]; title: string } {
  if (process.platform === 'win32') {
    if (profile === 'cmd') {
      return { exe: 'cmd.exe', args: [], title: 'Command Prompt' };
    }
    if (profile === 'bash') {
      const gitBashPaths = [
        'C:\\Program Files\\Git\\bin\\bash.exe',
        'C:\\Program Files (x86)\\Git\\bin\\bash.exe',
      ];
      for (const p of gitBashPaths) {
        if (fs.existsSync(p)) {
          return { exe: p, args: ['--login', '-i'], title: 'Git Bash' };
        }
      }
    }
    return { exe: 'powershell.exe', args: ['-NoLogo'], title: 'PowerShell' };
  }
  const userShell = process.env.SHELL || '/bin/bash';
  return { exe: userShell, args: ['-i'], title: userShell.split('/').pop() || 'Shell' };
}

export function createTerminal(
  sender: WebContents,
  options: { id: string; cwd?: string; cols?: number; rows?: number; profile?: string }
): { id: string; title: string; shell: string; mode: 'pty' | 'spawn' } {
  const { id, cols = 100, rows = 28, profile } = options;
  const cwd = options.cwd && fs.existsSync(options.cwd) ? options.cwd : os.homedir();
  const resolved = resolveShell(profile);
  const env = { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor' };

  if (sessions.has(id)) {
    killTerminal(id);
  }

  const nodePty = getNodePty();
  if (nodePty) {
    try {
      const ptyProcess = nodePty.spawn(resolved.exe, resolved.args, {
        name: 'xterm-256color',
        cols: Math.max(20, cols),
        rows: Math.max(5, rows),
        cwd,
        env,
      });

      const session: TerminalSession = {
        id,
        title: resolved.title,
        shell: resolved.exe,
        cwd,
        mode: 'pty',
        pty: ptyProcess,
      };
      sessions.set(id, session);

      ptyProcess.onData((data: string) => {
        if (!sender.isDestroyed()) {
          sender.send('terminal:data', { id, data });
        }
      });

      ptyProcess.onExit(({ exitCode }) => {
        sessions.delete(id);
        if (!sender.isDestroyed()) {
          sender.send('terminal:exit', { id, exitCode });
        }
      });

      return { id, title: resolved.title, shell: resolved.exe, mode: 'pty' };
    } catch (err) {
      console.warn('[terminalService] PTY spawn failed, falling back to child_process:', err);
    }
  }

  // Fallback interactive shell via child_process.spawn
  const spawnArgs = process.platform === 'win32'
    ? (profile === 'cmd' ? [] : ['-NoLogo', '-NoExit', '-Command', '-'])
    : ['-i'];

  const proc = spawn(resolved.exe, spawnArgs, {
    cwd,
    env,
    windowsHide: true,
  });

  const session: TerminalSession = {
    id,
    title: `${resolved.title} (basic)`,
    shell: resolved.exe,
    cwd,
    mode: 'spawn',
    proc,
    lineBuffer: '',
  };
  sessions.set(id, session);

  const sendData = (chunk: Buffer) => {
    if (!sender.isDestroyed()) {
      sender.send('terminal:data', { id, data: chunk.toString('utf8').replace(/\r?\n/g, '\r\n') });
    }
  };

  proc.stdout.on('data', sendData);
  proc.stderr.on('data', sendData);
  proc.on('exit', (code) => {
    sessions.delete(id);
    if (!sender.isDestroyed()) {
      sender.send('terminal:exit', { id, exitCode: code ?? 0 });
    }
  });

  if (!sender.isDestroyed()) {
    sender.send('terminal:data', { id, data: `OpenDevIDE Terminal (${cwd})\r\nPS ${cwd}> ` });
  }

  return { id, title: session.title, shell: resolved.exe, mode: 'spawn' };
}

export function writeTerminal(id: string, data: string, sender?: WebContents): void {
  const session = sessions.get(id);
  if (!session) return;

  if (session.mode === 'pty' && session.pty) {
    session.pty.write(data);
    return;
  }

  if (session.mode === 'spawn' && session.proc && session.proc.stdin.writable) {
    // Simple local echo + line editing for fallback mode
    for (const ch of data) {
      if (ch === '\r' || ch === '\n') {
        const line = session.lineBuffer ?? '';
        session.lineBuffer = '';
        if (sender && !sender.isDestroyed()) {
          sender.send('terminal:data', { id, data: '\r\n' });
        }
        session.proc.stdin.write(line + '\n');
      } else if (ch === '\u007f' || ch === '\b') {
        if ((session.lineBuffer ?? '').length > 0) {
          session.lineBuffer = session.lineBuffer!.slice(0, -1);
          if (sender && !sender.isDestroyed()) {
            sender.send('terminal:data', { id, data: '\b \b' });
          }
        }
      } else if (ch === '\u0003') {
        session.lineBuffer = '';
        if (sender && !sender.isDestroyed()) {
          sender.send('terminal:data', { id, data: '^C\r\n' });
        }
      } else {
        session.lineBuffer = (session.lineBuffer ?? '') + ch;
        if (sender && !sender.isDestroyed()) {
          sender.send('terminal:data', { id, data: ch });
        }
      }
    }
  }
}

export function resizeTerminal(id: string, cols: number, rows: number): void {
  const session = sessions.get(id);
  if (!session) return;
  if (session.mode === 'pty' && session.pty) {
    try {
      session.pty.resize(Math.max(20, Math.floor(cols)), Math.max(5, Math.floor(rows)));
    } catch {
      // Ignore resize race on closing PTY
    }
  }
}

export function killTerminal(id: string): void {
  const session = sessions.get(id);
  if (!session) return;
  sessions.delete(id);
  try {
    if (session.pty) session.pty.kill();
    if (session.proc) session.proc.kill();
  } catch {
    // ignore
  }
}

export function killAllTerminals(): void {
  for (const id of Array.from(sessions.keys())) {
    killTerminal(id);
  }
}
