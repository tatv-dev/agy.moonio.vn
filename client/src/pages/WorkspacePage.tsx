import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Bot, FileCode2, FolderOpen, GitBranch, Menu, Moon, Settings, Sun, Terminal, X, LogOut } from 'lucide-react';
import { api } from '../lib/api';
import type { AllowedRoot, AuthUser, OpenTab, Project, SystemStatus } from '../lib/types';
import { ProjectSidebar } from '../components/ProjectSidebar';
import { AgyChatPanel } from '../components/AgyChatPanel';
import { PartitionsModal, type SecurityModalTab } from '../components/PartitionsModal';

const EditorPanel = lazy(() => import('../components/EditorPanel').then(m => ({ default: m.EditorPanel })));
const GitPanel = lazy(() => import('../components/GitPanel').then(m => ({ default: m.GitPanel })));
const TerminalDrawer = lazy(() => import('../components/TerminalDrawer').then(m => ({ default: m.TerminalDrawer })));
const views = [{ id: 'editor', label: 'Editor', Icon: FileCode2 }, { id: 'git', label: 'Git', Icon: GitBranch }, { id: 'terminal', label: 'Terminal', Icon: Terminal }] as const;
type Tool = typeof views[number]['id'];
type Diff = { path: string; original: string; modified: string };

export function WorkspacePage({ user, theme, onToggleTheme, onLogout }: { user: AuthUser; theme: 'dark' | 'light'; onToggleTheme: () => void; onLogout: () => void }) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectId, setProjectId] = useState(() => localStorage.getItem('agy-project') ?? '');
  const [roots, setRoots] = useState<AllowedRoot[]>([]);
  const [status, setStatus] = useState<SystemStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [githubReturn, setGithubReturn] = useState(() => new URLSearchParams(location.search).get('github'));
  const [sidebarOpen, setSidebarOpen] = useState(Boolean(githubReturn));
  const [sidebarRequest, requestSidebar] = useState(0);
  const [securityTab, setSecurityTab] = useState<SecurityModalTab | null>(null);
  const [tool, setTool] = useState<Tool | null>(null);
  const [terminalStarted, setTerminalStarted] = useState(false);
  const [tabs, setTabs] = useState<OpenTab[]>([]);
  const [activeTab, setActiveTab] = useState<string | null>(null);
  const [diff, setDiff] = useState<Diff | null>(null);
  const activeProject = projects.find(item => item.id === projectId) ?? null;
  const scope = useRef(projectId);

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
    const updateStatus = () => api<SystemStatus>('/api/system/status').then(setStatus).catch(() => {});
    void updateStatus();
    const timer = setInterval(updateStatus, 30_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    scope.current = projectId;
    if (projectId) localStorage.setItem('agy-project', projectId);
    setTool(null); setTerminalStarted(false); setTabs([]); setActiveTab(null); setDiff(null);
  }, [projectId]);

  function openProjects() { setSidebarOpen(true); requestSidebar(v => v + 1); }
  function selectProject(project: Project) {
    if (project.id !== projectId && tabs.some(tab => tab.content !== tab.savedContent) && !window.confirm('Switch projects and discard unsaved edits?')) return;
    scope.current = project.id;
    setProjects(prev => prev.some(item => item.id === project.id) ? prev : [project, ...prev]);
    setProjectId(project.id);
  }

  function openTool(next: Tool) {
    if (!activeProject) return;
    if (next === 'terminal') setTerminalStarted(true);
    setTool(current => current === next ? null : next);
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
      setDiff(null); setTool('editor');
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
    if (tab && tab.savedContent !== tab.content && !confirm(`Discard unsaved changes in ${tab.name}?`)) return;
    const remaining = tabs.filter(t => t.path !== path);
    setTabs(remaining);
    if (activeTab === path) setActiveTab(remaining.at(-1)?.path ?? null);
  }

  return <div className="workspace-app">
    <header className="work-top">
      <div className="work-context">
        <button type="button" className="ui-button mobile-menu" aria-label="Open workspace sidebar" onClick={() => setSidebarOpen(true)}><Menu size={19} /></button>
        <div className="work-brand"><span><Bot size={18} /></span><strong>AGY Control</strong></div>
        <button type="button" className="ui-button work-project" onClick={openProjects} aria-label="Browse projects"><FolderOpen size={15} /><span>{activeProject?.name ?? 'Projects'}</span></button>
      </div>
      <div className="work-actions">
        {status && user.role === 'admin' && <button type="button" className="ui-button cli-status" onClick={() => setSecurityTab('agy-auth')} title="AGY Login"><span className={status.agy.available ? 'indicator ready' : 'indicator'} />{status.agy.available ? 'CLI ready' : 'CLI unavailable'}</button>}
        <button type="button" className="ui-button" aria-label="Workspace settings" onClick={() => setSecurityTab('partitions')}><Settings size={17} /></button>
        <button type="button" className="ui-button theme-button" aria-label="Toggle theme" onClick={onToggleTheme}>{theme === 'dark' ? <Sun size={17} /> : <Moon size={17} />}</button>
        <button type="button" className="ui-button" aria-label={`Sign out ${user.username}`} onClick={onLogout}><LogOut size={17} /></button>
      </div>
    </header>
    <div className="work-body">
      <ProjectSidebar open={sidebarOpen} admin={user.role === 'admin'} githubReturn={githubReturn} onDismissGithubReturn={() => setGithubReturn(null)} onCloseMobile={() => setSidebarOpen(false)} projects={projects} activeProject={activeProject} onSelectProject={selectProject} onProjectsChanged={loadProjects} onOpenFile={path => void openFile(path)} activeFilePath={activeTab} projectsRequest={sidebarRequest} />
      <main className="work-content">
        {error && <div className="work-error" role="alert">{error}<button className="ui-button" aria-label="Dismiss error" onClick={() => setError('')}><X size={15} /></button></div>}
        <div className="work-panes">
          <div className={`work-chat${tool ? ' work-chat-with-tool' : ''}`}>
            {activeProject ? <AgyChatPanel key={activeProject.id} project={activeProject} onOpenProjects={openProjects} canViewQuota={user.role === 'admin'} /> : <div className="work-empty"><span className="chat-mark"><FolderOpen size={25} /></span><h1>{loading ? 'Loading workspace…' : 'Open a project to get started'}</h1><p>Browse an existing folder or clone a repository from GitHub.</p><button className="work-primary" type="button" onClick={openProjects}><FolderOpen size={16} /> Browse projects</button></div>}
          </div>
          {activeProject && (tool || terminalStarted) && <section className="work-tool" hidden={!tool} aria-label="Workspace tools">
            <header className="work-tool-title"><div>{views.map(({ id, label, Icon }) => <button type="button" key={id} className="ui-button" aria-pressed={tool === id} onClick={() => openTool(id)}><Icon size={15} /><span>{label}</span></button>)}</div><button type="button" className="ui-button" aria-label="Back to chat" onClick={() => setTool(null)}><X size={17} /></button></header>
            <div className="work-tool-content"><Suspense fallback={<div className="work-loading">Loading tool…</div>}>
              {tool === 'editor' && <EditorPanel theme={theme} tabs={tabs} activeTabPath={activeTab} diffView={diff} onCloseDiff={() => setDiff(null)} onSelectTab={p => { setDiff(null); setActiveTab(p); }} onCloseTab={closeFile} onChangeContent={(path, content) => setTabs(prev => prev.map(tab => tab.path === path ? { ...tab, content } : tab))} onSaveTab={saveFile} />}
              {tool === 'git' && <GitPanel key={activeProject.id} project={activeProject} onOpenDiff={(path, original, modified) => { setDiff({ path, original, modified }); setTool('editor'); }} />}
              {terminalStarted && <div className="h-full" hidden={tool !== 'terminal'}><TerminalDrawer key={activeProject.id} project={activeProject} theme={theme} /></div>}
            </Suspense></div>
          </section>}
        </div>
        <nav className="work-nav" aria-label="Workspace views">
          <button type="button" className="ui-button" aria-pressed={!tool} onClick={() => setTool(null)}><Bot size={16} /><span>Chat</span></button>
          {views.map(({ id, label, Icon }) => <button type="button" key={id} className="ui-button" disabled={!activeProject} aria-pressed={tool === id} onClick={() => openTool(id)}><Icon size={16} /><span>{label}</span></button>)}
        </nav>
      </main>
    </div>
    {securityTab && <PartitionsModal user={user} roots={roots} initialTab={securityTab} onRootsUpdated={setRoots} onClose={() => setSecurityTab(null)} />}
  </div>;
}

function message(err: unknown) { return err instanceof Error ? err.message : 'Something went wrong.'; }
