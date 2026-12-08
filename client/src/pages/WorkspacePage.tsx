import { useEffect, useState } from 'react';
import { Bot, FileCode2, GitBranch, Terminal, ChevronDown, ChevronUp } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import type { AllowedRoot, AuthUser, OpenTab, Project, SystemStatus } from '../lib/types';
import { Topbar } from '../components/Topbar';
import { ProjectSidebar } from '../components/ProjectSidebar';
import { EditorPanel } from '../components/EditorPanel';
import { GitPanel } from '../components/GitPanel';
import { AgyChatPanel } from '../components/AgyChatPanel';
import { TerminalDrawer } from '../components/TerminalDrawer';
import { PartitionsModal, type SecurityModalTab } from '../components/PartitionsModal';

interface WorkspacePageProps {
  user: AuthUser;
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  onLogout: () => void;
}

export function WorkspacePage({ user, theme, onToggleTheme, onLogout }: WorkspacePageProps) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [activeProject, setActiveProject] = useState<Project | null>(null);
  const [roots, setRoots] = useState<AllowedRoot[]>([]);
  const [systemStatus, setSystemStatus] = useState<SystemStatus | null>(null);

  const [githubReturn, setGithubReturn] = useState(() => new URLSearchParams(window.location.search).get('github'));
  const [sidebarOpen, setSidebarOpen] = useState(Boolean(githubReturn));

  useEffect(() => {
    if (!githubReturn) return;
    const url = new URL(window.location.href);
    url.searchParams.delete('github');
    window.history.replaceState(null, '', url);
  }, [githubReturn]);
  const [securityTab, setSecurityTab] = useState<SecurityModalTab | null>(null);
  const [rightTab, setRightTab] = useState<'agent' | 'git'>('agent');
  const [mobileTab, setMobileTab] = useState<'agent' | 'editor' | 'git' | 'terminal'>('agent');
  const [terminalCollapsed, setTerminalCollapsed] = useState(false);

  const [tabs, setTabs] = useState<OpenTab[]>([]);
  const [activeTabPath, setActiveTabPath] = useState<string | null>(null);
  const [diffView, setDiffView] = useState<{ path: string; original: string; modified: string } | null>(null);

  async function loadInitial() {
    try {
      const [projRes, rootsRes, sysRes] = await Promise.all([
        api<{ projects: Project[] }>('/api/projects'),
        api<{ roots: AllowedRoot[] }>('/api/roots'),
        api<SystemStatus>('/api/system/status'),
      ]);
      setProjects(projRes.projects);
      setRoots(rootsRes.roots);
      setSystemStatus(sysRes);
      if (projRes.projects.length > 0) {
        setActiveProject((prev) => {
          if (prev && projRes.projects.some((p) => p.id === prev.id)) return prev;
          return projRes.projects[0];
        });
      } else {
        setActiveProject(null);
      }
    } catch {
      // Handled by individual panels
    }
  }

  useEffect(() => {
    loadInitial();
    const timer = setInterval(() => {
      api<SystemStatus>('/api/system/status')
        .then(setSystemStatus)
        .catch(() => {});
    }, 30_000);
    return () => clearInterval(timer);
  }, []);

  function handleSelectProject(project: Project) {
    setActiveProject(project);
    setTabs([]);
    setActiveTabPath(null);
    setDiffView(null);
  }

  async function handleOpenFile(filePath: string) {
    if (!activeProject) return;
    setDiffView(null);
    const existing = tabs.find((t) => t.path === filePath);
    if (existing) {
      setActiveTabPath(filePath);
      setMobileTab('editor');
      return;
    }

    try {
      const res = await api<{ path: string; content: string }>(
        `/api/projects/${activeProject.id}/file?path=${encodeURIComponent(filePath)}`,
      );
      const name = res.path.split('/').pop() || res.path;
      setTabs((prev) => [
        ...prev,
        { path: res.path, name, content: res.content, savedContent: res.content },
      ]);
      setActiveTabPath(res.path);
      setMobileTab('editor');
    } catch (err) {
      window.alert(err instanceof ApiError ? err.message : 'Cannot open file');
    }
  }

  function handleChangeContent(path: string, content: string) {
    setTabs((prev) => prev.map((t) => (t.path === path ? { ...t, content } : t)));
  }

  async function handleSaveTab(path: string) {
    if (!activeProject) return;
    const tab = tabs.find((t) => t.path === path);
    if (!tab) return;
    try {
      await api(`/api/projects/${activeProject.id}/file`, {
        method: 'PUT',
        body: JSON.stringify({ path: tab.path, content: tab.content }),
      });
      setTabs((prev) => prev.map((t) => (t.path === path ? { ...t, savedContent: t.content } : t)));
    } catch (err) {
      window.alert(err instanceof ApiError ? err.message : 'Failed to save file');
    }
  }

  function handleCloseTab(path: string) {
    const tab = tabs.find((t) => t.path === path);
    if (tab && tab.content !== tab.savedContent) {
      if (!window.confirm(`Discard unsaved changes in ${tab.name}?`)) return;
    }
    const nextTabs = tabs.filter((t) => t.path !== path);
    setTabs(nextTabs);
    if (activeTabPath === path) {
      setActiveTabPath(nextTabs.length > 0 ? nextTabs[nextTabs.length - 1].path : null);
    }
  }

  function handleOpenDiff(path: string, original: string, modified: string) {
    setDiffView({ path, original, modified });
    setMobileTab('editor');
  }

  return (
    <div className="h-screen flex flex-col overflow-hidden" style={{ backgroundColor: 'var(--bg)' }}>
      <Topbar
        user={user}
        projects={projects}
        activeProject={activeProject}
        onSelectProject={handleSelectProject}
        systemStatus={systemStatus}
        theme={theme}
        onToggleTheme={onToggleTheme}
        onToggleSidebar={() => setSidebarOpen((v) => !v)}
        onOpenSecurity={(tab = 'partitions') => setSecurityTab(tab)}
        onLogout={onLogout}
      />

      {/* Main Desktop + Mobile Workspace */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        <ProjectSidebar
          open={sidebarOpen}
          admin={user.role === 'admin'}
          githubReturn={githubReturn}
          onDismissGithubReturn={() => setGithubReturn(null)}
          onCloseMobile={() => setSidebarOpen(false)}
          projects={projects}
          activeProject={activeProject}
          onSelectProject={handleSelectProject}
          onProjectsChanged={loadInitial}
          onOpenFile={handleOpenFile}
          activeFilePath={activeTabPath}
        />

        {/* Desktop Split Layout (lg+) */}
        <div className="hidden lg:flex flex-1 min-w-0 min-h-0">
          {/* Center Column: Editor + Bottom Terminal */}
          <div className="flex-1 flex flex-col min-w-0 min-h-0 border-r" style={{ borderColor: 'var(--border)' }}>
            <div className="flex-1 min-h-0">
              <EditorPanel
                theme={theme}
                tabs={tabs}
                activeTabPath={activeTabPath}
                diffView={diffView}
                onCloseDiff={() => setDiffView(null)}
                onSelectTab={(p) => {
                  setDiffView(null);
                  setActiveTabPath(p);
                }}
                onCloseTab={handleCloseTab}
                onChangeContent={handleChangeContent}
                onSaveTab={handleSaveTab}
              />
            </div>

            <div
              className="border-t flex flex-col shrink-0"
              style={{
                borderColor: 'var(--border)',
                height: terminalCollapsed ? '32px' : '220px',
              }}
            >
              <div
                onClick={() => setTerminalCollapsed((v) => !v)}
                className="h-8 px-3 flex items-center justify-between text-xs cursor-pointer shrink-0 border-b"
                style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
              >
                <span className="font-mono flex items-center gap-1.5">
                  <Terminal size={12} style={{ color: 'var(--accent)' }} />
                  <span>VPS Terminal</span>
                </span>
                {terminalCollapsed ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
              </div>
              {!terminalCollapsed && (
                <div className="flex-1 min-h-0">
                  <TerminalDrawer project={activeProject} theme={theme} />
                </div>
              )}
            </div>
          </div>

          {/* Right Column: Antigravity Agent / Git */}
          <div className="w-[400px] xl:w-[440px] flex flex-col min-h-0 shrink-0">
            <div
              className="h-9 border-b flex shrink-0"
              style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
            >
              <button
                type="button"
                onClick={() => setRightTab('agent')}
                className="flex-1 text-xs font-medium flex items-center justify-center gap-1.5 border-b-2 cursor-pointer"
                style={{
                  borderColor: rightTab === 'agent' ? 'var(--accent)' : 'transparent',
                  color: rightTab === 'agent' ? 'var(--text)' : 'var(--muted)',
                }}
              >
                <Bot size={14} />
                <span>Antigravity</span>
              </button>
              <button
                type="button"
                onClick={() => setRightTab('git')}
                className="flex-1 text-xs font-medium flex items-center justify-center gap-1.5 border-b-2 cursor-pointer"
                style={{
                  borderColor: rightTab === 'git' ? 'var(--accent)' : 'transparent',
                  color: rightTab === 'git' ? 'var(--text)' : 'var(--muted)',
                }}
              >
                <GitBranch size={14} />
                <span>Git</span>
              </button>
            </div>
            <div className="flex-1 min-h-0">
              {rightTab === 'agent' ? (
                <AgyChatPanel project={activeProject} />
              ) : (
                <GitPanel project={activeProject} onOpenDiff={handleOpenDiff} />
              )}
            </div>
          </div>
        </div>

        {/* Mobile Single-Pane Layout (< lg) */}
        <div className="flex-1 flex flex-col min-w-0 min-h-0 lg:hidden">
          <div className="flex-1 min-h-0">
            {mobileTab === 'agent' && <AgyChatPanel project={activeProject} />}
            {mobileTab === 'editor' && (
              <EditorPanel
                theme={theme}
                tabs={tabs}
                activeTabPath={activeTabPath}
                diffView={diffView}
                onCloseDiff={() => setDiffView(null)}
                onSelectTab={(p) => {
                  setDiffView(null);
                  setActiveTabPath(p);
                }}
                onCloseTab={handleCloseTab}
                onChangeContent={handleChangeContent}
                onSaveTab={handleSaveTab}
              />
            )}
            {mobileTab === 'git' && (
              <GitPanel project={activeProject} onOpenDiff={handleOpenDiff} />
            )}
            {mobileTab === 'terminal' && (
              <TerminalDrawer project={activeProject} theme={theme} />
            )}
          </div>

          {/* Mobile Bottom Navigation */}
          <nav
            className="h-12 border-t grid grid-cols-4 shrink-0"
            style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
          >
            {(
              [
                { id: 'agent', label: 'Agent', icon: Bot },
                { id: 'editor', label: 'Editor', icon: FileCode2 },
                { id: 'git', label: 'Git', icon: GitBranch },
                { id: 'terminal', label: 'Terminal', icon: Terminal },
              ] as const
            ).map((item) => {
              const Icon = item.icon;
              const active = mobileTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setMobileTab(item.id)}
                  className="flex flex-col items-center justify-center gap-0.5 text-[11px] border-t-2 cursor-pointer"
                  style={{
                    borderColor: active ? 'var(--accent)' : 'transparent',
                    color: active ? 'var(--text)' : 'var(--muted)',
                    backgroundColor: active ? 'var(--surface-2)' : 'transparent',
                  }}
                >
                  <Icon size={15} />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>
        </div>
      </div>

      {securityTab && (
        <PartitionsModal
          user={user}
          roots={roots}
          initialTab={securityTab}
          onRootsUpdated={setRoots}
          onClose={() => setSecurityTab(null)}
        />
      )}
    </div>
  );
}
