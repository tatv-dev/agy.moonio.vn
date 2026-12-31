import { lazy, Suspense, useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { Activity, Bot, ChevronDown, ChevronRight, Database, Ellipsis, FileCode2, FolderOpen, GitBranch, LogOut, Moon, PanelLeftClose, PanelLeftOpen, PanelRight, Send, Server, Settings, Sparkles, Sun, Terminal, UserRound, X } from 'lucide-react';
import { api } from '../lib/api';
import type { AllowedRoot, AuthUser, DefaultModelPref, GitReposResult, GitStatusResult, OpenTab, Project, SearchLocation, SystemStatus } from '../lib/types';
import type { AgyModelsState, ChatCodexProfile } from '../components/UnifiedModelMenu';
import { ProjectSidebar } from '../components/ProjectSidebar';
import { ProjectPickerPanel } from '../components/ProjectPickerPanel';
import { FilePreviewModal } from '../components/FilePreviewModal';
import { ProjectServicesPanel } from '../components/ProjectServicesPanel';
import { ProjectTasksPanel } from '../components/ProjectTasksPanel';
import { SidebarSplitter, clamp } from '../components/SidebarSplitter';
import { AgyChatPanel } from '../components/AgyChatPanel';
import type { AgyQuotaUsage } from '../components/AgyQuota';
import type { CodexAccountState } from '../components/CodexAccount';
import type { SettingsTab } from '../components/WorkspaceSettings';
import { SkillsSettings } from '../components/SkillsSettings';
import { WorkspaceConfirm, type ConfirmAction } from '../components/WorkspaceConfirm';

const AccountsPanel = lazy(() => import('../components/WorkspaceSettings').then(m => ({ default: m.AccountsPanel })));
const WorkspaceSettings = lazy(() => import('../components/WorkspaceSettings').then(m => ({ default: m.WorkspaceSettings })));
const EditorPanel = lazy(() => import('../components/EditorPanel').then(m => ({ default: m.EditorPanel })));
const GitPanel = lazy(() => import('../components/GitPanel').then(m => ({ default: m.GitPanel })));
const TerminalDrawer = lazy(() => import('../components/TerminalDrawer').then(m => ({ default: m.TerminalDrawer })));
const compactViews = [
  { id: 'explorer', label: 'Files', Icon: FolderOpen },
  { id: 'editor', label: 'Editor', Icon: FileCode2 },
  { id: 'chat', label: 'Chat', Icon: Bot },
  { id: 'terminal', label: 'Terminal', Icon: Terminal },
] as const;
const moreViews = [
  { id: 'accounts', label: 'Accounts', Icon: UserRound },
  { id: 'skills', label: 'Skills', Icon: Sparkles },
  { id: 'tasks', label: 'Tasks', Icon: Activity },
  { id: 'git', label: 'Git', Icon: GitBranch },
  { id: 'services', label: 'Services', Icon: Server },
  { id: 'inspector', label: 'Settings', Icon: Settings },
] as const;
type View = typeof compactViews[number]['id'] | 'git' | 'inspector' | 'accounts' | 'skills' | 'history' | 'services' | 'tasks';
type RightPane = 'chat' | 'settings' | 'accounts' | 'skills' | 'history' | 'services' | 'tasks' | null;
type Diff = { path: string; original: string; modified: string; context?: string };
const minSidebarWidth = 244;
const maxSidebarWidth = () => Math.max(minSidebarWidth, Math.min(560, Math.floor(window.innerWidth * 0.43)));
const minChatWidth = 280;
const maxChatWidth = () => Math.max(minChatWidth, Math.min(860, Math.floor(window.innerWidth * 0.65)));
const minHistoryWidth = 240;
const maxHistoryWidth = () => Math.max(360, Math.min(680, Math.round(window.innerWidth * 0.55)));
const minTerminalHeight = 140;
const maxTerminalHeight = () => Math.max(minTerminalHeight, Math.min(720, Math.floor(window.innerHeight * 0.72)));
function preference(key: string, fallback: number, min: number, max: number) {
  const stored = Number(localStorage.getItem(key) ?? fallback);
  return clamp(Number.isFinite(stored) ? Math.round(stored) : fallback, min, max);
}

function readUrlSelection() {
  const params = new URLSearchParams(window.location.search);
  return {
    project: params.get('project')?.trim() || '',
    session: params.get('session')?.trim() || '',
  };
}

function writeUrlSelection(project: string, session: string) {
  const url = new URL(window.location.href);
  if (project) url.searchParams.set('project', project);
  else url.searchParams.delete('project');
  if (project && session) url.searchParams.set('session', session);
  else url.searchParams.delete('session');
  const next = `${url.pathname}${url.search}${url.hash}`;
  const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  if (next !== current) window.history.replaceState(null, '', next);
}

export function WorkspacePage({ user, theme, onToggleTheme, onLogout }: { user: AuthUser; theme: 'dark' | 'light'; onToggleTheme: () => void; onLogout: () => void }) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectId, setProjectId] = useState(() => readUrlSelection().project || localStorage.getItem('agy-project') || '');
  const [sessionId, setSessionId] = useState(() => readUrlSelection().session);
  const [roots, setRoots] = useState<AllowedRoot[]>([]);
  const [codexProfiles, setCodexProfiles] = useState<ChatCodexProfile[]>();
  const [codex, setCodex] = useState<CodexAccountState>();
  const [defaultModel, setDefaultModel] = useState<DefaultModelPref | null>(() => user.defaultModel ?? null);
  useEffect(() => {
    setDefaultModel(user.defaultModel ?? null);
  }, [user.id, user.defaultModel]);
  const [agyCatalogEntry, setAgyCatalogEntry] = useState<{ projectId?: string; models: AgyModelsState }>();
  const [quotaByProject, setQuotaByProject] = useState<Record<string, AgyQuotaUsage>>({});
  const [status, setStatus] = useState<SystemStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [left, setLeft] = useState(true);
  const [showGit, setShowGit] = useState(() => localStorage.getItem('agy-git-visible') !== 'false');
  const [sidebarWidth, setSidebarWidth] = useState(() => preference('agy-sidebar-width', 302, minSidebarWidth, 560));
  const [widthLimit, setWidthLimit] = useState(maxSidebarWidth);
  const [inspectorWidth, setInspectorWidth] = useState(() => preference('agy-inspector-width', 520, 360, 960));
  const [inspectorWidthLimit, setInspectorWidthLimit] = useState(() => Math.max(460, Math.min(960, Math.round(window.innerWidth * 0.72))));
  const [chatWidth, setChatWidth] = useState(() => preference('agy-chat-width', 400, minChatWidth, 860));
  const [chatWidthLimit, setChatWidthLimit] = useState(maxChatWidth);
  const [historyWidth, setHistoryWidth] = useState(() => preference('agy-history-width', 340, minHistoryWidth, 680));
  const [historyWidthLimit, setHistoryWidthLimit] = useState(maxHistoryWidth);
  const [terminalHeight, setTerminalHeight] = useState(() => preference('agy-terminal-height', 260, minTerminalHeight, 720));
  const [terminalHeightLimit, setTerminalHeightLimit] = useState(maxTerminalHeight);
  const [fileShare, setFileShare] = useState(() => preference('agy-sidebar-split', 52, 25, 75));
  const sidebarStack = useRef<HTMLDivElement>(null);
  const [filesRevision, setFilesRevision] = useState(0);
  const [searchSignal, setSearchSignal] = useState(0);
  const [gitSnapshot, setGitSnapshot] = useState<{ projectId: string; status: GitStatusResult } | null>(null);
  const [skillsRevision, setSkillsRevision] = useState(0);
  const [taskCount, setTaskCount] = useState<number | null>(null);
  const [center, setCenter] = useState<'chat' | 'editor'>('chat');
  const [right, setRight] = useState<RightPane>(null);
  const [projectsOpen, setProjectsOpen] = useState(false);
  const [historyTarget, setHistoryTarget] = useState<HTMLElement | null>(null);
  const [compactView, setCompactView] = useState<View>('chat');
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('users');
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [terminalProject, setTerminalProject] = useState<string | null>(null);
  const lastSessionByProject = useRef(new Map<string, string>());
  const terminalOpenByProject = useRef(new Set<string>());
  const [tabs, setTabs] = useState<OpenTab[]>([]);
  const [searchTarget, setSearchTarget] = useState<(SearchLocation & { path: string }) | null>(null);
  const [imagePreview, setImagePreview] = useState<{ projectId: string; path: string } | null>(null);
  const closeImagePreview = useCallback(() => setImagePreview(null), []);
  const [activeTab, setActiveTab] = useState<string | null>(null);
  const [diff, setDiff] = useState<Diff | null>(null);
  const [savingPath, setSavingPath] = useState<string>();
  const saving = useRef<{ id: string; path: string } | null>(null);
  const [confirmation, setConfirmation] = useState<ConfirmAction | null>(null);
  const confirmTrigger = useRef<HTMLElement | null>(null);
  const activeProject = projects.find(item => item.id === projectId) ?? null;
  useEffect(() => {
    const projectLabel = activeProject
      ? (activeProject.name.trim() || activeProject.root_path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || '')
      : '';
    document.title = projectLabel ? `Chat - ${projectLabel}` : 'AGY Control';
    return () => { document.title = 'AGY Control'; };
  }, [activeProject]);
  const scope = useRef(projectId);
  const admin = user.role === 'admin';
  const inspector = right === 'settings';
  const accountsOpen = right === 'accounts';
  const skillsOpen = right === 'skills';
  const historyOpen = right === 'history' && Boolean(activeProject);
  const servicesOpen = right === 'services' && Boolean(activeProject) && admin;
  const tasksOpen = right === 'tasks' && Boolean(activeProject) && admin;
  const resizableRightOpen = inspector || accountsOpen || skillsOpen || servicesOpen || tasksOpen;
  const chatDocked = center === 'editor' && right === 'chat';
  const activeProjectId = activeProject?.id;
  const agyCatalog = agyCatalogEntry?.projectId === activeProjectId ? agyCatalogEntry?.models : undefined;
  const setAgyCatalog = useCallback((models: AgyModelsState) => {
    setAgyCatalogEntry({ projectId: activeProjectId, models });
  }, [activeProjectId]);
  const activeQuotaUsage = activeProjectId ? quotaByProject[activeProjectId] : undefined;
  const handleQuotaUsage = useCallback((usage: AgyQuotaUsage) => {
    if (!activeProjectId) return;
    setQuotaByProject(prev => ({ ...prev, [activeProjectId]: usage }));
  }, [activeProjectId]);
  const handleAgyRoutingChanged = useCallback(() => {
    setQuotaByProject({});
    setAgyCatalogEntry(undefined);
  }, []);
  const explorerGitStatus = gitSnapshot && gitSnapshot.projectId === activeProjectId ? gitSnapshot.status : null;
  const filesChanged = useCallback(() => setFilesRevision(value => value + 1), []);
function gitStatusEqual(a: GitStatusResult, b: GitStatusResult): boolean {
  if (a.isRepo !== b.isRepo || a.branch !== b.branch || a.ahead !== b.ahead || a.behind !== b.behind || a.files.length !== b.files.length) return false;
  for (let i = 0; i < a.files.length; i++) {
    const x = a.files[i], y = b.files[i];
    if (x.path !== y.path || x.indexStatus !== y.indexStatus || x.workTreeStatus !== y.workTreeStatus || x.staged !== y.staged || x.unstaged !== y.unstaged || x.untracked !== y.untracked) return false;
  }
  return true;
}

  const onGitStatusChange = useCallback((id: string, next: GitStatusResult) => {
    if (scope.current !== id) return;
    setGitSnapshot(prev => (prev && prev.projectId === id && gitStatusEqual(prev.status, next) ? prev : { projectId: id, status: next }));
  }, []);

  // While the source-control pane is open it supplies status updates, including actions.
  // Otherwise poll just the status endpoint (not branches or history) for Explorer.
  useEffect(() => {
    if (showGit || !activeProjectId) return;
    const controller = new AbortController();
    let pending = false;
    const poll = async () => {
      if (pending || document.visibilityState !== 'visible') return;
      pending = true;
      try {
        const res = await api<GitReposResult>(`/api/projects/${activeProjectId}/git/repos`, {
          cache: 'no-store', signal: controller.signal,
        });
        if (!controller.signal.aborted) {
          const files = res.repos.flatMap(repo => {
            const prefix = repo.path ? `${repo.path}/` : '';
            return repo.status.files.map(f => ({ ...f, path: `${prefix}${f.path}` }));
          });
          const firstValid = res.repos.find(r => r.status.isRepo);
          onGitStatusChange(activeProjectId, {
            isRepo: Boolean(firstValid),
            branch: firstValid?.status.branch ?? '',
            ahead: res.repos.reduce((sum, r) => sum + (r.status.ahead || 0), 0),
            behind: res.repos.reduce((sum, r) => sum + (r.status.behind || 0), 0),
            files,
            ...(res.error ? { error: res.error } : {}),
          });
        }
      } catch { /* Status decorations are optional; retry on the next refresh. */ }
      finally { pending = false; }
    };
    void poll();
    const timer = window.setInterval(poll, 5000);
    window.addEventListener('focus', poll);
    document.addEventListener('visibilitychange', poll);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener('focus', poll);
      document.removeEventListener('visibilitychange', poll);
    };
  }, [showGit, activeProjectId, filesRevision, onGitStatusChange]);

  useEffect(() => {
    let active = true;
    const url = activeProjectId ? `/api/agy/models?projectId=${encodeURIComponent(activeProjectId)}` : '/api/agy/models';
    void api<{ models: AgyModelsState | null }>(url, { cache: 'no-store' })
      .then((res) => { if (active && res.models?.options.length) setAgyCatalog(res.models); })
      .catch(() => {});
    return () => { active = false; };
  }, [activeProjectId, setAgyCatalog]);

  useEffect(() => {
    const resize = () => {
      setWidthLimit(maxSidebarWidth());
      setInspectorWidthLimit(Math.max(460, Math.min(960, Math.round(window.innerWidth * 0.72))));
      setChatWidthLimit(maxChatWidth());
      setHistoryWidthLimit(maxHistoryWidth());
      setTerminalHeightLimit(maxTerminalHeight());
    };
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);
  useEffect(() => localStorage.setItem('agy-git-visible', String(showGit)), [showGit]);
  useEffect(() => localStorage.setItem('agy-sidebar-width', String(sidebarWidth)), [sidebarWidth]);
  useEffect(() => localStorage.setItem('agy-inspector-width', String(inspectorWidth)), [inspectorWidth]);
  useEffect(() => localStorage.setItem('agy-chat-width', String(chatWidth)), [chatWidth]);
  useEffect(() => localStorage.setItem('agy-history-width', String(historyWidth)), [historyWidth]);
  useEffect(() => localStorage.setItem('agy-terminal-height', String(terminalHeight)), [terminalHeight]);
  useEffect(() => localStorage.setItem('agy-sidebar-split', String(fileShare)), [fileShare]);

  async function loadProjects() {
    try {
      const { projects: values } = await api<{ projects: Project[] }>('/api/projects');
      setProjects(values);
      setProjectId(prev => {
        if (values.some(item => item.id === prev)) return prev;
        setSessionId('');
        return values[0]?.id ?? '';
      });
    } catch (err) { setError(message(err)); }
    finally { setLoading(false); }
  }

  useEffect(() => {
    let pending: AbortController | undefined;
    function loadProfiles() {
      pending?.abort();
      const controller = new AbortController();
      pending = controller;
      api<{ profiles: ChatCodexProfile[]; canManage: boolean }>('/api/codex/profiles', { cache: 'no-store', signal: controller.signal })
        .then(data => { if (!controller.signal.aborted) setCodexProfiles(data.profiles); })
        .catch(() => { if (!controller.signal.aborted) setCodexProfiles([]); });
    }
    loadProfiles();
    window.addEventListener('codex-profiles-changed', loadProfiles);
    return () => {
      pending?.abort();
      window.removeEventListener('codex-profiles-changed', loadProfiles);
    };
  }, [user.id]);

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
    writeUrlSelection(projectId, sessionId);
  }, [projectId, sessionId]);

  useEffect(() => {
    const onPopState = () => {
      const next = readUrlSelection();
      if (next.project) setProjectId(next.project);
      setSessionId(next.session);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    scope.current = projectId;
    if (projectId) localStorage.setItem('agy-project', projectId);
    setCenter('chat');
    setRight(prev => prev === 'chat' || prev === 'history' || prev === 'services' || prev === 'tasks' ? null : prev);
    setTaskCount(null);
    const shouldOpenTerminal = Boolean(projectId && terminalOpenByProject.current.has(projectId));
    setTerminalOpen(shouldOpenTerminal);
    setTerminalProject(shouldOpenTerminal ? projectId : null);
    setTabs([]); setActiveTab(null); setDiff(null); setSearchTarget(null);
    setImagePreview(null);
    setConfirmation(null);
    saving.current = null; setSavingPath(undefined);
    setCompactView(prev => prev === 'editor' || prev === 'terminal' || prev === 'history' || prev === 'services' || prev === 'tasks' ? 'chat' : prev === 'git' && !projectId ? 'explorer' : prev);
  }, [projectId]);

  useEffect(() => {
    if (!admin || !activeProject?.id) {
      setTaskCount(null);
      return;
    }
    let active = true;
    const poll = () => {
      if (document.visibilityState !== 'visible') return;
      api<{ count: number }>(`/api/projects/${activeProject.id}/tasks`, { cache: 'no-store' })
        .then((res) => { if (active) setTaskCount(res.count); })
        .catch(() => {});
    };
    poll();
    const timer = window.setInterval(poll, 6000);
    window.addEventListener('focus', poll);
    document.addEventListener('visibilitychange', poll);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener('focus', poll);
      document.removeEventListener('visibilitychange', poll);
    };
  }, [admin, activeProject?.id]);

  function requestConfirm(action: ConfirmAction) {
    confirmTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setConfirmation(action);
  }

  function dismissConfirmation() {
    setConfirmation(null);
    confirmTrigger.current?.focus();
    confirmTrigger.current = null;
  }

  const handleSessionChange = useCallback((next: string | null) => {
    const val = next ?? '';
    setSessionId(val);
    const id = scope.current;
    if (id) {
      if (val) lastSessionByProject.current.set(id, val);
      else lastSessionByProject.current.delete(id);
    }
  }, []);
  const handleOpenAccounts = useCallback(() => {
    setRight('accounts');
    setCompactView('accounts');
  }, []);
  const handleOpenSkills = useCallback(() => {
    setRight('skills');
    setCompactView('skills');
  }, []);
  const centerRef = useRef(center);
  centerRef.current = center;
  const openProjects = useCallback(() => {
    setProjectsOpen(prev => !prev);
  }, []);
  const closeProjects = useCallback(() => {
    setProjectsOpen(false);
  }, []);

  useEffect(() => {
    if (!projectsOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setProjectsOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [projectsOpen]);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const mod = event.ctrlKey || event.metaKey;
      if (!mod || event.altKey) return;
      const key = event.key.toLowerCase();
      if (event.shiftKey && key === 'f') {
        if (!activeProject) return;
        event.preventDefault();
        setLeft(true);
        setSearchSignal(v => v + 1);
      } else if (!event.shiftKey && key === 's') {
        event.preventDefault();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeProject]);
  const handleCloseHistory = useCallback(() => {
    setRight(prev => prev === 'history' ? (centerRef.current === 'editor' ? 'chat' : null) : prev);
    setCompactView(prev => prev === 'history' ? 'chat' : prev);
  }, []);
  const handleToggleHistory = useCallback(() => {
    setRight(prev => prev === 'history' ? (centerRef.current === 'editor' ? 'chat' : null) : 'history');
    setCompactView(prev => prev === 'history' ? 'chat' : 'history');
  }, []);

  function toggleGit() {
    setShowGit(value => !value);
    if (showGit) setCompactView(prev => prev === 'git' ? 'explorer' : prev);
  }

  function selectProject(project: Project) {
    if (activeProject && project.id !== activeProject.id) {
      const url = new URL(window.location.href);
      url.searchParams.set('project', project.id);
      url.searchParams.delete('session');
      const opened = window.open(url.toString(), '_blank');
      if (opened) {
        opened.opener = null;
        setProjects(prev => prev.some(item => item.id === project.id) ? prev : [project, ...prev]);
        return;
      }
    }
    const select = () => {
      if (project.id !== projectId && projectId && sessionId) {
        lastSessionByProject.current.set(projectId, sessionId);
      }
      scope.current = project.id;
      setProjects(prev => prev.some(item => item.id === project.id) ? prev : [project, ...prev]);
      if (project.id !== projectId) setSessionId(lastSessionByProject.current.get(project.id) ?? '');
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
    setRight(prev => prev === 'chat' || prev === 'history' ? null : prev);
    setCompactView('chat');
  }

  function openTerminal() {
    if (!activeProject) return;
    terminalOpenByProject.current.add(activeProject.id);
    setTerminalProject(activeProject.id); setTerminalOpen(true); setCompactView('terminal');
  }

  function closeTerminal() {
    if (activeProject) terminalOpenByProject.current.delete(activeProject.id);
    setTerminalOpen(false);
    setCompactView(prev => prev === 'terminal' ? center : prev);
  }

  function closeServices() {
    setRight(center === 'editor' ? 'chat' : null);
    setCompactView(prev => prev === 'services' ? center : prev);
  }

  function toggleServices() {
    if (servicesOpen) closeServices();
    else { setRight('services'); setCompactView('services'); }
  }

  function closeTasks() {
    setRight(center === 'editor' ? 'chat' : null);
    setCompactView(prev => prev === 'tasks' ? center : prev);
  }

  function toggleTasks() {
    if (tasksOpen) closeTasks();
    else { setRight('tasks'); setCompactView('tasks'); }
  }

  function showSettings(tab?: SettingsTab) {
    if (tab) setSettingsTab(tab);
    setRight('settings'); setCompactView('inspector');
  }

  function closeInspector() {
    setRight(center === 'editor' ? 'chat' : null);
    setCompactView(prev => prev === 'inspector' || prev === 'accounts' || prev === 'skills' || prev === 'services' || prev === 'tasks' ? center : prev);
  }

  function toggleAccounts() {
    if (accountsOpen) closeInspector();
    else { setRight('accounts'); setCompactView('accounts'); }
  }

  function toggleSkills() {
    if (skillsOpen) closeInspector();
    else { setRight('skills'); setCompactView('skills'); }
  }

  const moreDialog = useRef<HTMLDialogElement>(null);
  const swipeStart = useRef<number | null>(null);
  useEffect(() => {
    const mobile = window.matchMedia('(max-width: 1000px)');
    const dismiss = () => { if (!mobile.matches) moreDialog.current?.close(); };
    mobile.addEventListener('change', dismiss);
    return () => mobile.removeEventListener('change', dismiss);
  }, []);

  function navigate(view: Exclude<View, 'history'>) {
    switch (view) {
      case 'explorer': setLeft(true); setCompactView('explorer'); break;
      case 'accounts': handleOpenAccounts(); break;
      case 'skills': handleOpenSkills(); break;
      case 'inspector': showSettings(); break;
      case 'tasks':
      case 'services':
        if (admin && activeProject) { setRight(view); setCompactView(view); }
        break;
      case 'git': setLeft(true); setShowGit(true); setCompactView('git'); break;
      case 'chat': openChat(); break;
      case 'editor': openEditor(); break;
      case 'terminal': openTerminal(); break;
    }
  }

  async function openFile(filePath: string, location?: SearchLocation) {
    if (!activeProject) return;
    const id = activeProject.id;
    setError('');
    // Text-search results (e.g. an SVG match) still open at the matching line.
    if (!location && /\.(?:png|jpe?g|ico|svg|gif|webp|avif)$/i.test(filePath)) {
      setImagePreview({ projectId: id, path: filePath });
      return;
    }
    try {
      let path = filePath;
      if (!tabs.some(tab => tab.path === filePath)) {
        const data = await api<{ path: string; content: string }>(`/api/projects/${id}/file?path=${encodeURIComponent(filePath)}`);
        if (scope.current !== id) return;
        setTabs(prev => prev.some(tab => tab.path === data.path) ? prev : [...prev, { path: data.path, name: data.path.split('/').pop() ?? data.path, content: data.content, savedContent: data.content }]);
        path = data.path;
      }
      setActiveTab(path);
      setSearchTarget(location ? { path, ...location } : null);
      setDiff(null); openEditor();
    } catch (err) { if (scope.current === id) setError(message(err)); }
  }

  async function saveFile(path: string) {
    const tab = tabs.find(t => t.path === path);
    if (!activeProject || !tab || tab.content === tab.savedContent || saving.current) return;
    const id = activeProject.id;
    const request = { id, path };
    saving.current = request; setSavingPath(path); setError('');
    try {
      await api(`/api/projects/${id}/file`, { method: 'PUT', body: JSON.stringify({ path, content: tab.content }) });
      if (scope.current === id) {
        setTabs(prev => prev.map(item => item.path === path ? { ...item, savedContent: tab.content } : item));
        filesChanged();
      }
    } catch (err) { if (scope.current === id) setError(message(err)); }
    finally { if (saving.current === request) { saving.current = null; setSavingPath(undefined); } }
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
        <button type="button" className="ui-button ide-desktop" title={left ? 'Collapse left panel' : 'Open left panel'} aria-label={left ? 'Collapse left panel' : 'Open left panel'} aria-pressed={Boolean(left)} onClick={() => setLeft(prev => !prev)}>{left ? <PanelLeftClose size={17} /> : <PanelLeftOpen size={17} />}</button>
        <div className="work-brand" aria-hidden="true"><span><Bot size={17} /></span></div>
        <ChevronRight className="ide-crumb ide-desktop" size={14} />
        <button type="button" className="ui-button work-project" onClick={openProjects} aria-label="Browse projects" aria-expanded={projectsOpen} aria-controls={projectsOpen ? 'project-picker' : undefined}><FolderOpen size={15} /><span>{activeProject?.name ?? 'Projects'}</span></button>
      </div>
      <nav className="ide-main-nav ide-desktop" aria-label="Main workspace">
        <button type="button" className="ui-button" aria-pressed={center === 'chat'} onClick={openChat}><Bot size={16} /> Chat</button>
        <button type="button" className="ui-button" aria-pressed={center === 'editor'} disabled={!activeProject} onClick={openEditor}><FileCode2 size={16} /> Editor</button>
      </nav>
      <div className="work-actions">
        {status && admin && !status.agy.available && <button type="button" className="ui-button cli-status" onClick={() => showSettings('server')} title="Server readiness"><span className="indicator" />AGY CLI unavailable</button>}
        {(admin || user.permissions?.ssh) && (
          <a href="/ssh" target="_blank" rel="noopener noreferrer" className="ui-button" aria-label="Open SSH Manager in new tab" title="SSH Manager (new tab)"><Server size={17} /></a>
        )}
        {(admin || user.permissions?.db) && (
          <a href="/db" target="_blank" rel="noopener noreferrer" className="ui-button" aria-label="Open Database Manager in new tab" title="Database Manager (new tab)"><Database size={17} /></a>
        )}
        {(admin || user.permissions?.rest) && (
          <a href="/rest" target="_blank" rel="noopener noreferrer" className="ui-button" aria-label="Open API Client in new tab" title="API Client (new tab)"><Send size={17} /></a>
        )}
        <button type="button" className="ui-button ide-desktop" aria-label="Toggle chat sidebar" title="Toggle chat sidebar" aria-pressed={chatDocked} disabled={!activeProject || center !== 'editor'} onClick={() => setRight(prev => prev === 'chat' ? null : 'chat')}><PanelRight size={17} /></button>
        <button type="button" className="ui-button ide-desktop" aria-label="Workspace settings" title="Workspace settings" aria-pressed={right === 'settings'} onClick={() => showSettings()}><Settings size={17} /></button>
        <button type="button" className="ui-button theme-button" aria-label="Toggle theme" title="Toggle theme" onClick={onToggleTheme}>{theme === 'dark' ? <Sun size={17} /> : <Moon size={17} />}</button>
        <button type="button" className="ui-button" aria-label={`Sign out ${user.username}`} title="Sign out" onClick={onLogout}><LogOut size={17} /></button>
      </div>
    </header>
    {error && <div className="work-error" role="alert">{error}<button type="button" className="ui-button" aria-label="Dismiss error" onClick={() => setError('')}><X size={15} /></button></div>}
    <div className="work-body">
      <aside id="workspace-sidebar" className="ide-left workspace-sidebar" data-open={left} aria-label="Workspace sidebar" style={{ '--sidebar-width': `${Math.min(sidebarWidth, widthLimit)}px` } as CSSProperties}>
        <div className="workspace-sidebar-stack" ref={sidebarStack} data-git={showGit && Boolean(activeProject)} style={{ '--explorer-share': `${fileShare}fr`, '--git-share': `${100 - fileShare}fr` } as CSSProperties}>
          <section id="workspace-explorer" className="workspace-sidebar-pane workspace-files-pane" aria-label="Explorer">
            <header className="ide-pane-bar">
              <strong>Explorer</strong>
              <div className="ide-pane-actions">
                {activeProject && <button className="ui-button" type="button" aria-label={showGit ? 'Hide source control' : 'Show source control'} title={showGit ? 'Hide source control' : 'Show source control'} aria-pressed={showGit} onClick={toggleGit}><GitBranch size={15} /></button>}
                <button type="button" className="ui-button ide-desktop" aria-label="Collapse left panel" title="Collapse left panel" onClick={() => setLeft(false)}><PanelLeftClose size={15} /></button>
              </div>
            </header>
            <ProjectSidebar activeProject={activeProject} onOpenFile={(path, location) => void openFile(path, location)} activeFilePath={diff ? diff.path : activeTab} refreshTrigger={filesRevision} searchSignal={searchSignal} gitStatus={explorerGitStatus} onFilesChanged={filesChanged} requestConfirm={requestConfirm} />
          </section>
          {showGit && activeProject && <>
            <SidebarSplitter axis="y" controls="workspace-explorer" label="Resize Explorer and Git panes" min={25} max={75} step={5} value={fileShare} scale={() => 100 / Math.max(1, (sidebarStack.current?.clientHeight ?? 0) - 7)} onChange={setFileShare} />
            <section className="workspace-sidebar-pane workspace-git-pane" aria-label="Source control">
              <header className="ide-pane-bar"><strong>Source Control</strong><button type="button" className="ui-button" aria-label="Hide source control" title="Hide source control" onClick={toggleGit}><ChevronDown size={15} /></button></header>
              <div className="ide-fill"><Suspense fallback={<p className="work-loading">Loading source control…</p>}><GitPanel key={activeProject.id} project={activeProject} refreshTrigger={filesRevision} onStatusChange={onGitStatusChange} requestConfirm={requestConfirm} onOpenDiff={(path, original, modified, context) => { setDiff({ path, original, modified, context }); setCenter('editor'); setCompactView('editor'); }} /></Suspense></div>
            </section>
          </>}
        </div>
      </aside>
      {left && <SidebarSplitter axis="x" controls="workspace-sidebar" label="Resize workspace sidebar" min={minSidebarWidth} max={widthLimit} step={16} value={Math.min(sidebarWidth, widthLimit)} onChange={setSidebarWidth} />}
      <main
        className="ide-workbench"
        data-center={center}
        data-right={Boolean(resizableRightOpen || chatDocked || historyOpen || servicesOpen || tasksOpen)}
        data-inspector={resizableRightOpen}
        data-chat-docked={chatDocked}
        data-history={historyOpen}
        data-terminal={terminalOpen}
        style={
          resizableRightOpen
            ? ({ '--inspector-width': `${clamp(inspectorWidth, 360, inspectorWidthLimit)}px` } as CSSProperties)
            : historyOpen
              ? ({ '--history-width': `${clamp(historyWidth, minHistoryWidth, historyWidthLimit)}px` } as CSSProperties)
              : chatDocked
                ? ({ '--chat-width': `${clamp(chatWidth, minChatWidth, chatWidthLimit)}px` } as CSSProperties)
                : undefined
        }
      >
        {chatDocked && (
          <SidebarSplitter
            axis="x"
            className="ide-chat-splitter"
            controls="workspace-chat"
            label="Resize chat sidebar"
            min={minChatWidth}
            max={chatWidthLimit}
            step={24}
            scale={-1}
            value={clamp(chatWidth, minChatWidth, chatWidthLimit)}
            onChange={setChatWidth}
          />
        )}
        <div id="workspace-chat" className="ide-chat" data-docked={chatDocked} data-open={center === 'chat' || chatDocked}>
          {activeProject ? <AgyChatPanel key={JSON.stringify([user.id, activeProject.id])} project={activeProject} allowOrchestration={admin || user.permissions?.chat === true} requestConfirm={requestConfirm} onOpenProjects={openProjects} codexProfiles={codexProfiles} onOpenAccounts={admin ? handleOpenAccounts : undefined} canViewQuota={admin} isAdmin={admin} currentUserId={user.id} quotaUsage={activeQuotaUsage} onQuotaUsage={handleQuotaUsage} initialSessionId={sessionId} onSessionChange={handleSessionChange} historyOpen={historyOpen} historyTarget={historyTarget} onToggleHistory={handleToggleHistory} onCloseHistory={handleCloseHistory} onFilesChanged={filesChanged} skillsRevision={skillsRevision} onOpenSkills={handleOpenSkills} defaultModel={defaultModel} sharedAgyCatalog={agyCatalog} onAgyCatalogChange={setAgyCatalog} onOpenFile={(path, location) => void openFile(path, location)} onOpenDiff={(path, original, modified, context) => { setDiff({ path, original, modified, context }); setCenter('editor'); setCompactView('editor'); }} /> : <div className="work-empty"><span className="chat-mark"><FolderOpen size={25} /></span><h1>{loading ? 'Loading workspace…' : 'Open a project to get started'}</h1><p>Open an existing folder on this server to browse files, use Git, or start a chat.</p><button className="work-primary" type="button" onClick={openProjects}><FolderOpen size={16} /> Browse projects</button></div>}
        </div>
        {activeProject && <section className="ide-editor" aria-label="Editor" data-open={center === 'editor'}>
          {center === 'editor' && <Suspense fallback={<p className="work-loading">Loading editor…</p>}><EditorPanel projectId={activeProject.id} theme={theme} tabs={tabs} activeTabPath={activeTab} diffView={diff} savingPath={savingPath} searchTarget={searchTarget} onSearchTargetRevealed={setSearchTarget} onCloseDiff={() => setDiff(null)} onSelectTab={p => { setDiff(null); setActiveTab(p); }} onCloseTab={closeFile} onChangeContent={(path, content) => setTabs(prev => prev.map(tab => tab.path === path ? { ...tab, content } : tab))} onSaveTab={saveFile} /></Suspense>}
        </section>}
        {historyOpen && <>
          <SidebarSplitter
            axis="x"
            className="ide-history-splitter"
            controls="conversation-history"
            label="Resize history panel"
            min={minHistoryWidth}
            max={historyWidthLimit}
            step={24}
            scale={-1}
            value={clamp(historyWidth, minHistoryWidth, historyWidthLimit)}
            onChange={setHistoryWidth}
          />
          <aside id="conversation-history" className="ide-right ide-history" aria-label="Conversation history" ref={setHistoryTarget} />
        </>}
        {resizableRightOpen && <>
          <SidebarSplitter
            axis="x"
            className="ide-inspector-splitter"
            controls="workspace-inspector"
            label={`Resize ${accountsOpen ? 'accounts' : skillsOpen ? 'skills' : servicesOpen ? 'services' : tasksOpen ? 'background tasks' : 'settings'} panel`}
            min={360}
            max={inspectorWidthLimit}
            step={24}
            scale={-1}
            value={clamp(inspectorWidth, 360, inspectorWidthLimit)}
            onChange={setInspectorWidth}
          />
          <aside id="workspace-inspector" className="ide-right ide-inspector-pane" aria-label={accountsOpen ? 'Accounts' : skillsOpen ? 'Skills' : servicesOpen ? 'Project services' : tasksOpen ? 'Background tasks' : 'Workspace inspector'}>
            <header className="ide-pane-bar ide-inspector-bar">
              <strong>{accountsOpen ? 'Accounts' : skillsOpen ? 'Skills' : servicesOpen ? 'Services' : tasksOpen ? 'Background tasks' : 'Settings'}</strong>
              <button type="button" className="ui-button" aria-label={`Close ${accountsOpen ? 'accounts' : skillsOpen ? 'skills' : servicesOpen ? 'services' : tasksOpen ? 'background tasks' : 'inspector'}`} onClick={closeInspector}><X size={16} /></button>
            </header>
            <div className="ide-fill ide-inspector-content">
              <Suspense fallback={<p className="work-loading">Loading settings…</p>}>
              {accountsOpen ? (
                <AccountsPanel
                  isAdmin={admin}
                  projects={projects}
                  projectId={activeProjectId ?? undefined}
                  codexProfileId={(codexProfiles?.find(p => p.isDefault && p.connected) ?? codexProfiles?.find(p => p.connected))?.id}
                  codexConnected={codex?.connected ?? false}
                  agyCatalog={agyCatalog}
                  defaultModel={defaultModel}
                  onDefaultModelChange={setDefaultModel}
                  onCodexChange={setCodex}
                  onAgyRoutingChanged={handleAgyRoutingChanged}
                />
              ) : skillsOpen ? (
                <div className="ide-settings-content settings-stack">
                  <SkillsSettings projectId={activeProjectId ?? undefined} isAdmin={admin} onChanged={() => setSkillsRevision(v => v + 1)} />
                </div>
              ) : servicesOpen && activeProject ? (
                <ProjectServicesPanel project={activeProject} />
              ) : tasksOpen && activeProject ? (
                <ProjectTasksPanel project={activeProject} onCountChange={setTaskCount} />
              ) : (
                <WorkspaceSettings key={settingsTab} user={user} roots={roots} projects={projects} initialTab={settingsTab} onOpenAccounts={handleOpenAccounts} />
              )}
              </Suspense>
            </div>
          </aside>
        </>}
        {activeProject && terminalProject === activeProject.id && (
          <section
            id="workspace-terminal"
            className="ide-bottom"
            data-open={terminalOpen}
            aria-label="Terminal dock"
            style={{ '--terminal-height': `${clamp(terminalHeight, minTerminalHeight, terminalHeightLimit)}px` } as CSSProperties}
          >
            <SidebarSplitter
              axis="y"
              className="ide-terminal-splitter"
              controls="workspace-terminal"
              label="Resize terminal dock"
              min={minTerminalHeight}
              max={terminalHeightLimit}
              step={20}
              scale={-1}
              value={clamp(terminalHeight, minTerminalHeight, terminalHeightLimit)}
              onChange={setTerminalHeight}
            />
            <div className="ide-fill"><Suspense fallback={<p className="work-loading">Loading terminal…</p>}><TerminalDrawer key={activeProject.id} project={activeProject} theme={theme} onClose={closeTerminal} /></Suspense></div>
          </section>
        )}
      </main>
    </div>
    {projectsOpen && (
      <div className="projects-popover-backdrop" onClick={(e) => { if (e.target === e.currentTarget) closeProjects(); }}>
        <aside
          id="project-picker"
          className="projects-popover"
          role="dialog"
          aria-label="Projects"
          style={{ '--projects-popover-left': `${left ? Math.min(sidebarWidth, widthLimit) + 10 : 12}px`, '--projects-popover-top': left ? '88px' : '56px' } as CSSProperties}
        >
          <header className="ide-pane-bar"><strong>Projects</strong><button type="button" className="ui-button" aria-label="Close projects panel" onClick={closeProjects}><X size={16} /></button></header>
          <div className="projects-popover-body">
            <ProjectPickerPanel projects={projects} activeProject={activeProject} isAdmin={admin} onSelectProject={selectProject} onProjectsChanged={loadProjects} onClose={closeProjects} requestConfirm={requestConfirm} />
          </div>
        </aside>
      </div>
    )}
    {imagePreview && imagePreview.projectId === activeProjectId && (
      <FilePreviewModal projectId={imagePreview.projectId} filePath={imagePreview.path} scope="project" onClose={closeImagePreview} />
    )}
    {confirmation && <WorkspaceConfirm action={confirmation} onCancel={dismissConfirmation} onConfirm={() => { const action = confirmation; dismissConfirmation(); action.run(); }} />}
    <footer className="ide-status ide-desktop" aria-label="Workspace status">
      <span><FolderOpen size={12} /> {activeProject?.name ?? 'No open project'}</span>
      {tabs.some(tab => tab.content !== tab.savedContent) && <span className="ide-unsaved">Unsaved changes</span>}
      <div className="ide-status-actions">
        <button className="ui-button" type="button" aria-pressed={accountsOpen} title="Manage accounts and default model" onClick={toggleAccounts}><UserRound size={13} /> Accounts</button>
        <button className="ui-button" type="button" aria-pressed={skillsOpen} title="Manage and sync skills" onClick={toggleSkills}><Sparkles size={13} /> Skills</button>
        {admin && <button className="ui-button" type="button" disabled={!activeProject} aria-pressed={tasksOpen} title="View background tasks for this project" onClick={toggleTasks}><Activity size={13} /> Tasks{taskCount !== null ? ` (${taskCount})` : ''}</button>}
        {admin && <button className="ui-button" type="button" disabled={!activeProject} aria-pressed={servicesOpen} title="Inspect Nginx, Supervisor, and Systemd configs for this project" onClick={toggleServices}><Server size={13} /> Services</button>}
        <button className="ui-button" type="button" disabled={!activeProject} aria-pressed={terminalOpen} title={terminalOpen ? 'Hide terminal' : 'Show terminal'} onClick={() => terminalOpen ? closeTerminal() : openTerminal()}><Terminal size={13} /> Terminal</button>
      </div>
    </footer>
    <nav className="ide-compact-nav" aria-label="Workspace views">
      {compactViews.map(({ id, label, Icon }) => <button key={id} type="button" className="ui-button" aria-pressed={compactView === id} disabled={!activeProject && id !== 'explorer' && id !== 'chat'} onClick={() => navigate(id)}><Icon size={16} /><span>{label}</span></button>)}
      <button type="button" className="ui-button ide-more-trigger" aria-haspopup="dialog" aria-controls="workspace-more"
        aria-pressed={moreViews.some(item => item.id === compactView)} onClick={() => moreDialog.current?.showModal()}>
        <Ellipsis size={16} /><span>More</span>
        {admin && activeProject && !!taskCount && <i aria-hidden="true" />}
      </button>
    </nav>
    <dialog ref={moreDialog} id="workspace-more" className="ide-more-sheet" aria-labelledby="workspace-more-title"
      onClick={e => { if (e.target === e.currentTarget) e.currentTarget.close(); }}
      onTouchStart={e => { swipeStart.current = e.currentTarget.scrollTop <= 0 ? e.touches[0].clientY : null; }}
      onTouchEnd={e => {
        if (swipeStart.current !== null && e.changedTouches[0].clientY - swipeStart.current > 64) e.currentTarget.close();
        swipeStart.current = null;
      }}>
      <div className="ide-more-content">
        <header><strong id="workspace-more-title">Workspace</strong>
          <button type="button" className="ui-button" aria-label="Close menu" onClick={() => moreDialog.current?.close()}><X size={18} /></button>
        </header>
        <div className="ide-more-grid" data-admin={admin}>
          {moreViews.map(({ id, label, Icon }) => {
            const restricted = id === 'tasks' || id === 'services';
            if (restricted && !admin) return null;
            return <button key={id} type="button" className="ui-button" aria-pressed={compactView === id}
              disabled={!activeProject && (restricted || id === 'git')}
              onClick={() => { moreDialog.current?.close(); navigate(id); }}>
              <Icon size={20} />{label}
              {id === 'tasks' && activeProject && taskCount !== null && <small>{taskCount}</small>}
            </button>;
          })}
        </div>
      </div>
    </dialog>
  </div>;
}

function message(err: unknown) { return err instanceof Error ? err.message : 'Something went wrong.'; }
