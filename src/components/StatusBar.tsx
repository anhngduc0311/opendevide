import React, { useState } from 'react';
import { GitBranch, AlertCircle, AlertTriangle, Sparkles, Palette } from 'lucide-react';
import type { EditorTab, IdeSettings } from '../types/ide';
import { SUPPORTED_LANGUAGES } from '../utils/fileIcons';

interface StatusBarProps {
  branch: string;
  isGitRepo: boolean;
  errorCount: number;
  warningCount: number;
  activeTab: EditorTab | null;
  cursor: { lineNumber: number; column: number };
  settings: IdeSettings;
  aiModelLabel: string;
  aiVariant: string;
  onClickGit: () => void;
  onClickProblems: () => void;
  onClickAi: () => void;
  onChangeLanguage: (lang: string) => void;
  onCycleTheme: () => void;
}

export const StatusBar: React.FC<StatusBarProps> = ({
  branch,
  isGitRepo,
  errorCount,
  warningCount,
  activeTab,
  cursor,
  settings,
  aiModelLabel,
  aiVariant,
  onClickGit,
  onClickProblems,
  onClickAi,
  onChangeLanguage,
  onCycleTheme,
}) => {
  const [pickingLang, setPickingLang] = useState(false);

  return (
    <footer className="statusbar">
      <div className="statusbar-group">
        {isGitRepo && (
          <button type="button" className="status-item" onClick={onClickGit} title="Open Source Control">
            <GitBranch size={13} />
            <span>{branch || 'main'}</span>
          </button>
        )}

        <button type="button" className="status-item" onClick={onClickProblems} title="View Problems">
          <AlertCircle size={12} />
          <span>{errorCount}</span>
          <AlertTriangle size={12} style={{ marginLeft: 4 }} />
          <span>{warningCount}</span>
        </button>
      </div>

      <div className="statusbar-group">
        <button type="button" className="status-item" onClick={onClickAi} title="AI Coding Agent">
          <Sparkles size={12} />
          <span>
            {aiModelLabel}
            {aiVariant && aiVariant !== 'none' ? ` (${aiVariant})` : ''}
          </span>
        </button>

        {activeTab && activeTab.kind === 'file' && (
          <>
            <span className="status-item">
              Ln {cursor.lineNumber}, Col {cursor.column}
            </span>
            <span className="status-item">Spaces: {settings.tabSize}</span>
            <span className="status-item">UTF-8</span>
            <span className="status-item">{activeTab.eol || 'LF'}</span>
            <div style={{ position: 'relative', height: '100%', display: 'flex', alignItems: 'center' }}>
              <button
                type="button"
                className="status-item"
                onClick={() => setPickingLang((v) => !v)}
                title="Change Language Mode"
              >
                {activeTab.language}
              </button>
              {pickingLang && (
                <div
                  className="context-menu"
                  style={{
                    position: 'absolute',
                    bottom: 26,
                    right: 0,
                    maxHeight: 260,
                    overflowY: 'auto',
                  }}
                >
                  {SUPPORTED_LANGUAGES.map((lang) => (
                    <button
                      key={lang}
                      type="button"
                      className="menu-item"
                      onClick={() => {
                        onChangeLanguage(lang);
                        setPickingLang(false);
                      }}
                    >
                      <span>{lang}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </>
        )}

        <button type="button" className="status-item" onClick={onCycleTheme} title="Switch Color Theme">
          <Palette size={12} />
          <span>{settings.theme}</span>
        </button>
      </div>
    </footer>
  );
};
