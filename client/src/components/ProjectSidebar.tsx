import { useEffect, useState } from 'react';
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
  X,
  ArrowUp,
} from 'lucide-react';
import { api, ApiError } from '../lib/api';
import type { FileEntry, Project } from '../lib/types';

interface ProjectSidebarProps {
  open: boolean;
  onCloseMobile: () => void;
  projects: Project[];
  activeProject: Project | null;
  onSelectProject: (project: Project) => void;
  onProjectsChanged: () => void;
  onOpenFile: (filePath: string) => void;
  activeFilePath: string | null;
}

export function ProjectSidebar({
  open,
  onCloseMobile,
  projects,
  activeProject,
  onSelectProject,
  onProjectsChanged,
  onOpenFile,
  activeFilePath,
}: ProjectSidebarProps) {
  const [tab, setTab] = useState<'files' | 'projects'>(activeProject ? 'files' : 'projects');
  const [treeCache, setTreeCache] = useState<Record<string, FileEntry[]>>({});
  const [expandedDirs, setExpandedDirs] = useState<Record<string, boolean>>({});
  const [treeError, setTreeError] = useState('');

  // Add Project browser state
  const [showAddProject, setShowAddProject] = useState(false);
  const [browsePath, setBrowsePath] = useState<string | null>(null);
  const [browseEntries, setBrowseEntries] = useState<Array<{ name: string; path: string }>>([]);
  const [newProjName, setNewProjName] = useState('');
  const [newProjPath, setNewProjPath] = useState('');
  const [projError, setProjError] = useState('');

  useEffect(() => {
    if (activeProject) {
      setTab('files');
      setTreeCache({});
      setExpandedDirs({});
      loadDir('');
    }
  }, [activeProject?.id]);

  async function loadDir(dirPath: string) {
    if (!activeProject) return;
    setTreeError('');
    try {
      const res = await api<{ entries: FileEntry[] }>(
        `/api/projects/${activeProject.id}/tree?path=${encodeURIComponent(dirPath)}`,
      );
      setTreeCache((prev) => ({ ...prev, [dirPath]: res.entries }));
    } catch (err) {
      setTreeError(err instanceof ApiError ? err.message : 'Failed to load files');
    }
  }

  async function toggleDir(dirPath: string) {
    const next = !expandedDirs[dirPath];
    setExpandedDirs((prev) => ({ ...prev, [dirPath]: next }));
    if (next && !treeCache[dirPath]) {
      await loadDir(dirPath);
    }
  }

  async function handleCreateEntry(type: 'file' | 'dir') {
    if (!activeProject) return;
    const relPath = window.prompt(
      type === 'file' ? 'New file path (relative to project root):' : 'New folder path (relative):',
    );
    if (!relPath?.trim()) return;
    try {
      await api(`/api/projects/${activeProject.id}/file`, {
        method: 'POST',
        body: JSON.stringify({ path: relPath.trim(), type }),
      });
      await loadDir('');
      if (type === 'file') onOpenFile(relPath.trim());
    } catch (err) {
      window.alert(err instanceof ApiError ? err.message : 'Failed to create');
    }
  }

  async function handleDeleteEntry(entry: FileEntry) {
    if (!activeProject) return;
    if (!window.confirm(`Delete "${entry.path}"?`)) return;
    try {
      await api(
        `/api/projects/${activeProject.id}/file?path=${encodeURIComponent(entry.path)}`,
        { method: 'DELETE' },
      );
      const parent = entry.path.includes('/')
        ? entry.path.slice(0, entry.path.lastIndexOf('/'))
        : '';
      await loadDir(parent);
    } catch (err) {
      window.alert(err instanceof ApiError ? err.message : 'Failed to delete');
    }
  }

  async function openBrowser(targetPath?: string) {
    setProjError('');
    try {
      const url = targetPath
        ? `/api/roots/browse?path=${encodeURIComponent(targetPath)}`
        : '/api/roots/browse';
      const res = await api<{ currentPath: string | null; entries: Array<{ name: string; path: string }> }>(
        url,
      );
      setBrowsePath(res.currentPath);
      setBrowseEntries(res.entries);
      if (res.currentPath) {
        setNewProjPath(res.currentPath);
        const base = res.currentPath.split(/[\\/]/).filter(Boolean).pop() || '';
        if (!newProjName) setNewProjName(base);
      }
    } catch (err) {
      setProjError(err instanceof ApiError ? err.message : 'Cannot browse directory');
    }
  }

  async function handleCreateProject() {
    setProjError('');
    try {
      const res = await api<{ project: Project }>('/api/projects', {
        method: 'POST',
        body: JSON.stringify({
          name: newProjName.trim(),
          rootPath: newProjPath.trim(),
        }),
      });
      setShowAddProject(false);
      setNewProjName('');
      setNewProjPath('');
      onProjectsChanged();
      onSelectProject(res.project);
    } catch (err) {
      setProjError(err instanceof ApiError ? err.message : 'Failed to add project');
    }
  }

  async function handleDeleteProject(proj: Project) {
    if (!window.confirm(`Remove project "${proj.name}" from workspace list? (Files on disk are kept)`)) {
      return;
    }
    try {
      await api(`/api/projects/${proj.id}`, { method: 'DELETE' });
      onProjectsChanged();
    } catch (err) {
      window.alert(err instanceof ApiError ? err.message : 'Failed to remove project');
    }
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
            onClick={() => {
              if (entry.isDir) {
                toggleDir(entry.path);
              } else {
                onOpenFile(entry.path);
                onCloseMobile();
              }
            }}
          >
            <div className="flex items-center gap-1.5 min-w-0">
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
            </div>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                handleDeleteEntry(entry);
              }}
              className="opacity-0 group-hover:opacity-100 p-0.5 cursor-pointer"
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

  const sidebarContent = (
    <aside
      className="w-64 h-full border-r flex flex-col shrink-0"
      style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
    >
      <div className="flex items-center border-b" style={{ borderColor: 'var(--border)' }}>
        <button
          type="button"
          onClick={() => setTab('files')}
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
          className="flex-1 py-2 text-xs font-medium border-b-2 cursor-pointer"
          style={{
            borderColor: tab === 'projects' ? 'var(--accent)' : 'transparent',
            color: tab === 'projects' ? 'var(--text)' : 'var(--muted)',
          }}
        >
          Projects ({projects.length})
        </button>
        <button
          type="button"
          onClick={onCloseMobile}
          className="p-2 lg:hidden cursor-pointer"
          style={{ color: 'var(--muted)' }}
          aria-label="Close sidebar"
        >
          <X size={15} />
        </button>
      </div>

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
                  onClick={() => handleCreateEntry('file')}
                  className="p-1 cursor-pointer"
                  style={{ color: 'var(--muted)' }}
                  title="New file"
                >
                  <FilePlus size={13} />
                </button>
                <button
                  type="button"
                  onClick={() => handleCreateEntry('dir')}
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
              if (!showAddProject) openBrowser();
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
            <div
              className="p-2.5 border space-y-2"
              style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)' }}
            >
              {projError && (
                <div className="text-[11px]" style={{ color: 'var(--danger)' }}>
                  {projError}
                </div>
              )}
              <div className="flex items-center justify-between text-[11px] font-mono" style={{ color: 'var(--muted)' }}>
                <span className="truncate">{browsePath || 'Allowed Partitions'}</span>
                {browsePath && (
                  <button
                    type="button"
                    onClick={() => {
                      const parent = browsePath.replace(/[\\/][^\\/]+$/, '');
                      openBrowser(parent || undefined);
                    }}
                    className="p-1 cursor-pointer shrink-0"
                    title="Up"
                  >
                    <ArrowUp size={12} />
                  </button>
                )}
              </div>
              <div className="max-h-36 overflow-y-auto border divide-y" style={{ borderColor: 'var(--border)' }}>
                {browseEntries.map((entry) => (
                  <button
                    key={entry.path}
                    type="button"
                    onClick={() => openBrowser(entry.path)}
                    className="w-full px-2 py-1 text-left text-xs font-mono flex items-center gap-1.5 cursor-pointer hover:opacity-80"
                    style={{ borderColor: 'var(--border)', color: 'var(--text)' }}
                  >
                    <Folder size={12} style={{ color: 'var(--accent)' }} />
                    <span className="truncate">{entry.name}</span>
                  </button>
                ))}
              </div>
              <input
                type="text"
                placeholder="Project name"
                value={newProjName}
                onChange={(e) => setNewProjName(e.target.value)}
                className="w-full px-2 py-1 border text-xs outline-none"
                style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text)' }}
              />
              <input
                type="text"
                placeholder="/srv/projects/my-app"
                value={newProjPath}
                onChange={(e) => setNewProjPath(e.target.value)}
                className="w-full px-2 py-1 border text-xs font-mono outline-none"
                style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text)' }}
              />
              <button
                type="button"
                onClick={handleCreateProject}
                disabled={!newProjName.trim() || !newProjPath.trim()}
                className="w-full py-1.5 text-xs font-medium cursor-pointer disabled:opacity-50"
                style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
              >
                Save Project
              </button>
            </div>
          )}

          <div className="space-y-1.5">
            {projects.map((p) => {
              const active = activeProject?.id === p.id;
              return (
                <div
                  key={p.id}
                  onClick={() => {
                    onSelectProject(p);
                    onCloseMobile();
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
                      handleDeleteProject(p);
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

  return (
    <>
      <div className="hidden lg:block h-full">{sidebarContent}</div>
      {open && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div className="h-full z-10">{sidebarContent}</div>
          <div
            className="flex-1 h-full"
            style={{ backgroundColor: 'rgba(0,0,0,0.6)' }}
            onClick={onCloseMobile}
          />
        </div>
      )}
    </>
  );
}
