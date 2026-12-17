import React, { useState } from 'react';
import { Search, ReplaceAll, ChevronDown, ChevronRight, Loader2 } from 'lucide-react';
import type { FileSearchResult } from '../types/ide';

interface SearchPanelProps {
  workspacePath: string | null;
  onOpenMatch: (filePath: string, line: number, column: number) => void;
  onFilesChanged: (changedPaths: string[]) => void;
  onNotify: (msg: string, level?: 'info' | 'success' | 'error') => void;
}

export const SearchPanel: React.FC<SearchPanelProps> = ({
  workspacePath,
  onOpenMatch,
  onFilesChanged,
  onNotify,
}) => {
  const [query, setQuery] = useState('');
  const [replacement, setReplacement] = useState('');
  const [showReplace, setShowReplace] = useState(false);
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [isRegex, setIsRegex] = useState(false);
  const [includePattern, setIncludePattern] = useState('');
  const [excludePattern, setExcludePattern] = useState('');
  const [results, setResults] = useState<FileSearchResult[]>([]);
  const [totalMatches, setTotalMatches] = useState(0);
  const [truncated, setTruncated] = useState(false);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [collapsedFiles, setCollapsedFiles] = useState<Set<string>>(new Set());

  const runSearch = async () => {
    if (!workspacePath || !query.trim()) {
      setResults([]);
      setTotalMatches(0);
      setError(null);
      return;
    }
    setSearching(true);
    setError(null);
    try {
      const res = await window.ide.fs.search(workspacePath, {
        query,
        caseSensitive,
        wholeWord,
        isRegex,
        includePattern,
        excludePattern,
        maxResults: 1000,
      });
      setResults(res.results);
      setTotalMatches(res.totalMatches);
      setTruncated(res.truncated);
      if (res.error) setError(res.error);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSearching(false);
    }
  };

  const handleReplaceAll = async () => {
    if (!workspacePath || !query.trim() || results.length === 0) return;
    const confirmed = window.confirm(
      `Replace ${totalMatches} occurrence(s) across ${results.length} file(s) with "${replacement}"?`
    );
    if (!confirmed) return;

    const res = await window.ide.fs.replace(workspacePath, {
      query,
      replacement,
      caseSensitive,
      wholeWord,
      isRegex,
      includePattern,
      excludePattern,
      filePaths: results.map((r) => r.filePath),
    });

    if (res.error) {
      onNotify(res.error, 'error');
      return;
    }
    onNotify(`Replaced ${res.replacements} occurrence(s) in ${res.filesChanged} file(s).`, 'success');
    onFilesChanged(res.changedPaths);
    void runSearch();
  };

  const toggleCollapse = (filePath: string) => {
    setCollapsedFiles((prev) => {
      const next = new Set(prev);
      if (next.has(filePath)) next.delete(filePath);
      else next.add(filePath);
      return next;
    });
  };

  const renderHighlightedLine = (lineText: string, col: number, length: number) => {
    const idx = Math.max(0, col - 1);
    const before = lineText.slice(Math.max(0, idx - 30), idx);
    const match = lineText.slice(idx, idx + length);
    const after = lineText.slice(idx + length, idx + length + 90);
    return (
      <>
        {idx > 30 ? '…' : ''}
        {before}
        <span className="search-highlight">{match}</span>
        {after}
      </>
    );
  };

  return (
    <div className="search-panel">
      <div className="panel-header">
        <span>Search</span>
        <button
          type="button"
          className={`icon-btn ${showReplace ? 'active' : ''}`}
          onClick={() => setShowReplace((v) => !v)}
          title="Toggle Replace"
        >
          <ReplaceAll size={14} />
        </button>
      </div>

      {!workspacePath ? (
        <div className="explorer-empty">Open a workspace folder to search across files.</div>
      ) : (
        <>
          <div className="search-controls">
            <div className="search-input-row">
              <input
                placeholder="Search in workspace..."
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void runSearch();
                }}
              />
              <button type="button" className="icon-btn" onClick={() => void runSearch()} title="Search (Enter)">
                {searching ? <Loader2 size={14} className="spin" /> : <Search size={14} />}
              </button>
            </div>

            {showReplace && (
              <div className="search-input-row">
                <input
                  placeholder="Replace with..."
                  value={replacement}
                  onChange={(e) => setReplacement(e.target.value)}
                />
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => void handleReplaceAll()}
                  title="Replace All"
                  disabled={results.length === 0}
                >
                  <ReplaceAll size={14} />
                </button>
              </div>
            )}

            <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <button
                type="button"
                className={`toggle-chip ${caseSensitive ? 'active' : ''}`}
                onClick={() => setCaseSensitive((v) => !v)}
                title="Match Case"
              >
                Aa
              </button>
              <button
                type="button"
                className={`toggle-chip ${wholeWord ? 'active' : ''}`}
                onClick={() => setWholeWord((v) => !v)}
                title="Match Whole Word"
              >
                ab
              </button>
              <button
                type="button"
                className={`toggle-chip ${isRegex ? 'active' : ''}`}
                onClick={() => setIsRegex((v) => !v)}
                title="Use Regular Expression"
              >
                .*
              </button>
            </div>

            <input
              style={{ height: 25, padding: '0 7px', fontSize: 11.5 }}
              placeholder="Files to include (e.g. *.ts, src/**)"
              value={includePattern}
              onChange={(e) => setIncludePattern(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void runSearch();
              }}
            />
            <input
              style={{ height: 25, padding: '0 7px', fontSize: 11.5 }}
              placeholder="Files to exclude (e.g. *.min.js)"
              value={excludePattern}
              onChange={(e) => setExcludePattern(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void runSearch();
              }}
            />
          </div>

          {error && (
            <div style={{ padding: '8px 10px', color: 'var(--error)', fontSize: 12 }}>{error}</div>
          )}

          {!error && query.trim() && !searching && (
            <div style={{ padding: '6px 10px', fontSize: 11.5, color: 'var(--text-secondary)' }}>
              {totalMatches} result{totalMatches === 1 ? '' : 's'} in {results.length} file{results.length === 1 ? '' : 's'}
              {truncated ? ' (showing first 1000)' : ''}
            </div>
          )}

          <div className="search-results">
            {results.map((file) => {
              const isCollapsed = collapsedFiles.has(file.filePath);
              return (
                <div key={file.filePath} className="search-file-group">
                  <div className="search-file-header" onClick={() => toggleCollapse(file.filePath)}>
                    <span style={{ display: 'flex', alignItems: 'center', gap: 4, overflow: 'hidden' }}>
                      {isCollapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {file.relativePath}
                      </span>
                    </span>
                    <span className="pill-count">{file.matches.length}</span>
                  </div>

                  {!isCollapsed &&
                    file.matches.map((m, idx) => (
                      <div
                        key={`${m.line}-${m.column}-${idx}`}
                        className="search-match-row"
                        onClick={() => onOpenMatch(file.filePath, m.line, m.column)}
                        title={`Line ${m.line}, Col ${m.column}`}
                      >
                        <span style={{ color: 'var(--text-muted)', marginRight: 6 }}>{m.line}:</span>
                        {renderHighlightedLine(m.lineText, m.column, m.length)}
                      </div>
                    ))}
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
};
