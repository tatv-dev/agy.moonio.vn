import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Bot, ChevronRight, FileCode2, FolderOpen, Gauge, GitBranch, LogOut, Moon, PanelLeft, PanelRight, Settings, Sun, Terminal, X } from 'lucide-react';
import { api } from '../lib/api';
import type { AllowedRoot, AuthUser, OpenTab, Project, SystemStatus } from '../lib/types';
import { ProjectSidebar } from '../components/ProjectSidebar';
import { AgyChatPanel } from '../components/AgyChatPanel';
import { AgyQuota } from '../components/AgyQuota';
import type { CodexAccountState } from '../components/CodexAccount';
import { WorkspaceSettings, type SettingsTab } from '../components/WorkspaceSettings';
import { WorkspaceConfirm, type ConfirmAction } from '../components/WorkspaceConfirm';

const EditorPanel = lazy(() => import('../components/EditorPanel').then(m => ({ default: m.EditorPanel })));
const GitPanel = lazy(() => import('../components/GitPanel').then(m => ({ default: m.GitPanel })));
const TerminalDrawer = lazy(() => import('../components/TerminalDrawer').then(m => ({ default: m.TerminalDrawer })));
const compactViews = [
  { id: 'explorer', label: 'Files', Icon: FolderOpen }, { id: 'git', label: 'Git', Icon: GitBranch },
  { id: 'chat', label: 'Chat', Icon: Bot }, { id: 'editor', label: 'Editor', Icon: FileCode2 },
  { id: 'terminal', label: 'Terminal', Icon: Terminal },
] as const;
type View = typeof compactViews[number]['id'] | 'inspector';
type RightPane = 'chat' | 'settings' | 'quota' | null;
type Diff = { path: string; original: string; modified: string };

export function WorkspacePage({ user, theme, onToggleTheme, onLogout }: { user: AuthUser; theme: 'dark' | 'light'; onToggleTheme: () => void; onLogout: () => void }) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectId, setProjectId] = useState(() => localStorage.getItem('agy-project') ?? '');
  const [roots, setRoots] = useState<AllowedRoot[]>([]);
  const [codex, setCodex] = useState<CodexAccountState>();
  const [agyQuotaRevision, setAgyQuotaRevision] = useState(0);
  const [status, setStatus] = useState<SystemStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [githubReturn, setGithubReturn] = useState(() => new URLSearchParams(location.search).get('github'));
  const [left, setLeft] = useState<'explorer' | 'git' | null>('explorer');
  const [sidebarRequest, requestSidebar] = useState(0);
  const [center, setCenter] = useState<'chat' | 'editor'>('chat');
  const [right, setRight] = useState<RightPane>(null);
  const [compactView, setCompactView] = useState<View>(githubReturn ? 'explorer' : 'chat');
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('accounts');
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [terminalProject, setTerminalProject] = useState<string | null>(null);
  const [tabs, setTabs] = useState<OpenTab[]>([]);
  const [activeTab, setActiveTab] = useState<string | null>(null);
  const [diff, setDiff] = useState<Diff | null>(null);
  const [confirmation, setConfirmation] = useState<ConfirmAction | null>(null);
  const confirmTrigger = useRef<HTMLElement | null>(null);
  const activeProject = projects.find(item => item.id === projectId) ?? null;
  const scope = useRef(projectId);
  const admin = user.role === 'admin';
  const inspector = right === 'settings' || (right === 'quota' && admin) ? right : null;
  const chatDocked = center === 'editor' && right === 'chat';

  useEffect(() => {
    if (!githubReturn) return;
    const url = new URL(location.href);
    url.searchParams.delete('github');
    history.replaceState(null, '', url);
  }, [githubReturn]);

  async function loadProjects() {
    try {
      const { projects: values } = await api<{ projects: Project[] }>('/api/projects');
      setProjects(values);
      setProjectId(prev => values.some(item => item.id === prev) ? prev : (values[0]?.id ?? ''));
    } catch (err) { setError(message(err)); }
    finally { setLoading(false); }
  }

  useEffect(() => {
    void loadProjects();
    api<{ roots: AllowedRoot[] }>('/api/roots').then(data => setRoots(data.roots)).catch(() => {});
    if (admin) api<CodexAccountState>('/api/codex/account', { cache: 'no-store' }).then(setCodex).catch(() => {});
    const updateStatus = () => api<SystemStatus>('/api/system/status').then(setStatus).catch(() => {});
    void updateStatus();
    const timer = setInterval(updateStatus, 30_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    scope.current = projectId;
    if (projectId) localStorage.setItem('agy-project', projectId);
    setCenter('chat');
    setRight(prev => prev === 'chat' ? null : prev);
    setTerminalOpen(false); setTerminalProject(null); setTabs([]); setActiveTab(null); setDiff(null);
    setConfirmation(null);
    setCompactView(prev => prev === 'editor' || prev === 'terminal' ? 'chat' : prev);
  }, [projectId]);

  function requestConfirm(action: ConfirmAction) {
    confirmTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setConfirmation(action);
  }

  function dismissConfirmation() {
    setConfirmation(null);
    confirmTrigger.current?.focus();
    confirmTrigger.current = null;
  }

  function openProjects() { setLeft('explorer'); setCompactView('explorer'); requestSidebar(v => v + 1); }

  function selectProject(project: Project) {
    const select = () => {
      scope.current = project.id;
      setProjects(prev => prev.some(item => item.id === project.id) ? prev : [project, ...prev]);
      setProjectId(project.id);
      setCompactView('chat');
    };
    if (project.id !== projectId && tabs.some(tab => tab.content !== tab.savedContent)) {
      requestConfirm({ message: 'Switch projects and discard unsaved edits?', label: 'Switch project', run: select });
    } else select();
  }

  function openEditor() {
    if (!activeProject) return;
    if (center !== 'editor') setRight(prev => prev ?? 'chat');
    setCenter('editor'); setCompactView('editor');
  }

  function openChat() {
    setCenter('chat');
    setRight(prev => prev === 'chat' ? null : prev);
    setCompactView('chat');
  }

  function openTerminal() {
    if (!activeProject) return;
    setTerminalProject(activeProject.id); setTerminalOpen(true); setCompactView('terminal');
  }

  function closeTerminal() {
    setTerminalOpen(false);
    setCompactView(prev => prev === 'terminal' ? center : prev);
  }

  function showInspector(pane: 'settings' | 'quota', tab?: SettingsTab) {
    if (pane === 'quota' && !admin) return;
    if (tab) setSettingsTab(tab);
    setRight(pane); setCompactView('inspector');
  }

  function closeInspector() {
    setRight(center === 'editor' ? 'chat' : null);
    setCompactView(prev => prev === 'inspector' ? center : prev);
  }

  function navigate(view: typeof compactViews[number]['id']) {
    switch (view) {
      case 'explorer': setLeft('explorer'); setCompactView('explorer'); break;
      case 'git': setLeft('git'); setCompactView('git'); break;
      case 'chat': openChat(); break;
      case 'editor': openEditor(); break;
      case 'terminal': openTerminal(); break;
    }
  }

  async function openFile(filePath: string) {
    if (!activeProject) return;
    const id = activeProject.id;
    setError('');
    try {
      if (tabs.some(tab => tab.path === filePath)) setActiveTab(filePath);
      else {
        const data = await api<{ path: string; content: string }>(`/api/projects/${id}/file?path=${encodeURIComponent(filePath)}`);
        if (scope.current !== id) return;
        setTabs(prev => prev.some(tab => tab.path === data.path) ? prev : [...prev, { path: data.path, name: data.path.split('/').pop() ?? data.path, content: data.content, savedContent: data.content }]);
        setActiveTab(data.path);
      }
      setDiff(null); openEditor();
    } catch (err) { if (scope.current === id) setError(message(err)); }
  }

  async function saveFile(path: string) {
    const tab = tabs.find(t => t.path === path);
    if (!activeProject || !tab || tab.content === tab.savedContent) return;
    const id = activeProject.id;
    try {
      await api(`/api/projects/${id}/file`, { method: 'PUT', body: JSON.stringify({ path, content: tab.content }) });
      if (scope.current === id) setTabs(prev => prev.map(item => item.path === path ? { ...item, savedContent: tab.content } : item));
    } catch (err) { if (scope.current === id) setError(message(err)); }
  }

  function closeFile(path: string) {
    const tab = tabs.find(t => t.path === path);
    const close = () => {
      setTabs(current => current.filter(t => t.path !== path));
      setActiveTab(current => current === path ? tabs.filter(t => t.path !== path).at(-1)?.path ?? null : current);
    };
    if (tab && tab.savedContent !== tab.content) requestConfirm({ message: `Discard unsaved changes in ${tab.name}?`, label: 'Discard changes', run: close });
    else close();
  }

  return <div className="workspace-app" data-mobile-view={compactView}>
    <header className="work-top">
      <div className="work-context">
        <button type="button" className="ui-button ide-desktop" title="Toggle left sidebar" aria-label="Toggle left sidebar" aria-pressed={Boolean(left)} onClick={() => setLeft(prev => prev ? null : 'explorer')}><PanelLeft size={17} /></button>
        <div className="work-brand"><span><Bot size={17} /></span><strong>AGY Control</strong></div>
        <ChevronRight className="ide-crumb ide-desktop" size={14} />
        <button type="button" className="ui-button work-project" onClick={openProjects} aria-label="Browse projects"><FolderOpen size={15} /><span>{activeProject?.name ?? 'Projects'}</span></button>
      </div>
      <nav className="ide-main-nav ide-desktop" aria-label="Main workspace">
        <button type="button" className="ui-button" aria-pressed={center === 'chat'} onClick={openChat}><Bot size={16} /> Chat</button>
        <button type="button" className="ui-button" aria-pressed={center === 'editor'} disabled={!activeProject} onClick={openEditor}><FileCode2 size={16} /> Editor</button>
      </nav>
      <div className="work-actions">
        {status && admin && <button type="button" className="ui-button cli-status" onClick={() => showInspector('settings', 'server')} title="Server readiness"><span className={status.agy.available ? 'indicator ready' : 'indicator'} />{status.agy.available ? 'AGY CLI detected' : 'AGY CLI unavailable'}</button>}
        <button type="button" className="ui-button ide-desktop" aria-label="Toggle terminal dock" title="Toggle terminal dock" aria-pressed={terminalOpen} disabled={!activeProject} onClick={() => terminalOpen ? closeTerminal() : openTerminal()}><Terminal size={17} /></button>
        <button type="button" className="ui-button ide-desktop" aria-label="Toggle chat sidebar" title="Toggle chat sidebar" aria-pressed={chatDocked} disabled={!activeProject || center !== 'editor'} onClick={() => setRight(prev => prev === 'chat' ? null : 'chat')}><PanelRight size={17} /></button>
        <button type="button" className="ui-button" aria-label="Workspace settings" title="Workspace settings" aria-pressed={right === 'settings'} onClick={() => showInspector('settings')}><Settings size={17} /></button>
        <button type="button" className="ui-button theme-button" aria-label="Toggle theme" title="Toggle theme" onClick={onToggleTheme}>{theme === 'dark' ? <Sun size={17} /> : <Moon size={17} />}</button>
        <button type="button" className="ui-button" aria-label={`Sign out ${user.username}`} title="Sign out" onClick={onLogout}><LogOut size={17} /></button>
      </div>
    </header>
    {error && <div className="work-error" role="alert">{error}<button type="button" className="ui-button" aria-label="Dismiss error" onClick={() => setError('')}><X size={15} /></button></div>}
    <div className="work-body">
      <aside className="ide-left" data-open={Boolean(left)} aria-label="Workspace sidebar">
        <nav className="ide-activity" aria-label="Sidebar tools">
          <button type="button" className="ui-button" aria-label="Explorer" title="Explorer" aria-pressed={left === 'explorer'} onClick={() => navigate('explorer')}><FolderOpen size={19} /></button>
          <button type="button" className="ui-button" aria-label="Source control" title="Source control" disabled={!activeProject} aria-pressed={left === 'git'} onClick={() => navigate('git')}><GitBranch size={19} /></button>
        </nav>
        <div className="ide-left-content">
          <header className="ide-pane-bar"><strong>{left === 'git' ? 'Source Control' : 'Explorer'}</strong></header>
          <div className="ide-fill" hidden={left === 'git'}><ProjectSidebar admin={admin} githubReturn={githubReturn} onDismissGithubReturn={() => setGithubReturn(null)} projects={projects} activeProject={activeProject} onSelectProject={selectProject} onProjectsChanged={loadProjects} onOpenFile={path => void openFile(path)} activeFilePath={activeTab} projectsRequest={sidebarRequest} requestConfirm={requestConfirm} /></div>
          {left === 'git' && <div className="ide-fill"><Suspense fallback={<p className="work-loading">Loading source control…</p>}><GitPanel key={activeProject?.id} project={activeProject} requestConfirm={requestConfirm} onOpenDiff={(path, original, modified) => { setDiff({ path, original, modified }); openEditor(); }} /></Suspense></div>}
        </div>
      </aside>
      <main className="ide-workbench" data-center={center} data-right={Boolean(inspector || chatDocked)} data-terminal={terminalOpen}>
        <div className="ide-chat" data-docked={chatDocked} data-open={center === 'chat' || chatDocked}>
          {activeProject ? <AgyChatPanel key={activeProject.id} project={activeProject} requestConfirm={requestConfirm} onOpenProjects={openProjects} codexConnected={codex?.connected ?? false} onOpenAccounts={admin ? () => showInspector('settings', 'accounts') : undefined} onOpenQuota={admin ? () => showInspector('quota') : undefined} onAgyTurnComplete={admin ? () => setAgyQuotaRevision(value => value + 1) : undefined} /> : <div className="work-empty"><span className="chat-mark"><FolderOpen size={25} /></span><h1>{loading ? 'Loading workspace…' : 'Open a project to get started'}</h1><p>Browse an existing folder or clone a repository from GitHub.</p><button className="work-primary" type="button" onClick={openProjects}><FolderOpen size={16} /> Browse projects</button></div>}
        </div>
        {activeProject && <section className="ide-editor" aria-label="Editor" data-open={center === 'editor'}>
          {center === 'editor' && <Suspense fallback={<p className="work-loading">Loading editor…</p>}><EditorPanel theme={theme} tabs={tabs} activeTabPath={activeTab} diffView={diff} onCloseDiff={() => setDiff(null)} onSelectTab={p => { setDiff(null); setActiveTab(p); }} onCloseTab={closeFile} onChangeContent={(path, content) => setTabs(prev => prev.map(tab => tab.path === path ? { ...tab, content } : tab))} onSaveTab={saveFile} /></Suspense>}
        </section>}
        {inspector && <aside className="ide-right" aria-label="Workspace inspector">
          <header className="ide-pane-bar ide-inspector-bar"><div>
            <button type="button" className="ui-button" aria-pressed={inspector === 'settings'} onClick={() => showInspector('settings')}><Settings size={14} /> Settings</button>
            {admin && <button type="button" className="ui-button" aria-pressed={inspector === 'quota'} onClick={() => showInspector('quota')}><Gauge size={14} /> Quota</button>}
          </div><button type="button" className="ui-button" aria-label="Close inspector" onClick={closeInspector}><X size={16} /></button></header>
          <div className="ide-fill ide-inspector-content">
            {inspector === 'settings' ? <WorkspaceSettings key={settingsTab} user={user} roots={roots} initialTab={settingsTab} onCodexChange={setCodex} /> : <AgyQuota revision={agyQuotaRevision} />}
          </div>
        </aside>}
        {activeProject && terminalProject === activeProject.id && <section className="ide-bottom" data-open={terminalOpen} aria-label="Terminal dock">
          <header className="ide-pane-bar"><strong>Terminal</strong><button type="button" className="ui-button" aria-label="Hide terminal dock" title="Hide terminal dock (keeps session running)" onClick={closeTerminal}><X size={16} /></button></header>
          <div className="ide-fill"><Suspense fallback={<p className="work-loading">Loading terminal…</p>}><TerminalDrawer key={activeProject.id} project={activeProject} theme={theme} /></Suspense></div>
        </section>}
      </main>
    </div>
    {confirmation && <WorkspaceConfirm action={confirmation} onCancel={dismissConfirmation} onConfirm={() => { const action = confirmation; dismissConfirmation(); action.run(); }} />}
    <footer className="ide-status ide-desktop" aria-label="Workspace status">
      <span><FolderOpen size={12} /> {activeProject?.name ?? 'No open project'}</span>
      {tabs.some(tab => tab.content !== tab.savedContent) && <span className="ide-unsaved">Unsaved changes</span>}
      <button className="ui-button" type="button" disabled={!activeProject} aria-pressed={terminalOpen} onClick={() => terminalOpen ? closeTerminal() : openTerminal()}><Terminal size={13} /> {terminalOpen ? 'Hide terminal' : 'Show terminal'}</button>
    </footer>
    <nav className="ide-compact-nav" aria-label="Workspace views">
      {compactViews.map(({ id, label, Icon }) => <button key={id} type="button" className="ui-button" aria-pressed={compactView === id} disabled={!activeProject && id !== 'explorer' && id !== 'chat'} onClick={() => navigate(id)}><Icon size={16} /><span>{label}</span></button>)}
    </nav>
  </div>;
}

function message(err: unknown) { return err instanceof Error ? err.message : 'Something went wrong.'; }
