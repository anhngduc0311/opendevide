import React from 'react';
import { Files, Search, GitBranch, Sparkles, Settings } from 'lucide-react';
import type { LeftSidebarView } from '../types/ide';

interface ActivityBarProps {
  activeView: LeftSidebarView;
  showLeftSidebar: boolean;
  showRightSidebar: boolean;
  gitChangesCount: number;
  onSelectView: (view: LeftSidebarView) => void;
  onToggleAiPanel: () => void;
  onOpenSettings: () => void;
}

export const ActivityBar: React.FC<ActivityBarProps> = ({
  activeView,
  showLeftSidebar,
  showRightSidebar,
  gitChangesCount,
  onSelectView,
  onToggleAiPanel,
  onOpenSettings,
}) => {
  return (
    <aside className="activitybar">
      <div className="activitybar-group">
        <button
          type="button"
          className={`activity-btn ${showLeftSidebar && activeView === 'explorer' ? 'active' : ''}`}
          onClick={() => onSelectView('explorer')}
          title="Explorer (Ctrl+Shift+E)"
        >
          <Files size={21} strokeWidth={1.7} />
        </button>

        <button
          type="button"
          className={`activity-btn ${showLeftSidebar && activeView === 'search' ? 'active' : ''}`}
          onClick={() => onSelectView('search')}
          title="Search (Ctrl+Shift+F)"
        >
          <Search size={21} strokeWidth={1.7} />
        </button>

        <button
          type="button"
          className={`activity-btn ${showLeftSidebar && activeView === 'git' ? 'active' : ''}`}
          onClick={() => onSelectView('git')}
          title="Source Control (Ctrl+Shift+G)"
        >
          <GitBranch size={21} strokeWidth={1.7} />
          {gitChangesCount > 0 && <span className="activity-badge">{gitChangesCount > 99 ? '99+' : gitChangesCount}</span>}
        </button>

        <button
          type="button"
          className={`activity-btn ${showRightSidebar ? 'ai-active' : ''}`}
          onClick={onToggleAiPanel}
          title="AI Coding Agent (Ctrl+Shift+A)"
        >
          <Sparkles size={21} strokeWidth={1.7} />
        </button>
      </div>

      <div className="activitybar-group">
        <button
          type="button"
          className="activity-btn"
          onClick={onOpenSettings}
          title="Settings & AI Config (Ctrl+,)"
        >
          <Settings size={21} strokeWidth={1.7} />
        </button>
      </div>
    </aside>
  );
};
