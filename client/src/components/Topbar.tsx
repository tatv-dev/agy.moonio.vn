import {
  LogOut,
  Menu,
  Moon,
  Shield,
  Sun,
  Terminal,
  Cpu,
  FolderGit2,
} from 'lucide-react';
import type { AuthUser, Project, SystemStatus } from '../lib/types';

import type { SecurityModalTab } from './PartitionsModal';

interface TopbarProps {
  user: AuthUser;
  projects: Project[];
  activeProject: Project | null;
  onSelectProject: (project: Project) => void;
  systemStatus: SystemStatus | null;
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  onToggleSidebar: () => void;
  onOpenSecurity: (tab?: SecurityModalTab) => void;
  onLogout: () => void;
}

export function Topbar({
  user,
  projects,
  activeProject,
  onSelectProject,
  systemStatus,
  theme,
  onToggleTheme,
  onToggleSidebar,
  onOpenSecurity,
  onLogout,
}: TopbarProps) {
  return (
    <header
      className="h-11 px-3 border-b flex items-center justify-between gap-2 shrink-0"
      style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
    >
      <div className="flex items-center gap-2 min-w-0">
        <button
          type="button"
          onClick={onToggleSidebar}
          className="p-1.5 border cursor-pointer lg:hidden"
          style={{
            backgroundColor: 'var(--surface-2)',
            borderColor: 'var(--border)',
            color: 'var(--text)',
          }}
          aria-label="Toggle sidebar"
        >
          <Menu size={16} />
        </button>

        <div className="flex items-center gap-2 shrink-0">
          <Terminal size={16} style={{ color: 'var(--accent)' }} />
          <span className="font-semibold text-xs tracking-tight hidden sm:inline">AGY Control</span>
        </div>

        <span className="text-xs hidden sm:inline" style={{ color: 'var(--border)' }}>
          /
        </span>

        <div className="flex items-center gap-1.5 min-w-0">
          <FolderGit2 size={14} className="shrink-0 hidden sm:block" style={{ color: 'var(--muted)' }} />
          <select
            value={activeProject?.id ?? ''}
            onChange={(e) => {
              const found = projects.find((p) => p.id === e.target.value);
              if (found) onSelectProject(found);
            }}
            className="text-xs font-mono px-2 py-1 border outline-none max-w-[160px] sm:max-w-[240px] truncate"
            style={{
              backgroundColor: 'var(--bg)',
              borderColor: 'var(--border)',
              color: 'var(--text)',
            }}
          >
            {projects.length === 0 ? (
              <option value="">No project selected</option>
            ) : (
              projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))
            )}
          </select>
        </div>
      </div>

      <div className="flex items-center gap-2 shrink-0">
        {systemStatus && (
          <div
            className="hidden md:flex items-center gap-3 px-2.5 py-1 border text-[11px] font-mono"
            style={{
              backgroundColor: 'var(--bg)',
              borderColor: 'var(--border)',
              color: 'var(--muted)',
            }}
          >
            <button
              type="button"
              onClick={() => user.role === 'admin' && onOpenSecurity('agy-auth')}
              className={`flex items-center gap-1.5 ${user.role === 'admin' ? 'cursor-pointer hover:opacity-80' : ''}`}
              title={user.role === 'admin' ? 'Open AGY Login Helper' : 'AGY CLI status'}
            >
              <span
                className="w-2 h-2 inline-block"
                style={{
                  backgroundColor: systemStatus.agy.available ? 'var(--success)' : 'var(--warning)',
                }}
              />
              <span>agy: {systemStatus.agy.available ? 'ready' : 'not found'}</span>
            </button>
            <span className="flex items-center gap-1">
              <Cpu size={12} />
              <span>RAM {systemStatus.memory.percent}%</span>
            </span>
          </div>
        )}

        <button
          type="button"
          onClick={() => onOpenSecurity('partitions')}
          className="px-2 py-1.5 border text-xs flex items-center gap-1.5 cursor-pointer"
          style={{
            backgroundColor: 'var(--surface-2)',
            borderColor: 'var(--border)',
            color: 'var(--text)',
          }}
          title="Partitions & Security"
        >
          <Shield size={14} />
          <span className="hidden sm:inline font-mono">{user.username}</span>
        </button>

        <button
          type="button"
          onClick={onToggleTheme}
          className="p-1.5 border cursor-pointer"
          style={{
            backgroundColor: 'var(--surface-2)',
            borderColor: 'var(--border)',
            color: 'var(--muted)',
          }}
          title="Toggle theme"
        >
          {theme === 'dark' ? <Sun size={14} /> : <Moon size={14} />}
        </button>

        <button
          type="button"
          onClick={onLogout}
          className="p-1.5 border cursor-pointer"
          style={{
            backgroundColor: 'var(--surface-2)',
            borderColor: 'var(--border)',
            color: 'var(--muted)',
          }}
          title="Sign out"
        >
          <LogOut size={14} />
        </button>
      </div>
    </header>
  );
}
