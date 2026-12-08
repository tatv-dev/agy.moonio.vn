import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  ChevronDown,
  ChevronRight,
  File,
  FilePlus,
  Folder,
  FolderOpen,
  FolderPlus,
  Plus,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { ProjectImport } from './ProjectImport';
import type { RequestConfirm } from './WorkspaceConfirm';
import type { FileEntry, Project } from '../lib/types';

interface ProjectSidebarProps {
  projectsRequest: number;
  admin: boolean;
  githubReturn: string | null;
  onDismissGithubReturn: () => void;
  projects: Project[];
  activeProject: Project | null;
  onSelectProject: (project: Project) => void;
  onProjectsChanged: () => void;
  onOpenFile: (filePath: string) => void;
  activeFilePath: string | null;
  requestConfirm: RequestConfirm;
}

export function ProjectSidebar({
  projectsRequest,
  admin,
  githubReturn,
  onDismissGithubReturn,
  projects,
  activeProject,
  onSelectProject,
  onProjectsChanged,
  onOpenFile,
  activeFilePath,
  requestConfirm,
}: ProjectSidebarProps) {
  const [tab, setTab] = useState<'files' | 'projects'>(!githubReturn && activeProject ? 'files' : 'projects');
  const [treeCache, setTreeCache] = useState<Record<string, FileEntry[]>>({});
  const [expandedDirs, setExpandedDirs] = useState<Record<string, boolean>>({});
  const [treeError, setTreeError] = useState('');
  const [actionError, setActionError] = useState('');
  const [creation, setCreation] = useState<'file' | 'dir' | null>(null);
  const [entryPath, setEntryPath] = useState('');
  const [creating, setCreating] = useState(false);
  const activeProjectId = useRef(activeProject?.id);
  activeProjectId.current = activeProject?.id;

  const [showAddProject, setShowAddProject] = useState(Boolean(githubReturn));

  useEffect(() => { if (projectsRequest) setTab('projects'); }, [projectsRequest]);

  useEffect(() => {
    setCreation(null);
    setCreating(false);
    setActionError('');
    if (activeProject) {
      if (!githubReturn || !showAddProject) setTab('files');
      setTreeCache({});
      setExpandedDirs({});
      loadDir('');
    }
  }, [activeProject?.id]);

  async function loadDir(dirPath: string) {
    if (!activeProject) return;
    const id = activeProject.id;
    setTreeError('');
    try {
      const res = await api<{ entries: FileEntry[] }>(
        `/api/projects/${id}/tree?path=${encodeURIComponent(dirPath)}`,
      );
      if (activeProjectId.current === id) setTreeCache((prev) => ({ ...prev, [dirPath]: res.entries }));
    } catch (err) {
      if (activeProjectId.current === id) setTreeError(err instanceof ApiError ? err.message : 'Failed to load files');
    }
  }

  async function toggleDir(dirPath: string) {
    const next = !expandedDirs[dirPath];
    setExpandedDirs((prev) => ({ ...prev, [dirPath]: next }));
    if (next && !treeCache[dirPath]) {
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
      await loadDir(relPath.includes('/') ? relPath.slice(0, relPath.lastIndexOf('/')) : '');
      if (activeProjectId.current === id && creation === 'file') onOpenFile(relPath);
    } catch (err) {
      if (activeProjectId.current === id) setActionError(err instanceof ApiError ? err.message : 'Failed to create');
    } finally { if (activeProjectId.current === id) setCreating(false); }
  }

  async function handleDeleteEntry(entry: FileEntry) {
    if (!activeProject) return;
    setActionError('');
    try {
      await api(`/api/projects/${activeProject.id}/file?path=${encodeURIComponent(entry.path)}`, { method: 'DELETE' });
      await loadDir(entry.path.includes('/') ? entry.path.slice(0, entry.path.lastIndexOf('/')) : '');
    } catch (err) { setActionError(err instanceof ApiError ? err.message : 'Failed to delete'); }
  }

  async function handleDeleteProject(proj: Project) {
    setActionError('');
    try {
      await api(`/api/projects/${proj.id}`, { method: 'DELETE' });
      onProjectsChanged();
    } catch (err) { setActionError(err instanceof ApiError ? err.message : 'Failed to remove project'); }
  }

  function renderTree(dirPath: string, depth: number) {
    const entries = treeCache[dirPath] ?? [];
    return entries.map((entry) => {
      const isExpanded = Boolean(expandedDirs[entry.path]);
      const isSelected = activeFilePath === entry.path;
      return (
        <div key={entry.path}>
          <div
            className="group flex items-center justify-between pr-2 py-1 text-xs cursor-pointer select-none"
            style={{
              paddingLeft: `${8 + depth * 12}px`,
              backgroundColor: isSelected ? 'var(--surface-2)' : 'transparent',
              color: isSelected ? 'var(--text)' : 'var(--muted)',
            }}
          >
            <button type="button" className="flex flex-1 items-center gap-1.5 min-w-0 text-left cursor-pointer" aria-expanded={entry.isDir ? isExpanded : undefined} aria-current={isSelected || undefined} onClick={() => {
              if (entry.isDir) void toggleDir(entry.path);
              else onOpenFile(entry.path);
            }}>
              {entry.isDir ? (
                <>
                  {isExpanded ? <ChevronDown size={13} className="shrink-0" /> : <ChevronRight size={13} className="shrink-0" />}
                  {isExpanded ? (
                    <FolderOpen size={13} className="shrink-0" style={{ color: 'var(--accent)' }} />
                  ) : (
                    <Folder size={13} className="shrink-0" style={{ color: 'var(--accent)' }} />
                  )}
                </>
              ) : (
                <>
                  <span className="w-[13px] shrink-0" />
                  <File size={13} className="shrink-0" />
                </>
              )}
              <span className="truncate font-mono text-[12px]" style={{ color: isSelected ? 'var(--text)' : undefined }}>
                {entry.name}
              </span>
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                requestConfirm({ message: `Delete ${entry.path} from disk?`, label: 'Delete', run: () => void handleDeleteEntry(entry) });
              }}
              className="file-delete-action p-0.5 cursor-pointer"
              style={{ color: 'var(--danger)' }}
              title="Delete"
            >
              <Trash2 size={12} />
            </button>
          </div>
          {entry.isDir && isExpanded && renderTree(entry.path, depth + 1)}
        </div>
      );
    });
  }

  return (
    <aside
      className="project-sidebar h-full flex flex-col" aria-label="Files and projects"
      style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
    >
      <div className="flex items-center border-b" style={{ borderColor: 'var(--border)' }}>
        <button
          type="button"
          onClick={() => setTab('files')}
          aria-pressed={tab === 'files'}
          className="flex-1 py-2 text-xs font-medium border-b-2 cursor-pointer"
          style={{
            borderColor: tab === 'files' ? 'var(--accent)' : 'transparent',
            color: tab === 'files' ? 'var(--text)' : 'var(--muted)',
          }}
        >
          Files
        </button>
        <button
          type="button"
          onClick={() => setTab('projects')}
          aria-pressed={tab === 'projects'}
          className="flex-1 py-2 text-xs font-medium border-b-2 cursor-pointer"
          style={{
            borderColor: tab === 'projects' ? 'var(--accent)' : 'transparent',
            color: tab === 'projects' ? 'var(--text)' : 'var(--muted)',
          }}
        >
          Projects ({projects.length})
        </button>
      </div>

      {actionError && <p className="ide-inline-error" role="alert">{actionError}</p>}

      {tab === 'files' && (
        <div className="flex-1 flex flex-col min-h-0">
          <div
            className="px-2.5 py-1.5 border-b flex items-center justify-between"
            style={{ borderColor: 'var(--border)' }}
          >
            <span className="text-[11px] font-mono truncate" style={{ color: 'var(--muted)' }}>
              {activeProject ? activeProject.name : 'No project'}
            </span>
            {activeProject && (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => showCreation('file')} disabled={creating}
                  className="p-1 cursor-pointer"
                  style={{ color: 'var(--muted)' }}
                  title="New file"
                >
                  <FilePlus size={13} />
                </button>
                <button
                  type="button"
                  onClick={() => showCreation('dir')} disabled={creating}
                  className="p-1 cursor-pointer"
                  style={{ color: 'var(--muted)' }}
                  title="New folder"
                >
                  <FolderPlus size={13} />
                </button>
                <button
                  type="button"
                  onClick={() => loadDir('')}
                  className="p-1 cursor-pointer"
                  style={{ color: 'var(--muted)' }}
                  title="Refresh"
                >
                  <RefreshCw size={13} />
                </button>
              </div>
            )}
          </div>
          {creation && <form className="ide-create-entry" onSubmit={handleCreateEntry} onKeyDown={event => {
            if (event.key === 'Escape' && !creating) setCreation(null);
          }}>
            <label htmlFor="new-project-entry">New {creation === 'file' ? 'file' : 'folder'}</label>
            <input id="new-project-entry" key={creation} autoFocus value={entryPath} onChange={e => setEntryPath(e.target.value)} placeholder="Path relative to project" required maxLength={1024} disabled={creating} />
            <div><button className="ui-button" type="button" disabled={creating} onClick={() => setCreation(null)}>Cancel</button><button className="ui-button" type="submit" disabled={!entryPath.trim() || creating}>{creating ? 'Creating…' : 'Create'}</button></div>
          </form>}
          <div className="flex-1 overflow-y-auto py-1">
            {treeError && (
              <div className="px-3 py-2 text-xs" style={{ color: 'var(--danger)' }}>
                {treeError}
              </div>
            )}
            {activeProject ? (
              renderTree('', 0)
            ) : (
              <div className="p-3 text-xs" style={{ color: 'var(--muted)' }}>
                Select or add a project in the Projects tab.
              </div>
            )}
          </div>
        </div>
      )}

      {tab === 'projects' && (
        <div className="flex-1 flex flex-col min-h-0 overflow-y-auto p-2.5 space-y-2.5">
          <button
            type="button"
            onClick={() => {
              setShowAddProject((v) => !v);
              if (showAddProject) onDismissGithubReturn();
            }}
            className="w-full py-1.5 px-2.5 border text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer"
            style={{
              backgroundColor: 'var(--surface-2)',
              borderColor: 'var(--border)',
              color: 'var(--text)',
            }}
          >
            <Plus size={14} />
            <span>Add Project Folder</span>
          </button>

          {showAddProject && (
            <ProjectImport admin={admin} initialGithub={githubReturn} onAdded={(project) => {
              setShowAddProject(false);
              onDismissGithubReturn();
              setTab('files');
              onSelectProject(project);
              onProjectsChanged();
            }} />
          )}

          <div className="space-y-1.5">
            {projects.map((p) => {
              const active = activeProject?.id === p.id;
              return (
                <div
                  key={p.id}
                  onClick={() => {
                    onSelectProject(p);
                  }}
                  className="p-2 border cursor-pointer flex items-start justify-between gap-2"
                  style={{
                    backgroundColor: active ? 'var(--surface-2)' : 'var(--bg)',
                    borderColor: active ? 'var(--accent)' : 'var(--border)',
                  }}
                >
                  <div className="min-w-0">
                    <div className="text-xs font-medium truncate">{p.name}</div>
                    <div className="text-[11px] font-mono truncate" style={{ color: 'var(--muted)' }}>
                      {p.root_path}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      requestConfirm({ message: `Remove ${p.name} from the workspace? Files on disk will be kept.`, label: 'Remove project', run: () => void handleDeleteProject(p) });
                    }}
                    className="p-1 cursor-pointer shrink-0"
                    style={{ color: 'var(--muted)' }}
                    title="Remove project"
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </aside>
  );
}
