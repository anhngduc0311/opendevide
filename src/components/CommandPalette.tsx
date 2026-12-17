import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Search, Terminal } from 'lucide-react';
import type { FlatFileEntry } from '../types/ide';
import { getFileVisualMeta } from '../utils/fileIcons';

export interface PaletteCommand {
  id: string;
  label: string;
  category: string;
  shortcut?: string;
  run: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  initialMode: 'files' | 'commands';
  files: FlatFileEntry[];
  commands: PaletteCommand[];
  onClose: () => void;
  onSelectFile: (filePath: string) => void;
}

function fuzzyMatch(text: string, query: string): boolean {
  if (!query) return true;
  const hay = text.toLowerCase();
  const needle = query.toLowerCase().trim();
  if (hay.includes(needle)) return true;
  let qi = 0;
  for (let i = 0; i < hay.length && qi < needle.length; i++) {
    if (hay[i] === needle[qi]) qi++;
  }
  return qi === needle.length;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  open,
  initialMode,
  files,
  commands,
  onClose,
  onSelectFile,
}) => {
  const [input, setInput] = useState('');
  const [selectedIdx, setSelectedIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setInput(initialMode === 'commands' ? '>' : '');
      setSelectedIdx(0);
      setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [open, initialMode]);

  const isCommandMode = input.startsWith('>');
  const query = isCommandMode ? input.slice(1).trim() : input.trim();

  const filteredCommands = useMemo(() => {
    if (!isCommandMode) return [];
    return commands.filter((c) => fuzzyMatch(`${c.category}: ${c.label}`, query));
  }, [commands, isCommandMode, query]);

  const filteredFiles = useMemo(() => {
    if (isCommandMode) return [];
    return files.filter((f) => fuzzyMatch(f.relativePath, query)).slice(0, 80);
  }, [files, isCommandMode, query]);

  const itemCount = isCommandMode ? filteredCommands.length : filteredFiles.length;

  useEffect(() => {
    setSelectedIdx(0);
  }, [input]);

  if (!open) return null;

  const activateIndex = (idx: number) => {
    if (isCommandMode) {
      const cmd = filteredCommands[idx];
      if (cmd) {
        onClose();
        cmd.run();
      }
    } else {
      const file = filteredFiles[idx];
      if (file) {
        onClose();
        onSelectFile(file.path);
      }
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="palette-box" onMouseDown={(e) => e.stopPropagation()}>
        <div className="palette-input-wrap">
          {isCommandMode ? <Terminal size={15} color="var(--accent)" /> : <Search size={15} color="var(--text-secondary)" />}
          <input
            ref={inputRef}
            placeholder="Type file name to open, or '>' for commands..."
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                onClose();
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                setSelectedIdx((prev) => (itemCount > 0 ? (prev + 1) % itemCount : 0));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setSelectedIdx((prev) => (itemCount > 0 ? (prev - 1 + itemCount) % itemCount : 0));
              } else if (e.key === 'Enter') {
                e.preventDefault();
                activateIndex(selectedIdx);
              }
            }}
          />
        </div>

        <div className="palette-list">
          {itemCount === 0 && (
            <div style={{ padding: '14px 12px', color: 'var(--text-secondary)', fontSize: 12.5 }}>
              {isCommandMode ? 'No matching commands.' : 'No matching files in workspace.'}
            </div>
          )}

          {isCommandMode
            ? filteredCommands.map((cmd, idx) => (
                <button
                  key={cmd.id}
                  type="button"
                  className={`palette-item ${idx === selectedIdx ? 'selected' : ''}`}
                  onClick={() => activateIndex(idx)}
                >
                  <span>
                    <span style={{ color: 'var(--text-secondary)' }}>{cmd.category}: </span>
                    <strong style={{ fontWeight: 500 }}>{cmd.label}</strong>
                  </span>
                  {cmd.shortcut && <span className="kbd">{cmd.shortcut}</span>}
                </button>
              ))
            : filteredFiles.map((file, idx) => {
                const visual = getFileVisualMeta(file.name);
                return (
                  <button
                    key={file.path}
                    type="button"
                    className={`palette-item ${idx === selectedIdx ? 'selected' : ''}`}
                    onClick={() => activateIndex(idx)}
                  >
                    <span style={{ display: 'flex', alignItems: 'center', gap: 8, overflow: 'hidden' }}>
                      <span className="file-badge" style={{ color: visual.color }}>
                        {visual.badge}
                      </span>
                      <span style={{ fontWeight: 500 }}>{file.name}</span>
                    </span>
                    <span className="palette-item-sub">{file.relativePath}</span>
                  </button>
                );
              })}
        </div>
      </div>
    </div>
  );
};
