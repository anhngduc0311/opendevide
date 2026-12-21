import React, { useEffect, useRef, useState } from 'react';
import {
  Minus,
  Square,
  Copy,
  X,
  Search,
  PanelLeft,
  PanelBottom,
  PanelRight,
} from 'lucide-react';

interface MenuEntry {
  label?: string;
  shortcut?: string;
  action?: () => void;
  disabled?: boolean;
  separator?: boolean;
}

interface TitleBarProps {
  workspaceName: string | null;
  isMaximized: boolean;
  showLeftSidebar: boolean;
  showBottomPanel: boolean;
  showRightSidebar: boolean;
  onToggleLeftSidebar: () => void;
  onToggleBottomPanel: () => void;
  onToggleRightSidebar: () => void;
  onOpenCommandPalette: (mode: 'files' | 'commands') => void;
  onOpenFolder: () => void;
  onOpenFile: () => void;
  onNewUntitledFile: () => void;
  onSaveFile: () => void;
  onSaveAsFile: () => void;
  onSaveAll: () => void;
  onCloseTab: () => void;
  onToggleWordWrap: () => void;
  onToggleMinimap: () => void;
  onSplitEditor: () => void;
  onNewTerminal: () => void;
  onOpenSettings: (tab?: 'editor' | 'ai') => void;
  onInlineAiEdit: () => void;
  onToggleTheme: () => void;
  hasActiveFile: boolean;
}

export const TitleBar: React.FC<TitleBarProps> = ({
  workspaceName,
  isMaximized,
  showLeftSidebar,
  showBottomPanel,
  showRightSidebar,
  onToggleLeftSidebar,
  onToggleBottomPanel,
  onToggleRightSidebar,
  onOpenCommandPalette,
  onOpenFolder,
  onOpenFile,
  onNewUntitledFile,
  onSaveFile,
  onSaveAsFile,
  onSaveAll,
  onCloseTab,
  onToggleWordWrap,
  onToggleMinimap,
  onSplitEditor,
  onNewTerminal,
  onOpenSettings,
  onInlineAiEdit,
  onToggleTheme,
  hasActiveFile,
}) => {
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onMouseDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    window.addEventListener('mousedown', onMouseDown);
    return () => window.removeEventListener('mousedown', onMouseDown);
  }, []);

  const menus: Record<string, MenuEntry[]> = {
    File: [
      { label: 'New Text File', shortcut: 'Ctrl+N', action: onNewUntitledFile },
      { label: 'Open File...', shortcut: 'Ctrl+O', action: onOpenFile },
      { label: 'Open Folder...', shortcut: 'Ctrl+K Ctrl+O', action: onOpenFolder },
      { separator: true },
      { label: 'Save', shortcut: 'Ctrl+S', action: onSaveFile, disabled: !hasActiveFile },
      { label: 'Save As...', shortcut: 'Ctrl+Shift+S', action: onSaveAsFile, disabled: !hasActiveFile },
      { label: 'Save All', shortcut: 'Ctrl+Alt+S', action: onSaveAll },
      { separator: true },
      { label: 'Close Editor', shortcut: 'Ctrl+W', action: onCloseTab, disabled: !hasActiveFile },
      { separator: true },
      { label: 'Settings', shortcut: 'Ctrl+,', action: () => onOpenSettings('editor') },
      { label: 'Exit', shortcut: 'Alt+F4', action: () => window.ide.window.close() },
    ],
    View: [
      { label: 'Command Palette...', shortcut: 'Ctrl+Shift+P', action: () => onOpenCommandPalette('commands') },
      { label: 'Quick Open File...', shortcut: 'Ctrl+P', action: () => onOpenCommandPalette('files') },
      { separator: true },
      { label: 'Toggle Primary Sidebar', shortcut: 'Ctrl+B', action: onToggleLeftSidebar },
      { label: 'Toggle Terminal Panel', shortcut: 'Ctrl+`', action: onToggleBottomPanel },
      { label: 'Toggle AI Agent Panel', shortcut: 'Ctrl+Shift+A', action: onToggleRightSidebar },
      { separator: true },
      { label: 'Split Editor Right', shortcut: 'Ctrl+\\', action: onSplitEditor, disabled: !hasActiveFile },
      { label: 'Toggle Word Wrap', shortcut: 'Alt+Z', action: onToggleWordWrap },
      { label: 'Toggle Minimap', action: onToggleMinimap },
      { label: 'Cycle Color Theme', action: onToggleTheme },
    ],
    Terminal: [
      { label: 'New Terminal', shortcut: 'Ctrl+Shift+`', action: onNewTerminal },
      { label: 'Toggle Terminal Panel', shortcut: 'Ctrl+`', action: onToggleBottomPanel },
    ],
    AI: [
      { label: 'Toggle AI Coding Agent', shortcut: 'Ctrl+Shift+A', action: onToggleRightSidebar },
      { label: 'Inline AI Edit Selection', shortcut: 'Ctrl+K', action: onInlineAiEdit, disabled: !hasActiveFile },
      { separator: true },
      { label: 'Configure AI Provider (opencode.json)', action: () => onOpenSettings('ai') },
    ],
  };

  const runMenuAction = (action?: () => void) => {
    setOpenMenu(null);
    action?.();
  };

  return (
    <header className="titlebar" data-tauri-drag-region>
      <div className="titlebar-left" ref={menuRef}>
        <div className="app-brand" data-tauri-drag-region>
          <span className="app-logo-dot">&gt;_</span>
          <span>OpenDevIDE</span>
        </div>

        <nav className="menubar">
          {Object.entries(menus).map(([menuName, items]) => (
            <div key={menuName} style={{ position: 'relative' }}>
              <button
                type="button"
                className={`menu-trigger ${openMenu === menuName ? 'active' : ''}`}
                onClick={() => setOpenMenu((prev) => (prev === menuName ? null : menuName))}
                onMouseEnter={() => {
                  if (openMenu) setOpenMenu(menuName);
                }}
              >
                {menuName}
              </button>
              {openMenu === menuName && (
                <div className="menu-dropdown">
                  {items.map((item, idx) =>
                    item.separator ? (
                      <div key={idx} className="menu-sep" />
                    ) : (
                      <button
                        key={idx}
                        type="button"
                        className="menu-item"
                        disabled={item.disabled}
                        onClick={() => runMenuAction(item.action)}
                      >
                        <span>{item.label}</span>
                        {item.shortcut && <span className="menu-shortcut">{item.shortcut}</span>}
                      </button>
                    )
                  )}
                </div>
              )}
            </div>
          ))}
        </nav>
      </div>

      <div className="titlebar-center">
        <button
          type="button"
          className="command-center-btn"
          onClick={() => onOpenCommandPalette('files')}
          title="Quick Open Files (Ctrl+P) or Commands (Ctrl+Shift+P)"
        >
          <Search size={13} />
          <span>{workspaceName ? `${workspaceName} — Quick Open (Ctrl+P)` : 'OpenDevIDE — Quick Open (Ctrl+P)'}</span>
        </button>
      </div>

      <div className="titlebar-right">
        <div className="layout-toggles">
          <button
            type="button"
            className={`icon-btn ${showLeftSidebar ? 'active' : ''}`}
            onClick={onToggleLeftSidebar}
            title="Toggle Primary Sidebar (Ctrl+B)"
          >
            <PanelLeft size={15} />
          </button>
          <button
            type="button"
            className={`icon-btn ${showBottomPanel ? 'active' : ''}`}
            onClick={onToggleBottomPanel}
            title="Toggle Bottom Panel (Ctrl+`)"
          >
            <PanelBottom size={15} />
          </button>
          <button
            type="button"
            className={`icon-btn ${showRightSidebar ? 'active' : ''}`}
            onClick={onToggleRightSidebar}
            title="Toggle AI Coding Agent Panel (Ctrl+Shift+A)"
          >
            <PanelRight size={15} style={{ color: showRightSidebar ? 'var(--ai-accent)' : undefined }} />
          </button>
        </div>

        <div className="win-controls">
          <button type="button" className="win-btn" onClick={() => window.ide.window.minimize()} title="Minimize">
            <Minus size={14} />
          </button>
          <button
            type="button"
            className="win-btn"
            onClick={() => window.ide.window.maximize()}
            title={isMaximized ? 'Restore' : 'Maximize'}
          >
            {isMaximized ? <Copy size={12} /> : <Square size={12} />}
          </button>
          <button type="button" className="win-btn close" onClick={() => window.ide.window.close()} title="Close">
            <X size={15} />
          </button>
        </div>
      </div>
    </header>
  );
};
