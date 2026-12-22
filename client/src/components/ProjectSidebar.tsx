import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  File,
  FilePlus,
  Folder,
  FolderOpen,
  FolderPlus,
  Plus,
  Search,
  Trash2,
} from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { gitDecorations } from '../lib/git-decorations';
import { ProjectImport } from './ProjectImport';
import { ProjectSearch, type SearchTree } from './ProjectSearch';
import { searchHighlightParts } from '../lib/project-search-tree';
import type { RequestConfirm } from './WorkspaceConfirm';
import type { FileEntry, GitStatusResult, Project, SearchLocation } from '../lib/types';

interface ProjectSidebarProps {
  projectsRequest: number;
  projects: Project[];
  activeProject: Project | null;
  onSelectProject: (project: Project) => void;
  onProjectsChanged: () => void;
  onOpenFile: (filePath: string, location?: SearchLocation) => void;
  activeFilePath: string | null;
  refreshTrigger?: number;
  gitStatus: GitStatusResult | null;
  onFilesChanged: () => void;
  requestConfirm: RequestConfirm;
}

function entriesEqual(a: FileEntry[] | undefined, b: FileEntry[]): boolean {
  if (!a || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i].path !== b[i].path || a[i].name !== b[i].name || a[i].isDir !== b[i].isDir || a[i].size !== b[i].size) {
      return false;
    }
  }
  return true;
}

function Highlight({ text, query, start }: { text: string; query: string; start?: number }) {
  return searchHighlightParts(text, query, start).map((part, index) => part.match
    ? <mark key={index} className="explorer-search-highlight">{part.text}</mark>
    : part.text);
}

export function ProjectSidebar({
  projectsRequest,
  projects,
  activeProject,
  onSelectProject,
  onProjectsChanged,
  onOpenFile,
  activeFilePath,
  refreshTrigger = 0,
  gitStatus,
  onFilesChanged,
  requestConfirm,
}: ProjectSidebarProps) {
  const decorations = useMemo(() => gitStatus?.isRepo ? gitDecorations(gitStatus.files) : null, [gitStatus]);
  const [projectsOpen, setProjectsOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const searchToggle = useRef<HTMLButtonElement>(null);

  function closeSearch() {
    setSearchOpen(false);
    searchToggle.current?.focus();
  }
  const [query, setQuery] = useState('');
  const [treeCache, setTreeCache] = useState<Record<string, FileEntry[]>>({});
  const [expandedDirs, setExpandedDirs] = useState<Record<string, boolean>>({});
  const [showHidden, setShowHidden] = useState(false);
  const [treeError, setTreeError] = useState('');
  const [actionError, setActionError] = useState('');
  const [creation, setCreation] = useState<'file' | 'dir' | null>(null);
  const [entryPath, setEntryPath] = useState('');
  const [creating, setCreating] = useState(false);
  const activeProjectId = useRef(activeProject?.id);
  activeProjectId.current = activeProject?.id;
  const expandedDirsRef = useRef(expandedDirs);
  expandedDirsRef.current = expandedDirs;
  const showHiddenRef = useRef(showHidden);
  showHiddenRef.current = showHidden;
  const refreshingRef = useRef(false);

  const [addMode, setAddMode] = useState<'open' | 'new' | null>(null);

  useEffect(() => { if (projectsRequest) setProjectsOpen(true); }, [projectsRequest]);

  const loadDir = useCallback(async (dirPath: string, silent = false) => {
    const id = activeProjectId.current;
    if (!id) return;
    const includeHidden = showHiddenRef.current;
    if (!silent) setTreeError('');
    try {
      const res = await api<{ entries: FileEntry[] }>(
        `/api/projects/${id}/tree?path=${encodeURIComponent(dirPath)}&showHidden=${includeHidden ? 'true' : 'false'}`,
        { cache: 'no-store' },
      );
      if (activeProjectId.current !== id || showHiddenRef.current !== includeHidden) return;
      setTreeCache((prev) => (entriesEqual(prev[dirPath], res.entries) ? prev : { ...prev, [dirPath]: res.entries }));
    } catch (err) {
      if (activeProjectId.current !== id || showHiddenRef.current !== includeHidden) return;
      if (silent && dirPath && err instanceof ApiError && err.status === 404) {
        setExpandedDirs((prev) => {
          if (!prev[dirPath]) return prev;
          const next = { ...prev };
          delete next[dirPath];
          return next;
        });
        setTreeCache((prev) => {
          if (!(dirPath in prev)) return prev;
          const next = { ...prev };
          delete next[dirPath];
          return next;
        });
        return;
      }
      if (!silent) setTreeError(err instanceof ApiError ? err.message : 'Failed to load files');
    }
  }, []);

  const refreshExpanded = useCallback(async (silent = false, force = false) => {
    if (!activeProjectId.current || (refreshingRef.current && !force)) return;
    refreshingRef.current = true;
    try {
      const dirs = ['', ...Object.keys(expandedDirsRef.current).filter((path) => expandedDirsRef.current[path])];
      await Promise.all(dirs.map((dir) => loadDir(dir, silent)));
    } finally {
      refreshingRef.current = false;
    }
  }, [loadDir]);

  function toggleShowHidden() {
    const next = !showHiddenRef.current;
    showHiddenRef.current = next;
    setShowHidden(next);
    void refreshExpanded(false, true);
  }

  useEffect(() => {
    setCreation(null);
    setCreating(false);
    setActionError('');
    setTreeError('');
    setTreeCache({});
    setExpandedDirs({});
    if (activeProject) void loadDir('');
  }, [activeProject?.id, loadDir]);

  useEffect(() => {
    if (!activeProject || !refreshTrigger) return;
    void refreshExpanded(true);
  }, [activeProject?.id, refreshTrigger, refreshExpanded]);

  useEffect(() => {
    if (!activeProject) return;
    const poll = () => {
      if (document.visibilityState === 'visible') void refreshExpanded(true);
    };
    const timer = window.setInterval(poll, 4000);
    window.addEventListener('focus', poll);
    document.addEventListener('visibilitychange', poll);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', poll);
      document.removeEventListener('visibilitychange', poll);
    };
  }, [activeProject?.id, refreshExpanded]);

  async function toggleDir(dirPath: string) {
    const next = !expandedDirs[dirPath];
    setExpandedDirs((prev) => ({ ...prev, [dirPath]: next }));
    if (next) {
      await loadDir(dirPath);
    }
  }

  function showCreation(type: 'file' | 'dir') {
    setActionError('');
    setEntryPath('');
    setCreation(type);
  }

  async function handleCreateEntry(event: FormEvent) {
    event.preventDefault();
    const relPath = entryPath.trim();
    if (!activeProject || !creation || !relPath || creating) return;
    const id = activeProject.id;
    setActionError('');
    setCreating(true);
    try {
      await api(`/api/projects/${id}/file`, { method: 'POST', body: JSON.stringify({ path: relPath, type: creation }) });
      if (activeProjectId.current !== id) return;
      setCreation(null);
      onFilesChanged();
      await loadDir(relPath.includes('/') ? relPath.slice(0, relPath.lastIndexOf('/')) : '');
      if (activeProjectId.current === id && creation === 'file') onOpenFile(relPath);
    } catch (err) {
      if (activeProjectId.current === id) setActionError(err instanceof ApiError ? err.message : 'Failed to create');
    } finally { if (activeProjectId.current === id) setCreating(false); }
  }

  async function handleDeleteEntry(entry: FileEntry) {
    if (!activeProject) return;
    const id = activeProject.id;
    setActionError('');
    try {
      await api(`/api/projects/${id}/file?path=${encodeURIComponent(entry.path)}`, { method: 'DELETE' });
      if (activeProjectId.current !== id) return;
      onFilesChanged();
      await loadDir(entry.path.includes('/') ? entry.path.slice(0, entry.path.lastIndexOf('/')) : '');
    } catch (err) { if (activeProjectId.current === id) setActionError(err instanceof ApiError ? err.message : 'Failed to delete'); }
  }

  async function handleDeleteProject(proj: Project) {
    setActionError('');
    try {
      await api(`/api/projects/${proj.id}`, { method: 'DELETE' });
      onProjectsChanged();
    } catch (err) { setActionError(err instanceof ApiError ? err.message : 'Failed to remove project'); }
  }

  function renderTree(dirPath: string, depth: number, filter?: SearchTree) {
    const entries = (filter ? filter.children.get(dirPath) : treeCache[dirPath]) ?? [];
    return entries.map((entry) => {
      const canExpand = entry.isDir && (!filter || filter.children.has(entry.path));
      const isExpanded = canExpand && (filter ? !filter.collapsed.has(entry.path) : Boolean(expandedDirs[entry.path]));
      const matches = filter?.matches.get(entry.path);
      const isSelected = activeFilePath === entry.path;
      const decoration = (entry.isDir ? decorations?.folders : decorations?.files)?.get(entry.path);
      return (
        <div key={entry.path}>
          <div
            className="explorer-node workspace-row group"
            data-git={decoration?.kind}
            data-selected={isSelected || undefined}
            data-search-match={filter?.matchedPaths.has(entry.path) || undefined}
            style={{ paddingInlineStart: `${Math.min(10 + depth * 14, 132)}px` }}
          >
            <button type="button" className="explorer-node-open workspace-row-main flex flex-1 items-center gap-1.5 min-w-0 text-left cursor-pointer" aria-expanded={canExpand ? isExpanded : undefined} aria-current={isSelected || undefined} title={decoration ? `${entry.path} — ${decoration.label}` : entry.path}
              aria-label={decoration ? `${entry.name}, ${decoration.label}` : undefined} disabled={entry.isDir && !canExpand} onClick={() => {
              if (entry.isDir) {
                if (filter) filter.toggleFolder(entry.path);
                else void toggleDir(entry.path);
              } else onOpenFile(entry.path, matches?.[0]);
            }}>
              {entry.isDir ? (
                <>
                  {canExpand ? (isExpanded ? <ChevronDown size={13} className="shrink-0" /> : <ChevronRight size={13} className="shrink-0" />) : <span className="w-[13px] shrink-0" />}
                  {isExpanded ? (
                    <FolderOpen size={13} className="explorer-node-icon explorer-folder-icon shrink-0" />
                  ) : (
                    <Folder size={13} className="explorer-node-icon explorer-folder-icon shrink-0" />
                  )}
                </>
              ) : (
                <>
                  <span className="w-[13px] shrink-0" />
                  <File size={13} className="explorer-node-icon shrink-0" />
                </>
              )}
              <span className="explorer-node-name truncate">{filter?.mode === 'files' ? <Highlight text={entry.path} query={filter.query} start={entry.path.length - entry.name.length} /> : entry.name}</span>
              {decoration && <span className="explorer-git-badge" aria-hidden="true">{decoration.badge}</span>}
            </button>
            {!filter && <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                requestConfirm({ message: `Delete ${entry.path} from disk?`, label: 'Delete', run: () => void handleDeleteEntry(entry) });
              }}
              className="file-delete-action workspace-row-action"
              data-danger
              aria-label={`Delete ${entry.name}`} title="Delete"
            >
              <Trash2 size={12} />
            </button>}
          </div>
          {isExpanded && renderTree(entry.path, depth + 1, filter)}
          {filter && matches && <ul className="explorer-search-lines" aria-label={`Matches in ${entry.name}`} style={{ paddingInlineStart: `${Math.min(30 + depth * 14, 152)}px` }}>
            {matches.map(match => <li key={`${match.line}:${match.column}`}>
              <button type="button" className="explorer-search-line workspace-row" title={`${entry.path}:${match.line}:${match.column}`} onClick={() => onOpenFile(entry.path, match)}>
                <span className="explorer-search-line-number">{match.line}:{match.column}</span>
                <code><Highlight text={match.preview} query={filter.query} /></code>
              </button>
            </li>)}
          </ul>}
        </div>
      );
    });
  }

  function renderExplorer(filter?: SearchTree) {
    return <>
      {!filter && <>
        {treeError && <p className="ide-inline-error" role="alert">{treeError}</p>}
        {!treeCache[''] && !treeError && <p className="explorer-empty" role="status">Loading files…</p>}
        {treeCache['']?.length === 0 && <p className="explorer-empty">This folder is empty.</p>}
      </>}
      {renderTree('', 0, filter)}
    </>;
  }

  const matching = projects.filter(project => `${project.name} ${project.root_path}`.toLowerCase().includes(query.trim().toLowerCase()));
  return <section className="project-sidebar explorer-sidebar" aria-label="Projects and files">
    <div className="explorer-context">
      <button type="button" className="explorer-switch" aria-label="Browse projects" aria-expanded={projectsOpen} onClick={() => { setProjectsOpen(value => !value); setQuery(''); }}>
        <span className="explorer-project-icon"><FolderOpen size={16} /></span><span className="explorer-context-text"><small>Project</small><strong>{activeProject?.name ?? 'Choose a project'}</strong></span><ChevronDown size={14} />
      </button>
      {activeProject && <p className="explorer-root" title={activeProject.root_path}>{activeProject.root_path}</p>}
    </div>
    <div className="explorer-body">
      {actionError && <p className="ide-inline-error" role="alert">{actionError}</p>}
      {(projectsOpen || !activeProject) && <section className="explorer-projects" aria-label="Project picker">
        {addMode ? <ProjectImport mode={addMode} onCancel={() => setAddMode(null)} onAdded={project => {
          setAddMode(null); setProjectsOpen(false); setQuery(''); onSelectProject(project); onProjectsChanged();
        }} /> : <>
          <button type="button" className="explorer-add" onClick={() => setAddMode('new')}><Plus size={16} /> New project</button>
          <button type="button" className="explorer-add" onClick={() => setAddMode('open')}><FolderOpen size={16} /> Open a folder</button>
          {projects.length > 4 && <label className="explorer-field"><span className="sr-only">Search projects</span><input type="search" placeholder="Search projects…" value={query} onChange={event => setQuery(event.target.value)} /></label>}
          <p className="explorer-label">Your projects</p>
          {!matching.length && <p className="explorer-empty">{projects.length ? 'No matching projects.' : 'Open an existing folder on this server to get started.'}</p>}
          {matching.map(project => <div className="explorer-project-row workspace-row" key={project.id} data-selected={activeProject?.id === project.id || undefined}>
            <button type="button" className="explorer-project-entry workspace-row-main" aria-current={activeProject?.id === project.id || undefined} title={project.root_path} onClick={() => { setProjectsOpen(false); setQuery(''); onSelectProject(project); }}><Folder size={15} /><span><strong>{project.name}</strong><small>{project.root_path}</small></span></button>
            <button className="workspace-row-action" data-danger type="button" aria-label={`Remove ${project.name} from workspace`} title="Remove from workspace" onClick={() => requestConfirm({ message: `Remove ${project.name} from the workspace? Files on disk will be kept.`, label: 'Remove project', run: () => void handleDeleteProject(project) })}><Trash2 size={13} /></button>
          </div>)}
        </>}
      </section>}
      {activeProject && !((projectsOpen || !activeProject) && addMode) && <section className="explorer-files" aria-label="Project files">
        <header className="explorer-files-bar"><strong className="explorer-label">{searchOpen ? 'Project Search' : 'Files'}</strong><div>
          <button ref={searchToggle} className="ui-button" type="button" aria-label={searchOpen ? 'Close project search' : 'Search project'} title={searchOpen ? 'Close project search' : 'Search project'} aria-pressed={searchOpen} onClick={() => setSearchOpen(value => !value)}><Search size={15} /></button>
          {!searchOpen && <>
          <button className="ui-button" type="button" aria-label="New file" title="New file" disabled={creating} onClick={() => showCreation('file')}><FilePlus size={15} /></button>
          <button className="ui-button" type="button" aria-label="New folder" title="New folder" disabled={creating} onClick={() => showCreation('dir')}><FolderPlus size={15} /></button></>}
          <button className="ui-button" type="button" aria-label={showHidden ? 'Hide hidden files' : 'Show hidden files'} title={showHidden ? 'Hide hidden files' : 'Show hidden files'} aria-pressed={showHidden} onClick={toggleShowHidden}>{showHidden ? <Eye size={15} /> : <EyeOff size={15} />}</button>
        </div></header>
        {searchOpen ? <ProjectSearch key={activeProject.id} projectId={activeProject.id} showHidden={showHidden} renderTree={renderExplorer} onClose={closeSearch} /> : <>
        {creation && <form className="ide-create-entry" onSubmit={handleCreateEntry} onKeyDown={event => { if (event.key === 'Escape' && !creating) setCreation(null); }}>
          <label htmlFor="new-project-entry">New {creation === 'file' ? 'file' : 'folder'}</label>
          <input id="new-project-entry" key={creation} autoFocus value={entryPath} onChange={event => setEntryPath(event.target.value)} placeholder="Path relative to project" required maxLength={1024} disabled={creating} />
          <div><button className="ui-button" type="button" disabled={creating} onClick={() => setCreation(null)}>Cancel</button><button className="ui-button" type="submit" disabled={!entryPath.trim() || creating}>{creating ? 'Creating…' : 'Create'}</button></div>
        </form>}
        {renderExplorer()}
        </>}
      </section>}
    </div>
  </section>;
}
